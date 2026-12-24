# R3 Follow-up Remediation Round 3 — Findings Closure Matrix (REV-R2-01..05 / G.1 / R3-REM 回归)

> **状态声明**：实施方自测闭环矩阵（IMPLEMENTATION SELF-TEST ONLY）。每格的“实现状态”仅为 `ADDRESSED (self-test only; independent verification PENDING)`；**本矩阵不给出 FIXED / PASS 结论，不构成 Merge Authorization 或 Stage A Closure**。FIXED/CLOSED 的判定只属于独立 Reviewer C。

- 基线：`cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b`（R2 审计快照）
- 冻结候选：`92b87e4fd94b3a87dcf310c77a62de1782c87640`（分支 `fix/r3-followup-remediation-r3`）
- 证据目录：`docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/`（`logs/` 24 份脱敏日志）
- 证据引用简称：`W*` = `logs/windows-*.log`，`L*` = `logs/linux-*.log`（编号见 `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md` §2/§3）

## 1. REV-R2-01..05 闭环矩阵（对照 Reviewer §C.3 与 §G.1）

| Finding | 严重度 / §G.1 条款 | 实现的 commit | 生产/文档改动位置 | 对应测试（TC） | 证据日志 | 实现状态（自测） |
|---|---|---|---|---|---|---|
| **REV-R2-01** R2 审计 `.md` / `.log` 含个人 home 绝对路径，`ci:hygiene` / `test:integration:l2` 确定性失败 | High / G.1-1（阻断） | `ce0cbf090afbfae40506f0b55eaa3cc3c95f8ccc` | R2 三份 `.md`（`R3_REM_01_04_REMEDIATION_R2_PLAN.md`、`..._IMPLEMENTATION_REPORT.md`、`..._TEST_EVIDENCE.md`）+ 6 份 R2 `.log` + 新增 `state-machine-redesign/logs/R2_LOG_REDACTION_MANIFEST.md`；`scripts/ci/check-hygiene.mjs` **未改** | 门禁本体：`check-hygiene.mjs` 0 problem、`check-hygiene.test.mjs` 14/14 | W4、L4（`EXIT=0`）；W5、L5（`l2` `EXIT=0`）；增强正则扫描见 DELIVERY_INDEX | ADDRESSED（self-test only; PENDING） |
| **REV-R2-04** `mutateLedger` 中 `pruneLedger` 在 `try/catch` 外，SQLite 读异常逃逸；`recoverApprovalForwardAlerts` 无单条隔离 | Medium / G.1-2（阻断） | `5cf4aee7bb077fae3f8545e0b2514ce967e24caa`（+ 测试 `92b87e4`） | `apps/brain/src/remote-task-coordinator.ts`：`mutateLedger`（L2216–L2245）把 `mutator`+`pruneLedger`+`setSystemState` 同置一个 `try` → `{status:'storage_error'}`；`pruneLedger.isTerminalTask`（L2263–L2279）读异常 → 保守 pinned + 节流 warn；`recoverApprovalForwardAlerts`（L3190–L3313）单条 `try/catch/finally` 隔离 | TC-R3-03、04、05、06、19、20、26 | W8、L8（targeted 4 文件 68 passed）；W10、L12（`apps/brain` 402 passed） | ADDRESSED（self-test only; PENDING） |
| **REV-R2-03** JSON `'null'` 根被当作 missing，v2 被迁移覆盖 / legacy 被当空对象迁移 / predicate 回退旧 key | Medium / G.1-3（阻断，含所有者批准的只读 `hasSystemState`） | `c928f2c1964a8bf92618fe4d8669bd478120fd34`（+ 测试 `92b87e4`） | `apps/brain/src/brain-store.ts`（+6 行只读 `hasSystemState`）；`apps/brain/src/split-brain-store.ts`（+7 行委派，memory 路由 throw）；`remote-task-coordinator.ts`：`checkSystemStateExistence`、`readSystemStateOutcome`（missing/present/corrupt/unknown）、`inspectPendingApprovalForwardWork()` 四态、`hasPendingApprovalForwardWork()`（pending→true / none→false / corrupt→false+warn / unknown→true+warn）、`executeForwardApprovalDecision` rejected RPC 前置 `loadLedgerOutcome()` 预检（L2732–L2748）；`apps/brain/src/main.ts` scheduler 四态门控 | TC-R3-07..11、21（JSON null fail-closed + 行存在性）；TC-R3-27、28、31（`hasSystemState` 缺失/抛错/非法返回 → unknown 保持复探）；`split-brain-store.test.ts` 的 `REV-R2-03`（brain 路由 missing/present/null；memory 路由 throw） | W8、L8（68 passed，含 split-brain-store 4）；W10、L12（402 passed） | ADDRESSED（self-test only; PENDING） |
| **REV-R2-02** `delivery_failed` 人工闭环缺失（无发现入口、无鉴权重试入口、休眠 scheduler 不唤醒）与 `retryApprovalForwardAlert` 假 `persisted` | Medium / G.1-4（阻断） | `8d80ea1946dbd67ab434fb439bef726e5963978f`（+ 严格 TS 收窄 `92b87e4`） | `remote-task-coordinator.ts`：`listApprovalForwardAlerts(filter?)` 只读发现；`prepareManualAlertRetry` + `retryApprovalForwardAlert`/`retryApprovalForwardAlertAsync` 严格 CAS（仅 `delivery_failed→pending_delivery`；`dispatching→conflict`；其他→`not_retryable`；不存在→`not_found`；no-op 不写库）；`manualRetryHistory` 上限 5；清空 `lastError`；`onApprovalForwardAlertRearmed` 唤醒隔离（失败只记 `wakeStatus:'failed'`，不回滚）；固定服务身份审计。`http-server.ts`：`GET /internal/approval-forward-alerts[?state=]`、`POST /internal/approval-forward-alerts/:approvalId/retry`（内部 token 鉴权，body 仅可选 `reason`，忽略 `operator`；200/400/404/409/503 脱敏错误）。`main.ts`：`onApprovalForwardAlertRearmed → remoteReconciler?.syncRunningState()` 与 handler 装配 | TC-R3-12..17（含 17a/17b）、22、23、24、29；既有 F-R3F-02 两条断言由 `persisted` 更新为 `rearmed` / `not_retryable` | W8、L8（targeted 68 含 `http-server-approval-alerts.test.ts` 7 条）；W10、L12（402）；W9、L9（related 中 `brain-core` / `brain-store-remote-tasks` 未回归） | ADDRESSED（self-test only; PENDING） |
| **REV-R2-05** 缩进 / 误导注释 / 陈旧 `lastError` / R1 报告缺失记录 | Low / G.1-5（非阻断） | `3a92bf190d9c0b8032ef263d437ae2db9f9ca68f` | `remote-task-coordinator.ts`：`reconcileActiveTasks` forward 重试循环缩进（纯空白）；`delivery_failed` 误导注释改为与实现一致；re-arm 与 `markApprovalForwardAlerted` 清空 `lastError`。R1 原 Reviewer 报告缺失记录于 `R3F-RR-12`（不伪造原件） | TC-R3-22 断言 `lastError` 已清空、terminal 历史保留；既有行为测试全部保留 | W8、L8；W10、L12 | ADDRESSED（self-test only; PENDING） |
| **F-R3F-04 测试补强**（G.1-6，非阻断） | 建议 / G.1-6 | `92b87e4fd94b3a87dcf310c77a62de1782c87640` | `remote-task-coordinator.test.ts`：`TC-R3-25`（205 条 `delivery_failed` 全 pinned + 205 failed 推进时钟收敛）；`TC-R3-30`（RR-R3-01 诊断：跨表非事务重试漏记 `executionError` episode 且 eventId 幂等，行为未改） | TC-R3-25、TC-R3-30 | W8、L8；W10、L12 | ADDRESSED（测试补强，self-test only） |

### 1.1 测试用例编号 → 测试文件/日志 索引

| 测试文件 | 新增/更新用例 | 日志中的覆盖 |
|---|---|---|
| `apps/brain/src/__tests__/remote-task-coordinator.test.ts` | TC-R3-03..11、19..21、25..28、30、31（含“R3 Follow-up Remediation Round 3 regression & contract suite”）；另有 F-R3F-02 两条断言更新 | targeted（W8/L8：coordinator 53 条）；`apps/brain` 全量（W10/L12：402 条） |
| `apps/brain/src/__tests__/http-server-approval-alerts.test.ts`（新文件，850 行） | TC-R3-12..17、22..24、29（7 条） | targeted（W8/L8：7 条）；`apps/brain` 全量（W10/L12） |
| `apps/brain/src/__tests__/split-brain-store.test.ts` | `REV-R2-03` `hasSystemState` 语义（+1 条，共 4 条） | targeted（W8/L8：4 条）；`apps/brain` 全量（W10/L12） |

> 计数核对：targeted 4 文件 = `remote-task-coordinator.test.ts` 53 + `outbox.test.ts` 4 + `http-server-approval-alerts.test.ts` 7 + `split-brain-store.test.ts` 4 = 68（W8/L8 日志 `4 passed (4)` files、`68 passed (68)` tests）。

## 2. R3-REM-01..05 历史回归矩阵（本轮 `cd255dc..92b87e4` 未破坏既有不变量）

| 历史项 | 本轮 diff 是否触碰 | 原测试是否保留 | 本轮自测证据（仅自测） | 状态（自测） |
|---|---|---|---|---|
| **R3-REM-01** approval forwarding alert 状态机（v2 ledger 驱动 `pending_delivery→dispatching→handed_off`，`recoverApprovalForwardAlerts` 恢复） | 同文件内被 REV-R2-02/03/04/05 强化，但 `outbox_persisted` 与 F-19 边界**未改**；原 alert 测试保留 | 保留（仅更新 2 条假成功断言 `persisted→rearmed`/`not_retryable`，属 REV-R2-02 语义修正） | W8/L8 targeted 68、W10/L12 402、W9 66 passed \| 2 skipped、L9 67/68（1 failed 为 mcp-host steer 间歇用例） | 回归成立（自测） |
| **R3-REM-02/03** POSIX / Windows 文件安全边界（`apps/mcp-host/src/coding-artifacts.ts` 的 `O_NOFOLLOW\|O_NONBLOCK`、bounded read、symlink/FIFO 防御） | **零 diff**（文件不在 18 文件白名单内） | 保留 | L10：Linux `pi-coding-delivery.test.ts` 20/20（0 skipped，真实 symlink 5ms、POSIX FIFO 8ms）；W9：Windows 18 passed \| 2 skipped（2 skipped 为 Windows 条件用例，不计 PASS） | 回归成立（自测；Windows 2 条 SKIPPED 如实保留） |
| **R3-REM-04** pruning 与重复入队（不丢 `waiting_approval`、不丢 live retry/pending alert、eventId 去重） | 仅新增异常隔离（读异常 pinned），裁剪条件与去重语义未变 | 保留（原 205 completed 裁剪、live overflow 等测试在座） | W8/L8 targeted、W10/L12 全量；TC-R3-03/26 覆盖裁剪异常路径 | 回归成立（自测） |
| **R3-REM-05** 反向互斥（`approvalForwardInFlight`）、GovernedBrain E2E、delayed rejection 只投影一次 | 未改 per-job 互斥与 E2E 路径；`executeForwardApprovalDecision` 仅新增 rejected RPC 前预检 | 保留 | W8/L8；W10/L12；W9/L9 related 中 `brain-core`、`governed-brain-redlines`、`brain-store-remote-tasks` | 回归成立（自测） |
| **F-19** outbox ACK 缺口 | **未触碰**（`reverse-pusher.ts`、Gateway/ChannelHub 零 diff） | — | 无（不属本轮范围） | **UNRESOLVED / NOT FIXED（沿用）**，见 `R3F-RR-01` |

## 3. §G.2 复核要求逐项映射（交给 Reviewer C 的检查入口）

| §G.2 条目 | 对应交付内容 | 位置 |
|---|---|---|
| 1. 冻结现场、40 位 HEAD、parent 链、分支名、`git status --porcelain`、受保护文件 diff 范围 | 6 个提交 hash、`git diff --shortstat`、白名单 18 文件；`brain-store.ts` 仅 +6 行只读 `hasSystemState`、`split-brain-store.ts` 仅 +7 行委派；`reverse-pusher.ts` / Gateway / ChannelHub / `pnpm-lock.yaml` / schema 未触碰 | `R3_FOLLOWUP_REMEDIATION_R3_PLAN.md` §2；`R3_FOLLOWUP_REMEDIATION_R3_IMPLEMENTATION_REPORT.md` §3、§8；本文件 §1 |
| 2a. `node scripts/ci/check-hygiene.mjs` 与 `pnpm ci:hygiene` 必须 `EXIT=0` | W4、L4 日志（`EXIT_CODE=0`，14 tests fail 0） | `logs/windows-hygiene.log`、`logs/linux-hygiene.log` |
| 2b. `pnpm typecheck` | W2、L2 日志（16/16 targets） | `logs/windows-typecheck.log`、`logs/linux-typecheck.log` |
| 2c. `pnpm test:integration:l2` / `test:latency` / `test:platform` 必须 `EXIT=0` | W5/L5、W6/L6、W7/L7 日志均为 `EXIT_CODE=0` | `logs/{windows,linux}-{l2,latency,platform}.log` |
| 2d. coordinator + outbox targeted、`apps/brain` 全量（`--maxWorkers=2`）并如实报告默认并发失败 | W8/L8、W10/L12 `EXIT=0`；默认并发：`linux-apps-brain-full-default.log` `EXIT=1`（`memreal-bench-eval` p50 1.5059ms 超 1.5ms 阈值）、`linux-test-unit.log` `EXIT=1`、`windows-test-unit.log` `EXIT=1`（如实保留） | `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md` §4/§5 |
| 2e. Linux `pi-coding-delivery` 20/20（真实 symlink/FIFO）、`remote-task-e2e` | L10 `20 passed (20)` 0 skipped；L13/W11 的 `test:unit` 内 `remote-task-e2e.test.ts (1 test) ✓` | `logs/linux-pi-coding-verbose.log`、`logs/linux-test-unit.log`、`logs/windows-test-unit.log` |
| 2f. REV-R2-03 / 04 / 02 定向测试 | §1 矩阵的 TC-R3 列（coordinator 53、http-server-approval-alerts 7、split-brain-store 4） | W8/L8、W10/L12 日志正文（`✓` 行） |
| 3. Reviewer worktree 与历史证据保留 | 未删除、未改写任何 Reviewer worktree 或历史证据；本轮新增交付仅在 `remediation-r3/` | `R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md` §3 |

## 4. 明确不在本轮范围（未修、未宣称修好）

| 项 | 状态 | 去向 |
|---|---|---|
| F-19 outbox ACK 边界缺口 | **UNRESOLVED / NOT FIXED** | `R3F-RR-01`（`R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md`） |
| `approved` 转发无 durable 重试 + 误导日志 | 基线既有，未改 | `R3F-RR-10` |
| `executeForwardApprovalDecision` 直调缺终态守卫 | 未加 | `R3F-RR-09` |
| WAL+`synchronous=NORMAL`、跨表非事务、外部 RPC 在途重复、lease 无 SQL fencing、pinned 无硬上限、alerts 裁剪不对称、reconcile 在途锁、R1 报告缺失 | 均为已披露残余风险，未改 | `R3F-RR-02..08`、`R3F-RR-11`、`R3F-RR-12` |
| RR-R3-01（`executionError` episode 漏记）、RR-R3-02（共享 token 固定身份） | 既有边界，本轮诊断文档化/固定身份写入，未改行为 | `R3F-RR-13`、`R3F-RR-14` |
| `hasSystemState` 能力依赖 / `unknown` 保持复探 | 已设计为 fail-closed | `R3F-RR-15` |
| Windows symlink/FIFO 平台 SKIPPED、高并发默认跑法墙钟抖动/OOM、`durable-session-flow` steer 间歇失败 | 测试环境边界，如实记录 | `R3F-RR-16`、`R3F-RR-17` |

## 5. R3 Follow-up Round 4（基于 Reviewer C 对 `1eb81b5` 的独立审查）

> **术语说明**：项目现有矩阵对未独立复核的代码修复使用 `ADDRESSED (self-test only; independent verification PENDING)`，对未修复且按边界披露的风险使用 `OPEN / ACCEPTED-RISK`（或 `UNRESOLVED / NOT FIXED`），对未执行的检查使用 `NOT VERIFIED`。本节**不宣布** FIXED（独立口径）、PASS、Pre-Merge Final Gate 或 Stage A Closure。

| 编号 | 问题摘要 | 本轮处理方式 | 代码/文档改动位置 | 对应测试 / 证据 | 当前状态（实施方口径） |
|---|---|---|---|---|---|
| **REV-R3-01** | `mutateLedger` 在 mutator 返回 `false`（跳过写入）时仍返回 `{ status: 'persisted' }`，导致 `recoverApprovalForwardAlerts` 对状态已变为 `handed_off` / `superseded` 的 stale alert 仍可能触发 delivery（Reviewer C Probe A） | 修复生产代码 + 新增并发回归测试 | `apps/brain/src/remote-task-coordinator.ts`：`LedgerMutationStatus` 增加 `'skipped'`；`mutateLedger` 在 `outcome === false` 返回 `{ status: 'skipped' }`；`recoverApprovalForwardAlerts` 增加局部 `claimed` 标记并严格仅在 `marked.status === 'persisted' && claimed` 时调用 delivery；`prepareManualAlertRetry` / `recordApprovalForwardFailure` / `markApprovalForwardAlerted` / failure path 显式区分 `'skipped'` | `apps/brain/src/__tests__/remote-task-coordinator.test.ts`：`TC-R4-01`（Probe A `handed_off` + 重启不重投）、`TC-R4-02`（`superseded`）、`TC-R4-03`（claim 写入失败跳过投递 + 恢复后单次投递 + 重启不重投）；详见 `R3_FOLLOWUP_ROUND4_IMPLEMENTATION_REPORT.md` | **ADDRESSED (self-test only; independent WSL2 & Reviewer C verification PENDING)**；Round 4 实施方结果：`FIXED`（待独立验证） |
| **REV-R3-02** | `hasSystemState()` 与 `getSystemState()` 为两条独立 SQLite `SELECT`；跨进程并发删除记录时，上层可能将其误分类为 `corrupt_ledger: null_root`（Reviewer C Probe B） | **DOCUMENTED ONLY**（不改 `brain-store.ts` / `split-brain-store.ts`，不引入新跨进程事务） | `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` 新增 `R3F-RR-18`（含触发条件、窗口、错误分类、恢复/诊断影响、未来修复方向与验证要求） | 无代码修复；Probe B 由 Reviewer C 实证 | **OPEN / ACCEPTED-RISK（DOCUMENTED ONLY；未修复，不得写成 FIXED）** |
| **REV-R3-03**（含 **F-R3F-03**、`emitDeltas`、Git 历史路径、reconcile 统计口径） | Round 3 交付文档未按编号提及 `F-R3F-03`，未显式披露 duplicate dispatch 跳过 `emitDeltas` 的风险，未区分当前快照扫描与 Git 历史扫描，未明确披露 reconcile 统计口径限制 | **DOCUMENTED ONLY**（未修改 `governed-brain.ts`、`outbox.ts`、`reverse-pusher.ts` 或 Gateway/ChannelHub） | `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` 新增 `R3F-RR-19`（`F-R3F-03` 与 duplicate dispatch 跳过 `emitDeltas`，非 exactly-once，关联 `F-19`）、`R3F-RR-20`（Git 历史 blob / commit history 路径扫描 `NOT VERIFIED`）、`R3F-RR-21`（`reconcileActiveTasks()` 统计口径限制） | 文档核对：`apps/brain/src/governed-brain.ts:327-343`、`apps/brain/src/remote-task-coordinator.ts` | **DOCUMENTED**（对应风险 `F-R3F-03` 为 **OPEN / ACCEPTED-RISK**；Git 历史扫描为 **NOT VERIFIED**，不可写成 CLEAN） |
| **REV-R3-04** | HTTP `POST /internal/approval-forward-alerts/:approvalId/retry` 静默剥离 `operator` 字段，且 `reason` 控制字符由下游清洗而非 HTTP 层直接拒绝 | **ACCEPTED / NOT CHANGED**（不改 `.strict()`、不扩大 HTTP schema、不改 actor 身份与授权逻辑） | `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` 新增 `R3F-RR-22` | 无代码改动 | **ACCEPTED / NOT CHANGED（不得描述为安全漏洞已修复）** |
| **F-19** | `outbox_persisted` ACK 边界与用户真实可见性缺口 | 未触碰（与 `F-R3F-03` / `R3F-RR-19` 相关） | `R3F-RR-01`（`R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md`） | — | **UNRESOLVED / NOT FIXED** |