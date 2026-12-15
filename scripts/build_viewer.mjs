#!/usr/bin/env node
// Utopia 查看器打包：只取画布渲染子系统 + 只读桩，产出 src/static/dist/viewer.js。
// 与 build_frontend.mjs 同机制（逐文件 esbuild minify 后按顺序拼接），但 entries 是子集：
// 会话/AI/知识检测/Φ 全不进包——查看器是只读产物，不需要也不该带这些能力。
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const jsDir = resolve(root, 'src', 'static', 'js');
// T64（2026-11-02）：产物与源码分居——viewer.js 与 app.js/min.css 同住 src/static/dist/
const distDir = resolve(root, 'src', 'static', 'dist');
await mkdir(distDir, { recursive: true });
const outFile = resolve(distDir, 'viewer.js');
const viewerHtml = resolve(root, 'src', 'static', 'viewer.html');

// 顺序即加载序：桩在最前（函数声明已提升，赋值不会被后续文件覆盖），主程序在最后。
const entries = [
  'viewer-shims.js',
  'config.js',
  'utils.js',
  // 可视化内容单（2026-12-13）：查看器也要能渲染快照里的 <viz-spec>；
  // 与主包同序，排在 render.js 之前（主题 token / 共享词表先于 viz-spec.js）。
  'viz-theme.js',
  'viz-labels.js',
  'viz-spec.js',
  'viz-selection-bridge.js',
  'render.js',
  'graph-recipes.js',
  'graph.js',
  // T397 拆分随迁（2026-10-24，纯搬家）：graph.js 原文件整段拆五件，viewer 原先就
  // 载了整份 graph.js，五件按原语句序全带，行为一字不变
  'graph-history.js',
  'graph-history-diff.js',
  'graph-history-panel.js',
  'graph-data.js',
  'graph-consistency.js',
  'graph-search.js',
  'graph-render.js',
  // T261 拆分随迁：graph-interact 裸调 _runLayout/_savePositions、graph.js 守卫调
  // diff 高亮、graph-workflow.js 导出块读 autoArrangeGraph——viewer 子集两件都要带
  'graph-render-diff.js',
  'graph-render-layout.js',
  'graph-interact.js',
  'graph-custom.js',
  // 工作流族随迁（T261 拆出四件；2026-10-24 T397 再拆五件同带）：主件尾部导出块与
  // DOMContentLoaded 初始化引用族内函数
  'graph-workflow-prompt.js',
  'graph-workflow-recipe.js',
  'graph-workflow-template.js',
  'graph-workflow-progress.js',
  'graph-workflow-stream.js',
  'graph-workflow-generate.js',
  'graph-workflow-run.js',
  'graph-workflow-entry.js',
  'graph-events.js',
  'graph-workflow.js',
  'graph-poster.js',
  'graph-export.js',
  'graph-contextmenu.js',
  'utopia.js',
  'viewer-main.js',
];

// ===== 漏注册守卫（491，2026-11-25）：entries 是手工维护的有序名单，viewer 家族新增
// 源文件忘登记时构建静默跳过——文件「看起来在」却根本没进 viewer.js，线上行为与源码
// 对不上还没报错。这里强扫 viewer-*.js：目录里每个都必须在 entries；同时校验 entries
// 里的文件真实存在、且没有重复登记（重复会让顶层 let/const 二次声明，产物直接炸）。
// 不做 build_frontend 那种全目录扫描——app 专用文件本来就不该进 viewer 包。
const onDisk = (await readdir(jsDir)).filter(function (f) { return f.endsWith('.js'); });
const unregistered = onDisk.filter(function (f) {
  return /^viewer-.*\.js$/.test(f) && !entries.includes(f);
});
if (unregistered.length) {
  console.error(`[build_viewer] viewer-*.js 发现未登记源文件（不会进 viewer.js，属漏注册）: ${unregistered.join(', ')}`);
  console.error('[build_viewer] 在本文件 entries 数组按加载顺序登记。');
  process.exit(1);
}
const absent = entries.filter(function (f) { return !onDisk.includes(f); });
if (absent.length) {
  console.error(`[build_viewer] entries 指向不存在的文件（名字写错或文件已删）: ${absent.join(', ')}`);
  process.exit(1);
}
const duplicated = entries.filter(function (f, i) { return entries.indexOf(f) !== i; });
if (duplicated.length) {
  console.error(`[build_viewer] entries 重复登记（同一文件会进包两次）: ${Array.from(new Set(duplicated)).join(', ')}`);
  process.exit(1);
}

const chunks = [];
let totalIn = 0;
for (const file of entries) {
  const entry = resolve(jsDir, file);
  const source = await readFile(entry, 'utf8');
  totalIn += Buffer.byteLength(source);
  const result = await build({
    entryPoints: [entry],
    bundle: false,
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    write: false,
    logLevel: 'silent',
  });
  chunks.push(`/* ${file} */\n${result.outputFiles[0].text.trim()}`);
}

const bundle = chunks.join('\n;\n') + '\n';
await writeFile(outFile, bundle, 'utf8');
console.log(`[build_viewer] ${entries.length} files -> ${outFile}`);
console.log(`[build_viewer] ${totalIn} bytes -> ${Buffer.byteLength(bundle)} bytes`);

// 缓存版本号：与主包同样按内容哈希写进 viewer.html，避免旧包被浏览器缓存
try {
  const html = await readFile(viewerHtml, 'utf8');
  const version = createHash('sha256').update(bundle).digest('hex').slice(0, 8);
  const updated = html.replace(/(viewer\.js\?v=)[0-9A-Za-z_]+/, `$1${version}`);
  if (updated !== html) {
    await writeFile(viewerHtml, updated, 'utf8');
    console.log(`[build_viewer] viewer.html cache version -> ${version}`);
  }
} catch (e) {
  console.warn('[build_viewer] viewer.html version bump skipped:', e.message);
}
