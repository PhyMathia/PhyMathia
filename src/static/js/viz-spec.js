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
const VIZ_SPEC_MAX_VECTORS = 24;
const VIZ_SPEC_MAX_FIELD_ARROWS = 400;
// 读数/派生值的来源词表：模板只认这几个词，避免每个模型各写各的。
const VIZ_SPEC_SOURCES = ['formula', 'parameter', 'data', 'given', 'text'];
// 每个模板只允许这三个布局变体：focus＝大图、split＝左右分栏、stack＝上下堆叠。
const VIZ_SPEC_LAYOUTS = ['focus', 'split', 'stack'];
// 第 2 步实现三类：line（函数与数据曲线）、oscillator（振动与波）、
// vector（几何与矢量，含矢量场）。未登记的模板一律按「未实现」拒绝并回退旧 HTML。
const VIZ_SPEC_TEMPLATES = {
  line: { label: '函数与数据曲线', status: 'ready', defaultLayout: 'stack' },
  oscillator: {
    label: '振动与波',
    status: 'ready',
    defaultLayout: 'split',
    autoControls: true,
    hasBuiltinReadouts: true
  },
  vector: { label: '几何与矢量', status: 'ready', defaultLayout: 'split' }
};
// 振动模板的固定参数 id：模型只能填这些，模板据此算运动、周期与能量。
const VIZ_SPEC_OSC_PARAMS = {
  spring: ['m', 'k', 'x0', 'v0', 'zeta'],
  pendulum: ['m', 'L', 'g', 'theta0', 'omega0', 'zeta']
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

function _vizSpecCheckColor(v, at, errors) {
  if (v == null) return;
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(v))) {
    errors.push(at + ' 需为 #RGB / #RRGGBB');
  }
}

// 矢量分量/场表达式：数字直接放行，字符串走与曲线共用的白名单求值器。
function _vizSpecCheckExprValue(v, at, errors, probe) {
  if (_vizSpecIsNum(v)) return;
  if (!_vizSpecIsStr(v, 400)) {
    errors.push(at + ' 必须是数字或短表达式');
    return;
  }
  try {
    _vizSpecEvalExpr(v, probe);
  } catch (e) {
    errors.push(at + ' 表达式无法解析：' + ((e && e.message) || e));
  }
}

function _vizSpecCheckVecPair(pair, at, errors, probe) {
  if (!Array.isArray(pair) || pair.length !== 2) {
    errors.push(at + ' 必须是 [x,y] 数字或表达式对');
    return;
  }
  _vizSpecCheckExprValue(pair[0], at + '[0]', errors, probe);
  _vizSpecCheckExprValue(pair[1], at + '[1]', errors, probe);
}

function _vizSpecCheckVectorData(data, errors, probe) {
  if (!_vizSpecIsObj(data)) {
    errors.push('data 缺失（vector 需要 data.vectors）');
    return;
  }
  const vectors = data.vectors;
  if (!Array.isArray(vectors) || !vectors.length || vectors.length > VIZ_SPEC_MAX_VECTORS) {
    errors.push('data.vectors 需要 1~' + VIZ_SPEC_MAX_VECTORS + ' 条矢量');
  } else {
    vectors.forEach(function (v, i) {
      const at = 'data.vectors[' + i + ']';
      if (!_vizSpecIsObj(v)) { errors.push(at + ' 必须是对象'); return; }
      if (!_vizSpecIsStr(v.label, 80)) errors.push(at + '.label 缺失');
      if (v.from != null) _vizSpecCheckVecPair(v.from, at + '.from', errors, probe);
      if (v.to == null) errors.push(at + '.to 缺失');
      else _vizSpecCheckVecPair(v.to, at + '.to', errors, probe);
      _vizSpecCheckColor(v.color, at + '.color', errors);
      if (v.dashed != null && typeof v.dashed !== 'boolean') errors.push(at + '.dashed 必须是布尔值');
    });
  }
  if (data.guides != null) {
    if (!Array.isArray(data.guides) || data.guides.length > 3 ||
        data.guides.some(function (g) { return ['x', 'y', 'grid'].indexOf(g) === -1; })) {
      errors.push('data.guides 只能包含 x / y / grid，最多 3 项');
    } else if (new Set(data.guides).size !== data.guides.length) {
      errors.push('data.guides 不能重复');
    }
  }
  if (data.annotations != null) {
    if (!Array.isArray(data.annotations) || data.annotations.length > 16) {
      errors.push('data.annotations 必须是最多 16 条');
    } else {
      data.annotations.forEach(function (a, i) {
        const at = 'data.annotations[' + i + ']';
        if (!_vizSpecIsObj(a)) { errors.push(at + ' 必须是对象'); return; }
        _vizSpecCheckExprValue(a.x, at + '.x', errors, probe);
        _vizSpecCheckExprValue(a.y, at + '.y', errors, probe);
        if (!_vizSpecIsStr(a.text, 120)) errors.push(at + '.text 缺失或过长');
      });
    }
  }
  if (data.paths != null) {
    if (!Array.isArray(data.paths) || data.paths.length > 8) {
      errors.push('data.paths 必须是最多 8 条');
    } else {
      data.paths.forEach(function (p, i) {
        const at = 'data.paths[' + i + ']';
        if (!_vizSpecIsObj(p)) { errors.push(at + ' 必须是对象'); return; }
        if (p.label != null && !_vizSpecIsStr(p.label, 80)) errors.push(at + '.label 过长');
        if (!Array.isArray(p.points) || p.points.length < 2 || p.points.length > 500) {
          errors.push(at + '.points 需要 2~500 个点');
        } else {
          p.points.forEach(function (pt, j) {
            _vizSpecCheckVecPair(pt, at + '.points[' + j + ']', errors, probe);
          });
        }
        if (p.closed != null && typeof p.closed !== 'boolean') errors.push(at + '.closed 必须是布尔值');
        if (p.dashed != null && typeof p.dashed !== 'boolean') errors.push(at + '.dashed 必须是布尔值');
        _vizSpecCheckColor(p.color, at + '.color', errors);
      });
    }
  }
  if (data.field != null) {
    const f = data.field;
    if (!_vizSpecIsObj(f)) {
      errors.push('data.field 必须是对象');
    } else {
      let gridOk = true;
      ['x', 'y'].forEach(function (axis) {
        const a = f[axis];
        if (!_vizSpecIsObj(a) || !_vizSpecIsNum(a.min) || !_vizSpecIsNum(a.max) ||
            !_vizSpecIsNum(a.step) || a.min >= a.max || a.step <= 0) {
          errors.push('data.field.' + axis + ' 需要 min<max 与正 step');
          gridOk = false;
        }
      });
      if (!Array.isArray(f.expr) || f.expr.length !== 2) {
        errors.push('data.field.expr 需要 [Fx, Fy] 两条表达式');
      } else {
        f.expr.forEach(function (expr, i) {
          _vizSpecCheckExprValue(expr, 'data.field.expr[' + i + ']', errors, probe);
        });
      }
      if (f.scale != null && (!_vizSpecIsNum(f.scale) || f.scale <= 0)) {
        errors.push('data.field.scale 必须是正数');
      }
      _vizSpecCheckColor(f.color, 'data.field.color', errors);
      if (gridOk) {
        const nx = Math.floor((f.x.max - f.x.min) / f.x.step) + 1;
        const ny = Math.floor((f.y.max - f.y.min) / f.y.step) + 1;
        if (nx * ny > VIZ_SPEC_MAX_FIELD_ARROWS) {
          errors.push('data.field 网格箭头过多（' + (nx * ny) + ' > ' + VIZ_SPEC_MAX_FIELD_ARROWS + '），请调大 step');
        }
      }
    }
  }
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
  if (spec.layout != null && VIZ_SPEC_LAYOUTS.indexOf(spec.layout) === -1) {
    errors.push('layout 只能是 ' + VIZ_SPEC_LAYOUTS.join(' / '));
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
          _vizSpecCheckColor(s.color, at + '.color', errors);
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
  } else if (spec.template === 'oscillator') {
    const model = spec.model;
    if (!_vizSpecIsObj(model)) {
      errors.push('model 缺失（oscillator 需要指定 spring 或 pendulum）');
    } else {
      const kind = model.kind;
      if (kind !== 'spring' && kind !== 'pendulum') {
        errors.push('model.kind 只能是 spring 或 pendulum');
      }
      if (model.duration != null && (!_vizSpecIsNum(model.duration) || model.duration < 2 || model.duration > 60)) {
        errors.push('model.duration 必须是 2~60 秒');
      }
      const allowed = VIZ_SPEC_OSC_PARAMS[kind];
      if (allowed && Array.isArray(params)) {
        params.forEach(function (p, i) {
          if (p && typeof p.id === 'string' && allowed.indexOf(p.id) === -1) {
            errors.push('parameters[' + i + '].id 不是 ' + kind + ' 模型支持的参数：' + p.id +
              '（可用：' + allowed.join(' / ') + '）');
          }
        });
      }
    }
  } else if (spec.template === 'vector') {
    // 矢量/场表达式允许用 x、y（场图按网格点求值），与参数/派生量共用白名单求值器。
    const vprobe = { x: 0.5, y: 0.5 };
    Object.keys(probe).forEach(function (k) { vprobe[k] = probe[k]; });
    _vizSpecCheckVectorData(spec.data, errors, vprobe);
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
  var FALLBACK_PALETTE = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];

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
  function paletteColor(index) {
    return css('--vz-series-' + (index % 6 + 1), FALLBACK_PALETTE[index % FALLBACK_PALETTE.length]);
  }
  function font(size, weight) {
    return (weight ? weight + ' ' : '') + size + 'px ' + css('--vz-font-ui', 'system-ui,sans-serif');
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
      var color = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(s.color || '')) ? s.color : paletteColor(index);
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
    // 高度交给 CSS（380 / focus 460 / 手机 300），canvas 只同步像素缓冲，
    // 不再写内联高度——否则媒体查询与布局变体会被首帧的内联值锁死。
    var h = Math.max(220, canvas.clientHeight || 380);
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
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
    ctx.font = font(12);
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
      ctx.font = font(12);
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
    if (legend) {
      legend.innerHTML = series.map(function (s) {
        return '<span class="vz-legend-item"><i style="background:' + s.color + '"></i>' + esc(s.label) + '</span>';
      }).join('');
    }
  }
  function updateReadouts() {
    if (!readouts) return;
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
      attributeFilter: ['data-theme', 'data-vz-skin']
    });
  } catch (e) {}
}

// ====== 振动模板运行时（spring / pendulum，会被 String() 嵌进 iframe）======
// 只依赖 SPEC、evalExpr、VZ_WORDS 与浏览器全局。周期/能量由模板算，不让模型填。
function _vizSpecOscRuntime() {
  var canvas = document.getElementById('vzCanvas');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var wrap = canvas.parentNode;
  var legend = document.getElementById('vzLegend');
  var controls = document.getElementById('vzControls');
  var readouts = document.getElementById('vzReadouts');
  var WORDS = (typeof VZ_WORDS === 'object' && VZ_WORDS) ? VZ_WORDS : {};
  var FALLBACK_PALETTE = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];
  var kind = (SPEC.model && SPEC.model.kind) === 'pendulum' ? 'pendulum' : 'spring';
  var params = {};
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function css(name, fallback) {
    var v = '';
    try { v = getComputedStyle(document.body).getPropertyValue(name) || ''; } catch (e) {}
    v = String(v).trim();
    return v || fallback || '';
  }
  function paletteColor(index) {
    return css('--vz-series-' + (index % 6 + 1), FALLBACK_PALETTE[index % FALLBACK_PALETTE.length]);
  }
  function font(size, weight) {
    return (weight ? weight + ' ' : '') + size + 'px ' + css('--vz-font-ui', 'system-ui,sans-serif');
  }
  function fmt(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    var d = (digits == null ? 3 : digits);
    if (Math.abs(v) >= 1000 || (Math.abs(v) > 0 && Math.abs(v) < 0.001)) return v.toExponential(2);
    return String(Number(v.toFixed(d)));
  }
  function fmtAny(v, digits) { return typeof v === 'string' ? v : fmt(v, digits); }
  function num(id, fallback) {
    var v = Number(params[id]);
    return isFinite(v) ? v : fallback;
  }
  function resize() {
    var w = Math.max(240, wrap.clientWidth || 600);
    var h = Math.max(220, canvas.clientHeight || 360);
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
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
  function drawArrow(x1, y1, x2, y2, color, width, dashed, head) {
    var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
    if (!isFinite(len) || len < 0.5) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width || 2;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    var h = Math.min(head || 10, len * 0.45);
    var a = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - h * Math.cos(a - 0.42), y2 - h * Math.sin(a - 0.42));
    ctx.lineTo(x2 - h * Math.cos(a + 0.42), y2 - h * Math.sin(a + 0.42));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  var DEFS = {
    spring: [
      { id: 'm', label: '质量', unit: 'kg', min: 0.2, max: 5, step: 0.1, value: 1 },
      { id: 'k', label: '劲度系数', unit: 'N/m', min: 0.5, max: 20, step: 0.1, value: 4 },
      { id: 'x0', label: '初始位移', unit: 'm', min: -1, max: 1, step: 0.01, value: 0.3 },
      { id: 'v0', label: '初始速度', unit: 'm/s', min: -2, max: 2, step: 0.05, value: 0 },
      { id: 'zeta', label: '阻尼比', unit: '', min: 0, max: 2, step: 0.02, value: 0 }
    ],
    pendulum: [
      { id: 'm', label: '摆球质量', unit: 'kg', min: 0.2, max: 5, step: 0.1, value: 1 },
      { id: 'L', label: '摆长', unit: 'm', min: 0.3, max: 3, step: 0.05, value: 1 },
      { id: 'g', label: '重力加速度', unit: 'm/s²', min: 1, max: 20, step: 0.1, value: 9.8 },
      { id: 'theta0', label: '初始角', unit: '°', min: -80, max: 80, step: 1, value: 20 },
      { id: 'omega0', label: '初始角速度', unit: 'rad/s', min: -2, max: 2, step: 0.05, value: 0 },
      { id: 'zeta', label: '阻尼比', unit: '', min: 0, max: 2, step: 0.02, value: 0 }
    ]
  };
  var defs = DEFS[kind];
  var declared = {};
  (SPEC.parameters || []).forEach(function (p) { declared[p.id] = p; });
  defs.forEach(function (d) {
    var p = declared[d.id];
    if (p) {
      if (isFinite(Number(p.value))) d.value = Number(p.value);
      if (isFinite(Number(p.min)) && isFinite(Number(p.max)) && Number(p.min) < Number(p.max)) {
        d.min = Number(p.min);
        d.max = Number(p.max);
      }
      if (isFinite(Number(p.step)) && Number(p.step) > 0) d.step = Number(p.step);
      if (typeof p.label === 'string' && p.label) d.label = p.label;
      if (typeof p.unit === 'string') d.unit = p.unit;
    }
    params[d.id] = d.value;
  });

  function zeta() { return Math.max(0, Math.min(2, num('zeta', 0))); }
  function omega0() {
    return kind === 'spring'
      ? Math.sqrt(Math.max(1e-9, num('k', 4) / Math.max(1e-9, num('m', 1))))
      : Math.sqrt(Math.max(1e-9, num('g', 9.8) / Math.max(1e-9, num('L', 1))));
  }
  function springState(t) {
    var m = Math.max(1e-9, num('m', 1));
    var k = Math.max(1e-9, num('k', 4));
    var w0 = Math.sqrt(k / m);
    var z = zeta();
    var x0 = num('x0', 0);
    var v0 = num('v0', 0);
    var x, v;
    if (z < 1 - 1e-6) {
      var wd = w0 * Math.sqrt(1 - z * z);
      var a = z * w0;
      var C = x0;
      var D = (v0 + a * x0) / wd;
      var e = Math.exp(-a * t);
      var c = Math.cos(wd * t);
      var s = Math.sin(wd * t);
      x = e * (C * c + D * s);
      v = e * ((-a * C + D * wd) * c + (-a * D - C * wd) * s);
    } else if (z <= 1 + 1e-6) {
      var e2 = Math.exp(-w0 * t);
      x = e2 * (x0 + (v0 + w0 * x0) * t);
      v = e2 * ((v0 + w0 * x0) - w0 * (x0 + (v0 + w0 * x0) * t));
    } else {
      var r1 = -z * w0 + w0 * Math.sqrt(z * z - 1);
      var r2 = -z * w0 - w0 * Math.sqrt(z * z - 1);
      var C1 = (v0 - r2 * x0) / (r1 - r2);
      var C2 = x0 - C1;
      x = C1 * Math.exp(r1 * t) + C2 * Math.exp(r2 * t);
      v = C1 * r1 * Math.exp(r1 * t) + C2 * r2 * Math.exp(r2 * t);
    }
    return { x: x, v: v, t: t };
  }
  var state = { t: 0, theta: 0, omega: 0 };
  function pendReset() {
    state.t = 0;
    state.theta = num('theta0', 20) * Math.PI / 180;
    state.omega = num('omega0', 0);
  }
  function pendulumState(t) {
    if (t < state.t - 1e-9) pendReset();
    var g = Math.max(1e-9, num('g', 9.8));
    var L = Math.max(1e-9, num('L', 1));
    var z = zeta();
    var w0 = Math.sqrt(g / L);
    var target = t;
    var h = 1 / 240;
    var guard = 0;
    function acc(th, om) { return -(g / L) * Math.sin(th) - 2 * z * w0 * om; }
    while (state.t < target - 1e-9 && guard < 4000) {
      guard++;
      var dt = Math.min(h, target - state.t);
      var th = state.theta;
      var om = state.omega;
      var k1t = om, k1o = acc(th, om);
      var k2t = om + 0.5 * dt * k1o, k2o = acc(th + 0.5 * dt * k1t, om + 0.5 * dt * k1o);
      var k3t = om + 0.5 * dt * k2o, k3o = acc(th + 0.5 * dt * k2t, om + 0.5 * dt * k2o);
      var k4t = om + dt * k3o, k4o = acc(th + dt * k3t, om + dt * k3o);
      state.theta = th + dt / 6 * (k1t + 2 * k2t + 2 * k3t + k4t);
      state.omega = om + dt / 6 * (k1o + 2 * k2o + 2 * k3o + k4o);
      state.t += dt;
    }
    return { x: state.theta, v: state.omega, t: target };
  }
  function currentState() { return kind === 'spring' ? springState(state.t) : pendulumState(state.t); }
  function energyOf(s) {
    if (kind === 'spring') {
      return { kinetic: 0.5 * num('m', 1) * s.v * s.v, potential: 0.5 * num('k', 4) * s.x * s.x };
    }
    var L = Math.max(1e-9, num('L', 1));
    return {
      kinetic: 0.5 * num('m', 1) * Math.pow(L * s.v, 2),
      potential: num('m', 1) * num('g', 9.8) * L * (1 - Math.cos(s.x))
    };
  }
  function initialState() {
    return kind === 'spring'
      ? springState(0)
      : { x: num('theta0', 20) * Math.PI / 180, v: num('omega0', 0), t: 0 };
  }
  function exactPendulumPeriod() {
    var L = Math.max(1e-9, num('L', 1));
    var g = Math.max(1e-9, num('g', 9.8));
    var th = Math.abs(num('theta0', 20)) * Math.PI / 180;
    var k = Math.sin(th / 2);
    var a = 1, b = Math.sqrt(Math.max(0, 1 - k * k));
    for (var i = 0; i < 24 && Math.abs(a - b) > 1e-12; i++) {
      var aa = (a + b) / 2;
      b = Math.sqrt(a * b);
      a = aa;
    }
    return 4 * Math.sqrt(L / g) * (Math.PI / (2 * a));
  }
  function periodInfo() {
    var w0 = omega0();
    var z = zeta();
    var category = z < 1 - 1e-6 ? 'under' : (z <= 1 + 1e-6 ? 'critical' : 'over');
    if (kind === 'spring') {
      var T = category === 'under' ? 2 * Math.PI / (w0 * Math.sqrt(1 - z * z)) : NaN;
      return { period: T, small: NaN, frequency: isFinite(T) ? 1 / T : NaN, category: category };
    }
    var small = 2 * Math.PI / w0;
    var period = NaN;
    if (z < 1e-9 && Math.abs(num('omega0', 0)) < 1e-9) period = exactPendulumPeriod();
    else if (category === 'under') period = 2 * Math.PI / (w0 * Math.sqrt(1 - z * z));
    return { period: period, small: small, frequency: isFinite(period) ? 1 / period : NaN, category: category };
  }
  function dampingLabel(c) {
    if (c === 'under') return WORDS.underdamped || '欠阻尼';
    if (c === 'critical') return WORDS.critical || '临界阻尼';
    return WORDS.overdamped || '过阻尼';
  }

  var playing = false;
  var raf = 0;
  var last = 0;
  var reduceMotion = false;
  try { reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
  if (kind === 'pendulum') pendReset();

  function buildControls() {
    if (!controls) return;
    controls.innerHTML = '';
    defs.forEach(function (p) {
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
        resetSim();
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
  function readoutHtml(key, label, unit, value) {
    return '<div class="vz-readout"><span>' + esc(label) + '</span><b data-ro="' + key + '">' +
      fmtAny(value, 3) + '</b><em>' + esc(unit || '') + '</em></div>';
  }
  function buildReadouts() {
    if (!readouts) return;
    var info = periodInfo();
    var e0 = energyOf(initialState());
    var html = '';
    html += readoutHtml('period', WORDS.period || '周期', 's', info.period);
    if (kind === 'pendulum') html += readoutHtml('small', WORDS.smallAnglePeriod || '小角周期', 's', info.small);
    html += readoutHtml('frequency', WORDS.frequency || '频率', 'Hz', info.frequency);
    html += readoutHtml('damping', WORDS.dampingState || '阻尼状态', '', dampingLabel(info.category));
    html += readoutHtml('initialEnergy', WORDS.initialEnergy || '初始机械能', 'J', e0.kinetic + e0.potential);
    html += readoutHtml('kinetic', WORDS.kinetic || '当前动能', 'J', 0);
    html += readoutHtml('potential', WORDS.potential || '当前势能', 'J', 0);
    html += readoutHtml('totalEnergy', WORDS.totalEnergy || '当前机械能', 'J', 0);
    (SPEC.readouts || []).forEach(function (r, i) {
      html += '<div class="vz-readout"><span>' + esc(r.label) + '</span><b data-ro-custom="' + i + '">—</b><em>' +
        esc(r.unit || '') + '</em></div>';
    });
    readouts.innerHTML = html;
    updateReadouts(currentState(), true);
  }
  function setRo(key, value) {
    if (!readouts) return;
    var el = readouts.querySelector('[data-ro="' + key + '"]');
    if (el) el.textContent = fmtAny(value, 3);
  }
  function updateReadouts(s, full) {
    if (!readouts) return;
    if (full) {
      var info = periodInfo();
      var e0 = energyOf(initialState());
      setRo('period', info.period);
      setRo('small', info.small);
      setRo('frequency', info.frequency);
      setRo('damping', dampingLabel(info.category));
      setRo('initialEnergy', e0.kinetic + e0.potential);
      var vars = derivedValues();
      (SPEC.readouts || []).forEach(function (r, i) {
        var el = readouts.querySelector('[data-ro-custom="' + i + '"]');
        if (!el) return;
        var value;
        if (r.expr) { try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; } }
        else value = Number(r.value);
        el.textContent = fmt(value, r.digits);
      });
    }
    var e = energyOf(s);
    setRo('kinetic', e.kinetic);
    setRo('potential', e.potential);
    setRo('totalEnergy', e.kinetic + e.potential);
  }

  function drawEnergyBar(w, h, e) {
    var e0 = energyOf(initialState());
    var total0 = e0.kinetic + e0.potential;
    var total = e.kinetic + e.potential;
    if (!isFinite(total0) || total0 <= 0) return;
    var x = 16, y = h - 24, bw = Math.min(220, w * 0.38), bh = 8;
    var frac = Math.max(0, Math.min(1, total / total0));
    var tw = bw * frac;
    ctx.fillStyle = css('--vz-panel-2', '#1d2633');
    ctx.fillRect(x, y, bw, bh);
    if (tw > 0) {
      var kf = total > 0 ? e.kinetic / total : 0;
      ctx.fillStyle = css('--vz-series-2', '#e0563f');
      ctx.fillRect(x, y, tw * kf, bh);
      ctx.fillStyle = css('--vz-series-3', '#4fd1a5');
      ctx.fillRect(x + tw * kf, y, tw * (1 - kf), bh);
    }
    ctx.fillStyle = css('--vz-muted', '#5b6b80');
    ctx.font = font(11);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText((WORDS.kinetic || '当前动能') + ' / ' + (WORDS.potential || '当前势能'), x, y - 2);
  }

  function draw() {
    var size = resize();
    var w = size.w, h = size.h;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.fillRect(0, 0, w, h);
    var s = currentState();
    var e = energyOf(s);
    var accent = css('--vz-accent', '#2f6fed');
    var warm = css('--vz-series-2', '#e0563f');
    var green = css('--vz-series-3', '#4fd1a5');
    var muted = css('--vz-muted', '#5b6b80');
    ctx.font = font(12);
    if (kind === 'spring') {
      var w0 = omega0();
      var amp = Math.max(0.05, Math.abs(num('x0', 0)) + Math.abs(num('v0', 0)) / w0, Math.abs(s.x));
      var scale = (w * 0.32) / amp;
      var wall = w * 0.12;
      var eq = w * 0.52;
      var mx = eq + s.x * scale;
      var cy = h * 0.46;
      ctx.strokeStyle = css('--vz-grid', '#e8eef7');
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(eq, cy - h * 0.20);
      ctx.lineTo(eq, cy + h * 0.20);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = css('--vz-panel-2', '#1d2633');
      ctx.fillRect(wall - 10, cy - 70, 10, 140);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      var coils = 14, x1 = wall, x2 = Math.max(wall + 20, mx - 22);
      ctx.moveTo(x1, cy);
      for (var i = 1; i <= coils; i++) {
        var px = x1 + (x2 - x1) * i / coils;
        ctx.lineTo(px, cy + (i % 2 ? -12 : 12));
      }
      ctx.lineTo(x2, cy);
      ctx.stroke();
      ctx.fillStyle = css('--vz-panel-2', '#1d2633');
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(mx - 18, cy - 26, 36, 52);
      ctx.fill();
      ctx.stroke();
      drawArrow(eq, cy + 42, mx, cy + 42, warm, 2, false, 8);
      ctx.fillStyle = muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(WORDS.displacement || '位移', (eq + mx) / 2, cy + 46);
      var vlen = Math.max(-1, Math.min(1, s.v / Math.max(0.1, amp * w0))) * 70;
      drawArrow(mx, cy - 46, mx + vlen, cy - 46, green, 2, false, 8);
      ctx.fillStyle = muted;
      ctx.fillText(WORDS.velocity || '速度', mx + vlen / 2, cy - 62);
    } else {
      var pivotX = w / 2, pivotY = h * 0.16;
      var lenPx = Math.min(h * 0.62, w * 0.36);
      var th = s.x;
      var bx = pivotX + Math.sin(th) * lenPx;
      var by = pivotY + Math.cos(th) * lenPx;
      ctx.strokeStyle = css('--vz-grid', '#e8eef7');
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(pivotX, pivotY + lenPx + 18);
      ctx.stroke();
      ctx.setLineDash([]);
      var a0 = Math.PI / 2, a1 = Math.PI / 2 - th;
      ctx.strokeStyle = css('--vz-accent-soft', 'rgba(47,111,237,.14)');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, lenPx * 0.62, Math.min(a0, a1), Math.max(a0, a1));
      ctx.stroke();
      ctx.strokeStyle = css('--vz-axis', '#7d8ca0');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = warm;
      ctx.beginPath();
      ctx.arc(bx, by, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText((WORDS.angle || '角位移') + ' = ' + fmt(th * 180 / Math.PI, 1) + '°', pivotX + 12, pivotY + 18);
      var vs = 30;
      drawArrow(bx, by, bx + Math.cos(th) * s.v * vs, by - Math.sin(th) * s.v * vs, green, 2, false, 8);
    }
    drawEnergyBar(w, h, e);
    if (legend) {
      legend.innerHTML = '<span class="vz-legend-item"><i style="background:' + warm + '"></i>' +
        (WORDS.kinetic || '当前动能') + '</span><span class="vz-legend-item"><i style="background:' + green +
        '"></i>' + (WORDS.potential || '当前势能') + '</span>';
    }
  }

  function resetSim() {
    state.t = 0;
    if (kind === 'pendulum') pendReset();
    last = 0;
    draw();
    updateReadouts(currentState(), true);
  }
  function autoDuration() {
    var w0 = omega0();
    return Math.max(4, Math.min(20, (2 * Math.PI / w0) * 3));
  }
  function tick(now) {
    if (!playing) return;
    if (!last) last = now;
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    state.t += dt;
    var d = Number(SPEC.model && SPEC.model.duration);
    if (!(d >= 2)) d = autoDuration();
    if (state.t > d) resetSim();
    draw();
    updateReadouts(currentState(), false);
    raf = requestAnimationFrame(tick);
  }
  var playBtn = document.getElementById('vzPlay');
  function updatePlayBtn() {
    if (playBtn) playBtn.textContent = playing ? (WORDS.pause || '暂停') : (WORDS.play || '播放');
  }
  function play() {
    if (playing) return;
    playing = true;
    last = 0;
    updatePlayBtn();
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    updatePlayBtn();
    draw();
  }
  function togglePlay() { if (playing) pause(); else play(); }

  buildControls();
  buildReadouts();
  if (playBtn) playBtn.addEventListener('click', togglePlay);
  var resetBtn = document.getElementById('vzReset');
  if (resetBtn) resetBtn.addEventListener('click', resetSim);
  draw();
  updateReadouts(currentState(), true);
  updatePlayBtn();
  if (!reduceMotion) play();
  window.addEventListener('resize', draw);
  if (window.ResizeObserver) {
    try { new ResizeObserver(draw).observe(wrap); } catch (e) {}
  }
  try {
    new MutationObserver(draw).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-vz-skin']
    });
  } catch (e) {}
}

// ====== 矢量模板运行时（会被 String() 嵌进 iframe）======
// 只依赖 SPEC、evalExpr、VZ_WORDS 与浏览器全局。等比例坐标，支持矢量、路径、
// 标注与可选网格矢量场；拖拽/滚轮/双击与 line 模板同一套交互。
function _vizSpecVectorRuntime() {
  var canvas = document.getElementById('vzCanvas');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var wrap = canvas.parentNode;
  var tip = document.getElementById('vzTip');
  var legend = document.getElementById('vzLegend');
  var controls = document.getElementById('vzControls');
  var readouts = document.getElementById('vzReadouts');
  var WORDS = (typeof VZ_WORDS === 'object' && VZ_WORDS) ? VZ_WORDS : {};
  var FALLBACK_PALETTE = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];
  var data = SPEC.data || {};
  var guides = Array.isArray(data.guides) ? data.guides : ['x', 'y'];
  var params = {};
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });
  var vectors = [];
  var paths = [];
  var annotations = [];
  var field = null;
  var view = null;
  var userView = false;
  var drag = null;
  var hover = null;
  var lastT = null;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function css(name, fallback) {
    var v = '';
    try { v = getComputedStyle(document.body).getPropertyValue(name) || ''; } catch (e) {}
    v = String(v).trim();
    return v || fallback || '';
  }
  function paletteColor(index) {
    return css('--vz-series-' + (index % 6 + 1), FALLBACK_PALETTE[index % FALLBACK_PALETTE.length]);
  }
  function colorOf(v, index) {
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(v || '')) ? v : paletteColor(index);
  }
  function font(size, weight) {
    return (weight ? weight + ' ' : '') + size + 'px ' + css('--vz-font-ui', 'system-ui,sans-serif');
  }
  function fmt(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    var d = (digits == null ? 3 : digits);
    if (Math.abs(v) >= 1000 || (Math.abs(v) > 0 && Math.abs(v) < 0.001)) return v.toExponential(2);
    return String(Number(v.toFixed(d)));
  }
  function evalNum(value, vars, xv, yv) {
    if (typeof value === 'number' && isFinite(value)) return value;
    if (typeof value !== 'string' || !value) return NaN;
    var local = {};
    Object.keys(vars).forEach(function (k) { local[k] = vars[k]; });
    local.x = xv == null ? 0 : xv;
    local.y = yv == null ? 0 : yv;
    try { return evalExpr(value, local); } catch (e) { return NaN; }
  }
  function resize() {
    var w = Math.max(240, wrap.clientWidth || 600);
    var h = Math.max(220, canvas.clientHeight || 400);
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  }
  function niceStep(span, count) {
    var raw = span / Math.max(2, count);
    var pow = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var n = raw / pow;
    var step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
    return step || 1;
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
  function drawArrow(x1, y1, x2, y2, color, width, dashed, head, alpha) {
    var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
    if (!isFinite(len) || len < 0.5) return;
    ctx.save();
    if (alpha != null) ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width || 2;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    var h = Math.min(head || 10, len * 0.45);
    var a = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - h * Math.cos(a - 0.42), y2 - h * Math.sin(a - 0.42));
    ctx.lineTo(x2 - h * Math.cos(a + 0.42), y2 - h * Math.sin(a + 0.42));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function buildField(vars) {
    if (!data.field) return null;
    var f = data.field;
    var xs = [], ys = [];
    for (var x = f.x.min; x <= f.x.max + 1e-9; x += f.x.step) xs.push(x);
    for (var y = f.y.min; y <= f.y.max + 1e-9; y += f.y.step) ys.push(y);
    var arrows = [], maxMag = 0;
    xs.forEach(function (xv) {
      ys.forEach(function (yv) {
        var fx = evalNum(f.expr[0], vars, xv, yv);
        var fy = evalNum(f.expr[1], vars, xv, yv);
        if (isFinite(fx) && isFinite(fy)) {
          var mag = Math.sqrt(fx * fx + fy * fy);
          if (mag > maxMag) maxMag = mag;
          arrows.push({ x: xv, y: yv, fx: fx, fy: fy, mag: mag });
        }
      });
    });
    var cell = Math.min(f.x.step, f.y.step);
    var scale = f.scale != null ? Number(f.scale) : (maxMag > 0 ? cell * 0.8 / maxMag : 0);
    return {
      arrows: arrows,
      scale: scale,
      color: colorOf(f.color, 0),
      x0: f.x.min, x1: f.x.max, y0: f.y.min, y1: f.y.max
    };
  }
  function buildAll() {
    var vars = derivedValues();
    vectors = [];
    (data.vectors || []).forEach(function (v, i) {
      var from = v.from ? [evalNum(v.from[0], vars), evalNum(v.from[1], vars)] : [0, 0];
      var to = [evalNum(v.to[0], vars), evalNum(v.to[1], vars)];
      if (!isFinite(from[0]) || !isFinite(from[1]) || !isFinite(to[0]) || !isFinite(to[1])) return;
      vectors.push({
        label: v.label || ('矢量 ' + (i + 1)),
        from: from,
        to: to,
        color: colorOf(v.color, i),
        dashed: !!v.dashed
      });
    });
    paths = [];
    (data.paths || []).forEach(function (p, i) {
      var pts = [];
      (p.points || []).forEach(function (pt) {
        var x = evalNum(pt[0], vars), y = evalNum(pt[1], vars);
        if (isFinite(x) && isFinite(y)) pts.push([x, y]);
      });
      if (pts.length) {
        paths.push({
          label: p.label || '',
          points: pts,
          color: colorOf(p.color, i + vectors.length),
          closed: !!p.closed,
          dashed: !!p.dashed
        });
      }
    });
    annotations = [];
    (data.annotations || []).forEach(function (a) {
      var x = evalNum(a.x, vars), y = evalNum(a.y, vars);
      if (isFinite(x) && isFinite(y)) annotations.push({ x: x, y: y, text: a.text || '' });
    });
    field = buildField(vars);
  }
  function bounds() {
    var xs = [], ys = [];
    vectors.forEach(function (v) {
      xs.push(v.from[0], v.to[0]);
      ys.push(v.from[1], v.to[1]);
    });
    paths.forEach(function (p) {
      p.points.forEach(function (pt) { xs.push(pt[0]); ys.push(pt[1]); });
    });
    annotations.forEach(function (a) { xs.push(a.x); ys.push(a.y); });
    if (field) { xs.push(field.x0, field.x1); ys.push(field.y0, field.y1); }
    var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    xs.forEach(function (x) { if (isFinite(x)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); } });
    ys.forEach(function (y) { if (isFinite(y)) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); } });
    if (!isFinite(x0) || !isFinite(x1) || x0 === x1) { x0 = -1; x1 = 1; }
    if (!isFinite(y0) || !isFinite(y1) || y0 === y1) { y0 = -1; y1 = 1; }
    var xp = (x1 - x0) * 0.14 || 1;
    var yp = (y1 - y0) * 0.14 || 1;
    return { x0: x0 - xp, x1: x1 + xp, y0: y0 - yp, y1: y1 + yp };
  }
  function plotBox(w, h) {
    return { l: 46, r: 24, t: 20, b: 38, w: Math.max(40, w - 70), h: Math.max(40, h - 58) };
  }
  function transform(size, v) {
    var pad = plotBox(size.w, size.h);
    var s = Math.min(pad.w / (v.x1 - v.x0), pad.h / (v.y1 - v.y0));
    var ox = pad.l + (pad.w - (v.x1 - v.x0) * s) / 2;
    var oy = pad.t + (pad.h - (v.y1 - v.y0) * s) / 2;
    return {
      s: s, ox: ox, oy: oy, pad: pad,
      x: function (x) { return ox + (x - v.x0) * s; },
      y: function (y) { return oy + (v.y1 - y) * s; }
    };
  }
  function drawGrid(t, v) {
    var step = niceStep(Math.max(v.x1 - v.x0, v.y1 - v.y0), 8);
    ctx.strokeStyle = css('--vz-grid', '#e8eef7');
    ctx.lineWidth = 1;
    ctx.beginPath();
    var x, y;
    for (x = Math.ceil(v.x0 / step) * step; x <= v.x1; x += step) {
      var px = Math.round(t.x(x)) + 0.5;
      ctx.moveTo(px, t.pad.t);
      ctx.lineTo(px, t.pad.t + t.pad.h);
    }
    for (y = Math.ceil(v.y0 / step) * step; y <= v.y1; y += step) {
      var py = Math.round(t.y(y)) + 0.5;
      ctx.moveTo(t.pad.l, py);
      ctx.lineTo(t.pad.l + t.pad.w, py);
    }
    ctx.stroke();
  }
  function drawAxes(t, v) {
    var axis = css('--vz-axis', '#7d8ca0');
    var muted = css('--vz-muted', '#5b6b80');
    var axisY = t.y(0);
    if (!isFinite(axisY) || axisY < t.pad.t || axisY > t.pad.t + t.pad.h) {
      axisY = v.y0 > 0 ? t.pad.t + t.pad.h : t.pad.t;
    }
    var axisX = t.x(0);
    if (!isFinite(axisX) || axisX < t.pad.l || axisX > t.pad.l + t.pad.w) {
      axisX = v.x0 > 0 ? t.pad.l : t.pad.l + t.pad.w;
    }
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    if (guides.indexOf('x') !== -1) {
      ctx.beginPath();
      ctx.moveTo(t.pad.l, axisY + 0.5);
      ctx.lineTo(t.pad.l + t.pad.w, axisY + 0.5);
      ctx.stroke();
    }
    if (guides.indexOf('y') !== -1) {
      ctx.beginPath();
      ctx.moveTo(axisX + 0.5, t.pad.t);
      ctx.lineTo(axisX + 0.5, t.pad.t + t.pad.h);
      ctx.stroke();
    }
    ctx.fillStyle = muted;
    ctx.font = font(11);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    var stepX = niceStep(v.x1 - v.x0, 8);
    for (var x = Math.ceil(v.x0 / stepX) * stepX; x <= v.x1; x += stepX) {
      if (Math.abs(x) < stepX * 1e-6) continue;
      var px = t.x(x);
      if (px < t.pad.l || px > t.pad.l + t.pad.w) continue;
      ctx.fillText(fmt(x), px, Math.min(t.pad.t + t.pad.h + 4, axisY + 4));
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    var stepY = niceStep(v.y1 - v.y0, 6);
    for (var y = Math.ceil(v.y0 / stepY) * stepY; y <= v.y1; y += stepY) {
      if (Math.abs(y) < stepY * 1e-6) continue;
      var py = t.y(y);
      if (py < t.pad.t || py > t.pad.t + t.pad.h) continue;
      ctx.fillText(fmt(y), Math.max(t.pad.l - 4, axisX - 4), py);
    }
  }
  function draw() {
    if (!view) view = bounds();
    var size = resize();
    var t = transform(size, view);
    lastT = t;
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.fillRect(0, 0, size.w, size.h);
    if (guides.indexOf('grid') !== -1) drawGrid(t, view);
    drawAxes(t, view);
    ctx.font = font(12);
    if (field) {
      field.arrows.forEach(function (a) {
        var x1 = t.x(a.x), y1 = t.y(a.y);
        var x2 = t.x(a.x + a.fx * field.scale), y2 = t.y(a.y + a.fy * field.scale);
        drawArrow(x1, y1, x2, y2, field.color, 1, false, 5, 0.55);
      });
    }
    paths.forEach(function (p) {
      ctx.save();
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 2;
      if (p.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      p.points.forEach(function (pt, i) {
        var x = t.x(pt[0]), y = t.y(pt[1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (p.closed) ctx.closePath();
      ctx.stroke();
      ctx.restore();
    });
    vectors.forEach(function (v) {
      var x1 = t.x(v.from[0]), y1 = t.y(v.from[1]);
      var x2 = t.x(v.to[0]), y2 = t.y(v.to[1]);
      drawArrow(x1, y1, x2, y2, v.color, 2.2, v.dashed, 10);
      ctx.fillStyle = v.color;
      ctx.font = font(12);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(v.label, x2 + 6, y2 - 6);
    });
    annotations.forEach(function (a) {
      var x = t.x(a.x), y = t.y(a.y);
      ctx.fillStyle = css('--vz-accent', '#2f6fed');
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = css('--vz-text', '#172231');
      ctx.font = font(12);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(a.text, x + 6, y - 5);
    });
    if (hover) {
      var hx = t.x(hover.x), hy = t.y(hover.y);
      if (hx >= t.pad.l && hx <= t.pad.l + t.pad.w && hy >= t.pad.t && hy <= t.pad.t + t.pad.h) {
        ctx.strokeStyle = css('--vz-accent', '#2f6fed');
        ctx.globalAlpha = 0.34;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx, t.pad.t);
        ctx.lineTo(hx, t.pad.t + t.pad.h);
        ctx.moveTo(t.pad.l, hy);
        ctx.lineTo(t.pad.l + t.pad.w, hy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
    }
    if (legend) {
      var items = vectors.map(function (v) { return { label: v.label, color: v.color }; })
        .concat(paths.filter(function (p) { return !!p.label; }).map(function (p) {
          return { label: p.label, color: p.color };
        }));
      legend.innerHTML = items.map(function (it) {
        return '<span class="vz-legend-item"><i style="background:' + it.color + '"></i>' + esc(it.label) + '</span>';
      }).join('');
    }
  }
  function updateReadouts(vars) {
    if (!readouts) return;
    readouts.innerHTML = (SPEC.readouts || []).map(function (r) {
      var value;
      if (r.expr) { try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; } }
      else value = Number(r.value);
      return '<div class="vz-readout"><span>' + esc(r.label) + '</span><b>' + fmt(value, r.digits) +
        '</b><em>' + esc(r.unit || '') + '</em></div>';
    }).join('');
  }
  function buildControls() {
    if (!controls) return;
    controls.innerHTML = '';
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
        buildAll();
        updateReadouts(derivedValues());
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
  function hideTip() {
    if (tip) tip.style.display = 'none';
    hover = null;
  }
  function showTip(px, py) {
    if (!tip || !hover) return;
    var html = '<div class="vz-tip-x">x = ' + fmt(hover.x) + '　y = ' + fmt(hover.y) + '</div>';
    if (lastT) {
      var best = null, bestD = Infinity;
      vectors.forEach(function (v) {
        var dx = lastT.x(v.to[0]) - px, dy = lastT.y(v.to[1]) - py;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) { bestD = d; best = v; }
      });
      if (best && bestD < 20) {
        html += '<div class="vz-tip-row"><i style="background:' + best.color + '"></i><span>' +
          esc(best.label) + '</span></div>';
      }
    }
    tip.innerHTML = html;
    tip.style.display = 'block';
    var w = wrap.clientWidth || 600;
    var tw = tip.offsetWidth || 150;
    var left = px + 14;
    if (left + tw > w - 4) left = px - tw - 14;
    if (left < 4) left = 4;
    tip.style.left = left + 'px';
    tip.style.top = Math.max(4, py + 12) + 'px';
  }
  function onMove(e) {
    if (!view) return;
    var rect = canvas.getBoundingClientRect();
    var px = e.clientX - rect.left;
    var py = e.clientY - rect.top;
    if (drag) {
      e.preventDefault();
      var t = transform({ w: rect.width, h: rect.height }, drag.view);
      var dx = (e.clientX - drag.x) / t.s;
      var dy = (e.clientY - drag.y) / t.s;
      view = {
        x0: drag.view.x0 - dx,
        x1: drag.view.x1 - dx,
        y0: drag.view.y0 + dy,
        y1: drag.view.y1 + dy
      };
      userView = true;
      draw();
      return;
    }
    var t2 = transform({ w: rect.width, h: rect.height }, view);
    var pad = t2.pad;
    if (px < pad.l || px > pad.l + pad.w || py < pad.t || py > pad.t + pad.h) {
      if (hover) { hideTip(); draw(); }
      return;
    }
    hover = {
      x: view.x0 + (px - t2.ox) / t2.s,
      y: view.y1 - (py - t2.oy) / t2.s
    };
    draw();
    showTip(px, py);
  }
  function install() {
    canvas.addEventListener('pointerdown', function (e) {
      if (!view) return;
      drag = { x: e.clientX, y: e.clientY, view: { x0: view.x0, x1: view.x1, y0: view.y0, y1: view.y1 } };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      canvas.classList.add('is-dragging');
    });
    canvas.addEventListener('pointermove', onMove);
    var endDrag = function () {
      drag = null;
      try { canvas.classList.remove('is-dragging'); } catch (e) {}
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', function () { if (hover) { hideTip(); draw(); } });
    canvas.addEventListener('dblclick', function () {
      userView = false;
      view = bounds();
      draw();
    });
    canvas.addEventListener('wheel', function (e) {
      if (!view) return;
      var rect = canvas.getBoundingClientRect();
      var t = transform({ w: rect.width, h: rect.height }, view);
      var pad = t.pad;
      var px = e.clientX - rect.left;
      var py = e.clientY - rect.top;
      if (px < pad.l || px > pad.l + pad.w || py < pad.t || py > pad.t + pad.h) return;
      e.preventDefault();
      var xv = view.x0 + (px - t.ox) / t.s;
      var yv = view.y1 - (py - t.oy) / t.s;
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
    var reset = document.getElementById('vzReset');
    if (reset) {
      reset.addEventListener('click', function () {
        userView = false;
        view = bounds();
        if (tip) tip.style.display = 'none';
        draw();
      });
    }
    window.addEventListener('resize', draw);
    if (window.ResizeObserver) {
      try { new ResizeObserver(draw).observe(wrap); } catch (e) {}
    }
    try {
      new MutationObserver(draw).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-vz-skin']
      });
    } catch (e) {}
  }

  buildAll();
  view = bounds();
  buildControls();
  updateReadouts(derivedValues());
  draw();
  install();
}

function _vizSpecJsonForScript(spec) {
  return JSON.stringify(spec)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function _vizSpecThemeAttrsSafe() {
  if (typeof vizThemeAttrs === 'function') {
    try { return vizThemeAttrs(); } catch (e) {}
  }
  return { theme: 'dark', skin: 'aurora' };
}

function _vizSpecThemeCssSafe() {
  if (typeof vizThemeCss === 'function') {
    try { return vizThemeCss(); } catch (e) {}
  }
  return ':root{--vz-bg:#f5f7fb;--vz-panel:#fff;--vz-panel-2:#eef3fb;--vz-text:#172231;--vz-muted:#5b6b80;--vz-border:#d9e2ee;--vz-grid:#e8eef7;--vz-axis:#7d8ca0;--vz-accent:#2f6fed;--vz-accent-soft:rgba(47,111,237,.12);--vz-shadow:0 8px 24px rgba(23,34,49,.08);--vz-series-1:#2f6fed;--vz-series-2:#e0563f;--vz-series-3:#1f9d74;--vz-series-4:#8a5cf6;--vz-series-5:#d08a00;--vz-series-6:#0f8fa8;--vz-font-ui:system-ui,sans-serif;--vz-font-display:var(--vz-font-ui);--vz-font-mono:ui-monospace,monospace;--vz-radius:12px;--vz-radius-sm:8px;--vz-glow:none}';
}

function _vizSpecLayoutOf(spec) {
  if (VIZ_SPEC_LAYOUTS.indexOf(spec.layout) !== -1) return spec.layout;
  const tpl = VIZ_SPEC_TEMPLATES[spec.template];
  return (tpl && tpl.defaultLayout) || 'stack';
}

function _vizSpecBaseCss() {
  return [
    '*{box-sizing:border-box}',
    'body{margin:0;padding:14px;background:var(--vz-bg);color:var(--vz-text);font:14px/1.55 var(--vz-font-ui)}',
    '.vz-wrap{max-width:1080px;margin:0 auto}',
    '.vz-head h1{margin:0 0 2px;font:600 20px/1.3 var(--vz-font-display);letter-spacing:.01em}',
    '.vz-sub{margin:0 0 12px;color:var(--vz-muted);font-size:12px}',
    '.vz-main{display:grid;gap:10px;align-items:start;margin-bottom:10px}',
    '.vz-layout-split .vz-main{grid-template-columns:minmax(0,1.62fr) minmax(250px,.92fr)}',
    '.vz-layout-focus .vz-main,.vz-layout-stack .vz-main{grid-template-columns:1fr}',
    '.vz-side{display:flex;flex-direction:column;gap:10px;min-width:0}',
    '.vz-layout-stack .vz-side{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}',
    '.vz-layout-focus .vz-side{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}',
    '.vz-side>.vz-panel,.vz-side>.vz-controls-wrap,.vz-side>.vz-readouts-wrap{margin-bottom:0}',
    '.vz-figure{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}',
    '.vz-block,.vz-panel,.vz-controls-wrap,.vz-readouts-wrap{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:var(--vz-radius);padding:9px 11px;box-shadow:var(--vz-shadow)}',
    '.vz-block h2,.vz-panel h2,.vz-controls-wrap h2,.vz-readouts-wrap h2{margin:0 0 4px;font-size:12px;font-weight:600;color:var(--vz-muted);letter-spacing:.02em}',
    '.vz-block p{margin:0;font-size:13px}',
    '.vz-block ol{margin:0;padding-left:18px;font-size:13px}',
    '.vz-quiz{border-color:color-mix(in srgb,var(--vz-accent) 35%,var(--vz-border));background:var(--vz-accent-soft)}',
    '.vz-stage,.vz-chartbox{background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:var(--vz-radius);padding:8px 10px 10px;box-shadow:var(--vz-shadow)}',
    '.vz-chart-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 4px;color:var(--vz-muted);font-size:12px;flex-wrap:wrap}',
    '.vz-chart-toolbar button{border:1px solid var(--vz-border);background:var(--vz-panel-2);color:var(--vz-text);border-radius:calc(var(--vz-radius-sm) - 2px);padding:3px 10px;font:inherit;cursor:pointer}',
    '.vz-chart-toolbar button:hover{border-color:var(--vz-accent);color:var(--vz-accent)}',
    '.vz-toolbar-actions{display:inline-flex;gap:6px}',
    '.vz-canvas-wrap{position:relative;width:100%;overflow:hidden;border-radius:var(--vz-radius-sm)}',
    '#vzCanvas{display:block;width:100%;height:380px;touch-action:none;cursor:crosshair}',
    '.vz-stage-osc #vzCanvas{height:360px}',
    '.vz-stage-vec #vzCanvas{height:400px}',
    '.vz-layout-focus #vzCanvas{height:460px}',
    '#vzCanvas.is-dragging{cursor:grabbing}',
    '.vz-tip{display:none;position:absolute;z-index:2;min-width:120px;max-width:240px;background:var(--vz-panel);border:1px solid var(--vz-border);border-radius:var(--vz-radius-sm);box-shadow:var(--vz-shadow);padding:6px 8px;font-size:12px;pointer-events:none}',
    '.vz-tip-x{color:var(--vz-muted);margin-bottom:3px}',
    '.vz-tip-row{display:flex;align-items:center;gap:5px}',
    '.vz-tip-row i{width:7px;height:7px;border-radius:50%;flex:0 0 auto}',
    '.vz-tip-row span{flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.vz-tip-row b{font-variant-numeric:tabular-nums}',
    '.vz-legend{display:flex;flex-wrap:wrap;gap:10px;margin:4px 2px 0;color:var(--vz-muted);font-size:12px}',
    '.vz-legend-item{display:inline-flex;align-items:center;gap:5px}',
    '.vz-legend-item i{width:9px;height:9px;border-radius:2px}',
    '.vz-control{display:block;margin:0 0 7px}',
    '.vz-control:last-child{margin-bottom:0}',
    '.vz-control-head{display:flex;align-items:baseline;gap:5px;font-size:13px}',
    '.vz-control-head em{color:var(--vz-muted);font-style:normal;font-size:12px}',
    '.vz-control-head code{margin-left:auto;color:var(--vz-muted);font-size:11px}',
    '.vz-control-line{display:flex;align-items:center;gap:9px;margin-top:2px}',
    '.vz-control input[type=range]{flex:1 1 auto;accent-color:var(--vz-accent);min-width:80px}',
    '.vz-control output{min-width:52px;text-align:right;font-variant-numeric:tabular-nums;font-size:12px;color:var(--vz-muted)}',
    '.vz-readouts{display:flex;flex-wrap:wrap;gap:8px}',
    '.vz-readout{display:flex;align-items:baseline;gap:5px;background:var(--vz-panel-2);border-radius:var(--vz-radius-sm);padding:5px 9px;font-size:12px}',
    '.vz-readout span{color:var(--vz-muted)}',
    '.vz-readout b{font-size:15px;font-variant-numeric:tabular-nums}',
    '.vz-readout em{color:var(--vz-muted);font-style:normal}',
    '.vz-formula{font-size:15px;text-align:center;margin:3px 0;overflow-x:auto}',
    '.vz-symbols table{width:100%;border-collapse:collapse;font-size:12px}',
    '.vz-symbols th,.vz-symbols td{text-align:left;padding:3px 6px;border-bottom:1px solid var(--vz-border)}',
    '.vz-symbols th{color:var(--vz-muted);font-weight:600}',
    '.vz-tex{font-family:var(--vz-font-mono)}',
    '.vz-terms dl{margin:0}',
    '.vz-term{display:grid;grid-template-columns:max-content 1fr;gap:8px;font-size:12px;margin:3px 0}',
    '.vz-term dt{font-weight:600}',
    '.vz-term dd{margin:0;color:var(--vz-muted)}',
    '@media(max-width:760px){.vz-main{grid-template-columns:1fr!important}.vz-side,.vz-layout-focus .vz-side,.vz-layout-stack .vz-side{display:flex!important}}',
    '@media(max-width:640px){#vzCanvas{height:300px!important}.vz-figure{grid-template-columns:1fr}body{padding:10px}.vz-head h1{font-size:18px}}'
  ].join('\n');
}

function _vizSpecStageHtml(spec, tpl) {
  const stageClass = spec.template === 'oscillator' ? ' vz-stage-osc'
    : (spec.template === 'vector' ? ' vz-stage-vec' : ' vz-stage-line');
  if (spec.template === 'oscillator') {
    return '<section class="vz-stage vz-chartbox' + stageClass + '">'
      + '<div class="vz-chart-toolbar"><span>' + VIZ_UI_WORDS.oscHint + '</span>'
      + '<span class="vz-toolbar-actions"><button type="button" id="vzPlay">' + VIZ_UI_WORDS.play + '</button>'
      + '<button type="button" id="vzReset">' + VIZ_UI_WORDS.replay + '</button></span></div>'
      + '<div class="vz-canvas-wrap"><canvas id="vzCanvas"></canvas></div>'
      + _vizSpecLegendHtml() + '</section>';
  }
  return '<section class="vz-stage vz-chartbox' + stageClass + '">'
    + '<div class="vz-chart-toolbar"><span>' + VIZ_UI_WORDS.panZoomHint + '</span>'
    + '<button type="button" id="vzReset">' + VIZ_UI_WORDS.reset + '</button></div>'
    + '<div class="vz-canvas-wrap"><canvas id="vzCanvas"></canvas><div id="vzTip" class="vz-tip"></div></div>'
    + _vizSpecLegendHtml() + '</section>';
}

function _vizSpecSideHtml(spec, tpl) {
  return _vizSpecControlsHtml(spec, tpl) + _vizSpecReadoutsHtml(spec, tpl) + _vizSpecRefsHtml(spec);
}

function vizSpecRenderHtml(spec) {
  const check = vizSpecValidate(spec);
  if (!check.ok) return vizSpecRenderErrorHtml(check.errors.join('；'), JSON.stringify(spec));
  const tpl = VIZ_SPEC_TEMPLATES[spec.template] || { label: spec.template, defaultLayout: 'stack' };
  const layout = _vizSpecLayoutOf(spec);
  const attrs = _vizSpecThemeAttrsSafe();
  const title = _vizSpecEsc(spec.title);
  const json = _vizSpecJsonForScript(spec);
  const words = _vizSpecJsonForScript(
    (typeof VIZ_UI_WORDS === 'object' && VIZ_UI_WORDS) ? VIZ_UI_WORDS : {}
  );
  const runtime = spec.template === 'oscillator' ? String(_vizSpecOscRuntime)
    : (spec.template === 'vector' ? String(_vizSpecVectorRuntime) : String(_vizSpecRuntime));
  const evaluator = String(_vizSpecEvalExpr);
  return '<!DOCTYPE html>\n<html lang="zh-CN" data-theme="' + attrs.theme + '" data-vz-skin="' + attrs.skin + '">\n<head>\n'
    + '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + title + '</title>\n<style>\n'
    + _vizSpecThemeCssSafe() + '\n' + _vizSpecBaseCss() + '\n'
    + '</style>\n</head>\n<body>\n'
    + '<div class="vz-wrap vz-layout-' + layout + '">'
    + '<header class="vz-head"><h1>' + title + '</h1><p class="vz-sub">交互式图表 · ' +
      _vizSpecEsc(tpl.label) + ' · schema v' + VIZ_SPEC_SCHEMA_VERSION + '</p></header>'
    + '<div class="vz-main">' + _vizSpecStageHtml(spec, tpl)
    + '<aside class="vz-side">' + _vizSpecSideHtml(spec, tpl) + '</aside></div>'
    + _vizSpecFigureHtml(spec)
    + '</div>\n<script>(function(){\n'
    + 'var SPEC=' + json + ';\n'
    + 'var VZ_WORDS=' + words + ';\n'
    + 'var evalExpr=' + evaluator + ';\n'
    + '(' + runtime + ')();\n'
    + '})();</script>\n</body>\n</html>';
}

function vizSpecRenderErrorHtml(error, raw) {
  const msg = _vizSpecEsc(error || '内容单格式有误');
  const source = _vizSpecEsc(String(raw || '').slice(0, 2000));
  const attrs = _vizSpecThemeAttrsSafe();
  return '<!DOCTYPE html>\n<html lang="zh-CN" data-theme="' + attrs.theme + '" data-vz-skin="' + attrs.skin + '"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>可视化内容单有误</title>'
    + '<style>' + _vizSpecThemeCssSafe()
    + 'body{margin:0;padding:16px;background:var(--vz-bg);color:var(--vz-text);font:14px/1.6 var(--vz-font-ui)}'
    + '.vz-error{max-width:760px;margin:0 auto;background:var(--vz-panel);border:1px solid var(--vz-warm,#b23a2a);border-radius:var(--vz-radius);padding:14px 16px;box-shadow:var(--vz-shadow)}'
    + 'h1{font-size:17px;margin:0 0 6px;color:var(--vz-warm,#b23a2a)}'
    + 'p{margin:6px 0}.vz-hint{color:var(--vz-muted);font-size:13px}'
    + 'pre{white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;background:var(--vz-panel-2);border-radius:var(--vz-radius-sm);padding:8px;font-size:12px}'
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
