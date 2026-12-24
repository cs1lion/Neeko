# R3 Follow-up Round 4 — Implementation Report

> **状态声明**：本报告为 R3 Follow-up Round 4 唯一实施 Agent（Agent A）的自测与披露报告（IMPLEMENTATION SELF-TEST ONLY）。**不是独立验证，不是 PASS，不构成 Merge Authorization、Pre-Merge Final Gate、Stage A Closure 或 Stage B 授权**。Reviewer C 对 `1eb81b5bf935924b8b1edbe8e03f219c08718623` 的 `INCOMPLETE` 结论未被本报告改写。

---

## 1. 执行范围与授权边界

- **目标**：基于 Reviewer C 对快照 `1eb81b5bf935924b8b1edbe8e03f219c08718623` 的独立审查报告，完成有限范围修复与文档披露，冻结新的候选 SHA，交给独立 WSL2 验证 Agent（Agent B）与 Reviewer C。
- **核心任务**：
  1. 修复 `REV-R3-01`：`mutateLedger` 跳过写入时不再返回 `persisted`，`recoverApprovalForwardAlerts` 仅在获得本轮有效且已持久化的 claim 时调用 delivery port。
  2. 文档披露 `REV-R3-02`：`hasSystemState()` 与 `getSystemState()` 分离查询的 TOCTOU 风险（不改生产代码）。
  3. 文档补齐 `REV-R3-03`：`F-R3F-03`、duplicate dispatch 跳过 `emitDeltas` 的非 exactly-once 风险、Git 历史路径扫描 `NOT VERIFIED` 区分，以及 `reconcileActiveTasks()` 统计口径限制。
  4. 接受 `REV-R3-04` 为低优先级 API 行为差异（`ACCEPTED / NOT CHANGED`）。
- **明确不改什么**：
  - 未修改 `brain-store.ts`、`split-brain-store.ts`、`http-server.ts`、`main.ts`、`reverse-pusher.ts`、`governed-brain.ts`、`outbox.ts`、Gateway / ChannelHub、MCP host、`packages/*`、schema、`pnpm-lock.yaml`、hygiene 脚本。
  - 未修改任何 Stage A 原始 AUD/D/ND 审计文件、历史 R1/R2/R3 审计原件、历史日志或归档。
  - 未移动 `main`，未 merge，未 push，未删除任何分支/worktree/tag/bundle。
  - 未改变 `outbox_persisted` ACK 边界，未宣称用户可见 ACK，未改变既有 outbox 主键去重语义。
  - 未修改 `F-19` 定义或状态（继续保持 `UNRESOLVED / NOT FIXED`）。
  - 未启动 Stage B，未进入 Pre-Merge Final Gate，未宣布 Stage A Closure。

---

## 2. 起始 Git 状态

主仓库 `<repo-root>` 处于 `main`（`32b6ca4e1d7b7c5a49973dd5f94683c899b29eeb`），未变动；R3 工作树 `<windows-worktree>` 起始检查输出：

| 检查项 | 值 |
|---|---|
| `git status --short`（`<windows-worktree>`） | 空（clean） |
| `git branch --show-current` | `fix/r3-followup-remediation-r3` |
| `git rev-parse HEAD` | `1eb81b5bf935924b8b1edbe8e03f219c08718623` |
| `git rev-parse main` | `32b6ca4e1d7b7c5a49973dd5f94683c899b29eeb` |
| `git diff --stat` | 空 |
| 前一轮代码候选 | `92b87e4fd94b3a87dcf310c77a62de1782c87640` |
| R3 前一轮审计基线 | `cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b` |

起始 `git log --oneline --decorate -12`：

```text
1eb81b5 (HEAD -> fix/r3-followup-remediation-r3) docs(audit): add R3 follow-up round 3 delivery docs and redacted verification logs
92b87e4 test(brain): cover R3 remediation contracts and fix strict TS narrowing (TC-R3-03..31)
3a92bf1 chore(brain): fix reconcile indentation, misleading delivery_failed comment, and stale lastError (REV-R2-05)
8d80ea1 fix(brain): add read-only alert discovery, authorized CAS retry, and wake isolation (REV-R2-02)
c928f2c fix(brain): fail-closed on JSON null via hasSystemState and 4-state inspect API (REV-R2-03)
5cf4aee fix(brain): close mutateLedger/pruneLedger exception escape and isolate reconcile loops (REV-R2-04)
ce0cbf0 docs(audit): redact personal home paths in R2 docs and logs (REV-R2-01)
cd255dc (fix/r3-followup-remediation) docs(audit): include R2 test logs in evidence
64a6b5a docs(audit): deliver R3 remediation round 2 evidence
be1eab2 fix(brain): harden approval ledger validation and manual alert retry
bce601a fix(brain): preserve active approval forward state when pruning
f7618e8 fix(brain): converge cancelled forwards after authoritative task transition
```

注：主仓库 `<repo-root>` 另有既有的 4 项 untracked 项（`R3_REM_01_04_REMEDIATION_R2_INDEPENDENT_FINAL_REVIEW.md`、`docs/HANDOFF_FEISHU_EDGE_WORKER_20261221.md`、`docs/NEEKO_INTRO_VIDEO_PRODUCTION_BIBLE_20261220.md`、`docs/audit/stage-a-2026-12-22/`），本轮未触碰。

---

## 3. REV-R3-01 修复前后行为

改动文件：`apps/brain/src/remote-task-coordinator.ts`（代码提交：`4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`）。

| 位置 | 修复前 | 修复后 |
|---|---|---|
| `LedgerMutationStatus` | `'persisted' \| LedgerMutationFailureStatus` | `'persisted' \| 'skipped' \| LedgerMutationFailureStatus` |
| `mutateLedger()` | `if (outcome === false) return { status: 'persisted' };` | `if (outcome === false) return { status: 'skipped' };`（不再把 skipped 映射为 persisted） |
| `recoverApprovalForwardAlerts()` claim 路径 | 仅检查 `marked.status !== 'persisted'`，skipped 仍继续调用 `approvalForwardAlertDelivery` | 新增局部 `let claimed = false`，仅当 mutator 真正完成 `pending_delivery`/`dispatching` → `dispatching` 状态变更时置 `true`；显式拦截 `marked.status === 'skipped'`、`marked.status !== 'persisted'`、`!claimed` 三种情形，均记录警告并 `continue`，**不触发 delivery** |
| `recoverApprovalForwardAlerts()` handoff / failure 路径 | 仅区分 `persisted` 与失败状态 | 显式区分 `status === 'skipped'`，日志如实报告 handoff/failure 被跳过，不伪装成已持久化 |
| `prepareManualAlertRetry()` | `if (mutation.status !== 'persisted')` 直接作为错误处理 | 允许 `status === 'skipped'` 继续检查 `casBox.value` 返回 `not_found`/`conflict`/`not_retryable`；防御性阻止 `status === 'skipped' && casOutcome.kind === 'rearmed'` 伪造成功 |
| `recordApprovalForwardFailure()` | 未处理 `'skipped'` 分支 | 显式处理 `mutation.status === 'skipped'`，返回 `storage_error` 并告警，不伪造已持久化记录 |
| `executeForwardApprovalDecision()` 两处 `clearApprovalForwardRetry` 调用 | 仅 `cleared.status !== 'persisted'` | 保留 `status !== 'persisted'` 警告日志；仅在 `cleared.status !== 'persisted' && cleared.status !== 'skipped'` 时填入 `ForwardApprovalResult.ledgerMutationFailure`（保持既有类型契约，不把 skipped 伪装为 storage_error） |

未改变：`outbox_persisted` ACK 边界、`clearApprovalForwardRetry` 已清理提前返回、outbox 主键去重语义、以及既有状态迁移规则。

---

## 4. 新增回归测试及覆盖场景

改动文件：`apps/brain/src/__tests__/remote-task-coordinator.test.ts`（代码提交：`4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`），使用真实 SQLite `SqliteBrainStore` 与真实 `RemoteTaskCoordinator` 状态机路径及可控并发门控（未 mock `mutateLedger` 返回值）。

| 测试用例 | 覆盖场景 | 关键断言 |
|---|---|---|
| `TC-R4-01 (REV-R3-01 Probe A)` | 建立 `a1`、`a2` 两条 `pending_delivery` alert；`a1` delivery 进入可控 await；在 await 窗口中将 `a2` 外部更新为 `handed_off`；释放 `a1`；关闭并重开 SQLite 后再次 `reconcileActiveTasks()` | `delivered === [e1]`（`a1` 恰好执行 1 次，`a2` 0 次）；释放后仅发生 1 次 `remote_approval_forward_state_v2` 写入（`a1` handoff，`a2` skipped 零写入）；`a2` 保持 `handed_off` 且 `updatedAt` 未变；日志含 `claim skipped` 与 `status=skipped`，不含 `a2` 的 `handed_off to durable outbox`；重启后零重投 |
| `TC-R4-02 (REV-R3-01)` | 与 Probe A 相同并发窗口，但 `a2` 在 await 期间被更新为 `superseded` | `delivered === [e1]`；`a2` 保持 `superseded` 且 `updatedAt` 未变；日志含 `claim skipped` 与 `status=skipped` |
| `TC-R4-03 (REV-R3-01)` | 注入 `setSystemState` 抛出 `SQLITE_FULL` 模拟 claim 持久化失败；随后恢复写入再次 `reconcileActiveTasks()`；最后关闭并重开 SQLite 再次 `reconcileActiveTasks()` | 写入失败时 `delivery` 不执行、`a1` 保持 `pending_delivery`、日志含 `claim failed` 与 `status=storage_error`；恢复后真实 claim 成功并恰好执行 1 次 delivery，状态转为 `handed_off`；重启后零重投 |

---

## 5. REV-R3-02 披露内容（`DOCUMENTED ONLY`）

已记录于 `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md`（`R3F-RR-18`）与 `R3_FOLLOWUP_REMEDIATION_R3_FINDINGS_MATRIX.md` §5：

- **触发条件与窗口**：`readSystemStateOutcome()` 先调用 `hasSystemState(key)`（`brain-store.ts:2220`），再独立调用 `getSystemState(key)`（`brain-store.ts:2212`），两者是两条独立 `SELECT`；跨进程并发删除记录时可能出现 `hasSystemState() === true` 后 `getSystemState() === null`。
- **错误分类与影响**：上层将该瞬时缺失误判为 `corrupt_ledger: null_root`，触发 fail-closed（拒绝写入/迁移、scheduler 可能暂停复探、阻止 rejected RPC 转发），并可能误导运维诊断为数据损坏。
- **状态**：`OPEN / ACCEPTED-RISK`（`DOCUMENTED ONLY`；**未修复**，不得写成 `FIXED`）。
- **未来修复方向与验证**：单次原子读取（存在性 + 原文）或单事务读快照，并配合独立并发删除交错测试验证。

---

## 6. REV-R3-03 披露内容

已记录于 `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md`（`R3F-RR-19..21`）与 `R3_FOLLOWUP_REMEDIATION_R3_FINDINGS_MATRIX.md` §5：

1. **`F-R3F-03` 与 duplicate dispatch 跳过 `emitDeltas`（`R3F-RR-19`）**：
   - 按编号显式补齐 `F-R3F-03` 原始问题与当前状态（R2 已通过 pinned + tombstone 防裁剪重发；本轮未修改 `governed-brain.ts`、`outbox.ts`、`reverse-pusher.ts` 或 Gateway/ChannelHub）。
   - `OutboxDispatcher.dispatchOnceByEventId` 仅保证本地 `outbox_messages` 按 `eventId` 单行持久化。
   - 在 `apps/brain/src/governed-brain.ts:327-343` 中，仅当 `!result.duplicate` 才调用 `emitDeltas`；若首次写入后在 `emitDeltas` 失败/崩溃导致未记录 `handed_off`，重试命中 `duplicate === true` 时会跳过 `emitDeltas`。
   - **不等于**外部副作用和业务状态已经 exactly-once；该风险仍存在，且与 `F-19` 直接相关。
2. **Git 历史路径残留（`R3F-RR-20`）**：
   - 明确区分“当前快照内容扫描”（`pnpm ci:hygiene`）与“历史 Git blob / commit history 扫描”。
   - 当前快照 hygiene 通过**不代表** Git 历史中不存在曾提交的个人绝对路径（`R2_LOG_REDACTION_MANIFEST.md` 已说明历史中保留了未脱敏 R2 原件且未改写历史）。
   - 本轮未执行全仓 Git 历史扫描，标注为 **`NOT VERIFIED`**（不得写成 `CLEAN`）。
3. **reconcile 统计口径（`R3F-RR-21`）**：
   - 明确区分候选发现集合（`pendingByApprovalId` / `activeTasks` / `mcpStale` / `externalActive`）、本地收敛计数（`reconciled` 三处递增位置）、本地过期（`expired`）与本地交接（`outbox_persisted` / `handed_off`）。
   - 明确上述计数**均不表示**外部系统已经接收或用户已可见，且在非事务跨表写入、在途重试、`emitDeltas` 跳过或 claim `skipped` 下可能与最终业务结果不同。

---

## 7. REV-R3-04 接受决定

- 行为：`POST /internal/approval-forward-alerts/:approvalId/retry` 的 Zod schema 未启用 `.strict()`，静默剥离 `operator`；`reason` 控制字符交由下游 `sanitizeRequestedReason` 清洗。
- 决定：**`ACCEPTED / NOT CHANGED`**（低优先级 API 行为差异）。
- 未修改 `.strict()`、未扩大 HTTP schema、未改变 actor 身份和授权逻辑，亦未将其描述为安全漏洞已修复（见 `R3F-RR-22`）。

---

## 8. F-19 状态

`F-19`（`outbox_persisted` ACK 边界与用户真实可见性缺口）继续保持：**`UNRESOLVED / NOT FIXED`**（见 `R3F-RR-01`）。未修改 Gateway / ChannelHub / `reverse-pusher.ts`，亦未通过拆分、合并或改写措辞将其变成已解决。

---

## 9. 文件差异白名单

相对基线 `1eb81b5bf935924b8b1edbe8e03f219c08718623`：

| 文件 | 提交 | 类别 |
|---|---|---|
| `apps/brain/src/remote-task-coordinator.ts` | Commit 1 (`4ec94cf...`) | 生产代码（唯一允许） |
| `apps/brain/src/__tests__/remote-task-coordinator.test.ts` | Commit 1 (`4ec94cf...`) | 测试（唯一允许） |
| `docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_REMEDIATION_R3_FINDINGS_MATRIX.md` | Commit 2（报告提交） | 交付文档 |
| `docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` | Commit 2（报告提交） | 交付文档 |
| `docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md` | Commit 2（报告提交） | 索引更新（原因：登记 Round 4 报告与 `FINDINGS_MATRIX`/`RESIDUAL_RISKS` 增补入口） |
| `docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_ROUND4_IMPLEMENTATION_REPORT.md` | Commit 2（报告提交） | 本报告（任务 §9 要求） |

白名单外文件：**0 个改动**。

---

## 10. 所有测试命令与结果（Agent A 自测，非独立验证）

- **执行环境**：Windows (`Microsoft Windows NT 10.0.26300.0`)，工作树 `<windows-worktree>`
- **工具版本**：Node `v22.24.0`，pnpm `11.21.0`
- **套件性质**：均为定向套件/门禁（未运行全仓 `test:unit` / `test:integration:l2` / `test:latency` / `test:platform`，亦**未**在 Linux/WSL2 上运行）

| 阶段 | 命令原文 | 开始 / 结束时间（+08:00） | EXIT | 结果（总/通/败/跳） | 套件类型 |
|---|---|---|---:|---|---|
| 首跑 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts -t "TC-R4-" --maxWorkers=1` | `22:21:09.609` → `22:21:14.022` | **1** | `56` / `2` / `1` / `53`（`TC-R4-03` 失败） | 定向 |
| 首跑 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=1` | `22:21:14.032` → `22:21:39.449` | **1** | `71` / `70` / `1` / `0`（`TC-R4-03` 失败） | 定向 |
| 首跑 | `pnpm typecheck` | `22:21:39.450` → `22:21:59.757` | **1** | 12/16 passed，4/16 failed（TS 收窄 + 测试 `updatedAt` 类型） | 门禁 |
| 首跑 | `pnpm ci:hygiene` | `22:21:59.758` → `22:22:01.996` | **0** | 1298 tracked files OK；`14` / `14` / `0` / `0` | 门禁 |
| 首跑 | `pnpm lint:arch` | `22:22:01.997` → `22:22:09.225` | **0** | `14` / `14` / `0` / `0` | 门禁 |
| 复跑 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts -t "TC-R4-" --maxWorkers=1` | `22:21:58.653` → `22:22:03.565` | **0** | `56` / `3` / `0` / `53` | 定向 |
| 复跑 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=1` | `22:22:03.577` → `22:22:28.881` | **0** | `71` / `71` / `0` / `0` | 定向 |
| **终跑** | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts -t "TC-R4-" --maxWorkers=1` | `22:22:45.258` → `22:22:50.114` | **0** | `56` / `3` / `0` / `53` | 定向 |
| **终跑** | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=1` | `22:22:50.125` → `22:23:12.943` | **0** | `71` / `71` / `0` / `0` | 定向 |
| **终跑** | `pnpm typecheck` | `22:23:12.944` → `22:23:32.293` | **0** | `16/16 targets passed` | 门禁 |
| **终跑** | `pnpm ci:hygiene` | `22:23:32.294` → `22:23:33.877` | **0** | 1298 tracked files OK；`14` / `14` / `0` / `0` | 门禁 |
| **终跑** | `pnpm lint:arch` | `22:23:33.878` → `22:23:39.101` | **0** | `14` / `14` / `0` / `0` | 门禁 |

（`coordinator-outbox-targeted-final` 4 文件明细：`remote-task-coordinator.test.ts` 56 + `http-server-approval-alerts.test.ts` 7 + `split-brain-store.test.ts` 4 + `outbox.test.ts` 4 = **71 passed**。）

**未运行的套件**：`pnpm test:unit` 全量、`pnpm test:integration:l2`、`pnpm test:latency`、`pnpm test:platform`、`apps/brain` 全量，以及全部 Linux/WSL2 验证（交由独立 WSL2 Agent 执行）。

---

## 11. 首次失败和重跑记录（原始失败日志全部保留）

1. **`TC-R4-03` 首跑失败**（`rev-r3-01-targeted.log`、`coordinator-outbox-targeted.log`）：
   - 原因：测试夹具中 `forwards` 为 `{}`（空对象），首轮 `reconcileActiveTasks()` 在 claim 写入失败后继续执行了 rejection forward 重试，导致 `MockHostPlugin` 接受了审批并将任务置为 `cancelled`，次轮恢复时 `stillRelevant` 变为 `false`，故未再触发 delivery。
   - 处置：修正夹具为真实状态机不变量（`forwards[a1.approvalId].state = 'exhausted'`），保留首跑失败日志未覆盖。
   - 结果：复跑与终跑均 `EXIT=0`（3/3 与 71/71 通过）。
2. **`typecheck` 首跑失败**（`typecheck.log`）：
   - 原因：① `apps/brain/src/remote-task-coordinator.ts:2873,2984` 将 `clearApprovalForwardRetry` 返回的 `'skipped' | LedgerMutationFailureStatus` 直接赋值给 `ForwardApprovalResult.ledgerMutationFailure`（其 `status` 仅接受 `LedgerMutationFailureStatus`）；② `apps/brain/src/__tests__/remote-task-coordinator.test.ts:4395` 访问 `readLedger` 返回类型上未声明的 `updatedAt`。
   - 处置：在 `remote-task-coordinator.ts` 两处保留非 `persisted` 警告日志并仅对非 `skipped` 写入 `ledgerMutationFailure`；在 `TC-R4-02` 通过 `brainStore.getSystemState` 读取并断言 `updatedAt`。保留首跑失败日志未覆盖。
   - 结果：终跑 `typecheck-final.log` `EXIT=0`（16/16 targets passed）。

---

## 12. 日志 SHA-256

所有原始测试日志保存在仓外 scratch 目录 `<artifact-scratch>/r4-logs/`（未入库，避免扩大白名单；原始失败日志与重跑日志全部保留）：

| 日志文件 | EXIT | SHA-256 |
|---|---:|---|
| `env.txt` | — | （环境记录，见 §10） |
| `rev-r3-01-targeted.log` | 1 | `e555da9a5cba117c8caffb9f42786fd93c818103788bcfed72fb812a4f5a83b3` |
| `coordinator-outbox-targeted.log` | 1 | `8e884830d1238a2fdf1ca5fb1e887ca563f74930fb58230bc7d507c6361753dd` |
| `typecheck.log` | 1 | `b080e07750c5441d5adb685800f50eae743dfee3980e1bcb686617b9871940a3` |
| `hygiene.log` | 0 | `5927d2c763b27961a9d0547a69675e1bdcf94525cb123d8df69c2af7c0ffdb2e` |
| `lint-arch.log` | 0 | `500091c5a1d6ee60cd681a0dcf18dca6b5ed9c6593b4c937754580d6f639c67e` |
| `rev-r3-01-targeted-rerun.log` | 0 | `d394affcf8f19f3fd1511748881e641be658f4728e9d6f999016eada8871fbdc` |
| `coordinator-outbox-targeted-rerun.log` | 0 | `9158cd9078613137f5c39aabbf0182c814bd895de3ad8f9cb09ca50977eadc4e` |
| `rev-r3-01-targeted-final.log` | 0 | `f23c4f308ba70b42a0ed362cc80f9302a27f3970ecdeaaf604398e5d79094cd1` |
| `coordinator-outbox-targeted-final.log` | 0 | `637c181016d8bf3db0ea7e1a3b3cc59167cdb5bd669a58d51974aaa91c1ce166` |
| `typecheck-final.log` | 0 | `96b39209b1254185f8fcb3a5106ea22543676739dbdcd26fb8c2d927cc75f47b` |
| `hygiene-final.log` | 0 | `218292520f6ad4b5567a69675e1bdcf94525cb123d8df69c2af7c0ffdb2e` |
| `lint-arch-final.log` | 0 | `a16592ceca1a6b3a680614b21000f65ded6491501eaf15ca7564a24bcdc3593e` |

（上表 `hygiene-final.log` 与 `lint-arch-final.log` 的 SHA-256 为终跑输出；提交 Commit 2 文档后需再运行一次 `pnpm ci:hygiene` 确认新文档无个人路径，结果将在最终回复中给出。）

---

## 13. 最终 commit SHA

- **Commit 1（代码与测试）**：`4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`（`fix(brain): distinguish skipped ledger mutations and gate alert delivery on claim (REV-R3-01)`）
- **Commit 2（审计报告与文档披露）**：**本报告所在提交**（因文档不能自包含自身 SHA，请用 `git log -1 --format=%H -- docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_ROUND4_IMPLEMENTATION_REPORT.md` 读取，并核对 `git rev-parse HEAD^` = `4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`）。最终 40 位 HEAD SHA 亦在实施 Agent 结束回复中给出。

---

## 14. 工作区状态

- 提交 Commit 2 后目标状态：`<windows-worktree>` 分支 `fix/r3-followup-remediation-r3` `git status --short` 为空（clean）；`main` 保持 `32b6ca4e1d7b7c5a49973dd5f94683c899b29eeb`。
- 本轮未执行 `merge` 或 `push`。

---

## 15. 未完成事项与风险

- **独立 WSL2 验证（Agent B）**：`NOT RUN`
- **Reviewer C 复审**：`NOT RUN`
- **`REV-R3-02`**（`R3F-RR-18`）：`hasSystemState` / `getSystemState` TOCTOU，**未修复**（`DOCUMENTED ONLY`）。
- **`REV-R3-03` / `F-R3F-03`**（`R3F-RR-19`）：duplicate dispatch 跳过 `emitDeltas`、非 exactly-once，**未修改生产路径**。
- **Git 历史路径扫描**（`R3F-RR-20`）：**`NOT VERIFIED`**（不可写成 `CLEAN`）。
- **`F-19`**（`R3F-RR-01`）：**`UNRESOLVED / NOT FIXED`**。
- **`REV-R3-04`**（`R3F-RR-22`）：**`ACCEPTED / NOT CHANGED`**。
- **既有残余风险 `R3F-RR-02..17`**：状态不变。
- **Pre-Merge Final Gate / Stage A Closure / Stage B**：均 **`NOT AUTHORIZED`**。

---

## 16. 交给独立 WSL2 Agent（Agent B）的准确验证清单

请在干净的 WSL2 Linux worktree 检出最终候选 SHA（Commit 2 HEAD，确认 `HEAD^` = `4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`、`main` = `32b6ca4e1d7b7c5a49973dd5f94683c899b29eeb`、`git status --short` 为空）后独立执行：

1. **基线与白名单核对**：
   - `git diff --name-only 1eb81b5bf935924b8b1edbe8e03f219c08718623..HEAD`（确认仅含 §9 列出的 6 个文件，零越界修改）。
   - `git diff --name-only 1eb81b5bf935924b8b1edbe8e03f219c08718623..4ec94cfa26ea64860d9ffbd729c8b4bc89cc0e5d`（确认仅含 `remote-task-coordinator.ts` 与 `remote-task-coordinator.test.ts`）。
2. **REV-R3-01 定向与 Probe A 复验**：
   - `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts -t "TC-R4-" --maxWorkers=1`
   - 如需要，独立运行 Probe A 脚本验证 `a2` 在 `a1` await 期间改为 `handed_off` / `superseded` 时 `a2` delivery 调用次数为 0 且不报告 `persisted`。
3. **协调器与 outbox 目标套件**：
   - `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=1`
4. **`apps/brain` 全量（隔离并发）与平台门禁**：
   - `pnpm exec vitest run apps/brain --maxWorkers=2`（如实记录与默认并发差异）
   - `pnpm typecheck`
   - `pnpm ci:hygiene`
   - `pnpm lint:arch`
   - `pnpm test:integration:l2`
   - `pnpm test:latency`
   - `pnpm test:platform`
5. **文档披露核对**：
   - 检查 `RESIDUAL_RISKS.md` 与 `FINDINGS_MATRIX.md` 中 `REV-R3-02`（未修）、`REV-R3-03`/`F-R3F-03`/`emitDeltas`、Git 历史路径 `NOT VERIFIED`、reconcile 统计口径、`REV-R3-04`（`ACCEPTED / NOT CHANGED`）、`F-19`（`UNRESOLVED / NOT FIXED`）。
6. **证据保留**：保留所有首次失败与复跑日志、命令原文、起止时间、EXIT_CODE 与 SHA-256；不要覆盖或删除历史证据。
