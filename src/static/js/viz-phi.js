// ===== Φ 可视化助手（2026-12-12，第 1–2 期） =====
// 挂在每张交互式可视化卡片旁：答疑（agent 槽）+ 元素选择器（iframe 内第四座桥采集）。
// 第 3 期再接改图写回/撤销/选框保留，第 4 期接截图标注；本文件先把面板、意图判定、
// 元素标签、错误卡与上下文拼装做成稳定面。
//
// 关键约束：可视化 iframe 是 sandbox="allow-scripts"（无 allow-same-origin），父页面
// 读不到里面。所有采集都在 iframe 内的 _VIZ_PHI_BRIDGE（render.js）完成，本文件只负责
// 发指令、收 postMessage、把结果变成标签/上下文。父侧绝不尝试读 iframe DOM。
//
// 缓存键：phymathia_viz_phi_<vizId>（config.js STORAGE_KEY_VIZ_PHI）。vizId 是本次
// 页面渲染期 id，刷新后卡片会重新分配——面板会话按卡片生命周期保存，不跨会话串。

const VIZ_PHI_MSG_TYPE = 'phymathia-viz-phi';
const VIZ_PHI_CMD_TYPE = 'phymathia-viz-phi-cmd';
const VIZ_PHI_MAX_HTML = 20000;     // 送进模型的源码上限（超出截断并明说）
const VIZ_PHI_MAX_CHIPS = 5;        // 一张卡同时挂的元素标签上限
const VIZ_PHI_MAX_MESSAGES = 40;    // 面板消息上限（只留最近）
const VIZ_PHI_MAX_ERRORS = 20;      // 运行错误去重后上限
const VIZ_PHI_STREAM_PAINT_MS = 90; // 流式文字刷新节流

const _vizPhiStates = new Map();    // vizId -> state
let _vizPhiActive = null;           // 当前打开面板的 state
let _vizPhiPanelEl = null;          // 全局单例面板
let _vizPhiPlaceTimer = 0;

function vizPhiStorageKey(vizId) {
  const prefix = (typeof STORAGE_KEY_VIZ_PHI === 'string') ? STORAGE_KEY_VIZ_PHI : 'phymathia_viz_phi_';
  return prefix + String(vizId || '');
}

function vizPhiClamp(s, n) {
  const text = String(s == null ? '' : s);
  return text.length > n ? text.slice(0, n) + '…' : text;
}

// 剥掉四座桥：_vizStore 存的是注入桥之后的成品 iframe 源，送给模型的必须是原文。
// 桥常量是 render.js 顶层 const（同一 bundle 的词法全局），typeof 防御降级环境。
function vizPhiStripBridges(html) {
  let out = String(html || '');
  const strip = (v) => { if (typeof v === 'string' && v) out = out.split(v).join(''); };
  try {
    if (typeof _VIZ_MATH_BRIDGE === 'string') strip(_VIZ_MATH_BRIDGE);
    if (typeof _VIZ_THEME_BRIDGE === 'string') strip(_VIZ_THEME_BRIDGE);
    if (typeof _VIZ_CHECK_BRIDGE === 'string') strip(_VIZ_CHECK_BRIDGE);
    if (typeof _VIZ_PHI_BRIDGE === 'string') strip(_VIZ_PHI_BRIDGE);
  } catch (e) { /* 认不出桥就原样返回 */ }
  return out;
}

// ===== 意图规则层（纯函数，零延迟；冒烟直测） =====
// 先判「改」还是「问」：两边都命中时，以问号/疑问语气优先判答疑，其余判改图。
// 判不出返回 ''，由一次极短的非流式分类调用兜底（用户 2026-12-12 拍板允许）。
function vizPhiIntent(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const FIX_RE = /(改成|换成|换掉|调整|调成|调大|调小|修一下|修下|修复|加个|加上|加一个|删掉|删除|去掉|放大|缩小|挪到|移到|颜色|位置|错位|不对|坏了|不显示|显示不|报错|空白|没反应|点不动|卡住|重叠|挡住|橙色|红色|蓝色|绿色|紫色|粗一点|细一点|大一点|小一点|宽一点|窄一点)/;
  const QA_RE = /(为什么|为何|是什么|什么是|怎么|如何|解释|公式|含义|意思|区别|哪个|哪里|多少|作用|原理|表示|对应|关系|计算|证明|推导|单位|变量|参数|读法|趋势)/;
  const hasFix = FIX_RE.test(t);
  const hasQa = QA_RE.test(t);
  if (hasFix && !hasQa) return 'fix';
  if (hasQa && !hasFix) return 'qa';
  if (!hasFix && !hasQa) return '';
  // 两边都有：明确在提问（问号/吗/呢，且不是「帮我/把…」祈使句）→ 答疑
  const asks = /[？?]|吗[？?]?$|呢[？?]?$/.test(t);
  const imperative = /(帮我|请|麻烦|把|给我)/.test(t);
  return (asks && !imperative) ? 'qa' : 'fix';
}

function vizPhiExtractHtmlBlock(text) {
  const source = String(text || '');
  const re = /```html\s*([\s\S]*?)```/gi;
  let match;
  while ((match = re.exec(source)) !== null) {
    const inner = String(match[1] || '').trim();
    const complete = (typeof _looksLikeCompleteHtml === 'function')
      ? _looksLikeCompleteHtml(inner)
      : (inner.length >= 100 && /<html[\s>]|<!doctype|<body[\s>]/i.test(inner) && /<\/html>|<\/body>/i.test(inner));
    if (complete) return inner;
  }
  // 有的模型把完整页面直接放进 <viz>（不套 ```html 围栏）：从首个 doctype/html
  // 截到最后一个 </html> 兜底。只认完整闭合，截断的半页返回空，避免把残页当源码。
  const start = source.search(/<!doctype\s+html|<html[\s>]/i);
  const end = source.toLowerCase().lastIndexOf('</html>');
  if (start >= 0 && end > start) {
    const bare = source.slice(start, end + 7).trim();
    const complete = (typeof _looksLikeCompleteHtml === 'function')
      ? _looksLikeCompleteHtml(bare)
      : (bare.length >= 100 && /<\/html>/i.test(bare));
    if (complete) return bare;
  }
  return '';
}

// 当前卡片的原文：优先从归属消息的 <viz>/<graph> 里取原始 ```html 块（未经
// _sanitizeVizHtml 改写）；取不到再退回 _vizStore 剥桥（同文但可能已净化）。
function vizPhiHtmlForViz(vizId) {
  let owner = null;
  try { owner = (typeof _vizOwner !== 'undefined' && _vizOwner) ? _vizOwner[vizId] : null; } catch (e) {}
  if (owner && owner.timestamp) {
    let history = null;
    try {
      history = (typeof _getChatHistory === 'function') ? _getChatHistory()
        : ((typeof chatHistory !== 'undefined' && Array.isArray(chatHistory)) ? chatHistory : null);
    } catch (e) { history = null; }
    if (Array.isArray(history)) {
      for (let i = 0; i < history.length; i++) {
        const msg = history[i];
        if (!msg || String(msg.timestamp || '') !== String(owner.timestamp)) continue;
        let area = '';
        try {
          const sections = (typeof parseXmlSections === 'function') ? parseXmlSections(String(msg.content || '')) : {};
          area = String(sections.viz || sections.graph || '');
        } catch (e) { area = ''; }
        const raw = vizPhiExtractHtmlBlock(area) || vizPhiExtractHtmlBlock(String(msg.content || ''));
        if (raw) return raw;
        break;
      }
    }
  }
  let stored = '';
  try { stored = (typeof _vizStore !== 'undefined' && _vizStore) ? String(_vizStore[vizId] || '') : ''; } catch (e) { stored = ''; }
  return vizPhiStripBridges(stored);
}

// 拼给模型的上下文（纯函数，冒烟直测）：源码 + 元素标签（选择器/摘要/文本/位置）+ 问题。
function vizPhiBuildContext(html, chips, question) {
  const parts = [];
  let source = vizPhiStripBridges(html);
  let truncated = false;
  if (source.length > VIZ_PHI_MAX_HTML) {
    source = source.slice(0, VIZ_PHI_MAX_HTML);
    truncated = true;
  }
  parts.push('【当前交互可视化源码】');
  parts.push('```html\n' + source + '\n```');
  if (truncated) parts.push('（源码过长，已截断；请基于可见部分与元素标签作答。）');
  const list = Array.isArray(chips) ? chips : [];
  if (list.length) {
    const lines = ['【用户在图上选中的元素】'];
    list.forEach((c, i) => {
      if (!c) return;
      let line = (i + 1) + '. 选择器: ' + vizPhiClamp(c.selector, 500);
      if (c.htmlSummary) line += '\n   HTML 摘要: ' + vizPhiClamp(c.htmlSummary, 700);
      if (c.text) line += '\n   可见文本: ' + vizPhiClamp(c.text, 200);
      if (c.rect) line += '\n   位置（iframe 视口）: x=' + Math.round(Number(c.rect.x) || 0)
        + ', y=' + Math.round(Number(c.rect.y) || 0)
        + ', w=' + Math.round(Number(c.rect.w) || 0)
        + ', h=' + Math.round(Number(c.rect.h) || 0);
      if (c.alive === false) line += '\n   注意: 该元素已不在当前页面上';
      lines.push(line);
    });
    lines.push('定位以选择器与 HTML 摘要为准；位置只作参考，不要猜位置。');
    parts.push(lines.join('\n'));
  }
  parts.push('【用户问题】\n' + String(question || '').trim());
  return parts.join('\n\n');
}

function _vizPhiChipFromRaw(raw, vizId) {
  if (!raw || !raw.selector) return null;
  const rect = raw.rect || {};
  return {
    id: 'el_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    vizId: String(vizId || ''),
    selector: vizPhiClamp(raw.selector, 1000),
    htmlSummary: vizPhiClamp(raw.htmlSummary, 700),
    text: vizPhiClamp(raw.text, 200),
    tagName: vizPhiClamp(raw.tagName, 40),
    attrs: {
      id: vizPhiClamp((raw.attrs && raw.attrs.id) || '', 200),
      class: vizPhiClamp((raw.attrs && raw.attrs.class) || '', 400),
    },
    rect: {
      x: Math.round(Number(rect.x) || 0),
      y: Math.round(Number(rect.y) || 0),
      w: Math.round(Number(rect.w) || 0),
      h: Math.round(Number(rect.h) || 0),
    },
    path: vizPhiClamp(raw.path, 1000),
    pageTitle: vizPhiClamp(raw.pageTitle, 200),
    pageUrl: (typeof location !== 'undefined' ? String(location.href || '') : ''),
    pickedAt: Number(raw.pickedAt) || Date.now(),
    alive: true,
  };
}

// ===== 状态（按 vizId 的内存态 + localStorage 会话） =====
function _vizPhiState(vizId) {
  const id = String(vizId || '');
  let st = _vizPhiStates.get(id);
  if (st) return st;
  st = {
    vizId: id,
    messages: [],
    chips: [],
    undoStack: [],
    errors: [],
    errorKeys: new Set(),
    ready: false,
    selectOn: false,
    pending: false,
    abort: null,
    scope: 'card',
    card: null,
    iframe: null,
    open: false,
  };
  try {
    const raw = localStorage.getItem(vizPhiStorageKey(id));
    if (raw) {
      const data = JSON.parse(raw);
      if (Array.isArray(data.messages)) st.messages = data.messages.slice(-VIZ_PHI_MAX_MESSAGES);
      if (Array.isArray(data.chips)) st.chips = data.chips.slice(-VIZ_PHI_MAX_CHIPS);
      if (Array.isArray(data.errors)) st.errors = data.errors.slice(-VIZ_PHI_MAX_ERRORS);
      st.errors.forEach((e) => st.errorKeys.add(_vizPhiErrorKey(e)));
    }
  } catch (e) { /* 坏缓存不阻塞面板 */ }
  _vizPhiStates.set(id, st);
  return st;
}

function _vizPhiErrorKey(e) {
  return String((e && e.message) || '') + '|' + String((e && e.stack) || '').slice(0, 200);
}

function _vizPhiSaveState(st) {
  if (!st) return;
  try {
    localStorage.setItem(vizPhiStorageKey(st.vizId), JSON.stringify({
      messages: st.messages.slice(-VIZ_PHI_MAX_MESSAGES),
      chips: st.chips.slice(-VIZ_PHI_MAX_CHIPS),
      errors: st.errors.slice(-VIZ_PHI_MAX_ERRORS),
    }));
  } catch (e) { /* 配额满/只读：面板照常工作，不落盘 */ }
}

function _vizPhiUpdateRefs(st, ctx) {
  if (!st || !ctx) return;
  st.scope = ctx.scope || 'card';
  st.card = ctx.card || null;
  st.iframe = ctx.iframe || null;
}

// ===== 找上下文：卡片 / 节点全屏 / 可视化全屏浮层 =====
function _vizPhiCardById(vizId, scope) {
  const id = String(vizId || '');
  if (!id || typeof document === 'undefined' || !document.querySelectorAll) return null;
  const root = scope === 'nodefs' ? document.querySelector('.graph-node-fs-overlay') : document;
  if (!root) return null;
  const cards = root.querySelectorAll('.viz-card');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.id !== id) continue;
    if (scope !== 'nodefs' && card.closest && card.closest('.graph-node-fs-overlay')) continue;
    if (scope !== 'nodefs' && card.closest && card.closest('#vizFullscreenOverlay')) continue;
    return card;
  }
  return null;
}

function _vizPhiResolve(st) {
  if (!st) return null;
  if (st.scope === 'fullscreen') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    if (overlay && overlay.classList.contains('active')) {
      return { vizId: st.vizId, scope: 'fullscreen', card: null, iframe: document.getElementById('vizFullscreenIframe') };
    }
    return null;
  }
  let card = (st.card && st.card.isConnected) ? st.card : null;
  if (!card || card.id !== st.vizId) card = _vizPhiCardById(st.vizId, st.scope);
  if (!card) return null;
  const iframe = card.querySelector('.viz-iframe');
  if (!iframe) return null;
  return { vizId: st.vizId, scope: st.scope, card, iframe };
}

function _vizPhiContextFromButton(btn) {
  if (!btn || !btn.closest) return null;
  const card = btn.closest('.viz-card');
  if (!card) return null;
  const scope = (card.closest && card.closest('.graph-node-fs-overlay')) ? 'nodefs' : 'card';
  const iframe = card.querySelector('.viz-iframe');
  if (!iframe) return null;
  return { vizId: card.id, scope, card, iframe };
}

function _vizPhiIframeForSource(source) {
  if (!source || typeof document === 'undefined') return null;
  const frames = document.querySelectorAll('.viz-iframe, #vizFullscreenIframe');
  for (let i = 0; i < frames.length; i++) {
    const iframe = frames[i];
    try { if (iframe.contentWindow === source) return iframe; } catch (e) { /* 跨源比较恒假，忽略 */ }
  }
  return null;
}

function _vizPhiContextForIframe(iframe) {
  if (!iframe) return null;
  if (iframe.id === 'vizFullscreenIframe') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    const vizId = overlay && overlay.dataset ? String(overlay.dataset.vizId || '') : '';
    if (!vizId) return null;
    return { vizId, scope: 'fullscreen', card: null, iframe };
  }
  const card = iframe.closest ? iframe.closest('.viz-card') : null;
  if (!card) return null;
  const scope = (card.closest && card.closest('.graph-node-fs-overlay')) ? 'nodefs' : 'card';
  return { vizId: card.id, scope, card, iframe };
}

function _vizPhiPost(iframe, cmd) {
  if (!iframe || !cmd) return;
  try {
    iframe.contentWindow.postMessage(Object.assign({ type: VIZ_PHI_CMD_TYPE }, cmd), '*');
  } catch (e) { /* iframe 已销毁：忽略 */ }
}

// ===== 面板 DOM =====
function _vizPhiEnsurePanel() {
  if (_vizPhiPanelEl) return _vizPhiPanelEl;
  const el = document.createElement('div');
  el.id = 'vizPhiPanel';
  el.className = 'viz-phi-panel aurora-glass aurora-glass--panel';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Φ 可视化助手');
  el.innerHTML = ''
    + '<div class="viz-phi-head">'
    + '<div class="viz-phi-head-main"><span class="viz-phi-mark" aria-hidden="true">Φ</span><span class="viz-phi-title">可视化助手</span></div>'
    + '<button type="button" class="viz-phi-close" title="关闭" aria-label="关闭">×</button>'
    + '</div>'
    + '<div class="viz-phi-error" hidden>'
    + '<span class="viz-phi-error-text"></span>'
    + '<button type="button" class="viz-phi-error-toggle">详情</button>'
    + '</div>'
    + '<div class="viz-phi-error-list" hidden></div>'
    + '<div class="viz-phi-msgs" aria-live="polite"></div>'
    + '<div class="viz-phi-chips" hidden></div>'
    + '<div class="viz-phi-compose">'
    + '<textarea class="viz-phi-input" rows="2" placeholder="问这张图，或让它改点什么…"></textarea>'
    + '<div class="viz-phi-actions">'
    + '<button type="button" class="viz-phi-pick" title="选择元素">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.pointer) || '◎') + '<span>选择元素</span></button>'
    + '<button type="button" class="viz-phi-stop" hidden>停止</button>'
    + '<button type="button" class="viz-phi-send">发送</button>'
    + '</div>'
    + '</div>';
  document.body.appendChild(el);
  _vizPhiPanelEl = el;
  _vizPhiBindPanel(el);
  return el;
}

function _vizPhiBindPanel(el) {
  el.addEventListener('click', (ev) => {
    const target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest('.viz-phi-close')) { vizPhiClosePanel(); return; }
    if (target.closest('.viz-phi-send')) { _vizPhiSubmit(); return; }
    if (target.closest('.viz-phi-stop')) { _vizPhiStop(); return; }
    if (target.closest('.viz-phi-pick')) { _vizPhiTogglePick(); return; }
    if (target.closest('.viz-phi-error-toggle')) { _vizPhiToggleErrorList(); return; }
    const chipMain = target.closest('.viz-phi-chip-main');
    if (chipMain) { _vizPhiHighlightChip(Number(chipMain.dataset.idx)); return; }
    const chipX = target.closest('.viz-phi-chip-x');
    if (chipX) { _vizPhiRemoveChip(Number(chipX.dataset.idx)); return; }
  });
  const input = el.querySelector('.viz-phi-input');
  if (input) {
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.shiftKey) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      _vizPhiSubmit();
    });
  }
}

function _vizPhiPlacePanel() {
  if (!_vizPhiActive || !_vizPhiPanelEl || !_vizPhiPanelEl.classList.contains('active')) return;
  const panel = _vizPhiPanelEl;
  if (typeof window === 'undefined' || window.innerWidth <= 720) {
    // 窄屏走 CSS 底部浮层（left/right/bottom），清掉桌面端写下的内联定位。
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
    panel.style.width = '';
    return;
  }
  panel.style.right = '';
  panel.style.bottom = '';
  const w = panel.offsetWidth || 360;
  const h = panel.offsetHeight || 460;
  if (_vizPhiActive.scope === 'fullscreen') {
    panel.style.left = Math.max(12, window.innerWidth - w - 18) + 'px';
    panel.style.top = Math.max(12, Math.min(72, window.innerHeight - h - 12)) + 'px';
    return;
  }
  const ctx = _vizPhiResolve(_vizPhiActive);
  const rect = ctx && ctx.iframe ? ctx.iframe.getBoundingClientRect() : null;
  if (!rect || !rect.width) return;
  let left = rect.right + 14;
  if (left + w > window.innerWidth - 12) left = rect.left - w - 14;
  if (left < 12) left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left + (rect.width - w) / 2));
  let top = Math.max(12, rect.top);
  if (top + h > window.innerHeight - 12) top = Math.max(12, window.innerHeight - h - 12);
  panel.style.left = Math.round(left) + 'px';
  panel.style.top = Math.round(top) + 'px';
}

function _vizPhiSchedulePlace() {
  if (_vizPhiPlaceTimer) return;
  _vizPhiPlaceTimer = setTimeout(() => {
    _vizPhiPlaceTimer = 0;
    _vizPhiPlacePanel();
  }, 80);
}

function _vizPhiOpen(ctx) {
  if (!ctx || !ctx.vizId) return null;
  const st = _vizPhiState(ctx.vizId);
  if (_vizPhiActive && _vizPhiActive !== st) {
    _vizPhiStopPick(_vizPhiActive, false);
    _vizPhiActive.open = false;
    _vizPhiSaveState(_vizPhiActive);
  }
  _vizPhiUpdateRefs(st, ctx);
  st.open = true;
  _vizPhiActive = st;
  const panel = _vizPhiEnsurePanel();
  panel.classList.add('active');
  _vizPhiRender(st);
  _vizPhiPlacePanel();
  if (st.iframe) {
    // 视口懒加载的壳：点开助手即强制挂载，避免面板开着却没法选元素
    try {
      if (st.iframe.hasAttribute('data-viz-id') && typeof _vizMountSrcdoc === 'function') _vizMountSrcdoc(st.iframe);
    } catch (e) { /* 静态兜底 */ }
    _vizPhiPost(st.iframe, { op: 'get-errors' });
    if (st.selectOn) _vizPhiPost(st.iframe, { op: 'select', on: true });
  }
  return st;
}

function vizPhiClosePanel() {
  if (!_vizPhiActive) {
    if (_vizPhiPanelEl) _vizPhiPanelEl.classList.remove('active');
    return;
  }
  _vizPhiStopPick(_vizPhiActive, false);
  _vizPhiActive.open = false;
  _vizPhiSaveState(_vizPhiActive);
  _vizPhiActive = null;
  if (_vizPhiPanelEl) _vizPhiPanelEl.classList.remove('active');
}

function vizPhiPanelFromButton(btn) {
  const ctx = _vizPhiContextFromButton(btn);
  if (!ctx) return;
  const st = _vizPhiState(ctx.vizId);
  if (_vizPhiActive === st && st.open) { vizPhiClosePanel(); return; }
  _vizPhiOpen(ctx);
}

function vizPhiPickFromButton(btn) {
  const ctx = _vizPhiContextFromButton(btn);
  if (!ctx) return;
  const st = _vizPhiState(ctx.vizId);
  if (_vizPhiActive === st && st.selectOn) {
    _vizPhiStopPick(st, true);
    return;
  }
  _vizPhiOpen(ctx);
  _vizPhiStartPick(st);
}

function vizPhiFullscreenAction(kind) {
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (!overlay || !overlay.classList.contains('active')) return;
  const vizId = overlay.dataset ? String(overlay.dataset.vizId || '') : '';
  const iframe = document.getElementById('vizFullscreenIframe');
  if (!vizId || !iframe) return;
  const st = _vizPhiState(vizId);
  if (kind === 'panel' && _vizPhiActive === st && st.open && st.scope === 'fullscreen') {
    vizPhiClosePanel();
    return;
  }
  if (kind === 'pick' && _vizPhiActive === st && st.selectOn) {
    _vizPhiStopPick(st, true);
    return;
  }
  _vizPhiOpen({ vizId, scope: 'fullscreen', card: null, iframe });
  if (kind === 'pick') _vizPhiStartPick(st);
}

// 进入可视化全屏时，若面板正开着同一张卡，改锚到全屏 iframe（否则面板会
// 停在被遮罩盖住的卡片旁）。由 render.js 的 toggleVizFullscreen 调用。
function vizPhiFullscreenOpened() {
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (!overlay || !overlay.classList.contains('active')) return;
  const vizId = overlay.dataset ? String(overlay.dataset.vizId || '') : '';
  if (!vizId || !_vizPhiActive || _vizPhiActive.vizId !== vizId) return;
  const iframe = document.getElementById('vizFullscreenIframe');
  if (!iframe) return;
  _vizPhiActive.scope = 'fullscreen';
  _vizPhiActive.card = null;
  _vizPhiActive.iframe = iframe;
  _vizPhiActive.open = true;
  if (_vizPhiPanelEl && _vizPhiPanelEl.classList.contains('active')) _vizPhiPlacePanel();
  if (_vizPhiActive.selectOn) _vizPhiPost(iframe, { op: 'select', on: true });
}

function vizPhiRefreshFullscreenBar() {
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (!overlay || !overlay.querySelectorAll) return;
  const on = overlay.classList.contains('active');
  const buttons = overlay.querySelectorAll('.viz-phi-fs-btn');
  for (let i = 0; i < buttons.length; i++) buttons[i].hidden = !on;
}

// ===== 面板渲染 =====
function _vizPhiRender(st) {
  if (!st || !_vizPhiPanelEl) return;
  _vizPhiRenderMessages(st);
  _vizPhiRenderChips(st);
  _vizPhiRenderErrors(st);
  _vizPhiRenderComposer(st);
  _vizPhiSyncCardButtons(st);
}

function _vizPhiRenderMessages(st) {
  const list = _vizPhiPanelEl && _vizPhiPanelEl.querySelector('.viz-phi-msgs');
  if (!list) return;
  list.innerHTML = '';
  if (!st.messages.length) {
    const empty = document.createElement('div');
    empty.className = 'viz-phi-empty';
    empty.textContent = '可以问这张图；点「选择元素」把图上元素附给问题。';
    list.appendChild(empty);
    return;
  }
  st.messages.forEach((msg) => {
    const row = document.createElement('div');
    row.className = 'viz-phi-msg ' + (msg.role === 'user' ? 'user' : 'assistant') + (msg.kind === 'error' ? ' error' : '') + (msg.kind === 'notice' ? ' notice' : '');
    const text = document.createElement('div');
    text.className = 'viz-phi-msg-text';
    if (msg.role === 'assistant' && msg.kind !== 'notice' && msg.kind !== 'error' && !msg.streaming) {
      try {
        text.innerHTML = (typeof renderMarkdown === 'function') ? renderMarkdown(String(msg.text || '')) : '';
        if (typeof renderMath === 'function') renderMath(text);
      } catch (e) {
        text.textContent = String(msg.text || '');
      }
    } else {
      text.textContent = String(msg.text || '');
    }
    row.appendChild(text);
    if (msg.role === 'user' && Array.isArray(msg.chips) && msg.chips.length) {
      const tags = document.createElement('div');
      tags.className = 'viz-phi-msg-chips';
      msg.chips.forEach((c) => {
        const tag = document.createElement('span');
        tag.className = 'viz-phi-msg-chip';
        tag.textContent = (c.tagName || 'ELEMENT') + (c.text ? ' · ' + c.text : '');
        tags.appendChild(tag);
      });
      row.appendChild(tags);
    }
    list.appendChild(row);
  });
  list.scrollTop = list.scrollHeight;
}

function _vizPhiUpdateStreaming(st, msg) {
  if (!_vizPhiPanelEl) return;
  const rows = _vizPhiPanelEl.querySelectorAll('.viz-phi-msg.assistant');
  const row = rows.length ? rows[rows.length - 1] : null;
  if (!row) { _vizPhiRenderMessages(st); return; }
  const text = row.querySelector('.viz-phi-msg-text');
  if (text) text.textContent = String(msg.text || '');
  const list = _vizPhiPanelEl.querySelector('.viz-phi-msgs');
  if (list) list.scrollTop = list.scrollHeight;
}

function _vizPhiRenderChips(st) {
  const wrap = _vizPhiPanelEl && _vizPhiPanelEl.querySelector('.viz-phi-chips');
  if (!wrap) return;
  wrap.innerHTML = '';
  wrap.hidden = !st.chips.length;
  st.chips.forEach((chip, idx) => {
    const box = document.createElement('div');
    box.className = 'viz-phi-chip' + (chip.alive === false ? ' dead' : '');
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'viz-phi-chip-main';
    main.dataset.idx = String(idx);
    main.title = chip.selector + (chip.alive === false ? '（元素已不存在）' : '（点击在图上高亮）');
    const tag = document.createElement('span');
    tag.className = 'viz-phi-chip-tag';
    tag.textContent = chip.tagName || 'ELEMENT';
    const label = document.createElement('span');
    label.className = 'viz-phi-chip-text';
    label.textContent = chip.text || chip.selector;
    main.appendChild(tag);
    main.appendChild(label);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'viz-phi-chip-x';
    x.dataset.idx = String(idx);
    x.title = '移除标签';
    x.setAttribute('aria-label', '移除标签');
    x.textContent = '×';
    box.appendChild(main);
    box.appendChild(x);
    wrap.appendChild(box);
  });
}

function _vizPhiRenderErrors(st) {
  if (!_vizPhiPanelEl) return;
  const banner = _vizPhiPanelEl.querySelector('.viz-phi-error');
  const bannerText = _vizPhiPanelEl.querySelector('.viz-phi-error-text');
  const list = _vizPhiPanelEl.querySelector('.viz-phi-error-list');
  const n = st.errors.length;
  if (banner) banner.hidden = !n;
  if (bannerText) bannerText.textContent = n ? ('检测到 ' + n + ' 个运行错误') : '';
  if (!list) return;
  if (!n) {
    list.hidden = true;
    list.innerHTML = '';
    return;
  }
  list.innerHTML = '';
  st.errors.forEach((err) => {
    const item = document.createElement('div');
    item.className = 'viz-phi-error-item';
    const title = document.createElement('div');
    title.className = 'viz-phi-error-msg';
    title.textContent = String(err.message || '未知错误');
    item.appendChild(title);
    if (err.stack) {
      const stack = document.createElement('pre');
      stack.className = 'viz-phi-error-stack';
      stack.textContent = String(err.stack);
      item.appendChild(stack);
    }
    list.appendChild(item);
  });
}

function _vizPhiRenderComposer(st) {
  if (!_vizPhiPanelEl) return;
  const send = _vizPhiPanelEl.querySelector('.viz-phi-send');
  const stop = _vizPhiPanelEl.querySelector('.viz-phi-stop');
  const input = _vizPhiPanelEl.querySelector('.viz-phi-input');
  const pick = _vizPhiPanelEl.querySelector('.viz-phi-pick');
  if (send) send.disabled = st.pending;
  if (stop) stop.hidden = !st.pending;
  if (input) input.disabled = st.pending;
  if (pick) pick.classList.toggle('active', !!st.selectOn);
}

function _vizPhiToggleErrorList() {
  if (!_vizPhiPanelEl) return;
  const list = _vizPhiPanelEl.querySelector('.viz-phi-error-list');
  if (!list) return;
  list.hidden = !list.hidden;
}

function _vizPhiSyncCardButtons(st) {
  if (!st) return;
  const cards = (typeof document !== 'undefined' && document.querySelectorAll)
    ? document.querySelectorAll('.viz-card') : [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.id !== st.vizId) continue;
    const phi = card.querySelector('.viz-phi-btn');
    const pick = card.querySelector('.viz-phi-pick-btn');
    if (phi) phi.classList.toggle('has-errors', st.errors.length > 0);
    if (pick) pick.classList.toggle('active', !!st.selectOn);
  }
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (overlay && overlay.dataset && String(overlay.dataset.vizId || '') === st.vizId) {
    const buttons = overlay.querySelectorAll('.viz-phi-fs-btn');
    for (let i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('onclick') && buttons[i].getAttribute('onclick').indexOf("'pick'") >= 0) {
        buttons[i].classList.toggle('active', !!st.selectOn);
      }
    }
  }
}

// ===== 元素选择 =====
function _vizPhiStartPick(st) {
  if (!st) return;
  const ctx = _vizPhiResolve(st);
  if (!ctx || !ctx.iframe) {
    if (typeof showToast === 'function') showToast('可视化还没加载好，稍后再试');
    return;
  }
  _vizPhiUpdateRefs(st, ctx);
  st.selectOn = true;
  try {
    if (ctx.iframe.hasAttribute('data-viz-id') && typeof _vizMountSrcdoc === 'function') _vizMountSrcdoc(ctx.iframe);
  } catch (e) { /* 静态兜底 */ }
  _vizPhiPost(ctx.iframe, { op: 'select', on: true });
  _vizPhiRenderComposer(st);
  _vizPhiSyncCardButtons(st);
}

function _vizPhiStopPick(st, notifyBridge) {
  if (!st) return;
  const was = st.selectOn;
  st.selectOn = false;
  if (notifyBridge !== false && was) {
    const ctx = _vizPhiResolve(st);
    if (ctx) _vizPhiPost(ctx.iframe, { op: 'select', on: false });
  }
  if (_vizPhiActive === st) _vizPhiRenderComposer(st);
  _vizPhiSyncCardButtons(st);
}

function _vizPhiTogglePick() {
  if (!_vizPhiActive) return;
  if (_vizPhiActive.selectOn) _vizPhiStopPick(_vizPhiActive, true);
  else _vizPhiStartPick(_vizPhiActive);
}

function _vizPhiHighlightChip(idx) {
  if (!_vizPhiActive) return;
  const chip = _vizPhiActive.chips[idx];
  if (!chip) return;
  const ctx = _vizPhiResolve(_vizPhiActive);
  if (!ctx) return;
  _vizPhiPost(ctx.iframe, { op: 'highlight', selector: chip.selector, scroll: true });
}

function _vizPhiRemoveChip(idx) {
  if (!_vizPhiActive) return;
  if (!Number.isFinite(idx)) return;
  _vizPhiActive.chips.splice(idx, 1);
  _vizPhiSaveState(_vizPhiActive);
  _vizPhiRenderChips(_vizPhiActive);
}

function _vizPhiAddChip(st, raw) {
  const chip = _vizPhiChipFromRaw(raw, st.vizId);
  if (!chip) return null;
  const existing = st.chips.findIndex((c) => c.selector === chip.selector);
  if (existing >= 0) st.chips[existing] = chip;
  else st.chips.push(chip);
  while (st.chips.length > VIZ_PHI_MAX_CHIPS) st.chips.shift();
  _vizPhiSaveState(st);
  return chip;
}

// ===== 运行错误 =====
function _vizPhiAddError(st, raw) {
  if (!st || !raw || !raw.message) return;
  const err = {
    message: vizPhiClamp(raw.message, 500),
    stack: vizPhiClamp(raw.stack, 2000),
    source: vizPhiClamp(raw.source, 200),
    at: Number(raw.at) || Date.now(),
  };
  const key = _vizPhiErrorKey(err);
  if (st.errorKeys.has(key)) return;
  st.errorKeys.add(key);
  st.errors.push(err);
  while (st.errors.length > VIZ_PHI_MAX_ERRORS) st.errors.shift();
  _vizPhiSaveState(st);
  if (_vizPhiActive === st) _vizPhiRenderErrors(st);
  _vizPhiSyncCardButtons(st);
}

// ===== 收桥回传 =====
function _vizPhiOnMessage(ev) {
  const d = ev && ev.data;
  if (!d || d.type !== VIZ_PHI_MSG_TYPE) return;
  const iframe = _vizPhiIframeForSource(ev.source);
  if (!iframe) return;
  const ctx = _vizPhiContextForIframe(iframe);
  if (!ctx || !ctx.vizId) return;
  const st = _vizPhiState(ctx.vizId);
  const active = _vizPhiActive === st;
  // 同一张卡可能在画布、节点全屏、可视化全屏各有一份 iframe（共用一个 vizId）。
  // 面板开着时只认当前锚定的那份：别的副本的 ready/highlight 回传不能把锚点挪走，
  // 也不能用旧副本的检测结果把标签判成「已消失」。
  if (!active || !st.iframe || !st.iframe.isConnected) _vizPhiUpdateRefs(st, ctx);
  if (d.op === 'ready') {
    st.ready = true;
    _vizPhiPost(iframe, { op: 'get-errors' });
    if (st.selectOn && st.iframe === iframe) _vizPhiPost(iframe, { op: 'select', on: true });
    if (st.chips.length) {
      _vizPhiPost(iframe, { op: 'restore-highlights', selectors: st.chips.map((c) => c.selector) });
    }
    return;
  }
  if (d.op === 'error') {
    _vizPhiAddError(st, d.error);
    return;
  }
  if (d.op === 'errors') {
    const list = Array.isArray(d.errors) ? d.errors : [];
    list.forEach((err) => _vizPhiAddError(st, err));
    return;
  }
  if (active && st.iframe && st.iframe !== iframe) return;
  if (d.op === 'select-state') {
    st.selectOn = !!d.on;
    if (_vizPhiActive === st) _vizPhiRenderComposer(st);
    _vizPhiSyncCardButtons(st);
    return;
  }
  if (d.op === 'picked') {
    if (!_vizPhiAddChip(st, d.element)) return;
    st.selectOn = false;
    if (_vizPhiActive !== st) _vizPhiOpen(ctx);
    else { _vizPhiRenderChips(st); _vizPhiRenderComposer(st); }
    _vizPhiSyncCardButtons(st);
    const input = _vizPhiPanelEl && _vizPhiPanelEl.querySelector('.viz-phi-input');
    if (input) input.focus();
    return;
  }
  if (d.op === 'highlight-result') {
    const sel = String(d.selector || '');
    const chip = st.chips.find((c) => c.selector === sel);
    if (!chip) return;
    const alive = d.alive !== false;
    if (chip.alive !== alive) {
      chip.alive = alive;
      _vizPhiSaveState(st);
      if (_vizPhiActive === st) _vizPhiRenderChips(st);
    }
  }
}
window.addEventListener('message', _vizPhiOnMessage);

// ===== 答疑 / 意图 =====
function _vizPhiUserMessage(st, text) {
  const chips = st.chips.map((c) => ({ tagName: c.tagName, text: c.text, selector: c.selector, alive: c.alive }));
  return { role: 'user', text: String(text || ''), chips, kind: 'qa', at: Date.now() };
}

function _vizPhiAssistantNotice(st, text, kind) {
  st.messages.push({ role: 'assistant', text: String(text || ''), kind: kind || 'notice', at: Date.now() });
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  if (_vizPhiActive === st) _vizPhiRenderMessages(st);
}

async function _vizPhiClassifyIntent(text) {
  let model = null;
  try { model = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('agent') : null; } catch (e) { model = null; }
  if (!model || typeof proxyChatWithModel !== 'function') return 'qa';
  try {
    const resp = await proxyChatWithModel(model, {
      messages: [
        {
          role: 'system',
          content: '判断用户想对一张交互式可视化页面做什么。只输出 JSON，不要解释：'
            + '{"intent":"qa"} 表示提问/解释/询问图上内容；{"intent":"fix"} 表示要求修改页面的外观或行为。',
        },
        { role: 'user', content: String(text || '').slice(0, 500) },
      ],
      stream: false,
      max_tokens: 24,
      thinking: 'floor',
      session_bucket: 'phymathia-viz-phi',
    });
    let data = null;
    try { data = await resp.json(); } catch (e) { data = null; }
    const content = String(data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content || '');
    const m = content.match(/\b(qa|fix)\b/i);
    return m ? m[1].toLowerCase() : 'qa';
  } catch (e) {
    return 'qa';
  }
}

async function _vizPhiCollectStream(resp, onText, signal) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  while (true) {
    if (signal && signal.aborted) {
      const err = new Error('已停止');
      err.name = 'AbortError';
      throw err;
    }
    const chunk = (typeof _readStreamChunk === 'function')
      ? await _readStreamChunk(reader)
      : await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop();
    for (let i = 0; i < parts.length; i++) {
      const lines = parts[i].split('\n');
      for (let j = 0; j < lines.length; j++) {
        const line = lines[j];
        if (!line.startsWith('data: ')) continue;
        const dataStr = line.slice(6).trim();
        if (dataStr === '[DONE]') continue;
        try {
          const data = JSON.parse(dataStr);
          if (data.error) {
            const errMsg = data.detail || data.error.detail || data.error.message || JSON.stringify(data.error);
            throw new Error('AI 流式返回错误：' + errMsg);
          }
          const delta = data.choices && data.choices[0] && data.choices[0].delta;
          if (delta && delta.content) {
            content += delta.content;
            if (typeof onText === 'function') onText(content);
          }
        } catch (e) {
          if (e && e.message && e.message.indexOf('AI 流式返回错误') === 0) throw e;
        }
      }
    }
  }
  return content;
}

function _vizPhiQaSystem() {
  return '你是 PhyMathia 的交互式可视化答疑助手。用户正看着一张 AI 生成的 HTML 交互页面向你提问。'
    + '你会收到页面源码、用户在图上点选的元素标签（选择器 / HTML 摘要 / 可见文本 / 位置）和问题。'
    + '回答要求：结合这张图与公式解释，简洁准确；数学公式用 $...$ 或 $$...$$；'
    + '不要输出完整 HTML，不要假装修改页面（改图由另一个链路负责）；'
    + '如果源码被截断，明确说明你只看到了可见部分。';
}

async function _vizPhiSubmit() {
  if (!_vizPhiActive || !_vizPhiPanelEl) return;
  const st = _vizPhiActive;
  if (st.pending) return;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('在可视化助手里提问');
    return;
  }
  const input = _vizPhiPanelEl.querySelector('.viz-phi-input');
  const text = input ? String(input.value || '').trim() : '';
  if (!text) return;
  let model = null;
  try { model = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('agent') : null; } catch (e) { model = null; }
  if (!model) {
    if (typeof showToast === 'function') showToast('未配置主模型，请先在模型设置中配置');
    return;
  }
  if (input) input.value = '';
  st.messages.push(_vizPhiUserMessage(st, text));
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  _vizPhiRender(st);

  st.pending = true;
  _vizPhiRenderComposer(st);
  try {
    let intent = vizPhiIntent(text);
    if (!intent) intent = await _vizPhiClassifyIntent(text);
    if (intent === 'fix') {
      _vizPhiAssistantNotice(st,
        '改图链路按计划在下一步（第 3 期）接入。现在可以先用「选择元素」把目标元素附上，再问我它对应公式里的哪个量、为什么不动。',
        'notice');
      return;
    }
    await _vizPhiAnswer(st, model, text);
  } finally {
    st.pending = false;
    st.abort = null;
    _vizPhiRenderComposer(st);
  }
}

async function _vizPhiAnswer(st, model, question) {
  const html = vizPhiHtmlForViz(st.vizId);
  const context = vizPhiBuildContext(html, st.chips, question);
  st.abort = (typeof AbortController === 'function') ? new AbortController() : null;
  const signal = st.abort ? st.abort.signal : undefined;
  const msg = { role: 'assistant', text: '', kind: 'qa', at: Date.now(), streaming: true };
  st.messages.push(msg);
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiRenderMessages(st);
  let lastPaint = 0;
  try {
    const resp = await proxyChatWithModel(model, {
      messages: [
        { role: 'system', content: _vizPhiQaSystem() },
        { role: 'user', content: context },
      ],
      stream: true,
      session_bucket: 'phymathia-viz-phi',
      thinking: (typeof getSlotThinkingForRole === 'function') ? getSlotThinkingForRole('agent') : undefined,
    }, signal);
    const reply = await _vizPhiCollectStream(resp, (partial) => {
      msg.text = partial;
      const now = Date.now();
      if (now - lastPaint >= VIZ_PHI_STREAM_PAINT_MS) {
        lastPaint = now;
        if (_vizPhiActive === st) _vizPhiUpdateStreaming(st, msg);
      }
    }, signal);
    msg.text = String(reply || '').trim() || '（模型没有返回内容）';
    msg.streaming = false;
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.text = (msg.text || '') + '\n\n（已停止）';
    } else {
      msg.kind = 'error';
      msg.text = '回答失败：' + vizPhiClamp((err && (err.message || err)) || '未知错误', 300);
    }
  }
  _vizPhiSaveState(st);
  if (_vizPhiActive === st) _vizPhiRenderMessages(st);
}

function _vizPhiStop() {
  if (!_vizPhiActive) return;
  const st = _vizPhiActive;
  if (st.abort) {
    try { st.abort.abort(); } catch (e) { /* 已结束 */ }
  }
}

// ===== 初始化 =====
function _vizPhiInit() {
  vizPhiRefreshFullscreenBar();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', _vizPhiSchedulePlace);
    window.addEventListener('scroll', _vizPhiSchedulePlace, true);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !_vizPhiActive || !_vizPhiActive.selectOn) return;
      ev.preventDefault();
      _vizPhiStopPick(_vizPhiActive, true);
    }, true);
  }
}

if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _vizPhiInit);
  else setTimeout(_vizPhiInit, 0);
}

// 显式挂 window：卡片内联 onclick 与 render.js 的能力探测都按 window.* 取。
window.vizPhiPanelFromButton = vizPhiPanelFromButton;
window.vizPhiPickFromButton = vizPhiPickFromButton;
window.vizPhiFullscreenAction = vizPhiFullscreenAction;
window.vizPhiFullscreenOpened = vizPhiFullscreenOpened;
window.vizPhiRefreshFullscreenBar = vizPhiRefreshFullscreenBar;
window.vizPhiClosePanel = vizPhiClosePanel;
