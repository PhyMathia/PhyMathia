// 预览页外壳深浅跟随可视化（2026-12-13 追加）：初始深浅解析、第五座桥上报道、
// 父页来源校验、不写 localStorage。纯静态源码断言，全程同步、不碰共享键。
import { check, fs } from './_runner.mjs';

const read = (p) => fs.readFileSync(p, 'utf8');

export function run() {
  check('viz-preview 主题：head 先按生成页 data-theme 定首帧', () => {
    const html = read('src/static/viz-preview.html');
    if (!html.includes('__VIZ_PREVIEW_ENTRY_THEME')) throw new Error('预览页未把初始深浅交给轻量入口');
    if (!html.includes("sessionStorage.getItem('phymathia_viz_preview')")) throw new Error('预览页未从 sessionStorage 交接内容');
    if (html.indexOf('__VIZ_PREVIEW_ENTRY_THEME') > html.indexOf('</head>')) throw new Error('初始深浅脚本必须在 head 内');
    if (!/data-theme/.test(html)) throw new Error('预览页未解析生成页 data-theme');
    return true;
  });

  check('viz-preview 主题：第五座桥只上报、父页只改自身 data-theme', () => {
    const src = read('src/static/js/viz-preview-phi.js');
    for (const needle of [
      'previewThemeFromHtml', 'previewEntryTheme', 'previewEntryFamily',
      'applyPreviewChromeTheme', 'previewHtmlWithThemeReport',
      '__pmVizThemeReport', 'phymathia-viz-theme',
    ]) {
      if (!src.includes(needle)) throw new Error('预览页主题跟随缺：' + needle);
    }
    if (/localStorage\.setItem\s*\(\s*STORAGE_KEY_THEME\b/.test(src)) throw new Error('预览页不应写回主题存储');
    if (!/e\.source\s*!==\s*frame\.contentWindow/.test(src)) throw new Error('预览页未按 e.source 校验 iframe 来源');
    if (!/d\.theme\s*!==\s*'light'\s*&&\s*d\.theme\s*!==\s*'dark'/.test(src)) throw new Error('主题上报未限定 light/dark');
    return true;
  });

  check('viz-preview 主题：初始 srcdoc 与改图重渲染都注入上报桥', () => {
    const src = read('src/static/js/viz-preview-phi.js');
    if (!/frame\.srcdoc\s*=\s*previewHtmlWithThemeReport\(\s*previewHtmlWithSkin\(previewHtmlWithTheme\(html, entryTheme\), entrySkin\)/.test(src)) {
      throw new Error('初始 srcdoc 未按当前主题+家族覆写并注入上报桥');
    }
    const start = src.indexOf('function applyPreviewHtml');
    const end = src.indexOf('window.vizPhiWriteBack', start);
    if (start < 0 || end < 0) throw new Error('找不到 applyPreviewHtml');
    const body = src.slice(start, end);
    if (!body.includes('previewHtmlWithSkin(previewHtmlWithTheme(withBridges, keepTheme), keepSkin)')) {
      throw new Error('重渲染未按当前主题+家族覆写并注入主题上报桥');
    }
    if (!body.includes('previewThemeFromHtml(raw)')) throw new Error('重渲染缺新页主题兜底');
    if (!body.includes('previewSkinFromHtml(raw)')) throw new Error('重渲染缺新页家族兜底');
    return true;
  });

  check('viz-preview 主题：新窗口跟随主应用当前深浅（打开带参 + 实时同步 + 首帧覆写）', () => {
    const render = read('src/static/js/render.js');
    if (!/\/viz-preview\.html\?theme=/.test(render)) throw new Error('新窗口打开未带当前主题参数');
    const html = read('src/static/viz-preview.html');
    if (!/location\.search\.match\(\/\[\?&\]theme=\(light\|dark\)/.test(html)) {
      throw new Error('预览页 head 未从 URL 读 theme');
    }
    if (!/viz-preview-phi\.js\?v=[0-9A-Za-z]+/.test(html)) {
      throw new Error('预览页产物缺 ?v= 内容指纹（缓存 stale 会让主题修复不生效）');
    }
    const build = read('scripts/build_frontend.mjs');
    if (!build.includes('previewHtmlFile') || !/viz-preview\.html cache version/.test(build)) {
      throw new Error('构建脚本未自动刷新预览产物指纹');
    }
    const src = read('src/static/js/viz-preview-phi.js');
    for (const needle of [
      'previewHtmlWithTheme', 'previewCurrentTheme', 'previewSyncMainState',
      'previewOnMainStateChange', 'PREVIEW_STATE_STORAGE_KEYS', 'STORAGE_KEY_THEME',
      "type: 'phymathia-theme'", 'addEventListener(\'storage\'',
      'if(!d||d.type!=="phymathia-theme")return;',
    ]) {
      if (!src.includes(needle)) throw new Error('跟随当前主题缺：' + needle);
    }
    return true;
  });

  check('viz-preview 主题：风格家族（data-vz-skin）跟随主应用当前家族', () => {
    const render = read('src/static/js/render.js');
    if (!/&skin=' \+ encodeURIComponent\(s\)/.test(render)) {
      throw new Error('新窗口打开未带当前风格家族参数');
    }
    if (!render.includes('vizThemeCurrentSkin(t)')) throw new Error('新窗口未取当前家族');
    if (!render.includes("querySelector('.app-container')")) {
      throw new Error('查看器/快照来源应跳过传 skin（不能覆盖快照烘焙家族）');
    }
    const html = read('src/static/viz-preview.html');
    if (!/location\.search\.match\(\/\[\?&\]skin=\(\[a-z0-9_-\]\+\)/.test(html)) {
      throw new Error('预览页 head 未从 URL 读 skin');
    }
    if (!/data-panel-skin/.test(html) || !/data-vz-skin/.test(html)) {
      throw new Error('预览页 head 未按 skin 定首帧');
    }
    const src = read('src/static/js/viz-preview-phi.js');
    for (const needle of [
      'previewFollowSkin', 'previewLockedSkin', 'previewSkinFromHtml', 'previewKnownSkin',
      'previewStoredSkin', 'previewEntryFamily', 'previewCurrentSkin',
      'previewHtmlWithSkin', 'applyPreviewChromeFamily',
      'STORAGE_KEY_STYLE_FAMILY', 'STORAGE_KEY_STYLE_FAMILY_DARK',
      'STORAGE_KEY_STYLE_FAMILY_LIGHT', 'STORAGE_KEY_NODE_SKIN', 'STORAGE_KEY_THEME_SPLIT',
      'ACCOUNT_LS_PREFIX', "type: 'phymathia-theme', theme: theme, skin: skin",
      'function applyS(s)', 'applyS(d.skin)',
    ]) {
      if (!src.includes(needle)) throw new Error('跟随当前家族缺：' + needle);
    }
    // 切回默认极光要摘属性；否则预览页会停在上一套材质
    if (!/if \(fam === 'aurora'\)[\s\S]{0,200}removeAttribute\('data-panel-skin'\)/.test(src)) {
      throw new Error('切回 aurora 未摘 data-panel-skin');
    }
    if (!/if \(fam === 'aurora'\)[\s\S]{0,240}removeAttribute\('data-node-skin'\)/.test(src)) {
      throw new Error('切回 aurora 未摘 data-node-skin');
    }
    // 查看器来源不跟随主应用 storage（快照不是主应用）
    if (!/if \(!previewFollowSkin\) return;/.test(src)) {
      throw new Error('查看器来源未隔离主应用 storage 广播');
    }
    return true;
  });

  check('viz-preview 主题：无原生机制的生成页走滤镜兜底（与主应用同判据）', () => {
    const src = read('src/static/js/viz-preview-phi.js');
    for (const needle of [
      'phymathia-viz-theme-native', 'previewOnNativeReport', 'previewFrameNeedsFilter',
      "classList.toggle('viz-theme-filtered'",
    ]) {
      if (!src.includes(needle)) throw new Error('预览页缺深浅兜底：' + needle);
    }
    // 判据必须与主应用桥接脚本同口径，否则同一张图在卡片/新窗口里深浅会不一致
    const render = read('src/static/js/render.js');
    for (const needle of ['typeof window.toggleTheme==="function"', 'if(!has&&st)has=true', '🌙|☀️|深色|浅色|暗色|亮色|dark|light']) {
      if (!render.includes(needle)) throw new Error('主应用桥判据变了，预览页需同步：' + needle);
      if (!src.includes(needle)) throw new Error('预览页桥判据与主应用不一致：' + needle);
    }
    // 滤镜规则本身来自主应用样式（预览页也加载 styles-panels）
    if (!/html\[data-theme="dark"\] \.viz-iframe\.viz-theme-filtered/.test(read('src/static/css/styles-panels.css'))) {
      throw new Error('styles-panels 的 viz-theme-filtered 规则不见了');
    }
    return true;
  });

  check('viz-preview 主题：iframe 首报等外壳推主题后再上报（不预顶 ?theme）', () => {
    const src = read('src/static/js/viz-preview-phi.js');
    if (!/var last="",pending=true,has=false;/.test(src)) throw new Error('桥接脚本未在推主题前挂起上报');
    if (!/function detect\(\)\{if\(pending\)return;/.test(src)) throw new Error('detect 未受 pending 门控');
    if (!/pending=false;applyT\(d\.theme\);applyS\(d\.skin\);detect\(\)/.test(src)) throw new Error('收到 phymathia-theme 后未解除 pending 并回测');
    return true;
  });

  check('viz-preview 主题：沙箱不放松，主应用主题桥不受影响', () => {
    const html = read('src/static/viz-preview.html');
    if (!html.includes('sandbox="allow-scripts"')) throw new Error('预览页 iframe 沙箱被放宽');
    const render = read('src/static/js/render.js');
    if (render.includes('phymathia-viz-theme')) throw new Error('主应用主题桥不应接入预览页上报');
    return true;
  });
}
