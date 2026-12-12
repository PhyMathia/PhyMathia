// 节点配方 P0–P3（开头两条：harness 快照基建回归＋配方注册表）
// T66（2026-10-08）拆分自 frontend_smoke.mjs 原 122–688 行，用例体逐字保留。
// 执行顺序由 ../frontend_smoke.mjs 的调用序列决定；本文件只追加同域用例，
// 改共享 localStorage 键且会 await 的用例须放 serial-*.mjs（串行边界契约，见 AGENTS.md）。
import { check, drain, addFailed, code, sandbox, vm, fs, loose, localStorage, storageData, readContinentSrc, M2_TOPIC_KEY, M2_SESSION, m2SeedQuizStats, m2WrongQuestion } from './_runner.mjs';

export function run() {
check('buildHarnessSnapshot 可调用且回结构（回归：rawCount 未定义事故）', () => {
  // 注入两个画布节点，其中一个标记软删除
  sandbox.window.getGraphState = () => ({ harnessDeleted: { B: true } });
  sandbox.window.getCurrentSessionId = () => 'sess_test';
  sandbox.window.getSessionById = (id) => ({ id, title: '画布' + id });
  // 解耦后快照读「绑定画布」状态：注入一个绑到 sess_test 的当前 Φ 会话
  vm.runInContext('phiSessions = { phi_t: { id: "phi_t", title: "t", boundSid: "sess_test", createdAt: 1, updatedAt: 1 } }; currentPhiId = "phi_t";', sandbox);
  sandbox.window.getGraphViewNodes = () => [
    { id: 'A', kind: 'human_note', label: '导数', content: '瞬时变化率' },
    { id: 'B', kind: 'module', label: '物理视角', moduleKey: 'physics' },
  ];
  sandbox.window.getGraphViewEdges = () => [];
  sandbox.window.getSelectedGraphNodeIds = () => [];
  const snap = sandbox.buildHarnessSnapshot(false, [], null);
  if (!snap || !Array.isArray(snap.nodes)) throw new Error('快照结构错误');
  if (snap.nodes.length !== 1) throw new Error('应过滤掉软删除的 B，剩 1 个节点，实际 ' + snap.nodes.length);
  if (typeof snap.snapshot_meta.deleted_filtered !== 'number') throw new Error('meta.deleted_filtered 缺失');
  if (snap.snapshot_meta.deleted_filtered !== 1) throw new Error('deleted_filtered 应为 1');
  return true;
});

check('节点配方注册表（P0）：19 条官方配方派生 16 入口与 kind 白名单（含 relation/hub/junction/direct）', () => {
  const recipes = sandbox.window.BUILTIN_RECIPES;
  if (!Array.isArray(recipes) || recipes.length !== 19) throw new Error('官方配方应为 19 条（16 入口 + relation/ai_eval/hub），实际 ' + (recipes && recipes.length));
  const options = sandbox.window.deriveManualNodeOptions();
  if (options.length !== 16) throw new Error('添加面板入口应 16 个（2026-10-24 直接回答新增后），实际 ' + options.length);
  if (options.some(o => !o.label || !o.color || !o.group)) throw new Error('入口字段不完整');
  // T75：relation 进 kind 白名单（旧会话 relation 节点保存不再被静默抹掉），但仍无手动入口
  const kinds = sandbox.window.deriveGraphCustomNodeKinds();
  if (!Array.isArray(kinds) || !kinds.includes('relation')) throw new Error('kind 白名单缺 relation（T75 回归）');
  // 267：hub 创建口径 2026-10-10 退役——kind 白名单保留（存量图存续），但无手动入口
  if (!kinds.includes('hub')) throw new Error('kind 白名单缺 hub（267 存续回归）');
  // 2026-10-11：junction 走线锚点——面板可见（结构组手动建）、kind 白名单在册
  // （存量图/viewer 存续），Φ 不建（后端 REMOVED_CREATE_KINDS 对拍见 pytest）
  if (!kinds.includes('junction')) throw new Error('kind 白名单缺 junction（2026-10-11 走线锚点）');
  if (!options.some(o => o.key === 'junction')) throw new Error('junction 应进添加面板（结构组）');
  // 2026-10-24 直接回答：问题节点第三口派生＋面板 AI 组入口；kind 进白名单（存续），Φ 不建
  if (!kinds.includes('direct')) throw new Error('kind 白名单缺 direct（2026-10-24 直接回答）');
  if (!options.some(o => o.key === 'direct' && o.kind === 'direct' && o.label === '直接回答' && o.group === 'ai')) {
    throw new Error('direct 应进添加面板 AI 组且标签为「直接回答」');
  }
  if (options.some(o => o.key === 'relation' || o.key === 'ai_eval' || o.key === 'hub')) throw new Error('hidden 类型不得进添加面板');
  return true;
});

// ===== 节点配方 P1：校验器 / 全链（创建→渲染槽→提示词槽→持久化）=====
// 共享 phymathia_node_recipes 键但全程同步（无 await），不与在途异步用例互踩，
// 不需要进文件末尾的串行边界段（该段是给改共享键且会 await 的用例的）。

function _smokeValidRecipe() {
  return {
    id: 'recipe-smoke-1',
    name: '错题复盘',
    desc: '考后复盘：考点 / 易错点 / 口诀',
    base: { kind: 'module' },
    appearance: { palette: 'amber', shape: 'is-round' },
    generate: {
      prompt: '针对当前问题输出考后复盘，分三段：考点回顾 / 易错点 / 记忆口诀。',
      strict_output: '只输出三段，每段以「### 」标题开头。',
      followup_prompt: '',
      context_channel: 'workflow_context',
    },
    ports: { static: [
      { label: '追问', drag_form: 'draft' },
      { label: '再测一道', drag_form: 'user' },
    ] },
    content_kind: 'markdown',
  };
}

check('配方校验器（P1）：色板令牌 / 提示词预算 / 出口上限 / 名称查重 / 字段白名单', () => {
  const validate = sandbox.window.validateRecipe;
  const normalize = sandbox.window.normalizeRecipeInput;
  if (typeof validate !== 'function' || typeof normalize !== 'function') throw new Error('校验器未挂 window');
  // 色板全部是 var(--ink-*) 令牌引用，JS 侧零 hex（T8 红线）
  const palette = sandbox.window.RECIPE_PALETTE;
  if (!Array.isArray(palette) || palette.length < 5) throw new Error('色板至少 5 项');
  if (palette.some(entry => !/^var\(--ink-[a-z-]+\)$/.test(entry.color))) throw new Error('色板颜色必须是 var(--ink-*) 令牌引用');
  // 合法样本过
  const ok = validate(_smokeValidRecipe(), []);
  if (!ok.ok) throw new Error('合法样本被拒：' + ok.errors.join('；'));
  // 四类拒绝
  const bad = validate({ ..._smokeValidRecipe(), appearance: { palette: 'hotpink' } }, []);
  if (bad.ok || !bad.errors.some(e => e.includes('色板'))) throw new Error('非法色板未拦截');
  const noPrompt = validate({ ..._smokeValidRecipe(), generate: { prompt: '' } }, []);
  if (noPrompt.ok || !noPrompt.errors.some(e => e.includes('主提示词'))) throw new Error('AI 底座缺主提示词未拦截');
  const tooMany = validate({ ..._smokeValidRecipe(), ports: { static: Array.from({ length: 9 }, (_, i) => ({ label: '口' + i, drag_form: 'draft' })) } }, []);
  if (tooMany.ok || !tooMany.errors.some(e => e.includes('出口最多'))) throw new Error('出口超上限未拦截');
  const dup = validate(_smokeValidRecipe(), [{ ..._smokeValidRecipe(), id: 'recipe-other' }]);
  if (dup.ok || !dup.errors.some(e => e.includes('同名配方'))) throw new Error('重名未拦截');
  // 字段白名单：未知字段剥除 + aggregation 按底座推导
  const normalized = normalize({ ..._smokeValidRecipe(), evil: 'drop me' });
  if (!normalized || normalized.evil !== undefined) throw new Error('未知字段未被剥除');
  if (normalized.aggregation !== 'ancestors') throw new Error('module 底座应推导 ancestors');
  if (normalize({ ..._smokeValidRecipe(), base: { kind: 'human_note' } }).aggregation !== 'none') throw new Error('human_note 底座应推导 none');
  if (normalize({ ..._smokeValidRecipe(), base: { kind: 'note' } }).aggregation !== 'none') throw new Error('note 底座应推导 none');
  // 形状不是配方参数（2026-10-09 用户拍板）：输入里的 shape 一律忽略，按底座推导——
  // 此前 Φ 能写、却只在「添加节点」面板圆点生效，节点卡不生效（设了不生效）。
  if (normalize({ ..._smokeValidRecipe(), appearance: { palette: 'amber', shape: 'is-diamond' } }).appearance.shape !== 'is-round') {
    throw new Error('模块底座形状应按底座推导 is-round，输入 shape 不得生效');
  }
  if (normalize({ ..._smokeValidRecipe(), base: { kind: 'note' }, appearance: { palette: 'amber', shape: 'is-ring' } }).appearance.shape !== 'is-square') {
    throw new Error('手填底座形状应按底座推导 is-square，输入 shape 不得生效');
  }
  return true;
});

check('配方自由色（2026-09-30 D-R8 放宽）：归一化 / 优先级 / 色值往返 / 非法色拦截', () => {
  const normalizeColor = sandbox.window.normalizeRecipeColor;
  const appearanceColor = sandbox.window.recipeAppearanceColor;
  const hsvToRgb = sandbox.window._recipeHsvToRgb;
  const rgbToHsv = sandbox.window._recipeRgbToHsv;
  const rgbToHex = sandbox.window._recipeRgbToHex;
  const validate = sandbox.window.validateRecipe;
  const normalize = sandbox.window.normalizeRecipeInput;
  for (const [name, fn] of Object.entries({ normalizeColor, appearanceColor, hsvToRgb, rgbToHsv, rgbToHex })) {
    if (typeof fn !== 'function') throw new Error(name + ' 未挂 window');
  }
  // 1. 归一化：短写补齐、大小写压平；非 hex 一律空串（收窄成 hex 形状是注入防线）
  if (normalizeColor('#3aF') !== '#33aaff') throw new Error('短写 hex 未补齐：' + normalizeColor('#3aF'));
  if (normalizeColor('  #D9B45C ') !== '#d9b45c') throw new Error('hex 未 trim/压小写');
  for (const junk of ['red', '#12345', 'url(x)', 'red; background: url(x)', '', null, undefined, 123]) {
    if (normalizeColor(junk) !== '') throw new Error('非法色未被拒：' + JSON.stringify(junk));
  }
  // 2. 优先级：自由色压过色板令牌，且带主题锚点（切主题即换色，不靠重绘画布）
  const custom = appearanceColor({ palette: 'teal', color: '#123456' });
  if (!custom.includes('#123456') || !custom.includes('var(--recipe-ink-anchor)')) {
    throw new Error('自由色未走主题自适应：' + custom);
  }
  if (appearanceColor({ palette: 'teal' }) !== 'var(--ink-teal)') throw new Error('无自由色时应回色板令牌');
  if (appearanceColor({ palette: 'hotpink' }) !== 'var(--accent)') throw new Error('非法色板应回中性色');
  // 3. 往返自洽：hex → hsv → hex 对预设色与边界值都不漂（取色器最怕悄悄偏色）
  const roundTrip = hex => {
    const parts = normalizeColor(hex).slice(1).match(/../g).map(part => parseInt(part, 16));
    const hsv = rgbToHsv(parts[0], parts[1], parts[2]);
    const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
    return rgbToHex(rgb.r, rgb.g, rgb.b);
  };
  for (const hex of ['#d9b45c', '#85a9e8', '#e08a9f', '#74bfa8', '#b599e0',
                     '#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#010203']) {
    if (roundTrip(hex) !== hex) throw new Error('色值往返漂移：' + hex + ' → ' + roundTrip(hex));
  }
  // 4. 校验器：合法自由色放行，注入串当场拦下
  const okColor = validate({ ..._smokeValidRecipe(), appearance: { palette: 'teal', color: '#3aa', shape: 'is-round' } }, []);
  if (!okColor.ok) throw new Error('合法自由色被拒：' + okColor.errors.join('；'));
  for (const junk of ['chartreuse', '#12345', 'red; background: url(x)']) {
    const badColor = validate({ ..._smokeValidRecipe(), appearance: { palette: 'teal', color: junk, shape: 'is-round' } }, []);
    if (badColor.ok || !badColor.errors.some(e => e.includes('自定义颜色'))) throw new Error('非法自由色未拦截：' + junk);
  }
  // 5. 落库形态：调过才带 color，没调整段缺省（旧配方字节不变）
  const tuned = normalize({ ..._smokeValidRecipe(), appearance: { palette: 'teal', color: '#3aF', shape: 'is-round' } });
  if (tuned.appearance.color !== '#33aaff' || tuned.appearance.palette !== 'teal') throw new Error('自由色落库形态不对：' + JSON.stringify(tuned.appearance));
  if ('color' in normalize(_smokeValidRecipe()).appearance) throw new Error('未调色时不该写 color 键');
  return true;
});

check('取色器 UI 契约：表单有自定义档、取色器画布与三套数值都在、主题锚点有定义', () => {
  const editSrc = fs.readFileSync('src/static/js/graph-recipe-edit.js', 'utf8');
  // 表单：7 个预设之外多一个「自定义」档，点了开取色器
  if (!/id="recipeColorChipBtn"/.test(editSrc)) throw new Error('色板行缺自定义档按钮');
  if (!/onclick="openRecipeColorPicker\(\)"/.test(editSrc)) throw new Error('自定义档没接开取色器');
  // 取色器本体：饱和度方块 + 色相条 + 新旧对比 + 三套数值
  for (const [what, re] of [
    ['饱和度方块', /id="recipeColorSv"/],
    ['色相条', /id="recipeColorHue"/],
    ['新的预览', /id="recipeColorNew"/],
    ['当前预览', /id="recipeColorOld"/],
    ['色号输入', /id="recipeColorHex"/],
    ['H 档', /id="recipeColorH"/],
    ['RGB 三档', /id="recipeColorR"[\s\S]*id="recipeColorG"[\s\S]*id="recipeColorB2"/],
    ['回预设色入口', /recipeColorResetPreset/],
  ]) {
    if (!re.test(editSrc)) throw new Error('取色器缺' + what);
  }
  // 收尾动作：确定只写编辑器状态（不直接落库，取消不留痕）
  if (!/function recipeColorConfirm\(\)[\s\S]{0,400}recipeColorCustom = _recipeRgbToHex/.test(editSrc)) {
    throw new Error('「用这个颜色」没写编辑器状态');
  }
  // 预设选中态只许在 7 个 data-palette 按钮上切：自定义档也是 .recipe-palette-swatch，
  // 混进去会被 recipeColorConfirm 的「清空预设选中」顺手抹掉自己的高亮
  if (!/\.recipe-palette-swatch\[data-palette\]/.test(editSrc)) throw new Error('预设选中态没限定在 data-palette 按钮上');
  // 主题锚点必须在 CSS 两个主题里都有值，否则 color-mix 整条作废
  const css = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
  if (!/:root\s*\{[^}]*--recipe-ink-anchor:\s*#ffffff/s.test(css)) throw new Error('缺深色主题锚点');
  if (!/\[data-theme="light"\]\s*\{[^}]*--recipe-ink-anchor:\s*#000000/s.test(css)) throw new Error('缺浅色主题锚点');
  return true;
});

check('配方全链（P1）：保存→创建节点→渲染槽（外观/出口/拖出目标）→提示词槽→快照内嵌', () => {
  // 沙箱口径：函数声明挂在 vm 全局（sandbox.*）而非宽松代理 window 上；图状态
  // 存取在前面用例里可能被桩成固定对象，这里换成自带的状态桩并在 finally 还原。
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  let mem = null;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, focus: null, layoutVersion: 1, connections: [], removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessNodeOverrides: {}, harnessCheckpoint: null, updatedAt: 0 });
  sandbox.window.getGraphState = () => mem || emptyState();
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_recipe_smoke';
  try {
    // 1. 保存进库（写共享 localStorage 键，同步完成）
    sandbox.window.setUserRecipes([_smokeValidRecipe()]);
    const stored = sandbox.window.getUserRecipes();
    if (stored.length !== 1 || stored[0].name !== '错题复盘') throw new Error('配方保存后读回失败');
    // 2. 创建配方节点（落在桩状态里）
    sandbox.createRecipeNode('recipe-smoke-1');
    const state = sandbox.window.getGraphState();
    const node = (state.customNodes || []).find(n => n.recipeId === 'recipe-smoke-1');
    if (!node) throw new Error('createRecipeNode 未落 customNodes（customNodes ' + (state.customNodes || []).length + ' 条）');
    if (node.kind !== 'module') throw new Error('module 底座应落 kind=module，实际 ' + node.kind);
    if (!node.recipe || node.recipe.name !== '错题复盘') throw new Error('节点缺内嵌配方快照');
    // 3. 渲染槽：外观（attr 标签=配方名、色板令牌）与静态出口（含拖出目标）
    const attr = sandbox._nodeAttribute(node);
    if (!attr || attr.key !== 'recipe' || attr.label !== '错题复盘') throw new Error('配方节点外观未挂载：' + JSON.stringify(attr));
    if (attr.color !== 'var(--ink-amber)') throw new Error('色板令牌未生效：' + attr.color);
    const ports = sandbox._moduleOutputPorts(node, null);
    if (ports.length !== 2 || ports[0].label !== '追问' || ports[1].label !== '再测一道') throw new Error('静态出口未挂载');
    if (ports[1].dragCreates !== 'user') throw new Error('出口拖出目标未随端口下发');
    const portHtml = String(sandbox._renderOutputPorts(node, [], state));
    if (!portHtml.includes('data-port-drag') || !portHtml.includes(encodeURIComponent('user'))) throw new Error('拖出目标未渲染进端口 data 属性');
    // 4. 提示词槽：工作流提示词按配方四槽组装
    const ctx = sandbox._buildWorkflowContextForNode(node);
    if (ctx.target.label !== '错题复盘') throw new Error('上下文标签未用配方名：' + ctx.target.label);
    const prompt = sandbox._workflowPromptForNode(node, ctx);
    if (!prompt.includes('考点回顾 / 易错点 / 记忆口诀')) throw new Error('主提示词未进工作流提示词');
    if (!prompt.includes('### ') || !prompt.includes('「错题复盘」')) throw new Error('严格输出/配方名未进工作流提示词');
    // 5. 持久化口径：保存后的 state 快照字段完整（_normalizeGraphState 整条透传 customNodes）
    const savedNode = (mem.customNodes || []).find(n => n.id === node.id);
    if (!savedNode || savedNode.recipeId !== 'recipe-smoke-1' || !savedNode.recipe) throw new Error('保存后快照字段丢失');
    // 6. 删配方不毁旧节点（快照内嵌的意义）
    sandbox.window.setUserRecipes([]);
    if (sandbox.window.getUserRecipes().length !== 0) throw new Error('删配方失败');
    const after = sandbox.window.getGraphState().customNodes.find(n => n.id === node.id);
    if (!after || !after.recipe) throw new Error('删配方后旧节点快照丢失');
    return true;
  } finally {
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
  }
});

check('配方拖出路由（P1）：drag_creates 表驱动（user 预填 / connected 连线创建 / draft 默认）', () => {
  // 静态断言 + 行为断言各一半：行为上 user 路由走 _createQuestionNodeFromPort，
  // connected 走 _createConnectedManualNode——沙箱里真调会牵动图状态，这里验路由分支
  // 的判据函数与端口 meta 的下发链（渲染层 data-port-drag → linkDrag.portMeta.dragCreates）。
  const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
  if (!interactSrc.includes("dragForm === 'user'")) throw new Error('user 路由分支缺失');
  if (!interactSrc.includes('_createConnectedManualNode(dragForm.slice') || !interactSrc.includes('/^connected:[a-z_]+$/')) throw new Error('connected 路由分支缺失');
  if (!interactSrc.includes('dragCreates: portEl.dataset.portDrag')) throw new Error('linkDrag 未携带 dragCreates');
  // 内置节点零变化：官方出口不带 data-port-drag
  const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, recipeId: '', timestamp: 1 };
  const html = String(sandbox._renderOutputPorts(moduleNode, [], { portCounts: {}, inputPortCounts: {} }));
  if (html.includes('data-port-drag')) throw new Error('内置模块出口不应带拖出目标声明');
  return true;
});

check('配方 P1 边界（P1）：relation 配方节点走 AI 生成、内置仍手填；plain 载体渲染', () => {
  // relation 底座：有配方时不再提前返回「已编辑/待编辑」，走 _generateCustomNode
  const wfSrc = fs.readFileSync('src/static/js/graph-workflow-run.js', 'utf8');
  if (!wfSrc.includes('current.kind === \'relation\' && !current.recipeId')) throw new Error('relation 配方贯通分支缺失');
  // plain 载体：纯转义，不走 markdown（沙箱的 document 是宽松代理，escapeHtml 产物
  // 会退化为 0——沿用大陆用例的恒等替换口径，断言 plain 分支原样输出、不经 markdown 管线）
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    const plainNode = { id: 'p1', kind: 'module', moduleKey: '', recipeId: 'r', recipe: { ..._smokeValidRecipe(), content_kind: 'plain' }, content: '<b>加粗不该解析</b>', messageIndex: -1, timestamp: 2 };
    const html = String(sandbox._renderCustomNodeContentHtml(plainNode));
    if (html !== '<div class="graph-custom-node-render"><b>加粗不该解析</b></div>') throw new Error('plain 载体应原样输出，实际：' + html);
  } finally { sandbox.escapeHtml = realEsc; }
  // answer→module 连线口径：2026-10-10 连线自由化后属性匹配旁路整体退役——_canConnect 只保留自连拦截（配方模块接受任意 answer 出口是其子集）
  const renderSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
  if (renderSrc.includes('fromAttr === toAttr')) throw new Error('连线矩阵应已移除：answer→module 不再需要属性匹配旁路');
  if (!renderSrc.includes('fromNode.id !== toNode.id')) throw new Error('_canConnect 应只保留自连拦截（任意互联）');
  return true;
});
// ===== 节点配方 P1 用例结束 =====

// ===== 节点配方 P2：动态出口 / 载体与生成维度 / on_generated 编排 =====
// 与 P1 用例同口径：全程同步（无 await），不占串行边界段。

function _smokeDynRecipe(overrides) {
  const dyn = {
    parser: { pattern: 'numbered_list', level_tags: ['基础', '进阶', '拓展'], max: 12, label_from: 'index_question' },
    fallback: { mode: 'label_questions_from_text', labels: ['问题1', '问题2', '问题3'] },
    each: { type: 'socratic', branch_type: 'socratic', drag_form: 'draft' },
    ...(overrides || {}),
  };
  return sandbox.window.normalizeRecipeInput({
    ..._smokeValidRecipe(),
    id: 'recipe-smoke-dyn',
    name: '我的追问器',
    aggregation: 'first_inbound',
    ports: { static: [{ label: '追问', drag_form: 'draft' }], dynamic: dyn },
  });
}

function _smokeDynNode(recipe, content) {
  return {
    id: 'dyn-node-1', kind: 'module', moduleKey: '', recipeId: recipe.id, recipe,
    content: content || '', messageIndex: -1, timestamp: 42,
  };
}

check('配方动态出口（P2）：numbered_list 解析（级别白名单/上限/两种标签）＋fallback 三模式', () => {
  const parse = sandbox.window._recipeParseNumberedList;
  if (typeof parse !== 'function') throw new Error('_recipeParseNumberedList 未挂 window');
  // 级别白名单：只收带 [基础/进阶/拓展] 标记的行；learn 式空表＝全收
  const tagged = '前言不该出现\n1. [基础] 什么是弹簧振子\n2) 无标记行应被过滤\n3. [进阶] 为何满足微分方程\n- [拓展] 阻尼如何改变结论';
  const withLevel = parse(tagged, { level_tags: ['基础', '进阶', '拓展'], max: 12 });
  if (withLevel.length !== 3 || withLevel[0].question !== '什么是弹簧振子' || withLevel[0].level !== 'basic' || withLevel[2].level !== 'expand') {
    throw new Error('级别解析不符：' + JSON.stringify(withLevel));
  }
  const noLevel = parse(tagged, { level_tags: [], max: 12 });
  if (noLevel.length !== 4) throw new Error('learn 式（不校验级别）应收 4 行，实际 ' + noLevel.length);
  // 上限
  const capped = parse('1. a问题\n2. b问题\n3. c问题', { level_tags: [], max: 2 });
  if (capped.length !== 2) throw new Error('max=2 应截到 2 个，实际 ' + capped.length);
  // 端口 meta：label_from 两种方式 + 静态/动态合并 + socratic 端口形状
  const recipe = _smokeDynRecipe();
  const node = _smokeDynNode(recipe, '### 追问\n1. [基础] 什么是弹簧振子\n2. [进阶] 为何满足微分方程');
  const ports = sandbox._moduleOutputPorts(node, null);
  if (ports.length !== 3 || ports[0].label !== '追问') throw new Error('静态+动态出口应合并 3 个，实际 ' + JSON.stringify(ports.map(p => p.label)));
  if (ports[1].type !== 'socratic' || ports[1].branchType !== 'socratic' || ports[1].attribute !== 'recipe') throw new Error('socratic 端口 meta 形状不对：' + JSON.stringify(ports[1]));
  if (ports[1].label !== '问题1' || ports[1].question !== '什么是弹簧振子') throw new Error('index_question 标签/问题文本未按解析填充');
  const truncRecipe = _smokeDynRecipe({ parser: { pattern: 'numbered_list', level_tags: [], max: 12, label_from: 'question_trunc12' } });
  const truncPorts = sandbox._moduleOutputPorts(_smokeDynNode(truncRecipe, '1. 这是一个很长很长的问题文本要被截断'), null);
  if (truncPorts[1].label !== '这是一个很长很长的问题文…') throw new Error('question_trunc12 标签未截 12 字：' + truncPorts[1].label);
  // fallback：label_questions_from_text 从正文行截问题文本（治 T56：兜底不空白静默）
  const fbText = sandbox._moduleOutputPorts(_smokeDynNode(recipe, '这是一段说明文字。\n第二行补充说明。'), null);
  if (fbText.length !== 3 || fbText[1].question !== '这是一段说明文字。' || fbText[2].question !== '第二行补充说明。') {
    throw new Error('label_questions_from_text 兜底应带正文截取的问题：' + JSON.stringify(fbText));
  }
  const fbStatic = sandbox._moduleOutputPorts(_smokeDynNode(_smokeDynRecipe({ fallback: { mode: 'static', labels: ['问题1'] } }), '无编号行'), null);
  if (fbStatic.length !== 2 || fbStatic[1].question !== '' || fbStatic[1].label !== '问题1') throw new Error('static 兜底应只有固定名、question 留空：' + JSON.stringify(fbStatic));
  const fbNone = sandbox._moduleOutputPorts(_smokeDynNode(_smokeDynRecipe({ fallback: { mode: 'none', labels: [] } }), '无编号行'), null);
  if (fbNone.length !== 1) throw new Error('none 兜底应只剩静态出口 1 个，实际 ' + fbNone.length);
  return true;
});

check('配方生成维度（P2）：模型槽位优先＋回落、载体归一/重试/双阶段/单链接线', () => {
  // getActiveModelForRole 是 models.js 顶层函数声明：挂 vm 全局（sandbox.*），
  // 不是 window 代理（宽松代理只写自己的 store，不影响裸标识符解析）
  const prevRole = sandbox.getActiveModelForRole;
  sandbox.getActiveModelForRole = role => (role === 'html' ? { id: 'html-model' } : role === 'branch' ? { id: 'branch-model' } : role === 'agent' ? { id: 'agent-model' } : null);
  try {
    // 2026-10-11 槽位思考：解析器同时返回落点槽位 role（思考档位跟提供模型的槽走）
    const pick = sandbox._slotCallForWorkflowNode;
    const recipeNode = { kind: 'module', recipeId: 'r', recipe: { generate: { model_role: 'html' } } };
    if (pick(recipeNode).model.id !== 'html-model' || pick(recipeNode).role !== 'html') throw new Error('配方 model_role=html 应选 html 槽（role=html）');
    const unconfigured = { kind: 'module', recipeId: 'r', recipe: { generate: { model_role: 'graph' } } };
    if (pick(unconfigured).model.id !== 'agent-model' || pick(unconfigured).role !== 'agent') throw new Error('槽位未配置应回落主模型（role=agent）');
    const builtinSocratic = { kind: 'module', moduleKey: 'socratic' };
    if (pick(builtinSocratic).model.id !== 'branch-model' || pick(builtinSocratic).role !== 'branch') throw new Error('内置 socratic 在 branch 槽配置时应选 branch 槽');
    if (pick({ kind: 'module', moduleKey: 'viz' }).model.id !== 'html-model') throw new Error('内置 viz 应选 html 槽');
  } finally { sandbox.getActiveModelForRole = prevRole; }
  // 静态断言：viz 收口扩到配方 html_iframe（重试预算/重试提示词）、mermaid 包围栏、
  // 双阶段概要与 on_generated 钩子的接线（这些分支要真模型才走到，行为留真机验收）。
  // T261 拆分后接线散在工作流族内（主件生成段+recipe 件+prompt 件），按族拼接断言
  const wfSrc = ['graph-workflow.js', 'graph-workflow-prompt.js', 'graph-workflow-recipe.js',
    'graph-workflow-template.js', 'graph-workflow-progress.js',
    // T397（2026-10-24）自 graph-workflow.js 再拆的五件：
    'graph-workflow-stream.js', 'graph-workflow-generate.js', 'graph-workflow-run.js',
    'graph-workflow-entry.js', 'graph-events.js']
    .map(f => fs.readFileSync('src/static/js/' + f, 'utf8')).join('\n');
  if (!wfSrc.includes("recipe.content_kind === 'html_iframe'")) throw new Error('viz 收口未覆盖配方 html_iframe');
  if (!wfSrc.includes('on_incomplete.max_retries')) throw new Error('重试预算未接 on_incomplete');
  if (!wfSrc.includes('retry_prompt')) throw new Error('重试提示词未接 retry_prompt');
  if (!wfSrc.includes("recipe.content_kind === 'mermaid'")) throw new Error('mermaid 载体归一缺失');
  if (!wfSrc.includes('recipe.analysis_phase')) throw new Error('双阶段概要接线缺失');
  // 2026-10-23 T381：分派收敛到 _workflowContextRoute/_workflowContextEntries 一处
  // （取材附图与 workflowContext 共用同一判断，图片与「证据」必须同源）
  if (!wfSrc.includes("recipeAgg === 'first_inbound' ? 'inbound' : 'path'")) throw new Error('单链取材分派缺失');
  if (!wfSrc.includes('let allUpstream = _workflowContextEntries(node);')) throw new Error('workflowContext 未走统一收集路由');
  if (!wfSrc.includes('_recipeAfterGenerated(live)')) throw new Error('on_generated 钩子未挂生成完成点');
  // 单链取材行为：两条入边时 _collectInboundChain 只走第一条（空白节点式）。
  // graphView 是 graph.js 的 const 词法绑定，沙箱外不可达——经 vm.runInContext 原地改
  sandbox.__smokeDynRecipeRaw = JSON.stringify(_smokeDynRecipe());
  const questions = JSON.parse(vm.runInContext(`
    globalThis.__gvBackup = { edges: graphView.edges, nodes: graphView.nodes, byId: graphView.nodeById };
    graphView.nodes = []; graphView.edges = []; graphView.nodeById = {};
    [
      { id: 'fq', kind: 'user', content: '问题A', messageIndex: -1, timestamp: 1 },
      { id: 'fq2', kind: 'user', content: '问题B', messageIndex: -1, timestamp: 2 },
    ].forEach(n => { graphView.nodes.push(n); graphView.nodeById[n.id] = n; });
    const fnNode = { id: 'fn', kind: 'module', moduleKey: '', recipeId: 'r', messageIndex: -1, timestamp: 3 };
    fnNode.recipe = normalizeRecipeInput(JSON.parse(globalThis.__smokeDynRecipeRaw));
    graphView.nodes.push(fnNode); graphView.nodeById[fnNode.id] = fnNode;
    graphView.edges.push(
      { from: 'fq', fromPort: 'out-0', to: 'fn', toPort: 'in-0' },
      { from: 'fq2', fromPort: 'out-0', to: 'fn', toPort: 'in-0' },
    );
    const ctx = _buildWorkflowContextForNode(fnNode);
    const qs = (ctx.upstream || []).filter(item => item.kind === 'user').map(item => item.content);
    graphView.edges = globalThis.__gvBackup.edges;
    graphView.nodes = globalThis.__gvBackup.nodes;
    graphView.nodeById = globalThis.__gvBackup.byId;
    JSON.stringify(qs);
  `, sandbox));
  if (questions.includes('问题B')) throw new Error('first_inbound 只应收第一条入边链，实际收到：' + JSON.stringify(questions));
  if (!questions.includes('问题A')) throw new Error('第一条入边链缺失');
  return true;
});

check('配方 on_generated 编排（P2）：建链＋补链＋只跑一次＋链深 1 防递归', () => {
  // graphView（const 词法绑定）与 runWorkflowNodes（顶层函数声明）都在 vm 里：
  // 整个场景在一个 runInContext 里跑，结果经 globalThis 带出
  const recipeRaw = {
    ..._smokeValidRecipe(),
    id: 'recipe-smoke-og',
    name: '我的进阶器',
    ports: { static: [], dynamic: {
      parser: { pattern: 'numbered_list', level_tags: [], max: 12, label_from: 'question_trunc12' },
      fallback: { mode: 'none', labels: [] },
      each: { type: 'learn', branch_type: 'learn', drag_form: 'draft' },
    } },
    on_generated: {
      create: [
        { as: '$0', base: { kind: 'answer' }, label_template: '{self.label}的进阶学习', content_from: 'self_directions' },
        { as: '$1', base: { kind: 'module', recipe: 'learn' }, label: '进阶学习' },
      ],
      connect: [{ from: 'self', to: '$0', relation: '进阶' }],
      chain_check: true,
    },
  };
  sandbox.__smokeOgRecipeRaw = JSON.stringify(recipeRaw);
  sandbox.__smokeDynRecipeRaw = sandbox.__smokeDynRecipeRaw || JSON.stringify(_smokeDynRecipe());
  const result = JSON.parse(vm.runInContext(`
    const recipe = normalizeRecipeInput(JSON.parse(globalThis.__smokeOgRecipeRaw));
    const node = { id: 'og-node', kind: 'module', moduleKey: '', recipeId: recipe.id, recipe, label: '我的进阶器',
      content: '1. [基础] 方向一\\n2. [进阶] 方向二', messageIndex: -1, timestamp: 42 };
    globalThis.__gvBackup2 = { edges: graphView.edges, nodes: graphView.nodes, byId: graphView.nodeById };
    graphView.nodes = [node]; graphView.nodeById = { [node.id]: node }; graphView.edges = [];
    const prevRun = globalThis.runWorkflowNodes;
    const prevRender = globalThis.renderGraphCanvas;
    let generated = null;
    globalThis.runWorkflowNodes = ids => { generated = ids; };
    globalThis.renderGraphCanvas = () => {};
    const out = {};
    try {
      _recipeAfterGenerated(node);
      const created = graphView.nodes.filter(n => n.fromRecipeChain === true);
      const answer = created.find(n => n.kind === 'answer');
      const learn = created.find(n => n.kind === 'module');
      out.createdCount = created.length;
      out.answerLabel = answer && answer.label;
      out.answerContent = answer && answer.content;
      out.learnModuleKey = learn && learn.moduleKey;
      out.e1 = graphView.edges.find(e => e.from === node.id && e.to === answer.id) || null;
      out.e2 = graphView.edges.find(e => e.from === answer.id && e.to === learn.id) || null;
      out.marked = !!node.onGeneratedAt;
      out.generated = generated;
      const countBefore = graphView.nodes.length;
      _recipeAfterGenerated(node);
      out.retriggerCreated = graphView.nodes.length - countBefore;
      learn.recipeId = recipe.id;
      learn.recipe = recipe;
      _recipeAfterGenerated(learn);
      out.chainDepthBlocked = graphView.nodes.length - countBefore;
    } finally {
      globalThis.runWorkflowNodes = prevRun;
      globalThis.renderGraphCanvas = prevRender;
      graphView.edges = globalThis.__gvBackup2.edges;
      graphView.nodes = globalThis.__gvBackup2.nodes;
      graphView.nodeById = globalThis.__gvBackup2.byId;
    }
    JSON.stringify(out);
  `, sandbox));
  if (result.createdCount !== 2) throw new Error('应建 2 个节点，实际 ' + result.createdCount);
  if (result.answerLabel !== '我的进阶器的进阶学习') throw new Error('label_template 未替换 {self.label}：' + result.answerLabel);
  if (!String(result.answerContent).includes('1. 方向一') || !String(result.answerContent).includes('2. 方向二')) throw new Error('self_directions 未按解析行回填：' + result.answerContent);
  if (result.learnModuleKey !== 'learn') throw new Error('base.recipe=learn 应落 moduleKey=learn，实际 ' + result.learnModuleKey);
  if (!result.e1 || result.e1.relation !== '进阶') throw new Error('self→$0 边缺失或关系不对');
  if (!result.e2 || result.e2.relation !== '模块') throw new Error('chain_check 未补 $0→$1 边');
  if (!result.marked) throw new Error('onGeneratedAt 标记未写');
  if (!result.generated || result.generated.length !== 2) throw new Error('AI 节点未送回工作流：' + JSON.stringify(result.generated));
  if (result.retriggerCreated !== 0) throw new Error('重触发不应重复建链');
  if (result.chainDepthBlocked !== 0) throw new Error('fromRecipeChain 节点不应再触发 on_generated');
  return true;
});

check('draftAskAi 空问题提示（T56②）：兜底端口点「直接问AI」不再静默', () => {
  const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
  if (!/function draftAskAi[\s\S]{0,400}toastMsg\(/.test(interactSrc)) throw new Error('draftAskAi 空问题分支未接 toastMsg');
  return true;
});
// ===== 节点配方 P2 用例结束 =====
// ===== 节点配方 P3：创造模式（Φ 面板 / 配方 op 应用 / 相位直通）=====

check('三模式切换器：模式下拉进面板＋状态暴露＋切换跟随', () => {
  const harnessSrc = ['harness.js', 'harness-sessions.js', 'harness-snapshot.js']
    .map(f => fs.readFileSync('src/static/js/' + f, 'utf8')).join('\n');
  if (!harnessSrc.includes('graphHarnessModeBtn')) throw new Error('模式按钮未进面板');
  if (!harnessSrc.includes('window._harnessMode')) throw new Error('模式状态未暴露给发送链');
  if (!harnessSrc.includes('snapshot.user_recipes')) throw new Error('配方清单未随快照注入（结构化通道）');
  const runSrc = fs.readFileSync('src/static/js/harness-run.js', 'utf8');
  if (!/const requestMode = _harnessResolveRequestMode\(opts\);/.test(runSrc)) throw new Error('发送起点未锁定请求模式');
  if (!/if \(requestMode !== 'edit' && phase !== 'apply'\) phase = requestMode;/.test(runSrc)) {
    throw new Error('发送链未按锁定模式改写相位（apply 例外需保留）');
  }
  if (!runSrc.includes('harnessPhase !== \'preset\' && !harnessSingleEvalId')) throw new Error('preset 未旁路目标解析');
  if (!runSrc.includes("harnessPhase !== 'preset'")) throw new Error('preset 未旁路空画布拦截');
  if (!runSrc.includes('create_recipe')) throw new Error('op 人话描述未覆盖配方三件套');
  // 沙箱行为断言：默认编辑；切答疑/创造后状态跟随；切回编辑恢复
  if (sandbox.window._harnessMode() !== 'edit') throw new Error('默认模式应为编辑');
  sandbox.window.chooseHarnessMode('chat');
  if (sandbox.window._harnessMode() !== 'chat') throw new Error('切答疑后应为 chat');
  // 2026-10-20 创造模式重做（P0）：「创造」不再切面板相位，而是直接开节点工坊——
  // 面板模式保持原样（旧创造对话经 legacy:true 仍可切到 preset，P5 前必须留）。
  sandbox.window.chooseHarnessMode('preset');
  if (sandbox.window._harnessMode() !== 'chat') throw new Error('点「创造」应开节点工坊、面板模式不动');
  sandbox.window.chooseHarnessMode('preset', { legacy: true });
  if (sandbox.window._harnessMode() !== 'preset') throw new Error('legacy 通道应仍能切到 preset');
  sandbox.window.chooseHarnessMode('edit');
  if (sandbox.window._harnessMode() !== 'edit') throw new Error('切回后应为 edit');
  return true;
});

check('使用引导覆盖创造模式与自定义节点入口', () => {
  const harnessSrc = ['harness.js', 'harness-sessions.js', 'harness-snapshot.js']
    .map(f => fs.readFileSync('src/static/js/' + f, 'utf8')).join('\n');
  const m = harnessSrc.match(/const HARNESS_GUIDE_TEXT = \[([\s\S]*?)\]\.join/);
  if (!m) throw new Error('HARNESS_GUIDE_TEXT 未找到');
  for (const needle of ['三种模式', '自定义节点', '放一个到画布上试试', '我的配方', '存为配方', '删配方不影响']) {
    if (!m[1].includes(needle)) throw new Error('引导缺少「' + needle + '」');
  }
  return true;
});

check('使用引导覆盖答疑先查再答与配方放置（2026-10-03 智能化第二期）', () => {
  const harnessSrc = ['harness.js', 'harness-sessions.js', 'harness-snapshot.js']
    .map(f => fs.readFileSync('src/static/js/' + f, 'utf8')).join('\n');
  const m = harnessSrc.match(/const HARNESS_GUIDE_TEXT = \[([\s\S]*?)\]\.join/);
  if (!m) throw new Error('HARNESS_GUIDE_TEXT 未找到');
  for (const needle of ['先查再答', '知识库和公式速查', '编辑模式也能直接放置']) {
    if (!m[1].includes(needle)) throw new Error('引导缺少「' + needle + '」');
  }
  return true;
});

check('首次使用引导覆盖当前功能面（2026-10-24 重写、2026-11-21 对账：大陆/画布检测/账号/回收站/用量/工具栏＋示例讲解的直接回答/素材篮）', () => {
  // 这条守的是「引导讲的东西＝产品现在有的东西」：功能下线或改名时它会先红。
  // 红了两条路：改文案，或者确认这项不该再教、把词从名单里删掉——别把断言改成永真。
  // 2026-11-21 随界面磁贴改名同步词表：知识检测→画布检测（顺钉检测总览）、
  // 多账号→账号（钉教学句「数据互不相通」，比单字「账号」抗漂移）；新增「知识菜单」
  // （顶栏本子图标的真形态）与「示例讲解 / 使用引导」磁贴行。
  const uiSrc = fs.readFileSync('src/static/js/ui-onboarding.js', 'utf8');
  const m = uiSrc.match(/const _obSteps = \[([\s\S]*?)\n\];/);
  if (!m) throw new Error('_obSteps 未找到');
  for (const needle of ['知识大陆', '画布检测', '检测总览', '数据互不相通', '回收站', '只读查阅', '用量统计', '修改历史', '导出', 'Φ助手', '知识库', '知识菜单', '示例讲解', '使用引导']) {
    if (!m[1].includes(needle)) throw new Error('首次使用引导缺少「' + needle + '」');
  }
  const g = uiSrc.match(/const EXAMPLE_GUIDE_STEPS = \[([\s\S]*?)\n\];/);
  if (!g) throw new Error('EXAMPLE_GUIDE_STEPS 未找到');
  for (const needle of ['直接回答', '素材篮', '自动整理', '节点工坊']) {
    if (!g[1].includes(needle)) throw new Error('示例图讲解缺少「' + needle + '」');
  }
  return true;
});

check('T117 澄清失配不清待决状态（确认命中才置空）', () => {
  const runSrc = fs.readFileSync('src/static/js/harness-run.js', 'utf8');
  const m = runSrc.match(/function confirmHarnessClarifyInput\(\) \{([\s\S]*?)\n  \}/);
  if (!m) throw new Error('confirmHarnessClarifyInput 未找到');
  const body = m[1];
  const clearIdx = body.indexOf('harnessPendingClarify = null');
  const branchIdx = body.indexOf('if (node) {');
  if (clearIdx < 0) throw new Error('函数体缺 harnessPendingClarify 置空（语义异常）');
  if (branchIdx < 0 || clearIdx < branchIdx) {
    throw new Error('失配会提前清掉 harnessPendingClarify：置空必须发生在 if (node) 命中分支内（T117）');
  }
  return true;
});

check('寒暄拦截退役＋答疑纯问答语义合成', () => {
  const runSrc = fs.readFileSync('src/static/js/harness-run.js', 'utf8');
  if (runSrc.includes('_isHarnessCasualInstruction') || runSrc.includes('_harnessCasualReply')) {
    throw new Error('寒暄拦截未删净（isCasual 事故根源，2026-09-30 拍板删除）');
  }
  if (!runSrc.includes("harnessPhase === 'chat' || !canvasReady || _isHarnessPureQuestion(instruction)")) {
    throw new Error('答疑模式未合成纯问答语义（跳过焦点解析/空画布放行/pure_chat）');
  }
  return true;
});

check('配方库 op 应用（P3）：create/update/delete 落库＋配方实例建节点', () => {
  const prevRecipes = sandbox.window.setUserRecipes([]);
  try {
    // create_recipe：后端 normalize 过的 payload（带 recipe_id）
    sandbox.setUserRecipes([]);
    const createdRecipe = {
      id: 'recipe-hn-1', name: '考前速记', desc: '', builtin: false,
      base: { kind: 'module' }, appearance: { palette: 'teal', shape: 'is-round' },
      generate: { prompt: 'x', strict_output: '', followup_prompt: '', retry_prompt: '', context_channel: 'workflow_context', model_role: 'agent', on_incomplete: { max_retries: 1 } },
      ports: { static: [{ label: '再测一道', drag_form: 'user' }] },
      content_kind: 'markdown', aggregation: 'ancestors', analysis_phase: false,
      createdAt: 1, updatedAt: 1,
    };
    sandbox.window._applyHarnessOpsForTest
      ? sandbox.window._applyHarnessOpsForTest([{ op: 'create_recipe', recipe: createdRecipe, reason: 'r' }])
      : (() => { throw new Error('测试出口缺失：_applyHarnessOpsForTest'); })();
    let list = sandbox.window.getUserRecipes();
    if (list.length !== 1 || list[0].name !== '考前速记') throw new Error('create_recipe 未落库');
    // update_recipe：同 id 整份替换
    sandbox.window._applyHarnessOpsForTest([{ op: 'update_recipe', recipe_id: 'recipe-hn-1', recipe: { ...createdRecipe, name: '考前速记·改' }, reason: 'r' }]);
    list = sandbox.window.getUserRecipes();
    if (list.length !== 1 || list[0].name !== '考前速记·改') throw new Error('update_recipe 未替换');
    // 配方实例 create_node（预览→应用同款 _newHarnessNode）
    const node = sandbox._newHarnessNode('hn-1', { kind: 'module', label: '考前速记·改', recipe_id: 'recipe-hn-1' }, { x: 0, y: 0 });
    if (!node.recipeId || !node.recipe || node.recipe.name !== '考前速记·改') throw new Error('配方实例节点缺内嵌快照：' + JSON.stringify({ rid: node.recipeId, has: !!node.recipe }));
    // delete_recipe
    sandbox.window._applyHarnessOpsForTest([{ op: 'delete_recipe', recipe_id: 'recipe-hn-1', reason: 'r' }]);
    if (sandbox.window.getUserRecipes().length !== 0) throw new Error('delete_recipe 未删净');
    return true;
  } finally {
    sandbox.window.setUserRecipes(prevRecipes || []);
  }
});
// ===== 节点配方 P3 用例结束 =====

// ===== 2026-10-09 创造模式修复批次（T242/T243/T244＋微调入口）=====
// 本组全部同步（无 await），不占串行边界段。

check('快照配方清单按最近修改倒序注入（T244：32 条上限下的视野优先）', () => {
  // 静态：注入点必须是 updatedAt 倒序的副本（不改 getUserRecipes 本身）
  const harnessSrc = ['harness.js', 'harness-sessions.js', 'harness-snapshot.js']
    .map(f => fs.readFileSync('src/static/js/' + f, 'utf8')).join('\n');
  if (!/getUserRecipes\(\)\.slice\(\)\.sort\(\(a, b\) => \(b\.updatedAt \|\| 0\) - \(a\.updatedAt \|\| 0\)\)/.test(harnessSrc)) {
    throw new Error('清单注入未按 updatedAt 倒序（T244 回归）');
  }
  // 行为：库里 [旧, 新] → 快照里 [新, 旧]（最近动过的优先进 Φ 视野）
  const prevRecipes = sandbox.window.getUserRecipes();
  const prevGet = sandbox.window.getGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const prevById = sandbox.window.getSessionById, prevView = sandbox.window.getGraphViewNodes;
  const prevEdges = sandbox.window.getGraphViewEdges, prevSel = sandbox.window.getSelectedGraphNodeIds;
  try {
    sandbox.window.setUserRecipes([
      { ..._smokeValidRecipe(), id: 'r-old', name: '旧配方', updatedAt: 1000 },
      { ..._smokeValidRecipe(), id: 'r-new', name: '新配方', updatedAt: 9000 },
    ]);
    sandbox.window.getGraphState = () => ({ harnessDeleted: {} });
    sandbox.window.getCurrentSessionId = () => 'sess_test';
    sandbox.window.getSessionById = (id) => ({ id, title: '画布' + id });
    vm.runInContext('phiSessions = { phi_t: { id: "phi_t", title: "t", boundSid: "sess_test", createdAt: 1, updatedAt: 1 } }; currentPhiId = "phi_t";', sandbox);
    sandbox.window.getGraphViewNodes = () => [];
    sandbox.window.getGraphViewEdges = () => [];
    sandbox.window.getSelectedGraphNodeIds = () => [];
    const snap = sandbox.buildHarnessSnapshot(false, [], null);
    const ids = (snap.user_recipes || []).map(r => r.id);
    if (ids[0] !== 'r-new' || ids[1] !== 'r-old') {
      throw new Error('快照清单应按 updatedAt 倒序（新的在前），实际 ' + JSON.stringify(ids));
    }
    return true;
  } finally {
    sandbox.window.setUserRecipes(prevRecipes || []);
    sandbox.window.getGraphState = prevGet;
    sandbox.window.getCurrentSessionId = prevSid;
    sandbox.window.getSessionById = prevById;
    sandbox.window.getGraphViewNodes = prevView;
    sandbox.window.getGraphViewEdges = prevEdges;
    sandbox.window.getSelectedGraphNodeIds = prevSel;
  }
});

check('update_recipe 预览行字段差异（T242）：被抹掉的字段带着 ⚠️ 显示', () => {
  // _recipeFieldDiff 是 harness-run.js 顶层函数声明：vm 全局，不经 window
  const diff = sandbox._recipeFieldDiff;
  if (typeof diff !== 'function') throw new Error('_recipeFieldDiff 未挂 vm 全局（harness-run.js）');
  const old = {
    name: '三级追问', desc: 'd', base: { kind: 'module' },
    appearance: { palette: 'amber', shape: 'is-round' },
    generate: { prompt: '输出三级追问', followup_prompt: '', retry_prompt: '', strict_output: '' },
    ports: {
      static: [{ label: '追问', drag_form: 'draft' }, { label: '再测一道', drag_form: 'user' }],
      dynamic: { parser: { level_tags: ['基础', '进阶', '拓展'], pattern: 'numbered_list', max: 12, label_from: 'index_question' } },
    },
    content_kind: 'markdown',
  };
  // 模型「重填整表」时丢了 dynamic、清空了主提示词、少带一个静态出口
  const bare = {
    name: '三级追问', desc: 'd', base: { kind: 'module' },
    appearance: { palette: 'amber', shape: 'is-round' },
    generate: { prompt: '', followup_prompt: '', retry_prompt: '', strict_output: '' },
    ports: { static: [{ label: '追问', drag_form: 'draft' }] },
    content_kind: 'markdown',
  };
  const text = diff(old, bare);
  if (!text.includes('动态解析出口')) throw new Error('整份丢掉 dynamic 未报出：' + text);
  if (!text.includes('主提示词')) throw new Error('主提示词被清空未报出：' + text);
  if (!text.includes('⚠️')) throw new Error('被抹掉的字段要带 ⚠️ 前缀：' + text);
  if (!text.includes('出口 2 → 1 个') || !text.includes('再测一道')) throw new Error('出口减少未报出：' + text);
  // 改名可见（T80 模型静默改名）
  const renamed = { ...bare, name: '三级追问·升级', generate: { prompt: '输出三级追问' } };
  const renText = diff(old, renamed);
  if (!renText.includes('名字「三级追问」→「三级追问·升级」')) throw new Error('改名未显示前后对照：' + renText);
  // 无差异回空串（不刷噪音）
  if (diff(old, old) !== '') throw new Error('无变化应返回空串');
  return true;
});

check('配方操作预览附着（T242/T243）：差异随操作存盘、delete 回查配方名', () => {
  const attach = sandbox._attachRecipeOpPreviews;
  if (typeof attach !== 'function') throw new Error('_attachRecipeOpPreviews 未挂 vm 全局');
  const prevRecipes = sandbox.window.getUserRecipes();
  try {
    sandbox.window.setUserRecipes([
      { ..._smokeValidRecipe(), id: 'r-1', name: '错题复盘', updatedAt: 5000,
        ports: { static: [{ label: '追问', drag_form: 'draft' }],
          dynamic: { parser: { level_tags: ['基础', '进阶', '拓展'], pattern: 'numbered_list', max: 12, label_from: 'index_question' } } } },
    ]);
    const ops = [
      { op: 'update_recipe', recipe_id: 'r-1', reason: '把三档标签改一下',
        recipe: { name: '错题复盘', base: { kind: 'module' }, appearance: { palette: 'amber', shape: 'is-round' },
          generate: { prompt: 'x' }, ports: { static: [{ label: '追问', drag_form: 'draft' }] }, content_kind: 'markdown' } },
      { op: 'delete_recipe', recipe_id: 'r-1', reason: '删' },
    ];
    const out = attach(ops);
    if (!out[0].preview_diff || !out[0].preview_diff.includes('动态解析出口')) {
      throw new Error('update 未附着字段差异：' + (out[0].preview_diff || ''));
    }
    if (out[1].recipe_name !== '错题复盘') throw new Error('delete 未回查到配方名：' + out[1].recipe_name);
    // 回新数组、不搅动原 ops（应用路径读原 ops）
    if (out === ops || ops[0].preview_diff) throw new Error('attach 应回新数组、不改原 ops');
    return true;
  } finally {
    sandbox.window.setUserRecipes(prevRecipes || []);
  }
});

check('已落库配方行挂「微调/放上画布」入口（T242 配套）：DOM 契约＋落地判据', () => {
  const previewSrc = fs.readFileSync('src/static/js/harness-preview.js', 'utf8');
  if (!previewSrc.includes('_harnessRecipeActionsHtml')) throw new Error('配方行动作渲染函数缺失');
  for (const needle of ['openRecipeFormById(', 'createRecipeNode(', 'graph-harness-op-recipe-actions']) {
    if (!previewSrc.includes(needle)) throw new Error('配方行入口缺 ' + needle);
  }
  // 只挂已落库的行：保留修改（decision=keep）或应用全部后（harnessResultApplied）——
  // 待处理批次不挂（配方还不存在/改的还是旧版，入口会和应用动作打架）
  if (!/entry\.decision === 'keep' \|\| \(isCurrent && harnessResultApplied\)/.test(previewSrc)) {
    throw new Error('配方行入口的落地判据不对');
  }
  // 入口只在配方确在库里时渲染
  if (!/getUserRecipes\(\)\.some\(item => item\.id === rid\)/.test(previewSrc)) throw new Error('入口缺库里存在判据');
  // CSS：令牌复用，零新色值零新字号
  const css = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
  for (const sel of ['.graph-harness-op-recipe-actions {', '.graph-harness-op-recipe-btn {']) {
    if (!css.includes(sel)) throw new Error('缺样式 ' + sel);
  }
  if (/\.graph-harness-op-recipe-btn \{[^}]*#[0-9a-fA-F]{3}/.test(css)) throw new Error('按钮样式不许出现 hex 字面量（T8 红线）');
  return true;
});
// ===== 2026-10-09 创造模式修复批次用例结束 =====

// ===== 2026-10-09 Φ 创造模式优化批次（目标配方上下文/起草示例/草稿试用 T246+T247）=====
// 与上一批同口径：全部同步（无 await、不返回 promise），不占串行边界段；
// 每个用例在 finally 里还原 DOM 桩、被替换的函数与 phymathia_node_recipes 键。

const RECIPE_LS_KEY = 'phymathia_node_recipes';
function _lsRecipeRaw() { return localStorage.getItem(RECIPE_LS_KEY); }
function _lsRecipeRestore(raw) {
  if (raw == null) localStorage.removeItem(RECIPE_LS_KEY);
  else localStorage.setItem(RECIPE_LS_KEY, raw);
}
function _lsRecipeSeed(recipes) { localStorage.setItem(RECIPE_LS_KEY, JSON.stringify(recipes)); }
// harnessHistory / harnessLastAppliedOps / harnessBusy 是 app.js 顶层 let 词法绑定：
// 经 vm.runInContext 读写才能既改到真状态、又原样还原（JSON 往返只带纯数据）。
function _harnessStateGet(expr) { return JSON.parse(vm.runInContext('JSON.stringify(' + expr + ')', sandbox)); }
function _harnessStateSet(expr, value) {
  sandbox.__smokeHarnessTmp = JSON.stringify(value);
  vm.runInContext(expr + ' = JSON.parse(__smokeHarnessTmp)', sandbox);
  delete sandbox.__smokeHarnessTmp;
}
function _domStub(map) {
  const prev = sandbox.document.getElementById;
  sandbox.document.getElementById = id => (Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null);
  return prev;
}
function _domRestore(prev) { sandbox.document.getElementById = prev; }

check('配方目标注入（创造模式优化）：第 40 条旧配方置顶＋摘要上限 32＋仅一份整份 detail＋不写库不突变', () => {
  const rawBefore = _lsRecipeRaw();
  const targetEl = { value: 'r-40' };
  const prevDom = _domStub({ graphHarnessRecipeTarget: targetEl });
  try {
    // 40 条配方、目标 r-40 是最旧的一条（updatedAt=1）：默认摘要排序会把它压到末尾
    const seeded = [];
    for (let i = 1; i <= 40; i++) {
      const base = _smokeValidRecipe();
      seeded.push({
        ...base,
        id: 'r-' + String(i).padStart(2, '0'),
        name: '配方' + i,
        generate: { ...base.generate, prompt: '提示词' + i },
        updatedAt: i === 40 ? 1 : (41 - i) * 1000,
      });
    }
    _lsRecipeSeed(seeded);
    const rawSeeded = _lsRecipeRaw();
    const snap = {};
    const out = sandbox._attachHarnessRecipeContext(snap);
    if (out !== snap) throw new Error('应原地返回同一个 snapshot');
    // 整份配置只带目标那一份（recipe_detail），且是完整 payload
    if (!snap.recipe_detail || snap.recipe_detail.id !== 'r-40') {
      throw new Error('recipe_detail 不是指定目标：' + JSON.stringify(snap.recipe_detail && snap.recipe_detail.id));
    }
    if (!snap.recipe_detail.generate || snap.recipe_detail.generate.prompt !== '提示词40') {
      throw new Error('recipe_detail 缺整份生成配置');
    }
    if (!snap.recipe_detail.ports || !Array.isArray(snap.recipe_detail.ports.static) || snap.recipe_detail.ports.static.length !== 2) {
      throw new Error('recipe_detail 缺出口配置');
    }
    const serialized = JSON.stringify(snap);
    if ((serialized.match(/"提示词40"/g) || []).length !== 1) throw new Error('整份配置应恰好出现一次');
    if (serialized.includes('"提示词39"')) throw new Error('非目标配方不该带整份配置');
    // 摘要：≤32、目标置顶、无重复、其余按最近修改倒序
    const summaries = snap.user_recipes;
    if (!Array.isArray(summaries) || summaries.length !== 32) {
      throw new Error('摘要应为 32 条，实际 ' + (summaries && summaries.length));
    }
    if (summaries[0].id !== 'r-40') throw new Error('指定的旧配方未置顶：' + JSON.stringify(summaries[0]));
    if (summaries[1].id !== 'r-01' || summaries[31].id !== 'r-31') {
      throw new Error('置顶之外的摘要未按最近修改倒序：' + JSON.stringify([summaries[1] && summaries[1].id, summaries[31] && summaries[31].id]));
    }
    const ids = summaries.map(item => item.id);
    if (new Set(ids).size !== ids.length) throw new Error('摘要出现重复 id');
    if (ids.includes('r-32')) throw new Error('第 32 位之外的配方不该带进快照');
    if (summaries.some(item => item.generate || item.ports || item.base || item.appearance)) {
      throw new Error('摘要条目混入了整份配置（只有 recipe_detail 是整份）');
    }
    // 不写库：原始字节不变；detail 是深拷贝：改它不波及库
    if (_lsRecipeRaw() !== rawSeeded) throw new Error('注入过程改写了配方库');
    snap.recipe_detail.name = '被改';
    snap.recipe_detail.ports.static[0].label = '被改';
    const target = sandbox.window.getUserRecipes().find(item => item.id === 'r-40');
    if (!target || target.name !== '配方40' || target.ports.static[0].label !== '追问') {
      throw new Error('recipe_detail 与库共享引用（改快照波及库）');
    }
    // 显式 targetId（发送起点/排队回放锁定的路径）：id 优先于面板当前值；
    // 空串＝明确不指定目标（不读 DOM）；undefined 保留旧调用行为
    targetEl.value = 'r-01';
    const lockedSnap = {};
    sandbox._attachHarnessRecipeContext(lockedSnap, 'r-40');
    if (!lockedSnap.recipe_detail || lockedSnap.recipe_detail.id !== 'r-40') throw new Error('显式 targetId 未优先于面板当前值');
    const emptyTargetSnap = {};
    sandbox._attachHarnessRecipeContext(emptyTargetSnap, '');
    if (emptyTargetSnap.recipe_detail) throw new Error('空串 targetId＝明确不指定目标，不该注入');
    const implicitSnap = {};
    sandbox._attachHarnessRecipeContext(implicitSnap);
    if (!implicitSnap.recipe_detail || implicitSnap.recipe_detail.id !== 'r-01') throw new Error('旧调用（undefined）应回落读面板当前值');
    return true;
  } finally {
    _domRestore(prevDom);
    _lsRecipeRestore(rawBefore);
  }
});

check('起草示例填充（创造模式优化）：只填输入框不发送、不覆已有输入、成功时清目标选择、只读拦截', () => {
  const input = { value: '', focus() { this.focused = true; } };
  const target = { value: 'r-9' };
  const prevDom = _domStub({ graphHarnessInstruction: input, graphHarnessRecipeTarget: target });
  const prevStatus = sandbox._setHarnessStatus;
  const prevToast = sandbox.toastMsg;
  const prevSend = sandbox.runGraphHarnessWithText;
  const prevRun = sandbox.runGraphHarness;
  const statuses = [];
  let sent = 0;
  sandbox._setHarnessStatus = (text) => { statuses.push(String(text)); };
  sandbox.toastMsg = () => {};
  sandbox.runGraphHarnessWithText = () => { sent++; };
  sandbox.runGraphHarness = () => { sent++; };
  const prevReadonly = sandbox.window.PHYMATHIA_READONLY;
  try {
    sandbox.window.PHYMATHIA_READONLY = false;
    // 1. 空输入：只填示例 + 清目标，绝不发送
    sandbox.fillHarnessRecipeBrief('review');
    if (!String(input.value).includes('错题复盘')) throw new Error('review 示例未填入输入框：' + input.value);
    if (target.value !== '') throw new Error('填示例后未清掉修改目标（应回到「新建/未指定」）');
    if (!input.focused) throw new Error('填充后应聚焦输入框');
    if (sent !== 0) throw new Error('填示例触发了发送/生成');
    // 2. 已有输入：不覆盖、给提示、不动目标
    input.value = '我自己写的需求';
    target.value = 'r-9';
    statuses.length = 0;
    sandbox.fillHarnessRecipeBrief('physics');
    if (input.value !== '我自己写的需求') throw new Error('已有输入被覆盖');
    if (!statuses.some(s => s.includes('已有内容'))) throw new Error('覆盖拦截提示缺失：' + JSON.stringify(statuses));
    if (target.value !== 'r-9') throw new Error('已有输入被拦截时不该动目标选择');
    // 3. 未知 key：不动任何状态
    input.value = '';
    target.value = 'r-9';
    sandbox.fillHarnessRecipeBrief('nope');
    if (input.value !== '' || target.value !== 'r-9' || sent !== 0) throw new Error('未知示例 key 不该有动作');
    // 4. 只读查阅：整段拦截
    sandbox.window.PHYMATHIA_READONLY = true;
    statuses.length = 0;
    sandbox.fillHarnessRecipeBrief('proof');
    if (input.value !== '') throw new Error('只读模式下不该填示例');
    return true;
  } finally {
    sandbox.window.PHYMATHIA_READONLY = prevReadonly;
    sandbox.runGraphHarnessWithText = prevSend;
    sandbox.runGraphHarness = prevRun;
    sandbox._setHarnessStatus = prevStatus;
    sandbox.toastMsg = prevToast;
    _domRestore(prevDom);
  }
});

check('配方字段差异（T242 补齐）：同数换名/换序、max、label_from、each、fallback 各给用户后果', () => {
  const diff = sandbox._recipeFieldDiff;
  if (typeof diff !== 'function') throw new Error('_recipeFieldDiff 未挂 vm 全局（harness-run.js）');
  const base = {
    name: '追问器', desc: '', base: { kind: 'module' },
    appearance: { palette: 'amber', shape: 'is-round' },
    generate: { prompt: '输出追问', followup_prompt: '', retry_prompt: '', strict_output: '' },
    ports: {
      static: [{ label: '追问', drag_form: 'draft' }, { label: '再测一道', drag_form: 'user' }],
      dynamic: {
        parser: { pattern: 'numbered_list', level_tags: ['基础', '进阶', '拓展'], max: 12, label_from: 'index_question' },
        fallback: { mode: 'label_questions_from_text', labels: ['问题1', '问题2'] },
        each: { type: 'socratic', branch_type: 'socratic', drag_form: 'draft' },
      },
    },
    content_kind: 'markdown',
  };
  const withPorts = staticPorts => ({ ...base, ports: { ...base.ports, static: staticPorts } });
  const withDynamic = dynamic => ({ ...base, ports: { ...base.ports, dynamic } });
  // 1. 出口数量没变也可能是翻车：换序 / 换名 / 拖出行为变化都要报，并给前后对照
  const reordered = diff(base, withPorts([base.ports.static[1], base.ports.static[0]]));
  if (!reordered.includes('出口名称、顺序或拖出行为已改变')) throw new Error('同数换序未报出：' + reordered);
  if (!reordered.includes('「追问、再测一道」→「再测一道、追问」')) throw new Error('换序未给前后对照：' + reordered);
  const renamed = diff(base, withPorts([base.ports.static[0], { label: '换个条件', drag_form: 'user' }]));
  if (!renamed.includes('「追问、再测一道」→「追问、换个条件」')) throw new Error('同数换名未给前后对照：' + renamed);
  const dragChanged = diff(base, withPorts([base.ports.static[0], { label: '再测一道', drag_form: 'draft' }]));
  if (!dragChanged.includes('出口名称、顺序或拖出行为已改变')) throw new Error('拖出行为变化未报出：' + dragChanged);
  // 2. 动态出口上限与标题取法（模型重填整表时最常见的静默重置）
  const tuned = diff(base, withDynamic({
    ...base.ports.dynamic,
    parser: { ...base.ports.dynamic.parser, max: 6, label_from: 'question_trunc12' },
  }));
  if (!tuned.includes('最多生成出口 12 → 6 个')) throw new Error('max 变化未报出：' + tuned);
  if (!tuned.includes('动态出口标题的取法已改变')) throw new Error('label_from 变化未报出：' + tuned);
  // 3. each：追问类型/拖出行为
  const eachChanged = diff(base, withDynamic({ ...base.ports.dynamic, each: { type: 'learn', branch_type: 'learn', drag_form: 'user' } }));
  if (!eachChanged.includes('动态出口的追问类型或拖出行为已改变')) throw new Error('each 变化未报出：' + eachChanged);
  // 4. fallback：给用户能懂的行为后果，而不是内部 mode 名
  const fbStatic = diff(base, withDynamic({ ...base.ports.dynamic, fallback: { mode: 'static', labels: ['问题1'] } }));
  if (!fbStatic.includes('识别不到出口时：显示固定备用出口（问题1）')) throw new Error('fallback static 人话后果缺失：' + fbStatic);
  const fbNone = diff(base, withDynamic({ ...base.ports.dynamic, fallback: { mode: 'none', labels: [] } }));
  if (!fbNone.includes('识别不到出口时：不显示备用出口')) throw new Error('fallback none 人话后果缺失：' + fbNone);
  // 5. 同两份不刷噪音
  if (diff(base, JSON.parse(JSON.stringify(base))) !== '') throw new Error('同一份配方不该报差异');
  return true;
});

check('撤销上一条（T247）：配方批只给指引不发模型、previous_ops 原样、普通批仍走原撤销路', () => {
  const prevApplied = _harnessStateGet('harnessLastAppliedOps');
  const prevHistory = _harnessStateGet('harnessHistory');
  const prevStatus = sandbox._setHarnessStatus;
  const prevSend = sandbox.runGraphHarnessWithText;
  const statuses = [];
  let sent = [];
  sandbox._setHarnessStatus = (text) => { statuses.push(String(text)); };
  sandbox.runGraphHarnessWithText = (text) => { sent.push(text); };
  try {
    const batchEntry = {
      id: 'h-batch', role: 'assistant', decision: 'applied',
      previous_ops: [{ op: 'create_node', node_id: 'n1' }], harnessBefore: { nodes: 1 },
    };
    const entryRaw = JSON.stringify(batchEntry);
    // A. update_recipe 批：不调模型，只指去操作卡「撤销本次」
    _harnessStateSet('harnessLastAppliedOps', [{ op: 'update_recipe', recipe_id: 'r-1' }]);
    _harnessStateSet('harnessHistory', [batchEntry]);
    statuses.length = 0; sent = [];
    sandbox.undoLastHarnessEdit();
    if (sent.length) throw new Error('配方批撤销不该发模型：' + JSON.stringify(sent));
    if (!statuses.some(s => s.includes('配方修改或删除') && s.includes('撤销本次'))) {
      throw new Error('未给「撤销本次」指引：' + JSON.stringify(statuses));
    }
    if (JSON.stringify(_harnessStateGet('harnessLastAppliedOps')) !== JSON.stringify([{ op: 'update_recipe', recipe_id: 'r-1' }])) {
      throw new Error('harnessLastAppliedOps 被撤销入口改写');
    }
    if (JSON.stringify(_harnessStateGet('harnessHistory')[0]) !== entryRaw) throw new Error('历史条目的 previous_ops 被改写');
    // B. 混合批（普通 op ＋ delete_recipe）：同一指引，仍不发模型
    _harnessStateSet('harnessLastAppliedOps', [{ op: 'create_node', node_id: 'n2' }, { op: 'delete_recipe', recipe_id: 'r-2' }]);
    statuses.length = 0;
    sandbox.undoLastHarnessEdit();
    if (sent.length) throw new Error('混合批撤销不该发模型');
    if (!statuses.some(s => s.includes('配方修改或删除'))) throw new Error('混合批未给指引');
    // C. 普通批：照旧走智能撤销（发固定撤销指令）
    _harnessStateSet('harnessLastAppliedOps', [{ op: 'create_node', node_id: 'n3' }]);
    statuses.length = 0;
    sandbox.undoLastHarnessEdit();
    if (sent.length !== 1 || sent[0] !== '撤销刚才的修改，恢复原样') throw new Error('普通批未走原撤销路：' + JSON.stringify(sent));
    return true;
  } finally {
    _harnessStateSet('harnessLastAppliedOps', prevApplied || []);
    _harnessStateSet('harnessHistory', prevHistory || []);
    sandbox._setHarnessStatus = prevStatus;
    sandbox.runGraphHarnessWithText = prevSend;
  }
});

check('配方依赖勾选（T246）：只勾节点不勾新建配方＝不放实例且回 null、勾选态与库都不改写', () => {
  const rawBefore = _lsRecipeRaw();
  const prevHistory = _harnessStateGet('harnessHistory');
  const prevStatus = sandbox._setHarnessStatus;
  const statuses = [];
  sandbox._setHarnessStatus = (text) => { statuses.push(String(text)); };
  try {
    const recipeDraft = { ..._smokeValidRecipe(), id: 'r-sel-dep', name: '依赖配方' };
    const nodeOp = { op: 'create_node', kind: 'module', label: '依赖节点', recipe_id: 'r-sel-dep' };
    const recipeOp = { op: 'create_recipe', recipe_id: 'r-sel-dep', recipe: recipeDraft, reason: '先建配方' };
    const entry = { id: 'h-sel', role: 'assistant', decision: 'pending', operations: [recipeOp, nodeOp], selectedOps: [1] };
    _lsRecipeSeed([]); // 库里没有这个配方
    const rawSeeded = _lsRecipeRaw();
    // 1. 依赖未满足：回 null → 调用方不放实例、也不再让「应用」的通用提示覆盖这条错误
    _harnessStateSet('harnessHistory', [entry]);
    statuses.length = 0;
    const blocked = sandbox._selectedOps();
    if (blocked !== null) {
      throw new Error('依赖未满足应回 null（不放实例且不覆盖提示），实际 ' + JSON.stringify(blocked));
    }
    if (!statuses.some(s => s.includes('请同时勾选'))) throw new Error('缺依赖指引：' + JSON.stringify(statuses));
    if (JSON.stringify(_harnessStateGet('harnessHistory')[0].selectedOps) !== '[1]') throw new Error('勾选状态被改写');
    if (_lsRecipeRaw() !== rawSeeded || sandbox.window.getUserRecipes().length !== 0) throw new Error('_selectedOps 写了配方库');
    // 2. 全选（selectedOps=null）：依赖随行齐全 → 放行两条
    _harnessStateSet('harnessHistory', [{ ...entry, selectedOps: null }]);
    statuses.length = 0;
    const all = sandbox._selectedOps();
    if (!Array.isArray(all) || all.length !== 2) throw new Error('全选应放行两条，实际 ' + ((all || []).length));
    if (statuses.length) throw new Error('全选不该出错误态：' + JSON.stringify(statuses));
    // 3. 配方已在库：只勾节点也放行
    _lsRecipeSeed([recipeDraft]);
    _harnessStateSet('harnessHistory', [entry]);
    statuses.length = 0;
    const onlyNode = sandbox._selectedOps();
    if (!Array.isArray(onlyNode) || onlyNode.length !== 1 || onlyNode[0].op !== 'create_node') {
      throw new Error('配方已在库时应放行节点：' + JSON.stringify((onlyNode || []).map(op => op.op)));
    }
    return true;
  } finally {
    _harnessStateSet('harnessHistory', prevHistory || []);
    sandbox._setHarnessStatus = prevStatus;
    _lsRecipeRestore(rawBefore);
  }
});

check('草稿试用守卫（创造模式优化）：不写库不自动生成、忙碌/校验/绑定三道守、成功只放草稿节点', () => {
  const rawBefore = _lsRecipeRaw();
  const prevHistory = _harnessStateGet('harnessHistory');
  const prevBusy = vm.runInContext('harnessBusy', sandbox);
  const prevStatus = sandbox._setHarnessStatus;
  const prevCreate = sandbox.createRecipeNode;
  const prevBound = sandbox._harnessBoundSid;
  const prevSid = sandbox._sessionId;
  const prevSend = sandbox.runGraphHarness;
  const prevRunNodes = sandbox.runWorkflowNodes;
  const prevCanApply = sandbox._harnessCanApply;
  const prevVersionSource = sandbox._harnessVersionSource;
  const prevGraphStateFn = sandbox._harnessGraphState;
  const prevGraphVersion = sandbox._harnessGraphVersion;
  const prevSaveHistory = sandbox._saveHarnessHistory;
  const prevReadonly = sandbox.window.PHYMATHIA_READONLY;
  const statuses = [];
  const created = [];
  let generated = 0;
  let claimed = 0;
  const gstate = { customNodes: [] };
  sandbox._setHarnessStatus = (text) => { statuses.push(String(text)); };
  sandbox.createRecipeNode = (id, draft) => {
    created.push({ id, draft });
    const nodeId = 'node-' + id;
    gstate.customNodes = gstate.customNodes.concat([{ id: nodeId }]);
    return nodeId;
  };
  sandbox.runGraphHarness = () => { generated++; };
  sandbox.runWorkflowNodes = () => { generated++; };
  // 试用现在先过 _harnessCanApply（真实现含 trial 双指纹），并捕获前后版本决定是否认领：
  // 这些链按真实同形打桩（_harnessVersionSource 返回七字段数组的 JSON 字符串），
  // 让本用例只盯「不写库/不自动生成/三道守卫」本身（认领另有专测）。
  sandbox._harnessCanApply = () => true;
  sandbox._harnessGraphState = () => gstate;
  sandbox._harnessVersionSource = state => {
    const s = state || {};
    const pick = key => (Object.prototype.hasOwnProperty.call(s, key) ? s[key] : null);
    return JSON.stringify([pick('customNodes'), pick('harnessNodeOverrides'), pick('harnessDeleted'),
      pick('connections'), pick('removedEdges'), pick('portCounts'), pick('inputPortCounts')]);
  };
  sandbox._harnessGraphVersion = () => 'v-trial-smoke';
  sandbox._saveHarnessHistory = () => { claimed++; };
  try {
    sandbox.window.PHYMATHIA_READONLY = false;
    _harnessStateSet('harnessBusy', false);
    sandbox._harnessBoundSid = () => 'sess_draft';
    sandbox._sessionId = () => 'sess_draft';
    const recipe = { ..._smokeValidRecipe(), id: 'r-trial', name: '草稿源配方' };
    const op = { op: 'create_recipe', recipe_id: 'r-trial', recipe, reason: 'x' };
    const entry = { id: 'h-trial', role: 'assistant', decision: 'pending', operations: [op], selectedOps: null, _binding: { sessionId: 'sess_draft' } };
    _lsRecipeSeed([{ ..._smokeValidRecipe(), id: 'r-existing', name: '库里已有' }]);
    const rawSeeded = _lsRecipeRaw();
    _harnessStateSet('harnessHistory', [entry]);
    // 1. 成功路径：只把草稿节点交给 createRecipeNode（真节点创建由协调补测单测），
    //    库字节不变、不调模型/工作流、状态说明「库未改变＋手动生成才产生费用」
    statuses.length = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length !== 1) throw new Error('应放置 1 个草稿节点，实际 ' + created.length);
    if (!String(created[0].id).startsWith('recipe-trial-')) throw new Error('草稿节点 id 前缀不对：' + created[0].id);
    if (created[0].draft.name !== '草稿源配方·草稿试用') throw new Error('草稿名字应带「草稿试用」后缀：' + created[0].draft.name);
    if (created[0].draft.id !== created[0].id) throw new Error('draft.id 与传入 id 不一致');
    if (!created[0].draft.generate || !created[0].draft.generate.prompt) throw new Error('草稿缺整份生成配置');
    if (op.recipe.name !== '草稿源配方') throw new Error('试用改写了操作里的草稿 payload');
    if (generated !== 0) throw new Error('试用不该自动调模型/跑工作流');
    if (_lsRecipeRaw() !== rawSeeded) throw new Error('试用写了配方库：' + _lsRecipeRaw());
    if (claimed !== 1) throw new Error('成功试用应认领并落盘历史一次，实际 ' + claimed);
    if (!statuses.some(s => s.includes('正式配方库未改变'))) throw new Error('缺「配方库未改变」交代：' + JSON.stringify(statuses));
    if (!statuses.some(s => s.includes('费用'))) throw new Error('状态未说明手动生成会调用模型产生费用');
    // 2. 忙碌守卫
    _harnessStateSet('harnessBusy', true);
    statuses.length = 0; created.length = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length) throw new Error('生成中仍放置了草稿');
    if (!statuses.some(s => s.includes('请等当前生成结束'))) throw new Error('忙碌守卫提示缺失');
    _harnessStateSet('harnessBusy', false);
    // 3. 校验守卫：非法色板
    _harnessStateSet('harnessHistory', [{ ...entry, operations: [{ ...op, recipe: { ...recipe, appearance: { palette: 'hotpink', shape: 'is-round' } } }] }]);
    statuses.length = 0; created.length = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length) throw new Error('非法草稿仍被放置');
    if (!statuses.some(s => s.includes('未通过校验'))) throw new Error('校验守卫提示缺失');
    // 4. 绑定守卫：未绑定 / 绑了别的画布
    _harnessStateSet('harnessHistory', [entry]);
    sandbox._harnessBoundSid = () => '';
    statuses.length = 0; created.length = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length) throw new Error('未绑定画布仍放置草稿');
    if (!statuses.some(s => s.includes('先打开 Φ 绑定的画布'))) throw new Error('绑定守卫提示缺失');
    sandbox._harnessBoundSid = () => 'sess_other';
    statuses.length = 0; created.length = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length) throw new Error('绑定别的画布仍放置草稿');
    // 5. 越界索引：静默无动作
    sandbox._harnessBoundSid = () => 'sess_draft';
    statuses.length = 0; created.length = 0;
    sandbox.trialHarnessRecipe(9);
    if (created.length || statuses.length) throw new Error('越界索引不该有任何动作');
    return true;
  } finally {
    sandbox.window.PHYMATHIA_READONLY = prevReadonly;
    _harnessStateSet('harnessBusy', !!prevBusy);
    sandbox.createRecipeNode = prevCreate;
    sandbox._harnessBoundSid = prevBound;
    sandbox._sessionId = prevSid;
    sandbox._setHarnessStatus = prevStatus;
    sandbox.runGraphHarness = prevSend;
    sandbox.runWorkflowNodes = prevRunNodes;
    sandbox._harnessCanApply = prevCanApply;
    sandbox._harnessVersionSource = prevVersionSource;
    sandbox._harnessGraphState = prevGraphStateFn;
    sandbox._harnessGraphVersion = prevGraphVersion;
    sandbox._saveHarnessHistory = prevSaveHistory;
    _harnessStateSet('harnessHistory', prevHistory || []);
    _lsRecipeRestore(rawBefore);
  }
});

check('试用指纹认领（创造模式优化）：扣除本次试用节点后版本相等才认领；失败/再改图都不认领', () => {
  const rawStart = _lsRecipeRaw();
  const prevHistory = _harnessStateGet('harnessHistory');
  const prevResult = vm.runInContext('harnessResult', sandbox);
  const prevBusy = vm.runInContext('harnessBusy', sandbox);
  const prevStatus = sandbox._setHarnessStatus;
  const prevCreate = sandbox.createRecipeNode;
  const prevBound = sandbox._harnessBoundSid;
  const prevSid = sandbox._sessionId;
  const prevCanApply = sandbox._harnessCanApply;
  const prevVersionSource = sandbox._harnessVersionSource;
  const prevGraphStateFn = sandbox._harnessGraphState;
  const prevGraphVersion = sandbox._harnessGraphVersion;
  const prevSaveHistory = sandbox._saveHarnessHistory;
  const prevReadonly = sandbox.window.PHYMATHIA_READONLY;
  const statuses = [];
  const created = [];
  let gstate = { customNodes: [] };
  let canApplyVerdict = true;
  let otherFieldOnCreate = false;
  let saveCalls = 0;
  sandbox._setHarnessStatus = (text) => { statuses.push(String(text)); };
  sandbox.createRecipeNode = (id, draft) => {
    created.push({ id, draft });
    const nodeId = 'node-' + id;
    // 恰好一条与返回 nodeID 同 id 的新节点（认领前提）；负例再改另一版本字段
    gstate.customNodes = (gstate.customNodes || []).concat([{ id: nodeId }]);
    if (otherFieldOnCreate) gstate.connections = [{ from: 'x', to: 'y' }];
    return nodeId;
  };
  sandbox._harnessCanApply = () => canApplyVerdict;
  sandbox._harnessGraphState = () => gstate;
  // 与真实 _harnessVersionSource 同形：七字段数组的 JSON 字符串，第 0 位是 customNodes
  sandbox._harnessVersionSource = state => {
    const s = state || {};
    const pick = key => (Object.prototype.hasOwnProperty.call(s, key) ? s[key] : null);
    return JSON.stringify([pick('customNodes'), pick('harnessNodeOverrides'), pick('harnessDeleted'),
      pick('connections'), pick('removedEdges'), pick('portCounts'), pick('inputPortCounts')]);
  };
  sandbox._harnessGraphVersion = () => 'v-trial-stub';
  sandbox._saveHarnessHistory = () => { saveCalls++; };
  try {
    sandbox.window.PHYMATHIA_READONLY = false;
    _harnessStateSet('harnessBusy', false);
    sandbox._harnessBoundSid = () => 'sess_draft';
    sandbox._sessionId = () => 'sess_draft';
    const recipe = { ..._smokeValidRecipe(), id: 'r-fp', name: '指纹配方' };
    const op = { op: 'create_recipe', recipe_id: 'r-fp', recipe, reason: 'x' };
    const entry = {
      id: 'h-fp', role: 'assistant', decision: 'pending', operations: [op], selectedOps: null,
      _binding: { sessionId: 'sess_draft', trialNodeIds: ['node-old'] },
    };
    // 1. 成功：只新增本次试用节点 → 扣除后版本相等 → 认领版本并只追加该节点
    _harnessStateSet('harnessHistory', [entry]);
    _harnessStateSet('harnessResult', { _binding: null });
    canApplyVerdict = true; otherFieldOnCreate = false;
    statuses.length = 0; created.length = 0; saveCalls = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length !== 1) throw new Error('成功路径应放置 1 个草稿节点，实际 ' + created.length);
    const nodeId1 = 'node-' + created[0].id;
    const hist1 = _harnessStateGet('harnessHistory')[0];
    if (hist1._binding.trialGraphVersion !== 'v-trial-stub') {
      throw new Error('成功试用未认领 trialGraphVersion：' + JSON.stringify(hist1._binding));
    }
    if (JSON.stringify(hist1._binding.trialNodeIds) !== JSON.stringify(['node-old', nodeId1])) {
      throw new Error('trialNodeIds 应只在原清单后追加本次节点：' + JSON.stringify(hist1._binding.trialNodeIds));
    }
    if (saveCalls !== 1) throw new Error('认领后应落盘历史一次，实际 ' + saveCalls);
    const result1 = _harnessStateGet('harnessResult');
    if (JSON.stringify(result1 && result1._binding) !== JSON.stringify(hist1._binding)) {
      throw new Error('harnessResult._binding 未同步认领');
    }
    if (!statuses.some(s => s.includes('正式配方库未改变'))) throw new Error('缺成功状态：' + JSON.stringify(statuses));
    if (_lsRecipeRaw() !== rawStart) throw new Error('试用认领写了配方库');
    // 1b. 画布此前没有 customNodes 键（原始第 0 位是 null）：扣除后第 0 位保留 null，仍应认领
    gstate = {};
    _harnessStateSet('harnessHistory', [entry]);
    statuses.length = 0; created.length = 0; saveCalls = 0;
    sandbox.trialHarnessRecipe(0);
    const histB = _harnessStateGet('harnessHistory')[0];
    if (histB._binding.trialGraphVersion !== 'v-trial-stub' || saveCalls !== 1) {
      throw new Error('无 customNodes 键的画布应照常认领：' + JSON.stringify(histB._binding));
    }
    // 2. _harnessCanApply 拒绝（严格 _binding/双指纹不符）：不放节点、不认领、不落盘
    canApplyVerdict = false;
    _harnessStateSet('harnessHistory', [entry]);
    statuses.length = 0; created.length = 0; saveCalls = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length) throw new Error('_harnessCanApply 拒绝后仍放置了草稿');
    const hist2 = _harnessStateGet('harnessHistory')[0];
    if (Object.prototype.hasOwnProperty.call(hist2._binding, 'trialGraphVersion')) throw new Error('被拒后不该认领版本');
    if (JSON.stringify(hist2._binding.trialNodeIds) !== JSON.stringify(['node-old'])) throw new Error('被拒后不该追加 trialNodeIds');
    if (saveCalls !== 0) throw new Error('被拒后不该落盘');
    // 3. 试用期间其他版本字段也变了（扣掉本次节点后仍不等）：照常放节点但不认领
    canApplyVerdict = true; otherFieldOnCreate = true;
    _harnessStateSet('harnessHistory', [entry]);
    statuses.length = 0; created.length = 0; saveCalls = 0;
    sandbox.trialHarnessRecipe(0);
    if (created.length !== 1) throw new Error('再改图时应照常放草稿节点，实际 ' + created.length);
    const hist3 = _harnessStateGet('harnessHistory')[0];
    if (Object.prototype.hasOwnProperty.call(hist3._binding, 'trialGraphVersion')) {
      throw new Error('扣除本次节点后版本仍变化，不该认领 trialGraphVersion');
    }
    if (JSON.stringify(hist3._binding.trialNodeIds) !== JSON.stringify(['node-old'])) {
      throw new Error('不该追加 trialNodeIds：' + JSON.stringify(hist3._binding.trialNodeIds));
    }
    if (saveCalls !== 0) throw new Error('未认领不该落盘，实际 ' + saveCalls);
    if (!statuses.some(s => s.includes('正式配方库未改变'))) throw new Error('放置成功状态仍应给出（只是不认领）');
    return true;
  } finally {
    sandbox.window.PHYMATHIA_READONLY = prevReadonly;
    _harnessStateSet('harnessBusy', !!prevBusy);
    sandbox._harnessCanApply = prevCanApply;
    sandbox._harnessVersionSource = prevVersionSource;
    sandbox._harnessGraphState = prevGraphStateFn;
    sandbox._harnessGraphVersion = prevGraphVersion;
    sandbox._saveHarnessHistory = prevSaveHistory;
    sandbox.createRecipeNode = prevCreate;
    sandbox._harnessBoundSid = prevBound;
    sandbox._sessionId = prevSid;
    sandbox._setHarnessStatus = prevStatus;
    _harnessStateSet('harnessHistory', prevHistory || []);
    sandbox.__smokeHarnessTmp = prevResult;
    vm.runInContext('harnessResult = __smokeHarnessTmp', sandbox);
    delete sandbox.__smokeHarnessTmp;
    _lsRecipeRestore(rawStart);
  }
});

check('草稿试用入口渲染（创造模式优化）：可编辑的配方行出现试用按钮、标题写明不保存与费用', () => {
  const row = sandbox._harnessOpRowHtml;
  if (typeof row !== 'function') throw new Error('_harnessOpRowHtml 未挂 vm 全局');
  const op = { op: 'create_recipe', recipe_id: 'r-x', recipe: { ..._smokeValidRecipe(), id: 'r-x' }, reason: 'r' };
  const html = String(row(op, 0, [op], true, null, false));
  if (!html.includes('trialHarnessRecipe(0)')) throw new Error('配方行缺试用入口：' + html);
  if (!html.includes('草稿试用')) throw new Error('试用按钮文案缺失');
  if (!/title="[^"]*费用[^"]*"/.test(html)) throw new Error('试用按钮标题未说明费用：' + html);
  if (!html.includes('不保存配方')) throw new Error('试用按钮标题未说明不落库：' + html);
  const nodeOp = { op: 'create_node', kind: 'ground', label: 'x', reason: 'r' };
  const nodeHtml = String(row(nodeOp, 0, [nodeOp], true, null, false));
  if (nodeHtml.includes('trialHarnessRecipe')) throw new Error('非配方 op 不该出试用入口');
  const lockedHtml = String(row(op, 0, [op], false, null, false));
  if (lockedHtml.includes('trialHarnessRecipe')) throw new Error('不可编辑行不该出试用入口');
  return true;
});

check('草稿节点真实落地（协调补测）：createRecipeNode(draft.id, draft) 内嵌快照、入图不写配方库', () => {
  const rawBefore = _lsRecipeRaw();
  const prevGraphState = sandbox._graphState;
  const prevSaveState = sandbox._saveGraphState;
  const prevPushUndo = sandbox._pushGraphUndo;
  const prevRender = sandbox.renderGraphCanvas;
  const prevClose = sandbox.closeAddBlankNodeModal;
  const prevToast = sandbox.toastMsg;
  let state = { customNodes: [] };
  const calls = { save: 0, undo: 0, render: 0, close: 0 };
  const toasts = [];
  sandbox._graphState = () => state;
  sandbox._saveGraphState = (next) => { calls.save++; state = next; };
  sandbox._pushGraphUndo = () => { calls.undo++; };
  sandbox.renderGraphCanvas = () => { calls.render++; };
  sandbox.closeAddBlankNodeModal = () => { calls.close++; };
  sandbox.toastMsg = (msg) => { toasts.push(String(msg)); };
  try {
    _lsRecipeSeed([]);
    const rawSeeded = _lsRecipeRaw();
    const draft = { ..._smokeValidRecipe(), id: 'recipe-trial-node-1', name: '错题复盘·草稿试用' };
    const returnedId = sandbox.createRecipeNode(draft.id, draft);
    const nodes = state.customNodes || [];
    if (nodes.length !== 1) throw new Error('应落 1 个节点，实际 ' + nodes.length);
    const node = nodes[0];
    if (!returnedId || returnedId !== node.id) throw new Error('createRecipeNode 应回节点 id（trial 认领靠它）：' + returnedId);
    if (node.recipeId !== draft.id) throw new Error('节点 recipeId 未指向草稿：' + node.recipeId);
    if (!node.recipe || node.recipe.name !== '错题复盘·草稿试用') throw new Error('节点缺内嵌配方快照');
    if (!node.recipe.generate || node.recipe.generate.prompt !== draft.generate.prompt) throw new Error('内嵌快照缺生成配置');
    if (!node.recipe.ports || node.recipe.ports.static.length !== 2) throw new Error('内嵌快照缺出口配置');
    if (node.kind !== 'module') throw new Error('module 底座应落 kind=module，实际 ' + node.kind);
    if (calls.save !== 1 || calls.render !== 1 || calls.close !== 1) throw new Error('收尾动作未按预期各一次：' + JSON.stringify(calls));
    if (calls.undo !== 1) throw new Error('未记一次撤销点');
    if (toasts.length) throw new Error('不该有报错提示：' + JSON.stringify(toasts));
    if (_lsRecipeRaw() !== rawSeeded) throw new Error('真实节点函数改写了配方库');
    if (sandbox.window.getUserRecipes().some(item => item.id === draft.id)) throw new Error('草稿 id 进了配方库');
    // 负例：库无此 id 且未带草稿 → 提示不存在、不入图、不回 id
    const missingId = sandbox.createRecipeNode('recipe-missing');
    if (missingId) throw new Error('建节点失败不该回 id：' + missingId);
    if ((state.customNodes || []).length !== 1) throw new Error('不存在的配方不该建节点');
    if (!toasts.some(t => t.includes('配方不存在'))) throw new Error('缺「配方不存在」提示：' + JSON.stringify(toasts));
    return true;
  } finally {
    sandbox._graphState = prevGraphState;
    sandbox._saveGraphState = prevSaveState;
    sandbox._pushGraphUndo = prevPushUndo;
    sandbox.renderGraphCanvas = prevRender;
    sandbox.closeAddBlankNodeModal = prevClose;
    sandbox.toastMsg = prevToast;
    _lsRecipeRestore(rawBefore);
  }
});
check('配方实例落地映射（创造模式优化）：_newHarnessNode 按 base.kind 映射 note/manual/question，普通 kind 不变', () => {
  const rawBefore = _lsRecipeRaw();
  try {
    const mk = (id, name, baseKind) => ({ ..._smokeValidRecipe(), id, name, base: { kind: baseKind } });
    _lsRecipeSeed([
      mk('r-note', '手填总结配方', 'note'),
      mk('r-manual', '手填回答配方', 'manual'),
      mk('r-question', '问题配方', 'question'),
      mk('r-module', 'AI 模块配方', 'module'),
    ]);
    const pos = { x: 0, y: 0 };
    // note：不落 op.kind=module，kind 保持 note（手填类）
    const noteNode = sandbox._newHarnessNode('n-note', { kind: 'module', label: 'x', recipe_id: 'r-note' }, pos);
    if (noteNode.kind !== 'note') throw new Error('note 底座应映射 kind=note，实际 ' + noteNode.kind);
    if (noteNode.manual !== true) throw new Error('note 配方实例应 manual=true');
    if (noteNode.recipeId !== 'r-note' || !noteNode.recipe || noteNode.recipe.name !== '手填总结配方') {
      throw new Error('note 实例缺内嵌快照');
    }
    // manual：与 createRecipeNode 的 kindMap 同款 → answer 且 manual
    const manualNode = sandbox._newHarnessNode('n-manual', { kind: 'module', label: 'x', recipe_id: 'r-manual' }, pos);
    if (manualNode.kind !== 'answer') throw new Error('manual 底座应映射 kind=answer，实际 ' + manualNode.kind);
    if (manualNode.manual !== true) throw new Error('manual 配方实例应 manual=true');
    // question → user，且不是手填
    const questionNode = sandbox._newHarnessNode('n-question', { kind: 'module', label: 'x', recipe_id: 'r-question' }, pos);
    if (questionNode.kind !== 'user') throw new Error('question 底座应映射 kind=user，实际 ' + questionNode.kind);
    if (questionNode.manual !== false) throw new Error('question 配方实例应 manual=false');
    // module 底座保持 module
    const moduleNode = sandbox._newHarnessNode('n-module', { kind: 'module', label: 'x', recipe_id: 'r-module' }, pos);
    if (moduleNode.kind !== 'module') throw new Error('module 底座应保持 module，实际 ' + moduleNode.kind);
    // 无配方：op.kind 原样；库中无此 id：回落 op.kind 且不带快照
    const plain = sandbox._newHarnessNode('n-plain', { kind: 'human_note', label: 'y' }, pos);
    if (plain.kind !== 'human_note' || plain.recipeId || plain.recipe) throw new Error('无配方 op 不该改 kind/挂快照');
    const missing = sandbox._newHarnessNode('n-missing', { kind: 'summary', label: 'z', recipe_id: 'r-not-in-lib' }, pos);
    if (missing.kind !== 'summary' || missing.recipeId || missing.recipe) throw new Error('库中无此配方应回落 op.kind 且不带快照');
    return true;
  } finally {
    _lsRecipeRestore(rawBefore);
  }
});

check('应用守卫（创造模式优化）：原版本/trial 版本放行，改图或配方库变化拒绝，视图与时间戳不误挡', () => {
  const rawBefore = _lsRecipeRaw();
  const prevGetState = sandbox.window.getGraphState;
  const prevGetSid = sandbox.window.getCurrentSessionId;
  const prevStatus = sandbox._setHarnessStatus;
  const statuses = [];
  let gstate = { customNodes: [{ id: 'n1' }], connections: [] };
  sandbox.window.getGraphState = () => gstate;
  sandbox.window.getCurrentSessionId = () => 'sess_apply';
  sandbox._setHarnessStatus = (text, kind) => { statuses.push(String(text) + '|' + (kind || '')); };
  try {
    const can = binding => sandbox._harnessCanApply(binding);
    const vNow = sandbox._harnessGraphVersion('sess_apply');
    // 1. 正常原版本放行；平移/缩放/坐标/时间戳等视图字段不进指纹，不误挡
    statuses.length = 0;
    if (can({ sessionId: 'sess_apply', graphVersion: vNow }) !== true) throw new Error('原版本应放行');
    if (statuses.length) throw new Error('放行不该出错误态：' + JSON.stringify(statuses));
    gstate = {
      customNodes: [{ id: 'n1' }], connections: [],
      pan: { x: 999, y: -5 }, zoom: 2.4, positions: { n1: { x: 1, y: 2 } }, focus: 'n1', updatedAt: 99999,
    };
    if (sandbox._harnessGraphVersion('sess_apply') !== vNow) throw new Error('视图字段不该进图指纹');
    if (can({ sessionId: 'sess_apply', graphVersion: vNow }) !== true) throw new Error('仅视图变化不该误挡');
    gstate = { customNodes: [{ id: 'n1' }], connections: [] };
    // 2. trial 版本放行：画布恰多了用户自己放的试用节点（真实指纹）
    gstate = { customNodes: [{ id: 'n1' }, { id: 'trial-1' }], connections: [] };
    const vTrial = sandbox._harnessGraphVersion('sess_apply');
    if (vTrial === vNow) throw new Error('种子自检：加试用节点应改变指纹');
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, trialGraphVersion: vTrial, trialNodeIds: ['trial-1'] }) !== true) {
      throw new Error('trial 版本应放行');
    }
    // 2b. trialNodeIds 为空：不认 trial 指纹
    statuses.length = 0;
    if (can({ sessionId: 'sess_apply', trialGraphVersion: vTrial, trialNodeIds: [] }) !== false) throw new Error('trialNodeIds 空不该放行');
    if (!statuses.some(s => s.includes('画布或会话已变化'))) throw new Error('缺画布变化提示');
    // 3. 试用后又被改图 → 拒绝
    gstate = { customNodes: [{ id: 'n1' }, { id: 'trial-1' }, { id: 'other' }], connections: [] };
    statuses.length = 0;
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, trialGraphVersion: vTrial, trialNodeIds: ['trial-1'] }) !== false) {
      throw new Error('试用后另改图应拒绝');
    }
    if (!statuses.some(s => s.includes('画布或会话已变化'))) throw new Error('缺画布变化提示');
    // 3b. 删掉试用节点、指纹回到 graphVersion → 放行
    gstate = { customNodes: [{ id: 'n1' }], connections: [] };
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, trialGraphVersion: vTrial, trialNodeIds: ['trial-1'] }) !== true) {
      throw new Error('删掉试用节点回到原指纹应放行');
    }
    // 4. recipeVersion：内容没变、仅 updatedAt/库顺序变化不误挡；内容改了才拒绝
    const mk = (id, name, updatedAt) => ({ ..._smokeValidRecipe(), id, name, updatedAt });
    _lsRecipeSeed([mk('r-a', '库A', 1000), mk('r-b', '库B', 2000)]);
    const rvA = sandbox._harnessRecipeVersion();
    _lsRecipeSeed([mk('r-b', '库B', 99000), mk('r-a', '库A', 55000)]); // 顺序颠倒＋updatedAt 变
    const rvB = sandbox._harnessRecipeVersion();
    if (rvA !== rvB) throw new Error('配方时间戳/库顺序不该进版本指纹');
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, recipeVersion: rvA }) !== true) throw new Error('仅时间戳/顺序变化不该误挡');
    _lsRecipeSeed([mk('r-a', '库A2', 1000), mk('r-b', '库B', 2000)]); // 内容真变了
    const rvC = sandbox._harnessRecipeVersion();
    if (rvC === rvA) throw new Error('种子自检：改配方内容应改变版本');
    statuses.length = 0;
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, recipeVersion: rvB }) !== false) throw new Error('配方库变化应拒绝');
    if (!statuses.some(s => s.includes('配方库已变化'))) throw new Error('缺配方库变化提示：' + JSON.stringify(statuses));
    if (can({ sessionId: 'sess_apply', graphVersion: vNow, recipeVersion: rvC }) !== true) throw new Error('配方库版本一致应放行');
    // 5. 会话不符 / 无 binding 拒绝
    statuses.length = 0;
    if (can({ sessionId: 'sess_other', graphVersion: vNow }) !== false) throw new Error('别的画布应拒绝');
    if (can(null) !== false) throw new Error('无 binding 应拒绝');
    if (!statuses.some(s => s.includes('画布或会话已变化'))) throw new Error('缺画布变化提示');
    return true;
  } finally {
    sandbox.window.getGraphState = prevGetState;
    sandbox.window.getCurrentSessionId = prevGetSid;
    sandbox._setHarnessStatus = prevStatus;
    _lsRecipeRestore(rawBefore);
  }
});
check('请求模式/目标锁定（创造模式优化）：opts 优先、空目标显式不指定、不绑图空快照同口径', () => {
  const rawBefore = _lsRecipeRaw();
  const targetEl = { value: 'r-dom' };
  const prevDom = _domStub({ graphHarnessRecipeTarget: targetEl });
  try {
    _lsRecipeSeed([
      { ..._smokeValidRecipe(), id: 'r-lock', name: '锁定配方' },
      { ..._smokeValidRecipe(), id: 'r-dom', name: '面板配方' },
    ]);
    // 解析器：opts 显式优先；未传回落面板当前模式；空串回落（不误当锁定）
    if (sandbox._harnessResolveRequestMode({ mode: 'preset' }) !== 'preset') throw new Error('opts.mode 未优先');
    const modeBefore = sandbox.window._harnessMode();
    sandbox.window.chooseHarnessMode('chat');
    try {
      if (sandbox._harnessResolveRequestMode({}) !== 'chat') throw new Error('未传 mode 应回落面板当前模式');
      if (sandbox._harnessResolveRequestMode({ mode: '' }) !== 'chat') throw new Error('空 mode 应回落当前模式');
    } finally { sandbox.window.chooseHarnessMode(modeBefore); }
    if (sandbox._harnessResolveRecipeTargetId({ recipeTargetId: '' }) !== '') throw new Error('显式空目标应原样返回空串（不读 DOM）');
    if (sandbox._harnessResolveRecipeTargetId({ recipeTargetId: 'r-lock' }) !== 'r-lock') throw new Error('显式目标未优先');
    if (sandbox._harnessResolveRecipeTargetId(null) !== 'r-dom') throw new Error('未传目标应读面板当前选择');
    // 不绑图的空快照同口径：preset 才注入；显式空目标不读 DOM；chat 不注入
    const locked = sandbox._emptyHarnessSnapshot({ mode: 'preset', recipeTargetId: 'r-lock' });
    if (!locked.nodes || locked.nodes.length !== 0) throw new Error('空快照不该带图内容');
    if (!locked.recipe_detail || locked.recipe_detail.id !== 'r-lock') throw new Error('preset＋显式目标应注入目标配方');
    const noTarget = sandbox._emptyHarnessSnapshot({ mode: 'preset', recipeTargetId: '' });
    if (noTarget.recipe_detail) throw new Error('显式空目标＝不指定，不该回读 DOM 注入 r-dom');
    const chat = sandbox._emptyHarnessSnapshot({ mode: 'chat', recipeTargetId: 'r-lock' });
    if (chat.recipe_detail) throw new Error('chat 相位不该注入配方上下文');
    return true;
  } finally {
    _domRestore(prevDom);
    _lsRecipeRestore(rawBefore);
  }
});
// ===== 配方节点卡片配色（2026-10-09 用户验收：与内置节点只差颜色）=====
// 静态是唯一可行口径：冒烟沙箱执行 app.js 但不跑 CSS，与「设计尺子」「玻璃载体」同法读源。
check('配方节点卡片配色：与内置模块同款 4px 彩框＋彩色渐变＋彩色辉光，颜色取 --node-attr', () => {
  const css = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
  const m = css.match(/\[data-theme="dark"\] (\.graph-node\.graph-attr-recipe[^{]*)\{([^}]*)\}/);
  if (!m) throw new Error('配方节点卡片配色规则缺失（graph-attr-recipe）——配方卡会退回 1px 白描边的近黑卡');
  const [, selector, block] = m;
  if (!/border-color:\s*var\(--node-attr\)/.test(block)) throw new Error('配方卡边框未取配方颜色 var(--node-attr)');
  if (!/border-width:\s*4px/.test(block) || !/border-left-width:\s*7px/.test(block)) {
    throw new Error('配方卡缺与内置模块同款的 4px 彩框（左 7px）');
  }
  if (!/--graph-bubble-start:\s*color-mix\(in srgb, var\(--node-attr\)/.test(block)) throw new Error('配方卡缺彩色渐变起点');
  if (!/--graph-bubble-glow:\s*color-mix\(in srgb, var\(--node-attr\)/.test(block)) throw new Error('配方卡缺彩色辉光');
  if (!css.includes('[data-theme="light"] .graph-node.graph-attr-recipe')) throw new Error('配方卡缺浅色主题档');
  // 从配方端口拖出的草稿小卡要保持轻量样式，规则必须排除它
  if (!selector.includes(':not(.graph-node-draft)')) throw new Error('配方卡规则应排除 .graph-node-draft（草稿小卡另样）');
  return true;
});
// ===== T263 端口分类体系 v2：具名输入端口与内容类型 =====
check('配方端口分类 v2：输入端口 normalize/校验/出口类型推导/画布契约（T263）', () => {
  const w = sandbox.window;
  if (!Array.isArray(w.RECIPE_PORT_TYPES) || w.RECIPE_PORT_TYPES.join(',') !== 'text,formula,diagram,html') {
    throw new Error('RECIPE_PORT_TYPES 枚举应是 text/formula/diagram/html');
  }
  const norm = w.normalizeRecipeInput({
    name: '矢量合成', base: { kind: 'module' },
    generate: { prompt: '合成两个力' },
    ports: {
      static: [{ label: '合力讲解', drag_form: 'draft', type: 'text' }, { label: '示意图', drag_form: 'draft', type: 'diagram' }],
      inputs: [{ label: '力一', type: 'text' }, { label: '力二', type: '' }, { label: '  ', type: 'html' }, '垃圾项'],
    },
  });
  if (JSON.stringify(norm.ports.inputs) !== JSON.stringify([{ label: '力一', type: 'text' }, { label: '力二', type: '' }])) {
    throw new Error('具名输入口归一化错误：' + JSON.stringify(norm.ports.inputs));
  }
  if (norm.ports.static[0].type !== 'text' || norm.ports.static[1].type !== 'diagram') throw new Error('出口 type 未保留');
  const noType = w.normalizeRecipeInput({ name: '无类型', base: { kind: 'module' }, generate: { prompt: 'x' }, ports: { static: [{ label: '追问', drag_form: 'draft' }] } });
  if ('type' in noType.ports.static[0]) throw new Error('未声明 type 的出口不得设 type 键（两侧对拍同形）');
  const legacy = w.normalizeRecipeInput({ name: '旧稿', base: { kind: 'module' }, generate: { prompt: 'x' }, ports: { static: [], inputs: 1 } });
  if (legacy.ports.inputs) throw new Error('旧设计稿数字型 inputs 应剥除');
  const base = { name: '矢量合成', base: { kind: 'module' }, generate: { prompt: 'x' }, appearance: { palette: 'amber' } };
  const dup = w.validateRecipe({ ...base, ports: { static: [{ label: '追问', drag_form: 'draft' }], inputs: [{ label: '力一', type: '' }, { label: '力一', type: 'text' }] } }, []);
  if (dup.ok || !dup.errors.some(e => e.includes('输入端口名字重复'))) throw new Error('输入口重名应拒绝');
  const badType = w.validateRecipe({ ...base, ports: { static: [{ label: '追问', drag_form: 'draft' }], inputs: [{ label: '速度', type: 'number' }] } }, []);
  if (badType.ok || !badType.errors.some(e => e.includes('类型不合法'))) throw new Error('输入口类型枚举外应拒绝');
  const badOut = w.validateRecipe({ ...base, ports: { static: [{ label: '追问', drag_form: 'draft', type: 'quiz' }] } }, []);
  if (badOut.ok || !badOut.errors.some(e => e.includes('类型不合法'))) throw new Error('出口类型枚举外应拒绝');
  if (w._recipePortTypeForContent('mermaid') !== 'diagram' || w._recipePortTypeForContent('html_iframe') !== 'html' || w._recipePortTypeForContent('markdown') !== 'text') {
    throw new Error('出口类型按载体推导口径错误');
  }
  const node = { recipeId: 'r1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } } };
  if (w._recipeInputPorts(node).length !== 1 || w._recipeInputPorts({ recipeId: 'r2', recipe: { name: '旧' } }).length !== 0) {
    throw new Error('_recipeInputPorts 快照读取口径错误（无声明应回落空表）');
  }
  // 画布源码契约：连线全放开（任意互联、仅禁自连；配方/知识点任意来源是其子集）与具名输入口渲染/喂料分路的插点在位
  const renderSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
  if (!renderSrc.includes('fromNode.id !== toNode.id')) throw new Error('_canConnect 应只保留自连拦截（任意互联）');
  if (!renderSrc.includes('graph-port-type')) throw new Error('输入口缺类型徽标 DOM');
  if (!renderSrc.includes('_adoptedOutputPortMeta') || !renderSrc.includes('graphView.edges.find')) {
    throw new Error('输出口「待命名」态派生函数缺失（T266）');
  }
  const promptSrc = fs.readFileSync('src/static/js/graph-workflow-prompt.js', 'utf8');
  if (!promptSrc.includes('input_port')) throw new Error('喂料分路缺 input_port 标注');
  const applySrc = fs.readFileSync('src/static/js/harness-apply.js', 'utf8');
  if (!applySrc.includes('_nodeBaseInputPortCount')) throw new Error('harness add_edge 未按配方声明数分配附加口');
  return true;
});

check('输出端口「待命名」态（T266）：匿名附加口未连线空白、连线后继承输入口名字与类型、断开回落；基本口不参与', () => {
  // 沙箱 document 是宽松代理，escapeHtml 的 innerHTML 拼接会被 ToPrimitive 成 0——
  // 沿用 P1 边界用例的恒等替换口径，断言送进 DOM 的标签原文
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    // physics 模块默认 1 个「追问」口；portCounts=2 撑出 1 个匿名附加口 out-1（待命名态候选）
    const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, recipeId: '', timestamp: 1 };
    const state = { portCounts: { m1: 2 }, inputPortCounts: {} };
    const recipeNode = { id: 'r1', kind: 'module', recipeId: 'rec1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } }, messageIndex: -1, timestamp: 2 };
    const userNode = { id: 'u1', kind: 'user', branchType: 'followup', messageIndex: -1, timestamp: 3, isRoot: false };
    const setView = (edges, nodeById) => vm.runInContext(
      'graphView.edges = ' + JSON.stringify(edges) + '; graphView.nodeById = ' + JSON.stringify(nodeById) + ';', sandbox);

    // 1. 未连线：附加口显示「待命名」并挂置灰类；基本口「追问」保持原名、不参与继承
    setView([], {});
    let html = String(sandbox._renderOutputPorts(moduleNode, [], state));
    if (!html.includes('>待命名</span>')) throw new Error('未连线的附加输出口应显示「待命名」');
    if (!html.includes('graph-port-label-blank')) throw new Error('待命名口缺置灰类 graph-port-label-blank');
    if (!html.includes('>追问</span>')) throw new Error('基本输出口「追问」应保持原名');
    if (html.includes('graph-port-type')) throw new Error('待命名口不应有类型徽标');

    // 2. 连到配方节点的具名输入口（力一/text）：输出口采用该口的名字＋内容类型徽标
    setView([{ from: 'm1', fromPort: 'out-1', to: 'r1', toPort: 'in-0' }], { r1: recipeNode });
    html = String(sandbox._renderOutputPorts(moduleNode, [], state));
    if (!html.includes('>力一</span>')) throw new Error('附加输出口未继承具名输入口的 label');
    if (!html.includes('<span class="graph-port-type" data-port-type="text">文本</span>')) throw new Error('附加输出口未继承输入口 type 徽标');
    if (html.includes('graph-port-label-blank')) throw new Error('已连线口不应再空白');
    if (!html.includes('>追问</span>')) throw new Error('连线后基本口「追问」仍应保持原名');

    // 3. 连到匿名输入口（user＝问题节点，基础口叫「追问」）：继承标签文本、无类型徽标
    //    （继承词与 physics 基本口「追问」同词，故计 2 处：基本口＋继承来的附加口）
    setView([{ from: 'm1', fromPort: 'out-1', to: 'u1', toPort: 'in-0' }], { u1: userNode });
    html = String(sandbox._renderOutputPorts(moduleNode, [], state));
    if (html.split('>追问</span>').length - 1 !== 2) throw new Error('匿名输出口应继承问题节点输入口的品类标签「追问」');
    if (html.includes('graph-port-type')) throw new Error('匿名输入口无类型，输出口不应挂徽标');

    // 4. 断开即回空白（不新增持久化字段，身份纯由连线派生）
    setView([], {});
    html = String(sandbox._renderOutputPorts(moduleNode, [], state));
    if (!html.includes('graph-port-label-blank') || !html.includes('>待命名</span>')) throw new Error('断开后应回空白');
    if (html.includes('>力一</span>')) throw new Error('断开后不应残留继承名');

    // 5. source 节点的匿名附加口同属待命名族；旧版条目（知识点形状）已不再出口
    const sourceNode = { id: 's1', kind: 'source', items: [{ title: '导数' }], messageIndex: -1, timestamp: 4 };
    html = String(sandbox._renderOutputPorts(sourceNode, [], { portCounts: { s1: 1 }, inputPortCounts: {} }));
    if (html.includes('>导数</span>')) throw new Error('旧输入条目不应再出口（知识点链路已退役）');
    if (!html.includes('graph-port-label-blank')) throw new Error('source 附加输出口应空白');
  } finally {
    sandbox.escapeHtml = realEsc;
    vm.runInContext('graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

check('T266 追补（真机缺口）：连线/断线/删边必须触发整画布重渲染，「待命名」口改名才实时可见', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  let renderCalls = 0;
  sandbox.renderGraphCanvas = () => { renderCalls += 1; };
  const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, recipeId: '', timestamp: 1 };
  const recipeNode = { id: 'r1', kind: 'module', recipeId: 'rec1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } }, messageIndex: -1, timestamp: 2 };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: { m1: 2 }, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t266_live';
  vm.runInContext('graphView.nodes = [' + JSON.stringify(moduleNode) + ',' + JSON.stringify(recipeNode) + '];'
    + 'graphView.nodeById = { m1: graphView.nodes[0], r1: graphView.nodes[1] }; graphView.defaultEdges = [];', sandbox);
  try {
    // 1. 建边（匿名附加口 out-1 → 配方具名输入口）：改了「待命名」继承身份，必须全量重渲染
    sandbox._connectPorts('m1', 'out-1', 'r1', 'in-0');
    if (renderCalls !== 1) throw new Error('连线后应触发 1 次整画布重渲染，实际 ' + renderCalls);
    const edge = (mem.connections || []).find(c => c.from === 'm1' && (c.fromPort || 'out-0') === 'out-1');
    if (!edge || edge.to !== 'r1') throw new Error('连线未落 state.connections');
    // 2. 断线（拖走输入口的线）：继承口回「待命名」同样依赖重渲染
    sandbox._disconnectInputPort('r1', 'in-0');
    if (renderCalls !== 2) throw new Error('断线后应再触发 1 次重渲染，实际 ' + renderCalls);
    if ((mem.connections || []).some(c => c.to === 'r1')) throw new Error('断线未删 custom 边');
    // 3. 删边（双击删除路径）：同族缺口
    vm.runInContext('graphView.edges = [{ from: "m1", fromPort: "out-1", to: "r1", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    sandbox._removeGraphEdge(sandbox._edgeKey({ from: 'm1', fromPort: 'out-1', to: 'r1', toPort: 'in-0', type: 'custom', custom: true }));
    if (renderCalls !== 3) throw new Error('删边后应再触发 1 次重渲染，实际 ' + renderCalls);
  } finally {
    sandbox.renderGraphCanvas = realRender;
    sandbox.escapeHtml = realEsc;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('T266 手动命名（渲染）：双击起名覆盖派生名、类型仍随连线、未连线也显示、具名口不开放改名', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  const prevGet = sandbox.window.getGraphState, prevSid = sandbox.window.getCurrentSessionId;
  // r1：配方节点，声明 in-0「力一/text」＋ inputPortCounts 撑出附加 in-1（手动名挂附加段）
  const recipeNode = { id: 'r1', kind: 'module', recipeId: 'rec1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } }, messageIndex: -1, timestamp: 2 };
  const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 1 };
  const state = () => ({ portCounts: { m1: 2 }, inputPortCounts: { r1: 1 }, inputPortNames: { r1: { 'in-1': '力学材料' } } });
  sandbox.window.getGraphState = () => state();
  sandbox.window.getCurrentSessionId = () => 'sess_t266_name';
  vm.runInContext('graphView.edges = []; graphView.nodeById = { r1: null, m1: null };', sandbox);
  try {
    // 1. 已连线＋手动名：标签用手动名、tooltip 标注手动命名、双击属性只挂附加口
    vm.runInContext('graphView.edges = [{ from: "m1", fromPort: "out-1", to: "r1", toPort: "in-1" }];', sandbox);
    let html = String(sandbox._renderInputPorts(recipeNode, state()));
    if (!html.includes('>力学材料</span>')) throw new Error('手动名应覆盖派生名显示');
    if (!html.includes('（手动命名）')) throw new Error('手动名口 tooltip 应标注「（手动命名）」');
    if ((html.split('data-act="port-rename"').length - 1) !== 1) throw new Error('双击改名属性只应挂在附加口（in-1，516 后走 data-act）');
    if (!html.includes('>力一</span>') || !html.includes('data-port-type="text"')) throw new Error('具名口「力一」应保持原名与类型徽标');

    // 2. 未连线：手动名仍然显示（名字是用户意图，不依赖连线）
    vm.runInContext('graphView.edges = [];', sandbox);
    html = String(sandbox._renderInputPorts(recipeNode, state()));
    if (!html.includes('>力学材料</span>')) throw new Error('未连线的手动名也应显示');

    // 3. 撤掉手动名（inputPortNames 清空）：回到派生口径，手动 tooltip 消失
    const bare = () => ({ portCounts: { m1: 2 }, inputPortCounts: { r1: 1 }, inputPortNames: {} });
    sandbox.window.getGraphState = bare;
    vm.runInContext('graphView.edges = [{ from: "m1", fromPort: "out-1", to: "r1", toPort: "in-1" }];', sandbox);
    html = String(sandbox._renderInputPorts(recipeNode, bare()));
    if (html.includes('>力学材料</span>')) throw new Error('清空手动名后不应残留');
    if (html.includes('（手动命名）')) throw new Error('非手动口不应带「（手动命名）」tooltip');
  } finally {
    sandbox.escapeHtml = realEsc;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

check('T266 手动命名（graphRenameInputPort）：写入/清空即撤销/同值不动/具名口越界拒绝', () => {
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const prevPrompt = sandbox.window.prompt;
  const realRender = sandbox.renderGraphCanvas;
  let renderCalls = 0;
  sandbox.renderGraphCanvas = () => { renderCalls += 1; };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: { r1: 2 }, inputPortNames: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t266_rename';
  const recipeNode = { id: 'r1', kind: 'module', recipeId: 'rec1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } }, messageIndex: -1, timestamp: 2 };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(recipeNode) + ']; graphView.nodeById = { r1: graphView.nodes[0] };', sandbox);
  let promptCalls = 0;
  try {
    sandbox.window.prompt = (msg, def) => { promptCalls += 1; return '力学上游'; };
    sandbox.graphRenameInputPort('r1', 1);
    if (!mem.inputPortNames || !mem.inputPortNames.r1 || mem.inputPortNames.r1['in-1'] !== '力学上游') throw new Error('改名应写入 state.inputPortNames');
    if (renderCalls !== 1) throw new Error('改名后应重渲染');
    // 同值提交：不动（不推撤销、不重渲染）
    sandbox.window.prompt = () => '力学上游';
    sandbox.graphRenameInputPort('r1', 1);
    if (renderCalls !== 1) throw new Error('同值提交不应触发保存');
    // 留空＝撤销手动名，回派生口径
    sandbox.window.prompt = () => '   ';
    sandbox.graphRenameInputPort('r1', 1);
    if (mem.inputPortNames.r1 && mem.inputPortNames.r1['in-1']) throw new Error('留空应删除手动名');
    // 具名口（in-0 声明段）拒绝：不弹 prompt
    sandbox.window.prompt = () => { promptCalls += 1; return '越权名'; };
    sandbox.graphRenameInputPort('r1', 0);
    if (promptCalls !== 1) throw new Error('具名口不应弹改名 prompt');
  } finally {
    sandbox.window.prompt = prevPrompt;
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

check('T266 手动命名（删口平移）：删中间附加口后，排在后面的手动名前移一位', () => {
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  let renderCalls = 0;
  sandbox.renderGraphCanvas = () => { renderCalls += 1; };
  const moduleNode = { id: 'm2', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 1 };
  let mem = { collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: { m2: 3 }, inputPortNames: { m2: { 'in-1': '甲', 'in-2': '乙' } }, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null };
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t266_shift';
  vm.runInContext('graphView.nodes = [' + JSON.stringify(moduleNode) + ']; graphView.nodeById = { m2: graphView.nodes[0] };', sandbox);
  try {
    sandbox.graphRemoveInputPort('m2', 1);
    if ((mem.inputPortCounts.m2 || 0) !== 2) throw new Error('删口后附加数应减一');
    const names = (mem.inputPortNames || {}).m2 || {};
    if (names['in-1'] !== '乙' || names['in-2'] !== undefined) throw new Error('手动名应随下标前移（in-2→in-1）');
  } finally {
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

check('T266 手动命名（喂料）：portMetaFor 认手动名进 input_port 通道，清空回落「其他输入」/无标注', () => {
  const prevGet = sandbox.window.getGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const recipeNode = { id: 'r1', kind: 'module', recipeId: 'rec1', recipe: { name: '矢量合成', ports: { inputs: [{ label: '力一', type: 'text' }] } }, messageIndex: -1, timestamp: 2 };
  const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 1 };
  const summaryNode = { id: 's9', kind: 'summary', messageIndex: -1, timestamp: 3 };
  let mem = { collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: [{ from: 'm1', fromPort: 'out-0', to: 'r1', toPort: 'in-1' }, { from: 'm1', fromPort: 'out-0', to: 's9', toPort: 'in-1' }], removedEdges: [], portCounts: {}, inputPortCounts: { r1: 2, s9: 2 }, inputPortNames: { r1: { 'in-1': '力学材料' }, s9: { 'in-1': '重点材料' } }, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null };
  sandbox.window.getGraphState = () => mem;
  sandbox.window.getCurrentSessionId = () => 'sess_t266_feed';
  vm.runInContext('graphView.nodes = [' + JSON.stringify(moduleNode) + ',' + JSON.stringify(recipeNode) + ',' + JSON.stringify(summaryNode) + '];'
    + 'graphView.nodeById = { m1: graphView.nodes[0], r1: graphView.nodes[1], s9: graphView.nodes[2] }; graphView.defaultEdges = [];'
    // _workflowEdgeTable 读 graphView.edges（已解析边表），不读 state.connections
    + 'graphView.edges = [{ from: "m1", fromPort: "out-0", to: "r1", toPort: "in-1" }, { from: "m1", fromPort: "out-0", to: "s9", toPort: "in-1" }];', sandbox);
  try {
    // 上游条目不带 id（_workflowUpstreamEntry 形状），按来源模块定位 m1
    // 1. 配方节点：附加口手动名覆盖「其他输入」兜底
    let ctx = sandbox._buildWorkflowContextForNode(recipeNode);
    const feedR1 = (ctx.upstream || []).find(item => item.kind === 'module' && item.module === 'physics');
    if (!feedR1 || feedR1.input_port !== '力学材料') throw new Error('配方附加口手动名应进 input_port');
    // 2. 非配方节点（summary）：手动名同样激活分路标注
    ctx = sandbox._buildWorkflowContextForNode(summaryNode);
    const feedS9 = (ctx.upstream || []).find(item => item.kind === 'module' && item.module === 'physics');
    if (!feedS9 || feedS9.input_port !== '重点材料') throw new Error('非配方节点手动名应进 input_port');
    // 3. 清空手动名：配方节点回落「其他输入」、非配方节点回到无标注（形状与旧版一致）
    mem.inputPortNames = {};
    ctx = sandbox._buildWorkflowContextForNode(recipeNode);
    if (((ctx.upstream || []).find(item => item.kind === 'module' && item.module === 'physics') || {}).input_port !== '其他输入') throw new Error('清空后配方附加口应回落「其他输入」');
    ctx = sandbox._buildWorkflowContextForNode(summaryNode);
    if ('input_port' in ((ctx.upstream || []).find(item => item.kind === 'module' && item.module === 'physics') || {})) throw new Error('清空后非配方节点应回到无 input_port 标注');
  } finally {
    sandbox.window.getGraphState = prevGet;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.nodeById = {}; graphView.defaultEdges = []; graphView.edges = [];', sandbox);
  }
  return true;
});

check('T321 拖线类型点亮：带内容类型的拖拽点亮对口端口、双向各一轴、无类型不亮、收尾清类', () => {
  const realInner = vm.runInContext('graphInner', sandbox);
  const makeEl = () => { const s = new Set(); return { classes: s, classList: { add: c => s.add(c), remove: c => s.delete(c) } }; };
  try {
    // 1. 输出口拖拽带 contentType：点亮同内容类型的输入口
    const inEl = makeEl();
    sandbox.__smokeTypeEl = inEl;
    vm.runInContext('graphInner = { querySelectorAll: function () { return [__smokeTypeEl]; } };'
      + 'graphView.linkDrag = { mode: "output", nodeId: "x", portMeta: { contentType: "diagram" } };', sandbox);
    sandbox._applyLinkDragTypeHighlight();
    if (!inEl.classes.has('graph-port-type-match')) throw new Error('diagram 拖拽应点亮 data-port-type="diagram" 的输入口');
    // 2. 输入口拖拽带内容类型（具名口 data-port-type）：点亮同类型输出口
    const outEl = makeEl();
    sandbox.__smokeTypeEl = outEl;
    vm.runInContext('graphView.linkDrag = { mode: "input", nodeId: "x", portMeta: { type: "html" } };', sandbox);
    sandbox._applyLinkDragTypeHighlight();
    if (!outEl.classes.has('graph-port-type-match')) throw new Error('html 输入口拖拽应点亮 data-port-content-type="html" 的输出口');
    // 3. 无内容类型：不点亮任何人
    const idleEl = makeEl();
    sandbox.__smokeTypeEl = idleEl;
    vm.runInContext('graphView.linkDrag = { mode: "output", nodeId: "x", portMeta: { contentType: "" } };', sandbox);
    sandbox._applyLinkDragTypeHighlight();
    if (idleEl.classes.size !== 0) throw new Error('无内容类型不应点亮');
    // 4. 收尾清类
    sandbox.__smokeTypeEl = inEl;
    vm.runInContext('graphView.linkDrag = { mode: "output", nodeId: "x", portMeta: { contentType: "text" } };', sandbox);
    sandbox._applyLinkDragTypeHighlight();
    sandbox._clearLinkDragTypeHighlight();
    if (inEl.classes.has('graph-port-type-match')) throw new Error('清类后不应残留 graph-port-type-match');
  } finally {
    delete sandbox.__smokeTypeEl;
    vm.runInContext('graphView.linkDrag = null; graphInner = ' + JSON.stringify(realInner === undefined ? null : realInner) + ';', sandbox);
  }
  return true;
});

check('T266/T321 静态契约：改名插点/喂料读取/删口平移/viewer 只读桩/点亮挂钩与 CSS 在位', () => {
  const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
  if (!interactSrc.includes('function graphRenameInputPort')) throw new Error('graphRenameInputPort 函数缺失');
  if (!interactSrc.includes('_applyLinkDragTypeHighlight();')) throw new Error('_startLinkDrag 应挂类型点亮');
  if (!interactSrc.includes('_clearLinkDragTypeHighlight();')) throw new Error('拖拽收尾应清类型点亮');
  if (!interactSrc.includes('手动名随口下标平移')) throw new Error('删口应平移手动名');
  const renderSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
  if (!renderSrc.includes('function _manualInputPortName')) throw new Error('手动名读取口缺失');
  if (!renderSrc.includes('graphRenameInputPort')) throw new Error('输入口渲染缺双击改名插点');
  const promptSrc = fs.readFileSync('src/static/js/graph-workflow-prompt.js', 'utf8');
  if (!promptSrc.includes('_manualInputPortName(node, idx)')) throw new Error('portMetaFor 未接手动名');
  const applySrc = fs.readFileSync('src/static/js/harness-apply.js', 'utf8');
  if ((applySrc.match(/delete state\.inputPortNames\[id\]/g) || []).length !== 3) throw new Error('harness 删节点三路应同清 inputPortNames');
  const viewerSrc = fs.readFileSync('src/static/js/viewer-main.js', 'utf8');
  if (!viewerSrc.includes("graphRenameInputPort: '只读快照：不能增删端口'")) throw new Error('viewer 只读桩缺 graphRenameInputPort');
  const cssSrc = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
  if (!cssSrc.includes('.graph-port.graph-port-type-match .graph-port-dot')) throw new Error('类型点亮 CSS 缺失');
  const onboardingSrc = fs.readFileSync('src/static/js/ui-onboarding.js', 'utf8');
  if (!onboardingSrc.includes('双击端口也可以手动起名')) throw new Error('引导文案未提手动命名');
  return true;
});

check('待命名口拖空开节点菜单（2026-10-10 拍板）：不再预设提问卡，选中即自动连回源口，取消即清挂起', () => {
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  const realOpenModal = sandbox.openAddBlankNodeModal;
  const srcNode = { id: 'm9', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 1 };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  const opened = [];
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_port_drag_menu';
  sandbox.renderGraphCanvas = () => {};
  sandbox.openAddBlankNodeModal = (x, y) => { opened.push({ x, y }); };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(srcNode) + ']; graphView.nodeById = { m9: graphView.nodes[0] };', sandbox);
  try {
    // 1. 待命名附加口拖到空处：于落点打开面板＋记挂起连线；一个节点都不建（提问卡路径不进）
    sandbox._createBranchNodeFromOutput('m9', 'out-1', { type: 'custom', branchType: 'followup', attribute: 'followup', question: '', level: '', label: '待命名', item: null, dragCreates: '' }, 111, 222);
    if (opened.length !== 1 || opened[0].x !== 111 || opened[0].y !== 222) throw new Error('拖空应于落点打开添加节点面板，实际 ' + JSON.stringify(opened));
    const pending = vm.runInContext('addBlankNodePendingLink', sandbox);
    if (!pending || pending.sourceNodeId !== 'm9' || pending.sourcePortId !== 'out-1') throw new Error('应记挂起连线指向来源口，实际 ' + JSON.stringify(pending));
    if (vm.runInContext('graphView.nodes.length', sandbox) !== 1) throw new Error('拖空不应建任何节点（含提问草稿卡）');

    // 2. 面板里选中节点：建点即自动连回来源口（与建点同一条 state），挂起当场清空
    vm.runInContext('addBlankNodePoint = { x: 111, y: 222 };', sandbox);
    sandbox.createManualNode('note');
    const conn = (mem.connections || []).find(c => c.from === 'm9' && (c.fromPort || 'out-0') === 'out-1');
    if (!conn || conn.toPort !== 'in-0' || conn.type !== 'custom') throw new Error('面板建点后应自动连回来源口');
    const newNode = (mem.customNodes || []).find(n => n.id === conn.to);
    if (!newNode || newNode.kind !== 'note') throw new Error('选中的节点类型应落在 state.customNodes');
    if (vm.runInContext('addBlankNodePendingLink', sandbox) !== null) throw new Error('消费后挂起连线应清空');

    // 3. 取消路径：关面板清挂起；此后普通双击建点不带任何连线
    vm.runInContext('addBlankNodePendingLink = { sourceNodeId: "x9", sourcePortId: "out-0" };', sandbox);
    sandbox.closeAddBlankNodeModal();
    if (vm.runInContext('addBlankNodePendingLink', sandbox) !== null) throw new Error('关闭面板应清掉挂起连线');
    const before = (mem.customNodes || []).length;
    sandbox.createManualNode('note');
    if ((mem.customNodes || []).length !== before + 1) throw new Error('普通双击建点应照常');
    if ((mem.connections || []).some(c => c.from === 'x9')) throw new Error('无挂起时建点不得带出连线');
  } finally {
    sandbox.openAddBlankNodeModal = realOpenModal;
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; addBlankNodePendingLink = null; addBlankNodePoint = { x: 0, y: 0 };', sandbox);
  }
  return true;
});

check('待命名口拖空改道的静态契约＋具名口不进菜单分支（2026-10-10）', () => {
  // 旧版知识条目口（type knowledge）已随知识点节点退役（2026-10-23）：source 的旧条目
  // 不再出口，也就不存在「拖空直建知识点」这条快捷方式；新素材条目口走面板自选。
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  const srcNode = { id: 's9', kind: 'source', items: [{ title: '导数' }], fileId: '', fileName: '', messageIndex: -1, timestamp: 2 };
  try {
    sandbox.window.getGraphState = () => ({ customNodes: [], connections: [] });
    sandbox.window.saveGraphState = () => {};
    sandbox.window.getCurrentSessionId = () => 'sess_port_named';
    sandbox.renderGraphCanvas = () => {};
    vm.runInContext('graphView.nodes = [' + JSON.stringify(srcNode) + ']; graphView.nodeById = { s9: graphView.nodes[0] };', sandbox);
    const legacyLabels = sandbox._nodeOutputLabels(srcNode, []);
    if (legacyLabels.length !== 0) throw new Error('旧输入条目不出口（知识点链路已退役）：' + JSON.stringify(legacyLabels));
  } finally {
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  // 静态契约：菜单分支认「待命名 OR 基础口表外的附加口（269 已采纳名也算）OR junction
  //（T272：单出口是基础口但无拖出目标，拖空同样开面板）」且先于 knowledge fallback；
  // 附加口身份现场按基础口表重算（不信 dataset 显示名）；挂起连线三件套插点在位
  const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
  const menuIdx = interactSrc.indexOf("if (label === '待命名' || isAdditionalPort || sourceNode.kind === 'junction')");
  if (menuIdx < 0) throw new Error('待命名菜单分支应存在');
  if (interactSrc.includes("if (type === 'knowledge')")) throw new Error('知识点 fallback 分支应随节点退役删除');
  if (!interactSrc.includes('const isAdditionalPort = Array.isArray(basePorts) && portIndex >= basePorts.length')) {
    throw new Error('269 附加口身份应现场按基础出口表重算（portIndex 落表外＝附加口）');
  }
  const customSrc = fs.readFileSync('src/static/js/graph-custom.js', 'utf8');
  if (!customSrc.includes('function _consumePendingPortLink')) throw new Error('挂起连线消费函数缺失');
  const hooks = customSrc.split('_consumePendingPortLink(state, nodeId);').length - 1;
  if (hooks !== 2) throw new Error('createManualNode/createRecipeNode 应各消费一次挂起连线，实际 ' + hooks + ' 处');
  if (!customSrc.includes('addBlankNodePendingLink = null')) throw new Error('关面板应清挂起连线');
  if (!fs.readFileSync('src/static/js/graph.js', 'utf8').includes('let addBlankNodePendingLink = null')) throw new Error('挂起连线全局声明缺失');
  if (!fs.readFileSync('src/static/js/graph-render.js', 'utf8').includes('拖到空处打开节点菜单')) throw new Error('待命名口 tooltip 未同步新行为');
  return true;
});

check('已采纳名的附加输出口拖空也开节点菜单（269）：身份现场重算，不信 dataset 显示名', () => {
  // 匿名附加口连上输入口后继承下游身份（label「AI 总结」是下游类型、不是提问语义）——
  // 拖空必须走面板分支，不得按显示名走提问草稿兜底
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  const realOpenModal = sandbox.openAddBlankNodeModal;
  // physics 模块基础口 1 个（追问）：out-1 是附加口
  const srcNode = { id: 'm269', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 3 };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  const opened = [];
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_port_269';
  sandbox.renderGraphCanvas = () => {};
  sandbox.openAddBlankNodeModal = (x, y) => { opened.push({ x, y }); };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(srcNode) + ']; graphView.nodeById = { m269: graphView.nodes[0] };', sandbox);
  try {
    // 1. 已采纳名的附加口（out-1，显示名已是继承来的「AI 总结」）拖空：开面板＋挂起连线，不建草稿卡
    sandbox._createBranchNodeFromOutput('m269', 'out-1', { type: 'branch', branchType: 'followup', attribute: 'followup', question: '', level: '', label: 'AI 总结', item: null, dragCreates: '' }, 88, 99);
    if (opened.length !== 1 || opened[0].x !== 88 || opened[0].y !== 99) throw new Error('已采纳名的附加口拖空应于落点开面板，实际 ' + JSON.stringify(opened));
    const pending = vm.runInContext('addBlankNodePendingLink', sandbox);
    if (!pending || pending.sourceNodeId !== 'm269' || pending.sourcePortId !== 'out-1') throw new Error('应记挂起连线指向来源口，实际 ' + JSON.stringify(pending));
    if (vm.runInContext('graphView.nodes.length', sandbox) !== 1) throw new Error('不应按显示名走提问草稿兜底建卡');

    // 2. 反例：recipe 静态出口在基础口表内（非附加口），drag_creates 路由不受影响——
    //    用配方 answer 节点验证（dragForm=connected:note 建已连线节点，不开面板）
    const recipeNode = {
      id: 'r269', kind: 'answer', recipeId: 'rec269', manual: false, messageIndex: -1, timestamp: 4,
      recipe: { id: 'rec269', name: '口粮', content_kind: 'markdown', ports: { static: [{ label: '产出', drag_form: 'connected:note' }] } },
    };
    vm.runInContext('graphView.nodes = [' + JSON.stringify(srcNode) + ',' + JSON.stringify(recipeNode) + ']; graphView.nodeById = { m269: graphView.nodes[0], r269: graphView.nodes[1] };', sandbox);
    sandbox._createBranchNodeFromOutput('r269', 'out-0', { type: 'branch', branchType: 'followup', attribute: 'recipe', question: '', level: '', label: '产出', item: null, dragCreates: 'connected:note' }, 11, 22);
    if (opened.length !== 1) throw new Error('配方基础口（表内）拖空不应进面板分支');
    const conn = (mem.connections || []).find(c => c.from === 'r269');
    if (!conn || !(mem.customNodes || []).some(n => n.id === conn.to)) throw new Error('配方 drag_creates=connected:note 应照旧建已连线节点');
  } finally {
    sandbox.openAddBlankNodeModal = realOpenModal;
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; addBlankNodePendingLink = null;', sandbox);
  }
  return true;
});

check('配方出口内容类型管线（T264）：显式声明优先、缺省按载体推导、输出口 DOM 带 data-port-content-type', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    const rnode = {
      id: 'rec264', kind: 'answer', recipeId: 'rec-x', manual: false, messageIndex: -1, timestamp: 9,
      recipe: {
        id: 'rec-x', name: '图示卡', content_kind: 'mermaid',
        ports: { static: [{ label: '结论', drag_form: 'draft' }, { label: '公式', drag_form: 'draft', type: 'formula' }] },
      },
    };
    // 1. map 带 contentType：未声明的按 content_kind=mermaid 推 diagram；显式 formula 优先；语义轴 type 保持 branch
    const ports = sandbox._recipeStaticPorts(rnode);
    if (ports.length !== 2) throw new Error('配方静态出口应 2 个');
    if (ports[0].contentType !== 'diagram') throw new Error('未声明 type 应按载体推导 diagram，实际 ' + ports[0].contentType);
    if (ports[1].contentType !== 'formula') throw new Error('显式声明 formula 应优先，实际 ' + ports[1].contentType);
    if (ports[0].type !== 'branch') throw new Error('拖拽语义轴 type 应保持 branch');
    // 2. 输出口 DOM 落 data-port-content-type；无内容类型的口不落空属性
    const html = String(sandbox._renderOutputPorts(rnode, [], { portCounts: {}, inputPortCounts: {} }));
    if (!html.includes('data-port-content-type="diagram"')) throw new Error('输出口 DOM 缺 data-port-content-type="diagram"');
    if (!html.includes('data-port-content-type="formula"')) throw new Error('输出口 DOM 缺 data-port-content-type="formula"');
    const plainNode = { id: 'u264', kind: 'user', messageIndex: -1, timestamp: 10 };
    const plainHtml = String(sandbox._renderOutputPorts(plainNode, [], { portCounts: {}, inputPortCounts: {} }));
    if (plainHtml.includes('data-port-content-type')) throw new Error('非配方口不应落 data-port-content-type');
  } finally {
    sandbox.escapeHtml = realEsc;
  }
  return true;
});

check('端口机制统一（2026-10-10）：常驻节点两侧开放加口、summary 输出列挂＋号、isRoot 根卡基础口 0、计数公式单一来源', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    // 1. summary（基础口 0 的「新开放」类）：无附加口时输出列仍渲染（只挂＋号），加口后走待命名态
    const sumNode = { id: 'sum1', kind: 'summary', messageIndex: -1, timestamp: 5 };
    let html = String(sandbox._renderOutputPorts(sumNode, [], { portCounts: {}, inputPortCounts: {} }));
    if (!html.includes('graph-add-port-btn')) throw new Error('summary 开放附加口后应渲染＋号');
    if (html.includes('graph-output-port')) throw new Error('summary 无附加口时不应有端口行');
    html = String(sandbox._renderOutputPorts(sumNode, [], { portCounts: { sum1: 1 }, inputPortCounts: {} }));
    if (!html.includes('>待命名</span>')) throw new Error('summary 附加口应走待命名态');

    // 2. 输入侧新开放：answer 渲染＋号且基础口显品类标签；isRoot 根 answer 基础口 0 但仍可加
    const ansNode = { id: 'a1', kind: 'answer', messageIndex: -1, manual: false, timestamp: 6 };
    html = String(sandbox._renderInputPorts(ansNode, { portCounts: {}, inputPortCounts: {} }));
    if (!html.includes('graph-add-input-btn')) throw new Error('answer 应开放输入口＋号');
    if (!html.includes('>问题分析</span>')) throw new Error('answer 基础输入口应显示品类标签');
    const rootAns = { id: 'a0', kind: 'answer', messageIndex: -1, manual: false, isRoot: true, timestamp: 7 };
    html = String(sandbox._renderInputPorts(rootAns, { portCounts: {}, inputPortCounts: {} }));
    if (html.includes('graph-input-port')) throw new Error('isRoot 根 answer 基础输入口应为 0');
    if (!html.includes('graph-add-input-btn')) throw new Error('根 answer 仍应可加输入口');

    // 3. draft/source 例外：draft 无＋号；source 输入侧整列不渲染
    html = String(sandbox._renderInputPorts({ id: 'd1', kind: 'draft' }, { inputPortCounts: {} }));
    if (html.includes('graph-add-input-btn')) throw new Error('draft 不应开放输入口');
    if (String(sandbox._renderInputPorts({ id: 's1', kind: 'source', items: [] }, { inputPortCounts: {} })) !== '') throw new Error('source 输入侧应整列免渲染');

    // 4. 静态契约：权限门与计数公式的单一来源（改散了这里会红）
    const graphSrc = fs.readFileSync('src/static/js/graph.js', 'utf8');
    if (!graphSrc.includes('_nodeCanAddInputPorts') || !graphSrc.includes('_nodeCanAddOutputPorts')) throw new Error('统一权限门缺失');
    if (graphSrc.includes('_moduleCanExpandOutputs')) throw new Error('旧模块白名单应已删除');
    const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
    if (!interactSrc.includes('Math.max(state.portCounts[nodeId] || 0, base) + 1')) throw new Error('加口公式未统一为绝对口径');
    if (interactSrc.includes('function _baseOutputPortCount')) throw new Error('旧镜像链 _baseOutputPortCount 应已删除');
    const renderSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
    if (!renderSrc.includes('function _nodeBaseOutputPorts')) throw new Error('基础出口表 _nodeBaseOutputPorts 缺失');
    const viewerSrc = fs.readFileSync('src/static/js/viewer-main.js', 'utf8');
    if (!viewerSrc.includes('graphRemoveOutputPort') || !viewerSrc.includes('graphRemoveInputPort')) throw new Error('viewer 只读桩应补删口函数');
  } finally {
    sandbox.escapeHtml = realEsc;
    vm.runInContext('graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});
// 直接回答（2026-10-24 用户拍板）：问题的第三个出口 out-2 拖出 kind=direct 的成品答案卡。
// 五条不变量：①三出口顺序（out-0/1 身份不许动，direct 只能追加在末尾）；②卡面/标签走
// direct 分支（不能把正文当标题）；③上下文 mode=direct＋target.kind=direct 与提示词成品
// 口径；④进度判定走内容＋输入哈希（不进 answer 的 analysis 分支）；⑤空输入守卫在版本账
// 之前（拦截不毁旧版）。变异：把 direct 口插到队首／漏登记 kind／提示词退回「只生成问题
// 节点内容」／守卫挪到版本账之后，下面立刻红。
check('直接回答（2026-10-24）：问题第三出口＋direct 卡端口/渲染/上下文/提示词/进度', () => {
  const realEsc = sandbox.escapeHtml;
  const realRM = sandbox.renderMarkdown;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  sandbox.renderMarkdown = t => 'RM(' + String(t == null ? '' : t) + ')';
  try {
    // ① 出口表：user 三口顺序固定；direct 只有「追问」一口
    const userPorts = sandbox._nodeBaseOutputPorts({ kind: 'user' }, []);
    const labels = (userPorts || []).map(p => p && p.label);
    if (labels.join('|') !== '问题分析|我的回答|直接回答') {
      throw new Error('问题节点出口顺序不对（direct 必须追加在末尾）：' + labels.join('|'));
    }
    if (userPorts[2].type !== 'direct' || userPorts[2].attribute !== 'direct') throw new Error('第三口身份不是 direct');
    const directPorts = sandbox._nodeBaseOutputPorts({ kind: 'direct' }, []);
    if (directPorts.length !== 1 || directPorts[0].label !== '追问') throw new Error('direct 卡应只有一个「追问」出口');
    // ② 属性/输入标签/kind 白名单
    const attr = sandbox._nodeAttribute({ kind: 'direct' });
    if (!attr || attr.label !== '直接回答') throw new Error('direct 属性标签不对');
    if (sandbox._nodeInputLabel({ kind: 'direct' }) !== '直接回答') throw new Error('direct 输入口标签不对');
    if (!sandbox.deriveGraphCustomNodeKinds().includes('direct')) throw new Error('direct 未进 kind 白名单（存档会被兜底成 blank）');
    // ③ 卡面渲染：标题固定品类名，正文进正文区
    const node = { id: 'd1', kind: 'direct', manual: false, messageIndex: -1, timestamp: 11, content: '完整答案正文。', status: 'done', summary: '' };
    const html = String(sandbox._renderNodeHtml(node, [], { portCounts: {}, inputPortCounts: {}, expandedAnswers: {} }));
    if (!html.includes('graph-node-direct')) throw new Error('卡面缺 graph-node-direct');
    if (!html.includes('<div class="graph-node-label">直接回答</div>')) throw new Error('卡面标题应固定为「直接回答」而不是正文');
    if (!html.includes('完整答案正文')) throw new Error('direct 卡没渲染正文');
    if (!html.includes('追问')) throw new Error('direct 卡缺追问出口');
    // 「建议模块：…」是分析口径的内部控制行（真机 mock 首发实测会跟学带出来）
    const htmlSuggest = String(sandbox._renderNodeHtml(
      { ...node, content: '答案正文。\n建议模块：物理视角、数学视角' }, [],
      { portCounts: {}, inputPortCounts: {}, expandedAnswers: {} }));
    if (htmlSuggest.includes('建议模块')) throw new Error('direct 卡应剥掉「建议模块」内部控制行');
    // ④ 上下文/提示词：mode=direct＋target.kind=direct＋成品答案口径
    const q = { id: 'dq', kind: 'user', manual: true, messageIndex: -1, timestamp: 10, content: '单摆周期为什么与振幅无关' };
    const dn = { id: 'dd', kind: 'direct', manual: false, messageIndex: -1, timestamp: 12, content: '', status: 'empty', requirements: '' };
    vm.runInContext('graphView.nodes = [' + JSON.stringify(q) + ',' + JSON.stringify(dn) + '];'
      + 'graphView.nodeById = { dq: graphView.nodes[0], dd: graphView.nodes[1] };'
      + 'graphView.edges = [{ from: "dq", fromPort: "out-2", to: "dd", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    const ctx = sandbox._buildWorkflowContextForNode(dn);
    if (ctx.mode !== 'direct') throw new Error('direct 目标的工作流上下文 mode 应为 direct，实际 ' + ctx.mode);
    if (ctx.target.kind !== 'direct' || ctx.target.label !== '直接回答') throw new Error('direct target 形状不对');
    if (ctx.question !== q.content) throw new Error('direct 上下文没锚到问题原文');
    const prompt = String(sandbox._workflowPromptForNode(dn, ctx));
    if (!prompt.includes('请直接回答原始问题')) throw new Error('direct 提示词没走成品答案口径');
    if (!prompt.includes('不要拆成多个模块')) throw new Error('direct 提示词缺「不拆模块」约束');
    // 2026-11-03 默认自适应：短问题短答，旧「完整讲义」措辞不得回潮
    if (!prompt.includes('拿不准时')) throw new Error('direct 提示词缺「拿不准时按更短的一档」自适应口径');
    if (prompt.includes('完整、可直接阅读的答案')) throw new Error('direct 提示词退回了「完整答案」旧口径');
    dn.requirements = '只给结论';
    if (!String(sandbox._workflowPromptForNode(dn, ctx)).includes('用户额外要求（优先满足）：只给结论')) {
      throw new Error('direct 提示词丢了 requirements 通道');
    }
    // ⑤ 进度判定：空＝要跑；内容＋哈希齐＝跳；要求变了＝再跑
    if (!sandbox._workflowItemNeedsProgress(dn)) throw new Error('空 direct 卡应判「需要生成」');
    dn.content = '答案';
    dn.status = 'done';
    dn.inputHash = sandbox._nodeInputHash(dn);
    if (sandbox._workflowItemNeedsProgress(dn)) throw new Error('内容与输入哈希齐的 direct 卡不该再跑');
    dn.requirements = '换个讲法';
    if (!sandbox._workflowItemNeedsProgress(dn)) throw new Error('要求变了 direct 卡应重跑');
    // ⑥ 静态契约：建点 depth 把 direct 当同级；空输入守卫在版本账之前
    const interactSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
    if (!interactSrc.includes("option.kind === 'answer' || option.kind === 'direct'")) throw new Error('拖出口建点 depth 没把 direct 当同级');
    const workflowSrc = fs.readFileSync('src/static/js/graph-workflow-generate.js', 'utf8');
    const genBody = workflowSrc.slice(workflowSrc.indexOf('async function _generateCustomNode'));
    const guardAt = genBody.indexOf("node.kind === 'direct'");
    const cycleAt = genBody.indexOf('_beginWorkflowNodeVersionCycle(node);');
    if (guardAt < 0 || cycleAt < 0 || guardAt > cycleAt) throw new Error('direct 空输入守卫必须在版本账之前（否则拦截会清掉旧内容）');
    // ⑦ 修订路径（2026-11-03 默认自适应）：direct 带字重生成允许删掉小标题/推导，
    // 别让「保留 Markdown 结构」把旧长答案锁回去
    const regenAt = interactSrc.indexOf('async function _regenWorkflowNodeContent');
    const regenEnd = interactSrc.indexOf('async function _applyWorkflowNodeRegenerate', regenAt);
    const regenBody = regenAt >= 0 && regenEnd > regenAt ? interactSrc.slice(regenAt, regenEnd) : '';
    if (!regenBody.includes("node.kind === 'direct'") || !regenBody.includes('允许删掉小标题')) {
      throw new Error('direct 带字重生成缺「允许删掉小标题/推导」的自适应提示');
    }
  } finally {
    sandbox.escapeHtml = realEsc;
    sandbox.renderMarkdown = realRM;
    vm.runInContext('graphView.nodes = []; graphView.nodeById = {}; graphView.edges = [];', sandbox);
  }
  return true;
});
// ===== Φ 配方上下文与草稿试用批次用例结束 =====

// T272：junction 的单出口是基础口（附加口判定够不着），拖空过去会落到默认草稿路径
// 建 draft 提问卡——现在与「待命名附加口」同口径：开添加节点面板＋挂起连线接回本口。
check('T272：junction 输出口拖空开添加节点面板（挂起连线同款）', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    const jNode = { id: 'j1', kind: 'junction', messageIndex: -1, timestamp: 9, label: '中转' };
    vm.runInContext('graphView.edges = []; graphView.nodeById = ' + JSON.stringify({ j1: jNode }) + ';', sandbox);
    vm.runInContext('__panelOpened = 0; openAddBlankNodeModal = function () { __panelOpened++; };', sandbox);
    sandbox._createBranchNodeFromOutput('j1', 'out-0', { label: '转发', type: '' }, 10, 10);
    if (vm.runInContext('__panelOpened', sandbox) !== 1) throw new Error('junction 拖空应开添加节点面板');
    const pending = vm.runInContext('JSON.stringify(addBlankNodePendingLink)', sandbox);
    if (pending !== JSON.stringify({ sourceNodeId: 'j1', sourcePortId: 'out-0' })) {
      throw new Error('挂起连线没接回本口: ' + pending);
    }
    if (vm.runInContext('Object.keys(graphView.nodeById).length', sandbox) !== 1) {
      throw new Error('不该顺手建出 draft 节点');
    }
  } finally {
    sandbox.escapeHtml = realEsc;
    vm.runInContext('graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

// T273：hub 的"内容"＝上游拼接，原先作为集合点进清单＝每篇上游在提示词里两遍
// （token 浪费＋模型可能重复引用）。与 junction 同口径：全祖先清单与单父链都穿透。
check('T273：hub 在上游清单/单父链透明——去双写', () => {
  const s1 = { id: 's1', kind: 'source', content: '输入甲', items: [{ title: '旧条目' }], messageIndex: -1, timestamp: 1 };
  const s2 = { id: 's2', kind: 'human_note', content: '知识点乙', messageIndex: -1, timestamp: 2 };
  const hub = { id: 'h1', kind: 'hub', messageIndex: -1, timestamp: 3 };
  const sum = { id: 't1', kind: 'summary', messageIndex: -1, timestamp: 4 };
  try {
    vm.runInContext('graphView.edges = ' + JSON.stringify([
      { from: 's1', fromPort: 'out-0', to: 'h1', toPort: 'in-0' },
      { from: 's2', fromPort: 'out-0', to: 'h1', toPort: 'in-1' },
      { from: 'h1', fromPort: 'out-0', to: 't1', toPort: 'in-0' },
    ]) + '; graphView.nodeById = ' + JSON.stringify({ s1, s2, h1: hub, t1: sum }) + ';', sandbox);
    const items = sandbox._collectUpstreamPath(sum);
    if (JSON.stringify(items).includes('"hub"')) throw new Error('hub 不应再进取材清单（T273）');
    if (items.length !== 3) throw new Error('清单应恰 3 条（两上游＋summary 自身），实际 ' + items.length);
    for (const frag of ['输入甲', '知识点乙']) {
      const hits = items.filter(i => String(i.content || '').includes(frag)).length;
      if (hits !== 1) throw new Error('「' + frag + '」应恰好出现一次，实际 ' + hits + '（双写未除）');
    }
    const chain = sandbox._collectInboundChain(sum);
    if (JSON.stringify(chain).includes('"hub"')) throw new Error('单父链也应穿透 hub');
    if (chain.length !== 2) throw new Error('单父链应恰 2 条（s1＋summary 自身），实际 ' + chain.length);
  } finally {
    vm.runInContext('graphView.edges = []; graphView.nodeById = {};', sandbox);
  }
  return true;
});

check('附加输入口「待命名」态（2026-10-10 统一）：加出来的输入口未连线空白、连线后继承输出口名字、断开回落；人工内容输入退役；匿名口互连环路回落宿主品类标签（双匿名死锁修复）', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  try {
    const moduleNode = { id: 'm1', kind: 'module', moduleKey: 'physics', messageIndex: -1, recipeId: '', timestamp: 1 };
    const hubNode = { id: 'h1', kind: 'hub', messageIndex: -1, timestamp: 2 };
    const setView = (edges, nodeById) => vm.runInContext(
      'graphView.edges = ' + JSON.stringify(edges) + '; graphView.nodeById = ' + JSON.stringify(nodeById) + ';', sandbox);

    // 1. 未连线：模块/summary 的附加输入口都显示「待命名」置灰；旧「人工内容输入」退役
    setView([], {});
    let html = String(sandbox._renderInputPorts(moduleNode, { portCounts: {}, inputPortCounts: { m1: 1 } }));
    if (!html.includes('>待命名</span>')) throw new Error('未连线的附加输入口应显示「待命名」');
    if (!html.includes('graph-port-label-blank')) throw new Error('待命名输入口缺置灰类');
    if (html.includes('人工内容输入')) throw new Error('模块附加输入口不应再叫「人工内容输入」');
    if (html.includes('graph-port-type')) throw new Error('待命名的输入口不应有类型徽标');
    const sumNode = { id: 'sum1', kind: 'summary', messageIndex: -1, timestamp: 3 };
    html = String(sandbox._renderInputPorts(sumNode, { portCounts: {}, inputPortCounts: { sum1: 1 } }));
    if (!html.includes('>待命名</span>')) throw new Error('summary 附加输入口应同样待命名');

    // 2. 连上 hub 的「AI 总结」基础输出口：输入口当场采用其名字；基础口 in-0 保持品类标签
    setView([{ from: 'h1', fromPort: 'out-0', to: 'm1', toPort: 'in-1' }], { m1: moduleNode, h1: hubNode });
    html = String(sandbox._renderInputPorts(moduleNode, { portCounts: {}, inputPortCounts: { m1: 1 } }));
    if (!html.includes('>AI 总结</span>')) throw new Error('附加输入口未继承所连输出口的名字');
    if (html.includes('graph-port-label-blank')) throw new Error('已连线输入口不应再空白');
    if (!html.includes('>物理视角</span>')) throw new Error('模块基础输入口应保持品类标签');

    // 3. 断开回空白（身份纯由连线派生，零持久化）
    setView([], {});
    html = String(sandbox._renderInputPorts(moduleNode, { portCounts: {}, inputPortCounts: { m1: 1 } }));
    if (!html.includes('>待命名</span>') || !html.includes('graph-port-label-blank')) throw new Error('断开后应回待命名');

    // 4. 匿名出口↔匿名入口互为命名来源：递归撞 seen 回空白后回落宿主品类标签
    //    （2026-10-10 双匿名死锁修复：已接线必有身份，不再永远停在待命名）
    const userNode = { id: 'u1', kind: 'user', branchType: 'followup', messageIndex: -1, timestamp: 4, isRoot: false };
    setView([{ from: 'm1', fromPort: 'out-1', to: 'u1', toPort: 'in-1' }], { m1: moduleNode, u1: userNode });
    html = String(sandbox._renderInputPorts(userNode, { portCounts: {}, inputPortCounts: { u1: 1 } }));
    if (html.split('>追问</span>').length - 1 !== 2) throw new Error('互连环路中的附加输入口应回落宿主品类标签（用户节点＝追问），匿名输出口随之继承');
    html = String(sandbox._renderOutputPorts(moduleNode, [], { portCounts: { m1: 2 }, inputPortCounts: {} }));
    if (html.split('>追问</span>').length - 1 !== 2) throw new Error('互连环路中的匿名输出口应继承输入口的回落标签（追问）');

    // 4b. 用户实测场景复现：summary 基础口 in-0 ＋ 附加口 in-1，两个匿名出口各接一口，
    //     两对都得有身份（基础口那对继承「AI 总结」，附加口那对回落宿主标签同值）
    const blankA = { id: 'na', kind: 'blank', moduleKey: 'followup', messageIndex: -1, timestamp: 5 };
    const blankB = { id: 'nb', kind: 'blank', moduleKey: 'followup', messageIndex: -1, timestamp: 6 };
    setView(
      [{ from: 'na', fromPort: 'out-1', to: 'sum1', toPort: 'in-0' },
       { from: 'nb', fromPort: 'out-1', to: 'sum1', toPort: 'in-1' }],
      { sum1: sumNode, na: blankA, nb: blankB });
    html = String(sandbox._renderInputPorts(sumNode, { portCounts: {}, inputPortCounts: { sum1: 1 } }));
    if (html.includes('>待命名</span>')) throw new Error('已连线的 summary 附加输入口不应再待命名');
    html = String(sandbox._renderOutputPorts(blankA, [], { portCounts: { na: 2 }, inputPortCounts: {} }));
    if (!html.includes('>AI 总结</span>')) throw new Error('接基础口的匿名输出口应继承「AI 总结」');
    html = String(sandbox._renderOutputPorts(blankB, [], { portCounts: { nb: 2 }, inputPortCounts: {} }));
    if (!html.includes('>AI 总结</span>')) throw new Error('接附加口的匿名输出口应回落宿主「AI 总结」');

    // 5. 静态契约：输入口继承与输出口身份读取函数在位（与 _adoptedOutputPortMeta 对称）
    const renderSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
    if (!renderSrc.includes('function _adoptedInputPortMeta') || !renderSrc.includes('function _nodeOutputPortMeta')) {
      throw new Error('附加输入口继承函数缺失');
    }
  } finally {
    sandbox.escapeHtml = realEsc;
    vm.runInContext('graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('统一吸附/自动长口（2026-10-10 ②）：连线对任意可加口节点吸附空口、口满自动长、瞄准占用口顺延', () => {
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  sandbox.renderGraphCanvas = () => {};
  const sumNode = { id: 's1', kind: 'summary', moduleKey: 'summary', manual: true, messageIndex: -1, timestamp: 3 };
  const phyNode = { id: 'p1', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 1 };
  const noteNode = { id: 'n1', kind: 'note', moduleKey: 'note', manual: true, messageIndex: -1, timestamp: 2 };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_snap_2026_10_10';
  vm.runInContext('graphView.nodes = [' + JSON.stringify(phyNode) + ',' + JSON.stringify(noteNode) + ',' + JSON.stringify(sumNode) + '];'
    + 'graphView.nodeById = { p1: graphView.nodes[0], n1: graphView.nodes[1], s1: graphView.nodes[2] }; graphView.defaultEdges = []; graphView.edges = [];', sandbox);
  try {
    // 1. 拖到节点身上（toPort 空）：吸附第一个空口 in-0（summary 基础口 1，附加口 0）
    sandbox._connectPorts('p1', 'out-0', 's1', '');
    let edges = mem.connections || [];
    if (!edges.some(c => c.from === 'p1' && c.to === 's1' && c.toPort === 'in-0')) throw new Error('落身应吸附基础空口 in-0');
    if ((mem.inputPortCounts || {}).s1) throw new Error('未超基础口不应记附加口数');
    // 2. 第二条线仍落身：自动长到 in-1，附加口数记 1
    sandbox._connectPorts('n1', 'out-0', 's1', '');
    edges = mem.connections || [];
    if (!edges.some(c => c.from === 'n1' && c.to === 's1' && c.toPort === 'in-1')) throw new Error('口满应自动长到 in-1');
    if ((mem.inputPortCounts || {}).s1 !== 1) throw new Error('附加口数应记 1，实际 ' + (mem.inputPortCounts || {}).s1);
    // 3. 瞄准已占用的 in-0：顺延到下一个空口 in-2（不再静默丢线），附加口数 2
    sandbox._connectPorts('p1', 'out-1', 's1', 'in-0');
    edges = mem.connections || [];
    if (!edges.some(c => c.from === 'p1' && c.fromPort === 'out-1' && c.to === 's1' && c.toPort === 'in-2')) throw new Error('瞄准占用口应顺延到 in-2');
    if ((mem.inputPortCounts || {}).s1 !== 2) throw new Error('附加口数应记 2，实际 ' + (mem.inputPortCounts || {}).s1);
    // 4. 同一输出口重连别处：旧线被撤走（一口一线），不残留双线
    sandbox._connectPorts('p1', 'out-1', 's1', '');
    edges = (mem.connections || []).filter(c => c.from === 'p1' && c.fromPort === 'out-1');
    if (edges.length !== 1) throw new Error('同一输出口重连应撤旧线只留一条');
    // 5. 静态契约：松手分支与悬停高亮在位（行为级 pointerup 事件不在沙盒模拟范围）
    const iaSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
    if (!iaSrc.includes('function _updateLinkDragHover') || !iaSrc.includes('function _linkDragNodeEl')) throw new Error('吸附悬停高亮函数缺失');
    if (!iaSrc.includes('_nodeCanAddInputPorts(toNode)')) throw new Error('连线吸附未走统一加口门');
  } finally {
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('ComfyUI 式输入口搬移（2026-11-21）：拖已连线输入口改写旧边不增线、不长口、结构边顶替防复活', () => {
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realRender = sandbox.renderGraphCanvas;
  sandbox.renderGraphCanvas = () => {};
  const socraticNode = { id: 'soc1', kind: 'module', moduleKey: 'socratic', messageIndex: -1, timestamp: 1 };
  const answerNode = { id: 'a1', kind: 'module', moduleKey: 'physics', messageIndex: -1, timestamp: 2 };
  const userNode = { id: 'q1', kind: 'user', manual: true, messageIndex: -1, timestamp: 3 };
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_move_2026_11_21';
  vm.runInContext('graphView.nodes = [' + JSON.stringify(socraticNode) + ',' + JSON.stringify(answerNode) + ',' + JSON.stringify(userNode) + '];'
    + 'graphView.nodeById = { soc1: graphView.nodes[0], a1: graphView.nodes[1], q1: graphView.nodes[2] }; graphView.defaultEdges = []; graphView.edges = [];', sandbox);
  try {
    // 1. 自定义边原地改写：soc1.out-2→q1.in-0 改指 a1.out-1 —— 唯一一条边、toPort 仍 in-0、不记附加口数（不自动长口）
    mem.connections = [{ from: 'soc1', fromPort: 'out-2', to: 'q1', toPort: 'in-0', type: 'custom', custom: true }];
    sandbox._finishInputLinkDrag('a1', 'out-1', { nodeId: 'q1', portId: 'in-0', movedEdge: { from: 'soc1', fromPort: 'out-2', to: 'q1', toPort: 'in-0', custom: true } });
    let edges = mem.connections || [];
    if (edges.length !== 1 || edges[0].from !== 'a1' || edges[0].fromPort !== 'out-1' || edges[0].to !== 'q1' || edges[0].toPort !== 'in-0') {
      throw new Error('搬移应原地改写唯一旧边（a1.out-1→q1.in-0），实际 ' + JSON.stringify(edges));
    }
    if ((mem.inputPortCounts || {}).q1) throw new Error('搬移不该触发自动长口（附加口数应保持空）');
    // 2. 落回原源口：无操作
    const before = JSON.stringify(mem.connections);
    sandbox._finishInputLinkDrag('a1', 'out-1', { nodeId: 'q1', portId: 'in-0', movedEdge: { from: 'a1', fromPort: 'out-1', to: 'q1', toPort: 'in-0', custom: true } });
    if (JSON.stringify(mem.connections) !== before) throw new Error('落回原源口应无操作');
    // 3. 新源口已有自定义线：顶掉（一口一线，同 _connectPorts sameSource 归宿）
    mem.connections = [
      { from: 'a1', fromPort: 'out-1', to: 'q1', toPort: 'in-0', type: 'custom', custom: true },
      { from: 'soc1', fromPort: 'out-0', to: 'a1', toPort: 'in-0', type: 'custom', custom: true },
    ];
    vm.runInContext('graphView.edges = [{ from: "a1", fromPort: "out-1", to: "q1", toPort: "in-0", type: "custom", custom: true }, { from: "soc1", fromPort: "out-0", to: "a1", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    sandbox._finishInputLinkDrag('soc1', 'out-0', { nodeId: 'q1', portId: 'in-0', movedEdge: { from: 'a1', fromPort: 'out-1', to: 'q1', toPort: 'in-0', custom: true } });
    edges = mem.connections || [];
    if (edges.some(c => c.from === 'soc1' && c.to === 'a1')) throw new Error('新源口既有线应被顶掉');
    if (!edges.some(c => c.from === 'soc1' && c.fromPort === 'out-0' && c.to === 'q1' && c.toPort === 'in-0')) throw new Error('搬移后的目标边应在位');
    // 4. 结构边搬移：默认边 soc1.out-1→q1.in-0 改指 a1 —— removedEdges 登记旧键防复活＋落自定义边
    mem.connections = [];
    vm.runInContext('graphView.edges = [{ from: "soc1", fromPort: "out-1", to: "q1", toPort: "in-0", type: "socratic" }];'
      + 'graphView.defaultEdges = [{ from: "soc1", fromPort: "out-1", to: "q1", toPort: "in-0" }];', sandbox);
    sandbox._finishInputLinkDrag('a1', 'out-1', { nodeId: 'q1', portId: 'in-0', movedEdge: { from: 'soc1', fromPort: 'out-1', to: 'q1', toPort: 'in-0', custom: false } });
    if (!mem.connections.some(c => c.from === 'a1' && c.fromPort === 'out-1' && c.to === 'q1' && c.toPort === 'in-0' && c.custom)) throw new Error('结构边搬移应落自定义边');
    if (!(mem.removedEdges || []).some(k => k === 'soc1:out-1->q1:in-0')) throw new Error('结构边旧键应登记 removedEdges 防复活，实际 ' + JSON.stringify(mem.removedEdges));
    // 5. 自连：落到目标节点自己的出口 —— 红闪、边保持原样不写盘
    mem.connections = [];
    vm.runInContext('graphView.edges = [{ from: "soc1", fromPort: "out-1", to: "q1", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    sandbox._finishInputLinkDrag('q1', 'out-0', { nodeId: 'q1', portId: 'in-0', movedEdge: { from: 'soc1', fromPort: 'out-1', to: 'q1', toPort: 'in-0', custom: true } });
    if ((mem.connections || []).length !== 0) throw new Error('自连不应写边');
    // 6. 静态契约：起拖捕获 movedEdge、松手两分支（落输出口/落节点身）都走搬移收口
    const iaSrc = fs.readFileSync('src/static/js/graph-interact.js', 'utf8');
    if (!iaSrc.includes('graphView.linkDrag.movedEdge')) throw new Error('起拖 movedEdge 捕获缺失');
    if (!iaSrc.includes('function _finishInputLinkDrag')) throw new Error('搬移收口函数缺失');
    if ((iaSrc.match(/_finishInputLinkDrag\(/g) || []).length < 3) throw new Error('松手两分支应都走搬移收口');
  } finally {
    sandbox.renderGraphCanvas = realRender;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('节点标题（2026-10-10 ③）：副标题与喂料标签有标题用标题，画布搜索口径一致', () => {
  // 1. 副标题：note/manual answer 有标题显示标题，无标题回落品类名
  if (sandbox._nodeSub({ kind: 'note', title: '力学总结' }) !== '力学总结') throw new Error('note 副标题应优先标题');
  if (sandbox._nodeSub({ kind: 'note' }) !== '我的总结') throw new Error('note 无标题应回落品类名');
  if (sandbox._nodeSub({ kind: 'answer', manual: true, title: '自己答的' }) !== '自己答的') throw new Error('我的回答副标题应优先标题');
  if (sandbox._nodeSub({ kind: 'answer', manual: true }) !== '我的回答') throw new Error('我的回答无标题应回落品类名');
  if (sandbox._nodeSub({ kind: 'answer', manual: false, title: '不应生效' }) === '不应生效') throw new Error('问题分析不吃标题');
  // 2. 喂料标签：下游生成上下文里上游 note/我的回答 用标题，与词表一致
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_title_2026_10_10';
  const userNode = { id: 'q1', kind: 'user', messageIndex: -1, timestamp: 1, content: '什么是角动量守恒' };
  const noteA = { id: 'na', kind: 'note', moduleKey: 'note', manual: true, messageIndex: -1, timestamp: 2, title: '力学部分', content: '转动惯量守恒' };
  const noteB = { id: 'nbt', kind: 'note', moduleKey: 'note', manual: true, messageIndex: -1, timestamp: 3, content: '无标题总结' };
  const sumNode = { id: 'sd', kind: 'summary', moduleKey: 'summary', manual: true, messageIndex: -1, timestamp: 4 };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(userNode) + ',' + JSON.stringify(noteA) + ',' + JSON.stringify(noteB) + ',' + JSON.stringify(sumNode) + '];'
    + 'graphView.nodeById = { q1: graphView.nodes[0], na: graphView.nodes[1], nbt: graphView.nodes[2], sd: graphView.nodes[3] };', sandbox);
  vm.runInContext('graphView.defaultEdges = []; graphView.edges = ['
    + '{ from: "q1", fromPort: "out-0", to: "na", toPort: "in-0", type: "custom", custom: true },'
    + '{ from: "na", fromPort: "out-0", to: "sd", toPort: "in-0", type: "custom", custom: true },'
    + '{ from: "nbt", fromPort: "out-0", to: "sd", toPort: "in-1", type: "custom", custom: true }];', sandbox);
  try {
    const ctx = sandbox._buildWorkflowContextForNode(sumNode);
    const labels = (ctx.upstream || []).map(item => item.label);
    if (!labels.includes('力学部分')) throw new Error('有标题的 note 上游标签应用标题，实际 ' + JSON.stringify(labels));
    if (!labels.includes('我的总结')) throw new Error('无标题的 note 上游标签应回落品类名');
    if ((ctx.target || {}).label !== 'AI 总结') throw new Error('summary 目标标签不应变');
    // 目标是带标题 note 时，target 标签用标题
    const ctx2 = sandbox._buildWorkflowContextForNode(noteA);
    if ((ctx2.target || {}).label !== '力学部分') throw new Error('带标题 note 的目标标签应用标题');
    // T327：上游规范顺序——排序键只取节点属性（timestamp 优先），与边在 edge 表里
    // 的插入序无关。同样三条边整表翻转后，同一份上游集合必须拼出同一串顺序
    // （与 _nodeInputHash 的 sorted parts 同口径，hash 公式不动）
    const seq1 = (ctx.upstream || []).map(item => item.label);
    vm.runInContext('graphView.edges = ['
      + '{ from: "nbt", fromPort: "out-0", to: "sd", toPort: "in-1", type: "custom", custom: true },'
      + '{ from: "na", fromPort: "out-0", to: "sd", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "q1", fromPort: "out-0", to: "na", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    const seq2 = (sandbox._buildWorkflowContextForNode(sumNode).upstream || []).map(item => item.label);
    if (JSON.stringify(seq1) !== JSON.stringify(seq2)) {
      throw new Error('边序翻转后上游顺序应稳定：' + JSON.stringify(seq1) + ' vs ' + JSON.stringify(seq2));
    }
    if (seq1.join(',') !== '问题,力学部分,我的总结,AI 总结') {
      throw new Error('上游应按 timestamp 规范排序：' + seq1.join(','));
    }
  } finally {
    sandbox.escapeHtml = realEsc;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  // 3. 静态契约：建点带 title 字段（新节点不用等编辑就落形状）
  const customSrc = fs.readFileSync('src/static/js/graph-custom.js', 'utf8');
  if (!/title: '',/.test(customSrc)) throw new Error('createManualNode 未落 title 字段');
  return true;
});

check('T328 追问来源卡全文：分析步穿过问题节点取 A（full 条目），模块步同规则', () => {
  // 用户实测根因（T328）：追问链 A→问题→分析，旧 _findQuestionContentUpstream
  // 找到问题节点就停，分析请求只带裸问题——画布问答不写会话消息表，模型零
  // 上下文下把机械波的 T·Δs 读成热力学 T·ΔS。本契约钉住修复后的取材形状。
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: [], removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t328_followup_full';
  try {
    const longContent = '张力沿弧长积分得势能 dU=T·½u_x²dx；小振幅下弦元水平投影长度近似为 dx。'.repeat(40)
      + '\n```html\n<!DOCTYPE html><html><body>巨型页面</body></html>\n```\n';
    const aNode = { id: 'A', kind: 'module', moduleKey: 'physics', manual: false, messageIndex: -1, timestamp: 100, content: longContent };
    const qNode = { id: 'q', kind: 'user', manual: true, messageIndex: -1, timestamp: 200, content: '为什么认为做功为TΔs，如果力合力和位移点乘似乎不能直接得到这个近似' };
    const ansNode = { id: 'ans', kind: 'answer', manual: false, messageIndex: -1, timestamp: 201, content: '', analysis: '' };
    const modNode = { id: 'mod', kind: 'module', moduleKey: 'math', manual: false, messageIndex: -1, timestamp: 300, content: '' };
    vm.runInContext('graphView.nodes = [' + [aNode, qNode, ansNode, modNode].map(n => JSON.stringify(n)).join(',') + '];'
      + 'graphView.nodeById = { A: graphView.nodes[0], q: graphView.nodes[1], ans: graphView.nodes[2], mod: graphView.nodes[3] };'
      + 'graphView.defaultEdges = []; graphView.edges = ['
      + '{ from: "A", fromPort: "out-0", to: "q", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "q", fromPort: "out-0", to: "ans", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "ans", fromPort: "out-1", to: "mod", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    // 1) 来源定位：从分析节点与模块节点上溯都命中 A
    if (sandbox._followupSourceNodeId(ansNode) !== 'A') throw new Error('分析节点应定位到追问来源卡 A');
    if (sandbox._followupSourceNodeId(modNode) !== 'A') throw new Error('模块节点应定位到追问来源卡 A');
    // 2) 分析步：A 进 upstream 且 full＋超 800 额度＋summary 置空＋html 围栏折叠
    const ctx = sandbox._buildAnalysisWorkflowContext(ansNode, qNode.content, { kind: 'answer', label: '问题分析' });
    if (ctx.mode !== 'analysis' || ctx.question !== qNode.content) throw new Error('分析上下文形状不对');
    const aEntry = (ctx.upstream || []).find(item => item.label === '物理视角');
    if (!aEntry) throw new Error('分析步 upstream 缺追问来源卡条目');
    if (aEntry.full !== true) throw new Error('A 条目未标 full');
    if (aEntry.content.length <= 800) throw new Error('A 条目未获大额度（仍被 800 截断）');
    if (aEntry.summary !== '') throw new Error('A 条目 summary 应置空（否则后端 summary 优先会截走全文）');
    if (aEntry.content.includes('```html')) throw new Error('A 条目 html 围栏应折叠');
    const qEntry = (ctx.upstream || []).find(item => item.label === '问题');
    if (!qEntry || qEntry.full) throw new Error('问题条目不应标 full');
    // 3) 模块步同规则
    const modCtx = sandbox._buildWorkflowContextForNode(modNode);
    const modA = (modCtx.upstream || []).find(item => item.label === '物理视角');
    if (!modA || modA.full !== true || modA.content.length <= 800) throw new Error('模块步的 A 条目也应 full＋大额度');
    // 4) 根问题链（无追问来源）：无任何 full 条目，字节与旧口径一致
    const rootQ = { id: 'rq', kind: 'user', manual: true, messageIndex: -1, timestamp: 1, content: '根问题' };
    const rootA = { id: 'ra', kind: 'answer', manual: false, messageIndex: -1, timestamp: 2, content: '', analysis: '' };
    vm.runInContext('graphView.nodes = [' + JSON.stringify(rootQ) + ',' + JSON.stringify(rootA) + '];'
      + 'graphView.nodeById = { rq: graphView.nodes[0], ra: graphView.nodes[1] };'
      + 'graphView.edges = [{ from: "rq", fromPort: "out-0", to: "ra", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    const rootCtx = sandbox._buildAnalysisWorkflowContext(rootA, '根问题', { kind: 'answer', label: '问题分析' });
    if ((rootCtx.upstream || []).some(item => item.full)) throw new Error('根问题链不应有 full 条目');
    if ((rootCtx.upstream || []).length !== 1) throw new Error('根问题链 upstream 应只有问题条目');
  } finally {
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('T331/T332/T333 追问来源卡豁免 answer-filter＋透明节点穿透＋隐藏分析取最近', () => {
  // 画布取材策略统一·第一步（docs/archive/画布取材策略统一-实施计划-2026-10-15.md）三条缺口一次钉住：
  // T331 来源卡是「问题分析」卡时不再被 answer-filter 整条剔出（否则 full 落空、被追问内容缺席）；
  // T332 来源卡与问题之间隔 junction/hub 时穿透取实体节点（透明节点不占名额）；
  // T333 双层链上隐藏分析取最近的直接父分析（模块步 T333a／分析步 T333b 同口径）。
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: [], removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t331_answer_source';
  try {
    // 场景一（T331）：对「问题分析(X)」拖追问——来源卡本身是 answer 卡
    const xAns = { id: 'X', kind: 'answer', manual: false, messageIndex: -1, timestamp: 10, content: '', analysis: 'X 的分析正文：张力沿弧长积分得势能。'.repeat(60) };
    const xq = { id: 'xq', kind: 'user', manual: true, messageIndex: -1, timestamp: 20, content: '针对 X 追问：这里为什么用弧长积分' };
    const xAns2 = { id: 'X2', kind: 'answer', manual: false, messageIndex: -1, timestamp: 21, content: '', analysis: '' };
    vm.runInContext('graphView.nodes = [' + [xAns, xq, xAns2].map(n => JSON.stringify(n)).join(',') + '];'
      + 'graphView.nodeById = { X: graphView.nodes[0], xq: graphView.nodes[1], X2: graphView.nodes[2] };'
      + 'graphView.defaultEdges = []; graphView.edges = ['
      + '{ from: "X", fromPort: "out-0", to: "xq", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "xq", fromPort: "out-0", to: "X2", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    if (sandbox._followupSourceNodeId(xAns2) !== 'X') throw new Error('T331：来源应定位到分析卡 X');
    const xCtx = sandbox._buildAnalysisWorkflowContext(xAns2, xq.content, { kind: 'answer', label: '问题分析' });
    const xEntry = (xCtx.upstream || []).find(item => item.label === '问题分析');
    if (!xEntry) throw new Error('T331：来源为分析卡时应进 upstream（不再被 answer-filter 剔出）');
    if (xEntry.full !== true) throw new Error('T331：豁免的分析卡条目应标 full');
    if (xEntry.summary !== '') throw new Error('T331：full 条目 summary 应置空');
    if (xEntry.content.length <= 800) throw new Error('T331：full 条目应获 6000 大额度');
    if (!xEntry.content.startsWith('X 的分析正文')) throw new Error('T331：full 条目 content 应是分析正文（_nodeOutputContent 对 answer 返回 analysis）');

    // 场景二（T332）：问题与来源卡之间隔 junction——应穿透取实体来源 S
    const sNode = { id: 'S', kind: 'module', moduleKey: 'physics', manual: false, messageIndex: -1, timestamp: 5, content: 'S 的实体内容：波速 v=fλ。' };
    const jNode = { id: 'J', kind: 'junction', manual: false, messageIndex: -1, timestamp: 6, content: '' };
    const jq = { id: 'jq', kind: 'user', manual: true, messageIndex: -1, timestamp: 30, content: '穿过 junction 的追问' };
    const jAns = { id: 'JA', kind: 'answer', manual: false, messageIndex: -1, timestamp: 31, content: '', analysis: '' };
    vm.runInContext('graphView.nodes = [' + [sNode, jNode, jq, jAns].map(n => JSON.stringify(n)).join(',') + '];'
      + 'graphView.nodeById = { S: graphView.nodes[0], J: graphView.nodes[1], jq: graphView.nodes[2], JA: graphView.nodes[3] };'
      + 'graphView.defaultEdges = []; graphView.edges = ['
      + '{ from: "S", fromPort: "out-0", to: "J", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "J", fromPort: "out-0", to: "jq", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "jq", fromPort: "out-0", to: "JA", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    if (sandbox._followupSourceNodeId(jAns) !== 'S') throw new Error('T332：应穿透 junction 取实体来源 S，而不是透明节点 J');
    const jCtx = sandbox._buildAnalysisWorkflowContext(jAns, jq.content, { kind: 'answer', label: '问题分析' });
    const sEntry = (jCtx.upstream || []).find(item => item.label === '物理视角');
    if (!sEntry || sEntry.full !== true || sEntry.content.indexOf('波速') === -1) throw new Error('T332：穿透后 S 条目应 full 且带实体内容');

    // 场景三（T333）：双层追问链 问题A→分析(A)→A1→追问A1→分析(A1)→A11
    const aQ = { id: 'AQ', kind: 'user', manual: true, messageIndex: -1, timestamp: 100, content: '根问题 A' };
    const aAns = { id: 'AA', kind: 'answer', manual: false, messageIndex: -1, timestamp: 101, content: '', analysis: '第一层分析（问题分析(A)）' };
    const m1 = { id: 'M1', kind: 'module', moduleKey: 'physics', manual: false, messageIndex: -1, timestamp: 110, content: '第一层模块' };
    const q1 = { id: 'Q1', kind: 'user', manual: true, messageIndex: -1, timestamp: 200, content: '追问 A1' };
    const ans1 = { id: 'AA1', kind: 'answer', manual: false, messageIndex: -1, timestamp: 201, content: '', analysis: '第二层分析（问题分析(A1)）' };
    const m11 = { id: 'M11', kind: 'module', moduleKey: 'math', manual: false, messageIndex: -1, timestamp: 210, content: '第二层模块' };
    vm.runInContext('graphView.nodes = [' + [aQ, aAns, m1, q1, ans1, m11].map(n => JSON.stringify(n)).join(',') + '];'
      + 'graphView.nodeById = { AQ: graphView.nodes[0], AA: graphView.nodes[1], M1: graphView.nodes[2], Q1: graphView.nodes[3], AA1: graphView.nodes[4], M11: graphView.nodes[5] };'
      + 'graphView.defaultEdges = []; graphView.edges = ['
      + '{ from: "AQ", fromPort: "out-0", to: "AA", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "AA", fromPort: "out-1", to: "M1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "M1", fromPort: "out-0", to: "Q1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "Q1", fromPort: "out-0", to: "AA1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "AA1", fromPort: "out-1", to: "M11", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    // T334 第二步：analysis 特殊字段退役——两层分析按普通祖先摘要进 upstream
    // （answer-filter 与 filter 的 T331 豁免逻辑一并消解：分析本就是普通祖先）。
    // 模块步目标自身条目保留（重生成看旧文，T263 行为）
    const m11Ctx = sandbox._buildWorkflowContextForNode(m11);
    if ('analysis' in m11Ctx) throw new Error('T334 第二步：模块步不应再发 analysis 特殊字段');
    const m11Ans = (m11Ctx.upstream || []).filter(item => item.label === '问题分析');
    if (m11Ans.length !== 2) throw new Error('双层链两条分析应按普通祖先进 upstream，实际 ' + m11Ans.length);
    if (m11Ans[0].content !== '第一层分析（问题分析(A)）' || m11Ans[1].content !== '第二层分析（问题分析(A1)）') throw new Error('两层分析条目顺序/内容不对');
    if (m11Ans.some(item => item.full || item.content.length > 800)) throw new Error('分析摘要条目应走 800 档、不标 full');
    const m1Entry = (m11Ctx.upstream || []).find(item => item.label === '物理视角');
    if (!m1Entry || m1Entry.full !== true) throw new Error('T333a 场景：来源卡 M1 条目应 full');
    // 分析步（AA1）：链上第一层分析按摘要进 upstream；目标自身（AA1）不是
    // 自己的祖先、不得进上游（旧口径靠 answer-filter 顺手剔掉，filter 退役后
    // 由显式规则接管，否则问题文本会随空 analysis 回退重复进 shared 段）
    const ans1Ctx = sandbox._buildAnalysisWorkflowContext(ans1, q1.content, { kind: 'answer', label: '问题分析' });
    if ('analysis' in ans1Ctx) throw new Error('T334 第二步：分析步不应再发 analysis 特殊字段');
    const ans1Ans = (ans1Ctx.upstream || []).filter(item => item.label === '问题分析');
    if (ans1Ans.length !== 1 || ans1Ans[0].content !== '第一层分析（问题分析(A)）') throw new Error('分析步上游应只含第一层分析摘要条目（目标自身 AA1 不应出现）');
    // 根链回归：单层根链无分析祖先，上游不应出现分析条目
    const aaCtx = sandbox._buildAnalysisWorkflowContext(aAns, aQ.content, { kind: 'answer', label: '问题分析' });
    if ((aaCtx.upstream || []).some(item => item.label === '问题分析')) throw new Error('单层根链不应有问题分析条目');
  } finally {
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('T340 question 锚最近问题节点：深链下游 question=最近追问，单问题链同值字节零变', () => {
  // 旧 allUpstream.find 在 timestamp 升序里取到最早的根问题——深链追问后模块步/
  // 分析兜底/空白节点的「原始问题」全是最初那问，真正的追问只剩 800 字一条
  // （用户实测：问链条后面的节点，回答跟着最初的问题跑）。修后 question 与来源卡
  // 同锚 _nearestQuestionNodeUpstream（总纲"最近"口径）；单问题链最近＝最早。
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: [], removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_t340_nearest_question';
  try {
    // 双层链 问题A→分析(A)→M1→追问A1→分析(A1)→M11（T333 场景三同形）
    const aQ = { id: 'AQ', kind: 'user', manual: true, messageIndex: -1, timestamp: 100, content: '根问题 A' };
    const aAns = { id: 'AA', kind: 'answer', manual: false, messageIndex: -1, timestamp: 101, content: '', analysis: '第一层分析（问题分析(A)）' };
    const m1 = { id: 'M1', kind: 'module', moduleKey: 'physics', manual: false, messageIndex: -1, timestamp: 110, content: '第一层模块' };
    const q1 = { id: 'Q1', kind: 'user', manual: true, messageIndex: -1, timestamp: 200, content: '追问 A1' };
    const ans1 = { id: 'AA1', kind: 'answer', manual: false, messageIndex: -1, timestamp: 201, content: '', analysis: '第二层分析（问题分析(A1)）' };
    const m11 = { id: 'M11', kind: 'module', moduleKey: 'math', manual: false, messageIndex: -1, timestamp: 210, content: '第二层模块' };
    vm.runInContext('graphView.nodes = [' + [aQ, aAns, m1, q1, ans1, m11].map(n => JSON.stringify(n)).join(',') + '];'
      + 'graphView.nodeById = { AQ: graphView.nodes[0], AA: graphView.nodes[1], M1: graphView.nodes[2], Q1: graphView.nodes[3], AA1: graphView.nodes[4], M11: graphView.nodes[5] };'
      + 'graphView.defaultEdges = []; graphView.edges = ['
      + '{ from: "AQ", fromPort: "out-0", to: "AA", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "AA", fromPort: "out-1", to: "M1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "M1", fromPort: "out-0", to: "Q1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "Q1", fromPort: "out-0", to: "AA1", toPort: "in-0", type: "custom", custom: true },'
      + '{ from: "AA1", fromPort: "out-1", to: "M11", toPort: "in-0", type: "custom", custom: true }];', sandbox);
    if (sandbox._buildWorkflowContextForNode(m11).question !== '追问 A1') {
      throw new Error('深链模块步 question 应锚最近的追问 A1，实际：' + sandbox._buildWorkflowContextForNode(m11).question);
    }
    // 分析步兜底路径（调用方不传问题文本时从取材函数拿）：同锚最近追问
    if (sandbox._buildAnalysisWorkflowContext(ans1, '', { kind: 'answer', label: '问题分析' }).question !== '追问 A1') {
      throw new Error('分析步 question 兜底也应锚最近追问 A1');
    }
    // 单问题链回归：第一层模块只看得到根问题，新旧同值
    if (sandbox._buildWorkflowContextForNode(m1).question !== '根问题 A') {
      throw new Error('第一层模块 question 仍应是根问题 A（单问题链字节不变红线）');
    }
    // 空白节点路径：_nearestUserInPath 反向扫（根→目标序取最后一个 user）
    const lastQ = sandbox._nearestUserInPath([
      { kind: 'user', content: '根' }, { kind: 'answer', content: '' },
      { kind: 'user', content: '追' }, { kind: 'module', content: '' },
    ]);
    if (!lastQ || lastQ.content !== '追') throw new Error('_nearestUserInPath 应取离目标最近的 user');
    if (sandbox._nearestUserInPath([{ kind: 'module' }]) !== null) throw new Error('无 user 的路径应返回 null');
    if (sandbox._nearestUserInPath([]) !== null) throw new Error('空路径应返回 null');
    if (sandbox._nearestUserInPath(null) !== null) throw new Error('null 路径应返回 null');
  } finally {
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('笔记本编辑模式（2026-10-10 ①）：总结类编辑升级全屏左右分栏，左侧上游参考右侧书写＋标题', () => {
  const realEsc = sandbox.escapeHtml;
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  const prevGet = sandbox.window.getGraphState, prevSave = sandbox.window.saveGraphState, prevSid = sandbox.window.getCurrentSessionId;
  const realDoc = sandbox.document;
  const emptyState = () => ({ collapsed: {}, hidden: {}, positions: {}, pinned: {}, sizes: {}, pan: { x: 80, y: 80 }, zoom: 0.9, layoutVersion: 1, connections: null, removedEdges: [], portCounts: {}, inputPortCounts: {}, groups: [], customNodes: [], harnessDeleted: {}, harnessCheckpoint: null });
  let mem = emptyState();
  sandbox.window.getGraphState = () => mem;
  sandbox.window.saveGraphState = (_sid, state) => { mem = state; };
  sandbox.window.getCurrentSessionId = () => 'sess_nb_2026_10_10';
  const userNode = { id: 'q1', kind: 'user', messageIndex: -1, timestamp: 1, content: '什么是角动量守恒' };
  const noteNode = { id: 'nt1', kind: 'note', moduleKey: 'note', manual: true, messageIndex: -1, timestamp: 2, title: '', content: '旧内容' };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(userNode) + ',' + JSON.stringify(noteNode) + '];'
    + 'graphView.nodeById = { q1: graphView.nodes[0], nt1: graphView.nodes[1] }; graphView.defaultEdges = [];', sandbox);
  vm.runInContext('graphView.edges = [{ from: "q1", fromPort: "out-0", to: "nt1", toPort: "in-0", type: "custom", custom: true }];', sandbox);
  let overlay = null;
  const docStub = {
    createElement: () => {
      const el = { className: '', innerHTML: '', style: {}, listeners: {},
        addEventListener(t, fn) { this.listeners[t] = fn; },
        remove() {} };
      return el;
    },
    getElementById: () => null,
    body: { appendChild: () => {} },
  };
  sandbox.document = docStub;
  try {
    // 1. 编辑入口产出笔记本骨架：左上游参考（含上游「问题」条目）＋右标题输入与正文框
    sandbox.editCustomNodeContent('nt1');
    overlay = vm.runInContext('moduleNodeModalOverlay', sandbox);
    if (!overlay || overlay.className !== 'graph-notebook-overlay') throw new Error('编辑总结应开笔记本全屏层，实际 ' + (overlay && overlay.className));
    if (!String(overlay.innerHTML).includes('graph-notebook-src-col')) throw new Error('缺上游参考列');
    if (!String(overlay.innerHTML).includes('上游参考')) throw new Error('缺上游参考标题');
    if (!String(overlay.innerHTML).includes('>问题</span>')) throw new Error('上游参考应含「问题」条目');
    if (String(overlay.innerHTML).includes('>我的总结</span>')) throw new Error('参考列不应含节点自身（生成语义的自身条目要剔除）');
    if (!String(overlay.innerHTML).includes('customNodeTitleBox')) throw new Error('缺标题输入框');
    if (!String(overlay.innerHTML).includes('customNodeContentBox')) throw new Error('缺正文书写框');
    if (!String(overlay.innerHTML).includes('旧内容')) throw new Error('正文框应预填现内容');
    // 2. 保存写回：标题落节点、内容更新、状态与摘要同步
    const fields = {
      customNodeTitleBox: { value: '  力学总结  ' },
      customNodeContentBox: { value: '新写的总结' },
    };
    docStub.getElementById = id => fields[id] || null;
    sandbox.saveCustomNodeContent('nt1');
    const saved = vm.runInContext('graphView.nodeById.nt1', sandbox);
    if (saved.title !== '力学总结') throw new Error('保存应落裁剪后的标题，实际 ' + JSON.stringify(saved.title));
    if (saved.content !== '新写的总结') throw new Error('保存应更新内容');
    if (saved.status !== 'done') throw new Error('有内容状态应为 done');
    if (vm.runInContext('moduleNodeModalOverlay', sandbox)) throw new Error('保存后应关层');
    // 3. 我的回答也走笔记本（manual answer 进编辑门）；带 messageIndex 的官方回答拒绝
    const manualNode = { id: 'ma1', kind: 'answer', manual: true, moduleKey: 'manual', messageIndex: -1, timestamp: 5, content: '' };
    vm.runInContext('graphView.nodes.push(' + JSON.stringify(manualNode) + '); graphView.nodeById.ma1 = graphView.nodes[graphView.nodes.length - 1];', sandbox);
    sandbox.editCustomNodeContent('ma1');
    if (vm.runInContext('moduleNodeModalOverlay', sandbox) == null) throw new Error('我的回答应可进笔记本编辑');
    sandbox.closeModuleNodeModal();
    // 3b. 直接回答（direct）也进笔记本（2026-11-19）：messageIndex<0 放行，弹层标题用品类名
    const directNode = { id: 'dr1', kind: 'direct', moduleKey: 'direct', messageIndex: -1, timestamp: 6, content: '' };
    vm.runInContext('graphView.nodes.push(' + JSON.stringify(directNode) + '); graphView.nodeById.dr1 = graphView.nodes[graphView.nodes.length - 1];', sandbox);
    sandbox.editCustomNodeContent('dr1');
    const drOverlay = vm.runInContext('moduleNodeModalOverlay', sandbox);
    if (drOverlay == null) throw new Error('直接回答应可进笔记本编辑');
    if (!String(drOverlay.innerHTML).includes('编辑：直接回答')) throw new Error('直答编辑层标题应为「编辑：直接回答」');
    sandbox.closeModuleNodeModal();
    // 3c. 问题节点（2026-12-12）：手建卡进笔记本（卡面小输入框改长文憋屈，上游参考有用）；
    // 消息派生卡正文在消息里，仍拒绝（走全屏渲染态编辑改 Φ 覆盖）
    sandbox.editCustomNodeContent('q1');
    const qOverlay = vm.runInContext('moduleNodeModalOverlay', sandbox);
    if (qOverlay == null) throw new Error('问题节点应可进笔记本编辑');
    if (!String(qOverlay.innerHTML).includes('编辑：问题')) throw new Error('问题编辑层标题应为「编辑：问题」');
    if (!String(qOverlay.innerHTML).includes('什么是角动量守恒')) throw new Error('问题编辑层应预填现内容');
    sandbox.closeModuleNodeModal();
    const msgUserNode = { id: 'qm1', kind: 'user', messageIndex: 0, timestamp: 7, content: '' };
    vm.runInContext('graphView.nodes.push(' + JSON.stringify(msgUserNode) + '); graphView.nodeById.qm1 = graphView.nodes[graphView.nodes.length - 1];', sandbox);
    sandbox.editCustomNodeContent('qm1');
    if (vm.runInContext('moduleNodeModalOverlay', sandbox) != null) throw new Error('消息派生问题节点不应进笔记本（正文在消息里）');
    // 3d. 卡面头部（2026-12-12）：手建问题卡挂编辑铅笔＋两枚全屏钮；消息派生卡不挂
    // 笔记本铅笔（正文在消息里），但全屏钮必须挂出来（旧取材只读 node.content 会漏）
    const qHtml = String(sandbox._renderNodeHtml({ id: 'q1', kind: 'user', messageIndex: -1, timestamp: 1, content: '什么是角动量守恒' }, [], { portCounts: {}, inputPortCounts: {}, expandedAnswers: {} }));
    if (!qHtml.includes('data-act="custom-edit"') || !qHtml.includes('title="编辑问题"')) throw new Error('手建问题卡头部缺编辑铅笔');
    if (!qHtml.includes('data-act="fs-open"')) throw new Error('手建问题卡头部缺本页全屏钮');
    const mqHtml = String(sandbox._renderNodeHtml({ id: 'qm2', kind: 'user', messageIndex: 0, timestamp: 2 }, [{ content: '消息问题' }], { portCounts: {}, inputPortCounts: {}, expandedAnswers: {} }));
    if (mqHtml.includes('data-act="custom-edit"')) throw new Error('消息派生问题卡不应挂笔记本编辑铅笔');
    if (!mqHtml.includes('data-act="fs-open"')) throw new Error('消息派生问题卡应挂本页全屏钮');
    // 4. 标签词表：有标题用标题（与喂料标签同源）
    if (sandbox._notebookSourceLabel({ kind: 'note', title: '光学' }) !== '光学') throw new Error('参考条目标签应优先标题');
    if (sandbox._notebookSourceLabel({ kind: 'user' }) !== '问题') throw new Error('user 条目标签应为「问题」');
    if (sandbox._notebookSourceLabel({ kind: 'answer', manual: true }) !== '我的回答') throw new Error('manual answer 条目应回落品类名');
    if (sandbox._notebookSourceLabel({ kind: 'direct', title: '速答' }) !== '速答') throw new Error('direct 条目应优先标题');
    if (sandbox._notebookSourceLabel({ kind: 'direct' }) !== '直接回答') throw new Error('direct 条目无标题应回落品类名');
    // 5. 静态契约：浮层必须自带文字色——body 默认色是黑（应用各组件各自上色），
    //    参考正文是原生 markdown 元素不挂组件类，漏了 text-primary 整片黑字不可读
    const cssSrc = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
    if (!/\.graph-notebook-overlay\s*\{[^}]*color:\s*var\(--text-primary\)/s.test(cssSrc)) {
      throw new Error('笔记本浮层未自带 text-primary 文字色（深色下参考正文黑字不可读）');
    }
  } finally {
    sandbox.document = realDoc;
    sandbox.escapeHtml = realEsc;
    sandbox.window.getGraphState = prevGet;
    sandbox.window.saveGraphState = prevSave;
    sandbox.window.getCurrentSessionId = prevSid;
    vm.runInContext('moduleNodeModalOverlay = null; graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

check('节点全屏阅读（2026-10-10 ⑦）：内容节点头部纯图标双全屏钮＋本页全屏层＋新窗口交接', () => {
  // 1. 静态契约：渲染侧注入点在位（共享头部＋内联头部各一处）
  const grSrc = fs.readFileSync('src/static/js/graph-render.js', 'utf8');
  if (!grSrc.includes("typeof _nodeFsTogglesHtml === 'function' ? _nodeFsTogglesHtml(node, message) : ''")) throw new Error('内联头部缺全屏钮注入');
  if (!grSrc.includes("typeof _nodeFsTogglesHtml === 'function' ? _nodeFsTogglesHtml(node) : ''")) throw new Error('共享头部（知识点等卡）缺全屏钮注入');
  // 2. viz 工具栏纯图标：按钮不再拼中文文字（title 兜底提示保留）；
  //    「没看懂」钮已随 T335 整体退役（2026-10-17），工具栏余三钮。
  const rSrc = fs.readFileSync('src/static/js/render.js', 'utf8');
  for (const tail of [' 全屏</button>', ' 复制</button>', ' 新窗口</button>']) {
    if (rSrc.includes(tail)) throw new Error('viz 工具栏按钮仍带中文文字：' + JSON.stringify(tail));
  }
  if (!rSrc.includes("UI_ICON_SVG.expand + '</button>'") || !rSrc.includes("UI_ICON_SVG.external + '</button>'")) throw new Error('viz 全屏/新窗口按钮缺图标');
  // 3. DOM：有内容的总结节点开本页全屏层——玻璃档＋正文＋两枚头钮（按钮内无中文文字）
  //    沙箱是全域共享的：所有桩必须在 finally 全量还原，且用例保持同步
  //    （沙箱内渲染器全缺席 → openNodeNewWindow 无 await 点，同步落盘，无需 async）
  const realEsc = sandbox.escapeHtml;
  const realDoc = sandbox.document;
  const realOpen = sandbox.window.open;
  const realSession = sandbox.sessionStorage;
  const realLocation = sandbox.location;
  const realToast = sandbox.showToast;
  // 沙箱里裸 escapeHtml 解析到 loose 代理（恒返回 0），标题/正文会被吞——同笔记本用例先桩掉
  sandbox.escapeHtml = t => (t == null ? '' : String(t));
  const noteNode = { id: 'nt9', kind: 'note', moduleKey: 'note', manual: true, messageIndex: -1, timestamp: 9, title: '力学总结', content: '角动量守恒的直观理解' };
  vm.runInContext('graphView.nodes = [' + JSON.stringify(noteNode) + ']; graphView.nodeById = { nt9: graphView.nodes[0] }; graphView.edges = []; graphView.defaultEdges = [];', sandbox);
  const docStub = {
    createElement: () => ({ className: '', innerHTML: '', style: {}, listeners: {},
      addEventListener(t, fn) { this.listeners[t] = fn; }, remove() {} }),
    getElementById: () => null,
    body: { appendChild: () => {} },
  };
  sandbox.document = docStub;
  const ssStore = {};
  sandbox.sessionStorage = {
    setItem: (k, v) => { ssStore[k] = String(v); },
    getItem: k => (k in ssStore ? ssStore[k] : null),
    removeItem: k => { delete ssStore[k]; },
  };
  sandbox.location = { protocol: 'http:' };
  let openedUrl = '';
  sandbox.window.open = url => { openedUrl = String(url); return {}; };
  sandbox.showToast = () => {};
  // 剪 await 点：沙箱里 renderMermaidInElement 存在且为 async，openNodeNewWindow 会
  // await 它——后续微任务跑在桩还原之后。临时置空让新窗口链路全程同步，finally 还原。
  const hadMermaid = vm.runInContext('typeof renderMermaidInElement === "function"', sandbox);
  const realMermaidFn = hadMermaid ? vm.runInContext('renderMermaidInElement', sandbox) : null;
  if (hadMermaid) vm.runInContext('renderMermaidInElement = undefined', sandbox);
  try {
    sandbox.openNodeFullscreen('nt9');
    let overlay = vm.runInContext('nodeFsOverlay', sandbox);
    if (!overlay || overlay.className !== 'graph-node-fs-overlay') throw new Error('应开节点全屏层，实际 ' + (overlay && overlay.className));
    const html = String(overlay.innerHTML);
    if (!html.includes('graph-node-fs aurora-glass aurora-glass--panel')) throw new Error('全屏层未挂玻璃档');
    if (!html.includes('graph-node-fs-content') || !html.includes('角动量守恒的直观理解')) throw new Error('正文缺内容');
    if (!html.includes('力学总结')) throw new Error('标题应用节点标题');
    if (!html.includes('title="新窗口全屏"')) throw new Error('头钮缺新窗口全屏');
    if (/全屏<\/button>|新窗口<\/button>/.test(html)) throw new Error('头钮应为纯图标（不得有中文文字）');
    sandbox.closeNodeFullscreen();
    if (vm.runInContext('nodeFsOverlay', sandbox) != null) throw new Error('关闭后应清层');
    // 4. 无内容不挂钮；viz 模块不重复挂（卡片工具栏自带全屏）
    if (sandbox._nodeFsTogglesHtml({ id: 'e1', kind: 'note', messageIndex: -1, content: '' }) !== '') throw new Error('无内容节点不应挂全屏钮');
    if (sandbox._nodeFsTogglesHtml({ id: 'v1', kind: 'module', moduleKey: 'viz', messageIndex: -1, content: 'x' }) !== '') throw new Error('viz 模块不应重复挂全屏钮');
    // 4b. 问题节点（2026-12-12）：消息派生的根/追问卡正文住在消息里（没有 node.content），
    //     旧取材只读 content → 有正文却挂不出本页全屏。手建卡个别文本落 label，同样兜底。
    const msgUser = { id: 'q9', kind: 'user', messageIndex: 0, timestamp: 9, content: '' };
    const userMsg = { content: '消息里的问题正文', timestamp: 9 };
    if (!String(sandbox._nodeFsTogglesHtml(msgUser, userMsg)).includes('data-act="fs-open"')) {
      throw new Error('消息派生问题节点应挂本页全屏钮');
    }
    if (sandbox._nodeFsSourceText(msgUser, userMsg) !== '消息里的问题正文') throw new Error('问题节点全屏取材应回落消息正文');
    if (sandbox._nodeFsSourceText({ id: 'q8', kind: 'user', messageIndex: -1, content: '', label: 'label 里的问题' }, null) !== 'label 里的问题') {
      throw new Error('问题节点全屏取材应回落 label');
    }
    // 5. 新窗口：sessionStorage 交接按 token 分键＋打开 /content-preview.html?t=<token>（486 串窗）
    sandbox.openNodeNewWindow('nt9');
    const mOpen = String(openedUrl).match(/^\/content-preview\.html\?t=([A-Za-z0-9%_-]+)$/);
    if (!mOpen) throw new Error('新窗口应打开 /content-preview.html?t=<token>，实际 ' + openedUrl);
    const handoffToken = decodeURIComponent(mOpen[1]);
    if (!handoffToken) throw new Error('交接 token 为空');
    const page = ssStore['phymathia_content_preview_' + handoffToken] || '';
    if (!ssStore['phymathia_content_preview_theme_' + handoffToken]) throw new Error('主题交接键缺 token 后缀');
    if ('phymathia_content_preview' in ssStore || 'phymathia_content_preview_theme' in ssStore) {
      throw new Error('仍在写静态单键（486：快速连开两扇必串窗）');
    }
    if (!page.includes('<!DOCTYPE html>') || !page.includes('角动量守恒的直观理解') || !page.includes('/vendor/katex/katex.min.css')) throw new Error('预览文档缺内容/katex 样式链');
    // 6. CSS 契约：全屏层必须自带 text-primary 文字色（同笔记本，深色下黑字不可读的教训）
    const cssSrc = fs.readFileSync('src/static/css/graph-override.css', 'utf8');
    if (!/\.graph-node-fs-overlay\s*\{[^}]*color:\s*var\(--text-primary\)/s.test(cssSrc)) {
      throw new Error('节点全屏层未自带 text-primary 文字色');
    }
    // 7. 预览页：按 URL 上的 token 认自己的交接键＋sandbox iframe（安全模型与 viz-preview 同款）
    const cpSrc = fs.readFileSync('src/static/content-preview.html', 'utf8');
    if (!cpSrc.includes('location.search') || !cpSrc.includes("'phymathia_content_preview_' + t") || !cpSrc.includes('sandbox="allow-scripts"')) throw new Error('content-preview.html 缺按 token 分键的读取或沙箱 iframe');
  } finally {
    sandbox.document = realDoc;
    sandbox.escapeHtml = realEsc;
    sandbox.window.open = realOpen;
    if (realSession === undefined) delete sandbox.sessionStorage; else sandbox.sessionStorage = realSession;
    if (realLocation === undefined) delete sandbox.location; else sandbox.location = realLocation;
    if (realToast === undefined) delete sandbox.showToast; else sandbox.showToast = realToast;
    if (hadMermaid) {
      sandbox.__smokeRealMermaid = realMermaidFn;
      vm.runInContext('renderMermaidInElement = window.__smokeRealMermaid; delete window.__smokeRealMermaid;', sandbox);
      delete sandbox.__smokeRealMermaid;
    }
    vm.runInContext('nodeFsOverlay = null; graphView.nodes = []; graphView.edges = []; graphView.nodeById = {}; graphView.defaultEdges = [];', sandbox);
  }
  return true;
});

// ===== T74（2026-10-25）：Φ 建点内容回填链的守护断言 =====
// 回填链路＝apply 成功 → _generateHarnessCreatedContent → runWorkflowNodes：此前
// battery 只测后端 op 层，前端这半无人守护（2026-09-29 曾因此把「回填不存在」
// 误报成 bug）。行为半在沙箱真跑 kind 路由（走 harness-apply 的冒烟出口），
// 静态半锁住接线不许被删。P2 配方侧 on_generated 的同口径回填已有行为断言
// （上文「配方 on_generated 编排」用例的 out.generated）。
check('Φ 建点内容回填（T74）：AI 底座批量送工作流、relation 走 fromPhi 直通、人工节点不生成', () => {
  const nodes = [
    { id: 'bf-m', kind: 'module' },
    { id: 'bf-b', kind: 'blank' },
    { id: 'bf-s', kind: 'summary' },
    { id: 'bf-a', kind: 'answer', manual: false },
    { id: 'bf-i', kind: 'blank' },   // 经 op.id 取到
    { id: 'bf-t', kind: 'module' },  // 经 op.temp_id 取到
    { id: 'bf-am', kind: 'answer', manual: true },  // 手写回答：不回填
    { id: 'bf-n', kind: 'note' },                     // 人工节点族：不生成
    { id: 'bf-h', kind: 'human_note' },
    { id: 'bf-u', kind: 'user' },
    { id: 'bf-r', kind: 'relation' },                 // 联系节点：另一条直通
  ];
  const prevNodes = sandbox.window.getGraphViewNodes;
  const prevRun = sandbox.window.runWorkflowNodes;
  const prevRel = sandbox.window.generateRelationNode;
  const batches = [];
  const relCalls = [];
  sandbox.window.getGraphViewNodes = () => nodes;
  sandbox.window.runWorkflowNodes = ids => { batches.push(ids); };
  sandbox.window.generateRelationNode = (id, opt) => { relCalls.push({ id, opt }); };
  try {
    const ops = [
      ...nodes.filter(n => n !== nodes[4] && n !== nodes[5]).map(n => ({ op: 'create_node', assigned_id: n.id })),
      { op: 'create_node', id: 'bf-i' },
      { op: 'create_node', temp_id: 'bf-t' },
      { op: 'create_node', assigned_id: 'bf-ghost' },  // 画布上不存在：安全跳过
      { op: 'update_node', id: 'bf-m', patch: {} },    // 非 create op 不参与
    ];
    // 不 await：async 函数的同步前缀已完成全部路由调用（stub 返回 undefined，
    // await 之后无代码），同步 check 即可取证——避开异步用例与同步用例的混排坑
    sandbox.window._generateHarnessCreatedContentForTest(ops);
    if (batches.length !== 1) throw new Error('应恰好批量送一次工作流，实际 ' + batches.length);
    const sent = JSON.stringify(batches[0] || []);
    if (sent !== JSON.stringify(['bf-m', 'bf-b', 'bf-s', 'bf-a', 'bf-i', 'bf-t'])) {
      throw new Error('回填应只含 module/blank/summary/answer(!manual)（id/temp_id 同认），实际 ' + sent);
    }
    if (relCalls.length !== 1 || relCalls[0].id !== 'bf-r'
        || !relCalls[0].opt || relCalls[0].opt.fromPhi !== true) {
      throw new Error('relation 应走 generateRelationNode(id,{fromPhi:true})（T280 直通），实际 ' + JSON.stringify(relCalls));
    }
  } finally {
    if (prevNodes === undefined) delete sandbox.window.getGraphViewNodes; else sandbox.window.getGraphViewNodes = prevNodes;
    if (prevRun === undefined) delete sandbox.window.runWorkflowNodes; else sandbox.window.runWorkflowNodes = prevRun;
    if (prevRel === undefined) delete sandbox.window.generateRelationNode; else sandbox.window.generateRelationNode = prevRel;
  }
  // 静态半：应用成功后的回填接线不许被删——删了它 Φ 建的 AI 底座节点将永远空着
  const asrc = fs.readFileSync('src/static/js/harness-apply.js', 'utf8');
  // 步骤 1（2026-12-11）：回填只喂「生效后的操作」——被跳过的 create_node 画布里
  // 没有它，再送去工作流只会空转；接线本身（Promise.resolve + 批量通道）不变。
  if (!asrc.includes('Promise.resolve(_generateHarnessCreatedContent(appliedOps))')) {
    throw new Error('应用成功后的回填接线（_generateHarnessCreatedContent）被删');
  }
  if (!asrc.includes('runWorkflowNodes(workflowIds)')) {
    throw new Error('回填未走批量通道 runWorkflowNodes');
  }
  return true;
});

// ===== 2026-11-01 P4 生态：配方导入导出＋官方配方包 =====
// 与本域既有口径一致：全程同步（无 await），共享 phymathia_node_recipes 键的用例
// 自带存/还原（_lsRecipeSeed/_lsRecipeRestore，本文件配方优化批次已定义）。
// （2026-11-01 复查 T425：配方包 localStorage 标记键已退役，「已添加」按库推导，无额外键要存/还原。）

check('配方导入导出核心（P4）：文件三形态解析＋id 重生成＋同名查重（含批内）＋脏数据剔除＋导出往返', () => {
  const parse = sandbox.window.parseRecipeImportText;
  const importList = sandbox.window.importRecipesFromList;
  const exportPayload = sandbox.window.recipeExportPayload;
  if (typeof parse !== 'function' || typeof importList !== 'function' || typeof exportPayload !== 'function') {
    throw new Error('导入导出核心未挂 window');
  }
  // 解析三形态：标准包 / 裸数组 / 单配方对象
  const packText = JSON.stringify({ _format: 'phymathia-recipe', version: 1, recipes: [_smokeValidRecipe()] });
  const p1 = parse(packText);
  if (!p1.ok || p1.recipes.length !== 1) throw new Error('标准包解析失败');
  const p2 = parse(JSON.stringify([_smokeValidRecipe()]));
  if (!p2.ok || p2.recipes.length !== 1) throw new Error('裸数组解析失败');
  const p3 = parse(JSON.stringify(_smokeValidRecipe()));
  if (!p3.ok || p3.recipes.length !== 1) throw new Error('单配方对象解析失败');
  for (const [label, text] of [['非法 JSON', '这不是 JSON'], ['无配方对象', '{"a":1}'], ['空 recipes', '{"_format":"phymathia-recipe","recipes":[]}']]) {
    const bad = parse(text);
    if (bad.ok || !bad.error) throw new Error(label + ' 应解析失败并带原因：' + JSON.stringify(bad));
  }
  // 导出载荷：标准头＋原 id 保留（导出不改身份）
  const payload = exportPayload([_smokeValidRecipe()]);
  if (payload._format !== 'phymathia-recipe' || payload.version !== 1 || payload.recipes[0].id !== 'recipe-smoke-1') {
    throw new Error('导出载荷形态不对：' + JSON.stringify({ f: payload._format, v: payload.version }));
  }
  // 导入：id 一律重生成（配方身份是内容不是 id）、未知字段剥除
  const raw = { ..._smokeValidRecipe(), id: 'recipe-from-file', evil: 'drop me' };
  const first = importList([raw], []);
  if (first.added.length !== 1 || first.failed.length) throw new Error('首导入应成功：' + JSON.stringify(first.failed));
  if (first.added[0].id === 'recipe-from-file' || !first.added[0].id) throw new Error('导入 id 应重生成');
  if (first.added[0].evil !== undefined) throw new Error('未知字段未剥除');
  if (first.added[0].name !== '错题复盘') throw new Error('名称应保留');
  // 同名再导入被查重挡（报错让用户改名，不静默覆盖不自动改名——2026-11-01 拍板）
  const again = importList([raw], first.added);
  if (again.added.length || again.failed.length !== 1 || !again.failed[0].reason.includes('同名')) {
    throw new Error('同名再导入未被挡：' + JSON.stringify(again));
  }
  // 批内同名：第一条入库，第二条报同名
  const batch = importList([raw, { ...raw }], []);
  if (batch.added.length !== 1 || batch.failed.length !== 1) throw new Error('批内同名应 1 成 1 败：' + JSON.stringify(batch));
  // 脏数据剔除不炸
  const dirty = importList([{}, 'not-an-object', null], []);
  if (dirty.added.length || dirty.failed.length !== 3) throw new Error('脏数据应全数剔除：' + JSON.stringify(dirty));
  // 同 id 不同名：id 重生成后与库无冲突，照常入库
  const sameId = importList([{ ..._smokeValidRecipe(), name: '换个名字', id: 'recipe-smoke-1' }], first.added);
  if (sameId.added.length !== 1) throw new Error('同 id 不同名应照常入库：' + JSON.stringify(sameId.failed));
  return true;
});

check('配方导入导出 UI（P4）：管理面板接线＋applyRecipeImportText 落库与逐条失败反馈', () => {
  const editSrc = fs.readFileSync('src/static/js/graph-recipe-edit.js', 'utf8');
  // f307d49（T427）起管理行按钮走 data-action＋overlay 事件委托，id 过 escapeHtml
  if (!editSrc.includes('data-action="export" data-recipe-id')) throw new Error('管理行缺导出按钮（data-action 委托）');
  if (!editSrc.includes('escapeHtml(recipe.id)')) throw new Error('管理行 id 未过 escapeHtml（T427）');
  if (!editSrc.includes("button.dataset.action === 'export'")) throw new Error('导出未接事件委托');
  if (!editSrc.includes('onclick="importRecipeFile()"')) throw new Error('管理面板缺导入按钮');
  if (!editSrc.includes('exportAllRecipes()')) throw new Error('管理面板缺导出全部');
  if (!editSrc.includes('file.text()')) throw new Error('导入未走文件文本读取');
  const buildSrc = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
  if (!buildSrc.includes("'graph-recipe-pack.js'")) throw new Error('graph-recipe-pack.js 未进构建顺序');
  // 行为：applyRecipeImportText（顶层函数声明 → vm 全局）落库＋反馈；失败逐条给原因不静默
  const packText = JSON.stringify({ _format: 'phymathia-recipe', version: 1, recipes: [_smokeValidRecipe()] });
  const prevToast = sandbox.toastMsg;
  const toasts = [];
  sandbox.toastMsg = msg => { toasts.push(String(msg)); };
  const rawBefore = _lsRecipeRaw();
  try {
    _lsRecipeSeed([]);
    sandbox.applyRecipeImportText(packText);
    if (sandbox.window.getUserRecipes().length !== 1) throw new Error('导入后库里应有 1 条');
    if (!toasts.some(t => t.includes('导入 1 条'))) throw new Error('成功反馈缺失：' + JSON.stringify(toasts));
    // 同名再导入：库不变，toast 给查重原因
    toasts.length = 0;
    sandbox.applyRecipeImportText(packText);
    if (sandbox.window.getUserRecipes().length !== 1) throw new Error('同名再导入不应重复入库');
    if (!toasts.some(t => t.includes('同名'))) throw new Error('同名失败原因未反馈：' + JSON.stringify(toasts));
    // 垃圾文本：不炸、不写库
    toasts.length = 0;
    sandbox.applyRecipeImportText('{{{not json');
    if (sandbox.window.getUserRecipes().length !== 1) throw new Error('垃圾文本不应改库');
    if (!toasts.some(t => t.includes('JSON'))) throw new Error('垃圾文本未反馈原因：' + JSON.stringify(toasts));
    return true;
  } finally {
    _lsRecipeRestore(rawBefore);
    sandbox.toastMsg = prevToast;
  }
});

check('官方配方包（P4）：条目全过校验器＋覆盖面＋添加落库＋已添加按库推导（删后可重加）＋重复添加被挡＋默认全不勾', () => {
  const pack = sandbox.window.OFFICIAL_RECIPE_PACK;
  if (!Array.isArray(pack) || pack.length < 5 || pack.length > 8) throw new Error('官方配方包应 5–8 条，实际 ' + (pack && pack.length));
  const normalize = sandbox.window.normalizeRecipeInput;
  const validate = sandbox.window.validateRecipe;
  const seenKeys = new Set();
  pack.forEach(item => {
    if (!item || !item.packKey || !item.recipe) throw new Error('包条目缺 packKey/recipe');
    if (seenKeys.has(item.packKey)) throw new Error('packKey 重复：' + item.packKey);
    seenKeys.add(item.packKey);
    if (!item.packKey.startsWith('official:')) throw new Error('packKey 应带 official: 前缀：' + item.packKey);
    const normalized = normalize(item.recipe);
    if (!normalized) throw new Error('包条目 normalize 失败：' + item.packKey);
    const verdict = validate(normalized, []);
    if (!verdict.ok) throw new Error('包条目未过校验器：' + item.packKey + ' → ' + verdict.errors.join('；'));
    if (item.recipe.name !== normalized.name) throw new Error('包条目名会被 normalize 改写（「已添加」按库名推导会失配）：' + item.packKey);
  });
  // 覆盖面：包同时是 schema 的活教材，至少各一条 html_iframe 与动态出口示范
  if (!pack.some(item => item.recipe.content_kind === 'html_iframe')) throw new Error('包里应有一条 html_iframe 示范');
  if (!pack.some(item => item.recipe.ports && item.recipe.ports.dynamic)) throw new Error('包里应有一条动态出口示范');
  // 添加核心行为：落库＋「已添加」按库推导；重复添加被同名查重挡（UI 层「已添加」禁勾是第一道）
  const prevToast = sandbox.toastMsg;
  sandbox.toastMsg = () => {};
  const rawBefore = _lsRecipeRaw();
  try {
    _lsRecipeSeed([]);
    const first = sandbox.addOfficialRecipesFromPack(['official:feynman-restate', 'official:three-tier-probe']);
    if (first.added.length !== 2 || first.failed.length) throw new Error('两条应全加成：' + JSON.stringify(first.failed));
    if (sandbox.window.getUserRecipes().length !== 2) throw new Error('落库数不对');
    // 「已添加」按库推导（T425，替代已退役的 localStorage 标记）：库里同名即已添加
    const addedNamesFn = sandbox.window.recipePackAddedNames;
    if (typeof addedNamesFn !== 'function') throw new Error('recipePackAddedNames 未挂 window');
    if (!addedNamesFn().has('费曼复述') || !addedNamesFn().has('三级追问器')) {
      throw new Error('添加后库名集合应含两条包配方：' + [...addedNamesFn()]);
    }
    const second = sandbox.addOfficialRecipesFromPack(['official:feynman-restate']);
    if (second.added.length || !second.failed[0].reason.includes('同名')) {
      throw new Error('重复添加未被挡：' + JSON.stringify(second));
    }
    if (sandbox.window.getUserRecipes().length !== 2) throw new Error('重复添加不应改变库');
    // 复查回归（T425）：删掉包配方后「已添加」随之消失、重加通道畅通
    // （旧 localStorage 标记方案下标记不回收，勾选框永久禁用＝这条官方配方从 UI 拿不回）
    sandbox.window.setUserRecipes(sandbox.window.getUserRecipes().filter(item => item.name !== '费曼复述'));
    if (addedNamesFn().has('费曼复述')) throw new Error('删除后「已添加」应随之消失');
    const readd = sandbox.addOfficialRecipesFromPack(['official:feynman-restate']);
    if (readd.added.length !== 1 || readd.failed.length) throw new Error('删后重加应成功：' + JSON.stringify(readd.failed));
    if (sandbox.window.getUserRecipes().length !== 2) throw new Error('重加后库应回到 2 条');
    if (!addedNamesFn().has('费曼复述')) throw new Error('重加后「已添加」应恢复');
    // 入口与弹窗契约：添加面板有入口；勾选框默认全不勾（D-R7）；已添加条目禁勾
    const customSrc = fs.readFileSync('src/static/js/graph-custom.js', 'utf8');
    if (!customSrc.includes('openRecipePackModal()')) throw new Error('添加面板缺官方配方包入口');
    const packSrc = fs.readFileSync('src/static/js/graph-recipe-pack.js', 'utf8');
    // 模板字面量必须是裸 <input type="checkbox">＋disabledAttr 拼接——默认档无 checked 属性
    // （这里不能宽正则扫 checked：模板里 this.checked 是事件参数，不是勾选属性）
    if (!packSrc.includes('\'<input type="checkbox"\' + disabledAttr')) throw new Error('配方包勾选框不许默认勾选（D-R7）');
    if (!packSrc.includes("disabledAttr = isAdded ? ' disabled' : ''")) throw new Error('已添加条目未禁勾');
    // 标记退役负断言（T425）：「已添加」按库推导，localStorage 标记不许回流
    if (packSrc.includes('recipe_pack_added')) throw new Error('localStorage 标记应已退役（T425）');
    return true;
  } finally {
    _lsRecipeRestore(rawBefore);
    sandbox.toastMsg = prevToast;
  }
});
}
