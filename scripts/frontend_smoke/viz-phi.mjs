// Φ 可视化助手（2026-12-12 第 1–2 期；2026-12-13 第 2.5–2.6 期＋第 3 期）：
// 意图规则、上下文拼装、元素标签、改图写回与静态契约。
// 纯函数＋少量内存态用例，全程同步、不碰共享会话键；元素缓存用独立 vizId，跑完清理。
import { check, sandbox, fs, restoreWindowStub } from './_runner.mjs';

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
      const huge = '<html><body>' + 'x'.repeat(48050) + '</body></html>';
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
      if (!ctx.includes('【当前交互可视化源码（已按重点省略部分，见文末说明）】')) throw new Error('缺源码节/截断节标题');
      if (!ctx.includes('源码过长，已按重点保留')) throw new Error('超长源码未提示保重点截断');
      if (!ctx.includes('（已省略：')) throw new Error('缺末尾省略清单');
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

    check('viz-phi：改图上下文（完整源码/元素/运行错误/返回完整页约束/不猜位置）', () => {
      const html = '<html><body><button id="go">开始</button></body></html>';
      const ctx = sandbox.vizPhiBuildFixContext(html, [{
        selector: '#go', htmlSummary: '<button id="go">开始</button>', text: '开始',
        rect: { x: 1, y: 2, w: 3, h: 4 }, alive: true,
      }], '把这个按钮改成橙色', [{ message: 'ReferenceError: x is not defined', stack: 'at a:1:1' }]);
      if (!ctx.includes('【当前交互可视化源码（必须整体返回修改后的完整页面）】')) throw new Error('缺改图源码节');
      if (!ctx.includes('选择器: #go') || !ctx.includes('不要猜位置')) throw new Error('缺元素定位约束');
      if (!ctx.includes('【页面运行错误】') || !ctx.includes('ReferenceError')) throw new Error('缺运行错误节');
      if (!ctx.includes('【修改要求】\n把这个按钮改成橙色')) throw new Error('缺修改要求');
      if (!ctx.includes('完整页面')) throw new Error('缺返回完整页要求');
      if (!ctx.includes('```html') || !ctx.includes('<!DOCTYPE html>')) throw new Error('缺输出格式约束');
      const noChips = sandbox.vizPhiBuildFixContext(html, [], '改颜色', []);
      if (noChips.includes('【用户在图上选中的元素】')) throw new Error('无元素时不该出现元素节');
      if (noChips.includes('【页面运行错误】')) throw new Error('无错误时不该出现错误节');
      return true;
    });

    check('viz-phi：改图只认完整返回（抽取＋写回替换；半截/非 HTML 不替换）', () => {
      const oldHtml = '<html><body><p>' + 'o'.repeat(120) + '</p></body></html>';
      const newHtml = '<html><body><p>' + 'n'.repeat(120) + '</p></body></html>';
      const reply = '好的\n```html\n' + newHtml + '\n```\n完成';
      if (sandbox.vizPhiExtractFixedHtml(reply) !== newHtml) throw new Error('模型回复抽取不符');
      if (sandbox.vizPhiExtractFixedHtml('```html\n<html><body>' + 'x'.repeat(200) + '\n```') !== '') {
        throw new Error('半截页不该当可写回源码');
      }
      const content = '前言\n\n```html\n' + oldHtml + '\n```\n\n结尾';
      const next = sandbox.vizPhiReplaceHtmlBlock(content, newHtml);
      if (!next) throw new Error('完整围栏应可替换');
      if (next.includes('o'.repeat(120))) throw new Error('旧页面未替换');
      if (!next.includes('n'.repeat(120))) throw new Error('新页面未写入');
      if (!next.startsWith('前言') || !next.endsWith('结尾')) throw new Error('围栏外文本被改动');
      if (sandbox.vizPhiReplaceHtmlBlock('没有围栏的正文', newHtml) !== '') throw new Error('无围栏时应返回空串');
      return true;
    });

    check('viz-phi：第 3 期契约（严格 html 槽/不回落/写回与撤销/帮我修/跨窗口）', () => {
      const viz = read('viz-phi.js');
      const fixStart = viz.indexOf('async function _vizPhiFix');
      const fixEnd = viz.indexOf('async function _vizPhiUndo', fixStart);
      if (fixStart < 0 || fixEnd < 0) throw new Error('缺改图/撤销链路');
      const fix = viz.slice(fixStart, fixEnd);
      if (!fix.includes("getActiveModelForRole('html')")) throw new Error('改图未走 html 槽');
      if (fix.includes("getActiveModelForRole('agent')")) throw new Error('改图链不应回落 agent 槽');
      if (!fix.includes('vizPhiBuildFixContext') || !fix.includes('vizPhiExtractFixedHtml')) throw new Error('改图上下文/抽取未接');
      if (!fix.includes('vizPhiApplyHtml')) throw new Error('改图未写回');
      if (fix.includes('第 3 期）接入') || fix.includes('下一步（第 3 期）')) throw new Error('仍留着第 3 期未接入占位说明');
      for (const needle of [
        'vizPhiWriteBackToMessage', 'vizPhiReplaceHtmlBlock', 'vizPhiWriteBackErrorText',
        'vizPhiApplyHtml', 'viz-phi-undo', 'viz-phi-error-fix', '_vizPhiAskFix', '_vizPhiUndo',
        'phymathia-viz-phi-writeback', 'updateChatHistoryMessage', 'saveCurrentSession',
        'renderCurrentChat', 'undoStack', 'restore-highlights',
        // 第 3 期真机踩到：卡片 Φ 是 body 直属 fixed 层，全屏开着时必须隐，别名会
        // 浮在节点全屏顶栏上挡住「新标签页打开」；全屏默认位置也改贴视口。
        'vizFsOpen && mount.scope !== \'fullscreen\'',
        'mount.scope === \'card\') ? _vizPhiAnchorRect(mount) : null',
      ]) {
        if (!viz.includes(needle)) throw new Error('第 3 期缺契约片段：' + needle);
      }
      const preview = read('viz-preview-phi.js');
      for (const needle of ['vizPhiWriteBack', 'phymathia_viz_preview_owner', 'phymathia-viz-phi-writeback', 'vizPhiAttachBridges']) {
        if (!preview.includes(needle)) throw new Error('预览页缺跨窗口写回：' + needle);
      }
      // 归属 timestamp 存在 sessionStorage（openVizNewTab 写、预览页读）；读错到
      // localStorage 会静默拿不到 → 只会本页改、不写回（第 3 期真机踩过）。
      if (!preview.includes("sessionStorage.getItem('phymathia_viz_preview_owner')")) {
        throw new Error('预览页未从 sessionStorage 读归属 timestamp');
      }
      const render = read('render.js');
      if (!render.includes('phymathia_viz_preview_owner')) throw new Error('openVizNewTab 未记归属 timestamp');
      return true;
    });

    check('viz-phi：截图标注（高清编辑底图/附图白名单/上下文说明/桥与选区契约）', () => {
      const a = sandbox.vizPhiFitShot(5200, 2600);
      if (a.w !== 4096 || a.h !== 2048) throw new Error('默认长边 4096 压图不符：' + JSON.stringify(a));
      const b = sandbox.vizPhiFitShot(800, 600);
      if (b.w !== 800 || b.h !== 600) throw new Error('小图不该放大：' + JSON.stringify(b));
      const c = sandbox.vizPhiFitShot(0, 0);
      if (c.w < 1 || c.h < 1) throw new Error('空尺寸应兜底为 1px：' + JSON.stringify(c));
      const e1 = sandbox.vizPhiShotEditFit(5000, 4000);
      if (e1.w !== 4096 || e1.h !== 3277) throw new Error('编辑底图长边上限不符：' + JSON.stringify(e1));
      const e2 = sandbox.vizPhiShotEditFit(5000, 5000);
      if (e2.w !== 4000 || e2.h !== 4000) throw new Error('编辑底图像素上限不符：' + JSON.stringify(e2));

      const shot = { dataUrl: 'data:image/png;base64,AAAA', width: 1280, height: 720, source: 'auto' };
      const urls = sandbox.vizPhiShotDataUrls([
        shot,
        { dataUrl: 'data:text/html;base64,AAAA' },
        { dataUrl: 'javascript:alert(1)' },
        { dataUrl: 'data:image/png;base64,BBBB', width: 1, height: 1 },
      ]);
      if (urls.length !== 2) throw new Error('附图白名单未过滤非法 data URL：' + urls.length);
      if (urls[0] !== shot.dataUrl) throw new Error('附图顺序不符');
      if (!sandbox.vizPhiShotDataUrls([{ dataUrl: 'data:image/jpeg;base64,CCCC' }]).length) {
        throw new Error('JPEG 附件应保留');
      }

      const ctx = sandbox.vizPhiBuildContext('<html></html>', [], '这个按钮不对', [shot]);
      if (!ctx.includes('【用户附上的截图】')) throw new Error('答疑上下文缺截图节');
      if (!ctx.includes('自动截图 1280×720')) throw new Error('截图尺寸/来源未写进上下文');
      if (!ctx.includes('请结合图片判断')) throw new Error('缺“看标注”约束');
      const fixCtx = sandbox.vizPhiBuildFixContext('<html></html>', [], '把这里改成橙色', [],
        [{ width: 800, height: 600, source: 'paste' }]);
      if (!fixCtx.includes('粘贴的截图 800×600')) throw new Error('改图上下文缺粘贴截图说明');
      if (sandbox.vizPhiBuildContext('<html></html>', [], '问', []).includes('【用户附上的截图】')) {
        throw new Error('无截图时不该出现截图节');
      }

      const render = read('render.js');
      const start = render.indexOf('const _VIZ_PHI_BRIDGE');
      const end = render.indexOf('// 父页面主题切换时', start);
      const bridge = render.slice(start, end);
      for (const needle of [
        'op:"shot"', 'op:"shot-error"', '/vendor/snapdom/snapdom.js', 'window.snapdom',
        'exclude', 'input[type="password"]', '[data-pm-phi-ignore]', 'toCanvas',
        'clip:"viewport"', 'image/png', 'image/jpeg', 'SHOT_MAX_EDGE=4096',
        'SHOT_MAX_PIXELS=12000000', 'SHOT_MAX_SCALE=2', 'captureShot',
        'op==="scroll"', 'op==="scroll-to"', 'op==="scroll-info"',
        'scroll-result', 'scroll-info', 'reqId', 'skipFixed', 'markLongSkip',
        'scrollTargetIdFor', 'targetId',
      ]) {
        if (!bridge.includes(needle)) throw new Error('桥缺截图契约：' + needle);
      }
      for (const gone of ['MAX_SHOT_EDGE=1600', 'SHOT_QUALITY=.82']) {
        if (bridge.includes(gone)) throw new Error('桥还留着旧的 1600 压图契约：' + gone);
      }

      // 编辑器契约：QQ/微信式就地选区。Painterro 大窗已退役，出现即回退。
      const viz = read('viz-phi.js');
      for (const needle of [
        'viz-phi-shot', 'viz-phi-shots', '_vizPhiRequestShot',
        'viz-shot-overlay', 'viz-shot-freeze', 'viz-shot-selection', 'viz-shot-handle',
        'viz-shot-toolbar', 'viz-shot-text-input', 'viz-shot-toast',
        '_vizPhiShotOpen(target, shot, -1, true)', '_vizPhiEditShot', '_vizPhiPasteShot',
        'ClipboardItem', "toDataURL('image/jpeg'", 'payload.images = images',
        'st.attachments = []', 'vizPhiShotsSection',
        // 2026-12-16：滚轮浏览 + 长截图捕获/长图编辑器/长图分段附件
        '_vizPhiShotOnWheel', '_vizPhiShotScrollRefresh', 'viz-phi-shot-badge',
        'viz-phi-shots-warn', '_vizPhiLongStart', '_vizPhiLongCaptureFrame',
        '_vizPhiLongCapturePump', '_vizPhiLongCaptureBoot', '_vizPhiShotOpenLong',
        '_vizPhiShotLongSegments', '_vizPhiShotLongDone', '_vizPhiShotsGuard',
        'vizPhiShotPayloadProblem', 'vizPhiShotPlannedCount', 'vizPhiShotSegmentPlan',
        'vizPhiShotStitchStep', 'viz-shot-long-editor', 'viz-shot-long-scroll',
        'viz-shot-long-canvas', 'viz-shot-long-hud', 'data-act="long"',
        '_vizPhiReqBridgeIframe', '_vizPhiReqWaiters',
        'extendBottom', 'viewBottom', 'scrollTargetId',
      ]) {
        if (!viz.includes(needle)) throw new Error('截图选区缺契约片段：' + needle);
      }
      for (const gone of ['_vizPhiOpenEditor', '_vizPhiEnsurePainterro', 'VIZ_PHI_PAINTERRO_HIDDEN', '/vendor/painterro/']) {
        if (viz.includes(gone)) throw new Error('Painterro 旧编辑器应在退役后清干净：' + gone);
      }
      const css = fs.readFileSync('src/static/css/viz-phi.css', 'utf8');
      for (const needle of [
        '.viz-shot-overlay', '.viz-shot-toolbar', '.viz-shot-handle', 'z-index: 100060',
        '.viz-shot-overlay.scrolling', '.viz-shot-long-hud', '.viz-shot-long-frame',
        '.viz-shot-long-editor', '.viz-shot-long-scroll', '.viz-shot-long-canvas',
        '.viz-phi-shot-badge', '.viz-phi-shots-warn',
      ]) {
        if (!css.includes(needle)) throw new Error('截图选区缺 CSS：' + needle);
      }
      if (css.includes('.viz-phi-annot-')) throw new Error('旧标注窗 CSS 未清干净');
      return true;
    });

    check('viz-phi：长截图分段/拼接/发送守卫（不静默丢段/超 6 张明确报错/上下文顺序/内存元信息）', () => {
      const p1 = sandbox.vizPhiShotSegmentPlan(1200, 6000);
      if (p1.width !== 1200 || p1.height !== 6000 || p1.count !== 4 || p1.segmentHeight !== 1500) {
        throw new Error('长图分段计划不符（1200×6000）：' + JSON.stringify(p1));
      }
      const p2 = sandbox.vizPhiShotSegmentPlan(2400, 4400);
      if (p2.width !== 1800 || p2.height !== 3300 || p2.count !== 2 || p2.segmentHeight !== 1650) {
        throw new Error('长图宽度上限缩放/均分不符：' + JSON.stringify(p2));
      }
      const p3 = sandbox.vizPhiShotSegmentPlan(400, 5000);
      if (p3.width !== 400 || p3.count !== 8 || p3.segmentHeight !== 625) {
        throw new Error('窄长图最小段高兜底不符：' + JSON.stringify(p3));
      }
      const s1 = sandbox.vizPhiShotStitchStep(1000, 600, 1000);
      if (s1.gap || s1.rowStart !== 400 || s1.rows !== 600 || s1.newBottom !== 1600) {
        throw new Error('重叠帧拼接步进不符：' + JSON.stringify(s1));
      }
      const s2 = sandbox.vizPhiShotStitchStep(1600, 2000, 1000);
      if (!s2.gap) throw new Error('滚动位移超过上一帧底部应标 gap');
      const s3 = sandbox.vizPhiShotStitchStep(1000, 0, 1000);
      if (s3.rows !== 0) throw new Error('重复帧不该追加行：' + JSON.stringify(s3));

      const seg = (n) => ({ dataUrl: 'data:image/jpeg;base64,S' + n, width: 1200, height: 1500 });
      const longShot = {
        dataUrl: 'data:image/png;base64,EDIT', width: 1200, height: 6000,
        source: 'auto', long: true, segmentCount: 3,
        segments: [seg(1), seg(2), seg(3)],
      };
      const normal = { dataUrl: 'data:image/png;base64,NORMAL', width: 800, height: 600, source: 'auto' };
      const plan = sandbox.vizPhiShotPlan([longShot, normal]);
      if (plan.length !== 4) throw new Error('长图展开张数不符：' + plan.length);
      if (plan[0].label !== '长截图第 1/3 段' || plan[2].label !== '长截图第 3/3 段') {
        throw new Error('长图段标签/顺序不符：' + plan.map((p) => p.label).join(','));
      }
      const ordered = sandbox.vizPhiShotDataUrls([longShot, normal]);
      if (ordered.length !== 4 || ordered[0] !== seg(1).dataUrl || ordered[3] !== normal.dataUrl) {
        throw new Error('附图顺序应长图各段在前、普通截图在后');
      }
      if (sandbox.vizPhiShotPayloadProblem([longShot, normal])) {
        throw new Error('3 段长图 + 1 张普通截图 = 4 张，不该报错');
      }
      const hugeLong = {
        dataUrl: 'data:image/png;base64,EDIT', width: 1000, height: 12000,
        source: 'auto', long: true, segmentCount: 7,
        segments: [1, 2, 3, 4, 5, 6, 7].map((n) => seg(n)),
      };
      if (sandbox.vizPhiShotPlannedCount([hugeLong, normal]) !== 8) {
        throw new Error('计划张数应按段展开');
      }
      const over = sandbox.vizPhiShotPayloadProblem([hugeLong, normal]);
      if (!over.includes('8') || !over.includes('6')) {
        throw new Error('超 6 张未给出明确文案：' + over);
      }
      if (sandbox.vizPhiShotDataUrls([hugeLong, normal]).length !== 8) {
        throw new Error('展开数据时不能在 6 张处静默截断');
      }
      const missingSeg = {
        dataUrl: 'data:image/png;base64,EDIT', width: 1000, height: 3000, source: 'auto',
        long: true, segmentCount: 2,
        segments: [{ dataUrl: 'data:image/jpeg;base64,OK', width: 1000, height: 1500 }, { dataUrl: '', width: 0, height: 0 }],
      };
      const missingProblem = sandbox.vizPhiShotPayloadProblem([missingSeg]);
      if (!missingProblem.includes('长截图第 2/2 段')) {
        throw new Error('缺段未明确指明：' + missingProblem);
      }
      const longCtx = sandbox.vizPhiBuildContext('<html></html>', [], '看看整页', [longShot]);
      if (!longCtx.includes('长截图 1200×6000') || !longCtx.includes('拆为 3 段')) {
        throw new Error('长图上下文缺长图说明');
      }
      if (!longCtx.includes('长截图第 1/3 段') || !longCtx.includes('长截图第 3/3 段')) {
        throw new Error('长图上下文缺分段清单');
      }
      const meta = sandbox.vizPhiShotMeta([longShot, normal]);
      if (meta[0].long !== true || meta[0].segmentCount !== 3 || !meta[1] || meta[1].long !== false) {
        throw new Error('落盘元信息未保留长图/段数：' + JSON.stringify(meta));
      }
      if ('dataUrl' in meta[0] || 'segments' in meta[0]) throw new Error('元信息不该包含图片数据');

      const raw = sandbox._vizPhiShotFromRaw({
        dataUrl: 'data:image/png;base64,EDIT', width: 1200, height: 6000, source: 'auto',
        long: true, segmentCount: 7,
        segments: [1, 2, 3, 4, 5, 6, 7].map((n) => seg(n)),
      });
      if (!raw || !raw.long || raw.segments.length !== 7) {
        throw new Error('长图解析不应截断分段：' + (raw && raw.segments ? raw.segments.length : 0));
      }
      const rawEmpty = sandbox._vizPhiShotFromRaw({
        dataUrl: 'data:image/png;base64,EDIT', width: 1200, height: 6000, source: 'auto',
        long: true, segmentCount: 2,
        segments: [{ dataUrl: 'data:image/jpeg;base64,OK', width: 1200, height: 1500 }, null],
      });
      if (!rawEmpty || rawEmpty.segments.length !== 2 || rawEmpty.segments[1].dataUrl !== '') {
        throw new Error('解析阶段缺段要保留占位交给发送守卫');
      }
      const copy = sandbox._vizPhiShotMemoryCopy(raw);
      if (!copy || copy.segments.length !== 7 || copy.long !== true || copy.segmentCount !== 7) {
        throw new Error('内存副本丢失长图分段/元信息');
      }
      const viz = read('viz-phi.js');
      const submitStart = viz.indexOf('async function _vizPhiSubmit(mount)');
      const submitEnd = viz.indexOf('async function _vizPhiRun', submitStart);
      const submit = viz.slice(submitStart, submitEnd);
      if (submit.indexOf('_vizPhiShotsGuard') < 0 || submit.indexOf('_vizPhiShotsGuard') > submit.indexOf("mount.input.value = ''")) {
        throw new Error('提交守卫必须在清空输入框/附件之前');
      }
      if (!viz.includes('const problem = vizPhiShotPayloadProblem(st.attachments)')) {
        throw new Error('长图添加后应检查超限并提示');
      }
      return true;
    });

    check('viz-phi：截图选区几何（拖框归一/夹紧/居中/锚点回退/工具条翻转/裁剪映射）', () => {
      const r = sandbox.vizPhiShotRect(300, 260, 100, 180);
      if (r.x !== 100 || r.y !== 180 || r.w !== 200 || r.h !== 80) {
        throw new Error('反向拖框未归一：' + JSON.stringify(r));
      }
      const clamp = sandbox.vizPhiShotClampRect({ x: -20, y: 10, w: 200, h: 400 }, { x: 0, y: 0, w: 500, h: 300 });
      if (clamp.x !== 0 || clamp.y !== 10 || clamp.w !== 180 || clamp.h !== 290) {
        throw new Error('选区未夹进画面：' + JSON.stringify(clamp));
      }
      const contain = sandbox.vizPhiShotContainRect(2000, 1000, 1000, 800, 48);
      if (contain.w !== 904 || contain.h !== 452 || contain.x !== 48 || contain.y !== 174) {
        throw new Error('无锚点居中适配不符：' + JSON.stringify(contain));
      }
      const anchored = sandbox.vizPhiShotImageRect({ x: 100, y: 80, w: 640, h: 480 }, 640, 480, 1280, 800);
      if (anchored.x !== 100 || anchored.y !== 80 || anchored.w !== 640 || anchored.h !== 480) {
        throw new Error('可见 iframe 应原位冻结：' + JSON.stringify(anchored));
      }
      // 截图比例与 iframe 不一致（边框/缩放）：居中留边，不许拉伸。
      const fitted = sandbox.vizPhiShotImageRect({ x: 100, y: 80, w: 640, h: 480 }, 640, 320, 1280, 800);
      if (fitted.x !== 100 || fitted.y !== 160 || fitted.w !== 640 || fitted.h !== 320) {
        throw new Error('截图比例不符时应居中不拉伸：' + JSON.stringify(fitted));
      }
      // iframe 只剩一角在视口里：退回居中，别让用户对着半张图拖框。
      const fallback = sandbox.vizPhiShotImageRect({ x: 1200, y: 700, w: 640, h: 480 }, 640, 480, 1280, 800);
      if (fallback.w !== 640 || fallback.h !== 480 || fallback.x !== 320 || fallback.y !== 160) {
        throw new Error('不可见 iframe 未退回居中：' + JSON.stringify(fallback));
      }
      const bar = sandbox.vizPhiShotBarPos({ x: 800, y: 600, w: 300, h: 120 }, 1280, 800, 360, 40, 10);
      if (bar.x !== 740 || bar.y !== 730) throw new Error('工具条默认贴右下不符：' + JSON.stringify(bar));
      const flip = sandbox.vizPhiShotBarPos({ x: 100, y: 700, w: 300, h: 80 }, 1280, 800, 360, 40, 10);
      if (flip.x !== 40 || flip.y !== 650) throw new Error('下方放不下时未翻到上方：' + JSON.stringify(flip));
      const crop = sandbox.vizPhiShotCropRect(
        { x: 100, y: 100, w: 1000, h: 500 }, 2000, 1000, { x: 350, y: 250, w: 400, h: 250 });
      if (crop.x !== 500 || crop.y !== 300 || crop.w !== 800 || crop.h !== 500) {
        throw new Error('屏幕选区→原图裁剪映射不符：' + JSON.stringify(crop));
      }
      if (sandbox.vizPhiShotCropRect({ x: 100, y: 100, w: 1000, h: 500 }, 2000, 1000,
        { x: 1150, y: 250, w: 100, h: 100 })) {
        throw new Error('选区完全在画面外应返回 null');
      }
      return true;
    });

    check('viz-phi：常驻位置夹紧（视口内、最小边距、窄视口不丢）', () => {
      const a = sandbox.vizPhiClampPlacement(-100, -50, 340, 420, 1280, 800, 8);
      if (a.x !== 8 || a.y !== 8) throw new Error('左上越界未夹紧：' + JSON.stringify(a));
      const b = sandbox.vizPhiClampPlacement(9999, 9999, 340, 420, 1280, 800, 8);
      if (b.x !== 1280 - 340 - 8 || b.y !== 800 - 420 - 8) throw new Error('右下越界未夹紧：' + JSON.stringify(b));
      const c = sandbox.vizPhiClampPlacement(100, 100, 340, 420, 320, 400, 8);
      if (c.x !== 8 || c.y !== 8) throw new Error('窄视口应退到最小边距：' + JSON.stringify(c));
      const d = sandbox.vizPhiClampPlacement(20, 30, 340, 420, 1280, 800, 8);
      if (d.x !== 20 || d.y !== 30) throw new Error('视口内位置不该被改：' + JSON.stringify(d));
      return true;
    });

    check('viz-phi：默认位置只按 Φ 算（展开不挪窝）', () => {
      const card = { left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600 };
      const a = sandbox.vizPhiDefaultPetPlacement(card, 1280, 800, 8);
      if (a.x !== 900 - 86 - 8 || a.y !== 700 - 86 - 8) throw new Error('卡片右下角不符：' + JSON.stringify(a));
      const b = sandbox.vizPhiDefaultPetPlacement(null, 1280, 800, 8);
      if (b.x !== 1280 - 86 - 8 || b.y !== 800 - 86 - 8) throw new Error('视口右下角不符：' + JSON.stringify(b));
      // 默认位置与对话窗尺寸无关：同样的卡片 + 两种窗口尺寸应得同一只 Φ 的位置。
      const c = sandbox.vizPhiDefaultPetPlacement(card, 1280, 800, 8);
      if (a.x !== c.x || a.y !== c.y) throw new Error('默认位置不应随窗口尺寸变化');
      return true;
    });

    check('viz-phi：展开时窗口贴着 Φ 朝内侧开（不反推 Φ）', () => {
      // 右下角的 Φ：窗口开在左上方，右/下边与 Φ 对齐、留 8px 竖缝。
      const p = sandbox.vizPhiPanelPlacement(1280 - 86 - 8, 800 - 86 - 8, 340, 420, 1280, 800, 8, 8);
      if (p.x !== 932 || p.y !== 278) throw new Error('右下角窗口位置不符：' + JSON.stringify(p));
      if (p.right !== false || p.down !== false) throw new Error('右下角应往左上开');
      if (p.y + 420 > 800 - 86 - 8) throw new Error('窗口不该压住 Φ');
      // 左上角的 Φ：窗口开在右下方，左/上边与 Φ 对齐。
      const q = sandbox.vizPhiPanelPlacement(8, 8, 340, 420, 1280, 800, 8, 8);
      if (q.x !== 8 || q.y !== 8 + 86 + 8) throw new Error('左上角窗口位置不符：' + JSON.stringify(q));
      if (q.right !== true || q.down !== true) throw new Error('左上角应往右下开');
      // 窗口再高也只在视口内夹紧，不会改 Φ 的坐标。
      const t = sandbox.vizPhiPanelPlacement(600, 700, 340, 420, 1280, 800, 8, 8);
      if (t.x < 8 || t.x + 340 > 1280 - 8 || t.y < 8 || t.y + 420 > 800 - 8) {
        throw new Error('窗口越出视口：' + JSON.stringify(t));
      }
      // 气泡朝向：两侧都放得下时，按偏好朝锚点中心开（右下角 Φ 向左上冒泡）。
      const pref = sandbox.vizPhiPanelPlacement(700, 450, 340, 420, 1280, 1000, 8, 8, false, false);
      if (pref.x !== 700 + 86 - 340 || pref.y !== 450 - 8 - 420) {
        throw new Error('偏好左上时未朝内开：' + JSON.stringify(pref));
      }
      if (pref.right !== false || pref.down !== false) throw new Error('偏好左上时方向不符');
      const pref2 = sandbox.vizPhiPanelPlacement(700, 450, 340, 420, 1280, 1000, 8, 8, true, true);
      if (pref2.x !== 700 || pref2.y !== 450 + 86 + 8) {
        throw new Error('偏好右下时未朝内开：' + JSON.stringify(pref2));
      }
      // 偏好侧放不下时自动换边（不能用偏好把窗口顶出视口）。
      const fallback = sandbox.vizPhiPanelPlacement(700, 450, 340, 420, 900, 1000, 8, 8, true, false);
      if (fallback.right !== false || fallback.x !== 700 + 86 - 340) {
        throw new Error('右侧放不下应换左边：' + JSON.stringify(fallback));
      }
      return true;
    });

    check('viz-phi：松手吸附（阈值内吸齐视口/卡片边角，阈值外不动）', () => {
      const m = 8;
      const t = 28;
      const nearCorner = sandbox.vizPhiSnapPlacement(
        1280 - 86 - 30, 800 - 86 - 30, 86, 86, 1280, 800, m, t, null
      );
      if (nearCorner.x !== 1280 - 86 - m || nearCorner.y !== 800 - 86 - m) {
        throw new Error('右下角未吸附：' + JSON.stringify(nearCorner));
      }
      if (!nearCorner.snappedX || !nearCorner.snappedY) throw new Error('吸附标记缺失');
      const free = sandbox.vizPhiSnapPlacement(400, 300, 86, 86, 1280, 800, m, t, null);
      if (free.x !== 400 || free.y !== 300) throw new Error('离边过半仍被吸走：' + JSON.stringify(free));
      if (free.snappedX || free.snappedY) throw new Error('自由位置不应标记吸附');
      const card = { left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600 };
      const nearCard = sandbox.vizPhiSnapPlacement(900 - 86 - 20, 100 + 20, 86, 86, 1280, 800, m, t, card);
      if (nearCard.x !== 900 - 86 - m || nearCard.y !== 100 + m) {
        throw new Error('卡片边角未吸附：' + JSON.stringify(nearCard));
      }
      // 卡片右/下边已在视口外时跳过，不把 Φ 吸出屏幕。
      const offCard = { left: 1200, top: 700, right: 1600, bottom: 1000, width: 400, height: 300 };
      const noOff = sandbox.vizPhiSnapPlacement(1000, 600, 86, 86, 1280, 800, m, t, offCard);
      if (noOff.x !== 1000 || noOff.y !== 600) {
        throw new Error('卡片边在视口外时不该吸出屏幕：' + JSON.stringify(noOff));
      }
      return true;
    });

    check('viz-phi：位置/折叠按「vizId + 场景」落盘（card/nodefs/fullscreen 各记各的）', () => {
      const vizId = 'viz-smoke-ui';
      cleanupKeys.push(sandbox.vizPhiStorageKey(vizId));
      const st = sandbox._vizPhiState(vizId);
      st.ui.card.x = 42;
      st.ui.card.y = 84;
      st.ui.card.collapsed = true;
      st.ui.nodefs.x = 7;
      st.ui.nodefs.y = 9;
      sandbox._vizPhiSaveState(st);
      const raw = JSON.parse(sandbox.localStorage.getItem(sandbox.vizPhiStorageKey(vizId)) || '{}');
      if (!raw.ui || raw.ui.card.x !== 42 || raw.ui.card.collapsed !== true) throw new Error('card 位置/折叠未落盘');
      if (!raw.ui.nodefs || raw.ui.nodefs.x !== 7) throw new Error('nodefs 位置未落盘');
      if (raw.ui.fullscreen.x !== null) throw new Error('未设置的场景应为 null');
      // 换一个 vizId 种同一份结构，验证 _vizPhiState 的读回路径（vm 里顶层 const
      // 不是 global 属性，不能直接删内存态；走新 id 等价于刷新后的新卡片）。
      const freshId = 'viz-smoke-ui-read';
      cleanupKeys.push(sandbox.vizPhiStorageKey(freshId));
      sandbox.localStorage.setItem(sandbox.vizPhiStorageKey(freshId), JSON.stringify(raw));
      const again = sandbox._vizPhiState(freshId);
      if (again.ui.card.x !== 42 || again.ui.card.collapsed !== true) throw new Error('重新载入后位置丢失');
      if (again.ui.card.x === again.ui.nodefs.x) throw new Error('场景之间不该串位置');
      return true;
    });

    check('viz-phi：轻量预览页的桥脚本兜底剥离（无 render.js 常量时按启动标记整段删）', () => {
      const html = '<html><head>'
        + '<script>(function(){if(window.__pmVizMathBooted)return;window.__pmVizMathBooted=true;})();<\/script>'
        + '<script>(function(){window.addEventListener("message",function(){});post({type:"phymathia-theme-native"});})();<\/script>'
        + '<script>(function(){if(window.__pmVizPhiBooted)return;window.__pmVizPhiBooted=true;})();<\/script>'
        + '<script>console.log("keep-me")<\/script>'
        + '</head><body>ok</body></html>';
      const out = sandbox.vizPhiStripBridgeScripts(html);
      if (out.includes('__pmVizMathBooted') || out.includes('phymathia-theme-native') || out.includes('__pmVizPhiBooted')) {
        throw new Error('桥脚本未被整段剥掉');
      }
      if (!out.includes('console.log("keep-me")')) throw new Error('普通脚本被误删');
      return true;
    });

    check('viz-phi：常驻契约（每卡一只/无工具栏入口/共用形象/默认折叠/磨砂底/自动挂载）', () => {
      const viz = read('viz-phi.js');
      for (const needle of [
        'viz-phi-assist',
        'data-viz-phi-pet',
        'PhiPet.html',
        'vizPhiClampPlacement',
        'is-collapsed',
        'vizPhiSyncMounts',
        'MutationObserver',
        'collapsed: true',
        'aurora-glass aurora-glass--dialog',
      ]) {
        if (!viz.includes(needle)) throw new Error('常驻助手缺契约片段：' + needle);
      }
      for (const forbidden of ['vizPhiPanelFromButton', 'vizPhiFullscreenAction', 'viz-phi-fs-btn']) {
        if (viz.includes(forbidden)) throw new Error('常驻助手仍保留旧按钮入口：' + forbidden);
      }
      const render = read('render.js');
      for (const needle of [
        'window.vizPhiMountWithin',
        'window.vizPhiFullscreenOpened',
        'window.vizPhiClosePanel',
      ]) {
        if (!render.includes(needle)) throw new Error('render.js 缺常驻接线：' + needle);
      }
      for (const forbidden of ['vizPhiPanelFromButton', 'vizPhiPickFromButton', 'vizPhiFullscreenAction', 'viz-phi-fs-btn']) {
        if (render.includes(forbidden)) throw new Error('render.js 仍有工具栏/全屏按钮入口：' + forbidden);
      }
      const html = fs.readFileSync('src/static/index.html', 'utf8');
      if (html.includes('viz-phi-fs-btn') || html.includes('vizPhiFullscreenAction')) {
        throw new Error('index.html 全屏浮层仍有 Φ/◎ 按钮');
      }
      const pet = fs.readFileSync('src/static/phi/phi-pet.js', 'utf8');
      if (!pet.includes('html: buildPhiPetHtml') || !pet.includes('function buildPhiPetHtml')) {
        throw new Error('phi-pet.js 未导出共用形象 html()');
      }
      if (!pet.includes('phi-character') || pet.length < 40000) throw new Error('phi-pet.js 形象标记不完整');
      const harness = read('harness.js');
      if (!harness.includes('window.PhiPet.html()')) throw new Error('harness.js 未复用共用形象');
      if (harness.includes('const PHI_PET_HTML')) throw new Error('harness.js 仍保留第二份形象标记');
      const edit = read('node-fs-edit.js');
      if (!edit.includes("typeof _VIZ_PHI_BRIDGE === 'string'") || !edit.includes('strip(_VIZ_PHI_BRIDGE)')) {
        throw new Error('写回未剥第四座桥');
      }
      const build = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
      if (!build.includes("'viz-phi.js'")) throw new Error('构建 entries 未登记 viz-phi.js');
      if (!build.includes("'css/viz-phi.css'")) throw new Error('构建 cssAssets 未登记 viz-phi.css');
      const viewer = fs.readFileSync('scripts/build_viewer.mjs', 'utf8');
      if (viewer.includes("'viz-phi.js'")) throw new Error('viewer 不该载 viz-phi.js');
      if (!html.includes('/dist/viz-phi.min.css')) throw new Error('index.html 未挂 viz-phi 样式');
      const css = fs.readFileSync('src/static/css/viz-phi.css', 'utf8');
      if (!/z-index:\s*100000/.test(css)) throw new Error('常驻层未压过可视化全屏（100000）');
      if (!css.includes('.viz-phi-assist .viz-phi-panel') || !css.includes('.viz-phi-pet')) {
        throw new Error('CSS 缺常驻层/Φ 形象样式');
      }
      // 第 2.6 期：新标签页轻量入口（不加载整包 app.js）。
      const previewHtml = fs.readFileSync('src/static/viz-preview.html', 'utf8');
      if (!previewHtml.includes('/dist/viz-preview-phi.js')) throw new Error('viz-preview.html 未挂轻量入口');
      if (previewHtml.includes('/dist/app.js')) throw new Error('viz-preview.html 不该加载整包 app.js');
      if (!previewHtml.includes('class="viz-card" id="viz_preview"')) throw new Error('预览页缺常驻 Φ 的 viz-card 宿主');
      if (!previewHtml.includes('sandbox="allow-scripts"')) throw new Error('预览页 iframe 必须保持 sandbox');
      if (!build.includes("'viz-preview-phi.js'")) throw new Error('构建未登记 viz-preview-phi.js');
      if (!build.includes('viz-preview-phi.js') || !build.includes('previewEntries')) throw new Error('构建缺轻量预览包');
      if (!fs.existsSync('src/static/dist/viz-preview-phi.js')) throw new Error('缺少 dist/viz-preview-phi.js 产物（先跑 build:js）');
      const previewJs = read('viz-preview-phi.js');
      for (const needle of ['vizPhiHtmlProvider', 'proxyChatWithModel', 'renderMarkdown', 'renderMath', 'getActiveModelForRole']) {
        if (!previewJs.includes(needle)) throw new Error('轻量预览入口缺：' + needle);
      }
      // 2026-12-14：可视化 Φ 只在节点全屏/可视化全屏/新窗口出现，主页卡片不挂。
      if (!viz.includes('__PHYMATHIA_VIZ_PREVIEW')) throw new Error('缺卡片场景放行开关 __PHYMATHIA_VIZ_PREVIEW');
      if (!viz.includes("scope === 'card' && !_vizPhiCardScopeAllowed()")) {
        throw new Error('扫描/挂载没按 _vizPhiCardScopeAllowed() 挡住主页卡片');
      }
      if (!previewHtml.includes('__PHYMATHIA_VIZ_PREVIEW = true')) throw new Error('预览页未放行可视化 Φ');
      return true;
    });

    // 2026-12-14：新窗口单实例——已有预览标签页就跳过去，不再多开。
    check('viz-phi：新窗口单实例复用（现场推送 + 刷新后命名窗口/令牌交接）', () => {
      const render = read('render.js');
      for (const needle of [
        'VIZ_PREVIEW_WINDOW_NAME', 'phymathia_viz_preview_payload_',
        '_vizPreviewLiveWindow', 'phymathia-viz-preview-load',
        'window.open(url, VIZ_PREVIEW_WINDOW_NAME)',
      ]) {
        if (!render.includes(needle)) throw new Error('新窗口复用缺：' + needle);
      }
      // 预览页 head 按 ?pt= 认领一次性令牌；owner 随令牌走（换图后写回新卡片）
      const previewHtml = fs.readFileSync('src/static/viz-preview.html', 'utf8');
      for (const needle of ['phymathia_viz_preview_payload_', '__VIZ_PREVIEW_PAYLOAD_OWNER', 'pt=']) {
        if (!previewHtml.includes(needle)) throw new Error('预览页令牌交接缺：' + needle);
      }
      const previewJs = read('viz-preview-phi.js');
      for (const needle of [
        'phymathia-viz-preview-load', 'previewOnLoadPush',
        '__VIZ_PREVIEW_PAYLOAD_OWNER', "vizPhiResetViz('viz_preview')",
      ]) {
        if (!previewJs.includes(needle)) throw new Error('预览页复用换图缺：' + needle);
      }
      if (!previewJs.includes("sessionStorage.getItem('phymathia_viz_preview_owner')")) {
        throw new Error('无令牌时的 sessionStorage 归属回退丢了');
      }
      if (!read('viz-phi.js').includes('window.vizPhiResetViz')) throw new Error('缺换图时的 Φ 状态清理口');
      return true;
    });

    // 2026-12-16：viz iframe 划词追问（注入/剥除/预览交接/设置同步）
    check('viz-selection：桥注入剥除、宿主配置与六项设置门控', () => {
      const render = read('render.js');
      for (const needle of [
        '_VIZ_SELECTION_BRIDGE', '_vizSelectionHostConfig', '_vizSelIframeInfo',
        'phymathia-viz-sel-query', 'phymathia-viz-sel-action', 'phymathia-viz-preview-action',
      ]) {
        if (!render.includes(needle)) throw new Error('render.js 缺划词宿主件：' + needle);
      }
      // 2026-12-16：追问改问 Φ 助手，不再生成主画布追问分支
      const followupAt = render.indexOf('function _vizSelRunFollowup');
      const searchAt = render.indexOf('function _vizSelRunSearch');
      const followupSrc = (followupAt >= 0 && searchAt > followupAt) ? render.slice(followupAt, searchAt) : '';
      if (!followupSrc.includes('vizPhiAskSelection')) {
        throw new Error('_vizSelRunFollowup 未改接本处可视化 Φ');
      }
      if (followupSrc.includes('askPhiAssistantWithText') || followupSrc.includes('startQuestionWorkflow')) {
        throw new Error('_vizSelRunFollowup 不该再回落主页面 Φ 或生成主画布追问分支');
      }
      const infoAt = render.indexOf('function _vizSelIframeInfo');
      const infoEnd = render.indexOf('function _vizSelToast', infoAt);
      if (infoAt < 0 || infoEnd < infoAt || render.slice(infoAt, infoEnd).includes('.viz-iframe')) {
        throw new Error('卡片 iframe 不该再接划词消息（只认可视化全屏）');
      }
      const sanitizeAt = render.indexOf('const safe = _sanitizeVizHtml(htmlContent)');
      const injectAt = render.indexOf("_VIZ_SELECTION_BRIDGE + '</head>'");
      const injectBodyAt = render.indexOf("_VIZ_SELECTION_BRIDGE + '</body>'");
      if (sanitizeAt < 0 || injectAt < sanitizeAt || injectBodyAt < 0 || render.indexOf('finalHtml = safe + _VIZ_MATH_BRIDGE') < 0) {
        throw new Error('buildVizCard 未在 sanitize 后注入划词桥');
      }
      // 2026-12-16 用户拍板：主页面/节点全屏的可视化卡片不再提供划词——卡片挂载时剥桥
      const mountAt = render.indexOf('function _vizMountSrcdoc');
      const mountEnd = render.indexOf('function _initVizIframes', mountAt);
      const mountSrc = (mountAt >= 0 && mountEnd > mountAt) ? render.slice(mountAt, mountEnd) : '';
      if (!mountSrc.includes("split(_VIZ_SELECTION_BRIDGE).join('')")) {
        throw new Error('卡片挂载未剥掉划词桥（主页面可视化卡片不该有划词）');
      }
      const bridgeSrc = read('viz-selection-bridge.js');
      for (const needle of [
        'String.raw', 'window["parent"]', '__pmVizSelectionBooted',
        'data-pm-phi-ignore', 'phymathia-viz-sel-query', 'phymathia-viz-sel-cfg',
        'phymathia-viz-sel-action', 'vizSelectionSettingsChanged',
      ]) {
        if (!bridgeSrc.includes(needle)) throw new Error('viz-selection-bridge.js 缺：' + needle);
      }
      if (bridgeSrc.includes('data-route') || bridgeSrc.includes('pm-viz-sel-route')) {
        throw new Error('划词桥不该再带「回答方式」（Φ 追问固定走答疑链）');
      }
      const vizPhi = read('viz-phi.js');
      if (!vizPhi.includes('_VIZ_SELECTION_BRIDGE') || !vizPhi.includes('__pmVizSelectionBooted')) {
        throw new Error('viz-phi.js 剥桥/抽桥未纳入划词桥');
      }
      if (!vizPhi.includes('window.vizPhiAskSelection') || !vizPhi.includes('forceQa')) {
        throw new Error('viz-phi.js 缺划词追问入口或固定答疑门');
      }
      if (render.includes('askPhiAssistantWithText') || read('harness.js').includes('askPhiAssistantWithText')
        || read('harness-apply.js').includes('askPhiAssistantWithText')) {
        throw new Error('主页面卡片已不做划词，不该保留主页面 Φ 回落入口 askPhiAssistantWithText');
      }
      if (!read('node-fs-edit.js').includes('strip(_VIZ_SELECTION_BRIDGE)')) {
        throw new Error('node-fs-edit.js 写回未剥划词桥');
      }
      if (!read('settings.js').includes('vizSelectionSettingsChanged')) {
        throw new Error('settings.js 未接设置同步钩子');
      }
      const previewHtml = fs.readFileSync('src/static/viz-preview.html', 'utf8');
      if (!previewHtml.includes('__VIZ_PREVIEW_PAYLOAD_SELECTION')) throw new Error('预览页未带初始划词配置');
      const previewJs = read('viz-preview-phi.js');
      for (const needle of [
        'previewSelectionCfg', 'phymathia-viz-sel-query', 'phymathia-viz-preview-action',
        'phymathia-viz-preview-selection', 'phymathia_viz_preview_selection', 'vizPhiAskSelection',
      ]) {
        if (!previewJs.includes(needle)) throw new Error('viz-preview-phi.js 缺：' + needle);
      }
      // 预览页追问留在本页问常驻 Φ，只有查找转发回 opener
      const previewFollowAt = previewJs.indexOf("if (d.action === 'followup')");
      const previewSearchAt = previewJs.indexOf("if (d.action === 'search')", previewFollowAt);
      if (previewFollowAt < 0 || previewSearchAt < 0) throw new Error('预览页划词动作分流缺失');
      if (previewJs.slice(previewFollowAt, previewSearchAt).includes('opener.postMessage')) {
        throw new Error('预览页追问不该再转发回主页面');
      }
      if (!previewJs.slice(previewSearchAt, previewSearchAt + 900).includes('opener.postMessage')) {
        throw new Error('预览页查找转发丢失');
      }
      const bf = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
      if (!bf.includes("'viz-selection-bridge.js'")) throw new Error('构建未登记 viz-selection-bridge.js');
      if (!fs.readFileSync('scripts/build_viewer.mjs', 'utf8').includes("'viz-selection-bridge.js'")) {
        throw new Error('viewer 构建未登记 viz-selection-bridge.js');
      }
      // 宿主配置行为：六项设置/位置/只读/按钮名单/默认问句/行数/Φ 发送链资格
      const K = [
        'phymathia_selection_assistant', 'phymathia_selection_scope_fullscreen',
        'phymathia_selection_scope_preview', 'phymathia_selection_actions',
        'phymathia_selection_question', 'phymathia_selection_quote_lines',
      ];
      const prev = {};
      const L = sandbox.localStorage;
      for (const k of K) { prev[k] = L.getItem(k); L.removeItem(k); }
      const realRO = sandbox.phyIsReadonly;
      try {
        sandbox.phyIsReadonly = () => false;
        // 2026-12-16 用户拍板：主页面/节点全屏的可视化卡片不再提供划词，card 恒关
        let c = sandbox._vizSelectionHostConfig('card');
        if (c.enabled || c.canFollow || c.canSearch || c.actions.followup || c.actions.copy || c.actions.search) {
          throw new Error('主页面卡片作用域应恒关：' + JSON.stringify(c));
        }
        c = sandbox._vizSelectionHostConfig('fullscreen');
        if (!c.enabled || !c.actions.followup || !c.actions.copy || !c.actions.search) {
          throw new Error('默认配置应全开：' + JSON.stringify(c.actions));
        }
        if (c.defQ !== '请把这段再展开讲讲' || c.qLines !== 3) throw new Error('默认问句/行数不符');
        if ('route' in c || 'auto' in c) throw new Error('划词追问已改问 Φ，配置不该再带回答方式');
        if (!sandbox._vizSelectionHostConfig('preview').enabled) throw new Error('默认应开启预览页划词');
        L.setItem('phymathia_selection_assistant', '0');
        if (sandbox._vizSelectionHostConfig('card').enabled) throw new Error('总开关关时卡片也应关');
        if (sandbox._vizSelectionHostConfig('fullscreen').enabled) throw new Error('总开关关应关闭全屏');
        if (sandbox._vizSelectionHostConfig('preview').enabled) throw new Error('总开关关应关闭预览');
        L.setItem('phymathia_selection_assistant', '1');
        L.setItem('phymathia_selection_scope_fullscreen', '0');
        L.setItem('phymathia_selection_scope_preview', '0');
        if (sandbox._vizSelectionHostConfig('fullscreen').enabled) throw new Error('全屏位置关应关闭全屏');
        if (sandbox._vizSelectionHostConfig('preview').enabled) throw new Error('预览位置关应关闭预览');
        if (sandbox._vizSelectionHostConfig('card').enabled) throw new Error('卡片不受位置开关影响，恒关');
        L.setItem('phymathia_selection_actions', 'copy,search');
        L.setItem('phymathia_selection_question', '这段是什么意思');
        L.setItem('phymathia_selection_quote_lines', '5');
        c = sandbox._vizSelectionHostConfig('fullscreen');
        if (c.actions.followup || !c.actions.copy || !c.actions.search) throw new Error('按钮名单未生效');
        if (c.defQ !== '这段是什么意思' || c.qLines !== 5) {
          throw new Error('问句/行数未生效：' + JSON.stringify(c));
        }
        // 追问资格只看本处常驻可视化 Φ（查看器/单文件没有 vizPhiAskSelection → 只留复制）
        sandbox.window.vizPhiAskSelection = null;
        if (sandbox._vizSelectionHostConfig('fullscreen').canFollow) throw new Error('缺可视化 Φ 时 canFollow 应为 false');
        sandbox.window.vizPhiAskSelection = () => 'ok';
        if (!sandbox._vizSelectionHostConfig('fullscreen').canFollow) throw new Error('有可视化 Φ 时 canFollow 应为 true');
        sandbox.phyIsReadonly = () => true;
        c = sandbox._vizSelectionHostConfig('fullscreen');
        if (!c.readonly || c.canFollow) throw new Error('只读时 canFollow 应为 false');
      } finally {
        sandbox.phyIsReadonly = realRO;
        sandbox.window.vizPhiAskSelection = () => 'unavailable';
        for (const k of K) {
          if (prev[k] == null) L.removeItem(k); else L.setItem(k, prev[k]);
        }
      }
      return true;
    });

    // 2026-12-16：划词追问问本处可视化 Φ——可视化全屏常驻 Φ / 忙碌与只读门控 / 不回落主页面
    check('viz-selection：追问路由到可视化 Φ（全屏常驻 Φ、忙碌/只读/关闭门控、不回落主页面不建画布分支）', () => {
      const calls = [];
      sandbox.window.vizPhiAskSelection = (iframe, text) => { calls.push(['viz', iframe && iframe.id, text]); return 'ok'; };
      sandbox.window.startQuestionWorkflow = (text) => { calls.push(['branch', text]); };
      const baseCfg = { enabled: true, readonly: false, actions: { followup: true, copy: true, search: true }, canFollow: true };
      const fullText = '请把这段再展开讲讲\n\n【聚焦选段】\n> 速度 v = 2 m/s';
      try {
        // ① 可视化全屏：问本处常驻可视化 Φ
        sandbox._vizSelRunFollowup({ scope: 'fullscreen', vizId: 'v1', iframe: { id: 'vizFullscreenIframe' } }, fullText, baseCfg);
        if (calls.length !== 1 || calls[0][0] !== 'viz' || calls[0][1] !== 'vizFullscreenIframe' || calls[0][2] !== fullText) {
          throw new Error('本处可视化 Φ 未接住追问：' + JSON.stringify(calls));
        }
        // ② Φ 未就绪（unavailable）：只提示，不回落主页面 Φ 面板、不建分支
        calls.length = 0;
        sandbox.window.vizPhiAskSelection = () => 'unavailable';
        sandbox._vizSelRunFollowup({ scope: 'fullscreen', iframe: { id: 'f' } }, fullText, baseCfg);
        if (calls.length) throw new Error('Φ 不可用时不该回落主页面或建分支：' + JSON.stringify(calls));
        // ③ 忙碌：只提示，不重发、不建分支
        calls.length = 0;
        sandbox.window.vizPhiAskSelection = () => 'busy';
        sandbox._vizSelRunFollowup({ scope: 'fullscreen', iframe: { id: 'f' } }, fullText, baseCfg);
        if (calls.length) throw new Error('Φ 忙碌时不该再发：' + JSON.stringify(calls));
        // ④ 只读 / 关闭 / 按钮关 / 无资格：一个都不调
        calls.length = 0;
        sandbox.window.vizPhiAskSelection = (iframe, text) => { calls.push(['viz', text]); return 'ok'; };
        sandbox._vizSelRunFollowup({ iframe: {} }, fullText, Object.assign({}, baseCfg, { readonly: true }));
        sandbox._vizSelRunFollowup({ iframe: {} }, fullText, Object.assign({}, baseCfg, { enabled: false }));
        sandbox._vizSelRunFollowup({ iframe: {} }, fullText, Object.assign({}, baseCfg, { actions: { followup: false }, canFollow: true }));
        sandbox._vizSelRunFollowup({ iframe: {} }, fullText, Object.assign({}, baseCfg, { canFollow: false }));
        if (calls.length) throw new Error('只读/关闭/无资格时不该发送：' + JSON.stringify(calls));
        if (calls.some((x) => x[0] === 'branch')) throw new Error('不该再生成主画布追问分支');
      } finally {
        sandbox.window.vizPhiAskSelection = () => 'unavailable';
        sandbox.window.startQuestionWorkflow = () => {};
      }
      return true;
    });

    // 2026-12-16：查看器/单文件导出页专项（619）＋查看器新窗口空白修复（618）
    check('viz-selection：查看器/单文件导出页降级（无追问链只留复制/查找）与 618 真实 sessionStorage 交接', () => {
      const shims = read('viewer-shims.js');
      for (const needle of ['__utopiaRealSessionStorage', 'window.sessionStorage', 'realSession']) {
        if (!shims.includes(needle)) throw new Error('viewer-shims.js 缺：' + needle);
      }
      const render = read('render.js');
      const helperAt = render.indexOf('function _vizPreviewSessionStorage');
      if (helperAt < 0 || !render.slice(helperAt, helperAt + 600).includes('window.__utopiaRealSessionStorage')) {
        throw new Error('render.js 缺 _vizPreviewSessionStorage（查看器原生 sessionStorage 交接口）');
      }
      const openAt = render.indexOf('function openVizNewTab');
      const openEnd = render.indexOf('function _decodeMathEntities', openAt);
      const openSrc = (openAt >= 0 && openEnd > openAt) ? render.slice(openAt, openEnd) : '';
      if (!openSrc.includes('_vizPreviewSessionStorage()')) {
        throw new Error('openVizNewTab 未走 _vizPreviewSessionStorage');
      }
      if (openSrc.includes("sessionStorage.setItem('phymathia_viz_preview'")) {
        throw new Error('openVizNewTab 仍直写 sessionStorage（查看器内存门面会把内容吞掉 → 空白预览）');
      }
      for (const key of ['phymathia_viz_preview', 'phymathia_viz_preview_owner', 'phymathia_viz_preview_selection']) {
        if (!openSrc.includes("sessionStore.setItem('" + key + "'")) {
          throw new Error('openVizNewTab 未把 ' + key + ' 写进交接存储');
        }
      }
      // 618 行为：优先原生 sessionStorage；没有该属性时回退普通 sessionStorage
      const fakeStore = { setItem() {}, removeItem() {} };
      const prevReal = sandbox.window.__utopiaRealSessionStorage;
      try {
        sandbox.window.__utopiaRealSessionStorage = fakeStore;
        if (sandbox._vizPreviewSessionStorage() !== fakeStore) {
          throw new Error('_vizPreviewSessionStorage 未优先返回查看器原生 sessionStorage');
        }
        sandbox.window.__utopiaRealSessionStorage = null;
        if (sandbox._vizPreviewSessionStorage() === fakeStore) {
          throw new Error('_vizPreviewSessionStorage 回退路径失效');
        }
      } finally {
        sandbox.window.__utopiaRealSessionStorage = prevReal;
      }
      // 查看器/单文件导出页不含可视化 Φ 与主应用发送链 → 追问能力位降级，复制/查找保留
      const bv = fs.readFileSync('scripts/build_viewer.mjs', 'utf8');
      if (/['"]viz-phi\.js['"]/.test(bv) || /['"]harness\.js['"]/.test(bv)) {
        throw new Error('查看器构建不该载入 viz-phi.js/harness.js（只读产物）');
      }
      if (!bv.includes("'viewer-shims.js'") || !bv.includes("'viz-selection-bridge.js'") || !bv.includes("'render.js'")) {
        throw new Error('查看器构建缺 shims/划词桥/渲染宿主件');
      }
      const viewerJs = fs.readFileSync('src/static/dist/viewer.js', 'utf8');
      if (viewerJs.includes('viz-phi-assist') || viewerJs.includes('viz-phi-panel')) {
        throw new Error('viewer.js 混进了可视化 Φ 面板（查看器应只靠能力位降级）');
      }
      for (const needle of ['__pmVizSelectionBooted', 'phymathia-viz-sel-query', 'phymathia-viz-sel-cfg']) {
        if (!viewerJs.includes(needle)) throw new Error('viewer.js 缺划词桥/宿主件：' + needle);
      }
      // 单文件导出页以内联 viewer.html 为模板 → 与查看器同一份 viewer.js 降级口径
      const uh = read('utopia-html.js');
      if (!uh.includes("fetch('/viewer.html'")) throw new Error('单文件导出页未复用 viewer.html 模板');
      const vhtml = fs.readFileSync('src/static/viewer.html', 'utf8');
      for (const needle of ['graphSearchPanel', 'graphSearchInput']) {
        if (!vhtml.includes(needle)) throw new Error('查看器/单文件页缺画布查找面板：' + needle);
      }
      // 行为：模拟查看器/单文件（无 vizPhiAskSelection）——追问隐藏，复制与查找仍可用
      const L = sandbox.localStorage;
      const K = ['phymathia_selection_assistant', 'phymathia_selection_scope_fullscreen', 'phymathia_selection_actions'];
      const prev = {};
      for (const k of K) { prev[k] = L.getItem(k); L.removeItem(k); }
      const prevPhi = sandbox.window.vizPhiAskSelection;
      const prevRo = sandbox.phyIsReadonly;
      try {
        sandbox.window.vizPhiAskSelection = null;
        sandbox.phyIsReadonly = () => false;
        const c = sandbox._vizSelectionHostConfig('fullscreen');
        if (!c.enabled || c.canFollow !== false) throw new Error('查看器场景 canFollow 应为 false：' + JSON.stringify(c));
        if (!c.actions.copy || !c.canSearch) throw new Error('查看器场景复制/查找应保留：' + JSON.stringify(c));
        // 桥按钮渲染口径：followup 受 canFollow 门控，copy 不受，search 受 canSearch 门控
        const bridge = read('viz-selection-bridge.js');
        const btnAt = bridge.indexOf('function buttonsHtml()');
        const btnSrc = bridge.slice(btnAt, btnAt + 700);
        if (!btnSrc.includes('!CFG.readonly&&actOn("followup")&&CFG.canFollow!==false')) {
          throw new Error('桥追问按钮未受 canFollow 门控');
        }
        if (!btnSrc.includes('actOn("copy")') || !btnSrc.includes('actOn("search")&&CFG.canSearch!==false')) {
          throw new Error('桥复制/查找按钮门控口径不符');
        }
        if (!bridge.includes('addEventListener("copy"')) throw new Error('桥缺复制拦截（公式转 LaTeX）');
      } finally {
        sandbox.window.vizPhiAskSelection = prevPhi;
        sandbox.phyIsReadonly = prevRo;
        for (const k of K) { if (prev[k] == null) L.removeItem(k); else L.setItem(k, prev[k]); }
      }
      return true;
    });

    // ===== 2026-12-16：会话化 / 编辑 / 多轮历史 / 上下文装配 =====
    check('viz-phi：会话存储 v2（旧格式迁移/标题截 16/上限 12 保护当前/落盘回读）', () => {
      const id = 'viz-smoke-v2';
      const key = sandbox.vizPhiStorageKey(id);
      cleanupKeys.push(key);
      const oldText = '请解释\n  一下  简谐运动的第一问和相位关系';
      sandbox.localStorage.setItem(key, JSON.stringify({
        messages: [
          { role: 'user', text: oldText, at: 100 },
          { role: 'assistant', text: '回答内容', kind: 'qa', at: 101, streaming: false },
        ],
        chips: [{ selector: '#a', text: 'a', tagName: 'DIV', alive: true }],
        errors: [],
        ui: { card: { x: 12, y: 34, collapsed: false } },
      }));
      const st = sandbox._vizPhiState(id);
      if (!Array.isArray(st.threads) || st.threads.length !== 1) throw new Error('旧格式未迁移成单会话');
      const t = st.threads[0];
      if (t.id !== 't_default' || st.activeThreadId !== 't_default') throw new Error('迁移会话 id/active 不符');
      const wantTitle = oldText.replace(/\s+/g, ' ').trim().slice(0, 16) + '…';
      if (t.title !== wantTitle) throw new Error('标题截断不符：' + t.title);
      if (!t.messages[0].id || !t.messages[1].id) throw new Error('迁移消息未补 id');
      if (st.chips.length !== 1 || st.ui.card.x !== 12) throw new Error('迁移丢 chips/ui');
      // 标题纯函数：空 → 新会话；短 → 原样；多空白压单空格
      if (sandbox.vizPhiThreadTitle('   ') !== '新会话') throw new Error('空标题口径不符');
      if (sandbox.vizPhiThreadTitle('  a   b\n c ') !== 'a b c') throw new Error('标题空白压缩不符');
      // 改名纯函数：压空白、截 30、空串返回空（调用方保留旧名）
      if (sandbox.vizPhiThreadRenameTitle('  ') !== '') throw new Error('空改名应返回空串');
      if (sandbox.vizPhiThreadRenameTitle('  我的  会话\n名 ') !== '我的 会话 名') throw new Error('改名空白压缩不符');
      if (sandbox.vizPhiThreadRenameTitle('x'.repeat(40)).length !== 30) throw new Error('改名未截 30 字符');
      // 落盘 schema v2；内存字段 _before/_shotsData 不落盘
      st.threads[0].messages[0]._before = { kind: 'html', html: 'x' };
      st.threads[0].messages[0]._shotsData = [{ dataUrl: 'data:image/jpeg;base64,AAAA', width: 1, height: 1, source: 'auto' }];
      sandbox._vizPhiSaveState(st);
      const raw = JSON.parse(sandbox.localStorage.getItem(key) || '{}');
      if (raw.v !== 2 || raw.active !== 't_default' || !Array.isArray(raw.threads) || raw.threads.length !== 1) {
        throw new Error('v2 落盘 schema 不符：' + JSON.stringify(Object.keys(raw)));
      }
      const savedMsg = raw.threads[0].messages[0];
      if ('_before' in savedMsg || '_shotsData' in savedMsg) throw new Error('内存快照不应落盘');
      if (savedMsg.text !== oldText || savedMsg.id !== t.messages[0].id) throw new Error('消息落盘 round-trip 不符');
      // 回读：另一 vizId 用 provider 指向同一 convKey 读回
      const id2 = 'viz-smoke-v2-read';
      const prevProvider = sandbox.window.vizPhiConvKeyProvider;
      try {
        sandbox.window.vizPhiConvKeyProvider = () => id;
        const again = sandbox._vizPhiState(id2);
        if (again.convKey !== id) throw new Error('convKey 未走 provider：' + again.convKey);
        if (again.threads.length !== 1 || again.threads[0].title !== wantTitle) throw new Error('回读会话标题不符');
        if (again.threads[0].messages[0].text !== oldText) throw new Error('回读消息内容不符');
      } finally {
        restoreWindowStub('vizPhiConvKeyProvider', prevProvider);
      }
      // 自定义会话名：新消息不覆盖；titleCustom 随线程落盘（编辑首条消息也保留）
      const stRename = sandbox._vizPhiState('viz-smoke-v2-rename');
      cleanupKeys.push(sandbox.vizPhiStorageKey('viz-smoke-v2-rename'));
      stRename.threads = [{
        id: 't_r', title: '自定义会话名', titleCustom: true, at: 1, updatedAt: 1,
        messages: [{ role: 'user', id: 'm_1', text: '原始问题', at: 1 }], pending: false, abort: null,
      }];
      stRename.activeThreadId = 't_r';
      sandbox._vizPhiPushMessage(stRename, stRename.threads[0], { role: 'user', text: '第二条问题', at: 2 });
      if (stRename.threads[0].title !== '自定义会话名') throw new Error('自定义会话名被新消息覆盖');
      sandbox._vizPhiSaveState(stRename);
      const rawRename = JSON.parse(sandbox.localStorage.getItem(sandbox.vizPhiStorageKey('viz-smoke-v2-rename')) || '{}');
      if (!rawRename.threads || rawRename.threads[0].title !== '自定义会话名' || rawRename.threads[0].titleCustom !== true) {
        throw new Error('自定义会话名/titleCustom 未落盘');
      }
      // 线程上限 12：自动清最旧非当前会话，当前会话即使最旧也受保护
      const st2 = sandbox._vizPhiState('viz-smoke-v2-trim');
      cleanupKeys.push(sandbox.vizPhiStorageKey('viz-smoke-v2-trim'));
      st2.threads = [];
      for (let i = 0; i < 13; i++) {
        st2.threads.push({ id: 't' + i, title: 'T' + i, at: i, updatedAt: i, messages: [], pending: false, abort: null });
      }
      st2.activeThreadId = 't0';
      sandbox._vizPhiTrimThreads(st2);
      if (st2.threads.length !== 12) throw new Error('线程上限未生效：' + st2.threads.length);
      if (!st2.threads.some((x) => x.id === 't0')) throw new Error('trim 误删当前会话');
      if (st2.threads.some((x) => x.id === 't1')) throw new Error('trim 未删最旧非当前会话 t1');
      return true;
    });

    check('viz-phi：convKey 解析（provider → override/_vizConvKey→_vizOwner→vizId）与存储键编码', () => {
      const vizId = 'viz-smoke-conv';
      const html = '<html><body><div>conv test</div></body></html>';
      const card = sandbox.buildVizCard(html, vizId, { timestamp: 'ts-smoke', moduleKey: 'viz', convKey: 'slot-a' });
      if (!card.includes('data-viz-conv-key="slot-a"')) throw new Error('卡片 DOM 缺 data-viz-conv-key');
      if (sandbox._vizPhiConvKeyFor(vizId) !== 'slot-a') {
        throw new Error('owner.convKey 未解析：' + sandbox._vizPhiConvKeyFor(vizId));
      }
      // 同内容去重共用 vizId：_vizConvKey 保留首个归属，不被后来的槽位覆盖
      const card2 = sandbox.buildVizCard(html, vizId, { timestamp: 'ts-smoke', moduleKey: 'viz', convKey: 'slot-b' });
      if (!card2.includes('data-viz-conv-key="slot-b"')) throw new Error('卡片当前归属 convKey 属性不符');
      if (sandbox._vizPhiConvKeyFor(vizId) !== 'slot-a') {
        throw new Error('去重后 convKey 被后归属覆盖：' + sandbox._vizPhiConvKeyFor(vizId));
      }
      // 换图 override + storage key 编码
      const id2 = 'viz-smoke-conv-switch';
      sandbox.window.vizPhiSwitchViz(id2, { convKey: 'ck/with space' });
      if (sandbox._vizPhiConvKeyFor(id2) !== 'ck/with space') throw new Error('override 未生效');
      const encoded = 'phymathia_viz_phi_' + encodeURIComponent('ck/with space');
      if (sandbox.vizPhiStorageKey('ck/with space') !== encoded) throw new Error('storage key 编码不符');
      const prevProvider = sandbox.window.vizPhiConvKeyProvider;
      try {
        sandbox.window.vizPhiConvKeyProvider = () => 'provider-key';
        if (sandbox._vizPhiConvKeyFor(id2) !== 'provider-key') throw new Error('provider 优先级未压过 override');
        if (sandbox._vizPhiConvKeyFor(vizId) !== 'provider-key') throw new Error('provider 优先级未压过首个归属');
        sandbox.window.vizPhiConvKeyProvider = () => '';
        if (sandbox._vizPhiConvKeyFor(id2) !== 'ck/with space') throw new Error('provider 空串不应覆盖 override');
        if (sandbox._vizPhiConvKeyFor(vizId) !== 'slot-a') throw new Error('provider 丢失后 owner 链路失效');
      } finally {
        restoreWindowStub('vizPhiConvKeyProvider', prevProvider);
      }
      // 清 override → 无归属兜底 vizId
      sandbox.window.vizPhiSwitchViz(id2, { convKey: '' });
      if (sandbox._vizPhiConvKeyFor(id2) !== id2) throw new Error('无归属兜底应为 vizId');
      return true;
    });

    check('viz-phi：编辑计划（纯提问截断/改图回退/快照缺失拦截/error 不算成功改图）', () => {
      const mkThread = () => ({
        id: 't', messages: [
          { role: 'user', id: 'u1', text: '第一问', kind: 'qa' },
          { role: 'assistant', id: 'a1', text: '答一', kind: 'qa' },
          { role: 'user', id: 'u2', text: '第二问', kind: 'qa' },
          { role: 'assistant', id: 'a2', text: '答二', kind: 'qa' },
        ],
      });
      let p = sandbox.vizPhiEditPlan(mkThread(), 'u2');
      if (!p.ok || p.removeFrom !== 2 || p.rollbackFixMsgIds.length !== 0) {
        throw new Error('纯提问编辑计划不符：' + JSON.stringify(p));
      }
      if (sandbox.vizPhiEditPlan(mkThread(), 'a2').reason !== 'not-user') throw new Error('非用户消息应 not-user');
      if (sandbox.vizPhiEditPlan(mkThread(), 'nope').reason !== 'not-found') throw new Error('缺 id 应 not-found');
      // 被截断区间含成功改图但触发消息缺快照 → blocked
      const th = mkThread();
      th.messages.push({ role: 'user', id: 'u3', text: '把颜色改成蓝色', kind: 'qa' });
      th.messages.push({ role: 'assistant', id: 'a3', text: '已改好', kind: 'fix' });
      p = sandbox.vizPhiEditPlan(th, 'u3');
      if (p.ok || p.reason !== 'no-snapshot') throw new Error('快照缺失应拦截：' + JSON.stringify(p));
      // 快照补齐 → 回退触发消息 u3
      th.messages[4]._before = { kind: 'html', html: 'old' };
      p = sandbox.vizPhiEditPlan(th, 'u3');
      if (!p.ok || p.removeFrom !== 4 || p.rollbackFixMsgIds.join(',') !== 'u3') {
        throw new Error('改图编辑计划不符：' + JSON.stringify(p));
      }
      // 编辑更早的 u2：区间含 u3 改图，回退 u3（u2 自己不是改图）
      p = sandbox.vizPhiEditPlan(th, 'u2');
      if (!p.ok || p.removeFrom !== 2 || p.rollbackFixMsgIds.join(',') !== 'u3') {
        throw new Error('编辑更早消息应回退区间内改图：' + JSON.stringify(p));
      }
      // notice / error 不算成功改图
      const th2 = mkThread();
      th2.messages.push({ role: 'assistant', id: 'a3', text: '出错了', kind: 'error' });
      th2.messages.push({ role: 'assistant', id: 'a4', text: '提示', kind: 'notice' });
      p = sandbox.vizPhiEditPlan(th2, 'u2');
      if (!p.ok || p.rollbackFixMsgIds.length) throw new Error('error/notice 被当成改图：' + JSON.stringify(p));
      // 本条是改图指令（帮我修 kind:'fix'）缺快照 → 拦截
      const th3 = mkThread();
      th3.messages.push({ role: 'user', id: 'u3', text: '帮我修一下这些报错', kind: 'fix' });
      th3.messages.push({ role: 'assistant', id: 'a3', text: '提示', kind: 'notice' });
      p = sandbox.vizPhiEditPlan(th3, 'u3');
      if (p.ok || p.reason !== 'no-snapshot') throw new Error('改图用户消息缺快照未拦截');
      // 多次改图按时间顺序返回全部触发消息
      const th4 = {
        messages: [
          { role: 'user', id: 'u1', text: '改一', kind: 'qa', _before: { kind: 'html', html: 'h0' } },
          { role: 'assistant', id: 'a1', text: '已改好', kind: 'fix' },
          { role: 'user', id: 'u2', text: '改二', kind: 'qa', _before: { kind: 'html', html: 'h1' } },
          { role: 'assistant', id: 'a2', text: '已改好', kind: 'fix' },
        ],
      };
      p = sandbox.vizPhiEditPlan(th4, 'u1');
      if (!p.ok || p.rollbackFixMsgIds.join(',') !== 'u1,u2') {
        throw new Error('多次改图回退顺序不符：' + JSON.stringify(p));
      }
      return true;
    });

    check('viz-phi：同会话历史拼装（10 对 20k 预算/单条 4k/跳过提示错误/无孤立助手/当前提问排除/隔离）', () => {
      const th = {
        messages: [
          { role: 'user', id: 'u1', text: '问题一', at: 1 },
          { role: 'assistant', id: 'a1', text: 'a'.repeat(4100), kind: 'qa', at: 2 },
          { role: 'assistant', id: 'n1', text: '提示消息', kind: 'notice', at: 3 },
          { role: 'assistant', id: 'e1', text: '错误消息', kind: 'error', at: 4 },
          { role: 'assistant', id: 's1', text: '流式半截', kind: 'qa', streaming: true, at: 5 },
          { role: 'user', id: 'u2', text: '当前问题', at: 6 },
        ],
      };
      const hist = sandbox.vizPhiHistoryMessages(th);
      if (hist.length !== 2 || hist[0].role !== 'user' || hist[0].content !== '问题一') {
        throw new Error('历史节选不符：' + JSON.stringify(hist.map((m) => m.role + ':' + m.content.length)));
      }
      if (hist[1].role !== 'assistant' || hist[1].content.length !== 4001 || !hist[1].content.endsWith('…')) {
        throw new Error('助手单条未截 4000 字：' + hist[1].content.length);
      }
      const blob = JSON.stringify(hist);
      if (blob.includes('当前问题') || blob.includes('提示消息') || blob.includes('错误消息') || blob.includes('流式半截')) {
        throw new Error('历史混入了不该带的条目');
      }
      // 总预算 20k：11 对 ×2000 超限，从新到旧保留最近 10 对，最旧整轮丢弃且保持顺序
      const th2 = { messages: [] };
      for (let i = 0; i < 11; i++) {
        th2.messages.push({ role: 'user', id: 'q' + i, text: ('U' + i).padEnd(1000, 'x') });
        th2.messages.push({ role: 'assistant', id: 'r' + i, text: ('A' + i).padEnd(1000, 'y'), kind: 'qa' });
      }
      th2.messages.push({ role: 'user', id: 'cur', text: '当前提问' });
      const h2 = sandbox.vizPhiHistoryMessages(th2);
      if (h2.length !== 20) throw new Error('20k 预算保留条数不符：' + h2.length);
      if (h2[0].role !== 'user' || !h2[0].content.startsWith('U1')) throw new Error('最旧整轮未丢弃/顺序不符：' + h2[0].content.slice(0, 4));
      if (h2[19].role !== 'assistant' || !h2[19].content.startsWith('A10')) throw new Error('最新助手顺序不符');
      if (JSON.stringify(h2).includes('当前提问')) throw new Error('当前提问混入历史');
      // 截断点落在 assistant 上时丢掉孤立 assistant 开头
      const th3 = {
        messages: [
          { role: 'user', id: 'q0', text: 'q'.repeat(17001) },
          { role: 'assistant', id: 'a0', text: 'r'.repeat(5000), kind: 'qa' },
        ],
      };
      if (sandbox.vizPhiHistoryMessages(th3).length !== 0) {
        throw new Error('孤立 assistant 开头未丢弃');
      }
      // fix 标记 + beforeMessageId 排除当前提问 + 线程隔离
      const thFix = {
        messages: [
          { role: 'user', id: 'f1', text: '改图' },
          { role: 'assistant', id: 'fa1', text: '已改好', kind: 'fix' },
          { role: 'user', id: 'f2', text: '继续问' },
        ],
      };
      if (!sandbox._vizPhiHistoryHasFix(thFix)) throw new Error('含 fix 未识别');
      const hm = sandbox.vizPhiHistoryMessages(thFix, { beforeMessageId: 'f2' });
      if (hm.length !== 2 || hm[1].role !== 'assistant' || hm[1].content !== '已改好') {
        throw new Error('beforeMessageId 历史不符：' + JSON.stringify(hm));
      }
      if (sandbox.vizPhiHistoryMessages(thFix, { beforeMessageId: 'f1' }).length !== 0) {
        throw new Error('首条提问之前不应有历史');
      }
      const other = {
        messages: [
          { role: 'user', id: 'o1', text: '别的会话提问' },
          { role: 'assistant', id: 'oa1', text: '别的会话回答', kind: 'qa' },
        ],
      };
      const otherHist = JSON.stringify(sandbox.vizPhiHistoryMessages(other));
      if (otherHist.includes('改图') || otherHist.includes('已改好')) throw new Error('线程历史串了');
      return true;
    });

    check('viz-phi：模板卡答疑上下文（只发内容单与字段映射，不含模板样式/脚本）', () => {
      const spec = {
        schema_version: '1.0', template: 'oscillator-damped', title: '阻尼振动',
        parameters: [{ key: 'm', value: 1, min: 0.1, max: 10, unit: 'kg' }],
      };
      const fieldMap = [{ selector: '#speed', field: 'parameters[0].value', label: '速度' }];
      for (let i = 0; i < 20; i++) fieldMap.push({ selector: '#f' + i, field: 'parameters[' + i + ']', label: '参数' + i });
      const ctx = sandbox.vizPhiBuildSpecQaContext(spec, fieldMap, [
        { selector: '#speed', htmlSummary: '<input id="speed" data-vz-field="parameters[0].value">', text: '速度', tagName: 'INPUT' },
      ], '为什么滑块不动？', [{ width: 800, height: 600, source: 'auto' }]);
      for (const want of [
        '【当前可视化内容单（由内置模板渲染，不是整页 HTML）】',
        '"template": "oscillator-damped"',
        '【内容单字段映射（点选元素 → 字段）】',
        '#speed → parameters[0].value',
        '选择器: #speed',
        '【用户附上的截图】',
        '自动截图 800×600',
        '【用户问题】\n为什么滑块不动？',
      ]) {
        if (!ctx.includes(want)) throw new Error('模板上下文缺：' + want);
      }
      for (const bad of ['<style', '<script', 'vzFieldMap', '<!DOCTYPE', '<html']) {
        if (ctx.includes(bad)) throw new Error('模板上下文混入模板信息：' + bad);
      }
      // 无点选时字段映射最多前 16 条
      const ctx2 = sandbox.vizPhiBuildSpecQaContext({ title: 'x' }, fieldMap, [], '问题', []);
      const mapLines = ctx2.split('\n').filter((l) => l.startsWith('- '));
      if (mapLines.length !== 16) throw new Error('无点选字段映射条数不符：' + mapLines.length);
      return true;
    });

    check('viz-phi：普通卡答疑上下文（压缩/4.8 万上限/保重点截断/极端兜底）', () => {
      const compact = sandbox.vizPhiCompactHtml('<!-- hi --><div   id="a">\n\n  text  here </div>'
        + '<img src="data:image/png;base64,' + 'QUFB'.repeat(40) + '">');
      if (compact.includes('hi')) throw new Error('注释未删');
      if (compact.includes('\n\n') || compact.includes('  ') || !compact.includes('<div id="a">') || !compact.includes('text here </div>')) throw new Error('空白未压缩：' + compact);
      if (compact.includes('data:image/png;base64')) throw new Error('data URI 未占位');
      if (!/\[内联图片已省略 \d+ 字符\]/.test(compact)) throw new Error('缺内联图片占位说明');
      const small = '<html><body><p>hello</p></body></html>';
      const sres = sandbox.vizPhiQaSourceForModel(small, 48000);
      if (sres.truncated || sres.text !== small || sres.omitted) throw new Error('小页应原样返回');
      const style = '<style>:root{--accent:#123456;}' + '.x{color:red}'.repeat(2500) + '</style>';
      const script = '<script>var SCRIPT_KEEP = "ok"; /* ' + 's'.repeat(9000) + ' */</script>';
      const body = '<body>' + '<div>body filler</div>'.repeat(500) + script + '</body>';
      const big = '<html><head><title>测试页</title>' + style + '</head>' + body + '</html>';
      if (big.length <= 48000) throw new Error('测试夹具不够长：' + big.length);
      const res = sandbox.vizPhiQaSourceForModel(big, 48000);
      if (!res.truncated) throw new Error('大页应 truncated=true');
      if (res.text.length > 48000) throw new Error('大页输出超 48000：' + res.text.length);
      if (!res.text.includes('SCRIPT_KEEP') || !res.text.includes('</script>')) throw new Error('大页未完整保留 script');
      if (!res.text.includes('<title>测试页</title>') || !res.text.includes('源码过长，已按重点保留')) throw new Error('缺标题/保重点说明');
      if (!res.text.includes('--accent')) throw new Error('CSS 摘要未保留 :root 变量');
      if (!res.text.includes('样式表') || !res.text.includes('已省略')) throw new Error('缺样式表省略注明');
      if (!res.omitted.includes('样式表')) throw new Error('omitted 未列样式表：' + res.omitted);
      const tiny = sandbox.vizPhiQaSourceForModel(big, 200);
      if (!tiny.truncated) throw new Error('极端小上限应 truncated=true');
      if (tiny.text.length > 200) throw new Error('极端小上限输出超长：' + tiny.text.length);
      if (!tiny.text.includes('已省略')) throw new Error('极端小上限丢了末尾省略清单：' + JSON.stringify(tiny.text.slice(-60)));
      const ctx = sandbox.vizPhiBuildContext(big, [], '这是什么');
      if (!ctx.includes('【当前交互可视化源码（已按重点省略部分，见文末说明）】')) throw new Error('buildContext 截断节标题不符');
      return true;
    });

    check('viz-phi：会话化/编辑/换图/上下文契约（按钮/操作/导出/preview/convKey 传链/CSS）', () => {
      const viz = read('viz-phi.js');
      for (const needle of [
        'viz-phi-head-btns', 'viz-phi-sessions', 'title="会话"', 'title="新会话"',
        'viz-phi-thread-list', 'viz-phi-thread-rename', 'viz-phi-thread-rename-input',
        'viz-phi-thread-rename-ok', 'viz-phi-thread-rename-cancel', "ren.title = '重命名会话'",
        'vizPhiThreadRenameTitle', 'titleCustom', 'viz-phi-msg-bubble',
        'viz-phi-edit-bar', 'viz-phi-edit-cancel', 'viz-phi-source-hint',
        'viz-phi-msg-acts', "'编辑'", "'复制'", "'重新生成'", "del.title = '删除会话'",
        'window.vizPhiSwitchViz', 'window.vizPhiResetViz',
        'vizPhiEditPlan', 'vizPhiRollbackToBefore', 'vizPhiHistoryMessages',
        'vizPhiBuildSpecQaContext', 'vizPhiBuildContext', 'vizPhiQaSourceForModel',
        '历史问答可能针对改图前的页面；如有不一致，以当前页面源码/内容单为准',
        '源码过长已省略部分，建议点选元素或截图',
        '原截图已失效，请重新截图',
        '正在编辑', '丢弃后续 ',
      ]) {
        if (!viz.includes(needle)) throw new Error('viz-phi.js 缺契约片段：' + needle);
      }
      if (!/const VIZ_PHI_MAX_HTML\s*=\s*48000/.test(viz)) throw new Error('答疑源码上限未改 48000');
      const resetAt = viz.indexOf('window.vizPhiResetViz = function');
      const switchAt = viz.indexOf('window.vizPhiSwitchViz = function');
      if (resetAt < 0 || switchAt < 0) throw new Error('缺换图导出');
      const resetSrc = viz.slice(resetAt, switchAt);
      if (!resetSrc.includes('removeItem')) throw new Error('vizPhiResetViz 旧语义丢了清存储');
      const switchSrc = viz.slice(switchAt, switchAt + 900);
      if (switchSrc.includes('removeItem')) throw new Error('vizPhiSwitchViz 不该删存储');
      if (!switchSrc.includes('_vizPhiConvOverrides')) throw new Error('vizPhiSwitchViz 未切 convKey');
      const preview = read('viz-preview-phi.js');
      if (!preview.includes('vizPhiSwitchViz') || !preview.includes("vizPhiResetViz('viz_preview')")) {
        throw new Error('预览换图缺 switch/fallback reset');
      }
      if (!preview.includes('window.vizPhiConvKeyProvider') || !preview.includes('previewOwner.convKey')) {
        throw new Error('预览页缺 convKey provider/owner');
      }
      const render = read('render.js');
      for (const needle of [
        '_vizConvKey', 'data-viz-conv-key', "convKey: slotKey || ''",
        'overlay.dataset.convKey', 'convKey: String(_vizConvKey[vizId]',
      ]) {
        if (!render.includes(needle)) throw new Error('render.js 缺 convKey 传链：' + needle);
      }
      const openAt = render.indexOf('function openVizNewTab');
      const openEnd = render.indexOf('function _decodeMathEntities', openAt);
      const openSrc = render.slice(openAt, openEnd);
      if (!openSrc.includes('convKey: String')) throw new Error('openVizNewTab ownerInfo 缺 convKey');
      if (!openSrc.includes('owner: ownerInfo')) throw new Error('openVizNewTab 推送未带 ownerInfo');
      const build = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
      if (!build.includes("'viz-phi.js'") || !build.includes('previewEntries')) throw new Error('构建未登记 viz-phi/预览包');
      const css = fs.readFileSync('src/static/css/viz-phi.css', 'utf8');
      for (const sel of [
        '.viz-phi-head-btns', '.viz-phi-thread-list', '.viz-phi-thread-rename',
        '.viz-phi-thread-rename-input', '.viz-phi-thread-acts', '.viz-phi-msg-bubble',
        '.viz-phi-edit-bar',
        '.viz-phi-source-hint', '.viz-phi-msg-acts', '.viz-phi-msg:hover .viz-phi-msg-acts',
        '.viz-phi-edit-bar[hidden]', '.viz-phi-source-hint[hidden]',
      ]) {
        if (!css.includes(sel)) throw new Error('viz-phi.css 缺样式：' + sel);
      }
      // 操作钮改到气泡外侧：绝不能再绝对定位压在气泡上（2026-12-16 用户实报重叠）。
      const actsCss = css.slice(css.indexOf('.viz-phi-msg-acts {'), css.indexOf('.viz-phi-msg-act {'));
      if (actsCss.includes('position: absolute')) throw new Error('消息操作钮仍在绝对定位（会压住气泡）');
      if (!css.includes('.viz-phi-msg-bubble')) throw new Error('缺气泡节点样式');
      return true;
    });

    check('viz-phi：第 1 批隐患修复（可编辑视图占位符抽离还原/保留空白/fromHtml 精确写回/ACK/清错/分类中止）', () => {
      const b64 = 'data:image/png;base64,' + 'A'.repeat(120);
      const raw = '<!DOCTYPE html><html><body><pre>  keep  \n\n  indent</pre><script>const s = `line1\n  line2`;</script><img src="' + b64 + '"></body></html>';
      const prep = sandbox.vizPhiPrepareEditableHtml(raw);
      if (prep.tokens.length !== 1) throw new Error('应抽离 1 个内联资源');
      if (prep.view.includes(b64)) throw new Error('可编辑视图不应残留原 base64');
      if (!prep.view.includes('<pre>  keep  \n\n  indent</pre>')) throw new Error('pre 空白被破坏');
      if (!prep.view.includes('const s = `line1\n  line2`;')) throw new Error('script 模板字符串空白被破坏');
      const okRestore = sandbox.vizPhiRestoreInlineTokens(prep.view, prep.tokens, { prefix: prep.prefix });
      if (!okRestore.ok || okRestore.html !== raw) throw new Error('内联资源还原不一致');
      const missRestore = sandbox.vizPhiRestoreInlineTokens(prep.view.replace(prep.tokens[0].token, ''), prep.tokens, { prefix: prep.prefix });
      if (missRestore.ok || !missRestore.missing.length) throw new Error('缺失 token 应拦住');
      const allowDel = sandbox.vizPhiRestoreInlineTokens(prep.view.replace(prep.tokens[0].token, ''), prep.tokens, { prefix: prep.prefix, allowMissing: true });
      if (!allowDel.ok) throw new Error('明确删图时应允许缺失 token');
      const strayRestore = sandbox.vizPhiRestoreInlineTokens(prep.view + '__PM_INLINE_99__', prep.tokens, { prefix: prep.prefix });
      if (strayRestore.ok || !strayRestore.stray.length) throw new Error('残留未知占位符应拦住');

      // fromHtml 精确匹配：多块时只改对应块，对不上则拒绝
      const h1 = '<html><body><p>' + 'a'.repeat(120) + '</p></body></html>';
      const h2 = '<html><body><p>' + 'b'.repeat(120) + '</p></body></html>';
      const h3 = '<html><body><p>' + 'c'.repeat(120) + '</p></body></html>';
      const multi = '一\n```html\n' + h1 + '\n```\n二\n```html\n' + h2 + '\n```';
      const rep2 = sandbox.vizPhiReplaceHtmlBlock(multi, h3, h2);
      if (!rep2.includes('a'.repeat(120)) || !rep2.includes('c'.repeat(120)) || rep2.includes('b'.repeat(120))) {
        throw new Error('多块写回未精准替换第 2 块');
      }
      const repMiss = sandbox.vizPhiReplaceHtmlBlock(multi, h3, '<html><body><p>' + 'z'.repeat(120) + '</p></body></html>');
      if (repMiss !== '') throw new Error('多块且原文对不上时应拒绝写回');

      const viz = read('viz-phi.js');
      if (!viz.includes('_vizPhiClearErrors(st, true)')) throw new Error('写回成功后未按代次清空旧错误');
      if (!viz.includes('_vizPhiClassifyIntent(text, runSignal)')) throw new Error('分类调用未接 AbortSignal');
      const preview = read('viz-preview-phi.js');
      if (!preview.includes('_previewSendAndWaitAck')) throw new Error('预览页写回未接入 ACK 等待');
      return true;
    });

    check('viz-phi：第 2 批局部补丁协议（解析/唯一匹配/歧义拦截/整页回落判定）', () => {
      const base = '<!DOCTYPE html>\n<html>\n<body>\n<button id="a">旧文案</button>\n<p>重复行</p>\n<p>重复行</p>\n</body>\n</html>';
      const reply = '把按钮文案改成新文案\n<<<<<<< SEARCH\n<button id="a">旧文案</button>\n=======\n<button id="a">新文案</button>\n>>>>>>> REPLACE';
      const parsed = sandbox.vizPhiParseSearchReplaceBlocks(reply);
      if (!parsed.ok || parsed.blocks.length !== 1 || !parsed.summary.includes('按钮文案')) {
        throw new Error('补丁解析失败：' + JSON.stringify(parsed));
      }
      const applied = sandbox.vizPhiApplySearchReplace(base, parsed.blocks);
      if (!applied.ok || !applied.html.includes('新文案') || applied.html.includes('旧文案')) {
        throw new Error('补丁应用失败');
      }
      const amb = sandbox.vizPhiApplySearchReplace(base, [{ search: '<p>重复行</p>', replace: '<p>改</p>' }]);
      if (amb.ok || amb.reason !== 'ambiguous' || amb.count !== 2) {
        throw new Error('不唯一匹配未拦截：' + JSON.stringify(amb));
      }
      const miss = sandbox.vizPhiApplySearchReplace(base, [{ search: '<p>不存在</p>', replace: '<p>改</p>' }]);
      if (miss.ok || miss.reason !== 'not-found') throw new Error('未命中未拦截');
      if (!sandbox.vizPhiShouldUseFullRewrite('帮我重写整个页面', [], 'x'.repeat(3000))) {
        throw new Error('重构指令应走整页重写');
      }
      if (sandbox.vizPhiShouldUseFullRewrite('把按钮改成蓝色', [], 'x'.repeat(3000))) {
        throw new Error('普通局部修改应优先走补丁');
      }
      return true;
    });

    check('viz-phi：第 3 批改图历史与强问答正则优先', () => {
      if (sandbox.vizPhiIntent('帮我解释一下红色曲线的位置') !== 'qa') throw new Error('强问答词应压过祈使句与颜色词');
      if (sandbox.vizPhiIntent('请告诉我为什么这里不显示') !== 'qa') throw new Error('为什么+不显示应判答疑');
      if (sandbox.vizPhiIntent('让动画默认暂停') !== 'fix') throw new Error('新增改动词应命中 fix');
      const hist = sandbox.vizPhiFixHistoryMessages([
        { role: 'user', text: '这个峰是什么？' },
        { role: 'assistant', kind: 'qa', text: '这是共振峰' },
        { role: 'user', text: '改成红色' },
        { role: 'assistant', kind: 'fix', text: '已按你的要求改好，预览已刷新。' },
        { role: 'user', text: '把刚才说的共振峰标出来' },
      ]);
      if (hist.some((m) => m.content.includes('已按你的要求改好'))) throw new Error('改图历史应跳过改图套话');
      if (!hist.some((m) => m.content.includes('这是共振峰'))) throw new Error('改图历史应保留答疑结论');
      return true;
    });

    check('viz-phi：第 4 批防退化校验、diff 统计与重做/对比契约', () => {
      const prev = '<!DOCTYPE html><html><body>' + '<p>hello</p>\n'.repeat(200) + '<script>const x = 1;</script></body></html>';
      const badSyntax = '<!DOCTYPE html><html><body><script>const x = ;</script></body></html>';
      const r1 = sandbox.vizPhiValidateFixedHtml(prev, badSyntax, { instruction: '改一下' });
      if (r1.ok) throw new Error('经典 script 语法错应被拦下');
      const modHtml = '<!DOCTYPE html><html><body><script type="module">import x from "./a.js"; await Promise.resolve();</script>' + '<p>hello</p>\n'.repeat(200) + '</body></html>';
      const r2 = sandbox.vizPhiValidateFixedHtml(prev, modHtml, { instruction: '改一下' });
      if (!r2.ok) throw new Error('module script 不应误报语法错：' + JSON.stringify(r2));
      const shrunk = '<!DOCTYPE html><html><body><p>short</p></body></html>';
      const r3 = sandbox.vizPhiValidateFixedHtml(prev, shrunk, { instruction: '改颜色' });
      if (!r3.warnings.length) throw new Error('非简化意图的骤降应触发警告');
      const r4 = sandbox.vizPhiValidateFixedHtml(prev, shrunk, { instruction: '帮我简化页面只保留一段' });
      if (r4.warnings.length) throw new Error('明确简化意图不应误报骤降警告');
      const diff = sandbox.vizPhiDiffStats('a\nb\nc', 'a\nx\nc\nd');
      if (diff.added !== 2 || diff.removed !== 1) throw new Error('diff 统计不符：' + JSON.stringify(diff));
      const viz = read('viz-phi.js');
      for (const needle of ['_vizPhiRedo', 'redoStack', '_vizPhiToggleCompare', 'viz-phi-mode-btn', '_vizPhiArmPostFixCheck']) {
        if (!viz.includes(needle)) throw new Error('第 3-4 批缺契约：' + needle);
      }
      return true;
    });

  } finally {
    for (const key of cleanupKeys) {
      try { sandbox.localStorage.removeItem(key); } catch (e) { /* 清理失败不掩盖用例失败 */ }
    }
  }
}
