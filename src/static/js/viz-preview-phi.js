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

  // 2026-12-14：风格家族（data-vz-skin）跟随。主应用打开新窗口时 URL 带 skin，
  // 预览页是「跟随主应用当前家族」；查看器/快照页不传 skin，保留生成页烘焙的家族，
  // 不能被浏览器 localStorage 里的主应用家族覆盖（快照不是主应用）。
  // 复用换图（phymathia-viz-preview-load）会把本页切回「跟随主应用」——那是主应用推来的。
  let previewFollowSkin = !!String(window.__VIZ_PREVIEW_URL_SKIN || '');
  let previewLockedSkin = 'aurora';  // 非主应用来源时锁定的烘焙家族

  function previewSkinFromHtml(html) {
    const m = String(html || '').match(/<(?:html|body)\b[^>]*\bdata-vz-skin\s*=\s*["']?([a-z0-9_-]+)/i);
    return m ? m[1].toLowerCase() : '';
  }

  function previewKnownSkin(skin) {
    if (typeof vizThemeKnownSkin === 'function') {
      try { return vizThemeKnownSkin(skin); } catch (e) {}
    }
    const list = ['aurora', 'blueprint', 'inkstone', 'neon', 'candy'];
    return list.indexOf(skin) !== -1 ? skin : 'aurora';
  }

  function previewStoredSkin(theme) {
    if (typeof vizThemeCurrentSkin === 'function') {
      try { return previewKnownSkin(vizThemeCurrentSkin(theme)); } catch (e) {}
    }
    let fam = '';
    try {
      if (localStorage.getItem(STORAGE_KEY_THEME_SPLIT) === '1') {
        fam = localStorage.getItem(theme === 'light' ? STORAGE_KEY_STYLE_FAMILY_LIGHT : STORAGE_KEY_STYLE_FAMILY_DARK) || '';
      }
      if (!fam) fam = localStorage.getItem(STORAGE_KEY_STYLE_FAMILY) || '';
      if (!fam) fam = localStorage.getItem(STORAGE_KEY_NODE_SKIN) || '';
    } catch (e) { fam = ''; }
    return previewKnownSkin(fam);
  }

  function previewEntryFamily(theme) {
    // 主应用来源优先 URL；查看器/快照页没有 URL skin，保留生成页烘焙值（storage 只兜底）。
    const fromUrl = String(window.__VIZ_PREVIEW_ENTRY_SKIN || '');
    if (fromUrl) return previewKnownSkin(fromUrl);
    const baked = previewSkinFromHtml(window.__VIZ_PREVIEW_HTML);
    if (baked) return previewKnownSkin(baked);
    return previewStoredSkin(theme);
  }

  function previewCurrentSkin(theme) {
    // 打开后主应用换家族走 storage；查看器预览锁定进入时的烘焙家族，不被主应用带跑。
    return previewFollowSkin ? previewStoredSkin(theme) : previewLockedSkin;
  }

  function applyPreviewChromeTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    document.documentElement.setAttribute('data-theme', theme);
    applyPreviewFrameFilter();
  }

  // 2026-12-14（二）：生成页没有原生主题机制时（AI 图文页多为硬编码浅色），主应用靠
  // html[data-theme=dark] .viz-iframe.viz-theme-filtered 的反相滤镜兜底深色化。
  // 预览页用的是同一套 styles-panels 规则，这里补上同一个开关：只有 iframe 明确
  // 上报 has=false 且外壳是深色才挂类，切回浅色立即摘掉（规则本身也是 dark 限定）。
  let previewFrameNeedsFilter = null;  // null=未上报，true=自带主题机制，false=需滤镜

  function applyPreviewFrameFilter() {
    const frame = document.getElementById('vizFrame');
    if (!frame || !frame.classList || typeof frame.classList.toggle !== 'function') return;
    const on = previewCurrentTheme() === 'dark' && previewFrameNeedsFilter === false;
    frame.classList.toggle('viz-theme-filtered', on);
  }

  // 2026-12-14：外壳当前深浅（首帧来自 URL/head，之后由 storage 事件更新），
  // 供 iframe srcdoc 首帧烘焙用——别让可视化内容停在「生成时」的旧主题。
  function previewCurrentTheme() {
    const v = String(document.documentElement.getAttribute('data-theme') || '').toLowerCase();
    return (v === 'light' || v === 'dark') ? v : '';
  }

  function applyPreviewChromeFamily(skin) {
    const fam = previewKnownSkin(skin);
    const root = document.documentElement;
    if (fam === 'aurora') {
      // 切回默认族要摘属性，否则预览页会一直停在上一套材质（旧版只加不减）。
      root.removeAttribute('data-panel-skin');
      root.removeAttribute('data-node-skin');
    } else {
      root.setAttribute('data-panel-skin', fam);
      root.setAttribute('data-node-skin', fam);
    }
  }

  // 预览页专用第五座桥：iframe → 外壳上报 + 接收主应用推来的主题（2026-12-14）。
  // 不复用 render.js 的 _VIZ_THEME_BRIDGE——那座桥是主应用卡片/全屏共用的，改它会
  // 波及主应用；这里自含一份：上报仍走 phymathia-viz-theme，接收 phymathia-theme。
  //
  // 2026-12-14（二）：① 上报要等外壳先把主题推下来（pending）——生成页先在 DOMContentLoaded
  // 自报「自己生成时的深浅」，比父页 load 后的推主题还早，会把 ?theme=dark 顶回浅色；
  // ② 补一份「无原生主题机制」检测（与 render.js 同判据），父页据此给 iframe 挂
  // .viz-theme-filtered 走滤镜兜底——AI 生成的图文页多为硬编码浅色，主应用卡片靠
  // 这一层滤镜才显深色，预览页原来漏了，于是「URL 写 dark、内容还是白底」。
  const _VIZ_PREVIEW_THEME_BRIDGE = '<script>(function(){'
    + 'if(window.__pmVizThemeReport)return;window.__pmVizThemeReport=true;'
    + 'var last="",pending=true,has=false;'
    + 'var st=null;try{st=document.documentElement.getAttribute("data-theme");}catch(e){}'
    + 'function send(t){if(t!=="light"&&t!=="dark")return;if(t===last)return;last=t;'
    + 'try{window["parent"].postMessage({type:"phymathia-viz-theme",theme:t},"*");}catch(e){}}'
    + 'function applyT(t){if(t!=="light"&&t!=="dark")return;'
    + 'try{var h=document.documentElement,b=document.body;'
    + 'if(h)h.setAttribute("data-theme",t);if(b)b.setAttribute("data-theme",t);'
    + 'var bs=document.querySelectorAll("button,[class*=theme i],[id*=theme i]");'
    + 'for(var i=0;i<bs.length;i++){var q=bs[i],x=(q.textContent||"")+(q.title||"");'
    + 'if(t==="light"&&/🌙|暗|深色/.test(x)){q.click();return;}'
    + 'if(t==="dark"&&/☀️|亮|浅色/.test(x)){q.click();return;}}'
    + 'if(typeof window.applyTheme==="function"){window.applyTheme(t);}'
    + 'else if(typeof window.setTheme==="function"){window.setTheme(t);}'
    + '}catch(e){}}'
    // 风格家族：模板的 --vz-* token 按 data-vz-skin 选一套。第五桥自含一份，
    // 老页面里烘焙的主题桥可能还没有 applyS；只挂属性，不碰页面自己的配色。
    + 'function applyS(s){if(!s)return;try{document.documentElement.setAttribute("data-vz-skin",s);}catch(e){}}'
    + 'window.addEventListener("message",function(e){var d=e.data;'
    + 'if(!d||d.type!=="phymathia-theme")return;'
    + 'pending=false;applyT(d.theme);applyS(d.skin);detect();setTimeout(detect,60);});'
    + 'function native(){'
    + 'try{'
    + 'var nodes=document.querySelectorAll("button,[class*=theme i],[id*=theme i]");'
    + 'for(var i=0;i<nodes.length;i++){var x=(nodes[i].textContent||"")+(nodes[i].title||"");'
    + 'if(/🌙|☀️|深色|浅色|暗色|亮色|dark|light/i.test(x)){has=true;break;}}'
    + 'if(!has&&(typeof window.applyTheme==="function"||typeof window.setTheme==="function"||typeof window.toggleTheme==="function"))has=true;'
    + 'if(!has&&st)has=true;'
    + '}catch(e){}'
    + 'try{window["parent"].postMessage({type:"phymathia-viz-theme-native",has:has},"*");}catch(e){}'
    + '}'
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
    + 'function detect(){if(pending)return;send(attr()||lum());}'
    + 'var timer=0;function soon(){if(timer)return;timer=setTimeout(function(){timer=0;detect();},16);}'
    + 'function boot(){native();detect();}'
    + 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot);}else{boot();}'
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

  // 2026-12-14：把生成页烘焙的 data-theme 覆写成指定主题。新窗口首帧必须跟主应用
  // 当前深浅，否则第五座桥 detect() 会把 iframe 里的「生成时」主题上报、外壳闪回去。
  function previewHtmlWithTheme(html, theme) {
    if (theme !== 'light' && theme !== 'dark') return String(html || '');
    return String(html || '')
      .replace(/(<html\b[^>]*\bdata-theme\s*=\s*["']?)(light|dark)/i, (m, pre) => pre + theme)
      .replace(/(<body\b[^>]*\bdata-theme\s*=\s*["']?)(light|dark)/i, (m, pre) => pre + theme);
  }

  // 2026-12-14：把生成页烘焙的 data-vz-skin 覆写成主应用当前风格家族。刷新主页时
  // <viz-spec> 会按当前家族重渲染；不刷新时 _vizStore 里仍是生成时那份，必须在这里覆写，
  // 否则「刷新后才跟、不刷新不跟」。查看器/快照页没有 URL skin，传进来的就是烘焙值。
  function previewHtmlWithSkin(html, skin) {
    const s = previewKnownSkin(skin);
    return String(html || '')
      .replace(/(<html\b[^>]*\bdata-vz-skin\s*=\s*["']?)([a-z0-9_-]+)/i, (m, pre) => pre + s)
      .replace(/(<body\b[^>]*\bdata-vz-skin\s*=\s*["']?)([a-z0-9_-]+)/i, (m, pre) => pre + s);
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

  // 2026-12-14（二）：iframe 报「有没有原生主题机制」——没有就走滤镜兜底（同主应用口径，
  // 判据在桥接脚本 native() 里）。只认自己那只 iframe 的消息。
  function previewOnNativeReport(e) {
    const d = e && e.data;
    if (!d || d.type !== 'phymathia-viz-theme-native') return;
    const frame = document.getElementById('vizFrame');
    if (!frame || e.source !== frame.contentWindow) return;
    previewFrameNeedsFilter = !!d.has;
    applyPreviewFrameFilter();
  }
  window.addEventListener('message', previewOnNativeReport);

  // 2026-12-14：新窗口跟随主应用当前主题 + 风格家族。新窗口是独立 browsing context，
  // 但与主应用同源共享 localStorage；主应用 applyTheme()/applyStyleFamily() 写键后，
  // 这里收 storage 事件把「当前主题+家族」同步到外壳 + sandbox iframe，与全屏口径一致。
  // 不写回 localStorage（storage 事件只在别的文档写入时触发，本页写不会再回传）。
  // 账号垫片：非 default 账号的物理键带 u<id8>_ 前缀，事件 key 是物理键——
  // 比较前先剥前缀，逻辑键与物理键都认。e.key=null 是 clear()，也当一次全量同步。
  const PREVIEW_STATE_STORAGE_KEYS = [
    STORAGE_KEY_THEME, STORAGE_KEY_THEME_SPLIT,
    STORAGE_KEY_STYLE_FAMILY, STORAGE_KEY_STYLE_FAMILY_DARK,
    STORAGE_KEY_STYLE_FAMILY_LIGHT, STORAGE_KEY_NODE_SKIN,
  ];
  function previewStorageKeyMatches(key) {
    if (key === null) return true;
    if (PREVIEW_STATE_STORAGE_KEYS.indexOf(key) !== -1) return true;
    const prefix = (typeof ACCOUNT_LS_PREFIX === 'string') ? ACCOUNT_LS_PREFIX : '';
    if (!prefix || key.indexOf(prefix) !== 0) return false;
    return PREVIEW_STATE_STORAGE_KEYS.indexOf(key.slice(prefix.length)) !== -1;
  }
  function previewSyncMainState() {
    const theme = previewStoredTheme();
    const skin = previewCurrentSkin(theme);
    applyPreviewChromeTheme(theme);
    applyPreviewChromeFamily(skin);
    const frame = document.getElementById('vizFrame');
    if (frame && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage({ type: 'phymathia-theme', theme: theme, skin: skin }, '*');
      } catch (err) { /* iframe 尚未就绪，桥自身也会 detect */ }
    }
  }
  function previewOnMainStateChange(e) {
    // 查看器/快照来源（URL 无 skin）保持快照原貌：主应用在别的标签页切主题/换家族
    // 不该把「这份快照当时的样子」带跑。
    if (!previewFollowSkin) return;
    if (!e || !previewStorageKeyMatches(e.key)) return;
    previewSyncMainState();
  }
  window.addEventListener('storage', previewOnMainStateChange);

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
      if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') {
        return window.DOMPurify.sanitize(html);
      }
    } catch (e) { /* fall through to fail-closed plain text */ }
    return '<pre>' + String(source).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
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
  // 2026-12-14：单实例复用换图时归属跟着「一次性令牌」（__VIZ_PREVIEW_PAYLOAD_OWNER）
  // 走——换的是另一张卡，写回必须落到新卡片那条回答上。
  let previewOwner = null;
  try {
    if (window.__VIZ_PREVIEW_PAYLOAD_OWNER && typeof window.__VIZ_PREVIEW_PAYLOAD_OWNER === 'object') {
      previewOwner = window.__VIZ_PREVIEW_PAYLOAD_OWNER;
    } else {
      const rawOwner = sessionStorage.getItem('phymathia_viz_preview_owner');
      previewOwner = rawOwner ? JSON.parse(rawOwner) : null;
    }
  } catch (e) { previewOwner = null; }
  // 2026-12-16：会话按跨刷新稳定的 convKey（主应用槽位键）存，预览页由归属带过来；
  // viz-phi.js 的 _vizPhiConvKeyFor 优先读这里，换图后新 convKey 对应各自的旧会话。
  window.vizPhiConvKeyProvider = function () {
    return (previewOwner && previewOwner.convKey) ? String(previewOwner.convKey) : '';
  };

  // ===== 第 4 期（2026-12-16）：划词助手（预览窗内桥 → 预览页应答 / 本页 Φ / 转发查找） =====
  // 预览窗读不到按账号隔离的 localStorage：初始配置由主应用随令牌/交接消息带过来；
  // 设置页改动后主应用也会实时推最新配置过来。
  // 2026-12-16 口径：追问留在本页问常驻可视化 Φ（vizPhiAskSelection），不转发回主页面；
  // 只有「查找」还转发给 opener（查找面板在主应用/查看器里）。opener 不在时复制照常可用。
  let previewSelection = null;
  try {
    if (window.__VIZ_PREVIEW_PAYLOAD_SELECTION && typeof window.__VIZ_PREVIEW_PAYLOAD_SELECTION === 'object') {
      previewSelection = window.__VIZ_PREVIEW_PAYLOAD_SELECTION;
    } else {
      const rawSel = sessionStorage.getItem('phymathia_viz_preview_selection');
      previewSelection = rawSel ? JSON.parse(rawSel) : null;
    }
  } catch (e) { previewSelection = null; }

  function previewNormalizeSelection(raw) {
    const def = {
      enabled: true,
      readonly: false,
      actions: { followup: true, copy: true, search: true },
      defQ: '请把这段再展开讲讲',
      qLines: 3,
      canFollow: false,
      canSearch: false,
    };
    const src = (raw && typeof raw === 'object') ? raw : {};
    const acts = (src.actions && typeof src.actions === 'object') ? src.actions : {};
    return {
      enabled: src.enabled !== false,
      readonly: src.readonly === true,
      actions: {
        followup: acts.followup !== false,
        copy: acts.copy !== false,
        search: acts.search !== false,
      },
      defQ: String(src.defQ || def.defQ),
      qLines: (src.qLines === 1 || src.qLines === 5) ? src.qLines : 3,
      canFollow: src.canFollow !== false && raw != null,
      canSearch: src.canSearch !== false && raw != null,
    };
  }
  if (previewSelection) previewSelection = previewNormalizeSelection(previewSelection);

  function previewHasOpener() {
    try { return !!(window.opener && !window.opener.closed); } catch (e) { return false; }
  }
  function previewSelectionCfg() {
    const sel = previewNormalizeSelection(previewSelection);
    const opener = previewHasOpener();
    const localPhi = typeof window.vizPhiAskSelection === 'function';
    return {
      enabled: !!sel.enabled,
      readonly: !!sel.readonly,
      actions: { followup: sel.actions.followup, copy: sel.actions.copy, search: sel.actions.search },
      defQ: sel.defQ,
      qLines: sel.qLines,
      // 追问问本页常驻可视化 Φ：不依赖 opener；查找仍要 opener 的搜索面板。
      canFollow: !sel.readonly && sel.actions.followup && sel.canFollow && localPhi,
      canSearch: sel.actions.search && sel.canSearch && opener,
    };
  }
  function previewPushSelectionCfg() {
    try {
      const frame = document.getElementById('vizFrame');
      if (frame && frame.contentWindow) {
        frame.contentWindow.postMessage({ type: 'phymathia-viz-sel-cfg', cfg: previewSelectionCfg() }, '*');
      }
    } catch (e) {}
  }
  window.addEventListener('message', function (e) {
    const d = e && e.data;
    if (!d || typeof d !== 'object') return;
    const frame = document.getElementById('vizFrame');
    if (!frame || e.source !== frame.contentWindow) return;
    if (d.type === 'phymathia-viz-sel-query') {
      try { frame.contentWindow.postMessage({ type: 'phymathia-viz-sel-cfg', seq: d.seq, cfg: previewSelectionCfg() }, '*'); } catch (err) {}
      return;
    }
    if (d.type === 'phymathia-viz-sel-action') {
      if (d.action === 'followup') {
        // 2026-12-16：追问留在本页问常驻可视化 Φ，不转回主页面（opener 关了也能问）。
        if (typeof window.vizPhiAskSelection === 'function') {
          const r = window.vizPhiAskSelection(frame, String(d.text || ''));
          if (r === 'busy' && typeof window.showToast === 'function') window.showToast('Φ 正在回答上一条，请稍候');
          else if (r === 'unavailable' && typeof window.showToast === 'function') window.showToast('可视化助手未就绪');
        } else if (typeof window.showToast === 'function') {
          window.showToast('可视化助手未就绪');
        }
        return;
      }
      if (d.action === 'search') {
        const opener = window.opener;
        if (!opener || (typeof opener.closed === 'boolean' && opener.closed)) {
          if (typeof window.showToast === 'function') window.showToast('主页面已关闭，预览页只能复制选段');
          return;
        }
        try {
          opener.postMessage({
            type: 'phymathia-viz-preview-action',
            action: 'search',
            text: String(d.text || ''),
            owner: previewOwner,
          }, location.origin);
        } catch (err2) {
          if (typeof window.showToast === 'function') window.showToast('主页面已关闭，预览页只能复制选段');
        }
      }
      return;
    }
  });
  // 主应用设置页改动后实时推来最新配置
  window.addEventListener('message', function (e) {
    const d = e && e.data;
    if (!d || d.type !== 'phymathia-viz-preview-selection') return;
    try { if (!e.origin || e.origin !== location.origin) return; } catch (err) { return; }
    if (d.selection && typeof d.selection === 'object') {
      previewSelection = previewNormalizeSelection(d.selection);
      previewPushSelectionCfg();
    }
  });

  function applyPreviewHtml(rawHtml) {
    const frame = document.getElementById('vizFrame');
    const raw = String(rawHtml || '');
    window.__VIZ_PREVIEW_HTML = raw;
    // 2026-12-14：改图仍在当前主题/家族下进行，别让模型新页的自带主题把外壳/图带跑。
    const keepTheme = previewCurrentTheme() || previewThemeFromHtml(raw);
    // 查看器/快照页不跟随主应用家族：新页若带烘焙家族则更新锁定值（主应用来源锁定值不用）。
    if (!previewFollowSkin) {
      const baked = previewSkinFromHtml(raw);
      if (baked) previewLockedSkin = previewKnownSkin(baked);
    }
    const keepSkin = previewCurrentSkin(keepTheme);
    if (keepTheme) applyPreviewChromeTheme(keepTheme);
    applyPreviewChromeFamily(keepSkin);
    if (!frame) return;
    // 重渲染是新文档：原生态未知，先摘滤镜，等新桥重新上报再定。
    previewFrameNeedsFilter = null;
    try { frame.classList.remove('viz-theme-filtered'); } catch (e) {}
    // 模型返回的是净页（无桥）；重渲染必须补回四座桥，否则下一次点选/答疑失联。
    const bridges = String(window.__VIZ_PREVIEW_BRIDGES || '');
    const withBridges = bridges && typeof window.vizPhiAttachBridges === 'function'
      ? window.vizPhiAttachBridges(raw, bridges)
      : raw;
    frame.srcdoc = previewHtmlWithThemeReport(
      previewHtmlWithSkin(previewHtmlWithTheme(withBridges, keepTheme), keepSkin)
    );
  }

  // ===== 单实例复用：把新内容推给已开着的预览页（2026-12-14） =====
  // openVizNewTab 在已有预览页时不再开标签页，直接 postMessage 换图（同源宿主才收）。
  // 内容与 ?pt= 令牌同形（html + owner + theme + skin）；换图后 Φ 的会话/元素标签
  // 属于旧页面，必须清掉再挂。
  function previewApplyTitle(html) {
    try {
      const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      document.title = 'PhyMathia 可视化预览' + (m && m[1] ? ' · ' + m[1].trim().slice(0, 60) : '');
    } catch (e) { /* 标题只是装饰 */ }
  }

  function previewOnLoadPush(e) {
    const d = e && e.data;
    if (!d || d.type !== 'phymathia-viz-preview-load') return;
    try { if (!e.origin || e.origin !== location.origin) return; } catch (err) { return; }
    const html = String(d.html || '');
    if (!html) return;
    // 同一张图重复点「新窗口」：不重渲染（主应用负责把窗口带到前面）
    if (html === String(window.__VIZ_PREVIEW_HTML || '')) return;
    // 归属跟着换：Φ 改图要写回新卡片那条回答；convKey 决定会话存哪一条
    previewOwner = (d.owner && typeof d.owner === 'object')
      ? {
        vizId: String(d.owner.vizId || ''),
        timestamp: String(d.owner.timestamp || ''),
        moduleKey: String(d.owner.moduleKey || ''),
        convKey: String(d.owner.convKey || ''),
      }
      : null;
    if (d.selection && typeof d.selection === 'object') {
      previewSelection = previewNormalizeSelection(d.selection);
    }
    // 主应用推来的内容：切回「跟随主应用深浅/家族」口径
    previewFollowSkin = true;
    const theme = (d.theme === 'light' || d.theme === 'dark') ? d.theme : previewCurrentTheme();
    if (d.skin) {
      window.__VIZ_PREVIEW_URL_SKIN = String(d.skin);
      window.__VIZ_PREVIEW_ENTRY_SKIN = String(d.skin);
    }
    window.__VIZ_PREVIEW_ENTRY_THEME = theme;
    // 换图不清旧会话存储（2026-12-16）：只换内存挂载与 convKey；旧图会话留在
    // phymathia_viz_phi_<旧 convKey>，切回原图自动读回。停掉在途请求、重建挂载。
    try {
      const nextConvKey = String((d.owner && d.owner.convKey) || '');
      if (typeof window.vizPhiSwitchViz === 'function') {
        window.vizPhiSwitchViz('viz_preview', { convKey: nextConvKey });
      } else if (typeof window.vizPhiResetViz === 'function') {
        window.vizPhiResetViz('viz_preview');
      }
    } catch (err) {}
    try {
      window.__VIZ_PREVIEW_BRIDGES = (typeof vizPhiBridgeScriptsFrom === 'function')
        ? vizPhiBridgeScriptsFrom(html) : '';
    } catch (err) { window.__VIZ_PREVIEW_BRIDGES = ''; }
    // sessionStorage 通道拿到的成品自带四座桥；applyPreviewHtml 会再补一遍，
    // 先剥掉，避免同一座桥注入两次（重渲染口径与 Φ 改图一致）。
    const net = (typeof vizPhiStripBridges === 'function') ? vizPhiStripBridges(html) : html;
    previewApplyTitle(html);
    if (theme) applyPreviewChromeTheme(theme);
    applyPreviewHtml(net);
    // 反查原文/重复点击判定都按成品全文（带桥），与 boot 口径一致
    window.__VIZ_PREVIEW_HTML = html;
  }
  window.addEventListener('message', previewOnLoadPush);

  // 2026-12-18：跨窗口写回 ACK 等待器（先等主页面写回成功再应用预览，避免两边分叉）
  const _previewAckWaiters = new Map();
  let _previewAckSeq = 0;
  window.addEventListener('message', function (e) {
    const d = e && e.data;
    if (!d || (d.type !== 'phymathia-viz-phi-writeback-ack' && d.type !== 'phymathia-viz-phi-writeback-spec-ack')) return;
    try { if (!e.origin || e.origin !== location.origin) return; } catch (err) { return; }
    const reqId = d.reqId ? String(d.reqId) : '';
    let key = reqId;
    if (!key || !_previewAckWaiters.has(key)) {
      // 兼容不带 reqId 的旧主页面 ACK：按 type + timestamp 匹配最早一个等待者
      for (const [k, w] of _previewAckWaiters.entries()) {
        if (w.ackType === d.type && String(w.timestamp) === String(d.timestamp || '')) { key = k; break; }
      }
    }
    const waiter = key ? _previewAckWaiters.get(key) : null;
    if (!waiter) return;
    window.clearTimeout(waiter.timer);
    _previewAckWaiters.delete(key);
    waiter.resolve({ ok: !!d.ok, reason: String(d.reason || '') });
  });

  function _previewSendAndWaitAck(opener, payload, ackType, timeoutMs) {
    return new Promise((resolve) => {
      const reqId = 'wb_' + (++_previewAckSeq) + '_' + Date.now().toString(36);
      const timer = window.setTimeout(() => {
        if (_previewAckWaiters.has(reqId)) {
          _previewAckWaiters.delete(reqId);
          resolve({ ok: false, reason: 'writeback-timeout' });
        }
      }, timeoutMs > 0 ? timeoutMs : 3500);
      _previewAckWaiters.set(reqId, { ackType, timestamp: payload.timestamp, timer, resolve });
      try {
        opener.postMessage(Object.assign({}, payload, { reqId }), location.origin);
      } catch (e) {
        window.clearTimeout(timer);
        _previewAckWaiters.delete(reqId);
        resolve({ ok: false, reason: 'writeback-failed' });
      }
    });
  }

  // 供对比模式 / 写回失败后「仅在本页临时预览」调用（不改 __VIZ_PREVIEW_HTML 原文快照）
  window.vizPhiPreviewTempHtml = function (tempHtml) {
    const saved = window.__VIZ_PREVIEW_HTML;
    applyPreviewHtml(tempHtml);
    window.__VIZ_PREVIEW_HTML = saved;
  };

  window.vizPhiWriteBack = async function (vizId, nextHtml, fromHtml) {
    const timestamp = previewOwner && previewOwner.timestamp
      ? String(previewOwner.timestamp) : '';
    const opener = window.opener;
    if (!timestamp) {
      applyPreviewHtml(nextHtml);
      return { ok: true, target: 'preview', note: '已在本页改好；这个预览页不知道原回答，无法写回会话。' };
    }
    if (!opener || (typeof opener.closed === 'boolean' && opener.closed)) {
      applyPreviewHtml(nextHtml);
      return { ok: true, target: 'preview', note: '已在本页改好；主页面已关闭，无法写回会话——请回主页面再改。' };
    }
    const ack = await _previewSendAndWaitAck(opener, {
      type: 'phymathia-viz-phi-writeback',
      timestamp,
      html: String(nextHtml || ''),
      fromHtml: typeof fromHtml === 'string' ? fromHtml : String(window.__VIZ_PREVIEW_HTML || ''),
    }, 'phymathia-viz-phi-writeback-ack', 3500);
    if (!ack.ok) {
      return { ok: false, reason: ack.reason || 'writeback-failed', pendingLocalHtml: String(nextHtml || '') };
    }
    applyPreviewHtml(nextHtml);
    return { ok: true, target: 'opener', note: '已改好，并交回主页面写回会话。' };
  };

  // 第 3 步：内容单级改图。预览页自己载了 viz-spec.js，先等主页面写回 ACK 成功，
  // 再用同一模板重渲染本页，避免主页面失败时两边分叉。
  window.vizPhiWriteBackSpec = async function (vizId, fromSpec, toSpec) {
    let nextHtml = '';
    try {
      if (typeof vizSpecRenderHtml === 'function') nextHtml = vizSpecRenderHtml(toSpec);
    } catch (e) { nextHtml = ''; }
    if (!nextHtml) return { ok: false, reason: 'spec-invalid' };
    const timestamp = previewOwner && previewOwner.timestamp
      ? String(previewOwner.timestamp) : '';
    const opener = window.opener;
    if (!timestamp) {
      applyPreviewHtml(nextHtml);
      return { ok: true, target: 'preview', note: '已在本页改好；这个预览页不知道原回答，无法写回会话。' };
    }
    if (!opener || (typeof opener.closed === 'boolean' && opener.closed)) {
      applyPreviewHtml(nextHtml);
      return { ok: true, target: 'preview', note: '已在本页改好；主页面已关闭，无法写回会话——请回主页面再改。' };
    }
    const ack = await _previewSendAndWaitAck(opener, {
      type: 'phymathia-viz-phi-writeback-spec',
      timestamp,
      fromSpec,
      toSpec,
    }, 'phymathia-viz-phi-writeback-spec-ack', 3500);
    if (!ack.ok) {
      return { ok: false, reason: ack.reason || 'writeback-failed', pendingLocalHtml: nextHtml };
    }
    applyPreviewHtml(nextHtml);
    return { ok: true, target: 'opener', note: '已改好，并交回主页面写回会话。' };
  };

  function boot() {
    const frame = document.getElementById('vizFrame');
    const hint = document.getElementById('hint');
    const html = String(window.__VIZ_PREVIEW_HTML || '');
    // 外壳深浅/家族：head 已先按 URL 设过首帧；这里按同一真相源再落一次，兜住
    // 旧链接/无 URL 参数的情况。主应用来源跟随 storage，查看器来源锁烘焙家族。
    const entryTheme = previewEntryTheme(html);
    const entrySkin = previewEntryFamily(entryTheme);
    previewLockedSkin = entrySkin;
    applyPreviewChromeTheme(entryTheme);
    applyPreviewChromeFamily(entrySkin);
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
      if (m && m[1]) previewApplyTitle(html);
    } catch (e) { /* 标题只是装饰 */ }
    if (card) card.style.display = '';
    if (frame) {
      frame.style.display = '';
      // 新文档：原生态未知，先摘滤镜，等新桥 native() 上报再定。
      previewFrameNeedsFilter = null;
      try { frame.classList.remove('viz-theme-filtered'); } catch (e) {}
      // 2026-12-14：烘焙当前主题+家族 + load 后再推一次，双保险对齐主应用。
      // 2026-12-14（二）：推完再按外壳深浅重新评估一次滤镜（同主应用 load 后补发口径）。
      frame.addEventListener('load', function () {
        try {
          const t = previewCurrentTheme();
          const s = previewCurrentSkin(t);
          if (t) frame.contentWindow.postMessage({ type: 'phymathia-theme', theme: t, skin: s }, '*');
        } catch (err) { /* iframe 未就绪，桥自身也会 detect */ }
        applyPreviewFrameFilter();
        previewPushSelectionCfg();
      });
      frame.srcdoc = previewHtmlWithThemeReport(
        previewHtmlWithSkin(previewHtmlWithTheme(html, entryTheme), entrySkin)
      );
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
