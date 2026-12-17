// ===== 节点全屏划词快捷工具（2026-10-25 计划落地）=====
// 两层结构：动作层只此一份（本文件，在主应用里执行）；浮条 UI 两份——
// ①本页全屏阅读层（.graph-node-fs-overlay）一份，选区提取＋动作就地执行；
// ②新窗口预览页一份自包含脚本（_buildNodeFsPreviewScript 生成字符串，由
//   graph-custom._buildContentPreviewPage 塞进页面），按钮不直接干活，
//   postMessage 送回主应用执行同一套动作。
// 加载期零副作用：只注册监听，不读画布状态；画布函数全部运行期 typeof 守卫调用。
// 拍板记录：追问＝A 先预填再发；工具条三件＝追问/复制/查找（2026-10-25 真机反馈后
// 收窄，收藏公式与复制为引用已删；浏览器不允许后台页抢焦点——新窗口的追问输入行
// 落回预览页本地展开，拼好整句再过桥直发，不再假装「跳转回主应用」）。

// bold 过桥（2026-11-17）：预览窗是快照页，改原文只能回主应用写；复制/加粗的显示仍在页内完成。
// edit 过桥（2026-11-20）：渲染态编辑整篇写回——预览页只交编辑后的 DOM（innerHTML），
// 序列化/自检/写回全在主应用（node-fs-edit.js _nodeFsEditFromBridge），ack 带回成品 HTML
const NODE_FS_BRIDGE_ACTIONS = ['followup', 'search', 'bold', 'edit', 'tex'];
const NODE_FS_FOLLOWUP_DEFAULT = '请把这段再展开讲讲';
const NODE_FS_EXCERPT_MAX = 2000;   // 追问引文截断（超出标注「已取前 2000 字」）
const NODE_FS_EXCERPT_LINES = 3;    // 引文最多带 3 行
const NODE_FS_BRIDGE_TEXT_MAX = 20000; // 桥上文本上限（超限截断不报错）
const NODE_FS_SEARCH_SNIPPET_MAX = 120; // 在画布中查找：取选段前 120 字（整条公式的 LaTeX 本体常超 40，截半截必搜不中）

let _nfsBar = null;         // 浮条单例（出现即重建，收起即移除，不做显隐切换）
let _nfsState = null;       // { overlay, container, nodeId, nodeTitle, fullText, hasFormula, rect, expanded, quoteDropped }
let _nfsSelTimer = 0;
// 新窗口桥的接收端上下文：{ token, prevToken, nodeId, sessionId, title, win }，最近的在最前。
// 快照进 sessionStorage（不是 localStorage）：只在本标签页有效、刷新后仍在——
// 主应用一刷新就把预览窗全忘掉的话，那扇窗里所有追问都只能超时（2026-11-17 用户报）。
const NODE_FS_PREVIEW_CTX_STORE = 'phymathia_node_fs_preview_ctx';
const NODE_FS_PREVIEW_CTX_MAX = 4;
let _nfsPreviewCtxs = [];

// 追问「回答方式」（2026-11-17 用户报：浮条追问没有「直接回答／拆分分析」可挑）：
// 与画布追问卡同一套口径（graph-interact.submitDraftQuestion → startQuestionWorkflow 的
// followupRoute），三档 auto/analysis/direct；auto 只在总开关开时露面。选择沿用上一次
// （config.STORAGE_KEY_NODE_FS_ROUTE，跟账号走），省得每次划词都要重挑。
const NODE_FS_ROUTE_FALLBACK = 'phymathia_node_fs_followup_route';
let _nfsRoute = '';         // 本页懒加载一次，之后读这里（浮条出现即沿用，不反复读盘）

function _nodeFsRouteAutoEnabled() {
  return (typeof followupAutoRouteEnabled === 'function') ? followupAutoRouteEnabled() : false;
}

function _nodeFsRouteStoreKey() {
  return (typeof STORAGE_KEY_NODE_FS_ROUTE === 'string' && STORAGE_KEY_NODE_FS_ROUTE)
    ? STORAGE_KEY_NODE_FS_ROUTE : NODE_FS_ROUTE_FALLBACK;
}

// 当前该用哪一档（492 修，2026-11-19）：_nfsRoute 缓存的是**原始存值**（含 'auto'），
// 展示降级只发生在返回值上——此前总开关关着读到 saved='auto' 时把降级结果 'analysis'
// 写进了缓存，原始 'auto' 就丢了，之后再开总开关也不恢复（要刷新才回来），与画布
// 追问卡（每次现读原始存值）两处 UI 不一致。
function _nodeFsRouteCurrent() {
  const auto = _nodeFsRouteAutoEnabled();
  if (_nfsRoute !== 'direct' && _nfsRoute !== 'analysis' && _nfsRoute !== 'auto') {
    let saved = '';
    try { saved = String(localStorage.getItem(_nodeFsRouteStoreKey()) || '').toLowerCase(); } catch (e) { saved = ''; }
    _nfsRoute = (saved === 'direct' || saved === 'analysis' || saved === 'auto') ? saved : 'auto';
  }
  if (_nfsRoute === 'auto') return auto ? 'auto' : 'analysis';
  return _nfsRoute;
}

function _nodeFsRouteSet(route) {
  const next = String(route || '').toLowerCase();
  if (next !== 'direct' && next !== 'analysis' && !(next === 'auto' && _nodeFsRouteAutoEnabled())) return _nodeFsRouteCurrent();
  _nfsRoute = next;
  try { localStorage.setItem(_nodeFsRouteStoreKey(), next); } catch (e) { /* 配额满就只记在本页 */ }
  return _nfsRoute;
}

// ---------- 划词助手设置门控（2026-11-24 设置页，键与读函数在 config.js）----------
// 键名走 config.js 常量、缺失时用字面量兜底（与 _nodeFsRouteStoreKey 同款姿势）；
// 读函数缺席（极端沙箱）按开算＝默认行为不变。
function _nodeFsSelectionMasterOn() {
  const key = (typeof STORAGE_KEY_SELECTION_ASSISTANT === 'string' && STORAGE_KEY_SELECTION_ASSISTANT)
    ? STORAGE_KEY_SELECTION_ASSISTANT : 'phymathia_selection_assistant';
  return (typeof selectionPrefOn === 'function') ? selectionPrefOn(key) : true;
}
function _nodeFsScopeFullscreenOn() {
  const key = (typeof STORAGE_KEY_SELECTION_SCOPE_FULLSCREEN === 'string' && STORAGE_KEY_SELECTION_SCOPE_FULLSCREEN)
    ? STORAGE_KEY_SELECTION_SCOPE_FULLSCREEN : 'phymathia_selection_scope_fullscreen';
  return (typeof selectionPrefOn === 'function') ? selectionPrefOn(key) : true;
}
function _nodeFsScopePreviewOn() {
  const key = (typeof STORAGE_KEY_SELECTION_SCOPE_PREVIEW === 'string' && STORAGE_KEY_SELECTION_SCOPE_PREVIEW)
    ? STORAGE_KEY_SELECTION_SCOPE_PREVIEW : 'phymathia_selection_scope_preview';
  return (typeof selectionPrefOn === 'function') ? selectionPrefOn(key) : true;
}
// 预览窗浮条的总闸＝总开关 ∧ 「新窗口预览」位置（生成内嵌脚本时算好带过去）
function _nodeFsSelectionAllowedPreview() {
  return _nodeFsSelectionMasterOn() && _nodeFsScopePreviewOn();
}
// 四按钮各自开关；设置只做「要不要出现」，不绕过只读与节点资格闸
function _nodeFsActionOn(name) {
  return (typeof selectionActionOn === 'function') ? selectionActionOn(name) : true;
}
// 默认问句：设置页留空＝内置默认
function _nodeFsDefaultQuestion() {
  const custom = (typeof selectionQuestionText === 'function') ? selectionQuestionText() : '';
  return custom || NODE_FS_FOLLOWUP_DEFAULT;
}
// 引文行数：1/3/5（config 侧已归一），读不到回落本文件缺省 3
function _nodeFsExcerptLines() {
  return (typeof selectionQuoteLines === 'function') ? selectionQuoteLines() : NODE_FS_EXCERPT_LINES;
}

// 三枚胶囊的 HTML（本页浮条与预览页内嵌脚本同款文案／同款 title；类名各自前缀）
function _nodeFsRouteButtonsHtml(cls) {
  const cur = _nodeFsRouteCurrent();
  const btn = (route, label, hint) => '<button type="button" class="' + cls + '-btn' + (cur === route ? ' is-current' : '')
    + '" data-route="' + route + '" aria-pressed="' + (cur === route ? 'true' : 'false')
    + '" title="' + _nodeFsEscAttr(hint) + '">' + label + '</button>';
  return '<div class="' + cls + '" role="group" aria-label="回答方式">'
    + '<span class="' + cls + '-label">回答方式</span>'
    + (_nodeFsRouteAutoEnabled() ? btn('auto', '自动判断', '由 AI 判断：一句话能答清就直接回答') : '')
    + btn('analysis', '拆分分析', '先拆成子问题铺开分析')
    + btn('direct', '直接回答', '一次成文，不铺模块')
    + '</div>';
}

// ---------- 选区提取（KaTeX 还原 LaTeX） ----------

function _nodeFsClosestKatex(node) {
  let el = node && node.nodeType === 1 ? node : (node && node.parentElement);
  while (el) {
    if (el.classList && el.classList.contains('katex')) return el;
    el = el.parentElement;
  }
  return null;
}

function _nodeFsKatexTex(k) {
  const ann = k && k.querySelector ? k.querySelector('annotation[encoding="application/x-tex"]') : null;
  return ann ? String(ann.textContent || '') : '';
}

// 选区端点落在公式中间（半截 DOM）时扩成整条公式——宁可多带一个符号，不复制出
// 「a2+b2」这种残废（2026-10-25 拍板）。复制/追问引文与查找共用这一个扩公式口径。
function _nodeFsExpandRangeToFormulas(range) {
  let r = range;
  try {
    const sk = _nodeFsClosestKatex(range.startContainer);
    const ek = _nodeFsClosestKatex(range.endContainer);
    if (sk || ek) {
      r = range.cloneRange();
      if (sk) r.setStartBefore(sk);
      if (ek) r.setEndAfter(ek);
    }
  } catch (e) { /* 拿不到就按原样提取 */ }
  return r;
}

// fragment 里的 .katex 全换成 LaTeX 文本：withDollar=true → $...$ / $$...$$（复制与
// 追问引文，与胶囊「复制」同口径）；false → tex 本体不带定界符（查找用——索引侧
// _graphSearchPlainText 建索引时把 $ 剥成空格，只是「选区碰公式」时这里喂的两种口径
// 唯一的区别）。display 判定要看克隆节点自己：半截公式扩到 .katex 起止时片段里没有
// 祖先 .katex-display，只能靠 KaTeX MathML 的 <math display="block"> 认（否则 display
// 公式会被降级成 $...$）。
function _nodeFsKatexFragmentText(frag, withDollar) {
  if (frag && frag.querySelectorAll) {
    const ks = frag.querySelectorAll('.katex');
    for (let i = ks.length - 1; i >= 0; i--) {
      const k = ks[i];
      const tex = _nodeFsKatexTex(k);
      let repl = k.textContent || '';
      if (tex) {
        if (!withDollar) repl = tex;
        else {
          const display = (k.classList && k.classList.contains('katex-display'))
            || !!(k.closest && k.closest('.katex-display'))
            || !!(k.querySelector && k.querySelector('math[display="block"]'));
          repl = (display ? '$$' : '$') + tex + (display ? '$$' : '$');
        }
      }
      const tn = document.createTextNode(repl);
      if (k.replaceWith) k.replaceWith(tn);
      else if (k.parentNode) k.parentNode.replaceChild(tn, k);
    }
  }
  return String(frag ? frag.textContent || '' : '');
}

// 查找查询：选区碰到公式就喂 LaTeX 本体（整条公式；不带 $，与索引同形）。渲染字形
// （如「Ω→R2」＝\Omega\to\mathbb R^2 压平）与索引里的 LaTeX 子串匹配必然失配——
// 2026-10-31 T420 用户追问答疑时发现的洞。没碰公式的选段原样返回所选可见字符。
function _nodeFsPickSearchText(range) {
  let frag;
  try { frag = _nodeFsExpandRangeToFormulas(range).cloneContents(); } catch (e) { return ''; }
  if (!frag) return '';
  return _nodeFsKatexFragmentText(frag, false);
}

// 选区克隆成纯文本；.katex 用 annotation 里的 x-tex 还原成 $...$ / $$...$$。
// 返回 { text, searchText, rect }，rect 取最后一行（多行锚点）。
function _nodeFsPickSelection(container) {
  if (!container || !container.contains) return null;
  const sel = window.getSelection ? window.getSelection() : null;
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const r = _nodeFsExpandRangeToFormulas(range);
  let frag;
  try { frag = r.cloneContents(); } catch (e) { return null; }
  const text = _nodeFsKatexFragmentText(frag, true).replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 2) return null; // 至少 2 个字
  // 查找查询另提一份（碰公式扩整条取 tex 本体，见 _nodeFsPickSearchText），取不到再退复制文本
  const searchText = _nodeFsPickSearchText(range).replace(/\s+/g, ' ').trim() || text;
  let rect = null;
  try {
    const rects = r.getClientRects ? r.getClientRects() : [];
    rect = (rects && rects.length) ? rects[rects.length - 1] : r.getBoundingClientRect();
  } catch (e) { rect = null; }
  // range＝未扩公式的原选区（加粗要贴着用户真实选中那一段，不能带上整条公式）
  return { text, searchText, rect, range };
}

// 系统复制（Ctrl+C / 右键复制）：此前全站没有 copy 拦截，浏览器把 KaTeX 压扁成渲染
// 文本（`Ω→R2`），贴进画布搜索（索引存 LaTeX 本体）必然失配——2026-10-31 T420。
// 选区碰到 `.katex` 就按胶囊「复制」同款口径重写剪贴板纯文本（完整 $tex$/$$tex$$、
// 半截扩整条）；没碰公式返回空串＝不拦截，默认复制零变化。
function _nodeFsCopySelectionText() {
  const sel = window.getSelection ? window.getSelection() : null;
  if (!sel || !sel.rangeCount || sel.isCollapsed) return '';
  const range = sel.getRangeAt(0);
  try {
    if (!range.commonAncestorContainer || !document.contains(range.commonAncestorContainer)) return '';
  } catch (e) { return ''; }
  let frag = null;
  try { frag = range.cloneContents(); } catch (e) { return ''; }
  const hasFormula = !!(_nodeFsClosestKatex(range.startContainer)
    || _nodeFsClosestKatex(range.endContainer)
    || (frag && frag.querySelector && frag.querySelector('.katex')));
  if (!hasFormula) return '';
  let out = '';
  try { out = _nodeFsKatexFragmentText(_nodeFsExpandRangeToFormulas(range).cloneContents(), true); } catch (e) { return ''; }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// 追问引文：掐头去尾空行 → 最多 N 行（设置页引文行数）→ 最多 2000 字，
// 返回 { excerpt, truncated, truncBy }。truncBy＝最后一刀切在哪（2026-11-24 设置页
// 口径）：'lines' 按行截断 / 'chars' 按字数截断——浮条的截断提示据此分
// 「已取前 N 行 / 已取前 2000 字」两种文案（行数超了字数也超时按字数说）。
function _nodeFsBuildExcerpt(text) {
  const lines = String(text || '').split('\n');
  while (lines.length && !lines[0].replace(/\s/g, '')) lines.shift();
  while (lines.length && !lines[lines.length - 1].replace(/\s/g, '')) lines.pop();
  const maxLines = _nodeFsExcerptLines();
  let truncated = false;
  let truncBy = '';
  if (lines.length > maxLines) { truncated = true; truncBy = 'lines'; }
  let excerpt = lines.slice(0, maxLines).join('\n');
  if (excerpt.length > NODE_FS_EXCERPT_MAX) {
    excerpt = excerpt.slice(0, NODE_FS_EXCERPT_MAX);
    truncated = true;
    truncBy = 'chars';
  }
  return { excerpt, truncated, truncBy };
}

// ---------- 选段加粗（2026-11-17 用户拍板：不是只改显示，是改内容） ----------
// 用户要的动作＝「选中一段 → 用 ** 包住 → 存回节点原文」，重开全屏、画布卡片都该是粗体。
// 难点全在**把渲染后的可见文字映射回 Markdown 原文下标**：两层全屏吃的是已渲染 HTML，
// 原文里散布着 `**`、<formula>、链接语法，选中文字与原文并不同形。
// 做法：两侧同管归一（去 * ` ~、标签与 <formula>/\( \) 折成 $、空白压单空格）只用于
// 比对，插入下标永远取自原串的 map。定位不到就如实拒绝，绝不「看着变粗、重开就没了」。
// 取消加粗（T507，2026-11-17 用户报「已有加粗去不掉」）：选段整体落在一个粗体元素里就先试拆
// ——就近找成对的 **/__/<strong> 标签，找到就整段拆掉（选段只盖住粗体的一部分时也拆
// 整段：加粗是成段的，取消也整段取消）；找不到成对标记就如实拒绝，绝不往粗体里再套
// 一层 **。按钮同步拍板：不写中文，一枚粗衬线 B（本页浮条与预览页同款）。

const NODE_FS_BOLD_CTX = 12;       // 消歧上下文：去空白后正/后各取 12 字
const NODE_FS_BOLD_HITS_MAX = 40;  // 同一段文字出现太多次就不必再挑了（取最佳分）

// Markdown 原文 → 可比对串 + 下标映射。map[i] 是可比对串第 i 个字符在原文的下标。
function _nodeFsBoldScan(src) {
  const s = String(src || '');
  const out = [];
  const map = [];
  const push = (ch, idx) => { out.push(ch); map.push(idx); };
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === '<') {
      const rest = s.slice(i);
      let m = /^<formula\b[^>]*>/i.exec(rest);
      if (m) { push('$', i); i += m[0].length - 1; continue; }     // 行内公式：起点折成 $
      m = /^<\/formula\s*>/i.exec(rest);
      if (m) {                                                     // 收尾封口（不重复 $$）
        if (out.length && out[out.length - 1] !== '$') push('$', i);
        i += m[0].length - 1; continue;
      }
      m = /^<\/?[A-Za-z][A-Za-z0-9_-]*(\s[^>]*)?>/.exec(rest);      // 其余 XML 标签：渲染后看不见
      if (m) { i += m[0].length - 1; continue; }
    }
    if (ch === '\\' && (s.charAt(i + 1) === '(' || s.charAt(i + 1) === ')')) {
      push('$', i); i += 1; continue;                              // \( \) 同折成 $
    }
    if (ch === '*' || ch === '`' || ch === '~') continue;          // 强调/代码符：渲染后不显形
    if (/\s/.test(ch)) {
      if (!out.length || out[out.length - 1] === ' ') continue;     // 空白压成单个空格
      push(' ', i); continue;
    }
    push(ch, i);
  }
  return { text: out.join(''), map };
}

function _nodeFsBoldCommonSuffix(a, b) {
  const max = Math.min(a.length, b.length, NODE_FS_BOLD_CTX);
  let n = 0;
  while (n < max && a.charAt(a.length - 1 - n) === b.charAt(b.length - 1 - n)) n++;
  return n;
}

function _nodeFsBoldCommonPrefix(a, b) {
  const max = Math.min(a.length, b.length, NODE_FS_BOLD_CTX);
  let n = 0;
  while (n < max && a.charAt(n) === b.charAt(n)) n++;
  return n;
}

// 同一段文字可能出现多次：用选区前后的可见文字挑最像的那一处（拿不到上下文就取第一处）。
// 上下文在手还打平＝分不出是哪一处——如实拒绝（{ambiguous:true}），猜第一处会加粗
// 错字（485）：公式旁的选区曾被 KaTeX 双份文本污染上下文，两处打平后落在了前一处。
function _nodeFsBoldLocate(src, selText, ctx) {
  const index = _nodeFsBoldScan(src);
  const q = _nodeFsBoldScan(selText).text.replace(/^ | $/g, '');
  if (!q) return null;
  const hits = [];
  let from = 0;
  while (hits.length < NODE_FS_BOLD_HITS_MAX) {
    const at = index.text.indexOf(q, from);
    if (at < 0) break;
    hits.push(at);
    from = at + 1;
  }
  if (!hits.length) return null;
  const before = String((ctx && ctx.before) || '').replace(/\s+/g, '');
  const after = String((ctx && ctx.after) || '').replace(/\s+/g, '');
  let best = hits[0];
  let bestScore = -1;
  let tied = false;
  hits.forEach(at => {
    const score = _nodeFsBoldCommonSuffix(before, index.text.slice(0, at).replace(/ /g, ''))
      + _nodeFsBoldCommonPrefix(after, index.text.slice(at + q.length).replace(/ /g, ''));
    if (score > bestScore) { bestScore = score; best = at; tied = false; }
    else if (score === bestScore) tied = true;
  });
  if (tied && (before || after)) return { ambiguous: true };
  const start = index.map[best];
  const end = index.map[best + q.length - 1] + 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

// 能插不能插：挨着已有格式、跨空行、落在代码里都不碰——宁可拒绝，不制造半对 **
function _nodeFsBoldBlockedReason(src, span) {
  const s = String(src || '');
  const start = span.start;
  const end = span.end;
  const near = s.slice(Math.max(0, start - 1), Math.min(s.length, end + 1));
  if (/[*`~]/.test(near)) return '选段挨着已有格式（加粗/斜体/代码），换个范围再试';
  if (/\n[ \t]*\n/.test(s.slice(start, end))) return '一次只加粗一段，请单独选一段';
  if (((s.slice(0, start).match(/^\s*```/gm) || []).length) % 2 === 1) return '代码块里不加粗';
  const lineStart = s.lastIndexOf('\n', start - 1) + 1;
  if (((s.slice(lineStart, start).match(/`/g) || []).length) % 2 === 1) return '行内代码里不加粗';
  return '';
}

// 选段是否整体落在一个粗体元素（<strong>/<b>）里：是则这次点击是「取消加粗」。
// 两端必须在同一个元素里——跨出粗体边界的选区不算（那归「挨着已有格式」的拒绝口径管）
function _nodeFsBoldDomStrong(range) {
  try {
    const sc = range.startContainer;
    const startEl = sc && sc.nodeType === 1 ? sc : (sc && sc.parentElement);
    const strong = startEl && startEl.closest ? startEl.closest('strong, b') : null;
    if (!strong) return null;
    const ec = range.endContainer;
    const endEl = ec && ec.nodeType === 1 ? ec : (ec && ec.parentElement);
    if (!endEl || !strong.contains(endEl)) return null;
    return strong;
  } catch (e) { return null; }
}

// 选段外层若包着成对的粗体标记就去掉，返回去掉后的新原文；拆不到（没有/配不上对）
// 返回 null。三种原文形态都认：**…**（***…*** 只剥粗那一层、斜体保留）、__…__（只认
// 整段紧贴）、<strong>/<b> 直写标签（AI 偶尔不给 ** 直接给标签）。
// ** 不裸配：就近取选段前最近的开 ** 与后最近的闭 **，但开口必须顶着行首/空白/另一个
// *（否则多半是隔壁一句的闭符，如「**甲** *乙*」里选乙），再拿粗体元素的可见文字跟
// 标记内原文对形——「**甲** x __重点__ y **乙**」这种隔山错配在这里拦下。宁可拒绝不拆错。
function _nodeFsBoldUnmark(src, span, boldText) {
  const s = String(src || '');
  const want = String(boldText || '').replace(/\s+/g, '');
  const cut = (a, b, c, d) => s.slice(0, a) + s.slice(b, c) + s.slice(d); // 掐头去尾留内容
  // __…__：下划线族只认紧贴两侧的整段（半截选中的就近配对误伤面大，不认）
  if (span.start >= 2 && s.slice(span.start - 2, span.start) === '__'
    && s.slice(span.end, span.end + 2) === '__') {
    return cut(span.start - 2, span.start, span.end, span.end + 2);
  }
  const po = s.lastIndexOf('**', span.start);
  if (po >= 0 && /\S/.test(s.charAt(po + 2))
    && (po === 0 || /\s/.test(s.charAt(po - 1)) || s.charAt(po - 1) === '*')) {
    const pc = s.indexOf('**', span.end);
    if (pc >= po + 3 && /\S/.test(s.charAt(pc - 1))
      && (!want || _nodeFsBoldScan(s.slice(po + 2, pc)).text.replace(/\s+/g, '') === want)) {
      return cut(po, po + 2, pc, pc + 2);
    }
  }
  const openM = /<(strong|b)>$/i.exec(s.slice(Math.max(0, span.start - 8), span.start));
  const closeM = /^<\/(strong|b)\s*>/i.exec(s.slice(span.end, span.end + 10));
  if (openM && closeM && openM[1].toLowerCase() === closeM[1].toLowerCase()) {
    return cut(span.start - openM[0].length, span.start, span.end, span.end + closeM[0].length);
  }
  return null;
}

// 拆 <strong>/<b>：子节点放回原位再合并相邻文本节点——显示层就地跟上原文，不用重渲染
function _nodeFsBoldUnwrapEl(el) {
  try {
    const parent = el.parentNode;
    if (!parent) return false;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
    if (parent.normalize) parent.normalize();
    return true;
  } catch (e) { return false; }
}

// 忙态闸（2026-11-18）：节点正在生成时正文还在长——此刻写覆盖/自定义内容会把
// 流式尾巴永久遮蔽（读回自检读的是刚写的覆盖、恒过），还会落盘。渲染态编辑
// 共用这条写回链，同闸。口径同画布置灰（graph-render.js regenBusy）：自身 busy＋重生成名单
function _nodeFsNodeBusy(node) {
  if (!node) return false;
  const state = typeof _graphState === 'function' ? _graphState() : null;
  const live = state ? (state.nodes || []).find(n => n && n.id === node.id) : null;
  if ((live || node).busy) return true;
  if (typeof _regeneratingNodes !== 'undefined' && _regeneratingNodes && _regeneratingNodes.has(node.id)) return true;
  return false;
}

// 内容住哪儿：自己写的（customNodes）改 content；AI 回答/模块改节点覆盖表（harnessNodeOverrides，
// _nodeContent 与 _graphAnswerExpandRaw 都优先读它，不动 msg.content 原文）

// 未剥原文取材（493，2026-11-19）：answer 节点的展示文本剥过 <extend>／建议追问
// （_graphAnswerDisplayContent 只剥展示），拿展示文本当覆盖落盘＝把剥后版存成节点
// 正文，Φ 快照/apply（_syncHarnessFormulas 读 ov.content）从此只见剥后版。加粗的
// 插入位置必须按真原文算：展示与原文各定位一次，标记永远插进未剥原文。
// 其余 kind（custom/blank/module）原文＝展示，直接复用 _nodeFsSourceText。
function _nodeFsSourceTextRaw(node, message) {
  if (!node) return '';
  if (node.kind === 'answer' && !node.manual && node.messageIndex >= 0) {
    const state = typeof _graphState === 'function' ? _graphState() : {};
    const ov = ((state && state.harnessNodeOverrides) || {})[node.id];
    if (ov && ov.content != null) return String(ov.content);
    return message ? String(message.content || '') : '';
  }
  return _nodeFsSourceText(node, message);
}
function _nodeFsBoldTarget(node) {
  if (!node) return '';
  const state = typeof _graphState === 'function' ? _graphState() : null;
  if (!state) return '';
  if ((state.customNodes || []).some(item => item && item.id === node.id)) return 'custom';
  if (node.messageIndex >= 0) return 'override';
  return '';
}

function _nodeFsBoldAvailable(node) {
  if (!node) return false;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) return false; // 查阅模式不改内容
  if (_nodeFsNodeBusy(node)) return false; // 生成中正文还在长，见 _nodeFsNodeBusy
  if (!_nodeFsBoldTarget(node)) return false;
  // 围栏模块（HTML/图谱源码）里插 ** 只会把代码弄脏
  if (node.kind === 'module' && typeof _moduleFenceLang === 'function' && _moduleFenceLang(node)) return false;
  return true;
}

// 写回 + 自检：写完立刻按全屏同一条取文口径再读一次，读回不是新文本就回滚——
// 这类节点（blank 之类正文由别处生成）宁可报「改不了」，也不能让页面上留着假的粗体。
// opts（2026-11-18）：渲染态编辑共用这条链路，只换文案（summary 进撤销点、okMessage
// 是成功 toast、verb 进拒绝文案）；缺省值＝划词加粗，老调用零变化。
// opts.undo（T507）：这次是取消加粗——撤销摘要分开记「选段取消加粗」，undo 标记随
// 返回值走（桥上 ack 也带回预览页，那边好知道要拆 <strong> 而不是再包一层）
function _nodeFsBoldWrite(node, message, next, opts) {
  const undo = !!(opts && opts.undo);
  const verb = (opts && opts.verb) || '加粗';
  const state = typeof _graphState === 'function' ? _graphState() : null;
  const route = _nodeFsBoldTarget(node);
  if (!state || !route) return { ok: false, message: '这个节点不支持' + verb };
  // 写时再查一次忙态：可用性判定之后生成才启动的话，这里拦住（渲染态编辑保存同走此路）
  if (_nodeFsNodeBusy(node)) return { ok: false, message: '正在生成，等它写完再改' };
  if (typeof _pushGraphUndo === 'function') {
    _pushGraphUndo(false, { source: 'user', summary: (opts && opts.summary) || (undo ? '选段取消加粗' : '选段加粗') });
  }
  let rollback = null;
  if (route === 'custom') {
    const entry = (state.customNodes || []).find(item => item && item.id === node.id);
    const prevContent = entry ? entry.content : node.content;
    if (entry) { entry.content = next; entry.summary = typeof _graphSummary === 'function' ? _graphSummary(next) : ''; }
    node.content = next;
    rollback = () => {
      if (entry) { entry.content = prevContent; entry.summary = typeof _graphSummary === 'function' ? _graphSummary(prevContent) : ''; }
      node.content = prevContent;
    };
  } else {
    state.harnessNodeOverrides = state.harnessNodeOverrides || {};
    const had = Object.prototype.hasOwnProperty.call(state.harnessNodeOverrides, node.id);
    const prevOv = state.harnessNodeOverrides[node.id];
    state.harnessNodeOverrides[node.id] = Object.assign({}, prevOv || {}, { content: next });
    rollback = () => {
      if (had) state.harnessNodeOverrides[node.id] = prevOv;
      else delete state.harnessNodeOverrides[node.id];
    };
  }
  let after = '';
  try { after = _nodeFsSourceText(node, message); } catch (e) { after = ''; }
  // 读回走的是展示管道（answer 节点剥 <extend>／建议追问），预期值须按同一管道算
  // （493）——next 已是真原文（带标记），剥口后逐字比对才对得上；其余 kind 管道恒等
  let expected = next;
  if (route === 'override' && node.kind === 'answer' && !node.manual
    && typeof _graphAnswerDisplayContent === 'function') {
    try { expected = _graphAnswerDisplayContent(next, message, node); } catch (e) { expected = next; }
  }
  if (after !== expected) {
    rollback();
    return { ok: false, message: '这个节点改不了：正文由别处生成' };
  }
  if (typeof renderGraphCanvas === 'function') renderGraphCanvas();
  _saveGraphState(state);
  return { ok: true, message: (opts && opts.okMessage) || (undo ? '已取消加粗' : '已加粗'), undo };
}

// 选区所在块（一次只许一段）——块内换行可以，跨块拒绝
function _nodeFsBoldBlockOf(el) {
  const BLOCK = /^(P|LI|H1|H2|H3|H4|H5|H6|TD|TH|DD|DT|BLOCKQUOTE|PRE|DIV)$/;
  let cur = el && el.nodeType === 1 ? el : (el && el.parentElement);
  while (cur && cur.nodeType === 1) {
    if (BLOCK.test(String(cur.tagName || '').toUpperCase())) return cur;
    cur = cur.parentElement;
  }
  return null;
}

// 选区能不能加粗：碰公式/代码、跨段一律拒绝（跨段的 ** 在 Markdown 里不成对）
function _nodeFsBoldRangeGuard(range) {
  let frag = null;
  try { frag = range.cloneContents ? range.cloneContents() : null; } catch (e) { frag = null; }
  if ((frag && frag.querySelector && frag.querySelector('.katex'))
    || _nodeFsClosestKatex(range.startContainer) || _nodeFsClosestKatex(range.endContainer)) return '公式里不加粗';
  const a = _nodeFsBoldBlockOf(range.startContainer);
  const b = _nodeFsBoldBlockOf(range.endContainer);
  if (!a || !b || a !== b) return '一次只加粗一段，请只选一段再试';
  if (/^PRE$/.test(String(a.tagName || '').toUpperCase())) return '代码里不加粗';
  if (a.closest && a.closest('pre, code')) return '代码里不加粗';
  return '';
}

// 上下文取文也过公式这关（485）：.katex 里 MathML/HTML 各带一份正文，Range.toString()
// 会把公式文字翻倍——紧邻公式的选区上下文被污染，与原文索引（公式折 $tex$）对不上，
// 12 字窗口被废字吃光，同分时又取第一处就可能加粗错字。按选区提取同款口径折 $tex$/$$tex$$。
function _nodeFsBoldFold(r) {
  let frag = null;
  try { frag = r.cloneContents(); } catch (e) { frag = null; }
  if (frag && typeof _nodeFsKatexFragmentText === 'function') {
    try { return String(_nodeFsKatexFragmentText(frag, true) || ''); } catch (e) { /* 掉到底下 */ }
  }
  return String(r.toString() || '');
}

// 选区前后的可见文字（夹在容器内），给多命中挑位置用
function _nodeFsBoldContext(container, range) {
  const out = { before: '', after: '' };
  try {
    const pre = document.createRange();
    pre.selectNodeContents(container);
    pre.setEnd(range.startContainer, range.startOffset);
    out.before = _nodeFsBoldFold(pre).replace(/\s+/g, '').slice(-NODE_FS_BOLD_CTX);
    const post = document.createRange();
    post.selectNodeContents(container);
    post.setStart(range.endContainer, range.endOffset);
    out.after = _nodeFsBoldFold(post).replace(/\s+/g, '').slice(0, NODE_FS_BOLD_CTX);
  } catch (e) { /* 拿不到就按首个命中 */ }
  return out;
}

// 就地套 <strong>：写完原文后立刻看得见，不用重渲染（选区与滚动位置都留住）
function _nodeFsBoldWrapRange(range) {
  try {
    const strong = document.createElement('strong');
    strong.appendChild(range.extractContents());
    range.insertNode(strong);
    const after = document.createRange();
    after.selectNodeContents(strong);
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && sel.removeAllRanges) { sel.removeAllRanges(); sel.addRange(after); }
    return true;
  } catch (e) { return false; }
}

// 本页浮条专用：定位 → 写回 → 就地变粗
function _nodeFsBoldInPage(picked) {
  const st = _nfsState;
  if (!st) return;
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(st.nodeId) : null;
  if (!node) { if (typeof showToast === 'function') showToast('源节点已不在画布上'); _nodeFsHideBar(); return; }
  if (!_nodeFsBoldAvailable(node)) { if (typeof showToast === 'function') showToast('这个节点不支持加粗'); return; }
  // 点按钮可能把系统选区清掉：优先现取，退浮条出现时记住的那个 range
  const sel = window.getSelection ? window.getSelection() : null;
  let range = (sel && sel.rangeCount && !sel.isCollapsed) ? sel.getRangeAt(0) : null;
  if (!range || !st.container || !st.container.contains(range.commonAncestorContainer)) range = picked && picked.range ? picked.range : null;
  if (!range) { _nodeFsHideBar(); return; }
  try {
    if (!document.contains(range.commonAncestorContainer) || !st.container.contains(range.commonAncestorContainer)) {
      if (typeof showToast === 'function') showToast('选区已失效，请重新划选');
      return;
    }
  } catch (e) { return; }
  const bad = _nodeFsBoldRangeGuard(range);
  if (bad) { if (typeof showToast === 'function') showToast(bad); return; }
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = _nodeFsSourceText(node, message);
  const span = _nodeFsBoldLocate(src, String(range.toString() || ''), _nodeFsBoldContext(st.container, range));
  if (span && span.ambiguous) { if (typeof showToast === 'function') showToast('这段出现多处，分不清是哪一处——多选几个字再试'); return; }
  if (!span) { if (typeof showToast === 'function') showToast('没能在原文里找到这段，换个范围再试'); return; }
  // 插入位置按真原文算（493）：answer 展示文本剥过 <extend>/建议追问，拿展示偏移
  // 写回会把剥后版存成节点正文。原文里找不中（同一套上下文定位）宁可拒绝。
  const raw = _nodeFsSourceTextRaw(node, message);
  const spanR = (raw === src) ? span
    : _nodeFsBoldLocate(raw, String(range.toString() || ''), _nodeFsBoldContext(st.container, range));
  if (!spanR) { if (typeof showToast === 'function') showToast('没能在原文里找到这段，换个范围再试'); return; }
  // 先试「取消加粗」（T507，2026-11-17 用户报：已有加粗去不掉——blocked 的「挨着已有
  // 格式」会拒绝一切贴着 ** 的操作）：选段整体落在粗体元素里就拆真原文里成对的标记；
  // 拆不动就如实拒绝——绝不往粗体里再套一层 **（套了看不见，还谎报成功）
  const strongEl = _nodeFsBoldDomStrong(range);
  if (strongEl) {
    const plain = _nodeFsBoldUnmark(raw, spanR, strongEl.textContent);
    if (plain === null) { if (typeof showToast === 'function') showToast('这段的粗体在原文里找不到成对标记，取消不了'); return; }
    const result = _nodeFsBoldWrite(node, message, plain, { undo: true });
    if (!result.ok) { if (typeof showToast === 'function') showToast(result.message); return; }
    _nodeFsHideBar();
    if (_nodeFsBoldUnwrapEl(strongEl)) {
      if (typeof showToast === 'function') showToast('已取消加粗，并写回节点');
    } else if (typeof showToast === 'function') {
      showToast('已写回原文，重开全屏即可看到'); // 显示层没拆开：不假装已经变回来
    }
    return;
  }
  const blocked = _nodeFsBoldBlockedReason(raw, spanR);
  if (blocked) { if (typeof showToast === 'function') showToast(blocked); return; }
  const next = raw.slice(0, spanR.start) + '**' + raw.slice(spanR.start, spanR.end) + '**' + raw.slice(spanR.end);
  const result = _nodeFsBoldWrite(node, message, next);
  if (!result.ok) { if (typeof showToast === 'function') showToast(result.message); return; }
  _nodeFsBoldWrapRange(range);
  _nodeFsHideBar();
  if (typeof showToast === 'function') showToast('已加粗，并写回节点');
}

// 预览窗过桥：那边只有选段文字与上下文，按同一套定位改写主应用里的节点原文。
// inBold/boldText＝预览页自己的 DOM 判断（选段整体在一个粗体元素里＋该元素可见文字）：
// 主应用这边没有那扇窗的 DOM，撤不撤只能信这个 flag，成对标记的核对仍在本侧真原文里做
// （493 口径：raw）
function _nodeFsBoldFromBridge(node, text, before, after, inBold, boldText) {
  if (!_nodeFsBoldAvailable(node)) return { ok: false, message: '这个节点不支持加粗' };
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const src = _nodeFsSourceText(node, message);
  const span = _nodeFsBoldLocate(src, text, { before, after });
  if (span && span.ambiguous) return { ok: false, message: '这段出现多处，分不清是哪一处——多选几个字再试' };
  if (!span) return { ok: false, message: '没能在原文里找到这段，换个范围再试' };
  // 插入位置按真原文算（493，同 _nodeFsBoldInPage）
  const raw = _nodeFsSourceTextRaw(node, message);
  const spanR = (raw === src) ? span : _nodeFsBoldLocate(raw, text, { before, after });
  if (!spanR) return { ok: false, message: '没能在原文里找到这段，换个范围再试' };
  if (inBold) {
    const plain = _nodeFsBoldUnmark(raw, spanR, boldText);
    if (plain === null) return { ok: false, message: '这段的粗体在原文里找不到成对标记，取消不了' };
    return _nodeFsBoldWrite(node, message, plain, { undo: true });
  }
  const blocked = _nodeFsBoldBlockedReason(raw, spanR);
  if (blocked) return { ok: false, message: blocked };
  const next = raw.slice(0, spanR.start) + '**' + raw.slice(spanR.start, spanR.end) + '**' + raw.slice(spanR.end);
  return _nodeFsBoldWrite(node, message, next);
}

// ---------- 浮条（本页全屏层用；预览页有自己的一份内嵌实现） ----------

function _nodeFsHideBar() {
  if (_nfsSelTimer) { clearTimeout(_nfsSelTimer); _nfsSelTimer = 0; }
  if (_nfsBar) { _nfsBar.remove(); _nfsBar = null; }
  _nfsState = null;
}

function _nodeFsButtonHtml(act, label, iconName, primary, title) {
  const t = title || label;
  const svg = (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG && UI_ICON_SVG[iconName]) || '';
  const extra = svg ? ' node-fs-btn--icon' : '';
  return '<button type="button" class="node-fs-btn' + (primary ? ' node-fs-btn--primary' : '') + extra
    + '" data-act="' + act + '" aria-label="' + t + '" title="' + t + '">'
    + (svg || '<span class="node-fs-btn-label">' + label + '</span>') + '</button>';
}

function _nodeFsShowBar(overlay, container, picked) {
  _nodeFsHideBar();
  const overlayNode = overlay || document.querySelector('.graph-node-fs-overlay');
  if (!overlayNode) return;
  const nodeId = (overlayNode.dataset && overlayNode.dataset.nodeFsId) || '';
  const nodeTitle = (overlayNode.dataset && overlayNode.dataset.nodeFsTitle) || '';
  _nfsState = {
    overlay: overlayNode,
    container,
    nodeId,
    nodeTitle,
    fullText: picked.text,
    searchText: picked.searchText || picked.text,
    rect: picked.rect,
    range: picked.range || null, // 加粗用：点按钮时系统选区可能已被清掉
    expanded: false,
    quoteDropped: false,
  };
  const readonly = typeof phyIsReadonly === 'function' && phyIsReadonly();
  const bar = document.createElement('div');
  bar.className = 'node-fs-bar aurora-glass aurora-glass--compact';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '划词快捷工具');
  // 三件平铺（2026-10-25 拍板收窄）：追问（主色，只读隐藏）/ 复制 / 查找（只读保留，
  // 搜索面板是读操作）。加粗（2026-11-17）＝会改内容的动作，只读与围栏模块都不给。
  // 按钮开关（2026-11-24 设置页）：设置只做「要不要出现」，不绕过只读与节点资格闸；
  // 四枚全被关时不出空浮条（设置侧已拦最后一枚，这里是历史脏数据兜底）。
  let html = '';
  if (!readonly && _nodeFsActionOn('followup')) html += _nodeFsButtonHtml('followup', '追问', 'question', true);
  if (_nodeFsActionOn('copy')) html += _nodeFsButtonHtml('copy', '复制', 'copy', false);
  if (!readonly && _nodeFsActionOn('bold') && _nodeFsBoldAvailable(typeof _findGraphNode === 'function' ? _findGraphNode(nodeId) : null)) {
    // 加粗钮不写中文（2026-11-17 用户拍板，T507 并回）：一枚粗衬线 B，所见即「加粗」本身；
    // 语义留给 aria-label/title。按钮里只放这枚 B，不再叠图标或文字标签
    html += '<button type="button" class="node-fs-btn" data-act="bold" aria-label="加粗" '
      + 'title="选段加粗（粗体文字上再点一次取消）">'
      + '<span class="node-fs-btn-b" aria-hidden="true">B</span></button>';
  }
  if (_nodeFsActionOn('search')) html += _nodeFsButtonHtml('search', '查找', 'search', false, '在画布中查找');
  if (!html) { _nfsState = null; return; }
  bar.innerHTML = html;
  bar.style.visibility = 'hidden';
  overlayNode.appendChild(bar);
  _nfsBar = bar;
  _nodeFsPlaceBar(picked.rect);
  bar.style.visibility = '';
}

function _nodeFsPlaceBar(rect) {
  const bar = _nfsBar;
  if (!bar) return;
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const bw = bar.offsetWidth || 160;
  const bh = bar.offsetHeight || 36;
  const anchorLeft = rect && Number.isFinite(rect.left) ? rect.left : 12;
  const anchorTop = rect && Number.isFinite(rect.top) ? rect.top : 24;
  const anchorBottom = rect && Number.isFinite(rect.bottom) ? rect.bottom : anchorTop + 24;
  let touch = false;
  try { touch = typeof matchMedia === 'function' && matchMedia('(hover: none)').matches; } catch (e) { /* 桌面口径 */ }
  // 触摸端放选区上方，避开系统选择手柄；桌面优先下方 8px，空间不足翻上方；左右夹视口 8px
  let left = Math.min(Math.max(8, anchorLeft), Math.max(8, vw - bw - 8));
  let top = touch ? Math.max(8, anchorTop - bh - 8) : anchorBottom + 8;
  if (!touch && top + bh > vh - 8) top = Math.max(8, anchorTop - bh - 8);
  bar.style.left = left + 'px';
  bar.style.top = top + 'px';
}

function _nodeFsRunAction(act) {
  const st = _nfsState;
  const bar = _nfsBar;
  if (!st || !bar) return;
  // 首版漏写这枚分支：点「追问」整条落空、毫无反应（2026-10-25 真机事故）——
  // 冒烟已加回归断言（本文件与预览页脚本双端都必须把 followup 接到展开输入行）
  if (act === 'followup') { _nodeFsExpandInput(); return; }
  if (act === 'delquote') {
    st.quoteDropped = true;
    const row = bar.querySelector('.node-fs-quote-row');
    if (row) row.remove();
    return;
  }
  if (act === 'send') { _nodeFsSendFollowup(); return; }
  if (act === 'bold') { _nodeFsBoldInPage({ range: st.range }); return; }
  if (act === 'copy') { _nodeFsCopyText(st.fullText); _nodeFsHideBar(); return; }
  if (act === 'search') {
    _nodeFsSearchCanvas(st.searchText || st.fullText); // 查找用未扩公式选段（见 _nodeFsPickSearchText）
    _nodeFsHideBar();
    return;
  }
}

// 追问（A 拍板：先预填再发）——浮条原地展开输入行，不重建浮条（避免失焦）。
// 输入行是浮条的一部分：Esc/点外仍按「先收浮条再关全屏」整体收。
function _nodeFsExpandInput() {
  const st = _nfsState;
  const bar = _nfsBar;
  if (!st || !bar || st.expanded) return;
  st.expanded = true;
  bar.classList.add('node-fs-bar--expanded');
  const q = _nodeFsBuildExcerpt(st.fullText);
  // 截断提示分两种（2026-11-24 设置页口径）：行数超＝「已取前 N 行」、字数超＝「已取前 2000 字」
  const truncLabel = q.truncated
    ? (q.truncBy === 'chars' ? '已取前 ' + NODE_FS_EXCERPT_MAX + ' 字' : '已取前 ' + _nodeFsExcerptLines() + ' 行')
    : '';
  const chip = q.excerpt
    ? '<div class="node-fs-quote-row"><span class="node-fs-quote-chip" title="'
      + _nodeFsEscAttr(q.excerpt) + '">【聚焦选段】' + _nodeFsEscHtml(String(q.excerpt).replace(/\s+/g, ' ').slice(0, 60)) + '</span>'
      + '<button type="button" class="node-fs-quote-del" data-act="delquote" aria-label="移除引文" title="发送时不带这段引文">×</button></div>'
    : '';
  bar.innerHTML = chip
    + '<div class="node-fs-input-row">'
    + '<input type="text" class="node-fs-input" aria-label="追问内容" placeholder="想追问什么？（留空用默认问句）">'
    + (truncLabel ? '<span class="node-fs-trunc">' + truncLabel + '</span>' : '')
    + _nodeFsButtonHtml('send', '发送', 'send', true)
    + '</div>'
    + _nodeFsRouteButtonsHtml('node-fs-route');
  // 回答方式就地切换（不重建浮条：重画会把输入框里已打的字和焦点一起弄丢）
  const routeGroup = bar.querySelector('.node-fs-route');
  if (routeGroup) {
    routeGroup.addEventListener('click', ev => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('[data-route]') : null;
      if (!btn || !routeGroup.contains(btn)) return;
      ev.preventDefault();
      const next = _nodeFsRouteSet(btn.getAttribute('data-route'));
      routeGroup.querySelectorAll('[data-route]').forEach(item => {
        const on = item.getAttribute('data-route') === next;
        item.classList.toggle('is-current', on);
        item.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      // 点胶囊不该把光标从输入框里赶走（按钮默认会拿到焦点）
      const back = bar.querySelector('.node-fs-input');
      if (back) back.focus();
    });
  }
  const input = bar.querySelector('.node-fs-input');
  if (input) {
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); _nodeFsSendFollowup(); }
    });
    input.focus();
  }
  _nodeFsPlaceBar(st.rect);
}

function _nodeFsComposeFollowup(question, quote) {
  if (!quote) return question;
  return question + '\n\n【聚焦选段】\n' + String(quote).split('\n').map(l => '> ' + l).join('\n');
}

function _nodeFsSendFollowup() {
  const st = _nfsState;
  const bar = _nfsBar;
  if (!st) return;
  const input = bar ? bar.querySelector('.node-fs-input') : null;
  const question = (((input && input.value) || '').trim()) || _nodeFsDefaultQuestion();
  const quote = st.quoteDropped ? '' : _nodeFsBuildExcerpt(st.fullText).excerpt;
  const composed = _nodeFsComposeFollowup(question, quote);
  const nodeId = st.nodeId;
  _nodeFsHideBar();
  if (typeof closeNodeFullscreen === 'function') closeNodeFullscreen(); // 镜头要回到画布
  const node = (nodeId && typeof _findGraphNode === 'function') ? _findGraphNode(nodeId) : null;
  if (!node) {
    if (typeof showToast === 'function') showToast('源节点已不在画布上，追问没有落点');
    return;
  }
  // 端口优先取「追问」族输出口（_branchSourcePort 同分支拓展口径），没有退 out-0
  const port = (typeof _branchSourcePort === 'function') ? _branchSourcePort(node, 'followup') : 'out-0';
  // 回答方式：与画布追问卡同一条 opts 通道（startQuestionWorkflow 侧还有一道
  // 总开关闸，auto 关时降级 analysis）——浮条这条追问过去不带 routeMode，
  // 一律按 analysis 走，用户没法在这里要「直接回答」（2026-11-17 补）
  const route = _nodeFsRouteCurrent();
  if (typeof window.startQuestionWorkflow === 'function') {
    window.startQuestionWorkflow(composed, { sourceNodeId: node.id, sourcePort: port, queueLabel: '追问', followupRoute: route });
  } else if (typeof showToast === 'function') {
    showToast('发送链暂不可用');
  }
}

// ---------- 动作层共用件（本页与桥接收端两路共用） ----------

function _nodeFsCopyText(text) {
  const value = String(text || '');
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) { return false; }
  };
  const done = ok => { if (typeof showToast === 'function') showToast(ok ? '已复制' : '复制失败，请手动选择复制'); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(() => done(true), () => done(fallback()));
  } else {
    done(fallback());
  }
}

function _nodeFsSearchCanvas(text) {
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, NODE_FS_SEARCH_SNIPPET_MAX);
  if (typeof closeNodeFullscreen === 'function') closeNodeFullscreen(); // 搜索面板在画布层，别被全屏盖住
  if (typeof openGraphSearchPanel !== 'function') {
    if (typeof showToast === 'function') showToast('搜索面板未就绪');
    return;
  }
  openGraphSearchPanel();
  const input = document.getElementById('graphSearchInput');
  if (input) input.value = q;
  if (typeof graphSearchInputChanged === 'function') graphSearchInputChanged(q); // 140ms 防抖后当场搜
}

// ---------- 主应用侧：新窗口桥接收端 ----------

function _nodeFsMintPreviewToken() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return 'nfs_' + crypto.randomUUID().replace(/-/g, '');
  } catch (e) { /* 非安全上下文走兜底 */ }
  return 'nfs_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

// 桥上下文表：按 token 认窗，不再只留一条。
// 2026-11-17 用户报「预览窗里追问，回我『主应用未响应，当前只能复制』」——两处病根：
// ①上下文只活在内存里，主应用一刷新（F5）就全丢，预览窗此后所有动作只能超时；
// ②单槽：开第二个预览窗会把第一个顶掉，先开的那个窗静默失效。
// 现在：最近 4 条并存、按 token 找回；快照写 sessionStorage（同标签页，刷新仍在），
// 刷新后第一条消息把窗口认回来（win=null 时不比对 source，只认 token）。
function _nodeFsPersistPreviewCtx() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    // prevToken 必须一起落盘：超时后预览窗继续用旧 token，刷新恢复若不认旧 token，
    // e9534f8 加的兜底恰好在它要救的刷新场景里失效（2026-11-18）
    const slim = _nfsPreviewCtxs.map(c => ({ token: c.token, prevToken: c.prevToken || '', nodeId: c.nodeId, sessionId: c.sessionId, title: c.title }));
    sessionStorage.setItem(NODE_FS_PREVIEW_CTX_STORE, JSON.stringify(slim));
  } catch (e) { /* 存储被禁：退回纯内存，行为同旧版 */ }
}

function _nodeFsRestorePreviewCtx() {
  if (_nfsPreviewCtxs.length) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    const raw = sessionStorage.getItem(NODE_FS_PREVIEW_CTX_STORE);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return;
    _nfsPreviewCtxs = arr.filter(c => c && typeof c.token === 'string' && c.token)
      .slice(0, NODE_FS_PREVIEW_CTX_MAX)
      .map(c => ({
        token: c.token, prevToken: String(c.prevToken || ''),
        nodeId: String(c.nodeId || ''), sessionId: String(c.sessionId || ''),
        title: String(c.title || ''), win: null,
      }));
  } catch (e) { /* 坏快照当没有 */ }
}

// openNodeNewWindow（graph-custom.js）在开窗前登记上下文，开窗成功后补 win 引用
function _setNodeFsPreviewCtx(ctx) {
  // 刷新后先开新窗的场景：登记前先把旧窗快照合并进来，否则表非空，
  // 消息处理器里的 restore 被「非空即回」挡住，旧窗永久失联（2026-11-18）
  _nodeFsRestorePreviewCtx();
  if (!ctx || typeof ctx.token !== 'string' || !ctx.token) {
    // 只丢弃刚登记的那一条（graph-custom 在弹窗被拦时紧跟着调用）：多窗并存时
    // 清空整表会把还开着的别的预览窗一起废掉
    _nfsPreviewCtxs = _nfsPreviewCtxs.slice(1);
    _nodeFsPersistPreviewCtx();
    return;
  }
  const token = ctx.token;
  const rest = _nfsPreviewCtxs.filter(c => c.token !== token);
  _nfsPreviewCtxs = [{
    token,
    prevToken: '',
    nodeId: String(ctx.nodeId || ''),
    sessionId: String(ctx.sessionId || ''),
    title: String(ctx.title || ''),
    win: ctx.win || null,
  }].concat(rest).slice(0, NODE_FS_PREVIEW_CTX_MAX);
  _nodeFsPersistPreviewCtx();
}

function _attachNodeFsPreviewWin(win, token) {
  // 486 连开两扇：登记与开窗各是一段异步，「第一个没绑窗的槽」不一定是这扇窗的——
  // 后登记的先开窗时，窗会绑到别人的槽上，加粗/追问跟着落到别的节点。带 token 时
  // 只认自己那条（prevToken 也认，与 _nodeFsPreviewCtxFor 同口径）；实在认不出
  // （快照被刷新重建等极端情形）才退回旧口径，别让窗从此失联。
  let target = null;
  if (typeof token === 'string' && token) {
    target = _nfsPreviewCtxs.find(c => c.token === token || c.prevToken === token) || null;
  }
  if (!target) target = _nfsPreviewCtxs.find(c => !c.win) || _nfsPreviewCtxs[0] || null;
  if (target) target.win = win || null;
}

// 按 token 找上下文：已绑过窗口的只认那一个窗口；刷新后重建的（win=null）用第一条消息认窗。
// prevToken 也认——预览页没收到 ack 里的 nextToken 时会继续用上一枚，不放行就等于永久失效。
function _nodeFsPreviewCtxFor(msgToken, source) {
  const t = typeof msgToken === 'string' ? msgToken : '';
  if (!t) return null;
  for (let i = 0; i < _nfsPreviewCtxs.length; i++) {
    const c = _nfsPreviewCtxs[i];
    if (c.token !== t && c.prevToken !== t) continue;
    if (c.win && c.win !== source) continue;
    if (!c.win) c.win = source || null;
    return c;
  }
  return null;
}

// 预览窗关掉后上下文失效（仅在存在活动预览窗时兜底清理）
setInterval(() => {
  if (!_nfsPreviewCtxs.length) return;
  const alive = _nfsPreviewCtxs.filter(c => !(c.win && c.win.closed));
  if (alive.length !== _nfsPreviewCtxs.length) {
    _nfsPreviewCtxs = alive;
    _nodeFsPersistPreviewCtx();
  }
}, 3000);

window.addEventListener('message', ev => {
  if (!ev.origin || ev.origin !== location.origin) return;
  const d = ev.data;
  if (!d || d.__phymathia !== 1 || d.kind !== 'node-fs-action') return;
  if (NODE_FS_BRIDGE_ACTIONS.indexOf(d.action) < 0) return; // 动作白名单
  _nodeFsRestorePreviewCtx(); // 刷新后的第一发：从 sessionStorage 把窗认回来
  const ctx = _nodeFsPreviewCtxFor(d.token, ev.source);
  if (!ctx) return; // 认不出这扇窗：不执行、不应答（预览侧会提示重开窗口）
  _nodeFsPreviewAction(d, ev.source, ctx);
});

// 桥动作执行＋应答收口（2026-11-20 从监听器拆出）：渲染态编辑（edit）要在主应用重渲
// 公式/mermaid/viz 再把成品 HTML 带回预览页，是异步的；其余动作零 await 立即落账。
// token 轮换与 ack 都收在这一处——异步分支 await 完照常走，预览窗中途关掉时
// postMessage 会抛、catch 吞掉即可。
async function _nodeFsPreviewAction(d, source, ctx) {
  const text = String(d.text || '').slice(0, NODE_FS_BRIDGE_TEXT_MAX);
  // 预览页选的回答方式：白名单外的值一律当没选（老预览窗的脚本根本不带这字段，
  // 那种情况回落到主应用这边记住的那一档）
  const route = (d.route === 'direct' || d.route === 'analysis'
    || (d.route === 'auto' && _nodeFsRouteAutoEnabled())) ? d.route : '';
  const node = (ctx.nodeId && typeof _findGraphNode === 'function') ? _findGraphNode(ctx.nodeId) : null;
  let ok = true;
  let message = '';
  let undo = false; // 取消加粗时带回预览页：那边要拆 <strong> 而不是再包一层（T507）
  let html = null;  // 渲染态编辑专用：写回后按成品重渲的正文（预览页零渲染逻辑，直接换）
  let sig = null;   // 渲染态编辑专用：保存后新原文指纹（591④，Ctrl+S 快存留编辑态用）
  if (d.action === 'tex') {
    // 公式渲染查询（591②，2026-11-25）：纯只读不写回，节点/会话都不强求——预览窗
    // 「确定」时的一次性渲染，成品 HTML 走 ack 的 html 字段带回（与 edit 同字段）
    const r = (typeof _nodeFsTexRenderBridge === 'function')
      ? _nodeFsTexRenderBridge(String(d.tex || ''), d.display === true)
      : null;
    ok = !!(r && r.ok);
    message = (r && r.message) || (!r ? '主应用执行失败' : '');
    if (ok) html = r.html;
  } else {
    if (!node) { ok = false; message = '源节点已不在画布上'; }
    else if (String(ctx.sessionId || '') !== String((typeof currentSessionId !== 'undefined' && currentSessionId) || '')) {
      ok = false; message = '请先切回原画布再继续'; // 不跨会话建点
    }
  }
  if (ok && d.action !== 'tex') {
    // 不抢焦点：后台标签页的 window.focus() 被浏览器一律忽略（2026-10-25 真机实测），
    // 动作就地执行、用户自己切回主应用看结果；ack 文案照实说，不写「已转到主应用」
    try {
      if (d.action === 'followup') { _nodeFsBridgedFollowup(node, text, route); message = '追问已发到主画布'; }
      else if (d.action === 'search') { _nodeFsBridgedSearch(text); message = '已在主应用打开画布搜索'; }
      else if (d.action === 'bold') {
        // 加粗要消歧：预览窗把选段前后的可见文字一起带过来（before/after），够挑准那一处；
        // inBold/bt＝预览页 DOM 里「选段整体在粗体元素里＋元素可见文字」，取消加粗靠它定向
        const res = _nodeFsBoldFromBridge(node, text,
          String(d.before || '').slice(0, 64), String(d.after || '').slice(0, 64),
          d.inBold === true, String(d.bt || '').slice(0, 400));
        ok = !!res.ok;
        message = res.message || '';
        undo = !!res.undo;
      }
      else if (d.action === 'edit') {
        // 整篇写回：校验＋写回全在主应用（同步段，node-fs-edit.js），ok 后成品重渲随 ack 回；
        // sig＝保存后新原文指纹（591④），预览窗 Ctrl+S 快存留编辑态时过下一轮对账用
        if (typeof _nodeFsEditFromBridge === 'function') {
          const res = _nodeFsEditFromBridge(node, d.html, d.srcSig);
          ok = !!res.ok;
          message = res.message || '';
          sig = res.sig || null;
          if (res.ok && typeof _nodeFsEditRenderFresh === 'function') {
            html = await _nodeFsEditRenderFresh(node, res.src);
          }
        } else { ok = false; message = '主应用执行失败'; }
      }
    } catch (e) { ok = false; message = '主应用执行失败'; }
  }
  // token 轮换：本轮消费掉，随 ack 发新的一枚；上一枚留作 prevToken 兜底
  // （预览页若没收到 ack，下一发仍用旧 token，不放行就等于自己把自己锁死）
  const nextToken = _nodeFsMintPreviewToken();
  ctx.prevToken = ctx.token;
  ctx.token = nextToken;
  _nodeFsPersistPreviewCtx();
  try {
    source.postMessage(
      // seq 原样回显：预览侧按序号认领自己的 ack，并发动作不再串台（2026-11-18）；
      // undo＝这次是取消加粗（T507），预览页好就地拆 <strong> 而不是再包一层；
      // html＝edit 的成品正文（其余动作恒 null）；sig＝edit 的新原文指纹（591④，恒 null）
      { kind: 'node-fs-ack', __phymathia: 1, token: d.token, seq: d.seq, ok, message, undo, nextToken, html, sig },
      location.origin,
    );
  } catch (e2) { /* 预览窗已关，无从应答 */ }
}

// 桥上追问：预览页里已把「问题＋【聚焦选段】引文」拼成整句送来——浏览器不允许后台
// 页抢焦点（「跳转回主应用」真机实测做不到，2026-10-25），追问输入行因此落回预览页
// 本地展开；这里收到整句后直接从源节点长链，不开全屏层、不抢屏
function _nodeFsBridgedFollowup(node, text, route) {
  const port = (typeof _branchSourcePort === 'function') ? _branchSourcePort(node, 'followup') : 'out-0';
  if (typeof window.startQuestionWorkflow === 'function') {
    window.startQuestionWorkflow(String(text || ''), {
      sourceNodeId: node.id,
      sourcePort: port,
      queueLabel: '追问',
      followupRoute: route || _nodeFsRouteCurrent(),
    });
  }
}

function _nodeFsBridgedSearch(text) {
  _nodeFsSearchCanvas(text);
}

// ---------- 本页全屏层接线（graph-custom.openNodeFullscreen 调用） ----------

function attachNodeFsSelectionBar(overlay) {
  // 监听是全局常驻的，这里只清上一轮残留（浮条随旧 overlay 移除，状态跟着清）
  _nodeFsHideBar();
}

function _nodeFsOnSelectionSettled() {
  const overlay = document.querySelector('.graph-node-fs-overlay');
  if (!overlay) { _nodeFsHideBar(); return; }
  // 设置门控（2026-11-24）：总开关或「本页全屏」位置关掉就不弹——改动即时生效，
  // 已开的浮条一并收掉；「新窗口预览」位置在生成内嵌脚本时判（下次开窗生效）
  if (!_nodeFsSelectionMasterOn() || !_nodeFsScopeFullscreenOn()) { _nodeFsHideBar(); return; }
  if (_nfsState && _nfsState.expanded) return; // 输入行展开时不重判（用户在打字）
  // 渲染态编辑中不弹浮条（2026-11-18）：划词是在改正文，追问/加粗那套动作会打架；
  // 退出编辑后浮条自动恢复
  if (typeof _nodeFsEditActive === 'function' && _nodeFsEditActive()) return;
  const content = overlay.querySelector('.graph-node-fs-content');
  if (!content) return;
  const picked = _nodeFsPickSelection(content);
  if (!picked) { _nodeFsHideBar(); return; }
  _nodeFsShowBar(overlay, content, picked);
}

// 系统复制拦截：只在选区碰公式时改写纯文本，其余复制不碰（event 不 preventDefault）
document.addEventListener('copy', ev => {
  if (!ev.clipboardData) return;
  const text = _nodeFsCopySelectionText();
  if (!text) return;
  try {
    ev.clipboardData.setData('text/plain', text);
    ev.preventDefault();
  } catch (e) { /* 不支持改写就让默认复制照旧 */ }
});

document.addEventListener('selectionchange', () => {
  if (_nfsSelTimer) clearTimeout(_nfsSelTimer);
  _nfsSelTimer = setTimeout(_nodeFsOnSelectionSettled, 180); // 停止变化 180ms 再查，拖选多行不闪
});

document.addEventListener('pointerdown', ev => {
  if (_nfsBar && !_nfsBar.contains(ev.target)) _nodeFsHideBar();
}, true);

document.addEventListener('click', ev => {
  if (!_nfsBar) return;
  const t = ev.target;
  const btn = t && t.closest ? t.closest('[data-act]') : null;
  if (btn && _nfsBar.contains(btn)) {
    ev.preventDefault();
    _nodeFsRunAction(btn.getAttribute('data-act'));
  }
});

// Esc capture：先收浮条并断掉传播，ui.js 的「Esc 关全屏」这一轮就不触发——
// 第二次按 Esc 浮条已不在，才轮到关全屏
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Escape' || !_nfsBar) return;
  ev.preventDefault();
  ev.stopPropagation();
  _nodeFsHideBar();
}, true);

// scroll 不冒泡但 capture 能收到：正文滚动即收，浮条不遮刚读的那一行。
// 但浮条自己也会滚：追问输入框的字符一旦超过框宽，光标跟随会把 input 自身横向滚一下，
// 这枚 capture 监听照样收到（target 是 input），浮条当场自己关掉、打了一半的字全丢
// （2026-11-17 用户报「输入超过框长就自动关」）——来自浮条内部的滚动一律不算正文滚动。
document.addEventListener('scroll', ev => {
  if (!_nfsBar) return;
  const t = ev.target;
  if (t && t.nodeType === 1 && _nfsBar.contains(t)) return;
  _nodeFsHideBar();
}, true);
// 同理，软键盘／窗口尺寸变化也收浮条；但**输入行展开时不收**（2026-11-17 同批排查）：
// 手机上点开追问输入框，键盘一弹就是一次 resize，一收浮条字都打不进去——改成跟一次摆位。
window.addEventListener('resize', () => {
  if (!_nfsBar) return;
  if (_nfsState && _nfsState.expanded) { _nodeFsPlaceBar(_nfsState.rect); return; }
  _nodeFsHideBar();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && _nfsBar) _nodeFsHideBar(); });

// ---------- 预览页内嵌自包含脚本（字符串生成，不放 /js/ 外链） ----------
// file:// 单文件（bridge:false）与新窗口沙箱 iframe（bridge:true）两种场景都能跑，
// 不受构建改名影响。页面是深色定版，样式由脚本注入，与主应用浮条同类名视觉。

function _nodeFsEscHtml(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}

function _nodeFsEscAttr(s) {
  return _nodeFsEscHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}



// 内嵌脚本＝主应用浮条的过桥版：选区提取与 LaTeX 还原同款（查找查询 pickSearchText
// 与主应用 _nodeFsPickSearchText 一致——选区碰公式喂 tex 本体不带 $，索引侧 $ 已剥；
// 系统复制的 copy 拦截也在这里双胞胎一份）。三件工具（2026-10-25
// 用户拍板收窄）：追问＝本页展开输入行（引文 chip 可删）、拼好整句 postMessage 过桥
// 直发——浏览器不允许后台页抢焦点（「跳转回主应用」真机实测做不到），输入行只能
// 落在本页；复制页内完成；查找过桥回主应用开搜索面板。file:// 单文件（bridge:false）
// 没有壳中转只留复制。token 一次性，ack 里轮换的新 token 接着用。
// 预览页是独立 iframe/file 文档，读不到主应用的 UI_ICON_SVG，所以把用到的几枚随生成脚本
// 内嵌过去（同一份路径字符串，不新增网络请求）。缺 config 时给空表，运行时回落文字。
function _nodeFsPreviewIconTable() {
  const all = typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG ? UI_ICON_SVG : {};
  const pick = (k) => (typeof all[k] === 'string' ? all[k] : '');
  return {
    link: pick('link'),
    // 键名照旧；取值用双引号只为绕开冒烟对回应动作名的回潮拦截
    quote: pick("quote"),
    hr: pick('hr'),
    table: pick('table'),
    sigma: pick('sigma'),
    check: pick('check'),
    close: pick('close'),
    rowAdd: pick('rowAdd'),
    rowDel: pick('rowDel'),
    colAdd: pick('colAdd'),
    colDel: pick('colDel'),
    question: pick('question'),
    copy: pick('copy'),
    search: pick('search'),
    send: pick('send'),
  };
}

function _buildNodeFsPreviewScript(cfg) {
  const conf = {
    bridge: !!(cfg && cfg.bridge),
    readonly: !!(cfg && cfg.readonly),
    token: String((cfg && cfg.token) || ''),
    nodeId: String((cfg && cfg.nodeId) || ''),
    title: String((cfg && cfg.title) || ''),
    // 回答方式（2026-11-17）：预览页读不到主应用的账号命名空间（非默认账号的键带
    // u<id8>_ 前缀），所以初始值由主应用生成脚本时带过去；窗内再切只记在本窗内存，
    // 不回写——回写会落到无前缀的裸键上，与主应用那份对不上，反而像「没记住」
    route: (cfg && typeof cfg.route === 'string' && cfg.route) ? String(cfg.route) : _nodeFsRouteCurrent(),
    auto: _nodeFsRouteAutoEnabled(),
    // 渲染态编辑（2026-11-20）：资格闸＋入场往返校验都在主应用开窗时算好（openNodeNewWindow），
    // 真值才给铅笔；srcSig＝开窗时原文指纹，保存时随消息过桥对账，开窗后原文变过就拒整篇覆盖
    editable: !!(cfg && cfg.editable),
    srcSig: String((cfg && cfg.srcSig) || ''),
    // 划词助手设置（2026-11-24）：总开关∧「新窗口预览」位置关掉时窗内不弹浮条
    // （脚本仍要注入——渲染态编辑的铅笔同住这份脚本，不能整体缺席）。四按钮名单、
    // 默认问句与引文行数也一并当初始值带过去：预览页读不到主应用的账号命名空间
    // （非 default 账号键带 u<id8>_ 前缀），同 route 的道理
    enabled: _nodeFsSelectionAllowedPreview(),
    actions: {
      followup: _nodeFsActionOn('followup'),
      copy: _nodeFsActionOn('copy'),
      bold: _nodeFsActionOn('bold'),
      search: _nodeFsActionOn('search')
    },
    defQ: _nodeFsDefaultQuestion(),
    qLines: _nodeFsExcerptLines(),
  };
  const json = JSON.stringify(conf).replace(/<\//g, '<\\/'); // 防标题带 </script> 提前闭合
  // 格式工具条（591①，2026-11-25）：与全屏层同一份自包含 kit，源码原样嵌进来（只写一份）。
  // kit 源码里的闭合标签（"</svg>" 这类，都在字符串里）写进 script 会提前收尾：换成等价的
  // "<\/"（字符串与正则里同义）。换完整份脚本还须编译得过——冒烟的 new Function 契约兜底；
  // 混进 HTML 注释起头就不嵌（预览页没工具条，编辑照旧）
  const fmtSrc = typeof _nodeFsFmtKit === 'function' ? String(_nodeFsFmtKit) : '';
  const fmtJs = fmtSrc && fmtSrc.indexOf('<!--') < 0 ? '(' + fmtSrc.replace(/<\//g, '<\\/') + ')(NFS_ICONS)' : 'null';
  // 图标表随脚本内嵌（同一份 UI_ICON_SVG）；`</svg>` 的闭合标签同样要转义。
  const iconsJson = JSON.stringify(_nodeFsPreviewIconTable()).replace(/<\//g, '<\\/');
  return '(function(){'
    + 'var CFG=' + json + ';'
    + 'var NFS_ICONS=' + iconsJson + ';'
    + 'function ic(n){return NFS_ICONS&&typeof NFS_ICONS[n]==="string"?NFS_ICONS[n]:"";}'
    + 'var TOKEN=CFG.token||"";'
    + 'var SEQ=0;'
    + 'var BRIDGE=!!CFG.bridge;'
    + 'var READONLY=!!CFG.readonly;'
    // 划词助手设置（2026-11-24）：SELON＝总开关∧预览位置（主应用生成时算好）；
    // actOn＝四按钮名单；EXCERPT_LINES/DEFAULT_Q 按设置带值（qLines 已归一 1/3/5）
    + 'var MAX_TEXT=' + NODE_FS_BRIDGE_TEXT_MAX + ',EXCERPT_MAX=' + NODE_FS_EXCERPT_MAX + ',EXCERPT_LINES=' + (conf.qLines || NODE_FS_EXCERPT_LINES) + ';'
    + 'var DEFAULT_Q=' + JSON.stringify(String(conf.defQ || NODE_FS_FOLLOWUP_DEFAULT)) + ';'
    + 'var SELON=!!CFG.enabled;'
    + 'function actOn(n){return !CFG.actions||CFG.actions[n]!==false;}'
    // 回答方式：主应用带过来的初始值（见上方 conf.route 注释）；窗内可再切
    + 'var ROUTE=(CFG.route==="direct"||CFG.route==="analysis"||(CFG.route==="auto"&&CFG.auto))?CFG.route:(CFG.auto?"auto":"analysis");'
    + 'var ROUTE_AUTO=!!CFG.auto;'
    + 'var bar=null,picked=null,state=null,selTimer=0;'
    // 渲染态编辑会话（2026-11-20）：哑编辑面只管 DOM 与收发，序列化/自检/写回全在主应用
    + 'var EDITING=false,EDITDIRTY=false,EDITBUSY=false,EDITORIG="",EDITHANDS=[],PENCIL=null;'
    + 'var FMT=' + fmtJs + ';'
    + 'var FMTBAR=null,FMTMOUNT=null;'
    + 'var style=document.createElement("style");'
    + 'style.textContent=".cp-nfs-bar{position:fixed;z-index:60;display:flex;align-items:center;gap:2px;padding:4px;'
    + 'border-radius:999px;background:rgba(15,21,48,.92);border:1px solid rgba(139,147,184,.28);'
    + 'box-shadow:0 10px 30px rgba(2,6,23,.5);font-size:12.5px;-webkit-backdrop-filter:blur(14px) saturate(140%);backdrop-filter:blur(14px) saturate(140%);}'
    + '.cp-nfs-bar--expanded{flex-direction:column;align-items:stretch;gap:6px;border-radius:12px;padding:8px;min-width:min(420px,calc(100vw - 24px));}'
    + '.cp-nfs-btn{height:28px;padding:0 10px;border:0;background:transparent;color:#a7b0d6;border-radius:999px;'
    + 'font-size:12.5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}'
    + '.cp-nfs-btn:hover{color:#e6ebff;background:rgba(139,147,184,.14);}'
    + '.cp-nfs-btn svg{width:15px;height:15px;display:block;}'
    + '.cp-nfs-btn--icon{width:28px;padding:0;justify-content:center;}'
    + '.cp-nfs-btn--primary{color:#fff;background:#0e74e9;}'
    + '.cp-nfs-btn--primary:hover{background:#2b86f2;color:#fff;}'
    + '.cp-nfs-btn-b{font-family:Georgia,\'Times New Roman\',serif;font-weight:700;font-size:14px;line-height:1;}'
    + '.cp-nfs-quote-row{display:flex;align-items:center;gap:6px;min-width:0;}'
    + '.cp-nfs-quote-chip{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;'
    + 'color:#8b93b8;background:rgba(139,147,184,.14);border-radius:999px;padding:3px 10px;}'
    + '.cp-nfs-quote-del{flex:none;width:20px;height:20px;border:0;border-radius:50%;background:transparent;color:#8b93b8;cursor:pointer;font-size:13px;line-height:1;}'
    + '.cp-nfs-quote-del:hover{color:#e6ebff;background:rgba(139,147,184,.18);}'
    + '.cp-nfs-input-row{display:flex;align-items:center;gap:6px;}'
    + '.cp-nfs-input{flex:1;min-width:0;height:30px;border-radius:8px;border:1px solid rgba(139,147,184,.3);'
    + 'background:rgba(9,13,32,.6);color:#e6ebff;font-size:13px;padding:0 10px;outline:none;}'
    + '.cp-nfs-input:focus{border-color:rgba(45,212,191,.55);}'
    + '.cp-nfs-trunc{flex:none;font-size:11px;color:#8b93b8;white-space:nowrap;}'
    + '.cp-nfs-route{display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:2px;}'
    + '.cp-nfs-route-label{font-size:11px;color:#8b93b8;margin-right:2px;}'
    + '.cp-nfs-route-btn{height:24px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:transparent;'
    + 'color:#a7b0d6;font-size:12px;cursor:pointer;white-space:nowrap;font-family:inherit;}'
    + '.cp-nfs-route-btn:hover{color:#e6ebff;background:rgba(139,147,184,.14);}'
    + '.cp-nfs-route-btn.is-current{color:#e6ebff;background:rgba(139,147,184,.26);border-color:rgba(139,147,184,.5);font-weight:600;}'
    + '.cp-nfs-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%) translateY(8px);'
    + 'background:rgba(15,21,48,.95);border:1px solid rgba(139,147,184,.3);color:#e6ebff;font-size:12.5px;'
    + 'padding:8px 16px;border-radius:999px;opacity:0;transition:opacity .25s,transform .25s;pointer-events:none;z-index:70;}'
    + '.cp-nfs-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}'
    // 阅读页跟随主应用明暗后（2026-11-14），浮条改吃页面 --cp-* 令牌：fallback 就是
    // 原来的深色定值，file:// 单文件（无页面令牌）视觉与从前一致
    + '.cp-nfs-bar{background:var(--cp-bar-bg,rgba(15,21,48,.92));border-color:var(--cp-line,rgba(139,147,184,.28));'
    + 'box-shadow:0 10px 30px var(--cp-shadow,rgba(2,6,23,.5));}'
    + '.cp-nfs-btn{color:var(--cp-ink-2,#a7b0d6);}'
    + '.cp-nfs-btn:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    + '.cp-nfs-btn--primary{background:var(--cp-primary,#0e74e9);color:#fff;}'
    + '.cp-nfs-btn--primary:hover{background:var(--cp-primary-hover,#2b86f2);color:#fff;}'
    + '.cp-nfs-quote-chip{color:var(--cp-mute,#8b93b8);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    + '.cp-nfs-quote-del{color:var(--cp-mute,#8b93b8);}'
    + '.cp-nfs-quote-del:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    + '.cp-nfs-input{background:var(--cp-input-bg,rgba(9,13,32,.6));border-color:var(--cp-line,rgba(139,147,184,.3));'
    + 'color:var(--cp-ink-strong,#e6ebff);}'
    + '.cp-nfs-input:focus{border-color:var(--cp-focus,rgba(45,212,191,.55));}'
    + '.cp-nfs-trunc{color:var(--cp-mute,#8b93b8);}'
    + '.cp-nfs-route-label{color:var(--cp-mute,#8b93b8);}'
    + '.cp-nfs-route-btn{color:var(--cp-ink-2,#a7b0d6);}'
    + '.cp-nfs-route-btn:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    // 选中态吃主题主色（--cp-primary 深浅两套都有），只染底与描边、不抢「发送」那颗实心钮
    + '.cp-nfs-route-btn.is-current{color:var(--cp-primary,#e6ebff);'
    + 'background:color-mix(in srgb,var(--cp-primary,#8b93b8) 16%,transparent);'
    + 'border-color:color-mix(in srgb,var(--cp-primary,#8b93b8) 45%,transparent);font-weight:600;}'
    + '.cp-nfs-route-btn:focus-visible{outline:2px solid var(--cp-focus,rgba(139,147,184,.7));outline-offset:1px;}'
    + '.cp-nfs-toast{background:var(--cp-bar-bg,rgba(15,21,48,.95));border-color:var(--cp-line,rgba(139,147,184,.3));'
    + 'color:var(--cp-ink-strong,#e6ebff);}'
    // 渲染态编辑态样式（2026-11-20）：与全屏层 graph-override.css 的编辑面同观感，吃 --cp-* 令牌。
    // 追加规则必须在收尾的 "; 之前（手册明令，生成脚本才编译得过）
    + '.cp-edit-btn{flex:none;width:30px;height:30px;display:grid;place-items:center;'
    + 'border:1px solid var(--cp-line,rgba(139,147,184,.28));border-radius:8px;background:transparent;'
    + 'color:var(--cp-mute,#8b93b8);cursor:pointer;font-family:inherit;}'
    + '.cp-edit-btn:hover{color:var(--cp-ink-strong,#e6ebff);border-color:var(--cp-primary,#8b93b8);}'
    + '.cp-edit-btn svg{width:15px;height:15px;display:block;}'
    + '.cp-edit-btn.is-busy svg{display:none;}'
    + '.cp-edit-btn.is-busy::after{content:\'\';width:13px;height:13px;border:2px solid currentColor;'
    + 'border-right-color:transparent;border-radius:50%;animation:cp-spin .7s linear infinite;}'
    + '@keyframes cp-spin{to{transform:rotate(360deg)}}'
    + '.cp-edit-btn:disabled{opacity:.55;cursor:default;}'
    + '.cp-edit-btn--save{color:#fff;background:var(--cp-primary,#0e74e9);border-color:var(--cp-primary,#0e74e9);}'
    + '.cp-edit-btn--save:hover{color:#fff;background:var(--cp-primary-hover,#2b86f2);}'
    + '.cp-edit-btn--cancel{color:var(--cp-ink-2,#a7b0d6);}'
    + '.cp-edit-hint{font-size:12px;color:var(--cp-mute,#8b93b8);max-width:var(--cp-measure,748px);'
    + 'margin:0 auto 10px;padding:7px 12px;border:1px dashed var(--cp-line,rgba(139,147,184,.3));'
    + 'border-radius:10px;}'
    + ".cp-body[data-editing='1']{outline:2px dashed var(--cp-focus,rgba(139,147,184,.5));"
    + 'outline-offset:10px;border-radius:14px;}'
    + ".cp-body[data-editing='1'] .katex:hover,.cp-body[data-editing='1'] .katex-display:hover,"
    + ".cp-body[data-editing='1'] .mermaid-container:hover,.cp-body[data-editing='1'] .viz-card:hover,"
    + ".cp-body[data-editing='1'] pre:hover{outline:1px solid var(--cp-focus,rgba(139,147,184,.55));"
    + 'outline-offset:2px;border-radius:6px;}'
    // 格式工具条（2026-11-25）：与全屏层 graph-override.css 的 .nfs-fmt-* 同观感，吃 --cp-* 令牌；
    // 吸在头部（50px）下面。追加规则必须在收尾的 "; 之前（手册明令，生成脚本才编译得过）
    + '.nfs-fmt{position:sticky;top:58px;z-index:15;display:flex;flex-direction:column;gap:4px;'
    + 'max-width:var(--cp-measure,748px);margin:0 auto 10px;padding:4px;border-radius:12px;'
    + 'background:var(--cp-bar-bg,rgba(15,21,48,.92));border:1px solid var(--cp-line,rgba(139,147,184,.28));'
    + 'box-shadow:0 10px 30px var(--cp-shadow,rgba(2,6,23,.5));font-size:12.5px;color:var(--cp-ink-2,#a7b0d6);}'
    + '.nfs-fmt-row{display:flex;align-items:center;flex-wrap:wrap;gap:2px;}'
    + '.nfs-fmt-b{height:28px;min-width:28px;padding:0 8px;border:0;border-radius:999px;background:transparent;'
    + 'color:var(--cp-ink-2,#a7b0d6);font-size:12.5px;line-height:1;cursor:pointer;display:inline-flex;'
    + 'align-items:center;justify-content:center;gap:4px;white-space:nowrap;font-family:inherit;}'
    + '.nfs-fmt-b:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    + '.nfs-fmt-b:focus-visible,.nfs-fmt-block:focus-visible{outline:2px solid var(--cp-focus,rgba(139,147,184,.7));outline-offset:1px;}'
    + '.nfs-fmt-b[aria-pressed=true]{color:var(--cp-primary,#0e74e9);'
    + 'background:color-mix(in srgb,var(--cp-primary,#8b93b8) 16%,transparent);}'
    + '.nfs-fmt-g{font-family:Georgia,\'Times New Roman\',serif;font-size:14px;}'
    + '.nfs-fmt-bold{font-weight:700;}.nfs-fmt-italic{font-style:italic;}.nfs-fmt-strike{text-decoration:line-through;}'
    + '.nfs-fmt-mono{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;}'
    + '.nfs-fmt-icon svg{width:15px;height:15px;display:block;}'
    + '.nfs-fmt-b.nfs-fmt-icon{width:28px;padding:0;}'
    + '.nfs-fmt-sep{width:1px;height:18px;margin:0 6px;background:var(--cp-line,rgba(139,147,184,.28));}'
    + '.nfs-fmt-block{height:28px;max-width:118px;padding:0 6px;border:0;border-radius:999px;background:transparent;'
    + 'color:var(--cp-ink-2,#a7b0d6);font-size:12.5px;cursor:pointer;font-family:inherit;}'
    + '.nfs-fmt-block:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}'
    + '.nfs-fmt-link{display:flex;align-items:center;gap:4px;}'
    + '.nfs-fmt-link[hidden]{display:none;}'
    + '.nfs-fmt-url{flex:1 1 auto;min-width:0;height:30px;padding:0 10px;border-radius:8px;'
    + 'border:1px solid var(--cp-line,rgba(139,147,184,.3));background:var(--cp-input-bg,rgba(9,13,32,.6));'
    + 'color:var(--cp-ink-strong,#e6ebff);font-size:12.5px;font-family:inherit;outline:none;}'
    + '.nfs-fmt-url:focus{border-color:var(--cp-primary,#8b93b8);}'
    // 公式编辑行（591②）：与全屏层 graph-override.css 的 .nfs-fmt-tex-* 同观感（改观感两处同步）；
    // 追加规则必须在收尾的 "; 之前（手册明令，生成脚本才编译得过）
    + '.nfs-fmt-tex{display:flex;flex-direction:column;gap:6px;}'
    + '.nfs-fmt-tex[hidden]{display:none;}'
    + '.nfs-fmt-tex-in{width:100%;box-sizing:border-box;min-height:58px;resize:vertical;'
    + 'padding:8px 10px;border-radius:8px;border:1px solid var(--cp-line,rgba(139,147,184,.3));'
    + 'background:var(--cp-input-bg,rgba(9,13,32,.6));color:var(--cp-ink-strong,#e6ebff);'
    + 'font-family:ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.5;outline:none;}'
    + '.nfs-fmt-tex-in:focus{border-color:var(--cp-primary,#8b93b8);}'
    + '.nfs-fmt-tex-pv{padding:8px 12px;border-radius:8px;background:var(--cp-chip-bg,rgba(139,147,184,.12));'
    + 'min-height:22px;max-height:180px;overflow:auto;}'
    + '.nfs-fmt-tex-pv[hidden]{display:none;}'
    + '.nfs-fmt-tex-syms{display:flex;flex-wrap:wrap;gap:2px;max-height:118px;overflow-y:auto;}'
    + '.nfs-fmt-tex-grp{flex:none;width:100%;font-size:10.5px;color:var(--cp-mute,#8b93b8);margin:3px 0 1px 2px;}'
    + '.nfs-fmt-tex-sym{height:24px;min-width:26px;padding:0 6px;border:0;border-radius:6px;background:transparent;'
    + 'color:var(--cp-ink-2,#a7b0d6);font-size:13px;line-height:1;cursor:pointer;font-family:inherit;}'
    + '.nfs-fmt-tex-sym:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.18));}'
    + '.nfs-fmt-tex-foot{display:flex;align-items:center;gap:6px;}'
    + '.nfs-fmt-tex-mode{height:26px;max-width:96px;padding:0 4px;border:0;border-radius:999px;background:transparent;'
    + 'color:var(--cp-ink-2,#a7b0d6);font-size:12px;cursor:pointer;font-family:inherit;}'
    + '.nfs-fmt-tex-note{flex:1;min-width:0;font-size:11px;color:var(--cp-mute,#8b93b8);'
    + 'text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
    + ".cp-body[data-editing='1'] .nfs-fmt-texing{outline:2px solid var(--cp-focus,rgba(45,212,191,.65));"
    + 'outline-offset:2px;border-radius:6px;}'
    // 表格/语言上下文行（591③）与三选条（591④）：与全屏层 graph-override.css 同观感（改观感两处同步）；
    // 追加规则必须在收尾的 "; 之前（手册明令，生成脚本才编译得过）
    + '.nfs-fmt-tbl,.nfs-fmt-lang{display:flex;align-items:center;gap:2px;flex-wrap:wrap;}'
    + '.nfs-fmt-tbl[hidden],.nfs-fmt-lang[hidden]{display:none;}'
    + '.nfs-fmt-lang-lab{font-size:11px;color:var(--cp-mute,#8b93b8);padding:0 4px 0 2px;}'
    + '.nfs-fmt-lang-in{flex:1 1 auto;min-width:0;height:28px;padding:0 10px;border-radius:8px;'
    + 'border:1px solid var(--cp-line,rgba(139,147,184,.3));background:var(--cp-input-bg,rgba(9,13,32,.6));'
    + 'color:var(--cp-ink-strong,#e6ebff);font-size:12.5px;font-family:ui-monospace,Consolas,monospace;outline:none;}'
    + '.nfs-fmt-lang-in:focus{border-color:var(--cp-primary,#8b93b8);}'
    + '.cp-edit-confirm{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:10px auto 0;'
    + 'max-width:var(--cp-measure,748px);padding:8px 12px;border-radius:12px;'
    + 'background:var(--cp-bar-bg,rgba(15,21,48,.92));border:1px solid var(--cp-line,rgba(139,147,184,.28));'
    + 'box-shadow:0 10px 30px var(--cp-shadow,rgba(2,6,23,.5));font-size:12.5px;color:var(--cp-ink-2,#a7b0d6);}'
    + '.cp-edit-confirm-msg{flex:none;font-weight:600;color:var(--cp-ink-strong,#e6ebff);margin-right:2px;}'
    + '.cp-edit-confirm button{height:28px;padding:0 10px;border:0;border-radius:999px;'
    + 'background:var(--cp-chip-bg,rgba(139,147,184,.14));color:var(--cp-ink-2,#a7b0d6);'
    + 'font-size:12.5px;cursor:pointer;font-family:inherit;}'
    + '.cp-edit-confirm button:hover{color:var(--cp-ink-strong,#e6ebff);'
    + 'background:var(--cp-chip-bg,rgba(139,147,184,.24));}'
    + '";'
    + 'document.head.appendChild(style);'
    + 'function toast(msg){var t=document.getElementById("cp-nfs-toast");'
    + 'if(!t){t=document.createElement("div");t.id="cp-nfs-toast";t.className="cp-nfs-toast";document.body.appendChild(t);}'
    + 't.textContent=String(msg||"");t.classList.add("show");'
    + 'clearTimeout(t._timer);t._timer=setTimeout(function(){t.classList.remove("show");},2400);}'
    + 'function escHtml(s){var d=document.createElement("div");d.textContent=String(s==null?"":s);return d.innerHTML;}'
    + 'function escAttr(s){return escHtml(s).replace(/"/g,"&quot;").replace(/\'/g,"&#39;");}'
    + 'function oneLine(s){return String(s||"").replace(/\\s+/g," ").slice(0,60);}'
    + 'function closestKatex(n){var el=n&&n.nodeType===1?n:(n&&n.parentElement);'
    + 'while(el){if(el.classList&&el.classList.contains("katex"))return el;el=el.parentElement;}return null;}'
    + 'function katexTex(k){var ann=k&&k.querySelector?k.querySelector(\'annotation[encoding="application/x-tex"]\'):null;'
    + 'return ann?String(ann.textContent||""):"";}'
    + 'function expandRange(range){var r=range;try{var sk=closestKatex(range.startContainer),ek=closestKatex(range.endContainer);'
    + 'if(sk||ek){r=range.cloneRange();if(sk)r.setStartBefore(sk);if(ek)r.setEndAfter(ek);}}catch(e){}return r;}'
    + 'function fragText(frag,withDollar){if(frag&&frag.querySelectorAll){var ks=frag.querySelectorAll(".katex");'
    + 'for(var i=ks.length-1;i>=0;i--){var k=ks[i];var tex=katexTex(k);var repl=k.textContent||"";'
    + 'if(tex){if(!withDollar)repl=tex;else{var display=k.classList.contains("katex-display")||!!(k.closest&&k.closest(".katex-display"))||!!(k.querySelector&&k.querySelector(\'math[display="block"]\'));'
    + 'repl=(display?"$$":"$")+tex+(display?"$$":"$");}}'
    + 'var tn=document.createTextNode(repl);'
    + 'if(k.replaceWith)k.replaceWith(tn);else if(k.parentNode)k.parentNode.replaceChild(tn,k);}}'
    + 'return String(frag?frag.textContent||"":"");}'
    + 'function pickSearchText(range){var frag;try{frag=expandRange(range).cloneContents();}catch(e){return"";}'
    + 'if(!frag)return"";return fragText(frag,false);}'
    + 'function pickSelection(){var container=document.querySelector(".cp-body");if(!container)return null;'
    + 'var sel=window.getSelection?window.getSelection():null;if(!sel||!sel.rangeCount||sel.isCollapsed)return null;'
    + 'var range=sel.getRangeAt(0);if(!container.contains(range.commonAncestorContainer))return null;'
    + 'var r=expandRange(range);'
    + 'var frag;try{frag=r.cloneContents();}catch(e){return null;}'
    + 'var text=fragText(frag,true).replace(/\\n{3,}/g,"\\n\\n").trim();'
    + 'if(text.length<2)return null;'
    + 'var rect=null;try{var rects=r.getClientRects?r.getClientRects():[];'
    + 'rect=(rects&&rects.length)?rects[rects.length-1]:r.getBoundingClientRect();}catch(e){}'
    + 'var searchText=pickSearchText(range).replace(/\\s+/g," ").replace(/^\\s+|\\s+$/g,"")||text;'
    + 'return {text:text,searchText:searchText,rect:rect,range:range};}'
    // ---------- 选段加粗（2026-11-17）：本页只有快照，改原文得回主应用，显示在这边就地套/拆 <strong> ----------
    // 归一/定位/拒绝口径与主应用 _nodeFsBoldScan / _nodeFsBoldLocate / _nodeFsBoldBlockedReason 同源；
    // 取消加粗的 DOM 判断（domStrongOf，T507）只能在本页做——主应用没有这扇窗的 DOM，
    // 判定结果（inBold/bt）随消息过桥，成对标记的核对与写回仍在主应用真原文里（493 口径：raw）
    + 'function boldScan(src){var s=String(src||""),out=[],map=[];'
    + 'for(var i=0;i<s.length;i++){var ch=s.charAt(i),rest,m;'
    + 'if(ch==="<"){rest=s.slice(i);'
    + 'm=/^<formula\\b[^>]*>/i.exec(rest);if(m){out.push("$");map.push(i);i+=m[0].length-1;continue;}'
    + 'm=/^<\\/formula\\s*>/i.exec(rest);if(m){if(out.length&&out[out.length-1]!=="$"){out.push("$");map.push(i);}'
    + 'i+=m[0].length-1;continue;}'
    + 'm=/^<\\/?[A-Za-z][A-Za-z0-9_-]*(\\s[^>]*)?>/.exec(rest);if(m){i+=m[0].length-1;continue;}}'
    + 'if(ch==="\\\\"&&(s.charAt(i+1)==="("||s.charAt(i+1)===")")){out.push("$");map.push(i);i+=1;continue;}'
    + 'if(ch==="*"||ch==="`"||ch==="~")continue;'
    + 'if(/\\s/.test(ch)){if(!out.length||out[out.length-1]===" ")continue;out.push(" ");map.push(i);continue;}'
    + 'out.push(ch);map.push(i);}return {text:out.join(""),map:map};}'
    + 'function commonSuffix(a,b){var max=Math.min(a.length,b.length,12),n=0;'
    + 'while(n<max&&a.charAt(a.length-1-n)===b.charAt(b.length-1-n))n++;return n;}'
    + 'function commonPrefix(a,b){var max=Math.min(a.length,b.length,12),n=0;'
    + 'while(n<max&&a.charAt(n)===b.charAt(n))n++;return n;}'
    + 'function boldLocate(src,selText,ctx){var index=boldScan(src);'
    + 'var q=boldScan(selText).text.replace(/^ | $/g,"");if(!q)return null;'
    + 'var hits=[],from=0,at;while(hits.length<40){at=index.text.indexOf(q,from);if(at<0)break;hits.push(at);from=at+1;}'
    + 'if(!hits.length)return null;'
    + 'var before=String((ctx&&ctx.before)||"").replace(/\\s+/g,""),'
    + 'after=String((ctx&&ctx.after)||"").replace(/\\s+/g,"");'
    + 'var best=hits[0],bestScore=-1,tied=false;'
    + 'for(var i=0;i<hits.length;i++){var a=hits[i];'
    + 'var hb=index.text.slice(0,a).replace(/ /g,""),ha=index.text.slice(a+q.length).replace(/ /g,"");'
    + 'var score=commonSuffix(before,hb)+commonPrefix(after,ha);'
    + 'if(score>bestScore){bestScore=score;best=a;tied=false;}else if(score===bestScore)tied=true;}'
    + 'if(tied&&(before||after))return {ambiguous:true};'
    + 'var start=index.map[best],end=index.map[best+q.length-1]+1;'
    + 'if(!(end>start))return null;return {start:start,end:end};}'
    + 'function boldBlocked(src,span){var s=String(src||""),start=span.start,end=span.end;'
    + 'var near=s.slice(Math.max(0,start-1),Math.min(s.length,end+1));'
    + 'if(/[*`~]/.test(near))return "选段挨着已有格式（加粗/斜体/代码），换个范围再试";'
    + 'if(/\\n[ \\t]*\\n/.test(s.slice(start,end)))return "一次只加粗一段，请单独选一段";'
    + 'if((s.slice(0,start).match(/^\\s*```/gm)||[]).length%2===1)return "代码块里不加粗";'
    + 'var lineStart=s.lastIndexOf("\\n",start-1)+1;'
    + 'if((s.slice(lineStart,start).match(/`/g)||[]).length%2===1)return "行内代码里不加粗";'
    + 'return "";}'
    + 'function boldBlockOf(el){var BLOCK=/^(P|LI|H[1-6]|TD|TH|DD|DT|BLOCKQUOTE|PRE|DIV)$/;'
    + 'var cur=el&&el.nodeType===1?el:(el&&el.parentElement);'
    + 'while(cur&&cur.nodeType===1){if(BLOCK.test(String(cur.tagName||"").toUpperCase()))return cur;'
    + 'cur=cur.parentElement;}return null;}'
    + 'function boldGuard(range){var frag=null;try{frag=range.cloneContents?range.cloneContents():null;}catch(e){}'
    + 'if((frag&&frag.querySelector&&frag.querySelector(".katex"))||closestKatex(range.startContainer)'
    + '||closestKatex(range.endContainer))return "公式里不加粗";'
    + 'var a=boldBlockOf(range.startContainer),b=boldBlockOf(range.endContainer);'
    + 'if(!a||!b||a!==b)return "一次只加粗一段，请只选一段再试";'
    + 'if(/^PRE$/.test(String(a.tagName||"").toUpperCase()))return "代码里不加粗";'
    + 'if(a.closest&&a.closest("pre, code"))return "代码里不加粗";return "";}'
    + 'function boldFold(r){var frag=null;try{frag=r.cloneContents();}catch(e){}'
    + 'if(frag){try{return String(fragText(frag,true)||"");}catch(e){}}'
    + 'return String(r.toString?r.toString()||"":"");}'
    + 'function boldContext(container,range){var out={before:"",after:""};'
    + 'try{var pre=document.createRange();pre.selectNodeContents(container);'
    + 'pre.setEnd(range.startContainer,range.startOffset);'
    + 'out.before=boldFold(pre).replace(/\\s+/g,"").slice(-12);'
    + 'var post=document.createRange();post.selectNodeContents(container);'
    + 'post.setStart(range.endContainer,range.endOffset);'
    + 'out.after=boldFold(post).replace(/\\s+/g,"").slice(0,12);}catch(e){}return out;}'
    + 'function wrapBold(range){try{var strong=document.createElement("strong");'
    + 'strong.appendChild(range.extractContents());range.insertNode(strong);'
    + 'var after=document.createRange();after.selectNodeContents(strong);'
    + 'var sel=window.getSelection?window.getSelection():null;'
    + 'if(sel&&sel.removeAllRanges){sel.removeAllRanges();sel.addRange(after);}return true;}catch(e){return false;}}'
    // 取消加粗（T507，2026-11-17 用户报「已有加粗去不掉」）：选段整体落在一个粗体元素里就算
    // 取消——domStrongOf 认 <strong>/<b>（两端都要在同一个元素里），把元素可见文字
    // （bt）一并送过桥给主应用对形配对；写回成功后就地拆包，不重渲染
    + 'function domStrongOf(range){try{var sc=range.startContainer;'
    + 'var se=sc&&sc.nodeType===1?sc:(sc&&sc.parentElement);'
    + 'var st=se&&se.closest?se.closest("strong,b"):null;if(!st)return null;'
    + 'var ec=range.endContainer;var ee=ec&&ec.nodeType===1?ec:(ec&&ec.parentElement);'
    + 'return (ee&&st.contains(ee))?st:null;}catch(e){return null;}}'
    + 'function unwrapBold(el){try{var p=el.parentNode;if(!p)return false;'
    + 'while(el.firstChild)p.insertBefore(el.firstChild,el);'
    + 'p.removeChild(el);if(p.normalize)p.normalize();return true;}catch(e){return false;}}'
    // 先请主应用写回原文，写成了才在本窗变粗/拆粗——否则这一看着变了、重开就没了
    + 'function boldSel(){if(READONLY){toast("查阅模式下不能改内容");return;}'
    + 'var container=document.querySelector(".cp-body");if(!container)return;'
    + 'var sel=window.getSelection?window.getSelection():null;'
    + 'var range=(sel&&sel.rangeCount&&!sel.isCollapsed)?sel.getRangeAt(0):(picked?picked.range:null);'
    + 'if(!range)return;'
    + 'try{if(!container.contains(range.commonAncestorContainer))return;}catch(e){return;}'
    + 'var bad=boldGuard(range);if(bad){toast(bad);return;}'
    + 'var text=String(range.toString?range.toString():"");if(!text)return;'
    + 'var ctx=boldContext(container,range);'
    + 'var stEl=domStrongOf(range);'
    + 'postAction("bold",text,"",{before:ctx.before,after:ctx.after,'
    + 'inBold:stEl?true:false,bt:stEl?String(stEl.textContent||""):""},'
    + 'function(ok,msg,undo){'
    + 'if(!ok){toast(msg||"主应用没能写回原文");return;}'
    + 'if(undo){if(unwrapBold(stEl)){hideBar();toast(msg||"已取消加粗，并写回节点");}'
    + 'else{hideBar();toast("已写回原文，重开本页即可看到");}return;}'
    + 'if(wrapBold(range)){hideBar();toast("已加粗，并写回节点");}'
    + 'else{hideBar();toast("已写回原文，重开本页即可看到");}});}'
    + 'function copySelectionText(){var sel=window.getSelection?window.getSelection():null;'
    + 'if(!sel||!sel.rangeCount||sel.isCollapsed)return"";var range=sel.getRangeAt(0);'
    + 'try{if(!range.commonAncestorContainer||!document.contains(range.commonAncestorContainer))return"";}catch(e){return"";}'
    + 'var frag=null;try{frag=range.cloneContents();}catch(e){return"";}'
    + 'var has=!!(closestKatex(range.startContainer)||closestKatex(range.endContainer)||(frag&&frag.querySelector&&frag.querySelector(".katex")));'
    + 'if(!has)return"";var out="";'
    + 'try{out=fragText(expandRange(range).cloneContents(),true);}catch(e){return"";}'
    + 'return out.replace(/\\n{3,}/g,"\\n\\n").replace(/^\\s+|\\s+$/g,"");}'
    + 'document.addEventListener("copy",function(ev){if(!ev.clipboardData)return;var text=copySelectionText();if(!text)return;'
    + 'try{ev.clipboardData.setData("text/plain",text);ev.preventDefault();}catch(e){}});'
    + 'function buildExcerpt(text){var lines=String(text||"").split("\\n");'
    + 'while(lines.length&&!lines[0].replace(/\\s/g,""))lines.shift();'
    + 'while(lines.length&&!lines[lines.length-1].replace(/\\s/g,""))lines.pop();'
    + 'var truncated=false,truncBy="";'
    + 'if(lines.length>EXCERPT_LINES){truncated=true;truncBy="lines";}'
    + 'var excerpt=lines.slice(0,EXCERPT_LINES).join("\\n");'
    + 'if(excerpt.length>EXCERPT_MAX){excerpt=excerpt.slice(0,EXCERPT_MAX);truncated=true;truncBy="chars";}'
    + 'return {excerpt:excerpt,truncated:truncated,truncBy:truncBy};}'
    + 'function hideBar(){if(bar){if(bar.remove)bar.remove();else if(bar.parentNode)bar.parentNode.removeChild(bar);bar=null;}state=null;}'
    + 'function placeBar(rect){if(!bar)return;'
    + 'var vw=window.innerWidth||1200,vh=window.innerHeight||800;'
    + 'var bw=bar.offsetWidth||160,bh=bar.offsetHeight||36;'
    + 'var touch=false;try{touch=window.matchMedia&&window.matchMedia("(hover: none)").matches;}catch(e){}'
    + 'var al=rect&&isFinite(rect.left)?rect.left:12;'
    + 'var at=rect&&isFinite(rect.top)?rect.top:24;'
    + 'var ab=rect&&isFinite(rect.bottom)?rect.bottom:at+24;'
    + 'var left=Math.min(Math.max(8,al),Math.max(8,vw-bw-8));'
    + 'var top=touch?Math.max(8,at-bh-8):(ab+8);'
    + 'if(!touch&&top+bh>vh-8)top=Math.max(8,at-bh-8);'
    + 'bar.style.left=left+"px";bar.style.top=top+"px";}'
    + 'function btnHtml(act,label,icon,primary,title){var t=title||label;var svg=ic(icon);'
    + 'return "<button type=\\"button\\" class=\\"cp-nfs-btn"+(primary?" cp-nfs-btn--primary":"")+(svg?" cp-nfs-btn--icon":"")'
    + '+"\\" data-act=\\""+act+"\\" aria-label=\\""+t+"\\" title=\\""+t+"\\">"'
    + '+(svg||"<span class=\\"cp-nfs-label\\">"+label+"</span>")+"</button>";}'
    // 回答方式三枚胶囊（2026-11-17）：主应用浮条的同款文案与 title，类名换成 cp- 前缀
    + 'function routeHtml(){var html="<div class=\\"cp-nfs-route\\" role=\\"group\\" aria-label=\\"回答方式\\">'
    + '<span class=\\"cp-nfs-route-label\\">回答方式</span>";'
    + 'var b=function(r,label,hint){var on=ROUTE===r;'
    + 'return "<button type=\\"button\\" class=\\"cp-nfs-route-btn"+(on?" is-current":"")+"\\" data-route=\\""+r+"\\"'
    + ' aria-pressed=\\""+(on?"true":"false")+"\\" title=\\""+escAttr(hint)+"\\">"+label+"</button>";};'
    + 'if(ROUTE_AUTO)html+=b("auto","自动判断","由 AI 判断：一句话能答清就直接回答");'
    + 'html+=b("analysis","拆分分析","先拆成子问题铺开分析");'
    + 'html+=b("direct","直接回答","一次成文，不铺模块");'
    + 'return html+"</div>";}'
    // 窗内就地切换（不重建浮条：重画会丢输入框里的字与焦点）
    + 'function setRoute(r){if(r!=="direct"&&r!=="analysis"&&!(r==="auto"&&ROUTE_AUTO))return;ROUTE=r;'
    + 'var btns=bar?bar.querySelectorAll("[data-route]"):[];'
    + 'for(var i=0;i<btns.length;i++){var on=btns[i].getAttribute("data-route")===ROUTE;'
    + 'btns[i].className="cp-nfs-route-btn"+(on?" is-current":"");'
    + 'btns[i].setAttribute("aria-pressed",on?"true":"false");}'
    + 'var inp=bar?bar.querySelector(".cp-nfs-input"):null;if(inp)inp.focus();}'
    + 'function showBar(pk){hideBar();picked=pk;state={expanded:false,quoteDropped:false};'
    + 'bar=document.createElement("div");bar.className="cp-nfs-bar";bar.setAttribute("role","toolbar");'
    // 按钮开关（2026-11-24 设置页随 CFG.actions 带过来）：设置不绕只读/无桥资格闸；
    // 全关时不出空浮条（设置侧已拦最后一枚，这里是兜底）
    + 'var html="";'
    + 'if(BRIDGE&&!READONLY&&actOn("followup"))html+=btnHtml("followup","追问","question",true);'
    + 'if(actOn("copy"))html+=btnHtml("copy","复制","copy",false);'
    // 加粗要回主应用写原文：file:// 单文件（无桥）给不了，只读也不给。
    // 钮面不写中文（2026-11-17 用户拍板，T507 并回，与主应用浮条同款）：一枚粗衬线 B；
    // 语义走 aria/title。按钮里只放这枚 B，不再叠图标或文字标签
    + 'if(BRIDGE&&!READONLY&&actOn("bold"))html+="<button type=\\"button\\" class=\\"cp-nfs-btn\\" data-act=\\"bold\\" '
    + 'aria-label=\\"加粗\\" title=\\"选段加粗（粗体文字上再点一次取消）\\"><span class=\\"cp-nfs-btn-b\\">B</span></button>";'
    + 'if(BRIDGE&&actOn("search"))html+=btnHtml("search","查找","search",false,"在画布中查找");'
    + 'if(!html){bar=null;state=null;return;}'
    + 'bar.innerHTML=html;bar.style.visibility="hidden";document.body.appendChild(bar);'
    + 'placeBar(pk.rect);bar.style.visibility="";}'
    + 'function expandInput(){if(!state||state.expanded||!picked)return;state.expanded=true;'
    + 'bar.className="cp-nfs-bar cp-nfs-bar--expanded";'
    + 'var q=buildExcerpt(picked.text);var html="";'
    + 'if(q.excerpt&&!state.quoteDropped)html+="<div class=\\"cp-nfs-quote-row\\"><span class=\\"cp-nfs-quote-chip\\" title=\\""+escAttr(q.excerpt)+"\\">【聚焦选段】"+escHtml(oneLine(q.excerpt))+"</span>"'
    + '+"<button type=\\"button\\" class=\\"cp-nfs-quote-del\\" data-act=\\"delquote\\" aria-label=\\"移除引文\\" title=\\"发送时不带这段引文\\">×</button></div>";'
    + 'html+="<div class=\\"cp-nfs-input-row\\"><input type=\\"text\\" class=\\"cp-nfs-input\\" aria-label=\\"追问内容\\" placeholder=\\"想追问什么？（留空用默认问句）\\">"'
    // 截断提示分两种（2026-11-24 设置页口径，与主应用浮条同款）：行数超＝「已取前 N 行」、
    // 字数超＝「已取前 2000 字」
    + '+(q.truncated?"<span class=\\"cp-nfs-trunc\\">"+(q.truncBy==="chars"?"已取前 2000 字":"已取前 "+EXCERPT_LINES+" 行")+"</span>":"")'
    + '+"<button type=\\"button\\" class=\\"cp-nfs-btn cp-nfs-btn--primary"+(ic("send")?" cp-nfs-btn--icon":"")+"\\" data-act=\\"send\\" aria-label=\\"发送\\" title=\\"发送\\">"+(ic("send")||"发送")+"</button></div>";'
    // 回答方式（2026-11-17）：与主应用浮条、画布追问卡同一套三档口径
    + 'html+=routeHtml();'
    + 'bar.innerHTML=html;'
    + 'var input=bar.querySelector(".cp-nfs-input");'
    + 'if(input){input.addEventListener("keydown",function(ev){if(ev.key==="Enter"){ev.preventDefault();sendFollowup();}});input.focus();}'
    + 'placeBar(picked.rect);}'
    + 'function sendFollowup(){if(!state||!picked)return;'
    + 'var input=bar?bar.querySelector(".cp-nfs-input"):null;'
    + 'var question=((input&&input.value)||"").replace(/^\\s+|\\s+$/g,"")||DEFAULT_Q;'
    + 'var quote=state.quoteDropped?"":buildExcerpt(picked.text).excerpt;'
    + 'var composed=quote?question+"\\n\\n【聚焦选段】\\n"+quote.split("\\n").map(function(l){return "> "+l;}).join("\\n"):question;'
    + 'hideBar();postAction("followup",composed,ROUTE);}'
    + 'function copyText(text){var fallback=function(){try{var ta=document.createElement("textarea");'
    + 'ta.value=String(text||"");ta.style.cssText="position:fixed;left:-9999px;top:0;";'
    + 'document.body.appendChild(ta);ta.select();'
    + 'var ok=document.execCommand&&document.execCommand("copy");'
    + 'ta.parentNode.removeChild(ta);return !!ok;}catch(e){return false;}};'
    + 'var done=function(ok){toast(ok?"已复制":"复制失败，请手动选择复制");};'
    + 'if(navigator.clipboard&&navigator.clipboard.writeText){'
    + 'navigator.clipboard.writeText(String(text||"")).then(function(){done(true);},function(){done(fallback());});}'
    + 'else done(fallback());}'
    // ---------- 渲染态编辑（2026-11-20）：哑编辑面，序列化/自检/写回全在主应用 ----------
    // 铅笔（资格闸在主应用开窗时算好，CFG.editable 才注入）：插进 .cp-head、明暗钮之前
    + 'if(CFG.editable&&BRIDGE&&!READONLY){var cpHead=document.querySelector(".cp-head");'
    + 'var cpThemeBtn=document.getElementById("cpTheme");'
    + 'if(cpHead){PENCIL=document.createElement("button");PENCIL.id="cpEdit";PENCIL.type="button";'
    + 'PENCIL.className="cp-edit-btn";PENCIL.title="编辑正文";PENCIL.setAttribute("aria-label","编辑正文");'
    + 'PENCIL.innerHTML="<svg viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"1.6\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\" aria-hidden=\\"true\\"><path d=\\"M4 20l4.2-1.2L19.5 7.5a2 2 0 0 0-2.8-2.8L5.4 16 4 20z\\"/><path d=\\"M14.5 6.5l3 3\\"/></svg>";'
    + 'cpHead.insertBefore(PENCIL,cpThemeBtn&&cpThemeBtn.parentNode===cpHead?cpThemeBtn:null);'
    + 'PENCIL.addEventListener("click",function(){enterEdit();});}}'
    + 'function editContainer(){return document.querySelector(".cp-body");}'
    + 'function setEditBusy(on){var s=document.getElementById("cpEditSave"),c=document.getElementById("cpEditCancel");'
    + 'if(s){s.disabled=!!on;s.classList.toggle("is-busy",!!on);}if(c){c.disabled=!!on;}}'
    // 进编辑：hint 插在 .cp-body 外面（序列化只认 .cp-body 的子节点，hint 混进去会写回正文）、
    // 头部加保存/取消、原子块锁编辑。EDITORIG 留快照，取消时整份还原
    + 'function enterEdit(){if(EDITING||EDITBUSY)return;'
    + 'if(!BRIDGE){toast("此窗口未连接主应用，只能复制");return;}'
    + 'var container=editContainer();if(!container)return;'
    + 'hideBar();EDITORIG=String(container.innerHTML||"");EDITDIRTY=false;'
    + 'container.setAttribute("contenteditable","true");container.setAttribute("data-editing","1");'
    + 'var atoms=container.querySelectorAll(".katex, .katex-display, .mermaid-container, .viz-card, pre, img, input");'
    + 'for(var i=0;i<atoms.length;i++){try{atoms[i].setAttribute("contenteditable","false");}catch(e){}}'
    + 'var hint=document.createElement("div");hint.className="cp-edit-hint";'
    + 'hint.textContent="直接改正文；双击公式改 TeX，「＋ 公式」可插新公式；改完点右上角对勾写回节点";'
    + 'if(container.parentNode)container.parentNode.insertBefore(hint,container);'
    // 格式工具条（2026-11-25）：同一个 kit（FMT），插在正文上方；起不来不挡编辑
    + 'if(FMT&&container.parentNode){try{FMTBAR=FMT.build();container.parentNode.insertBefore(FMTBAR,container);'
    + 'FMTMOUNT=FMT.mount({container:container,bar:FMTBAR,onDirty:function(){EDITDIRTY=true;},toast:toast});}catch(e){FMTBAR=null;FMTMOUNT=null;}}'
    + 'if(PENCIL)PENCIL.style.display="none";'
    + 'var head=document.querySelector(".cp-head");var themeBtn=document.getElementById("cpTheme");'
    + 'if(head){var save=document.createElement("button");save.id="cpEditSave";save.type="button";'
    + 'save.className="cp-edit-btn cp-edit-btn--save";save.setAttribute("data-node-fs-save","1");'
    + 'save.innerHTML=ic("check")||"✓";save.title="保存并写回节点";save.setAttribute("aria-label","保存并写回节点");'
    + 'save.addEventListener("click",function(){saveEdit();});'
    + 'var cancel=document.createElement("button");cancel.id="cpEditCancel";cancel.type="button";'
    + 'cancel.className="cp-edit-btn cp-edit-btn--cancel";cancel.setAttribute("data-node-fs-cancel","1");'
    + 'cancel.innerHTML=ic("close")||"×";cancel.title="放弃这次改动";cancel.setAttribute("aria-label","放弃这次改动");'
    + 'cancel.addEventListener("click",function(){cancelEdit();});'
    + 'head.insertBefore(save,themeBtn&&themeBtn.parentNode===head?themeBtn:null);'
    + 'head.insertBefore(cancel,save);}'
    + 'var onInput=function(){EDITDIRTY=true;};'
    // 富文本粘贴（591③）：kit 的 paste 先上（白名单转换，处理成功已 preventDefault）；
    // 转不动（无 text/html／超限／全空）回纯文本路
    + 'var onPaste=function(ev){if(FMTMOUNT&&FMTMOUNT.paste){var h=false;try{h=!!FMTMOUNT.paste(ev);}catch(e){h=false;}if(h){EDITDIRTY=true;return;}}'
    + 'var text="";try{text=ev.clipboardData?String(ev.clipboardData.getData("text/plain")||""):"";}catch(e){text="";}'
    + 'if(ev&&ev.preventDefault)ev.preventDefault();if(!text)return;'
    + 'try{if(document.execCommand)document.execCommand("insertText",false,text);else throw new Error("no execCommand");}catch(e){'
    + 'try{var sel=window.getSelection?window.getSelection():null;if(sel&&sel.rangeCount){var r=sel.getRangeAt(0);r.deleteContents();r.insertNode(document.createTextNode(text));r.collapse(false);}}catch(e2){}}'
    + 'EDITDIRTY=true;};'
    + 'var onClick=function(ev){var a=ev&&ev.target&&ev.target.closest?ev.target.closest("a"):null;'
    + 'if(a&&container.contains(a)&&ev&&ev.preventDefault)ev.preventDefault();};'
    + 'EDITHANDS=[[container,"input",onInput],[container,"paste",onPaste],[container,"click",onClick]];'
    + 'for(var j=0;j<EDITHANDS.length;j++){try{EDITHANDS[j][0].addEventListener(EDITHANDS[j][1],EDITHANDS[j][2]);}catch(e){}}'
    + 'EDITING=true;try{container.focus();}catch(e){}}'
    // 退编辑：收监听/摘标记/去 hint/还原头部；reStore＝把开窗快照整份放回（取消路）。
    // 保存成功路传 false——正文刚被 ack 的成品 HTML 换过，不再回快照
    + 'function exitEdit(reStore){if(!EDITING)return;EDITING=false;hideEditConfirm();'
    + 'for(var i=0;i<EDITHANDS.length;i++){try{EDITHANDS[i][0].removeEventListener(EDITHANDS[i][1],EDITHANDS[i][2]);}catch(e){}}'
    + 'EDITHANDS=[];var container=editContainer();'
    + 'if(container){try{container.removeAttribute("contenteditable");container.removeAttribute("data-editing");}catch(e){}}'
    + 'if(FMTMOUNT){try{FMTMOUNT.destroy();}catch(e){}FMTMOUNT=null;FMTBAR=null;}'   // 连工具条一起摘掉
    + 'var hint=document.querySelector(".cp-edit-hint");if(hint&&hint.parentNode)hint.parentNode.removeChild(hint);'
    + 'var s=document.getElementById("cpEditSave"),c=document.getElementById("cpEditCancel");'
    + 'if(s&&s.parentNode)s.parentNode.removeChild(s);if(c&&c.parentNode)c.parentNode.removeChild(c);'
    + 'if(PENCIL)PENCIL.style.display="";EDITDIRTY=false;EDITBUSY=false;'
    + 'if(reStore&&container&&EDITORIG){try{container.innerHTML=EDITORIG;}catch(e){}}EDITORIG="";}'
    + 'function relockAtoms(c){var as=c.querySelectorAll(".katex, .katex-display, .mermaid-container, .viz-card, pre, img, input");'
    + 'for(var i=0;i<as.length;i++){try{as[i].setAttribute("contenteditable","false");}catch(e){}}}'
    // 三选条（591④）：改动未保存时关编辑给出路——保存并退出／放弃修改／继续编辑。
    // DOM 与行为全在内嵌脚本（预览窗是独立 iframe，主应用的条子够不着）
    + 'var CONFIRMEL=null;'
    + 'function hideEditConfirm(){if(CONFIRMEL){try{CONFIRMEL.remove();}catch(e){}CONFIRMEL=null;}}'
    + 'function showEditConfirm(){if(!EDITING||CONFIRMEL)return;var host=editContainer();'
    + 'if(!host||!host.parentNode)return;'
    + 'var bar=document.createElement("div");bar.className="cp-edit-confirm";'
    + 'bar.innerHTML="<span class=\'cp-edit-confirm-msg\'>改动还没保存</span>'
    + '<button type=\'button\' data-c=\'save\'>保存并退出</button>'
    + '<button type=\'button\' data-c=\'discard\'>放弃修改</button>'
    + '<button type=\'button\' data-c=\'stay\'>继续编辑</button>";'
    + 'bar.addEventListener("click",function(ev){var b=ev&&ev.target&&ev.target.closest?ev.target.closest("[data-c]"):null;'
    + 'if(!b)return;if(ev.preventDefault)ev.preventDefault();var c=b.getAttribute("data-c");hideEditConfirm();'
    + 'if(c==="save")saveEdit(false);else if(c==="discard")cancelEdit();});'
    + 'host.parentNode.insertBefore(bar,host.nextSibling);CONFIRMEL=bar;}'
    // Ctrl+S＝快存不退出（591④）：存完留在编辑态继续改。输入行开着只收行（带未定稿
    // 输入去保存会拿旧 DOM 存）；没在编辑不拦，浏览器默认行为照旧
    + 'function saveEdit(stay){if(!EDITING||EDITBUSY)return;var container=editContainer();if(!container)return;'
    + 'EDITBUSY=true;setEditBusy(true);'
    + 'postAction("edit","","",{html:String(container.innerHTML||""),srcSig:CFG.srcSig||""},'
    + 'function(ok,msg,undo,ack){EDITBUSY=false;setEditBusy(false);'
    + 'if(ok){var fresh=ack&&ack.html?String(ack.html):null;'
    + 'if(fresh){try{container.innerHTML=fresh;}catch(e){}}'
    + 'if(ack&&ack.sig)CFG.srcSig=String(ack.sig);'
    + 'if(stay){if(fresh)EDITORIG=fresh;if(container)relockAtoms(container);'
    + 'if(FMTMOUNT&&FMTMOUNT.reset)try{FMTMOUNT.reset();}catch(e0){}'
    + 'EDITDIRTY=false;hideEditConfirm();try{recalcMeta();}catch(e1){}toast(msg||"已保存，仍在编辑");}'
    + 'else{exitEdit(false);try{recalcMeta();}catch(e2){}toast(msg||"已保存，并写回节点");}}'
    + 'else{toast(msg||"保存失败，还停在编辑态");}});}'
    + 'function cancelEdit(){if(!EDITING||EDITBUSY)return;hideEditConfirm();exitEdit(true);toast("已取消编辑，改动已还原");}'
    + 'function postAction(action,text,route,extra,onDone){'
    + 'if(!BRIDGE){toast("此窗口未连接主应用，只能复制");return;}'
    + 'var msg={kind:"node-fs-action",__phymathia:1,token:TOKEN,seq:++SEQ,action:action,'
    + 'text:String(text||"").slice(0,MAX_TEXT),title:CFG.title||"",route:String(route||""),'
    // 加粗消歧要选段前后文（同一句话常在本页出现多次）；inBold/bt＝取消加粗的
    // DOM 判定（选段整体在一个粗体元素里＋元素可见文字），主应用信这个 flag 定向
    + 'before:String((extra&&extra.before)||""),after:String((extra&&extra.after)||""),'
    + 'inBold:!!(extra&&extra.inBold),bt:String((extra&&extra.bt)||"")};'
    // edit 专用的整篇 DOM 与原文指纹：文本上限那条（MAX_TEXT）只管 text，这里不截——
    // innerHTML 截断＝静默损坏，主应用侧有 NODE_FS_EDIT_HTML_MAX 硬拒
    + 'if(extra&&extra.html!=null)msg.html=String(extra.html);'
    + 'if(extra&&extra.srcSig)msg.srcSig=String(extra.srcSig);'
    // tex/display＝公式渲染查询（591②）：预览页零渲染逻辑，确定时过桥渲一回
    + 'if(extra&&extra.tex!=null)msg.tex=String(extra.tex);'
    + 'if(extra&&extra.display!=null)msg.display=extra.display===true;'
    + 'var notified=false;var TMO=action==="edit"?10000:2500;'
    + 'var onAck=function(ev){var d=ev.data;'
    + 'if(!d||d.__phymathia!==1||d.kind!=="node-fs-ack")return;'
    + 'if(d.nextToken)TOKEN=d.nextToken;'
    // 别人的 ack（并发动作各有一枚）：只追平 token、不认领——否则第一枚 ack 会把
    // 所有挂起动作一起了结，加粗可能「假粗」（2026-11-18）。老主应用不回显 seq，照旧放行
    + 'if(typeof d.seq==="number"&&d.seq!==msg.seq)return;'
    // 迟到的 ack（超时后才到）只用来把 token 追平，不再弹第二次话——token 追不上的话，
    // 这扇窗此后每一发都会被主应用当成陌生 token 丢掉，只能一直超时
    + 'if(notified){window.removeEventListener("message",onAck);return;}'
    + 'notified=true;window.removeEventListener("message",onAck);'
    // 带回调的动作（加粗）自己决定怎么说话：写回成败要说清，别让页面粗了但没存；
    // undo＝这次是取消加粗（ack 原样带回，T507），预览页好就地拆 <strong>
    + 'if(typeof onDone==="function"){onDone(!!d.ok,d.message||"",d.undo===true,d);return;}'
    + 'toast(d.ok?(d.message||"已发送到主应用"):(d.message||"主应用未能执行该操作"));};'
    + 'window.addEventListener("message",onAck);'
    + 'try{window.parent.postMessage(msg,"*");}catch(e){notified=true;toast("发送失败");}'
    + 'setTimeout(function(){if(notified)return;notified=true;'
    + 'toast("主应用没回应，再点一次发送");},TMO);}'
    // 公式渲染的桥接钩子（591②）：kit 的 texApply 在无本地渲染器时调它，ack 的 html
    // 回去落 DOM——渲染全在主应用，预览页零渲染逻辑
    + 'if(BRIDGE&&!READONLY){window.nodeFsTexBridge=function(tex,display,cb){'
    + 'postAction("tex","","",{tex:String(tex||""),display:!!display},'
    + 'function(ok,msg,undo,ack){cb(!!ok,ack&&ack.html?String(ack.html):"",msg||"");});};}'
    + 'function runAction(act){'
    + 'if(!state)return;'
    + 'if(act==="followup"){expandInput();return;}'
    + 'if(act==="delquote"){state.quoteDropped=true;var row=bar.querySelector(".cp-nfs-quote-row");'
    + 'if(row&&row.parentNode)row.parentNode.removeChild(row);return;}'
    + 'if(act==="send"){sendFollowup();return;}'
    + 'if(act==="bold"){boldSel();return;}'
    + 'if(!picked)return;'
    + 'if(act==="copy"){copyText(picked.text);hideBar();return;}'
    + 'if(act==="search"){postAction("search",picked.searchText||picked.text);hideBar();return;}}'
    + 'document.addEventListener("pointerdown",function(ev){if(!bar)return;'
    + 'if(!bar.contains(ev.target))hideBar();},true);'
    + 'document.addEventListener("click",function(ev){if(!bar)return;var t=ev.target;'
    // 回答方式胶囊不是「动作」，先认掉（data-act 那条只跑追问/复制/查找）
    + 'var rb=t&&t.closest?t.closest("[data-route]"):null;'
    + 'if(rb&&bar.contains(rb)){ev.preventDefault();setRoute(rb.getAttribute("data-route"));return;}'
    + 'var btn=t&&t.closest?t.closest("[data-act]"):null;'
    + 'if(btn&&bar.contains(btn)){ev.preventDefault();runAction(btn.getAttribute("data-act"));}});'
    + 'document.addEventListener("keydown",function(ev){'
    // Ctrl+S＝快存不退出（591④）：没在编辑不拦，浏览器默认行为照旧
    + 'if((ev.ctrlKey||ev.metaKey)&&!ev.altKey&&(ev.key==="s"||ev.key==="S")){'
    + 'if(!EDITING)return;ev.preventDefault();ev.stopPropagation();'
    + 'if(FMTMOUNT&&FMTMOUNT.escape())return;saveEdit(true);return;}'
    + 'if(ev.key!=="Escape")return;'
    // 渲染态编辑中 Esc 先管编辑（与全屏层同口径）：三选条开着只收条子；有改动弹条（591④）
    + 'if(EDITING){ev.preventDefault();ev.stopPropagation();'
    + 'if(CONFIRMEL){hideEditConfirm();return;}'
    // 链接输入行开着：这一下 Esc 只收输入行（与全屏层同款）
    + 'if(FMTMOUNT&&FMTMOUNT.escape())return;'
    + 'if(EDITDIRTY){showEditConfirm();return;}'
    + 'exitEdit(true);toast("已退出编辑");return;}'
    + 'if(!bar)return;ev.preventDefault();ev.stopPropagation();hideBar();},true);'
    // 关窗守卫（591④）：编辑中且有未保存改动，浏览器原生弹确认；存过／没进编辑不拦
    + 'window.addEventListener("beforeunload",function(ev){if(!EDITING||!EDITDIRTY)return;'
    + 'ev.preventDefault();ev.returnValue="";});'
    // 浮条内部滚动（输入框字符超宽后光标跟随横滚）不收，口径同主应用侧
    + 'document.addEventListener("scroll",function(ev){if(!bar)return;var t=ev.target;'
    + 'if(t&&t.nodeType===1&&bar.contains(t))return;hideBar();},true);'
    // 软键盘会带来 resize：展开态跟着摆位，不收起（口径同主应用侧）
    + 'window.addEventListener("resize",function(){if(!bar)return;'
    + 'if(state&&state.expanded){placeBar(picked?picked.rect:null);return;}hideBar();});'
    + 'document.addEventListener("selectionchange",function(){clearTimeout(selTimer);'
    // 渲染态编辑中浮条收声（口径同主应用 _nodeFsOnSelectionSettled 的 _nodeFsEditActive 守卫）；
    // 划词助手总开关∧「新窗口预览」位置关掉不弹（SELON，主应用生成脚本时算好，下次开窗生效）
    + 'selTimer=setTimeout(function(){if(EDITING)return;if(state&&state.expanded)return;'
    + 'if(!SELON){hideBar();return;}'
    + 'var pk=pickSelection();if(pk)showBar(pk);else hideBar();},180);});'
    + '})();';
}
