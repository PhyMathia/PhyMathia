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
// 密码框/高亮框排除），父页面冻结画面、拖框选区后就地画框/箭头/文字，裁剪后变成
// 附图缩略图随消息走现有 images 通道。截图数据只存内存，不落 localStorage。
// 新标签页：写回经 window.vizPhiWriteBack（预览入口实现）→ postMessage 交回主页面。

const VIZ_PHI_MSG_TYPE = 'phymathia-viz-phi';
const VIZ_PHI_CMD_TYPE = 'phymathia-viz-phi-cmd';
// 2026-12-16：答疑源码上限改为压缩/过滤后的 4.8 万字符（原 2 万连 69% 普通卡都
// 装不下；模板卡另走内容单路径，不吃这个上限）。
const VIZ_PHI_MAX_HTML = 48000;
const VIZ_PHI_MAX_CHIPS = 5;        // 一张卡同时挂的元素标签上限
const VIZ_PHI_MAX_MESSAGES = 40;    // 每个会话的消息上限（只留最近）
const VIZ_PHI_MAX_THREADS = 12;     // 每张图最多保留的会话数（超出删最旧的非当前）
const VIZ_PHI_MAX_THREAD_TITLE = 30;    // 会话改名长度上限（与主页面 Φ 会话一致）
const VIZ_PHI_MAX_HISTORY_MSG = 4000;   // 同会话历史里单条助手消息字符上限
const VIZ_PHI_MAX_HISTORY_CHARS = 20000; // 同会话历史总预算（从新到旧累加）
const VIZ_PHI_MAX_FIX_HISTORY_MSG = 1500;   // 改图历史单条字符上限
const VIZ_PHI_MAX_FIX_HISTORY_CHARS = 8000; // 改图历史总预算（精简防噪音）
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
// 2026-12-16：编辑底图走高清 PNG，不再一回来就压到 1600；附件另压一份给模型。
const VIZ_PHI_SHOT_EDIT_MAX_EDGE = 4096;      // 编辑底图长边上限
const VIZ_PHI_SHOT_EDIT_MAX_PIXELS = 16000000; // 编辑底图像素上限（约 16MP）
const VIZ_PHI_SHOT_ATTACH_MAX_EDGE = 2400;    // 普通截图送模型的长边上限
const VIZ_PHI_SHOT_ATTACH_QUALITY = 0.9;      // 送模型 JPEG 质量（自适应降到塞得进 8M）
const VIZ_PHI_SHOT_ATTACH_MAX_WIDTH = 1800;   // 长图附件分段时的宽上限
const VIZ_PHI_SHOT_SEG_MAX_H = 1800;          // 长图单段最大高度
const VIZ_PHI_SHOT_SEG_MIN_H = 640;           // 长图单段最小高度
const VIZ_PHI_SHOT_DATAURL_MAX = 8000000;     // 服务端单图 b64 上限 8M
const VIZ_PHI_SHOT_RAW_MAX = 48000000;        // 内存编辑底图 dataURL 上限（不直接送服务端）
const VIZ_PHI_SHOT_LONG_MAX_PIXELS = 16000000; // 长图拼接像素上限
const VIZ_PHI_SHOT_MAX_IMAGES = 6;            // 服务端一次请求的图片张数上限
const VIZ_PHI_SHOT_LONG_MAX_H = 20000;        // 长图输出最大高度（像素）

const _vizPhiStates = new Map();    // vizId -> state
const _vizPhiMounts = new Map();    // `${scope}:${vizId}` -> mount
let _vizPhiActiveMount = null;      // 最近被点过/聚焦的常驻助手
let _vizPhiSyncTimer = 0;
let _vizPhiPlaceTimer = 0;
let _vizPhiObserver = null;
let _vizPhiInitDone = false;

// 2026-12-16：缓存键按跨刷新稳定的 convKey（= render.js 的 slotKey）编码，
// 旧 phymathia_viz_phi_<vizId> 键不迁移（本来随刷新作废）。
function vizPhiStorageKey(convKey) {
  const prefix = (typeof STORAGE_KEY_VIZ_PHI === 'string') ? STORAGE_KEY_VIZ_PHI : 'phymathia_viz_phi_';
  return prefix + encodeURIComponent(String(convKey || ''));
}

// convKey 解析优先级（2026-12-16）：预览页 provider → 换图显式指定 →
// render.js 的 _vizConvKey（首个归属）→ _vizOwner.convKey → 兜底 vizId
// （无归属场景仍可用，只是不跨刷新）。smoke 与真机都按这条链核对。
const _vizPhiConvOverrides = new Map();
function _vizPhiConvKeyFor(vizId) {
  const id = String(vizId || '');
  try {
    if (typeof window !== 'undefined' && typeof window.vizPhiConvKeyProvider === 'function') {
      const provided = window.vizPhiConvKeyProvider(id);
      if (typeof provided === 'string' && provided) return provided;
    }
  } catch (e) { /* provider 失败继续走主应用链路 */ }
  if (_vizPhiConvOverrides.has(id)) return _vizPhiConvOverrides.get(id);
  try {
    if (typeof _vizConvKey !== 'undefined' && _vizConvKey && _vizConvKey[id]) return String(_vizConvKey[id]);
  } catch (e) { /* 预览包没有 render.js 常量 */ }
  try {
    if (typeof _vizOwner !== 'undefined' && _vizOwner && _vizOwner[id] && _vizOwner[id].convKey) {
      return String(_vizOwner[id].convKey);
    }
  } catch (e) { /* 同上 */ }
  return id;
}

function vizPhiClamp(s, n) {
  const text = String(s == null ? '' : s);
  return text.length > n ? text.slice(0, n) + '…' : text;
}

// 会话标题（纯函数，冒烟直测）：取首条用户消息文本，换行/多空白压单空格，
// 去首尾，截 16 字符，超出加 …；无用户消息显示「新会话」。
function vizPhiThreadTitle(text) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!clean) return '新会话';
  return clean.length > 16 ? clean.slice(0, 16) + '…' : clean;
}

// 会话改名口径（纯函数，冒烟直测）：压缩空白、去首尾、截 30 字符；空串返回 ''
// （调用方按「取消改名」保留旧标题，不把会话名改成空）。
function vizPhiThreadRenameTitle(text) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return clean.slice(0, VIZ_PHI_MAX_THREAD_TITLE);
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
// 只缩不放：普通长边上限；粘贴/桥截图另有像素总上限（高清底图，不提前压成 1600）。
function vizPhiFitShot(w, h, maxEdge) {
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const cap = Number(maxEdge) || VIZ_PHI_SHOT_EDIT_MAX_EDGE;
  const scale = Math.min(1, cap / Math.max(width, height));
  return {
    w: Math.max(1, Math.round(width * scale)),
    h: Math.max(1, Math.round(height * scale)),
  };
}

// 编辑底图尺寸：同时受长边与总像素约束；只缩不放。
function vizPhiShotEditFit(w, h) {
  const width = Math.max(1, Number(w) || 1);
  const height = Math.max(1, Number(h) || 1);
  const scale = Math.min(1,
    VIZ_PHI_SHOT_EDIT_MAX_EDGE / Math.max(width, height),
    Math.sqrt(VIZ_PHI_SHOT_EDIT_MAX_PIXELS / (width * height)));
  return {
    w: Math.max(1, Math.round(width * scale)),
    h: Math.max(1, Math.round(height * scale)),
  };
}

// 长截图附件分段计划：先按宽度上限缩图，再尽量均分成可读高度（等分，不留碎段）。
function vizPhiShotSegmentPlan(w, h) {
  const width = Math.max(1, Math.round(Number(w) || 1));
  const height = Math.max(1, Math.round(Number(h) || 1));
  const scale = Math.min(1, VIZ_PHI_SHOT_ATTACH_MAX_WIDTH / width);
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const ideal = Math.max(VIZ_PHI_SHOT_SEG_MIN_H,
    Math.min(VIZ_PHI_SHOT_SEG_MAX_H, Math.round(outW * 1.25)));
  const count = Math.max(1, Math.ceil(outH / ideal));
  return {
    width: outW,
    height: outH,
    count,
    segmentHeight: Math.max(1, Math.ceil(outH / count)),
  };
}

// 长图拼接：按滚动位移算本帧新增行。返回 gap=true 表示两次截图之间漏了内容。
function vizPhiShotStitchStep(prevBottom, scrollDelta, cropH) {
  const bottom = Math.max(0, Number(prevBottom) || 0);
  const d = Math.max(0, Number(scrollDelta) || 0);
  const H = Math.max(1, Math.round(Number(cropH) || 1));
  const frameBottom = d + H;
  if (frameBottom <= bottom + 0.5) return { rowStart: 0, rows: 0, newBottom: bottom, gap: false };
  const gap = d > bottom + 0.5;
  const rowStart = gap ? 0 : Math.max(0, Math.round(bottom - d));
  const rows = Math.max(0, H - rowStart);
  return { rowStart, rows, newBottom: d + H, gap };
}

// 把附件展开成实际要发的图片序列：长截图按段展开，普通截图 1 张。
function vizPhiShotPlan(shots) {
  const list = (Array.isArray(shots) ? shots : []).filter(Boolean);
  const out = [];
  list.forEach((shot, shotIndex) => {
    const segs = (shot.long && Array.isArray(shot.segments)) ? shot.segments.filter(Boolean) : [];
    if (shot.long) {
      if (segs.length) {
        segs.forEach((seg, segmentIndex) => {
          out.push({
            shot,
            shotIndex,
            segmentIndex,
            segmentCount: segs.length,
            dataUrl: String((seg && seg.dataUrl) || ''),
            width: Math.max(0, Math.round(Number(seg && seg.width) || 0)),
            height: Math.max(0, Math.round(Number(seg && seg.height) || 0)),
            label: '长截图第 ' + (segmentIndex + 1) + '/' + segs.length + ' 段',
          });
        });
        return;
      }
      // 长截图必须按段发送：段数据缺失时也占一条非法项，交给发送守卫明确报错，
      // 不能悄悄退化成单张图或丢段。
      out.push({
        shot,
        shotIndex,
        segmentIndex: 0,
        segmentCount: Math.max(1, Math.round(Number(shot.segmentCount) || 1)),
        dataUrl: '',
        width: Math.max(0, Math.round(Number(shot.width) || 0)),
        height: Math.max(0, Math.round(Number(shot.height) || 0)),
        label: '长截图',
      });
      return;
    }
    out.push({
      shot,
      shotIndex,
      segmentIndex: 0,
      segmentCount: 1,
      dataUrl: String(shot.attachDataUrl || shot.dataUrl || ''),
      width: Math.max(0, Math.round(Number(shot.width) || 0)),
      height: Math.max(0, Math.round(Number(shot.height) || 0)),
      label: shot.long ? '长截图' : '',
    });
  });
  return out;
}

// 附件会展开成多少张图（UI 提前警示用；长截图按段数算）。
function vizPhiShotPlannedCount(shots) {
  let total = 0;
  (Array.isArray(shots) ? shots : []).forEach((shot) => {
    if (!shot) return;
    if (shot.long) {
      const segs = Array.isArray(shot.segments) ? shot.segments.filter(Boolean).length : 0;
      total += segs || Math.max(1, Math.round(Number(shot.segmentCount) || 1));
      return;
    }
    total += 1;
  });
  return total;
}

// 发送前守卫：超过服务端 6 张、或某张图数据缺失/过大时返回明确文案（绝不静默丢段）。
function vizPhiShotPayloadProblem(shots) {
  const list = (Array.isArray(shots) ? shots : []).filter(Boolean);
  if (!list.length) return '';
  const total = vizPhiShotPlannedCount(list);
  if (total > VIZ_PHI_SHOT_MAX_IMAGES) {
    return '附件会展开为 ' + total + ' 张图片，超过一次最多发送 ' + VIZ_PHI_SHOT_MAX_IMAGES
      + ' 张的上限；请移除部分截图或缩短长截图。';
  }
  const plan = vizPhiShotPlan(list);
  for (let i = 0; i < plan.length; i++) {
    const entry = plan[i];
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(entry.dataUrl)
      || entry.dataUrl.length > VIZ_PHI_SHOT_DATAURL_MAX) {
      return (entry.label || '截图附件') + '的数据不完整或过大，请重新截图。';
    }
  }
  return '';
}

// 附图按实际图片顺序展开（长截图分段有序），不再在 6 张处静默截断。
function vizPhiShotDataUrls(shots) {
  const out = [];
  vizPhiShotPlan(shots).forEach((entry) => {
    const url = String(entry.dataUrl || '');
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(url)) return;
    if (url.length > VIZ_PHI_SHOT_DATAURL_MAX) return;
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
    if (shot.long) {
      const segCount = Array.isArray(shot.segments) && shot.segments.length
        ? shot.segments.length
        : Math.max(1, Math.round(Number(shot.segmentCount) || 1));
      lines.push((i + 1) + '. 长截图' + (w && h ? (' ' + w + '×' + h) : '')
        + '：已按从上到下拆为 ' + segCount + ' 段随本条消息发送，请按顺序连续阅读。');
      for (let j = 0; j < segCount; j++) {
        const seg = Array.isArray(shot.segments) && shot.segments[j] ? shot.segments[j] : null;
        const sw = seg ? Math.max(0, Math.round(Number(seg.width) || 0)) : 0;
        const sh = seg ? Math.max(0, Math.round(Number(seg.height) || 0)) : 0;
        lines.push('   长截图第 ' + (j + 1) + '/' + segCount + ' 段'
          + (sw && sh ? (' ' + sw + '×' + sh) : '') + '（图片已随本条消息按顺序发送）');
      }
      return;
    }
    const src = shot.source === 'paste' ? '粘贴的截图' : '自动截图';
    lines.push((i + 1) + '. ' + src + (w && h ? (' ' + w + '×' + h) : '') + '（图片已随本条消息发送）');
  });
  lines.push('截图上可能画了框/箭头/文字标注，用来指出问题位置；请结合图片判断，不要只凭文字猜。');
  return lines.join('\n');
}

// 消息里只留截图元信息（dataURL 太大，不落 localStorage）。
function vizPhiShotMeta(shots) {
  return (Array.isArray(shots) ? shots : []).slice(0, VIZ_PHI_MAX_SHOTS).map((shot) => {
    const long = !!(shot && shot.long);
    const segCount = long
      ? (Array.isArray(shot.segments) && shot.segments.length
        ? shot.segments.length : Math.max(1, Math.round(Number(shot.segmentCount) || 1)))
      : 0;
    return {
      width: Math.max(0, Math.round(Number(shot && shot.width) || 0)),
      height: Math.max(0, Math.round(Number(shot && shot.height) || 0)),
      source: (shot && shot.source === 'paste') ? 'paste' : 'auto',
      long,
      segmentCount: segCount,
    };
  });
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
  const FIX_RE = /(改成|换成|换掉|改为|变成|设为|调整|调成|调大|调小|修一下|修下|修复|加个|加上|加一个|增加|添加|补充|删掉|删除|去掉|移除|放大|缩小|挪到|移到|暂停|播放|拖拽|拖动|默认|隐藏|显示|自适应|居中|对齐|高亮|复位|重置|切换|开启|关闭|颜色|位置|错位|不对|坏了|不显示|显示不|报错|空白|没反应|点不动|卡住|重叠|挡住|橙色|红色|蓝色|绿色|紫色|粗一点|细一点|大一点|小一点|宽一点|窄一点)/;
  const QA_RE = /(为什么|为何|是什么|什么是|怎么|如何|解释|公式|含义|意思|区别|哪个|哪里|多少|作用|原理|表示|对应|关系|计算|证明|推导|单位|变量|参数|读法|趋势|告诉我|请问)/;
  const STRONG_QA_RE = /(解释|为什么|为何|含义|意思|告诉我|请问|是什么|什么是|怎么理解|怎么算|推导|证明|区别|原理)/;
  const EXPLICIT_FIX_RE = /(改成|换成|换掉|改为|变成|设为|调成|调大|调小|修一下|修下|修复|帮我修|删掉|删除|去掉|移除|加个|加上|加一个|挪到|移到|粗一点|细一点|大一点|小一点|宽一点|窄一点)/;
  const hasFix = FIX_RE.test(t);
  const hasQa = QA_RE.test(t);
  if (hasFix && !hasQa) return 'fix';
  if (hasQa && !hasFix) return 'qa';
  if (!hasFix && !hasQa) return '';
  // 强问答词优先于「帮我/请/麻烦」祈使标记，避免「帮我解释一下红色曲线的位置」误判改图。
  if (STRONG_QA_RE.test(t) && !EXPLICIT_FIX_RE.test(t)) return 'qa';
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
function vizPhiBuildSpecFixContext(spec, chips, instruction, fieldMap, errors, shots) {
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
  const shotsSection = vizPhiShotsSection(shots);
  if (shotsSection) parts.push(shotsSection);
  parts.push('【修改要求】\n' + String(instruction || '').trim());
  parts.push('返回要求：只输出一个 ```json 代码块，内含从 schema_version 开始的完整内容单；' +
    '不要输出 HTML、CSS、脚本、解释、diff 或省略号。颜色/字体/布局/主题由主题控制，不要改；' +
    '参数单位必须与物理量一致，数值要落在 min/max 内。');
  return parts.join('\n\n');
}

// 模板卡答疑上下文（2026-12-16，纯函数，冒烟直测）：只发内容单 JSON + 字段映射 +
// 点选元素 + 截图 + 问题；不发模板 <style>、运行脚本、页面标记与重复 JSON。
// 实测模板整页 8.8–10 万字符（前 2 万全是 CSS），内容单 + 映射仅 3–4 千。
function vizPhiBuildSpecQaContext(spec, fieldMap, chips, question, shots) {
  const parts = [];
  const json = JSON.stringify(spec || {}, null, 2);
  const clipped = json.length > VIZ_PHI_MAX_SPEC ? json.slice(0, VIZ_PHI_MAX_SPEC) : json;
  parts.push('【当前可视化内容单（由内置模板渲染，不是整页 HTML）】');
  parts.push('```json\n' + clipped + '\n```');
  if (json.length > VIZ_PHI_MAX_SPEC) parts.push('（内容单过长，已截断；请基于可见字段作答。）');
  const mapSection = _vizPhiFieldMapSection(fieldMap, chips);
  if (mapSection) parts.push(mapSection);
  const chipsSection = _vizPhiSpecChipsSection(chips);
  if (chipsSection) parts.push(chipsSection);
  const shotsSection = vizPhiShotsSection(shots);
  if (shotsSection) parts.push(shotsSection);
  parts.push('【用户问题】\n' + String(question || '').trim());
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

// 普通卡源码压缩（2026-12-16，纯函数，冒烟直测）：去 HTML 注释、行内多空白压
// 单空格、去空行、内联 base64 图片占位；不改变标签结构。
function vizPhiCompactHtml(html) {
  let out = String(html || '');
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, function (m) {
    return '[内联图片已省略 ' + m.length + ' 字符]';
  });
  const lines = out.split(/\r?\n/);
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/[ \t\f\v]+/g, ' ').trim();
    if (line) kept.push(line);
  }
  return kept.join('\n');
}

// 答疑源码装配（2026-12-16，纯函数，冒烟直测）→ { text, truncated, omitted }：
// 1) 先压缩；未超 maxChars 原样返回，truncated:false；
// 2) 超限 → 组装「重点版」：标题/说明行 → body 结构（去 script）→ 所有内联
//    <script> 完整块（按原顺序；放不下整块省略并注明）→ CSS 摘要（自定义属性 +
//    :root/[data-theme 块，其余省略并注明字符数）→ 末尾省略清单；
//    body+script 优先，CSS 用剩余预算；任何一块被截都写进 omitted。
function vizPhiQaSourceForModel(html, maxChars) {
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : VIZ_PHI_MAX_HTML;
  const compact = vizPhiCompactHtml(html);
  if (compact.length <= cap) return { text: compact, truncated: false, omitted: '' };
  const omitted = [];
  const titleMatch = compact.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch
    ? vizPhiClamp(titleMatch[1].replace(/\s+/g, ' ').trim(), 80) : '';
  const headerLines = [];
  if (titleText) headerLines.push('<title>' + titleText + '</title>');
  headerLines.push('源码过长，已按重点保留：页面结构、脚本、样式变量');
  const header = headerLines.join('\n');

  // c. 所有内联 script 块（按原顺序）
  const scripts = [];
  const scriptRe = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
  let sm;
  while ((sm = scriptRe.exec(compact)) !== null) scripts.push(sm[0]);

  // b. body 结构：<body> 起，去掉 script 块（无 body 时整页去 script/style 兜底）
  let body = '';
  const bodyAt = compact.search(/<body\b[^>]*>/i);
  if (bodyAt >= 0) body = compact.slice(bodyAt);
  else body = compact;
  body = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  if (bodyAt < 0) body = body.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  // d. CSS 摘要：自定义属性 + :root / [data-theme 块
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  const styleChunks = [];
  let styleTotal = 0;
  let stm;
  while ((stm = styleRe.exec(compact)) !== null) {
    const inner = String(stm[1] || '');
    styleTotal += inner.length;
    styleChunks.push(inner);
  }
  const css = styleChunks.join('\n');
  const themeBlocks = [];
  const themeRe = /((?::root|html\[data-theme[^\]]*\]|\[data-theme[^\]]*\])\s*\{[^{}]*\})/g;
  let tm;
  while ((tm = themeRe.exec(css)) !== null) {
    const block = tm[1].trim();
    if (themeBlocks.indexOf(block) < 0) themeBlocks.push(block);
  }
  const themeBlob = themeBlocks.join('\n');
  const vars = [];
  const varRe = /(--[A-Za-z0-9_-]+\s*:\s*[^;{}]+;?)/g;
  let vm;
  while ((vm = varRe.exec(css)) !== null) {
    const decl = vm[1].trim();
    if (vars.indexOf(decl) < 0 && themeBlob.indexOf(decl) < 0) vars.push(decl);
  }
  const cssLines = [];
  if (themeBlocks.length) cssLines.push(themeBlocks.join('\n'));
  if (vars.length) cssLines.push(vars.join('\n'));
  if (styleTotal) {
    cssLines.push('样式表 ' + styleTotal + ' 字符已省略');
    omitted.push('样式表 ' + styleTotal + ' 字符');
  }

  const footerReserve = 220;
  const avail = Math.max(120, cap - header.length - footerReserve - 8);
  let bodyOut = body;
  if (bodyOut.length > Math.ceil(avail * 0.5)) {
    const keep = Math.ceil(avail * 0.5);
    const dropped = bodyOut.length - keep;
    bodyOut = bodyOut.slice(0, keep) + '…（body 截尾，已省略 ' + dropped + ' 字符）';
    omitted.push('body 截尾 ' + dropped + ' 字符');
  }
  const scriptBlocks = [];
  for (let i = 0; i < scripts.length; i++) {
    scriptBlocks.push(scripts[i]);
  }
  const scriptOut = [];
  let usedScripts = 0;
  let scriptRemaining = scripts.length;
  for (let i = 0; i < scriptBlocks.length; i++) {
    const block = scriptBlocks[i];
    const sep = scriptOut.length ? 1 : 0;
    if (usedScripts + sep + block.length <= avail - bodyOut.length) {
      scriptOut.push(block);
      usedScripts += sep + block.length;
      scriptRemaining--;
    } else {
      break;
    }
  }
  if (scriptRemaining > 0) {
    let omittedChars = 0;
    for (let i = scripts.length - scriptRemaining; i < scripts.length; i++) omittedChars += scripts[i].length;
    omitted.push('脚本 ' + scriptRemaining + ' 块共 ' + omittedChars + ' 字符');
  }
  let scriptsText = scriptOut.join('\n');

  const cssTextFull = cssLines.join('\n');
  let cssOut = '';
  if (cssTextFull) {
    const remain = cap - header.length - bodyOut.length - (scriptsText ? 1 + scriptsText.length : 0) - 120;
    if (remain > 40) {
      if (cssTextFull.length <= remain) cssOut = cssTextFull;
      else {
        cssOut = cssTextFull.slice(0, Math.max(0, remain - 1)) + '…';
        omitted.push('CSS 摘要截断 ' + (cssTextFull.length - cssOut.length) + ' 字符');
      }
    } else {
      omitted.push('CSS 摘要 ' + cssTextFull.length + ' 字符');
    }
  }

  const parts = [header];
  if (bodyOut) parts.push(bodyOut);
  if (scriptsText) parts.push(scriptsText);
  if (cssOut) parts.push(cssOut);
  const omitLine = omitted.length ? '（已省略：' + omitted.join('；') + '）' : '';
  let text = parts.concat(omitLine ? [omitLine] : []).join('\n');
  if (text.length > cap) {
    // 极端小上限兜底：优先保住开头说明与末尾省略清单，压缩/截断中间正文。
    if (omitLine) {
      let footer = omitLine;
      if (footer.length > cap) footer = cap > 1 ? footer.slice(0, cap - 1) + '…' : footer.slice(0, cap);
      const headRoom = Math.max(0, cap - footer.length - 1);
      let head = parts.join('\n');
      if (head.length > headRoom) {
        head = headRoom > 1 ? head.slice(0, headRoom - 1) + '…' : head.slice(0, headRoom);
      }
      text = head ? (head + '\n' + footer) : footer;
    } else {
      text = text.slice(0, Math.max(0, cap - 1)) + '…';
    }
    if (text.length > cap) text = text.slice(0, cap);
  }
  return { text, truncated: true, omitted: omitted.join('；') };
}

// 普通卡答疑上下文内部结果（纯函数派发）：返回 { context, truncated }，供
// _vizPhiAnswer 更新面板提示行；vizPhiBuildContext 只返回 context 字符串（旧口径）。
function _vizPhiBuildQaContext(html, chips, question, shots) {
  const parts = [];
  const source = vizPhiStripBridges(html);
  const packaged = vizPhiQaSourceForModel(source, VIZ_PHI_MAX_HTML);
  parts.push(packaged.truncated
    ? '【当前交互可视化源码（已按重点省略部分，见文末说明）】'
    : '【当前交互可视化源码】');
  parts.push('```html\n' + packaged.text + '\n```');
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
  return { context: parts.join('\n\n'), truncated: !!packaged.truncated };
}

// 拼给模型的上下文（纯函数，冒烟直测）：源码 + 元素标签（选择器/摘要/文本/位置）+ 截图 + 问题。
function vizPhiBuildContext(html, chips, question, shots) {
  return _vizPhiBuildQaContext(html, chips, question, shots).context;
}

// ===== 改图可编辑视图、占位符抽离还原、局部补丁协议与防退化校验（2026-12-18） =====
function _vizPhiNormLf(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
}

// 改图专用「可编辑视图」（纯函数，冒烟直测）：
// 只去桥 + 归一 CRLF + 用稳定 token 抽离大块内联 data: URI；
// 绝不压空白、不删注释，保证 <script>/<pre>/<textarea> 字节级原样，
// 且与局部补丁（SEARCH/REPLACE）匹配视图 100% 一致。
function vizPhiPrepareEditableHtml(html) {
  const raw = _vizPhiNormLf(vizPhiStripBridges(html));
  let prefix = '__PM_INLINE_';
  let guard = 0;
  while (raw.indexOf(prefix) >= 0 && guard < 16) {
    guard++;
    prefix = '__PM_INLINE_R' + guard + '_';
  }
  const tokens = [];
  const dataRe = /data:[a-zA-Z0-9.+/-]+;base64,[A-Za-z0-9+/=]{64,}/g;
  const view = raw.replace(dataRe, function (match) {
    const token = prefix + tokens.length + '__';
    tokens.push({ token, value: match });
    return token;
  });
  return { view, tokens, prefix };
}

function vizPhiInstructionAllowsRemoveMedia(instruction) {
  const t = String(instruction || '');
  return /(删掉|删除|去掉|移除|清空|不要).{0,10}(图|图片|背景图|logo|图标|音频|字体|贴图|纹理|照片)/i.test(t);
}

// 还原内联资源 token（纯函数，冒烟直测）：
// 校验缺失 token 与残留未知占位符；用户明确要求删图时允许缺失但仍拦截残留占位符。
function vizPhiRestoreInlineTokens(html, tokens, opts) {
  let out = _vizPhiNormLf(html);
  const list = Array.isArray(tokens) ? tokens : [];
  const prefix = (opts && opts.prefix) ? String(opts.prefix) : '__PM_INLINE_';
  const allowMissing = !!(opts && opts.allowMissing);
  const missing = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || !item.token) continue;
    if (out.indexOf(item.token) < 0) {
      missing.push(item.token);
    } else {
      out = out.split(item.token).join(item.value);
    }
  }
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const strayRe = new RegExp(esc + '[A-Za-z0-9_]+__', 'g');
  const stray = [];
  let m;
  while ((m = strayRe.exec(out)) !== null) {
    if (stray.indexOf(m[0]) < 0) stray.push(m[0]);
  }
  const ok = stray.length === 0 && (allowMissing || missing.length === 0);
  return { ok, html: out, missing, stray };
}

// 判定是否应跳过补丁直接走整页重写（纯函数，冒烟直测）：
// 结构重构词 / 严重多报错 / 极短页面直接整页重写；其余默认先走局部补丁。
function vizPhiShouldUseFullRewrite(instruction, errors, editableView) {
  const t = String(instruction || '');
  if (/(重写|重构|重做|重新生成|换一种实现|彻底改|从头写|推倒重来)/.test(t)) return true;
  if (Array.isArray(errors) && errors.length >= 3) return true;
  if (String(editableView || '').length < 1200) return true;
  return false;
}

// 解析多块 SEARCH/REPLACE 补丁（纯函数，冒烟直测）。
// 允许在首个补丁块前附 1–2 行极简改动摘要（限 160 字）。
function vizPhiParseSearchReplaceBlocks(reply) {
  const text = _vizPhiNormLf(reply);
  const re = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  const blocks = [];
  let firstIdx = -1;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (firstIdx < 0) firstIdx = m.index;
    blocks.push({ search: m[1], replace: m[2] });
  }
  if (!blocks.length) {
    return { ok: false, blocks: [], summary: '', error: '未解析到 SEARCH/REPLACE 补丁块' };
  }
  let summary = '';
  if (firstIdx > 0) {
    summary = text.slice(0, firstIdx)
      .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
      .replace(/\n+/g, ' ')
      .trim()
      .slice(0, 160);
  }
  return { ok: true, blocks, summary, error: '' };
}

// 在同一可编辑视图上按顺序精确唯一匹配应用补丁（纯函数，冒烟直测）。
// 只做 CRLF 归一，不做模糊空白匹配（避免破坏 JS 模板字符串）。
function vizPhiApplySearchReplace(viewHtml, blocks) {
  let out = _vizPhiNormLf(viewHtml);
  const list = Array.isArray(blocks) ? blocks : [];
  if (!list.length) return { ok: false, html: '', reason: 'empty-blocks', index: 0, count: 0 };
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const search = _vizPhiNormLf(b && b.search);
    const replace = _vizPhiNormLf(b && b.replace);
    if (!search) return { ok: false, html: '', reason: 'empty-search', index: i, count: 0 };
    const first = out.indexOf(search);
    if (first < 0) return { ok: false, html: '', reason: 'not-found', index: i, count: 0 };
    const second = out.indexOf(search, first + search.length);
    if (second >= 0) {
      let count = 2;
      let pos = second + search.length;
      while ((pos = out.indexOf(search, pos)) >= 0) { count++; pos += search.length; }
      return { ok: false, html: '', reason: 'ambiguous', index: i, count };
    }
    out = out.slice(0, first) + replace + out.slice(first + search.length);
  }
  return { ok: true, html: out, appliedCount: list.length, reason: '', index: -1, count: 1 };
}

// 提取模型在 ```html 块前附带的极简说明（限 160 字）。
function vizPhiExtractFixSummary(reply) {
  const text = _vizPhiNormLf(reply);
  const fenceAt = text.search(/```html\b/i);
  if (fenceAt <= 0) return '';
  return text.slice(0, fenceAt).replace(/\n+/g, ' ').trim().slice(0, 160);
}

// 防退化校验（纯函数，冒烟直测）：
// 硬伤：不完整 HTML / 残留占位 token / 缺失 token（非删图）/ 懒惰省略标记 / 经典 script 语法错误；
// 软警告：非简化意图下的长度骤降 >40%（触发重试或提示，不粗暴吞掉合法简化）。
function vizPhiValidateFixedHtml(oldHtml, newHtml, opts) {
  const errors = [];
  const warnings = [];
  const next = String(newHtml || '').trim();
  const prev = String(oldHtml || '').trim();
  const instruction = String((opts && opts.instruction) || '');
  const complete = (typeof _looksLikeCompleteHtml === 'function')
    ? _looksLikeCompleteHtml(next)
    : (next.length >= 100 && /<html[\s>]|<!doctype|<body[\s>]/i.test(next) && /<\/html>|<\/body>/i.test(next));
  if (!complete) errors.push('返回的 HTML 不完整（缺少结束标签）');
  if (/(\/\/\s*\.\.\.|\/\*\s*\.\.\.|<!--\s*\.\.\.)\s*(其余|剩余|其他|原样|省略|unchanged|omitted)/i.test(next)) {
    errors.push('源码中出现省略占位注释，可能丢掉了原有代码');
  }
  // 经典 <script> 语法检查：跳过带 src、非 JS type、module 及含顶层 import/export/await 的脚本
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm;
  let scriptIdx = 0;
  while ((sm = scriptRe.exec(next)) !== null) {
    scriptIdx++;
    const attrs = String(sm[1] || '');
    const code = String(sm[2] || '').trim();
    if (!code) continue;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
    if (typeMatch) {
      const tp = typeMatch[1].toLowerCase();
      if (tp === 'module' || tp === 'importmap' || tp === 'application/json' || tp === 'application/ld+json'
          || (tp !== 'text/javascript' && tp !== 'application/javascript')) {
        continue;
      }
    }
    if (/^\s*(import|export)\b/m.test(code) || /\bawait\b/.test(code)) continue;
    try {
      // eslint-disable-next-line no-new-func
      new Function(code);
    } catch (e) {
      errors.push('第 ' + scriptIdx + ' 段脚本存在语法错误：' + vizPhiClamp(e && e.message || 'SyntaxError', 120));
      break;
    }
  }
  const allowShrink = /(简化|精简|删掉|删除|去掉|只保留|移除|缩减|清空)/.test(instruction);
  if (prev.length >= 2000 && next.length > 0 && next.length < prev.length * 0.6 && !allowShrink) {
    const pct = Math.round((1 - next.length / prev.length) * 100);
    warnings.push('新页面长度比原版骤降 ' + pct + '%，可能遗漏了原有组件或脚本');
  }
  return { ok: errors.length === 0, errors, warnings };
}

// 轻量行级/字符级 diff 统计（纯函数，冒烟直测）：零依赖、确定性摘要。
function vizPhiDiffStats(oldText, newText) {
  const a = _vizPhiNormLf(oldText);
  const b = _vizPhiNormLf(newText);
  const aLines = a ? a.split('\n') : [];
  const bLines = b ? b.split('\n') : [];
  const freq = new Map();
  for (let i = 0; i < aLines.length; i++) {
    const line = aLines[i];
    freq.set(line, (freq.get(line) || 0) + 1);
  }
  let common = 0;
  for (let i = 0; i < bLines.length; i++) {
    const line = bLines[i];
    const c = freq.get(line) || 0;
    if (c > 0) {
      common++;
      freq.set(line, c - 1);
    }
  }
  const removed = Math.max(0, aLines.length - common);
  const added = Math.max(0, bLines.length - common);
  const charDelta = b.length - a.length;
  const deltaStr = (charDelta >= 0 ? '+' : '') + charDelta;
  const text = '（改动统计：+' + added + ' / -' + removed + ' 行，' + deltaStr + ' 字符）';
  return { added, removed, charDelta, text };
}

// 局部补丁上下文（纯函数，冒烟直测）：基于与匹配一致的可编辑视图。
function vizPhiBuildPatchContext(editableView, chips, instruction, errors, shots, hasTokens) {
  const parts = [];
  const source = _vizPhiNormLf(editableView);
  parts.push('【当前交互可视化源码（请使用 SEARCH/REPLACE 块做局部修改，不要整页重写）】');
  parts.push('```html\n' + source + '\n```');
  if (hasTokens) {
    parts.push('注意：源码中的 __PM_INLINE_*__ 是内联资源占位符，除非用户明确要求删除对应图片/资源，否则必须原样保留、禁止修改编号或内容。');
  }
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
  parts.push('返回要求：先用 1 句话（不超过 60 字）概括改了什么，再输出一个或多个精确补丁块，格式严格如下：\n'
    + '<<<<<<< SEARCH\n（从上面源码里原样复制的唯一片段，包含足够上下文行以保证全局唯一）\n=======\n（替换后的新代码）\n>>>>>>> REPLACE\n'
    + '不要输出整页 HTML，不要用省略号，不要改写未涉及的缩进与空白。');
  return parts.join('\n\n');
}

// 改图上下文（纯函数，冒烟直测）：完整源码（可编辑视图）+ 元素标签 + 运行错误 + 截图 + 修改要求。
// 2026-12-18：不再复用答疑压缩，改用 vizPhiPrepareEditableHtml 抽离内联大资源并保留 script/pre 原始空白。
function vizPhiBuildFixContext(html, chips, instruction, errors, shots, editableObj) {
  const parts = [];
  const prep = (editableObj && typeof editableObj.view === 'string')
    ? editableObj
    : vizPhiPrepareEditableHtml(html);
  let source = prep.view;
  let truncated = false;
  if (source.length > VIZ_PHI_MAX_FIX_HTML) {
    source = source.slice(0, VIZ_PHI_MAX_FIX_HTML);
    truncated = true;
  }
  parts.push('【当前交互可视化源码（必须整体返回修改后的完整页面）】');
  parts.push('```html\n' + source + '\n```');
  if (prep.tokens && prep.tokens.length) {
    parts.push('注意：源码中的 ' + prep.prefix + '*__ 是内联资源占位符，除非用户明确要求删除对应图片/资源，否则必须原样保留、不得改写。');
  }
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

// 把消息 content 里与 fromHtml 对应的「完整 ```html 围栏」替换成新页面；找不到返回 ''。
// 2026-12-18：支持第 3 参 fromHtml 精确匹配；未传 fromHtml 保持旧 2 参兼容；
// 传了 fromHtml 但精确匹配失败时：仅 1 个完整块仍允许替换，多个块则拒绝（返回 ''）避免写错位置。
function vizPhiReplaceHtmlBlock(content, html, fromHtml) {
  const source = String(content || '');
  const next = String(html || '').trim().replace(/```/g, '`\u200b``');
  if (!source || !next) return '';
  const re = /```html\s*([\s\S]*?)```/gi;
  const blocks = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    const inner = String(match[1] || '').trim();
    const complete = (typeof _looksLikeCompleteHtml === 'function')
      ? _looksLikeCompleteHtml(inner)
      : (inner.length >= 100 && /<\/html>|<\/body>/i.test(inner));
    if (!complete) continue;
    blocks.push({ start: match.index, end: match.index + match[0].length, inner });
  }
  if (!blocks.length) return '';
  let picked = null;
  if (typeof fromHtml === 'string' && fromHtml.trim()) {
    const want = _vizPhiNormLf(vizPhiStripBridges(fromHtml)).trim();
    for (let i = 0; i < blocks.length; i++) {
      const cand = _vizPhiNormLf(vizPhiStripBridges(blocks[i].inner)).trim();
      if (cand === want) { picked = blocks[i]; break; }
    }
    if (!picked) {
      if (blocks.length === 1) picked = blocks[0];
      else return '';
    }
  } else {
    picked = blocks[0];
  }
  return source.slice(0, picked.start) + '```html\n' + next + '\n```' + source.slice(picked.end);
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
    'writeback-timeout': '主页面写回超时（可能已切换或无响应），改动没有保存。',
    'multi-block': '这条回答里有多个 HTML 代码块且无法精确定位当前图，为避免写错位置已中止。',
    'writeback-failed': '写回失败，页面没有变化。',
  };
  return map[String(reason || '')] || '写回失败，页面没有变化。';
}

// 写回主页面：按归属消息时间戳找到原文 → 换掉完整 html 围栏 → 保存会话 → 重渲染。
// 重渲染后同一槽位复用同一 vizId（render.js 的 _vizSlotKeys），面板消息/标签/撤销栈不断。
async function vizPhiWriteBackToMessage(timestamp, newHtml, fromHtml) {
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
  const nextContent = vizPhiReplaceHtmlBlock(message.content || '', newHtml, fromHtml);
  if (!nextContent) {
    const hasAny = !!vizPhiReplaceHtmlBlock(message.content || '', newHtml);
    return { ok: false, reason: hasAny ? 'multi-block' : 'no-block' };
  }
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
async function vizPhiApplyHtml(st, newHtml, fromHtml) {
  if (!st || !newHtml) return { ok: false, reason: 'writeback-failed' };
  if (typeof window !== 'undefined' && typeof window.vizPhiWriteBack === 'function') {
    try {
      const res = await window.vizPhiWriteBack(st.vizId, String(newHtml), typeof fromHtml === 'string' ? fromHtml : '');
      if (res && typeof res === 'object') return res;
      return res === false ? { ok: false, reason: 'writeback-failed' } : { ok: true, target: 'preview' };
    } catch (e) {
      return { ok: false, reason: 'writeback-failed' };
    }
  }
  let owner = null;
  try { owner = (typeof _vizOwner !== 'undefined' && _vizOwner) ? _vizOwner[st.vizId] : null; } catch (e) { owner = null; }
  if (!owner || !owner.timestamp) return { ok: false, reason: 'no-owner' };
  return vizPhiWriteBackToMessage(owner.timestamp, String(newHtml), fromHtml);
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
    // 严格同源校验：拒绝沙箱 iframe（origin === 'null'）与跨源窗口的写回请求
    if (!ev.origin || ev.origin === 'null' || ev.origin !== location.origin) return;
  } catch (e) { return; }
  let res = null;
  if (isSpec) {
    if (!d.toSpec || typeof d.toSpec !== 'object' || JSON.stringify(d.toSpec).length > VIZ_PHI_MAX_SPEC) return;
    res = await vizPhiWriteBackSpecToMessage(d.timestamp, d.fromSpec, d.toSpec, '');
  } else {
    const html = String(d.html || '');
    if (!html || html.length > 400000) return;
    res = await vizPhiWriteBackToMessage(d.timestamp, html, typeof d.fromHtml === 'string' ? d.fromHtml : '');
  }
  try {
    if (ev.source && typeof ev.source.postMessage === 'function') {
      ev.source.postMessage({
        type: isSpec ? 'phymathia-viz-phi-writeback-spec-ack' : 'phymathia-viz-phi-writeback-ack',
        ok: !!(res && res.ok),
        reason: (res && res.reason) ? String(res.reason) : '',
        reqId: d.reqId ? String(d.reqId) : '',
        timestamp: d.timestamp
      }, location.origin);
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

// ===== 会话编辑计划 / 历史拼装 / 回退（2026-12-16，纯函数与状态辅助） =====
// 编辑计划（纯函数，冒烟直测）：给定会话与要编辑的用户消息 id，算出截断点与
// 需回退的改图指令消息 id 列表。改图快照挂在触发它的用户消息 `_before` 上；
// 被截断区间（含本条）只要存在成功改图（助手 kind:'fix' 且非 error）或本条
// 本身是改图指令，就必须有快照；任一所需快照缺失 → ok:false no-snapshot。
function vizPhiEditPlan(thread, msgId) {
  const messages = Array.isArray(thread) ? thread
    : (thread && Array.isArray(thread.messages) ? thread.messages : []);
  const id = String(msgId || '');
  let idx = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i] && messages[i].id === id) { idx = i; break; }
  }
  if (idx < 0) return { ok: false, removeFrom: -1, rollbackFixMsgIds: [], reason: 'not-found' };
  const target = messages[idx];
  if (!target || target.role !== 'user') {
    return { ok: false, removeFrom: -1, rollbackFixMsgIds: [], reason: 'not-user' };
  }
  if (target.streaming) return { ok: false, removeFrom: -1, rollbackFixMsgIds: [], reason: 'busy' };
  const rollbackFixMsgIds = [];
  const seen = {};
  for (let i = idx; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== 'assistant' || m.kind !== 'fix' || m.streaming) continue;
    let trigger = null;
    for (let j = i - 1; j >= idx; j--) {
      if (messages[j] && messages[j].role === 'user') { trigger = messages[j]; break; }
    }
    if (!trigger || !trigger._before) {
      return { ok: false, removeFrom: idx, rollbackFixMsgIds: [], reason: 'no-snapshot' };
    }
    if (!seen[trigger.id]) {
      seen[trigger.id] = true;
      rollbackFixMsgIds.push(trigger.id);
    }
  }
  // 本条是改图指令（如错误卡「帮我修」直接生成 kind:'fix' 的用户消息）也需快照
  if (target.kind === 'fix' && !seen[target.id]) {
    if (!target._before) return { ok: false, removeFrom: idx, rollbackFixMsgIds: [], reason: 'no-snapshot' };
    seen[target.id] = true;
    rollbackFixMsgIds.push(target.id);
  }
  return { ok: true, removeFrom: idx, rollbackFixMsgIds, reason: '' };
}

function _vizPhiFindMsgById(st, msgId) {
  const id = String(msgId || '');
  if (!st || !id) return null;
  const threads = Array.isArray(st.threads) ? st.threads : [];
  for (let t = 0; t < threads.length; t++) {
    const msgs = threads[t] && Array.isArray(threads[t].messages) ? threads[t].messages : [];
    for (let i = 0; i < msgs.length; i++) {
      if (msgs[i] && msgs[i].id === id) return msgs[i];
    }
  }
  return null;
}

function _vizPhiClearBeforeById(st, msgId) {
  const msg = _vizPhiFindMsgById(st, msgId);
  if (msg) delete msg._before;
}

// 改图快照与 undoStack 同生命周期：超过上限被挤出的旧条目也清掉对应 _before，
// 避免编辑旧消息时误以为还能回退。
function _vizPhiPushUndo(st, entry) {
  if (!st || !entry) return;
  if (!Array.isArray(st.undoStack)) st.undoStack = [];
  while (st.undoStack.length >= VIZ_PHI_MAX_UNDO) {
    const old = st.undoStack.shift();
    if (old && old.msgId) _vizPhiClearBeforeById(st, old.msgId);
  }
  st.undoStack.push(entry);
}

// 编辑含改图消息时的自动回退（从最晚的改图往前逐个写回改前快照）：
// 快照挂在触发改图的用户消息 `_before` 上（{kind:'html', html} 或 {kind:'spec', spec, raw}）。
async function vizPhiRollbackToBefore(st, fixMsgIds) {
  if (!st) return { ok: false, reason: 'writeback-failed' };
  const ids = Array.isArray(fixMsgIds) ? fixMsgIds : [];
  const entries = [];
  for (let i = 0; i < ids.length; i++) {
    const msg = _vizPhiFindMsgById(st, ids[i]);
    if (!msg || !msg._before) return { ok: false, reason: 'no-snapshot' };
    entries.push({ msg, snap: msg._before });
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const msg = entries[i].msg;
    const snap = entries[i].snap;
    let result = null;
    if (snap.kind === 'spec') {
      const current = vizPhiSpecForViz(st.vizId);
      if (!current) return { ok: false, reason: 'no-spec' };
      result = await vizPhiApplySpec(st, current, snap.spec);
    } else {
      const currentHtml = vizPhiHtmlForViz(st.vizId);
      result = await vizPhiApplyHtml(st, snap.html, currentHtml);
    }
    if (!result || !result.ok) {
      return { ok: false, reason: (result && result.reason) || 'writeback-failed' };
    }
    delete msg._before;
    st.undoStack = (Array.isArray(st.undoStack) ? st.undoStack : []).filter((e) => !(e && e.msgId === msg.id));
  }
  if (entries.length) {
    st.redoStack = [];
    st.comparing = false;
    _vizPhiClearErrors(st, true);
  }
  return { ok: true };
}

// 同会话多轮历史（2026-12-16，宽松版，纯函数，冒烟直测）：
// - 只取 role:user 与助手 kind:'qa'|'fix'（跳过 notice/error 与未完成 streaming）；
// - 助手单条截 4000 字（加 …），用户不截；总预算 20000 从新到旧累加，装不下停；
// - 当前提问（末尾 user 或 opts.beforeMessageId 指定）不混入历史；
// - 保持原顺序；开头若是孤立 assistant 丢弃。
function _vizPhiHistorySource(thread, opts) {
  const all = Array.isArray(thread) ? thread
    : (thread && Array.isArray(thread.messages) ? thread.messages : []);
  if (!all.length) return [];
  let list = all.slice();
  if (opts && opts.beforeMessageId) {
    const at = list.findIndex((m) => m && m.id === opts.beforeMessageId);
    if (at >= 0) list = list.slice(0, at);
  } else if (list.length && list[list.length - 1] && list[list.length - 1].role === 'user') {
    list.pop();
  }
  return list;
}

function _vizPhiHistoryBuild(thread, opts) {
  const list = _vizPhiHistorySource(thread, opts);
  const budget = (opts && Number.isFinite(Number(opts.maxChars)))
    ? Number(opts.maxChars) : VIZ_PHI_MAX_HISTORY_CHARS;
  const perMsg = (opts && Number.isFinite(Number(opts.maxMsgChars)))
    ? Number(opts.maxMsgChars) : VIZ_PHI_MAX_HISTORY_MSG;
  const entries = [];
  list.forEach((msg) => {
    if (!msg) return;
    if (msg.role === 'user') {
      entries.push({ role: 'user', content: String(msg.text || '') });
      return;
    }
    if (msg.role !== 'assistant' || (msg.kind !== 'qa' && msg.kind !== 'fix')) return;
    if (msg.streaming) return;
    let text = String(msg.text || '');
    if (text.length > perMsg) text = text.slice(0, perMsg) + '…';
    entries.push({ role: 'assistant', content: text, _fix: msg.kind === 'fix' });
  });
  let used = 0;
  let start = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    const len = entries[i].content.length;
    if (used + len > budget) break;
    used += len;
    start = i;
  }
  const picked = entries.slice(start);
  while (picked.length && picked[0].role === 'assistant') picked.shift();
  const hasFix = picked.some((e) => !!e._fix);
  const messages = picked.map((e) => ({ role: e.role, content: e.content }));
  return { messages, hasFix };
}

function vizPhiHistoryMessages(thread, opts) {
  return _vizPhiHistoryBuild(thread, opts).messages;
}

function _vizPhiHistoryHasFix(thread, opts) {
  return _vizPhiHistoryBuild(thread, opts).hasFix;
}

// 改图历史（2026-12-18，纯函数，冒烟直测）：
// 预算更紧（默认 8000 / 单条 1500），跳过助手的改图套话（「已按你的要求改好…」等），
// 只留用户指令与答疑结论，避免给改图模型塞满噪音。
function _vizPhiFixHistoryBuild(thread, opts) {
  const list = _vizPhiHistorySource(thread, opts);
  const budget = (opts && Number.isFinite(Number(opts.maxChars)))
    ? Number(opts.maxChars) : VIZ_PHI_MAX_FIX_HISTORY_CHARS;
  const perMsg = (opts && Number.isFinite(Number(opts.maxMsgChars)))
    ? Number(opts.maxMsgChars) : VIZ_PHI_MAX_FIX_HISTORY_MSG;
  const boilerplateRe = /^(已按你的要求改好|已改好内容单|已改好，并交回主页面|已在本页改好)/;
  const entries = [];
  let hasFix = false;
  list.forEach((msg) => {
    if (!msg) return;
    if (msg.role === 'user') {
      entries.push({ role: 'user', content: String(msg.text || '') });
      return;
    }
    if (msg.role !== 'assistant' || msg.streaming) return;
    if (msg.kind === 'fix') {
      hasFix = true;
      const summary = String(msg.summary || '').trim();
      const raw = String(msg.text || '').trim();
      if (summary) {
        entries.push({ role: 'assistant', content: '（此前已执行修改：' + vizPhiClamp(summary, 200) + '）', _fix: true });
      } else if (raw && !boilerplateRe.test(raw)) {
        entries.push({ role: 'assistant', content: vizPhiClamp(raw, Math.min(perMsg, 300)), _fix: true });
      }
      return;
    }
    if (msg.kind !== 'qa') return;
    let text = String(msg.text || '');
    if (text.length > perMsg) text = text.slice(0, perMsg) + '…';
    entries.push({ role: 'assistant', content: text, _fix: false });
  });
  let used = 0;
  let start = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    const len = entries[i].content.length;
    if (used + len > budget) break;
    used += len;
    start = i;
  }
  const picked = entries.slice(start);
  while (picked.length && picked[0].role === 'assistant') picked.shift();
  const messages = picked.map((e) => ({ role: e.role, content: e.content }));
  return { messages, hasFix: hasFix || picked.some((e) => !!e._fix) };
}

function vizPhiFixHistoryMessages(thread, opts) {
  return _vizPhiFixHistoryBuild(thread, opts).messages;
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

// ===== 会话线程（state v2，2026-12-16）=====
// 每张可视化可有多条会话（threads），各自 messages/pending/abort；cross-session
// 绝对隔离。新建超出上限自动删最旧的非当前会话（按 updatedAt）。
function _vizPhiNewThreadId() {
  return 't_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function _vizPhiNewMsgId(st) {
  if (!st) return 'm_' + Date.now().toString(36);
  st._msgSeq = (Number(st._msgSeq) || 0) + 1;
  return 'm_' + st._msgSeq;
}

function _vizPhiTitleFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].role === 'user') return vizPhiThreadTitle(list[i].text);
  }
  return '新会话';
}

function _vizPhiCreateThread(title) {
  const now = Date.now();
  return {
    id: _vizPhiNewThreadId(),
    title: title || '新会话',
    titleCustom: false,
    at: now,
    updatedAt: now,
    messages: [],
    pending: false,
    abort: null,
  };
}

function _vizPhiActiveThread(st) {
  if (!st) return null;
  if (!Array.isArray(st.threads)) st.threads = [];
  let thread = st.threads.find((t) => t && t.id === st.activeThreadId);
  if (!thread) {
    thread = st.threads.length ? st.threads[0] : null;
    if (!thread) {
      thread = _vizPhiCreateThread('新会话');
      st.threads.push(thread);
    }
    st.activeThreadId = thread.id;
  }
  return thread;
}

function _vizPhiThreadPending(st) {
  const thread = _vizPhiActiveThread(st);
  return !!(thread && thread.pending);
}

function _vizPhiTrimThreads(st) {
  if (!st || !Array.isArray(st.threads)) return;
  while (st.threads.length > VIZ_PHI_MAX_THREADS) {
    let victim = null;
    st.threads.forEach((t) => {
      if (!t || t.id === st.activeThreadId) return;
      const older = !victim || (Number(t.updatedAt) || Number(t.at) || 0) < (Number(victim.updatedAt) || Number(victim.at) || 0);
      if (older) victim = t;
    });
    if (!victim) break;
    st.threads = st.threads.filter((t) => t !== victim);
  }
}

function _vizPhiLastUserMessage(thread) {
  const list = thread && Array.isArray(thread.messages) ? thread.messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].role === 'user') return list[i];
  }
  return null;
}

function _vizPhiPushMessage(st, thread, msg) {
  if (!st || !msg) return msg;
  if (!thread) thread = _vizPhiActiveThread(st);
  if (!thread) return msg;
  if (!msg.id) msg.id = _vizPhiNewMsgId(st);
  if (!Array.isArray(thread.messages)) thread.messages = [];
  thread.messages.push(msg);
  while (thread.messages.length > VIZ_PHI_MAX_MESSAGES) thread.messages.shift();
  thread.updatedAt = Date.now();
  if (!thread.at) thread.at = thread.updatedAt;
  if (msg.role === 'user' && !thread.titleCustom && (!thread.title || thread.title === '新会话')) {
    thread.title = vizPhiThreadTitle(msg.text);
  }
  return msg;
}

function _vizPhiNormalizeMessageList(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  arr.slice(-VIZ_PHI_MAX_MESSAGES).forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const role = raw.role === 'user' ? 'user' : 'assistant';
    const msg = {
      role,
      id: (typeof raw.id === 'string' && raw.id) ? raw.id : '',
      text: String(raw.text == null ? '' : raw.text),
      at: Number(raw.at) || 0,
    };
    if (role === 'user') {
      msg.kind = raw.kind === 'fix' ? 'fix' : 'qa';
      msg.chips = Array.isArray(raw.chips) ? raw.chips.filter(Boolean).map((c) => ({
        tagName: String((c && c.tagName) || ''),
        text: String((c && c.text) || ''),
        selector: String((c && c.selector) || ''),
        alive: !(c && c.alive === false),
      })) : [];
      msg.shots = vizPhiShotMeta(raw.shots || []);
    } else {
      msg.kind = (raw.kind === 'fix' || raw.kind === 'notice' || raw.kind === 'error') ? raw.kind : 'qa';
    }
    out.push(msg);
  });
  return out;
}

function _vizPhiNormalizeStored(data) {
  const out = { threads: [], active: '', chips: [], errors: [], ui: _vizPhiDefaultUi() };
  if (!data || typeof data !== 'object') return out;
  if (Array.isArray(data.threads)) {
    data.threads.forEach((raw) => {
      if (!raw || typeof raw !== 'object') return;
      const messages = _vizPhiNormalizeMessageList(raw.messages);
      out.threads.push({
        id: String(raw.id || '') || _vizPhiNewThreadId(),
        title: String(raw.title || '').trim() || _vizPhiTitleFromMessages(messages),
        titleCustom: !!raw.titleCustom,
        at: Number(raw.at) || 0,
        updatedAt: Number(raw.updatedAt) || Number(raw.at) || 0,
        messages,
        pending: false,
        abort: null,
      });
    });
    out.active = String(data.active || '');
  } else if (Array.isArray(data.messages)) {
    // 旧格式 {messages, chips, errors, ui} → 包成一条 t_default 会话
    const messages = _vizPhiNormalizeMessageList(data.messages);
    out.threads.push({
      id: 't_default',
      title: _vizPhiTitleFromMessages(messages),
      titleCustom: false,
      at: 0,
      updatedAt: 0,
      messages,
      pending: false,
      abort: null,
    });
    out.active = 't_default';
  }
  if (Array.isArray(data.chips)) out.chips = data.chips.slice(-VIZ_PHI_MAX_CHIPS);
  if (Array.isArray(data.errors)) out.errors = data.errors.slice(-VIZ_PHI_MAX_ERRORS);
  out.mode = (data.mode === 'qa' || data.mode === 'fix') ? data.mode : 'auto';
  out.ui = _vizPhiNormalizeUi(data.ui);
  return out;
}

function _vizPhiAssignIds(st) {
  if (!st) return;
  let seq = 0;
  (st.threads || []).forEach((t) => {
    (t.messages || []).forEach((m) => {
      const match = /^m_(\d+)$/.exec(String((m && m.id) || ''));
      if (match) seq = Math.max(seq, Number(match[1]));
    });
  });
  st._msgSeq = seq;
  (st.threads || []).forEach((t) => {
    (t.messages || []).forEach((m) => {
      if (m && !m.id) m.id = _vizPhiNewMsgId(st);
    });
  });
}

function _vizPhiAdoptParsed(st, parsed) {
  if (!st || !parsed) return;
  st.threads = Array.isArray(parsed.threads) ? parsed.threads : [];
  if (!st.threads.length) {
    const thread = _vizPhiCreateThread('新会话');
    st.threads.push(thread);
    st.activeThreadId = thread.id;
  } else if (parsed.active && st.threads.some((t) => t && t.id === parsed.active)) {
    st.activeThreadId = parsed.active;
  } else {
    let best = st.threads[0];
    st.threads.forEach((t) => {
      if ((Number(t && t.updatedAt) || 0) > (Number(best && best.updatedAt) || 0)) best = t;
    });
    st.activeThreadId = best ? best.id : '';
  }
  st.chips = Array.isArray(parsed.chips) ? parsed.chips : [];
  st.errors = Array.isArray(parsed.errors) ? parsed.errors : [];
  st.errorKeys = new Set();
  st.errors.forEach((e) => st.errorKeys.add(_vizPhiErrorKey(e)));
  st.mode = (parsed.mode === 'qa' || parsed.mode === 'fix') ? parsed.mode : 'auto';
  st.ui = parsed.ui || _vizPhiDefaultUi();
}

function _vizPhiState(vizId) {
  const id = String(vizId || '');
  let st = _vizPhiStates.get(id);
  if (st) return st;
  const convKey = _vizPhiConvKeyFor(id);
  st = {
    vizId: id,
    convKey,
    threads: [],
    activeThreadId: '',
    chips: [],
    undoStack: [],
    redoStack: [],
    mode: 'auto',
    comparing: false,
    docGen: 0,
    _awaitingReadyGen: 0,
    _postFixCheck: null,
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
    petMode: 'idle',
    celebrateTimer: 0,
    editing: null,        // 仅内存：{ threadId, msgId }
    renamingThreadId: '', // 仅内存：会话列表里正在改名的会话 id
    sourceHint: '',       // 仅内存：上次答疑源码被省略时的提示文案
    _msgSeq: 0,
  };
  let data = null;
  try {
    const raw = localStorage.getItem(vizPhiStorageKey(convKey));
    if (raw) data = JSON.parse(raw);
  } catch (e) { data = null; }
  const parsed = _vizPhiNormalizeStored(data);
  _vizPhiAdoptParsed(st, parsed);
  _vizPhiAssignIds(st);
  _vizPhiTrimThreads(st);
  _vizPhiStates.set(id, st);
  return st;
}

function _vizPhiErrorKey(e) {
  return String((e && e.message) || '') + '|' + String((e && e.stack) || '').slice(0, 200);
}

function _vizPhiMessageForStorage(msg) {
  const role = (msg && msg.role === 'user') ? 'user' : 'assistant';
  const out = {
    role,
    id: String((msg && msg.id) || ''),
    text: String((msg && msg.text == null) ? '' : msg.text),
    at: Number(msg && msg.at) || 0,
  };
  if (role === 'user') {
    out.kind = (msg && msg.kind === 'fix') ? 'fix' : 'qa';
    out.chips = Array.isArray(msg.chips) ? msg.chips.map((c) => ({
      tagName: String((c && c.tagName) || ''),
      text: String((c && c.text) || ''),
      selector: String((c && c.selector) || ''),
      alive: !(c && c.alive === false),
    })) : [];
    out.shots = vizPhiShotMeta(msg.shots || []);
  } else {
    out.kind = (msg && msg.kind) || 'qa';
  }
  return out;
}

function _vizPhiSaveState(st) {
  if (!st) return;
  try {
    const key = vizPhiStorageKey(st.convKey || st.vizId);
    const threads = (Array.isArray(st.threads) ? st.threads : []).slice(0, VIZ_PHI_MAX_THREADS).map((t) => ({
      id: String((t && t.id) || ''),
      title: String((t && t.title) || '').trim() || _vizPhiTitleFromMessages(t && t.messages),
      titleCustom: !!(t && t.titleCustom),
      at: Number(t && t.at) || 0,
      updatedAt: Number(t && t.updatedAt) || Number(t && t.at) || 0,
      messages: (Array.isArray(t && t.messages) ? t.messages : [])
        .slice(-VIZ_PHI_MAX_MESSAGES).map(_vizPhiMessageForStorage),
    }));
    localStorage.setItem(key, JSON.stringify({
      v: 2,
      active: String(st.activeThreadId || ''),
      threads,
      chips: (st.chips || []).slice(-VIZ_PHI_MAX_CHIPS),
      errors: (st.errors || []).slice(-VIZ_PHI_MAX_ERRORS),
      mode: (st.mode === 'qa' || st.mode === 'fix') ? st.mode : 'auto',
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
    if (!_vizPhiThreadPending(st)) _vizPhiSetPetMode(st, 'idle');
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

// 2026-12-16：带 reqId 的请求/响应等待表（长截图驱动滚动、刷新冻结画面用）。
// 桥回传若带 reqId，在 _vizPhiOnMessage 最前头兑付，不再走普通 shot 流程。
const _vizPhiReqWaiters = new Map();
let _vizPhiReqSeq = 0;
function _vizPhiSettleWaiter(reqId, ok, payload) {
  const w = _vizPhiReqWaiters.get(reqId);
  if (!w) return false;
  window.clearTimeout(w.timer);
  _vizPhiReqWaiters.delete(reqId);
  if (ok) w.resolve(payload);
  else w.reject(payload instanceof Error ? payload : new Error(String(payload || '操作失败')));
  return true;
}
function _vizPhiReqBridgeIframe(iframe, cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    let win = null;
    try { win = iframe && iframe.contentWindow; } catch (e) { win = null; }
    if (!win) { reject(new Error('可视化还没加载好')); return; }
    const reqId = 'r' + (++_vizPhiReqSeq) + '_' + Date.now().toString(36);
    const timer = window.setTimeout(() => {
      if (_vizPhiReqWaiters.has(reqId)) _vizPhiSettleWaiter(reqId, false, new Error('操作超时'));
    }, timeoutMs > 0 ? timeoutMs : 20000);
    _vizPhiReqWaiters.set(reqId, { iframe, timer, resolve, reject });
    try {
      win.postMessage(Object.assign({ type: VIZ_PHI_CMD_TYPE, reqId }, cmd), '*');
    } catch (e) {
      _vizPhiSettleWaiter(reqId, false, new Error('无法发送指令'));
    }
  });
}
function _vizPhiReqMount(mount, cmd, timeoutMs) {
  const ctx = _vizPhiResolveMount(mount);
  const iframe = (ctx && ctx.iframe) || (mount && mount.iframe) || null;
  if (!iframe) return Promise.reject(new Error('可视化还没加载好'));
  try {
    if (iframe.hasAttribute('data-viz-id') && typeof _vizMountSrcdoc === 'function') _vizMountSrcdoc(iframe);
  } catch (e) { /* 静态兜底 */ }
  return _vizPhiReqBridgeIframe(iframe, cmd, timeoutMs);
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
    + '<div class="viz-phi-head-btns">'
    + '<button type="button" class="viz-phi-sessions" title="会话" aria-label="会话">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.history) || '☰') + '</button>'
    + '<button type="button" class="viz-phi-new" title="新会话" aria-label="新会话">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.plus) || '+') + '</button>'
    + '<button type="button" class="viz-phi-fold" title="折叠" aria-label="折叠">–</button>'
    + '</div>'
    + '</div>'
    + '<div class="viz-phi-error" hidden>'
    + '<span class="viz-phi-error-text"></span>'
    + '<button type="button" class="viz-phi-error-fix">帮我修</button>'
    + '<button type="button" class="viz-phi-error-toggle">详情</button>'
    + '</div>'
    + '<div class="viz-phi-error-list" hidden></div>'
    + '<div class="viz-phi-msgs" aria-live="polite"></div>'
    + '<div class="viz-phi-thread-list" hidden></div>'
    + '<div class="viz-phi-chips" hidden></div>'
    + '<div class="viz-phi-shots" hidden></div>'
    + '<div class="viz-phi-edit-bar" hidden><span class="viz-phi-edit-text"></span><button type="button" class="viz-phi-edit-cancel">取消</button></div>'
    + '<div class="viz-phi-source-hint" hidden></div>'
    + '<div class="viz-phi-compose">'
    + '<textarea class="viz-phi-input" rows="1" placeholder="提问或修改"></textarea>'
    + '<div class="viz-phi-actions">'
    + '<button type="button" class="viz-phi-mode-btn" title="切换模式" aria-label="切换模式">自动</button>'
    + '<button type="button" class="viz-phi-pick" title="选择元素" aria-label="选择元素">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.pointer) || '◎') + '</button>'
    + '<button type="button" class="viz-phi-shot" title="截图" aria-label="截图">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.camera) || '▣') + '</button>'
    + '<button type="button" class="viz-phi-undo" hidden title="撤销" aria-label="撤销">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.undo) || '↶') + '</button>'
    + '<button type="button" class="viz-phi-redo" hidden title="重做" aria-label="重做">' + ((typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.redo) || '↷') + '</button>'
    + '<button type="button" class="viz-phi-compare" hidden title="对比上一版" aria-label="对比上一版">对比</button>'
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
    threadList: root.querySelector('.viz-phi-thread-list'),
    editBar: root.querySelector('.viz-phi-edit-bar'),
    editText: root.querySelector('.viz-phi-edit-text'),
    editCancel: root.querySelector('.viz-phi-edit-cancel'),
    sourceHint: root.querySelector('.viz-phi-source-hint'),
    view: 'chat',
    chips: root.querySelector('.viz-phi-chips'),
    shots: root.querySelector('.viz-phi-shots'),
    errorBanner: root.querySelector('.viz-phi-error'),
    errorText: root.querySelector('.viz-phi-error-text'),
    errorList: root.querySelector('.viz-phi-error-list'),
    input: root.querySelector('.viz-phi-input'),
    send: root.querySelector('.viz-phi-send'),
    stop: root.querySelector('.viz-phi-stop'),
    modeBtn: root.querySelector('.viz-phi-mode-btn'),
    undo: root.querySelector('.viz-phi-undo'),
    redo: root.querySelector('.viz-phi-redo'),
    compareBtn: root.querySelector('.viz-phi-compare'),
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
    if (target.closest('.viz-phi-sessions')) { _vizPhiToggleThreadList(mount); return; }
    if (target.closest('.viz-phi-new')) { _vizPhiNewThread(mount); return; }
    if (target.closest('.viz-phi-thread-rename-input')) return;
    if (target.closest('.viz-phi-edit-cancel')) { _vizPhiCancelEdit(mount); return; }
    if (target.closest('.viz-phi-send')) { _vizPhiSubmit(mount); return; }
    if (target.closest('.viz-phi-stop')) { _vizPhiStop(); return; }
    if (target.closest('.viz-phi-pick')) { _vizPhiTogglePick(mount); return; }
    if (target.closest('.viz-phi-shot')) { _vizPhiRequestShot(mount); return; }
    if (target.closest('.viz-phi-mode-btn')) { _vizPhiCycleMode(mount); return; }
    if (target.closest('.viz-phi-undo')) { _vizPhiUndo(mount); return; }
    if (target.closest('.viz-phi-redo')) { _vizPhiRedo(mount); return; }
    if (target.closest('.viz-phi-compare')) { _vizPhiToggleCompare(mount); return; }
    const inlineBtn = target.closest('.viz-phi-inline-btn');
    if (inlineBtn) {
      const act = inlineBtn.dataset ? String(inlineBtn.dataset.inlineAct || '') : '';
      const row = inlineBtn.closest('.viz-phi-msg');
      const msgId = row && row.dataset ? String(row.dataset.msgId || '') : '';
      _vizPhiHandleInlineAct(mount, act, msgId);
      return;
    }
    if (target.closest('.viz-phi-error-fix')) { _vizPhiAskFix(mount); return; }
    if (target.closest('.viz-phi-error-toggle')) { _vizPhiToggleErrorList(mount); return; }
    const threadRename = target.closest('.viz-phi-thread-rename');
    if (threadRename) {
      const tid = threadRename.dataset ? String(threadRename.dataset.threadId || '') : '';
      const row = threadRename.closest('.viz-phi-thread-row');
      _vizPhiStartThreadRename(mount, tid || (row && row.dataset ? String(row.dataset.threadId || '') : ''));
      return;
    }
    const threadRenameOk = target.closest('.viz-phi-thread-rename-ok');
    if (threadRenameOk) {
      const row = threadRenameOk.closest('.viz-phi-thread-row');
      const input = row && row.querySelector ? row.querySelector('.viz-phi-thread-rename-input') : null;
      const tid = threadRenameOk.dataset ? String(threadRenameOk.dataset.threadId || '') : '';
      _vizPhiCommitThreadRename(mount, tid || (row && row.dataset ? String(row.dataset.threadId || '') : ''), input ? input.value : '');
      return;
    }
    if (target.closest('.viz-phi-thread-rename-cancel')) {
      _vizPhiCancelThreadRename(mount);
      return;
    }
    const threadDel = target.closest('.viz-phi-thread-del');
    if (threadDel) {
      const tid = threadDel.dataset ? String(threadDel.dataset.threadId || '') : '';
      const row = threadDel.closest('.viz-phi-thread-row');
      _vizPhiDeleteThread(mount, tid || (row && row.dataset ? String(row.dataset.threadId || '') : ''));
      return;
    }
    const threadRow = target.closest('.viz-phi-thread-row');
    if (threadRow) {
      _vizPhiSwitchThread(mount, threadRow.dataset ? String(threadRow.dataset.threadId || '') : '');
      return;
    }
    const msgAct = target.closest('.viz-phi-msg-act');
    if (msgAct) {
      const act = msgAct.dataset ? String(msgAct.dataset.act || '') : '';
      const row = msgAct.closest('.viz-phi-msg');
      const msgId = row && row.dataset ? String(row.dataset.msgId || '') : '';
      _vizPhiHandleMsgAct(mount, act, msgId);
      return;
    }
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
      if (ev.key === 'Escape') {
        const st = _vizPhiState(mount.vizId);
        if (st && st.editing) {
          ev.preventDefault();
          _vizPhiCancelEdit(mount);
        }
        return;
      }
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
  if (ui.collapsed) _vizPhiClearEditing(st);
  _vizPhiSaveState(st);
  _vizPhiApplyCollapse(mount, ui);
  _vizPhiRenderAll(st);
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

// ===== 会话管理 / 消息操作（2026-12-16）=====
function _vizPhiRelTime(ts) {
  const t = Number(ts) || 0;
  if (!t) return '刚刚';
  const diff = Math.max(0, Date.now() - t);
  if (diff < 60000) return '刚刚';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + ' 分钟前';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + ' 小时前';
  const days = Math.floor(hours / 24);
  if (days < 30) return days + ' 天前';
  try {
    const d = new Date(t);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  } catch (e) { return '较早'; }
}

function _vizPhiClearEditing(st) {
  if (st) {
    st.editing = null;
    st.renamingThreadId = '';
  }
  if (!st) return;
  _vizPhiMountsOf(st.vizId).forEach((m) => {
    if (!m || !m.input) return;
    m.input.value = '';
    m.input.placeholder = '提问或修改';
    _vizPhiGrowInput(m.input);
  });
}

function _vizPhiToggleThreadList(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  mount.view = (mount.view === 'list') ? 'chat' : 'list';
  _vizPhiClearEditing(st);
  _vizPhiRenderAll(st);
}

function _vizPhiNewThread(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const active = _vizPhiActiveThread(st);
  if (active && Array.isArray(active.messages) && active.messages.length) {
    const thread = _vizPhiCreateThread('新会话');
    st.threads.push(thread);
    st.activeThreadId = thread.id;
    _vizPhiTrimThreads(st);
  } else {
    return; // 当前会话无消息：什么都不做
  }
  st.sourceHint = '';
  _vizPhiClearEditing(st);
  _vizPhiMountsOf(st.vizId).forEach((m) => { if (m) m.view = 'chat'; });
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

function _vizPhiStartThreadRename(mount, threadId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const id = String(threadId || '');
  if (!id || !st.threads.some((t) => t && t.id === id)) return;
  st.renamingThreadId = id;
  _vizPhiRenderAll(st);
  const input = mount.threadList && mount.threadList.querySelector
    ? mount.threadList.querySelector('.viz-phi-thread-rename-input') : null;
  if (input && typeof input.focus === 'function') {
    try {
      input.focus();
      if (typeof input.select === 'function') input.select();
    } catch (e) { /* 合成环境 */ }
  }
}

function _vizPhiCommitThreadRename(mount, threadId, value) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const id = String(threadId || '');
  const thread = st.threads.find((t) => t && t.id === id);
  if (st.renamingThreadId === id) st.renamingThreadId = '';
  if (!thread) { _vizPhiRenderAll(st); return; }
  const prev = String(thread.title || '').trim() || _vizPhiTitleFromMessages(thread.messages);
  const next = vizPhiThreadRenameTitle(value);
  if (next && next !== prev) {
    thread.title = next;
    thread.titleCustom = true;
    _vizPhiSaveState(st);
  }
  _vizPhiRenderAll(st);
}

function _vizPhiCancelThreadRename(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  st.renamingThreadId = '';
  _vizPhiRenderAll(st);
}

function _vizPhiSwitchThread(mount, threadId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const id = String(threadId || '');
  if (!id || !st.threads.some((t) => t && t.id === id)) return;
  st.activeThreadId = id;
  st.sourceHint = '';
  _vizPhiClearEditing(st);
  _vizPhiMountsOf(st.vizId).forEach((m) => { if (m) m.view = 'chat'; });
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

function _vizPhiDeleteThread(mount, threadId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const id = String(threadId || '');
  const target = st.threads.find((t) => t && t.id === id);
  if (!target) return;
  try { if (target.abort) target.abort.abort(); } catch (e) { /* 已结束 */ }
  target.pending = false;
  const wasActive = st.activeThreadId === id;
  st.threads = st.threads.filter((t) => t !== target);
  if (!st.threads.length) {
    const thread = _vizPhiCreateThread('新会话');
    st.threads.push(thread);
    st.activeThreadId = thread.id;
  } else if (wasActive || !st.threads.some((t) => t && t.id === st.activeThreadId)) {
    let best = st.threads[0];
    st.threads.forEach((t) => {
      if ((Number(t.updatedAt) || Number(t.at) || 0) > (Number(best.updatedAt) || Number(best.at) || 0)) best = t;
    });
    st.activeThreadId = best.id;
  }
  if (st.renamingThreadId === id) st.renamingThreadId = '';
  if (wasActive || (st.editing && st.editing.threadId === id)) {
    _vizPhiClearEditing(st);
    st.sourceHint = '';
  }
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

function _vizPhiCopyFallback(text, done) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    if (typeof ta.select === 'function') ta.select();
    let ok = false;
    try { ok = document.execCommand && document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (ok !== false) done();
  } catch (e) { /* 复制失败静默 */ }
}

function _vizPhiCopyText(text) {
  const s = String(text || '');
  if (!s) return;
  const done = () => { if (typeof showToast === 'function') showToast('已复制'); };
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(s).then(done, () => _vizPhiCopyFallback(s, done));
      return;
    }
  } catch (e) { /* 继续兜底 */ }
  _vizPhiCopyFallback(s, done);
}

function _vizPhiStartEdit(mount, msgId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  const id = String(msgId || '');
  const msg = (thread.messages || []).find((m) => m && m.id === id);
  if (!msg || msg.role !== 'user') return;
  st.editing = { threadId: thread.id, msgId: msg.id };
  st.renamingThreadId = '';
  _vizPhiActiveMount = mount;
  _vizPhiMountsOf(st.vizId).forEach((m) => {
    if (!m) return;
    if (m.view === 'list') m.view = 'chat';
    if (m.input) {
      m.input.value = String(msg.text || '');
      _vizPhiGrowInput(m.input);
    }
  });
  _vizPhiRenderAll(st);
  if (mount.input && typeof mount.input.focus === 'function') {
    try { mount.input.focus(); } catch (e) { /* 合成环境 */ }
  }
}

function _vizPhiCancelEdit(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  _vizPhiClearEditing(st);
  _vizPhiRenderAll(st);
}

function _vizPhiHandleMsgAct(mount, act, msgId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread) return;
  const id = String(msgId || '');
  if (act === 'edit') {
    _vizPhiStartEdit(mount, id);
    return;
  }
  const msg = (thread.messages || []).find((m) => m && m.id === id) || _vizPhiFindMsgById(st, id);
  if (!msg) return;
  if (act === 'copy') {
    _vizPhiCopyText(msg.text || '');
    return;
  }
  if (act === 'repeat') {
    _vizPhiRegenerate(mount, id);
  }
}

function _vizPhiRegenerate(mount, msgId) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  const msgs = Array.isArray(thread.messages) ? thread.messages : [];
  if (!msgs.length) return;
  const last = msgs[msgs.length - 1];
  if (!last || last.id !== String(msgId || '') || last.role !== 'assistant'
    || last.kind !== 'qa' || last.streaming) return;
  let userIdx = -1;
  for (let i = msgs.length - 2; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === 'user') { userIdx = i; break; }
  }
  if (userIdx < 0) return;
  const userMsg = msgs[userIdx];
  let shots = [];
  if (Array.isArray(userMsg.shots) && userMsg.shots.length) {
    if (!Array.isArray(userMsg._shotsData) || !userMsg._shotsData.length) {
      if (typeof showToast === 'function') showToast('原截图已失效，请重新截图');
      return;
    }
    shots = userMsg._shotsData.slice(0, VIZ_PHI_MAX_SHOTS);
  }
  if (!_vizPhiShotsGuard(st, shots, thread)) return;
  msgs.pop();
  st.sourceHint = '';
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  _vizPhiRun(st, userMsg.text, shots, {
    thread: thread,
    triggerMsg: userMsg,
    chips: userMsg.chips || [],
  }).catch(() => {});
}

// 编辑态提交：先算编辑计划（是否需回退改图），快照/截图校验通过才回退并截断，
// 然后把编辑后的文本按原意图规则重跑（2026-12-16）。
async function _vizPhiSubmitEdit(mount, st, thread, text) {
  const editing = st.editing;
  if (!editing || editing.threadId !== thread.id) {
    _vizPhiClearEditing(st);
    _vizPhiRenderAll(st);
    return;
  }
  if (thread.pending) return;
  const plan = vizPhiEditPlan(thread, editing.msgId);
  if (!plan.ok) {
    if (plan.reason === 'no-snapshot') {
      if (typeof showToast === 'function') showToast('之后改过图且已无法回退，请新开会话或直接说新的改法');
    } else if (plan.reason === 'busy') {
      // 当前线程仍在回答，忽略
    } else {
      _vizPhiClearEditing(st);
      _vizPhiRenderAll(st);
    }
    return;
  }
  const target = thread.messages[plan.removeFrom];
  if (!target) {
    _vizPhiClearEditing(st);
    _vizPhiRenderAll(st);
    return;
  }
  let shots = [];
  if (Array.isArray(target.shots) && target.shots.length) {
    if (!Array.isArray(target._shotsData) || !target._shotsData.length) {
      if (typeof showToast === 'function') showToast('原截图已失效，请重新截图');
      return;
    }
    shots = target._shotsData.slice(0, VIZ_PHI_MAX_SHOTS);
  }
  if (!_vizPhiShotsGuard(st, shots, thread)) return;
  if (plan.rollbackFixMsgIds.length) {
    const rb = await vizPhiRollbackToBefore(st, plan.rollbackFixMsgIds);
    if (!rb || !rb.ok) {
      _vizPhiAssistantNotice(st, '回退没写回去：' + vizPhiWriteBackErrorText(rb && rb.reason), 'error', thread);
      return;
    }
  }
  const wasFirstUser = (function () {
    for (let i = 0; i < plan.removeFrom; i++) {
      if (thread.messages[i] && thread.messages[i].role === 'user') return false;
    }
    return true;
  })();
  target.text = String(text || '');
  target.at = Date.now();
  target.kind = 'qa';
  target.id = target.id || _vizPhiNewMsgId(st);
  delete target._before;
  thread.messages = thread.messages.slice(0, plan.removeFrom).concat(target);
  if (wasFirstUser && !thread.titleCustom) thread.title = vizPhiThreadTitle(target.text);
  thread.updatedAt = Date.now();
  st.editing = null;
  _vizPhiMountsOf(st.vizId).forEach((m) => {
    if (m && m.input) {
      m.input.value = '';
      _vizPhiGrowInput(m.input);
    }
  });
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, target.text, shots, {
    thread: thread,
    triggerMsg: target,
    chips: target.chips || [],
  });
}

// ===== 面板渲染（同一 state 的每个场景各渲染一份；消息/标签/错误共用） =====
function _vizPhiRenderAll(st) {
  if (!st) return;
  _vizPhiMountsOf(st.vizId).forEach((mount) => _vizPhiRenderMount(mount, st));
}

function _vizPhiRenderMount(mount, st) {
  if (!mount || !st) return;
  _vizPhiRenderThreadList(mount, st);
  _vizPhiRenderMessages(mount, st);
  _vizPhiRenderEditBar(mount, st);
  _vizPhiRenderSourceHint(mount, st);
  _vizPhiRenderChips(mount, st);
  _vizPhiRenderShots(mount, st);
  _vizPhiRenderErrors(mount, st);
  _vizPhiRenderComposer(mount, st);
  _vizPhiSetPetMode(st, st.petMode || 'idle');
  // 空态收起后窗口会随消息长高：重排后重新夹紧位置，别让底边跑出视口。
  _vizPhiSchedulePlace();
}

function _vizPhiIconSvg(name, fallback) {
  try {
    if (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG[name]) return UI_ICON_SVG[name];
  } catch (e) { /* 图标降级 */ }
  return fallback || '';
}

function _vizPhiSetBtnIcon(btn, name, fallback) {
  const svg = _vizPhiIconSvg(name, '');
  if (typeof svg === 'string' && svg.indexOf('<') === 0) btn.innerHTML = svg;
  else btn.textContent = String(fallback || '');
}

function _vizPhiRenderThreadList(mount, st) {
  const wrap = mount && mount.threadList;
  if (!wrap) return;
  const isList = mount.view === 'list';
  wrap.hidden = !isList;
  wrap.innerHTML = '';
  if (!isList) return;
  const threads = (Array.isArray(st.threads) ? st.threads : []).slice().sort((a, b) => {
    const ta = Number(a && a.updatedAt) || Number(a && a.at) || 0;
    const tb = Number(b && b.updatedAt) || Number(b && b.at) || 0;
    return tb - ta;
  });
  if (st.renamingThreadId && !threads.some((t) => t && t.id === st.renamingThreadId)) {
    st.renamingThreadId = '';
  }
  threads.forEach((t) => {
    if (!t) return;
    const tid = String(t.id || '');
    const titleText = String(t.title || '').trim() || _vizPhiTitleFromMessages(t.messages);
    const isRenaming = !!st.renamingThreadId && st.renamingThreadId === tid;
    const row = document.createElement('div');
    row.className = 'viz-phi-thread-row' + (tid === st.activeThreadId ? ' active' : '')
      + (isRenaming ? ' renaming' : '');
    row.dataset.threadId = tid;
    if (isRenaming) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'viz-phi-thread-rename-input';
      input.maxLength = VIZ_PHI_MAX_THREAD_TITLE;
      input.value = titleText;
      input.placeholder = '会话名';
      input.setAttribute('aria-label', '会话名');
      const finish = (ok) => {
        if (st.renamingThreadId !== tid) return;
        if (ok) _vizPhiCommitThreadRename(mount, tid, input.value);
        else _vizPhiCancelThreadRename(mount);
      };
      input.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'viz-phi-thread-rename-ok';
      ok.dataset.threadId = tid;
      ok.title = '保存';
      ok.setAttribute('aria-label', '保存');
      _vizPhiSetBtnIcon(ok, 'check', '✓');
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'viz-phi-thread-rename-cancel';
      cancel.dataset.threadId = tid;
      cancel.title = '取消';
      cancel.setAttribute('aria-label', '取消');
      _vizPhiSetBtnIcon(cancel, 'close', '×');
      // 按下按钮时别让输入框先失焦触发 blur 保存/重渲染，否则「取消」会被吃成保存。
      [ok, cancel].forEach((btn) => btn.addEventListener('mousedown', (ev) => ev.preventDefault()));
      row.appendChild(input);
      row.appendChild(ok);
      row.appendChild(cancel);
      wrap.appendChild(row);
      return;
    }
    const main = document.createElement('div');
    main.className = 'viz-phi-thread-main';
    const title = document.createElement('div');
    title.className = 'viz-phi-thread-title';
    title.textContent = titleText;
    const meta = document.createElement('div');
    meta.className = 'viz-phi-thread-meta';
    const count = Array.isArray(t.messages) ? t.messages.length : 0;
    meta.textContent = _vizPhiRelTime(Number(t.updatedAt) || Number(t.at) || Date.now()) + ' · ' + count + ' 条';
    main.appendChild(title);
    main.appendChild(meta);
    const acts = document.createElement('div');
    acts.className = 'viz-phi-thread-acts';
    const ren = document.createElement('button');
    ren.type = 'button';
    ren.className = 'viz-phi-thread-rename';
    ren.dataset.threadId = tid;
    ren.title = '重命名会话';
    ren.setAttribute('aria-label', '重命名会话');
    _vizPhiSetBtnIcon(ren, 'pencil', '✎');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'viz-phi-thread-del';
    del.dataset.threadId = tid;
    del.title = '删除会话';
    del.setAttribute('aria-label', '删除会话');
    del.textContent = '×';
    acts.appendChild(ren);
    acts.appendChild(del);
    row.appendChild(main);
    row.appendChild(acts);
    wrap.appendChild(row);
  });
}

function _vizPhiRenderEditBar(mount, st) {
  const bar = mount && mount.editBar;
  if (!bar) return;
  const thread = _vizPhiActiveThread(st);
  const editing = (st.editing && thread && st.editing.threadId === thread.id
    && mount.view !== 'list') ? st.editing : null;
  bar.hidden = !editing;
  if (!editing || !mount.editText) return;
  const msgs = Array.isArray(thread.messages) ? thread.messages : [];
  const idx = msgs.findIndex((m) => m && m.id === editing.msgId);
  const after = idx >= 0 ? msgs.length - idx - 1 : 0;
  mount.editText.textContent = '正在编辑' + (after > 0 ? ' · 丢弃后续 ' + after + ' 条' : '');
}

function _vizPhiRenderSourceHint(mount, st) {
  const el = mount && mount.sourceHint;
  if (!el) return;
  const thread = _vizPhiActiveThread(st);
  const hasMsgs = !!(thread && Array.isArray(thread.messages) && thread.messages.length);
  const show = mount.view !== 'list' && hasMsgs && !!st.sourceHint;
  el.hidden = !show;
  el.textContent = show ? String(st.sourceHint) : '';
}

function _vizPhiRenderMessages(mount, st) {
  const list = mount.msgs;
  if (!list) return;
  const thread = _vizPhiActiveThread(st);
  const messages = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
  list.innerHTML = '';
  if (mount.view === 'list') {
    list.hidden = true;
    return;
  }
  list.hidden = false;
  if (!messages.length) {
    // 空态不写说明段（AGENTS.md UI 文案口径）：没消息就把消息区收起来，
    // 只靠 placeholder 承担引导，窗口保持紧凑。
    list.hidden = true;
    return;
  }
  const pending = _vizPhiThreadPending(st);
  const lastIdx = messages.length - 1;
  messages.forEach((msg, idx) => {
    if (!msg) return;
    const row = document.createElement('div');
    row.className = 'viz-phi-msg ' + (msg.role === 'user' ? 'user' : 'assistant') + (msg.kind === 'error' ? ' error' : '') + (msg.kind === 'notice' ? ' notice' : '');
    if (msg.id) row.dataset.msgId = String(msg.id);
    // 气泡与悬停操作拆成兄弟节点：操作钮在气泡外侧（不压在气泡/正文上）。
    const bubble = document.createElement('div');
    bubble.className = 'viz-phi-msg-bubble';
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
    bubble.appendChild(text);
    if (msg.role === 'user' && Array.isArray(msg.chips) && msg.chips.length) {
      const tags = document.createElement('div');
      tags.className = 'viz-phi-msg-chips';
      msg.chips.forEach((c) => {
        const tag = document.createElement('span');
        tag.className = 'viz-phi-msg-chip';
        tag.textContent = (c.tagName || 'ELEMENT') + (c.text ? ' · ' + c.text : '');
        tags.appendChild(tag);
      });
      bubble.appendChild(tags);
    }
    if (msg.role === 'user' && Array.isArray(msg.shots) && msg.shots.length) {
      const tags = document.createElement('div');
      tags.className = 'viz-phi-msg-chips';
      const tag = document.createElement('span');
      tag.className = 'viz-phi-msg-chip viz-phi-msg-shot';
      let longCount = 0;
      let longSegs = 0;
      let normalCount = 0;
      msg.shots.forEach((sh) => {
        if (sh && sh.long) {
          longCount++;
          longSegs += Math.max(1, Math.round(Number(sh.segmentCount) || 1));
        } else {
          normalCount++;
        }
      });
      tag.textContent = longCount
        ? ('长图 ' + longCount + ' 张（' + longSegs + ' 段）' + (normalCount ? ' ＋ 截图 ×' + normalCount : ''))
        : ('截图 ×' + normalCount);
      tags.appendChild(tag);
      bubble.appendChild(tags);
    }
    if (msg.role === 'assistant' && Array.isArray(msg.inlineActions) && msg.inlineActions.length) {
      const bar = document.createElement('div');
      bar.className = 'viz-phi-inline-acts';
      msg.inlineActions.forEach((item) => {
        if (!item || !item.act || !item.label) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'viz-phi-inline-btn' + (item.primary ? ' primary' : '');
        b.dataset.inlineAct = String(item.act);
        b.textContent = String(item.label);
        if (pending) b.disabled = true;
        bar.appendChild(b);
      });
      if (bar.childNodes.length) bubble.appendChild(bar);
    }
    row.appendChild(bubble);
    const acts = document.createElement('div');
    acts.className = 'viz-phi-msg-acts';
    let actCount = 0;
    const addAct = (act, iconName, fallback, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'viz-phi-msg-act';
      btn.dataset.act = act;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      _vizPhiSetBtnIcon(btn, iconName, fallback);
      acts.appendChild(btn);
      actCount++;
    };
    if (msg.role === 'user') {
      if (!pending) addAct('edit', 'pencil', '✎', '编辑');
    } else {
      addAct('copy', 'copy', '⧉', '复制');
      if (msg.kind === 'qa' && idx === lastIdx && !msg.streaming && !pending) {
        addAct('repeat', 'repeat', '↻', '重新生成');
      }
    }
    if (actCount) row.appendChild(acts);
    list.appendChild(row);
  });
  list.scrollTop = list.scrollHeight;
}

function _vizPhiUpdateStreaming(st, msg, threadId) {
  const active = _vizPhiActiveThread(st);
  const activeId = active ? active.id : '';
  const tid = threadId || activeId;
  if (tid !== activeId) return;
  const msgId = msg && msg.id ? String(msg.id) : '';
  _vizPhiMountsOf(st.vizId).forEach((mount) => {
    if (!mount.msgs || mount.view === 'list') return;
    let row = null;
    const rows = mount.msgs.querySelectorAll('.viz-phi-msg.assistant');
    if (msgId) {
      for (let i = 0; i < rows.length; i++) {
        const rid = rows[i].dataset ? String(rows[i].dataset.msgId || '') : '';
        if (rid === msgId) { row = rows[i]; break; }
      }
    } else if (rows.length) {
      row = rows[rows.length - 1];
    }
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
    thumb.title = shot.long ? '重新编辑长截图' : '重新标注';
    const img = document.createElement('img');
    img.src = shot.dataUrl;
    img.alt = shot.long ? '长截图附件' : '截图附件';
    img.loading = 'lazy';
    thumb.appendChild(img);
    if (shot.long) {
      const badge = document.createElement('span');
      badge.className = 'viz-phi-shot-badge';
      const n = Array.isArray(shot.segments) && shot.segments.length
        ? shot.segments.length
        : Math.max(1, Math.round(Number(shot.segmentCount) || 1));
      badge.textContent = '长图·' + n + '段';
      thumb.appendChild(badge);
    }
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
  if (list.length) {
    const problem = vizPhiShotPayloadProblem(list);
    if (problem) {
      const warn = document.createElement('div');
      warn.className = 'viz-phi-shots-warn';
      warn.setAttribute('role', 'alert');
      warn.textContent = problem;
      warn.title = problem;
      wrap.appendChild(warn);
    }
  }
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

const VIZ_PHI_MODES = [
  { id: 'auto', label: '自动', placeholder: '提问或修改', title: '自动识别模式' },
  { id: 'qa', label: '问答', placeholder: '仅答疑，不会改图', title: '仅问答模式' },
  { id: 'fix', label: '改图', placeholder: '直接改图，跳过意图判断', title: '直接改图模式' },
];

function _vizPhiModeInfo(mode) {
  return VIZ_PHI_MODES.find((m) => m.id === mode) || VIZ_PHI_MODES[0];
}

function _vizPhiCycleMode(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const idx = VIZ_PHI_MODES.findIndex((m) => m.id === (st.mode || 'auto'));
  const next = VIZ_PHI_MODES[(idx + 1) % VIZ_PHI_MODES.length];
  st.mode = next.id;
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

function _vizPhiRenderComposer(mount, st) {
  if (!mount) return;
  const pending = _vizPhiThreadPending(st);
  const modeInfo = _vizPhiModeInfo(st.mode);
  if (mount.modeBtn) {
    mount.modeBtn.textContent = modeInfo.label;
    mount.modeBtn.title = modeInfo.title;
    mount.modeBtn.dataset.mode = modeInfo.id;
    mount.modeBtn.disabled = pending;
  }
  if (mount.send) mount.send.disabled = pending;
  if (mount.stop) mount.stop.hidden = !pending;
  if (mount.undo) mount.undo.hidden = pending || !st.undoStack.length;
  if (mount.redo) mount.redo.hidden = pending || !(Array.isArray(st.redoStack) && st.redoStack.length);
  if (mount.compareBtn) {
    mount.compareBtn.hidden = pending || !st.undoStack.length;
    mount.compareBtn.classList.toggle('active', !!st.comparing);
    mount.compareBtn.textContent = st.comparing ? '回改后' : '对比';
    mount.compareBtn.title = st.comparing ? '退出对比' : '对比上一版';
  }
  if (mount.input) {
    mount.input.disabled = pending;
    if (!st.editing) mount.input.placeholder = modeInfo.placeholder;
  }
  if (mount.pick) mount.pick.classList.toggle('active', !!st.selectOn);
  if (mount.shotBtn) {
    mount.shotBtn.disabled = pending || st.shotPending;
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

// ===== 截图 + 标注（第 4 期；2026-12-16 改为 QQ/微信式选区）=====
// 自动截图：父侧发 `{op:'shot'}`，桥内 SnapDOM 栅格化后回传 dataURL；
// 父页面把画面冻结在 iframe 原位、压暗四周，拖框选区后就地标注（矩形/椭圆/
// 箭头/画笔/文字/马赛克/撤销/复制/完成），不再进 Painterro 大窗。
// 自动截图不可用时（CSP/组件加载失败）仍可直接 Ctrl+V 粘贴截图，走同一个编辑器。

const VIZ_PHI_SHOT_MIN_SEL = 12;    // 选区最小边长（屏幕 px）
const VIZ_PHI_SHOT_COLORS = ['#e53935', '#f9a825', '#43a047', '#1e88e5', '#111827', '#ffffff'];
const VIZ_PHI_SHOT_TOOLS = ['move', 'rect', 'ellipse', 'arrow', 'pen', 'text', 'mosaic'];

let _vizPhiShotSession = null;      // 同一时刻只开一个截图编辑器
let _vizPhiLongCapture = null;      // 长截图滚动作业（同一时刻只一个）
let _vizPhiShotFontCache = '';

function _vizPhiShotDataOk(url, maxLen) {
  const s = String(url || '');
  return /^data:image\/(?:png|jpeg|webp);base64,/.test(s) && s.length <= maxLen;
}

function _vizPhiShotFromRaw(raw) {
  if (!raw) return null;
  const dataUrl = String(raw.dataUrl || '');
  if (!_vizPhiShotDataOk(dataUrl, VIZ_PHI_SHOT_RAW_MAX)) return null;
  const shot = {
    id: 'shot_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    dataUrl,
    width: Math.max(0, Math.round(Number(raw.width) || 0)),
    height: Math.max(0, Math.round(Number(raw.height) || 0)),
    source: raw.source === 'paste' ? 'paste' : 'auto',
    at: Number(raw.at) || Date.now(),
  };
  const attach = String(raw.attachDataUrl || '');
  if (_vizPhiShotDataOk(attach, VIZ_PHI_SHOT_DATAURL_MAX)) shot.attachDataUrl = attach;
  if (Array.isArray(raw.segments)) {
    const segs = [];
    raw.segments.forEach((seg) => {
      if (!seg) {
        segs.push({ dataUrl: '', width: 0, height: 0 });
        return;
      }
      const url = String(seg.dataUrl || '');
      // 保留占位，不在解析阶段静默丢段；缺失/非法段由发送前守卫明确报错。
      segs.push({
        dataUrl: _vizPhiShotDataOk(url, VIZ_PHI_SHOT_DATAURL_MAX) ? url : '',
        width: Math.max(0, Math.round(Number(seg.width) || 0)),
        height: Math.max(0, Math.round(Number(seg.height) || 0)),
      });
    });
    if (segs.length) {
      shot.segments = segs;
      shot.long = true;
      shot.segmentCount = Math.max(segs.length, Math.round(Number(raw.segmentCount) || 0));
    }
  }
  if (raw.long) {
    shot.long = true;
    shot.segmentCount = Math.max(1, Math.round(Number(raw.segmentCount) || (shot.segments ? shot.segments.length : 1)));
  }
  if (raw.meta && typeof raw.meta === 'object') {
    try { shot.meta = JSON.parse(JSON.stringify(raw.meta)); } catch (e) { /* 桥元信息只是增强 */ }
  }
  return shot;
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
  if (_vizPhiThreadPending(st)) return;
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
  if (shot.long) _vizPhiShotOpenLong(mount, shot, idx);
  else _vizPhiShotOpen(mount, shot, idx, false);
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
    _vizPhiShotOpen(mount, shot, -1, false);
  });
}

async function _vizPhiShotFromFile(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const box = vizPhiShotEditFit(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = box.w;
    canvas.height = box.h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, box.w, box.h);
    ctx.drawImage(bitmap, 0, 0, box.w, box.h);
    try { bitmap.close(); } catch (e) { /* 已释放 */ }
    const enc = _vizPhiShotEncodeEdit(canvas);
    if (!enc) return null;
    return {
      dataUrl: enc.dataUrl,
      width: enc.width,
      height: enc.height,
      source: 'paste',
    };
  } catch (e) {
    return null;
  }
}

// 编辑底图编码：优先无损 PNG；极端复杂/超大才退 JPEG q0.95，仍超内存上限再等比缩。
// 这是父页面手里继续裁剪/标注的高清底图，草稿不进服务端请求（附件另压）。
function _vizPhiShotEncodeEdit(canvas) {
  if (!canvas) return null;
  let work = canvas;
  for (let round = 0; round < 5 && work; round++) {
    let url = '';
    let mime = 'image/png';
    try { url = work.toDataURL('image/png'); } catch (e) { url = ''; }
    if (!_vizPhiShotDataOk(url, VIZ_PHI_SHOT_RAW_MAX)) {
      mime = 'image/jpeg';
      try { url = work.toDataURL('image/jpeg', 0.95); } catch (e) { url = ''; }
    }
    if (_vizPhiShotDataOk(url, VIZ_PHI_SHOT_RAW_MAX)) {
      return { dataUrl: url, mime, width: Math.max(1, work.width), height: Math.max(1, work.height) };
    }
    if (round === 4) break;
    const next = document.createElement('canvas');
    next.width = Math.max(1, Math.round(work.width * 0.82));
    next.height = Math.max(1, Math.round(work.height * 0.82));
    const g = next.getContext('2d');
    if (!g) break;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, next.width, next.height);
    g.drawImage(work, 0, 0, next.width, next.height);
    work = next;
  }
  return null;
}

// 送模型的附件编码：与编辑底图分开，质量 0.9 起步；超 8M 逐档降质/缩图，
// 保证每张都塞得进服务端单图上限，不静默丢图。
function _vizPhiShotEncodeJpeg(canvas) {
  let work = canvas;
  for (let round = 0; round < 5 && work; round++) {
    let q = VIZ_PHI_SHOT_ATTACH_QUALITY;
    while (q >= 0.49) {
      let url = '';
      try { url = work.toDataURL('image/jpeg', q); } catch (e) { url = ''; }
      if (_vizPhiShotDataOk(url, VIZ_PHI_SHOT_DATAURL_MAX) && /^data:image\/jpeg;base64,/.test(url)) return url;
      q = Math.round((q - 0.1) * 100) / 100;
    }
    if (round === 4) break;
    const next = document.createElement('canvas');
    next.width = Math.max(1, Math.round(work.width * 0.82));
    next.height = Math.max(1, Math.round(work.height * 0.82));
    const g = next.getContext('2d');
    if (!g) break;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, next.width, next.height);
    g.drawImage(work, 0, 0, next.width, next.height);
    work = next;
  }
  return '';
}

function _vizPhiShotAttachJpeg(canvas) {
  if (!canvas) return '';
  const box = vizPhiFitShot(canvas.width, canvas.height, VIZ_PHI_SHOT_ATTACH_MAX_EDGE);
  if (box.w === canvas.width && box.h === canvas.height) return _vizPhiShotEncodeJpeg(canvas);
  const scaled = document.createElement('canvas');
  scaled.width = box.w;
  scaled.height = box.h;
  const g = scaled.getContext('2d');
  if (!g) return '';
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, box.w, box.h);
  g.drawImage(canvas, 0, 0, box.w, box.h);
  return _vizPhiShotEncodeJpeg(scaled);
}

// 长截图附件：宽压到 1800 内，再从上到下均分成可读高度的 JPEG 段（顺序即阅读顺序）。
function _vizPhiShotLongSegments(canvas) {
  if (!canvas) return null;
  const plan = vizPhiShotSegmentPlan(canvas.width, canvas.height);
  let scaled = canvas;
  if (canvas.width !== plan.width || canvas.height !== plan.height) {
    scaled = document.createElement('canvas');
    scaled.width = plan.width;
    scaled.height = plan.height;
    const g = scaled.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, plan.width, plan.height);
    g.drawImage(canvas, 0, 0, plan.width, plan.height);
  }
  const segs = [];
  for (let i = 0; i < plan.count; i++) {
    const y = i * plan.segmentHeight;
    const h = Math.min(plan.segmentHeight, plan.height - y);
    if (h <= 0) break;
    const slice = document.createElement('canvas');
    slice.width = plan.width;
    slice.height = h;
    const g = slice.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, slice.width, slice.height);
    g.drawImage(scaled, 0, y, plan.width, h, 0, 0, plan.width, h);
    const url = _vizPhiShotEncodeJpeg(slice);
    if (!url) return null;
    segs.push({ dataUrl: url, width: slice.width, height: slice.height });
  }
  return segs.length ? segs : null;
}

// --- 纯几何（冒烟直测）：屏幕坐标/图片坐标互算，不碰 DOM ---
function vizPhiShotRect(x1, y1, x2, y2) {
  const ax = Number(x1) || 0;
  const ay = Number(y1) || 0;
  const bx = Number(x2) || 0;
  const by = Number(y2) || 0;
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

function vizPhiShotClampRect(rect, bounds) {
  if (!rect || !bounds) return null;
  const bx = Number(bounds.x) || 0;
  const by = Number(bounds.y) || 0;
  const bw = Math.max(0, Number(bounds.w) || 0);
  const bh = Math.max(0, Number(bounds.h) || 0);
  const x1 = Math.max(bx, Math.min(Number(rect.x) || 0, bx + bw));
  const y1 = Math.max(by, Math.min(Number(rect.y) || 0, by + bh));
  const x2 = Math.max(x1, Math.min((Number(rect.x) || 0) + (Number(rect.w) || 0), bx + bw));
  const y2 = Math.max(y1, Math.min((Number(rect.y) || 0) + (Number(rect.h) || 0), by + bh));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function vizPhiShotContainRect(iw, ih, vw, vh, pad) {
  const W = Math.max(1, Number(iw) || 1);
  const H = Math.max(1, Number(ih) || 1);
  const VW = Math.max(1, Number(vw) || 1);
  const VH = Math.max(1, Number(vh) || 1);
  const p = Math.max(0, Number(pad) || 0);
  const scale = Math.min(1,
    Math.max(0.01, (VW - p * 2) / W),
    Math.max(0.01, (VH - p * 2) / H));
  const w = Math.max(1, Math.round(W * scale));
  const h = Math.max(1, Math.round(H * scale));
  return { x: Math.round((VW - w) / 2), y: Math.round((VH - h) / 2), w, h };
}

// 冻结画面放哪：优先贴 iframe 原位（至少露出四成才用），否则居中适配。
function vizPhiShotImageRect(anchor, iw, ih, vw, vh) {
  const W = Math.max(1, Number(iw) || 1);
  const H = Math.max(1, Number(ih) || 1);
  const VW = Math.max(1, Number(vw) || 1);
  const VH = Math.max(1, Number(vh) || 1);
  const a = anchor && Number(anchor.w) > 0 && Number(anchor.h) > 0 ? anchor : null;
  if (a) {
    const inter = vizPhiShotClampRect({ x: a.x, y: a.y, w: a.w, h: a.h }, { x: 0, y: 0, w: VW, h: VH });
    if (inter && inter.w >= Math.min(120, Number(a.w) * 0.4) && inter.h >= Math.min(90, Number(a.h) * 0.4)) {
      // 以截图比例为准：可见区截图通常与 iframe 同尺寸；万一有边框/缩放差异，
      // 居中留边而不是拉伸（变形比留 1px 边更糟）。
      const scale = Math.min(Number(a.w) / W, Number(a.h) / H);
      const w = Math.max(1, Math.round(W * scale));
      const h = Math.max(1, Math.round(H * scale));
      return {
        x: Math.round((Number(a.x) || 0) + (Number(a.w) - w) / 2),
        y: Math.round((Number(a.y) || 0) + (Number(a.h) - h) / 2),
        w,
        h,
      };
    }
  }
  return vizPhiShotContainRect(W, H, VW, VH, 48);
}

// 工具条默认贴选区右下角外侧；下方放不下就翻到上方，左右夹在视口内。
function vizPhiShotBarPos(sel, vw, vh, bw, bh, gap) {
  const VW = Math.max(1, Number(vw) || 1);
  const VH = Math.max(1, Number(vh) || 1);
  const BW = Math.max(1, Number(bw) || 1);
  const BH = Math.max(1, Number(bh) || 1);
  const g = Math.max(0, Number(gap) || 0);
  const margin = 8;
  let x = Math.round((Number(sel.x) || 0) + (Number(sel.w) || 0) - BW);
  let y = Math.round((Number(sel.y) || 0) + (Number(sel.h) || 0) + g);
  if (y + BH > VH - margin) y = Math.round((Number(sel.y) || 0) - BH - g);
  if (y < margin) y = margin;
  x = Math.max(margin, Math.min(x, VW - BW - margin));
  return { x, y };
}

// 屏幕选区 → 原图裁剪框（图片坐标）；选区在图片内时四边都夹紧。
function vizPhiShotCropRect(imgRect, imgW, imgH, sel) {
  if (!imgRect || !sel || imgRect.w <= 0 || imgRect.h <= 0) return null;
  const W = Math.max(1, Number(imgW) || 1);
  const H = Math.max(1, Number(imgH) || 1);
  const x = Math.max(0, Math.min(W, ((Number(sel.x) || 0) - imgRect.x) / imgRect.w * W));
  const y = Math.max(0, Math.min(H, ((Number(sel.y) || 0) - imgRect.y) / imgRect.h * H));
  if (x >= W || y >= H) return null;
  const w = Math.max(1, Math.min(W - x, (Number(sel.w) || 0) / imgRect.w * W));
  const h = Math.max(1, Math.min(H - y, (Number(sel.h) || 0) / imgRect.h * H));
  return { x, y, w, h };
}

// --- 编辑器 DOM ---
function _vizPhiShotIcon(body) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
    + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
}

function _vizPhiShotColorName(color) {
  const map = {
    '#e53935': '红色', '#f9a825': '黄色', '#43a047': '绿色',
    '#1e88e5': '蓝色', '#111827': '黑色', '#ffffff': '白色',
  };
  return map[String(color || '').toLowerCase()] || '颜色';
}

function _vizPhiShotHandlesHtml() {
  return ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((dir) =>
    '<span class="viz-shot-handle" data-dir="' + dir + '"></span>').join('');
}

function _vizPhiShotToolbarHtml(longMode) {
  const tools = [
    ['move', longMode ? '拖动浏览' : '移动选区', _vizPhiShotIcon('<path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"></path>')],
    ['rect', '矩形', _vizPhiShotIcon('<rect x="4" y="5" width="16" height="14" rx="1.5"></rect>')],
    ['ellipse', '椭圆', _vizPhiShotIcon('<ellipse cx="12" cy="12" rx="8" ry="6.5"></ellipse>')],
    ['arrow', '箭头', _vizPhiShotIcon('<path d="M4 20 20 4"></path><path d="M11 4h9v9"></path>')],
    ['pen', '画笔', _vizPhiShotIcon('<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>')],
    ['text', '文字', _vizPhiShotIcon('<path d="M5 6V4h14v2"></path><path d="M12 4v16"></path><path d="M8 20h8"></path>')],
    ['mosaic', '马赛克', _vizPhiShotIcon('<rect x="4" y="4" width="5" height="5"></rect><rect x="15" y="4" width="5" height="5"></rect><rect x="9.5" y="9.5" width="5" height="5"></rect><rect x="4" y="15" width="5" height="5"></rect><rect x="15" y="15" width="5" height="5"></rect>')],
  ];
  if (longMode) {
    tools.unshift(['crop', '裁剪（单击取消裁剪）', _vizPhiShotIcon('<path d="M6 2v14a2 2 0 0 0 2 2h14"></path><path d="M18 22V8a2 2 0 0 0-2-2H2"></path>')]);
  }
  const icons = {
    undo: _vizPhiShotIcon('<path d="M9 14 4 9l5-5"></path><path d="M4 9h9a7 7 0 0 1 0 14H8"></path>'),
    copy: _vizPhiShotIcon('<rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>'),
    save: _vizPhiShotIcon('<path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M5 21h14"></path>'),
    long: _vizPhiShotIcon('<rect x="6" y="3" width="12" height="18" rx="2"></rect><path d="M9 7h6M9 11h6M9 15h6"></path>'),
    done: _vizPhiShotIcon('<path d="M20 6 9 17l-5-5"></path>'),
    cancel: _vizPhiShotIcon('<path d="M6 6l12 12M18 6 6 18"></path>'),
  };
  let html = '<div class="viz-shot-tools">';
  tools.forEach((item) => {
    html += '<button type="button" class="viz-shot-tool' + (item[0] === 'move' ? ' active' : '')
      + '" data-tool="' + item[0] + '" title="' + item[1] + '" aria-label="' + item[1] + '">' + item[2] + '</button>';
  });
  html += '</div><span class="viz-shot-sep"></span>';
  html += '<button type="button" class="viz-shot-act" data-act="undo" title="撤销" aria-label="撤销" disabled>'
    + icons.undo + '</button>';
  html += '<span class="viz-shot-sep"></span><div class="viz-shot-colors">';
  VIZ_PHI_SHOT_COLORS.forEach((color, i) => {
    const name = _vizPhiShotColorName(color);
    html += '<button type="button" class="viz-shot-color' + (i === 0 ? ' active' : '')
      + '" data-color="' + color + '" style="--shot-color:' + color
      + '" title="' + name + '" aria-label="' + name + '"></button>';
  });
  html += '</div><span class="viz-shot-sep"></span>';
  if (!longMode) {
    html += '<button type="button" class="viz-shot-act viz-shot-long" data-act="long" title="长截图" aria-label="长截图">'
      + icons.long + '</button>';
  }
  html += '<button type="button" class="viz-shot-act" data-act="save" title="保存 PNG" aria-label="保存 PNG">'
    + icons.save + '</button>';
  html += '<button type="button" class="viz-shot-act" data-act="copy" title="复制 PNG" aria-label="复制 PNG">'
    + icons.copy + '</button>';
  html += '<button type="button" class="viz-shot-act viz-shot-done" data-act="done" title="完成" aria-label="完成">'
    + icons.done + '</button>';
  html += '<button type="button" class="viz-shot-act" data-act="cancel" title="取消" aria-label="取消">'
    + icons.cancel + '</button>';
  return html;
}

function _vizPhiShotBox(el, x, y, w, h) {
  if (!el || !el.style) return;
  el.style.left = Math.round(x) + 'px';
  el.style.top = Math.round(y) + 'px';
  el.style.width = Math.max(0, Math.round(w)) + 'px';
  el.style.height = Math.max(0, Math.round(h)) + 'px';
}

function _vizPhiShotClosest(el, selector) {
  try { return !!(el && el.closest && el.closest(selector)); } catch (e) { return false; }
}

function _vizPhiShotPoint(ev) {
  return { x: Number(ev && ev.clientX) || 0, y: Number(ev && ev.clientY) || 0 };
}

function _vizPhiShotInside(rect, pt) {
  return !!rect && pt.x >= rect.x && pt.x <= rect.x + rect.w && pt.y >= rect.y && pt.y <= rect.y + rect.h;
}

function _vizPhiShotToImage(s, x, y) {
  const r = s.imgRect;
  const sx = r.w > 0 ? s.imgW / r.w : 1;
  const sy = r.h > 0 ? s.imgH / r.h : 1;
  return {
    x: Math.max(0, Math.min(s.imgW, (x - r.x) * sx)),
    y: Math.max(0, Math.min(s.imgH, (y - r.y) * sy)),
  };
}

function _vizPhiShotToast(sOrMsg, maybeMsg) {
  // 兼容两参 _vizPhiShotToast(s, msg) 与单参 _vizPhiShotToast(msg)。
  const msg = maybeMsg !== undefined ? maybeMsg : sOrMsg;
  const s = _vizPhiShotSession;
  if (s && s.toast) {
    s.toast.textContent = String(msg || '');
    s.toast.hidden = false;
    window.clearTimeout(s.toastTimer);
    s.toastTimer = window.setTimeout(() => {
      if (_vizPhiShotSession === s && s.toast) s.toast.hidden = true;
    }, 1800);
    return;
  }
  try { if (typeof showToast === 'function') { showToast(msg); return; } } catch (e) { /* 无 toast */ }
  try {
    if (s) _vizPhiAssistantNotice(s.st, msg, 'notice');
  } catch (e) { /* 无面板 */ }
}

function _vizPhiShotFont() {
  if (_vizPhiShotFontCache) return _vizPhiShotFontCache;
  let family = '';
  try {
    if (typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.body) {
      family = getComputedStyle(document.body).fontFamily || '';
    }
  } catch (e) { family = ''; }
  _vizPhiShotFontCache = family || 'system-ui, -apple-system, "Segoe UI", sans-serif';
  return _vizPhiShotFontCache;
}

function _vizPhiShotBuild(s) {
  const vw = Math.max(1, (typeof window !== 'undefined' && window.innerWidth) || 1);
  const vh = Math.max(1, (typeof window !== 'undefined' && window.innerHeight) || 1);
  s.imgRect = vizPhiShotImageRect(s.anchor, s.imgW, s.imgH, vw, vh);
  s.limit = vizPhiShotClampRect(s.imgRect, { x: 0, y: 0, w: vw, h: vh }) || { x: 0, y: 0, w: 0, h: 0 };
  const root = document.createElement('div');
  root.className = 'viz-shot-overlay';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '截图');
  root.innerHTML = ''
    + '<div class="viz-shot-dim" data-dim="top"></div>'
    + '<div class="viz-shot-dim" data-dim="bottom"></div>'
    + '<div class="viz-shot-dim" data-dim="left"></div>'
    + '<div class="viz-shot-dim" data-dim="right"></div>'
    + '<div class="viz-shot-selection" hidden>'
    + '<canvas class="viz-shot-canvas"></canvas>'
    + _vizPhiShotHandlesHtml()
    + '</div>'
    + '<div class="viz-shot-size" hidden></div>'
    + '<div class="viz-shot-hint">拖拽选择区域 · Esc 取消</div>'
    + '<div class="viz-shot-toolbar" hidden>' + _vizPhiShotToolbarHtml() + '</div>'
    + '<div class="viz-shot-toast" hidden></div>';
  s.image.className = 'viz-shot-freeze';
  s.image.alt = '';
  root.insertBefore(s.image, root.firstChild);
  document.body.appendChild(root);
  s.root = root;
  s.dims = {
    top: root.querySelector('[data-dim="top"]'),
    bottom: root.querySelector('[data-dim="bottom"]'),
    left: root.querySelector('[data-dim="left"]'),
    right: root.querySelector('[data-dim="right"]'),
  };
  s.selBox = root.querySelector('.viz-shot-selection');
  s.canvas = root.querySelector('.viz-shot-canvas');
  s.sizeTag = root.querySelector('.viz-shot-size');
  s.hint = root.querySelector('.viz-shot-hint');
  s.toolbar = root.querySelector('.viz-shot-toolbar');
  s.toast = root.querySelector('.viz-shot-toast');
  s.toastTimer = 0;
  s.undoBtn = root.querySelector('[data-act="undo"]');
  s.handles = Array.prototype.slice.call(root.querySelectorAll('.viz-shot-handle'));
  _vizPhiShotBind(s);
  _vizPhiShotLayout(s);
}

// 普通截图窗滚轮：未选区时真滚动 iframe 并刷新冻结画面；已选区/已标注时
// 明确拦截，绝不悄悄换掉用户正在标注的图（2026-12-16）。
function _vizPhiShotLocalPoint(s, ev) {
  const meta = s && s.meta && s.meta.scroll ? s.meta : null;
  const iframe = (function () {
    try {
      const ctx = _vizPhiResolveMount(s.mount);
      return (ctx && ctx.iframe) || (s.mount && s.mount.iframe) || null;
    } catch (e) { return null; }
  })();
  const iw = Math.max(1, Number(meta && s.meta.innerW) || Number(iframe && iframe.clientWidth) || s.imgW || 1);
  const ih = Math.max(1, Number(meta && s.meta.innerH) || Number(iframe && iframe.clientHeight) || s.imgH || 1);
  let nx = 0.5;
  let ny = 0.5;
  const r = s.imgRect;
  if (ev && r && r.w > 0 && r.h > 0) {
    const x = (Number(ev.clientX) - r.x) / r.w;
    const y = (Number(ev.clientY) - r.y) / r.h;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) { nx = x; ny = y; }
  }
  return { x: nx * iw, y: ny * ih };
}

function _vizPhiShotOnWheel(s, ev) {
  if (!s || !s.root || s.kind === 'long') return;
  ev.preventDefault();
  if (s.sel) {
    const now = Date.now();
    if (!s.wheelToastAt || now - s.wheelToastAt > 1200) {
      s.wheelToastAt = now;
      _vizPhiShotToast(s, '已选区域：点空白处取消后再滚动');
    }
    return;
  }
  if (s.source === 'paste' || !s.meta || !s.meta.scroll) {
    const now = Date.now();
    if (!s.wheelToastAt || now - s.wheelToastAt > 1200) {
      s.wheelToastAt = now;
      _vizPhiShotToast(s, '当前画面不能滚动刷新，请直接拖拽选择区域');
    }
    return;
  }
  if (ev.ctrlKey) return; // 触控板捏合缩放不要当成滚动
  const unitY = ev.deltaMode === 1 ? 16 : (ev.deltaMode === 2 ? Math.max(1, s.imgRect ? s.imgRect.h : 400) : 1);
  const unitX = ev.deltaMode === 1 ? 16 : (ev.deltaMode === 2 ? Math.max(1, s.imgRect ? s.imgRect.w : 600) : 1);
  const dx = Number(ev.deltaX || 0) * unitX;
  const dy = Number(ev.deltaY || 0) * unitY;
  if (!dx && !dy) return;
  const pt = _vizPhiShotLocalPoint(s, ev);
  const ok = _vizPhiPostMount(s.mount, { op: 'scroll', dx: dx, dy: dy, point: { x: pt.x, y: pt.y } });
  if (!ok) {
    _vizPhiShotToast(s, '可视化还没加载好，稍后再试');
    return;
  }
  // 立刻露出真页面滚动；停手后再抓一张新冻结画面替换。
  s.refreshToken = (s.refreshToken || 0) + 1;
  s.refreshing = false;
  s.root.classList.add('scrolling');
  if (s.hint) s.hint.textContent = '滚动中，停手后自动刷新画面…';
  s.scrollSeq = (s.scrollSeq || 0) + 1;
  const seq = s.scrollSeq;
  if (s.scrollTimer) window.clearTimeout(s.scrollTimer);
  s.scrollTimer = window.setTimeout(() => {
    s.scrollTimer = 0;
    if (_vizPhiShotSession !== s) return;
    _vizPhiShotScrollRefresh(s, seq, pt);
  }, 150);
}

function _vizPhiShotScrollRefresh(s, seq, pt) {
  if (!s || _vizPhiShotSession !== s) return;
  const token = (s.refreshToken || 0) + 1;
  s.refreshToken = token;
  s.refreshing = true;
  _vizPhiReqMount(s.mount, { op: 'shot', point: { x: pt.x, y: pt.y } }, 20000).then((res) => {
    if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
    const shot = _vizPhiShotFromRaw(res && res.shot);
    if (!shot) throw new Error('截图无效');
    const img = new Image();
    img.onload = () => {
      if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
      try {
        const w = Math.max(1, img.naturalWidth || shot.width || 1);
        const h = Math.max(1, img.naturalHeight || shot.height || 1);
        const base = document.createElement('canvas');
        base.width = w;
        base.height = h;
        const g = base.getContext('2d');
        if (!g) throw new Error('canvas');
        const bg = (shot.meta && shot.meta.bgColor) || (s.meta && s.meta.bgColor) || '#0b1220';
        g.fillStyle = bg;
        g.fillRect(0, 0, w, h);
        g.drawImage(img, 0, 0, w, h);
        s.base = base;
        s.imgW = w;
        s.imgH = h;
        s.meta = shot.meta || s.meta;
        s.image.onload = null;
        s.image.onerror = null;
        s.image.src = shot.dataUrl;
        s.sel = null;
        s.strokes = [];
        s.draft = null;
        const reveal = () => {
          if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
          s.refreshing = false;
          _vizPhiShotRelayout(s);
          const finish = () => {
            if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
            if (s.root) s.root.classList.remove('scrolling');
            if (s.hint) {
              s.hint.textContent = s.hintDefault || '拖拽选择区域 · Esc 取消';
              s.hint.hidden = false;
            }
          };
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(finish);
          } else {
            finish();
          }
        };
        if (typeof s.image.decode === 'function') {
          s.image.decode().then(reveal, reveal);
        } else {
          reveal();
        }
      } catch (e) {
        s.refreshing = false;
        s.root.classList.remove('scrolling');
        if (s.hint) s.hint.textContent = s.hintDefault || '拖拽选择区域 · Esc 取消';
        _vizPhiShotToast(s, '滚动后刷新画面失败，请重试');
      }
    };
    img.onerror = () => {
      if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
      s.refreshing = false;
      s.root.classList.remove('scrolling');
      if (s.hint) s.hint.textContent = s.hintDefault || '拖拽选择区域 · Esc 取消';
      _vizPhiShotToast(s, '滚动后刷新画面失败，请重试');
    };
    img.src = shot.dataUrl;
  }).catch((err) => {
    if (_vizPhiShotSession !== s || s.refreshToken !== token) return;
    s.refreshing = false;
    s.root.classList.remove('scrolling');
    if (s.hint) s.hint.textContent = s.hintDefault || '拖拽选择区域 · Esc 取消';
    _vizPhiShotToast(s, '滚动刷新失败：' + vizPhiClamp((err && err.message) || '请重试', 40));
  });
}

function _vizPhiShotBind(s) {
  const root = s.root;
  root.addEventListener('pointerdown', (ev) => _vizPhiShotOnDown(s, ev));
  root.addEventListener('pointermove', (ev) => {
    if (s.drag) return;
    const pt = _vizPhiShotPoint(ev);
    root.style.cursor = (s.tool === 'move' && _vizPhiShotInside(s.sel, pt)) ? 'move' : 'crosshair';
  });
  root.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    _vizPhiShotClose(true);
  });
  root.addEventListener('wheel', (ev) => _vizPhiShotOnWheel(s, ev), { passive: false });
  s.toolbar.addEventListener('click', (ev) => _vizPhiShotOnToolbar(s, ev));
  s.handles.forEach((handle) => {
    handle.addEventListener('pointerdown', (ev) => _vizPhiShotOnHandleDown(s, ev, handle));
  });
  s.onKey = (ev) => _vizPhiShotOnKey(s, ev);
  document.addEventListener('keydown', s.onKey, true);
  s.onResize = () => _vizPhiShotRelayout(s);
  window.addEventListener('resize', s.onResize);
}

function _vizPhiShotRelayout(s) {
  if (!s || _vizPhiShotSession !== s || !s.root) return;
  if (s.useAnchor) {
    const ctx = _vizPhiResolveMount(s.mount);
    const iframe = (ctx && ctx.iframe) || s.mount.iframe || null;
    try {
      const rect = iframe && iframe.getBoundingClientRect ? iframe.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        s.anchor = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
      }
    } catch (e) { /* 保持旧锚点 */ }
  }
  const vw = Math.max(1, (typeof window !== 'undefined' && window.innerWidth) || 1);
  const vh = Math.max(1, (typeof window !== 'undefined' && window.innerHeight) || 1);
  s.imgRect = vizPhiShotImageRect(s.anchor, s.imgW, s.imgH, vw, vh);
  s.limit = vizPhiShotClampRect(s.imgRect, { x: 0, y: 0, w: vw, h: vh }) || { x: 0, y: 0, w: 0, h: 0 };
  if (s.sel) {
    s.sel = vizPhiShotClampRect(s.sel, s.limit);
    if (!s.sel || s.sel.w < VIZ_PHI_SHOT_MIN_SEL || s.sel.h < VIZ_PHI_SHOT_MIN_SEL) {
      s.sel = null;
      s.strokes = [];
      s.draft = null;
    }
  }
  _vizPhiShotLayout(s);
}

function _vizPhiShotLayout(s) {
  if (!s || !s.root) return;
  const vw = Math.max(1, (typeof window !== 'undefined' && window.innerWidth) || 1);
  const vh = Math.max(1, (typeof window !== 'undefined' && window.innerHeight) || 1);
  _vizPhiShotBox(s.image, s.imgRect.x, s.imgRect.y, s.imgRect.w, s.imgRect.h);
  const sel = s.sel;
  if (!sel) {
    s.root.classList.remove('has-selection');
    _vizPhiShotBox(s.dims.top, 0, 0, vw, vh);
    _vizPhiShotBox(s.dims.bottom, 0, vh, 0, 0);
    _vizPhiShotBox(s.dims.left, 0, 0, 0, 0);
    _vizPhiShotBox(s.dims.right, 0, 0, 0, 0);
    s.selBox.hidden = true;
    s.sizeTag.hidden = true;
    s.hint.hidden = false;
    s.toolbar.hidden = true;
    return;
  }
  // 选区存在时由 .viz-shot-selection 的外扩阴影统一承接暗幕，彻底消除四块矩形
  // 在非整数坐标/高分屏下的 1px 亮缝闪烁（保留四块 DOM 节点兼容既有结构）。
  s.root.classList.add('has-selection');
  s.selBox.hidden = false;
  s.selBox.classList.toggle('selecting', !!s.selecting);
  _vizPhiShotBox(s.selBox, sel.x, sel.y, sel.w, sel.h);
  s.sizeTag.hidden = false;
  const crop = vizPhiShotCropRect(s.imgRect, s.imgW, s.imgH, sel);
  s.sizeTag.textContent = crop ? (Math.round(crop.w) + ' × ' + Math.round(crop.h)) : '';
  const tagX = Math.max(4, Math.min(sel.x, vw - 120));
  let tagY = sel.y - 28;
  if (tagY < 4) tagY = sel.y + 6;
  s.sizeTag.style.left = Math.round(tagX) + 'px';
  s.sizeTag.style.top = Math.round(tagY) + 'px';
  s.hint.hidden = true;
  if (s.selecting) {
    s.toolbar.hidden = true;
  } else {
    s.toolbar.hidden = false;
    // 拖拽移动/缩放期间复用已测得的工具条尺寸，避免每帧写样式后立刻读 offsetWidth 触发同步重排
    if (!s._tbW || !s._tbH || !s.drag) {
      s._tbW = s.toolbar.offsetWidth || 360;
      s._tbH = s.toolbar.offsetHeight || 40;
    }
    const pos = vizPhiShotBarPos(sel, vw, vh, s._tbW, s._tbH, 10);
    s.toolbar.style.left = pos.x + 'px';
    s.toolbar.style.top = pos.y + 'px';
  }
  // 拉框选择阶段没有任何笔画，跳过 canvas 尺寸重置与清屏，消除显存缓冲重建引起的闪烁
  if (!s.selecting || s.strokes.length || s.draft) {
    _vizPhiShotRender(s);
  }
  if (!s.drag) _vizPhiShotSyncTools(s);
}

function _vizPhiShotSyncTools(s) {
  if (!s || !s.toolbar) return;
  const toolBtns = s.toolbar.querySelectorAll('[data-tool]');
  for (let i = 0; i < toolBtns.length; i++) {
    const tool = String((toolBtns[i].dataset && toolBtns[i].dataset.tool) || '');
    toolBtns[i].classList.toggle('active', tool === s.tool);
  }
  const colorBtns = s.toolbar.querySelectorAll('[data-color]');
  for (let i = 0; i < colorBtns.length; i++) {
    const color = String((colorBtns[i].dataset && colorBtns[i].dataset.color) || '');
    colorBtns[i].classList.toggle('active', color === s.color);
  }
  if (s.undoBtn) s.undoBtn.disabled = !s.strokes.length && !(s.kind === 'long' && s.cropUndo);
}

function _vizPhiShotRender(s) {
  if (!s || !s.sel || !s.canvas) return;
  const dpr = Math.max(1, Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const cw = Math.max(1, Math.round(s.sel.w * dpr));
  const ch = Math.max(1, Math.round(s.sel.h * dpr));
  if (s.canvas.width !== cw) s.canvas.width = cw;
  if (s.canvas.height !== ch) s.canvas.height = ch;
  const ctx = s.canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, s.sel.w, s.sel.h);
  const sx = s.imgRect.w > 0 ? s.imgRect.w / s.imgW : 1;
  const sy = s.imgRect.h > 0 ? s.imgRect.h / s.imgH : 1;
  const map = (x, y) => ({
    x: s.imgRect.x + x * sx - s.sel.x,
    y: s.imgRect.y + y * sy - s.sel.y,
  });
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, s.sel.w, s.sel.h);
  ctx.clip();
  s.strokes.forEach((cmd) => _vizPhiShotDrawCmd(ctx, cmd, map, (sx + sy) / 2, s.base));
  if (s.draft) _vizPhiShotDrawCmd(ctx, s.draft, map, (sx + sy) / 2, s.base);
  ctx.restore();
}

function _vizPhiShotDrawCmd(ctx, cmd, map, scale, base) {
  if (!ctx || !cmd) return;
  const color = cmd.color || '#e53935';
  const width = Math.max(1, (Number(cmd.width) || 3) * scale);
  const a = map(Number(cmd.x1) || 0, Number(cmd.y1) || 0);
  const b = map(Number(cmd.x2) || 0, Number(cmd.y2) || 0);
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  if (cmd.tool === 'rect') {
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    return;
  }
  if (cmd.tool === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2,
      Math.max(0.5, Math.abs(b.x - a.x) / 2), Math.max(0.5, Math.abs(b.y - a.y) / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  if (cmd.tool === 'arrow') {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const head = Math.max(8, 12 * scale);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - head * Math.cos(angle - Math.PI / 6), b.y - head * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - head * Math.cos(angle + Math.PI / 6), b.y - head * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
    return;
  }
  if (cmd.tool === 'pen') {
    const points = Array.isArray(cmd.points) ? cmd.points : [];
    if (points.length < 2) return;
    ctx.beginPath();
    const first = map(points[0].x, points[0].y);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < points.length; i++) {
      const p = map(points[i].x, points[i].y);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    return;
  }
  if (cmd.tool === 'text') {
    const p = map(Number(cmd.x) || 0, Number(cmd.y) || 0);
    const size = Math.max(10, (Number(cmd.size) || 16) * scale);
    ctx.font = '600 ' + size + 'px ' + _vizPhiShotFont();
    ctx.textBaseline = 'top';
    String(cmd.text || '').split('\n').forEach((line, i) => {
      ctx.fillText(line, p.x, p.y + i * size * 1.35);
    });
    return;
  }
  if (cmd.tool === 'mosaic') {
    if (!base) return;
    const x1 = Math.min(Number(cmd.x1) || 0, Number(cmd.x2) || 0);
    const y1 = Math.min(Number(cmd.y1) || 0, Number(cmd.y2) || 0);
    const iw = Math.abs((Number(cmd.x2) || 0) - (Number(cmd.x1) || 0));
    const ih = Math.abs((Number(cmd.y2) || 0) - (Number(cmd.y1) || 0));
    if (iw < 2 || ih < 2) return;
    if (!cmd._mosaic) {
      const cols = Math.max(1, Math.round(iw / 10));
      const rows = Math.max(1, Math.round(ih / 10));
      const tmp = document.createElement('canvas');
      tmp.width = cols;
      tmp.height = rows;
      const tctx = tmp.getContext('2d');
      if (!tctx) return;
      tctx.imageSmoothingEnabled = true;
      tctx.drawImage(base, x1, y1, iw, ih, 0, 0, cols, rows);
      cmd._mosaic = tmp;
    }
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(cmd._mosaic, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    ctx.restore();
  }
}

function _vizPhiShotFlatten(s, maxEdge) {
  if (!s || !s.base || !s.sel) return null;
  const crop = vizPhiShotCropRect(s.imgRect, s.imgW, s.imgH, s.sel);
  if (!crop) return null;
  const cap = Math.max(1, Number(maxEdge) || VIZ_PHI_SHOT_EDIT_MAX_EDGE);
  const k = Math.min(1, cap / Math.max(crop.w, crop.h));
  const outW = Math.max(1, Math.round(crop.w * k));
  const outH = Math.max(1, Math.round(crop.h * k));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = (s.meta && s.meta.bgColor) || '#0b1220';
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(s.base, crop.x, crop.y, crop.w, crop.h, 0, 0, outW, outH);
  const kx = outW / crop.w;
  const ky = outH / crop.h;
  const map = (x, y) => ({ x: (x - crop.x) * kx, y: (y - crop.y) * ky });
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, outW, outH);
  ctx.clip();
  s.strokes.forEach((cmd) => _vizPhiShotDrawCmd(ctx, cmd, map, (kx + ky) / 2, s.base));
  ctx.restore();
  return canvas;
}

function _vizPhiShotUndo(s) {
  if (!s) return;
  if (s.text) { _vizPhiShotTextCommit(s); return; }
  if (s.kind === 'long') { _vizPhiShotLongUndo(s); return; }
  if (!s.strokes.length) return;
  s.strokes.pop();
  _vizPhiShotRender(s);
  _vizPhiShotSyncTools(s);
}

function _vizPhiShotCmdValid(cmd) {
  if (!cmd) return false;
  if (cmd.tool === 'pen') return Array.isArray(cmd.points) && cmd.points.length >= 2;
  const w = Math.abs((Number(cmd.x2) || 0) - (Number(cmd.x1) || 0));
  const h = Math.abs((Number(cmd.y2) || 0) - (Number(cmd.y1) || 0));
  if (cmd.tool === 'arrow') return Math.hypot(w, h) >= 6;
  return w >= 3 && h >= 3;
}

function _vizPhiShotOnDown(s, ev) {
  if (!s || !s.root) return;
  if (ev.button != null && ev.button !== 0) return;
  if (_vizPhiShotClosest(ev.target, '.viz-shot-toolbar')
    || _vizPhiShotClosest(ev.target, '.viz-shot-text-input')
    || _vizPhiShotClosest(ev.target, '.viz-shot-handle')) return;
  if (s.kind !== 'long' && (s.refreshing || s.scrollTimer || (s.root && s.root.classList.contains('scrolling')))) {
    ev.preventDefault();
    _vizPhiShotToast(s, '正在刷新画面，请稍候');
    return;
  }
  ev.preventDefault();
  const pt = _vizPhiShotPoint(ev);
  if (s.text) _vizPhiShotTextCommit(s);
  const sel = s.sel;
  if (sel && _vizPhiShotInside(sel, pt)) {
    if (s.tool === 'move') {
      s.drag = {
        kind: 'move',
        startX: pt.x,
        startY: pt.y,
        origin: { x: sel.x, y: sel.y, w: sel.w, h: sel.h },
      };
      _vizPhiShotBindDrag(s);
      return;
    }
    if (s.tool === 'text') {
      _vizPhiShotTextStart(s, pt);
      return;
    }
    const img = _vizPhiShotToImage(s, pt.x, pt.y);
    // 线宽存图像坐标，但按当前显示比例折算：屏幕上恒约 3px，截图缩小后不会细成一条。
    const perScreen = s.imgRect.h > 0 ? s.imgH / s.imgRect.h : 1;
    const cmd = {
      tool: s.tool, x1: img.x, y1: img.y, x2: img.x, y2: img.y,
      color: s.color, width: Math.max(1, 3 * perScreen),
    };
    if (s.tool === 'pen') cmd.points = [{ x: img.x, y: img.y }];
    s.drag = { kind: 'draw', cmd };
    s.draft = cmd;
    _vizPhiShotRender(s);
    _vizPhiShotBindDrag(s);
    return;
  }
  s.sel = null;
  s.strokes = [];
  s.draft = null;
  s.selecting = true;
  s.drag = { kind: 'select', startX: pt.x, startY: pt.y };
  _vizPhiShotLayout(s);
  _vizPhiShotBindDrag(s);
}

function _vizPhiShotOnHandleDown(s, ev, handle) {
  if (!s || !s.sel) return;
  if (ev.button != null && ev.button !== 0) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (s.text) _vizPhiShotTextCommit(s);
  s.drag = {
    kind: 'resize',
    dir: String((handle.dataset && handle.dataset.dir) || 'se'),
    origin: { x: s.sel.x, y: s.sel.y, w: s.sel.w, h: s.sel.h },
  };
  _vizPhiShotBindDrag(s);
}

function _vizPhiShotScheduleFrame(s, mode) {
  if (!s) return;
  if (mode === 'layout') s._rafNeedLayout = true;
  else s._rafNeedRender = true;
  if (s._rafId) return;
  const run = () => {
    s._rafId = 0;
    const needLayout = !!s._rafNeedLayout;
    const needRender = !!s._rafNeedRender;
    s._rafNeedLayout = false;
    s._rafNeedRender = false;
    if (_vizPhiShotSession !== s || !s.root) return;
    if (needLayout) _vizPhiShotLayout(s);
    else if (needRender) _vizPhiShotRender(s);
  };
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    s._rafId = window.requestAnimationFrame(run);
  } else {
    run();
  }
}

function _vizPhiShotCancelFrame(s) {
  if (!s || !s._rafId) return;
  try {
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(s._rafId);
    }
  } catch (e) { /* 忽略 */ }
  s._rafId = 0;
  s._rafNeedLayout = false;
  s._rafNeedRender = false;
}

function _vizPhiShotOnMove(s, ev) {
  const d = s && s.drag;
  if (!d) return;
  const pt = _vizPhiShotPoint(ev);
  if (d.kind === 'select') {
    s.sel = vizPhiShotClampRect(vizPhiShotRect(d.startX, d.startY, pt.x, pt.y), s.limit);
    _vizPhiShotScheduleFrame(s, 'layout');
    return;
  }
  if (d.kind === 'move') {
    const dx = pt.x - d.startX;
    const dy = pt.y - d.startY;
    const x = Math.max(s.limit.x, Math.min(d.origin.x + dx, s.limit.x + s.limit.w - d.origin.w));
    const y = Math.max(s.limit.y, Math.min(d.origin.y + dy, s.limit.y + s.limit.h - d.origin.h));
    s.sel = { x, y, w: d.origin.w, h: d.origin.h };
    _vizPhiShotScheduleFrame(s, 'layout');
    return;
  }
  if (d.kind === 'resize') {
    const r = d.origin;
    let x1 = r.x;
    let y1 = r.y;
    let x2 = r.x + r.w;
    let y2 = r.y + r.h;
    if (d.dir.indexOf('w') >= 0) x1 = Math.min(pt.x, x2 - VIZ_PHI_SHOT_MIN_SEL);
    if (d.dir.indexOf('e') >= 0) x2 = Math.max(pt.x, x1 + VIZ_PHI_SHOT_MIN_SEL);
    if (d.dir.indexOf('n') >= 0) y1 = Math.min(pt.y, y2 - VIZ_PHI_SHOT_MIN_SEL);
    if (d.dir.indexOf('s') >= 0) y2 = Math.max(pt.y, y1 + VIZ_PHI_SHOT_MIN_SEL);
    const clamped = vizPhiShotClampRect({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, s.limit);
    if (clamped && clamped.w >= VIZ_PHI_SHOT_MIN_SEL && clamped.h >= VIZ_PHI_SHOT_MIN_SEL) {
      s.sel = clamped;
      _vizPhiShotScheduleFrame(s, 'layout');
    }
    return;
  }
  if (d.kind === 'move' || d.kind === 'resize') {
    _vizPhiShotLayout(s);
    return;
  }
  if (d.kind === 'draw') {
    const img = _vizPhiShotToImage(s, pt.x, pt.y);
    const cmd = d.cmd;
    cmd.x2 = img.x;
    cmd.y2 = img.y;
    if (cmd.tool === 'pen') {
      const points = cmd.points;
      const last = points[points.length - 1];
      if (!last || Math.abs(last.x - img.x) + Math.abs(last.y - img.y) > 0.5) points.push(img);
    }
    s.draft = cmd;
    _vizPhiShotScheduleFrame(s, 'render');
  }
}

function _vizPhiShotOnUp(s) {
  const d = s && s.drag;
  if (!d) return;
  _vizPhiShotCancelFrame(s);
  _vizPhiShotUnbindDrag(s);
  s.drag = null;
  if (d.kind === 'select') {
    s.selecting = false;
    if (s.sel && s.sel.w >= VIZ_PHI_SHOT_MIN_SEL && s.sel.h >= VIZ_PHI_SHOT_MIN_SEL) {
      s.strokes = [];
      s.draft = null;
      s.tool = 'move';
      _vizPhiShotLayout(s);
    } else {
      s.sel = null;
      s.strokes = [];
      s.draft = null;
      _vizPhiShotLayout(s);
    }
    return;
  }
  if (d.kind === 'draw') {
    const cmd = d.cmd;
    s.draft = null;
    if (_vizPhiShotCmdValid(cmd)) {
      s.strokes.push(cmd);
      _vizPhiShotRender(s);
      _vizPhiShotSyncTools(s);
    } else {
      _vizPhiShotRender(s);
    }
  }
}

function _vizPhiShotBindDrag(s) {
  if (!s || !s.drag) return;
  _vizPhiShotUnbindDrag(s);
  const move = (ev) => _vizPhiShotOnMove(s, ev);
  const up = (ev) => {
    _vizPhiShotUnbindDrag(s);
    _vizPhiShotOnUp(s, ev);
  };
  const cancel = () => {
    _vizPhiShotUnbindDrag(s);
    s.drag = null;
    s.draft = null;
    s.selecting = false;
    _vizPhiShotLayout(s);
  };
  s.drag.listeners = { move, up, cancel };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
}

function _vizPhiShotUnbindDrag(s) {
  const d = s && s.drag;
  const listeners = d && d.listeners;
  if (!listeners) return;
  window.removeEventListener('pointermove', listeners.move);
  window.removeEventListener('pointerup', listeners.up);
  window.removeEventListener('pointercancel', listeners.cancel);
  d.listeners = null;
}

function _vizPhiShotOnToolbar(s, ev) {
  const target = ev.target && ev.target.closest ? ev.target.closest('button') : null;
  if (!target) return;
  ev.preventDefault();
  ev.stopPropagation();
  const tool = String((target.dataset && target.dataset.tool) || '');
  if (tool) {
    if (s.text) _vizPhiShotTextCommit(s);
    if (s.kind === 'long') {
      const next = (tool === 'crop' || VIZ_PHI_SHOT_TOOLS.indexOf(tool) >= 0) ? tool : 'move';
      if (s.tool === 'crop' && next !== 'crop') _vizPhiShotLongCropClear(s);
      s.tool = next;
      _vizPhiShotSyncTools(s);
      _vizPhiShotLongRender(s);
      return;
    }
    s.tool = VIZ_PHI_SHOT_TOOLS.indexOf(tool) >= 0 ? tool : 'move';
    _vizPhiShotSyncTools(s);
    _vizPhiShotRender(s);
    return;
  }
  const color = String((target.dataset && target.dataset.color) || '');
  if (color) {
    s.color = color;
    if (s.text) s.text.input.style.color = color;
    _vizPhiShotSyncTools(s);
    return;
  }
  const act = String((target.dataset && target.dataset.act) || '');
  if (act === 'undo') { _vizPhiShotUndo(s); return; }
  if (act === 'long') { _vizPhiLongStart(s); return; }
  if (s.kind === 'long') {
    if (act === 'copy') { _vizPhiShotLongCopy(s); return; }
    if (act === 'save') { _vizPhiShotLongSave(s); return; }
    if (act === 'done') { _vizPhiShotLongDone(s); return; }
    if (act === 'cancel') _vizPhiShotClose(true);
    return;
  }
  if (act === 'copy') { _vizPhiShotCopy(s); return; }
  if (act === 'save') { _vizPhiShotSave(s); return; }
  if (act === 'done') { _vizPhiShotDone(s); return; }
  if (act === 'cancel') _vizPhiShotClose(true);
}

function _vizPhiShotOnKey(s, ev) {
  if (!s || _vizPhiShotSession !== s) return;
  if (s.text && s.text.input === ev.target) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    _vizPhiShotClose(true);
    return;
  }
  if (ev.key === 'Enter' && s.kind !== 'long') {
    ev.preventDefault();
    _vizPhiShotDone(s);
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
    const key = String(ev.key || '').toLowerCase();
    if (key === 'c' && (s.kind === 'long' || s.sel)) {
      ev.preventDefault();
      if (s.kind === 'long') _vizPhiShotLongCopy(s);
      else _vizPhiShotCopy(s);
      return;
    }
    if (key === 'z') {
      ev.preventDefault();
      _vizPhiShotUndo(s);
    }
  }
}

function _vizPhiShotTextStart(s, pt) {
  if (!s || (!s.sel && s.kind !== 'long')) return;
  _vizPhiShotTextCommit(s);
  const input = document.createElement('textarea');
  input.className = 'viz-shot-text-input';
  input.rows = 1;
  input.spellcheck = false;
  input.style.left = Math.round(pt.x) + 'px';
  input.style.top = Math.round(pt.y) + 'px';
  input.style.color = s.color;
  s.root.appendChild(input);
  const img = _vizPhiShotToImage(s, pt.x, pt.y);
  const sy = s.imgRect.h > 0 ? s.imgH / s.imgRect.h : 1;
  const text = { input, x: pt.x, y: pt.y, imgX: img.x, imgY: img.y, size: 16 * sy };
  s.text = text;
  const grow = () => {
    input.style.height = '20px';
    input.style.height = Math.max(20, input.scrollHeight) + 'px';
    input.style.width = Math.max(96, Math.min(320, (input.scrollWidth || 0) + 12)) + 'px';
  };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Escape') {
      ev.preventDefault();
      _vizPhiShotTextCancel(s);
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      _vizPhiShotTextCommit(s);
    }
  });
  input.addEventListener('blur', () => {
    if (s.text === text) _vizPhiShotTextCommit(s);
  });
  grow();
  window.setTimeout(() => { try { input.focus(); } catch (e) { /* 已关闭 */ } }, 0);
}

function _vizPhiShotTextCommit(s) {
  if (!s || !s.text) return;
  const text = s.text;
  s.text = null;
  const value = String(text.input.value || '');
  try { if (text.input.parentNode) text.input.parentNode.removeChild(text.input); } catch (e) { /* 已移除 */ }
  if (!value.trim() || (!s.sel && s.kind !== 'long')) return;
  const img = _vizPhiShotToImage(s, text.x, text.y);
  s.strokes.push({
    tool: 'text',
    x: (typeof text.imgX === 'number') ? text.imgX : img.x,
    y: (typeof text.imgY === 'number') ? text.imgY : img.y,
    text: value,
    color: s.color,
    size: Number(text.size) > 0 ? Number(text.size) : 16,
  });
  if (s.kind === 'long') {
    s.cropUndo = null;
    _vizPhiShotLongRender(s);
  } else {
    _vizPhiShotRender(s);
  }
  _vizPhiShotSyncTools(s);
}

function _vizPhiShotTextCancel(s) {
  if (!s || !s.text) return;
  const text = s.text;
  s.text = null;
  try { if (text.input.parentNode) text.input.parentNode.removeChild(text.input); } catch (e) { /* 已移除 */ }
}

function _vizPhiShotTriggerDownload(canvas, filename) {
  if (!canvas) return false;
  const name = filename || ('phymathia-shot-' + Date.now() + '.png');
  const click = (href) => {
    try {
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      if (a.parentNode) a.parentNode.removeChild(a);
      return true;
    } catch (e) { return false; }
  };
  try {
    if (typeof canvas.toBlob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      let queued = false;
      try {
        canvas.toBlob((blob) => {
          let url = '';
          if (blob) {
            try { url = URL.createObjectURL(blob); } catch (e) { url = ''; }
          }
          if (!url) {
            try { url = canvas.toDataURL('image/png'); } catch (e) { url = ''; }
          }
          if (!url) return;
          click(url);
          if (blob && url.indexOf('blob:') === 0) {
            try { setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* 已回收 */ } }, 2000); } catch (e) { /* 忽略 */ }
          }
        }, 'image/png');
        queued = true;
      } catch (e) { queued = false; }
      if (queued) return true;
    }
  } catch (e) { /* 落到 dataURL */ }
  try { return click(canvas.toDataURL('image/png')); } catch (e) { return false; }
}

// 高清 PNG 复制：能写剪贴板就写 PNG；不能写时明确提示并落到下载。
function _vizPhiShotCopyCanvas(canvas, prefix, toast) {
  if (!canvas) return;
  const notify = typeof toast === 'function' ? toast : () => {};
  const fallback = () => {
    if (_vizPhiShotTriggerDownload(canvas, (prefix || 'phymathia-shot') + '-' + Date.now() + '.png')) {
      notify('当前环境不能写剪贴板，已下载高清 PNG');
    } else {
      notify('复制失败');
    }
  };
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard
      && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
      const blobPromise = new Promise((resolve, reject) => {
        try {
          if (typeof canvas.toBlob === 'function') {
            canvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('encode')); }, 'image/png');
            return;
          }
          reject(new Error('no-blob'));
        } catch (e) { reject(e); }
      });
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]).then(() => {
        notify('已复制高清 PNG，可粘贴到别处');
      }, fallback);
      return;
    }
  } catch (e) { /* 落到下载 */ }
  fallback();
}

function _vizPhiShotCopy(s) {
  if (!s || !s.sel) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotFlatten(s, VIZ_PHI_SHOT_EDIT_MAX_EDGE);
  if (!canvas) { _vizPhiShotToast(s, '截图生成失败，请重试'); return; }
  _vizPhiShotCopyCanvas(canvas, 'phymathia-shot', (msg) => _vizPhiShotToast(s, msg));
}

function _vizPhiShotSave(s) {
  if (!s || !s.sel) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotFlatten(s, VIZ_PHI_SHOT_EDIT_MAX_EDGE);
  if (!canvas) { _vizPhiShotToast(s, '截图生成失败，请重试'); return; }
  if (_vizPhiShotTriggerDownload(canvas, 'phymathia-shot-' + Date.now() + '.png')) {
    _vizPhiShotToast(s, '已保存高清 PNG');
  } else {
    _vizPhiShotToast(s, '保存失败，请重试');
  }
}

function _vizPhiShotDone(s) {
  if (!s || !s.sel) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotFlatten(s, VIZ_PHI_SHOT_EDIT_MAX_EDGE);
  if (!canvas) { _vizPhiShotToast(s, '截图生成失败，请重试'); return; }
  const edit = _vizPhiShotEncodeEdit(canvas);
  if (!edit) { _vizPhiShotToast(s, '截图编码失败，换个小一点的区域再试'); return; }
  const attach = _vizPhiShotAttachJpeg(canvas);
  if (!attach) { _vizPhiShotToast(s, '截图太大，换个小一点的区域再试'); return; }
  const st = s.st;
  const replaceIdx = s.replaceIdx;
  const source = s.source;
  _vizPhiShotClose(false);
  _vizPhiAddShot(st, {
    dataUrl: edit.dataUrl,
    attachDataUrl: attach,
    width: edit.width,
    height: edit.height,
    source,
    meta: s.meta || undefined,
  }, replaceIdx);
}

function _vizPhiShotClose(cancelled) {
  const s = _vizPhiShotSession;
  if (!s) return;
  _vizPhiShotCancelFrame(s);
  _vizPhiShotSession = null;
  try {
    if (s.image) {
      s.image.onload = null;
      s.image.onerror = null;
    }
  } catch (e) { /* 已释放 */ }
  if (s.text) {
    const text = s.text;
    s.text = null;
    try { if (text.input.parentNode) text.input.parentNode.removeChild(text.input); } catch (e) { /* 已移除 */ }
  }
  _vizPhiShotUnbindDrag(s);
  if (s.onResize) {
    try { window.removeEventListener('resize', s.onResize); } catch (e) { /* 已移除 */ }
    s.onResize = null;
  }
  if (s.toastTimer) {
    window.clearTimeout(s.toastTimer);
    s.toastTimer = 0;
  }
  if (s.scrollTimer) {
    window.clearTimeout(s.scrollTimer);
    s.scrollTimer = 0;
  }
  s.refreshToken = (s.refreshToken || 0) + 1;
  s.refreshing = false;
  if (s.onKey) {
    try { document.removeEventListener('keydown', s.onKey, true); } catch (e) { /* 已移除 */ }
    s.onKey = null;
  }
  try { if (s.root && s.root.parentNode) s.root.parentNode.removeChild(s.root); } catch (e) { /* 已移除 */ }
  s.root = null;
  if (cancelled && typeof s.onCancel === 'function') {
    try { s.onCancel(); } catch (e) { /* 单个回调失败不连带 */ }
  }
}


// ===== 长截图：滚动作业（2026-12-16） =====
// 选区在普通截图窗里定好后点「长截图」：桥内按步长滚动 → 每步抓一帧（后续帧
// 跳过 fixed/sticky）→ 按实际滚动位移在父页面拼接，最后打开可滚动长图编辑器。
function _vizPhiLongPreviewUrl(base) {
  if (!base) return '';
  const bw = Math.max(1, Number(base.width) || 1);
  const bh = Math.max(1, Number(base.height) || 1);
  const maxPix = 3000000;
  let k = Math.min(1, Math.sqrt(maxPix / (bw * bh)));
  if (base.tagName === 'CANVAS' || base.getContext) {
    // 捕获结果已在内存里，预览图不需要原分辨率；省内存也省编码时间。
    const maxW = 1000;
    k = Math.min(k, maxW / bw);
  }
  const w = Math.max(1, Math.round(bw * k));
  const h = Math.max(1, Math.round(bh * k));
  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) return '';
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    g.drawImage(base, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.86);
  } catch (e) {
    return '';
  }
}

function _vizPhiLongCaptureIframe(L) {
  if (!L) return null;
  try {
    const ctx = _vizPhiResolveMount(L.mount);
    return (ctx && ctx.iframe) || (L.mount && L.mount.iframe) || L.iframe || null;
  } catch (e) { return L.iframe || null; }
}

function _vizPhiLongCaptureSyncBox(L) {
  if (!L) return;
  const iframe = _vizPhiLongCaptureIframe(L);
  let rect = null;
  try {
    if (iframe && iframe.getBoundingClientRect) rect = iframe.getBoundingClientRect();
  } catch (e) { rect = null; }
  const visible = !!(rect && rect.width > 0 && rect.height > 0);
  if (L.catcher) {
    if (visible) {
      _vizPhiShotBox(L.catcher, rect.left, rect.top, rect.width, rect.height);
      L.catcher.style.display = 'block';
    } else {
      _vizPhiShotBox(L.catcher, 0, 0, 0, 0);
      L.catcher.style.display = 'none';
    }
  }
  if (L.frame) {
    if (visible && L.cropCss && L.innerW && L.innerH) {
      const sx = rect.width / L.innerW;
      const sy = rect.height / L.innerH;
      _vizPhiShotBox(L.frame,
        rect.left + L.cropCss.x * sx,
        rect.top + L.cropCss.y * sy,
        L.cropCss.w * sx,
        L.cropCss.h * sy);
      L.frame.hidden = false;
    } else {
      L.frame.hidden = true;
    }
  }
  if (L.iframeRect) L.iframeRect = rect;
}

function _vizPhiLongCaptureToast(L, msg) {
  if (!L || !L.toast) return;
  L.toast.textContent = String(msg || '');
  L.toast.hidden = false;
  if (L.toastTimer) window.clearTimeout(L.toastTimer);
  L.toastTimer = window.setTimeout(() => {
    if (_vizPhiLongCapture === L && L.toast) L.toast.hidden = true;
  }, 1800);
}

function _vizPhiLongCaptureBuild(L) {
  const root = document.createElement('div');
  root.className = 'viz-shot-overlay viz-shot-long-capture';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '长截图');
  root.innerHTML = ''
    + '<div class="viz-shot-long-catcher"></div>'
    + '<div class="viz-shot-long-frame" hidden></div>'
    + '<div class="viz-shot-long-hud">'
    + '<div class="viz-shot-long-status">正在准备长截图…</div>'
    + '<div class="viz-shot-long-actions">'
    + '<button type="button" class="viz-shot-long-btn" data-long="auto" disabled>自动滚到底</button>'
    + '<button type="button" class="viz-shot-long-btn primary" data-long="finish" disabled>完成</button>'
    + '<button type="button" class="viz-shot-long-btn" data-long="cancel">取消</button>'
    + '</div>'
    + '<div class="viz-shot-long-tip">滚轮向下继续截取，滚到需要的位置后点「完成」</div>'
    + '</div>'
    + '<div class="viz-shot-toast" hidden></div>';
  document.body.appendChild(root);
  L.root = root;
  L.catcher = root.querySelector('.viz-shot-long-catcher');
  L.frame = root.querySelector('.viz-shot-long-frame');
  L.hud = root.querySelector('.viz-shot-long-hud');
  L.status = root.querySelector('.viz-shot-long-status');
  L.autoBtn = root.querySelector('[data-long="auto"]');
  L.finishBtn = root.querySelector('[data-long="finish"]');
  L.toast = root.querySelector('.viz-shot-toast');
  L.toastTimer = 0;
  L.wheelToastAt = 0;
  L.ready = false;
  L.wheelAccum = 0;
  L.autoScrolling = false;
  L.pumping = false;
  L.finishing = false;
  L.atBottom = false;
  L.capped = false;
  L.frameCount = 0;
  L.outH = 0;
  L.closed = false;
  _vizPhiLongCaptureSyncBox(L);
  L.onWheel = (ev) => {
    if (!L || L.closed) return;
    ev.preventDefault();
    if (L.finishing) return;
    if (!L.ready && L.frameCount === 0) return;
    if (L.atBottom || L.capped) {
      const now = Date.now();
      if (!L.wheelToastAt || now - L.wheelToastAt > 1500) {
        L.wheelToastAt = now;
        _vizPhiLongCaptureToast(L, L.atBottom ? '已滚到底，点「完成」生成长图' : '已达长图上限，点「完成」生成长图');
      }
      return;
    }
    const unit = ev.deltaMode === 1 ? 16
      : (ev.deltaMode === 2 ? Math.max(1, L.cropCss ? L.cropCss.h : 400) : 1);
    const dy = Number(ev.deltaY || 0) * unit;
    if (dy <= 0) {
      const now = Date.now();
      if (!L.wheelToastAt || now - L.wheelToastAt > 1500) {
        L.wheelToastAt = now;
        _vizPhiLongCaptureToast(L, '长截图只向下延伸，请向下滚动');
      }
      return;
    }
    if (L.autoScrolling) return;
    L.wheelAccum = Math.min((L.stepLimitCss || 300) * 2, (L.wheelAccum || 0) + dy);
    _vizPhiLongCapturePump(L).catch(() => {});
  };
  window.addEventListener('wheel', L.onWheel, { passive: false });
  L.onKey = (ev) => {
    if (!L || L.closed) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      _vizPhiLongCaptureClose(L, true);
    }
  };
  document.addEventListener('keydown', L.onKey, true);
  L.onResize = () => _vizPhiLongCaptureSyncBox(L);
  window.addEventListener('resize', L.onResize);
  root.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-long]') : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = String(btn.dataset.long || '');
    if (act === 'cancel') { _vizPhiLongCaptureClose(L, true); return; }
    if (act === 'finish') { _vizPhiLongCaptureFinish(L); return; }
    if (act === 'auto') { _vizPhiLongCaptureToggleAuto(L); return; }
  });
  root.addEventListener('contextmenu', (ev) => {
    if (ev.target && ev.target.closest && ev.target.closest('.viz-shot-long-hud')) return;
    ev.preventDefault();
  });
}

function _vizPhiLongCaptureEnable(L, on) {
  if (!L || L.closed) return;
  L.ready = !!on;
  if (L.autoBtn) {
    L.autoBtn.disabled = !on || L.maxScrollDeltaCss <= 0 || !!L.finishing;
  }
  if (L.finishBtn) {
    L.finishBtn.disabled = !on || !L.frameCount || !!L.finishing;
  }
}

function _vizPhiLongCaptureUpdateHud(L) {
  if (!L || L.closed || !L.status) return;
  const parts = [];
  if (L.frameCount) parts.push('已截取 ' + L.outH + ' px · ' + L.frameCount + ' 帧');
  else parts.push('正在截取第一屏…');
  if (L.atBottom) parts.push('已到底');
  else if (L.capped || (L.maxOutH && L.outH >= L.maxOutH - 0.5)) parts.push('已到长图上限');
  else if (L.scaleY && L.cropCss && L.maxScrollDeltaCss > 0) {
    const tail = Math.max(L.cropCss.h, (Number(L.viewBottom) || 0) - L.cropCss.y);
    const total = Math.min(L.maxOutH || 999999, Math.round((L.maxScrollDeltaCss + tail) * L.scaleY));
    if (total > L.outH) parts.push('约 ' + total + ' px');
  }
  if (L.autoScrolling) parts.push('自动滚动中…');
  L.status.textContent = parts.join(' · ');
  if (L.autoBtn) {
    if (L.autoScrolling) {
      L.autoBtn.textContent = '停止滚动';
      L.autoBtn.classList.add('stopping');
      L.autoBtn.disabled = !!L.finishing;
    } else {
      L.autoBtn.textContent = '自动滚到底';
      L.autoBtn.classList.remove('stopping');
      L.autoBtn.disabled = !L.ready || L.maxScrollDeltaCss <= 0 || L.atBottom || L.capped || !!L.finishing;
    }
  }
  if (L.finishBtn) L.finishBtn.disabled = !L.ready || !L.frameCount || !!L.finishing;
}

function _vizPhiLongCaptureMaxTarget(L) {
  if (!L || !L.outCanvas || !L.outHFrame) return L ? L.currentDeltaCss : 0;
  const overlapPx = Math.max(4, Math.round(L.outHFrame * 0.12));
  const byOverlap = (L.outH - overlapPx) / L.scaleY;
  const byHeight = (L.maxOutH - L.outHFrame) / L.scaleY;
  return Math.max(L.currentDeltaCss, Math.min(L.maxScrollDeltaCss, byOverlap, byHeight));
}

async function _vizPhiLongCaptureFrame(L, opts) {
  if (!L || L.closed) throw new Error('已取消');
  const deltaCss = Math.max(0, Number(opts && opts.deltaCss) || 0);
  const res = await _vizPhiReqBridgeIframe(L.iframe, {
    op: 'shot',
    scale: L.scaleRequest,
    skipFixed: L.frameCount > 0,
    point: { x: L.point.x, y: L.point.y },
  }, 30000);
  if (!L || L.closed) return;
  const raw = res && res.shot;
  if (!raw || !_vizPhiShotDataOk(raw.dataUrl, VIZ_PHI_SHOT_RAW_MAX)) throw new Error('截图数据无效');
  const meta = raw.meta || {};
  const innerW = Math.max(1, Number(meta.innerW) || L.innerW);
  const innerH = Math.max(1, Number(meta.innerH) || L.innerH);
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('截图解码失败'));
    im.src = raw.dataUrl;
  });
  if (!L || L.closed) return;
  if (L.frameCount === 0) {
    const shotW = Math.max(1, Number(raw.width) || img.naturalWidth || 1);
    const shotH = Math.max(1, Number(raw.height) || img.naturalHeight || 1);
    const sx = Math.max(0.01, shotW / innerW);
    const sy = Math.max(0.01, shotH / innerH);
    L.outW = Math.max(1, Math.round(L.cropCss.w * sx));
    L.outHFrame = Math.max(1, Math.round(L.cropCss.h * sy));
    L.scaleY = L.outHFrame / L.cropCss.h;
    L.maxOutH = Math.min(VIZ_PHI_SHOT_LONG_MAX_H,
      Math.max(1, Math.floor(VIZ_PHI_SHOT_LONG_MAX_PIXELS / L.outW)));
    if (L.outHFrame > L.maxOutH) throw new Error('选区过高，超出长图尺寸上限');
    L.outCanvas = document.createElement('canvas');
    L.outCanvas.width = L.outW;
    L.outCanvas.height = L.outHFrame;
    L.accH = L.outHFrame;
    L.outH = 0;
  }
  const deltaPx = Math.max(0, Math.round(deltaCss * L.scaleY));
  const step = vizPhiShotStitchStep(L.outH, deltaPx, L.outHFrame);
  if (step.gap) throw new Error('两次截图之间漏了内容，请重新长截图');
  L.currentDeltaCss = Math.max(0, deltaCss);
  if (step.rows <= 0) { img.src = ''; return; }
  const rows = Math.max(1, step.rows);
  const shotW = Math.max(1, Number(raw.width) || img.naturalWidth || 1);
  const shotH = Math.max(1, Number(raw.height) || img.naturalHeight || 1);
  const srcScaleX = shotW / innerW;
  const srcScaleY = shotH / innerH;
  const baseSrcX = L.cropCss.x * srcScaleX;
  const baseSrcY = L.cropCss.y * srcScaleY;
  const srcW = Math.max(1, L.cropCss.w * srcScaleX);
  const srcH = Math.max(1, L.cropCss.h * srcScaleY);
  const newBottom = L.outH + rows;
  if (newBottom > L.maxOutH) {
    img.src = '';
    L.capped = true;
    return;
  }
  // 滚到页面/容器底部时，选区下沿到可视区底部还可能有内容（浏览器无法再滚）；
  // 这不是重叠帧，而应作为最后一截补齐，避免“自动滚到底”漏掉页面尾部。
  let extraRows = 0;
  if (opts && opts.extendBottom && !L.bottomExtended) {
    L.bottomExtended = true;
    const viewBottom = Number(L.viewBottom) || 0;
    const cropBottom = L.cropCss.y + L.cropCss.h;
    const extraCss = Math.max(0, viewBottom - cropBottom);
    const wantRows = Math.round(extraCss * L.scaleY);
    if (wantRows > 0) {
      extraRows = Math.min(wantRows, Math.max(0, L.maxOutH - newBottom));
      if (extraRows < wantRows) L.capped = true;
      var extraSrcY = baseSrcY + srcH;
      var extraSrcH = Math.max(0, Math.min(shotH - extraSrcY, (extraRows / L.scaleY) * srcScaleY));
      if (extraSrcH <= 0) extraRows = 0;
    }
  }
  const totalBottom = newBottom + extraRows;
  if (totalBottom > L.outCanvas.height) {
    const next = document.createElement('canvas');
    next.width = L.outW;
    next.height = Math.min(L.maxOutH, Math.max(totalBottom, Math.min(L.maxOutH, Math.max(L.accH * 2, totalBottom))));
    const ng = next.getContext('2d');
    if (!ng) throw new Error('无法创建长图画布');
    ng.fillStyle = '#ffffff';
    ng.fillRect(0, 0, next.width, next.height);
    ng.drawImage(L.outCanvas, 0, 0);
    L.outCanvas = next;
    L.accH = next.height;
  }
  const g = L.outCanvas.getContext('2d');
  if (!g) throw new Error('无法创建长图画布');
  const rowStart = L.outHFrame - rows;
  const sliceSrcY = baseSrcY + (rowStart / L.outHFrame) * srcH;
  const sliceH = (rows / L.outHFrame) * srcH;
  g.fillStyle = '#ffffff';
  g.fillRect(0, L.outH, L.outW, rows);
  g.drawImage(img, baseSrcX, sliceSrcY, srcW, sliceH, 0, L.outH, L.outW, rows);
  if (extraRows > 0) {
    g.fillRect(0, newBottom, L.outW, extraRows);
    g.drawImage(img, baseSrcX, extraSrcY, srcW, extraSrcH, 0, newBottom, L.outW, extraRows);
  }
  L.outH = totalBottom;
  L.frameCount++;
  try { img.src = ''; } catch (e) { /* 释放 */ }
  if (L.outH >= L.maxOutH - 0.5) L.capped = true;
}

async function _vizPhiLongCapturePump(L, force) {
  if (!L || L.closed || L.pumping || L.finishing) return;
  if (!L.ready && L.frameCount === 0) return;
  L.pumping = true;
  try {
    while (L === _vizPhiLongCapture && !L.closed && !L.finishing) {
      if (!L.frameCount) break;
      let advance = 0;
      if (L.autoScrolling) advance = L.stepLimitCss;
      else {
        if (!force && L.wheelAccum < 12) break;
        advance = Math.min(L.stepLimitCss, L.wheelAccum);
        if (advance <= 0) break;
      }
      const maxT = _vizPhiLongCaptureMaxTarget(L);
      const target = Math.min(L.maxScrollDeltaCss, maxT, L.currentDeltaCss + advance);
      if (target <= L.currentDeltaCss + 0.25) {
        L.autoScrolling = false;
        L.wheelAccum = 0;
        if (L.currentDeltaCss >= L.maxScrollDeltaCss - 0.5) L.atBottom = true;
        else L.capped = true;
        break;
      }
      if (!L.autoScrolling) {
        L.wheelAccum = Math.max(0, L.wheelAccum - (target - L.currentDeltaCss));
      } else {
        L.wheelAccum = 0;
      }
      const res = await _vizPhiReqBridgeIframe(L.iframe, {
        op: 'scroll-to',
        targetId: L.scrollTargetId || undefined,
        point: { x: L.point.x, y: L.point.y },
        y: L.startScrollY + target,
      }, 15000);
      if (!L || L.closed || L.finishing) break;
      const sc = res && res.info && res.info.scroll;
      if (sc) {
        if (sc.targetId && !L.scrollTargetId) L.scrollTargetId = String(sc.targetId);
        if (typeof sc.scrollY === 'number') {
          const maxY = Math.max(L.maxScrollY, Number(sc.maxScrollY) || 0);
          L.maxScrollY = maxY;
          L.maxScrollDeltaCss = Math.max(0, maxY - L.startScrollY);
        }
      }
      const actualScrollY = sc && typeof sc.scrollY === 'number'
        ? Number(sc.scrollY) : (L.startScrollY + target);
      const actualDelta = Math.max(0, actualScrollY - L.startScrollY);
      if (actualDelta <= L.currentDeltaCss + 0.25) {
        L.autoScrolling = false;
        L.wheelAccum = 0;
        if (actualScrollY >= L.maxScrollY - 0.5 || target >= L.maxScrollDeltaCss - 0.5) L.atBottom = true;
        else L.capped = true;
        break;
      }
      const reachedBottom = actualScrollY >= L.maxScrollY - 0.5;
      await _vizPhiLongCaptureFrame(L, { deltaCss: actualDelta, extendBottom: reachedBottom });
      if (!L || L.closed || L.finishing) break;
      if (reachedBottom) {
        L.atBottom = true;
        L.autoScrolling = false;
      }
      if (L.outH >= L.maxOutH - 0.5) {
        L.capped = true;
        L.autoScrolling = false;
      }
      _vizPhiLongCaptureUpdateHud(L);
      if (L.atBottom || L.capped) {
        L.wheelAccum = 0;
        break;
      }
      force = false;
      if (!L.autoScrolling && L.wheelAccum < 12) break;
    }
  } catch (err) {
    if (L === _vizPhiLongCapture && !L.closed) {
      const st = L.st;
      const msg = String((err && err.message) || err || '长截图失败');
      _vizPhiLongCaptureClose(L, false);
      _vizPhiAssistantNotice(st, '长截图失败：' + vizPhiClamp(msg, 120), 'error');
      if (typeof showToast === 'function') showToast('长截图失败');
    }
  } finally {
    L.pumping = false;
    if (L === _vizPhiLongCapture && !L.closed) {
      if (L.frameCount && !L.finishing) L.ready = true;
      _vizPhiLongCaptureUpdateHud(L);
      if (!L.finishing && !L.autoScrolling && L.wheelAccum > 0
        && !L.atBottom && !L.capped && !L.wheelTimer) {
        L.wheelTimer = window.setTimeout(() => {
          if (!L || L.closed) return;
          L.wheelTimer = 0;
          if (L !== _vizPhiLongCapture || L.pumping || L.finishing) return;
          if (L.wheelAccum > 0 && !L.atBottom && !L.capped) {
            _vizPhiLongCapturePump(L, true).catch(() => {});
          }
        }, 180);
      }
    }
  }
}

async function _vizPhiLongCaptureBoot(L) {
  const ctx = _vizPhiResolveMount(L.mount);
  const iframe = (ctx && ctx.iframe) || (L.mount && L.mount.iframe) || null;
  if (!iframe) throw new Error('可视化还没加载好');
  L.iframe = iframe;
  let rect = null;
  try { rect = iframe.getBoundingClientRect ? iframe.getBoundingClientRect() : null; } catch (e) { rect = null; }
  const wPx = Math.max(1, (rect && rect.width) || iframe.clientWidth || 1);
  const hPx = Math.max(1, (rect && rect.height) || iframe.clientHeight || 1);
  const cx = L.cropNorm.x + L.cropNorm.w / 2;
  const cy = L.cropNorm.y + L.cropNorm.h / 2;
  const res = await _vizPhiReqBridgeIframe(iframe, {
    op: 'scroll-info',
    point: { x: cx * wPx, y: cy * hPx },
  }, 15000);
  if (!L || L.closed) return;
  const info = res && res.info;
  if (!info || !info.scroll) throw new Error('拿不到页面滚动信息');
  const innerW = Math.max(1, Number(info.innerW) || 1);
  const innerH = Math.max(1, Number(info.innerH) || 1);
  const sc = info.scroll;
  const docRect = { x: 0, y: 0, w: innerW, h: innerH };
  let viewRect = docRect;
  if (sc.kind !== 'document') {
    const r = sc.rect || { x: 0, y: 0, w: innerW, h: innerH };
    const vr = {
      x: Number(r.x) || 0,
      y: Number(r.y) || 0,
      w: Math.max(1, Math.min(Number(r.w) || innerW, Number(sc.clientW) || innerW)),
      h: Math.max(1, Math.min(Number(r.h) || innerH, Number(sc.clientH) || innerH)),
    };
    viewRect = vizPhiShotClampRect(vr, docRect) || docRect;
  }
  const rawCrop = {
    x: L.cropNorm.x * innerW,
    y: L.cropNorm.y * innerH,
    w: L.cropNorm.w * innerW,
    h: L.cropNorm.h * innerH,
  };
  const crop = vizPhiShotClampRect(rawCrop, viewRect);
  if (!crop || crop.w < 8 || crop.h < 8) {
    throw new Error('选区不在可滚动区域内，请重新框选');
  }
  L.innerW = innerW;
  L.innerH = innerH;
  L.dpr = Math.max(1, Number(info.dpr) || 1);
  L.cropCss = crop;
  L.viewRect = viewRect;
  L.viewBottom = sc.kind === 'document' ? innerH : (viewRect.y + viewRect.h);
  L.scroll = sc;
  L.scrollTargetId = String(sc.targetId || '');
  L.startScrollY = Number(sc.scrollY) || 0;
  L.maxScrollY = Math.max(L.startScrollY, Number(sc.maxScrollY) || 0);
  L.maxScrollDeltaCss = Math.max(0, L.maxScrollY - L.startScrollY);
  L.currentDeltaCss = 0;
  L.point = { x: crop.x + crop.w / 2, y: crop.y + crop.h / 2 };
  L.scaleRequest = Math.min(2, Math.max(1, L.dpr));
  L.stepLimitCss = Math.max(16, crop.h * 0.78);
  L.overlapCss = Math.max(8, crop.h - L.stepLimitCss);
  L.autoScrolling = false;
  L.pumping = false;
  L.finishing = false;
  L.atBottom = false;
  L.capped = false;
  L.wheelAccum = 0;
  L.frameCount = 0;
  L.outH = 0;
  L.ready = false;
  _vizPhiLongCaptureSyncBox(L);
  if (L.status) L.status.textContent = '正在截取第一屏…';
  _vizPhiLongCaptureEnable(L, false);
  await _vizPhiLongCaptureFrame(L, { deltaCss: 0 });
  if (!L || L.closed) return;
  if (L.maxScrollDeltaCss <= 0) L.atBottom = true;
  _vizPhiLongCaptureEnable(L, true);
  _vizPhiLongCaptureUpdateHud(L);
}

function _vizPhiLongStart(s) {
  if (!s || !s.sel || s.kind === 'long') return;
  const crop = vizPhiShotCropRect(s.imgRect, s.imgW, s.imgH, s.sel);
  if (!crop || crop.w < 4 || crop.h < 4) {
    _vizPhiShotToast(s, '选区太小，无法生成长截图');
    return;
  }
  const norm = {
    x: crop.x / Math.max(1, s.imgW),
    y: crop.y / Math.max(1, s.imgH),
    w: crop.w / Math.max(1, s.imgW),
    h: crop.h / Math.max(1, s.imgH),
  };
  const mount = s.mount;
  const st = s.st;
  const source = s.source;
  const replaceIdx = s.replaceIdx;
  if (_vizPhiLongCapture) _vizPhiLongCaptureClose(_vizPhiLongCapture, false);
  _vizPhiShotClose(false);
  const L = {
    kind: 'capture',
    mount: mount,
    st: st,
    source: source,
    replaceIdx: replaceIdx,
    cropNorm: norm,
    iframe: null,
    root: null,
    ready: false,
    frameCount: 0,
    outH: 0,
    currentDeltaCss: 0,
  };
  _vizPhiLongCapture = L;
  _vizPhiLongCaptureBuild(L);
  _vizPhiLongCaptureBoot(L).catch((err) => {
    if (_vizPhiLongCapture !== L) return;
    const msg = String((err && err.message) || err || '长截图失败');
    _vizPhiLongCaptureClose(L, false);
    _vizPhiAssistantNotice(st, '长截图失败：' + vizPhiClamp(msg, 120), 'error');
    if (typeof showToast === 'function') showToast('长截图失败');
  });
}

function _vizPhiLongCaptureToggleAuto(L) {
  if (!L || L.closed || L.finishing) return;
  if (L.autoScrolling) {
    L.autoScrolling = false;
    L.wheelAccum = 0;
    _vizPhiLongCaptureUpdateHud(L);
    return;
  }
  if (L.maxScrollDeltaCss <= 0) {
    _vizPhiLongCaptureToast(L, '当前页面没有更多可滚动内容');
    return;
  }
  if (L.atBottom || L.capped) {
    _vizPhiLongCaptureToast(L, L.atBottom ? '已滚到底，点「完成」生成长图' : '已达长图上限，点「完成」生成长图');
    return;
  }
  L.autoScrolling = true;
  L.wheelAccum = 0;
  _vizPhiLongCaptureUpdateHud(L);
  _vizPhiLongCapturePump(L).catch(() => {});
}

function _vizPhiLongCaptureFinish(L) {
  if (!L || L.closed || L.finishing) return;
  if (!L.frameCount || !L.outCanvas) {
    _vizPhiLongCaptureToast(L, '还没有截到画面，请稍候');
    return;
  }
  L.finishing = true;
  L.autoScrolling = false;
  L.wheelAccum = 0;
  _vizPhiLongCaptureUpdateHud(L);
  const wait = () => {
    if (L !== _vizPhiLongCapture || L.closed) return;
    if (L.pumping) { window.setTimeout(wait, 60); return; }
    const canvas = document.createElement('canvas');
    canvas.width = L.outW;
    canvas.height = Math.max(1, L.outH);
    const g = canvas.getContext('2d');
    if (!g) {
      const st = L.st;
      _vizPhiLongCaptureClose(L, false);
      _vizPhiAssistantNotice(st, '长截图失败：无法创建长图画布', 'error');
      return;
    }
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(L.outCanvas, 0, 0, L.outW, L.outH, 0, 0, canvas.width, canvas.height);
    const mount = L.mount;
    const source = L.source;
    const replaceIdx = L.replaceIdx;
    _vizPhiLongCaptureClose(L, false);
    _vizPhiShotOpenLong(mount, {
      base: canvas,
      width: canvas.width,
      height: canvas.height,
      source: source,
      previewSrc: _vizPhiLongPreviewUrl(canvas),
    }, replaceIdx);
  };
  wait();
}

function _vizPhiLongCaptureClose(L, cancelled) {
  const s = L || _vizPhiLongCapture;
  if (!s) return;
  if (_vizPhiLongCapture === s) _vizPhiLongCapture = null;
  if (s.closed) return;
  s.closed = true;
  s.autoScrolling = false;
  if (s.wheelTimer) {
    window.clearTimeout(s.wheelTimer);
    s.wheelTimer = 0;
  }
  if (s.toastTimer) {
    window.clearTimeout(s.toastTimer);
    s.toastTimer = 0;
  }
  if (s.onWheel) {
    try { window.removeEventListener('wheel', s.onWheel); } catch (e) { /* 已移除 */ }
    s.onWheel = null;
  }
  if (s.onKey) {
    try { document.removeEventListener('keydown', s.onKey, true); } catch (e) { /* 已移除 */ }
    s.onKey = null;
  }
  if (s.onResize) {
    try { window.removeEventListener('resize', s.onResize); } catch (e) { /* 已移除 */ }
    s.onResize = null;
  }
  if (s.root && s.root.parentNode) {
    try { s.root.parentNode.removeChild(s.root); } catch (e) { /* 已移除 */ }
  }
  s.root = null;
  if (!s.restoredScroll && s.iframe && s.startScrollY != null && s.point) {
    s.restoredScroll = true;
    try {
      _vizPhiReqBridgeIframe(s.iframe, {
        op: 'scroll-to',
        targetId: s.scrollTargetId || undefined,
        point: s.point,
        y: s.startScrollY,
      }, 4000).catch(() => {});
    } catch (e) { /* 忽略 */ }
  }
}


// ===== 长截图编辑器（2026-12-16） =====
// 独立可滚动长图编辑窗：滚轮/拖动浏览整张长图，支持框选裁剪、画框/箭头/文字标注，
// 复制/保存高清 PNG，完成后拆成有序分段随消息发送。
function _vizPhiShotLongFlatten(s) {
  if (!s || !s.base) return null;
  const W = Math.max(1, Math.round(s.imgW));
  const H = Math.max(1, Math.round(s.imgH));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  try { ctx.drawImage(s.base, 0, 0, W, H); } catch (e) { return null; }
  const map = (x, y) => ({ x: Number(x) || 0, y: Number(y) || 0 });
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  s.strokes.forEach((cmd) => _vizPhiShotDrawCmd(ctx, cmd, map, 1, s.base));
  ctx.restore();
  return canvas;
}

function _vizPhiShotLongCopy(s) {
  if (!s || !s.base) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotLongFlatten(s);
  if (!canvas) { _vizPhiShotToast(s, '长截图生成失败，请重试'); return; }
  _vizPhiShotCopyCanvas(canvas, 'phymathia-long-shot', (msg) => _vizPhiShotToast(s, msg));
}

function _vizPhiShotLongSave(s) {
  if (!s || !s.base) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotLongFlatten(s);
  if (!canvas) { _vizPhiShotToast(s, '长截图生成失败，请重试'); return; }
  if (_vizPhiShotTriggerDownload(canvas, 'phymathia-long-shot-' + Date.now() + '.png')) {
    _vizPhiShotToast(s, '已保存高清长图 PNG');
  } else {
    _vizPhiShotToast(s, '保存失败，请重试');
  }
}

function _vizPhiShotLongDone(s) {
  if (!s || !s.base) return;
  if (s.text) _vizPhiShotTextCommit(s);
  const canvas = _vizPhiShotLongFlatten(s);
  if (!canvas) { _vizPhiShotToast(s, '长截图生成失败，请重试'); return; }
  const edit = _vizPhiShotEncodeEdit(canvas);
  if (!edit) { _vizPhiShotToast(s, '长截图编码失败，请裁剪小一点再试'); return; }
  const segs = _vizPhiShotLongSegments(canvas);
  if (!segs || !segs.length) { _vizPhiShotToast(s, '长截图分段失败，请裁剪小一点再试'); return; }
  const st = s.st;
  const replaceIdx = s.replaceIdx;
  const source = s.source;
  _vizPhiShotClose(false);
  const added = _vizPhiAddShot(st, {
    dataUrl: edit.dataUrl,
    width: edit.width,
    height: edit.height,
    source,
    long: true,
    segmentCount: segs.length,
    segments: segs,
  }, replaceIdx);
  if (!added) {
    _vizPhiAssistantNotice(st, '长截图添加失败，请重试。', 'notice');
    return;
  }
  const problem = vizPhiShotPayloadProblem(st.attachments);
  if (problem) {
    _vizPhiAssistantNotice(st, problem, 'error');
    if (typeof showToast === 'function') {
      showToast('长截图已添加（' + segs.length + ' 段），但超过单次 ' + VIZ_PHI_SHOT_MAX_IMAGES + ' 张上限');
    }
  } else if (typeof showToast === 'function') {
    showToast('已添加长截图（' + segs.length + ' 段）');
  }
}

function _vizPhiShotLongSyncRect(s) {
  if (!s || !s.canvas) return s && s.imgRect ? s.imgRect : null;
  let r = null;
  try { r = s.canvas.getBoundingClientRect(); } catch (e) { r = null; }
  if (!r || !r.width || !r.height) return s.imgRect;
  s.imgRect = { x: r.left, y: r.top, w: r.width, h: r.height };
  return s.imgRect;
}

function _vizPhiShotLongClientToImage(s, ev) {
  if (!s) return null;
  _vizPhiShotLongSyncRect(s);
  const r = s.imgRect;
  if (!r || r.w <= 0 || r.h <= 0) return null;
  const pt = _vizPhiShotPoint(ev);
  const x = (pt.x - r.x) / r.w * s.imgW;
  const y = (pt.y - r.y) / r.h * s.imgH;
  return {
    x: Math.max(0, Math.min(s.imgW, x)),
    y: Math.max(0, Math.min(s.imgH, y)),
  };
}

function _vizPhiShotLongLayout(s, keepRatio) {
  if (!s || _vizPhiShotSession !== s || !s.root || !s.scrollEl || !s.stage || !s.canvas) return;
  const oldH = s.scrollEl.scrollHeight || 1;
  const ratio = s.scrollEl.scrollTop / Math.max(1, oldH - (s.scrollEl.clientHeight || 0));
  const vw = Math.max(1, (typeof window !== 'undefined' && window.innerWidth) || 1);
  const availW = Math.max(160, vw - 40);
  let dw = Math.min(s.imgW, availW);
  dw = Math.max(1, Math.round(dw));
  let dh = Math.max(1, Math.round(s.imgH * (dw / s.imgW)));
  s.displayW = dw;
  s.displayH = dh;
  s.stage.style.width = dw + 'px';
  s.stage.style.height = dh + 'px';
  s.canvas.style.width = dw + 'px';
  s.canvas.style.height = dh + 'px';
  let k = Math.max(1, Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const maxPix = 8000000;
  if (dw * dh * k * k > maxPix) k = Math.sqrt(maxPix / (dw * dh));
  if (dh * k > 16000) k = 16000 / dh;
  if (dw * k > 16000) k = 16000 / dw;
  k = Math.max(0.15, k);
  const bw = Math.max(1, Math.round(dw * k));
  const bh = Math.max(1, Math.round(dh * k));
  if (s.canvas.width !== bw) s.canvas.width = bw;
  if (s.canvas.height !== bh) s.canvas.height = bh;
  s.renderScale = k;
  s.imgRect = { x: 0, y: 0, w: dw, h: dh };
  if (keepRatio) {
    try {
      const maxScroll = Math.max(0, s.scrollEl.scrollHeight - s.scrollEl.clientHeight);
      s.scrollEl.scrollTop = Math.round(ratio * maxScroll);
    } catch (e) { /* 忽略 */ }
  }
  _vizPhiShotLongRender(s);
}

function _vizPhiShotLongRender(s) {
  if (!s || !s.canvas || !s.base) return;
  const ctx = s.canvas.getContext('2d');
  if (!ctx) return;
  const k = s.renderScale || 1;
  const dw = s.displayW;
  const dh = s.displayH;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, dw, dh);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingEnabled = true;
  try { ctx.drawImage(s.base, 0, 0, s.imgW, s.imgH, 0, 0, dw, dh); } catch (e) { /* 保持空白 */ }
  const sx = s.imgW > 0 ? dw / s.imgW : 1;
  const sy = s.imgH > 0 ? dh / s.imgH : 1;
  const map = (x, y) => ({ x: (Number(x) || 0) * sx, y: (Number(y) || 0) * sy });
  const scale = (sx + sy) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, dw, dh);
  ctx.clip();
  s.strokes.forEach((cmd) => _vizPhiShotDrawCmd(ctx, cmd, map, scale, s.base));
  if (s.draft) _vizPhiShotDrawCmd(ctx, s.draft, map, scale, s.base);
  ctx.restore();
  if (s.cropDraft) {
    const r = s.cropDraft;
    const x = Math.max(0, r.x * sx);
    const y = Math.max(0, r.y * sy);
    const w = Math.max(0, Math.min(dw - x, r.w * sx));
    const h = Math.max(0, Math.min(dh - y, r.h * sy));
    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.5)';
    ctx.fillRect(0, 0, dw, y);
    ctx.fillRect(0, y + h, dw, Math.max(0, dh - y - h));
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, Math.max(0, dw - x - w), h);
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(x + 0.75, y + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5));
    ctx.restore();
  }
}

function _vizPhiShotLongCropClear(s) {
  if (!s) return;
  if (s.drag && s.drag.kind === 'crop') {
    _vizPhiShotUnbindDrag(s);
    s.drag = null;
  }
  s.cropDraft = null;
  if (s.canvas) s.canvas.style.cursor = '';
  if (_vizPhiShotSession === s) _vizPhiShotLongRender(s);
}

function _vizPhiShotLongUndo(s) {
  if (!s) return;
  if (s.cropUndo) {
    const u = s.cropUndo;
    s.cropUndo = null;
    s.base = u.base;
    s.imgW = u.imgW;
    s.imgH = u.imgH;
    s.strokes = u.strokes;
    s.cropDraft = null;
    s.draft = null;
    _vizPhiShotLongLayout(s, true);
    _vizPhiShotSyncTools(s);
    _vizPhiShotToast(s, '已撤销裁剪');
    return;
  }
  if (!s.strokes.length) return;
  s.strokes.pop();
  _vizPhiShotLongRender(s);
  _vizPhiShotSyncTools(s);
}

function _vizPhiShotLongApplyCrop(s, rect) {
  if (!s || !s.base || !rect) return;
  const x = Math.max(0, Math.min(s.imgW - 1, Math.round(rect.x)));
  const y = Math.max(0, Math.min(s.imgH - 1, Math.round(rect.y)));
  const w = Math.max(1, Math.min(s.imgW - x, Math.round(rect.w)));
  const h = Math.max(1, Math.min(s.imgH - y, Math.round(rect.h)));
  if (w < 8 || h < 8) {
    s.cropDraft = null;
    _vizPhiShotLongRender(s);
    _vizPhiShotToast(s, '裁剪区域太小，请拖大一点');
    return;
  }
  if (w >= s.imgW - 1 && h >= s.imgH - 1) {
    s.cropDraft = null;
    _vizPhiShotLongRender(s);
    _vizPhiShotToast(s, '裁剪区域就是整张图，未改动');
    return;
  }
  const oldBase = s.base;
  const prev = {
    base: oldBase,
    imgW: s.imgW,
    imgH: s.imgH,
    strokes: s.strokes,
    keep: s.imgW * s.imgH <= 6000000,
  };
  const next = document.createElement('canvas');
  next.width = w;
  next.height = h;
  const g = next.getContext('2d');
  if (!g) {
    _vizPhiShotToast(s, '裁剪失败，请重试');
    return;
  }
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, w, h);
  g.drawImage(oldBase, x, y, w, h, 0, 0, w, h);
  const remap = (cmd) => {
    const out = Object.assign({}, cmd);
    delete out._mosaic;
    if (typeof out.x1 === 'number') out.x1 -= x;
    if (typeof out.y1 === 'number') out.y1 -= y;
    if (typeof out.x2 === 'number') out.x2 -= x;
    if (typeof out.y2 === 'number') out.y2 -= y;
    if (typeof out.x === 'number') out.x -= x;
    if (typeof out.y === 'number') out.y -= y;
    if (Array.isArray(cmd.points)) {
      out.points = cmd.points.map((p) => ({
        x: (Number(p && p.x) || 0) - x,
        y: (Number(p && p.y) || 0) - y,
      }));
    }
    return out;
  };
  s.strokes = s.strokes.map(remap);
  s.base = next;
  s.imgW = w;
  s.imgH = h;
  s.cropUndo = prev.keep ? prev : null;
  s.cropDraft = null;
  s.draft = null;
  s.tool = 'move';
  _vizPhiShotLongLayout(s, true);
  _vizPhiShotSyncTools(s);
  _vizPhiShotToast(s, prev.keep ? '已裁剪 · 可点撤销或 Ctrl+Z 还原' : '已裁剪');
}

function _vizPhiShotLongBindDrag(s) {
  if (!s || !s.drag) return;
  _vizPhiShotUnbindDrag(s);
  const move = (ev) => _vizPhiShotLongDragMove(s, ev);
  const up = (ev) => {
    _vizPhiShotLongDragMove(s, ev);
    _vizPhiShotUnbindDrag(s);
    _vizPhiShotLongDragUp(s);
  };
  const cancel = () => {
    _vizPhiShotUnbindDrag(s);
    s.drag = null;
    s.draft = null;
    s.cropDraft = null;
    if (s.canvas) s.canvas.style.cursor = '';
    _vizPhiShotLongRender(s);
  };
  s.drag.listeners = { move, up, cancel };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
}

function _vizPhiShotLongDragMove(s, ev) {
  const d = s && s.drag;
  if (!d || !ev) return;
  if (d.kind === 'pan') {
    if (!s.scrollEl) return;
    s.scrollEl.scrollLeft = d.scrollLeft - (Number(ev.clientX) - d.startX);
    s.scrollEl.scrollTop = d.scrollTop - (Number(ev.clientY) - d.startY);
    return;
  }
  if (d.kind === 'crop') {
    const pt = _vizPhiShotLongClientToImage(s, ev);
    if (!pt) return;
    d.x2 = pt.x;
    d.y2 = pt.y;
    const x = Math.max(0, Math.min(d.x1, d.x2));
    const y = Math.max(0, Math.min(d.y1, d.y2));
    s.cropDraft = {
      x: x,
      y: y,
      w: Math.max(0, Math.min(s.imgW, Math.max(d.x1, d.x2)) - x),
      h: Math.max(0, Math.min(s.imgH, Math.max(d.y1, d.y2)) - y),
    };
    _vizPhiShotLongRender(s);
    return;
  }
  if (d.kind === 'draw') {
    const pt = _vizPhiShotLongClientToImage(s, ev);
    if (!pt) return;
    const cmd = d.cmd;
    cmd.x2 = pt.x;
    cmd.y2 = pt.y;
    if (cmd.tool === 'pen') {
      const points = cmd.points;
      const last = points[points.length - 1];
      if (!last || Math.abs(last.x - pt.x) + Math.abs(last.y - pt.y) > 0.5) points.push(pt);
    }
    s.draft = cmd;
    _vizPhiShotLongRender(s);
  }
}

function _vizPhiShotLongDragUp(s) {
  const d = s && s.drag;
  if (!d) return;
  s.drag = null;
  if (d.kind === 'pan') {
    if (s.canvas) s.canvas.style.cursor = '';
    return;
  }
  if (d.kind === 'crop') {
    const r = s.cropDraft;
    s.cropDraft = null;
    if (r && r.w >= 8 && r.h >= 8) _vizPhiShotLongApplyCrop(s, r);
    else {
      _vizPhiShotLongRender(s);
      if (r) _vizPhiShotToast(s, '裁剪区域太小，请拖大一点');
    }
    return;
  }
  if (d.kind === 'draw') {
    const cmd = d.cmd;
    s.draft = null;
    if (_vizPhiShotCmdValid(cmd)) {
      s.strokes.push(cmd);
      s.cropUndo = null;
    }
    _vizPhiShotLongRender(s);
    _vizPhiShotSyncTools(s);
  }
}

function _vizPhiShotLongOnDown(s, ev) {
  if (!s || !s.root) return;
  if (ev.button != null && ev.button !== 0) return;
  if (_vizPhiShotClosest(ev.target, '.viz-shot-toolbar')
    || _vizPhiShotClosest(ev.target, '.viz-shot-text-input')) return;
  if (!_vizPhiShotClosest(ev.target, '.viz-shot-long-canvas')) return;
  ev.preventDefault();
  if (s.text) _vizPhiShotTextCommit(s);
  const pt = _vizPhiShotLongClientToImage(s, ev);
  if (!pt) return;
  if (s.tool === 'move') {
    s.drag = {
      kind: 'pan',
      startX: Number(ev.clientX) || 0,
      startY: Number(ev.clientY) || 0,
      scrollLeft: s.scrollEl ? s.scrollEl.scrollLeft : 0,
      scrollTop: s.scrollEl ? s.scrollEl.scrollTop : 0,
    };
    if (s.canvas) s.canvas.style.cursor = 'grabbing';
    _vizPhiShotLongBindDrag(s);
    return;
  }
  if (s.tool === 'crop') {
    s.drag = { kind: 'crop', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    s.cropDraft = { x: pt.x, y: pt.y, w: 0, h: 0 };
    _vizPhiShotLongBindDrag(s);
    _vizPhiShotLongRender(s);
    return;
  }
  if (s.tool === 'text') {
    _vizPhiShotLongSyncRect(s);
    _vizPhiShotTextStart(s, { x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0 });
    return;
  }
  _vizPhiShotLongSyncRect(s);
  const perScreen = s.imgRect && s.imgRect.h > 0 ? s.imgH / s.imgRect.h : 1;
  const cmd = {
    tool: s.tool,
    x1: pt.x,
    y1: pt.y,
    x2: pt.x,
    y2: pt.y,
    color: s.color,
    width: Math.max(1, 3 * perScreen),
  };
  if (s.tool === 'pen') cmd.points = [{ x: pt.x, y: pt.y }];
  s.drag = { kind: 'draw', cmd };
  s.draft = cmd;
  _vizPhiShotLongBindDrag(s);
  _vizPhiShotLongRender(s);
}

function _vizPhiShotLongBind(s) {
  const root = s.root;
  root.addEventListener('pointerdown', (ev) => _vizPhiShotLongOnDown(s, ev));
  root.addEventListener('contextmenu', (ev) => {
    if (_vizPhiShotClosest(ev.target, '.viz-shot-toolbar')) return;
    ev.preventDefault();
    _vizPhiShotClose(true);
  });
  s.toolbar.addEventListener('click', (ev) => _vizPhiShotOnToolbar(s, ev));
  s.onKey = (ev) => _vizPhiShotOnKey(s, ev);
  document.addEventListener('keydown', s.onKey, true);
  s.onResize = () => { if (_vizPhiShotSession === s) _vizPhiShotLongLayout(s, true); };
  window.addEventListener('resize', s.onResize);
  if (s.canvas) {
    s.canvas.addEventListener('pointermove', (ev) => {
      if (!s.drag && s.canvas) s.canvas.style.cursor = s.tool === 'move' ? 'grab' : (s.tool === 'text' ? 'text' : 'crosshair');
    });
  }
}

function _vizPhiShotLongBuild(s) {
  const root = document.createElement('div');
  root.className = 'viz-shot-overlay viz-shot-long-editor';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '长截图编辑');
  root.innerHTML = ''
    + '<div class="viz-shot-long-top">'
    + '<div class="viz-shot-hint">滚轮浏览 · 框选裁剪 / 画框 / 箭头 / 文字标注</div>'
    + '<div class="viz-shot-toolbar">' + _vizPhiShotToolbarHtml(true) + '</div>'
    + '</div>'
    + '<div class="viz-shot-long-scroll"><div class="viz-shot-long-stage"><canvas class="viz-shot-long-canvas"></canvas></div></div>'
    + '<div class="viz-shot-toast" hidden></div>';
  document.body.appendChild(root);
  s.root = root;
  s.topBar = root.querySelector('.viz-shot-long-top');
  s.hint = root.querySelector('.viz-shot-hint');
  s.toolbar = root.querySelector('.viz-shot-toolbar');
  s.scrollEl = root.querySelector('.viz-shot-long-scroll');
  s.stage = root.querySelector('.viz-shot-long-stage');
  s.canvas = root.querySelector('.viz-shot-long-canvas');
  s.toast = root.querySelector('.viz-shot-toast');
  s.toastTimer = 0;
  s.undoBtn = root.querySelector('[data-act="undo"]');
  s.handles = [];
  s.sel = null;
  s.limit = null;
  _vizPhiShotLongBind(s);
  _vizPhiShotLongLayout(s, false);
  _vizPhiShotSyncTools(s);
  if (s.canvas) s.canvas.style.cursor = 'grab';
}

function _vizPhiShotLongLoadBase(shot) {
  return new Promise((resolve) => {
    if (!shot) { resolve(null); return; }
    if (shot.base && shot.base.width > 0 && shot.base.height > 0 && typeof shot.base.getContext === 'function') {
      resolve(shot.base);
      return;
    }
    const loadUrl = (url) => new Promise((res) => {
      const im = new Image();
      im.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = Math.max(1, im.naturalWidth || im.width || 1);
          c.height = Math.max(1, im.naturalHeight || im.height || 1);
          const g = c.getContext('2d');
          if (!g) { res(null); return; }
          g.fillStyle = '#ffffff';
          g.fillRect(0, 0, c.width, c.height);
          g.drawImage(im, 0, 0, c.width, c.height);
          res(c);
        } catch (e) { res(null); }
      };
      im.onerror = () => res(null);
      im.src = url;
    });
    (async () => {
      const dataUrl = String(shot.dataUrl || '');
      if (_vizPhiShotDataOk(dataUrl, VIZ_PHI_SHOT_RAW_MAX)) {
        const c = await loadUrl(dataUrl);
        if (c) { resolve(c); return; }
      }
      const segs = Array.isArray(shot.segments) ? shot.segments.filter(Boolean) : [];
      if (!segs.length) { resolve(null); return; }
      const parts = [];
      for (let i = 0; i < segs.length; i++) {
        const url = String(segs[i].dataUrl || '');
        if (!_vizPhiShotDataOk(url, VIZ_PHI_SHOT_DATAURL_MAX)) { resolve(null); return; }
        const part = await loadUrl(url);
        if (!part) { resolve(null); return; }
        parts.push(part);
      }
      const w = Math.max.apply(null, parts.map((p) => p.width));
      const h = parts.reduce((n, p) => n + p.height, 0);
      if (!w || !h || w * h > VIZ_PHI_SHOT_LONG_MAX_PIXELS * 2) { resolve(null); return; }
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      if (!g) { resolve(null); return; }
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
      let y = 0;
      parts.forEach((p) => {
        g.drawImage(p, 0, 0, p.width, p.height, Math.round((w - p.width) / 2), y, p.width, p.height);
        y += p.height;
      });
      resolve(c);
    })();
  });
}

function _vizPhiShotOpenLong(mount, shot, replaceIdx) {
  if (!mount || !shot) return;
  const st = _vizPhiState(mount.vizId);
  _vizPhiActiveMount = mount;
  if (_vizPhiLongCapture) _vizPhiLongCaptureClose(_vizPhiLongCapture, false);
  _vizPhiShotClose(false);
  const s = {
    kind: 'long',
    mount,
    st,
    replaceIdx: Number.isInteger(Number(replaceIdx)) ? Number(replaceIdx) : -1,
    source: shot.source === 'paste' ? 'paste' : 'auto',
    imgW: Math.max(1, Math.round(Number(shot.width) || 1)),
    imgH: Math.max(1, Math.round(Number(shot.height) || 1)),
    base: null,
    strokes: [],
    draft: null,
    drag: null,
    text: null,
    sel: null,
    imgRect: null,
    limit: null,
    tool: 'move',
    color: VIZ_PHI_SHOT_COLORS[0],
    root: null,
    topBar: null,
    hint: null,
    toolbar: null,
    scrollEl: null,
    stage: null,
    canvas: null,
    toast: null,
    toastTimer: 0,
    undoBtn: null,
    handles: [],
    displayW: 0,
    displayH: 0,
    renderScale: 1,
    cropDraft: null,
    cropUndo: null,
    onKey: null,
    onResize: null,
  };
  _vizPhiShotSession = s;
  _vizPhiShotLongLoadBase(shot).then((base) => {
    if (_vizPhiShotSession !== s) return;
    if (!base) {
      _vizPhiShotClose(false);
      _vizPhiAssistantNotice(st, '长截图载入失败，请重新截取。', 'notice');
      if (typeof showToast === 'function') showToast('长截图载入失败');
      return;
    }
    s.base = base;
    s.imgW = Math.max(1, Math.round(base.width || s.imgW || 1));
    s.imgH = Math.max(1, Math.round(base.height || s.imgH || 1));
    try {
      _vizPhiShotLongBuild(s);
    } catch (e) {
      _vizPhiShotClose(false);
      _vizPhiAssistantNotice(st, '长截图编辑器打开失败，请重试。', 'notice');
    }
  });
}

function _vizPhiShotOpen(mount, shot, replaceIdx, useAnchor) {
  if (!mount || !shot) return;
  const st = _vizPhiState(mount.vizId);
  _vizPhiActiveMount = mount;
  if (_vizPhiLongCapture) _vizPhiLongCaptureClose(_vizPhiLongCapture, false);
  _vizPhiShotClose(false);
  const s = {
    mount,
    st,
    replaceIdx: Number.isInteger(Number(replaceIdx)) ? Number(replaceIdx) : -1,
    source: shot.source === 'paste' ? 'paste' : 'auto',
    useAnchor: !!useAnchor,
    imgW: Math.max(1, Number(shot.width) || 1),
    imgH: Math.max(1, Number(shot.height) || 1),
    anchor: null,
    imgRect: null,
    limit: null,
    sel: null,
    selecting: false,
    tool: 'move',
    color: VIZ_PHI_SHOT_COLORS[0],
    strokes: [],
    draft: null,
    drag: null,
    text: null,
    image: null,
    base: null,
    root: null,
    dims: null,
    selBox: null,
    canvas: null,
    sizeTag: null,
    hint: null,
    toolbar: null,
    undoBtn: null,
    toast: null,
    toastTimer: 0,
    handles: [],
    onKey: null,
    onResize: null,
    meta: (shot && shot.meta && typeof shot.meta === 'object') ? shot.meta : null,
    kind: 'shot',
    scrollTimer: 0,
    scrollSeq: 0,
    refreshToken: 0,
    refreshing: false,
    wheelToastAt: 0,
    hintDefault: '拖拽选择区域 · Esc 取消',
  };
  if (useAnchor) {
    const ctx = _vizPhiResolveMount(mount);
    const iframe = (ctx && ctx.iframe) || mount.iframe || null;
    try {
      const rect = iframe && iframe.getBoundingClientRect ? iframe.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        s.anchor = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
      }
    } catch (e) { s.anchor = null; }
  }
  const image = new Image();
  s.image = image;
  image.onload = () => {
    if (_vizPhiShotSession !== s) return;
    try {
      s.imgW = Math.max(1, image.naturalWidth || s.imgW);
      s.imgH = Math.max(1, image.naturalHeight || s.imgH);
      s.base = document.createElement('canvas');
      s.base.width = s.imgW;
      s.base.height = s.imgH;
      const bctx = s.base.getContext('2d');
      if (!bctx) throw new Error('canvas');
      bctx.drawImage(image, 0, 0, s.imgW, s.imgH);
      image.onload = null;
      image.onerror = null;
      _vizPhiShotBuild(s);
    } catch (e) {
      _vizPhiShotClose(false);
      _vizPhiAssistantNotice(st, '截图载入失败，可以直接按 Ctrl+V 把截图粘贴到对话窗。', 'notice');
    }
  };
  image.onerror = () => {
    if (_vizPhiShotSession !== s) return;
    _vizPhiShotClose(false);
    _vizPhiAssistantNotice(st, '截图载入失败，可以直接按 Ctrl+V 把截图粘贴到对话窗。', 'notice');
  };
  _vizPhiShotSession = s;
  image.src = String(shot.dataUrl || '');
}

// ===== 运行错误（按文档代次隔离 + 改后新报错验收） =====
function _vizPhiClearErrors(st, bumpGen) {
  if (!st) return;
  if (st._postFixCheck && st._postFixCheck.timer) {
    try { window.clearTimeout(st._postFixCheck.timer); } catch (e) {}
  }
  st._postFixCheck = null;
  st.errors = [];
  st.errorKeys = new Set();
  if (bumpGen !== false) {
    st.docGen = (Number(st.docGen) || 0) + 1;
    st._awaitingReadyGen = st.docGen;
  }
  if (!_vizPhiThreadPending(st) && st.petMode === 'error') {
    _vizPhiSetPetMode(st, 'idle');
  }
  _vizPhiSaveState(st);
}

function _vizPhiArmPostFixCheck(st, preKeys, thread) {
  if (!st) return;
  if (st._postFixCheck && st._postFixCheck.timer) {
    try { window.clearTimeout(st._postFixCheck.timer); } catch (e) {}
  }
  st._postFixCheck = {
    docGen: Number(st.docGen) || 0,
    preKeys: preKeys instanceof Set ? preKeys : new Set(),
    thread: thread || _vizPhiActiveThread(st),
    newErrors: [],
    timer: 0,
    reported: false,
  };
}

function _vizPhiFlushPostFixCheck(st) {
  const chk = st && st._postFixCheck;
  if (!chk || chk.reported) return;
  chk.reported = true;
  if (chk.timer) {
    try { window.clearTimeout(chk.timer); } catch (e) {}
    chk.timer = 0;
  }
  if (!chk.newErrors.length) {
    st._postFixCheck = null;
    return;
  }
  const first = chk.newErrors[0];
  const msg = {
    role: 'assistant',
    kind: 'error',
    text: '改图后新出现 ' + chk.newErrors.length + ' 个运行错误：' + vizPhiClamp(first.message, 160),
    at: Date.now(),
    inlineActions: [
      { act: 'auto-fix-new-error', label: '一键自动修复', primary: true },
      { act: 'undo-last-fix', label: '撤销本次改图' },
    ],
  };
  _vizPhiPushMessage(st, chk.thread || _vizPhiActiveThread(st), msg);
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  st._postFixCheck = null;
}

function _vizPhiAddError(st, raw) {
  if (!st || !raw || !raw.message) return;
  if (st._awaitingReadyGen && st._awaitingReadyGen === st.docGen) return;
  const err = {
    message: vizPhiClamp(raw.message, 500),
    stack: vizPhiClamp(raw.stack, 2000),
    source: vizPhiClamp(raw.source, 200),
    at: Number(raw.at) || Date.now(),
    docGen: Number(st.docGen) || 0,
  };
  const key = _vizPhiErrorKey(err);
  if (st.errorKeys.has(key)) return;
  st.errorKeys.add(key);
  st.errors.push(err);
  while (st.errors.length > VIZ_PHI_MAX_ERRORS) st.errors.shift();
  const chk = st._postFixCheck;
  if (chk && !chk.reported && chk.docGen === (Number(st.docGen) || 0) && !chk.preKeys.has(key)) {
    chk.newErrors.push(err);
  }
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  if (!_vizPhiThreadPending(st)) _vizPhiSetPetMode(st, 'error');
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
  if (d.reqId && _vizPhiReqWaiters.has(d.reqId)) {
    const w = _vizPhiReqWaiters.get(d.reqId);
    let same = false;
    try { same = w.iframe === iframe || (w.iframe && w.iframe.contentWindow === ev.source); } catch (e) { same = false; }
    if (same) {
      if (d.op === 'shot-error') {
        _vizPhiSettleWaiter(d.reqId, false, new Error(d.message || '截图失败'));
        return;
      }
      if (d.op === 'shot') {
        _vizPhiSettleWaiter(d.reqId, true, { shot: d.shot, op: d.op });
        return;
      }
      if (d.op === 'scroll-result' || d.op === 'scroll-info') {
        _vizPhiSettleWaiter(d.reqId, true, { info: d.info, op: d.op });
        return;
      }
    }
  }
  if (d.reqId && (d.op === 'shot' || d.op === 'shot-error' || d.op === 'scroll-result' || d.op === 'scroll-info')) return;
  if (d.op === 'scroll-result' || d.op === 'scroll-info') return;
  if (d.op === 'ready') {
    st.ready = true;
    if (st._awaitingReadyGen && st._awaitingReadyGen === st.docGen) {
      st._awaitingReadyGen = 0;
    }
    if (st._postFixCheck && !st._postFixCheck.reported && !st._postFixCheck.timer
        && st._postFixCheck.docGen === (Number(st.docGen) || 0)) {
      st._postFixCheck.timer = (typeof window !== 'undefined' && window.setTimeout)
        ? window.setTimeout(() => _vizPhiFlushPostFixCheck(st), 700) : 0;
    }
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
    if (_vizPhiThreadPending(st)) {
      _vizPhiAddShot(st, shot, -1);
      _vizPhiAssistantNotice(st, '截图已附加，可点缩略图再标注。', 'notice');
      return;
    }
    _vizPhiShotOpen(target, shot, -1, true);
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
// 跨窗口同步（2026-12-16）：预览窗 ↔ 主页面同源共享 localStorage；本页当前线程
// 无 pending 时重读 threads/active 并重渲染；有 pending 则跳过（本页保存覆盖，最后
// 写入者胜）。
function _vizPhiOnStorage(ev) {
  if (!ev || !ev.key) return;
  const prefix = (typeof STORAGE_KEY_VIZ_PHI === 'string') ? STORAGE_KEY_VIZ_PHI : 'phymathia_viz_phi_';
  // 事件 key 是物理键：非 default 账号带 u<id8>_ 前缀，比较前剥掉。
  let key = String(ev.key);
  const acct = (typeof ACCOUNT_LS_PREFIX === 'string') ? ACCOUNT_LS_PREFIX : '';
  if (acct && key.indexOf(acct) === 0) key = key.slice(acct.length);
  if (key.indexOf(prefix) !== 0) return;
  _vizPhiStates.forEach((st) => {
    if (!st) return;
    const expected = vizPhiStorageKey(st.convKey || st.vizId);
    if (key !== expected) return;
    if (_vizPhiThreadPending(st)) return;
    let parsed = null;
    try { parsed = _vizPhiNormalizeStored(ev.newValue ? JSON.parse(ev.newValue) : null); } catch (e) { return; }
    // 只同步会话线程与当前会话；本页的 chips/errors/ui/undoStack/attachments 保持内存口径。
    st.threads = parsed.threads;
    st.renamingThreadId = '';
    if (parsed.active && st.threads.some((t) => t && t.id === parsed.active)) {
      st.activeThreadId = parsed.active;
    } else if (!st.threads.some((t) => t && t.id === st.activeThreadId)) {
      let best = st.threads[0] || null;
      st.threads.forEach((t) => {
        if ((Number(t && t.updatedAt) || Number(t && t.at) || 0)
          > (Number(best && best.updatedAt) || Number(best && best.at) || 0)) best = t;
      });
      st.activeThreadId = best ? best.id : '';
    }
    _vizPhiAssignIds(st);
    _vizPhiTrimThreads(st);
    if (st.editing) {
      const thread = _vizPhiActiveThread(st);
      if (!thread || st.editing.threadId !== thread.id
        || !thread.messages.some((m) => m && m.id === st.editing.msgId)) {
        st.editing = null;
      }
    }
    st.sourceHint = '';
    _vizPhiRenderAll(st);
  });
}
window.addEventListener('storage', _vizPhiOnStorage);

// ===== 答疑 / 意图 =====
// 截图附件只留内存：编辑/重新生成时复用完整数据（含长截图分段与模型附件图），
// 刷新后只剩 vizPhiShotMeta 的元信息。数据用浅拷贝保住大字符串不重复。
function _vizPhiShotMemoryCopy(shot) {
  if (!shot) return null;
  const out = {
    dataUrl: String(shot.dataUrl || ''),
    width: Math.max(0, Math.round(Number(shot.width) || 0)),
    height: Math.max(0, Math.round(Number(shot.height) || 0)),
    source: shot.source === 'paste' ? 'paste' : 'auto',
  };
  if (shot.attachDataUrl) out.attachDataUrl = String(shot.attachDataUrl);
  if (shot.long) {
    out.long = true;
    out.segmentCount = Math.max(1, Math.round(Number(shot.segmentCount) || 1));
  }
  if (Array.isArray(shot.segments)) {
    out.segments = shot.segments.map((seg) => ({
      dataUrl: String((seg && seg.dataUrl) || ''),
      width: Math.max(0, Math.round(Number(seg && seg.width) || 0)),
      height: Math.max(0, Math.round(Number(seg && seg.height) || 0)),
    }));
  }
  if (shot.meta && typeof shot.meta === 'object') {
    try { out.meta = JSON.parse(JSON.stringify(shot.meta)); } catch (e) { /* 略 */ }
  }
  return out;
}

// 发送前统一守卫：弹窗说明 + 返回 false；调用方保留附件与输入，别清空。
function _vizPhiShotsGuard(st, shots, thread) {
  const problem = vizPhiShotPayloadProblem(shots);
  if (!problem) return true;
  _vizPhiAssistantNotice(st, problem, 'error', thread);
  if (typeof showToast === 'function') showToast('截图附件超限，请看提示');
  return false;
}

function _vizPhiUserMessage(st, text, kind, shots) {
  const chips = (st.chips || []).map((c) => ({ tagName: c.tagName, text: c.text, selector: c.selector, alive: c.alive }));
  const list = Array.isArray(shots) ? shots : [];
  const msg = {
    role: 'user',
    text: String(text || ''),
    chips,
    shots: vizPhiShotMeta(list),
    kind: kind || 'qa',
    at: Date.now(),
  };
  // 截图 dataURL 只留内存：本次打开期间编辑/重新生成可复用；刷新落盘只留元信息，
  // 编辑时检测到缺失会提示重新截图（2026-12-16）。
  if (list.length) {
    msg._shotsData = list.slice(0, VIZ_PHI_MAX_SHOTS).map(_vizPhiShotMemoryCopy).filter(Boolean);
  }
  return msg;
}

function _vizPhiAssistantNotice(st, text, kind, thread) {
  if (!st) return;
  const target = thread || _vizPhiActiveThread(st);
  if (!target) return;
  _vizPhiPushMessage(st, target, {
    role: 'assistant',
    text: String(text || ''),
    kind: kind || 'notice',
    at: Date.now(),
  });
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
}

async function _vizPhiClassifyIntent(text, signal) {
  if (signal && signal.aborted) {
    const err = new Error('已停止');
    err.name = 'AbortError';
    throw err;
  }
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
    }, signal);
    let data = null;
    try { data = await resp.json(); } catch (e) { data = null; }
    const content = String(data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content || '');
    const m = content.match(/\b(qa|fix)\b/i);
    return m ? m[1].toLowerCase() : 'qa';
  } catch (e) {
    if ((e && e.name === 'AbortError') || (signal && signal.aborted)) throw e;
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
    + '若收到的是模板内容单 JSON 与字段映射，按内容单理解页面结构与公式（其余要求不变）。'
    + '回答要求：结合这张图与公式解释，简洁准确；数学公式用 $...$ 或 $$...$$；'
    + '不要输出完整 HTML，不要假装修改页面（改图由另一个链路负责）；'
    + '如果源码被截断，明确说明你只看到了可见部分。';
}

function _vizPhiPatchSystem() {
  return '你是 PhyMathia 的交互式可视化改图助手。用户看着一张 AI 生成的 HTML 交互页面，要求你做局部修改。'
    + '你会收到当前完整源码、用户在图上点选的元素标签与修改要求。'
    + '硬性规则：① 先按选择器与 HTML 摘要精确定位目标组件，不要靠位置猜、不要改到别的元素；'
    + '② 只用 SEARCH/REPLACE 块输出改动，不要重写整页 HTML；'
    + '③ 每个 SEARCH 块必须从当前源码原样逐字符复制，并带足够上下文行保证全局唯一；'
    + '④ 源码中的 __PM_INLINE_*__ 是内联资源占位符，除非用户明确要求删除，否则原样保留；'
    + '⑤ 可在第一个 SEARCH 块前写 1 句不超过 60 字的改动概括；不要引入任何外部 CDN 资源。';
}

function _vizPhiFixSystem() {
  return '你是 PhyMathia 的交互式可视化改图助手。用户看着一张 AI 生成的 HTML 交互页面，要求你修改它。'
    + '你会收到当前完整源码、用户在图上点选的元素标签（选择器 / HTML 摘要 / 可见文本 / 位置）和修改要求。'
    + '硬性规则：① 先按选择器与 HTML 摘要精确定位目标组件，不要靠位置猜、不要改到别的元素；'
    + '② 只改与要求相关的部分，其余结构、样式、脚本与 __PM_INLINE_*__ 资源占位符原样保留；'
    + '③ 必须输出完整、可独立运行的 HTML 页面（从 <!DOCTYPE html> 到 </html>），整页包在一个 ```html 代码块里；'
    + '④ 可在代码块前写 1 句不超过 60 字的改动概括，代码块内不要输出 diff、省略号或占位符——不能被截断；'
    + '⑤ 不要引入任何外部 CDN 资源，公式与图表继续用页面现有机制。';
}

async function _vizPhiSubmit(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('在可视化助手里提问');
    return;
  }
  const text = mount.input ? String(mount.input.value || '').trim() : '';
  if (!text) return;
  if (st.editing && st.editing.threadId === thread.id) {
    await _vizPhiSubmitEdit(mount, st, thread, text);
    return;
  }
  const shots = st.attachments.slice(0, VIZ_PHI_MAX_SHOTS);
  if (!_vizPhiShotsGuard(st, shots, thread)) return;
  if (mount.input) {
    mount.input.value = '';
    _vizPhiGrowInput(mount.input);
  }
  st.attachments = [];
  const msg = _vizPhiUserMessage(st, text, 'qa', shots);
  _vizPhiPushMessage(st, thread, msg);
  st.sourceHint = '';
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, text, shots, { thread: thread, triggerMsg: msg, chips: msg.chips });
}

// 意图分发：fix → 严格 html 槽改图；qa → agent 槽答疑。截图附件由 run 下传给两条链。
// opts.forceQa（划词追问）：跳过意图规则与分类调用，固定走答疑链——引文里出现
// 「颜色/位置/调整」等词不该把一次提问变成改图指令。
// opts.thread / triggerMsg / chips 固定本次请求所属会话与触发用户消息（后台线程安全）。
async function _vizPhiRun(st, text, shots, opts) {
  if (!st) return;
  const thread = (opts && opts.thread) || _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  if (!_vizPhiShotsGuard(st, shots, thread)) {
    _vizPhiRestoreShots(st, shots);
    return;
  }
  if (st.comparing) {
    const activeMount = _vizPhiActiveOrFirst(st);
    if (activeMount) _vizPhiExitCompare(activeMount, st);
  }
  thread.pending = true;
  thread.abort = (typeof AbortController === 'function') ? new AbortController() : null;
  const runSignal = thread.abort ? thread.abort.signal : undefined;
  const triggerMsg = (opts && opts.triggerMsg) || null;
  const chips = (opts && opts.chips) || (triggerMsg && triggerMsg.chips) || st.chips || [];
  st.sourceHint = '';
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let intent = '';
    if (opts && opts.forceQa) intent = 'qa';
    else if (opts && opts.forceFix) intent = 'fix';
    else if (st.mode === 'qa') intent = 'qa';
    else if (st.mode === 'fix') intent = 'fix';
    else intent = vizPhiIntent(text);
    if (!intent) intent = await _vizPhiClassifyIntent(text, runSignal);
    if (runSignal && runSignal.aborted) {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '（已停止）', 'notice', thread);
      return;
    }
    if (intent === 'fix') {
      await _vizPhiFix(st, text, shots, { thread: thread, triggerMsg: triggerMsg, chips: chips, signal: runSignal });
      return;
    }
    let model = null;
    try { model = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('agent') : null; } catch (e) { model = null; }
    if (!model) {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '未配置主模型，请先在模型设置中配置后再问。', 'notice', thread);
      return;
    }
    await _vizPhiAnswer(st, model, text, shots, { thread: thread, triggerMsg: triggerMsg, chips: chips, signal: runSignal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '（已停止）', 'notice', thread);
    } else {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '请求失败：' + vizPhiClamp((err && (err.message || err)) || '未知错误', 300), 'error', thread);
      _vizPhiSetPetMode(st, 'error');
    }
  } finally {
    thread.pending = false;
    thread.abort = null;
    thread.updatedAt = Date.now();
    if (st.petMode === 'working') _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    _vizPhiSaveState(st);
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
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return 'busy';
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
  if (st.editing) _vizPhiClearEditing(st);
  const msg = _vizPhiUserMessage(st, q, 'qa', []);
  _vizPhiPushMessage(st, thread, msg);
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  _vizPhiRun(st, q, [], { forceQa: true, thread: thread, triggerMsg: msg, chips: msg.chips }).catch(() => {});
  return 'ok';
}

// 错误卡「帮我修」直通车：等于发一句“修一下这些报错”。
async function _vizPhiAskFix(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending || !st.errors.length) return;
  if (typeof phyIsReadonly === 'function' && phyIsReadonly()) {
    if (typeof phyReadonlyBlock === 'function') phyReadonlyBlock('让 Φ 修可视化报错');
    return;
  }
  const shots = st.attachments.slice(0, VIZ_PHI_MAX_SHOTS);
  if (!_vizPhiShotsGuard(st, shots, thread)) return;
  st.attachments = [];
  const msg = _vizPhiUserMessage(st, '帮我修一下这些报错', 'fix', shots);
  _vizPhiPushMessage(st, thread, msg);
  _vizPhiSaveState(st);
  _vizPhiRenderAll(st);
  await _vizPhiRun(st, '修一下页面里的运行错误，让页面恢复正常显示与交互。', shots, {
    forceFix: true,
    thread: thread,
    triggerMsg: msg,
    chips: msg.chips,
  });
}

// 内容单级改图：只让模型返回一张新的 <viz-spec> JSON，不重写整页 HTML。
// 严格仍用 html 槽（用户 2026-12-12 拍板，不回落 agent/主模型）。
async function _vizPhiFixSpec(st, specMeta, instruction, shots, opts) {
  const thread = (opts && opts.thread) || _vizPhiActiveThread(st);
  const trigger = (opts && opts.triggerMsg) || _vizPhiLastUserMessage(thread);
  const chips = (opts && opts.chips) || (trigger && trigger.chips) || st.chips || [];
  const beforeSpec = JSON.parse(JSON.stringify(specMeta.spec || {}));
  const beforeRaw = String(specMeta.raw || '');
  let htmlModel = null;
  try { htmlModel = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('html') : null; } catch (e) { htmlModel = null; }
  if (!htmlModel) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '改图严格只用 html 槽模型，但你还没配置它；请到模型设置里给 html 槽选一个模型（不会回落到主模型）。', 'notice', thread);
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const specJson = JSON.stringify(specMeta.spec || {});
  if (specJson.length > VIZ_PHI_MAX_SPEC) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '这张图的内容单太长（' + specJson.length + ' 字符，上限 ' + VIZ_PHI_MAX_SPEC
      + '），没法整体返回；请在卡片里直接改代码，或让我只答疑。', 'notice', thread);
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const msg = { role: 'assistant', text: '正在改内容单…', kind: 'fix', at: Date.now(), streaming: true };
  _vizPhiPushMessage(st, thread, msg);
  _vizPhiRenderAll(st);
  if (!thread.abort && typeof AbortController === 'function') thread.abort = new AbortController();
  const signal = (opts && opts.signal) || (thread.abort ? thread.abort.signal : undefined);
  const historyOpts = (trigger && trigger.id) ? { beforeMessageId: trigger.id } : {};
  const fixHist = _vizPhiFixHistoryBuild(thread, historyOpts);
  let lastPaint = 0;
  try {
    let parsed = null;
    let lastErrors = [];
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const retryHint = attempt
        ? '\n\n上一次返回的内容单没有通过校验：' + (lastErrors.length ? lastErrors.join('；') : '不是完整 JSON')
          + '。这次只返回一个 ```json 代码块，内容是完整 JSON 对象，不要输出解释。'
        : '';
      let context = vizPhiBuildSpecFixContext(specMeta.spec, chips, String(instruction || '') + retryHint, specMeta.fieldMap, st.errors, shots);
      if (fixHist.hasFix) {
        context = '（历史对话可能针对改图前的页面；如有不一致，以当前内容单为准。）\n\n' + context;
      }
      const images = vizPhiShotDataUrls(shots);
      const reqMessages = [{ role: 'system', content: _vizPhiSpecSystem() }]
        .concat(fixHist.messages, [{ role: 'user', content: context }]);
      const payload = {
        messages: reqMessages,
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
          _vizPhiUpdateStreaming(st, msg, thread && thread.id);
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
    const preKeys = new Set(st.errorKeys || []);
    const snap = { kind: 'spec', spec: beforeSpec, raw: beforeRaw };
    if (trigger) trigger._before = snap;
    st.redoStack = [];
    _vizPhiPushUndo(st, { kind: 'spec', spec: beforeSpec, raw: beforeRaw, at: Date.now(), msgId: trigger ? trigger.id : '' });
    _vizPhiClearErrors(st, true);
    _vizPhiArmPostFixCheck(st, preKeys, thread);
    const diff = vizPhiDiffStats(JSON.stringify(beforeSpec, null, 2), JSON.stringify(parsed.spec, null, 2));
    msg.kind = 'fix';
    const fixNote = parsed.changes && parsed.changes.length
      ? '（自动校正 ' + parsed.changes.length + ' 处）' : '';
    msg.text = (result.note ? String(result.note) + '\n\n' : '')
      + '已改好内容单' + fixNote + '，参数/标注/文案已更新。' + diff.text
      + ' 颜色、字体、布局请在主题里切换，内容单不管这些。';
    _vizPhiCelebrate(st);
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.kind = 'notice';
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
async function _vizPhiFix(st, instruction, shots, opts) {
  const thread = (opts && opts.thread) || _vizPhiActiveThread(st);
  const trigger = (opts && opts.triggerMsg) || _vizPhiLastUserMessage(thread);
  const chips = (opts && opts.chips) || (trigger && trigger.chips) || st.chips || [];
  // 第 3 步：模板卡先走内容单级改图。外观级请求不归内容单，直接引导主题切换。
  const specMeta = vizPhiSpecForViz(st.vizId);
  if (specMeta) {
    if (vizPhiLooksAppearanceOnly(instruction)) {
      _vizPhiRestoreShots(st, shots);
      _vizPhiAssistantNotice(st, '颜色、字体、布局由主题统一控制，模板不支持逐图改；请到设置里切换主题。我可以改参数、读数、标注和文案。', 'notice', thread);
      _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
      return;
    }
    await _vizPhiFixSpec(st, specMeta, instruction, shots, { thread: thread, triggerMsg: trigger, chips: chips });
    return;
  }
  let htmlModel = null;
  try { htmlModel = (typeof getActiveModelForRole === 'function') ? getActiveModelForRole('html') : null; } catch (e) { htmlModel = null; }
  if (!htmlModel) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '改图严格只用 html 槽模型，但你还没配置它；请到模型设置里给 html 槽选一个模型（不会回落到主模型）。', 'notice', thread);
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const html = vizPhiHtmlForViz(st.vizId);
  if (!html) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '取不到这张可视化的源码（可能来自节点手动改动），这次没法改。', 'notice', thread);
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const editable = vizPhiPrepareEditableHtml(html);
  if (editable.view.length > VIZ_PHI_MAX_FIX_HTML) {
    _vizPhiRestoreShots(st, shots);
    _vizPhiAssistantNotice(st, '这张图源码太长（' + editable.view.length + ' 字符，上限 ' + VIZ_PHI_MAX_FIX_HTML
      + '），超出改图上限；请在卡片里直接改代码，或让我只答疑。', 'notice', thread);
    _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    return;
  }
  const msg = { role: 'assistant', text: '正在改图…', kind: 'fix', at: Date.now(), streaming: true };
  _vizPhiPushMessage(st, thread, msg);
  _vizPhiRenderAll(st);
  if (!thread.abort && typeof AbortController === 'function') thread.abort = new AbortController();
  const signal = (opts && opts.signal) || (thread.abort ? thread.abort.signal : undefined);
  const historyOpts = (trigger && trigger.id) ? { beforeMessageId: trigger.id } : {};
  const fixHist = _vizPhiFixHistoryBuild(thread, historyOpts);
  const allowRemoveMedia = vizPhiInstructionAllowsRemoveMedia(instruction);
  const images = vizPhiShotDataUrls(shots);
  const htmlThinking = (typeof getSlotThinkingForRole === 'function') ? getSlotThinkingForRole('html') : undefined;
  let lastPaint = 0;

  const callHtmlModel = async (sysPrompt, userCtx, stageLabel) => {
    const finalUser = fixHist.hasFix
      ? ('（历史对话可能针对改图前的页面；如有不一致，以当前页面源码为准。）\n\n' + userCtx)
      : userCtx;
    const payload = {
      messages: [{ role: 'system', content: sysPrompt }].concat(fixHist.messages, [{ role: 'user', content: finalUser }]),
      stream: true,
      session_bucket: 'phymathia-viz-phi',
      thinking: htmlThinking,
    };
    if (images.length) payload.images = images;
    const resp = await proxyChatWithModel(htmlModel, payload, signal);
    return _vizPhiCollectStream(resp, (partial) => {
      msg.text = stageLabel + '（已接收 ' + String(partial || '').length + ' 字符）';
      const now = Date.now();
      if (now - lastPaint >= VIZ_PHI_STREAM_PAINT_MS) {
        lastPaint = now;
        _vizPhiUpdateStreaming(st, msg, thread && thread.id);
      }
    }, signal);
  };

  try {
    let finalHtml = '';
    let modelSummary = '';
    let usedPatch = false;
    let warnNotes = [];
    const preferFull = vizPhiShouldUseFullRewrite(instruction, st.errors, editable.view);

    // 阶段 A：优先局部补丁（SEARCH/REPLACE），失败带提示重试 1 次，仍失败回落整页重写
    if (!preferFull) {
      let patchErr = '';
      for (let attempt = 0; attempt < 2 && !finalHtml; attempt++) {
        const retryHint = attempt
          ? ('\n\n上一次补丁未应用成功：' + patchErr + '。请严格按源码逐行复制 SEARCH 块并补足唯一上下文行。')
          : '';
        const patchCtx = vizPhiBuildPatchContext(editable.view, chips, String(instruction || '') + retryHint, st.errors, shots, editable.tokens.length > 0);
        const reply = await callHtmlModel(_vizPhiPatchSystem(), patchCtx, attempt ? '补丁重试中…' : '正在局部改图…');
        const parsed = vizPhiParseSearchReplaceBlocks(reply);
        if (!parsed.ok) {
          patchErr = parsed.error || '未输出有效补丁块';
          continue;
        }
        const applied = vizPhiApplySearchReplace(editable.view, parsed.blocks);
        if (!applied.ok) {
          patchErr = applied.reason === 'ambiguous'
            ? ('第 ' + (applied.index + 1) + ' 块匹配到 ' + applied.count + ' 处，不唯一')
            : ('第 ' + (applied.index + 1) + ' 块在源码中未找到精确匹配');
          continue;
        }
        const restored = vizPhiRestoreInlineTokens(applied.html, editable.tokens, { prefix: editable.prefix, allowMissing: allowRemoveMedia });
        if (!restored.ok) {
          patchErr = restored.stray.length ? ('存在未还原占位符 ' + restored.stray.join(', ')) : ('遗漏内联资源占位符 ' + restored.missing.join(', '));
          continue;
        }
        const check = vizPhiValidateFixedHtml(html, restored.html, { instruction });
        if (!check.ok) {
          patchErr = check.errors.join('；');
          continue;
        }
        finalHtml = restored.html;
        modelSummary = parsed.summary || '';
        usedPatch = true;
        warnNotes = check.warnings || [];
      }
    }

    // 阶段 B：整页重写（直接进入或补丁回落），最多 2 次
    if (!finalHtml) {
      let lastProblem = '';
      for (let attempt = 0; attempt < 2 && !finalHtml; attempt++) {
        const retryHint = attempt
          ? ('\n\n上一次输出未通过校验：' + (lastProblem || '未返回完整 HTML 页面')
            + '。这次必须从 <!DOCTYPE html> 到 </html> 完整输出在一个 ```html 代码块里，保留原有结构和所有 __PM_INLINE_*__ 占位符。')
          : '';
        const context = vizPhiBuildFixContext(html, chips, String(instruction || '') + retryHint, st.errors, shots, editable);
        const reply = await callHtmlModel(_vizPhiFixSystem(), context, preferFull ? '正在改图…' : '局部补丁未命中，已切整页改图…');
        const candidate = vizPhiExtractFixedHtml(reply);
        if (!candidate) {
          lastProblem = '模型没有返回完整 HTML 页面';
          continue;
        }
        const restored = vizPhiRestoreInlineTokens(candidate, editable.tokens, { prefix: editable.prefix, allowMissing: allowRemoveMedia });
        if (!restored.ok) {
          lastProblem = restored.stray.length ? ('残留占位符 ' + restored.stray.join(', ')) : ('遗漏内联资源占位符 ' + restored.missing.join(', '));
          continue;
        }
        const check = vizPhiValidateFixedHtml(html, restored.html, { instruction });
        if (!check.ok) {
          lastProblem = check.errors.join('；');
          continue;
        }
        // 软警告（长度骤降 >40%）：第 1 次先带提示重试，第 2 次仍通过则放行并附提示
        if (check.warnings.length && attempt === 0) {
          lastProblem = check.warnings.join('；');
          continue;
        }
        finalHtml = restored.html;
        modelSummary = vizPhiExtractFixSummary(reply);
        warnNotes = check.warnings || [];
      }
    }
    if (!finalHtml) throw new Error('模型没有返回通过校验的完整 HTML 页面');
    const result = await vizPhiApplyHtml(st, finalHtml, html);
    msg.streaming = false;
    if (!result || !result.ok) {
      msg.kind = 'error';
      msg.text = vizPhiWriteBackErrorText(result && result.reason);
      if (result && result.pendingLocalHtml) {
        msg._pendingLocalHtml = result.pendingLocalHtml;
        msg.inlineActions = [{ act: 'preview-local-only', label: '仅在本页临时预览' }];
      }
      _vizPhiSetPetMode(st, 'error');
      return;
    }
    const preKeys = new Set(st.errorKeys || []);
    const snap = { kind: 'html', html: html };
    if (trigger) trigger._before = snap;
    st.redoStack = [];
    _vizPhiPushUndo(st, { kind: 'html', html: html, at: Date.now(), msgId: trigger ? trigger.id : '' });
    _vizPhiClearErrors(st, true);
    _vizPhiArmPostFixCheck(st, preKeys, thread);
    const diff = vizPhiDiffStats(html, finalHtml);
    msg.kind = 'fix';
    if (modelSummary) msg.summary = modelSummary;
    const lines = [];
    if (result.note) lines.push(String(result.note));
    const head = (result.target === 'session'
      ? (usedPatch ? '已局部改好，预览已刷新。不满意可以点「撤销」或「对比」。' : '已按你的要求改好，预览已刷新。不满意可以点「撤销」或「对比」。')
      : (usedPatch ? '已局部改好。' : '已按你的要求改好。'));
    lines.push(head + ' ' + diff.text);
    if (modelSummary) lines.push('改动要点：' + modelSummary);
    if (warnNotes.length) lines.push('提示：' + warnNotes.join('；'));
    msg.text = lines.join('\n');
    _vizPhiCelebrate(st);
  } catch (err) {
    msg.streaming = false;
    if (err && err.name === 'AbortError') {
      msg.kind = 'notice';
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
function _vizPhiPushRedo(st, entry) {
  if (!st || !entry) return;
  if (!Array.isArray(st.redoStack)) st.redoStack = [];
  while (st.redoStack.length >= VIZ_PHI_MAX_UNDO) st.redoStack.shift();
  st.redoStack.push(entry);
}

function _vizPhiRenderCompareFrame(mount, rawHtml) {
  const ctx = _vizPhiResolveMount(mount);
  const iframe = (ctx && ctx.iframe) || (mount && mount.iframe) || null;
  if (!iframe) return false;
  try {
    if (typeof window !== 'undefined' && typeof window.vizPhiPreviewTempHtml === 'function') {
      window.vizPhiPreviewTempHtml(rawHtml);
      return true;
    }
    const bridges = vizPhiBridgeScriptsFrom(vizPhiHtmlForViz(mount.vizId));
    const withBridges = bridges ? vizPhiAttachBridges(rawHtml, bridges) : rawHtml;
    iframe.srcdoc = withBridges;
    return true;
  } catch (e) {
    return false;
  }
}

function _vizPhiExitCompare(mount, st) {
  if (!st || !st.comparing) return;
  st.comparing = false;
  const curHtml = vizPhiHtmlForViz(st.vizId);
  if (curHtml && mount) _vizPhiRenderCompareFrame(mount, curHtml);
  _vizPhiRenderAll(st);
}

function _vizPhiToggleCompare(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  if (_vizPhiThreadPending(st)) return;
  if (st.comparing) {
    _vizPhiExitCompare(mount, st);
    return;
  }
  const entry = st.undoStack[st.undoStack.length - 1];
  if (!entry) return;
  let prevHtml = '';
  if (entry.kind === 'spec') {
    try { prevHtml = (typeof vizSpecRenderHtml === 'function') ? vizSpecRenderHtml(entry.spec) : ''; } catch (e) { prevHtml = ''; }
  } else {
    prevHtml = String(entry.html || '');
  }
  if (!prevHtml) return;
  if (_vizPhiRenderCompareFrame(mount, prevHtml)) {
    st.comparing = true;
    _vizPhiRenderAll(st);
  }
}

function _vizPhiHandleInlineAct(mount, act, msgId) {
  if (!mount || !act) return;
  const st = _vizPhiState(mount.vizId);
  if (_vizPhiThreadPending(st)) return;
  if (act === 'undo-last-fix') {
    _vizPhiUndo(mount);
    return;
  }
  if (act === 'auto-fix-new-error') {
    if (st.errors.length) _vizPhiAskFix(mount);
    return;
  }
  if (act === 'preview-local-only') {
    const msg = _vizPhiFindMsgById(st, msgId);
    const html = msg && msg._pendingLocalHtml ? String(msg._pendingLocalHtml) : '';
    if (!html) return;
    if (_vizPhiRenderCompareFrame(mount, html)) {
      if (typeof showToast === 'function') showToast('已仅在本页临时预览（未写回主会话）');
    }
  }
}

async function _vizPhiUndo(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  const entry = st.undoStack[st.undoStack.length - 1];
  if (!entry) return;
  if (st.comparing) st.comparing = false;
  thread.pending = true;
  thread.abort = null;
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let result = null;
    let redoEntry = null;
    let undoText = '已撤销上一次修改，页面回到上一版。';
    if (entry.kind === 'spec') {
      const current = vizPhiSpecForViz(st.vizId);
      if (!current) {
        _vizPhiAssistantNotice(st, '撤销没写回去：当前页面找不到对应的内容单。', 'error', thread);
        _vizPhiSetPetMode(st, 'error');
        return;
      }
      redoEntry = { kind: 'spec', spec: JSON.parse(JSON.stringify(current.spec || {})), raw: String(current.raw || ''), at: Date.now() };
      result = await vizPhiApplySpec(st, current, entry.spec);
      undoText = '已撤销上一次内容单修改，参数/标注/文案回到上一版。';
    } else {
      const currentHtml = vizPhiHtmlForViz(st.vizId);
      redoEntry = { kind: 'html', html: currentHtml, at: Date.now() };
      result = await vizPhiApplyHtml(st, entry.html, currentHtml);
    }
    if (result && result.ok) {
      st.undoStack.pop();
      if (redoEntry) _vizPhiPushRedo(st, redoEntry);
      if (entry.msgId) _vizPhiClearBeforeById(st, entry.msgId);
      _vizPhiClearErrors(st, true);
      _vizPhiAssistantNotice(st, undoText, 'notice', thread);
      _vizPhiCelebrate(st);
    } else {
      _vizPhiAssistantNotice(st, '撤销没写回去：' + vizPhiWriteBackErrorText(result && result.reason), 'error', thread);
      _vizPhiSetPetMode(st, 'error');
    }
  } finally {
    thread.pending = false;
    thread.abort = null;
    if (st.petMode === 'working') _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    _vizPhiSaveState(st);
    _vizPhiRenderAll(st);
  }
}

async function _vizPhiRedo(mount) {
  if (!mount) return;
  const st = _vizPhiState(mount.vizId);
  const thread = _vizPhiActiveThread(st);
  if (!thread || thread.pending) return;
  if (!Array.isArray(st.redoStack) || !st.redoStack.length) return;
  const entry = st.redoStack[st.redoStack.length - 1];
  if (!entry) return;
  if (st.comparing) st.comparing = false;
  thread.pending = true;
  thread.abort = null;
  _vizPhiSetPetMode(st, 'working');
  _vizPhiRenderAll(st);
  try {
    let result = null;
    let undoEntry = null;
    let redoText = '已重做修改，页面恢复到改后版本。';
    if (entry.kind === 'spec') {
      const current = vizPhiSpecForViz(st.vizId);
      if (!current) {
        _vizPhiAssistantNotice(st, '重做没写回去：当前页面找不到对应的内容单。', 'error', thread);
        _vizPhiSetPetMode(st, 'error');
        return;
      }
      undoEntry = { kind: 'spec', spec: JSON.parse(JSON.stringify(current.spec || {})), raw: String(current.raw || ''), at: Date.now() };
      result = await vizPhiApplySpec(st, current, entry.spec);
      redoText = '已重做内容单修改。';
    } else {
      const currentHtml = vizPhiHtmlForViz(st.vizId);
      undoEntry = { kind: 'html', html: currentHtml, at: Date.now() };
      result = await vizPhiApplyHtml(st, entry.html, currentHtml);
    }
    if (result && result.ok) {
      st.redoStack.pop();
      if (undoEntry) _vizPhiPushUndo(st, undoEntry);
      _vizPhiClearErrors(st, true);
      _vizPhiAssistantNotice(st, redoText, 'notice', thread);
      _vizPhiCelebrate(st);
    } else {
      _vizPhiAssistantNotice(st, '重做没写回去：' + vizPhiWriteBackErrorText(result && result.reason), 'error', thread);
      _vizPhiSetPetMode(st, 'error');
    }
  } finally {
    thread.pending = false;
    thread.abort = null;
    if (st.petMode === 'working') _vizPhiSetPetMode(st, st.errors.length ? 'error' : 'idle');
    _vizPhiSaveState(st);
    _vizPhiRenderAll(st);
  }
}

async function _vizPhiAnswer(st, model, question, shots, opts) {
  const thread = (opts && opts.thread) || _vizPhiActiveThread(st);
  const trigger = (opts && opts.triggerMsg) || _vizPhiLastUserMessage(thread);
  const chips = (opts && opts.chips) || (trigger && trigger.chips) || st.chips || [];
  const html = vizPhiHtmlForViz(st.vizId);
  const specMeta = vizPhiSpecForViz(st.vizId);
  let context = '';
  let truncated = false;
  if (specMeta) {
    // 模板卡：只发内容单 JSON + 字段映射，不发模板样式表/运行脚本（2026-12-16）。
    context = vizPhiBuildSpecQaContext(specMeta.spec, specMeta.fieldMap, chips, question, shots);
  } else {
    const built = _vizPhiBuildQaContext(html, chips, question, shots);
    context = built.context;
    truncated = built.truncated;
  }
  st.sourceHint = truncated ? '源码过长已省略部分，建议点选元素或截图' : '';
  const historyOpts = (trigger && trigger.id) ? { beforeMessageId: trigger.id } : {};
  const history = _vizPhiHistoryBuild(thread, historyOpts);
  if (history.hasFix) {
    context = '（历史问答可能针对改图前的页面；如有不一致，以当前页面源码/内容单为准。）\n\n' + context;
  }
  if (!thread.abort && typeof AbortController === 'function') thread.abort = new AbortController();
  const signal = (opts && opts.signal) || (thread.abort ? thread.abort.signal : undefined);
  const msg = { role: 'assistant', text: '', kind: 'qa', at: Date.now(), streaming: true };
  _vizPhiPushMessage(st, thread, msg);
  _vizPhiRenderAll(st);
  let lastPaint = 0;
  try {
    const reqMessages = [{ role: 'system', content: _vizPhiQaSystem() }]
      .concat(history.messages, [{ role: 'user', content: context }]);
    const resp = await proxyChatWithModel(model, (() => {
      const payload = {
        messages: reqMessages,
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
        _vizPhiUpdateStreaming(st, msg, thread && thread.id);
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
  const thread = _vizPhiActiveThread(st);
  if (thread && thread.abort) {
    try { thread.abort.abort(); } catch (e) { /* 已结束 */ }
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
// 2026-12-16：保留旧语义（无选项时清存储）；换图默认改走 vizPhiSwitchViz（不清存储）。
window.vizPhiResetViz = function (vizId) {
  const id = String(vizId || '');
  if (!id) return;
  const st = _vizPhiStates.get(id);
  if (st) {
    (st.threads || []).forEach((t) => {
      try { if (t && t.abort) t.abort.abort(); } catch (e) { /* 已结束 */ }
    });
  }
  const convKey = (st && st.convKey) || _vizPhiConvKeyFor(id);
  _vizPhiStates.delete(id);
  _vizPhiConvOverrides.delete(id);
  try { localStorage.removeItem(vizPhiStorageKey(convKey)); } catch (e) { /* 只读/配额 */ }
  _vizPhiMountsOf(id).forEach((mount) => _vizPhiDestroyMount(mount));
  vizPhiSyncMounts();
};

// 2026-12-16：预览页/新标签页换图：中止在途请求 → 销毁旧挂载 → 删内存 state
// （不删 localStorage）→ 按新 convKey 重新读会话并重建挂载；旧图会话留在
// phymathia_viz_phi_<旧 convKey>，切回原图自动读回。
window.vizPhiSwitchViz = function (vizId, opts) {
  const id = String(vizId || '');
  if (!id) return;
  const prev = _vizPhiStates.get(id);
  if (prev) {
    (prev.threads || []).forEach((t) => {
      try { if (t && t.abort) t.abort.abort(); } catch (e) { /* 已结束 */ }
    });
  }
  const nextConvKey = (opts && typeof opts.convKey === 'string') ? opts.convKey : '';
  if (nextConvKey) _vizPhiConvOverrides.set(id, nextConvKey);
  else _vizPhiConvOverrides.delete(id);
  _vizPhiStates.delete(id);
  _vizPhiMountsOf(id).forEach((mount) => _vizPhiDestroyMount(mount));
  vizPhiSyncMounts();
};
