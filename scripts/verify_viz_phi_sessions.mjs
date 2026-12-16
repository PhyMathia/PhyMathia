#!/usr/bin/env node
// 可视化 Φ 会话化与编辑真机验证（2026-12-16；销 backlog 621）。
//
// 覆盖（计划 §8.3）：
//   ① 同一张图建 2 个会话互切、删除、刷新后仍在（localStorage 按 convKey）；
//   ② 全屏 ↔ 预览卡片共用 convKey 会话；预览换另一张图再换回，旧会话仍在；
//   ③ 编辑提问截断后续并重发（mock 记录 payload）；编辑其后有改图的消息自动回退；
//      刷新后缺快照 → 拦截提示且消息不变；
//   ④ 同会话第二轮带第一轮 user/assistant 历史；新会话首轮不含其他会话历史；
//   ⑤ 模板卡只发内容单 JSON + 字段映射（不含模板 style/运行脚本）；普通大图发压缩/
//      保重点文本（保 script、注明 CSS 已省略）且面板出现源码提示行；
//   ⑥ 隔离实例内运行、控制台零报错（不写真实 localStorage）。
//
// 模型：Playwright 路由拦截 /api/models/chat*（与 verify_viz_selection.mjs 同法），
// 按系统提示词区分意图分类 / 答疑 / 改图，记录每次请求 payload 供断言。
// 隔离口径：scripts/lib/test_server.mjs（临时数据目录第二实例），真实 data/ 全程不碰。
// 用法：先 npm run build:js && npm run build:viewer，再 node scripts/verify_viz_phi_sessions.mjs

import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startIsolatedServer } from './lib/test_server.mjs';
import { resolveChromiumExecutable } from './lib/chromium.mjs';

const PORT = 5080; // 避开 test_server/其他脚本占用的口与 undici 坏端口
const MOCK_MODEL = {
  id: 'verify-viz-model',
  name: '验证用模型',
  provider: 'opencode-go',
  model: 'mock-1',
  apiKey: 'mock',
  baseUrl: 'http://127.0.0.1:5065/v1',
};
const SLOTS = ['agent_model', 'html_model', 'descriptor_model', 'quiz_model', 'graph_model', 'branch_model'];

const results = [];
function ok(name) { results.push(true); console.log('✓ ' + name); }
function fail(name, err) { results.push(false); console.error('❌ ' + name + ' -> ' + (err && err.stack || err)); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const storageKey = (convKey) => 'phymathia_viz_phi_' + encodeURIComponent(String(convKey));

const T_FIX = '1700000000300';
const HTML_ORIGINAL = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>编辑回退测试图</title>',
  '<style>body{font-family:sans-serif;padding:16px} #orig-marker{color:#234}</style></head><body>',
  '<div id="orig-marker">ORIGINAL_PAGE</div>',
  '<script>window.__origPageReady = true;</script>',
  '</body></html>',
].join('');
const HTML_S1 = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>会话测试图</title>',
  '<style>body{padding:12px;font-family:sans-serif}</style></head><body><div id="s1-marker">SESSION_ONE_IMAGE</div></body></html>',
].join('');
const HTML_S2 = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>共享会话图</title>',
  '<style>body{padding:12px;font-family:sans-serif}</style></head><body><div id="s2-marker">SHARED_IMAGE_MARKER</div></body></html>',
].join('');
const HTML_S2_OTHER = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>换图测试第二张</title>',
  '<style>body{padding:12px;font-family:sans-serif}</style></head><body><div id="s2-other">SECOND_IMAGE_MARKER</div></body></html>',
].join('');
const HTML_S4 = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>上下文隔离图</title>',
  '<style>body{padding:12px}</style></head><body><div>CONTEXT_IMAGE</div></body></html>',
].join('');

const BIG_CSS_FILLER = Array.from({ length: 1700 }, (_, i) => `.filler-${i}{color:#${(i % 9) + 1}23456;margin:${i % 5}px}`).join('\n');
const HTML_BIG = [
  '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>普通大图长源码</title>',
  '<style>:root{--accent:#123456}\n' + BIG_CSS_FILLER + '\n</style></head><body>',
  '<div id="big-body">LARGE_BODY_TEXT</div>',
  '<script>window.__LONG_SCRIPT_MARKER="SCRIPT_KEEP_ME";document.getElementById("big-body").dataset.ready="1";</script>',
  '</body></html>',
].join('');

const QA_REPLY_RULES = [
  ['第二轮问题乙', '第二轮回答乙'],
  ['独享问题丙', '独享回答丙'],
  ['改写后的第一问', '改写后回答'],
  ['回退后的新问题', '回退后回答'],
  ['共享会话第一问', '共享回答一'],
  ['共享会话第二问', '共享回答二'],
  ['第二张图问题', '第二图回答'],
  ['历史问题甲', '历史回答甲'],
  ['第一会话的问题', '回答一：这是第一个会话'],
  ['第二会话的问题', '回答二：这是第二个会话'],
  ['模板图在讲什么', '模板回答'],
  ['大图在讲什么', '大图回答'],
  ['原始问题是什么', '原始回答'],
  ['后续追问是什么', '后续回答'],
];

async function waitForReply(page, scope, marker, timeout = 12000) {
  const sel = `.viz-phi-assist[data-scope="${scope}"]`;
  await page.waitForFunction(({ sel, marker }) => {
    const root = document.querySelector(sel);
    if (!root) return false;
    const send = root.querySelector('.viz-phi-send');
    if (!send || send.disabled) return false;
    const rows = Array.from(root.querySelectorAll('.viz-phi-msg.assistant .viz-phi-msg-text'));
    const last = rows[rows.length - 1];
    return !!(last && String(last.textContent || '').includes(marker));
  }, { sel, marker }, { timeout, polling: 100 });
}

async function ensureFullscreenPanel(page) {
  await page.waitForSelector('#vizFullscreenOverlay.active', { timeout: 5000 });
  await page.waitForSelector('.viz-phi-assist[data-scope="fullscreen"]', { timeout: 8000 });
  const sel = '.viz-phi-assist[data-scope="fullscreen"]';
  const collapsed = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    return !root || root.classList.contains('is-collapsed');
  }, sel);
  if (collapsed) await page.click(`${sel} .viz-phi-pet`);
  await page.waitForFunction((sel) => {
    const root = document.querySelector(sel);
    return !!(root && root.classList.contains('is-expanded'));
  }, sel, { timeout: 4000 });
}

async function ensurePreviewPanel(page) {
  await page.waitForSelector('.viz-phi-assist[data-scope="card"]', { timeout: 10000 });
  const sel = '.viz-phi-assist[data-scope="card"]';
  const collapsed = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    return !root || root.classList.contains('is-collapsed');
  }, sel);
  if (collapsed) await page.click(`${sel} .viz-phi-pet`);
  await page.waitForFunction((sel) => {
    const root = document.querySelector(sel);
    return !!(root && root.classList.contains('is-expanded'));
  }, sel, { timeout: 4000 });
}

async function sendMessage(page, scope, text) {
  const sel = `.viz-phi-assist[data-scope="${scope}"]`;
  const input = page.locator(`${sel} .viz-phi-input`);
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill(text);
  await page.click(`${sel} .viz-phi-send`);
}

async function injectCard(page, { vizId, html, convKey, timestamp = '' }) {
  await page.evaluate(({ vizId, html, convKey, timestamp }) => {
    const old = document.getElementById('probeWrap_' + vizId);
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'probeWrap_' + vizId;
    const idx = document.querySelectorAll('[id^="probeWrap_"]').length;
    const left = 10 + (idx % 2) * 460;
    const top = 10 + (Math.floor(idx / 2) % 3) * 250;
    wrap.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:420px;height:220px;z-index:5000;background:#fff;overflow:hidden;`;
    wrap.innerHTML = window.buildVizCard(html, vizId, {
      timestamp: String(timestamp || ''),
      moduleKey: 'viz',
      convKey: String(convKey || ''),
    });
    document.body.appendChild(wrap);
    if (typeof window._initVizIframes === 'function') window._initVizIframes();
  }, { vizId, html, convKey, timestamp });
}

async function openFullscreen(page, vizId, html, convKey, timestamp = '') {
  await page.evaluate(() => {
    if (typeof closeVizFullscreen === 'function') closeVizFullscreen();
  }).catch(() => {});
  await injectCard(page, { vizId, html, convKey, timestamp });
  await page.click(`#probeWrap_${vizId} .viz-btn[title="全屏查看"]`);
  await ensureFullscreenPanel(page);
}

async function closeFullscreen(page) {
  await page.evaluate(() => {
    if (typeof closeVizFullscreen === 'function') closeVizFullscreen();
  }).catch(() => {});
  await page.waitForFunction(() => {
    const o = document.getElementById('vizFullscreenOverlay');
    return !o || !o.classList.contains('active');
  }, null, { timeout: 3000 }).catch(() => {});
  await wait(120);
}

async function panelText(page, scope) {
  return page.evaluate((scope) => {
    const root = document.querySelector(`.viz-phi-assist[data-scope="${scope}"]`);
    const list = root && root.querySelector('.viz-phi-msgs');
    return list ? String(list.textContent || '') : '';
  }, scope).catch(() => '');
}

async function panelMsgCount(page, scope) {
  return page.evaluate((scope) => {
    const root = document.querySelector(`.viz-phi-assist[data-scope="${scope}"]`);
    return root ? root.querySelectorAll('.viz-phi-msgs .viz-phi-msg').length : -1;
  }, scope);
}

async function clickUserAct(page, scope, textIncludes, act) {
  const done = await page.evaluate(({ scope, textIncludes, act }) => {
    const root = document.querySelector(`.viz-phi-assist[data-scope="${scope}"]`);
    if (!root) return false;
    const rows = Array.from(root.querySelectorAll('.viz-phi-msg.user'));
    const row = rows.find((r) => String((r.querySelector('.viz-phi-msg-text') || {}).textContent || '').includes(textIncludes));
    if (!row) return false;
    const btn = row.querySelector(`.viz-phi-msg-act[data-act="${act}"]`);
    if (!btn) return false;
    btn.click();
    return true;
  }, { scope, textIncludes, act });
  if (!done) throw new Error(`找不到用户消息「${textIncludes}」的 ${act} 按钮`);
}

async function storedState(page, convKey) {
  return page.evaluate((key) => {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }, storageKey(convKey));
}

async function run() {
  const srv = await startIsolatedServer({ port: PORT, label: 'phymathia-viz-phi-sessions' });
  process.on('exit', () => srv.stop());
  if (srv.base.indexOf('127.0.0.1:' + PORT) < 0 || PORT === 5050) {
    throw new Error('隔离实例地址异常：' + srv.base);
  }
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable(), headless: true });
  const step = async (name, fn) => { try { await fn(); ok(name); } catch (e) { fail(name, e); } };

  const consoleErrors = [];
  const pageErrors = [];
  const hookPage = (pg, label) => {
    pg.on('pageerror', (e) => pageErrors.push(`[${label}] ` + String(e && e.message || e)));
    pg.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = String(msg.text() || '');
      // 可视化 iframe 为 sandbox（origin null），公式桥接注入的 KaTeX CSS 会去拉
      // /vendor/katex/fonts/ 字体并被 CORS 拦下——这是既有无害噪声，不算应用报错。
      if (/\/vendor\/katex\/fonts\/|Failed to load resource: net::ERR_FAILED/.test(text)) return;
      consoleErrors.push(`[${label}] ` + text);
    });
  };

  try {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const chatRequests = [];
    let qaSeq = 0;
    let fixSeq = 0;

    const seedMessages = [
      { role: 'user', content: '请生成原始可视化', timestamp: '1700000000200' },
      { role: 'assistant', content: '<viz>\n```html\n' + HTML_ORIGINAL + '\n```\n</viz>', timestamp: T_FIX },
    ];
    await ctx.addInitScript(({ model, slots, seedMessages }) => {
      try {
        localStorage.setItem('phymathia_onboarding_done', '1');
        localStorage.setItem('phymathia_guide_seen', '1');
        if (!localStorage.getItem('phymathia_user_models')) {
          localStorage.setItem('phymathia_user_models', JSON.stringify([model]));
          const act = {};
          for (const s of slots) act[s] = model.id;
          localStorage.setItem('phymathia_active_models', JSON.stringify(act));
        }
        if (!localStorage.getItem('__verify_viz_phi_sessions_seeded')) {
          localStorage.setItem('__verify_viz_phi_sessions_seeded', '1');
          const now = Date.now();
          localStorage.setItem('phymathia_sessions', JSON.stringify({
            sess_verify: { id: 'sess_verify', title: '验证画布', sessionId: 'phymathia_verify', createdAt: now, updatedAt: now },
          }));
          localStorage.setItem('phymathia_current_session', 'sess_verify');
          localStorage.setItem('phymathia_msgs_sess_verify', JSON.stringify(seedMessages));
        }
      } catch (e) { /* ignore */ }
    }, { model: MOCK_MODEL, slots: SLOTS, seedMessages });

    await ctx.route('**/api/models/chat*', async (route) => {
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) { body = {}; }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const system = String((messages.find((m) => m && m.role === 'system') || {}).content || '');
      const lastUser = [...messages].reverse().find((m) => m && m.role === 'user') || {};
      const userText = String(lastUser.content || '');
      let kind = 'other';
      if (system.includes('判断用户想对一张交互式可视化页面做什么')) kind = 'classify';
      else if (system.includes('交互式可视化答疑助手')) kind = 'qa';
      else if (system.includes('交互式可视化改图助手')) kind = 'fix';
      const record = { kind, payload: body, userText, at: Date.now() };
      chatRequests.push(record);

      if (kind === 'classify') {
        const intent = /\u8bf7(?:\u518d\u6b21)?\u6539|\u4fee\u6539\u9875\u9762|\u6539\u6210|\u53bb\u6389/.test(userText) ? 'fix' : 'qa';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent }) } }] }),
        });
        return;
      }
      if (kind === 'fix') {
        const m = userText.match(/```html\s*([\s\S]*?)```/i);
        const html = m ? String(m[1] || '').trim() : '';
        if (!html) {
          const msg = 'MOCK_FIX_NO_HTML';
          const sseBad = 'data: ' + JSON.stringify({ choices: [{ delta: { content: msg } }] }) + '\n\ndata: [DONE]\n\n';
          await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBad });
          return;
        }
        const n = ++fixSeq;
        const marker = `<div id="mock-fix-marker" data-seq="${n}">MOCK_FIXED_${n}</div>`;
        const fixed = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => marker + '</body>') : html + marker;
        const reply = '```html\n' + fixed + '\n```';
        record.fixMarker = 'MOCK_FIXED_' + n;
        const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: reply } }] }) + '\n\ndata: [DONE]\n\n';
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
        return;
      }
      if (kind === 'qa') {
        let reply = '';
        for (const [needle, answer] of QA_REPLY_RULES) {
          if (userText.includes(needle)) { reply = answer; break; }
        }
        if (!reply) reply = 'MOCK_QA_REPLY_' + (++qaSeq);
        record.reply = reply;
        const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: reply } }] }) + '\n\ndata: [DONE]\n\n';
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'MOCK_OTHER' } }] }) });
    });

    const page = await ctx.newPage();
    hookPage(page, 'main');
    await page.goto(srv.base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.buildVizCard === 'function'
      && typeof window.toggleVizFullscreen === 'function'
      && typeof window.openVizNewTab === 'function'
      && typeof window.vizPhiSwitchViz === 'function'
      && typeof window.getChatHistory === 'function', null, { timeout: 20000 });
    await page.waitForFunction(() => window.getChatHistory().some((m) => String(m.timestamp) === '1700000000300'), null, { timeout: 10000 });
    await wait(500);

    // ===================== ① 会话增删切 + 刷新保留 =====================
    const K1 = 'convKey1:slot:0';
    await openFullscreen(page, 'v_s1', HTML_S1, K1);
    await step('① 同一张图建 2 个会话、互切、删除，localStorage 按 convKey 持久化', async () => {
      await sendMessage(page, 'fullscreen', '第一会话的问题是什么？');
      await waitForReply(page, 'fullscreen', '回答一：这是第一个会话');
      let saved = await storedState(page, K1);
      if (!saved || saved.v !== 2) throw new Error('未按 convKey 写入 v2 state：' + JSON.stringify(saved));
      if (!Array.isArray(saved.threads) || saved.threads.length !== 1) throw new Error('第一会话 threads 数不对：' + JSON.stringify(saved));
      if (saved.threads[0].messages.length !== 2) throw new Error('第一会话消息数不对');
      if (await page.evaluate((id) => !!localStorage.getItem('phymathia_viz_phi_' + id), 'v_s1')) {
        throw new Error('不应再按旧 vizId 落盘');
      }

      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-new');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        return !!(root && root.querySelectorAll('.viz-phi-msgs .viz-phi-msg').length === 0);
      }, null, { timeout: 4000 });
      await sendMessage(page, 'fullscreen', '第二会话的问题是什么？');
      await waitForReply(page, 'fullscreen', '回答二：这是第二个会话');
      saved = await storedState(page, K1);
      if (saved.threads.length !== 2) throw new Error('第二会话创建后应有 2 个线程：' + saved.threads.length);

      // 打开会话列表切回第一个会话
      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-sessions');
      await page.waitForFunction(() => document.querySelectorAll('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-thread-row').length === 2, null, { timeout: 4000 });
      const switched = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const row = Array.from(root.querySelectorAll('.viz-phi-thread-row')).find((r) => String(r.textContent || '').includes('第一会话'));
        if (!row) return false;
        const main = row.querySelector('.viz-phi-thread-main') || row;
        main.click();
        return true;
      });
      if (!switched) throw new Error('会话列表里找不到第一会话');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const list = root && root.querySelector('.viz-phi-msgs');
        return !!(list && String(list.textContent || '').includes('回答一：这是第一个会话') && !String(list.textContent || '').includes('第二会话'));
      }, null, { timeout: 4000 });

      // 消息悬停操作在气泡外侧：几何上不能与气泡相交（2026-12-16 用户实报重叠）
      const overlap = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const rows = root ? Array.from(root.querySelectorAll('.viz-phi-msgs .viz-phi-msg')) : [];
        for (const row of rows) {
          const bubble = row.querySelector('.viz-phi-msg-bubble');
          const acts = row.querySelector('.viz-phi-msg-acts');
          if (!bubble || !acts) continue;
          const b = bubble.getBoundingClientRect();
          const a = acts.getBoundingClientRect();
          if (a.width > 0 && a.height > 0
            && a.left < b.right - 0.5 && a.right > b.left + 0.5
            && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) return true;
        }
        return false;
      });
      if (overlap) throw new Error('消息操作钮仍与气泡重叠');

      // 列表里给第一会话改名并落盘
      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-sessions');
      await page.waitForFunction(() => document.querySelectorAll('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-thread-row').length === 2, null, { timeout: 4000 });
      const renameOpened = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const row = Array.from(root.querySelectorAll('.viz-phi-thread-row')).find((r) => String(r.textContent || '').includes('第一会话'));
        const btn = row && row.querySelector('.viz-phi-thread-rename');
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!renameOpened) throw new Error('找不到第一会话重命名按钮');
      const renameInput = page.locator('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-thread-rename-input');
      await renameInput.waitFor({ state: 'visible', timeout: 4000 });
      await renameInput.fill('我的会话名');
      await renameInput.press('Enter');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        if (!root || root.querySelector('.viz-phi-thread-rename-input')) return false;
        return Array.from(root.querySelectorAll('.viz-phi-thread-title')).some((el) => String(el.textContent || '') === '我的会话名');
      }, null, { timeout: 4000 });
      saved = await storedState(page, K1);
      const renamedThread = saved && saved.threads && saved.threads.find((t) => t && t.title === '我的会话名');
      if (!renamedThread || renamedThread.titleCustom !== true) {
        throw new Error('会话改名未落盘：' + JSON.stringify(saved && saved.threads));
      }

      // 列表里删除第二会话（改名后仍停在列表视图）
      await page.waitForFunction(() => document.querySelectorAll('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-thread-row').length === 2, null, { timeout: 4000 });
      const deleted = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const row = Array.from(root.querySelectorAll('.viz-phi-thread-row')).find((r) => String(r.textContent || '').includes('第二会话'));
        if (!row) return false;
        const del = row.querySelector('.viz-phi-thread-del');
        if (!del) return false;
        del.click();
        return true;
      });
      if (!deleted) throw new Error('找不到第二会话删除按钮');
      await page.waitForFunction(() => document.querySelectorAll('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-thread-row').length === 1, null, { timeout: 4000 });
      saved = await storedState(page, K1);
      if (saved.threads.length !== 1) throw new Error('删除后应只剩 1 个线程：' + saved.threads.length);
      if (!JSON.stringify(saved).includes('第一会话')) throw new Error('删除后剩余线程不对');
    });

    await step('① 刷新后会话仍在（新 vizId 按同一 convKey 读回）', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof window.buildVizCard === 'function'
        && typeof window.toggleVizFullscreen === 'function'
        && typeof window.getChatHistory === 'function', null, { timeout: 20000 });
      await wait(500);
      const saved = await storedState(page, K1);
      if (!saved || saved.threads.length !== 1) throw new Error('刷新后 localStorage 会话丢失');
      if (saved.threads[0].title !== '我的会话名') throw new Error('刷新后自定义会话名丢失：' + saved.threads[0].title);
      await openFullscreen(page, 'v_s1_reloaded', HTML_S1, K1);
      const text = await panelText(page, 'fullscreen');
      if (!text.includes('第一会话的问题是什么') || !text.includes('回答一：这是第一个会话')) {
        throw new Error('刷新后新 vizId 未按 convKey 恢复会话：' + text.slice(0, 200));
      }
      await closeFullscreen(page);
    });

    // ===================== ② 全屏 / 预览卡片共享会话 + 预览换图 =====================
    const K2 = 'convShare:slot:2';
    let preview = null;
    await step('② 预览卡片与全屏共用 convKey 会话；换图再换回旧会话仍在', async () => {
      await injectCard(page, { vizId: 'v_s2', html: HTML_S2, convKey: K2 });
      const [popup] = await Promise.all([
        ctx.waitForEvent('page', { timeout: 10000 }),
        page.click('#probeWrap_v_s2 .viz-btn[title="新标签页打开"]'),
      ]);
      preview = popup;
      hookPage(preview, 'preview');
      await preview.waitForLoadState('domcontentloaded');
      await preview.waitForFunction(() => window.__PHYMATHIA_VIZ_PREVIEW === true
        && typeof window.getActiveModelForRole === 'function', null, { timeout: 10000 });
      await preview.waitForFunction(() => String(window.__VIZ_PREVIEW_HTML || '').includes('SHARED_IMAGE_MARKER'), null, { timeout: 10000 });
      await ensurePreviewPanel(preview);

      await sendMessage(preview, 'card', '共享会话第一问是什么？');
      await waitForReply(preview, 'card', '共享回答一');
      const saved = await storedState(page, K2);
      if (!saved || saved.threads.length !== 1) throw new Error('预览页会话未按 convKey 落盘');

      // 主页面全屏同一 vizId/convKey 应看到预览页刚发的会话
      await openFullscreen(page, 'v_s2', HTML_S2, K2);
      const fsText = await panelText(page, 'fullscreen');
      if (!fsText.includes('共享会话第一问') || !fsText.includes('共享回答一')) {
        throw new Error('全屏未共享预览页会话：' + fsText.slice(0, 200));
      }
      await sendMessage(page, 'fullscreen', '共享会话第二问是什么？');
      await waitForReply(page, 'fullscreen', '共享回答二');

      // 全屏写入后，预览页通过 storage 事件同步新会话内容（非 pending）
      await preview.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="card"]');
        const list = root && root.querySelector('.viz-phi-msgs');
        return !!(list && String(list.textContent || '').includes('共享会话第二问') && String(list.textContent || '').includes('共享回答二'));
      }, null, { timeout: 5000 });
      const both = await storedState(page, K2);
      if (both.threads[0].messages.length !== 4) throw new Error('共享会话应累计 4 条消息：' + both.threads[0].messages.length);

      await closeFullscreen(page);
      // 换另一张图：预览页切到新 convKey，旧会话存储必须保留
      const K3 = 'convShareOther:slot:1';
      await injectCard(page, { vizId: 'v_s2_other', html: HTML_S2_OTHER, convKey: K3 });
      await page.click('#probeWrap_v_s2_other .viz-btn[title="新标签页打开"]');
      await preview.waitForFunction(() => String(window.__VIZ_PREVIEW_HTML || '').includes('SECOND_IMAGE_MARKER'), null, { timeout: 5000 });
      await preview.waitForFunction(() => {
        const root = document.querySelectorAll('.viz-phi-assist[data-scope="card"]');
        return root.length === 1;
      }, null, { timeout: 5000 });
      await ensurePreviewPanel(preview);
      const otherText = await panelText(preview, 'card');
      if (otherText.includes('共享会话第一问')) throw new Error('换图后仍显示旧图会话：' + otherText.slice(0, 120));
      if (!(await storedState(page, K2))) throw new Error('换图清掉了旧 convKey 的会话存储');
      await sendMessage(preview, 'card', '第二张图问题是什么？');
      await waitForReply(preview, 'card', '第二图回答');
      const k2AfterOther = await storedState(page, K2);
      if (k2AfterOther.threads[0].messages.length !== 4) throw new Error('另一张图问答污染了旧会话存储');

      // 换回原图：旧会话仍在且可见
      await page.click('#probeWrap_v_s2 .viz-btn[title="新标签页打开"]');
      await preview.waitForFunction(() => String(window.__VIZ_PREVIEW_HTML || '').includes('SHARED_IMAGE_MARKER'), null, { timeout: 5000 });
      await ensurePreviewPanel(preview);
      const backText = await panelText(preview, 'card');
      if (!backText.includes('共享会话第一问') || !backText.includes('共享回答二')) {
        throw new Error('换回原图后旧会话未恢复：' + backText.slice(0, 200));
      }
      await closeFullscreen(page);
      if (preview) { await preview.close(); preview = null; }
    });
    if (preview) { try { await preview.close(); } catch (e) {} preview = null; }

    // ===================== ③ 编辑 / 回退 / 缺快照 =====================
    const K4 = 'convEdit:slot:3';
    await step('③ 编辑提问：截断后续并重发，mock payload 只含当前提问', async () => {
      await openFullscreen(page, 'v_s3', HTML_ORIGINAL, K4, T_FIX);
      await sendMessage(page, 'fullscreen', '原始问题是什么？');
      await waitForReply(page, 'fullscreen', '原始回答');
      await sendMessage(page, 'fullscreen', '后续追问是什么？');
      await waitForReply(page, 'fullscreen', '后续回答');
      if (await panelMsgCount(page, 'fullscreen') !== 4) throw new Error('编辑前应有 4 条消息');

      await clickUserAct(page, 'fullscreen', '原始问题是什么', 'edit');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const bar = root && root.querySelector('.viz-phi-edit-bar');
        return !!(bar && !bar.hidden && String(bar.textContent || '').includes('丢弃后续 3 条'));
      }, null, { timeout: 4000 });
      const inputVal = await page.inputValue('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-input');
      if (inputVal !== '原始问题是什么？') throw new Error('编辑态未回填原文：' + inputVal);

      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await page.fill('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-input', '改写后的第一问是什么？');
      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-send');
      await waitForReply(page, 'fullscreen', '改写后回答');
      const qaNow = chatRequests.filter((r) => r.kind === 'qa');
      if (qaNow.length <= qaBefore) throw new Error('编辑提交未重新请求答疑');
      const req = qaNow[qaNow.length - 1];
      const msgs = req.payload.messages || [];
      if (msgs.length !== 2) throw new Error('编辑第一条后重发不应带旧历史：messages=' + msgs.length);
      if (!req.userText.includes('改写后的第一问是什么？')) throw new Error('重发 payload 不含编辑后文本');
      if (req.userText.includes('后续追问') || req.userText.includes('原始问题')) throw new Error('重发 payload 仍含被截断的旧消息');
      if (await panelMsgCount(page, 'fullscreen') !== 2) throw new Error('编辑后后续消息未截断');
      const domText = await panelText(page, 'fullscreen');
      if (domText.includes('后续追问') || !domText.includes('改写后回答')) throw new Error('编辑后界面消息未更新：' + domText.slice(0, 200));
      const editHidden = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const bar = root && root.querySelector('.viz-phi-edit-bar');
        return !bar || bar.hidden;
      });
      if (!editHidden) throw new Error('提交后编辑条未收起');
    });

    await step('③ 编辑其后有改图的消息：自动回退，页面 HTML 回到改前', async () => {
      // 先发一条改图指令；vizPhiIntent 命中「加上/红色」直接走 fix，无需分类
      await sendMessage(page, 'fullscreen', '请加上一个红色标题');
      await waitForReply(page, 'fullscreen', '已按你的要求改好');
      let hist = await page.evaluate(() => window.getChatHistory());
      let msg = hist.find((m) => String(m.timestamp) === T_FIX);
      if (!msg || !String(msg.content || '').includes('MOCK_FIXED_1')) {
        throw new Error('改图未写回回答消息：' + String((msg && msg.content) || '').slice(-200));
      }
      if (await panelMsgCount(page, 'fullscreen') !== 4) throw new Error('改图后应有 4 条消息');

      await clickUserAct(page, 'fullscreen', '改写后的第一问', 'edit');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const bar = root && root.querySelector('.viz-phi-edit-bar');
        return !!(bar && !bar.hidden && String(bar.textContent || '').includes('丢弃后续 3 条'));
      }, null, { timeout: 4000 });
      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await page.fill('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-input', '回退后的新问题是什么？');
      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-send');
      await waitForReply(page, 'fullscreen', '回退后回答');
      hist = await page.evaluate(() => window.getChatHistory());
      msg = hist.find((m) => String(m.timestamp) === T_FIX);
      const content = String((msg && msg.content) || '');
      if (content.includes('MOCK_FIXED_1')) throw new Error('编辑后改图未回退（仍含 MOCK_FIXED_1）');
      if (!content.includes('ORIGINAL_PAGE')) throw new Error('回退后页面 HTML 不是改前版本');
      if (await panelMsgCount(page, 'fullscreen') !== 2) throw new Error('回退编辑后消息数不对');
      const qaNow = chatRequests.filter((r) => r.kind === 'qa');
      if (qaNow.length <= qaBefore) throw new Error('回退编辑未重新请求答疑');
      const req = qaNow[qaNow.length - 1];
      if ((req.payload.messages || []).length !== 2) throw new Error('回退编辑重发不应带旧历史');
      if (req.userText.includes('红色标题') || req.userText.includes('改写后的第一问')) throw new Error('重发 payload 仍含被截断消息');
      const undoVisible = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const btn = root && root.querySelector('.viz-phi-undo');
        return !!(btn && !btn.hidden);
      });
      if (undoVisible) throw new Error('回退后撤销栈未清除对应项');
    });

    await step('③ 刷新后缺快照：编辑被拦截提示，消息与 HTML 不变', async () => {
      await sendMessage(page, 'fullscreen', '请加上一个蓝色边框');
      await waitForReply(page, 'fullscreen', '已按你的要求改好');
      let hist = await page.evaluate(() => window.getChatHistory());
      let msg = hist.find((m) => String(m.timestamp) === T_FIX);
      if (!String((msg && msg.content) || '').includes('MOCK_FIXED_2')) throw new Error('第二次改图未写回');

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof window.buildVizCard === 'function'
        && typeof window.toggleVizFullscreen === 'function'
        && typeof window.getChatHistory === 'function', null, { timeout: 20000 });
      await wait(500);
      hist = await page.evaluate(() => window.getChatHistory());
      msg = hist.find((m) => String(m.timestamp) === T_FIX);
      if (!String((msg && msg.content) || '').includes('MOCK_FIXED_2')) throw new Error('刷新后改图内容丢失');
      // 会话消息来自 localStorage；页面 HTML 注入原图即可（_shotsData 仅内存已丢）
      await openFullscreen(page, 'v_s3_reloaded', HTML_ORIGINAL, K4, T_FIX);
      const loaded = await panelText(page, 'fullscreen');
      if (!loaded.includes('请加上一个蓝色边框') || !loaded.includes('回退后的新问题')) {
        throw new Error('刷新后会话消息未恢复：' + loaded.slice(0, 200));
      }
      const beforeCount = await panelMsgCount(page, 'fullscreen');
      const beforeHist = await page.evaluate(() => JSON.stringify(window.getChatHistory()));

      await clickUserAct(page, 'fullscreen', '请加上一个蓝色边框', 'edit');
      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await page.fill('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-input', '这条不应发出去');
      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-send');
      await page.waitForFunction(() => {
        const toast = document.getElementById('phymathia_toast');
        return !!(toast && String(toast.textContent || '').includes('之后改过图且已无法回退'));
      }, null, { timeout: 4000 });
      const afterCount = await panelMsgCount(page, 'fullscreen');
      if (afterCount !== beforeCount) throw new Error('缺快照编辑后消息数发生变化');
      const afterHist = await page.evaluate(() => JSON.stringify(window.getChatHistory()));
      if (afterHist !== beforeHist) throw new Error('缺快照编辑后消息内容发生变化');
      if (chatRequests.filter((r) => r.kind === 'qa').length !== qaBefore) throw new Error('缺快照编辑仍发出了请求');
    });

    // ===================== ④ 同会话多轮上下文 + 跨会话隔离 =====================
    const K5 = 'convHistory:slot:4';
    await step('④ 同会话第二轮带第一轮历史；另一会话首轮不含任何其他会话历史', async () => {
      await closeFullscreen(page);
      await openFullscreen(page, 'v_s4', HTML_S4, K5);
      await sendMessage(page, 'fullscreen', '历史问题甲是什么？');
      await waitForReply(page, 'fullscreen', '历史回答甲');
      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await sendMessage(page, 'fullscreen', '第二轮问题乙是什么？');
      await waitForReply(page, 'fullscreen', '第二轮回答乙');
      const qa2 = chatRequests.filter((r) => r.kind === 'qa')[qaBefore];
      if (!qa2) throw new Error('未捕获第二轮答疑请求');
      const msgs2 = qa2.payload.messages || [];
      if (msgs2.length < 4) throw new Error('第二轮请求缺少历史：messages=' + msgs2.length);
      if (!msgs2.some((m) => m.role === 'user' && String(m.content || '') === '历史问题甲是什么？')) {
        throw new Error('第二轮请求缺第一轮 user 历史');
      }
      if (!msgs2.some((m) => m.role === 'assistant' && String(m.content || '').includes('历史回答甲'))) {
        throw new Error('第二轮请求缺第一轮 assistant 历史');
      }
      if (!qa2.userText.includes('第二轮问题乙是什么？')) throw new Error('第二轮当前提问缺失');

      await page.click('.viz-phi-assist[data-scope="fullscreen"] .viz-phi-new');
      await page.waitForFunction(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        return !!(root && root.querySelectorAll('.viz-phi-msgs .viz-phi-msg').length === 0);
      }, null, { timeout: 4000 });
      const qaBeforeNew = chatRequests.filter((r) => r.kind === 'qa').length;
      await sendMessage(page, 'fullscreen', '独享问题丙是什么？');
      await waitForReply(page, 'fullscreen', '独享回答丙');
      const qaNew = chatRequests.filter((r) => r.kind === 'qa')[qaBeforeNew];
      if (!qaNew) throw new Error('未捕获新会话首轮请求');
      const msgsNew = qaNew.payload.messages || [];
      if (msgsNew.length !== 2) throw new Error('新会话首轮不应带其他会话历史：messages=' + msgsNew.length);
      if (qaNew.userText.includes('历史问题甲') || qaNew.userText.includes('历史回答甲') || qaNew.userText.includes('第二轮问题乙')) {
        throw new Error('新会话首轮请求混入了其他会话内容');
      }
    });

    // ===================== ⑤ 模板卡内容单 / 普通大图压缩 =====================
    const K6 = 'convTemplate:slot:5';
    await step('⑤ 模板卡提问只发内容单 JSON 与字段映射（不含 style/运行脚本）', async () => {
      await closeFullscreen(page);
      const spec = JSON.parse(readFileSync(new URL('./viz_spec_golden/oscillator-spring.json', import.meta.url), 'utf8'));
      const tplHtml = await page.evaluate((spec) => window.vizSpecRenderHtml(spec), spec);
      if (!tplHtml || !tplHtml.includes('vzSpecSource')) throw new Error('模板渲染失败');
      await openFullscreen(page, 'v_s5_tpl', tplHtml, K6);
      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await sendMessage(page, 'fullscreen', '模板图在讲什么？');
      await waitForReply(page, 'fullscreen', '模板回答');
      const req = chatRequests.filter((r) => r.kind === 'qa')[qaBefore];
      if (!req) throw new Error('未捕获模板卡答疑请求');
      const text = req.userText;
      if (!text.includes('内容单') || !text.includes('"template": "oscillator"')) throw new Error('模板请求缺内容单 JSON');
      if (!text.includes('内容单字段映射') || !text.includes('.vz-head h1') || !text.includes('title')) {
        throw new Error('模板请求缺字段映射');
      }
      if (/<style\b/i.test(text) || text.includes('paintRange') || text.includes('VZ_WORDS') || text.includes('vz-foot-note')) {
        throw new Error('模板请求混入了模板 style/运行脚本');
      }
      if (text.length > 20000) throw new Error('模板内容单上下文过长：' + text.length);
      const hint = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const el = root && root.querySelector('.viz-phi-source-hint');
        return { hidden: !el || el.hidden, text: el ? String(el.textContent || '') : '' };
      });
      if (!hint.hidden || hint.text) throw new Error('模板卡不应显示源码提示：' + JSON.stringify(hint));
    });

    const K7 = 'convBig:slot:6';
    await step('⑤ 普通大图提问发压缩/保重点文本（保 script、CSS 已省略）且面板显示提示行', async () => {
      await closeFullscreen(page);
      await openFullscreen(page, 'v_s5_big', HTML_BIG, K7);
      const qaBefore = chatRequests.filter((r) => r.kind === 'qa').length;
      await sendMessage(page, 'fullscreen', '大图在讲什么？');
      await waitForReply(page, 'fullscreen', '大图回答');
      const req = chatRequests.filter((r) => r.kind === 'qa')[qaBefore];
      if (!req) throw new Error('未捕获大图答疑请求');
      const text = req.userText;
      if (!text.includes('SCRIPT_KEEP_ME') || !text.includes('__LONG_SCRIPT_MARKER')) throw new Error('大图请求未保留 script 重点');
      if (!text.includes('样式表') || !text.includes('已省略')) throw new Error('大图请求未注明 CSS 已省略');
      if (!text.includes('已按重点') && !text.includes('源码过长')) throw new Error('大图请求缺保重点说明');
      if (text.includes('.filler-0{') || text.includes('.filler-100{')) throw new Error('大图请求仍塞入大量 CSS 填充');
      if (text.length > 60000) throw new Error('大图上下文超过保重点上限：' + text.length);
      const hint = await page.evaluate(() => {
        const root = document.querySelector('.viz-phi-assist[data-scope="fullscreen"]');
        const el = root && root.querySelector('.viz-phi-source-hint');
        return { hidden: !el || el.hidden, text: el ? String(el.textContent || '') : '' };
      });
      if (hint.hidden || hint.text !== '源码过长已省略部分，建议点选元素或截图') {
        throw new Error('源码提示行不符合预期：' + JSON.stringify(hint));
      }
    });

    // ===================== ⑥ 隔离与零报错 =====================
    await step('⑥ 隔离实例运行、控制台零报错', async () => {
      if (PORT === 5050 || srv.base.indexOf('127.0.0.1:' + PORT) < 0) {
        throw new Error('未运行在隔离实例上：' + srv.base);
      }
      const keys = await page.evaluate(() => Object.keys(localStorage)
        .filter((k) => k.indexOf('phymathia_viz_phi_') === 0));
      const expectedKey = 'phymathia_viz_phi_' + encodeURIComponent(K1);
      if (!keys.includes(expectedKey)) throw new Error('隔离实例 localStorage 未落盘会话键');
      if (pageErrors.length || consoleErrors.length) {
        throw new Error('页面错误：' + [...pageErrors, ...consoleErrors].slice(0, 4).join(' | '));
      }
    });

    await ctx.close();
  } finally {
    await browser.close().catch(() => {});
    srv.stop();
  }

  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed} ✓ / ${failed} ❌`);
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
