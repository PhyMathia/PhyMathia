#!/usr/bin/env node
// 渲染态编辑 v2（Muya P3/P4/P6，2026-12-09）真机回归：隔离实例 + Playwright——
// ① 纯散文改动落盘；② 含公式节点保存后重开全屏公式仍在；③ 取消不落盘；
// ④ v1↔v2 开关切换后各自可用；⑤ 设置页「编辑方式」开关写键并影响分派。
// 另加 Ctrl+S 快存留编辑态、P4 指纹闸与快存后续签。
// 跑法：node scripts/verify_node_fs_muya.mjs      （约 1 分钟，全绿 exit 0）
// 隔离口径：scripts/lib/test_server.mjs（T415，端口先探后占），不碰 data/、不连 5050。
import { chromium } from 'playwright';
import { startIsolatedServer } from './lib/test_server.mjs';
import { resolveChromiumExecutable } from './lib/chromium.mjs';

const SID = 'sess_nfs_muya';
const BASE_MD = [
  '# Muya P3 回归',
  '',
  '第一段散文甲乙丙。',
  '',
  '<formula>E=mc^2</formula>',
  '',
  '| 列A | 列B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '```js',
  'console.log(1)',
  '```',
  '',
  '末尾段落。',
].join('\n');

let passed = 0;
let failed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed++;
    console.log('  ✗ ' + name + '\n      ' + String(e && e.message || e).split('\n').join('\n      '));
    if (process.env.NFS_DEBUG) {
      try { console.log('      html: ' + (await page.evaluate(() => (document.querySelector('.graph-node-fs-content') || {}).innerHTML || '')).slice(0, 900)); } catch (e2) { /* 没有全屏层 */ }
    }
  }
};
const must = (cond, msg, extra) => {
  if (cond) return;
  throw new Error(msg + (extra !== undefined ? '\n      ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
};

const srv = await startIsolatedServer({ port: 5096, label: 'phymathia-nfs-muya' });
process.on('exit', () => srv.stop());
const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(({ sid, content }) => {
  try {
    if (sessionStorage.getItem('__nfs_muya_seeded')) return;
    sessionStorage.setItem('__nfs_muya_seeded', '1');
    const now = Date.now();
    localStorage.setItem('phymathia_sessions', JSON.stringify({ [sid]: { id: sid, sessionId: sid, title: 'Muya P3 回归', createdAt: now, updatedAt: now } }));
    localStorage.setItem('phymathia_current_session', sid);
    localStorage.setItem('phymathia_graph_' + sid, JSON.stringify({
      customNodes: [{ id: 'n1', kind: 'module', label: 'P3 节点', timestamp: now, content }],
      connections: [], positions: { n1: { x: 200, y: 200 } },
    }));
    localStorage.setItem('phymathia_msgs_' + sid, JSON.stringify([]));
    localStorage.setItem('phymathia_onboarding_done', '1');
    localStorage.setItem('phymathia_node_edit_engine', 'muya');
  } catch (e) { /* ignore */ }
}, { sid: SID, content: BASE_MD });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));
await page.goto(srv.base, { waitUntil: 'domcontentloaded' });
await page.waitForFunction((sid) => typeof window.openNodeFullscreen === 'function' && typeof _graphState === 'function'
  && window.getCurrentSessionId() === sid, SID, { timeout: 30000 });
await page.waitForFunction(() => typeof _findGraphNode === 'function' && !!_findGraphNode('n1'), null, { timeout: 30000 });
await page.waitForTimeout(600);

const content = () => page.evaluate(() => String(_findGraphNode('n1').content || ''));
const engine = () => page.evaluate(() => (typeof nodeEditEngineMode === 'function' ? nodeEditEngineMode() : 'missing'));
const toastTextOf = () => page.evaluate(() => {
  const t = document.getElementById('phymathia_toast');
  if (!t) return '';
  const span = t.querySelector('.toast-msg-text');
  return String((span || t).textContent || '');
});
const openFullscreen = async () => {
  await page.evaluate(() => { closeNodeFullscreen(); openNodeFullscreen('n1'); });
  await page.waitForSelector('.graph-node-fs-content', { timeout: 15000 });
};
const openMuya = async () => {
  await openFullscreen();
  await page.evaluate(() => { openNodeFsEdit('n1'); });
  await page.waitForSelector('.graph-node-fs-content[contenteditable="true"]', { timeout: 15000 });
  await page.waitForFunction(() => !!window.Muya && !!(_nodeFsEditSession && _nodeFsEditSession.ready), null, { timeout: 15000 });
  await page.waitForTimeout(200);
};
const clickParaAndType = async (text) => {
  const p = page.locator('.graph-node-fs-content .ag-paragraph').filter({ hasText: '第一段散文甲乙丙。' }).first();
  await p.click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  await page.waitForTimeout(250);
};
const saveAndWaitExit = async () => {
  await page.click('.graph-node-fs-head-actions [data-node-fs-save]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
  await page.waitForTimeout(200);
};

// ============================================================
// ① 纯散文改动落盘（公式/表格原样带回）
// ============================================================
console.log('① v2 纯散文改动落盘');
await openMuya();
await step('开关与编辑器壳：v2 已接管，Muya 加载成功，v1 工具条不挂', async () => {
  const st = await page.evaluate(() => ({
    engine: (typeof _nodeFsEditSession !== 'undefined' && _nodeFsEditSession) ? _nodeFsEditSession.engine : null,
    ready: (typeof _nodeFsEditSession !== 'undefined' && _nodeFsEditSession) ? !!_nodeFsEditSession.ready : false,
    muya: typeof window.Muya,
    ag: document.querySelectorAll('.graph-node-fs-content .ag-paragraph').length,
    fmtV1: document.querySelectorAll('.nfs-fmt [data-fmt]').length,
    fmtV2: document.querySelectorAll('.nfs-fmt--muya [data-muya-fmt]').length,
    scoped: !!document.querySelector('.graph-node-fs-content.nfs-muya'),
    skin: !!document.querySelector('link[data-node-fs-muya-skin]'),
    hint: document.querySelector('.graph-node-fs-content').classList.contains('ag-show-quick-insert-hint'),
    langHint: getComputedStyle(document.documentElement).getPropertyValue('--i18n-input-language-identifier').trim(),
  }));
  must((await engine()) === 'muya', '开关读侧应为 muya', await engine());
  must(st.engine === 'v2' && st.ready, '会话应走 v2 且 ready', st);
  must(st.muya === 'function', 'window.Muya 应可用', st.muya);
  must(st.ag > 0, 'Muya 应渲染出段落块', st.ag);
  must(st.fmtV1 === 0, 'v2 不应挂 v1 格式工具条（data-fmt）', st.fmtV1);
  must(st.fmtV2 >= 5, 'v2 应挂自己的格式工具条', st.fmtV2);
  must(st.scoped, '编辑面应带 nfs-muya 皮肤作用域', st);
  must(st.skin, 'Muya 皮肤 CSS 应已懒加载', st);
  must(!st.hint, '没挂 QuickInsert 插件就不该留「@ 插入」提示', st);
  must(st.langHint.includes('输入语言标识'), 'Muya 占位文案没走中文词典：' + st.langHint);
});

await step('v2 命令按钮图标化：无中文文字、每枚都有 aria-label/title（字形钮除外）', async () => {
  const bad = await page.evaluate(() => {
    const out = [];
    const glyphs = { strong: 1, em: 1, del: 1, inline_code: 1 };
    const nodes = Array.from(document.querySelectorAll('.nfs-fmt--muya [data-muya-fmt], .nfs-fmt--muya [data-muya-block], .nfs-fmt--muya [data-muya-link]'));
    for (const b of nodes) {
      const name = b.getAttribute('data-muya-fmt') || b.getAttribute('data-muya-block') || ('link-' + b.getAttribute('data-muya-link'));
      const txt = String(b.textContent || '').replace(/\s+/g, '');
      if (/[\u4e00-\u9fa5]/.test(txt)) out.push(name + ':中文=' + txt);
      if (!String(b.getAttribute('aria-label') || '').trim()) out.push(name + ':缺aria-label');
      if (!String(b.getAttribute('title') || '').trim()) out.push(name + ':缺title');
      if (!glyphs[name] && !b.querySelector('svg')) out.push(name + ':缺图标');
    }
    return out;
  });
  must(bad.length === 0, 'v2 工具条里有非图标或缺标签的命令按钮', bad);
});
await step('真打字→保存：散文落盘，公式/表格/代码块逐字节保留', async () => {
  await clickParaAndType('补充。');
  must(await page.evaluate(() => !!(_nodeFsEditSession && _nodeFsEditSession.dirty)), '打字后应标脏');
  await saveAndWaitExit();
  const saved = await content();
  must(saved.includes('第一段散文甲乙丙。补充。'), '新文字应写回节点', saved);
  must(saved.includes('<formula>E=mc^2</formula>'), '公式应逐字节还原', saved);
  must(saved.includes('| 列A | 列B |\n| --- | --- |\n| 1 | 2 |'), '表格应逐字节还原', saved);
  must(saved.includes('```js\nconsole.log(1)\n```'), '代码块应保留', saved);
  const st = await page.evaluate(() => ({ ce: document.querySelector('.graph-node-fs-content').getAttribute('contenteditable'), loading: document.querySelector('.graph-node-fs-content').getAttribute('data-editing-loading') }));
  must(st.ce == null && st.loading == null, '退出后应摘掉编辑标记', st);
});
await step('重开全屏：公式仍渲染（不是哨兵/纯文本）', async () => {
  await openFullscreen();
  const k = await page.evaluate(() => document.querySelectorAll('.graph-node-fs-content .katex').length);
  must(k >= 1, '重开全屏应渲染出 KaTeX', k);
  const raw = await page.evaluate(() => document.querySelector('.graph-node-fs-content').innerHTML);
  must(!raw.includes('PHY0') && !raw.includes('<formula>'), '重开后不应残留哨兵或裸 formula 标签', raw.slice(0, 300));
});

// ============================================================
// ①b v2 工具条与皮肤（P5）
// ============================================================
console.log('①b v2 工具条与皮肤');
await openMuya();
await step('皮肤变量接令牌：深浅两套主题下 --themeColor/--editorColor 跟随', async () => {
  const prev = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'dark');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { if (typeof applyTheme === 'function') applyTheme(t); }, theme);
    await page.waitForTimeout(450);
    const st = await page.evaluate(() => {
      const c = document.querySelector('.graph-node-fs-content');
      const cs = getComputedStyle(c);
      const root = getComputedStyle(document.documentElement);
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        themeColor: cs.getPropertyValue('--themeColor').trim(),
        editorColor: cs.getPropertyValue('--editorColor').trim(),
        selection: cs.getPropertyValue('--selectionColor').trim(),
        link: cs.getPropertyValue('--linkColor').trim(),
        accent: root.getPropertyValue('--accent').trim(),
        text: root.getPropertyValue('--text-primary').trim(),
      };
    });
    must(st.theme === theme, '主题没切到 ' + theme, st);
    must(st.themeColor && st.themeColor === st.accent, theme + ' 下 --themeColor 没跟 --accent', st);
    must(st.editorColor && st.editorColor === st.text, theme + ' 下 --editorColor 没跟 --text-primary', st);
    must(st.selection && st.link, theme + ' 下选区/链接色缺', st);
  }
  await page.evaluate((t) => { if (typeof applyTheme === 'function') applyTheme(t); }, prev);
  await page.waitForTimeout(450);
});
await step('加粗：选字→按下态回显→再点取消', async () => {
  const p = page.locator('.graph-node-fs-content .ag-paragraph').filter({ hasText: '第一段散文甲乙丙。' }).first();
  await p.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.click('.nfs-fmt--muya [data-muya-fmt="strong"]');
  await page.waitForTimeout(150);
  const md1 = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(md1.includes('**第一段散文甲乙丙。补充。**'), '加粗没写进模型：' + md1);
  const pressed = await page.evaluate(() => document.querySelector('.nfs-fmt--muya [data-muya-fmt="strong"]').getAttribute('aria-pressed'));
  must(pressed === 'true', '加粗按下态没回显：' + pressed);
  await page.click('.nfs-fmt--muya [data-muya-fmt="strong"]');
  await page.waitForTimeout(150);
  const md2 = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(!md2.includes('**第一段散文甲乙丙。补充。**'), '再点没取消加粗：' + md2);
});
await step('链接：输地址成链→按下态回显→再点拆链', async () => {
  const p = page.locator('.graph-node-fs-content .ag-paragraph').filter({ hasText: '第一段散文甲乙丙。' }).first();
  await p.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.click('.nfs-fmt--muya [data-muya-fmt="link"]');
  must(await page.locator('.nfs-fmt--muya .nfs-fmt-link').isVisible(), '链接地址行没展开');
  await page.fill('.nfs-fmt--muya .nfs-fmt-url', 'example.com');
  await page.click('.nfs-fmt--muya [data-muya-link="ok"]');
  await page.waitForTimeout(200);
  const md = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(md.includes('[第一段散文甲乙丙。补充。](https://example.com)'), '链接没写进模型：' + md);
  const pressed = await page.evaluate(() => document.querySelector('.nfs-fmt--muya [data-muya-fmt="link"]').getAttribute('aria-pressed'));
  must(pressed === 'true', '链接按下态没回显：' + pressed);
  await page.click('.nfs-fmt--muya [data-muya-fmt="link"]');
  await page.waitForTimeout(200);
  const md2 = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(!md2.includes('https://example.com'), '再点没拆链：' + md2);
});
await step('段落类型与分隔线：正文↔标题 2 下拉回显，分隔线可插入', async () => {
  const p = page.locator('.graph-node-fs-content .ag-paragraph').filter({ hasText: '第一段散文甲乙丙。' }).first();
  await p.click();
  await page.selectOption('.nfs-fmt--muya .nfs-fmt-block', 'heading 2');
  await page.waitForTimeout(200);
  let md = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(md.includes('## 第一段散文甲乙丙。补充。'), '没切成标题 2：' + md);
  const val = await page.evaluate(() => document.querySelector('.nfs-fmt--muya .nfs-fmt-block').value);
  must(val === 'heading 2', '标题档没回显：' + val);
  await page.selectOption('.nfs-fmt--muya .nfs-fmt-block', 'paragraph');
  await page.waitForTimeout(200);
  md = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(!/^## /m.test(md) && md.includes('第一段散文甲乙丙。补充。'), '切回正文失败：' + md);
  await page.locator('.graph-node-fs-content .ag-paragraph').filter({ hasText: '第一段散文甲乙丙。' }).first().click();
  await page.click('.nfs-fmt--muya [data-muya-block="hr"]');
  await page.waitForTimeout(200);
  md = await page.evaluate(() => _nodeFsEditSession.muya.getMarkdown());
  must(/^---$/m.test(md), '分隔线没插入：' + md);
});
await step('工具条改动一律不落盘：取消后正文与进入前逐字节一致', async () => {
  const before = await content();
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
  must((await content()) === before, '工具条试改后取消，正文应原样不动');
});

// ============================================================
// ② 取消不落盘
// ============================================================
console.log('② v2 取消不落盘');
await step('取消：打字后点取消，节点正文与进入前逐字节一致', async () => {
  const before = await content();
  await openMuya();
  await clickParaAndType('不要我');
  must(await page.evaluate(() => !!(_nodeFsEditSession && _nodeFsEditSession.dirty)), '打字后应标脏');
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
  must((await content()) === before, '取消后正文应原样不动');
});

// ============================================================
// ③ Ctrl+S 快存留编辑态 + Esc 三选条
// ============================================================
console.log('③ v2 Ctrl+S 快存');
await step('Ctrl+S：写回节点但留在编辑态，提示「仍在编辑」', async () => {
  await openMuya();
  await clickParaAndType('快存甲');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(600);
  const st = await page.evaluate(() => ({
    editing: !!document.querySelector('.graph-node-fs-content[contenteditable="true"]'),
    saved: String(_findGraphNode('n1').content || ''),
  }));
  must(st.editing, '快存后应留在编辑态');
  must(st.saved.includes('第一段散文甲乙丙。补充。快存甲'), '快存应写回节点', st.saved);
  must((await toastTextOf()).includes('仍在编辑'), '提示应说清还在编辑：' + await toastTextOf());
});
await step('Esc 有改动弹三选条：放弃修改→退出且正文回快存前', async () => {
  const before = await content();
  await clickParaAndType('乙');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.graph-node-fs-edit-confirm', { timeout: 3000 });
  await page.click('.graph-node-fs-edit-confirm [data-c="discard"]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
  must((await content()) === before, '放弃修改应回到快存后的正文');
});

// ============================================================
// ③b P4 安全闸：开窗指纹对账 + 快存后续签
// ============================================================
console.log('③b P4 指纹闸与快存续签');
await step('编辑期间原文被别处更新：保存拒写，正文停在外部版本、仍留在编辑态', async () => {
  await openMuya();
  await clickParaAndType('指纹闸甲');
  // 模拟另一个端保存/重新生成：节点与 custom 轨的 content 同时被改
  await page.evaluate(() => {
    const n = _findGraphNode('n1');
    const next = String(n.content || '') + '\n\n外部更新标记';
    n.content = next;
    const entry = ((_graphState().customNodes) || []).find(x => x && x.id === 'n1');
    if (entry) entry.content = next;
  });
  const before = await content();
  await page.click('.graph-node-fs-head-actions [data-node-fs-save]');
  await page.waitForTimeout(500);
  const st = await page.evaluate(() => ({
    editing: !!document.querySelector('.graph-node-fs-content[contenteditable="true"]'),
    saved: String(_findGraphNode('n1').content || ''),
  }));
  must(st.editing, '指纹不符不该退出编辑');
  must(st.saved === before, '指纹不符却写回了：' + st.saved);
  must((await toastTextOf()).includes('更新'), '提示应说原文有更新：' + await toastTextOf());
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
});
await step('Ctrl+S 快存后续签：再改再快存，第二次仍能写回（不误判指纹）', async () => {
  await openMuya();
  await clickParaAndType('续签甲');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(500);
  await clickParaAndType('续签乙');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(600);
  const saved = await content();
  must(saved.includes('续签甲') && saved.includes('续签乙'), '两次快存都应写回：' + saved);
  const editing = await page.evaluate(() => !!document.querySelector('.graph-node-fs-content[contenteditable="true"]'));
  must(editing, '第二次快存后应仍在编辑态');
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
});

// ============================================================
// ④ v1↔v2 开关切换
// ============================================================
console.log('④ v1↔v2 开关');
await step('切到 v1：工具条挂上、Muya 不接管，保存仍可用', async () => {
  await page.evaluate(() => { _nodeFsEditEngineSet('v1'); });
  must((await engine()) === 'v1', '开关应读回 v1');
  await openFullscreen();
  await page.evaluate(() => { openNodeFsEdit('n1'); });
  await page.waitForSelector('.graph-node-fs-content[contenteditable="true"]', { timeout: 8000 });
  await page.waitForSelector('.nfs-fmt [data-fmt]', { timeout: 8000 });
  const st = await page.evaluate(() => ({
    engine: (typeof _nodeFsEditSession !== 'undefined' && _nodeFsEditSession) ? _nodeFsEditSession.engine : null,
    fmt: document.querySelectorAll('.nfs-fmt [data-fmt]').length,
  }));
  must(st.engine !== 'v2', 'v1 会话不应走 v2', st);
  must(st.fmt > 0, 'v1 应挂格式工具条', st.fmt);
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
});
await step('切回 v2：下一次开编辑重新走 Muya（v1 代码不删）', async () => {
  await page.evaluate(() => { _nodeFsEditEngineSet('muya'); });
  must((await engine()) === 'muya', '开关应读回 muya');
  await openMuya();
  const st = await page.evaluate(() => ({
    engine: (typeof _nodeFsEditSession !== 'undefined' && _nodeFsEditSession) ? _nodeFsEditSession.engine : null,
    ag: document.querySelectorAll('.graph-node-fs-content .ag-paragraph').length,
  }));
  must(st.engine === 'v2' && st.ag > 0, '切回后应重新走 v2', st);
  await page.click('.graph-node-fs-head-actions [data-node-fs-cancel]');
  await page.waitForFunction(() => !document.querySelector('.graph-node-fs-content[contenteditable="true"]'), null, { timeout: 8000 });
});

// ============================================================
// ⑤ 设置页「编辑方式」开关（P6）
// ============================================================
console.log('⑤ 设置页编辑方式开关');
await step('设置页「编辑方式」：显示当前偏好，切换写键并影响下一次分派', async () => {
  // 新装/无模型时首屏会弹模型向导，遮罩会拦住设置页开关的真实点击；先按用户「跳过」。
  await page.evaluate(() => {
    const ov = document.getElementById('modelWizardOverlay');
    if (ov && ov.classList.contains('show') && typeof modelWizardSkip === 'function') modelWizardSkip();
  });
  await page.evaluate(() => { closeNodeFullscreen(); openSettingsDrawer(); settingsSelectTab('edit'); });
  await page.waitForSelector('#settingsContent .settings-switch-row .settings-switch-track', { timeout: 8000 });
  const checked = () => page.evaluate(() => {
    const input = document.querySelector('#settingsContent .settings-switch-row input[type="checkbox"]');
    return !!(input && input.checked);
  });
  const stored = () => page.evaluate(() => localStorage.getItem('phymathia_node_edit_engine'));
  must(await checked(), '设置页应显示 v2 已开（种子键 muya）');
  await page.click('#settingsContent .settings-switch-row .settings-switch-track');
  await page.waitForTimeout(250);
  must((await engine()) === 'v1', '关掉开关后读侧应回 v1');
  must((await stored()) === 'v1', '关掉后应写 v1', await stored());
  must(!(await checked()), '关掉后开关应回未勾选');
  await page.click('#settingsContent .settings-switch-row .settings-switch-track');
  await page.waitForTimeout(250);
  must((await engine()) === 'muya', '再开应回 muya');
  must((await stored()) === 'muya', '再开应写 muya', await stored());
  must(await checked(), '再开后开关应回勾选');
  await page.evaluate(() => { closeSettingsDrawer(); });
});

await step('全程无页面脚本报错', async () => {
  must(pageErrors.length === 0, '页面脚本报错：' + pageErrors.join(' | '));
});

console.log('\n渲染态编辑 Muya P3/P4/P6 回归：' + passed + ' ✓ / ' + failed + ' ✗');
await browser.close();
srv.stop();
if (failed) process.exit(1);
