# Muya vendor（上游编辑器引擎快照）

本目录是 **MarkText 的编辑器引擎 Muya** 的本地副本，只供「节点全屏渲染态编辑 v2」使用。
Muya 没有 npm 发版，只能按 commit 钉死；本目录**不要手改**，升级按下面的步骤整体替换。

## 来源

| 项 | 值 |
|---|---|
| 仓库 | `marktext/marktext` |
| 分支 | `master`（编辑器代码只在 master，`develop` 里没有 muya） |
| commit | `d2bbc64931529273d573577988ade53e00b24b4b` |
| 取法 | `curl -sSL https://codeload.github.com/marktext/marktext/tar.gz/<commit>`，只取 `src/muya/lib/` 与仓库根 `LICENSE` |
| 许可 | MIT（完整原文见 `LICENSE`；版权两行原样保留） |
| 未拷目录 | `themes/`（1.4 MB 字体与主题，界面全部自绘）、`package.json`、`test/` |

## 目录

```
muya/
├── entry.js          ← 本项目入口：import Muya → window.Muya（构建脚本的 entryPoint）
├── lib/              ← 上游原样快照（未改一行）
│   └── parser/marked/LICENSE   ← Muya 的 parser 是 marked 的 fork，这份独立许可别漏
├── deps-licenses/    ← 构建期 npm 依赖被打进 dist/muya.js，逐包保留许可原文
├── LICENSE           ← 上游仓库根 LICENSE（MIT）
└── README.md         ← 本文件
```

## 构建

```bash
node scripts/build_muya.mjs        # 或 npm run build:muya
node scripts/verify_muya_bundle.mjs  # 或 npm run verify:muya（真 Chromium 加载产物）
```

产出 `src/static/dist/muya.js`（ESM）与 `src/static/dist/muya.css`。构建期依赖钉在
`package.json` 的 `devDependencies`；esbuild 的桩/全局替身全部在 `scripts/build_muya.mjs`
头注释里逐条记了理由（katex/dompurify 走 `src/static/vendor/` 现成全局，不重复打包）。

## 我们改了什么

- **上游 `lib/` 零改动**（可直接与 tarball 逐字节比对）。
- 应用层的哨兵化（`<formula>` / viz / mermaid / 表格替换成 `\u0000PHY<n>\u0000`）在
  `src/static/js/node-fs-sentinel.js`，不在本目录。
- 构建期桩（`import.meta.glob`、katex/dompurify 全局、图片内联）只在 `scripts/build_muya.mjs`。
- 样式覆盖（极光磨砂皮肤）只在 `src/static/css/`，不改 `lib/` 里的 CSS。

## 升级步骤（手抄，没有 npm 包）

1. 记下新 commit；按上面的取法下载 tarball，整目录替换 `lib/`。
2. 用新 commit 的仓库根 `LICENSE` 覆盖本目录 `LICENSE`。
3. 对照上游 `package.json` 检查 `scripts/build_muya.mjs` 文件头列的构建依赖，更新
   `package.json` 的 `devDependencies` 与 `deps-licenses/`。
4. `node scripts/build_muya.mjs`，记体积；跑 `node scripts/spike_muya_roundtrip.mjs` 确认
   round-trip 闸门仍过（探针用的是 `vendor/muya` 临时目录，先把新 lib 放过去）。
5. 真机四连回归（`docs/archive/节点编辑接入Muya-总体计划-2026-12-08.md` §4-P3 验收），再更新 `src/static/vendor/THIRD-PARTY-NOTICES.md` 的
   commit 与升级记录。

## 商标

MIT 不授权商标。功能名、界面文案、图标都不得使用 MarkText / Muya；内部注释写
「取自 `marktext@<commit>`」可以。
