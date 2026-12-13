// ===== PhyMathia 知识网络画布：画布渲染、交互动作、选择与拖拽 =====

// T68：mermaid 节点级可见性门控——恢复画布此前对整图 .mermaid 全量即时解析
// （首屏长任务大头之一）。改 IntersectionObserver：含 mermaid 块的节点进视口
// （含 800px 余量，平移先解析后可见）才逐节点解析，长任务拆小；renderMermaidInElement
// 按 data-processed 跳已解析块、SVG 结果另有缓存，二次进入近免费。观察器在每次
// 全量重建后重挂（graphInner 会换实例）。
let _mermaidIO = null;
function _scheduleGraphMermaidRender() {
  clearTimeout(_graphMermaidTimer);
  _graphMermaidTimer = setTimeout(() => {
    _graphMermaidTimer = null;
    if (typeof renderMermaidInElement !== 'function' || !graphInner) return;
    if (!('IntersectionObserver' in window)) { renderMermaidInElement(graphInner).catch(() => {}); return; }
    const pendingNodes = Array.from(graphInner.querySelectorAll('.graph-node'))
      .filter(n => n.querySelector('.mermaid:not([data-processed="true"])'));
    if (!pendingNodes.length) return;
    if (_mermaidIO) _mermaidIO.disconnect();
    _mermaidIO = new IntersectionObserver(entries => {
      const hits = entries.filter(e => e.isIntersecting).map(e => e.target);
      if (!hits.length) return;
      hits.forEach(el => _mermaidIO.unobserve(el));
      // 节点可能在等待期被重建移除——已不在文档里的跳过
      for (const el of hits) {
        if (el.isConnected) renderMermaidInElement(el).catch(() => {});
      }
    }, { root: null, rootMargin: '800px 0px', threshold: 0 });
    pendingNodes.forEach(n => _mermaidIO.observe(n));
  }, 500);
}

function renderGraphCanvas(streaming) {
  graphCanvas = document.getElementById('graphCanvas');
  if (!graphCanvas) return;
  if (streaming) {
    clearTimeout(_graphMermaidTimer);
    _graphMermaidTimer = null;
  }
  const state = _graphState();
  const messages = _getChatHistory();
  graphView.selectedNodeIds = new Set();
  graphView.boxSelect = null;
  if (streaming && graphInner && graphView.nodes.length && messages.length) {
    _patchGraphStreaming(messages, state);
    return;
  }
  const appContainer = document.querySelector('.app-container');

  // T152：草稿卡是纯内存节点（不入 state），这里的全量清空会连卡带字一起冲掉
  // （发送开始/流结束/Φ 改图都走全量重建）——清空前先收集现存草稿，重建后带回
  const draftCarry = _collectDraftCarry();
  _removeSelectionBox();
  graphCanvas.innerHTML = '';
  graphView.nodes = [];
  graphView.edges = [];
  graphView.nodeById = {};
  if (!messages.length) {
    if (!(state.customNodes || []).length) {
      appContainer?.classList.add('graph-empty-active');
      graphView.selectMode = false;
      graphCanvas.innerHTML = `
        <div class="graph-new-session-wrap">
          <div class="graph-node graph-node-root graph-new-session-node">
            <div class="graph-node-header"><span class="graph-node-badge">新问题</span></div>
            <div class="graph-node-label">PhyMathia 探索网</div>
            <textarea class="graph-new-session-input" placeholder="问一个物理或数学问题..." onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();window.sendGraphNewSession(this)}"></textarea>
            <div class="graph-new-session-actions">
              <button class="graph-new-session-btn" onclick="sendGraphNewSession(this)">提问</button>
            </div>
          </div>
        </div>`;
      _applyGraphTextSelectionMode();
      return;
    }
    appContainer?.classList.remove('graph-empty-active');
  }
  appContainer?.classList.remove('graph-empty-active');

  // 裸图标浮层（2026-09-24 拍板：玻璃胶囊与右上角同质化）——容器只留布局不带磨砂，
  // 按钮静息透明、hover/激活才出小片；别给逐个按钮套 backdrop-filter，十来个 blur 层白烧性能。
  // 同日二拍：12 键一长条拆两簇——右下「看图 + 助手 + 产出」，左下「改图与审查」
  // （--left 变体，graph-override.css 第 4 段）；两个审查面板都锚在左下 fixed，
  // 2026-11-15 二拍把「修改历史」触发钮也放回左簇与面板同侧（图体检仍收在右下 ⋯）。
  const toolbar = document.createElement('div');
  toolbar.className = 'graph-canvas-toolbar';
  // 2026-11-15 方案 B（用户拍板）：同类动作合并进凹槽、低频项收进「⋯」。
  // 动机是「看不清」——三个叠加的原因：①细线图标静息无底板、浮在壁纸纹理上发虚；
  // ②9 枚按钮等距平铺，「+ −」（改视野）与「A− A+」（改字号）语义不同却同权重挨着；
  // ③SVG 线性图标与 ⌂ ⌗ 这类 Unicode 字形混排，小字号下后者笔画糊成一团。
  // 对策：视野（− 比例 + 适应）与字号各成一槽，槽自带浅底＝给图标承托；⌂/⌗ 换成
  // 同族线性图标（四角展开＝适应画布、方格＝整理）；散钮仍裸图标（2026-09-24 拍板不可回退）。
  // 缩放比例显示在槽中间——「现在多大」不用点按钮也看得见，也顺带把 −/+ 的语义钉死。
  const svgHead = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  toolbar.innerHTML = '<button class="graph-tool-btn graph-search-btn" onclick="toggleGraphSearchPanel()" data-tip="搜索节点" aria-label="搜索节点" aria-pressed="false">'
    + svgHead + '<circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.65" y2="16.65"></line>'
    + '</svg></button>'
    + '<div class="graph-tool-group" role="group" aria-label="视野">'
    + '<button class="graph-tool-btn graph-zoom-step" onclick="zoomGraph(0.85)" data-tip="缩小" aria-label="缩小">'
    + svgHead + '<path d="M6 12h12"></path></svg></button>'
    + '<button class="graph-tool-btn graph-zoom-readout" onclick="graphZoomReset()" data-tip="回到 100%" aria-label="当前缩放 100%，点击复位">100%</button>'
    + '<button class="graph-tool-btn graph-zoom-step" onclick="zoomGraph(1.2)" data-tip="放大" aria-label="放大">'
    + svgHead + '<path d="M12 6v12"></path><path d="M6 12h12"></path></svg></button>'
    + '<span class="graph-tool-sep" aria-hidden="true"></span>'
    + '<button class="graph-tool-btn" onclick="fitGraph()" data-tip="适应画布" aria-label="适应画布">'
    + svgHead + '<path d="M9 4H5a1 1 0 0 0-1 1v4"></path><path d="M15 4h4a1 1 0 0 1 1 1v4"></path>'
    + '<path d="M9 20H5a1 1 0 0 1-1-1v-4"></path><path d="M15 20h4a1 1 0 0 0 1-1v-4"></path></svg></button>'
    + '</div>'
    + '<div class="graph-tool-group" role="group" aria-label="字号">'
    + '<button class="graph-tool-btn graph-text-btn" onclick="graphTextScaleStep(-1)" data-text-scale-btn="-1" data-tip="字号调小" aria-label="字号调小">A−</button>'
    + '<button class="graph-tool-btn graph-text-btn" onclick="graphTextScaleStep(1)" data-text-scale-btn="1" data-tip="字号调大" aria-label="字号调大">A+</button>'
    + '</div>'
    // 自动整理是高频动作（2026-11-15 用户回拍）：方案 B 初版把它收进 ⋯，用一次就得多点一下，
    // 拿回主栏做散钮，位置沿用改版前的相对次序（字号槽之后、Φ 之前）。只有 ≤560px 窄屏
    // 空间实在放不下才降级进 ⋯（见 CSS .graph-more-item--compact），宽屏永远直接可见。
    + '<button class="graph-tool-btn graph-tool-arrange" onclick="autoArrangeGraph()" data-tip="自动整理" aria-label="自动整理">'
    + svgHead + '<rect x="4" y="4" width="6" height="6" rx="1.5"></rect><rect x="14" y="4" width="6" height="6" rx="1.5"></rect>'
    + '<rect x="4" y="14" width="6" height="6" rx="1.5"></rect><rect x="14" y="14" width="6" height="6" rx="1.5"></rect>'
    + '</svg></button>'
    + '<button class="graph-tool-btn graph-tool-more" onclick="toggleGraphToolbarMore(event)" data-tip="更多" aria-label="更多工具" aria-haspopup="true" aria-expanded="false">'
    + svgHead + '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"></circle><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"></circle>'
    + '<circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"></circle></svg></button>'
    + '<button class="graph-tool-btn graph-harness-btn" onclick="toggleGraphPet()" data-tip="Φ 网络助手" aria-label="Φ 网络助手" aria-pressed="true">'
    + '<span class="graph-harness-btn-phi">Φ</span></button>'
    + '<button class="graph-tool-btn graph-export-btn" onclick="toggleGraphExportMenu()" data-tip="导出" aria-label="导出">'
    + '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M5 21h14"></path>'
    + '</svg></button>'
    // ⋯ 菜单＝低频画布工具的「收纳位」（2026-11-15 用户二拍：这个位置要留着）。
    // 修改历史原先也窝在这里，但它的面板是 fixed 左下（left:16 / bottom:72），
    // 点一下要横跨整屏才看得见结果——已挪回左簇做直钮，与面板上下相邻。
    // 这里留审查（图体检）＋折叠/展开全部节点与快捷键速查；自动整理是窄屏专属副本。
    + '<div class="graph-tool-more-menu" role="menu" hidden>'
    + '<button class="graph-more-item graph-more-item--compact" role="menuitem" onclick="autoArrangeGraph();closeGraphToolbarMore()">'
    + svgHead + '<rect x="4" y="4" width="6" height="6" rx="1.5"></rect><rect x="14" y="4" width="6" height="6" rx="1.5"></rect>'
    + '<rect x="4" y="14" width="6" height="6" rx="1.5"></rect><rect x="14" y="14" width="6" height="6" rx="1.5"></rect></svg>'
    + '<span>自动整理</span></button>'
    + '<button class="graph-more-item" role="menuitem" onclick="toggleGraphConsistencyPanel();closeGraphToolbarMore()">'
    + svgHead + '<path d="M12 2l8 3v6c0 5-3.5 8.5-8 11-4.5-2.5-8-6-8-11V5z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>'
    + '<span>图体检</span></button>'
    + '<button class="graph-more-item" role="menuitem" onclick="graphToggleAllNodesMinimize();closeGraphToolbarMore()">'
    + svgHead + '<polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline>'
    + '<line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>'
    + '<span id="graphMoreMinimizeLabel">折叠全部节点</span></button>'
    // 快捷键速查（2026-11-15，backlog #469）：内容由 hotkeys.js 注册表自动渲染，
    // 只列真实支持的键。也可直接按 ? 打开。
    + '<button class="graph-more-item" role="menuitem" onclick="phyOpenHotkeyHelp();closeGraphToolbarMore()">'
    + svgHead + '<circle cx="12" cy="12" r="9"></circle>'
    + '<path d="M9.6 9.2a2.5 2.5 0 1 1 3.9 2.1c-1 .7-1.5 1.2-1.5 2.3"></path>'
    + '<line x1="12" y1="17" x2="12" y2="17"></line></svg>'
    + '<span>快捷键速查（?）</span></button>'
    + '</div>';
  graphCanvas.appendChild(toolbar);
  _zoomReadoutEl = toolbar.querySelector('.graph-zoom-readout');
  const toolbarEdit = document.createElement('div');
  toolbarEdit.className = 'graph-canvas-toolbar graph-canvas-toolbar--left';
  // 左簇＝改图三件（选择文字 / 联系 / 分组）＋修改历史（2026-11-15 用户回拍）。
  // 历史面板固定在左下（left:16 / bottom:72），按钮挪回左簇后与面板同侧、上下相邻，
  // 还省掉一次菜单点击；图体检仍属低频审查，留在右下 ⋯ 里。联系模式的图标同时从
  // 「两弧夹一线」换成标准链环（lucide link）：原图在 19px 下两条弧与中线糊成一坨。
  toolbarEdit.innerHTML = '<button class="graph-tool-btn graph-select-btn" onclick="graphToggleTextSelection()" data-tip="选择文字" aria-label="选择文字" aria-pressed="false">'
    + svgHead + '<path d="M8 4v16"></path><path d="M16 4v16"></path><path d="M12 2v20"></path>'
    + '</svg></button>'
    + '<button class="graph-tool-btn graph-link-btn" onclick="toggleGraphLinkMode()" data-tip="联系两点" aria-label="联系模式" aria-pressed="false">'
    + svgHead + '<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"></path>'
    + '<path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"></path></svg></button>'
    + '<button class="graph-tool-btn" onclick="graphCreateGroup()" data-tip="建成分组" aria-label="将选中节点创建为分组">'
    + svgHead + '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>'
    + '<line x1="12" y1="11" x2="12" y2="17"></line><line x1="9" y1="14" x2="15" y2="14"></line>'
    + '</svg></button>'
    + '<span class="graph-tool-sep" aria-hidden="true"></span>'
    + '<button class="graph-tool-btn graph-history-btn" onclick="toggleGraphHistoryPanel()" data-tip="修改历史" aria-label="修改历史">'
    + svgHead + '<circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15.5 14"></polyline>'
    + '</svg></button>';
  graphCanvas.appendChild(toolbarEdit);
  // 工具条新建完同步一次字号按钮的 tooltip（顶层应用时它还不存在）
  _applyGraphTextScale();
  // 缩放读数同理：首帧的 _applyGraphTransform 在 rAF 里，这次先把上次的 zoom 填上，免得闪一个 100%
  _syncGraphZoomReadout(_graphState().zoom);
  _applyGraphTextSelectionMode();
  _applyGraphLinkMode();
  if (typeof window.syncGraphPetToggleButton === 'function') window.syncGraphPetToggleButton();
  _syncGraphSearchButtonState();
  if (graphSearchOpen) requestAnimationFrame(_performGraphSearch);

  graphInner = document.createElement('div');
  graphInner.className = 'graph-canvas-inner';
  graphCanvas.appendChild(graphInner);
  _bindGraphActionBus(graphInner); // 516：data-act 动作总线（见 graph-render.js 尾部），幂等挂新容器

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'graph-edge-layer');
  svg.setAttribute('width', 1);
  svg.setAttribute('height', 1);
  graphEdgeLayer = svg;
  graphInner.appendChild(svg);

  const savedPositions = state.layoutVersion === LAYOUT_VERSION ? (state.positions || {}) : {};
  const needsFit = state.layoutVersion !== LAYOUT_VERSION || Object.keys(savedPositions).length === 0;

  const data = _buildGraphData(messages, state);
  graphView.defaultEdges = data.edges;
  graphView.nodes = data.nodes;
  graphView.nodeById = data.nodeById;
  graphView.edges = _resolveGraphEdges(state, data.edges, data.nodeById);
  graphView.groups = Array.isArray(state.groups) ? state.groups.map(group => ({ ...group })) : [];
  _syncGroupMembers();
  _reapplyDraftCarry(draftCarry); // T152：带回要赶在节点 html 拼接之前，草稿卡才会随重建重新渲染出来

  _katexPendingCaptures = []; // 只收本轮全量重建的节点（流式补丁期间的残留作废，重建会重新登记）
  const html = graphView.groups.map(group => _renderGroupHtml(group)).join('')
    + graphView.nodes.map(n => _renderNodeHtml(n, messages, state)).join('');
  graphInner.insertAdjacentHTML('beforeend', html);

  // T376：屏外卡挂 content-visibility（占位尺寸来自持久化 sizes），得赶在首帧
  // 布局之前——插完就挂，浏览器第一次排版即可跳过视口外的卡
  if (typeof _applyNodeLazyLayout === 'function') _applyNodeLazyLayout(state);

  _applyGraphTransform();

  requestAnimationFrame(() => {
    // T69：KaTeX 可视性分档——只铺视口内节点，屏外的进视口再分批补铺；
    // 渲染记忆回填也只收实际铺过的节点（helper 内部处理）
    if (typeof _graphKatexVisiblePass === 'function') _graphKatexVisiblePass();
    else if (typeof renderMath === 'function') renderMath(graphInner);
    if (typeof _initVizIframes === 'function') _initVizIframes(graphInner);
    _measureNodes();
    if (needsFit) _runLayout(true);
    // 旧档的 x 是按老口径存的；列几何改了之后每次重建都先落回列心，
    // 否则层带在 0..N、节点还散在旧坐标，看起来像分列彻底失灵。
    if (typeof _realignGraphColumns === 'function') {
      const aligned = _realignGraphColumns({ force: true, silentUpdate: true, silentEdges: true });
      if (aligned && aligned.moved.length) {
        if (needsFit && typeof fitGraph === 'function') fitGraph();
        if (typeof _savePositions === 'function') _savePositions();
        // needsFit 路径的 transform 已随 _runLayout 写到力学模拟位：静默落列心后必须
        // 补一次全量刷新，否则首帧 DOM 与模型/存档脱节上千像素（下次重建整排跳位）。
        if (needsFit) _updateNodeTransforms();
      }
    }
    // 实体落座（2026-11-24）：旧档/导入/恢复里压着的卡在这里清掉——有存档坐标的先落座
    // （先建的先落），还没存过位的新节点最后落座＝给所有人让位。挪了人就落盘，否则
    // 下次重建又读回压着的旧坐标、再排一遍。
    if (typeof _resolveGraphNodeOverlaps === 'function') {
      const pushed = _resolveGraphNodeOverlaps({ prior: Object.keys(savedPositions) });
      if (pushed.length) {
        if (typeof _savePositions === 'function') _savePositions();
        _updateNodeTransforms();
      }
    }
    if (!needsFit) {
      _updateNodeTransforms();
      if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    }
    _redrawEdges();
    // 首帧的边是拿「此刻」的端口矩形画的：屏外卡（T376 content-visibility）此刻只有
    // 占位尺寸，真身要等它进视口才排——把卡几何交给 ResizeObserver 盯着，尺寸一变就
    // 重锚受影响的边，免得用户把卡放大到眼前时线端悬在卡外（详见 _observeNodeGeometry）
    if (typeof _observeNodeGeometry === 'function') _observeNodeGeometry();
    // 预览渲染归族至 harness-preview.js（T261 拆分）：viewer 子集无该文件，守卫调用
    if (typeof _renderGraphHarnessPreview === 'function') _renderGraphHarnessPreview();
    _scheduleGraphMermaidRender();
  });

  if (state.layoutVersion !== LAYOUT_VERSION) {
    state.layoutVersion = LAYOUT_VERSION;
    _saveGraphState(state);
  }
}

function sendGraphNewSession(el) {
  const node = el && el.closest ? el.closest('.graph-new-session-node') : null;
  const input = node && node.querySelector('.graph-new-session-input');
  const text = input ? input.value.trim() : '';
  if (text && typeof window.startQuestionWorkflow === 'function') window.startQuestionWorkflow(text);
}

function graphModuleAction(action, nodeId) {
  const node = _findGraphNode(nodeId);
  if (!node) return;
  // 最小化对消息派生节点与自定义节点统一处理（自定义节点没有 messageIndex）
  if (action === 'minimize') {
    _toggleGraphNodeMinimize(node);
    return;
  }
  const messages = _getChatHistory();
  const message = node.messageIndex >= 0 ? messages[node.messageIndex] : null;
  const parentId = String((message && message.timestamp) || node.timestamp || '');
  // T361：追问一律落工作流链路（宿主节点现场解析），消息簇链路退役——
  // 自定义节点（messageIndex<0）过去在这里直接 return，两条链路语义不一致（T363）。
  // confused（没看懂）分支已随 T335 整体退役（2026-10-17），不再有这条 action。
  if (action === 'followup') {
    if (typeof followUpModule === 'function') followUpModule(node.moduleKey || 'extend', parentId, undefined, node.id);
  } else if (action === 'delete') {
    _deleteSingleGraphNode(node);
  }
}

// ===== T361：分支入口的宿主节点解析（消息派生节点与自定义节点同口径）=====
// 画布上的「追问/方向钮/苏格拉底作答」过去各自按消息锚点走消息链；退役后一律
// 先解析出宿主节点 id（自定义节点按 timestamp+moduleKey 匹配，消息派生节点按
// m-<ts>-<module> 复原，都落空再退回同 timestamp 的模块/回答节点），再交工作流建点。
function _resolveBranchHostNode(parentTs, sourceModule) {
  const ts = String(parentTs || '');
  if (!ts) return null;
  const state = (typeof _graphState === 'function') ? _graphState() : {};
  const custom = (typeof _findCustomBranchParent === 'function')
    ? _findCustomBranchParent(state.customNodes || [], ts, sourceModule || '')
    : null;
  if (custom) {
    const live = _findGraphNode(custom.id);
    if (live) return live;
  }
  const candidates = [];
  if (sourceModule) candidates.push(_graphNodeId('m', ts, sourceModule));
  if (sourceModule === 'extend') {
    candidates.push(_graphNodeId('m', ts, 'socratic'));
    candidates.push(_graphNodeId('m', ts, 'learn'));
  }
  candidates.push(_graphNodeId('a', ts));
  for (const id of candidates) {
    const node = _findGraphNode(id);
    if (node) return node;
  }
  // 兜底：同 timestamp 的模块/回答节点（自定义节点 timestamp 可能与消息不同）
  const byTs = (graphView.nodes || []).find(n => String(n.timestamp || '') === ts
    && (n.kind === 'module' || n.kind === 'answer')
    && (!sourceModule || !n.moduleKey || n.moduleKey === sourceModule));
  return byTs || null;
}

// 分支从宿主节点的哪个输出口长出去：按端口标签（追问/进阶学习/回答练习）在已渲染的
// 输出口里找，找不到退回 out-0（各模块基础出口表的第一口正好就是它）。
function _branchSourcePort(node, branchType) {
  if (!node) return 'out-0';
  const want = branchType === 'learn' ? ['进阶学习', '进阶方向']
    : branchType === 'socratic' ? ['回答练习', '问题1']
      : ['追问'];
  try {
    const el = (typeof graphInner !== 'undefined' && graphInner && graphInner.querySelector)
      ? graphInner.querySelector('[data-node-id="' + node.id + '"]') : null;
    if (el) {
      const raw = el.querySelectorAll ? el.querySelectorAll('.graph-output-port') : null;
      const ports = (raw && typeof raw.length === 'number') ? Array.prototype.slice.call(raw) : [];
      const decode = (v) => { try { return v ? decodeURIComponent(v) : ''; } catch (e) { return v || ''; } };
      for (const port of ports) {
        const label = decode(port.dataset && port.dataset.portLabel);
        if (want.includes(label)) return (port.dataset && port.dataset.portId) || 'out-0';
      }
      if (ports.length) return (ports[0].dataset && ports[0].dataset.portId) || 'out-0';
    }
  } catch (e) { /* 沙箱/半渲染态取不到 DOM 时按基础第一口 */ }
  return 'out-0';
}

// 批量折叠（⋯ 菜单）时抑制逐卡重画：下面每收一张卡都会量测＋重画边，N 张卡就是
// N 次全量重画。批量入口把这个标志置起，收尾统一跑一次（var 避免跨文件顶层 TDZ）。
var _graphBatchMinimize = false;

function _toggleGraphNodeMinimize(node) {
  const nextMinimized = !node.minimized;
  node.minimized = nextMinimized;
  const state = _graphState();
  if (node.messageIndex >= 0 && (node.kind === 'module' || node.kind === 'answer')) {
    // 消息派生模块/回答簇：沿用 collapsed 映射持久化
    const messages = _getChatHistory();
    const message = messages[node.messageIndex];
    const parentId = message ? String(message.timestamp || '') : '';
    const moduleKey = node.kind === 'module' ? node.moduleKey : 'answer';
    if (typeof window.setModuleVisibility === 'function') {
      window.setModuleVisibility(parentId, moduleKey, 'collapsed', nextMinimized);
    }
  } else if (state && Array.isArray(state.customNodes)) {
    // 自定义节点：minimized 状态直接写入 customNodes 并保存
    const idx = state.customNodes.findIndex(function (cn) { return String(cn.id) === String(node.id); });
    if (idx >= 0) {
      state.customNodes[idx].minimized = nextMinimized;
      _saveGraphState(state);
    }
  }
  const el = graphInner && graphInner.querySelector ? graphInner.querySelector('[data-node-id="' + node.id + '"]') : null;
  // T69：折叠卡当初没建内容子树（占位符），首次展开走整卡重建
  // （_refreshWorkflowNodeUi 自带 KaTeX/mermaid/测量/重画），不只是切类
  // 素材篮（2026-10-22 修复）：输入节点的出口长在卡片体内（每行一枚），折叠态
  // 改由输出列出口（见 _renderOutputPorts 折叠例外）。快路径只切 .minimized 类
  // 不重建 DOM，会留下两处隐患——隐藏的旧行口被 _graphPortEl 先查到（display:none
  // 的 rect 全 0，边锚点当场跑到画布左上角），且折叠态该有的输出列根本没生成。
  // 两个方向都走整卡重建，渲染函数成为唯一事实源。旧版输入节点（只读）出口本在
  // 输出列，不受影响，仍走快路径。
  const isSourceBasket = node.kind === 'source'
    && typeof _sourceIsLegacyNode === 'function' && !_sourceIsLegacyNode(node);
  if (el && (isSourceBasket || (!nextMinimized && el.querySelector('[data-body-ph]')))) {
    if (typeof _refreshWorkflowNodeUi === 'function') {
      _refreshWorkflowNodeUi(node);
      return;
    }
  }
  if (el) {
    el.classList.toggle('minimized', nextMinimized);
    if (nextMinimized) {
      el.style.removeProperty('width');
      el.style.removeProperty('min-width');
      el.style.removeProperty('max-width');
      el.style.removeProperty('height');
      el.style.removeProperty('min-height');
    } else {
      if (node.customWidth) {
        el.style.setProperty('width', node.customWidth + 'px', 'important');
        el.style.setProperty('min-width', node.customWidth + 'px', 'important');
        el.style.setProperty('max-width', node.customWidth + 'px', 'important');
      }
      if (node.customHeight) {
        el.style.setProperty('height', node.customHeight + 'px', 'important');
        el.style.setProperty('min-height', node.customHeight + 'px', 'important');
      }
    }
    const toggle = el.querySelector('.graph-node-minimize-toggle');
    if (toggle) {
      toggle.textContent = nextMinimized ? '+' : '−';
      toggle.title = nextMinimized ? '展开' : '最小化';
    }
    // 批量折叠时逐卡重画让给收尾那一次（大图上一键收几十张卡不至于卡住）
    if (!_graphBatchMinimize) {
      _measureNodes();
      _updateNodeTransforms();
      _redrawEdges();
    }
  }
}

function _startLinkDrag(event, portEl) {
  event.preventDefault();
  event.stopPropagation();
  const nodeEl = portEl.closest('.graph-node');
  const node = nodeEl ? _findGraphNode(nodeEl.dataset.nodeId) : null;
  if (!node) return;
  const isInput = portEl.classList.contains('graph-input-port');
  const decodeAttr = (value) => {
    try { return value ? decodeURIComponent(value) : ''; } catch (e) { return value || ''; }
  };
  let itemMeta = null;
  if (portEl.dataset.portItem) {
    try { itemMeta = JSON.parse(decodeAttr(portEl.dataset.portItem)); } catch (e) { itemMeta = null; }
  }
  graphView.linkDrag = {
    mode: isInput ? 'input' : 'output',
    nodeId: node.id,
    portId: portEl.dataset.portId,
    portMeta: {
      type: portEl.dataset.portType || (isInput ? 'input' : 'branch'),
      branchType: portEl.dataset.portBranch || (isInput ? '' : 'followup'),
      attribute: portEl.dataset.attribute || '',
      question: decodeAttr(portEl.dataset.portQuestion),
      level: portEl.dataset.portLevel || '',
      label: decodeAttr(portEl.dataset.portLabel),
      item: itemMeta,
      dragCreates: portEl.dataset.portDrag ? decodeAttr(portEl.dataset.portDrag) : '',
      // T264 内容类型管线：输出口 DOM 的 data-port-content-type（配方口有值）透传给
      // 拖拽对象，将来「输入口按内容类型点亮」等按类型的功能从这里取源数据
      contentType: portEl.dataset.portContentType || '',
    },
    pointerId: event.pointerId,
    currentX: null,
    currentY: null,
  };
  // ComfyUI 式搬移（2026-11-21）：从已连线输入口起拖＝搬移那条边（松手改指向），
  // 不再新增第二条。口上恰有一条入边才锁搬移；junction/hub 扇入口多线不锁
  // （搬哪条有歧义，保持原「新建」行为）。落空白仍是断开（松手分支原语义）。
  if (isInput) {
    const dragToPort = portEl.dataset.portId || 'in-0';
    const incoming = (graphView.edges || []).filter(edge =>
      edge.to === node.id && (edge.toPort || 'in-0') === dragToPort && edge.from !== node.id);
    if (incoming.length === 1) {
      graphView.linkDrag.movedEdge = {
        from: incoming[0].from,
        fromPort: incoming[0].fromPort || 'out-0',
        to: incoming[0].to,
        toPort: incoming[0].toPort || 'in-0',
        custom: !!incoming[0].custom,
      };
    }
  }
  graphView.pointerId = event.pointerId;
  graphView.moved = false;
  graphCanvas?.classList.add('linking');
  _applyLinkDragTypeHighlight();
  _redrawEdges();
}

// 拖线松手/悬停共用的「落点在哪个节点身上」：只认 .graph-node 祖先，落在端口上时
// 上层分支已先行处理，这里兜底返回同一节点（端口也在节点内）。
function _linkDragNodeEl(event) {
  if (!event.target || typeof event.target.closest !== 'function') return null;
  return event.target.closest('.graph-node');
}

// 拖线悬停高亮（2026-10-10 统一吸附）：指针下方是「松手即可吸附」的节点时打高亮，
// 让用户松手前就知道会连上。输出口拖拽认「能加输入口」的目标；输入口拖拽认「至少有
// 一个输出口」的目标；自己永远不高亮（自连禁）。指针捕获会让 event.target 恒为起点
// 端口，所以用 elementFromPoint 做真实命中测试。
function _updateLinkDragHover(clientX, clientY) {
  _clearLinkDragHover();
  const drag = graphView.linkDrag;
  if (!drag) return;
  const hit = (typeof document !== 'undefined' && document.elementFromPoint)
    ? document.elementFromPoint(clientX, clientY)
    : null;
  const nodeEl = hit && typeof hit.closest === 'function' ? hit.closest('.graph-node') : null;
  if (!nodeEl || !graphInner || !graphInner.contains(nodeEl)) return;
  if (nodeEl.dataset.nodeId === drag.nodeId) return;
  if (drag.mode === 'output') {
    const target = _findGraphNode(nodeEl.dataset.nodeId);
    // junction（2026-10-11）固定单进口（不加口门里关着），但它就是合法的汇入
    // 落点——悬停高亮放行，松手走 _connectPorts 的 in-0 扇入
    const targetOk = target && (target.kind === 'junction'
      || (typeof _nodeCanAddInputPorts === 'function' && _nodeCanAddInputPorts(target)));
    if (targetOk) {
      nodeEl.classList.add('graph-link-drop-target');
    }
  } else if (nodeEl.querySelector('.graph-output-port')) {
    nodeEl.classList.add('graph-link-drop-target');
  }
}

function _clearLinkDragHover() {
  graphInner?.querySelectorAll('.graph-node.graph-link-drop-target').forEach(el => el.classList.remove('graph-link-drop-target'));
}

// T321 拖线类型对口点亮：拖拽端口带内容类型时（配方输出口 data-port-content-type /
// 配方具名输入口 data-port-type），把画布上对口端口点亮——输出口拖拽点亮同类型
// 输入口，输入口拖拽点亮同类型输出口。纯视觉指引：类型绝不拦线（2026-10-10 连线
// 自由化拍板），非对口端口照常可落。拖拽开始时一次性点亮（拖动中流式重渲染会掉类，
// 属可接受的瞬态缺口），结束统一清。注意与 _clearLinkDragHover 分开：后者每次
// pointermove 都跑，会把拖拽开始时点亮的类立刻抹掉。
function _applyLinkDragTypeHighlight() {
  _clearLinkDragTypeHighlight();
  const drag = graphView.linkDrag;
  if (!drag || !drag.portMeta || !graphInner || typeof graphInner.querySelectorAll !== 'function') return;
  let selector = '';
  if (drag.mode === 'output' && drag.portMeta.contentType) {
    selector = '.graph-input-port[data-port-type="' + drag.portMeta.contentType + '"]';
  } else if (drag.mode === 'input' && drag.portMeta.type
    && typeof RECIPE_PORT_TYPE_LABELS !== 'undefined' && RECIPE_PORT_TYPE_LABELS[drag.portMeta.type]) {
    // 输入口的 data-port-type 就是内容类型轴（T263），输出口的在 data-port-content-type（T264）
    selector = '.graph-output-port[data-port-content-type="' + drag.portMeta.type + '"]';
  }
  if (!selector) return;
  graphInner.querySelectorAll(selector).forEach(el => el.classList.add('graph-port-type-match'));
}

function _clearLinkDragTypeHighlight() {
  graphInner?.querySelectorAll('.graph-port.graph-port-type-match')
    .forEach(el => el.classList.remove('graph-port-type-match'));
}

function _connectPorts(fromNodeId, fromPort, toNodeId, toPort) {
  if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return;
  const fromNode = _findGraphNode(fromNodeId);
  const toNode = _findGraphNode(toNodeId);
  if (!_canConnect(fromNode, fromPort, toNode)) {
    _flashInvalidConnection();
    return;
  }
  _pushGraphUndo();
  const state = _graphState();
  state.connections = state.connections || [];
  state.removedEdges = state.removedEdges || [];
  state.connections = state.connections.filter(c => {
    const sameSource = c.from === fromNodeId && (c.fromPort || 'out-0') === fromPort;
    const sameInput = c.to === toNodeId && (c.toPort || 'in-0') === toPort;
    // junction（2026-10-11）扇出口子：源是中转节点时同源边不顶掉——out-0 一源
    // 可带多目标（1→多/多→多都靠这条）。hub 的同口互顶（汇聚口按"替换来源"语义）
    // 与 junction 的单口多线 fan-in 不互斥，各自原样。
    if (sameSource && fromNode.kind === 'junction') return true;
    return !sameSource && (toNode.kind !== 'hub' || !sameInput);
  });
  let resolvedToPort = toPort || 'in-0';
  // 统一吸附/自动长口（2026-10-10）：凡是过加口门的节点，连线一律「瞄准的口空着就用
  // 它、占用就顺延到下一个空口、口不够就长一个」——此前只有配方模块享有（T263），
  // hub 退役后多路汇拢全靠这条路径。isRoot 根卡基础口数与渲染口径一致取 0。
  if (typeof _nodeCanAddInputPorts === 'function' && _nodeCanAddInputPorts(toNode)) {
    const free = _freeModuleInputPort(state, toNodeId, resolvedToPort);
    resolvedToPort = free.port;
    const baseCount = toNode.isRoot ? 0 : _nodeBaseInputPortCount(toNode);
    state.inputPortCounts = state.inputPortCounts || {};
    state.inputPortCounts[toNodeId] = Math.max(
      state.inputPortCounts[toNodeId] || 0,
      Math.max(0, free.index - baseCount + 1)
    );
  }
  const edge = {
    from: fromNodeId,
    fromPort: fromPort || 'out-0',
    to: toNodeId,
    toPort: resolvedToPort,
    type: 'custom',
    custom: true,
  };
  state.removedEdges = state.removedEdges.filter(key => key !== _edgeKey(edge));
  state.connections.push(edge);
  _saveGraphState(state);
  // 建边会改输出口「待命名」继承身份（T266 是渲染时从 graphView.edges 现算的）——
  // 必须全量重渲染（内部自会重解析边），只重画线层不更新端口文字
  renderGraphCanvas();
}

// ComfyUI 式搬移收口（2026-11-21）：拖已连线输入口松手＝改写旧边指向，不新增第二条
// 线（_startLinkDrag 已在口上恰有一条入边时记 movedEdge）。与 _connectPorts 的差别：
// 不走统一吸附/自动长口——输入口序位原地不动（in-0 还是 in-0），这正是「改线」与
// 「加线」的分界。旧边是结构边（模块默认出口）时登记 removedEdges 顶替，防日后断开
// 该口时默认边复活；新输出口已有自定义线时按 sameSource 一口一线语义顶掉（与直接
// 连线的归宿一致；junction 扇出口不顶，模块默认边也不顶——socratic/learn 一对多是
// 特性，非多出口默认边被 custom 占用后由 _resolveGraphEdges 的 occupiedOutputs 自动
// 遮蔽）。落回原源口是无操作；落到目标节点自己的出口（自连）走 _canConnect 红闪、
// 边保持原样。无 movedEdge 时原样回落 _connectPorts（从空输入口起拖行为不变）。
function _finishInputLinkDrag(sourceNodeId, sourcePortId, drag) {
  const moved = drag && drag.movedEdge;
  if (!moved) {
    _connectPorts(sourceNodeId, sourcePortId, drag.nodeId, drag.portId);
    return;
  }
  const newFromPort = sourcePortId || 'out-0';
  if (sourceNodeId === moved.from && newFromPort === moved.fromPort) return;
  const fromNode = _findGraphNode(sourceNodeId);
  const toNode = _findGraphNode(moved.to);
  if (!_canConnect(fromNode, newFromPort, toNode)) {
    _flashInvalidConnection();
    return;
  }
  _pushGraphUndo();
  const state = _graphState();
  state.connections = state.connections || [];
  state.removedEdges = state.removedEdges || [];
  if (!(fromNode && fromNode.kind === 'junction')) {
    const stealKeys = new Set();
    for (const edge of (graphView.edges || [])) {
      if (edge.custom && edge.from === sourceNodeId && (edge.fromPort || 'out-0') === newFromPort
        && !(edge.to === moved.to && (edge.toPort || 'in-0') === moved.toPort)) {
        stealKeys.add(_edgeKey(edge));
      }
    }
    if (stealKeys.size) {
      state.connections = state.connections.filter(item => !stealKeys.has(_edgeKey(item)));
    }
  }
  const staleKey = _edgeKey(moved);
  const newEdge = { from: sourceNodeId, fromPort: newFromPort, to: moved.to, toPort: moved.toPort };
  if (moved.custom) {
    // 自定义边原地改写：一步撤销、输入口序位不动；拖拽期间底账被改（并行会话/
    // 撤销）找不到旧边时兜底摘旧＋建新
    const target = state.connections.find(item =>
      item.from === moved.from && (item.fromPort || 'out-0') === moved.fromPort
      && item.to === moved.to && (item.toPort || 'in-0') === moved.toPort);
    if (target) {
      target.from = newEdge.from;
      target.fromPort = newEdge.fromPort;
    } else {
      state.connections = state.connections.filter(item => _edgeKey(item) !== staleKey);
      state.connections.push({ ...newEdge, type: 'custom', custom: true });
    }
  } else {
    // 结构边（模块默认出口）：登记 removedEdges 顶替＋落自定义边，端口序位不变
    state.removedEdges = Array.from(new Set([...state.removedEdges, staleKey]));
    state.connections.push({ ...newEdge, type: 'custom', custom: true });
  }
  state.removedEdges = state.removedEdges.filter(key => key !== _edgeKey(newEdge));
  _saveGraphState(state);
  // 改边会改两侧输出口「待命名」继承身份（T266 渲染时现算）——必须全量重渲染
  renderGraphCanvas();
}

function _createQuestionNodeFromPort(sourceNode, sourcePortId, portMeta, x, y) {
  const state = _graphState();
  _pushGraphUndo();
  const nodeId = 'question-custom-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const sourceText = sourceNode.title || sourceNode.summary || _nodeStoredContent(sourceNode) || '该内容';
  state.customNodes = state.customNodes || [];
  state.customNodes.push({
    id: nodeId,
    kind: 'user',
    moduleKey: '',
    manual: true,
    content: '请讲解：' + sourceText,
    status: 'done',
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
    fileId: sourceNode.fileId || '',
    fileName: sourceNode.fileName || '',
    generatedNodeIds: [],
    category: sourceNode.category || 'other',
    formulas: sourceNode.formulas || [],
    sourceNodeId: sourceNode.id,
    x,
    y,
    depth: 2,
    targetAngle: 0,
    isRoot: false,
    timestamp: Date.now(),
    pinned: false,
    fixedX: null,
    fixedY: null,
    customWidth: 300,
    customHeight: null,
    w: 0,
    h: 0,
    vx: 0,
    vy: 0,
  });
  state.connections = state.connections || [];
  state.connections.push({
    from: sourceNode.id,
    fromPort: sourcePortId || 'out-0',
    to: nodeId,
    toPort: 'in-0',
    type: 'custom',
    custom: true,
  });
  _saveGraphState(state);
  renderGraphCanvas();
}

function _createBranchNodeFromOutput(sourceNodeId, sourcePortId, portMeta, x, y) {
  if (phyIsReadonly()) { phyReadonlyBlock('创建分支'); return; }
  const sourceNode = graphView.nodeById[sourceNodeId];
  if (!sourceNode || !portMeta) return;

  const label = String(portMeta.label || '');
  const type = String(portMeta.type || '');
  const branchType = String(portMeta.branchType || '');
  // 节点配方（P1）：出口声明的拖出目标（drag_creates）优先于内置启发式。
  // draft 不拦（落回下面的默认草稿路径）；user 建预填问题节点；connected:<key>
  // 建已连线的官方入口节点。未声明或非配方端口走原逻辑，内置节点行为零变化。
  const dragForm = String(portMeta.dragCreates || '');
  if (dragForm === 'user') {
    _createQuestionNodeFromPort(sourceNode, sourcePortId, portMeta, x, y);
    return;
  }
  if (/^connected:[a-z_]+$/.test(dragForm)) {
    _createConnectedManualNode(dragForm.slice('connected:'.length), x, y, sourceNodeId, sourcePortId);
    return;
  }
  const option = _findManualOptionByPort(portMeta);
  // 待命名附加输出口（＋手动加出、未连线继承名字）：身份未定，拖到空处不再预设
  // 「提问」——打开添加节点面板（与双击空白
  // 同款）由用户自己选；选中后经挂起连线（addBlankNodePendingLink →
  // _consumePendingPortLink）建点即自动连回本口，关闭面板则什么都不建。
  // 具名口不进此分支（身份已定，沿用各自拖出目标：问题/追问口→提问卡、
  // 配方口→drag_creates 声明）。
  // 269：显示名可能是「连线采纳来的」（匿名附加口连上输入口后继承下游身份——名字
  // 是下游类型不是提问语义），不能只认「待命名」三个字。身份现场按基础出口表重算
  // （与渲染 adopted 判定同一事实源）：序数落在表外＝附加口，已采纳名也走面板分支；
  // 不信拖拽 dataset 的显示名（采纳名渲染时已写进 dataset，手里那份 portMeta 已被污染）。
  const portIndex = parseInt(String(sourcePortId || 'out-0').replace('out-', ''), 10) || 0;
  const basePorts = typeof _nodeBaseOutputPorts === 'function' && typeof _getChatHistory === 'function'
    ? _nodeBaseOutputPorts(sourceNode, _getChatHistory())
    : null;
  const isAdditionalPort = Array.isArray(basePorts) && portIndex >= basePorts.length;
  // T272：junction 的单出口是基础口（恒在出口表内，附加口判定够不着），但它没有
  // 自己的拖出目标——拖空同样开添加节点面板（挂起连线同款），选中后自动接回本口；
  // 过去落到默认草稿路径建 draft 提问卡，从中继往外再接一个中转凭空多两步。
  // 素材篮条目口（2026-10-22 重做）：type 留空、身份=素材本身，拖空与待命名口
  // 同款打开添加节点面板自选（选中后经挂起连线自动接回本口）
  if (sourceNode.kind === 'source' && portMeta.item && portMeta.item.kind) {
    openAddBlankNodeModal(x, y);
    addBlankNodePendingLink = { sourceNodeId, sourcePortId: sourcePortId || 'out-0' };
    return;
  }
  if (label === '待命名' || isAdditionalPort || sourceNode.kind === 'junction') {
    openAddBlankNodeModal(x, y);
    addBlankNodePendingLink = { sourceNodeId, sourcePortId: sourcePortId || 'out-0' };
    return;
  }
  // 「没看懂」标签与 confused 分支已随 T335 退役（2026-10-17）——端口名单里没有它，
  // 拖线侧不会再产生 confused。
  const questionLike = label === '追问' || label === '直接问AI' || label === '回答练习'
    || /^追问/.test(label)
    || type === 'socratic'
    || type === 'learn'
    || branchType === 'continue'
    || branchType === 'learn';

  if (option && !questionLike) {
    _createConnectedManualNode(option.key, x, y, sourceNodeId, sourcePortId);
    return;
  }

  const messages = _getChatHistory();
  const sourceMessage = sourceNode.messageIndex >= 0 ? messages[sourceNode.messageIndex] : null;
  const sourceModule = sourceNode.moduleKey || '';
  const meta = {
    ...portMeta,
    sourceModule,
    parentId: String(sourceMessage?.timestamp || sourceNode.timestamp || ''),
    fromPort: sourcePortId || '',
  };
  const nodeId = 'draft-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const draftNode = {
    id: nodeId,
    kind: 'draft',
    x,
    y,
    w: 340,
    h: 180,
    vx: 0,
    vy: 0,
    isRoot: false,
    isBranch: true,
    messageIndex: -1,
    timestamp: Date.now(),
    moduleKey: sourceModule,
    // T152：标记所属会话——全量重渲带回草稿时只带本会话的，防切会话串场
    sessionId: _currentSessionId(),
    branchType: meta.branchType || 'followup',
    portMeta: meta,
    pinned: false,
    fixedX: null,
    fixedY: null,
    customWidth: 340,
    customHeight: null,
    minimized: false,
  };
  graphView.nodes.push(draftNode);
  graphView.nodeById[nodeId] = draftNode;
  graphView.edges.push({
    from: sourceNodeId,
    fromPort: sourcePortId || 'out-0',
    to: nodeId,
    toPort: 'in-0',
    type: 'draft',
    custom: true,
    draft: true,
  });
  graphInner.insertAdjacentHTML('beforeend', _renderDraftNodeHtml(draftNode));
  _measureNodes();
  _redrawEdges();
  _updateNodeTransforms();
}

function _findManualOptionByPort(portMeta) {
  const candidates = [portMeta?.label, portMeta?.attribute, portMeta?.type].filter(Boolean);
  return MANUAL_NODE_OPTIONS.find(option =>
    candidates.some(candidate => candidate === option.key || candidate === option.label)
  ) || null;
}

function _createConnectedManualNode(optionKey, x, y, sourceNodeId, sourcePortId) {
  const option = MANUAL_NODE_OPTIONS.find(item => item.key === optionKey);
  if (!option) return;
  _pushGraphUndo();
  const state = _graphState();
  state.customNodes = state.customNodes || [];
  const nodeId = option.key + '-custom-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  state.customNodes.push({
    id: nodeId,
    kind: option.kind,
    moduleKey: option.kind === 'module' || option.kind === 'hub' || option.kind === 'summary' || option.kind === 'note' ? option.key : '',
    manual: option.key === 'manual' || option.key === 'human_note' || option.key === 'note' || option.key === 'relation' || option.key === 'source',
    nodeType: option.key === 'human_note' ? 'understanding' : '',
    label: option.key === 'human_note' ? option.label : '',
    formula: '',
    source: option.key === 'manual' || option.key === 'human_note' || option.key === 'note' ? 'human' : 'ai',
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
    x,
    y,
    depth: option.kind === 'user' ? 1 : (option.kind === 'answer' || option.kind === 'direct') ? 2 : (option.key === 'summary' || option.key === 'note' ? 4 : 3),
    targetAngle: 0,
    isRoot: false,
    timestamp: Date.now(),
    pinned: false,
    fixedX: null,
    fixedY: null,
    customWidth: option.key === 'human_note' ? 280 : null,
    customHeight: null,
    w: 0,
    h: 0,
    vx: 0,
    vy: 0,
  });
  state.connections = state.connections || [];
  state.connections.push({
    from: sourceNodeId,
    fromPort: sourcePortId || 'out-0',
    to: nodeId,
    toPort: 'in-0',
    type: 'custom',
    custom: true,
  });
  _saveGraphState(state);
  renderGraphCanvas();
}

function _findDraftNode(nodeId) {
  return graphView.nodeById[nodeId] || null;
}

function buildGraphPathForAnchor(anchor) {
  const parentId = String(anchor?.parentId || '');
  if (!parentId) return [];
  const sourceModule = anchor?.sourceModule || '';
  let current = null;
  const candidates = [];
  // 复用分支父模块解析（含 extend → socratic/learn 别名），再回退答案节点
  const modId = (typeof _resolveBranchModuleId === 'function')
    ? _resolveBranchModuleId(graphView.nodeById || {}, { parentId, sourceModule, branchType: anchor?.branchType || '' })
    : null;
  if (modId) candidates.push(modId);
  candidates.push(_graphNodeId('a', parentId));
  for (const id of candidates) {
    current = _findGraphNode(id);
    if (current) break;
  }
  if (!current) {
    return [{ kind: 'answer', timestamp: parentId, module: sourceModule || '' }];
  }
  const ordered = [];
  const visited = new Set();
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    ordered.push(current);
    const incoming = (graphView.edges || []).find(edge => String(edge.to) === current.id);
    current = incoming ? _findGraphNode(incoming.from) : null;
  }
  ordered.reverse();
  return ordered.map(node => ({
    kind: node.kind,
    timestamp: node.timestamp || '',
    module: node.moduleKey || '',
    branchType: node.branchType || '',
  }));
}

function _findDraftSourceNodeId(nodeId) {
  const edge = (graphView.edges || []).find(e => String(e.to) === String(nodeId) && e.draft);
  return edge ? edge.from : '';
}

// T152：草稿输入的持久位在节点对象——textarea 的值只活在本帧 DOM，任何一次
// 全量重渲都会整卡重建；输入即写回，重建的卡从对象取值（见 _renderDraftNodeHtml）
function draftInputChanged(nodeId, value) {
  const node = _findDraftNode(nodeId);
  if (node && node.kind === 'draft') node.draftInput = String(value == null ? '' : value);
}

// 草稿框回车发送（2026-11-13）：草稿是 textarea（要能打多行），过去只有「发送提问」
// 按钮能发，回车只换行——从端口拖出来的追问框看着像聊天输入框，用户按回车以为发了、
// 其实字还在框里。口径与画布「新会话」输入框一致：Enter 直接发、Shift+Enter 换行。
// 中文输入法组字期的回车是「选候选词」不是「发送」：Chromium 给 isComposing=true、
// 老 Safari 给 keyCode 229，两者都要放行，否则打拼音选词就把半句话发出去。
function draftInputKeydown(event, nodeId) {
  if (!event || event.key !== 'Enter' || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  submitDraftQuestion(nodeId);
}

// 追问自动选路（2026-11-03）：回答方式胶囊回写。auto＝发送时让模型判断；
// direct/analysis＝用户手动定死，跳过判断。总开关（2026-11-13）关时连 auto
// 都不许写进节点：非法/旧值一律归一到 analysis，避免旧草稿绕过设置去调模型。
function draftRouteChanged(nodeId, value, btn) {
  const node = _findDraftNode(nodeId);
  if (!node || node.kind !== 'draft') return;
  const next = String(value || '').toLowerCase();
  const autoEnabled = (typeof followupAutoRouteEnabled === 'function') ? followupAutoRouteEnabled() : false;
  if (next === 'direct' || next === 'analysis') node.routeMode = next;
  else node.routeMode = autoEnabled ? 'auto' : 'analysis';
  const group = btn && typeof btn.closest === 'function' ? btn.closest('.graph-draft-route') : null;
  if (!group || typeof group.querySelectorAll !== 'function') return;
  group.querySelectorAll('.graph-draft-route-btn').forEach(item => {
    const current = item.getAttribute('data-route') === node.routeMode;
    item.classList.toggle('is-current', current);
    item.setAttribute('aria-pressed', current ? 'true' : 'false');
  });
}

// T152：全量重建前收集现存草稿（只收本会话的，切会话不跟人）；
// 草稿边一并收集，草稿卡才会带着来源连线一起回来
function _collectDraftCarry() {
  const sid = String(_currentSessionId() || '');
  return {
    nodes: (graphView.nodes || []).filter(n => n && n.kind === 'draft' && String(n.sessionId || '') === sid),
    edges: (graphView.edges || []).filter(e => e && e.draft),
  };
}

// T152：重建后把收集到的草稿带回 graphView（同 id 已被重建出来的跳过；
// 边两端都还在才带）——须在 _renderNodeHtml 拼接前调用，卡才会重新渲染出来
function _reapplyDraftCarry(carry) {
  if (!carry || !carry.nodes.length) return;
  const existIds = new Set(graphView.nodes.map(n => String(n.id)));
  const readd = carry.nodes.filter(n => !existIds.has(String(n.id)));
  if (!readd.length) return;
  graphView.nodes.push(...readd);
  readd.forEach(n => { graphView.nodeById[String(n.id)] = n; });
  graphView.edges.push(...carry.edges.filter(e => graphView.nodeById[String(e.from)] && graphView.nodeById[String(e.to)]));
}

function submitDraftQuestion(nodeId) {
  const node = _findDraftNode(nodeId);
  if (!node) return;
  const input = graphInner?.querySelector('[data-node-id="' + nodeId + '"] .graph-draft-input');
  // 框里空着＝采用灰色建议问题（placeholder 只是提示，不算已输入）；两者皆空才不动作
  const text = (input?.value || '').trim()
    || (typeof _draftSuggestionText === 'function' ? _draftSuggestionText(node).trim() : '');
  if (!text) return;
  const meta = node.portMeta || {};
  const sourceNodeId = _findDraftSourceNodeId(nodeId);
  if (typeof window.startQuestionWorkflow === 'function') {
    const opts = { sourceNodeId: sourceNodeId || '', sourcePort: meta.fromPort || '', draftNodeId: nodeId };
    // 只有「追问」口拖出的卡才带回答方式；其他草稿口不传，不进入自动选路。
    // 总开关（2026-11-13）关时把 auto／脏值／旧草稿统一压成 analysis，双保险之一。
    if (meta.branchType === 'followup') {
      const rm = String(node.routeMode || '').toLowerCase();
      const autoEnabled = (typeof followupAutoRouteEnabled === 'function') ? followupAutoRouteEnabled() : false;
      opts.followupRoute = (rm === 'direct' || rm === 'analysis') ? rm : (autoEnabled ? 'auto' : 'analysis');
    }
    window.startQuestionWorkflow(text, opts);
  }
}

function draftSocraticAnswer(nodeId) {
  if (phyIsReadonly()) { phyReadonlyBlock('作答追问'); return; }
  const node = _findDraftNode(nodeId);
  if (!node) return;
  const meta = node.portMeta || {};
  if (typeof window.startSocraticAnswer === 'function') {
    // 第 7 参传来源端口：回答完成后新节点连回被拖出的那个问题端口；
    // 第 8 参（T361）：草稿知道自己从哪颗节点拖出来，直接带给工作流落点，
    // 不靠 timestamp 反查（草稿端口是「问题1/2/3」，反查要落到 socratic 模块节点上）
    window.startSocraticAnswer(meta.question || '', meta.level || 'basic', meta.parentId || '', meta.sourceModule || 'extend', node.x, node.y, meta.fromPort || '',
      { sourceNodeId: _findDraftSourceNodeId(nodeId) || '', sourcePort: meta.fromPort || '' });
  }
}

function draftAskAi(nodeId) {
  const node = _findDraftNode(nodeId);
  if (!node) return;
  const meta = node.portMeta || {};
  const question = meta.question || '';
  // 空问题不再静默退出（T56②）：兜底端口没解析出问题文本时给出去向，而不是点了
  // 没反应；配方侧的根治是 fallback.mode: label_questions_from_text（P2 落地）
  if (!question) {
    toastMsg('这个出口没有解析出可用的问题文本，请直接在草稿里输入后发送');
    return;
  }
  const sourceNodeId = _findDraftSourceNodeId(nodeId);
  if (typeof window.startQuestionWorkflow === 'function') {
    window.startQuestionWorkflow(question, { sourceNodeId: sourceNodeId || '', sourcePort: meta.fromPort || '', draftNodeId: nodeId });
  }
}

function removeDraftNode(nodeId) {
  const node = graphView.nodeById[nodeId];
  if (!node || node.kind !== 'draft') return;
  graphView.nodes = graphView.nodes.filter(item => item.id !== nodeId);
  delete graphView.nodeById[nodeId];
  graphView.edges = graphView.edges.filter(edge => edge.to !== nodeId && edge.from !== nodeId);
  graphInner?.querySelector('[data-node-id="' + nodeId + '"]')?.remove();
  _measureNodes();
  _redrawEdges();
  _updateNodeTransforms();
}

function _extractRawModuleSection(content, moduleKey) {
  const text = String(content || '');
  if (moduleKey === 'socratic' || moduleKey === 'learn') {
    const extendMatch = text.match(/<extend>([\s\S]*?)<\/extend>/i);
    return extendMatch ? _stripModuleHeading(extendMatch[1], moduleKey) : '';
  }
  const re = new RegExp('<' + moduleKey + '>([\\s\\S]*?)</' + moduleKey + '>', 'i');
  const match = text.match(re);
  return match ? match[1].trim() : '';
}

function _replaceExtendSubsection(extendContent, moduleKey, newSection) {
  const header = moduleKey === 'socratic' ? '苏格拉底追问' : '进阶学习方向';
  const re = new RegExp('(^|\\n)(#{1,6}\\s*[^\\n]*' + header + '[^\\n]*\\n?)([\\s\\S]*?)(?=\\n#{1,6}\\s*[^\\n]*(?:苏格拉底追问|进阶学习方向)[^\\n]*|$)', 'i');
  if (re.test(String(extendContent || ''))) {
    return String(extendContent || '').replace(re, (match, pre, heading, oldContent) => {
      return pre + heading + String(newSection || '').trim();
    });
  }
  return String(extendContent || '') + '\n\n## ' + header + '\n' + String(newSection || '').trim();
}

function _replaceModuleContent(content, moduleKey, reply) {
  const text = String(content || '');
  let newSection = String(reply || '').trim();
  const tagRe = new RegExp('<' + moduleKey + '>([\\s\\S]*?)</' + moduleKey + '>', 'i');
  const tagMatch = newSection.match(tagRe);
  if (tagMatch) newSection = tagMatch[1].trim();

  if (moduleKey === 'socratic' || moduleKey === 'learn') {
    const innerExtend = newSection.match(/<extend>([\s\S]*?)<\/extend>/i);
    if (innerExtend) newSection = _stripModuleHeading(innerExtend[1], moduleKey);
    else newSection = _stripModuleHeading(newSection, moduleKey);
    const extendMatch = text.match(/<extend>([\s\S]*?)<\/extend>/i);
    if (extendMatch) {
      const updated = _replaceExtendSubsection(extendMatch[1], moduleKey, newSection);
      return text.replace(/<extend>[\s\S]*?<\/extend>/i, '<extend>\n' + updated.trim() + '\n</extend>');
    }
  }

  const escaped = String(moduleKey).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('<' + escaped + '>[\\s\\S]*?</' + escaped + '>', 'i');
  if (re.test(text)) {
    return text.replace(re, () => '<' + moduleKey + '>\n' + newSection.trim() + '\n</' + moduleKey + '>');
  }
  return text + '\n<' + moduleKey + '>\n' + newSection.trim() + '\n</' + moduleKey + '>';
}

async function _regenerateModuleContent(message, moduleKey, confusion) {
  if (moduleKey === 'viz') {
    // 可视化模块必须返回完整 HTML 页面，优先使用专门的 HTML 模型，失败时回退主模型。
    if (typeof _requestVisualizationHtml !== 'function') throw new Error('可视化生成模块未加载，请刷新页面后重试');
    const html = await _requestVisualizationHtml(
      message?.content || '',
      new AbortController().signal,
      '用户对当前版本有反馈/新要求：' + (confusion || '整体重新生成一版，换一种讲法')
    );
    return _replaceModuleContent(message?.content || '', moduleKey, '## 交互探索\n\n```html\n' + html + '\n```');
  }

  const moduleLabel = (GRAPH_MODULE_META[moduleKey] || {}).label || moduleKey;
  const original = _extractRawModuleSection(message?.content || '', moduleKey) || '（没有原内容）';
  // 2026-10-13 泛化：从旧「没看懂→一律简讲」（该分支 2026-10-17 T335 已退役）扩成
  // 「按用户反馈/要求定向修订」——写了具体问题只改该问题，提出新要求按要求调，
  // 留空（可留空直发）才整体换讲法。
  const prompt = '用户对下面「' + moduleLabel + '」模块的当前版本不满意，或对它有新的要求。'
    + '请只重新生成这个模块，不改变其他模块。'
    + '规则：用户指出了具体问题时，只针对该问题修改，没提到的部分尽量原样保留；'
    + '用户提出了新要求时，按要求调整；用户没有说明具体问题时，换一种更清楚、更生活化的讲法整体重讲。'
    + '保留公式和 Markdown；如果是苏格拉底追问或进阶学习，只输出该小节内容，格式不变。\n\n'
    + '当前版本：\n' + original + '\n\n用户的反馈或要求：\n'
    + (confusion || '（用户没有具体说明，请换一种讲法重讲）');
  let reply = '';

  if (typeof getActiveModelForRole === 'function') {
    let agentModel = getActiveModelForRole('agent');
    if ((moduleKey === 'socratic' || moduleKey === 'learn') && typeof getActiveModelForRole === 'function') {
      const branchModel = getActiveModelForRole('branch');
      if (branchModel) agentModel = branchModel;
    }
    if (agentModel && typeof proxyChatWithModel === 'function' && typeof collectStreamText === 'function') {
      // 讲解方式后缀（T613）：门槛＋风格＋自定义偏好一律挂末条 user 尾部，不占 system。
      // 与主聊天 models_routes 同一位置——system 保持常驻可缓存，切风格不伤前缀。
      const resp = await proxyChatWithModel(agentModel, {
        messages: [
          { role: 'user', content: prompt + getPedagogySuffix() }
        ],
        stream: true,
        session_bucket: 'phymathia-module',
        // 槽位思考（2026-10-11）：苏格拉底/进阶学习重生成走 branch 槽，其余跟主模型槽
        thinking: getSlotThinkingForRole(moduleKey === 'socratic' || moduleKey === 'learn' ? 'branch' : 'agent'),
      });
      reply = await collectStreamText(resp);
      if (reply.trim()) return _replaceModuleContent(message?.content || '', moduleKey, reply);
    }
  }

  if (typeof showToast === 'function') showToast('未配置 AI 模型，请在模型设置中配置');
  throw new Error('未配置 AI 模型，请在模型设置中配置');
}

const _generatingVizNodes = new Set();

// 这颗 viz 是否已经有完整成品：消息链读回答的 <viz> 分节，工作流节点读 content＋
// 输入哈希（人工定稿也算成品）。任务「重试」与后台发射前的幂等闸共用——活儿已经
// 在时不再烧一次模型（E2E 2026-11-22 case 3）。
function _vizNodeAlreadyGenerated(nodeId) {
  const node = typeof _findGraphNode === 'function' ? _findGraphNode(String(nodeId)) : null;
  if (!node) return false;
  if (node.messageIndex >= 0) {
    const message = (typeof _getChatHistory === 'function' ? _getChatHistory() : [])[node.messageIndex];
    if (!message) return false;
    const sections = typeof parseXmlSections === 'function' ? parseXmlSections(message.content || '') : {};
    // 合法内容单与完整 HTML 都算成品（2026-12-13 模板化第 1 步）。
    if (typeof _hasVisualizationHtml !== 'function') return false;
    if (_hasVisualizationHtml(sections.viz || '')) return true;
    // parseXmlSections 给的是 inner，校验器认带标签的整段：补回标签再判。
    const specInner = String(sections['viz-spec'] || '').trim();
    return !!specInner && typeof vizSpecHas === 'function'
      && vizSpecHas('<viz-spec>\n' + specInner + '\n</viz-spec>');
  }
  if (!String(node.content || '').trim()) return false;
  if (node.humanDone) return true;
  try { return node.inputHash === _nodeInputHash(node); } catch (e) { return false; }
}
window.vizNodeAlreadyGenerated = _vizNodeAlreadyGenerated;

// 生成交互可视化。忙时排队（2026-10-11）：过去这里直接挡回去（「正在生成回答，稍候再
// 生成可视化」）——用户点了只得到一句拒绝。现在收进队列，轮到它时队列把视图切回这张画布。
// 它自己那颗 AbortController 也接上了任务账：面板上的「停」掐得掉这条流（过去是一颗
// 谁都不认领的 controller）。
async function generateVizNode(nodeId, fromQueue = false, handoffTaskId = null) {
  // 静默早退是「点了没反应」的元凶（2026-11-27 用户报生成不了viz、日志里连请求都没有）：
  // 三条早退各留一句结论，至少让用户知道卡在哪，而不是对着按钮反复点。
  if (_generatingVizNodes.has(nodeId)) {
    if (typeof showToast === 'function') showToast('这条可视化正在生成中');
    return;
  }
  const node = _findGraphNode(nodeId);
  if (!node || node.kind !== 'module' || node.moduleKey !== 'viz') {
    console.warn('[viz] 非交互可视化节点，忽略生成请求:', nodeId);
    return;
  }
  const messages = _getChatHistory();
  const message = messages[node.messageIndex];
  if (!message) {
    if (typeof showToast === 'function') showToast('找不到这条回答的原文，无法生成可视化');
    return;
  }
  // 幂等闸（E2E 2026-11-22 case 3）：成品已经在时（刷新续跑先完成、任务重试晚到）
  // 不再发请求，只把账面收干净。
  if (typeof _vizNodeAlreadyGenerated === 'function' && _vizNodeAlreadyGenerated(nodeId)) {
    if (handoffTaskId && typeof _taskFinish === 'function') _taskFinish(handoffTaskId, 'done', '可视化已生成');
    if (typeof showToast === 'function') showToast('可视化已生成，无需重跑');
    return;
  }

  // viz 后台通道（2026-11-22）：点「生成可视化」后前台立刻放行——不进队列、不挡
  // 接着提的问题。开关关/超限（≤2 条）时 vizBgLaunchMessage 返回 false，走下方旧路径
  // （排队 + 同步），行为逐字节等于上线前。
  // background=true 时进度胶囊/终态文案一律不写（E2E case 1），模型用后台快照。
  const _run = async (signal, background, snapshot) => {
    const vizOpts = { quiet: !!background };
    if (snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'htmlModel')) vizOpts.htmlModel = snapshot.htmlModel;
    if (snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'agentModel')) vizOpts.agentModel = snapshot.agentModel;
    if (snapshot && snapshot.htmlThinking !== undefined) vizOpts.htmlThinking = snapshot.htmlThinking;
    if (snapshot && snapshot.agentThinking !== undefined) vizOpts.agentThinking = snapshot.agentThinking;
    const nextContent = await ensureVisualization(message.content || '', signal, vizOpts);
    if (nextContent === message.content) {
      throw new Error('模型未返回完整 HTML 页面，请检查模型配置后重试');
    }
    const updated = typeof window.updateChatHistoryMessage === 'function'
      ? window.updateChatHistoryMessage(message.timestamp, item => ({ ...item, content: nextContent }))
      : false;
    if (!updated) throw new Error('未找到对应的回答消息');
    if (typeof saveCurrentSession === 'function') await saveCurrentSession();
    if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
    if (typeof renderCurrentChat === 'function') await renderCurrentChat();
    else if (typeof window.renderGraphCanvas === 'function') window.renderGraphCanvas();
    if (!background && typeof window.setProgressTerminal === 'function') window.setProgressTerminal('可视化已生成');
    if (typeof showToast === 'function') showToast('交互可视化已生成');
  };
  if (!fromQueue && typeof vizBgLaunchMessage === 'function'
      && vizBgLaunchMessage(nodeId, _run, () => _generatingVizNodes.delete(nodeId))) {
    if (handoffTaskId && typeof _taskFinish === 'function') _taskFinish(handoffTaskId, 'done', '已转后台');
    _generatingVizNodes.add(nodeId);
    return;
  }
  if (!fromQueue && typeof _isSendBusy === 'function' && _isSendBusy()) {
    _enqueueNodeJob('生成可视化', function(taskId) {
      if (typeof _queuedJobNodeGuard === 'function' && !_queuedJobNodeGuard(taskId, nodeId)) return;
      return generateVizNode(nodeId, true, taskId);
    }, {
      kind: 'node',
      replay: { nodeJob: { id: nodeId, kind: 'viz' } },
    });
    return;
  }

  const jobAbort = new AbortController();
  const taskId = (typeof _taskBeginNodeJob === 'function')
    ? _taskBeginNodeJob({ title: '生成可视化', nodeId: nodeId, nodeKind: 'viz' })
    : null;
  if (handoffTaskId && typeof _taskFinish === 'function') _taskFinish(handoffTaskId, 'done', '已交给生成');
  if (taskId && typeof _taskBindCancel === 'function') _taskBindCancel(taskId, () => jobAbort.abort());

  _generatingVizNodes.add(nodeId);
  try {
    await _run(jobAbort.signal);
    if (typeof hideProgress === 'function') hideProgress();
    if (taskId && typeof _taskFinish === 'function') _taskFinish(taskId, 'done');
  } catch (err) {
    const aborted = jobAbort.signal.aborted || (err && err.name === 'AbortError');
    console.warn('Generate visualization node failed:', err);
    if (typeof hideProgress === 'function') hideProgress();
    if (!aborted && typeof showToast === 'function') showToast('生成可视化失败：' + (err.message || err));
    if (taskId && typeof _taskFinish === 'function') {
      _taskFinish(taskId, aborted ? 'stopped' : 'error', aborted ? '已停止' : ((err && err.message) || '生成失败'));
    }
  } finally {
    _generatingVizNodes.delete(nodeId);
  }
}

// 带要求重生成的内核出口（前身「没看懂」重讲，2026-10-17 T335 退役了没看懂分支本体，
// 面板修订路保留）：任务列表的「重试」要按当初那句要求原样重跑（tasks.js 的
// replay.nodeJob.kind==='regen'），而那时候面板早就没了——所以留一个不经 UI 的入口。
// 2026-10-13 起按节点分流量：消息模块节点走 _applyNodeRegenerate（写回 message），
// 工作流节点走 _applyWorkflowNodeRegenerate（写回 node.content）。
window.regenNodeWith = function(nodeId, confusion) {
  const node = _findGraphNode(nodeId);
  if (node && !(node.messageIndex >= 0)) return _applyWorkflowNodeRegenerate(nodeId, confusion || '');
  return _applyNodeRegenerate(nodeId, confusion || '');
};

// ===== 重新生成预警（T303，方案 A：只提示不拦链）=====
// 数下游：沿已保存连线 BFS（穿过中转/汇聚的直通都算），返回不含自己的可达节点数。
function _countDownstreamNodes(nodeId) {
  const state = _graphState();
  const connections = (state && state.connections) || [];
  const start = String(nodeId);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    connections.forEach(c => {
      if (!c) return;
      const to = String(c.to || '');
      if (String(c.from) === cur && to && !seen.has(to)) { seen.add(to); queue.push(to); }
    });
  }
  return seen.size - 1;
}

// 下游里人工定稿（T355 humanDone）的颗数：重生成上游不会覆盖这些节点的内容，
// 预警里单独点名，用户才知道哪些下游受保护、哪些才是真的可能失效
function _countDownstreamHumanDone(nodeId) {
  const state = _graphState();
  const connections = (state && state.connections) || [];
  const start = String(nodeId);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    connections.forEach(c => {
      if (!c) return;
      const to = String(c.to || '');
      if (String(c.from) === cur && to && !seen.has(to)) { seen.add(to); queue.push(to); }
    });
  }
  let count = 0;
  seen.forEach(id => {
    if (id === start) return;
    const node = typeof _findGraphNode === 'function' ? _findGraphNode(id) : null;
    if (node && node.humanDone) count += 1;
  });
  return count;
}

// 用户拍板口径：说「可能失效」不说「会失效」——下游是按旧内容生成的，对不对得
// 上要看新旧内容差多少，系统不替用户断言。面板路（带要求重生成）提示写在面板
// 里、点发送即确认；直接按钮路（工作流/空白）走 confirm。无下游一律不打扰。
// 返回 false＝用户取消，调用方就此打住。
function _warnDownstreamBeforeRegenerate(node) {
  if (!node) return true;
  const n = _countDownstreamNodes(node.id);
  if (!n) return true;
  const humanCount = _countDownstreamHumanDone(node.id);
  const humanNote = humanCount ? '\n其中 ' + humanCount + ' 颗是你人工定稿的内容，重新生成不会覆盖它们。' : '';
  return confirm('该节点重新生成后，下游 ' + n + ' 颗节点可能失效。' + humanNote + '\n仍要重新生成吗？');
}

function graphOpenRegenerate(nodeId) {
  const node = _findGraphNode(nodeId);
  const el = graphInner?.querySelector('[data-node-id="' + nodeId + '"]');
  if (!node || !el) return;
  const existing = el.querySelector('.graph-regenerate-panel');
  if (existing) {
    existing.remove();
    el.classList.remove('graph-regen-open');
    _measureNodes();
    _updateNodeTransforms();
    return;
  }
  const main = el.querySelector('.graph-node-main');
  if (!main) return;
  const downstreamCount = _countDownstreamNodes(nodeId);
  const humanCount = typeof _countDownstreamHumanDone === 'function' ? _countDownstreamHumanDone(nodeId) : 0;
  const warnHtml = downstreamCount
    ? '<div class="graph-regenerate-warn">该节点重新生成后，下游 ' + downstreamCount + ' 颗节点可能失效'
      + (humanCount ? '；其中 ' + humanCount + ' 颗人工定稿内容不会被覆盖' : '') + '</div>'
    : '';
  // 面板开着的宿主节点抬到兄弟节点之上：画布按 DOM 顺序叠放，下游节点常压住面板
  // 按钮排（真机实证：物理视角的面板被正下方的数学视角整卡盖住，按钮点不到——
  // T336 遮挡同族）。面板收起/节点重绘时随重建自然回落
  el.classList.add('graph-regen-open');
  // 空白节点（2026-10-24 T402）：面板语义多一条「留空＝按卡上要求重跑」——卡上要求框
  // 是输入，反馈框只改「不满意度」，两者分工要在占位文案里说清（用户拍板口径）。
  const placeholder = node.kind === 'blank'
    ? '哪里不满意？写字＝保留当前内容只按反馈改；留空＝按卡上要求重新生成'
    : '哪里不满意，或想加点什么？可留空。例如：第三步跳步了 / 太啰嗦 / 换个比喻';
  main.insertAdjacentHTML('beforeend',
    '<div class="graph-regenerate-panel">'
    + '<textarea class="graph-regenerate-input" rows="3" placeholder="' + placeholder + '" onkeydown="return regenerateInputKeydown(event, \'' + nodeId + '\')"></textarea>'
    + warnHtml
    + '<div class="graph-regenerate-actions">'
    + '<button class="graph-draft-btn" onclick="closeRegeneratePanel(\'' + nodeId + '\')">取消</button>'
    + '<button class="graph-draft-btn graph-draft-send graph-icon-btn" onclick="submitRegenerateNode(\'' + nodeId + '\')" title="重新生成此节点">' + _sendPlaneIconHtml() + '</button>'
    + '</div></div>'
  );
  _measureNodes();
  _redrawEdges();
  _updateNodeTransforms();
}

function closeRegeneratePanel(nodeId) {
  const el = graphInner?.querySelector('[data-node-id="' + nodeId + '"]');
  el?.querySelector('.graph-regenerate-panel')?.remove();
  el?.classList.remove('graph-regen-open');
  _measureNodes();
  _redrawEdges();
  _updateNodeTransforms();
}

// 带要求重生成的内核（旧称「没看懂」面板，分支本体已退役、面板路保留）：只干这一件事，
// 失败**抛出去**（调用方各自决定怎么提示、怎么记账）。从面板点的那条路在上面包一层
// 错误显示；排队那条路由队列接住异常，面板上那条任务会自动标「失败」。
// _regeneratingNodes 是这颗节点自己的忙态（T58「防并发重入」的正确口径）：
// 过去画布把 `isStreaming`（别处的回答在生成）当成它的忙态、直接置灰按钮，等于把
// 排队入口自己封了（2026-10-11 改：别处忙 → 排队；这颗自己忙 → 才置灰）。
const _regeneratingNodes = new Set();

async function _applyNodeRegenerate(nodeId, confusion) {
  if (_regeneratingNodes.has(nodeId)) return;
  _regeneratingNodes.add(nodeId);
  try {
    const node = _findGraphNode(nodeId);
    if (!node || !(node.messageIndex >= 0)) throw new Error('节点已不在画布上');
    const messages = _getChatHistory();
    const message = messages[node.messageIndex];
    if (!message) throw new Error('节点已不在画布上');
    const newContent = await _regenerateModuleContent(message, node.moduleKey, confusion);
    const updated = typeof window.updateChatHistoryMessage === 'function'
      ? window.updateChatHistoryMessage(message.timestamp, item => ({ ...item, content: newContent }))
      : false;
    if (!updated) throw new Error('未找到对应的回答消息');
    if (typeof saveCurrentSession === 'function') await saveCurrentSession();
    else if (typeof saveSessionMessages === 'function') {
      await saveSessionMessages(currentSessionId, typeof chatHistory !== 'undefined' ? chatHistory : _getChatHistory());
    }
    if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
    if (typeof renderCurrentChat === 'function') await renderCurrentChat();
  } finally {
    _regeneratingNodes.delete(nodeId);
  }
}

// ===== 工作流节点的「带要求重生成」（2026-10-13）=====
// 主流程画布上只有工作流节点，「重新生成」过去点了直跑、没处写字。现在按钮也弹
// graphOpenRegenerate 面板：留空直发＝回 runWorkflowNode 原管线整体重跑（现状行为）；
// 写了字＝修订式——旧内容+用户反馈一起喂模型，只改用户指出的点，其余尽量保留。
function _regenNodeActionLabel(node) {
  if (!node) return '重新生成';
  const metaLabel = (GRAPH_MODULE_META[node.moduleKey] || {}).label
    || (typeof _workflowProgressLabel === 'function' ? _workflowProgressLabel(node) : '');
  return '重新生成' + (metaLabel || node.title || '节点');
}

async function _regenWorkflowNodeContent(node, text, signal, oldContent) {
  const label = (GRAPH_MODULE_META[node.moduleKey] || {}).label || node.title || '节点';
  // 修订底稿由调用方显式传入（T339：开跑前 content 已被版本账清空，不能再从节点上读）
  const old = String(oldContent != null ? oldContent : node.content || '').trim();
  if (!old) throw new Error('节点还没有内容，直接用「生成」即可');
  // 2026-11-03 direct 默认自适应：修订路径不能把「保留 Markdown 结构」当铁律，
  // 否则旧的长答案缩不下来。只对 direct 拼接，其他节点口径不动。
  const directNote = node.kind === 'direct'
    ? '这是「直接回答」节点：如果用户要求更短、只要结论，允许删掉小标题、推导和物理直觉/数学本质结构，按问题重新定篇幅；不要为了保留原有 Markdown 结构而保留。\n\n'
    : '';
  const prompt = '用户对下面「' + label + '」节点的当前内容不满意，或对它有新的要求。请重写整份内容。\n'
    + '规则：用户指出了具体问题时，只针对该问题修改，没提到的部分尽量原样保留；'
    + '用户提出了新要求时，按要求调整；用户没有说明具体问题时，换一种讲法整体重写，不要原样照抄。'
    + '保留公式与 Markdown 结构，公式仍按 <formula> 规范标注。\n\n'
    + directNote
    + '当前内容：\n' + old + '\n\n用户的反馈或要求：\n' + text;
  let model = null;
  let role = 'agent';
  // 模型槽跟这颗节点生成时同槽（配方/苏格拉底·进阶/可视化的专用槽照旧生效），回退主模型
  if (typeof _slotCallForWorkflowNode === 'function') {
    const slot = _slotCallForWorkflowNode(node);
    if (slot) { model = slot.model; role = slot.role || 'agent'; }
  }
  if (!model && typeof getActiveModelForRole === 'function') model = getActiveModelForRole('agent');
  if (!model || typeof proxyChatWithModel !== 'function' || typeof collectStreamText !== 'function') {
    if (typeof showToast === 'function') showToast('未配置 AI 模型，请在模型设置中配置');
    throw new Error('未配置 AI 模型，请在模型设置中配置');
  }
  // 取材附图（T381）：重试/带字重生成也是发送链——上游素材篮的图随修订请求走，
  // 否则「按这张图重写」时模型看不到图。messages 直传格式的附图由服务端
  // _attach_images_to_last_user 挂到最后一条 user 消息（无图→纯字符串，回归锚）
  // 苏格拉底闭环作答（socraticMeta）连「带字重生成」也不带图：闭环状态机与
  // 作答口径维持 2026-10-23 拍板（[苏格拉底回答] 提示词＋文字作答）
  const images = (node && node.socraticMeta)
    ? null
    : (typeof _workflowImageDataUrls === 'function' ? await _workflowImageDataUrls(node) : null);
  const buildBody = imgs => ({
    messages: [
      // 门枫＋风格＋自定义偏好挂 user 尾（T613），system 不再携带任何档位文本
      { role: 'user', content: prompt + getPedagogySuffix() },
    ],
    stream: true,
    session_bucket: 'phymathia-module',
    thinking: getSlotThinkingForRole(role),
    ...(imgs ? { images: imgs } : {}),
  });
  const resp = typeof _sendWithImagesFallback === 'function'
    ? await _sendWithImagesFallback(images, imgs => proxyChatWithModel(model, buildBody(imgs), signal))
    : await proxyChatWithModel(model, buildBody(null), signal);
  const reply = await collectStreamText(resp);
  if (!(reply || '').trim()) throw new Error('模型返回了空内容');
  return reply;
}

async function _applyWorkflowNodeRegenerate(nodeId, text) {
  if (_regeneratingNodes.has(nodeId)) return;
  const node = _findGraphNode(nodeId);
  if (!node) throw new Error('节点已不在画布上');
  if (!(text || '').trim()) {
    // 留空直发＝现状重跑。confirmed=true：下游提醒已写在面板里，发送即确认，不再二弹。
    return runWorkflowNode(nodeId, true, false, null, true);
  }
  // T341：节点自己正在生成（工作流/独立联系节点都算）——带字修订不能当场起跑：
  // 两条流会交替写同一颗 content，版本账还把中间态收成草稿版。收进队列并挂
  // waitNodeId，_flushSendQueue 会让它保持「等待中」，等这颗节点整条生成链收尾
  // （_nodeGenEnd）后自动接管。放行瞬间若又忙起来，这里会再排一次，不会并发。
  if (node.busy && typeof _enqueueNodeJob === 'function') {
    _enqueueNodeJob(_regenNodeActionLabel(node), function() {
      return _applyWorkflowNodeRegenerate(nodeId, text);
    }, {
      kind: 'node',
      replay: { nodeJob: { id: nodeId, kind: 'regen', text: text } },
      waitNodeId: nodeId,
    });
    return;
  }
  // T330：问题分析卡没有 node.content 可修订（正文在 analysis，由 _generateAnalysis
  // 产出）——带字＝写进 requirements 重跑分析（hash 随 requirements 变、force 保证真
  // 重跑），不走 _regenWorkflowNodeContent 修订内核（它吃 node.content，对分析卡会
  // 误报「节点还没有内容」）。
  if (node.kind === 'answer' && !node.manual && !node.socraticMeta && node.messageIndex < 0) {
    node.requirements = text.trim();
    if (typeof _saveCustomNodes === 'function') _saveCustomNodes();
    return runWorkflowNode(nodeId, true, false, null, true);
  }
  _regeneratingNodes.add(nodeId);
  // 修订式也要进工作流忙态（2026-10-15 用户实证：徽标全程钉在「完成」，看不出在跑）：
  // 置 busy 后重绘，徽标「完成→生成中」、按钮区「生成中...」，与留空直发同观感。
  // 顺序照 _generateCustomNode 的老套路：先改账→快照→重绘（重绘从快照重建节点对象，
  // 之后的账一律 _findGraphNode 重取）。重绘会把面板收走，用户写的要求已随 text 带走。
  // 版本账（T339）：旧内容先抓出来当修订底稿（清空后 _regenWorkflowNodeContent 读不到
  // node.content 了），再收进账本、清空——修订期间节点从空白等待新版落地
  const revisionBase = String(node.content || '');
  if (typeof _beginWorkflowNodeVersionCycle === 'function') _beginWorkflowNodeVersionCycle(node);
  node.busy = true;
  node.status = 'running';
  if (typeof _saveCustomNodes === 'function') _saveCustomNodes();
  if (typeof _refreshWorkflowNodeStatusUi === 'function') _refreshWorkflowNodeStatusUi(node);
  else if (typeof renderGraphCanvas === 'function') renderGraphCanvas();
  if (typeof _nodeGenBegin === 'function') _nodeGenBegin(nodeId);
  const jobAbort = new AbortController();
  const taskId = (typeof _taskBeginNodeJob === 'function')
    ? _taskBeginNodeJob({ title: _regenNodeActionLabel(node), nodeId: nodeId, nodeKind: node.kind })
    : null;
  if (taskId && typeof _taskBindCancel === 'function') _taskBindCancel(taskId, () => jobAbort.abort());
  let done = false;
  try {
    const reply = await _regenWorkflowNodeContent(node, text, jobAbort.signal, revisionBase);
    // 生成链里画布可能整体重建、节点对象被换成新对象：账必须读画布上活着的那个；
    // 人切走画布时兜底到节点所属会话的 state（T419），只有真被删了才 throw
    const live = _findGraphNodeTail(nodeId);
    if (!live) throw new Error('节点已不在画布上');
    live.content = reply;
    live.summary = typeof _graphSummary === 'function' ? _graphSummary(reply) : reply.slice(0, 120);
    live.busy = false;
    live.generated = true;
    live.status = 'done';
    // 版本账（T339）：修订成品收作新版本
    if (typeof _commitWorkflowNodeVersion === 'function') _commitWorkflowNodeVersion(live);
    if (typeof _saveGraphNodeTail === 'function') _saveGraphNodeTail(live);
    if (taskId && typeof _taskFinish === 'function') _taskFinish(taskId, 'done');
    done = true;
  } catch (err) {
    const aborted = jobAbort.signal.aborted || (err && err.name === 'AbortError');
    // 忙账就地结清（与 _generateCustomNode 的 catch 同口径）：失败→「失败」徽标可重试；
    // 中止→旧内容一字未动，回「完成」。重绘从快照重建，账必须读画布上活着的那个
    const liveErr = _findGraphNodeTail(nodeId);
    if (liveErr) {
      liveErr.busy = false;
      liveErr.status = aborted ? 'done' : 'error';
      // 版本账（T339）：生成前旧内容已收账、content 已清空，中止/失败兜回上一版
      // ——「中止→旧内容一字未动」的口径由版本账续上
      if (typeof _restoreWorkflowNodeVersion === 'function') _restoreWorkflowNodeVersion(liveErr);
    }
    if (typeof _saveGraphNodeTail === 'function') _saveGraphNodeTail(liveErr);
    if (typeof _refreshWorkflowNodeStatusUi === 'function') _refreshWorkflowNodeStatusUi(liveErr);
    if (taskId && typeof _taskFinish === 'function') {
      _taskFinish(taskId, aborted ? 'stopped' : 'error', aborted ? '已停止' : ((err && err.message) || '重新生成失败'));
    }
    throw err;
  } finally {
    _regeneratingNodes.delete(nodeId);
    // T341：修订自己也是一条生成链——排在同颗节点后面的修订/生成要等它整条收尾。
    if (typeof _nodeGenEnd === 'function') _nodeGenEnd(nodeId);
  }
  // 渲染必须放在摘掉忙账之后：按钮的置灰态读 _regeneratingNodes，先渲染会把
  // 「重新生成」钉死在「生成中...」（真机实证：mock 验证 B 通道当场抓到）
  if (done) {
    if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
    if (typeof renderGraphCanvas === 'function') renderGraphCanvas();
  }
}

// 重生成面板输入框回车发送（2026-11-18）：口径同草稿追问框——Enter 直接重生成、
// Shift+Enter 换行；中文输入法组字期的回车（isComposing／keyCode 229）是选候选词，放行。
function regenerateInputKeydown(event, nodeId) {
  if (!event || event.key !== 'Enter' || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  submitRegenerateNode(nodeId);
}

async function submitRegenerateNode(nodeId) {
  const node = _findGraphNode(nodeId);
  const el = graphInner?.querySelector('[data-node-id="' + nodeId + '"]');
  const panel = el?.querySelector('.graph-regenerate-panel');
  const input = panel?.querySelector('.graph-regenerate-input');
  if (!node || !el || !panel || !input) return;
  const text = input.value.trim();
  // 消息模块节点走 _applyNodeRegenerate（写回 message），工作流节点走
  // _applyWorkflowNodeRegenerate（写回 node.content；留空＝原管线整体重跑）。
  const isMessageModule = node.messageIndex >= 0;
  // 忙时排队（2026-10-11）：过去这条只在 isStreaming 时被按钮置灰挡住（工作流跑着反而
  // 能并发写同一颗节点）。现在统一收进队列，轮到它时切回这张画布再跑。面板先收起来——
  // 等待期间画布会重建好几次，那个 textarea 留不住；用户写的要求随队列带走。
  if (typeof _isSendBusy === 'function' && _isSendBusy()) {
    closeRegeneratePanel(nodeId);
    const label = isMessageModule
      ? '重新生成' + ((GRAPH_MODULE_META[node.moduleKey] || {}).label || '节点')
      : _regenNodeActionLabel(node);
    _enqueueNodeJob(label, function() {
      return isMessageModule ? _applyNodeRegenerate(nodeId, text) : _applyWorkflowNodeRegenerate(nodeId, text);
    }, {
      kind: 'node',
      replay: { nodeJob: { id: nodeId, kind: 'regen', text: text } },
    });
    return;
  }
  // T341：节点自己在生成、但全局不忙（如联系节点独立生成）——也先收面板再走
  // _applyWorkflowNodeRegenerate 的 node.busy 守卫。不在这里包闭包：否则排队条目
  // 挂不上 waitNodeId，放行时会直接撞上仍在写的节点。
  if (!isMessageModule && node.busy) {
    closeRegeneratePanel(nodeId);
    return _applyWorkflowNodeRegenerate(nodeId, text);
  }
  if (isMessageModule) {
    const messages = _getChatHistory();
    if (!messages[node.messageIndex]) return;
  }

  const buttons = panel.querySelectorAll('button');
  buttons.forEach(btn => { btn.disabled = true; });
  input.disabled = true;
  panel.classList.add('busy');
  try {
    if (isMessageModule) await _applyNodeRegenerate(nodeId, text);
    else {
      await _applyWorkflowNodeRegenerate(nodeId, text);
      // 成功路径画布会整体重建、面板随节点重绘消失；若面板还挂着（如直跑被静默拒绝），
      // 恢复按钮让用户能再试，别留一颗永久置灰的发送键
      const livePanel = graphInner?.querySelector('[data-node-id="' + nodeId + '"] .graph-regenerate-panel');
      const liveNode = _findGraphNode(nodeId);
      if (livePanel && liveNode && !liveNode.busy) {
        livePanel.querySelectorAll('button').forEach(btn => { btn.disabled = false; });
        const liveInput = livePanel.querySelector('.graph-regenerate-input');
        if (liveInput) liveInput.disabled = false;
        livePanel.classList.remove('busy');
      }
    }
  } catch (err) {
    console.warn('Regenerate module failed:', err);
    // 修订式（工作流节点）一开工就把节点刷进「生成中」忙态、面板随重绘收走——
    // 此刻错误只剩 toast＋任务面板两条路；消息模块路不重绘，面板还挂着，照旧写回面板
    if (panel.isConnected) {
      const errorEl = panel.querySelector('.graph-regenerate-error');
      if (errorEl) errorEl.textContent = '重新生成失败：' + (err.message || err);
      else panel.insertAdjacentHTML('beforeend', '<div class="graph-regenerate-error">重新生成失败：' + escapeHtml(err.message || String(err)) + '</div>');
      buttons.forEach(btn => { btn.disabled = false; });
      input.disabled = false;
      panel.classList.remove('busy');
    } else if (typeof showToast === 'function') {
      const aborted = err && err.name === 'AbortError';
      showToast(aborted ? '已停止重新生成' : '重新生成失败：' + (err.message || String(err)));
    }
  }
}

function _disconnectInputPort(toNodeId, toPort) {
  if (!toNodeId) return;
  _pushGraphUndo();
  const state = _graphState();
  state.connections = state.connections || [];
  state.removedEdges = state.removedEdges || [];
  state.connections = state.connections.filter(c => !(c.to === toNodeId && (c.toPort || 'in-0') === toPort));
  const removed = new Set(state.removedEdges);
  for (const edge of (graphView.defaultEdges || [])) {
    if (edge.to === toNodeId && (edge.toPort || 'in-0') === toPort) removed.add(_edgeKey(edge));
  }
  state.removedEdges = Array.from(removed);
  _saveGraphState(state);
  // 同 _connectPorts：断边让继承口回「待命名」，须全量重渲染才看得到
  renderGraphCanvas();
}

function _removeGraphEdge(edgeKey) {
  const edge = (graphView.edges || []).find(item => _edgeKey(item) === edgeKey);
  if (!edge) return;
  if (graphView.edgeCurveEditKey === edgeKey) graphView.edgeCurveEditKey = null;
  _pushGraphUndo();
  const state = _graphState();
  state.connections = state.connections || [];
  state.removedEdges = state.removedEdges || [];
  state.connections = state.connections.filter(item => _edgeKey(item) !== edgeKey);
  if (!edge.custom) {
    state.removedEdges.push(edgeKey);
    state.removedEdges = Array.from(new Set(state.removedEdges));
  }
  _saveGraphState(state);
  // 同 _connectPorts：删边让继承口回「待命名」，须全量重渲染才看得到
  renderGraphCanvas();
}

function graphAddOutputPort(nodeId) {
  const node = _findGraphNode(nodeId);
  // 端口机制统一（2026-10-10）：权限走统一门（graph.js _nodeCanAddOutputPorts）；
  // 计数统一为绝对口径一条公式 max(存量, 基础口数)+1——官方模块旧的「存量+1」
  // 在基础口因内容重解析变多时会让加口不可见（存量追不上基数），配方侧的
  // 公式才是对的，全类统一到它
  if (!node || !_nodeCanAddOutputPorts(node)) return;
  _pushGraphUndo();
  const state = _graphState();
  state.portCounts = state.portCounts || {};
  // 素材篮（2026-10-24 三）：通用「＋」加的是无绑定附加口＝整篮口（送全部素材）；
  // portCounts 恒等于 items.length＋addonPorts.length（与 graphAddSourceItemPort
  // 同一不变量）。按素材加口走行内「加口」按钮 → graphAddSourceItemPort。
  if (node.kind === 'source' && typeof _sourceIsLegacyNode === 'function' && !_sourceIsLegacyNode(node)) {
    const savedPorts = state.portCounts[nodeId] || 0;
    node.addonPorts = _sourceNormalizeAddons(node, savedPorts).concat([{}]);
    state.portCounts[nodeId] = (node.items || []).length + node.addonPorts.length;
  } else {
    const base = _nodeBaseOutputPorts(node, _getChatHistory()).length;
    state.portCounts[nodeId] = Math.max(state.portCounts[nodeId] || 0, base) + 1;
  }
  _saveGraphState(state);
  renderGraphCanvas();
}

function graphAddInputPort(nodeId) {
  const node = _findGraphNode(nodeId);
  // 端口机制统一：权限走统一门；inputPortCounts 保持附加数口径（基础口之外加几个）
  if (!node || !_nodeCanAddInputPorts(node)) return;
  _pushGraphUndo();
  const state = _graphState();
  state.inputPortCounts = state.inputPortCounts || {};
  state.inputPortCounts[nodeId] = (state.inputPortCounts[nodeId] || 0) + 1;
  _saveGraphState(state);
  renderGraphCanvas();
}

// T266 附加输入口手动命名：双击端口起名，覆盖连线派生名并进喂料分路（与配方具名口
// 同一条 input_port 通道）；留空提交＝撤销手动名、回到派生口径。持久化在
// state.inputPortNames（键=节点id→'in-<下标>'，与 inputPortCounts 同族：消息派生
// 节点的对象本体不入 state，挂 state 级 map 才能跨刷新存活）。权限与可删下限同
// 加/删口——只有附加口可命名，基础口/配方具名口身份固定不开放。
function graphRenameInputPort(nodeId, portIndex) {
  const node = _findGraphNode(nodeId);
  if (!node || !_nodeCanAddInputPorts(node)) return;
  const minPort = node.isRoot ? 0 : _nodeBaseInputPortCount(node);
  if (portIndex < minPort) return;
  const state = _graphState();
  const names = (state.inputPortNames && state.inputPortNames[nodeId]) || {};
  const current = names['in-' + portIndex] || '';
  const next = String(window.prompt('输入端口名称（≤24 字，留空恢复自动命名）：', current) || '').trim();
  if (next === current) return;
  _pushGraphUndo();
  state.inputPortNames = state.inputPortNames || {};
  state.inputPortNames[nodeId] = state.inputPortNames[nodeId] || {};
  if (next) state.inputPortNames[nodeId]['in-' + portIndex] = next.slice(0, 24);
  else delete state.inputPortNames[nodeId]['in-' + portIndex];
  _saveGraphState(state);
  renderGraphCanvas();
}

function graphRemoveInputPort(nodeId, portIndex) {
  const node = _findGraphNode(nodeId);
  // 端口机制统一：权限走统一门；可删下限与渲染同基（isRoot 根 answer 卡基础口为 0）
  if (!node || !_nodeCanAddInputPorts(node)) return;
  // T263：基础口数配方感知（具名声明替换默认匿名口，声明口不可删，只删附加口）
  const minPort = node.isRoot ? 0 : _nodeBaseInputPortCount(node);
  if (portIndex < minPort) return;
  _pushGraphUndo();
  const state = _graphState();
  state.inputPortCounts = state.inputPortCounts || {};
  state.connections = state.connections || [];
  state.inputPortCounts[nodeId] = Math.max(0, (state.inputPortCounts[nodeId] || 0) - 1);
  state.connections = state.connections
    .map(c => {
      if (c.to !== nodeId || !/^in-\d+$/.test(String(c.toPort || ''))) return c;
      const idx = parseInt(String(c.toPort).replace('in-', ''), 10);
      if (idx === portIndex) return null;
      if (idx > portIndex) return { ...c, toPort: 'in-' + (idx - 1) };
      return c;
    })
    .filter(Boolean);
  // T266：手动名随口下标平移（删中间口后，排在后面的名字前移一位）；被删口的名字丢弃
  if (state.inputPortNames && state.inputPortNames[nodeId]) {
    const portNames = state.inputPortNames[nodeId];
    delete portNames['in-' + portIndex];
    Object.keys(portNames)
      .map(key => parseInt(String(key).replace('in-', ''), 10) || 0)
      .filter(idx => idx > portIndex)
      .sort((a, b) => a - b)
      .forEach(idx => {
        portNames['in-' + (idx - 1)] = portNames['in-' + idx];
        delete portNames['in-' + idx];
      });
    if (!Object.keys(portNames).length) delete state.inputPortNames[nodeId];
  }
  _saveGraphState(state);
  renderGraphCanvas();
}

function graphRemoveOutputPort(nodeId, portIndex) {
  const node = _findGraphNode(nodeId);
  // 端口机制统一（2026-10-10）：权限与基数同源——门（graph.js）判能不能删，
  // 基础口数取 _nodeBaseOutputPorts 唯一事实源，替代旧的 _baseOutputPortCount
  // 镜像链与配方快照两条分路（旧链对 hub 的基数 1 是错值，从前被门挡住没爆）。
  // 基础口不可删，删的只能是附加口；动态出口配方在门里整体锁死
  if (!node || !_nodeCanAddOutputPorts(node)) return;
  const baseCount = _nodeBaseOutputPorts(node, _getChatHistory()).length;
  if (portIndex < baseCount) return;
  const state = _graphState();
  state.portCounts = state.portCounts || {};
  const current = state.portCounts[nodeId] || 0;
  if (current <= baseCount) return;

  _pushGraphUndo();
  const portKey = 'out-' + portIndex;
  const removedDrafts = [];
  state.connections = (state.connections || [])
    .map(connection => {
      if (connection.from !== nodeId) return connection;
      const idx = parseInt(String(connection.fromPort || 'out-0').replace('out-', ''), 10);
      if (String(connection.fromPort || 'out-0') === portKey) return null;
      if (idx > portIndex) return { ...connection, fromPort: 'out-' + (idx - 1) };
      return connection;
    })
    .filter(Boolean);

  graphView.edges = (graphView.edges || [])
    .map(edge => {
      if (edge.from !== nodeId) return edge;
      const idx = parseInt(String(edge.fromPort || 'out-0').replace('out-', ''), 10);
      if (String(edge.fromPort || 'out-0') === portKey) {
        if (edge.draft && edge.to) removedDrafts.push(edge.to);
        return null;
      }
      if (idx > portIndex) return { ...edge, fromPort: 'out-' + (idx - 1) };
      return edge;
    })
    .filter(Boolean);

  removedDrafts.forEach(id => removeDraftNode(id));
  state.portCounts[nodeId] = Math.max(baseCount, current - 1);
  // 素材篮（2026-10-24 三）：附加口带绑定（addonPorts），删第 k 个附加口须同步
  // splice 绑定表——绑定按位置对应附加口，漏了会把「按素材口」错位成整篮口
  let sourceAddonsTouched = false;
  if (node.kind === 'source' && typeof _sourceIsLegacyNode === 'function' && !_sourceIsLegacyNode(node)) {
    const addons = _sourceNormalizeAddons(node, state.portCounts[nodeId] || 0);
    const k = portIndex - baseCount;
    if (k >= 0 && k < addons.length) addons.splice(k, 1);
    node.addonPorts = addons;
    state.portCounts[nodeId] = (node.items || []).length + addons.length;
    sourceAddonsTouched = true;
  }
  _saveGraphState(state);
  // 绑定表是节点字段：先落 state（ connections/portCounts），再 _saveCustomNodes
  // 快照活节点（含 addonPorts）覆盖回缓存——顺序反了会把快照冲掉（同
  // graphAddSourceItemPort 的踩坑，2026-10-24 四）
  if (sourceAddonsTouched && typeof _saveCustomNodes === 'function') _saveCustomNodes();
  renderGraphCanvas();
}

// 恢复默认连线按钮已从工具栏移除；函数保留，后续如需恢复 UI 入口可直接调用。

function resetGraphConnections() {
  if (!confirm('恢复默认连线？新增的输出端口也会一并重置。')) return;
  _pushGraphUndo();
  const state = _graphState();
  delete state.connections;
  delete state.removedEdges;
  delete state.portCounts;
  _saveGraphState(state);
  renderGraphCanvas();
}

// 画布缩放限度：0.10 ~ 4.00（旧值 0.25 ~ 2.50 偏窄，放大不够细、缩小看不全大图）
const GRAPH_MIN_ZOOM = 0.1;
const GRAPH_MAX_ZOOM = 4;

// ===== 画布字号档（2026-11-15 用户提「探索网里改字号」）=====
// 与 zoomGraph 划清界限：zoom 缩的是整张卡（边框、端口、间距一起变），读起来仍是「凑近看」；
// 这里只等比放大/缩小卡内**文字**（标题、正文、编辑框），卡宽不变、换行更少/更多。
// 实现走一条 CSS 变量 --graph-text-scale：节点文本字号在 graph-override.css 里统一写成
// calc(基准 * var(--graph-text-scale))，所以改一个变量全画布即时生效，无需重渲染 DOM。
// 档位是拍过的等比序列（100/110/120/132/145%），不用任意倍率——按钮连点也不会漂成 97.3%。
// 2026-11-15 用户二拍：**最小档就是 100%**（85%/92% 两档「太小的看不清」已删，缩字对阅读
// 没有意义）；顶端加 145% 一档。删掉的档位不进序列，旧存值由 _loadGraphTextScale 归一。
const GRAPH_TEXT_SCALES = [1, 1.1, 1.2, 1.32, 1.45];
let _graphTextScale = 1;

function _graphTextScaleIndex() {
  let best = 0;
  let bestDelta = Infinity;
  for (let i = 0; i < GRAPH_TEXT_SCALES.length; i++) {
    const d = Math.abs(GRAPH_TEXT_SCALES[i] - _graphTextScale);
    if (d < bestDelta) { bestDelta = d; best = i; }
  }
  return best;
}

// 落盘 + 把值铺到 :root（inline 优先级高于 CSS 里的默认 1），并同步按钮 tooltip，
// 让"当前多少"在不点按钮时也看得见
function _applyGraphTextScale() {
  document.documentElement.style.setProperty('--graph-text-scale', String(_graphTextScale));
  const pct = Math.round(_graphTextScale * 100);
  // 工具条挂在 graphCanvas 上（不在 graphInner 里），且顶层应用时它还没建——
  // 这里只是「有就顺手同步 tooltip」，没有就等 renderGraphCanvas 建完再调一次。
  try {
    const host = (typeof graphCanvas !== 'undefined' && graphCanvas) ? graphCanvas : null;
    if (host && host.querySelectorAll) {
      host.querySelectorAll('[data-text-scale-btn]').forEach(btn => {
        const dir = btn.getAttribute('data-text-scale-btn');
        // 走 data-tip（自绘短标签）而不是 title：两者同时存在会先弹系统 tooltip 再弹自定义，
        // 变成两个重叠的提示框。aria-label 仍留固定值，读屏不受影响。
        btn.setAttribute('data-tip', (dir === '1' ? '字号调大' : '字号调小') + ' ' + pct + '%');
      });
    }
  } catch (e) {}
}

function _loadGraphTextScale() {
  try {
    const raw = parseFloat(localStorage.getItem(STORAGE_KEY_GRAPH_TEXT_SCALE));
    if (isFinite(raw) && raw > 0.5 && raw < 2) _graphTextScale = raw;
  } catch (e) {}
  // 归一（2026-11-15 二拍后必备）：旧版本存过 0.85 / 0.925（<100%）或别的非档位值，
  // 不归一会让用户停在一个「点 A− 也回不到 100%、点 A+ 又跳档」的夹缝里。这里落到
  // 最近档并回写，等于把退役档位自愈成 100%。
  const snapped = GRAPH_TEXT_SCALES[_graphTextScaleIndex()];
  if (snapped !== _graphTextScale) {
    _graphTextScale = snapped;
    _saveGraphTextScale();
  }
}

function _saveGraphTextScale() {
  try { localStorage.setItem(STORAGE_KEY_GRAPH_TEXT_SCALE, String(_graphTextScale)); } catch (e) {}
}

// 字号一变，每张卡重新换行 → 卡高变化 → 边端点跟着挪。边由 ResizeObserver 兜
// （_observeNodeGeometry），这里补一次合并到一帧的量测：连点时不会每帧全量重量，
// 且改完立刻拖动/连线拿到的是新尺寸。
function _afterGraphTextScaleChange() {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    try {
      if (typeof _measureNodes === 'function') _measureNodes();
      if (typeof _updateNodeTransforms === 'function') _updateNodeTransforms();
      if (typeof _redrawEdges === 'function') _redrawEdges();
    } catch (e) {}
  });
}

function graphTextScaleStep(dir) {
  const idx = _graphTextScaleIndex();
  const next = GRAPH_TEXT_SCALES[Math.min(GRAPH_TEXT_SCALES.length - 1, Math.max(0, idx + (dir > 0 ? 1 : -1)))];
  const pct = Math.round(next * 100);
  if (next === _graphTextScale) {
    if (typeof showToast === 'function') showToast('字号已经是' + (dir > 0 ? '最大' : '最小') + '（' + pct + '%）');
    return;
  }
  _graphTextScale = next;
  _saveGraphTextScale();
  _applyGraphTextScale();
  _afterGraphTextScaleChange();
  if (typeof showToast === 'function') showToast('字号 ' + pct + '%');
}

function graphTextScaleReset() {
  if (_graphTextScale === 1) {
    if (typeof showToast === 'function') showToast('字号已是默认 100%');
    return;
  }
  _graphTextScale = 1;
  _saveGraphTextScale();
  _applyGraphTextScale();
  _afterGraphTextScaleChange();
  if (typeof showToast === 'function') showToast('字号已复位 100%');
}

// 顶层加载即应用：defer 脚本在 DOM 解析后执行，documentElement 一定在；画布节点
// 由后续 renderGraphCanvas 生成，所以首屏渲染就已经是用户上次的档位（无闪变）。
_loadGraphTextScale();
_applyGraphTextScale();

// ===== 工具栏缩放读数与「更多」菜单（2026-11-15 方案 B）=====
// 读数是一个 <button>（点一下回 100%），它由 _applyGraphTransform 每帧同步——
// 滚轮缩放、双击、刘海手势、适应画布全都走那个公共入口，不必逐个调用点去埋。
// var 而非 let：_applyGraphTransform（graph-render.js，构建顺序在本文件之前）可能在
// 本文件的顶层 let 执行之前就被调用，那时 let 处于 TDZ 会直接抛 ReferenceError；
// var 提升到 undefined，函数里一句空值早退即可。
var _zoomReadoutEl = null;

function _syncGraphZoomReadout(zoom) {
  if (!_zoomReadoutEl) return;
  const text = Math.round((zoom || 1) * 100) + '%';
  // 逐帧比较再写：pan 也走本函数，值没变就不碰 DOM（T380 同款口径）
  if (_zoomReadoutEl.textContent !== text) _zoomReadoutEl.textContent = text;
  _zoomReadoutEl.setAttribute('aria-label', '当前缩放 ' + text + '，点击复位到 100%');
}

// 读数点一下回 100%：不引入第二份缩放状态，借 zoomGraph 的「乘 1/当前」——
// 居中缩放与落盘都由它负责，这里只管边界（已 100% 就只说一句）
function graphZoomReset() {
  const cur = _graphState().zoom || 1;
  if (Math.abs(cur - 1) < 0.005) {
    if (typeof showToast === 'function') showToast('缩放已是 100%');
    return;
  }
  zoomGraph(1 / cur);
}

// ===== ⋯ 菜单里的批量画布动作（2026-11-15）=====
// 折叠 / 展开全部：口径与右键多选菜单一致（任一未折叠 → 全折，否则全展），只动
// _canMinimizeGraphNode 允许的节点；持久化与 DOM 更新仍走 _toggleGraphNodeMinimize，
// 逐卡重画由 _graphBatchMinimize 抑制，收尾统一跑一次（大图一键收几十张卡不卡）。
function graphToggleAllNodesMinimize() {
  const nodes = (typeof graphView !== 'undefined' && graphView && Array.isArray(graphView.nodes))
    ? graphView.nodes : [];
  const canMin = (typeof _canMinimizeGraphNode === 'function') ? _canMinimizeGraphNode : function () { return true; };
  const toggleable = nodes.filter(n => canMin(n));
  if (!toggleable.length) {
    if (typeof showToast === 'function') showToast('这张图没有可折叠的节点');
    return;
  }
  const anyExpanded = toggleable.some(n => !n.minimized);
  let changed = 0;
  _graphBatchMinimize = true;
  try {
    toggleable.forEach(n => {
      if (!!n.minimized !== anyExpanded) { _toggleGraphNodeMinimize(n); changed++; }
    });
  } finally {
    _graphBatchMinimize = false;
    try {
      if (typeof _measureNodes === 'function') _measureNodes();
      if (typeof _updateNodeTransforms === 'function') _updateNodeTransforms();
      if (typeof _redrawEdges === 'function') _redrawEdges();
    } catch (e) { /* 半渲染态不致命，下一帧常规重绘会补上 */ }
  }
  if (typeof showToast === 'function') showToast((anyExpanded ? '已折叠 ' : '已展开 ') + changed + ' 个节点');
  _syncGraphToolbarMoreLabels();
}

// 2026-11-15 三拍：「视图复位」已退役（用户拍板删除）。自动整理收尾本就调
// fitGraph()（graph-render-layout.js:423）重新适配并居中，视图层面不需要第二个入口；
// 而把 zoom 硬拉 100% 反而会覆盖 fit 按图幅算出的倍率、并因中心锚缩放挪动 pan。
// 字号回默认仍有独立入口：右键「字号 N%」（graph-contextmenu.js）与 A− / A+。
// 别再把这一项加回 ⋯——来龙去脉见 docs/dev/canvas-modules.md（三）节。

// 打开菜单时按当前状态改「折叠 / 展开全部节点」的文案，避免点开才发现方向反了。
function _syncGraphToolbarMoreLabels() {
  const label = document.getElementById('graphMoreMinimizeLabel');
  if (!label || typeof graphView === 'undefined' || !graphView || !Array.isArray(graphView.nodes)) return;
  const canMin = (typeof _canMinimizeGraphNode === 'function') ? _canMinimizeGraphNode : function () { return true; };
  const toggleable = graphView.nodes.filter(n => canMin(n));
  label.textContent = toggleable.some(n => !n.minimized) ? '折叠全部节点' : '展开全部节点';
}

function toggleGraphToolbarMore(ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  const menu = document.querySelector('.graph-tool-more-menu');
  const btn = document.querySelector('.graph-tool-more');
  if (!menu || !btn) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.classList.toggle('active', open);
  if (open) {
    _bindGraphToolbarMoreOutside();
    _syncGraphToolbarMoreLabels();
  }
}

function closeGraphToolbarMore() {
  const menu = document.querySelector('.graph-tool-more-menu');
  const btn = document.querySelector('.graph-tool-more');
  if (menu) menu.hidden = true;
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('active');
  }
}

// 外部点击 / Esc 关闭。只在第一次打开时挂一次（capture 阶段）：菜单项自己的 click
// 必须活着——若在 capture 就把菜单隐藏，click 的目标已经不在树上，那一项就点不动了，
// 所以菜单与 ⋯ 钮自身要从关闭条件里排除。
let _moreOutsideBound = false;
function _bindGraphToolbarMoreOutside() {
  if (_moreOutsideBound) return;
  _moreOutsideBound = true;
  document.addEventListener('pointerdown', function (e) {
    const menu = document.querySelector('.graph-tool-more-menu');
    if (!menu || menu.hidden) return;
    const t = e.target;
    if (t && t.closest && (t.closest('.graph-tool-more-menu') || t.closest('.graph-tool-more'))) return;
    closeGraphToolbarMore();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeGraphToolbarMore();
  });
}

function zoomGraph(factor, centerX, centerY) {
  const state = _graphState();
  const oldZoom = state.zoom || 0.9;
  const newZoom = Math.min(GRAPH_MAX_ZOOM, Math.max(GRAPH_MIN_ZOOM, oldZoom * factor));
  if (!graphCanvas) return;
  const rect = graphCanvas.getBoundingClientRect();
  const cx = (centerX != null ? centerX : rect.left + rect.width / 2) - rect.left;
  const cy = (centerY != null ? centerY : rect.top + rect.height / 2) - rect.top;
  const wx = (cx - state.pan.x) / oldZoom;
  const wy = (cy - state.pan.y) / oldZoom;
  state.pan.x = cx - wx * newZoom;
  state.pan.y = cy - wy * newZoom;
  state.zoom = newZoom;
  // 滚轮一格一次 save：本地落盘走防抖（缓存即时更新，localStorage 150ms 后合并落盘），
  // 其余 save 调用方保持同步写不变。layout:true＝视口写不置修改历史脏标（T219）
  _saveGraphState(state, { deferLocalWrite: true, layout: true });
  _applyGraphTransform();
}

function fitGraph() {
  if (!graphView.nodes.length || !graphCanvas) return;
  // T39→T259：容器残留 scrollTop/scrollLeft 会把 fit 的世界坐标整体带偏、节点顶出
  // 屏外（实测 scrollTop=409 时 6 节点 2 个在屏外）。归零已收进 _applyGraphTransform
  // 公共入口（所有写 pan/zoom 的路径统一免疫），fit 收尾必经该入口，此处不再单独清。
  const state = _graphState();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of graphView.nodes) {
    minX = Math.min(minX, n.x - (n.w || 120) / 2);
    minY = Math.min(minY, n.y - (n.h || 60) / 2);
    maxX = Math.max(maxX, n.x + (n.w || 120) / 2);
    maxY = Math.max(maxY, n.y + (n.h || 60) / 2);
  }
  const width = maxX - minX + 200;
  const height = maxY - minY + 200;
  const rect = graphCanvas.getBoundingClientRect();
  const zoom = Math.min((rect.width - 120) / width, (rect.height - 160) / height, 1.1);
  state.zoom = Math.max(GRAPH_MIN_ZOOM, zoom);
  state.pan.x = (rect.width - width * state.zoom) / 2 - minX * state.zoom;
  state.pan.y = (rect.height - height * state.zoom) / 2 - minY * state.zoom;
  _saveGraphState(state, { layout: true }); // T219：适应视口只写 pan/zoom
  _applyGraphTransform();
}

function _isGraphModifier(event) {
  return !!(event && (event.ctrlKey || event.metaKey));
}

function _syncGraphSelectionClasses() {
  if (!graphInner) return;
  graphInner.querySelectorAll('.graph-node.selected').forEach(el => el.classList.remove('selected'));
  graphInner.querySelectorAll('.graph-group.selected').forEach(el => el.classList.remove('selected'));
  graphView.selectedNodeIds.forEach(id => {
    const el = graphInner.querySelector('[data-node-id="' + id + '"]');
    if (el) el.classList.add('selected');
  });
  graphView.selectedGroupIds.forEach(id => {
    const el = graphInner.querySelector('[data-group-id="' + id + '"]');
    if (el) el.classList.add('selected');
  });
  // 步骤 4（2026-12-12）：选中＝Φ 的改动范围，面板提示条随选中实时刷新。
  // 函数由 harness.js 暴露；加载顺序/沙箱桩位下不存在时静默跳过。
  if (typeof window.refreshHarnessScopeHint === 'function') window.refreshHarnessScopeHint();
}

function _clearGraphSelection() {
  graphView.selectedNodeIds = new Set();
  graphView.selectedGroupIds = new Set();
  _syncGraphSelectionClasses();
}

function _setGraphSelection(ids, additive) {
  const next = additive ? new Set(graphView.selectedNodeIds) : new Set();
  ids.forEach(id => next.add(id));
  graphView.selectedNodeIds = next;
  if (!additive) graphView.selectedGroupIds = new Set();
  _syncGraphSelectionClasses();
}

function _toggleGraphSelection(id) {
  const next = new Set(graphView.selectedNodeIds);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  graphView.selectedNodeIds = next;
  _syncGraphSelectionClasses();
}

function _setGraphGroupSelection(ids, additive) {
  const next = additive ? new Set(graphView.selectedGroupIds) : new Set();
  ids.forEach(id => next.add(id));
  graphView.selectedGroupIds = next;
  if (!additive) graphView.selectedNodeIds = new Set();
  _syncGraphSelectionClasses();
}

function _toggleGraphGroupSelection(id) {
  const next = new Set(graphView.selectedGroupIds);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  graphView.selectedGroupIds = next;
  _syncGraphSelectionClasses();
}

function _getSelectionRect() {
  const box = graphView.boxSelect;
  if (!box) return null;
  return {
    left: Math.min(box.startX, box.currentX),
    top: Math.min(box.startY, box.currentY),
    right: Math.max(box.startX, box.currentX),
    bottom: Math.max(box.startY, box.currentY),
    width: Math.abs(box.currentX - box.startX),
    height: Math.abs(box.currentY - box.startY),
  };
}

function _renderSelectionBox() {
  if (!graphInner) return;
  let box = graphInner.querySelector('.graph-selection-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'graph-selection-box';
    graphInner.appendChild(box);
  }
  const rect = _getSelectionRect();
  if (!rect) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  box.style.left = rect.left + 'px';
  box.style.top = rect.top + 'px';
  box.style.width = rect.width + 'px';
  box.style.height = rect.height + 'px';
}

function _removeSelectionBox() {
  graphInner?.querySelector('.graph-selection-box')?.remove();
}

function _nodesInSelectionRect(rect) {
  const result = [];
  for (const node of graphView.nodes) {
    const w = node.w || 120;
    const h = node.h || 60;
    const left = node.x - w / 2;
    const top = node.y - h / 2;
    const right = left + w;
    const bottom = top + h;
    if (right >= rect.left && left <= rect.right && bottom >= rect.top && top <= rect.bottom) {
      result.push(node.id);
    }
  }
  return result;
}

function _startNodeResize(event, nodeEl) {
  const node = _findGraphNode(nodeEl.dataset.nodeId);
  if (!node) return;
  event.preventDefault();
  event.stopPropagation();
  graphView.resizeNodeId = node.id;
  graphView.pointerId = event.pointerId;
  graphView.resizeStartX = event.clientX;
  graphView.resizeStartY = event.clientY;
  graphView.resizeStartW = node.customWidth || node.w || 320;
  graphView.resizeStartH = node.customHeight || node.h || 120;
  // 中心也记一份：拖手柄是「左下角不动、往右下长」——宽度每变 dx，中心只该走 dx/2。
  // 不记这个就会让 node.x 停在旧中心，和真实卡片中心差半个增量（层带/吸附都按中心算）。
  graphView.resizeStartNodeX = node.x;
  graphView.resizeStartNodeY = node.y;
  graphView.moved = false;
}

// 整组/多选落点收尾：只把「成员全在拖动集合里」的组框贴合成员，再按包含关系减成员。
// 多选只拖了组里一部分时贴框会把留在原地的成员也圈进来，组框被撑大还可能吞进旁边节点。
function _fitDraggedGroups(ids) {
  const set = new Set(ids || []);
  if (!set.size) return;
  (graphView.groups || []).forEach(group => {
    const members = group.nodeIds || [];
    if (!members.length || !members.every(id => set.has(id))) return;
    if (typeof _fitGroupToMembers === 'function') _fitGroupToMembers(group);
  });
}

function _startNodeDrag(event, nodeEl) {
  const node = _findGraphNode(nodeEl.dataset.nodeId);
  if (!node) return;
  event.preventDefault();
  event.stopPropagation();
  const isSelected = graphView.selectedNodeIds.has(node.id);
  const modifier = _isGraphModifier(event);
  const moveIds = new Set();
  if (isSelected) {
    graphView.selectedNodeIds.forEach(id => moveIds.add(id));
  } else if (modifier) {
    graphView.selectedNodeIds.forEach(id => moveIds.add(id));
    moveIds.add(node.id);
  } else {
    moveIds.add(node.id);
  }
  graphView.dragNodeId = node.id;
  graphView.dragWasSelected = isSelected;
  graphView.dragModifier = modifier;
  graphView.altFree = !!event.altKey;
  graphView.dragTargetLayer = null;
  graphView.dragColumnTarget = null;
  // 列框/列缝判定每帧按当前落点算；不再缓存中线锚点——拖动中不再实时吸中线，
  // 指针要能停在缝里看到插列提示。
  graphView.dragStartPositions = {};
  moveIds.forEach(id => {
    const n = _findGraphNode(id);
    if (n) graphView.dragStartPositions[id] = { x: n.x, y: n.y };
    const el = graphInner?.querySelector('[data-node-id="' + id + '"]');
    el?.classList.add('dragging');
  });
  graphView.pointerId = event.pointerId;
  graphView.startX = event.clientX;
  graphView.startY = event.clientY;
  graphView.moved = false;
}

function _startGroupDrag(event, groupEl) {
  const group = _graphGroupById(groupEl.dataset.groupId);
  if (!group) return;
  event.preventDefault();
  event.stopPropagation();
  graphView.dragGroupId = group.id;
  graphView.dragGroupStartX = group.x;
  graphView.dragGroupStartY = group.y;
  graphView.dragGroupNodeStartPositions = {};
  (group.nodeIds || []).forEach(id => {
    const node = _findGraphNode(id);
    if (node) graphView.dragGroupNodeStartPositions[id] = { x: node.x, y: node.y };
  });
  graphView.altFree = !!event.altKey;
  graphView.pointerId = event.pointerId;
  graphView.startX = event.clientX;
  graphView.startY = event.clientY;
  graphView.moved = false;
  graphInner?.querySelectorAll('.graph-group').forEach(el => el.classList.remove('dragging'));
  groupEl.classList.add('dragging');
}

function _startGroupResize(event, groupEl) {
  const group = _graphGroupById(groupEl.dataset.groupId);
  if (!group) return;
  event.preventDefault();
  event.stopPropagation();
  graphView.resizeGroupId = group.id;
  graphView.resizeGroupStartX = group.x;
  graphView.resizeGroupStartY = group.y;
  graphView.resizeGroupStartW = group.width || 320;
  graphView.resizeGroupStartH = group.height || 180;
  graphView.resizeGroupStartClientX = event.clientX;
  graphView.resizeGroupStartClientY = event.clientY;
  graphView.pointerId = event.pointerId;
  graphView.moved = false;
}

function _startCanvasPan(event) {
  event.preventDefault();
  _clearGraphTextSelection();
  if (_isGraphModifier(event)) {
    const point = _clientToGraphLocal(event.clientX, event.clientY);
    graphView.boxSelect = {
      startX: point.x,
      startY: point.y,
      currentX: point.x,
      currentY: point.y,
      additive: true,
    };
    graphView.pointerId = event.pointerId;
    graphView.moved = false;
    graphCanvas?.classList.add('box-selecting');
    _renderSelectionBox();
    return;
  }
  const state = _graphState();
  graphView.panning = true;
  graphView.pointerId = event.pointerId;
  graphView.startX = event.clientX;
  graphView.startY = event.clientY;
  graphView.panStartX = state.pan.x;
  graphView.panStartY = state.pan.y;
  graphView.moved = false;
  graphCanvas?.classList.add('panning');
}

function _clearGraphTextSelection() {
  const selection = document.getSelection();
  if (selection && typeof selection.removeAllRanges === 'function') {
    selection.removeAllRanges();
  }
}

function _handlePointerMove(event) {
  if (graphView.pointerId !== event.pointerId) return;
  // Alt＝临时脱离吸附（Figma 手感）：每帧记一次，rAF 里读；松手保留自由坐标
  graphView.altFree = !!event.altKey;
  // 高回报率鼠标一次显示帧内会触发多次 pointermove——这里只记录最新坐标，
  // 用 requestAnimationFrame 合成每帧最多一次绘制（否则一次 move 就是
  // 「全节点 transform 写 + 每边多次强制回流 + SVG 整层重建」×N 次）。
  graphView.lastPointerX = event.clientX;
  graphView.lastPointerY = event.clientY;
  if (graphView.paintPending) return;
  graphView.paintPending = true;
  graphView.paintRaf = requestAnimationFrame(() => {
    graphView.paintPending = false;
    graphView.paintRaf = 0;
    if (graphView.pointerId == null) return;
    _applyPointerDrag(graphView.lastPointerX, graphView.lastPointerY);
  });
}

function _applyPointerDrag(clientX, clientY) {
  // 拖拽期间暂停装饰粒子（纯装饰却在每帧写 33 次 transform/opacity，
  // 压缩交互帧的 16ms 预算）；_endPointerDrag 统一恢复
  if (!graphView.symbolsPausedForDrag) {
    graphView.symbolsPausedForDrag = true;
    if (typeof window.setFloatingSymbolsPaused === 'function') window.setFloatingSymbolsPaused(true);
  }
  const dx = clientX - graphView.startX;
  const dy = clientY - graphView.startY;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
    graphView.moved = true;
    _clearGraphTextSelection();
  }
  const state = _graphState();
  if (graphView.linkDrag) {
    const point = _clientToGraphLocal(clientX, clientY);
    graphView.linkDrag.currentX = point.x;
    graphView.linkDrag.currentY = point.y;
    // 只更新拖拽线本身的 d；结构不在（缓存被清）时退回全量重建
    if (!_refreshLinkDragPath()) _redrawEdges();
    if (graphView.moved) _updateLinkDragHover(clientX, clientY);
    return;
  }
  if (graphView.boxSelect) {
    const point = _clientToGraphLocal(clientX, clientY);
    graphView.boxSelect.currentX = point.x;
    graphView.boxSelect.currentY = point.y;
    _renderSelectionBox();
    return;
  }
  if (graphView.resizeNodeId) {
    const node = _findGraphNode(graphView.resizeNodeId);
    const el = graphInner?.querySelector('[data-node-id="' + graphView.resizeNodeId + '"]');
    if (node && el) {
      const resizeDx = (clientX - graphView.resizeStartX) / (graphView.zoom || 1);
      const resizeDy = (clientY - graphView.resizeStartY) / (graphView.zoom || 1);
      const nextW = Math.max(260, graphView.resizeStartW + resizeDx);
      const nextH = Math.max(90, graphView.resizeStartH + resizeDy);
      node.customWidth = Math.round(nextW);
      node.customHeight = Math.round(nextH);
      node.userResized = true;
      el.style.setProperty('width', node.customWidth + 'px', 'important');
      el.style.setProperty('min-width', node.customWidth + 'px', 'important');
      el.style.setProperty('max-width', node.customWidth + 'px', 'important');
      el.style.setProperty('min-height', node.customHeight + 'px', 'important');
      el.style.setProperty('height', node.customHeight + 'px', 'important');
      el.classList.add('resized');
      node.w = node.customWidth;
      node.h = el.getBoundingClientRect().height / (graphView.zoom || 1);
      // 视觉上仍是「左上角钉住、往右下长」，但中心必须同步走一半：node.x/y 是卡片中心，
      // 层带、列锚点、落盘全按它算；只改宽高不改中心会让书里的中心和真实卡片差半个增量。
      const startCx = Number.isFinite(graphView.resizeStartNodeX) ? graphView.resizeStartNodeX : node.x;
      const startCy = Number.isFinite(graphView.resizeStartNodeY) ? graphView.resizeStartNodeY : node.y;
      node.x = startCx + (node.customWidth - graphView.resizeStartW) / 2;
      node.y = startCy + (node.customHeight - graphView.resizeStartH) / 2;
      // 宽度每帧都在变：列宽实时重算，右侧整排跟着右移；缩回比别人窄时再回移。
      let movedIds = [node.id];
      if (typeof _realignGraphColumns === 'function') {
        const aligned = _realignGraphColumns({ force: true, silentUpdate: true, silentEdges: true });
        if (aligned && aligned.moved.length) movedIds = aligned.moved;
      }
      // 实体落座（2026-11-24）：被拉大的卡原地不动，压到的邻居实时让位并记下原位；
      // 松手时路让开了就弹回（见 _endPointerDrag 改尺寸分支）。
      if (typeof _resolveGraphNodeOverlaps === 'function') {
        movedIds = movedIds.concat(_resolveGraphNodeOverlaps({ prior: [node.id], grown: [node.id], rememberHome: true }));
      }
      _updateNodeTransforms(movedIds);
      if (node.kind === 'ai_eval') _updateAiEvalZigzag(node);
      // resize 帧走边的增量快速路径（只改涉及边的 d/标签），整层重建退居后备
      if (!_refreshEdgeGeometry(_edgesTouchingNodeIds(movedIds))) _redrawEdges();
      if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    }
    return;
  }
  if (graphView.resizeGroupId) {
    const group = _graphGroupById(graphView.resizeGroupId);
    if (group) {
      const resizeDx = (clientX - graphView.resizeGroupStartClientX) / (graphView.zoom || 1);
      const resizeDy = (clientY - graphView.resizeGroupStartClientY) / (graphView.zoom || 1);
      group.width = Math.max(220, graphView.resizeGroupStartW + resizeDx);
      group.height = Math.max(140, graphView.resizeGroupStartH + resizeDy);
      _updateGroupElement(group);
      graphView.moved = true;
    }
    return;
  }
  if (graphView.dragGroupId) {
    const group = _graphGroupById(graphView.dragGroupId);
    if (group) {
      const offsetX = dx / (graphView.zoom || 1);
      const offsetY = dy / (graphView.zoom || 1);
      group.x = graphView.dragGroupStartX + offsetX;
      group.y = graphView.dragGroupStartY + offsetY;
      _updateGroupElement(group);
      const ids = Object.keys(graphView.dragGroupNodeStartPositions || {});
      for (const id of ids) {
        const node = _findGraphNode(id);
        const start = graphView.dragGroupNodeStartPositions[id];
        if (node && start) {
          node.x = start.x + offsetX;
          node.y = start.y + offsetY;
        }
      }
      _updateNodeTransforms(ids);
      if (!_refreshEdgeGeometry(_edgesTouchingNodeIds(ids))) _redrawEdges();
    }
    return;
  }
  if (graphView.dragNodeId) {
    const ids = Object.keys(graphView.dragStartPositions || {});
    const offsetX = dx / (graphView.zoom || 1);
    const offsetY = dy / (graphView.zoom || 1);
    // 拖动中不再实时吸中线：卡片要能停在列缝里，才能看到「在这里插列」的提示。
    // 横向完全跟手，落点判定留给松手；多选仍保持相对位置不参与判定。
    for (const id of ids) {
      const n = _findGraphNode(id);
      const start = graphView.dragStartPositions[id];
      if (n && start) {
        n.x = start.x + offsetX;
        n.y = start.y + offsetY;
      }
    }
    let target = null;
    if (ids.length === 1 && !graphView.altFree) {
      const dragged = _findGraphNode(ids[0]);
      if (dragged && typeof _graphColumnTargetForNode === 'function') target = _graphColumnTargetForNode(dragged);
    }
    graphView.dragColumnTarget = target;
    graphView.dragTargetLayer = target && !target.newCol ? target.layer : null;
    if (typeof _highlightGraphColumnTarget === 'function') _highlightGraphColumnTarget(target);
    else if (typeof _highlightGraphLayer === 'function') _highlightGraphLayer(graphView.dragTargetLayer);
    _updateNodeTransforms(ids);
    if (!_refreshEdgeGeometry(_edgesTouchingNodeIds(ids))) _redrawEdges();
  } else if (graphView.panning) {
    // 平移不再每帧把整个图状态序列化写 localStorage——pointerup 统一保存
    state.pan.x = graphView.panStartX + dx;
    state.pan.y = graphView.panStartY + dy;
    _applyGraphTransform();
  }
}

function _endPointerDrag(event) {
  if (graphView.pointerId !== event.pointerId) return;
  // 冲刷还没画出去的那一帧：松手前最后一次 move 必须先落到节点坐标上，
  // 否则落点判定（拖入分组/连线放置）用的是滞后一帧的位置
  if (graphView.paintRaf) {
    cancelAnimationFrame(graphView.paintRaf);
    graphView.paintRaf = 0;
  }
  if (graphView.paintPending) {
    graphView.paintPending = false;
    _applyPointerDrag(graphView.lastPointerX, graphView.lastPointerY);
  }
  if (graphView.symbolsPausedForDrag) {
    graphView.symbolsPausedForDrag = false;
    if (typeof window.setFloatingSymbolsPaused === 'function') window.setFloatingSymbolsPaused(false);
  }
  if (graphView.moved) graphView.suppressClick = true;
  setTimeout(() => { graphView.suppressClick = false; }, 0);
  if (graphView.linkDrag) {
    const drag = graphView.linkDrag;
    const dropPort = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('.graph-port')
      : null;
    if (drag.mode === 'output' && dropPort && dropPort.classList.contains('graph-input-port')) {
      const targetNodeId = dropPort.closest('.graph-node')?.dataset.nodeId;
      _connectPorts(drag.nodeId, drag.portId, targetNodeId, dropPort.dataset.portId);
    } else if (drag.mode === 'input' && dropPort && dropPort.classList.contains('graph-output-port')) {
      const sourceNodeId = dropPort.closest('.graph-node')?.dataset.nodeId;
      _finishInputLinkDrag(sourceNodeId, dropPort.dataset.portId, drag);
    } else if (drag.mode === 'input' && graphView.moved) {
      // 拖输入口的线落到节点身上（非具体输出口）：吸附该节点第一个输出口；没有输出口
      // 或落回自己，维持原「拖走即断开」语义。不自动长输出口——出口有身份语义
      // （追问/配方出口各自拖出不同的东西），匿名长出来没有明确指向。
      const hoverEl = _linkDragNodeEl(event);
      const outPort = hoverEl && hoverEl.dataset.nodeId !== drag.nodeId
        ? hoverEl.querySelector('.graph-output-port')
        : null;
      if (outPort) {
        _finishInputLinkDrag(hoverEl.dataset.nodeId, outPort.dataset.portId, drag);
      } else {
        _disconnectInputPort(drag.nodeId, drag.portId);
      }
    } else if (drag.mode === 'output' && graphView.moved) {
      // 拖输出口的线落到节点身上（非具体输入口）：目标能加输入口就吸附到下一个空口
      // （口满了自动长一个，与瞄准具体口同一条路径）；落在不能加口的节点（草稿卡）上
      // 是无操作。只有落到纯空白处才走「拖空建点/开面板」分支。
      const hoverEl = _linkDragNodeEl(event);
      if (hoverEl) {
        const targetId = hoverEl.dataset.nodeId;
        const target = targetId && targetId !== drag.nodeId ? _findGraphNode(targetId) : null;
        if (target && typeof _nodeCanAddInputPorts === 'function' && _nodeCanAddInputPorts(target)) {
          _connectPorts(drag.nodeId, drag.portId, targetId, '');
        }
      } else {
        const point = _clientToGraphLocal(event.clientX, event.clientY);
        _createBranchNodeFromOutput(drag.nodeId, drag.portId, drag.portMeta, point.x, point.y);
      }
    }
    _clearLinkDragHover();
    _clearLinkDragTypeHighlight();
    graphView.linkDrag = null;
    graphView.pointerId = null;
    graphView.panning = false;
    graphView.moved = false;
    graphCanvas?.classList.remove('linking');
    _redrawEdges();
    if (typeof window.flushGraphStateServerSave === 'function') window.flushGraphStateServerSave();
    return;
  }
  if (graphView.resizeNodeId) {
    const node = _findGraphNode(graphView.resizeNodeId);
    if (node && graphView.moved) {
      _pushGraphUndo(false, { layout: true });
      // 卡片变宽可能撑出组框：先把所属组框贴合成员，否则下面 _sync 会把这张卡踢出组
      const group = (graphView.groups || []).find(g => (g.nodeIds || []).includes(node.id));
      if (group) _fitGroupToMembers(group);
      // 钉住的节点存盘读 fixedX/fixedY（不是 x/y）：改尺寸挪了中心就顺手同步，否则下次重载失忆
      if (node.pinned) { node.fixedX = node.x; node.fixedY = node.y; }
      // 实体落座（2026-11-24）：改尺寸推开过的卡弹性回位——路让开了（卡缩回去了）就弹回
      // 原位（与列宽「变窄回移」同一口径），还压着的就近让位。原位表跨手势有效：先拉大
      // 松手、过会儿再拉小，邻居照样回得来。得赶在包含同步前面：被推到组框外的成员
      // 先回到框里，才不会被当成「拖出组框」踢掉。
      if (typeof _resolveGraphNodeOverlaps === 'function') {
        const pushedIds = _resolveGraphNodeOverlaps({ prior: [node.id], grown: [node.id], restore: _graphPushedHome });
        if (pushedIds.length) {
          if (typeof _updateNodeTransforms === 'function') _updateNodeTransforms(pushedIds);
          if (typeof _redrawEdges === 'function') _redrawEdges();
        }
      }
      _syncGroupMembersByContainment();
      // 收尾再落一次整排：变宽右移、变窄回移、最宽节点换人也回收列宽。
      if (typeof _realignGraphColumns === 'function') _realignGraphColumns({ force: true });
      _savePositions();
      if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    }
    graphView.resizeNodeId = null;
    graphView.pointerId = null;
    graphView.panning = false;
    graphView.moved = false;
    graphCanvas?.classList.remove('panning');
    return;
  }
  if (graphView.resizeGroupId) {
    const group = _graphGroupById(graphView.resizeGroupId);
    if (group && graphView.moved) {
      _pushGraphUndo(false, { layout: true });
      _syncGroupMembersByContainment();
      const state = _graphState();
      state.groups = graphView.groups.map(item => ({ ...item }));
      _saveGraphState(state, { layout: true }); // T219：组框拉伸收尾＝布局写
    }
    graphView.resizeGroupId = null;
    graphView.resizeGroupStartX = 0;
    graphView.resizeGroupStartY = 0;
    graphView.resizeGroupStartW = 0;
    graphView.resizeGroupStartH = 0;
    graphView.resizeGroupStartClientX = 0;
    graphView.resizeGroupStartClientY = 0;
    graphView.pointerId = null;
    graphView.panning = false;
    graphView.moved = false;
    graphCanvas?.classList.remove('panning');
    return;
  }
  if (graphView.dragGroupId) {
    const group = _graphGroupById(graphView.dragGroupId);
    if (group && graphView.moved) {
      _pushGraphUndo(false, { layout: true });
      const movedIds = Object.keys(graphView.dragGroupNodeStartPositions || {});
      // 亲手拖过的卡，落点就是它的新位置：改尺寸推开时记的「原位」作废
      if (typeof _forgetGraphNodeHome === 'function') _forgetGraphNodeHome(movedIds);
      // 归属提交：整组按各自落点中心落进既有列框，框外/缝里＝自由；Alt＝全部自由。
      let groupCommitted = null;
      if (typeof _commitGraphNodeOwnership === 'function') {
        groupCommitted = _commitGraphNodeOwnership(movedIds.map(_findGraphNode).filter(Boolean),
          { mode: 'multi', forceFree: !!graphView.altFree });
      }
      // 成员回列心（自由节点原地不动），组框随后贴合成员再按包含关系减成员，
      // 否则整列重算挪动成员后旧框不再包含它们，会整批掉组。
      if (typeof _realignGraphColumns === 'function') _realignGraphColumns({ force: true });
      // 整组落进列框后同样要纵向落座（2026-11-21 补，与多选同口径）。
      const groupTouched = groupCommitted && typeof _settleAssignedNodesIntoColumns === 'function'
        ? _settleAssignedNodesIntoColumns(groupCommitted) : [];
      // 实体落座（2026-11-24）：落进列框的组员先落座、压到的卡让位；落在框外成了自由卡
      // ＝最后落座、自己滑到最近空位（与多选同口径）。
      const groupPushed = groupCommitted && typeof _resolveGraphNodeOverlaps === 'function'
        ? _resolveGraphNodeOverlaps({
          prior: groupCommitted.assigned.map(item => item.id).concat(groupTouched),
          last: groupCommitted.freed,
          noRefitFor: movedIds,
        }) : [];
      const groupDirty = groupTouched.concat(groupPushed.filter(id => groupTouched.indexOf(id) < 0));
      if (groupTouched.length && typeof _fitAllGroupsToMembers === 'function') _fitAllGroupsToMembers();
      if (groupDirty.length) {
        if (typeof _updateNodeTransforms === 'function') _updateNodeTransforms(groupDirty);
        if (typeof _redrawEdges === 'function') _redrawEdges();
      }
      _fitDraggedGroups(movedIds);
      _syncGroupMembersByContainment();
      const state = _graphState();
      state.groups = graphView.groups.map(item => ({ ...item }));
      state.positions = state.positions || {};
      state.pinned = state.pinned || {};
      for (const id of movedIds) {
        const node = _findGraphNode(id);
        if (!node) continue;
        node.pinned = true;
        node.fixedX = node.x;
        node.fixedY = node.y;
        state.positions[id] = { x: node.x, y: node.y };
        state.pinned[id] = true;
      }
      _saveGraphState(state, { layout: true }); // T219：整组/多选拖拽收尾钉位＝布局写（成员归属变化由 _sync 的内层存盘诚实置脏）
      _syncGroupMembersByContainment();
      _savePositions();
      if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    }
    graphInner?.querySelectorAll('.graph-group.dragging').forEach(el => el.classList.remove('dragging'));
    graphView.dragGroupId = null;
    graphView.dragGroupStartX = 0;
    graphView.dragGroupStartY = 0;
    graphView.dragGroupNodeStartPositions = {};
    graphView.altFree = false;
    graphView.pointerId = null;
    graphView.panning = false;
    graphView.moved = false;
    graphCanvas?.classList.remove('panning');
    return;
  }
  if (graphView.boxSelect) {
    const rect = _getSelectionRect();
    if (rect && graphView.moved) {
      _setGraphSelection(_nodesInSelectionRect(rect), !!graphView.boxSelect.additive);
    } else if (!graphView.moved) {
      _clearGraphSelection();
    }
    graphView.boxSelect = null;
    _removeSelectionBox();
    graphView.pointerId = null;
    graphView.panning = false;
    graphView.moved = false;
    graphCanvas?.classList.remove('box-selecting', 'panning');
    return;
  }
  if (graphView.dragNodeId) {
    const node = _findGraphNode(graphView.dragNodeId);
    if (node && graphView.moved) {
      if (!graphView.dragWasSelected) {
        if (graphView.dragModifier) {
          graphView.selectedNodeIds.add(node.id);
        } else {
          graphView.selectedNodeIds = new Set([node.id]);
        }
        _syncGraphSelectionClasses();
      }
      _pushGraphUndo(false, { layout: true });
      const state = _graphState();
      const draggedIds = Object.keys(graphView.dragStartPositions || {});
      // 亲手拖过的卡，落点就是它的新位置：改尺寸推开时记的「原位」作废
      if (typeof _forgetGraphNodeHome === 'function') _forgetGraphNodeHome(draggedIds);
      // 归属提交（2026-11-20 用户拍板）：Alt 松手＝全部自由、保留坐标；单卡走
      // 框内/缝里/两端判定（可插列/建列）；多选只认既有列框，框外一律自由。
      if (typeof _commitGraphNodeOwnership === 'function') {
        const committed = _commitGraphNodeOwnership(
          draggedIds.map(_findGraphNode).filter(Boolean),
          { mode: draggedIds.length === 1 ? 'single' : 'multi', forceFree: !!graphView.altFree });
        if (committed.assigned.length) {
          if (draggedIds.length === 1) {
            // 单卡落座：先把全排列到新几何（同列邻居落座时才在真正的列心上；
            // 最宽节点换人后列宽/列距由这里一并回收）。
            const assigned = committed.assigned[0];
            const targetMap = _graphLayerIndexMap(
              graphView.nodes.filter(n => n.kind !== 'draft'), graphView.edges || [], _graphLayerOverrides());
            const col = _graphColumns({ layerMap: targetMap }).find(c => c.layer === assigned.layer);
            if (col) node.x = col.cx;
            node.y = Math.round(node.y / GRAPH_LAYER_ROW_STEP) * GRAPH_LAYER_ROW_STEP;
            _realignGraphColumns({ layerMap: targetMap, force: true });
            // 落座与否都得把松手坐标刷进 DOM：列心吸附/行槽取整只发生在模型上，
            // settle 返回 false（落点行没邻居，最常见情形）时曾整段跳过刷新——
            // 卡片和连线停在拖放原点，存档却已是列心坐标，下次重渲卡片「自己跳位」。
            // 满列插入会让位下移同列邻居（settle 返回其 id 表），一并刷 transform。
            const settledIds = _settleNodeIntoLayer(node, assigned.layer, targetMap);
            // 实体落座（2026-11-24）：刚落进列的卡与被它挤下去的同列卡先落座（原地不动），
            // 压到的自由卡让位。被拖的卡不在让位名单里——它亲手落的位置就是结果。
            const pushedIds = typeof _resolveGraphNodeOverlaps === 'function'
              ? _resolveGraphNodeOverlaps({ prior: settledIds ? [node.id].concat(settledIds) : [node.id] }) : [];
            if (pushedIds.length) _updateNodeTransforms([node.id].concat(settledIds || [], pushedIds));
            else _updateNodeTransforms(settledIds ? [node.id].concat(settledIds) : [node.id]);
            _redrawEdges();
            if (settledIds && typeof _fitAllGroupsToMembers === 'function') _fitAllGroupsToMembers();
          } else {
            // 多选/整组：成员各自落回所在列心；自由节点留在落点。随后逐颗纵向落座
            // （2026-11-21 补）：x 吸列心后 y 还是松手原值，会与同列已有卡完全重叠
            // （实测三卡叠成一摞、下面的整张看不见）。
            _realignGraphColumns({ force: true });
            const touched = typeof _settleAssignedNodesIntoColumns === 'function'
              ? _settleAssignedNodesIntoColumns(committed) : [];
            // 实体落座（2026-11-24）：落进列的卡与让位的同列卡先落座；这次落成自由卡的
            // 那部分最后落座、自己滑到最近空位（noRefitFor：亲手拖出组的卡照旧掉组）。
            const pushedIds = typeof _resolveGraphNodeOverlaps === 'function'
              ? _resolveGraphNodeOverlaps({
                prior: committed.assigned.map(item => item.id).concat(touched),
                last: committed.freed,
                noRefitFor: draggedIds,
              }) : [];
            const dirty = touched.concat(pushedIds.filter(id => touched.indexOf(id) < 0));
            if (touched.length && typeof _fitAllGroupsToMembers === 'function') _fitAllGroupsToMembers();
            if (dirty.length) {
              if (typeof _updateNodeTransforms === 'function') _updateNodeTransforms(dirty);
              if (typeof _redrawEdges === 'function') _redrawEdges();
            }
          }
        } else if (committed.freed.length) {
          // 全部自由：其他列成员可能因列宽回收而回移，自由节点原地不动。
          _realignGraphColumns({ force: true });
          // 实体落座（2026-11-24）：落成自由的卡最后落座——压到谁就自己滑到最近空位，
          // 原地已有的卡一格不动（实体不能互相穿进去）。
          const pushedIds = typeof _resolveGraphNodeOverlaps === 'function'
            ? _resolveGraphNodeOverlaps({ last: draggedIds, noRefitFor: draggedIds }) : [];
          if (pushedIds.length) {
            _updateNodeTransforms(pushedIds);
            _redrawEdges();
          }
        }
      }
      // 只贴「成员全在拖动集合里」的组框，再按包含关系减成员，避免整列重算后成员掉组。
      _fitDraggedGroups(draggedIds);
      state.positions = state.positions || {};
      state.pinned = state.pinned || {};
      for (const id of draggedIds) {
        const n = _findGraphNode(id);
        if (!n) continue;
        n.pinned = true;
        n.fixedX = n.x;
        n.fixedY = n.y;
        state.positions[id] = { x: n.x, y: n.y };
        state.pinned[id] = true;
      }
      _saveGraphState(state, { layout: true }); // T219：整组/多选拖拽收尾钉位＝布局写（成员归属变化由 _sync 的内层存盘诚实置脏）
      _syncGroupMembersByContainment();
      _savePositions();
      if (typeof _scheduleGraphLayerBands === 'function') _scheduleGraphLayerBands();
    }
    let droppedIntoGroup = false;
    const dropGroupEl = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('.graph-group')
      : null;
    if (dropGroupEl && !event.target.closest('.graph-group input, .graph-group button')) {
      droppedIntoGroup = _addNodeIdsToGroup(dropGroupEl.dataset.groupId, Object.keys(graphView.dragStartPositions || {}));
    }
    if (!droppedIntoGroup) {
      // 组框画在节点 DOM 之下，落在组框内的节点身上时 event.target 是那颗节点而不是组框，
      // 上面那条 closest('.graph-group') 抓不到。按落点节点是否完整落进组框矩形补一次
      // 显式加入——只认拖拽松手这一下，不按包含关系自动改成员（见 _syncGroupMembersByContainment）。
      const draggedIds = Object.keys(graphView.dragStartPositions || {});
      const hitGroup = (graphView.groups || []).find(group => draggedIds.some(id => {
        const node = _findGraphNode(id);
        return !!node && _isNodeFullyInsideGroup(node, group);
      }));
      if (hitGroup) droppedIntoGroup = _addNodeIdsToGroup(hitGroup.id, draggedIds);
    }
    graphInner?.querySelectorAll('.graph-node.dragging').forEach(el => el.classList.remove('dragging'));
    if (typeof _highlightGraphColumnTarget === 'function') _highlightGraphColumnTarget(null);
    else _highlightGraphLayer(null);
    graphView.dragTargetLayer = null;
    graphView.dragColumnTarget = null;
    graphView.altFree = false;
    graphView.dragNodeId = null;
    graphView.dragStartPositions = {};
    graphView.dragWasSelected = false;
    graphView.dragModifier = false;
    graphView.panning = false;
    graphView.pointerId = null;
    graphView.moved = false;
    graphCanvas?.classList.remove('panning');
    if (droppedIntoGroup) renderGraphCanvas();
    return;
  }
  // 纯平移的收尾（其余拖拽分支各自保存）：move 期间不再逐帧写存储，
  // 在这里补一次统一保存
  if (graphView.panning && graphView.moved) {
    _saveGraphState(_graphState(), { layout: true }); // T219：平移只写 pan
  }
  graphView.panning = false;
  graphView.pointerId = null;
  graphView.moved = false;
  graphCanvas?.classList.remove('panning');
}

// ===== T362：删除范围真值（确认文案与计数按「真正会消失的节点」报）=====
// 消息派生节点是整条回答消息的切片：删一颗＝删整条消息＝同簇并列模块连坐，再沿
// parentId 级联删光该卡下的下游拓展。这里把「将删的消息集合」与「将消失的画布节点」
// 算成真值，确认文案如实报全，不再拿去重消息数冒充节点数、也不再让未选中者静默陪葬。
function _deletionScopeForTimestamps(timestamps) {
  const messages = _getChatHistory();
  const removed = new Set(Array.from(timestamps || []).map(String).filter(Boolean));
  // 与 _performDeleteMessages 同口径之一：user 消息连带其后连续 assistant 消息
  for (const target of Array.from(removed)) {
    const idx = messages.findIndex(m => String(m.timestamp || '') === target);
    if (idx >= 0 && messages[idx].role === 'user') {
      for (let i = idx + 1; i < messages.length; i++) {
        if (messages[i].role === 'assistant') removed.add(String(messages[i].timestamp || ''));
        else break;
      }
    }
  }
  // 与 _performDeleteMessages 同口径之二：沿 parentId 传递级联（循环到不动点）
  let changed = true;
  while (changed) {
    changed = false;
    for (const msg of messages) {
      const ts = String(msg.timestamp || '');
      if (removed.has(ts)) continue;
      if (removed.has(String(msg.parentId || ''))) {
        removed.add(ts);
        changed = true;
      }
    }
  }
  const nodes = (graphView.nodes || []).filter(n => n.messageIndex >= 0
    && messages[n.messageIndex]
    && removed.has(String(messages[n.messageIndex].timestamp || '')));
  return { messages: removed, nodes: nodes };
}

// 单颗节点删除（节点头上的删除钮 / 右键菜单）：自定义节点逐颗删；消息派生节点按
// 整条消息删，但把同簇与级联的真实颗数写进确认文案（T362）。
function _deleteSingleGraphNode(node) {
  if (!node) return;
  if (node.messageIndex < 0) {
    if (node.kind === 'blank') { deleteBlankNode(node.id, true); return; }
    if (node.kind === 'draft') { removeDraftNode(node.id); return; }
    if (GRAPH_CUSTOM_NODE_KINDS.includes(node.kind)) { deleteCustomNode(node.id, true); return; }
    return;
  }
  const message = _getChatHistory()[node.messageIndex];
  if (!message) return;
  const scope = _deletionScopeForTimestamps([String(message.timestamp || '')]);
  const others = scope.nodes.filter(n => String(n.id) !== String(node.id)).length;
  const text = others > 0
    ? '确定删除这个节点吗？它属于同一轮回答的 ' + scope.nodes.length + ' 颗并列节点，'
      + '删除会连同未点名的另外 ' + others + ' 颗一起移除（消息簇按整条回答删除，不能只删其中一颗）。'
    : '确定删除这个节点及其子分支吗？';
  if (!confirm(text)) return;
  _pushGraphUndo(true);
  if (typeof window.deleteGraphMessageByTimestamp === 'function') {
    window.deleteGraphMessageByTimestamp(message.timestamp);
  }
}

async function _deleteSelectedGraphNodes(ids) {
  const selected = Array.from(ids || []);
  const drafts = [];
  const blanks = [];
  const customs = [];
  const messageNodes = [];
  for (const id of selected) {
    const node = _findGraphNode(id);
    if (!node) continue;
    if (node.kind === 'blank') {
      blanks.push(id);
      continue;
    }
    if (node.kind === 'draft') {
      drafts.push(id);
      continue;
    }
    if (node.messageIndex < 0 && GRAPH_CUSTOM_NODE_KINDS.includes(node.kind)) {
      customs.push(id);
      continue;
    }
    messageNodes.push(node);
  }
  const selectedTs = new Set();
  for (const node of messageNodes) {
    const message = _getChatHistory()[node.messageIndex];
    if (message) selectedTs.add(String(message.timestamp || ''));
  }
  if (!selectedTs.size) {
    // 纯自定义/草稿/空白：逐颗删除（工作流链路的终态语义），不弹确认
    _pushGraphUndo();
    drafts.forEach(id => removeDraftNode(id));
    blanks.forEach(id => deleteBlankNode(id, false));
    customs.forEach(id => deleteCustomNode(id, false));
    graphView.selectedNodeIds = new Set();
    _syncGraphSelectionClasses();
    return;
  }
  const scope = _deletionScopeForTimestamps(selectedTs);
  const selectedIds = new Set(selected.map(String));
  const unselectedCluster = scope.nodes.filter(n => !selectedIds.has(String(n.id))).length;
  const totalNodes = scope.nodes.length + drafts.length + blanks.length + customs.length;
  // T362：计数按真实将删节点数报（旧文案按去重消息数报：同簇选 3 颗报「1 个节点」），
  // 同簇未点名的并列模块与级联下游如实写出来，不再静默陪葬
  let confirmText;
  if (unselectedCluster > 0) {
    confirmText = '确定删除吗？选中的 ' + messageNodes.length + ' 颗节点属于 ' + selectedTs.size
      + ' 轮回答，删除会连同该消息簇里未点名的 ' + unselectedCluster
      + ' 颗并列/下游节点一起移除（共 ' + totalNodes + ' 个节点）。';
  } else {
    confirmText = '确定删除选中的 ' + totalNodes + ' 个节点及其子分支吗？';
  }
  if (!confirm(confirmText)) return;
  _pushGraphUndo(true);
  drafts.forEach(id => removeDraftNode(id));
  blanks.forEach(id => deleteBlankNode(id, false));
  customs.forEach(id => deleteCustomNode(id, false));
  if (typeof window.deleteGraphMessagesByTimestamps === 'function') {
    await window.deleteGraphMessagesByTimestamps(Array.from(selectedTs));
  } else if (typeof window.deleteGraphMessageByTimestamp === 'function') {
    for (const ts of selectedTs) await window.deleteGraphMessageByTimestamp(ts);
  }
}

function quickConnectToHub(hubId) {
  const hub = _findGraphNode(hubId);
  if (!hub || hub.kind !== 'hub') return;
  const selectedIds = Array.from(graphView.selectedNodeIds || []);
  if (!selectedIds.length) {
    if (typeof showToast === 'function') showToast('请先选中要接入的节点');
    return;
  }

  const messages = _getChatHistory();
  const state = _graphState();
  const existingExtraPorts = (state.inputPortCounts && state.inputPortCounts[hubId]) || 0;
  const usedHubPorts = new Set(
    (state.connections || [])
      .filter(c => c.to === hubId)
      .map(c => String(c.toPort || 'in-0'))
  );
  let totalHubPorts = 1 + existingExtraPorts;
  const newConnections = [];

  for (const id of selectedIds) {
    const source = _findGraphNode(id);
    if (!source || source.kind === 'hub' || source.kind === 'draft') continue;
    const outputCount = _nodeOutputCount(source, messages, state);
    for (let i = 0; i < outputCount; i++) {
      const fromPort = 'out-' + i;
      const alreadyConnected = (state.connections || []).some(c =>
        c.from === id
        && (c.fromPort || 'out-0') === fromPort
        && c.to === hubId
      );
      if (alreadyConnected) continue;
      newConnections.push({
        from: id,
        fromPort,
        to: hubId,
        toPort: '',
        type: 'custom',
        custom: true,
      });
    }
  }

  if (!newConnections.length) {
    const hasOutput = selectedIds.some(id => {
      const source = _findGraphNode(id);
      return source && _nodeOutputCount(source, messages, state) > 0;
    });
    if (typeof showToast === 'function') {
      showToast(hasOutput ? '选中的输出已全部接入' : '选中的节点没有可连接的输出端口');
    }
    return;
  }

  for (const connection of newConnections) {
    let portIndex = 0;
    while (usedHubPorts.has('in-' + portIndex)) portIndex++;
    if (portIndex >= totalHubPorts) totalHubPorts = portIndex + 1;
    connection.toPort = 'in-' + portIndex;
    usedHubPorts.add('in-' + portIndex);
  }

  _pushGraphUndo();
  state.connections = state.connections || [];
  state.connections.push(...newConnections);
  state.inputPortCounts = state.inputPortCounts || {};
  state.inputPortCounts[hubId] = Math.max(existingExtraPorts, totalHubPorts - 1);
  _saveGraphState(state);
  renderGraphCanvas();
  if (typeof showToast === 'function') showToast('已接入 ' + newConnections.length + ' 个输出，并按需补齐输入端口');
}

