"""安全与稳定性审查修复回归测试。

覆盖本次代码审查修复的核心项：
- 上传文件响应安全头与 MIME 白名单（防存储型 XSS）
- 跨站写请求 CSRF 防护（Origin / Sec-Fetch-Site / Content-Type）
- validate_model_target 的 SSRF 链路本地拦截、IPv6 解析与 env_key fail-closed
- Harness API 非 dict JSON 防 500、retries 钳制、json_utils 边界修复
- Harness 确定性撤销（多节点同批删除先恢复节点再连边、remove_edge 保留 custom）
- Workshop tool_calls 清洗与 semantic 缓存键安全限流
"""

import base64
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))

from tests.route_test_base import RouteTestBase
from server import llm_common
from harness import api as harness_api
from harness import core as harness_core
from harness import json_utils as harness_json
from harness import semantic as harness_semantic
from harness import workshop_agent


class TestSecurityAndStabilityFixes(RouteTestBase):
    def test_input_file_blocks_inline_html_and_svg_xss(self):
        html_b64 = base64.b64encode(b"<html><script>alert(1)</script></html>").decode()
        resp = self.client.post(
            "/api/input/ingest",
            json={"fileName": "evil.html", "contentBase64": html_b64},
        )
        self.assertEqual(resp.status_code, 200)
        fid = resp.json()["fileId"]
        file_resp = self.client.get(f"/api/input/files/{fid}")
        self.assertEqual(file_resp.status_code, 200)
        self.assertEqual(file_resp.headers.get("content-type"), "application/octet-stream")
        self.assertIn("attachment", file_resp.headers.get("content-disposition", ""))
        self.assertEqual(file_resp.headers.get("x-content-type-options"), "nosniff")
        self.assertIn("sandbox", file_resp.headers.get("content-security-policy", ""))

    def test_csrf_gate_blocks_cross_site_and_text_plain(self):
        r1 = self.client.post(
            "/api/kv/test_csrf",
            json={"value": "1"},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(r1.status_code, 403)

        r2 = self.client.post(
            "/api/kv/test_csrf",
            json={"value": "1"},
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(r2.status_code, 403)

        r3 = self.client.post(
            "/api/kv/test_csrf",
            content=b'{"value": "1"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(r3.status_code, 415)

        r4 = self.client.post(
            "/api/kv/test_csrf",
            json={"value": "ok"},
            headers={"Origin": "http://127.0.0.1:5050"},
        )
        self.assertEqual(r4.status_code, 200)

    def test_validate_model_target_ssrf_ipv6_and_fail_closed(self):
        with self.assertRaises(ValueError):
            llm_common.validate_model_target("custom", "http://169.254.169.254/latest/meta-data", False)
        with self.assertRaises(ValueError):
            llm_common.validate_model_target("custom", "https://169.254.169.254/latest/meta-data", False)
        # IPv4-mapped IPv6 form of the metadata address must be blocked too
        with self.assertRaises(ValueError):
            llm_common.validate_model_target("custom", "http://[::ffff:169.254.169.254]/v1", False)
        # IPv6 localhost without port must parse cleanly
        self.assertEqual(
            llm_common.validate_model_target("custom", "http://[::1]/v1", False),
            "http://[::1]/v1",
        )
        # Unknown provider with env_key_used=True must fail closed
        with self.assertRaises(ValueError):
            llm_common.validate_model_target("unknown_alias", "https://evil.example/v1", True)

    def test_harness_non_dict_json_returns_400(self):
        r = self.client.post(
            "/api/harness/graph/resolve",
            content=b"[]",
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(r.status_code, 400)
        self.assertEqual(harness_api._clamp_retries(999), 4)
        self.assertEqual(harness_api._clamp_retries(-5), 0)

    def test_json_utils_string_commas_trailing_backslash_and_fences(self):
        # Trailing comma inside string value must NOT be stripped
        raw = '{"latex": "f(x, } )", "ok": true,}'
        parsed = harness_json.extract_json(raw)
        self.assertEqual(parsed, {"latex": "f(x, } )", "ok": True})

        # Truncated string ending with dangling backslash
        repaired = harness_json.repair_json('{"formula": "\\\\frac{1}{2}\\')
        self.assertIsInstance(repaired, dict)
        self.assertIn("formula", repaired)

        # Non-JSON fence before ```json fence
        multi = "```text\nnot json {oops}\n```\n```json\n{\"focus_node_ids\": [\"n1\"]}\n```"
        self.assertEqual(harness_json.extract_json(multi), {"focus_node_ids": ["n1"]})

    def test_undo_multi_node_delete_and_remove_edge_custom(self):
        before = {
            "nodes": [
                {"id": "n1", "kind": "human_note", "label": "A", "content": "a"},
                {"id": "n2", "kind": "human_note", "label": "B", "content": "b"},
            ],
            "edges": [
                {"from": "n1", "to": "n2", "fromPort": "out-0", "toPort": "in-0", "custom": False},
            ],
        }
        ops = [
            {"op": "delete_node", "id": "n1", "reason": "r"},
            {"op": "delete_node", "id": "n2", "reason": "r"},
        ]
        inv = harness_core.build_inverse_ops(before, ops)
        op_names = [o["op"] for o in inv]
        # All restore_node ops must precede add_edge ops
        last_restore = max(i for i, n in enumerate(op_names) if n == "restore_node")
        first_edge = min(i for i, n in enumerate(op_names) if n == "add_edge")
        self.assertLess(last_restore, first_edge)
        self.assertEqual(op_names.count("add_edge"), 1)
        # Apply inverse onto empty snapshot -> must succeed with zero errors
        res = harness_core.build_next_snapshot({"nodes": [], "edges": []}, inv)
        self.assertEqual(res["errors"], [])
        self.assertEqual(len(res["next_snapshot"]["nodes"]), 2)
        self.assertEqual(len(res["next_snapshot"]["edges"]), 1)

        # remove_edge inverse preserves custom=False
        inv_edge = harness_core.build_inverse_ops(
            before,
            [{"op": "remove_edge", "edge_key": "n1:out-0->n2:in-0", "reason": "r"}],
        )
        self.assertEqual(inv_edge[0].get("custom"), False)

    def test_workshop_tool_calls_sanitized_and_semantic_bucket_bounded(self):
        msgs = workshop_agent.sanitize_workshop_messages([
            {"role": "assistant", "content": "hi", "tool_calls": []},
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [{"id": "c1", "function": {"name": "get_recipe", "arguments": "x" * 20000}}],
            },
        ])
        self.assertNotIn("tool_calls", msgs[0])
        self.assertEqual(len(msgs[1]["tool_calls"][0]["function"]["arguments"]), 16000)

        # Invalid account key falls back to default
        b = harness_semantic._bucket("../../../evil")
        self.assertIs(b, harness_semantic._INDEX_CACHE["default"])


if __name__ == "__main__":
    unittest.main()
