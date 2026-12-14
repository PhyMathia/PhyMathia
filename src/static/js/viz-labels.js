// ====== 交互可视化共享词表与说明块（2026-12-13，模板化第 2 步）======
// 契约：docs/交互可视化模板契约-2026-12-13.md 第 6 节。
//
// 所有模板只从这里取固定 UI 词，不各造同义词；图说四段的标题也在这里冻结。
// 运行时还需要一份词表（播放/暂停/重置、动能/势能等），由 shell 以 JSON 形式
// 嵌进 iframe：var VZ_WORDS = {...}。

const VIZ_FIGURE_TITLES = {
  what: '这张图在讲什么',
  how: '怎么看这张图',
  formula_link: '和公式的联系',
  quiz: '自测'
};

const VIZ_UI_WORDS = {
  params: '参数',
  readouts: '读数',
  formula: '公式',
  symbols: '符号与单位',
  terms: '术语',
  reset: '还原',
  replay: '重置',
  play: '播放',
  pause: '暂停',
  panZoomHint: '拖拽平移 · 滚轮缩放 · 双击还原',
  symbol: '符号',
  meaning: '含义',
  unit: '单位',
  // 振动模板的读数与画布角标（共享词表，模型只填参数与讲解）
  period: '周期',
  frequency: '频率',
  damping: '阻尼比',
  dampingState: '阻尼状态',
  oscHint: '播放/暂停动画 · 拖动参数看变化',
  energy: '机械能',
  initialEnergy: '初始机械能',
  kinetic: '当前动能',
  potential: '当前势能',
  totalEnergy: '当前机械能',
  smallAnglePeriod: '小角周期',
  underdamped: '欠阻尼',
  critical: '临界阻尼',
  overdamped: '过阻尼',
  undamped: '无阻尼',
  velocity: '速度',
  displacement: '位移',
  angle: '角位移',
  // P2（2026-12-14）：相位图与机构模板的固定词。
  phase: '相图',
  phaseHint: 'x–v 轨迹',
  mechHint: '播放/暂停动画 · 拖动参数看机构运动',
  transmissionRatio: '传动比',
  centerDistance: '中心距',
  drivenRpm: '从动轮转速',
  pitchSpeed: '节线速度',
  stroke: '行程',
  rodRatio: '连杆比',
  sliderMaxSpeed: '滑块最大速度',
  mechType: '机构类型',
  rockerSwing: '摇杆摆角'
};

// 图说四段：序号水印 + 图标块 + 顶部色线（外观），正文与 data-vz-field 一字不动——
// Φ 字段映射按 `.vz-figure .vz-block:nth-child(n) p/ol` 定位，装饰元素都塞在块内、不改选择器语义。
function _vizSpecFigureHtml(spec) {
  const fig = spec.figure || {};
  const how = (fig.how || []).map(function (x) { return '<li>' + _vizSpecEsc(x) + '</li>'; }).join('');
  return '<section class="vz-figure">'
    + '<div class="vz-block"><span class="vz-num">01</span>'
      + '<div class="vz-chead"><span class="vz-cicon">?</span><h2>' + VIZ_FIGURE_TITLES.what + '</h2></div>'
      + '<p data-vz-field="figure.what">' + _vizSpecEsc(fig.what) + '</p></div>'
    + '<div class="vz-block"><span class="vz-num">02</span>'
      + '<div class="vz-chead"><span class="vz-cicon">≡</span><h2>' + VIZ_FIGURE_TITLES.how + '</h2></div>'
      + '<ol data-vz-field="figure.how">' + how + '</ol></div>'
    + '<div class="vz-block"><span class="vz-num">03</span>'
      + '<div class="vz-chead"><span class="vz-cicon">Σ</span><h2>' + VIZ_FIGURE_TITLES.formula_link + '</h2></div>'
      + '<p data-vz-field="figure.formula_link">' + _vizSpecEsc(fig.formula_link) + '</p></div>'
    + '<div class="vz-block vz-quiz"><span class="vz-num">04</span>'
      + '<div class="vz-chead"><span class="vz-cicon">!</span><h2>' + VIZ_FIGURE_TITLES.quiz + '</h2></div>'
      + '<p data-vz-field="figure.quiz">' + _vizSpecEsc(fig.quiz) + '</p></div>'
    + '</section>';
}

function _vizSpecFormulaHtml(spec) {
  const list = spec.formula || [];
  if (!list.length) return '';
  const body = list.map(function (f, i) {
    const tex = String(f).replace(/^\$+|\$+$/g, '').trim();
    return '<div class="vz-formula" data-vz-field="formula[' + i + ']">$$' + _vizSpecEsc(tex) + '$$</div>';
  }).join('');
  return '<section class="vz-panel vz-formulas"><h2>' + VIZ_UI_WORDS.formula + '</h2>' + body + '</section>';
}

function _vizSpecSymbolsHtml(spec) {
  const list = spec.symbols || [];
  if (!list.length) return '';
  const rows = list.map(function (s, i) {
    const tex = String(s.tex || '').replace(/^\$+|\$+$/g, '').trim();
    return '<tr data-vz-field="symbols[' + i + ']"><td><span class="vz-tex">$' +
      _vizSpecEsc(tex) + '$</span></td><td>' +
      _vizSpecEsc(s.name) + '</td><td>' + _vizSpecEsc(s.unit || '') + '</td></tr>';
  }).join('');
  return '<section class="vz-panel vz-symbols"><h2>' + VIZ_UI_WORDS.symbols + '</h2><table><thead><tr><th>' +
    VIZ_UI_WORDS.symbol + '</th><th>' + VIZ_UI_WORDS.meaning + '</th><th>' + VIZ_UI_WORDS.unit +
    '</th></tr></thead><tbody>' + rows + '</tbody></table></section>';
}

function _vizSpecTermsHtml(spec) {
  const list = spec.terms || [];
  if (!list.length) return '';
  const rows = list.map(function (t, i) {
    return '<div class="vz-term" data-vz-field="terms[' + i + ']"><dt>' + _vizSpecEsc(t.term) +
      '</dt><dd>' + _vizSpecEsc(t.def) + '</dd></div>';
  }).join('');
  return '<section class="vz-panel vz-terms"><h2>' + VIZ_UI_WORDS.terms + '</h2><dl>' + rows + '</dl></section>';
}

function _vizSpecRefsHtml(spec) {
  return _vizSpecFormulaHtml(spec) + _vizSpecSymbolsHtml(spec) + _vizSpecTermsHtml(spec);
}

function _vizSpecControlsHtml(spec, tpl) {
  const auto = !!(tpl && tpl.autoControls);
  if (!auto && (!spec.parameters || !spec.parameters.length)) return '';
  return '<section class="vz-panel vz-controls-wrap"><h2>' + VIZ_UI_WORDS.params +
    '</h2><div id="vzControls" class="vz-controls"></div></section>';
}

// 模板自带的读数（振动模板的周期/能量）即使内容单没写 readouts 也要出面板。
function _vizSpecReadoutsHtml(spec, tpl) {
  const custom = spec.readouts && spec.readouts.length;
  if (!custom && !(tpl && tpl.hasBuiltinReadouts)) return '';
  return '<section class="vz-panel vz-readouts-wrap"><h2>' + VIZ_UI_WORDS.readouts +
    '</h2><div id="vzReadouts" class="vz-readouts"></div></section>';
}

function _vizSpecLegendHtml() {
  return '<div id="vzLegend" class="vz-legend"></div>';
}
