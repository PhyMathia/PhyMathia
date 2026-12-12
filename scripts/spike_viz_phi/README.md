# Φ 可视化助手 · 第 0 期可行性探针

2026-12-12。对应 `docs/Φ可视化助手-实施计划-2026-12-12.md` §7 第 0 期。
只证风险，不改产品代码；探针本身也不进主包。

## 跑法

```bash
node scripts/spike_viz_phi/probe_viz_phi.mjs
```

约 10 秒。脚本自带临时数据目录第二实例（端口 5087，T415），不会连 5050，也不写
真实 `data/`。退出码 0＝全部通过，1＝有断言未过，2＝运行失败。

## 三个探针各自证什么

| 探针 | 环境 | 关键断言 |
|---|---|---|
| A 截图 | `sandbox="allow-scripts"` 的 srcdoc iframe，动态加载 `/vendor/snapdom/snapdom.js` | classic 脚本可加载；`snapdom.toPng()` 回传 dataURL；固定容器 600×300 与直接截 `body` 都成功；2D canvas 红像素、WebGL canvas 绿像素都在；JPEG q0.82 可压到 ≤1600px；密码框默认被核心遮住，`exclude` 后 raw SVG 也不含密码值 |
| B 元素选择 | 同款沙箱 iframe，动态加载 `/vendor/finder/finder.js`（IIFE） | `PMFinder.finder()` 出唯一选择器；安全摘要剥 `script/iframe/on*/javascript:` 与输入值并截断 ≤600；`data-pm-phi-ignore` 不参与采集；DOM 重建后选择器仍命中（alive） |
| C 标注 | 父页面（非 iframe），classic `painterro.min.js` + `css/` | 可挂到指定容器；`hiddenTools` 只留框/箭头/文字/画笔/撤销/保存；`saveHandler` 拿到 JPEG base64 |

## 实测结果（2026-12-12，本机 headless Chromium）

22 项全过（A 10 / B 8 / C 6）。

- **A**：`600×300` 容器截图 `600×300`；直接截 `body` 得 iframe 视口尺寸 `700×400`（视口内
  内容完整，2D/WebGL 像素都在）。**结论：自动截图可行，风险 A/B 降级为「按需加载 + 视口
  尺寸」的小口径**，不需要退回手动贴图终态。
- **A 安全**：SnapDOM 3.10.0 核心默认已遮密码框；`redactInputs` 是独立插件，本目录没引。
  桥里仍要显式 `exclude: ['input[type="password"]']`（双保险），探针已验 raw SVG 无密码值。
- **B**：finder 对第二个按钮给出 `.primary`，唯一命中；重建 DOM 后仍命中。安全摘要 190 字符，
  `script/iframe/onclick/javascript:/hunter2/secret-text` 全部不在输出里。
- **B 备注**：本探针的采集器是本项目按安全口径写的同形实现；`oil-oil/selector` 的
  `src/context.js` 是拼进它自己 IIFE 的片段（不能整包 classic 加载），第 2 期按函数摘取
  `buildSelector`/`truncateHtml` 等，不整包引入。
- **C**：Painterro 工具栏按钮是 `.ptro-bar .ptro-icon-btn`，`aria-label` 即工具名；
  `close` 之类在子面板里也有同名按钮，做「隐藏是否生效」断言必须限定 `.ptro-bar`，
  否则假红（本轮踩过一次）。`hiddenTools` 不能隐藏默认工具，默认工具要显式给
  `defaultTool: 'arrow'` 或 `rect`。

## 产物

探针用到的三个第三方库已按 `THIRD-PARTY-NOTICES.md` 规矩放进
`src/static/vendor/{snapdom,finder,painterro}/`（均 MIT，带 LICENSE）。
`finder/finder.js` 是 `@medv/finder` 4.0.2 的 esbuild IIFE 转换，源文件未改；SnapDOM 与
Painterro 用上游 classic 产物。三者在第 1–4 期按需加载，不进 `build_frontend.mjs` 主包。
