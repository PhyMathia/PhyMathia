// P0 探针（节点编辑接入 Muya · 总体计划 §4-P0）
//
// 目的只有一个：在**不碰主链路**的前提下，回答「把私有块换成哨兵之后，Muya 的
// markdown round-trip 会不会改坏我们的正文」。结果是 P0 闸门的唯一输入，闸门口径见
// docs/archive/节点编辑接入Muya-总体计划-2026-12-08.md §4-P0。
//
// 链路（与将来 P2/P3 的正式实现同形，但这里是 spike 版，注释里标了哪些会在 P2 搬走）：
//   真实节点 markdown → 哨兵化 → new Muya(container,{markdown}) → getMarkdown()
//   → 哨兵还原（逐字节）→ 与原文 diff
//
// 为什么必须哨兵化：`<formula>` 是公式收集与搜索索引的锚（T420/T421 钉过裸 `<` 的坑）、
// viz 卡片是 _vizStore 的有状态 DOM、mermaid 是异步渲染，这些块一旦被 Muya parse→render
// →serialize 走一遍就不再逐字节可控。哨兵把它们挡在 Muya 视野之外，P0 量的正是「挡完之后
// 剩下的纯 Markdown 散文会不会漂」。
//
// 依赖（vendor/ 已在 .gitignore，属临时物，P0 后可整目录删）：
//   vendor/muya/lib      ← marktext@d2bbc64931529273d573577988ade53e00b24b4b 的 src/muya/lib
//   vendor/muya/LICENSE  ← 同 commit 的仓库根 LICENSE（MIT，P1 正式入库时按 §5 补全套）
//   npm install --no-save snabbdom html-tags fuzzaldrin underscore katex execall pako \
//                        pathe prismjs snabbdom-to-html turndown joplin-turndown-plugin-gfm
//
// 跑法：node scripts/spike_muya_roundtrip.mjs [--corpus 30] [--json-out /tmp/x.json]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { chromium } = require('playwright');

const ROOT = process.cwd();
const VENDOR = path.join(ROOT, 'vendor/muya');
const MUYA_COMMIT = 'd2bbc64931529273d573577988ade53e00b24b4b';
const GATE_GZIP_BYTES = 250 * 1024;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const CORPUS_SIZE = Number(argOf('--corpus', '30'));
const JSON_OUT = argOf('--json-out', '/tmp/muya-p0-roundtrip.json');

// ---------------------------------------------------------------------------
// 1. 哨兵层原型（P2 会原样搬进 src/static/js/node-fs-sentinel.js，改成纯函数导出）
//
// 不变量（计划 §3）：
//   ① 哨兵＝\u0000 + PHY + 序号 + \u0000，Muya 的 inline 规则不命中它（实测原样穿过，
//      包括行内、列表项内、引用内、代码围栏内）；用户手打不出 \u0000。
//   ② 映射表只在内存，块原文用 String.slice 保存，**不重新序列化**。
//   ③ 还原后要求「哨兵全部出现且各一次、顺序不变」，任何异常即 ok:false。
// ---------------------------------------------------------------------------
const SENTINEL_RE = /\u0000PHY(\d+)\u0000/g;
const mkSentinel = (i) => `\u0000PHY${i}\u0000`;

// 私有块扫描表。顺序＝优先级；formula/viz 是自闭合标签对，mermaid 是围栏。
// 表格与普通代码围栏**不在哨兵表里**（计划 §3 边界：这两类先交给 Muya 试，漂移就降级
// 回 v1）。P0 单独统计它们的漂移量，供拍板。
const PRIVATE_BLOCK_PATTERNS = [
  { name: 'formula', re: /<formula\b[^>]*>[\s\S]*?<\/formula>/g },
  { name: 'viz', re: /<viz\b[^>]*>[\s\S]*?<\/viz>/g },
  { name: 'mermaid', re: /^```mermaid[^\n]*\n[\s\S]*?^```[ \t]*$/gm },
];

// 表格也可哨兵化（P0 实测表格必然被 Muya 重排对齐：11/30 样本命中）。计划 §3 边界的
// 处置是「表格漂移就继续走 v1」，但 Muya 是整篇编辑，没法只跳过表格——除非把表格也
// 换成哨兵。这里跑一遍带表格的哨兵化，量「表格挡住之后能不能整篇逐字节一致」。
const TABLE_PATTERN = { name: 'table', re: /^\|[^\n]*\|[ \t]*\n(?:^\|[^\n]*\|[ \t]*\n?)*/gm };

function sentinelize(src, opts = {}) {
  const patterns = opts.tables ? PRIVATE_BLOCK_PATTERNS.concat([TABLE_PATTERN]) : PRIVATE_BLOCK_PATTERNS;
  const text = String(src == null ? '' : src);
  const blocks = [];
  // 一趟扫描：把所有私有块的 [start,end) 收集出来，重叠的按先命中者算（块互不嵌套）
  const hits = [];
  for (const { name, re } of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (!m[0]) { re.lastIndex++; continue; }
      hits.push({ name, start: m.index, end: m.index + m[0].length });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  let cursor = 0;
  let out = '';
  for (const h of hits) {
    if (h.start < cursor) continue; // 与已收的块重叠：跳过（正常内容不会嵌套）
    out += text.slice(cursor, h.start) + mkSentinel(blocks.length);
    blocks.push({ kind: h.name, src: text.slice(h.start, h.end) });
    cursor = h.end;
  }
  out += text.slice(cursor);
  return { text: out, blocks, ok: true };
}

function restore(text, blocks) {
  const seen = [];
  let bad = '';
  const src = String(text == null ? '' : text).replace(SENTINEL_RE, (m0, idxStr) => {
    const i = Number(idxStr);
    if (!Number.isInteger(i) || i < 0 || i >= blocks.length) { bad = bad || `未知哨兵 ${m0}`; return m0; }
    seen.push(i);
    return blocks[i].src;
  });
  const missing = blocks.map((_, i) => i).filter((i) => !seen.includes(i));
  if (missing.length) bad = bad || `哨兵丢失：${missing.join(',')}`;
  const dup = seen.filter((v, i) => seen.indexOf(v) !== i);
  if (dup.length) bad = bad || `哨兵重复：${[...new Set(dup)].join(',')}`;
  const ordered = seen.every((v, i) => i === 0 || v > seen[i - 1]);
  if (seen.length && !ordered) bad = bad || '哨兵顺序变了';
  return { src, ok: !bad, reason: bad };
}

// ---------------------------------------------------------------------------
// 2. 抓 30 条真实节点内容
//
// 覆盖口径（计划 §4-P0）：answer / module / summary / note / custom；优先带公式、viz、
// mermaid、表格、代码块的样本，其余用纯散文补足。只在 data/ 里读，不写。
// ---------------------------------------------------------------------------
function collectCorpus(limit) {
  const items = [];
  const seenHead = new Set();
  // ⚠️ 关键：探针必须喂**编辑器真正拿到的那份文本**（_nodeFsSourceText），不是原始
  // message.content。answer 节点在全屏编辑前会被 _graphStripExtendDisplay 剥掉整段
  // <extend>…</extend>（graph-data.js:211），所以编辑器里根本看不到 </extend>。喂原始
  // 内容会让 Muya 把孤立 `</extend>` 当 inline HTML 重排——那是噪声，不是真实风险。
  const editorTextOf = (kind, text) => {
    let t = String(text || '');
    if (kind === 'answer') {
      t = t.replace(/<extend\b[^>]*>[\s\S]*?<\/extend>/gi, '').replace(/<extend\b[\s\S]*$/i, '');
      t = t.replace(/<socratic_meta\b[^>]*>[\s\S]*?<\/socratic_meta>/gi, '')
        .replace(/<socratic_meta\b[^>]*\/?>/gi, '');
    }
    return t;
  };
  const add = (kind, text) => {
    const t = editorTextOf(kind, text).trim();
    if (t.length < 40) return;
    const head = t.slice(0, 80);
    if (seenHead.has(head)) return;
    seenHead.add(head);
    items.push({ kind, md: t });
  };
  const list = (p) => {
    try { return fs.readdirSync(p).sort().map((f) => path.join(p, f)); } catch (e) { return []; }
  };
  // ① 聊天里的 assistant 消息（真实回答，含 viz/mermaid/公式最多）
  for (const dir of list(path.join(ROOT, 'data/users')).filter((p) => fs.statSync(p).isDirectory())) {
    for (const f of list(path.join(dir, 'messages'))) {
      if (!f.endsWith('.json')) continue;
      let d;
      try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
      if (!Array.isArray(d)) continue;
      for (const m of d) if (m && m.role === 'assistant') add('answer', m.content);
    }
  }
  // ② 画布自定义节点（module / summary / note / direct / user / blank）
  for (const dir of list(path.join(ROOT, 'data/users')).filter((p) => fs.statSync(p).isDirectory())) {
    for (const f of list(path.join(dir, 'kv'))) {
      if (!f.endsWith('.json')) continue;
      let d;
      try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
      if (!d || typeof d !== 'object') continue;
      for (const [k, v] of Object.entries(d)) {
        if (!k.startsWith('graph:') || !v || typeof v !== 'object') continue;
        for (const n of (v.customNodes || [])) {
          if (!n || typeof n !== 'object') continue;
          const kind = ['module', 'summary', 'note', 'direct', 'user', 'blank'].includes(n.kind) ? n.kind : 'custom';
          add(kind, n.content || n.label);
        }
      }
    }
  }
  // ③ 按特征分桶挑样本：先稀缺特征（viz < mermaid < table/code < formula），最后纯散文
  const feats = (t) => ({
    formula: t.includes('<formula'),
    viz: t.includes('<viz'),
    mermaid: t.includes('```mermaid'),
    table: /^\|.*\|[ \t]*$/m.test(t),
    code: /^```/m.test(t),
  });
  const buckets = { viz: [], mermaid: [], table: [], code: [], formula: [], plain: [] };
  for (const it of items) {
    const f = feats(it.md);
    const tags = Object.keys(f).filter((k) => f[k]);
    if (!tags.length) buckets.plain.push(it);
    for (const t of tags) buckets[t].push(it);
  }
  const picked = [];
  const taken = new Set();
  // 先按类型保底（计划 §4-P0 要求覆盖 answer / module / summary / note / custom）：
  // 每类先取一条，再按特征稀缺度补满，否则 24 条 module 会把 summary/note 全挤掉
  const byKind = {};
  for (const it of items) (byKind[it.kind] = byKind[it.kind] || []).push(it);
  for (const kind of ['summary', 'note', 'direct', 'user', 'custom', 'blank', 'answer', 'module']) {
    const list = byKind[kind] || [];
    if (!list.length || picked.length >= limit) continue;
    const it = list[0];
    if (taken.has(it)) continue;
    taken.add(it);
    picked.push(it);
  }
  for (const name of ['viz', 'mermaid', 'table', 'code', 'formula', 'plain']) {
    for (const it of buckets[name]) {
      if (picked.length >= limit) break;
      if (taken.has(it)) continue;
      taken.add(it);
      picked.push(it);
    }
  }
  return picked.map((it, i) => {
    const f = feats(it.md);
    return {
      id: `${it.kind}-${String(i).padStart(3, '0')}`,
      kind: it.kind,
      md: it.md,
      features: Object.keys(f).filter((k) => f[k]),
    };
  });
}

// ---------------------------------------------------------------------------
// 2.5 哨兵健壮性对抗用例（P2 的验收清单，先在探针里证一遍哨兵方案本身成立）
//
// 这几条是计划 §4-P2 列的八例，放在 P0 里跑的理由：如果 Muya 会吃掉/改写哨兵，那么
// 「私有块挡住之后 Muya 只会动散文」这个大前提就是假的，P0 的结论也不成立。
// ---------------------------------------------------------------------------
const SENTINEL_CASES = [
  { name: '相邻两块（中间只有一个换行）', text: '<formula>a</formula>\n<formula>b</formula>' },
  { name: '公式内含裸 <（T421 回归）', text: '<formula>f_Y(y)=P(Y<y)</formula>' },
  { name: '公式内含哨兵样字符串', text: '<formula>x + \u0000PHY9\u0000</formula>' },
  { name: '块在列表项内', text: '- 第一项\n  含公式 <formula>a=b</formula> 的说明\n- 第二项' },
  { name: '块在引用内', text: '> 引用开头\n>\n> <formula>c=d</formula>' },
  { name: '代码围栏里的块样字符串（不该被哨兵化）', text: '```js\nconst s = "<formula>x</formula>";\n```' },
  { name: 'mermaid 围栏在列表项之后', text: '- 前置\n\n```mermaid\ngraph TD\n  A-->B\n```' },
  { name: '纯文本无块', text: '这是一段普通文字，没有任何私有块。' },
  { name: 'viz 与 formula 混排', text: '前文\n\n<viz>\n<h1>demo</h1>\n</viz>\n\n<formula>e^{i\\pi}+1=0</formula>\n\n后文' },
];

// 负向用例：还原必须报错，不许静默通过
const RESTORE_NEGATIVE_CASES = [
  { name: '哨兵丢失', text: '前文\n\n\u0000PHY0\u0000\n\n后文', blocks: 2 },
  { name: '哨兵重复', text: '\u0000PHY0\u0000\n\n\u0000PHY0\u0000', blocks: 2 },
  { name: '顺序颠倒', text: '\u0000PHY1\u0000\n\n\u0000PHY0\u0000', blocks: 2 },
];

const coreLines = (t) => String(t || '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).join('\n');

async function sentinelAdversarial(bundle) {
  // ① 正向：哨兵过 Muya 必须原样回来（含位置）
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String((e && e.stack) || e).split('\n')[0]));
  await page.route('**/*', (r) => r.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<!doctype html><meta charset="utf-8"><style>${bundle.css}</style><div id="host"></div>`,
  }));
  await page.goto('http://muya.spike.local/');
  await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, 'src/static/vendor/katex/katex.min.js'), 'utf8') });
  await page.evaluate((b) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.textContent = b;
    document.head.appendChild(s);
  }, bundle.js);
  await page.waitForFunction(() => typeof window.Muya === 'function', null, { timeout: 30000 });

  const prepared = SENTINEL_CASES.map((c) => ({ name: c.name, text: c.text, sentinel: sentinelize(c.text) }));
  const outs = await page.evaluate(async (items) => {
    const res = [];
    for (const it of items) {
      const holder = document.createElement('div');
      document.body.appendChild(holder);
      let md = '';
      let err = '';
      try {
        const muya = new window.Muya(holder, { markdown: it.text });
        await new Promise((r) => setTimeout(r, 30));
        md = muya.getMarkdown();
      } catch (e) { err = String(e); }
      holder.remove();
      res.push({ md, err });
    }
    return res;
  }, prepared.map((p) => ({ text: p.sentinel.text })));
  await browser.close();

  const rows = prepared.map((p, i) => {
    const out = outs[i] || { md: '', err: 'no result' };
    const back = out.err ? { src: '', ok: false, reason: out.err } : restore(out.md, p.sentinel.blocks);
    // 关键断言：哨兵数量与顺序不变（块原文本身逐字节还原由 restore 保证）
    const sentinelsIn = (p.sentinel.text.match(SENTINEL_RE) || []).length;
    const sentinelsOut = (out.md.match(SENTINEL_RE) || []).length;
    return {
      name: p.name,
      blocks: p.sentinel.blocks.length,
      sentinelsIn,
      sentinelsOut,
      restoreOk: back.ok,
      restoreReason: back.reason || '',
      // 空行归一允许，剩下必须一致
      // 行尾空白不算差异（引用块里的 `> ` 会被归一成 `>`，实测）
      contentEqual: coreLines(back.src) === coreLines(p.text),
      err: out.err,
    };
  });

  // ② 负向：还原必须拒绝
  const negative = RESTORE_NEGATIVE_CASES.map((c) => {
    const blocks = Array.from({ length: c.blocks }, (_, i) => ({ kind: 'formula', src: `<formula>${i}</formula>` }));
    const r = restore(c.text, blocks);
    return { name: c.name, rejected: !r.ok, reason: r.reason };
  });

  return { rows, negative, pageErrors: errs };
}

// ---------------------------------------------------------------------------
// 2.6 构造级探测（不计入闸门，只为记录「Muya 会主动改哪些写法」）
//
// 闸门只保证「真实数据不被改坏」，但 P3 接线时注入的是**整篇** markdown，任何写法
// 归一都可能碰到真实内容之外的东西。这一节把常见构造逐条喂进去，把 in→out 原样抄进
// 记录，作为「哪些写法属于可接受归一」的事实依据。
// ---------------------------------------------------------------------------
const CONSTRUCT_CASES = [
  { name: '行内 TeX \\(\\)', text: '设速度 \\(v=\\dot x\\)。' },
  { name: '块级 TeX \\[\\]', text: '\\[\nE=mc^2\n\\]' },
  { name: '$ 与 $$ 混排', text: '行内 $a+b$ 与 $$c+d$$ 混排' },
  { name: '标题里的公式', text: '### 标题里有 $x^2$ 公式' },
  { name: '四空格缩进的三级列表', text: '- 一项\n    - 二项\n        - 三项' },
  { name: '两空格缩进的三级列表', text: '- 一项\n  - 二项\n    - 三项' },
  { name: '~~~ 围栏代码块', text: '~~~python\nprint(1)\n~~~' },
  { name: '四空格缩进代码块', text: '   四空格代码\n   第二行' },
  { name: '行尾两空格硬换行', text: '第一行  \n第二行' },
  { name: '反斜杠硬换行', text: '甲\\\n乙' },
  { name: '__粗__ 与 *斜*', text: '**粗** 与 __粗2__ 与 _斜_ 与 *斜2*' },
  { name: '链接与图片', text: '[文本](http://a.com) ![图](http://a.com/i.png)' },
  { name: '行内代码含反引号', text: '用 `a` 与 ``b`c`` 表示' },
  { name: '脚注', text: '脚注[^1]\n\n[^1]: 注释内容' },
  { name: '裸 HTML 行内标签', text: '文本<br>换行' },
  { name: 'HTML 实体', text: '&amp; &lt; 实体' },
  { name: '有序列表被段落打断', text: '1. 甲\n\n段落\n\n3. 丙' },
  { name: '引用块内空行', text: '> 引用\n>\n> 内容' },
  { name: '表格（不哨兵化）', text: '| 甲 | 乙 |\n|---|---|\n| 1 | 2 |' },
];

async function constructProbe(bundle) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('**/*', (r) => r.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<!doctype html><meta charset="utf-8"><style>${bundle.css}</style><div id="host"></div>`,
  }));
  await page.goto('http://muya.spike.local/');
  await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, 'src/static/vendor/katex/katex.min.js'), 'utf8') });
  await page.evaluate((b) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.textContent = b;
    document.head.appendChild(s);
  }, bundle.js);
  await page.waitForFunction(() => typeof window.Muya === 'function', null, { timeout: 30000 });
  const outs = await page.evaluate(async (items) => {
    const res = [];
    for (const it of items) {
      const holder = document.createElement('div');
      document.body.appendChild(holder);
      let md = '';
      let err = '';
      try {
        const muya = new window.Muya(holder, { markdown: it.text });
        await new Promise((r) => setTimeout(r, 30));
        md = muya.getMarkdown();
      } catch (e) { err = String(e); }
      holder.remove();
      res.push({ md, err });
    }
    return res;
  }, CONSTRUCT_CASES);
  await browser.close();
  return CONSTRUCT_CASES.map((c, i) => {
    const out = outs[i] || { md: '', err: 'no result' };
    // 归一后是否只差空行/行尾空白
    const stable = coreLines(out.md) === coreLines(c.text);
    return { name: c.name, input: c.text, output: out.md, stable, err: out.err };
  });
}

// ---------------------------------------------------------------------------
// 3. esbuild 打浏览器 bundle
//
// 不塞进 scripts/build_frontend.mjs：那条管道是 transform() 逐文件转译 + 字符串拼接，
// 不解析 import、不处理 `import './x.css'`。
//
// 每个桩都在这里记一行理由（P1 的 build_muya.mjs 会照抄这份表）：
//   @marktext/file-icons  Electron 侧文件树图标，编辑器正文不用
//   webfontloader         sequence 图渲染器的字体加载器，sequence 本轮不进编辑器
//   flowchart.js / mermaid / vega-embed
//                         三类图的渲染器，都是 renderers/index.js 里的**异步** import，
//                         只有内容里真的出现 ```mermaid 才会走到；P0/P3 哨兵挡在外
//                         （实测真机未触发）。留空桩防解析期报错即可
//   snapsvg-cjs           sequence 图依赖的 SVG 库（同上，异步路径）
//   prismjs/plugins/…     语法高亮的懒加载插件，代码块本轮不接管高亮
//   prismjs/themes/prism.css  导出 HTML 时才用
//   katex / dompurify     用仓库 src/static/vendor/ 现成全局（零新增依赖 + 零 CDN），
//                         见下面 muya-global 段；dompurify 缺省时不净化会报
//                         "dompurify_default is not a function"
//   path                  fuzzaldrin 的 Node 依赖，只要 basename/dirname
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
  return [{
    name: 'muya-stubs',
    setup(build) {
      build.onResolve({ filter: new RegExp(`^(${stubNames.join('|')})$`) },
        (args) => ({ path: args.path, namespace: 'muya-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-stub' },
        (args) => ({ contents: stubs[args.path] ?? '', loader: 'js' }));

      // `?inline` 的 CSS 导入（exportHtml 用）——esbuild 不认这个 query，换成一个导出
      // 空字符串的模块。比把 exportHtml 整个顶掉更保守：那个文件还在，只是样式串为空
      build.onResolve({ filter: /\?inline$/ }, (args) => ({ path: args.path, namespace: 'muya-inline-css' }));
      build.onLoad({ filter: /.*/, namespace: 'muya-inline-css' },
        () => ({ contents: 'export default "";', loader: 'js' }));

      // katex / dompurify 走仓库现成全局（页面上先加载 katex.min.js）
      build.onResolve({ filter: /^(katex|dompurify)$/ }, (args) => ({ path: args.path, namespace: 'muya-global' }));
      // fuzzaldrin 是给「快速插入」面板的模糊搜索用的，只用到 path 的 basename
      build.onResolve({ filter: /^path$/ }, () => ({ path: 'path', namespace: 'muya-global' }));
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

      // prism 的懒加载语言表用 vite 专属的 import.meta.glob 发现 node_modules 里的组件文件。
      // esbuild 不认这个宏（能过构建、运行时 undefined → "glob is not a function"）。
      // 换成空表：只留 Prism 自带四种语言，代码块按纯文本渲染——P0 只量 markdown round-trip，
      // 高亮属 P3/P5 的事
      build.onLoad({ filter: /lib[\\/]prism[\\/]loadLanguage\.js$/ }, (args) => ({
        contents: fs.readFileSync(args.path, 'utf8').replace(/import\.meta\.glob\([^)]*\)/, '{}'),
        loader: 'js',
      }));
    },
  }];
}

async function buildBundle() {
  const t0 = Date.now();
  const res = await esbuild.build({
    entryPoints: [path.join(VENDOR, 'entry.js')],
    bundle: true,
    write: false,
    format: 'esm', // iife 会把 exportHtml 里的 import.meta 打成语法错误（实测）
    target: ['chrome110'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    loader: { '.css': 'empty', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty', '.svg': 'empty', '.eot': 'empty' },
    plugins: muyaPlugins(),
  });
  // 是 Uint8Array 不是 Buffer：.toString('utf8') 会退化成 "1,2,3,…"（实测踩过）
  const js = Buffer.from(res.outputFiles[0].contents);
  if (process.env.MUYA_DUMP === '1') fs.writeFileSync('/tmp/muya-spike-bundle.js', js);
  const gzip = zlib.gzipSync(js);
  // 探针页要真实样式才看得出块结构；样式单独打一份（P1 的 muya.css 同一口径）
  const cssRes = await esbuild.build({
    entryPoints: [path.join(VENDOR, 'lib/assets/styles/index.css')],
    bundle: true,
    write: false,
    format: 'esm',
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.png': 'empty', '.svg': 'empty' },
    logLevel: 'warning',
  });
  if (process.env.MUYA_DUMP === '1') fs.writeFileSync('/tmp/muya-spike-css.css', cssRes.outputFiles[0].text);
  return {
    js: js.toString('utf8'),
    css: cssRes.outputFiles[0].text,
    bytes: js.length,
    gzipBytes: gzip.length,
    ms: Date.now() - t0,
  };
}

// ---------------------------------------------------------------------------
// 4. 真 Chromium 里逐条 round-trip
// ---------------------------------------------------------------------------
async function runInBrowser(bundle, corpus) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text().slice(0, 200)); });
  page.on('pageerror', (e) => pageErrors.push(String((e && e.stack) || e).split('\n')[0]));
  // 打桩路由：不联网（零 CDN 红线），也不让 page.setContent 的 about:blank 里 module 脚本受限
  await page.route('**/*', (r) => r.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<!doctype html><meta charset="utf-8"><style>${bundle.css}</style><div id="host"></div>`,
  }));
  await page.goto('http://muya.spike.local/');
  // 仓库现成的 KaTeX（与主应用同一份 vendor，不是 npm 版）
  await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, 'src/static/vendor/katex/katex.min.js'), 'utf8') });
  // 注意：用 evaluate+textContent 而不是 addScriptTag——playwright 的 addScriptTag 会把
  // 内容拼进字符串再 eval，700KB 的 bundle 里只要有一个 `</style>`/`</script>` 片段就
  // 会提前截断（实测 bundle 里 CSS 文本含 `</style>`，页面静默不执行、window.Muya 永缺）
  await page.evaluate((b) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.textContent = b;
    document.head.appendChild(s);
  }, bundle.js);
  try {
    await page.waitForFunction(() => typeof window.Muya === 'function', null, { timeout: 30000 });
  } catch (e) {
    console.error('✗ 页面没拿到 window.Muya；bundle.js 长度=' + bundle.js.length + '；页面报错：');
    for (const m of pageErrors) console.error('  ' + m);
    await browser.close();
    throw e;
  }

  const results = await page.evaluate(async (corpus) => {
    const out = [];
    for (const item of corpus) {
      const holder = document.createElement('div');
      document.body.appendChild(holder);
      let md = '';
      let err = '';
      try {
        const muya = new window.Muya(holder, { markdown: item.sentinelText });
        await new Promise((r) => setTimeout(r, 30)); // 让 setMarkdown 的异步 dispatch 落定
        md = muya.getMarkdown();
      } catch (e) {
        err = String((e && e.stack) || e).split('\n').slice(0, 2).join(' | ');
      }
      if (holder.parentNode) holder.parentNode.removeChild(holder);
      out.push({ id: item.id, out: md, err });
    }
    return out;
  }, corpus.map((c) => ({ id: c.id, sentinelText: c.sentinel.text })));

  await browser.close();
  return { results, pageErrors };
}

// ---------------------------------------------------------------------------
// 5. 判定
//
// 闸门（计划 §4-P0）：
//   · formula / viz / mermaid 还原 100% 字节一致
//   · 纯散文段落 diff 只允许空白/换行归一，不允许字符增删
//   · 表格 / 代码块若漂移：记录并降级「v1 保留」，不阻塞
// 实现上把「严格一致」「去掉哨兵后的散文是否逐行一致」「表格重排」「代码块漂移」分开算，
// 否则一处表格重排会把整条样本记成"散文漂移"，结论就分不清了。
// ---------------------------------------------------------------------------
// LCS 行差分。**不能用「同下标逐行比」**：Muya 会在标题/列表前补一个空行，插入一行后
// 后续所有行下标都错位，按位比会把整篇记成"散文漂移"（实测 30 条全被判死）。
function lcsDiff(a, b) {
  const n = a.length;
  const m = b.length;
  // 前缀/后缀剪掉，剩下的通常几十行，O(n*m) 足够
  let head = 0;
  while (head < n && head < m && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < n - head && tail < m - head && a[n - 1 - tail] === b[m - 1 - tail]) tail++;
  const A = a.slice(head, n - tail);
  const B = b.slice(head, m - tail);
  const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const changes = [];
  let i = 0;
  let j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { i++; j++; continue; }
    if (j < B.length && (i >= A.length || dp[i][j + 1] >= dp[i + 1][j])) {
      changes.push({ line: head + j + 1, before: null, after: B[j] });
      j++;
    } else {
      changes.push({ line: head + i + 1, before: A[i], after: null });
      i++;
    }
  }
  return { changes, removed: n - m < 0 ? 0 : n - m };
}

const normWs = (s) => String(s == null ? '' : s).replace(/[ \t]+/g, ' ').trim();
const isTableRow = (s) => /^\s*\|.*\|\s*$/.test(String(s || ''));
const isBlank = (s) => String(s == null ? '' : s).trim() === '';

// 单条变更归类。顺序＝从严到宽：
//   real      真字符增删（闸门。）
//   table     表格被重排（对齐/补空格），计划允许降级 v1
//   blank     只增删空行／空行里多了空格（CommonMark 归一）
//   ws        行内空白变化
function classifyChange(c) {
  const b = c.before;
  const a = c.after;
  if (b === null || a === null) {
    const other = b === null ? a : b;
    if (isBlank(other)) return 'blank';
    if (isTableRow(other)) return 'table';
    return 'real';
  }
  if (b === a) return 'same';
  if (isBlank(b) && isBlank(a)) return 'blank';
  if (isTableRow(b) && isTableRow(a)) return 'table';
  if (normWs(b) === normWs(a)) return 'ws';
  return 'real';
}

function classify(item, outText, restored) {
  const src = item.md;
  // 判定只在**非空行序列**上做：Muya 会在标题/列表/块前补一个空行，按行号对齐会把
  // 后面所有行的位置全抖一遍，判成"散文漂移"（实测 30 条全假红）。去掉空行后再比，
  // 剩下的差异才是真的字符增删。
  const A = item.sentinel.text.split('\n').filter((l) => !isBlank(l));
  const B = String(outText || '').split('\n').filter((l) => !isBlank(l));
  const d = lcsDiff(A, B);
  const kinds = { real: 0, table: 0, ws: 0 };
  const reals = [];
  const tables = [];
  for (const c of d.changes) {
    let k;
    if (c.before !== null && c.after !== null && isTableRow(c.before) && isTableRow(c.after)) k = 'table';
    else if (c.before !== null && c.after !== null && normWs(c.before) === normWs(c.after)) k = 'ws';
    else if (c.before === null && isTableRow(c.after)) k = 'table';
    else if (c.after === null && isTableRow(c.before)) k = 'table';
    else k = 'real';
    kinds[k] += 1;
    if (k === 'real') reals.push(c);
    if (k === 'table') tables.push(c);
  }
  const blankDelta = String(outText || '').split('\n').length
    - item.sentinel.text.split('\n').length;
  const exact = restored === src;
  // Muya 的 getMarkdown 恒在文末补一个换行（实测 30/30），正文里也会给标题/列表前补
  // 空行，所以「逐字节一致」永远差空行。真正有意义的口径是：**除空行与行尾空白之外
  // 逐行一致**——这个成立就说明没有内容被改，只有排版空白被动过。
  const exactNoBlank = coreLines(restored) === coreLines(src);
  return {
    exact,
    exactNoBlank,
    sentinelCovered: item.sentinel.blocks.length > 0,
    changes: d.changes.length,
    ...kinds,
    blankDelta,
    realChanges: reals.slice(0, 6),
    tableSamples: tables.slice(0, 2),
    linesBefore: src.split('\n').length,
    linesAfter: String(restored || '').split('\n').length,
    outLen: String(outText || '').length,
  };
}

// ---------------------------------------------------------------------------
async function main() {
  if (!fs.existsSync(path.join(VENDOR, 'lib/index.js'))) {
    console.error(`✗ 缺 ${path.relative(ROOT, VENDOR)}/lib —— 先按文件头注释取 marktext@${MUYA_COMMIT} 的 src/muya/lib`);
    process.exit(2);
  }
  const corpus = collectCorpus(CORPUS_SIZE);
  if (!corpus.length) {
    console.error('✗ data/ 里没抓到可用的节点内容');
    process.exit(2);
  }

  console.log(`Muya commit   ${MUYA_COMMIT}`);
  const bundle = await buildBundle();
  console.log(`bundle        ${(bundle.bytes / 1024).toFixed(0)} KB / gzip ${(bundle.gzipBytes / 1024).toFixed(0)} KB（${bundle.ms} ms，纯本地）`);

  // 哨兵化在 node 侧做（P2 的纯函数就在这一层，不进浏览器）
  const prepared = corpus.map((c) => {
    const s = sentinelize(c.md);
    return { ...c, sentinel: s, feats: c.features };
  });

  const { results, pageErrors } = await runInBrowser(bundle, prepared);
  const sent = await sentinelAdversarial(bundle);
  const constructs = await constructProbe(bundle);

  // 第二轮：表格也进哨兵（量「表格挡住后能不能整篇逐字节一致」）
  const preparedT = corpus.map((c) => ({ ...c, sentinel: sentinelize(c.md, { tables: true }), feats: c.features }));
  const runT = await runInBrowser(bundle, preparedT);
  const rowsT = preparedT.map((item) => {
    const r = runT.results.find((x) => x.id === item.id) || { out: '', err: 'no result' };
    const rest = r.err ? { src: '', ok: false, reason: r.err } : restore(r.out, item.sentinel.blocks);
    return { id: item.id, kind: item.kind, blocks: item.sentinel.blocks.length, ...classify(item, r.out, rest.src), restoredOk: rest.ok, restoreReason: rest.reason || '', err: r.err };
  });

  const rows = [];
  for (const item of prepared) {
    const r = results.find((x) => x.id === item.id) || { out: '', err: 'no result' };
    const rest = r.err ? { src: '', ok: false, reason: r.err } : restore(r.out, item.sentinel.blocks);
    const cls = classify(item, r.out, rest.src);
    rows.push({
      id: item.id,
      kind: item.kind,
      features: item.features,
      blocks: item.sentinel.blocks.length,
      blockKinds: item.sentinel.blocks.map((b) => b.kind),
      restoredOk: rest.ok,
      restoreReason: rest.reason || '',
      err: r.err,
      ...cls,
    });
  }

  // ---- 报告 ----
  const pad = (s, n) => String(s).padEnd(n);
  const verdictOf = (r) => {
    if (r.err) return 'ERR ' + r.err.slice(0, 50);
    if (!r.restoredOk) return '还原失败：' + r.restoreReason;
    if (r.real > 0) return `✗ 真字符增删 ${r.real} 处`;
    if (r.exact) return '✓ 字节一致';
    const bits = [];
    if (r.table) bits.push(`表格重排×${r.table}`);
    if (r.ws) bits.push(`行内空白×${r.ws}`);
    if (r.blankDelta) bits.push(`空行${r.blankDelta > 0 ? '+' : ''}${r.blankDelta}`);
    return '○ ' + (bits.join(' ') || '无差异');
  };
  console.log('');
  console.log(`${pad('id', 14)}${pad('kind', 8)}${pad('块', 4)}${pad('真差异', 7)}${pad('严格一致', 9)}判定`);
  for (const r of rows) {
    console.log(`${pad(r.id, 14)}${pad(r.kind, 8)}${pad(r.blocks, 4)}${pad(r.real, 7)}${pad(r.exact ? 'yes' : 'no', 9)}${verdictOf(r)}`);
    for (const c of r.realChanges) {
      const b = c.before === null ? '∅' : JSON.stringify(c.before.slice(0, 70));
      const a = c.after === null ? '∅' : JSON.stringify(c.after.slice(0, 70));
      console.log(`   ↳ L${c.line} ${b} → ${a}`);
    }
  }

  const withPrivate = rows.filter((r) => r.blocks > 0);
  const tableDrift = rows.filter((r) => r.table > 0);
  const gate = {
    // ① 私有块还原：哨兵全在、各一次、顺序不变，且换回的原文使整篇逐字节相同
    privateBlocksByteExact: withPrivate.length > 0 && withPrivate.every((r) => r.restoredOk && r.exact),
    privateBlocksRestored: withPrivate.every((r) => r.restoredOk),
    privateBlocksByteExactAmongClean:
      withPrivate.filter((r) => r.real === 0 && r.table === 0 && r.blankDelta === 0).every((r) => r.restoredOk && r.exact),
    // ② 散文：只允许空白/换行归一，不许字符增删
    proseNoCharChange: rows.every((r) => r.real === 0),
    // ③ 表格/代码块：记录，可降级 v1，不阻塞
    tableDrift: tableDrift.map((r) => r.id),
    // ④ 非空行逐行一致（真正的验收口径，见 exactNoBlank 注释）
    exactNoBlank: rows.every((r) => r.real === 0),
    bundleGzipBytes: bundle.gzipBytes,
    bundleGzipOk: bundle.gzipBytes <= GATE_GZIP_BYTES,
    pageErrors,
    buildLocal: true,
  };
  gate.go = gate.proseNoCharChange && gate.privateBlocksRestored && gate.bundleGzipOk && !pageErrors.length;

  console.log('');
  console.log(`带私有块样本 ${withPrivate.length}/${rows.length}，哨兵块共 ${rows.reduce((s, r) => s + r.blocks, 0)} 个`);
  console.log(`哨兵全部还原=${gate.privateBlocksRestored}　整篇逐字节一致=${gate.privateBlocksByteExact}　（仅无差异样本内：${gate.privateBlocksByteExactAmongClean}）`);
  console.log(`散文无字符增删=${gate.proseNoCharChange}　表格重排 ${gate.tableDrift.length} 条　gzip ${(bundle.gzipBytes / 1024).toFixed(0)}KB≤250KB=${gate.bundleGzipOk}　页面报错 ${pageErrors.length}`);
  // ---- 第二轮：表格也进哨兵 ----
  const tExact = rowsT.filter((r) => r.exactNoBlank).length;
  console.log('');
  console.log(`表格也进哨兵后：非空行逐行一致 ${tExact}/${rowsT.length}（第一轮 ${rows.filter((r) => r.exactNoBlank).length}/${rows.length}）`);
  for (const r of rowsT.filter((x) => !x.exactNoBlank)) {
    console.log(`  ↳ ${r.id} 真差异${r.real} 表格${r.table} 空白Δ${r.blankDelta}${r.realChanges[0] ? ' 首个:' + JSON.stringify((r.realChanges[0].before || '').slice(0, 50)) + '→' + JSON.stringify((r.realChanges[0].after || '').slice(0, 50)) : ''}`);
  }
  gate.tablesSentineled = { exact: tExact, total: rowsT.length, rows: rowsT };

  // ---- 哨兵对抗（P0 的前提：Muya 不会动哨兵）----
  console.log('');
  console.log('哨兵对抗用例（P2 验收清单，先在 P0 证一遍）：');
  let sentOk = true;
  for (const r of sent.rows) {
    const posOk = r.sentinelsIn === r.sentinelsOut && r.restoreOk;
    const ok = posOk && r.contentEqual;
    if (!ok) sentOk = false;
    console.log(`  ${ok ? '✓' : '✗'} ${r.name}　块${r.blocks} 哨兵 ${r.sentinelsIn}→${r.sentinelsOut}`
      + `${r.restoreOk ? '' : ' 还原失败:' + r.restoreReason}${r.contentEqual ? '' : ' 内容不一致'}${r.err ? ' ERR:' + r.err : ''}`);
  }
  for (const r of sent.negative) {
    if (!r.rejected) sentOk = false;
    console.log(`  ${r.rejected ? '✓' : '✗'} 负向·${r.name}（应拒绝）${r.rejected ? '→ 已拒绝：' + r.reason : '→ 竟然通过了'}`);
  }
  // ---- 构造级探测（只记录，不判闸门）----
  console.log('');
  console.log('构造级探测（不判闸门，只记录 Muya 会归一哪些写法）：');
  for (const r of constructs) {
    if (r.stable) { console.log(`  ✓ 原样 ${r.name}`); continue; }
    console.log(`  ✎ 被归一 ${r.name}`);
    console.log(`      in : ${JSON.stringify(r.input.slice(0, 90))}`);
    console.log(`      out: ${JSON.stringify(String(r.output).slice(0, 90))}`);
  }
  gate.constructs = constructs;

  gate.sentinelStable = sentOk;
  gate.sentinelRows = sent.rows;
  gate.sentinelNegative = sent.negative;
  gate.go = gate.go && sentOk;

  console.log('');
  console.log(`哨兵稳定=${sentOk}　→　P0 结论：${gate.go ? 'GO → 进 P1' : 'NO-GO → 走 Plan B'}`);

  fs.writeFileSync(JSON_OUT, JSON.stringify({
    commit: MUYA_COMMIT,
    builtAt: new Date().toISOString(),
    bundle: { bytes: bundle.bytes, gzipBytes: bundle.gzipBytes, buildMs: bundle.ms },
    corpus: prepared.map((c) => ({ id: c.id, kind: c.kind, features: c.features, md: c.md, sentinelText: c.sentinel.text, blocks: c.sentinel.blocks })),
    rows,
    gate,
    pageErrors,
  }, null, 1));
  console.log(`明细已写 ${JSON_OUT}`);
  process.exit(gate.go ? 0 : 1);
}

main().catch((e) => {
  console.error('探针崩了：', e);
  process.exit(3);
});
