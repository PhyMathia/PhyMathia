// ===== 渲染态编辑 v2 · 私有块哨兵层（P2，2026-12-08）=====
// 上游计划：docs/archive/节点编辑接入Muya-总体计划-2026-12-08.md §4-P2；P0 实测见
// docs/P0-探针记录-2026-12-08.md。目标：把 Muya 看不懂、也不能让它碰的块先换成
// 纯文本哨兵，编辑完再逐字节换回原文。纯函数、零 DOM 依赖，可直接在 Node 沙箱里跑。
//
// 哨兵形态：\u0000PHY<n>\u0000。选 NUL 包夹的原因（P0 已验）：
//   ① Muya 的 inline/块级规则都不命中，行内、列表项内、引用内、代码围栏内原样穿过；
//   ② 用户手打不出 NUL，正常内容不会和哨兵撞车；万一存量内容里真有，本文件把它
//      也当普通块保护起来（见 nodeFsSentinelize 的 literal 候选）。
//
// 扫描优先级（P0 修正过的口径，别按直觉改）：
//   ① 代码围栏先圈地：围栏里的 `<formula>` 字样是代码，不许哨兵化；
//   ② 私有块：<formula>…</formula>、<viz>…</viz>、```mermaid 围栏；
//   ③ GFM 管道表：P0 实测 Muya 会按最宽单元格重排整表（11/30 命中，内容不变但
//      整表字节全变），所以表格也整体进哨兵，不再交给 Muya；
//   ④ 普通代码围栏、普通散文留在 Muya 里编辑。
// 代码块本身不哨兵化（P0：``` 围栏内容逐字节保留，只有 ~~~→``` 一种语义等价归一）。
//
// 还原口径（调用方必须遵守）：哨兵全部出现、各一次、顺序不变才 ok；任何丢失/重复/
// 乱序/未知序号都 ok:false，调用方应回滚而不是把半截内容写回节点。
// 映射表只在内存，块原文用 String.slice 保存，绝不重新序列化。

const NODE_FS_SENTINEL_RE = /\u0000PHY(\d+)\u0000/g;
// 行首最多 3 个空格的围栏才是 CommonMark 围栏；4 空格是缩进代码块，不在本层处理。
const NODE_FS_SENTINEL_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const NODE_FS_SENTINEL_FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const NODE_FS_SENTINEL_TAG_SPECS = [
  { kind: 'formula', re: /<formula(?=[\s>])[^>]*>[\s\S]*?<\/formula>/gi },
  { kind: 'viz', re: /<viz(?=[\s>])[^>]*>[\s\S]*?<\/viz>/gi },
];

function _nodeFsSentinelLines(text) {
  const lines = [];
  const n = text.length;
  let pos = 0;
  while (pos <= n) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = n;
    lines.push({ start: pos, end: nl, text: text.slice(pos, nl) });
    if (nl >= n) break;
    pos = nl + 1;
  }
  return lines;
}

// 行文本去掉行尾 \r（只用于识别，块原文仍按原区间 slice，CRLF 不会被改）
function _nodeFsSentinelLineBody(line) {
  return String(line && line.text != null ? line.text : '').replace(/\r$/, '');
}

function _nodeFsSentinelOverlaps(start, end, ranges) {
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (start < r.end && end > r.start) return true;
  }
  return false;
}

function _nodeFsSentinelInside(pos, ranges) {
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (pos >= r.start && pos < r.end) return true;
  }
  return false;
}

// 围栏先圈地：普通围栏与 mermaid 围栏都收进来；mermaid 整体是私有块，普通围栏只提供
// 保护区间（里面的 <formula>/表格字样不参与后面的扫描）。
function _nodeFsSentinelFences(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const body = _nodeFsSentinelLineBody(lines[i]);
    const open = NODE_FS_SENTINEL_FENCE_OPEN_RE.exec(body);
    if (!open) continue;
    const mark = open[1];
    const info = open[2] || '';
    const ch = mark.charAt(0);
    // CommonMark：反引号围栏的 info string 里不许再出现反引号，否则不是围栏
    if (ch === '`' && info.indexOf('`') >= 0) continue;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const cm = NODE_FS_SENTINEL_FENCE_CLOSE_RE.exec(_nodeFsSentinelLineBody(lines[j]));
      if (cm && cm[1].charAt(0) === ch && cm[1].length >= mark.length) { close = j; break; }
    }
    // 未闭合围栏：按 CommonMark 吃到文末（宁可多保护，不让半截围栏里的字样被哨兵化）
    const last = close >= 0 ? close : lines.length - 1;
    out.push({
      kind: /^[ \t]*mermaid\b/i.test(info) ? 'mermaid' : 'code',
      start: lines[i].start,
      end: lines[last].end,
      firstLine: i,
      lastLine: last,
    });
    i = last;
  }
  return out;
}

function _nodeFsSentinelHasPipe(line) {
  let esc = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '|') return true;
  }
  return false;
}

// 按未转义管道切单元格；前后边框管道不产生空单元格
function _nodeFsSentinelTableCells(line) {
  let t = String(line == null ? '' : line).trim();
  if (t.charAt(0) === '|') t = t.slice(1);
  if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1);
  const cells = [];
  let cur = '';
  let esc = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t.charAt(i);
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\') { cur += ch; esc = true; continue; }
    if (ch === '|') { cells.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells;
}

function _nodeFsSentinelIsDelimiterRow(line) {
  const t = String(line == null ? '' : line).trim();
  if (!t || t.indexOf('-') < 0) return false;
  if (/[^|:\-\s]/.test(t)) return false;
  const cells = _nodeFsSentinelTableCells(t);
  if (!cells.length) return false;
  for (let i = 0; i < cells.length; i++) {
    if (!/^:?-+:?$/.test(cells[i].trim())) return false;
  }
  return true;
}

function _nodeFsSentinelIsTableHeader(line) {
  const t = String(line == null ? '' : line).trim();
  if (!t || !_nodeFsSentinelHasPipe(t)) return false;
  // 至少一个真正的表头字符，别把全由管道/空格/横线组成的分隔行误认成表头
  if (!/[^\s|:\-]/.test(t)) return false;
  if (/^ {4,}/.test(String(line))) return false;         // 4 空格缩进＝缩进代码块
  if (/^>/.test(t)) return false;                        // 引用块里的表本轮不接管
  if (/^(#{1,6}\s|`{3,}|~{3,})/.test(t)) return false;   // 标题/围栏不是表头
  if (/^([-+*]|\d{1,9}[.)])(\s|$)/.test(t)) return false; // 列表项不是表头
  return true;
}

// GFM 管道表：表头行 + 分隔行（---/:= 组成），后面连续的含管道非空行都算表格。
// 必须要求分隔行，避免把散文中偶然出现的 `a | b` 误判成表；表头与分隔行的单元格数
// 不一致也不认（Muya 自己也不会把它当表）。
function _nodeFsSentinelTables(lines, fences) {
  const out = [];
  const inFence = (line) => _nodeFsSentinelOverlaps(line.start, line.end, fences);
  for (let i = 0; i < lines.length - 1; i++) {
    if (inFence(lines[i])) continue;
    const header = _nodeFsSentinelLineBody(lines[i]);
    if (!_nodeFsSentinelIsTableHeader(header)) continue;
    if (inFence(lines[i + 1])) continue;
    const delim = _nodeFsSentinelLineBody(lines[i + 1]);
    if (!_nodeFsSentinelIsDelimiterRow(delim)) continue;
    if (_nodeFsSentinelTableCells(header).length !== _nodeFsSentinelTableCells(delim).length) continue;
    let last = i + 1;
    for (let j = i + 2; j < lines.length; j++) {
      if (inFence(lines[j])) break;
      const body = _nodeFsSentinelLineBody(lines[j]);
      if (!body.trim() || !_nodeFsSentinelHasPipe(body)) break;
      if (NODE_FS_SENTINEL_FENCE_OPEN_RE.test(body)) break;
      last = j;
    }
    out.push({ kind: 'table', start: lines[i].start, end: lines[last].end });
    i = last;
  }
  return out;
}

function _nodeFsSentinelTags(text, fences) {
  const out = [];
  for (let s = 0; s < NODE_FS_SENTINEL_TAG_SPECS.length; s++) {
    const spec = NODE_FS_SENTINEL_TAG_SPECS[s];
    spec.re.lastIndex = 0;
    let m;
    while ((m = spec.re.exec(text)) !== null) {
      if (!m[0]) { spec.re.lastIndex++; continue; }
      const start = m.index;
      const end = start + m[0].length;
      // 判定看「开标签与闭标签各自是否在围栏里」，不是整段 overlap：viz 的正文里
      // 本来就常带 ```html 代码块（P2 实测 12/12），整段 overlap 会把整个 viz 漏掉。
      // 开标签在围栏里（代码示例中的 <formula> 字样）或闭标签落进围栏（跨了围栏边界
      // 的畸形写法）都不碰。
      const closeAt = start + m[0].lastIndexOf('</');
      if (_nodeFsSentinelInside(start, fences) || _nodeFsSentinelInside(closeAt, fences)) continue;
      out.push({ kind: spec.kind, start, end });
    }
  }
  return out;
}

// 没闭合的 <formula>/<viz>（生成中断被截断的存量内容，2026-12-08 实测 2 条）：
// 从开标签一路保护到文末。不这样做的话 Muya 会把半截标签当 inline HTML 重排，
// 而哨兵层又没有任何块能证明这段没被改过。保护范围宁大勿小——语义上它已经不是一个
// 能正常编辑的块，但至少用户还能改它前面的正文。
function _nodeFsSentinelUnclosedTags(text, fences, tags) {
  const out = [];
  for (let s = 0; s < NODE_FS_SENTINEL_TAG_SPECS.length; s++) {
    const spec = NODE_FS_SENTINEL_TAG_SPECS[s];
    const openRe = new RegExp('<(' + spec.kind + ')(?=[\\s>])[^>]*>', 'gi');
    let m;
    while ((m = openRe.exec(text)) !== null) {
      const start = m.index;
      if (_nodeFsSentinelInside(start, fences)) continue;
      if (_nodeFsSentinelInside(start, tags)) continue; // 已配对的块（含它自己的开标签）
      out.push({ kind: spec.kind + '-unclosed', start, end: text.length });
    }
  }
  return out;
}

// 存量内容里若已有哨兵样字符串，必须一并包成块：否则 restore 会把用户原文里的
// \u0000PHY9\u0000 当成自己的哨兵换掉（P2 验收第 3 例）。这些候选不按围栏过滤，
// 因为普通代码围栏里的同形字符串同样会被 restore 扫描到；包成哨兵后 Muya 原样保留，
// 还原时再换回那个字面串。
function _nodeFsSentinelLiterals(text) {
  const out = [];
  NODE_FS_SENTINEL_RE.lastIndex = 0;
  let m;
  while ((m = NODE_FS_SENTINEL_RE.exec(text)) !== null) {
    if (!m[0]) { NODE_FS_SENTINEL_RE.lastIndex++; continue; }
    out.push({ kind: 'literal', start: m.index, end: m.index + m[0].length });
  }
  NODE_FS_SENTINEL_RE.lastIndex = 0;
  return out;
}

function _nodeFsSentinelToken(i) {
  return '\u0000PHY' + i + '\u0000';
}

// 入口：原文 → { text, map, ok }。map 每项 { kind, src, start, end }，src 是逐字节原文。
// ok 目前恒 true（本层没有会失败的输入）；保留字段给 P3 的开关与降级判断。
function nodeFsSentinelize(src) {
  const text = String(src == null ? '' : src);
  if (!text) return { text: '', map: [], ok: true };
  const lines = _nodeFsSentinelLines(text);
  const fences = _nodeFsSentinelFences(lines);

  const hits = [];
  for (let i = 0; i < fences.length; i++) {
    if (fences[i].kind === 'mermaid') hits.push({ kind: 'mermaid', start: fences[i].start, end: fences[i].end });
  }
  const tags = _nodeFsSentinelTags(text, fences);
  for (let i = 0; i < tags.length; i++) hits.push(tags[i]);
  const unclosed = _nodeFsSentinelUnclosedTags(text, fences, tags);
  for (let i = 0; i < unclosed.length; i++) hits.push(unclosed[i]);
  const tables = _nodeFsSentinelTables(lines, fences);
  for (let i = 0; i < tables.length; i++) hits.push(tables[i]);
  const literals = _nodeFsSentinelLiterals(text);
  for (let i = 0; i < literals.length; i++) hits.push(literals[i]);

  // 同起点取更长者（容器优先）；再按位置顺序收不重叠的块。这样表格里的公式、
  // 公式里的哨兵样字面串都不会被拆成两块。
  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const map = [];
  let out = '';
  let cursor = 0;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.start < cursor) continue;
    out += text.slice(cursor, h.start) + _nodeFsSentinelToken(map.length);
    map.push({ kind: h.kind, src: text.slice(h.start, h.end), start: h.start, end: h.end });
    cursor = h.end;
  }
  out += text.slice(cursor);
  return { text: out, map, ok: true };
}

// 出口：Muya 文本 + 映射表 → { src, ok, reason }。
// 判定顺序＝未知 → 丢失 → 重复 → 顺序；任何一条命中都返回 ok:false（src 是尽力而为的
// 部分还原，调用方不得在 ok:false 时写回）。
function nodeFsRestore(text, map) {
  const blocks = Array.isArray(map) ? map : [];
  const input = String(text == null ? '' : text);
  const seen = [];
  let bad = '';
  const src = input.replace(NODE_FS_SENTINEL_RE, (m0, idxStr) => {
    const i = Number(idxStr);
    if (!Number.isInteger(i) || i < 0 || i >= blocks.length) {
      bad = bad || ('未知哨兵 ' + m0);
      return m0;
    }
    const b = blocks[i];
    if (!b || typeof b.src !== 'string') {
      bad = bad || ('哨兵 ' + m0 + ' 缺原文');
      return '';
    }
    seen.push(i);
    return b.src;
  });
  NODE_FS_SENTINEL_RE.lastIndex = 0;
  if (bad) return { src, ok: false, reason: bad };

  const missing = [];
  for (let i = 0; i < blocks.length; i++) {
    if (seen.indexOf(i) < 0) missing.push(i);
  }
  if (missing.length) return { src, ok: false, reason: '哨兵丢失：' + missing.join(',') };

  const dup = [];
  for (let i = 0; i < seen.length; i++) {
    if (seen.indexOf(seen[i]) !== i && dup.indexOf(seen[i]) < 0) dup.push(seen[i]);
  }
  if (dup.length) return { src, ok: false, reason: '哨兵重复：' + dup.join(',') };

  for (let i = 0; i < seen.length; i++) {
    if (seen[i] !== i) return { src, ok: false, reason: '哨兵顺序变了' };
  }
  return { src, ok: true, reason: '' };
}
