#!/usr/bin/env node
// 可视化 iframe 划词助手真机回归（2026-12-16；销 backlog 619 + 618）。
//
// 覆盖：
//   ① 主应用可视化全屏整链：真实点击全屏 → iframe 内选段 → 浮条（追问/复制/查找）
//      → 追问走本处常驻可视化 Φ（锁答疑链，不建主画布追问分支）→ 回复渲染；
//   ② 复制拦截（选中含 KaTeX 的段落，copy 事件被接管成 LaTeX）；
//   ③ 查找动作（关全屏、开画布搜索并回填选段）；
//   ④ 设置即时收起浮条（总开关 / 位置开关 / 按钮开关，含展开输入行时关总开关）；
//   ⑤ 主页面卡片挂载剥桥、不弹浮条（2026-12-16 用户拍板：卡片不做划词）；
//   ⑥ 新窗口预览：主应用改设置实时推给已开预览窗，浮条立即收起；
//   ⑦ 查看器只读降级：全屏划词只留复制/查找（无追问）、复制拦截/查找可用、
//      新窗口不再空白（618）、真实 localStorage 零写入、零 /api 请求；
//   ⑧ 单文件导出页（file://）：同样的全屏划词降级、复制拦截/查找、零外网请求零报错。
//
// 用法：先 npm run build:js && npm run build:viewer，再 node scripts/verify_viz_selection.mjs
// 隔离口径：scripts/lib/test_server.mjs（临时数据目录第二实例），真实 data/ 全程不碰。
// 无头浏览器：scripts/lib/chromium.mjs（可用 PHYMATHIA_CHROME 指定浏览器）。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { startIsolatedServer } from './lib/test_server.mjs';
import { resolveChromiumExecutable } from './lib/chromium.mjs';

const PORT = 5075; // 避开 test_server.mjs 头注列出的已占口与 undici 坏端口
const MOCK_MODEL = { provider: 'mock', apiKey: 'sk-mock', model: 'mock-model', baseUrl: 'http://127.0.0.1:9' };

const results = [];
function ok(name) { results.push(true); console.log('✓ ' + name); }
function fail(name, err) { results.push(false); console.error('❌ ' + name + ' -> ' + (err && err.message || err)); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const testHtml = [
  '<!DOCTYPE html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><title>划词测试页</title>',
  '<style>body{font:16px/1.8 sans-serif;padding:24px;background:#fff;color:#222}p{margin:0 0 14px}</style>',
  '</head><body>',
  '<p id="para">速度 v 等于位移对时间的变化率，加速度 a 是速度对时间的变化率。</p>',
  '<p id="formula">公式：<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>v</mi></mrow><annotation encoding="application/x-tex">v = \\frac{\\Delta x}{\\Delta t}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">v = Δx/Δt</span></span> 是速度定义。</p>',
  '<p id="multi">第一行<br>第二行<br>第三行<br>第四行<br>第五行</p>',
  '</body></html>',
].join('');
const PARA_TEXT = '速度 v 等于位移对时间的变化率，加速度 a 是速度对时间的变化率。';
const FORMULA_TEX = '公式：$v = \\frac{\\Delta x}{\\Delta t}$ 是速度定义。';

async function selectInFrame(frame, sel) {
  await frame.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error('页面里找不到 ' + sel);
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }, sel);
}

async function waitBar(frame, present = true, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let now = false;
    try {
      now = await frame.evaluate(() => {
        const b = document.querySelector('.pm-viz-sel-bar');
        return !!(b && b.offsetWidth > 0);
      });
    } catch (e) { now = false; }
    if (now === present) return true;
    await wait(100);
  }
  return false;
}

async function barButtons(frame) {
  return frame.evaluate(() => Array.from(document.querySelectorAll('.pm-viz-sel-bar .pm-viz-sel-btn'))
    .map((b) => String(b.textContent || '').trim()));
}

async function copyIntercept(frame, sel) {
  await selectInFrame(frame, sel);
  if (!(await waitBar(frame, true))) throw new Error('选公式后浮条未出现');
  return frame.evaluate(() => {
    const dt = new DataTransfer();
    const ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, text: dt.getData('text/plain') };
  });
}

function makeExportSnapshot() {
  const t0 = 1789300000000;
  const messages = [
    { role: 'user', content: '画一个划词测试页', timestamp: t0 },
    { role: 'assistant', content: ['<viz>', '## 交互探索', '', '```html', testHtml, '```', '</viz>'].join('\n'), timestamp: t0 + 1000 },
  ];
  return {
    format: 'phymath-utopia/graph', version: 1, exportedAt: new Date().toISOString(), app: 'PhyMathia/0.0.0-fixture',
    title: '单文件划词降级回归',
    meta: { sessionId: '', level: 'university', theme: 'dark', messagesComplete: true, counts: { nodes: 0, edges: 0, groups: 0, messages: messages.length } },
    viewport: { pan: { x: 80, y: 80 }, zoom: 0.9 },
    graph: { layoutVersion: 4, positions: {}, sizes: {}, collapsed: {}, hidden: {}, pinned: {}, portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], connections: [] },
    nodes: [], edges: [], groups: [], messages,
  };
}

async function run() {
  const srv = await startIsolatedServer({ port: PORT, label: 'phymathia-viz-selection' });
  process.on('exit', () => srv.stop());
  const exportDir = mkdtempSync(join(tmpdir(), 'phymathia-viz-sel-export-'));
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable(), headless: true });
  const step = async (name, fn) => { try { await fn(); ok(name); } catch (e) { fail(name, e); } };

  try {
    // ===================== ①–⑥ 主应用 =====================
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('phymathia_onboarding_done', '1'); } catch (e) {} });
    const chatBodies = [];
    const harnessBodies = [];
    await ctx.route('**/api/models/chat*', async (route) => {
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) { /* ignore */ }
      chatBodies.push(body);
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'MOCK_VIZ_PHI_REPLY 速度是位移对时间的变化率' } }] }) + '\n\n'
        + 'data: [DONE]\n\n';
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
    });
    await ctx.route('**/api/harness/graph/review*', async (route) => {
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) { /* ignore */ }
      harnessBodies.push(body);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', summary: 'mock', operations: [], phase: 'chat' }) });
    });
    const appErrors = [];
    const page = await ctx.newPage();
    page.on('pageerror', (e) => appErrors.push(String(e && e.message || e)));
    await page.goto(srv.base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.buildVizCard === 'function'
      && typeof window.toggleVizFullscreen === 'function'
      && typeof window.settingsSetSelectionEnabled === 'function', null, { timeout: 20000 });
    await page.evaluate((model) => { window.getActiveModelForRole = () => model; }, MOCK_MODEL);
    await page.evaluate((html) => {
      const wrap = document.createElement('div');
      wrap.id = 'probeWrap';
      wrap.style.cssText = 'position:fixed;left:10px;top:10px;width:640px;z-index:5000;background:#fff';
      wrap.innerHTML = window.buildVizCard(html, 'v_probe_full', { timestamp: '', moduleKey: '' });
      document.body.appendChild(wrap);
      if (typeof window._initVizIframes === 'function') window._initVizIframes();
    }, testHtml);
    const cardFrameEl = await page.waitForSelector('#v_probe_full iframe', { timeout: 8000 });
    const cardFrame = await cardFrameEl.contentFrame();
    await cardFrame.waitForSelector('#para', { timeout: 8000 });

    await step('主页面卡片：挂载剥桥，选段不弹浮条（用户拍板卡片不做划词）', async () => {
      const booted = await cardFrame.evaluate(() => !!window.__pmVizSelectionBooted);
      if (booted) throw new Error('卡片 iframe 仍启动了划词桥');
      await selectInFrame(cardFrame, '#para');
      await wait(700);
      const bar = await cardFrame.evaluate(() => !!document.querySelector('.pm-viz-sel-bar'));
      if (bar) throw new Error('卡片内选段弹出了浮条');
    });

    // 真实点卡片全屏按钮进入可视化全屏
    await page.click('#v_probe_full .viz-btn[title="全屏查看"]');
    await page.waitForSelector('#vizFullscreenOverlay.active', { timeout: 5000 });
    const fsFrame = await (await page.waitForSelector('#vizFullscreenIframe', { timeout: 5000 })).contentFrame();
    await fsFrame.waitForSelector('#para', { timeout: 8000 });
    const nodesBefore = await page.evaluate(() => (typeof graphView !== 'undefined' && graphView ? (graphView.nodes || []).length : 0));

    await step('可视化全屏：选段弹浮条（追问/复制/查找，无回答方式）', async () => {
      if (!(await fsFrame.evaluate(() => !!window.__pmVizSelectionBooted))) throw new Error('全屏 iframe 未启动划词桥');
      await selectInFrame(fsFrame, '#para');
      if (!(await waitBar(fsFrame, true))) throw new Error('选段后浮条未出现');
      const btns = await barButtons(fsFrame);
      if (btns.join(',') !== '追问,复制,查找') throw new Error('按钮名单不符：' + JSON.stringify(btns));
      if (await fsFrame.evaluate(() => !!document.querySelector('.pm-viz-sel-route, [data-route]'))) {
        throw new Error('浮条仍有「回答方式」');
      }
    });

    await step('可视化全屏：点追问→输入→发送，问本处可视化 Φ（锁答疑链，不建主画布分支）', async () => {
      await fsFrame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '追问' }).click();
      const input = fsFrame.locator('.pm-viz-sel-bar .pm-viz-sel-input');
      await input.waitFor({ timeout: 4000 });
      const customQ = '为什么加速度是速度的变化率？';
      await input.fill(customQ);
      await fsFrame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '发送' }).click();
      let req = null;
      for (let i = 0; i < 80 && !req; i++) { await wait(100); req = chatBodies[0] || null; }
      if (!req) throw new Error('未捕获到可视化 Φ 的 /api/models/chat 请求');
      const sys = String((req.messages && req.messages[0] && req.messages[0].content) || '');
      const userMsg = String((req.messages && req.messages[1] && req.messages[1].content) || '');
      if (!sys.includes('可视化答疑助手')) throw new Error('系统提示词不是可视化答疑链：' + sys.slice(0, 60));
      if (!userMsg.includes(customQ) || !userMsg.includes('【聚焦选段】') || !userMsg.includes(PARA_TEXT)) {
        throw new Error('请求正文缺「问句 + 聚焦选段」：' + userMsg.slice(0, 200));
      }
      if (harnessBodies.length) throw new Error('追问误走了主页面 Φ/画布追问链（harness 请求 ' + harnessBodies.length + ' 次）');
      let replied = false;
      for (let i = 0; i < 80 && !replied; i++) {
        await wait(100);
        replied = await page.evaluate(() => {
          const m = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
          return !!(m && m.querySelector('.viz-phi-msgs') && m.querySelector('.viz-phi-msgs').textContent.includes('MOCK_VIZ_PHI_REPLY'));
        });
      }
      if (!replied) throw new Error('可视化全屏的常驻 Φ 未渲染出回复');
      const nodesAfter = await page.evaluate(() => (typeof graphView !== 'undefined' && graphView ? (graphView.nodes || []).length : 0));
      if (nodesAfter !== nodesBefore) throw new Error('追问在画布上新建了节点：' + nodesBefore + ' → ' + nodesAfter);
    });

    await step('可视化全屏：复制拦截（选含公式段落，copy 事件转成 LaTeX）', async () => {
      const res = await copyIntercept(fsFrame, '#formula');
      if (!res.prevented) throw new Error('copy 事件未被拦截');
      if (res.text !== FORMULA_TEX) throw new Error('剪贴板文本不符：' + JSON.stringify(res.text) + '，应为 ' + JSON.stringify(FORMULA_TEX));
    });

    await step('可视化全屏：查找动作（关全屏、开画布搜索并回填选段）', async () => {
      await selectInFrame(fsFrame, '#para');
      await wait(400); // 等桥内 selectionchange 防抖 + 配置回包刷新 picked（旧浮条还在屏幕上）
      if (!(await waitBar(fsFrame, true))) throw new Error('选段后浮条未出现');
      await fsFrame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '查找' }).click();
      let st = null;
      for (let i = 0; i < 40; i++) {
        await wait(100);
        st = await page.evaluate(() => ({
          active: document.getElementById('vizFullscreenOverlay').classList.contains('active'),
          hidden: document.getElementById('graphSearchPanel').hidden,
          input: (document.getElementById('graphSearchInput') || {}).value || '',
        }));
        if (!st.active && !st.hidden && st.input) break;
      }
      if (st.active) throw new Error('点查找后全屏未关闭');
      if (st.hidden) throw new Error('点查找后画布搜索面板未打开');
      if (st.input !== PARA_TEXT) throw new Error('搜索框回填不符：' + JSON.stringify(st.input));
      await page.evaluate(() => { if (typeof closeGraphSearchPanel === 'function') closeGraphSearchPanel(); });
    });

    await step('可视化全屏：设置即时收起浮条（总开关/展开态/按钮/位置开关）', async () => {
      // 重新进入全屏（搜索动作已关闭全屏）
      await page.click('#v_probe_full .viz-btn[title="全屏查看"]');
      await page.waitForSelector('#vizFullscreenOverlay.active', { timeout: 5000 });
      const frame = await (await page.waitForSelector('#vizFullscreenIframe', { timeout: 5000 })).contentFrame();
      await frame.waitForSelector('#para', { timeout: 8000 });
      await selectInFrame(frame, '#para');
      if (!(await waitBar(frame, true))) throw new Error('重进全屏后浮条未出现');
      // ① 总开关关：浮条立即收起
      await page.evaluate(() => window.settingsSetSelectionEnabled(false));
      if (!(await waitBar(frame, false))) throw new Error('关总开关后浮条未立即收起');
      await page.evaluate(() => window.settingsSetSelectionEnabled(true));
      // ② 展开输入行时关总开关：也立即收起
      await selectInFrame(frame, '#para');
      if (!(await waitBar(frame, true))) throw new Error('重开总开关后浮条未恢复');
      await frame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '追问' }).click();
      await frame.locator('.pm-viz-sel-bar .pm-viz-sel-input').waitFor({ timeout: 4000 });
      await page.evaluate(() => window.settingsSetSelectionEnabled(false));
      if (!(await waitBar(frame, false))) throw new Error('展开态关总开关后浮条未收起');
      await page.evaluate(() => window.settingsSetSelectionEnabled(true));
      // ③ 按钮开关：关复制后浮条收起，重选只剩追问/查找
      await selectInFrame(frame, '#para');
      if (!(await waitBar(frame, true))) throw new Error('恢复后浮条未出现');
      await page.evaluate(() => window.settingsSetSelectionAction('copy', false));
      if (!(await waitBar(frame, false))) throw new Error('关「复制」按钮后浮条未收起');
      await selectInFrame(frame, '#para');
      if (!(await waitBar(frame, true))) throw new Error('关复制后重选浮条未出现');
      const btns = await barButtons(frame);
      if (btns.join(',') !== '追问,查找') throw new Error('关复制后按钮名单不符：' + JSON.stringify(btns));
      await page.evaluate(() => window.settingsSetSelectionAction('copy', true));
      // ④ 位置开关（本页全屏）：关后浮条立即收起
      await selectInFrame(frame, '#para');
      if (!(await waitBar(frame, true))) throw new Error('恢复复制后浮条未出现');
      await page.evaluate(() => window.settingsSetSelectionScope('fullscreen', false));
      if (!(await waitBar(frame, false))) throw new Error('关「本页全屏」位置后浮条未收起');
      await page.evaluate(() => window.settingsSelectionReset());
      await page.evaluate(() => { if (typeof closeVizFullscreen === 'function') closeVizFullscreen(); });
      await wait(200);
    });

    await step('新窗口预览：主应用改设置实时推送，已开预览窗浮条立即收起', async () => {
      const [preview] = await Promise.all([
        ctx.waitForEvent('page', { timeout: 8000 }),
        page.click('#v_probe_full .viz-btn[title="新标签页打开"]'),
      ]);
      await preview.waitForLoadState('domcontentloaded');
      const pFrame = await (await preview.waitForSelector('#vizFrame', { timeout: 8000 })).contentFrame();
      await pFrame.waitForSelector('#para', { timeout: 8000 });
      await selectInFrame(pFrame, '#para');
      if (!(await waitBar(pFrame, true))) throw new Error('预览窗选段浮条未出现');
      const btns = await barButtons(pFrame);
      if (btns.join(',') !== '追问,复制,查找') throw new Error('预览窗浮条按钮不符：' + JSON.stringify(btns));
      await page.evaluate(() => window.settingsSetSelectionEnabled(false));
      if (!(await waitBar(pFrame, false))) throw new Error('主应用关总开关后预览窗浮条未立即收起');
      await page.evaluate(() => window.settingsSetSelectionEnabled(true));
      await selectInFrame(pFrame, '#para');
      if (!(await waitBar(pFrame, true))) throw new Error('重开总开关后预览窗浮条未恢复');
      await page.evaluate(() => window.settingsSetSelectionScope('preview', false));
      if (!(await waitBar(pFrame, false))) throw new Error('关「新窗口预览」位置后浮条未收起');
      await page.evaluate(() => window.settingsSelectionReset());
      await preview.close();
    });

    await step('主应用全流程零脚本报错', async () => {
      if (appErrors.length) throw new Error(appErrors.slice(0, 3).join(' | '));
    });
    await ctx.close();

    // ===================== ⑦ 查看器（只读降级 + 618） =====================
    const viewerCtx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const viewer = await viewerCtx.newPage();
    const viewerErrors = [];
    const viewerApi = [];
    viewer.on('pageerror', (e) => viewerErrors.push(String(e && e.message || e)));
    viewer.on('request', (r) => { if (/\/api\//.test(r.url())) viewerApi.push(r.url()); });
    await viewer.goto(srv.base + '/viewer.html', { waitUntil: 'domcontentloaded' });
    await viewer.waitForFunction(() => typeof window.openVizNewTab === 'function' && typeof window.buildVizCard === 'function', null, { timeout: 15000 });
    await viewer.evaluate((html) => {
      const wrap = document.createElement('div');
      wrap.id = 'probeWrap';
      wrap.style.cssText = 'position:fixed;left:10px;top:80px;width:640px;z-index:99999;background:#fff';
      wrap.innerHTML = window.buildVizCard(html, 'v_probe_viewer', { timestamp: '', moduleKey: '' });
      document.body.appendChild(wrap);
    }, testHtml);
    await viewer.click('#v_probe_viewer .viz-btn[title="全屏查看"]');
    await viewer.waitForSelector('#vizFullscreenOverlay.active', { timeout: 5000 });
    const vFrame = await (await viewer.waitForSelector('#vizFullscreenIframe', { timeout: 5000 })).contentFrame();
    await vFrame.waitForSelector('#para', { timeout: 8000 });

    await step('查看器：全屏划词安全降级（无追问，只留复制/查找）', async () => {
      await selectInFrame(vFrame, '#para');
      if (!(await waitBar(vFrame, true))) throw new Error('查看器全屏选段浮条未出现');
      const btns = await barButtons(vFrame);
      if (btns.join(',') !== '复制,查找') throw new Error('查看器浮条按钮不符：' + JSON.stringify(btns));
      const res = await copyIntercept(vFrame, '#formula');
      if (!res.prevented || res.text !== FORMULA_TEX) throw new Error('查看器复制拦截失效：' + JSON.stringify(res));
      await selectInFrame(vFrame, '#para');
      await wait(400);
      if (!(await waitBar(vFrame, true))) throw new Error('查看器重选浮条未出现');
      await vFrame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '查找' }).click();
      let st = null;
      for (let i = 0; i < 40; i++) {
        await wait(100);
        st = await viewer.evaluate(() => ({
          active: document.getElementById('vizFullscreenOverlay').classList.contains('active'),
          hidden: document.getElementById('graphSearchPanel').hidden,
          input: (document.getElementById('graphSearchInput') || {}).value || '',
        }));
        if (!st.active && !st.hidden && st.input) break;
      }
      if (st.active || st.hidden || st.input !== PARA_TEXT) throw new Error('查看器查找动作不符：' + JSON.stringify(st));
      await viewer.evaluate(() => { if (typeof closeGraphSearchPanel === 'function') closeGraphSearchPanel(); });
    });

    await step('查看器：点可视化「新窗口」不再空白（backlog 618）', async () => {
      const [preview] = await Promise.all([
        viewerCtx.waitForEvent('page', { timeout: 8000 }),
        viewer.click('#v_probe_viewer .viz-btn[title="新标签页打开"]'),
      ]);
      const pErrs = [];
      preview.on('pageerror', (e) => pErrs.push(String(e && e.message || e)));
      await preview.waitForLoadState('domcontentloaded');
      const state = await (async () => {
        for (let i = 0; i < 40; i++) {
          await wait(100);
          const s = await preview.evaluate(() => {
            const f = document.getElementById('vizFrame');
            const hint = document.getElementById('hint');
            return {
              htmlLen: String(window.__VIZ_PREVIEW_HTML || '').length,
              srcdocLen: f ? String(f.getAttribute('srcdoc') || '').length : 0,
              hintShown: hint ? hint.style.display !== 'none' : null,
            };
          });
          if (s.htmlLen > 0 && s.srcdocLen > 0) return s;
        }
        return await preview.evaluate(() => {
          const f = document.getElementById('vizFrame');
          const hint = document.getElementById('hint');
          return {
            htmlLen: String(window.__VIZ_PREVIEW_HTML || '').length,
            srcdocLen: f ? String(f.getAttribute('srcdoc') || '').length : 0,
            hintShown: hint ? hint.style.display !== 'none' : null,
          };
        });
      })();
      if (!state.htmlLen || !state.srcdocLen) throw new Error('预览页没拿到内容：' + JSON.stringify(state));
      if (state.hintShown) throw new Error('预览页仍显示空内容提示（hint）');
      const pFrame = await (await preview.waitForSelector('#vizFrame', { timeout: 5000 })).contentFrame();
      await pFrame.waitForSelector('#para', { timeout: 8000 });
      const text = await pFrame.evaluate(() => String((document.getElementById('para') || {}).textContent || ''));
      if (!text.includes('速度 v 等于位移对时间的变化率')) throw new Error('预览页正文不对：' + text.slice(0, 40));
      if (pErrs.length) throw new Error('预览页脚本报错：' + pErrs.slice(0, 2).join(' | '));
      await preview.close();
    });

    await step('查看器：只读边界（真实 localStorage 零写入、零 /api 请求、零脚本报错）', async () => {
      const keys = await viewer.evaluate(() => Object.keys(window.__utopiaRealLocalStorage || {}).length);
      if (keys) throw new Error('真实 localStorage 被写入 ' + keys + ' 键');
      if (viewerApi.length) throw new Error('查看器发出 /api 请求：' + viewerApi.slice(0, 3).join(' , '));
      if (viewerErrors.length) throw new Error('查看器脚本报错：' + viewerErrors.slice(0, 3).join(' | '));
    });
    await viewerCtx.close();

    // ===================== ⑧ 单文件导出页（file://） =====================
    const okPath = join(exportDir, 'export.html');
    const expCtx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
    const expPage = await expCtx.newPage();
    const expErrors = [];
    expPage.on('pageerror', (e) => expErrors.push(String(e && e.message || e)));
    await expPage.goto(srv.base + '/', { waitUntil: 'domcontentloaded' });
    await expPage.waitForFunction(() => typeof window.importUtopiaSnapshotText === 'function'
      && typeof window.exportUtopiaStandaloneHtml === 'function', null, { timeout: 20000 });
    const imported = await expPage.evaluate((text) => window.importUtopiaSnapshotText(text, 'fixture.pmu', { title: '单文件划词降级回归' }),
      JSON.stringify(makeExportSnapshot()));
    if (imported !== true) throw new Error('单文件夹具导入失败');
    await expPage.waitForFunction(() => {
      const nodes = (typeof graphView !== 'undefined' && graphView && graphView.nodes) || [];
      return nodes.length >= 1 && document.querySelectorAll('#graphCanvas .viz-iframe').length >= 1;
    }, null, { timeout: 30000 });
    const [download] = await Promise.all([
      expPage.waitForEvent('download', { timeout: 90000 }),
      expPage.evaluate(() => window.exportUtopiaStandaloneHtml()),
    ]);
    await download.saveAs(okPath);
    await expCtx.close();

    const fileCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const view = await fileCtx.newPage();
    const viewErrors = [];
    const netReq = [];
    view.on('pageerror', (e) => viewErrors.push(String(e && e.message || e)));
    view.on('request', (r) => { const u = r.url(); if (!/^(file|data|blob|about):/.test(u)) netReq.push(u); });
    await view.goto(pathToFileURL(okPath).href, { waitUntil: 'load', timeout: 60000 });
    await view.waitForFunction(() => document.querySelectorAll('.graph-node').length >= 1, null, { timeout: 30000 });
    await view.waitForSelector('#graphCanvas .viz-card', { timeout: 10000 });
    await view.click('#graphCanvas .viz-card .viz-btn[title="全屏查看"]');
    await view.waitForSelector('#vizFullscreenOverlay.active', { timeout: 5000 });
    const fFrame = await (await view.waitForSelector('#vizFullscreenIframe', { timeout: 5000 })).contentFrame();
    await fFrame.waitForSelector('#para', { timeout: 8000 });

    await step('单文件导出页（file://）：全屏划词安全降级（无追问，只留复制/查找）', async () => {
      await selectInFrame(fFrame, '#para');
      if (!(await waitBar(fFrame, true))) throw new Error('导出页全屏选段浮条未出现');
      const btns = await barButtons(fFrame);
      if (btns.join(',') !== '复制,查找') throw new Error('导出页浮条按钮不符：' + JSON.stringify(btns));
      const res = await copyIntercept(fFrame, '#formula');
      if (!res.prevented || res.text !== FORMULA_TEX) throw new Error('导出页复制拦截失效：' + JSON.stringify(res));
      await selectInFrame(fFrame, '#para');
      await wait(400);
      if (!(await waitBar(fFrame, true))) throw new Error('导出页重选浮条未出现');
      await fFrame.locator('.pm-viz-sel-bar .pm-viz-sel-btn', { hasText: '查找' }).click();
      let st = null;
      for (let i = 0; i < 40; i++) {
        await wait(100);
        st = await view.evaluate(() => ({
          active: document.getElementById('vizFullscreenOverlay').classList.contains('active'),
          hidden: document.getElementById('graphSearchPanel').hidden,
          input: (document.getElementById('graphSearchInput') || {}).value || '',
        }));
        if (!st.active && !st.hidden && st.input) break;
      }
      if (st.active || st.hidden || st.input !== PARA_TEXT) throw new Error('导出页查找动作不符：' + JSON.stringify(st));
    });

    await step('单文件导出页：离线只读边界（真实 localStorage 零写入、零外网请求、零脚本报错）', async () => {
      const keys = await view.evaluate(() => Object.keys(window.__utopiaRealLocalStorage || {}).length);
      if (keys) throw new Error('真实 localStorage 被写入 ' + keys + ' 键');
      if (netReq.length) throw new Error('导出页向外取了资源：' + netReq.slice(0, 3).join(' , '));
      if (viewErrors.length) throw new Error('导出页脚本报错：' + viewErrors.slice(0, 3).join(' | '));
    });
    await fileCtx.close();
  } finally {
    await browser.close();
    srv.stop();
    try { rmSync(exportDir, { recursive: true, force: true }); } catch (e) { /* 忽略清理失败 */ }
  }
  const failed = results.filter((r) => !r).length;
  console.log(failed ? '\n失败 ' + failed + ' 项' : '\n全部通过（' + results.length + ' 项）');
  process.exit(failed ? 1 : 0);
}

run().catch((e) => {
  console.error('脚本异常：', e && e.stack || e);
  process.exit(1);
});
