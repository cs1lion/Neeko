# R3-REM-01/04 — Follow-up Remediation Round 2 Implementation Report

- 日期：2026-12-23（Asia/Shanghai）
- Worktree：`<windows-worktree>`
- 分支：`fix/r3-followup-remediation`
- 基线：`5e94209c42f81a50316344620a907b8255d7728a`
- 测试候选提交：`be1eab2232c5d49813e2825be395c3566b96b169`
- 状态：**IMPLEMENTATION SELF-TEST ONLY**。未 merge、未 push、未修改 main、未启动 Stage B、未删除任何历史分支/worktree/commit/报告/证据；不宣告 `REMEDIATION VERIFIED` / Stage A PASS / Pre-Merge Gate PASS，等待独立最终 Reviewer。

## 1. 本轮提交

| Commit | 内容 |
|---|---|
| `3b669d2` | `docs(audit): add R3 remediation round 2 plan` |
| `393c1b8` | `fix(brain): expose explicit approval ledger mutation failures` — F-R3F-01 |
| `f7618e8` | `fix(brain): converge cancelled forwards after authoritative task transition` — F-R3F-06 |
| `bce601a` | `fix(brain): preserve active approval forward state when pruning` — F-R3F-04 |
| `be1eab2` | `fix(brain): harden approval ledger validation and manual alert retry` — F-R3F-02/05/07/08/09 |

相对基线 `5e94209` 仅修改两个允许文件（另加本轮新增审计文档/日志）：

- `apps/brain/src/remote-task-coordinator.ts`
- `apps/brain/src/__tests__/remote-task-coordinator.test.ts`
- `docs/audit/stage-a-2026-12-22/remediation-round3-followup/state-machine-redesign/R3_REM_01_04_REMEDIATION_R2_*.md` + `logs/`

未修改 `apps/brain/src/brain-store.ts`、`apps/brain/src/reverse-pusher.ts`、`governed-brain.ts`、`main.ts`、`outbox.ts`、Gateway/ChannelHub、`pnpm-lock.yaml`、schema/配置。历史四份 R3 报告与主仓未跟踪审计目录保持不变。

## 2. F-R3F 缺陷处置

| ID | 处置状态 | 根因与修复 | 新增/更新测试 |
|---|---|---|---|
| F-R3F-01 | FIXED (self-test) | 旧实现忽略 `mutateLedger` 失败并伪装 `attempts:0/pending/exhausted:false`，recover 在写回失败后仍继续投递。新增 `LedgerMutationResult`（`persisted \| rejected_by_lease \| corrupt_ledger \| storage_error`）、`LedgerLoadResult`、`ApprovalForwardFailureRecordResult`；`loadLedgerOutcome`/`mutateLedger` 返回结构化结果；`recordApprovalForwardFailure` 失败不伪造状态；`executeForwardApprovalDecision` 返回 `ledgerMutationFailure` 且不含 `exhausted`，错误含 `ledger_mutation_failed:<status>`；`markApprovalForwardAlerted`/`clearApprovalForwardRetry` 返回结果；`recoverApprovalForwardAlerts` 在 claim/handoff/失败写回 mutation 失败时停止依赖动作；`reconcileActiveTasks` 在 ledger 不可用时跳过审批转发且不发 RPC。 | 3 个 F-R3F-01 用例：lease 丢失、corrupt ledger + `forceExhausted`、SQLite 写失败阻止 delivery 后恢复。原 `D2 lease guard` 用例扩展并更名为 lease 丢失用例，断言未削弱。 |
| F-R3F-02 | FIXED (self-test) | 旧实现达到 3 次失败写入 `delivery_failed` 后无人工出口，且只有普通 warn。现明确 `delivery_failed` 为人工终态：不自动重试、不标 `handed_off`、不进入 `hasPendingApprovalForwardWork`；进入终态时输出一次 `console.error`，含 `eventId/jobId/approvalId/attempts/lastError` 与人工入口；新增公开 `retryApprovalForwardAlert(approvalId): LedgerMutationResult`，仅将 `delivery_failed` 重置为 `pending_delivery`、`attempts=0`、`manualRetryCount+1`，同步 tombstone 摘要。 | 1 个 F-R3F-02 用例：3 次失败→`delivery_failed`、单次 error 日志、后续 reconcile/重启不重试、人工重置后成功 `handed_off` 且重复 reconcile/重复人工调用无重复投递。 |
| F-R3F-03 | PRESERVED / RISK DISCLOSED | 保持 `outbox_persisted` 为唯一 ACK 边界；未修改 `reverse-pusher.ts`、Gateway/ChannelHub；F-19 仍为 **UNRESOLVED RISK**。`OutboxDispatcher.dispatchOnceByEventId` 对重复 eventId 返回 `duplicate` 且只保留 1 条 outbox 行；`GovernedBrain` 在 `duplicate` 时不会再次 `emitDeltas`，因此 duplicate dispatch 不自动保证 `emitDeltas` 重放，也不保证 Gateway/用户可见。 | R3-REM-04a 增强断言：pruning 后重复 dispatch 同 eventId，第二次 `duplicate=true`，outbox 仅 1 行。详见 Implementation/Test Evidence/Failure Matrix 的边界说明。 |
| F-R3F-04 | FIXED (self-test) | 旧 pruning 缺少对 active/pinned 依赖与 tombstone 摘要的完整保护。现以 `MAX_PERSISTED_FORWARD_ENTRIES=200` 分别约束 `alerts/forwards/terminals`：`pending_delivery/dispatching/delivery_failed` 永不剪；`forwards pending/retrying`、真实 `waiting_approval` 任务对应记录永不剪；`failed` 任务的 active recovery forwards 永不剪；`legacy_unverified` provenance 由不可变 `migration.entries` 与 tombstone 摘要保留；仅终态、无 active alert、真实任务 completed/cancelled/failed 且 tombstone 已保存同 eventId+alertState 的历史才压缩；pinned 超限全部保留并 warn（`retaining all live entries` / `retaining pinned entries`）；`syncTerminalAlertSummary` 在 alert 全生命周期同步摘要；`ensureExhaustedAlert` 不重建已终态摘要对应的 pending alert；活跃 waiting 扫描在 forward 缺失时查 terminal tombstone 防止重复 RPC。 | 2 个 F-R3F-04 大容量用例 + 原有 R3-REM-04a/b 增强：205 真实 completed 历史（三集合均≤200、裁剪 ID 三集合消失、provenance 保留、restart/reconcile 无重复 RPC、重复 eventId dispatch 去重）；205 真实 waiting_approval（205 pending alert 全部保留并 warn、重启不重复投递、交付后 handed_off 历史压缩至 200、任务终态后 pinned 溢出收敛至 200）；205 真实 failed 混合历史+5 个 active retrying recovery（终态历史裁剪、5 个恢复 state 保留、重复 reconcile/重启不丢且不发多余 RPC）。 |
| F-R3F-05 | FIXED (self-test) | 删除 `remote_approval_forward_state?.[approval.id] === undefined` 恒真假绿断言，改为 v2 ledger 真实断言：forward `resolved`、terminal `resolved`、无 exhausted alert；保留取消状态、session cancelled、projection 一次、通知等行为断言。全测试目录 grep `remote_approval_forward_state` 确认剩余引用仅迁移 seed、legacy fail-closed 验证、v2 helper，无其他旧 key 恒 undefined 假绿断言。 | 更新 PM-REM-01 用例。 |
| F-R3F-06 | FIXED (self-test) | 旧实现先清 ledger 后写任务终态，存在崩溃窗口。现 `accepted:false + cancelled` 先 `transitionRemoteTaskStatus(jobId,'cancelled')`，捕获第一条写入异常并保留 ledger 返回 `approval_forward_cancel_transition_failed`；仅任务为 cancelled/completed/failed 或缺失后才 clear；clear 失败返回 `ledgerMutationFailure` 但任务已 cancelled；普通 accepted rejection 同样先写任务终态再清 ledger；reconcile retryState 循环先检查任务终态并清理，再看 backoff，清理失败有 warn 且不 RPC。 | 2 个 F-R3F-06 用例：第二次 ledger 写失败后重启无 RPC 清理；第一条 transition 写失败后幂等 retry 收敛且重复 cancelled ack 不重发 RPC。 |
| F-R3F-07 | FIXED (self-test) | `hasPendingApprovalForwardWork()` 改为严格只读：直接读取已有 v2 并校验；v2 缺失时只读 legacy 判定 active work，不迁移、不写 `system_state`、不调用 `leaseCheck`；由 `reconcileActiveTasks` 真正迁移。未改 lease 所有权/scheduler 架构。 | 1 个 F-R3F-07 用例：legacy active 返回 true、`leaseCheck` 抛错/计数均未被调用、setSystemState 零调用、v2 仍缺失；随后 reconcile 才迁移并写 v2。 |
| F-R3F-08 | FIXED (self-test) | v2 严格校验根对象、`version===2`、三集合为普通对象、逐条关键字段类型/枚举/非负有限数/key 与记录标识一致、`migration` 结构校验，未知额外字段忽略；非法 JSON/结构损坏/单条损坏均 `corrupt_ledger` fail-closed，不覆盖原值、不回退旧 key、无 RPC/告警；legacy 根非对象/数组、单条缺字段/类型错误整个迁移 fail-closed（未知额外字段忽略）；迁移写失败 `storage_error` 保留 legacy 可重试；重复启动只写一次。 | 2 个 F-R3F-08 用例：SQLite 直写非法 JSON + 8 种损坏 shape + 未知额外字段；legacy 坏根（数组/标量）、坏单条、未知字段迁移、迁移写失败重试、并发 reconcile 仅写一次。 |
| F-R3F-09 | PARTIAL / DISCLOSED | 任务书提到的 `R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` 在主仓、worktree、会话目录与临时目录缺失，标记 **MISSING**，无法逐字核对 F-R3F-09 原条目。仅处理允许文件内可见卫生项：移除 `recoverApprovalForwardAlerts` 未使用的 `notify` 参数、修正 `reconcileActiveTasks` 顶部注释缩进；基线中 `result as ApprovalForwardRecord \| null` 强转在当前实现中已不存在（grep 无匹配）。未扩大文件范围。 | 由 typecheck/全量测试与 grep 记录佐证；未核对项明确披露。 |

## 3. R3-REM-01..05 核对结果

| 项 | 本轮核对与状态 |
|---|---|
| R3-REM-01 | 基线 `5e94209` 的 v2 ledger/alert 交付语义仍为唯一实现；R2 通过 F-R3F-01/02/04/08 强化失败显式化、人工终态、保留策略与损坏 fail-closed。自测通过；`outbox_persisted` 与 F-19 可见性边界仍未解决，等待独立 Reviewer。 |
| R3-REM-02 | `apps/mcp-host/src/coding-artifacts.ts` 平台边界修复（含 `realpath(target)` ELOOP、`ino===0n` fail-closed、symlink/FIFO/dir 安全拒绝等）不在本轮修改范围，保持基线修复。`pi-coding-delivery.test.ts` 在 Linux/WSL2 20/20 通过（含真实 symlink/FIFO）；Windows 18 通过、2 POSIX 用例 SKIPPED。自测通过，未独立复核。 |
| R3-REM-03 | `readDelivery` 失败分类/有界读取/安全拒绝测试保持基线修复；本轮 Windows/Linux 相关模块测试中 `pi-coding-delivery.test.ts` 通过（Linux 20/20，Windows 18+2 skipped）。未修改文件，未独立复核。 |
| R3-REM-04 | 基线 pruning 保护后由 R2 F-R3F-04/06/08 补齐 pinned/tombstone 摘要、cancelled 收敛顺序、严格校验；大容量真实任务用例与全量测试通过。等待独立 Reviewer；不宣告关闭。 |
| R3-REM-05 | 保留既有行为断言（accepted:false 告警恰好一次、reconcile 延迟收敛、reverse per-job mutex），仅修复 F-R3F-05 假绿断言并更名扩展 lease guard 用例；全部通过。未削弱行为断言。 |

## 4. 范围控制与未解决风险

- **F-R3F-03 / F-19**：不改 `reverse-pusher.ts` / Gateway / ChannelHub；`handed_off + ackBoundary:'outbox_persisted'` 只证明本地 outbox 行持久化，不证明 Gateway 投递或用户可见；重复 dispatch 返回 `duplicate` 时 `GovernedBrain` 不重发 `emitDeltas`，不承诺用户侧重放。
- **WAL + synchronous=NORMAL**：进程崩溃一致性不等于掉电持久；不新增承诺。
- **跨表非事务**：F-R3F-06 采用“先任务终态、后清 ledger”的幂等收敛，不是跨表原子事务；两条失败路径与重启由测试覆盖，残余进程间竞态依赖单 Brain lease。
- **外部 RPC**：崩溃在 `tasks.approve` 在途窗口仍可能重复调用一次，受重试上限保护，host 侧幂等未在本轮重新证明。
- **独立审查缺口**：`R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` MISSING；F-R3F-09 原条目无法逐字核对；实施方自测不替代独立 Reviewer 结论。
- **未执行**：真实 Gateway/IM 端到端投递、掉电注入、Stage B。

## 5. 结论边界

本轮已按计划完成 F-R3F-01、02、04、05、06、07、08 的代码/测试修复，保留并记录 03 边界，对 09 做允许范围内卫生处理并披露原始审查报告缺失。Windows 与 Linux/WSL2 自测均通过（详见 `R3_REM_01_04_REMEDIATION_R2_TEST_EVIDENCE.md`），但仅为实施方证据；不构成 merge/push/Stage B 授权。