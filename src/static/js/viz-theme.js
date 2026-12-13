// ====== 交互可视化主题 token（2026-12-13，模板化第 2 步）======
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

// 主题 token 本体。颜色全部是主题事实源（模板侧只引 var），
// 深色块必须把浅色块改过的每一类 token 重设一遍——与主应用家族块同一条红线。
function vizThemeCss() {
  return [
    ':root{',
    '--vz-bg:#f4efe5;--vz-panel:#fbf7ef;--vz-panel-2:#f0e9dc;--vz-text:#2a2418;--vz-muted:#5a5040;',
    '--vz-border:rgba(160,145,120,.34);--vz-grid:rgba(160,145,120,.16);--vz-axis:#8a7c66;',
    '--vz-accent:#8b6914;--vz-accent-soft:rgba(139,105,20,.12);--vz-on-accent:#fff;--vz-warm:#9e3e28;',
    '--vz-series-1:#8b6914;--vz-series-2:#b23a2a;--vz-series-3:#2f7d5c;--vz-series-4:#6b52b8;--vz-series-5:#b07800;--vz-series-6:#1f7f95;',
    '--vz-shadow:0 8px 24px rgba(90,70,30,.10);--vz-radius:12px;--vz-radius-sm:8px;--vz-glow:none;',
    '--vz-font-ui:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    '--vz-font-display:var(--vz-font-ui);',
    '--vz-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    '}',
    'html[data-theme="dark"]{',
    '--vz-bg:#0a0f1d;--vz-panel:#121a2e;--vz-panel-2:#1a2440;--vz-text:#f0f4f8;--vz-muted:#a0b0d0;',
    '--vz-border:rgba(100,130,200,.32);--vz-grid:rgba(120,150,210,.14);--vz-axis:#7a8ba8;',
    '--vz-accent:#4a9eff;--vz-accent-soft:rgba(74,158,255,.14);--vz-on-accent:#fff;--vz-warm:#f0a080;',
    '--vz-series-1:#4a9eff;--vz-series-2:#f07178;--vz-series-3:#4fd1a5;--vz-series-4:#b794f6;--vz-series-5:#f2c14e;--vz-series-6:#38bdf8;',
    '--vz-shadow:0 10px 28px rgba(0,0,0,.42);--vz-glow:none;',
    '}',
    // ---- 炭纸·稿本（素纸主题默认）：暖纸面、方角、偏移实影、宋体标题 ----
    'html[data-vz-skin="blueprint"]{',
    '--vz-bg:#eee5d4;--vz-panel:#f7f1e4;--vz-panel-2:#efe6d4;--vz-text:#2a2418;--vz-muted:#6a5b45;',
    '--vz-border:rgba(120,100,70,.38);--vz-grid:rgba(120,100,70,.14);--vz-axis:#8c7a5e;',
    '--vz-accent:#8a5d1f;--vz-accent-soft:rgba(138,93,31,.12);--vz-on-accent:#fff;--vz-warm:#9e3e28;',
    '--vz-series-1:#8a5d1f;--vz-series-2:#b03a2e;--vz-series-3:#3f7d52;--vz-series-4:#5b4a8a;--vz-series-5:#a8751a;--vz-series-6:#2f7f8f;',
    '--vz-shadow:3px 3px 0 rgba(90,70,40,.16);--vz-radius:2px;--vz-radius-sm:2px;--vz-glow:none;',
    '--vz-font-display:"Noto Serif CJK SC","Source Han Serif SC","Songti SC",SimSun,STSong,serif;',
    '}',
    'html[data-theme="dark"][data-vz-skin="blueprint"]{',
    '--vz-bg:#241f1a;--vz-panel:#322a22;--vz-panel-2:#3b3228;--vz-text:#f5efe4;--vz-muted:#c6b7a0;',
    '--vz-border:rgba(222,194,148,.32);--vz-grid:rgba(232,206,165,.10);--vz-axis:#a9967c;',
    '--vz-accent:#c9963f;--vz-accent-soft:rgba(201,150,63,.15);--vz-on-accent:#1a130c;--vz-warm:#d97a5c;',
    '--vz-series-1:#d8a94e;--vz-series-2:#e07a63;--vz-series-3:#79b58d;--vz-series-4:#a98fe0;--vz-series-5:#e8c066;--vz-series-6:#64b3c0;',
    '--vz-shadow:3px 3px 0 rgba(0,0,0,.48);--vz-glow:none;',
    '}',
    // ---- 砚石·墨韵（山影主题默认）：青黑哑光、石纹描边、朱砂卷边线 ----
    'html[data-vz-skin="inkstone"]{',
    '--vz-bg:#e6eae5;--vz-panel:#eef1ee;--vz-panel-2:#e3e7e2;--vz-text:#22292a;--vz-muted:#5c6b6c;',
    '--vz-border:rgba(90,110,100,.30);--vz-grid:rgba(90,110,100,.12);--vz-axis:#6f817f;',
    '--vz-accent:#4f6b74;--vz-accent-soft:rgba(79,107,116,.12);--vz-on-accent:#fff;--vz-warm:#9e3e28;',
    '--vz-series-1:#4f6b74;--vz-series-2:#9e3e28;--vz-series-3:#3f7468;--vz-series-4:#6b5a8a;--vz-series-5:#8a6b2f;--vz-series-6:#397786;',
    '--vz-shadow:0 8px 20px rgba(30,50,45,.10);--vz-radius:3px;--vz-radius-sm:3px;--vz-glow:none;',
    '--vz-font-display:"Noto Serif CJK SC","Source Han Serif SC","Songti SC",SimSun,STSong,serif;',
    '}',
    'html[data-theme="dark"][data-vz-skin="inkstone"]{',
    '--vz-bg:#080f11;--vz-panel:#0d1517;--vz-panel-2:#141e21;--vz-text:#eef3f4;--vz-muted:#9fb0b2;',
    '--vz-border:rgba(194,91,66,.26);--vz-grid:rgba(120,160,150,.10);--vz-axis:#6f8580;',
    '--vz-accent:#cfdde0;--vz-accent-soft:rgba(207,221,224,.12);--vz-on-accent:#101a1c;--vz-warm:#c25b42;',
    '--vz-series-1:#cfdde0;--vz-series-2:#c25b42;--vz-series-3:#7fb0a5;--vz-series-4:#b7a6d0;--vz-series-5:#d8c08a;--vz-series-6:#79a8b8;',
    '--vz-shadow:0 8px 22px rgba(0,0,0,.45);--vz-glow:none;',
    '}',
    // ---- 霓虹夜光：近黑实底屏、硬边切角、霓虹描边与光斑 ----
    'html[data-vz-skin="neon"]{',
    '--vz-bg:#e9f3f6;--vz-panel:#f4fafc;--vz-panel-2:#e6f1f5;--vz-text:#0c2430;--vz-muted:#4f6570;',
    '--vz-border:rgba(142,64,217,.24);--vz-grid:rgba(20,120,140,.12);--vz-axis:#5f7d88;',
    '--vz-accent:#8e40d9;--vz-accent-soft:rgba(142,64,217,.14);--vz-on-accent:#fff;--vz-warm:#c2410c;',
    '--vz-series-1:#8e40d9;--vz-series-2:#c2410c;--vz-series-3:#0f766e;--vz-series-4:#2563eb;--vz-series-5:#a16207;--vz-series-6:#0e7490;',
    '--vz-shadow:none;--vz-radius:0px;--vz-radius-sm:0px;--vz-glow:0 0 14px rgba(142,64,217,.18);',
    '--vz-font-display:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    '}',
    'html[data-theme="dark"][data-vz-skin="neon"]{',
    '--vz-bg:#04070e;--vz-panel:#080e18;--vz-panel-2:#0d1524;--vz-text:#eaf6ff;--vz-muted:#8fa8c0;',
    '--vz-border:rgba(153,69,234,.40);--vz-grid:rgba(60,200,220,.10);--vz-axis:#5f7d96;',
    '--vz-accent:#9945ea;--vz-accent-soft:rgba(153,69,234,.18);--vz-on-accent:#fff;--vz-warm:#ff5d8f;',
    '--vz-series-1:#b06cff;--vz-series-2:#ff5d8f;--vz-series-3:#34d399;--vz-series-4:#38bdf8;--vz-series-5:#f2c14e;--vz-series-6:#22d3ee;',
    '--vz-glow:0 0 18px rgba(153,69,234,.30);',
    '}',
    // ---- 糖果磨砂：奶糖/紫黑暖底、大圆角、马卡龙柔光 ----
    'html[data-vz-skin="candy"]{',
    '--vz-bg:#f9edf4;--vz-panel:#fffbfd;--vz-panel-2:#fbeef6;--vz-text:#43263a;--vz-muted:#86637a;',
    '--vz-border:rgba(201,85,127,.24);--vz-grid:rgba(201,85,127,.12);--vz-axis:#a37f92;',
    '--vz-accent:#c9557f;--vz-accent-soft:rgba(201,85,127,.12);--vz-on-accent:#fff;--vz-warm:#b45309;',
    '--vz-series-1:#c9557f;--vz-series-2:#b45309;--vz-series-3:#2f7d5c;--vz-series-4:#6b52b8;--vz-series-5:#a8751a;--vz-series-6:#1f7f95;',
    '--vz-shadow:0 10px 26px rgba(150,70,105,.14);--vz-radius:18px;--vz-radius-sm:12px;--vz-glow:none;',
    '}',
    'html[data-theme="dark"][data-vz-skin="candy"]{',
    '--vz-bg:#17121c;--vz-panel:#201a26;--vz-panel-2:#2a2233;--vz-text:#fdf3f8;--vz-muted:#c9aebe;',
    '--vz-border:rgba(240,143,180,.28);--vz-grid:rgba(240,143,180,.10);--vz-axis:#a98c9c;',
    '--vz-accent:#f08fb4;--vz-accent-soft:rgba(240,143,180,.16);--vz-on-accent:#3a1024;--vz-warm:#ffb38a;',
    '--vz-series-1:#f08fb4;--vz-series-2:#ffb38a;--vz-series-3:#7fd8b0;--vz-series-4:#b794f6;--vz-series-5:#f2c14e;--vz-series-6:#7fd3e6;',
    '--vz-shadow:0 12px 30px rgba(20,8,18,.50);',
    '}',
    // ---- 家族签名（只改材质/几何，不改色值事实源）----
    'html[data-vz-skin="blueprint"] body{background-image:linear-gradient(var(--vz-grid) 1px,transparent 1px),linear-gradient(90deg,var(--vz-grid) 1px,transparent 1px);background-size:24px 24px}',
    'html[data-vz-skin="inkstone"] .vz-panel{border-left:2px solid var(--vz-warm)}',
    'html[data-vz-skin="neon"] .vz-panel{box-shadow:0 0 0 1px var(--vz-border),var(--vz-glow)}',
    'html[data-vz-skin="neon"] .vz-head h1,html[data-vz-skin="neon"] .vz-panel h2{letter-spacing:.12em}',
    'html[data-vz-skin="candy"] body{background-image:radial-gradient(circle at 12% 8%,rgba(244,164,180,.16),transparent 42%),radial-gradient(circle at 88% 18%,rgba(150,190,250,.14),transparent 40%)}',
    'html[data-vz-skin="aurora"] body{background-image:radial-gradient(circle at 14% 10%,var(--vz-accent-soft),transparent 46%),radial-gradient(circle at 86% 22%,rgba(120,220,190,.10),transparent 42%)}'
  ].join('\n');
}

// 便于控制台/真机排障（不参与业务逻辑）
if (typeof window !== 'undefined') {
  window.vizThemeCurrentTheme = vizThemeCurrentTheme;
  window.vizThemeCurrentSkin = vizThemeCurrentSkin;
  window.vizThemeAttrs = vizThemeAttrs;
}
