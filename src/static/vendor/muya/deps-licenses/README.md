# Muya 构建期依赖的许可原文

这些包不进 `src/static/vendor/` 当源码，而是在 `node scripts/build_muya.mjs` 时由 esbuild
打进 `src/static/dist/muya.js`。按 MIT 的要求，「副本或实质部分」必须随附版权声明与
许可全文，所以逐包把 LICENSE 放在这里。

版本与 `package.json` 的 `devDependencies` 一一对应（未写 `^`/`~`，全部钉死）；升级
Muya 或任一依赖时同时替换对应文件。

| 包 | 版本 | 许可证 | 版权归属 |
|---|---|---|---|
| browser-split | 0.0.1 | MIT | Julian Gruber；Steven Levithan |
| clone-regexp | 3.0.0 | MIT | Sindre Sorhus |
| execall | 3.0.0 | MIT | Sindre Sorhus |
| fuzzaldrin | 2.1.0 | MIT | Joshaven Potter；GitHub Inc. |
| html-tags | 5.1.0 | MIT | Sindre Sorhus |
| is-regexp | 3.1.0 | MIT | Sindre Sorhus |
| joplin-turndown-plugin-gfm | 1.0.12 | MIT | Dom Christie |
| lodash.escape | 4.0.1 | MIT | John-David Dalton |
| lodash.forown | 4.4.0 | MIT | John-David Dalton |
| lodash.kebabcase | 4.1.1 | MIT | John-David Dalton |
| lodash.remove | 4.7.0 | MIT | John-David Dalton |
| lodash.uniq | 4.5.0 | MIT | John-David Dalton |
| object-assign | 4.1.1 | MIT | Sindre Sorhus |
| pako | 2.1.0 | MIT AND Zlib | Vitaly Puzrin；Andrei Tuputcyn（zlib 部分：Jean-loup Gailly；Mark Adler） |
| parse-sel | 1.0.0 | MIT | acstll |
| pathe | 2.0.3 | MIT | Pooya Parsa；Daniel Roe |
| prismjs | 1.30.0 | MIT | Lea Verou |
| snabbdom | 3.6.3 | MIT | Simon Friis Vindum |
| snabbdom-to-html | 7.1.0 | MIT | acstll |
| turndown | 7.2.4 | MIT | Dom Christie |
| underscore | 1.13.8 | MIT | Jeremy Ashkenas；DocumentCloud |

`browser-split`、`parse-sel`、`snabbdom-to-html` 三个上游包**没有独立 LICENSE 文件**
（只在 README 里写 MIT / 在 package.json 里声明 MIT），这里的 `.LICENSE` 是按上游声明
补的 MIT 全文，版权行取自其包元数据与 README。`pako` 是双许可：MIT 原文在
`pako.LICENSE`，其移植的 zlib 部分在 `pako.ZLIB-LICENSE.txt`。

## Muya `lib/` 内嵌的第三方资产

不是 npm 包，但随 `lib/` 一起复制、并且会进 `dist/muya.*`，也逐项保留许可：

| 资产 | 位置 | 许可证 | 版权归属 |
|---|---|---|---|
| js-sequence-diagrams 2.0.1 | `lib/assets/libs/sequence-diagram-snap.js`（进 `muya.js`，sequence 渲染走异步路径） | BSD-2-Clause | Andrew Brampton |
| Snap.svg 0.5.1 | `lib/assets/libs/snap.svg-min.js`（随 lib 快照保留；当前没有被 import，构建产物不包含） | Apache-2.0 | Adobe Systems Incorporated |
| Daniel 手写字体 | `lib/assets/styles/danielbd.woff`／`.woff2`（被 `sequence-diagram.css` 内联进 `muya.css`） | 自定义免费许可（保留 notice，禁止分发修改版） | Daniel Midgley |

`lib/parser/marked/LICENSE` 是 Muya 内嵌 marked fork 的独立许可，不放在本目录（随
`lib/` 原样保留）。Muya 本身的 MIT 许可在上一级 `../LICENSE`。

不在本表里的两个运行时依赖：

- **KaTeX**：用 `src/static/vendor/katex/` 的全局副本（`window.katex`），不打包 npm 版；
- **DOMPurify**：用 `src/static/vendor/dompurify/` 的全局副本，不打包 npm 版。
