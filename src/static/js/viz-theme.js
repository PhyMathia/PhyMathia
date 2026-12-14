// ====== 交互可视化主题 token（2026-12-13，模板化第 2 步；2026-12-14 外观重做扩 token）======
// 契约：docs/交互可视化模板契约-2026-12-13.md 第 5 节。
//
// 分工：
//   - 模板只从 --vz-* 取色取字体，不写死颜色/字族；
//   - 五套风格家族（aurora/blueprint/inkstone/neon/candy）× 深浅各一套 token，
//     视觉语汇与主应用 data-panel-skin / data-theme 对齐；
//   - 生成时把当前 family 写进 <html data-vz-skin>，切主题/换家族时由 render.js
//     的主题桥 postMessage 更新，模板重画 canvas，不重新生成内容。
//
// 可视化在 sandbox iframe 里（opaque origin），读不到父页面 CSS，所以 token 必须
// 以「本地一套 + 桥接消息」的方式自带；导出的单文件也靠这份 CSS 保持主题。
//
// 2026-12-14 外观重做：参考「精密深空 / 瑞士工程蓝图」完整生成页的**共性骨架**
// （极光光斑 + 图纸网格背景、玻璃容器 + 发丝线、eyebrow 等宽标签、画布四角取景标、
// 发光滑块、读数左缘色条、导读序号水印），全部落成 token；五家族的**差异**只在
// 材质 / 几何 / 字体 / 光效 / 纹理上，色值仍是各家族自己的事实源。

const VIZ_THEME_SKINS = ['aurora', 'blueprint', 'inkstone', 'neon', 'candy'];
const VIZ_THEME_SKIN_LABELS = {
  aurora: '极光磨砂',
  blueprint: '炭纸·稿本',
  inkstone: '砚石·墨韵',
  neon: '霓虹夜光',
  candy: '糖果磨砂'
};

function _vizThemeLs(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}

// 当前深浅：优先读父页已挂的 data-theme；viewer/独立页没有时退回存储键（默认深色）。
function vizThemeCurrentTheme() {
  try {
    const attr = String(document.documentElement.getAttribute('data-theme') || '');
    if (attr === 'light' || attr === 'dark') return attr;
  } catch (e) {}
  return _vizThemeLs('phymathia_theme') === 'light' ? 'light' : 'dark';
}

function vizThemeKnownSkin(skin) {
  return VIZ_THEME_SKINS.indexOf(skin) !== -1 ? skin : 'aurora';
}

// 当前风格家族：分模式键 → 共享键 → DOM 属性 → 默认 aurora。
// 与 ui.js 的 currentStyleFamily 同口径；这里单独实现，避免 viz-spec.js 依赖 ui.js。
function vizThemeCurrentSkin(theme) {
  const t = theme || vizThemeCurrentTheme();
  let v = '';
  if (_vizThemeLs('phymathia_theme_split') === '1') {
    v = _vizThemeLs(t === 'light' ? 'phymathia_style_family_light' : 'phymathia_style_family_dark') || '';
  }
  if (!v) v = _vizThemeLs('phymathia_style_family') || '';
  if (!v) {
    try {
      v = String(document.documentElement.getAttribute('data-panel-skin')
        || document.documentElement.getAttribute('data-node-skin') || '');
    } catch (e) { v = ''; }
  }
  return vizThemeKnownSkin(v);
}

function vizThemeAttrs() {
  const theme = vizThemeCurrentTheme();
  return { theme: theme, skin: vizThemeCurrentSkin(theme) };
}

// 一个选择器 + 一整套 token → 一行 CSS。token 键不带 --vz- 前缀（panel-2 → --vz-panel-2）。
// 每个块都写**全套**键：深色块必须把浅色块改过的每一类 token 重设一遍，
// 与主应用家族块同一条红线（漏一个键 = 换家族时残留上一套的材质）。
function _vizThemeBlock(sel, tokens) {
  const body = Object.keys(tokens).map(function (k) { return '--vz-' + k + ':' + tokens[k]; }).join(';');
  return sel + '{' + body + '}';
}

// 字体三件套（家族可覆盖 display/mono，ui 全部一致）。
const _VIZ_THEME_FONTS = {
  'font-ui': '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
  'font-mono': 'ui-monospace,"SF Mono","Cascadia Code","JetBrains Mono",Menlo,Consolas,monospace'
};
const _VIZ_THEME_SERIF = '"Noto Serif CJK SC","Source Han Serif SC","Songti SC",SimSun,STSong,serif';
const _VIZ_THEME_MONO_DISPLAY = 'ui-monospace,"SF Mono","Cascadia Code","JetBrains Mono",Menlo,Consolas,monospace';

// 主题 token 本体。颜色全部是主题事实源（模板侧只引 var）。
function vizThemeCss() {
  const F = _VIZ_THEME_FONTS;
  const blocks = [];

  // ---- 极光磨砂（默认家族）：浅＝瑞士工程蓝图，深＝精密深空 ----
  blocks.push(_vizThemeBlock(':root', {
    'bg': '#f1f5fb', 'bg2': '#e6eef8', 'panel': '#ffffff', 'panel-2': '#eef4fc',
    'text': '#0d1b33', 'ink2': '#243b61', 'muted': '#4a6185', 'dim': '#6a7f9f',
    'border': 'rgba(28,62,118,.16)', 'line': 'rgba(28,62,118,.13)', 'line-2': 'rgba(28,62,118,.26)',
    'grid': 'rgba(28,72,155,.11)', 'axis': '#6a7f9f',
    'accent': '#0284c7', 'accent-2': '#2563eb', 'accent-soft': 'rgba(2,132,199,.10)',
    'on-accent': '#fff', 'warm': '#e11d48', 'hi': '#e11d48', 'chip': 'rgba(28,62,118,.06)',
    'glass': 'rgba(244,248,254,.86)',
    'card': 'linear-gradient(180deg,rgba(255,255,255,.94),rgba(245,249,255,.92))',
    'card-key': 'linear-gradient(180deg,rgba(255,246,248,.96),rgba(252,245,255,.94))',
    'card-quiz': 'linear-gradient(180deg,rgba(255,251,235,.96),rgba(254,246,218,.92))',
    'canvas-top': '#f9fbff', 'canvas-bot': '#edf3fc', 'toolbar-bg': 'rgba(255,255,255,.88)',
    'range-track': 'rgba(28,62,118,.16)', 'thumb-bg': '#ffffff', 'thumb-ring': 'rgba(241,245,251,.95)',
    'thumb-radius': '50%',
    'shadow': '0 16px 40px rgba(15,35,70,.12)', 'shadow-sm': '0 4px 16px rgba(15,35,70,.08)',
    'inset': 'inset 0 1px 0 rgba(255,255,255,.9)', 'glow': 'none',
    'radius': '14px', 'radius-sm': '10px',
    'blob1': 'rgba(32,145,235,.26)', 'blob2': 'rgba(124,90,240,.20)', 'blob3': 'rgba(235,64,95,.14)',
    'blob-blend': 'multiply', 'blob-opacity': '.5',
    'gridline': 'rgba(30,75,155,.06)', 'grid-size': '40px',
    'ok': '#059669', 'warn': '#d97706', 'bad': '#e11d48', 'info': '#2563eb',
    'series-1': '#0284c7', 'series-2': '#e11d48', 'series-3': '#059669',
    'series-4': '#7c3aed', 'series-5': '#d97706', 'series-6': '#0d9488',
    // 读数语义色（P0 2026-12-14）：按物理量固定，不随卡片顺序轮换。
    'sem-kinetic': '#0e7490', 'sem-potential': '#7c3aed', 'sem-total': '#b45309',
    'sem-f1': '#0e7490', 'sem-f2': '#047857', 'sem-sum': '#c2410c',
    'font-ui': F['font-ui'], 'font-display': 'var(--vz-font-ui)', 'font-mono': F['font-mono']
  }));
  blocks.push(_vizThemeBlock('html[data-theme="dark"]', {
    'bg': '#050a14', 'bg2': '#091223', 'panel': '#0e1b31', 'panel-2': '#142644',
    'text': '#edf3ff', 'ink2': '#cad9f6', 'muted': '#91a6cc', 'dim': '#62789e',
    'border': 'rgba(130,175,245,.30)', 'line': 'rgba(130,175,245,.15)', 'line-2': 'rgba(130,175,245,.30)',
    'grid': 'rgba(110,155,230,.105)', 'axis': '#7a8ba8',
    'accent': '#38bdf8', 'accent-2': '#a78bfa', 'accent-soft': 'rgba(56,189,248,.13)',
    'on-accent': '#04121f', 'warm': '#fb4d63', 'hi': '#fb4d63', 'chip': 'rgba(125,165,235,.08)',
    'glass': 'rgba(9,18,35,.78)',
    'card': 'linear-gradient(180deg,rgba(19,35,64,.62),rgba(10,19,36,.68))',
    'card-key': 'linear-gradient(180deg,rgba(36,22,48,.82),rgba(14,16,34,.86))',
    'card-quiz': 'linear-gradient(180deg,rgba(54,39,14,.46),rgba(22,17,8,.56))',
    'canvas-top': '#0b1628', 'canvas-bot': '#07101e', 'toolbar-bg': 'rgba(8,15,28,.82)',
    'range-track': 'rgba(130,175,245,.18)', 'thumb-bg': '#eef6ff', 'thumb-ring': 'rgba(6,12,24,.92)',
    'thumb-radius': '50%',
    'shadow': '0 20px 54px rgba(2,6,18,.62)', 'shadow-sm': '0 6px 20px rgba(2,6,18,.42)',
    'inset': 'inset 0 1px 0 rgba(180,215,255,.08)', 'glow': '0 0 18px rgba(56,189,248,.16)',
    'radius': '14px', 'radius-sm': '10px',
    'blob1': 'rgba(32,145,235,.32)', 'blob2': 'rgba(124,90,240,.24)', 'blob3': 'rgba(235,64,95,.16)',
    'blob-blend': 'screen', 'blob-opacity': '1',
    'gridline': 'rgba(120,165,235,.055)', 'grid-size': '40px',
    'ok': '#34d399', 'warn': '#fbbf24', 'bad': '#fb7185', 'info': '#60a5fa',
    'series-1': '#38bdf8', 'series-2': '#fb4d63', 'series-3': '#34d399',
    'series-4': '#a78bfa', 'series-5': '#fbbf24', 'series-6': '#2dd4bf',
    'sem-kinetic': '#22d3ee', 'sem-potential': '#a78bfa', 'sem-total': '#fbbf24',
    'sem-f1': '#22d3ee', 'sem-f2': '#34d399', 'sem-sum': '#fb923c',
    'font-ui': F['font-ui'], 'font-display': 'var(--vz-font-ui)', 'font-mono': F['font-mono']
  }));

  // ---- 炭纸·稿本：暖纸面、方角、偏移实影、衬线标题、24px 稿纸底 ----
  blocks.push(_vizThemeBlock('html[data-vz-skin="blueprint"]', {
    'bg': '#eee5d4', 'bg2': '#e6dcc8', 'panel': '#f7f1e4', 'panel-2': '#efe6d4',
    'text': '#2a2418', 'ink2': '#3d3424', 'muted': '#6a5b45', 'dim': '#8c7a5e',
    'border': 'rgba(120,100,70,.38)', 'line': 'rgba(120,100,70,.22)', 'line-2': 'rgba(120,100,70,.42)',
    'grid': 'rgba(120,100,70,.14)', 'axis': '#8c7a5e',
    'accent': '#8a5d1f', 'accent-2': '#b03a2e', 'accent-soft': 'rgba(138,93,31,.12)',
    'on-accent': '#fff', 'warm': '#9e3e28', 'hi': '#b03a2e', 'chip': 'rgba(120,100,70,.08)',
    'glass': 'rgba(247,241,228,.90)',
    'card': 'linear-gradient(180deg,#faf5ea,#f3ebda)',
    'card-key': 'linear-gradient(180deg,#fbf0e6,#f6e7dc)',
    'card-quiz': 'linear-gradient(180deg,#fbf4df,#f5ecd0)',
    'canvas-top': '#faf6ec', 'canvas-bot': '#f1e9d8', 'toolbar-bg': 'rgba(247,241,228,.94)',
    'range-track': 'rgba(120,100,70,.22)', 'thumb-bg': '#fffaf0', 'thumb-ring': 'rgba(247,241,228,.95)',
    'thumb-radius': '2px',
    'shadow': '3px 3px 0 rgba(90,70,40,.16)', 'shadow-sm': '2px 2px 0 rgba(90,70,40,.14)',
    'inset': 'inset 0 1px 0 rgba(255,255,255,.6)', 'glow': 'none',
    'radius': '2px', 'radius-sm': '2px',
    'blob1': 'rgba(138,93,31,.16)', 'blob2': 'rgba(176,58,46,.10)', 'blob3': 'rgba(63,125,82,.10)',
    'blob-blend': 'multiply', 'blob-opacity': '.45',
    'gridline': 'rgba(120,100,70,.12)', 'grid-size': '24px',
    'ok': '#3f7d52', 'warn': '#a8751a', 'bad': '#b03a2e', 'info': '#2f7f8f',
    'series-1': '#8a5d1f', 'series-2': '#b03a2e', 'series-3': '#3f7d52',
    'series-4': '#5b4a8a', 'series-5': '#a8751a', 'series-6': '#2f7f8f',
    'sem-kinetic': '#2f7f8f', 'sem-potential': '#5b4a8a', 'sem-total': '#a8751a',
    'sem-f1': '#2f7f8f', 'sem-f2': '#3f7d52', 'sem-sum': '#b03a2e',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_SERIF, 'font-mono': F['font-mono']
  }));
  blocks.push(_vizThemeBlock('html[data-theme="dark"][data-vz-skin="blueprint"]', {
    'bg': '#241f1a', 'bg2': '#1c1814', 'panel': '#322a22', 'panel-2': '#3b3228',
    'text': '#f5efe4', 'ink2': '#e4d8c4', 'muted': '#c6b7a0', 'dim': '#a9967c',
    'border': 'rgba(222,194,148,.32)', 'line': 'rgba(222,194,148,.18)', 'line-2': 'rgba(222,194,148,.40)',
    'grid': 'rgba(232,206,165,.10)', 'axis': '#a9967c',
    'accent': '#c9963f', 'accent-2': '#e07a63', 'accent-soft': 'rgba(201,150,63,.15)',
    'on-accent': '#1a130c', 'warm': '#d97a5c', 'hi': '#e07a63', 'chip': 'rgba(222,194,148,.08)',
    'glass': 'rgba(42,35,28,.86)',
    'card': 'linear-gradient(180deg,rgba(59,50,40,.72),rgba(43,36,29,.78))',
    'card-key': 'linear-gradient(180deg,rgba(70,48,36,.80),rgba(40,30,24,.86))',
    'card-quiz': 'linear-gradient(180deg,rgba(66,54,28,.50),rgba(36,29,16,.60))',
    'canvas-top': '#2e261f', 'canvas-bot': '#221c17', 'toolbar-bg': 'rgba(42,35,28,.90)',
    'range-track': 'rgba(222,194,148,.20)', 'thumb-bg': '#f5efe4', 'thumb-ring': 'rgba(30,25,20,.95)',
    'thumb-radius': '2px',
    'shadow': '3px 3px 0 rgba(0,0,0,.48)', 'shadow-sm': '2px 2px 0 rgba(0,0,0,.40)',
    'inset': 'inset 0 1px 0 rgba(255,235,200,.07)', 'glow': 'none',
    'radius': '2px', 'radius-sm': '2px',
    'blob1': 'rgba(201,150,63,.20)', 'blob2': 'rgba(224,122,99,.14)', 'blob3': 'rgba(121,181,141,.12)',
    'blob-blend': 'screen', 'blob-opacity': '1',
    'gridline': 'rgba(232,206,165,.09)', 'grid-size': '24px',
    'ok': '#79b58d', 'warn': '#e8c066', 'bad': '#e07a63', 'info': '#64b3c0',
    'series-1': '#d8a94e', 'series-2': '#e07a63', 'series-3': '#79b58d',
    'series-4': '#a98fe0', 'series-5': '#e8c066', 'series-6': '#64b3c0',
    'sem-kinetic': '#64b3c0', 'sem-potential': '#a98fe0', 'sem-total': '#e8c066',
    'sem-f1': '#64b3c0', 'sem-f2': '#79b58d', 'sem-sum': '#e07a63',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_SERIF, 'font-mono': F['font-mono']
  }));

  // ---- 砚石·墨韵：青黑哑光、石纹描边、朱砂左缘、衬线标题 ----
  blocks.push(_vizThemeBlock('html[data-vz-skin="inkstone"]', {
    'bg': '#e6eae5', 'bg2': '#dde2dc', 'panel': '#eef1ee', 'panel-2': '#e3e7e2',
    'text': '#22292a', 'ink2': '#333d3e', 'muted': '#5c6b6c', 'dim': '#6f817f',
    'border': 'rgba(90,110,100,.30)', 'line': 'rgba(90,110,100,.18)', 'line-2': 'rgba(90,110,100,.38)',
    'grid': 'rgba(90,110,100,.12)', 'axis': '#6f817f',
    'accent': '#4f6b74', 'accent-2': '#9e3e28', 'accent-soft': 'rgba(79,107,116,.12)',
    'on-accent': '#fff', 'warm': '#9e3e28', 'hi': '#9e3e28', 'chip': 'rgba(90,110,100,.08)',
    'glass': 'rgba(238,241,238,.90)',
    'card': 'linear-gradient(180deg,#f4f7f4,#e9ede8)',
    'card-key': 'linear-gradient(180deg,#f6efea,#efe6e1)',
    'card-quiz': 'linear-gradient(180deg,#f5f1e4,#ece6d3)',
    'canvas-top': '#f2f5f2', 'canvas-bot': '#e4e9e4', 'toolbar-bg': 'rgba(238,241,238,.94)',
    'range-track': 'rgba(90,110,100,.20)', 'thumb-bg': '#f7faf8', 'thumb-ring': 'rgba(238,241,238,.95)',
    'thumb-radius': '3px',
    'shadow': '0 8px 20px rgba(30,50,45,.10)', 'shadow-sm': '0 3px 12px rgba(30,50,45,.08)',
    'inset': 'inset 0 1px 0 rgba(255,255,255,.7)', 'glow': 'none',
    'radius': '3px', 'radius-sm': '3px',
    'blob1': 'rgba(79,107,116,.16)', 'blob2': 'rgba(158,62,40,.10)', 'blob3': 'rgba(63,116,104,.12)',
    'blob-blend': 'multiply', 'blob-opacity': '.45',
    'gridline': 'rgba(90,110,100,.09)', 'grid-size': '32px',
    'ok': '#3f7468', 'warn': '#8a6b2f', 'bad': '#9e3e28', 'info': '#397786',
    'series-1': '#4f6b74', 'series-2': '#9e3e28', 'series-3': '#3f7468',
    'series-4': '#6b5a8a', 'series-5': '#8a6b2f', 'series-6': '#397786',
    'sem-kinetic': '#397786', 'sem-potential': '#6b5a8a', 'sem-total': '#8a6b2f',
    'sem-f1': '#397786', 'sem-f2': '#3f7468', 'sem-sum': '#9e3e28',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_SERIF, 'font-mono': F['font-mono']
  }));
  blocks.push(_vizThemeBlock('html[data-theme="dark"][data-vz-skin="inkstone"]', {
    'bg': '#080f11', 'bg2': '#060c0e', 'panel': '#0d1517', 'panel-2': '#141e21',
    'text': '#eef3f4', 'ink2': '#cfdde0', 'muted': '#9fb0b2', 'dim': '#6f8580',
    'border': 'rgba(194,91,66,.26)', 'line': 'rgba(160,190,185,.16)', 'line-2': 'rgba(194,91,66,.42)',
    'grid': 'rgba(120,160,150,.10)', 'axis': '#6f8580',
    'accent': '#cfdde0', 'accent-2': '#c25b42', 'accent-soft': 'rgba(207,221,224,.12)',
    'on-accent': '#101a1c', 'warm': '#c25b42', 'hi': '#c25b42', 'chip': 'rgba(207,221,224,.07)',
    'glass': 'rgba(10,18,20,.84)',
    'card': 'linear-gradient(180deg,rgba(22,33,36,.70),rgba(12,20,22,.76))',
    'card-key': 'linear-gradient(180deg,rgba(46,28,24,.80),rgba(20,16,16,.86))',
    'card-quiz': 'linear-gradient(180deg,rgba(48,40,22,.50),rgba(22,19,10,.60))',
    'canvas-top': '#0f191c', 'canvas-bot': '#0a1214', 'toolbar-bg': 'rgba(13,21,23,.90)',
    'range-track': 'rgba(207,221,224,.18)', 'thumb-bg': '#eef3f4', 'thumb-ring': 'rgba(8,15,17,.95)',
    'thumb-radius': '3px',
    'shadow': '0 8px 22px rgba(0,0,0,.45)', 'shadow-sm': '0 3px 12px rgba(0,0,0,.35)',
    'inset': 'inset 0 1px 0 rgba(200,225,225,.06)', 'glow': 'none',
    'radius': '3px', 'radius-sm': '3px',
    'blob1': 'rgba(120,160,150,.16)', 'blob2': 'rgba(194,91,66,.16)', 'blob3': 'rgba(60,110,120,.16)',
    'blob-blend': 'screen', 'blob-opacity': '1',
    'gridline': 'rgba(120,160,150,.07)', 'grid-size': '32px',
    'ok': '#7fb0a5', 'warn': '#d8c08a', 'bad': '#c25b42', 'info': '#79a8b8',
    'series-1': '#cfdde0', 'series-2': '#c25b42', 'series-3': '#7fb0a5',
    'series-4': '#b7a6d0', 'series-5': '#d8c08a', 'series-6': '#79a8b8',
    'sem-kinetic': '#79a8b8', 'sem-potential': '#b7a6d0', 'sem-total': '#d8c08a',
    'sem-f1': '#79a8b8', 'sem-f2': '#7fb0a5', 'sem-sum': '#c25b42',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_SERIF, 'font-mono': F['font-mono']
  }));

  // ---- 霓虹夜光：近黑实底屏、硬边切角、霓虹描边与光斑、等宽标题 ----
  blocks.push(_vizThemeBlock('html[data-vz-skin="neon"]', {
    'bg': '#e9f3f6', 'bg2': '#dcecf0', 'panel': '#f4fafc', 'panel-2': '#e6f1f5',
    'text': '#0c2430', 'ink2': '#163645', 'muted': '#4f6570', 'dim': '#5f7d88',
    'border': 'rgba(142,64,217,.24)', 'line': 'rgba(20,120,140,.18)', 'line-2': 'rgba(142,64,217,.42)',
    'grid': 'rgba(20,120,140,.12)', 'axis': '#5f7d88',
    'accent': '#8e40d9', 'accent-2': '#0e7490', 'accent-soft': 'rgba(142,64,217,.14)',
    'on-accent': '#fff', 'warm': '#c2410c', 'hi': '#8e40d9', 'chip': 'rgba(20,120,140,.08)',
    'glass': 'rgba(244,250,252,.90)',
    'card': 'linear-gradient(180deg,#f8fcfd,#eaf4f7)',
    'card-key': 'linear-gradient(180deg,#f7f0fc,#eef4fb)',
    'card-quiz': 'linear-gradient(180deg,#fdf6e8,#f6ecd6)',
    'canvas-top': '#f6fbfd', 'canvas-bot': '#e6f1f5', 'toolbar-bg': 'rgba(244,250,252,.94)',
    'range-track': 'rgba(142,64,217,.20)', 'thumb-bg': '#ffffff', 'thumb-ring': 'rgba(244,250,252,.95)',
    'thumb-radius': '0px',
    'shadow': 'none', 'shadow-sm': 'none',
    'inset': 'inset 0 1px 0 rgba(255,255,255,.6)', 'glow': '0 0 14px rgba(142,64,217,.18)',
    'radius': '0px', 'radius-sm': '0px',
    'blob1': 'rgba(142,64,217,.18)', 'blob2': 'rgba(14,116,144,.14)', 'blob3': 'rgba(194,65,12,.10)',
    'blob-blend': 'multiply', 'blob-opacity': '.45',
    'gridline': 'rgba(20,120,140,.10)', 'grid-size': '28px',
    'ok': '#0f766e', 'warn': '#a16207', 'bad': '#c2410c', 'info': '#2563eb',
    'series-1': '#8e40d9', 'series-2': '#c2410c', 'series-3': '#0f766e',
    'series-4': '#2563eb', 'series-5': '#a16207', 'series-6': '#0e7490',
    'sem-kinetic': '#0e7490', 'sem-potential': '#6b3fa0', 'sem-total': '#a16207',
    'sem-f1': '#0e7490', 'sem-f2': '#0f766e', 'sem-sum': '#c2410c',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_MONO_DISPLAY, 'font-mono': F['font-mono']
  }));
  blocks.push(_vizThemeBlock('html[data-theme="dark"][data-vz-skin="neon"]', {
    'bg': '#04070e', 'bg2': '#02050a', 'panel': '#080e18', 'panel-2': '#0d1524',
    'text': '#eaf6ff', 'ink2': '#c3e0f5', 'muted': '#8fa8c0', 'dim': '#5f7d96',
    'border': 'rgba(153,69,234,.40)', 'line': 'rgba(60,200,220,.18)', 'line-2': 'rgba(153,69,234,.55)',
    'grid': 'rgba(60,200,220,.10)', 'axis': '#5f7d96',
    'accent': '#b06cff', 'accent-2': '#22d3ee', 'accent-soft': 'rgba(176,108,255,.18)',
    'on-accent': '#0a0514', 'warm': '#ff5d8f', 'hi': '#22d3ee', 'chip': 'rgba(60,200,220,.08)',
    'glass': 'rgba(6,10,18,.86)',
    'card': 'linear-gradient(180deg,rgba(14,22,38,.80),rgba(7,12,22,.86))',
    'card-key': 'linear-gradient(180deg,rgba(34,18,48,.84),rgba(14,12,30,.88))',
    'card-quiz': 'linear-gradient(180deg,rgba(40,34,14,.50),rgba(18,15,8,.60))',
    'canvas-top': '#0a1220', 'canvas-bot': '#05090f', 'toolbar-bg': 'rgba(8,14,24,.92)',
    'range-track': 'rgba(153,69,234,.30)', 'thumb-bg': '#eaf6ff', 'thumb-ring': 'rgba(4,7,14,.95)',
    'thumb-radius': '0px',
    'shadow': 'none', 'shadow-sm': 'none',
    'inset': 'inset 0 1px 0 rgba(160,220,255,.06)', 'glow': '0 0 18px rgba(153,69,234,.30)',
    'radius': '0px', 'radius-sm': '0px',
    'blob1': 'rgba(153,69,234,.28)', 'blob2': 'rgba(34,211,238,.18)', 'blob3': 'rgba(255,93,143,.14)',
    'blob-blend': 'screen', 'blob-opacity': '1',
    'gridline': 'rgba(60,200,220,.08)', 'grid-size': '28px',
    'ok': '#34d399', 'warn': '#f2c14e', 'bad': '#ff5d8f', 'info': '#38bdf8',
    'series-1': '#b06cff', 'series-2': '#ff5d8f', 'series-3': '#34d399',
    'series-4': '#38bdf8', 'series-5': '#f2c14e', 'series-6': '#22d3ee',
    'sem-kinetic': '#22d3ee', 'sem-potential': '#b06cff', 'sem-total': '#f2c14e',
    'sem-f1': '#22d3ee', 'sem-f2': '#34d399', 'sem-sum': '#fb923c',
    'font-ui': F['font-ui'], 'font-display': _VIZ_THEME_MONO_DISPLAY, 'font-mono': F['font-mono']
  }));

  // ---- 糖果磨砂：奶糖/紫黑暖底、大圆角、马卡龙柔光 ----
  blocks.push(_vizThemeBlock('html[data-vz-skin="candy"]', {
    'bg': '#f9edf4', 'bg2': '#f4e3ec', 'panel': '#fffbfd', 'panel-2': '#fbeef6',
    'text': '#43263a', 'ink2': '#5b3a4f', 'muted': '#86637a', 'dim': '#a37f92',
    'border': 'rgba(201,85,127,.24)', 'line': 'rgba(201,85,127,.16)', 'line-2': 'rgba(201,85,127,.36)',
    'grid': 'rgba(201,85,127,.12)', 'axis': '#a37f92',
    'accent': '#c9557f', 'accent-2': '#6b52b8', 'accent-soft': 'rgba(201,85,127,.12)',
    'on-accent': '#fff', 'warm': '#b45309', 'hi': '#c9557f', 'chip': 'rgba(201,85,127,.07)',
    'glass': 'rgba(255,251,253,.90)',
    'card': 'linear-gradient(180deg,#ffffff,#fdf3f8)',
    'card-key': 'linear-gradient(180deg,#fff5f8,#faf0ff)',
    'card-quiz': 'linear-gradient(180deg,#fffaf0,#fdf1dc)',
    'canvas-top': '#fffdfe', 'canvas-bot': '#fbeef5', 'toolbar-bg': 'rgba(255,251,253,.94)',
    'range-track': 'rgba(201,85,127,.20)', 'thumb-bg': '#ffffff', 'thumb-ring': 'rgba(255,251,253,.95)',
    'thumb-radius': '50%',
    'shadow': '0 10px 26px rgba(150,70,105,.14)', 'shadow-sm': '0 4px 14px rgba(150,70,105,.10)',
    'inset': 'inset 0 1px 0 rgba(255,255,255,.9)', 'glow': 'none',
    'radius': '18px', 'radius-sm': '12px',
    'blob1': 'rgba(244,164,180,.34)', 'blob2': 'rgba(150,190,250,.26)', 'blob3': 'rgba(250,214,150,.24)',
    'blob-blend': 'multiply', 'blob-opacity': '.5',
    'gridline': 'rgba(201,85,127,.07)', 'grid-size': '36px',
    'ok': '#2f7d5c', 'warn': '#a8751a', 'bad': '#b45309', 'info': '#6b52b8',
    'series-1': '#c9557f', 'series-2': '#b45309', 'series-3': '#2f7d5c',
    'series-4': '#6b52b8', 'series-5': '#a8751a', 'series-6': '#1f7f95',
    'sem-kinetic': '#1f7f95', 'sem-potential': '#6b52b8', 'sem-total': '#a8751a',
    'sem-f1': '#1f7f95', 'sem-f2': '#2f7d5c', 'sem-sum': '#b45309',
    'font-ui': F['font-ui'], 'font-display': 'var(--vz-font-ui)', 'font-mono': F['font-mono']
  }));
  blocks.push(_vizThemeBlock('html[data-theme="dark"][data-vz-skin="candy"]', {
    'bg': '#17121c', 'bg2': '#120e16', 'panel': '#201a26', 'panel-2': '#2a2233',
    'text': '#fdf3f8', 'ink2': '#f0dbe6', 'muted': '#c9aebe', 'dim': '#a98c9c',
    'border': 'rgba(240,143,180,.28)', 'line': 'rgba(240,143,180,.16)', 'line-2': 'rgba(240,143,180,.40)',
    'grid': 'rgba(240,143,180,.10)', 'axis': '#a98c9c',
    'accent': '#f08fb4', 'accent-2': '#b794f6', 'accent-soft': 'rgba(240,143,180,.16)',
    'on-accent': '#3a1024', 'warm': '#ffb38a', 'hi': '#f08fb4', 'chip': 'rgba(240,143,180,.08)',
    'glass': 'rgba(28,22,34,.86)',
    'card': 'linear-gradient(180deg,rgba(44,36,54,.72),rgba(29,23,36,.78))',
    'card-key': 'linear-gradient(180deg,rgba(58,32,50,.82),rgba(26,18,30,.86))',
    'card-quiz': 'linear-gradient(180deg,rgba(56,42,26,.50),rgba(26,20,14,.60))',
    'canvas-top': '#241d2b', 'canvas-bot': '#18121d', 'toolbar-bg': 'rgba(32,26,38,.92)',
    'range-track': 'rgba(240,143,180,.24)', 'thumb-bg': '#fdf3f8', 'thumb-ring': 'rgba(23,18,28,.95)',
    'thumb-radius': '50%',
    'shadow': '0 12px 30px rgba(20,8,18,.50)', 'shadow-sm': '0 5px 16px rgba(20,8,18,.40)',
    'inset': 'inset 0 1px 0 rgba(255,220,240,.07)', 'glow': 'none',
    'radius': '18px', 'radius-sm': '12px',
    'blob1': 'rgba(240,143,180,.24)', 'blob2': 'rgba(183,148,246,.20)', 'blob3': 'rgba(255,179,138,.16)',
    'blob-blend': 'screen', 'blob-opacity': '1',
    'gridline': 'rgba(240,143,180,.06)', 'grid-size': '36px',
    'ok': '#7fd8b0', 'warn': '#f2c14e', 'bad': '#ffb38a', 'info': '#b794f6',
    'series-1': '#f08fb4', 'series-2': '#ffb38a', 'series-3': '#7fd8b0',
    'series-4': '#b794f6', 'series-5': '#f2c14e', 'series-6': '#7fd3e6',
    'sem-kinetic': '#7fd3e6', 'sem-potential': '#b794f6', 'sem-total': '#f2c14e',
    'sem-f1': '#7fd3e6', 'sem-f2': '#7fd8b0', 'sem-sum': '#ffb38a',
    'font-ui': F['font-ui'], 'font-display': 'var(--vz-font-ui)', 'font-mono': F['font-mono']
  }));

  // ---- 家族签名（只改材质/几何/纹理，不改色值事实源）----
  // 稿本：卡片加粗描边，像图纸上的图框。
  blocks.push('html[data-vz-skin="blueprint"] .vz-stage,html[data-vz-skin="blueprint"] .vz-panel,'
    + 'html[data-vz-skin="blueprint"] .vz-block,html[data-vz-skin="blueprint"] .vz-head{border-width:1.5px}');
  // 墨韵：朱砂左缘贯穿所有容器。
  blocks.push('html[data-vz-skin="inkstone"] .vz-stage,html[data-vz-skin="inkstone"] .vz-panel,'
    + 'html[data-vz-skin="inkstone"] .vz-block{border-left:2px solid var(--vz-warm)}');
  // 霓虹：描边 + 光晕，标题拉开字距。
  blocks.push('html[data-vz-skin="neon"] .vz-stage,html[data-vz-skin="neon"] .vz-panel,'
    + 'html[data-vz-skin="neon"] .vz-block{box-shadow:0 0 0 1px var(--vz-border),var(--vz-glow)}');
  blocks.push('html[data-vz-skin="neon"] .vz-head h1,html[data-vz-skin="neon"] .vz-panel h2,'
    + 'html[data-vz-skin="neon"] .vz-block h2{letter-spacing:.12em}');
  // 糖果：光斑更柔更散。
  blocks.push('html[data-vz-skin="candy"] .vz-bg i{filter:blur(96px)}');
  // 极光：光斑慢漂（仅在用户未要求减少动效时开）。
  blocks.push('html[data-vz-skin="aurora"] .vz-bg .a1{animation:vz-drift1 30s ease-in-out infinite alternate}');
  blocks.push('html[data-vz-skin="aurora"] .vz-bg .a2{animation:vz-drift2 36s ease-in-out infinite alternate}');

  return blocks.join('\n');
}

// 便于控制台/真机排障（不参与业务逻辑）
if (typeof window !== 'undefined') {
  window.vizThemeCurrentTheme = vizThemeCurrentTheme;
  window.vizThemeCurrentSkin = vizThemeCurrentSkin;
  window.vizThemeAttrs = vizThemeAttrs;
}
