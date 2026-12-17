#!/usr/bin/env node
/**
 * innerHTML 定向安全扫描（静态审计工具，默认报告模式退出码 0）。
 *
 * 覆盖两类动态拼接（不只扫模板字符串 ${}，同时覆盖传统 '...' + expr 拼接）：
 *   1. innerHTML = / += 含模板插值 ${...}
 *   2. innerHTML = / += 含字符串拼接 + 标识符/属性调用
 *
 * 排除：
 *   - 同语句已调用 escapeHtml( 或 DOMPurify.sanitize( 或 _esc( / escHtml(
 *   - 纯静态字符串字面量赋值（如 el.innerHTML = '' 或 '&lt;span&gt;ok&lt;/span&gt;'）
 *
 * 用法：
 *   node scripts/check_innerhtml.mjs              打印分级报告（退出码 0）
 *   node scripts/check_innerhtml.mjs --json       输出 JSON（供工单/triage 使用）
 *   node scripts/check_innerhtml.mjs --max 120    棘轮模式：超限时退出码 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIR = path.join(ROOT, 'src', 'static', 'js');

// 高风险入口文件：涉及外部导入（.pmu / 配方包）、AI 输出渲染、可视化/预览交接
const HIGH_RISK_FILES = new Set([
  'render.js',
  'utopia.js',
  'utopia-import.js',
  'utopia-html.js',
  'graph-recipes.js',
  'graph-recipe-edit.js',
  'graph-recipe-pack.js',
  'viz-spec.js',
  'viz-phi.js',
  'viz-preview-phi.js',
  'chat.js',
  'chat-features.js',
  'graph-render.js',
  'graph-custom.js',
  'node-fs-edit.js',
  'node-fs-toolbar.js',
  'knowledge.js',
  'quiz-render.js',
]);

const SANITIZE_RE = /\b(?:escapeHtml|DOMPurify\.sanitize|_esc|escHtml|escapeAttr)\s*\(/;
const INNER_ASSIGN_RE = /\.innerHTML\s*\+?=\s*/g;

function extractStatement(src, startIdx) {
  let i = startIdx;
  let depthParen = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  const maxLen = Math.min(src.length, startIdx + 2000);

  for (; i < maxLen; i++) {
    const ch = src[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
      escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '(') { depthParen++; continue; }
    if (ch === ')') { if (depthParen > 0) depthParen--; continue; }
    if (ch === '[') { depthBracket++; continue; }
    if (ch === ']') { if (depthBracket > 0) depthBracket--; continue; }
    if (ch === ';' && depthParen === 0 && depthBracket === 0) {
      return src.slice(startIdx, i + 1);
    }
    if (ch === '\n' && depthParen === 0 && depthBracket === 0) {
      // 如果行尾不是运算符/逗号/反斜杠，则视为 ASI 结束
      const tail = src.slice(startIdx, i).trimEnd();
      if (tail && !/[+,?:(\\]$/.test(tail)) {
        return src.slice(startIdx, i);
      }
    }
  }
  return src.slice(startIdx, maxLen);
}

function lineNumberOf(src, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function classifyRhs(rhs) {
  const trimmed = rhs.trim().replace(/;$/, '').trim();
  // 纯静态字面量：'' / "..." / '...' / 无 ${} 的 `...`
  if (/^(['"])(?:\\.|(?!\1)[^\\])*\1$/.test(trimmed)) return null;
  if (/^`(?:\\.|[^`\\])*`$/.test(trimmed) && !trimmed.includes('${')) return null;

  const hasTemplateInterp = /`[\s\S]*?\$\{/.test(trimmed);
  // 字符串字面量与非常量表达式的 + 拼接
  const hasStringConcat = /(['"`])[\s\S]*?\1\s*\+|\+\s*(['"`])/.test(trimmed);
  // 纯变量赋值（如 el.innerHTML = html）
  const isBareVar = !hasTemplateInterp && !hasStringConcat;

  if (SANITIZE_RE.test(trimmed)) return null;

  if (hasTemplateInterp && hasStringConcat) return 'template+concat';
  if (hasTemplateInterp) return 'template';
  if (hasStringConcat) return 'concat';
  if (isBareVar) return 'var';
  return null;
}

const files = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).sort();
const findings = [];
let totalAssignments = 0;
let sanitizedCount = 0;

for (const file of files) {
  const src = fs.readFileSync(path.join(JS_DIR, file), 'utf8');
  INNER_ASSIGN_RE.lastIndex = 0;
  let m;
  while ((m = INNER_ASSIGN_RE.exec(src)) !== null) {
    // 跳过行注释里的示例
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const prefix = src.slice(lineStart, m.index).trimStart();
    if (prefix.startsWith('//') || prefix.startsWith('*')) continue;

    totalAssignments++;
    const rhs = extractStatement(src, m.index + m[0].length);
    if (SANITIZE_RE.test(rhs)) {
      sanitizedCount++;
      continue;
    }
    const kind = classifyRhs(rhs);
    if (!kind) continue;

    findings.push({
      file,
      line: lineNumberOf(src, m.index),
      tier: HIGH_RISK_FILES.has(file) ? 'high' : 'medium',
      kind,
      snippet: rhs.replace(/\s+/g, ' ').trim().slice(0, 120),
    });
  }
}

const dynamicFindings = findings.filter((f) => f.kind !== 'var');
const highDynamic = dynamicFindings.filter((f) => f.tier === 'high');
const medDynamic = dynamicFindings.filter((f) => f.tier === 'medium');
const bareVarFindings = findings.filter((f) => f.kind === 'var');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({
    totalAssignments,
    sanitizedCount,
    dynamicUnescaped: dynamicFindings.length,
    highRiskDynamic: highDynamic.length,
    mediumRiskDynamic: medDynamic.length,
    bareVarAssignments: bareVarFindings.length,
    findings: dynamicFindings,
  }, null, 2));
} else {
  const byFile = new Map();
  for (const f of dynamicFindings) {
    byFile.set(f.file, (byFile.get(f.file) || 0) + 1);
  }
  const topFiles = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
  const byKind = { template: 0, concat: 0, 'template+concat': 0 };
  for (const f of dynamicFindings) byKind[f.kind] = (byKind[f.kind] || 0) + 1;

  console.log('===== innerHTML 定向安全扫描 =====\n');
  console.log(`  总赋值点               ${totalAssignments}`);
  console.log(`  同语句已转义/消毒       ${sanitizedCount}`);
  console.log(`  未见同语句转义的动态拼接 ${dynamicFindings.length}（模板 \${}: ${byKind.template} / + 拼接: ${byKind.concat} / 混合: ${byKind['template+concat']}）`);
  console.log(`    ├─ 高风险入口文件     ${highDynamic.length}`);
  console.log(`    └─ 一般 UI 文件       ${medDynamic.length}`);
  console.log(`  纯变量/函数返回值赋值   ${bareVarFindings.length}（需人工追溯上游变量）`);
  console.log('\n按文件分布（动态拼接 Top 15）：');
  for (const [f, n] of topFiles) {
    const tag = HIGH_RISK_FILES.has(f) ? '[HIGH]' : '[MED] ';
    console.log(`  ${tag} ${f.padEnd(28)} ${n}`);
  }
  console.log('\n高风险入口样例（前 15 条，供人工 triage）：');
  for (const item of highDynamic.slice(0, 15)) {
    console.log(`  ${item.file}:${item.line} (${item.kind})  ${item.snippet}`);
  }
}

const maxIdx = process.argv.indexOf('--max');
if (maxIdx !== -1) {
  const limit = Number(process.argv[maxIdx + 1]);
  if (!Number.isFinite(limit)) {
    console.error('[check_innerhtml] --max 需要合法数字');
    process.exit(2);
  }
  if (dynamicFindings.length > limit) {
    console.error(`\n✗ 未转义动态 innerHTML 拼接 ${dynamicFindings.length} > 上限 ${limit}`);
    process.exit(1);
  }
  console.log(`\n✓ 动态 innerHTML 拼接 ${dynamicFindings.length} <= 上限 ${limit}`);
}
