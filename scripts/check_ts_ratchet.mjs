#!/usr/bin/env node
/**
 * P1 前端 @ts-check 类型棘轮（只许增、不许退）。
 *
 * 三条规则：
 *   1. ts_ratchet_baseline.json 中 checked 列表里的文件，首行必须保留 // @ts-check；
 *   2. src/static/js/ 下任何不在 legacy 豁免清单中的新 .js 文件，必须首行带 // @ts-check；
 *   3. 当 legacy 清单里的文件点亮 // @ts-check 后，提示运行 --update 将其晋升到 checked。
 *
 * 用法：
 *   node scripts/check_ts_ratchet.mjs           校验棘轮（零依赖，可随时在 CI/本地跑）
 *   node scripts/check_ts_ratchet.mjs --update  将已点亮 // @ts-check 的文件晋升进 checked 并更新基线
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIR = path.join(ROOT, 'src', 'static', 'js');
const BASELINE_PATH = path.join(ROOT, 'scripts', 'ts_ratchet_baseline.json');

function hasTsCheck(filePath) {
  const head = fs.readFileSync(filePath, 'utf8').slice(0, 256);
  const firstLine = head.split(/\r?\n/, 1)[0] || '';
  return /^\s*\/\/\s*@ts-check\b/.test(firstLine);
}

const onDisk = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).sort();
const checkedOnDisk = onDisk.filter((f) => hasTsCheck(path.join(JS_DIR, f)));
const uncheckedOnDisk = onDisk.filter((f) => !hasTsCheck(path.join(JS_DIR, f)));

if (process.argv.includes('--update')) {
  const prev = fs.existsSync(BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    : { checked: [], legacy: [] };
  const dropped = (prev.checked || []).filter(
    (f) => onDisk.includes(f) && !checkedOnDisk.includes(f),
  );
  if (dropped.length) {
    console.error(`[ts-ratchet] 拒绝 --update：以下已点亮文件被移除了 // @ts-check：${dropped.join(', ')}`);
    process.exit(1);
  }
  const next = {
    checked: checkedOnDisk,
    legacy: uncheckedOnDisk,
  };
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log(`[ts-ratchet] 基线已更新：checked=${next.checked.length}, legacy=${next.legacy.length}`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE_PATH)) {
  console.error('[ts-ratchet] 缺少 scripts/ts_ratchet_baseline.json，请先运行 --update');
  process.exit(2);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
const baselineChecked = new Set(baseline.checked || []);
const baselineLegacy = new Set(baseline.legacy || []);

const regressed = [];
const newUnchecked = [];
const promoted = [];

for (const f of baselineChecked) {
  if (!onDisk.includes(f)) continue; // 文件已删/重命名不视为回退
  if (!hasTsCheck(path.join(JS_DIR, f))) regressed.push(f);
}

for (const f of onDisk) {
  const ok = hasTsCheck(path.join(JS_DIR, f));
  if (!baselineChecked.has(f) && !baselineLegacy.has(f) && !ok) {
    newUnchecked.push(f);
  }
  if (baselineLegacy.has(f) && ok) {
    promoted.push(f);
  }
}

if (regressed.length || newUnchecked.length) {
  if (regressed.length) {
    console.error(`[ts-ratchet] ✗ 以下已点亮文件移除了首行 // @ts-check：${regressed.join(', ')}`);
  }
  if (newUnchecked.length) {
    console.error(`[ts-ratchet] ✗ 以下新增文件缺少首行 // @ts-check：${newUnchecked.join(', ')}`);
  }
  process.exit(1);
}

console.log(`✓ ts-ratchet 通过：checked=${checkedOnDisk.length}/${onDisk.length}（legacy=${uncheckedOnDisk.length}）`);
if (promoted.length) {
  console.log(`  提示：${promoted.join(', ')} 已点亮 // @ts-check，可运行 node scripts/check_ts_ratchet.mjs --update 锁定进度`);
}
