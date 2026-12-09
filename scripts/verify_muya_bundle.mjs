// Muya bundle 独立验收（P1 验收项：muya.js 单独加载后 window.Muya 可用）
//
// 只加载 src/static/dist/muya.js + muya.css + vendor/katex，不启动主应用、不连服务端、
// 不碰 data/ 与任何账号 localStorage——页面是 page.route 就地合成的，所以不需要 T415 的
// 隔离实例（那条规则针对「脚本把真应用加载起来」的场景）。
//
// 跑法：node scripts/verify_muya_bundle.mjs（或 npm run verify:muya）
// 断言：
//   ① window.Muya 是 function，页面报错 0
//   ② 能实例化并渲染标题 / 粗体 / 代码块
//   ③ 哨兵（\u0000PHY<n>\u0000）进 2 个、getMarkdown 后仍 2 个，散文原样
//   ④ muya.css 真的加载（styleSheets 有规则）
// 退出码 0 = 全过。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const { chromium } = require('playwright');

const distDir = path.join(root, 'src/static/dist');
for (const f of ['muya.js', 'muya.css']) {
  if (!fs.existsSync(path.join(distDir, f))) {
    console.error(`✗ 缺 src/static/dist/${f} —— 先跑 node scripts/build_muya.mjs`);
    process.exit(2);
  }
}

const SENTINEL_SRC = '第一段纯散文\n\n\u0000PHY0\u0000\n\n# 标题\n\n正文 **粗体** $x^2$\n\n- 列表项\n- 第二项\n\n```js\nconst a = 1\n```\n\n\u0000PHY1\u0000';
const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`);
  if (!ok) failures.push(name);
};

const browser = await chromium.launch();
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String((e && e.stack) || e).split('\n')[0]));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text().slice(0, 200)); });

await page.route('http://muya.local/**', (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/') {
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/dist/muya.css">
<script src="/vendor/katex/katex.min.js"></script>
<script type="module" src="/dist/muya.js"></script>
<div id="host" style="height:600px"></div>`,
    });
  }
  const base = url.pathname.startsWith('/dist/') ? distDir : path.join(root, 'src/static/vendor/katex');
  const file = path.join(base, path.basename(url.pathname));
  if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
  const type = file.endsWith('.css') ? 'text/css'
    : file.endsWith('.js') ? 'text/javascript'
      : 'application/octet-stream';
  return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
});

try {
  await page.goto('http://muya.local/');
  await page.waitForFunction(() => typeof window.Muya === 'function', null, { timeout: 30000 });
} catch (e) {
  console.error('✗ 页面没拿到 window.Muya；页面报错：');
  for (const m of pageErrors) console.error('  ' + m);
  await browser.close();
  process.exit(1);
}

const out = await page.evaluate(async (src) => {
  const muya = new window.Muya(document.getElementById('host'), { markdown: src });
  await new Promise((r) => setTimeout(r, 120));
  // Muya 会把传入的容器 replaceWith 成自己的容器（属性会复制），
  // 所以必须用 muya.container 取新节点，不能拿构造前的旧引用（否则读到的是已摘除的空 div）
  const host = muya.container;
  const md = muya.getMarkdown();
  return {
    md,
    muyaType: typeof window.Muya,
    headings: host.querySelectorAll('h1').length,
    strong: host.querySelectorAll('strong').length,
    code: host.querySelectorAll('code').length,
    cssRules: Array.from(document.styleSheets).map((s) => {
      try { return s.cssRules.length; } catch (e) { return -1; }
    }),
  };
}, SENTINEL_SRC);

const sentinels = (out.md.match(/\u0000PHY\d+\u0000/g) || []).length;
check('window.Muya 可用', out.muyaType === 'function', out.muyaType);
check('页面报错 0', pageErrors.length === 0, pageErrors.join(' | ') || '0');
check('渲染标题 / 粗体 / 代码块', out.headings >= 1 && out.strong >= 1 && out.code >= 1,
  `h1=${out.headings} strong=${out.strong} code=${out.code}`);
check('哨兵 2 进 2 出', sentinels === 2, String(sentinels));
check('散文原样', out.md.includes('第一段纯散文') && out.md.includes('第二项'), '');
check('muya.css 已加载', out.cssRules.some((n) => n > 0), `rules=${out.cssRules.join(',')}`);

await browser.close();
if (failures.length) {
  console.error(`\n✗ Muya bundle 验收失败 ${failures.length} 项`);
  process.exit(1);
}
console.log('\n✓ Muya bundle 验收全过');
