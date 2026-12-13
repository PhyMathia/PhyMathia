// ===== Φ 可视化助手（2026-12-13，第 2.5 期：常驻形态） =====
// 每张交互式可视化旁边常驻一只 Φ：形象/动画复用 phi-pet.js（与主页面桌宠同一份），
// 对话窗默认展开，点 Φ 折叠成只剩形象，拖 Φ 移动整个助手，位置按「vizId + 场景」记住。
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
const VIZ_PHI_PET_SIZE = 56;        // 常驻 Φ 形象边长（px），折叠/展开共用
const VIZ_PHI_WIN_W = 340;          // 对话窗默认宽（未测量时的兜底）
const VIZ_PHI_WIN_H = 420;          // 对话窗默认高（未测量时的兜底）
const VIZ_PHI_SCOPES = ['card', 'nodefs', 'fullscreen'];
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
    /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?(?:__pmViz(?:Math|Check|Phi)Booted|phymathia-theme-native)(?:(?!<\/script>)[\s\S])*?<\/script>/gi,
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
      return (_VIZ_MATH_BRIDGE || '') + (_VIZ_THEME_BRIDGE || '') + (_VIZ_CHECK_BRIDGE || '') + _VIZ_PHI_BRIDGE;
    }
  } catch (e) { /* 常量缺席走标记抽取 */ }
  const re = /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?(?:__pmViz(?:Math|Check|Phi)Booted|phymathia-theme-native)(?:(?!<\/script>)[\s\S])*?<\/script>/gi;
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
  if (!d || d.type !== 'phymathia-viz-phi-writeback') return;
  if (typeof window !== 'undefined' && typeof window.vizPhiWriteBack === 'function') return;
  try {
    if (ev.origin && ev.origin !== 'null' && ev.origin !== location.origin) return;
  } catch (e) { return; }
  const html = String(d.html || '');
  if (!html || html.length > 400000) return;
  const res = await vizPhiWriteBackToMessage(d.timestamp, html);
  try {
    if (ev.source && typeof ev.source.postMessage === 'function') {
      ev.source.postMessage({ type: 'phymathia-viz-phi-writeback-ack', ok: !!(res && res.ok), timestamp: d.timestamp }, '*');
    }
  } catch (e) { /* 预览页已关：写回成功就够 */ }
  if (res && res.ok && typeof showToast === 'function') showToast('已在主页面写回可视化修改');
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
    ui[scope] = { x: null, y: null, collapsed: false };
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
  if (!st.ui[key]) st.ui[key] = { x: null, y: null, collapsed: false };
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
    + '<div class="viz-phi-pet" data-viz-phi-pet title="Φ 可视化助手：拖动移动，点击折叠/展开">'
    + _vizPhiPetHtml()
    + '</div>'
    + '<div class="viz-phi-panel" role="dialog" aria-label="Φ 可视化助手">'
    + '<div class="viz-phi-head" data-viz-phi-drag>'
    + '<div class="viz-phi-head-main"><span class="viz-phi-mark" aria-hidden="true">Φ</span><span class="viz-phi-title">可视化助手</span></div>'
    + '<button type="button" class="viz-phi-fold" title="折叠成只剩 Φ" aria-label="折叠">–</button>'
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
    + '<textarea class="viz-phi-input" rows="2" placeholder="问这张图，或让它改点什么…"></textarea>'
    + '<div class="viz-phi-actions">'
    + '<button type="button" class="viz-phi-pick" title="选择元素">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.pointer) || '◎') + '<span>选择元素</span></button>'
    + '<button type="button" class="viz-phi-shot" title="截图并标注">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.camera) || '▣') + '<span>截图</span></button>'
    + '<button type="button" class="viz-phi-undo" hidden title="撤销上一次修改">撤销</button>'
    + '<button type="button" class="viz-phi-stop" hidden>停止</button>'
    + '<button type="button" class="viz-phi-send">发送</button>'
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
    suppressClick: false,
  };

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
  try { if (typeof mount.petDestroy === 'function') mount.petDestroy(); } catch (e) { /* 已销毁 */ }
  try { if (mount.root && mount.root.parentNode) mount.root.parentNode.removeChild(mount.root); } catch (e) { /* 已移除 */ }
  _vizPhiMounts.delete(mount.key);
  if (_vizPhiActiveMount === mount) _vizPhiActiveMount = null;
}

function _vizPhiEnsureMount(anchor) {
  if (!anchor || !anchor.vizId) return null;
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
    const startX = event.clientX;
    const startY = event.clientY;
    const pos = _vizPhiMountPos(mount);
    moved = false;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      _vizPhiSetMountPos(mount, pos.x + dx, pos.y + dy, false);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (moved) _vizPhiSaveState(_vizPhiState(mount.vizId));
      // 点击（没拖动）＝折叠/展开。放在 pointerup 而不是 click：pointerdown 的
      // preventDefault 会抑制随后的兼容 click（真机验证时点 Φ 没反应）。
      else _vizPhiToggleCollapse(mount);
      moved = false;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    window.addEventListener('pointercancel', up);
  });
}

function _vizPhiBindHeadDrag(mount) {
  const head = mount.window && mount.window.querySelector('[data-viz-phi-drag]');
  if (!head) return;
  head.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const pos = _vizPhiMountPos(mount);
    const move = (ev) => {
      _vizPhiSetMountPos(mount, pos.x + (ev.clientX - startX), pos.y + (ev.clientY - startY), false);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      _vizPhiSaveState(_vizPhiState(mount.vizId));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    window.addEventListener('pointercancel', up);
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
    mount.fold.title = collapsed ? '展开对话窗' : '折叠成只剩 Φ';
    mount.fold.setAttribute('aria-label', collapsed ? '展开' : '折叠');
    mount.fold.textContent = collapsed ? '+' : '–';
  }
}

// ===== 位置：默认贴场景右下角；拖过就记绝对坐标（视口内夹紧） =====
function vizPhiClampPlacement(x, y, w, h, vw, vh, margin) {
  const m = Number.isFinite(Number(margin)) ? Number(margin) : 8;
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

function _vizPhiMountPos(mount) {
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  if (mount.pos) return mount.pos;
  if (ui.x != null && ui.y != null) return { x: ui.x, y: ui.y };
  return _vizPhiDefaultPos(mount, ui.collapsed);
}

function _vizPhiDefaultPos(mount, collapsed) {
  const { vw, vh } = _vizPhiViewport();
  const measuredW = mount && mount.window && mount.window.offsetWidth;
  const measuredH = mount && mount.window && mount.window.offsetHeight;
  const w = collapsed ? VIZ_PHI_PET_SIZE : (measuredW || VIZ_PHI_WIN_W);
  const h = collapsed ? VIZ_PHI_PET_SIZE : (measuredH || VIZ_PHI_WIN_H);
  // 默认位置：只有画布卡片（card）贴自己的右下角；节点全屏/可视化全屏是整块版面，
  // 贴视口右下角——否则内容较矮时窗口会被算到顶部，盖住卡片工具栏（第 3 期真机踩到：
  // 全屏里的「新标签页打开」被 .viz-phi-msgs 挡住点不到）。
  const rect = (mount && mount.scope === 'card') ? _vizPhiAnchorRect(mount) : null;
  let x, y;
  if (rect && rect.width > 0) {
    x = rect.right - w - 12;
    y = rect.bottom - h - 12;
  } else {
    x = vw - w - 16;
    y = vh - h - 16;
  }
  return vizPhiClampPlacement(x, y, w, h, vw, vh, 8);
}

function _vizPhiSetMountPos(mount, x, y, persist) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const ui = _vizPhiUiSlot(st, mount.scope);
  const collapsed = !!ui.collapsed;
  const { vw, vh } = _vizPhiViewport();
  const w = collapsed ? VIZ_PHI_PET_SIZE : (mount.window.offsetWidth || VIZ_PHI_WIN_W);
  const h = collapsed ? VIZ_PHI_PET_SIZE : (mount.window.offsetHeight || VIZ_PHI_WIN_H);
  const pos = vizPhiClampPlacement(x, y, w, h, vw, vh, 8);
  ui.x = pos.x;
  ui.y = pos.y;
  mount.pos = pos;
  if (!collapsed && mount.window) {
    // 窄屏对话窗走 CSS 底部浮层：拖动只挪 Φ，不把窗口拽出吸底布局。
    const narrow = (typeof window !== 'undefined' && window.innerWidth <= 720);
    if (!narrow) {
      mount.window.style.left = pos.x + 'px';
      mount.window.style.top = pos.y + 'px';
    }
  }
  const pet = vizPhiClampPlacement(
    collapsed ? pos.x : pos.x + 2,
    collapsed ? pos.y : pos.y + 2,
    VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, 6
  );
  if (mount.petWrap) {
    mount.petWrap.style.left = pet.x + 'px';
    mount.petWrap.style.top = pet.y + 'px';
  }
  if (persist) _vizPhiSaveState(st);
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
  if (narrow) {
    // 窄屏：对话窗走 CSS 底部浮层；拖动过的 Φ 仍按内联坐标走，不被吸回。
    if (mount.window) {
      mount.window.style.left = '';
      mount.window.style.top = '';
    }
    const { vw, vh } = _vizPhiViewport();
    if (ui.x != null && ui.y != null) {
      // 窄屏只保留 Φ 的自定义位置；对话窗固定吸底，不设内联 left/top。
      const pos = vizPhiClampPlacement(ui.x, ui.y, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, 6);
      mount.pos = pos;
      if (mount.petWrap) {
        mount.petWrap.style.left = pos.x + 'px';
        mount.petWrap.style.top = pos.y + 'px';
      }
      return;
    }
    if (!mount.petWrap) return;
    let px = vw - VIZ_PHI_PET_SIZE - 10;
    let py = vh - VIZ_PHI_PET_SIZE - 12;
    if (!collapsed && mount.window && mount.window.getBoundingClientRect) {
      const wr = mount.window.getBoundingClientRect();
      if (wr.height > 0) {
        px = Math.max(8, Math.min(vw - VIZ_PHI_PET_SIZE - 8, wr.right - VIZ_PHI_PET_SIZE - 8));
        py = Math.max(8, wr.top - VIZ_PHI_PET_SIZE - 8);
      }
    }
    const pet = vizPhiClampPlacement(px, py, VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, 6);
    mount.petWrap.style.left = pet.x + 'px';
    mount.petWrap.style.top = pet.y + 'px';
    return;
  }
  const rect = _vizPhiAnchorRect(mount);
  // display:none / 尚未布局的卡片 rect 全 0：这时候不能退到视口右下角，否则隐藏
  // 容器里的旧卡片会在当前页面飘出一只 Φ。等下一次 scroll/resize/sync 再放出来。
  if (rect && (rect.width <= 0 || rect.height <= 0)) {
    mount.root.style.visibility = 'hidden';
    return;
  }
  const custom = ui.x != null && ui.y != null;
  if (!custom && rect) {
    const off = rect.bottom < -40 || rect.top > _vizPhiViewport().vh + 40;
    mount.root.style.visibility = off ? 'hidden' : '';
  } else {
    mount.root.style.visibility = '';
  }
  if (custom) {
    _vizPhiSetMountPos(mount, ui.x, ui.y, false);
  } else if (mount.window) {
    const w = collapsed ? VIZ_PHI_PET_SIZE : (mount.window.offsetWidth || VIZ_PHI_WIN_W);
    const h = collapsed ? VIZ_PHI_PET_SIZE : (mount.window.offsetHeight || VIZ_PHI_WIN_H);
    const { vw, vh } = _vizPhiViewport();
    const base = _vizPhiDefaultPos(mount, collapsed);
    const pos = vizPhiClampPlacement(base.x, base.y, w, h, vw, vh, 8);
    mount.pos = pos;
    if (!collapsed) {
      mount.window.style.left = pos.x + 'px';
      mount.window.style.top = pos.y + 'px';
    } else {
      mount.window.style.left = '';
      mount.window.style.top = '';
    }
    const pet = vizPhiClampPlacement(
      collapsed ? pos.x : pos.x + 2,
      collapsed ? pos.y : pos.y + 2,
      VIZ_PHI_PET_SIZE, VIZ_PHI_PET_SIZE, vw, vh, 6
    );
    if (mount.petWrap) {
      mount.petWrap.style.left = pet.x + 'px';
      mount.petWrap.style.top = pet.y + 'px';
    }
  }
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
}

function _vizPhiRenderMessages(mount, st) {
  const list = mount.msgs;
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
    thumb.title = '点击重新标注这张截图';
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
    mount.shotBtn.title = st.shotPending ? '正在截图…' : '截图并标注';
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
  if (mount.input) mount.input.value = '';
  const shots = st.attachments.slice(0, VIZ_PHI_MAX_SHOTS);
  st.attachments = [];
  st.messages.push(_vizPhiUserMessage(st, text, 'qa', shots));
  while (st.messages.length > VIZ_PHI_MAX_MESSAGES) st.messages.shift();
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, text, shots);
}

// 意图分发：fix → 严格 html 槽改图；qa → agent 槽答疑。截图附件由 run 下传给两条链。
async function _vizPhiRun(st, text, shots) {
  if (!st || st.pending) return;
  st.pending = true;
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let intent = vizPhiIntent(text);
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

// 改图：严格只用 html 槽（用户 2026-12-12 拍板，不回落 agent/主模型）。
async function _vizPhiFix(st, instruction, shots) {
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
    st.undoStack.push({ html, at: Date.now() });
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
    const result = await vizPhiApplyHtml(st, entry.html);
    if (result && result.ok) {
      st.undoStack.pop();
      _vizPhiAssistantNotice(st, '已撤销上一次修改，页面回到上一版。', 'notice');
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
