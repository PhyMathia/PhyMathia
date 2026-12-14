#!/usr/bin/env node
// 交互可视化内容单黄金样例回归（2026-12-13，模板化第 3 步）
//
//   node scripts/viz_spec_golden.mjs --record   写基线到 baseline/viz-spec/
//   node scripts/viz_spec_golden.mjs --check    与基线逐张比对（差异退出码 1）
//
// 口径：
// - 样例住在 scripts/viz_spec_golden/：3 个黄金样例（line-damped / line-pressure /
//   vector-decompose）＋ 每个模板 3 个例子，共 12 张（P2 2026-12-14 加机构 3 张）；
// - 每张图拍三套主题：dark+aurora / light+aurora / dark+blueprint；
// - 图片按 1000px 宽、deviceScaleFactor 1、JPEG 82 出图，fullPage 拍整张卡片；
// - 打开 prefers-reduced-motion：oscillator 不自动播放，截图停在 t=0，结果确定；
// - 公式用本地 vendor KaTeX 渲染（临时静态服务器提供 /vendor/），与真实卡片一致；
// - 比对在浏览器里解码两张 JPEG 后逐像素算差异比例；阈值 0.2%，避免重新压缩噪声；
// - 手机宽度另外检查：390px 下 scrollWidth 不得溢出。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { resolveChromiumExecutable } from './lib/chromium.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_DIR = path.join(ROOT, 'scripts/viz_spec_golden');
const BASELINE_DIR = path.join(ROOT, 'baseline/viz-spec');
const CACHE_DIR = path.join(ROOT, '.cache/viz-spec-current');
const MANIFEST = path.join(BASELINE_DIR, 'manifest.json');
const VIEWPORT = { width: 1000, height: 900 };
const MOBILE = { width: 390, height: 844 };
const JPEG_QUALITY = 82;
const DIFF_RATIO_WARN = 0.002;

const THEMES = [
  { id: 'dark-aurora', theme: 'dark', skin: 'aurora' },
  { id: 'light-aurora', theme: 'light', skin: 'aurora' },
  { id: 'dark-blueprint', theme: 'dark', skin: 'blueprint' },
];

const SAMPLES = [
  { name: 'line-gaussian', template: 'line', golden: false },
  { name: 'line-damped', template: 'line', golden: true },
  { name: 'line-pressure', template: 'line', golden: true },
  { name: 'vector-decompose', template: 'vector', golden: true },
  { name: 'vector-compose', template: 'vector', golden: false },
  { name: 'vector-field', template: 'vector', golden: false },
  { name: 'oscillator-spring', template: 'oscillator', golden: false },
  { name: 'oscillator-pendulum', template: 'oscillator', golden: false },
  { name: 'oscillator-damped', template: 'oscillator', golden: false },
  { name: 'mechanism-gears', template: 'mechanism', golden: false },
  { name: 'mechanism-slider-crank', template: 'mechanism', golden: false },
  { name: 'mechanism-four-bar', template: 'mechanism', golden: false },
];

const MODE = process.argv.includes('--record') ? 'record'
  : process.argv.includes('--check') ? 'check' : null;

// ---------- 从源码装载渲染器（不跑整包 app.js，避免环境噪声） ----------
function loadRenderer() {
  const files = ['src/static/js/viz-theme.js', 'src/static/js/viz-labels.js', 'src/static/js/viz-spec.js'];
  const code = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n;\n');
  const storage = {};
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; },
    },
    document: {
      documentElement: { getAttribute: () => null },
    },
    window: {},
    setTimeout: () => 0,
    clearTimeout: () => 0,
    setInterval: () => 0,
    clearInterval: () => 0,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'viz-spec-golden-renderer.js' });
  return sandbox;
}

// ---------- 临时静态服务器：给本地 KaTeX 的 CSS/字体/脚本用 ----------
const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
function startStaticServer(root) {
  const server = http.createServer((req, res) => {
    let pathname = '/';
    try { pathname = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname); } catch (e) { /* 保持 / */ }
    const filePath = path.resolve(root, '.' + pathname);
    if (!filePath.startsWith(root + path.sep) && filePath !== root) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        base: 'http://127.0.0.1:' + addr.port + '/',
        stop: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// ---------- 页面准备：主题、公式、字体、canvas 重绘 ----------
async function preparePage(page, html, theme) {
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(({ theme, skin }) => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-vz-skin', skin);
    document.body.setAttribute('data-theme', theme);
    window.dispatchEvent(new Event('resize'));
  }, theme);
  // KaTeX 资源在临时静态服务器上；只渲染一次，重设主题不会再跑公式。
  if (await page.locator('script[src*="katex"]').count() === 0) {
    await page.addStyleTag({ url: page.__pmBase + 'vendor/katex/katex.min.css' });
    await page.addScriptTag({ url: page.__pmBase + 'vendor/katex/katex.min.js' });
    await page.addScriptTag({ url: page.__pmBase + 'vendor/katex/contrib/auto-render.min.js' });
    await page.evaluate(() => {
      if (typeof renderMathInElement === 'function') {
        renderMathInElement(document.body, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\[', right: '\\]', display: true },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      }
    });
  }
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : null));
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(180);
}

async function screenshot(page) {
  return await page.screenshot({ type: 'jpeg', quality: JPEG_QUALITY, fullPage: true });
}

// ---------- 浏览器内逐像素比对（不引第三方图像库） ----------
async function compareImages(page, baselineBuf, currentBuf) {
  return await page.evaluate(async ({ a, b }) => {
    function load(src) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      });
    }
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) {
      return { diff: 1, total: 1, ratio: 1, note: '尺寸不同 ' + ia.width + '×' + ia.height + ' vs ' + ib.width + '×' + ib.height };
    }
    const c = document.createElement('canvas');
    c.width = ia.width; c.height = ia.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(ia, 0, 0);
    const da = ctx.getImageData(0, 0, c.width, c.height).data;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(ib, 0, 0);
    const db = ctx.getImageData(0, 0, c.width, c.height).data;
    let diff = 0;
    const total = ia.width * ia.height;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) > 8 || Math.abs(da[i + 1] - db[i + 1]) > 8 || Math.abs(da[i + 2] - db[i + 2]) > 8) diff++;
    }
    return { diff: diff, total: total, ratio: total ? diff / total : 0, note: '' };
  }, {
    a: 'data:image/jpeg;base64,' + baselineBuf.toString('base64'),
    b: 'data:image/jpeg;base64,' + currentBuf.toString('base64'),
  });
}

function readSpec(name) {
  return JSON.parse(fs.readFileSync(path.join(SAMPLE_DIR, name + '.json'), 'utf8'));
}

function baselinePath(name, themeId) {
  return path.join(BASELINE_DIR, name + '.' + themeId + '.jpg');
}

async function main() {
  if (!MODE) {
    console.error('用法: node scripts/viz_spec_golden.mjs --record | --check');
    process.exit(2);
  }
  const renderer = loadRenderer();
  if (typeof renderer.vizSpecRenderHtml !== 'function') throw new Error('viz-spec.js 没暴露 vizSpecRenderHtml');

  // 先校验 12 张单：格式/一致性不过就不进浏览器，错误指向具体字段。
  const failures = [];
  for (const sample of SAMPLES) {
    const spec = readSpec(sample.name);
    const check = renderer.vizSpecCheck(spec);
    if (!check.ok) failures.push(sample.name + '：' + check.errors.join('；'));
    if (sample.template !== spec.template) failures.push(sample.name + '：模板登记为 ' + sample.template + '，单里是 ' + spec.template);
  }
  if (failures.length) {
    console.error('❌ 黄金样例校验失败：');
    failures.forEach((f) => console.error('  - ' + f));
    process.exit(1);
  }

  if (MODE === 'record') fs.mkdirSync(BASELINE_DIR, { recursive: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  if (MODE === 'check') {
    if (!fs.existsSync(MANIFEST)) {
      console.error('缺少基线清单 ' + path.relative(ROOT, MANIFEST) + '；先跑 --record');
      process.exit(2);
    }
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    if (JSON.stringify(manifest.themes) !== JSON.stringify(THEMES) ||
        JSON.stringify(manifest.samples) !== JSON.stringify(SAMPLES)) {
      console.error('基线清单与脚本里的样例/主题表不一致；请重跑 --record');
      process.exit(2);
    }
  }

  const staticServer = await startStaticServer(path.join(ROOT, 'src/static'));
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'dark',
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const diffPage = await context.newPage();
  page.__pmBase = staticServer.base;
  let recorded = 0;
  let mismatches = 0;
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));

  try {
    for (const sample of SAMPLES) {
      const spec = readSpec(sample.name);
      const html = renderer.vizSpecRenderHtml(spec);
      for (const anchor of ['id="vzSpecSource"', 'id="vzFieldMap"', 'data-vz-template-version', '<canvas id="vzCanvas"']) {
        if (!html.includes(anchor)) throw new Error(sample.name + ' 渲染缺 ' + anchor);
      }
      for (const theme of THEMES) {
        await preparePage(page, html, theme);
        if (theme === THEMES[0]) {
          const dom = await page.evaluate(() => {
            const fields = Array.from(document.querySelectorAll('[data-vz-field]'))
              .map((el) => el.getAttribute('data-vz-field'));
            let map = [];
            try {
              const node = document.getElementById('vzFieldMap');
              map = node ? JSON.parse(node.textContent || '[]') : [];
            } catch (e) { map = []; }
            return { fields: fields, map: Array.isArray(map) ? map.length : 0 };
          });
          if (!dom.fields.includes('title')) {
            console.error('❌ ' + sample.name + '：DOM 缺 data-vz-field=title');
            mismatches++;
          }
          if (!dom.fields.length || !dom.map) {
            console.error('❌ ' + sample.name + '：字段映射为空（fields=' + dom.fields.length + ', map=' + dom.map + '）');
            mismatches++;
          }
        }
        const current = await screenshot(page);
        const target = baselinePath(sample.name, theme.id);
        if (MODE === 'record') {
          fs.writeFileSync(target, current);
          recorded++;
          continue;
        }
        if (!fs.existsSync(target)) {
          console.error('❌ 缺基线图：' + path.relative(ROOT, target));
          mismatches++;
          continue;
        }
        const baseline = fs.readFileSync(target);
        const d = await compareImages(diffPage, baseline, current);
        if (d.ratio > DIFF_RATIO_WARN) {
          const out = path.join(CACHE_DIR, sample.name + '.' + theme.id + '.jpg');
          fs.writeFileSync(out, current);
          console.error('❌ ' + sample.name + ' / ' + theme.id + '：差异 ' + (d.ratio * 100).toFixed(3) + '%' +
            (d.note ? '（' + d.note + '）' : '') + '，本次图见 ' + path.relative(ROOT, out));
          mismatches++;
        }
      }
      // 标准模型校验桥：真实浏览器里点播放后 sample() 必须给出有限能量；
      // 阻尼单（oscillator-damped）必须返回 null，避免把能量耗散误判成守恒漂移。
      if (sample.template === 'oscillator') {
        await page.setViewportSize(VIEWPORT);
        await preparePage(page, html, THEMES[0]);
        const probe = await page.evaluate(async () => {
          const v = window.__PHYMATHIA_VIZ__;
          if (!v) return { ok: false, reason: '没挂 __PHYMATHIA_VIZ__' };
          const play = document.getElementById('vzPlay');
          if (play) play.click();
          await new Promise((r) => setTimeout(r, 450));
          let sampleValue = null;
          try { sampleValue = v.sample(); } catch (e) { sampleValue = { error: String(e && e.message || e) }; }
          return { ok: true, model: v.model, params: v.params, sample: sampleValue };
        });
        if (!probe.ok) {
          console.error('❌ ' + sample.name + '：' + probe.reason);
          mismatches++;
        } else {
          const expectModel = spec.model && spec.model.kind === 'pendulum' ? 'pendulum' : 'spring-mass';
          if (probe.model !== expectModel) {
            console.error('❌ ' + sample.name + '：校验桥 model=' + probe.model + '，应为 ' + expectModel);
            mismatches++;
          }
          const damped = sample.name === 'oscillator-damped';
          if (damped) {
            if (probe.sample) {
              console.error('❌ ' + sample.name + '：阻尼单不应返回采样（能量不守恒）');
              mismatches++;
            }
          } else if (!probe.sample || !isFinite(probe.sample.t) ||
              !probe.sample.energy || !isFinite(probe.sample.energy.kinetic) || !isFinite(probe.sample.energy.potential)) {
            console.error('❌ ' + sample.name + '：校验桥 sample() 不是有限能量');
            mismatches++;
          }
        }
      }
      // 手机宽度：同一张单在 390px 下不得横向溢出（不拍基线，只做硬检查）。
      await page.setViewportSize(MOBILE);
      await preparePage(page, html, THEMES[0]);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      if (overflow.scrollWidth > overflow.innerWidth + 1) {
        console.error('❌ ' + sample.name + '：390px 下横向溢出（' + overflow.scrollWidth + ' > ' + overflow.innerWidth + '）');
        mismatches++;
      }
      await page.setViewportSize(VIEWPORT);
    }

    if (pageErrors.length) {
      console.error('❌ 页面运行错误：');
      pageErrors.forEach((e) => console.error('  - ' + e));
      mismatches += pageErrors.length;
    }

    if (MODE === 'record') {
      fs.writeFileSync(MANIFEST, JSON.stringify({ version: 1, viewport: VIEWPORT, themes: THEMES, samples: SAMPLES }, null, 2) + '\n');
      console.log('✓ 已记录 ' + recorded + ' 张基线图（' + path.relative(ROOT, BASELINE_DIR) + '/）');
    } else if (mismatches) {
      console.error('❌ 黄金样例回归失败：' + mismatches + ' 处');
      process.exit(1);
    } else {
      console.log('✓ 黄金样例回归通过：' + (SAMPLES.length * THEMES.length) + ' 张截图 + ' + SAMPLES.length + ' 个手机宽度');
    }
  } finally {
    await browser.close();
    await staticServer.stop();
  }
}

await main();
