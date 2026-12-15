// ====== 可视化 iframe 划词追问桥（2026-12-16） ======
// viz iframe 是 sandbox="allow-scripts"（无 allow-same-origin），父页面读不到内部
// DOM/Selection，所以选区提取、浮条、复制拦截都必须在 iframe 内完成，跨边界只走
// postMessage。这里同时放：
//   ① _VIZ_SELECTION_BRIDGE：注入到每个 viz 成品 HTML 里的自包含桥脚本；
//   ② 宿主侧共用件：按六项划词设置/只读/发送链算配置、推配置（设置页调用
//      vizSelectionSettingsChanged）、预览页/主应用共用口径。
// 注入时机在 _sanitizeVizHtml 之后（render.js buildVizCard）；桥内 UI 全部带
// data-pm-phi-ignore，避免被 Φ 元素选择/截图误收。

// 宿主侧配置：作用域 'card'（主页面内嵌卡，只认总开关）、'fullscreen'（全屏，
// 总开关∧「本页全屏」）、'preview'（新窗口，总开关∧「新窗口预览」）。
const _VIZ_SEL_DEFAULT_Q = '请把这段再展开讲讲';
const _VIZ_SEL_ROUTE_FALLBACK = 'phymathia_node_fs_followup_route';

function _vizSelPref(storageKey, literal, fallback) {
  const key = (typeof storageKey === 'string' && storageKey) ? storageKey : literal;
  try {
    if (typeof selectionPrefOn === 'function') return selectionPrefOn(key);
    const v = localStorage.getItem(key);
    return v == null || v !== '0';
  } catch (e) { return fallback !== false; }
}

function _vizSelMasterOn() {
  const key = (typeof STORAGE_KEY_SELECTION_ASSISTANT === 'string' && STORAGE_KEY_SELECTION_ASSISTANT)
    ? STORAGE_KEY_SELECTION_ASSISTANT : 'phymathia_selection_assistant';
  return _vizSelPref(key, key, true);
}

function _vizSelActionOn(name, fallback) {
  try {
    if (typeof selectionActionOn === 'function') return selectionActionOn(name);
    const raw = localStorage.getItem('phymathia_selection_actions');
    if (raw == null || raw === '') return true;
    return (',' + raw + ',').indexOf(',' + name + ',') !== -1;
  } catch (e) { return fallback !== false; }
}

function _vizSelAutoEnabled() {
  try {
    if (typeof followupAutoRouteEnabled === 'function') return followupAutoRouteEnabled();
    return localStorage.getItem('phymathia_followup_auto_route') === '1';
  } catch (e) { return false; }
}

function _vizSelRouteKey() {
  return (typeof STORAGE_KEY_NODE_FS_ROUTE === 'string' && STORAGE_KEY_NODE_FS_ROUTE)
    ? STORAGE_KEY_NODE_FS_ROUTE : _VIZ_SEL_ROUTE_FALLBACK;
}

function _vizSelRouteCurrent() {
  const auto = _vizSelAutoEnabled();
  let saved = '';
  try { saved = String(localStorage.getItem(_vizSelRouteKey()) || '').toLowerCase(); } catch (e) { saved = ''; }
  if (saved !== 'direct' && saved !== 'analysis' && saved !== 'auto') saved = 'auto';
  if (saved === 'auto') return auto ? 'auto' : 'analysis';
  return saved;
}

function _vizSelDefQuestion() {
  let custom = '';
  try { custom = (typeof selectionQuestionText === 'function') ? selectionQuestionText() : ''; } catch (e) { custom = ''; }
  return custom || _VIZ_SEL_DEFAULT_Q;
}

function _vizSelQuoteLines() {
  try {
    if (typeof selectionQuoteLines === 'function') return selectionQuoteLines();
    const v = parseInt(localStorage.getItem('phymathia_selection_quote_lines'), 10);
    return (v === 1 || v === 5) ? v : 3;
  } catch (e) { return 3; }
}

function _vizSelReadonly() {
  try { return (typeof phyIsReadonly === 'function') && !!phyIsReadonly(); } catch (e) { return false; }
}

// 主应用/查看器宿主侧即时配置（查询应答与设置推送都用这一份）。
function _vizSelectionHostConfig(scope) {
  const master = _vizSelMasterOn();
  const sc = scope === 'fullscreen' ? 'fullscreen' : (scope === 'preview' ? 'preview' : 'card');
  let posOn = true;
  if (sc === 'fullscreen') {
    posOn = _vizSelPref((typeof STORAGE_KEY_SELECTION_SCOPE_FULLSCREEN === 'string' && STORAGE_KEY_SELECTION_SCOPE_FULLSCREEN)
      || 'phymathia_selection_scope_fullscreen', 'phymathia_selection_scope_fullscreen', true);
  } else if (sc === 'preview') {
    posOn = _vizSelPref((typeof STORAGE_KEY_SELECTION_SCOPE_PREVIEW === 'string' && STORAGE_KEY_SELECTION_SCOPE_PREVIEW)
      || 'phymathia_selection_scope_preview', 'phymathia_selection_scope_preview', true);
  }
  const readonly = _vizSelReadonly();
  const canFollow = !readonly && typeof window !== 'undefined' && typeof window.startQuestionWorkflow === 'function';
  const canSearch = typeof openGraphSearchPanel === 'function';
  return {
    enabled: !!(master && posOn),
    readonly: readonly,
    route: _vizSelRouteCurrent(),
    auto: _vizSelAutoEnabled(),
    actions: {
      followup: _vizSelActionOn('followup', true),
      copy: _vizSelActionOn('copy', true),
      search: _vizSelActionOn('search', true),
    },
    defQ: _vizSelDefQuestion(),
    qLines: _vizSelQuoteLines(),
    canFollow: canFollow,
    canSearch: canSearch,
  };
}

// 主应用生成给预览窗的初始配置（预览窗读不到按账号隔离的 localStorage）。
function _vizSelectionPreviewConfig() {
  const cfg = _vizSelectionHostConfig('preview');
  return cfg;
}

// 设置页改动后立即同步：卡片/全屏 iframe 收新配置，已开的预览窗由主应用转推。
function vizSelectionSettingsChanged() {
  try {
    const cardCfg = _vizSelectionHostConfig('card');
    const fsCfg = _vizSelectionHostConfig('fullscreen');
    const frames = document.querySelectorAll('.viz-iframe');
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      try {
        if (f.contentWindow) f.contentWindow.postMessage({ type: 'phymathia-viz-sel-cfg', cfg: cardCfg }, '*');
      } catch (e) {}
    }
    const fs = document.getElementById('vizFullscreenIframe');
    if (fs && fs.contentWindow) {
      try { fs.contentWindow.postMessage({ type: 'phymathia-viz-sel-cfg', cfg: fsCfg }, '*'); } catch (e) {}
    }
    if (typeof _vizPreviewWin !== 'undefined' && _vizPreviewWin) {
      try {
        if (!_vizPreviewWin.closed) {
          _vizPreviewWin.postMessage({ type: 'phymathia-viz-preview-selection', selection: _vizSelectionPreviewConfig() }, location.origin);
        }
      } catch (e) {}
    }
  } catch (e) {}
}

// iframe 内桥脚本（自包含，无外部依赖）。注意：必须用 String.raw（正则反斜杠保持
// 字面值）、用 window["parent"] 穿过 _sanitizeVizHtml、结尾 </script> 在 raw 外拼。
const _VIZ_SELECTION_BRIDGE = String.raw`<script>(function(){
if(window.__pmVizSelectionBooted)return;window.__pmVizSelectionBooted=true;
var TQ="phymathia-viz-sel-query",TC="phymathia-viz-sel-cfg",TA="phymathia-viz-sel-action";
var bar=null,picked=null,state=null,selTimer=0,seq=0,pendingSeq=0,pendingPicked=null;
var CFG=null,ROUTE="analysis",ROUTE_AUTO=false,DEF="请把这段再展开讲讲",QLINES=3;
var MAX_EX=2000,MAX_TEXT=20000;
function post(p){try{p.__phymathia=1;window["parent"].postMessage(p,"*");}catch(e){}}
function toast(msg){var t=document.getElementById("pm-viz-sel-toast");
if(!t){t=document.createElement("div");t.id="pm-viz-sel-toast";t.className="pm-viz-sel-toast";t.setAttribute("data-pm-phi-ignore","1");document.body.appendChild(t);}
t.textContent=String(msg||"");t.classList.add("show");
clearTimeout(t._timer);t._timer=setTimeout(function(){t.classList.remove("show");},2200);}
function escHtml(s){var d=document.createElement("div");d.textContent=String(s==null?"":s);return d.innerHTML;}
function escAttr(s){return escHtml(s).replace(/"/g,"&quot;").replace(/'/g,"&#39;");}
function oneLine(s){return String(s||"").replace(/\s+/g," ").slice(0,60);}
function closestKatex(n){var el=n&&n.nodeType===1?n:(n&&n.parentElement);
while(el){if(el.classList&&el.classList.contains("katex"))return el;el=el.parentElement;}return null;}
function katexTex(k){var ann=k&&k.querySelector?k.querySelector('annotation[encoding="application/x-tex"]'):null;
return ann?String(ann.textContent||""):"";}
function expandRange(range){var r=range;try{var sk=closestKatex(range.startContainer),ek=closestKatex(range.endContainer);
if(sk||ek){r=range.cloneRange();if(sk)r.setStartBefore(sk);if(ek)r.setEndAfter(ek);}}catch(e){}return r;}
function fragText(frag,withDollar){if(frag&&frag.querySelectorAll){var ks=frag.querySelectorAll(".katex");
for(var i=ks.length-1;i>=0;i--){var k=ks[i];var tex=katexTex(k);var repl=k.textContent||"";
if(tex){if(!withDollar)repl=tex;else{var display=k.classList.contains("katex-display")||!!(k.closest&&k.closest(".katex-display"))||!!(k.querySelector&&k.querySelector('math[display="block"]'));
repl=(display?"$$":"$")+tex+(display?"$$":"$");}}
var tn=document.createTextNode(repl);
if(k.replaceWith)k.replaceWith(tn);else if(k.parentNode)k.parentNode.replaceChild(tn,k);}}
return String(frag?frag.textContent||"":"");}
function pickSearchText(range){var frag;try{frag=expandRange(range).cloneContents();}catch(e){return"";}
if(!frag)return"";return fragText(frag,false);}
function pickSelection(){var container=document.body;if(!container)return null;
var sel=window.getSelection?window.getSelection():null;if(!sel||!sel.rangeCount||sel.isCollapsed)return null;
var range=sel.getRangeAt(0);if(!container.contains(range.commonAncestorContainer))return null;
try{if(range.commonAncestorContainer&&range.commonAncestorContainer.closest&&range.commonAncestorContainer.closest("[data-pm-phi-ignore]"))return null;}catch(e){}
var r=expandRange(range);var frag;try{frag=r.cloneContents();}catch(e){return null;}
var text=fragText(frag,true).replace(/\n{3,}/g,"\n\n").trim();
if(text.length<2)return null;
var rect=null;try{var rects=r.getClientRects?r.getClientRects():[];
rect=(rects&&rects.length)?rects[rects.length-1]:r.getBoundingClientRect();}catch(e){}
var searchText=pickSearchText(range).replace(/\s+/g," ").replace(/^\s+|\s+$/g,"")||text;
return {text:text,searchText:searchText,rect:rect,range:range};}
function copySelectionText(){var sel=window.getSelection?window.getSelection():null;
if(!sel||!sel.rangeCount||sel.isCollapsed)return"";var range=sel.getRangeAt(0);
try{if(!range.commonAncestorContainer||!document.contains(range.commonAncestorContainer))return"";}catch(e){return"";}
var frag=null;try{frag=range.cloneContents();}catch(e){return"";}
var has=!!(closestKatex(range.startContainer)||closestKatex(range.endContainer)||(frag&&frag.querySelector&&frag.querySelector(".katex")));
if(!has)return"";var out="";try{out=fragText(expandRange(range).cloneContents(),true);}catch(e){return"";}
return out.replace(/\n{3,}/g,"\n\n").replace(/^\s+|\s+$/g,"");}
function buildExcerpt(text){var lines=String(text||"").split("\n");
while(lines.length&&!lines[0].replace(/\s/g,""))lines.shift();
while(lines.length&&!lines[lines.length-1].replace(/\s/g,""))lines.pop();
var maxLines=QLINES===1||QLINES===5?QLINES:3;
var truncated=false,truncBy="";
if(lines.length>maxLines){truncated=true;truncBy="lines";}
var excerpt=lines.slice(0,maxLines).join("\n");
if(excerpt.length>MAX_EX){excerpt=excerpt.slice(0,MAX_EX);truncated=true;truncBy="chars";}
return {excerpt:excerpt,truncated:truncated,truncBy:truncBy};}
function hideBar(){if(bar){if(bar.remove)bar.remove();else if(bar.parentNode)bar.parentNode.removeChild(bar);bar=null;}state=null;}
function placeBar(rect){if(!bar)return;
var vw=window.innerWidth||1200,vh=window.innerHeight||800;
var bw=bar.offsetWidth||160,bh=bar.offsetHeight||36;
var touch=false;try{touch=window.matchMedia&&window.matchMedia("(hover: none)").matches;}catch(e){}
var al=rect&&isFinite(rect.left)?rect.left:12;
var at=rect&&isFinite(rect.top)?rect.top:24;
var ab=rect&&isFinite(rect.bottom)?rect.bottom:at+24;
var left=Math.min(Math.max(8,al),Math.max(8,vw-bw-8));
var top=touch?Math.max(8,at-bh-8):(ab+8);
if(!touch&&top+bh>vh-8)top=Math.max(8,at-bh-8);
bar.style.left=left+"px";bar.style.top=top+"px";}
function btnHtml(act,label,primary,title){var t=title||label;
return "<button type=\"button\" class=\"pm-viz-sel-btn"+(primary?" pm-viz-sel-btn--primary":"")+"\" data-pm-phi-ignore=\"1\" data-act=\""+act+"\" aria-label=\""+t+"\" title=\""+t+"\">"+label+"</button>";}
function routeHtml(){var html="<div class=\"pm-viz-sel-route\" data-pm-phi-ignore=\"1\" role=\"group\" aria-label=\"回答方式\"><span class=\"pm-viz-sel-route-label\">回答方式</span>";
var b=function(r,label,hint){var on=ROUTE===r;
return "<button type=\"button\" class=\"pm-viz-sel-route-btn"+(on?" is-current":"")+"\" data-pm-phi-ignore=\"1\" data-route=\""+r+"\" aria-pressed=\""+(on?"true":"false")+"\" title=\""+escAttr(hint)+"\">"+label+"</button>";};
if(ROUTE_AUTO)html+=b("auto","自动判断","由 AI 判断：一句话能答清就直接回答");
html+=b("analysis","拆分分析","先拆成子问题铺开分析");
html+=b("direct","直接回答","一次成文，不铺模块");
return html+"</div>";}
function setRoute(r){if(r!=="direct"&&r!=="analysis"&&!(r==="auto"&&ROUTE_AUTO))return;ROUTE=r;
var btns=bar?bar.querySelectorAll("[data-route]"):[];
for(var i=0;i<btns.length;i++){var on=btns[i].getAttribute("data-route")===ROUTE;
btns[i].className="pm-viz-sel-route-btn"+(on?" is-current":"");
btns[i].setAttribute("aria-pressed",on?"true":"false");}
var inp=bar?bar.querySelector(".pm-viz-sel-input"):null;if(inp)inp.focus();}
function applyCfg(c){if(!c||typeof c!=="object")return;CFG=c;
DEF=String(c.defQ||DEF||"请把这段再展开讲讲");
if(c.qLines===1||c.qLines===3||c.qLines===5)QLINES=c.qLines;
ROUTE_AUTO=!!c.auto;
if(!(state&&state.expanded)){
  var r=String(c.route||"");
  ROUTE=(r==="direct"||r==="analysis"||(r==="auto"&&ROUTE_AUTO))?r:(ROUTE_AUTO?"auto":"analysis");
}}
function enabledCfg(){return !!(CFG&&CFG.enabled);}
function actOn(name){return !CFG||!CFG.actions||CFG.actions[name]!==false;}
function buttonsHtml(){
var html="";
if(enabledCfg()&&!CFG.readonly&&actOn("followup")&&CFG.canFollow!==false)html+=btnHtml("followup","追问",true);
if(enabledCfg()&&actOn("copy"))html+=btnHtml("copy","复制",false);
if(enabledCfg()&&actOn("search")&&CFG.canSearch!==false)html+=btnHtml("search","查找",false,"在画布中查找");
return html;}
function showBar(pk){hideBar();if(!enabledCfg())return;picked=pk;
var html=buttonsHtml();if(!html){picked=null;return;}
state={expanded:false,quoteDropped:false};
bar=document.createElement("div");bar.className="pm-viz-sel-bar";bar.setAttribute("role","toolbar");
bar.setAttribute("aria-label","划词快捷工具");bar.setAttribute("data-pm-phi-ignore","1");
bar.innerHTML=html;bar.style.visibility="hidden";document.body.appendChild(bar);
placeBar(pk.rect);bar.style.visibility="";}
function expandInput(){if(!state||state.expanded||!picked)return;state.expanded=true;
bar.className="pm-viz-sel-bar pm-viz-sel-bar--expanded";
var q=buildExcerpt(picked.text);var html="";
if(q.excerpt&&!state.quoteDropped){html+="<div class=\"pm-viz-sel-quote-row\" data-pm-phi-ignore=\"1\"><span class=\"pm-viz-sel-quote-chip\" data-pm-phi-ignore=\"1\" title=\""+escAttr(q.excerpt)+"\">【聚焦选段】"+escHtml(oneLine(q.excerpt))+"</span>"
+"<button type=\"button\" class=\"pm-viz-sel-quote-del\" data-pm-phi-ignore=\"1\" data-act=\"delquote\" aria-label=\"移除引文\" title=\"发送时不带这段引文\">×</button></div>";}
html+="<div class=\"pm-viz-sel-input-row\" data-pm-phi-ignore=\"1\"><input type=\"text\" class=\"pm-viz-sel-input\" data-pm-phi-ignore=\"1\" aria-label=\"追问内容\" placeholder=\"想追问什么？（留空用默认问句）\">";
html+=(q.truncated?"<span class=\"pm-viz-sel-trunc\" data-pm-phi-ignore=\"1\">"+(q.truncBy==="chars"?"已取前 2000 字":"已取前 "+QLINES+" 行")+"</span>":"");
html+="<button type=\"button\" class=\"pm-viz-sel-btn pm-viz-sel-btn--primary\" data-pm-phi-ignore=\"1\" data-act=\"send\" aria-label=\"发送\" title=\"发送\">发送</button></div>";
html+=routeHtml();
bar.innerHTML=html;
var input=bar.querySelector(".pm-viz-sel-input");
if(input){input.addEventListener("keydown",function(ev){if(ev.key==="Enter"){ev.preventDefault();sendFollowup();}});input.focus();}
placeBar(picked.rect);}
function sendFollowup(){if(!state||!picked)return;
var input=bar?bar.querySelector(".pm-viz-sel-input"):null;
var question=((input&&input.value)||"").replace(/^\s+|\s+$/g,"")||DEF;
var quote=state.quoteDropped?"":buildExcerpt(picked.text).excerpt;
var composed=quote?question+"\n\n【聚焦选段】\n"+quote.split("\n").map(function(l){return "> "+l;}).join("\n"):question;
hideBar();post({type:TA,action:"followup",text:String(composed).slice(0,MAX_TEXT),route:ROUTE});}
function copyText(text){var fallback=function(){try{var ta=document.createElement("textarea");
ta.value=String(text||"");ta.style.cssText="position:fixed;left:-9999px;top:0;";
document.body.appendChild(ta);ta.select();
var ok=document.execCommand&&document.execCommand("copy");
if(ta.parentNode)ta.parentNode.removeChild(ta);return !!ok;}catch(e){return false;}};
var done=function(ok){toast(ok?"已复制":"复制失败，请手动选择复制");};
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(String(text||"")).then(function(){done(true);},function(){done(fallback());});}
else done(fallback());}
function runAction(act){if(!state)return;
if(act==="followup"){expandInput();return;}
if(act==="delquote"){state.quoteDropped=true;var row=bar.querySelector(".pm-viz-sel-quote-row");if(row&&row.parentNode)row.parentNode.removeChild(row);return;}
if(act==="send"){sendFollowup();return;}
if(!picked)return;
if(act==="copy"){copyText(picked.text);hideBar();return;}
if(act==="search"){post({type:TA,action:"search",text:String(picked.searchText||picked.text).slice(0,MAX_TEXT)});hideBar();return;}}
function ensureStyle(){if(document.getElementById("pm-viz-sel-style"))return;
var style=document.createElement("style");style.id="pm-viz-sel-style";style.setAttribute("data-pm-phi-ignore","1");
style.textContent=".pm-viz-sel-bar{position:fixed;z-index:2147483000;display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:var(--cp-bar-bg,rgba(15,21,48,.92));border:1px solid var(--cp-line,rgba(139,147,184,.28));box-shadow:0 10px 30px var(--cp-shadow,rgba(2,6,23,.5));font-size:12.5px;font-family:var(--font-ui,\"Segoe UI\",\"Microsoft YaHei\",system-ui,sans-serif);}"
+".pm-viz-sel-bar--expanded{flex-direction:column;align-items:stretch;gap:6px;border-radius:12px;padding:8px;min-width:min(420px,calc(100vw - 24px));}"
+".pm-viz-sel-btn{height:28px;padding:0 10px;border:0;background:transparent;color:var(--cp-ink-2,#a7b0d6);border-radius:999px;font-size:12.5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-family:inherit;}"
+".pm-viz-sel-btn:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}"
+".pm-viz-sel-btn--primary{color:#fff;background:var(--cp-primary,#0e74e9);}.pm-viz-sel-btn--primary:hover{background:var(--cp-primary-hover,#2b86f2);color:#fff;}"
+".pm-viz-sel-quote-row{display:flex;align-items:center;gap:6px;min-width:0;}"
+".pm-viz-sel-quote-chip{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--cp-mute,#8b93b8);background:var(--cp-chip-bg,rgba(139,147,184,.14));border-radius:999px;padding:3px 10px;}"
+".pm-viz-sel-quote-del{flex:none;width:20px;height:20px;border:0;border-radius:50%;background:transparent;color:var(--cp-mute,#8b93b8);cursor:pointer;font-size:13px;line-height:1;}"
+".pm-viz-sel-quote-del:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}"
+".pm-viz-sel-input-row{display:flex;align-items:center;gap:6px;}"
+".pm-viz-sel-input{flex:1;min-width:0;height:30px;border-radius:8px;border:1px solid var(--cp-line,rgba(139,147,184,.3));background:var(--cp-input-bg,rgba(9,13,32,.6));color:var(--cp-ink-strong,#e6ebff);font-size:13px;padding:0 10px;outline:none;font-family:inherit;}"
+".pm-viz-sel-input:focus{border-color:var(--cp-focus,rgba(45,212,191,.55));}"
+".pm-viz-sel-trunc{flex:none;font-size:11px;color:var(--cp-mute,#8b93b8);white-space:nowrap;}"
+".pm-viz-sel-route{display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:2px;}"
+".pm-viz-sel-route-label{font-size:11px;color:var(--cp-mute,#8b93b8);margin-right:2px;}"
+".pm-viz-sel-route-btn{height:24px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--cp-ink-2,#a7b0d6);font-size:12px;cursor:pointer;white-space:nowrap;font-family:inherit;}"
+".pm-viz-sel-route-btn:hover{color:var(--cp-ink-strong,#e6ebff);background:var(--cp-chip-bg,rgba(139,147,184,.14));}"
+".pm-viz-sel-route-btn.is-current{color:var(--cp-primary,#e6ebff);background:color-mix(in srgb,var(--cp-primary,#8b93b8) 16%,transparent);border-color:color-mix(in srgb,var(--cp-primary,#8b93b8) 45%,transparent);font-weight:600;}"
+".pm-viz-sel-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%) translateY(8px);z-index:2147483001;background:var(--cp-bar-bg,rgba(15,21,48,.95));border:1px solid var(--cp-line,rgba(139,147,184,.3));color:var(--cp-ink-strong,#e6ebff);font-size:12.5px;padding:8px 16px;border-radius:999px;opacity:0;transition:opacity .25s,transform .25s;pointer-events:none;font-family:var(--font-ui,\"Segoe UI\",\"Microsoft YaHei\",system-ui,sans-serif);}"
+".pm-viz-sel-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}";
(document.head||document.documentElement).appendChild(style);}
function requestCfg(pk){pendingPicked=pk;pendingSeq=++seq;post({type:TQ,seq:pendingSeq});}
document.addEventListener("copy",function(ev){if(!ev.clipboardData)return;var text=copySelectionText();if(!text)return;
try{ev.clipboardData.setData("text/plain",text);ev.preventDefault();}catch(e){}});
document.addEventListener("selectionchange",function(){clearTimeout(selTimer);
selTimer=setTimeout(function(){if(state&&state.expanded)return;
if(CFG&&CFG.enabled===false){hideBar();return;}
var pk=pickSelection();if(!pk){hideBar();return;}ensureStyle();requestCfg(pk);},180);});
window.addEventListener("message",function(ev){var d=ev&&ev.data;if(!d||typeof d!=="object")return;
if(d.type===TC){if(typeof d.seq==="number"){if(d.seq!==pendingSeq)return;applyCfg(d.cfg);
var pk=pendingPicked;pendingPicked=null;if(enabledCfg()&&pk){var cur=pickSelection();if(cur&&cur.text===pk.text)showBar(cur);else hideBar();}else hideBar();return;}
applyCfg(d.cfg);if(!enabledCfg()){hideBar();pendingPicked=null;return;}
if(bar&&!(state&&state.expanded))hideBar();return;}});
document.addEventListener("pointerdown",function(ev){if(!bar)return;if(!bar.contains(ev.target))hideBar();},true);
document.addEventListener("click",function(ev){if(!bar)return;var t=ev.target;
var rb=t&&t.closest?t.closest("[data-route]"):null;
if(rb&&bar.contains(rb)){ev.preventDefault();setRoute(rb.getAttribute("data-route"));return;}
var btn=t&&t.closest?t.closest("[data-act]"):null;
if(btn&&bar.contains(btn)){ev.preventDefault();runAction(btn.getAttribute("data-act"));}});
document.addEventListener("keydown",function(ev){if(ev.key!=="Escape"||!bar)return;ev.preventDefault();ev.stopPropagation();hideBar();},true);
document.addEventListener("scroll",function(ev){if(!bar)return;var t=ev.target;
if(t&&t.nodeType===1&&bar.contains(t))return;hideBar();},true);
window.addEventListener("resize",function(){if(!bar)return;
if(state&&state.expanded){placeBar(picked?picked.rect:null);return;}hideBar();});
})();` + '</script>';
