// ===== Φ 可视化助手：viz-preview.html 轻量入口（2026-12-13，第 2.6 期） =====
// 新标签页只加载 config.js + viz-phi.js + 本文件，不加载整包 app.js。这里补四件事：
//   ① 把 sessionStorage 里的可视化 HTML 喂给 sandbox iframe；
//   ② 给 viz-phi.js 提供模型读取/发送的最小实现（同源 /api/models/chat）；
//   ③ 给答疑回复提供 Markdown/KaTeX 渲染与 toast；
//   ④ 让外壳深浅跟随生成页（初始 data-theme + iframe 内切换上报）。
// 元素选择/常驻 Φ/对话窗全部复用 viz-phi.js——这里不复制面板逻辑。
(function () {
  'use strict';

  // ===== 外壳深浅跟随可视化（2026-12-13 追加） =====
  // 生成页的深浅由它自己决定（常见 <html data-theme="dark">）。预览页只共享这一个
  // 状态：进入时按生成页默认值定外壳，之后 iframe 内切主题时由第五座桥上报。
  // 风格家族仍只在进入时读一次——图内切深浅不改 data-panel-skin / data-node-skin；
  // 也不写 localStorage（不能反过来改掉主应用下一次启动的主题）。
  function previewThemeFromHtml(html) {
    const m = String(html || '').match(/<(?:html|body)\b[^>]*\bdata-theme\s*=\s*["']?(light|dark)(?=["'\s>])/i);
    return m ? m[1].toLowerCase() : '';
  }

  function previewStoredTheme() {
    try {
      return localStorage.getItem(STORAGE_KEY_THEME) === 'light' ? 'light' : 'dark';
    } catch (e) { return 'dark'; }
  }

  function previewEntryTheme(html) {
    const fromHead = String(window.__VIZ_PREVIEW_ENTRY_THEME || '');
    if (fromHead === 'light' || fromHead === 'dark') return fromHead;
    return previewThemeFromHtml(html) || previewStoredTheme();
  }

  function previewEntryFamily(theme) {
    let fam = '';
    try {
      if (localStorage.getItem(STORAGE_KEY_THEME_SPLIT) === '1') {
        fam = localStorage.getItem(theme === 'light' ? STORAGE_KEY_STYLE_FAMILY_LIGHT : STORAGE_KEY_STYLE_FAMILY_DARK) || '';
      }
      if (!fam) fam = localStorage.getItem(STORAGE_KEY_STYLE_FAMILY) || '';
    } catch (e) { fam = ''; }
    return fam;
  }

  function applyPreviewChromeTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    document.documentElement.setAttribute('data-theme', theme);
  }

  function applyPreviewChromeFamily(theme) {
    const fam = previewEntryFamily(theme);
    if (fam && fam !== 'aurora') {
      document.documentElement.setAttribute('data-panel-skin', fam);
      document.documentElement.setAttribute('data-node-skin', fam);
    }
  }

  // 预览页专用第五座桥：只上报，不接收。不复用 render.js 的 _VIZ_THEME_BRIDGE——
  // 那座桥是主应用卡片/全屏共用的，改它会波及主应用；这里只需要 iframe → 外壳。
  const _VIZ_PREVIEW_THEME_BRIDGE = '<script>(function(){'
    + 'if(window.__pmVizThemeReport)return;window.__pmVizThemeReport=true;'
    + 'var last="";'
    + 'function send(t){if(t!=="light"&&t!=="dark")return;if(t===last)return;last=t;'
    + 'try{window["parent"].postMessage({type:"phymathia-viz-theme",theme:t},"*");}catch(e){}}'
    + 'function attr(){'
    + 'try{var h=document.documentElement,b=document.body;'
    + 'var v=(h&&h.getAttribute("data-theme"))||(b&&b.getAttribute("data-theme"))||"";'
    + 'v=String(v).toLowerCase();return(v==="light"||v==="dark")?v:"";}catch(e){return"";}}'
    + 'function bgNums(el){'
    + 'try{var nums=String(window.getComputedStyle(el).backgroundColor).match(/-?\\d*\\.?\\d+/g);'
    + 'if(!nums||nums.length<3)return null;'
    + 'var p=nums.map(function(x){return parseFloat(x);});'
    + 'if(p.length>3&&p[3]===0)return null;'
    + 'return p;}catch(e){return null;}}'
    + 'function lum(){'
    + 'try{var p=bgNums(document.body||document.documentElement);'
    + 'if(!p)p=bgNums(document.documentElement);'
    + 'if(!p)return"";'
    + 'var L=(0.2126*p[0]+0.7152*p[1]+0.0722*p[2])/255;'
    + 'return L>0.6?"light":(L<0.4?"dark":"");}catch(e){return"";}}'
    + 'function detect(){send(attr()||lum());}'
    + 'var timer=0;function soon(){if(timer)return;timer=setTimeout(function(){timer=0;detect();},16);}'
    + 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",detect);}else{detect();}'
    + 'window.addEventListener("load",detect);'
    + 'try{var mo=new MutationObserver(soon);'
    + 'mo.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","class","style"]});'
    + 'if(document.body)mo.observe(document.body,{attributes:true,attributeFilter:["data-theme","class","style"]});'
    + 'document.addEventListener("DOMContentLoaded",function(){'
    + 'if(document.body)mo.observe(document.body,{attributes:true,attributeFilter:["data-theme","class","style"]});'
    + 'detect();});'
    + '}catch(e){}'
    + 'document.addEventListener("click",function(ev){'
    + 'try{var t=ev.target;var p=t&&t.closest?t.closest("button,[class*=theme i],[id*=theme i],a"):null;if(!p)return;'
    + 'var txt=(p.textContent||"")+(p.title||"")+(p.getAttribute&&p.getAttribute("aria-label")||"");'
    + 'if(/🌙|☀️|深色|浅色|暗色|亮色|dark|light/i.test(txt)){setTimeout(detect,40);setTimeout(detect,240);}}catch(e){}'
    + '},true);'
    + '})();<\/script>';

  function previewHtmlWithThemeReport(html) {
    const s = String(html || '');
    if (!s || s.indexOf('__pmVizThemeReport') >= 0) return s;
    const add = _VIZ_PREVIEW_THEME_BRIDGE;
    if (/<\/body>/i.test(s)) return s.replace(/<\/body>/i, () => add + '</body>');
    if (/<\/html>/i.test(s)) return s.replace(/<\/html>/i, () => add + '</html>');
    return s + add;
  }

  function previewOnThemeReport(e) {
    const d = e && e.data;
    if (!d || d.type !== 'phymathia-viz-theme') return;
    if (d.theme !== 'light' && d.theme !== 'dark') return;
    const frame = document.getElementById('vizFrame');
    if (!frame || e.source !== frame.contentWindow) return;
    applyPreviewChromeTheme(d.theme);
  }
  window.addEventListener('message', previewOnThemeReport);

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const data = JSON.parse(raw);
      return data == null ? fallback : data;
    } catch (e) { return fallback; }
  }

  const SLOT_KEYS = {
    agent: 'agent_model',
    html: 'html_model',
    descriptor: 'descriptor_model',
    quiz: 'quiz_model',
    graph: 'graph_model',
    branch: 'branch_model',
  };

  function loadModels() {
    return {
      list: readJson('phymathia_user_models', []),
      active: readJson('phymathia_active_models', {}),
      groups: readJson('phymathia_model_group_keys', {}),
    };
  }

  function resolveModel(id) {
    if (!id) return null;
    const cfg = loadModels();
    const list = Array.isArray(cfg.list) ? cfg.list : [];
    const model = list.find((item) => item && item.id === id) || null;
    if (!model) return null;
    if (model.apiKey) return model;
    const groupKey = cfg.groups && cfg.groups[model.provider];
    return groupKey ? Object.assign({}, model, { apiKey: groupKey }) : model;
  }

  // 与 models.js 的 getActiveModelForRole / getSlotThinkingForRole 同口径（槽空跟随主槽）。
  window.getActiveModelForRole = function (role) {
    const cfg = loadModels();
    const active = cfg.active || {};
    return resolveModel(active[SLOT_KEYS[role] || 'descriptor_model']);
  };
  window.getSlotThinkingForRole = function (role) {
    const active = (loadModels().active) || {};
    if (active[SLOT_KEYS[role] || 'descriptor_model']) return active[role + '_thinking'] || '';
    if (role === 'agent') return '';
    return active.agent_thinking || '';
  };

  window.proxyChatWithModel = async function (model, body, signal) {
    const resp = await fetch('/api/models/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(Object.assign({
        provider: model.provider,
        api_key: model.apiKey,
        model: model.model,
        base_url: model.baseUrl,
        thinking: (body && body.thinking) || model.thinking || '',
        device_id: 'phymathia-viz-preview',
        session_bucket: (body && body.session_bucket) || 'phymathia-web',
      }, body || {})),
    });
    if (!resp.ok) {
      const detail = await resp.text();
      throw new Error('API ' + resp.status + ': ' + String(detail || '').slice(0, 200));
    }
    return resp;
  };

  // 答疑回复渲染：与主页面同一套 vendor（marked/DOMPurify/KaTeX auto-render）。
  window.renderMarkdown = function (text) {
    let source = String(text || '')
      .replace(/<(think|thinking|reasoning|thought)>[\s\S]*?<\/\s*\1\s*>/gi, '');
    const open = source.match(/<(think|thinking|reasoning|thought)>/i);
    if (open) source = source.slice(0, open.index);
    let html = source;
    try {
      if (window.marked && typeof window.marked.parse === 'function') html = window.marked.parse(source);
    } catch (e) { html = source; }
    try {
      if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') html = window.DOMPurify.sanitize(html);
    } catch (e) { /* 消毒器缺席：保留 marked 输出，文本来源是模型回答 */ }
    return html;
  };

  window.renderMath = function (el) {
    if (!el) return;
    try {
      if (typeof window.renderMathInElement === 'function') {
        window.renderMathInElement(el, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\[', right: '\\]', display: true },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      }
    } catch (e) { /* 公式渲染失败不影响文字回答 */ }
  };

  let toastTimer = 0;
  window.showToast = function (msg) {
    let el = document.getElementById('vizPreviewToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vizPreviewToast';
      el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:200000;'
        + 'padding:8px 16px;border-radius:10px;background:rgba(17,24,39,.92);color:#e8f1ff;'
        + 'font-size:13px;pointer-events:none;opacity:0;transition:opacity .18s ease;';
      document.body.appendChild(el);
    }
    el.textContent = String(msg || '');
    el.style.opacity = '1';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.style.opacity = '0'; }, 2600);
  };

  // viz-phi.js 的源码来源：预览页没有消息/商店，直接给这份 HTML。
  window.vizPhiHtmlProvider = function () {
    return String(window.__VIZ_PREVIEW_HTML || '');
  };

  // ===== 第 3 期：改图写回 =====
  // 预览页是独立窗口：改完先就地刷新预览，再把 HTML postMessage 给打开它的主页面
  // （主窗口写回归属消息并重渲染）。归属信息由 render.js 的 openVizNewTab 存进
  // sessionStorage（vizId + timestamp）；opener 不在时只改本页并如实告知。
  let previewOwner = null;
  try {
    const rawOwner = sessionStorage.getItem('phymathia_viz_preview_owner');
    previewOwner = rawOwner ? JSON.parse(rawOwner) : null;
  } catch (e) { previewOwner = null; }

  function applyPreviewHtml(rawHtml) {
    const frame = document.getElementById('vizFrame');
    const raw = String(rawHtml || '');
    window.__VIZ_PREVIEW_HTML = raw;
    // 新页自带默认深浅就跟过去；没有就保持当前外壳，等第五座桥上报。
    const nextTheme = previewThemeFromHtml(raw);
    if (nextTheme) applyPreviewChromeTheme(nextTheme);
    if (!frame) return;
    // 模型返回的是净页（无桥）；重渲染必须补回四座桥，否则下一次点选/答疑失联。
    const bridges = String(window.__VIZ_PREVIEW_BRIDGES || '');
    const withBridges = bridges && typeof window.vizPhiAttachBridges === 'function'
      ? window.vizPhiAttachBridges(raw, bridges)
      : raw;
    frame.srcdoc = previewHtmlWithThemeReport(withBridges);
  }

  window.vizPhiWriteBack = async function (vizId, nextHtml) {
    applyPreviewHtml(nextHtml);
    const timestamp = previewOwner && previewOwner.timestamp
      ? String(previewOwner.timestamp) : '';
    const opener = window.opener;
    if (!timestamp) {
      return { ok: true, target: 'preview', note: '已在本页改好；这个预览页不知道原回答，无法写回会话。' };
    }
    if (!opener || (typeof opener.closed === 'boolean' && opener.closed)) {
      return { ok: true, target: 'preview', note: '已在本页改好；主页面已关闭，无法写回会话——请回主页面再改。' };
    }
    try {
      opener.postMessage({
        type: 'phymathia-viz-phi-writeback',
        timestamp,
        html: String(nextHtml || ''),
      }, location.origin);
      return { ok: true, target: 'opener', note: '已改好，并交回主页面写回会话。' };
    } catch (e) {
      return { ok: false, reason: 'writeback-failed' };
    }
  };

  // 第 3 步：内容单级改图。预览页自己载了 viz-spec.js，先用同一模板重渲染本页，
  // 再把新旧内容单交给主页面写回回答消息；不重写整页 HTML。
  window.vizPhiWriteBackSpec = async function (vizId, fromSpec, toSpec) {
    let nextHtml = '';
    try {
      if (typeof vizSpecRenderHtml === 'function') nextHtml = vizSpecRenderHtml(toSpec);
    } catch (e) { nextHtml = ''; }
    if (!nextHtml) return { ok: false, reason: 'spec-invalid' };
    applyPreviewHtml(nextHtml);
    const timestamp = previewOwner && previewOwner.timestamp
      ? String(previewOwner.timestamp) : '';
    const opener = window.opener;
    if (!timestamp) {
      return { ok: true, target: 'preview', note: '已在本页改好；这个预览页不知道原回答，无法写回会话。' };
    }
    if (!opener || (typeof opener.closed === 'boolean' && opener.closed)) {
      return { ok: true, target: 'preview', note: '已在本页改好；主页面已关闭，无法写回会话——请回主页面再改。' };
    }
    try {
      opener.postMessage({
        type: 'phymathia-viz-phi-writeback-spec',
        timestamp,
        fromSpec,
        toSpec,
      }, location.origin);
      return { ok: true, target: 'opener', note: '已改好，并交回主页面写回会话。' };
    } catch (e) {
      return { ok: false, reason: 'writeback-failed' };
    }
  };

  function boot() {
    const frame = document.getElementById('vizFrame');
    const hint = document.getElementById('hint');
    const html = String(window.__VIZ_PREVIEW_HTML || '');
    // 外壳深浅跟生成页的默认值（head 已先设过一次，避免首帧闪错）；家族只在进入时
    // 读一次——之后 iframe 内怎么切深浅都不动 data-panel-skin / data-node-skin。
    const entryTheme = previewEntryTheme(html);
    applyPreviewChromeTheme(entryTheme);
    applyPreviewChromeFamily(entryTheme);
    // 成品 HTML 里带着四座桥；拆出来备用，改图重渲染时再注入（净页 → 可交互）。
    try {
      window.__VIZ_PREVIEW_BRIDGES = (typeof window.vizPhiBridgeScriptsFrom === 'function')
        ? window.vizPhiBridgeScriptsFrom(html) : '';
    } catch (e) { window.__VIZ_PREVIEW_BRIDGES = ''; }
    const card = document.getElementById('viz_preview');
    if (!html) {
      if (frame) frame.style.display = 'none';
      if (card) card.style.display = 'none';
      if (hint) hint.style.display = '';
      if (typeof window.showToast === 'function') window.showToast('没有拿到可视化内容，请回应用内重新点「新窗口」');
      return;
    }
    try {
      const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m && m[1]) document.title = 'PhyMathia 可视化预览 · ' + m[1].trim().slice(0, 60);
    } catch (e) { /* 标题只是装饰 */ }
    if (card) card.style.display = '';
    if (frame) {
      frame.style.display = '';
      frame.srcdoc = previewHtmlWithThemeReport(html);
    }
    if (hint) hint.style.display = 'none';
    // 等 defer 顺序里的 viz-phi.js 初始化完；再扫一次，保证 iframe 进 DOM 后立刻挂 Φ。
    setTimeout(() => {
      try { if (typeof window.vizPhiSyncMounts === 'function') window.vizPhiSyncMounts(); } catch (e) { /* 静态兜底 */ }
      try {
        // 桥可能在本页监听器就位前发过 ready；补一发 ping 拿错误列表/重建握手。
        const card = document.getElementById('viz_preview');
        const iframe = card && card.querySelector('.viz-iframe');
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'phymathia-viz-phi-cmd', op: 'ping' }, '*');
        }
      } catch (e) { /* 握手失败不影响后续点选 */ }
    }, 0);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
