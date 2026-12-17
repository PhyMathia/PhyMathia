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
// 模板失败诊断（2026-12-13）：localStorage 最多存 20 条；设置页可复制/下载。
// config.js 有同名常量；预览/冒烟沙箱不载 config 时退回同值字面量。
const VIZ_SPEC_ERROR_STORAGE_KEY = 'phymathia_viz_spec_errors';
const VIZ_SPEC_ERROR_MAX = 20;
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
// vector（几何与矢量，含矢量场）。P2（2026-12-14）加第四类 mechanism（机构与传动：
// 齿轮对 / 曲柄滑块 / 四连杆）。未登记的模板一律按「未实现」拒绝并回退旧 HTML。
const VIZ_SPEC_TEMPLATES = {
  line: { label: '函数与数据曲线', status: 'ready', defaultLayout: 'stack' },
  oscillator: {
    label: '振动与波',
    status: 'ready',
    defaultLayout: 'split',
    autoControls: true,
    hasBuiltinReadouts: true
  },
  vector: { label: '几何与矢量', status: 'ready', defaultLayout: 'split' },
  mechanism: {
    label: '机构与传动',
    status: 'ready',
    defaultLayout: 'split',
    autoControls: true,
    hasBuiltinReadouts: true
  }
};
// 振动模板的固定参数 id：模型只能填这些，模板据此算运动、周期与能量。
const VIZ_SPEC_OSC_PARAMS = {
  spring: ['m', 'k', 'x0', 'v0', 'zeta'],
  pendulum: ['m', 'L', 'g', 'theta0', 'omega0', 'zeta']
};
// 机构模板的固定参数 id：三类平面机构各自一套，模板据此算几何与读数。
// gears：模数 mm / 齿数 / 压力角 ° / 主动轮转速 r/min；中心距由模板按 m(z1+z2)/2 算。
const VIZ_SPEC_MECH_PARAMS = {
  gears: ['m', 'z1', 'z2', 'alpha', 'rpm'],
  'slider-crank': ['r', 'l', 'rpm'],
  'four-bar': ['a', 'b', 'c', 'd', 'rpm']
};
// 第 3 步（2026-12-13）：模板版本单独记账。schema_version 管字段格式，
// template_version 管同一模板的渲染升级；旧内容单没有这个字段时按 1 处理。
const VIZ_SPEC_TEMPLATE_VERSIONS = { line: 1, oscillator: 1, vector: 1, mechanism: 1 };
// 内置模型的固定 id → 国际单位。与 docs 契约 3.6 同表；模板按 SI 计算，
// 除非模型明确换算，否则单位不匹配就是错单（自动修正常见缺省/别名）。
const VIZ_SPEC_OSC_UNITS = {
  m: 'kg', k: 'N/m', x0: 'm', v0: 'm/s', zeta: '',
  L: 'm', g: 'm/s²', theta0: '°', omega0: 'rad/s'
};
// 内置模型的物理合理范围：滑块量程可以窄，但值不能跑到负质量/负摆长之外。
const VIZ_SPEC_OSC_PHYS = {
  m: [0.01, 100], k: [0.0001, 1e6], x0: [-100, 100], v0: [-1000, 1000], zeta: [0, 2],
  L: [0.01, 100], g: [0.01, 100], theta0: [-90, 90], omega0: [-100, 100]
};
// 模板自带读数（振动模板）：内容单重复填写这些词＝重复 UI，自动删除。
const VIZ_SPEC_OSC_BUILTIN_READOUTS = [
  '周期', '频率', '阻尼状态', '初始机械能', '当前动能', '当前势能', '当前机械能', '小角周期'
];
// 机构模板的固定 id → 单位与物理合理范围。齿数是无量纲整数，转速用 r/min。
const VIZ_SPEC_MECH_UNITS = {
  m: 'mm', z1: '', z2: '', alpha: '°', rpm: 'r/min',
  r: 'mm', l: 'mm', a: 'mm', b: 'mm', c: 'mm', d: 'mm'
};
const VIZ_SPEC_MECH_PHYS = {
  m: [0.2, 50], z1: [5, 200], z2: [5, 200], alpha: [10, 35], rpm: [0, 1200],
  r: [1, 500], l: [2, 2000],
  a: [1, 1000], b: [1, 2000], c: [1, 1000], d: [1, 2000]
};
// 机构模板自带读数：传动比/中心距/转速/节线速度，行程/连杆比/最大速度，类型/摆角。
// 内容单重复填写这些词会被自动删除，避免同一读数出现两次。
const VIZ_SPEC_MECH_BUILTIN_READOUTS = [
  '传动比', '中心距', '从动轮转速', '节线速度',
  '行程', '连杆比', '滑块最大速度',
  '机构类型', '摇杆摆角'
];
// 常见物理量 → 期望单位。只认“标签去掉尾部符号”后的精确词，避免把
// “概率密度”误判成密度。自动修复只填补缺失；明确写错时留给一致性检查报错。
const VIZ_SPEC_LABEL_UNITS = {
  '质量': 'kg', '劲度系数': 'N/m', '弹簧常数': 'N/m', '摆长': 'm', '长度': 'm',
  '重力加速度': 'm/s²', '加速度': 'm/s²', '阻尼比': '', '阻尼系数': 's^-1',
  '角频率': 'rad/s', '固有角频率': 'rad/s', '频率': 'Hz', '周期': 's', '时间': 's',
  '时间常数': 's', '衰减时间常数': 's', '初始位移': 'm', '位移': 'm', '振幅': 'm',
  '初始振幅': 'm', '距离': 'm', '深度': 'm', '高度': 'm', '波长': 'm',
  '速度': 'm/s', '速率': 'm/s', '切向分量': 'm/s', '法向分量': 'm/s', '波速': 'm/s',
  '力': 'N', '动能': 'J', '势能': 'J', '机械能': 'J', '能量': 'J', '功': 'J',
  '方向角': '°', '角度': '°', '相位': 'rad', '初相位': 'rad', '角位移': 'rad',
  '压强': 'Pa', '密度': 'kg/m³', '温度': 'K', '电荷': 'C', '电荷量': 'C',
  '电压': 'V', '电流': 'A', '电阻': 'Ω', '功率': 'W', '磁感应强度': 'T'
};
const VIZ_SPEC_DIMENSIONLESS_UNITS = ['', '%', '‰', '1'];
// 卡片渲染元数据：render.js 把「内容单原文 + 修复后的 spec」挂在 vizId 上，
// Φ 改内容单时可直接定位到原回答里的 <viz-spec> 块（刷新后还能从 HTML 里恢复）。
const _vizSpecCardMeta = Object.create(null);

function vizSpecRegisterCard(vizId, meta) {
  if (!vizId || !meta || !meta.spec) return;
  _vizSpecCardMeta[vizId] = { spec: meta.spec, raw: String(meta.raw || '') };
}

function vizSpecCardMetaFor(vizId) {
  return _vizSpecCardMeta[vizId] || null;
}

function _vizSpecClone(v) {
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
}

function _vizSpecNum(v) {
  return (typeof v === 'number' && isFinite(v)) ? v : null;
}

function _vizSpecRound(v, digits) {
  const p = Math.pow(10, digits == null ? 3 : digits);
  return Math.round(v * p) / p;
}

function _vizSpecNiceStep(min, max) {
  const span = Math.abs((max == null ? 1 : max) - (min == null ? 0 : min));
  if (!isFinite(span) || span <= 0) return 0.01;
  const raw = span / 100;
  const pow = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
  const n = raw / pow;
  return _vizSpecRound((n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow, 6);
}

// 标签规范化：去掉括号注、空格与尾部符号（“初始振幅 A” → “初始振幅”）。
function _vizSpecLabelKey(label) {
  return String(label == null ? '' : label).trim()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s·\/]+/g, '')
    .replace(/[A-Za-zΑ-ωα-ω_\\][A-Za-z0-9_\\^{}]*$/, '')
    .trim();
}

function _vizSpecTexKey(tex) {
  return String(tex == null ? '' : tex).trim()
    .replace(/^\\+/, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, '')
    .replace(/_(.)/g, '$1');
}

// 单位比较前先归一：s^-1 / s^{-1} / s⁻¹ 视为同一个单位，m/s^2 / m/s² 同理。
function _vizSpecUnitKey(unit) {
  return String(unit == null ? '' : unit).trim()
    .replace(/[{}]/g, '')
    .replace(/\s+/g, '')
    .replace(/²/g, '2')
    .replace(/³/g, '3')
    .replace(/⁻¹/g, '-1')
    .replace(/\^/g, '')
    .replace(/\*/g, '·');
}

function _vizSpecUnitSyntaxError(unit) {
  if (unit == null || unit === '') return '';
  if (typeof unit !== 'string') return '单位必须是字符串';
  const s = unit.trim();
  if (!s) return '';
  if (s.length > 24) return '单位过长（最多 24 个字符）';
  if (/[\u4e00-\u9fff]/.test(s)) return '单位不要用中文，请用国际符号（如 m、kg、N/m）';
  if (!/^[A-Za-zµμΩ°%‰⋅·\s\^\-\d\/²³(){}*]+$/.test(s)) return '单位含有无法识别的字符';
  return '';
}

function _vizSpecExpectedUnitForParameter(p, template) {
  if (!p || typeof p !== 'object') return null;
  // 固定 id 的单位只在对应的内置模型成立：line 里的 m 可能表示米，不能按质量 kg 判。
  if (template === 'oscillator' && VIZ_SPEC_OSC_UNITS[p.id] != null) return VIZ_SPEC_OSC_UNITS[p.id];
  if (template === 'mechanism' && VIZ_SPEC_MECH_UNITS[p.id] != null) return VIZ_SPEC_MECH_UNITS[p.id];
  const key = _vizSpecLabelKey(p.label);
  return Object.prototype.hasOwnProperty.call(VIZ_SPEC_LABEL_UNITS, key) ? VIZ_SPEC_LABEL_UNITS[key] : null;
}

function _vizSpecUnitMismatch(expected, actual) {
  if (expected == null) return false;
  const e = _vizSpecUnitKey(expected);
  const a = _vizSpecUnitKey(actual);
  if (e === a) return false;
  if (e === '' && VIZ_SPEC_DIMENSIONLESS_UNITS.indexOf(a) !== -1) return false;
  return true;
}

function _vizSpecDerivedDeps(expr) {
  const out = [];
  String(expr == null ? '' : expr).replace(/[A-Za-z_][A-Za-z0-9_]*/g, function (name) {
    if (['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh',
      'exp', 'log', 'ln', 'log10', 'sqrt', 'abs', 'pow', 'min', 'max',
      'floor', 'ceil', 'round', 'sign', 'pi', 'e'].indexOf(name) === -1) {
      out.push(name);
    }
    return name;
  });
  return out;
}

// 派生量按依赖顺序排一遍：模型先写 readout 引用、后写 derived 是常见笔误，
// 运行期按数组顺序求值，不排就会显示“—”。环状依赖保持原顺序，交给校验报错。
function _vizSpecOrderDerived(list, changes) {
  if (!Array.isArray(list) || list.length < 2) return list;
  const byId = Object.create(null);
  list.forEach(function (d) { if (d && typeof d.id === 'string') byId[d.id] = d; });
  const deps = Object.create(null);
  list.forEach(function (d) {
    if (!d || typeof d.id !== 'string') return;
    const names = _vizSpecDerivedDeps(d.expr);
    deps[d.id] = names.filter(function (n) { return n !== d.id && byId[n]; });
  });
  const done = Object.create(null);
  const out = [];
  let changed = false;
  const visit = function (d, stack) {
    if (!d || !d.id || done[d.id]) return;
    if (stack[d.id]) return;
    stack[d.id] = true;
    (deps[d.id] || []).forEach(function (dep) { visit(byId[dep], stack); });
    stack[d.id] = false;
    if (done[d.id]) return;
    done[d.id] = true;
    out.push(d);
  };
  list.forEach(function (d) { visit(d, Object.create(null)); });
  list.forEach(function (d) { if (d && !done[d.id]) out.push(d); });
  if (out.length !== list.length) return list;
  for (let i = 0; i < list.length; i++) if (out[i] !== list[i]) { changed = true; break; }
  if (changed) changes.push('derived 已按依赖顺序重排');
  return out;
}

// ====== 第 3 步：自动修复（最多一次，纯本地、确定性） ======
// 只修“有唯一合理答案”的问题：缺单位、值越界、source 缺失、重复读数、
// JSON 里混进 $ 定界符、派生量顺序、过密场网格。修不了的（缺 title/figure、
// 未知模板、未知变量）仍交给严格校验并回落到旧 HTML。
function vizSpecRepair(spec) {
  const changes = [];
  if (!_vizSpecIsObj(spec)) return { spec: spec, changes: changes };
  const out = _vizSpecClone(spec);

  if (out.schema_version == null) { out.schema_version = VIZ_SPEC_SCHEMA_VERSION; changes.push('补 schema_version=1'); }
  if (typeof out.title === 'string') {
    const t = out.title.trim();
    if (t.length > 120) { out.title = t.slice(0, 120); changes.push('title 超过 120 字，已截断'); }
    else if (t !== out.title) out.title = t;
  }
  if (out.layout != null && VIZ_SPEC_LAYOUTS.indexOf(out.layout) === -1) {
    delete out.layout;
    changes.push('layout 非法，已改回模板默认布局');
  }

  const fig = out.figure;
  if (_vizSpecIsObj(fig)) {
    ['what', 'formula_link', 'quiz'].forEach(function (k) {
      if (typeof fig[k] === 'string') fig[k] = fig[k].trim();
    });
    if (typeof fig.how === 'string') { fig.how = [fig.how]; changes.push('figure.how 由字符串改为数组'); }
    if (Array.isArray(fig.how)) {
      const how = fig.how.map(function (x) { return typeof x === 'string' ? x.trim() : x; })
        .filter(function (x) { return typeof x === 'string' && !!x; }).slice(0, 8);
      if (JSON.stringify(how) !== JSON.stringify(fig.how)) { fig.how = how; changes.push('figure.how 已去除空项/截到 8 条'); }
    }
  }

  if (Array.isArray(out.formula)) {
    const list = out.formula.map(function (f) {
      return String(f == null ? '' : f).trim()
        .replace(/^\$+/, '').replace(/\$+$/, '')
        .replace(/^\\[([]/, '').replace(/\\[)\]]$/, '')
        .trim();
    }).filter(function (f) { return !!f; }).slice(0, 8);
    if (JSON.stringify(list) !== JSON.stringify(out.formula)) { out.formula = list; changes.push('formula 已去掉 $ 定界符/空项'); }
  }

  // ---- 参数：范围、步长、值、单位 ----
  if (Array.isArray(out.parameters)) {
    const seen = Object.create(null);
    const list = [];
    out.parameters.forEach(function (p, i) {
      if (!_vizSpecIsObj(p)) { changes.push('parameters[' + i + '] 不是对象，已删除'); return; }
      if (typeof p.label === 'string') p.label = p.label.trim();
      if (typeof p.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.id)) {
        changes.push('parameters[' + i + '].id 非法，已删除');
        return;
      }
      if (seen[p.id]) { changes.push('参数 id 重复：' + p.id + '，已删除后一条'); return; }
      seen[p.id] = true;
      let min = _vizSpecNum(p.min), max = _vizSpecNum(p.max);
      let step = _vizSpecNum(p.step), value = _vizSpecNum(p.value);
      if (min != null && max != null && min >= max) {
        const t = min; min = max; max = t;
        p.min = min; p.max = max;
        changes.push('parameters.' + p.id + ' 的 min/max 已交换');
      }
      if (step != null && step <= 0) {
        step = _vizSpecNiceStep(min, max);
        p.step = step;
        changes.push('parameters.' + p.id + ' 的 step 非法，已改为 ' + step);
      }
      if (value != null && min != null && max != null) {
        const clamped = Math.min(max, Math.max(min, value));
        if (clamped !== value) {
          value = clamped;
          p.value = value;
          changes.push('parameters.' + p.id + ' 的 value 超出范围，已夹到 ' + value);
        }
      }
      if (out.template === 'oscillator') {
        const expected = VIZ_SPEC_OSC_UNITS[p.id];
        if (expected != null) {
          if (typeof p.unit !== 'string' || p.unit.trim() === '') {
            if (expected !== '') { p.unit = expected; changes.push('parameters.' + p.id + ' 补单位 ' + expected); }
          } else if (_vizSpecUnitMismatch(expected, p.unit)) {
            p.unit = expected;
            changes.push('parameters.' + p.id + ' 单位改为 ' + expected);
          }
        }
        const range = VIZ_SPEC_OSC_PHYS[p.id];
        if (range) {
          if (min != null && min < range[0]) { min = range[0]; p.min = min; changes.push('parameters.' + p.id + ' 的 min 夹到 ' + min); }
          if (max != null && max > range[1]) { max = range[1]; p.max = max; changes.push('parameters.' + p.id + ' 的 max 夹到 ' + max); }
          if (value != null) {
            const clamped = Math.min(range[1], Math.max(range[0], value));
            if (clamped !== value) { p.value = clamped; changes.push('parameters.' + p.id + ' 的 value 夹到 ' + clamped); }
          }
        }
      } else if (out.template === 'mechanism') {
        const expected = VIZ_SPEC_MECH_UNITS[p.id];
        if (expected != null) {
          if (typeof p.unit !== 'string' || p.unit.trim() === '') {
            if (expected !== '') { p.unit = expected; changes.push('parameters.' + p.id + ' 补单位 ' + expected); }
          } else if (_vizSpecUnitMismatch(expected, p.unit)) {
            p.unit = expected;
            changes.push('parameters.' + p.id + ' 单位改为 ' + expected);
          }
        }
        const range = VIZ_SPEC_MECH_PHYS[p.id];
        if (range) {
          if (min != null && min < range[0]) { min = range[0]; p.min = min; changes.push('parameters.' + p.id + ' 的 min 夹到 ' + min); }
          if (max != null && max > range[1]) { max = range[1]; p.max = max; changes.push('parameters.' + p.id + ' 的 max 夹到 ' + max); }
          if (value != null) {
            const clamped = Math.min(range[1], Math.max(range[0], value));
            if (clamped !== value) { p.value = clamped; changes.push('parameters.' + p.id + ' 的 value 夹到 ' + clamped); }
          }
        }
        // 齿数必须整数：模型给 20.5 颗齿没有物理意义，确定性取整并让滑块按 1 走。
        if (p.id === 'z1' || p.id === 'z2') {
          const round2 = function (v) { return v == null ? v : Math.round(v); };
          const rMin = round2(min), rMax = round2(max), rValue = round2(value);
          if (rMin != null) p.min = rMin;
          if (rMax != null) p.max = rMax;
          if (rValue != null) p.value = rValue;
          if (p.step !== 1) { p.step = 1; changes.push('parameters.' + p.id + ' 齿数按 1 取整'); }
          min = rMin; max = rMax; value = rValue;
        }
      } else {
        const expected = _vizSpecExpectedUnitForParameter(p, out.template);
        if (expected != null && expected !== '' && (typeof p.unit !== 'string' || p.unit.trim() === '')) {
          p.unit = expected;
          changes.push('parameters.' + p.id + ' 补单位 ' + expected);
        }
      }
      if (typeof p.unit === 'string') p.unit = p.unit.trim();
      list.push(p);
    });
    out.parameters = list;
  }

  // 机构模板的尺寸关系：曲柄滑块的连杆必须比曲柄长，否则部分转角无法闭合。
  // 只做确定性修正（按 1.5r 改连杆），修不了的交给校验报错回落旧 HTML。
  if (out.template === 'mechanism' && _vizSpecIsObj(out.model) && out.model.kind === 'slider-crank') {
    const byId = Object.create(null);
    (out.parameters || []).forEach(function (p) { if (p && p.id) byId[p.id] = p; });
    const r = byId.r ? Number(byId.r.value) : NaN;
    const l = byId.l;
    if (l && isFinite(r) && r > 0 && isFinite(Number(l.value)) && Number(l.value) <= r) {
      const lo = Number(l.min);
      const hi = Number(l.max);
      let v = r * 1.5;
      if (isFinite(lo)) v = Math.max(lo, v);
      if (isFinite(hi) && v > hi) v = hi;
      l.value = _vizSpecRound(v, 3);
      changes.push('parameters.l 必须大于曲柄 r，已改为 ' + l.value);
    }
  }

  // ---- derived / readouts：source、digits、单位、重复标签 ----
  const repairValueList = function (list, name) {
    if (!Array.isArray(list)) return;
    const seen = Object.create(null);
    const result = [];
    list.forEach(function (item, i) {
      if (!_vizSpecIsObj(item)) { changes.push(name + '[' + i + '] 不是对象，已删除'); return; }
      if (typeof item.label === 'string') item.label = item.label.trim();
      if (item.expr != null && item.value != null) {
        delete item.value;
        changes.push(name + '[' + i + '] 同时有 expr/value，已保留 expr');
      }
      if (item.expr == null && _vizSpecNum(item.value) == null) {
        changes.push(name + '[' + i + '] 既没有 expr 也没有数值，已删除');
        return;
      }
      if (item.expr != null) {
        if (!item.source || VIZ_SPEC_SOURCES.indexOf(item.source) === -1) {
          item.source = 'formula';
          changes.push(name + '[' + i + '] 补 source=formula');
        }
      } else if (!item.source || VIZ_SPEC_SOURCES.indexOf(item.source) === -1) {
        item.source = 'given';
        changes.push(name + '[' + i + '] 补 source=given');
      }
      if (item.digits != null) {
        const d = Number(item.digits);
        if (!isFinite(d) || Math.floor(d) !== d || d < 0 || d > 6) {
          item.digits = 3;
          changes.push(name + '[' + i + '].digits 非法，已改为 3');
        }
      }
      const key = _vizSpecLabelKey(item.label);
      if (key && VIZ_SPEC_LABEL_UNITS[key] != null && VIZ_SPEC_LABEL_UNITS[key] !== '' &&
          (typeof item.unit !== 'string' || item.unit.trim() === '')) {
        item.unit = VIZ_SPEC_LABEL_UNITS[key];
        changes.push(name + '[' + i + '] 补单位 ' + item.unit);
      }
      if (typeof item.unit === 'string') item.unit = item.unit.trim();
      const label = String(item.label || '').trim();
      if (label && seen[label]) { changes.push(name + ' 重复读数“' + label + '”，已删除后一条'); return; }
      if (label) seen[label] = true;
      result.push(item);
    });
    out[name] = result;
  };
  repairValueList(out.derived, 'derived');
  if (Array.isArray(out.derived)) {
    const taken = Object.create(null);
    (out.parameters || []).forEach(function (p) { if (p && p.id) taken[p.id] = true; });
    const kept = [];
    out.derived.forEach(function (d) {
      if (!d || !d.id) { kept.push(d); return; }
      if (taken[d.id]) { changes.push('derived.id 与参数/其它派生量重复：' + d.id + '，已删除'); return; }
      taken[d.id] = true;
      kept.push(d);
    });
    if (kept.length !== out.derived.length) out.derived = kept;
  }
  out.derived = _vizSpecOrderDerived(out.derived, changes);
  repairValueList(out.readouts, 'readouts');

  // 内置模型自带读数：重复填写的自定义读数会让同一读数出现两次。
  if ((out.template === 'oscillator' || out.template === 'mechanism') && Array.isArray(out.readouts)) {
    const builtin = Object.create(null);
    const words = out.template === 'oscillator' ? VIZ_SPEC_OSC_BUILTIN_READOUTS : VIZ_SPEC_MECH_BUILTIN_READOUTS;
    words.forEach(function (w) { builtin[w] = true; });
    const kept = out.readouts.filter(function (r) {
      const key = _vizSpecLabelKey(r && r.label);
      if (builtin[key]) { changes.push('读数“' + r.label + '”由模板自带，已删除重复项'); return false; }
      return true;
    });
    if (kept.length !== out.readouts.length) out.readouts = kept;
  }

  // ---- symbols：去重、用参数单位作事实源 ----
  if (Array.isArray(out.symbols)) {
    const paramByTex = Object.create(null);
    (out.parameters || []).forEach(function (p) {
      if (p && typeof p.id === 'string') paramByTex[_vizSpecTexKey(p.id)] = p;
    });
    const seenTex = Object.create(null);
    const list = [];
    out.symbols.forEach(function (s, i) {
      if (!_vizSpecIsObj(s)) { changes.push('symbols[' + i + '] 不是对象，已删除'); return; }
      if (typeof s.tex === 'string') s.tex = s.tex.trim();
      if (typeof s.name === 'string') s.name = s.name.trim();
      if (typeof s.unit === 'string') s.unit = s.unit.trim();
      const key = _vizSpecTexKey(s.tex);
      if (!key) { changes.push('symbols[' + i + '] 缺 tex，已删除'); return; }
      if (seenTex[key]) { changes.push('符号重复：' + s.tex + '，已删除后一条'); return; }
      seenTex[key] = true;
      const param = paramByTex[key];
      if (param) {
        if (typeof s.unit !== 'string' || s.unit.trim() === '') {
          if (typeof param.unit === 'string' && param.unit !== '') { s.unit = param.unit; changes.push('符号 ' + s.tex + ' 补单位 ' + param.unit); }
        } else if (typeof param.unit === 'string' && _vizSpecUnitMismatch(param.unit, s.unit)) {
          s.unit = param.unit;
          changes.push('符号 ' + s.tex + ' 单位改为与参数一致：' + param.unit);
        }
      }
      list.push(s);
    });
    out.symbols = list;
  }

  // ---- terms：同名术语只留第一条 ----
  if (Array.isArray(out.terms)) {
    const seen = Object.create(null);
    const list = [];
    out.terms.forEach(function (t, i) {
      if (!_vizSpecIsObj(t)) { changes.push('terms[' + i + '] 不是对象，已删除'); return; }
      if (typeof t.term === 'string') t.term = t.term.trim();
      if (typeof t.def === 'string') t.def = t.def.trim();
      const key = String(t.term || '').trim();
      if (!key) { changes.push('terms[' + i + '] 缺 term，已删除'); return; }
      if (seen[key]) { changes.push('术语重复：' + key + '，已删除后一条'); return; }
      seen[key] = true;
      list.push(t);
    });
    out.terms = list;
  }

  // ---- 数据 ----
  const data = out.data;
  if (_vizSpecIsObj(data)) {
    if (out.template === 'line' && Array.isArray(data.series)) {
      // 横轴是各条曲线共享的同一个自变量（契约 3.5）：模型常把 x 提到 data.x
      // 顶层、或只写在第一条曲线上。来源 x 自身合法时确定性地补到缺 x 的曲线，
      // 免得整张单因「series[0].x 缺失」被拒、再花一整页 HTML 的时间兜底。
      const sharedXUsable = function (x) {
        if (!_vizSpecIsObj(x)) return false;
        const lo = _vizSpecNum(x.min), hi = _vizSpecNum(x.max);
        return lo != null && hi != null && lo < hi;
      };
      let sharedX = null;
      if (sharedXUsable(data.x)) sharedX = data.x;
      else {
        const donor = data.series.find(function (s) { return s && sharedXUsable(s.x); });
        if (donor) sharedX = donor.x;
      }
      data.series.forEach(function (s, i) {
        if (!_vizSpecIsObj(s)) return;
        if (typeof s.label === 'string') s.label = s.label.trim();
        if (!_vizSpecIsObj(s.x) && sharedX) {
          s.x = _vizSpecClone(sharedX);
          changes.push('data.series[' + i + '].x 缺失，已补共享横轴');
        }
        if (s.expr != null && s.points != null) {
          delete s.points;
          changes.push('data.series[' + i + '] 同时有 expr/points，已保留 expr');
        }
        if (s.color != null && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(s.color))) {
          delete s.color;
          changes.push('data.series[' + i + '].color 非法，已改用调色板');
        }
        if (_vizSpecIsObj(s.x)) {
          let min = _vizSpecNum(s.x.min), max = _vizSpecNum(s.x.max);
          if (min != null && max != null && min >= max) {
            s.x.min = max; s.x.max = min;
            changes.push('data.series[' + i + '].x 的 min/max 已交换');
          }
          let samples = _vizSpecNum(s.x.samples);
          if (samples != null) {
            const fixed = Math.max(2, Math.min(VIZ_SPEC_MAX_POINTS, Math.round(samples)));
            if (fixed !== s.x.samples) { s.x.samples = fixed; changes.push('data.series[' + i + '].x.samples 已夹到 ' + fixed); }
          }
        }
      });
    }
    if (Array.isArray(data.annotations)) {
      const okCoord = function (v) {
        if (_vizSpecIsNum(v)) return true;
        return out.template === 'vector' && typeof v === 'string' && !!v.trim() && v.length <= 400;
      };
      const list = data.annotations.filter(function (a) {
        return _vizSpecIsObj(a) && okCoord(a.x) && okCoord(a.y) && _vizSpecIsStr(a.text, 120);
      }).slice(0, out.template === 'line' ? 12 : 16);
      if (list.length !== data.annotations.length) { data.annotations = list; changes.push('data.annotations 去除无效项/超出上限'); }
    }
    if (out.template === 'vector') {
      if (Array.isArray(data.vectors)) {
        data.vectors.forEach(function (v, i) {
          if (!_vizSpecIsObj(v)) return;
          if (v.from == null) v.from = [0, 0];
          if (typeof v.label === 'string') v.label = v.label.trim();
          if (v.color != null && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(v.color))) {
            delete v.color;
            changes.push('data.vectors[' + i + '].color 非法，已改用调色板');
          }
        });
      }
      if (Array.isArray(data.guides)) {
        const seen = Object.create(null);
        const guides = data.guides.filter(function (g) {
          if (['x', 'y', 'grid'].indexOf(g) === -1 || seen[g]) return false;
          seen[g] = true;
          return true;
        }).slice(0, 3);
        if (JSON.stringify(guides) !== JSON.stringify(data.guides)) { data.guides = guides; changes.push('data.guides 已去重/去非法项'); }
      }
      if (_vizSpecIsObj(data.field)) {
        const f = data.field;
        ['x', 'y'].forEach(function (axis) {
          const a = f[axis];
          if (!_vizSpecIsObj(a)) return;
          let min = _vizSpecNum(a.min), max = _vizSpecNum(a.max), step = _vizSpecNum(a.step);
          if (min != null && max != null && min >= max) { a.min = max; a.max = min; changes.push('data.field.' + axis + ' 的 min/max 已交换'); }
          if (step != null && step <= 0) { a.step = _vizSpecNiceStep(a.min, a.max); changes.push('data.field.' + axis + '.step 非法，已改为 ' + a.step); }
        });
        let guard = 0;
        const count = function () {
          const nx = Math.floor((f.x.max - f.x.min) / f.x.step) + 1;
          const ny = Math.floor((f.y.max - f.y.min) / f.y.step) + 1;
          return nx * ny;
        };
        while (count() > VIZ_SPEC_MAX_FIELD_ARROWS && guard < 20) {
          f.x.step = _vizSpecRound(Math.max(f.x.step, Math.min(f.x.max - f.x.min, f.x.step * 1.15)), 6);
          f.y.step = _vizSpecRound(Math.max(f.y.step, Math.min(f.y.max - f.y.min, f.y.step * 1.15)), 6);
          guard++;
        }
        if (guard) changes.push('data.field 网格过密，step 已调大到 ≤' + VIZ_SPEC_MAX_FIELD_ARROWS + ' 支箭头');
      }
    }
  }

  // 机构模板的运动由内置几何模型算，data 通道没有意义；残留的 data 会误导模型以为能自绘。
  if (out.template === 'mechanism' && out.data != null) {
    delete out.data;
    changes.push('mechanism 由模板算运动，已忽略 data');
  }

  return { spec: out, changes: changes };
}

// ====== 第 3 步：一致性检查（渲染前交叉核对） ======
// 返回 errors（阻断，错误卡）与 warnings（不阻断，卡片底部“内容自检”）。
// 修复在 vizSpecCheck 里先跑一次；这里只判“修完后仍然明显矛盾”的单。
function vizSpecConsistency(spec) {
  const errors = [];
  const warnings = [];
  if (!_vizSpecIsObj(spec)) return { errors: ['内容单顶层必须是 JSON 对象'], warnings: warnings };
  const probe = _vizSpecProbeVars(spec);
  const params = Array.isArray(spec.parameters) ? spec.parameters : [];
  const paramIds = Object.create(null);
  params.forEach(function (p) { if (p && typeof p.id === 'string') paramIds[p.id] = p; });
  const derivedIds = Object.create(null);
  (Array.isArray(spec.derived) ? spec.derived : []).forEach(function (d) {
    if (d && typeof d.id === 'string') {
      if (derivedIds[d.id]) errors.push('derived.id 重复：' + d.id);
      derivedIds[d.id] = d;
    }
  });
  Object.keys(derivedIds).forEach(function (id) {
    if (paramIds[id]) errors.push('derived.id 与参数 id 重复：' + id);
  });

  const checkUnit = function (item, at, expected) {
    if (!item) return;
    const msg = _vizSpecUnitSyntaxError(item.unit);
    if (msg) { errors.push(at + ' 的' + msg); return; }
    if (expected != null && _vizSpecUnitMismatch(expected, item.unit)) {
      errors.push(at + ' 的单位与物理量不匹配（应为 “' + (expected || '无量纲') + '”，现在是 “' + (item.unit || '空') + '”）');
    }
  };

  params.forEach(function (p, i) {
    const at = 'parameters[' + i + ']' + (p && p.id ? '(' + p.id + ')' : '');
    if (!p) return;
    const expected = _vizSpecExpectedUnitForParameter(p, spec.template);
    if (expected != null) checkUnit(p, at, expected);
    else checkUnit(p, at, null);
    if (p.min != null && p.max != null && p.min >= p.max) errors.push(at + ' 的 min 必须小于 max');
    if (p.step != null && p.step <= 0) errors.push(at + ' 的 step 必须大于 0');
    if (p.value != null && p.min != null && p.max != null && (p.value < p.min - 1e-9 || p.value > p.max + 1e-9)) {
      errors.push(at + ' 的 value 超出 [min,max]');
    }
  });

  // 符号与参数同符号必须同单位（自动修复会把符号改成参数单位，这里兜底）。
  (Array.isArray(spec.symbols) ? spec.symbols : []).forEach(function (s, i) {
    if (!s) return;
    checkUnit(s, 'symbols[' + i + '](' + (s.tex || '') + ')', null);
    const key = _vizSpecTexKey(s.tex);
    let match = null;
    params.forEach(function (item) { if (_vizSpecTexKey(item && item.id) === key) match = item; });
    if (match && _vizSpecUnitMismatch(match.unit, s.unit)) {
      errors.push('符号 ' + s.tex + ' 与参数 ' + match.id + ' 的单位不一致（' + (s.unit || '空') + ' vs ' + (match.unit || '空') + '）');
    }
  });

  ['derived', 'readouts'].forEach(function (name) {
    const list = Array.isArray(spec[name]) ? spec[name] : [];
    list.forEach(function (item, i) {
      if (!item) return;
      const expected = _vizSpecLabelKey(item.label) && VIZ_SPEC_LABEL_UNITS[_vizSpecLabelKey(item.label)] != null
        ? VIZ_SPEC_LABEL_UNITS[_vizSpecLabelKey(item.label)] : null;
      checkUnit(item, name + '[' + i + '](' + (item.label || '') + ')', expected);
      if (item.expr != null) {
        let value = NaN;
        try { value = _vizSpecEvalExpr(item.expr, probe); } catch (e) { value = NaN; }
        if (!isFinite(value)) {
          warnings.push(name + '[' + i + '](' + (item.label || '') + ') 在默认参数下算不出有限值，卡片会显示“—”；可把参数范围调开奇点');
        }
      }
      if (item.source === 'parameter' && item.expr != null) {
        const names = _vizSpecDerivedDeps(item.expr);
        if (!names.some(function (n) { return !!paramIds[n]; })) {
          warnings.push(name + '[' + i + '] 标了 source=parameter，但表达式没有直接引用任何参数');
        }
      }
    });
  });

  // 重复/冲突：修完后仍重复就报错（例如模型把两个不同量起了同一个标签）。
  const seenReadout = Object.create(null);
  (Array.isArray(spec.readouts) ? spec.readouts : []).forEach(function (r, i) {
    if (!r || !r.label) return;
    const key = String(r.label).trim();
    if (seenReadout[key]) errors.push('readouts 标签重复：' + key);
    seenReadout[key] = true;
    if (spec.template === 'oscillator' && VIZ_SPEC_OSC_BUILTIN_READOUTS.indexOf(_vizSpecLabelKey(key)) !== -1) {
      errors.push('readouts 重复了振动模板自带读数：' + key + '（模板已提供，不要在内容单里再填）');
    }
    if (spec.template === 'mechanism' && VIZ_SPEC_MECH_BUILTIN_READOUTS.indexOf(_vizSpecLabelKey(key)) !== -1) {
      errors.push('readouts 重复了机构模板自带读数：' + key + '（模板已提供，不要在内容单里再填）');
    }
    // 同名量在参数与读数里单位必须一致（例如参数“质量” kg，读数不能写成 g 而不换算）。
    const readoutKey = _vizSpecLabelKey(key);
    params.forEach(function (p) {
      const paramKey = p && p.label ? _vizSpecLabelKey(p.label) : '';
      if (!readoutKey || !paramKey || paramKey !== readoutKey) return;
      if (typeof p.unit === 'string' && typeof r.unit === 'string' &&
          p.unit !== '' && r.unit !== '' && _vizSpecUnitMismatch(p.unit, r.unit)) {
        errors.push('readouts[' + i + '](' + key + ') 与参数 ' + p.id + ' 的单位不一致');
      }
    });
  });

  const seenSymbol = Object.create(null);
  (Array.isArray(spec.symbols) ? spec.symbols : []).forEach(function (s) {
    if (!s) return;
    const key = _vizSpecTexKey(s.tex);
    if (seenSymbol[key]) errors.push('symbols.tex 重复：' + s.tex);
    seenSymbol[key] = true;
  });
  const seenTerm = Object.create(null);
  (Array.isArray(spec.terms) ? spec.terms : []).forEach(function (t) {
    if (!t || !t.term) return;
    const key = String(t.term).trim();
    if (seenTerm[key]) errors.push('terms 重复：' + key);
    seenTerm[key] = true;
  });

  (Array.isArray(spec.formula) ? spec.formula : []).forEach(function (f, i) {
    if (/\$/.test(String(f || ''))) errors.push('formula[' + i + '] 不要带 $ 定界符');
  });

  // 表达式在默认参数下是否至少有一个有限采样点（能挡住 sqrt 负数/除零曲线）。
  if (spec.template === 'line' && spec.data && Array.isArray(spec.data.series)) {
    spec.data.series.forEach(function (s, i) {
      if (!s) return;
      if (s.expr != null && _vizSpecIsObj(s.x)) {
        const x0 = _vizSpecNum(s.x.min), x1 = _vizSpecNum(s.x.max);
        if (x0 != null && x1 != null) {
          let finite = 0;
          for (let k = 0; k < 5; k++) {
            const xv = x0 + (x1 - x0) * k / 4;
            const local = {};
            Object.keys(probe).forEach(function (key) { local[key] = probe[key]; });
            local.x = xv;
            try { if (isFinite(_vizSpecEvalExpr(s.expr, local))) finite++; } catch (e) { /* 非有限 */ }
          }
          if (!finite) errors.push('data.series[' + i + '] 的表达式在 x 范围内没有任何有限值');
        }
        const anns = Array.isArray(spec.data.annotations) ? spec.data.annotations : [];
        anns.forEach(function (a, j) {
          if (!a) return;
          if (a.x < x0 - 1e-9 || a.x > x1 + 1e-9) {
            warnings.push('data.annotations[' + j + '] 的 x=' + a.x + ' 落在曲线横轴 [' + x0 + ',' + x1 + '] 之外，可能看不见');
          }
        });
      }
    });
  }

  if (spec.template === 'vector' && spec.data) {
    const vprobe = { x: 0.5, y: 0.5 };
    Object.keys(probe).forEach(function (k) { vprobe[k] = probe[k]; });
    (Array.isArray(spec.data.vectors) ? spec.data.vectors : []).forEach(function (v, i) {
      if (!v || !Array.isArray(v.to)) return;
      const finite = [0, 1].some(function (j) {
        if (_vizSpecIsNum(v.to[j])) return true;
        try { return isFinite(_vizSpecEvalExpr(v.to[j], vprobe)); } catch (e) { return false; }
      });
      if (!finite) errors.push('data.vectors[' + i + '] 的分量在默认参数下都不是有限数');
    });
    if (_vizSpecIsObj(spec.data.field) && Array.isArray(spec.data.field.expr)) {
      const f = spec.data.field;
      const cx = (Number(f.x.min) + Number(f.x.max)) / 2;
      const cy = (Number(f.y.min) + Number(f.y.max)) / 2;
      const local = {};
      Object.keys(vprobe).forEach(function (k) { local[k] = vprobe[k]; });
      local.x = cx; local.y = cy;
      const finite = f.expr.some(function (expr) {
        if (_vizSpecIsNum(expr)) return true;
        try { return isFinite(_vizSpecEvalExpr(expr, local)); } catch (e) { return false; }
      });
      if (!finite) errors.push('data.field 的表达式在网格中心没有任何有限值');
    }
  }

  return { errors: errors, warnings: warnings };
}

// 外部统一入口：先确定性修复一次，再严格校验 + 一致性检查。
// repaired 里的 spec 是修复后的单，调用方应使用它（message 内容单也写回修复版）。
function vizSpecCheck(spec, opts) {
  const repaired = vizSpecRepair(spec);
  const strict = vizSpecValidate(repaired.spec);
  if (!strict.ok) {
    return { ok: false, spec: repaired.spec, errors: strict.errors, warnings: [], changes: repaired.changes, template: strict.template || '' };
  }
  const consistency = vizSpecConsistency(repaired.spec);
  const warnings = consistency.warnings.slice();
  if (opts && opts.includeChanges) {
    repaired.changes.forEach(function (c) { warnings.push('已自动校正：' + c); });
  }
  return {
    ok: !consistency.errors.length,
    spec: repaired.spec,
    errors: consistency.errors,
    warnings: warnings,
    changes: repaired.changes,
    template: repaired.spec.template || ''
  };
}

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
  // 第 3 步起先走一次确定性修复；能救回的常见笔误不触发旧 HTML 重生成。
  return vizSpecCheck(ex.spec).ok;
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
    // 派生量按声明顺序真算一遍：readout/后续 derived 引用它时才能得到有限值，
    // 不能一律填 0（那会把 2*pi/omega 误判成 Infinity）。
    derived.forEach(function (d) {
      if (!d || typeof d.id !== 'string') return;
      if (d.expr) {
        try { vars[d.id] = _vizSpecEvalExpr(d.expr, vars); } catch (e) { vars[d.id] = 0; }
      } else {
        vars[d.id] = Number(d.value) || 0;
      }
      // 校验用的探针值只要求可解析：默认参数落在奇点上（如 1/gamma、γ=0）时
      // 给后续表达式一个有限占位，避免把“运行期显示 —”误判成坏单；
      // 奇点本身由一致性检查的提醒项负责。
      if (!isFinite(vars[d.id])) vars[d.id] = 1;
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
  } else if (spec.template === 'vector') {
    // 矢量/场表达式允许用 x、y（场图按网格点求值），与参数/派生量共用白名单求值器。
    const vprobe = { x: 0.5, y: 0.5 };
    Object.keys(probe).forEach(function (k) { vprobe[k] = probe[k]; });
    _vizSpecCheckVectorData(spec.data, errors, vprobe);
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
  } else if (spec.template === 'mechanism') {
    const model = spec.model;
    if (!_vizSpecIsObj(model)) {
      errors.push('model 缺失（mechanism 需要指定 gears / slider-crank / four-bar）');
    } else {
      const kind = model.kind;
      if (!VIZ_SPEC_MECH_PARAMS[kind]) {
        errors.push('model.kind 只能是 gears / slider-crank / four-bar');
      }
      if (model.duration != null && (!_vizSpecIsNum(model.duration) || model.duration < 2 || model.duration > 60)) {
        errors.push('model.duration 必须是 2~60 秒');
      }
      const allowed = VIZ_SPEC_MECH_PARAMS[kind];
      if (allowed && Array.isArray(params)) {
        params.forEach(function (p, i) {
          if (p && typeof p.id === 'string' && allowed.indexOf(p.id) === -1) {
            errors.push('parameters[' + i + '].id 不是 ' + kind + ' 模型支持的参数：' + p.id +
              '（可用：' + allowed.join(' / ') + '）');
          }
        });
      }
      // 装配条件：曲柄滑块 l>r；四连杆最长杆必须小于其余三杆之和，否则画不出来。
      const pv = Object.create(null);
      params.forEach(function (p) { if (p && typeof p.id === 'string') pv[p.id] = Number(p.value); });
      if (kind === 'slider-crank' && isFinite(pv.r) && isFinite(pv.l) && pv.l <= pv.r) {
        errors.push('slider-crank 的连杆 l 必须大于曲柄 r（当前 l=' + pv.l + '，r=' + pv.r + '）');
      }
      if (kind === 'four-bar') {
        const lens = [pv.a, pv.b, pv.c, pv.d];
        if (lens.every(function (v) { return isFinite(v) && v > 0; })) {
          const sum = lens.reduce(function (s, v) { return s + v; }, 0);
          const longest = Math.max.apply(null, lens);
          if (longest >= sum - longest - 1e-9) {
            errors.push('four-bar 的最长杆必须小于其余三杆之和，否则四连杆无法装配');
          }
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
  const check = vizSpecCheck(ex.spec);
  if (!check.ok) return '';
  // 写回修复后的单：下一轮渲染、Φ 改内容单和一致性检查都以这份为准。
  return '<viz-spec>\n' + JSON.stringify(check.spec) + '\n</viz-spec>';
}

// 自动回落用：合法内容单原样保留，坏内容单整段删掉（随后由旧 HTML 通道补图）。
// 不能把坏 JSON 留在正文里——渲染侧会给它出一张错误卡，用户会同时看到错误卡和补好的图。
function vizSpecStripInvalid(content) {
  return String(content || '').replace(/<viz-spec(?:\s[^>]*)?>[\s\S]*?<\/viz-spec>/gi, function (block) {
    return vizSpecHas(block) ? block : '';
  });
}

// ====== 模板失败诊断（2026-12-13）======
// 为什么要有：内容单一坏，生成链会静默丢掉模型原始回复，再花一整页 HTML 的时间
// 回落旧版。这里把「原始回复＋抽取/校验错误＋模型/思考档＋回退结果」落 localStorage，
// 设置→交互可视化可一键复制/下载；同时 POST /api/log 落服务端日志
// （logs/server-<端口>.log 搜 viz-spec-fail），开发侧不用等用户手工导出。
// 诊断自身全程 try/catch：记录失败绝不许影响生成。
function _vizSpecErrorKey() {
  return (typeof STORAGE_KEY_VIZ_SPEC_ERRORS === 'string')
    ? STORAGE_KEY_VIZ_SPEC_ERRORS
    : VIZ_SPEC_ERROR_STORAGE_KEY;
}

function _vizSpecClip(text, max) {
  const s = String(text == null ? '' : text);
  return s.length > max ? s.slice(0, max) + '\n…（已截断，共 ' + s.length + ' 字符）' : s;
}

function _vizSpecErrorListRaw() {
  try {
    const raw = localStorage.getItem(_vizSpecErrorKey());
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(function (r) { return r && typeof r === 'object'; }) : [];
  } catch (e) { return []; }
}

function vizSpecListErrors() {
  return _vizSpecErrorListRaw().slice(0, VIZ_SPEC_ERROR_MAX);
}

function vizSpecClearErrors() {
  try { localStorage.removeItem(_vizSpecErrorKey()); } catch (e) { /* 禁用 localStorage 时无事可做 */ }
  return true;
}

function _vizSpecSafeModel(model) {
  if (!model) return null;
  try {
    return {
      id: String(model.id || ''),
      provider: String(model.provider || ''),
      model: String(model.model || ''),
      label: String(model.label || ''),
    };
  } catch (e) { return null; }
}

function vizSpecDiagnoseReply(text) {
  const source = String(text || '');
  const ex = vizSpecExtract(source);
  if (!ex.ok) {
    return {
      ok: false, stage: 'extract', error: ex.error || '没有找到内容单',
      errors: [ex.error || '没有找到内容单'], warnings: [], changes: [],
      template: '', spec: null, raw: ex.raw || '',
    };
  }
  let check;
  try {
    check = vizSpecCheck(ex.spec);
  } catch (e) {
    const msg = '校验函数异常：' + ((e && e.message) || e);
    return {
      ok: false, stage: 'check', error: msg, errors: [msg],
      warnings: [], changes: [], template: '', spec: ex.spec, raw: ex.raw || '',
    };
  }
  if (!check.ok) {
    return {
      ok: false, stage: 'check', error: (check.errors && check.errors[0]) || '内容单校验失败',
      errors: check.errors || [], warnings: check.warnings || [], changes: check.changes || [],
      template: check.template || '', spec: check.spec || ex.spec, raw: ex.raw || '',
    };
  }
  return {
    ok: true, stage: 'ok', error: '', errors: [], warnings: check.warnings || [],
    changes: check.changes || [], template: check.template || '', spec: check.spec || ex.spec,
    raw: ex.raw || '',
  };
}

function _vizSpecStageOf(text, diag) {
  if (diag && diag.stage && diag.stage !== 'extract') return diag.stage;
  const s = String(text || '');
  if (/不适合模板|不适合.*模板/.test(s)) return 'declined';
  if (/<html[\s>]|<!doctype/i.test(s)) return 'html-bypass';
  return 'extract';
}

function _vizSpecErrorRecord(text, meta, diag) {
  const d = diag || vizSpecDiagnoseReply(text);
  const source = String(text || '');
  const m = meta || {};
  const model = _vizSpecSafeModel(m.model);
  return {
    id: 'vzerr-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    ts: Date.now(),
    stage: _vizSpecStageOf(source, d),
    path: String(m.path || ''),
    nodeId: String(m.nodeId || ''),
    nodeLabel: String(m.nodeLabel || ''),
    moduleKey: String(m.moduleKey || ''),
    sessionId: String(m.sessionId || ''),
    genTaskId: String(m.genTaskId || ''),
    background: !!m.background,
    switchOn: !!m.switchOn,
    role: String(m.role || ''),
    model: model ? [model.provider, model.model].filter(Boolean).join('/') : '',
    modelId: model ? model.id : '',
    modelLabel: model ? model.label : '',
    thinking: m.thinking === undefined || m.thinking === null ? '' : String(m.thinking),
    error: String(d.error || ''),
    errors: (d.errors || []).slice(0, 10).map(function (x) { return _vizSpecClip(x, 300); }),
    warnings: (d.warnings || []).slice(0, 10).map(function (x) { return _vizSpecClip(x, 300); }),
    changes: (d.changes || []).slice(0, 10).map(function (x) { return _vizSpecClip(x, 300); }),
    template: String(d.template || ''),
    spec: _vizSpecClip(d.spec ? JSON.stringify(d.spec) : (d.raw || ''), 6000),
    raw: _vizSpecClip(source, 12000),
    contentLen: source.length,
    hasSpec: /<viz-spec/i.test(source),
    hasHtml: /<html[\s>]|<!doctype/i.test(source),
    preview: source.replace(/\s+/g, ' ').slice(0, 200),
    fallback: null,
  };
}

function _vizSpecReportToServer(rec, kind, msg) {
  try {
    if (typeof fetch !== 'function') return;
    const body = {
      kind: kind || 'viz-spec-fail',
      msg: String(msg || ([rec.stage, rec.template ? 'template=' + rec.template : '', rec.error || ''].filter(Boolean).join(' | '))).slice(0, 480),
      src: ['node=' + (rec.nodeId || ''), 'model=' + (rec.model || ''), 'role=' + (rec.role || ''), 'path=' + (rec.path || ''), 'bg=' + (rec.background ? '1' : '0')].join(' ').slice(0, 190),
      stack: _vizSpecClip(rec.raw || '', 1800),
    };
    const p = fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify(body),
    });
    if (p && typeof p.catch === 'function') p.catch(function () { /* 上报失败不影响生成 */ });
  } catch (e) { /* 诊断上报绝不许再抛 */ }
}

function vizSpecRecordFailure(text, meta, opts) {
  let diag = meta && meta.diag ? meta.diag : null;
  if (!diag) diag = vizSpecDiagnoseReply(text);
  if (diag.ok) return '';
  const rec = _vizSpecErrorRecord(text, meta, diag);
  try {
    const list = _vizSpecErrorListRaw();
    const last = list[0];
    if (last && last.nodeId === rec.nodeId && last.stage === rec.stage
        && last.error === rec.error && Math.abs((last.ts || 0) - rec.ts) < 5000) {
      return last.id;
    }
    list.unshift(rec);
    if (list.length > VIZ_SPEC_ERROR_MAX) list.length = VIZ_SPEC_ERROR_MAX;
    localStorage.setItem(_vizSpecErrorKey(), JSON.stringify(list));
  } catch (e) { /* localStorage 满/禁用：只打控制台 */ }
  try { console.warn('[viz-spec] 模板失败已记录', rec.stage, rec.error, rec); } catch (e) {}
  if (!(opts && opts.report === false)) _vizSpecReportToServer(rec, 'viz-spec-fail');
  return rec.id;
}

function vizSpecUpdateRecord(id, patch, opts) {
  if (!id || !patch) return false;
  let merged = null;
  try {
    const list = _vizSpecErrorListRaw();
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return false;
    merged = Object.assign({}, list[idx], patch);
    list[idx] = merged;
    localStorage.setItem(_vizSpecErrorKey(), JSON.stringify(list.slice(0, VIZ_SPEC_ERROR_MAX)));
  } catch (e) { return false; }
  if (patch.fallback && !(opts && opts.report === false)) {
    const fb = patch.fallback;
    _vizSpecReportToServer(merged, 'viz-spec-fallback',
      'fallback attempted=' + (fb.attempted ? '1' : '0') + ' ok=' + (fb.ok ? '1' : '0')
      + ' directHtml=' + (fb.directHtml ? '1' : '0') + ' durationMs=' + (fb.durationMs || 0)
      + ' htmlChars=' + (fb.htmlChars || 0) + ' attempts=' + (fb.attempts || 0)
      + (fb.error ? ' error=' + String(fb.error).slice(0, 160) : ''));
  }
  return true;
}

function _vizSpecErrorTime(ts) {
  try { return new Date(ts || 0).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return String(ts || ''); }
}

function _vizSpecStageLabel(stage) {
  const map = {
    extract: '没找到/解析不了内容单',
    check: '内容单校验失败',
    declined: '模型判断不适合模板',
    'html-bypass': '模型直接写了完整网页',
    ok: '通过',
  };
  return map[stage] || stage || '未知';
}

function vizSpecErrorReportText(records) {
  const list = Array.isArray(records) ? records : vizSpecListErrors();
  if (!list.length) return '';
  const parts = ['PhyMathia 交互可视化模板失败诊断（' + list.length + ' 条）'];
  list.forEach(function (r, i) {
    parts.push('');
    parts.push('--- 第 ' + (i + 1) + ' 条 ---');
    parts.push('时间: ' + _vizSpecErrorTime(r.ts));
    parts.push('阶段: ' + _vizSpecStageLabel(r.stage));
    if (r.path) parts.push('路径: ' + r.path);
    if (r.nodeId) parts.push('节点: ' + r.nodeId + (r.nodeLabel ? '（' + r.nodeLabel + '）' : ''));
    if (r.sessionId) parts.push('会话: ' + r.sessionId);
    if (r.genTaskId) parts.push('生成任务: ' + r.genTaskId);
    if (r.model) parts.push('模型: ' + r.model + (r.role ? '（' + r.role + ' 槽）' : '') + (r.thinking !== '' ? '，思考档=' + r.thinking : ''));
    parts.push('开关: ' + (r.switchOn ? '开' : '关') + '，后台: ' + (r.background ? '是' : '否'));
    if (r.error) parts.push('错误: ' + r.error);
    if (r.errors && r.errors.length > 1) parts.push('全部校验错误:\n- ' + r.errors.join('\n- '));
    if (r.changes && r.changes.length) parts.push('自动校正:\n- ' + r.changes.join('\n- '));
    if (r.fallback) {
      const fb = r.fallback;
      parts.push('回退: ' + (fb.attempted ? '已重试完整网页' : '未重试') + '；' + (fb.ok ? '成功' : '失败')
        + (fb.directHtml ? '（模型直接给了完整网页）' : '')
        + '；耗时 ' + (fb.durationMs || 0) + 'ms；HTML ' + (fb.htmlChars || 0) + ' 字符'
        + (fb.error ? '；错误: ' + fb.error : ''));
    }
    if (r.spec) parts.push('内容单/抽取结果（截断）:\n' + r.spec);
    if (r.raw) parts.push('模型原始回复（截断）:\n' + r.raw);
  });
  return parts.join('\n');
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
  var INV = (typeof VZ_INV === 'object' && VZ_INV) ? VZ_INV : null;
  var params = {};
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });
  var series = [];
  var story = null;
  var view = null;
  var userView = false;
  var drag = null;
  var hover = null;
  var lastRo = null;
  var revealFrac = 1;
  var revealRaf = 0;
  var FALLBACK_PALETTE = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];
  // P1 故事层（2026-12-14）：从图说/公式/术语里读“这张图该补什么”。
  var COPY = [
    (SPEC.formula || []).join(' '),
    (SPEC.figure && SPEC.figure.formula_link) || '',
    (SPEC.figure && SPEC.figure.what) || '',
    (SPEC.terms || []).map(function (t) { return (t && t.term) || ''; }).join(' ')
  ].join(' ');
  var wantsArea = /\\int|积分|面积|曲线下|总量|累计/.test(COPY);
  var wantsDerivative = /\\frac\{d|\\dot|\\prime|导数|斜率|变化率|微分/.test(COPY);

  // 读数按物理量固定语义色（与 viz-theme.js 的 --vz-sem-* 对应），不按卡片顺序轮换。
  function roSem(label) {
    var s = String(label || '');
    if (s.indexOf('动能') >= 0) return ' ro-kinetic';
    if (s.indexOf('势能') >= 0) return ' ro-potential';
    if (/机械能|总能量/.test(s)) return ' ro-total';
    if (/合力|合矢量|合速度|合成|总量/.test(s)) return ' ro-sum';
    if (/^F\s*1\b|^F₁|分力\s*1|切向/.test(s)) return ' ro-f1';
    if (/^F\s*2\b|^F₂|分力\s*2|法向/.test(s)) return ' ro-f2';
    return '';
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // 画布底：优先用主题的上下渐变 token（家族差异在 viz-theme.js），缺 token 时退回纯色面板。
  function fillCanvasBg(w, h) {
    var top = css('--vz-canvas-top', '');
    var bot = css('--vz-canvas-bot', '');
    if (top && bot) {
      var g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, top);
      g.addColorStop(1, bot);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = css('--vz-panel', '#fff');
    }
    ctx.fillRect(0, 0, w, h);
  }
  function css(name, fallback) {
    var v = '';
    try { v = getComputedStyle(document.body).getPropertyValue(name) || ''; } catch (e) {}
    v = v.trim();
    return v || fallback || '';
  }
  function rgbaOf(color, alpha) {
    var c = String(color == null ? '' : color).trim();
    var m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h, 16);
      return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
    }
    var m2 = c.match(/^rgba?\(([^)]+)\)$/);
    if (m2) {
      var p = m2[1].split(',').map(function (x) { return x.trim(); });
      if (p.length >= 3) return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + alpha + ')';
    }
    return c;
  }
  // 仪器底：细网格 22px + 主网格 110px + 中心聚光 + 四角暗角（与振动模板同口径）。
  function drawStageBg(w, h) {
    fillCanvasBg(w, h);
    var gl = css('--vz-gridline', 'rgba(120,150,190,.10)');
    ctx.save();
    ctx.strokeStyle = gl;
    ctx.lineWidth = 1;
    var x, y;
    for (x = 0.5; x < w; x += 22) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 22) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.globalAlpha = 0.8;
    for (x = 0.5; x < w; x += 110) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 110) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.restore();
    var spot = ctx.createRadialGradient(w * 0.5, h * 0.42, 8, w * 0.5, h * 0.42, Math.max(w, h) * 0.62);
    spot.addColorStop(0, css('--vz-accent-soft', 'rgba(47,111,237,.10)'));
    spot.addColorStop(0.55, 'rgba(0,0,0,0)');
    ctx.fillStyle = spot;
    ctx.fillRect(0, 0, w, h);
    var vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.30, w / 2, h / 2, Math.max(w, h) * 0.74);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,.17)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }
  function font(size, weight) {
    return (weight ? weight + ' ' : '') + size + 'px ' + css('--vz-font-ui', 'system-ui,sans-serif');
  }
  function fmt(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    var d = (digits == null ? 3 : digits);
    var av = Math.abs(v);
    if (av < 1e-9) return '0';
    if (av >= 1000 || (av > 0 && av < 0.001)) return v.toExponential(2);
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
  function paletteColor(index) {
    return css('--vz-series-' + (index % 6 + 1), FALLBACK_PALETTE[index % FALLBACK_PALETTE.length]);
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
  function nearestIndex(pts, xv) {
    var best = 0, bestD = Infinity;
    for (var i = 0; i < pts.length; i++) {
      var d = Math.abs(pts[i].x - xv);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  function slopeAt(pts, i) {
    if (!pts || pts.length < 2) return NaN;
    if (i <= 0) return (pts[1].y - pts[0].y) / (pts[1].x - pts[0].x);
    if (i >= pts.length - 1) {
      var n = pts.length;
      return (pts[n - 1].y - pts[n - 2].y) / (pts[n - 1].x - pts[n - 2].x);
    }
    var x0 = pts[i - 1].x, x1 = pts[i + 1].x;
    if (x0 === x1) return NaN;
    return (pts[i + 1].y - pts[i - 1].y) / (x1 - x0);
  }
  // 故事层：极值 / 零点 / 包络 / 渐近线 / 面积 / 自动切线。只对主角曲线计算，
  // 副线保持安静（P1 2026-12-14）。
  function buildStory() {
    var st = { extrema: [], zeros: [], envelope: [], asymptotes: [], tangent: null, areaValue: NaN };
    var s = series[0];
    if (!s || s.points.length < 3) return st;
    var pts = s.points;
    var yMin = Infinity, yMax = -Infinity;
    pts.forEach(function (p) { if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y; });
    var ySpan = Math.max(1e-9, yMax - yMin);
    var xMin = pts[0].x, xMax = pts[pts.length - 1].x;
    var xSpan = Math.max(1e-9, xMax - xMin);
    var internal = [];
    var dir = 0;
    var i;
    for (i = 1; i < pts.length; i++) {
      var dy = pts[i].y - pts[i - 1].y;
      if (Math.abs(dy) < ySpan * 1e-6) continue;
      var nd = dy > 0 ? 1 : -1;
      if (dir !== 0 && nd !== dir) {
        var e = { x: pts[i - 1].x, y: pts[i - 1].y, kind: dir > 0 ? 'max' : 'min' };
        var last = internal[internal.length - 1];
        if (!last || Math.abs(e.y - last.y) >= ySpan * 0.008) internal.push(e);
      }
      dir = nd;
    }
    if (internal.length) {
      // 只有曲线真的来回振荡时才补边界极值；单调直线不标端点。
      var firstDir = pts[1].y - pts[0].y;
      if (firstDir < -ySpan * 1e-6) internal.unshift({ x: pts[0].x, y: pts[0].y, kind: 'max', boundary: true });
      else if (firstDir > ySpan * 1e-6) internal.unshift({ x: pts[0].x, y: pts[0].y, kind: 'min', boundary: true });
      var lastDir = pts[pts.length - 1].y - pts[pts.length - 2].y;
      if (lastDir > ySpan * 1e-6 && dir > 0) {
        internal.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, kind: 'max', boundary: true });
      } else if (lastDir < -ySpan * 1e-6 && dir < 0) {
        internal.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, kind: 'min', boundary: true });
      }
      var dedup = [];
      internal.forEach(function (e2) {
        var prev = dedup[dedup.length - 1];
        if (prev && Math.abs(prev.x - e2.x) < xSpan * 1e-6) dedup[dedup.length - 1] = e2;
        else dedup.push(e2);
      });
      st.extrema = dedup.slice(0, 60);
    }
    for (i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      if (a.y === 0 && (i === 1 || pts[i - 2].y !== 0)) st.zeros.push({ x: a.x, y: 0 });
      if (a.y * b.y < 0) {
        var t = a.y / (a.y - b.y);
        st.zeros.push({ x: a.x + (b.x - a.x) * t, y: 0 });
      }
      if (st.zeros.length >= 24) break;
    }
    var maxs = st.extrema.filter(function (e3) { return e3.kind === 'max'; });
    var mins = st.extrema.filter(function (e4) { return e4.kind === 'min'; });
    if (maxs.length >= 2 && mins.length >= 2 && st.extrema.length >= 5) {
      st.envelope = [
        { kind: 'max', points: maxs.slice(0, 16) },
        { kind: 'min', points: mins.slice(0, 16) }
      ];
    }
    // 水平渐近：两端各取 8% 且足够平、离 0 轴有距离时才画。
    function tailMean(from, to) {
      var lo = Infinity, hi = -Infinity, sum = 0, n = 0;
      for (var k = from; k < to; k++) {
        var y = pts[k].y;
        if (!isFinite(y)) continue;
        lo = Math.min(lo, y); hi = Math.max(hi, y); sum += y; n++;
      }
      if (n < 5 || hi - lo > ySpan * 0.006) return null;
      var mean = sum / n;
      if (Math.abs(mean) < ySpan * 0.012) return null;
      return mean;
    }
    var tail = Math.max(6, Math.floor(pts.length * 0.08));
    var leftMean = tailMean(0, tail);
    var rightMean = tailMean(pts.length - tail, pts.length);
    if (leftMean != null) st.asymptotes.push({ axis: 'y', v: leftMean, side: 'left' });
    if (rightMean != null && (leftMean == null || Math.abs(rightMean - leftMean) > ySpan * 0.002)) {
      st.asymptotes.push({ axis: 'y', v: rightMean, side: 'right' });
    }
    for (i = 1; i < pts.length; i++) {
      var dyj = pts[i].y - pts[i - 1].y;
      var dxj = pts[i].x - pts[i - 1].x;
      if (Math.abs(dyj) > ySpan * 0.7 && Math.abs(dxj) < xSpan * 0.01) {
        st.asymptotes.push({ axis: 'x', v: (pts[i].x + pts[i - 1].x) / 2 });
        if (st.asymptotes.length >= 4) break;
      }
    }
    if (wantsArea) {
      var area = 0;
      for (i = 1; i < pts.length; i++) area += (pts[i].x - pts[i - 1].x) * (pts[i].y + pts[i - 1].y) / 2;
      if (isFinite(area) && Math.abs(area) < 1e9) st.areaValue = area;
    }
    if (wantsDerivative) {
      var tx = xMin + (xMax - xMin) * 0.3;
      var ti = nearestIndex(pts, tx);
      var slope = slopeAt(pts, ti);
      if (isFinite(slope)) st.tangent = { x: pts[ti].x, y: pts[ti].y, slope: slope };
    }
    return st;
  }
  function areaUnit(s) {
    var xu = (s.x && s.x.unit) || '';
    var yu = (s.y && s.y.unit) || '';
    if (xu && yu) return ' ' + yu + '·' + xu;
    return xu ? ' ' + xu : (yu ? ' ' + yu : '');
  }
  function roundRectPath(x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
  function drawHaloLabel(text, x, y, color, align, baseline) {
    if (!text) return null;
    var padX = 5, padY = 3;
    ctx.save();
    ctx.font = font(11.5, '600');
    var tw = ctx.measureText(String(text)).width;
    var w = tw + padX * 2;
    var h = 11.5 + padY * 2;
    var bx = align === 'center' ? x - w / 2 : (align === 'right' ? x - w : x);
    var by = baseline === 'middle' ? y - h / 2 : (baseline === 'top' ? y : y - h);
    bx = Math.max(3, Math.min((canvas.clientWidth || 600) - w - 3, bx));
    by = Math.max(3, Math.min((canvas.clientHeight || 380) - h - 3, by));
    ctx.fillStyle = rgbaOf(css('--vz-panel', '#fff'), 0.84);
    roundRectPath(bx, by, w, h, 5);
    ctx.fill();
    ctx.strokeStyle = rgbaOf(css('--vz-line-2', '#ccc'), 0.6);
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(text), bx + padX, by + h / 2 + 0.5);
    ctx.restore();
    return { x: bx, y: by, w: w, h: h };
  }
  function draw() {
    if (!view) view = bounds();
    var size = resize();
    var pad = plotBox(size.w, size.h);
    var x0 = view.x0, x1 = view.x1, y0 = view.y0, y1 = view.y1;
    function sx(x) { return pad.l + (x - x0) / (x1 - x0) * pad.w; }
    function sy(y) { return pad.t + (y1 - y) / (y1 - y0) * pad.h; }
    ctx.clearRect(0, 0, size.w, size.h);
    drawStageBg(size.w, size.h);
    var grid = css('--vz-grid', '#e9eef6');
    var axis = css('--vz-axis', css('--vz-muted', '#5b6b80'));
    var text = css('--vz-text', '#182230');
    var muted = css('--vz-muted', '#5b6b80');
    var accent = css('--vz-accent', '#2f6fed');
    var tickCountX = Math.max(3, Math.min(9, Math.round(pad.w / 88)));
    var tickCountY = Math.max(3, Math.min(7, Math.round(pad.h / 58)));
    var xt = ticks(x0, x1, tickCountX), yt = ticks(y0, y1, tickCountY);
    var xStep = niceStep(x1 - x0, tickCountX), yStep = niceStep(y1 - y0, tickCountY);
    // 主次网格分开：细网格只做空间感，主网格承担读刻度。
    var minorX = xStep / 5, minorY = yStep / 5;
    ctx.save();
    ctx.strokeStyle = grid;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    if (minorX * pad.w / (x1 - x0) >= 6) {
      for (var mx = Math.ceil(x0 / minorX) * minorX; mx <= x1; mx += minorX) {
        var mpx = Math.round(sx(mx)) + 0.5;
        ctx.beginPath(); ctx.moveTo(mpx, pad.t); ctx.lineTo(mpx, pad.t + pad.h); ctx.stroke();
      }
    }
    if (minorY * pad.h / (y1 - y0) >= 6) {
      for (var my = Math.ceil(y0 / minorY) * minorY; my <= y1; my += minorY) {
        var mpy = Math.round(sy(my)) + 0.5;
        ctx.beginPath(); ctx.moveTo(pad.l, mpy); ctx.lineTo(pad.l + pad.w, mpy); ctx.stroke();
      }
    }
    ctx.restore();
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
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
    // 零轴加重：过原点的两条线比普通网格重，让正负方向一眼可见。
    if (y0 < 0 && y1 > 0) {
      ctx.save();
      ctx.strokeStyle = axis;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1.5;
      var zy = Math.round(sy(0)) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, zy); ctx.lineTo(pad.l + pad.w, zy); ctx.stroke();
      ctx.restore();
    }
    if (x0 < 0 && x1 > 0) {
      ctx.save();
      ctx.strokeStyle = axis;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1.5;
      var zx = Math.round(sx(0)) + 0.5;
      ctx.beginPath(); ctx.moveTo(zx, pad.t); ctx.lineTo(zx, pad.t + pad.h); ctx.stroke();
      ctx.restore();
    }
    // 只留左、下两条轴线，上/右不封口，图更透气。
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + pad.h);
    ctx.lineTo(pad.l + pad.w, pad.t + pad.h);
    ctx.stroke();
    ctx.fillStyle = muted;
    ctx.font = font(12);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    xt.forEach(function (v) { ctx.fillText(fmt(v), sx(v), pad.t + pad.h + 8); });
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    yt.forEach(function (v) { ctx.fillText(fmt(v), pad.l - 8, sy(v)); });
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
    // 数据层按揭示进度裁剪：首帧 500ms 从左到右描画。
    var clipW = (pad.w + 4) * Math.max(0, Math.min(1, revealFrac));
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l - 2, pad.t - 2, clipW, pad.h + 4);
    ctx.clip();
    var protagonist = series[0];
    if (protagonist && protagonist.points.length) {
      // 8% 透明渐变填充（有面积/积分语义时加重），只给主角。
      var baseY = (y0 <= 0 && y1 >= 0) ? sy(0) : sy(y0);
      var meanY = 0;
      protagonist.points.forEach(function (p) { meanY += p.y; });
      meanY /= protagonist.points.length;
      var areaAlpha = wantsArea ? 0.18 : 0.08;
      var ag = ctx.createLinearGradient(0, sy(meanY), 0, baseY);
      ag.addColorStop(0, rgbaOf(protagonist.color, areaAlpha * 1.35));
      ag.addColorStop(1, rgbaOf(protagonist.color, 0));
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx(protagonist.points[0].x), baseY);
      protagonist.points.forEach(function (p) { ctx.lineTo(sx(p.x), sy(p.y)); });
      ctx.lineTo(sx(protagonist.points[protagonist.points.length - 1].x), baseY);
      ctx.closePath();
      ctx.fillStyle = ag;
      ctx.fill();
      ctx.restore();
    }
    // 包络与渐近线在曲线下方，保持“副线安静”。
    if (story) {
      story.envelope.forEach(function (env) {
        if (!env.points.length) return;
        ctx.save();
        ctx.strokeStyle = rgbaOf(protagonist.color, 0.48);
        ctx.lineWidth = 1.3;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        env.points.forEach(function (e, i) {
          var x = sx(e.x), y = sy(e.y);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      });
      story.asymptotes.forEach(function (as) {
        ctx.save();
        ctx.strokeStyle = rgbaOf(muted, 0.55);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        if (as.axis === 'y') {
          var yy = sy(as.v);
          if (yy >= pad.t && yy <= pad.t + pad.h) {
            ctx.moveTo(pad.l, yy); ctx.lineTo(pad.l + pad.w, yy); ctx.stroke();
          }
        } else {
          var xx = sx(as.v);
          if (xx >= pad.l && xx <= pad.l + pad.w) {
            ctx.moveTo(xx, pad.t); ctx.lineTo(xx, pad.t + pad.h); ctx.stroke();
          }
        }
        ctx.restore();
      });
    }
    // 副线先画，主角最后画：发光的只有主角。
    function strokeSeries(s, primary) {
      if (!s.points.length) return;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = primary ? 2.2 : 1.7;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.globalAlpha = primary ? 1 : 0.86;
      if (primary) {
        ctx.shadowColor = rgbaOf(s.color, 0.55);
        ctx.shadowBlur = 9;
      }
      ctx.beginPath();
      s.points.forEach(function (p, idx) {
        var x = sx(p.x), y = sy(p.y);
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }
    for (var bi = series.length - 1; bi >= 1; bi--) strokeSeries(series[bi], false);
    if (series[0]) strokeSeries(series[0], true);
    // 线端柔和发光点：主角曲线走到哪里，亮点就在哪里。
    if (series[0] && series[0].points.length) {
      var lp = series[0].points[series[0].points.length - 1];
      var lx = sx(lp.x), ly = sy(lp.y);
      var lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, 13);
      lg.addColorStop(0, rgbaOf(series[0].color, 0.55));
      lg.addColorStop(1, rgbaOf(series[0].color, 0));
      ctx.save();
      ctx.fillStyle = lg;
      ctx.beginPath(); ctx.arc(lx, ly, 13, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = series[0].color;
      ctx.beginPath(); ctx.arc(lx, ly, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    // 故事层标记：极值实心点 + 引线标注、零点空心点、包络名、渐近线名、面积、自动切线。
    if (story) {
      story.extrema.forEach(function (e) {
        var x = sx(e.x), y = sy(e.y);
        if (x < pad.l - 4 || x > pad.l + pad.w + 4 || y < pad.t - 4 || y > pad.t + pad.h + 4) return;
        ctx.save();
        ctx.fillStyle = protagonist.color;
        ctx.strokeStyle = rgbaOf(css('--vz-panel', '#fff'), 0.9);
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      });
      var labelList = story.extrema.filter(function (e) { return !e.boundary; });
      if (!labelList.length) labelList = story.extrema.slice();
      labelList = labelList.sort(function (a, b) {
        return Math.abs(b.y) - Math.abs(a.y);
      }).slice(0, 3);
      labelList.forEach(function (e) {
        var x = sx(e.x), y = sy(e.y);
        if (x < pad.l || x > pad.l + pad.w || y < pad.t || y > pad.t + pad.h) return;
        var isMax = e.kind === 'max';
        var rightSide = x > pad.l + pad.w - 96;
        var lx = rightSide ? x - 12 : x + 12;
        var ly = y + (isMax ? -18 : 18);
        var box = drawHaloLabel((isMax ? '峰 ' : '谷 ') + fmt(e.y, 2), lx, ly,
          isMax ? protagonist.color : css('--vz-muted', '#5b6b80'), rightSide ? 'right' : 'left', 'bottom');
        if (box) {
          ctx.save();
          ctx.strokeStyle = rgbaOf(text, 0.38);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + (rightSide ? -4 : 4), y + (isMax ? -3 : 3));
          ctx.lineTo(rightSide ? box.x + box.w : box.x, box.y + box.h / 2);
          ctx.stroke();
          ctx.restore();
        }
      });
      story.zeros.forEach(function (z) {
        var x = sx(z.x), y = sy(0);
        if (x < pad.l || x > pad.l + pad.w || y < pad.t || y > pad.t + pad.h) return;
        ctx.save();
        ctx.fillStyle = css('--vz-panel', '#fff');
        ctx.strokeStyle = rgbaOf(css('--vz-axis', '#5b6b80'), 0.85);
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      });
      story.envelope.forEach(function (env) {
        if (!env.points.length || env.kind !== 'max') return;
        var last = env.points[env.points.length - 1];
        var x = sx(last.x), y = sy(last.y);
        if (x < pad.l || x > pad.l + pad.w) return;
        drawHaloLabel('包络', Math.min(x + 8, pad.l + pad.w - 34), y - 12,
          rgbaOf(protagonist.color, 0.85), 'left', 'bottom');
      });
      story.asymptotes.forEach(function (as) {
        if (as.axis === 'y') {
          var yy = sy(as.v);
          if (yy < pad.t || yy > pad.t + pad.h) return;
          drawHaloLabel('y→' + fmt(as.v), pad.l + pad.w - 4, yy - 4, muted, 'right', 'bottom');
        } else {
          var xx = sx(as.v);
          if (xx < pad.l || xx > pad.l + pad.w) return;
          drawHaloLabel('x→' + fmt(as.v), xx + 4, pad.t + 2, muted, 'left', 'top');
        }
      });
      if (isFinite(story.areaValue) && wantsArea) {
        drawHaloLabel('面积 ≈ ' + fmt(story.areaValue, 3) + areaUnit(first),
          pad.l + 8, pad.t + 8, accent, 'left', 'top');
      }
      if (story.tangent && !hover) {
        drawTangent(story.tangent, sx, sy, pad, x0, x1, y0, y1, true, yUnit, xUnit);
      }
    }
    ctx.restore();
    // 悬停：十字线 + 每条曲线上的圆点 + 主角切线三角。
    if (hover && hover.x != null && !drag) {
      var hx = sx(hover.x);
      if (hx >= pad.l && hx <= pad.l + pad.w) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(pad.l, pad.t, pad.w, pad.h);
        ctx.clip();
        ctx.strokeStyle = rgbaOf(accent, 0.45);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx, pad.t); ctx.lineTo(hx, pad.t + pad.h);
        ctx.stroke();
        var primaryHit = null;
        series.forEach(function (s) {
          if (!s.points.length) return;
          var idx = nearestIndex(s.points, hover.x);
          var p = s.points[idx];
          var px = sx(p.x), py = sy(p.y);
          if (px < pad.l || px > pad.l + pad.w || py < pad.t || py > pad.t + pad.h) return;
          if (s === series[0]) primaryHit = { p: p, idx: idx };
          ctx.fillStyle = s.color;
          ctx.strokeStyle = rgbaOf(css('--vz-panel', '#fff'), 0.95);
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
        if (primaryHit) {
          var hy = sy(primaryHit.p.y);
          ctx.strokeStyle = rgbaOf(accent, 0.28);
          ctx.beginPath(); ctx.moveTo(pad.l, hy); ctx.lineTo(pad.l + pad.w, hy); ctx.stroke();
          var slope = slopeAt(series[0].points, primaryHit.idx);
          if (isFinite(slope)) {
            drawTangent({ x: primaryHit.p.x, y: primaryHit.p.y, slope: slope },
              sx, sy, pad, x0, x1, y0, y1, false, yUnit, xUnit);
          }
        }
        ctx.restore();
      }
    }
    if (legend) {
      legend.innerHTML = series.map(function (s, i) {
        return '<span class="vz-legend-item" data-vz-field="data.series.' + i + '.label"><i style="background:' + s.color + '"></i>' + esc(s.label) + '</span>';
      }).join('');
    }
  }
  // 切线三角：水平边 Δx、竖直边 Δy、斜边就是切线；单位换算只在屏幕坐标里做。
  function drawTangent(t, sx, sy, pad, x0, x1, y0, y1, withLabel, yUnit, xUnit) {
    var px = sx(t.x), py = sy(t.y);
    if (px < pad.l - 2 || px > pad.l + pad.w + 2 || py < pad.t - 2 || py > pad.t + pad.h + 2) return;
    var slopePx = -t.slope * ((x1 - x0) / pad.w) * (pad.h / (y1 - y0));
    var dx = 30, dy = slopePx * dx;
    if (Math.abs(dy) > 52) {
      dx *= 52 / Math.abs(dy);
      dy = dy > 0 ? 52 : -52;
    }
    if (Math.abs(dx) < 8) dx = 8 * (dx < 0 ? -1 : 1);
    var accent = css('--vz-accent', '#2f6fed');
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.45);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(px - dx * 1.9, py - dy * 1.9);
    ctx.lineTo(px + dx * 1.9, py + dy * 1.9);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + dx, py);
    ctx.lineTo(px + dx, py + dy);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = rgbaOf(accent, 0.1);
    ctx.fill();
    ctx.restore();
    if (withLabel) {
      var unit = '';
      var yu = String(yUnit || '').replace(/^ \/ /, '');
      var xu = String(xUnit || '').replace(/^ \/ /, '');
      if (yu && xu) unit = ' ' + yu + '/' + xu;
      drawHaloLabel('dy/dx = ' + fmt(t.slope, 3) + unit,
        Math.min(px + dx + 9, pad.l + pad.w - 4), py + dy - 8,
        accent, 'left', 'bottom');
    }
  }
  function updateReadouts() {
    if (!readouts) return;
    var vars = derivedValues();
    var next = [];
    readouts.innerHTML = (SPEC.readouts || []).map(function (r, i) {
      var value;
      if (r.expr) {
        try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; }
      } else {
        value = Number(r.value);
      }
      var text = fmt(value, r.digits);
      next[i] = text;
      var flash = !!(lastRo && lastRo[i] != null && lastRo[i] !== text);
      var inv = (INV && INV.readouts && INV.readouts[i]) || null;
      var badge = (i === 0 && inv && inv.text) ? inv.text : '';
      return '<div class="vz-readout' + roSem(r.label) + (i === 0 ? ' is-primary' : '') +
        (flash ? ' is-flash' : '') + '"' + (badge && inv.title ? ' title="' + esc(inv.title) + '"' : '') + '>' +
        (badge ? '<i class="vz-ro-badge" data-ro-badge="' + i + '">' + esc(badge) + '</i>' : '') +
        '<span data-vz-field="readouts.' + i + '.label">' + esc(r.label) +
        '</span><b data-vz-field="readouts.' + i + '.value">' + text +
        '</b><em>' + esc(r.unit || '') + '</em></div>';
    }).join('');
    lastRo = next;
  }
  function hideTip() {
    if (tip) tip.style.display = 'none';
    hover = null;
  }
  function showTip(xv, px, py) {
    if (!tip) return;
    var primary = series[0];
    var xUnit = (primary && primary.x && primary.x.unit) || '';
    var yUnit = (primary && primary.y && primary.y.unit) || '';
    var rows = series.map(function (s) {
      if (!s.points.length) return '';
      var best = null;
      var bestD = Infinity;
      s.points.forEach(function (p) {
        var d = Math.abs(p.x - xv);
        if (d < bestD) { bestD = d; best = p; }
      });
      if (!best) return '';
      var u = (s.y && s.y.unit) ? (' ' + esc(s.y.unit)) : '';
      return '<div class="vz-tip-row"><i style="background:' + esc(s.color) + '"></i><span>' + esc(s.label) +
        '</span><b>' + fmt(best.y) + u + '</b></div>';
    }).join('');
    var slopeLine = '';
    if (primary && primary.points.length) {
      var idx = nearestIndex(primary.points, xv);
      var slope = slopeAt(primary.points, idx);
      if (isFinite(slope)) {
        var unit = (yUnit && xUnit) ? (' ' + esc(yUnit) + '/' + esc(xUnit)) : '';
        slopeLine = '<div class="vz-tip-slope">dy/dx = ' + fmt(slope, 3) + unit + '</div>';
      }
    }
    tip.innerHTML = '<div class="vz-tip-x">x = ' + fmt(xv) + (xUnit ? ' ' + esc(xUnit) : '') + '</div>' + rows + slopeLine;
    tip.style.display = 'block';
    var w = wrap.clientWidth || 600;
    var tw = tip.offsetWidth || 160;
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
      head.innerHTML = '<b data-vz-field="parameters.' + esc(p.id) + '.label">' + esc(p.label) + '</b>' +
        (p.unit ? ' <em>(' + esc(p.unit) + ')</em>' : '') +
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
      input.setAttribute('data-vz-field', 'parameters.' + p.id + '.value');
      input.addEventListener('input', function () {
        params[p.id] = Number(input.value);
        out.textContent = fmt(params[p.id], 3);
        series = buildSeries();
        story = buildStory();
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
  story = buildStory();
  view = bounds();
  updateReadouts();
  if (canvas) {
    canvas.addEventListener('pointerdown', function (e) {
      if (!view) return;
      drag = { x: e.clientX, y: e.clientY, view: { x0: view.x0, x1: view.x1, y0: view.y0, y1: view.y1 } };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      canvas.classList.add('is-dragging');
      if (tip) tip.style.display = 'none';
      hover = null;
      draw();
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
      hover = null;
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
  // 首帧 500ms 描画；用户要求减少动效时直接出全图（截图基线也走这条）。
  function startReveal() {
    var reduce = false;
    try {
      reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {}
    if (reduce || !window.requestAnimationFrame) {
      revealFrac = 1;
      draw();
      return;
    }
    revealFrac = 0;
    var t0 = 0;
    function step(now) {
      if (!t0) t0 = now;
      var k = Math.min(1, (now - t0) / 500);
      revealFrac = 1 - Math.pow(1 - k, 3);
      draw();
      if (k < 1) revealRaf = window.requestAnimationFrame(step);
      else { revealFrac = 1; revealRaf = 0; draw(); }
    }
    revealRaf = window.requestAnimationFrame(step);
  }
  startReveal();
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
  // 画布底：优先用主题的上下渐变 token（家族差异在 viz-theme.js），缺 token 时退回纯色面板。
  function fillCanvasBg(w, h) {
    var top = css('--vz-canvas-top', '');
    var bot = css('--vz-canvas-bot', '');
    if (top && bot) {
      var g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, top);
      g.addColorStop(1, bot);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = css('--vz-panel', '#fff');
    }
    ctx.fillRect(0, 0, w, h);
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
    if (zeta() < 1e-9) return WORDS.undamped || '无阻尼';
    if (c === 'under') return WORDS.underdamped || '欠阻尼';
    if (c === 'critical') return WORDS.critical || '临界阻尼';
    return WORDS.overdamped || '过阻尼';
  }

  var playing = false;
  var raf = 0;
  var last = 0;
  var trail = [];
  var ripples = [];
  var phase = [];
  var lastDir = 0;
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
      head.innerHTML = '<b data-vz-field="parameters.' + esc(p.id) + '.label">' + esc(p.label) + '</b>' +
        (p.unit ? ' <em>(' + esc(p.unit) + ')</em>' : '') +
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
      input.setAttribute('data-vz-field', 'parameters.' + p.id + '.value');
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
  function readoutHtml(key, label, unit, value, cls, primary, badge) {
    return '<div class="vz-readout' + (cls || '') + (primary ? ' is-primary' : '') + '">' +
      (badge ? '<i class="vz-ro-badge" data-ro-badge="' + esc(key) + '">' + esc(badge) + '</i>' : '') +
      '<span>' + esc(label) + '</span><b data-ro="' + key + '">' +
      fmtAny(value, 3) + '</b><em>' + esc(unit || '') + '</em></div>';
  }
  // 读数按物理量固定语义色（动能青 / 势能紫 / 总能量琥珀），与主题 --vz-sem-* 对应。
  function roSem(label) {
    var s = String(label || '');
    if (s.indexOf('动能') >= 0) return ' ro-kinetic';
    if (s.indexOf('势能') >= 0) return ' ro-potential';
    if (/机械能|总能量/.test(s)) return ' ro-total';
    return '';
  }
  var roSynced = false;
  function buildReadouts() {
    if (!readouts) return;
    var info = periodInfo();
    var e0 = energyOf(initialState());
    var html = '';
    html += readoutHtml('period', WORDS.period || '周期', 's', info.period, '', true, dampingLabel(info.category));
    if (kind === 'pendulum') html += readoutHtml('small', WORDS.smallAnglePeriod || '小角周期', 's', info.small);
    html += readoutHtml('frequency', WORDS.frequency || '频率', 'Hz', info.frequency);
    html += readoutHtml('damping', WORDS.dampingState || '阻尼状态', '', dampingLabel(info.category));
    html += readoutHtml('initialEnergy', WORDS.initialEnergy || '初始机械能', 'J', e0.kinetic + e0.potential, ' ro-total');
    html += readoutHtml('kinetic', WORDS.kinetic || '当前动能', 'J', 0, ' ro-kinetic');
    html += readoutHtml('potential', WORDS.potential || '当前势能', 'J', 0, ' ro-potential');
    html += readoutHtml('totalEnergy', WORDS.totalEnergy || '当前机械能', 'J', 0, ' ro-total');
    (SPEC.readouts || []).forEach(function (r, i) {
      html += '<div class="vz-readout' + roSem(r.label) + '"><span data-vz-field="readouts.' + i + '.label">' +
        esc(r.label) + '</span><b data-vz-field="readouts.' + i + '.value" data-ro-custom="' + i +
        '">—</b><em>' + esc(r.unit || '') + '</em></div>';
    });
    readouts.innerHTML = html;
    roSynced = false;
    updateReadouts(currentState(), true);
  }
  function setRo(key, value, flash) {
    if (!readouts) return;
    var el = readouts.querySelector('[data-ro="' + key + '"]');
    if (!el) return;
    var text = fmtAny(value, 3);
    if (el.textContent === text) return;
    el.textContent = text;
    // 只在参数驱动的整表刷新时闪；播放中的动能/势能每帧都变，闪会变成常亮。
    if (flash && roSynced && el.parentNode) {
      var card = el.parentNode;
      card.classList.remove('is-flash');
      void card.offsetWidth;
      card.classList.add('is-flash');
    }
  }
  function updateReadouts(s, full) {
    if (!readouts) return;
    if (full) {
      var info = periodInfo();
      var e0 = energyOf(initialState());
      setRo('period', info.period, true);
      setRo('small', info.small, true);
      setRo('frequency', info.frequency, true);
      setRo('damping', dampingLabel(info.category), true);
      setRo('initialEnergy', e0.kinetic + e0.potential, true);
      var badge = readouts.querySelector('[data-ro-badge="period"]');
      if (badge) badge.textContent = dampingLabel(info.category);
      var vars = derivedValues();
      (SPEC.readouts || []).forEach(function (r, i) {
        var el = readouts.querySelector('[data-ro-custom="' + i + '"]');
        if (!el) return;
        var value;
        if (r.expr) { try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; } }
        else value = Number(r.value);
        var text = fmt(value, r.digits);
        if (el.textContent === text) return;
        el.textContent = text;
        if (roSynced && el.parentNode) {
          var card = el.parentNode;
          card.classList.remove('is-flash');
          void card.offsetWidth;
          card.classList.add('is-flash');
        }
      });
    }
    var e = energyOf(s);
    setRo('kinetic', e.kinetic);
    setRo('potential', e.potential);
    setRo('totalEnergy', e.kinetic + e.potential);
    if (full) roSynced = true;
  }

  // 圆角矩形路径：振动台架里反复用（质量块、油缸、能量条底）。
  function roundRectPath(x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
  // 斜线阴影：左墙/天花板/导轨的机械工程感都靠它，避免大面积实心色块。
  function drawHatchRect(x, y, w, h, gap, color) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    var step = Math.max(4, gap || 7);
    for (var i = -h; i < w + h; i += step) {
      ctx.beginPath();
      ctx.moveTo(x + i, y + h);
      ctx.lineTo(x + i + h, y);
      ctx.stroke();
    }
    ctx.restore();
  }
  // 画布底：细网格 22px + 主网格 110px + 中心聚光 + 四角暗角。
  function drawStageBg(w, h) {
    fillCanvasBg(w, h);
    var gl = css('--vz-gridline', 'rgba(120,150,190,.10)');
    ctx.save();
    ctx.strokeStyle = gl;
    ctx.lineWidth = 1;
    var x, y;
    for (x = 0.5; x < w; x += 22) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 22) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.globalAlpha = 0.8;
    for (x = 0.5; x < w; x += 110) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 110) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.restore();
    var spot = ctx.createRadialGradient(w * 0.5, h * 0.42, 8, w * 0.5, h * 0.42, Math.max(w, h) * 0.62);
    spot.addColorStop(0, css('--vz-accent-soft', 'rgba(47,111,237,.10)'));
    spot.addColorStop(0.55, 'rgba(0,0,0,0)');
    ctx.fillStyle = spot;
    ctx.fillRect(0, 0, w, h);
    var vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.30, w / 2, h / 2, Math.max(w, h) * 0.74);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,.17)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }
  function niceStep(span) {
    var raw = Math.max(1e-9, span / 6);
    var pow = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var n = raw / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  }
  // 质量块：渐变金属面 + 顶部高光 + 握把纹 + 描边；拖影复用同一轮廓。
  function drawMassBlock(cx, cy, bw, bh, color, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha == null ? 1 : alpha;
    roundRectPath(cx - bw / 2, cy - bh / 2, bw, bh, 7);
    ctx.fillStyle = color;
    ctx.fill();
    var g = ctx.createLinearGradient(0, cy - bh / 2, 0, cy + bh / 2);
    g.addColorStop(0, 'rgba(255,255,255,.36)');
    g.addColorStop(0.34, 'rgba(255,255,255,.04)');
    g.addColorStop(1, 'rgba(0,0,0,.26)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.28)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    if (alpha == null || alpha > 0.5) {
      ctx.strokeStyle = 'rgba(0,0,0,.24)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (var k = -1; k <= 1; k++) {
        ctx.beginPath();
        ctx.moveTo(cx + k * bw * 0.18, cy - bh * 0.22);
        ctx.lineTo(cx + k * bw * 0.18, cy + bh * 0.22);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,.45)';
      ctx.beginPath();
      ctx.arc(cx - bw * 0.28, cy - bh * 0.30, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  function drawSpring(x1, x2, cy, color) {
    var coils = 16;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    var lead = Math.max(6, Math.min(16, (x2 - x1) * 0.10));
    ctx.moveTo(x1, cy);
    ctx.lineTo(x1 + lead, cy);
    var span = Math.max(10, x2 - x1 - lead * 2);
    for (var i = 1; i <= coils; i++) {
      var px = x1 + lead + span * i / coils;
      ctx.lineTo(px, cy + (i % 2 ? -14 : 14));
    }
    ctx.lineTo(x2, cy);
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
  }
  // 阻尼器：墙上一段油缸 + 两根伸缩杆，缸体随质量块移动到中段。
  function drawDashpot(wallX, massLeft, cy, color) {
    var y = cy + 24;
    var x1 = wallX + 4;
    var x2 = massLeft - 4;
    if (x2 - x1 < 46) return;
    var cw = Math.min(58, (x2 - x1) * 0.34);
    var cx = (x1 + x2) / 2 - cw / 2;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(cx, y);
    ctx.moveTo(cx + cw, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    roundRectPath(cx, y - 7, cw, 14, 4);
    ctx.fillStyle = css('--vz-panel-2', '#1d2633');
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.22;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx + cw * 0.54, y - 6);
    ctx.lineTo(cx + cw * 0.54, y + 6);
    ctx.stroke();
    ctx.restore();
  }
  function drawRuler(x0, x1, y, eq, scale, accent, muted) {
    ctx.save();
    ctx.strokeStyle = muted;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    var span = (x1 - x0) / scale;
    var step = niceStep(span);
    var digits = Math.max(0, Math.ceil(-Math.log(step) / Math.LN10));
    var start = Math.ceil((x0 - eq) / scale / step) * step;
    ctx.font = font(9.5, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (var v = start; v * scale + eq <= x1 + 0.5; v += step) {
      var px = eq + v * scale;
      if (px < x0 - 0.5) continue;
      var zero = Math.abs(v) < step * 1e-6;
      ctx.strokeStyle = zero ? accent : muted;
      ctx.globalAlpha = zero ? 1 : 0.5;
      ctx.beginPath();
      ctx.moveTo(px, y);
      ctx.lineTo(px, y + (zero ? 9 : 5));
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (!zero) {
        ctx.fillStyle = muted;
        ctx.fillText(fmt(v, digits), px, y + 8);
      }
    }
    ctx.fillStyle = muted;
    ctx.font = font(9.5, 600);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('x / m', x1, y - 3);
    ctx.restore();
  }
  function drawHudPill(rightX, y, text, color) {
    ctx.save();
    ctx.font = font(10.5, 700);
    var tw = ctx.measureText(text).width;
    var pw = tw + 16;
    var x = rightX - pw;
    roundRectPath(x, y, pw, 19, 9.5);
    ctx.fillStyle = css('--vz-panel-2', '#1d2633');
    ctx.fill();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + pw / 2, y + 9.8);
    ctx.restore();
  }

  function drawEnergyBar(w, h, e) {
    var e0 = energyOf(initialState());
    var total0 = e0.kinetic + e0.potential;
    var total = e.kinetic + e.potential;
    if (!isFinite(total0) || total0 <= 0) return;
    var kinetic = css('--vz-sem-kinetic', css('--vz-series-1', '#0e7490'));
    var potential = css('--vz-sem-potential', css('--vz-series-4', '#7c3aed'));
    var totalColor = css('--vz-sem-total', css('--vz-series-5', '#b45309'));
    var muted = css('--vz-muted', '#5b6b80');
    var x = 14, labelW = 58, rowH = 8, gap = 7;
    var barW = Math.min(210, Math.max(84, w * 0.40 - labelW));
    var bx = x + labelW;
    var top = h - (rowH * 3 + gap * 2) - 26;
    // 背板：能量条压在坐标轴上方，没有底板会和刻度文字糊成一行。
    var panelX = 8, panelY = top - 32;
    var panelW = Math.min(w - 16, labelW + barW + 60);
    var panelH = rowH * 3 + gap * 2 + 40;
    ctx.save();
    roundRectPath(panelX, panelY, panelW, panelH, 9);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.globalAlpha = 0.90;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = css('--vz-line-2', muted);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    var rows = [
      { label: WORDS.kinetic || '当前动能', value: e.kinetic, color: kinetic },
      { label: WORDS.potential || '当前势能', value: e.potential, color: potential },
      { label: WORDS.totalEnergy || '当前机械能', value: total, color: totalColor, total: true }
    ];
    // 三条横杠分别对应动能/势能/机械能；机械能一条用初始值虚线做基准，耗散一眼可见。
    ctx.save();
    ctx.font = font(9.5, 700);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = muted;
    ctx.fillText((WORDS.initialEnergy || '初始机械能') + ' ' + fmt(total0, 2) + ' J', panelX + 9, top - 12);
    ctx.restore();
    rows.forEach(function (r, i) {
      var ry = top + i * (rowH + gap);
      ctx.save();
      ctx.font = font(9.5, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = r.color;
      ctx.fillText(r.label, x, ry + rowH / 2);
      ctx.restore();
      roundRectPath(bx, ry, barW, rowH, rowH / 2);
      ctx.fillStyle = css('--vz-panel-2', '#1d2633');
      ctx.fill();
      ctx.strokeStyle = css('--vz-line-2', muted);
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
      var frac = Math.max(0, Math.min(1, r.value / total0));
      if (frac > 0.005) {
        ctx.save();
        roundRectPath(bx, ry, barW, rowH, rowH / 2);
        ctx.clip();
        ctx.fillStyle = r.color;
        ctx.globalAlpha = r.total ? 0.92 : 0.82;
        ctx.fillRect(bx, ry, barW * frac, rowH);
        ctx.restore();
      }
      if (r.total) {
        // 初始机械能基准线：机械能条越过它就是“多了”，低于它就是耗散。
        ctx.save();
        ctx.strokeStyle = totalColor;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx + barW, ry - 2.5);
        ctx.lineTo(bx + barW, ry + rowH + 2.5);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.font = font(9.5, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = muted;
      ctx.fillText(fmt(r.value, 2) + ' J', bx + barW + 7, ry + rowH / 2);
      ctx.restore();
    });
  }

  // 相图（x–v）：左上角 inset，保留整段历史轨迹，最近一小段加粗成“短尾巴”，
  // 当前状态用发光点标出。放右上会压住弹簧墙/摆球；窗口太窄或太矮时不画。
  function phasePush(s) {
    var lastPoint = phase[phase.length - 1];
    if (lastPoint && Math.abs(lastPoint.x - s.x) < 1e-7 && Math.abs(lastPoint.v - s.v) < 1e-7) return;
    phase.push({ x: s.x, v: s.v });
    if (phase.length > 320) phase.shift();
  }
  function phaseBounds(s) {
    var e0 = energyOf(initialState());
    var total0 = Math.max(1e-9, e0.kinetic + e0.potential);
    var xAmp, vAmp;
    if (kind === 'spring') {
      xAmp = Math.sqrt(2 * total0 / Math.max(1e-9, num('k', 4)));
      vAmp = Math.sqrt(2 * total0 / Math.max(1e-9, num('m', 1)));
    } else {
      var L = Math.max(1e-9, num('L', 1));
      var mgL = Math.max(1e-9, num('m', 1) * num('g', 9.8) * L);
      var cosA = 1 - total0 / mgL;
      xAmp = total0 >= 2 * mgL ? Math.PI : Math.acos(Math.max(-1, Math.min(1, cosA)));
      vAmp = Math.sqrt(2 * total0 / (Math.max(1e-9, num('m', 1)) * L * L));
    }
    return {
      x: Math.max(xAmp * 1.12, Math.abs(s.x) * 1.05, 1e-3),
      v: Math.max(vAmp * 1.12, Math.abs(s.v) * 1.05, 1e-3)
    };
  }
  function drawPhase(w, h, s) {
    if (w < 320 || h < 380) return;
    var pw = Math.max(120, Math.min(178, w * 0.30));
    var ph = Math.max(96, Math.min(112, h * 0.26));
    var x = 12;
    var y = 42;
    var accent = css('--vz-accent', '#2f6fed');
    var muted = css('--vz-muted', '#5b6b80');
    var lim = phaseBounds(s);
    var px0 = x + 24, px1 = x + pw - 11;
    var py0 = y + 24, py1 = y + ph - 14;
    var cx = (px0 + px1) / 2, cy = (py0 + py1) / 2;
    var hw = Math.max(12, (px1 - px0) / 2), hh = Math.max(10, (py1 - py0) / 2);
    function mx(v) { return cx + (v / lim.x) * hw; }
    function my(v) { return cy - (v / lim.v) * hh; }
    ctx.save();
    roundRectPath(x, y, pw, ph, 9);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.globalAlpha = 0.92;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = css('--vz-line-2', muted);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = font(9.5, 700);
    ctx.fillStyle = accent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText((WORDS.phase || '相图') + ' x–v', x + 9, y + 7);
    // 坐标轴：只画十字与轴名，不标刻度，inset 保持干净。
    ctx.strokeStyle = css('--vz-line-2', muted);
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px0, cy + 0.5); ctx.lineTo(px1, cy + 0.5);
    ctx.moveTo(cx + 0.5, py0); ctx.lineTo(cx + 0.5, py1);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.font = font(9, 600);
    ctx.fillStyle = muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('x', px1, cy - 2);
    ctx.textAlign = 'left';
    ctx.fillText('v', cx + 3, py0 + 1);
    function pathRange(from) {
      ctx.beginPath();
      for (var i = from; i < phase.length; i++) {
        var px = mx(phase[i].x), py = my(phase[i].v);
        if (i === from) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    if (phase.length > 1) {
      ctx.strokeStyle = accent;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 1;
      pathRange(0);
      var tailStart = Math.max(0, phase.length - 36);
      ctx.globalAlpha = 0.52;
      ctx.lineWidth = 1.6;
      pathRange(tailStart);
      var shortStart = Math.max(0, phase.length - 10);
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 2.3;
      pathRange(shortStart);
      ctx.globalAlpha = 1;
    }
    var dotX = mx(s.x), dotY = my(s.v);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.20;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function draw() {
    var size = resize();
    var w = size.w, h = size.h;
    // 底部 84px 留给能量条面板：机构/摆球/刻度尺都在 chartH 内排布，避免压住读数。
    var chartH = Math.max(180, h - 84);
    ctx.clearRect(0, 0, w, h);
    drawStageBg(w, h);
    var s = currentState();
    var e = energyOf(s);
    phasePush(s);
    var accent = css('--vz-accent', '#2f6fed');
    var accent2 = css('--vz-accent-2', '#2563eb');
    var muted = css('--vz-muted', '#5b6b80');
    var dim = css('--vz-dim', '#6a7f9f');
    var line2 = css('--vz-line-2', css('--vz-line', '#d7e0ee'));
    var panel2 = css('--vz-panel-2', '#1d2633');
    var kinetic = css('--vz-sem-kinetic', css('--vz-series-1', '#0e7490'));
    var potential = css('--vz-sem-potential', css('--vz-series-4', '#7c3aed'));
    var totalColor = css('--vz-sem-total', css('--vz-series-5', '#b45309'));
    var info = periodInfo();
    var stateColor = info.category === 'critical' ? css('--vz-warn', '#d97706')
      : (info.category === 'over' ? css('--vz-bad', '#e11d48') : accent);
    var dampingText = zeta() < 1e-9 ? (WORDS.undamped || '无阻尼') : dampingLabel(info.category);

    // 拖影与端点涟漪：只在播放时累积，暂停/重置后清掉。
    if (playing) {
      if (!trail.length || Math.abs(trail[trail.length - 1].x - s.x) > 1e-7) trail.push({ x: s.x });
      while (trail.length > 8) trail.shift();
      var dir = s.v >= 0 ? 1 : -1;
      if (lastDir !== 0 && dir !== lastDir) ripples.push({ x: s.x, age: 0 });
      lastDir = dir;
      for (var ri = ripples.length - 1; ri >= 0; ri--) {
        ripples[ri].age += 1 / 60;
        if (ripples[ri].age > 0.7) ripples.splice(ri, 1);
      }
    }

    if (kind === 'spring') {
      var w0 = omega0();
      var cy = Math.round(chartH * 0.58);
      var wallX = Math.round(Math.max(34, w * 0.10));
      var eq = Math.round(w * 0.54);
      var bw = Math.max(50, Math.min(86, w * 0.13));
      var bh = Math.round(bw * 0.80);
      var amp = Math.max(0.06, Math.abs(num('x0', 0)) + Math.abs(num('v0', 0)) / Math.max(0.2, w0), Math.abs(s.x));
      var leftRoom = Math.max(32, eq - wallX - bw / 2 - 28);
      var rightRoom = Math.max(32, w - 46 - bw / 2 - eq);
      var scale = Math.min((w * 0.34) / amp, leftRoom / amp, rightRoom / amp);
      var mx = eq + s.x * scale;
      var massLeft = mx - bw / 2;
      var railY = cy + bh / 2 + 12;
      var dispY = railY + 22;
      // 刻度尺沉到画布底部，用一条投影虚线把质量块的位置引下来——高画布下不留整块空白。
      var rulerY = Math.max(dispY + 30, chartH - 26);
      var springX1 = wallX + 4;
      var springX2 = Math.max(springX1 + 26, massLeft - 3);

      // 墙：面板 + 斜线阴影 + 上下端盖。相图占左上角时，墙顶从相图下沿开始。
      var wallTop = cy - Math.min(120, chartH * 0.28);
      if (w >= 320 && h >= 380) {
        wallTop = Math.max(wallTop, 42 + Math.max(96, Math.min(112, h * 0.26)) + 6);
      }
      var wallBot = cy + Math.min(120, chartH * 0.28);
      ctx.fillStyle = panel2;
      ctx.fillRect(wallX - 13, wallTop, 13, wallBot - wallTop);
      drawHatchRect(wallX - 13, wallTop, 13, wallBot - wallTop, 6, line2);
      ctx.strokeStyle = line2;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(wallX, wallTop - 5);
      ctx.lineTo(wallX, wallBot + 5);
      ctx.stroke();
      ctx.fillStyle = panel2;
      ctx.fillRect(wallX - 16, wallTop - 5, 19, 4);
      ctx.fillRect(wallX - 16, wallBot + 1, 19, 4);

      // 导轨与地面阴影。
      ctx.strokeStyle = line2;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(wallX, railY);
      ctx.lineTo(w - 30, railY);
      ctx.stroke();
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(wallX, railY + 4);
      ctx.lineTo(w - 30, railY + 4);
      ctx.stroke();
      ctx.globalAlpha = 1;
      drawHatchRect(wallX, railY + 4, w - 30 - wallX, 8, 6, line2);

      // 平衡位置虚线 + 刻度尺。
      ctx.save();
      ctx.strokeStyle = line2;
      ctx.globalAlpha = 0.8;
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(eq, cy - bh / 2 - 46);
      ctx.lineTo(eq, rulerY);
      ctx.stroke();
      ctx.restore();
      drawRuler(wallX, w - 30, rulerY, eq, scale, accent, muted);
      // 质量块位置投影到刻度尺：一条虚线 + 小三角指针。
      ctx.save();
      ctx.strokeStyle = line2;
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([3, 5]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx, cy + bh / 2 + 5);
      ctx.lineTo(mx, rulerY - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(mx, rulerY - 1);
      ctx.lineTo(mx - 4, rulerY - 7);
      ctx.lineTo(mx + 4, rulerY - 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.font = font(9.5, 700);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('0', eq, rulerY - 2);

      // 拖影（先画，压在实体下面）。
      for (var ti = 0; ti < trail.length - 1; ti++) {
        var tx = eq + trail[ti].x * scale;
        drawMassBlock(tx, cy, bw, bh, accent, 0.05 + 0.02 * ti);
      }
      // 端点涟漪。
      for (var rj = 0; rj < ripples.length; rj++) {
        var rp = ripples[rj];
        var age = rp.age / 0.7;
        ctx.strokeStyle = totalColor;
        ctx.globalAlpha = 0.34 * (1 - age);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(eq + rp.x * scale, cy, 12 + age * 60, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // 阻尼器（ζ>0 才有）。
      if (zeta() > 1e-3) drawDashpot(wallX, massLeft, cy, stateColor);
      // 弹簧 + 质量块。
      drawSpring(springX1, springX2, cy, stateColor);
      ctx.fillStyle = 'rgba(0,0,0,.16)';
      ctx.beginPath();
      ctx.ellipse(mx, railY + 1, bw * 0.52, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      drawMassBlock(mx, cy, bw, bh, stateColor, 1);

      // 位移箭头（平衡位置 → 质量块中心）。
      var dpx = mx - eq;
      if (Math.abs(dpx) > 2) {
        drawArrow(eq, dispY, mx, dispY, accent, 1.8, false, 7);
        ctx.fillStyle = accent;
        ctx.font = font(10.5, 600);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText((WORDS.displacement || '位移') + ' ' + (s.x >= 0 ? '+' : '') + fmt(s.x, 2) + ' m',
          (eq + mx) / 2, dispY + 3);
      } else {
        ctx.fillStyle = muted;
        ctx.font = font(10.5, 600);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText((WORDS.displacement || '位移') + ' 0 m', eq + 6, dispY + 3);
      }

      // 速度 / 加速度箭头（画在质量块上方，长度归一化）。
      var vmax = Math.max(0.12, amp * w0);
      var vlen = Math.max(-1, Math.min(1, s.v / vmax)) * Math.min(72, w * 0.13);
      if (Math.abs(vlen) > 2) {
        drawArrow(mx, cy - bh / 2 - 22, mx + vlen, cy - bh / 2 - 22, kinetic, 2, false, 8);
        ctx.fillStyle = kinetic;
        ctx.font = font(10, 700);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(WORDS.velocity || '速度', mx + vlen / 2, cy - bh / 2 - 26);
      }
      var alen = Math.max(-1, Math.min(1, -s.x / Math.max(0.001, amp))) * Math.min(54, w * 0.10);
      if (Math.abs(alen) > 2) {
        drawArrow(mx, cy - bh / 2 - 46, mx + alen, cy - bh / 2 - 46, totalColor, 1.6, true, 7);
        ctx.fillStyle = totalColor;
        ctx.font = font(9.5, 600);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('a', mx + alen / 2, cy - bh / 2 - 50);
      }

      // HUD：左上时刻与状态，右上阻尼状态胶囊。
      ctx.fillStyle = muted;
      ctx.font = font(10.5, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('t = ' + fmt(state.t, 2) + ' s', 13, 11);
      ctx.fillStyle = dim;
      ctx.fillText('x = ' + (s.x >= 0 ? '+' : '') + fmt(s.x, 3) + ' m · v = ' +
        (s.v >= 0 ? '+' : '') + fmt(s.v, 3) + ' m/s', 13, 27);
      drawHudPill(w - 12, 10, 'ζ ' + fmt(zeta(), 2) + ' · ' + dampingText, stateColor);
    } else {
      var pivotX = Math.round(w / 2);
      var pivotY = Math.round(Math.max(48, Math.min(chartH * 0.14, 82)));
      // 摆长按画布高度吃满，同时按最大摆角反推上限，避免摆球甩出画布。
      var thAmp = Math.abs(num('theta0', 20)) * Math.PI / 180 +
        Math.abs(num('omega0', 0)) / Math.max(0.2, omega0());
      var maxLen = (w / 2 - 50) / Math.max(0.18, Math.sin(Math.min(1.45, thAmp)));
      var lenPx = Math.max(110, Math.min(chartH - pivotY - 60, maxLen, 380));
      var th = s.x;
      var bx = pivotX + Math.sin(th) * lenPx;
      var by = pivotY + Math.cos(th) * lenPx;

      // 天花板横梁 + 斜线阴影 + 支点。
      var beamW = Math.min(w * 0.42, 220);
      ctx.fillStyle = panel2;
      ctx.fillRect(pivotX - beamW / 2, pivotY - 15, beamW, 11);
      drawHatchRect(pivotX - beamW / 2, pivotY - 15, beamW, 11, 5, line2);
      ctx.strokeStyle = line2;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(pivotX - beamW / 2, pivotY - 15, beamW, 11);

      // 平衡位置虚线。
      ctx.save();
      ctx.strokeStyle = line2;
      ctx.globalAlpha = 0.8;
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(pivotX, pivotY + lenPx + 18);
      ctx.stroke();
      ctx.restore();

      // 角度弧 + 端点刻度 + θ 标注。
      var a0 = Math.PI / 2, a1 = Math.PI / 2 - th;
      ctx.strokeStyle = css('--vz-accent-soft', 'rgba(47,111,237,.14)');
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, lenPx * 0.52, Math.min(a0, a1), Math.max(a0, a1));
      ctx.stroke();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, lenPx * 0.52, Math.min(a0, a1), Math.max(a0, a1));
      ctx.stroke();
      ctx.globalAlpha = 1;
      var arcR = lenPx * 0.52;
      ctx.fillStyle = accent;
      ctx.font = font(10.5, 700);
      ctx.textAlign = th >= 0 ? 'left' : 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('θ ' + fmt(th * 180 / Math.PI, 1) + '°',
        pivotX + Math.sin(th / 2) * (arcR + 14), pivotY + Math.cos(th / 2) * (arcR + 14));

      // 拖影与涟漪。
      for (var pti = 0; pti < trail.length - 1; pti++) {
        var pth = trail[pti].x;
        var pxg = pivotX + Math.sin(pth) * lenPx;
        var pyg = pivotY + Math.cos(pth) * lenPx;
        ctx.globalAlpha = 0.05 + 0.02 * pti;
        ctx.fillStyle = stateColor;
        ctx.beginPath();
        ctx.arc(pxg, pyg, Math.max(10, lenPx * 0.065), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      for (var prj = 0; prj < ripples.length; prj++) {
        var prp = ripples[prj];
        var page = prp.age / 0.7;
        var prx = pivotX + Math.sin(prp.x) * lenPx;
        var pry = pivotY + Math.cos(prp.x) * lenPx;
        ctx.strokeStyle = totalColor;
        ctx.globalAlpha = 0.34 * (1 - page);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(prx, pry, 20 + page * 56, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // 摆线：双层描边做出绳的质感。
      ctx.strokeStyle = 'rgba(0,0,0,.18)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.strokeStyle = css('--vz-axis', '#7d8ca0');
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(bx, by);
      ctx.stroke();

      // 支点轴 + 阻尼轴套（ζ>0 时出现）。
      ctx.fillStyle = panel2;
      ctx.strokeStyle = line2;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = stateColor;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, 2.6, 0, Math.PI * 2);
      ctx.fill();
      if (zeta() > 1e-3) {
        ctx.strokeStyle = stateColor;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(pivotX, pivotY, 11, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(pivotX, pivotY, 11, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 摆球：径向渐变 + 左上高光 + 阴影。
      var bobR = Math.max(13, Math.min(22, lenPx * 0.075));
      ctx.fillStyle = 'rgba(0,0,0,.16)';
      ctx.beginPath();
      ctx.ellipse(bx, by + bobR + 8, bobR * 0.8, 4, th, 0, Math.PI * 2);
      ctx.fill();
      var bg = ctx.createRadialGradient(bx - bobR * 0.35, by - bobR * 0.4, bobR * 0.15, bx, by, bobR);
      bg.addColorStop(0, 'rgba(255,255,255,.55)');
      bg.addColorStop(0.42, stateColor);
      bg.addColorStop(1, 'rgba(0,0,0,.18)');
      ctx.fillStyle = stateColor;
      ctx.beginPath();
      ctx.arc(bx, by, bobR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(bx, by, bobR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.24)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(bx, by, bobR, 0, Math.PI * 2);
      ctx.stroke();

      // 速度箭头沿切线方向；长度归一化。
      var vmaxP = Math.max(0.15, Math.abs(num('theta0', 20)) * Math.PI / 180 * omega0());
      var vlenP = Math.max(-1, Math.min(1, s.v / vmaxP)) * Math.min(74, w * 0.14);
      if (Math.abs(vlenP) > 2) {
        drawArrow(bx, by, bx + Math.cos(th) * vlenP, by - Math.sin(th) * vlenP, kinetic, 2, false, 8);
        ctx.fillStyle = kinetic;
        ctx.font = font(10, 700);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(WORDS.velocity || '速度',
          bx + Math.cos(th) * vlenP * 0.55, by - Math.sin(th) * vlenP * 0.55 - 6);
      }

      // HUD：左上时刻与角状态，右上周期/阻尼状态。
      ctx.fillStyle = muted;
      ctx.font = font(10.5, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('t = ' + fmt(state.t, 2) + ' s', 13, 11);
      ctx.fillStyle = dim;
      ctx.fillText('θ = ' + (th >= 0 ? '+' : '') + fmt(th * 180 / Math.PI, 2) + '° · ω = ' +
        (s.v >= 0 ? '+' : '') + fmt(s.v, 3) + ' rad/s', 13, 27);
      drawHudPill(w - 12, 10, (info.period ? 'T ' + fmt(info.period, 2) + ' s · ' : '') + dampingText, stateColor);
    }
    drawPhase(w, h, s);
    drawEnergyBar(w, h, e);
    if (legend) {
      legend.innerHTML = '<span class="vz-legend-item"><i style="background:' + kinetic + '"></i>' +
        (WORDS.kinetic || '当前动能') + '</span><span class="vz-legend-item"><i style="background:' + potential +
        '"></i>' + (WORDS.potential || '当前势能') + '</span><span class="vz-legend-item"><i style="background:' +
        totalColor + '"></i>' + (WORDS.totalEnergy || '当前机械能') + '</span>';
    }
  }

  function resetSim() {
    state.t = 0;
    if (kind === 'pendulum') pendReset();
    trail.length = 0;
    ripples.length = 0;
    phase.length = 0;
    lastDir = 0;
    last = 0;
    draw();
    updateReadouts(currentState(), true);
  }
  function autoDuration() {
    var w0 = omega0();
    return Math.max(4, Math.min(20, (2 * Math.PI / w0) * 3));
  }
  // 校验桥（第 3 步）：标准模型由模板自己声明，不再靠模型在 HTML 里手挂。
  // 无阻尼弹簧振子/小角单摆才开校验；阻尼或大摆角时 sample 返回 null，
  // 宿主采样不到点就静默撤角标——不会把能量耗散误判成“守恒漂移”。
  var checkClock = 0;
  function checkAllowed() {
    if (zeta() > 1e-9) return false;
    if (kind === 'pendulum' && Math.abs(num('theta0', 20)) > 20) return false;
    return true;
  }
  function installCheckBridge() {
    try {
      window.__PHYMATHIA_VIZ__ = {
        get model() { return kind === 'spring' ? 'spring-mass' : 'pendulum'; },
        get params() {
          return kind === 'spring'
            ? { m: num('m', 1), k: num('k', 4) }
            : { L: num('L', 1), g: num('g', 9.8) };
        },
        sample: function () {
          if (!checkAllowed() || checkClock <= 1e-6) return null;
          var s = currentState();
          var e = energyOf(s);
          return { t: checkClock, energy: { kinetic: e.kinetic, potential: e.potential } };
        }
      };
    } catch (e) { /* 校验桥只是增益，失败不影响模板 */ }
  }
  function tick(now) {
    if (!playing) return;
    if (!last) last = now;
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    state.t += dt;
    checkClock += dt;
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
  installCheckBridge();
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
  var INV = (typeof VZ_INV === 'object' && VZ_INV) ? VZ_INV : null;
  var FALLBACK_PALETTE = ['#2f6fed', '#e0563f', '#1f9d74', '#8a5cf6', '#d08a00', '#0f8fa8'];
  var data = SPEC.data || {};
  // P1：默认开网格（契约里旧默认是 x/y 两条轴）。
  var guides = (Array.isArray(data.guides) && data.guides.length) ? data.guides : ['x', 'y', 'grid'];
  var params = {};
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });
  var paramDefs = {};
  (SPEC.parameters || []).forEach(function (p) { if (p && p.id) paramDefs[p.id] = p; });
  var derivedDefs = {};
  (SPEC.derived || []).forEach(function (d) { if (d && d.id) derivedDefs[d.id] = d; });
  var vectors = [];
  var paths = [];
  var annotations = [];
  var field = null;
  var construction = { quads: [], angles: [], projections: [] };
  var arrowMax = 1;
  var view = null;
  var userView = false;
  var drag = null;
  var tipDrag = null;
  var hover = null;
  var hoverVector = -1;
  var lastRo = null;
  var labelBoxes = [];
  // P2：合力尖端的 0.8s 渐隐轨迹；只在用户拖参数/拖箭头时记录，初始加载不画。
  var tail = [];
  var tailRaf = 0;
  var TAIL_MS = 800;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // 读数按物理量固定语义色：F₁ 青、F₂ 绿、合力橙红（分力/切向/法向按顺序归位）。
  function roSem(label) {
    var s = String(label || '');
    if (/合力|合矢量|合速度|合成|总量/.test(s)) return ' ro-sum';
    if (/^F\s*1\b|^F₁|分力\s*1|切向/.test(s)) return ' ro-f1';
    if (/^F\s*2\b|^F₂|分力\s*2|法向/.test(s)) return ' ro-f2';
    if (s.indexOf('动能') >= 0) return ' ro-kinetic';
    if (s.indexOf('势能') >= 0) return ' ro-potential';
    if (/机械能|总能量/.test(s)) return ' ro-total';
    return '';
  }
  // 画布底：优先用主题的上下渐变 token（家族差异在 viz-theme.js），缺 token 时退回纯色面板。
  function fillCanvasBg(w, h) {
    var top = css('--vz-canvas-top', '');
    var bot = css('--vz-canvas-bot', '');
    if (top && bot) {
      var g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, top);
      g.addColorStop(1, bot);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = css('--vz-panel', '#fff');
    }
    ctx.fillRect(0, 0, w, h);
  }
  function css(name, fallback) {
    var v = '';
    try { v = getComputedStyle(document.body).getPropertyValue(name) || ''; } catch (e) {}
    v = String(v).trim();
    return v || fallback || '';
  }
  function rgbaOf(color, alpha) {
    var c = String(color == null ? '' : color).trim();
    var m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h, 16);
      return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
    }
    var m2 = c.match(/^rgba?\(([^)]+)\)$/);
    if (m2) {
      var p = m2[1].split(',').map(function (x) { return x.trim(); });
      if (p.length >= 3) return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + alpha + ')';
    }
    return c;
  }
  // 仪器底：细网格 22px + 主网格 110px + 中心聚光 + 四角暗角（与振动模板同口径）。
  function drawStageBg(w, h) {
    fillCanvasBg(w, h);
    var gl = css('--vz-gridline', 'rgba(120,150,190,.10)');
    ctx.save();
    ctx.strokeStyle = gl;
    ctx.lineWidth = 1;
    var x, y;
    for (x = 0.5; x < w; x += 22) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 22) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.globalAlpha = 0.8;
    for (x = 0.5; x < w; x += 110) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (y = 0.5; y < h; y += 110) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.restore();
    var spot = ctx.createRadialGradient(w * 0.5, h * 0.42, 8, w * 0.5, h * 0.42, Math.max(w, h) * 0.62);
    spot.addColorStop(0, css('--vz-accent-soft', 'rgba(47,111,237,.10)'));
    spot.addColorStop(0.55, 'rgba(0,0,0,0)');
    ctx.fillStyle = spot;
    ctx.fillRect(0, 0, w, h);
    var vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.30, w / 2, h / 2, Math.max(w, h) * 0.74);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,.17)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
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
    var av = Math.abs(v);
    if (av < 1e-9) return '0';
    if (av >= 1000 || (av > 0 && av < 0.001)) return v.toExponential(2);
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
  // 参数依赖：表达式里出现的参数（含 derived 展开），拖箭头尖端时只动这些参数。
  function depsOfExpr(expr, seen) {
    var out = {};
    if (typeof expr !== 'string') return out;
    expr.replace(/[A-Za-z_][A-Za-z0-9_]*/g, function (name) {
      if (paramDefs[name]) out[name] = true;
      else if (derivedDefs[name] && !seen[name]) {
        seen[name] = true;
        var sub = depsOfExpr(derivedDefs[name].expr, seen);
        Object.keys(sub).forEach(function (k) { out[k] = true; });
        seen[name] = false;
      }
      return name;
    });
    return out;
  }
  function depsOfVector(v) {
    var out = {};
    var parts = [];
    (v.from || [0, 0]).forEach(function (x) { parts.push(x); });
    (v.to || []).forEach(function (x) { parts.push(x); });
    parts.forEach(function (part) {
      var sub = depsOfExpr(part, {});
      Object.keys(sub).forEach(function (k) { out[k] = true; });
    });
    return Object.keys(out);
  }
  function drawArrow(x1, y1, x2, y2, color, width, dashed, head, alpha, outline) {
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
    var h = Math.min(head || 10, len * 0.5);
    var a = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - h * Math.cos(a - 0.42), y2 - h * Math.sin(a - 0.42));
    ctx.lineTo(x2 - h * Math.cos(a + 0.42), y2 - h * Math.sin(a + 0.42));
    ctx.closePath();
    ctx.fill();
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.restore();
  }
  function arrowMetrics(mag) {
    var r = arrowMax > 0 ? Math.min(1, mag / arrowMax) : 0;
    var k = Math.sqrt(Math.max(0, r));
    return { width: 1.7 + 2.5 * k, head: 7 + 7 * k };
  }
  function roundRectPath(x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
  function shortLabel(text) {
    var s = String(text == null ? '' : text);
    return s.length > 22 ? s.slice(0, 22) + '…' : s;
  }
  function labelMetrics(text) {
    ctx.save();
    ctx.font = font(12, '600');
    var w = ctx.measureText(String(text)).width;
    ctx.restore();
    return { w: w + 10, h: 18 };
  }
  function clampBox(box) {
    var w = canvas.clientWidth || 600;
    var h = canvas.clientHeight || 400;
    box.w = Math.min(box.w, Math.max(40, w - 8));
    box.x = Math.max(3, Math.min(w - box.w - 3, box.x));
    box.y = Math.max(3, Math.min(h - box.h - 3, box.y));
    return box;
  }
  function boxOverlaps(a, b) {
    return !(a.x + a.w + 2 < b.x || b.x + b.w + 2 < a.x || a.y + a.h + 2 < b.y || b.y + b.h + 2 < a.y);
  }
  function drawLabelBox(text, box, color) {
    ctx.save();
    ctx.fillStyle = rgbaOf(css('--vz-panel', '#fff'), 0.84);
    roundRectPath(box.x, box.y, box.w, box.h, 5);
    ctx.fill();
    ctx.strokeStyle = rgbaOf(css('--vz-line-2', '#ccc'), 0.6);
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = font(12, '600');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, box.x + 5, box.y + box.h / 2 + 0.5);
    ctx.restore();
    labelBoxes.push(box);
  }
  function placeVectorLabel(text, x2, y2, color) {
    var t = shortLabel(text);
    var m = labelMetrics(t);
    var cands = [
      { x: x2 + 9, y: y2 - 23 }, { x: x2 + 9, y: y2 + 5 },
      { x: x2 - m.w - 9, y: y2 - 23 }, { x: x2 - m.w - 9, y: y2 + 5 },
      { x: x2 - m.w / 2, y: y2 - 29 }, { x: x2 - m.w / 2, y: y2 + 11 }
    ];
    var pick = null;
    for (var i = 0; i < cands.length; i++) {
      var b = clampBox({ x: cands[i].x, y: cands[i].y, w: m.w, h: m.h });
      if (!labelBoxes.some(function (box) { return boxOverlaps(box, b); })) { pick = b; break; }
    }
    if (!pick) pick = clampBox({ x: cands[0].x, y: cands[0].y, w: m.w, h: m.h });
    drawLabelBox(t, pick, color);
  }
  function fixedLabel(text, x, y, color, align, baseline) {
    var t = shortLabel(text);
    var m = labelMetrics(t);
    var box = { w: m.w, h: m.h, x: x, y: y };
    if (align === 'center') box.x = x - m.w / 2;
    else if (align === 'right') box.x = x - m.w;
    if (baseline === 'middle') box.y = y - m.h / 2;
    else if (baseline === 'bottom') box.y = y - m.h;
    drawLabelBox(t, clampBox(box), color);
  }
  function buildField(vars) {
    if (!data.field) return null;
    var f = data.field;
    var stepX = Math.max(1e-6, Math.abs(Number(f.x.step) || 0.1));
    var stepY = Math.max(1e-6, Math.abs(Number(f.y.step) || 0.1));
    var xs = [], ys = [];
    for (var x = f.x.min; x <= f.x.max + 1e-9; x += stepX) xs.push(x);
    for (var y = f.y.min; y <= f.y.max + 1e-9; y += stepY) ys.push(y);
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
    var cell = Math.min(stepX, stepY);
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
    arrowMax = 1;
    (data.vectors || []).forEach(function (v, i) {
      var from = v.from ? [evalNum(v.from[0], vars), evalNum(v.from[1], vars)] : [0, 0];
      var to = [evalNum(v.to[0], vars), evalNum(v.to[1], vars)];
      if (!isFinite(from[0]) || !isFinite(from[1]) || !isFinite(to[0]) || !isFinite(to[1])) return;
      var dx = to[0] - from[0], dy = to[1] - from[1];
      var mag = Math.sqrt(dx * dx + dy * dy);
      if (mag > arrowMax) arrowMax = mag;
      vectors.push({
        specIndex: i,
        label: v.label || ('矢量 ' + (i + 1)),
        from: from,
        to: to,
        color: colorOf(v.color, i),
        dashed: !!v.dashed,
        mag: mag,
        paramDeps: depsOfVector(v),
        isResultant: false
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
    buildConstruction();
    // 旧内容单常把平行四边形也画成 data.paths；与模板自动构造重复，且容易把另一条对角线画出来。
    if (construction.quads.length) {
      paths = paths.filter(function (p) { return !/平行四边形/.test(p.label || ''); });
    }
  }
  function eqPoint(a, b) {
    var tol = 1e-6 * Math.max(1, Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]));
    return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  }
  // 同起点的两个矢量自动补平行四边形、对角线、夹角弧；单矢量补分量虚线投影。
  function buildConstruction() {
    construction = { quads: [], angles: [], projections: [] };
    if (field || !vectors.length || vectors.length > 8) return;
    var groups = [];
    vectors.forEach(function (v, i) {
      var g = null;
      for (var k = 0; k < groups.length; k++) {
        if (eqPoint(v.from, groups[k].from)) { g = groups[k]; break; }
      }
      if (!g) { g = { from: v.from.slice(), items: [] }; groups.push(g); }
      g.items.push(i);
    });
    groups.forEach(function (g) {
      if (g.items.length >= 2) {
        var best = null;
        for (var a = 0; a < g.items.length; a++) {
          for (var b = a + 1; b < g.items.length; b++) {
            var ia = g.items[a], ib = g.items[b];
            var va = vectors[ia], vb = vectors[ib];
            var ax = va.to[0] - va.from[0], ay = va.to[1] - va.from[1];
            var bx = vb.to[0] - vb.from[0], by = vb.to[1] - vb.from[1];
            var ma = Math.sqrt(ax * ax + ay * ay);
            var mb = Math.sqrt(bx * bx + by * by);
            if (ma < 1e-9 || mb < 1e-9) continue;
            var cross = ax * by - ay * bx;
            var dot = ax * bx + ay * by;
            var ang = Math.atan2(Math.abs(cross), dot);
            if (ang < 0.10 || ang > Math.PI - 0.10) continue;
            var sum = [va.from[0] + ax + bx, va.from[1] + ay + by];
            var diag = -1;
            for (var c = 0; c < g.items.length; c++) {
              if (c === a || c === b) continue;
              var vk = vectors[g.items[c]];
              if (eqPoint(vk.to, sum)) { diag = g.items[c]; break; }
            }
            var score = ma + mb + (diag >= 0 ? 1e6 : 0);
            if (!best || score > best.score) {
              best = { a: ia, b: ib, diag: diag, sum: sum, from: g.from.slice(), angle: ang, score: score };
            }
          }
        }
        if (best && (g.items.length === 2 || best.diag >= 0)) {
          construction.quads.push(best);
          construction.angles.push(best);
          if (best.diag >= 0) vectors[best.diag].isResultant = true;
        }
      } else if (g.items.length === 1) {
        var i = g.items[0], v = vectors[i];
        var dx = v.to[0] - v.from[0], dy = v.to[1] - v.from[1];
        var mag = Math.sqrt(dx * dx + dy * dy);
        if (mag < 1e-9) return;
        if (Math.abs(dx) > mag * 0.04 && Math.abs(dy) > mag * 0.04) {
          construction.projections.push({ i: i, from: v.from.slice(), end: v.to.slice() });
        }
      }
    });
  }
  function hasPathEdge(p1, p2) {
    return paths.some(function (p) {
      var n = p.points.length;
      var last = p.closed ? n : n - 1;
      for (var i = 0; i < last; i++) {
        var a = p.points[i], b = p.points[(i + 1) % n];
        if ((eqPoint(a, p1) && eqPoint(b, p2)) || (eqPoint(a, p2) && eqPoint(b, p1))) return true;
      }
      return false;
    });
  }
  function unitOf() {
    var u = '';
    (SPEC.readouts || []).some(function (r) {
      if (r && r.unit && r.unit !== '°') { u = r.unit; return true; }
      return false;
    });
    if (!u) {
      (SPEC.symbols || []).some(function (s) {
        if (s && s.unit && s.unit !== '°') { u = s.unit; return true; }
        return false;
      });
    }
    return u;
  }
  function bounds() {
    var xs = [], ys = [];
    vectors.forEach(function (v) {
      xs.push(v.from[0], v.to[0]);
      ys.push(v.from[1], v.to[1]);
    });
    construction.quads.forEach(function (q) {
      xs.push(q.sum[0]);
      ys.push(q.sum[1]);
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
      drawArrow(t.pad.l + t.pad.w - 16, axisY, t.pad.l + t.pad.w - 2, axisY, axis, 1.2, false, 7, 0.9);
    }
    if (guides.indexOf('y') !== -1) {
      ctx.beginPath();
      ctx.moveTo(axisX + 0.5, t.pad.t);
      ctx.lineTo(axisX + 0.5, t.pad.t + t.pad.h);
      ctx.stroke();
      drawArrow(axisX, t.pad.t + 16, axisX, t.pad.t + 2, axis, 1.2, false, 7, 0.9);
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
    // 轴端小箭头会占用最后一点空间，轴名放箭头内侧。
    ctx.font = font(10.5, '700');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    if (guides.indexOf('x') !== -1) ctx.fillText('x', t.pad.l + t.pad.w - 4, axisY - 5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    if (guides.indexOf('y') !== -1) ctx.fillText('y', axisX + 6, t.pad.t + 2);
  }
  function drawConstruction(t) {
    if (!construction.quads.length) return;
    var accent = css('--vz-accent', '#2f6fed');
    construction.quads.forEach(function (q) {
      var from = q.from, A = vectors[q.a].to, B = vectors[q.b].to, S = q.sum;
      var p0 = { x: t.x(from[0]), y: t.y(from[1]) };
      var pA = { x: t.x(A[0]), y: t.y(A[1]) };
      var pB = { x: t.x(B[0]), y: t.y(B[1]) };
      var pS = { x: t.x(S[0]), y: t.y(S[1]) };
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(pA.x, pA.y);
      ctx.lineTo(pS.x, pS.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.closePath();
      ctx.fillStyle = rgbaOf(accent, 0.07);
      ctx.fill();
      ctx.strokeStyle = rgbaOf(accent, 0.5);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      if (!hasPathEdge(A, S)) { ctx.moveTo(pA.x, pA.y); ctx.lineTo(pS.x, pS.y); }
      if (!hasPathEdge(B, S)) { ctx.moveTo(pB.x, pB.y); ctx.lineTo(pS.x, pS.y); }
      if (q.diag < 0 && !hasPathEdge(from, S)) { ctx.moveTo(p0.x, p0.y); ctx.lineTo(pS.x, pS.y); }
      ctx.stroke();
      ctx.restore();
    });
  }
  function rightAngleMark(corner, a, b, color) {
    var ux = a.x - corner.x, uy = a.y - corner.y;
    var vx = b.x - corner.x, vy = b.y - corner.y;
    var lu = Math.sqrt(ux * ux + uy * uy), lv = Math.sqrt(vx * vx + vy * vy);
    if (lu < 10 || lv < 10) return;
    var s = 6;
    var p1 = { x: corner.x + ux / lu * s, y: corner.y + uy / lu * s };
    var p2 = { x: corner.x + vx / lv * s, y: corner.y + vy / lv * s };
    var p3 = { x: p1.x + vx / lv * s, y: p1.y + vy / lv * s };
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  function drawProjections(t) {
    construction.projections.forEach(function (pr) {
      var v = vectors[pr.i];
      var from = pr.from, end = pr.end;
      var dx = end[0] - from[0], dy = end[1] - from[1];
      var c1 = [from[0] + dx, from[1]], c2 = [from[0], from[1] + dy];
      var p0 = { x: t.x(from[0]), y: t.y(from[1]) };
      var pe = { x: t.x(end[0]), y: t.y(end[1]) };
      var pc1 = { x: t.x(c1[0]), y: t.y(c1[1]) };
      var pc2 = { x: t.x(c2[0]), y: t.y(c2[1]) };
      ctx.save();
      ctx.strokeStyle = rgbaOf(v.color, 0.55);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(pe.x, pe.y); ctx.lineTo(pc1.x, pc1.y);
      ctx.moveTo(pe.x, pe.y); ctx.lineTo(pc2.x, pc2.y);
      ctx.stroke();
      ctx.setLineDash([]);
      rightAngleMark(pc1, p0, pe, rgbaOf(v.color, 0.55));
      rightAngleMark(pc2, p0, pe, rgbaOf(v.color, 0.55));
      ctx.restore();
    });
  }
  function drawScaleBar(t) {
    var unit = unitOf();
    var targetPx = 86;
    var raw = targetPx / Math.max(1e-9, t.s);
    var step = niceStep(raw, 4);
    var px = step * t.s;
    if (px < 32) { step *= 2; px = step * t.s; }
    if (px > 150) { step /= 2; px = step * t.s; }
    var x1 = t.pad.l + t.pad.w - 12;
    var x0 = x1 - px;
    var y = t.pad.t + t.pad.h - 12;
    if (x0 < t.pad.l + 8) return;
    ctx.save();
    ctx.strokeStyle = css('--vz-muted', '#5b6b80');
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, y); ctx.lineTo(x1, y);
    ctx.moveTo(x0, y - 4); ctx.lineTo(x0, y + 4);
    ctx.moveTo(x1, y - 4); ctx.lineTo(x1, y + 4);
    ctx.stroke();
    ctx.fillStyle = css('--vz-muted', '#5b6b80');
    ctx.font = font(10.5, '600');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(fmt(step) + (unit ? ' ' + unit : ''), (x0 + x1) / 2, y - 6);
    ctx.restore();
  }
  function distToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    if (len2 < 1e-9) return Math.sqrt((px - x1) * (px - x1) + (py - y1) * (py - y1));
    var t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    var qx = x1 + t * dx, qy = y1 + t * dy;
    return Math.sqrt((px - qx) * (px - qx) + (py - qy) * (py - qy));
  }
  function nearestVector(px, py, t) {
    var best = -1, bestD = 13;
    vectors.forEach(function (v, i) {
      var d = distToSegment(px, py, t.x(v.from[0]), t.y(v.from[1]), t.x(v.to[0]), t.y(v.to[1]));
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }
  function nearestDraggableTip(px, py, t) {
    var best = -1, bestD = 16;
    vectors.forEach(function (v, i) {
      if (!v.paramDeps || !v.paramDeps.length) return;
      var x = t.x(v.to[0]), y = t.y(v.to[1]);
      var d = Math.sqrt((px - x) * (px - x) + (py - y) * (py - y));
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }
  function resultantVector() {
    for (var i = 0; i < vectors.length; i++) {
      if (vectors[i].isResultant) return vectors[i];
    }
    return null;
  }
  function nowMs() {
    return (window.performance && window.performance.now) ? window.performance.now() : Date.now();
  }
  function recordTail() {
    var r = resultantVector();
    if (!r) return;
    var lastPoint = tail[tail.length - 1];
    if (lastPoint && Math.abs(lastPoint.x - r.to[0]) < 1e-9 && Math.abs(lastPoint.y - r.to[1]) < 1e-9) return;
    tail.push({ x: r.to[0], y: r.to[1], born: nowMs() });
    if (tail.length > 160) tail.shift();
    kickTail();
  }
  function purgeTail(now) {
    while (tail.length && now - tail[0].born > TAIL_MS) tail.shift();
  }
  function tailTick(now) {
    purgeTail(now);
    draw();
    if (tail.length) tailRaf = requestAnimationFrame(tailTick);
    else tailRaf = 0;
  }
  function kickTail() {
    if (tailRaf) return;
    tailRaf = requestAnimationFrame(tailTick);
  }
  function drawTail(t) {
    if (tail.length < 2) return;
    var now = nowMs();
    var r = resultantVector();
    var color = r ? r.color : css('--vz-sem-sum', '#c2410c');
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (var i = 1; i < tail.length; i++) {
      var age = (now - tail[i].born) / TAIL_MS;
      if (age < 0) age = 0;
      if (age > 1) continue;
      ctx.strokeStyle = rgbaOf(color, (1 - age) * 0.55);
      ctx.lineWidth = 1 + (1 - age) * 2.4;
      ctx.beginPath();
      ctx.moveTo(t.x(tail[i - 1].x), t.y(tail[i - 1].y));
      ctx.lineTo(t.x(tail[i].x), t.y(tail[i].y));
      ctx.stroke();
    }
    ctx.restore();
  }
  function draw() {
    if (!view) view = bounds();
    var size = resize();
    var t = transform(size, view);
    ctx.clearRect(0, 0, size.w, size.h);
    drawStageBg(size.w, size.h);
    if (guides.indexOf('grid') !== -1) drawGrid(t, view);
    drawAxes(t, view);
    ctx.font = font(12);
    labelBoxes = [];
    if (field) {
      field.arrows.forEach(function (a) {
        var x1 = t.x(a.x), y1 = t.y(a.y);
        var x2 = t.x(a.x + a.fx * field.scale), y2 = t.y(a.y + a.fy * field.scale);
        drawArrow(x1, y1, x2, y2, field.color, 1, false, 5, 0.55);
      });
    }
    drawConstruction(t);
    drawTail(t);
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
    drawProjections(t);
    var outline = rgbaOf(css('--vz-canvas-bot', '#fff'), 0.65);
    vectors.forEach(function (v, i) {
      var x1 = t.x(v.from[0]), y1 = t.y(v.from[1]);
      var x2 = t.x(v.to[0]), y2 = t.y(v.to[1]);
      var m = arrowMetrics(v.mag);
      if (v.isResultant) { m.width += 0.5; m.head += 1.5; }
      if (i === hoverVector) {
        drawArrow(x1, y1, x2, y2, v.color, m.width + 5, v.dashed, m.head + 2, 0.16);
      }
      drawArrow(x1, y1, x2, y2, v.color, m.width, v.dashed, m.head, 1, outline);
    });
    // 角度弧画在矢量之上，避免被箭头压住。
    drawAngleLabels(t);
    annotations.forEach(function (a) {
      var x = t.x(a.x), y = t.y(a.y);
      ctx.fillStyle = css('--vz-accent', '#2f6fed');
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      fixedLabel(a.text, x + 6, y - 5, css('--vz-text', '#172231'), 'left', 'bottom');
    });
    vectors.forEach(function (v) {
      var x2 = t.x(v.to[0]), y2 = t.y(v.to[1]);
      placeVectorLabel(v.label, x2, y2, v.color);
    });
    // 可拖拽的箭头尖端留一个小圆环：用户第一眼就知道这里能拖。
    vectors.forEach(function (v) {
      if (!v.paramDeps || !v.paramDeps.length) return;
      var x2 = t.x(v.to[0]), y2 = t.y(v.to[1]);
      ctx.save();
      ctx.strokeStyle = rgbaOf(v.color, 0.8);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(x2, y2, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    });
    drawScaleBar(t);
    if (hover) {
      var hx = t.x(hover.x), hy = t.y(hover.y);
      if (hx >= t.pad.l && hx <= t.pad.l + t.pad.w && hy >= t.pad.t && hy <= t.pad.t + t.pad.h) {
        ctx.save();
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
        if (hoverVector >= 0) {
          var hv = vectors[hoverVector];
          var tx = t.x(hv.to[0]), ty = t.y(hv.to[1]);
          ctx.strokeStyle = rgbaOf(hv.color, 0.9);
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(tx, ty, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    if (legend) {
      var items = vectors.map(function (v) { return { label: v.label, color: v.color, field: 'data.vectors.' + v.specIndex + '.label' }; })
        .concat(paths.filter(function (p) { return !!p.label; }).map(function (p) {
          return { label: p.label, color: p.color, field: '' };
        }));
      legend.innerHTML = items.map(function (it) {
        return '<span class="vz-legend-item"' + (it.field ? ' data-vz-field="' + it.field + '"' : '') +
          '><i style="background:' + it.color + '"></i>' + esc(it.label) + '</span>';
      }).join('');
    }
  }
  function drawAngleLabels(t) {
    var accent = css('--vz-accent', '#2f6fed');
    construction.angles.forEach(function (q) {
      var from = q.from, A = vectors[q.a].to, B = vectors[q.b].to;
      var cx = t.x(from[0]), cy = t.y(from[1]);
      var ax = t.x(A[0]) - cx, ay = t.y(A[1]) - cy;
      var bx = t.x(B[0]) - cx, by = t.y(B[1]) - cy;
      var la = Math.sqrt(ax * ax + ay * ay), lb = Math.sqrt(bx * bx + by * by);
      if (la < 18 || lb < 18) return;
      var r = Math.min(36, Math.max(18, Math.min(la, lb) * 0.30));
      var a1 = Math.atan2(ay, ax), a2 = Math.atan2(by, bx);
      var delta = a2 - a1;
      while (delta <= -Math.PI) delta += Math.PI * 2;
      while (delta > Math.PI) delta -= Math.PI * 2;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, a1, a1 + delta, delta < 0);
      ctx.stroke();
      ctx.restore();
      var mid = a1 + delta / 2;
      var lx = cx + Math.cos(mid) * (r + 16);
      var ly = cy + Math.sin(mid) * (r + 16);
      var text = 'θ';
      if (!paramDefs.theta && !paramDefs.angle) text = 'θ ' + fmt(q.angle * 180 / Math.PI, 1) + '°';
      fixedLabel(text, lx, ly, accent, 'center', 'middle');
    });
  }
  function updateReadouts(vars) {
    if (!readouts) return;
    var next = [];
    readouts.innerHTML = (SPEC.readouts || []).map(function (r, i) {
      var value;
      if (r.expr) { try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; } }
      else value = Number(r.value);
      var text = fmt(value, r.digits);
      next[i] = text;
      var flash = !!(lastRo && lastRo[i] != null && lastRo[i] !== text);
      var inv = (INV && INV.readouts && INV.readouts[i]) || null;
      var badge = (i === 0 && inv && inv.text) ? inv.text : '';
      return '<div class="vz-readout' + roSem(r.label) + (i === 0 ? ' is-primary' : '') +
        (flash ? ' is-flash' : '') + '"' + (badge && inv.title ? ' title="' + esc(inv.title) + '"' : '') + '>' +
        (badge ? '<i class="vz-ro-badge" data-ro-badge="' + i + '">' + esc(badge) + '</i>' : '') +
        '<span data-vz-field="readouts.' + i + '.label">' + esc(r.label) +
        '</span><b data-vz-field="readouts.' + i + '.value">' + text +
        '</b><em>' + esc(r.unit || '') + '</em></div>';
    }).join('');
    lastRo = next;
  }
  function buildControls() {
    if (!controls) return;
    controls.innerHTML = '';
    (SPEC.parameters || []).forEach(function (p) {
      var row = document.createElement('label');
      row.className = 'vz-control';
      var head = document.createElement('span');
      head.className = 'vz-control-head';
      head.innerHTML = '<b data-vz-field="parameters.' + esc(p.id) + '.label">' + esc(p.label) + '</b>' +
        (p.unit ? ' <em>(' + esc(p.unit) + ')</em>' : '') +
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
      input.setAttribute('data-vz-field', 'parameters.' + p.id + '.value');
      input.addEventListener('input', function () {
        params[p.id] = Number(input.value);
        out.textContent = fmt(params[p.id], 3);
        buildAll();
        recordTail();
        updateReadouts(derivedValues());
        if (!userView) view = bounds();
        hover = null;
        hoverVector = -1;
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
  function paintRange(el) {
    if (!el || el.type !== 'range') return;
    var mn = Number(el.min), mx = Number(el.max);
    var span = mx - mn;
    el.style.setProperty('--p', (span > 0 ? ((Number(el.value) - mn) / span * 100) : 0) + '%');
  }
  function syncInputs() {
    if (!controls) return;
    var inputs = controls.querySelectorAll('input[type=range]');
    for (var i = 0; i < inputs.length; i++) {
      var input = inputs[i];
      var field = input.getAttribute('data-vz-field') || '';
      if (field.indexOf('parameters.') !== 0 || field.slice(-6) !== '.value') continue;
      var id = field.slice(11, field.length - 6);
      if (!(id in params)) continue;
      input.value = String(params[id]);
      var out = input.parentNode ? input.parentNode.querySelector('output') : null;
      if (out) out.textContent = fmt(params[id], 3);
      paintRange(input);
      var pcap = document.querySelector('[data-pcap="' + id + '"]');
      if (pcap) {
        var v = Number(params[id]), a = Math.abs(v);
        pcap.textContent = (a >= 1000 || (a > 0 && a < 0.001)) ? v.toExponential(2) : String(Number(v.toFixed(3)));
      }
    }
  }
  // 拖箭头尖端：只动这条矢量的依赖参数，牛顿迭代求最小二乘，再吸附到滑块步长。
  function applyTipDrag(index, target) {
    var item = vectors[index];
    if (!item) return;
    var specV = (data.vectors || [])[item.specIndex];
    if (!specV) return;
    var deps = item.paramDeps || [];
    if (!deps.length) return;
    function endpoint() {
      var vs = derivedValues();
      var from = specV.from ? [evalNum(specV.from[0], vs), evalNum(specV.from[1], vs)] : [0, 0];
      var to = [evalNum(specV.to[0], vs), evalNum(specV.to[1], vs)];
      return { from: from, to: to };
    }
    function err() {
      var e = endpoint();
      var dx = e.to[0] - target[0], dy = e.to[1] - target[1];
      return dx * dx + dy * dy;
    }
    function evalWith(id, val) {
      var old = params[id];
      params[id] = val;
      var e = err();
      params[id] = old;
      return e;
    }
    for (var iter = 0; iter < 18; iter++) {
      var moved = false;
      for (var di = 0; di < deps.length; di++) {
        var id = deps[di], p = paramDefs[id];
        if (!p) continue;
        var lo = Number(p.min), hi = Number(p.max);
        if (!(hi > lo)) continue;
        var h = Math.max(Number(p.step) || 0, (hi - lo) * 0.002) * 2;
        if (!(h > 0)) h = (hi - lo) * 0.01;
        var cur = Number(params[id]);
        var e0 = err();
        var eP = evalWith(id, Math.min(hi, cur + h));
        var eM = evalWith(id, Math.max(lo, cur - h));
        var denom = eP + eM - 2 * e0;
        var delta;
        if (denom > 1e-12) {
          delta = -(eP - eM) * h / (2 * denom);
          if (delta > h * 3) delta = h * 3;
          if (delta < -h * 3) delta = -h * 3;
        } else {
          delta = (eM > eP ? h : -h) * 0.5;
        }
        var next = cur + delta;
        if (next < lo) next = lo;
        if (next > hi) next = hi;
        if (Math.abs(next - cur) > 1e-9) {
          params[id] = next;
          moved = true;
        }
      }
      if (!moved || err() < 1e-8) break;
    }
    deps.forEach(function (id) {
      var p = paramDefs[id];
      if (!p) return;
      var step = Number(p.step);
      var lo = Number(p.min), hi = Number(p.max);
      if (step > 0) params[id] = lo + Math.round((params[id] - lo) / step) * step;
      if (params[id] < lo) params[id] = lo;
      if (params[id] > hi) params[id] = hi;
    });
    buildAll();
    syncInputs();
    updateReadouts(derivedValues());
    recordTail();
  }
  function hideTip() {
    if (tip) tip.style.display = 'none';
    hover = null;
    hoverVector = -1;
  }
  function showTip(px, py) {
    if (!tip || !hover) return;
    var html = '<div class="vz-tip-x">x = ' + fmt(hover.x) + '　y = ' + fmt(hover.y) + '</div>';
    if (hoverVector >= 0 && vectors[hoverVector]) {
      var v = vectors[hoverVector];
      var u = unitOf();
      var deg = Math.atan2(v.to[1] - v.from[1], v.to[0] - v.from[0]) * 180 / Math.PI;
      var magLabel = /N\b/.test(u) ? '|F|' : (/m\/s/.test(u) ? '|v|' : '|矢量|');
      html += '<div class="vz-tip-row"><i style="background:' + v.color + '"></i><span>' + esc(v.label) + '</span></div>';
      html += '<div class="vz-tip-row"><span>' + magLabel + '</span><b>' + fmt(v.mag, 3) + (u ? ' ' + u : '') + '</b></div>';
      html += '<div class="vz-tip-row"><span>θ</span><b>' + fmt(deg, 1) + '°</b></div>';
      if (v.paramDeps && v.paramDeps.length) {
        html += '<div class="vz-tip-slope">拖箭头尖端可调</div>';
      }
    }
    tip.innerHTML = html;
    tip.style.display = 'block';
    var w = wrap.clientWidth || 600;
    var tw = tip.offsetWidth || 160;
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
    if (tipDrag) {
      e.preventDefault();
      var tt = transform({ w: rect.width, h: rect.height }, tipDrag.view);
      var lpx = Math.max(tt.pad.l, Math.min(tt.pad.l + tt.pad.w, px));
      var lpy = Math.max(tt.pad.t, Math.min(tt.pad.t + tt.pad.h, py));
      var tx = tipDrag.view.x0 + (lpx - tt.ox) / tt.s;
      var ty = tipDrag.view.y1 - (lpy - tt.oy) / tt.s;
      hover = { x: tx, y: ty };
      hoverVector = tipDrag.index;
      applyTipDrag(tipDrag.index, [tx, ty]);
      if (tip) tip.style.display = 'none';
      draw();
      return;
    }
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
      canvas.style.cursor = '';
      return;
    }
    hover = {
      x: view.x0 + (px - t2.ox) / t2.s,
      y: view.y1 - (py - t2.oy) / t2.s
    };
    hoverVector = nearestVector(px, py, t2);
    var hitTip = nearestDraggableTip(px, py, t2);
    canvas.style.cursor = hitTip >= 0 ? 'grab' : '';
    draw();
    showTip(px, py);
  }
  function install() {
    canvas.addEventListener('pointerdown', function (e) {
      if (!view) return;
      var rect = canvas.getBoundingClientRect();
      var t = transform({ w: rect.width, h: rect.height }, view);
      var px = e.clientX - rect.left;
      var py = e.clientY - rect.top;
      var hit = nearestDraggableTip(px, py, t);
      if (hit >= 0) {
        if (!userView) { view = bounds(); userView = true; }
        tipDrag = {
          index: hit,
          view: { x0: view.x0, x1: view.x1, y0: view.y0, y1: view.y1 }
        };
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        canvas.classList.add('is-dragging');
        canvas.style.cursor = 'grabbing';
        if (tip) tip.style.display = 'none';
        hover = null;
        hoverVector = hit;
        draw();
        return;
      }
      drag = { x: e.clientX, y: e.clientY, view: { x0: view.x0, x1: view.x1, y0: view.y0, y1: view.y1 } };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      canvas.classList.add('is-dragging');
      if (tip) tip.style.display = 'none';
      hover = null;
      hoverVector = -1;
      draw();
    });
    canvas.addEventListener('pointermove', onMove);
    var endDrag = function () {
      var wasTip = !!tipDrag;
      drag = null;
      tipDrag = null;
      try { canvas.classList.remove('is-dragging'); } catch (e) {}
      canvas.style.cursor = '';
      if (wasTip) {
        // 松手后保留当前视口（拖拽中视口冻结，避免屏幕映射跟着参数跑）。
        draw();
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', function () {
      if (hover) { hideTip(); draw(); }
      canvas.style.cursor = '';
    });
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
        tail.length = 0;
        if (tailRaf) { cancelAnimationFrame(tailRaf); tailRaf = 0; }
        if (tip) tip.style.display = 'none';
        hover = null;
        hoverVector = -1;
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

// ====== 机构模板运行时（P2 2026-12-14，会被 String() 嵌进 iframe）======
// 三类平面机构：gears（外啮合渐开线齿轮副）、slider-crank（曲柄滑块）、
// four-bar（四连杆）。模型只给几何尺寸与转速；齿廓、啮合线、运动学、读数、
// HUD 和比例尺全部由模板算，保证同一份内容单在本地稳定复现。
function _vizSpecMechanismRuntime() {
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
  var kind = (SPEC.model && SPEC.model.kind) ? String(SPEC.model.kind) : 'gears';

  var DEFS = {
    gears: [
      { id: 'm', label: '模数', unit: 'mm', min: 1, max: 10, step: 0.5, value: 4 },
      { id: 'z1', label: '主动轮齿数', unit: '', min: 8, max: 80, step: 1, value: 18 },
      { id: 'z2', label: '从动轮齿数', unit: '', min: 8, max: 80, step: 1, value: 36 },
      { id: 'alpha', label: '压力角', unit: '°', min: 14.5, max: 25, step: 0.5, value: 20 },
      { id: 'rpm', label: '主动轮转速', unit: 'r/min', min: 0, max: 300, step: 5, value: 60 }
    ],
    'slider-crank': [
      { id: 'r', label: '曲柄半径', unit: 'mm', min: 10, max: 150, step: 5, value: 50 },
      { id: 'l', label: '连杆长度', unit: 'mm', min: 40, max: 500, step: 5, value: 150 },
      { id: 'rpm', label: '曲柄转速', unit: 'r/min', min: 0, max: 300, step: 5, value: 60 }
    ],
    'four-bar': [
      { id: 'a', label: '机架长度', unit: 'mm', min: 40, max: 300, step: 5, value: 120 },
      { id: 'b', label: '曲柄长度', unit: 'mm', min: 15, max: 150, step: 5, value: 40 },
      { id: 'c', label: '连杆长度', unit: 'mm', min: 30, max: 300, step: 5, value: 120 },
      { id: 'd', label: '摇杆长度', unit: 'mm', min: 30, max: 300, step: 5, value: 90 },
      { id: 'rpm', label: '曲柄转速', unit: 'r/min', min: 0, max: 300, step: 5, value: 40 }
    ]
  };
  if (!DEFS[kind]) kind = 'gears';
  var defs = DEFS[kind];
  var params = {};
  var declared = {};
  (SPEC.parameters || []).forEach(function (p) { if (p && p.id) declared[p.id] = p; });
  (SPEC.parameters || []).forEach(function (p) { params[p.id] = Number(p.value); });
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
    if (d.id === 'z1' || d.id === 'z2') {
      d.step = 1;
      d.min = Math.round(d.min);
      d.max = Math.round(d.max);
      d.value = Math.round(d.value);
    }
    params[d.id] = d.value;
  });

  var T = { s: 1, ox: 0, oy: 0, w: 600, h: 400 };
  var playing = false;
  var raf = 0;
  var last = 0;
  var time = 0;
  var couplerTrail = [];
  var reduceMotion = false;
  try { reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}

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
  function rgbaOf(color, alpha) {
    var c = String(color == null ? '' : color).trim();
    var m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
      var r = parseInt(h.slice(0, 2), 16);
      var g = parseInt(h.slice(2, 4), 16);
      var b = parseInt(h.slice(4, 6), 16);
      return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
    }
    return c;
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
  function fillCanvasBg(w, h) {
    var top = css('--vz-canvas-top', '');
    var bot = css('--vz-canvas-bot', '');
    if (top && bot) {
      var g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, top);
      g.addColorStop(1, bot);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = css('--vz-panel', '#fff');
    }
    ctx.fillRect(0, 0, w, h);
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
  function roundRectPath(x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
  function drawHatchRect(x, y, w, h, gap, color) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    var step = Math.max(4, gap || 7);
    for (var i = -h; i < w + h; i += step) {
      ctx.beginPath();
      ctx.moveTo(x + i, y + h);
      ctx.lineTo(x + i + h, y);
      ctx.stroke();
    }
    ctx.restore();
  }
  function drawStageBg(w, h) {
    fillCanvasBg(w, h);
    var gl = css('--vz-gridline', 'rgba(120,150,190,.10)');
    ctx.save();
    ctx.strokeStyle = gl;
    ctx.lineWidth = 1;
    var x, y;
    for (x = 0.5; x < w; x += 22) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (y = 0.5; y < h; y += 22) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.globalAlpha = 0.8;
    for (x = 0.5; x < w; x += 110) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (y = 0.5; y < h; y += 110) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.restore();
    var spot = ctx.createRadialGradient(w * 0.5, h * 0.42, 8, w * 0.5, h * 0.42, Math.max(w, h) * 0.62);
    spot.addColorStop(0, css('--vz-accent-soft', 'rgba(47,111,237,.10)'));
    spot.addColorStop(0.55, 'rgba(0,0,0,0)');
    ctx.fillStyle = spot;
    ctx.fillRect(0, 0, w, h);
    var vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.30, w / 2, h / 2, Math.max(w, h) * 0.74);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,.17)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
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
  function drawHudPill(rightX, y, text, color) {
    ctx.save();
    ctx.font = font(10.5, 700);
    var tw = ctx.measureText(text).width;
    var pw = tw + 16;
    var x = rightX - pw;
    roundRectPath(x, y, pw, 19, 9.5);
    ctx.fillStyle = css('--vz-panel-2', '#1d2633');
    ctx.fill();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + pw / 2, y + 9.8);
    ctx.restore();
  }
  function niceStep(raw) {
    var pow = Math.pow(10, Math.floor(Math.log(Math.max(1e-9, raw)) / Math.LN10));
    var n = raw / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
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
  function readoutHtml(key, label, unit, value, cls, primary) {
    return '<div class="vz-readout' + (cls || '') + (primary ? ' is-primary' : '') + '">' +
      '<span>' + esc(label) + '</span><b data-ro="' + key + '">' + fmtAny(value, 3) +
      '</b><em>' + esc(unit || '') + '</em></div>';
  }
  function roSem(label) {
    var s = String(label || '');
    if (/传动比|机构类型/.test(s)) return ' ro-f1';
    if (/中心距|连杆比|摇杆摆角/.test(s)) return ' ro-f2';
    if (/从动轮转速|滑块最大速度/.test(s)) return ' ro-sum';
    if (/节线速度|行程/.test(s)) return ' ro-kinetic';
    return '';
  }
  var roSynced = false;
  function buildReadouts() {
    if (!readouts) return;
    var html = '';
    if (kind === 'gears') {
      html += readoutHtml('ratio', WORDS.transmissionRatio || '传动比', '', 0, ' ro-f1', true);
      html += readoutHtml('center', WORDS.centerDistance || '中心距', 'mm', 0, ' ro-f2');
      html += readoutHtml('driven', WORDS.drivenRpm || '从动轮转速', 'r/min', 0, ' ro-sum');
      html += readoutHtml('pitch', WORDS.pitchSpeed || '节线速度', 'm/s', 0, ' ro-kinetic');
    } else if (kind === 'slider-crank') {
      html += readoutHtml('stroke', WORDS.stroke || '行程', 'mm', 0, ' ro-f1', true);
      html += readoutHtml('rod', WORDS.rodRatio || '连杆比', '', 0, ' ro-f2');
      html += readoutHtml('maxV', WORDS.sliderMaxSpeed || '滑块最大速度', 'm/s', 0, ' ro-kinetic');
    } else {
      html += readoutHtml('type', WORDS.mechType || '机构类型', '', '—', ' ro-f1', true);
      html += readoutHtml('swing', WORDS.rockerSwing || '摇杆摆角', '°', 0, ' ro-f2');
    }
    (SPEC.readouts || []).forEach(function (r, i) {
      html += '<div class="vz-readout' + roSem(r.label) + '"><span data-vz-field="readouts.' + i + '.label">' +
        esc(r.label) + '</span><b data-vz-field="readouts.' + i + '.value" data-ro-custom="' + i +
        '">—</b><em>' + esc(r.unit || '') + '</em></div>';
    });
    readouts.innerHTML = html;
    roSynced = false;
    updateReadouts(true);
  }
  function setRo(key, value, flash) {
    if (!readouts) return;
    var el = readouts.querySelector('[data-ro="' + key + '"]');
    if (!el) return;
    var text = fmtAny(value, 3);
    if (el.textContent === text) return;
    el.textContent = text;
    if (flash && roSynced && el.parentNode) {
      var card = el.parentNode;
      card.classList.remove('is-flash');
      void card.offsetWidth;
      card.classList.add('is-flash');
    }
  }
  function updateReadouts(full) {
    if (!readouts) return;
    if (kind === 'gears') {
      var g = gearInfo();
      setRo('ratio', g.ratio, true);
      setRo('center', g.a, true);
      setRo('driven', g.drivenRpm, true);
      setRo('pitch', g.pitchSpeed, true);
    } else if (kind === 'slider-crank') {
      var s = sliderInfo();
      setRo('stroke', s.stroke, true);
      setRo('rod', s.ratio, true);
      setRo('maxV', s.maxV / 1000, true);
    } else {
      var f = fourBarInfo();
      setRo('type', f.type, true);
      setRo('swing', f.swing, true);
    }
    if (full) {
      var vars = derivedValues();
      (SPEC.readouts || []).forEach(function (r, i) {
        var el = readouts.querySelector('[data-ro-custom="' + i + '"]');
        if (!el) return;
        var value;
        if (r.expr) { try { value = evalExpr(r.expr, vars); } catch (e) { value = NaN; } }
        else value = Number(r.value);
        var text = fmt(value, r.digits);
        if (el.textContent === text) return;
        el.textContent = text;
        if (roSynced && el.parentNode) {
          var card = el.parentNode;
          card.classList.remove('is-flash');
          void card.offsetWidth;
          card.classList.add('is-flash');
        }
      });
      roSynced = true;
    }
  }
  function buildControls() {
    if (!controls) return;
    controls.innerHTML = '';
    defs.forEach(function (p) {
      var row = document.createElement('label');
      row.className = 'vz-control';
      var head = document.createElement('span');
      head.className = 'vz-control-head';
      head.innerHTML = '<b data-vz-field="parameters.' + esc(p.id) + '.label">' + esc(p.label) + '</b>' +
        (p.unit ? ' <em>(' + esc(p.unit) + ')</em>' : '') +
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
      input.setAttribute('data-vz-field', 'parameters.' + p.id + '.value');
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

  // ---- 运动学 ----
  function omega() { return num('rpm', 60) * Math.PI / 30; }
  function gearInfo() {
    var m = Math.max(0.05, num('m', 4));
    var z1 = Math.max(3, Math.round(num('z1', 18)));
    var z2 = Math.max(3, Math.round(num('z2', 36)));
    var alpha = Math.max(1, Math.min(40, num('alpha', 20))) * Math.PI / 180;
    var rpm = num('rpm', 60);
    var r1 = m * z1 / 2;
    var r2 = m * z2 / 2;
    return {
      m: m, z1: z1, z2: z2, alpha: alpha, rpm: rpm,
      r1: r1, r2: r2, a: r1 + r2,
      ra1: r1 + m, ra2: r2 + m,
      rb1: r1 * Math.cos(alpha), rb2: r2 * Math.cos(alpha),
      ratio: z2 / z1,
      drivenRpm: rpm * z1 / z2,
      pitchSpeed: Math.PI * m * z1 * Math.abs(rpm) / 60000
    };
  }
  function sliderInfo() {
    var r = Math.max(1, num('r', 50));
    var l = Math.max(r * 1.001, num('l', 150));
    var w = omega();
    var maxV = 0;
    for (var i = 0; i < 720; i++) {
      var th = i * Math.PI / 360;
      var den = Math.sqrt(Math.max(1e-9, l * l - r * r * Math.sin(th) * Math.sin(th)));
      var v = -r * w * Math.sin(th) - (r * r * w * Math.sin(th) * Math.cos(th)) / den;
      if (Math.abs(v) > maxV) maxV = Math.abs(v);
    }
    return { r: r, l: l, w: w, stroke: 2 * r, ratio: r / l, maxV: maxV };
  }
  function sliderState(theta) {
    var r = Math.max(1, num('r', 50));
    var l = Math.max(r * 1.001, num('l', 150));
    var s2 = r * r * Math.sin(theta) * Math.sin(theta);
    var den = Math.sqrt(Math.max(1e-9, l * l - s2));
    var x = r * Math.cos(theta) + den;
    var v = -r * omega() * Math.sin(theta) -
      (r * r * omega() * Math.sin(theta) * Math.cos(theta)) / den;
    return { theta: theta, x: x, v: v };
  }
  function fourBarSolve(theta) {
    var a = num('a', 120);
    var b = Math.max(1, num('b', 40));
    var c = Math.max(1, num('c', 120));
    var d = Math.max(1, num('d', 90));
    var Bx = b * Math.cos(theta), By = b * Math.sin(theta);
    var dx = a - Bx, dy = -By;
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 1e-9 || dist > c + d + 1e-9 || dist < Math.abs(c - d) - 1e-9) return null;
    var k = (c * c - d * d + dist * dist) / (2 * dist);
    var h2 = c * c - k * k;
    if (h2 < -1e-7) return null;
    var h = Math.sqrt(Math.max(0, h2));
    var mx = Bx + k * dx / dist, my = By + k * dy / dist;
    var perpX = -dy / dist, perpY = dx / dist;
    var c1 = { x: mx + h * perpX, y: my + h * perpY };
    var c2 = { x: mx - h * perpX, y: my - h * perpY };
    var C = c1.y >= c2.y ? c1 : c2;
    return { B: { x: Bx, y: By }, C: C };
  }
  function fourBarInfo() {
    var a = num('a', 120), b = Math.max(1, num('b', 40));
    var c = Math.max(1, num('c', 120)), d = Math.max(1, num('d', 90));
    var lens = [a, b, c, d];
    var sum = 0, longest = -Infinity, shortest = Infinity, shortestIdx = 0;
    for (var i = 0; i < 4; i++) {
      sum += lens[i];
      if (lens[i] > longest) longest = lens[i];
      if (lens[i] < shortest) { shortest = lens[i]; shortestIdx = i; }
    }
    var grashof = longest < sum - longest + 1e-9;
    var type;
    if (Math.abs(a - c) < 1e-6 && Math.abs(b - d) < 1e-6) type = '平行四边形机构';
    else if (!grashof) type = '非格拉肖夫机构';
    else if (shortestIdx === 0) type = '双曲柄机构';
    else if (shortestIdx === 1) type = '曲柄摇杆机构';
    else type = '双摇杆机构';
    var minA = Infinity, maxA = -Infinity;
    var prevA = null;
    for (var j = 0; j < 720; j++) {
      var sol = fourBarSolve(j * Math.PI / 360);
      if (!sol) continue;
      var ang = Math.atan2(sol.C.y, sol.C.x - a);
      // 角度按相邻样本展开，避免在 ±π 处把摆角算成近 360°。
      if (prevA != null) {
        while (ang - prevA > Math.PI) ang -= Math.PI * 2;
        while (ang - prevA < -Math.PI) ang += Math.PI * 2;
      }
      prevA = ang;
      if (ang < minA) minA = ang;
      if (ang > maxA) maxA = ang;
    }
    return {
      a: a, b: b, c: c, d: d, type: type, grashof: grashof,
      minA: minA, maxA: maxA,
      swing: isFinite(minA) ? (maxA - minA) * 180 / Math.PI : NaN
    };
  }

  // ---- 世界坐标 → 屏幕坐标 ----
  function setFit(bounds) {
    var size = resize();
    var w = size.w, h = size.h;
    var padL = 46, padR = 28, padT = 48, padB = 56;
    var bw = Math.max(1e-6, bounds.x1 - bounds.x0);
    var bh = Math.max(1e-6, bounds.y1 - bounds.y0);
    var s = Math.min((w - padL - padR) / bw, (h - padT - padB) / bh);
    if (!isFinite(s) || s <= 0) s = 1;
    var ox = padL + ((w - padL - padR) - bw * s) / 2 - bounds.x0 * s;
    var oy = padT + ((h - padT - padB) - bh * s) / 2 + bounds.y1 * s;
    T = { s: s, ox: ox, oy: oy, w: w, h: h };
  }
  function X(x) { return T.ox + x * T.s; }
  function Y(y) { return T.oy - y * T.s; }

  function drawSpin(cx, cy, radius, dir, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1.6;
    var a0 = -Math.PI * 0.72;
    var a1 = a0 + Math.PI * 1.05 * dir;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, a0, a1, dir < 0);
    ctx.stroke();
    var ax = cx + Math.cos(a1) * radius;
    var ay = cy + Math.sin(a1) * radius;
    var tangent = a1 + (dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    drawArrow(ax - Math.cos(tangent) * 8, ay - Math.sin(tangent) * 8, ax, ay, color, 1.6, false, 7);
    ctx.restore();
  }
  function drawScaleBar(w, h) {
    var target = 82;
    var step = niceStep(target / Math.max(1e-9, T.s));
    var px = step * T.s;
    if (px < 34) { step *= 2; px = step * T.s; }
    if (px > 150) { step /= 2; px = step * T.s; }
    var x1 = w - 16;
    var x0 = x1 - px;
    var y = h - 18;
    if (x0 < 20) return;
    var muted = css('--vz-muted', '#5b6b80');
    ctx.save();
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, y); ctx.lineTo(x1, y);
    ctx.moveTo(x0, y - 4); ctx.lineTo(x0, y + 4);
    ctx.moveTo(x1, y - 4); ctx.lineTo(x1, y + 4);
    ctx.stroke();
    ctx.fillStyle = muted;
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(fmt(step) + ' mm', (x0 + x1) / 2, y - 6);
    ctx.restore();
  }

  // ---- 齿轮副 ----
  function invAt(r, rb) {
    if (r <= rb) return 0;
    var t = Math.sqrt(Math.max(0, (r / rb) * (r / rb) - 1));
    return t - Math.atan(t);
  }
  function gearPath(cx, cy, z, m, alpha, rot) {
    var rp = m * z / 2;
    var rb = rp * Math.cos(alpha);
    var ra = rp + m;
    var rf = Math.max(0.18 * m, rp - 1.25 * m);
    var rStart = Math.max(rb, rf);
    var invA = Math.tan(alpha) - alpha;
    var step = Math.PI * 2 / z;
    var halfPiZ = Math.PI / (2 * z);
    var rootHalf = halfPiZ + invAt(rStart, rb) - invA;
    var tipHalf = halfPiZ + invAt(ra, rb) - invA;
    var flankN = z <= 30 ? 6 : 4;
    function px(r, ang) { return X(cx + r * Math.cos(ang)); }
    function py(r, ang) { return Y(cy + r * Math.sin(ang)); }
    ctx.beginPath();
    for (var k = 0; k < z; k++) {
      var phi = rot + k * step;
      var a0 = phi - rootHalf;
      if (k === 0) ctx.moveTo(px(rf, a0), py(rf, a0));
      else ctx.lineTo(px(rf, a0), py(rf, a0));
      if (rStart > rf + 1e-9) ctx.lineTo(px(rStart, a0), py(rStart, a0));
      var i;
      for (i = 0; i <= flankN; i++) {
        var r = rStart + (ra - rStart) * i / flankN;
        var ang = phi - (halfPiZ + invAt(r, rb) - invA);
        ctx.lineTo(px(r, ang), py(r, ang));
      }
      var a1 = phi - tipHalf, a2 = phi + tipHalf;
      for (i = 1; i <= 3; i++) {
        var ta = a1 + (a2 - a1) * i / 3;
        ctx.lineTo(px(ra, ta), py(ra, ta));
      }
      for (i = flankN; i >= 0; i--) {
        var r2 = rStart + (ra - rStart) * i / flankN;
        var ang2 = phi + (halfPiZ + invAt(r2, rb) - invA);
        ctx.lineTo(px(r2, ang2), py(r2, ang2));
      }
      if (rStart > rf + 1e-9) {
        var a3 = phi + rootHalf;
        ctx.lineTo(px(rf, a3), py(rf, a3));
      }
      // 齿根圆弧连到下一颗齿：角度从 φ+rootHalf 走到 φ+step−rootHalf。
      var a4 = phi + step - rootHalf;
      var arcN = 3;
      for (i = 1; i <= arcN; i++) {
        var aa = (phi + rootHalf) + (a4 - (phi + rootHalf)) * i / arcN;
        ctx.lineTo(px(rf, aa), py(rf, aa));
      }
    }
    ctx.closePath();
  }
  function drawGear(cx, cy, z, m, alpha, rot, color) {
    var rp = m * z / 2;
    var rb = rp * Math.cos(alpha);
    var ra = rp + m;
    var cxs = X(cx), cys = Y(cy);
    ctx.save();
    gearPath(cx, cy, z, m, alpha, rot);
    ctx.fillStyle = rgbaOf(color, 0.12);
    ctx.fill();
    var grad = ctx.createRadialGradient(
      cxs - ra * T.s * 0.25, cys - ra * T.s * 0.30, Math.max(2, ra * T.s * 0.08),
      cxs, cys, Math.max(8, ra * T.s)
    );
    grad.addColorStop(0, 'rgba(255,255,255,.24)');
    grad.addColorStop(0.55, rgbaOf(color, 0.06));
    grad.addColorStop(1, 'rgba(0,0,0,.20)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // 节圆（虚线）与基圆（点线）：看得出啮合发生在节圆上。
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = rgbaOf(color, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cxs, cys, rp * T.s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = rgbaOf(color, 0.35);
    ctx.beginPath();
    ctx.arc(cxs, cys, rb * T.s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // 轮毂与轴孔。
    var hub = Math.max(3, rp * T.s * 0.18);
    ctx.beginPath();
    ctx.arc(cxs, cys, hub, 0, Math.PI * 2);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cxs, cys, Math.max(1.2, hub * 0.34), 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  function drawGears(w, h) {
    var g = gearInfo();
    var maxR = Math.max(g.ra1, g.ra2);
    var margin = g.m * 2.2;
    setFit({ x0: -g.ra1 - margin, x1: g.a + g.ra2 + margin, y0: -maxR - margin, y1: maxR + margin });
    var accent = css('--vz-accent', '#2f6fed');
    var accent2 = css('--vz-series-2', '#e0563f');
    var sum = css('--vz-sem-sum', '#c2410c');
    var muted = css('--vz-muted', '#5b6b80');
    var line2 = css('--vz-line-2', css('--vz-line', '#d7e0ee'));
    var theta1 = omega() * time;
    var theta2 = -theta1 * g.z1 / g.z2 + Math.PI - Math.PI / g.z2;
    // 先画从动大轮，再画主动轮：啮合处小轮齿廓保持清晰，不会被打大轮的半透明填充盖住。
    drawGear(g.a, 0, g.z2, g.m, g.alpha, theta2, accent2);
    drawGear(0, 0, g.z1, g.m, g.alpha, theta1, accent);
    // 啮合线：过节点、与公切线成压力角 α，且同时切于两个基圆。
    var px = X(g.r1), py = Y(0);
    var dx = Math.sin(g.alpha), dy = Math.cos(g.alpha);
    var L = (g.ra1 + g.ra2) * 1.15;
    ctx.save();
    ctx.strokeStyle = rgbaOf(sum, 0.7);
    ctx.lineWidth = 1.4;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(X(g.r1 - dx * L), Y(0 + dy * L));
    ctx.lineTo(X(g.r1 + dx * L), Y(0 - dy * L));
    ctx.stroke();
    ctx.restore();
    // 力流：沿啮合线从主动轮指向从动轮。
    var startX = g.r1 - dx * L * 0.42, startY = dy * L * 0.42;
    var endX = g.r1 + dx * L * 0.42, endY = -dy * L * 0.42;
    drawArrow(X(startX), Y(startY), X(endX), Y(endY), sum, 2.4, false, 11);
    // 节点。
    ctx.fillStyle = sum;
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fill();
    // 转向弧标。
    drawSpin(X(0), Y(0), Math.max(14, g.r1 * T.s * 0.55), -1, accent);
    drawSpin(X(g.a), Y(0), Math.max(14, g.r2 * T.s * 0.55), 1, accent2);
    // 轮名。
    ctx.save();
    ctx.font = font(11, 700);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = accent;
    ctx.fillText('主动轮 z₁=' + g.z1, X(0), Y(g.ra1) - 9);
    ctx.fillStyle = accent2;
    ctx.fillText('从动轮 z₂=' + g.z2, X(g.a), Y(g.ra2) - 9);
    // 中心距标注。
    var dimY = Math.max(Y(-g.ra1), Y(-g.ra2)) + 20;
    ctx.strokeStyle = muted;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(X(0), dimY - 4); ctx.lineTo(X(0), dimY + 4);
    ctx.moveTo(X(g.a), dimY - 4); ctx.lineTo(X(g.a), dimY + 4);
    ctx.moveTo(X(0), dimY); ctx.lineTo(X(g.a), dimY);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = muted;
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('中心距 a = ' + fmt(g.a, 2) + ' mm', (X(0) + X(g.a)) / 2, dimY + 5);
    ctx.restore();
    // 渐开线齿廓引注：指向主动轮右上的一颗齿，标签垫底避免压在轮齿上看不清。
    var toothAng = theta1 + Math.PI * 2 / g.z1 * 2;
    var lx = X(g.r1 * Math.cos(toothAng)), ly = Y(g.r1 * Math.sin(toothAng));
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.5);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + 27, ly - 23);
    ctx.stroke();
    ctx.font = font(9.5, 600);
    var leaderText = '渐开线齿廓';
    var leaderW = ctx.measureText(leaderText).width + 10;
    roundRectPath(lx + 27, ly - 32, leaderW, 16, 8);
    ctx.fillStyle = css('--vz-panel', '#fff');
    ctx.globalAlpha = 0.86;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(leaderText, lx + 32, ly - 24);
    ctx.restore();
    // HUD。
    ctx.fillStyle = muted;
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('t = ' + fmt(time, 2) + ' s', 13, 11);
    ctx.fillStyle = css('--vz-dim', '#6a7f9f');
    ctx.fillText('n₁ = ' + fmt(g.rpm, 0) + ' r/min · n₂ = ' + fmt(g.drivenRpm, 1) + ' r/min', 13, 27);
    drawHudPill(w - 12, 10, 'i = ' + fmt(g.ratio, 2) + ' · α = ' + fmt(g.alpha * 180 / Math.PI, 0) + '°', sum);
    drawScaleBar(w, h);
    if (legend) {
      legend.innerHTML = '<span class="vz-legend-item"><i style="background:' + accent + '"></i>主动轮</span>' +
        '<span class="vz-legend-item"><i style="background:' + accent2 + '"></i>从动轮</span>' +
        '<span class="vz-legend-item"><i style="background:' + sum + '"></i>啮合线 / 力流</span>';
    }
  }

  // ---- 曲柄滑块 ----
  function drawSlider(w, h) {
    var sInfo = sliderInfo();
    var r = sInfo.r, l = sInfo.l;
    var margin = r * 0.45;
    setFit({ x0: -r - margin, x1: l + r + margin, y0: -r - margin, y1: r + margin });
    var accent = css('--vz-accent', '#2f6fed');
    var accent2 = css('--vz-series-2', '#e0563f');
    var green = css('--vz-series-3', '#1f9d74');
    var sum = css('--vz-sem-sum', '#c2410c');
    var muted = css('--vz-muted', '#5b6b80');
    var dim = css('--vz-dim', '#6a7f9f');
    var line2 = css('--vz-line-2', css('--vz-line', '#d7e0ee'));
    var panel2 = css('--vz-panel-2', '#1d2633');
    var st = sliderState(omega() * time + Math.PI / 3);
    var cxs = X(0), cys = Y(0);
    var pinX = X(r * Math.cos(st.theta)), pinY = Y(r * Math.sin(st.theta));
    var qx = X(st.x), qy = Y(0);
    var blockW = Math.max(18, r * T.s * 0.34);
    var blockH = Math.max(14, r * T.s * 0.26);

    // 导轨：两条水平线 + 外侧斜线阴影。
    var railL = X(-r * 1.05), railR = X(l + r * 1.02);
    ctx.save();
    ctx.strokeStyle = line2;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(railL, qy - blockH / 2 - 7); ctx.lineTo(railR, qy - blockH / 2 - 7);
    ctx.moveTo(railL, qy + blockH / 2 + 7); ctx.lineTo(railR, qy + blockH / 2 + 7);
    ctx.stroke();
    ctx.restore();
    drawHatchRect(railL, qy - blockH / 2 - 13, railR - railL, 5, 6, line2);
    drawHatchRect(railL, qy + blockH / 2 + 8, railR - railL, 5, 6, line2);
    // 机架与曲柄中心轴承。
    ctx.strokeStyle = line2;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cxs - 26, cys + blockH * 1.9);
    ctx.lineTo(cxs + 26, cys + blockH * 1.9);
    ctx.stroke();
    drawHatchRect(cxs - 26, cys + blockH * 1.9, 52, 6, 6, line2);
    // 曲柄圆（虚线）和曲柄。
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.55);
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(cxs, cys, r * T.s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cxs, cys);
    ctx.lineTo(pinX, pinY);
    ctx.stroke();
    ctx.strokeStyle = accent2;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(pinX, pinY);
    ctx.lineTo(qx, qy);
    ctx.stroke();
    ctx.restore();
    // 止点虚线。
    var deadL = X(l - r), deadR = X(l + r);
    ctx.save();
    ctx.strokeStyle = rgbaOf(muted, 0.55);
    ctx.setLineDash([4, 5]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(deadL, qy - blockH * 1.45); ctx.lineTo(deadL, qy + blockH * 1.45);
    ctx.moveTo(deadR, qy - blockH * 1.45); ctx.lineTo(deadR, qy + blockH * 1.45);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = muted;
    ctx.font = font(9.5, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('内止点', deadL, qy + blockH * 1.5);
    ctx.fillText('外止点', deadR, qy + blockH * 1.5);
    // 滑块：渐变金属块 + 销轴。
    ctx.save();
    var sg = ctx.createLinearGradient(0, qy - blockH / 2, 0, qy + blockH / 2);
    sg.addColorStop(0, 'rgba(255,255,255,.30)');
    sg.addColorStop(0.45, green);
    sg.addColorStop(1, 'rgba(0,0,0,.28)');
    roundRectPath(qx - blockW / 2, qy - blockH / 2, blockW, blockH, 5);
    ctx.fillStyle = green;
    ctx.fill();
    ctx.fillStyle = sg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
    // 铰链。
    function joint(x, y, color) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = panel2;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    joint(cxs, cys, accent);
    joint(pinX, pinY, accent);
    joint(qx, qy, green);
    // 转角弧。
    var arcR = Math.max(26, r * T.s * 0.55);
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.7);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cxs, cys, arcR, 0, -st.theta, st.theta > 0);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = accent;
    ctx.font = font(10, 700);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('θ ' + fmt(st.theta * 180 / Math.PI, 0) + '°',
      cxs + Math.cos(st.theta / 2) * (arcR + 10), cys - Math.sin(st.theta / 2) * (arcR + 10));
    // 位移箭头。
    var innerX = X(l - r);
    var arrowY = qy + blockH / 2 + 22;
    if (Math.abs(qx - innerX) > 2) {
      drawArrow(innerX, arrowY, qx, arrowY, sum, 1.8, false, 7);
      ctx.fillStyle = sum;
      ctx.font = font(9.5, 600);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('s = ' + fmt(st.x - (l - r), 1) + ' mm', (innerX + qx) / 2, arrowY + 4);
    }
    // 滑块推力箭头。
    drawArrow(qx + blockW / 2 + 4, qy, qx + blockW / 2 + 34, qy, sum, 2, false, 8);
    // HUD。
    ctx.fillStyle = muted;
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('t = ' + fmt(time, 2) + ' s', 13, 11);
    ctx.fillStyle = dim;
    ctx.fillText('θ = ' + fmt(st.theta * 180 / Math.PI, 1) + '° · v = ' + fmt(st.v / 1000, 2) + ' m/s', 13, 27);
    drawHudPill(w - 12, 10, 'λ = r/l = ' + fmt(sInfo.ratio, 2), sum);
    drawScaleBar(w, h);
    if (legend) {
      legend.innerHTML = '<span class="vz-legend-item"><i style="background:' + accent + '"></i>曲柄</span>' +
        '<span class="vz-legend-item"><i style="background:' + accent2 + '"></i>连杆</span>' +
        '<span class="vz-legend-item"><i style="background:' + green + '"></i>滑块</span>';
    }
  }

  // ---- 四连杆 ----
  function fourBarBounds() {
    var a = num('a', 120), b = Math.max(1, num('b', 40));
    var minX = Math.min(0, a), maxX = Math.max(0, a);
    var minY = 0, maxY = 0;
    for (var i = 0; i < 360; i++) {
      var sol = fourBarSolve(i * Math.PI / 180);
      if (!sol) continue;
      minX = Math.min(minX, sol.B.x, sol.C.x);
      maxX = Math.max(maxX, sol.B.x, sol.C.x);
      minY = Math.min(minY, sol.B.y, sol.C.y);
      maxY = Math.max(maxY, sol.B.y, sol.C.y);
    }
    minX = Math.min(minX, -b);
    maxX = Math.max(maxX, a + b);
    var span = Math.max(maxX - minX, maxY - minY, 1);
    var pad = span * 0.16 + 4;
    return { x0: minX - pad, x1: maxX + pad, y0: minY - pad, y1: maxY + pad };
  }
  function drawFourBar(w, h) {
    var f = fourBarInfo();
    var a = f.a, b = f.b, c = f.c, d = f.d;
    setFit(fourBarBounds());
    var accent = css('--vz-accent', '#2f6fed');
    var accent2 = css('--vz-series-2', '#e0563f');
    var green = css('--vz-series-3', '#1f9d74');
    var sum = css('--vz-sem-sum', '#c2410c');
    var muted = css('--vz-muted', '#5b6b80');
    var dim = css('--vz-dim', '#6a7f9f');
    var line2 = css('--vz-line-2', css('--vz-line', '#d7e0ee'));
    var panel2 = css('--vz-panel-2', '#1d2633');
    var theta = omega() * time + Math.PI / 3;
    var sol = fourBarSolve(theta);
    if (!sol) {
      ctx.save();
      ctx.fillStyle = css('--vz-warn', '#d97706');
      ctx.font = font(13, 700);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('这组尺寸无法装配：请调大/调小连杆或摇杆', w / 2, h / 2);
      ctx.restore();
      drawScaleBar(w, h);
      return;
    }
    var Ax = X(0), Ay = Y(0), Dx = X(a), Dy = Y(0);
    var Bx = X(sol.B.x), By = Y(sol.B.y);
    var Cx = X(sol.C.x), Cy = Y(sol.C.y);
    // 地面：机架 + 两个固定铰支座。
    ctx.save();
    ctx.strokeStyle = line2;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(Ax, Ay); ctx.lineTo(Dx, Dy);
    ctx.stroke();
    drawHatchRect(Math.min(Ax, Dx) - 14, Ay + 1, Math.abs(Dx - Ax) + 28, 7, 6, line2);
    ctx.restore();
    function ground(x, y) {
      ctx.save();
      ctx.fillStyle = panel2;
      ctx.strokeStyle = line2;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x - 9, y + 7);
      ctx.lineTo(x + 9, y + 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ground(Ax, Ay);
    ground(Dx, Dy);
    // 摇杆摆角范围：按真实极限位置画弧，而不是画满半圈。
    if (isFinite(f.swing) && f.swing > 0.5 && isFinite(f.minA) && isFinite(f.maxA)) {
      ctx.save();
      ctx.strokeStyle = rgbaOf(green, 0.35);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.arc(Dx, Dy, d * T.s, -f.maxA, -f.minA, false);
      ctx.stroke();
      ctx.restore();
    }
    // 曲柄圆。
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.45);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.arc(Ax, Ay, b * T.s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    // 连杆中点轨迹（最近约 3 秒）：四连杆最值得看的运动曲线。
    var midX = (sol.B.x + sol.C.x) / 2, midY = (sol.B.y + sol.C.y) / 2;
    if (playing) {
      var lastP = couplerTrail[couplerTrail.length - 1];
      if (!lastP || Math.abs(lastP.x - midX) > 1e-6 || Math.abs(lastP.y - midY) > 1e-6) {
        couplerTrail.push({ x: midX, y: midY });
        if (couplerTrail.length > 220) couplerTrail.shift();
      }
    }
    if (couplerTrail.length > 1) {
      ctx.save();
      ctx.strokeStyle = rgbaOf(sum, 0.45);
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (var ti = 0; ti < couplerTrail.length; ti++) {
        var tp = couplerTrail[ti];
        var tx = X(tp.x), ty = Y(tp.y);
        if (ti === 0) ctx.moveTo(tx, ty);
        else ctx.lineTo(tx, ty);
      }
      ctx.stroke();
      ctx.restore();
    }
    // 三根杆：曲柄 / 连杆 / 摇杆。
    function link(x1, y1, x2, y2, color, width) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }
    link(Ax, Ay, Bx, By, accent, 5);
    link(Bx, By, Cx, Cy, accent2, 4);
    link(Cx, Cy, Dx, Dy, green, 4.5);
    function joint(x, y, color, r0) {
      ctx.beginPath();
      ctx.arc(x, y, r0 || 5, 0, Math.PI * 2);
      ctx.fillStyle = panel2;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    joint(Ax, Ay, accent);
    joint(Bx, By, accent);
    joint(Cx, Cy, accent2);
    joint(Dx, Dy, green);
    // 连杆中点。
    ctx.fillStyle = sum;
    ctx.beginPath();
    ctx.arc(X(midX), Y(midY), 3, 0, Math.PI * 2);
    ctx.fill();
    // 转角弧与摇杆角。
    var arcR = Math.max(24, b * T.s * 0.7);
    ctx.save();
    ctx.strokeStyle = rgbaOf(accent, 0.7);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(Ax, Ay, arcR, 0, -theta, theta > 0);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = accent;
    ctx.font = font(10, 700);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('θ ' + fmt(theta * 180 / Math.PI, 0) + '°',
      Ax + Math.cos(theta / 2) * (arcR + 9), Ay - Math.sin(theta / 2) * (arcR + 9));
    // HUD 与图例。
    ctx.fillStyle = muted;
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('t = ' + fmt(time, 2) + ' s', 13, 11);
    ctx.fillStyle = dim;
    ctx.fillText('曲柄转角 θ = ' + fmt(theta * 180 / Math.PI, 1) + '°', 13, 27);
    drawHudPill(w - 12, 10, f.type, sum);
    drawScaleBar(w, h);
    if (legend) {
      legend.innerHTML = '<span class="vz-legend-item"><i style="background:' + accent + '"></i>曲柄</span>' +
        '<span class="vz-legend-item"><i style="background:' + accent2 + '"></i>连杆</span>' +
        '<span class="vz-legend-item"><i style="background:' + green + '"></i>摇杆</span>' +
        '<span class="vz-legend-item"><i style="background:' + sum + '"></i>连杆中点轨迹</span>';
    }
  }

  function draw() {
    var size = resize();
    var w = size.w, h = size.h;
    ctx.clearRect(0, 0, w, h);
    drawStageBg(w, h);
    T.w = w;
    T.h = h;
    if (kind === 'gears') drawGears(w, h);
    else if (kind === 'slider-crank') drawSlider(w, h);
    else drawFourBar(w, h);
  }

  function autoDuration() {
    var rpm = Math.abs(num('rpm', 60));
    if (!(rpm > 1e-6)) return 8;
    var rev = 60 / rpm;
    return Math.max(4, Math.min(20, rev * 2));
  }
  function resetSim() {
    time = 0;
    couplerTrail.length = 0;
    last = 0;
    draw();
    updateReadouts(true);
  }
  function tick(now) {
    if (!playing) return;
    if (!last) last = now;
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    time += dt;
    var d = Number(SPEC.model && SPEC.model.duration);
    if (!(d >= 2)) d = autoDuration();
    if (time > d) {
      time = 0;
      couplerTrail.length = 0;
    }
    draw();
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
  updateReadouts(true);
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
  // 兜底：viz-theme.js 没载上时（理论上不会发生，bundle 里它排在前面）也要给全套 token，
  // 否则外壳引用的 var(--vz-*) 落空会渲染成透明/无边框。
  return ':root{--vz-bg:#f1f5fb;--vz-bg2:#e6eef8;--vz-panel:#fff;--vz-panel-2:#eef4fc;--vz-text:#0d1b33;'
    + '--vz-ink2:#243b61;--vz-muted:#4a6185;--vz-dim:#6a7f9f;--vz-border:rgba(28,62,118,.16);--vz-line:rgba(28,62,118,.13);'
    + '--vz-line-2:rgba(28,62,118,.26);--vz-grid:rgba(28,72,155,.11);--vz-axis:#6a7f9f;--vz-accent:#0284c7;--vz-accent-2:#2563eb;'
    + '--vz-accent-soft:rgba(2,132,199,.10);--vz-on-accent:#fff;--vz-warm:#e11d48;--vz-hi:#e11d48;--vz-chip:rgba(28,62,118,.06);'
    + '--vz-glass:rgba(244,248,254,.86);--vz-card:linear-gradient(180deg,rgba(255,255,255,.94),rgba(245,249,255,.92));'
    + '--vz-card-key:linear-gradient(180deg,rgba(255,246,248,.96),rgba(252,245,255,.94));'
    + '--vz-card-quiz:linear-gradient(180deg,rgba(255,251,235,.96),rgba(254,246,218,.92));'
    + '--vz-canvas-top:#f9fbff;--vz-canvas-bot:#edf3fc;--vz-toolbar-bg:rgba(255,255,255,.88);--vz-range-track:rgba(28,62,118,.16);'
    + '--vz-thumb-bg:#fff;--vz-thumb-ring:rgba(241,245,251,.95);--vz-thumb-radius:50%;'
    + '--vz-shadow:0 16px 40px rgba(15,35,70,.12);--vz-shadow-sm:0 4px 16px rgba(15,35,70,.08);'
    + '--vz-inset:inset 0 1px 0 rgba(255,255,255,.9);--vz-glow:none;--vz-radius:14px;--vz-radius-sm:10px;'
    + '--vz-blob1:rgba(32,145,235,.26);--vz-blob2:rgba(124,90,240,.20);--vz-blob3:rgba(235,64,95,.14);'
    + '--vz-blob-blend:multiply;--vz-blob-opacity:.5;--vz-gridline:rgba(30,75,155,.06);--vz-grid-size:40px;'
    + '--vz-ok:#059669;--vz-warn:#d97706;--vz-bad:#e11d48;--vz-info:#2563eb;'
    + '--vz-series-1:#0284c7;--vz-series-2:#e11d48;--vz-series-3:#059669;--vz-series-4:#7c3aed;--vz-series-5:#d97706;--vz-series-6:#0d9488;'
    + '--vz-sem-kinetic:#0e7490;--vz-sem-potential:#7c3aed;--vz-sem-total:#b45309;'
    + '--vz-sem-f1:#0e7490;--vz-sem-f2:#047857;--vz-sem-sum:#c2410c;'
    + '--vz-font-ui:system-ui,sans-serif;--vz-font-display:var(--vz-font-ui);--vz-font-mono:ui-monospace,monospace}';
}

function _vizSpecLayoutOf(spec) {
  if (VIZ_SPEC_LAYOUTS.indexOf(spec.layout) !== -1) return spec.layout;
  const tpl = VIZ_SPEC_TEMPLATES[spec.template];
  return (tpl && tpl.defaultLayout) || 'stack';
}

// 恒定徽章（P1 2026-12-14）：每个参数在范围内扫 5 个点，按 1e-6 相对误差比较；
// 全锁定 → 几何锁定，部分锁定 → 不随 X 变。只读参数表，不跑模板运行时。
function _vizSpecInvariance(spec) {
  const params = (spec.parameters || []).filter(function (p) {
    return p && p.id && isFinite(Number(p.min)) && isFinite(Number(p.max))
      && Number(p.max) > Number(p.min);
  });
  const derived = _vizSpecOrderDerived((spec.derived || []).slice(), []);
  const base = Object.create(null);
  (spec.parameters || []).forEach(function (p) { if (p && p.id) base[p.id] = Number(p.value); });
  const varsFor = function (overrides) {
    const vars = Object.assign({}, base, overrides);
    derived.forEach(function (d) {
      if (!d || !d.id) return;
      try {
        vars[d.id] = d.expr ? _vizSpecEvalExpr(d.expr, vars) : Number(d.value);
      } catch (e) { vars[d.id] = NaN; }
    });
    return vars;
  };
  const valueOf = function (r, vars) {
    try {
      return r.expr ? _vizSpecEvalExpr(r.expr, vars) : Number(r.value);
    } catch (e) { return NaN; }
  };
  const rows = (spec.readouts || []).map(function (r, i) {
    const out = { label: String((r && r.label) || ('读数 ' + (i + 1))), text: '', title: '' };
    if (!r) return out;
    const locked = [];
    const loose = [];
    params.forEach(function (p) {
      const lo = Number(p.min);
      const hi = Number(p.max);
      let first = NaN;
      let same = true;
      [0, 0.25, 0.5, 0.75, 1].forEach(function (k, idx) {
        const value = valueOf(r, varsFor({ [p.id]: lo + (hi - lo) * k }));
        if (!isFinite(value)) { same = false; return; }
        if (idx === 0) first = value;
        else if (Math.abs(value - first) > 1e-6 * Math.max(1, Math.abs(first), Math.abs(value))) {
          same = false;
        }
      });
      (same ? locked : loose).push(p);
    });
    const all = params.length === 0 || locked.length === params.length;
    const sym = function (p) { return _vizSpecParamSymbol(p.id); };
    if (all) out.text = '几何锁定';
    else if (locked.length) {
      out.text = '不随 ' + locked.slice(0, 2).map(sym).join('、')
        + (locked.length > 2 ? ' 等' : '') + ' 变';
    }
    const range = params.map(function (p) {
      return sym(p) + ' ' + _vizSpecRound(Number(p.min), 3) + '→' + _vizSpecRound(Number(p.max), 3);
    }).join('、');
    if (all) out.title = range ? ('扫描 ' + range + '：读数不变') : '读数与参数无关';
    else if (locked.length) {
      out.title = '读数不随 ' + locked.map(sym).join('、') + ' 变；扫描 '
        + loose.map(sym).join('、') + ' 时会变';
    } else if (range) out.title = '扫描 ' + range + '：读数会变';
    return out;
  });
  return {
    readouts: rows,
    claims: rows.filter(function (r) { return !!r.text; }).slice(0, 3).map(function (r) {
      return { label: r.label, text: r.text };
    })
  };
}

// 结论条（P1）：把 figure.what 从页头摘要提升为画布上方的一句“这次看什么”，
// 右侧挂扫描得到的恒定徽章；内容单不加字段，模型继续只写 figure.what。
function _vizSpecClaimHtml(spec, inv) {
  const what = String((spec.figure && spec.figure.what) || '').trim();
  const claims = (inv && inv.claims) || [];
  if (!what && !claims.length) return '';
  const chips = claims.map(function (c) {
    return '<span class="vz-claim-lock"><b>' + _vizSpecEsc(c.label) + '</b>' + _vizSpecEsc(c.text) + '</span>';
  }).join('');
  return '<p class="vz-claim"><span class="vz-claim-tag">这次看什么</span>'
    + '<span class="vz-claim-text">' + _vizSpecEsc(what) + '</span>'
    + (chips ? '<span class="vz-claim-locks">' + chips + '</span>' : '') + '</p>';
}

// DOM ↔ 内容单字段映射（第 3 步）：模板把每个可点选元素标上 data-vz-field，
// 这里再输出一份「字段 → 选择器」表，Φ 的点选元素标签才能定位到该改哪一项。
// 字段路径用 id 而不是数组下标（parameters.m.value），改参数顺序时不会指错。
function vizSpecFieldMap(spec) {
  const entries = [];
  const push = function (field, selector, label) {
    entries.push({ field: field, selector: selector, label: String(label == null ? '' : label) });
  };
  push('title', '.vz-head h1', '标题');
  push('figure.what', '.vz-figure .vz-block:nth-child(1) p', '这张图在讲什么');
  push('figure.how', '.vz-figure .vz-block:nth-child(2) ol', '怎么看这张图');
  push('figure.formula_link', '.vz-figure .vz-block:nth-child(3) p', '和公式的联系');
  push('figure.quiz', '.vz-figure .vz-block:nth-child(4) p', '自测');
  (spec.formula || []).forEach(function (f, i) {
    push('formula[' + i + ']', '.vz-formulas .vz-formula:nth-of-type(' + (i + 1) + ')', '公式 ' + (i + 1));
  });
  (spec.symbols || []).forEach(function (s, i) {
    push('symbols[' + i + ']', '.vz-symbols tbody tr:nth-child(' + (i + 1) + ')', s.name || s.tex || ('符号 ' + (i + 1)));
  });
  (spec.terms || []).forEach(function (t, i) {
    push('terms[' + i + ']', '.vz-terms .vz-term:nth-child(' + (i + 1) + ')', t.term || ('术语 ' + (i + 1)));
  });
  (spec.parameters || []).forEach(function (p) {
    if (!p || !p.id) return;
    const base = 'parameters.' + p.id;
    push(base + '.label', '[data-vz-field="' + base + '.label"]', p.label || p.id);
    push(base + '.value', '[data-vz-field="' + base + '.value"]', (p.label || p.id) + ' 的数值');
  });
  (spec.readouts || []).forEach(function (r, i) {
    push('readouts[' + i + '].label', '[data-vz-field="readouts.' + i + '.label"]', r.label || ('读数 ' + (i + 1)));
    push('readouts[' + i + '].value', '[data-vz-field="readouts.' + i + '.value"]', r.label || ('读数 ' + (i + 1)));
  });
  if (spec.template === 'line' && spec.data) {
    (spec.data.series || []).forEach(function (s, i) {
      push('data.series[' + i + '].label', '[data-vz-field="data.series.' + i + '.label"]', s.label || ('曲线 ' + (i + 1)));
      push('data.series[' + i + ']', '.vz-chartbox canvas', (s.label || ('曲线 ' + (i + 1))) + ' 的数据/表达式');
    });
    (spec.data.annotations || []).forEach(function (a, i) {
      push('data.annotations[' + i + '].text', '.vz-chartbox canvas', a.text || ('标注 ' + (i + 1)));
    });
  }
  if (spec.template === 'vector' && spec.data) {
    (spec.data.vectors || []).forEach(function (v, i) {
      push('data.vectors[' + i + '].label', '[data-vz-field="data.vectors.' + i + '.label"]', v.label || ('矢量 ' + (i + 1)));
    });
    (spec.data.annotations || []).forEach(function (a, i) {
      push('data.annotations[' + i + '].text', '.vz-chartbox canvas', a.text || ('标注 ' + (i + 1)));
    });
  }
  return entries;
}

function vizSpecFieldMapFor(vizId) {
  const meta = vizSpecCardMetaFor(vizId);
  return meta && meta.spec ? vizSpecFieldMap(meta.spec) : [];
}

function _vizSpecRepairNoteHtml(changes) {
  if (!changes || !changes.length) return '';
  const head = changes.slice(0, 3).join('；');
  return '<p class="vz-repair-note">已自动校正 ' + changes.length + ' 处' +
    (head ? '：' + _vizSpecEsc(head) + (changes.length > 3 ? '…' : '') : '') + '</p>';
}

function _vizSpecSelfCheckHtml(warnings) {
  const list = (warnings || []).slice(0, 12);
  if (!list.length) return '';
  return '<details class="vz-selfcheck"><summary>内容自检 · ' + list.length + ' 条提醒</summary><ul>' +
    list.map(function (w) { return '<li>' + _vizSpecEsc(w) + '</li>'; }).join('') + '</ul></details>';
}

// 外壳 CSS：只描述「共性骨架」（背景层、玻璃容器、画布取景标、发光滑块、读数色条、
// 导读序号），所有颜色/圆角/阴影/字体一律 var(--vz-*)——家族差异全在 viz-theme.js 的 token 里。
// 结构类名（vz-head/vz-panel/vz-block/vz-stage/vz-chartbox/vz-figure…）与 data-vz-field 不变，
// Φ 字段映射与冒烟锚点照旧。
function _vizSpecBaseCss() {
  return [
    '*{box-sizing:border-box}',
    'html{scroll-behavior:smooth}',
    'body{margin:0;padding:0;background:linear-gradient(180deg,var(--vz-bg),var(--vz-bg2));color:var(--vz-text);'
      + 'font:14px/1.6 var(--vz-font-ui);overflow-x:hidden;transition:background .3s ease,color .3s ease}',
    '::selection{background:var(--vz-accent-soft)}',
    '*::-webkit-scrollbar{width:9px;height:9px}',
    '*::-webkit-scrollbar-track{background:var(--vz-bg2)}',
    '*::-webkit-scrollbar-thumb{background:linear-gradient(180deg,var(--vz-accent),var(--vz-accent-2));border-radius:8px;border:2px solid var(--vz-bg2)}',
    // ---- 背景：极光光斑 + 图纸网格（固定层，不挡交互）----
    '.vz-bg{position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none}',
    '.vz-bg i{position:absolute;border-radius:50%;filter:blur(75px);mix-blend-mode:var(--vz-blob-blend);opacity:var(--vz-blob-opacity)}',
    '.vz-bg .a1{width:680px;height:680px;left:-160px;top:-220px;background:radial-gradient(circle,var(--vz-blob1),transparent 66%)}',
    '.vz-bg .a2{width:620px;height:620px;right:-170px;top:16%;background:radial-gradient(circle,var(--vz-blob2),transparent 66%)}',
    '.vz-bg .a3{width:540px;height:540px;left:30%;bottom:-240px;background:radial-gradient(circle,var(--vz-blob3),transparent 66%)}',
    '.vz-bg .vz-grid{position:absolute;inset:0;'
      + 'background-image:linear-gradient(var(--vz-gridline) 1px,transparent 1px),linear-gradient(90deg,var(--vz-gridline) 1px,transparent 1px);'
      + 'background-size:var(--vz-grid-size) var(--vz-grid-size);'
      + '-webkit-mask-image:radial-gradient(ellipse 92% 72% at 50% 0%,#000 32%,transparent 82%);'
      + 'mask-image:radial-gradient(ellipse 92% 72% at 50% 0%,#000 32%,transparent 82%)}',
    '@keyframes vz-drift1{to{transform:translate(56px,42px) scale(1.07)}}',
    '@keyframes vz-drift2{to{transform:translate(-48px,-34px) scale(1.09)}}',
    '@keyframes vz-rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}',
    // ---- 版心与首屏 Hero ----
    '.vz-wrap{position:relative;z-index:1;max-width:1120px;margin:0 auto;padding:16px 18px 26px}',
    '.vz-head{position:relative;margin:0 0 12px;padding:12px 14px 11px;border:1px solid var(--vz-line);'
      + 'border-radius:var(--vz-radius);background:var(--vz-glass);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);'
      + 'box-shadow:var(--vz-shadow-sm),var(--vz-inset);animation:vz-rise .5s .02s both}',
    '.vz-head::after{content:"";position:absolute;left:14px;right:14px;bottom:-1px;height:1px;'
      + 'background:linear-gradient(90deg,transparent,var(--vz-accent) 24%,var(--vz-accent-2) 58%,var(--vz-warm) 84%,transparent);opacity:.75}',
    '.vz-head-top{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap}',
    '.vz-head-main{flex:1 1 420px;min-width:0}',
    '.vz-eyebrow{display:inline-flex;align-items:center;gap:8px;font:700 10.5px var(--vz-font-mono);'
      + 'letter-spacing:.2em;color:var(--vz-accent);text-transform:uppercase}',
    '.vz-eyebrow::before{content:"";width:22px;height:1.5px;background:linear-gradient(90deg,var(--vz-accent),transparent)}',
    '.vz-head h1{margin:5px 0 4px;font:700 clamp(19px,2.5vw,25px)/1.26 var(--vz-font-display);letter-spacing:.01em;color:var(--vz-text)}',
    // 标题只给冒号后的关键词做渐变：整句渐变在浅色下会糊成一片。
    '.vz-title-key{background:linear-gradient(96deg,var(--vz-accent),var(--vz-accent-2));'
      + '-webkit-background-clip:text;background-clip:text;color:transparent}',
    '.vz-sub{display:flex;align-items:baseline;gap:0;flex-wrap:wrap;margin:0;color:var(--vz-muted);font-size:12.5px;min-width:0}',
    '.vz-sub-model{font:700 10px var(--vz-font-mono);letter-spacing:.08em;color:var(--vz-accent);'
      + 'background:var(--vz-accent-soft);border:1px solid var(--vz-line);padding:1px 7px;'
      + 'border-radius:999px;white-space:nowrap;margin-right:8px}',
    '.vz-specs{display:flex;gap:5px;flex-wrap:wrap;align-items:center;justify-content:flex-end;padding-bottom:1px}',
    '.vz-specs:empty{display:none}',
    '.vz-pcap{display:inline-flex;align-items:baseline;gap:4px;font:600 10.5px var(--vz-font-mono);'
      + 'color:var(--vz-muted);background:var(--vz-chip);border:1px solid var(--vz-line);'
      + 'padding:3px 8px;border-radius:var(--vz-radius-sm);white-space:nowrap}',
    '.vz-pcap em{font-style:normal;font-weight:700;color:var(--vz-accent)}',
    '.vz-pcap .vz-pcap-eq{color:var(--vz-dim);font-weight:400}',
    '.vz-pcap b{font-weight:700;color:var(--vz-text);font-variant-numeric:tabular-nums}',
    '.vz-pcap i{font-style:normal;color:var(--vz-dim);font-size:9.5px}',
    '.vz-repair-note{margin:8px 0 0;color:var(--vz-muted);font-size:11.5px}',
    '.vz-selfcheck{margin-top:10px;background:var(--vz-panel);border:1px dashed var(--vz-line-2);'
      + 'border-radius:var(--vz-radius-sm);padding:7px 10px;font-size:12px;color:var(--vz-muted)}',
    '.vz-selfcheck summary{cursor:pointer}',
    '.vz-selfcheck ul{margin:4px 0 0;padding-left:18px}',
    // ---- 主区栅格（三种布局）----
    '.vz-main{display:grid;gap:12px;align-items:start;margin-bottom:12px;animation:vz-rise .55s .1s both}',
    '.vz-layout-split .vz-main{grid-template-columns:minmax(0,1.62fr) minmax(250px,.92fr)}',
    // 振动模板读数多（周期/频率/阻尼/三项能量），右栏加宽到能排三列，画布不被撑成大竖条。
    '.vz-tpl-oscillator.vz-layout-split .vz-main{grid-template-columns:minmax(0,1.34fr) minmax(300px,1.12fr)}',
    '.vz-layout-focus .vz-main,.vz-layout-stack .vz-main{grid-template-columns:1fr}',
    '.vz-solo .vz-main{grid-template-columns:1fr}',
    '.vz-side{display:flex;flex-direction:column;gap:12px;min-width:0}',
    '.vz-layout-stack .vz-side,.vz-layout-focus .vz-side{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));align-items:start}',
    '.vz-side>.vz-panel,.vz-side>.vz-controls-wrap,.vz-side>.vz-readouts-wrap{margin-bottom:0}',
    '.vz-side:empty{display:none}',
    // 参考资料整行栅格（公式/符号/术语），与导读区同节奏。
    '.vz-refs{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:12px;'
      + 'animation:vz-rise .55s .14s both}',
    // ---- 卡片通用材质 ----
    '.vz-block,.vz-panel,.vz-controls-wrap,.vz-readouts-wrap{position:relative;background:var(--vz-card);'
      + 'border:1px solid var(--vz-line);border-radius:var(--vz-radius);padding:11px 13px 12px;'
      + 'box-shadow:var(--vz-shadow-sm),var(--vz-inset)}',
    '.vz-panel h2,.vz-controls-wrap h2,.vz-readouts-wrap h2{margin:0 0 8px;display:flex;align-items:center;gap:8px;'
      + 'font:700 10px var(--vz-font-mono);letter-spacing:.2em;color:var(--vz-accent);text-transform:uppercase}',
    '.vz-panel h2::before,.vz-controls-wrap h2::before,.vz-readouts-wrap h2::before{content:"";width:16px;height:1.5px;'
      + 'background:linear-gradient(90deg,var(--vz-accent),transparent)}',
    // ---- 实验台：画布视框 + 四角取景标 + 悬浮工具栏 ----
    '.vz-stage,.vz-chartbox{position:relative;background:var(--vz-card);border:1px solid var(--vz-line);'
      + 'border-radius:var(--vz-radius);padding:10px 12px 12px;box-shadow:var(--vz-shadow),var(--vz-inset)}',
    '.vz-chart-toolbar{display:flex;align-items:center;gap:10px;margin:0 0 8px;color:var(--vz-muted);'
      + 'font-size:11.5px;flex-wrap:wrap}',
    '.vz-fig{font:700 10px var(--vz-font-mono);letter-spacing:.16em;color:var(--vz-accent);'
      + 'border:1px solid var(--vz-line-2);background:var(--vz-accent-soft);padding:3px 8px;border-radius:var(--vz-radius-sm);white-space:nowrap}',
    '.vz-hint{color:var(--vz-dim)}',
    '.vz-toolbar-actions{margin-left:auto;display:inline-flex;gap:6px}',
    '.vz-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:5px 12px;'
      + 'border-radius:var(--vz-radius-sm);cursor:pointer;border:1px solid var(--vz-line-2);'
      + 'background:var(--vz-chip);color:var(--vz-ink2);font:600 11.5px var(--vz-font-ui);'
      + 'transition:transform .14s,border-color .2s,background .2s,color .2s;user-select:none}',
    '.vz-btn:hover{border-color:var(--vz-accent);color:var(--vz-accent);background:var(--vz-accent-soft);transform:translateY(-1px)}',
    '.vz-btn:active{transform:scale(.97)}',
    '.vz-btn:focus-visible{outline:2px solid var(--vz-accent);outline-offset:2px}',
    '.vz-btn.on{color:var(--vz-on-accent);border-color:transparent;'
      + 'background:linear-gradient(135deg,var(--vz-accent),var(--vz-accent-2));box-shadow:0 2px 10px var(--vz-accent-soft)}',
    // 结论条（P1）：画布上方一条“这次看什么”，右侧挂恒定徽章；窄屏自动换行。
    '.vz-claim{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin:0 0 8px;padding:5px 9px 6px;'
      + 'border-top:1px solid var(--vz-line);border-bottom:1px solid var(--vz-line);background:var(--vz-accent-soft)}',
    '.vz-claim-tag{flex:none;font:700 9.5px var(--vz-font-mono);letter-spacing:.1em;color:var(--vz-accent);white-space:nowrap}',
    '.vz-claim-text{flex:1 1 240px;min-width:0;font-size:12.5px;line-height:1.55;color:var(--vz-ink2)}',
    '.vz-claim-locks{display:inline-flex;gap:5px;flex-wrap:wrap}',
    '.vz-claim-lock{font-size:10.5px;color:var(--vz-muted);background:var(--vz-chip);border:1px solid var(--vz-line);'
      + 'border-radius:999px;padding:1px 7px;white-space:nowrap}',
    '.vz-claim-lock b{font-weight:600;color:var(--vz-text);margin-right:4px}',
    '.vz-canvas-wrap{position:relative;width:100%;overflow:hidden;border:1px solid var(--vz-line-2);'
      + 'border-radius:var(--vz-radius-sm);background:linear-gradient(180deg,var(--vz-canvas-top),var(--vz-canvas-bot))}',
    '.vz-corner{position:absolute;width:14px;height:14px;pointer-events:none;z-index:2;opacity:.85}',
    '.vz-corner.tl{top:6px;left:6px;border-top:2px solid var(--vz-accent);border-left:2px solid var(--vz-accent);border-top-left-radius:3px}',
    '.vz-corner.tr{top:6px;right:6px;border-top:2px solid var(--vz-accent);border-right:2px solid var(--vz-accent);border-top-right-radius:3px}',
    '.vz-corner.bl{bottom:6px;left:6px;border-bottom:2px solid var(--vz-accent);border-left:2px solid var(--vz-accent);border-bottom-left-radius:3px}',
    '.vz-corner.br{bottom:6px;right:6px;border-bottom:2px solid var(--vz-accent);border-right:2px solid var(--vz-accent);border-bottom-right-radius:3px}',
    '#vzCanvas{display:block;width:100%;height:380px;touch-action:none;cursor:crosshair}',
    '.vz-stage-osc #vzCanvas{height:360px}',
    '.vz-stage-vec #vzCanvas{height:400px}',
    '.vz-stage-mech #vzCanvas{height:400px}',
    // 机构模板的读数四项、右栏稍宽；与振动模板同一套 split 配比。
    '.vz-tpl-mechanism.vz-layout-split .vz-main{grid-template-columns:minmax(0,1.34fr) minmax(300px,1.12fr)}',
    '.vz-layout-focus #vzCanvas{height:460px}',
    // split：左栏画布跟着右栏（参数+读数）的高度长，避免画布下方留大片空白；
    // 上下限兜住，右栏再长也不会把画布拉成巨幅。
    '.vz-layout-split .vz-main{align-items:stretch}',
    '.vz-layout-split .vz-stage{display:flex;flex-direction:column}',
    '.vz-layout-split .vz-canvas-wrap{flex:1 1 auto;display:flex;min-height:0}',
    '.vz-layout-split #vzCanvas{flex:1 1 auto;height:auto;min-height:340px;max-height:640px}',
    '#vzCanvas.is-dragging{cursor:grabbing}',
    '.vz-tip{display:none;position:absolute;z-index:3;min-width:120px;max-width:240px;background:var(--vz-toolbar-bg);'
      + 'backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid var(--vz-line-2);'
      + 'border-radius:var(--vz-radius-sm);box-shadow:var(--vz-shadow);padding:6px 9px;font-size:12px;pointer-events:none}',
    '.vz-tip-x{color:var(--vz-muted);margin-bottom:3px;font:600 11px var(--vz-font-mono)}',
    '.vz-tip-row{display:flex;align-items:center;gap:5px}',
    '.vz-tip-row i{width:7px;height:7px;border-radius:50%;flex:0 0 auto}',
    '.vz-tip-row span{flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.vz-tip-row b{font-variant-numeric:tabular-nums;font-family:var(--vz-font-mono)}',
    // ---- 图例胶囊 ----
    '.vz-legend{display:flex;flex-wrap:wrap;gap:6px;margin:9px 0 0}',
    '.vz-legend-item{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--vz-muted);'
      + 'background:var(--vz-chip);border:1px solid var(--vz-line);padding:3px 10px;border-radius:999px}',
    '.vz-legend-item i{width:8px;height:8px;border-radius:50%;flex:none}',
    // ---- 参数控件：发光滑块 + 数值胶囊 ----
    '.vz-control{display:block;margin:0 0 11px;--ac:var(--vz-accent)}',
    '.vz-control:nth-child(3n+2){--ac:var(--vz-accent-2)}',
    '.vz-control:nth-child(3n+3){--ac:var(--vz-warm)}',
    '.vz-control:last-child{margin-bottom:0}',
    '.vz-control-head{display:flex;align-items:baseline;gap:6px;font-size:12.5px;margin-bottom:3px}',
    '.vz-control-head b{font-weight:600;color:var(--vz-ink2)}',
    '.vz-control-head em{color:var(--vz-dim);font-style:normal;font-size:11.5px}',
    '.vz-control-head code{margin-left:auto;color:var(--vz-dim);font:600 10.5px var(--vz-font-mono);'
      + 'background:var(--vz-chip);border:1px solid var(--vz-line);padding:1px 6px;border-radius:var(--vz-radius-sm)}',
    '.vz-control-line{display:flex;align-items:center;gap:10px}',
    '.vz-control input[type=range]{-webkit-appearance:none;appearance:none;flex:1 1 auto;min-width:80px;height:20px;'
      + 'margin:0;background:transparent;cursor:pointer;--p:50%;--ac:var(--vz-accent)}',
    '.vz-control input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:6px;'
      + 'background:linear-gradient(90deg,var(--ac) var(--p),var(--vz-range-track) var(--p))}',
    '.vz-control input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:15px;height:15px;'
      + 'border-radius:var(--vz-thumb-radius);margin-top:-4.5px;background:var(--vz-thumb-bg);border:3px solid var(--ac);'
      + 'box-shadow:0 0 0 3px var(--vz-thumb-ring),0 0 10px var(--ac);transition:transform .14s}',
    '.vz-control input[type=range]:hover::-webkit-slider-thumb{transform:scale(1.16)}',
    '.vz-control input[type=range]::-moz-range-track{height:6px;border-radius:6px;background:var(--vz-range-track)}',
    '.vz-control input[type=range]::-moz-range-progress{height:6px;border-radius:6px;background:var(--ac)}',
    '.vz-control input[type=range]::-moz-range-thumb{width:11px;height:11px;border-radius:var(--vz-thumb-radius);'
      + 'background:var(--vz-thumb-bg);border:3px solid var(--ac);box-shadow:0 0 10px var(--ac)}',
    '.vz-control input[type=range]:focus-visible{outline:2px solid var(--vz-accent);outline-offset:3px;border-radius:6px}',
    '.vz-control output{min-width:54px;text-align:right;font:600 11.5px var(--vz-font-mono);'
      + 'font-variant-numeric:tabular-nums;color:var(--ac);background:var(--vz-chip);'
      + 'border:1px solid var(--vz-line);border-radius:var(--vz-radius-sm);padding:2px 7px}',
    // ---- 读数仪表：语义色左缘 + 等宽数字 + 主指标卡 ----
    '.vz-readouts{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:6px}',
    '.vz-readout{--ro:var(--vz-accent);position:relative;display:flex;flex-direction:column;gap:0;min-width:0;'
      + 'background:var(--vz-panel-2);border:1px solid var(--vz-line);border-left:3px solid var(--ro);'
      + 'border-radius:var(--vz-radius-sm);padding:5px 9px 6px;transition:transform .2s,border-color .2s,box-shadow .2s}',
    // 颜色按物理量固定（动能青 / 势能紫 / 总能量琥珀；F₁ 青 / F₂ 绿 / 合力橙红），
    // 不再按 nth-child 顺序轮换，同一读数换位置也不换色。
    '.vz-readout.ro-kinetic{--ro:var(--vz-sem-kinetic,#0e7490)}',
    '.vz-readout.ro-potential{--ro:var(--vz-sem-potential,#7c3aed)}',
    '.vz-readout.ro-total{--ro:var(--vz-sem-total,#b45309)}',
    '.vz-readout.ro-f1{--ro:var(--vz-sem-f1,#0e7490)}',
    '.vz-readout.ro-f2{--ro:var(--vz-sem-f2,#047857)}',
    '.vz-readout.ro-sum{--ro:var(--vz-sem-sum,#c2410c)}',
    '.vz-readout:hover{transform:translateY(-1px);border-color:var(--vz-line-2)}',
    '.vz-readout span{color:var(--vz-muted);font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.vz-readout b{font:600 15px/1.35 var(--vz-font-mono);font-variant-numeric:tabular-nums;color:var(--vz-text);'
      + 'word-break:break-word}',
    '.vz-readout.ro-kinetic b,.vz-readout.ro-potential b,.vz-readout.ro-total b,'
      + '.vz-readout.ro-f1 b,.vz-readout.ro-f2 b,.vz-readout.ro-sum b{color:var(--ro)}',
    '.vz-readout em{color:var(--vz-dim);font-style:normal;font-size:10.5px}',
    // 主读数跨两列：24px 数字 + 状态徽章，其余读数自然降为辅助。
    '.vz-readout.is-primary{grid-column:span 2;background:var(--vz-card-key);border-left-width:4px;'
      + 'padding:8px 12px 9px;box-shadow:var(--vz-shadow-sm),var(--vz-inset)}',
    '.vz-readout.is-primary span{padding-right:88px}',
    '.vz-readout.is-primary b{font-size:24px;line-height:1.24;color:var(--ro)}',
    '.vz-ro-badge{position:absolute;top:7px;right:8px;max-width:84px;overflow:hidden;text-overflow:ellipsis;'
      + 'font:700 9px/1.5 var(--vz-font-mono);letter-spacing:.04em;color:var(--ro);background:var(--vz-chip);'
      + 'border:1px solid var(--vz-line);border-radius:999px;padding:1px 6px;white-space:nowrap;pointer-events:none}',
    '@keyframes vz-ro-flash{0%{box-shadow:inset 0 0 0 2px var(--ro)}100%{box-shadow:none}}',
    '.vz-readout.is-flash{animation:vz-ro-flash .15s ease-out}',
    '@media (prefers-reduced-motion: reduce){.vz-readout.is-flash{animation:none}}',
    // ---- 公式 / 符号表 / 术语 ----
    '.vz-formula{font-size:15px;text-align:center;margin:4px 0;padding:6px 8px;overflow-x:auto;'
      + 'background:var(--vz-panel-2);border:1px solid var(--vz-line);border-radius:var(--vz-radius-sm)}',
    '.vz-symbols table{width:100%;border-collapse:collapse;font-size:12px}',
    '.vz-symbols th,.vz-symbols td{text-align:left;padding:4px 6px;border-bottom:1px solid var(--vz-line)}',
    '.vz-symbols th{color:var(--vz-muted);font-weight:600;font:700 10px var(--vz-font-mono);letter-spacing:.12em;text-transform:uppercase}',
    '.vz-symbols tbody tr:last-child td{border-bottom:0}',
    '.vz-tex{font-family:var(--vz-font-mono);color:var(--vz-accent)}',
    '.vz-terms dl{margin:0}',
    '.vz-term{display:grid;grid-template-columns:max-content 1fr;gap:9px;font-size:12px;margin:5px 0}',
    '.vz-term dt{font-weight:600;color:var(--vz-ink2)}',
    '.vz-term dd{margin:0;color:var(--vz-muted)}',
    // ---- 四段导读：顶部色线 + 序号水印 + 图标块 ----
    '.vz-figure{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px;'
      + 'animation:vz-rise .55s .16s both}',
    '.vz-block{--ac:var(--vz-accent);overflow:hidden;transition:transform .22s,border-color .22s}',
    '.vz-block::before{content:"";position:absolute;top:0;left:0;right:0;height:2.5px;'
      + 'background:linear-gradient(90deg,var(--ac),transparent 72%);opacity:.85}',
    '.vz-block:hover{transform:translateY(-2px);border-color:var(--vz-line-2)}',
    '.vz-block .vz-num{position:absolute;right:12px;top:7px;font:800 34px/1 var(--vz-font-mono);'
      + 'color:var(--vz-line);letter-spacing:-.04em;user-select:none}',
    '.vz-block .vz-chead{display:flex;align-items:center;gap:9px;margin-bottom:7px}',
    '.vz-block h2{margin:0;font-size:14.5px;font-weight:700;color:var(--vz-text);letter-spacing:.01em}',
    '.vz-cicon{width:28px;height:28px;flex:none;border-radius:var(--vz-radius-sm);display:flex;'
      + 'align-items:center;justify-content:center;font:700 13px var(--vz-font-mono);color:var(--ac);'
      + 'background:var(--vz-accent-soft);border:1px solid var(--vz-line-2)}',
    '.vz-block p{margin:0;font-size:13px;color:var(--vz-ink2)}',
    '.vz-block ol{margin:0;padding-left:1.45em;font-size:13px;color:var(--vz-ink2)}',
    '.vz-block li{margin:5px 0}',
    '.vz-block li::marker{color:var(--ac);font-weight:700}',
    '.vz-block.vz-quiz{--ac:var(--vz-warm);background:var(--vz-card-quiz);border-color:var(--vz-line-2)}',
    '.vz-block.vz-quiz .vz-cicon{background:var(--vz-chip);color:var(--vz-warm)}',
    // ---- 页脚 ----
    '.vz-foot{margin-top:14px;border-top:1px solid var(--vz-line);padding-top:11px;display:flex;'
      + 'gap:12px;flex-wrap:wrap;align-items:center;justify-content:space-between}',
    '.vz-foot .vz-foot-note{font-size:11.5px;color:var(--vz-dim)}',
    '.vz-fbadge{font:700 10px var(--vz-font-mono);letter-spacing:.1em;color:var(--vz-ok);'
      + 'border:1px solid var(--vz-line-2);background:var(--vz-chip);padding:3px 10px;border-radius:999px}',
    // ---- 响应式 ----
    '@media(max-width:760px){.vz-main{grid-template-columns:1fr!important}.vz-side,.vz-layout-focus .vz-side,.vz-layout-stack .vz-side{display:flex!important}}',
    '@media(max-width:640px){#vzCanvas{height:300px!important}.vz-figure{grid-template-columns:1fr}.vz-wrap{padding:11px 11px 20px}.vz-head h1{font-size:18px}.vz-specs{gap:4px}.vz-pcap:nth-child(n+5){display:none}.vz-readout.is-primary{grid-column:1/-1}}',
    // 用户要求减少动效时：关掉光斑漂移与入场动画（截图/静态阅读也更稳）。
    '@media (prefers-reduced-motion: reduce){.vz-bg i,.vz-head,.vz-main,.vz-refs,.vz-figure{animation:none!important}}'
  ].join('\n');
}

// 实验台：FIG 角标 + 提示 + 按钮；画布带四角取景标（纯装饰，pointer-events:none）。
function _vizSpecStageHtml(spec, tpl, inv) {
  const stageClass = spec.template === 'oscillator' ? ' vz-stage-osc'
    : (spec.template === 'vector' ? ' vz-stage-vec'
      : (spec.template === 'mechanism' ? ' vz-stage-mech' : ' vz-stage-line'));
  const corners = '<span class="vz-corner tl"></span><span class="vz-corner tr"></span>'
    + '<span class="vz-corner bl"></span><span class="vz-corner br"></span>';
  const claim = _vizSpecClaimHtml(spec, inv);
  if (spec.template === 'oscillator' || spec.template === 'mechanism') {
    const hint = spec.template === 'oscillator' ? VIZ_UI_WORDS.oscHint : VIZ_UI_WORDS.mechHint;
    return '<section class="vz-stage vz-chartbox' + stageClass + '">'
      + '<div class="vz-chart-toolbar"><span class="vz-fig">FIG. 01</span>'
      + '<span class="vz-hint">' + hint + '</span>'
      + '<span class="vz-toolbar-actions"><button type="button" class="vz-btn" id="vzPlay">' + VIZ_UI_WORDS.play + '</button>'
      + '<button type="button" class="vz-btn" id="vzReset">' + VIZ_UI_WORDS.replay + '</button></span></div>'
      + claim
      + '<div class="vz-canvas-wrap"><canvas id="vzCanvas"></canvas>' + corners + '</div>'
      + _vizSpecLegendHtml() + '</section>';
  }
  return '<section class="vz-stage vz-chartbox' + stageClass + '">'
    + '<div class="vz-chart-toolbar"><span class="vz-fig">FIG. 01</span>'
    + '<span class="vz-hint">' + VIZ_UI_WORDS.panZoomHint + '</span>'
    + '<span class="vz-toolbar-actions"><button type="button" class="vz-btn" id="vzReset">' + VIZ_UI_WORDS.reset + '</button></span></div>'
    + claim
    + '<div class="vz-canvas-wrap"><canvas id="vzCanvas"></canvas><div id="vzTip" class="vz-tip"></div>'
    + corners + '</div>'
    + _vizSpecLegendHtml() + '</section>';
}

function _vizSpecSideHtml(spec, tpl) {
  return _vizSpecControlsHtml(spec, tpl) + _vizSpecReadoutsHtml(spec, tpl);
}

// 参考资料（公式/符号/术语）走整行栅格，不塞进右栏：split 布局下右栏会把画布下方撑出大片空白。
function _vizSpecRefsSectionHtml(spec) {
  const body = _vizSpecRefsHtml(spec);
  return body ? '<section class="vz-refs">' + body + '</section>' : '';
}

// 页头去开发味（P0 2026-12-14）：schema/模板版本角标撤掉，换成参数胶囊；
// 标题只给冒号后的关键词做渐变。副题只留模型中文名，「这次看什么」归结论条（P1）。
const _VIZ_SPEC_GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
  theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω'
};
const _VIZ_SPEC_SUBSCRIPT = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉'
};

function _vizSpecParamSymbol(id) {
  const s = String(id == null ? '' : id);
  const m = s.match(/^([A-Za-z]+)([0-9]*)$/);
  if (!m) return s;
  const base = m[1];
  const greek = _VIZ_SPEC_GREEK[base.toLowerCase()];
  const suffix = m[2].split('').map(function (d) { return _VIZ_SPEC_SUBSCRIPT[d] || d; }).join('');
  return (greek || base) + suffix;
}

function _vizSpecParamValue(p) {
  const n = Number(p && p.value);
  if (!isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1000 || (abs > 0 && abs < 0.001)) return n.toExponential(2);
  return String(_vizSpecRound(n, 3));
}

function _vizSpecParamCapsulesHtml(spec) {
  const list = (spec.parameters || []).filter(function (p) { return p && p.id; });
  return list.map(function (p) {
    return '<span class="vz-pcap"><em>' + _vizSpecEsc(_vizSpecParamSymbol(p.id)) + '</em>'
      + '<span class="vz-pcap-eq">=</span>'
      + '<b data-pcap="' + _vizSpecEsc(p.id) + '">' + _vizSpecEsc(_vizSpecParamValue(p)) + '</b>'
      + (p.unit ? '<i>' + _vizSpecEsc(p.unit) + '</i>' : '') + '</span>';
  }).join('');
}

function _vizSpecModelLabel(spec) {
  if (spec.template === 'oscillator') {
    return (spec.model && spec.model.kind === 'pendulum') ? '单摆' : '弹簧振子';
  }
  if (spec.template === 'mechanism') {
    const kind = spec.model && spec.model.kind;
    if (kind === 'slider-crank') return '曲柄滑块';
    if (kind === 'four-bar') return '四连杆';
    return '齿轮传动';
  }
  if (spec.template === 'vector') return '矢量';
  const ser = (spec.data && spec.data.series) || [];
  return ser.length > 1 ? ('函数曲线 ×' + ser.length) : '函数曲线';
}

function _vizSpecTitleHtml(title) {
  const s = String(title == null ? '' : title);
  let cut = -1;
  const full = s.indexOf('：');
  const half = s.indexOf(':');
  if (full >= 0) cut = full;
  if (half >= 0 && (cut < 0 || half < cut)) cut = half;
  if (cut <= 0 || cut >= s.length - 1) return _vizSpecEsc(s);
  return _vizSpecEsc(s.slice(0, cut + 1))
    + '<span class="vz-title-key">' + _vizSpecEsc(s.slice(cut + 1)) + '</span>';
}

function _vizSpecRenderPrepared(spec, check) {
  const tpl = VIZ_SPEC_TEMPLATES[spec.template] || { label: spec.template, defaultLayout: 'stack' };
  const layout = _vizSpecLayoutOf(spec);
  const attrs = _vizSpecThemeAttrsSafe();
  const title = _vizSpecEsc(spec.title);
  const json = _vizSpecJsonForScript(spec);
  const fieldMapJson = _vizSpecJsonForScript(vizSpecFieldMap(spec));
  const words = _vizSpecJsonForScript(
    (typeof VIZ_UI_WORDS === 'object' && VIZ_UI_WORDS) ? VIZ_UI_WORDS : {}
  );
  let invariance = { readouts: [], claims: [] };
  try { invariance = _vizSpecInvariance(spec); } catch (e) {}
  const invJson = _vizSpecJsonForScript(invariance);
  const runtime = spec.template === 'oscillator' ? String(_vizSpecOscRuntime)
    : (spec.template === 'vector' ? String(_vizSpecVectorRuntime)
      : (spec.template === 'mechanism' ? String(_vizSpecMechanismRuntime) : String(_vizSpecRuntime)));
  const evaluator = String(_vizSpecEvalExpr);
  const tplVersion = VIZ_SPEC_TEMPLATE_VERSIONS[spec.template] || 1;
  const sideHtml = _vizSpecSideHtml(spec, tpl);
  return '<!DOCTYPE html>\n<html lang="zh-CN" data-theme="' + attrs.theme + '" data-vz-skin="' + attrs.skin + '">\n<head>\n'
    + '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + title + '</title>\n<style>\n'
    + _vizSpecThemeCssSafe() + '\n' + _vizSpecBaseCss() + '\n'
    + '</style>\n</head>\n<body data-vz-spec-version="' + VIZ_SPEC_SCHEMA_VERSION +
      '" data-vz-template-version="' + tplVersion + '">\n'
    // 背景层：极光光斑 + 图纸网格。纯装饰、固定在内容之下，不参与交互。
    + '<div class="vz-bg" aria-hidden="true"><i class="a1"></i><i class="a2"></i><i class="a3"></i><span class="vz-grid"></span></div>'
    + '<div class="vz-wrap vz-layout-' + layout + ' vz-tpl-' + _vizSpecEsc(spec.template) + (sideHtml ? '' : ' vz-solo') + '">'
    + '<header class="vz-head"><div class="vz-head-top"><div class="vz-head-main">'
    + '<div class="vz-eyebrow">INTERACTIVE · ' + _vizSpecEsc(tpl.label) + '</div>'
    + '<h1 data-vz-field="title">' + _vizSpecTitleHtml(spec.title) + '</h1>'
    + '<p class="vz-sub"><span class="vz-sub-model">' + _vizSpecEsc(_vizSpecModelLabel(spec)) + '</span></p></div>'
    + '<div class="vz-specs">' + _vizSpecParamCapsulesHtml(spec) + '</div></div>'
    + _vizSpecRepairNoteHtml(check && check.changes) + '</header>'
    + '<div class="vz-main">' + _vizSpecStageHtml(spec, tpl, invariance)
    + (sideHtml ? '<aside class="vz-side">' + sideHtml + '</aside>' : '')
    + '</div>'
    + _vizSpecRefsSectionHtml(spec)
    + _vizSpecFigureHtml(spec)
    + _vizSpecSelfCheckHtml(check && check.warnings)
    + '<footer class="vz-foot"><span class="vz-foot-note">公式与读数随参数实时计算</span>'
    + '<span class="vz-fbadge">SELF-CONTAINED · 本页自包含</span></footer>'
    + '</div>\n'
    + '<script type="application/json" id="vzSpecSource">' + json + '</script>\n'
    + '<script type="application/json" id="vzFieldMap">' + fieldMapJson + '</script>\n'
    + '<script>(function(){\n'
    + 'var SPEC=' + json + ';\n'
    + 'var VZ_WORDS=' + words + ';\n'
    + 'var VZ_INV=' + invJson + ';\n'
    + 'var evalExpr=' + evaluator + ';\n'
    + '(' + runtime + ')();\n'
    // 滑块进度着色：模板运行时动态建控件，这里统一补 --p（事件委托 + 首次 + 重建后重涂）。
    + 'function paintRange(el){if(!el||el.type!=="range")return;'
    + 'var mn=Number(el.min),mx=Number(el.max);var span=mx-mn;'
    + 'el.style.setProperty("--p",(span>0?((Number(el.value)-mn)/span*100):0)+"%");}\n'
    // 页头参数胶囊跟随滑块：data-vz-field="parameters.<id>.value" → [data-pcap="<id>"]。
    + 'function paintPcap(el){try{var f=el&&el.getAttribute?el.getAttribute("data-vz-field"):"";'
    + 'if(!f||f.indexOf("parameters.")!==0||f.slice(-6)!==".value")return;'
    + 'var id=f.slice(11,f.length-6);var b=document.querySelector(\'[data-pcap="\'+id+\'"]\');'
    + 'if(!b)return;var v=Number(el.value);if(!isFinite(v))return;'
    + 'var a=Math.abs(v);b.textContent=(a>=1000||(a>0&&a<0.001))?v.toExponential(2):String(Math.round(v*1000)/1000);'
    + '}catch(e){}}\n'
    + 'function paintAll(){var rs=document.querySelectorAll(".vz-control input[type=range]");'
    + 'for(var i=0;i<rs.length;i++)paintRange(rs[i]);}\n'
    + 'document.addEventListener("input",function(e){paintRange(e&&e.target);paintPcap(e&&e.target);},true);\n'
    + 'paintAll();\n'
    + 'try{var ctl=document.getElementById("vzControls");'
    + 'if(ctl&&window.MutationObserver){new MutationObserver(paintAll).observe(ctl,{childList:true,subtree:true});}}catch(e){}\n'
    + '})();</script>\n</body>\n</html>';
}

function vizSpecRenderHtml(spec) {
  const check = vizSpecCheck(spec);
  if (!check.ok) return vizSpecRenderErrorHtml(check.errors.join('；'), JSON.stringify(spec));
  return _vizSpecRenderPrepared(check.spec, check);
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
    return { ok: false, html: vizSpecRenderErrorHtml(ex.error, ex.raw || text), errors: [ex.error] };
  }
  var check = vizSpecCheck(ex.spec);
  if (!check.ok) {
    return { ok: false, html: vizSpecRenderErrorHtml(check.errors.join('；'), ex.raw), errors: check.errors };
  }
  return {
    ok: true,
    html: _vizSpecRenderPrepared(check.spec, check),
    spec: check.spec,
    warnings: check.warnings,
    changes: check.changes
  };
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
  window.vizSpecDiagnoseReply = vizSpecDiagnoseReply;
  window.vizSpecRecordFailure = vizSpecRecordFailure;
  window.vizSpecUpdateRecord = vizSpecUpdateRecord;
  window.vizSpecListErrors = vizSpecListErrors;
  window.vizSpecClearErrors = vizSpecClearErrors;
  window.vizSpecErrorReportText = vizSpecErrorReportText;
  window.vizSpecRenderHtml = vizSpecRenderHtml;
  window.vizSpecCardHtml = vizSpecCardHtml;
  window.vizSpecCheck = vizSpecCheck;
  window.vizSpecRepair = vizSpecRepair;
  window.vizSpecConsistency = vizSpecConsistency;
  window.vizSpecFieldMap = vizSpecFieldMap;
  window.vizSpecFieldMapFor = vizSpecFieldMapFor;
  window.vizSpecCardMetaFor = vizSpecCardMetaFor;
  window.vizSpecRegisterCard = vizSpecRegisterCard;
}
