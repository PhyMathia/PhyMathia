// ===== 节点全屏渲染态直接编辑（2026-11-18）=====
// 用户要的是「像 Word 一样在渲染状态下改」：点头部「✎ 编辑」进入，正文直接打字/删除，
// 点「保存」把编辑后的 DOM 重新拼成 Markdown 原文写回，点「取消」丢弃。写回走划词
// 加粗同一条链路（_nodeFsBoldWrite：撤销记账／customNodes·harnessNodeOverrides 双轨／
// 读回自检回滚／renderGraphCanvas 同步／落盘）。
// 与加粗的根本区别：加粗是「在原文里定位一小段插 **」，需要字符级偏移映射；整篇编辑
// 不需要定位——退出时从 DOM 单向遍历重新生成全文。原文在编辑期间全程不动，DOM 就是
// 活编辑面（打字/删除/中文输入法/Ctrl+Z 全是浏览器原生行为，无逐键重渲染、无光标跳动）。
// 口径（2026-11-18 用户拍板，2026-11-20 补全）：本页全屏层（11-18）＋新窗口预览页
// （11-20，见文件尾「新窗口渲染态编辑」节——预览窗是哑编辑面，序列化/自检/写回全在
// 主应用，action:'edit' 过桥）；画布卡片不做。显式按钮切换；公式/mermaid/viz 是原子块
// （contenteditable=false：进不去、删就整删，TeX/源码从 annotation 与 data-mermaid-src、
// _vizStore 还原——与加粗的拒绝口径一脉相承）。
// 加载期零副作用（只挂 Esc capture 一个监听）；画布函数运行期 typeof 守卫调用。

let _nodeFsEditSession = null;

// ---------- 资格 ----------

// 与划词加粗同闸（只读／双轨目标／围栏模块都拒绝），额外排除 blank：blank 全屏显示的
// 是剥 XML 分节后的文本，整篇写回会把清洗文本存成 content 丢掉分节结构——加粗的小拼接
// 可以接受（2026-11-17 拍板），整篇重写不行
function _nodeFsEditAvailable(node) {
  if (!node) return false;
  if (node.kind === 'blank') return false;
  if (typeof _nodeFsBoldAvailable !== 'function' || !_nodeFsBoldAvailable(node)) return false;
  return true;
}

function _nodeFsEditActive() {
  return !!_nodeFsEditSession;
}

// ---------- DOM → Markdown 序列化 ----------
// 只遍历、不定位：块级元素按 tag 拼语法，行内元素包定界符，原子块从自身属性还原源码。

// KaTeX → $tex$ / $$tex$$。display 判定与 _nodeFsKatexFragmentText 同口径
// （类名／祖先 .katex-display／MathML <math display="block"> 三认——半截扩整条的
// 克隆片段里没有祖先，只能靠 MathML 认，2026-10-31 T420 实锤）
function _nodeFsEditKatexMd(k) {
  const tex = typeof _nodeFsKatexTex === 'function' ? String(_nodeFsKatexTex(k) || '') : String((k && k.textContent) || '');
  if (!tex) return String((k && k.textContent) || '');
  const display = (k.classList && k.classList.contains('katex-display'))
    || !!(k.closest && k.closest('.katex-display'))
    || !!(k.querySelector && k.querySelector('math[display="block"]'));
  return (display ? '$$' : '$') + tex + (display ? '$$' : '$');
}

// 行内序列化：文本原样、强调包定界、链接/图片保属性、<br> 是 GFM 硬断行
// （marked 默认 breaks:false，单 \n 渲染回软换行会变空格，硬断行必须双空格收尾）
function _nodeFsEditInline(node) {
  if (!node) return '';
  if (node.nodeType === 3) return String(node.nodeValue || '');
  if (node.nodeType !== 1) return '';
  if (node.classList && (node.classList.contains('katex') || node.classList.contains('katex-display'))) {
    return _nodeFsEditKatexMd(node);
  }
  const tag = String(node.tagName || '').toUpperCase();
  if (tag === 'BR') return '  \n';
  if (tag === 'INPUT' || tag === 'SVG' || tag === 'BUTTON') return ''; // UI 件不进正文（勾选框由 li 分支认）
  const inner = _nodeFsEditInlineChildren(node);
  if (tag === 'STRONG' || tag === 'B') return inner ? '**' + inner + '**' : '';
  if (tag === 'EM' || tag === 'I') return inner ? '*' + inner + '*' : '';
  // STRIKE 一并认（591①，2026-11-25）：浏览器原生删除线命令（工具条与右键菜单走同一条）
  // 吐的是 <strike>，此前拆壳取内容＝存完静默丢，与下划线同一类
  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return inner ? '~~' + inner + '~~' : '';
  // 下划线与上下标（591，2026-11-24）：此前走「拆壳取内容」＝存完静默丢。markdown 无
  // 原生记号，走 HTML 直写——marked 原样透传、DOMPurify 默认白名单放行 u/ins/sup/sub，
  // 存回后重开往返校验两侧同形（sig walk 本就认未知 tag，两侧一致）
  if (tag === 'U' || tag === 'INS') return inner ? '<u>' + inner + '</u>' : '';
  if (tag === 'SUP') return inner ? '<sup>' + inner + '</sup>' : '';
  if (tag === 'SUB') return inner ? '<sub>' + inner + '</sub>' : '';
  if (tag === 'CODE') {
    const t = String(node.textContent || '');
    if (!t) return '';
    // 内容自带反引号时换双反引号围（与 CommonMark 行内代码串同口径）
    return (t.indexOf('`') >= 0 ? '`` ' + t + ' ``' : '`' + t + '`');
  }
  if (tag === 'A') {
    const href = node.getAttribute ? String(node.getAttribute('href') || '') : '';
    return '[' + inner + '](' + href + ')';
  }
  if (tag === 'IMG') {
    const alt = node.getAttribute ? String(node.getAttribute('alt') || '') : '';
    const src = node.getAttribute ? String(node.getAttribute('src') || '') : '';
    return '![' + alt + '](' + src + ')';
  }
  return inner; // P/SPAN/未知元素：拆壳取内容
}

function _nodeFsEditInlineChildren(node) {
  let out = '';
  const kids = (node && node.childNodes) || [];
  for (let i = 0; i < kids.length; i++) out += _nodeFsEditInline(kids[i]);
  return out;
}

// mermaid 原码：渲染管线把源码挂在 pre.mermaid-source 的 data-mermaid-src
// （encodeURIComponent(escapeHtml(源码))——render.js 构造时先转实体再编码，数学比较符
// &gt; 这类实体在 mermaid 里会呛 KaTeX，2026-10-01 实锤），还原时反向两步。
function _nodeFsEditMermaidMd(el) {
  const srcEl = el && el.querySelector ? el.querySelector('.mermaid-source') : null;
  let code = '';
  try {
    code = srcEl ? decodeURIComponent(String(srcEl.getAttribute('data-mermaid-src') || '')) : '';
  } catch (e) { code = ''; }
  if (!code) return '';
  if (typeof _unescapeHtmlEntities === 'function') {
    try { code = _unescapeHtmlEntities(code); } catch (e) { /* 保持原样 */ }
  }
  return '```mermaid\n' + code.replace(/\n+$/, '') + '\n```';
}

// viz 源码：卡片 id 就是 _vizStore 的键。_vizStore 里存的是「净化原码＋桥接脚本」的
// 成品 iframe 源（公式/主题/检查/Φ 四座桥由 buildVizCard 注入），写回原文必须剥掉桥——
// 不然保存的源码里长出桥接脚本，下次渲染再注入一遍就是双重桥。
function _nodeFsEditVizMd(el) {
  const id = el && el.id;
  let html = (typeof _vizStore !== 'undefined' && id && _vizStore[id]) || '';
  if (!html) return '';
  // 桥接常量是 render.js 顶层 const（词法全局，不在 window 上），直接按名引用；
  // 沙箱/降级环境下 typeof 兜底跳过
  const strip = (v) => { if (typeof v === 'string' && v) html = html.split(v).join(''); };
  try {
    if (typeof _VIZ_MATH_BRIDGE === 'string') strip(_VIZ_MATH_BRIDGE);
    if (typeof _VIZ_THEME_BRIDGE === 'string') strip(_VIZ_THEME_BRIDGE);
    if (typeof _VIZ_CHECK_BRIDGE === 'string') strip(_VIZ_CHECK_BRIDGE);
    if (typeof _VIZ_PHI_BRIDGE === 'string') strip(_VIZ_PHI_BRIDGE);
    if (typeof _VIZ_SELECTION_BRIDGE === 'string') strip(_VIZ_SELECTION_BRIDGE);
  } catch (e) { /* 认不出桥就整段原样 */ }
  return html.trim() ? '```html\n' + html.replace(/\n+$/, '') + '\n```' : '';
}

// 代码块：语言从 code 的 language-* 类认；内容取 textContent（首尾各去一个换行，
// 围栏自带的换行不回写）
function _nodeFsEditCodeMd(el) {
  const codeEl = el && el.querySelector ? el.querySelector('code') : null;
  let lang = '';
  const m = /language-([\w#+-]+)/.exec(String((codeEl && codeEl.className) || ''));
  if (m) lang = m[1];
  const text = String(((codeEl || el) && (codeEl || el).textContent) || '').replace(/^\n/, '').replace(/\n$/, '');
  return '```' + lang + '\n' + text + '\n```';
}

function _nodeFsEditTableAlign(el) {
  const style = el && el.getAttribute ? String(el.getAttribute('style') || '') : '';
  const m = /text-align\s*:\s*(center|right|left)/i.exec(style);
  return m ? m[1].toLowerCase() : '';
}

// 管道表：首行（thead 的 tr，没有 thead 就第一行）当表头，对齐从 th 的 style 认
function _nodeFsEditTableMd(el) {
  const rows = [];
  const headAligns = [];
  const kids = (el && el.childNodes) || [];
  for (let i = 0; i < kids.length; i++) {
    const seg = kids[i];
    if (!seg || seg.nodeType !== 1) continue;
    const segTag = String(seg.tagName || '').toUpperCase();
    if (segTag !== 'THEAD' && segTag !== 'TBODY' && segTag !== 'TR') continue;
    const trs = segTag === 'TR' ? [seg] : Array.prototype.filter.call(seg.childNodes || [], c => c && c.nodeType === 1 && String(c.tagName || '').toUpperCase() === 'TR');
    for (let r = 0; r < trs.length; r++) {
      const isHeadRow = segTag === 'THEAD' || (segTag !== 'TBODY' && rows.length === 0);
      const cells = [];
      const trKids = (trs[r].childNodes || []);
      for (let c = 0; c < trKids.length; c++) {
        const td = trKids[c];
        if (!td || td.nodeType !== 1) continue;
        const tdTag = String(td.tagName || '').toUpperCase();
        if (tdTag !== 'TD' && tdTag !== 'TH') continue;
        // 单元格里的 | 与 \ 必须转义（591，2026-11-24）：多出的管道会被当列分隔撑坏
        // 表格（绝对值 |x| 手打进单元格即中招），自检②只比可见文本拦不住；转义后
        // marked 按字面还原（\| → |），往返同形
        cells.push(_nodeFsEditInlineChildren(td).replace(/\s*\n\s*/g, ' ').trim()
          .replace(/\\/g, '\\\\').replace(/\|/g, '\\|'));
        if (isHeadRow) headAligns.push(_nodeFsEditTableAlign(td));
      }
      if (cells.length) rows.push(cells);
    }
  }
  if (!rows.length) return '';
  const width = Math.max.apply(null, rows.map(r => r.length));
  const pad = (row) => { while (row.length < width) row.push(''); return row; };
  const sep = [];
  for (let i = 0; i < width; i++) {
    const a = headAligns[i] || '';
    sep.push(a === 'center' ? ':---:' : (a === 'right' ? '---:' : '---'));
  }
  const lines = [pad(rows[0]).map(c => c).join(' | ')];
  lines[0] = '| ' + lines[0] + ' |';
  lines.push('| ' + sep.join(' | ') + ' |');
  for (let r = 1; r < rows.length; r++) lines.push('| ' + pad(rows[r]).join(' | ') + ' |');
  return lines.join('\n');
}

// 列表：li 内容拼一行（嵌套 UL/OL 拆出去按层级缩进，缩进量对齐标记宽——CommonMark
// 要求续行/子级缩到内容列，`1. ` 三字符就缩三格）
function _nodeFsEditListMd(el) {
  const ordered = String((el && el.tagName) || '').toUpperCase() === 'OL';
  let idx = 1;
  const startAttr = el && el.getAttribute ? parseInt(el.getAttribute('start') || '1', 10) : 1;
  if (Number.isFinite(startAttr) && startAttr > 0) idx = startAttr;
  const lines = [];
  const items = []; // 每个 li 的行数组（591③：松散列表要按项插空行，先攒再拼）
  const kids = (el && el.childNodes) || [];
  for (let i = 0; i < kids.length; i++) {
    const li = kids[i];
    if (!li || li.nodeType !== 1 || String(li.tagName || '').toUpperCase() !== 'LI') continue;
    const parts = [];
    const nested = [];
    let task = '';
    const liKids = (li.childNodes || []);
    for (let j = 0; j < liKids.length; j++) {
      const c = liKids[j];
      if (c && c.nodeType === 1) {
        const t = String(c.tagName || '').toUpperCase();
        if (t === 'UL' || t === 'OL') { nested.push(c); continue; }
        if (t === 'INPUT') {
          const isBox = (c.getAttribute && c.getAttribute('type')) === 'checkbox';
          if (isBox) task = (c.checked === true || (c.getAttribute && c.getAttribute('checked') != null)) ? '[x] ' : '[ ] ';
          continue;
        }
      }
      parts.push(_nodeFsEditInline(c));
    }
    const marker = (ordered ? idx + '. ' : '- ') + task;
    idx++;
    const content = parts.join('').replace(/^\s+/, '').replace(/\s+$/, '');
    const itemLines = [marker + content];
    const pad = ' '.repeat(marker.length);
    for (let n = 0; n < nested.length; n++) {
      const nl = _nodeFsEditListMd(nested[n]).split('\n');
      for (let l = 0; l < nl.length; l++) itemLines.push(pad + nl[l]);
    }
    items.push(itemLines);
  }
  // 松散列表（591③）：li 里直接包 p/div 的（AI 写的空行分隔列表、marked 的产物）按
  // markdown 松散口径拼——项与项之间空一行。紧排会渲染回 li 包 p（入场往返校验两侧
  // 不同形、进不了编辑）；空行分隔 marked 才认回「松散」，两侧同形
  let loose = false;
  for (let i = 0; i < kids.length; i++) {
    const li = kids[i];
    if (!li || li.nodeType !== 1 || String(li.tagName || '').toUpperCase() !== 'LI') continue;
    const lk = li.childNodes || [];
    for (let j = 0; j < lk.length; j++) {
      const t = lk[j] && lk[j].nodeType === 1 ? String(lk[j].tagName || '').toUpperCase() : '';
      if (t === 'P' || t === 'DIV') { loose = true; break; }
    }
    if (loose) break;
  }
  for (let i = 0; i < items.length; i++) {
    if (loose && i > 0) lines.push('');
    for (let l = 0; l < items[i].length; l++) lines.push(items[i][l]);
  }
  return lines.join('\n');
}

// 单个块级元素 → markdown
function _nodeFsEditBlockMd(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.classList && el.classList.contains('mermaid-container')) return _nodeFsEditMermaidMd(el);
  if (el.classList && el.classList.contains('viz-card')) return _nodeFsEditVizMd(el);
  const tag = String(el.tagName || '').toUpperCase();
  if (/^H[1-6]$/.test(tag)) {
    const inner = _nodeFsEditInlineChildren(el).replace(/\s+$/, '');
    return inner ? '#'.repeat(parseInt(tag.charAt(1), 10)) + ' ' + inner : '';
  }
  if (tag === 'P' || tag === 'DIV') return _nodeFsEditFlowMd(el);
  if (tag === 'UL' || tag === 'OL') return _nodeFsEditListMd(el);
  if (tag === 'BLOCKQUOTE') {
    const inner = _nodeFsEditFlowMd(el);
    if (!inner) return '';
    // 内层若是嵌套引用（已带 '> '），外层只加一格前缀，避免出现 '> > '
    return inner.split('\n').map(l => (l.indexOf('> ') === 0 ? '>' + l : '> ' + l)).join('\n');
  }
  if (tag === 'PRE') return _nodeFsEditCodeMd(el);
  if (tag === 'TABLE') return _nodeFsEditTableMd(el);
  if (tag === 'HR') return '---';
  return _nodeFsEditInlineChildren(el);
}

const NODE_FS_EDIT_BLOCK_TAGS = /^P$|^DIV$|^H[1-6]$|^UL$|^OL$|^BLOCKQUOTE$|^PRE$|^TABLE$|^HR$/;

// 容器的子节点流 → markdown：块级展开、行内攒段、空段丢弃，块间空行分隔
function _nodeFsEditFlowMd(container) {
  const out = [];
  let buf = [];
  const flush = () => {
    const t = buf.join('').replace(/^\s+/, '').replace(/\s+$/, '');
    if (t) out.push(t);
    buf = [];
  };
  const kids = (container && container.childNodes) || [];
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    const isBlock = c && c.nodeType === 1
      && (NODE_FS_EDIT_BLOCK_TAGS.test(String(c.tagName || '').toUpperCase())
        || (c.classList && (c.classList.contains('mermaid-container') || c.classList.contains('viz-card'))));
    if (!isBlock) { buf.push(_nodeFsEditInline(c)); continue; }
    flush();
    const md = _nodeFsEditBlockMd(c);
    if (md) out.push(md);
  }
  flush();
  return out.join('\n\n');
}

// 入口＝整篇序列化
function _nodeFsSerializeContent(root) {
  return _nodeFsEditFlowMd(root);
}

// ---------- 落盘前的两道自检 ----------

// ①入场往返校验：入场前先拿「当前 DOM 拼回的 markdown」与原文各过一遍 renderMarkdown，
// 块级签名逐点比对——序列化器不认识的构造当场现形，宁可不让进编辑，不许「改完存出来
// 缺一块」。渲染器缺席（沙箱/降级）返回 ''＝放行（宁宽进严出：保存侧还有可见文本自检）
function _nodeFsEditSigNorm(text) {
  return String(text || '').replace(/\s+/g, ' ').replace(/\${1,2}/g, '$').trim();
}

function _nodeFsEditSigWalk(el) {
  const out = [];
  const walk = (node) => {
    const kids = (node && node.childNodes) || [];
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.nodeType === 3) {
        const t = _nodeFsEditSigNorm(c.nodeValue);
        if (t) out.push('#' + t);
        continue;
      }
      if (c.nodeType !== 1) continue;
      const cls = c.classList || { contains: () => false };
      if (cls.contains('mermaid-container')) {
        const srcEl = c.querySelector ? c.querySelector('.mermaid-source') : null;
        out.push('MERMAID|' + (srcEl ? String(srcEl.getAttribute('data-mermaid-src') || '') : ''));
        continue;
      }
      if (cls.contains('viz-card')) {
        const v = (typeof _vizStore !== 'undefined' && c.id && _vizStore[c.id]) || '';
        out.push('VIZ|' + String(v).length);
        continue;
      }
      if (cls.contains('katex') || cls.contains('katex-display')) {
        const tex = typeof _nodeFsKatexTex === 'function' ? (_nodeFsKatexTex(c) || '') : '';
        out.push('K|' + _nodeFsEditSigNorm(tex || c.textContent));
        continue;
      }
      out.push(String(c.tagName || '?').toUpperCase());
      walk(c);
    }
  };
  walk(el);
  return out.join('\u0001');
}

function _nodeFsEditSignature(src) {
  let html = '';
  try { html = renderMarkdown(String(src || ''), {}); } catch (e) { return null; }
  if (!html) return null;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return _nodeFsEditSigWalk(holder);
}

function _nodeFsEditRoundTripDiff(src, domMd) {
  if (typeof renderMarkdown !== 'function') return '';
  const a = _nodeFsEditSignature(src);
  const b = _nodeFsEditSignature(domMd);
  if (a === null || b === null) return '';
  return a === b ? '' : 'round-trip';
}

// ②保存可见文本自检：防序列化静默丢块。两边都取「渲染后的可见文字」再按加粗那套
// 同管归一比对——左边＝拼回的 markdown 重渲一遍（renderMath 落定后折公式），右边＝
// 编辑后 DOM 克隆（同管处理）。md 语法记号（#/-/>/表格管道）只活在左边原文里，拿原文
// 直接撞 DOM 纯文本会把含结构的保存整批拒掉（真机实锤 2026-11-20：本页全屏与新窗口
// 同病，标题/列表/引用/公式一进自检就「有内容没能对上」）；KaTeX 不折的话 MathML×2＋
// 视觉层三份文本也永远对不上。原子块（mermaid/viz/pre/img）文本两边同摘、家数单独
// 比对——序列化把整块弄丢时家数先现形。渲染器缺席放行（宁宽进严出，同入场口径）。
// 不一致就拒存、留在编辑态自己改
function _nodeFsEditAtomicCounts(el) {
  const c = (sel) => { try { return el.querySelectorAll(sel).length; } catch (e) { return 0; } };
  return [c('.mermaid-container'), c('.viz-card'), c('pre'), c('img')].join('/');
}

// 右侧/左侧共用的取文管：整树克隆由调用方负责（本函数吃克隆，绝不碰活 DOM）——
// 折公式成 $tex$/$$tex$$，摘掉 mermaid/viz/pre/img/svg/input/button 的渲染字形，再按
// _nodeFsEditBlockText 取字（2026-11-25 起不再直接取 textContent，见该函数注释）
function _nodeFsEditFoldVisible(clone) {
  if (typeof _nodeFsKatexFragmentText === 'function') _nodeFsKatexFragmentText(clone, true);
  const nodes = clone.querySelectorAll('.mermaid-container, .viz-card, pre, img, input, svg, button');
  for (let i = nodes.length - 1; i >= 0; i--) {
    try { if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]); } catch (e) { /* 沙箱兜底 */ }
  }
  return _nodeFsEditBlockText(clone);
}

// 块边界＝分隔（591①，2026-11-25 真机实锤的老 bug）：对账两侧的「可见文字」此前直接取
// textContent，块与块之间有没有空白全看渲染器当时吐没吐换行——marked 的产物块间带 \n，
// 而浏览器编辑时新造的块（段落中回车、列表项末回车、标题后回车）彼此之间没有空白节点：
// 右侧「甲乙」对左侧「甲 乙」，一回车就「有内容没能对上」存不了。空白文本节点不是内容、
// 块边界才是——这里在进/出块级元素处各补一个换行，两侧同一把尺，块间有没有空白节点
// 不再影响结论；块内行内文字的空格照旧逐字比（真丢了空格仍然拦）。
// 假 DOM（冒烟）没有 childNodes 时退回 textContent
const NODE_FS_EDIT_BLOCK_SEP = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|THEAD|TBODY|TR|TH|TD|HR|DL|DT|DD|BR)$/;
function _nodeFsEditBlockText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return String(node.nodeValue != null ? node.nodeValue : (node.textContent || ''));
  if (node.nodeType !== 1) return '';
  const kids = node.childNodes;
  if (!kids) return String(node.textContent || '');
  const sep = NODE_FS_EDIT_BLOCK_SEP.test(String(node.tagName || '').toUpperCase());
  let out = sep ? '\n' : '';
  for (let i = 0; i < kids.length; i++) out += _nodeFsEditBlockText(kids[i]);
  if (sep) out += '\n';
  return out;
}

function _nodeFsEditVisibleFacts(container) {
  if (!container || typeof container.cloneNode !== 'function' || typeof _nodeFsKatexFragmentText !== 'function') return null;
  let clone = null;
  try { clone = container.cloneNode(true); } catch (e) { return null; }
  let text = '';
  try { text = _nodeFsEditFoldVisible(clone); } catch (e) { text = ''; }
  return { text, counts: _nodeFsEditAtomicCounts(clone) };
}

// 逐块取事实（591④，2026-11-25）：把容器的顶层子节点逐个套 _nodeFsEditVisibleFacts 同款
// 管道（折公式、摘原子块、块边界取字、原子家数），返回数组供逐块对账。ei＝元素序号
// （container.children 的下标）：childNodes 里夹着渲染器吐的空白文本节点，按 childNodes
// 计数会和修补器取元素的 children 错位（实锤：轻则查错块、重则 undefined 崩保存）。
// 空段（没文字也没原子）记 empty——序列化器本来就不产出空块，两侧先滤空再对齐
function _nodeFsEditChildFactsList(container) {
  if (!container || !container.childNodes || typeof document.createElement !== 'function') return null;
  const out = [];
  const kidsArr = container.childNodes;
  let ei = 0;
  for (let i = 0; i < kidsArr.length; i++) {
    const c = kidsArr[i];
    let facts = null;
    if (c.nodeType === 1) {
      const holder = document.createElement('div');
      try { holder.appendChild(c.cloneNode(true)); } catch (e) { return null; }
      facts = _nodeFsEditVisibleFacts(holder);
    } else if (c.nodeType === 3) {
      facts = { text: String(c.nodeValue != null ? c.nodeValue : ''), counts: '0/0/0/0' };
    } else continue;
    if (!facts) return null;
    const text = (typeof _nodeFsBoldScan === 'function') ? _nodeFsBoldScan(facts.text).text : facts.text;
    const isEl = c.nodeType === 1;
    out.push({ text, counts: String(facts.counts || ''), ei: isEl ? ei : -1, empty: !text && String(facts.counts || '') === '0/0/0/0' });
    if (isEl) ei++;
  }
  return out;
}

// 首个对不上的块（591④「拒存指明哪段」）：两侧＝拼回 md 重渲的顶层块流 vs 编辑 DOM 的
// 顶层块流，滤空后逐块比对可见文字与原子家数，返回 { domIndex, quote }——domIndex 是
// DOM 侧子节点序号（转义修补要用），quote 是那块开头的可见文字（toast 里指路用）。
// 全对上返回 null。渲染器缺席返回 null（宁宽进严出，与旧口径一致）
function _nodeFsEditMismatchBlock(next, domContainer) {
  if (typeof _nodeFsBoldScan !== 'function' || typeof renderMarkdown !== 'function' || typeof renderMath !== 'function') return null;
  let left = null;
  try {
    const holder = document.createElement('div');
    holder.innerHTML = renderMarkdown(String(next || ''), {});
    try { renderMath(holder); } catch (e0) { /* 公式折不动：放行，宁宽进严出 */ }
    left = _nodeFsEditChildFactsList(holder);
  } catch (e) { return null; }
  const right = _nodeFsEditChildFactsList(domContainer);
  if (!left || !right) return null;
  const L = left.filter((x) => !x.empty);
  const R = right.filter((x) => !x.empty);
  const n = Math.max(L.length, R.length);
  for (let i = 0; i < n; i++) {
    const a = L[i];
    const b = R[i];
    if (!a || !b || a.text !== b.text || a.counts !== b.counts) {
      const src = b || a;
      // domIndex 用元素序号 ei（修补器按 container.children 取块）；行内碎片/顶层裸文本＝-1
      const domIndex = b ? b.ei : -1;
      let ordinal = 1;
      for (let k = 0; k < right.length && right[k] !== b; k++) { if (!right[k].empty) ordinal++; }
      return { domIndex, ordinal, quote: String((src && src.text) || '').replace(/\s+/g, ' ').trim().slice(0, 12) };
    }
  }
  return null;
}

// 按字面转义（591④ 拍板：结构操作全走工具条，手打记号就是普通文字）。mode：
// 'struct'＝行首结构记号（#/引用/列表/序号/围栏）前加反斜杠；'inline'＝成对的行内记号
// （*_~`）逐个转义；'both'＝两样都来。shell＝这个块自己的结构壳（'list'/'quote'/'head'，
// 正文块传 ''）——为非空时行首的壳记号先剥掉、只转义壳后面的内容：壳是结构本身不能动，
// 且壳型按块的 tag 一层一层传，不用贪心正则猜（猜会把内容里的 `#` 误当成壳）。产出是否
// 真的「渲染回去和 DOM 同形」由调用方重跑对账判定——这里只管生成候选。
function _nodeFsEditEscapeChunkMd(md, mode, shell) {
  const lines = String(md || '').split('\n');
  const shellRe = shell === 'list' ? /^(\s*(?:[-+*]\s+|\d{1,9}[.)]\s+))/
    : shell === 'quote' ? /^(\s*(?:>\s?)+)/
      : shell === 'head' ? /^(#{1,6}\s)/
        : null;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let prefix = '';
    let rest = lines[i];
    if (shellRe) {
      const pm = shellRe.exec(rest);
      prefix = pm ? pm[1] : '';
      rest = rest.slice(prefix.length);
    }
    if (mode === 'struct' || mode === 'both') {
      rest = rest.replace(/^(#{1,6})(?=\s)/, (m0) => '\\' + m0.split('').join('\\'));
      rest = rest.replace(/^>/, '\\>');
      rest = rest.replace(/^([-+*])(?=\s)/, '\\$1');
      rest = rest.replace(/^(\d{1,9})([.)])(?=\s)/, '$1\\$2');
      rest = rest.replace(/^```/, '\\`\\`\\`');
    }
    if (mode === 'inline' || mode === 'both') {
      rest = rest.replace(/([*_~`])/g, '\\$1');
    }
    out.push(prefix + rest);
  }
  return out.join('\n');
}

// 逐子节点的序列化（转义修补的落点）：与 _nodeFsEditFlowMd 同一趟走法，但每个顶层子节点
// 各产一块（行内碎片并进同一段、owner 记它属于哪个元素的序号，与 _nodeFsEditChildFactsList
// 的 ei 同一把尺），md 拼法与整篇序列化一致
function _nodeFsSerializeAligned(container) {
  const chunks = [];
  const owner = [];
  let buf = [];
  let bufOwner = -1;
  const flush = () => {
    const t = buf.join('').replace(/^\s+/, '').replace(/\s+$/, '');
    if (t) { chunks.push(t); owner.push(bufOwner); }
    buf = [];
  };
  const kidsArr = (container && container.childNodes) || [];
  let ei = 0;
  for (let i = 0; i < kidsArr.length; i++) {
    const c = kidsArr[i];
    const isBlock = c && c.nodeType === 1
      && (NODE_FS_EDIT_BLOCK_TAGS.test(String(c.tagName || '').toUpperCase())
        || (c.classList && (c.classList.contains('mermaid-container') || c.classList.contains('viz-card'))));
    if (!isBlock) {
      if (c.nodeType === 1 && bufOwner < 0) bufOwner = ei;
      buf.push(_nodeFsEditInline(c));
      if (c.nodeType === 1) ei++;
      continue;
    }
    flush();
    const md = _nodeFsEditBlockMd(c);
    if (md) { chunks.push(md); owner.push(ei); }
    ei++;
  }
  flush();
  return { chunks, owner, md: chunks.join('\n\n') };
}

// 序列化＋按字面修补一条龙（591④）：先照常拼回，对不上账就定位那一块、按「结构记号→
// 行内记号→双管齐下」三档顺序生成转义候选、真变了 md 才收、收完立刻重跑对账——同一块
// 还有别的记号下一轮接着转，别的块也轮得到（一篇里可以有多个坏块，比如同时手打了 -
// 和 1.：修补档位必须按块轮转，不能挂在全局轮数上，否则第二块永远等不到自己的档）。
// inline/both 不是幂等转义（已转过的 * 再转会双反斜杠），收过就不重复试。外层带预算，
// 六轮修不动才如实报 bad（带块位置与开头文字）。转义只落在正文/列表/引用这类「可修」
// 的块上；代码块/图/可视化是逐字还原的原子块，对不上＝结构性问题，转义只会越修越坏，
// 直接拒。渲染器缺席（沙箱）＝不修补直接放行，旧口径不变
function _nodeFsSerializeVerified(container) {
  const base = _nodeFsSerializeContent(container);
  if (typeof renderMarkdown !== 'function' || typeof _nodeFsBoldScan !== 'function'
    || typeof renderMath !== 'function' || typeof document.createElement !== 'function') {
    return { md: base, bad: null };
  }
  const al = _nodeFsSerializeAligned(container);
  let md = al.md;
  let bad = _nodeFsEditMismatchBlock(md, container);
  const modes = ['struct', 'inline', 'both'];
  const triedByChunk = {}; // 块序 → 已收过的档（防 inline/both 叠转）
  for (let round = 0; round < 6 && bad; round++) {
    let ci = -1;
    for (let k = 0; k < al.owner.length; k++) { if (al.owner[k] === bad.domIndex) { ci = k; break; } }
    if (ci < 0) break; // 对不上的是行内碎片/顶层裸节点：转义落不进去，如实拒
    const el = container.children[bad.domIndex];
    const tag = el && el.nodeType === 1 ? String(el.tagName || '').toUpperCase() : '';
    if (tag === 'PRE' || (el.classList && (el.classList.contains('mermaid-container') || el.classList.contains('viz-card')))) break;
    // 壳型按块的 tag 定（一层壳一套正则，转义只打壳后内容）；正文块（P/DIV）行首即内容
    const shell = /^(UL|OL)$/.test(tag) ? 'list'
      : tag === 'BLOCKQUOTE' ? 'quote'
        : /^H[1-6]$/.test(tag) ? 'head'
          : ''; // 表格/其余：行首多是管道/无壳，转义记号不命中，无害
    const tried = triedByChunk[ci] || (triedByChunk[ci] = []);
    const inlineSpent = tried.indexOf('inline') >= 0 || tried.indexOf('both') >= 0; // inline 不幂等：收过（含 both 里捎带的）就封死，防越转越多
    let adopted = null;
    for (let mi = 0; mi < modes.length && !adopted; mi++) {
      const mode = modes[mi];
      if (mode !== 'struct' && inlineSpent) continue;
      const cand = al.chunks.slice();
      cand[ci] = _nodeFsEditEscapeChunkMd(al.chunks[ci], mode, shell);
      const joined = cand.join('\n\n');
      if (joined === md) continue; // 这档变不出新 md（多半已转过/没这种记号）：换下一档
      tried.push(mode);
      al.chunks = cand; // 收下这档，同块下一轮在它基础上加码
      md = joined;
      adopted = true;
    }
    if (!adopted) break; // 三档都变不出新 md：这一块修不动，如实拒
    bad = _nodeFsEditMismatchBlock(md, container);
  }
  return { md, bad };
}

// 拒存指路的文案（两处编辑面同一句式）：第 N 段＝滤空后的内容块序号，引开头文字帮定位
function _nodeFsEditBadMessage(bad) {
  if (!bad) return '这次改动保存不了：有内容没能对上，检查刚改的部分';
  const where = bad.ordinal ? '第 ' + bad.ordinal + ' 段' : '';
  const quote = bad.quote ? '「' + bad.quote + '…」' : '';
  return '这次改动保存不了：' + (where || '有一段') + quote + '对不上——试试删掉这段重打';
}

// （旧 _nodeFsEditVisibleMismatch 整批对账已于 2026-11-25 拆成 _nodeFsEditMismatchBlock
// 逐块定位＋_nodeFsSerializeVerified 转义修补一条龙，全屏保存/桥上保存/入场校验同一把尺）

// ---------- 编辑会话 ----------

function _nodeFsEditToast(msg) {
  if (typeof showToast === 'function') showToast(msg);
}

// 编辑头部保存/取消：方形图标钮（2026-12-09 用户拍板）。图标取 UI_ICON_SVG，缺表回落 ✓/×；
// data-node-fs-save / data-node-fs-cancel 给真机脚本稳定选择器，不再靠「保存」两个字找按钮。
function _nodeFsEditHeadButtonsHtml() {
  const icons = typeof UI_ICON_SVG !== 'undefined' ? UI_ICON_SVG : {};
  const save = icons.check || '✓';
  const cancel = icons.close || '×';
  return '<button type="button" class="graph-node-fs-edit-btn" data-node-fs-save onclick="saveNodeFsEdit()"'
    + ' title="保存并写回节点" aria-label="保存并写回节点"><span class="graph-node-fs-edit-ico" aria-hidden="true">' + save + '</span></button>'
    + '<button type="button" class="graph-node-fs-edit-btn" data-node-fs-cancel onclick="cancelNodeFsEdit()"'
    + ' title="放弃这次改动" aria-label="放弃这次改动"><span class="graph-node-fs-edit-ico" aria-hidden="true">' + cancel + '</span></button>';
}

// 保存期间的忙态：两枚都禁用，保存钮换成小转圈（CSS 画，不再换「保存中…」文字）。
function _nodeFsEditHeadBusy(on) {
  if (typeof document === 'undefined' || !document.querySelector) return;
  const save = document.querySelector('.graph-node-fs-head-actions [data-node-fs-save]');
  if (save) {
    save.disabled = !!on;
    if (save.classList) save.classList.toggle('is-busy', !!on);
  }
  const cancel = document.querySelector('.graph-node-fs-head-actions [data-node-fs-cancel]');
  if (cancel) cancel.disabled = !!on;
}

// ---------- 编辑引擎分派与 v2 壳（Muya P3，2026-12-09） ----------
// 开关读侧在 config.js（nodeEditEngineMode）：缺键/其他值＝v1，显式 'muya' 才走 v2。
// v1 的入场/序列化/键盘/三选条一行不动；v2 只换“正文编辑面”，保存仍交给下面的
// saveNodeFsEdit → _nodeFsBoldWrite 同一条写回链路。
const NODE_FS_MUYA_JS = '/dist/muya.js';
const NODE_FS_MUYA_CSS = '/dist/muya.css';
const NODE_FS_MUYA_SKIN_CSS = '/dist/muya-skin.min.css';
let _nodeFsMuyaLoad = null;

// 皮肤与 vendor CSS 分开懒加载：vendor 是上游原样产物，皮肤是本地覆盖层。
// 两者都不带 ?v=（服务端 no-cache+ETag），插入顺序保证皮肤最后进文档。
function _nodeFsEnsureMuyaSkin() {
  if (typeof document === 'undefined' || !document.createElement) return;
  try {
    if (document.querySelector('link[data-node-fs-muya-skin]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = NODE_FS_MUYA_SKIN_CSS;
    link.setAttribute('data-node-fs-muya-skin', '1');
    // 皮肤失败不挡编辑：至少 vendor 默认样式还能用
    link.onerror = () => {};
    document.head.appendChild(link);
  } catch (e) { /* 沙箱/无 head：没有皮肤也能编辑 */ }
}

// 真机回归/调试入口：设置页写侧统一走 config.js 的 setNodeEditEngineMode。
// 只写存储，不改当前会话；切换后下一次开编辑生效。
function _nodeFsEditEngineSet(mode) {
  if (typeof setNodeEditEngineMode === 'function') return setNodeEditEngineMode(mode);
  try {
    localStorage.setItem(STORAGE_KEY_NODE_EDIT_ENGINE, mode === 'muya' ? 'muya' : 'v1');
    return true;
  } catch (e) { return false; }
}

// 懒加载 Muya ESM bundle + 样式（P1 产物）。dist 没有把内容哈希注进 app.js，这里
// 不带 ?v=：服务端对无指纹静态资源走 no-cache+ETag，每页只在首次开 v2 时协商一次；
// 带错哈希反而会让浏览器把旧 bundle 当 immutable 缓存一年。
function _nodeFsEnsureMuya() {
  if (typeof window !== 'undefined' && window.Muya) {
    _nodeFsEnsureMuyaSkin();
    return Promise.resolve(window.Muya);
  }
  if (_nodeFsMuyaLoad) return _nodeFsMuyaLoad;
  _nodeFsMuyaLoad = new Promise((resolve, reject) => {
    let done = false;
    const finish = (ok, err) => {
      if (done) return;
      done = true;
      if (ok && typeof window !== 'undefined' && window.Muya) { resolve(window.Muya); return; }
      _nodeFsMuyaLoad = null;
      reject(err || new Error('Muya 编辑器加载失败'));
    };
    try {
      if (!document.querySelector('link[data-node-fs-muya]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = NODE_FS_MUYA_CSS;
        link.setAttribute('data-node-fs-muya', '1');
        // 样式失败不挡编辑；皮肤另有一支 link，顺序上后加载
        link.onerror = () => {};
        document.head.appendChild(link);
      }
      _nodeFsEnsureMuyaSkin();
      const script = document.createElement('script');
      script.type = 'module';
      script.async = true;
      script.src = NODE_FS_MUYA_JS;
      script.onload = () => finish(true);
      script.onerror = () => finish(false, new Error('Muya 脚本加载失败：' + NODE_FS_MUYA_JS));
      document.head.appendChild(script);
    } catch (e) { finish(false, e); }
  });
  return _nodeFsMuyaLoad;
}

// v2 工具条（P5）：复用 v1 的 .nfs-fmt 视觉 kit，动作改走 Muya 公共 API。
// v1 的 node-fs-fmt.js 是对 contenteditable DOM 直接 execCommand／改 DOM 的，
// Muya 的正文是块模型＋snabbdom 重渲，那套 DOM 命令会与模型打架；因此这里只
// 借皮不借行为：format/updateParagraph 都让 Muya 自己改模型，再 focus 回去。
function _nodeFsMuyaSafeUrl(u) {
  const s = String(u == null ? '' : u).replace(/^\s+|\s+$/g, '');
  if (!s) return '';
  if (/^(javascript|data|vbscript)\s*:/i.test(s)) return null;
  let out = s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && s.charAt(0) !== '#' && s.charAt(0) !== '/') out = 'https://' + s;
  return out.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

// 光标所在段落的类型（供下拉回显）：列表/引用优先于内层 p——Muya 的 affiliation
// 从近到远排，列表项里同时有 p、li、ul 三层，取 p 会把「无序列表」误显成正文。
function _nodeFsMuyaBlockType(sel) {
  const aff = sel && Array.isArray(sel.affiliation) ? sel.affiliation : [];
  const blocks = aff.filter((b) => b && b.type);
  const has = (t) => blocks.some((b) => b.type === t);
  if (has('ul')) {
    const ul = blocks.find((b) => b.type === 'ul');
    return ul.listType === 'task' ? 'ul-task' : 'ul-bullet';
  }
  if (has('ol')) return 'ol-order';
  if (has('blockquote')) return 'blockquote';
  if (has('pre')) return 'pre';
  const heading = blocks.find((b) => /^h[1-6]$/.test(b.type));
  if (heading) return 'heading ' + heading.type.slice(1);
  return 'paragraph';
}

// Muya 的占位文案（空段/代码语言/图片）默认英文：vendor 把回退值写死在 I18nCSS
// 里，并挂到 :root 的 CSS 变量上。构造时传一份最小中文字典；未列出的 key 原样
// 返回，I18nCSS 会用自己的英文默认值兜底（不会把 key 名画到界面上）。
const NODE_FS_MUYA_I18N = {
  'editor.type-at-to-insert': '输入 @ 插入',
  'editor.input-footnote-definition': '输入脚注定义',
  'editor.input-yaml-front-matter': '输入 YAML Front Matter',
  'editor.input-language-identifier': '输入语言标识（如 js）',
  'editor.input-mathematical-formula': '输入数学公式',
  'editor.fence': '围栏',
  'editor.indent': '缩进',
  'editor.click-to-add-image': '点击添加图片',
  'editor.load-image-failed': '图片加载失败',
  'editor.copyContent': '复制',
  'editor.emptyDiagramBlock': '空图表块',
  'editor.emptyHtmlBlock': '空 HTML 块',
  'editor.emptyMathFormula': '空公式块',
  'editor.emptyMermaidBlock': '空 Mermaid 块',
  'editor.invalidMathFormula': '公式无效',
  'editor.loading': '加载中…',
  'edit.undo': '撤销',
  'edit.redo': '重做',
  'edit.cut': '剪切',
  'edit.copy': '复制',
  'edit.paste': '粘贴',
  'edit.selectAll': '全选',
};
function _nodeFsMuyaT(key) {
  return Object.prototype.hasOwnProperty.call(NODE_FS_MUYA_I18N, key) ? NODE_FS_MUYA_I18N[key] : key;
}

function _nodeFsMuyaFmtMount(session) {
  if (!session || !session.muya || typeof document === 'undefined' || !document.createElement) return null;
  const muya = session.muya;
  const host = muya.container && muya.container.parentNode ? muya.container.parentNode : null;
  if (!host) return null;
  const bar = document.createElement('div');
  bar.className = 'nfs-fmt nfs-fmt--muya aurora-glass aurora-glass--compact';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '格式');
  const icons = typeof UI_ICON_SVG !== 'undefined' ? UI_ICON_SVG : {};
  const iconOf = (name) => (typeof icons[name] === 'string' && icons[name] ? icons[name] : '');
  const LINK_SVG = iconOf('link') || '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';
  const btn = (name, title, inner, cls, toggle) => '<button type="button" class="nfs-fmt-b' + (cls ? ' ' + cls : '') + '" data-muya-fmt="' + name
    + '" title="' + title + '" aria-label="' + title + '"' + (toggle ? ' aria-pressed="false"' : '') + '>' + inner + '</button>';
  bar.innerHTML = '<div class="nfs-fmt-row">'
    + btn('strong', '加粗', 'B', 'nfs-fmt-g nfs-fmt-bold', true)
    + btn('em', '斜体', 'I', 'nfs-fmt-g nfs-fmt-italic', true)
    + btn('del', '删除线', 'S', 'nfs-fmt-g nfs-fmt-strike', true)
    + btn('inline_code', '行内代码', '&lt;/&gt;', 'nfs-fmt-mono', true)
    + btn('link', '链接', LINK_SVG, 'nfs-fmt-icon', true)
    + '<span class="nfs-fmt-sep"></span>'
    + '<select class="nfs-fmt-block" title="段落类型" aria-label="段落类型">'
    + '<option value="">段落类型</option><option value="paragraph">正文</option>'
    + '<option value="heading 1">标题 1</option><option value="heading 2">标题 2</option><option value="heading 3">标题 3</option>'
    + '<option value="heading 4">标题 4</option><option value="heading 5">标题 5</option><option value="heading 6">标题 6</option>'
    + '<option value="ul-bullet">无序列表</option><option value="ul-task">待办列表</option><option value="ol-order">有序列表</option>'
    + '<option value="pre">代码块</option><option value="blockquote">引用</option>'
    + '</select>'
    + '<span class="nfs-fmt-sep"></span>'
    + '<button type="button" class="nfs-fmt-b ' + (iconOf('hr') ? 'nfs-fmt-icon' : 'nfs-fmt-txt') + '" data-muya-block="hr"'
    + ' title="插入分隔线" aria-label="插入分隔线">' + (iconOf('hr') || '＋ 分隔线') + '</button>'
    + '</div>'
    + '<div class="nfs-fmt-link" hidden>'
    + '<input type="text" class="nfs-fmt-url" placeholder="链接地址，如 example.com" aria-label="链接地址" spellcheck="false">'
    + '<button type="button" class="nfs-fmt-b ' + (iconOf('check') ? 'nfs-fmt-icon' : 'nfs-fmt-txt') + '" data-muya-link="ok"'
    + ' title="应用链接" aria-label="应用链接">' + (iconOf('check') || '确定') + '</button>'
    + '<button type="button" class="nfs-fmt-b ' + (iconOf('close') ? 'nfs-fmt-icon' : 'nfs-fmt-txt') + '" data-muya-link="no"'
    + ' title="取消" aria-label="取消">' + (iconOf('close') || '取消') + '</button>'
    + '</div>';
  const blockSel = bar.querySelector('.nfs-fmt-block');
  const linkRow = bar.querySelector('.nfs-fmt-link');
  const urlInput = bar.querySelector('.nfs-fmt-url');
  const fmtBtns = Array.prototype.slice.call(bar.querySelectorAll('[data-muya-fmt]'));
  let lastFormats = [];
  let lastSel = null;
  let linkRange = null;
  let linkOn = false;

  const toast = (msg) => { try { _nodeFsEditToast(msg); } catch (e) { /* 沙箱兜底 */ } };
  const syncPressed = () => {
    const on = new Set();
    for (let i = 0; i < lastFormats.length; i++) {
      const f = lastFormats[i];
      if (!f) continue;
      on.add(f.type === 'html_tag' ? String(f.tag || '') : String(f.type || ''));
    }
    linkOn = on.has('link');
    for (let i = 0; i < fmtBtns.length; i++) {
      const b = fmtBtns[i];
      const t = String(b.getAttribute('data-muya-fmt') || '');
      b.setAttribute('aria-pressed', on.has(t) ? 'true' : 'false');
    }
  };
  const syncBlock = () => {
    if (!blockSel || !lastSel) return;
    const v = _nodeFsMuyaBlockType(lastSel);
    try { blockSel.value = v; } catch (e) { /* 沙箱兜底 */ }
  };
  const refresh = () => {
    try { lastSel = muya.getSelection(); } catch (e) { return; }
    syncBlock();
    // Muya 只在键盘路径派发 selectionFormats，鼠标划选后按钮会停在旧态；这里直接
    // 读一次 tokenizer 结果（只读不写块）。链接按钮「已链接→再点拆链」也靠这份状态。
    try {
      if (muya.contentState && typeof muya.contentState.selectionFormats === 'function') {
        const r = muya.contentState.selectionFormats();
        lastFormats = r && Array.isArray(r.formats) ? r.formats : [];
      }
    } catch (e) { /* 块外选区：保留上一次 */ }
    syncPressed();
  };
  const focusEditor = () => { try { muya.focus(); } catch (e) { /* 沙箱兜底 */ } };

  const applyBlock = (value) => {
    const v = String(value || '');
    if (!v) return;
    session.dirty = true;
    try {
      if (v === 'hr') {
        // Muya 的 updateParagraph('hr') 只接受空段落（它的菜单语义是「把空行变成线」）。
        // 工具条按钮在正文里也要能用：先在当前段后开一个空段，再把它变成分隔线。
        muya.insertParagraph('after', '');
        muya.updateParagraph('hr');
      } else {
        muya.updateParagraph(v);
      }
    } catch (e) { toast('这个位置暂时改不了'); }
    focusEditor();
    setTimeout(refresh, 0);
  };
  const closeLink = (refocus) => {
    linkRange = null;
    if (linkRow) linkRow.hidden = true;
    if (refocus) focusEditor();
  };
  const openLink = () => {
    if (linkOn) {
      // 已在链接里：再点一次＝拆链接（与 v1 的「清空地址＝去掉链接」同一语义）
      session.dirty = true;
      try { muya.format('link'); } catch (e) { toast('这个位置暂时改不了'); }
      focusEditor();
      setTimeout(refresh, 0);
      return;
    }
    const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
    let range = null;
    try {
      if (!sel || !sel.rangeCount) throw new Error('no range');
      range = sel.getRangeAt(0);
      if (!range || range.collapsed || !muya.container.contains(range.commonAncestorContainer)) throw new Error('bad range');
    } catch (e) { toast('先选中要加链接的文字'); return; }
    if (lastSel && lastSel.start && lastSel.end && lastSel.start.key !== lastSel.end.key) {
      toast('一次只改一段');
      return;
    }
    linkRange = range.cloneRange();
    if (linkRow) linkRow.hidden = false;
    if (urlInput) {
      urlInput.value = '';
      try { urlInput.focus(); } catch (e) { /* 沙箱兜底 */ }
    }
  };
  const applyLink = () => {
    const url = _nodeFsMuyaSafeUrl(urlInput ? urlInput.value : '');
    if (url === null) { toast('这个链接地址不支持'); try { urlInput.focus(); } catch (e) {} return; }
    if (!url) { closeLink(true); return; }
    if (!linkRange) { closeLink(true); toast('先选中要加链接的文字'); return; }
    session.dirty = true;
    try {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(linkRange);
      muya.container.focus();
      muya.format('link');
      // format('link') 把光标放进 `()`：execCommand 触发 input，让 Muya 按块模型收字
      if (document.execCommand) document.execCommand('insertText', false, url);
    } catch (e) { toast('这个位置暂时改不了'); }
    closeLink(false);
    focusEditor();
    setTimeout(refresh, 0);
  };

  const onFormats = (formats) => {
    lastFormats = Array.isArray(formats) ? formats : [];
    syncPressed();
  };
  const onSel = (sel) => {
    lastSel = sel;
    syncBlock();
  };
  try {
    muya.eventCenter.subscribe('selectionFormats', onFormats);
    muya.eventCenter.subscribe('selectionChange', onSel);
  } catch (e) { /* 事件中心缺席：按钮仍能点，只是不回显 */ }
  // 鼠标划选不派发上面两个事件（只在键盘路径），用文档级 selectionchange 补：
  // rAF 合并连续拖动；链接地址行开着时跳过（输地址不该改写正文选区回显）。
  let selRaf = 0;
  const raf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
  const onDocSel = () => {
    if (linkRow && !linkRow.hidden) return;
    if (selRaf) return;
    selRaf = raf(() => { selRaf = 0; refresh(); });
  };
  try { if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('selectionchange', onDocSel); } catch (e) { /* 沙箱兜底 */ }

  const hands = [];
  const on = (el, ev, fn) => {
    if (!el || !el.addEventListener) return;
    el.addEventListener(ev, fn);
    hands.push([el, ev, fn]);
  };
  on(bar, 'mousedown', (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (b && ev.preventDefault) ev.preventDefault();
  });
  on(bar, 'click', (ev) => {
    const t = ev.target && ev.target.closest ? ev.target : null;
    const fmtBtn = t && t.closest ? t.closest('[data-muya-fmt]') : null;
    if (fmtBtn) {
      if (ev.preventDefault) ev.preventDefault();
      const type = String(fmtBtn.getAttribute('data-muya-fmt') || '');
      if (type === 'link') { openLink(); return; }
      session.dirty = true;
      try { muya.format(type); } catch (e) { toast('这个位置暂时改不了'); }
      focusEditor();
      setTimeout(refresh, 0);
      return;
    }
    const blockBtn = t && t.closest ? t.closest('[data-muya-block]') : null;
    if (blockBtn) {
      if (ev.preventDefault) ev.preventDefault();
      applyBlock(blockBtn.getAttribute('data-muya-block'));
      return;
    }
    const linkBtn = t && t.closest ? t.closest('[data-muya-link]') : null;
    if (linkBtn) {
      if (ev.preventDefault) ev.preventDefault();
      if (String(linkBtn.getAttribute('data-muya-link')) === 'ok') applyLink();
      else closeLink(true);
    }
  });
  on(blockSel, 'change', () => applyBlock(blockSel.value));
  on(urlInput, 'keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); applyLink(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeLink(true); }
  });
  // 编辑态点链接只放光标，不跳转（Muya 自己也会拦，但没挂 linkTools 时别赌它）
  on(muya.container, 'click', (ev) => {
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (a && muya.container.contains(a) && ev.preventDefault) ev.preventDefault();
  });

  const anchor = muya.container;
  if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(bar, anchor);
  refresh();

  return {
    escape() {
      if (!linkRow || linkRow.hidden) return false;
      closeLink(true);
      return true;
    },
    refresh,
    destroy() {
      for (let i = 0; i < hands.length; i++) {
        try { hands[i][0].removeEventListener(hands[i][1], hands[i][2]); } catch (e) { /* 沙箱兜底 */ }
      }
      try {
        muya.eventCenter.unsubscribe('selectionFormats', onFormats);
        muya.eventCenter.unsubscribe('selectionChange', onSel);
      } catch (e) { /* 沙箱兜底 */ }
      try { if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('selectionchange', onDocSel); } catch (e) { /* 沙箱兜底 */ }
      try { if (selRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(selRaf); } catch (e) { /* 沙箱兜底 */ }
      if (bar.parentNode) bar.parentNode.removeChild(bar);
      hands.length = 0;
      lastFormats = [];
      lastSel = null;
      linkRange = null;
    },
  };
}

// v2 入场：与 v1 同一套资格闸＋头部/提示，只把正文换成 Muya。哨兵化在进编辑器前
// 完成；公式/viz/mermaid/表格全部留在 map 里，Muya 只看散文。
function _nodeFsEditOpenV2(nodeId) {
  if (_nodeFsEditSession) return; // 已在编辑（含 v2 加载中）：不叠会话
  const overlay = document.querySelector('.graph-node-fs-overlay');
  const container = overlay && overlay.querySelector ? overlay.querySelector('.graph-node-fs-content') : null;
  if (!overlay || !container) { _nodeFsEditToast('请先打开节点全屏再编辑'); return; }
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(nodeId) : null;
  if (!node) { _nodeFsEditToast('源节点已不在画布上'); return; }
  if (!_nodeFsEditAvailable(node)) { _nodeFsEditToast('这个节点不支持渲染态编辑'); return; }
  if (typeof nodeFsSentinelize !== 'function' || typeof nodeFsRestore !== 'function') {
    _nodeFsEditToast('编辑器组件还没加载好，刷新页面再试');
    return;
  }
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : '';
  if (!src.trim()) return;
  const sent = nodeFsSentinelize(src);
  if (!sent || !sent.ok) { _nodeFsEditToast('这种内容暂时不支持渲染态编辑'); return; }
  const scroller = overlay.querySelector ? overlay.querySelector('.graph-node-fs-body') : null;
  const body = overlay.querySelector ? overlay.querySelector('.graph-node-fs-body') : null;
  const actions = overlay.querySelector ? overlay.querySelector('.graph-node-fs-head-actions') : null;
  const session = {
    nodeId: node.id, overlay, container, origContainer: container, scroller,
    origSrc: src, dirty: false, handlers: [], headHtml: null, fmt: null,
    engine: 'v2', sentinelMap: sent.map, editorText: sent.text, muya: null, ready: false,
    // 开窗指纹（P4）：编辑期间原文被别处更新（重新生成／预览窗已保存／另一处编辑）时，
    // 整篇写回会静默冲掉新内容；保存前用同一算法对账（非空行序列，见 _nodeFsEditSrcSig）
    srcSig: _nodeFsEditSrcSig(src),
  };
  // 一行 hint（硬规则 9：这是什么＋一句怎么用）；加载完再换成正文档
  if (body && typeof document.createElement === 'function') {
    try {
      const hint = document.createElement('div');
      hint.className = 'graph-node-fs-edit-hint';
      hint.textContent = '正在起编辑器…';
      body.insertBefore(hint, container);
    } catch (e) { /* 沙箱无真 DOM：没有 hint 不挡编辑 */ }
  }
  // 头部换成保存/取消，与 v1 同款（编辑期间不误触其它动作）
  if (actions) {
    session.headHtml = actions.innerHTML;
    actions.innerHTML = _nodeFsEditHeadButtonsHtml();
  }
  try { container.setAttribute('data-editing-loading', '1'); } catch (e) {}
  _nodeFsEditSession = session;
  _nodeFsEditMountV2(session).catch(() => { /* 内部已 toast/退出 */ });
}

// 等 bundle → new Muya → 挂 dirty 监听。加载期间用户关层/取消：会话身份对不上就
// 不往已摘除的容器上挂。Muya 构造会把传入容器 replaceWith 成自己的 div（P1 实测坑），
// 所以这里保留 origContainer，退出时换回来。
async function _nodeFsEditMountV2(session) {
  let Muya = null;
  try {
    Muya = await _nodeFsEnsureMuya();
  } catch (e) {
    if (_nodeFsEditSession === session) {
      _nodeFsEditToast('编辑器加载失败，稍后再试');
      _nodeFsEditExit(false);
    }
    return;
  }
  if (_nodeFsEditSession !== session) return;
  try {
    // hideQuickInsertHint：QuickInsert/FrontMenu 插件本轮没挂（工具栏自己承担入口），
    // 不关掉会在空段落一句按 @ 无效的英文提示；hideLinkPopup 同理（没挂 linkTools）。
    const muya = new Muya(session.origContainer, {
      markdown: session.editorText,
      t: _nodeFsMuyaT,
      hideQuickInsertHint: true,
      hideLinkPopup: true,
    });
    session.muya = muya;
    session.container = muya.container;
    session.ready = true;
    // 皮肤作用域标记：muya-skin.css 的所有正文规则都要求 .graph-node-fs-content.nfs-muya，
    // 懒加载的样式表常驻页面后也不会回染 v1 与阅读态（Muya 构造时原类名已被复制过来）
    try { muya.container.classList.add('nfs-muya'); } catch (e) {}
    try { muya.container.setAttribute('data-editing', '1'); } catch (e) {}
    try { muya.container.removeAttribute('data-editing-loading'); } catch (e) {}
    // v2 工具条：借 v1 的 .nfs-fmt 皮，动作全走 Muya API（见 _nodeFsMuyaFmtMount 头注释）
    try { session.fmt = _nodeFsMuyaFmtMount(session); } catch (e) { /* 工具条起不来不挡编辑 */ }
    // 只认用户输入，不认 Muya 初始 setMarkdown 的 change（那会把刚打开的会话标脏）。
    // 构造里的 dispatchChange 是 setTimeout 0 注册的，这里的解禁 setTimeout 排在它后面。
    const onInput = () => { session.dirty = true; };
    try {
      muya.container.addEventListener('input', onInput);
      session.handlers.push([muya.container, 'input', onInput]);
    } catch (e) { /* 无 DOM 监听：还有 change 订阅兜底 */ }
    session.dirtyMuted = true;
    try {
      if (muya.eventCenter && typeof muya.eventCenter.subscribe === 'function') {
        muya.eventCenter.subscribe('change', () => {
          if (!session.dirtyMuted && _nodeFsEditSession === session) session.dirty = true;
        });
      }
    } catch (e) { /* 订阅失败：input 监听仍能标脏 */ }
    try { setTimeout(() => { session.dirtyMuted = false; }, 0); } catch (e) { session.dirtyMuted = false; }
    try {
      const hint = session.overlay && session.overlay.querySelector ? session.overlay.querySelector('.graph-node-fs-edit-hint') : null;
      if (hint) hint.textContent = '直接改正文；公式、表格、图以占位符留在原处，保存时原样带回';
    } catch (e) {}
    try { muya.container.focus(); } catch (e) {}
  } catch (e) {
    if (_nodeFsEditSession === session) {
      _nodeFsEditToast('编辑器启动失败，已退回阅读');
      _nodeFsEditExit(true);
    }
  }
}

function openNodeFsEdit(nodeId) {
  if (typeof nodeEditEngineMode === 'function' && nodeEditEngineMode() === 'muya') {
    _nodeFsEditOpenV2(nodeId);
    return;
  }
  if (_nodeFsEditSession) return; // 已在编辑：不叠会话
  const overlay = document.querySelector('.graph-node-fs-overlay');
  const container = overlay && overlay.querySelector ? overlay.querySelector('.graph-node-fs-content') : null;
  if (!overlay || !container) { _nodeFsEditToast('请先打开节点全屏再编辑'); return; }
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(nodeId) : null;
  if (!node) { _nodeFsEditToast('源节点已不在画布上'); return; }
  if (!_nodeFsEditAvailable(node)) { _nodeFsEditToast('这个节点不支持渲染态编辑'); return; }
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : '';
  if (!src.trim()) return;
  // 入场往返校验：序列化器对这篇内容必须能原样拼回，才放行进入编辑（591④ 起拼回带
  // 按字面转义修补——手打记号的内容也进得来了）
  const domNow = _nodeFsSerializeVerified(container).md;
  if (_nodeFsEditRoundTripDiff(src, domNow)) {
    _nodeFsEditToast('这种内容暂时不支持渲染态编辑（有不认识的写法）');
    return;
  }
  const scroller = overlay.querySelector ? overlay.querySelector('.graph-node-fs-body') : null;
  const body = overlay.querySelector ? overlay.querySelector('.graph-node-fs-body') : null;
  const actions = overlay.querySelector ? overlay.querySelector('.graph-node-fs-head-actions') : null;
  const session = { nodeId: node.id, overlay, container, scroller, origSrc: src, dirty: false, handlers: [], headHtml: null, fmt: null };
  // 正文开编辑
  container.setAttribute('contenteditable', 'true');
  container.setAttribute('data-editing', '1');
  // 原子块：公式/图/代码/图片进不去（删就整删，与加粗拒绝口径一致）
  const atomSel = '.katex, .katex-display, .mermaid-container, .viz-card, pre, img, input';
  if (container.querySelectorAll) {
    const atoms = container.querySelectorAll(atomSel);
    for (let i = 0; i < atoms.length; i++) {
      try { atoms[i].setAttribute('contenteditable', 'false'); } catch (e) { /* 沙箱兜底 */ }
    }
  }
  // 一行 hint（硬规则 9 口径：这是什么＋一句怎么用）
  if (body && typeof document.createElement === 'function') {
    try {
      const hint = document.createElement('div');
      hint.className = 'graph-node-fs-edit-hint';
      hint.textContent = '直接改正文；双击公式改 TeX，「＋ 公式」可插新公式；改完点右上角对勾写回节点';
      body.insertBefore(hint, container);
    } catch (e) { /* 沙箱无真 DOM：没有 hint 不挡编辑 */ }
  }
  // 格式工具条（591①，2026-11-25）：加粗/斜体/删除线/行内代码/链接＋段落类型＋引用＋插入
  // 分隔线/表格。DOM 与行为全在自包含 kit（node-fs-fmt.js，新窗口预览页嵌同一份源码），
  // 这里只负责挂上去、给它 dirty 回调；退出时 destroy 会连工具条一起摘掉
  if (body && typeof document.createElement === 'function' && typeof _nodeFsFmtKit === 'function') {
    try {
      const fmt = _nodeFsFmtKit(typeof UI_ICON_SVG !== 'undefined' ? UI_ICON_SVG : null);
      const fmtBar = fmt.build();
      fmtBar.classList.add('aurora-glass', 'aurora-glass--compact');
      body.insertBefore(fmtBar, container);
      session.fmt = fmt.mount({ container, bar: fmtBar, onDirty: () => { session.dirty = true; }, toast: _nodeFsEditToast });
    } catch (e) { /* 工具条起不来不挡编辑 */ }
  }
  // 头部换成保存/取消（其余动作收起，编辑期间不误触）
  if (actions) {
    session.headHtml = actions.innerHTML;
    actions.innerHTML = _nodeFsEditHeadButtonsHtml();
  }
  // 会话监听：dirty 标记 / 粘贴先走 kit 的保格式转换（591③），转不动回纯文本 / 编辑态点链接只放光标不跳转
  const onInput = () => { session.dirty = true; };
  const onPaste = (ev) => {
    if (session.fmt && typeof session.fmt.paste === 'function') {
      let handled = false;
      try { handled = !!session.fmt.paste(ev); } catch (e) { handled = false; }
      if (handled) { session.dirty = true; return; }
    }
    let text = '';
    try { text = ev.clipboardData ? String(ev.clipboardData.getData('text/plain') || '') : ''; } catch (e) { text = ''; }
    if (ev && ev.preventDefault) ev.preventDefault();
    if (!text) return;
    try {
      if (document.execCommand) document.execCommand('insertText', false, text);
      else throw new Error('no execCommand');
    } catch (e) {
      try {
        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && sel.rangeCount) {
          const r = sel.getRangeAt(0);
          r.deleteContents();
          r.insertNode(document.createTextNode(text));
          r.collapse(false);
        }
      } catch (e2) { /* 真插不进去就丢这一下，用户重试 */ }
    }
    session.dirty = true;
  };
  const onClick = (ev) => {
    const a = ev && ev.target && ev.target.closest ? ev.target.closest('a') : null;
    if (a && container.contains(a) && ev && ev.preventDefault) ev.preventDefault();
  };
  try { container.addEventListener('input', onInput); session.handlers.push([container, 'input', onInput]); } catch (e) {}
  try { container.addEventListener('paste', onPaste); session.handlers.push([container, 'paste', onPaste]); } catch (e) {}
  try { container.addEventListener('click', onClick); session.handlers.push([container, 'click', onClick]); } catch (e) {}
  _nodeFsEditSession = session;
  try { container.focus(); } catch (e) { /* 聚焦失败不挡编辑 */ }
}

// 退出会话：收监听/摘标记/还原头部/去 hint，并按当前原文重渲正文（保存与取消两路
// 都从这里走——保存时原文已被写回，取消时原文没动过，取材口径天然一致）。
// 滚动位置留住：重渲前后都是同一篇内容，阅读位置不该被甩回顶部
function _nodeFsEditExit(reRender) {
  const session = _nodeFsEditSession;
  if (!session) return;
  _nodeFsEditConfirmHide(); // 三选条开着的话一起收（保存/取消各路都会走到这）
  _nodeFsEditSession = null;
  const hs = session.handlers || [];
  for (let i = 0; i < hs.length; i++) {
    try { hs[i][0].removeEventListener(hs[i][1], hs[i][2]); } catch (e) { /* 沙箱兜底 */ }
  }
  if (session.fmt) { try { session.fmt.destroy(); } catch (e) { /* 沙箱兜底 */ } session.fmt = null; }
  // v2：先销毁 Muya（摘 MutationObserver/事件/浮层），再把构造时被 replaceWith 掉的
  // 原容器换回来——后续重渲仍写回 v1 的 .graph-node-fs-content 节点，选择器口径不变
  if (session.engine === 'v2') {
    try { if (session.muya && typeof session.muya.destroy === 'function') session.muya.destroy(); } catch (e) { /* 沙箱兜底 */ }
    try {
      const live = session.container;
      const orig = session.origContainer;
      if (orig && live && live !== orig && live.parentNode) live.parentNode.replaceChild(orig, live);
      if (orig) session.container = orig;
    } catch (e) { /* 换不回来就继续用 Muya 容器，至少正文能重渲 */ }
  }
  const container = session.container;
  try {
    container.removeAttribute('contenteditable');
    container.removeAttribute('data-editing');
    container.removeAttribute('data-editing-loading');
  } catch (e) {}
  try {
    const hint = session.overlay && session.overlay.querySelector ? session.overlay.querySelector('.graph-node-fs-edit-hint') : null;
    if (hint) hint.remove();
  } catch (e) {}
  try {
    const actions = session.overlay && session.overlay.querySelector ? session.overlay.querySelector('.graph-node-fs-head-actions') : null;
    if (actions && session.headHtml != null) actions.innerHTML = session.headHtml;
  } catch (e) {}
  if (!reRender || typeof _findGraphNode !== 'function') return;
  const node = _findGraphNode(session.nodeId);
  if (!node) return;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : session.origSrc;
  const keep = session.scroller ? session.scroller.scrollTop : 0;
  try {
    container.innerHTML = typeof _nodeFsRenderedHtml === 'function'
      ? _nodeFsRenderedHtml(src, { parentId: String((message && message.timestamp) || node.timestamp || ''), sourceModule: node.moduleKey || '' })
      : '';
  } catch (e) { /* 渲染器缺席：正文保持编辑后的 DOM */ }
  // 字数/时长跟着正文走（头部那枚 meta 是开屏时按当时的原文算的）
  try {
    const meta = session.overlay.querySelector('.graph-node-fs-meta');
    if (meta && typeof _nodeFsReadingMeta === 'function') meta.textContent = _nodeFsReadingMeta(src);
  } catch (e) { /* 沙箱兜底 */ }
  if (session.scroller) { try { session.scroller.scrollTop = keep; } catch (e) {} }
  if (typeof _renderNotebookRich === 'function') { try { _renderNotebookRich(container); } catch (e) {} }
}

function saveNodeFsEdit(stay) {
  const session = _nodeFsEditSession;
  if (!session) return;
  // 忙态在同步保存前后各落一次：按钮禁用＋转圈（保存链本身仍是同步的）
  _nodeFsEditHeadBusy(true);
  try {
    _nodeFsEditSaveSession(session, stay);
  } finally {
    _nodeFsEditHeadBusy(false);
  }
}

function _nodeFsEditSaveSession(session, stay) {
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(session.nodeId) : null;
  if (!node) { _nodeFsEditToast('源节点已不在画布上'); _nodeFsEditExit(false); return; }
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  let next = '';
  let bad = null;
  if (session.engine === 'v2') {
    if (!session.ready || !session.muya) { _nodeFsEditToast('编辑器还在加载，稍等再保存'); return; }
    // 没动过就不写：Muya 的 getMarkdown 会补空行/归一列表缩进，空保存会把原文重排一遍
    if (!session.dirty) {
      if (stay) { _nodeFsEditToast('没有改动'); return; }
      _nodeFsEditExit(true);
      return;
    }
    let md = '';
    try { md = String(session.muya.getMarkdown() || ''); }
    catch (e) { _nodeFsEditToast('编辑器还没准备好，稍后再试'); return; }
    // 开窗指纹对账（P4）：哨兵 map 也锁在开窗那一刻，原文若被别处更新过，继续写回
    // 会把新内容连同新私有块一起冲掉。宁可拒存让用户重开，也不写半对新半对旧。
    // 双端冲突的另外两个方向：本页全屏在编辑时，预览窗保存由 _nodeFsEditFromBridge 的
    // _nodeFsEditSession 闸拒绝；这边写回后，预览窗的旧快照指纹同样失效、保存必被拒。
    const srcNow = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : '';
    if (!session.srcSig || _nodeFsEditSrcSig(srcNow) !== session.srcSig) {
      _nodeFsEditToast('节点内容在编辑期间有更新，按 Esc 退出重开再改');
      return;
    }
    if (!md.trim()) { _nodeFsEditToast('正文全空就不保存了——要删节点请在画布上操作'); return; }
    const restored = nodeFsRestore(md, session.sentinelMap);
    if (!restored || !restored.ok) {
      _nodeFsEditToast('这次改动保存不了：公式/表格/图占位对不上，按 Esc 退出后重开再试');
      return;
    }
    next = restored.src;
  } else {
    // 序列化＋按字面修补一条龙：手打 `#`/`-` 等记号自动转义成普通文字（591④ 拍板）；
    // 三档转义都对不上才拒存，且指明是哪一段
    const ser = _nodeFsSerializeVerified(session.container);
    next = ser.md;
    bad = ser.bad;
  }
  if (!String(next || '').trim()) { _nodeFsEditToast('正文全空就不保存了——要删节点请在画布上操作'); return; }
  if (bad) {
    _nodeFsEditToast(_nodeFsEditBadMessage(bad));
    _nodeFsEditFlashBad(session.container, bad);
    return;
  }
  const result = (typeof _nodeFsBoldWrite === 'function')
    ? _nodeFsBoldWrite(node, message, next, { summary: '渲染态编辑', okMessage: '已保存，并写回节点', verb: '编辑' })
    : { ok: false, message: '写回链路不可用' };
  if (!result || !result.ok) { _nodeFsEditToast((result && result.message) || '保存失败'); return; }
  // 人工定稿（T355 口径）：亲手改过正文＝全部开始不再收编这颗节点；只对自有节点生效
  //（函数内部自带 messageIndex 守卫），覆盖轨道的重生成行为与划词加粗一致
  if (typeof _markNodeHumanFinalized === 'function') {
    try { _markNodeHumanFinalized(node); } catch (e) { /* 标记失败不挡保存 */ }
  }
  if (typeof _saveCustomNodes === 'function') { try { _saveCustomNodes(); } catch (e) { /* 落盘失败不挡保存 */ } }
  if (stay) _nodeFsEditStay(session, node, message, next);
  else _nodeFsEditExit(true);
  _nodeFsEditToast(stay ? '已保存，仍在编辑（Ctrl+S 快存）' : (result.message || '已保存，并写回节点'));
}

function cancelNodeFsEdit() {
  if (!_nodeFsEditSession) return;
  _nodeFsEditConfirmHide();
  _nodeFsEditExit(true);
  _nodeFsEditToast('已取消编辑，改动已还原');
}

// ---------- 存完留编辑态（591④，Ctrl+S）＋关闭三选（591④）＋拒存指段闪烁 ----------

// 对不上的那块闪一下红框（拒存指路的视觉落点；预览窗跨 iframe 闪不了，只全屏层用）
let _nodeFsEditFlashTimer = null;
function _nodeFsEditFlashBad(container, bad) {
  if (!container || !bad || bad.domIndex < 0 || typeof document.createElement !== 'function') return;
  try {
    const el = container.children[bad.domIndex];
    if (!el || !el.classList) return;
    container.querySelectorAll('.nfs-edit-badblock').forEach((x) => { try { x.classList.remove('nfs-edit-badblock'); } catch (e) {} });
    el.classList.add('nfs-edit-badblock');
    if (_nodeFsEditFlashTimer) clearTimeout(_nodeFsEditFlashTimer);
    _nodeFsEditFlashTimer = setTimeout(() => {
      try { el.classList.remove('nfs-edit-badblock'); } catch (e) {}
      _nodeFsEditFlashTimer = null;
    }, 2600);
  } catch (e) { /* 假 DOM 闪不了不挡保存 */ }
}

// 三选条（改动未保存时关编辑面给出路：保存并退出／放弃修改／继续编辑）。
// 全屏层挂在全屏 body 上；预览页同款在内嵌脚本里各写一份（DOM 与行为不跨框）
let _nodeFsEditConfirmEl = null;
function _nodeFsEditConfirmHide() {
  if (_nodeFsEditConfirmEl) {
    try { _nodeFsEditConfirmEl.remove(); } catch (e) {}
    _nodeFsEditConfirmEl = null;
  }
}
function _nodeFsEditConfirmShow() {
  const session = _nodeFsEditSession;
  if (!session || _nodeFsEditConfirmEl || typeof document.createElement !== 'function') return;
  const host = (session.overlay && session.overlay.querySelector) ? session.overlay.querySelector('.graph-node-fs-body') : null;
  if (!host || !host.appendChild) return;
  const bar = document.createElement('div');
  bar.className = 'graph-node-fs-edit-confirm aurora-glass aurora-glass--compact';
  bar.innerHTML = '<span class="graph-node-fs-edit-confirm-msg">改动还没保存</span>'
    + '<button type="button" data-c="save" title="保存并退出编辑">保存并退出</button>'
    + '<button type="button" data-c="discard" title="不保存，退出编辑">放弃修改</button>'
    + '<button type="button" data-c="stay" title="回到编辑">继续编辑</button>';
  bar.addEventListener('click', (ev) => {
    const b = ev && ev.target && ev.target.closest ? ev.target.closest('[data-c]') : null;
    if (!b) return;
    if (ev.preventDefault) ev.preventDefault();
    const c = String(b.getAttribute('data-c') || '');
    _nodeFsEditConfirmHide();
    if (c === 'save') saveNodeFsEdit(false);
    else if (c === 'discard') cancelNodeFsEdit();
    // stay：只收条子，编辑态不动
  });
  host.appendChild(bar);
  _nodeFsEditConfirmEl = bar;
}

// 保存后不退出：按新原文重渲正文、锁原子块、session 基线跟着新原文走（origSrc 不更新的话
// 下次保存的对账就会拿旧文比新文），撤销栈重开一页（旧栈的快照对着已被换掉的 DOM）。
// 与 _nodeFsEditExit 的重渲段同一套取材口径，只是不收会话
function _nodeFsEditStay(session, node, message, src) {
  _nodeFsEditConfirmHide();
  // v2：Muya 自己就是编辑面，保存后不重渲（重渲会把编辑器连同光标一起换掉）。
  // 哨兵 map 的块原文与刚写回的 src 一致，下一次保存继续可用。
  if (session.engine === 'v2') {
    session.origSrc = src;
    // 指纹跟着「写回后读回来的原文」续签，而不是写回值本身：answer 节点的展示管道
    // （剥 extend／建议追问）可能让 _nodeFsSourceText 与 next 有差，拿 next 续签会让
    // 下一次 Ctrl+S 误判成「原文被别处改过」。读回口径与保存前的对账口径保持同一把尺。
    const readBack = typeof _nodeFsSourceText === 'function'
      ? String(_nodeFsSourceText(node, message) || '')
      : src;
    session.srcSig = _nodeFsEditSrcSig(readBack);
    session.dirty = false;
    try {
      const meta = session.overlay && session.overlay.querySelector ? session.overlay.querySelector('.graph-node-fs-meta') : null;
      if (meta && typeof _nodeFsReadingMeta === 'function') meta.textContent = _nodeFsReadingMeta(src);
    } catch (e) {}
    return;
  }
  const container = session.container;
  const keep = session.scroller ? session.scroller.scrollTop : 0;
  try {
    container.innerHTML = (typeof _nodeFsRenderedHtml === 'function')
      ? _nodeFsRenderedHtml(src, { parentId: String((message && message.timestamp) || node.timestamp || ''), sourceModule: node.moduleKey || '' })
      : '';
  } catch (e) { /* 渲染器缺席：正文保持编辑后的 DOM */ }
  try {
    const atoms = container.querySelectorAll('.katex, .katex-display, .mermaid-container, .viz-card, pre, img, input');
    for (let i = 0; i < atoms.length; i++) { try { atoms[i].setAttribute('contenteditable', 'false'); } catch (e) {} }
  } catch (e) {}
  session.origSrc = src;
  session.dirty = false;
  if (session.fmt && typeof session.fmt.reset === 'function') { try { session.fmt.reset(); } catch (e) {} }
  try {
    const meta = session.overlay && session.overlay.querySelector ? session.overlay.querySelector('.graph-node-fs-meta') : null;
    if (meta && typeof _nodeFsReadingMeta === 'function') meta.textContent = _nodeFsReadingMeta(src);
  } catch (e) {}
  if (session.scroller) { try { session.scroller.scrollTop = keep; } catch (e) {} }
  if (typeof _renderNotebookRich === 'function') { try { _renderNotebookRich(container); } catch (e) {} }
}

// 关闭全屏的守卫（graph-custom.closeNodeFullscreen 开头调用）：编辑中且有未保存改动
// → 弹三选条拦下（591④）；干净 → 顺手收会话放行
function _nodeFsEditCloseGuard() {
  const session = _nodeFsEditSession;
  if (!session) return false;
  if (!session.dirty) { _nodeFsEditExit(true); return false; }
  _nodeFsEditConfirmShow();
  return true;
}

// Esc capture（与浮条同口径：先收编辑、ui.js 的「Esc 关全屏」这轮不触发）：
// 有改动先弹三选条，干净则退出编辑、全屏留着（第二次 Esc 才是关全屏）
document.addEventListener('keydown', (ev) => {
  if (!ev || ev.key !== 'Escape' || !_nodeFsEditSession) return;
  if (ev.preventDefault) ev.preventDefault();
  if (ev.stopPropagation) ev.stopPropagation();
  // 三选条开着：这一下 Esc 只收条子，编辑态不动
  if (_nodeFsEditConfirmEl) { _nodeFsEditConfirmHide(); return; }
  // 工具条的链接输入行开着：这一下 Esc 只收输入行，编辑态不动
  if (_nodeFsEditSession.fmt && _nodeFsEditSession.fmt.escape()) return;
  if (_nodeFsEditSession.dirty) { _nodeFsEditConfirmShow(); return; }
  _nodeFsEditExit(true);
  _nodeFsEditToast('已退出编辑');
}, true);

// Ctrl+S＝快存不退出（591④）：存完留在编辑态继续改；✓ 保存按钮照旧存完退出。
// 输入行（链接/公式）开着时这一下只收行——带未定稿输入去保存会拿旧 DOM 存
document.addEventListener('keydown', (ev) => {
  if (!ev || ev.key !== 's' && ev.key !== 'S' || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
  if (!_nodeFsEditSession) return;
  if (ev.preventDefault) ev.preventDefault();
  if (ev.stopPropagation) ev.stopPropagation();
  if (_nodeFsEditSession.fmt && _nodeFsEditSession.fmt.escape()) return;
  saveNodeFsEdit(true);
}, true);

// ---------- 新窗口渲染态编辑（2026-11-20，2026-11-18 三拍的第三块）----------
// 预览页只有快照 DOM（无渲染器、无主应用函数），分工与全屏层不同：预览窗＝哑编辑面
// （contenteditable＋原子块＋纯文本粘贴＋Esc 守卫，全在 node-fs-toolbar.js 的内嵌脚本里），
// 这里＝全部脑子。交接面：预览页把编辑后的容器 innerHTML 过桥（action:'edit'），本端
// 解析成离散 DOM 后走全屏保存同款四步（空检查→可见文本自检→_nodeFsBoldWrite→人工
// 定稿＋落盘）；成功后 ack 带回成品 HTML（_nodeFsEditRenderFresh 离屏重渲），预览页
// 直接换上＝所见即所存，预览页零渲染逻辑的红线不破。
// 校验段刻意做成同步函数（冒烟只写同步用例的域约束）：异步的只有成品重渲，由接收端
// （node-fs-toolbar.js _nodeFsPreviewAction）在 ok 时另调。

// 开窗时对原文打的指纹（djb2＋非空行数）：整篇写回没有加粗那套「在现原文里定位」的
// 自校准，开窗后原文若被更新过（重新生成／另一处已保存），旧窗整篇覆盖会静默冲掉
// 新内容——签名对不上就拒绝，让用户关窗重开。
// 口径（P0 实测，2026-12-08）：Muya 的 getMarkdown 会补空行、归一列表缩进与文末换行，
// 所以指纹只认「非空行序列」（行尾空白去掉、空行跳过），不能按全文字节——否则只改
// 排版的保存写回后再开一次就会误判成「原文被别处改过」。
function _nodeFsEditSrcSig(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let h = 5381;
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/[ \t]+$/, '');
    if (!line) continue;
    n++;
    for (let j = 0; j < line.length; j++) h = ((((h << 5) + h) + line.charCodeAt(j)) >>> 0);
    // 行分隔符也入账：避免 ['ab','c'] 与 ['a','bc'] 拼出同一串
    h = ((((h << 5) + h) + 10) >>> 0);
  }
  return h.toString(36) + '_' + n.toString(36);
}

// 桥来的 HTML 只在主应用解析一次、只读不回注（序列化器与自检全部只读遍历）。
// 收口成独立函数：真浏览器真解析，冒烟换桩给假根（域文件只写同步用例、无 HTML 解析器）
function _nodeFsEditParseProbe(html) {
  const probe = document.createElement('div');
  probe.innerHTML = String(html || '');
  return probe;
}

// 预览页整篇写回上限：innerHTML 带 KaTeX 渲染产物，比 markdown 肥一个量级——
// 截断＝静默损坏，这里不截、超限直接拒（正常节点远够不着；file:// 场景无桥本就不给编辑）
const NODE_FS_EDIT_HTML_MAX = 2000000;

// 桥上保存（同步段）：资格闸重查（开窗后可能进了查阅/生成）→ 开窗后原文指纹对账 →
// 全屏层同节点编辑冲突拒 → 序列化 → 空检查 → 可见文本自检 → _nodeFsBoldWrite →
// 人工定稿＋自有节点落盘 → 全屏层开着同一节点就重渲。与 saveNodeFsEdit 同一把尺，
// 仅差「DOM 来自桥上解析」与指纹对账两处。
function _nodeFsEditFromBridge(node, html, srcSig, probeRoot) {
  if (typeof _nodeFsBoldWrite !== 'function' || typeof _nodeFsSerializeContent !== 'function') {
    return { ok: false, message: '写回链路不可用' };
  }
  if (!_nodeFsEditAvailable(node)) return { ok: false, message: '这个节点不支持渲染态编辑' };
  if (String(html || '').length > NODE_FS_EDIT_HTML_MAX) return { ok: false, message: '内容过大，保存不了' };
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  // 开窗后原文被更新过（重新生成／另一处已保存）：旧窗整篇覆盖＝冲掉新内容，拒绝
  const srcNow = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : '';
  if (!srcSig || String(srcSig) !== _nodeFsEditSrcSig(srcNow)) {
    return { ok: false, message: '节点内容在开窗后有更新，请关掉这个窗口重新打开再编辑' };
  }
  // 本页全屏层正在编辑同一节点：桥上写回会让那边基于旧 DOM 的保存把这次改动整篇冲掉
  if (_nodeFsEditSession && String(_nodeFsEditSession.nodeId || '') === String(node.id)) {
    return { ok: false, message: '本页全屏层正在编辑这个节点：先在那边保存或取消' };
  }
  const probe = probeRoot || _nodeFsEditParseProbe(html);
  // 序列化＋按字面修补一条龙（与全屏保存同一把尺，591④）：手打记号自动转义；
  // 三档都对不上才拒，文案指明哪一段（预览窗闪不了框，文字里带开头几个字帮定位）
  const ser = _nodeFsSerializeVerified(probe);
  const next = ser.md;
  if (!String(next || '').trim()) return { ok: false, message: '正文全空就不保存了——要删节点请在画布上操作' };
  if (ser.bad) return { ok: false, message: _nodeFsEditBadMessage(ser.bad) };
  const result = _nodeFsBoldWrite(node, message, next, { summary: '渲染态编辑（新窗口）', okMessage: '已保存，并写回节点', verb: '编辑' });
  if (!result || !result.ok) return { ok: false, message: (result && result.message) || '保存失败' };
  // 人工定稿（T355 口径）＋自有节点落盘——与全屏保存同款双守卫
  if (typeof _markNodeHumanFinalized === 'function') { try { _markNodeHumanFinalized(node); } catch (e) { /* 标记失败不挡保存 */ } }
  if (typeof _saveCustomNodes === 'function') { try { _saveCustomNodes(); } catch (e) { /* 落盘失败不挡保存 */ } }
  _nodeFsEditRefreshOverlayBody(node.id);
  // sig＝保存后的新原文指纹：预览窗 Ctrl+S 快存（存完留编辑态）要用它过下一轮对账
  return { ok: true, message: result.message || '已保存，并写回节点', src: next, sig: _nodeFsEditSrcSig(next) };
}

// 预览窗公式渲染查询（591②，2026-11-25）：预览页零渲染逻辑，渲染全在主应用——预览窗
// 「确定」时把 TeX 过桥，这里渲好把成品 HTML 随 ack 的 html 字段带回（纯只读，不写回，
// 节点/会话都不强求）。先按严格模式验一遍（有错如实回话，预览窗留在编辑态），过了再出成品
function _nodeFsTexRenderBridge(tex, display) {
  if (typeof window.katex === 'undefined' || !window.katex.renderToString) return { ok: false, message: '主应用的公式渲染器不可用' };
  const t = String(tex || '').replace(/^\s+|\s+$/g, '');
  if (!t) return { ok: false, message: '公式是空的' };
  if (t.length > 8000) return { ok: false, message: '这条公式太长了' };
  try { window.katex.renderToString(t, { throwOnError: true, displayMode: !!display }); }
  catch (e) { return { ok: false, message: 'TeX 写错了，改一改再确定' }; }
  try { return { ok: true, html: window.katex.renderToString(t, { throwOnError: false, displayMode: !!display }) }; }
  catch (e) { return { ok: false, message: '主应用的公式渲染器不可用' }; }
}

// 成品重渲（ok 后给 ack 用）：离屏 holder 走 openNodeNewWindow 同一条管线
// （renderMath／mermaid promise／viz force 全部落定）。渲染器缺席返回 null——
// 预览页保持编辑后的 DOM（降级可接受：正文语义已落盘，重开窗口即成品）
async function _nodeFsEditRenderFresh(node, src) {
  if (typeof _nodeFsRenderedHtml !== 'function') return null;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node && node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const holder = document.createElement('div');
  holder.className = 'graph-node-fs-offscreen';
  holder.innerHTML = _nodeFsRenderedHtml(src, { parentId: String((message && message.timestamp) || (node && node.timestamp) || ''), sourceModule: node.moduleKey || '' });
  document.body.appendChild(holder);
  let out = '';
  try {
    if (typeof renderMath === 'function') { try { renderMath(holder); } catch (e) { /* 静态兜底 */ } }
    if (typeof renderMermaidInElement === 'function') { try { await renderMermaidInElement(holder); } catch (e) { /* 静态兜底 */ } }
    if (typeof _initVizIframes === 'function') { try { _initVizIframes(holder, { force: true }); } catch (e) { /* 静态兜底 */ } }
    out = String(holder.innerHTML || '');
  } catch (e) { out = ''; }
  try { holder.remove(); } catch (e2) { /* 沙箱兜底 */ }
  return out || null;
}

// 全屏层正开着同一节点时的就地重渲（桥上保存后那边还是开屏快照）：与 _nodeFsEditExit
// 的重渲段同款——滚动位置留住，meta 跟着新原文走。编辑中不动（入口已拒，这里双保险）
function _nodeFsEditRefreshOverlayBody(nodeId) {
  const overlay = document.querySelector('.graph-node-fs-overlay');
  if (!overlay || !overlay.querySelector) return;
  if (String((overlay.dataset && overlay.dataset.nodeFsId) || '') !== String(nodeId)) return;
  if (_nodeFsEditSession) return;
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(nodeId) : null;
  if (!node || typeof _nodeFsRenderedHtml !== 'function') return;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = typeof _nodeFsSourceText === 'function' ? String(_nodeFsSourceText(node, message) || '') : '';
  const container = overlay.querySelector('.graph-node-fs-content');
  if (!container) return;
  const scroller = overlay.querySelector('.graph-node-fs-body');
  const keep = scroller ? scroller.scrollTop : 0;
  try {
    container.innerHTML = _nodeFsRenderedHtml(src, { parentId: String((message && message.timestamp) || node.timestamp || ''), sourceModule: node.moduleKey || '' });
  } catch (e) { return; }
  try {
    const meta = overlay.querySelector('.graph-node-fs-meta');
    if (meta && typeof _nodeFsReadingMeta === 'function') meta.textContent = _nodeFsReadingMeta(src);
  } catch (e) { /* 沙箱兜底 */ }
  if (scroller) { try { scroller.scrollTop = keep; } catch (e) {} }
  if (typeof _renderNotebookRich === 'function') { try { _renderNotebookRich(container); } catch (e) {} }
}
