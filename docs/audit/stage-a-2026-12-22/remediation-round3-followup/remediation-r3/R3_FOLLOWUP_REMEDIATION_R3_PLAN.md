# R3 Follow-up Remediation Round 3 — Implementation Plan & Delivery Lock (REV-R2-01..05)

> **状态声明（必须首先阅读）**：本文件及同目录其余 7 份文档是 **实施方自测（IMPLEMENTATION SELF-TEST ONLY）** 的交付说明与证据索引，**不是 PASS 结论，不构成 Merge Authorization，也不构成 Stage A Closure**。最终判断只属于独立 Reviewer（Reviewer C）。本目录中任何“通过/通过测试”字样均只描述具体命令在具体日志中记录到的退出码与计数，不替代独立复核。

- 轮次：R3 Follow-up Remediation Round 3（针对独立终审 `R3_REM_01_04_REMEDIATION_R2_INDEPENDENT_FINAL_REVIEW.md` 的 REV-R2-01..05）
- 分支：`fix/r3-followup-remediation-r3`
- 基线（R2 审计快照）：`cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b`
- 冻结代码候选：`92b87e4fd94b3a87dcf310c77a62de1782c87640`
- 最终审计快照 commit：由本目录代码/日志/文档落盘后的 snapshot commit 指向（见 `R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md` 的冻结记录；该 commit 只新增本目录文件，**不修改 `92b87e4` 的任何代码或测试内容**）
- 执行工作树占位符：`<windows-worktree>`（Windows 11 `10.0.26300`）、`<linux-worktree>`（WSL2 `6.18.58.1-microsoft-standard-WSL2`）、`<linux-node-dir>/bin/node`、`<windows-temp>`、`<home-dir>`（脱敏见 `R3_FOLLOWUP_REMEDIATION_R3_LOG_REDACTION_MANIFEST.md`）
- 记录时间基准：2026-12-23（UTC+8）

## 1. 输入依据

1. `R3_REM_01_04_REMEDIATION_R2_INDEPENDENT_FINAL_REVIEW.md` §C.3（REV-R2-01..05 逐条 finding：文件/函数/行号/复现/最小修复建议/测试缺口/分类）。
2. 同报告 §G.1 指定修复清单（1–4 为 Pre-Merge 阻断项，5 为建议顺手修复的 Low 项，6 为 F-R3F-04 测试补强建议）与 §G.2 修复后重新核验要求（与 SHA 绑定）。
3. 同报告 §D（R3-REM-01..05 历史回归不变量）与 §F（Residual Risks，含 F-19 **UNRESOLVED / NOT FIXED**）。
4. 项目约束：`AGENTS.md`（单任务单目标、防过度设计铁律、`pnpm typecheck && pnpm test` 门禁）；任务书允许的修改边界与“不得修改 `scripts/ci/check-hygiene.mjs` 放宽规则”。

## 2. 修改白名单（已冻结，`cd255dc..92b87e4` 实测 18 个文件）

| 类别 | 文件 | 对应 finding |
|---|---|---|
| 生产 | `apps/brain/src/remote-task-coordinator.ts` | REV-R2-02 / 03 / 04 / 05 |
| 生产 | `apps/brain/src/brain-store.ts` | REV-R2-03（仅新增只读 `hasSystemState(key)`，6 行） |
| 生产 | `apps/brain/src/split-brain-store.ts` | REV-R2-03（仅新增 `hasSystemState` 委派，memory 路由显式 throw，7 行） |
| 生产 | `apps/brain/src/http-server.ts` | REV-R2-02（只读告警发现 + 鉴权重试路由 + 脱敏错误） |
| 生产 | `apps/brain/src/main.ts` | REV-R2-02 / 03（回调装配、scheduler 唤醒、四态巡检门控） |
| 测试 | `apps/brain/src/__tests__/remote-task-coordinator.test.ts` | TC-R3-03..11、19..21、25..28、30、31 |
| 测试 | `apps/brain/src/__tests__/http-server-approval-alerts.test.ts`（新增） | TC-R3-12..17、22..24、29 |
| 测试 | `apps/brain/src/__tests__/split-brain-store.test.ts` | REV-R2-03 store 语义 |
| R2 审计文档 | `docs/audit/stage-a-2026-12-22/remediation-round3-followup/state-machine-redesign/R3_REM_01_04_REMEDIATION_R2_PLAN.md` | REV-R2-01 |
| R2 审计文档 | `.../state-machine-redesign/R3_REM_01_04_REMEDIATION_R2_IMPLEMENTATION_REPORT.md` | REV-R2-01 |
| R2 审计文档 | `.../state-machine-redesign/R3_REM_01_04_REMEDIATION_R2_TEST_EVIDENCE.md` | REV-R2-01 |
| R2 审计日志（6 份） | `.../state-machine-redesign/logs/{linux-apps-brain-full,linux-related-modules,linux-targeted-coordinator-outbox,windows-apps-brain-full,windows-related-modules,windows-targeted-coordinator-outbox}.log` | REV-R2-01 |
| R2 脱敏清单（新增） | `.../state-machine-redesign/logs/R2_LOG_REDACTION_MANIFEST.md` | REV-R2-01 |

**明确禁止且未触碰**：`scripts/ci/check-hygiene.mjs`、`apps/brain/src/reverse-pusher.ts`、Gateway / ChannelHub / 飞书适配器、`pnpm-lock.yaml`、数据库 schema / 迁移、`packages/*`、F-19 相关链路；未改写任何 git 历史；未执行 merge / push / 删除分支或 worktree；未启动 Stage B。

## 3. Finding → 改动方案（按提交顺序）

| 提交 | Finding | 方案摘要 |
|---|---|---|
| `ce0cbf090afbfae40506f0b55eaa3cc3c95f8ccc` | REV-R2-01 | 将 R2 三份审计 `.md` 与 6 份 Vitest `.log` 中的个人 home 绝对路径替换为占位符/仓内相对路径；新增 `R2_LOG_REDACTION_MANIFEST.md`（逐文件原/脱敏哈希与恢复方法）。不改 `check-hygiene.mjs`；原始未脱敏内容仍留在 git 历史与仓外归档 `D:\Neeko-Audit-Archive\R3-Followup-R2-Originals`。 |
| `5cf4aee7bb077fae3f8545e0b2514ce967e24caa` | REV-R2-04 | `mutateLedger` 将 `mutator(draft)`、`pruneLedger(draft)` 与 `setSystemState` 纳入同一 `try/catch`，任何异常返回 `{status:'storage_error'}` 且不部分写库；`pruneLedger.isTerminalTask` 对 `getRemoteTask` 读异常保守 pinned + 节流 warn；`recoverApprovalForwardAlerts` 单条 alert `try/catch/finally` 隔离（异常只跳过该条并保留原状态）。 |
| `c928f2c1964a8bf92618fe4d8669bd478120fd34` | REV-R2-03 | 只读 `hasSystemState(key)`（SqliteBrainStore + SplitBrainStore 委派）；`readSystemStateOutcome` 区分 `missing`（行不存在）与 `corrupt`（行存在但 JSON null/非法 JSON/非法形状）与 `unknown`（存在性检查不可用/抛错/返回非布尔、读失败）；四态 `inspectPendingApprovalForwardWork()`；`hasPendingApprovalForwardWork()` 对 `unknown` 返回 `true`（保持 scheduler 复探）、`corrupt` 返回 `false`（不空转）；rejected 决策在发 `tasks.approve` RPC **之前**做 ledger 预检 fail-closed；`main.ts` scheduler `hasActiveTasks` 改用四态巡检。 |
| `8d80ea1946dbd67ab434fb439bef726e5963978f` | REV-R2-02 | 只读 `listApprovalForwardAlerts(filter?)`（不迁移、不写 system_state、不调用 leaseCheck）；`retryApprovalForwardAlert(approvalId, {auth, reason})` 严格 CAS：仅 `delivery_failed → pending_delivery`，`dispatching` 返回 `conflict(alert_dispatch_in_flight)`，其余返回 `not_retryable(state_x)`，不存在返回 `not_found`，no-op 不写库；持久化后触发 `onApprovalForwardAlertRearmed` 唤醒 scheduler（`syncRunningState()`），唤醒失败只记 `wakeStatus:'failed'` 不回滚已持久化状态；固定服务身份审计（不信任请求体 `operator`）、`manualRetryHistory` 上限 5、清空陈旧 `lastError`；HTTP `GET /internal/approval-forward-alerts[?state=]` 与 `POST /internal/approval-forward-alerts/:approvalId/retry`（内部 token 鉴权；400/404/409/503 状态码；错误脱敏）；`main.ts` 装配 handler 与 `onApprovalForwardAlertRearmed`。 |
| `3a92bf190d9c0b8032ef263d437ae2db9f9ca68f` | REV-R2-05 | 修正 `reconcileActiveTasks` 内 forward 重试循环缩进（纯空白，不改逻辑）；将 `delivery_failed` 误导注释改为与实现一致的描述（`delivery_failed` 是人工终态，不自动重试）；re-arm 与 `markApprovalForwardAlerted` 清理 alert `lastError`。R1 原 Reviewer 报告缺失事实在交付文档中如实记录，不伪造原件。 |
| `92b87e4fd94b3a87dcf310c77a62de1782c87640` | 测试 + 严格 TS 收窄 | 新增/更新 18 条测试（TC-R3-03..31 与 REV-R2-03 store 语义）；两处严格 TypeScript 收窄补丁（`http-server.ts` 的 `switch` 穷尽分支；`remote-task-coordinator.ts` 的 `casBox` 包装避免 TS 闭包赋值收窄失效）。 |

总计：`18 files changed, 3249 insertions(+), 267 deletions(-)`（`git diff --shortstat cd255dc..92b87e4`）。

## 4. 验证计划（全部实测于冻结 SHA `92b87e4fd94b3a87dcf310c77a62de1782c87640`）

- 约束：所有命令在两个平台各自的干净 worktree 上、同一 commit `92b87e4` 下运行；每次运行前/后核对 `COMMIT_BEFORE`/`COMMIT_AFTER` 与 `STATUS_PORCELAIN_COUNT: 0`。
- Windows 11（`Windows_NT 10.0.26300 x64 cpus=16`，Node `v22.24.0`，pnpm `11.21.0`）：`pnpm typecheck`、`pnpm lint:arch`、`pnpm ci:hygiene`、`pnpm test:integration:l2`、`pnpm test:latency`、`pnpm test:platform`、targeted（coordinator + outbox + http-server-approval-alerts + split-brain-store，`--maxWorkers=2`）、related（6 文件，`--maxWorkers=2`）、`pnpm exec vitest run apps/brain --maxWorkers=2`、`pnpm test:unit`（默认并发，如实保留首跑结果）。
- Linux / WSL2（`Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 GNU/Linux cpus=16`，Node `v22.24.0`，pnpm `11.21.0`）：同一套命令 + `pi-coding-delivery.test.ts --reporter=verbose --maxWorkers=1`（真实 symlink / FIFO）+ `pnpm exec vitest run apps/brain` 默认并发（如实保留首跑结果）与 `--maxWorkers=2` 复跑。
- 日志：两平台合计 24 份（11 份 Windows + 13 份 Linux），统一脱敏后存入本目录 `logs/`；任何 `EXIT_CODE=1` 的首次日志**原样保留，不删除、不替换**，隔离诊断重跑只作归因说明、不替代首次失败记录。
- 结果详见 `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md`。

## 5. 交付物锁定清单（8 份文档 + 24 份日志 + 1 份脱敏清单）

| # | 文件（本目录下） | 用途 |
|---:|---|---|
| 1 | `R3_FOLLOWUP_REMEDIATION_R3_PLAN.md` | 本文件：范围/白名单/提交计划/验证计划/交付锁 |
| 2 | `R3_FOLLOWUP_REMEDIATION_R3_IMPLEMENTATION_REPORT.md` | 逐 finding 实现说明、提交与文件清单、与最小修复建议的差异说明 |
| 3 | `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md` | 双平台 24 份日志的逐文件证据表、4 份首次 `EXIT=1` 如实记录、隔离诊断重跑、NOT RUN/SKIPPED 边界 |
| 4 | `R3_FOLLOWUP_REMEDIATION_R3_FINDINGS_MATRIX.md` | REV-R2-01..05 × G.1 条款 × 提交 × 测试 × 日志 的闭环矩阵 + R3-REM-01..05 回归矩阵 |
| 5 | `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` | 17 项残余风险台账（R3F-RR-01..17，含 F-19 UNRESOLVED 与 RR-R3-01/02） |
| 6 | `R3_FOLLOWUP_REMEDIATION_R3_LOG_REDACTION_MANIFEST.md` | 24 份日志逐文件原/脱敏 SHA-256、Git blob SHA、替换行号与恢复方法 |
| 7 | `R3_FOLLOWUP_REMEDIATION_R3_REVIEWER_HANDOFF.md` | 交给独立 Reviewer C 的复核入口：SHA 绑定、复核命令清单、已披露失败与不作为 PASS 的边界 |
| 8 | `R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md` | 交付索引与最终审计快照 commit 冻结记录 |
| — | `logs/`（24 份） | 11 份 `windows-*.log/.txt` + 13 份 `linux-*.log/.txt`（脱敏后；逐文件哈希见 #6） |

## 6. 边界与回退

- 所有提交均在隔离 worktree `fix/r3-followup-remediation-r3` 本地分支上；未 merge 到 `main`，未 push，未删除任何分支/worktree。
- 若 Reviewer C 要求返工：在 `92b87e4` 之上追加新 commit（不 amend、不 rebase 已交付的候选 SHA），重新冻结新 SHA 并重跑本文件第 4 节的命令；旧日志与旧快照保留作历史。
- 日志脱敏的原件可从两个渠道恢复：(a) git 历史中的历史 commit（R2 原件在 `cd255dc` 及更早，R3 日志从未以未脱敏形式入库，原件位于仓外临时目录与 WSL 原始日志目录）；(b) `R3_FOLLOWUP_REMEDIATION_R3_LOG_REDACTION_MANIFEST.md` 记录的原件 SHA-256 与恢复方法。
- 不宣称、不暗示 Stage A PASS、Pre-Merge Final Gate 通过或 Merge Authorization。