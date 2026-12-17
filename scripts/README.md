# scripts/ 索引

本目录按用途分为五类；历史工单验证脚本保留原路径以兼容 `docs/` 手册引用。

## 1. 构建脚本（Build）
| 脚本 | 用途 | 对应 npm 命令 |
|---|---|---|
| `build_frontend.mjs` | 将 `src/static/js/` 86 个入口打包为 `dist/app.js` (+sourcemap)、`dist/viz-preview-phi.js` 及 `*.min.css`，并刷新 HTML `?v=` 哈希 | `npm run build:js` |
| `build_muya.mjs` | 构建按需懒加载的 Muya 编辑器包 `dist/muya.js` / `dist/muya.css` | `npm run build:muya` |
| `build_viewer.mjs` | 构建只读分享查看器包 `dist/viewer.js` | `npm run build:viewer` |
| `bump_version.mjs` | 同步递增项目版本号 | `npm run version:bump` |

## 2. 自动门禁（Gates）
| 脚本 | 用途 | 对应 npm 命令 |
|---|---|---|
| `check_load_order.mjs` | 静态校验 `app.js` 86 个脚本的全局符号加载顺序 | `npm run check:load-order` |
| `check_context_budget.mjs` | 检查 `AGENTS.md` / `backlog.md` / 日志摘要上下文字符预算 | `npm run check:ctx` |
| `check_ts_ratchet.mjs` | P1 `@ts-check` 类型棘轮：锁定已点亮文件不回退、新增文件必带 `// @ts-check` | `npm run check:ts-ratchet` |
| `frontend_smoke.mjs` | 串联 `scripts/frontend_smoke/` 下全部前端冒烟用例 | `npm run verify` |
| `style_debt.mjs` | CSS/JS 样式债务体检；`--check-important` 独立锁死 `!important` 上限（入库常数） | `npm run check:important` |
| `check_innerhtml.mjs` | 定向扫描 `innerHTML` 未转义动态拼接（同时覆盖 `${}` 与 `+` 拼接），默认报告模式 | `npm run check:innerhtml` |
| `viz_spec_golden.mjs` | 可视化模板黄金快照回归 | `npm run viz:golden` |
| `perf_gate.mjs` | 画布/渲染性能门禁（需浏览器环境） | `npm run perf:gate` |

## 3. 运维与数据工具（Tools）
- `backfill_history_archive.py` / `backfill_knowledge.py`：历史归档与知识库回填
- `clean_orphan_sessions.py` / `cleanup_knowledge.py`：孤儿会话与重复知识点清理
- `decode_client_error.mjs`：基于 `dist/app.js.map` 离线还原客户端报错堆栈
- `stop_servers.sh`：清理本地测试服务进程
- `utopia_opener/`：`.pmu` 文件系统级打开器安装脚本

## 4. 评测与基准（Harness / Benchmark）
- `harness_battery.mjs`、`harness_graphs.mjs`、`harness_metrics.py`、`harness_mine_feedback.mjs`
- `knowledge_battery.mjs`、`continent_regression.mjs`、`quiz_loop_regression.mjs`、`visual_baseline.mjs`
- `perf_profile_baseline.py`、`measure_task_queue.py`、`measure_viz_model_ab.py`

## 5. 历史验证 / 评审 / 排障脚本（Archive / Ad-hoc）
- `verify_*.mjs` / `verify_*.py`（23 个）：按功能/工单留档的专项验证脚本
- `review_*.mjs` / `review_*.py`（11 个）：阶段性代码与前端评审脚本
- `debug*.mjs`（3 个）与 `spike_*`（3 个）：历史现象复现与技术探针（新增一次性脚本建议勿再放顶层）
