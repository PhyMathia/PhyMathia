"""LLM token 用量与缓存命中计量（聊天主应用与 Φ助手的共享底层）。

上游 chat/completions 响应里的 usage 字段此前只写一行日志就丢弃——缓存
命中率无从谈起。本模块把每次调用的 usage 解析后追加落盘
data/usage/YYYY-MM-DD.jsonl，并提供按天/模型汇总（GET /api/usage/stats）。

缓存命中字段按各家兼容解析（取到哪个算哪个，全缺记 null）：
- DeepSeek: prompt_cache_hit_tokens
- OpenAI 系: prompt_tokens_details.cached_tokens
- Anthropic 式: cache_read_input_tokens（原生协议字段，个别兼容端点透传）

2026-10-08 补两维（结果可见性）：①失败调用也进账——record_failure 在各调用
点的错误出口（HTTP 非 200/连接异常/正文不可用）落 status=error 记录，token 数
为 null、error 存截断到 200 字符的原因，聚合进 errorRequests；②请求耗时——
成功与失败都带 durationMs（调用点用 elapsed_ms 从 monotonic 起点算），聚合出
avgDurationMs。旧记录没有 status/durationMs 字段，聚合按「成功、无耗时」兼容。

住进 server 包的理由：聊天主应用与 Φ助手（harness）两侧运行时都
import 得到 server 包（路径保证见 llm_common.py 头注）。
只依赖标准库；本模块不得 import 任何使用方。
"""

import json
import logging
import re
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

logger = logging.getLogger(__name__)


def _default_usage_dir() -> Path:
    # 与 src/server/config.py 的 DATA_DIR 同口径（仓库根 data/）：打包（frozen）
    # 时数据写到 exe 所在目录。2026-10-08 从 src/server/data/usage 拨回——T161
    # 收编模块时把目录带歪到包内，与全仓运行时数据约定相悖，且历史 JSONL 全在
    # 仓库根，包内目录只有搬家后的零星几天，统计会凭空缺历史。
    if getattr(sys, "frozen", False):
        root = Path(sys.executable).resolve().parent
    else:
        root = Path(__file__).resolve().parents[2]
    return root / "data" / "usage"


# 模块级属性、函数体内现取：测试 monkeypatch 此值即可换目录
USAGE_DIR = _default_usage_dir()

_APPEND_LOCK = threading.Lock()


def parse_usage(usage):
    """从上游 usage dict 提取 prompt/completion/缓存命中三个数，形状不符返回 None。"""
    if not isinstance(usage, dict):
        return None

    def _int(value):
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    hit = _int(usage.get("prompt_cache_hit_tokens"))
    if hit is None:
        details = usage.get("prompt_tokens_details")
        if isinstance(details, dict):
            hit = _int(details.get("cached_tokens"))
    if hit is None:
        hit = _int(usage.get("cache_read_input_tokens"))
    return {
        "prompt_tokens": _int(usage.get("prompt_tokens")),
        "completion_tokens": _int(usage.get("completion_tokens")),
        "cache_hit_tokens": hit,
    }


def _write_entry(entry):
    """JSONL 追加（当天一文件）；落盘失败只警告不抛——计量是旁路观测。"""
    try:
        usage_dir = USAGE_DIR
        usage_dir.mkdir(parents=True, exist_ok=True)
        path = usage_dir / f"{datetime.now():%Y-%m-%d}.jsonl"
        with _APPEND_LOCK:
            with path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError as e:
        logger.warning("usage_stats: 落盘失败（不影响主请求）: %s", e)
        return None
    return entry


def elapsed_ms(t0):
    """monotonic 起点 → 毫秒整数（耗时记账统一从这里取，负数截 0）。"""
    return max(0, int((time.monotonic() - t0) * 1000))


def _norm_duration(duration_ms):
    try:
        value = int(duration_ms)
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


_WF_KEY_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")

# 按运行聚合返回的轮数上限（T327）：窗口内每轮工作流一条，高频使用能上百轮；
# 面板只翻近期轮次，取最近 50 轮（与 records 的 500 同思路，防响应膨胀）
_WF_RUN_LIMIT = 50


def normalize_wf(wf):
    """工作流运行级标签消毒（2026-10-14）：前端 wfStats → 记账用精简体。

    只留 {run, node, hash}（≤64 字符白名单，超长/带空白/非字符串丢键）与
    wave（0-99 整数，非数/越界丢键）。全空返回 None——调用方据此不带 wf 键，
    旧代码不传即 None，与旧记录形状完全兼容。只做观测口径，不进 prompt 字节。
    """
    if not isinstance(wf, dict):
        return None
    out = {}
    for key in ("run", "node", "hash"):
        value = wf.get(key)
        if isinstance(value, str) and _WF_KEY_RE.match(value):
            out[key] = value
    wave = wf.get("wave")
    if isinstance(wave, bool):
        wave = None
    else:
        try:
            wave = int(str(wave))
        except (TypeError, ValueError):
            wave = None
    if isinstance(wave, int) and 0 <= wave <= 99:
        out["wave"] = wave
    return out or None


def record_usage(provider, model, kind, session_id, usage, duration_ms=None, wf=None):
    """解析并追加一条成功用量记录；解析不出任何 token 数时静默跳过。

    返回写入的条目 dict（测试/调用方可用），未写入返回 None。
    计量是旁路观测：任何落盘失败只记警告，绝不影响主请求。
    wf：工作流运行级标签（normalize_wf 精简化）——前端工作流请求带上来，
    非工作流调用不传；落 entry 的 "wf" 键， summarize records 原样透出。
    """
    parsed = parse_usage(usage)
    if parsed is None or (parsed["prompt_tokens"] is None and parsed["completion_tokens"] is None):
        return None
    entry = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "kind": str(kind or ""),
        "provider": str(provider or ""),
        "model": str(model or ""),
        "sessionId": str(session_id or ""),
        "status": "ok",
        "durationMs": _norm_duration(duration_ms),
        **parsed,
    }
    norm_wf = normalize_wf(wf)
    if norm_wf:
        entry["wf"] = norm_wf
    return _write_entry(entry)


def failure_detail(exc) -> str:
    """失败记账用的错误串（T302）：HTTPStatusError（resp.raise_for_status 抛出）
    时把上游响应体片段拼进去——此前 raise_for_status 型发送段只存「状态码+URL」，
    上游拒绝原因（响应体）丢失，排障只能外部 curl 复现。口径与 chat 主链路
    （models_routes「HTTP {status}: {body}」）一致；其余异常退回 str(e)，
    最终 200 字截断仍由 record_failure 统一收口。"""
    resp = getattr(exc, "response", None)
    if resp is not None:
        try:
            body = (resp.text or "").strip()
        except Exception:
            body = ""
        if body:
            return f"HTTP {getattr(resp, 'status_code', '')}: {body[:300]}"
    try:
        return str(exc).strip() or type(exc).__name__
    except Exception:
        return type(exc).__name__


def record_failure(provider, model, kind, session_id, error, duration_ms=None, wf=None):
    """失败调用也进账：HTTP 非 200/连接异常/正文不可用等落一条 status=error
    记录（token 数为 null，error 存截断到 200 字符的原因）。

    在调用方 except 链里被调用，自身绝不抛（写失败只警告），否则会顶掉原异常。
    wf：同 record_usage 的工作流运行级标签——失败的节点也归得到它那一轮，
    面板「波」列才连失败行也看得见是谁出的事。
    """
    try:
        message = str(error).strip() if error is not None else ""
    except Exception:
        message = ""
    entry = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "kind": str(kind or ""),
        "provider": str(provider or ""),
        "model": str(model or ""),
        "sessionId": str(session_id or ""),
        "status": "error",
        "durationMs": _norm_duration(duration_ms),
        "error": message[:200] or "unknown",
        "prompt_tokens": None,
        "completion_tokens": None,
        "cache_hit_tokens": None,
    }
    norm_wf = normalize_wf(wf)
    if norm_wf:
        entry["wf"] = norm_wf
    return _write_entry(entry)


def _agg_bucket():
    return {"requests": 0, "errorRequests": 0, "hitKnownRequests": 0,
            "promptTokens": 0, "completionTokens": 0, "totalTokens": 0,
            "cachedTokens": 0, "durationMsSum": 0, "durationKnown": 0}


def _agg_add(bucket, entry):
    bucket["requests"] += 1
    if entry.get("status") == "error":
        # 失败调用计次不计 token（旧记录无 status 字段＝成功，向后兼容）
        bucket["errorRequests"] += 1
    duration = entry.get("durationMs")
    if isinstance(duration, (int, float)) and duration >= 0:
        bucket["durationMsSum"] += int(duration)
        bucket["durationKnown"] += 1
    prompt = entry.get("prompt_tokens")
    completion = entry.get("completion_tokens")
    hit = entry.get("cache_hit_tokens")
    if prompt is not None:
        bucket["promptTokens"] += prompt
    if completion is not None:
        bucket["completionTokens"] += completion
    # 画图主数值：prompt+completion 合计（一侧缺失按 0 计，两个都缺仍是 0）
    bucket["totalTokens"] += (prompt or 0) + (completion or 0)
    if hit is not None:
        # 命中率只在「上游确实回报了命中字段」的请求上累计——不回报的
        # 供应商混进分母只会把命中率无声拉低，读数时以 hitKnownRequests 为准
        bucket["hitKnownRequests"] += 1
        bucket["cachedTokens"] += hit


def _agg_finalize(bucket):
    out = dict(bucket)
    out["hitRate"] = (round(bucket["cachedTokens"] / bucket["promptTokens"], 4)
                      if bucket["promptTokens"] else None)
    out["avgDurationMs"] = (round(bucket["durationMsSum"] / bucket["durationKnown"])
                            if bucket["durationKnown"] else None)
    return out


# ===== 读缓存（T200，平移 T209 的文件指纹法）：summarize 过去每次调用全量重扫——
# 逐文件 read_text + 逐行 json.loads，历史文件内容永不变化也得陪跑，用量面板每开
# 一次付一次。按「文件指纹 (mtime_ns, size)」缓存整份解析结果：指纹未变的重复读取
# 零 IO（历史文件天然全命中），只有当天在追加的文件失配重读。LRU 上限防长驻进程
# 把读过的文件全留在内存；entries 是缓存共享 dict，调用方只读、绝不就地改。
# 读缓存按文件驻留；上限必须 ≥ 单次查询窗口的文件数（90/365 天窗口会超过
# 32 个），否则 LRU 每轮把刚读的逐出、缓存永不命中，summarize 每次全量重扫
_USAGE_CACHE_MAX_FILES = 128
_USAGE_CACHE_LOCK = threading.Lock()
_usage_cache: dict = {}   # str(path) -> {"key": (mtime_ns, size), "entries": [entry, ...]}


def _load_day_entries(path: Path) -> list:
    """带缓存的整文件解析 → [entry_dict]。坏行/空行/非 dict 行跳过（与从前逐行
    扫描同口径）；读不到（含文件消失）返回 [] 并顺手清掉该路径的缓存。"""
    strpath = str(path)
    try:
        st = path.stat()
    except OSError:
        with _USAGE_CACHE_LOCK:
            _usage_cache.pop(strpath, None)
        return []
    key = (st.st_mtime_ns, st.st_size)
    with _USAGE_CACHE_LOCK:
        hit = _usage_cache.get(strpath)
        if hit and hit["key"] == key:
            _usage_cache[strpath] = _usage_cache.pop(strpath)   # LRU：命中挪到队尾
            return hit["entries"]
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        with _USAGE_CACHE_LOCK:
            _usage_cache.pop(strpath, None)
        return []
    entries: list = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(entry, dict):
            entries.append(entry)
    with _USAGE_CACHE_LOCK:
        _usage_cache[strpath] = {"key": key, "entries": entries}
        while len(_usage_cache) > _USAGE_CACHE_MAX_FILES:
            _usage_cache.pop(next(iter(_usage_cache)))
    return entries


def summarize(days=30, records=0, session=None):
    """读最近 N 天的 JSONL，返回按天/按模型/按用途/总体的汇总。

    返回键：
    - days/models/total：既有三桶（requests/promptTokens/completionTokens/
      totalTokens/cachedTokens/hitRate/hitKnownRequests；requests 含失败调用，
      失败次数看 errorRequests、平均耗时看 avgDurationMs——只累计带了
      durationMs 的记录）
    - series：天×模型交叉表 {日期: {模型: 聚合桶}}——前端「每日趋势按模型
      分线」折线图的数据源
    - kinds：按用途（chat/extract/describe/docs/summary/harness…）聚合
      {用途: 聚合桶}——前端「用途分布」条形图的数据源
    - records：records>0 时附带范围内最近 N 条调用明细（时间倒序，上限
      500）——前端「最近调用」明细卡的数据源；旧记录无 status 按「成功」、
      无 durationMs 为 null（与聚合同一套兼容口径）
    - wfRuns（T327）：按 wf.run 把工作流调用聚成一轮一行，{run: 聚合桶+run/
      nodes/waves/firstTs/lastTs}，按最近活跃时间倒序、封顶 50 轮——前端
      「工作流运行（按轮）」卡的数据源。聚合桶与既有桶同构（requests 含失败，
      cachedTokens≈预计省下的 prompt），nodes/waves 为去重计数；非工作流
      调用与缺 run 形状不进这里
    - currentSession（T197）：session 传会话 id 时附带回读桶——范围内 sessionId
      精确匹配该 id 的聚合（与各桶同构，失败/耗时口径同 total）。聊天/工作流/
      滚动摘要落盘时都带画布会话 id；知识提取等无会话上下文的内部调用落空串，
      天然不入会话账。session 未传/空串为 None（旧调用方零影响）；传了但范围内
      无匹配是 requests=0 的桶（前端据此区分「没问」与「还没花」）
    """
    try:
        day_limit = max(1, min(365, int(days)))
    except (TypeError, ValueError):
        day_limit = 30
    try:
        # 上限 500 防调用方传超大值把响应撑爆；负数/垃圾值归 0（不带明细）
        record_limit = max(0, min(500, int(records)))
    except (TypeError, ValueError):
        record_limit = 0
    cutoff = (datetime.now() - timedelta(days=day_limit - 1)).strftime("%Y-%m-%d")
    # T197 会话维度：session 传会话 id 时附带回读桶，entry 的 sessionId 是精确
    # 匹配键。消毒同 wf 键思路：截 128 字符防病态查询，strip 后空串视为未传。
    session_key = str(session or "").strip()[:128] or None
    session_bucket = _agg_bucket() if session_key else None
    by_day = {}
    by_model = {}
    by_kind = {}
    by_series = {}
    by_wf_run = {}
    total = _agg_bucket()
    collected = []
    try:
        files = sorted(USAGE_DIR.glob("*.jsonl"))
    except OSError:
        files = []
    for path in files:
        day = path.stem
        if day < cutoff:
            continue
        for entry in _load_day_entries(path):
            # T288：2026-09-30~10-08 的 harness 记账曾把槽位名 "primary" 当模型名
            # 落盘（上游退化 usage，prompt_tokens=1、completion 为 null；同秒还有
            # 重复行）。真实模型不会叫这个名字，产生点已随发送端改传真实模型名
            # 死掉（harness-run.js _harnessModelForRequest 只传注册表模型名）——
            # 聚合与明细一并跳过，不再污染模型分布/趋势线；原始 JSONL 保持不动。
            if str(entry.get("model") or "") == "primary":
                continue
            # T197：会话回读桶与主聚合同一遍循环、同一 primary 跳过口径
            if session_bucket is not None and str(entry.get("sessionId") or "") == session_key:
                _agg_add(session_bucket, entry)
            day_bucket = by_day.setdefault(day, _agg_bucket())
            model = str(entry.get("model") or "unknown")
            kind = str(entry.get("kind") or "unknown")
            model_bucket = by_model.setdefault(model, _agg_bucket())
            kind_bucket = by_kind.setdefault(kind, _agg_bucket())
            series_bucket = by_series.setdefault(day, {}).setdefault(model, _agg_bucket())
            for bucket in (day_bucket, model_bucket, kind_bucket, series_bucket, total):
                _agg_add(bucket, entry)
            # T327：按运行（wf.run）聚合——每轮工作流一条读数：节点数（wf.node
            # 去重）、波数（wf.wave 去重）、调用数（含失败）、token 与缓存命中
            # （cachedTokens≈预计省下的 prompt）。wf 缺 run（normalize_wf 的极端
            # 形状）与非工作流调用不进这里；run 键沿用落盘时的白名单消毒口径
            wf = entry.get("wf")
            if isinstance(wf, dict):
                run_id = wf.get("run")
                if isinstance(run_id, str) and _WF_KEY_RE.match(run_id):
                    run_row = by_wf_run.get(run_id)
                    if run_row is None:
                        run_row = {"agg": _agg_bucket(), "nodes": set(),
                                   "waves": set(), "firstTs": None, "lastTs": None}
                        by_wf_run[run_id] = run_row
                    _agg_add(run_row["agg"], entry)
                    node_id = wf.get("node")
                    if isinstance(node_id, str) and node_id:
                        run_row["nodes"].add(node_id)
                    wave = wf.get("wave")
                    if isinstance(wave, int) and not isinstance(wave, bool):
                        run_row["waves"].add(wave)
                    ts = str(entry.get("ts") or "")
                    if ts:
                        # ts 定长 isoformat，字典序即时序；同一条目的首末端各记一次
                        if run_row["firstTs"] is None or ts < run_row["firstTs"]:
                            run_row["firstTs"] = ts
                        if run_row["lastTs"] is None or ts > run_row["lastTs"]:
                            run_row["lastTs"] = ts
            if record_limit:
                collected.append(entry)
    record_items = []
    if record_limit:
        # JSONL 按日名升序读、行内按写入序，collected 即时间正序（ts 本就随
        # 追加单调）；取末尾 N 条再倒序＝最近 N 条、新的在前，同秒多条保持
        # 发生顺序——不另做 sorted，避免破坏落盘序的稳定性
        for entry in collected[-record_limit:][::-1]:
            prompt = entry.get("prompt_tokens")
            completion = entry.get("completion_tokens")
            record_items.append({
                "ts": entry.get("ts"),
                "kind": str(entry.get("kind") or ""),
                "provider": str(entry.get("provider") or ""),
                "model": str(entry.get("model") or ""),
                "status": entry.get("status") or "ok",
                "durationMs": entry.get("durationMs"),
                "promptTokens": prompt,
                "completionTokens": completion,
                "totalTokens": (prompt or 0) + (completion or 0),
                # T325：缓存命中的逐次口径（探针/工作流竞速验证靠它）——上游
                # 报了缓存字段的请求才有数值，None=该上游不报（面板显 —）
                "cacheHitTokens": entry.get("cache_hit_tokens"),
                # 工作流运行级标签（2026-10-14）：{run, node, wave, hash} 或 null。
                # 前端「最近调用」明细据此显波次、title 悬停看 run/node/hash，
                # 回答「这轮工作流哪个节点、第几波、什么输入」；非工作流调用为 null
                "wf": entry.get("wf"),
                "error": entry.get("error"),
            })
    # T327：wfRuns 按最近活跃时间倒序（新→旧），同刻按 run 字典序决胜；
    # 封顶 _WF_RUN_LIMIT 轮。聚合桶与既有桶同构（_agg_finalize），另带
    # run/nodes/waves/firstTs/lastTs
    ordered_runs = sorted(
        by_wf_run.items(),
        key=lambda kv: (kv[1]["lastTs"] or kv[1]["firstTs"] or "", kv[0]),
        reverse=True)[:_WF_RUN_LIMIT]
    wf_runs = {}
    for run_id, row in ordered_runs:
        item = _agg_finalize(row["agg"])
        item["run"] = run_id
        item["nodes"] = len(row["nodes"])
        item["waves"] = len(row["waves"])
        item["firstTs"] = row["firstTs"]
        item["lastTs"] = row["lastTs"]
        wf_runs[run_id] = item
    return {
        "days": {day: _agg_finalize(b) for day, b in sorted(by_day.items())},
        "models": {model: _agg_finalize(b) for model, b in sorted(by_model.items())},
        "kinds": {kind: _agg_finalize(b) for kind, b in sorted(by_kind.items())},
        "series": {day: {m: _agg_finalize(b) for m, b in models_of_day.items()}
                   for day, models_of_day in sorted(by_series.items())},
        "wfRuns": wf_runs,
        "currentSession": _agg_finalize(session_bucket) if session_bucket is not None else None,
        "records": record_items,
        "total": _agg_finalize(total),
    }
