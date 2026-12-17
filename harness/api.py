"""FastAPI router for the independent harness."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .core import normalize_snapshot
from .events import (
    append_event,
    delete_all_events,
    delete_events,
    new_event_id,
    read_events,
    valid_session_id,
)
from .review import (
    HarnessError,
    MAX_TOKENS_HARD_CEILING,
    _sanitize_fallback_models,
    clamp_max_tokens,
    classify_harness_error,
    harness_session_bucket,
    resolve_focus,
    review_graph,
)

logger = logging.getLogger(__name__)


router = APIRouter()


def _safe_int(value, default: int) -> int:
    """payload 整数容错（T222）：坏输入（"abc"/dict/None 形变等）落默认值而非
    抛 ValueError——裸 int() 顺着端点兜底 except 会落 500。与 graph_undo_report
    / graph_events 既有的「坏输入落默认」拍板同款口径。调用侧保持 `or default`
    传值以保留 0/空串走默认的既有语义。"""
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


# 错误协议（2026-09-20 起）：业务结果（ok/undo/clarify/no_ops/parse_error/
# invalid）一律 HTTP 200 + 结构化 body，battery 与前端按 body.status 打分/分流；
# 传输层故障才用真实状态码——坏 JSON 400、请求前提缺失/撤销与解析失败 400、
# 模型侧失败(HarnessError) 502、本地内部异常 500。body 形状一字不变，只看
# body 的旧客户端零影响。SSE 流一旦开始，错误只能作为 result 事件带内下发。

# ---- 步骤 5（2026-12-12）：单次请求的硬时限 ----
# 为什么不是「按阶段分别收紧」：后端会按指令重判相位（T82），payload.phase 只是
# 模式锁，拿它算时限会在自动重判时失真。统一 180s 兜住 review 全链（含历史压缩、
# 主生成、查询回灌、自检、复述确认），保证不会出现 900s 后才知道失败。
# resolve 是改图前的小步骤，给 60s；超时前端已有「按当前图继续」的降级路径。
REVIEW_TIMEOUT_SECONDS = 180.0
RESOLVE_TIMEOUT_SECONDS = 60.0
REVIEW_TIMEOUT_MESSAGE = (
    "本次修改已停止：模型在 180 秒内没有完成。可重试；若反复超时，请换更快的模型"
    "或降低思考档。"
)
RESOLVE_TIMEOUT_MESSAGE = (
    "目标解析已停止：模型在 60 秒内没有完成。可重试；若反复超时，请换更快的模型。"
)


async def _with_deadline(coro, seconds: float, message: str):
    """给一次 harness 调用套总时限；超时转成 HarnessError，走既有错误协议。

    只加在 api 层，不改 _call_model 的共享重试语义（步骤 5 拍板）。超时会取消
    底层任务，httpx 连接随之关闭，不会留下继续空烧的模型调用。
    """
    try:
        return await asyncio.wait_for(coro, timeout=float(seconds))
    except asyncio.TimeoutError as exc:
        raise HarnessError(message) from exc


# ===== 阶段 0：真实使用日志与反馈收集 =====
_LOG_DIR = Path(__file__).resolve().parent.parent / "logs"
_USAGE_LOG = _LOG_DIR / "harness_usage.jsonl"


def _log_usage(entry: dict) -> None:
    try:
        _LOG_DIR.mkdir(parents=True, exist_ok=True)
        with open(_USAGE_LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _attach_view_scope(result: dict, payload: dict) -> None:
    """给 review 结果补「模型看到什么」的计数（流式/非流式同一口）。

    snapshot_node_count 一直是发给后端的快照节点数；view_scope 优先保留
    review.py 在零操作时写的「模型实际看到的节点数」（后端可能已按焦点收缩快照），
    没有时才回落到请求快照。focus_count 供前端气泡的「本次查看」与统计使用
    （步骤 2 零操作透明化）。
    """
    try:
        snap = payload.get("snapshot") or {}
        result["snapshot_node_count"] = len(normalize_snapshot(snap)["nodes"])
    except Exception:
        result.setdefault("snapshot_node_count", 0)
    focus_count = len(payload.get("focus_node_ids") or [])
    result.setdefault("focus_node_count", focus_count)
    result.setdefault("view_scope", {
        "nodes": int(result.get("snapshot_node_count") or 0),
        "focus_count": int(focus_count),
    })


def _result_error_kind(result: dict) -> str:
    """结果级错误分类（步骤 5）：usage 与事件共用，避免两处口径漂移。"""
    status = str(result.get("status") or "")
    if status == "parse_error":
        return "parse"
    if status not in ("error", "invalid"):
        return ""
    errors = result.get("errors") or []
    first = errors[0] if errors and isinstance(errors[0], dict) else {}
    return classify_harness_error(first.get("reason") or first.get("message") or "")


def _usage_entry(payload: dict, result: dict, t0: float, endpoint: str) -> dict:
    try:
        snap = payload.get("snapshot") or {}
        nodes = len(snap.get("nodes") or [])
        edges = len(snap.get("edges") or [])
    except Exception:
        nodes = edges = 0
    errors = result.get("errors") or []
    first_error = str(errors[0].get("reason") or "")[:200] if errors else ""
    status = str(result.get("status") or "")
    summary = str(result.get("summary") or "").strip()
    phase = str(result.get("phase") or payload.get("phase") or "")
    # 步骤 2：零操作原因单独入列（≤200 字，只记原因不记全文）——统计「为什么没改」
    # 不靠从 summary 里猜；模型给了真实拒绝原因就用它，后端已补的确定性原因也在
    # result["no_ops_reason"] 里（两者同一句）。只记改图相位：chat/preset/forge 的
    # 零操作是正常形态，把答案正文当原因会污染分布。
    no_ops_reason = str(
        result.get("no_ops_reason")
        or (summary if status == "no_ops" and phase in ("normal", "evaluate", "apply", "expand", "coach") else "")
    )[:200]
    return {
        "ts": round(time.time(), 3),
        "endpoint": endpoint,
        "phase": phase,
        "status": status,
        "no_ops_reason": no_ops_reason,
        "instruction": str(payload.get("instruction") or "")[:200],
        "model": str((payload.get("model") or {}).get("model") or ""),
        "nodes": nodes,
        "edges": edges,
        "focus_count": len(payload.get("focus_node_ids") or []),
        "ops_count": len(result.get("operations") or []),
        "warnings_count": len(result.get("warnings") or []),
        "error": first_error,
        # 步骤 5：错误小类进 usage（auth/rate_limit/timeout/model_unavailable/
        # model_config/bad_request/context_limit/internal/parse/unknown），
        # 后续统计不必再靠正则猜。非错误状态为空串。
        "error_kind": _result_error_kind(result),
        "latency_ms": round((time.time() - t0) * 1000),
        "model_calls": int(result.get("model_calls") or 0),
        "est_tokens": int((result.get("context_metrics") or {}).get("est_tokens") or 0),
        # 推理模型观测：输出长度与思考剥离事件（deepseek-v4-flash 等排障用）
        "out_chars": int(result.get("out_chars") or 0),
        "think_stripped": bool(result.get("reasoning_stripped")),
        # T96：会话与事件关联——挖矿脚本可把用量行 join 到事件日志的完整往返
        "session_id": _payload_session(payload),
        "event_id": str(result.get("event_id") or ""),
    }


def _clamp_retries(value: Any, default: int = 2) -> int:
    return max(0, min(_safe_int(default if value is None else value, default), 4))


def _payload_session(payload: dict) -> str:
    """请求所属 Φ 会话 id（前端主路径 2026-09-30 起随 payload 上送）。

    空串＝匿名/旧客户端：usage 照记，但不落会话事件文件（见 _log_review_event）。
    """
    if not isinstance(payload, dict):
        return ""
    return str(payload.get("session_id") or payload.get("phi_session_id") or "").strip()[:80]


def _log_review_event(payload: dict, result: dict, t0: float, endpoint: str, journal: list) -> str:
    """T96 会话事件日志：一次 review/resolve 请求记一条完整往返。

    无论会话 id 是否合法都先给 result 挂 event_id（前端反馈要用它归因）；
    会话 id 合法才落盘 logs/harness_events/<sid>.jsonl。落盘 best-effort，
    失败不影响业务响应。
    """
    evt_id = new_event_id()
    result["event_id"] = evt_id
    session_id = _payload_session(payload)
    if not valid_session_id(session_id):
        return evt_id
    try:
        snap = payload.get("snapshot") or {}
        nodes = len(snap.get("nodes") or [])
        edges = len(snap.get("edges") or [])
    except Exception:
        nodes = edges = 0
    model_info = payload.get("model") if isinstance(payload.get("model"), dict) else {}
    errors = result.get("errors") or []
    append_event(session_id, {
        "id": evt_id,
        "type": "review",
        "endpoint": endpoint,
        "session_id": session_id,
        "phase": str(result.get("phase") or payload.get("phase") or ""),
        "status": str(result.get("status") or ""),
        "model": {k: model_info.get(k) for k in ("provider", "model", "base_url")},
        "instruction": str(payload.get("instruction") or "")[:4000],
        "level": str(payload.get("level") or ""),
        "focus_node_ids": list(payload.get("focus_node_ids") or [])[:40],
        "stream": bool(payload.get("stream")),
        "snapshot_meta": {
            "nodes": nodes,
            "edges": edges,
            "est_tokens": int((result.get("context_metrics") or {}).get("est_tokens") or 0),
        },
        "history_count": len(payload.get("harness_history") or payload.get("history") or []),
        "summary": str(result.get("summary") or "")[:1000],
        "operations": result.get("operations") or [],
        "errors": errors[:20],
        "error_kind": _result_error_kind(result),
        "warnings_count": len(result.get("warnings") or []),
        # 阶段2-1（2026-10-19）：warnings 明细入事件（此前只有条数）——记分牌二期
        # 的错误分桶（范围外剔除/工具解析失败/达成清单未达成）靠 index/op 归类；
        # 截 40 条与 errors 同体例。
        "warnings": (result.get("warnings") or [])[:40],
        "model_calls": int(result.get("model_calls") or 0),
        "latency_ms": round((time.time() - t0) * 1000),
        # T95：本次成功是否走了备用模型（事件体不整体序列化 result，显式带上）
        "fallback_used": result.get("fallback_used") or None,
        "roundtrips": journal or [],
    })
    return evt_id


@router.get("/health")
async def health():
    return {"status": "ok", "service": "graph-harness"}


def _profile_digest_for(payload: dict) -> str:
    """Φ 的画像一行摘要（记忆第二步「用起来」）：与 profile_context 同一份画像数据。

    digest 由服务端计算（与回答角标同一教训：前端缓存会漂移，服务端是唯一
    事实源）。server 包不可用（battery 测试桩/独立部署）或画像关闭/为空时
    静默降级为空串——Φ 无画像可提，行为与从前逐字节一致。
    """
    device_id = str(payload.get("device_id") or payload.get("deviceId") or "")
    if not device_id:
        return ""
    try:
        from server import profile as server_profile
        return str(server_profile.profile_review_digest(device_id) or "")
    except Exception:
        logger.exception("harness profile digest failed")
        return ""


def _review_kwargs(payload: dict, context: str, journal: Optional[list] = None) -> dict:
    """review_graph 的入参装配：流式与非流式两条路径共用，避免漂移。

    journal（T96）由调用方创建并传入，review_graph 把模型往返填进去，
    请求结束后随事件日志落盘。缺省 None＝不捕获（直调/旧测试路径）。"""
    snapshot = payload.get("snapshot")
    # 画像摘要随快照注入（quiz_weak 同款通道）：服务端注入后端自己的拷贝，
    # 不改 payload 原对象——usage 日志与 undo 前态快照保持请求原样。
    digest = _profile_digest_for(payload)
    if digest and isinstance(snapshot, dict):
        snapshot = dict(snapshot)
        snapshot["user_profile"] = digest
    return {
        "snapshot": snapshot,
        # 多账号 P1：知识检索读哪个账号的知识库（缺省 default，旧前端零影响）
        "account": str(payload.get("account_id") or payload.get("accountId") or "default") or "default",
        "instruction": payload.get("instruction", ""),
        "model": payload.get("model"),
        # 498：原来只 _safe_int 容错不钳制，1e9 会原样发上游。同 workshop 口径
        # 补 clamp（0/空串走 4000 默认、负数落 256、超大值落全局硬顶）。
        "max_tokens": clamp_max_tokens(payload.get("max_tokens"), 4000, MAX_TOKENS_HARD_CEILING),
        "phase": str(payload.get("phase") or "normal"),
        "context": context,
        "level": str(payload.get("level") or ""),
        # 讲解方式第二、三段（T613）：风格与自定义偏好。与 level 同位置追加到最后
        # 一条 user 尾部；空值＝该段省略，与旧载荷逐字节一致。
        "style": str(payload.get("style") or ""),
        "custom_style": str(payload.get("custom_style") or ""),
        "focus_node_ids": payload.get("focus_node_ids") or [],
        "retries": _clamp_retries(payload.get("retries"), 2),
        "mode": str(payload.get("mode") or "auto"),
        "self_check": str(payload.get("self_check") or "auto"),
        "history": payload.get("harness_history") or payload.get("history"),
        "previous_ops": payload.get("previous_ops") or payload.get("last_ops"),
        "previous_snapshot": payload.get("previous_snapshot") or payload.get("before_snapshot"),
        "all_previous_ops": payload.get("all_previous_ops"),
        "initial_snapshot": payload.get("initial_snapshot"),
        "journal": journal if journal is not None else [],
        # 推理档位（2026-11-13 C：T97 相位默认已退役）：前端槽位档位或 Φ 面板按钮
        # 显式覆盖，六个功能统一；不传/空串＝不覆盖＝不发思考参数
        "thinking": str(payload.get("thinking") or ""),
        # T95 上游容错：用户开关开启时前端才随 payload 带上 fallback_models
        # （≤2 个 {provider, api_key, model, base_url}）；服务端不信形状，
        # 统一经 _sanitize_fallback_models 清洗，None＝不启用备用链
        "fallback_models": _sanitize_fallback_models(payload.get("fallback_models")),
    }


# T108：SSE 进度队列有界化——生产（模型 delta/status 事件）快于消费（SSE 写
# socket，速率＝客户端收得动）时，无界队列会把整段回复的 delta 堆在内存里。
# 256 条是「正常消费根本到不了、只当挂起连接的内存闸门」的量级；满了丢最旧的
# 进度事件保最新（流中丢段只影响打字机观感，最终正文以 result 事件为准）；
# result 事件与结束哨兵走同一条腾位入队、永不丢（它们总是队尾最新，腾位弹出
# 的永远是最旧的进度事件）。
_SSE_QUEUE_MAX = 256


async def _review_event_stream(payload: dict, kwargs: dict, journal: list):
    """SSE 流式评审：stage/delta 事件边跑边发，最终以 result 事件下发与
    非流式完全一致的结果 JSON。断连时取消后台任务，避免模型调用继续空烧。"""
    t0 = time.time()
    queue: asyncio.Queue = asyncio.Queue(maxsize=_SSE_QUEUE_MAX)

    def _put_drop_oldest(item) -> None:
        """腾位入队：满则丢最旧再试，直到成功。单生产者（事件轮内无 await），
        至多两轮。对进度事件＝丢最旧进度；对 result/哨兵＝它们总是队尾最新，
        腾位弹出的只会是更旧的进度事件，自身不会被丢。"""
        while True:
            try:
                queue.put_nowait(item)
                return
            except asyncio.QueueFull:
                try:
                    queue.get_nowait()
                except asyncio.QueueFull:
                    pass

    def progress(event: dict) -> None:
        _put_drop_oldest(event)

    async def _run():
        try:
            # Φ 分桶按会话（2026-10-01）：流式路径在任务内置桶（响应体在 handler
            # 返回后才迭代，handler 里置位赶不上）；_call_model 读取后消毒
            with harness_session_bucket(_payload_session(payload)):
                result = await _with_deadline(
                    review_graph(progress=progress, **kwargs),
                    REVIEW_TIMEOUT_SECONDS,
                    REVIEW_TIMEOUT_MESSAGE,
                )
            _attach_view_scope(result, payload)
            _log_review_event(payload, result, t0, "review", journal)
            _log_usage(_usage_entry(payload, result, t0, "review"))
            _put_drop_oldest({"type": "result", "data": result})
        except HarnessError as exc:
            err = {"status": "error", "errors": [{"reason": str(exc)}]}
            _log_review_event(payload, err, t0, "review", journal)
            _log_usage(_usage_entry(payload, err, t0, "review"))
            _put_drop_oldest({"type": "result", "data": err})
        except Exception as exc:
            logger.exception("harness internal error (review stream)")
            err = {"status": "error", "errors": [{"reason": f"harness 内部错误: {exc}"}]}
            _log_review_event(payload, err, t0, "review", journal)
            _log_usage(_usage_entry(payload, err, t0, "review"))
            _put_drop_oldest({"type": "result", "data": err})
        finally:
            _put_drop_oldest(None)

    task = asyncio.create_task(_run())
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            yield "data: " + json.dumps(item, ensure_ascii=False) + "\n\n"
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        except Exception:
            pass


@router.post("/graph/review")
async def graph_review(request: Request):
    t0 = time.time()
    payload = {}
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})

    try:
        context = payload.get("context") or getattr(request.app.state, "harness_context", "") or ""
        snap_nodes = len((payload.get("snapshot") or {}).get("nodes") or [])
        if snap_nodes == 0 and not payload.get("pure_chat") and payload.get("phase") not in ("preset", "chat", "forge"):
            # 空快照防御：模型无法评价/修改不存在的图。纯问答聊天仍放行，
            # 创造模式（preset）也放行——从空画布从零创作正是它的本职；
            # 答疑模式（chat）放行——问问题不需要图上有内容。
            # 其余情况直接返回结构化提示，省一次注定无效的模型调用。
            empty_hint = {
                "status": "no_ops",
                "summary": "我没有收到画布内容（快照为空），所以没法评价或修改。请确认：① 画布上确实有节点且当前会话正确；② 若此前用过「撤销/不保留」，点 Φ 面板右上角「↺」恢复被标记删除的节点后重试。",
                "operations": [],
                "next_snapshot": {"version": 1, "nodes": [], "edges": []},
                "diff": [],
                "errors": [],
                "warnings": [{"index": "snapshot", "op": "empty", "reason": "empty snapshot"}],
                "raw_has_ops": False,
                "model_calls": 0,
                # 步骤 2：空快照也是零操作的一种，给出「看到的范围」供气泡展示
                "view_scope": {
                    "nodes": 0,
                    "focus_count": len(payload.get("focus_node_ids") or []),
                },
            }
            _log_review_event(payload, empty_hint, t0, "review", [])
            _log_usage(_usage_entry(payload, empty_hint, t0, "review"))
            return empty_hint
        journal: list = []
        kwargs = _review_kwargs(payload, context, journal)
        if payload.get("stream"):
            # 流式通道（前端显式传 stream:true 启用）：SSE 下发进度与最终结果。
            # 旧非流式协议原样保留，battery 与既有客户端零影响。
            return StreamingResponse(
                _review_event_stream(payload, kwargs, journal),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )
        # Φ 分桶按会话（2026-10-01）：非流式路径在调用前置桶，_call_model 读取
        with harness_session_bucket(_payload_session(payload)):
            result = await _with_deadline(
                review_graph(**kwargs),
                REVIEW_TIMEOUT_SECONDS,
                REVIEW_TIMEOUT_MESSAGE,
            )
        _attach_view_scope(result, payload)
        _log_review_event(payload, result, t0, "review", journal)
        _log_usage(_usage_entry(payload, result, t0, "review"))
        return result
    except HarnessError as exc:
        err = {"status": "error", "errors": [{"reason": str(exc)}]}
        _log_review_event(payload, err, t0, "review", [])
        _log_usage(_usage_entry(payload, err, t0, "review"))
        return JSONResponse(status_code=502, content=err)
    except Exception as exc:
        logger.exception("harness internal error (review)")
        err = {"status": "error", "errors": [{"reason": f"harness 内部错误: {exc}"}]}
        _log_review_event(payload, err, t0, "review", [])
        _log_usage(_usage_entry(payload, err, t0, "review"))
        return JSONResponse(status_code=500, content=err)

@router.post("/graph/apply_report")
async def graph_apply_report(request: Request):
    """前端应用一批 Φ 建议后的上报（T96 会话事件日志）。

    记录本批实际应用的操作与无损前态（before_snapshot＝应用前的完整画布深拷
    贝），是撤销时间线「撤回到任意批次之前」的恢复数据源，也是事后重放「当时
    图上是什么」的依据。T101 起另带 recipes_before（应用前的配方库浅拷贝），
    跨批次回滚时随 before_snapshot 一并还原。best-effort：失败只影响日志，
    不影响前端应用结果。"""
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    session_id = _payload_session(payload)
    if not valid_session_id(session_id):
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "缺少有效的 Φ 会话 id（session_id），无法记录应用事件"}]})
    ops = payload.get("applied_ops") if isinstance(payload.get("applied_ops"), list) else payload.get("operations")
    if not isinstance(ops, list):
        ops = []
    event = {
        "id": new_event_id(),
        "type": "applied",
        "session_id": session_id,
        # 关联到产出这批建议的 review 事件（反馈归因链条的一环）
        "event_id": str(payload.get("event_id") or "")[:48],
        "mode": str(payload.get("mode") or "all")[:16],
        "summary": str(payload.get("summary") or "")[:500],
        "ops_count": len(ops),
        "applied_ops": ops,
    }
    before = payload.get("before_snapshot")
    if isinstance(before, dict):
        event["before_snapshot"] = before
    # T101 统一撤销时间线：配方库前态随 applied 事件落盘，跨批次回滚时还原。
    # 守卫与 before_snapshot 同款：非 list 直接不写、不报错；另加防呆上限——
    # 空 list 不写（无内容），超过 200 条视为异常形状也不写（配方库实际是个位数）。
    recipes_before = payload.get("recipes_before")
    if isinstance(recipes_before, list) and 0 < len(recipes_before) <= 200:
        event["recipes_before"] = recipes_before
    append_event(session_id, event)
    return {"status": "ok", "event_id": event["id"]}


@router.post("/graph/undo_report")
async def graph_undo_report(request: Request):
    """撤销上报（T96）：undone_from_seq＝被回滚的第一条 applied 事件的 seq。

    时间线渲染按序折叠：某条 undo 事件把 seq >= undone_from_seq 且早于它自己的
    applied 批次全部视为已撤销；之后新应用的批次 seq 更大，自然回到有效集。"""
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    session_id = _payload_session(payload)
    if not valid_session_id(session_id):
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "缺少有效的 Φ 会话 id（session_id），无法记录撤销事件"}]})
    undone_from = _safe_int(payload.get("undone_from_seq") or 0, 0)
    if undone_from <= 0:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "缺少有效的 undone_from_seq（被回滚批次的 seq）"}]})
    event = {
        "id": new_event_id(),
        "type": "undo",
        "session_id": session_id,
        "undone_from_seq": undone_from,
        "note": str(payload.get("note") or "")[:200],
    }
    append_event(session_id, event)
    return {"status": "ok", "event_id": event["id"]}


@router.get("/graph/events")
async def graph_events(request: Request):
    """读 Φ 会话事件（T96）：撤销时间线与排障重放的数据源。

    查询参数：session_id 必填；types=applied,undo 按 type 过滤；event_id 精确取
    一条（隐含含 before_snapshot——回滚取快照走这条）；limit 取最近 N 条（默认
    100）；include_snapshot=1 才在列表里带 before_snapshot 与 recipes_before
    （T101 配方库前态，跟随同一开关；默认剥掉，列表只要元信息）。seq＝文件行
    号，单调且稳定。"""
    session_id = str(request.query_params.get("session_id") or "").strip()
    if not valid_session_id(session_id):
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "缺少有效的 Φ 会话 id（session_id）"}]})
    types = [t.strip() for t in str(request.query_params.get("types") or "").split(",") if t.strip()]
    event_id = str(request.query_params.get("event_id") or "").strip()
    limit = max(1, min(_safe_int(request.query_params.get("limit") or 100, 100), 500))
    include_snapshot = str(request.query_params.get("include_snapshot") or "").lower() in ("1", "true", "yes")
    events = read_events(
        session_id,
        types=types or None,
        event_id=event_id or None,
        limit=limit,
        include_snapshot=include_snapshot or bool(event_id),
    )
    return {"status": "ok", "session_id": session_id, "events": events}


@router.delete("/graph/events")
async def graph_events_delete(request: Request):
    """删除 Φ 会话事件（T127）：session_id 删单会话；all=1 清空全部事件文件。

    事件日志含完整 prompt、模型原话与整图快照——「删除/清空 Φ 对话」后磁盘
    还留全文，用户以为清了其实没清，是隐私面的洞。前端在删除/清空链路
    fire-and-forget 调用（失败只 console.warn，不打扰主流程）。"""
    all_flag = str(request.query_params.get("all") or "").lower() in ("1", "true", "yes")
    if all_flag:
        removed = delete_all_events()
        return {"status": "ok", "removed": removed}
    session_id = str(request.query_params.get("session_id") or "").strip()
    if not valid_session_id(session_id):
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "缺少有效的 Φ 会话 id（session_id）"}]})
    removed = delete_events(session_id)
    return {"status": "ok", "removed": 1 if removed else 0}


@router.post("/graph/health")
async def graph_health(request: Request):
    """Structural health check for a snapshot: broken edges, orphan nodes,
    duplicate module labels. Uses the raw snapshot so broken
    edges are reported instead of silently dropped."""
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        from .selfcheck import check_snapshot_consistency

        result = check_snapshot_consistency(payload.get("snapshot"))
        result["status"] = "ok"
        return result
    except Exception as exc:
        return JSONResponse(status_code=500, content={"status": "error", "errors": [{"reason": f"体检失败: {exc}"}]})


@router.post("/graph/resolve")
async def graph_resolve(request: Request):
    t0 = time.time()
    payload = {}
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        context = payload.get("context") or getattr(request.app.state, "harness_context", "") or ""
        level = str(payload.get("level") or "")
        retries = _clamp_retries(payload.get("retries"), 2)
        # Φ 分桶按会话（2026-10-01）：resolve 也走 _call_model，同款置桶
        with harness_session_bucket(_payload_session(payload)):
            result = await _with_deadline(
                resolve_focus(
                    snapshot=payload.get("snapshot"),
                    instruction=payload.get("instruction", ""),
                    model=payload.get("model"),
                    max_tokens=clamp_max_tokens(payload.get("max_tokens"), 900, MAX_TOKENS_HARD_CEILING),
                    context=context,
                    level=level,
                    retries=retries,
                ),
                RESOLVE_TIMEOUT_SECONDS,
                RESOLVE_TIMEOUT_MESSAGE,
            )
        _log_review_event(payload, result, t0, "resolve", [])
        _log_usage(_usage_entry(payload, result, t0, "resolve"))
        return result
    except HarnessError as exc:
        err = {"status": "error", "errors": [{"reason": str(exc)}]}
        _log_review_event(payload, err, t0, "resolve", [])
        _log_usage(_usage_entry(payload, err, t0, "resolve"))
        return JSONResponse(status_code=502, content=err)
    except Exception as exc:
        logger.exception("harness internal error (resolve)")
        err = {"status": "error", "errors": [{"reason": f"目标解析失败: {exc}"}]}
        _log_review_event(payload, err, t0, "resolve", [])
        _log_usage(_usage_entry(payload, err, t0, "resolve"))
        return JSONResponse(status_code=400, content=err)

# T109：反馈文件上限与读改写锁。热文件保持可整读的 JSON（挖掘脚本按数组读），
# 超限的旧条目不再静默丢弃，改逐行追加进 harness_feedback.archive.jsonl（同目录，
# 挖掘脚本把该路径当 argv 传入即可读归档）。锁为进程内锁：本服务单进程单事件轮，
# 临界区内无 await 本不会交错，锁是多线程派发/未来多 worker 演化时的保险
# （多进程部署不在此保护范围——本应用是本地单用户服务，不上多 worker）。
_FEEDBACK_MAX = 2000
_FEEDBACK_LOCK = threading.Lock()


@router.post("/graph/feedback")
async def graph_feedback(request: Request):
    """收集用户对 harness 回答的反馈（阶段 0）：存到 data/harness_feedback.json。

    T109：读-改-写全程持 _FEEDBACK_LOCK（并发请求不再互相覆盖丢条目）；超
    _FEEDBACK_MAX 的旧条目追加进归档 jsonl；条目另带 device_id/模型名/操作
    明细——不再依赖 event_id join 事件日志才能归因（旧客户端/匿名反馈也有
    模型名与操作可看）。"""
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        from src.server.config import DATA_DIR
        model_raw = payload.get("model")
        model_name = str((model_raw or {}).get("model") or "") if isinstance(model_raw, dict) else str(model_raw or "")
        ops = payload.get("operations") if isinstance(payload.get("operations"), list) else []
        entry = {
            "ts": round(time.time(), 3),
            "kind": str(payload.get("kind") or "bad")[:10],
            "instruction": str(payload.get("instruction") or "")[:500],
            "summary": str(payload.get("summary") or "")[:1000],
            "ops_count": _safe_int(payload.get("ops_count") or 0, 0),
            "phase": str(payload.get("phase") or "")[:20],
            "note": str(payload.get("note") or "")[:500],
            "session_id": str(payload.get("session_id") or "")[:100],
            # T96 反馈归因：挂上事件 id 与 Φ 会话 id，挖矿/排障时可 join 事件日志
            # 拿到模型名、提示词与操作明细（不再是孤儿数据）
            "event_id": str(payload.get("event_id") or "")[:48],
            "phi_session_id": str(payload.get("phi_session_id") or "")[:80],
            # T109 归因三件套：设备号、模型名（前端随条目上送的当轮模型）、
            # 操作明细（截前 20 条，与事件日志 operations 同口径）；接受
            # {model:...} 形状与裸字符串两种（旧客户端/直调都容）
            "model": model_name[:100],
            "device_id": str(payload.get("device_id") or payload.get("deviceId") or "")[:80],
            "operations": ops[:20],
        }
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        path = DATA_DIR / "harness_feedback.json"
        archived = 0
        with _FEEDBACK_LOCK:
            items = []
            if path.exists():
                try:
                    items = json.loads(path.read_bytes().decode("utf-8"))
                except Exception as exc:
                    # 496：读/解码/解析失败绝不能当空历史继续写。坏文件先原子
                    # 改名备份（原文一字不动），再把能救的条目逐条 append 进归档；
                    # 救不出（半截 JSON / 非 UTF-8）则把原文包成一条 JSON 行归档，
                    # 保持归档 jsonl「每行一条 JSON」格式不变。全程留痕。
                    logger.warning("反馈文件读/解码失败，先隔离再重建（历史不丢）: %s (%s)", path, exc)
                    corrupt_bytes = b""
                    try:
                        corrupt_bytes = path.read_bytes()
                    except Exception:
                        logger.exception("读取坏反馈文件失败: %s", path)
                    try:
                        backup = path.with_name(f"harness_feedback.corrupt-{int(time.time() * 1000)}.json")
                        path.replace(backup)   # 原子改名，原文保底
                        logger.warning("坏反馈文件已改名备份到 %s", backup)
                    except Exception:
                        logger.exception("备份坏反馈文件失败: %s", path)
                    rescued = []
                    try:
                        maybe = json.loads(corrupt_bytes.decode("utf-8-sig"))
                        if isinstance(maybe, list):
                            rescued = maybe
                    except Exception:
                        pass   # 半截 JSON / 非 UTF-8：走下面的原文归档
                    archive_path = DATA_DIR / "harness_feedback.archive.jsonl"
                    try:
                        with open(archive_path, "a", encoding="utf-8") as af:
                            if rescued:
                                for old in rescued:
                                    af.write(json.dumps(old, ensure_ascii=False) + "\n")
                                archived += len(rescued)
                            else:
                                af.write(json.dumps({
                                    "_corrupt": True,
                                    "ts": round(time.time(), 3),
                                    "raw": corrupt_bytes.decode("utf-8", errors="replace")[:10000],
                                }, ensure_ascii=False) + "\n")
                                archived += 1
                        logger.warning("坏反馈文件内容已归档 %d 条到 %s", archived, archive_path)
                    except Exception:
                        logger.exception("坏反馈文件归档失败: %s", archive_path)
                    items = []
            if not isinstance(items, list):
                items = []
            items.append(entry)
            if len(items) > _FEEDBACK_MAX:
                dropped = items[:-_FEEDBACK_MAX]
                items = items[-_FEEDBACK_MAX:]
                try:
                    with open(DATA_DIR / "harness_feedback.archive.jsonl", "a", encoding="utf-8") as af:
                        for old in dropped:
                            af.write(json.dumps(old, ensure_ascii=False) + "\n")
                    archived += len(dropped)
                except Exception:
                    logger.exception("超上限反馈条目归档失败")
            # 496：临时文件 + os.replace 原子替换，绝不半截覆盖热文件（挖掘脚本
            # 与下一次请求都只会看到「旧版」或「完整新版」之一）。
            tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
            try:
                tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, path)
            except Exception:
                try:
                    tmp.unlink()
                except Exception:
                    pass
                raise
        # 同步在 Φ 会话事件日志里落一条 feedback 事件（关联 review 事件 id），
        # 会话文件里就能看到「请求→应用→反馈」的完整链条
        phi_sid = str(payload.get("phi_session_id") or "")[:80]
        if valid_session_id(phi_sid):
            append_event(phi_sid, {
                "id": new_event_id(),
                "type": "feedback",
                "session_id": phi_sid,
                "event_id": str(payload.get("event_id") or "")[:48],
                "kind": entry["kind"],
                "note": entry["note"],
                "model": entry["model"],
            })
        return {"status": "ok", "count": len(items), "archived": archived}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"status": "error", "errors": [{"reason": str(exc)}]})


# ===== 节点工坊草稿（2026-10-20，创造模式重做 P1/P2）=====
# 独立路由：只产一份配方草稿（补丁合并＋归一化＋字段级校验），不产图操作、
# 不碰画布、不写配方库——与 Φ 的 review/preset 链路完全解耦（计划 3.4 节）。
# 失败协议沿用本文件既有口径：业务结果 200＋status，传输层/上游故障才用真实码。

# B（2026-10-25）能力反射：枚举/上限/默认值全部从 schema 属主 recipes.py 派生，
# 零模型调用。前端与将来的工具层「查能力」都走这一个口，别再各抄一份枚举。
@router.get("/recipe/capabilities")
async def recipe_capabilities_endpoint():
    from .recipe_templates import template_catalog
    from .recipes import recipe_capabilities

    return {
        "status": "ok",
        "capabilities": recipe_capabilities(),
        "templates": template_catalog(),
    }


@router.post("/recipe/draft")
async def recipe_draft(request: Request):
    t0 = time.time()
    payload = {}
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        from .recipe_draft import draft_recipe

        with harness_session_bucket(_payload_session(payload)):
            result = await draft_recipe(
                instruction=str(payload.get("instruction") or ""),
                draft=payload.get("draft"),
                model=payload.get("model"),
                mode=str(payload.get("mode") or "patch"),
                history=payload.get("history"),
                user_recipes=payload.get("user_recipes"),
                level=str(payload.get("level") or ""),
                thinking=str(payload.get("thinking") or ""),
                max_tokens=payload.get("max_tokens"),
            )
        _log_usage(_usage_entry(payload, result, t0, "recipe_draft"))
        return result
    except HarnessError as exc:
        err = {"status": "error", "errors": [{"reason": str(exc)}], "say": str(exc)}
        _log_usage(_usage_entry(payload, err, t0, "recipe_draft"))
        return JSONResponse(status_code=502, content=err)
    except Exception as exc:
        logger.exception("harness internal error (recipe draft)")
        err = {"status": "error", "errors": [{"reason": f"harness 内部错误: {exc}"}], "say": f"harness 内部错误: {exc}"}
        _log_usage(_usage_entry(payload, err, t0, "recipe_draft"))
        return JSONResponse(status_code=500, content=err)


# ===== 工坊 C1/C2（2026-10-25）：Φ 自助调优的工具循环——服务端只代理模型调用 =====
# 前端每步把「对话＋工具回灌」发上来，这里剔掉客户端 system、换上服务端固定的
# 工坊系统提示词，带九个工具（workshop_tools.build_workshop_tools）非流式调一次
# 模型，把 {content, tool_calls} 原样还回去。**工具在浏览器执行**（配方库在
# localStorage、画布在内存），本路由不执行任何工具——见 harness/workshop_agent.py。
@router.post("/workshop/step")
async def workshop_step(request: Request):
    t0 = time.time()
    payload = {}
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        from .workshop_agent import workshop_step_call

        with harness_session_bucket(_payload_session(payload)):
            result = await workshop_step_call(
                messages=payload.get("messages"),
                model=payload.get("model"),
                thinking=str(payload.get("thinking") or ""),
                max_tokens=payload.get("max_tokens"),
            )
        _log_usage(_usage_entry(payload, result, t0, "workshop_agent"))
        return result
    except HarnessError as exc:
        err = {"status": "error", "errors": [{"reason": str(exc)}], "say": str(exc)}
        _log_usage(_usage_entry(payload, err, t0, "workshop_agent"))
        return JSONResponse(status_code=502, content=err)
    except Exception as exc:
        logger.exception("harness internal error (workshop step)")
        err = {"status": "error", "errors": [{"reason": f"harness 内部错误: {exc}"}], "say": f"harness 内部错误: {exc}"}
        _log_usage(_usage_entry(payload, err, t0, "workshop_agent"))
        return JSONResponse(status_code=500, content=err)


# ===== 工坊 C3（2026-10-25）：内容初筛——结构体检通过后的一次评分调用 =====
# 与 /workshop/step 分工：step 代理「带工具表」的循环调用（工具在浏览器执行）；
# critic **不带 tools**、json_mode 出一个评分 JSON，服务端抄 recipe_draft 样板
# 清洗（extract_json→schema 清洗→坏回包降级 warn＋score:-1，不是报错——主流程
# 不因 critic 挂掉而断）。前端只在 Φ 循环体检通过后调一次（rwAutoTune 与手动
# 档不加，C3 只进 Φ 循环）。
@router.post("/workshop/critic")
async def workshop_critic(request: Request):
    t0 = time.time()
    payload = {}
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": "请求体必须为 JSON 对象"}]})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"status": "error", "errors": [{"reason": f"请求不是合法 JSON: {exc}"}]})
    try:
        from .workshop_critic import workshop_critic_call

        with harness_session_bucket(_payload_session(payload)):
            result = await workshop_critic_call(
                output=payload.get("output"),
                recipe_name=payload.get("recipe_name"),
                materials_summary=payload.get("materials_summary"),
                model=payload.get("model"),
                thinking=str(payload.get("thinking") or ""),
                max_tokens=payload.get("max_tokens"),
            )
        _log_usage(_usage_entry(payload, result, t0, "workshop_critic"))
        return result
    except HarnessError as exc:
        err = {"status": "error", "errors": [{"reason": str(exc)}], "say": str(exc)}
        _log_usage(_usage_entry(payload, err, t0, "workshop_critic"))
        return JSONResponse(status_code=502, content=err)
    except Exception as exc:
        logger.exception("harness internal error (workshop critic)")
        err = {"status": "error", "errors": [{"reason": f"harness 内部错误: {exc}"}], "say": f"harness 内部错误: {exc}"}
        _log_usage(_usage_entry(payload, err, t0, "workshop_critic"))
        return JSONResponse(status_code=500, content=err)
