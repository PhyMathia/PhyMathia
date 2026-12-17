"""验证 storage._read_json_cached 的 OrderedDict LRU 淘汰与命中刷新行为。"""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from server import storage  # noqa: E402


class StorageLruCacheTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)
        storage._JSON_READ_CACHE.clear()

    def tearDown(self):
        storage._JSON_READ_CACHE.clear()
        self._tmp.cleanup()

    def _make_json(self, name: str, payload: dict) -> Path:
        p = self.tmp_dir / name
        storage._write_json(p, payload)
        return p

    def test_lru_evicts_least_recently_used_not_whole_cache(self):
        p1 = self._make_json("a.json", {"id": 1})
        p2 = self._make_json("b.json", {"id": 2})
        p3 = self._make_json("c.json", {"id": 3})
        p4 = self._make_json("d.json", {"id": 4})

        with patch.object(storage, "_JSON_READ_CACHE_MAX", 3):
            self.assertEqual(storage._read_json_cached(p1), {"id": 1})
            self.assertEqual(storage._read_json_cached(p2), {"id": 2})
            self.assertEqual(storage._read_json_cached(p3), {"id": 3})
            # 命中 p1 刷新其热度，此时最久未用的是 p2
            self.assertEqual(storage._read_json_cached(p1), {"id": 1})
            # 写入第 4 项时只淘汰 p2，p1 与 p3 仍在缓存中
            self.assertEqual(storage._read_json_cached(p4), {"id": 4})

            keys = list(storage._JSON_READ_CACHE.keys())
            self.assertEqual(len(keys), 3)
            self.assertNotIn(str(p2), keys)
            self.assertIn(str(p1), keys)
            self.assertIn(str(p3), keys)
            self.assertIn(str(p4), keys)

    def test_write_invalidates_cached_entry(self):
        p = self._make_json("x.json", {"v": 1})
        self.assertEqual(storage._read_json_cached(p), {"v": 1})
        self.assertIn(str(p), storage._JSON_READ_CACHE)
        storage._write_json(p, {"v": 2})
        self.assertNotIn(str(p), storage._JSON_READ_CACHE)
        self.assertEqual(storage._read_json_cached(p), {"v": 2})


if __name__ == "__main__":
    unittest.main()
