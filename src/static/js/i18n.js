/* ====== 界面多语言（i18n）======
 * 设计口径（2026-12-17）：
 *   1. 源语言＝简体中文，界面代码里的中文原文就是字典 key，**翻译包不碰业务代码**；
 *   2. 每个语言一个独立 JSON（src/static/i18n/<code>.json），在 languages.json 登记后
 *      设置页自动出现该语言选项——以后加语言只需新增/翻译一个 JSON 文件；
 *   3. 运行期用 MutationObserver 翻译文本节点与 title/placeholder/aria-label/alt：
 *      新增 DOM（innerHTML、toast、设置页重画）自动跟上；切回中文时按原值还原；
 *   4. 动态文字用带占位符的 key（如 "已选 {0} / {1}"）做正则匹配；
 *   5. 图谱节点正文、代码块、输入框内容、iframe 等用户/AI 内容不翻译（见 IGNORE_SELECTOR）。
 * 只依赖浏览器全局与 config.js 的 STORAGE_KEY_LANG（缺省时用同值字面量）。
 */
const PHY_I18N_DEFAULT_LANG = 'zh-CN';
const PHY_I18N_LANG_KEY = (typeof STORAGE_KEY_LANG !== 'undefined') ? STORAGE_KEY_LANG : 'phymathia_lang';
const PHY_I18N_FALLBACK_LANGS = [
  { code: 'zh-CN', label: '简体中文', htmlLang: 'zh-CN' },
  { code: 'en', label: 'English', htmlLang: 'en', file: 'en.json' }
];
const PHY_I18N_TRANSLATE_ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tip'];
// 整棵子树都不碰：用户/AI 正文、公式渲染、交互 HTML 与等宽内容
const PHY_I18N_ROOT_IGNORE = 'iframe, [contenteditable="true"], [data-i18n-ignore], .katex, .katex-display, .viz-card,'
  + ' .graph-node-label, .graph-node-full-content, .graph-node-sub, .graph-port-label, .graph-blank-content, .graph-draft-body,'
  + ' .graph-harness-message-content, .graph-harness-clarify-opt,'
  + ' .kp-card-title, .kp-card-summary, .kp-card-detail, .kp-card-tags,'
  + ' .kp-formula-latex, .kp-formula-concept, .kp-formula-meaning, .kp-formula-meta, .kp-formula-src,'
  + ' .memory-item-fact, .memory-model-label,'
  + ' .quiz-question-prompt, .quiz-option-body, .quiz-explain-content, .quiz-explain-error,'
  + ' .graph-search-result, .continent-cluster, .continent-node, .continent-search-pop,'
  + ' .continent-pop-place, .continent-pop-row-text,'
  + ' .trash-row-title, .acct-name-text';
// 仅文本节点不碰（属性仍可翻译，如 textarea 的 placeholder / 按钮 title）
const PHY_I18N_TEXT_IGNORE = 'script, style, noscript, template, textarea, code, pre, kbd, samp, #sessionList, #graphHarnessSessionList';

const _i18nState = {
  lang: PHY_I18N_DEFAULT_LANG,
  languages: PHY_I18N_FALLBACK_LANGS.slice(),
  packs: Object.create(null),
  pack: null,
  observer: null,
  applying: false,
  originalTitle: null,
  originalConfirm: null,
  originalAlert: null,
  dialogsPatched: false,
  originalsText: new WeakMap(),
  lastText: new WeakMap(),
  originalsAttr: new WeakMap(),
  lastAttr: new WeakMap(),
  trackedText: new Set(),
  trackedAttr: new Set()
};

function _i18nSafeLsGet(key, fallback) {
  try { return (typeof localStorage !== 'undefined' && localStorage.getItem(key)) || fallback; }
  catch (e) { return fallback; }
}
function _i18nSafeLsSet(key, val) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, String(val)); } catch (e) {}
}
function _i18nIsZh(code) {
  return !code || code === PHY_I18N_DEFAULT_LANG || code === 'zh' || code === 'zh-CN' || code === 'zh-Hans';
}
function _i18nLangInfo(code) {
  code = String(code || '').trim() || PHY_I18N_DEFAULT_LANG;
  for (const l of _i18nState.languages) {
    if (l && l.code === code) return l;
  }
  // 大小写/地区码宽松匹配：en-US → en
  const low = code.toLowerCase();
  const base = low.split('-')[0];
  for (const l of _i18nState.languages) {
    if (l && (String(l.code).toLowerCase() === low || String(l.code).toLowerCase().split('-')[0] === base)) return l;
  }
  return { code: code, label: code, htmlLang: code };
}
function _i18nNormalizeCode(code) {
  const info = _i18nLangInfo(code);
  return info && info.code ? info.code : PHY_I18N_DEFAULT_LANG;
}
function getAppLanguage() {
  const raw = String(_i18nSafeLsGet(PHY_I18N_LANG_KEY, PHY_I18N_DEFAULT_LANG) || '').trim();
  if (!raw) return PHY_I18N_DEFAULT_LANG;
  return _i18nNormalizeCode(raw);
}
function i18nLanguages() {
  return _i18nState.languages.map(l => ({ code: l.code, label: l.label || l.code, htmlLang: l.htmlLang || l.code }));
}

// 把带 {name} / {0} 占位符的 key 编译成正则；翻译值里同占位符替换为捕获内容。
function _i18nCompilePack(data) {
  const raw = (data && typeof data === 'object' && data.strings && typeof data.strings === 'object') ? data.strings : (data || {});
  const strings = Object.create(null);
  const patterns = [];
  for (const key of Object.keys(raw)) {
    const val = raw[key];
    if (typeof val !== 'string' && typeof val !== 'number') continue;
    const k = String(key).replace(/\s+/g, ' ').trim();
    const v = String(val);
    if (!/\{\s*[A-Za-z0-9_]+\s*\}/.test(k)) {
      // 精确匹配键：占位符仅作字面量（仍支持翻译值里的命名替换——不适用）
      const hasPh = /\{\s*[A-Za-z0-9_]+\s*\}/.test(v);
      const normK = hasPh ? k : k;
      strings[normK] = v;
      continue;
    }
    const names = [];
    let src = '^';
    let last = 0;
    const re = /\{\s*([A-Za-z0-9_]+)\s*\}/g;
    let m;
    while ((m = re.exec(k))) {
      src += k.slice(last, m.index).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      src += '(.+?)';
      names.push(m[1]);
      last = m.index + m[0].length;
    }
    src += k.slice(last).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
    patterns.push({ re: new RegExp(src), names, val: v, len: k.length });
  }
  patterns.sort((a, b) => b.len - a.len);
  return { strings, patterns };
}
function _i18nLookup(text, depth) {
  const pack = _i18nState.pack;
  if (!pack || !text) return null;
  const direct = pack.strings[text];
  if (typeof direct === 'string') return direct;
  const level = depth || 0;
  for (let i = 0; i < pack.patterns.length; i++) {
    const p = pack.patterns[i];
    const m = p.re.exec(text);
    if (!m) continue;
    return p.val.replace(/\{\s*([A-Za-z0-9_]+)\s*\}/g, (all, name) => {
      let idx = p.names.indexOf(name);
      if (idx === -1 && /^\d+$/.test(name)) idx = parseInt(name, 10);
      if (idx < 0 || idx + 1 >= m.length) return all;
      const captured = m[idx + 1];
      // 占位符里常是界面拼出来的动态小片段（如默认会话名「新 Φ 会话」）：最多再翻一层，避免串套
      if (level < 1 && /[\u4e00-\u9fff]/.test(captured)) {
        const inner = _i18nLookup(captured, level + 1);
        if (inner != null && inner !== captured) return inner;
      }
      return captured;
    });
  }
  return null;
}
// 供 JS 直接取译文（原生 confirm/alert、拼接前文案等）：无命中返回原文。
function i18nT(text) {
  if (text == null) return text;
  const s = String(text);
  if (!/[\u4e00-\u9fff]/.test(s)) return s;
  const collapsed = s.replace(/\s+/g, ' ').trim();
  const hit = _i18nLookup(collapsed);
  return hit == null ? s : hit;
}

async function _i18nFetchJson(url) {
  try {
    if (typeof fetch !== 'function') return null;
    const resp = await fetch(url, { cache: 'no-cache' });
    if (!resp || !resp.ok) return null;
    return await resp.json();
  } catch (e) { return null; }
}
async function i18nLoadLanguages() {
  const data = await _i18nFetchJson('/i18n/languages.json');
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.languages) ? data.languages : null);
  if (!list || !list.length) return;
  const merged = [];
  const seen = new Set();
  for (const l of list) {
    if (!l || typeof l.code !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(l.code)) continue;
    if (seen.has(l.code)) continue;
    seen.add(l.code);
    merged.push({
      code: l.code,
      label: String(l.label || l.nativeName || l.code),
      htmlLang: String(l.htmlLang || l.code),
      file: String(l.file || (l.code + '.json'))
    });
  }
  if (!merged.length) return;
  // 源语言中文永远在列表首位
  if (!seen.has(PHY_I18N_DEFAULT_LANG)) merged.unshift({ code: PHY_I18N_DEFAULT_LANG, label: '简体中文', htmlLang: 'zh-CN' });
  _i18nState.languages = merged;
  // 如果已切到某个刚被发现的语言，让它按新表的 htmlLang/file 走
  if (!_i18nIsZh(_i18nState.lang)) {
    const info = _i18nLangInfo(_i18nState.lang);
    if (info && info.htmlLang) {
      try { document.documentElement.setAttribute('lang', info.htmlLang); } catch (e) {}
    }
  }
}
async function _i18nLoadPack(code) {
  code = _i18nNormalizeCode(code);
  if (_i18nIsZh(code)) return { strings: Object.create(null), patterns: [] };
  if (_i18nState.packs[code]) return _i18nState.packs[code];
  const info = _i18nLangInfo(code);
  const file = (info && info.file) ? info.file : (code + '.json');
  const data = await _i18nFetchJson('/i18n/' + encodeURIComponent(file));
  const pack = _i18nCompilePack(data || {});
  _i18nState.packs[code] = pack;
  return pack;
}

function _i18nCanUseDom() {
  try {
    return typeof document !== 'undefined' && !!document && !!document.documentElement;
  } catch (e) { return false; }
}
function _i18nIsRootIgnored(el) {
  try {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.closest !== 'function') return false;
    return !!el.closest(PHY_I18N_ROOT_IGNORE);
  } catch (e) { return false; }
}
function _i18nIsTextIgnored(el) {
  try {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.closest !== 'function') return false;
    if (el.closest(PHY_I18N_ROOT_IGNORE)) return true;
    if (el.closest(PHY_I18N_TEXT_IGNORE)) return true;
    return false;
  } catch (e) { return false; }
}

function _i18nTranslateTextNode(node) {
  try {
    if (!node || node.nodeType !== 3) return;
    const raw = node.nodeValue;
    if (typeof raw !== 'string') return;
    const last = _i18nState.lastText.get(node);
    if (last !== undefined && raw === last) return; // 自己写的译文，避免循环
    if (!/[\u4e00-\u9fff]/.test(raw)) return;
    if (!_i18nState.pack) return;
    const parent = node.parentNode;
    if (!parent || parent.nodeType !== 1) return;
    if (_i18nIsTextIgnored(parent)) return;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
    if (!m) return;
    const core = m[2].replace(/\s+/g, ' ').trim();
    if (!core || !/[\u4e00-\u9fff]/.test(core)) return;
    const hit = _i18nLookup(core);
    if (hit == null || hit === core) {
      // 之前翻译过、现在应用写回了中文新内容：丢弃旧记录
      if (_i18nState.originalsText.has(node)) {
        _i18nState.originalsText.delete(node);
        _i18nState.lastText.delete(node);
        _i18nState.trackedText.delete(node);
      }
      return;
    }
    const next = m[1] + hit + m[3];
    if (next === raw) return;
    _i18nState.originalsText.set(node, raw);
    _i18nState.lastText.set(node, next);
    _i18nState.trackedText.add(node);
    node.nodeValue = next;
  } catch (e) {}
}
function _i18nTranslateAttr(el, attr) {
  try {
    if (!el || el.nodeType !== 1 || typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') return;
    if (PHY_I18N_TRANSLATE_ATTRS.indexOf(attr) === -1) return;
    if (_i18nIsRootIgnored(el)) return;
    const raw = el.getAttribute(attr);
    if (raw == null) return;
    if (!_i18nState.pack) return;
    const prevLast = _i18nState.lastAttr.get(el);
    if (prevLast && prevLast[attr] !== undefined && prevLast[attr] === raw) return;
    if (!/[\u4e00-\u9fff]/.test(raw)) return;
    const core = raw.replace(/\s+/g, ' ').trim();
    if (!core) return;
    const hit = _i18nLookup(core);
    if (hit == null || hit === core) {
      const origs = _i18nState.originalsAttr.get(el);
      if (origs && origs[attr] !== undefined) {
        delete origs[attr];
        _i18nState.trackedAttr.delete(el);
      }
      return;
    }
    let origs = _i18nState.originalsAttr.get(el);
    if (!origs) { origs = Object.create(null); _i18nState.originalsAttr.set(el, origs); }
    origs[attr] = raw;
    let lasts = _i18nState.lastAttr.get(el);
    if (!lasts) { lasts = Object.create(null); _i18nState.lastAttr.set(el, lasts); }
    lasts[attr] = hit;
    _i18nState.trackedAttr.add(el);
    el.setAttribute(attr, hit);
  } catch (e) {}
}
function _i18nTranslateTree(root) {
  try {
    if (!root) return;
    if (root.nodeType === 3) { _i18nTranslateTextNode(root); return; }
    if (root.nodeType === 1) {
      if (_i18nIsRootIgnored(root)) return;
      for (const a of PHY_I18N_TRANSLATE_ATTRS) _i18nTranslateAttr(root, a);
      const kids = root.childNodes;
      if (kids && kids.length) {
        for (let i = 0; i < kids.length; i++) _i18nTranslateTree(kids[i]);
      }
      return;
    }
    if (root.childNodes && root.childNodes.length) {
      for (let i = 0; i < root.childNodes.length; i++) _i18nTranslateTree(root.childNodes[i]);
    }
  } catch (e) {}
}
function _i18nApplyTitle() {
  try {
    if (!_i18nCanUseDom() || !document.title) return;
    if (_i18nState.originalTitle == null) _i18nState.originalTitle = document.title;
    const hit = _i18nState.pack ? _i18nLookup(_i18nState.originalTitle.replace(/\s+/g, ' ').trim()) : null;
    document.title = (hit == null) ? _i18nState.originalTitle : hit;
  } catch (e) {}
}
function _i18nRestoreTitle() {
  try {
    if (_i18nState.originalTitle != null && typeof document !== 'undefined' && document) document.title = _i18nState.originalTitle;
  } catch (e) {}
}
function _i18nDisconnectObserver() {
  try {
    if (_i18nState.observer) {
      _i18nState.observer.disconnect();
      _i18nState.observer = null;
    }
  } catch (e) { _i18nState.observer = null; }
}
function _i18nObserve() {
  try {
    if (_i18nState.observer || typeof MutationObserver !== 'function' || !_i18nCanUseDom() || !document.body) return;
    _i18nState.observer = new MutationObserver(_i18nOnMutations);
    _i18nState.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: PHY_I18N_TRANSLATE_ATTRS
    });
  } catch (e) {}
}
function _i18nOnMutations(records) {
  try {
    if (_i18nState.applying || !_i18nState.pack) return;
    _i18nDisconnectObserver();
    _i18nState.applying = true;
    for (const rec of records) {
      if (!rec) continue;
      if (rec.type === 'childList') {
        if (rec.target && rec.target.nodeType === 1 && _i18nIsRootIgnored(rec.target)) continue;
        if (rec.addedNodes && rec.addedNodes.length) {
          for (let i = 0; i < rec.addedNodes.length; i++) _i18nTranslateTree(rec.addedNodes[i]);
        }
      } else if (rec.type === 'characterData') {
        _i18nTranslateTextNode(rec.target);
      } else if (rec.type === 'attributes') {
        _i18nTranslateAttr(rec.target, rec.attributeName);
      }
    }
  } catch (e) {}
  finally {
    _i18nState.applying = false;
    if (!_i18nIsZh(_i18nState.lang)) _i18nObserve();
  }
}
function _i18nApplyAll() {
  if (!_i18nCanUseDom() || !_i18nState.pack) return;
  _i18nDisconnectObserver();
  _i18nState.applying = true;
  try {
    _i18nApplyTitle();
    _i18nTranslateTree(document.body);
    // 页面标题等 head 内节点不在 body 下，单独扫一遍
    if (document.head) {
      const metas = document.head.querySelectorAll && document.head.querySelectorAll('[title],[aria-label]');
      if (metas && metas.length) for (let i = 0; i < metas.length; i++) {
        for (const a of PHY_I18N_TRANSLATE_ATTRS) _i18nTranslateAttr(metas[i], a);
      }
    }
  } catch (e) {}
  finally {
    _i18nState.applying = false;
    _i18nObserve();
  }
}
function _i18nRestoreAll() {
  if (!_i18nCanUseDom()) return;
  _i18nDisconnectObserver();
  _i18nState.applying = true;
  try {
    for (const node of _i18nState.trackedText) {
      try {
        if (!node || !node.isConnected) continue;
        const last = _i18nState.lastText.get(node);
        const orig = _i18nState.originalsText.get(node);
        if (orig !== undefined && node.nodeValue === last) node.nodeValue = orig;
      } catch (e) {}
    }
    for (const el of _i18nState.trackedAttr) {
      try {
        if (!el || !el.isConnected) continue;
        const origs = _i18nState.originalsAttr.get(el);
        const lasts = _i18nState.lastAttr.get(el);
        if (!origs) continue;
        for (const a of Object.keys(origs)) {
          if (typeof el.getAttribute !== 'function') continue;
          if (lasts && el.getAttribute(a) === lasts[a]) el.setAttribute(a, origs[a]);
        }
      } catch (e) {}
    }
  } catch (e) {}
  _i18nState.originalsText = new WeakMap();
  _i18nState.lastText = new WeakMap();
  _i18nState.originalsAttr = new WeakMap();
  _i18nState.lastAttr = new WeakMap();
  _i18nState.trackedText = new Set();
  _i18nState.trackedAttr = new Set();
  _i18nRestoreTitle();
  _i18nState.applying = false;
}
function _i18nPatchDialogs() {
  try {
    if (_i18nState.dialogsPatched) return;
    // 只在真实浏览器 DOM 里包：原生 confirm/alert 的文案拿不到 DOM 观察器翻译
    if (typeof Element === 'undefined' || typeof window === 'undefined' || !(document.documentElement instanceof Element)) return;
    _i18nState.dialogsPatched = true;
    if (typeof window.confirm === 'function') {
      const orig = window.confirm.bind(window);
      _i18nState.originalConfirm = orig;
      window.confirm = function (msg) { return orig(i18nT(msg)); };
    }
    if (typeof window.alert === 'function') {
      const orig = window.alert.bind(window);
      _i18nState.originalAlert = orig;
      window.alert = function (msg) { return orig(i18nT(msg)); };
    }
    if (typeof window.prompt === 'function') {
      const orig = window.prompt.bind(window);
      _i18nState.originalPrompt = orig;
      window.prompt = function (msg, def) { return orig(i18nT(msg), def); };
    }
  } catch (e) {}
}
function _i18nSyncHtmlLang(code) {
  if (!_i18nCanUseDom()) return;
  try {
    const info = _i18nLangInfo(code);
    document.documentElement.setAttribute('lang', (info && info.htmlLang) || code || 'zh-CN');
    document.documentElement.setAttribute('data-lang', _i18nNormalizeCode(code));
  } catch (e) {}
}
async function setAppLanguage(code) {
  const next = _i18nNormalizeCode(code);
  _i18nSafeLsSet(PHY_I18N_LANG_KEY, next);
  const prev = _i18nState.lang;
  if (next === prev && _i18nIsZh(next)) { _i18nSyncHtmlLang(next); return; }
  // 切走当前译文前先还原，避免把英文界面当原文缓存
  if (!_i18nIsZh(prev)) _i18nRestoreAll();
  _i18nState.lang = next;
  _i18nSyncHtmlLang(next);
  if (_i18nIsZh(next)) {
    _i18nState.pack = null;
    try { document.dispatchEvent(new CustomEvent('phymathia:language-changed', { detail: { lang: next } })); } catch (e) {}
    return;
  }
  const pack = await _i18nLoadPack(next);
  if (_i18nState.lang !== next) return; // 竞态：期间又切了语言
  _i18nState.pack = pack;
  if (!_i18nState.dialogsPatched) _i18nPatchDialogs();
  _i18nApplyAll();
  try { document.dispatchEvent(new CustomEvent('phymathia:language-changed', { detail: { lang: next } })); } catch (e) {}
}
// 重扫当前 DOM（极少需要手动调：观察器自动跟上）
function i18nRefresh(root) {
  if (_i18nIsZh(_i18nState.lang) || !_i18nState.pack) return;
  _i18nDisconnectObserver();
  _i18nState.applying = true;
  try {
    if (root) _i18nTranslateTree(root);
    else { _i18nApplyTitle(); if (_i18nCanUseDom() && document.body) _i18nTranslateTree(document.body); }
  } catch (e) {}
  _i18nState.applying = false;
  _i18nObserve();
}

// 启动：先按存储语言预置 html lang，再异步拉语言清单与当前语言包（默认中文零请求）
(function i18nBoot() {
  try {
    const lang = getAppLanguage();
    _i18nState.lang = lang;
    if (_i18nCanUseDom()) {
      _i18nSyncHtmlLang(lang);
      // 预置脚本已设过 lang 时保留其值；这里只在缺失时写
      try { if (!document.documentElement.getAttribute('lang')) _i18nSyncHtmlLang(lang); } catch (e) {}
    }
    // 默认中文：只拉轻量清单（设置页要列可选语言），不拉翻译包、不扫 DOM。
    const langsPromise = i18nLoadLanguages().catch(() => {});
    if (!_i18nIsZh(lang)) {
      // 先等清单到位，再按清单登记的 file 拉翻译包（新语言可用非 <code>.json 文件名）
      const packPromise = langsPromise.then(() => _i18nLoadPack(lang)).then(pack => {
        if (_i18nState.lang !== lang) return;
        _i18nState.pack = pack;
        _i18nPatchDialogs();
        _i18nApplyAll();
        try { document.dispatchEvent(new CustomEvent('phymathia:language-changed', { detail: { lang: lang } })); } catch (e) {}
      }).catch(() => {});
      try {
        if (typeof window !== 'undefined') window.PHY_I18N_READY = packPromise;
      } catch (e) {}
    } else {
      try {
        if (typeof window !== 'undefined') window.PHY_I18N_READY = langsPromise;
      } catch (e) {}
    }
    // 语言清单拉到后，若用户已开设置页且停在支持语言的页面，无需强制重画（下次打开自动更新）
  } catch (e) {}
})();

try {
  if (typeof window !== 'undefined' && window) {
    window.getAppLanguage = getAppLanguage;
    window.setAppLanguage = setAppLanguage;
    window.i18nLanguages = i18nLanguages;
    window.i18nT = i18nT;
    window.i18nRefresh = i18nRefresh;
    window.PHY_I18N = {
      getLanguage: getAppLanguage,
      setLanguage: setAppLanguage,
      languages: i18nLanguages,
      t: i18nT,
      refresh: i18nRefresh,
      // 测试/排查用：直接看当前语言包
      _state: _i18nState
    };
  }
} catch (e) {}
