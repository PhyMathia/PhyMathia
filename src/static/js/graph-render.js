// ===== PhyMathia 知识网络画布：节点渲染、端口、高亮与布局 =====

function _nodeAttribute(node) {
  // 节点配方（P1）：配方节点的外观（名称标签＋色板令牌）优先于底座默认值
  const recipeAttr = typeof _recipeNodeAttribute === 'function' ? _recipeNodeAttribute(node) : null;
  if (recipeAttr) return recipeAttr;
  if (node.kind === 'draft') {
    return GRAPH_NODE_ATTRIBUTES[node.portMeta && node.portMeta.attribute] || GRAPH_NODE_ATTRIBUTES.followup;
  }
  if (node.kind === 'module') {
    return GRAPH_NODE_ATTRIBUTES[node.moduleKey] || GRAPH_NODE_ATTRIBUTES.question;
  }
  if (node.kind === 'blank') {
    return GRAPH_NODE_ATTRIBUTES[node.moduleKey] || GRAPH_NODE_ATTRIBUTES.any;
  }
  if (node.kind === 'human_note') return GRAPH_NODE_ATTRIBUTES.human_note;
  if (node.kind === 'ai_eval') return GRAPH_NODE_ATTRIBUTES.ai_eval;
  if (node.kind === 'answer') return node.manual ? GRAPH_NODE_ATTRIBUTES.manual : GRAPH_NODE_ATTRIBUTES.answer;
  if (node.kind === 'direct') return GRAPH_NODE_ATTRIBUTES.direct;
  if (node.kind === 'hub' || node.kind === 'summary' || node.kind === 'note') {
    return GRAPH_NODE_ATTRIBUTES[node.kind] || GRAPH_NODE_ATTRIBUTES.manual;
  }
  if (node.kind === 'source' || node.kind === 'relation' || node.kind === 'junction') {
    return GRAPH_NODE_ATTRIBUTES[node.kind] || GRAPH_NODE_ATTRIBUTES.question;
  }
  if (node.kind === 'user') {
    if (node.attribute && GRAPH_NODE_ATTRIBUTES[node.attribute]) return GRAPH_NODE_ATTRIBUTES[node.attribute];
    if (node.moduleKey && GRAPH_NODE_ATTRIBUTES[node.moduleKey]) return GRAPH_NODE_ATTRIBUTES[node.moduleKey];
    if (node.branchType === 'socratic') return GRAPH_NODE_ATTRIBUTES.socratic;
    if (node.branchType === 'learn') return GRAPH_NODE_ATTRIBUTES.learn;
    if (node.branchType === 'followup') return GRAPH_NODE_ATTRIBUTES.followup;
    return GRAPH_NODE_ATTRIBUTES.question;
  }
  return GRAPH_NODE_ATTRIBUTES.question;
}

// 连线自由化（2026-10-10）：结构连线不再做语义裁判——除「不能自己连自己」外
// 一律放行。原 kind×端口白名单矩阵（hub 出口白名单、summary 只接 hub out-0、
// note 只接 hub out-1、answer 的 AI/手写分流、human_note/blank 出口白名单、
// module→user/draft 属性匹配、兜底 return false）整体移除。
// 端口身份没丢、也从未依赖这一步：hub 的 out-0/out-1（AI 总结/我的总结）与
// user 的 AI/手写回答口，在建点/拖拽时就由 portMeta 把身份落定了，连线层只是
// 把已有的点连起来。Φ 的 add_edge（harness-apply.js）本就不经 _canConnect、
// 联系线模式（graph-custom.js）向来任意两节点仅禁自连——手动结构连线此前比
// 另两条都严，现在对齐同一红线。
// fromPort 形参保留仅为调用点签名对称（连线不再看端口）。
// 自连保留拦截：自环没有语义，且输入侧没有可挂的端口。
function _canConnect(fromNode, fromPort, toNode) {
  return !!fromNode && !!toNode && fromNode.id !== toNode.id;
}

function _flashInvalidConnection() {
  if (!graphCanvas) return;
  graphCanvas.classList.remove('invalid-link');
  void graphCanvas.offsetWidth;
  graphCanvas.classList.add('invalid-link');
  setTimeout(() => graphCanvas.classList.remove('invalid-link'), 500);
}

function _nodeActions(node) {
  // 苏格拉底反馈卡不挂动作钮：闭环卡由闭环链管理，重生成走 _generateCustomNode 的
  // socratic 分支（T361），入口在任务重试/Φ。原闸「answer 非 manual 一律无钮」连手建
  // 「问题→问题分析」链的生成入口一起摘掉了（用户报 T330）——分析卡放行进标准双钮路
  if (node.kind === 'answer' && !node.manual && node.messageIndex < 0 && node.socraticMeta) return '';
  // junction（2026-10-11 中转节点）同 hub：无内容可生成，卡上不挂任何动作钮
  if (node.messageIndex < 0 && (node.manual || node.kind === 'hub' || node.kind === 'junction')) return '';
  if (node.messageIndex < 0) {
    // 2026-10-13：有内容的节点「重新生成」改弹带要求小面板（可留空直发＝原直跑重生成，
    // 留空时 _applyWorkflowNodeRegenerate 回 runWorkflowNode 原管线）；没内容的「生成」
    // 保持直接跑。忙态口径同 T58：这颗自己在跑（工作流 busy / 修订中）才置灰。
    const regenBusy = !!node.busy || (typeof _regeneratingNodes !== 'undefined' && _regeneratingNodes.has(node.id));
    // T330：问题分析卡正文在 node.analysis 不在 node.content——「有没有生成过」按
    // analysis 判，才接得上标准双钮路（空＝三角直跑；有＝循环箭头面板＋三角，面板
    // 带字路由 _applyWorkflowNodeRegenerate 改写 requirements 重跑分析）
    const isAnalysisCard = node.kind === 'answer' && !node.manual;
    const hasContent = !!((isAnalysisCard ? node.analysis : node.content) || '').trim();
    // 版本导航（T339）：账上有历史版本就挂 ‹ n/n › ＋删版；生成中不挂（忙态收干净）。
    // 内容为空的节点也挂——异常中断后 content 被清空时，靠它把上一版点回来。
    if (!hasContent) {
      // 2026-10-15：空内容＝这颗从没生成过，本就「没有当前内容」——挂播放三角
      // （T338 从头生成口径），循环箭头只留给「重新」场景。force 仍传 false：
      // 空节点没有内容可清，true 只会多弹一次下游失效确认。
      const label = regenBusy ? '生成中...' : '从头生成';
      return '<div class="graph-node-actions">'
        + _nodeVersionNavHtml(node, regenBusy)
        + _iconPlayButton('wf-run', node.id, label, regenBusy)
        + '</div>';
    }
    return '<div class="graph-node-actions">'
      + _nodeVersionNavHtml(node, regenBusy)
      + _iconRegenButton('regen-open', node.id, regenBusy ? '生成中...' : '重新生成', regenBusy)
      // 播放三角（T338）：不带当前内容的「从头生成」，force=true 真重跑；confirmed 留缺省
      // ＝有下游时照 T303 直接按钮路的 confirm 口径，无下游静默放行。排在循环箭头之后：
      // 固定「版本导航 → 循环箭头（面板）→ 三角（直跑）」的顺序，导出/只读按整行剥离
      + _iconPlayButton('wf-run', node.id, regenBusy ? '生成中...' : '从头生成（不带当前内容，重启工作流）', regenBusy, true)
      + '</div>';
  }
  if (node.kind === 'module' && node.moduleKey !== 'socratic') {
    if (node.moduleKey === 'viz') {
      const messages = _getChatHistory();
      const message = messages[node.messageIndex];
      const vizContent = _nodeContent(message, node);
      const hasVisualization = typeof _hasVisualizationHtml === 'function' && _hasVisualizationHtml(vizContent);
      if (!hasVisualization) {
        // T58：可视化生成中置灰（_generatingVizNodes 在 graph-interact.js 顶层，
        // 经全局词法环境可见；typeof 守卫兜沙箱/加载序）
        const vizBusy = typeof _generatingVizNodes !== 'undefined' && _generatingVizNodes.has(node.id);
        return '<div class="graph-node-actions">'
          + _iconRegenButton('viz-gen', node.id, vizBusy ? '生成中...' : '生成可视化', vizBusy)
          + '</div>';
      }
    }
    // 2026-10-13 命名统一：面板已泛化成「带要求重生成」（可留空），旧称「没看懂」整体
    // 退役——画布上任何「重新生成」按钮开的是同一个小面板，不再一颗节点一个叫法。
    // 忙态口径同 T58：这颗自己在重生成（_regeneratingNodes）才置灰。
    const regenBusy = !!node.busy || (typeof _regeneratingNodes !== 'undefined' && _regeneratingNodes.has(node.id));
    return '<div class="graph-node-actions">'
      + _iconRegenButton('regen-open', node.id, regenBusy ? '生成中...' : '重新生成', regenBusy)
      + '</div>';
  }
  return '';
}

function _shortLabel(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max) + '…' : value;
}

function _regenIconHtml() {
  return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15.5-6.4L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.4L3 16"/><path d="M3 21v-5h5"/></svg>';
}

// 纸飞机（feather send，2026-10-15 用户拍板）：带要求重生成面板的发送键专用——
// 节点头上的「重新生成」小按钮仍用 _regenIconHtml 的循环箭头（语义是刷新重来），两处不混用
function _sendPlaneIconHtml() {
  return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
}

// 播放三角（feather play，2026-10-15 用户拍板）：「从头生成」专用——不带节点当前内容、
// 不开面板，一键直跑 runWorkflowNode 原管线整体重跑（＝重生成面板留空直发那条路）。
// 与循环箭头分工：循环箭头＝开面板（留空直发/带字修订都在面板里），三角＝跳过面板直接从头跑。
// 类名保留 graph-regen-btn：导出/只读查看器的按钮剥离清单按它匹配，三角必须一起剥
function _playIconHtml() {
  return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
}

function _iconPlayButton(act, nodeId, title, disabled, force) {
  return '<button class="graph-regen-btn graph-play-btn graph-icon-btn" data-act="' + act + '" data-node-id="' + escapeHtml(nodeId) + '"' + (force ? ' data-force="1"' : '') + ' title="' + escapeHtml(title) + '"' + (disabled ? ' disabled' : '') + '>' + _playIconHtml() + '</button>';
}

function _iconRegenButton(act, nodeId, title, disabled) {
  return '<button class="graph-regen-btn graph-icon-btn" data-act="' + act + '" data-node-id="' + escapeHtml(nodeId) + '" title="' + escapeHtml(title) + '"' + (disabled ? ' disabled' : '') + '>' + _regenIconHtml() + '</button>';
}

// ===== 版本历史导航（2026-10-15 T339）：‹ 2/5 › ＋ 删当前版 =====
// 排在循环箭头之前、整个住在 .graph-node-actions 里——导出/只读查看器剥整行，导航自动消失，
// 不用进它们的剥离清单。类名不用 graph-regen-btn：那个类会被导出/只读当「生成按钮」剥掉，
// 导航沾上就会跟着消失。
function _versionChevronLeftHtml() {
  return '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
}

function _versionChevronRightHtml() {
  return '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
}

function _versionTrashHtml() {
  return '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
}

function _nodeVersionNavHtml(node, busy) {
  if (busy) return '';
  const versions = Array.isArray(node.versions) ? node.versions : [];
  if (!versions.length) return '';
  const total = versions.length;
  const av = (typeof node.activeVersion === 'number' && node.activeVersion >= 0 && node.activeVersion < total)
    ? node.activeVersion : total - 1;
  return '<span class="graph-version-nav" title="版本历史（重新生成/从头生成的旧版本都留在这里）">'
    + '<button class="graph-version-btn" data-act="ver-step" data-step="-1" data-node-id="' + escapeHtml(node.id) + '" title="上一版本"' + (av <= 0 ? ' disabled' : '') + '>' + _versionChevronLeftHtml() + '</button>'
    + '<span class="graph-version-count" title="当前看到第 ' + (av + 1) + ' / ' + total + ' 版">' + (av + 1) + '/' + total + '</span>'
    + '<button class="graph-version-btn" data-act="ver-step" data-step="1" data-node-id="' + escapeHtml(node.id) + '" title="下一版本"' + (av >= total - 1 ? ' disabled' : '') + '>' + _versionChevronRightHtml() + '</button>'
    + '<button class="graph-version-btn graph-version-del" data-act="ver-del" data-node-id="' + escapeHtml(node.id) + '" title="删除当前看到的这个版本">' + _versionTrashHtml() + '</button>'
    + '</span>';
}

function _parsePortQuestions(content, withLevel) {
  const items = [];
  const re = /(?:^|\n)\s*(?:[-*+]|\d+[.)])\s*(?:\[([^\]]+)\])?\s*([^\n]+)/g;
  let match;
  while ((match = re.exec(content || '')) && items.length < 12) {
    const rawLevel = (match[1] || '').trim();
    const question = (match[2] || '').trim();
    if (!question) continue;
    if (withLevel && !/^(基础|进阶|拓展)/.test(rawLevel)) continue;
    items.push({
      question,
      level: /^基础/.test(rawLevel) ? 'basic' : /^进阶/.test(rawLevel) ? 'advanced' : 'expand',
    });
  }
  return items;
}

function _moduleOutputPorts(node, message) {
  const content = _nodeContent(message, node) || '';
  // 节点配方（P1 静态＋P2 动态）：配方出口表优先；底座为 module 时不再走内置默认表。
  // 动态出口（ports.dynamic）按声明从正文解析编号行，解析失败按 fallback 兜底
  // （label_questions_from_text 模式下兜底端口带从正文截的问题文本，治 T56）。
  if (node.recipeId) {
    const recipePorts = typeof _recipeStaticPorts === 'function' ? _recipeStaticPorts(node) : [];
    const dynPorts = (typeof _recipeDynamicPorts === 'function' && node.recipe && node.recipe.ports && node.recipe.ports.dynamic)
      ? _recipeDynamicPorts(node, content)
      : [];
    if (recipePorts.length || dynPorts.length) return recipePorts.concat(dynPorts);
    if ((node.recipe && node.recipe.base && node.recipe.base.kind) === 'module') return [];
  }
  if (node.moduleKey === 'socratic') {
    const questions = _parsePortQuestions(content, true);
    if (!questions.length) {
      return ['问题1', '问题2', '问题3'].map((label, index) => ({
        label,
        type: 'socratic',
        branchType: 'socratic',
        attribute: 'socratic',
        question: '',
        level: index === 0 ? 'basic' : index === 1 ? 'advanced' : 'expand',
      }));
    }
    return questions.map((item, index) => ({
      label: '问题' + (index + 1),
      type: 'socratic',
      branchType: 'socratic',
      attribute: 'socratic',
      question: item.question,
      level: item.level || (index === 0 ? 'basic' : index === 1 ? 'advanced' : 'expand'),
    }));
  }
  if (node.moduleKey === 'learn') {
    const directions = _parsePortQuestions(content, false);
    if (!directions.length) {
      return ['进阶方向 1', '进阶方向 2', '进阶方向 3'].map(label => ({
        label,
        type: 'learn',
        branchType: 'learn',
        attribute: 'learn',
        question: '',
      }));
    }
    return directions.map(item => ({
      label: _shortLabel(item.question, 12),
      type: 'learn',
      branchType: 'learn',
      attribute: 'learn',
      question: item.question,
    }));
  }
  const defaults = GRAPH_MODULE_DEFAULT_OUTPUTS[node.moduleKey] || ['追问'];
  return defaults.map(label => ({
    label,
    type: 'branch',
    // confused 臂已随「没看懂」退役（2026-10-17 T335）——端口名单里没有这个标签。
    branchType: label === '直接问AI' ? 'continue' : 'followup',
    attribute: node.moduleKey,
    question: '',
  }));
}

function _draftPrefill(meta) {
  if (meta.type === 'custom' || !meta.sourceModule) return meta.question || '';
  if (meta.branchType === 'followup' && typeof _modulePrompt === 'function') {
    return _modulePrompt(meta.sourceModule, 'followup', meta.question || '当前问题');
  }
  return meta.question || '';
}

// 草稿框的建议问题：灰色占位提示与空发回落共用这一份（渲染在 _renderDraftNodeHtml、
// 回落在 submitDraftQuestion）；进阶学习支线沿用「请详细讲解：」前缀
function _draftSuggestionText(node) {
  const meta = node.portMeta || {};
  return meta.type === 'learn'
    ? '请详细讲解：' + (meta.question || '')
    : _draftPrefill(meta);
}

function _renderDraftNodeHtml(node) {
  const meta = node.portMeta || {};
  const attr = _nodeAttribute(node);
  const isSocratic = meta.type === 'socratic';
  let body = '';
  if (isSocratic) {
    body = '<div class="graph-draft-body socratic">'
      + '<div class="graph-draft-question">' + escapeHtml(meta.question || '') + '</div>'
      + '<div class="graph-draft-actions graph-socratic-actions">'
      + '<button class="graph-draft-btn graph-socratic-btn graph-socratic-answer" data-act="draft-answer" data-node-id="' + escapeHtml(node.id) + '">我来回答</button>'
      + '<button class="graph-draft-btn graph-socratic-btn graph-socratic-ai" data-act="draft-ai" data-node-id="' + escapeHtml(node.id) + '">直接问AI</button>'
      + '</div></div>';
  } else {
    // T152：草稿输入的真身在节点对象（draftInput，输入即写回、随重渲存活），
    // textarea 只是视图——值恒取 draftInput（含用户主动清空的空串），不回落
    // 端口预填，否则一次全量重渲就把已打的字顶回预填。建议问题只作灰色
    // 占位提示（placeholder，点进去自动消失），空着发送时由 submitDraftQuestion 回落
    // 端口没解析出问题时也兜底一行灰字，框永远不裸空；兜底文案只做提示，
    // 不进 _draftSuggestionText（空发回落仍只认真实建议问题，不会把提示语发出去）
    const suggestion = _draftSuggestionText(node) || '输入你想追问的问题…';
    const value = typeof node.draftInput === 'string' ? node.draftInput : '';
    // 追问自动选路（2026-11-03）：只有「追问」口拖出的卡显示「回答方式」；学习/苏格拉底/
    // 人工内容口不显示（那些链路的生成口径固定）。总开关（2026-11-13 用户拍板）关时
    // 不渲染「自动判断」这枚胶囊、默认选中「拆分分析」——全程不发模型判断请求。
    const autoEnabled = (typeof followupAutoRouteEnabled === 'function') ? followupAutoRouteEnabled() : false;
    const routeMode = (node.routeMode === 'direct' || node.routeMode === 'analysis')
      ? node.routeMode : (autoEnabled ? 'auto' : 'analysis');
    const routeBtn = (route, label, hint) => '<button type="button" class="graph-draft-route-btn' + (routeMode === route ? ' is-current' : '') + '" data-route="' + route + '" aria-pressed="' + (routeMode === route ? 'true' : 'false') + '" title="' + hint + '" data-act="draft-route" data-node-id="' + escapeHtml(node.id) + '">' + label + '</button>';
    const routeSwitch = meta.branchType === 'followup'
      ? '<div class="graph-draft-route" role="group" aria-label="回答方式">'
        + (autoEnabled ? routeBtn('auto', '自动判断', '由 AI 判断：一句话能答清就直接回答，否则拆分分析') : '')
        + routeBtn('analysis', '拆分分析', '先拆成子问题、铺开分析，步骤更多')
        + routeBtn('direct', '直接回答', '一次成文，不铺模块')
        + '</div>'
      : '';
    body = '<div class="graph-draft-body">'
      + '<textarea class="graph-draft-input" rows="3" placeholder="' + escapeHtml(suggestion) + '" data-act="draft-box" data-node-id="' + escapeHtml(node.id) + '">' + escapeHtml(value) + '</textarea>'
      + '<div class="graph-draft-footer">' + routeSwitch
      + '<button class="graph-draft-btn graph-draft-send" data-act="draft-send" data-node-id="' + escapeHtml(node.id) + '">发送提问</button>'
      + '</div></div>';
  }
  return '<div class="graph-node graph-node-draft graph-node-branch graph-attr-' + attr.key + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';">'
    + _renderInputPorts(node)
    + '<div class="graph-node-main">'
    + '<div class="graph-node-header"><span class="graph-node-attribute" style="color:' + attr.color + ';border-color:' + attr.color + ';">' + escapeHtml(attr.label) + '</span>'
    + '<button class="graph-draft-close" data-act="draft-close" data-node-id="' + escapeHtml(node.id) + '" title="取消">×</button></div>'
    + body
    + '</div></div>';
}

function _nodeInputLabel(node) {
  if (node.recipeId && node.recipe && node.recipe.name) return node.recipe.name;
  if (node.kind === 'human_note') return '任意输入';
  if (node.kind === 'answer') return node.manual ? '我的回答' : '问题分析';
  if (node.kind === 'direct') return '直接回答';
  if (node.kind === 'module') return (GRAPH_MODULE_META[node.moduleKey] || {}).label || node.moduleKey;
  if (node.kind === 'blank') return '任意输入';
  if (node.kind === 'hub') return '汇聚输入';
  if (node.kind === 'summary') return 'AI 总结';
  if (node.kind === 'note') return '我的总结';
  // 问题节点（kind==='user'）的入口就是上游拖出来的那条「追问」连线——基础口
  // 沿用出口同词（与 blank 出口「追问」一个口径），不再叫泛泛的「任意输入」
  if (node.kind === 'user') return '追问';
  if (node.kind === 'source') return '文件输入';
  if (node.kind === 'relation') return '联系输入';
  if (node.kind === 'junction') return '任意汇入';
  return '来源';
}

// 输入端口身份（label/type）的单一事实源——具名声明（配方 ports.inputs）优先，
// 基础口回落节点品类标签；附加口（「＋」手动加出来的）与附加输出口同款：未连线
// 置灰「待命名」，连上某个输出口后采用该口的 label/type（_adoptedInputPortMeta）。
// 渲染输入口与输出口「待命名」继承（_adoptedOutputPortMeta）共用它，保证端口上
// 显示的名字与连线继承来的名字永远同一个口径。seen 是环路护栏：匿名口↔匿名口
// 互为命名来源时会互相递归，访问过即回空白，由 _adoptedInputPortMeta 回落宿主
// 品类标签兜底——已接线必有身份（2026-10-10 双匿名死锁修复），未连线仍待命名。
// T266 手动命名读取：附加输入口的用户起名（state.inputPortNames，键=节点id→
// 'in-<下标>'，graphRenameInputPort 写入）。渲染覆盖与喂料分路（portMetaFor）
// 共用这一个读取口；_graphState 不可用（查看器早期/沙箱）时静默无名，回退派生口径。
function _manualInputPortName(node, portIndex) {
  if (!node || typeof _graphState !== 'function') return '';
  let book = null;
  try { book = _graphState().inputPortNames || null; } catch (e) { return ''; }
  const names = book && book[String(node.id)];
  return (names && names['in-' + portIndex]) || '';
}

function _nodeInputPortMeta(node, portIndex, seen) {
  seen = seen || new Set();
  const key = String(node && node.id) + ':in-' + portIndex;
  if (seen.has(key)) return { label: '', type: '' };
  seen.add(key);
  const declared = (node && node.kind === 'module' && typeof _recipeInputPorts === 'function')
    ? _recipeInputPorts(node)
    : [];
  const named = declared[portIndex];
  if (named) return { label: named.label, type: named.type || '' };
  const baseCount = (node && node.isRoot) ? 0 : _nodeBaseInputPortCount(node);
  if (portIndex >= baseCount) {
    const adopted = _adoptedInputPortMeta(node, portIndex, seen);
    // T266 手动命名：用户双击起的名字覆盖连线派生名；类型仍随连线走——名字是
    // 用户意图、类型是来源事实，两轴不混
    const manual = _manualInputPortName(node, portIndex);
    if (manual) return { label: manual, type: (adopted && adopted.type) || '', manual: true };
    return adopted ? { label: adopted.label, type: adopted.type } : { label: '', type: '' };
  }
  return { label: _nodeInputLabel(node), type: '' };
}

// 附加输入口的「待命名」继承：找落在本口上的边，取来源输出口的身份（基础口直接
// 用表内名字；来源也是附加口时递归其继承，seen 拦环路）。fan-in 口（hub）
// 多条边落同一口时取第一条，与苏格拉底/进阶多路口附加口取首边的口径一致。
// 匿名输出口↔匿名输入口互为命名来源时递归撞 seen 返回空——已接线却两头无名，
// 会永远停在「待命名」（用户实测：A/B 匿名出口接总结节点，落基础口的那对当场
// 继承「AI 总结」，落附加口的那对死锁）。此时回落宿主节点品类标签兜底，与基础口
// 同口径；未连线仍返回 null 保持待命名。
function _adoptedInputPortMeta(node, portIndex, seen) {
  if (!node || typeof graphView === 'undefined' || !graphView || !Array.isArray(graphView.edges)) return null;
  const portId = 'in-' + portIndex;
  const edge = graphView.edges.find(item =>
    String(item.to) === String(node.id) && String(item.toPort || 'in-0') === portId);
  if (!edge) return null;
  const fromNode = graphView.nodeById ? graphView.nodeById[String(edge.from)] : null;
  const fromIndex = parseInt(String(edge.fromPort || 'out-0').replace('out-', ''), 10) || 0;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const meta = fromNode ? _nodeOutputPortMeta(fromNode, fromIndex, messages, seen) : null;
  if (meta && meta.label) return { label: meta.label, type: meta.type, sourceId: edge.from };
  return { label: _nodeInputLabel(node), type: '' };
}

// 输出口身份读取（给输入口继承用）：基础口走唯一事实源表，附加口递归其
// 「待命名」继承（_adoptedOutputPortMeta）。只取 label/type，不带拖拽语义字段。
function _nodeOutputPortMeta(node, portIndex, messages, seen) {
  const ports = _nodeBaseOutputPorts(node, messages);
  if (ports[portIndex]) return { label: ports[portIndex].label, type: ports[portIndex].type || '' };
  const adopted = _adoptedOutputPortMeta(node, portIndex, seen);
  return adopted ? { label: adopted.label, type: adopted.type } : null;
}

// 端口机制统一（2026-10-10）：每类节点的基础（身份）出口表——唯一事实源。
// _renderOutputPorts 渲染、_nodeOutputLabels 取名、_nodeOutputCount 计数、
// graph-interact 增删口的基数全部走这里；附加口（用户「＋」出的匿名口）不在
// 表内，由 portCounts 记账、渲染时接在表后（T266 待命名态）。改某类节点的
// 出口身份只改这里，别在渲染/守卫里另写分支。
function _nodeBaseOutputPorts(node, messages) {
  if (!node || node.kind === 'draft') return [];
  if (node.kind === 'user') {
    // 第三口「直接回答」身份上只能追加在末尾（out-2）：存量图的 out-0/out-1 分别绑着
    // 问题分析/我的回答，身份插到前面会让旧连线接到另一个身份的出口上（2026-10-24）。
    // 屏幕顺序另走 displayOrder（问题分析→直接回答→我的回答）：身份下标不动，
    // _renderOutputPorts 按它排 DOM，连线锚点现读端口位置自动跟随，存量图零迁移
    return [
      { label: '问题分析', type: 'answer', branchType: '', attribute: 'answer', group: 'ai', question: '', displayOrder: 0 },
      { label: '我的回答', type: 'manual', branchType: 'manual', attribute: 'manual', group: 'manual', question: '', displayOrder: 2 },
      { label: '直接回答', type: 'direct', branchType: '', attribute: 'direct', group: 'ai', question: '', displayOrder: 1 },
    ];
  }
  // 直接回答卡（2026-10-24）：成品答案的下一跳仍是追问（与空白节点同款单口），
  // 不再长问题分析那六个模块口——要拆模块走「追问→问题分析」那条原路
  if (node.kind === 'direct') {
    return [{
      label: '追问',
      type: 'branch',
      branchType: 'followup',
      attribute: 'followup',
      question: '',
    }];
  }
  if (node.kind === 'blank') {
    return [{
      label: '追问',
      type: 'branch',
      branchType: 'followup',
      attribute: node.moduleKey || 'followup',
      question: '',
    }];
  }
  if (node.kind === 'human_note') {
    return [{
      label: '人工内容',
      type: 'custom',
      branchType: '',
      attribute: 'human_note',
      group: 'human',
      question: '',
    }];
  }
  if (node.kind === 'answer') {
    // 配方节点（manual 底座）：声明了静态出口就替代默认 6 出口
    const recipePorts = node.recipeId && typeof _recipeStaticPorts === 'function' ? _recipeStaticPorts(node) : [];
    return recipePorts.length ? recipePorts : _answerOutputPorts(node, messages);
  }
  if (node.kind === 'module') return _moduleOutputPorts(node, messages[node.messageIndex]);
  if (node.kind === 'source') {
    // 素材篮（2026-10-22 重做）：每条素材一个出口，拖空走添加节点面板自选。
    // 旧版无 kind 的条目（知识点形状）不再出口——2026-10-23 知识点节点退役，
    // 旧输入节点只读保留，那条「拖空直建知识点」链路随节点一起删除。
    return (node.items || [])
      .filter(item => item && item.kind)
      .map((item, index) => ({
        label: item.name || ('素材 ' + (index + 1)),
        type: '',
        branchType: '',
        attribute: 'source',
        group: 'data',
        question: '',
        item: item,
      }));
  }
  if (node.kind === 'hub') {
    return [{
      label: 'AI 总结',
      type: 'branch',
      branchType: 'summary',
      attribute: 'summary',
      question: '',
    }, {
      label: '我的总结',
      type: 'branch',
      branchType: 'note',
      attribute: 'note',
      question: '',
    }, {
      label: '追问',
      type: 'branch',
      branchType: 'followup',
      attribute: 'question',
      question: '',
    }];
  }
  // junction（2026-10-11）：固定一进一出，出口单一枚「输出」——扇出是连线层
  // 的事（_connectPorts 同源不互顶），不长第二个口
  if (node.kind === 'junction') {
    return [{
      label: '输出',
      type: 'branch',
      branchType: 'followup',
      attribute: 'junction',
      question: '',
    }];
  }
  // summary/note/relation：基础出口 0（开放附加口后输出列只挂＋号）；其余
  // 未知 kind（ai_eval 等）回落单个「输出」口，与统一前的兜底逐字节一致
  if (node.kind === 'summary' || node.kind === 'note' || node.kind === 'relation') return [];
  return [{
    label: '输出',
    type: 'branch',
    branchType: 'followup',
    attribute: 'followup',
    question: '',
  }];
}

function _nodeOutputLabels(node, messages) {
  return _nodeBaseOutputPorts(node, messages).map(item => item.label);
}

function _answerOutputPorts(node, messages) {
  return ANSWER_OUTPUT_SCHEMA.map(key => ({
    label: (GRAPH_MODULE_META[key] || {}).label || key,
    type: 'branch',
    branchType: 'followup',
    attribute: key,
    question: '',
  }));
}

function _nodeOutputCount(node, messages, state) {
  // 端口机制统一：总量＝max(基础口数, portCounts 存量)——portCounts 是绝对
  // 口径（存的是总口数，见 graph-interact 的加口公式），与 inputPortCounts
  // 的附加口径不同，别混
  if (node.kind === 'draft') return 0;
  const base = _nodeBaseOutputPorts(node, messages).length;
  const saved = (state && state.portCounts && state.portCounts[node.id]) || 0;
  return Math.max(base, saved);
}

function _renderInputPorts(node, state) {
  const attr = _nodeAttribute(node);
  if (node.kind === 'source') return '';
  const savedCount = state && state.inputPortCounts && state.inputPortCounts[node.id]
    ? state.inputPortCounts[node.id]
    : 0;
  // 端口机制统一（2026-10-10）：加输入口的权限走统一门（graph.js），常驻节点
  // 一律「基础口＋附加口」；附加口由 inputPortCounts 记账（附加数口径）。官方
  // 模块与配方模块同权——此前官方模块右键能加、卡上不出＋号的不一致就此对齐
  const canAddInput = _nodeCanAddInputPorts(node);
  // 具名输入端口（T263）：声明了就替换默认匿名口，顺序＝端口索引；旧快照无声明回落原样
  const declared = (node.kind === 'module' && typeof _recipeInputPorts === 'function')
    ? _recipeInputPorts(node)
    : [];
  const typeLabels = typeof RECIPE_PORT_TYPE_LABELS !== 'undefined' ? RECIPE_PORT_TYPE_LABELS : {};
  // isRoot 只标在根 answer 卡（graph.js 建图时落），其基础输入口为 0
  const baseCount = node.isRoot ? 0 : _nodeBaseInputPortCount(node);
  const count = canAddInput
    ? baseCount + savedCount
    : (node.isRoot ? 0 : 1);
  let html = '<div class="graph-port-col graph-input-col">';
  // junction（2026-10-11）入口同 human_note family：任意来源可接（连线自由化后
  // 本无裁判，这里只是端口显示口径——灰点＋「可连接任意来源」）
  const isAnyInput = node.kind === 'user' || node.kind === 'human_note' || node.kind === 'blank' || node.kind === 'junction';
  for (let i = 0; i < count; i++) {
    const named = declared[i] || null;
    const inputMeta = _nodeInputPortMeta(node, i);
    const label = inputMeta.label;
    const typeKey = inputMeta.type;
    const typeLabel = typeKey ? (typeLabels[typeKey] || '') : '';
    const anyClass = isAnyInput ? ' graph-port-any-input' : '';
    const portAttr = (canAddInput || isAnyInput) ? 'any' : attr.key;
    const portColor = isAnyInput ? 'var(--node-any)' : attr.color;
    const canRemove = canAddInput && i >= baseCount;
    const isAdditional = i >= baseCount;
    // 附加口与附加输出口同款「待命名」态：未连线空白置灰，连线后采用来源输出口
    // 的名字与类型（_adoptedInputPortMeta）；基础口/具名口不参与
    const shownLabel = label || '待命名';
    const blankClass = (isAdditional && !label) ? ' graph-port-label-blank' : '';
    const portTitle = named
      ? '输入「' + label + '」' + (typeLabel ? '（' + typeLabel + '）' : '') + '：可连接任意来源（类型仅作标注）'
      : (isAdditional
        ? (inputMeta.manual
          ? '输入「' + label + '」（手动命名）：双击端口可改名；类型来自所连输出口'
          : (label
            ? '输入「' + label + '」：名字与类型来自所连输出口；双击端口可手动命名'
            : '待命名的输入端口：连到某个输出口后，将采用该端口的名字与类型；也可双击端口先手动命名'))
        : (node.kind === 'user' || node.kind === 'human_note' ? '任意输入端口：可连接任意来源' : '输入端口：拖到右侧输出可重连来源'));
    // T266：附加口双击手动命名（覆盖连线派生名并进喂料语义）；基础口/具名口身份固定不开放
    const renameAttr = (isAdditional && canAddInput)
      ? ' data-act="port-rename" data-port-index="' + i + '"'
      : '';
    html += '<div class="graph-port graph-input-port' + anyClass + '" data-node-id="' + escapeHtml(node.id) + '" data-port-id="in-' + i + '" data-attribute="' + portAttr + '"' + renameAttr
      + (named ? ' data-port-label="' + encodeURIComponent(label) + '"' + (typeKey ? ' data-port-type="' + typeKey + '"' : '') : '')
      + ' style="--port-color:' + portColor + ';" title="' + escapeHtml(portTitle) + '">'
      + '<span class="graph-port-dot"></span><span class="graph-port-label' + blankClass + '">' + escapeHtml(shownLabel) + '</span>'
      + (typeLabel ? '<span class="graph-port-type" data-port-type="' + typeKey + '">' + escapeHtml(typeLabel) + '</span>' : '')
      + (canRemove
        ? '<button class="graph-port-remove" data-act="port-in-del" data-node-id="' + escapeHtml(node.id) + '" data-port-index="' + i + '" title="删除输入端口">×</button>'
        : '')
      + '</div>';
  }
  if (canAddInput) {
    html += '<button class="graph-add-port-btn graph-add-input-btn" data-act="port-in-add" data-node-id="' + escapeHtml(node.id) + '" title="添加输入端口">+</button>';
  }
  html += '</div>';
  return html;
}

// T266：输出端口「待命名」态。匿名附加输出口（＋手动加出来、由渲染兜底的那些）
// 未连线时保持空白；连上某个输入口后实时采用该输入口的 label/type。身份由连线
// 本身派生、不新增持久化字段——旧图、查看器快照、Φ add_edge、撤销重做全部零
// 迁移自动生效，断开即回空白。查的是 graphView.edges（已解析的自定义＋结构边），
// 与画布上真正画出来的线一致。基本口（内置身份口/配方声明口）不参与——它们的
// 身份在建点/拖拽时就由 portMeta 定死了（见 canvas 手册「端口身份本就在建点时定」）。
function _adoptedOutputPortMeta(node, portIndex, seen) {
  if (!node || typeof graphView === 'undefined' || !graphView || !Array.isArray(graphView.edges)) return null;
  const portId = 'out-' + portIndex;
  const edge = graphView.edges.find(item =>
    String(item.from) === String(node.id) && String(item.fromPort || 'out-0') === portId);
  if (!edge) return null;
  const toNode = graphView.nodeById ? graphView.nodeById[String(edge.to)] : null;
  if (!toNode) return null;
  const meta = _nodeInputPortMeta(toNode, parseInt(String(edge.toPort || 'in-0').replace('in-', ''), 10) || 0, seen);
  // 目标输入口本身空白（未接上游的附加口）时视为无身份，输出口保持待命名
  return meta && meta.label ? { label: meta.label, type: meta.type, targetId: edge.to } : null;
}

function _renderOutputPorts(node, messages, state) {
  if (node.kind === 'draft') return '';
  // 端口机制统一（2026-10-10）：基础口走 _nodeBaseOutputPorts 唯一事实源，
  // 加口权限走统一门（graph.js _nodeCanAddOutputPorts）。summary/note/relation
  // 基础口为 0 但已开放附加口——无附加口时输出列也渲染（只挂＋号），
  // 「数量为 0 且不可加」才整列免渲染
  const ports = _nodeBaseOutputPorts(node, messages);
  const canAddPort = _nodeCanAddOutputPorts(node);
  const savedCount = (state && state.portCounts && state.portCounts[node.id]) || 0;
  const count = Math.max(ports.length, savedCount);
  // 素材篮（2026-10-22）：新数据的基础口（条目口）已行内渲染在条目行上，
  // 输出列只补附加段（存量附加口不消失）；没附加口就不渲染整列。
  // 折叠态例外（2026-10-22 修复）：折叠卡不建条目行（body 换占位符），行内口
  // 随之消失——若这里也跳过基础口，折叠的输入节点就成了「一个出口都没有」的
  // 死节点（下游连线只能退回卡缘兜底锚点）。折叠时基础口照常进输出列，
  // 展开后回到行内（渲染函数是唯一事实源，见 _toggleGraphNodeMinimize 的整卡重建）。
  let start = 0;
  if (node.kind === 'source' && !_sourceIsLegacyNode(node) && !node.minimized) {
    start = ports.length;
    if (count <= start && !canAddPort) return '';
  }
  if (count <= 0 && !canAddPort) return '';
  let html = '<div class="graph-port-col graph-output-col">';
  const typeLabels = typeof RECIPE_PORT_TYPE_LABELS !== 'undefined' ? RECIPE_PORT_TYPE_LABELS : {};
  // 显示顺序（2026-10-24）：基础口声明 displayOrder 只调 DOM 排布——身份下标
  // （data-port-id/边引用的 out-i 与循环内一切取值）不动，连线锚点现读端口元素
  // 位置（_portAnchor），换序后旧连线自动跟到新位置，存量图零迁移；未声明者按
  // 身份下标排，附加口仍接在基础口之后
  const renderSlots = [];
  for (let i = start; i < ports.length; i++) renderSlots.push(i);
  renderSlots.sort((a, b) => {
    const oa = ports[a] && ports[a].displayOrder != null ? ports[a].displayOrder : a;
    const ob = ports[b] && ports[b].displayOrder != null ? ports[b].displayOrder : b;
    return oa - ob;
  });
  for (let i = Math.max(start, ports.length); i < count; i++) renderSlots.push(i);
  for (const i of renderSlots) {
    // 素材篮（2026-10-24 三）：按素材加的附加口带素材身份——名字＝素材名、色走
    // source、tooltip 专属；无绑定/缺记录的附加口＝整篮口，固定身份「全部素材」
    let sourceAddonMeta = null;
    let wholeBasket = false;
    if (node.kind === 'source' && !ports[i] && !_sourceIsLegacyNode(node)
      && typeof _sourceAddonBinding === 'function') {
      const addon = _sourceAddonBinding(node, i);
      if (addon && addon.item) {
        const bound = (Array.isArray(node.items) ? node.items : [])
          .find(it => it && it.id === addon.item && it.kind);
        if (bound) {
          sourceAddonMeta = {
            label: String(bound.name || '素材'),
            type: '',
            attribute: 'source',
            item: bound,
            custom: true,
          };
        } else wholeBasket = true;
      } else wholeBasket = true;
    }
    // 2026-10-24（四）：展开态下按素材附加口已渲染在素材行内（_renderSourceItemRow），
    // 输出列跳过——否则同口两份 DOM（行内一份、列里一份，边锚点/点击全乱）。
    // 折叠态例外：行内口随行消失，绑定口回列里渲染（每口恰好一份 DOM 不变量）
    if (sourceAddonMeta && !node.minimized) continue;
    // T266：匿名附加输出口的「待命名」态——未连线空白，连线后采用目标输入口的
    // 名字与内容类型（_adoptedOutputPortMeta 从 graphView.edges 现算，断开即回空白）；
    // 基本口（ports[i] 有值）一律保持建点时定死的身份，不参与。
    // 整篮口（2026-10-24 六，用户拍板）固定身份「全部素材」，同样不参与继承——
    // 送什么是端口固有属性，不随连线改名（与素材行口一致）
    const adopted = (ports[i] || sourceAddonMeta || wholeBasket) ? null : _adoptedOutputPortMeta(node, i);
    const meta = ports[i] || sourceAddonMeta || (wholeBasket ? {
      label: '全部素材',
      type: '',
      branchType: 'followup',
      attribute: 'source',
      question: '',
      custom: true,
    } : {
      label: adopted ? adopted.label : '',
      type: (adopted && adopted.type) ? adopted.type : 'custom',
      branchType: 'followup',
      attribute: node.recipeId ? 'recipe' : 'followup',
      question: '',
      custom: true,
    });
    const label = meta.label || '待命名';
    // 整篮口沿用 blank 档灰字斜体：读作系统标签而非用户内容，与素材行口直观区分
    const blankClass = (meta.label && !wholeBasket) ? '' : ' graph-port-label-blank';
    const attr = GRAPH_NODE_ATTRIBUTES[meta.attribute] || GRAPH_NODE_ATTRIBUTES.followup;
    // 类型徽标与输入口同源（RECIPE_PORT_TYPE_LABELS）：内置口的 branch/socratic 等
    // 内部类型不在表内不挂徽标，只有配方内容类型（文本/公式/图示/网页）才显示
    const typeKey = (meta.type && typeLabels[meta.type]) ? meta.type : '';
    const typeLabel = typeKey ? (typeLabels[typeKey] || '') : '';
    const portTitle = wholeBasket
      ? '整篮输出口「全部素材」：输出节点内全部素材（文字＋图片一起送出）；拖到空处打开节点菜单，或拖到输入端口连线'
      : (sourceAddonMeta
        ? '输出「' + label + '」：此端口只输出这条素材；拖到空处打开节点菜单，或拖到输入端口连线（要连更多节点可再点行内「加口」）'
        : (meta.custom
          ? (adopted
            ? '输出「' + label + '」：名字与类型来自所连输入端口；拖到空处打开节点菜单（选中自动连回本口），或拖到输入端口重连'
            : '待命名的输出端口：连到某个输入端口后，将采用该端口的名字与类型；拖到空处打开节点菜单，选择要创建的节点（自动连线）')
          : '输出端口：拖到空处创建提问节点，或拖到输入端口重连'));
    html += '<div class="graph-port graph-output-port" data-node-id="' + escapeHtml(node.id) + '" data-port-id="out-' + i + '"'
      + ' data-port-type="' + (meta.type || 'branch') + '"'
      + (meta.contentType ? ' data-port-content-type="' + escapeHtml(meta.contentType) + '"' : '')
      + ' data-port-branch="' + (meta.branchType || 'followup') + '"'
      + ' data-attribute="' + attr.key + '"'
      + ' data-port-question="' + encodeURIComponent(meta.question || '') + '"'
      + ' data-port-level="' + (meta.level || '') + '"'
      + ' data-port-label="' + encodeURIComponent(label) + '"'
      + ' data-port-group="' + (meta.group || '') + '"'
      + (meta.dragCreates ? ' data-port-drag="' + encodeURIComponent(meta.dragCreates) + '"' : '')
      + (meta.item ? ' data-port-item="' + encodeURIComponent(JSON.stringify(meta.item)) + '"' : '')
      + ' style="--port-color:' + attr.color + ';"'
      + ' title="' + escapeHtml(portTitle) + '">'
      // 圆点必须是行内首个子元素：输出列左对齐（点对齐、文字参差），删除键跟在文字后，
      // 否则 row-reverse 老顺序下带 × 的端口圆点会被顶偏，一列里两种点位
      + '<span class="graph-port-dot"></span>'
      + '<span class="graph-port-label' + blankClass + '">' + escapeHtml(label) + '</span>'
      + (typeLabel ? '<span class="graph-port-type" data-port-type="' + typeKey + '">' + escapeHtml(typeLabel) + '</span>' : '')
      + (meta.custom
        ? '<button class="graph-port-remove" data-act="port-out-del" data-node-id="' + escapeHtml(node.id) + '" data-port-index="' + i + '" title="删除输出端口">×</button>'
        : '')
      + '</div>';
  }
  if (canAddPort) {
    const addTitle = (node.kind === 'source' && !_sourceIsLegacyNode(node))
      ? '添加整篮输出口（送出节点内全部素材）'
      : '添加输出端口';
    html += '<button class="graph-add-port-btn" data-act="port-out-add" data-node-id="' + escapeHtml(node.id) + '" title="' + addTitle + '">+</button>';
  }
  html += '</div>';
  return html;
}

function _renderBlankNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const meta = GRAPH_MODULE_META[node.moduleKey] || { label: node.moduleKey || 'AI 生成空白', color: attr.color };
  const attrClass = ' graph-attr-' + attr.key;
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const busyClass = node.busy ? ' graph-blank-busy' : '';
  const customWidth = node.customWidth ? 'width:' + node.customWidth + 'px !important;min-width:' + node.customWidth + 'px !important;max-width:' + node.customWidth + 'px !important;' : '';
  const customHeight = node.customHeight
    ? 'min-height:' + node.customHeight + 'px !important;height:' + node.customHeight + 'px !important;'
    : '';
  const minimizedClass = node.minimized ? ' minimized' : '';
  const sizeStyle = node.minimized ? '' : customWidth + customHeight;
  const content = _cleanBlankNodeContent(node, node.content || '');
  const hasContent = !!content.trim();
  // T69：折叠卡不建内容子树（renderMarkdown/KaTeX 全免），展开时整卡重建
  const contentHtml = node.minimized
    ? _minimizedBodyHtml()
    : (content
      ? '<div class="graph-blank-content">' + (typeof renderMarkdown === 'function' ? renderMarkdown(content, { parentId: String(node.timestamp || ''), sourceModule: node.moduleKey }) : escapeHtml(content)) + '</div>'
      : '');
  const regenBusy = !!node.busy || (typeof _regeneratingNodes !== 'undefined' && _regeneratingNodes.has(node.id));
  // 动作区（2026-10-24 T402）：与其它工作流卡同款——版本导航 ‹n/n› → 循环箭头（带反馈
  // 重生成面板：写字＝保留当前内容只按反馈改，留空＝按卡上要求重跑）→ 三角（从头生成，
  // 强制重跑）→ 全屏。整个住在 .graph-node-actions 里：导出/只读查看器剥整行，自动消失。
  // 循环箭头只在有内容时挂（没生成过的卡没有「重新」语义；与模块卡空/有内容两分支同口径）。
  // 三角 title 随状态切：空卡＝「按卡上的要求生成」、有内容＝「从头生成」——2026-10-24
  // 用户拍板删掉要求框旁的循环箭头直跑钮（与动作区重复）后，首次生成的卡面入口也归三角。
  const actionsHtml = node.minimized ? '' : '<div class="graph-node-actions">'
    + _nodeVersionNavHtml(node, regenBusy)
    + (hasContent
      ? _iconRegenButton('regen-open', node.id, regenBusy ? '生成中...' : '重新生成（可写反馈，留空按卡上要求重跑）', regenBusy)
      : '')
    // 三角走 generateBlankNode 而非 runWorkflowNode：先把要求框同步进节点再强制重跑；
    // forceOverride=true＝「从头生成」不看 hash，有下游时 T303 confirm 照走（不旁路）。
    + _iconPlayButton('blank-gen', node.id, regenBusy ? '生成中...' : (hasContent ? '从头生成（按卡上要求重跑）' : '按卡上的要求生成'), regenBusy)
    + (typeof _nodeFsTogglesHtml === 'function' ? _nodeFsTogglesHtml(node) : '')
    + '</div>';
  const deleteBtn = '<button class="graph-node-delete-toggle" data-act="blank-del" data-node-id="' + escapeHtml(node.id) + '" title="删除空白节点"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg></button>';
  const pendingClass = _graphNodePending(node) ? ' graph-node-pending' : '';
  return '<div class="graph-node graph-node-blank graph-node-module graph-module-' + node.moduleKey + attrClass + selectedClass + busyClass + minimizedClass + pendingClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';' + sizeStyle + '">'
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + '<div class="graph-node-header"><span class="graph-node-attribute" style="color:' + attr.color + ';border-color:' + attr.color + ';">' + escapeHtml(attr.label) + '</span><span class="graph-node-badge">AI 生成</span>' + _customNodeStatusHtml(node) + _graphMinimizeToggleHtml(node) + deleteBtn + '</div>'
    + '<div class="graph-node-label">' + escapeHtml(meta.label) + '</div>'
    + contentHtml
    + (node.minimized ? '' : (content ? '' : '<div class="graph-blank-hint">连上游（可选）→ 写要求（必填）→ 点 ▶ 生成</div>')
    // 要求框只做输入（oninput 400ms 防抖同步 node.requirements），生成入口全在下方动作区；
    // 框旁那颗循环箭头直跑钮 2026-10-24 用户拍板删除（与动作区循环箭头/三角重复），别加回。
    + '<div class="graph-blank-requirement">'
    + '<textarea class="graph-blank-input" rows="2" placeholder="写要求，例如：写一个反例 / 用比喻解释 / 整理时间线" ' + (node.busy ? 'disabled' : '') + ' data-act="blank-req" data-node-id="' + escapeHtml(node.id) + '">' + escapeHtml(node.requirements || '') + '</textarea>'
    + '</div>')
    + actionsHtml
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + _renderOutputPorts(node, [], state || _graphState())
    + '</div>';
}

function _cleanBlankNodeContent(node, rawContent) {
  const text = String(rawContent || '');
  if (typeof parseXmlSections === 'function') {
    const sections = parseXmlSections(text);
    if (sections && sections[node.moduleKey]) return _stripModuleHeading(sections[node.moduleKey], node.moduleKey);
    if ((node.moduleKey === 'socratic' || node.moduleKey === 'learn') && sections && sections.extend) {
      const split = _splitExtendSections(sections.extend);
      if (split[node.moduleKey]) return _stripModuleHeading(split[node.moduleKey], node.moduleKey);
    }
  }
  return text;
}

function _renderCustomNodeContentHtml(node) {
  let text = String(node.kind === 'answer' && !node.manual ? (node.analysis || node.content || '') : (node.content || ''));
  // 问题分析末尾的「建议模块：…」是内部控制行（_parseSuggestedModules 的解析依据），
  // 不渲染给用户；渲染时剥，存量图的 analysis 同覆盖，node.analysis 原字段不动。
  // direct（2026-10-24）同剥：提示词明令不输出，但模型偶发跟学分析口径，这行对
  // 成品答案没有任何用户价值（真机 mock 实测第一发就带出来了）
  if ((node.kind === 'direct' || (node.kind === 'answer' && !node.manual)) && typeof stripSuggestedModulesLine === 'function') {
    text = stripSuggestedModulesLine(text);
  }
  // T361：苏格拉底反馈尾部的建议追问（1. [基础] …）已由 _materializeSocraticFollowup
  // 派生成独立「苏格拉底追问」节点，卡上不重复渲染（与消息链 _graphSocraticDisplayContent
  // 同口径）；<socratic_meta> 交给 renderMarkdown 剥。
  if (node.socraticMeta && typeof _graphStripSuggestedFollowups === 'function') {
    text = _graphStripSuggestedFollowups(text);
  }
  if (node.kind === 'module') text = _cleanBlankNodeContent(node, text);
  else if ((node.kind === 'answer' || node.kind === 'summary' || node.kind === 'note' || node.kind === 'direct') && typeof stripXmlTags === 'function') text = stripXmlTags(text);
  // 配方载体分派（P1 plain / P2 mermaid·html_iframe）：plain 不解析 Markdown、
  // 纯转义渲染（human_note 同口径）；mermaid / html_iframe 不在此分叉——生成侧
  // 已把内容归一成 ```mermaid / ```html 代码块，renderMarkdown 会分派到现成渲染器
  // （viz 卡走 _initVizIframes，mermaid 走 renderMermaidInElement）
  if (node.recipeId && node.recipe && node.recipe.content_kind === 'plain') {
    return '<div class="graph-custom-node-render">' + escapeHtml(text) + '</div>';
  }
  if (typeof renderMarkdown === 'function') {
    // 传 parentId：自定义节点内容里的苏格拉底“我来回答”按钮需要能解析回父节点，
    // 否则回答生成的新节点会成为无连线的孤儿（_findCustomBranchParent 按 timestamp 匹配）。
    return renderMarkdown(text, { parentId: String(node.timestamp || ''), sourceModule: node.moduleKey || '' });
  }
  return escapeHtml(text);
}

function _refreshWorkflowNodeUi(node) {
  if (!node || !graphInner) return;
  const currentEl = graphInner.querySelector('[data-node-id="' + node.id + '"]');
  if (!currentEl) return;
  const nextHtml = _renderNodeHtml(node, _getChatHistory(), _graphState());
  const temp = document.createElement('div');
  temp.innerHTML = nextHtml;
  const nextEl = temp.firstElementChild;
  if (nextEl) {
    currentEl.replaceWith(nextEl);
    if (typeof _initVizIframes === 'function') _initVizIframes(nextEl);
    if (typeof renderMath === 'function') renderMath(nextEl);
    // mermaid 渲染（官方知识图谱模块＋P2 配方 mermaid 载体）：正文代码块要先经
    // renderMarkdown 变成 .mermaid 占位，再异步解析成 SVG
    const isMermaidNode = node && node.kind === 'module'
      && (node.moduleKey === 'graph' || (node.recipeId && node.recipe && node.recipe.content_kind === 'mermaid'));
    if (isMermaidNode && typeof renderMermaidInElement === 'function') {
      setTimeout(() => { renderMermaidInElement(nextEl).catch(() => {}); }, 60);
    }
    _measureNodes();
    _updateNodeTransforms();
    _redrawEdges();
    _observeNodeGeometry(); // 换过 DOM 元素，观察目标要重挂（真身尺寸后到时靠它重锚边）
  }
}

function _customNodeStatusText(node) {
  if (node.kind === 'ai_eval') {
    return node.status === 'applied' ? '已采纳' : '待采纳';
  }
  if (node.kind === 'source') {
    // 素材篮（2026-10-22）：新数据按条目数报状态；旧数据保持「已解析/待解析」
    if (!_sourceIsLegacyNode(node)) {
      return node.items && node.items.length ? node.items.length + ' 条' : '待输入';
    }
    if (node.busy || node.status === 'running') return '解析中';
    return node.items && node.items.length ? '已解析' : '待解析';
  }
  if (node.kind === 'relation') {
    if (node.busy || node.status === 'running') return '生成联系中';
    return (node.content || '').trim() ? '已编辑' : '待编辑';
  }
  if (node.kind === 'hub') {
    const connected = (graphView.edges || []).some(edge => edge.to === node.id && !edge.draft);
    return connected ? '已汇聚' : '等待连接';
  }
  if (node.manual) return (node.content || '').trim() ? '完成' : '待填写';
  if (node.kind === 'answer' && !node.manual && node.messageIndex < 0) {
    if (node.busy || node.status === 'running') return '分析中';
    return '分发';
  }
  if (node.busy || node.status === 'running') return '生成中';
  if (node.status === 'blocked') return '上游缺失';
  if (node.status === 'waiting') return '等待输入';
  if (node.status === 'error') return '失败';
  if (node.status === 'done' || ((node.content || '').trim() && !node.status)) return '完成';
  return '待生成';
}

// 状态徽章。blocked 是任务列表带来的新状态（用户 2026-09-27 拍板 #10）：它上游的节点
// 被停掉或失败了，内容永远凑不齐——徽章只放得下四个字，完整说法挂在 title 上。
function _customNodeStatusHtml(node, force) {
  if (!node) return '';
  if (!force && node.messageIndex >= 0) return '';
  const statusText = _customNodeStatusText(node);
  if (!statusText) return '';
  const stateKey = node.busy ? 'running' : (node.status || 'empty');
  let title = '';
  if (stateKey === 'blocked') {
    title = ' title="上游缺失，无法生成"';
  } else if (statusText === '失败') {
    // 477（2026-11-19）：失败徽章补 title，说清「失败」只指本轮重生成——卡上内容仍是
    // 回退的旧版/保留的草稿，可用，不是废稿（同 blocked 态挂 title 的做法）。
    // 只钉在裸「失败」这一支（其余 kind 的错误态显示的是自己的状态词，别乱加）。
    // 无内容时不谎称「内容可用」——首次生成就失败时空卡没有可回退的东西。
    title = ' title="' + ((node.content || '').trim() ? '本轮失败，内容仍可用' : '本轮生成失败') + '"';
  }
  return '<span class="graph-node-status status-' + stateKey + '"' + title + '>' + escapeHtml(statusText) + '</span>';
}

// ===== skill 计划标签（2026-11-16 第 4 步）=====
// 分析卡正文只是一段概要，用户看不到「这次给后面哪些节点挂了哪条技能」——计划一直只
// 活在 node.skillPlan（{picks, why, at}）里。这里把它显示成一行小标签：点开看模型给的
// 理由；一条都没挂（模型回 <skill_plan>none</skill_plan>）时整块不渲染，数学题不会凭空
// 多出一块界面元素。
//
// 名字从哪来：计划里只有 id（{"viz":"iso-cutaway"}），中文名得问 /api/skills。渲染是
// 同步的，所以先拿 id 顶上，拉到名字后 _refreshSkillChips 就地换字（不整画布重画——
// 那张卡可能正被人读着）。缓存挂 window 上：一次页面一份，失败也不再重试。
const GRAPH_SKILL_MODULE_ORDER = ['physics', 'math', 'graph', 'viz', 'socratic', 'learn'];

function _skillNameMap() {
  const map = typeof window !== 'undefined' ? window.__phymathiaSkillNames : null;
  return (map && typeof map === 'object') ? map : null;
}

function graphSkillNamesEnsure() {
  if (_skillNameMap()) return;
  if (typeof window === 'undefined' || window.__phymathiaSkillNamesState) return;
  if (typeof fetch !== 'function') return;
  window.__phymathiaSkillNamesState = 'loading';
  Promise.resolve()
    .then(() => fetch('/api/skills'))
    .then(resp => (resp && resp.ok ? resp.json() : null))
    .then(data => {
      const map = {};
      ((data && data.skills) || []).forEach(item => {
        if (item && item.id) map[String(item.id)] = String(item.name || item.id);
      });
      window.__phymathiaSkillNames = map;
      window.__phymathiaSkillNamesState = 'done';
      _refreshSkillChips();
    })
    .catch(() => { window.__phymathiaSkillNamesState = 'failed'; });
}

function _skillDisplayName(id) {
  const map = _skillNameMap();
  const key = String(id || '');
  return (map && map[key]) || key;
}

function _skillModuleLabel(key) {
  const meta = (typeof GRAPH_MODULE_META === 'object' && GRAPH_MODULE_META) ? GRAPH_MODULE_META[key] : null;
  return (meta && meta.label) || String(key || '');
}

function _graphSkillPlanChipHtml(node) {
  // 只有问题分析卡有计划：手工回答、苏格拉底反馈卡上即便残留旧字段也不显示
  if (!node || node.kind !== 'answer' || node.manual || node.socraticMeta) return '';
  if (node.messageIndex >= 0) return '';
  const plan = node.skillPlan;
  const picks = plan && typeof plan === 'object' ? plan.picks : null;
  if (!picks || typeof picks !== 'object') return '';
  const rows = [];
  GRAPH_SKILL_MODULE_ORDER.forEach(key => {
    const id = picks[key];
    if (!id) return;
    rows.push({
      module: key,
      id: String(id),
      label: _skillModuleLabel(key) + ' · ' + _skillDisplayName(id)
    });
  });
  if (!rows.length) return '';
  if (!_skillNameMap()) graphSkillNamesEnsure();
  const why = String((plan && plan.why) || '').trim();
  const labels = rows.map(row =>
    '<span class="graph-skill-chip-label" data-skill-id="' + escapeHtml(row.id) + '"'
    + ' data-skill-module="' + escapeHtml(row.module) + '">' + escapeHtml(row.label) + '</span>'
  ).join('<span class="graph-skill-chip-sep">、</span>');
  const targets = rows.map(row =>
    '「' + escapeHtml(_skillModuleLabel(row.module)) + '」（id：' + escapeHtml(row.id) + '）'
  ).join('、');
  const whyHtml = why
    ? '<div class="graph-skill-chip-why">' + escapeHtml(why) + '</div>'
    : '<div class="graph-skill-chip-why is-empty">模型这次没写理由，只报了挂哪一条。</div>';
  return '<details class="graph-skill-chip">'
    + '<summary class="graph-skill-chip-summary" title="这次生成给哪些节点挂了哪条技能，点开看模型给的理由"'
    + ' onclick="event.stopPropagation()">'
    + '<span class="graph-skill-chip-prefix">技能：</span>' + labels
    + '<span class="graph-skill-chip-caret">▾</span></summary>'
    + '<div class="graph-skill-chip-body">' + whyHtml
    + '<div class="graph-skill-chip-note">挂给' + targets + ' · 计划随分析卡保存，刷新后仍在</div>'
    + '</div></details>';
}

// 名字晚到：只换标签文字，不重建 DOM（重建会打断正展开的 details 与选区）
function _refreshSkillChips() {
  const map = _skillNameMap();
  if (!map) return;
  if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') return;
  let list = [];
  try {
    list = Array.prototype.slice.call(document.querySelectorAll('.graph-skill-chip-label'));
  } catch (e) {
    return;
  }
  list.forEach(el => {
    const id = el.getAttribute ? String(el.getAttribute('data-skill-id') || '') : '';
    if (!id || !map[id]) return;
    const key = el.getAttribute ? String(el.getAttribute('data-skill-module') || '') : '';
    el.textContent = _skillModuleLabel(key) + ' · ' + map[id];
  });
}

function _canMinimizeGraphNode(node) {
  if (!node) return false;
  if (node.kind === 'draft' || node.kind === 'ai_eval' || node.kind === 'relation' || node.kind === 'junction') return false;
  if (node.kind === 'blank' || node.kind === 'source' || node.kind === 'human_note') return true;
  return node.kind === 'module' || node.kind === 'answer' || node.kind === 'direct' || node.kind === 'summary' || node.kind === 'note' || node.kind === 'hub';
}

function _graphMinimizeToggleHtml(node) {
  if (!_canMinimizeGraphNode(node)) return '';
  return '<button class="graph-node-minimize-toggle" data-act="node-minimize" data-node-id="' + escapeHtml(node.id) + '" title="' + (node.minimized ? '展开' : '最小化') + '">' + (node.minimized ? '+' : '−') + '</button>';
}

// 还没出内容的大卡（空白/模块/总结/汇聚）先按内容收缩，出内容后再撑回原尺寸。
// 与 graph-override.css「第 7 轮 7.2」配套；用户手动拖过尺寸的节点走内联样式，不受影响。
function _graphNodePending(node) {
  if (!node || node.messageIndex >= 0) return false;
  if (node.busy || node.status === 'running') return false;
  if (!['blank', 'module', 'summary', 'note', 'hub', 'direct'].includes(node.kind)) return false;
  return !(String(node.content || '').trim() || String(node.analysis || '').trim() || String(node.summary || '').trim());
}

function _customNodeHeaderHtml(node, attr, extraButtons) {
  const sub = _nodeSub(node);
  const statusHtml = _customNodeStatusHtml(node);
  return '<div class="graph-node-header"><span class="graph-node-attribute" style="color:' + attr.color + ';border-color:' + attr.color + ';">' + escapeHtml(attr.label) + '</span>'
    + (sub ? '<span class="graph-node-sub">' + escapeHtml(sub) + '</span>' : '')
    + statusHtml
    + _graphMinimizeToggleHtml(node)
    + (typeof _nodeFsTogglesHtml === 'function' ? _nodeFsTogglesHtml(node) : '')
    + (extraButtons || '')
    + '<button class="graph-node-delete-toggle" data-act="custom-del" data-node-id="' + escapeHtml(node.id) + '" title="删除节点"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg></button>'
    + '</div>';
}

// 输入节点（素材篮，2026-10-22 重做）：新数据＝条目行列表（每行行内一枚条目口，
// out-i ↔ items[i]）＋底部入口区＋图片自动转文字开关；旧数据（items 是知识点
// 形状）走只读分支——文件名 + N 个知识点 + 保留「AI 整理关系」，不渲染条目行、
// 不提供任何写入口。条目口的 DOM 属性与独立输出列同构（data-node-id/data-port-id
// 等），边锚点与拖拽命中全靠这两个属性，位置随意（计划风险 1）。
function _renderSourceNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const minimizedClass = node.minimized ? ' minimized' : '';
  const sizeStyle = node.minimized ? '' : (node.customWidth ? 'width:' + node.customWidth + 'px !important;min-width:' + node.customWidth + 'px !important;max-width:' + node.customWidth + 'px !important;' : '');
  const legacy = _sourceIsLegacyNode(node);
  let body;
  if (node.minimized) {
    body = _minimizedBodyHtml();
  } else if (legacy) {
    const fileName = node.fileName ? '<div class="graph-source-filename">' + escapeHtml(node.fileName) + '</div>' : '';
    const itemCount = node.items && node.items.length ? '<div class="graph-source-count">' + node.items.length + ' 个知识点</div>' : '';
    body = '<div class="graph-source-body graph-source-legacy">'
      + fileName + itemCount
      + (node.items && node.items.length ? '<button type="button" class="graph-source-organize-btn" data-act="source-organize" data-node-id="' + escapeHtml(node.id) + '">🤖 AI 整理关系</button>' : '')
      + '<div class="graph-source-legacy-hint">旧版输入节点（已停止解析，只读保留）</div>'
      + '</div>';
  } else {
    const items = Array.isArray(node.items) ? node.items : [];
    const ocrOn = node.ocrOn === true;
    const rows = items.map((item, index) => _renderSourceItemRow(node, attr, item, index)).join('');
    body = '<div class="graph-source-body" data-act="source-drop" data-node-id="' + escapeHtml(node.id) + '" ondragover="event.preventDefault();this.classList.add(\'graph-source-drag\')" ondragleave="this.classList.remove(\'graph-source-drag\')">'
      + '<label class="graph-source-ocr-toggle"><input type="checkbox"' + (ocrOn ? ' checked' : '') + ' data-act="source-ocr" data-node-id="' + escapeHtml(node.id) + '"><span>图片自动转文字</span></label>'
      + (items.length ? '<div class="graph-source-list">' + rows + '</div>' : '<div class="graph-source-empty">还没有素材：粘贴文字 / 拖入图片或文件<br>每加一条素材，右侧就长出一个出口</div>')
      + '<div class="graph-source-add">'
      + '<textarea class="graph-source-text-input" rows="2" placeholder="粘贴文字，或 Ctrl+V 直接粘贴截图" data-act="source-paste" data-node-id="' + escapeHtml(node.id) + '"></textarea>'
      + '<div class="graph-source-add-actions">'
      + '<button type="button" class="graph-source-add-btn" data-act="source-add" data-node-id="' + escapeHtml(node.id) + '">加入</button>'
      + '<label class="graph-source-file-btn">选择文件<input type="file" multiple class="graph-source-file-input" data-act="source-file" data-node-id="' + escapeHtml(node.id) + '"></label>'
      + '<label class="graph-source-file-btn">选择图片<input type="file" multiple accept="image/*" class="graph-source-file-input" data-act="source-file" data-node-id="' + escapeHtml(node.id) + '"></label>'
      + '</div></div>'
      + '<div class="graph-source-drop-hint">拖文件到此处 · Ctrl+V 可粘贴截图 · 每条素材一个出口</div>'
      + '</div>';
  }
  return '<div class="graph-node graph-node-source graph-attr-source' + selectedClass + minimizedClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';' + sizeStyle + '">'
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + _customNodeHeaderHtml(node, attr, '')
    + '<div class="graph-node-label">输入</div>'
    + (body ? '<div class="graph-node-full-content">' + body + '</div>' : '')
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + _renderOutputPorts(node, [], state || _graphState())
    + '</div>';
}

function _fmtSourceSize(size) {
  const n = Number(size) || 0;
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + 'MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + 'KB';
  return n + 'B';
}

// 条目行：类型图标 + 名字 + 元信息（字数/大小/OCR 状态）+ 操作 + 行内条目口。
// 端口属性与独立输出列同构（_startLinkDrag 全靠 dataset），type 留空
function _renderSourceItemRow(node, attr, item, index) {
  if (!item || !item.kind) return '';
  const icon = item.kind === 'image' ? '🖼' : (item.kind === 'text' ? '📝' : '📄');
  const metaBits = [];
  if (item.kind === 'image') {
    metaBits.push(_sourceOcrStatusText(item) || '未转写');
    if (item.ocr && item.ocr.engine && item.ocr.status === 'done') metaBits.push(item.ocr.engine);
  } else if (typeof _sourceItemIsScannedPdf === 'function' && _sourceItemIsScannedPdf(item)) {
    // 扫描版 PDF（T382）：抽不出字不是坏文件——发送时前几页转图走图片通道
    metaBits.push('扫描版');
    const pages = parseInt(item.pages, 10) || 0;
    if (pages) metaBits.push('共 ' + pages + ' 页');
    metaBits.push('发送时转图');
  } else {
    metaBits.push((item.chars || String(item.text || '').length || 0) + ' 字' + (item.truncated ? '（已截断）' : ''));
  }
  if (item.size) metaBits.push(_fmtSourceSize(item.size));
  const name = item.name || ('素材 ' + (index + 1));
  const ocrFailed = item.kind === 'image' && item.ocr && item.ocr.status === 'failed';
  const portTitle = '素材口「' + name + '」：拖到输入端口连线（下游只取这条素材），拖到空处打开节点菜单';
  // 按素材附加口（2026-10-24 四）：绑这条素材的附加口直接渲染在本行内（主口右侧
  // 依次排开，行 padding 让位）——底部输出列只留整篮口，口与素材的归属一眼可见
  const addonList = (typeof _sourceAddonPorts === 'function') ? _sourceAddonPorts(node) : [];
  const itemsLen = Array.isArray(node.items) ? node.items.length : 0;
  const boundPorts = [];
  addonList.forEach((entry, k) => {
    if (entry && entry.item === item.id) boundPorts.push(itemsLen + k);
  });
  const rowStyle = boundPorts.length ? ' style="padding-right:' + (24 + 22 * boundPorts.length) + 'px;"' : '';
  const boundPortHtml = boundPorts.map((absIdx, n) =>
    '<span class="graph-port graph-output-port graph-source-row-port" data-node-id="' + escapeHtml(node.id) + '" data-port-id="out-' + absIdx + '"'
    + ' data-port-type=""'
    + ' data-port-branch="followup"'
    + ' data-attribute="source"'
    + ' data-port-question=""'
    + ' data-port-label="' + encodeURIComponent(name) + '"'
    + ' data-port-item="' + encodeURIComponent(JSON.stringify(item)) + '"'
    + ' style="--port-color:' + attr.color + ';right:' + (25 + 22 * n) + 'px !important;"'
    + ' title="' + escapeHtml('素材口「' + name + '」（加口 ' + (n + 1) + '）：只输出这条素材，拖到输入端口连线或拖到空处打开节点菜单') + '">'
    + '<span class="graph-port-dot"></span><span class="graph-port-label">' + escapeHtml(name) + '</span>'
    + '</span>').join('');
  return '<div class="graph-source-row' + (ocrFailed ? ' graph-source-row-ocr-failed' : '') + '"' + rowStyle + '>'
    + '<span class="graph-source-row-icon">' + icon + '</span>'
    + '<span class="graph-source-row-name" title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</span>'
    + '<span class="graph-source-row-meta">' + escapeHtml(metaBits.join(' · ')) + '</span>'
    + '<span class="graph-source-row-actions">'
    + '<button type="button" title="查看/编辑文本" data-act="source-item-view" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">查看</button>'
    + '<button type="button" title="改名" data-act="source-item-rename" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">改名</button>'
    + '<button type="button" title="给这条素材再开一个输出口（可连到另一个节点，只送这条素材）" data-act="source-item-port" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">加口</button>'
    + '<button type="button" title="删除素材（连线随之重排）" data-act="source-item-del" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">删除</button>'
    + '</span>'
    + '<span class="graph-port graph-output-port graph-source-row-port" data-node-id="' + escapeHtml(node.id) + '" data-port-id="out-' + index + '"'
    + ' data-port-type=""'
    + ' data-port-branch="followup"'
    + ' data-attribute="source"'
    + ' data-port-question=""'
    + ' data-port-label="' + encodeURIComponent(name) + '"'
    + ' data-port-item="' + encodeURIComponent(JSON.stringify(item)) + '"'
    + ' style="--port-color:' + attr.color + ';"'
    + ' title="' + escapeHtml(portTitle) + '">'
    + '<span class="graph-port-dot"></span><span class="graph-port-label">' + escapeHtml(name) + '</span>'
    + '</span>'
    + boundPortHtml
    + '</div>';
}

function _renderRelationNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const sizeStyle = node.customWidth ? 'width:' + node.customWidth + 'px !important;min-width:' + node.customWidth + 'px !important;max-width:' + node.customWidth + 'px !important;' : '';
  const statusHtml = _customNodeStatusHtml(node, true);
  const body = '<div class="graph-relation-body">'
    + '<textarea class="graph-custom-node-content" rows="2" data-act="content-edit" data-node-id="' + escapeHtml(node.id) + '" placeholder="联系说明">' + escapeHtml(node.content || '') + '</textarea>'
    + '<div class="graph-relation-actions">'
    + statusHtml
    + _iconRegenButton('rel-gen', node.id, node.busy ? '生成中' : '生成联系', node.busy)
    + '</div></div>';
  return '<div class="graph-node graph-node-relation graph-attr-relation graph-node-compact' + selectedClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';' + sizeStyle + '">'
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + '<div class="graph-node-full-content">' + body + '</div>'
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + _renderOutputPorts(node, [], state || _graphState())
    + '</div>';
}

// 中转节点（junction，2026-10-11）小卡渲染：迷你圆角方块＋中心圆点，无状态行、
// 无 resize 手柄、无内容区。固定一进一出两个端口（统一门在 graph.js 关掉加口），
// 多路汇入/扇出走单口多线。卡面极小是为了让线能穿过它而不喧宾夺主——它是走线
// 锚点不是内容节点。viewer 只读页同样渲染（纯静态 HTML，无编辑钩子）。
function _renderJunctionNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const body = '<div class="graph-junction-dot" title="中转节点：多路汇入扇出，内容直通下游"></div>';
  return '<div class="graph-node graph-node-junction graph-attr-junction graph-node-compact' + selectedClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';">'
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + '<div class="graph-junction-body">' + body + '</div>'
    + '</div>'
    + _renderOutputPorts(node, [], state || _graphState())
    + '</div>';
}

function _renderHumanNoteNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const statusText = (node.content || '').trim() ? '已填写' : '待填写';
  // T69：折叠卡不建内容子树，展开时整卡重建
  const body = node.minimized ? _minimizedBodyHtml() : ((node.content || node.formula)
    ? '<div class="graph-custom-node-render">' + escapeHtml(node.content || '')
      + (node.formula ? '<div class="graph-human-note-formula">' + escapeHtml(node.formula) + '</div>' : '')
      + '</div>'
    : '<div class="graph-custom-node-empty">双击编辑</div>');
  const customWidth = node.customWidth ? 'width:' + node.customWidth + 'px !important;min-width:' + node.customWidth + 'px !important;max-width:' + node.customWidth + 'px !important;' : '';
  const customHeight = node.customHeight
    ? 'min-height:' + node.customHeight + 'px !important;height:' + node.customHeight + 'px !important;'
    : '';
  const minimizedClass = node.minimized ? ' minimized' : '';
  const sizeStyle = node.minimized ? '' : customWidth + customHeight;
  return '<div class="graph-node graph-node-human-note graph-attr-human_note' + selectedClass + minimizedClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';' + sizeStyle + '">'
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + '<div class="graph-node-header">'
    + '<span class="graph-node-attribute" style="color:' + attr.color + ';border-color:' + attr.color + ';">我的理解</span>'
    + '<span class="graph-node-badge">人工</span>'
    // 三个按钮包一层：窄卡（260–340）里头部必然折行，整组一起折才不至于剩一个删除键孤零零挂在第二行
    + '<span class="graph-node-head-actions">'
    + _graphMinimizeToggleHtml(node)
    + '<button class="graph-node-edit-toggle" data-act="note-edit" data-node-id="' + escapeHtml(node.id) + '" title="编辑我的理解"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg></button>'
    + '<button class="graph-node-delete-toggle" data-act="custom-del" data-node-id="' + escapeHtml(node.id) + '" title="删除节点"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>'
    + '</span>'
    + '</div>'
    + '<div class="graph-node-label">' + escapeHtml(node.label || '我的理解') + '</div>'
    + '<div class="graph-node-sub">' + escapeHtml(statusText) + '</div>'
    + (body ? '<div class="graph-node-full-content">' + body + '</div>' : '')
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + _renderOutputPorts(node, [], state)
    + '</div>';
}

function _renderAiEvalNodeHtml(node, state) {
  const attr = _nodeAttribute(node);
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const targetLabel = node.target_label || node.label || '目标节点';
  const priorityMap = { high: '高优先级', medium: '中优先级', low: '低优先级' };
  const priorityLabel = priorityMap[node.priority] || '';
  const priorityHtml = priorityLabel
    ? '<span class="graph-ai-eval-priority priority-' + escapeHtml(node.priority || 'medium') + '">' + escapeHtml(priorityLabel) + '</span>'
    : '';
  const body = '<div class="graph-ai-eval-suggestion">' + escapeHtml(node.suggestion || node.content || '') + '</div>' + priorityHtml;
  const evalActions = '<button class="graph-ai-eval-accept" data-act="eval-accept" data-node-id="' + escapeHtml(node.id) + '" title="采纳这条建议">采纳</button>'
    + '<button class="graph-ai-eval-ignore" data-act="eval-ignore" data-node-id="' + escapeHtml(node.id) + '" title="忽略这条建议">忽略</button>';
  const customWidth = node.customWidth ? 'width:' + node.customWidth + 'px !important;min-width:' + node.customWidth + 'px !important;max-width:' + node.customWidth + 'px !important;' : '';
  const customHeight = node.customHeight
    ? 'min-height:' + node.customHeight + 'px !important;height:' + node.customHeight + 'px !important;'
    : '';
  const zigzag = '<svg class="graph-ai-eval-zigzag" width="100%" height="100%" aria-hidden="true">'
    + '<polygon class="graph-ai-eval-zigzag-shape" points="0 0"></polygon>'
    + '</svg>';
  return '<div class="graph-node graph-node-ai-eval graph-attr-ai_eval' + selectedClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + node.x + 'px,' + node.y + 'px);--node-attr:' + attr.color + ';' + customWidth + customHeight + '">'
    + zigzag
    + _renderInputPorts(node, state)
    + '<div class="graph-node-main">'
    + _customNodeHeaderHtml(node, attr, evalActions)
    + '<div class="graph-node-label">对「' + escapeHtml(targetLabel) + '」的建议</div>'
    + '<div class="graph-node-full-content">' + body + '</div>'
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + _renderOutputPorts(node, [], state || _graphState())
    + '</div>';
}

    // ====== 节点公式渲染记忆 ======
    // 全量重建（切会话/切回旧画布/撤销）会把每个节点 HTML 原样重建，然后 rAF 里对整图
    // 无条件跑 renderMath——切回看过的画布时，所有没变的节点都要重新铺一遍公式。
    // 按「节点 HTML 签名」缓存 KaTeX 铺完的 body 片段（_graphNodeHtmlSig 覆盖全部
    // HTML 相关输入：内容/标签/端口/尺寸/消息正文……内容一变键就变，天然失效，无需主动清）：
    // 命中直接铺定形 HTML（里面已无 $..$ 文本，后续整图 renderMath 对它是空扫描）；
    // 未命中走原路径并登记待回填，rAF 铺完公式后按签名回填缓存。
    // 三条硬边界：① body 含 <textarea / data-viz-id / <iframe 不缓存——用户可编辑态与
    // viz 槽位是有状态 DOM（viz 内容还在 _vizStore 里，会被 prune）；② KaTeX 未就绪
    // （window.renderMathInElement 缺失，app.js 先于 defer 厂商库执行的首帧）不缓存——
    // 防把未渲染中间态钉进缓存；③ 单条 >256KB 不缓存，LRU 上限 200 条防内存失控。
    const _NODE_BODY_CACHE_MAX = 200;
    const _nodeBodyKatexCache = new Map();
    let _katexPendingCaptures = []; // [{id, sig}] 本轮全量重建中「待回填」的节点
    function _nodeBodyKatexGet(sig) {
      if (!_nodeBodyKatexCache.has(sig)) return null;
      const v = _nodeBodyKatexCache.get(sig);
      _nodeBodyKatexCache.delete(sig);
      _nodeBodyKatexCache.set(sig, v); // Map 插入序即 LRU 序：命中挪到最新端
      return v;
    }
    function _nodeBodyKatexPut(sig, html) {
      if (!window.renderMathInElement || !html || html.length > 262144) return;
      if (/<textarea|data-viz-id|<iframe/i.test(html)) return;
      if (_nodeBodyKatexCache.has(sig)) _nodeBodyKatexCache.delete(sig);
      _nodeBodyKatexCache.set(sig, html);
      while (_nodeBodyKatexCache.size > _NODE_BODY_CACHE_MAX) {
        _nodeBodyKatexCache.delete(_nodeBodyKatexCache.keys().next().value);
      }
    }

    // ===== T69：KaTeX 可视性分档 + 折叠跳内容子树 =====
    // 实测（2026-10-01，32 节点简谐运动画布）：画布 36857 个 DOM 元素里 KaTeX
    // 公式标记占 33746（92%），恢复视口内外节点各 16 个；整图一次性铺公式是
    // 启动 1139ms 长任务的大头。两个动作：
    // ① 折叠节点 body 换占位符（CSS 本就 display:none，展开时整卡重建补水）；
    // ② 全量重建后只对视口内（±1200px 余量）节点铺公式，屏外节点留素文本，
    //    进视口再分批补铺——长任务从整图 1.1s 拆成每批几十 ms。
    function _minimizedBodyHtml() {
      return '<div class="graph-node-body-ph" data-body-ph="1"></div>';
    }

    // 对一批节点元素各自铺公式（renderMath 忽略 textarea/pre/code，卡内编辑态安全）。
    // 返回实际铺过的节点 id，供渲染记忆按签名回填缓存。
    function _graphKatexRenderNodes(nodeEls) {
      const rendered = [];
      for (const el of nodeEls) {
        if (typeof renderMath === 'function') renderMath(el);
        const id = el.dataset ? el.dataset.nodeId : el.getAttribute('data-node-id');
        if (id) rendered.push(id);
      }
      return rendered;
    }

    // 渲染记忆回填：只收本轮真正铺过公式的节点（屏外节点还是素文本，绝不能收——
    // 会把未渲染中间态钉进缓存）。签名与构建时不一致（内容已变）的照旧作废。
    function _graphKatexCaptureByIds(ids) {
      if (!_katexPendingCaptures.length || !ids || !ids.length) return;
      const want = new Set(ids);
      const caps = _katexPendingCaptures.filter(c => want.has(c.id));
      if (!caps.length) return;
      for (const c of caps) _katexPendingCaptures.splice(_katexPendingCaptures.indexOf(c), 1);
      const byIdLast = new Map();
      for (const c of caps) byIdLast.set(c.id, c);
      const messages = _getChatHistory();
      const state = _graphState();
      for (const c of byIdLast.values()) {
        const el = graphInner.querySelector('[data-node-id="' + c.id + '"] .graph-node-full-content');
        const n = graphView.nodeById[c.id];
        if (!el || !n) continue;
        if (_graphNodeHtmlSig(n, messages, state) !== c.sig) continue;
        _nodeBodyKatexPut(c.sig, el.innerHTML);
      }
    }

    let _katexIO = null;
    const KATEX_GATE_MARGIN = 1200; // px：平移/缩放「先铺后见」的余量

    function _graphKatexVisiblePass() {
      if (!graphInner) return;
      if (typeof renderMath !== 'function') return;
      const vh = window.innerHeight || 800;
      const vw = window.innerWidth || 1200;
      const nodeEls = Array.from(graphInner.querySelectorAll('.graph-node'));
      const deferred = [];
      const renderedNow = [];
      for (const el of nodeEls) {
        const r = el.getBoundingClientRect();
        const vis = r.bottom > -KATEX_GATE_MARGIN && r.top < vh + KATEX_GATE_MARGIN
          && r.right > -KATEX_GATE_MARGIN && r.left < vw + KATEX_GATE_MARGIN;
        if (vis) renderedNow.push(el);
        else deferred.push(el);
      }
      _graphKatexCaptureByIds(_graphKatexRenderNodes(renderedNow));
      if (!deferred.length) return;
      if (!('IntersectionObserver' in window)) {
        _graphKatexCaptureByIds(_graphKatexRenderNodes(deferred));
        return;
      }
      if (_katexIO) _katexIO.disconnect();
      let queue = [];
      let flushTimer = 0;
      // 一帧最多铺 3 个节点：IO 一次回调会把所有新入视口节点全塞进来，
      // 不限流的话一次缩放又把长任务堆回几百 ms（实测 963ms）
      const flush = () => {
        flushTimer = 0;
        if (!queue.length) return;
        const batch = queue.splice(0, 3);
        _graphKatexCaptureByIds(_graphKatexRenderNodes(batch));
        _measureNodes();
        _updateNodeTransforms();
        _redrawEdges();
        if (queue.length) flushTimer = requestAnimationFrame(flush);
      };
      _katexIO = new IntersectionObserver(entries => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          _katexIO.unobserve(e.target);
          if (e.target.isConnected) queue.push(e.target);
        }
        if (queue.length && !flushTimer) flushTimer = requestAnimationFrame(flush);
      }, { root: null, rootMargin: KATEX_GATE_MARGIN + 'px 0px', threshold: 0 });
      deferred.forEach(el => _katexIO.observe(el));
    }

    // 派生追问节点的专用渲染器已退役（2026-10-03 用户拍板）：sq 节点改走 customNodes +
    // module 渲染路径，与手建的「苏格拉底追问」节点完全同款同链路。

function _renderNodeHtml(node, messages, state) {
  if (node.kind === 'blank') return _renderBlankNodeHtml(node, state);
  if (node.kind === 'draft') return _renderDraftNodeHtml(node);
  if (node.kind === 'source') return _renderSourceNodeHtml(node, state);
  if (node.kind === 'relation') return _renderRelationNodeHtml(node, state);
  if (node.kind === 'junction') return _renderJunctionNodeHtml(node, state);
  if (node.kind === 'human_note') return _renderHumanNoteNodeHtml(node, state);
  if (node.kind === 'ai_eval') return _renderAiEvalNodeHtml(node, state);
  const message = messages[node.messageIndex];
  const _safeToken = v => String(v || '').replace(/[^A-Za-z0-9_-]/g, '');
  const _safeNum = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const baseClass = 'graph-node graph-node-' + _safeToken(node.kind);
  const attr = _nodeAttribute(node);
  const attrClass = ' graph-attr-' + _safeToken(attr.key);
  const modClass = node.moduleKey ? ' graph-node-module graph-module-' + _safeToken(node.moduleKey) : '';
  const rootClass = node.isRoot ? ' graph-node-root' : '';
  const branchClass = node.isBranch ? ' graph-node-branch' : '';
  const selectedClass = graphView.selectedNodeIds.has(node.id) ? ' selected' : '';
  const dimmedClass = node.hidden ? ' dimmed' : '';
  const minimizedClass = node.minimized ? ' minimized' : '';
  const resizedClass = node.customHeight ? ' resized' : '';
  const cw = _safeNum(node.customWidth);
  const ch = _safeNum(node.customHeight);
  const customWidth = cw > 0 ? 'width:' + cw + 'px !important;min-width:' + cw + 'px !important;max-width:' + cw + 'px !important;' : '';
  const customHeight = ch > 0
    ? 'min-height:' + ch + 'px !important;height:' + ch + 'px !important;'
    : '';
  const badge = node.isRoot ? '核心问题' : (node.isBranch ? '延伸追问' : (node.kind === 'answer' ? (node.manual ? '我的回答' : (node.socraticMeta ? '苏格拉底反馈' : '问题分析')) : ''));
  const badgeHtml = badge ? '<span class="graph-node-badge">' + escapeHtml(badge) + '</span>' : '';
  // 未读角标（T265）：模块正文已生成但从未被点开过（全屏/新窗口/人工编辑都没走过，
  // 见 _markModuleOpened）。生成中（busy）不挂；手建模块的内容是用户自己写的，不挂。
  const openedModulesMap = ((state || _graphState()).openedModules) || {};
  const unreadHtml = (node.kind === 'module' && !node.manual && !node.busy
      && (node.content || '').trim() && !openedModulesMap[node.id])
    ? '<span class="graph-node-badge graph-node-unread" title="这个深入模块还没打开过，点右上角全屏按钮可细读">未读</span>'
    : '';
  const label = node.recipeId && node.recipe && node.recipe.name
    ? node.recipe.name
    : node.kind === 'module'
    ? ((GRAPH_MODULE_META[node.moduleKey] || {}).label || node.moduleKey)
    : node.kind === 'hub'
      ? '汇聚'
      : node.kind === 'summary'
        ? 'AI 总结'
        : node.kind === 'note'
          ? '我的总结'
          : node.kind === 'direct'
            ? '直接回答'
            : (node.kind === 'answer' && node.messageIndex < 0
            ? (node.manual ? '我的回答' : (node.socraticMeta ? '苏格拉底反馈' : '问题分析'))
            : (node.label || _nodeContent(message, node)));
  const hasCustomContent = !!((node.content || '').trim() || (node.kind === 'answer' && !node.manual && (node.analysis || '').trim()));
  // T69：折叠卡不建内容子树（CSS 本就 display:none），展开时整卡重建补水
  const skipBody = !!node.minimized;
  const customFill = !skipBody && node.messageIndex < 0 && node.manual && !hasCustomContent
    ? '<textarea class="graph-custom-node-content" rows="5" data-act="content-edit" data-node-id="' + escapeHtml(node.id) + '">' + escapeHtml(_nodeContent(message, node)) + '</textarea>'
    : '';
  const customBody = skipBody ? '' : (node.messageIndex < 0
    ? (customFill
        || ((node.kind === 'module' || node.kind === 'summary' || node.kind === 'direct')
          ? (hasCustomContent
              ? '<div class="graph-custom-node-render">' + _renderCustomNodeContentHtml(node) + '</div>'
              : (node.busy || node.status === 'running'
                  ? '<div class="graph-custom-node-render"></div>'
                  : '<div class="graph-custom-node-empty">等待生成</div>'))
          : (node.kind === 'answer' && !node.manual
              ? (hasCustomContent
                  ? '<div class="graph-custom-node-render">' + _renderCustomNodeContentHtml(node) + '</div>'
                  : (node.busy || node.status === 'running'
                      ? '<div class="graph-custom-node-render"></div>'
                      : '<div class="graph-custom-node-empty">等待分析</div>'))
              : ((node.kind === 'answer' || node.kind === 'note') && node.manual
              ? (hasCustomContent
                  ? '<div class="graph-custom-node-render">' + _renderCustomNodeContentHtml(node) + '</div>'
                  : '')
              : ''))))
    : '');
  let body = skipBody ? '' : (node.kind === 'module'
    ? (customBody || (typeof renderMarkdown === 'function' ? renderMarkdown(_nodeContent(message, node), { parentId: String(message.timestamp || ''), sourceModule: node.moduleKey }) : escapeHtml(_nodeContent(message, node))))
    : ((node.kind === 'answer' || node.kind === 'summary' || node.kind === 'note' || node.kind === 'direct') ? customBody : ''));
  // answer 展开：正文区换完整渲染管线（renderMarkdown 剥 socratic_meta、转公式定界）
  const expandable = _graphAnswerExpandable(node, message);
  const expanded = expandable && !!(((state || _graphState()).expandedAnswers || {})[node.id]);
  if (expanded && !skipBody) {
    const raw = _graphAnswerExpandRaw(node, message);
    body = (typeof renderMarkdown === 'function')
      ? renderMarkdown(raw, { parentId: String((message && message.timestamp) || ''), sourceModule: node.moduleKey })
      : escapeHtml(raw);
  }
  // 渲染记忆：命中直接铺上次定形的 body；未命中登记待回填（textarea/viz 有状态不登记）
  if (body) {
    const _bodySig = _graphNodeHtmlSig(node, messages, state);
    const _cachedBody = _nodeBodyKatexGet(_bodySig);
    if (_cachedBody != null) body = _cachedBody;
    else if (!/<textarea|data-viz-id|<iframe/i.test(body)) _katexPendingCaptures.push({ id: node.id, sig: _bodySig });
  }
  const sub = _nodeSub(node);
  const subHtml = sub ? '<span class="graph-node-sub">' + escapeHtml(sub) + '</span>' : '';
  // 技能计划标签（2026-11-16）：分析卡专用，没计划返回空串——不占位、不留白
  const skillChipHtml = skipBody ? '' : _graphSkillPlanChipHtml(node);
  const statusHtml = _customNodeStatusHtml(node);
  const minimizeToggle = _graphMinimizeToggleHtml(node);
  const fsBtnsHtml = typeof _nodeFsTogglesHtml === 'function' ? _nodeFsTogglesHtml(node, message) : '';
  // 笔记本编辑（custom-edit）：总结三兄弟＋我的回答＋问题节点（2026-12-12）。
  // user 只在手建卡（messageIndex < 0）挂：消息派生根/追问卡的正文在消息里，
  // 改起来走全屏渲染态编辑（写 Φ 覆盖），不该进「写 node.content」的笔记本弹层。
  const notebookEditable = !!((node.kind === 'summary' || node.kind === 'note' || node.kind === 'direct'
    || (node.kind === 'answer' && node.manual) || node.kind === 'user') && !(node.messageIndex >= 0));
  const editBtn = node.kind === 'module'
    ? '<button class="graph-node-edit-toggle" data-act="mod-edit" data-node-id="' + escapeHtml(node.id) + '" title="人工编辑模块"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg></button>'
    : (notebookEditable
      ? '<button class="graph-node-edit-toggle" data-act="custom-edit" data-node-id="' + escapeHtml(node.id) + '" title="' + (node.kind === 'user' ? '编辑问题' : '编辑内容（笔记本模式：左侧看上游原文）') + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg></button>'
      : '');
  // 516：删除入口按节点来源二分——手工卡走 deleteCustomNode，消息派生卡走 graphModuleAction('delete')
  const deleteAct = node.messageIndex < 0 ? 'custom-del' : 'node-delete';
  const deleteBtn = node.isRoot ? '' : '<button class="graph-node-delete-toggle" data-act="' + deleteAct + '" data-node-id="' + escapeHtml(node.id) + '" title="删除节点"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg></button>';
  const quickConnectBtn = node.kind === 'hub'
    ? '<button class="graph-hub-connect-btn" data-act="hub-connect" data-node-id="' + escapeHtml(node.id) + '" title="一键接入选中节点输出"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"></path><path d="M9 8V2"></path><path d="M15 8V2"></path><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"></path></svg></button>'
    : '';
  const sizeStyle = node.minimized ? '' : customWidth + customHeight;
  const pendingClass = _graphNodePending(node) ? ' graph-node-pending' : '';
  const graphState = state || _graphState();
  const inputHtml = _renderInputPorts(node, graphState);
  const outputHtml = _renderOutputPorts(node, messages, graphState);
  const labelHtml = (node.kind === 'user' && node.messageIndex < 0)
    ? '<textarea class="graph-custom-question-input" rows="2" placeholder="输入问题..." data-act="content-edit" data-node-id="' + escapeHtml(node.id) + '">' + escapeHtml(label) + '</textarea>'
    : (expanded ? '' : '<div class="graph-node-label">' + escapeHtml(node.kind === 'answer' && typeof _graphFormulaDelimit === 'function' ? _graphFormulaDelimit(label) : label) + '</div>');
  const safeColor = escapeHtml(attr.color);
  return '<div class="' + baseClass + modClass + attrClass + rootClass + branchClass + selectedClass + dimmedClass + minimizedClass + resizedClass + pendingClass + '" data-node-id="' + escapeHtml(node.id) + '" style="transform:translate(' + _safeNum(node.x) + 'px,' + _safeNum(node.y) + 'px);--node-attr:' + safeColor + ';' + sizeStyle + '">'
    + inputHtml
    + '<div class="graph-node-main">'
    + '<div class="graph-node-header"><span class="graph-node-attribute" style="color:' + safeColor + ';border-color:' + safeColor + ';">' + escapeHtml(attr.label) + '</span>' + badgeHtml + unreadHtml + subHtml + statusHtml + minimizeToggle + editBtn + fsBtnsHtml + quickConnectBtn + deleteBtn + '</div>'
    + labelHtml
    + (skipBody ? _minimizedBodyHtml() : (body ? '<div class="graph-node-full-content">' + body + '</div>' : ''))
    + skillChipHtml
    + (expandable && !skipBody ? '<div class="graph-node-actions"><button class="graph-answer-expand-btn" data-act="act-expand" data-node-id="' + escapeHtml(node.id) + '" title="' + (expanded ? '收起，回到预览' : '查看完整内容') + '">' + (expanded ? '收起 ▴' : '展开全文 ▾') + '</button></div>' : '')
    + _nodeActions(node)
    + '<span class="graph-resize-handle" title="调整尺寸"></span>'
    + '</div>'
    + outputHtml
    + '</div>';
}

// ===== T376：屏外卡免布局（content-visibility 按视口分片）=====
// 全量重建一次性铺开 80+ 张内容卡是首屏布局的头号成本（2026-10-23 实测
// LayoutDuration 0.39s / 87 卡）。content-visibility:auto 让浏览器只布局与
// 视口相交的卡，屏外的以 contain-intrinsic-size 占位——占位尺寸取 graph
// state 里持久化过的 sizes（_savePositions 测量后存盘），量出来的 w/h 与
// 真卡一致，边路由/分组包含/自动排版都不吃假值；卡滚进视口时浏览器自行
// 补布局，T69 的 KaTeX 视口分档 flush（每批 3 卡）已经在补铺后重测重画。
// 两个例外：ai_eval 卡的锯齿描边故意外扩 6px（paint 包含常开会被裁）；
// minimized 卡本就不建内容子树，无需再挂。无持久化尺寸的新卡不挂——
// 占位与真身不符反而污染测量，宁可贵一点。
// T393（2026-10-27）：contain-intrinsic-size 填的是**内容盒**，实际占位盒还要加
// padding+border（.graph-node 是 16px 20px+1px，宽 +42/高 +34），所以量到的占位
// 与持久化尺寸并不相等——不能拿 sizes 直接比。挂完样式后当场量一次 offsetWidth/
// offsetHeight（布局盒、不受缩放变换影响）记在元素上，_measureNodes 靠它认出
// 「这卡还没排真身」。这一次强制布局与首帧 rAF 里 _measureNodes 本来要付的是同
// 一笔账（c-v 已把屏外卡跳掉），只是提前到插完 HTML 这一刻。元素必须是刚插入的
// 新节点：此刻浏览器还没判过 c-v 相关性，量到的一定是占位盒；若将来在已渲染的
// DOM 上复用本函数，可见卡会把真身记成占位，别再找第二处调用。
//
// T452（2026-11-25）补盲区：流式补丁（_patchGraphStreaming）新增的卡原先一条都不挂
// c-v，因为那条路径不走全量重建。现在拆成「挑人（_nodeLazyLayoutPairs）＋挂载
// （_mountNodeLazyLayout）」两步，全量重建与流式补丁共用同一份口径（两例外、必须有
// 持久化尺寸），补丁只把**本轮刚插进去**的元素交给挂载原语——已在 DOM 里的元素一个
// 都不碰（红线：二次挂载＝真身记成占位，见上段）。全新流式卡的 sizes 此刻还是空的，
// 自然落空（首帧才测量），等生成结束那次全量重建再挂。
function _nodeLazyLayoutPairs(nodes, elById, sizes) {
  const pairs = [];
  if (!nodes || !elById) return pairs;
  const book = sizes || {};
  for (const node of nodes) {
    // 两个例外不动：ai_eval 的锯齿描边外扩 6px（paint 包含会裁）、minimized 无内容子树
    if (node.kind === 'ai_eval' || node.minimized) continue;
    const s = book[String(node.id)];
    // 无持久化尺寸不挂：占位与真身不符反而污染 _measureNodes
    if (!s || !(s.w > 0) || !(s.h > 0)) continue;
    const el = elById.get(String(node.id));
    if (!el) continue;
    pairs.push({ el: el, size: s });
  }
  return pairs;
}

// 浏览器支持 c-v 才走后面所有分支（查看器/旧内核同一口径，别各写一份判据）
function _nodeLazyLayoutSupported() {
  return typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('content-visibility', 'auto');
}

// 挂载原语：只认**刚插入、还没进过布局**的元素（见上段红线）。样式挂完当场量一次
// 占位盒记在元素上，_measureNodes 靠它认出「这卡还没排真身」（T393）。
function _mountNodeLazyLayout(pairs) {
  if (!pairs || !pairs.length) return;
  if (!_nodeLazyLayoutSupported()) return;
  for (const pair of pairs) {
    pair.el.style.contentVisibility = 'auto';
    pair.el.style.containIntrinsicSize = 'auto ' + Math.round(pair.size.w) + 'px auto ' + Math.round(pair.size.h) + 'px';
  }
  // 面板隐藏（display:none）时布局宽为 0，量不到占位盒——不记标记，_measureNodes
  // 退回旧口径（此时它量到的也是 0，与本改动无关）。
  if (!graphInner || !graphInner.offsetWidth) return;
  for (const pair of pairs) {
    const w = pair.el.offsetWidth;
    const h = pair.el.offsetHeight;
    if (w > 0 && h > 0) pair.el.__cvPlaceholder = { w: w, h: h };
  }
}

function _applyNodeLazyLayout(state) {
  if (!graphInner || !_nodeLazyLayoutSupported()) return;
  const sizes = ((state && state.sizes) || (_graphState() || {}).sizes) || {};
  const elById = new Map();
  graphInner.querySelectorAll('.graph-node[data-node-id]').forEach(el => {
    elById.set(el.dataset.nodeId, el);
  });
  _mountNodeLazyLayout(_nodeLazyLayoutPairs(graphView.nodes, elById, sizes));
}

function _measureNodes() {
  if (!graphInner) return;
  // 一次 querySelectorAll 建 id->元素映射：旧实现对每个节点各做一次全子树
  // querySelector（O(n²) 次子树扫描）。同时读写分离——矩形读取（触发布局）全部
// 先做完，zigzag 等写操作挪到后面，不再每节点交替「写样式→读矩形」强制重排。
  const elById = new Map();
  graphInner.querySelectorAll('.graph-node[data-node-id]').forEach(el => {
    elById.set(el.dataset.nodeId, el);
  });
  const zigzagNodes = [];
  const composite = _graphCompositeScale();
  // 2026-11-25 占位判据补「整盒在画布视口外」前提：__cvPlaceholder 是插入瞬间量的，
  // 卡在视口内时浏览器当场排了真身，戳里记的其实就是真身盒——此后每次真读数都等于戳、
  // 被当占位扔掉，陈旧 sizes 永不自愈（viz 卡等待壳 234 → 真身 594 实踩，复现见
  // verify_viz_node_stale_size.mjs：整理按 234 排，594 真身盖住下面的卡）。
  // 真占位只发生在屏外卡（c-v 跳过 contents，读数=占位盒）；视口内的卡一律收实测。
  // 卡自身的盒读数不会解开跳过（contents 不排版），可以安全比较；别改读子元素盒——
  // 几何查询会把跳过的内容强迫排版，探出假「已排版」。画布盒每批量一次即可。
  const canvasRect = (typeof graphCanvas !== 'undefined' && graphCanvas && graphCanvas.getBoundingClientRect)
    ? graphCanvas.getBoundingClientRect()
    : null;
  graphView.nodes.forEach(node => {
    const el = elById.get(String(node.id));
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = r.width / composite;
    const h = r.height / composite;
    // T393：content-visibility 跳过的卡报的是占位盒（不是真身，见 _applyNodeLazyLayout），
    // 与占位读数吻合且卡整盒在画布视口外才跳过——保留 _buildGraphData 从持久化 sizes
    // 垫的初值，等卡进视口由 ResizeObserver 补测真身。若不挡，_savePositions 会把占位
    // 再次存进 sizes，形成「存盘值→下次占位→再存回」的自我强化（自动排版间距与分组
    // 边界跟着偏）。视口内的卡读数==戳时戳里记的就是真身（见上），必须收下。
    const ph = el.__cvPlaceholder;
    if (ph && Math.abs(w - ph.w) <= 1 && Math.abs(h - ph.h) <= 1
      && canvasRect && canvasRect.width > 0 && canvasRect.height > 0
      && (r.right <= canvasRect.left || r.left >= canvasRect.right
        || r.bottom <= canvasRect.top || r.top >= canvasRect.bottom)) return;
    const prevW = Number(node.w) || 0;
    const prevH = Number(node.h) || 0;
    node.w = w;
    node.h = h;
    if (node.kind === 'ai_eval') zigzagNodes.push(node);
    // 实体落座的「先落座」名单（2026-11-24）：量过真身之后尺寸又变了的才是「刚长高/
    // 变宽」——它原地不动，被它压到的邻居让位。首测（0→真身，从没量过的新节点）不算：
    // 新卡给老卡让位，不反过来。
    if (prevW > 0 && prevH > 0 && (Math.abs(w - prevW) > 0.5 || Math.abs(h - prevH) > 0.5)) {
      if (typeof _noteGraphNodeResized === 'function') _noteGraphNodeResized(node.id);
    }
  });
  for (const node of zigzagNodes) _updateAiEvalZigzag(node);
  _syncGroupMembersByContainment();
}

// ===== 卡的真身尺寸后到，边得跟着重锚（T394，2026-10-24 用户报「连线在卡外悬空」）=====
// 边端点由 _portAnchor 现读端口 getBoundingClientRect 得到，而这些读数在**画线那一刻**
// 可能还是假的：T376 给屏外卡挂 content-visibility:auto，被跳过的卡只按持久化 sizes
// 报占位尺寸（本图实测 sizes 215px 的卡真身 151px，965px 的真身 1062px）；随后用户
// 平移/放大把卡带到眼前，浏览器补排真身，端口跟着上下移动——但 SVG 里那条线没人重画，
// 端头就停在离端口几十上百像素的空中。2026-10-24 实测该图 28/37 条边错位（最大 150.7px，
// x 不动、y 整条平移——端口列 justify-content:center，卡高一变全列一起挪），
// 逐条 re-measure+redraw 后立刻归零；KaTeX 铺开、图片到位、端口增删同理。
// 用 ResizeObserver 兜住「卡真的换了尺寸」这一刻：合并到一帧，只重扫受影响的节点，
// 走 _refreshEdgeGeometry 增量改 d，不重建整层 SVG（重建会连带丢 marker 与拖拽预览）。
// 观察是增量的（WeakSet 记已挂过的元素）：流式补丁每来一帧都会进这里，全量 disconnect
// + observe 会让每帧都触发一轮「首回调→重扫全图」，白白翻倍流式成本。
let _nodeGeomRO = null;
const _nodeGeomSeen = new WeakSet();
let _nodeGeomPending = new Set();
let _nodeGeomRaf = 0;

function _scheduleEdgeResync() {
  if (_nodeGeomRaf) return;
  _nodeGeomRaf = requestAnimationFrame(() => {
    _nodeGeomRaf = 0;
    const ids = Array.from(_nodeGeomPending);
    _nodeGeomPending.clear();
    if (!ids.length || !graphInner) return;
    _measureNodes();
    // 卡真身尺寸到位（KaTeX/图片等）也可能改变最宽节点：列宽跟着重算。
    if (typeof _realignGraphColumns === 'function') _realignGraphColumns({ silentUpdate: true, silentEdges: true });
    // 实体落座（2026-11-24）：刚变尺寸的卡先落座（原地不动），被它压到的邻居让位——
    // 卡长高不再盖住下面的卡。正在拖着的卡拿在手里，不挡路也不被推。
    let pushed = [];
    if (typeof _resolveGraphNodeOverlaps === 'function') {
      const grown = _takeGraphResizedNodeIds();
      pushed = _resolveGraphNodeOverlaps({ prior: grown, grown, skip: _graphNodesInGesture() });
    }
    _updateNodeTransforms();
    if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    const keys = _edgesTouchingNodeIds(pushed.length ? ids.concat(pushed) : ids);
    if (!keys.length || !_refreshEdgeGeometry(keys)) _redrawEdges();
  });
}

// 卡的 DOM 会被全量重建（renderGraphCanvas）、流式补丁（_patchGraphStreaming）与单卡
// 重渲（_refreshWorkflowNodeUi）换掉，所以这三处跑完 _redrawEdges 都要调一次——新元素
// 没被观察过就挂上，旧元素随 DOM 一起走（WeakSet 不挡回收）。
// 新目标的首个回调＝「此刻的真实尺寸」这一事实本身，正好用来兜首帧画线时的占位尺寸。
function _observeNodeGeometry() {
  if (typeof ResizeObserver === 'undefined' || !graphInner) return;
  if (!_nodeGeomRO) {
    _nodeGeomRO = new ResizeObserver(entries => {
      for (const entry of entries) {
        const id = entry.target && entry.target.dataset ? entry.target.dataset.nodeId : '';
        if (id) _nodeGeomPending.add(id);
      }
      if (_nodeGeomPending.size) _scheduleEdgeResync();
    });
  }
  graphInner.querySelectorAll('.graph-node[data-node-id]').forEach(el => {
    if (_nodeGeomSeen.has(el)) return;
    _nodeGeomSeen.add(el);
    _nodeGeomRO.observe(el);
  });
}

function _aiEvalZigzagPoints(w, h) {
  const step = 7;
  const depth = 6;
  const points = [];
  function edge(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const ux = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
    const uy = dy > 0 ? 1 : (dy < 0 ? -1 : 0);
    const ox = uy;
    const oy = -ux;
    const length = Math.abs(dx) + Math.abs(dy);
    let t = 0;
    points.push([x1, y1]);
    while (t < length) {
      const t1 = Math.min(t + step / 2, length);
      const t2 = Math.min(t + step, length);
      points.push([Math.round(x1 + ux * t1 + ox * depth), Math.round(y1 + uy * t1 + oy * depth)]);
      if (t2 > t1) points.push([x1 + ux * t2, y1 + uy * t2]);
      t = t2;
    }
  }
  edge(0, 0, w, 0);
  edge(w, 0, w, h);
  edge(w, h, 0, h);
  edge(0, h, 0, 0);
  return points.map(point => point.join(',')).join(' ');
}

function _updateAiEvalZigzag(node) {
  if (!node || !graphInner) return;
  const shape = graphInner.querySelector('[data-node-id="' + node.id + '"] .graph-ai-eval-zigzag-shape');
  if (!shape) return;
  shape.setAttribute('points', _aiEvalZigzagPoints(node.w || 260, node.h || 140));
}

// ===== 拖拽流畅度：元素缓存与快速几何更新 =====
// 缓存按 graphInner 实例失效：全量重建（graphCanvas.innerHTML=''）会换掉
// graphInner，WeakMap 自动换新表；层内局部重建（_redrawEdges）只清 edges 表。
const _graphElCacheByInner = new WeakMap();

function _graphElCache() {
  if (!graphInner) return null;
  let cache = _graphElCacheByInner.get(graphInner);
  if (!cache) {
    cache = { nodes: new Map(), ports: new Map(), edges: new Map() };
    _graphElCacheByInner.set(graphInner, cache);
  }
  return cache;
}

function _graphNodeEl(id) {
  if (!graphInner) return null;
  const cache = _graphElCache();
  let el = cache.nodes.get(id);
  if (el && el.isConnected) return el;
  el = graphInner.querySelector('[data-node-id="' + id + '"]');
  if (el) cache.nodes.set(id, el); else cache.nodes.delete(id);
  return el || null;
}

function _graphPortEl(nodeId, portId) {
  if (!graphInner) return null;
  const cache = _graphElCache();
  const key = nodeId + ':' + portId;
  let el = cache.ports.get(key);
  if (el && el.isConnected) return el;
  el = graphInner.querySelector('[data-node-id="' + nodeId + '"][data-port-id="' + portId + '"]');
  if (el) cache.ports.set(key, el); else cache.ports.delete(key);
  return el || null;
}

function _updateNodeTransforms(onlyIds) {
  if (!graphInner) return [];
  // onlyIds：拖拽时只写被拖节点的 transform（省掉全量 querySelector+写）；
  // 不传保持旧行为全量刷新（renderGraphCanvas、撤销等路径用）。
  const ids = (onlyIds && onlyIds.length) ? onlyIds : null;
  const list = ids || graphView.nodes.map(node => node.id);
  // 返回「transform 真的变了」的节点 id（2026-10-16）：流式同步只拿它去刷新相连的边，
  // 不再整层重建 SVG。写同一个字符串不算变（浏览器序列化一致）——绝大多数节点每拍都白写一次。
  const moved = [];
  for (const id of list) {
    const node = graphView.nodeById[id];
    const el = _graphNodeEl(id);
    if (!node || !el) continue;
    const next = 'translate(' + (node.x - (node.w || 0) / 2) + 'px, ' + (node.y - (node.h || 0) / 2) + 'px)';
    if (el.style.transform === next) continue;
    el.style.transform = next;
    moved.push(id);
  }
  return moved;
}

// 复合缩放：graphInner 自身 scale(zoom) 之外还有祖先变换——大陆下钻转场把
// scale(.5→1) 挂在 .graph-canvas 上（is-continent-retreat），切会话排进的 rAF
// 恰好落进转场窗口，按 zoom 单独反解不感知祖先缩放，会把节点尺寸与边线端点
// 按半距算死进本地坐标（T298：下钻后边线整体悬空，拖节点触发重测重画才愈）。
// offsetWidth 是布局宽（不受任何变换影响），与 getBoundingClientRect().width
// 之比即真实屏幕复合缩放，对一切祖先变换免疫；取不到（display:none 等）退回 zoom。
// T380：帧级缓存——同帧多次调用共享一次 offsetWidth+gBCR 布局读（_portAnchor 在
// _refreshEdgeGeometry 里每条边调两次，82 节点会话一拍就是上百次重复读）。以 zoom 作键：
// _applyGraphTransform 写完 transform 才落 graphView.zoom，同帧内 zoom 变了立刻重测；
// rAF 到点整帧失效——大陆下钻/回退转场是 .graph-canvas 上的 CSS transition 逐帧插值，
// 跨帧重测正是 T298 修复要的「感知祖先缩放」，同帧内祖先变换恒定可安全复用。
const _graphCompositeScaleCache = { valid: false, zoom: 0, value: 1 };
let _graphCompositeScaleRafPending = false;
function _graphCompositeScale(innerRect) {
  const zoom = graphView.zoom || 1;
  if (!graphInner) return zoom;
  const cache = _graphCompositeScaleCache;
  if (!cache.valid || cache.zoom !== zoom) {
    const layoutW = graphInner.offsetWidth;
    if (!layoutW) return zoom; // display:none 等取不到布局宽：不落缓存，退回 zoom
    const rectW = (innerRect || graphInner.getBoundingClientRect()).width;
    const ratio = rectW / layoutW;
    cache.zoom = zoom;
    cache.value = Number.isFinite(ratio) && ratio > 0 ? ratio : zoom;
    cache.valid = true;
    if (!_graphCompositeScaleRafPending) {
      _graphCompositeScaleRafPending = true;
      requestAnimationFrame(() => { _graphCompositeScaleRafPending = false; cache.valid = false; });
    }
  }
  return cache.value;
}

function _clientToGraphLocal(clientX, clientY) {
  if (!graphInner) return { x: 0, y: 0 };
  const rect = graphInner.getBoundingClientRect();
  const zoom = _graphCompositeScale(rect);
  return {
    x: (clientX - rect.left) / zoom,
    y: (clientY - rect.top) / zoom,
  };
}

function _portAnchor(node, portEl, isOutput, innerRect) {
  if (portEl && graphInner) {
    const rect = portEl.getBoundingClientRect();
    // innerRect 由调用方一次读取传入（一帧一次布局读），不再每条边重复读
    const box = innerRect || graphInner.getBoundingClientRect();
    const zoom = _graphCompositeScale(box);
    return {
      x: (rect.left + rect.width / 2 - box.left) / zoom,
      y: (rect.top + rect.height / 2 - box.top) / zoom,
    };
  }
  const halfW = (node.w || 120) / 2;
  return {
    x: node.x + (isOutput ? halfW : -halfW),
    y: node.y,
  };
}

// 边路径 d 属性的唯一拼装（全量重建与拖拽快速路径共用，保证形状一致）
function _edgePathD(p1, p2, cp) {
  return 'M' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1)
    + ' C' + cp.c1x.toFixed(1) + ' ' + cp.c1y.toFixed(1)
    + ', ' + cp.c2x.toFixed(1) + ' ' + cp.c2y.toFixed(1)
    + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
}

function _linkDragPathHtml(innerRect) {
  const drag = graphView.linkDrag;
  if (!drag || drag.currentX == null) return '';
  const sourceNode = graphView.nodeById[drag.nodeId];
  if (!sourceNode) return '';
  const sourceEl = _graphPortEl(drag.nodeId, drag.portId);
  const p1 = _portAnchor(sourceNode, sourceEl, drag.mode !== 'input', innerRect);
  const p2 = { x: drag.currentX, y: drag.currentY };
  const offset = Math.max(50, Math.min(180, Math.abs(p2.x - p1.x) * 0.45));
  const d = 'M' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1)
    + ' C' + (p1.x + offset).toFixed(1) + ' ' + p1.y.toFixed(1)
    + ', ' + (p2.x - offset).toFixed(1) + ' ' + p2.y.toFixed(1)
    + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
  return '<path d="' + d + '" class="graph-edge graph-link-drag"></path>';
}

// 联系线控制点求解：优先用户自定义 curve（相对端点的偏移），否则默认横向贝塞尔
function _linkEdgeControlPoints(p1, p2, edge) {
  const curve = edge && edge.curve;
  if (curve && curve.shape === 'straight') {
    return {
      c1x: p1.x + (p2.x - p1.x) / 3,
      c1y: p1.y + (p2.y - p1.y) / 3,
      c2x: p1.x + (p2.x - p1.x) * 2 / 3,
      c2y: p1.y + (p2.y - p1.y) * 2 / 3,
    };
  }
  if (curve && Number.isFinite(curve.dx1) && Number.isFinite(curve.dy1)
    && Number.isFinite(curve.dx2) && Number.isFinite(curve.dy2)) {
    return {
      c1x: p1.x + curve.dx1,
      c1y: p1.y + curve.dy1,
      c2x: p2.x + curve.dx2,
      c2y: p2.y + curve.dy2,
    };
  }
  const o = Math.max(50, Math.min(180, Math.abs(p2.x - p1.x) * 0.45));
  return { c1x: p1.x + o, c1y: p1.y, c2x: p2.x - o, c2y: p2.y };
}

function _linkDefaultCurveOffsets(p1, p2) {
  const o = Math.max(50, Math.min(180, Math.abs(p2.x - p1.x) * 0.45));
  return { dx1: o, dy1: 0, dx2: -o, dy2: 0 };
}

function _redrawEdges() {
  if (!graphEdgeLayer) return;
  // 布局读一次（graphInner 的 rect），整批边共用——不再每条边读两次
  const innerRect = graphInner ? graphInner.getBoundingClientRect() : null;
  const defs = '<defs><marker id="graph-link-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="graph-edge-link-arrow"></path></marker></defs>';
  const html = graphView.edges.map(edge => {
    const a = graphView.nodeById[edge.from];
    const b = graphView.nodeById[edge.to];
    if (!a || !b) return '';
    const sourceEl = _graphPortEl(edge.from, edge.fromPort);
    const targetEl = _graphPortEl(edge.to, edge.toPort);
    const p1 = _portAnchor(a, sourceEl, true, innerRect);
    const p2 = _portAnchor(b, targetEl, false, innerRect);
    const cp = _linkEdgeControlPoints(p1, p2, edge);
    const d = _edgePathD(p1, p2, cp);
    const isLink = !!edge.link;
    const cls = 'graph-edge' + (edge.custom ? ' graph-edge-custom' : '') + (isLink ? ' graph-edge-link' : '')
      + (isLink && graphView.edgeCurveEditKey === _edgeKey(edge) ? ' graph-edge-editing' : '');
    const arrow = isLink ? String(edge.arrow || 'right') : '';
    let markerStart = '';
    let markerEnd = '';
    if (isLink) {
      if (arrow === 'left' || arrow === 'both') markerStart = ' marker-start="url(#graph-link-arrow)"';
      if (arrow === 'right' || arrow === 'both') markerEnd = ' marker-end="url(#graph-link-arrow)"';
    }
    // 联系线的宽透明命中路径：细线难点，加一条便于点选/双击
    const hitHtml = isLink
      ? '<path class="graph-edge-hit" pointer-events="stroke" d="' + d + '"></path>'
      : '';
    let handlesHtml = '';
    if (isLink && graphView.edgeCurveEditKey === _edgeKey(edge)) {
      handlesHtml = '<line class="graph-edge-guide" x1="' + p1.x.toFixed(1) + '" y1="' + p1.y.toFixed(1) + '" x2="' + cp.c1x.toFixed(1) + '" y2="' + cp.c1y.toFixed(1) + '"></line>'
        + '<line class="graph-edge-guide" x1="' + p2.x.toFixed(1) + '" y1="' + p2.y.toFixed(1) + '" x2="' + cp.c2x.toFixed(1) + '" y2="' + cp.c2y.toFixed(1) + '"></line>'
        // 每个手柄配一个更大的隐形命中圆，缩放后也容易抓到
        + '<circle class="graph-curve-knob-hit" data-edge-key="' + _edgeKey(edge) + '" data-handle="c1" cx="' + cp.c1x.toFixed(1) + '" cy="' + cp.c1y.toFixed(1) + '" r="16" pointer-events="all"></circle>'
        + '<circle class="graph-curve-knob-hit" data-edge-key="' + _edgeKey(edge) + '" data-handle="c2" cx="' + cp.c2x.toFixed(1) + '" cy="' + cp.c2y.toFixed(1) + '" r="16" pointer-events="all"></circle>'
        + '<circle class="graph-edge-handle" data-edge-key="' + _edgeKey(edge) + '" data-handle="c1" cx="' + cp.c1x.toFixed(1) + '" cy="' + cp.c1y.toFixed(1) + '" r="9"></circle>'
        + '<circle class="graph-edge-handle" data-edge-key="' + _edgeKey(edge) + '" data-handle="c2" cx="' + cp.c2x.toFixed(1) + '" cy="' + cp.c2y.toFixed(1) + '" r="9"></circle>';
    }
    const label = (edge.relation || edge.label || '').toString().trim();
    let labelHtml = '';
    if (isLink && label) {
      const c1 = { x: cp.c1x, y: cp.c1y };
      const c2 = { x: cp.c2x, y: cp.c2y };
      const mx = (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8;
      const my = (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8;
      const textW = Array.from(label).length * 12 + 16;
      labelHtml = '<g class="graph-edge-link-label-group" data-edge-key="' + _edgeKey(edge) + '">'
        + '<rect class="graph-edge-link-bg" x="' + (mx - textW / 2).toFixed(1) + '" y="' + (my - 15.5).toFixed(1) + '" width="' + textW.toFixed(1) + '" height="17" rx="8.5"></rect>'
        + '<text class="graph-edge-label graph-edge-link-label" x="' + mx.toFixed(1) + '" y="' + (my - 2.5).toFixed(1) + '" text-anchor="middle" data-edge-key="' + escapeHtml(_edgeKey(edge)) + '">' + escapeHtml(label) + '</text>'
        + '</g>';
    }
    const hintHtml = label && !isLink
      ? '<title>' + escapeHtml(label) + '</title>'
      : '';
    return '<g class="' + cls + '" data-edge-key="' + escapeHtml(_edgeKey(edge)) + '" title="双击删除连线">'
      + hitHtml
      + '<path d="' + d + '"' + markerStart + markerEnd + '></path>'
      + labelHtml
      + handlesHtml
      + hintHtml
      + '</g>';
  }).join('');
  graphEdgeLayer.innerHTML = defs + html + _linkDragPathHtml(innerRect);
  // 全量重建后旧边元素全部失效：清边缓存与联系线拖拽路径缓存
  const cache = _graphElCache();
  if (cache) cache.edges.clear();
  _linkDragPathEl = null;
  // 这层是按「此刻的边表」铺的：签名留在层元素上，增量刷新前先对一次（见 _edgeLayerSigOk）
  try { graphEdgeLayer.setAttribute('data-edge-sig', _edgeTableSig()); } catch (e) {}
}

// ===== 边的增量刷新与整层重建之间的仲裁（2026-10-16）=====
// `_refreshEdgeGeometry` 只改已有 <path> 的 d，不校结构：边表变了（新边/删边/换层/换画布）
// 它照样「改完就返回 true」，缺的边不会自己长出来。所以给它配一道签名闸：
// 整层重建时把当时的边表签名写在层元素上，增量前比对，对不上就退回 `_redrawEdges()`。
// 用元素属性而不是模块变量：全量重建会换掉整个 <svg>，新元素天然没有签名＝自动失效。
function _edgeTableSig() {
  return (graphView.edges || []).map(_edgeKey).join('|');
}

function _edgeLayerSigOk() {
  if (!graphEdgeLayer) return false;
  try { return graphEdgeLayer.getAttribute('data-edge-sig') === _edgeTableSig(); } catch (e) { return false; }
}

// ===== 拖拽快速路径：只改被涉及边的 d/标签位置，不重建 SVG 子树 =====
// 返回 false 表示结构不在缓存里（新边/未渲染/曲线编辑中），调用方退回 _redrawEdges 全量。

let _linkDragPathEl = null;

function _refreshLinkDragPath() {
  const drag = graphView.linkDrag;
  if (!drag || drag.currentX == null || !graphEdgeLayer) return false;
  if (!_linkDragPathEl || !_linkDragPathEl.isConnected) {
    _linkDragPathEl = graphEdgeLayer.querySelector('.graph-link-drag');
    if (!_linkDragPathEl) return false;
  }
  const sourceNode = graphView.nodeById[drag.nodeId];
  if (!sourceNode) return false;
  const innerRect = graphInner ? graphInner.getBoundingClientRect() : null;
  const p1 = _portAnchor(sourceNode, _graphPortEl(drag.nodeId, drag.portId), drag.mode !== 'input', innerRect);
  const p2 = { x: drag.currentX, y: drag.currentY };
  const offset = Math.max(50, Math.min(180, Math.abs(p2.x - p1.x) * 0.45));
  _linkDragPathEl.setAttribute('d', 'M' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1)
    + ' C' + (p1.x + offset).toFixed(1) + ' ' + p1.y.toFixed(1)
    + ', ' + (p2.x - offset).toFixed(1) + ' ' + p2.y.toFixed(1)
    + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1));
  return true;
}

function _edgesTouchingNodeIds(ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  return graphView.edges
    .filter(edge => set.has(edge.from) || set.has(edge.to))
    .map(edge => _edgeKey(edge));
}

function _refreshEdgeGeometry(edgeKeys) {
  if (!graphEdgeLayer || !graphInner) return false;
  const cache = _graphElCache();
  if (!cache) return false;
  const keySet = new Set(edgeKeys);
  // 曲线编辑手柄也依赖端点坐标，走全量保证 guides/knobs 一起更新
  if (graphView.edgeCurveEditKey && keySet.has(graphView.edgeCurveEditKey)) return false;
  const innerRect = graphInner.getBoundingClientRect();
  // 读写分离：先集中读取端口几何，再统一写入 SVG 属性，避免拖拽期读写交错触发强制重排
  const updates = [];
  for (const edge of graphView.edges) {
    const key = _edgeKey(edge);
    if (!keySet.has(key)) continue;
    const a = graphView.nodeById[edge.from];
    const b = graphView.nodeById[edge.to];
    if (!a || !b) continue;
    let entry = cache.edges.get(key);
    if (!entry || !entry.g || !entry.g.isConnected) {
      const g = graphEdgeLayer.querySelector('[data-edge-key="' + CSS.escape(key) + '"]');
      if (!g) return false;
      entry = {
        g,
        path: g.querySelector('path:not(.graph-edge-hit)'),
        hit: g.querySelector('.graph-edge-hit'),
        labelBg: g.querySelector('.graph-edge-link-label-group > .graph-edge-link-bg'),
        labelText: g.querySelector('.graph-edge-link-label-group > text'),
      };
      cache.edges.set(key, entry);
    }
    const p1 = _portAnchor(a, _graphPortEl(edge.from, edge.fromPort), true, innerRect);
    const p2 = _portAnchor(b, _graphPortEl(edge.to, edge.toPort), false, innerRect);
    const cp = _linkEdgeControlPoints(p1, p2, edge);
    const d = _edgePathD(p1, p2, cp);
    let labelGeom = null;
    if (entry.labelBg && entry.labelText) {
      const label = (edge.relation || edge.label || '').toString().trim();
      const mx = (p1.x + 3 * cp.c1x + 3 * cp.c2x + p2.x) / 8;
      const my = (p1.y + 3 * cp.c1y + 3 * cp.c2y + p2.y) / 8;
      const textW = Array.from(label).length * 12 + 16;
      labelGeom = { bgX: (mx - textW / 2).toFixed(1), bgY: (my - 15.5).toFixed(1), tx: mx.toFixed(1), ty: (my - 2.5).toFixed(1) };
    }
    updates.push({ entry, d, labelGeom });
  }
  for (const u of updates) {
    if (u.entry.path) u.entry.path.setAttribute('d', u.d);
    if (u.entry.hit) u.entry.hit.setAttribute('d', u.d);
    if (u.labelGeom) {
      u.entry.labelBg.setAttribute('x', u.labelGeom.bgX);
      u.entry.labelBg.setAttribute('y', u.labelGeom.bgY);
      u.entry.labelText.setAttribute('x', u.labelGeom.tx);
      u.entry.labelText.setAttribute('y', u.labelGeom.ty);
    }
  }
  return true;
}

// 高倍缩放降级阈值：超过后图层纹理面积随 zoom 平方膨胀，重型特效（边光晕/节点投影/过渡）
// 极易耗尽显存，产生灰白瓦片伪影与卡顿。此时画布挂 .graph-heavy-zoom，由 CSS 关闭重型特效。
const GRAPH_HEAVY_ZOOM_THRESHOLD = 2.2;
// 释放线低于触发线构成滞回带（缩放闪烁修复，2026-11-21）：挂上后缩回到 2.2 以下不立刻摘，
// 要退到 2.0 以下才摘——快速来回缩放在 2.2 附近抖动时不再每跨一次就把特效整组拆装一遍
// （探针 debug_zoom_flicker.mjs 修前实测：3.8s 手势翻转 10 次＝每 0.4s 一次全场景重光栅）。
const GRAPH_HEAVY_ZOOM_RELEASE = 2.0;
// 滚轮缩放「手势静默窗」：每个 wheel 事件刷新 deadline（graph-events.js），窗内
// _syncGraphHeavyClasses 强制挂 heavy-zoom（特效整组挂起＝缩放帧只做 transform 合成，
// 不再付整层滤镜重光栅）；静默超窗后由 events 侧定时器按当前 zoom 复原一次。滞回带
// 保证「手势结束时恰好停在 2.2 附近」也不会来回抖：挂上要退到 2.0 才摘。
// 强制挂起另设 GRAPH_ZOOM_GESTURE_MIN_TICKS 起量门槛：孤立的一两格滚轮（高频操作）
// 不付「投影闪一下」的代价，持续手势到第 3 格起才整组挂起——闪烁风暴本就只属于
// 持续快速手势，起点晚两格没有观感损失。
const GRAPH_ZOOM_GESTURE_IDLE_MS = 180;
const GRAPH_ZOOM_GESTURE_MIN_TICKS = 3;

// 节点数降级阈值（509，2026-11-19）：卡片磨砂 backdrop-filter＋box-shadow 在平移每帧重算，
// 合成代价随节点数线性涨——真机量测（隔离实例＋逐帧改 pan）帧间隔中位数 10 节点 16.6ms、
// 80 节点 30.6ms（7/43 帧超 33ms＝肉眼高频抖动），全关特效回 19.9ms。达到阈值挂
// .graph-heavy-nodes，由 CSS 关磨砂＋投影（观感口径同 node-blur-lite 慢机降级，styles.css）。
// 60＝按实测斜率（约 0.2ms/节点）插值中位数约 27ms，比实测已翻车的 80 留一档余量，
// 常规中小画布（≤30 节点，插值 ≤22ms）够不着、不误伤。
const GRAPH_HEAVY_NODES_THRESHOLD = 60;

// heavy-zoom / heavy-nodes 两个降级类的统一落点：pan/zoom 每帧（_applyGraphTransform）与
// 渲染尾部（_patchGraphStreaming）都调——zoom 只在 pan/zoom 时变，节点数只在渲染时变，
// 两处都调才不会出现「加了节点不降级 / 删了节点不恢复」的滞后。classList.toggle 带 force
// 在状态不变时不动 DOM，每帧调用无副作用。
// heavy-zoom 三段语义（2026-11-21 缩放闪烁修复）：①手势窗内（graphView.zoomGestureUntil
// 未过期且窗内累计 tick 数达门槛）强制挂上——手势期只做合成不做特效重光栅；②窗外的
// 挂/摘走滞回带：没挂时 >2.2 才挂，挂着时退到 <2.0 才摘；③手势窗结束由 events 侧
// 定时器回灌本函数完成复原。
function _syncGraphHeavyClasses(zoom) {
  if (typeof graphCanvas === 'undefined' || !graphCanvas) return;
  const heavyNodes = (graphView.nodes || []).length >= GRAPH_HEAVY_NODES_THRESHOLD;
  const gestureLive = typeof graphView.zoomGestureUntil === 'number'
    && performance.now() < graphView.zoomGestureUntil
    && (graphView.zoomGestureTicks || 0) >= GRAPH_ZOOM_GESTURE_MIN_TICKS;
  const z = zoom || 1;
  const cur = graphCanvas.classList.contains('graph-heavy-zoom');
  const heavyZoom = gestureLive
    || (cur ? z > GRAPH_HEAVY_ZOOM_RELEASE : z > GRAPH_HEAVY_ZOOM_THRESHOLD);
  graphCanvas.classList.toggle('graph-heavy-zoom', heavyZoom);
  graphCanvas.classList.toggle('graph-heavy-nodes', heavyNodes);
}

function _applyGraphTransform() {
  if (!graphInner) return;
  const state = _graphState();
  // T259：容器残留 scrollTop/scrollLeft（浏览器把焦点元素自动滚进视口的副作用）会把
  // 世界坐标→屏幕映射整体带偏。T39 原先只在 fitGraph 一条路归零，工作流收尾焦点、
  // Φ 预览等其余写 pan/zoom 的路径同样踩——归零收进本公共入口，所有路径统一免疫。
  // T380：改非零才写——本函数每次 pan/zoom 落帧都进，无条件赋值会把「写 scroll 属性」
  // 也变成每帧动作参与布局脏化；读一次已为零则跳过写。
  if (typeof graphCanvas !== 'undefined' && graphCanvas) {
    if (graphCanvas.scrollTop) graphCanvas.scrollTop = 0;
    if (graphCanvas.scrollLeft) graphCanvas.scrollLeft = 0;
  }
  graphInner.style.transform = 'translate(' + state.pan.x + 'px, ' + state.pan.y + 'px) scale(' + state.zoom + ')';
  graphView.zoom = state.zoom;
  // 工具栏的缩放读数（2026-11-15 方案 B）：所有写 pan/zoom 的路径都必经本函数，
  // 挂在这里＝滚轮/双击/刘海/适应画布自动都有，不用逐个调用点埋同步。
  // 本文件在构建顺序里早于 graph-interact.js，用 typeof 守卫免悬空引用（同 _renderGraphHarnessPreview 惯例）
  if (typeof _syncGraphZoomReadout === 'function') _syncGraphZoomReadout(state.zoom);
  _syncGraphHeavyClasses(state.zoom);
  // 预览渲染已归族至 harness-preview.js（T261 拆分）：主包必有该函数；viewer 子集
  // 不带 Φ、预览数组恒空，typeof 守卫免悬空引用（同 graph.js 对可选跨文件函数的惯例）
  if (graphView.previewNodes.length || graphView.previewEdges.length) {
    if (typeof _renderGraphHarnessPreview === 'function') _renderGraphHarnessPreview();
  }
}

// ===== 流式补丁的节点签名：内容没变的节点整体跳过 =====
// 旧行为每个补丁帧对每个节点都跑一次 _renderNodeHtml（内含完整 renderMarkdown）再逐段
// 字符串比对；流式期间通常只有一个节点在变，其余全是白算。签名覆盖渲染 HTML 会用到的
// 全部输入（节点字段 + 该节点引用的消息正文/分支标签 + 该节点的端口计数）。
// x/y/w/h 故意不进签名：位置由 _updateNodeTransforms 负责、尺寸由 _measureNodes 负责，
// 与旧补丁路径「保留旧几何」的语义一致。签名存在节点对象上，全量重建换新对象自动失效。
function _graphNodeHtmlSig(node, messages, state) {
  const message = node.messageIndex >= 0 ? (messages || [])[node.messageIndex] : null;
  const parts = [
    node.id, node.kind, node.moduleKey, node.messageIndex, node.isRoot, node.isBranch,
    node.minimized, node.hidden, node.manual, node.busy, node.status,
    node.customWidth, node.customHeight, node.content, node.analysis, node.label, node.items,
    message ? message.content : null,
    message ? message.branchLabel : null,
    state.portCounts ? state.portCounts[node.id] : null,
    state.inputPortCounts ? state.inputPortCounts[node.id] : null,
    state.expandedAnswers ? state.expandedAnswers[node.id] : null,
    // 公式自愈修复字典的版本号（render.js）：字典一变，所有节点 body 缓存整体失效
    // 一轮——芯片被换成交好的公式后，重建不再回放旧芯片（2026-10-12）
    typeof _latexRepairEpoch === 'number' ? _latexRepairEpoch : 0,
  ];
  let sigSrc = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    sigSrc += '\u0001' + (p == null ? '' : (typeof p === 'object' ? JSON.stringify(p) : String(p)));
  }
  return _vizHash(sigSrc);
}

function _patchGraphStreaming(messages, state) {
  if (!graphInner) return;
  const data = _buildGraphData(messages, state);
  const nextIds = new Set(data.nodes.map(n => n.id));
  const oldById = graphView.nodeById || {};

  graphInner.querySelectorAll('.graph-node').forEach(el => {
    if (!nextIds.has(el.dataset.nodeId)) el.remove();
  });

  const nextNodes = [];
  const nextById = {};
  // T452：本轮补丁**新建**的节点与它们的元素（只给这些挂 c-v，已在 DOM 里的一个都不碰）
  const freshNodes = [];
  const freshElById = new Map();
  for (const next of data.nodes) {
    const old = oldById[next.id];
    const existingEl = graphInner.querySelector('[data-node-id="' + next.id + '"]');
    if (old && existingEl) {
      const nextSig = _graphNodeHtmlSig(next, messages, state);
      if (old._patchSig === nextSig) {
        nextNodes.push(old);
        continue;
      }
      const oldX = old.x;
      const oldY = old.y;
      const oldW = old.w;
      const oldH = old.h;
      const oldFixedX = old.fixedX;
      const oldFixedY = old.fixedY;
      const oldPinned = old.pinned;
      const oldCustomWidth = old.customWidth;
      const oldCustomHeight = old.customHeight;
      Object.assign(old, next, {
        x: oldX,
        y: oldY,
        w: oldW,
        h: oldH,
        fixedX: oldFixedX,
        fixedY: oldFixedY,
        pinned: oldPinned,
        customWidth: oldCustomWidth,
        customHeight: oldCustomHeight,
      });

      const nextHtml = _renderNodeHtml(old, messages, state);
      const tmp = document.createElement('div');
      tmp.innerHTML = nextHtml;
      const nextEl = tmp.firstElementChild;
      const bodyChanged = (nextEl.querySelector('.graph-node-full-content')?.innerHTML || '')
        !== (existingEl.querySelector('.graph-node-full-content')?.innerHTML || '');
      const labelChanged = (nextEl.querySelector('.graph-node-label')?.innerHTML || '')
        !== (existingEl.querySelector('.graph-node-label')?.innerHTML || '');
      const subChanged = (nextEl.querySelector('.graph-node-sub')?.innerHTML || '')
        !== (existingEl.querySelector('.graph-node-sub')?.innerHTML || '');
      const nextInputHtml = nextEl.querySelector('.graph-input-col')?.outerHTML || '';
      const oldInputHtml = existingEl.querySelector('.graph-input-col')?.outerHTML || '';
      const nextOutputHtml = nextEl.querySelector('.graph-output-col')?.outerHTML || '';
      const oldOutputHtml = existingEl.querySelector('.graph-output-col')?.outerHTML || '';
      if (nextInputHtml !== oldInputHtml) {
        existingEl.querySelector('.graph-input-col')?.remove();
        if (nextInputHtml) existingEl.insertAdjacentHTML('afterbegin', nextInputHtml);
      }
      if (nextOutputHtml !== oldOutputHtml) {
        existingEl.querySelector('.graph-output-col')?.remove();
        if (nextOutputHtml) existingEl.insertAdjacentHTML('beforeend', nextOutputHtml);
      }
      if (labelChanged) {
        const labelEl = existingEl.querySelector('.graph-node-label');
        const nextLabelEl = nextEl.querySelector('.graph-node-label');
        if (labelEl && nextLabelEl) labelEl.innerHTML = nextLabelEl.innerHTML;
      }
      if (subChanged) {
        const subEl = existingEl.querySelector('.graph-node-sub');
        const nextSubEl = nextEl.querySelector('.graph-node-sub');
        if (subEl && nextSubEl) subEl.innerHTML = nextSubEl.innerHTML;
      }
      if (bodyChanged) {
        const bodyEl = existingEl.querySelector('.graph-node-full-content');
        const nextBodyEl = nextEl.querySelector('.graph-node-full-content');
        if (nextBodyEl) {
          if (bodyEl) bodyEl.innerHTML = nextBodyEl.innerHTML;
          else existingEl.insertAdjacentHTML('beforeend', nextBodyEl.outerHTML);
        } else if (bodyEl) {
          bodyEl.remove();
        }
      }
      const nextBlankContent = nextEl.querySelector('.graph-blank-content');
      const oldBlankContent = existingEl.querySelector('.graph-blank-content');
      if (nextBlankContent && oldBlankContent && nextBlankContent.innerHTML !== oldBlankContent.innerHTML) {
        oldBlankContent.innerHTML = nextBlankContent.innerHTML;
      } else if (nextBlankContent && !oldBlankContent) {
        existingEl.querySelector('.graph-blank-requirement')?.insertAdjacentHTML('beforebegin', nextBlankContent.outerHTML);
      } else if (!nextBlankContent && oldBlankContent) {
        oldBlankContent.remove();
      }
      const nextBlankInput = nextEl.querySelector('.graph-blank-input');
      const oldBlankInput = existingEl.querySelector('.graph-blank-input');
      if (nextBlankInput && oldBlankInput && nextBlankInput.value !== oldBlankInput.value) {
        oldBlankInput.value = nextBlankInput.value;
      }
      if (existingEl.className !== nextEl.className) {
        existingEl.className = nextEl.className;
      }
      old._patchSig = nextSig;
      nextNodes.push(old);
    } else {
      graphInner.insertAdjacentHTML('beforeend', _renderNodeHtml(next, messages, state));
      // insertAdjacentHTML 追加到容器末尾：刚插进去的那张卡就是最后一个元素（SVG 边层与
      // 列提示浮层都在它前面）。记下来交给尾部统一挂 c-v——此刻它还没进过布局。
      // 认领前核对 id：万一日后模板套了层壳，宁可不挂（少挂无害）也别把 A 的尺寸记到 B 头上。
      const freshEl = graphInner.lastElementChild;
      if (freshEl && freshEl.dataset && freshEl.dataset.nodeId === String(next.id)) {
        freshElById.set(String(next.id), freshEl);
      }
      freshNodes.push(next);
      next._patchSig = _graphNodeHtmlSig(next, messages, state);
      nextNodes.push(next);
    }
  }

  nextNodes.forEach(n => { nextById[n.id] = n; });
  graphView.nodes = nextNodes;
  graphView.nodeById = nextById;
  graphView.defaultEdges = data.edges;
  graphView.edges = _resolveGraphEdges(state, data.edges, nextById);
  // T452：只给本轮新建的卡挂 c-v，且必须赶在下面 _measureNodes 之前（首帧布局一过，
  // 占位盒就量不到了）。有持久化尺寸的才挂；全新流式卡此刻 sizes 还空着，自然落空。
  if (freshNodes.length) {
    const sizes = (state && state.sizes) || (_graphState() || {}).sizes;
    _mountNodeLazyLayout(_nodeLazyLayoutPairs(freshNodes, freshElById, sizes));
  }
  _measureNodes();
  _redrawEdges();
  _updateNodeTransforms();
  _observeNodeGeometry(); // 流式补丁会新增/替换卡元素，观察目标重挂（见 _observeNodeGeometry 注释）
  _syncGraphHeavyClasses(state && state.zoom); // 509：节点数只在渲染时变（增删/导入/恢复），降级类同步刷新
}


// ---------- 动作总线（backlog 516，2026-11-21）：渲染模板一律 data-act + data-*，事件走容器级委托 ----------
// 背景（红队 P1）：.pmu/备份导入的 id 此前直插 onclick/oninput JS 串上下文，恶意 id（如
// `x');alert(1);//`）点击/输入即执行任意 JS；escapeHtml 救不了 JS 串上下文，所以渲染侧
// 统一改 data-*：id 只进 HTML 属性（经 escapeHtml 防属性 breakout），JS 串里不再出现任何
// 外部数据。导入侧另有字符白名单（utopia.js parseUtopiaSnapshot / ui-backup.js）作纵深，
// 但渲染层是最后防线——旧脏数据、多设备同步水合来的 id 同样打不进来。
// 表按事件类型分：同一 data-act 可登记多事件（draft-box 同时认 input+keydown）；
// _GRAPH_ACT_STOPPROP 复刻原 inline event.stopPropagation() 的那批入口（端口增删/附加口
// 双击改名/素材行按钮/hub 接线）——bus 挂 graphInner（节点容器）先于 canvas 既有委托收到
// 事件，stopPropagation 后 canvas 层（节点选择/edge 双删/空白双击面板）行为与 inline 时代
// 完全一致；未登记的动作一律放行，不影响既有委托逻辑。
var _GRAPH_ACT_TABLE = {
  click: {
    'ver-step': function (el) { graphNodeVersionStep(el.dataset.nodeId, Number(el.dataset.step || 0)); },
    'ver-del': function (el) { graphNodeVersionDelete(el.dataset.nodeId); },
    'wf-run': function (el) { runWorkflowNode(el.dataset.nodeId, el.dataset.force === '1'); },
    'regen-open': function (el) { graphOpenRegenerate(el.dataset.nodeId); },
    'viz-gen': function (el) { generateVizNode(el.dataset.nodeId); },
    'blank-gen': function (el) { generateBlankNode(el.dataset.nodeId, false, null, true); },
    'rel-gen': function (el) { generateRelationNode(el.dataset.nodeId); },
    'blank-del': function (el) { deleteBlankNode(el.dataset.nodeId); },
    'draft-answer': function (el) { draftSocraticAnswer(el.dataset.nodeId); },
    'draft-ai': function (el) { draftAskAi(el.dataset.nodeId); },
    'draft-route': function (el) { draftRouteChanged(el.dataset.nodeId, el.dataset.route, el); },
    'draft-send': function (el) { submitDraftQuestion(el.dataset.nodeId); },
    'draft-close': function (el) { removeDraftNode(el.dataset.nodeId); },
    'port-in-del': function (el) { graphRemoveInputPort(el.dataset.nodeId, Number(el.dataset.portIndex)); },
    'port-in-add': function (el) { graphAddInputPort(el.dataset.nodeId); },
    'port-out-del': function (el) { graphRemoveOutputPort(el.dataset.nodeId, Number(el.dataset.portIndex)); },
    'port-out-add': function (el) { graphAddOutputPort(el.dataset.nodeId); },
    'source-organize': function (el) { openHarnessOrganizeRelations(el.dataset.nodeId); },
    'source-add': function (el) { addSourceTextFromCard(el.dataset.nodeId); },
    'source-item-view': function (el) { openSourceItemModal(el.dataset.nodeId, el.dataset.itemId); },
    'source-item-rename': function (el) { renameSourceItem(el.dataset.nodeId, el.dataset.itemId); },
    'source-item-port': function (el) { graphAddSourceItemPort(el.dataset.nodeId, el.dataset.itemId); },
    'source-item-del': function (el) { deleteSourceItem(el.dataset.nodeId, el.dataset.itemId); },
    'node-minimize': function (el) { graphModuleAction('minimize', el.dataset.nodeId); },
    'node-delete': function (el) { graphModuleAction('delete', el.dataset.nodeId); },
    'custom-del': function (el) { deleteCustomNode(el.dataset.nodeId); },
    'note-edit': function (el) { editHumanNoteNode(el.dataset.nodeId); },
    'mod-edit': function (el) { editModuleNode(el.dataset.nodeId); },
    'custom-edit': function (el) { editCustomNodeContent(el.dataset.nodeId); },
    'eval-accept': function (el) { acceptAiEvalNode(el.dataset.nodeId); },
    'eval-ignore': function (el) { ignoreAiEvalNode(el.dataset.nodeId); },
    'hub-connect': function (el) { quickConnectToHub(el.dataset.nodeId); },
    'act-expand': function (el) { toggleGraphNodeExpand(el.dataset.nodeId); },
    'fs-open': function (el) { openNodeFullscreen(el.dataset.nodeId); },
    'fs-newwin': function (el) { openNodeNewWindow(el.dataset.nodeId); },
    'grp-add': function (el) { const g = el.closest('.graph-group'); if (g) graphAddSelectedToGroup(g.dataset.groupId); },
    'grp-del': function (el) { const g = el.closest('.graph-group'); if (g) graphDeleteGroup(g.dataset.groupId); },
  },
  dblclick: {
    'port-rename': function (el) { graphRenameInputPort(el.dataset.nodeId, Number(el.dataset.portIndex)); },
  },
  input: {
    'blank-req': function (el) { updateBlankNodeRequirements(el.dataset.nodeId, el.value); },
    'draft-box': function (el) { draftInputChanged(el.dataset.nodeId, el.value); },
  },
  change: {
    // 分组名/颜色经容器 data-group-id 寻址（转义过的属性，dataset 读回原值）
    'grp-rename': function (el) { const g = el.closest('.graph-group'); if (g) graphRenameGroup(g.dataset.groupId, el.value); },
    'grp-color': function (el) { const g = el.closest('.graph-group'); if (g) graphSetGroupColor(g.dataset.groupId, el.value); },
    'source-ocr': function (el) { toggleSourceOcr(el.dataset.nodeId, el.checked); },
    'source-file': function (el) { handleSourceNodeFile(el, el.dataset.nodeId); },
    'content-edit': function (el) { updateCustomNodeContent(el.dataset.nodeId, el.value); },
  },
  keydown: {
    // 原 inline `return draftInputKeydown(event, id)`：返回 false 阻止默认（Enter 不换行等）
    'draft-box': function (el, e) { if (draftInputKeydown(e, el.dataset.nodeId) === false) e.preventDefault(); },
  },
  paste: {
    'source-paste': function (el, e) { handleSourcePaste(e, el.dataset.nodeId); },
  },
  drop: {
    'source-drop': function (el, e) { handleSourceNodeDrop(e, el.dataset.nodeId); },
  },
};
var _GRAPH_ACT_STOPPROP = {
  'port-in-del': 1, 'port-in-add': 1, 'port-out-del': 1, 'port-out-add': 1,
  'port-rename': 1, 'hub-connect': 1,
  'source-item-view': 1, 'source-item-rename': 1, 'source-item-port': 1, 'source-item-del': 1,
};

function _graphActBusHandler(e) {
  const t = e.target;
  if (!t || typeof t.closest !== 'function') return;
  const table = _GRAPH_ACT_TABLE[e.type];
  if (!table) return;
  // 沿 data-act 祖先链向上找第一个在当前事件类型登记了的动作。
  // 素材节点 source-drop 容器内部嵌着一批带 data-act 的子控件（source-paste 文本框、
  // source-add 按钮、source-file 选择框、素材行 source-item-* 按钮等）。516 委托改造前
  // ondrop 直接绑在容器 div 上、与落点是谁无关；改成容器委托后若只认最近的 data-act，
  // 拖图片到「粘贴截图」输入框上就命中 source-paste（drop 表没登记）被 return 吞掉，
  // 素材静默不入篮——aka「有时拖进去没反应」。向上遍历让落到任意子控件上都能命中外层
  // source-drop；整条链都没登记才放行给既有委托（如点 checkbox 的 click 不误触发 drop）。
  let el = t.closest('[data-act]');
  let fn = el ? table[el.dataset.act] : null;
  while (el && !fn) {
    const parent = el.parentElement;
    el = parent && typeof parent.closest === 'function' ? parent.closest('[data-act]') : null;
    fn = el ? table[el.dataset.act] : null;
  }
  if (!fn) return; // 该事件类型没有任何祖先登记动作 → 放行给既有委托
  fn(el, e);
  if (_GRAPH_ACT_STOPPROP[el.dataset.act]) e.stopPropagation();
}

// 挂载点在 graph-interact.js renderGraphCanvas 的 graphInner 创建后（每次全量重建换新
// 元素，幂等 guard 挂在元素自身上）；viewer 复用同一 renderGraphCanvas，自动生效。
// ---------- 弹层动作总线（516 同批，2026-11-21）：human-note/模块/笔记本弹层、全屏层、
// 素材文本弹层都动态挂在 body 上，graphInner 总线够不着——走 document 级 data-mact 委托，
// 与画布 data-act 分属两个命名空间，绝不双跑（画布按钮无 data-mact，弹层按钮无 data-act）。
var _GRAPH_MODAL_ACT_TABLE = {
  click: {
    'note-save': function (el) { saveHumanNoteNode(el.dataset.nodeId); },
    'module-save': function (el) { saveModuleNode(el.dataset.nodeId); },
    'custom-save': function (el) { saveCustomNodeContent(el.dataset.nodeId); },
    'fs-edit': function (el) { openNodeFsEdit(el.dataset.nodeId); },
    'fs-newwin': function (el) { openNodeNewWindow(el.dataset.nodeId); },
    'source-ocr-retry': function (el) { retrySourceItemOcr(el.dataset.nodeId, el.dataset.itemId); },
    'source-item-save': function (el) { saveSourceItemText(el.dataset.nodeId, el.dataset.itemId); },
    'source-fulltext': function (el) { toggleSourceItemFulltext(el); },
    'source-fulltext-copy': function () { copySourceItemFulltext(); },
  },
};

function _graphModalActHandler(e) {
  const t = e.target;
  if (!t || typeof t.closest !== 'function') return;
  const el = t.closest('[data-mact]');
  if (!el) return;
  const table = _GRAPH_MODAL_ACT_TABLE[e.type];
  const fn = table ? table[el.dataset.mact] : null;
  if (!fn) return;
  fn(el, e);
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', _graphModalActHandler);
}

function _bindGraphActionBus(container) {
  if (!container || container.__graphActBusBound) return;
  // 沙箱 loose 代理没有 addEventListener（README createElement 例外同款）：真实浏览器
  // 里 graphInner 恒有该方法，这里只挡测试沙箱，不掩盖真实缺陷
  if (typeof container.addEventListener !== 'function') return;
  container.__graphActBusBound = true;
  ['click', 'dblclick', 'input', 'change', 'keydown', 'paste', 'drop'].forEach(function (t) {
    container.addEventListener(t, _graphActBusHandler);
  });
}
