// ====== 交互可视化内容单（viz-spec v1，2026-12-13）======
// 契约：docs/交互可视化模板契约-2026-12-13.md
//
// 分工：
//   - 模型只输出 <viz-spec> JSON（标题/公式/参数/数据/图说四段）；
//   - 本地模板负责布局、坐标轴、滑块、主题、读数与校验口；
//   - 旧 <viz>```html 完整页面不经过本文件，原样走 render.js 的 iframe 卡。
//
// 开关 phymathia_viz_spec（默认关）只影响「提示词要不要内容单」，不影响渲染：
// 关掉开关后，已经生成的内容单仍能正常显示，避免历史消息变白。

const VIZ_SPEC_SCHEMA_VERSION = 1;
const VIZ_SPEC_STORAGE_KEY = 'phymathia_viz_spec';
const VIZ_SPEC_MAX_JSON = 30000;
const VIZ_SPEC_MAX_SERIES = 6;
const VIZ_SPEC_MAX_POINTS = 2000;
// 读数/派生值的来源词表：模板只认这几个词，避免每个模型各写各的。
const VIZ_SPEC_SOURCES = ['formula', 'parameter', 'data', 'given', 'text'];
// 第 1 步只实现 line（函数与数据曲线）；oscillator / vector 在契约里是黄金样例，
// 第 2 步落地后再往这里登记，未登记的模板一律按「未实现」拒绝并回退旧 HTML。
const VIZ_SPEC_TEMPLATES = {
  line: { label: '函数与数据曲线', status: 'ready' }
};

function vizSpecEnabled() {
  try {
    // config.js 的键名是唯一事实源；本文件单独在冒烟沙箱里跑时退回同值字面量。
    const key = (typeof STORAGE_KEY_VIZ_SPEC === 'string')
      ? STORAGE_KEY_VIZ_SPEC
      : ((typeof VIZ_SPEC_STORAGE_KEY === 'string') ? VIZ_SPEC_STORAGE_KEY : 'phymathia_viz_spec');
    return localStorage.getItem(key) === '1';
  } catch (e) {
    return false;
  }
}

function setVizSpecEnabled(on) {
  try {
    const key = (typeof STORAGE_KEY_VIZ_SPEC === 'string')
      ? STORAGE_KEY_VIZ_SPEC
      : ((typeof VIZ_SPEC_STORAGE_KEY === 'string') ? VIZ_SPEC_STORAGE_KEY : 'phymathia_viz_spec');
    localStorage.setItem(key, on ? '1' : '0');
    return true;
  } catch (e) {
    return false;
  }
}

function _vizSpecIsObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function _vizSpecIsStr(v, max) {
  return typeof v === 'string' && !!v.trim() && v.length <= (max || 400);
}

function _vizSpecIsNum(v) {
  return typeof v === 'number' && isFinite(v);
}

function _vizSpecEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 从回复里取第一段内容单。兼容三种写法：
//   1. <viz-spec>{...}</viz-spec>
//   2. <viz-spec>```json {...} ```</viz-spec>
//   3. 只给 ```viz-spec / ```json 围栏（模型漏了标签）
function vizSpecExtract(text) {
  const source = String(text || '');
  let raw = '';
  const tag = source.match(/<viz-spec(?:\s[^>]*)?>([\s\S]*?)<\/viz-spec>/i);
  if (tag) {
    raw = String(tag[1] || '');
  } else {
    const fence = source.match(/```(?:viz-spec|json)\s*\n([\s\S]*?)```/i);
    if (fence) raw = String(fence[1] || '');
  }
  if (!raw) return { ok: false, error: '没有找到 <viz-spec> 内容单', spec: null, raw: '' };
  raw = raw.trim().replace(/^```(?:json|viz-spec)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (raw.length > VIZ_SPEC_MAX_JSON) {
    return { ok: false, error: '内容单超过 ' + VIZ_SPEC_MAX_JSON + ' 字符', spec: null, raw: raw.slice(0, 400) };
  }
  let spec = null;
  try {
    spec = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: 'JSON 解析失败：' + ((e && e.message) || e), spec: null, raw: raw };
  }
  if (!_vizSpecIsObj(spec)) {
    return { ok: false, error: '内容单顶层必须是 JSON 对象', spec: null, raw: raw };
  }
  return { ok: true, error: '', spec: spec, raw: raw };
}

function vizSpecHas(text) {
  const ex = vizSpecExtract(text);
  if (!ex.ok) return false;
  // 必须过完整校验：只解析成功不算「有可视化」，否则坏内容单会挡住旧 HTML 兜底。
  return vizSpecValidate(ex.spec).ok;
}

function _vizSpecProbeVars(spec) {
  const vars = { x: 0 };
  const list = (spec && spec.parameters) || [];
  if (Array.isArray(list)) {
    list.forEach(function (p) {
      if (p && typeof p.id === 'string') vars[p.id] = Number(p.value) || 0;
    });
  }
  const derived = (spec && spec.derived) || [];
  if (Array.isArray(derived)) {
    derived.forEach(function (d) {
      if (d && typeof d.id === 'string') vars[d.id] = 0;
    });
  }
  return vars;
}

function _vizSpecCheckValueList(list, name, errors, probe) {
  if (list == null) return;
  if (!Array.isArray(list) || list.length > 12) {
    errors.push(name + ' 必须是最多 12 条的数组');
    return;
  }
  list.forEach(function (item, i) {
    const at = name + '[' + i + ']';
    if (!_vizSpecIsObj(item)) { errors.push(at + ' 必须是对象'); return; }
    if (!_vizSpecIsStr(item.label, 80)) errors.push(at + '.label 缺失或过长');
    if (item.unit != null && typeof item.unit !== 'string') errors.push(at + '.unit 必须是字符串');
    if (item.expr == null && !_vizSpecIsNum(item.value)) {
      errors.push(at + ' 需要 expr 或数值 value');
    }
    if (item.expr != null) {
      if (!_vizSpecIsStr(item.expr, 400)) errors.push(at + '.expr 必须是短字符串');
      else {
        // 与曲线共用同一张变量表试算：未知变量/函数在生成时就拦住，别等模板里显示「—」。
        try {
          _vizSpecEvalExpr(item.expr, probe || { x: 0 });
        } catch (e) {
          errors.push(at + '.expr 无法解析：' + ((e && e.message) || e));
        }
      }
    }
    if (item.value != null && !item.source) errors.push(at + ' 写死 value 必须标 source');
    if (item.source != null) {
      if (typeof item.source !== 'string') errors.push(at + '.source 必须是字符串');
      else if (VIZ_SPEC_SOURCES.indexOf(item.source) === -1) {
        errors.push(at + '.source 只能是 ' + VIZ_SPEC_SOURCES.join('/'));
      }
    }
    if (item.digits != null && (!(typeof item.digits === 'number') || item.digits < 0 || item.digits > 6 || Math.floor(item.digits) !== item.digits)) {
      errors.push(at + '.digits 必须是 0~6 的整数');
    }
  });
}

function vizSpecValidate(spec) {
  const errors = [];
  if (!_vizSpecIsObj(spec)) return { ok: false, errors: ['内容单顶层必须是 JSON 对象'], template: '' };

  if (spec.schema_version !== VIZ_SPEC_SCHEMA_VERSION) {
    errors.push('schema_version 必须是 ' + VIZ_SPEC_SCHEMA_VERSION);
  }
  if (!_vizSpecIsStr(spec.template, 40)) {
    errors.push('template 缺失');
  } else if (!VIZ_SPEC_TEMPLATES[spec.template]) {
    errors.push('未实现的模板：' + spec.template);
  }
  if (!_vizSpecIsStr(spec.title, 120)) errors.push('title 缺失或超过 120 字');

  const fig = spec.figure;
  if (!_vizSpecIsObj(fig)) {
    errors.push('figure 缺失（图说四段必填）');
  } else {
    if (!_vizSpecIsStr(fig.what, 800)) errors.push('figure.what 缺失或过长');
    if (!Array.isArray(fig.how) || !fig.how.length || fig.how.length > 8 ||
        fig.how.some(function (x) { return !_vizSpecIsStr(x, 300); })) {
      errors.push('figure.how 必须是 1~8 条短句');
    }
    if (!_vizSpecIsStr(fig.formula_link, 800)) errors.push('figure.formula_link 缺失或过长');
    if (!_vizSpecIsStr(fig.quiz, 400)) errors.push('figure.quiz 缺失或过长');
  }

  if (spec.formula != null) {
    if (!Array.isArray(spec.formula) || spec.formula.length > 8 ||
        spec.formula.some(function (x) { return !_vizSpecIsStr(x, 500); })) {
      errors.push('formula 必须是最多 8 条 LaTeX 字符串');
    }
  }
  if (spec.symbols != null) {
    if (!Array.isArray(spec.symbols) || spec.symbols.length > 20) {
      errors.push('symbols 必须是最多 20 条');
    } else {
      spec.symbols.forEach(function (s, i) {
        if (!_vizSpecIsObj(s) || !_vizSpecIsStr(s.tex, 80) || !_vizSpecIsStr(s.name, 80)) {
          errors.push('symbols[' + i + '] 需要 tex 与 name');
        }
      });
    }
  }
  if (spec.terms != null) {
    if (!Array.isArray(spec.terms) || spec.terms.length > 20) {
      errors.push('terms 必须是最多 20 条');
    } else {
      spec.terms.forEach(function (t, i) {
        if (!_vizSpecIsObj(t) || !_vizSpecIsStr(t.term, 80) || !_vizSpecIsStr(t.def, 400)) {
          errors.push('terms[' + i + '] 需要 term 与 def');
        }
      });
    }
  }

  const probe = _vizSpecProbeVars(spec);
  const params = spec.parameters;
  if (params != null) {
    if (!Array.isArray(params) || params.length > 8) {
      errors.push('parameters 必须是最多 8 条');
    } else {
      const seen = {};
      params.forEach(function (p, i) {
        const at = 'parameters[' + i + ']';
        if (!_vizSpecIsObj(p)) { errors.push(at + ' 必须是对象'); return; }
        if (!_vizSpecIsStr(p.id, 40) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.id)) {
          errors.push(at + '.id 必须是英文字母/下划线开头的变量名');
        } else if (seen[p.id]) {
          errors.push(at + '.id 重复：' + p.id);
        } else {
          seen[p.id] = true;
        }
        if (!_vizSpecIsStr(p.label, 80)) errors.push(at + '.label 缺失');
        if (!_vizSpecIsNum(p.min) || !_vizSpecIsNum(p.max) || !_vizSpecIsNum(p.step) || !_vizSpecIsNum(p.value)) {
          errors.push(at + ' 需要数值 min/max/step/value');
        } else {
          if (p.min >= p.max) errors.push(at + ' 的 min 必须小于 max');
          if (p.step <= 0) errors.push(at + ' 的 step 必须大于 0');
          if (p.value < p.min - 1e-9 || p.value > p.max + 1e-9) errors.push(at + ' 的 value 超出范围');
        }
      });
    }
  }

  _vizSpecCheckValueList(spec.derived, 'derived', errors, probe);
  _vizSpecCheckValueList(spec.readouts, 'readouts', errors, probe);

  if (spec.template === 'line') {
    const data = spec.data;
    if (!_vizSpecIsObj(data)) {
      errors.push('data 缺失');
    } else {
      const series = data.series;
      if (!Array.isArray(series) || !series.length || series.length > VIZ_SPEC_MAX_SERIES) {
        errors.push('data.series 需要 1~' + VIZ_SPEC_MAX_SERIES + ' 条曲线');
      } else {
        series.forEach(function (s, i) {
          const at = 'data.series[' + i + ']';
          if (!_vizSpecIsObj(s)) { errors.push(at + ' 必须是对象'); return; }
          if (!_vizSpecIsStr(s.label, 80)) errors.push(at + '.label 缺失');
          if (s.color != null && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(s.color))) {
            errors.push(at + '.color 需为 #RGB / #RRGGBB');
          }
          if (!_vizSpecIsObj(s.x)) {
            errors.push(at + '.x 缺失');
          } else {
            if (!_vizSpecIsNum(s.x.min) || !_vizSpecIsNum(s.x.max) || s.x.min >= s.x.max) {
              errors.push(at + '.x 的 min/max 无效');
            }
            if (s.x.samples != null && (!(typeof s.x.samples === 'number') || s.x.samples < 2 ||
                s.x.samples > VIZ_SPEC_MAX_POINTS || Math.floor(s.x.samples) !== s.x.samples)) {
              errors.push(at + '.x.samples 必须是 2~' + VIZ_SPEC_MAX_POINTS + ' 的整数');
            }
          }
          if (s.expr != null) {
            if (!_vizSpecIsStr(s.expr, 400)) {
              errors.push(at + '.expr 必须是短字符串');
            } else {
              try {
                _vizSpecEvalExpr(s.expr, probe);
              } catch (e) {
                errors.push(at + '.expr 无法解析：' + ((e && e.message) || e));
              }
            }
          } else if (Array.isArray(s.points)) {
            if (s.points.length < 2 || s.points.length > VIZ_SPEC_MAX_POINTS) {
              errors.push(at + '.points 需要 2~' + VIZ_SPEC_MAX_POINTS + ' 个点');
            } else {
              s.points.forEach(function (p, j) {
                if (!Array.isArray(p) || p.length < 2 || !_vizSpecIsNum(p[0]) || !_vizSpecIsNum(p[1])) {
                  errors.push(at + '.points[' + j + '] 必须是 [x,y] 数字对');
                }
              });
            }
          } else {
            errors.push(at + ' 需要 expr 或 points');
          }
        });
      }
      if (data.annotations != null) {
        if (!Array.isArray(data.annotations) || data.annotations.length > 12) {
          errors.push('data.annotations 必须是最多 12 条');
        } else {
          data.annotations.forEach(function (a, i) {
            if (!_vizSpecIsObj(a) || !_vizSpecIsNum(a.x) || !_vizSpecIsNum(a.y) || !_vizSpecIsStr(a.text, 120)) {
              errors.push('data.annotations[' + i + '] 需要数值 x/y 与 text');
            }
          });
        }
      }
    }
  }

  return { ok: !errors.length, errors: errors, template: spec.template || '' };
}

// 合法的内容单折成唯一写法，供工作流节点落盘与重复生成判定复用。
function vizSpecNormalizeReply(content) {
  const ex = vizSpecExtract(content);
  if (!ex.ok) return '';
  const v = vizSpecValidate(ex.spec);
  if (!v.ok) return '';
  return '<viz-spec>\n' + JSON.stringify(ex.spec) + '\n</viz-spec>';
}

// 自动回落用：合法内容单原样保留，坏内容单整段删掉（随后由旧 HTML 通道补图）。
// 不能把坏 JSON 留在正文里——渲染侧会给它出一张错误卡，用户会同时看到错误卡和补好的图。
function vizSpecStripInvalid(content) {
  return String(content || '').replace(/<viz-spec(?:\s[^>]*)?>[\s\S]*?<\/viz-spec>/gi, function (block) {
    return vizSpecHas(block) ? block : '';
  });
}

// ====== 安全表达式求值 ======
// 只支持数字、变量、+ - * / ^、括号、逗号与白名单函数。不 eval、不访问任何宿主对象。
// 这个函数会被 String() 嵌进模板页，必须完全自包含。
function _vizSpecEvalExpr(expr, vars) {
  var src = String(expr == null ? '' : expr);
  var i = 0;
  var scope = vars || {};
  function fail(msg) { throw new Error(msg || '表达式语法错误'); }
  function skip() { while (i < src.length && /\s/.test(src[i])) i++; }
  function eat(ch) { skip(); if (src[i] !== ch) fail('缺少 ' + ch); i++; }
  function parseExpr() {
    var v = parseTerm();
    for (;;) {
      skip();
      var c = src[i];
      if (c === '+') { i++; v += parseTerm(); }
      else if (c === '-') { i++; v -= parseTerm(); }
      else return v;
    }
  }
  function parseTerm() {
    var v = parseUnary();
    for (;;) {
      skip();
      var c = src[i];
      if (c === '*') { i++; v *= parseUnary(); }
      else if (c === '/') { i++; v /= parseUnary(); }
      else return v;
    }
  }
  function parseUnary() {
    skip();
    if (src[i] === '+') { i++; return parseUnary(); }
    if (src[i] === '-') { i++; return -parseUnary(); }
    return parsePower();
  }
  function parsePower() {
    var base = parsePrimary();
    skip();
    if (src[i] === '^') {
      i++;
      return Math.pow(base, parseUnary());
    }
    return base;
  }
  function applyFn(name, args) {
    var table = {
      sin: Math.sin, cos: Math.cos, tan: Math.tan,
      asin: Math.asin, acos: Math.acos, atan: Math.atan,
      sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
      exp: Math.exp, log: Math.log, ln: Math.log,
      log10: Math.log10 || function (x) { return Math.log(x) / Math.LN10; },
      sqrt: Math.sqrt, abs: Math.abs, pow: Math.pow,
      min: Math.min, max: Math.max,
      floor: Math.floor, ceil: Math.ceil, round: Math.round,
      sign: function (x) { return x < 0 ? -1 : (x > 0 ? 1 : 0); }
    };
    var fn = table[name];
    if (typeof fn !== 'function') fail('未知函数：' + name);
    return fn.apply(null, args);
  }
  function parsePrimary() {
    skip();
    if (src[i] === '(') {
      i++;
      var v = parseExpr();
      eat(')');
      return v;
    }
    if (src[i] === '.' || /[0-9]/.test(src[i] || '')) {
      var start = i;
      if (src[i] === '.') i++;
      while (/[0-9]/.test(src[i] || '')) i++;
      if (src[i] === '.') {
        i++;
        while (/[0-9]/.test(src[i] || '')) i++;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        var save = i;
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        if (/[0-9]/.test(src[i] || '')) {
          while (/[0-9]/.test(src[i] || '')) i++;
        } else {
          i = save;
        }
      }
      var n = Number(src.slice(start, i));
      if (!isFinite(n)) fail('数字无效');
      return n;
    }
    if (/[A-Za-z_]/.test(src[i] || '')) {
      var st = i;
      i++;
      while (/[A-Za-z0-9_]/.test(src[i] || '')) i++;
      var name = src.slice(st, i);
      skip();
      if (src[i] === '(') {
        i++;
        var args = [];
        skip();
        if (src[i] !== ')') {
          args.push(parseExpr());
          for (;;) {
            skip();
            if (src[i] === ',') { i++; args.push(parseExpr()); }
            else break;
          }
        }
        eat(')');
        return applyFn(name, args);
      }
      if (name === 'pi') return Math.PI;
      if (name === 'e') return Math.E;
      if (Object.prototype.hasOwnProperty.call(scope, name)) {
        var value = Number(scope[name]);
        if (!isFinite(value)) fail('变量不是有限数：' + name);
        return value;
      }
      fail('未知变量：' + name);
    }
    fail('无法识别的字符：' + (src[i] || '结尾'));
  }
  var out = parseExpr();
  skip();
  if (i < src.length) fail('表达式尾部有多余字符');
  return out;
}

// ====== 模板运行时（会被 String() 嵌进 iframe）======
// 只依赖 SPEC、evalExpr 与浏览器全局；不要引用本文件其它函数。
function _vizSpecRuntime() {
  var canvas = document.getElementById('vzCanvas');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var wrap = canvas.parentNode;
  var tip = document.getElementById('vzTip');
  var legend = document.getElementById('vzLegend');
  var controls = document.getElementById('vzControls');
  var readouts = document.getElementById('vzReadouts');
  var params = {};
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });
  var series = [];
  var view = null;
  var userView = false;
  var drag = null;
  var hover = null;
  var palette = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function css(name, fallback) {
    var v = '';
    try { v = getComputedStyle(document.body).getPropertyValue(name) || ''; } catch (e) {}
    v = v.trim();
    return v || fallback || '';
  }
  function fmt(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    var d = (digits == null ? 3 : digits);
    if (Math.abs(v) >= 1000 || (Math.abs(v) > 0 && Math.abs(v) < 0.001)) return v.toExponential(2);
    return String(Number(v.toFixed(d)));
  }
  function derivedValues() {
    var vars = {};
    Object.keys(params).forEach(function (k) { vars[k] = params[k]; });
    (SPEC.derived || []).forEach(function (d) {
      if (!d || !d.id) return;
      if (d.expr) {
        try { vars[d.id] = evalExpr(d.expr, vars); } catch (e) { vars[d.id] = NaN; }
      } else {
        vars[d.id] = Number(d.value);
      }
    });
    return vars;
  }
  function buildSeries() {
    var vars = derivedValues();
    var list = [];
    var data = (SPEC.data && SPEC.data.series) || [];
    data.forEach(function (s, index) {
      var pts = [];
      var x = s.x || {};
      if (s.points && s.points.length) {
        s.points.forEach(function (p) { pts.push({ x: Number(p[0]), y: Number(p[1]) }); });
      } else if (s.expr) {
        var xmin = Number(x.min);
        var xmax = Number(x.max);
        var n = Math.max(2, Math.min(2000, Number(x.samples) || 240));
        for (var k = 0; k < n; k++) {
          var xv = xmin + (xmax - xmin) * k / (n - 1);
          var yv = NaN;
          try {
            var local = {};
            Object.keys(vars).forEach(function (key) { local[key] = vars[key]; });
            local.x = xv;
            yv = evalExpr(s.expr, local);
          } catch (e) { yv = NaN; }
          if (isFinite(yv)) pts.push({ x: xv, y: yv });
        }
      }
      pts = pts.filter(function (p) { return isFinite(p.x) && isFinite(p.y); })
        .sort(function (a, b) { return a.x - b.x; });
      var color = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(s.color || '')) ? s.color : palette[index % palette.length];
      list.push({ label: s.label || ('曲线 ' + (index + 1)), color: color, points: pts, x: x, y: s.y || {} });
    });
    return list;
  }
  function bounds() {
    var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    series.forEach(function (s) {
      if (s.x && isFinite(Number(s.x.min)) && isFinite(Number(s.x.max))) {
        x0 = Math.min(x0, Number(s.x.min));
        x1 = Math.max(x1, Number(s.x.max));
      }
      s.points.forEach(function (p) {
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      });
    });
    if (!isFinite(x0) || !isFinite(x1) || x0 === x1) { x0 = -1; x1 = 1; }
    if (!isFinite(y0) || !isFinite(y1)) { y0 = -1; y1 = 1; }
    if (y0 === y1) { y0 -= 1; y1 += 1; }
    var xp = (x1 - x0) * 0.04 || 1;
    var yp = (y1 - y0) * 0.12 || 1;
    return { x0: x0 - xp, x1: x1 + xp, y0: y0 - yp, y1: y1 + yp };
  }
  function niceStep(span, count) {
    var raw = span / Math.max(2, count);
    var pow = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var n = raw / pow;
    var step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
    return step || 1;
  }
  function ticks(min, max, count) {
    var step = niceStep(max - min, count);
    var start = Math.ceil(min / step) * step;
    var out = [];
    for (var v = start; v <= max + step * 0.001; v += step) out.push(v);
    return out;
  }
  function resize() {
    var w = Math.max(240, wrap.clientWidth || 600);
    var h = 380;
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  }
  function plotBox(w, h) {
    return { l: 58, r: 18, t: 18, b: 42, w: Math.max(40, w - 76), h: Math.max(40, h - 60) };
  }
  function draw() {
    if (!view) view = bounds();
    var size = resize();
    var pad = plotBox(size.w, size.h);
    var x0 = view.x0, x1 = view.x1, y0 = view.y0, y1 = view.y1;
    function sx(x) { return pad.l + (x - x0) / (x1 - x0) * pad.w; }
    function sy(y) { return pad.t + (y1 - y) / (y1 - y0) * pad.h; }
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.fillRect(0, 0, size.w, size.h);
    var grid = css('--vz-grid', '#e9eef6');
    var axis = css('--vz-axis', css('--vz-muted', '#5b6b80'));
    var text = css('--vz-text', '#182230');
    var muted = css('--vz-muted', '#5b6b80');
    ctx.font = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.lineWidth = 1;
    var xt = ticks(x0, x1, 6), yt = ticks(y0, y1, 5);
    ctx.strokeStyle = grid;
    ctx.beginPath();
    xt.forEach(function (v) {
      var x = Math.round(sx(v)) + 0.5;
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + pad.h);
    });
    yt.forEach(function (v) {
      var y = Math.round(sy(v)) + 0.5;
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pad.w, y);
    });
    ctx.stroke();
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    xt.forEach(function (v) { ctx.fillText(fmt(v), sx(v), pad.t + pad.h + 8); });
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    yt.forEach(function (v) { ctx.fillText(fmt(v), pad.l - 8, sy(v)); });
    ctx.strokeStyle = axis;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + pad.h);
    ctx.lineTo(pad.l + pad.w, pad.t + pad.h);
    ctx.stroke();
    var first = series[0] || {};
    var xLabel = (first.x && (first.x.label || '')) || 'x';
    var xUnit = (first.x && first.x.unit) ? (' / ' + first.x.unit) : '';
    var yLabel = (first.y && (first.y.label || '')) || 'y';
    var yUnit = (first.y && first.y.unit) ? (' / ' + first.y.unit) : '';
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(xLabel + xUnit, pad.l + pad.w / 2, size.h - 4);
    ctx.save();
    ctx.translate(13, pad.t + pad.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textBaseline = 'top';
    ctx.fillText(yLabel + yUnit, 0, 0);
    ctx.restore();
    series.forEach(function (s) {
      if (!s.points.length) return;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      s.points.forEach(function (p, idx) {
        var x = sx(p.x), y = sy(p.y);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
    var anns = (SPEC.data && SPEC.data.annotations) || [];
    anns.forEach(function (a) {
      var x = sx(Number(a.x)), y = sy(Number(a.y));
      if (!isFinite(x) || !isFinite(y)) return;
      ctx.fillStyle = css('--vz-accent', '#2f6fed');
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = text;
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(a.text || ''), x + 6, y - 5);
    });
    if (hover && hover.x != null) {
      var hx = sx(hover.x);
      ctx.strokeStyle = css('--vz-accent', '#2f6fed');
      ctx.globalAlpha = 0.42;
      ctx.beginPath();
      ctx.moveTo(hx, pad.t);
      ctx.lineTo(hx, pad.t + pad.h);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    legend.innerHTML = series.map(function (s) {
      return '<span class="vz-legend-item"><i style="background:' + s.color + '"></i>' + esc(s.label) + '</span>';
    }).join('');
  }
  function updateReadouts() {
    var vars = derivedValues();
    readouts.innerHTML = (SPEC.readouts || []).map(function (r) {
      var value;
      if (r.expr) {
        try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; }
      } else {
        value = Number(r.value);
      }
      return '<div class="vz-readout"><span>' + esc(r.label) + '</span><b>' + fmt(value, r.digits) +
        '</b><em>' + esc(r.unit || '') + '</em></div>';
    }).join('');
  }
  function hideTip() {
    if (tip) tip.style.display = 'none';
    hover = null;
  }
  function showTip(xv, px, py) {
    if (!tip) return;
    var rows = series.map(function (s) {
      var best = null;
      var bestD = Infinity;
      s.points.forEach(function (p) {
        var d = Math.abs(p.x - xv);
        if (d < bestD) { bestD = d; best = p; }
      });
      if (!best) return '';
      return '<div class="vz-tip-row"><i style="background:' + s.color + '"></i><span>' + esc(s.label) +
        '</span><b>' + fmt(best.y) + '</b></div>';
    }).join('');
    tip.innerHTML = '<div class="vz-tip-x">x = ' + fmt(xv) + '</div>' + rows;
    tip.style.display = 'block';
    var w = wrap.clientWidth || 600;
    var tw = tip.offsetWidth || 150;
    var left = px + 14;
    if (left + tw > w - 4) left = px - tw - 14;
    if (left < 4) left = 4;
    tip.style.left = left + 'px';
    tip.style.top = Math.max(4, py + 12) + 'px';
  }
  function buildControls() {
    (SPEC.parameters || []).forEach(function (p) {
      var row = document.createElement('label');
      row.className = 'vz-control';
      var head = document.createElement('span');
      head.className = 'vz-control-head';
      head.innerHTML = '<b>' + esc(p.label) + '</b>' + (p.unit ? ' <em>(' + esc(p.unit) + ')</em>' : '') +
        ' <code>' + esc(p.id) + '</code>';
      var out = document.createElement('output');
      out.textContent = fmt(params[p.id], 3);
      var input = document.createElement('input');
      input.type = 'range';
      input.min = String(p.min);
      input.max = String(p.max);
      input.step = String(p.step);
      input.value = String(params[p.id]);
      input.setAttribute('aria-label', p.label);
      input.addEventListener('input', function () {
        params[p.id] = Number(input.value);
        out.textContent = fmt(params[p.id], 3);
        series = buildSeries();
        updateReadouts();
        if (!userView) view = bounds();
        hover = null;
        if (tip) tip.style.display = 'none';
        draw();
      });
      var line = document.createElement('span');
      line.className = 'vz-control-line';
      line.appendChild(input);
      line.appendChild(out);
      row.appendChild(head);
      row.appendChild(line);
      controls.appendChild(row);
    });
  }
  function onPointerMove(e) {
    if (!view) return;
    var rect = canvas.getBoundingClientRect();
    var w = rect.width, h = rect.height;
    var pad = plotBox(w, h);
    var px = e.clientX - rect.left;
    var py = e.clientY - rect.top;
    if (drag) {
      e.preventDefault();
      var dx = (e.clientX - drag.x) / pad.w * (drag.view.x1 - drag.view.x0);
      var dy = (e.clientY - drag.y) / pad.h * (drag.view.y1 - drag.view.y0);
      view = {
        x0: drag.view.x0 - dx, x1: drag.view.x1 - dx,
        y0: drag.view.y0 + dy, y1: drag.view.y1 + dy
      };
      userView = true;
      draw();
      return;
    }
    if (px < pad.l || px > pad.l + pad.w || py < pad.t || py > pad.t + pad.h) {
      if (hover) { hideTip(); draw(); }
      return;
    }
    var xv = view.x0 + (px - pad.l) / pad.w * (view.x1 - view.x0);
    hover = { x: xv };
    draw();
    showTip(xv, px, py);
  }
  if (controls) buildControls();
  series = buildSeries();
  view = bounds();
  updateReadouts();
  draw();
  if (canvas) {
    canvas.addEventListener('pointerdown', function (e) {
      if (!view) return;
      drag = { x: e.clientX, y: e.clientY, view: { x0: view.x0, x1: view.x1, y0: view.y0, y1: view.y1 } };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      canvas.classList.add('is-dragging');
    });
    canvas.addEventListener('pointermove', onPointerMove);
    var endDrag = function () {
      drag = null;
      try { canvas.classList.remove('is-dragging'); } catch (e) {}
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', function () {
      if (hover) { hideTip(); draw(); }
    });
    canvas.addEventListener('dblclick', function () {
      userView = false;
      view = bounds();
      draw();
    });
    canvas.addEventListener('wheel', function (e) {
      if (!view) return;
      var rect = canvas.getBoundingClientRect();
      var pad = plotBox(rect.width, rect.height);
      var px = e.clientX - rect.left;
      var py = e.clientY - rect.top;
      if (px < pad.l || px > pad.l + pad.w || py < pad.t || py > pad.t + pad.h) return;
      e.preventDefault();
      var xv = view.x0 + (px - pad.l) / pad.w * (view.x1 - view.x0);
      var yv = view.y1 - (py - pad.t) / pad.h * (view.y1 - view.y0);
      var factor = Math.exp((e.deltaY || 0) * 0.0015);
      view = {
        x0: xv - (xv - view.x0) * factor,
        x1: xv + (view.x1 - xv) * factor,
        y0: yv - (yv - view.y0) * factor,
        y1: yv + (view.y1 - yv) * factor
      };
      userView = true;
      draw();
    }, { passive: false });
  }
  var reset = document.getElementById('vzReset');
  if (reset) {
    reset.addEventListener('click', function () {
      userView = false;
      view = bounds();
      if (tip) tip.style.display = 'none';
      draw();
    });
  }
  window.addEventListener('resize', function () { draw(); });
  if (window.ResizeObserver) {
    try { new ResizeObserver(function () { draw(); }).observe(wrap); } catch (e) {}
  }
  try {
    new MutationObserver(function () { draw(); }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
  } catch (e) {}
}

// ====== 渲染：内容单 -> 完整 HTML ======
function _vizSpecFigureHtml(spec) {
  var fig = spec.figure || {};
  var how = (fig.how || []).map(function (x) { return '<li>' + _vizSpecEsc(x) + '</li>'; }).join('');
  return '<section class="vz-figure">'
    + '<div class="vz-block"><h2>这张图在讲什么</h2><p>' + _vizSpecEsc(fig.what) + '</p></div>'
    + '<div class="vz-block"><h2>怎么看这张图</h2><ol>' + how + '</ol></div>'
    + '<div class="vz-block"><h2>和公式的联系</h2><p>' + _vizSpecEsc(fig.formula_link) + '</p></div>'
    + '<div class="vz-block vz-quiz"><h2>自测</h2><p>' + _vizSpecEsc(fig.quiz) + '</p></div>'
    + '</section>';
}

function _vizSpecFormulaHtml(spec) {
  var list = spec.formula || [];
  if (!list.length) return '';
  var body = list.map(function (f) {
    var tex = String(f).replace(/^\$+|\$+$/g, '').trim();
    return '<div class="vz-formula">$$' + _vizSpecEsc(tex) + '$$</div>';
  }).join('');
  return '<section class="vz-formulas"><h2>公式</h2>' + body + '</section>';
}

function _vizSpecSymbolsHtml(spec) {
  var list = spec.symbols || [];
  if (!list.length) return '';
  var rows = list.map(function (s) {
    return '<tr><td><span class="vz-tex">' + _vizSpecEsc(s.tex) + '</span></td><td>' +
      _vizSpecEsc(s.name) + '</td><td>' + _vizSpecEsc(s.unit || '') + '</td></tr>';
  }).join('');
  return '<section class="vz-symbols"><h2>符号与单位</h2><table><thead><tr><th>符号</th><th>含义</th><th>单位</th></tr></thead><tbody>'
    + rows + '</tbody></table></section>';
}

function _vizSpecTermsHtml(spec) {
  var list = spec.terms || [];
  if (!list.length) return '';
  var rows = list.map(function (t) {
    return '<div class="vz-term"><dt>' + _vizSpecEsc(t.term) + '</dt><dd>' + _vizSpecEsc(t.def) + '</dd></div>';
  }).join('');
  return '<section class="vz-terms"><h2>术语</h2><dl>' + rows + '</dl></section>';
}

function _vizSpecJsonForScript(spec) {
  return JSON.stringify(spec)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function vizSpecRenderHtml(spec) {
  var check = vizSpecValidate(spec);
  if (!check.ok) return vizSpecRenderErrorHtml(check.errors.join('；'), JSON.stringify(spec));
  var title = _vizSpecEsc(spec.title);
  var controls = (spec.parameters && spec.parameters.length)
    ? '<section class="vz-controls-wrap"><h2>参数</h2><div id="vzControls" class="vz-controls"></div></section>'
    : '<div id="vzControls" class="vz-controls" hidden></div>';
  var readouts = (spec.readouts && spec.readouts.length)
    ? '<section class="vz-readouts-wrap"><h2>读数</h2><div id="vzReadouts" class="vz-readouts"></div></section>'
    : '<div id="vzReadouts" class="vz-readouts" hidden></div>';
  var json = _vizSpecJsonForScript(spec);
  var runtime = String(_vizSpecRuntime);
  var evaluator = String(_vizSpecEvalExpr);
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + title + '</title>\n<style>\n'
    + ':root{--vz-bg:#f5f7fb;--vz-panel:#ffffff;--vz-panel-2:#eef3fb;--vz-text:#172231;--vz-muted:#5b6b80;--vz-border:#d9e2ee;--vz-grid:#e8eef7;--vz-axis:#7d8ca0;--vz-accent:#2f6fed;--vz-accent-soft:rgba(47,111,237,.12);--vz-shadow:0 8px 24px rgba(23,34,49,.08)}\n'
    + 'html[data-theme="dark"]{--vz-bg:#0f141c;--vz-panel:#161d27;--vz-panel-2:#1d2633;--vz-text:#e8eef7;--vz-muted:#9aa9bc;--vz-border:#2a3544;--vz-grid:#222b38;--vz-axis:#71819a;--vz-accent:#6ea0ff;--vz-accent-soft:rgba(110,160,255,.16);--vz-shadow:0 10px 28px rgba(0,0,0,.35)}\n'
    + '*{box-sizing:border-box}\n'
    + 'body{margin:0;padding:14px;background:var(--vz-bg);color:var(--vz-text);font:14px/1.55 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}\n'
    + '.vz-wrap{max-width:980px;margin:0 auto}\n'
    + '.vz-head h1{margin:0 0 2px;font-size:20px;line-height:1.3}\n'
    + '.vz-sub{margin:0 0 12px;color:var(--vz-muted);font-size:12px}\n'
    + '.vz-figure{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}\n'
    + '.vz-block{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:10px;padding:9px 11px;box-shadow:var(--vz-shadow)}\n'
    + '.vz-block h2,.vz-formulas h2,.vz-symbols h2,.vz-terms h2,.vz-controls-wrap h2,.vz-readouts-wrap h2{margin:0 0 4px;font-size:12px;font-weight:600;color:var(--vz-muted);letter-spacing:.02em}\n'
    + '.vz-block p{margin:0;font-size:13px}\n'
    + '.vz-block ol{margin:0;padding-left:18px;font-size:13px}\n'
    + '.vz-quiz{border-color:color-mix(in srgb,var(--vz-accent) 35%,var(--vz-border));background:var(--vz-accent-soft)}\n'
    + '.vz-chartbox{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:12px;padding:8px 10px 10px;box-shadow:var(--vz-shadow);margin-bottom:10px}\n'
    + '.vz-chart-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 4px;color:var(--vz-muted);font-size:12px}\n'
    + '.vz-chart-toolbar button{border:1px solid var(--vz-border);background:var(--vz-panel-2);color:var(--vz-text);border-radius:7px;padding:3px 10px;font:inherit;cursor:pointer}\n'
    + '.vz-chart-toolbar button:hover{border-color:var(--vz-accent);color:var(--vz-accent)}\n'
    + '.vz-canvas-wrap{position:relative;width:100%;overflow:hidden;border-radius:8px}\n'
    + '#vzCanvas{display:block;width:100%;height:380px;touch-action:none;cursor:crosshair}\n'
    + '#vzCanvas.is-dragging{cursor:grabbing}\n'
    + '.vz-tip{display:none;position:absolute;z-index:2;min-width:120px;max-width:240px;background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:8px;box-shadow:var(--vz-shadow);padding:6px 8px;font-size:12px;pointer-events:none}\n'
    + '.vz-tip-x{color:var(--vz-muted);margin-bottom:3px}\n'
    + '.vz-tip-row{display:flex;align-items:center;gap:5px}\n'
    + '.vz-tip-row i{width:7px;height:7px;border-radius:50%;flex:0 0 auto}\n'
    + '.vz-tip-row span{flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n'
    + '.vz-tip-row b{font-variant-numeric:tabular-nums}\n'
    + '.vz-legend{display:flex;flex-wrap:wrap;gap:10px;margin:4px 2px 0;color:var(--vz-muted);font-size:12px}\n'
    + '.vz-legend-item{display:inline-flex;align-items:center;gap:5px}\n'
    + '.vz-legend-item i{width:9px;height:9px;border-radius:2px}\n'
    + '.vz-controls-wrap,.vz-readouts-wrap{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:10px;padding:9px 11px;box-shadow:var(--vz-shadow);margin-bottom:10px}\n'
    + '.vz-control{display:block;margin:0 0 7px}\n'
    + '.vz-control:last-child{margin-bottom:0}\n'
    + '.vz-control-head{display:flex;align-items:baseline;gap:5px;font-size:13px}\n'
    + '.vz-control-head em{color:var(--vz-muted);font-style:normal;font-size:12px}\n'
    + '.vz-control-head code{margin-left:auto;color:var(--vz-muted);font-size:11px}\n'
    + '.vz-control-line{display:flex;align-items:center;gap:9px;margin-top:2px}\n'
    + '.vz-control input[type=range]{flex:1 1 auto;accent-color:var(--vz-accent);min-width:80px}\n'
    + '.vz-control output{min-width:52px;text-align:right;font-variant-numeric:tabular-nums;font-size:12px;color:var(--vz-muted)}\n'
    + '.vz-readouts{display:flex;flex-wrap:wrap;gap:8px}\n'
    + '.vz-readout{display:flex;align-items:baseline;gap:5px;background:var(--vz-panel-2);border-radius:8px;padding:5px 9px;font-size:12px}\n'
    + '.vz-readout span{color:var(--vz-muted)}\n'
    + '.vz-readout b{font-size:15px;font-variant-numeric:tabular-nums}\n'
    + '.vz-readout em{color:var(--vz-muted);font-style:normal}\n'
    + '.vz-formulas,.vz-symbols,.vz-terms{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:10px;padding:9px 11px;box-shadow:var(--vz-shadow);margin-bottom:10px}\n'
    + '.vz-formula{font-size:15px;text-align:center;margin:3px 0;overflow-x:auto}\n'
    + '.vz-symbols table{width:100%;border-collapse:collapse;font-size:12px}\n'
    + '.vz-symbols th,.vz-symbols td{text-align:left;padding:3px 6px;border-bottom:1px solid var(--vz-border)}\n'
    + '.vz-symbols th{color:var(--vz-muted);font-weight:600}\n'
    + '.vz-tex{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}\n'
    + '.vz-terms dl{margin:0}\n'
    + '.vz-term{display:grid;grid-template-columns:max-content 1fr;gap:8px;font-size:12px;margin:3px 0}\n'
    + '.vz-term dt{font-weight:600}\n'
    + '.vz-term dd{margin:0;color:var(--vz-muted)}\n'
    + '@media(max-width:640px){.vz-figure{grid-template-columns:1fr}body{padding:10px}.vz-head h1{font-size:18px}}\n'
    + '</style>\n</head>\n<body>\n<div class="vz-wrap">'
    + '<header class="vz-head"><h1>' + title + '</h1><p class="vz-sub">交互式图表 · 模板 ' +
      _vizSpecEsc(spec.template) + ' · schema v' + VIZ_SPEC_SCHEMA_VERSION + '</p></header>'
    + _vizSpecFigureHtml(spec)
    + '<section class="vz-chartbox"><div class="vz-chart-toolbar"><span>拖拽平移 · 滚轮缩放 · 双击还原</span>'
    + '<button type="button" id="vzReset">还原</button></div>'
    + '<div class="vz-canvas-wrap"><canvas id="vzCanvas"></canvas><div id="vzTip" class="vz-tip"></div></div>'
    + '<div id="vzLegend" class="vz-legend"></div></section>'
    + controls
    + readouts
    + _vizSpecFormulaHtml(spec)
    + _vizSpecSymbolsHtml(spec)
    + _vizSpecTermsHtml(spec)
    + '</div>\n<script>(function(){\n'
    + 'var SPEC=' + json + ';\n'
    + 'var evalExpr=' + evaluator + ';\n'
    + '(' + runtime + ')();\n'
    + '})();</script>\n</body>\n</html>';
}

function vizSpecRenderErrorHtml(error, raw) {
  var msg = _vizSpecEsc(error || '内容单格式有误');
  var source = _vizSpecEsc(String(raw || '').slice(0, 2000));
  return '<!DOCTYPE html>\n<html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>可视化内容单有误</title>'
    + '<style>body{margin:0;padding:16px;background:#f5f7fb;color:#172231;font:14px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif}'
    + 'html[data-theme="dark"] body{background:#0f141c;color:#e8eef7}'
    + '.vz-error{max-width:760px;margin:0 auto;background:#fff;border:1px solid #e3b4ac;border-radius:10px;padding:14px 16px}'
    + 'html[data-theme="dark"] .vz-error{background:#161d27;border-color:#6b3a35}'
    + 'h1{font-size:17px;margin:0 0 6px;color:#b23a2a}'
    + 'p{margin:6px 0}.vz-hint{color:#5b6b80;font-size:13px}'
    + 'pre{white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;background:#f3f5f9;border-radius:8px;padding:8px;font-size:12px}'
    + 'html[data-theme="dark"] pre{background:#0f141c}'
    + '</style></head><body><div class="vz-error"><h1>可视化内容单格式有误</h1><p>' + msg + '</p>'
    + '<p class="vz-hint">可以点卡片上的「重新生成」；关掉模板开关后重试会回到完整网页路径。</p>'
    + '<details><summary>原始内容</summary><pre>' + source + '</pre></details>'
    + '</div></body></html>';
}

function vizSpecCardHtml(text) {
  var ex = vizSpecExtract(text);
  if (!ex.ok) {
    return { ok: false, html: vizSpecRenderErrorHtml(ex.error, ex.raw || text) };
  }
  var check = vizSpecValidate(ex.spec);
  if (!check.ok) {
    return { ok: false, html: vizSpecRenderErrorHtml(check.errors.join('；'), ex.raw) };
  }
  return { ok: true, html: vizSpecRenderHtml(ex.spec) };
}

// 便于控制台/真机排障（不参与业务逻辑）
if (typeof window !== 'undefined') {
  window.vizSpecEnabled = vizSpecEnabled;
  window.setVizSpecEnabled = setVizSpecEnabled;
  window.vizSpecHas = vizSpecHas;
  window.vizSpecExtract = vizSpecExtract;
  window.vizSpecValidate = vizSpecValidate;
  window.vizSpecNormalizeReply = vizSpecNormalizeReply;
  window.vizSpecStripInvalid = vizSpecStripInvalid;
  window.vizSpecRenderHtml = vizSpecRenderHtml;
  window.vizSpecCardHtml = vizSpecCardHtml;
}
