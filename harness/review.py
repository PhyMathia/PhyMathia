"""Model-backed review flow for the independent harness.

Supports two operation submission modes:
- tools (function calling): preferred, more stable; the model emits tool_calls
  which are converted into the internal operation contract;
- json (free-form JSON): fallback for providers without function-calling
  support, or when tools requests fail.
"""

from __future__ import annotations

import asyncio
import contextvars
import hashlib
import json
import logging
import os
import re
import time
from contextlib import contextmanager
from typing import Any, Dict, Optional

import httpx

from server.http_client import get_http_client
from server.llm_common import (
    PROVIDER_BASE_URLS,
    estimate_tokens,
    opencode_gateway_headers,
    resolve_api_key,
    thinking_request_params,
    upstream_error_detail,
    validate_model_target,
)

# 2026-10-04 拆分（T163）：相位/意图识别、历史格式化、KB 检索源、图操作合成与
# tool_call 归一等纯辅助移入姊妹模块，此处 re-import 保持调用方与 tests 导入路径不变。
# tests 在本模块对象上 monkeypatch 的名字（_call_model/_stream_chat_completions/
# _resolve_model/_selfcheck_ops/_log_context_metrics/usage_stats/预算常量等）及其
# 全部调用方留守本文件——补丁打到重导出空壳上会静默失效，这是拆分的红线。
from .review_phase import (
    EVALUATE_HINTS,
    APPLY_HINTS,
    MODIFY_HINTS,
    EXPAND_HINTS,
    TOOLS_USER_HINT,
    TOOLS_AUTO_HINT,
    READONLY_TOOLS_HINT,
    DRY_RUN_HINT_PHASES,
    DRY_RUN_TOOLS_HINT,
    HARNESS_CHAT_TOOLS_HINT,
    SKILL_TOOLS_HINT,
    _REFUSAL_MARKERS,
    _has_edit_intent,
    _refusal_explained,
    _detect_phase,
    UNDO_HINTS,
    _detect_undo_intent,
    _is_unambiguous_undo,
    _filter_inverse_by_targets,
    _undo_scope,
)
from .review_history import (
    HISTORY_KEEP_RECENT,
    _history_block,
    _clamp_display_summary,
    _extract_summary_from_json_shell,
    _looks_like_machine_text,
)
from .review_kb import _load_kb_file, _load_user_kb
from .review_ops import (
    _JOURNAL_MESSAGE_CAP,
    _JOURNAL_RAW_CAP,
    _JOURNAL_REASONING_CAP,
    _merge_post_ops,
    _complete_expand_chains,
    _auto_connect_isolated,
    _fallback_summary,
    _summarize_errors,
    _focus_subgraph,
    _journal_raw_dict,
    _journal_roundtrip,
    _tool_call_name_args,
    _readonly_batch,
    _assistant_tool_message,
    _readonly_call_arg,
    _readonly_tool_label,
    SCOPE_GATE_PHASES,
    split_ops_by_scope,
    scope_drop_warnings,
)

def _compact_snapshot(snapshot: Dict[str, Any], focus_node_ids) -> Dict[str, Any]:
    """Trim non-focus node content for large snapshots; raise when still too big."""
    if len(json.dumps(snapshot, ensure_ascii=False)) <= MAX_SNAPSHOT_CHARS:
        return snapshot
    focus = {str(item) for item in (focus_node_ids or [])}
    for node in snapshot.get("nodes", []):
        if node.get("id") in focus or node.get("kind") == "ai_eval":
            continue
        node["content"] = str(node.get("content") or "")[:NON_FOCUS_CONTENT_CHARS]
        node["formula"] = ""
    if len(json.dumps(snapshot, ensure_ascii=False)) > MAX_SNAPSHOT_HARD_CHARS:
        count = len(snapshot.get("nodes") or [])
        raise HarnessError(f"快照过大（{count} 个节点），请先选中局部节点或缩小范围后再让 AI 修改")
    return snapshot
from server import usage_stats  # 共享层：token 用量与缓存命中计量落盘

# harness 无会话上下文，按进程派生稳定 id（2026-10-01 起降级为兜底桶）：
# 请求带合法 Φ 会话 id 时分桶走会话键（见 _harness_session_key），进程级 id
# 只在缺失/非法时兜底；也是计量记录里 harness 调用的兜底会话桶标识
_HARNESS_SESSION_ID = "phymathia-harness-" + str(os.getpid())

# Φ 分桶按会话（2026-10-01）：同一 Φ 会话的请求落同一网关缓存桶
# （x-opencode-session 头与计量 sessionId 同源），保住网关侧缓存亲和，跨会话
# 不再互相挤占。api 层在调用 review_graph/resolve_focus 前经
# harness_session_bucket 置入按请求的会话 id，_call_model 读取后消毒；
# 非法/缺失回退上面的进程级 _HARNESS_SESSION_ID。
_HARNESS_SESSION_KEY: contextvars.ContextVar = contextvars.ContextVar(
    "phymathia_harness_session_key", default=""
)


def _harness_session_key(raw: str) -> str:
    """消毒 Φ 会话分桶键：1~64 位字母/数字/下划线/连字符原值直用，否则
    （空、超长、含空格或特殊字符）回退进程级 _HARNESS_SESSION_ID——非法值
    不进网关头与计量记录。"""
    raw = str(raw or "").strip()
    if raw and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", raw):
        return raw
    return _HARNESS_SESSION_ID


@contextmanager
def harness_session_bucket(raw: str):
    """api 层专用：请求处理期间把 Φ 会话 id 置为网关分桶键，退出复位。

    走 ContextVar 而非显式传参：review_graph 到 _call_model 的链路穿过
    _counted_call/_summarize_history/_selfcheck_ops 多个内部函数，且模型调用
    桩是固定签名（多余 kwargs 直接 TypeError，见 _counted_call 上方拍板）。"""
    token = _HARNESS_SESSION_KEY.set(str(raw or ""))
    try:
        yield
    finally:
        _HARNESS_SESSION_KEY.reset(token)

from .core import (
    MAX_OPERATIONS,
    MAX_SNAPSHOT_CHARS,
    MAX_SNAPSHOT_HARD_CHARS,
    NON_FOCUS_CONTENT_CHARS,
    build_inverse_ops,
    build_next_snapshot,
    diff_snapshots,
    normalize_snapshot,
)
from .selfcheck import (
    SELFCHECK_TOOL,
    build_selfcheck_messages,
    normalize_checklist,
    parse_selfcheck,
    parse_selfcheck_tool,
    verify_checklist,
)
from .semantic import (
    rank_recipes_for_instruction,
    semantic_kb_recall,
    semantic_node_recall,
)
from .semantics import find_isolated_created_nodes, find_missing_expansion_chains, rule_selfcheck
from .json_utils import extract_json, repair_json, strip_reasoning
from .prompts import (
    build_confirm_messages,
    HARNESS_CHAT_REDLINE,
    HARNESS_COACH_REPORT_PROMPT,
    _level_requirement,
    _pedagogy_suffix,
    strip_pedagogy_suffix,
    build_apply_messages,
    build_coach_stats_block,
    build_evaluate_messages,
    build_expand_messages,
    build_forge_messages,
    build_preset_messages,
    build_resolve_messages,
    build_review_messages,
)
from .skill_forge import execute_skill_tool
from .tools import (
    DRY_RUN_TOOL_NAME,
    KB_TOOL_NAMES,
    READONLY_TOOL_NAMES,
    SKILL_TOOL_NAMES,
    _graph_stats,
    build_tools,
    execute_readonly_tool,
    normalize_ask_questions,
    parse_tool_calls,
)

logger = logging.getLogger("harness.review")

# 查询循环步数上限：达到后剥掉只读工具并明示模型直接出方案，防失控。
MAX_TOOL_STEPS = 8
# 试改自检轮数上限（2026-10-25 方向 1，DSH 对照）：与工坊「试跑总闸 2」同一
# 哲学——验证环免费但步数有闸，防止弱模型在试改上无限循环烧预算。
DRY_RUN_MAX_ROUNDS = 2


def _clarify_result_payload(
    summary: str,
    clarify: Dict[str, Any],
    current: Dict[str, Any],
    call_counter: Dict[str, int],
    last_raw: str,
    reasoning_seen: Dict[str, bool],
    fallback_used: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """T263 访谈协议：追问结果统一出口——ask_user 工具通道与 JSON clarify 通道共用。

    追问轮不产出任何操作（operations 空批），问题文本随 clarify.questions 返回前端
    （前端渲染进气泡并写进历史，下一轮模型才看得见问过什么——多轮不失忆的命根子）。
    """
    result: Dict[str, Any] = {
        "status": "clarify",
        "summary": summary or "需要向你确认一下",
        "clarify": clarify,
        "operations": [],
        "next_snapshot": current,
        "diff": [],
        "errors": [],
        "warnings": [],
        "raw_has_ops": False,
        "model_calls": call_counter["n"],
        "out_chars": len(last_raw),
        "reasoning_stripped": reasoning_seen["hit"],
    }
    if fallback_used:
        result["fallback_used"] = dict(fallback_used)
    return result
# 单条查询结果回灌的字符上限（超长截断打标，护住上下文预算）
_TOOL_RESULT_CHARS = 4000
# 技能工坊四工具的回灌上限（499）：read_skill 必须把整篇正文给模型——此前 4000 总闸
# 配合 skill_forge 的 3000 读截，正文超 3000 字的技能被模型改一处再装回即永久丢尾。
# 正文硬上限是 skill_registry.LIMITS["body"]（20000），放宽到「整篇正文＋字段信封」
# 装得下的量级；其余相位不受影响（read_node/检索结果仍按 _TOOL_RESULT_CHARS 收）。
_SKILL_TOOL_RESULT_CHARS = 24000
_TOOL_CLIP_MARKER = "…（已截断）"


def _clip_json_value(value, budget: int):
    """把超预算的 JSON 值按结构截到 budget 字符内（499）。

    列表丢尾条、字符串掐尾、字典按子值占比分预算递归——产出永远是合法 JSON，
    截断处就地打 _TOOL_CLIP_MARKER 标，模型不再收到半截（语法已断）的 JSON。
    截不动（单值连标记都装不下 / 占比分完仍超）返回 None，调用方退回老硬切。
    只读返回新容器，不动入参。"""
    def ser(v) -> str:
        return json.dumps(v, ensure_ascii=False)

    if len(ser(value)) <= budget:
        return value
    if isinstance(value, str):
        keep = budget - len(ser(_TOOL_CLIP_MARKER)) - 2  # 减去包裹引号
        if keep <= 0:
            return None
        return value[:keep] + _TOOL_CLIP_MARKER
    if isinstance(value, list):
        for k in range(len(value), 0, -1):
            cand = value[:k] + ([_TOOL_CLIP_MARKER] if k < len(value) else [])
            if len(ser(cand)) <= budget:
                return cand
        return [_TOOL_CLIP_MARKER] if len(ser([_TOOL_CLIP_MARKER])) <= budget else None
    if isinstance(value, dict):
        marker_len = len(ser(_TOOL_CLIP_MARKER))
        # 第一遍：装得下的原样保留；超预算值按占比分预算递归截
        sizes = {key: len(ser(sub)) for key, sub in value.items()}
        total = max(1, sum(sizes.values()))
        out = {}
        flexible = []  # 已截过、还能再收紧的键
        for key, sub in value.items():
            share = max(marker_len + 16, int(budget * sizes[key] / total))
            if sizes[key] <= share:
                out[key] = sub
            else:
                clipped = _clip_json_value(sub, share)
                if clipped is None:
                    return None
                out[key] = clipped
                flexible.append(key)
        # 第二遍：小键的结构开销累积超支时，收紧最大的可压缩键补差——
        # 不丢键（丢最大键＝丢掉刚截出来的正文，信封字段反而全保留）
        for _ in range(16):
            over = len(ser(out)) - budget
            if over <= 0 or not flexible:
                break
            biggest = max(flexible, key=lambda k: len(ser(out[k])))
            target = max(marker_len + 16, len(ser(out[biggest])) - over - 8)
            clipped = _clip_json_value(value[biggest], target)
            if clipped is None or len(ser(clipped)) >= len(ser(out[biggest])):
                flexible.remove(biggest)
                continue
            out[biggest] = clipped
        if len(ser(out)) <= budget:
            return out
        # 仍超（键多而碎、全部贴地）：丢信息量最小的短值键打标兜底
        dropped = False
        for key in sorted(list(out.keys()), key=lambda k: len(ser(out.get(k)))):
            if len(ser(out)) <= budget or len(out) <= 2:
                break
            out.pop(key)
            dropped = True
        if dropped:
            out.setdefault(_TOOL_CLIP_MARKER, _TOOL_CLIP_MARKER)
        return out if len(ser(out)) <= budget else None
    return None


def _clip_tool_result_text(text: str, limit: int) -> str:
    """工具结果回灌截断入口（499）：结果都是 json.dumps 的产物，先试按结构截成
    仍合法的 JSON；解析失败（非 JSON 保险丝）或结构截不动才退回老硬切。"""
    if len(text) <= limit:
        return text
    try:
        data = json.loads(text)
    except Exception:
        return text[:limit] + "…（结果过长已截断）"
    clipped = _clip_json_value(data, limit)
    if clipped is None:
        return text[:limit] + "…（结果过长已截断）"
    return json.dumps(clipped, ensure_ascii=False)
# 同批混入的编辑类调用统一延迟到最终方案，不执行（一次批次只处理查询）
_DEFERRED_TOOL_RESULT = {
    "deferred": True,
    "note": "编辑操作已暂存；请基于以上查询结果，在准备好后单独输出编辑类工具调用作为最终方案",
}
_TOOL_STEP_LIMIT_NOTICE = (
    f"查询步数已达上限（{MAX_TOOL_STEPS} 步），请基于已获得的信息直接给出最终答案"
    "（编辑类工具调用或最终 JSON；答疑模式直接用文字回答），不要再查询。"
)
# forge 变体（494）：技能工坊里没有「编辑类工具调用／最终 JSON」那套语境——步数到顶
# 后连技能工具也一并收起，能做的只剩给结论文字，通告别再把模型往工具调用上引
_TOOL_STEP_LIMIT_NOTICE_FORGE = (
    f"查询步数已达上限（{MAX_TOOL_STEPS} 步），查询与技能工具都已收起——"
    "请基于已读到的格式说明与现役技能直接给出结论文字（这条技能怎么改、要不要装），"
    "不要再查询。"
)


def _tool_step_limit_notice(phase: str) -> str:
    return _TOOL_STEP_LIMIT_NOTICE_FORGE if str(phase or "") == "forge" else _TOOL_STEP_LIMIT_NOTICE


# ---- T94（评审路线 #9）上下文预算与自动压缩 ----
# 长会话后期模型失忆的根因：历史只做「最近 6 条详细 + 更早压一行」，前面聊定的
# 方案被窗口滚掉，且历史条数、快照大小、system 上下文三者互相独立、无统一预算。
# 这里给 system+user（含历史块）一个总账：超条数或超预算就把更早条目摘要压缩，
# 摘要失败降级回既有截断行为，绝不阻断主流程。
# 预算按 estimate_tokens 模型侧口径（与前端同口径）取 24000，给前端 30000 硬拦截
# 线留出工具回灌结果与模型输出的余量。
HARNESS_CONTEXT_BUDGET_TOKENS = 24000
# 历史条数超过该值即触发压缩（保留最近 HISTORY_KEEP_RECENT 条原文）
HISTORY_COMPACT_TRIGGER_ENTRIES = 12
# 摘要调用 max_tokens；摘要正文落库前再按字符数硬截（防上游无视 max_tokens 超长输出）
HISTORY_SUMMARY_MAX_TOKENS = 300
HISTORY_SUMMARY_MAX_CHARS = 400
# 压缩后重算仍超预算时，硬截到「摘要 + 最近 _HISTORY_HARD_KEEP 条」
_HISTORY_HARD_KEEP = 4
# 进程内摘要缓存：key=sha1(json(older)+模型名) → 摘要文本。上限 64 条挤掉最旧，
# 同历史重复请求（重试/换模型候选重开 attempt 前已压缩一次，同进程再次请求）不再调模型。
_HISTORY_SUMMARY_CACHE: Dict[str, str] = {}
_HISTORY_SUMMARY_CACHE_LIMIT = 64

# 流式进度事件里的阶段中文名（发给前端状态条）
_PHASE_LABELS = {
    "normal": "审阅整理",
    "evaluate": "生成评价",
    "apply": "应用建议",
    "expand": "拓展进阶",
    "preset": "创造模式",
    "forge": "造技能",
    "chat": "答疑模式",
    "coach": "课程表体检",
    "undo": "撤销回滚",
}

# ---- 阶段1（2026-10-19）「先对齐、再动手」三常数（计划 §2 拍板默认值）----
# 复述确认触发线：单批操作数 ≥CONFIRM_MIN_OPS，或范围硬闸观察到越界企图；
# 复述由规则触发而非模型自觉——「多一道确认」不是「意图识别自动执行」（D-R6 相容）。
CONFIRM_MIN_OPS = 4
CONFIRM_PHASES = ("normal", "apply", "coach", "expand")
# 大批拆分段大小（前端按此渲染分段卡、逐段应用）；超过 BATCH_OVERSIZED_OPS 的
# 超巨批次额外给「缩小范围」建议（「快照过大」报错的体验化版本）。
BATCH_SEGMENT_OPS = 8
BATCH_OVERSIZED_OPS = 24

# 相位默认思考档（T97，2026-09-30）已于 2026-11-13 退役：用户拍板「六个功能思考
# 强度完全统一」，Φ 不再按 evaluate/preset/apply=high、chat=low 自动调深度。
# 现在思考档唯一来源＝前端槽位档位（槽空跟随主槽）与 Φ 面板按钮的显式覆盖，
# 见 _apply_thinking_default（函数名保留，兼容 recipe_draft / workshop_* 的调用点）。

# ---- T412：空正文轮（推理模型把输出预算全花在思维链上）的恢复档 ----
# 实测 glm-5.3-flash 编辑相位 84s/76s 的 completion_tokens 恰好等于上限 4000、
# 正文零字符——同一预算原样重发只会再空一次（基线 18 条中 2 条＋复跑 3 条同型）。
# 因此命中一次就只把**重试那一轮**的思考档压到 low：正常轮零变化，不牺牲其他
# 场景的思考质量（备份方向②「编辑相位整体降档」会让每次改图都变浅，不采纳）。
RETRY_THINKING_LEVEL = "low"
_REASONING_ONLY_RETRY_REASON = (
    "上一轮没有正式回复：整轮输出都花在思考上，正文为空。"
    "请直接给出结果——需要改图就调用工具提交 operations，"
    "不需要改图就用一两句话说明结论；不要只输出思考过程。"
)
_EMPTY_REPLY_RETRY_REASON = (
    "上一轮正文为空，没有给出任何结果。请直接给出结果——"
    "需要改图就调用工具提交 operations，不需要改图就用一两句话说明结论。"
)


class HarnessError(RuntimeError):
    pass


# ---- 步骤 5（2026-12-12）：错误类型统一口径 ----
# usage 行与事件日志共用这一份分类，别在各脚本里再写一套正则：
# auth（鉴权）／rate_limit（限流）／timeout（超时）／model_unavailable（上游 5xx）／
# model_config（provider/地址配置）／bad_request（400）／context_limit（快照/预算）／
# internal（harness 自身异常）／parse（模型输出解析失败）。
# 顺序即优先级：401/429/超时要先于泛化的 4xx/5xx；未知文本落 unknown。
_ERROR_KIND_RULES = (
    ("auth", re.compile(
        r"\b40[13]\b|invalid api key|unauthorized|autherror|invalid credential|"
        r"credential|token expired|invalid token|access token|bearer|"
        r"令牌|身份验证|鉴权|认证|密钥|无权限", re.I)),
    ("rate_limit", re.compile(
        r"\b429\b|rate limit|freeusagelimit|too many requests|quota|限流|额度", re.I)),
    ("timeout", re.compile(r"timeout|timed out|超时|已停止", re.I)),
    ("model_config", re.compile(
        r"unknown provider|base_url|not configured|请先配置|未配置|模型配置|"
        r"invalid model", re.I)),
    ("model_unavailable", re.compile(
        r"\b50[0-4]\b|server_error|service unavailable|upstream request failed|"
        r"overloaded|模型不可用|上游模型不可用", re.I)),
    ("bad_request", re.compile(
        r"\b400\b|bad request|invalid_request|请求参数|request invalid", re.I)),
    ("context_limit", re.compile(r"快照过大|图太大|token|预算|上下文", re.I)),
    ("internal", re.compile(r"内部错误|internal|nonetype|has no attribute", re.I)),
    ("parse", re.compile(r"解析|parse|json|缺少有效内容|截断", re.I)),
)


def classify_harness_error(value: Any) -> str:
    """把上游/内部错误文本归到稳定小类（见 _ERROR_KIND_RULES）。

    只做文本归类，不改变抛错与重试语义；空文本返回空串（不算错误）。
    """
    text = str(value or "")
    if not text.strip():
        return ""
    for kind, pattern in _ERROR_KIND_RULES:
        if pattern.search(text):
            return kind
    return "unknown"


# ---- T95 上游容错：瞬时失败静默重试 ----
# 线上实测（1432 次调用 358 次失败）里 429/503 与网络超时占大头，属可自愈的
# 瞬时故障；此前一律直接抛给用户。退避序列最多 2 次重试；Retry-After 优先，
# 毫秒级封顶防止上游给出离谱等待。测试用 monkeypatch 注入 (0, 0) 免真睡。
_RETRY_DELAYS = (1.0, 3.0)
_RETRY_AFTER_CAP = 30.0
_RETRYABLE_STATUS_CODES = (429, 503)


def _parse_retry_after(resp) -> Optional[float]:
    """上游 Retry-After 头（秒数形式）解析，封顶 _RETRY_AFTER_CAP；无/非法返回 None。

    HTTP-date 形式（RFC 7231 允许）不做时钟推算，直接回落退避序列——
    多等一两秒无妨，解析错时间才危险。"""
    try:
        raw = resp.headers.get("Retry-After") if resp is not None else None
    except Exception:
        raw = None
    if raw is None:
        return None
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if value < 0:
        return None
    return min(value, float(_RETRY_AFTER_CAP))


def _retry_delay(round_index: int, retry_after: Optional[float] = None) -> float:
    """第 round_index 次重试的等待秒数：Retry-After 优先，否则退避序列该次值。"""
    if retry_after is not None:
        return float(retry_after)
    delays = _RETRY_DELAYS or ()
    if 0 <= round_index < len(delays):
        return float(delays[round_index])
    return float(delays[-1]) if delays else 0.0


def _supports_required_tool_choice(provider: str) -> bool:
    """Providers that accept tool_choice="required" (some free/open proxies do not)."""
    return str(provider or "").strip().lower() in ("deepseek", "openai")


def _supports_json_mode(provider: str) -> bool:
    """Providers that accept response_format={"type":"json_object"}."""
    return str(provider or "").strip().lower() in ("deepseek", "openai")





def _resolve_model(model: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    model = model or {}
    provider = str(model.get("provider") or "deepseek").strip()
    model_name = str(model.get("model") or model.get("model_name") or "deepseek-chat").strip()
    base_url = str(model.get("base_url") or model.get("baseUrl") or "").strip()
    api_key = str(model.get("api_key") or model.get("apiKey") or "").strip()
    # 服务端密钥回退（唯一实现在 llm_common.resolve_api_key）：宽口径识别
    # opencode-go（hy3/hy3-preview 必须带 Bearer，否则上游返回 401 "Invalid
    # API key"），别家 env 都没配时末位回退 DEEPSEEK_API_KEY；免费 opencode
    # （zen/v1）不需要 key。前端可留空密钥，靠这里的环境变量兜底。
    api_key, env_key_used = resolve_api_key(provider, api_key, base_url, wide_go=True, deepseek_last_resort=True)
    if not base_url:
        base_url = PROVIDER_BASE_URLS.get(provider, "")
    if not model_name:
        raise HarnessError("模型名称不能为空")
    # 防 SSRF 外发 .env 密钥：与 main/documents/knowledge 同口径（唯一实现已
    # 下沉 llm_common.validate_model_target）——env 兜底 key 只允许发往官方
    # 域名，远程端点强制 https；base_url 为空时顺带回填 provider 默认地址。
    # harness 此前是唯一不校验的模块（T98），请求体写任意 base_url 就能把
    # .env 末位兜底的 DEEPSEEK_API_KEY 发过去。
    try:
        base_url = validate_model_target(provider, base_url, env_key_used)
    except ValueError as exc:
        raise HarnessError(str(exc)) from exc
    return {
        "provider": provider,
        "model": model_name,
        "base_url": base_url,
        "api_key": api_key,
        # T97 推理档位随 model dict 透传（_call_model 不新加形参——测试桩是
        # 固定签名）；相位默认在 review_graph 里补，这里只认模型条目自带值。
        "thinking": str(model.get("thinking") or ""),
    }


def _apply_thinking_default(target: Dict[str, Any], thinking: str) -> None:
    """思考档覆盖（2026-11-13 C）：显式 payload.thinking 优先，其余一律保留
    _resolve_model 里的模型条目自带值（通常为空＝不发思考参数）。

    旧 T97 相位默认（PHASE_THINKING）已退役——它让 Φ 与其余五功能用了两套规则，
    且同一个空值在前端既表示「跟随主槽」又表示「交给相位默认」，界面与实际发送
    对不上。现在六个功能统一跟随槽位档位，Φ 面板按钮仍是显式覆盖出口。
    primary 与备用候选共用（T95 换模型后必须对候选重新应用一遍）。"""
    if thinking:
        target["thinking"] = thinking


def _lower_thinking_for_retry(target: Dict[str, Any]) -> bool:
    """T412：空正文轮命中后，把**重试轮**的思考档压到 low。

    只改传入的模型副本（调用方每次重试前从 resolved_model 复制），正常轮与
    critic/复述调用都维持原档。返回是否真的改了档：

    - ``off``：用户已关思考，再「降档」反而会把它重新打开，不碰；
    - ``low``：已是最低档，不重复降。
    """
    level = str(target.get("thinking") or "").strip().lower()
    if level in ("off", "low"):
        return False
    target["thinking"] = RETRY_THINKING_LEVEL
    return True


def _sanitize_fallback_models(raw: Any) -> Optional[list]:
    """T95 备用模型清洗：至多 2 个，每项只留四字段（全部 str 化），缺 model 整项丢弃。

    前端开关关闭时 payload 根本不带该字段；打开时才出现——但服务端不能信前端
    形状（与 _resolve_model 同款的非法即拒），未知字段一并剥掉，thinking 不在
    备用契约里（换模型后按相位默认重新解析）。无效/空列表 → None＝不启用。"""
    if not isinstance(raw, list):
        return None
    cleaned: list = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        model_name = str(item.get("model") or item.get("model_name") or "").strip()
        if not model_name:
            continue
        cleaned.append({
            "provider": str(item.get("provider") or "").strip(),
            "api_key": str(item.get("api_key") or item.get("apiKey") or "").strip(),
            "model": model_name,
            "base_url": str(item.get("base_url") or item.get("baseUrl") or "").strip(),
        })
        if len(cleaned) >= 2:
            break
    return cleaned or None


# 值得换模型的状态码：鉴权（401 可能是该 key 对上游无效）、超时、限流、上游 5xx。
# 400 不换——请求体/参数问题换谁都没用（T95 拍板）。步骤 5 复核：本口径已覆盖
# 「模型不可用/鉴权失败」；无 status_code 的网络类按 _fallback_worthy 视为可换。
# 注意超过单次 review 总时限时任务会被 api 层取消，来不及再走备用候选——这是
# 硬上限的代价，不再为兜底把用户等待时间翻倍。
_FALLBACK_STATUS_CODES = (401, 408, 429, 500, 502, 503, 504)


def _fallback_worthy(exc: BaseException) -> bool:
    """HarnessError 是否属于「换备用模型可能成功」的失败。无 status_code
    视为网络类（_call_model 已把 httpx 超时/断连归一成无码 HarnessError）。"""
    status = getattr(exc, "status_code", None)
    if status is None:
        return True
    try:
        return int(status) in _FALLBACK_STATUS_CODES
    except (TypeError, ValueError):
        return False


def _journal_fallback(
    journal: Optional[list],
    from_model: Optional[Dict[str, Any]],
    to_model: Optional[Dict[str, Any]],
    error: Optional[BaseException],
) -> None:
    """T96 journal：换备用模型时追一条 {stage:"fallback", from, to, error}。

    与模型往返条目同一仓库，由 api 层整体落盘（分析换模型率用）。"""
    if journal is None:
        return

    def _label(item: Optional[Dict[str, Any]]) -> str:
        item = item or {}
        provider = str(item.get("provider") or "")
        name = str(item.get("model") or item.get("model_name") or "")
        return f"{provider}/{name}" if provider else name

    try:
        journal.append({
            "stage": "fallback",
            "from": _label(from_model),
            "to": _label(to_model),
            "error": str(error or "")[:500],
        })
    except Exception:
        logger.debug("harness journal fallback append failed", exc_info=True)


async def _stream_chat_completions(client, url: str, headers: dict, body: dict, on_delta):
    """流式拉取入口：400 降级链与 main.py 代理侧同型、同序——先剥
    stream_options（只牺牲计量帧），再剥思考参数（配错供应商只是设置不生效），
    都不牺牲对话本身。任一级降级都打 warning 日志（可观测），实际拉取见
    _stream_chat_completions_once。"""
    thinking_keys = [
        key for key in ("reasoning_effort", "enable_thinking", "thinking", "think")
        if key in body
    ]
    for attempt in range(3):
        try:
            return await _stream_chat_completions_once(client, url, headers, body, on_delta)
        except HarnessError as exc:
            if getattr(exc, "status_code", None) != 400:
                raise
            if attempt == 0 and "stream_options" in body:
                body.pop("stream_options", None)
                logger.warning("harness: upstream rejected stream_options, retried without it")
                continue
            if thinking_keys:
                for key in thinking_keys:
                    body.pop(key, None)
                logger.warning(
                    "harness: upstream rejected thinking params %s, retried without them",
                    sorted(thinking_keys),
                )
                thinking_keys = []
                continue
            raise


async def _stream_chat_completions_once(client, url: str, headers: dict, body: dict, on_delta):
    """流式拉取 chat/completions：正文增量实时回调 on_delta，返回
    (与非流式同构的 message dict, 上游 usage 或 None)。

    兼容三类上游行为：
    - 标准 SSE（data: {...} / data: [DONE]）；
    - 忽略 stream 参数直接回整段 JSON（按非流式一次性解析，不视为错误）；
    - tool_calls 分片到达（按 index 重组 arguments）。
    """
    content_parts: list = []
    reasoning_parts: list = []
    tool_acc: Dict[int, Dict[str, Any]] = {}
    last_usage = None
    async with client.stream("POST", url, json=body, headers=headers, timeout=90.0) as resp:
        if resp.status_code != 200:
            detail = (await resp.aread()).decode("utf-8", "ignore")[:500]
            # T43：密钥失效附「换钥」引导（与主聊天同一份文案，llm_common 唯一事实源）
            err = HarnessError(upstream_error_detail(resp.status_code, detail))
            err.status_code = resp.status_code
            # T95：流式失败退避重试也要尊重 Retry-After（_call_model 读取该属性）
            err.retry_after = _parse_retry_after(resp)
            raise err
        if "text/event-stream" not in str(resp.headers.get("content-type") or ""):
            try:
                data = json.loads((await resp.aread()).decode("utf-8", "ignore"))
                message = data["choices"][0].get("message") or {}
            except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
                raise HarnessError("模型响应缺少有效内容") from exc
            return message, (data.get("usage") if isinstance(data, dict) else None)
        async for line in resp.aiter_lines():
            line = line.strip()
            if not line.startswith("data:"):
                continue
            payload_text = line[5:].strip()
            if payload_text == "[DONE]":
                break
            try:
                chunk = json.loads(payload_text)
            except json.JSONDecodeError:
                continue
            if isinstance(chunk, dict) and chunk.get("usage"):
                # include_usage 的计量帧 choices 为空，会在下方被跳过，先接住
                last_usage = chunk["usage"]
            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            text = delta.get("content")
            if text:
                content_parts.append(str(text))
                if on_delta is not None:
                    try:
                        on_delta(str(text))
                    except Exception:
                        pass
            reasoning = delta.get("reasoning_content")
            if reasoning:
                # 推理模型的思维链只单独攒（回退用），绝不混进正文增量
                reasoning_parts.append(str(reasoning))
            for frag in delta.get("tool_calls") or []:
                try:
                    idx = int(frag.get("index") or 0)
                except (TypeError, ValueError):
                    idx = 0
                slot = tool_acc.setdefault(
                    idx, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}}
                )
                if frag.get("id"):
                    slot["id"] = str(frag["id"])
                fn = frag.get("function") or {}
                if fn.get("name") and not slot["function"]["name"]:
                    slot["function"]["name"] = str(fn["name"])
                if fn.get("arguments"):
                    # 流式增量通常是 JSON 片段字符串，个别网关直接给对象——
                    # str(dict) 拼出单引号 repr，后续 repair_json 也救不回，
                    # 整批 ops 会被丢弃重试（09-20 修复）
                    chunk = fn["arguments"]
                    if isinstance(chunk, dict):
                        chunk = json.dumps(chunk, ensure_ascii=False)
                    slot["function"]["arguments"] += chunk
    message: Dict[str, Any] = {}
    content = "".join(content_parts)
    reasoning = "".join(reasoning_parts)
    if content:
        message["content"] = content
    if reasoning:
        message["reasoning_content"] = reasoning
    if tool_acc:
        message["tool_calls"] = [tool_acc[key] for key in sorted(tool_acc)]
    return message, last_usage


def _promote_reasoning(content: str, reasoning: Any) -> tuple:
    """正文为空时的思考字段兜底判定（_call_model 与消费端共用一条门槛）。

    返回 (cleaned, promoted, prose_only)：
    - 剥掉思考标签后能解析出 JSON → 提升为正文（有的推理模型把完整操作
      方案全文写进思考字段，不提升会白白丢掉真实输出）；
    - 裸散文式思维链（网关不带 <think> 标签直接下发）绝不提升——曾整段
      英文推理被当 summary 渲染进面板（2026-09-30），返回 prose_only=True。
    """
    alt = strip_reasoning(str(reasoning or ""))
    if not alt.strip():
        return content, False, False
    if extract_json(alt) is not None:
        return alt, True, False
    return content, False, True


# ===== 498：max_tokens 统一清洗/钳制（唯一口径，照抄 workshop_agent/critic）=====
# 坏输入落默认（T222，与 api._safe_int 同款）、`or default` 保住 0/空串走默认、
# 负数落 256 下限、超大值落 ceiling。各通道用自己的上限常量调本函数；
# _call_model 入口再用 MAX_TOKENS_HARD_CEILING 兜一道，任何路径都绕不过。
MIN_MAX_TOKENS = 256
MAX_TOKENS_HARD_CEILING = 32000


def clamp_max_tokens(value, default: int, ceiling: int) -> int:
    """把任意 payload 值清洗成 [MIN_MAX_TOKENS, ceiling] 内的 int。"""
    try:
        tokens = int(value or default)
    except (TypeError, ValueError):
        tokens = default
    return max(MIN_MAX_TOKENS, min(tokens, ceiling))


async def _call_model(
    messages: list,
    model: Dict[str, Any],
    max_tokens: int,
    tools: Optional[list] = None,
    tool_choice: Optional[str] = None,
    json_mode: bool = False,
    on_delta=None,
) -> Dict[str, Any]:
    """Call the chat completions endpoint and return content + tool_calls.

    on_delta 提供时走流式（SSE），正文增量实时回调（前端打字机预览）；
    返回值与非流式完全一致。

    T95 上游容错：429/503 与超时/断连静默退避重试（最多 _RETRY_DELAYS 次），
    流式已吐出增量则不重试；确定性失败（401/400 等）直接抛。"""
    url = f"{model['base_url'].rstrip('/')}/chat/completions"
    # Φ 分桶按会话（2026-10-01）：网关头与计量标签同源——取 api 层置入的按请求
    # Φ 会话 id，非法/缺失回退进程级 id
    session_key = _harness_session_key(_HARNESS_SESSION_KEY.get())
    headers = {"Content-Type": "application/json"}
    if model["api_key"] and model["provider"] != "opencode":
        headers["Authorization"] = f"Bearer {model['api_key']}"
    headers.update(opencode_gateway_headers(model["base_url"], session_key))
    body = {
        "model": model["model"],
        "messages": messages,
        "stream": on_delta is not None,
        "temperature": 0.2,
        # 498 兜底：上游各通道已按自己的 ceiling 钳过，这里再压一次全局硬顶，
        # 杜绝任何新增/绕过路径把 1e9 之类的离谱值原样发给上游。
        "max_tokens": clamp_max_tokens(max_tokens, 4000, MAX_TOKENS_HARD_CEILING),
    }
    if on_delta is not None:
        # 流式也要计量（2026-09-25）：include_usage 让上游在 [DONE] 前补一帧
        # 带 usage 的 chunk；不认识的兼容端点整请求 400，由 _stream_chat_completions
        # 剥掉重发（只牺牲计量帧）。此前流式 Φ 调用拿不到计量帧，命中率统计缺 Φ 一角。
        body["stream_options"] = {"include_usage": True}
    # T97 推理档位：模型条目带 thinking 档位时注入供应商思考参数（与主聊天
    # 共用 llm_common.thinking_request_params）；档位只经 model dict 传递，
    # 不给本函数加形参——测试桩是固定签名（既有拍板，见 review_graph 调用点）。
    thinking_keys: list = []
    level = str(model.get("thinking") or "")
    if level:
        params = thinking_request_params(
            str(model.get("provider") or ""), level,
            str(model.get("model") or model.get("model_name") or ""),
        )
        if params:
            body.update(params)
            thinking_keys = list(params.keys())
    if tools:
        body["tools"] = tools
        if tool_choice:
            body["tool_choice"] = tool_choice
    elif json_mode:
        body["response_format"] = {"type": "json_object"}
    usage = None
    # T95 上游容错：429/503 与网络超时/断连按 _RETRY_DELAYS 指数退避静默重试
    # （最多 2 次，尊重 Retry-After，见 _parse_retry_after/_retry_delay）。
    # 流式一旦已把正文增量交给前端就绝不重试——同一段文字会被重复渲染；
    # 401/400 等确定性失败不重试（换 key/改请求才有用，由 review_graph 的
    # 备用模型链处理 401 一类）。重试是静默的：不发 SSE 事件，用户无感。
    streamed = {"any": False}

    def _tracking_on_delta(chunk) -> None:
        streamed["any"] = True
        on_delta(chunk)

    stream_callback = _tracking_on_delta if on_delta is not None else None
    client = get_http_client()

    async def _post_once():
        """非流式单次往返（含 T97 思考参数 400 降级重发），返回 (message, usage)。"""
        resp = await client.post(url, json=body, headers=headers, timeout=90.0)
        if resp.status_code == 400 and thinking_keys:
            # 降级安全网（T97）：上游不认识思考参数整请求 400 时剥掉重发
            # 一次——配错供应商只是「档位设置不生效」，绝不弄坏对话本身，
            # 与 main.py 思考参数降级及本文件 stream_options 降级同型。
            for key in thinking_keys:
                body.pop(key, None)
            logger.warning(
                "harness: upstream rejected thinking params %s, retried without them",
                sorted(thinking_keys),
            )
            thinking_keys.clear()
            resp = await client.post(url, json=body, headers=headers, timeout=90.0)
        if resp.status_code != 200:
            detail = str(getattr(resp, "text", "") or "")[:500]
            # T43：密钥失效附「换钥」引导（与主聊天同一份文案，llm_common 唯一事实源）
            err = HarnessError(upstream_error_detail(resp.status_code, detail))
            # 既有缺陷修复（T95）：非流式路径此前不带 status_code，429/503 无法
            # 被识别为可重试（流式路径一直带）。换模型判定同样依赖它。
            err.status_code = resp.status_code
            err.retry_after = _parse_retry_after(resp)
            raise err
        try:
            data = resp.json()
            usage = data.get("usage") if isinstance(data, dict) else None
            message = data["choices"][0].get("message") or {}
        except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
            raise HarnessError("模型响应缺少有效内容") from exc
        return message, usage

    message: Dict[str, Any] = {}
    last_exc: BaseException = HarnessError("模型调用失败")
    call_t0 = time.monotonic()  # 成功/失败记账共用：覆盖重试全程
    max_attempts = len(_RETRY_DELAYS) + 1
    for round_index in range(max_attempts):
        retry_after: Optional[float] = None
        try:
            if on_delta is not None:
                message, usage = await _stream_chat_completions(
                    client, url, headers, body, stream_callback
                )
            else:
                message, usage = await _post_once()
            break
        except HarnessError as exc:
            # status_code 由 _stream_chat_completions_once / _post_once 标注；
            # 无属性的 HarnessError（响应体缺内容等）不可重试，原样抛
            if getattr(exc, "status_code", None) not in _RETRYABLE_STATUS_CODES:
                usage_stats.record_failure(model["provider"], model["model"], "harness",
                                           session_key, str(exc), usage_stats.elapsed_ms(call_t0))
                raise
            last_exc = exc
            retry_after = getattr(exc, "retry_after", None)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            # 网络抖动/连接断开：整次重发是安全的（尚未产出任何输出）
            last_exc = exc
        except httpx.HTTPError as exc:
            usage_stats.record_failure(model["provider"], model["model"], "harness",
                                       session_key, f"请求异常: {exc}",
                                       usage_stats.elapsed_ms(call_t0))
            raise HarnessError(f"模型请求失败: {exc}") from exc
        if round_index >= max_attempts - 1 or streamed["any"]:
            # 重试用尽，或流式已有增量吐出（重发会重复渲染）
            usage_stats.record_failure(model["provider"], model["model"], "harness",
                                       session_key, str(last_exc), usage_stats.elapsed_ms(call_t0))
            if isinstance(last_exc, HarnessError):
                raise last_exc
            raise HarnessError(f"模型请求失败: {last_exc}") from last_exc
        wait = _retry_delay(round_index, retry_after)
        logger.warning(
            "harness: retryable model failure (attempt %d/%d): %s — retrying in %.1fs",
            round_index + 1, max_attempts, last_exc, wait,
        )
        if wait > 0:
            await asyncio.sleep(wait)
    logger.info(
        "harness model call: %s/%s tools=%s tool_choice=%s json_mode=%s thinking=%s",
        model["provider"], model["model"], bool(tools), tool_choice or "-", json_mode,
        level or "-",
    )
    if usage:
        usage_stats.record_usage(model["provider"], model["model"], "harness",
                                 session_key, usage, duration_ms=usage_stats.elapsed_ms(call_t0))
    # 推理模型（deepseek-v4-flash / hy3 等）两种形态都要防：
    # ① 正文带 <think>…</think> 思考块（思考里还可能草拟残缺 JSON 干扰解析）；
    # ② 正文为空、全文落在 reasoning_content。
    # 先剥离再返回，避免思考文本污染 JSON 解析与 summary 展示。
    raw_content = str(message.get("content") or "")
    cleaned = strip_reasoning(raw_content)
    fallback_reasoning = False
    reasoning_only = False
    if not cleaned.strip():
        cleaned, fallback_reasoning, reasoning_only = _promote_reasoning(
            cleaned, message.get("reasoning_content")
        )
    if cleaned != raw_content or fallback_reasoning or reasoning_only:
        logger.info(
            "harness think-strip: %d -> %d chars (fallback_reasoning=%s reasoning_only=%s)",
            len(raw_content), len(cleaned), fallback_reasoning, reasoning_only,
        )
    return {
        "content": cleaned,
        "tool_calls": message.get("tool_calls") or [],
        "reasoning_stripped": bool(cleaned != raw_content) and not fallback_reasoning,
        "reasoning_fallback": fallback_reasoning,
        "reasoning_only": reasoning_only,
        # T96 事件日志用：剥思考前的正文原样与思维链原文（journal 落盘时再截长，
        # 业务路径不消费这两个字段；测试桩的固定返回形状不含它们也照常工作）
        "raw_content": raw_content,
        "reasoning_content": str(message.get("reasoning_content") or ""),
    }





# ---- T94 历史自动压缩：摘要调用与进程内缓存 ----

def _history_summary_cache_key(older: list, model: Dict[str, Any]) -> str:
    """缓存键＝sha1(待压缩历史 JSON + 模型名)：同历史同模型不重复摘要。

    模型名进键避免换模型后复用别的模型产出的摘要；`default=str` 兜住罕见的
    非 JSON 值，保证任意入参都能算键。"""
    payload = json.dumps(older, ensure_ascii=False, sort_keys=True, default=str) \
        + "|" + str(model.get("model") or "")
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()


def _render_history_for_summary(older: list) -> str:
    """摘要器输入：逐条渲染旧历史（_history_block 的简版，不占编号窗口、不标最近）。"""
    lines = []
    for i, item in enumerate(older):
        if not isinstance(item, dict):
            continue
        if str(item.get("role") or "user") == "user":
            lines.append(f"{i + 1}. 用户：{str(item.get('instruction') or '')[:300]}")
            continue
        summary = str(item.get("summary") or "")
        ops = item.get("operations") or []
        op_desc = "；".join(
            f"{o.get('op')}({o.get('id') or o.get('temp_id') or o.get('label') or ''})"
            for o in ops[:20] if isinstance(o, dict)
        )
        lines.append(f"{i + 1}. 助手：{summary[:150]}" + (f"；操作：{op_desc[:200]}" if op_desc else ""))
    return "\n".join(lines)


async def _summarize_history(older: list, model: Dict[str, Any]) -> str:
    """一次便宜的历史摘要调用，返回 ≤HISTORY_SUMMARY_MAX_CHARS 的摘要正文。

    失败（HarnessError/空输出）由调用方捕获后降级回既有截断行为，绝不阻断主流程。
    model 副本清空 thinking——摘要不需要深思考，不该把推理档位的延迟/费用花在
    这里（档位只经 model dict 透传，_call_model 不加形参）。"""
    cache_key = _history_summary_cache_key(older, model)
    cached = _HISTORY_SUMMARY_CACHE.get(cache_key)
    if cached:
        return cached
    summary_model = dict(model)
    summary_model["thinking"] = ""
    messages = [
        {
            "role": "system",
            "content": (
                "你是 Φ 助手的对话摘要器。把以下多轮对话压缩成一段不超过 300 字的"
                "连贯摘要，保留用户定下的方案、指明的节点、明确的偏好与未完成事项。"
                "只输出摘要正文。"
            ),
        },
        {"role": "user", "content": _render_history_for_summary(older)},
    ]
    raw = await _call_model(messages, summary_model, HISTORY_SUMMARY_MAX_TOKENS)
    text = str((raw or {}).get("content") or "").strip()
    if not text:
        raise HarnessError("历史摘要输出为空")
    text = text[:HISTORY_SUMMARY_MAX_CHARS]
    if len(_HISTORY_SUMMARY_CACHE) >= _HISTORY_SUMMARY_CACHE_LIMIT:
        # 挤掉最旧一条（dict 保插入序）
        _HISTORY_SUMMARY_CACHE.pop(next(iter(_HISTORY_SUMMARY_CACHE)), None)
    _HISTORY_SUMMARY_CACHE[cache_key] = text
    return text


def _journal_history_compact(journal: Optional[list], covered: int, summary_chars: int) -> None:
    """T96 journal：历史压缩事件（覆盖条数与摘要字数），供观测压缩频率与效果。"""
    if journal is None:
        return
    try:
        journal.append({
            "stage": "history_compact",
            "covered": int(covered),
            "summary_chars": int(summary_chars),
        })
    except Exception:
        logger.debug("harness journal history_compact append failed", exc_info=True)




def _should_selfcheck_ops(ops: list) -> bool:
    """小改动（≤3 条且无创建/删除节点）跳过模型批判自检，省一次串行模型调用。"""
    if len(ops) > 3:
        return True
    return any(
        isinstance(op, dict) and op.get("op") in ("create_node", "create_eval_node", "delete_node")
        for op in ops
    )


async def _selfcheck_ops(snapshot: Dict[str, Any], instruction: str, ops: list, model: Dict[str, Any], counter: Optional[Dict[str, int]] = None, journal: Optional[list] = None, result_snapshot: Optional[Dict[str, Any]] = None, checklist: Optional[list] = None) -> Dict[str, Any]:
    """One lightweight critic call checking instruction coverage. Never blocks on failure.

    result_snapshot：操作执行后的结果图（路径二第一步）——critic 从「对账操作单」
    升级为「对账结果图」；None 时消息与从前逐字节一致（降级回归）。
    checklist：达成清单里机检未覆盖的语义条目（路径二第二步）——拼进 critic user
    消息供逐条核对；None/空时消息与从前逐字节一致。"""
    def _tick():
        if counter is not None:
            counter["n"] += 1

    messages = build_selfcheck_messages(str(instruction or ""), snapshot, ops, result_snapshot, checklist)
    # 主循环对 required 有 provider 门控（opencode 免费模型不支持，见
    # _supports_required_tool_choice），自检不带门控会在这些链路上每次
    # 白烧一整轮注定 400 的调用 + 一轮 JSON 重试（09-20 修复）
    can_require = _supports_required_tool_choice(model["provider"])
    try:
        _tick()
        raw = await _call_model(messages, model, 600, tools=[SELFCHECK_TOOL],
                                tool_choice="required" if can_require else "auto")
        _journal_roundtrip(journal, "selfcheck", raw)
        parsed = parse_selfcheck_tool(raw["tool_calls"])
        if parsed is not None:
            return parsed
        return parse_selfcheck(raw["content"])
    except HarnessError:
        try:
            _tick()
            raw = await _call_model(messages, model, 600, json_mode=_supports_json_mode(model["provider"]))
            _journal_roundtrip(journal, "selfcheck", raw, fallback="json_mode")
            return parse_selfcheck(raw["content"])
        except HarnessError:
            return {"ok": True, "issues": [], "missing": [], "error": "自检调用失败，已跳过"}


def _log_context_metrics(messages: list, snapshot: dict, phase: str,
                         history_entries: Optional[int] = None,
                         history_compacted: bool = False,
                         context_est_tokens: Optional[int] = None,
                         budget_tokens: Optional[int] = None) -> None:
    """Log per-request context sizes for the harness review/resolve endpoints.

    T94：新增历史预算字段（history_entries/history_compacted/context_est_tokens/
    budget_tokens）。既有字段与 resolve 调用点不变（新参全带默认值，不传时
    history_entries=0、context_est_tokens 取本函数自己的 est_tokens 估算）。"""
    try:
        sys_chars = sum(len(str(m.get("content") or "")) for m in messages if m.get("role") == "system")
        user_chars = sum(len(str(m.get("content") or "")) for m in messages if m.get("role") != "system")
        all_text = "".join(str(m.get("content") or "") for m in messages)
        actual_est = estimate_tokens(all_text)
        metrics = {
            "phase": phase,
            "nodes": len(snapshot.get("nodes") or []),
            "edges": len(snapshot.get("edges") or []),
            "snapshot_chars": len(json.dumps(snapshot, ensure_ascii=False)),
            "system_chars": sys_chars,
            "user_chars": user_chars,
            "est_tokens": actual_est,
            "history_entries": int(history_entries or 0),
            "history_compacted": bool(history_compacted),
            "context_est_tokens": int(context_est_tokens) if context_est_tokens is not None else actual_est,
            "budget_tokens": int(budget_tokens) if budget_tokens is not None else HARNESS_CONTEXT_BUDGET_TOKENS,
        }
        logger.info(
            "harness context: phase=%(phase)s nodes=%(nodes)d edges=%(edges)d snapshot_chars=%(snapshot_chars)d system_chars=%(system_chars)d user_chars=%(user_chars)d est_tokens=%(est_tokens)d history_entries=%(history_entries)d history_compacted=%(history_compacted)s context_est_tokens=%(context_est_tokens)d budget_tokens=%(budget_tokens)d",
            metrics,
        )
        return metrics
    except Exception:
        return None


# ---- T396（2026-10-24）：review_graph 按阶段拆子函数 ----
# 主链此前 1218 行一锅炖；现按「澄清 / 计划 / 执行 / 收尾」拆成下面的模块级
# 子函数，review_graph 只留编排骨架（请求级闭包 _emit/_counted_call/
# _consume_model_output/_kb/messages_for_attempt、T95 换模型候选切换与 attempt
# 重试循环）。拆分红线不变（见文件头 2026-10-04 注记）：tests 在本模块对象上
# monkeypatch 的名字（_call_model/_selfcheck_ops/MAX_TOOL_STEPS/预算与拆段常量
# 等）及其调用方全部留在本文件——子函数在函数体内按模块全局查找这些名字，
# 补丁照常生效；常量绝不做成默认参数（定义期求值会固化旧值、绕过补丁）。
# 全部代码从主链逐字平移，行为零变化（仅删一个从未使用的 text_lower 局部量）。

async def _prepare_review_request(
    snapshot: Any,
    instruction: str,
    context: str,
    phase: str,
    focus_node_ids,
    account: str,
    emit,
) -> tuple:
    """澄清阶段：快照归一/配方排序/焦点收缩/相位识别/coach 统计/评价空图短路。

    返回 (state, early_result)：state 带 current/full_snapshot/context/instruction/
    phase/coach_block 六键（后四者可能已被本阶段改写）；early_result 非 None 时
    （评价阶段图里没有可评价节点）主流程直接返回它，不调模型。"""
    # T93：只读查询的取数源＝归一化后的完整快照（未做焦点收缩/正文压缩）。
    # 必须独立 normalize 一次——_compact_snapshot 会原地裁剪节点正文，与 current
    # 共用同一批 dict 会把「全文」提前压掉，read_node 就取不回目录行的全文了。
    # 路径三落点三（2026-10-09）：快照配方清单超过后端截断上限（core.py 的
    # user_recipes[:32]）时，名额从纯「最近更新」改成「与指令相关度优先＋其余
    # 保序」——本地 embedding 计算，不发任何模型请求；语义层降级时顺序原样
    # （与 T244 的 updatedAt 倒序行为一致）。
    if (isinstance(snapshot, dict) and isinstance(snapshot.get("user_recipes"), list)
            and len(snapshot["user_recipes"]) > 32 and str(instruction or "").strip()):
        ordered = await rank_recipes_for_instruction(snapshot["user_recipes"], instruction, account)
        if isinstance(ordered, list) and len(ordered) == len(snapshot["user_recipes"]):
            snapshot = dict(snapshot)
            snapshot["user_recipes"] = ordered
    full_snapshot = normalize_snapshot(snapshot)
    current = normalize_snapshot(snapshot)
    if len(json.dumps(current, ensure_ascii=False)) > MAX_SNAPSHOT_CHARS:
        sub = _focus_subgraph(current, focus_node_ids)
        if sub is not None:
            current = sub
            context = str(context or "") + f"\n（本次快照过大，已省略 {sub.get('omitted_node_count', 0)} 个非焦点节点，仅保留焦点邻域供审阅。）"
    current = _compact_snapshot(current, focus_node_ids)
    instruction = str(instruction or "").strip() or "请审阅并优化这个知识网络"
    phase = _detect_phase(str(phase or "normal"), instruction, current, focus_node_ids)
    # ---- 路径六第 2 档：课程表体检——确定性指标在消息 build 期前算好 ----
    # 「确定性指标＋一次模型调用」：统计由服务端对完整未压缩快照预计算（quiz_weak
    # 覆盖率也在这里出），拼进 user 消息尾部，模型不必（也不应）再调 graph_stats
    # 拉一遍——比查询回灌省一轮往返。每请求一次，重试/换模型候选共用同一份。
    coach_block = ""
    if phase == "coach":
        coach_stats = _graph_stats(
            full_snapshot.get("nodes") or [], full_snapshot.get("edges") or [], full_snapshot
        )
        coach_block = build_coach_stats_block(coach_stats)
        emit({
            "type": "status",
            "stage": "coach",
            "message": "📊 课程表体检：整图统计已计算完毕，正在生成报告与建议批次",
        })
    emit({
        "type": "status",
        "stage": "start",
        "message": "已理解指令（" + _PHASE_LABELS.get(phase, phase) + "），正在准备画布上下文",
    })
    early_result = None
    # ---- 评价阶段确定性短路：图里没有可评价节点时无需调模型 ----
    if phase == "evaluate":
        editable_nodes = [
            n for n in (current.get("nodes") or [])
            if str(n.get("kind") or "") != "ai_eval"
        ]
        if not editable_nodes:
            result = build_next_snapshot(current, [])
            result["summary"] = "当前图还没有可评价的节点：先添加知识点或提出问题，我再帮你审阅。"
            result["raw_has_ops"] = False
            result["model_calls"] = 0
            early_result = result
    state = {
        "current": current,
        "full_snapshot": full_snapshot,
        "context": context,
        "instruction": instruction,
        "phase": phase,
        "coach_block": coach_block,
    }
    return state, early_result


def _try_deterministic_undo(
    instruction: str,
    focus_node_ids,
    previous_ops,
    all_previous_ops,
    previous_snapshot,
    initial_snapshot,
    snapshot: Any,
    current: Dict[str, Any],
    call_counter: Dict[str, int],
    emit,
) -> Optional[Dict[str, Any]]:
    """澄清阶段：确定性撤销前置短路——无歧义撤销意图且有上一步操作时不调模型。

    返回 None＝不是撤销路径，主流程继续走模型；非 None＝直接作为 review_graph
    的结果返回。所有出口与文案从主链逐字平移（含 F5 无损前态拒绝与半撤拒绝）。"""
    # ---- 确定性撤销：指令是无歧义撤销、有上一步操作时，不调用模型 ----
    # T226：_detect_undo_intent 是宽泛子串匹配，复合编辑指令（如「这个公式
    # 不要了，删掉它」）会误命中撤销词，图被反向回滚、summary 谎报成功。门槛
    # 加在本使用处而非 _detect_undo_intent 内部（它还有 _enforce_phase_gates
    # 的编辑意图重试判定在用）：仅短指令或明确指回「上一步」的指令才走确定性
    # 撤销（拍板「命中即不调模型」对此原样保留）；长复合指令改走模型路径，由
    # 模型带全套上下文自行判断它到底是编辑还是撤销。详见 review_phase.py T226 注释。
    undo_intent = _detect_undo_intent(instruction) and _is_unambiguous_undo(instruction)
    scope = _undo_scope(instruction, focus_node_ids)
    use_full = scope in ("full", "targeted") and (all_previous_ops or [])
    prev_ops = list(all_previous_ops or []) if use_full else list(previous_ops or [])
    prev_before = initial_snapshot if use_full else previous_snapshot
    # 配方批整批拒绝（2026-10-09）：update/delete_recipe 没有确定性逆
    # （build_inverse_ops 只逆 create_recipe），图撤销不会还原配方库——含这类操作的
    # 批必须整批拒绝，绝不做「图回滚、配方不动」的半撤。判断必须放在 MAX_OPERATIONS
    # 截片【之前】：切片保留最新 N 条，配方操作排在更早位置时会被切掉、漏检后跌回
    # 半撤路径。op/type 两种键名都认（历史记录与不同客户端的形态不一）。
    if undo_intent and any(
        (op.get("op") or op.get("type")) in ("update_recipe", "delete_recipe")
        for op in prev_ops if isinstance(op, dict)
    ):
        reason_text = "这批修改包含配方修改或删除，请用「撤销本次」或「撤销历史」整批恢复；整批还原会覆盖之后的手工修改。"
        emit({"type": "status", "stage": "undo", "message": reason_text})
        return {
            "status": "no_ops", "summary": reason_text, "operations": [],
            "next_snapshot": current, "diff": [], "errors": [], "warnings": [],
            "raw_has_ops": False, "model_calls": call_counter["n"],
        }
    # T235：历史超单批上限时切「最新 N 条」而不是最旧——「撤销全部」要回滚的是
    # 最近的改动，留头部会把最新改动整段留下、只回滚最旧的（语义拧反）。被切掉
    # 的条数在撤销成功的 summary 里如实说明，不静默缩水。previous_ops（前端主
    # 路径只带上一步）恒 ≤80，这个切片对它无操作。
    prev_ops_truncated = len(prev_ops) > MAX_OPERATIONS
    if prev_ops_truncated:
        prev_ops = prev_ops[-MAX_OPERATIONS:]
    if undo_intent and prev_ops:
        # F5：撤销前态用后端原样快照（未截断），归一化会丢长正文与本地字段。
        current = normalize_snapshot(snapshot)
        if not isinstance(prev_before, dict):
            # 没有无损前态就没有恢复依据：明确拒绝，绝不静默降级成有损猜测恢复。
            reason_text = "缺少本次修改的撤销前态（无损快照），无法安全恢复；请使用画布的「撤销本次」按钮回退"
            emit({"type": "status", "stage": "undo", "message": reason_text})
            return {
                "status": "error",
                "summary": reason_text,
                "operations": [],
                "next_snapshot": current,
                "diff": [],
                "errors": [{"reason": reason_text}],
                "warnings": [],
                "raw_has_ops": False,
                "model_calls": call_counter["n"],
            }
        try:
            from .core import _InverseOperations, UndoRestoreError

            inverse_ops = build_inverse_ops(
                prev_before if isinstance(prev_before, dict) else current,
                _InverseOperations(prev_ops),
                current,
            )
            inverse_ops = _InverseOperations(_filter_inverse_by_targets(inverse_ops, focus_node_ids, current))
            if inverse_ops:
                emit({"type": "status", "stage": "undo", "message": "检测到撤销意图，正在直接回滚（无需模型）"})
                undo_result = build_next_snapshot(current, inverse_ops)
                undo_errors = undo_result.get("errors") or []
                if undo_errors:
                    # T226：build_next_snapshot 部分失败时不得把 status 无条件盖成
                    # undo「成功」——前端按 errors 非空判失败（harness-run.js 主路径
                    # 与 harness.js harnessFetchJson 都是 status==='error' 或
                    # errors.length 即抛），后端却报 undo 成功，两边语义打架。
                    # 保留失败语义：status=error（与本函数其它失败出口同形状），
                    # summary 如实写失败项数；已回滚的部分留在
                    # operations/next_snapshot/undo_ops 里供前端与日志查证。
                    for err in undo_errors:
                        # T235：单批上限 error 的文案是编辑语境的「请把剩余修改拆成
                        # 下一批指令」——撤销没有下一批，原样弹给用户是胡说。delete_node
                        # 的逆一对多展开（restore＋每条入射边一条 add_edge）让两个多边
                        # 删除就能顶过上限（tests/test_harness.py 的
                        # test_undo_partial_failure_reports_error_not_undo 钉的就是这条）。
                        # 半滚会把一条删除的 restore 和它的 add_edge 切两半，造出「节点
                        # 回来、边没回来」的不一致态——按撤销语义重写：告知真实代价与
                        # 可选动作（可再次撤销逐步回滚）。
                        if "上限" in str(err.get("reason") or ""):
                            err["reason"] = (
                                f"本次要回滚的改动过多（逆操作 {len(inverse_ops)} 条超过单批上限 "
                                f"{MAX_OPERATIONS} 条），只回滚一半会造成图状态不一致，画布未应用本次撤销；"
                                "可先撤销更近的修改，再逐步回滚更早的"
                            )
                    undo_result["status"] = "error"
                    undo_result["phase"] = "undo"
                    undo_result["summary"] = f"撤销未完全成功：{len(undo_errors)} 项失败"
                    undo_result["raw_has_ops"] = bool(inverse_ops)
                    undo_result["undo_ops"] = inverse_ops
                    undo_result["model_calls"] = call_counter["n"]
                    return undo_result
                undo_result["summary"] = "已撤销上一步修改" + (
                    "（仅撤销指定节点相关改动）" if focus_node_ids else ""
                ) + (
                    # scope=full 但调用方没带完整操作历史（前端主路径只带上一步）：
                    # 如实说明只回滚了最后一步，别让「全部撤销」静默缩水
                    "（未收到完整操作历史，仅回滚了最后一步）"
                    if scope == "full" and not use_full else ""
                ) + (
                    # T235：>80 条历史只回滚最新 N 条（见上方切片），如实说明
                    f"（操作历史超过 {MAX_OPERATIONS} 条，仅回滚最近 {MAX_OPERATIONS} 条修改）"
                    if prev_ops_truncated else ""
                )
                undo_result["status"] = "undo"
                undo_result["phase"] = "undo"
                undo_result["raw_has_ops"] = bool(inverse_ops)
                undo_result["undo_ops"] = inverse_ops
                undo_result["model_calls"] = call_counter["n"]
                return undo_result
        except UndoRestoreError as exc:
            # 恢复契约不闭合（如缺少无损前态）时明确拒绝，绝不静默降级成
            # 有损猜测恢复。给用户可操作的替代出口。
            emit({"type": "status", "stage": "undo", "message": str(exc)})
            return {
                "status": "error",
                "summary": str(exc),
                "operations": [],
                "next_snapshot": current,
                "diff": [],
                "errors": [{"reason": str(exc)}],
                "warnings": [],
                "raw_has_ops": False,
                "model_calls": call_counter["n"],
            }
        if undo_intent and prev_ops and not inverse_ops:
            # 焦点过滤后逆操作为空（或本就无可逆操作）：明确 no-op 返回。
            # 此前会跌回模型路径——带着「撤销」指令和全套编辑工具自由发挥，
            # 违反「确定性撤销不调模型」的拍板，还会跳过大图守卫把未压缩
            # 快照原样发给模型（09-20 修复）
            reason_text = ("上一步修改与你选中的节点无关，没有可撤销的内容。"
                           if focus_node_ids else "上一步没有生成可撤销的修改。")
            emit({"type": "status", "stage": "undo", "message": reason_text})
            return {
                "status": "undo",
                "summary": reason_text,
                "operations": [],
                "next_snapshot": current,
                "diff": [],
                "errors": [],
                "warnings": [],
                "raw_has_ops": False,
                "model_calls": call_counter["n"],
            }
    return None


async def _compact_history_budget(
    history, messages_for_attempt, resolved_model: Dict[str, Any], journal: Optional[list]
) -> tuple:
    """计划阶段：T94 上下文预算与自动压缩（评审路线 #9）。

    每请求一次，且在首个 attempt 构建 messages 之前（重试轮与换模型候选不重复
    压缩）。触发＝条数超阈值 或 system+user 提示词（含历史块）估算超预算；
    触发后把更早的多轮历史摘要成一条，修复长会话后期「早期定下的方案被 6 条
    窗口滚掉」的失忆。摘要失败降级回既有截断行为，绝不阻断。
    返回 (history, history_compacted, context_est)。"""
    history = list(history) if isinstance(history, (list, tuple)) else []

    def _probe_context_est(hist: list) -> int:
        """探针预算估算：messages_for_attempt("") 纯字符串拼接 + 历史块，不调模型。"""
        try:
            probe = messages_for_attempt("")
        except Exception:
            return 0
        parts = [
            str(m.get("content") or "")
            for m in probe
            if isinstance(m, dict) and m.get("role") in ("system", "user")
        ]
        block = _history_block(hist)
        if block:
            parts.append(block)
        return estimate_tokens("".join(parts))

    context_est = _probe_context_est(history)
    history_compacted = False
    if history and (
        len(history) > HISTORY_COMPACT_TRIGGER_ENTRIES
        or context_est > HARNESS_CONTEXT_BUDGET_TOKENS
    ):
        older = history[:-HISTORY_KEEP_RECENT] if len(history) > HISTORY_KEEP_RECENT else []
        recent = history[-HISTORY_KEEP_RECENT:]
        summary_entry: Optional[Dict[str, Any]] = None
        if older:
            try:
                summary_text = await _summarize_history(older, resolved_model)
            except Exception as exc:
                # 摘要失败绝不阻断：保持原 history，退回首轮起就有的
                # 「最近 6 条详细 + 更早一行」截断行为
                logger.warning("harness: history compact failed, fallback to truncation: %s", exc)
                summary_text = ""
            if summary_text:
                summary_entry = {
                    "role": "compact_summary",
                    "summary": summary_text,
                    "covered": len(older),
                }
        if summary_entry is not None:
            history = [summary_entry] + recent
            history_compacted = True
            # T96 journal：压缩事件（覆盖条数与摘要字数），观测压缩频率与效果
            _journal_history_compact(journal, len(older), len(str(summary_entry["summary"])))
            context_est = _probe_context_est(history)
            if context_est > HARNESS_CONTEXT_BUDGET_TOKENS and len(history) > _HISTORY_HARD_KEEP + 1:
                # 压缩后仍超预算（快照/system 本身过大）：硬截到「摘要 + 最近 4 条」
                history = [summary_entry] + history[-_HISTORY_HARD_KEEP:]
                context_est = _probe_context_est(history)
        elif not older:
            # 没有更早条目可摘要（条数不多、纯预算超）：直接硬截到最近 4 条
            history = history[-_HISTORY_HARD_KEEP:]
            context_est = _probe_context_est(history)
    return history, history_compacted, context_est


def _splice_attempt_messages(
    messages: list, level: str, history: list, phase: str,
    current_tools, tool_choice, readonly_enabled: bool,
    style: str = "", custom_style: str = "",
) -> list:
    """计划阶段：T150 只增不改——工具提示/历史块/讲解方式块插回最后一条 user 尾部。

    harness 前缀缓存拍板（2026-10-01）：难度文本后置出 system 后，build 期已把它
    追加到最后一条 user 尾部；工具提示与历史块要插回它前面（原文＋工具提示＋
    history＋难度），保证发请求时难度仍居消息尾部，不落进内容中部。副本换槽
    整表换新，build 期产出的消息本体不动；后续 tool 轮对这张表只 append，
    provider 看到的消息序列前缀只增不减（前缀缓存不被中途改写打穿）。

    T613：末尾不再只有难度一段，而是「门槛＋风格＋自定义偏好」整块（带固定
    标记）。这里按标记**整块剥离再重拼**——只剥难度那一段会把风格与自定义偏好
    漏在正文中部，既污染内容又把标记变成悬空残骸。"""
    suffix = _pedagogy_suffix(level, style, custom_style)
    base_content = strip_pedagogy_suffix(messages[-1]["content"])
    if current_tools:
        if phase == "chat":
            # 答疑模式：纯只读工具表，用专用提示（通用 AUTO 提示的
            # 「要求修改图请使用工具」与答疑红线矛盾，不能照抄）
            base_content += HARNESS_CHAT_TOOLS_HINT
        elif phase == "forge":
            # 技能工坊（2026-11-17）：工具在服务端执行、不产图操作，提示也另写一份——
            # 只读查询提示（read_node/list_neighbors…）在 forge 的工具表里根本没有
            base_content += SKILL_TOOLS_HINT
        else:
            base_content += (TOOLS_AUTO_HINT if tool_choice == "auto" else TOOLS_USER_HINT)
            if readonly_enabled:
                base_content += READONLY_TOOLS_HINT
                if phase in DRY_RUN_HINT_PHASES:
                    base_content += DRY_RUN_TOOLS_HINT
    history_text = _history_block(history)
    if history_text:
        base_content += history_text
    # T150：只增不改——拼进最后一条 user 的副本后整表换新
    return messages[:-1] + [{**messages[-1], "content": base_content + suffix}]


def _execute_dry_run(
    ops: Any, current: Dict[str, Any], instruction: str, focus_node_ids,
) -> Dict[str, Any]:
    """试改自检执行器（2026-10-25 方向 1，DSH 对照）：草稿操作在图副本上校验。

    零模型调用、不碰真实快照——复用 build_next_snapshot 的逐条错误与冲突预检、
    split_ops_by_scope 的范围闸预演（选中集在 current["scope_node_ids"]）、
    rule_selfcheck 的规则警告与 find_isolated_created_nodes 的孤岛检查，
    把「定稿后才知道错」前移到「定稿前就能看到逐条错误」。"""
    if not isinstance(ops, list):
        return {"error": "参数无效：dry_run 的 ops 必须是操作数组"}
    if not ops:
        return {"error": "参数无效：dry_run 的 ops 为空，没有可校验的草稿操作"}
    kept, dropped = split_ops_by_scope(current, ops, current.get("scope_node_ids"))
    preview = build_next_snapshot(current, kept)
    errors = (preview.get("errors") or [])[:8]
    warnings: list = list(preview.get("warnings") or [])[:8]
    for item in dropped[:6]:
        warnings.append({
            "index": "scope",
            "op": str((item.get("op") or {}).get("op") or ""),
            "reason": "范围外将被剔除（触及未选中节点「%s」）" % "、".join(item.get("labels") or item.get("refs") or []),
        })
    rules = rule_selfcheck(current, instruction, focus_node_ids, kept)
    for issue in (rules.get("issues") or [])[:5]:
        warnings.append({"index": "rules", "op": "selfcheck", "reason": issue})
    payload: Dict[str, Any] = {
        "ok": not errors and not dropped,
        "ops_received": len(ops),
        "ops_valid": len(preview.get("operations") or []),
        "errors": errors,
        "warnings": warnings[:12],
    }
    if dropped:
        payload["dropped_by_scope"] = len(dropped)
    isolated = find_isolated_created_nodes(current, preview.get("operations") or [])
    if isolated:
        payload["isolated_new_nodes"] = [
            str(item.get("label") or item.get("id") or "") for item in isolated[:6]
        ]
    payload["note"] = "试改不落图：修正 errors/warnings 后重新试改或直接给最终方案；同样错误在定稿后仍会被剔除/跳过。"
    return payload


# 技能工具的状态行文案（Φ 面板逐条显示，人话优先）
_SKILL_TOOL_LABELS = {
    "skill_spec": "查格式与现有技能",
    "read_skill": "读现役技能正文",
    "preview_skill": "预览试跑",
    "install_skill": "入册",
}


async def _run_readonly_query_loop(
    raw: Dict[str, Any], messages: list, full_snapshot: Dict[str, Any], account: str,
    kb_loader, readonly_enabled: bool, current_tools, tool_choice,
    model_kwargs: Dict[str, Any], attempt: int, journal: Optional[list],
    resolved_model: Dict[str, Any], max_tokens: int,
    last_raw: str, reasoning_only_seen: bool,
    counted_call, consume_model_output, emit,
    instruction: str = "", focus_node_ids=None, phase: str = "",
) -> tuple:
    """执行阶段：T93 只读查询回灌循环——模型先查图，看完了再决定改哪。

    仅当工具表含只读或技能工具（normal/expand/apply/preset/forge）时启用
    （readonly_enabled 由调用方判定）；查询轮不走 tools→json 降级链（对话已建立，
    中途降级无意义），HarnessError 直接抛给外层换模型候选链接住。messages 原表
    append（T150 只增不减）；返回 (raw, last_raw, reasoning_only_seen)，
    循环未触发时原样返回入参。"""
    tool_steps = 0
    # 试改轮数（方向 1）：与步数上限独立计数——步数管所有查询，轮数只管 dry_run
    dry_rounds = 0
    # 进环前先按 attempt 层口径初始化（原主链里该值来自外层作用域）；
    # 步数上限分支剥离只读工具后会重算
    current_choice = tool_choice if current_tools else None
    readonly_calls = _readonly_batch(raw.get("tool_calls")) if readonly_enabled else []
    while readonly_calls:
        assistant_msg = _assistant_tool_message(raw)
        messages.append(assistant_msg)
        batch_results = []
        for call in assistant_msg["tool_calls"]:
            name, args = _tool_call_name_args(call)
            if name in READONLY_TOOL_NAMES:
                tool_steps += 1
                emit({
                    "type": "status",
                    "stage": "tool",
                    "message": "🔎 查询" + _readonly_tool_label(name) + "：" + name + "(" + _readonly_call_arg(name, args) + ")",
                    "attempt": attempt,
                    "step": tool_steps,
                })
                output = execute_readonly_tool(
                    name, args, full_snapshot,
                    kb=kb_loader() if name in KB_TOOL_NAMES else None,
                )
                # 路径三（2026-10-09）：字面完全 miss 的检索用本地
                # embedding 补召回（字面命中≥1 条时零变化；语义层
                # 降级回 [] 时行为与从前逐字一致）
                if (name in ("search_nodes", "search_knowledge", "search_formulas")
                        and isinstance(args, dict) and isinstance(output, dict)
                        and not output.get("total")):
                    keyword = str(args.get("keyword") or args.get("query")
                                  or args.get("text") or "").strip()
                    if keyword:
                        hits = []
                        if name == "search_nodes":
                            hits = await semantic_node_recall(full_snapshot, keyword, account)
                        else:
                            hits = await semantic_kb_recall(
                                "knowledge" if name == "search_knowledge" else "formulas",
                                kb_loader(), keyword, account,
                            )
                        if hits:
                            output = execute_readonly_tool(
                                name, args, full_snapshot,
                                kb=kb_loader() if name in KB_TOOL_NAMES else None,
                                semantic_hits=hits,
                            )
                text = json.dumps(output, ensure_ascii=False)
                ok = not (isinstance(output, dict) and output.get("error"))
                if len(text) > _TOOL_RESULT_CHARS:
                    text = _clip_tool_result_text(text, _TOOL_RESULT_CHARS)
            elif name == DRY_RUN_TOOL_NAME:
                # 试改自检（方向 1）：与只读查询同环执行，结果含逐条错误/范围
                # 预演；轮数超闸后明示收口，不再消耗步数做无效试改
                tool_steps += 1
                dry_rounds += 1
                draft_ops = args.get("ops") if isinstance(args, dict) else None
                emit({
                    "type": "status",
                    "stage": "tool",
                    "message": "🧪 试改第 " + str(dry_rounds) + " 轮：校验 "
                               + str(len(draft_ops) if isinstance(draft_ops, list) else 0) + " 条草稿操作…",
                    "attempt": attempt,
                    "step": tool_steps,
                })
                if dry_rounds > DRY_RUN_MAX_ROUNDS:
                    output = {"error": f"试改次数已用完（上限 {DRY_RUN_MAX_ROUNDS} 轮），"
                                        "请基于以上校验结果直接给出最终方案"}
                else:
                    output = _execute_dry_run(draft_ops, full_snapshot, instruction, focus_node_ids)
                text = json.dumps(output, ensure_ascii=False)
                ok = not (isinstance(output, dict) and output.get("error"))
                if len(text) > _TOOL_RESULT_CHARS:
                    text = _clip_tool_result_text(text, _TOOL_RESULT_CHARS)
            elif name in SKILL_TOOL_NAMES:
                # 技能工坊（2026-11-17）：查/验/装都在服务端执行，草稿全文随参数来、
                # 服务端零状态。install 会真写盘，所以提示词要求「用户明确同意后才调」，
                # 且必须带 preview 发回的 draftToken——写进去的字节＝用户看过的那一版。
                tool_steps += 1
                emit({
                    "type": "status",
                    "stage": "tool",
                    "message": "🧰 " + _SKILL_TOOL_LABELS.get(name, name) + "：" + name,
                    "attempt": attempt,
                    "step": tool_steps,
                })
                output = execute_skill_tool(name, args, account)
                text = json.dumps(output, ensure_ascii=False)
                ok = not (isinstance(output, dict) and (output.get("error") or output.get("ok") is False))
                if len(text) > _SKILL_TOOL_RESULT_CHARS:
                    text = _clip_tool_result_text(text, _SKILL_TOOL_RESULT_CHARS)
            else:
                # 同批混入的编辑类调用：统一下发「已暂存」结果，绝不执行；
                # 模型须在看完查询结果后单独重发编辑方案
                text = json.dumps(_DEFERRED_TOOL_RESULT, ensure_ascii=False)
                ok = False
            messages.append({
                "role": "tool",
                "tool_call_id": str(call.get("id") or ""),
                "content": text,
            })
            batch_results.append({
                "id": str(call.get("id") or ""),
                "name": name,
                "ok": ok,
                "chars": len(text),
            })
        if journal is not None:
            # 查询轮条目：stage 仍 generate，带 step 与 tool_results；
            # messages 只在 attempt 首轮存过，这里不再重复存
            journal.append({
                "stage": "generate",
                "attempt": attempt,
                "step": tool_steps,
                "tool_results": batch_results,
            })
        if tool_steps >= MAX_TOOL_STEPS:
            # 步数上限：剥掉只读工具并明示，之后模型只能出编辑方案
            readonly_enabled = False
            current_tools = [
                schema for schema in (current_tools or [])
                if schema.get("function", {}).get("name") not in READONLY_TOOL_NAMES
                and schema.get("function", {}).get("name") not in SKILL_TOOL_NAMES
                and schema.get("function", {}).get("name") != DRY_RUN_TOOL_NAME
            ] or None
            current_choice = tool_choice if current_tools else None
            messages.append({"role": "user", "content": _tool_step_limit_notice(phase)})
        emit({
            "type": "status",
            "stage": "model",
            "attempt": attempt,
            "step": tool_steps,
            "message": f"已获得查询结果，正在继续思考方案（第 {tool_steps} 步）…",
        })
        raw = await counted_call(
            messages,
            resolved_model,
            max_tokens,
            tools=current_tools,
            tool_choice=current_choice,
            json_mode=False,
            **model_kwargs,
        )
        _journal_roundtrip(
            journal, "generate", raw,
            attempt=attempt, step=tool_steps, messages=None,
        )
        last_raw, reasoning_only_seen = consume_model_output(raw)
        readonly_calls = _readonly_batch(raw.get("tool_calls")) if readonly_enabled else []
    return raw, last_raw, reasoning_only_seen


def _parse_plan_output(
    raw: Dict[str, Any], last_raw: str, reasoning_only_seen: bool,
    current_tools, phase: str, attempt: int, retries: int,
) -> Dict[str, Any]:
    """执行阶段：把一次模型输出解析成操作批/摘要/达成清单，或追问、重试信号。

    返回三态 dict：
    - {"kind":"ok","ops","summary","checklist","tool_errors"}——解析成功；
    - {"kind":"clarify","summary","clarify"}——T263 访谈 ask_user 或 JSON clarify，
      主流程用 _clarify_result_payload 组装返回（追问轮零操作）；
    - {"kind":"retry","errors"}——解析失败/末次前的 tool_calls 失败，带反馈重试。"""
    pending_tool_errors = []
    # T236：本趟尝试里解析失败的 tool_calls——末次放行时降级成 warnings
    # （见 _assemble_result_with_selfchecks）。每次尝试重新初始化，重试成功不得带上轮残留。
    pending_checklist: list = []
    if raw.get("tool_calls"):
        raw_ops, tool_errors = parse_tool_calls(raw["tool_calls"])
        # T263 访谈协议：创造模式的 ask_user＝追问，立即结束本轮返回前端
        # （与 JSON clarify 同出口）；访谈轮不夹带配方/图操作，其余调用一并忽略
        ask_op = next(
            (o for o in raw_ops if isinstance(o, dict) and o.get("op") == "ask_user"),
            None,
        ) if phase == "preset" else None
        if ask_op:
            ask_summary = _clamp_display_summary(str(raw.get("content") or "").strip())
            if _looks_like_machine_text(ask_summary):
                ask_summary = ""
            return {
                "kind": "clarify",
                "summary": ask_summary,
                "clarify": {"questions": ask_op.get("questions") or []},
            }
        pending_tool_errors = tool_errors
        if tool_errors and attempt < retries:
            logger.warning("tool_calls 解析失败: %s", tool_errors)
            return {"kind": "retry", "errors": tool_errors}
        # T236：末次尝试放行已解析出的合法 ops——parse_tool_calls 逐条
        # 解析、好坏分开返回，整批丢弃会让合法操作被连坐，重试耗尽后更只剩
        # operations: []（parse_error 出口全丢）。此时失败项转 warnings，
        # 与孤立节点/进阶链「有重试机会就重试、末次降 warnings」同体例；
        # 不能留 errors：errors 非空前端 harness-run.js:604 整批抛错，
        # 合法操作照样应用不上。
        if tool_errors:
            logger.warning("tool_calls 末次放行合法 ops，失败项降级 warnings: %s", tool_errors)
        # T118：content 里常是模型独白/配方键名等机器文本（创造模式
        # create_recipe 高发），与纯文字分支同口径 clamp＋机器文本判定；
        # 空/机器文本回落计数摘要（结果组装处的 _fallback_summary）
        summary = _clamp_display_summary(str(raw.get("content") or "").strip())
        if _looks_like_machine_text(summary):
            summary = ""
        # 路径二第二步：工具通道下 checklist 从 content 的 JSON 外壳惰性
        # 提取（模型自报、可选）。外壳里同时给了人话 summary 就用它顶替
        # 整段 JSON 文本（否则会被机器文本判定整段丢掉）；纯散文 content
        # 解析不出 dict，零影响。
        content_payload = extract_json(str(raw.get("content") or ""))
        if isinstance(content_payload, dict) and isinstance(content_payload.get("checklist"), list):
            pending_checklist = normalize_checklist(content_payload.get("checklist"))
            if pending_checklist and isinstance(content_payload.get("summary"), str) and str(content_payload.get("summary") or "").strip():
                summary = _clamp_display_summary(str(content_payload["summary"]).strip())
    else:
        payload = extract_json(last_raw)
        # T412：空正文轮（content 为空、无 tool_calls）不是「模型选了纯文字回答」，
        # 而是失败轮——推理模型会把输出预算全花在思维链上（实测 glm-5.3-flash
        # 两次 84s/76s 的 completion_tokens 恰为上限 4000、正文零字符）。判定
        # 与相位/意图词无关：「整理一下」不在 MODIFY_HINTS 里，旧逻辑直接落占位
        # 文案、图一点没动。只要还有重试机会就先定向重试；若本轮确实只吐了
        # 思考（reasoning_only_seen），主链会把重试轮思考档压到 RETRY_THINKING_LEVEL
        # ——否则同一预算下会再空一次。纯空正文（无思考可证）重试维持原档。
        if payload is None and not last_raw.strip() and attempt < retries:
            return {
                "kind": "retry",
                "reasoning_only": bool(reasoning_only_seen),
                "errors": [{
                    "index": "reply",
                    "op": "reasoning_only" if reasoning_only_seen else "empty",
                    "reason": (
                        _REASONING_ONLY_RETRY_REASON if reasoning_only_seen
                        else _EMPTY_REPLY_RETRY_REASON
                    ),
                }],
            }
        if payload is None and current_tools is not None:
            # 模型选择纯文字回答（未调用工具），视为对话，不强制图操作；
            # 若文本是“JSON 外壳”（模型把 JSON 写进正文且引号未转义），只保留内层 summary
            summary = _clamp_display_summary(
                _extract_summary_from_json_shell(last_raw) or last_raw
            )
            if not summary.strip() and reasoning_only_seen:
                # 正文为空且只产出裸思维链（不提升为正文，2026-09-30）：
                # 给明确提示，不把推理散文当回复，也不让面板沉默
                summary = "模型这一轮只输出了思考过程，没有给出正式回复，请重试或换个说法。"
            raw_ops = []
        elif payload is None:
            logger.warning("模型输出不是合法 JSON: %s", last_raw[:300])
            return {"kind": "retry", "errors": [{"index": "parse", "op": "json", "reason": "模型输出不是合法 JSON"}]}
        elif isinstance(payload, list):
            # 模型直接输出了顶层操作数组
            raw_ops = payload
            summary = ""
        else:
            raw_ops = payload.get("operations") or payload.get("ops") or []
            if not isinstance(raw_ops, list):
                return {"kind": "retry", "errors": [{"index": "schema", "op": "operations", "reason": "operations 必须是数组"}]}
            summary = str(payload.get("summary") or "").strip()
            # 路径二第二步：JSON 通道的 checklist 是顶层可选字段（弱模型
            # 丢了不影响任何既有行为——normalize_checklist 坏形态回 []）
            pending_checklist = normalize_checklist(payload.get("checklist"))
            if isinstance(payload.get("clarify"), dict):
                # T263：clarify 归一化——兼容旧单问 {question, options} 与新多问
                # {questions:[...]}；全部问题为空不返回（落到下方空操作路径走重试反馈）
                clarify_payload = normalize_ask_questions(payload["clarify"])
                if clarify_payload:
                    return {"kind": "clarify", "summary": summary, "clarify": clarify_payload}
    return {
        "kind": "ok",
        "ops": raw_ops,
        "summary": summary,
        "checklist": pending_checklist,
        "tool_errors": pending_tool_errors,
    }


def _enforce_phase_gates(
    raw_ops: list, phase: str, instruction: str, summary: str,
    current: Dict[str, Any], full_snapshot: Dict[str, Any], focus_node_ids,
    attempt: int, retries: int,
) -> tuple:
    """执行阶段：相位白名单过滤与遵从校验——preset 三件套约束、chat 保险丝、
    evaluate 单类过滤、create_eval_node 禁区、焦点遵从、apply 必须出操作、
    选中即范围硬闸。返回 (raw_ops, summary, retry_errors, scope_dropped)：
    retry_errors 非空＝带反馈重试（对应主链原 `continue`，含末次也重试的 preset
    越权）；chat 保险丝会改写 summary（要带上返回）；scope_dropped 供 warnings
    与复述确认的 reason=scope 使用。"""
    # 归一化操作名与字段别名：action/operation/type -> op；node_id -> id
    normalized_ops = []
    for op in raw_ops:
        if not isinstance(op, dict):
            normalized_ops.append(op)
            continue
        op = dict(op)
        op["op"] = str(op.get("op") or op.get("action") or op.get("operation") or op.get("type") or "")
        if not op.get("id") and op.get("node_id"):
            op["id"] = op.get("node_id")
        normalized_ops.append(op)
    raw_ops = normalized_ops

    if phase == "preset":
        # 创造模式（P3）：只放行配方三件套＋「放一个试试」的配方实例 create_node；
        # 模型若跑偏去改普通图节点，带反馈重试而不是静默丢弃。
        # T320 翻案（2026-10-14）：add_edge 受约束放行——to 必须是本批带 recipe_id 的
        # create_node 的 temp_id、from 必须不是（「画布既有材料 → 本次新放实例」单向），
        # 其余图操作照旧剥掉带反馈重试；护栏落在这里而非只靠提示词
        preset_temp_ids: set = set()
        for _op in raw_ops:
            if not isinstance(_op, dict) or _op.get("op") != "create_node":
                continue
            if not str(_op.get("recipe_id") or _op.get("recipeId") or ""):
                continue
            _node_payload = _op.get("node") if isinstance(_op.get("node"), dict) else {}
            _temp = str(_op.get("temp_id") or _op.get("id") or _node_payload.get("temp_id") or "").strip()
            if _temp:
                preset_temp_ids.add(_temp)
        preset_ops = [
            op for op in raw_ops
            if isinstance(op, dict) and (
                op.get("op") in ("create_recipe", "update_recipe", "delete_recipe")
                or (op.get("op") == "create_node" and str(op.get("recipe_id") or op.get("recipeId") or ""))
                or (op.get("op") == "add_edge"
                    and str(op.get("to") or "") in preset_temp_ids
                    and str(op.get("from") or "") not in preset_temp_ids)
            )
        ]
        dropped = len(raw_ops) - len(preset_ops)
        if dropped:
            gate_error = {
                "index": "phase",
                "op": "preset",
                "reason": f"创造模式只允许配方操作（create_recipe / update_recipe / delete_recipe / 带 recipe_id 的 create_node），外加从画布既有节点接进本次新放实例的 add_edge（to 写新实例 temp_id、from 写快照既有节点，禁止既有节点之间互连或反向），本次丢弃了 {dropped} 个越权图操作",
            }
            if attempt < retries:
                return raw_ops, summary, [gate_error], []
            # 末次尝试放行合法配方操作、越权项丢弃并在 summary 注明（T236 体例：
            # scope 闸同款末次出口）——此前末次也整批拒，批内合法 recipe 操作
            # 全部随葬 parse_error
            return preset_ops, (str(summary or "") + "\n\n（" + gate_error["reason"] + "）").strip(), [], []
        raw_ops = preset_ops
    if phase == "chat":
        # 答疑模式保险丝：红线 prompt 失效时的服务端兜底——图操作一律清空，
        # 不带反馈重试（答疑本就不该产出操作）；summary 里注明，避免「嘴上说改了」
        if raw_ops:
            summary = (str(summary or "") + "\n\n（答疑模式不改图：已忽略其中的图操作，需要修改请切回「编辑」模式）").strip()
            raw_ops = []
    if phase == "forge":
        # 技能工坊（2026-11-17）：产物是一条技能文件，不是图操作。模型若顺手产了
        # 图操作一律清空并注明（与 chat 保险丝同一手法，不带重试——它不是跑偏，
        # 而是「这条相位本来就没有图操作」）。
        if raw_ops:
            summary = (str(summary or "") + "\n\n（技能工坊只造技能，不改图：已忽略其中的图操作，需要改图请切回「编辑」模式）").strip()
            raw_ops = []
    if phase == "evaluate":
        raw_ops = [
            op for op in raw_ops
            if isinstance(op, dict) and op.get("op") == "create_eval_node"
        ]
    elif phase in ("normal", "apply", "coach"):
        eval_ops = [
            op for op in raw_ops
            if isinstance(op, dict) and op.get("op") == "create_eval_node"
        ]
        if eval_ops:
            if phase == "normal":
                reason = "正常审阅不能创建 AI 评价节点，请改用“评价/建议”类指令"
            elif phase == "coach":
                reason = "课程表体检只做结构修复（补先修连线/扩进阶链），不要创建 AI 评价节点"
            else:
                reason = "应用阶段不能创建 AI 评价节点，请根据已有评价节点执行真实修改"
            return raw_ops, summary, [{
                "index": "phase",
                "op": "create_eval_node",
                "reason": reason,
            }], []

    # ---- 焦点遵从校验：指定了重点节点却全部未命中时，带反馈重试 ----
    focus_set = {str(f) for f in (focus_node_ids or []) if str(f)}
    if phase == "evaluate" and raw_ops and focus_set and attempt < retries:
        eval_targets = {str(op.get("target_node_id") or "") for op in raw_ops}
        if not eval_targets & focus_set:
            focus_labels = [
                str(n.get("label") or n.get("id"))
                for n in current.get("nodes") or []
                if str(n.get("id")) in focus_set
            ]
            return raw_ops, summary, [{
                "index": "evaluate",
                "op": "create_eval_node",
                "reason": "评价目标未命中用户指定的重点节点（"
                          + "、".join(focus_labels) + "）。只评价这些节点，不要评价其他节点",
            }], []

    if phase == "evaluate" and not raw_ops:
        if attempt < retries and not _refusal_explained(summary):
            return raw_ops, summary, [{
                "index": "evaluate",
                "op": "create_eval_node",
                "reason": "评价阶段必须生成 create_eval_node 操作，不要只返回文字或空操作",
            }], []

    if phase == "normal" and not raw_ops and _has_edit_intent(instruction) and not _detect_undo_intent(instruction):
        if attempt < retries and not _refusal_explained(summary):
            return raw_ops, summary, [{
                "index": "normal",
                "op": "operation",
                "reason": "指令包含明确的修改意图（新增/删除/修改/补充等），请输出真实图操作，不要只返回文字",
            }], []

    if phase == "normal" and raw_ops and focus_set and attempt < retries:
        upd = [op for op in raw_ops if op.get("op") == "update_node"]
        if upd and not any(str(op.get("id")) in focus_set for op in upd):
            focus_labels = [
                str(n.get("label") or n.get("id"))
                for n in current.get("nodes") or []
                if str(n.get("id")) in focus_set
            ]
            return raw_ops, summary, [{
                "index": "normal",
                "op": "update_node",
                "reason": "修改目标未命中用户指定的重点节点（"
                          + "、".join(focus_labels) + "）。请改为修改这些节点",
            }], []

    if phase == "apply" and not raw_ops:
        if attempt < retries:
            return raw_ops, summary, [{
                "index": "apply",
                "op": "update_node",
                "reason": "应用阶段必须根据 ai_eval 节点输出真实修改操作（update/delete/add_edge/remove_edge/update_edge），不要只返回文字",
            }], []

    # ---- 选中即范围硬闸（阶段1-2，2026-10-19）----
    # 选中集从提示词软提示升级为校验器硬闸：范围外既有节点的改动先带
    # 反馈软重试（模型还有机会自己纠正），末次尝试剔除并落 warnings
    # （T236 体例：不静默丢弃也不整批失败）。批内新建节点不算越界。
    # 步骤 4（2026-12-12，D1=A）：边类 op 放宽为「至少一端在范围内」，只选 A
    # 说「把 A 和 B 连起来」不再被旧口径（add_edge 两端都须选中）剔掉。
    # scope_ids 取 full_snapshot（current 可能被焦点收缩/压缩替换过）。
    scope_ids_all = [str(s) for s in (full_snapshot.get("scope_node_ids") or [])]
    scope_dropped: list = []
    if scope_ids_all and phase in SCOPE_GATE_PHASES and raw_ops:
        kept_ops, dropped_items = split_ops_by_scope(current, raw_ops, scope_ids_all)
        if dropped_items and attempt < retries:
            labels_all = "、".join(
                label for item in dropped_items for label in item["labels"]
            )[:300]
            return raw_ops, summary, [{
                "index": "scope",
                "op": str(dropped_items[0]["op"].get("op") or ""),
                "reason": f"以下操作触及未选中的节点（{labels_all}）：本次只允许改动选中的节点"
                          "（连线至少一端要在选中范围内），请去掉对这些节点的修改，只保留对选中节点的操作",
            }], []
        if dropped_items:
            raw_ops = kept_ops
            scope_dropped = dropped_items
    return raw_ops, summary, [], scope_dropped


async def _assemble_result_with_selfchecks(
    current: Dict[str, Any], raw_ops: list, summary: str, phase: str,
    instruction: str, focus_node_ids, pending_tool_errors: list,
    pending_checklist: list, scope_dropped: list, attempt: int, retries: int,
    self_check_enabled: bool, resolved_model: Dict[str, Any],
    counter: Dict[str, int], journal: Optional[list], emit,
) -> tuple:
    """执行阶段：build_next_snapshot 落形＋warnings 降级＋语义自检四层
    （规则零成本/孤岛软重试/进阶链软重试/达成清单机检/深度批判 critic）。
    返回 (result, retry_errors)——retry_errors 非空＝带反馈重试（对应主链原
    `continue`），此时 result 为 None。"""
    result = build_next_snapshot(current, raw_ops)
    ops_for_summary = result.get("operations") or []
    # 空 summary 兜底按相位给（494）：forge 说的是技能不是图，而且 forge 的图操作
    # 本就被保险丝恒清空——「未提出图修改建议」在技能工坊语境里误导
    result["summary"] = summary or _fallback_summary(ops_for_summary) or (
        "本次未提出技能修改" if phase == "forge" and not ops_for_summary
        else ("本次未提出图修改建议" if not ops_for_summary else "")
    )
    result["raw_has_ops"] = bool(raw_ops)
    # T236：末次放行的失败 tool_calls 在这里降级——warnings 有可见出口
    # （前端 harness-run.js:1009 渲染成 ⚠️ 行、:641 随条目存历史），用户
    # 看得见哪几步被跳过、为什么；合法 ops 已由上面的 build_next_snapshot
    # 照常应用。占 errors 会被前端整批抛错，合法操作又会被连坐。
    for err in pending_tool_errors:
        result.setdefault("warnings", []).append({
            "index": err.get("index", "tool"),
            "op": err.get("op") or "tool_call",
            "reason": f"工具调用解析失败，该步已跳过：{err.get('reason') or '未知原因'}",
        })
    # 阶段1-2：范围硬闸末次剔除的明细 → warnings（用户看得见剔了什么）
    if scope_dropped:
        for warn in scope_drop_warnings(scope_dropped):
            result.setdefault("warnings", []).append(warn)
    if phase == "apply" and (result.get("operations") or []):
        # 脚手架回收只伴随「真有操作被应用」的批次：零操作（重试耗尽的空手
        # 返回）时 next_snapshot 未变，这里若照跑会把用户全部待处理评价节点
        # 连同其连线静默删光，而 summary 还说「本次未提出图修改建议」
        result = _cleanup_remaining_eval_nodes(result, current)

    # ---- 语义自检：规则（零成本） ----
    result["self_check"] = {
        "rules": rule_selfcheck(current, instruction, focus_node_ids, raw_ops, phase=phase),
    }
    for issue in result["self_check"]["rules"].get("issues", []):
        result["warnings"].append({"index": "rules", "op": "selfcheck", "reason": issue})

    # ---- 语义自检：新建节点必须连线（软重试） ----
    isolated = find_isolated_created_nodes(current, result.get("operations") or [])
    if isolated:
        labels = "、".join(item.get("label") or item.get("id") for item in isolated)
        if attempt < retries:
            return None, [{
                "index": "isolated",
                "op": "create_node",
                "reason": f"新节点未连接到已有节点：{labels}。请补充 add_edge（若用户明确要独立节点，请在 summary 中说明）",
            }]
        result["warnings"].append({
            "index": "isolated",
            "op": "create_node",
            "reason": f"新节点未连接到已有节点：{labels}",
        })

    # ---- 拓展阶段：每个目标知识点必须生成完整进阶链（软重试） ----
    if phase == "expand":
        missing_chains = find_missing_expansion_chains(current, result.get("operations") or [], focus_node_ids)
        if missing_chains:
            detail = "；".join(
                f"节点 {item.get('id')}: {item.get('reason')}"
                for item in missing_chains
            )
            if attempt < retries:
                return None, [{
                    "index": "expand",
                    "op": "create_node",
                    "reason": "进阶链不完整：" + detail,
                }]
            result["warnings"].append({
                "index": "expand",
                "op": "create_node",
                "reason": "进阶链不完整：" + detail,
            })

    # ---- 语义自检：模型批判（一次轻量调用，仅在首次尝试） ----
    # 路径二第二步：达成清单的本地机检先行——可机检条目（节点存在/字段
    # 等于/边已连/已删）零成本核对 next snapshot，未达成按 T236 体例带
    # 反馈重试（continue 在 critic 之前＝不为已知未达成的结果花质检调用）；
    # 末次放行降 warnings。语义条目（解析不出机检结构）才交 critic。
    checklist_state: Optional[Dict[str, Any]] = None
    if pending_checklist and raw_ops:
        checklist_state = verify_checklist(
            pending_checklist, current, result.get("next_snapshot"),
        )
        result["self_check"]["checklist"] = checklist_state
        machine_failed = [i for i in checklist_state["items"]
                          if i["kind"] == "machine" and not i["passed"]]
        if machine_failed and attempt < retries:
            return None, [
                {
                    "index": "checklist",
                    "op": "goal",
                    "reason": "达成清单未达成：" + i["text"] + "（" + i["detail"] + "）。"
                              "请补上达成该目标所需的操作，或修正清单后再提交",
                }
                for i in machine_failed
            ]
        summary_line = (f"本次目标 {checklist_state['total']} 条，"
                        f"达成 {checklist_state['achieved']} 条")
        if checklist_state["semantic"]:
            summary_line += f"（另有 {len(checklist_state['semantic'])} 条语义条目由深度自检核对）"
        result["warnings"].append({"index": "checklist", "op": "goal", "reason": summary_line})
        for i in machine_failed:
            result["warnings"].append({
                "index": "checklist",
                "op": "goal",
                "reason": "达成清单未达成：" + i["text"] + "（" + i["detail"] + "）",
            })
    if self_check_enabled and raw_ops and attempt == 0 and _should_selfcheck_ops(raw_ops):
        emit({"type": "status", "stage": "selfcheck", "message": "正在进行深度自检…"})
        critic = await _selfcheck_ops(
            current, instruction, raw_ops, resolved_model, counter=counter,
            result_snapshot=result.get("next_snapshot"),
            **({"journal": journal} if journal is not None else {}),
            # checklist 只在有机检未覆盖的语义条目时才传（条件 kwargs：
            # 缺 checklist 的旧路径调用形态不变，tests 固定签名桩不受扰）
            **({"checklist": checklist_state["semantic"]}
               if checklist_state and checklist_state.get("semantic") else {}),
        )
        result["self_check"]["critic"] = critic
        critic_errors = [
            {"index": "selfcheck", "op": "critic", "reason": reason}
            for reason in critic.get("issues", [])
        ] + [
            {"index": "selfcheck", "op": "critic", "reason": "缺少：" + reason}
            for reason in critic.get("missing", [])
        ]
        if critic_errors and not critic.get("ok", True) and attempt < retries:
            return None, critic_errors
        if not critic.get("ok", True):
            for warn in critic_errors:
                result["warnings"].append(warn)
            if not critic_errors:
                # 基线实锤（2026-10-25 A2/A3，case 3/4/9/15/16 全 500）：critic 判
                # fail 却不带 issues/missing → 旧码 return None, [] → 主链当作
                # 无错误、None 流进 finalize 崩 500。与 parse_selfcheck 的
                # parse_error 宽容口径一致：没有具体问题的 fail 不构成可行动
                # 反馈，降 warning 放行。
                result["warnings"].append({
                    "index": "selfcheck", "op": "critic",
                    "reason": "深度自检未通过但未给出具体问题（回包缺 issues/missing），已放行，请自行复核",
                })

    if result["errors"] and attempt < retries:
        return None, result["errors"]
    return result, []


# ---- 零操作透明化（步骤 2，2026-12-11 计划 P2）----
# 模型空操作时，模型自己的 summary 常常是空的；_assemble_result_with_selfchecks
# 会先回落成「本次未提出图修改建议」这种没有信息量的通用句。这里只在通用句
# （或仍为空）时补一句确定性原因，带「看到了什么」——有焦点报焦点名，无焦点报
# 全图节点数。不改模型给出的真实拒绝原因（例如「目标不存在」），也不调模型。
_NO_OPS_GENERIC_SUMMARIES = ("本次未提出图修改建议", "本次未提出技能修改")
_NO_OPS_SCOPE_PHASES = ("normal", "evaluate", "apply", "expand", "coach")


def _focus_label_list(current: Dict[str, Any], focus_node_ids) -> list:
    """焦点 id → 可读标签（保留传入顺序、去重、截断防长标题撑爆原因句）。"""
    focus = [str(item) for item in (focus_node_ids or []) if str(item)]
    by_id = {
        str(node.get("id") or ""): str(node.get("label") or node.get("title") or "")
        for node in (current.get("nodes") or [])
        if isinstance(node, dict)
    }
    labels = []
    for fid in focus:
        label = by_id.get(fid, "").strip()
        if label and label not in labels:
            labels.append(label[:24])
    return labels


def _no_ops_reason_text(current: Dict[str, Any], focus_node_ids) -> str:
    """零操作的确定性原因句：报了焦点就点名，没报焦点就说全图规模并给出续做提示。"""
    focus = [str(item) for item in (focus_node_ids or []) if str(item)]
    if focus:
        labels = _focus_label_list(current, focus)
        if labels:
            shown = "、".join("「" + label + "」" for label in labels[:3])
            suffix = f"等 {len(focus)} 个焦点" if len(focus) > 3 else ""
            return f"已检查焦点节点{shown}{suffix}，未找到需要修改的结构。"
        return f"已检查焦点节点（{len(focus)} 个），未找到需要修改的结构。"
    node_count = len(current.get("nodes") or [])
    omitted = int(current.get("omitted_node_count") or 0)
    scope = (f"已检查 {node_count} 个节点（大图已按焦点省略 {omitted} 个）"
             if omitted > 0 else f"已检查全图 {node_count} 个节点")
    return (f"{scope}，未找到与指令匹配的修改；"
            "如果目标在选中范围内，请选中后重发。")


def _fill_no_ops_transparency(
    result: Dict[str, Any], current: Dict[str, Any], phase: str, focus_node_ids,
) -> None:
    """零操作结果补确定性原因与查看范围（usage 与前端气泡共用）。

    - 只改「通用兜底句」或空 summary；模型给出的真实原因原样保留。
    - chat/preset/forge 不是改图语境，不套「已检查全图 N 个节点」。
    - view_scope 记模型实际看到的节点数与焦点数（后台可能已按焦点收缩快照）。
    """
    if str(result.get("status") or "") != "no_ops":
        return
    if phase not in ("chat", "preset", "forge"):
        result["view_scope"] = {
            "nodes": len(current.get("nodes") or []),
            "focus_count": len([item for item in (focus_node_ids or []) if str(item)]),
        }
    summary = str(result.get("summary") or "").strip()
    if phase in _NO_OPS_SCOPE_PHASES and (not summary or summary in _NO_OPS_GENERIC_SUMMARIES):
        summary = _no_ops_reason_text(current, focus_node_ids)
        result["summary"] = summary
    # 只有改图相位的原因才进统计列；chat/preset/forge 的零操作是正常形态，
    # 把「答案正文」塞进 no_ops_reason 会污染「为什么没改」的分布。
    if summary and phase in _NO_OPS_SCOPE_PHASES:
        result["no_ops_reason"] = summary[:200]


async def _finalize_review_result(
    result: Dict[str, Any], current: Dict[str, Any], phase: str, focus_node_ids,
    instruction: str, scope_dropped: list, last_raw: str,
    reasoning_seen: Dict[str, bool], call_counter: Dict[str, int],
    context_metrics: Optional[Dict[str, Any]], fallback_used: Optional[Dict[str, str]],
    resolved_model: Dict[str, Any], journal: Optional[list],
    counted_call, consume_model_output, emit,
) -> Dict[str, Any]:
    """收尾阶段：孤岛自动连线/进阶补链、大批拆段提示、复述确认节拍、结果字段
    装配（phase/model_calls/out_chars/reasoning_stripped/context_metrics/
    fallback_used）。返回最终 result。"""
    if phase in ("normal", "expand", "coach"):
        result = _auto_connect_isolated(current, result, focus_node_ids, instruction)
    if phase == "expand":
        result = _complete_expand_chains(current, result, focus_node_ids)
    # ---- 大批拆段提示（阶段1-3）：超 BATCH_SEGMENT_OPS 条的批次告知
    # 拆段信息；超巨批次加「缩小范围」建议。段渲染与应用由前端按
    # batch_segments 元数据完成（服务端不代拆——应用是前端动作）。
    final_ops = result.get("operations") or []
    if len(final_ops) > BATCH_SEGMENT_OPS:
        seg_count = (len(final_ops) + BATCH_SEGMENT_OPS - 1) // BATCH_SEGMENT_OPS
        seg_reason = (f"本批共 {len(final_ops)} 条操作，超过单批 {BATCH_SEGMENT_OPS} 条，"
                      f"已按 {BATCH_SEGMENT_OPS} 条一段拆成 {seg_count} 段，建议逐段确认应用")
        if len(final_ops) > BATCH_OVERSIZED_OPS:
            seg_reason += (f"；共 {len(final_ops)} 条属超巨批次，建议缩小范围"
                           "（例如先选中要整理的节点再发指令）分次进行")
        result.setdefault("warnings", []).append({
            "index": "batch",
            "op": "operations",
            "reason": seg_reason,
        })
        result["batch_segments"] = {
            "segment_ops": BATCH_SEGMENT_OPS,
            "segments": seg_count,
            "oversized": len(final_ops) > BATCH_OVERSIZED_OPS,
        }
    # ---- 复述确认节拍（阶段1-1）：规则触发（≥CONFIRM_MIN_OPS 条或
    # 范围闸门观察到越界企图）时，让模型用自己的话复述这批方案，
    # 前端先出确认卡、用户点头才展示操作清单。复述是对模型的强迫
    # 自检（说错目标名当场暴露）。失败静默降级：不带 confirm 字段，
    # 直接出清单（T79 哲学，绝不阻断）。
    if (phase in CONFIRM_PHASES and final_ops
            and (len(final_ops) >= CONFIRM_MIN_OPS or scope_dropped)):
        confirm_text = ""
        try:
            emit({"type": "status", "stage": "confirm",
                  "message": "这批改动较大，正在向你复述计划…"})
            label_map = {
                str(n.get("id") or ""): str(n.get("label") or n.get("title") or n.get("id") or "")
                for n in (current.get("nodes") or [])
            }
            op_lines = []
            for op in final_ops[:12]:
                name = str(op.get("op") or "")
                if name in ("update_node", "delete_node"):
                    target = label_map.get(str(op.get("id") or ""),
                                           str(op.get("id") or ""))
                    op_lines.append(f"{('删除' if name == 'delete_node' else '更新')}节点「{target}」")
                elif name == "create_node":
                    op_lines.append(f"新建节点「{str(op.get('label') or '') or '未命名'}」")
                elif name == "add_edge":
                    op_lines.append("新增连线 " + label_map.get(str(op.get("from") or ""), str(op.get("from") or ""))
                                    + " → " + label_map.get(str(op.get("to") or ""), str(op.get("to") or "")))
                elif name in ("remove_edge", "update_edge"):
                    op_lines.append(name.replace("_edge", "") + "连线 " + str(op.get("from") or "")
                                    + " → " + str(op.get("to") or ""))
                else:
                    op_lines.append(name)
            if len(final_ops) > 12:
                op_lines.append(f"…等共 {len(final_ops)} 条")
            raw_confirm = await counted_call(
                build_confirm_messages(
                    instruction, "\n".join(op_lines),
                    str(result.get("summary") or ""),
                ),
                resolved_model, 400,
            )
            text_confirm, _only = consume_model_output(raw_confirm)
            text_confirm = _clamp_display_summary(text_confirm)
            if text_confirm and not _looks_like_machine_text(text_confirm):
                confirm_text = text_confirm
        except Exception:
            confirm_text = ""
        if confirm_text:
            result["confirm"] = {
                "text": confirm_text,
                "reason": "ops" if len(final_ops) >= CONFIRM_MIN_OPS else "scope",
            }
            if journal is not None:
                journal.append({
                    "stage": "confirm",
                    "reason": result["confirm"]["reason"],
                    "text": confirm_text[:400],
                })
    # 步骤 2：零操作补原因与查看范围（放在落形/自检/补链之后，看到的就是最终图）
    _fill_no_ops_transparency(result, current, phase, focus_node_ids)
    result["phase"] = phase
    result["model_calls"] = call_counter["n"]
    result["out_chars"] = len(last_raw)
    result["reasoning_stripped"] = reasoning_seen["hit"]
    if context_metrics:
        result["context_metrics"] = context_metrics
    # T95：记录本次成功靠的是哪个备用模型（观测换模型率；api 事件落盘）
    if fallback_used:
        result["fallback_used"] = dict(fallback_used)
    return result


async def review_graph(
    snapshot: Any,
    instruction: str,
    model: Optional[Dict[str, Any]] = None,
    max_tokens: int = 4000,
    retries: int = 1,
    phase: str = "normal",
    context: str = "",
    level: str = "",
    style: str = "",
    custom_style: str = "",
    focus_node_ids=None,
    mode: str = "auto",
    self_check: str = "auto",
    history=None,
    previous_ops=None,
    previous_snapshot=None,
    all_previous_ops=None,
    initial_snapshot=None,
    progress=None,
    journal: Optional[list] = None,
    thinking: str = "",
    fallback_models=None,
    account: str = "default",
) -> Dict[str, Any]:
    """Review the snapshot and return validated graph operations.

    account（多账号 P1）：知识检索工具（kb_*）读哪个账号的 knowledge/formulas
    文件；缺省 default 与旧行为一致。

    mode: "tools" (force function calling), "json" (force free-form JSON),
    or "auto" (try tools, fall back to JSON when the provider rejects them).

    progress: 可选回调（dict 事件），流式请求时由 api 层传入；事件两类——
    {"type":"status","stage":...,"message":...} 阶段进度、
    {"type":"delta","text":...} 模型正文增量。不传则零开销。

    journal: 可选 list（T96 事件日志），每次模型调用的往返（messages 原文、
    模型原话、tool_calls）按序 append，由 api 层随事件落盘。不传则零开销，
    测试桩/battery 直调路径行为不变。

    thinking: 可选推理档位覆盖（''/low/medium/high/max）。优先于模型条目自带档位，
    只传给本函数内解析出的 model dict。2026-11-13 起不再有相位默认（T97 退役），
    六个功能统一跟随前端槽位档位；'' 表示不覆盖＝不发思考参数。

    fallback_models: 可选备用模型列表（T95，前端用户开关开启时才随 payload
    传来），至多 2 个 {provider, api_key, model, base_url}。主模型调用抛
    HarnessError 且错误值得换模型（401/408/429/5xx/网络类，400 不换）时依序
    切换候选，重开完整 attempt 循环；换上的候选在结果里走 fallback_used 字段，
    并给 journal 追一条 stage="fallback" 条目。非 list/无有效项 → 不启用。

    T93 查询回灌：工具表含只读查询工具（normal/expand/apply/preset/chat）时，模型可
    先调用 read_node/list_neighbors/search_nodes（2026-10-03 起另有 search_knowledge/
    search_formulas 检索用户知识库与公式速查），后端对完整快照/知识数据执行查询并以
    role:"tool" 消息回灌，模型看完结果再出编辑方案；最多 MAX_TOOL_STEPS 步，
    到顶后剥掉只读工具并明示直接出方案。同批混入的编辑调用不执行，只回
    {"deferred": true} 让模型单独重发。evaluate 保持单轮；chat 工具表是纯只读
    （2026-10-03 智能化第二期改），查询回灌照常工作但最终只出文字回答。
    """
    def _emit(event: Dict[str, Any]) -> None:
        if progress is None:
            return
        try:
            progress(event)
        except Exception:
            logger.debug("harness progress emit failed", exc_info=True)

    # ---- 模型调用计数：随结果返回，供延迟归因（次数 vs 单次耗时）与优化验证 ----
    call_counter = {"n": 0}
    context_metrics: Optional[Dict[str, Any]] = None
    reasoning_seen = {"hit": False}

    async def _counted_call(messages, model_, max_tokens_, **kw):
        call_counter["n"] += 1
        return await _call_model(messages, model_, max_tokens_, **kw)

    def _consume_model_output(raw_dict: Dict[str, Any]) -> tuple:
        """把一次模型输出剥成 (正文, 只出思维链标记)；幂等，查询循环每轮复用。"""
        text = strip_reasoning(raw_dict.get("content") or "")
        only = bool(raw_dict.get("reasoning_only"))
        if not text.strip() and raw_dict.get("reasoning_content"):
            # 正文为空时回退 reasoning_content——与 _call_model 共用同一门槛
            # （_promote_reasoning）：剥掉思考标签后能解析出 JSON 才算模型正式
            # 输出；裸散文式思维链不回退（2026-09-30）
            text, promoted, prose_only = _promote_reasoning(text, raw_dict["reasoning_content"])
            if promoted:
                reasoning_seen["hit"] = True
            only = only or prose_only
        if raw_dict.get("reasoning_stripped") or raw_dict.get("reasoning_fallback") or only:
            reasoning_seen["hit"] = True
        return text, only

    # ---- 澄清阶段：快照归一/相位识别/coach 统计/评价空图短路（T396 拆分）----
    prep, early_result = await _prepare_review_request(
        snapshot, instruction, context, phase, focus_node_ids, account, _emit,
    )
    if early_result is not None:
        return early_result
    current = prep["current"]
    full_snapshot = prep["full_snapshot"]
    context = prep["context"]
    instruction = prep["instruction"]
    phase = prep["phase"]
    coach_block = prep["coach_block"]

    full_context = str(context or "")
    resolved_model = _resolve_model(model)
    _apply_thinking_default(resolved_model, thinking)
    provider = resolved_model["provider"]

    mode = str(mode or "auto").strip().lower()
    # ---- 澄清阶段：确定性撤销前置短路（T396 拆分，不调模型直接回滚）----
    # 模式相位例外（488：2026-11-18 forge，2026-11-19 补 chat/preset）：三个都是显式
    # 锁定的模式通道——「撤销/重来/不要了」说的是本模式的产物（技能草稿／答疑里聊的
    # 内容／创造中的稿子），不是画布上那批图操作；短路回滚会误撤上一批编辑。chat
    # 还背着只读承诺（工具表纯只读），绕过模型去回滚画布更名不正言不顺。交给模型
    # 按各自语境处理。
    undo_result = (
        None if phase in ("forge", "chat", "preset")
        else _try_deterministic_undo(
            instruction, focus_node_ids, previous_ops, all_previous_ops,
            previous_snapshot, initial_snapshot, snapshot, current,
            call_counter, _emit,
        )
    )
    if undo_result is not None:
        return undo_result

    self_check_mode = str(self_check or "auto").strip().lower()
    self_check_enabled = (
        self_check_mode == "on"
        or (self_check_mode == "auto" and phase in ("normal", "apply"))
    )

    last_raw = ""
    last_errors = []

    # 2026-10-03 智能化第二期：知识检索工具的数据源（惰性加载——首个 kb 工具
    # 调用时才读盘；同请求内只加载一次，跨请求由 _load_user_kb 的 mtime 缓存兜着）
    kb_data: Optional[Dict[str, list]] = None

    def _kb() -> Dict[str, list]:
        nonlocal kb_data
        if kb_data is None:
            kb_data = _load_user_kb(account)
        return kb_data

    def messages_for_attempt(retry_errors: str = "") -> list:
        if phase == "evaluate":
            return build_evaluate_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
        if phase == "apply":
            return build_apply_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
        if phase == "expand":
            return build_expand_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
        if phase == "preset":
            return build_preset_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
        if phase == "forge":
            return build_forge_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
        if phase == "chat":
            # 答疑模式（三模式切换器）：normal 提示词 + 只读红线段；
            # 工具表同 normal，解析路径完全同构
            messages = build_review_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
            # T150：只增不改——红线段拼进头部消息的副本换槽，不动 build 期消息本体
            messages[0] = {**messages[0], "content": messages[0]["content"] + HARNESS_CHAT_REDLINE}
            return messages
        if phase == "coach":
            # 课程表体检：报告模板拼 system 尾（同 chat 红线的副本换槽），预计算
            # 统计块拼最后一条 user 消息尾部（副本换槽）。统计块要插在难度后缀
            # 【前面】——外层会把 user 尾部重组为「原文＋工具提示＋history＋难度」
            # （见 _splice_attempt_messages），若统计块压住难度后缀，重组的 endswith 剥离会失配、
            # 难度文本在正文里出现两遍。
            messages = build_review_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)
            messages[0] = {**messages[0], "content": messages[0]["content"] + HARNESS_COACH_REPORT_PROMPT}
            for idx in range(len(messages) - 1, -1, -1):
                if isinstance(messages[idx], dict) and messages[idx].get("role") == "user":
                    # 统计块要插在讲解方式块【前面】：整块剥离再重拼，只剥难度
                    # 一段会让风格/自定义偏好留在正文中部（T613）
                    content = strip_pedagogy_suffix(messages[idx].get("content") or "")
                    messages[idx] = {
                        **messages[idx],
                        "content": content + coach_block + _pedagogy_suffix(level, style, custom_style),
                    }
                    break
            return messages
        return build_review_messages(current, instruction, retry_errors, full_context, level, focus_node_ids, style, custom_style)

    # ---- 计划阶段：T94 上下文预算与历史压缩（T396 拆分）----
    history, history_compacted, context_est = await _compact_history_budget(
        history, messages_for_attempt, resolved_model, journal,
    )

    # ---- T95 上游容错：主模型失败且值得换模型时，依序尝试备用候选 ----
    # fallback_models 只在用户开关开启时随 payload 出现（api 层已清洗），
    # primary 在候选链首位；内层 attempt 循环成功路径全部直接 return，天然
    # 短路；HarnessError 逃出主循环后由下方 except 判定是否降级到下一候选。
    fallback_candidates = _sanitize_fallback_models(fallback_models) or []
    candidate_count = 1 + len(fallback_candidates)
    fallback_used: Optional[Dict[str, str]] = None
    last_error: Optional[HarnessError] = None
    for candidate_index in range(candidate_count):
        if candidate_index > 0:
            candidate = fallback_candidates[candidate_index - 1]
            try:
                switched = _resolve_model(candidate)
            except HarnessError as cfg_exc:
                # 候选配置非法（未知 provider 且无 base_url、远程端点非 https
                # 等）＝不是可运行的模型：发提示并跳过，继续试下一个候选
                _emit({
                    "type": "status",
                    "stage": "fallback",
                    "message": f"⚠ 备用模型 {candidate.get('model') or '?'} 配置不可用，已跳过：{cfg_exc}",
                    "attempt": 0,
                })
                _journal_fallback(journal, resolved_model, candidate, cfg_exc)
                continue
            _apply_thinking_default(switched, thinking)
            _emit({
                "type": "status",
                "stage": "fallback",
                "message": f"⚠ {resolved_model.get('model') or '主模型'} 调用失败，尝试备用模型 {switched.get('model') or '?'}…",
                "attempt": 0,
            })
            _journal_fallback(journal, resolved_model, switched, last_error)
            resolved_model = switched
            provider = resolved_model["provider"]
            fallback_used = {"provider": switched["provider"], "model": switched["model"]}
            # 新候选重开完整 attempt 循环：清空上一候选的原始输出与校验反馈
            last_errors = []
            last_raw = ""

        # per-candidate 派生：工具强制/JSON 模式随 provider 能力变化，换模型必须重算
        tools = build_tools(phase) if mode in ("auto", "tools") else None
        can_require = _supports_required_tool_choice(provider)
        if not tools:
            tool_choice = None
        elif phase in ("chat", "forge"):
            # 答疑模式：工具表照给（与 normal 同构）但永不强制调用——
            # 强制只会逼模型硬产出操作，与「只说不改」的红线相悖。
            # forge 同理（2026-11-18）：提示词要求信息不足先开口问，
            # 「创建技能」命中编辑意图词就 required 会堵死访谈
            tool_choice = "auto"
        elif phase in ("expand", "evaluate", "apply", "preset"):
            tool_choice = "required" if can_require else "auto"
        else:
            tool_choice = "required" if (_has_edit_intent(instruction) and can_require) else "auto"
        json_mode = _supports_json_mode(provider) if mode != "tools" else False
        # T412：命中空正文轮后才创建的重试模型副本（思考档压 low）。放在
        # candidate 循环内＝换备用模型后重新从原档开始。
        retry_model: Optional[Dict[str, Any]] = None
        retries = max(0, min(int(retries) if isinstance(retries, int) else 2, 4))
        try:
            for attempt in range(retries + 1):
                attempt_feedback = _summarize_errors(last_errors) if attempt > 0 else ""
                messages = messages_for_attempt(attempt_feedback)
                current_tools = list(tools) if tools else None
                current_choice = tool_choice if current_tools else None
                current_json = json_mode if not current_tools else False
                # T93：本相位工具表里是否有只读查询工具（chat/evaluate 没有，
                # 走不到查询回灌；只读名混进最终批次仍由 parse_tool_calls 兜底）
                readonly_enabled = bool(current_tools) and any(
                    schema.get("function", {}).get("name") in READONLY_TOOL_NAMES
                    or schema.get("function", {}).get("name") in SKILL_TOOL_NAMES
                    for schema in current_tools
                )
                # ---- 计划阶段：T150 尾部拼接（T396 拆分，见 _splice_attempt_messages）----
                messages = _splice_attempt_messages(
                    messages, level, history, phase, current_tools, tool_choice, readonly_enabled,
                    style, custom_style,
                )
                if attempt == 0:
                    context_metrics = _log_context_metrics(
                        messages, current, phase,
                        history_entries=len(history),
                        history_compacted=history_compacted,
                        context_est_tokens=context_est,
                        budget_tokens=HARNESS_CONTEXT_BUDGET_TOKENS,
                    ) or context_metrics

                # attempt 供前端重置流式预览：每轮都重新挂 on_delta，若前端只追加不重置，
                # 第 2/3 轮的残文会接在第 1 轮后面（T87）。只加字段，不动文案与结构。
                # step=0：查询回灌轮从 1 起递增（T93），前端用 attempt>0 || step>0 重置预览。
                _emit({
                    "type": "status",
                    "stage": "model",
                    "attempt": attempt,
                    "step": 0,
                    "message": "正在思考方案…" if attempt == 0
                    else f"正在根据校验反馈修正方案（第 {attempt + 1} 轮）…",
                })
                # on_delta 只在流式请求（progress 存在）时附带：测试桩/battery 的
                # _call_model 桩是固定签名，多余的 kwargs 会让它们直接抛 TypeError
                model_kwargs: Dict[str, Any] = {}
                if progress is not None:
                    model_kwargs["on_delta"] = lambda chunk: _emit({"type": "delta", "text": chunk})
                # T412：空正文轮之后的重试使用压过思考档的副本；正常轮原样用
                # resolved_model（critic/复述两处调用也仍用原档）。
                attempt_model = retry_model or resolved_model
                # T96 journal：记录本调用的降级形态（required→auto / tools→json），
                # 成功返回后统一落一条往返
                journal_fallback = ""
                try:
                    raw = await _counted_call(
                        messages,
                        attempt_model,
                        max_tokens,
                        tools=current_tools,
                        tool_choice=current_choice,
                        json_mode=current_json,
                        **model_kwargs,
                    )
                except HarnessError as exc:
                    if current_tools and mode == "auto":
                        if tool_choice == "required":
                            # 部分 provider（如 opencode 免费模型）不支持 required，先降级为 auto
                            logger.warning("tool_choice=required 失败，降级为 auto: %s", exc)
                            tool_choice = "auto"
                            journal_fallback = "tool_choice_auto"
                            raw = await _counted_call(
                                messages,
                                attempt_model,
                                max_tokens,
                                tools=current_tools,
                                tool_choice="auto",
                                **model_kwargs,
                            )
                        else:
                            logger.warning("工具调用失败，降级为自由 JSON: %s", exc)
                            tools = None
                            tool_choice = None
                            # T150：只增不改——降级剥工具提示同样走副本换槽
                            messages[-1] = {**messages[-1], "content": messages[-1]["content"].replace(TOOLS_USER_HINT, "").replace(TOOLS_AUTO_HINT, "").replace(READONLY_TOOLS_HINT, "").replace(HARNESS_CHAT_TOOLS_HINT, "").replace(SKILL_TOOLS_HINT, "")}
                            journal_fallback = "json_mode"
                            raw = await _counted_call(
                                messages,
                                attempt_model,
                                max_tokens,
                                json_mode=_supports_json_mode(provider),
                                **model_kwargs,
                            )
                    else:
                        raise
                _journal_roundtrip(
                    journal, "generate", raw,
                    attempt=attempt,
                    retry_feedback=attempt_feedback,
                    fallback=journal_fallback,
                    # 首轮主路径存 messages 全文；降级/重试轮的消息体可由首轮+反馈重建
                    messages=messages if attempt == 0 and not journal_fallback else None,
                )

                # 消费端再剥一次（幂等）：即使 _call_model 未经过（测试桩/旧路径）也能兜住
                _emit({"type": "status", "stage": "validate", "message": "方案已生成，正在校验操作…"})
                last_raw, reasoning_only_seen = _consume_model_output(raw)

                # ---- 执行阶段：T93 只读查询回灌循环（T396 拆分）----
                # 本调用已降级到自由 JSON（无工具通道）时查询回灌一并关闭；若模型仍
                # 吐出只读 tool_calls，由 parse_tool_calls 的错误软重试兜底
                if journal_fallback == "json_mode":
                    readonly_enabled = False
                raw, last_raw, reasoning_only_seen = await _run_readonly_query_loop(
                    raw, messages, full_snapshot, account, _kb, readonly_enabled,
                    current_tools, tool_choice, model_kwargs, attempt, journal,
                    attempt_model, max_tokens, last_raw, reasoning_only_seen,
                    _counted_call, _consume_model_output, _emit,
                    instruction, focus_node_ids, phase,
                )

                # ---- 执行阶段：解析模型输出（T396 拆分，见 _parse_plan_output）----
                parsed = _parse_plan_output(
                    raw, last_raw, reasoning_only_seen, current_tools, phase, attempt, retries,
                )
                if parsed["kind"] == "clarify":
                    # T263 访谈协议：追问轮零操作，统一走 _clarify_result_payload 出口
                    return _clarify_result_payload(
                        parsed["summary"], parsed["clarify"], current,
                        call_counter, last_raw, reasoning_seen, fallback_used,
                    )
                if parsed["kind"] == "retry":
                    last_errors = parsed["errors"]
                    # T412：空正文轮之后，下一轮改用压过思考档的模型副本（off/low
                    # 不覆盖，见 _lower_thinking_for_retry）；正常轮与 critic 不受影响
                    if parsed.get("reasoning_only") and retry_model is None:
                        retry_model = dict(resolved_model)
                        _lower_thinking_for_retry(retry_model)
                        logger.info(
                            "harness: empty reply (reasoning-only), retrying with thinking=%s",
                            retry_model.get("thinking") or "-",
                        )
                    continue
                raw_ops = parsed["ops"]
                summary = parsed["summary"]
                pending_checklist = parsed["checklist"]
                pending_tool_errors = parsed["tool_errors"]

                # 归一化操作名与字段别名：action/operation/type -> op；node_id -> id
                # ---- 执行阶段：相位白名单与遵从校验（T396 拆分，见 _enforce_phase_gates）----
                raw_ops, summary, gate_errors, scope_dropped = _enforce_phase_gates(
                    raw_ops, phase, instruction, summary, current, full_snapshot,
                    focus_node_ids, attempt, retries,
                )
                if gate_errors:
                    last_errors = gate_errors
                    continue

                # ---- 执行阶段：落形＋语义自检（T396 拆分，见 _assemble_result_with_selfchecks）----
                result, check_errors = await _assemble_result_with_selfchecks(
                    current, raw_ops, summary, phase, instruction, focus_node_ids,
                    pending_tool_errors, pending_checklist, scope_dropped,
                    attempt, retries, self_check_enabled, resolved_model,
                    call_counter, journal, _emit,
                )
                if check_errors:
                    last_errors = check_errors
                    continue
                if result is None:
                    # 防御（2026-10-25 基线实锤）：_assemble 的任何 (None, []) 路径
                    # 都不得把 None 送进 finalize——critic 空 issues 事故的兜底闸
                    result = build_next_snapshot(current, raw_ops)

                # ---- 收尾阶段：补链/拆段提示/复述确认/字段装配（T396 拆分）----
                return await _finalize_review_result(
                    result, current, phase, focus_node_ids, instruction, scope_dropped,
                    last_raw, reasoning_seen, call_counter, context_metrics, fallback_used,
                    resolved_model, journal, _counted_call, _consume_model_output, _emit,
                )

            parse_failure = {
                "status": "parse_error",
                "summary": "",
                "operations": [],
                "next_snapshot": current,
                "diff": [],
                "errors": last_errors or [{"reason": "模型输出解析失败"}],
                "warnings": [],
                "raw_has_ops": bool(last_raw.strip()),
                "out_chars": len(last_raw),
                "reasoning_stripped": reasoning_seen["hit"],
            }
            if fallback_used:
                parse_failure["fallback_used"] = dict(fallback_used)
            return parse_failure
        except HarnessError as exc:
            last_error = exc
            if candidate_index + 1 >= candidate_count or not _fallback_worthy(exc):
                # 400 等确定性失败换谁都没用；没有更多候选也只能原样抛出
                # （保持 api 层错误协议：HarnessError → 502 结构化 body）
                raise

    if last_error is None:  # pragma: no cover - 有候选时上面必然先 return 或先 raise
        raise HarnessError("模型调用失败")
    raise last_error


def _deterministic_focus(instruction: str, current: Dict[str, Any]) -> list:
    """指令里的「引号标签」全部能唯一定位到节点时，免模型直接给出焦点。

    返回去重后的节点 id 列表；任一词未命中或有歧义、或根本没有引号词，
    返回空列表交回模型解析（保守：宁可多调一次也不猜）。"""
    import re

    text = str(instruction or "")
    terms = re.findall(r"[「『\"“]([^」』\"”]{1,30})[」』\"”]", text)
    if not terms:
        return []
    nodes = current.get("nodes") or []
    ids = []
    for term in terms:
        matches = [
            str(n.get("id"))
            for n in nodes
            if str(n.get("label") or "") == term or str(n.get("id")) == term
        ]
        if len(matches) != 1:
            return []
        ids.append(matches[0])
    return list(dict.fromkeys(ids))


async def resolve_focus(
    snapshot: Any,
    instruction: str,
    model: Optional[Dict[str, Any]] = None,
    max_tokens: int = 900,
    retries: int = 1,
    context: str = "",
    level: str = "",
) -> Dict[str, Any]:
    current = normalize_snapshot(snapshot)

    # ---- 确定性快路径：引号标签唯一定位时零模型调用 ----
    fast_ids = _deterministic_focus(instruction, current)
    if fast_ids:
        return {
            "status": "ok",
            "focus_node_ids": fast_ids,
            "ambiguous": False,
            "question": "",
            "candidates": [],
            "model_calls": 0,
            "deterministic": True,
        }

    node_ids = {node["id"] for node in current["nodes"]}
    full_context = str(context or "")
    resolved_model = _resolve_model(model)
    json_mode = _supports_json_mode(resolved_model["provider"])
    retries = max(0, min(int(retries) if isinstance(retries, int) else 2, 4))
    last_errors = []
    for attempt in range(retries + 1):
        messages = build_resolve_messages(
            current,
            str(instruction or ""),
            full_context,
            level,
            _summarize_errors(last_errors) if attempt else "",
        )
        if attempt == 0:
            _log_context_metrics(messages, current, "resolve")
        raw = await _call_model(messages, resolved_model, max_tokens, json_mode=json_mode)
        payload = extract_json(strip_reasoning(raw["content"] or ""))
        if isinstance(payload, list):
            payload = {"focus_node_ids": payload}
        if not isinstance(payload, dict):
            last_errors = [{"index": "parse", "op": "resolve", "reason": "目标解析输出不是合法 JSON 对象"}]
            continue
        focus_ids = [
            str(item) for item in (payload.get("focus_node_ids") or [])
            if str(item) in node_ids
        ]
        candidates = payload.get("candidates") or []
        normalized_candidates = []
        for item in candidates:
            if not isinstance(item, dict):
                continue
            candidate_id = str(item.get("id") or "")
            if candidate_id in node_ids:
                normalized_candidates.append({
                    "id": candidate_id,
                    "label": str(item.get("label") or candidate_id),
                    "hint": str(item.get("hint") or ""),
                })
        return {
            "status": "ok",
            "focus_node_ids": list(dict.fromkeys(focus_ids)),
            "ambiguous": bool(payload.get("ambiguous")),
            "question": str(payload.get("question") or "").strip(),
            "candidates": normalized_candidates,
        }
    return {
        "status": "error",
        "focus_node_ids": [],
        "ambiguous": False,
        "question": "",
        "candidates": [],
        "errors": last_errors,
    }


def _cleanup_remaining_eval_nodes(result: Dict[str, Any], original_snapshot: Dict[str, Any]) -> Dict[str, Any]:
    remaining = [
        node for node in result.get("next_snapshot", {}).get("nodes", [])
        if node.get("kind") == "ai_eval"
    ]
    if not remaining:
        return result
    cleanup_ops = [
        {"op": "delete_node", "id": node["id"], "reason": "应用建议后自动清理 AI 评价节点"}
        for node in remaining
    ]
    _merge_post_ops(result.get("next_snapshot"), result, cleanup_ops,
                    diff_base=original_snapshot)
    return result
