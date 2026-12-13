"""上下文体检工具（开发调试用）。

正式版删除方法：删除本文件，并移除 main.py 中的两行挂载代码即可。
"""
import json

from fastapi import APIRouter

from . import concept as concept_mod
from . import context as context_mod
from . import profile as profile_mod
from .config import DEFAULT_LEVEL, DEFAULT_STYLE, build_pedagogy_suffix
from .prompts import branch_system_prompt
from .request_ctx import enforce_retired_linear_chat_gate, has_canvas_anchor

router = APIRouter(prefix="/api/context", tags=["context-preview"])


@router.get("/preview")
async def preview_context(
    session_id: str = "",
    prompt: str = "",
    level: str = DEFAULT_LEVEL,
    style: str = DEFAULT_STYLE,
    custom_style: str = "",
    quick: int = 0,
    branch_id: str = "",
    source_module: str = "",
    parent_id: str = "",
    graph_path: str = "",
    workflow: int = 0,
    node_kind: str = "",
    viz_spec: int = 0,
    model_name: str = "",
    device_id: str = "",
):
    """返回该请求实际会发给模型的消息列表与 token 估算，不发起真实调用。"""
    try:
        graph_path_list = json.loads(graph_path) if graph_path else []
    except Exception:
        graph_path_list = []
    # 线性主聊天退役门禁（2026-09-25）与 /api/models/chat 同源——2026-10-25 T35
    # 起两端口共用 request_ctx 的同一份实现：quick 一律 410；prompt 无锚
    # （branch_id / graph_path / workflow 均空）同样 410，保证「预览里能看到」
    # 与「真实请求能发出」是同一套边界。query 参数名在此映射成规范锚键
    # （workflow → workflow_context）；quick 的判定不随 prompt 走（直调即拒）。
    enforce_retired_linear_chat_gate(
        quick=bool(quick),
        unanchored_prompt=bool(prompt) and not has_canvas_anchor({
            "branch_id": branch_id,
            "graph_path": graph_path_list,
            "workflow_context": workflow,
        }),
        workflow_field="workflow",
    )
    if workflow:
        # 2026-11-03 起工作流底座按节点类型分叉：预览要复现真机选的那一份，
        # 否则「预览里看到的是增量底座、真机发的是独立底座」。node_kind 缺省
        # 仍按局部节点——与拆分前一致，旧的 workflow=1 调用不受影响。
        # module 取显式 source_module；旧调用把 node_kind 直接传成 viz 的也兼容。
        target_module = source_module or (node_kind if node_kind == "viz" else "")
        system_content = context_mod.workflow_system_prompt(
            {"target": {"kind": node_kind, "module": target_module}},
            viz_spec=bool(viz_spec),
        )
    else:
        system_content = branch_system_prompt(viz_spec=bool(viz_spec))
    budget = context_mod.resolve_context_budget(model_name)
    # 概念地基（M4）：体检工具必须与真实 chat 路径同构，否则「预览里没有」会被当成没生效。
    # 2026-09-25 起与 chat 完全同位：概念地基进末条 user 消息的上下文块（此前
    # 还挂在 system 尾部，是 2026-09-21 拍板把易变注入挪出 system 时漏掉的旁路）。
    # 记忆第二步：画像薄弱词加权也与 chat 同构——带 device_id 才有权重（不传 = 无画像）。
    concept_tail = ""
    if not workflow and not branch_id:
        concept_text = concept_mod.concept_context_text(
            prompt, session_id=session_id,
            weak_terms=(profile_mod.profile_weak_terms(device_id) if device_id else None),
        )
        if concept_text:
            concept_tail = concept_text
    messages = [{"role": "system", "content": system_content}]
    if session_id:
        messages.extend(
            context_mod._load_session_context(
                session_id,
                include_socratic=False,
                branch_id=branch_id,
                source_module=source_module,
                parent_id=parent_id,
                graph_path=graph_path_list,
                current_prompt=prompt,
                budget_tokens=budget,
            )
        )
    tail_parts = []
    if session_id and graph_path_list:
        # 与 chat 路径同构（2026-09-24 树路径拍板 + 2026-09-25 三代窗拍板）：
        # 上游两代详摘要 + 当前聚焦节点全文都在末条 user 消息的上下文块里，
        # 历史区只增不改。
        upstream_block = context_mod.tree_upstream_detail_block(
            session_id, graph_path_list, source_module=source_module, branch_id=branch_id)
        if upstream_block:
            tail_parts.append(upstream_block)
        active_block = context_mod.tree_active_content_block(
            session_id, graph_path_list, source_module=source_module, branch_id=branch_id)
        if active_block:
            tail_parts.append(active_block)
    # 2026-09-25 线性主聊天退役：线性尾部块（linear_active_content_block）随
    # 现役 UI 的线性通道一起删除（恢复见 docs/dev/linear-chat-retired.md）。
    if concept_tail:
        tail_parts.append(concept_tail)
    # 与 chat 路径同构（main.py 会话记忆并入上下文块首位，rolling_memory_block 拍板）
    memory_block = context_mod.rolling_memory_block(session_id) if session_id else ""
    if memory_block:
        tail_parts.insert(0, memory_block)
    user_content = prompt
    if tail_parts:
        user_content = "<上下文>\n" + "\n\n".join(tail_parts) + "\n</上下文>\n\n" + prompt
    # 讲解方式后缀（T613）：门槛＋风格＋自定义偏好，与 chat 路径同一个函数拼，
    # 位置也一致（末条 user 尾部）——预览里看到的就是真机发的。
    suffix = build_pedagogy_suffix(level, style, custom_style)
    messages.append({"role": "user", "content": user_content + suffix})
    total_chars = sum(len(str(m.get("content") or "")) for m in messages)
    total_tokens = context_mod.estimate_tokens("".join(str(m.get("content") or "") for m in messages))
    return {
        "messages": messages,
        "count": len(messages),
        "total_chars": total_chars,
        "est_tokens": total_tokens,
        "budget_tokens": budget,
        "over_budget": total_tokens > budget,
    }
