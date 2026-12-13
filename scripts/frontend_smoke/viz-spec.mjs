// 交互可视化内容单（2026-12-13，模板化第 1 步）：解析/校验/求值/渲染/开关。
// 纯同步用例；不换任何全局桩，接在 viz-phi / viz-preview-theme 之后执行。
import { check, sandbox, bundleChunk, fs } from './_runner.mjs';

const VALID_SPEC = {
  schema_version: 1,
  template: 'line',
  title: '阻尼振动位移曲线',
  figure: {
    what: '振幅按指数衰减，但振动周期基本不变。',
    how: ['拖动阻尼比 → 衰减变快或变慢。', '拖动初始振幅 → 整条曲线上下缩放。'],
    formula_link: 'x(t)=A e^{-γt} cos(ωt)，包络线就是 e^{-γt}。',
    quiz: '阻尼比变大时，包络线的半衰期变长还是变短？'
  },
  formula: ['x(t)=A e^{-\\gamma t}\\cos(\\omega t)'],
  symbols: [
    { tex: 'A', name: '初始振幅', unit: 'm' },
    { tex: '\\gamma', name: '阻尼系数', unit: 's^{-1}' }
  ],
  terms: [{ term: '包络线', def: '每个振动峰顶连成的衰减曲线。' }],
  parameters: [
    { id: 'A', label: '初始振幅 A', unit: 'm', min: 0.1, max: 2, step: 0.05, value: 1 },
    { id: 'gamma', label: '阻尼 γ', unit: 's^-1', min: 0, max: 1, step: 0.02, value: 0.2 }
  ],
  derived: [
    { id: 'omega', label: '角频率', unit: 'rad/s', expr: '2*pi', source: 'formula', digits: 3 }
  ],
  readouts: [
    { label: '初始振幅', unit: 'm', expr: 'A', source: 'parameter', digits: 2 },
    { label: '衰减时间常数', unit: 's', expr: '1/gamma', source: 'formula', digits: 3 }
  ],
  data: {
    series: [{
      label: 'x(t)',
      color: '#2f6fed',
      x: { label: 't', unit: 's', min: 0, max: 12, samples: 241 },
      y: { label: '位移', unit: 'm' },
      expr: 'A*exp(-gamma*x)*cos(omega*x)'
    }],
    annotations: [{ x: 0, y: 1, text: '释放点' }]
  }
};

const clone = (v) => JSON.parse(JSON.stringify(v));
const mutate = (fn) => { const s = clone(VALID_SPEC); fn(s); return s; };
const wrap = (spec) => '<viz-spec>\n' + JSON.stringify(spec) + '\n</viz-spec>';

// 第 2 步新增两模板的最小合法内容单（字段口径见契约 3.6 / 3.7）。
const OSC_SPEC = {
  schema_version: 1,
  template: 'oscillator',
  layout: 'focus',
  title: '弹簧振子：动能与势能来回交换',
  figure: {
    what: '质量块在平衡位置两侧往复运动，总机械能无阻尼时守恒。',
    how: ['点播放 → 看质量块来回运动。', '拖动阻尼比 ζ → 振幅逐渐衰减。'],
    formula_link: 'T=2π√(m/k)，E=½kA²。',
    quiz: '经过平衡位置时动能最大还是势能最大？'
  },
  model: { kind: 'spring', duration: 8 },
  parameters: [
    { id: 'm', label: '质量', unit: 'kg', min: 0.5, max: 3, step: 0.1, value: 1 },
    { id: 'k', label: '劲度系数', unit: 'N/m', min: 2, max: 10, step: 0.1, value: 4 },
    { id: 'x0', label: '初始位移', unit: 'm', min: -0.5, max: 0.5, step: 0.01, value: 0.3 }
  ]
};

const VECTOR_SPEC = {
  schema_version: 1,
  template: 'vector',
  layout: 'split',
  title: '速度分解：切向与法向',
  figure: {
    what: '速度矢量可以拆成切向与法向两个分量。',
    how: ['拖动方向角 θ → 两个箭头此消彼长。'],
    formula_link: 'v_t=v cosθ，v_n=v sinθ。',
    quiz: 'θ=45° 时哪个分量更大？'
  },
  parameters: [
    { id: 'v', label: '速率', unit: 'm/s', min: 1, max: 10, step: 0.1, value: 5 },
    { id: 'theta', label: '方向角', unit: '°', min: 0, max: 90, step: 1, value: 45 }
  ],
  readouts: [
    { label: '切向分量', unit: 'm/s', expr: 'v*cos(theta*pi/180)', source: 'formula', digits: 2 }
  ],
  data: {
    vectors: [
      { label: '速度 v', from: [0, 0], to: ['v*cos(theta*pi/180)', 'v*sin(theta*pi/180)'], color: '#2f6fed' },
      { label: '切向 v_t', from: [0, 0], to: ['v*cos(theta*pi/180)', 0], color: '#1f9d74', dashed: true }
    ],
    paths: [{ label: '轨道', points: [[0, 0], [2, 1], [4, 0]], closed: false }],
    annotations: [{ x: 1, y: 0, text: '圆心' }],
    guides: ['x', 'y', 'grid'],
    field: {
      x: { min: -1, max: 1, step: 0.5 },
      y: { min: -1, max: 1, step: 0.5 },
      expr: ['-y', 'x'],
      color: '#8a5cf6'
    }
  }
};

export function run() {
  check('viz-spec：合法内容单提取/校验/归一', () => {
    const ex = sandbox.vizSpecExtract(wrap(VALID_SPEC));
    if (!ex.ok || !ex.spec || ex.spec.title !== VALID_SPEC.title) throw new Error('提取失败: ' + ex.error);
    const v = sandbox.vizSpecValidate(ex.spec);
    if (!v.ok) throw new Error('合法内容单被拒: ' + v.errors.join('；'));
    const norm = sandbox.vizSpecNormalizeReply(wrap(VALID_SPEC));
    if (!norm.startsWith('<viz-spec>') || !norm.endsWith('</viz-spec>')) throw new Error('归一写法不对');
    return true;
  });

  check('viz-spec：围栏写法与缺失标签的容错', () => {
    const fenced = '<viz-spec>```json\n' + JSON.stringify(VALID_SPEC) + '\n```</viz-spec>';
    if (!sandbox.vizSpecExtract(fenced).ok) throw new Error('标签内 JSON 围栏未识别');
    const bareFence = '```viz-spec\n' + JSON.stringify(VALID_SPEC) + '\n```';
    if (!sandbox.vizSpecExtract(bareFence).ok) throw new Error('裸 viz-spec 围栏未识别');
    const none = sandbox.vizSpecExtract('没有内容单');
    if (none.ok || !none.error) throw new Error('无标签应失败并给原因');
    return true;
  });

  check('viz-spec：校验拦住版本/模板/图说/参数/表达式错误', () => {
    const bad = [
      mutate(s => { s.schema_version = 2; }),
      mutate(s => { s.template = 'not-a-template'; }),   // 未登记 → 回落旧 HTML
      mutate(s => { delete s.figure.what; }),
      mutate(s => { s.parameters[0].min = 3; s.parameters[0].value = 2; }),
      mutate(s => { s.data.series[0].expr = 'A*unknownVar(x)'; }),
      mutate(s => { s.readouts[0].source = 'guess'; }),
    ];
    bad.forEach((spec, i) => {
      const v = sandbox.vizSpecValidate(spec);
      if (v.ok) throw new Error('第 ' + (i + 1) + ' 个坏内容单未被拦住');
    });
    return true;
  });

  check('viz-spec：表达式只认白名单（不执行 JS）', () => {
    const ev = (expr, vars) => sandbox._vizSpecEvalExpr(expr, vars || {});
    if (ev('2+3*4^2') !== 50) throw new Error('四则/幂运算错误');
    if (ev('sqrt(9)+sin(pi/2)') !== 4) throw new Error('函数/常量错误');
    if (ev('m*v^2/2', { m: 2, v: 3 }) !== 9) throw new Error('变量代入错误');
    for (const expr of ['window.alert(1)', 'x=1', 'foo(1)', '1+']) {
      let threw = false;
      try { ev(expr, { x: 1 }); } catch (e) { threw = true; }
      if (!threw) throw new Error('应拒绝：' + expr);
    }
    return true;
  });

  check('viz-spec：渲染出卡片 HTML 且 JSON 做了脚本闭合转义', () => {
    const html = sandbox.vizSpecRenderHtml(VALID_SPEC);
    for (const anchor of ['<canvas id="vzCanvas"', 'id="vzControls"', 'id="vzReadouts"', '--vz-accent', 'data-vz-skin="', '函数与数据曲线']) {
      if (!html.includes(anchor)) throw new Error('渲染缺 ' + anchor);
    }
    const xss = clone(VALID_SPEC);
    xss.figure.what = '越界 </script><script>alert(1)</script>';
    xss.figure.how = ['<img src=x onerror=alert(1)>'];
    const safe = sandbox.vizSpecRenderHtml(xss);
    if (!safe.includes('\\u003c/script\\u003e')) throw new Error('JSON 里的 </script> 没转义');
    if (/<img src=x onerror=/.test(safe)) throw new Error('图说文本未转义');
    return true;
  });

  check('viz-spec：坏内容单出错误卡而不是抛出', () => {
    const card = sandbox.vizSpecCardHtml('<viz-spec>{"schema_version":1}</viz-spec>');
    if (card.ok) throw new Error('坏内容单不应判成功');
    if (!card.html.includes('可视化内容单格式有误')) throw new Error('缺错误卡标题');
    return true;
  });

  check('viz-spec：坏块剥离只删坏的、保留好的', () => {
    const good = wrap(VALID_SPEC);
    const bad = '<viz-spec>{"schema_version":1,"template":"nope"}</viz-spec>';
    const out = sandbox.vizSpecStripInvalid('前文\n' + bad + '\n中间\n' + good + '\n后文');
    if (out.includes('"template":"nope"')) throw new Error('坏块没删');
    if (!out.includes(good.slice(0, 20))) throw new Error('好块被误删');
    return true;
  });

  check('viz-spec：parseXmlSections 认出顶层 viz-spec', () => {
    const text = '<physics>物理</physics>\n<viz-spec attr="1">\n' + JSON.stringify(VALID_SPEC) + '\n</viz-spec>\n<extend>延伸</extend>';
    const sections = sandbox.parseXmlSections(text);
    if (!sections['viz-spec'] || !sections['viz-spec'].startsWith('{')) throw new Error('viz-spec 分节缺失');
    if (sections.physics !== '物理' || sections.extend !== '延伸') throw new Error('其它分节被破坏');
    return true;
  });

  check('viz-spec：分节 inner 判定前补回标签（否则会多跑 HTML 补生成）', () => {
    const sections = sandbox.parseXmlSections('<viz-spec>' + JSON.stringify(VALID_SPEC) + '</viz-spec>');
    if (sandbox._hasVisualizationHtml(sections['viz-spec'])) {
      throw new Error('裸 inner 不应直接判过（调用方必须补标签）');
    }
    const wrapped = sandbox._vizSpecSectionHtml(sections);
    if (!sandbox.vizSpecHas(wrapped)) throw new Error('补标签后应判为合法');
    if (!sandbox._hasVisualizationHtml(wrapped)) throw new Error('_hasVisualizationHtml 未认内容单');
    return true;
  });

  check('viz-spec：补生成入口与工作流幂等闸都补回标签（源码契约）', () => {
    const cf = fs.readFileSync('src/static/js/chat-features.js', 'utf8');
    if (!cf.includes('_vizSpecSectionHtml(sections)')) throw new Error('补生成入口没走补标签助手');
    if ((cf.match(/_vizSpecSectionHtml\(sections\)/g) || []).length < 2) {
      throw new Error('前台与后台补生成必须共用同一判定');
    }
    const gi = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
    if (!gi.includes("vizSpecHas('<viz-spec>\\n' + specInner")) {
      throw new Error('工作流 viz 幂等闸没把 inner 补成整段');
    }
    return true;
  });

  check('viz-spec：工作流收口先认内容单、坏单交回 HTML 通道', () => {
    const ok = sandbox._normalizeWorkflowVizContent('说明文字\n' + wrap(VALID_SPEC));
    if (!ok.startsWith('<viz-spec>')) throw new Error('工作流未接受内容单');
    if (sandbox._normalizeWorkflowVizContent('<viz-spec>{"schema_version":1}</viz-spec>') !== '') {
      throw new Error('坏内容单应返回空串以便重试/兜底');
    }
    return true;
  });

  check('viz-spec：开关默认关、写入后开、可关回', () => {
    sandbox.localStorage.removeItem('phymathia_viz_spec');
    if (sandbox.vizSpecEnabled()) throw new Error('缺键应默认关');
    sandbox.setVizSpecEnabled(true);
    if (!sandbox.vizSpecEnabled()) throw new Error('写入后未打开');
    sandbox.setVizSpecEnabled(false);
    if (sandbox.vizSpecEnabled()) throw new Error('关闭后仍开着');
    return true;
  });

  check('viz-spec：三种模板都过校验，未知模板仍回落', () => {
    [['line', VALID_SPEC], ['oscillator', OSC_SPEC], ['vector', VECTOR_SPEC]].forEach(([name, spec]) => {
      const v = sandbox.vizSpecValidate(spec);
      if (!v.ok) throw new Error(name + ' 合法单被拒：' + v.errors.join('；'));
    });
    const bad = clone(VECTOR_SPEC);
    bad.template = 'heatmap';
    if (sandbox.vizSpecValidate(bad).ok) throw new Error('未知模板未被拒');
    return true;
  });

  check('viz-spec：layout 只认 focus / split / stack', () => {
    ['focus', 'split', 'stack'].forEach((layout) => {
      const s = clone(VALID_SPEC);
      s.layout = layout;
      const v = sandbox.vizSpecValidate(s);
      if (!v.ok) throw new Error(layout + ' 被拒：' + v.errors.join('；'));
      if (!sandbox.vizSpecRenderHtml(s).includes('vz-layout-' + layout)) {
        throw new Error('渲染缺布局类 vz-layout-' + layout);
      }
    });
    const bad = clone(VALID_SPEC);
    bad.layout = 'wide';
    if (sandbox.vizSpecValidate(bad).ok) throw new Error('非法 layout 未被拒');
    return true;
  });

  check('viz-spec：oscillator 参数 id 受内置模型约束，动画控件由模板出', () => {
    const html = sandbox.vizSpecRenderHtml(OSC_SPEC);
    for (const anchor of [
      'class="vz-stage vz-chartbox vz-stage-osc"', 'id="vzPlay"', 'id="vzReset"',
      'vz-layout-focus', 'data-vz-skin="', '--vz-series-2', '弹簧振子：动能与势能来回交换'
    ]) {
      if (!html.includes(anchor)) throw new Error('振动模板缺 ' + anchor);
    }
    if (html.includes('id="vzTip"')) throw new Error('振动模板不应带 hover 坐标提示');
    const bad = clone(OSC_SPEC);
    bad.parameters[0].id = 'mass';
    if (sandbox.vizSpecValidate(bad).ok) throw new Error('未登记的参数 id 未被拒');
    const noModel = clone(OSC_SPEC);
    delete noModel.model;
    if (sandbox.vizSpecValidate(noModel).ok) throw new Error('缺 model 未被拒');
    return true;
  });

  check('viz-spec：vector 渲染矢量/路径/场，坏表达式与超密网格被拒', () => {
    const html = sandbox.vizSpecRenderHtml(VECTOR_SPEC);
    for (const anchor of ['vz-stage-vec', 'id="vzTip"', 'vz-layout-split', 'data-vz-skin="', '速度分解']) {
      if (!html.includes(anchor)) throw new Error('矢量模板缺 ' + anchor);
    }
    const badExpr = clone(VECTOR_SPEC);
    badExpr.data.vectors[0].to = ['v*notAVar', 0];
    if (sandbox.vizSpecValidate(badExpr).ok) throw new Error('非法矢量表达式未被拒');
    const dense = clone(VECTOR_SPEC);
    dense.data.field.x = { min: -1, max: 1, step: 0.01 };
    dense.data.field.y = { min: -1, max: 1, step: 0.01 };
    if (sandbox.vizSpecValidate(dense).ok) throw new Error('超密场网格未被拒');
    const noVectors = clone(VECTOR_SPEC);
    noVectors.data.vectors = [];
    if (sandbox.vizSpecValidate(noVectors).ok) throw new Error('空 vectors 未被拒');
    return true;
  });

  check('viz-spec：五套风格家族 × 明暗 token 与 data-vz-skin 取值', () => {
    const css = sandbox.vizThemeCss();
    for (const skin of ['aurora', 'blueprint', 'inkstone', 'neon', 'candy']) {
      if (!css.includes('html[data-vz-skin="' + skin + '"]')) throw new Error('缺家族 token：' + skin);
      if (skin === 'aurora') {
        // aurora 是默认族：深色走基础 dark 块，不为它单列重复 token。
        if (!css.includes('html[data-theme="dark"]{')) throw new Error('缺深色基础 token');
      } else if (!css.includes('html[data-theme="dark"][data-vz-skin="' + skin + '"]')) {
        throw new Error('缺深色家族 token：' + skin);
      }
    }
    sandbox.localStorage.setItem('phymathia_style_family', 'neon');
    const attrs = sandbox.vizThemeAttrs();
    if (attrs.skin !== 'neon') throw new Error('vizThemeAttrs 未跟随家族键：' + attrs.skin);
    sandbox.localStorage.removeItem('phymathia_style_family');
    if (sandbox.vizThemeAttrs().skin !== 'aurora') throw new Error('缺键应回落 aurora');
    return true;
  });

  check('viz-spec：提示词里的示例单自身能过校验', () => {
    // 示例是模型最先照抄的模板：变量不在参数/派生表里会当场被判坏单，必须由测试守住。
    const src = fs.readFileSync(new URL('../../src/static/js/graph-workflow-prompt.js', import.meta.url), 'utf8');
    const m = src.match(/'<viz-spec>(\{[\s\S]*?\})<\/viz-spec>/);
    if (!m) throw new Error('找不到节点提示词里的内容单示例');
    const spec = JSON.parse(m[1]);
    // 示例只列公共字段；按 line 必填项补一条最简 data 再跑校验。
    spec.data = { series: [{ label: 'x', x: { min: 0, max: 1 }, expr: 'x' }] };
    const v = sandbox.vizSpecValidate(spec);
    if (!v.ok) throw new Error('提示词示例不合法：' + v.errors.join('；'));
    return true;
  });

  check('viz-spec：第 3 步自动修复——夹越界值、补单位、去重复读数/符号/术语', () => {
    const s = clone(OSC_SPEC);
    s.formula = ['$T=2\\pi\\sqrt{m/k}$'];
    s.parameters = [
      { id: 'm', label: '质量', unit: '', min: -1, max: 5, step: 0.1, value: 10 },
      { id: 'k', label: '劲度系数', unit: '', min: 0.5, max: 20, step: 0.1, value: 4 },
      { id: 'zeta', label: '阻尼比', unit: '', min: 0, max: 5, step: 0.02, value: 3 },
    ];
    s.symbols = [{ tex: 'm', name: '质量', unit: 'kg' }, { tex: 'm', name: '重复', unit: 'kg' }];
    s.terms = [{ term: '阻尼', def: 'a' }, { term: '阻尼', def: 'b' }];
    s.readouts = [
      { label: '周期', unit: 's', expr: '2*pi*sqrt(m/k)', source: 'formula' },
      { label: '当前动能', unit: 'J', expr: '0', source: 'formula' },
    ];
    const check = sandbox.vizSpecCheck(s);
    if (!check.ok) throw new Error('可修复单仍被拒：' + check.errors.join('；'));
    const byId = {};
    check.spec.parameters.forEach((p) => { byId[p.id] = p; });
    if (byId.m.unit !== 'kg' || byId.m.min < 0 || byId.m.value !== 5) throw new Error('m 未夹紧/补单位');
    if (byId.k.unit !== 'N/m') throw new Error('k 未补单位');
    if (byId.zeta.value !== 2 || byId.zeta.max !== 2) throw new Error('zeta 未夹到物理范围');
    if (check.spec.formula[0] !== 'T=2\\pi\\sqrt{m/k}') throw new Error('formula 的 $ 没去掉');
    if (check.spec.readouts.length !== 0) throw new Error('模板自带读数没删重复项');
    if (check.spec.symbols.length !== 1 || check.spec.terms.length !== 1) throw new Error('符号/术语没去重');
    if (!check.changes.length) throw new Error('修复记录为空');
    const card = sandbox.vizSpecCardHtml(wrap(s));
    if (!card.ok || !card.html.includes('已自动校正')) throw new Error('卡片没走修复路径/没显示校正说明');
    return true;
  });

  check('viz-spec：共享横轴 x 提到 data.x / 只写首条时自动补齐（真机回归 2026-12-13）', () => {
    const makeTwoSeries = () => {
      const s = clone(VALID_SPEC);
      const second = clone(s.data.series[0]);
      second.label = 'v(t)';
      second.expr = '-A*exp(-gamma*x)*sin(omega*x)';
      s.data.series.push(second);
      return s;
    };
    // 真机现场：模型把横轴提到 data.x，两条 series 都没写 x
    const hoisted = makeTwoSeries();
    const shared = hoisted.data.series[0].x;
    delete hoisted.data.series[0].x;
    delete hoisted.data.series[1].x;
    hoisted.data.x = clone(shared);
    const v = sandbox.vizSpecCheck(hoisted);
    if (!v.ok) throw new Error('data.x 共享横轴未补齐：' + v.errors.join('；'));
    if (!v.spec.data.series.every((s) => s.x && s.x.min === shared.min && s.x.max === shared.max)) {
      throw new Error('补出来的 x 与原共享横轴不一致');
    }
    if (!v.changes.some((c) => c.includes('已补共享横轴'))) throw new Error('修复记录缺共享横轴说明');
    if (!sandbox.vizSpecRenderHtml(hoisted).includes('vz-chartbox')) throw new Error('补齐后未渲染成线图');
    // 只写在第一条 series 上时，也应向后补齐
    const sibling = makeTwoSeries();
    delete sibling.data.series[1].x;
    if (!sandbox.vizSpecCheck(sibling).ok) throw new Error('首条曲线 x 未向后补齐');
    // 来源 x 本身无效时不乱补（仍交给严格校验报错）
    const bad = makeTwoSeries();
    bad.data.x = { min: 5, max: 5 };
    delete bad.data.series[0].x;
    delete bad.data.series[1].x;
    if (sandbox.vizSpecCheck(bad).ok) throw new Error('越界共享横轴不应被补成合法单');
    return true;
  });

  check('viz-spec：第 3 步一致性——单位与物理量不匹配会被拦住', () => {
    const s = clone(VALID_SPEC);
    s.parameters.push({ id: 'len', label: '长度', unit: 'kg', min: 1, max: 2, step: 0.1, value: 1 });
    const check = sandbox.vizSpecCheck(s);
    if (check.ok) throw new Error('单位矛盾未被拦住');
    if (!check.errors.some((e) => e.includes('单位与物理量不匹配'))) {
      throw new Error('错误信息不明确：' + check.errors.join('；'));
    }
    // 明确写错单位时不自动改（与“缺单位自动补”区分），避免静默改掉用户语义。
    if (check.spec.parameters.find((p) => p.id === 'len').unit !== 'kg') throw new Error('明确错误的单位被静默改掉');
    return true;
  });

  check('viz-spec：第 3 步归一写回修复后的单', () => {
    const s = clone(OSC_SPEC);
    s.parameters[2].unit = '';
    s.formula = ['$x=1$'];
    const norm = sandbox.vizSpecNormalizeReply(wrap(s));
    if (!norm) throw new Error('可修复单归一失败');
    if (norm.includes('$x=1$')) throw new Error('归一没写回去掉的 $');
    const reparsed = JSON.parse(norm.replace(/^<viz-spec>\s*/, '').replace(/\s*<\/viz-spec>$/, ''));
    if (reparsed.parameters[2].unit !== 'm') throw new Error('归一没写回补上的单位');
    return true;
  });

  check('viz-spec：卡片埋内容单来源/字段映射/模板版本，振动模板自挂校验桥', () => {
    const html = sandbox.vizSpecRenderHtml(OSC_SPEC);
    for (const anchor of [
      'id="vzSpecSource"', 'id="vzFieldMap"', 'data-vz-template-version="1"',
      'data-vz-field="title"', '"parameters.m.value"',
      '__PHYMATHIA_VIZ__', "spring-mass", 'vz-selfcheck',
    ]) {
      if (!html.includes(anchor)) throw new Error('模板卡缺 ' + anchor);
    }
    const map = sandbox.vizSpecFieldMap(OSC_SPEC);
    if (!map.some((e) => e.field === 'parameters.m.value' && e.selector.includes('parameters.m.value'))) {
      throw new Error('字段映射缺 parameters.m.value');
    }
    return true;
  });

  check('viz-spec：导出契约——模板页零外链、主题 CSS 自带', () => {
    const html = sandbox.vizSpecRenderHtml(VALID_SPEC);
    if (/<link\b|<script[^>]+src=/i.test(html)) throw new Error('模板页引用了外部资源');
    if (!html.includes('--vz-bg:') || !html.includes('--vz-series-1')) throw new Error('主题 token 没内联');
    if (html.includes('http://') || html.includes('https://')) throw new Error('模板页含外部 URL');
    return true;
  });

  check('viz-spec：9 张黄金样例全过校验且无提醒', () => {
    const dir = 'scripts/viz_spec_golden';
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    if (files.length !== 9) throw new Error('黄金样例应有 9 张，实际 ' + files.length);
    files.forEach((f) => {
      const spec = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8'));
      const check = sandbox.vizSpecCheck(spec);
      if (!check.ok) throw new Error(f + ' 不合法：' + check.errors.join('；'));
      if (check.warnings.length) throw new Error(f + ' 有提醒：' + check.warnings.join('；'));
      if (check.changes.length) throw new Error(f + ' 需要自动修复：' + check.changes.join('；'));
    });
    return true;
  });

  check('viz-phi：内容单级改图只替换对应块，外观级请求分流', () => {
    const a = clone(VALID_SPEC);
    const b = clone(OSC_SPEC);
    const content = '前文\n<viz-spec>\n' + JSON.stringify(a) + '\n</viz-spec>\n中间\n<viz-spec>\n' +
      JSON.stringify(b) + '\n</viz-spec>\n后文';
    const b2 = clone(b);
    b2.title = '改过的标题';
    const next = sandbox.vizPhiReplaceSpecBlock(content, b, JSON.stringify(b2), '');
    if (!next) throw new Error('没找到对应内容单');
    // Φ 链路传的是对象，不是字符串；两种入参都必须写回完整 JSON（别写 [object Object]）。
    const nextObject = sandbox.vizPhiReplaceSpecBlock(content, b, b2, '');
    if (!nextObject || nextObject.includes('[object Object]') || !nextObject.includes('改过的标题')) {
      throw new Error('对象入参没有写成 JSON');
    }
    if (!next.includes('改过的标题')) throw new Error('目标块没替换');
    if (!next.includes(JSON.stringify(a))) throw new Error('非目标块被误改');
    if (next.includes(JSON.stringify(b))) throw new Error('旧目标块还在');
    if (!sandbox.vizPhiLooksAppearanceOnly('把字体调大一点')) throw new Error('外观级请求没分流');
    if (sandbox.vizPhiLooksAppearanceOnly('把质量改成 2 kg')) throw new Error('内容级请求被误判为外观级');
    const parsed = sandbox.vizPhiExtractSpecReply('```json\n' + JSON.stringify(a) + '\n```');
    if (!parsed.ok || parsed.spec.title !== a.title) throw new Error('内容单回复解析失败');
    const html = sandbox.vizSpecRenderHtml(a);
    if (!sandbox.vizPhiSpecFromHtml(html)) throw new Error('从卡片 HTML 恢复内容单失败');
    const map = sandbox.vizPhiFieldMapFromHtml(html);
    if (!map.length) throw new Error('从卡片 HTML 恢复字段映射失败');
    const mapB = sandbox.vizSpecFieldMap(b);
    const ctx = sandbox.vizPhiBuildSpecFixContext(b, [], '把质量改成 2', mapB);
    for (const anchor of ['【当前可视化内容单', 'parameters.m.value', '返回要求']) {
      if (!ctx.includes(anchor)) throw new Error('改内容单上下文缺 ' + anchor);
    }
    if (!sandbox.vizPhiWriteBackErrorText('no-spec-block').includes('内容单')) {
      throw new Error('no-spec-block 人话缺失');
    }
    return true;
  });

  check('viz-spec：失败诊断能说清是哪一步坏了', () => {
    const badJson = sandbox.vizSpecDiagnoseReply('<viz-spec>{"schema_version":1,"template":"line"</viz-spec>');
    if (badJson.ok || badJson.stage !== 'extract' || !/JSON/.test(badJson.error)) {
      throw new Error('坏 JSON 应停在 extract 并带 JSON 错误：' + JSON.stringify(badJson));
    }
    const badSpec = sandbox.vizSpecDiagnoseReply(wrap({ schema_version: 1, template: 'line', title: '只给了标题' }));
    if (badSpec.ok || badSpec.stage !== 'check' || !badSpec.errors.length) {
      throw new Error('缺字段应停在 check 并给字段级错误：' + JSON.stringify(badSpec));
    }
    const good = sandbox.vizSpecDiagnoseReply(wrap(VALID_SPEC));
    if (!good.ok || good.stage !== 'ok') throw new Error('合法内容单被诊断成失败：' + JSON.stringify(good));
    return true;
  });

  check('viz-spec：失败记录落 localStorage，可更新回退结果/导出/清空', () => {
    sandbox.vizSpecClearErrors();
    const bad = '<viz-spec>{"schema_version":1,"template":"line"</viz-spec>';
    const id = sandbox.vizSpecRecordFailure(bad, {
      path: 'smoke', nodeId: 'node-smoke', nodeLabel: '测试节点',
      model: { provider: 'p', model: 'm', label: 'M' },
      role: 'agent', thinking: 'high', switchOn: true, background: false,
    }, { report: false });
    if (!id) throw new Error('失败记录没有返回 id');
    let list = sandbox.vizSpecListErrors();
    if (list.length !== 1 || list[0].id !== id) throw new Error('记录没落盘：' + JSON.stringify(list));
    if (list[0].stage !== 'extract' || list[0].model !== 'p/m' || list[0].thinking !== 'high') {
      throw new Error('记录字段不完整：' + JSON.stringify(list[0]));
    }
    if (!String(list[0].raw).includes('schema_version')) throw new Error('没保留原始回复');
    const ok = sandbox.vizSpecUpdateRecord(id, {
      fallback: { attempted: true, ok: false, directHtml: false, durationMs: 1234, htmlChars: 0, attempts: 1, error: '重试失败' },
    }, { report: false });
    if (!ok) throw new Error('回退结果更新失败');
    list = sandbox.vizSpecListErrors();
    if (!list[0].fallback || list[0].fallback.ok !== false || list[0].fallback.durationMs !== 1234) {
      throw new Error('回退结果没写回：' + JSON.stringify(list[0].fallback));
    }
    const report = sandbox.vizSpecErrorReportText();
    for (const anchor of ['node-smoke', '测试节点', 'JSON', '重试失败', '没找到/解析不了内容单', 'p/m']) {
      if (!report.includes(anchor)) throw new Error('诊断文本缺 ' + anchor);
    }
    const settingsHtml = sandbox._settingsPageViz();
    if (!settingsHtml.includes('复制诊断信息') || !settingsHtml.includes('settingsCopyVizSpecErrors()')) {
      throw new Error('设置页没出现失败诊断按钮');
    }
    sandbox.vizSpecClearErrors();
    if (sandbox.vizSpecListErrors().length) throw new Error('清空后还有记录');
    return true;
  });

  check('viz-spec：失败摘要会 POST /api/log（payload 形状）', () => {
    const prev = sandbox.fetch;
    let captured = null;
    sandbox.fetch = (url, opts) => {
      captured = { url: url, body: JSON.parse(opts.body) };
      return { catch() {} };
    };
    try {
      sandbox.vizSpecClearErrors();
      sandbox.vizSpecRecordFailure('<viz-spec>{bad</viz-spec>', {
        nodeId: 'n-log', model: { provider: 'p', model: 'm' }, role: 'agent', switchOn: true,
      }, { report: true });
      if (!captured || captured.url !== '/api/log') throw new Error('没发 /api/log');
      if (captured.body.kind !== 'viz-spec-fail') throw new Error('kind 不对: ' + JSON.stringify(captured.body));
      if (!captured.body.msg || !String(captured.body.src).includes('node=n-log')) {
        throw new Error('payload 缺 msg/src: ' + JSON.stringify(captured.body));
      }
      if (!String(captured.body.stack).includes('schema_version') && !String(captured.body.stack).includes('bad')) {
        throw new Error('payload 没带原始回复: ' + JSON.stringify(captured.body));
      }
    } finally {
      if (prev === undefined) delete sandbox.fetch; else sandbox.fetch = prev;
      sandbox.vizSpecClearErrors();
    }
    return true;
  });

  check('viz-spec：查看器/单文件 bundle 也载内容单渲染链', () => {
    const bv = fs.readFileSync('scripts/build_viewer.mjs', 'utf8');
    if (!bv.includes("'viz-spec.js'")) throw new Error('查看器 bundle 没载 viz-spec.js');
    const rj = fs.readFileSync('src/static/js/render.js', 'utf8');
    if (!rj.includes('vizSpecCardHtml') || !rj.includes('vizSpecRegisterCard')) {
      throw new Error('render.js 没接内容单卡片/登记');
    }
    return true;
  });

  check('viz-phi：预览页 bundle 也载内容单渲染链', () => {
    const bf = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
    if (!bf.includes("'viz-spec.js', 'viz-phi.js'")) throw new Error('预览 bundle 没载 viz-spec.js');
    const pv = fs.readFileSync('src/static/js/viz-preview-phi.js', 'utf8');
    if (!pv.includes('vizPhiWriteBackSpec') || !pv.includes('vizSpecRenderHtml(toSpec)')) {
      throw new Error('预览页没接内容单重渲染/写回');
    }
    return true;
  });

  check('viz-spec：构建顺序在 render.js 之前（主包）', () => {
    bundleChunk(['viz-spec.js', 'render.js']);
    return true;
  });
}
