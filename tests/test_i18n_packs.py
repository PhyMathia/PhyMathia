"""界面多语言包契约（2026-12-17 i18n）。

界面翻译包是纯数据（``src/static/i18n/languages.json`` + ``<code>.json``），
以后加语言只加 JSON 不改代码。这里守住三件事：
1. 清单与翻译包结构合法、无重复 key、占位符与 key 对得上；
2. 清单里声明的翻译包文件真实存在且位于 static/i18n 下；
3. 静态路由放行 ``.json``，浏览器能取到清单与英文包。
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from fastapi.testclient import TestClient  # noqa: E402

import main as main_mod  # noqa: E402
from server.config import STATIC_DIR, STATIC_EXTENSIONS  # noqa: E402

I18N_DIR = ROOT / "src" / "static" / "i18n"
LANG_CODE_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
PLACEHOLDER_RE = re.compile(r"\{\s*([A-Za-z0-9_]+)\s*\}")


def _load_json_no_dupes(path: Path):
    def hook(pairs):
        obj = {}
        for k, v in pairs:
            if k in obj:
                raise AssertionError(f"{path.name} 存在重复 JSON 键：{k!r}")
            obj[k] = v
        return obj
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=hook)


def _manifest():
    return _load_json_no_dupes(I18N_DIR / "languages.json")


def test_language_manifest_structure():
    data = _manifest()
    assert data.get("default") == "zh-CN"
    langs = data.get("languages")
    assert isinstance(langs, list) and langs
    codes = []
    for item in langs:
        assert isinstance(item, dict)
        code = item.get("code")
        assert isinstance(code, str) and LANG_CODE_RE.fullmatch(code), f"非法语言码：{code!r}"
        assert code not in codes, f"语言码重复：{code}"
        codes.append(code)
        assert isinstance(item.get("label"), str) and item["label"].strip()
        assert isinstance(item.get("htmlLang"), str) and item["htmlLang"].strip()
        if code != data["default"]:
            file_name = item.get("file")
            assert isinstance(file_name, str) and file_name.endswith(".json")
            assert "/" not in file_name and "\\" not in file_name and ".." not in file_name
            assert (I18N_DIR / file_name).is_file(), f"翻译包缺失：{file_name}"
    assert "zh-CN" in codes
    assert "en" in codes


def test_language_packs_are_valid():
    data = _manifest()
    default = data["default"]
    for item in data["languages"]:
        code = item["code"]
        if code == default:
            continue
        path = I18N_DIR / item["file"]
        pack = _load_json_no_dupes(path)
        assert pack.get("code") == code, f"{path.name} 的 code 与清单不一致"
        assert pack.get("htmlLang") == item["htmlLang"], f"{path.name} 的 htmlLang 与清单不一致"
        strings = pack.get("strings")
        assert isinstance(strings, dict) and strings, f"{path.name} 缺 strings"
        for key, val in strings.items():
            assert isinstance(key, str) and key.strip(), f"{path.name} 有空 key"
            assert key == re.sub(r"\s+", " ", key).strip(), f"{path.name} key 未规范化：{key!r}"
            assert isinstance(val, str) and val.strip(), f"{path.name} 有空译文：{key!r}"
            key_ph = PLACEHOLDER_RE.findall(key)
            val_ph = PLACEHOLDER_RE.findall(val)
            for ph in val_ph:
                assert ph in key_ph or ph.isdigit(), (
                    f"{path.name} 译文占位符 {{{ph}}} 不在 key 中：{key!r} -> {val!r}"
                )
            for ph in key_ph:
                assert ph in val_ph, (
                    f"{path.name} 译文漏了占位符 {{{ph}}}：{key!r} -> {val!r}"
                )


def test_static_route_serves_language_files():
    assert ".json" in STATIC_EXTENSIONS
    client = TestClient(main_mod.app, base_url="http://127.0.0.1")
    for rel in ("i18n/languages.json", "i18n/en.json"):
        assert (STATIC_DIR / rel).is_file()
        resp = client.get("/" + rel)
        assert resp.status_code == 200
        assert resp.headers.get("cache-control") == "no-cache"
        body = resp.json()
        if rel.endswith("languages.json"):
            assert body["default"] == "zh-CN"
        else:
            assert body["code"] == "en"
    # 静态通道只放行白名单扩展名，未登记/不存在文件仍 404
    assert client.get("/i18n/nope.json").status_code == 404
