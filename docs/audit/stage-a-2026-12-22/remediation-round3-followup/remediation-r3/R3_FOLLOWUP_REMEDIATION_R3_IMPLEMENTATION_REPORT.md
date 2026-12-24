# R3 Follow-up Remediation Round 3 — Implementation Report (REV-R2-01..05)

> **状态声明**：实施方自测实现说明（IMPLEMENTATION SELF-TEST ONLY）。**不是 PASS，不构成 Merge Authorization，不构成 Stage A Closure**。每一条 finding 的实现状态记为 `ADDRESSED (self-test only; independent verification PENDING)`，最终闭环由独立 Reviewer C 判定。

- 基线：`cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b`
- 候选：`92b87e4fd94b3a87dcf310c77a62de1782c87640`（分支 `fix/r3-followup-remediation-r3`）
- 提交链（6 个提交，`18 files changed, 3249 insertions(+), 267 deletions(-)`）：

| # | Commit | 主题 |
|---:|---|---|
| 1 | `ce0cbf090afbfae40506f0b55eaa3cc3c95f8ccc` | `docs(audit): redact personal home paths in R2 docs and logs (REV-R2-01)` |
| 2 | `5cf4aee7bb077fae3f8545e0b2514ce967e24caa` | `fix(brain): close mutateLedger/pruneLedger exception escape and isolate reconcile loops (REV-R2-04)` |
| 3 | `c928f2c1964a8bf92618fe4d8669bd478120fd34` | `fix(brain): fail-closed on JSON null via hasSystemState and 4-state inspect API (REV-R2-03)` |
| 4 | `8d80ea1946dbd67ab434fb439bef726e5963978f` | `fix(brain): add read-only alert discovery, authorized CAS retry, and wake isolation (REV-R2-02)` |
| 5 | `3a92bf190d9c0b8032ef263d437ae2db9f9ca68f` | `chore(brain): fix reconcile indentation, misleading delivery_failed comment, and stale lastError (REV-R2-05)` |
| 6 | `92b87e4fd94b3a87dcf310c77a62de1782c87640` | `test(brain): cover R3 remediation contracts and fix strict TS narrowing (TC-R3-03..31)` |

逐提交统计（`git show --stat`）：

| Commit | 文件 | 变更 |
|---|---|---|
| `ce0cbf0` | 10 个 R2 审计文档/日志（3 `.md` + 6 `.log` + 新增 `R2_LOG_REDACTION_MANIFEST.md`） | +55 / −12 |
| `5cf4aee` | `apps/brain/src/remote-task-coordinator.ts` | +160 / −68 |
| `c928f2c` | `remote-task-coordinator.ts`、`brain-store.ts`、`split-brain-store.ts` | +358 / −78 |
| `8d80ea1` | `http-server.ts`、`main.ts`、`remote-task-coordinator.ts` | +757 / −14 |
| `3a92bf1` | `remote-task-coordinator.ts` | +129 / −123（其中主体为缩进空白调整） |
| `92b87e4` | 3 个测试文件（+1818） + 2 处严格 TS 收窄（`http-server.ts` +15/−13、`remote-task-coordinator.ts` +8/−8） | +1841 / −23 |

---

## 1. REV-R2-01（High，脱敏）— `ADDRESSED (self-test only)`

**Reviewer 要求**：清除 `R3_REM_01_04_REMEDIATION_R2_PLAN.md:5` 及审计报告 3 个 `.md`（`IMPLEMENTATION_REPORT.md:4`、`TEST_EVIDENCE.md:12,13,31`）中的个人 home 绝对路径；**不得修改** `scripts/ci/check-hygiene.mjs` 放宽规则。

**实际改动（提交 `ce0cbf0`）**：
- `R3_REM_01_04_REMEDIATION_R2_PLAN.md`（2 行）：Windows worktree 绝对路径 → `<windows-worktree>`；`D:\Neeko-project\...` 绝对路径 → 仓内相对路径；R2 的 WSL2 worktree 绝对路径 → `<linux-worktree>`。
- `R3_REM_01_04_REMEDIATION_R2_IMPLEMENTATION_REPORT.md`（1 行）：Windows worktree 绝对路径 → `<windows-worktree>`。
- `R3_REM_01_04_REMEDIATION_R2_TEST_EVIDENCE.md`（3 行）：Windows worktree → `<windows-worktree>`；Linux Node 路径 → `<linux-node-dir>/bin/node`；Linux worktree → `<linux-worktree>`。
- 6 份 R2 日志（各 1 行）：Vitest `RUN v3.2.7 <worktree>` 第 2 行绝对路径 → `<windows-worktree>` / `<linux-worktree>`。
- 新增 `state-machine-redesign/logs/R2_LOG_REDACTION_MANIFEST.md`：14 个文件（9 改 + 5 未变）的 orig/redacted Git blob SHA 与 LF/CRLF SHA-256、恢复步骤、历史披露（git 历史仍保留未脱敏原件、未改写历史）、公开测试夹具 `target=cs1lion/Neeko` 的保留说明。
- 未修改 `scripts/ci/check-hygiene.mjs`；未修改 `PERSONAL_PATH_ALLOWLIST` 等任何 allowlist。

**验证**：`pnpm ci:hygiene` 在双平台均 `EXIT_CODE=0`（`windows-hygiene.log`、`linux-hygiene.log`），含 `node --test scripts/ci/check-hygiene.test.mjs` 14 tests / fail 0。

---

## 2. REV-R2-04（Medium，F-R3F-01 闭环）— `ADDRESSED (self-test only)`

**Reviewer 要求**：将 `mutator(draft)` 与 `pruneLedger(draft)` 纳入 `try/catch` 返回 `storage_error`；建议在 `pruneLedger` 的 `isTerminalTask` 内对 `getRemoteTask` 读异常按“本次不可清理/pinned 保留”局部容错；`recoverApprovalForwardAlerts` 补单条 alert 异常隔离 catch；补 `getRemoteTask` 在 `pruneLedger` 内抛错的结构化返回与上层不丢审计/不中断其余 alert 的测试。

**实际改动（提交 `5cf4aee`，`apps/brain/src/remote-task-coordinator.ts`）**：
1. `mutateLedger`（当前源码 L2216–L2245）：把 `mutator(draft)`、`this.pruneLedger(draft)`、`this.brainStore.setSystemState(...)` 全部放进同一个 `try`；`catch` 统一返回 `{ status: 'storage_error', error }`。`draft` 仍是深拷贝隔离副本，异常时不执行 `setSystemState`，原 ledger 不被部分修改。
2. `pruneLedger` 的 `isTerminalTask`（L2263–L2279）：`getRemoteTask` 抛错时返回 `false`（保守 pinned），累计 `pruneReadErrors` 与首条错误消息，通过 `warnThrottled('prune_read_error', ...)` 输出节流 warn，并在 `pruneLedger` 末尾输出 pinned 数量。
3. `recoverApprovalForwardAlerts`（L3190–L3313）：`for (const alert of Object.values(ledger.alerts))` 的循环体整体包进 `try { ... } catch (err) { warnThrottled(...) } finally { 清理 approvalAlertDispatchInFlight }`；单条 alert 的 read/storage 异常只跳过该条（状态保留原样等待下次重试），不终止循环、不影响同轮后续 alert 或 `reconcileActiveTasks` 的后续步骤。
4. 上层调用方（`retryApprovalForwardAlert`、`forwardApprovalDecision`、`recordApprovalForwardFailure`）因此不再可能收到未声明的同步 throw / rejected Promise；结构化返回 `storage_error` / `ledgerMutationFailure`。

**对应测试**（提交 `92b87e4`，`remote-task-coordinator.test.ts` 内“R3 Follow-up Remediation Round 3 regression & contract suite”）：
- `TC-R3-03`：单条 `getRemoteTask` 失败只 pin 故障记录，保留活跃的 `delivery_failed → pending_delivery` 目标，正常裁剪 2 条最旧行（隔离唤醒）。
- `TC-R3-04`：`pruneLedger` 遇到单条 `getRemoteTask` `SQLITE_IOERR` 时 `forwardApprovalDecision` 正常 resolve 并持久化失败状态（不 reject）。
- `TC-R3-05`：`recoverApprovalForwardAlerts` 对单条 alert 的 `getRemoteTask` 失败隔离，后续 alert 继续投递。
- `TC-R3-06`：`mutateLedger` 返回 `storage_error` 时 `GovernedBrain` 仍持久化 `executionError` episode，并在恢复后收敛。
- `TC-R3-19 & TC-R3-20`：mutator / prune 运行时错误与 `forceExhausted` 存储错误返回 `storage_error`，不伪造 exhausted、不触发 wake。
- `TC-R3-26`：全部 201 个裁剪候选都抛 `SQLITE_IOERR` 时，202 条 terminal 全部安全 pinned，目标 alert 仍可 re-arm。

---

## 3. REV-R2-03（Medium，F-R3F-08 闭环）— `ADDRESSED (self-test only)`

**Reviewer 要求**：区分“`system_state` 行不存在”与“行存在但值为 JSON `null`（`value_json='null'`）”——v2 行存在但为 null 时必须返回 `corrupt_ledger` fail-closed（不迁移覆盖、不回退 legacy、不发 RPC/告警），legacy 行存在但为 null 时必须拒绝迁移（视同非对象根）；若采用 `brain-store.ts` 纯只读 `hasSystemState(key)` 方案，须先由项目所有者明确批准这一处只读扩权；补齐 v2/legacy `null` 根测试。

**实际改动（提交 `c928f2c` + `92b87e4` 测试）**：
1. `apps/brain/src/brain-store.ts`（+6 行）：新增纯只读 `hasSystemState(key: string): boolean`，SQL 为 `SELECT 1 AS ok FROM system_state WHERE key = ?`（不迁移、不写入）。
2. `apps/brain/src/split-brain-store.ts`（+7 行）：新增 `hasSystemState(key)`，brain 路由委派 `core.hasSystemState(key)`；memory 路由显式 `throw`（由存在性检查捕获归类为 `unknown`，fail-closed）。
3. `remote-task-coordinator.ts`：
   - `BrainStoreLike` 增加可选 `hasSystemState?(key: string): boolean`（保持向后兼容；缺失该方法的自定义 store 归入 `unknown`）。
   - `checkSystemStateExistence(key)`：`exists` / `missing` / `unknown`（`existence_check_unavailable` / `existence_check_failed` / `existence_check_invalid_return`）。
   - `readSystemStateOutcome(key, 'v2'|'legacy')`：`missing`（行不存在）/ `present`（有值）/ `corrupt`（行存在但为 JSON `null`、非法 JSON、`getSystemState` 返回 null）/ `unknown`（存在性检查不可用或读取异常）。
   - `loadLedgerOutcome` / `readLegacyApprovalForwardStateOutcome` 按上述分类 fail-closed：v2 行存在但 null → `corrupt_ledger`，不回退 legacy、不迁移覆盖；legacy 行存在但 null → `corrupt_ledger`，拒绝迁移。
   - `inspectPendingApprovalForwardWork(): PendingApprovalForwardWorkInspection` 四态 API：`pending` / `none` / `corrupt` / `unknown`；纯只读（不迁移、不写 `system_state`、不调用 leaseCheck）。
   - `hasPendingApprovalForwardWork()` 生产谓词：`pending → true`；`none → false`；`corrupt → false` + 节流 error（防空转）；`unknown → true` + 节流 error（保持 scheduler 复探）。
   - rejected 决策 RPC 前置预检（`executeForwardApprovalDecision`，L2732–L2748）：`decision === 'rejected'` 时先 `loadLedgerOutcome()`，失败即返回 `forwarded:false` + `ledgerMutationFailure`，**不发送 `tasks.approve` RPC、不发告警**。
   - `main.ts`（提交 `8d80ea1` 内）：`RemoteTaskReconcileScheduler.hasActiveTasks` 改用 `inspectPendingApprovalForwardWork()` 四态判断（`pending → true`；`none → false`；`corrupt → false` 节流日志；`unknown → true` 节流日志保持复探）。
4. **扩权批准说明**：`brain-store.ts` 的只读 `hasSystemState(key)` 为 Review §G.1 第 3 条允许的 4 行只读方案（实际含签名与花括号 6 行），按任务书要求由项目所有者批准后实施；本报告如实记录该改动是 `cd255dc..92b87e4` 中 `brain-store.ts` / `split-brain-store.ts` 的**全部** diff（无其他改动）。

**对应测试**：
- `TC-R3-07..11 & TC-R3-21`（coordinator）：JSON null fail-closed 与精确行存在性语义跨重启验证。
- `TC-R3-27..28 & TC-R3-31`（coordinator）：`hasSystemState` 缺失/抛错/非法返回值映射为 `unknown`，scheduler 保持复探 fail-closed，并在恢复后收敛为 idle。
- `REV-R2-03`（split-brain-store.test.ts）：`hasSystemState` 在 brain 路由区分 missing / present / JSON null；memory 路由抛错。
- 既有 RPC 预检测试（`loadLedgerOutcome` fail-closed 分支）在 targeted 与全量日志中通过。

---

## 4. REV-R2-02（Medium，F-R3F-02 闭环，满足 assignment §229）— `ADDRESSED (self-test only)`

**Reviewer 要求**：提供真实可发现机制；提供真实可调用、有鉴权的生产人工重试入口，并在 scheduler 已休眠时通过 `syncRunningState()` 自动启动 reconcile；修正 `retryApprovalForwardAlert` 对不存在/非 `delivery_failed` 目标返回 `persisted` 的假成功语义（no-op 不写 `setSystemState`，返回值区分 `rearmed` 与 `no-op(reason)`，更新对应测试断言）。

**实际改动（提交 `8d80ea1` + 严格 TS 收窄 `92b87e4`）**：

1. **只读发现** — `RemoteTaskCoordinator.listApprovalForwardAlerts(filter?: { state?: AlertRecordState })`：只读 `readSystemStateOutcome`，不迁移、不写 `system_state`、不调用 leaseCheck；返回 `{ ledgerStatus: 'ok' | 'missing' | 'corrupt_ledger' | 'storage_error', alerts[], errorCategory? }`；告警按 `updatedAt` 降序 + `eventId` 升序；每条含 `eventId/approvalId/jobId/state/attempts/lastError/updatedAt/manualRetryCount/lastManualRetryAt/lastManualRetryBy/lastManualRetryAuthSource/lastManualRetryReason/lastManualRetryReasonSource/taskStatus/retryable/notRetryableReason`。
2. **严格 CAS 人工重试** — `prepareManualAlertRetry` + `retryApprovalForwardAlert(approvalId, { auth?, reason? })`：
   - 不存在 → `{status:'not_found'}`（不写库）；`dispatching` → `{status:'conflict', reason:'alert_dispatch_in_flight'}`（不写库）；非 `delivery_failed` → `{status:'not_retryable', currentState, reason:'state_<state>'}`（不写库）；`corrupt_ledger`/`storage_error` 结构化返回；仅 `delivery_failed` 在 `mutateLedger` 内重新读取当前状态并二次校验（CAS）后转为 `pending_delivery`：`attempts:0`、`lastError:''`、`manualRetryCount++`、写入 `lastManualRetry*` 元数据与 `manualRetryHistory`（保留最近 `MAX_MANUAL_RETRY_HISTORY = 5` 条）、`syncTerminalAlertSummary` 同步 tombstone。no-op（`mutator` 返回 `false`）不执行 `setSystemState`。
   - `TrustedManualRetryAuthContext = { actorId, authSource }`；`sanitizeRequestedReason` 清洗 `reason`；`reasonSource` 固定 `'requester_provided'`（HTTP 入口的 body `operator` 字段被忽略，见下）。
3. **唤醒隔离** — 新增 `onApprovalForwardAlertRearmed` 回调（仅在前述 re-arm **已持久化** 后调用）。同步入口 `retryApprovalForwardAlert` 捕获同步 throw 与异步 rejection（异步失败只 `console.error` 不回滚、不改变已持久化的 rearmed）；`retryApprovalForwardAlertAsync` 供 HTTP 使用，`await` 回调并把失败折为 `wakeStatus:'failed'` + `wakeError`，结果仍为 `status:'rearmed'`；`wakeStatus` 取值 `not_applicable | triggered | failed`。成功/失败均打印 `[brain][audit] approval_forward_alert_rearmed ...` 审计日志（含 actor / authSource / reasonSource / requestedReason / manualRetryCount / wakeStatus / timestamp）。
4. **HTTP 控制面** — `apps/brain/src/http-server.ts`：
   - `GET /internal/approval-forward-alerts`（可选 `?state=` 白名单校验，非法 400）→ 200 `{ledgerStatus, alerts}`；`corrupt_ledger` / `storage_error` → 503（仅暴露 `ledgerStatus` 与 `errorCategory`，不含内部错误字符串）；handler 未装配 → 503 `existence_check_unavailable`。
   - `POST /internal/approval-forward-alerts/:approvalId/retry`：内部 token 鉴权（沿用既有 `x-neeko-internal-token` 校验）；路径参数安全解码并拒绝 `/` 与控制字符（400）；body 仅允许可选 `reason`（`ApprovalAlertRetryBodySchema`），**忽略请求体中的 `operator`**；服务端绑定固定身份 `{ actorId: 'internal_service_token', authSource: 'x-neeko-internal-token' }`（代码注释标注 `RR-R3-02`）；`rearmed → 200`，`not_found → 404`，`conflict / not_retryable → 409`，`storage_error / corrupt_ledger → 503`；异常统一兜底 503 `storage_error`（不泄漏内部错误文本）。
5. **生产装配** — `apps/brain/src/main.ts`：`RemoteTaskCoordinator` 构造参数增加 `onApprovalForwardAlertRearmed: () => { remoteReconciler?.syncRunningState(); }`；`BrainHttpServer` 装配 `listApprovalForwardAlerts` 与 `retryApprovalForwardAlert`（走 `retryApprovalForwardAlertAsync`）。

**对应测试**（`http-server-approval-alerts.test.ts` 7 条 + `remote-task-coordinator.test.ts` 内更新/新增）：
- `TC-R3-12 & 13`：内部 token 鉴权、发现视图、corrupt/storage 错误脱敏（503）。
- `TC-R3-14, 15, 23`：非法目标零写入；唤醒休眠 scheduler；disposed 状态处理。
- `TC-R3-16 & 24`：并发 HTTP 重试串行化（只有一个 rearm 成功）；in-flight `dispatching` 返回 409 conflict 且零写入。
- `TC-R3-17a`：DB 持久化失败返回 503 `storage_error`，零 wake 回调，保持 `delivery_failed`。
- `TC-R3-17b`：持久化成功后未唤醒的受控关闭/重开场景，重启恢复为 `pending_delivery` 并恰好投递一次。
- `TC-R3-22`：忽略伪造 body `operator`、绑定固定服务身份、`manualRetryHistory` 上限 5，并清空陈旧 `alert.lastError` 同时保留 terminal 历史。
- `TC-R3-29`：wake 回调同步 throw 与异步 reject 时 HTTP 保持 200 `status=rearmed` + `wakeStatus=failed`，并在下次 `syncRunningState` 恢复。
- 既有 F-R3F-02 测试中的 2 条断言按新语义更新（`persisted → rearmed` 与 `persisted → not_retryable`）。

---

## 5. REV-R2-05（Low，卫生残留）— `ADDRESSED (self-test only)`

**实际改动（提交 `3a92bf1`）**：
1. 修正 `reconcileActiveTasks` 内 forward 重试循环缩进（原 R2 报告中 `2469–2528`、`2593` 附近；纯空白调整，未改任何条件表达式或控制流）。
2. 修正误导注释为与实现一致：`Pre-existing pending_delivery/dispatching alerts were already attempted at the top; newly exhausted alerts are handed off here. delivery_failed is a manual terminal state and is not auto-attempted.`
3. 清理陈旧 `lastError`：re-arm（`prepareManualAlertRetry` 内 `lastError: ''`）与 `markApprovalForwardAlerted`（handed_off 时清空）不再遗留旧的失败文本。
4. **R1 原 Reviewer 报告缺失**：不伪造、不补写 `R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` 原件；作为残余风险 `R3F-RR-12` 在 `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` 中如实记录（证据缺口、检索范围、替代审计链）。

**对应测试**：无新增专项（纯卫生/注释）；`TC-R3-22` 同时断言 re-arm 后 `lastError` 已清空且 terminal 历史保留。

---

## 6. 测试补强（G.1 第 6 条，F-R3F-04 固化）与严格 TS 收窄

- `TC-R3-25`：F-R3F-04 native v2 hardening — 205 条 `delivery_failed` 全部 pinned + 205 个 failed 任务推进时钟后收敛（将 Reviewer 外部探针 P07 结论固化进仓库测试）。
- `TC-R3-30 (RR-R3-01 diagnostic)`：记录“非事务 cross-table 重试时 `executionError` episode 漏记”的既有边界，并确认 eventId 幂等（仅作诊断文档化，不改变行为；见残余风险 `R3F-RR-13`）。
- 严格 TS 收窄（提交 `92b87e4`，不改运行时语义）：`http-server.ts` 用 `switch (result.ledgerStatus)` 穷尽分支替代联合类型窄化判断；`remote-task-coordinator.ts` 用 `casBox: { value: CasOutcome }` 规避 TS 对闭包内被赋值 `let` 变量的窄化失效。

## 7. 与 Reviewer 最小修复建议的差异说明

| 项 | Reviewer 建议 | 实际实现 | 说明 |
|---|---|---|---|
| REV-R2-03 方案 | 4 行只读 `hasSystemState(key)`，须所有者批准 | `SqliteBrainStore.hasSystemState` 6 行（含签名/花括号）+ `SplitBrainStore.hasSystemState` 7 行委派 | 同一只读方案；`split-brain-store.ts` 为 `BrainStore` 双实现必须同步；memory 路由显式 throw 由调用方归类 `unknown` |
| REV-R2-02 重试入口 | 真实可调用、有鉴权、无假成功 | `GET /internal/approval-forward-alerts` + `POST /internal/approval-forward-alerts/:approvalId/retry`（固定服务身份） | 采用现有内部 token，不新建用户级鉴权体系（不扩大范围）；操作者归属粒度限制见 `R3F-RR-14` |
| REV-R2-02 唤醒 | `syncRunningState()` 自动启动 | `onApprovalForwardAlertRearmed → remoteReconciler?.syncRunningState()`；唤醒失败不回滚 | 异步 reject 准确反映在 HTTP 结果的 `wakeStatus`（`retryApprovalForwardAlertAsync`） |
| REV-R2-04 顶层 guard | 建议给 `executeForwardApprovalDecision` 补终态守卫 | 未加 | Reviewer 明确列为后续独立改进，不在本轮捆绑（记入残余风险 `R3F-RR-09`） |
| approved 转发 durable 重试 | 后续单独立 Issue | 未改 | 基线既有缺陷，记入残余风险 `R3F-RR-10` |
| F-19 | 保持 UNRESOLVED，不改 Gateway/reverse-pusher | 未改 | 记入残余风险 `R3F-RR-01` |

## 8. 未触碰确认

`git diff --name-only cd255dc..92b87e4` 共 18 个文件，与 `R3_FOLLOWUP_REMEDIATION_R3_PLAN.md` §2 白名单逐项一致；其中不含 `scripts/ci/check-hygiene.mjs`、`reverse-pusher.ts`、Gateway/ChannelHub、`pnpm-lock.yaml`、schema 迁移或 `packages/*`。本报告之后只新增本目录（`remediation-r3/`）的文档与脱敏日志，不改变 `92b87e4` 的代码/测试内容。