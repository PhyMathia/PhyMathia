"""T96 会话事件日志（pi 式 JSONL）回归：harness/events.py + /graph 事件端点。

覆盖：
- review（非流式 / 流式 / 空快照早退 / 无 session_id）落事件与 roundtrips 内容；
- apply_report / undo_report / graph/events 的快照剥离、types 过滤、event_id 精确取；
- feedback 双写（feedback json + 会话事件）与非法 phi_session_id 的降级；
  归因三件套（device_id/model/operations，T109）与溢出归档；SSE 进度队列有界（T108）；
- 坏 JSONL 行的跳过与 seq 稳定性；journal 截长；usage 条目的 session_id/event_id；
- resolve 端点的 endpoint='resolve' 事件；
- apply_report 的 recipes_before（T101）：合法 list 落盘/列表剥离/event_id 带出，
  形状不对与超上限不落字段。

事件目录用 harness.events.set_events_dir 注入 tmp（api.py 按名导入 append/read，
函数体动态读 events 模块全局，注入对路由路径同样生效）；feedback 的 DATA_DIR
monkeypatch 到 tmp，绝不写真实日志。
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from harness import api as api_mod
from harness import events as events_mod
from harness import review as review_mod
from harness.api import router

SID = "phi_test_events"

MODEL = {
    "provider": "openai",  # openai 支持 json_mode，走的正是 mode=json 主路径
    "model": "test-model",
    "base_url": "http://127.0.0.1:1/v1",
    "api_key": "k",
}

SNAPSHOT = {
    "version": 1,
    "nodes": [{"id": "A", "kind": "human_note", "label": "导数",
               "content": "瞬时变化率", "formula": "f'(x)"}],
    "edges": [],
}

GEN_OPS = [
    {"op": "create_node", "temp_id": "cn1", "kind": "human_note",
     "label": "导数的应用", "content": "切线斜率", "reason": "补充应用"},
    {"op": "add_edge", "from": "A", "to": "cn1", "relation": "延伸", "reason": "连接新节点"},
]


def _review_content(summary: str = "测试摘要", ops=None) -> str:
    return json.dumps({"summary": summary, "operations": ops or []}, ensure_ascii=False)


def review_payload(**overrides) -> dict:
    payload = {
        "session_id": SID,
        "instruction": "请在图上补充一个导数的应用节点",
        "phase": "normal",
        "mode": "json",
        "self_check": "off",
        "retries": 0,
        "snapshot": SNAPSHOT,
        "model": MODEL,
    }
    payload.update(overrides)
    return payload


def install_stub(monkeypatch, content: str, deltas=None) -> list:
    """monkeypatch harness.review._call_model，返回调用记录（进参）。"""
    calls: list = []

    async def fake_call(messages, model, max_tokens, tools=None,
                        tool_choice=None, json_mode=False, on_delta=None):
        calls.append({
            "messages": messages,
            "model": model,
            "max_tokens": max_tokens,
            "tools": tools,
            "tool_choice": tool_choice,
            "json_mode": json_mode,
        })
        if on_delta is not None and deltas:
            for chunk in deltas:
                on_delta(chunk)
        return {"content": content, "tool_calls": []}

    monkeypatch.setattr(review_mod, "_call_model", fake_call)
    return calls


@pytest.fixture()
def events_dir(tmp_path, monkeypatch):
    target = tmp_path / "harness_events"
    monkeypatch.setattr(events_mod, "_EVENTS_DIR", target)
    return target


@pytest.fixture()
def client(events_dir):
    app = FastAPI()
    app.include_router(router, prefix="/api/harness")
    with TestClient(app) as test_client:
        yield test_client


# ---- 1. 非流式 review：完整往返落盘 ----


def test_review_nonstream_logs_full_roundtrip(client, events_dir, monkeypatch):
    calls = install_stub(monkeypatch, _review_content("测试摘要：补充节点", GEN_OPS))

    response = client.post("/api/harness/graph/review", json=review_payload())
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "ok", result
    assert result["event_id"]
    assert any(op["op"] == "create_node" for op in result["operations"]), result
    assert len(calls) == 1

    events = events_mod.read_events(SID)
    assert len(events) == 1
    evt = events[0]
    assert evt["type"] == "review"
    assert evt["endpoint"] == "review"
    assert evt["id"] == result["event_id"]
    assert evt["session_id"] == SID
    assert evt["instruction"] == review_payload()["instruction"]
    assert evt["phase"] == "normal"
    assert evt["summary"] == result["summary"]
    assert evt["operations"] == result["operations"]
    assert evt["status"] == result["status"]
    assert evt["model"]["provider"] == "openai"
    assert evt["model"]["model"] == "test-model"
    assert evt["stream"] is False

    roundtrips = evt["roundtrips"]
    assert len(roundtrips) == 1
    rt = roundtrips[0]
    assert rt["stage"] == "generate"
    assert rt["attempt"] == 0
    roles = [m["role"] for m in rt["messages"]]
    assert roles == ["system", "user"]
    assert all(str(m["content"]).strip() for m in rt["messages"])
    assert "测试摘要" in rt["raw"]["content"]


# ---- 2. 无 session_id：event_id 照发，不落盘 ----


def test_review_without_session_id_returns_event_id_but_no_file(client, events_dir, monkeypatch):
    install_stub(monkeypatch, _review_content("匿名摘要", GEN_OPS))
    payload = review_payload()
    payload.pop("session_id")

    response = client.post("/api/harness/graph/review", json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "ok"
    assert result["event_id"]

    assert events_mod.read_events(SID) == []
    assert not events_dir.exists() or list(events_dir.glob("*.jsonl")) == []


# ---- 3. 空快照早退：不调模型也落事件（roundtrips=[]） ----


def test_review_empty_snapshot_early_exit_still_logs_event(client, events_dir, monkeypatch):
    async def boom(*args, **kwargs):
        raise AssertionError("空快照早退不应调用模型")

    monkeypatch.setattr(review_mod, "_call_model", boom)

    payload = review_payload(
        instruction="看看这张图",
        snapshot={"version": 1, "nodes": [], "edges": []},
    )
    response = client.post("/api/harness/graph/review", json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "no_ops"
    assert result["event_id"]

    events = events_mod.read_events(SID)
    assert len(events) == 1
    evt = events[0]
    assert evt["type"] == "review"
    assert evt["id"] == result["event_id"]
    assert evt["status"] == "no_ops"
    assert evt["model_calls"] == 0
    assert evt["roundtrips"] == []
    assert "快照为空" in evt["summary"]


# ---- 4. SSE 流式 review：result 帧带 event_id 且事件已落盘 ----


def test_review_stream_logs_event(client, events_dir, monkeypatch):
    install_stub(monkeypatch, _review_content("流式摘要", GEN_OPS), deltas=["正在", "生成"])

    result = None
    saw_delta = False
    with client.stream("POST", "/api/harness/graph/review",
                       json=review_payload(stream=True)) as response:
        assert response.status_code == 200
        for line in response.iter_lines():
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            if not line.startswith("data: "):
                continue
            item = json.loads(line[len("data: "):])
            if item.get("type") == "delta":
                saw_delta = True
            if item.get("type") == "result":
                result = item["data"]

    assert result is not None and result["event_id"], result
    assert saw_delta
    events = events_mod.read_events(SID)
    assert len(events) == 1
    evt = events[0]
    assert evt["type"] == "review" and evt["id"] == result["event_id"]
    assert evt["stream"] is True
    assert evt["roundtrips"][0]["stage"] == "generate"


# ---- 5. apply_report：快照剥离 / event_id 精确取 / types 过滤 ----


def test_apply_report_events_snapshot_stripping_and_filters(client, events_dir):
    before1 = json.loads(json.dumps(SNAPSHOT))
    before2 = {"version": 1, "nodes": [{"id": "B", "kind": "human_note", "label": "积分"}], "edges": []}

    r1 = client.post("/api/harness/graph/apply_report", json={
        "session_id": SID, "event_id": "evt_review_1",
        "applied_ops": [GEN_OPS[0]], "before_snapshot": before1,
        "mode": "all", "summary": "第一批",
    })
    assert r1.status_code == 200, r1.text
    first_id = r1.json()["event_id"]
    assert first_id

    r2 = client.post("/api/harness/graph/apply_report", json={
        "session_id": SID, "applied_ops": [GEN_OPS[1]],
        "before_snapshot": before2, "mode": "manual",
    })
    assert r2.status_code == 200, r2.text
    second_id = r2.json()["event_id"]
    assert second_id != first_id

    # 同会话再塞一条 review 事件：验证 types 过滤确实按 type 分流
    events_mod.append_event(SID, {"id": "evt_review_manual", "type": "review", "session_id": SID})

    listed = client.get("/api/harness/graph/events",
                        params={"session_id": SID, "types": "applied"})
    assert listed.status_code == 200
    events = listed.json()["events"]
    assert [e["type"] for e in events] == ["applied", "applied"]
    assert [e["id"] for e in events] == [first_id, second_id]
    assert [e["seq"] for e in events] == [1, 2]
    for evt in events:
        assert "before_snapshot" not in evt  # 列表默认剥快照，只要元信息
    assert events[0]["event_id"] == "evt_review_1"
    assert events[0]["mode"] == "all" and events[0]["summary"] == "第一批"
    assert events[0]["ops_count"] == 1 and events[0]["applied_ops"] == [GEN_OPS[0]]

    one = client.get("/api/harness/graph/events",
                     params={"session_id": SID, "event_id": first_id})
    assert one.status_code == 200
    single = one.json()["events"]
    assert len(single) == 1
    assert single[0]["id"] == first_id
    assert single[0]["before_snapshot"] == before1  # event_id 精确取隐含带快照

    with_snap = client.get("/api/harness/graph/events",
                           params={"session_id": SID, "types": "applied", "include_snapshot": "1"})
    listed_snaps = with_snap.json()["events"]
    assert len(listed_snaps) == 2
    assert listed_snaps[0]["before_snapshot"] == before1
    assert listed_snaps[1]["before_snapshot"] == before2

    # types 不含 review：applied 过滤里没有那条手工塞的 review 事件
    assert all(e["type"] != "review" for e in events)
    all_types = client.get("/api/harness/graph/events", params={"session_id": SID}).json()["events"]
    assert [e["type"] for e in all_types] == ["applied", "applied", "review"]


# ---- 6. 非法 session_id / seq 一律 400 ----


def test_invalid_session_and_seq_return_400(client):
    bad = client.post("/api/harness/graph/apply_report", json={
        "session_id": "../evil", "applied_ops": []})
    assert bad.status_code == 400
    assert bad.json()["status"] == "error"

    missing_sid = client.post("/api/harness/graph/undo_report", json={"undone_from_seq": 1})
    assert missing_sid.status_code == 400

    no_seq = client.post("/api/harness/graph/undo_report", json={"session_id": SID})
    assert no_seq.status_code == 400
    assert no_seq.json()["status"] == "error"

    zero_seq = client.post("/api/harness/graph/undo_report",
                           json={"session_id": SID, "undone_from_seq": 0})
    assert zero_seq.status_code == 400

    text_seq = client.post("/api/harness/graph/undo_report",
                           json={"session_id": SID, "undone_from_seq": "abc"})
    assert text_seq.status_code == 400

    no_session = client.get("/api/harness/graph/events")
    assert no_session.status_code == 400

    evil_session = client.get("/api/harness/graph/events", params={"session_id": "../evil"})
    assert evil_session.status_code == 400


# ---- 7. undo_report：事件落盘且 undone_from_seq 正确 ----


def test_undo_report_logs_event_with_undone_from_seq(client, events_dir):
    response = client.post("/api/harness/graph/undo_report", json={
        "session_id": SID, "undone_from_seq": 2, "note": "回滚到第一批之前"})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "ok" and result["event_id"]

    events = events_mod.read_events(SID)
    assert len(events) == 1
    evt = events[0]
    assert evt["type"] == "undo"
    assert evt["id"] == result["event_id"]
    assert evt["undone_from_seq"] == 2
    assert evt["note"] == "回滚到第一批之前"

    listed = client.get("/api/harness/graph/events",
                        params={"session_id": SID, "types": "undo"}).json()["events"]
    assert len(listed) == 1 and listed[0]["undone_from_seq"] == 2


# ---- 8. feedback：json 双字段 + 会话事件；非法 phi_session_id 降级 ----


def test_feedback_writes_json_and_session_event(client, events_dir, tmp_path, monkeypatch):
    import src.server.config as server_config

    data_dir = tmp_path / "data"
    monkeypatch.setattr(server_config, "DATA_DIR", data_dir)

    response = client.post("/api/harness/graph/feedback", json={
        "kind": "bad", "instruction": "补充节点", "summary": "不对", "ops_count": 1,
        "phase": "normal", "note": "多画了一个节点",
        "event_id": "evt_review_x", "phi_session_id": "phi_feedback_1",
        # T109 归因三件套：dict 形状的 model、设备号、操作明细（22 条截前 20）
        "model": {"provider": "openai", "model": "test-model"},
        "device_id": "dev_abc123",
        "operations": [{"op": f"op{i}"} for i in range(22)],
    })
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "ok"

    items = json.loads((data_dir / "harness_feedback.json").read_text(encoding="utf-8"))
    assert len(items) == 1
    assert items[0]["event_id"] == "evt_review_x"
    assert items[0]["phi_session_id"] == "phi_feedback_1"
    # T109：模型名（dict 形状取 model 键）/设备号落条目；操作明细截前 20 条
    assert items[0]["model"] == "test-model"
    assert items[0]["device_id"] == "dev_abc123"
    assert len(items[0]["operations"]) == 20
    assert items[0]["operations"][0] == {"op": "op0"}

    feed_events = events_mod.read_events("phi_feedback_1")
    assert len(feed_events) == 1
    evt = feed_events[0]
    assert evt["type"] == "feedback"
    assert evt["event_id"] == "evt_review_x"
    assert evt["kind"] == "bad"
    assert evt["note"] == "多画了一个节点"
    assert evt["model"] == "test-model"

    # phi_session_id 非法：feedback json 照记（200），但会话事件不落盘；
    # model 裸字符串形状也接受（旧客户端/直调）
    response2 = client.post("/api/harness/graph/feedback", json={
        "kind": "bad", "note": "第二个", "event_id": "evt_review_y",
        "phi_session_id": "../evil", "model": "bare-model",
    })
    assert response2.status_code == 200
    items2 = json.loads((data_dir / "harness_feedback.json").read_text(encoding="utf-8"))
    assert len(items2) == 2
    assert items2[1]["phi_session_id"] == "../evil"
    assert items2[1]["model"] == "bare-model"
    assert events_mod.read_events("../evil") == []
    assert [p.name for p in events_dir.glob("*.jsonl")] == ["phi_feedback_1.jsonl"]


# ---- 8b. feedback 溢出归档（T109）：超上限不再静默丢弃 ----


def test_feedback_overflow_archives_instead_of_discarding(client, events_dir, tmp_path, monkeypatch):
    import src.server.config as server_config

    data_dir = tmp_path / "data"
    monkeypatch.setattr(server_config, "DATA_DIR", data_dir)
    monkeypatch.setattr(api_mod, "_FEEDBACK_MAX", 2)

    response = None
    for i in range(3):
        response = client.post("/api/harness/graph/feedback", json={
            "kind": "bad", "note": f"第{i}条", "phi_session_id": "../evil",
        })
        assert response.status_code == 200
    body = response.json()
    assert body["count"] == 2 and body["archived"] == 1

    items = json.loads((data_dir / "harness_feedback.json").read_text(encoding="utf-8"))
    assert [it["note"] for it in items] == ["第1条", "第2条"]
    archive_path = data_dir / "harness_feedback.archive.jsonl"
    lines = archive_path.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    assert json.loads(lines[0])["note"] == "第0条"


# ---- 8b-1. 坏反馈文件不吞历史（496）：BOM/半截 JSON → 备份＋归档＋留痕 ----


def _write_bad_feedback(data_dir, raw: bytes):
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "harness_feedback.json").write_bytes(raw)


def test_feedback_corrupt_file_bom_rescues_history(client, tmp_path, monkeypatch, caplog):
    """BOM 前缀的合法历史文件：救回 3 条进归档，坏文件改名备份，留 warning。"""
    import logging
    import src.server.config as server_config

    data_dir = tmp_path / "data"
    monkeypatch.setattr(server_config, "DATA_DIR", data_dir)
    history = [
        {"ts": 1.0, "kind": "good", "note": "历史甲"},
        {"ts": 2.0, "kind": "bad", "note": "历史乙"},
        {"ts": 3.0, "kind": "good", "note": "历史丙"},
    ]
    _write_bad_feedback(data_dir, b"\xef\xbb\xbf" + json.dumps(history, ensure_ascii=False).encode("utf-8"))

    with caplog.at_level(logging.WARNING, logger="harness.api"):
        response = client.post("/api/harness/graph/feedback", json={
            "kind": "bad", "note": "新反馈", "phi_session_id": "../evil",
        })

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "count": 1, "archived": 3}

    # 主文件只剩新条目，重写干净（不再带 BOM）
    items = json.loads((data_dir / "harness_feedback.json").read_text(encoding="utf-8"))
    assert [it["note"] for it in items] == ["新反馈"]

    # 救回的 3 条按行进归档，格式不变（每行一条 JSON）
    lines = (data_dir / "harness_feedback.archive.jsonl").read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["note"] for line in lines] == ["历史甲", "历史乙", "历史丙"]

    # 坏文件原文改名备份，字节完全一致（一字未改）
    backups = list(data_dir.glob("harness_feedback.corrupt-*.json"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == b"\xef\xbb\xbf" + json.dumps(history, ensure_ascii=False).encode("utf-8")

    # logger.warning 留痕
    assert any("反馈文件读/解码失败" in rec.message for rec in caplog.records)


def test_feedback_corrupt_file_truncated_archives_raw(client, tmp_path, monkeypatch, caplog):
    """半截 JSON 救不出条目：原文包成一条 JSON 进归档，备份＋留痕。"""
    import logging
    import src.server.config as server_config

    data_dir = tmp_path / "data"
    monkeypatch.setattr(server_config, "DATA_DIR", data_dir)
    raw = '[{"note": "半截历史甲"}, {"note": "半截历史乙"'
    _write_bad_feedback(data_dir, raw.encode("utf-8"))

    with caplog.at_level(logging.WARNING, logger="harness.api"):
        response = client.post("/api/harness/graph/feedback", json={"kind": "bad", "note": "新反馈"})

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok" and body["count"] == 1 and body["archived"] == 1

    # 归档仍是一行一条 JSON；原文被完整保留在 raw 字段里
    lines = (data_dir / "harness_feedback.archive.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    record = json.loads(lines[0])
    assert record["_corrupt"] is True
    assert record["raw"] == raw

    assert len(list(data_dir.glob("harness_feedback.corrupt-*.json"))) == 1
    assert any("反馈文件读/解码失败" in rec.message for rec in caplog.records)


def test_feedback_write_is_atomic(client, tmp_path, monkeypatch):
    """落盘走临时文件 + os.replace，而非直接 write_text 覆盖主文件。"""
    import src.server.config as server_config

    data_dir = tmp_path / "data"
    monkeypatch.setattr(server_config, "DATA_DIR", data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)

    replaced = []
    real_replace = api_mod.os.replace

    def _spy_replace(src, dst):
        replaced.append((Path(src), Path(dst)))
        return real_replace(src, dst)

    monkeypatch.setattr(api_mod.os, "replace", _spy_replace)
    response = client.post("/api/harness/graph/feedback", json={"kind": "good", "note": "原子落盘"})
    assert response.status_code == 200
    assert len(json.loads((data_dir / "harness_feedback.json").read_text(encoding="utf-8"))) == 1

    # 主文件确由同名目录下的临时文件经 os.replace 原子就位，且 tmp 不残留
    assert len(replaced) == 1
    src, dst = replaced[0]
    assert dst == data_dir / "harness_feedback.json"
    assert src.parent == data_dir and src.name.startswith(".harness_feedback.json.") and src.name.endswith(".tmp")
    assert not src.exists()
    assert list(data_dir.glob(".*.tmp")) == []


# ---- 8c. SSE 进度队列有界（T108）：进度风暴不堆积，result 永不丢 ----


def test_review_stream_progress_queue_bounded(client, events_dir, monkeypatch):
    install_stub(monkeypatch, _review_content("有界摘要"), deltas=["δ"] * 1500)

    result = None
    delta_count = 0
    with client.stream("POST", "/api/harness/graph/review",
                       json=review_payload(stream=True)) as response:
        assert response.status_code == 200
        for line in response.iter_lines():
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            if not line.startswith("data: "):
                continue
            item = json.loads(line[len("data: "):])
            if item.get("type") == "delta":
                delta_count += 1
            if item.get("type") == "result":
                result = item["data"]

    # 单生产者一次性发 1500 条 delta：消费端收到的 delta 数被队列上限封顶
    # （丢最旧），而 result 完整到达且内容无损
    assert 0 < delta_count <= api_mod._SSE_QUEUE_MAX
    assert result is not None and result["summary"] == "有界摘要"


# ---- 9. 坏 JSONL 行：跳过不挤占 seq ----


def test_bad_jsonl_line_skipped_and_seq_stays_line_number(events_dir):
    path = events_dir / "phi_badline.jsonl"
    events_dir.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join([
        json.dumps({"id": "e1", "type": "applied"}),
        "{not json",
        json.dumps({"id": "e2", "type": "undo"}),
    ]) + "\n", encoding="utf-8")

    got = events_mod.read_events("phi_badline")
    assert [(e["id"], e["seq"]) for e in got] == [("e1", 1), ("e2", 3)]

    events_mod.append_event("phi_badline", {"id": "e3", "type": "feedback"})
    got = events_mod.read_events("phi_badline")
    assert [(e["id"], e["seq"]) for e in got] == [("e1", 1), ("e2", 3), ("e3", 4)]


# ---- 10. journal 截长：>30000 字符的模型原话截断并打标 ----


def test_journal_truncates_long_model_output(client, events_dir, monkeypatch):
    long_content = json.dumps({"summary": "长" * 31000, "operations": []}, ensure_ascii=False)
    assert len(long_content) > 30000
    install_stub(monkeypatch, long_content)

    response = client.post("/api/harness/graph/review",
                           json=review_payload(instruction="看看这张图有没有问题"))
    assert response.status_code == 200, response.text

    evt = events_mod.read_events(SID)[0]
    raw = evt["roundtrips"][0]["raw"]
    assert len(raw["content"]) <= 30000
    assert raw["content_truncated"] is True


# ---- 11. usage 条目：session_id + event_id 关联 ----


def test_usage_entry_carries_session_and_event_id(client, monkeypatch):
    install_stub(monkeypatch, _review_content("用量摘要", GEN_OPS))
    captured: list = []
    monkeypatch.setattr(api_mod, "_log_usage", lambda entry: captured.append(entry))

    response = client.post("/api/harness/graph/review", json=review_payload())
    assert response.status_code == 200, response.text
    result = response.json()

    assert len(captured) == 1
    entry = captured[0]
    assert entry["endpoint"] == "review"
    assert entry["session_id"] == SID
    assert entry["event_id"]
    assert entry["event_id"] == result["event_id"]
    # 步骤 5：成功请求不带错误小类
    assert entry["error_kind"] == ""


def test_usage_entry_carries_error_kind():
    """步骤 5：错误小类进 usage（auth/model_unavailable/timeout/parse...）。"""
    def row(status, reason=""):
        result = {"status": status, "phase": "normal"}
        if reason:
            result["errors"] = [{"reason": reason}]
        return api_mod._usage_entry({"snapshot": {}}, result, 0.0, "review")

    assert row("error", "上游返回 401: invalid api key")["error_kind"] == "auth"
    assert row("error", "上游返回 503: service unavailable")["error_kind"] == "model_unavailable"
    assert row("error", "请求超时：read timeout")["error_kind"] == "timeout"
    assert row("error", "Unknown provider 'x' and no base_url provided")["error_kind"] == "model_config"
    assert row("parse_error")["error_kind"] == "parse"
    assert row("no_ops")["error_kind"] == ""


def test_review_timeout_caps_wait_and_logs_error_kind(client, monkeypatch):
    """步骤 5：单次 review 超 180s 上限即停，返回可重试的人话错误。"""
    async def hang(**kwargs):
        await asyncio.sleep(5)

    monkeypatch.setattr(api_mod, "review_graph", hang)
    monkeypatch.setattr(api_mod, "REVIEW_TIMEOUT_SECONDS", 0.05)
    captured: list = []
    monkeypatch.setattr(api_mod, "_log_usage", lambda entry: captured.append(entry))

    response = client.post("/api/harness/graph/review", json=review_payload())
    assert response.status_code == 502, response.text
    reason = response.json()["errors"][0]["reason"]
    assert "已停止" in reason and "180" in reason, reason
    assert captured and captured[0]["status"] == "error"
    assert captured[0]["error_kind"] == "timeout"


def test_review_stream_timeout_returns_error_result(client, monkeypatch):
    """流式通道同样受硬上限约束：超时以 result 事件带内下发，连接不悬挂。"""
    async def hang(**kwargs):
        await asyncio.sleep(5)

    monkeypatch.setattr(api_mod, "review_graph", hang)
    monkeypatch.setattr(api_mod, "REVIEW_TIMEOUT_SECONDS", 0.05)

    result = None
    with client.stream("POST", "/api/harness/graph/review",
                       json=review_payload(stream=True)) as response:
        assert response.status_code == 200
        for line in response.iter_lines():
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            if not line.startswith("data: "):
                continue
            item = json.loads(line[len("data: "):])
            if item.get("type") == "result":
                result = item["data"]

    assert result is not None and result["status"] == "error", result
    assert "已停止" in result["errors"][0]["reason"]


def test_resolve_timeout_returns_502(client, monkeypatch):
    """resolve 小步骤单独 60s 上限，超时不拖住后面的 review。"""
    async def hang(**kwargs):
        await asyncio.sleep(5)

    monkeypatch.setattr(api_mod, "resolve_focus", hang)
    monkeypatch.setattr(api_mod, "RESOLVE_TIMEOUT_SECONDS", 0.05)
    captured: list = []
    monkeypatch.setattr(api_mod, "_log_usage", lambda entry: captured.append(entry))

    response = client.post("/api/harness/graph/resolve", json={
        "session_id": SID,
        "instruction": "把 A 和 B 连起来",
        "snapshot": SNAPSHOT,
        "model": MODEL,
    })
    assert response.status_code == 502, response.text
    assert "已停止" in response.json()["errors"][0]["reason"]
    assert captured and captured[0]["error_kind"] == "timeout"


def test_no_ops_result_carries_view_scope_and_usage_reason(client, monkeypatch):
    """步骤 2（2026-12-11 计划）：零操作结果要有可读原因与查看范围，usage 落原因。"""
    install_stub(monkeypatch, _review_content("", []))
    captured: list = []
    monkeypatch.setattr(api_mod, "_log_usage", lambda entry: captured.append(entry))

    response = client.post("/api/harness/graph/review",
                           json=review_payload(instruction="整理一下这张图"))
    assert response.status_code == 200, response.text
    result = response.json()

    assert result["status"] == "no_ops"
    assert "已检查全图 1 个节点" in result["summary"]
    assert "选中后重发" in result["summary"]
    assert result["view_scope"] == {"nodes": 1, "focus_count": 0}
    assert result["no_ops_reason"] == result["summary"][:200]
    assert len(captured) == 1
    assert captured[0]["no_ops_reason"] == result["summary"][:200]


# ---- 12. resolve 端点：endpoint='resolve' 的 review 型事件 ----


def test_resolve_logs_event_with_endpoint_resolve(client, events_dir, monkeypatch):
    content = json.dumps({
        "focus_node_ids": ["A"], "ambiguous": False, "question": "", "candidates": [],
    }, ensure_ascii=False)
    install_stub(monkeypatch, content)

    response = client.post("/api/harness/graph/resolve", json={
        "session_id": SID,
        "instruction": "帮我定位跟求导有关的节点",
        "snapshot": SNAPSHOT,
        "model": MODEL,
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "ok"
    assert result["focus_node_ids"] == ["A"]
    assert result["event_id"]

    events = events_mod.read_events(SID)
    assert len(events) == 1
    evt = events[0]
    assert evt["type"] == "review"
    assert evt["endpoint"] == "resolve"
    assert evt["id"] == result["event_id"]
    assert evt["roundtrips"] == []


# ---- 事件模块自身：sid 白名单 / id 形态 / limit 截尾 / types 过滤 ----


def test_valid_session_id_and_append_guard(events_dir):
    assert events_mod.valid_session_id("phi_abc-123")
    assert events_mod.valid_session_id("a" * 80)
    assert not events_mod.valid_session_id("")
    assert not events_mod.valid_session_id(None)
    assert not events_mod.valid_session_id("../evil")
    assert not events_mod.valid_session_id("a/b")
    assert not events_mod.valid_session_id("a" * 81)

    assert events_mod.append_event("../evil", {"type": "review"}) is None
    assert not events_dir.exists() or list(events_dir.glob("*.jsonl")) == []

    ids = {events_mod.new_event_id() for _ in range(50)}
    assert len(ids) == 50
    assert all(i.startswith("evt_") for i in ids)


def test_read_events_tail_limit_and_type_filter(events_dir):
    for index in range(5):
        events_mod.append_event(SID, {
            "id": f"evt_{index}",
            "type": "applied" if index % 2 == 0 else "review",
        })

    tail = events_mod.read_events(SID, limit=2)
    assert [e["id"] for e in tail] == ["evt_3", "evt_4"]
    assert [e["seq"] for e in tail] == [4, 5]

    reviews = events_mod.read_events(SID, types=["review"])
    assert [e["id"] for e in reviews] == ["evt_1", "evt_3"]
    assert all(e["type"] == "review" for e in reviews)


# ---- 13. T101 recipes_before：合法 list 落盘 / 列表剥离 / event_id 带出 ----


def test_apply_report_recipes_before_stored_and_stripped(client, events_dir):
    recipes = [{"id": "r1", "name": "泰勒展开", "formulas": ["f(a+h)=f(a)+f'(a)h"]}]
    response = client.post("/api/harness/graph/apply_report", json={
        "session_id": SID, "event_id": "evt_review_r1",
        "applied_ops": [GEN_OPS[0]], "before_snapshot": SNAPSHOT,
        "recipes_before": recipes, "mode": "all", "summary": "带配方库前态的批次",
    })
    assert response.status_code == 200, response.text
    evt_id = response.json()["event_id"]
    assert evt_id

    # 事件文件里确实存了该字段（读原始 JSONL，不经 read_events 的剥字段逻辑）
    raw = [json.loads(line) for line
           in (events_dir / f"{SID}.jsonl").read_text(encoding="utf-8").splitlines()
           if line.strip()]
    assert len(raw) == 1
    assert raw[0]["recipes_before"] == recipes

    # 列表查询（types=applied）：recipes_before 与 before_snapshot 一并剥掉
    listed = client.get("/api/harness/graph/events",
                        params={"session_id": SID, "types": "applied"}).json()["events"]
    assert len(listed) == 1
    assert "recipes_before" not in listed[0]
    assert "before_snapshot" not in listed[0]

    # include_snapshot=1：recipes_before 跟随同一开关带出
    with_snap = client.get("/api/harness/graph/events",
                           params={"session_id": SID, "types": "applied",
                                   "include_snapshot": "1"}).json()["events"]
    assert with_snap[0]["recipes_before"] == recipes
    assert with_snap[0]["before_snapshot"] == SNAPSHOT

    # event_id 精确查询（隐含 include_snapshot）：带出
    one = client.get("/api/harness/graph/events",
                     params={"session_id": SID, "event_id": evt_id}).json()["events"]
    assert len(one) == 1
    assert one[0]["recipes_before"] == recipes
    assert one[0]["before_snapshot"] == SNAPSHOT


# ---- 14. T101 recipes_before：形状不对 / 空 list / 超上限一律不落字段 ----


def test_apply_report_recipes_before_bad_shapes_dropped(client, events_dir):
    for bad in ({"r1": {"name": "泰勒展开"}}, "泰勒展开", None):
        response = client.post("/api/harness/graph/apply_report", json={
            "session_id": SID, "applied_ops": [GEN_OPS[0]], "recipes_before": bad})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "ok"
        evt = events_mod.read_events(SID, event_id=response.json()["event_id"])[0]
        assert "recipes_before" not in evt


def test_apply_report_recipes_before_over_cap_dropped(client, events_dir):
    for bad in ([], [{"id": f"r{i}"} for i in range(201)]):
        response = client.post("/api/harness/graph/apply_report", json={
            "session_id": SID, "applied_ops": [], "recipes_before": bad})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "ok"
        evt = events_mod.read_events(SID, event_id=response.json()["event_id"])[0]
        assert "recipes_before" not in evt


# ---- 15. T127 事件删除：单会话 / 清空全部 / DELETE 路由 ----


def test_delete_events_removes_file(events_dir):
    events_mod.append_event(SID, {"type": "review", "id": "evt_1"})
    assert (events_dir / f"{SID}.jsonl").exists()

    assert events_mod.delete_events(SID) is True
    assert not (events_dir / f"{SID}.jsonl").exists()
    assert events_mod.read_events(SID) == []

    # 再删同一会话：文件已不在，best-effort 返回 False
    assert events_mod.delete_events(SID) is False
    # 白名单拒绝路径穿越
    assert events_mod.delete_events("../evil") is False


def test_delete_all_events_sweeps_only_jsonl(events_dir):
    events_mod.append_event("phi_a", {"type": "review", "id": "evt_a"})
    events_mod.append_event("phi_b", {"type": "applied", "id": "evt_b"})
    (events_dir / "notes.txt").write_text("不是事件文件，别动", encoding="utf-8")

    assert events_mod.delete_all_events() == 2
    assert list(events_dir.glob("*.jsonl")) == []
    assert (events_dir / "notes.txt").exists()


def test_graph_events_delete_route(client, events_dir):
    events_mod.append_event(SID, {"type": "review", "id": "evt_del_1"})
    events_mod.append_event("phi_route_other", {"type": "review", "id": "evt_del_2"})

    # 单会话删除
    single = client.delete("/api/harness/graph/events", params={"session_id": SID})
    assert single.status_code == 200, single.text
    assert single.json()["status"] == "ok"
    assert single.json()["removed"] == 1
    assert events_mod.read_events(SID) == []

    # 非法会话 id → 400
    bad = client.delete("/api/harness/graph/events", params={"session_id": "../bad"})
    assert bad.status_code == 400

    # all=1 清空剩余全部事件文件
    cleared = client.delete("/api/harness/graph/events", params={"all": "1"})
    assert cleared.status_code == 200, cleared.text
    assert "removed" in cleared.json()
    assert cleared.json()["removed"] == 1  # 单会话删除后只剩 phi_route_other
    assert list(events_dir.glob("*.jsonl")) == []


# ---- T209 体量治理：读缓存 + 保行号压缩 ----


def test_read_cache_reflects_appends_and_exact_fetch(events_dir):
    """缓存命中路径下：新 append 可见、seq 仍＝行号、event_id 精确取带重字段。"""
    events_mod.append_event(SID, {"id": "e1", "type": "review", "roundtrips": [{"raw": "模型原话"}]})
    first = events_mod.read_events(SID)
    assert [e["seq"] for e in first] == [1]
    events_mod.append_event(SID, {"id": "e2", "type": "undo"})
    second = events_mod.read_events(SID)
    assert [e["seq"] for e in second] == [1, 2]
    assert second[0]["roundtrips"] == [{"raw": "模型原话"}]
    one = events_mod.read_events(SID, event_id="e1")
    assert one[0]["roundtrips"] == [{"raw": "模型原话"}]
    assert events_mod.read_events(SID, event_id="nope") == []


def test_compaction_leans_old_events_keeps_recent_full_line_count_stable(events_dir, monkeypatch):
    """超软上限触发压缩：行数不变（seq 契约）、最新 12 条 applied／6 条 review 保全量、
    更老的原行减重（before_snapshot/roundtrips 剥掉）、id 与类型保留。"""
    monkeypatch.setattr(events_mod, "_COMPACT_SOFT_BYTES", 2000)
    monkeypatch.setattr(events_mod, "_COMPACT_MIN_INTERVAL", 0.0)
    monkeypatch.setattr(events_mod, "_COMPACT_HARD_BYTES", 10 ** 9)
    big = "x" * 400
    for i in range(30):
        events_mod.append_event(SID, {"id": f"a{i}", "type": "applied",
                                      "before_snapshot": {"nodes": [big]}})
    for i in range(10):
        events_mod.append_event(SID, {"id": f"r{i}", "type": "review",
                                      "roundtrips": [{"raw": big}]})
    events_mod.append_event(SID, {"id": "z", "type": "undo"})
    path = events_mod._session_path(SID)
    assert len(path.read_text(encoding="utf-8").splitlines()) == 41   # 只减重、绝不删行
    evts = {e["id"]: e for e in events_mod.read_events(SID, include_snapshot=True)}
    assert [e["seq"] for e in sorted(evts.values(), key=lambda e: e["seq"])] == list(range(1, 42))
    assert "before_snapshot" in evts["a29"] and "before_snapshot" in evts["a18"]
    assert "before_snapshot" not in evts["a17"]
    assert "roundtrips" in evts["r9"] and "roundtrips" not in evts["r3"]
    assert evts["z"]["type"] == "undo"


def test_compaction_hard_limit_replaces_stale_events_with_pruned_markers(events_dir, monkeypatch):
    """减重后仍超硬上限：最老的非保留事件整行换成等行数 pruned 占位（id 保留），
    保留窗内不动、小事件「换了不省就跳过」。"""
    monkeypatch.setattr(events_mod, "_COMPACT_SOFT_BYTES", 1000)
    monkeypatch.setattr(events_mod, "_COMPACT_MIN_INTERVAL", 0.0)
    monkeypatch.setattr(events_mod, "_COMPACT_HARD_BYTES", 12000)
    fill = "s" * 200
    for i in range(40):
        events_mod.append_event(SID, {"id": f"a{i}", "type": "applied",
                                      "summary": fill,
                                      "before_snapshot": {"nodes": ["x" * 300]}})
    events_mod.append_event(SID, {"id": "z", "type": "undo"})
    path = events_mod._session_path(SID)
    assert len(path.read_text(encoding="utf-8").splitlines()) == 41
    evts = {e["id"]: e for e in events_mod.read_events(SID, include_snapshot=True)}
    assert any(e["type"] == "pruned" for e in evts.values()), "应出现 pruned 占位"
    assert evts["a39"]["type"] == "applied" and "before_snapshot" in evts["a39"]
    assert evts["a28"]["type"] == "applied"       # 保留窗（最新 12 条）不占位
    assert evts["z"]["type"] == "undo"            # 小事件换 marker 不省 → 原样保留
    assert path.stat().st_size <= 12000 + 400
