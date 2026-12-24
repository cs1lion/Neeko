# R3-REM-01/04 — Remediation Round 2 Plan

- 日期：2026-12-23
- 目标基线：`5e94209c42f81a50316344620a907b8255d7728a`
- 分支 / worktree：`fix/r3-followup-remediation` @ `<windows-worktree>`
- 范围：仅定向修补 Reviewer 发现的 F-R3F-01、04、06，处理 02、05、08，记录 03、07、09；不重写架构、不 merge、不 push、不启动 Stage B。
- 源码限制：不修改 `apps/brain/src/brain-store.ts`、`reverse-pusher.ts`、Gateway/ChannelHub、无关模块或 `pnpm-lock.yaml`。

## 0. 修复前调查事实

### 0.1 证据文件核对

| 文件 | 位置 | 状态 |
|---|---|---|
| `R3_REM_01_04_STATE_MACHINE_DESIGN_FINAL.md` | `docs/audit/stage-a-2026-12-22/remediation-round3-followup/state-machine-redesign/` | 已阅读，保留原样 |
| `R3_REM_01_04_IMPLEMENTATION_REPORT.md` | 同上 | 已阅读，保留原样 |
| `R3_REM_01_04_TEST_EVIDENCE.md` | 同上 | 已阅读，保留原样 |
| `R3_REM_01_04_FAILURE_MATRIX_FINAL.md` | 同上 | 已阅读，保留原样 |
| `R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` | 全仓 / 主仓库审计目录 / 当前 worktree / 临时 worktree 搜索 | **MISSING**（未找到）。本文不虚构其内容，F-R3F 条目以本轮任务书列出的发现和源码证据为准 |

基线验证：目标 worktree `HEAD=5e94209c42f81a50316344620a907b8255d7728a`，分支 `fix/r3-followup-remediation`，`git status --short --branch` 为 clean；历史分支、worktree、主仓库未跟踪审计目录均保留。

### 0.2 当前实现关键位置（基线行号）

- `remote-task-coordinator.ts:318-370`：旧 key `remote_approval_forward_state`、v2 key `remote_approval_forward_state_v2`、`forwards/alerts/terminals/migration` 类型。
- `remote-task-coordinator.ts:992-1002`：`hasPendingApprovalForwardWork()`。
- `remote-task-coordinator.ts:1004-1057`：legacy 读取与 `isValidLedger()`（当前对 legacy 根对象非对象/数组返回空表，且只校验 v2 顶层三集合类型，跳过单条坏记录）。
- `remote-task-coordinator.ts:1059-1142`：`migrateLegacyLedger()`（当前直接 `setSystemState`，未捕获写入失败；没有将迁移摘要写入 tombstone）。
- `remote-task-coordinator.ts:1144-1189`：`loadLedger()` / `mutateLedger()`（当前只返回 `null`/`boolean`，无法区分 lease 拒绝、ledger 损坏、SQLite 读写失败）。
- `remote-task-coordinator.ts:1191-1249`：`pruneLedger()`（当前只剪 `terminals`，`forwards`、`alerts` 永久增长；prunable 条件与写入状态未闭环）。
- `remote-task-coordinator.ts:1291-1303`：`markApprovalForwardAlerted()`（忽略 mutation 失败）。
- `remote-task-coordinator.ts:1305-1339`：`clearApprovalForwardRetry()`（返回 `void`，忽略 mutation 失败）。
- `remote-task-coordinator.ts:1341-1407`：`recordApprovalForwardFailure()`（当前忽略 `mutateLedger` 结果，失败时构造 `attempts:0/state:'pending'/exhausted:false` 的伪造记录）。
- `remote-task-coordinator.ts:1512-1529`：cancelled reconciliation（当前先 `clearApprovalForwardRetry`，再 `transitionRemoteTaskStatus(..., 'cancelled')`）。
- `remote-task-coordinator.ts:1555-1584`：普通 rejection 分支也在 task transition 前清理 forward。
- `remote-task-coordinator.ts:1784-1860`：`recoverApprovalForwardAlerts()`（`delivery_failed` 被跳过且没有人工入口；catch 内 mutation 结果未检查）。
- `remote-task-coordinator.ts:1866-2008`：`reconcileActiveTasks()`（ledger 损坏时 `loadLedger()` 返回 null 会被当成“无记录”，仍在 active task 循环中发 RPC；retryState 扫描在 backoff 判断前不检查 task 已终态）。
- `governed-brain.ts:304-343`：delivery port 调用 `dispatchOnceByEventId`，返回 `ackBoundary: outbox_persisted`。
- `main.ts:463,564-568`：lease check 绑定与 scheduler 的 `hasPendingApprovalForwardWork()`。
- `remote-task-coordinator.test.ts:411`：依赖旧 key 恒为 `undefined` 的假绿断言。
- `outbox.ts:141-183`：`dispatchOnceByEventId` 以确定性主键持久去重。

## 1. 逐项修复设计

### F-R3F-01 — Ledger mutation 失败不得伪造 pending

- **根因**：`mutateLedger` 只返回 boolean，且将 lease 拒绝、v2 损坏/迁移失败、SQLite 写入失败折叠为 `false`；`recordApprovalForwardFailure` 未检查返回值，使用硬编码 pending 兜底。
- **当前行为**：mutation 失败仍返回 `{entry:{attempts:0,nextRetryAtMs:0,state:'pending'}, exhausted:false}`；上层日志看似普通重试，`forceExhausted` 也不能确认结果；`markApprovalForwardAlerted`/`clearApprovalForwardRetry` 同样吞掉失败。
- **修复目标**：
  1. 引入轻量显式结果：`LedgerMutationResult = {status:'persisted'} | {status:'rejected_by_lease'|'corrupt_ledger'|'storage_error'; error:string}`；`loadLedgerOutcome()` 同样返回结构化成功/失败。
  2. `mutateLedger` 在 lease 校验、结构化加载、`setSystemState` 写入三处分别返回明确状态；读取 JSON 解析错误/形状非法归 `corrupt_ledger`，其他读写异常归 `storage_error`。
  3. `recordApprovalForwardFailure` 返回判别联合：持久化成功才包含 `entry/exhausted`；失败只返回 `{status, error}`，绝不构造 pending/attempts/exhausted。
  4. `executeForwardApprovalDecision` 在持久化失败时返回 `forwarded:false`、不带 `exhausted`、`error` 明确包含 ledger mutation 状态，并带 `ledgerMutationFailure`；不把 `forceExhausted` 当作成功或触发告警。
  5. `recoverApprovalForwardAlerts` 在 claim `dispatching`、handoff 写 `handed_off`、失败计数写回任一步 mutation 失败时停止依赖该状态的后续动作并 warn/error；未确认持久化前不调用 delivery/不写 outbox。
  6. `clearApprovalForwardRetry` 返回 mutation 结果；关键调用方记录失败，保留可恢复状态，等待下一轮 lease/存储恢复后重试。
- **允许修改**：`remote-task-coordinator.ts` 中 ledger 类型、`loadLedgerOutcome/loadLedger/mutateLedger/recordApprovalForwardFailure/markApprovalForwardAlerted/clearApprovalForwardRetry/recoverApprovalForwardAlerts/executeForwardApprovalDecision/reconcileActiveTasks`；对应测试。
- **状态机不变量**：未确认持久化的 attempts/exhausted/state 不暴露；`forceExhausted` 仅能产生已提交的 exhausted + alert；持久化失败不生成告警 outbox。
- **影响调用方**：`GovernedBrain.handleApprovalDecisionEvent`（把 `forwarded.error` 写入 decision episode）、`reconcileActiveTasks`、`retryApprovalForwardAlert`、测试桩。
- **测试设计**：lease 丢失（普通失败与 forceExhausted）、v2 损坏、SQLite 写失败、claim 写失败不调 delivery、无伪造 pending/exhausted、无 outbox、错误状态可观察。

### F-R3F-02 — `delivery_failed` 终态语义

- **根因**：达到 3 次投递失败后写入 `delivery_failed`，但 `recoverApprovalForwardAlerts` 与 `hasPendingApprovalForwardWork` 都跳过它，且无人工出口。
- **当前行为**：自动重试停止，scheduler 停止空转，但失败记录仅有一次性 warn 且无法从 coordinator 显式恢复。
- **修复目标（选择 A：有界重试后的人工终态）**：
  - `delivery_failed` 明确为终止状态：不再自动重试、不标 `handed_off`、不伪造成功；保留 `attempts/lastError/updatedAt` 持久审计记录。
  - 进入 `delivery_failed` 的写回成功后输出一次性 `console.error`，包含 `eventId/jobId/approvalId/attempts/lastError` 与人工入口提示；该状态不进 `hasPendingApprovalForwardWork`，scheduler 不会永久空转。
  - 新增公开人工入口 `retryApprovalForwardAlert(approvalId)`：仅当 alert 为 `delivery_failed` 时重置为 `pending_delivery`、attempts=0、`manualRetryCount+1`，返回 `LedgerMutationResult`；随后 scheduler/下一轮 reconcile 可按新预算重试。重启后状态保持确定。
  - 投递成功仍只标记 `handed_off + ackBoundary:'outbox_persisted'`。
- **允许修改**：`remote-task-coordinator.ts` 的 alert 类型/`recoverApprovalForwardAlerts`/新增 `retryApprovalForwardAlert`/`hasPendingApprovalForwardWork`；测试。
- **状态机不变量**：`delivery_failed` 不可自动转回 pending；只能经显式入口；未确认 mutation 不改变状态；不重复高速重试。
- **影响调用方**：`main.ts` scheduler（行为保持：delivery_failed 不唤醒）、运维/测试通过 coordinator 调用人工入口。
- **测试设计**：连续 3 次投递失败进入 `delivery_failed`、观察 error 日志、后续 reconcile 不再投递、人工重试后成功转 `handed_off` 且无重复 outbox、重启后终态保持。

### F-R3F-04 — Ledger 保留策略与有界增长

#### 4.1 状态依赖关系（修复前）

| 状态 | 写入函数 | 读取函数 | 清理/压缩 | 实际职责 |
|---|---|---|---|---|
| `forwards` | `migrateLegacyLedger`、`recordApprovalForwardFailure`、`ensureExhaustedAlert`、`clearApprovalForwardRetry` | `hasPendingApprovalForwardWork`、`recordApprovalForwardFailure`、`pruneLedger`、`reconcileActiveTasks`（active scan + retryState scan）、`recoverApprovalForwardAlerts`（alert 文案 attempts） | `pruneLedger` 只检查不删 | 防止重复 RPC、持久重试/退避、attempts 单调、阻止 active waiting/ failed 任务被当新审批；不是冗余镜像 |
| `alerts` | `migrateLegacyLedger`、`ensureExhaustedAlert`、`markApprovalForwardAlerted`、`clearApprovalForwardRetry`、`recoverApprovalForwardAlerts` 失败计数、人工重试 | `hasPendingApprovalForwardWork`、`pruneLedger`、`recoverApprovalForwardAlerts`、`clearApprovalForwardRetry`、测试/outbox 交付 | 无（修复前） | 防止重复告警、持久化的待投递/失败恢复状态、eventId 幂等摘要；不是冗余镜像 |
| `terminals` | `migrateLegacyLedger`、`ensureExhaustedAlert`、`clearApprovalForwardRetry` | 修复前仅 `pruneLedger` + 测试（业务上基本 write-only） | 当前只剪此集合 | 终态 tombstone / 迁移 provenance 摘要；修复前未参与业务读取，是待补强的防重复索引而不是直接删除理由 |
| `migration.entries` | `migrateLegacyLedger` 一次写入 | 测试与审计 | 不清理 | 旧 key 一次迁移的不可变 provenance；不随时间增长；保留以满足 `legacy_unverified` 可追溯 |

结论：不能简单按 200 删除 `forwards`；它仍承担防重复 RPC 的实际职责。`terminals` 必须升级为业务读取的防重复 tombstone，并保存 alert 终态摘要后，才允许压缩对应的历史 `forwards/alerts`。

#### 4.2 安全保留策略

- 常量 `MAX_PERSISTED_FORWARD_ENTRIES = 200` 保留为历史记录软上限；对 `forwards`、`alerts`、`terminals` 分别统计，不能只断言 terminals。
- 扩展 `ApprovalTerminalRecord` 为紧凑 tombstone：`outcome`、`attempts?`、`alertEventId?`、`alertState?`、`alertAttempts?`、`alertLastError?`、`ackBoundary?`、`updatedAt`。任何 alert 状态变化（pending/dispatching/handed_off/superseded）或 forward 终态变化同步写入 tombstone。
- **永不裁剪/pinned**：
  - `forwards.state in {pending, retrying}`（活跃重试、failed 任务恢复路径）；
  - 对应本地任务为 `waiting_approval` 的 forward/tombstone（防重新入队/重复 RPC）；
  - `alerts.state in {pending_delivery, dispatching, delivery_failed}`（未完成或人工终态，不能静默丢失）；
  - 对应任务不存在或状态无法确认的记录默认保留（保守 fail-safe）；
  - `migration` 顶层 provenance 不裁剪。
- **允许压缩的终态历史**（需同时满足）：
  - `alerts`：状态为 `handed_off/legacy_unverified/superseded`，且对应 tombstone 已保存同一 `alertEventId + alertState`；超出 cap 时按 `updatedAt` 从旧到新删除 alert 明细，tombstone 摘要保留，因此已处理 eventId 不会重新创建待投递告警；即使底层 outbox 行是最终幂等屏障。
  - `forwards`：状态为 `exhausted/resolved/superseded`，对应 alert 不为 active，真实任务存在且处于终态（`completed/cancelled/failed` 且无活跃恢复状态），且 tombstone 存在；删除前将 attempts 写入 tombstone。`waiting_approval` 永不删 forward。
  - `terminals`：任务为终态且无 active forward/alert，且对应 alert 若有已终态；删除 tombstone 后该任务为终态，不可能回到 `waiting_approval`，不会重新生成逻辑操作；`migration.entries` 仍保留 legacy provenance。
- **超限行为**：若 pinned 记录数超过 200，不进行有损删除；输出明确 warn，包含 `live=<n> cap=200` 及各集合计数。这表示容量由真实未完成工作量界定，工作量收敛后后续 mutation 自动裁剪到 cap。
- **防重复读取补强**：`reconcileActiveTasks` 的 active waiting 审批扫描先查 `forwards` 终态，再查 `terminals` tombstone；即使 forward 已被安全压缩，仍不重新发 RPC；retryState 扫描先检查任务状态/终态并清理，再看 backoff，避免终态任务在 backoff 期间滞留。
- **`ensureExhaustedAlert`**：若 tombstone 已记录同一 eventId 的终态 alert，不再重建 `pending_delivery`；保留已有 pending/delivering/失败记录。
- **日志**：保留现有可匹配格式 `approval forward ledger pruned <n> terminal record(s), <m> forward record(s), <k> alert record(s): cap=200 ...`；超限保留 `approval forward ledger cap exceeded; retaining all live entries: live=<n> cap=200` 并补充集合计数。

#### 4.3 容量与安全测试

- 205 个真实 `completed` 任务迁移+裁剪：断言 `forwards/alerts/terminals` 均 <=200，重启/重复 reconcile 无 RPC、无告警；重复 dispatch 同 eventId 返回 duplicate 且 outbox 1 行。
- 205 个真实 `waiting_approval` 任务：断言全部 pin 保留（允许 >200 且 warn）、重复 reconcile/重启不重新发 RPC；任务转终态后触发 mutation 可收敛到 <=200。
- 205 个真实 `failed` 任务：混合活跃恢复项与终态历史，断言活跃恢复 forward/alert 全部保留，终态历史压缩后各集合满足容量边界，不丢失恢复状态。
- `pending_delivery` 超过 200：全部保留并 warn，不投递/不删除；提供 delivery port 后逐个 `handed_off`，终态 alert 可压缩到 200。
- `handed_off` / `legacy_unverified` 历史超过 200：保留 tombstone 摘要，压缩明细到 200，重复 eventId 不产生新逻辑事件/不重新告警。
- 覆盖 prun 后重启、重复 reconcile、重复 approval、重复 eventId dispatch。

### F-R3F-06 — Cancelled reconciliation 崩溃窗口

- **根因**：`clearApprovalForwardRetry` 先于 `transitionRemoteTaskStatus(jobId,'cancelled')`，两次独立写入之间崩溃会留下 forward resolved + task waiting_approval，reconcile 因 entry resolved 跳过，最终 TTL 错变 failed。
- **修复目标（先权威任务状态，后清理 ledger）**：
  1. accepted:false + cancelled 及普通 accepted rejection 均先执行 `transitionRemoteTaskStatus(..., 'cancelled'/settled, ...)`。
  2. 捕获第一条写入异常：不清理 ledger，返回 `forwarded:false` + 明确 error（不带 exhausted），等待 reconcile 重试。
  3. 仅当权威任务状态已经是终态（`cancelled`/`completed`/`failed`）后，才调用 `clearApprovalForwardRetry`；若 task 仍 `waiting_approval`，保留 forward 供后续重试。
  4. 第二条写入失败：任务已 cancelled，保留 forward 原状态并在结果/日志暴露 `ledgerMutationFailure`；`hasPendingApprovalForwardWork` 保持 true，下一轮 reconcile 的 retryState 扫描会先看到 task 已终态并清理 forward，**不重新发 RPC**。
  5. 重复 `accepted:false + cancelled` 幂等：host `JobManager.approve` 重复返回无副作用；本地 task 已 cancelled 时不再发 approval RPC，只完成 ledger cleanup。
- **允许修改**：`remote-task-coordinator.ts` 的 `executeForwardApprovalDecision`、`clearApprovalForwardRetry`、`reconcileActiveTasks` retryState 清理逻辑；测试。
- **状态机不变量**：任何已持久化 `cancelled` 任务都不会因 forward ledger 残留而被重新审批 RPC；任何未持久化 cancelled 的任务不会提前清掉 forward；不产生假 exhausted/假告警。
- **影响调用方**：`GovernedBrain` rejected decision handler、`reconcileActiveTasks`、`hasPendingApprovalForwardWork` scheduler。
- **测试设计**：第一条写入失败、第二条写入失败、两次写入间崩溃/重启、重启重复 reconcile、重复 cancelled ack、无额外 approve RPC/告警。

### F-R3F-05 — 旧键假绿断言

- **根因**：`remote-task-coordinator.test.ts:411` 只断言旧 key 下值为 `undefined`；旧 key 从未被写入，该断言恒真。
- **修复目标**：删除该断言，改为对 v2 ledger 真实状态断言：forward 进入 `resolved`、terminal 为 `resolved`、无 exhausted alert；保留并增强原有 cancelled 状态、session cancelled、projection 一次、通知、无额外 RPC 的行为验证。
- 全测试目录重新 grep `remote_approval_forward_state`，确认剩余引用仅为迁移测试 seed / v2 helper，不存在其他旧 key 恒 undefined 假绿断言。
- **允许修改**：`remote-task-coordinator.test.ts` 相关用例；如发现其他测试文件旧 key 断言一并修正，但不扩大生产文件范围。

### F-R3F-07 — `hasPendingApprovalForwardWork` 副作用

- **现状**：`hasPendingApprovalForwardWork()` 调用 `loadLedger()`；v2 缺失时会走 `migrateLegacyLedger()`，迁移中的 `leaseCheck()` 会调用 `Brain.hasActiveLease()` → `renewLease`，而 `setSystemState` 也会产生写副作用。该 predicate 被 `main.ts` scheduler 的 `hasActiveTasks` 频繁调用，迁移失败时会反复续约，存在阻止 lease 正常过期的风险。
- **局部调整**：将该 predicate 改为只读：只读取已有 v2（无 v2 时只读 legacy 判断是否仍有待处理工作），不迁移、不写 system_state、不调用 `leaseCheck`；真正迁移由 `reconcileActiveTasks` 执行。这样 scheduler predicate 不再续约或制造写入。若恢复旧 legacy 待处理工作，只读 legacy 视图仍能唤醒 scheduler，由 reconcile 完成迁移。
- **边界**：不改 lease 所有权、不修改 `brain-store.ts`、不重排 scheduler 架构；若发现必须改变 lease owner 才能修复则停止申请授权（预计不需要）。
- **测试**：`hasPendingApprovalForwardWork()` 在 v2 缺失/legacy 有 active work 时不写 v2、不调用 leaseCheck；返回 true 后走 reconcile 才迁移。leaseCheck 抛/返回 false 不影响只读 predicate。

### F-R3F-03 / F-R3F-09 — 范围与卫生项

- **F-R3F-03 保留**：不改 `reverse-pusher.ts`、Gateway/ChannelHub；`outbox_persisted` 仍是唯一 ACK 边界；F-19 保持 UNRESOLVED RISK。在 R2 实施报告、测试证据、失败矩阵中补明确说明：outbox 去重返回 `duplicate` 时 `GovernedBrain` 不会再次 `emitDeltas`，因此 duplicate dispatch 不自动保证 `emitDeltas` 重放，Gateway/用户可见性仍不在保证内。
- **F-R3F-09**：由于原 Reviewer 报告文件 MISSING，无法核对 F-R3F-09 的逐字条目；仅处理允许文件内已观察到的低风险卫生项（`recoverApprovalForwardAlerts` 未使用 `notify` 参数、`reconcileActiveTasks` 顶部注释缩进、多余的 `result as ApprovalForwardRecord | null` 强转），不扩大文件范围；其余未核对项在报告中明确披露。

### F-R3F-08 — Ledger 损坏与 Legacy Migration

- **根因**：`readLegacyApprovalForwardState()` 将非对象/数组根静默当空表；单条坏记录被 `continue` 静默跳过；`isValidLedger()` 只做浅层校验；迁移 `setSystemState` 未捕获失败；`reconcileActiveTasks` 将损坏 ledger 的 `null` 当作无记录并可能发 RPC。
- **修复目标**：
  1. v2 严格校验：根对象、`version===2`、`forwards/alerts/terminals` 为普通对象；逐条校验关键字段类型、枚举、非负有限数、key 与记录标识一致、`migration` 若存在则校验 `fromLegacyKey/migratedAt/entries`；未知额外字段忽略（允许向后兼容）。
  2. 失败分类：非法 JSON（SyntaxError）/version 不匹配/集合类型错误/单条字段损坏 → `corrupt_ledger`，`loadLedgerOutcome` 返回失败并 console.warn；SQLite 读写抛非解析异常 → `storage_error`。绝不静默回退旧 key，绝不覆盖原始损坏值。
  3. Legacy 严格校验：根缺失/null 视为空迁移；根非对象/数组 → fail-closed `corrupt_ledger`；任意一条记录缺失关键字段或类型错误 → 整个迁移 fail-closed，不部分写入；未知额外历史字段安全忽略。
  4. 迁移写入捕获异常 → `storage_error`，无 v2 写入，下次可重试；迁移并非并发异步写入（同步单语句），重复/并发调用依赖首次写入后 v2 存在与单 Brain lease，同一 store 上只写一次。
  5. `reconcileActiveTasks` 在 ledger 加载失败（损坏/存储错误/lease 拒绝）时跳过所有 approval forwarding 与 alert recovery，不发 RPC、不写告警、不覆盖；非审批的普通任务 reconcile 逻辑保持。
- **允许修改**：`remote-task-coordinator.ts` 的校验/读取/迁移/`reconcileActiveTasks`；测试。
- **测试设计**：v2 非法 JSON（SQLite 直写 raw 非法 JSON 文本）、version 不匹配、三集合类型错误、单条内部记录损坏；验证 fail-closed、无旧 key 回退、无 RPC/告警/覆盖、有 warn。Legacy 根非对象/数组、单条缺字段/类型错误、未知额外字段、迁移持久化失败后重试、重复/并发启动只写一次。

## 2. 测试与验证计划

- Windows：
  - `pnpm typecheck`
  - coordinator + outbox targeted tests
  - `brain-core` / `brain-store-remote-tasks` / `governed-brain-redlines` / `pi-coding-delivery` / `durable-session-flow` 相关测试
  - `pnpm vitest run apps/brain --maxWorkers=2` 全量
  - 记录 SHA、OS/kernel、Node/pnpm、完整命令、exit code、passed/failed/skipped、日志位置、失败与复跑。
- Linux/WSL2：将同一最终候选 commit 同步到 Linux worktree，执行 `pnpm typecheck`、coordinator+outbox targeted、POSIX symlink/FIFO、相关模块、`apps/brain` 全量；记录同样字段。
- 所有日志落盘到本轮审计目录 `logs/`，不修改历史日志；NOT RUN 只能写 NOT RUN，SKIPPED 只能写 SKIPPED，不把实施方自测冒充独立 Reviewer 结果。

## 3. 风险与回滚

| 风险 | 缓解 | 回滚 |
|---|---|---|
| 压缩 forward/tombstone 后重新入队或重复 RPC | 仅终态任务且 tombstone 摘要保留；active waiting 永不删；reconcile 同时查 tombstone；覆盖 205 任务与重复 reconcile 测试 | 回退 R2 提交保留 R1 基线 `5e94209`；台账未删除旧 key/历史证据 |
| 压缩 alert 后重复告警/重复 outbox | tombstone 保存 alertEventId/alertState；确定性 outbox PK 兜底；duplicate eventId 测试 | 同上 |
| 迁移严格化拒绝既有 legacy 数据 | 区分未知额外字段（忽略）与关键字段缺失/类型错（fail-closed）；损坏时原值不覆盖，错误可观察，人工可修复后重试 | 回退校验改动；旧 key 未改 |
| `delivery_failed` 人工入口使用不当 | 显式公开方法、manualRetryCount 审计、仅该状态可重置；测试锁定 | 回退提交；ledger 状态保留 |
| cancelled 两步写入仍非跨表事务 | 先写权威任务状态再清理 ledger；任一步崩溃由 reconcile 幂等收敛；测试覆盖两条失败路径与重启 | 回退提交；host 重复 rejection 幂等 |
| WAL + NORMAL 掉电丢最近事务 | 与本轮无关的既有边界，继续披露，不新增承诺 | — |

## 4. 计划自审（实施前）

- [x] 不修改 `brain-store.ts`、`reverse-pusher.ts`、Gateway/ChannelHub、无关模块、lockfile。
- [x] 不 merge / push / 修改 main / 启动 Stage B / 删除任何历史证据。
- [x] F-R3F-01 不返回伪造 pending/attempts/exhausted；失败可观察并阻断下游依赖动作。
- [x] F-R3F-06 不机械交换两行；先写权威 task 状态，失败保留 forward，清理失败由下一轮 reconcile 无 RPC 收敛。
- [x] F-R3F-04 不以删除 forwards 达成 200 上限；先建立依赖矩阵、tombstone 与 alert 摘要，再仅压缩安全终态历史；活跃/恢复状态超限保留并告警。
- [x] F-R3F-02 明确 `delivery_failed` 为人工终态并提供显式人工入口/审计日志。
- [x] F-R3F-05 删除假绿旧 key 断言并替换为 v2 真实行为断言；全测试目录复查。
- [x] F-R3F-08 严格 fail-closed、不静默跳过、不覆盖损坏数据，区分未知历史字段和关键字段。
- [x] F-R3F-07 predicate 改只读，不改变 lease 所有权或 scheduler 架构；F-R3F-03 边界保留并补文档。
- [x] 原 Reviewer 报告缺失已明确记录为 MISSING，不虚构内容。

自审结论：计划符合任务约束，可进入实施；按 F-R3F-01 → F-R3F-06 → F-R3F-04 设计复核/实现 → F-R3F-02/05/08 顺序推进。