// Φ 改图链路步骤 2「零操作透明化」（2026-12-11 计划）：
// no_ops 不能只说「模型没有提出可执行修改」——气泡要能说清「它看到了什么」，
// 并在「本次没解析出焦点、但画布上确有选中」时给一次手动重试入口。
//   ① 后端 view_scope → 气泡「本次查看：N 个节点 / M 个焦点」
//   ② 答疑/创造/技能工坊的零操作是正常形态，不套改图范围行
//   ③ 零操作卡只在有选中且无焦点时出现「带选中节点重试」，点一次发一次
// 纯同步域（无 await）：直接调沙箱里的顶层函数，不换 fetch/setTimeout 桩，
// 不与异步用例混排（规则见 ../frontend_smoke/README.md）。
import { check, sandbox, vm } from './_runner.mjs';

function _content(payload, options) {
  const call = '_harnessAssistantContent(' + JSON.stringify(payload)
    + (options ? ', ' + JSON.stringify(options) : '') + ')';
  return vm.runInContext(call, sandbox);
}

// 沙箱不带 vendor：_historyMessageHtml 走 renderMarkdown→marked.parse。直通桩只验
// 按钮接线，不验 markdown 语法；用毕还原（先把原值存到沙箱变量里）。
function _withMarkedStub(fn) {
  const saved = vm.runInContext('typeof marked === "undefined" ? null : marked', sandbox);
  const savedPurify = vm.runInContext('typeof DOMPurify === "undefined" ? null : DOMPurify', sandbox);
  sandbox.marked = { parse: (s) => String(s == null ? '' : s) };
  sandbox.DOMPurify = { sanitize: (s) => String(s == null ? '' : s) };
  try { return fn(); } finally {
    if (saved) sandbox.marked = saved; else vm.runInContext('delete marked', sandbox);
    if (savedPurify) sandbox.DOMPurify = savedPurify; else vm.runInContext('delete DOMPurify', sandbox);
  }
}

export function run() {
  check('步骤2 零操作透明化：no_ops 气泡给原因与「本次查看」范围', () => {
    const text = _content({
      status: 'no_ops',
      summary: '已检查焦点节点「导数」，未找到需要修改的结构。',
      operations: [],
      phase: 'normal',
      view_scope: { nodes: 4, focus_count: 1 },
    });
    if (!text.includes('已检查焦点节点「导数」')) {
      throw new Error('模型/后端原因没有进气泡正文：' + text);
    }
    if (!text.includes('本次查看：4 个节点 / 1 个焦点')) {
      throw new Error('缺「本次查看」范围行：' + text);
    }
    return true;
  });

  check('步骤2 零操作透明化：有操作/答疑相位不套改图范围行', () => {
    const ok = _content({
      status: 'ok', summary: '已生成 1 条连线', operations: [{ op: 'add_edge' }],
      phase: 'normal', view_scope: { nodes: 4, focus_count: 0 },
    });
    if (ok.includes('本次查看')) throw new Error('有操作的 ok 结果不该出现范围行：' + ok);
    const chat = _content({
      status: 'no_ops', summary: '导数描述的是瞬时变化率。', operations: [],
      phase: 'chat', view_scope: { nodes: 1, focus_count: 0 },
    });
    if (chat.includes('本次查看')) throw new Error('答疑相位不该出现改图范围行：' + chat);
    const forge = _content({
      status: 'no_ops', summary: '本次未提出技能修改', operations: [],
      phase: 'forge', view_scope: { nodes: 1, focus_count: 0 },
    });
    if (forge.includes('本次查看')) throw new Error('技能工坊不该出现改图范围行：' + forge);
    // 纯问答即使后端相位落在 normal（「什么是导数」不走 chat 锁），也不该挂改图范围行
    const pure = _content({
      status: 'no_ops', summary: '导数描述的是瞬时变化率。', operations: [],
      phase: 'normal', view_scope: { nodes: 3, focus_count: 0 },
    }, { pureQuestion: true });
    if (pure.includes('本次查看')) throw new Error('纯问答不该出现改图范围行：' + pure);
    return true;
  });

  check('步骤2 零操作透明化：旧后端无 view_scope 时回落到请求快照计数', () => {
    const text = _content({
      status: 'no_ops',
      summary: '已检查全图 2 个节点，未找到与指令匹配的修改。',
      operations: [],
      phase: 'normal',
      snapshot_node_count: 2,
      focus_node_count: 0,
    });
    if (!text.includes('本次查看：2 个节点 / 0 个焦点')) {
      throw new Error('缺 view_scope 时未回落到 snapshot_node_count/focus_node_count：' + text);
    }
    return true;
  });

  check('步骤2 零操作透明化：零操作卡只在「有选中且无焦点」时给重试按钮', () => {
    const base = { id: 'h_noops', role: 'assistant', content: 'x', phase: 'normal' };
    const withButton = _withMarkedStub(() => vm.runInContext('_historyMessageHtml(' + JSON.stringify(Object.assign({}, base, {
      noOpsScope: { nodes: 2, focus: 0, retryFocusIds: ['A', 'B'] },
    })) + ', "")', sandbox));
    if (!withButton.includes('retryHarnessNoOpsWithSelection')) {
      throw new Error('有选中且无焦点的零操作卡缺重试按钮：' + withButton);
    }
    if (!withButton.includes('带选中节点重试')) throw new Error('重试按钮文案缺失');
    const noSelection = _withMarkedStub(() => vm.runInContext('_historyMessageHtml(' + JSON.stringify(Object.assign({}, base, {
      noOpsScope: { nodes: 2, focus: 0, retryFocusIds: [] },
    })) + ', "")', sandbox));
    if (noSelection.includes('retryHarnessNoOpsWithSelection')) {
      throw new Error('没有选中时不该出现重试按钮：' + noSelection);
    }
    const withFocus = _withMarkedStub(() => vm.runInContext('_historyMessageHtml(' + JSON.stringify(Object.assign({}, base, {
      noOpsScope: { nodes: 2, focus: 1, retryFocusIds: [] },
    })) + ', "")', sandbox));
    if (withFocus.includes('retryHarnessNoOpsWithSelection')) {
      throw new Error('已解析出焦点时不该再给「带选中」按钮：' + withFocus);
    }
    return true;
  });

  check('步骤2 零操作透明化：带选中重试只发一次且用原指令/发送时选中集', () => {
    const prevHistory = vm.runInContext('harnessHistory', sandbox);
    const prevSave = sandbox._saveHarnessHistory;
    const prevRun = sandbox.runGraphHarnessWithFocus;
    const prevRender = sandbox._renderHarnessChat;
    const calls = [];
    vm.runInContext('harnessHistory = [{ id: "h_noops", role: "assistant", content: "x",'
      + ' instruction: "把 A 和 B 连起来", phase: "normal",'
      + ' noOpsScope: { nodes: 2, focus: 0, retryFocusIds: ["A", "B"] } }]', sandbox);
    sandbox._saveHarnessHistory = () => null;
    sandbox._renderHarnessChat = () => {};
    sandbox.runGraphHarnessWithFocus = (phase, ids, instruction) => {
      calls.push({ phase, ids: Array.from(ids || []), instruction });
    };
    try {
      vm.runInContext('retryHarnessNoOpsWithSelection("h_noops")', sandbox);
      if (calls.length !== 1) throw new Error('第一次点击应只发一次请求，实际 ' + calls.length);
      if (calls[0].phase !== 'normal') throw new Error('重试相位应为 normal：' + calls[0].phase);
      if (calls[0].ids.join(',') !== 'A,B') throw new Error('未用发送时的选中集：' + calls[0].ids);
      if (calls[0].instruction !== '把 A 和 B 连起来') throw new Error('未用原指令：' + calls[0].instruction);
      const left = vm.runInContext('harnessHistory[0].noOpsScope.retryFocusIds.length', sandbox);
      if (left !== 0) throw new Error('点击后按钮载荷未清空，可被反复点：' + left);
      vm.runInContext('retryHarnessNoOpsWithSelection("h_noops")', sandbox);
      if (calls.length !== 1) throw new Error('清空后仍能再次触发（会重复烧模型）：' + calls.length);
    } finally {
      sandbox._saveHarnessHistory = prevSave;
      sandbox.runGraphHarnessWithFocus = prevRun;
      sandbox._renderHarnessChat = prevRender;
      vm.runInContext('harnessHistory = ' + JSON.stringify(prevHistory || []), sandbox);
    }
    return true;
  });
}
