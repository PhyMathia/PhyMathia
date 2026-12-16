// ===== Φ 可视化助手（2026-12-13，第 2.5 期：常驻形态） =====
// 交互式可视化旁边常驻一只 Φ：形象/动画复用 phi-pet.js（与主页面桌宠同一份），
// 默认折叠成只剩形象（2026-12-13 用户拍板：不再默认展开挡住可视化），点 Φ
// 展开/收起对话窗，拖 Φ 移动整个助手，位置按「vizId + 场景」记住。
// 2026-12-14 用户拍板：主页（画布/消息里的卡片）不显示可视化 Φ，主页只留主页面
// 自己的桌宠；这只 Φ 只在「节点全屏 / 可视化全屏 / 新窗口」出现——卡片那一份由
// _vizPhiCardScopeAllowed() 统一挡住，预览页（viz-preview.html）显式放行。
// 采集仍全部在 iframe 内的 _VIZ_PHI_BRIDGE（render.js）完成——iframe 是
// sandbox="allow-scripts" 无 allow-same-origin，父页面读不到里面；本文件只发指令、
// 收 postMessage、把结果变成标签/上下文。
//
// 场景（scope）：card＝画布/消息里的卡片；nodefs＝节点全屏；fullscreen＝可视化全屏。
// 同一 vizId 在多个场景出现时消息/标签/错误共用（state 按 vizId），位置各记各的。
//
// 缓存键：phymathia_viz_phi_<vizId>（config.js STORAGE_KEY_VIZ_PHI）。vizId 是本次
// 页面渲染期 id，刷新后卡片会重新分配——会话按卡片生命周期保存，不跨会话串。
//
// 第 3 期（2026-12-13）：改图写回已接——严格只走 html 槽（未配置直接提示、不回落），
// 改完写回归属消息的 ```html 块 + saveCurrentSession + 重渲染；撤销栈只存在内存
// （整页 HTML 太大，不落 localStorage）。
// 第 4 期（2026-12-13）：截图标注已接——桥内按需加载 SnapDOM 栅格化（沙箱内完成，
// 密码框/高亮框排除），父页面按需加载 Painterro 画框/箭头/文字，保存后变成附图
// 缩略图随消息走现有 images 通道。截图数据只存内存，不落 localStorage。
// 新标签页：写回经 window.vizPhiWriteBack（预览入口实现）→ postMessage 交回主页面。

const VIZ_PHI_MSG_TYPE = 'phymathia-viz-phi';
const VIZ_PHI_CMD_TYPE = 'phymathia-viz-phi-cmd';
const VIZ_PHI_MAX_HTML = 20000;     // 送进模型的源码上限（超出截断并明说）
const VIZ_PHI_MAX_CHIPS = 5;        // 一张卡同时挂的元素标签上限
const VIZ_PHI_MAX_MESSAGES = 40;    // 面板消息上限（只留最近）
const VIZ_PHI_MAX_ERRORS = 20;      // 运行错误去重后上限
const VIZ_PHI_STREAM_PAINT_MS = 90; // 流式文字刷新节流
const VIZ_PHI_PET_SIZE = 86;        // 常驻 Φ 形象边长（px）＝主页面桌宠 108 的 80%，折叠/展开共用
const VIZ_PHI_WIN_W = 340;          // 对话窗默认宽（未测量时的兜底）
const VIZ_PHI_WIN_H = 420;          // 对话窗默认高（未测量时的兜底）
const VIZ_PHI_EDGE_MARGIN = 8;      // Φ 贴边/吸附后与锚点（卡片或视口）的边距
const VIZ_PHI_PANEL_GAP = 8;        // 对话窗与 Φ 之间的间隙
const VIZ_PHI_SNAP_PX = 28;         // 松手吸附阈值：边/角都在这个范围内吸齐
const VIZ_PHI_SCOPES = ['card', 'nodefs', 'fullscreen'];
const VIZ_PHI_MAX_SPEC = 30000;      // 内容单字符上限（与 viz-spec.js 的 VIZ_SPEC_MAX_JSON 对齐）
const VIZ_PHI_MAX_FIX_HTML = 120000; // 改图必须拿完整源码（截断就没法整体返回），超了明说
const VIZ_PHI_MAX_UNDO = 8;         // 撤销栈上限（内存态；每项是一整页 HTML）
const VIZ_PHI_MAX_SHOTS = 3;        // 一张卡同时挂的截图附件上限（缩略图条）
const VIZ_PHI_SHOT_MAX_EDGE = 1600; // 截图长边上限（与服务端附图口径一致）
const VIZ_PHI_SHOT_QUALITY = 0.82;  // JPEG 质量（同 _sourceBlobDataUrl）
const VIZ_PHI_SHOT_DATAURL_MAX = 8000000; // 服务端单图 b64 上限 8M，超了不塞进请求
// Painterro 只留框/箭头/文字/画笔/撤销/保存；默认工具不参与 hiddenTools，显式给 rect。
const VIZ_PHI_PAINTERRO_HIDDEN = ['select', 'crop', 'line', 'ellipse', 'rotate', 'resize',
  'open', 'close', 'zoomin', 'zoomout', 'bucket', 'pixelize', 'eraser', 'clear', 'settings', 'redo'];

const _vizPhiStates = new Map();    // vizId -> state
const _vizPhiMounts = new Map();    // `${scope}:${vizId}` -> mount
let _vizPhiActiveMount = null;      // 最近被点过/聚焦的常驻助手
let _vizPhiSyncTimer = 0;
let _vizPhiPlaceTimer = 0;
let _vizPhiObserver = null;
let _vizPhiInitDone = false;

function vizPhiStorageKey(vizId) {
  const prefix = (typeof STORAGE_KEY_VIZ_PHI === 'string') ? STORAGE_KEY_VIZ_PHI : 'phymathia_viz_phi_';
  return prefix + String(vizId || '');
}

function vizPhiClamp(s, n) {
  const text = String(s == null ? '' : s);
  return text.length > n ? text.slice(0, n) + '…' : text;
}

function _vizPhiScopeKey(vizId, scope) {
  return String(scope || 'card') + ':' + String(vizId || '');
}

// 主页卡片上不挂常驻 Φ（2026-12-14 用户拍板）：主页只留主页面自己的桌宠，
// 可视化 Φ 只在节点全屏 / 可视化全屏 / 新窗口三个场景出现。新窗口
// （viz-preview.html）在 head 里显式置 __PHYMATHIA_VIZ_PREVIEW=true 放行——
// 那里的 .viz-card 就是整个窗口，与主页卡片不是一回事。
function _vizPhiCardScopeAllowed() {
  return typeof window !== 'undefined' && window.__PHYMATHIA_VIZ_PREVIEW === true;
}

// ===== 截图（纯函数，冒烟直测） =====
// 长边压到上限内（只缩不放）；父侧粘贴图与桥内自动截图用同一口径。
function vizPhiFitShot(w, h, maxEdge) {
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const cap = Number(maxEdge) || VIZ_PHI_SHOT_MAX_EDGE;
  const scale = Math.min(1, cap / Math.max(width, height));
  return {
    w: Math.max(1, Math.round(width * scale)),
    h: Math.max(1, Math.round(height * scale)),
  };
}

// 附图只挑合法 data URL（服务端 whitelist 同款正则），最多 6 张（服务端上限）。
function vizPhiShotDataUrls(shots) {
  const out = [];
  (Array.isArray(shots) ? shots : []).forEach((shot) => {
    const url = String((shot && shot.dataUrl) || '');
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(url)) return;
    if (url.length > VIZ_PHI_SHOT_DATAURL_MAX) return;
    if (out.length >= 6) return;
    out.push(url);
  });
  return out;
}

// 送进对话的截图节（图片本身走 images 通道，文字只描述来源与“看标注”）。
function vizPhiShotsSection(shots) {
  const list = (Array.isArray(shots) ? shots : []).filter(Boolean);
  if (!list.length) return '';
  const lines = ['【用户附上的截图】'];
  list.forEach((shot, i) => {
    const w = Math.max(0, Math.round(Number(shot.width) || 0));
    const h = Math.max(0, Math.round(Number(shot.height) || 0));
    const src = shot.source === 'paste' ? '粘贴的截图' : '自动截图';
    lines.push((i + 1) + '. ' + src + (w && h ? (' ' + w + '×' + h) : '') + '（图片已随本条消息发送）');
  });
  lines.push('截图上可能画了框/箭头/文字标注，用来指出问题位置；请结合图片判断，不要只凭文字猜。');
  return lines.join('\n');
}

// 消息里只留截图元信息（dataURL 太大，不落 localStorage）。
function vizPhiShotMeta(shots) {
  return (Array.isArray(shots) ? shots : []).slice(0, VIZ_PHI_MAX_SHOTS).map((shot) => ({
    width: Math.max(0, Math.round(Number(shot && shot.width) || 0)),
    height: Math.max(0, Math.round(Number(shot && shot.height) || 0)),
    source: (shot && shot.source === 'paste') ? 'paste' : 'auto',
  }));
}

// 剥掉四座桥：_vizStore 存的是注入桥之后的成品 iframe 源，送给模型的必须是原文。
// 主应用用 render.js 的 _VIZ_*_BRIDGE 常量精确匹配（顶层 const 同 bundle 词法可见）；
// 轻量预览页没有 render.js，按桥脚本里的启动标记整段剥掉——兜底只在常量缺席时使用。
function vizPhiStripBridgeScripts(html) {
  return String(html || '').replace(
    /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?(?:__pmViz(?:Math|Check|Phi)Booted|__pmVizSelectionBooted|phymathia-theme-native)(?:(?!<\/script>)[\s\S])*?<\/script>/gi,
    ''
  );
}

function vizPhiStripBridges(html) {
  let out = String(html || '');
  let hasConstants = false;
  const strip = (v) => {
    if (typeof v === 'string' && v) {
      hasConstants = true;
      if (out.indexOf(v) >= 0) out = out.split(v).join('');
    }
  };
  try {
    if (typeof _VIZ_MATH_BRIDGE === 'string') strip(_VIZ_MATH_BRIDGE);
    if (typeof _VIZ_THEME_BRIDGE === 'string') strip(_VIZ_THEME_BRIDGE);
    if (typeof _VIZ_CHECK_BRIDGE === 'string') strip(_VIZ_CHECK_BRIDGE);
    if (typeof _VIZ_PHI_BRIDGE === 'string') strip(_VIZ_PHI_BRIDGE);
    if (typeof _VIZ_SELECTION_BRIDGE === 'string') strip(_VIZ_SELECTION_BRIDGE);
  } catch (e) { /* 认不出桥就原样返回 */ }
  // 有常量就只认常量（内容里恰好出现同名字符串的普通脚本不该被误删）；
  // 轻量预览页没有常量，才按启动标记兜底。
  if (!hasConstants) out = vizPhiStripBridgeScripts(out);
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
// viz-preview.html 没有消息/商店，入口通过 window.vizPhiHtmlProvider 提供当前页源码。
function vizPhiHtmlForViz(vizId) {
  if (typeof window !== 'undefined' && typeof window.vizPhiHtmlProvider === 'function') {
    try {
      const provided = window.vizPhiHtmlProvider(vizId);
      if (typeof provided === 'string' && provided) return provided;
    } catch (e) { /* 预览入口取不到就继续走主应用链路 */ }
  }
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

// ====== 第 3 步：内容单级改图（模板卡） ======
// 模板卡的回答里没有 ```html 围栏，只有 <viz-spec>；改参数/标注/文案时不应重写整页。
// 生成后的卡片 HTML 里埋了 vzSpecSource / vzFieldMap 两份 JSON（见 viz-spec.js），
// 这里优先从 render.js 登记的 meta 取，刷新后也能从 HTML 恢复。
function vizPhiSpecFromHtml(html) {
  const source = String(html || '');
  const m = source.match(/<script[^>]*\bid=["']vzSpecSource["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    const spec = JSON.parse(m[1]);
    if (typeof vizSpecCheck === 'function') {
      const check = vizSpecCheck(spec);
      return check.ok ? check.spec : null;
    }
    return (typeof vizSpecValidate === 'function' && vizSpecValidate(spec).ok) ? spec : null;
  } catch (e) { return null; }
}

function vizPhiFieldMapFromHtml(html) {
  const source = String(html || '');
  const m = source.match(/<script[^>]*\bid=["']vzFieldMap["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return [];
  try {
    const list = JSON.parse(m[1]);
    return Array.isArray(list) ? list : [];
  } catch (e) { return []; }
}

// 返回 { spec, raw, fieldMap } 或 null。raw 是回答里的原 <viz-spec> 块，
// 写回时可精确替换；没有 meta 时（刷新/查看器）raw 为空，按 spec 深比较找块。
function vizPhiSpecForViz(vizId) {
  let meta = null;
  try { meta = (typeof vizSpecCardMetaFor === 'function') ? vizSpecCardMetaFor(vizId) : null; } catch (e) { meta = null; }
  if (meta && meta.spec) {
    let fieldMap = [];
    try { fieldMap = (typeof vizSpecFieldMap === 'function') ? vizSpecFieldMap(meta.spec) : []; } catch (e) { fieldMap = []; }
    return { spec: meta.spec, raw: String(meta.raw || ''), fieldMap: fieldMap };
  }
  const html = vizPhiHtmlForViz(vizId);
  const spec = vizPhiSpecFromHtml(html);
  if (!spec) return null;
  return { spec: spec, raw: '', fieldMap: vizPhiFieldMapFromHtml(html) };
}

function _vizPhiStable(v) {
  if (Array.isArray(v)) return v.map(_vizPhiStable);
  if (v && typeof v === 'object') {
    const out = {};
    Object.keys(v).sort().forEach(function (k) { out[k] = _vizPhiStable(v[k]); });
    return out;
  }
  return v;
}

function _vizPhiSpecsEqual(a, b) {
  if (!a || !b) return false;
  try { return JSON.stringify(_vizPhiStable(a)) === JSON.stringify(_vizPhiStable(b)); } catch (e) { return false; }
}

// 把回答 content 里与 fromSpec 对应的 <viz-spec> 块换成 toSpec；返回新 content 或 ''。
// 优先按登记的原块精确替换；没登记（刷新/跨窗口）时按内容单深比较；
// 回答里只有一张内容单时允许直接替换，多张且都对不上则拒绝——不猜。
function vizPhiReplaceSpecBlock(content, fromSpec, toSpec, rawBlock) {
  const source = String(content || '');
  // toSpec 既可能是 JSON 字符串（纯函数测试/旧调用），也可能是对象（Φ 链路）。
  const next = (typeof toSpec === 'string') ? toSpec.trim() : JSON.stringify(toSpec || {});
  if (!source || !next) return '';
  if (rawBlock) {
    const at = source.indexOf(rawBlock);
    if (at >= 0) return source.slice(0, at) + '<viz-spec>\n' + next + '\n</viz-spec>' + source.slice(at + rawBlock.length);
  }
  const re = /<viz-spec(?:\s[^>]*)?>([\s\S]*?)<\/viz-spec>/gi;
  const blocks = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    const whole = match[0];
    const inner = String(match[1] || '').trim();
    let parsed = null;
    try { parsed = JSON.parse(inner.replace(/^```(?:json|viz-spec)?\s*/i, '').replace(/\s*```$/i, '').trim()); } catch (e) { parsed = null; }
    blocks.push({ whole: whole, parsed: parsed, start: match.index });
  }
  if (!blocks.length) return '';
  let target = null;
  if (fromSpec) target = blocks.find(function (b) { return b.parsed && _vizPhiSpecsEqual(b.parsed, fromSpec); }) || null;
  if (!target && blocks.length === 1) target = blocks[0];
  if (!target) return '';
  return source.slice(0, target.start) + '<viz-spec>\n' + next + '\n</viz-spec>' +
    source.slice(target.start + target.whole.length);
}

// 写回主页面：按归属消息时间戳找到原文 → 换掉对应的 <viz-spec> 块 → 保存 → 重渲染。
async function vizPhiWriteBackSpecToMessage(timestamp, fromSpec, toSpec, rawBlock) {
  const ts = String(timestamp || '');
  if (!ts) return { ok: false, reason: 'no-owner' };
  let history = null;
  try {
    history = (typeof _getChatHistory === 'function') ? _getChatHistory()
      : ((typeof chatHistory !== 'undefined' && Array.isArray(chatHistory)) ? chatHistory : null);
  } catch (e) { history = null; }
  if (!Array.isArray(history)) return { ok: false, reason: 'no-message' };
  const message = history.find((item) => item && String(item.timestamp || '') === ts);
  if (!message) return { ok: false, reason: 'no-message' };
  const nextContent = vizPhiReplaceSpecBlock(message.content || '', fromSpec, toSpec, rawBlock);
  if (!nextContent) return { ok: false, reason: 'no-spec-block' };
  if (typeof window === 'undefined' || typeof window.updateChatHistoryMessage !== 'function') {
    return { ok: false, reason: 'no-message' };
  }
  const updated = window.updateChatHistoryMessage(ts, (item) => Object.assign({}, item, { content: nextContent }));
  if (!updated) return { ok: false, reason: 'no-message' };
  try { if (typeof saveCurrentSession === 'function') await saveCurrentSession(); } catch (e) { /* 内容已在内存 */ }
  try {
    if (typeof renderCurrentChat === 'function') await renderCurrentChat();
    else if (typeof window.renderGraphCanvas === 'function') window.renderGraphCanvas();
  } catch (e) { /* 下次刷新也能看到 */ }
  return { ok: true, target: 'session' };
}

// 统一内容单写回入口：预览页有自己的宿主（window.vizPhiWriteBackSpec），主应用写归属消息。
async function vizPhiApplySpec(st, fromMeta, toSpec) {
  if (!st || !toSpec) return { ok: false, reason: 'writeback-failed' };
  if (typeof window !== 'undefined' && typeof window.vizPhiWriteBackSpec === 'function') {
    try {
      const res = await window.vizPhiWriteBackSpec(st.vizId, fromMeta && fromMeta.spec, toSpec);
      if (res && typeof res === 'object') return res;
      return res === false ? { ok: false, reason: 'writeback-failed' } : { ok: true, target: 'preview' };
    } catch (e) {
      return { ok: false, reason: 'writeback-failed' };
    }
  }
  let owner = null;
  try { owner = (typeof _vizOwner !== 'undefined' && _vizOwner) ? _vizOwner[st.vizId] : null; } catch (e) { owner = null; }
  if (!owner || !owner.timestamp) return { ok: false, reason: 'no-owner' };
  return vizPhiWriteBackSpecToMessage(owner.timestamp, fromMeta && fromMeta.spec, toSpec, fromMeta && fromMeta.raw);
}

// 外观级请求（颜色/字体/布局/主题）不归内容单管：模板明确不支持逐图改。
// 带“参数/读数/标注/文案/公式/数据”等词时仍按内容级走，避免把“把曲线颜色改成红”误判。
function vizPhiLooksAppearanceOnly(text) {
  const t = String(text || '');
  if (!t) return false;
  const appearance = /(颜色|配色|字体|字号|字体大小|布局|排版|主题|背景色|边框|圆角|阴影|动画速度|粗细)/;
  const content = /(参数|滑块|读数|标注|标题|文案|公式|符号|术语|数据|曲线|说明|数值|范围|标签|趋势|单位)/;
  return appearance.test(t) && !content.test(t);
}

function vizPhiExtractSpecReply(reply) {
  const text = String(reply || '');
  let spec = null;
  if (typeof vizSpecExtract === 'function') {
    const ex = vizSpecExtract(text);
    if (ex.ok) spec = ex.spec;
  }
  if (!spec) {
    const fence = text.match(/```(?:json|viz-spec)\s*\n([\s\S]*?)```/i);
    if (fence) {
      try { spec = JSON.parse(String(fence[1] || '').trim()); } catch (e) { spec = null; }
    }
  }
  if (!spec) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { spec = JSON.parse(text.slice(start, end + 1)); } catch (e) { spec = null; }
    }
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, spec: null, errors: ['模型没有返回合法的 JSON 内容单'] };
  }
  if (typeof vizSpecCheck === 'function') {
    const check = vizSpecCheck(spec);
    return { ok: check.ok, spec: check.spec, errors: check.errors, changes: check.changes, warnings: check.warnings };
  }
  return { ok: true, spec: spec, errors: [] };
}

function _vizPhiSpecChipsSection(chips) {
  const list = Array.isArray(chips) ? chips : [];
  if (!list.length) return '';
  const lines = ['【用户在图上选中的元素】'];
  list.forEach((c, i) => {
    if (!c) return;
    let line = (i + 1) + '. 选择器: ' + vizPhiClamp(c.selector, 500);
    if (c.htmlSummary) line += '\n   HTML 摘要: ' + vizPhiClamp(c.htmlSummary, 500);
    if (c.text) line += '\n   可见文本: ' + vizPhiClamp(c.text, 200);
    lines.push(line);
  });
  lines.push('字段定位以选择器、可见文本与下面的字段映射为准，不要猜。');
  return lines.join('\n');
}

function _vizPhiFieldMapSection(fieldMap, chips) {
  const list = Array.isArray(fieldMap) ? fieldMap : [];
  if (!list.length) return '';
  const chipsArr = Array.isArray(chips) ? chips : [];
  const picked = [];
  list.forEach((e) => {
    if (!e) return;
    const hit = chipsArr.some((c) => {
      const sel = String(c && c.selector || '');
      if (e.selector && sel && (sel.indexOf(e.selector) >= 0 || e.selector.indexOf(sel) >= 0)) return true;
      const summary = String(c && (c.htmlSummary || '') || '');
      if (e.selector && summary && summary.indexOf(e.selector) >= 0) return true;
      if (e.field && summary && summary.indexOf('data-vz-field="' + e.field + '"') >= 0) return true;
      const blob = String(c && (c.text || '') || '') + ' ' + summary;
      return !!(e.label && blob.indexOf(e.label) >= 0);
    });
    if (hit) picked.push(e);
  });
  const use = picked.length ? picked : list.slice(0, 16);
  return '【内容单字段映射（点选元素 → 字段）】\n' + use.map(function (e) {
    return '- ' + e.selector + ' → ' + e.field + (e.label ? '（' + e.label + '）' : '');
  }).join('\n');
}

// 内容单改图上下文：当前 JSON＋字段映射＋点选元素＋要求。不送整页 HTML。
function vizPhiBuildSpecFixContext(spec, chips, instruction, fieldMap, errors) {
  const parts = [];
  const json = JSON.stringify(spec, null, 2);
  parts.push('【当前可视化内容单（只改这张单，不写页面代码）】');
  parts.push('```json\n' + (json.length > VIZ_PHI_MAX_SPEC ? json.slice(0, VIZ_PHI_MAX_SPEC) : json) + '\n```');
  if (json.length > VIZ_PHI_MAX_SPEC) parts.push('（内容单过长，已截断；请只改用户要求涉及的字段。）');
  parts.push('可改字段：title、figure、formula、symbols、terms、parameters、derived、readouts、data、layout。' +
    'schema_version 与 template 必须原样保留。');
  const mapSection = _vizPhiFieldMapSection(fieldMap, chips);
  if (mapSection) parts.push(mapSection);
  const chipsSection = _vizPhiSpecChipsSection(chips);
  if (chipsSection) parts.push(chipsSection);
  const errList = Array.isArray(errors) ? errors.slice(-8) : [];
  if (errList.length) {
    const lines = ['【页面运行错误（先检查内容单里的表达式/参数是否导致 NaN 或无定义）】'];
    errList.forEach((err, i) => { if (err) lines.push((i + 1) + '. ' + vizPhiClamp(err.message, 500)); });
    parts.push(lines.join('\n'));
  }
  parts.push('【修改要求】\n' + String(instruction || '').trim());
  parts.push('返回要求：只输出一个 ```json 代码块，内含从 schema_version 开始的完整内容单；' +
    '不要输出 HTML、CSS、脚本、解释、diff 或省略号。颜色/字体/布局/主题由主题控制，不要改；' +
    '参数单位必须与物理量一致，数值要落在 min/max 内。');
  return parts.join('\n\n');
}

function _vizPhiSpecSystem() {
  return '你是 PhyMathia 的交互可视化内容单编辑助手。用户看着一张由本地模板渲染的图，要求你修改内容。'
    + '你会收到当前内容单 JSON、用户在图上点选的元素标签与「元素 → 字段」映射。'
    + '硬性规则：① 只输出一个 ```json 代码块，内容是完整的 JSON 对象；'
    + '② schema_version 与 template 原样保留，只改与要求相关的字段；'
    + '③ 不写 HTML/CSS/JS，不引入新模板；④ 参数单位与物理量一致，value 必须在 min/max 内；'
    + '⑤ 颜色、字体、布局、主题由应用主题控制，用户要求这些时保持内容单原样；'
    + '⑥ 不要输出解释、diff、省略号或占位符。';
}

// 拼给模型的上下文（纯函数，冒烟直测）：源码 + 元素标签（选择器/摘要/文本/位置）+ 截图 + 问题。
function vizPhiBuildContext(html, chips, question, shots) {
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
  const shotsSection = vizPhiShotsSection(shots);
  if (shotsSection) parts.push(shotsSection);
  parts.push('【用户问题】\n' + String(question || '').trim());
  return parts.join('\n\n');
}

// 改图上下文（纯函数，冒烟直测）：完整源码 + 元素标签 + 运行错误 + 截图 + 修改要求。
// 与答疑上下文分开：改图要求模型整体返回页面，所以源码不截断（超限在调用前就拒）。
function vizPhiBuildFixContext(html, chips, instruction, errors, shots) {
  const parts = [];
  let source = vizPhiStripBridges(html);
  let truncated = false;
  if (source.length > VIZ_PHI_MAX_FIX_HTML) {
    source = source.slice(0, VIZ_PHI_MAX_FIX_HTML);
    truncated = true;
  }
  parts.push('【当前交互可视化源码（必须整体返回修改后的完整页面）】');
  parts.push('```html\n' + source + '\n```');
  if (truncated) parts.push('（源码过长，已截断到 ' + VIZ_PHI_MAX_FIX_HTML + ' 字符；请在返回时保留未展示部分，不要删改看不到的代码。）');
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
  const errList = Array.isArray(errors) ? errors.slice(-8) : [];
  if (errList.length) {
    const lines = ['【页面运行错误】'];
    errList.forEach((err, i) => {
      if (!err) return;
      let line = (i + 1) + '. ' + vizPhiClamp(err.message, 500);
      if (err.stack) line += '\n   堆栈: ' + vizPhiClamp(err.stack, 800);
      lines.push(line);
    });
    lines.push('先修掉这些错误，再落实下面的修改要求；不要只把报错吞掉。');
    parts.push(lines.join('\n'));
  }
  const shotsSection = vizPhiShotsSection(shots);
  if (shotsSection) parts.push(shotsSection);
  parts.push('【修改要求】\n' + String(instruction || '').trim());
  parts.push('返回要求：只输出一个 ```html 代码块，内含从 <!DOCTYPE html> 到 </html> 的完整页面；'
    + '只改与要求相关的部分，其余结构与脚本原样保留；不要输出解释、diff 或省略号。');
  return parts.join('\n\n');
}

// 把模型回复变成一份完整页面（先走项目已有的完整 HTML 抽取器，再退回本文件兜底）。
function vizPhiExtractFixedHtml(reply) {
  const text = String(reply || '');
  let html = '';
  try {
    if (typeof extractHtmlFromModelReply === 'function') html = extractHtmlFromModelReply(text);
  } catch (e) { html = ''; }
  if (!html) html = vizPhiExtractHtmlBlock(text);
  return String(html || '').trim();
}

// 把消息 content 里第一个「完整的 ```html 围栏」替换成新页面；找不到返回 ''。
// 只认完整页（半截片段不当写回目标，否则会把后续文本一起吃掉）。
function vizPhiReplaceHtmlBlock(content, html) {
  const source = String(content || '');
  const next = String(html || '').trim();
  if (!source || !next) return '';
  const re = /```html\s*([\s\S]*?)```/gi;
  let match;
  while ((match = re.exec(source)) !== null) {
    const inner = String(match[1] || '').trim();
    const complete = (typeof _looksLikeCompleteHtml === 'function')
      ? _looksLikeCompleteHtml(inner)
      : (inner.length >= 100 && /<\/html>|<\/body>/i.test(inner));
    if (!complete) continue;
    const start = match.index;
    const end = start + match[0].length;
    return source.slice(0, start) + '```html\n' + next + '\n```' + source.slice(end);
  }
  return '';
}

// 从成品 HTML（含桥）里取出四座桥脚本；预览页重渲染时要重新注入，否则新页面
// 失去握手/点选/公式桥。主包有常量就直接拼常量，轻量预览包按启动标记整段抽。
function vizPhiBridgeScriptsFrom(html) {
  try {
    if (typeof _VIZ_MATH_BRIDGE === 'string' && typeof _VIZ_PHI_BRIDGE === 'string') {
      return (_VIZ_MATH_BRIDGE || '') + (_VIZ_THEME_BRIDGE || '') + (_VIZ_CHECK_BRIDGE || '') + _VIZ_PHI_BRIDGE
        + ((typeof _VIZ_SELECTION_BRIDGE === 'string') ? _VIZ_SELECTION_BRIDGE : '');
    }
  } catch (e) { /* 常量缺席走标记抽取 */ }
  const re = /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?(?:__pmViz(?:Math|Check|Phi)Booted|__pmVizSelectionBooted|phymathia-theme-native)(?:(?!<\/script>)[\s\S])*?<\/script>/gi;
  const source = String(html || '');
  const out = [];
  let match;
  while ((match = re.exec(source)) !== null) out.push(match[0]);
  return out.join('\n');
}

function vizPhiAttachBridges(html, bridges) {
  const source = String(html || '');
  const add = String(bridges || '');
  if (!source || !add) return source;
  if (/<\/head>/i.test(source)) return source.replace(/<\/head>/i, () => add + '</head>');
  if (/<\/body>/i.test(source)) return source.replace(/<\/body>/i, () => add + '</body>');
  return source + add;
}

// 写回失败的人话（纯函数，冒烟直测）。
function vizPhiWriteBackErrorText(reason) {
  const map = {
    'no-owner': '找不到这张卡对应的回答消息，无法写回。',
    'no-message': '主页面里找不到这条回答（可能已切换或清空画布），改动没有保存。',
    'no-block': '这条回答里没有可替换的完整 HTML 代码块（可能来自节点手动改动），改动没有保存。',
    'no-spec-block': '这条回答里找不到对应的 <viz-spec> 内容单（可能来自节点手动改动），改动没有保存。',
    'spec-invalid': '模型返回的内容单不合法，这次没有写回；可以再试一次或改回整页改图。',
    'no-opener': '主页面已关闭，改动只在当前预览页；请回主页面再改。',
    'writeback-failed': '写回失败，页面没有变化。',
  };
  return map[String(reason || '')] || '写回失败，页面没有变化。';
}

// 写回主页面：按归属消息时间戳找到原文 → 换掉完整 html 围栏 → 保存会话 → 重渲染。
// 重渲染后同一槽位复用同一 vizId（render.js 的 _vizSlotKeys），面板消息/标签/撤销栈不断。
async function vizPhiWriteBackToMessage(timestamp, newHtml) {
  const ts = String(timestamp || '');
  if (!ts) return { ok: false, reason: 'no-owner' };
  let history = null;
  try {
    history = (typeof _getChatHistory === 'function') ? _getChatHistory()
      : ((typeof chatHistory !== 'undefined' && Array.isArray(chatHistory)) ? chatHistory : null);
  } catch (e) { history = null; }
  if (!Array.isArray(history)) return { ok: false, reason: 'no-message' };
  const message = history.find((item) => item && String(item.timestamp || '') === ts);
  if (!message) return { ok: false, reason: 'no-message' };
  const nextContent = vizPhiReplaceHtmlBlock(message.content || '', newHtml);
  if (!nextContent) return { ok: false, reason: 'no-block' };
  if (typeof window === 'undefined' || typeof window.updateChatHistoryMessage !== 'function') {
    return { ok: false, reason: 'no-message' };
  }
  const updated = window.updateChatHistoryMessage(ts, (item) => Object.assign({}, item, { content: nextContent }));
  if (!updated) return { ok: false, reason: 'no-message' };
  // 落盘失败不挡预览：内容已在内存 chatHistory 里，下次保存还会再写。
  try { if (typeof saveCurrentSession === 'function') await saveCurrentSession(); } catch (e) { /* 见上 */ }
  try {
    if (typeof renderCurrentChat === 'function') await renderCurrentChat();
    else if (typeof window.renderGraphCanvas === 'function') window.renderGraphCanvas();
  } catch (e) { /* 渲染失败下次刷新也能看到写回 */ }
  return { ok: true, target: 'session' };
}

// 统一写回入口：预览页有自己的宿主（window.vizPhiWriteBack），主应用写归属消息。
async function vizPhiApplyHtml(st, newHtml) {
  if (!st || !newHtml) return { ok: false, reason: 'writeback-failed' };
  if (typeof window !== 'undefined' && typeof window.vizPhiWriteBack === 'function') {
    try {
      const res = await window.vizPhiWriteBack(st.vizId, String(newHtml));
      if (res && typeof res === 'object') return res;
      return res === false ? { ok: false, reason: 'writeback-failed' } : { ok: true, target: 'preview' };
    } catch (e) {
      return { ok: false, reason: 'writeback-failed' };
    }
  }
  let owner = null;
  try { owner = (typeof _vizOwner !== 'undefined' && _vizOwner) ? _vizOwner[st.vizId] : null; } catch (e) { owner = null; }
  if (!owner || !owner.timestamp) return { ok: false, reason: 'no-owner' };
  return vizPhiWriteBackToMessage(owner.timestamp, String(newHtml));
}

// 新标签页把改好的 HTML postMessage 回主页面（第 3 期跨窗口写回）。
// 预览页自己也载 viz-phi.js，但它定义了 window.vizPhiWriteBack，不当接收端。
async function _vizPhiOnExternalWriteBack(ev) {
  const d = ev && ev.data;
  if (!d) return;
  const isSpec = d.type === 'phymathia-viz-phi-writeback-spec';
  if (!isSpec && d.type !== 'phymathia-viz-phi-writeback') return;
  if (typeof window !== 'undefined' &&
      (typeof window.vizPhiWriteBack === 'function' || typeof window.vizPhiWriteBackSpec === 'function')) return;
  try {
    if (ev.origin && ev.origin !== 'null' && ev.origin !== location.origin) return;
  } catch (e) { return; }
  let res = null;
  if (isSpec) {
    if (!d.toSpec || typeof d.toSpec !== 'object' || JSON.stringify(d.toSpec).length > VIZ_PHI_MAX_SPEC) return;
    res = await vizPhiWriteBackSpecToMessage(d.timestamp, d.fromSpec, d.toSpec, '');
  } else {
    const html = String(d.html || '');
    if (!html || html.length > 400000) return;
    res = await vizPhiWriteBackToMessage(d.timestamp, html);
  }
  try {
    if (ev.source && typeof ev.source.postMessage === 'function') {
      ev.source.postMessage({
        type: isSpec ? 'phymathia-viz-phi-writeback-spec-ack' : 'phymathia-viz-phi-writeback-ack',
        ok: !!(res && res.ok), timestamp: d.timestamp
      }, '*');
    }
  } catch (e) { /* 预览页已关：写回成功就够 */ }
  if (res && res.ok && typeof showToast === 'function') {
    showToast(isSpec ? '已在主页面写回内容单修改' : '已在主页面写回可视化修改');
  }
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
function _vizPhiDefaultUi() {
  const ui = {};
  VIZ_PHI_SCOPES.forEach((scope) => {
    // 默认折叠：只露 Φ 形象，用户点一下才展开对话窗（不挡可视化内容）。
    ui[scope] = { x: null, y: null, collapsed: true };
  });
  return ui;
}

function _vizPhiNormalizeUi(raw) {
  const ui = _vizPhiDefaultUi();
  if (!raw || typeof raw !== 'object') return ui;
  VIZ_PHI_SCOPES.forEach((scope) => {
    const slot = raw[scope];
    if (!slot || typeof slot !== 'object') return;
    ui[scope].x = Number.isFinite(Number(slot.x)) ? Number(slot.x) : null;
    ui[scope].y = Number.isFinite(Number(slot.y)) ? Number(slot.y) : null;
    ui[scope].collapsed = !!slot.collapsed;
  });
  return ui;
}

function _vizPhiUiSlot(st, scope) {
  if (!st.ui) st.ui = _vizPhiDefaultUi();
  const key = VIZ_PHI_SCOPES.indexOf(scope) >= 0 ? scope : 'card';
  if (!st.ui[key]) st.ui[key] = { x: null, y: null, collapsed: true };
  return st.ui[key];
}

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
    // 截图附件（第 4 期）：只存内存，不落盘——一张 1600px JPEG 的 dataURL 就有几百 KB，
    // 写 localStorage 会撞配额（与 undoStack 同一口径）。
    attachments: [],
    shotPending: false,
    shotTimer: 0,
    ui: _vizPhiDefaultUi(),
    ready: false,
    selectOn: false,
    pending: false,
    abort: null,
    petMode: 'idle',
    celebrateTimer: 0,
  };
  try {
    const raw = localStorage.getItem(vizPhiStorageKey(id));
    if (raw) {
      const data = JSON.parse(raw);
      if (Array.isArray(data.messages)) st.messages = data.messages.slice(-VIZ_PHI_MAX_MESSAGES);
      if (Array.isArray(data.chips)) st.chips = data.chips.slice(-VIZ_PHI_MAX_CHIPS);
      if (Array.isArray(data.errors)) st.errors = data.errors.slice(-VIZ_PHI_MAX_ERRORS);
      st.ui = _vizPhiNormalizeUi(data.ui);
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
      ui: st.ui,
    }));
  } catch (e) { /* 配额满/只读：面板照常工作，不落盘 */ }
}

// ===== 常驻 Photon 形象（复用 phi-pet.js 的同一份 SVG/动画） =====
function _vizPhiPetHtml() {
  let html = '';
  try {
    if (typeof window !== 'undefined' && window.PhiPet && typeof window.PhiPet.html === 'function') {
      html = window.PhiPet.html();
    }
  } catch (e) { html = ''; }
  if (typeof html !== 'string' || !html) {
    html = '<div class="phi-pet" data-phi-pet data-phi-mode="idle"><div class="phi-character">Φ</div></div>';
  }
  return html;
}

function _vizPhiSetPetMode(st, mode) {
  if (!st) return;
  const next = ['idle', 'working', 'celebrate', 'error'].indexOf(mode) >= 0 ? mode : 'idle';
  st.petMode = next;
  _vizPhiMountsOf(st.vizId).forEach((mount) => {
    if (!mount.petEl) return;
    try {
      if (typeof window !== 'undefined' && window.PhiPet && typeof window.PhiPet.setMode === 'function') {
        window.PhiPet.setMode(mount.petEl, next);
      }
    } catch (e) { /* 形象降级：面板照常工作 */ }
  });
}

function _vizPhiCelebrate(st) {
  if (!st) return;
  window.clearTimeout(st.celebrateTimer);
  _vizPhiSetPetMode(st, 'celebrate');
  st.celebrateTimer = window.setTimeout(() => {
    st.celebrateTimer = 0;
    if (!st.pending) _vizPhiSetPetMode(st, 'idle');
  }, 1500);
}

// ===== 场景解析：卡片 / 节点全屏 / 可视化全屏 =====
function _vizPhiFindAnchor(vizId, scope) {
  const id = String(vizId || '');
  if (!id || typeof document === 'undefined' || !document.querySelectorAll) return null;
  if (scope === 'fullscreen') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    if (!overlay || !overlay.classList.contains('active')) return null;
    const current = overlay.dataset ? String(overlay.dataset.vizId || '') : '';
    if (current && current !== id) return null;
    const iframe = document.getElementById('vizFullscreenIframe');
    return { vizId: id, scope: 'fullscreen', card: null, iframe, rectEl: iframe || overlay };
  }
  const root = scope === 'nodefs' ? document.querySelector('.graph-node-fs-overlay') : document;
  if (!root || typeof root.querySelectorAll !== 'function') return null;
  const cards = root.querySelectorAll('.viz-card');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.id !== id) continue;
    const inNodeFs = !!(card.closest && card.closest('.graph-node-fs-overlay'));
    const inFullscreen = !!(card.closest && card.closest('#vizFullscreenOverlay'));
    if (scope === 'nodefs' && !inNodeFs) continue;
    if (scope === 'card' && (inNodeFs || inFullscreen)) continue;
    return { vizId: id, scope, card, iframe: card.querySelector('.viz-iframe'), rectEl: card };
  }
  return null;
}

function _vizPhiContextForIframe(iframe) {
  if (!iframe) return null;
  if (iframe.id === 'vizFullscreenIframe') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    const vizId = overlay && overlay.dataset ? String(overlay.dataset.vizId || '') : '';
    if (!vizId) return null;
    return { vizId, scope: 'fullscreen', card: null, iframe, rectEl: iframe };
  }
  const card = iframe.closest ? iframe.closest('.viz-card') : null;
  if (!card) return null;
  const scope = (card.closest && card.closest('.graph-node-fs-overlay')) ? 'nodefs' : 'card';
  return { vizId: card.id, scope, card, iframe, rectEl: card };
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

function _vizPhiMountsOf(vizId) {
  const out = [];
  _vizPhiMounts.forEach((mount) => {
    if (mount.vizId === String(vizId || '')) out.push(mount);
  });
  return out;
}

function _vizPhiFindMountByIframe(iframe) {
  if (!iframe) return null;
  let found = null;
  _vizPhiMounts.forEach((mount) => {
    if (found) return;
    if (mount.iframe === iframe) { found = mount; return; }
    const resolved = _vizPhiResolveMount(mount);
    if (resolved && resolved.iframe === iframe) found = mount;
  });
  return found;
}

function _vizPhiResolveMount(mount) {
  if (!mount) return null;
  if (mount.scope === 'fullscreen') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    if (!overlay || !overlay.classList.contains('active')) return null;
    const current = overlay.dataset ? String(overlay.dataset.vizId || '') : '';
    if (current && current !== mount.vizId) return null;
    const iframe = document.getElementById('vizFullscreenIframe');
    if (!iframe) return null;
    return { vizId: mount.vizId, scope: 'fullscreen', card: null, iframe, rectEl: iframe };
  }
  let ctx = null;
  if (mount.card && mount.card.isConnected && mount.card.id === mount.vizId) {
    const inNodeFs = !!(mount.card.closest && mount.card.closest('.graph-node-fs-overlay'));
    const inFullscreen = !!(mount.card.closest && mount.card.closest('#vizFullscreenOverlay'));
    if (mount.scope === 'nodefs' ? inNodeFs : (!inNodeFs && !inFullscreen)) {
      const iframe = mount.card.querySelector('.viz-iframe');
      if (iframe) ctx = { vizId: mount.vizId, scope: mount.scope, card: mount.card, iframe, rectEl: mount.card };
    }
  }
  if (!ctx) ctx = _vizPhiFindAnchor(mount.vizId, mount.scope);
  if (ctx) {
    mount.card = ctx.card || null;
    mount.iframe = ctx.iframe || null;
    mount.rectEl = ctx.rectEl || null;
  }
  return ctx;
}

function _vizPhiPostMount(mount, cmd) {
  const ctx = _vizPhiResolveMount(mount);
  if (!ctx || !ctx.iframe) return false;
  try {
    // 视口懒加载的壳：发指令前先强制挂载，避免面板开着却没法选元素
    if (ctx.iframe.hasAttribute('data-viz-id') && typeof _vizMountSrcdoc === 'function') _vizMountSrcdoc(ctx.iframe);
  } catch (e) { /* 静态兜底 */ }
  try {
    ctx.iframe.contentWindow.postMessage(Object.assign({ type: VIZ_PHI_CMD_TYPE }, cmd), '*');
    return true;
  } catch (e) { return false; }
}

// ===== 常驻助手 DOM =====
function _vizPhiCreateMount(st, anchor) {
  const root = document.createElement('div');
  root.className = 'viz-phi-assist';
  root.dataset.vizId = st.vizId;
  root.dataset.scope = anchor.scope;
  root.innerHTML = ''
    + '<div class="viz-phi-pet" data-viz-phi-pet title="Φ 可视化助手">'
    + _vizPhiPetHtml()
    + '</div>'
    // 磨砂玻璃档：对话窗是密集表单/长文本载体，必须用 --dialog（底更实）；
    // 此前这里没挂 aurora-glass 类，面板整个是透明 div，真机上文字直接压在
    // 可视化上读不清。
    + '<div class="viz-phi-panel aurora-glass aurora-glass--dialog" role="dialog" aria-label="Φ 可视化助手">'
    + '<div class="viz-phi-head" data-viz-phi-drag>'
    + '<div class="viz-phi-head-main"><span class="viz-phi-mark" aria-hidden="true">Φ</span><span class="viz-phi-title">可视化助手</span></div>'
    + '<button type="button" class="viz-phi-fold" title="折叠" aria-label="折叠">–</button>'
    + '</div>'
    + '<div class="viz-phi-error" hidden>'
    + '<span class="viz-phi-error-text"></span>'
    + '<button type="button" class="viz-phi-error-fix">帮我修</button>'
    + '<button type="button" class="viz-phi-error-toggle">详情</button>'
    + '</div>'
    + '<div class="viz-phi-error-list" hidden></div>'
    + '<div class="viz-phi-msgs" aria-live="polite"></div>'
    + '<div class="viz-phi-chips" hidden></div>'
    + '<div class="viz-phi-shots" hidden></div>'
    + '<div class="viz-phi-compose">'
    + '<textarea class="viz-phi-input" rows="1" placeholder="提问或修改"></textarea>'
    + '<div class="viz-phi-actions">'
    + '<button type="button" class="viz-phi-pick" title="选择元素" aria-label="选择元素">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.pointer) || '◎') + '</button>'
    + '<button type="button" class="viz-phi-shot" title="截图" aria-label="截图">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.camera) || '▣') + '</button>'
    + '<button type="button" class="viz-phi-undo" hidden title="撤销" aria-label="撤销">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.undo) || '↶') + '</button>'
    + '<button type="button" class="viz-phi-stop" hidden title="停止" aria-label="停止">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.stop) || '■') + '</button>'
    + '<button type="button" class="viz-phi-send" title="发送" aria-label="发送">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.send) || '➤') + '</button>'
    + '</div>'
    + '</div>'
    + '</div>';
  document.body.appendChild(root);

  const mount = {
    vizId: st.vizId,
    scope: anchor.scope,
    key: _vizPhiScopeKey(st.vizId, anchor.scope),
    root,
    card: anchor.card || null,
    iframe: anchor.iframe || null,
    rectEl: anchor.rectEl || null,
    petWrap: root.querySelector('.viz-phi-pet'),
    petEl: root.querySelector('[data-phi-pet]'),
    window: root.querySelector('.viz-phi-panel'),
    msgs: root.querySelector('.viz-phi-msgs'),
    chips: root.querySelector('.viz-phi-chips'),
    shots: root.querySelector('.viz-phi-shots'),
    errorBanner: root.querySelector('.viz-phi-error'),
    errorText: root.querySelector('.viz-phi-error-text'),
    errorList: root.querySelector('.viz-phi-error-list'),
    input: root.querySelector('.viz-phi-input'),
    send: root.querySelector('.viz-phi-send'),
    stop: root.querySelector('.viz-phi-stop'),
    undo: root.querySelector('.viz-phi-undo'),
    pick: root.querySelector('.viz-phi-pick'),
    shotBtn: root.querySelector('.viz-phi-shot'),
    errorFix: root.querySelector('.viz-phi-error-fix'),
    fold: root.querySelector('.viz-phi-fold'),
    petDestroy: null,
    pos: null,
    snapTimer: 0,
    panelObserver: null,
    suppressClick: false,
  };

  // 对话窗高度随消息增长：长高时重算贴边位置（只挪窗，不挪 Φ），
  // 否则右下角往上开的窗口会一直按初始高度定位，内容一多就压到 Φ 上。
  if (typeof ResizeObserver === 'function' && mount.window) {
    try {
      mount.panelObserver = new ResizeObserver(() => {
        if (!mount.root || !mount.root.isConnected) return;
        const liveUi = _vizPhiUiSlot(_vizPhiState(mount.vizId), mount.scope);
        if (liveUi.collapsed) return;
        const pet = mount.pos || _vizPhiMountPos(mount);
        if (pet) _vizPhiApplyPanelPos(mount, pet, false);
      });
      mount.panelObserver.observe(mount.window);
    } catch (e) { /* 旧环境：长高不追位 */ }
  }

  if (mount.petEl && typeof window !== 'undefined' && window.PhiPet && typeof window.PhiPet.init === 'function') {
    try { mount.petDestroy = window.PhiPet.init(mount.petEl); } catch (e) { /* 形象降级 */ }
  }
  _vizPhiBindMount(mount);
  const ui = _vizPhiUiSlot(st, anchor.scope);
  if (st.petMode && st.petMode !== 'idle') _vizPhiSetPetMode(st, st.petMode);
  _vizPhiRenderMount(mount, st);
  _vizPhiPlaceMount(mount);
  // 折叠状态在渲染后再落，避免首帧把窗口闪一下
  mount.window.classList.toggle('collapsed', !!ui.collapsed);
  root.classList.toggle('is-collapsed', !!ui.collapsed);
  root.classList.toggle('is-expanded', !ui.collapsed);
  _vizPhiPlaceMount(mount);
  if (st.selectOn) _vizPhiPostMount(mount, { op: 'select', on: true });
  return mount;
}

function _vizPhiDestroyMount(mount) {
  if (!mount) return;
  _vizPhiCancelSnapAnim(mount);
  try { if (mount.panelObserver) mount.panelObserver.disconnect(); } catch (e) { /* 已断开 */ }
  try { if (typeof mount.petDestroy === 'function') mount.petDestroy(); } catch (e) { /* 已销毁 */ }
  try { if (mount.root && mount.root.parentNode) mount.root.parentNode.removeChild(mount.root); } catch (e) { /* 已移除 */ }
  _vizPhiMounts.delete(mount.key);
  if (_vizPhiActiveMount === mount) _vizPhiActiveMount = null;
}

function _vizPhiEnsureMount(anchor) {
  if (!anchor || !anchor.vizId) return null;
  // 兜底：桥回传（ready/error/picked）也会走到这里，主页卡片一律不建 mount。
  if (String(anchor.scope || 'card') === 'card' && !_vizPhiCardScopeAllowed()) return null;
  const key = _vizPhiScopeKey(anchor.vizId, anchor.scope);
  let mount = _vizPhiMounts.get(key);
  const st = _vizPhiState(anchor.vizId);
  if (!mount) {
    mount = _vizPhiCreateMount(st, anchor);
    _vizPhiMounts.set(key, mount);
  } else {
    mount.card = anchor.card || null;
    mount.iframe = anchor.iframe || null;
    mount.rectEl = anchor.rectEl || null;
  }
  // 新挂载的助手要继承当前状态（运行错误/工作中/庆祝），不能从 idle 重新开始。
  if (st.petMode && st.petMode !== 'idle') _vizPhiSetPetMode(st, st.petMode);
  return mount;
}

function _vizPhiBindMount(mount) {
  const root = mount.root;
  root.addEventListener('pointerdown', () => { _vizPhiActiveMount = mount; }, true);
  root.addEventListener('focusin', () => { _vizPhiActiveMount = mount; }, true);

  root.addEventListener('click', (ev) => {
    const target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest('.viz-phi-fold')) { _vizPhiToggleCollapse(mount); return; }
    if (target.closest('.viz-phi-send')) { _vizPhiSubmit(mount); return; }
    if (target.closest('.viz-phi-stop')) { _vizPhiStop(); return; }
    if (target.closest('.viz-phi-pick')) { _vizPhiTogglePick(mount); return; }
    if (target.closest('.viz-phi-shot')) { _vizPhiRequestShot(mount); return; }
    if (target.closest('.viz-phi-undo')) { _vizPhiUndo(mount); return; }
    if (target.closest('.viz-phi-error-fix')) { _vizPhiAskFix(mount); return; }
    if (target.closest('.viz-phi-error-toggle')) { _vizPhiToggleErrorList(mount); return; }
    const chipMain = target.closest('.viz-phi-chip-main');
    if (chipMain) { _vizPhiHighlightChip(mount, Number(chipMain.dataset.idx)); return; }
    const chipX = target.closest('.viz-phi-chip-x');
    if (chipX) { _vizPhiRemoveChip(mount, Number(chipX.dataset.idx)); return; }
    const thumb = target.closest('.viz-phi-shot-thumb');
    if (thumb) { _vizPhiEditShot(mount, Number(thumb.dataset.idx)); return; }
    const shotX = target.closest('.viz-phi-shot-x');
    if (shotX) { _vizPhiRemoveShot(mount, Number(shotX.dataset.idx)); return; }
  });
  if (mount.input) {
    mount.input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.shiftKey) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      _vizPhiSubmit(mount);
    });
    mount.input.addEventListener('input', () => _vizPhiGrowInput(mount.input));
  }
  _vizPhiBindPetDrag(mount);
  _vizPhiBindHeadDrag(mount);
  // 自动截图失败/被 CSP 挡时的保底路线：直接把截图 Ctrl+V 贴进对话窗（任意位置
  // 都收，粘贴文字不受影响——只认剪贴板里的 image/*）。
  root.addEventListener('paste', (ev) => { _vizPhiPasteShot(mount, ev); });
}

function _vizPhiBindPetDrag(mount) {
  const pet = mount.petWrap;
  if (!pet) return;
  let moved = false;
  pet.addEventListener('pointerdown', (event) => {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    _vizPhiCancelSnapAnim(mount);
    const startX = event.clientX;
    const startY = event.clientY;
    const pos = _vizPhiMountPos(mount);
    const pointerId = event.pointerId;
    moved = false;
    // 指针捕获：拖动会经过可视化 iframe，不捕获的话 pointermove 会被 iframe
    // 吃掉，Φ 拖到画布上就“卡住”不跟手（真机踩到）。捕获后事件仍回这里。
    const capture = () => {
      try { if (pet.setPointerCapture && pointerId != null) pet.setPointerCapture(pointerId); } catch (e) { /* 合成事件 */ }
    };
    const release = () => {
      try {
        if (pet.releasePointerCapture && pet.hasPointerCapture && pet.hasPointerCapture(pointerId)) {
          pet.releasePointerCapture(pointerId);
        }
      } catch (e) { /* 已释放 */ }
    };
    let finished = false;
    const finish = (toggle) => {
      if (finished) return;
      finished = true;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finishUp);
      window.removeEventListener('pointercancel', finishCancel);
      release();
      if (moved) _vizPhiDropSnap(mount);
      // 点击（没拖动）＝折叠/展开。放在 pointerup 而不是 click：pointerdown 的
      // preventDefault 会抑制随后的兼容 click（真机验证时点 Φ 没反应）。
      else if (toggle) _vizPhiToggleCollapse(mount);
      moved = false;
    };
    const finishUp = () => finish(true);
    const finishCancel = () => finish(false);
    const finishLost = () => finish(false);
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      _vizPhiSetMountPos(mount, pos.x + dx, pos.y + dy, false);
    };
    capture();
    pet.addEventListener('lostpointercapture', finishLost, { once: true });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finishUp, { once: true });
    window.addEventListener('pointercancel', finishCancel);
  });
}

function _vizPhiBindHeadDrag(mount) {
  const head = mount.window && mount.window.querySelector('[data-viz-phi-drag]');
  if (!head) return;
  head.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return;
    event.preventDefault();
    _vizPhiCancelSnapAnim(mount);
    const startX = event.clientX;
    const startY = event.clientY;
    const pos = _vizPhiMountPos(mount);
    const pointerId = event.pointerId;
    let moved = false;
    const capture = () => {
      try { if (head.setPointerCapture && pointerId != null) head.setPointerCapture(pointerId); } catch (e) { /* 合成事件 */ }
    };
    const release = () => {
      try {
        if (head.releasePointerCapture && head.hasPointerCapture && head.hasPointerCapture(pointerId)) {
          head.releasePointerCapture(pointerId);
        }
      } catch (e) { /* 已释放 */ }
    };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finishUp);
      window.removeEventListener('pointercancel', finishCancel);
      release();
      if (moved) _vizPhiDropSnap(mount);
      moved = false;
    };
    const finishUp = () => finish();
    const finishCancel = () => finish();
    const finishLost = () => finish();
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      _vizPhiSetMountPos(mount, pos.x + dx, pos.y + dy, false);
    };
    capture();
    head.addEventListener('lostpointercapture', finishLost, { once: true });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finishUp, { once: true });
    window.addEventListener('pointercancel', finishCancel);
  });
}

function _vizPhiToggleCollapse(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  ui.collapsed = !ui.collapsed;
  _vizPhiSaveState(st);
  _vizPhiApplyCollapse(mount, ui);
  _vizPhiPlaceMount(mount);
}

function _vizPhiApplyCollapse(mount, ui) {
  if (!mount || !mount.window) return;
  const collapsed = !!ui.collapsed;
  mount.window.classList.toggle('collapsed', collapsed);
  mount.root.classList.toggle('is-collapsed', collapsed);
  mount.root.classList.toggle('is-expanded', !collapsed);
  if (mount.fold) {
    mount.fold.title = collapsed ? '展开' : '折叠';
    mount.fold.setAttribute('aria-label', collapsed ? '展开' : '折叠');
    mount.fold.textContent = collapsed ? '+' : '–';
  }
}

// ===== 位置：Φ 是锚点（默认贴场景右下角）；对话窗贴着 Φ 朝视口内侧打开 =====
// 坐标统一记 Φ 的左上角（ui.x/ui.y）：展开/收起只改对话窗，不挪 Φ。
// 吸附：松手时在阈值内吸到锚点（画布卡片 / 视口）的四边与四角。
function vizPhiClampPlacement(x, y, w, h, vw, vh, margin) {
  const m = Number.isFinite(Number(margin)) ? Number(margin) : VIZ_PHI_EDGE_MARGIN;
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const viewW = Math.max(m * 2 + width, Number(vw) || width + m * 2);
  const viewH = Math.max(m * 2 + height, Number(vh) || height + m * 2);
  const maxX = Math.max(m, viewW - width - m);
  const maxY = Math.max(m, viewH - height - m);
  return {
    x: Math.round(Math.min(Math.max(Number(x) || 0, m), maxX)),
    y: Math.round(Math.min(Math.max(Number(y) || 0, m), maxY)),
  };
}

function _vizPhiViewport() {
  const vw = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
  const vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
  return { vw, vh };
}

function _vizPhiAnchorRect(mount) {
  if (!mount) return null;
  if (mount.scope === 'fullscreen') {
    const overlay = document.getElementById('vizFullscreenOverlay');
    if (!overlay || !overlay.classList.contains('active')) return null;
    return overlay.getBoundingClientRect ? overlay.getBoundingClientRect() : null;
  }
  if (mount.card && mount.card.isConnected && mount.card.getBoundingClientRect) {
    return mount.card.getBoundingClientRect();
  }
  return null;
}

// 默认位置只看 Φ 自己：画布卡片贴卡片右下角；节点全屏/可视化全屏/窄屏贴视口
// 右下角。绝不能按对话窗尺寸算——那样展开时 Φ 会跟着窗口变大被推走。
function vizPhiDefaultPetPlacement(cardRect, vw, vh, margin) {
  const m = Number.isFinite(Number(margin)) ? Number(margin) : VIZ_PHI_EDGE_MARGIN;
  const size = VIZ_PHI_PET_SIZE;
  const viewW = Math.max(m * 2 + size, Number(vw) || size + m * 2);
  const viewH = Math.max(m * 2 + size, Number(vh) || size + m * 2);
  const rect = cardRect && cardRect.width > 0 && cardRect.height > 0 ? cardRect : null;
  const x = rect ? Number(rect.right) - size - m : viewW - size - m;
  const y = rect ? Number(rect.bottom) - size - m : viewH - size - m;
  return vizPhiClampPlacement(x, y, size, size, viewW, viewH, m);
}

// 对话窗贴着 Φ 打开：优先选「朝锚点中心」的一侧（右下角就向左上开，形成
// 气泡感），该侧放不下再换边，两侧都放不下选空间大的。与 Φ 同侧边对齐，
// 上下留 VIZ_PHI_PANEL_GAP。最后只在视口内夹紧，永不反过来推 Φ。
// preferRight/preferDown 不传时退回纯空间判断。
function vizPhiPanelPlacement(petX, petY, panelW, panelH, vw, vh, margin, gap, preferRight, preferDown) {
  const m = Number.isFinite(Number(margin)) ? Number(margin) : VIZ_PHI_EDGE_MARGIN;
  const g = Number.isFinite(Number(gap)) ? Number(gap) : VIZ_PHI_PANEL_GAP;
  const size = VIZ_PHI_PET_SIZE;
  const width = Math.max(1, Number(panelW) || VIZ_PHI_WIN_W);
  const height = Math.max(1, Number(panelH) || VIZ_PHI_WIN_H);
  const viewW = Math.max(m * 2 + size, Number(vw) || width + m * 2);
  const viewH = Math.max(m * 2 + size, Number(vh) || height + m * 2);
  const x0 = Number.isFinite(Number(petX)) ? Number(petX) : 0;
  const y0 = Number.isFinite(Number(petY)) ? Number(petY) : 0;
  const spaceLeft = x0 - g - m;
  const spaceRight = viewW - (x0 + size) - g - m;
  const spaceTop = y0 - g - m;
  const spaceBottom = viewH - (y0 + size) - g - m;
  let openRight;
  if (preferRight === true && spaceRight >= width) openRight = true;
  else if (preferRight === false && spaceLeft >= width) openRight = false;
  else if (spaceRight >= width) openRight = true;
  else if (spaceLeft >= width) openRight = false;
  else openRight = spaceRight >= spaceLeft;
  let openDown;
  if (preferDown === true && spaceBottom >= height) openDown = true;
  else if (preferDown === false && spaceTop >= height) openDown = false;
  else if (spaceBottom >= height) openDown = true;
  else if (spaceTop >= height) openDown = false;
  else openDown = spaceBottom >= spaceTop;
  let x = openRight ? x0 : (x0 + size - width);
  let y = openDown ? (y0 + size + g) : (y0 - g - height);
  const maxX = Math.max(m, viewW - width - m);
  const maxY = Math.max(m, viewH - height - m);
  x = Math.min(Math.max(x, m), maxX);
  y = Math.min(Math.max(y, m), maxY);
  return { x: Math.round(x), y: Math.round(y), right: openRight, down: openDown };
}

// 松手吸附：视口四边永远参与；画布卡片（card 场景）的四边也参与。目标超出
// 视口可放范围就跳过，避免把 Φ 吸到屏幕外。x/y 都是 Φ 的左上角。
function vizPhiSnapPlacement(x, y, w, h, vw, vh, margin, threshold, rect) {
  const m = Number.isFinite(Number(margin)) ? Number(margin) : VIZ_PHI_EDGE_MARGIN;
  const t = Number.isFinite(Number(threshold)) ? Number(threshold) : VIZ_PHI_SNAP_PX;
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const viewW = Math.max(m * 2 + width, Number(vw) || width + m * 2);
  const viewH = Math.max(m * 2 + height, Number(vh) || height + m * 2);
  const maxX = Math.max(m, viewW - width - m);
  const maxY = Math.max(m, viewH - height - m);
  const xs = [m, maxX];
  const ys = [m, maxY];
  if (rect && rect.width > 0 && rect.height > 0) {
    xs.push(Number(rect.left) + m, Number(rect.right) - width - m);
    ys.push(Number(rect.top) + m, Number(rect.bottom) - height - m);
  }
  const pick = (value, list, min, max) => {
    let best = null;
    let bestDist = t;
    for (let i = 0; i < list.length; i++) {
      const target = list[i];
      if (!Number.isFinite(target)) continue;
      if (target < min - 0.5 || target > max + 0.5) continue;
      const dist = Math.abs(value - target);
      if (dist <= bestDist) { best = target; bestDist = dist; }
    }
    return best;
  };
  const rawX = Number.isFinite(Number(x)) ? Number(x) : 0;
  const rawY = Number.isFinite(Number(y)) ? Number(y) : 0;
  const sx = pick(rawX, xs, m, maxX);
  const sy = pick(rawY, ys, m, maxY);
  return {
    x: Math.round(sx == null ? rawX : sx),
    y: Math.round(sy == null ? rawY : sy),
    snappedX: sx != null,
    snappedY: sy != null,
  };
}

function _vizPhiDefaultPos(mount) {
  const { vw, vh } = _vizPhiViewport();
  // 窄屏不要按卡片算：对话窗吸底时卡片底边可能已在视口外，Φ 会被算到屏幕外。
  const narrow = (typeof window !== 'undefined' && window.innerWidth <= 720);
  const rect = (mount && mount.scope === 'card') ? _vizPhiAnchorRect(mount) : null;
  return vizPhiDefaultPetPlacement(narrow ? null : rect, vw, vh, VIZ_PHI_EDGE_MARGIN);
}

function _vizPhiMountPos(mount) {
  if (!mount) return { x: 0, y: 0 };
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  if (ui.x != null && ui.y != null) {
    const { vw, vh } = _vizPhiViewport();
    return vizPhiClampPlacement(ui.x, ui.y, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, VIZ_PHI_EDGE_MARGIN);
  }
  return _vizPhiDefaultPos(mount);
}

function _vizPhiSnapMountPos(mount, x, y) {
  const { vw, vh } = _vizPhiViewport();
  const narrow = (typeof window !== 'undefined' && window.innerWidth <= 720);
  const rect = (!narrow && mount && mount.scope === 'card') ? _vizPhiAnchorRect(mount) : null;
  const cardRect = (rect && rect.width > 0 && rect.height > 0) ? rect : null;
  return vizPhiSnapPlacement(
    x, y, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh,
    VIZ_PHI_EDGE_MARGIN, VIZ_PHI_SNAP_PX, cardRect
  );
}

function _vizPhiApplyPetPos(mount, pos) {
  if (!mount || !mount.petWrap || !pos) return;
  mount.petWrap.style.left = pos.x + 'px';
  mount.petWrap.style.top = pos.y + 'px';
}

// 气泡朝向：往锚点（画布卡片 / 视口）中心那一侧开，右下角的 Φ 就向左上冒泡。
// 该侧放不下时 vizPhiPanelPlacement 会自动换边，这里只是偏好。
function _vizPhiPanelPreference(mount, petPos) {
  const { vw, vh } = _vizPhiViewport();
  const rect = _vizPhiAnchorRect(mount);
  const useRect = !!(rect && rect.width > 0 && rect.height > 0);
  const centerX = useRect ? (rect.left + rect.width / 2) : vw / 2;
  const centerY = useRect ? (rect.top + rect.height / 2) : vh / 2;
  return {
    preferRight: (petPos.x + VIZ_PHI_PET_SIZE / 2) < centerX,
    preferDown: (petPos.y + VIZ_PHI_PET_SIZE / 2) < centerY,
  };
}

function _vizPhiApplyPanelPos(mount, petPos, collapsed) {
  if (!mount || !mount.window) return;
  // 窄屏对话窗走 CSS 底部浮层：不写内联坐标，拖动只挪 Φ。
  const narrow = (typeof window !== 'undefined' && window.innerWidth <= 720);
  if (narrow) {
    mount.window.style.left = '';
    mount.window.style.top = '';
    return;
  }
  if (collapsed) return;
  const { vw, vh } = _vizPhiViewport();
  const w = mount.window.offsetWidth || VIZ_PHI_WIN_W;
  const h = mount.window.offsetHeight || VIZ_PHI_WIN_H;
  const pref = _vizPhiPanelPreference(mount, petPos);
  const pos = vizPhiPanelPlacement(
    petPos.x, petPos.y, w, h, vw, vh,
    VIZ_PHI_EDGE_MARGIN, VIZ_PHI_PANEL_GAP, pref.preferRight, pref.preferDown
  );
  mount.window.style.left = pos.x + 'px';
  mount.window.style.top = pos.y + 'px';
}

// 拖动/松手吸附共用的落点更新：只动 Φ 的坐标，窗口由 _vizPhiApplyPanelPos 跟随。
function _vizPhiSetMountPos(mount, x, y, persist) {
  if (!mount) return { x: 0, y: 0 };
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  const { vw, vh } = _vizPhiViewport();
  const pos = vizPhiClampPlacement(x, y, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, VIZ_PHI_EDGE_MARGIN);
  ui.x = pos.x;
  ui.y = pos.y;
  mount.pos = pos;
  _vizPhiApplyPetPos(mount, pos);
  if (!ui.collapsed) _vizPhiApplyPanelPos(mount, pos, false);
  if (persist) _vizPhiSaveState(st);
  return pos;
}

function _vizPhiCancelSnapAnim(mount) {
  if (!mount || !mount.root) return;
  if (mount.snapTimer) {
    try { clearTimeout(mount.snapTimer); } catch (e) { /* 已结束 */ }
    mount.snapTimer = 0;
  }
  try { mount.root.classList.remove('is-snapping'); } catch (e) { /* 已卸载 */ }
}

function _vizPhiAnimateSnap(mount, pos) {
  if (!mount || !mount.root) return;
  _vizPhiCancelSnapAnim(mount);
  try { mount.root.classList.add('is-snapping'); } catch (e) { /* 已卸载 */ }
  try { void mount.root.offsetWidth; } catch (e) { /* 强制样式刷新，让过渡从当前坐标开始 */ }
  _vizPhiSetMountPos(mount, pos.x, pos.y, false);
  const done = () => {
    if (!mount || !mount.root) return;
    mount.snapTimer = 0;
    try { mount.root.classList.remove('is-snapping'); } catch (e) { /* 已卸载 */ }
  };
  if (typeof setTimeout === 'function') mount.snapTimer = setTimeout(done, 200); else done();
}

// 松手时吸到最近的边/角；拖过但没吸到就按普通落点保存。
function _vizPhiDropSnap(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const cur = _vizPhiMountPos(mount);
  const snapped = _vizPhiSnapMountPos(mount, cur.x, cur.y);
  if (snapped.x === cur.x && snapped.y === cur.y) {
    _vizPhiSaveState(st);
    return;
  }
  _vizPhiAnimateSnap(mount, snapped);
  _vizPhiSaveState(st);
}

function _vizPhiPlaceMount(mount) {
  if (!mount || !mount.root) return;
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  const collapsed = !!ui.collapsed;
  _vizPhiApplyCollapse(mount, ui);
  // 全屏层叠时的可见性（第 3 期真机踩到）：Φ 根节点是 body 直属的 fixed 层，
  // 它不会跟着被盖住的锚点一起藏。节点全屏开着时，画布上的卡片 Φ 必须隐——
  // 否则它会浮在节点全屏顶栏上，把「新标签页打开」挡到点不动；可视化全屏同理，
  // 只留 fullscreen 那一只。
  const visFs = document.getElementById('vizFullscreenOverlay');
  const vizFsOpen = !!(visFs && visFs.classList && visFs.classList.contains('active'));
  const nodeFsOpen = !!document.querySelector('.graph-node-fs-overlay');
  if ((vizFsOpen && mount.scope !== 'fullscreen') || (!vizFsOpen && nodeFsOpen && mount.scope === 'card')) {
    mount.root.style.visibility = 'hidden';
    return;
  }
  const narrow = (typeof window !== 'undefined' && window.innerWidth <= 720);
  mount.root.classList.toggle('is-narrow', narrow);
  const { vw, vh } = _vizPhiViewport();
  const rect = _vizPhiAnchorRect(mount);
  // display:none / 尚未布局的卡片 rect 全 0：这时候不能退到视口右下角，否则隐藏
  // 容器里的旧卡片会在当前页面飘出一只 Φ。等下一次 scroll/resize/sync 再放出来。
  if (rect && (rect.width <= 0 || rect.height <= 0)) {
    mount.root.style.visibility = 'hidden';
    return;
  }
  const custom = ui.x != null && ui.y != null;
  if (!custom && rect) {
    const off = rect.bottom < -40 || rect.top > vh + 40;
    mount.root.style.visibility = off ? 'hidden' : '';
  } else {
    mount.root.style.visibility = '';
  }
  let petPos = _vizPhiMountPos(mount);
  mount.pos = petPos;
  if (narrow) {
    // 窄屏：对话窗吸底；没拖过的 Φ 展开时浮在窗口上方，折叠时回视口右下角。
    if (mount.window) {
      mount.window.style.left = '';
      mount.window.style.top = '';
    }
    if (!custom && !collapsed && mount.window && mount.window.getBoundingClientRect) {
      const wr = mount.window.getBoundingClientRect();
      if (wr.height > 0) {
        const px = Math.max(
          VIZ_PHI_EDGE_MARGIN,
          Math.min(vw - VIZ_PHI_PET_SIZE - VIZ_PHI_EDGE_MARGIN, wr.right - VIZ_PHI_PET_SIZE - VIZ_PHI_EDGE_MARGIN)
        );
        const py = Math.max(
          VIZ_PHI_EDGE_MARGIN,
          Math.min(vh - VIZ_PHI_PET_SIZE - VIZ_PHI_EDGE_MARGIN, wr.top - VIZ_PHI_PET_SIZE - VIZ_PHI_EDGE_MARGIN)
        );
        petPos = vizPhiClampPlacement(px, py, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, VIZ_PHI_EDGE_MARGIN);
        mount.pos = petPos;
      }
    }
    _vizPhiApplyPetPos(mount, petPos);
    return;
  }
  _vizPhiApplyPetPos(mount, petPos);
  _vizPhiApplyPanelPos(mount, petPos, collapsed);
}

function _vizPhiSchedulePlace() {
  if (_vizPhiPlaceTimer) return;
  _vizPhiPlaceTimer = setTimeout(() => {
    _vizPhiPlaceTimer = 0;
    _vizPhiMounts.forEach(_vizPhiPlaceMount);
  }, 80);
}

// ===== 扫描 / 挂载 / 卸载 =====
function _vizPhiCollectAnchors() {
  const anchors = [];
  if (typeof document === 'undefined' || !document.querySelectorAll) return anchors;
  const cards = document.querySelectorAll('.viz-card');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card.id) continue;
    if (card.closest && card.closest('.graph-node-fs-offscreen')) continue;
    const scope = (card.closest && card.closest('.graph-node-fs-overlay')) ? 'nodefs' : 'card';
    if (scope === 'card' && !_vizPhiCardScopeAllowed()) continue;
    anchors.push({ vizId: card.id, scope, card, iframe: card.querySelector('.viz-iframe'), rectEl: card });
  }
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (overlay && overlay.classList.contains('active')) {
    const vizId = overlay.dataset ? String(overlay.dataset.vizId || '') : '';
    if (vizId) {
      const iframe = document.getElementById('vizFullscreenIframe');
      anchors.push({ vizId, scope: 'fullscreen', card: null, iframe, rectEl: iframe || overlay });
    }
  }
  return anchors;
}

function vizPhiSyncMounts() {
  if (typeof document === 'undefined' || !document.body) return;
  const anchors = _vizPhiCollectAnchors();
  const alive = new Set();
  anchors.forEach((anchor) => {
    const mount = _vizPhiEnsureMount(anchor);
    if (mount) alive.add(mount.key);
  });
  _vizPhiMounts.forEach((mount) => {
    if (alive.has(mount.key)) return;
    _vizPhiDestroyMount(mount);
  });
  _vizPhiMounts.forEach((mount) => _vizPhiPlaceMount(mount));
}

function _vizPhiScheduleSync() {
  if (_vizPhiSyncTimer) return;
  _vizPhiSyncTimer = setTimeout(() => {
    _vizPhiSyncTimer = 0;
    vizPhiSyncMounts();
  }, 0);
}

// render.js 的 _initVizIframes 在每次插入卡片后调用：立即挂载这批卡片里的 Φ，
// 不用等 MutationObserver 的下一帧。
function vizPhiMountWithin(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return;
  const cards = container.querySelectorAll('.viz-card');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card.id) continue;
    if (card.closest && card.closest('.graph-node-fs-offscreen')) continue;
    const scope = (card.closest && card.closest('.graph-node-fs-overlay')) ? 'nodefs' : 'card';
    if (scope === 'card' && !_vizPhiCardScopeAllowed()) continue;
    _vizPhiEnsureMount({ vizId: card.id, scope, card, iframe: card.querySelector('.viz-iframe'), rectEl: card });
  }
  _vizPhiScheduleSync();
}

function _vizPhiObserve() {
  if (_vizPhiObserver || typeof MutationObserver !== 'function') return;
  if (typeof document === 'undefined' || !document.body) return;
  try {
    _vizPhiObserver = new MutationObserver(() => _vizPhiScheduleSync());
    _vizPhiObserver.observe(document.body, { childList: true, subtree: true });
  } catch (e) { _vizPhiObserver = null; }
}

// ===== 面板渲染（同一 state 的每个场景各渲染一份；消息/标签/错误共用） =====
function _vizPhiRenderAll(st) {
  if (!st) return;
  _vizPhiMountsOf(st.vizId).forEach((mount) => _vizPhiRenderMount(mount, st));
}

function _vizPhiRenderMount(mount, st) {
  if (!mount || !st) return;
  _vizPhiRenderMessages(mount, st);
  _vizPhiRenderChips(mount, st);
  _vizPhiRenderShots(mount, st);
  _vizPhiRenderErrors(mount, st);
  _vizPhiRenderComposer(mount, st);
  _vizPhiSetPetMode(st, st.petMode || 'idle');
  // 空态收起后窗口会随消息长高：重排后重新夹紧位置，别让底边跑出视口。
  _vizPhiSchedulePlace();
}

function _vizPhiRenderMessages(mount, st) {
  const list = mount.msgs;
  if (!list) return;
  list.hidden = false;
  list.innerHTML = '';
  if (!st.messages.length) {
    // 空态不写说明段（AGENTS.md UI 文案口径）：没消息就把消息区收起来，
    // 只靠 placeholder 承担引导，窗口保持紧凑。
    list.hidden = true;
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
    if (msg.role === 'user' && Array.isArray(msg.shots) && msg.shots.length) {
      const tags = document.createElement('div');
      tags.className = 'viz-phi-msg-chips';
      const tag = document.createElement('span');
      tag.className = 'viz-phi-msg-chip viz-phi-msg-shot';
      tag.textContent = '截图 ×' + msg.shots.length;
      tags.appendChild(tag);
      row.appendChild(tags);
    }
    list.appendChild(row);
  });
  list.scrollTop = list.scrollHeight;
}

function _vizPhiUpdateStreaming(st, msg) {
  _vizPhiMountsOf(st.vizId).forEach((mount) => {
    if (!mount.msgs) return;
    const rows = mount.msgs.querySelectorAll('.viz-phi-msg.assistant');
    const row = rows.length ? rows[rows.length - 1] : null;
    if (!row) { _vizPhiRenderMessages(mount, st); return; }
    const text = row.querySelector('.viz-phi-msg-text');
    if (text) text.textContent = String(msg.text || '');
    mount.msgs.scrollTop = mount.msgs.scrollHeight;
  });
}

function _vizPhiRenderChips(mount, st) {
  const wrap = mount.chips;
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
    main.title = chip.selector + (chip.alive === false ? '（已不存在）' : '');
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

function _vizPhiRenderShots(mount, st) {
  const wrap = mount && mount.shots;
  if (!wrap) return;
  const list = Array.isArray(st.attachments) ? st.attachments : [];
  wrap.innerHTML = '';
  wrap.hidden = !list.length;
  list.forEach((shot, idx) => {
    const item = document.createElement('div');
    item.className = 'viz-phi-shot-item';
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'viz-phi-shot-thumb';
    thumb.dataset.idx = String(idx);
    thumb.title = '重新标注';
    const img = document.createElement('img');
    img.src = shot.dataUrl;
    img.alt = '截图附件';
    img.loading = 'lazy';
    thumb.appendChild(img);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'viz-phi-shot-x';
    x.dataset.idx = String(idx);
    x.title = '移除截图';
    x.setAttribute('aria-label', '移除截图');
    x.textContent = '×';
    item.appendChild(thumb);
    item.appendChild(x);
    wrap.appendChild(item);
  });
}

function _vizPhiRenderErrors(mount, st) {
  const banner = mount.errorBanner;
  const bannerText = mount.errorText;
  const list = mount.errorList;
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

function _vizPhiGrowInput(input) {
  if (!input) return;
  input.style.height = 'auto';
  const max = 96;
  input.style.height = Math.min(input.scrollHeight, max) + 'px';
  input.style.overflowY = input.scrollHeight > max ? 'auto' : 'hidden';
}

function _vizPhiRenderComposer(mount, st) {
  if (!mount) return;
  if (mount.send) mount.send.disabled = st.pending;
  if (mount.stop) mount.stop.hidden = !st.pending;
  if (mount.undo) mount.undo.hidden = st.pending || !st.undoStack.length;
  if (mount.input) mount.input.disabled = st.pending;
  if (mount.pick) mount.pick.classList.toggle('active', !!st.selectOn);
  if (mount.shotBtn) {
    mount.shotBtn.disabled = st.pending || st.shotPending;
    mount.shotBtn.classList.toggle('busy', !!st.shotPending);
    mount.shotBtn.title = st.shotPending ? '正在截图…' : '截图';
    mount.shotBtn.setAttribute('aria-label', mount.shotBtn.title);
  }
}

function _vizPhiToggleErrorList(mount) {
  if (!mount || !mount.errorList) return;
  mount.errorList.hidden = !mount.errorList.hidden;
}

// ===== 元素选择 =====
function _vizPhiActiveOrFirst(st) {
  if (_vizPhiActiveMount && _vizPhiActiveMount.vizId === st.vizId) return _vizPhiActiveMount;
  const list = _vizPhiMountsOf(st.vizId);
  return list.length ? list[0] : null;
}

function _vizPhiStartPick(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const ctx = _vizPhiResolveMount(mount);
  if (!ctx || !ctx.iframe) {
    if (typeof showToast === 'function') showToast('可视化还没加载好，稍后再试');
    return;
  }
  _vizPhiActiveMount = mount;
  st.selectOn = true;
  _vizPhiPostMount(mount, { op: 'select', on: true });
  _vizPhiRenderAll(st);
}

function _vizPhiStopPick(st, notifyBridge) {
  if (!st) return;
  const was = st.selectOn;
  st.selectOn = false;
  if (notifyBridge !== false && was) {
    _vizPhiMountsOf(st.vizId).forEach((mount) => _vizPhiPostMount(mount, { op: 'select', on: false }));
  }
  _vizPhiRenderAll(st);
}

function _vizPhiTogglePick(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (st.selectOn) _vizPhiStopPick(st, true);
  else _vizPhiStartPick(mount);
}

function _vizPhiHighlightChip(mount, idx) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const chip = st.chips[idx];
  if (!chip) return;
  _vizPhiPostMount(mount, { op: 'highlight', selector: chip.selector, scroll: true });
}

function _vizPhiRemoveChip(mount, idx) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (!Number.isFinite(idx)) return;
  st.chips.splice(idx, 1);
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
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

// ===== 截图 + 标注（第 4 期）=====
// 自动截图：父侧发 `{op:'shot'}`，桥内 SnapDOM 栅格化后回传 dataURL；
// 编辑用 Painterro（父页面按需注入 classic 脚本 + CSS），保存后变成附图缩略图。
// 自动截图不可用时（CSP/组件加载失败）仍可直接 Ctrl+V 粘贴截图，走同一个编辑器。
let _vizPhiPtroState = 'idle';      // idle | loading | ready
let _vizPhiPtroWaiters = [];
let _vizPhiEditor = null;            // 同一时刻只开一个标注窗

function _vizPhiShotFromRaw(raw) {
  if (!raw) return null;
  const dataUrl = String(raw.dataUrl || '');
  if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(dataUrl)) return null;
  if (dataUrl.length > VIZ_PHI_SHOT_DATAURL_MAX) return null;
  return {
    id: 'shot_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    dataUrl,
    width: Math.max(0, Math.round(Number(raw.width) || 0)),
    height: Math.max(0, Math.round(Number(raw.height) || 0)),
    source: raw.source === 'paste' ? 'paste' : 'auto',
    at: Number(raw.at) || Date.now(),
  };
}

function _vizPhiAddShot(st, raw, replaceIdx) {
  const shot = _vizPhiShotFromRaw(raw);
  if (!shot || !st) return null;
  const idx = Number(replaceIdx);
  if (Number.isInteger(idx) && idx >= 0 && st.attachments[idx]) {
    st.attachments[idx] = shot;
  } else {
    st.attachments.push(shot);
    while (st.attachments.length > VIZ_PHI_MAX_SHOTS) st.attachments.shift();
  }
  _vizPhiRenderAll(st);
  return shot;
}

function _vizPhiRemoveShot(mount, idx) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (!Number.isFinite(idx)) return;
  st.attachments.splice(idx, 1);
  _vizPhiRenderAll(st);
}

function _vizPhiRestoreShots(st, shots) {
  if (!st || !Array.isArray(shots) || !shots.length) return;
  if (st.attachments.length) return;
  st.attachments = shots.slice(0, VIZ_PHI_MAX_SHOTS);
  _vizPhiRenderAll(st);
}

function _vizPhiRequestShot(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (st.pending) return;
  const ctx = _vizPhiResolveMount(mount);
  if (!ctx || !ctx.iframe) {
    if (typeof showToast === 'function') showToast('可视化还没加载好，稍后再试');
    return;
  }
  if (st.shotPending) {
    if (typeof showToast === 'function') showToast('正在截图…');
    return;
  }
  _vizPhiActiveMount = mount;
  st.shotPending = true;
  _vizPhiRenderAll(st);
  const ok = _vizPhiPostMount(mount, { op: 'shot' });
  if (!ok) {
    st.shotPending = false;
    _vizPhiRenderAll(st);
    if (typeof showToast === 'function') showToast('可视化还没加载好，稍后再试');
    return;
  }
  window.clearTimeout(st.shotTimer);
  st.shotTimer = window.setTimeout(() => {
    if (!st.shotPending) return;
    st.shotPending = false;
    _vizPhiRenderAll(st);
    _vizPhiAssistantNotice(st, '截图超时。可以直接按 Ctrl+V 把截图粘贴到对话窗，再标注发送。', 'notice');
  }, 20000);
}

function _vizPhiEditShot(mount, idx) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const shot = st.attachments[idx];
  if (!shot) return;
  _vizPhiOpenEditor(mount, shot, idx);
}

function _vizPhiPasteShot(mount, ev) {
  const cd = ev && ev.clipboardData;
  if (!cd) return;
  let file = null;
  const items = cd.items || [];
  for (let i = 0; i < items.length; i++) {
    if (items[i] && /^image\//i.test(String(items[i].type || ''))) {
      try { file = items[i].getAsFile(); } catch (e) { file = null; }
      if (file) break;
    }
  }
  if (!file) return;
  ev.preventDefault();
  _vizPhiShotFromFile(file).then((raw) => {
    if (!raw) {
      if (typeof showToast === 'function') showToast('这张剪贴板图片读不出来，换一张试试');
      return;
    }
    const shot = _vizPhiShotFromRaw(raw);
    if (!shot) {
      if (typeof showToast === 'function') showToast('这张图片太大，换一张小一点的');
      return;
    }
    _vizPhiOpenEditor(mount, shot, -1);
  });
}

async function _vizPhiShotFromFile(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const box = vizPhiFitShot(bitmap.width, bitmap.height, VIZ_PHI_SHOT_MAX_EDGE);
    const canvas = document.createElement('canvas');
    canvas.width = box.w;
    canvas.height = box.h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, box.w, box.h);
    ctx.drawImage(bitmap, 0, 0, box.w, box.h);
    bitmap.close();
    return {
      dataUrl: canvas.toDataURL('image/jpeg', VIZ_PHI_SHOT_QUALITY),
      width: box.w,
      height: box.h,
      source: 'paste',
    };
  } catch (e) {
    return null;
  }
}

function _vizPhiEnsurePainterro(next, fail) {
  if (typeof window !== 'undefined' && typeof window.Painterro === 'function') { next(); return; }
  _vizPhiPtroWaiters.push({ next, fail });
  if (_vizPhiPtroState !== 'idle') return;
  _vizPhiPtroState = 'loading';
  const addCss = (href) => {
    if (document.querySelector('link[href="' + href + '"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  };
  addCss('/vendor/painterro/css/styles.css');
  addCss('/vendor/painterro/css/icons/ptroiconfont.css');
  const script = document.createElement('script');
  script.src = '/vendor/painterro/painterro.min.js';
  const flush = (err) => {
    const waiters = _vizPhiPtroWaiters.slice();
    _vizPhiPtroWaiters = [];
    _vizPhiPtroState = err ? 'idle' : 'ready';
    waiters.forEach((item) => {
      try { if (err) item.fail(err); else item.next(); } catch (e) { /* 单个回调失败不连带 */ }
    });
  };
  script.onload = () => flush(null);
  script.onerror = () => flush(new Error('标注组件加载失败'));
  document.head.appendChild(script);
}

function _vizPhiCloseEditor() {
  const ed = _vizPhiEditor;
  if (!ed) return;
  _vizPhiEditor = null;
  try { if (ed.ptro && typeof ed.ptro.hide === 'function') ed.ptro.hide(); } catch (e) { /* 已收 */ }
  try { if (ed.overlay && ed.overlay.parentNode) ed.overlay.parentNode.removeChild(ed.overlay); } catch (e) { /* 已移 */ }
  if (ed.onKey) document.removeEventListener('keydown', ed.onKey, true);
}

function _vizPhiOpenEditor(mount, shot, replaceIdx) {
  if (!mount || !shot) return;
  const st = _vizPhiState(mount.vizId);
  _vizPhiActiveMount = mount;
  _vizPhiCloseEditor();
  const overlay = document.createElement('div');
  overlay.className = 'viz-phi-annot-overlay';
  overlay.innerHTML = ''
    + '<div class="viz-phi-annot-window" role="dialog" aria-label="截图标注">'
    + '<div class="viz-phi-annot-head">'
    + '<span class="viz-phi-annot-title">截图标注</span>'
    + '<span class="viz-phi-annot-hint">画框 / 箭头 / 文字后点右上保存</span>'
    + '<button type="button" class="viz-phi-annot-cancel">取消</button>'
    + '</div>'
    + '<div class="viz-phi-annot-host"></div>'
    + '</div>';
  document.body.appendChild(overlay);
  const host = overlay.querySelector('.viz-phi-annot-host');
  host.id = 'vizPhiAnnotHost_' + Date.now().toString(36);
  const onKey = (ev) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    _vizPhiCloseEditor();
  };
  document.addEventListener('keydown', onKey, true);
  overlay.querySelector('.viz-phi-annot-cancel').addEventListener('click', () => _vizPhiCloseEditor());
  const ed = { overlay, host, ptro: null, onKey };
  _vizPhiEditor = ed;
  _vizPhiEnsurePainterro(() => {
    if (_vizPhiEditor !== ed) return;
    let ptro = null;
    try {
      ptro = window.Painterro({
        id: host.id,
        hiddenTools: VIZ_PHI_PAINTERRO_HIDDEN,
        defaultTool: 'rect',
        saveHandler: (image, done) => {
          let dataUrl = '';
          try { dataUrl = image.asDataURL('image/jpeg', VIZ_PHI_SHOT_QUALITY); } catch (e) { dataUrl = ''; }
          try { done(true); } catch (e) { /* 关闭失败也要收尾 */ }
          // 不能在这里同步移除标注窗：saveHandler 还在 Painterro 的 save 工具栈上，
          // 它随后会 closeActiveTool + setActiveTool(defaultTool) 回切到 rect，并往
          // 工具条里重新绑控件；DOM 先被删掉就会 getElementById 拿到 null
          // （第 4 期真机踩到：TypeError: Cannot set properties of null (setting 'onclick')）。
          // 延到下一轮事件循环再收，done(true) 已经把编辑器隐藏了。
          window.setTimeout(() => { if (_vizPhiEditor === ed) _vizPhiCloseEditor(); }, 0);
          if (!dataUrl) {
            _vizPhiAssistantNotice(st, '标注图导出失败，请重试。', 'notice');
            return;
          }
          _vizPhiAddShot(st, {
            dataUrl,
            width: shot.width,
            height: shot.height,
            source: shot.source,
          }, replaceIdx);
        },
      });
    } catch (e) {
      ptro = null;
    }
    if (!ptro) {
      if (_vizPhiEditor === ed) _vizPhiCloseEditor();
      _vizPhiAssistantNotice(st, '标注组件启动失败，可以直接把截图粘贴到对话窗再试。', 'notice');
      return;
    }
    ed.ptro = ptro;
    try { ptro.show(String(shot.dataUrl)); } catch (e) { _vizPhiCloseEditor(); }
  }, (err) => {
    if (_vizPhiEditor === ed) _vizPhiCloseEditor();
    _vizPhiAssistantNotice(st, '截图标注组件加载失败（' + vizPhiClamp((err && err.message) || err, 120)
      + '），可以直接按 Ctrl+V 把截图粘贴到对话窗。', 'notice');
  });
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
  _vizPhiRenderAll(st);
  if (!st.pending) _vizPhiSetPetMode(st, 'error');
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
  let mount = _vizPhiFindMountByIframe(iframe);
  if (!mount) mount = _vizPhiEnsureMount(ctx);
  if (mount) {
    mount.iframe = iframe;
    mount.card = ctx.card || null;
    mount.rectEl = ctx.rectEl || null;
  }
  if (d.op === 'ready') {
    st.ready = true;
    if (mount) _vizPhiPostMount(mount, { op: 'get-errors' });
    if (st.selectOn && mount) _vizPhiPostMount(mount, { op: 'select', on: true });
    if (st.chips.length && mount) {
      _vizPhiPostMount(mount, { op: 'restore-highlights', selectors: st.chips.map((c) => c.selector) });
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
  if (d.op === 'select-state') {
    st.selectOn = !!d.on;
    _vizPhiRenderAll(st);
    return;
  }
  if (d.op === 'picked') {
    if (!_vizPhiAddChip(st, d.element)) return;
    st.selectOn = false;
    if (!mount) mount = _vizPhiEnsureMount(ctx);
    if (mount) {
      _vizPhiActiveMount = mount;
      _vizPhiRenderAll(st);
      if (mount.input) mount.input.focus();
    }
    return;
  }
  if (d.op === 'shot') {
    window.clearTimeout(st.shotTimer);
    st.shotPending = false;
    const shot = _vizPhiShotFromRaw(d.shot);
    if (!shot) {
      _vizPhiRenderAll(st);
      _vizPhiAssistantNotice(st, '截图返回的数据无效。可以直接按 Ctrl+V 把截图粘贴到对话窗。', 'notice');
      return;
    }
    _vizPhiRenderAll(st);
    const target = mount || (_vizPhiActiveMount && _vizPhiActiveMount.vizId === st.vizId ? _vizPhiActiveMount : null)
      || _vizPhiMountsOf(st.vizId)[0];
    if (!target) {
      _vizPhiAssistantNotice(st, '截图已生成，但对话窗已关闭；请重新打开这张卡再试。', 'notice');
      return;
    }
    // 截图回来时正在答疑/改图：不再弹标注窗打断流式输出，先列为附件（点缩略图可再标注）。
    if (st.pending) {
      _vizPhiAddShot(st, shot, -1);
      _vizPhiAssistantNotice(st, '截图已附加，可点缩略图再标注。', 'notice');
      return;
    }
    _vizPhiOpenEditor(target, shot, -1);
    return;
  }
  if (d.op === 'shot-error') {
    window.clearTimeout(st.shotTimer);
    st.shotPending = false;
    _vizPhiRenderAll(st);
    _vizPhiAssistantNotice(st, '自动截图失败（' + vizPhiClamp(d.message, 120)
      + '）。可以直接按 Ctrl+V 把截图粘贴到对话窗，再标注发送。', 'notice');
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
      _vizPhiRenderAll(st);
    }
  }
}
window.addEventListener('message', _vizPhiOnMessage);
// 新标签页改图写回（第 3 期）：预览页 postMessage 过来，主页面写回归属消息。
window.addEventListener('message', _vizPhiOnExternalWriteBack);

// ===== 答疑 / 意图 =====
function _vizPhiUserMessage(st, text, kind, shots) {
  const chips = st.chips.map((c) => ({ tagName: c.tagName, text: c.text, selector: c.selector, alive: c.alive }));
  return {
    role: 'user',
    text: String(text || ''),
    chips,
    shots: vizPhiShotMeta(shots),
    kind: kind || 'qa',
    at: Date.now(),
  };
}

function _vizPhiAssistantNotice(st, text, kind) {
  st.messages.push({ role: 'assistant', text: String(text || ''), kind: kind || 'notice', at: Date.now() });
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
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

function _vizPhiFixSystem() {
  return '你是 PhyMathia 的交互式可视化改图助手。用户看着一张 AI 生成的 HTML 交互页面，要求你修改它。'
    + '你会收到当前完整源码、用户在图上点选的元素标签（选择器 / HTML 摘要 / 可见文本 / 位置）和修改要求。'
    + '硬性规则：① 先按选择器与 HTML 摘要精确定位目标组件，不要靠位置猜、不要改到别的元素；'
    + '② 只改与要求相关的部分，其余结构、样式、脚本原样保留；'
    + '③ 必须输出完整、可独立运行的 HTML 页面（从 <!DOCTYPE html> 到 </html>），整页包在一个 ```html 代码块里；'
    + '④ 不要输出解释、diff、省略号或占位符——不能被截断；'
    + '⑤ 不要引入任何外部 CDN 资源，公式与图表继续用页面现有机制。';
}

async function _vizPhiSubmit(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (st.pending) return;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('在可视化助手里提问');
    return;
  }
  const text = mount.input ? String(mount.input.value || '').trim() : '';
  if (!text) return;
  if (mount.input) {
    mount.input.value = '';
    _vizPhiGrowInput(mount.input);
  }
  const shots = st.attachments.slice(0, VIZ_PHI_MAX_SHOTS);
  st.attachments = [];
  st.messages.push(_vizPhiUserMessage(st, text, 'qa', shots));
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, text, shots);
}

// 意图分发：fix → 严格 html 槽改图；qa → agent 槽答疑。截图附件由 run 下传给两条链。
// opts.forceQa（划词追问）：跳过意图规则与分类调用，固定走答疑链——引文里出现
// 「颜色/位置/调整」等词不该把一次提问变成改图指令。
async function _vizPhiRun(st, text, shots, opts) {
  if (!st || st.pending) return;
  st.pending = true;
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let intent = (opts && opts.forceQa) ? 'qa' : vizPhiIntent(text);
    if (!intent) intent = await _vizPhiClassifyIntent(text);
    if (intent === 'fix') {
      await _vizPhiFix(st, text, shots);
      return;
    }
    let model = null;
    try { model = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('agent') : null; } catch (e) { model = null; }
    if (!model) {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '未配置主模型，请先在模型设置中配置后再问。', 'notice');
      return;
    }
    await _vizPhiAnswer(st, model, text, shots);
  } finally {
    st.pending = false;
    st.abort = null;
    if (st.petMode === 'working') _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    _vizPhiRenderAll(st);
  }
}

// ===== 划词追问（2026-12-16）=====
// viz iframe 划词浮条「追问」→ 问本处常驻可视化 Φ（可视化全屏/预览页；主页面卡片
// 2026-12-16 用户拍板不再提供划词），不再生成主画布追问分支。返回
// 'ok' | 'busy' | 'readonly' | 'unavailable'：
//   - 'unavailable'：助手未就绪（或旧调用方传入卡片作用域），由宿主提示不可用；
//   - 'busy'：这只 Φ 正在回答上一条，不排队不丢弃，由宿主提示稍候。
// 只走答疑链（forceQa），不改图；消息正文就是宿主拼好的「问句 + 【聚焦选段】」。
function _vizPhiAskSelection(iframe, text) {
  const q = String(text || '').trim();
  if (!q) return 'unavailable';
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('在可视化助手里提问');
    return 'readonly';
  }
  const ctx = _vizPhiContextForIframe(iframe);
  if (!ctx || !ctx.vizId) return 'unavailable';
  if (ctx.scope === 'card' && !_vizPhiCardScopeAllowed()) return 'unavailable';
  const st = _vizPhiState(ctx.vizId);
  if (st.pending) return 'busy';
  const mount = _vizPhiEnsureMount(ctx);
  if (!mount) return 'unavailable';
  mount.iframe = iframe;
  const ui = _vizPhiUiSlot(st, ctx.scope);
  if (ui.collapsed) {
    ui.collapsed = false;
    _vizPhiSaveState(st);
    _vizPhiApplyCollapse(mount, ui);
    _vizPhiPlaceMount(mount);
  }
  _vizPhiActiveMount = mount;
  st.messages.push(_vizPhiUserMessage(st, q, 'qa', []));
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  _vizPhiRun(st, q, [], { forceQa: true });
  return 'ok';
}

// 错误卡「帮我修」直通车：等于发一句“修一下这些报错”。
async function _vizPhiAskFix(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (st.pending || !st.errors.length) return;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('让 Φ 修可视化报错');
    return;
  }
  st.messages.push(_vizPhiUserMessage(st, '帮我修一下这些报错', 'fix', st.attachments));
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  const shots = st.attachments.slice(0, VIZ_PHI_MAX_SHOTS);
  st.attachments = [];
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, '修一下页面里的运行错误，让页面恢复正常显示与交互。', shots);
}

// 内容单级改图：只让模型返回一张新的 <viz-spec> JSON，不重写整页 HTML。
// 严格仍用 html 槽（用户 2026-12-12 拍板，不回落 agent/主模型）。
async function _vizPhiFixSpec(st, specMeta, instruction, shots) {
  let htmlModel = null;
  try { htmlModel = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('html') : null; } catch (e) { htmlModel = null; }
  if (!htmlModel) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '改图严格只用 html 槽模型，但你还没配置它；请到模型设置里给 html 槽选一个模型（不会回落到主模型）。', 'notice');
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const specJson = JSON.stringify(specMeta.spec || {});
  if (specJson.length > VIZ_PHI_MAX_SPEC) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '这张图的内容单太长（' + specJson.length + ' 字符，上限 ' + VIZ_PHI_MAX_SPEC
      + '），没法整体返回；请在卡片里直接改代码，或让我只答疑。', 'notice');
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const msg = { role: 'assistant', text: '正在改内容单…', kind: 'fix', at: Date.now(), streaming: true };
  st.messages.push(msg);
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiRenderAll(st);
  st.abort = (typeof AbortController === 'function') ? new AbortController() : null;
  const signal = st.abort ? st.abort.signal : undefined;
  let lastPaint = 0;
  try {
    let parsed = null;
    let lastErrors = [];
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const retryHint = attempt
        ? '\n\n上一次返回的内容单没有通过校验：' + (lastErrors.length ? lastErrors.join('；') : '不是完整 JSON')
          + '。这次只返回一个 ```json 代码块，内容是完整 JSON 对象，不要输出解释。'
        : '';
      const context = vizPhiBuildSpecFixContext(specMeta.spec, st.chips, String(instruction || '') + retryHint, specMeta.fieldMap, st.errors);
      const images = vizPhiShotDataUrls(shots);
      const payload = {
        messages: [
          { role: 'system', content: _vizPhiSpecSystem() },
          { role: 'user', content: context },
        ],
        stream: true,
        session_bucket: 'phymathia-viz-phi',
        thinking: (typeof getSlotThinkingForRole === 'function') ? getSlotThinkingForRole('html') : undefined,
      };
      if (images.length) payload.images = images;
      const resp = await proxyChatWithModel(htmlModel, payload, signal);
      const reply = await _vizPhiCollectStream(resp, (partial) => {
        msg.text = '正在改内容单…（已接收 ' + String(partial || '').length + ' 字符）';
        const now = Date.now();
        if (now - lastPaint >= VIZ_PHI_STREAM_PAINT_MS) {
          lastPaint = now;
          _vizPhiUpdateStreaming(st, msg);
        }
      }, signal);
      const got = vizPhiExtractSpecReply(reply);
      if (got.ok) parsed = got;
      else lastErrors = got.errors || [];
    }
    if (!parsed) throw new Error('模型没有返回合法内容单');
    const result = await vizPhiApplySpec(st, specMeta, parsed.spec);
    msg.streaming = false;
    if (!result || !result.ok) {
      msg.kind = 'error';
      msg.text = vizPhiWriteBackErrorText(result && result.reason);
      _vizPhiSetPetMode(st, 'error');
      return;
    }
    while (st.undoStack.length >= VIZ_PHI_MAX_UNDO) st.undoStack.shift();
    st.undoStack.push({ kind: 'spec', spec: specMeta.spec, raw: specMeta.raw, at: Date.now() });
    msg.kind = 'fix';
    const fixNote = parsed.changes && parsed.changes.length
      ? '（自动校正 ' + parsed.changes.length + ' 处）' : '';
    msg.text = (result.note ? String(result.note) + '\n\n' : '')
      + '已改好内容单' + fixNote + '，参数/标注/文案已更新。颜色、字体、布局请在主题里切换，内容单不管这些。';
    _vizPhiCelebrate(st);
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.text = '（已停止）内容单没有写回。';
    } else {
      msg.kind = 'error';
      msg.text = '改内容单失败：' + vizPhiClamp((err && (err.message || err)) || '未知错误', 300);
      _vizPhiSetPetMode(st, 'error');
      _vizPhiRestoreShots(st, shots);
    }
  }
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

// 改图：严格只用 html 槽（用户 2026-12-12 拍板，不回落 agent/主模型）。
async function _vizPhiFix(st, instruction, shots) {
  // 第 3 步：模板卡先走内容单级改图。外观级请求不归内容单，直接引导主题切换。
  const specMeta = vizPhiSpecForViz(st.vizId);
  if (specMeta) {
    if (vizPhiLooksAppearanceOnly(instruction)) {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '颜色、字体、布局由主题统一控制，模板不支持逐图改；请到设置里切换主题。我可以改参数、读数、标注和文案。', 'notice');
      _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
      return;
    }
    await _vizPhiFixSpec(st, specMeta, instruction, shots);
    return;
  }
  let htmlModel = null;
  try { htmlModel = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('html') : null; } catch (e) { htmlModel = null; }
  if (!htmlModel) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '改图严格只用 html 槽模型，但你还没配置它；请到模型设置里给 html 槽选一个模型（不会回落到主模型）。', 'notice');
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const html = vizPhiHtmlForViz(st.vizId);
  if (!html) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '取不到这张可视化的源码（可能来自节点手动改动），这次没法改。', 'notice');
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  if (html.length > VIZ_PHI_MAX_FIX_HTML) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '这张图源码太长（' + html.length + ' 字符，上限 ' + VIZ_PHI_MAX_FIX_HTML
      + '），模型无法整体返回；请在卡片里直接改代码，或让我只答疑。', 'notice');
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const msg = { role: 'assistant', text: '正在改图…', kind: 'fix', at: Date.now(), streaming: true };
  st.messages.push(msg);
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiRenderAll(st);
  st.abort = (typeof AbortController === 'function') ? new AbortController() : null;
  const signal = st.abort ? st.abort.signal : undefined;
  let lastPaint = 0;
  try {
    let newHtml = '';
    for (let attempt = 0; attempt < 2 && !newHtml; attempt++) {
      const retryHint = attempt
        ? '\n\n上一次没有返回完整 HTML 页面。这次必须从 <!DOCTYPE html> 开始，到 </html> 结束，整页放在一个 ```html 代码块里。'
        : '';
      const context = vizPhiBuildFixContext(html, st.chips, String(instruction || '') + retryHint, st.errors, shots);
      const images = vizPhiShotDataUrls(shots);
      const payload = {
        messages: [
          { role: 'system', content: _vizPhiFixSystem() },
          { role: 'user', content: context },
        ],
        stream: true,
        session_bucket: 'phymathia-viz-phi',
        thinking: (typeof getSlotThinkingForRole === 'function') ? getSlotThinkingForRole('html') : undefined,
      };
      if (images.length) payload.images = images;
      const resp = await proxyChatWithModel(htmlModel, payload, signal);
      const reply = await _vizPhiCollectStream(resp, (partial) => {
        msg.text = '正在改图…（已接收 ' + String(partial || '').length + ' 字符）';
        const now = Date.now();
        if (now - lastPaint >= VIZ_PHI_STREAM_PAINT_MS) {
          lastPaint = now;
          _vizPhiUpdateStreaming(st, msg);
        }
      }, signal);
      newHtml = vizPhiExtractFixedHtml(reply);
    }
    if (!newHtml) throw new Error('模型没有返回完整 HTML 页面');
    const result = await vizPhiApplyHtml(st, newHtml);
    msg.streaming = false;
    if (!result || !result.ok) {
      msg.kind = 'error';
      msg.text = vizPhiWriteBackErrorText(result && result.reason);
      _vizPhiSetPetMode(st, 'error');
      return;
    }
    while (st.undoStack.length >= VIZ_PHI_MAX_UNDO) st.undoStack.shift();
    st.undoStack.push({ kind: 'html', html, at: Date.now() });
    msg.kind = 'fix';
    msg.text = (result.note ? String(result.note) + '\n\n' : '')
      + (result.target === 'session' ? '已按你的要求改好，预览已刷新。不满意可以点「撤销」。' : '已按你的要求改好。');
    _vizPhiCelebrate(st);
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.text = '（已停止）改图没有写回。';
    } else {
      msg.kind = 'error';
      msg.text = '改图失败：' + vizPhiClamp((err && (err.message || err)) || '未知错误', 300);
      _vizPhiSetPetMode(st, 'error');
      _vizPhiRestoreShots(st, shots);
    }
  }
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

// 撤销上一次修改：从内存栈弹回上一版并写回。
async function _vizPhiUndo(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (st.pending) return;
  const entry = st.undoStack[st.undoStack.length - 1];
  if (!entry) return;
  st.pending = true;
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let result = null;
    let undoText = '已撤销上一次修改，页面回到上一版。';
    if (entry.kind === 'spec') {
      const current = vizPhiSpecForViz(st.vizId);
      if (!current) {
        _vizPhiAssistantNotice(st, '撤销没写回去：当前页面找不到对应的内容单。', 'error');
        _vizPhiSetPetMode(st, 'error');
        return;
      }
      result = await vizPhiApplySpec(st, current, entry.spec);
      undoText = '已撤销上一次内容单修改，参数/标注/文案回到上一版。';
    } else {
      result = await vizPhiApplyHtml(st, entry.html);
    }
    if (result && result.ok) {
      st.undoStack.pop();
      _vizPhiAssistantNotice(st, undoText, 'notice');
      _vizPhiCelebrate(st);
    } else {
      _vizPhiAssistantNotice(st, '撤销没写回去：' + vizPhiWriteBackErrorText(result && result.reason), 'error');
      _vizPhiSetPetMode(st, 'error');
    }
  } finally {
    st.pending = false;
    if (st.petMode === 'working') _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    _vizPhiRenderAll(st);
  }
}

async function _vizPhiAnswer(st, model, question, shots) {
  const html = vizPhiHtmlForViz(st.vizId);
  const context = vizPhiBuildContext(html, st.chips, question, shots);
  st.abort = (typeof AbortController === 'function') ? new AbortController() : null;
  const signal = st.abort ? st.abort.signal : undefined;
  const msg = { role: 'assistant', text: '', kind: 'qa', at: Date.now(), streaming: true };
  st.messages.push(msg);
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiRenderAll(st);
  let lastPaint = 0;
  try {
    const resp = await proxyChatWithModel(model, (() => {
      const payload = {
        messages: [
          { role: 'system', content: _vizPhiQaSystem() },
          { role: 'user', content: context },
        ],
        stream: true,
        session_bucket: 'phymathia-viz-phi',
        thinking: (typeof getSlotThinkingForRole === 'function') ? getSlotThinkingForRole('agent') : undefined,
      };
      const images = vizPhiShotDataUrls(shots);
      if (images.length) payload.images = images;
      return payload;
    })(), signal);
    const reply = await _vizPhiCollectStream(resp, (partial) => {
      msg.text = partial;
      const now = Date.now();
      if (now - lastPaint >= VIZ_PHI_STREAM_PAINT_MS) {
        lastPaint = now;
        _vizPhiUpdateStreaming(st, msg);
      }
    }, signal);
    msg.text = String(reply || '').trim() || '（模型没有返回内容）';
    msg.streaming = false;
    _vizPhiCelebrate(st);
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.text = (msg.text || '') + '\n\n（已停止）';
    } else {
      msg.kind = 'error';
      msg.text = '回答失败：' + vizPhiClamp((err && (err.message || err)) || '未知错误', 300);
      _vizPhiSetPetMode(st, 'error');
      _vizPhiRestoreShots(st, shots);
    }
  }
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

function _vizPhiStop() {
  if (!_vizPhiActiveMount) return;
  const st = _vizPhiState(_vizPhiActiveMount.vizId);
  if (st.abort) {
    try { st.abort.abort(); } catch (e) { /* 已结束 */ }
  }
}

// ===== 全屏进出钩子（render.js 调用） =====
function vizPhiFullscreenOpened() {
  _vizPhiScheduleSync();
}

// 兼容旧调用点（render.js 关闭全屏时）：停掉点选，随后由同步扫描卸载全屏挂载。
function vizPhiClosePanel() {
  _vizPhiMounts.forEach((mount) => {
    if (mount.scope !== 'fullscreen') return;
    const st = _vizPhiState(mount.vizId);
    if (st.selectOn) _vizPhiStopPick(st, true);
  });
}

// ===== 初始化 =====
function _vizPhiInit() {
  if (_vizPhiInitDone) return;
  _vizPhiInitDone = true;
  _vizPhiObserve();
  vizPhiSyncMounts();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', _vizPhiSchedulePlace);
    window.addEventListener('scroll', _vizPhiSchedulePlace, true);
    window.addEventListener('focus', _vizPhiSchedulePlace);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    // 面板/会话切换只改 class/style、不触发 childList：点一下或切回标签页时重排，
    // 让之前因 rect=0 被 visibility:hidden 的常驻 Φ 有机会重新出现。
    document.addEventListener('click', _vizPhiSchedulePlace, true);
    document.addEventListener('visibilitychange', _vizPhiSchedulePlace);
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      let stopped = false;
      _vizPhiMounts.forEach((mount) => {
        const st = _vizPhiState(mount.vizId);
        if (!st.selectOn) return;
        _vizPhiStopPick(st, true);
        stopped = true;
      });
      if (stopped) ev.preventDefault();
    }, true);
  }
  _vizPhiSchedulePlace();
}

if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _vizPhiInit);
  else setTimeout(_vizPhiInit, 0);
}

// 显式挂 window：render.js 的能力探测与 preview 入口都按 window.* 取。
window.vizPhiSyncMounts = vizPhiSyncMounts;
window.vizPhiMountWithin = vizPhiMountWithin;
window.vizPhiFullscreenOpened = vizPhiFullscreenOpened;
window.vizPhiClosePanel = vizPhiClosePanel;
window.vizPhiAskSelection = _vizPhiAskSelection;

// 2026-12-14：新窗口单实例复用会在这个窗口里换一张可视化。Φ 的会话/元素标签按
// vizId 存（预览页恒为 viz_preview），换图后旧选择器不再属于新页面——清状态、
// 停掉在途请求、重建常驻形象，别让旧对话/标签挂到新图上。
window.vizPhiResetViz = function (vizId) {
  const id = String(vizId || '');
  if (!id) return;
  const st = _vizPhiStates.get(id);
  if (st) {
    try { if (st.abort) st.abort.abort(); } catch (e) { /* 已结束 */ }
  }
  _vizPhiStates.delete(id);
  try { localStorage.removeItem(vizPhiStorageKey(id)); } catch (e) { /* 只读/配额 */ }
  _vizPhiMountsOf(id).forEach((mount) => _vizPhiDestroyMount(mount));
  vizPhiSyncMounts();
};
