// Φ 改图链路步骤 1「撤销一致性」（2026-12-11 计划）：
// 撤销要回滚「实际生效的操作」，不是「模型请求的操作」。前端半边的契约：
//   ① add_edge 的输入口被顺延后，edge_key/key/toPort 回写成真实落点——后端
//      build_inverse_ops 与前端 _edgeParts 都是 key 优先，只改 toPort 会按旧口删边
//   ② 重复边标 skipped：不进撤销记录，撤销后原有那条还在（旧实现会把它删掉）
//   ③ 目标不存在的 update/delete/update_edge 标 skipped 且零副作用
//   ④ _applyOps 只把 applied 的 op 写进 harnessLastAppliedOps / checkpoint /
//      批次上报；全批都没生效时不覆盖上一批的撤销点、不落盘
// 纯同步域（无 await）：只调 _applyOneHarnessOpForTest（沙箱内真函数），
// 不换 fetch/localStorage/setTimeout 桩，不与异步用例混排。
import { check, sandbox, bundleChunk } from './_runner.mjs';

function _state(extra) {
  return Object.assign({
    customNodes: [],
    connections: [],
    harnessDeleted: {},
    harnessNodeOverrides: {},
    removedEdges: [],
    positions: {},
    sizes: {},
    pinned: {},
    inputPortCounts: {},
  }, extra || {});
}

const applyOp = (op, state) => sandbox.window._applyOneHarnessOpForTest(op, state);

export function run() {
  check('步骤1 撤销一致性：输入口顺延后 edge_key 回写成真实落点（in-0→in-1）', () => {
    const state = _state({
      customNodes: [
        { id: 'mod', kind: 'module', label: '物理视角' },
        { id: 'a', kind: 'human_note', label: '导数' },
      ],
      connections: [{ from: 'a', fromPort: 'out-0', to: 'mod', toPort: 'in-0', type: 'custom' }],
    });
    const op = { op: 'add_edge', edge_key: 'a:out-0->mod:in-0', relation: '物理意义', reason: 'r' };
    const res = applyOp(op, state);
    if (res.status !== 'applied') throw new Error('应为 applied，实际 ' + res.status);
    if (res.op.toPort !== 'in-1') throw new Error('生效 op 未回写顺延端口：' + res.op.toPort);
    if (res.op.edge_key !== 'a:out-0->mod:in-1') throw new Error('edge_key 未回写：' + res.op.edge_key);
    if (res.op.key !== 'a:out-0->mod:in-1') throw new Error('key 未与 edge_key 同步：' + res.op.key);
    if (!state.connections.some(e => e.to === 'mod' && e.toPort === 'in-1')) {
      throw new Error('画布上没有落到 in-1 的连线：' + JSON.stringify(state.connections));
    }
    // 入参是 harnessResult.operations 里的对象，绝不能被就地改写（同一批要能反复渲染/重试）
    if (op.edge_key !== 'a:out-0->mod:in-0' || op.toPort !== undefined) {
      throw new Error('原始请求操作被就地改写：' + JSON.stringify(op));
    }
    return true;
  });

  check('步骤1 撤销一致性：重复边标 skipped，不进撤销记录且不动画布', () => {
    const state = _state({
      customNodes: [{ id: 'a', kind: 'human_note', label: 'A' }, { id: 'b', kind: 'human_note', label: 'B' }],
      connections: [{ from: 'a', fromPort: 'out-0', to: 'b', toPort: 'in-0', type: 'custom' }],
    });
    const res = applyOp({ op: 'add_edge', from: 'a', fromPort: 'out-0', to: 'b', toPort: 'in-0' }, state);
    if (res.status !== 'skipped') throw new Error('重复边应为 skipped，实际 ' + res.status);
    if (state.connections.length !== 1) throw new Error('重复边改动了连线数：' + state.connections.length);
    if (res.op.edge_key !== 'a:out-0->b:in-0') throw new Error('skipped 也应带回真实 key：' + res.op.edge_key);
    return true;
  });

  check('步骤1 撤销一致性：add_edge 缺端点标 skipped，不落半条连线', () => {
    const state = _state({ customNodes: [{ id: 'a', kind: 'human_note', label: 'A' }] });
    const res = applyOp({ op: 'add_edge', from: 'a', fromPort: 'out-0' }, state);
    if (res.status !== 'skipped') throw new Error('缺端点应为 skipped，实际 ' + res.status);
    if (state.connections.length !== 0) throw new Error('缺端点却落下了连线');
    return true;
  });

  check('步骤1 撤销一致性：目标不存在的 update_node 标 skipped，不憋空 override 条目', () => {
    const state = _state();
    const res = applyOp({ op: 'update_node', id: 'ghost', patch: { content: 'x' } }, state);
    if (res.status !== 'skipped') throw new Error('应为 skipped，实际 ' + res.status);
    if (Object.keys(state.harnessNodeOverrides).length) {
      throw new Error('目标不存在却写了覆盖条目：' + JSON.stringify(state.harnessNodeOverrides));
    }
    return true;
  });

  check('步骤1 撤销一致性：目标不存在的 delete_node 标 skipped，不落删除墓碑', () => {
    const state = _state();
    const res = applyOp({ op: 'delete_node', id: 'ghost' }, state);
    if (res.status !== 'skipped') throw new Error('应为 skipped，实际 ' + res.status);
    if (state.harnessDeleted.ghost) throw new Error('不存在的节点却落了删除墓碑（撤销无从恢复）');
    // 存在的节点照常 applied（回归：别把正常删除也挡了）
    const state2 = _state({ customNodes: [{ id: 'n1', kind: 'human_note', label: 'N1' }] });
    const ok = applyOp({ op: 'delete_node', id: 'n1' }, state2);
    if (ok.status !== 'applied' || !state2.harnessDeleted.n1) throw new Error('存在的节点删除被判成 ' + ok.status);
    return true;
  });

  check('步骤1 撤销一致性：目标不存在的 update_edge 标 skipped，不改任何边', () => {
    const state = _state({ connections: [{ from: 'a', fromPort: 'out-0', to: 'b', toPort: 'in-0', relation: '原' }] });
    const res = applyOp({ op: 'update_edge', edge_key: 'x:out-0->y:in-0', patch: { relation: '新' } }, state);
    if (res.status !== 'skipped') throw new Error('应为 skipped，实际 ' + res.status);
    if (state.connections[0].relation !== '原') throw new Error('没命中的边被改了');
    return true;
  });

  check('步骤1 撤销一致性：_applyOps 只上报/记录生效 op，全批未生效时不动撤销点', () => {
    const src = bundleChunk('harness-apply.js');
    if (!/const appliedOps = results\.filter\(/.test(src)) throw new Error('_applyOps 未从三态结果里筛 applied');
    if (!/operations: appliedOps/.test(src)) throw new Error('checkpoint 仍存请求操作');
    if (!/ops: appliedOps/.test(src)) throw new Error('批次上报仍发请求操作（时间线回滚会按旧端口找边）');
    if (!/_generateHarnessCreatedContent\(appliedOps\)/.test(src)) throw new Error('内容回填未用生效 op');
    if (!/_syncHarnessFormulas\(appliedOps\)/.test(src)) throw new Error('公式同步未用生效 op');
    const early = src.indexOf('if (!appliedOps.length)');
    const push = src.indexOf('window.pushGraphUndo(false, { source: \'harness\'');
    if (early < 0) throw new Error('缺「全批未生效」早退分支');
    if (push < 0 || early > push) throw new Error('早退必须在 pushGraphUndo 之前（否则会推一条空历史并覆盖撤销点）');
    return true;
  });
}
