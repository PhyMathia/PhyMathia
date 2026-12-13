#!/usr/bin/env python3
"""交互可视化语料盘点（模板化第 0 步）

用法：
    python3 scripts/inventory_viz_corpus.py
    python3 scripts/inventory_viz_corpus.py --json

扫三处已有数据：
  1. `data/users/*/kv/sess_*.json` 的 `graph:*` 快照（当前账号真源）
  2. `docs/archive/竞赛材料-2026/参赛材料/phymathia_backup_2026-11-19.json`（11-19 全量导出）
  3. `data/backups/*/*.json` 导入备份里的 `<viz>` 消息

口径：
- **页**按 HTML 内容哈希去重（跨账号、graph_history 快照、重复导入都只算一张）。
- **节点**按 node id 去重，用于失败状态统计；同一节点不同版本不重复计页。
- 大小只算 ```html 围栏内的 HTML 字符数，不把 Markdown 讲解算进去。
- 分类是按标题关键词的粗分，只用于「先做哪几类」排序，不是用户意图分类器。
"""
import argparse
import glob
import hashlib
import json
import re
import statistics
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ARCHIVE = ROOT / "docs" / "archive" / "竞赛材料-2026" / "参赛材料" / "phymathia_backup_2026-11-19.json"


def _html_of(content):
    if not content:
        return ""
    m = re.search(r"```html\s*(.*?)```", content, re.S)
    return m.group(1) if m else content


def _valid_html(html):
    low = html.lower()
    return ("<html" in low or "<body" in low) and "</html>" in low


def _title_of(html):
    m = re.search(r"<title>(.*?)</title>", html, re.S | re.I)
    return re.sub(r"\s+", " ", m.group(1)).strip() if m else ""


def _hash(html):
    return hashlib.sha1(re.sub(r"\s+", " ", html).strip().encode()).hexdigest()[:12]


def _category(title):
    if any(k in title for k in ("RLC", "三相", "漏抗", "旋转磁场")):
        return "电路与相量"
    if any(k in title for k in ("齿轮", "蜗轮", "蜗杆", "曲柄")):
        return "机构与工程动画"
    if any(k in title for k in (
        "简谐", "相空间", "阻尼", "弹簧振子", "弦的张力", "弦上行波", "行波",
        "机械波", "光栅", "干涉", "惠更斯", "折射", "布儒斯特",
    )):
        return "振动与波"
    if any(k in title for k in (
        "正态", "卡方", "均匀", "期望", "大数", "样本", "导数", "卡诺", "奥托",
    )):
        return "函数与数据曲线"
    if any(k in title for k in ("行列式", "线性变换", "积分", "散度", "磁场", "动量")):
        return "几何与矢量"
    if "光钟" in title:
        return "其他（相对论）"
    return "其他"


def _features(html):
    pats = {
        "canvas": r"<canvas",
        "svg": r"<svg",
        "raf": r"requestAnimationFrame",
        "slider": r"type=[\"']range",
        "button": r"<button",
        "three": r"three\.js|THREE\.",
        "3d": r"\b3D\b|z轴|z-axis|perspective",
        "heat": r"heatmap|热力|色阶|colorbar|color scale",
        "field": r"矢量场|电场线|磁感线|力线|vector field|quiver",
        "mathjax": r"MathJax|katex",
        "chartlib": r"plotly|echarts|chart\.js|d3\.",
    }
    return [name for name, pat in pats.items() if re.search(pat, html, re.I)]


def collect():
    pages = {}
    nodes = {}
    seq = 0

    def add(src, sid, node_id, content, status="", track_node=True):
        nonlocal seq
        seq += 1
        html = _html_of(content)
        valid = _valid_html(html)
        if node_id and track_node:
            candidate = {
                "sid": sid,
                "id": node_id,
                "status": status,
                "chars": len(html) if valid else 0,
                "valid": valid,
                "seq": seq,
            }
            prev = nodes.get(node_id)
            # 同一节点在 graph 快照/归档里可能多次出现：优先保留有有效 HTML 的那版
            if prev is None or (candidate["valid"], candidate["chars"]) > (prev["valid"], prev["chars"]):
                nodes[node_id] = candidate
        if not html.strip():
            return
        title = _title_of(html)
        h = _hash(html)
        page = {
            "src": src,
            "sid": sid,
            "node": node_id,
            "title": title,
            "chars": len(html),
            "hash": h,
            "valid": valid,
            "features": _features(html),
        }
        pages.setdefault(h, page)

    def scan_graph(src, d):
        for key, graph in d.items():
            if key.startswith("graph_history:"):
                continue
            if key.startswith("graph:"):
                sid = key.split(":", 1)[1]
            elif isinstance(graph, dict) and "customNodes" in graph:
                # 11-19 全量导出的 graphs 直接以 sessionId 为键，没有 graph: 前缀
                sid = key
            else:
                continue
            for node in (graph.get("customNodes") or []):
                if node.get("moduleKey") != "viz":
                    continue
                add(src, sid, node.get("id"), node.get("content") or "", node.get("status") or "")

    for path in sorted(glob.glob(str(ROOT / "data" / "users" / "*" / "kv" / "sess_*.json"))):
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except Exception:
            continue
        scan_graph(path, data)

    if ARCHIVE.exists():
        data = json.loads(ARCHIVE.read_text(encoding="utf-8"))
        scan_graph(str(ARCHIVE.relative_to(ROOT)), data.get("graphs") or {})

    for path in sorted(glob.glob(str(ROOT / "data" / "backups" / "*" / "*.json"))):
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except Exception:
            continue
        for sid, msgs in (data.get("messages") or {}).items():
            if not isinstance(msgs, list):
                continue
            for i, msg in enumerate(msgs):
                content = msg.get("content") or ""
                if "<viz>" in content:
                    add(str(Path(path).relative_to(ROOT)), sid, f"msg-{i}", content, track_node=False)

    return list(pages.values()), list(nodes.values())


def summarize(pages, nodes):
    by_cat = defaultdict(list)
    sessions = defaultdict(set)
    for page in pages:
        cat = _category(page["title"])
        page["cat"] = cat
        by_cat[cat].append(page)
        sessions[cat].add(page["sid"])

    total = sum(p["chars"] for p in pages)
    sizes = sorted(p["chars"] for p in pages)
    features = Counter(f for p in pages for f in p["features"])
    valid_nodes = sum(1 for n in nodes if n["valid"])
    status = Counter(n["status"] or "空状态" for n in nodes)
    invalid = [n for n in nodes if not n["valid"]]

    return {
        "pages": len(pages),
        "sessions": len({p["sid"] for p in pages}),
        "chars_total": total,
        "chars_median": statistics.median(sizes),
        "chars_mean": statistics.mean(sizes),
        "chars_min": min(sizes),
        "chars_max": max(sizes),
        "features": dict(features),
        "nodes": len(nodes),
        "nodes_valid": valid_nodes,
        "nodes_invalid": len(invalid),
        "status": dict(status),
        "categories": {
            cat: {
                "sessions": len(sessions[cat]),
                "pages": len(rows),
                "median": statistics.median(sorted(p["chars"] for p in rows)),
                "mean": statistics.mean(p["chars"] for p in rows),
                "max": max(p["chars"] for p in rows),
                "min": min(p["chars"] for p in rows),
                "examples": [p["title"] for p in rows[:4]],
            }
            for cat, rows in by_cat.items()
        },
        "invalid_nodes": [
            {"sid": n["sid"][:20], "id": n["id"], "status": n["status"] or "空状态"}
            for n in invalid
        ],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="输出机器可读 JSON")
    args = ap.parse_args()

    pages, nodes = collect()
    report = summarize(pages, nodes)

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return

    print(f"唯一页 {report['pages']} · 会话 {report['sessions']} · HTML 合计 {report['chars_total']:,} 字符")
    print(
        "单页字符：中位 {:.0f} · 平均 {:.0f} · 最小 {} · 最大 {}".format(
            report["chars_median"], report["chars_mean"], report["chars_min"], report["chars_max"]
        )
    )
    print("特征：" + " · ".join(f"{k} {v}/{report['pages']}" for k, v in report["features"].items()))
    print()
    print(f"{'类型':<16}{'会话':>4}{'页数':>5}{'中位':>9}{'最大':>9}")
    for cat, row in sorted(report["categories"].items(), key=lambda kv: (-kv[1]["sessions"], -kv[1]["pages"])):
        print(f"{cat:<16}{row['sessions']:>4}{row['pages']:>5}{row['median']:>9.0f}{row['max']:>9}")
    print()
    print(
        f"节点 {report['nodes']} · 有效 HTML {report['nodes_valid']} · 无效 {report['nodes_invalid']}"
        f"（{report['nodes_invalid'] / report['nodes'] * 100:.1f}%）"
    )
    print("状态：" + " · ".join(f"{k} {v}" for k, v in report["status"].items()))
    for n in report["invalid_nodes"]:
        print(f"  ! {n['status']:<6} {n['sid']:<20} {n['id']}")


if __name__ == "__main__":
    main()
