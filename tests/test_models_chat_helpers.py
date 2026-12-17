"""验证 models_routes 中自 api_models_chat 抽出的纯函数（请求路由规范化 + 上游 body 构建）。"""

import sys
import unittest
from pathlib import Path

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from server import models_routes  # noqa: E402
from server.config import STRICT_MODULE_MAX_TOKENS  # noqa: E402


class ModelsChatHelpersTest(unittest.TestCase):
    def test_normalize_routing_fields_supports_camel_and_snake(self):
        out = models_routes._normalize_chat_routing_fields({
            "sessionBucket": "quiz-main",
            "branchId": "b1",
            "branchType": "extend",
            "sourceModule": "math",
            "parentId": "p1",
            "graphPath": [{"id": "n1", "label": "牛顿第二定律"}],
            "workflowContext": {"target": {"kind": "module", "module": "learn"}},
        })
        self.assertEqual(out["session_bucket"], "quiz-main")
        self.assertEqual(out["branch_id"], "b1")
        self.assertEqual(out["branch_type"], "extend")
        self.assertEqual(out["source_module"], "math")
        self.assertEqual(out["parent_id"], "p1")
        self.assertEqual(len(out["graph_path"]), 1)
        self.assertEqual(out["workflow_context"]["target"]["module"], "learn")

    def test_normalize_routing_fields_rejects_bad_graph_path(self):
        with self.assertRaises(HTTPException) as ctx1:
            models_routes._normalize_chat_routing_fields({"graph_path": "not-a-list"})
        self.assertEqual(ctx1.exception.status_code, 400)

        with self.assertRaises(HTTPException) as ctx2:
            models_routes._normalize_chat_routing_fields({"graph_path": ["bad-item"]})
        self.assertEqual(ctx2.exception.status_code, 400)

    def test_build_upstream_chat_body_strict_module_defaults_and_floor(self):
        body, thinking = models_routes._build_upstream_chat_body(
            provider="openai",
            model_name="o3-mini",
            messages=[{"role": "user", "content": "hi"}],
            stream=True,
            payload={"thinking": "high"},
            workflow_context={"target": {"kind": "module", "module": "socratic"}},
            source_module="",
            branch_type="",
        )
        self.assertEqual(body["max_tokens"], STRICT_MODULE_MAX_TOKENS)
        self.assertEqual(body["stream_options"], {"include_usage": True})
        self.assertEqual(body.get("reasoning_effort"), "low")
        self.assertEqual(thinking, {"reasoning_effort": "low"})

    def test_build_upstream_chat_body_rejects_non_int_max_tokens(self):
        with self.assertRaises(HTTPException) as ctx:
            models_routes._build_upstream_chat_body(
                provider="deepseek",
                model_name="deepseek-chat",
                messages=[{"role": "user", "content": "hi"}],
                stream=False,
                payload={"max_tokens": "abc"},
                workflow_context={},
                source_module="",
                branch_type="",
            )
        self.assertEqual(ctx.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
