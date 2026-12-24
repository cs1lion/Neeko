# R3 Follow-up Remediation Round 3 — Residual Risks Ledger (R3F-RR-01..22)

> **状态声明**：实施方自测残余风险台账（IMPLEMENTATION SELF-TEST ONLY）。**不是 PASS，不构成 Merge Authorization 或 Stage A Closure**。本台账只登记“本轮未修 / 按边界保留 / 测试环境观测”的事项，供独立 Reviewer C 与项目所有者决策；`ACCEPTED-RISK (self-test)` 不代表独立批准，`UNRESOLVED` 表示问题仍存在。

- 基线：`cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b`；冻结候选：`92b87e4fd94b3a87dcf310c77a62de1782c87640`
- 依据：`R3_REM_01_04_REMEDIATION_R2_INDEPENDENT_FINAL_REVIEW.md` §F（Residual Risks）、§C.3 / §G.1 明确留待后续事项，以及本轮双平台自测中的实测观察。
- 编号约定：`R3F-RR-01` 对应 F-19（Reviewer 要求保留 UNRESOLVED 的项），其余按“安全/持久化 → 状态机边界 → 基线既有 → 审计/身份 → 环境与测试”顺序编排。

## 0. 一览表

| ID | 主题 | 来源 | 状态（自测） | 本轮是否改动 |
|---|---|---|---|---|
| R3F-RR-01 | F-19：outbox ACK 边界与用户可见性缺口 | Reviewer §F.1 / §G.1 | **UNRESOLVED / NOT FIXED** | 否 |
| R3F-RR-02 | `outbox_messages` 无清理策略，线性增长 | Reviewer §F.6 / 基线 | ACCEPTED-RISK | 否 |
| R3F-RR-03 | WAL + `synchronous=NORMAL` 掉电窗口 | Reviewer §F.2 | ACCEPTED-RISK（已披露） | 否 |
| R3F-RR-04 | 跨表非事务写入 | Reviewer §F.3 | ACCEPTED-RISK（已披露） | 否 |
| R3F-RR-05 | 外部 RPC 在途重复窗口 | Reviewer §F.4 | ACCEPTED-RISK（已披露） | 否 |
| R3F-RR-06 | 协作式 lease 无 SQL fencing（TOCTOU） | Reviewer §F.5 | ACCEPTED-RISK（架构边界） | 否 |
| R3F-RR-07 | pinned 无硬上限 + 整行 JSON 重写成本 | Reviewer §F.6-1 | ACCEPTED-RISK（有意取舍） | 否（REV-R2-02 后得到缓解） |
| R3F-RR-08 | `pruneLedger` 裁 `alerts` 明细不检查 `isTerminalTask` | Reviewer §F.6-2 | ACCEPTED-RISK（当前安全） | 否 |
| R3F-RR-09 | `forwardApprovalDecision` 直调无终态前置守卫 | Reviewer §F.6-3 | ACCEPTED-RISK（纵深防御） | 否（明确未捆绑） |
| R3F-RR-10 | `approved` 转发无 durable 重试 + 误导日志 | Reviewer §F.6-4 | OPEN（基线既有，建议单独立 Issue） | 否 |
| R3F-RR-11 | `reconcileRemoteTasks` 预算超时后的在途锁 | Reviewer §F.6-5 | ACCEPTED-RISK（基线既有） | 否 |
| R3F-RR-12 | R1 独立 Reviewer 报告原件永久缺失 | Reviewer §F.6-6 / B.5 | UNRESOLVED（证据缺口） | 否（如实记录，不伪造） |
| R3F-RR-13 | RR-R3-01：非事务跨表重试时 `executionError` episode 漏记 | Reviewer §F.6 / R3 报告 | DIAGNOSED（行为未改，TC-R3-30 文档化） | 否 |
| R3F-RR-14 | RR-R3-02：共享内部 token 固定服务身份，缺逐用户归属 | R3 实现边界 | ACCEPTED-RISK（按现有鉴权体系） | 新增入口按固定身份实现 |
| R3F-RR-15 | `hasSystemState` 能力依赖 / `unknown` 保持复探 | REV-R2-03 方案边界 | DESIGNED（fail-closed） | 是（新增只读探测与四态） |
| R3F-RR-16 | Windows 下 symlink/FIFO 用例 SKIPPED（平台限制） | 双平台自测 | TEST-ENV（已披露） | 否 |
| R3F-RR-17 | 高并发默认跑法墙钟抖动/OOM + `durable-session-flow` steer 用例间歇失败 | 本轮双平台自测 | TEST-ENV（已披露，未宣称稳定通过） | 否 |
| R3F-RR-18 | **REV-R3-02**：`hasSystemState()` 与 `getSystemState()` 分离查询的 TOCTOU 风险 | Reviewer C（`1eb81b5` Probe B） | OPEN / ACCEPTED-RISK（DOCUMENTED ONLY，未修复） | 否 |
| R3F-RR-19 | **REV-R3-03 / F-R3F-03**：duplicate dispatch 跳过 `emitDeltas`，不等于外部副作用与业务状态 exactly-once | R2 报告 / Reviewer C（`1eb81b5`） | OPEN / ACCEPTED-RISK（与 F-19 相关，未修改生产路径） | 否 |
| R3F-RR-20 | **REV-R3-03-A**：Git 历史 blob / commit history 个人绝对路径残留未完成全面扫描 | Reviewer C（`1eb81b5`） | NOT VERIFIED（不可写成 CLEAN） | 否 |
| R3F-RR-21 | **REV-R3-03-B**：`reconcileActiveTasks()` 统计口径限制（不代表外部接收或用户可见 ACK） | Reviewer C（`1eb81b5`） | DOCUMENTED（口径限制披露） | 否 |
| R3F-RR-22 | **REV-R3-04**：HTTP retry schema 静默剥离 `operator`、下游清洗 `reason` 控制字符 | Reviewer C（`1eb81b5`） | ACCEPTED / NOT CHANGED（低优先级 API 行为差异） | 否 |

---

## 1. 逐项说明

### R3F-RR-01 — F-19：outbox ACK 边界与用户真实可见性之间的缺口
- **来源**：Reviewer §F.1（明确标注 **UNRESOLVED / NOT FIXED**）、§G.1“明确不作为本轮 Pre-Merge 阻断”。
- **现状**：消息写入 `outbox_messages` 并 `outbox_persisted` 后即视为“已投递成功”的语义边界未改；`apps/brain/src/reverse-pusher.ts`、Gateway / ChannelHub / 飞书适配器在本轮零 diff（`cd255dc..92b87e4` 白名单不含）。
- **影响**：外部平台最终 ACK 与本地记录之间仍可能存在用户不可见窗口。
- **本轮处理**：不修，不改 Gateway/reverse-pusher；在 Pre-Merge Final Gate 文档中必须显式列出。**状态：UNRESOLVED / NOT FIXED。**

### R3F-RR-02 — `outbox_messages` 无清理策略，长期线性增长
- **来源**：Reviewer §F / 基线既有。
- **现状**：`outbox_messages` 无 TTL / 归档 / 裁剪；本轮未触及 schema 或迁移。
- **影响**：长期运行后表体积增长，读取/回放查询变慢；对个人单实例规模非即时阻断。
- **去向**：后续运维治理（备份/清理策略）单独立项。**状态：ACCEPTED-RISK。**

### R3F-RR-03 — WAL + `synchronous=NORMAL` 掉电窗口
- **来源**：Reviewer §F.2。
- **现状**：SQLite WAL + `synchronous=NORMAL` 在进程崩溃/重启下提交可见（本轮 TC-R3-17b 用 `store.close()` + 重开模拟），但严格意义上不等价于物理断电前页缓存尚未 flush 的场景；本轮未做真实掉电注入。
- **去向**：保留已披露风险；后续若要求更强持久性再评估 `synchronous=FULL` 的性能代价。**状态：ACCEPTED-RISK（已披露）。**

### R3F-RR-04 — 跨表非事务写入
- **来源**：Reviewer §F.3（含精确事务边界澄清）。
- **现状**：ledger（`system_state`）与业务表（`remote_tasks` / `outbox_messages` / `approval_*`）写入不在同一 SQLite 事务内；本轮 REV-R2-04 只修异常逃逸与单条隔离，未改事务模型。相关可观察边界见 R3F-RR-13。
- **去向**：后续架构治理（若需要跨表原子性再评估）。**状态：ACCEPTED-RISK（已披露）。**

### R3F-RR-05 — 外部 RPC 在途重复窗口
- **来源**：Reviewer §F.4。
- **现状**：`dispatching` 状态与 `approvalForwardInFlight` 互斥能避免同进程重入，但 RPC 已发出、本地尚未落盘之间的崩溃/超时窗口仍可能产生重复尝试（依赖下游 `eventId` 幂等与业务侧去重）。
- **去向**：保留已披露风险。**状态：ACCEPTED-RISK（已披露）。**

### R3F-RR-06 — 协作式 lease 无 SQL fencing（TOCTOU）
- **来源**：Reviewer §F.5。
- **现状**：lease 是协作式的（进程间靠约定与时间戳），没有基于 SQL 条件的单调 fencing token；外部进程若绕过 lease 直接写数据库，可产生 TOCTOU 覆盖；需外部进程配合才可触发。
- **去向**：保留已披露架构边界。**状态：ACCEPTED-RISK（架构边界）。**

### R3F-RR-07 — pinned 记录无硬上限 + 整行 JSON 全量重写成本
- **来源**：Reviewer §F.6-1。
- **现状**：正确性优先策略允许 pinned 项超过 200（不删正确性状态）；`mutateLedger` 每次对整个 ledger 做深拷贝、`JSON.stringify` 并整行覆盖写 SQLite；`pruneLedger` 超 200 时对候选调 `getRemoteTask` 产生多次查询。
- **影响**：`delivery_failed` 因缺人工闭环而长期堆积是主要放大器；REV-R2-02 提供的发现 + 鉴权重试入口、REV-R2-05 清理陈旧 `lastError` 后得到有效控制；对个人/单实例几十个活跃任务的预期规模不构成瓶颈。
- **去向**：若未来规模扩大，再评估分片/归档。**状态：ACCEPTED-RISK（有意取舍）。**

### R3F-RR-08 — `pruneLedger` 步骤①裁 `alerts` 明细不检查 `isTerminalTask`
- **来源**：Reviewer §F.6-2。
- **现状**：`pruneLedger` 裁 `alerts` 只检查 `TERMINAL_ALERT_STATES` 与 tombstone 匹配，与步骤②③要求 `isTerminalTask` 不对称；任务仍 `waiting_approval` 且 `alerts` 超 200 时，已完成 `handed_off` 明细可能被提前裁掉。
- **安全性**：`forwards` 仍为 `exhausted`（reconcile 跳过 RPC）、tombstone `alertState=handed_off` 阻止重建 alert，重启/重复 reconcile 不会重发 RPC 或重投 outbox（Reviewer P07 实测 `prunedAlertNotRecreated: true`）；**当前安全**。维护者需知道 `alerts` 只是活动/近期投递视图，历史终态摘要在 `terminals`（及 `migration.entries`）。
- **去向**：本轮不改条件，后续可在注释/文档补充。**状态：ACCEPTED-RISK（当前安全）。**

### R3F-RR-09 — 直接调用 `coordinator.forwardApprovalDecision` 无终态前置守卫
- **来源**：Reviewer §F.6-3、§G.1“明确不作为本轮 Pre-Merge 阻断”；`IMPLEMENTATION_REPORT.md` §7 差异说明。
- **现状**：`executeForwardApprovalDecision` 不检查本地 task 是否已 `completed/cancelled/failed`、也不检查 approval 是否仍待处理；生产全仓只有 `GovernedBrain` 两处调用且各自前置了原子 CAS（`rejectApprovalIfPending` / `claimApprovalForExecution`），正常用户入口无法触发重复 RPC。**本轮明确未加守卫**（避免捆绑范围）。
- **去向**：后续迭代为 `executeForwardApprovalDecision` 补非 `waiting_approval` 快速拒绝守卫。**状态：ACCEPTED-RISK（纵深防御）。**

### R3F-RR-10 — `approved` 转发 RPC 失败无 durable 重试 + 误导日志
- **来源**：Reviewer §F.6-4（逐字核实基线 `5e94209` 既有，非 R2 引入）、§G.1。
- **现状**：`decision === 'approved'` 的 transport 失败 / `!ack.accepted` 分支只打 warn 称 `will retry via reconcileActiveTasks`，但 `reconcileActiveTasks` 的 `activeTasks` forward 扫描只找 `approval.status === 'rejected'`——实际不会重发 `approved` RPC；上游 `GovernedBrain` 将本地 approval 终结为 `failed`，本地 `RemoteTask` 仍是 `waiting_approval` 直至 TTL sweep；`approved` 分支 `transitionRemoteTaskStatus` 未像 rejected 分支包 `try/catch`。
- **去向**：按 `AGENTS.md` 单任务单目标，不在本轮捆绑；Pre-Merge 后单独立 Issue 修正重试/回滚语义或至少修正误导日志。**状态：OPEN（基线既有）。**

### R3F-RR-11 — `GovernedBrain.reconcileRemoteTasks` 预算超时后的在途锁
- **来源**：Reviewer §F.6-5。
- **现状**：`remoteReconcileInFlight` 为 true 时后续 tick 直接 return；`Promise.race` 超时后 `finally` 故意保持该标志为 true 直到真正的 `work` settle，以防双 sweep 并发。若 `work` 内某外部调用永久挂起（无超时的 MCP HTTP 或 delivery port），后续所有 reconcile tick 会空转，只剩超时 warn。
- **去向**：基线既有设计权衡，本轮未改；作为运行期监控要点披露。**状态：ACCEPTED-RISK（基线既有）。**

### R3F-RR-12 — R1 独立 Reviewer 报告原件永久缺失
- **来源**：Reviewer §F.6-6 / §B.5。
- **现状**：`R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md`（R1 原 Reviewer 报告）未找回；F-R3F-09 只能基于一手交接记录、现存 4 份 R1 文档与 R2 Plan 旁证审查。**不伪造原件、不补写**；已在 `IMPLEMENTATION_REPORT.md` §5 与交付文档中如实记录（证据缺口、检索范围、替代审计链）。
- **去向**：保留证据缺口标注。**状态：UNRESOLVED（证据缺口）。**

### R3F-RR-13 — RR-R3-01：非事务跨表重试时 `executionError` episode 漏记
- **来源**：R3 前期报告 RR-R3-01；本轮 `TC-R3-30 (RR-R3-01 diagnostic)` 文档化（`remote-task-coordinator.test.ts`）。
- **现状**：跨表非事务重试路径下，`executionError` episode 在特定分支漏记；`eventId` 幂等仍然成立；**本轮未改行为**，仅用诊断测试固化观察，防止未来无声漂移。
- **去向**：随 R3F-RR-04 的事务模型治理一并评估。**状态：DIAGNOSED（行为未改）。**

### R3F-RR-14 — RR-R3-02：共享内部 token 固定服务身份，缺逐用户归属
- **来源**：本轮 REV-R2-02 实现选择（代码注释标注 `RR-R3-02`）。
- **现状**：`POST /internal/approval-forward-alerts/:approvalId/retry` 复用既有内部 token（`x-neeko-internal-token`），服务端绑定固定身份 `{ actorId: 'internal_service_token', authSource: 'x-neeko-internal-token' }`，忽略请求体 `operator`（防伪造）；能审计到“经内部 token 发起”，但无法区分具体操作者是谁。
- **理由**：不新建用户级鉴权体系（避免扩大修复面）；现有部署模型下内部 token 仅运维/自动化持有。
- **去向**：若 Pre-Merge 后需要逐用户审计，再接入主鉴权体系。**状态：ACCEPTED-RISK（按现有鉴权体系）。**

### R3F-RR-15 — `hasSystemState` 能力依赖 / `unknown` 时保持复探
- **来源**：REV-R2-03 方案（`brain-store.ts` / `split-brain-store.ts` 只读新增）。
- **现状**：`BrainStoreLike.hasSystemState?` 为可选方法；旧自定义 store 未实现、抛错或返回非布尔 → 归类 `unknown`；`hasPendingApprovalForwardWork()` 对 `unknown` 返回 `true`（fail-closed，scheduler 保持复探并节流 error 日志），对 `corrupt` 返回 `false`（防空转）；`SplitBrainStore` 的 memory 路由显式 throw → `unknown`。
- **影响**：若某部署永远缺少 `hasSystemState` 且 key 确实缺失，scheduler 会持续复探（有节流日志，非无限写入）；正常生产 `SqliteBrainStore` 提供实现，不存在此情况。
- **去向**：保留；若未来有 `memory` 路由承载该 key 的部署，需要补实现。**状态：DESIGNED（fail-closed）。**

### R3F-RR-16 — Windows 下 symlink / FIFO 用例 SKIPPED
- **来源**：本轮双平台自测（W9）。
- **现状**：`apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts` 两条 POSIX 能力用例在 Windows 上 `ctx.skip()`（无 symlink 创建特权 / 非 POSIX 平台）；Windows `related` 记 `66 passed | 2 skipped (68)`，**2 条不计入 PASS**；Linux `--reporter=verbose --maxWorkers=1` 实测 20/20（真实 symlink 5ms、POSIX FIFO 8ms）。
- **去向**：平台固有差异，已披露（与 Reviewer §E.5 一致）。**状态：TEST-ENV。**

### R3F-RR-17 — 高并发默认跑法墙钟抖动 / OOM，以及 `durable-session-flow` steer 用例间歇失败
- **来源**：本轮双平台自测的 4 份 `EXIT=1` 首次日志 + 隔离复跑观察。
- **现状（如实记录，不宣称稳定通过）**：
  1. **Windows**：`pnpm test:unit` 默认并发（`windows-test-unit.log`）出现 worker V8 堆 OOM（`FATAL ERROR: Reached heap limit Allocation failed`，`Scavenge 4057.7 (4134.7) -> 4054.5 (4152.9) MB`、`ERR_IPC_CHANNEL_CLOSED`），同轮伴随 `apps/model-gateway/src/__tests__/model-gateway.test.ts` 4 条 `fetch failed`、`tests/integration/feishu-fc-handler.test.ts` 用例 9 `expected [] to have a length of 1 but got +0`。隔离重跑 `--maxWorkers=1`：model-gateway + feishu-fc 两轮均 `35 passed (35)`（exit 0）。三文件均不在 R3 diff 内。
  2. **Linux/WSL2**：`apps/brain` 默认并发（`linux-apps-brain-full-default.log`）因 `apps/brain/src/__tests__/memreal-bench-eval.test.ts:87` p50 墙钟 `1.5059ms` 略超 `1.5ms` 阈值失败（`--maxWorkers=2` 的 `linux-apps-brain-full-mw2.log` 402/402 通过，`test:latency` `--maxWorkers=1` 通过）；CI 设计上已用 `test:unit` 排除 + `test:latency` 隔离规避。
  3. **`apps/mcp-host/src/__tests__/durable-session-flow.test.ts`**：`delivers mid-flight steer via POST /sessions/:id/send`（`:330:28` `expect(ack.accepted).toBe(true)`）在默认并发首次 related / `test:unit` 失败，且在 **`--maxWorkers=1` 隔离复跑中也不稳定**——上一轮记录 1 次 `23 passed (23)`；本轮 8 次复跑：**5 次 23/23 通过、3 次 22/23 失败（同一用例同一断言）**。该文件不在 R3 diff 内，属时间敏感竞态；首次日志（`linux-related.log`、`linux-test-unit.log`）原样保留，不用隔离结果替换。
- **去向**：测试基础设施/并发治理独立跟进（如为 steer 用例加确定性同步点、为 OOM 设置合理堆上限或 worker 上限）；不阻断 R3 代码结论，但 Reviewer C 复核时应知悉 `test:unit` 在 16 核机器上可能因上述原因非零退出。**状态：TEST-ENV（已披露）。**

### R3F-RR-18 — REV-R3-02：`hasSystemState()` 与 `getSystemState()` 分离查询的 TOCTOU 风险
- **风险编号**：`REV-R3-02`（Reviewer C Probe B 实证）。
- **触发条件**：`apps/brain/src/remote-task-coordinator.ts` 的 `readSystemStateOutcome()` 先调用 `brainStore.hasSystemState(key)`（`apps/brain/src/brain-store.ts:2220` 执行 `SELECT 1 AS ok FROM system_state WHERE key = ?`），再独立调用 `brainStore.getSystemState(key)`（`brain-store.ts:2212` 执行 `SELECT value_json FROM system_state WHERE key = ?`）。两个操作是两条独立 SQLite `SELECT`，不在同一快照事务内。
- **并发删除窗口**：跨进程（或绕过协作式 lease 的其他写者）在两条 `SELECT` 之间删除该 `system_state` 行时，`hasSystemState()` 返回 `true`（存在），紧随其后的 `getSystemState()` 返回 `null`。
- **错误分类**：`readSystemStateOutcome()` 将 `raw === null` 判为 `{ kind: 'corrupt', errorCategory: 'ledger_corrupt', error: 'ledger_corrupt: null_root' }`，把“并发删除导致的瞬时缺失”误分类为“JSON `null` 根损坏”。
- **对状态机、恢复和诊断的影响**：
  - 误报 `corrupt_ledger: null_root` 会触发 fail-closed 分支：`loadLedgerOutcome()` 拒绝写入/迁移，`inspectPendingApprovalForwardWork()` 返回 `corrupt`，`hasPendingApprovalForwardWork()` 返回 `false`（scheduler 可能暂停自动复探直到外部重新唤醒），rejected RPC 前置预检会阻止转发；
  - 诊断日志可能误导运维排查为数据损坏，而非并发删除竞态。
- **当前状态**：**未修复（DOCUMENTED ONLY）**；本轮严格限制在 Round 4 白名单内，不修改 `brain-store.ts` / `split-brain-store.ts`，也不引入新的跨进程事务设计。
- **未来可能的修复方向**：提供单次读取返回“存在性 + 原文”的原子方法（如 `readSystemStateEntry(key)` 区分 `missing` vs `{ present: true, valueJson }`），或用单事务读快照保证存在性与值读取的原子性。
- **验证要求**：修复时必须补独立并发/交错测试验证（在两次读之间删除行时不得分类为 `corrupt_ledger: null_root`）。
- **状态：OPEN / ACCEPTED-RISK（DOCUMENTED ONLY；未修复）。**

### R3F-RR-19 — REV-R3-03 / F-R3F-03：duplicate dispatch 跳过 `emitDeltas` 与非 exactly-once 风险
- **编号与来源**：`F-R3F-03`（R2 审计矩阵已列为 `PRESERVED / RISK DISCLOSED`），Reviewer C 在 `1eb81b5` 独立审查中指出 R3 Round 3 交付文档未按编号 `F-R3F-03` 提及，且未显式披露 duplicate dispatch 跳过 `emitDeltas` 的风险。
- **原始问题与当前处理状态**：原始问题涵盖 200 上限裁剪可能重引入重复审批/告警、以及 `outbox_persisted` ACK 边界与用户可见性缺口。R2 已通过 pinned + tombstone 摘要保留防重复；本轮 Round 4 **未修改**该生产路径（`governed-brain.ts`、`outbox.ts`、`reverse-pusher.ts`、Gateway/ChannelHub 均零 diff）。
- **outbox 主键去重能保证什么**：`OutboxDispatcher.dispatchOnceByEventId` 按 `eventId` 去重，对重复调用返回 `{ duplicate: true }` 并确保本地 `outbox_messages` 表仅保留 1 行记录。
- **duplicate dispatch 跳过 `emitDeltas` 的窗口**：在 `apps/brain/src/governed-brain.ts:327-343` 中，仅当 `!result.duplicate` 时才执行 `await this.emitDeltas([{ kind: 'outbox.message', ... }])`。如果首次调用成功写入了 `outbox_messages`，但随后在 `emitDeltas` 抛错、进程崩溃或超时，导致协调器未完成 `handed_off` 落盘，后续重试命中 `result.duplicate === true` 时**会跳过 `emitDeltas`**。
- **语义边界（非 exactly-once）**：上述去重仅保证本地 `outbox_messages` 单行持久化，**不等于外部副作用和业务状态已经 exactly-once**，也不保证实时推送通道重放、Gateway 已送达或用户已可见。
- **与 `F-19` 的关系**：直接关联 `R3F-RR-01`（`F-19`：outbox ACK 边界与用户真实可见性缺口）；`F-19` 继续保持 **UNRESOLVED / NOT FIXED**。
- **状态：OPEN / ACCEPTED-RISK（风险仍存在，本轮未修改生产路径）。**

### R3F-RR-20 — REV-R3-03-A：Git 历史个人绝对路径残留（`NOT VERIFIED`）
- **区分两项检查**：
  1. **当前快照内容扫描**：对当前工作树/提交快照内跟踪文件执行的卫生门禁（`node scripts/ci/check-hygiene.mjs` / `pnpm ci:hygiene`），仅检查当前快照内容。
  2. **历史 Git blob / commit history 扫描**：对仓库历史所有 commit、tree、blob（包括曾提交但在后续提交中脱敏的 R2 原件，例如 `ce0cbf0` 之前的 `docs/` 日志与报告）的完整扫描。
- **当前状态**：`R2_LOG_REDACTION_MANIFEST.md` 已披露 git 历史保留未脱敏 R2 原件且未改写历史；本轮 **未执行**全仓 Git 历史 blob / commit history 路径残留扫描，因此该项为 **NOT VERIFIED**，**不得写成 CLEAN**。
- **影响**：当前快照 Hygiene `EXIT=0` 不能证明仓库历史对象中无个人绝对路径残留。
- **状态：NOT VERIFIED（未验证；未改写 Git 历史）。**

### R3F-RR-21 — REV-R3-03-B：`reconcileActiveTasks()` 统计口径与语义限制
- **说明**：`reconcileActiveTasks()` 返回 `{ expired, reconciled }`，相关路径还会输出 `outbox_persisted`、delivery handoff 或日志计数。各项口径及限制如下：
  - **`pendingByApprovalId` / `activeTasks` / `mcpStale` / `externalActive`**：属于本轮**发现/筛选**出的候选集合，不代表已执行、已持久化或已派发。
  - **`reconciled`**：仅在以下三处递增（`remote-task-coordinator.ts`）：① 拒绝审批转发 RPC 返回 `forwarded && task`（本地完成转发调用与状态处理）；② 外部异步 driver 状态变化且本地 `transitionRemoteTaskStatus` 应用成功；③ MCP host `tasks.status` 状态变化并调用 `handleTaskEvent` 返回后。该值**不代表**外部 IM/Gateway 已接收，也不代表用户已看见。
  - **`expired`**：仅代表本地 SQLite `expireStaleRemoteTasks()` 将超时行标记为过期，不证明远端任务已停止。
  - **`outbox_persisted` / delivery handoff (`handed_off`)**：仅代表本地 `outbox_messages` 已持久化（`ackBoundary: 'outbox_persisted'`）及本地 ledger 已记录交接；**不代表** `emitDeltas` 成功、Gateway/ChannelHub/Feishu 已接收或用户已可见。
  - **跨步骤/重试偏差**：因存在非事务跨表写入（`R3F-RR-04`）、在途重复尝试（`R3F-RR-05`）、`emitDeltas` 跳过（`R3F-RR-19`）及状态机中途失败/跳过（如 `status=skipped`），`reconciled` 与各类日志计数可能与最终外部/业务结果不一致。
- **禁止误述**：严禁将 `outbox_persisted`、delivery handoff 或 `reconciled` 计数描述为“用户可见 ACK”。
- **状态：DOCUMENTED（语义边界披露）。**

### R3F-RR-22 — REV-R3-04：HTTP retry schema 静默剥离 `operator`、控制字符交由下游清洗
- **来源**：Reviewer C 对 `1eb81b5` 的审查意见。
- **行为描述**：`POST /internal/approval-forward-alerts/:approvalId/retry` 的 Zod schema 未启用 `.strict()`，请求体携带 `operator` 字段时被静默剥离（实际审计身份固定为 `internal_service_token`，见 `R3F-RR-14`）；`reason` 中的控制字符在协调器下游 `sanitizeRequestedReason` 清洗，而不是在 HTTP 层直接 400 拒绝。
- **处理决定**：项目本轮将其接受为低优先级 API 行为差异，记为 **ACCEPTED / NOT CHANGED**；未修改 `.strict()`、未扩大 HTTP schema、未改变 actor 身份与授权逻辑。
- **说明**：不得将本项描述为“安全漏洞已修复”。
- **状态：ACCEPTED / NOT CHANGED。**

---

## 2. 残余风险与交付物交叉引用

- F-19 的 UNRESOLVED 声明同时出现在 `FINDINGS_MATRIX.md` §4、`REVIEWER_HANDOFF.md` §5。
- RR-R3-01 / RR-R3-02 同时出现在 `IMPLEMENTATION_REPORT.md` §6/§4、`FINDINGS_MATRIX.md` §1/§4。
- 本台账不含任何“已修复/已关闭”的宣称；所有 `ACCEPTED-RISK` 项是否接受由独立 Reviewer C 与项目所有者决定。