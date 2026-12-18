// ====== 可视化卡片 (iframe sandbox) ======
const _vizStore = {};        // vizId -> htmlContent（含桥接脚本），供全屏/复制/新窗口使用
const _vizSlotKeys = {};     // 渲染上下文+代码块序号 -> vizId：流式期间同一消息反复重渲染时复用同一 id
const _vizContentIndex = {}; // 内容 hash -> vizId：跨渲染去重（切回会话重放历史时不重复占用内存）
const _vizHashOfId = {};     // vizId -> 当前内容 hash：覆盖更新时同步修正 _vizContentIndex
const _vizLastUsed = {};     // vizId -> 最近使用时间戳，LRU 清理依据
// vizId -> { timestamp, moduleKey, convKey }：这张卡是哪条助手消息渲染出来的。
// Φ 可视化助手要按 vizId 反查原文（答疑上下文 / 后续改图写回）；同一条消息在
// 画布与节点全屏各渲染一次时这三项相同，覆盖写无害。
// _vizConvKey[vizId] 记「首个」convKey（= _vizCardForContent 的 slotKey，跨刷新
// 稳定）：同内容去重共用同一 vizId 时沿用它，不让后来的槽位覆盖（2026-12-16）。
const _vizOwner = {};
const _vizConvKey = {};
let _vizSeq = 0;
const VIZ_STORE_MAX_ENTRIES = 60;    // 常驻上限（页面同时可见的卡片远少于此）
const VIZ_PRUNE_MIN_AGE_MS = 60000;  // 保护期：刚生成、innerHTML 尚未挂到 DOM 的条目不会被误删

// ====== 可视化新窗口：单实例复用（2026-12-14） ======
// 同一来源只留一个 /viz-preview.html 标签页：已有预览页就「跳过去」而不是再开一个。
// ① 本次会话里开过、窗口引用还在 → postMessage 换内容 + focus，不重载；
// ② 主页面刷新过（引用丢了）→ 按窗口名复用已存在的标签页，内容经 localStorage
//    一次性令牌交接（sessionStorage 只在新建标签页那一刻被复制，之后主应用的
//    写入不会同步过去，复用重载只能靠令牌）。
// 只看主应用：查看器（.app-container 缺席）storage 是内存门面，交不出内容，仍走 _blank。
const VIZ_PREVIEW_WINDOW_NAME = 'phymathia_viz_preview';
const VIZ_PREVIEW_PAYLOAD_PREFIX = 'phymathia_viz_preview_payload_';
let _vizPreviewWin = null;
let _vizPreviewPayloadSeq = 0;

function _vizHash(s) {
  // 双 32 位哈希拼成 64 位：单个 32 位在数百条目下碰撞概率不可忽略，
  // 复用到错误 id 会把旧内容渲染进新卡片
  let h1 = 5381, h2 = 52711;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + c) >>> 0;
    h2 = ((h2 << 5) + h2 + c) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

// 清理 _vizStore：删除「已不在 DOM 且超过保护期」的条目；超过上限时按最久未用强制淘汰不在 DOM 的条目
function pruneVizStore() {
  const now = Date.now();
  const ids = Object.keys(_vizStore);
  const notInDom = id => !document.getElementById(id);
  const byAge = (a, b) => (_vizLastUsed[a] || 0) - (_vizLastUsed[b] || 0);
  const doomed = new Set(ids.filter(id => notInDom(id) && now - (_vizLastUsed[id] || 0) > VIZ_PRUNE_MIN_AGE_MS));
  const overflow = ids.length - VIZ_STORE_MAX_ENTRIES;
  if (overflow > 0) {
    for (const id of ids.filter(id => !doomed.has(id) && notInDom(id)).sort(byAge)) {
      doomed.add(id);
      if (doomed.size >= overflow) break;
    }
  }
  if (!doomed.size) return;
  for (const id of doomed) {
    delete _vizStore[id];
    delete _vizLastUsed[id];
    const h = _vizHashOfId[id];
    if (h && _vizContentIndex[h] === id) delete _vizContentIndex[h];
    delete _vizHashOfId[id];
    delete _vizOwner[id];
    delete _vizConvKey[id];
    // 内容单登记与 _vizStore 同寿：不留一张已淘汰卡的旧 spec/meta。
    if (typeof _vizSpecCardMeta === 'object' && _vizSpecCardMeta) delete _vizSpecCardMeta[id];
  }
  for (const k in _vizSlotKeys) if (doomed.has(_vizSlotKeys[k])) delete _vizSlotKeys[k];
}

function _escapeAttr(str) {
  return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _decodeHTMLEntities(str) {
  const ta = document.createElement('textarea');
  ta.innerHTML = str;
  return ta.value;
}

function _sanitizeMarkdownHtml(html) {
  const protectPlaceholders = (marker, attr) => {
    const re = new RegExp(`<!--${marker}_(\\d+)-->`, 'g');
    html = html.replace(re, `<span data-phymathia-${attr}="$1"></span>`);
  };
  protectPlaceholders('MATH_PLACEHOLDER', 'math');
  protectPlaceholders('MERMAID_PLACEHOLDER', 'mermaid');
  // 内容单占位（2026-12-13）：注释在 DOMPurify 里会被剥掉，先换成可保留的空 span。
  protectPlaceholders('VIZ_SPEC_PLACEHOLDER', 'vizspec');

  if (window.DOMPurify) {
    html = DOMPurify.sanitize(html, {
      ADD_ATTR: ['target', 'data-phymathia-math', 'data-phymathia-mermaid', 'data-phymathia-vizspec'],
    });
  } else {
    // 消毒器缺席时 fail-closed：剥标签后按纯文本转义展示，避免不完整正则过滤被绕过
    html = '<pre>' + escapeHtml(String(html || '').replace(/<[^>]*>/g, '')) + '</pre>';
  }

  html = html.replace(/<span data-phymathia-math="(\d+)"><\/span>/g, '<!--MATH_PLACEHOLDER_$1-->');
  html = html.replace(/<span data-phymathia-mermaid="(\d+)"><\/span>/g, '<!--MERMAID_PLACEHOLDER_$1-->');
  html = html.replace(/<span data-phymathia-vizspec="(\d+)"><\/span>/g, '<!--VIZ_SPEC_PLACEHOLDER_$1-->');
  return html;
}

function _sanitizeVizHtml(html) {
  // 移除对 parent/top/window.open 的危险引用，保留正常脚本
  return html
    .replace(/\bparent\s*\./g, '/* removed */.')
    .replace(/\btop\s*\./g, '/* removed */.')
    .replace(/\bwindow\[["']parent["']\]/g, '/* removed */')
    .replace(/\bwindow\[["']top["']\]/g, '/* removed */')
    .replace(/\bwindow\.open\s*\(/g, '/* removed */(')
    .replace(/\bwindow\.close\s*\(/g, '/* removed */(');
}

function buildVizCard(htmlContent, vizId, owner) {
  const safe = _sanitizeVizHtml(htmlContent);
  // 注入公式桥接 + 主题桥接脚本（在 sanitize 之后，避免被清理）：
  // 公式桥接：iframe 与主页面 KaTeX 隔离，统一注入本地 KaTeX auto-render，
  // 保证可视化内 $...$/$$...$$/\(..\)/\[...\] 公式确定性地渲染（不再取决于
  // 该次生成是否碰巧自带 CDN 数学库）；主题桥接：监听父页面主题切换消息 +
  // 加载时读取父主题，设置 data-theme 并尝试调用页面内主题机制
  // 注意：必须用函数形式的 replace——字符串替换里 $$ 是特殊模式（转义为单个 $），
  // 会把桥接脚本的 $$ 定界符吞掉一个，导致可视化内公式全部渲染失败
  let finalHtml = safe.replace(/<\/head>/i, () => _VIZ_MATH_BRIDGE + _VIZ_THEME_BRIDGE + _VIZ_CHECK_BRIDGE + _VIZ_PHI_BRIDGE + _VIZ_SELECTION_BRIDGE + '</head>');
  if (finalHtml === safe) {
    finalHtml = safe.replace(/<\/body>/i, () => _VIZ_MATH_BRIDGE + _VIZ_THEME_BRIDGE + _VIZ_CHECK_BRIDGE + _VIZ_PHI_BRIDGE + _VIZ_SELECTION_BRIDGE + '</body>');
  }
  if (finalHtml === safe) {
    finalHtml = safe + _VIZ_MATH_BRIDGE + _VIZ_THEME_BRIDGE + _VIZ_CHECK_BRIDGE + _VIZ_PHI_BRIDGE + _VIZ_SELECTION_BRIDGE;
  }
  _vizStore[vizId] = finalHtml;  // 保存（含桥接脚本）供全屏/复制/新标签页使用
  _vizLastUsed[vizId] = Date.now();
  if (owner) {
    const convKey = String(owner.convKey || '');
    _vizOwner[vizId] = {
      timestamp: String(owner.timestamp || ''),
      moduleKey: String(owner.moduleKey || ''),
      convKey,
    };
    // 同内容去重共用 vizId 时沿用首个归属的 convKey，别被后来的槽位覆盖。
    if (convKey && !_vizConvKey[vizId]) _vizConvKey[vizId] = convKey;
  }

  const isTall = safe.length > 8000 || /canvas|svg|three|chart|d3/i.test(safe);
  const heightClass = isTall ? ' viz-iframe-tall' : '';

  // 使用占位 iframe，通过 JS 动态设置 srcdoc 避免属性转义问题。
  // srcdoc 的写入时机由 _initVizIframes 的视口观察器门控（T375）——这里不能写
  // loading="lazy" 自欺：该属性只约束 src 导航，对 JS 写入的 srcdoc 无效。
  const convKeyAttr = (owner && owner.convKey) ? ' data-viz-conv-key="' + _escapeAttr(String(owner.convKey)) + '"' : '';
  return '<div class="viz-card" id="' + vizId + '"' + convKeyAttr + '>'
    + '<div class="viz-toolbar">'
    + '<span class="viz-label"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 3v18"/></svg> 交互式可视化</span>'
    + '<div class="viz-actions">'
    // Φ 可视化助手（2026-12-13，第 2.5 期）：常驻形象由 viz-phi.js 扫描 .viz-card
    // 后挂到卡片右下角，工具栏不再放 Φ/◎ 入口（viewer 不载 viz-phi.js，自然没有）。
    + '<button class="viz-btn" onclick="toggleVizFullscreen(\'' + vizId + '\')" title="全屏查看">' + UI_ICON_SVG.expand + '</button>'
    + '<button class="viz-btn" onclick="copyVizCode(\'' + vizId + '\')" title="复制源码">' + UI_ICON_SVG.copy + '</button>'
    + '<button class="viz-btn" onclick="openVizNewTab(\'' + vizId + '\')" title="新标签页打开">' + UI_ICON_SVG.external + '</button>'
    + '</div></div>'
    + '<iframe class="viz-iframe' + heightClass + '" sandbox="allow-scripts" data-viz-id="' + vizId + '"></iframe>'
    + '</div>';
}

// 把一段「已经是完整 HTML 的可视化页」落到稳定 vizId 并生成卡片。
// 旧 HTML 代码块与 <viz-spec> 本地模板共用这一条去重/流式覆盖链：
// slotKey 保证流式期间同一位置复用同一 id，内容 hash 保证跨消息去重。
function _vizCardForContent(decodedHtml, renderCtx, slotKey, specMeta) {
  const contentHash = _vizHash(decodedHtml);
  let vizId = _vizSlotKeys[slotKey];
  if (!vizId || !_vizStore[vizId]) {
    const byHash = _vizContentIndex[contentHash];
    if (byHash && _vizStore[byHash]) {
      vizId = byHash;
    } else {
      vizId = 'viz_' + (++_vizSeq).toString(36) + Math.random().toString(36).slice(2, 6);
      _vizContentIndex[contentHash] = vizId;
    }
    _vizSlotKeys[slotKey] = vizId;
  }
  const prevHash = _vizHashOfId[vizId];
  if (prevHash && prevHash !== contentHash && _vizContentIndex[prevHash] === vizId) {
    delete _vizContentIndex[prevHash];
  }
  _vizHashOfId[vizId] = contentHash;
  _vizContentIndex[contentHash] = vizId;
  // 第 3 步：把内容单原文挂在 vizId 上，Φ 改内容级时可直接定位回答里的 <viz-spec>。
  // 流式/重复渲染会覆盖成最新原文，不影响去重后的同一张卡。
  if (specMeta && specMeta.spec && typeof vizSpecRegisterCard === 'function') {
    vizSpecRegisterCard(vizId, specMeta);
  }
  return buildVizCard(decodedHtml, vizId, {
    timestamp: renderCtx.parentId || '',
    moduleKey: renderCtx.sourceModule || '',
    convKey: slotKey || '',
  });
}

// ====== 可视化 iframe 主题桥接 ======
// 注入到 AI 生成的 HTML 中：应用父页面主题（data-theme 属性 + 按钮点击兜底 + setter 函数），
// 并检测页面是否自带主题机制（有则通知父页面走原生切换，无则父页面用滤镜兜底深色化）。
// 2026-10-01：原桥还向 iframe 注入 * 通配 0.4s 颜色过渡（主题切换渐变的一部分），
// 随渐变整体删除——iframe 换主题即切即稳，不再逐帧插值。
// T258（2026-10-11）：原生机制检测**延后到 DOMContentLoaded**——桥接脚本注入在 </head>，
// AI 页面的主题脚本常在 body 末尾，桥接当场检测时函数还没定义，必误判「无机制」，
// 深色设计的页面被父侧 invert 滤镜翻成浅色、文字发糊；DOMContentLoaded 时 body 末尾的
// 经典脚本已全部跑完，函数扫描才可信。另：页面在 <html> 上静态声明 data-theme（applyT
// 覆写前抓拍存 st）＝页面 CSS 自带主题键，直接视为有机制放行（hook 进 detect 的兜底位）。
const _VIZ_THEME_BRIDGE = '<script>(function(){'
  + 'var st=null;try{st=document.documentElement.getAttribute("data-theme");}catch(e){}'
  + 'function applyT(t){'
  + 'try{'
  + 'document.documentElement.setAttribute("data-theme",t);'
  + 'document.body.setAttribute("data-theme",t);'
  + 'var btns=document.querySelectorAll("button,[class*=\\"theme\\" i],[id*=\\"theme\\" i]");'
  + 'for(var i=0;i<btns.length;i++){'
  + 'var b=btns[i],txt=(b.textContent||"")+(b.title||"");'
  + 'if(t==="light"&&/🌙|暗|深色/.test(txt)){b.click();return;}'
  + 'if(t==="dark"&&/☀️|亮|浅色/.test(txt)){b.click();return;}'
  + '}'
  + 'if(typeof window.applyTheme==="function"){window.applyTheme(t);return;}'
  + 'if(typeof window.setTheme==="function"){window.setTheme(t);return;}'
  + '}catch(e){}}'
  // 风格家族（2026-12-13，模板化第 2 步）：模板的 --vz-* token 按 data-vz-skin 选一套。
  // 只挂属性、不碰页面自己的配色——旧通道 HTML 没有 --vz-* 引用，挂上去零影响。
  + 'function applyS(s){try{document.documentElement.setAttribute("data-vz-skin",s);}catch(e){}}'
  + 'try{var p=window["parent"];if(p&&p.document&&p.document.documentElement){'
  + 'var pt=p.document.documentElement.getAttribute("data-theme");'
  + 'if(pt==="light"||pt==="dark")applyT(pt);}}catch(e){}'
  + 'window.addEventListener("message",function(e){var d=e.data;'
  + 'if(d&&d.type==="phymathia-theme"){if(d.theme==="light"||d.theme==="dark")applyT(d.theme);'
  + 'if(d.skin)applyS(d.skin);}});'
  + 'var has=false;'
  + 'function _vizNativeDetect(){'
  + 'try{'
  + 'var nodes=document.querySelectorAll("button,[class*=\\"theme\\" i],[id*=\\"theme\\" i]");'
  + 'for(var i=0;i<nodes.length;i++){var txt=(nodes[i].textContent||"")+(nodes[i].title||"");'
  + 'if(/🌙|☀️|深色|浅色|暗色|亮色|dark|light/i.test(txt)){has=true;break;}}'
  + 'if(!has&&(typeof window.applyTheme==="function"||typeof window.setTheme==="function"||typeof window.toggleTheme==="function"))has=true;'
  + 'if(!has&&st)has=true;'
  + '}catch(e){}'
  + 'try{window["parent"].postMessage({type:"phymathia-theme-native",has:has},"*");}catch(e){}'
  + '}'
  + 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",_vizNativeDetect);}else{_vizNativeDetect();}'
  + '})();<\/script>';

// ====== 可视化 iframe 公式桥接 ======
// 注入到 AI 生成的 HTML 中：从宿主拿本地 KaTeX（/vendor/katex/），auto-render 渲染
// 页面内的 $...$、$$...$$、\(...\)、\[...\]。资产来源分三档：
// ① 宿主应答 postMessage（file:// 单文件网页：utopia-html 打包时预内联 data URI，
//    绝对路径在 file:// 下全被拦，用户实测公式全裸奔）；
// ② 兜底绝对路径（http 宿主：srcdoc 相对 URL 继承父页面 base 命中 /vendor/katex；
//    blob URL 文档是 cannot-be-a-base，必须写死 location.origin 的绝对地址）。
// 让位规则：页面已自带 MathJax 则不完全干预；已自带 KaTeX（renderMathInElement）则直接用。
// 加载失败静默降级（公式保持原文，不影响页面其余功能）。
const _VIZ_ASSET_BASE = (function () {
  try {
    const o = window.location.origin;
    return (o && o.indexOf('http') === 0) ? o : '';
  } catch (e) { return ''; }
})();
const _VIZ_MATH_BRIDGE = '<script>(function(){'
  + 'if(window.__pmVizMathBooted)return;window.__pmVizMathBooted=true;'
  + 'var BASE=' + JSON.stringify(_VIZ_ASSET_BASE) + ';'
  + 'var OPTS={delimiters:['
  + '{left:"$$",right:"$$",display:true},'
  + '{left:"\\\\[",right:"\\\\]",display:true},'
  + '{left:"\\\\(",right:"\\\\)",display:false},'
  + '{left:"$",right:"$",display:false}'
  + '],throwOnError:false,ignoredTags:["script","noscript","style","textarea","pre","code","option"]};'
  + 'function run(){try{if(window.renderMathInElement){renderMathInElement(document.body||document.documentElement,OPTS);}}catch(e){}}'
  + 'function done(){run();watch();try{if(document.fonts&&document.fonts.ready){document.fonts.ready.then(function(){run();},function(){});}}catch(e){}}'
  + 'function load(src,next){var s=document.createElement("script");s.src=src;s.onload=next;s.onerror=function(){};(document.head||document.documentElement).appendChild(s);}'
  + 'function addCss(href){try{var l=document.createElement("link");l.rel="stylesheet";l.href=href;(document.head||document.documentElement).appendChild(l);}catch(e){}}'
  // 向宿主要 KaTeX 资产（data URI 或空）；800ms 无应答判为宿主没有供给通道，回 null 走绝对路径
  + 'function reqAssets(next){'
  + 'var got=false;'
  + 'function fin(a){if(got)return;got=true;next(a||null);}'
  + 'try{window.addEventListener("message",function h(ev){var d=ev&&ev.data||{};if(d.__pmVizAssets!==true)return;window.removeEventListener("message",h);fin(d);});'
  + 'window["parent"].postMessage({__pmVizAssetsRequest:true},"*");'
  + 'setTimeout(function(){fin(null);},800);}catch(e){fin(null);}}'
  + 'var ASSETS=null;'
  + 'var _t=null,_obs=null;'
  // 异步补渲：页面脚本在 boot 之后才注入/更新的公式文本（动画、分步揭示等），
  // 由 MutationObserver 防抖 200ms 后补跑一次 auto-render。
  // 自渲染期间先 disconnect 再重连——auto-render 自身的 DOM 改动不触发下一轮，避免死循环。
  + 'function schedule(){if(_t)return;_t=setTimeout(function(){_t=null;try{if(_obs)_obs.disconnect();}catch(e){}run();try{if(_obs)_obs.observe(document.body||document.documentElement,{childList:true,subtree:true,characterData:true});}catch(e){}},200);}'
  + 'function watch(){try{if(!window.MutationObserver||_obs)return;_obs=new MutationObserver(function(ms){for(var i=0;i<ms.length;i++){var t=ms[i].target;if(t&&t.closest&&t.closest(".katex"))continue;schedule();return;}});_obs.observe(document.body||document.documentElement,{childList:true,subtree:true,characterData:true});}catch(e){}}'
  // <formula> 标签兜底转换：模型偶尔把主对话的 <formula> 约定带进可视化页，
  // 且这类页面的转换钩子常挂在自家数学库启动流程上——库一死转换就没人做了
  + 'function cvtFormulaTags(){try{var fs=document.querySelectorAll("formula");for(var i=0;i<fs.length;i++){var f=fs[i],el=document.createElement("span"),d=f.hasAttribute("display");el.textContent=(d?"\\\\[":"\\\\(")+f.textContent.trim()+(d?"\\\\]":"\\\\)");f.parentNode.replaceChild(el,f);}}catch(e){}}'
  + 'function goKatex(){cvtFormulaTags();var k=(ASSETS&&ASSETS.katex)||BASE+"/vendor/katex/katex.min.js";var au=(ASSETS&&ASSETS.auto)||BASE+"/vendor/katex/contrib/auto-render.min.js";load(k,function(){load(au,done);});}'
  + 'function boot(){reqAssets(function(a){ASSETS=a;addCss((a&&a.css)||BASE+"/vendor/katex/katex.min.css");startMath();});}'
  + 'function startMath(){'
  + 'if(window.renderMathInElement){done();return;}'
  // 让位规则升级：页面声明 MathJax ≠ MathJax 可用。CDN 数学库可能被墙/失败，
  // 死等只会让公式永远裸奔。给 3s 宽限轮询它是否真正就绪（typesetPromise/startup.document），
  // 就绪则完全让位；超时判为死配置，转宿主本地 KaTeX 兜底
  + 'if(!window.MathJax){goKatex();return;}'
  + 'var n=0;'
  + 'var iv=setInterval(function(){n++;'
  + 'var mj=window.MathJax,ready=mj&&(mj.typesetPromise||(mj.startup&&mj.startup.document));'
  // 就绪也不全信：AI 生成的 MathJax 配置常漏定界符（典型：只配圆括号/方括号，丢了双美元），
  // 延迟 600ms 等它首轮 typeset 落地后用本地 KaTeX 补扫剩余裸公式——
  // 已被 MathJax 替换成 SVG 的位置不再有定界符文本，KaTeX 只捡漏网之鱼，不会重复渲染
  + 'if(ready){clearInterval(iv);setTimeout(goKatex,600);return;}'
  + 'if(n>=15){clearInterval(iv);goKatex();}'
  + '},200);'
  + '}'
  + 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot);}else{boot();}'
  + '})();<\/script>';

// ====== 可视化资产供给（宿主侧） ======
// iframe 公式桥向宿主要 KaTeX 资产。两档：
// ① window.__PM_VIZ_ASSETS__（单文件网页打包时预内联的 data URI）——离线可用；
// ② 其余宿主一律回 null，桥走绝对路径命中 /vendor/katex（http 下照旧，字体相对路径也能解析）。
window.addEventListener('message', function (ev) {
  const d = (ev && ev.data) || {};
  if (d.__pmVizAssetsRequest !== true) return;
  const assets = window.__PM_VIZ_ASSETS__ || null;
  try {
    ev.source.postMessage({
      __pmVizAssets: true,
      css: (assets && assets.css) || '',
      katex: (assets && assets.katex) || '',
      auto: (assets && assets.auto) || '',
    }, '*');
  } catch (e) {}
});

// ====== 可视化 iframe 校验桥（M1：数值实验自动判卷） ======
// 约定（system prompt 输出模块3b）：模拟物理系统的页面挂
//   window.__PHYMATHIA_VIZ__ = { model, params, sample(){ return {t, energy:{...分量}} } }
// 页面未声明约定 → 轮询超时静默退出，不回报、无角标——宁可漏报不可误报。
// M0 spike（scripts/spike_viz_check/）三条结论已吸收：
// ①探测必须轮询（迟挂约定页 1s 后才出现，DOMContentLoaded 一次性判定会漏）；
// ②回传用 window["parent"] 写法（与主题桥一致，双保险穿过 _sanitizeVizHtml）；
// ③采样 250ms×40 点回传原始序列，判卷在 parent 侧纯函数完成（见 _vizCheck* 一族）。
const _VIZ_CHECK_BRIDGE = '<script>(function(){'
  + 'if(window.__pmVizCheckBooted)return;window.__pmVizCheckBooted=true;'
  + 'var POLL_MS=200,POLL_MAX=40,SAMPLE_MS=250,SAMPLE_MAX=40;'
  + 'var tries=0,viz=null;'
  + 'function post(p){try{p.type="phymathia-viz-check";window["parent"].postMessage(p,"*");}catch(e){}}'
  + 'var poll=setInterval(function(){'
  + 'tries++;'
  + 'var v=window.__PHYMATHIA_VIZ__;'
  + 'if(v&&typeof v.sample==="function"){viz=v;clearInterval(poll);post({status:"sampling",probeMs:tries*POLL_MS});run();return;}'
  + 'if(tries>=POLL_MAX){clearInterval(poll);}'
  + '},POLL_MS);'
  + 'function run(){'
  + 'var samples=[],n=0,model=null,params=null;'
  + 'var iv=setInterval(function(){'
  + 'n++;'
  + 'var s=null;'
  + 'try{s=viz.sample();}catch(err){clearInterval(iv);post({status:"unsupported",reason:"sample-error"});return;}'
  + 'if(s&&typeof s.t==="number"&&s.energy)samples.push({t:s.t,energy:s.energy});'
  + 'if(model===null&&viz.model)model=viz.model;'
  + 'if(params===null&&viz.params)params=viz.params;'
  + 'if(n>=SAMPLE_MAX){clearInterval(iv);post({status:"result",model:model,params:params,probeMs:tries*POLL_MS,samples:samples});}'
  + '},SAMPLE_MS);'
  + '}'
  + '})();<\/script>';

// ====== 可视化 iframe Φ 桥（第四座桥，2026-12-12） ======
// 父页面看不见 sandbox iframe 内部（allow-scripts 无 allow-same-origin），元素选择、
// 运行时错误采集、截图都必须在 iframe 内完成再 postMessage 回传。本桥只做第 1–2 期
// 的范围：握手、运行错误、点选高亮与元素采集；截图在第 4 期接 SnapDOM。
// 安全边界：不读 cookie/localStorage/token；input 的 value 一律不取；HTML 摘要先克隆
// 再删 script/style/link/meta/iframe/object/embed/noscript/template、全体 on* 与
// href/src 里的 javascript:、textarea 文本，最后截断 600 字符。桥自己画的高亮框
// 全部带 data-pm-phi-ignore，elementFromPoint 命中后直接忽略。
// String.raw：桥内正则的 \s/\d 保持字面反斜杠；结尾 </script> 在 raw 外拼接。
const _VIZ_PHI_BRIDGE = String.raw`<script>(function(){
if(window.__pmVizPhiBooted)return;window.__pmVizPhiBooted=true;
var BASE=` + JSON.stringify(_VIZ_ASSET_BASE) + String.raw`;
var TYPE="phymathia-viz-phi",CMD="phymathia-viz-phi-cmd";
var selectOn=false,hoverEl=null,hoverBox=null,hoverLabel=null,pickStyle=null;
var boxes={},boxTimer=0,selBound=false,errors=[],seenErr={},swallowClickUntil=0;
var snapQueue=null,shotBusy=false,SHOT_MAX_EDGE=4096,SHOT_MAX_PIXELS=12000000,SHOT_MAX_SCALE=2;
function post(p){try{p.type=TYPE;window["parent"].postMessage(p,"*");}catch(e){}}
function clamp(s,n){s=String(s==null?"":s);return s.length>n?s.slice(0,n)+"…":s;}
function cssEscape(v){
  var s=String(v);
  try{if(window.CSS&&typeof window.CSS.escape==="function")return window.CSS.escape(s);}catch(e){}
  return s.replace(/([^a-zA-Z0-9_-])/g,"\\$1").replace(/^(-?[0-9])/,"\\3$1 ");
}
function cssPath(el){
  var parts=[];
  while(el&&el.nodeType===1&&el!==document.documentElement){
    var tag=String(el.tagName||"").toLowerCase();
    if(el.id){
      var idSel="#"+cssEscape(el.id);
      try{if(document.querySelectorAll(idSel).length===1){parts.unshift(idSel);break;}}catch(e){}
    }
    var p=el.parentElement;
    if(!p){parts.unshift(tag);break;}
    var idx=1,sib=el;
    while((sib=sib.previousElementSibling)){if(sib.tagName===el.tagName)idx++;}
    parts.unshift(tag+":nth-of-type("+idx+")");
    el=p;
  }
  return parts.join(" > ")||"body";
}
function unique(sel,el){try{var hits=document.querySelectorAll(sel);return hits.length===1&&hits[0]===el;}catch(e){return false;}}
function pickSelector(el){
  if(el.id){var idSel="#"+cssEscape(el.id);try{if(unique(idSel,el))return idSel;}catch(e){}}
  if(window.PMFinder&&typeof window.PMFinder.finder==="function"){
    try{var f=window.PMFinder.finder(el,{root:document.body||document.documentElement,timeoutMs:800});if(f&&unique(f,el))return f;}catch(e){}
  }
  return cssPath(el);
}
function safeSummary(el){
  var clone=el.cloneNode(true);
  var drop=clone.querySelectorAll("script,style,link,meta,iframe,object,embed,noscript,template");
  for(var i=0;i<drop.length;i++)if(drop[i].parentNode)drop[i].parentNode.removeChild(drop[i]);
  var all=[clone].concat(Array.prototype.slice.call(clone.querySelectorAll("*")));
  for(var k=0;k<all.length;k++){
    var n=all[k];if(!n.attributes)continue;
    var rm=[];
    for(var x=0;x<n.attributes.length;x++){
      var at=n.attributes[x],name=at.name,val=String(at.value||"");
      if(/^on/i.test(name))rm.push(name);
      else if(/^(href|src|action|xlink:href|srcdoc)$/i.test(name)&&/^\s*javascript:/i.test(val))rm.push(name);
      else if(/^value$/i.test(name))rm.push(name);
    }
    for(var y=0;y<rm.length;y++)n.removeAttribute(rm[y]);
    if(String(n.tagName||"").toUpperCase()==="TEXTAREA")n.textContent="";
    if(String(n.tagName||"").toUpperCase()==="INPUT")n.removeAttribute("value");
  }
  var html=clone.outerHTML||"";
  return html.length>600?html.slice(0,600)+"…":html;
}
function collect(el){
  if(!el||el.nodeType!==1)return null;
  try{if(el.closest&&el.closest("[data-pm-phi-ignore]"))return null;}catch(e){}
  var r=el.getBoundingClientRect();
  var text="";
  try{text=(el.innerText||el.textContent||"").trim().replace(/\s+/g," ");}catch(e){}
  var sel=pickSelector(el);
  return {
    selector:sel,
    unique:unique(sel,el),
    htmlSummary:safeSummary(el),
    text:clamp(text,200),
    tagName:String(el.tagName||"").toUpperCase(),
    attrs:{id:String(el.id||""),class:(el.getAttribute?String(el.getAttribute("class")||""):"")},
    rect:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)},
    path:cssPath(el),
    pageTitle:String(document.title||""),
    pickedAt:Date.now()
  };
}
function makeBox(cls){
  var b=document.createElement("div");
  b.className=cls;
  b.setAttribute("data-pm-phi-ignore","1");
  b.style.cssText="position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;display:none;border-radius:3px;";
  (document.body||document.documentElement).appendChild(b);
  return b;
}
function updateBox(box,el){
  if(!box||!el){if(box)box.style.display="none";return false;}
  var r=el.getBoundingClientRect();
  if(!r||r.width<=0||r.height<=0){box.style.display="none";return false;}
  box.style.left=r.left+"px";
  box.style.top=r.top+"px";
  box.style.width=r.width+"px";
  box.style.height=r.height+"px";
  box.style.display="block";
  return true;
}
function ensureHover(){
  if(!hoverBox){
    hoverBox=makeBox("__pm_phi_hover");
    hoverBox.style.border="1.5px solid #4a9eff";
    hoverBox.style.background="rgba(74,158,255,.12)";
    hoverBox.style.boxShadow="0 0 0 1px rgba(74,158,255,.35)";
  }
  if(!hoverLabel){
    hoverLabel=makeBox("__pm_phi_label");
    hoverLabel.style.background="rgba(17,24,39,.92)";
    hoverLabel.style.color="#e8f1ff";
    hoverLabel.style.border="1px solid rgba(74,158,255,.55)";
    hoverLabel.style.font="11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace";
    hoverLabel.style.padding="2px 6px";
    hoverLabel.style.width="auto";
    hoverLabel.style.height="auto";
  }
}
function showHover(el){
  ensureHover();
  if(!updateBox(hoverBox,el)){hideHover();return;}
  var r=el.getBoundingClientRect();
  var label=String(el.tagName||"").toLowerCase();
  if(el.id)label+="#"+el.id;
  else {var cls=String(el.getAttribute("class")||"").trim().split(/\s+/)[0];if(cls)label+="."+cls;}
  hoverLabel.textContent=label;
  hoverLabel.style.left=r.left+"px";
  hoverLabel.style.top=Math.max(0,r.top-20)+"px";
  hoverLabel.style.display="block";
}
function hideHover(){
  if(hoverBox)hoverBox.style.display="none";
  if(hoverLabel)hoverLabel.style.display="none";
}
function ensurePickStyle(){
  if(pickStyle)return;
  pickStyle=document.createElement("style");
  pickStyle.setAttribute("data-pm-phi-ignore","1");
  pickStyle.textContent="html.__pm-phi-picking,html.__pm-phi-picking *{cursor:crosshair !important}";
  (document.head||document.documentElement).appendChild(pickStyle);
}
function refreshBoxes(){
  for(var sel in boxes){try{var el=document.querySelector(sel);updateBox(boxes[sel],el);}catch(e){updateBox(boxes[sel],null);}}
}
function startBoxTimer(){
  if(boxTimer)return;
  boxTimer=setInterval(function(){
    var any=false;for(var k in boxes){any=true;break;}
    if(!any){clearInterval(boxTimer);boxTimer=0;return;}
    refreshBoxes();
  },700);
}
function highlight(sel,scroll){
  if(!sel)return false;
  var el=null;
  try{el=document.querySelector(sel);}catch(e){}
  if(!el){if(boxes[sel]){boxes[sel].style.display="none";}return false;}
  if(!boxes[sel]){
    var b=makeBox("__pm_phi_keep");
    b.style.border="2px dashed rgba(74,158,255,.95)";
    b.style.background="rgba(74,158,255,.06)";
    boxes[sel]=b;
  }
  if(scroll){try{el.scrollIntoView({block:"nearest",inline:"nearest"});}catch(e){}}
  updateBox(boxes[sel],el);
  startBoxTimer();
  return true;
}
function clearHighlights(){
  for(var sel in boxes){var b=boxes[sel];if(b&&b.parentNode)b.parentNode.removeChild(b);}
  boxes={};
}
function onMove(ev){
  if(!selectOn)return;
  var el=null;
  try{el=document.elementFromPoint(ev.clientX,ev.clientY);}catch(e){}
  if(!el||el===document.documentElement||el===document.body){hideHover();return;}
  try{if(el.closest&&el.closest("[data-pm-phi-ignore]")){hideHover();return;}}catch(e){}
  hoverEl=el;showHover(el);
}
function onDown(ev){
  if(!selectOn)return;
  ev.preventDefault();ev.stopPropagation();
}
function onUp(ev){
  if(!selectOn)return;
  ev.preventDefault();ev.stopPropagation();
  var el=ev.target;
  try{if(el&&el.closest&&el.closest("[data-pm-phi-ignore]"))return;}catch(e){}
  var info=collect(el);
  // 点选完成后的那次 click 不能落到页面自己身上（否则选按钮＝顺手触发按钮）。
  // click 监听常驻（不随 select 开关解绑），用时间窗吞掉紧随 pointerup 的一发。
  swallowClickUntil=Date.now()+600;
  exitSelect();
  if(info)post({op:"picked",element:info});
}
function onClick(ev){
  if(selectOn){ev.preventDefault();ev.stopPropagation();return;}
  if(swallowClickUntil&&Date.now()<swallowClickUntil){
    swallowClickUntil=0;
    ev.preventDefault();ev.stopPropagation();
  }
}
function onKey(ev){
  if(!selectOn)return;
  if(ev.key==="Escape"){ev.preventDefault();ev.stopPropagation();exitSelect();}
}
function onViewport(){
  if(selectOn)hideHover();
  refreshBoxes();
}
function bindSelect(){
  if(selBound)return;
  selBound=true;
  window.addEventListener("pointermove",onMove,true);
  window.addEventListener("pointerdown",onDown,true);
  window.addEventListener("pointerup",onUp,true);
  window.addEventListener("keydown",onKey,true);
  window.addEventListener("scroll",onViewport,true);
  window.addEventListener("resize",onViewport,true);
}
function unbindSelect(){
  if(!selBound)return;
  selBound=false;
  window.removeEventListener("pointermove",onMove,true);
  window.removeEventListener("pointerdown",onDown,true);
  window.removeEventListener("pointerup",onUp,true);
  window.removeEventListener("keydown",onKey,true);
  window.removeEventListener("scroll",onViewport,true);
  window.removeEventListener("resize",onViewport,true);
}
function enterSelect(){
  if(selectOn)return;
  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",function(){enterSelect();});return;}
  selectOn=true;
  hoverEl=null;
  ensurePickStyle();
  try{document.documentElement.classList.add("__pm-phi-picking");}catch(e){}
  bindSelect();
  post({op:"select-state",on:true});
}
function exitSelect(){
  if(!selectOn)return;
  selectOn=false;
  hideHover();
  unbindSelect();
  try{document.documentElement.classList.remove("__pm-phi-picking");}catch(e){}
  post({op:"select-state",on:false});
}
function ensureFinder(next){
  if(window.PMFinder&&typeof window.PMFinder.finder==="function"){next();return;}
  var s=document.createElement("script");
  s.src=BASE+"/vendor/finder/finder.js";
  s.onload=function(){next();};
  s.onerror=function(){next();};
  (document.head||document.documentElement).appendChild(s);
}
function reportError(message,stack,source){
  var key=String(message||"")+"|"+String(source||"");
  if(seenErr[key])return;
  seenErr[key]=1;
  var e={message:clamp(message||"未知错误",500),stack:clamp(stack||"",2000),source:clamp(source||"",200),at:Date.now()};
  errors.push(e);
  if(errors.length>20)errors.shift();
  post({op:"error",error:e});
}
// click 监听常驻：点选后的同一次点击要在捕获阶段吞掉（见 onUp/onClick）。
window.addEventListener("click",onClick,true);
window.addEventListener("error",function(ev){
  try{
    if(ev&&ev.error)reportError(ev.error.message||ev.message,ev.error.stack||"",ev.filename?ev.filename+":"+ev.lineno:"");
    else if(ev&&ev.message)reportError(ev.message,"",ev.filename?ev.filename+":"+ev.lineno:"");
  }catch(e){}
},true);
window.addEventListener("unhandledrejection",function(ev){
  try{
    var r=ev&&ev.reason;
    reportError((r&&r.message)||String(r||"未处理的 Promise 拒绝"),(r&&r.stack)||"","unhandledrejection");
  }catch(e){}
},true);
var origConsoleError=console.error;
if(typeof origConsoleError==="function"){
  console.error=function(){
    try{
      var parts=[];
      for(var i=0;i<arguments.length;i++){var a=arguments[i];parts.push(a&&a.stack?a.stack:String(a));}
      reportError(parts.join(" "),"","console.error");
    }catch(e){}
    return origConsoleError.apply(console,arguments);
  };
}
// ===== 截图（第 4 期；2026-12-16 高清化）：沙箱内动态加载 SnapDOM classic，按 DPR 栅格化 =====
// 桥本身在 iframe 里跑，读自己的 DOM 不受 opaque origin 限制；截图仍全部在 iframe 内完成，
// 只把 dataURL 回传父页面。exclude 是硬闸：密码框与桥自己的高亮框永远不进图。
function ensureSnapdom(ok,fail){
  if(window.snapdom&&typeof window.snapdom==="function"){ok();return;}
  if(!snapQueue){
    snapQueue=[];
    var s=document.createElement("script");
    s.src=BASE+"/vendor/snapdom/snapdom.js";
    s.onload=function(){var q=snapQueue;snapQueue=null;for(var i=0;i<q.length;i++){try{q[i]();}catch(e){}}};
    s.onerror=function(){var q=snapQueue;snapQueue=null;for(var i=0;i<q.length;i++){try{q[i](new Error("截图组件加载失败"));}catch(e){}}};
    (document.head||document.documentElement).appendChild(s);
  }
  snapQueue.push(function(err){if(err)fail(err);else ok();});
}
function docEl(){return document.scrollingElement||document.documentElement||document.body;}
function isScrollable(el,horizontal){
  if(!el||el.nodeType!==1)return false;
  try{
    var cs=window.getComputedStyle(el);
    if(horizontal){
      if(!/(auto|scroll|overlay)/.test(cs.overflowX))return false;
      return el.scrollWidth>el.clientWidth+1;
    }
    if(!/(auto|scroll|overlay)/.test(cs.overflowY))return false;
    return el.scrollHeight>el.clientHeight+1;
  }catch(e){return false;}
}
function scrollInfo(target){
  var root=docEl();
  if(!target||target===window||target===document||target===root||target===document.documentElement||target===document.body){
    var vw=Math.max(1,window.innerWidth||(document.documentElement&&document.documentElement.clientWidth)||1);
    var vh=Math.max(1,window.innerHeight||(document.documentElement&&document.documentElement.clientHeight)||1);
    var sw=Math.max(vw,(root&&root.scrollWidth)||0,(document.body&&document.body.scrollWidth)||0);
    var sh=Math.max(vh,(root&&root.scrollHeight)||0,(document.body&&document.body.scrollHeight)||0);
    return {kind:"document",scrollX:Math.max(0,window.scrollX||0),scrollY:Math.max(0,window.scrollY||0),maxScrollX:Math.max(0,sw-vw),maxScrollY:Math.max(0,sh-vh),clientW:vw,clientH:vh,scrollW:sw,scrollH:sh,rect:{x:0,y:0,w:vw,h:vh}};
  }
  var r=null;
  try{r=target.getBoundingClientRect();}catch(e){r=null;}
  return {kind:"element",scrollX:Math.max(0,target.scrollLeft||0),scrollY:Math.max(0,target.scrollTop||0),maxScrollX:Math.max(0,target.scrollWidth-target.clientWidth),maxScrollY:Math.max(0,target.scrollHeight-target.clientHeight),clientW:target.clientWidth,clientH:target.clientHeight,scrollW:target.scrollWidth,scrollH:target.scrollHeight,rect:r?{x:r.left,y:r.top,w:r.width,h:r.height}:{x:0,y:0,w:Math.max(1,target.clientWidth||1),h:Math.max(1,target.clientHeight||1)}};
}
function pickScrollTarget(point,horizontal){
  if(point&&typeof point.x==="number"&&typeof point.y==="number"){
    var stack=[];
    try{stack=document.elementsFromPoint(point.x,point.y)||[];}catch(e){stack=[];}
    if(!stack.length){try{var one=document.elementFromPoint(point.x,point.y);if(one)stack=[one];}catch(e){}}
    for(var i=0;i<stack.length;i++){
      var start=stack[i];
      if(!start)continue;
      try{if(start.closest&&start.closest("[data-pm-phi-ignore]"))continue;}catch(e){}
      for(var el=start;el&&el.nodeType===1;el=el.parentElement){
        if(isScrollable(el,horizontal))return el;
      }
    }
  }
  return docEl();
}
var scrollTargetSeq=0,scrollTargetMap=(typeof WeakMap==="function")?new WeakMap():null,scrollTargetStore={};
function scrollTargetIdFor(target,create){
  var isDoc=!target||target===docEl();
  if(isDoc)return "document";
  if(!scrollTargetMap)return "";
  var id=scrollTargetMap.get(target);
  if(!id&&create){
    id="st"+(++scrollTargetSeq);
    scrollTargetMap.set(target,id);
    scrollTargetStore[id]=target;
  }
  return id||"";
}
function scrollTargetById(id){
  if(!id)return null;
  if(id==="document")return docEl();
  var el=scrollTargetStore[String(id)];
  if(!el)return null;
  try{if(!el.isConnected)return null;}catch(e){return null;}
  return el;
}
function resolveScrollTarget(d,horizontal){
  var byId=scrollTargetById(d&&d.targetId);
  if(byId)return byId;
  return pickScrollTarget(d&&d.point,horizontal);
}
function forceInstantScroll(target){
  var saved=[];
  var fix=function(el){try{if(!el||!el.style)return;saved.push([el,el.style.getPropertyValue("scroll-behavior"),el.style.getPropertyPriority("scroll-behavior")]);el.style.setProperty("scroll-behavior","auto","important");}catch(e){}};
  if(target&&target.nodeType===1)fix(target);
  fix(document.documentElement);fix(document.body);
  return function(){for(var i=0;i<saved.length;i++){try{var rec=saved[i];if(rec[1])rec[0].style.setProperty("scroll-behavior",rec[1],rec[2]);else rec[0].style.removeProperty("scroll-behavior");}catch(e){}}};
}
function applyScroll(d){
  var dx=Number(d&&d.dx)||0,dy=Number(d&&d.dy)||0;
  var horizontal=Math.abs(dx)>Math.abs(dy);
  var target=resolveScrollTarget(d,horizontal);
  var restore=forceInstantScroll(target);
  try{
    if(target&&target.nodeType===1&&target!==docEl()){
      target.scrollLeft=Math.max(0,target.scrollLeft+dx);
      target.scrollTop=Math.max(0,target.scrollTop+dy);
    }else{
      window.scrollTo(Math.max(0,(window.scrollX||0)+dx),Math.max(0,(window.scrollY||0)+dy));
    }
  }catch(e){}
  restore();
  var info=scrollInfo(target);
  try{info.targetId=scrollTargetIdFor(target,true);}catch(e){}
  return info;
}
function applyScrollTo(d){
  var x=Number(d&&d.x),y=Number(d&&d.y);
  var horizontal=!!(d&&d.horizontal);
  var target=resolveScrollTarget(d,horizontal);
  var restore=forceInstantScroll(target);
  try{
    if(target&&target.nodeType===1&&target!==docEl()){
      if(isFinite(x))target.scrollLeft=Math.max(0,x);
      if(isFinite(y))target.scrollTop=Math.max(0,y);
    }else{
      window.scrollTo(isFinite(x)?Math.max(0,x):(window.scrollX||0),isFinite(y)?Math.max(0,y):(window.scrollY||0));
    }
  }catch(e){}
  restore();
  var info=scrollInfo(target);
  try{info.targetId=scrollTargetIdFor(target,true);}catch(e){}
  return info;
}
function waitPaint(){
  return new Promise(function(res){
    var done=false;
    var fin=function(){if(done)return;done=true;res();};
    try{
      if(typeof window.requestAnimationFrame==="function"){
        var t=setTimeout(fin,80);
        window.requestAnimationFrame(function(){window.requestAnimationFrame(function(){clearTimeout(t);fin();});});
        return;
      }
    }catch(e){}
    fin();
  });
}
function viewMeta(point){
  var target=pickScrollTarget(point,false);
  var info=scrollInfo(target);
  try{info.targetId=scrollTargetIdFor(target,true);}catch(e){}
  return {
    innerW:Math.max(1,window.innerWidth||1),
    innerH:Math.max(1,window.innerHeight||1),
    dpr:Number(window.devicePixelRatio)||1,
    scroll:info
  };
}
function markLongSkip(on){
  var marked=[];
  if(!on)return marked;
  try{
    var nodes=document.body?document.body.querySelectorAll("*"):[];
    for(var i=0;i<nodes.length;i++){
      var el=nodes[i];
      if(el===document.body||el===document.documentElement)continue;
      var cs=window.getComputedStyle(el);
      if(cs&&(cs.position==="fixed"||cs.position==="sticky")){
        // 只隐藏可见性、不移出布局：固定/吸顶栏首帧已截过一次，后续帧别重复出现，
        // 同时不改变文档流高度（否则下方内容会错位重行）。
        marked.push({el:el,value:el.style.getPropertyValue("visibility"),priority:el.style.getPropertyPriority("visibility")});
        try{el.setAttribute("data-pm-phi-long-skip","1");}catch(e){}
        try{el.style.setProperty("visibility","hidden","important");}catch(e){}
      }
    }
  }catch(e){}
  return marked;
}
function clearLongSkip(marked){
  for(var i=0;i<marked.length;i++){
    var rec=marked[i];if(!rec||!rec.el)continue;
    try{rec.el.removeAttribute("data-pm-phi-long-skip");}catch(e){}
    try{
      if(rec.value)rec.el.style.setProperty("visibility",rec.value,rec.priority||"");
      else rec.el.style.removeProperty("visibility");
    }catch(e){}
  }
}
function shotScale(requested){
  var vw=Math.max(1,window.innerWidth||1),vh=Math.max(1,window.innerHeight||1);
  var dpr=Number(window.devicePixelRatio)||1;
  var scale=Number(requested);
  if(!(scale>0))scale=Math.min(SHOT_MAX_SCALE,Math.max(1,dpr));
  scale=Math.max(0.15,Math.min(SHOT_MAX_SCALE,scale));
  var cap=Math.min(1,SHOT_MAX_EDGE/Math.max(vw*scale,vh*scale),Math.sqrt(SHOT_MAX_PIXELS/(vw*vh*scale*scale)));
  return Math.max(0.15,scale*cap);
}
function captureShot(opts){
  opts=opts||{};
  if(shotBusy)return Promise.reject(new Error("正在截图，请稍候"));
  shotBusy=true;
  return new Promise(function(resolve,reject){
    ensureSnapdom(function(){
      (async function(){
        var marked=[];
        try{
          if(opts.skipFixed)marked=markLongSkip(true);
          var scale=shotScale(opts.scale);
          var exclude=['input[type="password"]','[data-pm-phi-ignore]'];
          await waitPaint();
          var cap=await window.snapdom(document.body,{scale:scale,dpr:1,clip:"viewport",exclude:exclude});
          var bgColor=(function(){
            var pick=function(el){
              try{
                if(!el)return"";
                var c=window.getComputedStyle(el).backgroundColor||"";
                if(!c||c==="transparent"||c==="rgba(0, 0, 0, 0)")return"";
                var m=c.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/i);
                if(m&&parseFloat(m[1])<=0.02)return"";
                return c;
              }catch(e){return"";}
            };
            var c=pick(document.body)||pick(document.documentElement);
            if(c)return c;
            var th="";
            try{th=String(document.documentElement.getAttribute("data-theme")||"");}catch(e){}
            if(th==="light")return"#ffffff";
            if(th==="dark")return"#0b1220";
            try{if(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)return"#0b1220";}catch(e){}
            return"#0b1220";
          })();
          var src=await cap.toCanvas();
          var out=document.createElement("canvas");
          out.width=Math.max(1,src.width||1);out.height=Math.max(1,src.height||1);
          var g=out.getContext("2d");
          g.fillStyle=bgColor;g.fillRect(0,0,out.width,out.height);
          g.drawImage(src,0,0);
          var mime="image/png";
          var data=out.toDataURL(mime);
          // 极端复杂的画布 PNG 会过大：改用高质量 JPEG，仍明显高于旧 q0.82。
          if(!data||data.length>20000000){data=out.toDataURL("image/jpeg",0.95);mime="image/jpeg";}
          if(!/^data:image\/(?:png|jpeg);base64,/.test(data))throw new Error("截图编码失败");
          var meta=viewMeta(opts.point);
          meta.bgColor=bgColor;
          resolve({dataUrl:data,width:out.width,height:out.height,source:"auto",mime:mime,meta:meta});
        }catch(e){reject(e);}
        finally{clearLongSkip(marked);shotBusy=false;}
      })();
    },function(err){shotBusy=false;reject(err);});
  });
}
function ready(){
  post({op:"ready",title:String(document.title||""),url:(function(){try{return String(location.href||"");}catch(e){return"";}})()});
}
if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",ready);}else{ready();}
window.addEventListener("message",function(ev){
  var d=ev&&ev.data;
  if(!d||d.type!==CMD)return;
  var op=d.op;
  if(op==="select"){
    if(d.on){ensureFinder(function(){enterSelect();});}
    else{exitSelect();}
  }else if(op==="highlight"){
    var ok=highlight(String(d.selector||""),d.scroll!==false);
    post({op:"highlight-result",selector:String(d.selector||""),alive:ok});
  }else if(op==="restore-highlights"){
    clearHighlights();
    var list=Array.isArray(d.selectors)?d.selectors:[];
    for(var i=0;i<list.length;i++){
      var sel=String(list[i]||"");
      var alive=highlight(sel,false);
      post({op:"highlight-result",selector:sel,alive:alive});
    }
  }else if(op==="clear-highlights"){
    clearHighlights();
  }else if(op==="get-errors"){
    post({op:"errors",errors:errors.slice(-20)});
  }else if(op==="scroll"){
    var info=applyScroll(d);
    post({op:"scroll-result",info:info,reqId:d.reqId||""});
  }else if(op==="scroll-to"){
    var infoTo=applyScrollTo(d);
    post({op:"scroll-result",info:infoTo,reqId:d.reqId||""});
  }else if(op==="scroll-info"){
    post({op:"scroll-info",info:viewMeta(d.point),reqId:d.reqId||""});
  }else if(op==="shot"){
    captureShot(d).then(function(shot){post({op:"shot",shot:shot,reqId:d.reqId||""});},function(err){
      post({op:"shot-error",message:clamp((err&&(err.message||err))||"截图失败",300),reqId:d.reqId||""});
    });
  }else if(op==="ping"){
    ready();
  }
},false);
})();` + '</script>';

// 父页面主题切换时（含风格家族），向所有可视化 iframe（含全屏 iframe）广播。
// skin 与 theme 同一条消息（2026-12-13，模板化第 2 步）：模板只认 --vz-* token，
// 换家族＝换一整套 token，不需要重新生成内容。
// （第四轮曾拆成全屏/卡片两路配合 ui.js 延后 250ms 广播卡片，同批撤回——iframe 本就在
// 消息任务里翻、叠不进主文档那一帧，推测收益不实现，卡片若有时按需再拆）
function syncVizThemes(theme) {
  const t = (theme === 'light' || theme === 'dark') ? theme
    : (typeof vizThemeCurrentTheme === 'function' ? vizThemeCurrentTheme() : 'dark');
  const skin = (typeof vizThemeCurrentSkin === 'function') ? vizThemeCurrentSkin(t) : 'aurora';
  const frames = document.querySelectorAll('.viz-iframe, #vizFullscreenIframe');
  frames.forEach(f => {
    try { f.contentWindow.postMessage({ type: 'phymathia-theme', theme: t, skin: skin }, '*'); } catch (e) {}
  });
}

// 接收 iframe 的原生主题检测结果：
// 有原生主题机制的走原生切换（不加滤镜）；没有的加滤镜兜底深色化
window.addEventListener('message', function(e) {
  const d = e.data;
  if (!d || d.type !== 'phymathia-theme-native') return;
  const frames = document.querySelectorAll('.viz-iframe, #vizFullscreenIframe');
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].contentWindow === e.source) {
      frames[i].classList.toggle('viz-theme-filtered', !d.has);
      break;
    }
  }
});

// ====== 可视化校验：parent 侧判卷（M1） ======
// 阈值即约定口径：能量漂移 >2% fail；声明 model 且周期偏差 >5% warn；NaN/Infinity 采样多发判数值发散 fail
const VIZ_CHECK_DRIFT_FAIL = 0.02;
const VIZ_CHECK_PERIOD_WARN = 0.05;
const VIZ_CHECK_NONFINITE_FAIL = 3;

// 能量分量求和：任一分量非有限记入 nonFinite（数值发散证据）；分量缺失的采样整点跳过
function _vizCheckEnergyTotals(samples) {
  const totals = [];
  let nonFinite = 0;
  for (let i = 0; i < samples.length; i++) {
    const e = samples[i] && samples[i].energy;
    if (!e) continue;
    let sum = 0, bad = false, has = false;
    for (const k in e) {
      const v = Number(e[k]);
      if (!Number.isFinite(v)) { bad = true; break; }
      sum += v; has = true;
    }
    if (bad) { nonFinite++; continue; }
    if (!has) continue;
    totals.push(sum);
  }
  return { totals: totals, nonFinite: nonFinite };
}

// 守恒漂移：(max−min)/|mean|；有效点不足或均值≈0（分量缺失/恒零）返回 null → 跳过守恒项
function _vizCheckComputeDrift(totals) {
  if (!totals || totals.length < 4) return null;
  let max = -Infinity, min = Infinity, sum = 0;
  for (let i = 0; i < totals.length; i++) {
    if (totals[i] > max) max = totals[i];
    if (totals[i] < min) min = totals[i];
    sum += totals[i];
  }
  const mean = sum / totals.length;
  if (!Number.isFinite(mean) || Math.abs(mean) < 1e-12) return null;
  return (max - min) / Math.abs(mean);
}

// 由 KE 分量估测振荡周期：弹簧振子/单摆 KE(t)=C(1−cos2ωt) 以 2 倍频率摆动，
// (KE−mean) 相邻过零间隔 = T/4 → T = 4×平均间隔；过零点线性插值取亚采样精度
// （M0 spike：恒能页精度 ~0.1%；指数漂移序列会被偏置——warn 判定排在守恒通过之后，不受影响）
function _vizCheckEstimatePeriod(samples) {
  const kes = [], ts = [];
  for (let i = 0; i < samples.length; i++) {
    const e = samples[i] && samples[i].energy;
    const ke = e ? Number(e.kinetic) : NaN;
    const t = Number(samples[i] && samples[i].t);
    if (!Number.isFinite(ke) || !Number.isFinite(t)) return null;
    kes.push(ke); ts.push(t);
  }
  if (kes.length < 8) return null;
  let sum = 0;
  for (let i = 0; i < kes.length; i++) sum += kes[i];
  const mean = sum / kes.length;
  const crossings = [];
  for (let i = 1; i < kes.length; i++) {
    const a = kes[i - 1] - mean, b = kes[i] - mean;
    if (a === 0) { crossings.push(ts[i - 1]); continue; }
    if (a * b < 0) crossings.push(ts[i - 1] + (ts[i] - ts[i - 1]) * (0 - a) / (b - a));
  }
  if (crossings.length < 5) return null;
  let gapSum = 0;
  for (let i = 1; i < crossings.length; i++) gapSum += crossings[i] - crossings[i - 1];
  return 4 * (gapSum / (crossings.length - 1));
}

// v1 标准模型表只收两张；「识别为标准模型」由页面声明 model 字段承担，前端不猜
function _vizCheckTheoryPeriod(model, params) {
  const p = params || {};
  const m = Number(p.m), k = Number(p.k), L = Number(p.L), g = Number(p.g);
  if (model === 'spring-mass' && m > 0 && k > 0) return 2 * Math.PI * Math.sqrt(m / k);
  if (model === 'pendulum' && L > 0 && g > 0) return 2 * Math.PI * Math.sqrt(L / g);
  return null;
}

// 判定：数值发散/守恒漂移 → fail；解析解偏差 → warn；其余 → pass；采样不足 → none（无角标）
function _vizCheckVerdict(samples, model, params) {
  if (!samples || samples.length < 4) return { status: 'none', kind: 'none', label: '', detail: '' };
  const agg = _vizCheckEnergyTotals(samples);
  if (agg.nonFinite >= VIZ_CHECK_NONFINITE_FAIL) {
    return { status: 'fail', kind: 'diverge', label: '数值发散 ⚠ 建议重新生成',
      detail: '采样出现 ' + agg.nonFinite + ' 次 NaN/Infinity，模拟已发散' };
  }
  const drift = _vizCheckComputeDrift(agg.totals);
  const driftPct = drift == null ? null : drift * 100;
  if (drift != null && drift > VIZ_CHECK_DRIFT_FAIL) {
    return { status: 'fail', kind: 'drift', label: '守恒漂移 ⚠ 建议重新生成',
      detail: '能量漂移 ' + driftPct.toFixed(1) + '%（阈值 2%）' };
  }
  const theory = _vizCheckTheoryPeriod(model, params);
  const est = _vizCheckEstimatePeriod(samples);
  const periodPct = (theory && est) ? (est - theory) / theory * 100 : null;
  if (periodPct != null && Math.abs(periodPct) > VIZ_CHECK_PERIOD_WARN * 100) {
    return { status: 'warn', kind: 'period', label: '与解析解偏差 ⚠',
      detail: '估测周期 ' + est.toFixed(2) + 's，理论 ' + theory.toFixed(2) + 's（偏差 ' + periodPct.toFixed(1) + '%，阈值 5%）' };
  }
  const parts = [];
  if (driftPct != null) parts.push('能量漂移 ' + driftPct.toFixed(1) + '%');
  if (periodPct != null) parts.push('周期偏差 ' + periodPct.toFixed(1) + '%');
  return { status: 'pass', kind: 'pass', label: '校验通过 ✓', detail: parts.join('，') || '能量守恒' };
}

// 定位角标宿主：卡片 → 工具栏（.viz-actions 前）；全屏 → 顶栏常驻位（显示切换，不移除）
function _vizCheckBadgeFor(iframe) {
  if (iframe.id === 'vizFullscreenIframe') {
    return document.getElementById('vizFullscreenCheckBadge');
  }
  const card = iframe.closest ? iframe.closest('.viz-card') : null;
  if (!card) return null;
  let badge = card.querySelector('.viz-check-badge');
  if (!badge) {
    const actions = card.querySelector('.viz-actions');
    badge = document.createElement('span');
    badge.className = 'viz-check-badge';
    if (actions && actions.parentNode) actions.parentNode.insertBefore(badge, actions);
    else {
      const bar = card.querySelector('.viz-toolbar');
      if (!bar) return null;
      bar.appendChild(badge);
    }
  }
  return badge;
}

function _vizCheckRemoveBadge(badge) {
  if (!badge) return;
  if (badge.id === 'vizFullscreenCheckBadge') badge.style.display = 'none';
  else if (badge.parentNode) badge.parentNode.removeChild(badge);
}

function _vizCheckSetBadge(badge, verdict) {
  badge.className = 'viz-check-badge ' + verdict.status;
  badge.style.display = '';
  badge.textContent = verdict.label;
  badge.title = verdict.detail || '';
  const clickable = verdict.status === 'fail' || verdict.status === 'warn';
  if (clickable) badge.classList.add('clickable');
  badge.onclick = clickable ? function () { _vizCheckRegenerate(verdict, badge); } : null;
}

// 红/黄角标点击：收起全屏 → 按宿主路由重做（2026-09-25 线性主聊天退役，不再发
// 无锚线性请求）。工作流 viz 节点 → 记录重做要求后 runWorkflowNode 原地重生成；
// 消息派生节点 → 以该回答为父开 viz 追问分支；全屏角标/找不到宿主 → 提示到卡片上点。
function _vizCheckRegenerate(verdict, badge) {
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (overlay && overlay.classList.contains('active')) closeVizFullscreen();
  const what = verdict.kind === 'period' ? '与解析解偏差过大'
    : verdict.kind === 'diverge' ? '出现数值发散' : '能量不守恒';
  const text = '重新生成可视化：上次数值实验' + what + '，请检查模型参数与积分步长后重做';
  const card = badge && badge.closest ? badge.closest('.viz-card') : null;
  const nodeEl = card ? card.closest('.graph-node[data-node-id]') : null;
  const nodeId = nodeEl ? nodeEl.dataset.nodeId : '';
  const node = (nodeId && typeof _findGraphNode === 'function') ? _findGraphNode(nodeId) : null;
  if (!node) {
    if (typeof showToast === 'function') showToast('已退出全屏，点击可视化卡片角标重做');
    return;
  }
  if (node.messageIndex >= 0) {
    // T361：消息派生节点以自己为来源开一条工作流追问分支（消息簇链路退役）
    if (typeof window.startQuestionWorkflow === 'function') {
      window.startQuestionWorkflow(text, {
        sourceNodeId: node.id,
        sourcePort: (typeof _branchSourcePort === 'function') ? _branchSourcePort(node, 'followup') : 'out-0',
        queueLabel: '重做可视化',
      });
      return;
    }
  }
  // 工作流 viz 节点：把重做要求写进 requirements（会进入 workflow_context），
  // 强制重跑该节点——工作流失败重试/重生成的既有通道
  node.requirements = text;
  if (typeof runWorkflowNode === 'function') runWorkflowNode(nodeId, true);
  else if (typeof showToast === 'function') showToast('工作流未就绪，请稍后重试');
}

// 接收校验桥回报：sampling → 灰角标「校验中」；result → 三态角标；
// unsupported/采样不足 → 撤角标保持无痕（未声明约定的页面桥自身不回报，同样无角标）
window.addEventListener('message', function (e) {
  const d = e.data;
  if (!d || d.type !== 'phymathia-viz-check') return;
  const frames = document.querySelectorAll('.viz-iframe, #vizFullscreenIframe');
  let iframe = null;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].contentWindow === e.source) { iframe = frames[i]; break; }
  }
  if (!iframe) return;  // 新标签页预览等无 parent 匹配场景：静默
  const badge = _vizCheckBadgeFor(iframe);
  if (!badge) return;
  if (d.status === 'sampling') {
    badge.className = 'viz-check-badge pending';
    badge.style.display = '';
    badge.textContent = '校验中…';
    badge.title = '正在采样页面状态（约 10 秒）';
    badge.onclick = null;
    return;
  }
  if (d.status === 'result') {
    const verdict = _vizCheckVerdict(d.samples || [], d.model, d.params);
    if (verdict.status === 'none') { _vizCheckRemoveBadge(badge); return; }
    _vizCheckSetBadge(badge, verdict);
    return;
  }
  _vizCheckRemoveBadge(badge);  // unsupported（sample 抛错等）：撤「校验中」，保持无角标
});

// ====== 可视化 iframe 划词追问宿主端（2026-12-16） ======
// 桥在 sandbox iframe 内（见 viz-selection-bridge.js）；宿主只按来源定位全屏 iframe，
// 即时算设置与资格应答，并执行追问/查找动作。追问问 Φ 助手（可视化全屏的常驻
// 可视化 Φ），不生成主画布追问分支。
// 2026-12-16 用户拍板：主页面（及节点全屏）里的可视化卡片不再提供划词，卡片挂载时
// 由 _vizMountSrcdoc 剥掉划词桥，只有可视化全屏与新窗口预览保留。
function _vizSelIframeInfo(source) {
  if (!source) return null;
  const fs = document.getElementById('vizFullscreenIframe');
  if (fs && fs.contentWindow === source) {
    const overlay = document.getElementById('vizFullscreenOverlay');
    const vizId = (overlay && overlay.dataset && overlay.dataset.vizId) || '';
    return { scope: 'fullscreen', vizId: vizId, owner: (vizId && _vizOwner[vizId]) || null, iframe: fs };
  }
  return null;
}

function _vizSelToast(msg) {
  if (typeof showToast === 'function') { try { showToast(msg); } catch (e) {} }
}

// 划词追问（2026-12-16 用户拍板）：问 Φ 助手，不生成主画布追问分支。
// 本处有常驻可视化 Φ（可视化全屏）→ 直接问它（vizPhiAskSelection），固定走答疑链
// 只答疑不改图。主页面卡片不再提供划词，不再回落主页面 Φ 面板。
// 只读/关闭/按钮名单由 cfg 拦；Φ 忙碌由 viz Φ 返回 'busy' 提示稍候，不排队。
function _vizSelRunFollowup(info, text, cfg) {
  if (!cfg || !cfg.enabled || cfg.readonly || !cfg.actions.followup || !cfg.canFollow) return;
  const q = String(text || '').trim();
  if (!q) return;
  if (info && info.iframe && typeof window.vizPhiAskSelection === 'function') {
    const r = window.vizPhiAskSelection(info.iframe, q);
    if (r === 'ok' || r === 'readonly') return;
    if (r === 'busy') { _vizSelToast('Φ 正在回答上一条，请稍候'); return; }
  }
  _vizSelToast('Φ 助手暂不可用');
}

function _vizSelRunSearch(text, cfg) {
  if (!cfg || !cfg.enabled || !cfg.actions.search || !cfg.canSearch) return;
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (overlay && overlay.classList && overlay.classList.contains('active') && typeof closeVizFullscreen === 'function') {
    closeVizFullscreen();
  }
  if (typeof openGraphSearchPanel !== 'function') { _vizSelToast('搜索面板未就绪'); return; }
  openGraphSearchPanel();
  const input = document.getElementById('graphSearchInput');
  if (input) input.value = q;
  if (typeof graphSearchInputChanged === 'function') graphSearchInputChanged(q);
}

window.addEventListener('message', function (e) {
  const d = e && e.data;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'phymathia-viz-sel-query') {
    const info = _vizSelIframeInfo(e.source);
    if (!info) return;
    const cfg = _vizSelectionHostConfig(info.scope);
    try { e.source.postMessage({ type: 'phymathia-viz-sel-cfg', seq: d.seq, cfg: cfg }, '*'); } catch (err) {}
    return;
  }
  if (d.type === 'phymathia-viz-sel-action') {
    const info = _vizSelIframeInfo(e.source);
    if (!info) return;
    const cfg = _vizSelectionHostConfig(info.scope);
    if (!cfg.enabled) return;
    if (d.action === 'followup') _vizSelRunFollowup(info, d.text, cfg);
    else if (d.action === 'search') _vizSelRunSearch(d.text, cfg);
    return;
  }
  // 预览页转发的动作（预览页同源，但 opener 可能是主应用或查看器）：
  // 2026-12-16 起追问留在预览页问本处常驻可视化 Φ，只有「查找」还转发回主页面。
  if (d.type === 'phymathia-viz-preview-action') {
    try { if (e.origin && e.origin !== location.origin) return; } catch (err) {}
    const cfg = _vizSelectionHostConfig('preview');
    if (!cfg.enabled) return;
    if (d.action === 'search') _vizSelRunSearch(d.text, cfg);
  }
});


// 延迟挂载 viz iframe（DOM 插入后调用）。
// T375（2026-10-23）：loading="lazy" 拦不住 srcdoc——旧版会话恢复时全部可视化
// 一进页面就各自执行脚本并参与首屏布局（实测 82 节点会话：4 个 iframe 共 4,475
// 节点、脚本合计 ≈140ms，一条 466ms 长任务在恢复段）。改为 IntersectionObserver
// 门控：iframe 进视口（rootMargin 400px 预载，同 KaTeX 观察器先例）才写 srcdoc，
// 之前只留 data-viz-pending 占位壳（styles-panels.css 给轻提示）。序列化场景
// （openNodeNewWindow 的离屏 holder 永不进视口）传 {force:true} 立即挂载；
// 无 IntersectionObserver 的环境回退立即挂载，行为同旧版。全屏/复制/新标签页
// 都走 _vizStore，不依赖 iframe 是否已挂载。
let _vizMountObserver = null;
const _VIZ_MOUNT_ROOT_MARGIN = '400px 0px';
function _vizMountSrcdoc(iframe) {
  let html = _vizStore[iframe.getAttribute('data-viz-id')];
  // 2026-12-16 用户拍板：主页面/节点全屏里的可视化卡片不提供划词——_vizStore 里仍
  // 保留划词桥（可视化全屏与新窗口预览直接用成品），卡片挂载时剥掉，卡片 iframe 里
  // 既不弹浮条也不拦截复制。
  if (html && typeof _VIZ_SELECTION_BRIDGE === 'string' && _VIZ_SELECTION_BRIDGE) {
    html = html.split(_VIZ_SELECTION_BRIDGE).join('');
  }
  // 载入完成后再补一次主题/家族消息：主题可能在 iframe 等待进视口期间已经切换，
  // 而 srcdoc 里烘焙的是生成时的那一套；沙箱 origin 读不到父页 data-theme。
  // 用元素扩展属性记绑定状态（不碰 dataset：单测桩对象没有 DOM 属性面）。
  if (typeof syncVizThemes === 'function' && iframe.addEventListener && !iframe.__vzThemeReplay) {
    iframe.__vzThemeReplay = 1;
    iframe.addEventListener('load', function () { syncVizThemes(); });
  }
  if (html) iframe.srcdoc = html;
  iframe.removeAttribute('data-viz-id');
  iframe.removeAttribute('data-viz-pending');
}
function _initVizIframes(container, opts) {
  const iframes = (container || document).querySelectorAll('iframe[data-viz-id]');
  // 常驻 Φ（2026-12-13，第 2.5 期）：卡片插入后立刻挂载，不等 MutationObserver
  // 下一帧。离屏序列化 holder（openNodeNewWindow）不挂——那份 DOM 不是活页面。
  if (typeof window !== 'undefined' && typeof window.vizPhiMountWithin === 'function' && !(opts && opts.force)) {
    try { window.vizPhiMountWithin(container || document); } catch (e) { /* 助手缺席不影响可视化 */ }
  }
  if ((opts && opts.force) || typeof IntersectionObserver !== 'function') {
    iframes.forEach(_vizMountSrcdoc);
    return;
  }
  if (!_vizMountObserver) {
    _vizMountObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        _vizMountObserver.unobserve(en.target);
        _vizMountSrcdoc(en.target);
      });
    }, { rootMargin: _VIZ_MOUNT_ROOT_MARGIN });
  }
  iframes.forEach(function (iframe) {
    iframe.setAttribute('data-viz-pending', '1');
    _vizMountObserver.observe(iframe);
  });
}

// 全屏浮层懒创建：主应用 index.html 自带该 DOM，查看器/单文件网页没有——
// 缺了就按同样结构现建（样式来自 styles-panels.css，查看器包里同样进包），
// 否则全屏按钮在查看器里点了直接 null.srcdoc 报错（用户单文件实测踩过）
function _ensureVizFullscreenOverlay() {
  let overlay = document.getElementById('vizFullscreenOverlay');
  if (overlay) {
    // 第 2.5 期（2026-12-13）：全屏顶栏不再放 Φ/◎，常驻 Φ 由 viz-phi.js 挂到
    // 浮层右下角；这里只保证浮层结构存在。
    return overlay;
  }
  overlay = document.createElement('div');
  overlay.className = 'viz-fullscreen-overlay';
  overlay.id = 'vizFullscreenOverlay';
  overlay.innerHTML = '<div class="viz-fullscreen-bar aurora-glass aurora-glass--panel">'
    + '<span class="viz-fullscreen-title" id="vizFullscreenTitle">交互式可视化</span>'
    + '<span class="viz-check-badge" id="vizFullscreenCheckBadge" style="display:none"></span>'
    + '<button class="viz-fullscreen-close" aria-label="退出全屏" onclick="closeVizFullscreen()">× 退出全屏</button>'
    + '</div>'
    + '<iframe class="viz-fullscreen-iframe" id="vizFullscreenIframe" sandbox="allow-scripts"></iframe>';
  document.body.appendChild(overlay);
  return overlay;
}

function toggleVizFullscreen(vizId) {
  const html = _vizStore[vizId];
  if (!html) return;
  const overlay = _ensureVizFullscreenOverlay();
  const iframe = document.getElementById('vizFullscreenIframe');
  // 全屏 iframe 每次重载都补发当前主题/家族（见 _vizMountSrcdoc 同因）。
  if (typeof syncVizThemes === 'function' && iframe.addEventListener && !iframe.__vzThemeReplay) {
    iframe.__vzThemeReplay = 1;
    iframe.addEventListener('load', function () { syncVizThemes(); });
  }
  iframe.srcdoc = html;
  overlay.dataset.vizId = vizId;
  overlay.dataset.convKey = (_vizConvKey[vizId] || (_vizOwner[vizId] && _vizOwner[vizId].convKey) || '');
  overlay.classList.add('active');
  if (typeof window.vizPhiFullscreenOpened === 'function') window.vizPhiFullscreenOpened();
}

function closeVizFullscreen() {
  const overlay = document.getElementById('vizFullscreenOverlay');
  if (!overlay) return;
  const iframe = document.getElementById('vizFullscreenIframe');
  overlay.classList.remove('active');
  delete overlay.dataset.vizId;
  iframe.srcdoc = '';
  if (typeof window.vizPhiClosePanel === 'function') window.vizPhiClosePanel();
  if (typeof window.vizPhiSyncMounts === 'function') window.vizPhiSyncMounts();
}

function copyVizCode(vizId) {
  const html = _vizStore[vizId];
  if (!html) return;
  const ok = () => { if (typeof showToast === 'function') showToast('已复制可视化源码到剪贴板'); };
  const fallback = () => {
    // file:// 下 navigator.clipboard 不可用（用户单文件实测静默失败）——退回 execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = html;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      const done = document.execCommand('copy');
      ta.remove();
      if (typeof showToast === 'function') showToast(done ? '已复制可视化源码到剪贴板' : '复制失败：请用「新窗口」打开后手动复制');
    } catch (e) {
      if (typeof showToast === 'function') showToast('复制失败：请用「新窗口」打开后手动复制');
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(html).then(() => {
      ok();
      // 简易提示
      // 按钮已改纯图标（无中文文字），反馈换成图标切换：copy → check 一闪
      const btn = document.querySelector('#' + vizId + ' .viz-btn[title="复制源码"]');
      if (btn) {
        const orig = btn.innerHTML;
        btn.innerHTML = UI_ICON_SVG.check;
        btn.title = '已复制';
        setTimeout(() => { btn.innerHTML = orig; btn.title = '复制源码'; }, 1500);
      }
    }, fallback);
  } else {
    fallback();
  }
}

// ---- 新窗口单实例（2026-12-14）：辅助 ----
// 本次会话里开过的预览页是否还活着、且仍停在预览页（被用户导航走就不算）。
function _vizPreviewLiveWindow() {
  const win = _vizPreviewWin;
  if (!win) return null;
  try {
    if (win.closed) return null;
    if (String(win.location.pathname || '').indexOf('viz-preview.html') < 0) return null;
    return win;
  } catch (e) {
    return null;  // 跨域读不到：已不是我们的预览页
  }
}

// 复用「主页面刷新过」的标签页时给内容留的一次性令牌。
// 走原生存储（_RAW_LS）：账号垫片的前缀由预览页 head 无从得知，这段交接不属账号数据。
function _vizPreviewRawStorage() {
  try { if (typeof _RAW_LS !== 'undefined' && _RAW_LS) return _RAW_LS; } catch (e) {}
  try { return localStorage; } catch (e) { return null; }
}

// 618（2026-12-16）：查看器把 sessionStorage 换成内存门面（只读护栏），直接写
// sessionStorage 的内容到不了新标签页克隆到的真实存储，预览页拿到空内容恒空白。
// viewer-shims.js 暴露原生 sessionStorage 专供这次性交接；主应用没有该属性，仍走
// 正常 sessionStorage。
function _vizPreviewSessionStorage() {
  try {
    if (typeof window !== 'undefined' && window.__utopiaRealSessionStorage) return window.__utopiaRealSessionStorage;
  } catch (e) {}
  try { return sessionStorage; } catch (e) { return null; }
}

function _vizPreviewStashPayload(payload) {
  const store = _vizPreviewRawStorage();
  if (!store) return '';
  const token = 'pv' + Date.now().toString(36) + (++_vizPreviewPayloadSeq).toString(36)
    + Math.random().toString(36).slice(2, 6);
  const key = VIZ_PREVIEW_PAYLOAD_PREFIX + token;
  try {
    store.setItem(key, JSON.stringify(payload));
  } catch (e) {
    return '';  // 配额满/禁用：退回 _blank + sessionStorage（老通道）
  }
  // 预览页读完即删；弹窗被拦/加载失败时这里兜底清掉，别在存储里留垃圾
  setTimeout(() => { try { store.removeItem(key); } catch (e2) {} }, 60000);
  return token;
}

function openVizNewTab(vizId) {
  const html = _vizStore[vizId];
  if (!html) return;
  // 隐式画像：主动打开可视化 = 具象/例子侧偏好信号
  if (typeof window.reportProfileEvent === 'function') window.reportProfileEvent('visualize');
  // file:// 单文件场景：没有 /viz-preview.html 可跳，也没有可提权的站点 origin
  // （blob 继承 null origin），直接 Blob URL 打开是安全的
  if (location.protocol === 'file:') {
    try {
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const win = window.open(url, '_blank');
      if (!win) {
        if (typeof showToast === 'function') showToast('浏览器拦截了弹出窗口，请允许弹窗后重试');
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      if (typeof showToast === 'function') showToast('新窗口打开失败');
    }
    return;
  }
  // 2026-12-14：新窗口跟随主应用「当前」深浅 + 风格家族（与全屏一致）。
  // URL 带上 theme + skin，预览页 head 优先用它定首帧；之后主应用切主题/换家族由
  // 预览页的 storage 事件实时同步。真相源与全屏的 syncVizThemes() 同源：
  // vizThemeCurrentTheme() / vizThemeCurrentSkin()（viz-theme.js）。
  // 查看器/快照页（没有 .app-container）不传 skin：那里没有「当前风格家族」概念，
  // 不能拿浏览器 localStorage 里的家族把快照烘焙的 data-vz-skin 覆盖掉。
  const t = (typeof vizThemeCurrentTheme === 'function') ? vizThemeCurrentTheme() : 'dark';
  const inMainApp = (function () {
    try { return !!document.querySelector('.app-container'); } catch (e) { return false; }
  })();
  const s = (inMainApp && typeof vizThemeCurrentSkin === 'function')
    ? vizThemeCurrentSkin(t) : '';
  // 第 3 期跨窗口写回：预览页要知道改完的 HTML 该写回哪条回答（timestamp）。
  // 归属信息丢了不影响预览/答疑，只是无法把改动交回主页面。
  const owner = (typeof _vizOwner !== 'undefined' && _vizOwner) ? _vizOwner[vizId] : null;
  const ownerInfo = {
    vizId: String(vizId || ''),
    timestamp: String((owner && owner.timestamp) || ''),
    moduleKey: String((owner && owner.moduleKey) || ''),
    convKey: String(_vizConvKey[vizId] || (owner && owner.convKey) || ''),
  };
  const selCfg = (typeof _vizSelectionPreviewConfig === 'function') ? _vizSelectionPreviewConfig() : null;
  let url = '/viz-preview.html?theme=' + encodeURIComponent(t);
  if (s) url += '&skin=' + encodeURIComponent(s);

  // ① 已有预览页（本次会话开过、窗口引用还在）：不再开标签页，直接把内容推过去。
  // 只对主应用生效——查看器是只读产物，不持有可复用的预览窗引用，保持另开新标签页。
  const live = inMainApp ? _vizPreviewLiveWindow() : null;
  if (live) {
    try {
      live.postMessage({
        type: 'phymathia-viz-preview-load',
        html: String(html),
        owner: ownerInfo,
        theme: t,
        skin: s,
        selection: selCfg,
      }, location.origin);
      try { live.focus(); } catch (e2) { /* 浏览器可能不允许跨标签页 focus */ }
      if (typeof showToast === 'function') showToast('已在预览标签页中打开');
      return;
    } catch (e) { /* 推送失败：继续走命名窗口复用 */ }
  }

  // 内容经 sessionStorage 交给同源预览页，在 sandbox iframe 内渲染。
  // 不要退回 Blob URL 直接打开：Blob 文档继承主站 origin，AI 生成的脚本
  // 将能读取 localStorage 明文密钥并调用全部 /api/*（XSS 提权链）。
  const sessionStore = _vizPreviewSessionStorage();
  if (!sessionStore) {
    if (typeof showToast === 'function') showToast('可视化内容过大，无法在新窗口打开');
    return;
  }
  try {
    sessionStore.setItem('phymathia_viz_preview', html);
    sessionStore.setItem('phymathia_viz_preview_owner', JSON.stringify(ownerInfo));
    if (selCfg) sessionStore.setItem('phymathia_viz_preview_selection', JSON.stringify(selCfg));
  } catch (e) {
    if (typeof showToast === 'function') showToast('可视化内容过大，无法在新窗口打开');
    return;
  }
  // ② 主页面刷新过（窗口引用丢了）也要复用标签页：内容放一次性令牌，预览页按 ?pt= 认领。
  const token = inMainApp ? _vizPreviewStashPayload({
    html: String(html),
    owner: ownerInfo,
    theme: t,
    skin: s,
    selection: selCfg,
  }) : '';
  if (token) url += '&pt=' + token;
  // 命名窗口：同名标签页存在时浏览器直接导航并切过去（不再 _blank 多开）。
  // 令牌拿不到（配额满/禁用）或查看器来源时退回 _blank：没有内容交接，复用只会打开空白预览。
  const win = (inMainApp && token)
    ? window.open(url, VIZ_PREVIEW_WINDOW_NAME)
    : window.open(url, '_blank');
  if (win) _vizPreviewWin = win;
  if (!win) {
    try { sessionStore.removeItem('phymathia_viz_preview'); } catch (e2) {}
    if (typeof showToast === 'function') showToast('浏览器拦截了弹出窗口，请允许弹窗后重试');
  }
}

// 公式内容清洗：去掉外层 $/$$、转义 \$、清理 \= 等无效命令，避免生成 $$$..$$$ 导致 KaTeX 错位
// 公式内容里的 HTML 实体不是 LaTeX（模型偶尔把 > < & 写成 &gt; &lt; &amp;），原样进
// KaTeX 会在 & 处 ParseError、整段公式变红——统一解码；&amp; 放最后，避免 &amp;gt; 被二次解码
function _decodeMathEntities(s) {
  return String(s || '')
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function _cleanFormulaLatex(latex) {
  let s = _decodeMathEntities(String(latex || '').trim());
  if (typeof _stripFormulaDelimiters === 'function') s = _stripFormulaDelimiters(s);
  else s = s.replace(/^\$+|\$+$/g, '').trim();
  return s
    .replace(/\\\$/g, '$')
    // 只清 PowerShell 转义垃圾 \=；\, \; \: 是合法间距命令，剥了公式里会长出字面 ; ,（T422）
    .replace(/\\=/g, '=')
    .trim();
}

// ====== 公式渲染出错自愈（2026-10-12）：字典命中 / 本地启发式 / AI 修复芯片 ======
// 口径：KaTeX auto-render(throwOnError:false) 失败处留下 .katex-error（红字＋title 报错）。
// _runKaTeX 之后扫描它做三层处置：①修复字典命中 → 原位换修好版；②本地启发式修得过 →
// 静默换＋记入字典；③都不行 → 中性芯片＋「AI 修」按钮（发模型的上下文只有公式本体＋
// 报错行，走描述槽，回退主模型槽）。字典/启发式只动显示不改存盘内容；修好的键值随
// localStorage 持久，下次渲染（重建/重开/跨会话同文）直接命中，_latexRepairEpoch
// 进节点签名令渲染记忆在字典变化后整体失效一轮。

const _LATEX_REPAIR_CMD_FALLBACKS = { oiint: 'oint', oiiint: 'iiint', degree: '^{\\circ}', Bbb: 'mathbb', bm: 'boldsymbol' };
const _LATEX_REPAIR_DICT_MAX = 200;
let _latexRepairEpoch = 0;
let _latexRepairDict = null;

function _loadLatexRepairs() {
  if (_latexRepairDict) return _latexRepairDict;
  _latexRepairDict = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY_LATEX_REPAIRS) || 'null');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) _latexRepairDict = parsed;
  } catch (e) {}
  return _latexRepairDict;
}

function _saveLatexRepair(bad, good) {
  bad = String(bad || '');
  good = String(good || '');
  if (!bad || !good || bad === good) return;
  const dict = _loadLatexRepairs();
  dict[bad] = good;
  while (Object.keys(dict).length > _LATEX_REPAIR_DICT_MAX) delete dict[Object.keys(dict)[0]];
  try { localStorage.setItem(STORAGE_KEY_LATEX_REPAIRS, JSON.stringify(dict)); } catch (e) {}
  _latexRepairEpoch++;
}

// 本地 KaTeX 验证：null=可渲染，否则报错串。KaTeX 未就绪时不判错（此刻 auto-render
// 同样没跑，不存在可见失败，判了反而会在加载窗口误挂芯片）
function _validateLatex(latex, displayMode) {
  if (!window.katex) return null;
  try {
    window.katex.renderToString(String(latex || ''), { throwOnError: true, displayMode: !!displayMode });
    return null;
  } catch (e) { return String((e && e.message) || e); }
}

// 大括号净深（跳过 \{ \} \\ 转义对）：截断公式的典型伤是多开未闭
function _latexBraceDepth(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
  }
  return depth;
}

// 本地启发式修复：逐条试，每一步都必须过 KaTeX 验证才算数，全不中返回 null（交给芯片）。
// 规则按报错信息驱动，不盲改——修不出来宁可保持原样，绝不越修越坏。
function _heuristicRepairLatex(latex, error, displayMode) {
  const s = String(latex || '');
  if (!s) return null;
  const err = String(error || '');
  const attempt = (candidate) => {
    const t = String(candidate || '').trim();
    if (!t || t === s) return null;
    return _validateLatex(t, displayMode) === null ? t : null;
  };
  // 1) 大括号配平
  const depth = _latexBraceDepth(s);
  if (depth > 0 && attempt(s + '}'.repeat(depth))) return s + '}'.repeat(depth);
  if (depth < 0 && attempt(s.replace(/\}+$/, (m) => m.slice(0, Math.max(0, m.length + depth))))) {
    return s.replace(/\}+$/, (m) => m.slice(0, Math.max(0, m.length + depth)));
  }
  // 2) \left 无 \right 收口
  const nL = (s.match(/\\left(?=[({[\|.]|$)/g) || []).length;
  const nR = (s.match(/\\right(?=[)}[\|.]|$)/g) || []).length;
  if (nL > nR) {
    const opens = s.match(/\\left([({[\|.])/g);
    const openCh = opens ? opens[opens.length - 1].slice(5) : '(';
    const closer = { '(': ')', '{': '}', '[': ']', '|': '|', '.': '.' }[openCh] || ')';
    const t = s + '\\right' + closer;
    if (attempt(t)) return t;
  }
  // 3) 矩阵环境被截断（报错点名 Expected & or … \end）→ 补 \end{环境}
  if (err.indexOf('Expected & or') >= 0 || err.indexOf('\\end at end of input') >= 0) {
    const opens = s.match(/\\begin\{([a-zA-Z*]+)\}/g) || [];
    const ends = s.match(/\\end\{([a-zA-Z*]+)\}/g) || [];
    if (opens.length > ends.length) {
      const env = (opens[opens.length - 1].match(/\{([a-zA-Z*]+)\}/) || [])[1];
      if (env && attempt(s + '\\end{' + env + '}')) return s + '\\end{' + env + '}';
    }
  }
  // 4) 尾部孤立的 \（截断残尾）
  if (/\\$/.test(s) && attempt(s.replace(/\\+$/, ''))) return s.replace(/\\+$/, '');
  // 5) 报错点名 & 且无矩阵环境 → 转义成 \&
  if (err.indexOf("got '&'") >= 0 && !/\\begin\{/.test(s)) {
    const t = s.replace(/&/g, '\\&');
    if (attempt(t)) return t;
  }
  // 6) KaTeX 不认识的命令 → 查降级表
  const undef = err.match(/Undefined control sequence: \\([A-Za-z]+)/);
  if (undef && Object.prototype.hasOwnProperty.call(_LATEX_REPAIR_CMD_FALLBACKS, undef[1])) {
    const t = s.replace(new RegExp('\\\\' + undef[1] + '(?![A-Za-z])'), _LATEX_REPAIR_CMD_FALLBACKS[undef[1]]);
    if (attempt(t)) return t;
  }
  // 7) ^/_ 后面缺组 → 补空组
  if (err.indexOf("Expected group after '^'") >= 0 || err.indexOf("Expected group after '_'") >= 0) {
    const t = s.replace(/([\^_])(?=$|[\s,;)\]}])/g, '$1{}');
    if (attempt(t)) return t;
  }
  // 8) 公式里混进裸 $（嵌套定界）→ 剥掉
  if (err.indexOf("'$'") >= 0 && /\$/.test(s)) {
    const t = s.replace(/\$/g, '');
    if (attempt(t)) return t;
  }
  return null;
}

function _latexRepairHash(s) {
  let h = 5381;
  const t = String(s || '');
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
  return h.toString(36) + t.length.toString(36);
}

// 剥掉块首尾定界符得裸 LaTeX（display/inline 判定与提取期同口径）
function _stripMathBlockDelimiters(text) {
  const t = String(text || '').trim();
  if (t.startsWith('$$') && t.endsWith('$$') && t.length > 4) return t.slice(2, -2).trim();
  if (t.startsWith('$') && t.endsWith('$') && t.length > 2) return t.slice(1, -1).trim();
  if (t.startsWith('\\(') && t.endsWith('\\)') && t.length > 4) return t.slice(2, -2).trim();
  if (t.startsWith('\\[') && t.endsWith('\\]') && t.length > 4) return t.slice(2, -2).trim();
  return t;
}

// 自愈统一处置口：拿裸 LaTeX＋报错＋模式，走「字典 → 启发式 → 芯片」三档。
// 返回 'fixed'（原位换好）/ 'chip'（落芯片）/ 'skip'（无父节点等边界）。
function _formulaSelfHeal(latex, error, displayMode, errEl, buildChipAt) {
  const dict = _loadLatexRepairs();
  let fixed = Object.prototype.hasOwnProperty.call(dict, latex) ? String(dict[latex]) : null;
  if (!fixed) {
    const repaired = _heuristicRepairLatex(latex, error, displayMode);
    if (repaired) { _saveLatexRepair(latex, repaired); fixed = repaired; }
  }
  if (fixed) {
    try {
      const holder = document.createElement('span');
      holder.innerHTML = window.katex.renderToString(fixed, { throwOnError: false, displayMode });
      while (holder.firstChild) buildChipAt.insertBefore(holder.firstChild, errEl);
      buildChipAt.removeChild(errEl);
      return 'fixed';
    } catch (e) { /* 换不动就落芯片 */ }
  }
  const fid = 'f' + _latexRepairHash(latex);
  const chip = document.createElement('span');
  chip.className = 'formula-broken';
  chip.setAttribute('data-fid', fid);
  chip.setAttribute('data-latex', latex);
  chip.setAttribute('data-err', error);
  chip.setAttribute('data-mode', displayMode ? 'display' : 'inline');
  chip.setAttribute('title', '公式渲染失败：' + (error || 'KaTeX 无法解析'));
  const codeEl = document.createElement('code');
  codeEl.textContent = latex.length > 60 ? latex.slice(0, 58) + '…' : latex;
  chip.appendChild(codeEl);
  if (!window.PHYMATHIA_READONLY) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'formula-broken-fix';
    btn.textContent = 'AI 修';
    btn.setAttribute('onclick', "repairBrokenFormula('" + fid + "')");
    chip.appendChild(btn);
  }
  buildChipAt.replaceChild(chip, errEl);
  return 'chip';
}

// 自愈扫描（_runKaTeX 末尾调用）。两条失败通道都要扫：
// ① .katex-error——KaTeX 直接渲染的报错标记（textContent 即原始公式）；
// ② .math-raw 里残留定界符的——auto-render 的定界扫描带花括号计数，括号不配对的
//    公式它认不出结尾、整段放弃并回填原文（截断损伤最常见的形态），不产生任何
//    错误标记，只能靠「渲染后仍残留 $$..$」发现。报错信息现场用验证器补拿。
function _chipifyKatexErrors(rootEl) {
  if (!rootEl || !rootEl.querySelectorAll || !window.katex || !window.renderMathInElement) return;
  for (const wrap of Array.from(rootEl.querySelectorAll('.math-raw'))) {
    const text = String(wrap.textContent || '').trim();
    if (!/^(\$\$|\$|\\\(|\\\[)/.test(text)) continue; // 已被 auto-render 成功替换的不含定界符
    const displayMode = wrap.getAttribute('data-mmode') === 'display';
    const latex = _stripMathBlockDelimiters(text);
    if (!latex) continue;
    _formulaSelfHeal(latex, _validateLatex(latex, displayMode) || 'KaTeX 无法解析', displayMode, wrap, wrap.parentNode);
  }
  for (const errEl of Array.from(rootEl.querySelectorAll('.katex-error'))) {
    if (errEl.closest('.formula-broken')) continue;
    const latex = String(errEl.textContent || '').trim();
    if (!latex) continue;
    const rawWrap = errEl.closest('.math-raw');
    const displayMode = !!(rawWrap && rawWrap.getAttribute('data-mmode') === 'display');
    const error = String(errEl.getAttribute('title') || '');
    _formulaSelfHeal(latex, error, displayMode, errEl, errEl.parentNode);
  }
}

// AI 修复：上下文只有公式本体＋KaTeX 报错行（纯语法问题不需要更多上下文），描述槽
// 优先、主模型槽兜底。返回值必须先过本地验证，修不好就明说，绝不把坏结果写进字典。
window.repairBrokenFormula = async function (fid) {
  const chips = document.querySelectorAll('.formula-broken[data-fid="' + fid + '"]');
  if (!chips.length) return;
  const first = chips[0];
  const latex = String(first.getAttribute('data-latex') || '');
  const error = String(first.getAttribute('data-err') || '');
  const displayMode = first.getAttribute('data-mode') === 'display';
  const btns = document.querySelectorAll('.formula-broken[data-fid="' + fid + '"] .formula-broken-fix');
  const setBtn = (text, disabled) => { for (const b of btns) { b.textContent = text; b.disabled = !!disabled; } };
  const fail = (msg) => { if (typeof showToast === 'function') showToast(msg); setBtn('AI 修', false); };
  setBtn('修复中…', true);
  try {
    let slot = null;
    let slotRole = '';
    if (typeof getActiveModelForRole === 'function') {
      slot = getActiveModelForRole('descriptor') || null;
      slotRole = 'descriptor';
      if (!slot || !slot.model) { slot = getActiveModelForRole('agent') || null; slotRole = 'agent'; }
    }
    if (!slot || !slot.model) return fail('先在模型设置里配一个模型（描述槽或主模型），才能用 AI 修公式');
    const payload = { latex, error, provider: slot.provider || '', api_key: slot.apiKey || '', model: slot.model || '', base_url: slot.baseUrl || '' };
    // 思考档跟实际被用的槽走（同主聊天口径）；修公式是小任务，档位过高只会更慢
    if (typeof getSlotThinkingForRole === 'function') payload.thinking = getSlotThinkingForRole(slotRole);
    const resp = await fetch('/api/models/fix-formula', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) {
      let detail = 'HTTP ' + resp.status;
      try { detail = String((await resp.json()).detail || detail).slice(0, 80); } catch (e) {}
      return fail('修复请求失败：' + detail);
    }
    const data = await resp.json();
    const fixed = String(data && data.latex || '').trim();
    if (!fixed || _validateLatex(fixed, displayMode) !== null) {
      return fail('AI 没能修好这条公式，试试重新生成这段内容');
    }
    _saveLatexRepair(latex, fixed);
    for (const chip of Array.from(chips)) {
      try {
        const holder = document.createElement('span');
        holder.innerHTML = window.katex.renderToString(fixed, { throwOnError: false, displayMode });
        const parent = chip.parentNode;
        if (!parent) continue;
        while (holder.firstChild) parent.insertBefore(holder.firstChild, chip);
        parent.removeChild(chip);
      } catch (e) {}
    }
    if (typeof showToast === 'function') showToast('公式已修复');
  } catch (e) {
    fail('修复请求失败：' + String((e && e.message) || e).slice(0, 80));
  }
};

// ====== Markdown + KaTeX + Mermaid 渲染 ======
function renderMarkdown(text, renderCtx = {}) {
  if (!text) return '';
  // 推理模型思考块全站兜底剥离（T85，口径对齐后端 harness/json_utils.py strip_reasoning）：
  // 成对块整段删；未闭合（max_tokens 截断）从开标签丢弃到结尾。各上游通道自剥之外的
  // 最后一道防线——旧缓存响应/漏接的上游仍可能把 <think> 带进渲染。
  text = text.replace(/<(think|thinking|reasoning|thought)>[\s\S]*?<\/\s*\1\s*>/gi, '');
  const _thinkOpen = text.match(/<(think|thinking|reasoning|thought)>/i);
  if (_thinkOpen) text = text.slice(0, _thinkOpen.index);
  // 苏格拉底状态标签只用于后端/知识过滤，不显示给用户
  text = text
    .replace(/<socratic_meta\b[^>]*>[\s\S]*?<\/socratic_meta>/gi, '')
    .replace(/<socratic_meta\b[^>]*\/?>/gi, '');
  // 兼容 AI 将 <formula> 包在 $$..$$ 或 $..$ 内的输出，避免双层定界符
  text = text.replace(/\${1,2}\s*<formula>([\s\S]*?)<\/formula>\s*\${1,2}/gi, (match, latex) => {
    return '$$' + _cleanFormulaLatex(latex) + '$$';
  });
  // AI 按规范标注的 <formula> 标签 → 转换为 $..$（KaTeX 正常渲染，标签本身不显示）
  text = text.replace(/<formula>([\s\S]*?)<\/formula>/gi, (match, latex) => {
    return '$$' + _cleanFormulaLatex(latex) + '$$';
  });
  // 未闭合 <formula>（流式截断/生成中断）：从标签起整段截掉，与 _graphFormulaDelimit
  // 预览路径同口径——半截公式转定界只会吃 KaTeX ParseError 变红，留着又是一行裸 LaTeX。
  // ``` 栅栏内不动（奇偶判定）：viz 页面里的标签由 iframe 桥 cvtFormulaTags 自行处理
  const _unclosedFormula = /<formula>(?![\s\S]*<\/formula>)/i.exec(text);
  if (_unclosedFormula && (text.slice(0, _unclosedFormula.index).match(/```/g) || []).length % 2 === 0) {
    text = text.slice(0, _unclosedFormula.index);
  }
  // <summary> 摘要标签仅用于知识库/公式描述，不渲染给用户
  text = text.replace(/<summary>[\s\S]*?<\/summary>/gi, '');
  // <viz-spec> 内容单（2026-12-13，模板化第 1 步）：必须在公式/围栏解析前整段拿走——
  // JSON 里的 LaTeX 反斜杠和 $ 不能被 Markdown/公式占位器改写；渲染交给 buildVizCard。
  const vizSpecBlocks = [];
  text = text.replace(/<viz-spec(?:\s[^>]*)?>[\s\S]*?<\/viz-spec>/gi, (block) => {
    const idx = vizSpecBlocks.length;
    vizSpecBlocks.push(block);
    return `<!--VIZ_SPEC_PLACEHOLDER_${idx}-->`;
  });
  // 流式期间内容单还没闭合：先整段藏起来，别让半截 JSON 当正文流过去。
  // 已闭合的块上面已经换成占位符，这里命中的只可能是最后一个未闭合的开标签。
  const _openVizSpec = text.search(/<viz-spec(?:\s[^>]*)?>/i);
  if (_openVizSpec >= 0) text = text.slice(0, _openVizSpec);
  // 内容单从 <viz> 里替换掉后，只剩空壳的 <viz></viz> 不留在正文里。
  text = text.replace(/<viz>\s*<\/viz>/gi, '');
  const mermaidBlocks = [];
  let processed = text.replace(/```mermaid\s*\n([\s\S]*?)```/g, (match, code) => {
    const idx = mermaidBlocks.length;
    mermaidBlocks.push(code.trim());
    return `<!--MERMAID_PLACEHOLDER_${idx}-->`;
  });
  // 公式占位符保护：marked 遵循 CommonMark 会把 \( 的反斜杠当转义符剥掉，
  // 导致 KaTeX 找不到公式边界。先提取公式为占位符，marked 解析后还原。
  const mathBlocks = [];
  const extractMath = (match) => {
    const idx = mathBlocks.length;
    mathBlocks.push(match);
    return `<!--MATH_PLACEHOLDER_${idx}-->`;
  };
  processed = processed
    .replace(/\$\$[\s\S]+?\$\$/g, extractMath)        // display: $$..$$
    .replace(/\\\[[\s\S]+?\\\]/g, extractMath)        // display: \[..\]
    .replace(/\$[^$\n]+?\$/g, extractMath)            // inline: $..$（不跨行，避免贪婪误匹配）
    .replace(/\\\([\s\S]+?\\\)/g, extractMath);       // inline: \(..\)
  let html = _sanitizeMarkdownHtml(marked.parse(processed));
  // 还原公式占位符（HTML 转义防 < > & 被当作标签；KaTeX auto-render 在文本节点中识别）
  // 同时匹配 marked 转义后的形式（&lt;!--...--&gt;），覆盖代码块内的占位符。
  // 正常位置的公式包一层 .math-raw 并标定界模式（display/inline）——_chipifyKatexErrors
  // 靠它知道原位重渲该用哪种模式；代码栅栏内保持纯文本（auto-render 不进 pre/code，
  // 也不会失败，无需参与自愈），包了 span 反而会污染 viz 源码
  html = html.replace(/&lt;!--MATH_PLACEHOLDER_(\d+)--&gt;|<!--MATH_PLACEHOLDER_(\d+)-->/g, (match, escapedIdx, rawIdx) => {
    const block = _decodeMathEntities(mathBlocks[parseInt(escapedIdx != null ? escapedIdx : rawIdx)]);
    if (escapedIdx != null) return escapeHtml(block);
    const mode = (block.startsWith('$$') || block.startsWith('\\[')) ? 'display' : 'inline';
    return '<span class="math-raw" data-mmode="' + mode + '">' + escapeHtml(block) + '</span>';
  });
  html = html.replace(/<!--MERMAID_PLACEHOLDER_(\d+)-->/g, (match, idx) => {
    const id = 'mermaid_' + Math.random().toString(36).substr(2, 9);
    return `<div class="mermaid-container"><pre class="mermaid-source" data-mermaid-src="${encodeURIComponent(mermaidBlocks[parseInt(idx)])}" style="display:none"></pre><div class="mermaid" id="${id}"></div><div class="mermaid-scroll-hint">← 左右滑动查看完整图谱 →</div></div>`;
  });
  // 内容单占位 → 本地模板生成的完整 HTML → 同一套 iframe 卡片。失败也出卡：
  // 错误卡带错误原因和原文，比正文里露一坨 JSON 好排查。
  if (vizSpecBlocks.length) {
    html = html.replace(/<!--VIZ_SPEC_PLACEHOLDER_(\d+)-->/g, (match, idx) => {
      const block = vizSpecBlocks[parseInt(idx, 10)] || '';
      const card = typeof vizSpecCardHtml === 'function'
        ? vizSpecCardHtml(block)
        : { ok: false, html: '<pre>' + escapeHtml(block) + '</pre>' };
      const slotKey = (renderCtx.parentId || 'anon') + ':' + (renderCtx.slotPrefix || '') + 'spec:' + idx;
      return _vizCardForContent(card.html, renderCtx, slotKey,
        card.ok && card.spec ? { spec: card.spec, raw: block } : null);
    });
  }
  // 识别 HTML 代码块，替换为 iframe 可视化卡片
  let vizSlot = 0;
  html = html.replace(/<pre><code class="language-html">([\s\S]*?)<\/code><\/pre>/gi, function(match, codeContent) {
    const decodedHtml = _decodeHTMLEntities(codeContent);
    // 过滤太短的片段（不是完整的可视化页面）
    if (decodedHtml.trim().length < 100 || !/<html[\s>]|<!doctype|<body[\s>]/i.test(decodedHtml)) {
      return match;  // 非完整 HTML 页面，保留代码块
    }
    // DOMPurify vendor 加载失败时拒绝转可执行 iframe，降级保留纯代码文本
    // （叠加 URL ?question= 自动发送的暴露面，降级模式下不再执行 AI 生成的脚本）
    if (!window.DOMPurify) return match;
    // 流式期间同一消息每帧重渲染都会走到这里：按「渲染上下文+代码块序号」复用
    // 同一 vizId 覆盖式更新，避免每次都新建条目把几十~几百 KB 的完整 HTML
    // （含桥接脚本）反复塞进 _vizStore 只增不减；内容 hash 再做一层跨消息去重
    // slotPrefix：流式增量渲染按块拆开调 renderMarkdown，每块的序号都从 0 起，
    // 不加前缀会互相覆盖同一槽位（冻结块与尾块各有一张 viz 时必撞）
    const slotKey = (renderCtx.parentId || 'anon') + ':' + (renderCtx.slotPrefix || '') + vizSlot++;
    return _vizCardForContent(decodedHtml, renderCtx, slotKey);
  });
  pruneVizStore();
  // 为 .html 链接添加 target="_blank" 和 download 属性
  // 先处理已存在 target 的链接（替换 target 值）
  html = html.replace(/<a\b([^>]*?)href="([^"]*\.html[^"]*)"([^>]*?)>/gi, function(match, before, url, after) {
    // 如果已经有 target，替换它；否则添加
    let attrs = before + 'href="' + url + '"' + after;
    if (/\btarget=/.test(attrs)) {
      attrs = attrs.replace(/\btarget="[^"]*"/, 'target="_blank"');
    } else {
      attrs += ' target="_blank"';
    }
    if (!/\bdownload\b/.test(attrs)) attrs += ' download';
    if (!/\brel=/.test(attrs)) attrs += ' rel="noopener noreferrer"';
    return '<a' + attrs + '>';
  });
  // 处理单引号的情况
  html = html.replace(/<a\b([^>]*?)href='([^']*\.html[^']*)'([^>]*?)>/gi, function(match, before, url, after) {
    let attrs = before + "href='" + url + "'" + after;
    if (/\btarget=/.test(attrs)) {
      attrs = attrs.replace(/\btarget='[^']*'/, "target='_blank'");
    } else {
      attrs += " target='_blank'";
    }
    if (!/\bdownload\b/.test(attrs)) attrs += ' download';
    if (!/\brel=/.test(attrs)) attrs += ' rel="noopener noreferrer"';
    return '<a' + attrs + '>';
  });
  html = convertLearnDirections(html, renderCtx);
  html = convertSocraticQuestions(html, renderCtx);
  return html;
}

// ====== XML 标签处理（流式&最终渲染） ======
function stripXmlTags(text) {
  return text.replace(/<\/?(physics|math|graph|viz|extend)>/gi, '');
}

function parseXmlSections(content) {
  var tags = ['physics', 'math', 'graph', 'viz', 'extend'];
  var sections = {};
  for (var i = 0; i < tags.length; i++) {
    var tag = tags[i];
    var re = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'i');
    var m = content.match(re);
    if (m) sections[tag] = m[1].trim();
  }
  // 内容单（2026-12-13）：顶层标签，允许带属性；其它分节容错口径不变。
  var spec = content.match(/<viz-spec(?:\s[^>]*)?>([\s\S]*?)<\/viz-spec>/i);
  if (spec) sections['viz-spec'] = spec[1].trim();
  return sections;
}

const MODULE_BUBBLE_META = {
  physics: { label: '物理视角', colorClass: 'physics-bubble', icon: (ICON_OPTIONS.find(o => o.id === 'mechanics') || {}).svg },
  math: { label: '数学视角', colorClass: 'math-bubble', icon: (ICON_OPTIONS.find(o => o.id === 'function') || {}).svg },
  graph: { label: '知识图谱', colorClass: 'graph-bubble', icon: (ICON_OPTIONS.find(o => o.id === 'graph') || {}).svg },
  viz: { label: '交互可视化', colorClass: 'viz-bubble', icon: UI_ICON_SVG.monitor },
  extend: { label: '延伸思考', colorClass: 'extend-bubble', icon: UI_ICON_SVG.lightbulb },
  socratic: { label: '苏格拉底追问', colorClass: 'socratic-bubble', icon: UI_ICON_SVG.question },
  learn: { label: '进阶学习', colorClass: 'learn-bubble', icon: UI_ICON_SVG.cap },
};

function _splitVizFromGraph(graphRaw) {
  let graphContent = String(graphRaw || '');
  let vizContent = '';
  const htmlMatch = graphContent.match(/```html[\s\S]*?```/gi);
  if (htmlMatch) {
    vizContent = htmlMatch.join('\n\n');
    graphContent = graphContent.replace(/```html[\s\S]*?```/gi, '').trim();
  }
  return { graphContent, vizContent };
}

function _extractBranchTopic(msg, content) {
  const text = String(content || '').trim();
  if (!text) return '';

  if (msg.branchType === 'socratic') {
    const socraticMatch = text.match(/追问问题[：:]\s*([^\n]+)/);
    if (socraticMatch && socraticMatch[1].trim()) return socraticMatch[1].trim();
    return text.replace(/^\[苏格拉底回答\]\s*/i, '').split('\n')[0].trim() || text;
  }

  // 「我没看懂…」三族正则是存量兼容（2026-10-17 没看懂分支退役）：只读旧会话里
  // 已落盘的 confused 分支消息来提取话题，不再有任何入口会产生这类消息。
  const promptPatterns = [
    /^请从(?:物理|数学)视角(?:继续深入|进一步深入)?讲解[：:]\s*/,
    /^请围绕延伸思考继续展开讲解[：:]\s*/,
    /^请围绕苏格拉底追问继续展开讲解[：:]\s*/,
    /^苏格拉底追问里的问题我没看懂[^：:]*[：:]\s*/,
    /^请围绕进阶学习方向继续展开讲解[：:]\s*/,
    /^进阶学习方向里的内容我没看懂[^：:]*[：:]\s*/,
    /^请进一步解释(?:知识图谱中的概念关系和箭头含义|交互式可视化中的元素如何对应物理现象和公式)[：:]\s*/,
    /^你刚才从「[^」]+」讲解的部分我没看懂[^：:]*[：:]\s*/,
    /^你生成的「[^」]+」我没看懂[^：:]*[：:]\s*/,
    /^延伸思考里的内容我没看懂[^：:]*[：:]\s*/,
    /^请详细讲解[：:]\s*/,
  ];
  for (const pattern of promptPatterns) {
    if (pattern.test(text)) {
      const topic = text.replace(pattern, '').trim();
      return topic || text;
    }
  }
  return text;
}

function _findOriginalQuestion(messageId) {
  let searchFrom = chatHistory.length - 1;
  const targetId = String(messageId || '');
  if (targetId) {
    const targetIndex = chatHistory.findIndex(msg => String(msg.timestamp || '') === targetId);
    if (targetIndex >= 0) searchFrom = targetIndex;
  }
  for (let i = searchFrom; i >= 0; i--) {
    const msg = chatHistory[i];
    if (msg.role !== 'user') continue;
    const content = String(msg.content || '').trim();
    if (!content) continue;
    if (msg.branchType && msg.branchType !== 'main') return _extractBranchTopic(msg, content);
    return content;
  }
  return '';
}

function _modulePrompt(moduleKey, type, originalQuestion) {
  const question = originalQuestion || '当前问题';
  // 困惑语槽已随「没看懂」分支退役（2026-10-17），只余 followup。
  const prompts = {
    physics: {
      followup: '请从物理视角继续深入讲解：' + question,
    },
    math: {
      followup: '请从数学视角进一步深入讲解：' + question,
    },
    graph: {
      followup: '请进一步解释知识图谱中的概念关系和箭头含义：' + question,
    },
    viz: {
      followup: '请进一步解释交互式可视化中的元素如何对应物理现象和公式：' + question,
    },
    extend: {
      followup: '请围绕延伸思考继续展开讲解：' + question,
    },
    socratic: {
      followup: '请围绕苏格拉底追问继续展开讲解：' + question,
    },
    learn: {
      followup: '请围绕进阶学习方向继续展开讲解：' + question,
    },
  };
  // 画像化：学习画像开启时，延伸思考/进阶学习结合目标与薄弱点（静默生效，文本自然带依据）
  try {
    const _profileCtx = (typeof memoryCachedContext === 'function') ? memoryCachedContext() : '';
    if (_profileCtx) {
      if (moduleKey === 'learn' && type === 'followup') {
        return '请结合我的学习画像（' + _profileCtx + '），围绕进阶学习方向推荐并讲解接下来最值得学习的内容：' + question;
      }
      if (moduleKey === 'extend' && type === 'followup') {
        return '请结合我的学习画像（' + _profileCtx + '），围绕延伸思考继续展开讲解：' + question;
      }
    }
  } catch (e) { /* 画像不可用时静默降级 */ }
  const modulePrompts = prompts[moduleKey] || prompts.extend;
  return modulePrompts[type] || modulePrompts.followup;
}

// T361：分支主题取材——消息派生节点按锚点回溯原始问题；自定义节点没有消息表，
// 退回节点自身的标题/正文首段（工作流的真实上下文由上游连线带，这里只做弹窗预填）。
function _branchTopicForNode(node) {
  if (!node) return '';
  if (node.messageIndex >= 0) {
    const msg = (typeof _getChatHistory === 'function' ? _getChatHistory() : [])[node.messageIndex];
    return _findOriginalQuestion(String((msg && msg.timestamp) || node.timestamp || ''));
  }
  const content = (typeof _nodeStoredContent === 'function') ? _nodeStoredContent(node) : (node.content || '');
  const text = String(node.title || node.label || content || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 80);
}

// 分支锚点统一构造（T361）：带宿主节点 id/端口时，弹窗提交走工作流链路；
// 解析不到宿主（存量消息已被删/画布已切）才回落旧锚点发送。
function _branchAnchorFor(node, messageId, moduleKey, branchType, label) {
  const host = node || ((typeof _resolveBranchHostNode === 'function')
    ? _resolveBranchHostNode(messageId, moduleKey) : null);
  return {
    parentId: messageId || '',
    sourceModule: moduleKey,
    branchType: branchType,
    branchId: _genBranchId(),
    branchLabel: label,
    ...(host ? {
      nodeId: host.id,
      sourcePort: (typeof _branchSourcePort === 'function') ? _branchSourcePort(host, branchType) : 'out-0',
    } : {}),
  };
}

function followUpModule(moduleKey, messageId, event, nodeId) {
  event?.stopPropagation();
  const meta = MODULE_BUBBLE_META[moduleKey] || MODULE_BUBBLE_META.extend;
  const node = (nodeId && typeof _findGraphNode === 'function') ? _findGraphNode(nodeId) : null;
  const originalQuestion = _branchTopicForNode(node) || _findOriginalQuestion(messageId);
  const anchor = _branchAnchorFor(node, messageId, moduleKey, 'followup', '追问：' + meta.label);
  const question = _modulePrompt(moduleKey, 'followup', originalQuestion);
  // 旧「无弹窗时退回输入框」回退已随输入框一起退役（2026-09-25 化石清扫）：
  // openBranchModal 是唯一通道，锚点在弹窗确认时才挂上
  window.openBranchModal('追问：' + meta.label, question, anchor);
}

window.followUpModule = followUpModule;
// 「没看懂」分支的两个入口函数与 viz 工具栏「?」钮已于 2026-10-17 随 T335 整体退役：
// confused 是唯一没有真实产品入口兜底的老分支，且「换更简单讲法」的诉求已被
// 「重新生成」面板的带字修订覆盖。检测页「这题没看懂」与画像账本是 T174 独立功能，
// 与此处无关，勿连带。

function convertLearnDirections(html, renderCtx = {}) {
  const parentId = _escapeAttr(renderCtx.parentId || '');
  const sourceModule = _escapeAttr(renderCtx.sourceModule || 'extend');
  const buildButtons = (listContent) => {
    const items = [];
    const liRegex = /<li>([\s\S]*?)<\/li>/g;
    let liMatch;
    while ((liMatch = liRegex.exec(listContent)) !== null) {
      const text = liMatch[1].replace(/<[^>]+>/g, '').trim();
      if (text) items.push(text);
    }
    if (items.length === 0) return '';
    return items.map(item => {
      const question = '请详细讲解：' + item;
      const encoded = encodeURIComponent(question);
      return `<button class="learn-dir-btn" type="button" data-send="${encoded}" data-parent-msg="${parentId}" data-source-module="${sourceModule}" data-branch-type="learn" data-branch-label="${_escapeAttr('进阶学习：' + item)}">${escapeHtml(item)}</button>`;
    }).join('');
  };

  if (renderCtx.sourceModule === 'learn') {
    return html.replace(/(<ul>|<ol>)([\s\S]*?)(<\/ul>|<\/ol>)/gi, (match, openTag, listContent, closeTag) => {
      const buttons = buildButtons(listContent);
      return buttons ? `<div class="learn-dir-section">${buttons}</div>` : match;
    });
  }

  return html.replace(
    /(<h[1-6][^>]*>.*?进阶学习方向.*?<\/h[1-6]>)(\s*(?:<ul>|<ol>))([\s\S]*?)(<\/ul>|<\/ol>)/gi,
    (match, header, openTag, listContent, closeTag) => {
      const buttons = buildButtons(listContent);
      return buttons ? `${header}<div class="learn-dir-section">${buttons}</div>` : match;
    }
  );
}

function convertSocraticQuestions(html, renderCtx = {}) {
  const parentId = _escapeAttr(renderCtx.parentId || '');
  const allowFallback = renderCtx.socraticFallback === true;
  const sourceModule = _escapeAttr(renderCtx.sourceModule || 'extend');
  return html.replace(/<li>([\s\S]*?)<\/li>/g, (match, inner) => {
    const rawText = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    let levelName = '';
    let question = '';
    const levelMatch = rawText.match(/^\s*\[?(基础|进阶|拓展)(?:题|层)?\]?\s*[:：]?\s*(.*)$/);
    if (levelMatch) {
      levelName = levelMatch[1];
      question = (levelMatch[2] || rawText).replace(/^❓\s*/, '').trim();
    } else if (allowFallback && /[？?]\s*$/.test(rawText) && rawText.length <= 60) {
      // 兜底：AI 未按 [基础]/[进阶]/[拓展] 前缀输出时，把短问句也转成「我来回答」入口
      levelName = '基础';
      question = rawText;
    }
    if (!question) return match;
    const level = levelName === '基础' ? 'basic' : levelName === '进阶' ? 'advanced' : 'expand';
    const encoded = encodeURIComponent(question);
    return `<li class="socratic-item" data-socratic-level="${level}">
      <div class="socratic-question">${escapeHtml(question)}</div>
      <div class="socratic-actions">
        <button class="socratic-btn socratic-answer level-${level}" type="button" data-socratic-answer="${encoded}" data-socratic-level="${level}" data-parent-msg="${parentId}" data-socratic-source="${sourceModule}">我来回答</button>
        <button class="socratic-btn socratic-hint level-${level}" type="button" data-socratic-hint="${encoded}" data-socratic-level="${level}" data-parent-msg="${parentId}" data-socratic-source="${sourceModule}">给点提示</button>
        <button class="socratic-btn socratic-explain level-${level}" type="button" data-socratic-explain="${encoded}" data-socratic-level="${level}" data-parent-msg="${parentId}" data-socratic-source="${sourceModule}">看讲解</button>
      </div>
    </li>`;
  });
}

// T361：按钮 → 宿主节点解析（内容按钮只带 timestamp+模块名，宿主节点现场反查）
function _branchEntryHost(btn) {
  const parentMsg = btn.getAttribute('data-parent-msg') || '';
  const sourceModule = btn.getAttribute('data-socratic-source')
    || btn.getAttribute('data-source-module') || 'extend';
  const host = (typeof _resolveBranchHostNode === 'function')
    ? _resolveBranchHostNode(parentMsg, sourceModule) : null;
  return { parentMsg: parentMsg, sourceModule: sourceModule, host: host };
}

function _branchEntryOpts(info, branchType) {
  const host = info && info.host;
  return {
    sourceNodeId: (host && host.id) || '',
    sourcePort: (host && typeof _branchSourcePort === 'function') ? _branchSourcePort(host, branchType) : '',
  };
}

document.addEventListener('click', function(e) {
  const answerBtn = e.target.closest('[data-socratic-answer]');
  if (answerBtn) {
    e.preventDefault();
    const question = decodeURIComponent(answerBtn.getAttribute('data-socratic-answer'));
    const level = answerBtn.getAttribute('data-socratic-level') || 'basic';
    // 旧「无闭环函数时退回输入框」回退已退役（2026-09-25 化石清扫）：
    // startSocraticAnswer 是唯一通道（聊天分支闭环的状态机入口）
    const info = _branchEntryHost(answerBtn);
    window.startSocraticAnswer(question, level, info.parentMsg, info.sourceModule,
      undefined, undefined, undefined, _branchEntryOpts(info, 'socratic'));
    return;
  }
  const hintBtn = e.target.closest('[data-socratic-hint]');
  if (hintBtn) {
    e.preventDefault();
    const question = decodeURIComponent(hintBtn.getAttribute('data-socratic-hint'));
    const level = hintBtn.getAttribute('data-socratic-level') || 'basic';
    if (typeof window.startSocraticHint === 'function') {
      const info = _branchEntryHost(hintBtn);
      window.startSocraticHint(question, level, info.parentMsg, info.sourceModule, _branchEntryOpts(info, 'socratic'));
    }
    return;
  }
  const explainBtn = e.target.closest('[data-socratic-explain]');
  if (explainBtn) {
    e.preventDefault();
    const question = decodeURIComponent(explainBtn.getAttribute('data-socratic-explain'));
    const level = explainBtn.getAttribute('data-socratic-level') || 'basic';
    if (typeof window.startSocraticExplain === 'function') {
      const info = _branchEntryHost(explainBtn);
      window.startSocraticExplain(question, level, info.parentMsg, info.sourceModule, _branchEntryOpts(info, 'socratic'));
    }
    return;
  }
  const quickBtn = e.target.closest('[data-send]');
  if (quickBtn) {
    e.preventDefault();
    _submitBranchQuickButton(quickBtn);
  }
});

// T361：方向钮/快捷提问钮的落点（抽成具名函数，行为可测）。宿主节点解析得到就走
// 工作流链路（问题＋分析＋模块逐节点生成）；解析不到才回落旧锚点发送。
function _submitBranchQuickButton(btn) {
  const question = decodeURIComponent(btn.getAttribute('data-send'));
  const branchType = btn.getAttribute('data-branch-type');
  const info = _branchEntryHost(btn);
  if (info.host && branchType && typeof window.startQuestionWorkflow === 'function') {
    window.startQuestionWorkflow(question, {
      sourceNodeId: info.host.id,
      sourcePort: _branchEntryOpts(info, branchType).sourcePort || 'out-0',
      queueLabel: branchType === 'learn' ? '进阶学习' : '追问',
    });
    return true;
  }
  const anchor = branchType ? {
    parentId: info.parentMsg,
    sourceModule: info.sourceModule,
    branchType,
    branchId: _genBranchId(),
    branchLabel: btn.getAttribute('data-branch-label') || question,
  } : null;
  if (anchor && typeof window.sendBranchQuick === 'function') {
    window.sendBranchQuick(question, anchor);
    return true;
  }
  if (typeof showToast === 'function') {
    // 2026-09-25 线性主聊天退役：无锚快捷发送已删（在站按钮全部带 branch-type）
    showToast('快捷提问丢失锚点，请在画布节点上重试');
  }
  return false;
}

function sanitizeMermaidCode(code) {
  // 1. 确保 flowchart 声明存在
  let lines = code.split('\n');
  const firstLine = lines[0].trim().toLowerCase();
  const isFlowchart = firstLine.startsWith('graph') || firstLine.startsWith('flowchart');
  if (!isFlowchart) {
    // 尝试添加 flowchart 声明（--> 与 -> 两种边写法；原代码同一条件写了两遍，单箭头漏配）
    if (firstLine.match(/^[A-Za-z]\s*-->/) || firstLine.match(/^[A-Za-z]\s*->/)) {
      lines.unshift('graph TD');
    }
  }
  // 2. 修复节点文字中的特殊字符
  // Mermaid 节点中括号()会导致解析错误，用下划线替换
  lines = lines.map(line => {
    // 只处理包含节点定义的行(有 --> 或 --- 等连接符)
    if (line.includes('-->') || line.includes('---') || line.includes('->') || line.includes('-.->')) {
      // 修复方括号内的括号问题: [位移x(t)] → [位移x_t_]
      line = line.replace(/\[([^\]]*?)\]/g, (match, inner) => {
        // 替换圆括号为下划线标记
        const fixed = inner.replace(/\(/g, '_').replace(/\)/g, '_');
        return '[' + fixed + ']';
      });
      // 修复圆括号节点: (text) 中的嵌套括号
      line = line.replace(/\(([^)]*?)\)/g, (match, inner) => {
        if (inner.includes('(') || inner.includes(')')) {
          const fixed = inner.replace(/\(/g, '_').replace(/\)/g, '_');
          return '(' + fixed + ')';
        }
        return match;
      });
    }
    return line;
  });
  // 3. 移除空行（Mermaid 对空行敏感）
  lines = lines.filter((line, idx) => idx === 0 || line.trim() !== '');
  let out = lines.join('\n');
  // 4. 节点标签里的数学式：mermaid 渲染前会把标签内容 HTML 转义，数学比较符
  // `>` `<` 变成 &gt; &lt;，其内置 KaTeX 解析就被 & 呛死（实测 \kappa>0 →
  // ParseError「Expected 'EOF', got '&'」，2026-10-01 真机定位）。数学段（$…$ /
  // $$…$$）内把比较符换成 KaTeX 等价命令 \gt / \lt——箭头 --> 在数学段外不受影响。
  out = out.replace(/\$\$?[^$]*\$\$?/g, seg => seg
    .replace(/>(?!=)/g, '\\gt ')
    .replace(/<(?![!=])/g, '\\lt '));
  return out;
}

// ===== Mermaid SVG 缓存 =====
// 同一段 mermaid 源码会被反复解析（画布全量重建、切会话、消息重渲染都会生成新的
// .mermaid 空节点），render() 解析一次几十毫秒起。按「主题+源码 hash」缓存 SVG 字符串，
// 命中时把旧渲染 id 整体替换为新 id——SVG 内部的 marker/clipPath 引用都以后缀形式
// 派生自渲染 id，整串替换后引用关系保持成立。
const _mermaidSvgCache = new Map(); // cacheKey -> { svg, baseId }
const MERMAID_SVG_CACHE_MAX = 40;

function _mermaidSvgReid(svg, oldId, newId) {
  if (oldId === newId || svg.indexOf(oldId) === -1) return svg;
  return svg.split(oldId).join(newId);
}

function _mermaidSvgCacheGet(key) {
  const hit = _mermaidSvgCache.get(key);
  if (hit) { // Map 按插入序淘汰：命中后重插保持 LRU 语义
    _mermaidSvgCache.delete(key);
    _mermaidSvgCache.set(key, hit);
  }
  return hit;
}

function _mermaidSvgCachePut(key, svg, baseId) {
  if (_mermaidSvgCache.size >= MERMAID_SVG_CACHE_MAX) {
    const oldest = _mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) _mermaidSvgCache.delete(oldest);
  }
  _mermaidSvgCache.set(key, { svg, baseId });
}

async function renderMermaidInElement(element) {
  const mermaidDivs = element.querySelectorAll('.mermaid:not([data-processed="true"])');
  for (const div of mermaidDivs) {
    try {
      const sourceEl = div.previousElementSibling;
      let code = '';
      if (sourceEl && sourceEl.dataset.mermaidSrc) {
        code = decodeURIComponent(sourceEl.dataset.mermaidSrc);
        // data-mermaid-src 是 escapeHtml 后再 encode 的：数学比较符（> < &）以实体
        // 形态进来，mermaid 内置 KaTeX 解析会被 & 呛死（实测 \kappa&gt;0 → ParseError，
        // 2026-10-01 真机定位）。textarea roundtrip 做一次标准实体还原——代码里本来就
        // 写着 &gt; 字面量的经过同样转义链也能正确还原，不会双重反转。
        code = _unescapeHtmlEntities(code);
      } else {
        code = div.textContent.trim();
      }
      if (!code) continue;
      // 预处理 mermaid 代码，修正常见语法问题
      code = sanitizeMermaidCode(code);
      const id = div.id || ('m_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 5));
      const renderId = id + '_svg';
      const mermaidInstance = (typeof ensureMermaid === 'function')
        ? await ensureMermaid()
        : (window.mermaid || null);
      if (!mermaidInstance) throw new Error('Mermaid 未加载');
      // 主题进 key：SVG 若是 CSS 变量驱动，两主题产物相同（缓存照常命中）；
      // 若不是，则各主题各留一份，切主题后新图不会用错配色
      const cacheKey = (document.documentElement.getAttribute('data-theme') || 'dark') + '|' + _vizHash(code);
      const cached = _mermaidSvgCacheGet(cacheKey);
      let svg;
      if (cached) {
        svg = _mermaidSvgReid(cached.svg, cached.baseId, renderId);
      } else {
        svg = (await mermaidInstance.render(renderId, code)).svg;
        _mermaidSvgCachePut(cacheKey, svg, renderId);
      }
      div.innerHTML = svg;
      div.setAttribute('data-processed', 'true');
      // 移动端：给知识图谱容器添加捏合缩放
      const container = div.closest('.mermaid-container');
      if (container && 'ontouchstart' in window) {
        let scale = 1;
        let lastDist = 0;
        container.addEventListener('touchstart', (e) => {
          if (e.touches.length === 2) {
            lastDist = Math.hypot(
              e.touches[0].clientX - e.touches[1].clientX,
              e.touches[0].clientY - e.touches[1].clientY
            );
          }
        }, { passive: true });
        container.addEventListener('touchmove', (e) => {
          if (e.touches.length === 2) {
            const dist = Math.hypot(
              e.touches[0].clientX - e.touches[1].clientX,
              e.touches[0].clientY - e.touches[1].clientY
            );
            if (lastDist > 0) {
              scale = Math.min(Math.max(scale * (dist / lastDist), 0.5), 3);
              div.style.transform = `scale(${scale})`;
              div.style.transformOrigin = 'center center';
            }
            lastDist = dist;
          }
        }, { passive: true });
      }
    } catch(e) {
      console.warn('Mermaid render failed:', e);
      const sourceEl = div.previousElementSibling;
      let rawCode = '';
      try {
        rawCode = sourceEl && sourceEl.dataset && sourceEl.dataset.mermaidSrc ? decodeURIComponent(sourceEl.dataset.mermaidSrc) : div.textContent;
      } catch (de) {
        rawCode = div.textContent;
      }
      div.innerHTML = '<div style="color:var(--danger-fg);font-size:12px;margin-bottom:6px">图表渲染失败 <button onclick="retryMermaid(this)" style="margin-left:8px;padding:2px 8px;font-size:11px;background:var(--btn-active-bg);border:1px solid var(--btn-active-border);color:var(--accent);border-radius:4px;cursor:pointer">重试</button></div><pre style="font-size:11px;margin-top:4px;white-space:pre-wrap">' + escapeHtml(rawCode) + '</pre>';
      div.setAttribute('data-processed', 'error');
    }
  }
}

// HTML 实体还原（&gt; &lt; &amp; &quot; &#39; 等）：唯一可靠的反转是用浏览器自己的
// 解析器走一遭，手写映射表追不全转义链
function _unescapeHtmlEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = String(s || '');
  return t.value;
}

async function retryMermaid(btn) {
  const div = btn.closest('.mermaid') || btn.parentElement.parentElement;
  if (!div) return;
  div.removeAttribute('data-processed');
  const container = div.parentElement;
  if (container) await renderMermaidInElement(container);
}

const _KATEX_OPTIONS = {
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\[', right: '\\]', display: true },
    { left: '\\(', right: '\\)', display: false }
  ],
  throwOnError: false
};
let _katexFallbackState = 0; // 0=未加载 1=加载中 2=成功 3=失败
let _katexFallbackQueue = [];

function _runKaTeX(element) {
  if (!element || !window.renderMathInElement) return;
  try {
    renderMathInElement(element, _KATEX_OPTIONS);
  } catch (e) {
    console.warn('KaTeX 渲染失败：', e);
  }
  // 自愈层：KaTeX 自己判过的失败处（.katex-error）做字典/启发式/芯片三处置
  try { _chipifyKatexErrors(element); } catch (e) {}
}

function _ensureKaTeX(callback) {
  if (window.renderMathInElement) { callback && callback(); return; }
  if (_katexFallbackState === 2) { callback && callback(); return; }
  if (_katexFallbackState === 3) {
    console.warn('KaTeX 备用 CDN 加载失败，公式将保持原文');
    return;
  }
  if (_katexFallbackState === 1) { if (callback) _katexFallbackQueue.push(callback); return; }
  _katexFallbackState = 1;
  // T17③：首次触发加载的这次调用同样入队——onload 只 flush 队列，漏队的回调会被静默丢掉
  if (callback) _katexFallbackQueue.push(callback);
  if (!document.querySelector('link[href*="katex.min.css"]')) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/katex/katex.min.css';
    document.head.appendChild(css);
  }
  const js = document.createElement('script');
  js.src = '/vendor/katex/katex.min.js';
  const auto = document.createElement('script');
  auto.src = '/vendor/katex/contrib/auto-render.min.js';
  auto.onload = function () {
    _katexFallbackState = 2;
    const queue = _katexFallbackQueue.slice();
    _katexFallbackQueue = [];
    queue.forEach(function (fn) { fn && fn(); });
    // 补渲：加载完成前已渲染的内容重新走一遍公式渲染
    if (typeof graphInner !== 'undefined' && graphInner) { try { _runKaTeX(graphInner); } catch (e) {} }
    // T122：Φ 面板只剩对话区一个容器（结果区已并入对话流），公式补渲只跑它
    ['graphHarnessChat'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) { try { _runKaTeX(el); } catch (e) {} }
    });
  };
  auto.onerror = function () { _katexFallbackState = 3; };
  document.head.appendChild(js);
  document.head.appendChild(auto);
}

function renderMath(element) {
  if (!element) return;
  _ensureKaTeX(function () { _runKaTeX(element); });
}

// ====== 智能滚动（已于 2026-09-25/26 随线性主聊天退役删除）======
// 原 initSmartScroll / scrollToBottom / userScrolledUp 三件套只服务聊天消息列表的
// 「用户上滑后不打断」逻辑；#chatMessages 容器随聊天 UI 下线（v1.2.3 69676c9）后
// 三函数恒早退（调用点也已一并删除），故整体移除。滚动到画布内容用节点聚焦
// focusGraphNode / focusGraphNodeById 里的 _centerGraphOnNode。
