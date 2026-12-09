// Muya 编辑器独立构建（节点渲染态编辑接入 Muya · 总体计划 §4-P1）
//
// 产出两个文件到 src/static/dist/：
//   muya.js   ESM bundle（含 window.Muya 导出，P3 的 ensureMuya 用 <script type="module"> 懒加载）
//   muya.css  Muya 的编辑器样式（assets/styles/index.css + 各 ui/*/index.css + sequence-diagram.css）
//
// 为什么不并进 scripts/build_frontend.mjs：那条管道是 transform() 逐文件转译 + 字符串拼接，
// 不解析 import、不处理 `import './x.css'`；Muya 是真正的模块图，必须走 esbuild bundle。
//
// 为什么必须 format:'esm' 不能 iife：lib/utils/exportHtml.js 里有 import.meta，iife 下是语法
// 错误（P0 实测）。页面侧因此用 <script type="module" src="/dist/muya.js">。
//
// 构建期依赖（钉在 package.json devDependencies；产物不带 node_modules）：
//   snabbdom html-tags fuzzaldrin underscore execall pako pathe prismjs
//   snabbdom-to-html turndown joplin-turndown-plugin-gfm
// katex / dompurify 不重复装：页面已有 src/static/vendor/ 的全局副本，按 P0 口径打成全局桩。
//
// 每个空桩/替身的理由（P0 探针记录 §6 照抄 + 本次补的三条）：
//   @marktext/file-icons        Electron 文件树图标；ui/fileIcons 只被 codePicker 引用，
//                              当前入口不可达。连子路径一起拦，防未来可达时解析期报错
//   webfontloader               sequence 图渲染器的字体加载器，sequence 本轮不进编辑器
//   flowchart.js / mermaid / vega-embed
//                               三类图的渲染器，都是 renderers/index.js 里的异步 import，
//                               只有正文真出现对应围栏才会走到；P2/P3 用哨兵挡在 Muya 外
//   snapsvg-cjs                 sequence 图依赖的 SVG 库（同上，异步路径）
//   prismjs/plugins/keep-markup 语法高亮懒加载插件，代码块本轮不接管高亮
//   prismjs/themes/prism.css    导出 HTML 时才用
//   katex（裸导入）             用 window.katex（仓库 vendor 0.16.47，index.html 已加载）
//   katex/dist/katex.min.css    同上，全局已加载 vendor 的 katex.min.css，不再打包第二份
//   katex/dist/contrib/mhchem   全局 katex 没装 mhchem（全库无 \ce{} 用法）；空桩避免为
//                               36 KB 的 mhchem 引入 npm katex。真要用化学式时再单独 vendor
//   dompurify                   用 window.DOMPurify（vendor 3.4.16）；全局是函数不是模块，
//                               桩要补 sanitize / isValidAttribute（P0 踩过）
//   path                        fuzzaldrin 的 Node 依赖，只用到 basename/dirname
//
// 跑法：node scripts/build_muya.mjs
// 回退：删本文件 + src/static/dist/muya.*，主链路零感知（P1 未接任何入口）。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'src/static/vendor/muya');
const distDir = path.join(root, 'src/static/dist');
const outFile = path.join(distDir, 'muya.js');
const outCss = path.join(distDir, 'muya.css');

if (!fs.existsSync(path.join(vendorDir, 'lib/index.js'))) {
  console.error(`[build_muya] 缺 ${path.relative(root, vendorDir)}/lib —— vendor 目录不完整，先按 README 恢复`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// esbuild 插件：空桩 + 全局替身（口径见文件头）
// ---------------------------------------------------------------------------
function muyaPlugins() {
  const stubs = {
    '@marktext/file-icons': 'export default {};',
    webfontloader: 'export default { load() {} };',
    'flowchart.js': 'export default { parse() { return {}; } };',
    'mermaid/dist/mermaid.core.mjs': 'export default { initialize() {}, render: async () => ({ svg: "" }) };',
    'vega-embed': 'export default async () => ({});',
    'prismjs/plugins/keep-markup/prism-keep-markup': '',
    'prismjs/themes/prism.css': 'export default "";',
    'snapsvg-cjs': 'export default {};',
  };
  const stubNames = Object.keys(stubs).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // subpath 也要拦：@marktext/file-icons/build/index.css
  const stubSubpath = /^@marktext\/file-icons(\/.*)?$/;

  return [{
    name: 'muya-stubs',
    setup(build) {
      build.onResolve({ filter: new RegExp(`^(${stubNames.join('|')})$`) },
        (args) => ({ path: args.path, namespace: 'muya-stub' }));
      build.onResolve({ filter: stubSubpath },
        (args) => ({ path: args.path, namespace: 'muya-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-stub' }, (args) => {
        // .css 子路径在没有对应桩内容时按空 CSS 处理，其余走 JS 空桩
        if (/\.css$/.test(args.path)) return { contents: '', loader: 'css' };
        return { contents: stubs[args.path] ?? '', loader: 'js' };
      });

      // vite 专属 `?inline` CSS 导入（exportHtml / prism / github-markdown-css）：
      // esbuild 不认 query，换成导出空串的模块（exportHtml 本轮不进编辑器）
      build.onResolve({ filter: /\?inline$/ }, (args) => ({ path: args.path, namespace: 'muya-inline-css' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-inline-css' },
        () => ({ contents: 'export default "";', loader: 'js' }));

      // katex / dompurify 走仓库现成全局
      build.onResolve({ filter: /^(katex|dompurify)$/ }, (args) => ({ path: args.path, namespace: 'muya-global' }));
      // katex 的子路径导入（CSS / mhchem）不重复打包，见文件头
      build.onResolve({ filter: /^katex\/dist\// }, (args) => ({
        path: args.path,
        namespace: /\.css$/.test(args.path) ? 'muya-empty-css' : 'muya-global-empty',
      }));
      // fuzzaldrin 只用 path.basename/dirname
      build.onResolve({ filter: /^path$/ }, () => ({ path: 'path', namespace: 'muya-global' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-global-empty' },
        () => ({ contents: 'export default {};', loader: 'js' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-empty-css' },
        () => ({ contents: '', loader: 'css' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-global' }, (args) => {
        let contents;
        if (args.path === 'dompurify') {
          contents = 'const p = window.DOMPurify || ((html) => html);\n'
            + 'p.sanitize = p.sanitize || ((html) => html);\n'
            + 'p.isValidAttribute = () => true;\n'
            + 'export default p;\n';
        } else if (args.path === 'path') {
          contents = 'export const sep = "/";\n'
            + 'export const basename = (s) => String(s || "").replace(/\\/+$/, "").split("/").pop();\n'
            + 'export const dirname = (s) => String(s || "").replace(/\\/[^/]*$/, "");\n'
            + 'export const extname = (s) => { const m = /(\\.[^./]+)$/.exec(String(s || "")); return m ? m[1] : ""; };\n'
            + 'export default { sep, basename, dirname, extname };\n';
        } else {
          contents = 'const k = window.katex || {};\nexport default k;\n';
        }
        return { contents, loader: 'js' };
      });

      // prism 的懒加载语言表用 vite 专属 import.meta.glob 发现 node_modules 里的组件。
      // esbuild 不认这个宏（能过构建、运行时 undefined → "glob is not a function"）。
      // 换成空表：只留 Prism 自带语言，代码块按纯文本渲染——高亮属 P5 的事
      build.onLoad({ filter: /lib[\\/]prism[\\/]loadLanguage\.js$/ }, (args) => ({
        contents: fs.readFileSync(args.path, 'utf8').replace(/import\.meta\.glob\([^)]*\)/, '{}'),
        loader: 'js',
      }));
    },
  }];
}

async function main() {
  fs.mkdirSync(distDir, { recursive: true });
  const t0 = Date.now();
  const result = await esbuild.build({
    entryPoints: [path.join(vendorDir, 'entry.js')],
    outdir: distDir,
    entryNames: 'muya', // → muya.js + muya.css（CSS 由入口的 import 链收集，esbuild 自动输出）
    bundle: true,
    format: 'esm', // iife 会把 exportHtml 里的 import.meta 打成语法错误（P0 实测）
    target: ['chrome110'],
    minify: true,
    legalComments: 'none', // 各依赖的许可原文住 vendor/muya/deps-licenses/
    logLevel: 'warning',
    // 图片/字体内联成 data URL：产物只留两个文件，不往 dist/ 撒几十个图标；
    // 编辑器 UI 的块图标（renderIcon.js 等）因此仍能显示
    loader: {
      '.png': 'dataurl',
      '.svg': 'dataurl',
      '.woff2': 'dataurl',
      '.woff': 'dataurl',
      '.ttf': 'dataurl',
      '.eot': 'dataurl',
    },
    metafile: true,
    plugins: muyaPlugins(),
  });
  const ms = Date.now() - t0;

  // esbuild 的 outdir 写法直接落盘，这里只读回来量体积
  const js = fs.readFileSync(outFile);
  const css = fs.readFileSync(outCss);
  const jsGzip = zlib.gzipSync(js).length;
  // 审计用：MUYA_META=/tmp/muya-metafile.json node scripts/build_muya.mjs
  // 输入清单（node_modules 包名）用来核对 deps-licenses/ 是否漏了随包分发的许可
  if (process.env.MUYA_META) fs.writeFileSync(process.env.MUYA_META, JSON.stringify(result.metafile));

  const stash = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).devDependencies || {};
  const missing = ['snabbdom', 'html-tags', 'fuzzaldrin', 'underscore', 'execall', 'pako', 'pathe', 'prismjs',
    'snabbdom-to-html', 'turndown', 'joplin-turndown-plugin-gfm'].filter((p) => !stash[p]);
  if (missing.length) {
    console.warn(`[build_muya] 警告：package.json devDependencies 缺 ${missing.join(', ')}（换机器构建会失败）`);
  }

  console.log(`[build_muya] ${path.relative(root, outFile)}  ${(js.length / 1024).toFixed(0)} KB / gzip ${(jsGzip / 1024).toFixed(0)} KB`);
  console.log(`[build_muya] ${path.relative(root, outCss)}  ${(css.length / 1024).toFixed(0)} KB`);
  console.log(`[build_muya] ${ms} ms，纯本地、零网络`);
  // 体积门槛沿用 P0（gzip ≤ 250 KB）；超了只警告不失败——P1 只拍照，拍板在 P3 真机体感
  if (jsGzip > 250 * 1024) console.warn(`[build_muya] 警告：gzip ${(jsGzip / 1024).toFixed(0)} KB 超过 P0 门槛 250 KB`);
  void result;
}

main().catch((e) => {
  console.error('[build_muya] 构建失败：', e);
  process.exit(1);
});
