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
    if (!/frame\.srcdoc\s*=\s*previewHtmlWithThemeReport\(html\)/.test(src)) throw new Error('初始 srcdoc 未注入主题上报桥');
    const start = src.indexOf('function applyPreviewHtml');
    const end = src.indexOf('window.vizPhiWriteBack', start);
    if (start < 0 || end < 0) throw new Error('找不到 applyPreviewHtml');
    const body = src.slice(start, end);
    if (!body.includes('previewHtmlWithThemeReport(withBridges)')) throw new Error('重渲染未注入主题上报桥');
    if (!body.includes('previewThemeFromHtml(raw)')) throw new Error('重渲染未按新页默认深浅更新外壳');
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
