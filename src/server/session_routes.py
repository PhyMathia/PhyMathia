"""用户数据路由（T163 自 main.py 收编）：账号 CRUD、会话名单、回收站、
消息与 KV 快照。

路径一律调用期经 _account_paths()/paths 对象解析（本模块不持路径常量，
tests 的批量路径重定向夹具无需补丁本模块）；数据读写走 storage 原语，
删除链路的回收站快照纪律见 server/trash.py。
"""

import asyncio
import json
import logging
import threading
import time
import uuid

from fastapi import APIRouter, HTTPException, Request, Response

from . import accounts, continent, context, graph_merge, profile, storage, trash
from .context import _delete_socratic_state, _graph_message_summary, merge_message_lists
from .knowledge import _delete_items_by_session
from .request_ctx import _account_id, _account_id_raw, _account_paths, _parse_json_object
from .storage import _get_messages_path, _mutate_json, _read_json, _read_json_cached, _write_json

logger = logging.getLogger(__name__)

router = APIRouter()


# ====== 写入上限定界（530，2026-11-25）======
# 本地单用户自伤面（防膨胀/防失控写入），不是多租户配额——每条上限取「正常使用
# 永远碰不到、只有失控写入才会撞」的量级，参照系全部来自代码内既有先例：
# kv 主文件膨胀守卫（storage._KV_MAIN_*：64KB 单值警戒/128KB 总量）、ingest 文本
# 截断 8000 字（543）、聊天附图 8M 字符×6 张（models_routes.CHAT_IMAGE_*）、
# 上传 20MB（config.UPLOAD_MAX_BYTES）。
_KV_VALUE_MAX_BYTES = 8 * 1024 * 1024        # 单个 kv value 序列化上限（任何落点；对照单图 8M 字符先例）
_KV_MAIN_VALUE_BLOCK_BYTES = 512 * 1024      # 回落主文件的键：8× 64KB 警戒线，这个量级该走拆分路由而非落主文件
_SESSION_TITLE_MAX_CHARS = 200               # 会话标题（前端取首问截短，正常几十字）
_SESSION_ICON_MAX_CHARS = 64                 # 会话图标（emoji/短串）
_MESSAGE_CONTENT_MAX_CHARS = 300_000         # 单条消息正文（助手长答/画布节点正文合法量级远小于此；截断不拒收）
_MESSAGES_COUNT_MAX = 10_000                 # 单次消息推送条数（单个画布的合法历史远小于此；超限整单拒）


def _json_serialized_size(value) -> int:
    """value 的 UTF-8 JSON 序列化字节数（不可序列化记 0，交给写入路径按旧行为报错）。"""
    try:
        return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        return 0


# ====== 已知整表键的服务端合并（529，2026-11-25）======
# 这些键的客户端是「整表提交」：双设备/双标签页并发各推一份整表时，盲替换会让
# 后到的一方把先到一方的独有记录整份抹掉（前端只与自己上次所见合并）。对已知键
# 改服务端锁内合并（kv_mutate 同一临界区），合并语义向后兼容：老客户端整值照发，
# 服务端把它的整值当「其中一方」参与合并，落盘结果只多不 少。
# 语义镜像 quiz-stats.js 的 _mergeQuizStats（前端早在做同款合并，服务端照抄口径）。

def _quiz_item_ts(item) -> int:
    """记录时间戳：last 优先 updatedAt 兜底（_quizRecordTimestamp 同口径）。"""
    if not isinstance(item, dict):
        return 0
    for field in ("last", "updatedAt"):
        try:
            ts = int(float(item.get(field) or 0))
        except (TypeError, ValueError):
            continue
        if ts > 0:
            return ts
    return 0


def _wrong_question_key(item) -> str:
    """错题快照身份：prompt|formulaText|正确项文本（_wrongQuestionKey 同输入；
    服务端只求自身稳定，不与前端哈希函数逐字节对齐——并集去重在服务端内部一致
    即可，前端加载时还会用它自己的键再并一次）。"""
    if not isinstance(item, dict):
        return ""
    correct_text = ""
    options = item.get("options")
    if isinstance(options, list):
        idx = item.get("correctIndex")
        if isinstance(idx, int) and 0 <= idx < len(options) and isinstance(options[idx], dict):
            correct_text = str(options[idx].get("text") or "")
    return "|".join((str(item.get("prompt") or ""),
                     str(item.get("formulaText") or ""), correct_text))


def _open_result_key(item) -> str:
    """开放题作答记录身份：id 缺省退 questionId|at（前端同输入）。"""
    if not isinstance(item, dict):
        return ""
    rid = item.get("id")
    if rid:
        return str(rid)
    return f"{item.get('questionId') or ''}|{_quiz_item_ts({'last': item.get('at')})}"


def _quiz_meta_union(a, b, list_field, key_fn, ts_field, cap):
    """_meta 里的错题/开放题清单并集：同身份留时间戳较新的一条，保留首见顺序，
    尾部截到 cap（镜像前端 Map 并集＋slice(-cap)）。"""

    def _ts(item):
        try:
            return int(float(item.get(ts_field) or 0)) if isinstance(item, dict) else 0
        except (TypeError, ValueError):
            return 0

    merged = {}
    for item in (a.get(list_field) if isinstance(a, dict) else None) or []:
        if isinstance(item, dict):
            merged.setdefault(key_fn(item), item)
    for item in (b.get(list_field) if isinstance(b, dict) else None) or []:
        if not isinstance(item, dict):
            continue
        k = key_fn(item)
        prev = merged.get(k)
        if prev is None or _ts(item) > _ts(prev):
            merged[k] = item
    return list(merged.values())[-cap:]


def _merge_quiz_meta(a, b):
    """_meta 合并：字段级 incoming 覆盖，attempts/updatedAt 取两侧较大值，
    wrongQuestions/openResults 并集去重（QUIZ_MAX_WRONG=100 / QUIZ_MAX_OPEN_RESULTS=20
    同前端常量），answersShuffled 两侧任一为真即真（一次性迁移不回退重放）。"""
    a = a if isinstance(a, dict) else {}
    b = b if isinstance(b, dict) else {}
    merged = {**a, **b}
    for field in ("updatedAt", "attempts"):
        try:
            merged[field] = max(int(float(a.get(field) or 0)), int(float(b.get(field) or 0)))
        except (TypeError, ValueError):
            pass
    merged["wrongQuestions"] = _quiz_meta_union(a, b, "wrongQuestions",
                                                _wrong_question_key, "wrongAt", 100)
    merged["openResults"] = _quiz_meta_union(a, b, "openResults",
                                             _open_result_key, "at", 20)
    merged["answersShuffled"] = a.get("answersShuffled") is True or b.get("answersShuffled") is True
    return merged


def _merge_quiz_stats_value(current, incoming):
    """phymathia_quiz_stats 服务端合并：逐主题键并集、同键记录新者胜（last 毫秒，
    平局留服务端现值——镜像前端 _mergeQuizStats 的「服务端赢平局」）；_meta 走
    _merge_quiz_meta。任一侧不是 dict 时退回整值照存（老客户端盲替换语义）。"""
    if not isinstance(current, dict) or not isinstance(incoming, dict):
        return incoming
    result = {}
    for key in {**current, **incoming}:
        if key == "_meta":
            continue
        a = current.get(key)
        b = incoming.get(key)
        if not isinstance(a, dict) and not isinstance(b, dict):
            continue
        result[key] = b if _quiz_item_ts(b) > _quiz_item_ts(a) else a
    result["_meta"] = _merge_quiz_meta(current.get("_meta"), incoming.get("_meta"))
    return result


def _merge_continent_edges_value(current, incoming):
    """continent_edges 服务端合并：客户端整表提交且不带同步基线（老前端不改），
    只能做「含新增即并集、纯子集即删除」的启发式——
    - incoming 带 current 没有的边 id：本次是画线/恢复流，与现值并集（另一台设备
      刚画的线不被本端整表抹掉——529 要堵的丢更新）；
    - incoming 的 id 集是 current 的子集（含相等＝纯编辑）：本次是删线/清断桥/
      Ctrl+Z 流，照存（删线立即生效，不被并集复活——显式删除是核心编辑手势，
      与测验统计「只增不删」不同，不能无脑并集）。
    并发「一删一加」且删的一方后到时仍可能抹掉新边——与盲替换持平，不新引丢失。
    incoming 不是数组时退回整值照存（老客户端盲替换语义）。"""
    if not isinstance(incoming, list):
        return incoming
    cur = continent.normalize_user_edge_payload(current)
    inc = [e for e in incoming if isinstance(e, dict)]
    cur_ids = {str(e.get("id")) for e in cur if e.get("id") is not None}
    inc_ids = {str(e.get("id")) for e in inc if e.get("id") is not None}
    if not (inc_ids - cur_ids):
        return incoming  # 纯子集/相等：删除或编辑流，整表照存
    extras = [e for e in cur if e.get("id") is not None and str(e.get("id")) not in inc_ids]
    merged = inc + extras
    return merged[:continent.USER_EDGE_LIMIT]  # 与前端 CONTINENT_USER_EDGE_LIMIT 同口径


_KV_VALUE_MERGERS = {
    profile.QUIZ_STATS_KEY: _merge_quiz_stats_value,
    "continent_edges": _merge_continent_edges_value,
}


# ====== 账号管理 API（本地多账号 P2，2026-10-07）======
# 存储分域靠各存储路由的 account_id 请求参数（_account_id），这里只管账号
# 注册表本身（data/users/accounts.json）。CRUD 函数与默认名/拒删规则在
# accounts.py，路由层只做参数校验与 HTTP 语义。

@router.get("/api/accounts")
async def api_accounts_list():
    # default 排最前（无 account_id 请求的落点），其余按创建时间升序
    entries = accounts.load_registry()
    items = sorted(entries.values(),
                   key=lambda e: (e.get("id") != accounts.DEFAULT_ACCOUNT,
                                  e.get("createdAt") or 0, e.get("id") or ""))
    return {"accounts": items}


async def _parse_account_payload(request: Request) -> tuple:
    payload = await _parse_json_object(request)
    raw = payload.get("account_id")
    if not raw:
        raise HTTPException(status_code=400, detail="account_id required")
    account = accounts.validate_account_id(raw)
    if account != raw:
        # 白名单外（路径穿越等）直接拒——与 _account_id 的「落 default」不同：
        # 这里是管理操作，目标必须精确存在，静默改写目标会造成误伤邻账号
        raise HTTPException(status_code=400, detail="invalid account_id")
    return account, payload


@router.post("/api/accounts")
async def api_accounts_create(request: Request):
    payload = await _parse_json_object(request)
    name = str(payload.get("name") or "").strip()[:40] or None
    # id 服务端生成（12 位十六进制；前端键前缀取前 8 位，见 config.js accountLsPrefix）
    entries = accounts.load_registry()
    # 撞墓碑 id 也重摇（T191）：墓碑目录占名＋「已删账号」闸门会让新账号目录建不
    # 起来且请求全 404；uuid 12 位撞概率极低，防御位零成本。
    tombstoned = trash.tombstone_account_ids()
    account_id = uuid.uuid4().hex[:12]
    while account_id in entries or account_id in tombstoned:
        account_id = uuid.uuid4().hex[:12]
    entry = accounts.register_account(account_id, name=name)
    accounts.ensure_account(account_id, name=name)
    return entry


@router.post("/api/accounts/rename")
async def api_accounts_rename(request: Request):
    account, payload = await _parse_account_payload(request)
    name = str(payload.get("name") or "").strip()[:40]
    if not name:
        raise HTTPException(status_code=400, detail="name required")
    try:
        return accounts.rename_account(account, name)
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")


@router.post("/api/accounts/allow_browse")
async def api_accounts_allow_browse(request: Request):
    account, payload = await _parse_account_payload(request)
    try:
        return accounts.set_allow_browse(account, bool(payload.get("allow")))
    except KeyError:
        raise HTTPException(status_code=404, detail="account not found")


@router.post("/api/accounts/delete")
async def api_accounts_delete(request: Request):
    account, payload = await _parse_account_payload(request)
    if account == accounts.DEFAULT_ACCOUNT:
        # default 是无 account_id 请求的兜底落点，删了数据就丢（accounts.remove_account 同款防线）
        raise HTTPException(status_code=400, detail="default 账号不可删除")
    # 删账号回收站化（2026-10-07）：整个账号目录移入 data/users/_trash/ 墓碑区，
    # 保留期内可在回收站恢复；机制与拍板见 trash.py「账号级墓碑」节。
    # 保留天数按发起删除的当前账号算（fetch 包装给所有 /api/ 请求恒带 query
    # account_id＝当前账号；curl 直调无 query 时回落目标账号自身设置，再回默认 7）。
    # 用 _account_id_raw：重复删（幂等除名）时目标已带墓碑，_account_id 会 404
    days = trash.retention_days(_account_id_raw(request, payload))
    entry = accounts.get_account(account)  # 注册表条目快照：墓碑 meta 与回滚都用它
    accounts.remove_account(account)  # 先除名；移目录失败时 restore_entry 回滚
    in_trash = False
    try:
        if days == 0:
            # 552 窗口二：画像清除在前、账号数据销毁殿后——rmtree(ignore_errors)
            # 不抛也不可逆，若先清数据、画像清除再抛，restore_entry 就是在复活
            # 数据已物理销毁的账号。两步互不依赖（画像在 data/profiles/，账号
            # 数据在 data/users/<id>/），倒序对成功路径零语义变化；失败时必然
            # 一无所毁，restore_entry ＋ 文案「原账号未受影响」才属实。
            trash.purge_bound_profiles(entry)  # 本账号归属的画像设备一并彻底清除（2026-10-07 画像按账号隔离）
            trash.purge_account_data(account)  # 回收站关闭：删除即彻底清除（与画布同口径）
        else:
            in_trash = trash.capture_account(account, entry, days) is not None
    except trash.AccountRollbackError as e:
        # 552：入墓后回滚也失败＝账号数据滞留回收站区，按实际状态出文案
        accounts.restore_entry(entry)
        raise HTTPException(status_code=500, detail=f"删除失败：{e}")
    except Exception as e:
        accounts.restore_entry(entry)  # 失败＝原账号原样（宁可 500 不可丢数据）
        if days == 0:
            raise HTTPException(status_code=500, detail=f"删除失败：账号数据未能彻底清除，原账号未受影响（{e}）")
        raise HTTPException(status_code=500, detail=f"删除失败：账号数据未能移入回收站，原账号未受影响（{e}）")
    accounts.forget_ensured(account)  # 防 ensure 缓存让已删账号以空目录复活
    return {"ok": True, "id": account, "inTrash": in_trash, "restorableDays": days if in_trash else 0}


# ====== 会话管理 API ======
@router.get("/api/sessions")
async def api_get_sessions(request: Request = None):
    # T241：_read_json_cached 的 stat 也在 _JSON_LOCK 内做——后台线程持锁写大文件时，
    # 这次 stat 会把事件循环堵在锁上（前端 15 秒同步反复打这个端点）。读盘整体离线程。
    paths = _account_paths(request)
    data = await asyncio.to_thread(_read_json_cached, paths.sessions_path, {})
    # T356：消息文件在位标记（msgSaved）——历史缺口（写穿欠账/跨机迁移）以前对前端
    # 完全不可见：同步只拉不补、窗口外会话永不补传，缺口画布两边齐空转。给每条
    # 会话标上服务端 messages/<sid>.json 是否存在，前端据此定向补传。代价＝一次
    # readdir（只看文件名，不解析消息体）；读的是缓存对象，标注必须落在浅拷贝上，
    # 否则会把 _read_json_cached 的缓存污染掉。
    try:
        have_msgs = {p.stem for p in paths.messages_dir.glob("*.json")}
    except OSError:
        have_msgs = set()
    if isinstance(data, dict):
        return {
            sid: ({**s, "msgSaved": sid in have_msgs} if isinstance(s, dict) else s)
            for sid, s in data.items()
        }
    return data


@router.post("/api/sessions")
async def api_save_sessions(request: Request):
    try:
        payload = await request.json()
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid JSON")

    paths = _account_paths(request, payload)

    def updater(data):
        nonlocal written, rejected
        now = int(time.time() * 1000)
        # T271 墓碑闸门：已删会话的**删前旧副本**拒收不重建（兄弟标签页卸载信标、
        # 同步竞态写回的本地快照都带删前 updatedAt）。时间戳感知——只拒「带
        # updatedAt 且 ≤ 删除时刻」的副本；无 updatedAt 的净新建放行（语义即
        # 「同 id 重建以新为准」，也是测试/新客户端首建的合法形态）。在 updater
        # 内读登记表——与删除路由的登记同持全局 _JSON_LOCK，杜绝「读表→删除
        # 登记→写名单」的竞窗。
        tombstones = trash.tombstone_read(paths)

        def _stale_copy(sid, sdata):
            deleted_at = tombstones.get(sid)
            if deleted_at is None:
                return False
            raw = sdata.get("updatedAt") if isinstance(sdata, dict) else None
            if raw is None:
                return False  # 净新建（无时间戳）：放行
            try:
                return int(raw) <= deleted_at
            except (TypeError, ValueError):
                return True  # 脏时间戳按旧副本从严

        def _entry(sid, sdata):
            # 消息文件路径按 sid 直接拼路径（_get_messages_path 白名单）——
            # 写进 sessions.json 的 id 必须同口径校验，否则一条脏键会让
            # 备份导出（对每个 sid 取路径）永久 500，且 DELETE 拒收删不掉
            if not isinstance(sid, str) or not storage._SESSION_ID_RE.match(sid):
                return None
            # 530：title/icon 截断到上限（会话名单是 15 秒同步的热路径，拒绝会让
            # 整条同步卡死；这两字段是外观性质，截断语义沿 543「截断」先例）
            title = sdata.get("title", "新对话")
            icon = sdata.get("icon", "")
            if isinstance(title, str) and len(title) > _SESSION_TITLE_MAX_CHARS:
                title = title[:_SESSION_TITLE_MAX_CHARS]
            if isinstance(icon, str) and len(icon) > _SESSION_ICON_MAX_CHARS:
                icon = icon[:_SESSION_ICON_MAX_CHARS]
            return {
                "id": sid,
                "title": title,
                "icon": icon,
                "sessionId": sdata.get("sessionId", ""),
                "createdAt": sdata.get("createdAt", now),
                "updatedAt": sdata.get("updatedAt", now),
            }

        if isinstance(payload, list):
            for sdata in payload:
                if not isinstance(sdata, dict) or not sdata.get("id"):
                    continue
                entry = _entry(sdata["id"], sdata)
                if not entry:
                    continue
                if _stale_copy(entry["id"], sdata):
                    rejected.append(entry["id"])
                    continue
                data[entry["id"]] = entry
                written += 1
        elif isinstance(payload, dict) and "id" in payload:
            entry = _entry(payload["id"], payload)
            if entry:
                if _stale_copy(entry["id"], payload):
                    rejected.append(entry["id"])
                else:
                    data[entry["id"]] = entry
                    written += 1
        elif isinstance(payload, dict):
            for sid, sdata in payload.items():
                if not isinstance(sdata, dict):
                    continue
                entry = _entry(sdata.get("id") or sid, sdata)
                if not entry:
                    continue
                if _stale_copy(entry["id"], sdata):
                    rejected.append(entry["id"])
                    continue
                data[entry["id"]] = entry
                written += 1
        return data

    written = 0
    rejected = []
    # T240：sessions.json 的读-改-写整体挪 to_thread（T201 首波漏了会话名单表，
    # 收尾补上）——整表重写持全局 _JSON_LOCK，压在事件循环上时后台持锁写大文件
    # 会把全服务请求堵停。updater 是纯本地 dict 操作，无线程安全问题
    await asyncio.to_thread(_mutate_json, paths.sessions_path, updater)
    # count 返回实际写入条数（非法 id 被跳过的不算），与 knowledge 路由口径一致。
    # rejected 仅在真有墓碑拒收时附带——冻结契约（review_stage1_http）对响应做
    # 精确断言，稳态空表不添键，形状与旧版逐字节一致
    result = {"ok": True, "count": written}
    if rejected:
        result["rejected"] = rejected
    return result


@router.put("/api/sessions/{session_id}")
async def api_update_session(session_id: str, request: Request):
    payload = await _parse_json_object(request)
    account = _account_id(request, payload)
    try:
        _get_messages_path(session_id, account)
    except ValueError:
        # 与 DELETE 同口径：路径 id 先过白名单，PUT 不能为任意字符串建条目
        raise HTTPException(status_code=400, detail="Invalid session id")
    paths = accounts.resolve_paths(account)

    tombstoned = False

    def updater(data):
        nonlocal tombstoned
        now = int(time.time() * 1000)
        # T271 墓碑闸门：已删会话不重建条目（改名/换图标的 PUT 不该复活画布）。
        # 在 updater 内读登记表，与删除登记同锁无竞窗；置位后在锁外回 409。
        if session_id in trash.tombstone_read(paths):
            tombstoned = True
            return data
        if session_id not in data:
            data[session_id] = {
                "id": session_id,
                "title": "新对话",
                "icon": "",
                "sessionId": "",
                "createdAt": now,
                "updatedAt": now,
            }
        if "title" in payload:
            title = payload["title"]
            # 530：改名/换图标的热路径同样截断到上限（与 POST 同口径）
            if isinstance(title, str) and len(title) > _SESSION_TITLE_MAX_CHARS:
                title = title[:_SESSION_TITLE_MAX_CHARS]
            data[session_id]["title"] = title
        if "icon" in payload:
            icon = payload["icon"]
            if isinstance(icon, str) and len(icon) > _SESSION_ICON_MAX_CHARS:
                icon = icon[:_SESSION_ICON_MAX_CHARS]
            data[session_id]["icon"] = icon
        if "sessionId" in payload:
            data[session_id]["sessionId"] = payload["sessionId"]
        data[session_id]["updatedAt"] = now
        return data

    # T240：与 POST 同表同患——单条 upsert 也是整文件重写，一并离线程
    await asyncio.to_thread(_mutate_json, paths.sessions_path, updater)
    if tombstoned:
        raise HTTPException(status_code=409, detail="该画布已删除，无法更新（保留期内可在回收站恢复）")
    return {"ok": True}


def _purge_dangling_continent_edges(session_id: str, account: str = accounts.DEFAULT_ACCOUNT) -> None:
    """删画布/清空画布后自动清断桥（2026-10-03 用户拍板）：端点条目已随画布消失的
    航线整条从 KV continent_edges 移除，不留死虚线。清理失败只记警告、不阻断删除
    主体（删除本身已生效，漏网的断桥下轮还能手动清）。概念单删类断桥不经这里。"""
    try:
        paths = accounts.resolve_paths(account)
        raw = continent.normalize_user_edge_payload(storage.kv_read("continent_edges", account=account))
        kept = continent.purge_dangling_user_edges(raw, _read_json(paths.knowledge_path, {}))
        if len(kept) != len(raw):
            storage.kv_write("continent_edges", kept, account=account)
            logger.info(f"session {session_id}: purged {len(raw) - len(kept)} dangling continent edge(s)")
    except Exception as e:  # 清理是删除的附带收益，不许让它拖垮主流程
        logger.warning(f"purge dangling continent_edges failed: {e}")


def _delete_session_sync(paths, account, session_id, msgs_path) -> None:
    """T241：DELETE /api/sessions/{id} 的整套磁盘活儿，整体在 to_thread 里跑。

    顺序语义不能动（09-23 真机取证）：先清资料、最后删名单——反过来中断会留下
    「名单没了、资料还在」的孤岛；探索网快照（data/kv/<sid>.json 整文件）必须清，
    残留会被回填脚本当提取料把已删会话的知识点重新入库（孤岛的「复活」通道）。
    全链在同一个工作线程里串行执行，先后次序与旧版逐句跑一致；_JSON_LOCK 是
    threading.RLock 跨线程照常串行，墓碑登记与名单删除仍同锁同刻。快照抛异常
    ＝中止删除（500），语义不变。

    553：全链再收进同一把 _JSON_LOCK（T233「mutate＋空判＋unlink 整段持锁」的
    删除链整编版）——修前三步（capture 读消息 → unlink 毁消息 → 墓碑登记）之间
    无锁跨越：并发 POST /messages 的合并落在 capture 之后 unlink 之前会被 unlink
    销毁且不在快照里；落在 unlink 之后登记之前则墓碑闸门还没生效，新消息落盘成
    孤儿文件（回收站恢复的整写还会把它盖掉）。收进临界区后，POST 的合并（msgs
    updater 同持 _JSON_LOCK）要么整体赶在 capture 前（进快照、可恢复），要么排队
    到登记之后（闸门如实拒收），两个竞窗都消失。锁内全是纯本地 JSON 操作与文件
    unlink（RLock 同线程再入安全，无线程派生/等待），持锁时长＝删除本身耗时。"""
    # 回收站（2026-10-07）：动手毁数据前先整体快照进站——「防误删」的前提是删了
    # 还能回来，宁可报错不可丢数据。保留天数为 0（回收站关闭）时 capture 返回
    # False，走原删除链路。
    with storage._JSON_LOCK:
        trash.capture_session(paths, session_id, messages_path=msgs_path)
        # 526：整条删除的独占知识登记墓碑（updater 内回调＝同持 _JSON_LOCK）——兄弟
        # 标签页残留副本推回被 POST 闸门拒收；回收站恢复随回写条目除名（trash 恢复链）
        _delete_items_by_session(paths.knowledge_path, session_id,
                                 on_removed=lambda ids: trash.knowledge_tombstone_register(paths, ids))
        # 537：整删的独占公式同款登记（回收站恢复随回写除名）
        _delete_items_by_session(paths.formulas_path, session_id,
                                 on_removed=lambda ids: trash.formula_tombstone_register(paths, ids))  # T146: sessionIds 感知删除
        _purge_dangling_continent_edges(session_id, account)
        _delete_socratic_state(session_id, account)
        for stale in (msgs_path, paths.kv_dir / f"{session_id}.json"):
            try:
                if stale.exists():
                    stale.unlink()
            except OSError as e:
                logger.warning(f"delete session: unlink {stale.name} failed: {e}")
        # 可读归档同步清（2026-11-19）：留着就成了「删不掉的第二份历史」，
        # 与回收站口径也不一致（回收站管恢复，归档管可读副本）。
        storage.remove_message_archive(session_id, account)

        def updater(data):
            existed = session_id in data
            data.pop(session_id, None)
            # T271：登记已删墓碑（与名单删除同锁同刻）——此后带删前 updatedAt 的
            # 旧副本（卸载信标/同步竞态）写不回。只登记删除时刻确在名单的 id：
            # 重复删/幻 id 不入登记表，登记表不积垃圾
            if existed:
                trash.tombstone_register(paths, [session_id])
            return data

        _mutate_json(paths.sessions_path, updater)


@router.delete("/api/sessions/{session_id}")
async def api_delete_session(session_id: str, request: Request = None):
    payload = {}
    account = _account_id(request, payload)
    paths = _account_paths(request, payload)
    try:
        msgs_path = _get_messages_path(session_id, account)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session id")
    # 滚动摘要的失效边界必须先于一切 await（S1 红线「失效任务零请求」在单删链的
    # 落法，test_s1_alias_task_invalidated[delete-queued] 钉死）：先在循环线程上
    # 作废该会话排队的摘要任务，再把整套慢 IO 离线程——线程切换的空窗里，排队
    # 任务没有抢跑发请求的机会。mem 族文件小，这一步留在循环线程是刻意的；
    # 失败中止，不能留下旧上下文却报清除成功。它先于快照跑是无损重排：快照捕的
    # 是 session/messages/knowledge/formulas/kv，不含 mem 键。
    context._delete_rolling_memory(session_id, account)
    # T241：快照＋资料清理×2＋断桥＋苏格拉底状态＋消息/KV unlink＋名单表重写
    # 原来逐句压在事件循环线程上，删大会话期间全服务请求停摆；整体收拢进
    # _delete_session_sync 离线程，顺序契约在其 docstring 里钉死。
    await asyncio.to_thread(_delete_session_sync, paths, account, session_id, msgs_path)
    return {"ok": True}


@router.delete("/api/sessions")
async def api_clear_all_sessions(request: Request = None):
    paths = _account_paths(request)
    account = paths.account
    # 回收站：逐会话快照后再清空；任一快照失败即中止（500），一条都不会被删。
    # capture 保持同步：它的 await 点会让排队中的滚动摘要任务赶在下方代次
    # bump 前抢跑发请求（S1 失效保护拍板「失效任务一个请求都不发」，实测被
    # test_s1_alias_task_invalidated 逮住）；删除块的等待点已落在 bump 之后。
    try:
        trash.capture_all(paths)
    except Exception as e:
        logger.warning(f"clear all: trash capture failed, abort: {e}")
        raise HTTPException(status_code=500, detail="回收站快照失败，已中止清空，请稍后重试")
    context._clear_all_rolling_memory(account)  # 先失效在途摘要任务（代次 bump），必须先于一切 await

    # T524：墓碑登记与清空写 {} 收进同一 _mutate_json 临界区（updater 内持锁
    # 先取名单再登记、再置空）——修前「锁外读名单快照→登记→{} 抹盘」之间，
    # 并发 POST 新建的会话会被 {} 抹掉且不在登记表（兄弟标签页同步回写还能
    # 复活）。收进临界区后，新建要么赶在本次持锁前落盘（在 data 里→随名单
    # 一并登记后被清）、要么排队到 {} 写盘之后（落在空表上→存活），
    # 「被抹掉的 id 必已登记」不再有例外。与 POST/PUT/单删各路由「墓碑闸门/
    # 登记进 updater」同一口径，也是 trash.tombstone_register docstring 写明
    # 的调用契约。登记失败（异常穿出 updater，名单原样未写）照样中止：500，
    # 消息/知识等一个都不动。
    def _register_and_wipe_sessions():
        def updater(data):
            trash.tombstone_register(paths, list(data.keys()))
            return {}

        _mutate_json(paths.sessions_path, updater, default={})

    try:
        await asyncio.to_thread(_register_and_wipe_sessions)  # T201：名单重写离线程
    except Exception as e:
        logger.warning(f"clear all: tombstone register failed, abort: {e}")
        raise HTTPException(status_code=500, detail="删除登记失败，已中止清空，请稍后重试")

    def _clear_all_io():
        # 557：unlink 逐文件 try/OSError，对齐单删链口径（_delete_session_sync 同款
        # 容错）——修前任何一个文件被占用（Windows）或权限异常都会让整段 500，留下
        # 「名单已抹＋墓碑已登记 / 资料 half 未动」的半清态：名单写接口闸门拒收、
        # 重试也收敛不了。容错后清理是 best-effort：单文件失败只告警，删除语义
        # （名单空＋墓碑在）不变，漏网文件成为无引用的孤儿，与单删链同款容忍。
        def _unlink_quiet(f) -> None:
            try:
                f.unlink()
            except OSError as e:
                logger.warning(f"clear all: unlink {f.name} failed: {e}")

        for f in paths.messages_dir.glob("*.json"):
            _unlink_quiet(f)
        # 526/537：知识/公式整库清空与墓碑登记收进同一 _mutate_json 临界区
        # （T524 会话侧同款纪律）——单删链随删登记（见 _delete_session_sync），
        # 这条清空链漏了：空登记表下兄弟标签页 15 秒同步的全量推送在 POST
        # 闸门/残留自愈上全部放行，手动知识条目（sessionId 空，孤儿闸门放行）
        # 与公式（无孤儿闸门）整库复活
        def _wipe_knowledge(data):
            trash.knowledge_tombstone_register(paths, list(data.keys()))
            return {}

        def _wipe_formulas(data):
            trash.formula_tombstone_register(paths, list(data.keys()))
            return {}

        _mutate_json(paths.knowledge_path, _wipe_knowledge, default={})
        _mutate_json(paths.formulas_path, _wipe_formulas, default={})
        _write_json(paths.kv_path, {})
        for directory in (paths.kv_dir, paths.kv_meta_dir):
            if directory.exists():
                for f in directory.glob("*.json"):
                    _unlink_quiet(f)

    await asyncio.to_thread(_clear_all_io)  # T201：批量写/删文件不压事件循环
    return {"ok": True}


@router.get("/api/sessions/deleted-ids")
async def api_deleted_session_ids(request: Request = None):
    """已删会话墓碑登记表（T271，id→删除毫秒时刻）。前端 15 秒同步轮询它清
    本地残留（删除竞态写回的名单条目、兄弟标签页删掉的画布）——复活防线的
    客户端半边；服务端写闸门见 POST/PUT /api/sessions 的墓碑拒收。"""
    paths = _account_paths(request)
    return {"deleted": trash.tombstone_read(paths)}


# ====== 回收站 API（2026-10-07：防误删——删除的会话在保留期内可整体恢复） ======
# 捕获/恢复/清除的规则与拍板见 server/trash.py 模块注释；item id 即会话 id。
# 只读查阅态：GET 放行（读站内列表无害），POST/DELETE 被 _readonly_browse_gate
# 与前端 fetch 包装双层拦——回收站写操作无需额外白名单。

@router.get("/api/trash")
async def api_trash_list(request: Request = None):
    paths = _account_paths(request)
    return {
        "items": trash.list_items(paths),
        "retentionDays": trash.retention_days(paths.account),
        # 已删账号的墓碑（2026-10-07 删账号回收站化）：全局一处不分账号，
        # 任何账号的面板都能看到本机全部可恢复账号
        "deletedAccounts": trash.list_account_tombstones(),
    }


@router.post("/api/trash/settings")
async def api_trash_settings(request: Request):
    payload = await _parse_json_object(request)
    paths = _account_paths(request, payload)
    try:
        days = trash.set_retention_days(paths.account, payload.get("days"))
    except (TypeError, ValueError) as e:
        raise HTTPException(status_code=400, detail=f"保留天数需为 0–365 的整数（{e}）")
    return {"ok": True, "retentionDays": days}


# 账号墓碑的恢复/彻底删除。字面段 accounts 与 {item_id} 参数段形状不同
# （/api/trash/accounts/<stone> 是两段），与下方条目路由无匹配歧义。
@router.post("/api/trash/accounts/{stone_id}/restore")
async def api_trash_account_restore(stone_id: str):
    try:
        account = trash.restore_account_tombstone(stone_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="回收站里没有这个已删账号")
    except trash.TrashConflictError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"ok": True, "id": account}


@router.delete("/api/trash/accounts/{stone_id}")
async def api_trash_account_purge(stone_id: str):
    try:
        trash.purge_account_tombstone(stone_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="回收站里没有这个已删账号")
    return {"ok": True}


@router.post("/api/trash/{item_id}/restore")
async def api_trash_restore(item_id: str, request: Request = None):
    paths = _account_paths(request)
    try:
        sid = trash.restore_item(paths, item_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="回收站里没有这个条目")
    except trash.TrashConflictError as e:
        raise HTTPException(status_code=409, detail=str(e))
    # 恢复带回消息文件时重建可读归档（删除/清空都会清归档，恢复不能只回一半）
    try:
        restored_path = _get_messages_path(sid, paths.account)
        if restored_path.exists():
            storage.write_message_archive(sid, _read_json(restored_path, []), paths.account)
    except (ValueError, OSError) as e:
        logger.warning(f"trash restore: rebuild archive for {sid} failed: {e}")
    return {"ok": True, "sessionId": sid}


@router.delete("/api/trash/{item_id}")
async def api_trash_purge(item_id: str, request: Request = None):
    paths = _account_paths(request)
    try:
        trash.purge_item(paths, item_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="回收站里没有这个条目")
    return {"ok": True}


@router.delete("/api/trash")
async def api_trash_empty(request: Request = None):
    paths = _account_paths(request)
    return {"ok": True, "purged": trash.empty_trash(paths)}



# ====== 消息管理 API ======
@router.post("/api/sessions/messages-batch")
async def api_get_messages_batch(request: Request):
    """一次读取多个会话的消息，供前端启动/定时同步使用，避免 N 次串行请求。"""
    payload = await _parse_json_object(request)

    raw_ids = payload.get("session_ids") or payload.get("ids") or []
    if isinstance(raw_ids, str):
        raw_ids = [raw_ids]
    session_ids = []
    for raw_sid in raw_ids:
        sid = str(raw_sid).strip()
        # 与 _get_messages_path 的白名单一致，防止批量接口被用来做路径穿越
        if storage._SESSION_ID_RE.match(sid):
            session_ids.append(sid)
        if len(session_ids) >= 500:
            break

    account = _account_id(request, payload)

    def _read_batch():
        # T201：批量读最多 500 个消息文件，挪 to_thread 跑，不再压在事件循环
        # 上卡流式回复下发（_read_json_cached 自带 RLock，线程安全）
        result = {}
        for sid in session_ids:
            msgs = _read_json_cached(_get_messages_path(sid, account), [])
            result[sid] = msgs if isinstance(msgs, list) else []
        return result

    return {"messages": await asyncio.to_thread(_read_batch)}


_GRAPH_STATS_CACHE_LOCK = threading.Lock()
_GRAPH_STATS_CACHE: dict = {}
_GRAPH_STATS_CACHE_MAX = 1024


@router.post("/api/sessions/graph-stats")
async def api_get_graph_stats(request: Request):
    """一次读取多个会话的图状态内容量（customNodes/connections/nodes 计数），
    供前端 15 秒同步判定「空画布」徽标。图状态按需加载（只切进画布拉一次
    graph:<sid>），没在本机加载过的画布本地没有图状态键——不拿服务端口径就会
    把「有内容但未加载」的画布误判为空（2026-10-13 用户实踩）。只回数量不回
    内容，响应体积与一张图的大小脱钩。"""
    payload = await _parse_json_object(request)

    raw_ids = payload.get("session_ids") or payload.get("ids") or []
    if isinstance(raw_ids, str):
        raw_ids = [raw_ids]
    session_ids = []
    for raw_sid in raw_ids:
        sid = str(raw_sid).strip()
        # 与 messages-batch 同一把白名单，防止批量接口被用来做路径穿越
        if storage._SESSION_ID_RE.match(sid):
            session_ids.append(sid)
        if len(session_ids) >= 500:
            break

    account = _account_id(request, payload)

    def _read_batch():
        result = {}
        for sid in session_ids:
            key = "graph:" + sid
            target_path = storage._kv_target_path(key, account)
            fp = None
            cache_k = None
            if target_path is not None:
                try:
                    st = target_path.stat()
                    fp = (st.st_mtime_ns, st.st_size)
                    cache_k = str(target_path)
                except OSError:
                    fp = None
            if fp is not None and cache_k is not None:
                with _GRAPH_STATS_CACHE_LOCK:
                    hit = _GRAPH_STATS_CACHE.get(cache_k)
                    if hit and hit[0] == fp:
                        result[sid] = hit[1]
                        continue
            try:
                state = storage.kv_read(key, None, account)
            except Exception:
                state = None
            if not isinstance(state, dict):
                state = {}

            def _count(field):
                value = state.get(field)
                return len(value) if isinstance(value, list) else 0

            stats = {
                "custom": _count("customNodes"),
                "connections": _count("connections"),
                "nodes": _count("nodes"),
            }
            if fp is not None and cache_k is not None:
                with _GRAPH_STATS_CACHE_LOCK:
                    if len(_GRAPH_STATS_CACHE) >= _GRAPH_STATS_CACHE_MAX:
                        _GRAPH_STATS_CACHE.clear()
                    _GRAPH_STATS_CACHE[cache_k] = (fp, stats)
            result[sid] = stats
        return result

    return {"stats": await asyncio.to_thread(_read_batch)}


@router.get("/api/sessions/{session_id}/messages")
async def api_get_messages(session_id: str, request: Request = None):
    try:
        path = _get_messages_path(session_id, _account_id(request))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session id")
    # T241：与 GET /api/sessions 同型——_read_json_cached 的 stat 持全局锁，离线程
    return await asyncio.to_thread(_read_json_cached, path, [])


@router.post("/api/sessions/{session_id}/messages")
async def api_save_messages(session_id: str, request: Request, response: Response):
    try:
        payload = await request.json()
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid JSON")

    if not isinstance(payload, (list, dict)):
        # 合法 JSON 标量体（"x"/123/null）request.json() 不抛，下面的 .get
        # 却是裸 AttributeError 500——400 拒收（knowledge_routes items 同款口径）
        raise HTTPException(status_code=400,
                            detail="'messages' must be a list or an object with a 'messages' list")
    messages = payload if isinstance(payload, list) else payload.get("messages", [])
    if isinstance(messages, list):
        # 530 写入上限：单次推送条数硬顶（单个画布的合法历史远小于此，失控推送才
        # 会撞——整单 413 拒，不让失控批量进合并器）；单条正文超长截断（消息保存
        # 是同步热路径，拒绝会卡死整条保存链；助手长答/画布节点正文合法量级远
        # 小于上限，截断语义沿 543「截断」先例）
        if len(messages) > _MESSAGES_COUNT_MAX:
            raise HTTPException(status_code=413,
                                detail=f"单次消息推送 {len(messages)} 条超过上限 "
                                       f"{_MESSAGES_COUNT_MAX} 条，拒绝写入")
        for msg in messages:
            if isinstance(msg, dict):
                content = msg.get("content")
                if isinstance(content, str) and len(content) > _MESSAGE_CONTENT_MAX_CHARS:
                    msg["content"] = content[:_MESSAGE_CONTENT_MAX_CHARS]
            if isinstance(msg, dict) and msg.get("role") == "assistant" and not str(msg.get("summary") or "").strip():
                try:
                    msg["summary"] = _graph_message_summary(msg)
                except Exception:
                    pass
            # 前缀缓存拍板（2026-09-25 三代窗）：详摘要在落盘时出生定形，读取侧
            # 只用不改（旧数据缺字段由 context.summary_detail 现算兜底）。
            if isinstance(msg, dict) and msg.get("role") == "assistant" and not str(msg.get("summary_detail") or "").strip():
                try:
                    msg["summary_detail"] = context.summary_detail(msg)
                except Exception:
                    pass
    account = _account_id(request, payload)
    try:
        msgs_path = _get_messages_path(session_id, account)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session id")

    tombstoned_msgs = False
    wrote_msgs = False
    # stored＝服务端此刻是否握有「这次推上来的这份内容」。written 只说「本轮写没写」，
    # 无增量（合并后与现有逐字相同）时 written=False 但 stored=True；前端据此决定
    # 要不要记「已推送」签名（T203 稳态零推送）——2026-11-19 修的正是把 stored=False
    # 的 200 也当成功，导致缺口会话的本地副本被签名挡住、再也不重推。
    stored_msgs = False

    def msgs_updater(existing):
        nonlocal tombstoned_msgs, wrote_msgs, stored_msgs
        # T271 墓碑闸门：已删会话的消息推送静默不落盘（不建孤儿消息文件）。
        # 与删除登记同持全局 _JSON_LOCK，无竞窗；响应仍 ok（信标/同步调用方
        # 只看 resp.ok，静默跳过防重试风暴）。
        if session_id in trash.tombstone_read(accounts.resolve_paths(account)):
            tombstoned_msgs = True
            return None
        # 逐条合并（按 timestamp 身份，与前端 _mergeMessageLists 同口径）：
        # 两边各自独有的消息都保留、字段互补——取代旧「消息更多的一方取胜」
        # （旧规则在两边各有一些消息时会把少的一边独有的整份丢掉）。
        # 空列表同样不许写：它是本地读档失败/竞态的表现（合法清空走 DELETE
        # 路由），空列表清空服务端唯一副本（09-20 修复，不许回退）。
        if not isinstance(existing, list):
            wrote_msgs = True
            stored_msgs = bool(messages)
            return messages
        if not messages:
            return None
        merged = merge_message_lists(existing, messages)
        if merged == existing:
            stored_msgs = True
            return None  # 没有任何新东西：不写盘
        wrote_msgs = True
        stored_msgs = True
        return merged

    # T201：读并+合并+写盘挪 to_thread，长会话保存不再卡流式下发
    # （storage._JSON_LOCK 是 threading.RLock，跨线程照常串行，语义不变）
    final_msgs = await asyncio.to_thread(_mutate_json, msgs_path, msgs_updater, default=[])
    # 可读归档（2026-11-19）：每次真切写就把整份历史刷到 data/history/<账号>/。
    # 写失败只告警——消息本体已落盘，归档是派生副本，不许反过来让保存失败。
    if not tombstoned_msgs and wrote_msgs and isinstance(final_msgs, list) and final_msgs:
        try:
            await asyncio.to_thread(storage.write_message_archive, session_id, final_msgs, account)
        except Exception as e:  # noqa: BLE001 - 归档失败不影响保存语义
            logger.warning(f"message archive failed ({session_id}): {e}")
    # T356：written＝这轮真落盘了没有。200 从此不等于「已存」——空推送/无增量/
    # 墓碑窗口都如实回报，调用方与日志能看出「推送了但没写」这件事。
    # stored 走响应头而不是响应体：body 形状是 test_review_stage1_http 钉死的
    # 契约（{'ok','count','written'} 逐键相等），2026-11-19 加字段当场把契约测试打红。
    # 头对旧客户端透明，前端 _postToServer 只在消息保存这条链上读它。
    response.headers["X-Phy-Stored"] = "1" if stored_msgs else "0"
    if tombstoned_msgs:
        return {"ok": True, "count": 0, "tombstoned": True, "written": False}
    return {"ok": True, "count": len(messages), "written": wrote_msgs}


@router.delete("/api/sessions/{session_id}/messages")
async def api_clear_messages(session_id: str, request: Request = None):
    account = _account_id(request)
    paths = _account_paths(request)
    try:
        msgs_path = _get_messages_path(session_id, account)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid session id")
    # 回收站（T182）：动手毁数据前先快照进站；快照抛异常＝中止清空（500），与
    # 删除画布同一纪律。清空后画布条目本身保留，故捕 kind=messages（真正会被
    # 抹掉的数据，不含 session.json）；保留天数 0＝回收站关闭，走原清空链路。
    # 捕获点必须早于前端的 graph/quiz 清理（session.js clearChat 已同步重排）。
    # 554：整条清空链收进同一把 _JSON_LOCK（与 553 单删链同款纪律）——修前
    # 「capture 读消息 → unlink → 写 []」与并发 POST /messages 的持锁合并各自
    # 为政：POST 在锁内读到旧全量后放锁，清空的 unlink＋[] 整写插进来，POST
    # 再把基于旧全量的合并写回＝清空被推翻（消息复活）；反过来 [] 后写＝并发
    # 推上的新消息蒸发且不在快照里。收进临界区后二者串行：POST 要么整体赶在
    # capture 前（进快照、可恢复），要么排在清空之后（合并落在 [] 上＝存活），
    # 「清空后并发推上的消息不丢」成立。锁内全为纯本地 JSON 操作（RLock 同线程
    # 再入安全），持锁时长＝清空本身耗时。
    def _do_clear():
        with storage._JSON_LOCK:
            trash.capture_cleared_messages(paths, session_id, messages_path=msgs_path)
            # 清消息同样清滚动摘要并推进删除代次（阶段1 S1：复用会话 ID 不得吃旧记忆）
            context._delete_rolling_memory(session_id, account)
            if msgs_path.exists():
                msgs_path.unlink()
            _write_json(msgs_path, [])
            # 526：清空消息连带删掉的独占知识同样登记墓碑（口径与整删一致，见上）
            _delete_items_by_session(paths.knowledge_path, session_id,
                                     on_removed=lambda ids: trash.knowledge_tombstone_register(paths, ids))
            # 537：整删的独占公式同款登记（回收站恢复随回写除名）
            _delete_items_by_session(paths.formulas_path, session_id,
                                     on_removed=lambda ids: trash.formula_tombstone_register(paths, ids))  # T146: sessionIds 感知删除
            _purge_dangling_continent_edges(session_id, account)
            _delete_socratic_state(session_id, account)
            # 清空消息＝用户主动抹掉内容，可读归档跟着清（同一份数据不许留后门）
            storage.remove_message_archive(session_id, account)

    await asyncio.to_thread(_do_clear)
    return {"ok": True}

# ====== 键值存储 API ======
# 读写经 storage.kv_* 拆分路由：graph:<sid>/harness_history:<sid> 等会话级键
# 落到 data/kv/<sid>.json（保存单会话不再全量重写主文件），全局键走主文件。
@router.get("/api/kv/{key}")
async def api_get_kv(key: str, request: Request = None):
    acct = _account_id(request)
    val = await asyncio.to_thread(storage.kv_read, key, None, acct)
    return {"key": key, "value": val}


@router.post("/api/kv/{key}")
async def api_set_kv(key: str, request: Request):
    payload = await _parse_json_object(request)
    account = _account_id(request, payload)
    # 530 写入上限：单值序列化体积先查后写（2b33a40「542 ingest 先查限后解码」同款
    # 口径）——任何落点 8MB 硬顶；回落主文件的键 512KB 拦截（8× 64KB 警戒线，这个
    # 量级该补拆分路由而非落主文件，T223 守卫的拦截化）。超限 413 带一句可读错误。
    value = payload.get("value", "")
    value_bytes = _json_serialized_size(value)
    if value_bytes > _KV_VALUE_MAX_BYTES:
        raise HTTPException(status_code=413,
                            detail=f"kv value 过大（≈{value_bytes // 1024}KB > "
                                   f"{_KV_VALUE_MAX_BYTES // 1024}KB），拒绝写入")
    if value_bytes > _KV_MAIN_VALUE_BLOCK_BYTES and storage._kv_target_path(key, account) is None:
        raise HTTPException(status_code=413,
                            detail=f"全局键 {key} 单值 ≈{value_bytes // 1024}KB 超过主文件"
                                   f"承载上限（{_KV_MAIN_VALUE_BLOCK_BYTES // 1024}KB）——"
                                   f"重键应走拆分路由（_KV_SOLO_KEYS/_KV_FAMILY_PREFIXES）或精简")
    # 已知整表键（529）：服务端锁内合并，双设备并发整表提交不再互相抹掉。老客户端
    # 整值照发照落（它的整值只是合并的其中一方）。读—合并—写整段收进 kv_mutate
    # 同一临界区（T525 同款纪律）；合并出岔子退回整值照存（graph_merge 同款兜底）。
    # 与现值无差时不写盘（T202 短路口径）。响应形状保持 {"ok": True}（冻结契约口径）。
    merger = _KV_VALUE_MERGERS.get(key)
    if merger is not None and "value" in payload:
        old_value = storage.kv_read(key, account=account)  # 隐式画像差分基线（锁外读，最坏少计/多计一次事件）

        def _merge_updater(current):
            try:
                merged = merger(current, payload.get("value"))
            except Exception as e:  # noqa: BLE001 - 合并出岔子不该让保存失败
                logger.warning(f"kv value merge failed for {key}, storing as-is: {e}")
                merged = payload.get("value")
            return None if merged == current else merged

        merged = storage.kv_mutate(key, _merge_updater, account=account)
        # 隐式画像：测验/苏格拉底作答统计差分改在合并结果上做——双设备各自作答的
        # 记录已在服务端现值里时 delta≤0 自然不重复计事件（旧口径对 raw payload
        # 差分，另一设备先同步过的答案会被重复计入）
        if key == profile.QUIZ_STATS_KEY:
            _device_id = str(payload.get("device_id") or "")
            if _device_id:
                try:
                    _events = profile.quiz_stats_events(old_value, merged)
                    if _events:
                        profile.record_implicit_event(_device_id, _events, account=account)
                except Exception as e:
                    logger.warning(f"Quiz stats implicit diff failed: {e}")
        return {"ok": True}
    # 画布图状态（T360）：带 graph_merge 的保存走节点级三方合并，防旧设备/旧标签页
    # 整图覆盖抹掉另一台设备刚生成的节点内容。规则见 server/graph_merge.py。
    # 读—合并—写整段收进 kv_mutate 同一临界区（T525）：原先 kv_read 在锁外读现值、
    # 合并后再 kv_write 整键覆盖，两段之间线程写者（to_thread 落盘）插队保存同键时，
    # 其更新会被这份基于旧现值算出的合并结果抹掉（「中间无 await」挡不住线程写者）。
    if key.startswith("graph:") and isinstance(payload.get("graph_merge"), dict) and isinstance(payload.get("value"), dict):
        merge_info = payload["graph_merge"]
        value = payload["value"]
        did_merge = False

        def _merge_updater(current):
            nonlocal did_merge
            try:
                merged, did_merge = graph_merge.merge_graph_states(
                    current,
                    value,
                    merge_info.get("base_node_sigs"),
                )
            except Exception as e:
                # 合并出岔子不该让保存失败：退回整份照存（旧口径），并留日志
                logger.warning(f"Graph state merge failed, storing as-is: {e}")
                merged, did_merge = value, False
            return merged

        merged = storage.kv_mutate(key, _merge_updater, account=account)
        return {"ok": True, "merged": did_merge, "updatedAt": merged.get("updatedAt") if isinstance(merged, dict) else None}
    storage.kv_write(key, value, account=account)
    return {"ok": True}


@router.delete("/api/kv/{key}")
async def api_delete_kv(key: str, request: Request = None):
    storage.kv_delete(key, account=_account_id(request))
    return {"ok": True}


# ====== 前端全局错误上报（T378，2026-10-23）======
# utils.js 的全局异常兜底（window.onerror / unhandledrejection）POST 到这里：
# 字段白名单＋长度截断后写一条 WARNING 进服务端日志（logs/server-<端口>.log，
# 随 5MB 轮转），不落任何持久存储、无回读。本地单机应用不做鉴权；客户端已限流
# （同错 30s 一次、单页最多 10 条），这里不再重复设闸。产物坐标（src/line/col）
# 用 scripts/decode_client_error.mjs 解回源文件行号。

_CLIENT_LOG_TEXT_FIELDS = (("kind", 40), ("msg", 500), ("src", 200), ("stack", 2000),
                           ("v", 40), ("href", 200), ("ua", 200))


@router.post("/api/log")
async def api_client_log(request: Request):
    payload = await _parse_json_object(request)  # 非法 JSON / 非 object → 400
    entry = {}
    for name, cap in _CLIENT_LOG_TEXT_FIELDS:
        raw = payload.get(name)
        if raw is not None:
            entry[name] = str(raw)[:cap]
    for name in ("line", "col"):
        raw = payload.get(name)
        if raw is not None:
            try:
                entry[name] = int(raw)
            except (TypeError, ValueError):
                continue
    logger.warning("[client-js] %s", json.dumps(entry, ensure_ascii=False))
    return {"ok": True}
