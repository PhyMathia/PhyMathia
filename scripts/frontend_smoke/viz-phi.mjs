// Φ 可视化助手（2026-12-12，第 1–2 期）：意图规则、上下文拼装、元素标签与静态契约。
// 纯函数＋少量内存态用例，全程同步、不碰共享会话键；元素缓存用独立 vizId，跑完清理。
// 第 3 期改图写回接上后，本域继续加「修复链路只走 html 槽」的契约用例。
import { check, sandbox, fs } from './_runner.mjs';

const read = (p) => fs.readFileSync('src/static/js/' + p, 'utf8');

export function run() {
  const cleanupKeys = [];
  try {
    check('viz-phi：意图规则（改图/答疑/混合语气/无信号交给分类兜底）', () => {
      const it = sandbox.vizPhiIntent;
      const cases = [
        ['把滑块颜色改成蓝色', 'fix'],
        ['这里显示不对，帮我修一下', 'fix'],
        ['为什么滑块不动？', 'qa'],
        ['这个公式是什么意思', 'qa'],
        ['为什么颜色这么浅？', 'qa'],
        ['帮我改成红色', 'fix'],
        ['解释一下这个参数', 'qa'],
        ['今天天气不错', ''],
        ['', ''],
      ];
      for (const [text, want] of cases) {
        const got = it(text);
        if (got !== want) throw new Error(JSON.stringify(text) + ' 应为 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
      }
      return true;
    });

    check('viz-phi：上下文拼装（源码/截断提示/元素选择器/摘要/文本/位置/不猜位置/已消失标记）', () => {
      const huge = '<html><body>' + 'x'.repeat(20050) + '</body></html>';
      const ctx = sandbox.vizPhiBuildContext(huge, [
        {
          selector: '#speed',
          htmlSummary: '<input id="speed" type="range">',
          text: '速度',
          rect: { x: 10.4, y: 20.6, w: 100, h: 8 },
          tagName: 'INPUT',
          alive: true,
        },
        {
          selector: '.gone',
          htmlSummary: '<div class="gone"></div>',
          text: '',
          rect: { x: 0, y: 0, w: 0, h: 0 },
          alive: false,
        },
      ], '为什么滑块不动？');
      if (!ctx.includes('【当前交互可视化源码】')) throw new Error('缺源码节');
      if (!ctx.includes('源码过长，已截断')) throw new Error('超长源码未提示截断');
      if (!ctx.includes('【用户在图上选中的元素】')) throw new Error('缺元素节');
      if (!ctx.includes('选择器: #speed')) throw new Error('缺选择器');
      if (!ctx.includes('HTML 摘要: <input id="speed" type="range">')) throw new Error('缺 HTML 摘要');
      if (!ctx.includes('可见文本: 速度')) throw new Error('缺可见文本');
      if (!ctx.includes('x=10, y=21, w=100, h=8')) throw new Error('位置取整不符');
      if (!ctx.includes('不要猜位置')) throw new Error('缺「不要猜位置」约束');
      if (!ctx.includes('该元素已不在当前页面上')) throw new Error('缺已消失标记');
      if (!ctx.includes('【用户问题】\n为什么滑块不动？')) throw new Error('缺问题节');
      const noChip = sandbox.vizPhiBuildContext('<html></html>', [], '这是什么');
      if (noChip.includes('【用户在图上选中的元素】')) throw new Error('无元素时不该出现元素节');
      return true;
    });

    check('viz-phi：从回答里提取完整 html 围栏（不完整片段不取/裸页面兜底）', () => {
      const complete = '<html><body><div>' + 'a'.repeat(120) + '</div></body></html>';
      const text = '说明\n```html\n' + complete + '\n```\n结尾';
      const got = sandbox.vizPhiExtractHtmlBlock(text);
      if (got !== complete) throw new Error('完整块提取不符：' + JSON.stringify(got.slice(0, 40)));
      const bare = '<!DOCTYPE html><html><body><p>' + 'b'.repeat(120) + '</p></body></html>';
      if (sandbox.vizPhiExtractHtmlBlock('前面的话\n' + bare + '\n后面的话') !== bare) {
        throw new Error('裸完整页面兜底提取不符');
      }
      const broken = '```html\n<html><body>' + 'a'.repeat(200) + '\n```';
      if (sandbox.vizPhiExtractHtmlBlock(broken) !== '') throw new Error('不完整块不该被当成可写回源码');
      return true;
    });

    check('viz-phi：元素标签归一（选择器必填/长度上限/rect 取整/alive 初始值）', () => {
      if (sandbox._vizPhiChipFromRaw({ htmlSummary: '<div></div>' }, 'v') !== null) throw new Error('缺 selector 应拒绝');
      const raw = {
        selector: '#a'.repeat(600),
        htmlSummary: '<div>' + 'x'.repeat(1000) + '</div>',
        text: 't'.repeat(300),
        tagName: 'DIV',
        attrs: { id: 'a', class: 'b' },
        rect: { x: 1.6, y: 2.4, w: 3.5, h: 4.5 },
        path: 'body > div',
        pageTitle: 'p',
        pickedAt: 123,
      };
      const chip = sandbox._vizPhiChipFromRaw(raw, 'viz-smoke');
      if (!chip) throw new Error('合法输入应生成标签');
      if (chip.vizId !== 'viz-smoke') throw new Error('vizId 未记录');
      if (chip.selector.length > 1001) throw new Error('selector 未截断：' + chip.selector.length);
      if (!chip.htmlSummary.endsWith('…')) throw new Error('HTML 摘要未截断');
      if (chip.text !== 't'.repeat(200) + '…') throw new Error('文本未截断');
      if (chip.rect.x !== 2 || chip.rect.y !== 2 || chip.rect.w !== 4 || chip.rect.h !== 5) throw new Error('rect 取整不符：' + JSON.stringify(chip.rect));
      if (chip.alive !== true) throw new Error('新标签 alive 应为 true');
      return true;
    });

    check('viz-phi：缓存键前缀与按 vizId 隔离', () => {
      const key = sandbox.vizPhiStorageKey('viz_x');
      if (!key.startsWith('phymathia_viz_phi_')) throw new Error('缓存键前缀不符：' + key);
      if (key === sandbox.vizPhiStorageKey('viz_y')) throw new Error('不同 vizId 的键不该相同');
      return true;
    });

    check('viz-phi：标签/错误落盘与去重（同一错误只记一次）', () => {
      const st = sandbox._vizPhiState('viz-smoke-state');
      st.chips = [];
      st.errors = [];
      st.errorKeys = new Set();
      cleanupKeys.push(sandbox.vizPhiStorageKey('viz-smoke-state'));
      sandbox._vizPhiAddChip(st, {
        selector: '#speed', htmlSummary: '<input id="speed">', text: '速度',
        tagName: 'INPUT', rect: { x: 1, y: 2, w: 3, h: 4 },
      });
      if (st.chips.length !== 1) throw new Error('标签未加入');
      if (st.chips[0].selector !== '#speed') throw new Error('标签选择器不符');
      const err = { message: 'ReferenceError: x is not defined', stack: 'at a:1:1', source: 'a.js:1' };
      sandbox._vizPhiAddError(st, err);
      sandbox._vizPhiAddError(st, err);
      if (st.errors.length !== 1) throw new Error('同一错误应去重，实际 ' + st.errors.length);
      const saved = JSON.parse(sandbox.localStorage.getItem(sandbox.vizPhiStorageKey('viz-smoke-state')) || '{}');
      if (!Array.isArray(saved.chips) || saved.chips.length !== 1) throw new Error('标签未落盘');
      if (!Array.isArray(saved.errors) || saved.errors.length !== 1) throw new Error('错误未落盘');
      return true;
    });

    check('viz-phi：第四座桥静态契约（握手/错误采集/忽略标记/安全摘要/选择器/错误回传）', () => {
      const render = read('render.js');
      const start = render.indexOf('const _VIZ_PHI_BRIDGE');
      const end = render.indexOf('// 父页面主题切换时', start);
      if (start < 0 || end < 0) throw new Error('render.js 缺 _VIZ_PHI_BRIDGE');
      const bridge = render.slice(start, end);
      for (const needle of [
        'window.__pmVizPhiBooted',
        'data-pm-phi-ignore',
        'addEventListener("error"',
        'unhandledrejection',
        'console.error',
        'PMFinder',
        '/vendor/finder/finder.js',
        'op:"ready"',
        'op:"picked"',
        'op:"error"',
        'op:"errors"',
        'op:"select-state"',
        'op:"highlight-result"',
        'html.length>600',
      ]) {
        if (!bridge.includes(needle)) throw new Error('桥缺契约片段：' + needle);
      }
      // 安全边界：桥内不读 cookie/localStorage/token；输入值一律剥掉。
      for (const forbidden of ['document.cookie', 'localStorage', 'sessionStorage']) {
        if (bridge.includes(forbidden)) throw new Error('桥内出现禁止读取：' + forbidden);
      }
      if (!bridge.includes('/^on/i.test(name)')) throw new Error('未剥 on* 事件属性');
      if (!bridge.includes('/^\\s*javascript:/i.test(val)')) throw new Error('未剥 javascript: URL');
      if (!bridge.includes('n.removeAttribute("value")')) throw new Error('未剥 input value');
      if (!bridge.includes('TEXTAREA') || !bridge.includes('textContent=""')) throw new Error('未清 textarea 文本');
      return true;
    });

    check('viz-phi：接入点契约（卡片入口/全屏入口/三处注入/写回剥桥/构建注册/viewer 不载）', () => {
      const render = read('render.js');
      if (!render.includes('vizPhiPanelFromButton(this)')) throw new Error('卡片缺 Φ 入口');
      if (!render.includes('vizPhiPickFromButton(this)')) throw new Error('卡片缺选择元素入口');
      if (!render.includes("vizPhiFullscreenAction(\\'panel\\')")) throw new Error('全屏缺 Φ 入口');
      if (!render.includes("vizPhiFullscreenAction(\\'pick\\')")) throw new Error('全屏缺选择元素入口');
      if (!render.includes("typeof window.vizPhiPanelFromButton === 'function'")) throw new Error('viewer 缺席守卫丢失');
      if ((render.match(/\+ _VIZ_PHI_BRIDGE \+/g) || []).length < 2) throw new Error('桥未注入 head/body');
      const edit = read('node-fs-edit.js');
      if (!edit.includes("typeof _VIZ_PHI_BRIDGE === 'string'") || !edit.includes('strip(_VIZ_PHI_BRIDGE)')) {
        throw new Error('写回未剥第四座桥');
      }
      const build = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
      if (!build.includes("'viz-phi.js'")) throw new Error('构建 entries 未登记 viz-phi.js');
      if (!build.includes("'css/viz-phi.css'")) throw new Error('构建 cssAssets 未登记 viz-phi.css');
      const viewer = fs.readFileSync('scripts/build_viewer.mjs', 'utf8');
      if (viewer.includes("'viz-phi.js'")) throw new Error('viewer 不该载 viz-phi.js');
      const html = fs.readFileSync('src/static/index.html', 'utf8');
      if (!html.includes('/dist/viz-phi.min.css')) throw new Error('index.html 未挂 viz-phi 样式');
      const css = fs.readFileSync('src/static/css/viz-phi.css', 'utf8');
      if (!/z-index:\s*100000/.test(css)) throw new Error('面板层级未压过可视化全屏（100000）');
      return true;
    });
  } finally {
    for (const key of cleanupKeys) {
      try { sandbox.localStorage.removeItem(key); } catch (e) { /* 清理失败不掩盖用例失败 */ }
    }
  }
}
