# 第三方组件与许可

PhyMathia 坚持**零 CDN 依赖**：`src/static/vendor/` 下的九个前端库全部是随仓库分发的
本地副本，断网也能正常渲染公式、Markdown、流程图、三维装置图、全屏节点编辑，以及 Φ 可视化助手的
元素选择、截图与标注。

| 库 | 目录 | 版本 | 许可证 | 版权归属 |
|---|---|---|---|---|
| KaTeX | `katex/` | 0.16.47 | MIT | Khan Academy and other contributors |
| Marked | `marked/` | 15.0.12 | MIT | Christopher Jeffrey (及贡献者) |
| Mermaid | `mermaid/` | 10.9.8 | MIT | Knut Sveidqvist (及贡献者) |
| DOMPurify | `dompurify/` | 3.4.16 | MPL-2.0 **或** Apache-2.0（任选其一） | Dr.-Ing. Mario Heiderich, Cure53 |
| three.js | `three/` | 0.160.0（`build/three.min.js`，UMD 经典脚本） | MIT | Three.js Authors |
| Muya（MarkText 编辑器引擎） | `muya/lib/` | commit `d2bbc64931529273d573577988ade53e00b24b4b`（无 npm 版本） | MIT | Luo Ran；MarkText Contributors |
| @medv/finder | `finder/` | 4.0.2（esbuild 打成 IIFE，全局 `PMFinder`） | MIT | Anton Medvedev |
| SnapDOM | `snapdom/` | 3.10.0（`dist/snapdom.js`，classic 脚本，全局 `snapdom`） | MIT | Juan Martin Muda |
| Painterro | `painterro/` | 1.2.93（`painterro.min.js` + `css/`，classic 脚本，全局 `Painterro`） | MIT | Ivan Borshchov |

各库的许可证原文已随代码放在**同目录的 `LICENSE` 文件**中：

- `katex/LICENSE`、`marked/LICENSE`、`mermaid/LICENSE`、`three/LICENSE`、`muya/LICENSE` —— MIT 全文
- `finder/LICENSE`、`snapdom/LICENSE`、`painterro/LICENSE` —— MIT 全文
- `painterro/painterro.min.js.LICENSE.txt` —— webpack 打进 min 产物的依赖许可横幅，与主 LICENSE 一起保留
- `muya/lib/parser/marked/LICENSE` —— Muya 内嵌 marked fork 的独立 MIT 许可，别漏
- `dompurify/LICENSE` —— MPL-2.0 与 Apache-2.0 两份全文（上游双许可，摘录任一即可）
- `muya/deps-licenses/` —— Muya 的构建期 npm 依赖被打进 `dist/muya.js`，逐包许可原文与版本表

### three.js 为什么锁 0.160.0 的 UMD 构建（2026-11-17）

可视化页面住在 `sandbox="allow-scripts"` 的 srcdoc iframe 里，文档是 **opaque origin（null）**。
ESM 版（`three.module.min.js`，r165 起上游只发这个）在这种文档里要过 CORS，而本项目静态
资源不发任何 `Access-Control-Allow-*` 头——`import` 必被浏览器挡掉。经典脚本不受 CORS
约束，能正常加载执行，所以取 **r160 这个最后还带 `build/three.min.js` 的版本**
（0.160.0 有，0.165/0.170 已是 404）。升级前先确认上游是否恢复了非模块构建；恢复不了
就别升，另有 `docs/dev/viz-three.md` 记了完整判定过程。加载时会有一条上游写的
`console.warn`（提示 UMD 已弃用），属预期，不要当报错删。

### Φ 可视化助手的三个新库为什么都是 classic（2026-12-12）

这三个库都只以**经典脚本 / IIFE** 形态进页面，理由与 three.js r160 相同：可视化住在
`sandbox="allow-scripts"` 的 srcdoc iframe 里（opaque origin），ESM `import` 会走 CORS，
而本项目静态资源不发 `Access-Control-Allow-*` 头。

- **SnapDOM 3.10.0**：取 `dist/snapdom.js`（classic，全局 `snapdom`；不要 `.mjs`）。第 0 期
  探针已实测：在该沙箱 iframe 里动态 `<script src="/vendor/snapdom/snapdom.js">` 可加载，
  `snapdom.toPng()` 能回传 dataURL，2D 与 WebGL canvas 像素都在。体积约 347 KB，**不进主包**，
  桥在需要截图时按需注入。
- **@medv/finder 4.0.2**：上游只发 ESM（`finder.js`，`type: "module"`）。本项目用 esbuild
  打成 IIFE 存成 `finder/finder.js`（全局 `PMFinder`），**源文件未改**，只做模块格式转换。
- **Painterro 1.2.93**：单文件 classic 构建；`css/` 需连同 `checkers.svg` 与
  `css/icons/ptroiconfont.{css,woff,ttf}` 一起拷，否则工具栏图标与透明棋盘背景丢失。
  Painterro 的 `hiddenTools` 不能隐藏默认工具；默认工具应显式设为 `arrow`/`rect` 之类。

**安全口径**：SnapDOM 3.10.0 核心只自动遮密码框，`redactInputs` 是单独的插件（本目录
未引入）。桥调用截图时必须显式传 `exclude: ['input[type="password"]']` 作为第二道闸，
不能只依赖核心默认；第 0 期探针已验 raw SVG 中不含密码值。

### Muya 为什么按 commit 钉、且不改 vendor 源（2026-12-08）

Muya（MarkText 的编辑器引擎）**没有 npm 发版**，`src/muya/package.json` 里的 `0.1.2`
不可安装，只能按 commit 钉。本轮取 `marktext@d2bbc64931529273d573577988ade53e00b24b4b`
的 `src/muya/lib/`（不拷 1.4 MB 的 `themes/`）。`lib/` 与上游逐字节一致，**本项目没有改过
vendor 源码**：哨兵化在应用层 `src/static/js/node-fs-sentinel.js`，构建期桩（替代
`import.meta.glob`、katex/dompurify 全局、图片内联）只在 `scripts/build_muya.mjs`，皮肤覆盖
只在 `src/static/css/`。升级步骤与商标限制见 `muya/README.md`；构建产物
`src/static/dist/muya.js`／`muya.css` 入库但**勿手改**。

## 维护须知

**升级任何一个库时，请连同它的 `LICENSE` 文件一起替换。** 这不是形式主义：MIT 明确要求
「所有副本都要包含版权声明和许可声明」，删掉 `LICENSE` 等于违反这些库给我们的许可条件。
DOMPurify 的双许可声明也必须完整保留——它靠这段文字让使用者自行选择适用哪一份许可证。
Muya 的 `lib/parser/marked/LICENSE` 与 `deps-licenses/` 同样在保护范围内（后者是随
`dist/muya.js` 分发的构建期依赖），升级时别只换主 LICENSE。

版本号以 `git ls-files src/static/vendor` 记录的文件为准。若要核对某个库的确切版本，
比对文件哈希是最可靠的办法（`mermaid` 的版本号无法从压缩产物里读出，压缩会把版本常量一并去掉）。

## 升级拍板（2026-10-09 T210）

- **DOMPurify 3.1.6 → 3.4.16**：CVE-2024-45801（mXSS 命名空间混淆绕过，3.2.0 修复）正好打在本项目「AI 输出 HTML→sanitize→innerHTML」的场景上；取最新线吃全累积修复——项目调用面仅 render.js 的 `sanitize(html, {ADD_ATTR})` 单点，跨 3.1→3.4 零适配。
- **KaTeX 0.16.9 → 0.16.47**：0.16 稳定线内顺车升。**刻意不跳 0.19**（npm latest 已是 0.19.0）——三个大版本漂移对渲染 HTML 输出/字体/类名敏感，且超出当时的条目意图；后续要跨线升级须单独评估渲染回归。
- **Mermaid 维持 10.9.8**：10.x EOL 风险已认知，缓升是原拍板。
- 升级操作口径：`npm pack <pkg>@<ver>` 解包拷 dist 对应文件＋LICENSE；DOMPurify 新包把许可证拆成 LICENSE（Apache）/LICENSE-MPL 两个文件，须拼回本目录「双许可单文件」惯例（头照抄，含 a) Apache b) MPL 两行）；KaTeX 的 fonts/ 须与 CSS 引用数核对（0.16 线为 60/60、20 族×3 格式）。

## 升级拍板（2026-12-08 P1）

- **新增 Muya**：commit `d2bbc64…`（分支 `master`）。只 `lib/` 入库；`themes/` 不拷。
  运行期 KaTeX/DOMPurify 继续用本目录现成全局，不打包 npm 版；`mhchem` 暂不引入
  （全库无 `\ce{}` 用法）。构建期依赖钉在 `package.json` 的 `devDependencies`，许可原文
  在 `muya/deps-licenses/`。体积基线：`muya.js` 714 KB / gzip 213 KB，`muya.css` 116 KB
  （P0 门槛 gzip ≤ 250 KB）。
