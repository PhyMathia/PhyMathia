"""模型对话路由（T163 自 main.py 收编）：/v1 兼容占位、chat 代理、
models list/probe、usage 统计与滚动会话记忆。

出网口一律经 http_client.get_http_client() 模块属性调用（T163 拍板：不再
from-import 绑定）——tests 打在 server.http_client 上的单点补丁因此对 chat、
list、probe、滚动摘要全部生效（此前 main 模块级绑定导致「打 http_client 没用、
必须打 main_mod」的坑就此消除，见 tests/test_context_preview.py 注释）。
_summary_tasks 只在本模块内读写；tests 直取 server.models_routes._summary_tasks。
"""

import asyncio
import json
import logging
import os
import re
import threading
import time
import uuid

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response, StreamingResponse

from . import accounts, concept, context, generation_tasks, http_client, llm_common, profile, skill_refs, skill_registry, usage_stats, viz_style
from .config import (
    AI_PROVIDERS, DEFAULT_LEVEL, DEFAULT_STYLE, STRICT_MODULE_MAX_TOKENS,
    build_pedagogy_suffix, resolve_level, resolve_style, validate_model_target,
)
from .context import (
    _branch_context_instruction,
    _delete_socratic_state,
    _graph_path_instruction,
    _is_socratic_prompt_text,
    _load_session_context,
    _read_socratic_state,
    _resolve_socratic_branch,
    resolve_context_budget,
    _socratic_state_instruction,
    _sync_socratic_state_from_prompt,
    _update_socratic_state_from_content,
    _workflow_context_parts,
    _write_socratic_state,
    estimate_tokens,
    normalize_workflow_context,
)
from .llm_common import resolve_api_key
from .prompts import FIX_FORMULA_PROMPT, MODULE_SYSTEM_PROMPT, ROLLING_SUMMARY_PROMPT, branch_system_prompt
from .request_ctx import (
    _account_id,
    _account_paths,
    _parse_json_object,
    enforce_retired_linear_chat_gate,
    has_canvas_anchor,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# 模型配置整包保存的进程内互斥锁（2026-11-20）：读 auth.json → 合并 → 写 auth.json
# → 写 models.json 整段串行。RLock 可重入，将来锁内再调本模块其他写入不会自锁死。
_MODELS_CONFIG_LOCK = threading.RLock()


@router.post("/v1/chat/completions")
async def openai_chat_completions(request: Request):
    """兼容占位：本地 Mock 已移除，请在「模型设置」中配置模型后经 /api/models/chat 使用。"""
    raise HTTPException(status_code=400, detail="本地 Mock 已移除，请在模型设置中配置 AI 模型")


def _opencode_session_headers(base_url: str, session_id: str) -> dict:
    """OpenCode 网关（opencode.ai）的会话标识头，唯一实现在
    llm_common.opencode_gateway_headers（harness 侧同源）；这里保留本名作
    转发，x-opencode-session 取当前聊天会话 id——同会话保持稳定，网关按它
    路由并优化 prompt 缓存。非 opencode.ai 域名不附加任何头。"""
    return llm_common.opencode_gateway_headers(base_url, session_id)


_BUCKET_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _normalize_session_bucket(value) -> str:
    """辅助调用的会话桶名白名单消毒：不合法一律退回空（落匿名桶）。"""
    text = str(value or "").strip()
    return text if _BUCKET_RE.match(text) else ""


def _chat_request_headers(provider: str, api_key: str, base_url: str, session_id: str) -> dict:
    headers = {"Content-Type": "application/json"}
    if api_key and provider != "opencode":
        headers["Authorization"] = f"Bearer {api_key}"
    headers.update(_opencode_session_headers(base_url, session_id))
    return headers


def _thinking_request_params(provider: str, level: str, model: str = "") -> dict:
    """「思考程度」→ 上游请求参数（薄包装）。

    唯一实现已下沉 llm_common.thinking_request_params（2026-09-30，Φ助手
    按相位接同一张表）；此处保留同名函数，调用方与直测它的用例零改动。
    model 参数（2026-10-25）供智谱 5.x 分支识别模型代次——glm-5.x 强度走
    reasoning_effort、思考关不掉，旧代仍布尔开关。
    """
    return llm_common.thinking_request_params(provider, level, model)


def _log_cache_hit_rate(usage) -> None:
    """前缀缓存命中率观测（2026-09-25）：供应商 usage 带命中字段时打一行，
    缺失（端点不报/没开缓存）静默。仅日志旁路，不影响主请求。"""
    parsed = usage_stats.parse_usage(usage)
    if not parsed or parsed["cache_hit_tokens"] is None:
        return
    prompt_tokens = parsed["prompt_tokens"] or 0
    hit = parsed["cache_hit_tokens"]
    pct = round(hit * 100 / prompt_tokens) if prompt_tokens > 0 else 0
    logger.info(f"AI proxy cache: hit {hit}/{prompt_tokens} tok ({pct}%)")


# 取材附图（2026-10-23 素材篮图片通道）：前端把上游图片素材压成 data URL 随
# payload.images 送来，拼消息时转成 image_url 部件附在最后一条 user 消息上。
# 消毒从严：形状/前缀/体积任一不合就丢——图是增益不是契约，坏图静默降级纯文本
_IMAGE_DATA_URL_RE = re.compile(
    r"^data:image/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$")
CHAT_IMAGES_MAX = 6
CHAT_IMAGE_B64_MAX_CHARS = 8_000_000  # ≈6MB 原图


def _sanitize_chat_images(images) -> list:
    if not isinstance(images, list):
        return []
    parts = []
    for item in images:
        if len(parts) >= CHAT_IMAGES_MAX:
            break
        if isinstance(item, str) and len(item) <= CHAT_IMAGE_B64_MAX_CHARS \
                and _IMAGE_DATA_URL_RE.match(item):
            parts.append({"type": "image_url", "image_url": {"url": item}})
    return parts


def _attach_images_to_last_user(messages: list, image_parts: list) -> list:
    """messages 直传格式（旧格式：重试/带字修订等）附图：把图片部件挂到最后一条
    user 消息上，文字部件在前。无 user 消息时原样返回——不凭空造一条消息。

    浅拷贝列表与目标消息，改完返回新对象：调用方（payload）结构不被就地改写，
    「无图恒纯字符串」的回归锚也不受影响（无图时根本走不到这里）。
    """
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if not isinstance(message, dict) or message.get("role") != "user":
            continue
        content = message.get("content")
        text = content if isinstance(content, str) else _message_text_for_log(message)
        patched = dict(message)
        patched["content"] = [{"type": "text", "text": text}] + list(image_parts)
        out = list(messages)
        out[index] = patched
        return out
    return messages


def _append_to_last_user(messages: list, extra: str) -> list:
    """把一段文字追加到最后一条 user 消息的末尾（2026-11-17 第 7 版：skill 参考）。

    与 `_attach_images_to_last_user` 同款：浅拷贝，不改就地结构。content 是字符串就
    直接拼；是多部件数组（附图消息）就往末尾补一个 text 部件。找不到 user 就原样返回。
    """
    if not extra:
        return messages
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if not isinstance(message, dict) or message.get("role") != "user":
            continue
        patched = dict(message)
        content = message.get("content")
        if isinstance(content, str):
            patched["content"] = content + extra
        elif isinstance(content, list):
            patched["content"] = list(content) + [{"type": "text", "text": extra}]
        else:
            patched["content"] = _message_text_for_log(message) + extra
        out = list(messages)
        out[index] = patched
        return out
    return messages


async def _pick_skill_refs(skill_id: str, question: str, url: str, headers: dict,
                           model_name: str, account) -> str:
    """让模型从该 skill 的参考目录里挑最多两份，读出来拼成 `<skill_refs>` 块。

    失败一律返回空串（降级＝退回第 6 版：只有适配层正文）。不注入思考参数——
    `max_tokens=80` 若是被思考占满就永远拿不到答案。
    """
    rows = skill_refs.catalog(skill_id, account)
    if not rows:
        return ""
    body = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": skill_refs.PICK_SYSTEM},
            {"role": "user", "content": skill_refs.pick_prompt(question, rows)},
        ],
        "stream": False,
        "max_tokens": 80,
        "temperature": 0,
    }
    client = http_client.get_http_client()
    try:
        resp = await client.post(url, json=body, headers=headers,
                                 timeout=httpx.Timeout(25.0, connect=10.0))
    except httpx.HTTPError as exc:
        logger.warning(f"AI proxy (skill refs): 挑选请求失败 err={exc}")
        return ""
    if resp.status_code != 200:
        logger.warning(f"AI proxy (skill refs): 挑选返回 {resp.status_code}，按不带参考处理")
        return ""
    try:
        data = resp.json()
        text = data["choices"][0]["message"]["content"]
    except Exception as exc:
        logger.warning(f"AI proxy (skill refs): 回包结构异常 err={exc}")
        return ""
    names = skill_refs.parse_picks(text, rows)
    if not names:
        logger.info(f"AI proxy (skill refs): 模型没挑（raw={str(text)[:60]!r}）")
        return ""
    block = skill_refs.compose(skill_id, names, account)
    if block:
        logger.info(f"AI proxy (skill refs): skill={skill_id} 挑中 {','.join(names)} chars={len(block)}")
    return block


def _message_text_for_log(message: dict) -> str:
    # 附图后 content 是多部件数组——日志与 token 估算只取文字部件，别把 base64 打进日志
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(p.get("text") or "") for p in content if isinstance(p, dict))
    return ""


def _normalize_chat_routing_fields(payload: dict) -> dict:
    """从 /api/models/chat 载荷中抽取并规范化路由/工作流字段（纯函数）。

    graph_path 必须为 dict 列表，非法形状抛 HTTPException(400)。
    """
    # 辅助调用会话桶（2026-09-21 分桶拍板）：旧格式直传的调用（测验/大陆/摘要
    # 优化/可视化）没有聊天会话 id，此前全部落进同一个「匿名桶」，网关侧互相
    # 挤占缓存路由。前端按功能传稳定桶名，消毒后与 session_id 二选一用作
    # x-opencode-session；新格式聊天永远以 session_id 优先。
    session_bucket = _normalize_session_bucket(
        payload.get("session_bucket") or payload.get("sessionBucket") or ""
    )
    graph_path = payload.get("graph_path") or payload.get("graphPath") or []
    if not isinstance(graph_path, list):
        # _graph_path_instruction 会逐项 item.get，字符串/数字进来就是 500
        raise HTTPException(status_code=400, detail="graph_path must be a list")
    # T231：list 合法但项不是 dict 时，_graph_path_instruction 的第一句 item.get
    # 同样是 500（["x"] / [1] / [null]）——守卫逐项收紧，非 dict 一律 400
    for item in graph_path:
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail="each item of graph_path must be an object")
    workflow_context = normalize_workflow_context(
        payload.get("workflow_context") or payload.get("workflowContext") or {}
    )
    wf_stats = usage_stats.normalize_wf(payload.get("wf_stats") or payload.get("wfStats"))
    return {
        "session_bucket": session_bucket,
        "branch_id": payload.get("branch_id") or payload.get("branchId") or "",
        "branch_type": payload.get("branch_type") or payload.get("branchType") or "",
        "source_module": payload.get("source_module") or payload.get("sourceModule") or "",
        "parent_id": payload.get("parent_id") or payload.get("parentId") or "",
        "graph_path": graph_path,
        "workflow_context": workflow_context,
        "wf_stats": wf_stats,
    }


def _build_upstream_chat_body(
    provider: str,
    model_name: str,
    messages: list,
    stream: bool,
    payload: dict,
    workflow_context: dict,
    source_module: str,
    branch_type: str,
) -> tuple[dict, dict]:
    """构建上游 /chat/completions 请求体与思考参数（纯函数，保留 _thinking_request_params 同模块调用以兼容测试 patch）。"""
    target = workflow_context.get("target") or {} if isinstance(workflow_context, dict) else {}
    module_key = target.get("module") or source_module
    is_strict_module = module_key in ("socratic", "learn") and (
        target.get("kind") == "module" or branch_type == "blank"
    )
    max_tokens = payload.get("max_tokens")
    if is_strict_module and not max_tokens:
        max_tokens = STRICT_MODULE_MAX_TOKENS
    body = {
        "model": model_name,
        "messages": messages,
        "stream": stream,
    }
    if stream:
        # 流式也要计量：include_usage 让上游在 [DONE] 前补一帧带 usage 的 chunk；
        # 不认识的兼容端点会整请求 400，由下方降级链剥掉重发
        body["stream_options"] = {"include_usage": True}
    if max_tokens:
        try:
            body["max_tokens"] = int(max_tokens)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="max_tokens must be an integer")
    # 思考程度（模型配置弹窗按条目设置）：仅显式选择时注入对应供应商的思考参数。
    # T510（2026-11-21 二改）：strict module（socratic/learn）轻任务不吃思考预算——
    # 压「floor」地板档而非剥参。payload 无思考档（''）时本就不注入，口径不变
    thinking_level = str(payload.get("thinking") or "")
    thinking_params = _thinking_request_params(provider, thinking_level, model_name)
    if thinking_params and is_strict_module:
        thinking_params = _thinking_request_params(provider, "floor", model_name)
    if thinking_params:
        body.update(thinking_params)
    return body, thinking_params


@router.post("/api/models/chat")
async def api_models_chat(request: Request):
    """代理请求到 AI API，流式返回 OpenAI 格式 SSE。
    支持两种调用格式：
    1. 新格式：{prompt, level, session_id, provider, api_key, model, base_url}
       → 后端构建消息（系统提示词 + 难度后缀 + 会话上下文）
       仅受理画布锚定请求（branch_id / graph_path / workflow_context 至少其一）：
       无锚普通提问是已退役线性主聊天的直调通道，2026-09-25 起硬门禁 410。
    2. 旧格式：{messages, provider, api_key, model, base_url}
       → 直接使用传入的 messages（测验 / 知识 / 大陆 / 可视化等辅助功能仍走它）
    """
    payload = await _parse_json_object(request)

    # 线性主聊天退役硬门禁（2026-09-25，见 docs/dev/linear-chat-retired.md）：
    # prompt 新格式必须带画布锚——分支/苏格拉底（branch_id / graph_path）或
    # 工作流（workflow_context）；quick 寒暄同属线性语义，即便带锚也拒绝
    # （前端寒暄通道已随线性退役，此处只防外部直调）。messages 直传不受影响
    # （整个门禁包在 prompt 判断内）。2026-10-25 T35 起判据与文案收编进
    # request_ctx、与 /api/context/preview 同源——加第三种锚只改 _CANVAS_ANCHOR_KEYS。
    if payload.get("prompt"):
        enforce_retired_linear_chat_gate(
            quick=bool(payload.get("quick")),
            unanchored_prompt=not has_canvas_anchor(payload),
        )


    provider = payload.get("provider", "")
    api_key = payload.get("api_key", "")
    api_key, env_key_used = resolve_api_key(provider, api_key)
    model_name = payload.get("model", "")
    if not model_name and provider == "deepseek":
        model_name = "deepseek-chat"
    base_url = payload.get("base_url", "")
    stream = payload.get("stream", True)
    context_budget = resolve_context_budget(model_name)
    account = _account_id(request, payload)

    if not api_key and provider not in ("opencode", "opencode-go", "llama", "local"):
        raise HTTPException(
            status_code=400,
            detail=f"未配置 {provider} API Key：请在项目根目录 .env 中设置 DEEPSEEK_API_KEY，或在模型配置中填写密钥",
        )

    # 构建消息列表
    prompt = payload.get("prompt", "")
    session_id = payload.get("session_id", "")
    _routing = _normalize_chat_routing_fields(payload)
    session_bucket = _routing["session_bucket"]
    branch_id = _routing["branch_id"]
    branch_type = _routing["branch_type"]
    source_module = _routing["source_module"]
    parent_id = _routing["parent_id"]
    graph_path = _routing["graph_path"]
    workflow_context = _routing["workflow_context"]
    wf_stats = _routing["wf_stats"]
    socratic_mode = "answer"  # 显式初始化：此前靠三个前缀分支隐式保证，漏一个分支就 NameError
    socratic_ref = branch_id or session_id
    # 画像注入快照（角标用）：在函数作用域先声明——messages 旧格式不进入
    # prompt 分支，若只在分支内赋值，两个响应出口引用它会报 free variable 未绑定
    profile_usage = None
    # skill 注入标记同理：两个分支（prompt 构建 / messages 直传）之后都要读它，
    # 只在新格式分支里赋值会让旧格式路径 UnboundLocalError（2026-11-17 实测 27 红）
    _skill_src = ""
    _skill_refs_for = ""
    if prompt:
        # 新格式：后端构建消息
        is_socratic_prompt = _is_socratic_prompt_text(prompt)
        if is_socratic_prompt:
            if prompt.lstrip().startswith("[苏格拉底提示]"):
                socratic_mode = "hint"
            elif prompt.lstrip().startswith("[苏格拉底讲解]"):
                socratic_mode = "explain"
            else:
                socratic_mode = "answer"
        if not branch_id and is_socratic_prompt:
            # 手动输入 [苏格拉底回答] 且未带分支时，自动定位最近仍在进行的苏格拉底分支
            resolved_branch = _resolve_socratic_branch(session_id, account)
            if resolved_branch:
                branch_id = resolved_branch
                socratic_ref = resolved_branch
                if not branch_type:
                    branch_type = "socratic"
                if not source_module:
                    source_module = "extend"
        socratic_state = _read_socratic_state(socratic_ref, account) if socratic_ref else None
        if socratic_state and not is_socratic_prompt:
            # 非苏格拉底的新提问开始时，结束当前苏格拉底支线
            _delete_socratic_state(socratic_ref, account)
            socratic_state = None
        include_socratic = bool(socratic_state) or is_socratic_prompt
        if socratic_state and is_socratic_prompt:
            # 延续中的闭环：用本次消息里的问题/等级刷新状态（保留连对次数与已答轮数）
            _sync_socratic_state_from_prompt(socratic_state, prompt)
            _write_socratic_state(socratic_ref, socratic_state, account)

        # quick 寒暄提示词分支已随退役门禁删除（QUICK_SYSTEM_PROMPT 同步移除）：
        # 能走到这里的 prompt 请求必带锚，只剩工作流与分支两条路径
        # 可视化模板开关（2026-12-13）：只改可视化提示词，其它模块零变化。
        want_viz_spec = bool(payload.get("viz_spec"))
        if workflow_context:
            # 直接回答用「独立成文」底座，其余工作流节点用「增量正文」底座
            # （2026-11-03 拆分，判据与预览共用 context.workflow_system_prompt）。
            system_content = context.workflow_system_prompt(workflow_context, viz_spec=want_viz_spec)
        else:
            # 2026-10-11 退役 src/system prompt.md：支线通道改用代码内常量。
            system_content = branch_system_prompt(viz_spec=want_viz_spec)
        # 前缀缓存拍板（2026-09-21）：system 只保留场景底座。逐轮易变的注入
        # （支线状态/分支/路径/工作流/会话记忆/概念地基/画像）原来追加在 system
        # 尾部——位于历史之前，任何一处变化都会把「system+全部历史」的 provider
        # 前缀缓存整个打灭。现在统一收进「上下文块」，拼在历史之后的最后一条
        # user 消息头部：易变字节集中到请求末尾，system+历史成为稳定前缀。
        context_parts = []
        # T4 前缀缓存拍板（2026-10-01）：工作流上下文拆 shared/target 两段，shared
        # 段（question/analysis/upstream，兄弟模块逐字节相同）提到苏格拉底/分支/路径
        # 指令之前——兄弟模块公共前缀从仅 system（~698 字）延长到 system＋共享段；
        # 路径指令（含逐模块不同的自节点行与「当前聚焦气泡」行）与 target 段落到
        # 公共前缀之后的缓存断点。后文滚动记忆 context_parts.insert(0, memory_block)
        # 仍插在 shared 之前——记忆对兄弟模块也恒同字节，顺序无碍。
        _wf_shared, _wf_target = ("", "")
        if workflow_context:
            _wf_shared, _wf_target = _workflow_context_parts(workflow_context)
            if _wf_shared:
                context_parts.append(_wf_shared)
        state_instruction = _socratic_state_instruction(socratic_ref, socratic_mode, account=account) if socratic_ref and is_socratic_prompt else ""
        if state_instruction:
            context_parts.append(state_instruction)

        if branch_id:
            context_parts.append(_branch_context_instruction(branch_type, source_module, payload.get("branch_label") or payload.get("branchLabel") or "", parent_id))
        if graph_path:
            context_parts.append(_graph_path_instruction(graph_path, source_module))
            # 前缀缓存拍板（2026-09-25 三代窗）：父与祖父的 ~800 字详摘要进尾
            # 部块，与当前节点全文一起构成「当前全文 + 上两代详情」——下钻时尾
            # 部本就在缓存断点之后，细节零缓存代价；兄弟分叉时该段逐字节相同。
            _upstream_block = context.tree_upstream_detail_block(
                session_id, graph_path, source_module=source_module, branch_id=branch_id, account=account)
            if _upstream_block:
                context_parts.append(_upstream_block)
            # 前缀缓存拍板（2026-09-24）：路径历史区 assistant 一律摘要（只增不
            # 改），当前聚焦节点全文改由尾部上下文块提供——工作流模块再生成的
            # 唯一全文输入也随之落在这里。
            _active_block = context.tree_active_content_block(
                session_id, graph_path, source_module=source_module, branch_id=branch_id, account=account)
            if _active_block:
                context_parts.append(_active_block)
        # 2026-09-25 线性主聊天退役：linear_active_content_block 尾部块随现役 UI
        # 的线性通道一起删除（恢复见 docs/dev/linear-chat-retired.md）。
        # T4（2026-10-01）：target 段（当前生成目标/严格格式指令，逐模块各异）仍在
        # 路径与树尾部块之后——留在兄弟公共前缀之外，不回头挤缓存命中。
        if _wf_target:
            context_parts.append(_wf_target)
        # 概念地基（M4 / P1-A）：knowledge 条目首次作为检索基底参与 prompt——
        # 消息层管「我们聊到哪」，这一段管「这个话题的地基是什么」。
        # 与画像注入同一范围（graph_path-only 锚定请求；画布模块生成 workflow_context
        # 与支线 branch_id 不注入）：
        # 支线与模块重生成是局部动作，多这一层只会挤 token。查空返回空串 = 零回归。
        # 记忆第二步「用起来」：画像薄弱词传给检索作排序加权（只重排、不放水）。
        _device_id = payload.get("device_id") or payload.get("deviceId") or ""
        if not workflow_context and not branch_id:
            concept_text = concept.concept_context_text(
                prompt, session_id=session_id,
                weak_terms=(profile.profile_weak_terms(_device_id) if _device_id else None),
                account=account,
            )
            if concept_text:
                context_parts.append(concept_text)
        # 用户画像（记忆）注入：仅 graph_path-only 锚定请求（画布模块生成 / 支线
        # 不注入——与上方概念地基同一范围，09-20 补齐 branch_id：此前支线也会
        # 注入画像并刷新 lastUsedAt，与注释宣称的口径不一致）。
        # 契约化段落 + 注入回写：命中的事实记 lastUsedAt，长期未命中的自动休眠。
        # 同时把「本次实际注入了什么」随响应回传（角标不再按前端缓存重算）。
        if not workflow_context and not branch_id:
            if _device_id:
                _profile_ctx = profile.profile_context(_device_id, account=account)
                profile_usage = {"sections": _profile_ctx["sections"],
                                 "factCount": len(_profile_ctx["factIds"])}
                if _profile_ctx["text"]:
                    context_parts.append(_profile_ctx["text"])
                    profile.mark_profile_used(_device_id, _profile_ctx["factIds"])
        messages = [{"role": "system", "content": system_content}]

        if session_id:
            # 命名为 history：局部变量不能遮蔽模块名 context（server.context），
            # 否则后续在函数内补用 context._xxx 会拿到 list 而 AttributeError
            history = _load_session_context(
                session_id,
                include_socratic=include_socratic,
                branch_id=branch_id,
                branch_type=branch_type,
                source_module=source_module,
                parent_id=parent_id,
                graph_path=graph_path,
                max_rounds=3,
                current_prompt=prompt,
                workflow_context=workflow_context,
                budget_tokens=context_budget,
                account=account,
            )
            messages.extend(history)
            # 会话记忆并入上下文块首位（不再插在历史第 0 位，见
            # context.rolling_memory_block 的拍板说明）
            memory_block = context.rolling_memory_block(session_id, account)
            if memory_block:
                context_parts.insert(0, memory_block)

        current_text = prompt
        if context_parts:
            current_text = "<上下文>\n" + "\n\n".join(context_parts) + "\n</上下文>\n\n" + prompt

        level = payload.get("level", DEFAULT_LEVEL)
        if not isinstance(level, str):
            # 契约外形状（list/dict 不可哈希）不进 LEVEL_PROMPTS.get——T231
            # graph_path 同款守卫口径，异常客户端不该打成裸 500
            level = DEFAULT_LEVEL
        # 讲解方式两轴（T613）：门槛管工具上限，风格管展开与口吻。自定义偏好
        # 再包一层壳（截断＋哨兵清洗），空串整段省略——三段都不进 system，
        # 与旧难度后缀同位置，前缀缓存零额外代价。
        style = resolve_style(payload.get("style", DEFAULT_STYLE))
        custom_style = payload.get("custom_style", "")
        if not isinstance(custom_style, str):
            custom_style = ""
        pedagogy_suffix = build_pedagogy_suffix(level, style, custom_style)
        user_text = current_text + pedagogy_suffix
        # skill 三段式的「投递」端（2026-11-16）。顺序固定：分析步给候选 → 模块生成按
        # 计划注入 → 两者都没有才回落 embedding 判定。
        # ① 分析步（mode=analysis）：追加候选卡，让模型在正文前吐 <skill_plan>；
        # ② 模块生成：客户端带着自己那一条（workflow_context.skill），按 id 查正文；
        # ③ 都没有（画布上直接生成交互可视化——那条路径没有分析步）→ viz_style 兜底。
        # 一律拼在 user 尾部而非 system：与难度档位同处，system 常驻会拖累前缀缓存。
        # 开关 PHYMATHIA_SKILL_ROUTER=0 关新链路，PHYMATHIA_VIZ_STYLE=0 关兜底判定。
        _base_len = len(user_text)
        _wc = workflow_context if isinstance(workflow_context, dict) else {}
        if skill_registry.enabled(account):
            try:
                _tgt = _wc.get("target") if isinstance(_wc.get("target"), dict) else {}
                # 只有「问题分析」这一步给候选卡：配方双阶段的概要不做路由（它的下游
                # 是那一颗配方节点，没有六个模块可选），省一次候选段与解析。
                if str(_wc.get("mode") or "") == "analysis" and str(_tgt.get("kind") or "") == "answer":
                    _menu = skill_registry.menu_block(_wc.get("downstream"), account)
                    if _menu:
                        user_text = user_text + _menu
                        _skill_src = "menu"
                else:
                    _block, _sid = skill_registry.requested_block(_wc, account)
                    if _block:
                        user_text = user_text + _block
                        _skill_src = f"plan:{_sid}"
                        _skill_refs_for = _sid
            except Exception as exc:  # 注册表读错一律按未命中处理，不阻塞生成
                logger.warning(f"AI proxy (skill): 路由载荷拼接失败，按未命中处理 err={exc}")
        if _skill_src:
            logger.info(f"AI proxy (skill): 注入 src={_skill_src} chars+={len(user_text) - _base_len}")
        elif viz_style.in_scope(source_module=source_module, workflow_context=workflow_context, branch_id=branch_id):
            # 兜底：判定文本取「用户原问题」而不是 prompt——工作流请求的 prompt 是整段
            # 生成指令（「请生成交互可视化模块…」＋上游材料），里面没有装置零件词，
            # 拿它判必不命中。
            _judge_text = str(_wc.get("question") or "")
            if not _judge_text:
                _judge_text = prompt
            _viz_block = await viz_style.augment(_judge_text)
            if _viz_block:
                user_text = user_text + _viz_block
                logger.info(f"AI proxy (viz style): 兜底命中 src={source_module or '-'} judge={_judge_text[:24]!r} chars={len(_viz_block)}")
            else:
                logger.info(f"AI proxy (viz style): 兜底未命中 src={source_module or '-'} judge={_judge_text[:24]!r}")
        image_parts = _sanitize_chat_images(payload.get("images"))
        if image_parts:
            # 附图消息：文字部件在前、图片部件随后（多模态模型直接看素材原图）
            messages.append({"role": "user",
                             "content": [{"type": "text", "text": user_text}] + image_parts})
        else:
            messages.append({"role": "user", "content": user_text})

        ctx_text = "".join(_message_text_for_log(m) for m in messages)
        logger.info(f"AI proxy (built msgs): {provider}/{model_name}, level={resolve_level(level)}, style={style}, msgs={len(messages)}, ctx_chars={len(ctx_text)}, est_tokens={estimate_tokens(ctx_text)}, budget={context_budget}, images={len(image_parts)}")
    else:
        # 旧格式：直接使用传入的 messages（兼容向后）
        messages = payload.get("messages", [])
        if not isinstance(messages, list) or any(not isinstance(m, dict) for m in messages):
            # 逐项 m.get 前先挡掉契约外形状（字符串/数字元素），别变成 500
            raise HTTPException(status_code=400, detail="'messages' must be a list of message objects")
        # 取材附图（T381）：messages 直传格式也收图——重试/带字修订走的是这一支，
        # 上游素材篮的图片同样要能回到模型。无图时 messages 一字不动（回归锚）。
        raw_image_parts = _sanitize_chat_images(payload.get("images"))
        if raw_image_parts:
            messages = _attach_images_to_last_user(messages, raw_image_parts)
        raw_text = "".join(_message_text_for_log(m) for m in messages)
        logger.info(f"AI proxy (raw msgs): {provider}/{model_name}, msg_count={len(messages)}, ctx_chars={len(raw_text)}, est_tokens={estimate_tokens(raw_text)}, images={len(raw_image_parts)}")

    if not base_url:
        provider_info = AI_PROVIDERS.get(provider)
        if provider_info:
            base_url = provider_info["base_url"]
        else:
            raise HTTPException(status_code=400, detail=f"Unknown provider '{provider}' and no base_url provided")

    # 防 SSRF 外发 .env 密钥：env 兜底 key 只允许发往官方域名；远程端点强制 https
    try:
        base_url = validate_model_target(provider, base_url, env_key_used)
    except ValueError as e:
        raise HTTPException(status_code=403, detail=str(e))

    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = _chat_request_headers(provider, api_key, base_url, session_id or session_bucket)

    # skill 参考按需取（2026-11-17 第 7 版）。放在这里而不是拼 user_text 时：挑参考要发一次
    # 上游请求，url/headers 到这行才齐备；而 messages 已经拼好，所以读出来的参考追加到最后
    # 一条 user 上——与 skill 正文同处，模型看到的是「契约在前、原始细节在后」。
    if _skill_refs_for:
        _refs_text = ""
        try:
            _refs_text = await _pick_skill_refs(
                _skill_refs_for,
                str(workflow_context.get("question") or "") or str(prompt or ""),
                url=url,
                headers=headers,
                model_name=model_name,
                account=account,
            )
        except Exception as exc:  # 任何异常都不阻塞生成：退回只有适配层正文
            logger.warning(f"AI proxy (skill refs): 按需读参考失败，按不带参考处理 err={exc}")
        if _refs_text:
            messages = _append_to_last_user(messages, _refs_text)
            _skill_src += "+refs"
            logger.info(f"AI proxy (skill refs): 注入 chars={len(_refs_text)} src={_skill_src}")

    body, thinking_params = _build_upstream_chat_body(
        provider=provider,
        model_name=model_name,
        messages=messages,
        stream=stream,
        payload=payload,
        workflow_context=workflow_context,
        source_module=source_module,
        branch_type=branch_type,
    )

    if session_id and prompt:
        _maybe_schedule_rolling_summary(session_id, provider, api_key, model_name, base_url, account=account)

    logger.info(f"AI proxy: {provider}/{model_name} -> POST {url}")

    # 上游请求先发出、拿到状态码之后再决定响应形态：
    # 旧实现把上游非 200 塞进 SSE 错误帧、HTTP 状态仍是 200，调用方无法用
    # resp.ok 分辨失败；stream=false 分支也裸吐上游 JSON 却带 event-stream 媒体类型
    client = http_client.get_http_client()

    # 计时起点（成功/失败记账共用）：覆盖首连与 400 降级重发全程
    call_t0 = time.monotonic()

    async def _send_upstream():
        req = client.build_request("POST", url, json=body, headers=headers,
                                   timeout=httpx.Timeout(180.0, connect=15.0))
        return await client.send(req, stream=True)

    try:
        resp = await _send_upstream()
    except httpx.HTTPError as e:
        logger.error(f"AI proxy connect error: {e}")
        usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                   session_id or session_bucket, f"连接失败: {e}",
                                   usage_stats.elapsed_ms(call_t0), wf=wf_stats)
        raise HTTPException(status_code=502, detail=f"上游连接失败: {e}")
    if resp.status_code == 400 and "stream_options" in body:
        # 降级第一级：该供应商不认识 stream_options（整请求 400）时剥掉重发。
        # 与思考参数的降级分开两级剥——为保计量帧不该丢思考档，反之亦然
        await resp.aclose()
        body.pop("stream_options", None)
        logger.warning("AI proxy: upstream rejected stream_options, retried without it")
        try:
            resp = await _send_upstream()
        except httpx.HTTPError as e:
            logger.error(f"AI proxy connect error: {e}")
            usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                       session_id or session_bucket, f"连接失败: {e}",
                                       usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            raise HTTPException(status_code=502, detail=f"上游连接失败: {e}")
    if resp.status_code == 400 and body.get("reasoning_effort") == "max":
        # 降级前置级：「最高」档发 reasoning_effort max，DeepSeek/智谱 5.x 等真支持；
        # 不认识的端点（OpenAI 系官方只有 low/medium/high）先降 high 重发——最高档
        # 在不支持的模型上退化为「高」，而不是被下一级整包剥掉退化成模型默认（更低）
        await resp.aclose()
        body["reasoning_effort"] = "high"
        logger.warning("AI proxy: upstream rejected reasoning_effort=max, retried as high")
        try:
            resp = await _send_upstream()
        except httpx.HTTPError as e:
            logger.error(f"AI proxy connect error: {e}")
            usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                       session_id or session_bucket, f"连接失败: {e}",
                                       usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            raise HTTPException(status_code=502, detail=f"上游连接失败: {e}")
    if resp.status_code == 400 and thinking_params:
        # 降级安全网：该供应商不认识思考参数（整请求 400）时剥掉重发一次——
        # 配错了供应商只会「设置不生效」，绝不能把聊天本身弄坏
        await resp.aclose()
        for key in thinking_params:
            body.pop(key, None)
        logger.warning(f"AI proxy: upstream rejected thinking params {sorted(thinking_params)}, retried without them")
        try:
            resp = await _send_upstream()
        except httpx.HTTPError as e:
            logger.error(f"AI proxy connect error: {e}")
            usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                       session_id or session_bucket, f"连接失败: {e}",
                                       usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            raise HTTPException(status_code=502, detail=f"上游连接失败: {e}")
    logger.info(f"AI proxy response: {resp.status_code} from {url}")

    if resp.status_code != 200:
        try:
            error_body = await resp.aread()
        finally:
            await resp.aclose()
        error_text = error_body.decode(errors='replace')[:500]
        logger.error(f"AI proxy upstream error: status={resp.status_code} body={error_text} url={url}")
        usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                   session_id or session_bucket,
                                   f"HTTP {resp.status_code}: {error_text}",
                                   usage_stats.elapsed_ms(call_t0), wf=wf_stats)
        # T43：401/403 或正文命中凭证错误时，文案带上「换钥」引导而非只报状态码
        raise HTTPException(status_code=502, detail=llm_common.upstream_error_detail(resp.status_code, error_text))

    if not stream:
        try:
            raw = await resp.aread()
        finally:
            await resp.aclose()
        text = raw.decode(errors="replace")
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            # 上游 200 却回非 JSON 正文（网关错误页等）：原样透传，但别让
            # 下面的状态更新/快照回填跟着裸 except 一起静默蒸发
            logger.warning("AI proxy non-stream: upstream 200 with non-JSON body")
            usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                       session_id or session_bucket, "200 但正文非 JSON",
                                       usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            return Response(content=raw, media_type="application/json")
        # usage 记账必须在 content 提取之前（T149）：推理型模型烧光 max_tokens
        # 时 200＋usage 齐全但 content 缺失，原先放在提取之后会被早退分支整个
        # 跳过——usage 落盘与缓存命中率双双漏计。只要 JSON 解析得开且 usage 在，
        # 就与有 content 路径同口径记账；正文透传不受影响。
        if data.get("usage"):
            logger.info(f"AI proxy usage: {data['usage']}")
            usage_stats.record_usage(provider, model_name,
                                     "chat" if prompt else "legacy",
                                     session_id or session_bucket, data["usage"],
                                     duration_ms=usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            _log_cache_hit_rate(data["usage"])
        try:
            content = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            logger.warning("AI proxy non-stream: upstream JSON missing choices[0].message.content")
            return Response(content=raw, media_type="application/json")
        _update_socratic_state_from_content(content, socratic_ref, account)
        if profile_usage is not None:
            # 非流式出口同样回传注入快照；序列化失败退回原字节
            try:
                data["profile_usage"] = profile_usage
                return Response(content=json.dumps(data, ensure_ascii=False),
                                media_type="application/json")
            except (TypeError, ValueError):
                pass
        return Response(content=raw, media_type="application/json")

    # ===== 484 生成断点续跑（2026-11-19）：带 gen_task_id 的流式请求转「服务端持任务」 =====
    # 上游由后台 reader 读进任务帧缓冲，HTTP 请求只是第一个订阅者——页面刷新/断连只摘
    # 订阅，任务继续跑完；重接凭 GET /api/generations/{id}/stream（重放＋实时）。
    # id 非法 / 同 id 活任务撞车 → gen_task 为 None，走下方旧透传路径（484 前行为逐字节一致）。
    gen_task = (generation_tasks.register_generation_task(
        generation_tasks.normalize_gen_task_id(payload.get("gen_task_id") or ""), account)
        if stream else None)

    if gen_task is not None:
        async def _generation_reader():
            # proxy_stream 同一套读帧/记账，只是落点从 HTTP 响应换成任务缓冲——
            # 断连后 usage/苏格拉底状态照样收尾（旧透传路径断连即丢，这里顺带补上）。
            try:
                streamed_content = []
                streamed_len = 0
                last_usage = None
                bad_frame_count = 0
                bad_frame_logged = False
                # 注入快照先于正文下发（与旧路径同帧序）：角标在正文渲染前就能拿到
                if profile_usage is not None:
                    await gen_task.append_frame(f"data: {json.dumps({'profile_usage': profile_usage}, ensure_ascii=False)}\n\n")
                async for line in resp.aiter_lines():
                    if line.startswith("data: "):
                        data_str = line[6:].strip()
                        if data_str != "[DONE]":
                            try:
                                data = json.loads(data_str)
                                if data.get("usage"):
                                    last_usage = data["usage"]
                                # choices 为空数组是合法帧（推理型上游在 reasoning/usage
                                # 帧里会这么给）：默认值救不了 key 存在但值为 [] 的情况，
                                # 直接 [0] 会 IndexError 刷 warning（2026-11-19 书生实测）
                                delta = (data.get("choices") or [{}])[0].get("delta", {})
                                delta_text = delta.get("content")
                                if not delta_text:
                                    delta_text = delta.get("reasoning_content") or ""
                                if delta_text and streamed_len < 200_000:
                                    streamed_content.append(delta_text)
                                    streamed_len += len(delta_text)
                            except Exception as e:
                                # 解析失败照常透传原帧，仅补可观测：每条流最多一条
                                # warning（含截断样本），避免坏帧刷屏/泄露完整回复
                                bad_frame_count += 1
                                if not bad_frame_logged:
                                    bad_frame_logged = True
                                    logger.warning(
                                        f"AI proxy: 上游返回了无法解析的 SSE 帧 "
                                        f"provider={provider} model={model_name} "
                                        f"data={data_str[:80]!r} error={type(e).__name__}")
                    if not await gen_task.append_frame(line + "\n\n"):
                        break
                if bad_frame_count > 1:
                    logger.warning(f"AI proxy stream: 本次流共 {bad_frame_count} 个坏帧 "
                                   f"provider={provider} model={model_name}")
                if last_usage:
                    logger.info(f"AI proxy usage: {last_usage}")
                    usage_stats.record_usage(provider, model_name,
                                             "chat" if prompt else "legacy",
                                             session_id or session_bucket, last_usage,
                                             duration_ms=usage_stats.elapsed_ms(call_t0), wf=wf_stats)
                    _log_cache_hit_rate(last_usage)
                _update_socratic_state_from_content("".join(streamed_content), socratic_ref, account)
                await gen_task.finish("done")
            except asyncio.CancelledError:
                # 宽限到点无人订阅 / 前端停止生成 DELETE：掐上游、缓冲保留供迟到重放
                logger.info(f"AI proxy generation task cancelled: id={gen_task.id}")
                await gen_task.finish("interrupted")
            except Exception as e:
                logger.error(f"AI proxy error: {e}")
                usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                           session_id or session_bucket, f"流中断: {e}",
                                           usage_stats.elapsed_ms(call_t0), wf=wf_stats)
                await gen_task.append_frame(f"data: {json.dumps({'error': 500, 'detail': str(e)})}\n\n")
                await gen_task.finish("error")
            finally:
                await resp.aclose()

        gen_task.attach_upstream(asyncio.create_task(_generation_reader()))

        async def _relay_from_task():
            sub = gen_task.subscribe()
            try:
                async for frame in sub:
                    yield frame
            finally:
                # 客户端断开时 Starlette 只 aclose 外层 generator——async for 不传播
                # close，内层订阅的 finally（订阅计数归零 → 宽限自动停的计时起点）
                # 永不跑，subscribers 永远停在 1。必须显式 aclose 内层。
                await sub.aclose()

        return StreamingResponse(_relay_from_task(), media_type="text/event-stream")

    async def proxy_stream():
        try:
            streamed_content = []
            streamed_len = 0
            last_usage = None
            bad_frame_count = 0
            bad_frame_logged = False
            # 注入快照先于正文下发：角标在正文渲染前就能拿到「本次实际注入」，
            # 且协议向后兼容——不认识该字段的客户端只会当作无 delta 的帧跳过
            if profile_usage is not None:
                yield f"data: {json.dumps({'profile_usage': profile_usage}, ensure_ascii=False)}\n\n"
            async for line in resp.aiter_lines():
                if line.startswith("data: "):
                    data_str = line[6:].strip()
                    if data_str != "[DONE]":
                        try:
                            data = json.loads(data_str)
                            if data.get("usage"):
                                last_usage = data["usage"]
                            # 同上：choices=[] 是合法帧，别让 [0] 抛 IndexError
                            delta = (data.get("choices") or [{}])[0].get("delta", {})
                            delta_text = delta.get("content")
                            if not delta_text:
                                delta_text = delta.get("reasoning_content") or ""
                            if delta_text and streamed_len < 200_000:
                                # 仅用于结束后提取苏格拉底状态，封顶防止超长流式回复无上限累积
                                streamed_content.append(delta_text)
                                streamed_len += len(delta_text)
                        except Exception as e:
                            # 解析失败照常透传原帧，仅补可观测：每条流最多一条
                            # warning（含截断样本），避免坏帧刷屏/泄露完整回复
                            bad_frame_count += 1
                            if not bad_frame_logged:
                                bad_frame_logged = True
                                logger.warning(
                                    f"AI proxy: 上游返回了无法解析的 SSE 帧 "
                                    f"provider={provider} model={model_name} "
                                    f"data={data_str[:80]!r} error={type(e).__name__}")
                    yield line + "\n\n"
            if bad_frame_count > 1:
                logger.warning(f"AI proxy stream: 本次流共 {bad_frame_count} 个坏帧 "
                               f"provider={provider} model={model_name}")
            if last_usage:
                logger.info(f"AI proxy usage: {last_usage}")
                usage_stats.record_usage(provider, model_name,
                                         "chat" if prompt else "legacy",
                                         session_id or session_bucket, last_usage,
                                         duration_ms=usage_stats.elapsed_ms(call_t0), wf=wf_stats)
                _log_cache_hit_rate(last_usage)
            _update_socratic_state_from_content("".join(streamed_content), socratic_ref, account)
        except Exception as e:
            logger.error(f"AI proxy error: {e}")
            usage_stats.record_failure(provider, model_name, "chat" if prompt else "legacy",
                                       session_id or session_bucket, f"流中断: {e}",
                                       usage_stats.elapsed_ms(call_t0), wf=wf_stats)
            yield f"data: {json.dumps({'error': 500, 'detail': str(e)})}\n\n"
            yield "data: [DONE]\n\n"
        finally:
            await resp.aclose()

    return StreamingResponse(proxy_stream(), media_type="text/event-stream")



def _model_pricing_free(item: dict):
    """T60：从上游模型条目推断免费/付费——pricing 全 0 视为免费、任一非 0 视为
    付费；没有 pricing 或字段读不了返回 None（不标注，别瞎猜）。金额各家形态
    不一（OpenRouter 是字符串、有的是数值），统一 float 再比。"""
    pricing = item.get("pricing") if isinstance(item, dict) else None
    if not isinstance(pricing, dict) or not pricing:
        return None
    vals = []
    for key in ("prompt", "completion"):
        if key not in pricing or pricing[key] is None:
            continue
        try:
            vals.append(float(pricing[key]))
        except (TypeError, ValueError):
            return None
    if not vals:
        return None
    return all(v == 0 for v in vals)


@router.post("/api/models/list")
async def api_models_list(request: Request):
    """代理拉取供应商在线模型列表（OpenAI 兼容 GET {base_url}/models）。

    添加模型弹窗「获取模型列表」按钮的后端：内置预设清单只是初值会过期，
    在线列表才是事实源；本地服务（Ollama/LM Studio/llama.cpp）同样适用——
    列出的就是本机已装模型。密钥回退与 SSRF 校验与 /api/models/chat 同口径。
    """
    payload = await _parse_json_object(request)
    provider = payload.get("provider", "")
    api_key, env_key_used = resolve_api_key(provider, payload.get("api_key", ""))

    base_url = payload.get("base_url", "")
    if not base_url:
        provider_info = AI_PROVIDERS.get(provider)
        if not provider_info:
            raise HTTPException(status_code=400, detail=f"Unknown provider '{provider}' and no base_url provided")
        base_url = provider_info["base_url"]
    try:
        base_url = validate_model_target(provider, base_url, env_key_used)
    except ValueError as e:
        raise HTTPException(status_code=403, detail=str(e))

    url = f"{base_url.rstrip('/')}/models"
    headers = {}
    # opencode 网关的 /models 清单公开可读（zen 免费与 zen/go 2026-09-25 实测均 200），
    # 反而带无效 Bearer 会 401 Invalid credential——列清单不附带密钥，与 chat 路径分开
    if api_key and provider != "opencode" and "opencode.ai" not in base_url:
        headers["Authorization"] = f"Bearer {api_key}"
    headers.update(_opencode_session_headers(base_url, ""))

    client = http_client.get_http_client()
    try:
        resp = await client.get(url, headers=headers, timeout=httpx.Timeout(20.0, connect=8.0))
    except httpx.HTTPError as e:
        # 空消息的传输异常不带上类型名就只剩「上游连接失败: 」，用户无从排查
        logger.error(f"models list connect error: {provider} {url}: {type(e).__name__}: {e}")
        raise HTTPException(status_code=502, detail=f"上游连接失败: {type(e).__name__}: {e}")
    if resp.status_code != 200:
        logger.error(f"models list upstream error: status={resp.status_code} body={resp.text[:300]} url={url}")
        # T43：拉模型清单遇 401 时用户最需要的就是「去换钥」这句话
        raise HTTPException(status_code=502, detail=llm_common.upstream_error_detail(resp.status_code, resp.text[:300]))
    try:
        data = resp.json()
    except Exception:
        raise HTTPException(status_code=502, detail="上游返回的不是 JSON")
    raw = data.get("data") if isinstance(data, dict) else data
    ids = []
    meta = {}
    if isinstance(raw, list):
        for item in raw:
            mid = item.get("id") if isinstance(item, dict) else None
            if isinstance(mid, str) and mid.strip():
                mid = mid.strip()
                ids.append(mid)
                # T60：上游带定价字段时顺手标注免费/付费（OpenRouter 等有、
                # opencode 没有——后者靠 /api/models/probe 真发探活）
                free = _model_pricing_free(item)
                if free is not None:
                    meta[mid] = {"free": free}
    return {"models": sorted(set(ids)), "meta": meta}


@router.post("/api/models/probe")
async def api_models_probe(request: Request):
    """T60：单模型探活——真发一条最小对话验证「列表里有」≠「能用」。

    免费网关清单常混付费档模型（免费模式下诱导踩坑）；200 但 content 为空的
    「假活」也在这里拦下。密钥回退与 SSRF 校验与 /api/models/list 同口径。
    故意不带 max_tokens（部分新系列拒收该参数会造成假阴性），ping 一句成本可忽略。
    """
    payload = await _parse_json_object(request)
    provider = payload.get("provider", "")
    api_key, env_key_used = resolve_api_key(provider, payload.get("api_key", ""))
    model_name = str(payload.get("model", "") or "").strip()
    if not model_name:
        raise HTTPException(status_code=400, detail="缺少 model")

    base_url = payload.get("base_url", "")
    if not base_url:
        provider_info = AI_PROVIDERS.get(provider)
        if not provider_info:
            raise HTTPException(status_code=400, detail=f"Unknown provider '{provider}' and no base_url provided")
        base_url = provider_info["base_url"]
    try:
        base_url = validate_model_target(provider, base_url, env_key_used)
    except ValueError as e:
        raise HTTPException(status_code=403, detail=str(e))

    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    headers.update(_opencode_session_headers(base_url, "models-probe"))
    body = {"model": model_name, "messages": [{"role": "user", "content": "ping"}], "stream": False}

    client = http_client.get_http_client()
    try:
        resp = await client.post(url, json=body, headers=headers,
                                 timeout=httpx.Timeout(25.0, connect=8.0))
    except httpx.HTTPError as e:
        logger.error(f"models probe connect error: {provider} {model_name} {url}: {type(e).__name__}: {e}")
        return {"ok": False, "detail": f"连接失败: {type(e).__name__}"}
    if resp.status_code != 200:
        return {"ok": False, "detail": llm_common.upstream_error_detail(resp.status_code, resp.text[:200])}
    try:
        data = resp.json()
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        content = str(message.get("content") or "")
        reasoning = str(message.get("reasoning_content") or message.get("reasoning") or "")
    except Exception:
        return {"ok": False, "detail": "返回 200 但不是标准补全 JSON"}
    if not content.strip() and not reasoning.strip():
        # T60：200 但内容为空的「假活」——列表在、实际不可用，标注出来别误导
        return {"ok": False, "detail": "返回 200 但内容为空（疑似不可用）"}
    return {"ok": True, "detail": "可用"}


# ====== 模型配置持久化（T284，2026-10-11） ======
# 此前模型列表/组密钥/槽位只存浏览器 localStorage——换端口或换主机名打开、清
# 浏览器数据、无痕窗口、多账号切命名空间，任一事件都表现为「配置全丢」（用户
# 实报）。现服务端按账号落盘 data/users/<id>/models.json 作真相源，前端本地
# 镜像只当缓存与离线兜底。整包读写：模型列表撑死几百条，不做条目级增量；前端
# 冲突解决＝updatedAt 新盖旧（服务端打戳，不信客户端时钟）。
# 密钥分家（2026-10-12，模仿 Codex auth.json / Claude Code credentials 惯例）：
# 条目 apiKey 与组密钥只落同目录 auth.json（0600，仅本用户可读），models.json
# 从此只存无害配置、整个文件可以随便给人看。对外 GET/POST 契约不变：GET 把
# auth 的钥按条目 id 回填（前端与发送链零改动），POST 拆开落两份。发送侧密钥
# 始终来自请求 payload（resolve_api_key 只做 .env 兜底），从不读 models.json，
# 分家不触碰发送链。
# 密钥合并（2026-10-24 密钥丢失复盘）：整包 POST 只**补充**密钥，不再按本次
# payload 重写整份 auth.json。别人不知道的密钥不该被删——旧标签页的整包覆盖、
# 导入备份的替换模式（快照按设计抹空 apiKey）、密码管理器把分组密钥框填空，
# 都会让「手里没有这把钥」的客户端删掉服务端的钥（用户实报「动不动密钥就没了」）。
# 现在：条目还在而 payload 没带钥 → 保留原钥；条目已从列表消失 → 钥随之清理；
# 显式清空走 clearKeys 名单。详见 _merge_auth_keys。

_MODELS_CONFIG_MAX_BYTES = 512 * 1024
_MODELS_CONFIG_EMPTY = {"userModels": [], "modelGroupKeys": {}, "activeModels": {}, "disabledProviders": {}, "updatedAt": 0}


def _models_config_path(account: str):
    return accounts.resolve_paths(account).root / "models.json"


def _models_auth_path(account: str):
    return accounts.resolve_paths(account).root / "auth.json"


def _read_models_auth(account: str) -> dict:
    """读 auth.json（密钥真相源）。缺失/损坏一律回空壳：发送侧密钥另有请求
    payload 与 .env 兜底，auth 读不到只表现为「这个账号的密钥暂时不可见」。"""
    try:
        data = json.loads(_models_auth_path(account).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return {"modelKeys": {}, "groupKeys": {}}
    if not isinstance(data, dict):
        return {"modelKeys": {}, "groupKeys": {}}
    model_keys, group_keys = data.get("modelKeys"), data.get("groupKeys")
    return {
        "modelKeys": {str(k): str(v)[:4096] for k, v in model_keys.items()} if isinstance(model_keys, dict) else {},
        "groupKeys": {str(k)[:128]: str(v)[:4096] for k, v in group_keys.items()} if isinstance(group_keys, dict) else {},
    }


def _write_models_auth(account: str, model_keys: dict, group_keys: dict) -> None:
    path = _models_auth_path(account)
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps({"modelKeys": model_keys, "groupKeys": group_keys}, ensure_ascii=False, indent=2).encode("utf-8")
    tmp_path = path.parent / f".{path.name}.{uuid.uuid4().hex}.tmp"
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
        try:
            os.chmod(tmp_path, 0o600)
        except OSError:
            pass
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _split_model_keys(clean_models: list) -> dict:
    """就地抽出条目里的 apiKey → 按 id 索引的 modelKeys（条目原位抹掉该字段）。
    没带 id 的条目现场补一个，保证「密钥只住 auth.json」无例外。"""
    model_keys = {}
    for entry in clean_models:
        key = entry.pop("apiKey", "")
        if isinstance(key, str) and key:
            mid = str(entry.get("id") or "")
            if not mid:
                mid = "m" + uuid.uuid4().hex[:12]
                entry["id"] = mid
            model_keys[mid] = key[:4096]
    return model_keys


def _merge_auth_keys(account: str, clean_models: list, incoming_model_keys: dict,
                     incoming_group_keys: dict, clear_ids: set) -> tuple:
    """整包上传的密钥合并（2026-10-24 立，2026-11-20 收紧残留窗口）：缺钥＝不知道，
    不等于删钥；**删钥只认显式信号**。

    10-24 的合并修掉了「payload 没带 apiKey 就重写整份 auth」的丢钥源，但仍按
    `mid in present_ids` 过滤旧钥：于是「这个标签页的旧快照里还没有该模型」和
    「用户真的删了模型」被当成同一件事——含新模型 M 的标签页先保存，另一个
    创建 M 之前的旧快照后保存，M 刚填的钥被当孤儿清掉，下一次请求鉴权失败。

    现行规则：
      · payload 缺钥、条目根本不在 payload 里（旧标签页/导入替换）→ 保留原钥；
      · clearKeys 点名的 id / provider → 才删（前端只在人主动清空时发）；
      · 分组密钥 payload 显式给 '' → 清空该组；没提到 → 保留。
    `clean_models` 保留作调用点形状兼容：条目/provider 的存在性**不再**参与删钥
    决策。调用方必须持 _MODELS_CONFIG_LOCK 包住整段读-改-写，单独调用不保证
    并发安全。返回 (model_keys, group_keys)。"""
    old = _read_models_auth(account)
    model_keys = {mid: key for mid, key in old["modelKeys"].items()
                  if mid not in clear_ids}
    model_keys.update(incoming_model_keys)
    group_keys = {p: key for p, key in old["groupKeys"].items()
                  if p not in clear_ids}
    for provider, key in incoming_group_keys.items():
        if key:
            group_keys[provider] = key
        else:
            group_keys.pop(provider, None)  # 显式空串＝清空该组密钥
    return model_keys, group_keys


def _commit_models_config(account: str, clean_models: list, incoming_model_keys: dict,
                          incoming_group_keys: dict, clear_ids: set, blob: dict) -> tuple:
    """一把进程锁包住配置保存的整段 read-modify-write（2026-11-20）。

    读 auth.json（_merge_auth_keys）→ 写 auth.json → 写 models.json 全在同一线程、
    同一把 RLock 内同步完成。拆成两个 `await asyncio.to_thread(...)` 会在让出点
    交错：两个标签页各读一次旧 auth 再各写一次，后写者丢掉先写者刚填的钥——
    accounts._write_json 的单文件 os.replace 只保证「一次写」原子，护不住读-改-写。
    事件循环侧只做消毒与组包，不持锁、不把 await 带进临界区。"""
    with _MODELS_CONFIG_LOCK:
        # 戳在锁内打：让 updatedAt 的先后与落盘先后一致（组包在事件循环里做，
        # 两个并发请求的锁获取顺序可能与组包时间戳顺序相反）
        blob["updatedAt"] = time.time()
        merged_model_keys, merged_group_keys = _merge_auth_keys(
            account, clean_models, incoming_model_keys, incoming_group_keys, clear_ids)
        auth_raw = json.dumps(
            {"modelKeys": merged_model_keys, "groupKeys": merged_group_keys},
            ensure_ascii=False)
        if len(auth_raw.encode("utf-8")) > 256 * 1024:
            raise HTTPException(status_code=400, detail="密钥体量异常（>256KB），拒绝写入")
        # 先密钥后配置：两写之间崩溃最坏留「新钥＋旧配置」，GET 回填与前端本地
        # 镜像都会推下一次 POST 收敛，不存在密钥丢失窗口
        _write_models_auth(account, merged_model_keys, merged_group_keys)
        accounts._write_json(_models_config_path(account), blob)
    return merged_model_keys, merged_group_keys


def migrate_split_model_keys(account: str) -> bool:
    """启动迁移（幂等）：models.json 里内联的条目密钥/组密钥搬进 auth.json
    （0600），models.json 原地改写为无密钥版。已分家的档零改动，返回是否迁移。"""
    path = _models_config_path(account)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    raw_models = data.get("userModels")
    raw_models = raw_models if isinstance(raw_models, list) else []
    auth = _read_models_auth(account)
    model_keys = dict(auth["modelKeys"])
    moved = False
    clean_models = []
    for m in raw_models:
        if not isinstance(m, dict):
            clean_models.append(m)
            continue
        entry = dict(m)
        key = entry.pop("apiKey", "")
        if isinstance(key, str) and key:
            mid = str(entry.get("id") or "")
            if not mid:
                mid = "m" + uuid.uuid4().hex[:12]
                entry["id"] = mid
            model_keys[mid] = key[:4096]
            moved = True
        clean_models.append(entry)
    raw_groups = data.get("modelGroupKeys")
    raw_groups = raw_groups if isinstance(raw_groups, dict) else {}
    if raw_groups:
        moved = True
    if not moved:
        return False
    group_keys = {str(k)[:128]: str(v)[:4096] for k, v in raw_groups.items()}
    group_keys.update(auth["groupKeys"])  # auth 已有的（更晚写过）优先
    _write_models_auth(account, model_keys, group_keys)
    accounts._write_json(path, {**data, "userModels": clean_models, "modelGroupKeys": {}})
    return True


def _read_models_config(account: str) -> dict:
    try:
        raw = _models_config_path(account).read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        data = None
    if not isinstance(data, dict):
        data = {}
    models = data.get("userModels")
    models = models if isinstance(models, list) else []
    # 密钥回填：条目缺 apiKey（分家后的常态）按 id 从 auth 补；条目自带 apiKey
    # （未迁移旧档）以条目为准。全程只读零副作用——GET 刻意不落盘（T187 口径）。
    auth = _read_models_auth(account)
    filled = []
    for m in models:
        if isinstance(m, dict) and not m.get("apiKey"):
            mid = str(m.get("id") or "")
            if mid in auth["modelKeys"]:
                m = {**m, "apiKey": auth["modelKeys"][mid]}
        filled.append(m)
    group_keys = dict(auth["groupKeys"])
    inline_groups = data.get("modelGroupKeys")
    if isinstance(inline_groups, dict):
        group_keys.update(inline_groups)
    active = data.get("activeModels")
    # 供应商级停用表（2026-11-19，模仿 zcode 的供应商 toggle）：{provider: true}，
    # 只存停用的、键缺失＝启用。旧档没有该键按空表处理，前端按启用渲染，无需迁移。
    disabled_raw = data.get("disabledProviders")
    disabled = ({str(k)[:128]: bool(v) for k, v in disabled_raw.items()}
                if isinstance(disabled_raw, dict) else {})
    updated = data.get("updatedAt", 0)
    return {
        "userModels": filled,
        "modelGroupKeys": group_keys,
        "activeModels": active if isinstance(active, dict) else {},
        "disabledProviders": disabled,
        "updatedAt": updated if isinstance(updated, (int, float)) else 0,
    }


@router.get("/api/models/config")
async def api_models_config_get(request: Request):
    """读当前账号的模型配置。账号闸门走 _account_id（已删账号 404 带墓碑头）；
    读路径刻意不 ensure——目录没建过就返回空配置，不给未初始化账号凭空造目录。"""
    account = _account_id(request)
    return await asyncio.to_thread(_read_models_config, account)


@router.post("/api/models/config")
async def api_models_config_save(request: Request):
    """整包写入当前账号的模型配置。前端「本地镜像即时写＋防抖整包上传」，非密钥
    字段新盖旧；**密钥只合并不重写**（见 _merge_auth_keys，clearKeys 才是唯一删钥口），
    整段读-改-写在进程内 RLock 里串行（见 _commit_models_config），旧标签页的整包
    上传抹不掉先保存者刚填的钥。只读查阅态由 main 的 _readonly_browse_gate 拦
    （POST 不在白名单），这里不重复设闸；已删账号由 _account_id 咽喉 404。"""
    payload = await _parse_json_object(request)
    account = _account_id(request, payload)
    user_models = payload.get("userModels")
    group_keys = payload.get("modelGroupKeys")
    active_models = payload.get("activeModels")
    disabled_providers = payload.get("disabledProviders")
    clear_keys = payload.get("clearKeys")
    if not isinstance(user_models, list) or not all(isinstance(m, dict) for m in user_models):
        raise HTTPException(status_code=400, detail="userModels 必须是对象数组")
    if not isinstance(group_keys, dict) or not isinstance(active_models, dict):
        raise HTTPException(status_code=400, detail="modelGroupKeys/activeModels 必须是对象")
    # 供应商停用表：旧客户端不传按空表整包覆盖——与 activeModels 同属「新盖旧」
    # 整包语义（非密钥字段仍是 last-write-wins；密钥不参与，由服务端合并且写侧加锁）。
    # 值只收真布尔（前端只发 true），键长限幅防垃圾键
    if not isinstance(disabled_providers, dict):
        disabled_providers = {}
    disabled_providers = {str(k)[:128]: v for k, v in disabled_providers.items()
                          if isinstance(v, bool)}
    if clear_keys is None:
        clear_keys = []
    if not isinstance(clear_keys, list):
        raise HTTPException(status_code=400, detail="clearKeys 必须是字符串数组")
    if len(user_models) > 1000 or len(clear_keys) > 1000:
        raise HTTPException(status_code=400, detail="userModels 条目过多")
    # 消毒：条目与键值只收标量（模型条目/槽位映射/组密钥都是平面结构），键长限幅
    clean_models = []
    for m in user_models:
        clean = {}
        for k, v in m.items():
            if isinstance(v, (str, int, float, bool)) or v is None:
                clean[str(k)[:64]] = v
        clean_models.append(clean)
    group_keys = {str(k)[:128]: str(v)[:4096] for k, v in group_keys.items()
                  if isinstance(v, (str, int, float, bool))}
    active_models = {str(k)[:64]: str(v)[:256] for k, v in active_models.items()
                     if isinstance(v, (str, int, float, bool))}
    clear_ids = {str(x)[:128] for x in clear_keys if isinstance(x, str) and x}
    model_keys = _split_model_keys(clean_models)  # 密钥出列：条目钥与组密钥都只进 auth.json
    blob = {
        "userModels": clean_models,
        "modelGroupKeys": {},  # 分家后恒空：组密钥住 auth.json，读路径回填
        "activeModels": active_models,
        "disabledProviders": disabled_providers,
        "updatedAt": time.time(),
    }
    raw = json.dumps(blob, ensure_ascii=False)
    if len(raw.encode("utf-8")) > _MODELS_CONFIG_MAX_BYTES:
        raise HTTPException(status_code=400, detail="模型配置体量异常（>512KB），拒绝写入")
    _account_paths(request, payload)  # ensure 目录（幂等；已删账号在此前已被 404 闸拦下）
    # 整段 read-modify-write 交给同一个线程、同一把锁同步完成。不能在事件循环里
    # 先 merge 再两次 to_thread：那两个 await 的让出点正是并发丢钥窗口
    merged_model_keys, merged_group_keys = await asyncio.to_thread(
        _commit_models_config, account, clean_models, model_keys, group_keys,
        clear_ids, blob)
    # 回传合并后的密钥（只补不删）：客户端手里本来就缺钥时（旧标签页/导入替换）
    # 当场补回本地镜像，免得下一次发送带着空钥出去 401
    return {"ok": True, "updatedAt": blob["updatedAt"],
            "modelKeys": merged_model_keys, "groupKeys": merged_group_keys}


def _strip_fix_formula_reply(content: str) -> str:
    """修复模型的自由文本 → 裸 LaTeX：剥思考块/代码围栏/包裹定界符，截断到安全长度。"""
    text = re.sub(r"<(think|thinking|reasoning|thought)>[\s\S]*?</\s*\1\s*>", "", str(content or ""), flags=re.I)
    text = text.strip()
    text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text).strip()
    text = re.sub(r"^(?:\$\$|\$|\\\(|\\\[)", "", text).strip()
    text = re.sub(r"(?:\$\$|\$|\\\)|\\\])$", "", text).strip()
    return text[:600].strip()


@router.post("/api/models/fix-formula")
async def api_fix_formula(request: Request):
    """公式语法修复（一键小任务，2026-10-12）：纯语法问题，上下文最小化——只有公式
    本体＋KaTeX 报错行，不带节点/对话/上游内容。槽位由前端解析（描述槽优先、主模型
    兜底，同知识提取的 descriptor 传参口径）；返回值前端会用本地 KaTeX 验证后才采纳，
    后端不二次校验渲染性，只负责把语法修对和记账（usage role='fix_formula'）。"""
    payload = await _parse_json_object(request)
    latex = str(payload.get("latex") or "").strip()
    error = str(payload.get("error") or "").strip()[:300]
    if not latex:
        raise HTTPException(status_code=400, detail="'latex' is required")
    if len(latex) > 800:
        raise HTTPException(status_code=400, detail="'latex' too long (>800)")
    provider = str(payload.get("provider") or "")
    api_key = str(payload.get("api_key") or "")
    api_key, env_key_used = resolve_api_key(provider, api_key)
    model = str(payload.get("model") or "")[:128]
    base_url = str(payload.get("base_url") or "")
    if not model or (not api_key and provider not in ("opencode", "opencode-go")):
        raise HTTPException(status_code=409, detail="未配置可用的模型（描述槽或主模型）")
    if not base_url:
        base_url = AI_PROVIDERS.get(provider, {}).get("base_url", "")
    try:
        base_url = validate_model_target(provider, base_url, env_key_used)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=f"模型目标不可用：{e}")
    msgs = [
        {"role": "system", "content": FIX_FORMULA_PROMPT},
        {"role": "user", "content": f"公式：\n{latex}\n\n报错：\n{error}"},
    ]
    url = f"{base_url.rstrip('/')}/chat/completions"
    body = {"model": model, "messages": msgs, "stream": False, "temperature": 0.0}
    # 思考档跟实际被用的槽走（前端按槽传档，同主聊天的 payload.thinking 口径）；
    # 供应商不认识思考参数（整请求 400）时剥掉重发一次——小任务不能被配错档弄坏
    thinking_params = _thinking_request_params(provider, str(payload.get("thinking") or ""), model)
    if thinking_params:
        body.update(thinking_params)
    headers = _chat_request_headers(provider, api_key, base_url, "fix-formula")
    t0 = time.monotonic()

    async def _send_fix():
        client = http_client.get_http_client()
        return await client.post(url, json=body, headers=headers)

    try:
        resp = await _send_fix()
        if resp.status_code == 400 and body.get("reasoning_effort") == "max":
            # 降级前置级：max 不被认识先降 high（同主聊天的降级链口径）
            await resp.aclose()
            body["reasoning_effort"] = "high"
            logger.warning("AI fix-formula: upstream rejected reasoning_effort=max, retried as high")
            resp = await _send_fix()
        if resp.status_code == 400 and thinking_params:
            await resp.aclose()
            for key in thinking_params:
                body.pop(key, None)
            logger.warning("AI fix-formula: upstream rejected thinking params, retried without them")
            resp = await _send_fix()
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        usage_stats.record_failure(provider, model, "fix_formula", "",
                                   usage_stats.failure_detail(e),
                                   usage_stats.elapsed_ms(t0))
        raise HTTPException(status_code=502, detail="修复模型调用失败")
    if data.get("usage"):
        usage_stats.record_usage(provider, model, "fix_formula", "", data["usage"],
                                 duration_ms=usage_stats.elapsed_ms(t0))
    try:
        content = str(data["choices"][0]["message"]["content"] or "")
    except (KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail="修复模型返回格式异常")
    fixed = _strip_fix_formula_reply(content)
    if not fixed:
        raise HTTPException(status_code=502, detail="修复模型返回为空")
    return {"latex": fixed}


@router.get("/api/usage/stats")
async def api_usage_stats(days: int = 7, records: int = 0, session: str = ""):
    """token 用量与缓存命中率汇总（前缀缓存改造的观测口）。

    数据来自 data/usage/YYYY-MM-DD.jsonl；hitRate 只在「上游确实回报了
    命中字段」的请求上累计（hitKnownRequests 可分辨供应商是否回报）。
    records>0 时附带返回最近 N 条调用明细（时间倒序，服务端上限 500）。
    session 传会话 id 时附带回读桶 currentSession（T197 本次会话消耗卡）。
    """
    # 挪 to_thread（T201/T240 同款口径）：summarize 同步 glob＋逐文件读盘解析，
    # 窗口文件数超过读缓存上限时缓存必然逐出重读，压在事件循环上会把流式
    # 下发、SSE 重放全部一起堵停
    return await asyncio.to_thread(
        usage_stats.summarize, days=days, records=records, session=session)



# ====== 滚动会话记忆（长会话后台摘要，不阻塞当前请求） ======
# key -> asyncio.Task：必须存任务对象的强引用——只存 key 时 create_task 返回的
# Task 可能被 GC 中途取消（asyncio 官方文档警告）；key 用于同会话去重
_summary_tasks = {}


def _maybe_schedule_rolling_summary(session_id, provider, api_key, model_name, base_url, account=accounts.DEFAULT_ACCOUNT):
    """长会话后台滚动记忆：不阻塞当前请求，下次提问即可用上。"""
    if not session_id:
        return
    try:
        generation = context._rolling_memory_generation(session_id)
        due = context._rolling_summary_due(session_id, account)
    except Exception:
        return
    if not due:
        return
    key = f"{session_id}:{model_name}"
    if key in _summary_tasks:
        return
    task = asyncio.create_task(
        _run_rolling_summary(session_id, provider, api_key, model_name, base_url, due, generation=generation, account=account)
    )
    _summary_tasks[key] = task
    task.add_done_callback(lambda _t, _key=key: _summary_tasks.pop(_key, None))


async def _run_rolling_summary(session_id, provider, api_key, model_name, base_url, count, generation=None, account=accounts.DEFAULT_ACCOUNT):
    try:
        if generation is None:
            generation = context._rolling_memory_generation(session_id)
        elif generation != context._rolling_memory_generation(session_id):
            return
        snapshot = context._rolling_memory_snapshot(session_id, account=account)
        input_text = snapshot["text"]
        if not input_text:
            return
        url = f"{base_url.rstrip('/')}/chat/completions"
        headers = _chat_request_headers(provider, api_key, base_url, session_id)
        body = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": ROLLING_SUMMARY_PROMPT},
                {"role": "user", "content": input_text},
            ],
            "stream": False,
            "max_tokens": 300,
        }
        client = http_client.get_http_client()
        summary_t0 = time.monotonic()
        try:
            resp = await client.post(url, json=body, headers=headers, timeout=30.0)
            if resp.status_code != 200:
                # T302：非流式响应正文已就位，拒绝原因（响应体）一并进账
                try:
                    body_snippet = resp.text.strip()[:200]
                except Exception:
                    body_snippet = ""
                usage_stats.record_failure(provider, model_name, "summary", session_id,
                                           f"HTTP {resp.status_code}: {body_snippet}" if body_snippet
                                           else f"HTTP {resp.status_code}",
                                           usage_stats.elapsed_ms(summary_t0))
                return
            data = resp.json()
        except Exception as e:
            # 只包 AI 调用段：连接/超时/解析失败都算调用失败进账，再抛给外层记日志；
            # 记忆写入段的异常仍归外层 except，不冒充调用失败
            usage_stats.record_failure(provider, model_name, "summary", session_id,
                                       f"请求异常: {usage_stats.failure_detail(e)}",
                                       usage_stats.elapsed_ms(summary_t0))
            raise
        if data.get("usage"):
            usage_stats.record_usage(provider, model_name, "summary", session_id, data["usage"],
                                     duration_ms=usage_stats.elapsed_ms(summary_t0))
        content = data["choices"][0]["message"]["content"]
        if context._write_rolling_memory(session_id, content, snapshot["messageCount"],
                                         expected_generation=generation, snapshot=snapshot,
                                         account=account):
            logger.info("rolling memory updated: session=%s count=%d", session_id, count)
    except Exception as e:
        logger.warning("rolling memory update failed: %s", e)
