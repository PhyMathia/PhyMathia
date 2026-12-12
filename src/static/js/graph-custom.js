// ===== PhyMathia 知识网络画布：自定义/输入/文档节点 =====

function _saveCustomNodes() {
  // 任务列表：有工作流任务/画布世界在跑时，ctx 里的节点先按会话寻址合并进**世界会话**
  // 的 state（T59/T313），随后原路照常保存当前画布——合并不截胡：人不在世界画布上时，
  // 现画布自己的节点改动照落自己的 state（过去整条出口被改写，工作流跑动期间在现画布
  // 上编辑节点会丢盘）。
  if (typeof _taskSaveNodesOverride === 'function') _taskSaveNodesOverride();
  const state = _graphState();
  state.customNodes = graphView.nodes
    .filter(node => node.messageIndex < 0 && GRAPH_CUSTOM_NODE_KINDS.includes(node.kind))
    .map(node => ({ ...node }));
  _saveGraphState(state);
}

function openAddBlankNodeModal(x, y) {
  addBlankNodePoint = { x, y };
  closeAddBlankNodeModal();
  const overlay = document.createElement('div');
  overlay.className = 'graph-add-node-overlay';
  const groups = ['ai', 'modules', 'data', 'human', 'structure'];
  const groupLabels = { ai: 'AI 生成', modules: '视角模块', data: '基础素材', human: '人工内容', structure: '结构' };
  const items = groups.map(group => {
    const opts = MANUAL_NODE_OPTIONS.filter(option => (option.group || 'ai') === group);
    if (!opts.length) return '';
    return '<div class="graph-add-node-group"><div class="graph-add-node-group-title">' + groupLabels[group] + '</div>'
      + '<div class="graph-add-node-grid">'
      + opts.map(option => {
          return '<button class="graph-add-node-item" style="--node-color:' + option.color + '" title="' + escapeHtml(option.desc || option.label) + '" onclick="createManualNode(\'' + option.key + '\')">'
            + '<span class="graph-add-node-dot ' + _nodeFamilyShape(option) + '"></span>'
            + escapeHtml(option.label)
            + '</button>';
        }).join('')
      + '</div></div>';
  }).join('');
  // 「我的配方」组（P1，D-R7）：默认空、绝不预置——空态只有「新建配方」引导入口
  const recipes = typeof getUserRecipes === 'function' ? getUserRecipes() : [];
  const recipeItems = recipes.map(recipe => {
    const shape = (recipe.appearance && recipe.appearance.shape) || 'is-round';
    return '<button class="graph-add-node-item" style="--node-color:' + recipeAppearanceColor(recipe.appearance) + '"'
      + ' title="' + escapeHtml(recipe.desc || recipe.name) + '" onclick="createRecipeNode(\'' + recipe.id + '\')">'
      + '<span class="graph-add-node-dot ' + shape + '"></span>'
      + escapeHtml(recipe.name)
      + '</button>';
  }).join('');
  const recipeGroup = '<div class="graph-add-node-group"><div class="graph-add-node-group-title recipe-group-title">我的配方'
    + '<button type="button" class="graph-recipe-manage-btn" onclick="openRecipeManage()" title="管理配方">管理</button></div>'
    + '<div class="graph-add-node-grid">'
    + recipeItems
    + '<button class="graph-add-node-item graph-recipe-guide" onclick="openRecipeForm(null)" title="创建自己的节点类型：起名、写提示词、配出口">'
    + '<span class="graph-add-node-dot is-round"></span>＋ 新建配方'
    + '</button>'
    // 官方配方包入口（P4 生态，D-R7）：默认不添加任何东西，勾选清单式按需入「我的配方」
    + '<button class="graph-add-node-item graph-recipe-guide" onclick="openRecipePackModal()" title="官方附赠的示范配方：勾选添加，进「我的配方」后可编辑可删除">'
    + '<span class="graph-add-node-dot is-round"></span>＋ 官方配方包'
    + '</button>'
    + '</div></div>';
  overlay.innerHTML = '<div class="graph-add-node-dialog aurora-glass aurora-glass--dialog">'
    + '<div class="graph-add-node-head">'
    + '<div class="graph-add-node-title">添加节点</div>'
    + '<button class="graph-add-node-close" onclick="closeAddBlankNodeModal()" title="关闭">×</button>'
    + '</div>'
    + items
    + recipeGroup
    + '</div>';
  overlay.addEventListener('pointerdown', event => {
    if (event.target === overlay) closeAddBlankNodeModal();
  });
  document.body.appendChild(overlay);
  addBlankNodeOverlay = overlay;
}

function closeAddBlankNodeModal() {
  addBlankNodePendingLink = null;
  if (addBlankNodeOverlay) {
    addBlankNodeOverlay.remove();
    addBlankNodeOverlay = null;
  }
}

// 挂起连线消费：把面板刚建的节点连回拖出端口（待命名口拖空 → 用户在面板选型）。
// 必须在 _saveGraphState 之前调，让连线与建点进同一条 state（同一可撤销步）；
// 边形状与 _createConnectedManualNode 的 connected 路径逐字段一致。
function _consumePendingPortLink(state, nodeId) {
  if (!addBlankNodePendingLink) return;
  const link = addBlankNodePendingLink;
  addBlankNodePendingLink = null;
  state.connections = state.connections || [];
  state.connections.push({
    from: link.sourceNodeId,
    fromPort: link.sourcePortId || 'out-0',
    to: nodeId,
    toPort: 'in-0',
    type: 'custom',
    custom: true,
  });
}

function _replaceModuleSection(content, moduleKey, newText) {
  const tag = String(moduleKey || '').trim();
  if (!tag) return content;
  const text = String(newText || '').trim();
  const regex = new RegExp('(<' + tag + '[^>]*>)([\\s\\S]*?)(</' + tag + '>)', 'i');
  if (regex.test(content || '')) {
    return String(content || '').replace(regex, '$1\n' + text + '\n$3');
  }
  return String(content || '') + '\n<' + tag + '>\n' + text + '\n</' + tag + '>';
}

let humanNoteModalOverlay = null;

let moduleNodeModalOverlay = null;

function editHumanNoteNode(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'human_note') return;
  closeHumanNoteNodeModal();
  const overlay = document.createElement('div');
  overlay.className = 'graph-network-modal-overlay';
  overlay.innerHTML = '<div class="graph-network-modal aurora-glass aurora-glass--dialog">'
    + '<div class="graph-network-modal-head"><span>编辑我的理解</span><button onclick="closeHumanNoteNodeModal()" title="关闭">×</button></div>'
    + '<label>标题</label>'
    + '<input id="humanNoteTitle" value="' + escapeHtml(node.label || '我的理解') + '">'
    + '<label>内容</label>'
    + '<textarea id="humanNoteContent" rows="6">' + escapeHtml(node.content || '') + '</textarea>'
    + '<label>公式</label>'
    + '<textarea id="humanNoteFormula" rows="3">' + escapeHtml(node.formula || '') + '</textarea>'
    + '<div class="graph-network-modal-actions">'
    + '<button class="graph-network-modal-save" data-mact="note-save" data-node-id="' + escapeHtml(node.id) + '">保存</button>'
    + '<button onclick="closeHumanNoteNodeModal()">取消</button>'
    + '</div>'
    + '</div>';
  document.body.appendChild(overlay);
  humanNoteModalOverlay = overlay;
}

function closeHumanNoteNodeModal() {
  if (humanNoteModalOverlay) {
    humanNoteModalOverlay.remove();
    humanNoteModalOverlay = null;
  }
}

function saveHumanNoteNode(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node) return;
  const nextLabel = document.getElementById('humanNoteTitle')?.value?.trim() || '我的理解';
  const nextContent = document.getElementById('humanNoteContent')?.value || '';
  const nextFormula = document.getElementById('humanNoteFormula')?.value?.trim() || '';
  // 内容编辑也要占一个撤销点：此前只有增删结构记历史，改写「我的理解」在历史面板与
  // Ctrl+Z 里都是隐形的（2026-10-16 用户实测「编辑节点内容不进修改历史」）
  if (nextLabel !== (node.label || '我的理解') || nextContent !== (node.content || '') || nextFormula !== (node.formula || '')) {
    _pushGraphUndo(false, { source: 'user', summary: '人工编辑：我的理解' });
  }
  node.label = nextLabel;
  node.content = nextContent;
  node.formula = nextFormula;
  node.status = 'done';
  node.summary = node.content.slice(0, 120);
  _saveCustomNodes();
  closeHumanNoteNodeModal();
  renderGraphCanvas();
}

// ===== 人工编辑模块：代码围栏在编辑态剥掉、保存时按需补回 =====
// viz（```html）与知识图谱（```mermaid）的围栏是渲染层分发到 iframe/SVG 的凭据
// （render.js 认围栏＋完整标记才转），存储态必须留着；但对人是纯噪音——改 HTML 时误删
// 一行反引号，保存后节点就退回代码块显示（白屏）。编辑框只给本体，围栏交给保存侧补。
function _moduleFenceLang(node) {
  if (!node) return '';
  if (node.moduleKey === 'graph') return 'mermaid';
  if (node.recipe && node.recipe.content_kind === 'mermaid') return 'mermaid';
  if (node.moduleKey === 'viz') return 'html';
  if (node.recipe && node.recipe.content_kind === 'html_iframe') return 'html';
  return '';
}

// 剥掉「独占一行」的围栏标记（```html / ```mermaid / ```）：按行过滤，围栏内的 HTML 或
// mermaid 源码即使自带反引号也不在行首，不会被误伤；围栏外的说明文字原样留着。
function _stripModuleFence(text) {
  const raw = String(text == null ? '' : text);
  if (raw.indexOf('```') < 0) return raw.trim();
  return raw.split(/\r?\n/)
    .filter(function (line) { return !/^[ \t]*```[a-zA-Z0-9_+-]*[ \t]*$/.test(line); })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 保存态还原：用户自己写了围栏就原样尊重；空内容或不像一页 HTML 的占位文案不加围栏；
// 其余按载体语言补回，让渲染侧照旧认出这是代码块。
function _restoreModuleFence(text, lang) {
  const raw = String(text == null ? '' : text).trim();
  if (!lang || !raw) return raw;
  if (raw.indexOf('```') >= 0) return raw;
  if (lang === 'html' && !/<html[\s>]|<!doctype|<body[\s>]/i.test(raw)) return raw;
  return '```' + lang + '\n' + raw + '\n```';
}

// 编辑前后是否真有变化：围栏态统一剥掉再比（用户手动补回围栏不算改动）
function _moduleTextChanged(before, after, fenceLang) {
  if (!fenceLang) return String(before || '') !== String(after || '');
  return _stripModuleFence(before) !== _stripModuleFence(after);
}

// 模块「点开过」记账（T265）：全屏/新窗口/人工编辑任一入口都算。写进
// state.openedModules 持久化，未读角标（graph-render.js）据此摘除。
function _markModuleOpened(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'module') return;
  const state = _graphState();
  state.openedModules = state.openedModules || {};
  if (state.openedModules[nodeId]) return;
  state.openedModules[nodeId] = 1;
  _saveGraphState(state);
  // 当场重画摘角标；全屏遮罩挂 body 上不受画布重建影响
  if (typeof renderGraphCanvas === 'function') renderGraphCanvas();
}

function editModuleNode(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'module') return;
  _markModuleOpened(nodeId);
  closeModuleNodeModal();
  const messages = _getChatHistory();
  const msg = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const fenceLang = _moduleFenceLang(node);
  const stored = node.messageIndex >= 0 ? _nodeContent(msg, node) : (node.content || '');
  const current = fenceLang ? _stripModuleFence(stored) : stored;
  const label = (GRAPH_MODULE_META[node.moduleKey] || {}).label || node.moduleKey || '模块';
  const editLabel = fenceLang
    ? (fenceLang === 'html' ? 'HTML 页面源码' : '图谱源码')
    : '模块内容';
  const overlay = document.createElement('div');
  overlay.className = 'graph-network-modal-overlay';
  overlay.innerHTML = '<div class="graph-network-modal aurora-glass aurora-glass--dialog">'
    + '<div class="graph-network-modal-head"><span>人工编辑：' + escapeHtml(label) + '</span><button onclick="closeModuleNodeModal()" title="关闭">×</button></div>'
    + '<label>' + escapeHtml(editLabel) + '</label>'
    + '<textarea id="moduleNodeContent" rows="8">' + escapeHtml(current) + '</textarea>'
    + '<div class="graph-network-modal-actions">'
    + '<button class="graph-network-modal-save" data-mact="module-save" data-node-id="' + escapeHtml(node.id) + '">保存</button>'
    + '<button onclick="closeModuleNodeModal()">取消</button>'
    + '</div>'
    + '</div>';
  document.body.appendChild(overlay);
  moduleNodeModalOverlay = overlay;
}

function closeModuleNodeModal() {
  if (moduleNodeModalOverlay) {
    moduleNodeModalOverlay.remove();
    moduleNodeModalOverlay = null;
  }
}

function saveModuleNode(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'module') return;
  const fenceLang = _moduleFenceLang(node);
  const content = fenceLang
    ? _restoreModuleFence(document.getElementById('moduleNodeContent')?.value || '', fenceLang)
    : (document.getElementById('moduleNodeContent')?.value || '');
  const moduleLabel = (GRAPH_MODULE_META[node.moduleKey] || {}).label || node.moduleKey || '模块';
  if (node.messageIndex >= 0) {
    const messages = _getChatHistory();
    const msg = messages[node.messageIndex];
    if (!msg) return;
    // 撤销点必须在改写 msg.content 之前记，且必须带 messages：这类模块的内容住在消息里、
    // 图状态一字不动，只比 state 的快照会被判重吞掉（见 _pushGraphUndo 的同异比对）。
    // 编辑前后逐字相同就不记——开编辑器直接按保存不该在历史里留一条空条目。
    if (_moduleTextChanged(_nodeContent(msg, node), content, fenceLang)) {
      _pushGraphUndo(true, { source: 'user', summary: '人工编辑：' + moduleLabel });
    }
    msg.content = _replaceModuleSection(msg.content, node.moduleKey, content);
    if (typeof window.updateChatHistoryMessage === 'function') {
      window.updateChatHistoryMessage(String(msg.timestamp || ''), () => msg);
    }
    if (typeof window.saveCurrentSession === 'function') window.saveCurrentSession();
  } else {
    // 自定义/配方模块：内容在 state.customNodes 里，状态变化本身就足以占一个版本
    if (_moduleTextChanged(node.content, content, fenceLang)) {
      _pushGraphUndo(false, { source: 'user', summary: '人工编辑：' + moduleLabel });
    }
    node.content = content;
    node.summary = content.slice(0, 120);
    // 人工定稿（T355）：弹窗保存即用户定稿，工作流整链跑动不再收编重写
    _markNodeHumanFinalized(node);
    _saveCustomNodes();
  }
  closeModuleNodeModal();
  renderGraphCanvas();
}

function createManualNode(nodeKind) {
  const option = MANUAL_NODE_OPTIONS.find(item => item.key === nodeKind);
  if (!option) return;
  _pushGraphUndo();
  const state = _graphState();
  state.customNodes = state.customNodes || [];
  const nodeId = option.key + '-custom-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  state.customNodes.push({
    id: nodeId,
    kind: option.kind,
    moduleKey: option.kind === 'module' || option.kind === 'hub' || option.kind === 'summary' || option.kind === 'note' ? option.key : '',
    manual: option.key === 'manual' || option.key === 'note' || option.key === 'relation' || option.key === 'source',
    title: '',
    content: '',
    status: 'empty',
    summary: '',
    analysis: '',
    analysisHash: '',
    inputHash: '',
    generatedAt: 0,
    requirements: '',
    busy: false,
    generated: false,
    maxItems: option.key === 'source' ? 5 : 0,
    items: [],
    edges: [],
    fileId: '',
    fileName: '',
    generatedNodeIds: [],
    category: '',
    formulas: [],
    x: addBlankNodePoint.x,
    y: addBlankNodePoint.y,
    depth: option.kind === 'user' ? 1 : (option.kind === 'answer' || option.kind === 'direct') ? 2 : (option.key === 'summary' || option.key === 'note' ? 4 : 3),
    targetAngle: 0,
    isRoot: false,
    messageIndex: -1,
    timestamp: Date.now(),
    pinned: false,
    fixedX: null,
    fixedY: null,
    customWidth: null,
    customHeight: null,
    w: 0,
    h: 0,
    vx: 0,
    vy: 0,
  });
  _consumePendingPortLink(state, nodeId);
  _saveGraphState(state);
  closeAddBlankNodeModal();
  renderGraphCanvas();
}

// 配方节点（P1，D-R3 覆盖层）：现有 kind 底座 + recipeId + 内嵌快照。
// 快照随节点落库（customNodes 整条透传：_normalizeGraphState / .pmu 导出导入 /
// Φ 指纹（customNodes 已含 recipeId）都不需要另开字段）——删配方不毁旧节点。
function createRecipeNode(recipeId, draftRecipe) {
  const recipe = draftRecipe || (typeof getUserRecipes === 'function' ? getUserRecipes() : []).find(item => item.id === recipeId);
  if (!recipe) {
    toastMsg('配方不存在或已删除');
    closeAddBlankNodeModal();
    return;
  }
  const embed = typeof recipeEmbedSnapshot === 'function' ? recipeEmbedSnapshot(recipe) : null;
  if (!embed) {
    toastMsg('配方数据不完整，无法创建');
    return;
  }
  const kindMap = { manual: 'answer', question: 'user' };
  const kind = kindMap[embed.base.kind] || embed.base.kind;
  _pushGraphUndo();
  const state = _graphState();
  state.customNodes = state.customNodes || [];
  const nodeId = 'recipe-custom-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  state.customNodes.push({
    id: nodeId,
    kind,
    moduleKey: '',
    manual: embed.base.kind === 'manual',
    recipeId: recipe.id,
    recipe: embed,
    label: kind === 'human_note' ? embed.name : '',
    content: '',
    status: 'empty',
    summary: '',
    analysis: '',
    analysisHash: '',
    inputHash: '',
    generatedAt: 0,
    requirements: '',
    busy: false,
    generated: false,
    maxItems: 0,
    items: [],
    edges: [],
    fileId: '',
    fileName: '',
    generatedNodeIds: [],
    category: '',
    formulas: [],
    x: addBlankNodePoint.x,
    y: addBlankNodePoint.y,
    depth: kind === 'user' ? 1 : kind === 'answer' ? 2 : (kind === 'summary' || kind === 'note' ? 4 : 3),
    targetAngle: 0,
    isRoot: false,
    messageIndex: -1,
    timestamp: Date.now(),
    pinned: false,
    fixedX: null,
    fixedY: null,
    customWidth: null,
    customHeight: null,
    w: 0,
    h: 0,
    vx: 0,
    vy: 0,
  });
  _consumePendingPortLink(state, nodeId);
  _saveGraphState(state);
  closeAddBlankNodeModal();
  renderGraphCanvas();
  return nodeId;
}

function deleteBlankNode(nodeId, pushUndo = true) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'blank') return;
  if (pushUndo) _pushGraphUndo();
  graphView.nodes = graphView.nodes.filter(item => item.id !== nodeId);
  delete graphView.nodeById[nodeId];
  graphView.edges = graphView.edges.filter(edge => edge.from !== nodeId && edge.to !== nodeId);
  const state = _graphState();
  state.customNodes = (state.customNodes || []).filter(item => item.id !== nodeId);
  state.connections = (state.connections || []).filter(edge => edge.from !== nodeId && edge.to !== nodeId);
  _saveGraphState(state);
  renderGraphCanvas();
}

function deleteCustomNode(nodeId, pushUndo = true) {
  const node = _findGraphNode(nodeId);
  if (!node || node.messageIndex >= 0) return;
  if (pushUndo) _pushGraphUndo();
  graphView.nodes = graphView.nodes.filter(item => item.id !== nodeId);
  delete graphView.nodeById[nodeId];
  graphView.edges = graphView.edges.filter(edge => edge.from !== nodeId && edge.to !== nodeId);
  const state = _graphState();
  state.customNodes = (state.customNodes || []).filter(item => item.id !== nodeId);
  state.connections = (state.connections || []).filter(edge => edge.from !== nodeId && edge.to !== nodeId);
  // 派生追问节点（sq- 反馈ts，由苏格拉底反馈自动落地）：不记墓碑的话下次构建会按反馈
  // 消息重新生成。复用 harnessDeleted（Φ 助手删除派生节点的既有墓碑，随 graphState 持久化）。
  if (String(nodeId).indexOf('sq-') === 0) {
    state.harnessDeleted = state.harnessDeleted || {};
    state.harnessDeleted[nodeId] = true;
  }
  _saveGraphState(state);
  renderGraphCanvas();
}

// ===== 总结类节点（AI 总结 / 我的总结 / 我的回答）的笔记本编辑模式 =====
// 全屏左右分栏（2026-10-10 ①）：左侧上游参考（画布同款渲染、逐路 <details> 可折叠），
// 右侧书写区（可选标题＋正文）。「汇聚后自己写」的完整动作在一个界面完成：看左写右。
// 上游料现取自 _collectUpstreamPath——与 AI 总结生成时看到的是同一份，进编辑器即最新。
// 此前形态是小弹窗＋纯 textarea（我的总结内联框只在空内容时出现），看不到上游。
function _notebookEditableKind(node) {
  // 问题节点（2026-12-12）：手建/端口预填的 user 卡也进笔记本——卡面只有一块小输入框，
  // 长问题改起来憋屈；笔记本有左上游参考＋大书写区，与总结类同款。消息派生的 user 卡
  // 由 editCustomNodeContent/saveCustomNodeContent 的 messageIndex 闸拒掉（正文在消息里，
  // 走全屏渲染态编辑改 Φ 覆盖）。
  return !!node && (node.kind === 'summary' || node.kind === 'note' || node.kind === 'direct' || (node.kind === 'answer' && node.manual) || node.kind === 'user');
}

// 笔记本编辑的历史摘要：品类名＋用户刚起的标题，历史面板里认得出改的是哪一颗
function _notebookEditLabel(node, nextTitle) {
  const kindLabel = node.kind === 'summary' ? 'AI 总结' : node.kind === 'note' ? '我的总结' : node.kind === 'direct' ? '直接回答' : node.kind === 'user' ? '问题' : '我的回答';
  const title = String(nextTitle || node.title || '').trim();
  return title ? kindLabel + '「' + title + '」' : kindLabel;
}

// 上游条目的显示名：与喂料标签同词表（graph-workflow-prompt.js），有标题用标题
function _notebookSourceLabel(item) {
  if (item.kind === 'user') return '问题';
  if (item.kind === 'note') return item.title || '我的总结';
  if (item.kind === 'summary') return 'AI 总结';
  if (item.kind === 'direct') return item.title || '直接回答';
  if (item.kind === 'relation') return '知识联系';
  if (item.kind === 'source') return '输入';
  if (item.kind === 'answer') return item.manual ? (item.title || '我的回答') : '问题分析';
  if (item.kind === 'hub') return '汇聚';
  if (item.kind === 'human_note') return '我的理解';
  if (item.kind === 'blank') return 'AI 生成空白';
  return ((typeof GRAPH_MODULE_META !== 'undefined' ? GRAPH_MODULE_META[item.module] : null) || {}).label || item.module || '上游节点';
}

function _notebookSourceHtml(item, index) {
  let text = String(item.content || item.summary || '');
  if ((item.kind === 'answer' || item.kind === 'summary' || item.kind === 'note') && typeof stripXmlTags === 'function') text = stripXmlTags(text);
  // parentId 与节点卡同款：上游内容里的苏格拉底「我来回答」按钮要能解析回父节点。
  // 渲染器缺失/抛错时降级纯转义——参考列宁可朴素也不能让整个编辑器开不出来
  let body = '';
  try {
    body = typeof renderMarkdown === 'function'
      ? renderMarkdown(text, { parentId: String(item.timestamp || ''), sourceModule: item.module || '' })
      : escapeHtml(text);
  } catch (e) {
    body = escapeHtml(text);
  }
  return '<details class="graph-notebook-src"' + (index === 0 ? ' open' : '') + '>'
    + '<summary><span class="graph-notebook-src-label">' + escapeHtml(_notebookSourceLabel(item)) + '</span></summary>'
    + '<div class="graph-notebook-src-body">' + body + '</div>'
    + '</details>';
}

// 参考列的富文本收尾：公式／mermaid／viz iframe 与节点卡同一批渲染器，各自守卫缺函数
function _renderNotebookRich(container) {
  if (!container) return;
  if (typeof renderMath === 'function') { try { renderMath(container); } catch (e) { /* 静态兜底 */ } }
  if (typeof renderMermaidInElement === 'function') { try { renderMermaidInElement(container).catch(() => {}); } catch (e) { /* 静态兜底 */ } }
  if (typeof _initVizIframes === 'function') { try { _initVizIframes(container); } catch (e) { /* 静态兜底 */ } }
}

function editCustomNodeContent(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.messageIndex >= 0 || !_notebookEditableKind(node)) return;
  closeModuleNodeModal();
  const title = node.kind === 'summary' ? '编辑：AI 总结' : node.kind === 'note' ? '编辑：我的总结' : node.kind === 'direct' ? '编辑：直接回答' : node.kind === 'user' ? '编辑：问题' : '编辑：我的回答';
  // 问题节点的标题只进全屏阅读标题（卡面正文始终是问题原文），别沿用「显示在节点上」的说明
  const titleHint = node.kind === 'user' ? '标题（可选，用于全屏阅读标题）' : '标题（可选，显示在节点上、喂给下游 AI）';
  // 剔除节点自身：_collectUpstreamPath 的生成语义含自身（重生成要能看到上一版，
  // backlog T5 拍板保留），参考列只看「接进来的」上游
  const upstream = (typeof _collectUpstreamPath === 'function' ? _collectUpstreamPath(node) : [])
    .filter(item => !(item.kind === node.kind && String(item.timestamp || '') === String(node.timestamp || '')));
  const srcHtml = upstream.length
    ? upstream.map((item, i) => _notebookSourceHtml(item, i)).join('')
    : '<div class="graph-notebook-empty">还没有接上游——回画布把要总结的节点连进来（拖线到本节点身上即可自动接入），再回来写</div>';
  const overlay = document.createElement('div');
  overlay.className = 'graph-notebook-overlay';
  overlay.innerHTML = '<div class="graph-notebook aurora-glass aurora-glass--panel">'
    + '<div class="graph-notebook-head"><span>' + escapeHtml(title) + '</span><button onclick="closeModuleNodeModal()" title="关闭（不保存）">×</button></div>'
    + '<div class="graph-notebook-body">'
    + '<div class="graph-notebook-src-col"><div class="graph-notebook-col-title">上游参考</div>' + srcHtml + '</div>'
    + '<div class="graph-notebook-edit-col">'
    + '<label for="customNodeTitleBox">' + titleHint + '</label>'
    + '<input id="customNodeTitleBox" type="text" maxlength="24" placeholder="给这个节点起个名字" value="' + escapeHtml(node.title || '') + '">'
    + '<label for="customNodeContentBox">内容</label>'
    + '<textarea id="customNodeContentBox" rows="16">' + escapeHtml(node.content || '') + '</textarea>'
    + '<div class="graph-notebook-actions">'
    + '<button class="graph-notebook-save" data-mact="custom-save" data-node-id="' + escapeHtml(node.id) + '">保存</button>'
    + '<button onclick="closeModuleNodeModal()">取消</button>'
    + '</div></div></div></div>';
  overlay.addEventListener('pointerdown', ev => { if (ev.target === overlay) closeModuleNodeModal(); });
  document.body.appendChild(overlay);
  moduleNodeModalOverlay = overlay;
  const contentBox = document.getElementById('customNodeContentBox');
  if (contentBox && typeof contentBox.focus === 'function') contentBox.focus();
  _renderNotebookRich(overlay);
}

function saveCustomNodeContent(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.messageIndex >= 0 || !_notebookEditableKind(node)) return;
  const titleBox = document.getElementById('customNodeTitleBox');
  const nextTitle = titleBox && titleBox.value ? String(titleBox.value).trim().slice(0, 24) : '';
  const nextContent = document.getElementById('customNodeContentBox')?.value || '';
  // 笔记本模式（AI 总结/我的总结/我的回答）：内容编辑也要占一个撤销点，否则改写
  // 在历史面板与 Ctrl+Z 里都看不见（2026-10-16 用户实测）
  if (nextTitle !== (node.title || '') || nextContent !== (node.content || '')) {
    _pushGraphUndo(false, { source: 'user', summary: '人工编辑：' + _notebookEditLabel(node, nextTitle) });
  }
  node.title = nextTitle;
  node.content = nextContent;
  node.summary = _graphSummary(node.content);
  // 人工定稿（T355）：置 done＋同步 inputHash＋打 humanDone，全部开始不再收编
  _markNodeHumanFinalized(node);
  _saveCustomNodes();
  closeModuleNodeModal();
  renderGraphCanvas();
}

// 人工定稿标记（T355）：四条内容编辑路（模块弹窗/笔记本弹窗/卡内 textarea/粘贴）
// 统一在保存时打 humanDone——「全部开始」与整链跑动都跳过这颗节点（语义同 manual
// 家族），上游重生成导致的 hash 失配也不再触发重写；只有节点自己的显式重生成
// （修订面板/从头生成）才会换掉内容。空内容不算定稿（工作流口径里空节点仍待生成）。
function _markNodeHumanFinalized(node) {
  if (!node || node.messageIndex >= 0) return;
  if (!(node.content || '').trim()) { node.humanDone = false; return; }
  node.status = 'done';
  node.humanDone = true;
  // inputHash 同步到当前上游：上游未变时旧三连判定本来就豁免，上游变了之后由
  // humanDone 接管豁免，两个条件不再互相掣肘
  if (typeof _nodeInputHash === 'function') {
    try { node.inputHash = _nodeInputHash(node); } catch (e) { /* 保持原值 */ }
  }
}

// 「AI 总结 ⇄ 我的总结」互转（backlog #268，2026-10-29 用户拍板双向都做）。
// 这两个是同一套笔记本卡的两个身位：卡面标题、颜色、纸纹材质、编辑钮、是否进工作流
// 全部从 kind/manual 现场推导，所以转换＝一次纯数据改动——内容、标题、连线、位置全不动，
// 渲染层自动换身份。两个方向各自沿用现成机制，不新开旁路：
//   → 我的总结：走 T355 定稿路径（置 done＋同步 inputHash＋打 humanDone），
//     此后「全部开始」与整链跑动都不再改写它，语义与手动编辑保存完全一致；
//   → AI 总结：清掉 humanDone 与 inputHash——下次「全部开始」重写一次（旧文字已在
//     版本账里，‹ › 可切回），生成完 inputHash 自动同步，之后上游不变就不再跑。
// 门控在右键菜单侧判定（仅这两类、非配方节点、不在生成中），这里再兜一次：
// Φ/脚本等绕过菜单的入口同样不能把配方节点转成失联的裸 kind。
function convertSummaryNodeKind(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.messageIndex >= 0) return false;
  if (node.kind !== 'summary' && node.kind !== 'note') return false;
  // 配方节点的类型由配方底座决定（kind 与内嵌快照必须同源），转了就和配方失联
  if (node.recipeId) return false;
  if (node.busy || node.status === 'running') return false;
  const toNote = node.kind === 'summary';
  _pushGraphUndo(false, {
    source: 'user',
    summary: toNote ? '转为我的总结' : '转为 AI 总结',
  });
  node.kind = toNote ? 'note' : 'summary';
  // 这两类的 moduleKey 与 kind 同值（createManualNode 按 option.key 写入），
  // 而 _nodeInputHash 前缀含 moduleKey——两处一起换才不会留下错位身份
  node.moduleKey = node.kind;
  node.manual = toNote;
  if (toNote) {
    _markNodeHumanFinalized(node);
  } else {
    node.humanDone = false;
    node.inputHash = '';
    node.status = (node.content || '').trim() ? 'done' : 'empty';
  }
  _saveCustomNodes();
  renderGraphCanvas();
  if (typeof showToast === 'function') {
    showToast(toNote
      ? '已转为我的总结：工作流不再改写它'
      : '已转为 AI 总结：下次「全部开始」会重写一次，旧内容可在版本里切回');
  }
  return true;
}

function updateCustomNodeContent(nodeId, value) {
  const node = _findGraphNode(nodeId);
  if (!node || node.messageIndex >= 0) return;
  // 手建模块卡上直填内容＝用户自己在写自己看，天然算「点开过」，不挂未读角标
  if (node.kind === 'module') _markModuleOpened(nodeId);
  const next = String(value || '');
  // 卡内 textarea 失焦即存：变了才记撤销点（没变时记了也会被同异比对吞掉）
  if (next !== (node.content || '')) {
    _pushGraphUndo(false, { source: 'user', summary: '编辑节点内容' });
  }
  node.content = next;
  node.summary = _graphSummary(node.content);
  // 粘贴/卡内直改同为人工定稿（T355）：此前这条路不记账，工作流一律收编重写
  _markNodeHumanFinalized(node);
  const state = _graphState();
  state.customNodes = graphView.nodes
    .filter(item => item.messageIndex < 0 && GRAPH_CUSTOM_NODE_KINDS.includes(item.kind))
    .map(item => ({ ...item }));
  _saveGraphState(state);
}

// ===== 节点全屏阅读（2026-10-10 ⑦）：内容节点头部两枚纯图标钮＝本页全屏＋新窗口全屏 =====
// 与交互可视化卡的工具栏同权：本页走全屏遮罩（同笔记本玻璃配方），新窗口走
// sessionStorage + content-preview.html（同 viz-preview.html 的 sandbox 沙箱模型）。
// 按钮不带中文文字（hover title 兜底）；标题词表与笔记本参考列同源。

function _nodeFsTitle(node) {
  if (node.title) return node.title;
  if (node.kind === 'user') return '问题';
  if (node.kind === 'summary') return 'AI 总结';
  if (node.kind === 'note') return '我的总结';
  if (node.kind === 'answer') return node.manual ? '我的回答' : '问题分析';
  if (node.kind === 'human_note') return '我的理解';
  if (node.kind === 'relation') return '知识联系';
  if (node.kind === 'source') return '输入';
  if (node.kind === 'hub') return '汇聚';
  if (node.kind === 'module') {
    return ((typeof GRAPH_MODULE_META !== 'undefined' && GRAPH_MODULE_META[node.moduleKey]) || {}).label || '模块内容';
  }
  return node.label || '节点内容';
}

// 全屏正文取材：AI 回答吃全量原文（「展开全文」同款，不吃卡上摘要预览），模块吃
// 解析后的分节文本，其余吃自有 content。空串＝无内容可看（头部按钮由渲染侧同判据隐藏）
function _nodeFsSourceText(node, message) {
  if (!node) return '';
  if (node.kind === 'answer' && !node.manual && node.messageIndex >= 0) {
    return typeof _graphAnswerExpandRaw === 'function' ? (_graphAnswerExpandRaw(node, message) || '') : '';
  }
  if (node.kind === 'module') {
    return typeof _nodeContent === 'function' ? (_nodeContent(message, node) || '') : (node.content || '');
  }
  // 问题节点（2026-12-12）：消息派生的根/追问节点正文住在消息里（没有 node.content），
  // 手建/端口预填卡个别把文本落在 label 上。旧口径只读 node.content，这类问题节点
  // 因此不挂全屏钮、全屏层也开不出正文。按 _nodeContent（含 Φ 覆盖）取，再回落 label。
  if (node.kind === 'user') {
    const text = typeof _nodeContent === 'function' ? (_nodeContent(message, node) || '') : (node.content || '');
    return text || node.label || '';
  }
  // 空白节点（2026-10-24 T402）：全屏正文与卡面同口径剥 XML 分节，全屏里不该出现标签
  if (node.kind === 'blank') {
    return typeof _cleanBlankNodeContent === 'function'
      ? _cleanBlankNodeContent(node, node.content || '')
      : (node.content || '');
  }
  return node.content || '';
}

// 阅读页明暗（2026-11-14）：用户在新窗口里手动切过就认他的选择（由同源外壳落盘，见
// content-preview.html），没切过跟随主应用。存的是 {theme, app}——app 记「当时主应用是
// 什么明暗」，用户之后换过全站主题就不再套用它，自动回到跟随（否则会变成改不回来的坑）。
// localStorage 读不到（隐私模式/被禁）也回落跟随。
function _nodeFsReaderTheme() {
  const appTheme = _nodeFsAppTheme();
  try {
    const key = typeof STORAGE_KEY_READER_THEME !== 'undefined' ? STORAGE_KEY_READER_THEME : 'phymathia_reader_theme';
    const raw = localStorage.getItem(key);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && (saved.theme === 'light' || saved.theme === 'dark') && saved.app === appTheme) {
        return saved.theme;
      }
    }
  } catch (e) { /* 解析失败或存储不可用：回落跟随主应用 */ }
  return appTheme;
}

// 字数／预计时长（2026-11-15）：与新窗口阅读页同口径——按 380 字/分钟，≤240 字不挂
function _nodeFsReadingMeta(text) {
  const n = String(text || '').replace(/\s+/g, '').length;
  if (n < 240) return '';
  return n + ' 字 · 约 ' + Math.max(1, Math.round(n / 380)) + ' 分钟';
}

// 主应用当前明暗（桩环境没有真 DOM 时按深色，绝不抛错——冒烟与 viewer 老调用都走这条）
function _nodeFsAppTheme() {
  try {
    if (typeof document !== 'undefined' && document.documentElement
      && document.documentElement.getAttribute('data-theme') === 'light') return 'light';
  } catch (e) { /* 无 DOM：深色 */ }
  return 'dark';
}

// 头部全屏钮（渲染侧注入点：_customNodeHeaderHtml 与 _renderNodeHtml 内联头部）。
// viz 模块不注入——它的卡片工具栏本就自带全屏/新窗口，重复挂两份反而混乱
function _nodeFsTogglesHtml(node, message) {
  const text = String(_nodeFsSourceText(node, message) || '');
  if (!text.trim()) return '';
  if (node.kind === 'module' && node.moduleKey === 'viz') return '';
  const expandIcon = (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.expand) || '⛶';
  const externalIcon = (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.external) || '↗';
  return '<button class="graph-node-fs-toggle" data-act="fs-open" data-node-id="' + escapeHtml(node.id) + '" title="本页全屏">' + expandIcon + '</button>'
    + '<button class="graph-node-fs-toggle" data-act="fs-newwin" data-node-id="' + escapeHtml(node.id) + '" title="新窗口全屏">' + externalIcon + '</button>';
}

let nodeFsOverlay = null;

function closeNodeFullscreen() {
  // 渲染态编辑守卫（2026-11-18）：编辑中有未保存改动先拦下（Esc/×/点遮罩都从这过），
  // 干净则顺手收会话放行——不许一层关掉了、页面背后还挂着个编辑会话
  if (typeof _nodeFsEditCloseGuard === 'function' && _nodeFsEditCloseGuard()) return;
  // 划词浮条挂在 overlay 上，随层一起移除；状态在这单点收（Esc capture 先收浮条
  // 的路径也是走 _nodeFsHideBar，见 node-fs-toolbar.js）
  if (typeof _nodeFsHideBar === 'function') _nodeFsHideBar();
  if (nodeFsOverlay) {
    nodeFsOverlay.remove();
    nodeFsOverlay = null;
  }
}

// 渲染器缺失/抛错时降级纯转义——全屏层可以朴素，不能开不出来（同笔记本参考列口径）
function _nodeFsRenderedHtml(text, ctx) {
  try {
    return typeof renderMarkdown === 'function' ? renderMarkdown(text, ctx) : escapeHtml(text);
  } catch (e) {
    return escapeHtml(text);
  }
}

function openNodeFullscreen(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node) return;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const text = _nodeFsSourceText(node, message);
  if (!String(text || '').trim()) return;
  _markModuleOpened(nodeId);
  closeModuleNodeModal();
  closeNodeFullscreen();
  const externalIcon = (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.external) || '↗';
  const editIcon = (typeof UI_ICON_SVG !== 'undefined' && UI_ICON_SVG.pencil) || '✎';
  const overlay = document.createElement('div');
  overlay.className = 'graph-node-fs-overlay';
  overlay.innerHTML = '<div class="graph-node-fs aurora-glass aurora-glass--panel">'
    + '<div class="graph-node-fs-head"><span class="graph-node-fs-title">' + escapeHtml(_nodeFsTitle(node)) + '</span>'
    + '<span class="graph-node-fs-meta">' + escapeHtml(_nodeFsReadingMeta(text)) + '</span>'
    + '<span class="graph-node-fs-head-actions">'
    // 渲染态编辑（2026-11-18）：资格闸在 node-fs-edit.js（与划词加粗同闸＋blank 排除）
    + (typeof _nodeFsEditAvailable === 'function' && _nodeFsEditAvailable(node)
      ? '<button type="button" data-mact="fs-edit" data-node-id="' + escapeHtml(node.id) + '" title="编辑正文">' + editIcon + '</button>'
      : '')
    + '<button type="button" data-mact="fs-newwin" data-node-id="' + escapeHtml(node.id) + '" title="新窗口全屏">' + externalIcon + '</button>'
    + '<button type="button" onclick="closeNodeFullscreen()" title="关闭（Esc）">×</button>'
    + '</span>'
    + '<span class="graph-node-fs-progress" aria-hidden="true"><span></span></span></div>'
    + '<div class="graph-node-fs-body"><div class="graph-node-fs-content">'
    + _nodeFsRenderedHtml(text, { parentId: String((message && message.timestamp) || node.timestamp || ''), sourceModule: node.moduleKey || '' })
    + '</div></div></div>';
  overlay.addEventListener('pointerdown', ev => { if (ev.target === overlay) closeNodeFullscreen(); });
  // 阅读进度（2026-11-15）：本层正文列自己滚，细条跟着它走。桩环境（冒烟）没有
  // querySelector/style，逐级守一下——真实浏览器成立即生效
  const fsScroller = typeof overlay.querySelector === 'function' ? overlay.querySelector('.graph-node-fs-body') : null;
  const fsBar = typeof overlay.querySelector === 'function' ? overlay.querySelector('.graph-node-fs-progress > span') : null;
  if (fsScroller && fsBar && fsBar.style && typeof fsScroller.addEventListener === 'function') {
    fsScroller.addEventListener('scroll', () => {
      const max = fsScroller.scrollHeight - fsScroller.clientHeight;
      const p = max > 4 ? Math.min(1, Math.max(0, fsScroller.scrollTop / max)) : 0;
      fsBar.style.transform = 'scaleX(' + p.toFixed(4) + ')';
    }, { passive: true });
  }
  // 划词快捷工具（node-fs-toolbar.js）：浮条挂本层，动作落回这个节点。
  // dataset 沙箱桩可能没有（recipes 的全屏用例），守一下
  if (overlay.dataset) {
    overlay.dataset.nodeFsId = String(node.id || '');
    overlay.dataset.nodeFsTitle = _nodeFsTitle(node);
  }
  document.body.appendChild(overlay);
  nodeFsOverlay = overlay;
  _renderNotebookRich(overlay);
  if (typeof attachNodeFsSelectionBar === 'function') attachNodeFsSelectionBar(overlay);
}

// 新窗口全屏：主应用内先把内容渲染成静态 HTML（公式同步、mermaid 等 promise、viz iframe
// srcdoc 全部落定）再序列化，预览页零渲染逻辑、只负责沙箱展示
async function openNodeNewWindow(nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node) return;
  const messages = typeof _getChatHistory === 'function' ? _getChatHistory() : [];
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const text = _nodeFsSourceText(node, message);
  if (!String(text || '').trim()) return;
  _markModuleOpened(nodeId);
  const title = _nodeFsTitle(node);
  const holder = document.createElement('div');
  holder.className = 'graph-node-fs-offscreen';
  holder.innerHTML = _nodeFsRenderedHtml(text, { parentId: String((message && message.timestamp) || node.timestamp || ''), sourceModule: node.moduleKey || '' });
  document.body.appendChild(holder);
  if (typeof renderMath === 'function') { try { renderMath(holder); } catch (e) { /* 静态兜底 */ } }
  if (typeof renderMermaidInElement === 'function') { try { await renderMermaidInElement(holder); } catch (e) { /* 静态兜底 */ } }
  // force：离屏 holder 永不进视口，序列化读的是 innerHTML——srcdoc 必须无视
  // T375 视口门控同步落定，否则预览页里 viz 全是空壳
  if (typeof _initVizIframes === 'function') { try { _initVizIframes(holder, { force: true }); } catch (e) { /* 静态兜底 */ } }
  const contentHtml = holder.innerHTML;
  // 划词工具桥（2026-10-25）：同源预览页带一次性 token，追问/收藏公式/查找过桥回
  // 主应用执行；file:// 单文件（blob 直开，无同源 shell 中转）只留复制与复制为引用。
  // 没编进 node-fs-toolbar.js 的环境（viewer 家族）ctx 不造，页面与旧行为完全一致
  const isFile = typeof location !== 'undefined' && location.protocol === 'file:';
  // 渲染态编辑（2026-11-20）：桥在、资格闸过、且序列化器对这篇内容能原样拼回，才给铅笔。
  // 入场往返校验就在这份离屏 holder 上跑——它和预览页 .cp-body 是同一份 innerHTML，签名
  // 等价；srcSig 是开窗时原文指纹，保存时过桥对账，开窗后原文变过就拒整篇覆盖。
  // typeof 守卫：没编进编辑模块的环境（viewer 家族/老调用）铅笔自然缺席
  let editable = false;
  let srcSig = '';
  if (!isFile
    && typeof _nodeFsEditAvailable === 'function' && _nodeFsEditAvailable(node)
    && typeof _nodeFsSerializeContent === 'function'
    && typeof _nodeFsEditRoundTripDiff === 'function'
    && !_nodeFsEditRoundTripDiff(text, _nodeFsSerializeContent(holder))
    && typeof _nodeFsEditSrcSig === 'function') {
    editable = true;
    srcSig = _nodeFsEditSrcSig(text);
  }
  holder.remove();
  // readonly 随快照带进预览页：查阅模式下预览浮条不亮「追问」（startQuestionWorkflow
  // 在主应用侧还会再拦一道，双保险）
  const ro = typeof phyIsReadonly === 'function' && phyIsReadonly();
  // 阅读页跟随主应用明暗（2026-11-14 推翻 10-14 的「深色定版」）：手动切过按用户的
  // 选择，没切过读 html[data-theme]；viewer 家族不经过这里，行为不变
  const theme = _nodeFsReaderTheme();
  let ctx = null;
  if (typeof _buildNodeFsPreviewScript === 'function') {
    ctx = isFile
      ? { nodeId: String(node.id || ''), title: String(title || ''), bridge: false, readonly: ro, theme: theme }
      : { nodeId: String(node.id || ''), title: String(title || ''), bridge: true, token: _nodeFsMintPreviewToken(), readonly: ro, theme: theme, editable: editable, srcSig: srcSig };
  } else {
    // 没编进桥模块的环境（老调用）：仍要把主题带过去，页面着色才对
    ctx = { theme: theme };
  }
  const page = _buildContentPreviewPage(title, contentHtml, ctx);
  // file:// 单文件场景：没有同源预览页可跳，Blob URL 直开（同 openVizNewTab 先例；
  // 外链 katex css 会静默失载，数学退化为行内文本，可接受）
  if (isFile) {
    try {
      const url = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
      const win = window.open(url, '_blank');
      if (!win && typeof showToast === 'function') showToast('浏览器拦截了弹出窗口，请允许弹窗后重试');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      if (typeof showToast === 'function') showToast('新窗口打开失败');
    }
    return;
  }
  // 交接键按 token 分键（486 串窗）：渲染管线有 await 点，快速连开两扇时后开的
  // setItem 会覆盖先开的还没被读走的静态单键——跨标签 sessionStorage 复制时机各
  // 浏览器又不一致（utopia.js 同款实测），先开的标签页可能拿到后一份内容，页里
  // 烤着的 token/nodeId 跟着错，加粗/追问全落到别的节点。每窗一枚键 + token 写在
  // URL 上（window.open 那一刻唯一可靠的逐窗通道），两扇窗各读各的，物理上串不了。
  // 没桥的环境（viewer 家族）也照样分键：本地现造一枚即可，只求唯一不求可回查。
  const handoffToken = (ctx && typeof ctx.token === 'string' && ctx.token)
    ? ctx.token
    : 'cp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  const handoffKey = 'phymathia_content_preview_' + handoffToken;
  const handoffThemeKey = 'phymathia_content_preview_theme_' + handoffToken;
  try {
    sessionStorage.setItem(handoffKey, page);
    // 外壳 content-preview.html 先于 srcdoc 绘制，靠这枚键决定首帧底色（避免浅色主题闪一下深底）
    sessionStorage.setItem(handoffThemeKey, theme);
  } catch (e) {
    // 内容/主题两枚键都可能落了一半：进分支就一起收掉，别给同标签页留孤儿键吃配额
    try { sessionStorage.removeItem(handoffKey); sessionStorage.removeItem(handoffThemeKey); } catch (e2) {}
    if (typeof showToast === 'function') showToast('内容过大，无法在新窗口打开');
    return;
  }
  // 先登记桥上下文再开窗（开窗成功后补 win 引用；页面脚本起跑晚于这段同步代码）
  if (ctx && typeof _setNodeFsPreviewCtx === 'function') {
    _setNodeFsPreviewCtx({
      token: ctx.token,
      nodeId: ctx.nodeId,
      sessionId: (typeof currentSessionId !== 'undefined' && currentSessionId) || '',
      title: ctx.title,
      win: null,
    });
  }
  const win = window.open('/content-preview.html?t=' + encodeURIComponent(handoffToken), '_blank');
  if (!win) {
    if (typeof _setNodeFsPreviewCtx === 'function') _setNodeFsPreviewCtx(null);
    try { sessionStorage.removeItem(handoffKey); sessionStorage.removeItem(handoffThemeKey); } catch (e2) {}
    if (typeof showToast === 'function') showToast('浏览器拦截了弹出窗口，请允许弹窗后重试');
  } else if (typeof _attachNodeFsPreviewWin === 'function') {
    // 补绑带上 token：连开两扇时「第一个没绑窗的槽」可能是别人的（后登记的先开窗），
    // 按 token 认自己的槽，窗绑错槽后动作照样串（2026-11-19）
    _attachNodeFsPreviewWin(win, ctx && ctx.token);
  }
}

// ===== 新窗口阅读页（2026-11-14 观感重构：推翻「深色定版」，改为跟随主应用明暗）=====
// 两套色板共用同一副排版骨架：深色走极光深底＋冷白字，浅色走暖纸底＋墨字（与主应用
// --bg-panel/--accent 同调）。所有颜色收在 --cp-* 令牌里，DOM 与脚本不写死色值。
// 内容是主应用渲染管线已 sanitize 的静态 HTML，页面内不做任何内容渲染，只挂阅读辅助
// （滚动进度、字数/时长、回到顶部）。

const CONTENT_PREVIEW_STYLE = `
*,*::before,*::after{box-sizing:border-box;}
:root{
  --cp-measure:748px;
  --cp-bg:#080d20;
  --cp-head-bg:rgba(8,13,32,.62);
  --cp-grid:rgba(139,147,184,.055);
  --cp-aur1:rgba(74,158,255,.20);
  --cp-aur2:rgba(109,40,217,.16);
  --cp-aur3:rgba(15,118,110,.18);
  --cp-ink:#e8eeff;
  --cp-ink-2:#c6cfe8;
  --cp-ink-strong:#f4f8ff;
  --cp-mute:#8b93b8;
  --cp-line:rgba(139,147,184,.22);
  --cp-line-soft:rgba(139,147,184,.11);
  --cp-surface:rgba(15,21,48,.55);
  --cp-chip-bg:rgba(139,147,184,.14);
  --cp-bar-bg:rgba(15,21,48,.92);
  --cp-input-bg:rgba(9,13,32,.6);
  --cp-code-bg:rgba(139,147,184,.15);
  --cp-pre-bg:rgba(9,14,32,.62);
  --cp-accent:#6fb2ff;
  --cp-accent-2:#5eead4;
  --cp-primary:#0e74e9;
  --cp-primary-hover:#2b86f2;
  --cp-focus:rgba(94,234,212,.55);
  --cp-shadow:rgba(2,6,23,.5);
  --cp-glow:0 18px 48px rgba(2,6,23,.45);
  --cp-sel:rgba(94,234,212,.28);
  color-scheme:dark;
}
html[data-theme="light"]{
  --cp-bg:#f8f3ea;
  --cp-head-bg:rgba(250,246,238,.74);
  --cp-grid:rgba(160,145,120,.10);
  --cp-aur1:rgba(251,191,36,.28);
  --cp-aur2:rgba(232,168,124,.20);
  --cp-aur3:rgba(147,166,232,.16);
  --cp-ink:#2a2418;
  --cp-ink-2:#4a4133;
  --cp-ink-strong:#1f1a11;
  --cp-mute:#7d6f59;
  --cp-line:rgba(160,145,120,.34);
  --cp-line-soft:rgba(160,145,120,.18);
  --cp-surface:rgba(255,252,246,.72);
  --cp-chip-bg:rgba(160,145,120,.14);
  --cp-bar-bg:rgba(255,252,246,.94);
  --cp-input-bg:rgba(255,255,255,.9);
  --cp-code-bg:rgba(139,120,90,.14);
  --cp-pre-bg:rgba(255,253,248,.88);
  --cp-accent:#8b6914;
  --cp-accent-2:#a07828;
  --cp-primary:#8b6914;
  --cp-primary-hover:#a07828;
  --cp-focus:rgba(139,105,20,.5);
  --cp-shadow:rgba(120,100,70,.16);
  --cp-glow:0 18px 40px rgba(120,100,70,.14);
  --cp-sel:rgba(214,168,70,.30);
  color-scheme:light;
}
html,body{margin:0;padding:0;min-height:100%;}
html{scrollbar-color:var(--cp-line) transparent;scrollbar-width:thin;}
body{
  background-color:var(--cp-bg);
  background-image:
    radial-gradient(64% 42% at 12% -8%,var(--cp-aur1),transparent 62%),
    radial-gradient(52% 36% at 92% -4%,var(--cp-aur2),transparent 58%),
    radial-gradient(78% 52% at 76% 104%,var(--cp-aur3),transparent 62%);
  background-attachment:fixed;
  background-repeat:no-repeat;
  color:var(--cp-ink-2);
  font-family:"Segoe UI","Microsoft YaHei",system-ui,-apple-system,sans-serif;
  -webkit-font-smoothing:antialiased;
  text-rendering:optimizeLegibility;
}
/* 细网格只在上半场显影：给整片渐变一个「纸面/图纸」的触感，不抢正文 */
body::before{
  content:'';position:fixed;inset:0;z-index:0;pointer-events:none;
  background-image:
    linear-gradient(to right,var(--cp-grid) 1px,transparent 1px),
    linear-gradient(to bottom,var(--cp-grid) 1px,transparent 1px);
  background-size:64px 64px;
  -webkit-mask-image:radial-gradient(120% 82% at 50% -6%,#000 0%,rgba(0,0,0,.42) 46%,transparent 80%);
  mask-image:radial-gradient(120% 82% at 50% -6%,#000 0%,rgba(0,0,0,.42) 46%,transparent 80%);
}
/* ---------- 吸顶头条 ---------- */
.cp-head{
  position:sticky;top:0;z-index:20;
  display:flex;align-items:center;gap:10px;
  height:54px;padding:0 24px;
  font-size:13px;color:var(--cp-mute);
  background:var(--cp-head-bg);
  border-bottom:1px solid var(--cp-line-soft);
  -webkit-backdrop-filter:blur(16px) saturate(150%);
  backdrop-filter:blur(16px) saturate(150%);
  transition:box-shadow .22s ease,border-color .22s ease;
}
.cp-head.is-scrolled{box-shadow:0 14px 34px -24px var(--cp-shadow);border-bottom-color:var(--cp-line);}
.cp-dot{
  width:9px;height:9px;border-radius:50%;flex:none;
  background:radial-gradient(circle at 30% 30%,var(--cp-accent-2),var(--cp-primary));
  box-shadow:0 0 0 3px color-mix(in srgb,var(--cp-accent-2) 14%,transparent),
             0 0 10px color-mix(in srgb,var(--cp-accent-2) 40%,transparent);
}
.cp-brand{color:var(--cp-ink);font-weight:600;font-size:12.5px;letter-spacing:.06em;flex:none;}
.cp-sep{width:1px;height:12px;background:var(--cp-line);flex:none;}
.cp-title{
  flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--cp-ink);font-weight:600;font-size:13.5px;letter-spacing:.005em;
}
.cp-meta{
  flex:none;padding:3px 10px;border-radius:999px;
  border:1px solid var(--cp-line-soft);background:var(--cp-chip-bg);
  color:var(--cp-mute);font-size:11.5px;letter-spacing:.03em;white-space:nowrap;
  font-variant-numeric:tabular-nums;
}
.cp-meta:empty{display:none;}
/* 页内明暗开关：切换写进 --cp-* 令牌，与主应用主题互不影响 */
.cp-theme{
  flex:none;width:28px;height:28px;display:grid;place-items:center;padding:0;
  border:1px solid transparent;border-radius:9px;background:transparent;
  color:var(--cp-mute);cursor:pointer;
  transition:color .15s ease,background .15s ease,border-color .15s ease;
}
.cp-theme:hover{color:var(--cp-accent);background:var(--cp-chip-bg);border-color:var(--cp-line);}
.cp-theme svg{width:15px;height:15px;display:block;}
.cp-theme .cp-i-sun{display:none;}
html[data-theme="dark"] .cp-theme .cp-i-sun{display:block;}
html[data-theme="dark"] .cp-theme .cp-i-moon{display:none;}
.cp-progress{position:absolute;left:0;right:0;bottom:-1px;height:2px;overflow:hidden;}
.cp-progress>span{
  display:block;height:100%;width:100%;transform:scaleX(0);transform-origin:0 50%;
  background:linear-gradient(90deg,var(--cp-accent),var(--cp-accent-2));
  transition:transform .12s linear;border-radius:0 2px 2px 0;
}
/* ---------- 正文骨架 ---------- */
.cp-body{
  position:relative;z-index:1;
  max-width:var(--cp-measure);margin:0 auto;
  padding:44px 30px 46px;
  font-size:16.5px;line-height:1.86;letter-spacing:.008em;color:var(--cp-ink-2);
  animation:cp-rise .5s cubic-bezier(.22,.8,.36,1) both;
}
@keyframes cp-rise{from{opacity:0;transform:translateY(10px);}}
.cp-body h1,.cp-body h2,.cp-body h3,.cp-body h4,.cp-body h5,.cp-body h6{
  color:var(--cp-ink);font-weight:650;line-height:1.36;letter-spacing:-.008em;
  margin:1.9em 0 .62em;
}
.cp-body h1{font-size:1.72em;margin-top:1.5em;}
.cp-body h2{font-size:1.32em;position:relative;padding-left:.62em;}
.cp-body h3{font-size:1.12em;}
.cp-body h4{font-size:1em;}
.cp-body h5,.cp-body h6{font-size:.95em;color:var(--cp-mute);}
.cp-body h1:first-child,.cp-body h2:first-child{margin-top:0;}
/* h2 左侧 accent 短棒：给密集小标题一个节奏锚点（同全屏层标题短棒配方） */
.cp-body h2::before{
  content:'';position:absolute;left:0;top:.18em;bottom:.18em;width:3px;border-radius:999px;
  background:linear-gradient(180deg,var(--cp-accent),color-mix(in srgb,var(--cp-accent) 18%,transparent));
}
.cp-body p{margin:.85em 0;}
/* 首段导语：略大一号＋提亮，读长文时先给一个落脚点 */
.cp-body>p:first-of-type{font-size:1.06em;line-height:1.8;color:var(--cp-ink);}
.cp-body strong,.cp-body b{color:var(--cp-ink-strong);font-weight:650;}
.cp-body a{
  color:var(--cp-accent);text-decoration:underline;text-decoration-thickness:1px;
  text-underline-offset:3px;text-decoration-color:color-mix(in srgb,var(--cp-accent) 45%,transparent);
  transition:text-decoration-thickness .15s ease,text-decoration-color .15s ease;
}
.cp-body a:hover{text-decoration-thickness:2px;text-decoration-color:currentColor;}
.cp-body ul,.cp-body ol{margin:.75em 0;padding-left:1.35em;}
.cp-body li{margin:.34em 0;}
.cp-body li::marker{color:var(--cp-accent);}
.cp-body ul ul,.cp-body ol ol,.cp-body ul ol,.cp-body ol ul{margin:.2em 0;}
.cp-body dt{color:var(--cp-ink);font-weight:600;}
.cp-body dd{margin:.2em 0 .6em 1.2em;}
.cp-body blockquote{
  margin:1.1em 0;padding:12px 18px;
  border-left:2px solid color-mix(in srgb,var(--cp-accent) 60%,transparent);
  border-radius:0 12px 12px 0;background:var(--cp-surface);color:var(--cp-ink-2);
}
.cp-body blockquote p{margin:.35em 0;}
.cp-body code{
  font-family:ui-monospace,"Cascadia Mono",Consolas,"Courier New",monospace;
  font-size:.88em;background:var(--cp-code-bg);border-radius:5px;padding:.12em .38em;
}
.cp-body pre{
  margin:1.05em 0;padding:14px 16px;overflow:auto;
  background:var(--cp-pre-bg);border:1px solid var(--cp-line-soft);border-radius:12px;
  font-size:13.5px;line-height:1.72;
  box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 4%,transparent);
}
.cp-body pre code{background:transparent;padding:0;font-size:inherit;}
.cp-body table{
  display:block;width:100%;margin:1.15em 0;overflow-x:auto;
  border:1px solid var(--cp-line-soft);border-radius:12px;
  border-collapse:separate;border-spacing:0;font-size:.94em;
}
.cp-body thead th{background:var(--cp-chip-bg);color:var(--cp-ink);font-weight:600;}
.cp-body th,.cp-body td{
  padding:9px 14px;text-align:left;vertical-align:top;
  border-bottom:1px solid var(--cp-line-soft);
}
.cp-body tbody tr:last-child td{border-bottom:0;}
.cp-body img{max-width:100%;height:auto;border-radius:10px;box-shadow:var(--cp-glow);vertical-align:middle;}
.cp-body hr{margin:2.1em 0;border:0;height:1px;background:linear-gradient(90deg,transparent,var(--cp-line),transparent);}
.cp-body figure{margin:1.2em 0;}
.cp-body figcaption{margin-top:.4em;font-size:.86em;color:var(--cp-mute);text-align:center;}
.cp-body svg{max-width:100%;height:auto;}
/* KaTeX 根号/分式线走 <svg>（height:inherit），通用 svg 兜底会让它塌陷成 3（2026-11-18） */
.cp-body .katex svg{max-width:none;height:inherit;}
.cp-body .katex{color:inherit;}
/* 长公式横向滚动而不是把整页撑宽（display 公式在窄屏几乎必然溢出） */
.cp-body .katex-display{margin:1.15em 0;padding:2px 0;overflow-x:auto;overflow-y:hidden;}
.cp-body .katex-display>.katex{display:block;}
/* ---------- 页脚与回顶 ---------- */
.cp-foot{
  position:relative;z-index:1;
  display:flex;align-items:center;gap:14px;
  max-width:var(--cp-measure);margin:0 auto;padding:6px 30px 64px;
  color:var(--cp-mute);font-size:11.5px;letter-spacing:.1em;
}
.cp-foot>span:first-child,.cp-foot>span:last-child{
  flex:1 1 auto;height:1px;
  background:linear-gradient(90deg,transparent,var(--cp-line-soft),transparent);
}
.cp-foot-label{flex:none;}
.cp-top{
  position:fixed;right:26px;bottom:26px;z-index:30;
  width:40px;height:40px;display:grid;place-items:center;
  border-radius:50%;border:1px solid var(--cp-line);background:var(--cp-bar-bg);
  color:var(--cp-mute);cursor:pointer;
  -webkit-backdrop-filter:blur(14px) saturate(140%);
  backdrop-filter:blur(14px) saturate(140%);
  box-shadow:0 12px 26px -14px var(--cp-shadow);
  opacity:0;visibility:hidden;transform:translateY(8px);
  transition:opacity .2s ease,transform .2s ease,visibility .2s,color .15s ease,border-color .15s ease;
}
.cp-top.is-on{opacity:1;visibility:visible;transform:none;}
.cp-top:hover{color:var(--cp-accent);border-color:color-mix(in srgb,var(--cp-accent) 45%,transparent);}
.cp-top svg{width:18px;height:18px;display:block;}
::selection{background:var(--cp-sel);color:inherit;}
::-webkit-scrollbar{width:11px;height:11px;}
::-webkit-scrollbar-track{background:transparent;}
::-webkit-scrollbar-thumb{
  background:var(--cp-line);border-radius:999px;
  border:3px solid transparent;background-clip:padding-box;
}
::-webkit-scrollbar-thumb:hover{
  background:color-mix(in srgb,var(--cp-accent) 55%,transparent);
  border:3px solid transparent;background-clip:padding-box;
}
@media (max-width:720px){
  .cp-head{gap:8px;height:50px;padding:0 16px;}
  .cp-brand,.cp-sep,.cp-meta{display:none;}
  .cp-body{padding:30px 20px 34px;font-size:16px;}
  .cp-foot{padding:6px 20px 52px;}
  .cp-top{right:16px;bottom:16px;width:36px;height:36px;}
  .cp-body>p:first-of-type{font-size:1.03em;}
}
@media (max-width:420px){
  .cp-body{padding:24px 16px 30px;}
  .cp-body h1{font-size:1.5em;}
}
@media (prefers-reduced-motion:reduce){
  .cp-body{animation:none;}
  .cp-top,.cp-progress>span{transition:none;}
}
@media print{
  html,body{background:#fff!important;color:#111;scrollbar-color:#ccc transparent;}
  html[data-theme="light"]{--cp-ink:#000;--cp-ink-2:#111;--cp-ink-strong:#000;--cp-line:#ddd;--cp-line-soft:#e5e5e5;--cp-code-bg:#f3f3f3;--cp-pre-bg:#fafafa;--cp-surface:#f7f7f7;}
  body{background-image:none;}
  body::before{display:none;}
  .cp-head,.cp-top,.cp-foot{display:none;}
  .cp-body{max-width:none;padding:0;font-size:12pt;color:#111;animation:none;}
  .cp-body h1,.cp-body h2,.cp-body h3,.cp-body h4{color:#000;}
  .cp-body a{color:#000;}
}
`;

// 阅读辅助脚本：只做「滚动进度 / 顶栏到位态 / 字数时长 / 回到顶部」，不碰内容。
// 沙箱 iframe（allow-scripts，无 same-origin）与 file:// 单文件两种场景都能跑。
const CONTENT_PREVIEW_BOOT = `
(function(){
  var head=document.querySelector('.cp-head');
  var bar=document.querySelector('.cp-progress > span');
  var topBtn=document.getElementById('cpTop');
  var meta=document.getElementById('cpMeta');
  var body=document.querySelector('.cp-body');
  var queued=false;
  function paint(){
    queued=false;
    var doc=document.documentElement;
    var max=(doc.scrollHeight||0)-(window.innerHeight||0);
    var y=window.pageYOffset||doc.scrollTop||0;
    var p=max>4?Math.min(1,Math.max(0,y/max)):0;
    if(bar) bar.style.transform='scaleX('+p.toFixed(4)+')';
    if(head) head.classList.toggle('is-scrolled', y>4);
    if(topBtn) topBtn.classList.toggle('is-on', y>360);
  }
  function requestPaint(){
    if(queued) return;
    queued=true;
    if(window.requestAnimationFrame) window.requestAnimationFrame(paint);
    else setTimeout(paint,16);
  }
  window.addEventListener('scroll',requestPaint,{passive:true});
  window.addEventListener('resize',requestPaint);
  window.addEventListener('load',requestPaint);
  if(meta&&body){
    var n=String(body.textContent||'').replace(/\\s+/g,'').length;
    if(n>=240) meta.textContent=n+' 字 · 约 '+Math.max(1,Math.round(n/380))+' 分钟';
  }
  /* 渲染态编辑保存后重算字数（2026-11-20，node-fs-toolbar 内嵌脚本调用）：
     编辑正文会变，头部那枚字数/时长胶囊要跟着走；<240 字时清空＝CSS :empty 隐藏 */
  function recalcMeta(){
    if(!meta||!body) return;
    var n2=String(body.textContent||'').replace(/\\s+/g,'').length;
    meta.textContent=n2>=240?(n2+' 字 · 约 '+Math.max(1,Math.round(n2/380))+' 分钟'):'';
  }
  window.recalcMeta=recalcMeta;
  if(topBtn){
    topBtn.addEventListener('click',function(){
      try{ window.scrollTo({top:0,behavior:'smooth'}); }catch(e){ window.scrollTo(0,0); }
    });
  }
  /* 页内明暗开关（2026-11-14）：只改本页 data-theme，不碰主应用主题。
     沙箱 iframe 是 opaque origin、拿不到存储，把选择交给同源外壳落盘——
     下次开新窗口由主应用读同一键决定初始明暗 */
  var themeBtn=document.getElementById('cpTheme');
  function syncThemeTitle(){
    if(!themeBtn) return;
    var light=document.documentElement.getAttribute('data-theme')==='light';
    themeBtn.title=light?'切换为深色':'切换为浅色';
    themeBtn.setAttribute('aria-label',themeBtn.title);
  }
  syncThemeTitle();
  if(themeBtn){
    themeBtn.addEventListener('click',function(){
      var root=document.documentElement;
      var next=root.getAttribute('data-theme')==='light'?'dark':'light';
      root.setAttribute('data-theme',next);
      syncThemeTitle();
      try{
        if(window.parent&&window.parent!==window){
          window.parent.postMessage({__phymathia:1,kind:'cp-theme',theme:next,
            app:root.getAttribute('data-app-theme')||''},'*');
        }
      }catch(e){}
    });
  }
  paint();
})();
`;

function _buildContentPreviewPage(title, contentHtml, ctx) {
  const theme = (ctx && ctx.theme) === 'light' ? 'light' : 'dark';
  // 副属性 data-app-theme 记「开窗时主应用是什么明暗」：页内手动切过的偏好只在同一个
  // 主应用主题下生效，用户在设置里换了全站主题，阅读页自动回到跟随（见 node-fs-toolbar
  // 那枚开关与 content-preview.html 的落盘逻辑）
  const appTheme = _nodeFsAppTheme();
  const bodyAttr = (ctx && ctx.nodeId) ? ' data-node-id="' + escapeHtml(ctx.nodeId) + '"' : '';
  const scriptHtml = (ctx && typeof _buildNodeFsPreviewScript === 'function')
    ? '<script>' + _buildNodeFsPreviewScript(ctx) + '</script>'
    : '';
  return '<!DOCTYPE html><html lang="zh-CN" data-theme="' + theme + '" data-app-theme="' + appTheme + '"><head><meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
    + '<meta name="color-scheme" content="' + (theme === 'light' ? 'light' : 'dark') + '">'
    + '<title>' + escapeHtml(title) + ' · PhyMathia</title>'
    + '<link rel="stylesheet" href="/vendor/katex/katex.min.css">'
    + '<style>' + CONTENT_PREVIEW_STYLE + '</style></head><body>'
    + '<header class="cp-head"><span class="cp-dot"></span><span class="cp-brand">PhyMathia</span>'
    + '<span class="cp-sep"></span><span class="cp-title">' + escapeHtml(title) + '</span>'
    + '<span class="cp-meta" id="cpMeta"></span>'
    + '<button class="cp-theme" id="cpTheme" type="button" title="' + (theme === 'light' ? '切换为深色' : '切换为浅色') + '" aria-label="切换明暗">'
    + '<svg class="cp-i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">'
    + '<circle cx="12" cy="12" r="4.1"/><path d="M12 3.2v2M12 18.8v2M3.2 12h2M18.8 12h2M5.9 5.9l1.4 1.4M16.7 16.7l1.4 1.4M18.1 5.9l-1.4 1.4M7.3 16.7l-1.4 1.4"/></svg>'
    + '<svg class="cp-i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M20.2 14.6A8.6 8.6 0 0 1 9.4 3.8a8.6 8.6 0 1 0 10.8 10.8z"/></svg>'
    + '</button>'
    + '<span class="cp-progress" aria-hidden="true"><span></span></span></header>'
    + '<main class="cp-body"' + bodyAttr + '>' + contentHtml + '</main>'
    + '<footer class="cp-foot"><span></span><span class="cp-foot-label">PhyMathia · 阅读模式</span><span></span></footer>'
    + '<button class="cp-top" id="cpTop" type="button" title="回到顶部" aria-label="回到顶部">'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5l7 7-1.4 1.4L13 8.8V19h-2V8.8L6.4 13.4 5 12z" fill="currentColor"/></svg></button>'
    + '<script>' + CONTENT_PREVIEW_BOOT + '</script>'
    + scriptHtml + '</body></html>';
}

// ===== 输入节点（素材篮，2026-10-22 重做）=====
// 一条素材 = 一个条目 = 一个出口：out-i 对应 items[i]，出口名 = 素材名。
// 纯输入：不调 AI、不派生节点、不写知识面板/公式库。旧节点（items 是知识点形状
// 形状，判据 items.some(it => !it.kind)）走只读分支，旧连线/子节点原样保留，
// 不往旧节点里写新字段。
const SOURCE_ITEM_MAX_CHARS = 8000;  // 条目文本上限（超出截断，全文在后端 <fileId>.txt）
const SOURCE_MAX_ITEMS = 12;         // 条目上限（新增时拒绝；旧数据不裁剪）
// 与服务端 input_routes 的 IMAGE_EXTS/TEXT_EXTS 同口径，改一边要同步另一边
const SOURCE_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'tiff'];
const SOURCE_TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'json', 'log', 'tex'];

function _sourceIsLegacyNode(node) {
  return !!(node && Array.isArray(node.items) && node.items.some(it => !it || !it.kind));
}

function _sourceFileKind(fileName) {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  if (SOURCE_IMAGE_EXTS.indexOf(ext) >= 0) return 'image';
  if (SOURCE_TEXT_EXTS.indexOf(ext) >= 0) return 'text';
  return 'file';
}

// 命名规则：粘贴文字取首行去空白截 20 字（空则「文本 N」）；图片/文件取文件名
// 去扩展名截 24 字。同名允许（端口按索引区分）
function _sourceItemName(node, kind, fileName, text) {
  const seq = ((node && node.items) || []).length + 1;
  if (kind === 'text') {
    const firstLine = String(text || '').split('\n').map(s => s.trim()).find(Boolean) || '';
    const base = firstLine.slice(0, 20).trim();
    return base || ('文本 ' + seq);
  }
  const stem = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  return stem.slice(0, 24).trim() || ('素材 ' + seq);
}

// 条目进下游上下文时的占位（OCR 未转写/文件没抽出文本）
function _sourceItemPlaceholder(item) {
  const label = (item && (item.fileName || item.name)) || '';
  if (item && item.kind === 'image') return '[图片「' + label + '」未转写]';
  // 扫描版 PDF（T382）：文字层抽不出字，发送时按前几页转图走图片通道——占位要
  // 说清楚「它并非空料」，否则用户以为这份素材白加了
  if (item && typeof _sourceItemIsScannedPdf === 'function' && _sourceItemIsScannedPdf(item)) {
    const pages = parseInt(item.pages, 10) || 0;
    return '[扫描版 PDF「' + label + '」' + (pages ? '共 ' + pages + ' 页，' : '')
      + '发送时按前 ' + Math.min(pages || WORKFLOW_PDF_PAGE_MAX, WORKFLOW_PDF_PAGE_MAX) + ' 页转图]';
  }
  return '[文件「' + label + '」未提取到文本]';
}

// 取材附图（2026-10-23）：按 fileId 取源文件字节，压到 ≤1600px JPEG dataURL。
// 压图是给聊天请求减负（截图原图常超 4K，b64 体积与上游时延都跟着涨）；
// 任何一步失败返回 null，调用方静默跳过该张——图是增益，不因附图失败挡发送
const SOURCE_IMAGE_MAX_EDGE = 1600;
// blob → ≤1600px JPEG dataURL（压图/兜白底逻辑的唯一定义，图片与 PDF 页共用；
// 2026-10-23 T382 页转图复用同一支，别另抄一份画布代码）
async function _sourceBlobDataUrl(blob) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, SOURCE_IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

async function _sourceImageDataUrl(fileId) {
  try {
    const resp = await fetch('/api/input/files/' + encodeURIComponent(String(fileId || '')));
    if (!resp.ok) return null;
    return await _sourceBlobDataUrl(await resp.blob());
  } catch (err) {
    return null;
  }
}
window._sourceImageDataUrl = _sourceImageDataUrl;

// 扫描版 PDF 第 page 页（1-based）→ 同款 JPEG dataURL；服务端现渲染（不落盘）。
// 任一步失败返回 null，调用方静默跳过该张（与附图同口径：图是增益不挡发送）
async function _sourcePdfPageDataUrl(fileId, page) {
  try {
    const resp = await fetch('/api/input/pdf_pages?fileId=' + encodeURIComponent(String(fileId || ''))
      + '&page=' + encodeURIComponent(String(page || 1)));
    if (!resp.ok) return null;
    return await _sourceBlobDataUrl(await resp.blob());
  } catch (err) {
    return null;
  }
}
window._sourcePdfPageDataUrl = _sourcePdfPageDataUrl;

function _sourceItemId() {
  return 'it_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
}

function _sourceOcrState(status, engine, ms, error) {
  return { status: status || 'none', engine: engine || '', ms: ms || 0, error: error || '' };
}

function _sourcePushItem(node, item) {
  node.items = Array.isArray(node.items) ? node.items : [];
  // 2026-10-24：附加口在场（portCounts＞条目数或有 addonPorts）时，新条目会占用
  // 附加口的 out-N 索引——先把附加口边整体右移一格、portCounts 按「条目数＋
  // 附加口数」重记，保住 out-i↔items[i] 对应（与 deleteSourceItem 的左移对称）；
  // 无附加口时本块零影响。addonPorts 按条目 id 绑定，索引平移不影响绑定。
  const state = _graphState();
  const oldLen = node.items.length;
  const savedPorts = (state.portCounts && state.portCounts[node.id]) || 0;
  const extraCount = Math.max(savedPorts - oldLen, _sourceAddonPorts(node).length);
  if (extraCount > 0) {
    _sourceNormalizeAddons(node, savedPorts);
    state.connections = (state.connections || []).map(edge =>
      (String(edge.from) === String(node.id) && _sourcePortIndex(edge.fromPort) >= oldLen)
        ? { ...edge, fromPort: 'out-' + (_sourcePortIndex(edge.fromPort) + 1) }
        : edge);
    state.portCounts[node.id] = oldLen + 1 + extraCount;
    _saveGraphState(state);
  }
  node.items.push(item);
  updateSourceNodeContent(node);
  _saveCustomNodes();
  renderGraphCanvas();
}

// 所有条目文本拼接写 node.content（≤8000）——兜底路径（节点体拖拽等不按口
// 取材的旧消费方）读它；按口取材的正式路径读 items[i] 本身
function updateSourceNodeContent(node) {
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const parts = (node.items || [])
    .map(it => it && it.kind ? (String(it.text || '') || _sourceItemPlaceholder(it)) : '')
    .filter(Boolean);
  node.content = parts.join('\n\n').slice(0, SOURCE_ITEM_MAX_CHARS);
}

function _utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function _readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function _sourceDropItem(node, item, data) {
  // ingest 成功回填：name/kind/fileName 保持本地口径（服务端只补机械转写结果）
  item.fileId = data.fileId || '';
  item.text = String(data.text || '');
  item.chars = Number(data.chars) || item.text.length;
  item.truncated = !!data.truncated;
  // 截断时服务端落了 <fileId>.txt（全文）；未截断时 resp.text 即全文，没有该文件。
  // 素材弹窗的「查看全文」只在这个标记为真时出现，避免把「本地编辑后超限」的
  // 条目也指向一个不存在的后端文件（旧条目没有该字段，按 true 兼容）。
  item.fulltext = !!data.truncated;
  item.mime = data.mime || item.mime;
  item.size = Number(data.size) || item.size;
  item.ocr = data.ocr ? {
    status: String(data.ocr.status || 'none'),
    engine: String(data.ocr.engine || ''),
    ms: Number(data.ocr.ms) || 0,
    error: String(data.ocr.error || '').slice(0, 200),
  } : _sourceOcrState('none');
  // 扫描版 PDF 打标（T382，2026-10-23）：抽不出字的扫描件在素材篮里＝空料，
  // 标出来让发送侧按前几页转图。text 清空——扫描件抽出的往往只有版式空白
  // （pypdf 对无文字层页面返回 "\n"），留着它占位文案就不出现了
  if (data.pdf && typeof data.pdf === 'object') {
    item.pages = Number(data.pdf.pages) || 0;
    item.scanned = data.pdf.scanned === true;
    if (item.scanned) item.text = '';
  }
}

async function _sourceIngest(nodeId, itemId, payload, pending) {
  let data = null;
  try {
    const resp = await fetch('/api/input/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok) {
      throw new Error((data && (data.detail || data.error)) || '素材摄取失败');
    }
  } catch (err) {
    if (pending) {
      // 占位条目整体失败（网络/4xx）：删条目回滚，不留半成品
      const node = _findGraphNode(nodeId);
      if (node && Array.isArray(node.items)) {
        node.items = node.items.filter(it => !it || it.id !== itemId);
        updateSourceNodeContent(node);
        _saveCustomNodes();
        renderGraphCanvas();
      }
    }
    if (typeof showToast === 'function') showToast('素材加入失败：' + (err.message || err));
    return;
  }
  // 等待期间节点/条目可能被删或被撤销：找不到就地丢弃
  const node = _findGraphNode(nodeId);
  const item = node && Array.isArray(node.items) ? node.items.find(it => it && it.id === itemId) : null;
  if (!item) return;
  _sourceDropItem(node, item, data);
  updateSourceNodeContent(node);
  _saveCustomNodes();
  renderGraphCanvas();
}

function addSourceText(nodeId, text) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const value = String(text || '').trim();
  if (!value) {
    if (typeof showToast === 'function') showToast('请先输入文本');
    return;
  }
  if ((node.items || []).length >= SOURCE_MAX_ITEMS) {
    if (typeof showToast === 'function') showToast('素材条目已达上限（' + SOURCE_MAX_ITEMS + ' 条）');
    return;
  }
  const name = _sourceItemName(node, 'text', '', value);
  if (value.length > SOURCE_ITEM_MAX_CHARS) {
    // 超限走 ingest 落盘（全文进后端 <fileId>.txt）再截断；本地建条目会撑爆
    // localStorage，这是唯一的落盘通道
    const item = {
      id: _sourceItemId(),
      kind: 'text',
      name: name,
      text: '',
      chars: value.length,
      truncated: true,
      fulltext: false, // ingest 回填时置真（此时后端还没有 <fileId>.txt）
      fileId: '',
      fileName: name + '.txt',
      mime: 'text/plain',
      size: value.length,
      ocr: _sourceOcrState('none'),
      legacy: false,
      createdAt: Date.now(),
    };
    _sourcePushItem(node, item);
    _sourceIngest(node.id, item.id, {
      fileName: item.fileName,
      contentBase64: _utf8ToBase64(value),
    }, true);
    return;
  }
  _sourcePushItem(node, {
    id: _sourceItemId(),
    kind: 'text',
    name: name,
    text: value,
    chars: value.length,
    truncated: false,
    fulltext: false,
    fileId: '',
    fileName: '',
    mime: 'text/plain',
    size: value.length,
    ocr: _sourceOcrState('none'),
    legacy: false,
    createdAt: Date.now(),
  });
}

// 卡上「加入」按钮：读本卡 textarea 的文本入篮并清空输入框
function addSourceTextFromCard(nodeId) {
  const node = _findGraphNode(nodeId);
  const box = document.querySelector('.graph-node[data-node-id="' + nodeId + '"] .graph-source-text-input');
  const text = box ? String(box.value || '') : '';
  if (node && !text.trim()) {
    if (typeof showToast === 'function') showToast('请先输入文本');
    return;
  }
  addSourceText(nodeId, text);
  if (box) box.value = '';
}

function addSourceFiles(nodeId, files) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const list = Array.from(files || []).filter(Boolean);
  for (const file of list) {
    if ((node.items || []).length >= SOURCE_MAX_ITEMS) {
      if (typeof showToast === 'function') showToast('素材条目已达上限（' + SOURCE_MAX_ITEMS + ' 条），已跳过后续文件');
      break;
    }
    const kind = _sourceFileKind(file.name);
    const item = {
      id: _sourceItemId(),
      kind: kind,
      name: _sourceItemName(node, kind, file.name, ''),
      text: '',
      chars: 0,
      truncated: false,
      fulltext: false,
      fileId: '',
      fileName: file.name || '',
      mime: file.type || '',
      size: file.size || 0,
      // 图片先置 running（卡上显示「转写中…」），文本/文件 none（抽取在服务端一次完成）
      ocr: _sourceOcrState(kind === 'image' ? 'running' : 'none'),
      legacy: false,
      createdAt: Date.now(),
    };
    _sourcePushItem(node, item);
    // OCR 默认关（2026-10-23 拍板）：识别交给取材附图（多模态模型直接看原图），
    // 开关只影响之后新加的条目；非视觉模型附图失败时前端会提示开它
    const wantOcr = node.ocrOn === true;
    const payload = {
      fileName: item.fileName,
      contentBase64: null, // 由下方 IIFE 填充
      ocr: wantOcr,
    };
    (async function () {
      let base64 = '';
      try {
        base64 = await _readFileAsBase64(file);
      } catch (err) {
        if (typeof showToast === 'function') showToast('读取文件失败：' + (err.message || err));
        base64 = '';
      }
      if (!base64) {
        const owner = _findGraphNode(node.id);
        if (owner && Array.isArray(owner.items)) {
          owner.items = owner.items.filter(it => !it || it.id !== item.id);
          updateSourceNodeContent(owner);
          _saveCustomNodes();
          renderGraphCanvas();
        }
        return;
      }
      payload.contentBase64 = base64;
      await _sourceIngest(node.id, item.id, payload, true);
    })();
  }
}

// 剪贴板粘贴：有图片就地加条目；纯文本交给 textarea 默认行为（用户点「加入」入篮）
function handleSourcePaste(event, nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const entries = event.clipboardData && event.clipboardData.items;
  if (!entries) return;
  const files = [];
  for (const entry of entries) {
    if (entry && entry.kind === 'file' && String(entry.type || '').indexOf('image/') === 0) {
      const file = entry.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length) {
    event.preventDefault();
    addSourceFiles(nodeId, files);
  }
}

// 删条目必须重排边（风险 1）：from===nodeId 的边按端口索引左移（out-j →
// out-(j-1)，j>i），out-i 的边删除——漏了就会「接 A 拿到 B」
function deleteSourceItem(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const idx = (node.items || []).findIndex(it => it && it.id === itemId);
  if (idx < 0) return;
  if (typeof _pushGraphUndo === 'function') _pushGraphUndo();
  node.items.splice(idx, 1);
  const state = _graphState();
  // 2026-10-24（三）：删条目＝删它自己的口＋删绑它的附加口（addonPorts 按条目 id
  // 绑定），其余端口（条目口与附加口）整体左移补位——边按 old→new 端口映射重建，
  // 不再假设「只少一个口」（绑定的附加口可能不止一个）。
  const oldLen = node.items.length + 1;
  const savedPorts0 = (state.portCounts && state.portCounts[nodeId]) || 0;
  const addons = _sourceNormalizeAddons(node, savedPorts0, oldLen);
  const keptAddons = addons.filter(e => !e.item || e.item !== itemId);
  const keptAddonPos = new Map();
  let nextAddon = 0;
  addons.forEach((entry, k) => {
    if (!entry.item || entry.item !== itemId) keptAddonPos.set(k, nextAddon++);
  });
  const remapPort = (portIdx) => {
    if (portIdx < oldLen) {
      if (portIdx === idx) return null;
      return portIdx > idx ? portIdx - 1 : portIdx;
    }
    const k = portIdx - oldLen;
    if (!keptAddonPos.has(k)) return null;
    return node.items.length + keptAddonPos.get(k);
  };
  state.connections = (state.connections || [])
    .filter(edge => {
      if (String(edge.from) !== String(nodeId)) return true;
      return remapPort(_sourcePortIndex(edge.fromPort)) !== null;
    })
    .map(edge => {
      if (String(edge.from) !== String(nodeId)) return edge;
      const nextIdx = remapPort(_sourcePortIndex(edge.fromPort));
      const nextPort = 'out-' + nextIdx;
      return String(edge.fromPort || 'out-0') === nextPort ? edge : { ...edge, fromPort: nextPort };
    });
  if (keptAddons.length !== addons.length) node.addonPorts = keptAddons;
  if (addons.length || savedPorts0) {
    state.portCounts[nodeId] = node.items.length + keptAddons.length;
  }
  updateSourceNodeContent(node);
  _saveGraphState(state);
  // 条目与绑定表都是节点字段：先落 state（重排后的边/计数），再 _saveCustomNodes
  // 快照活节点进 customNodes——只存 state 的话下次重建会回滚删除（2026-10-24 四
  // 与 graphAddSourceItemPort 同坑；此前条目删除靠后续编辑的 _saveCustomNodes 顺带救回）
  if (typeof _saveCustomNodes === 'function') _saveCustomNodes();
  renderGraphCanvas();
}

function _sourcePortIndex(fromPort) {
  const m = /^out-(\d+)$/.exec(String(fromPort || 'out-0'));
  return m ? parseInt(m[1], 10) : 0;
}

// ===== 2026-10-24（三）按素材加口：附加口绑定 =====
// node.addonPorts[k] 对应第 k 个附加口（绝对口序 out-(items.length+k)）：
// {item:'<itemId>'}＝绑定该素材（只送它）；{} 或缺项＝整篮口（送全部素材）。
// 不变量：portCounts[nodeId] === items.length + addonPorts.length（新节点）。
// addonPorts 按条目 id 绑定，端口索引平移（加/删条目）不影响绑定本身。
function _sourceAddonPorts(node) {
  return (node && Array.isArray(node.addonPorts)) ? node.addonPorts : [];
}

// 归一化：portCounts 隐含的附加口若没有 addonPorts 记录（2026-10-24 上午「整篮口」
// 那轮建的数据只写了 portCounts），补成显式的无绑定条目——绑定表长度从此恒等于
// 附加口数，读写两侧口径合一。只在写入口调用；读路径缺记录自然回落整篮口，无需归一。
function _sourceNormalizeAddons(node, savedPorts, itemsLen) {
  const items = (node && Array.isArray(node.items)) ? node.items : [];
  // itemsLen：算「隐含附加口数」时的条目基数——删条目路径在 splice 之后调用，
  // 必须传删前的基数（oldLen），否则会把少掉的条目误当成待补的附加口
  const base = (typeof itemsLen === 'number') ? itemsLen : items.length;
  const implied = Math.max(0, (savedPorts || 0) - base);
  const list = _sourceAddonPorts(node).slice();
  while (list.length < implied) list.push({});
  if (node && list.length && list.length !== _sourceAddonPorts(node).length) node.addonPorts = list;
  return list;
}

function _sourceAddonBinding(node, portIndex) {
  const items = (node && Array.isArray(node.items)) ? node.items : [];
  const k = portIndex - items.length;
  if (k < 0) return null;
  return _sourceAddonPorts(node)[k] || null;
}

function graphAddSourceItemPort(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const item = (node.items || []).find(it => it && it.id === itemId && it.kind);
  if (!item) return;
  if (typeof _pushGraphUndo === 'function') _pushGraphUndo();
  const state = _graphState();
  state.portCounts = state.portCounts || {};
  const addons = _sourceNormalizeAddons(node, state.portCounts[nodeId] || 0);
  node.addonPorts = addons.concat([{ item: itemId }]);
  state.portCounts[nodeId] = (node.items || []).length + node.addonPorts.length;
  // 节点字段改动必须走 _saveCustomNodes（把 graphView 活节点快照进 state.customNodes
  // 再落盘）——只 _saveGraphState 存的是旧快照，下次整画布重建（materializeCustom
  // 从 state.customNodes 拷贝）绑定就被冲掉（2026-10-24 实锤：首版漏了这步，
  // 真机上按素材口全部退化成「待命名」整篮口）
  if (typeof _saveCustomNodes === 'function') _saveCustomNodes();
  else _saveGraphState(state);
  renderGraphCanvas();
}

function renameSourceItem(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const item = (node.items || []).find(it => it && it.id === itemId);
  if (!item) return;
  const next = String(window.prompt('素材名称（≤24 字）：', item.name || '') || '').trim();
  if (!next || next === item.name) return;
  item.name = next.slice(0, 24);
  _saveCustomNodes();
  renderGraphCanvas();
}

function toggleSourceOcr(nodeId, on) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  node.ocrOn = !!on;
  _saveCustomNodes();
}

let sourceItemModalOverlay = null;

function _sourceOcrStatusText(item) {
  const ocr = item.ocr || {};
  if (item.kind !== 'image') return '';
  if (ocr.status === 'running') return '转写中…';
  if (ocr.status === 'done') return '已转写 ' + (item.chars || 0) + ' 字';
  if (ocr.status === 'failed') return '识别失败' + (ocr.error ? '：' + ocr.error : '') + '（可重试）';
  if (ocr.status === 'skipped') return '未转写';
  return '';
}

function openSourceItemModal(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const item = (node.items || []).find(it => it && it.id === itemId);
  if (!item) return;
  closeSourceItemModal();
  // 全文文件只在 ingest 截断时落盘；本地编辑超限的条目没有后端全文，不给出入口
  const hasFulltext = !!(item.truncated && item.fileId && item.fulltext !== false);
  const metaBits = ['类型：' + (item.kind === 'image' ? '图片' : item.kind === 'text' ? '文本' : '文件')];
  if (item.fileName) metaBits.push('文件：' + item.fileName);
  metaBits.push('字数：' + (item.chars || String(item.text || '').length || 0)
    + (item.truncated ? (hasFulltext ? '（已截断，全文在后端）' : '（已截断）') : ''));
  if (item.kind === 'image') {
    metaBits.push('转写：' + (_sourceOcrStatusText(item) || '未转写')
      + (item.ocr && item.ocr.engine ? '（引擎 ' + item.ocr.engine + (item.ocr.ms ? '，' + item.ocr.ms + 'ms' : '') + '）' : ''));
  }
  const overlay = document.createElement('div');
  overlay.className = 'graph-network-modal-overlay';
  overlay.innerHTML = '<div class="graph-network-modal aurora-glass aurora-glass--dialog">'
    + '<div class="graph-network-modal-head"><span>素材：' + escapeHtml(item.name || '') + '</span>'
    + '<button onclick="closeSourceItemModal()" title="关闭">×</button></div>'
    + '<div class="graph-source-item-meta">' + escapeHtml(metaBits.join(' · ')) + '</div>'
    + '<textarea id="sourceItemText" rows="12" placeholder="该素材的可读文本（可修改）">' + escapeHtml(item.text || '') + '</textarea>'
    + (hasFulltext
      ? '<div class="graph-source-fulltext" id="sourceItemFulltext" hidden>'
        + '<div class="graph-source-fulltext-head"><span id="sourceItemFulltextCount">全文</span>'
        + '<button type="button" data-mact="source-fulltext-copy">复制全文</button></div>'
        + '<pre id="sourceItemFulltextBody"></pre></div>'
      : '')
    + '<div class="graph-network-modal-actions">'
    + (hasFulltext
      ? '<button type="button" class="graph-source-fulltext-btn" data-mact="source-fulltext" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">查看全文</button>'
      : '')
    + (item.kind === 'image'
      ? '<button type="button" class="graph-source-ocr-retry" data-mact="source-ocr-retry" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">重新识别</button>'
      : '')
    + '<button type="button" class="graph-network-modal-save" data-mact="source-item-save" data-node-id="' + escapeHtml(node.id) + '" data-item-id="' + escapeHtml(item.id) + '">保存</button>'
    + '<button type="button" onclick="closeSourceItemModal()">取消</button>'
    + '</div></div>';
  overlay.addEventListener('click', function (ev) {
    if (ev.target === overlay) closeSourceItemModal();
  });
  document.body.appendChild(overlay);
  sourceItemModalOverlay = overlay;
}

function closeSourceItemModal() {
  if (sourceItemModalOverlay) {
    sourceItemModalOverlay.remove();
    sourceItemModalOverlay = null;
  }
}

// 截断素材的全文按需取回（backlog 543）：不在打开弹窗时就拉——20MB 源文件抽出的
// 文本可能很大，只有用户真点「查看全文」才发请求；取回后缓存在本次弹窗的 <pre> 里，
// 收起再展开不重复请求。404 说明条目是本地编辑超限（后端没有全文），给一句人话。
async function toggleSourceItemFulltext(btn) {
  const box = document.getElementById('sourceItemFulltext');
  const body = document.getElementById('sourceItemFulltextBody');
  if (!box || !body || !btn) return;
  if (!box.hidden) {
    box.hidden = true;
    btn.textContent = '查看全文';
    return;
  }
  if (body.dataset.loaded === '1') {
    box.hidden = false;
    btn.textContent = '收起全文';
    return;
  }
  const node = _findGraphNode(btn.dataset.nodeId);
  const item = node && (node.items || []).find(it => it && it.id === btn.dataset.itemId);
  if (!item || !item.fileId) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '取回中…';
  try {
    const resp = await fetch('/api/input/fulltext/' + encodeURIComponent(item.fileId));
    if (!resp.ok) {
      throw new Error(resp.status === 404 ? '后端没有该素材的全文' : '全文取回失败');
    }
    const text = await resp.text();
    body.textContent = text;
    body.dataset.loaded = '1';
    const count = document.getElementById('sourceItemFulltextCount');
    if (count) count.textContent = '全文 ' + text.length + ' 字';
    box.hidden = false;
    btn.textContent = '收起全文';
  } catch (err) {
    btn.textContent = label;
    if (typeof showToast === 'function') {
      showToast(err && err.message ? err.message : '全文取回失败');
    }
  } finally {
    btn.disabled = false;
  }
}

function copySourceItemFulltext() {
  const body = document.getElementById('sourceItemFulltextBody');
  const text = body ? String(body.textContent || '') : '';
  if (!text) return;
  const done = () => {
    if (typeof showToast === 'function') showToast('已复制全文');
  };
  const fallback = () => {
    // file:// 或非安全上下文下 navigator.clipboard 不可用，退回 execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (typeof showToast === 'function') showToast(ok ? '已复制全文' : '复制失败，请手动选择文本');
    } catch (e) {
      if (typeof showToast === 'function') showToast('复制失败，请手动选择文本');
    }
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(done, fallback);
  } else {
    fallback();
  }
}

function saveSourceItemText(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const item = (node.items || []).find(it => it && it.id === itemId);
  const box = document.getElementById('sourceItemText');
  if (!item || !box) return;
  const value = String(box.value || '');
  if (value.length > SOURCE_ITEM_MAX_CHARS) {
    if (typeof showToast === 'function') showToast('文本超过 ' + SOURCE_ITEM_MAX_CHARS + ' 字，已截断保存');
  }
  item.text = value.slice(0, SOURCE_ITEM_MAX_CHARS);
  item.chars = value.length;
  item.truncated = value.length > SOURCE_ITEM_MAX_CHARS;
  updateSourceNodeContent(node);
  _saveCustomNodes();
  closeSourceItemModal();
  renderGraphCanvas();
}

async function retrySourceItemOcr(nodeId, itemId) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'source' || _sourceIsLegacyNode(node)) return;
  const item = (node.items || []).find(it => it && it.id === itemId);
  if (!item) return;
  if (!item.fileId) {
    if (typeof showToast === 'function') showToast('该素材没有可识别的源文件');
    return;
  }
  item.ocr = _sourceOcrState('running');
  _saveCustomNodes();
  renderGraphCanvas();
  await _sourceIngest(node.id, item.id, { fileId: item.fileId, ocr: true }, false);
  // 弹窗开着就刷新到识别结果
  if (sourceItemModalOverlay) {
    closeSourceItemModal();
    openSourceItemModal(node.id, item.id);
  }
}

function handleSourceNodeFile(inputEl, nodeId) {
  const files = inputEl && inputEl.files;
  if (!files || !files.length) return;
  addSourceFiles(nodeId, files);
  inputEl.value = '';
}

function handleSourceNodeDrop(event, nodeId) {
  event.preventDefault();
  const files = event.dataTransfer && event.dataTransfer.files;
  if (!files || !files.length) return;
  addSourceFiles(nodeId, files);
}

function openHarnessOrganizeRelations(sourceNodeId) {
  if (typeof window.openGraphHarness === 'function') window.openGraphHarness();
  const inputEl = document.getElementById('graphHarnessInstruction');
  if (inputEl) {
    inputEl.value = '请整理这些卡片之间的关系：删掉牵强的连线，补上遗漏的连线；每条连线都要用一句具体的话说明为什么有关，禁止“相关/有联系/关联”这类空泛关系；不要创建单独的“联系”节点，直接连线即可。';
  }
  const children = (graphView && graphView.edges || []).filter(e => String(e.from) === String(sourceNodeId)).map(e => String(e.to));
  const focusIds = [String(sourceNodeId)].concat(children).filter((v, i, a) => v && a.indexOf(v) === i);
  if (typeof window.runGraphHarnessWithFocus === 'function') {
    window.runGraphHarnessWithFocus('normal', focusIds);
  }
}
function generateRelationNode(nodeId, opts) {
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'relation' || node.busy) return;
  const incoming = (graphView.edges || []).filter(edge => String(edge.to) === node.id && !edge.draft);
  if (incoming.length < 2) {
    if (typeof showToast === 'function') showToast('请先连接至少两个上游节点');
    return;
  }
  // T280：忙则排队（同 generateBlankNode），Φ 带 {fromPhi:true} 直通
  if (!(opts && opts.fromPhi) && typeof _isActuallyBusy === 'function' && _isActuallyBusy()
      && typeof _enqueueNodeJob === 'function') {
    _enqueueNodeJob('生成联系节点', function (taskId) {
      if (typeof _queuedJobNodeGuard === 'function' && !_queuedJobNodeGuard(taskId, nodeId)) return;
      const fresh = _findGraphNode(nodeId);
      if (fresh) _generateCustomNodeAsTask(fresh, 'relation', '生成联系节点', taskId);
    }, { kind: 'node', replay: { nodeIds: [nodeId] } });
    return;
  }
  _generateCustomNodeAsTask(node, 'relation', '生成联系节点');
}

// T61：知识/联系节点的独立生成路接任务账。工作流内部的生成走的是调度口
// _generateCustomNode(current, nodeSignal)（graph-workflow.js），不经这两个包装，
// 所以这笔账不会和工作流那笔重复。不加 workflowRunActive 闸门：Φ 助手改图会在
// 工作流跑动期间补建知识/联系节点（harness-apply.js 走的正是这两个入口）。
// signal 用任务自己那颗 controller：面板上的「停止」掐的就是这一条流。
async function _generateCustomNodeAsTask(node, nodeKind, title, handoffTaskId) {
  if (!node || node.busy) return;
  const jobAbort = new AbortController();
  // T280：排队路径的账由队列先记（waiting），这里接手同一行（handoff），不再新开
  const taskId = handoffTaskId || ((typeof _taskBeginNodeJob === 'function')
    ? _taskBeginNodeJob({ title, nodeId: node.id, nodeKind })
    : null);
  if (taskId && typeof _taskBindCancel === 'function') {
    _taskBindCancel(taskId, () => jobAbort.abort());
  }
  try {
    await _generateCustomNode(node, jobAbort.signal);
  } catch (err) {
    // _generateCustomNode 自己兜住了生成链的异常；这层是保险丝——提示词构建等
    // 前置段若抛错，不能把任务账挂成「进行中」永不结账
    if (typeof showToast === 'function') showToast('生成失败：' + ((err && err.message) || err));
  } finally {
    if (taskId && typeof _taskFinish === 'function') {
      // 生成链里画布可能整体重建、节点对象被换成新对象（真机探针实证），账必须读
      // 画布上**活着的那个**——与流式代码处处 _findGraphNode(node.id) 重找是同一条纪律
      const live = (typeof _findGraphNode === 'function' && _findGraphNode(node.id)) || node;
      const status = live.status || '';
      if (jobAbort.signal.aborted) _taskFinish(taskId, 'stopped', '已停止');
      else if (status === 'done') _taskFinish(taskId, 'done');
      else _taskFinish(taskId, 'error', status === 'running' ? '节点已不在画布上' : '生成失败');
    }
  }
}

function _blankNodeGraphPath(node) {
  const ordered = [];
  const visited = new Set();
  let current = node;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.kind !== 'blank') ordered.push(current);
    const incoming = _workflowEdgeTable().find(edge => String(edge.to) === current.id);
    current = incoming ? _findGraphNode(incoming.from) : null;
  }
  ordered.reverse();
  // T364：闭环身份随映射副本走（副本只带 kind/content 等几个键，socraticMeta 不在
  // 其上）——空白节点生成段的标签分设与问题判定在 graph-workflow.js 消费这两个标记
  return ordered.map(item => {
    const content = item.messageIndex >= 0
      ? _nodeContent(_workflowWorldMessages()[item.messageIndex] || null, item)
      : (item.content || '');
    return {
      kind: item.kind,
      timestamp: item.timestamp || '',
      module: item.moduleKey || '',
      branchType: item.branchType || '',
      socraticAnswer: _isSocraticLoopAnswer({ kind: item.kind, content: content }),
      socraticFeedback: !!(item.kind === 'answer' && !item.manual && item.socraticMeta),
      content: content,
    };
  });
}

window.addSourceText = addSourceText;
window.addSourceTextFromCard = addSourceTextFromCard;
window.addSourceFiles = addSourceFiles;
window.handleSourcePaste = handleSourcePaste;
window.deleteSourceItem = deleteSourceItem;
window.renameSourceItem = renameSourceItem;
window.openSourceItemModal = openSourceItemModal;
window.closeSourceItemModal = closeSourceItemModal;
window.saveSourceItemText = saveSourceItemText;
window.retrySourceItemOcr = retrySourceItemOcr;
window.toggleSourceItemFulltext = toggleSourceItemFulltext;
window.copySourceItemFulltext = copySourceItemFulltext;
window.toggleSourceOcr = toggleSourceOcr;
window.openHarnessOrganizeRelations = openHarnessOrganizeRelations;


// ===== 联系箭头（改法 A）：节点之间的注释性连线 =====
let graphLinkModalOverlay = null;
// 曲线样式弹窗的待应用选择：null=保持当前形状；'default'|'straight'|'smooth'|'s'
let linkCurvePending = null;
// 曲率滑杆系数（0~0.6 倍连线长度）
let linkCurveBendFactor = 0.3;
// 曲线编辑态：当前正在编辑的联系线 edgeKey
let linkCurveDrag = null;
let linkCurveUndoPushed = false;
let linkCurveListenersBound = false;

function toggleGraphLinkMode() {
  graphView.linkMode = !graphView.linkMode;
  graphView.linkFirstNodeId = null;
  _applyGraphLinkMode();
}

function _applyGraphLinkMode() {
  if (!graphCanvas) return;
  graphCanvas.classList.toggle('graph-link-mode', !!graphView.linkMode);
  const btn = graphCanvas.querySelector('.graph-link-btn');
  if (btn) {
    btn.classList.toggle('active', !!graphView.linkMode);
    btn.title = graphView.linkMode ? '退出联系模式' : '联系模式（点两个节点添加联系箭头）';
    btn.setAttribute('aria-pressed', String(!!graphView.linkMode));
  }
  if (!graphView.linkMode) graphView.linkFirstNodeId = null;
}

function _graphLinkPickNode(nodeId) {
  if (!graphView.linkMode) return;
  if (!graphView.linkFirstNodeId) {
    graphView.linkFirstNodeId = nodeId;
    if (typeof showToast === 'function') showToast('已选起点，再点一个节点作为终点');
    return;
  }
  if (graphView.linkFirstNodeId === nodeId) {
    if (typeof showToast === 'function') showToast('不能连到同一个节点');
    return;
  }
  const fromId = graphView.linkFirstNodeId;
  graphView.linkFirstNodeId = null;
  toggleGraphLinkMode();
  openLinkEdgeModal(null, fromId, nodeId);
}

function openLinkEdgeModal(edgeKey, fromId, toId) {
  closeLinkEdgeModal();
  linkCurvePending = null;
  let edge = null;
  if (edgeKey) {
    edge = (graphView.edges || []).find(item => _edgeKey(item) === edgeKey);
    if (!edge) return;
    fromId = edge.from;
    toId = edge.to;
  }
  const fromNode = _findGraphNode(fromId);
  const toNode = _findGraphNode(toId);
  if (!fromNode || !toNode) return;
  const fromLabel = _shortGraphNodeLabel(fromNode);
  const toLabel = _shortGraphNodeLabel(toNode);
  const text = edge ? String(edge.relation || edge.label || '') : '';
  let activeCurve = 'default';
  if (edge && edge.curve) {
    if (edge.curve.shape === 'straight') activeCurve = 'straight';
    else if (Number.isFinite(edge.curve.dx1)) activeCurve = '';
  }
  const overlay = document.createElement('div');
  overlay.className = 'graph-network-modal-overlay';
  overlay.innerHTML = '<div class="graph-network-modal aurora-glass aurora-glass--dialog">'
    + '<div class="graph-network-modal-head"><span>联系箭头</span><button onclick="closeLinkEdgeModal()" title="关闭">×</button></div>'
    + '<div class="graph-link-edge-info">' + escapeHtml(fromLabel) + ' <span class="graph-link-edge-arrow">↔</span> ' + escapeHtml(toLabel) + '</div>'
    + '<label>关系说明（一句话，为什么有关）</label>'
    + '<textarea id="linkEdgeRelation" rows="3" placeholder="例如：两者都描述局部变化率">' + escapeHtml(text) + '</textarea>'
    + '<label>箭头方向</label>'
    + '<div class="graph-link-arrow-options">'
    + '<button type="button" class="graph-link-arrow-option" data-arrow="right" onclick="selectLinkArrow(this)" title="向右箭头"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="19" y2="12"></line><polyline points="13 6 19 12 13 18"></polyline></svg></button>'
    + '<button type="button" class="graph-link-arrow-option" data-arrow="left" onclick="selectLinkArrow(this)" title="向左箭头"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="21" y1="12" x2="5" y2="12"></line><polyline points="11 6 5 12 11 18"></polyline></svg></button>'
    + '<button type="button" class="graph-link-arrow-option" data-arrow="both" onclick="selectLinkArrow(this)" title="双向箭头"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"></line><polyline points="11 6 5 12 11 18"></polyline><polyline points="13 6 19 12 13 18"></polyline></svg></button>'
    + '<button type="button" class="graph-link-arrow-option" data-arrow="none" onclick="selectLinkArrow(this)" title="无箭头"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="3" y1="12" x2="21" y2="12"></line></svg></button>'
    + '</div>'
    + '<label>曲线样式</label>'
    + '<div class="graph-link-curve-options">'
    + '<button type="button" class="graph-link-curve-option" data-curve="default" onclick="selectLinkCurve(this)">默认</button>'
    + '<button type="button" class="graph-link-curve-option" data-curve="straight" onclick="selectLinkCurve(this)">直线</button>'
    + '<button type="button" class="graph-link-curve-option" data-curve="smooth" onclick="selectLinkCurve(this)">平滑弯</button>'
    + '<button type="button" class="graph-link-curve-option" data-curve="s" onclick="selectLinkCurve(this)">S 弯</button>'
    + '</div>'
    + '<label class="graph-link-bend-row">曲率 <input type="range" id="linkCurveBend" min="0" max="100" value="' + Math.round(linkCurveBendFactor * 100 / 0.6) + '" oninput="updateLinkCurveBend(this.value)"> <span id="linkCurveBendVal"></span></label>'
    + '<div class="graph-link-curve-hint">提示：单击连线进入手柄精调（拖动圆点调整弯曲）；双击连线打开此弹窗。</div>'
    + '<div class="graph-network-modal-actions">'
    + '<button class="graph-network-modal-save" onclick="saveLinkEdge(\'' + (edgeKey || '') + '\',\'' + fromId + '\',\'' + toId + '\')">' + (edge ? '保存修改' : '添加联系') + '</button>'
    + (edge ? '<button class="graph-link-edge-curve-btn" onclick="editLinkCurveFromModal(\'' + edgeKey + '\')" title="关闭弹窗，在线上拖动控制圆点精调曲线">手柄精调曲线</button>' : '')
    + (edge ? '<button class="graph-link-edge-delete" onclick="deleteLinkEdge(\'' + edgeKey + '\')">删除</button>' : '')
    + '<button onclick="closeLinkEdgeModal()">取消</button>'
    + '</div>'
    + '</div>';
  overlay.addEventListener('pointerdown', event => {
    if (event.target === overlay) closeLinkEdgeModal();
  });
  document.body.appendChild(overlay);
  const arrow = edge ? String(edge.arrow || 'right') : 'right';
  overlay.querySelector('[data-arrow="' + arrow + '"]')?.classList.add('active');
  if (activeCurve) overlay.querySelector('[data-curve="' + activeCurve + '"]')?.classList.add('active');
  updateLinkCurveBend(document.getElementById('linkCurveBend')?.value);
  graphLinkModalOverlay = overlay;
}

function _shortGraphNodeLabel(node) {
  return String(node && (node.label || node.title || node.summary || node.content || '')).trim().slice(0, 24) || '节点';
}

function selectLinkArrow(btn) {
  const parent = btn && btn.closest ? btn.closest('.graph-link-arrow-options') : null;
  if (!parent) return;
  parent.querySelectorAll('.graph-link-arrow-option').forEach(item => item.classList.remove('active'));
  btn.classList.add('active');
}

function closeLinkEdgeModal() {
  if (graphLinkModalOverlay) {
    graphLinkModalOverlay.remove();
    graphLinkModalOverlay = null;
  }
}

function saveLinkEdge(edgeKey, fromId, toId) {
  const text = (document.getElementById('linkEdgeRelation')?.value || '').trim();
  const fromNode = _findGraphNode(fromId);
  const toNode = _findGraphNode(toId);
  if (!fromNode || !toNode || fromId === toId) return;
  _pushGraphUndo();
  const state = _graphState();
  state.connections = state.connections || [];
  let conn = null;
  if (edgeKey) {
    conn = state.connections.find(item => _edgeKey(item) === edgeKey) || null;
  }
  if (!conn) {
    conn = state.connections.find(item => item.link && String(item.from) === String(fromId) && String(item.to) === String(toId)) || null;
  }
  if (!conn) {
    conn = { from: fromId, fromPort: 'link-0', to: toId, toPort: 'link-0', type: 'custom', custom: true, link: true };
    state.connections.push(conn);
  }
  conn.link = true;
  conn.relation = text;
  conn.label = text;
  conn.arrow = document.querySelector('.graph-link-arrow-option.active')?.dataset?.arrow || conn.arrow || 'right';
  // 曲线样式：仅在弹窗里明确选择了样式时才改写，保留手柄精调的自定义曲线
  if (linkCurvePending === 'default') {
    delete conn.curve;
  } else if (linkCurvePending === 'straight') {
    conn.curve = { shape: 'straight' };
  } else if (linkCurvePending === 'smooth' || linkCurvePending === 's') {
    const anchors = _linkCurveAnchors(_edgeKey(conn));
    if (anchors) {
      conn.curve = computeLinkCurveOffsets(linkCurvePending, anchors.p1, anchors.p2, linkCurveBendFactor);
    }
  }
  linkCurvePending = null;
  _saveGraphState(state);
  closeLinkEdgeModal();
  renderGraphCanvas();
}

function deleteLinkEdge(edgeKey) {
  if (!edgeKey) return;
  _pushGraphUndo();
  const state = _graphState();
  state.connections = (state.connections || []).filter(item => _edgeKey(item) !== edgeKey);
  if (graphView.edgeCurveEditKey === edgeKey) graphView.edgeCurveEditKey = null;
  linkCurveUndoPushed = false;
  _saveGraphState(state);
  closeLinkEdgeModal();
  renderGraphCanvas();
}

// ===== 单击/双击入口 =====
// 单击联系线：直接进入手柄精调（由画布 click 处理器调用 enterLinkCurveEdit）
// 双击联系线：打开本弹窗（由画布 dblclick 处理器调用 openLinkEdgeModal）

// 弹窗里的「手柄精调曲线」按钮：关弹窗并进入钢笔式编辑态
function editLinkCurveFromModal(edgeKey) {
  if (!edgeKey) return;
  closeLinkEdgeModal();
  enterLinkCurveEdit(edgeKey);
}

// ===== 联系线贝塞尔曲线：预设样式 + 钢笔式手柄编辑 =====

function selectLinkCurve(btn) {
  const parent = btn && btn.closest ? btn.closest('.graph-link-curve-options') : null;
  if (!parent) return;
  parent.querySelectorAll('.graph-link-curve-option').forEach(item => item.classList.remove('active'));
  btn.classList.add('active');
  linkCurvePending = btn.dataset.curve || null;
}

function updateLinkCurveBend(value) {
  const factor = Math.max(0, Math.min(100, Number(value) || 0)) / 100;
  linkCurveBendFactor = factor * 0.6;
  const valEl = document.getElementById('linkCurveBendVal');
  if (valEl) valEl.textContent = String(Math.round(factor * 100));
}

// 按预设形状生成控制点偏移（相对两端锚点），bend 为连线长度比例
function computeLinkCurveOffsets(shape, p1, p2, bend) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bow = len * (Number.isFinite(bend) ? bend : 0.3);
  if (shape === 's') {
    // S 弯：两个控制点在法线的相反两侧
    return {
      dx1: dx * 0.3 + nx * bow,
      dy1: dy * 0.3 + ny * bow,
      dx2: -dx * 0.3 - nx * bow,
      dy2: -dy * 0.3 - ny * bow,
    };
  }
  // 平滑弯：同侧弓形
  return {
    dx1: dx * 0.35 + nx * bow,
    dy1: dy * 0.35 + ny * bow,
    dx2: -dx * 0.35 + nx * bow,
    dy2: -dy * 0.35 + ny * bow,
  };
}

// 取联系线两端的锚点与边对象（与 _redrawEdges 的取点方式一致）
function _linkCurveAnchors(edgeKey) {
  const edge = (graphView.edges || []).find(item => _edgeKey(item) === edgeKey);
  if (!edge) return null;
  const a = graphView.nodeById[edge.from];
  const b = graphView.nodeById[edge.to];
  if (!a || !b) return null;
  const sourceEl = graphInner?.querySelector('[data-node-id="' + edge.from + '"][data-port-id="' + edge.fromPort + '"]');
  const targetEl = graphInner?.querySelector('[data-node-id="' + edge.to + '"][data-port-id="' + edge.toPort + '"]');
  return { p1: _portAnchor(a, sourceEl, true), p2: _portAnchor(b, targetEl, false), edge };
}

function enterLinkCurveEdit(edgeKey) {
  const found = _linkCurveAnchors(edgeKey);
  if (!found || !found.edge || !found.edge.link) return;
  // 已处于同一条线的编辑态（如手柄拖拽结束后的 click 事件）时直接忽略
  if (graphView.edgeCurveEditKey === edgeKey) return;
  _ensureLinkCurveDragListeners();
  graphView.edgeCurveEditKey = edgeKey;
  linkCurveUndoPushed = false;
  // 尚无自定义曲线时，把当前默认形状物化为偏移，手柄才有合理的初始位置
  const curve = found.edge.curve;
  if (!curve || (!Number.isFinite(curve.dx1))) {
    if (curve && curve.shape === 'straight') {
      found.edge.curve = {
        dx1: (found.p2.x - found.p1.x) / 3,
        dy1: (found.p2.y - found.p1.y) / 3,
        dx2: (found.p2.x - found.p1.x) / 3,
        dy2: (found.p2.y - found.p1.y) / 3,
      };
    } else {
      found.edge.curve = _linkDefaultCurveOffsets(found.p1, found.p2);
    }
  }
  if (typeof showToast === 'function') showToast('拖动圆点调整曲线；点击空白处或按 Esc 退出');
  if (typeof _redrawEdges === 'function') _redrawEdges();
}

function exitLinkCurveEdit() {
  if (!graphView.edgeCurveEditKey) return;
  graphView.edgeCurveEditKey = null;
  linkCurveUndoPushed = false;
  if (typeof _redrawEdges === 'function') _redrawEdges();
}

function _beginLinkCurveDrag(edgeKey, which, event) {
  const found = _linkCurveAnchors(edgeKey);
  if (!found || !found.edge || !found.edge.link) return;
  if (!found.edge.curve || !Number.isFinite(found.edge.curve.dx1)) {
    found.edge.curve = _linkDefaultCurveOffsets(found.p1, found.p2);
  }
  if (!linkCurveUndoPushed) {
    if (typeof _pushGraphUndo === 'function') _pushGraphUndo();
    linkCurveUndoPushed = true;
  }
  // 记录画布本地坐标系下的起点与控制点绝对位置：
  // 之后每帧用实时变换(client→local)反推增量，拖拽中缩放/平移都不会让曲线跳变
  const startLocal = (typeof _clientToGraphLocal === 'function')
    ? _clientToGraphLocal(event.clientX, event.clientY)
    : { x: event.clientX, y: event.clientY };
  linkCurveDrag = {
    edgeKey,
    which,
    startLocal,
    startC1: { x: found.p1.x + (found.edge.curve.dx1 || 0), y: found.p1.y + (found.edge.curve.dy1 || 0) },
    startC2: { x: found.p2.x + (found.edge.curve.dx2 || 0), y: found.p2.y + (found.edge.curve.dy2 || 0) },
  };
  try { event.target.setPointerCapture(event.pointerId); } catch { /* ignore */ }
}

function _ensureLinkCurveDragListeners() {
  if (linkCurveListenersBound) return;
  linkCurveListenersBound = true;
  document.addEventListener('pointerdown', event => {
    // 右键/中键不计入双击检测、不进入手柄拖拽（与 graph-workflow.js 的 pointerdown
    // 入口过滤同口径，M1 细化）：快速右双击联系线不再误开编辑弹窗，右键只走菜单链路
    if (event.button !== 0) return;
    const handle = event.target && event.target.closest
      ? event.target.closest('.graph-edge-handle, .graph-curve-knob-hit')
      : null;
    if (handle && handle.dataset.edgeKey) {
      event.preventDefault();
      event.stopPropagation();
      _beginLinkCurveDrag(handle.dataset.edgeKey, handle.dataset.handle, event);
      return;
    }
    // 双击检测必须在 pointerdown 做（重渲染前、且不受 click 改派影响）：
    // 进/出精调态都会重绘替换 SVG 元素，第二次点击的 click 事件常被浏览器
    // 改派到公共祖先容器，导致原生 dblclick 与 click 分支都收不到连线目标。
    const linkEl = event.target && event.target.closest
      ? event.target.closest('.graph-edge-link, .graph-edge-link-label')
      : null;
    const pressNow = Date.now();
    const lastPress = graphView._lastLinkEdgePress || null;
    if (linkEl && linkEl.dataset.edgeKey) {
      const pressKey = linkEl.dataset.edgeKey;
      if (lastPress && lastPress.key === pressKey && (pressNow - lastPress.t) < 450
          && Math.abs(lastPress.cx - event.clientX) < 10 && Math.abs(lastPress.cy - event.clientY) < 10) {
        graphView._lastLinkEdgePress = null;
        graphView.suppressClick = true;      // 吞掉本次手势的 click，避免再次进入精调态
        graphView.edgeCurveEditKey = null;
        openLinkEdgeModal(pressKey);
        return;
      }
      graphView._lastLinkEdgePress = { key: pressKey, t: pressNow, cx: event.clientX, cy: event.clientY };
    } else {
      graphView._lastLinkEdgePress = null;
    }
    if (graphView.edgeCurveEditKey) exitLinkCurveEdit();
  }, true);
  document.addEventListener('pointermove', event => {
    if (!linkCurveDrag) return;
    const edge = (graphView.edges || []).find(item => _edgeKey(item) === linkCurveDrag.edgeKey);
    if (!edge) return;
    // 用实时变换把当前指针位置换算到画布本地坐标系：
    // 拖拽期间缩放/平移发生变化时，控制点仍严格跟随指针，不会跳变
    const cur = (typeof _clientToGraphLocal === 'function')
      ? _clientToGraphLocal(event.clientX, event.clientY)
      : { x: event.clientX, y: event.clientY };
    const ddx = cur.x - linkCurveDrag.startLocal.x;
    const ddy = cur.y - linkCurveDrag.startLocal.y;
    const anchors = _linkCurveAnchors(linkCurveDrag.edgeKey);
    if (!anchors) return;
    edge.curve = {
      dx1: (linkCurveDrag.startC1.x + (linkCurveDrag.which === 'c1' ? ddx : 0)) - anchors.p1.x,
      dy1: (linkCurveDrag.startC1.y + (linkCurveDrag.which === 'c1' ? ddy : 0)) - anchors.p1.y,
      dx2: (linkCurveDrag.startC2.x + (linkCurveDrag.which === 'c2' ? ddx : 0)) - anchors.p2.x,
      dy2: (linkCurveDrag.startC2.y + (linkCurveDrag.which === 'c2' ? ddy : 0)) - anchors.p2.y,
    };
    if (typeof requestAnimationFrame === 'function') {
      if (!linkCurveDrag.raf) {
        linkCurveDrag.raf = requestAnimationFrame(() => {
          linkCurveDrag && (linkCurveDrag.raf = 0);
          if (typeof _redrawEdges === 'function') _redrawEdges();
        });
      }
    } else if (typeof _redrawEdges === 'function') {
      _redrawEdges();
    }
  });
  document.addEventListener('pointerup', () => {
    if (!linkCurveDrag) return;
    const drag = linkCurveDrag;
    linkCurveDrag = null;
    const viewEdge = (graphView.edges || []).find(item => _edgeKey(item) === drag.edgeKey);
    const state = _graphState();
    state.connections = state.connections || [];
    const conn = state.connections.find(item => item.link && _edgeKey(item) === drag.edgeKey)
      || state.connections.find(item => _edgeKey(item) === drag.edgeKey);
    if (conn && viewEdge && viewEdge.curve) {
      conn.curve = { ...viewEdge.curve };
      conn.link = true;
      _saveGraphState(state);
    }
    if (typeof _redrawEdges === 'function') _redrawEdges();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && graphView.edgeCurveEditKey) exitLinkCurveEdit();
  });
}

window.selectLinkArrow = selectLinkArrow;
window.toggleGraphLinkMode = toggleGraphLinkMode;
window.openLinkEdgeModal = openLinkEdgeModal;
window.closeLinkEdgeModal = closeLinkEdgeModal;
window.saveLinkEdge = saveLinkEdge;
window.deleteLinkEdge = deleteLinkEdge;
window.selectLinkCurve = selectLinkCurve;
window.updateLinkCurveBend = updateLinkCurveBend;
window.enterLinkCurveEdit = enterLinkCurveEdit;
window.exitLinkCurveEdit = exitLinkCurveEdit;
window.editLinkCurveFromModal = editLinkCurveFromModal;
