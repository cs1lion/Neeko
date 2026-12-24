# R3-REM-01/04 — Follow-up Remediation Round 2 Failure Matrix

- 日期：2026-12-23（Asia/Shanghai）
- 基线：`5e94209c42f81a50316344620a907b8255d7728a`
- 被测候选提交：`be1eab2232c5d49813e2825be395c3566b96b169`
- 状态口径：`FIXED (self-test)` 仅表示实现方修复+双平台自测通过；`PRESERVED / RISK` 表示按边界不改；`PARTIAL / DISCLOSED` 表示已知缺口。所有条目均**等待独立 Reviewer**，不表示已关闭。

## 1. F-R3F 处置矩阵

| ID | 问题场景 | 处置 | 回归证据 | 本轮状态 |
|---|---|---|---|---|
| F-R3F-01 | ledger mutation 失败被吞，forward 伪造 `attempts:0/pending/exhausted:false`；recover/reconcile 在写失败后继续投递或发 RPC | 结构化 `LedgerMutationResult` 四态；失败不伪造；`execute` 返回 `ledgerMutationFailure` + `ledger_mutation_failed:<status>` 且不输出 `exhausted`；recover 在 mutation 失败时停止 dependent action；reconcile ledger 不可用时不发 RPC | lease 丢失、corrupt ledger + forceExhausted、SQLite 写失败阻止 delivery + 恢复；3 用例 | FIXED (self-test) |
| F-R3F-02 | `delivery_failed` 后无人工恢复出口，失败日志分散 | 明确人工终态；3 次失败写回成功后仅一次 `console.error`（含 eventId/jobId/approvalId/attempts/lastError + 人工入口）；scheduler/`hasPendingApprovalForwardWork` 不唤醒；新增 `retryApprovalForwardAlert(approvalId)` 仅对 `delivery_failed` 重置 `pending_delivery`、attempts=0、`manualRetryCount+1` 并同步 tombstone；重复调用 no-op | 3 次失败、单条日志、restart/reconcile 不自动重试、人工 reset 后 `handed_off`、重复调用无重复投递；1 用例 | FIXED (self-test) |
| F-R3F-03 | 200 上限直接删除 forwards 可能重引入重复审批/告警；ACK 与用户可见性边界 | 不删 pinned；仅压缩已写入 tombstone 摘要的终态历史；保持 `outbox_persisted` 唯一 ACK 边界；未改 reverse-pusher/Gateway/ChannelHub；duplicate dispatch 不保证 `emitDeltas` 重放 | 205 waiting/pending + 205 failed + 205 历史完成用例；重复 eventId dispatch 第二次 duplicate 且 outbox 仅 1 行 | PRESERVED / RISK DISCLOSED（F-19 UNRESOLVED） |
| F-R3F-04 | pruning 丢活跃/等待审批/恢复状态或 tombstone 摘要不足，导致重复 RPC/重复审批 | 三集合分别 cap 200；active forward、waiting_approval 对应记录、pending_delivery/dispatching/delivery_failed alert、failed active recovery、legacy provenance 全部 pinned；超限全保留并 warn；`syncTerminalAlertSummary` 贯穿；`ensureExhaustedAlert` 不重建已终态摘要 alert；waiting 扫描查 tombstone 防重复 RPC | 205 real completed（三集合 200、provenance、无新 RPC/告警、outbox 去重）；205 waiting+205 pending（全保留、warn、交付后 alert 200、handed_off 摘要保留 5 条、终态后收敛 200）；205 failed（200 历史剪、5 active retry 保留）；R3-REM-04a/b 增强 | FIXED (self-test) |
| F-R3F-05 | PM-REM-01 用旧 key 恒 undefined 假绿掩护 v2 状态 | 删除旧 key 恒假断言，改为 v2 ledger 真实断言（forward/terminal `resolved`、无 exhausted alert）；保留未接受告警一次、cancelled projection 一次等行为断言；全测试 grep 无其他假绿 | 更新 PM-REM-01；全量 coordinator 43 用例 + 测试目录 grep 记录 | FIXED (self-test) |
| F-R3F-06 | `accepted:false + cancelled` 先清 ledger 后写任务终态；写失败/崩溃窗口 | 先 `transitionRemoteTaskStatus(cancelled)`；transition 写失败保留 forward 返回 `approval_forward_cancel_transition_failed`；仅任务终态或缺失后清 ledger；clear 失败返回 mutation failure 供重试；reconcile 先看终态清理后再看 backoff | 第二条 ledger 写失败后 restart 无 RPC 清理；第一条任务 transition 写失败后幂等 retry 收敛、重复 cancelled ack 无额外 RPC | FIXED (self-test) |
| F-R3F-07 | `hasPendingApprovalForwardWork()` 触发迁移/写/leaseCheck，scheduler 查询有副作用 | 改为纯只读：读已有 v2 并校验；v2 缺失时只读 legacy 判断；不迁移、不写、不 leaseCheck；由 reconcile 执行迁移；`delivery_failed` 不唤醒 | legacy active 返回 true、`leaseCheck` 未调用（含抛错场景）、setSystemState 零调用、v2 仍缺失；随后 reconcile 迁移 | FIXED (self-test) |
| F-R3F-08 | ledger 损坏/非法 shape 未 fail-closed，可能覆盖或回退旧 key；legacy 坏数据迁移污染 | v2 严格校验根/version/三集合/逐条字段类型、枚举、非负有限数、key 与 id 一致、migration 结构；未知字段忽略；非法 fail-closed 不覆盖、不 RPC/告警；legacy 非对象根/坏条目整批 fail-closed；迁移失败保留 legacy 可重试，成功只写一次 | 非法 JSON + 8 种 shape 损坏 + 未知字段；legacy 坏根/坏条目/未知字段/迁移写失败重试/并发 reconcile 仅写一次；2 用例 | FIXED (self-test) |
| F-R3F-09 | 允许文件内卫生项（未使用参数、注释缩进、多余 cast） | 移除 `recoverApprovalForwardAlerts` 未使用 `notify` 参数并更新调用；修正 `reconcileActiveTasks` 顶部注释缩进；冗余 `result as ApprovalForwardRecord \| null` 在当前实现不存在（grep 无匹配） | typecheck 16/16；全量测试；grep 记录 | PARTIAL / DISCLOSED：原 `R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` **MISSING**，其余原条目无法逐字核对 |

## 2. R3-REM 回归矩阵

| 项 | 历史修复关注点 | 本轮核对 | 状态 |
|---|---|---|---|
| R3-REM-01 | durable alert/forward state machine、`outbox_persisted` ACK、恢复幂等 | F-01/02/04/08 强化；双平台 coordinator+outbox 47/47；F-19 边界保留 | SELF-TEST PASS / F-19 RISK / 待独立复核 |
| R3-REM-02 | `coding-artifacts` 平台边界、ELOOP/ino/guarded open/symlink/FIFO | 未改该文件；`pi-coding-delivery.test.ts` Linux 20/20（真实 symlink/FIFO 通过），Windows 18 passed + 2 skipped | SELF-TEST PASS（Linux 覆盖） / 待独立复核 |
| R3-REM-03 | `pi-coding-delivery` 有界读取/fail-closed/cleanup | 未改该文件；相关模块 Windows 66 passed\|2 skipped、Linux 68 passed；apps/brain 双平台 384 passed | SELF-TEST PASS（Linux 覆盖） / 待独立复核 |
| R3-REM-04 | pruning 不丢活跃/等待审批/恢复状态、不重入队重复 RPC | F-04 新增 pinned/tombstone 与大容量用例；R3-REM-04a/b 增强；重复 dispatch/restart 验证 | SELF-TEST PASS / 待独立复核 |
| R3-REM-05 | per-job mutex、accepted:false 告警一次、delayed rejection cancelled projection 保持 | 行为断言保留；F-05 假绿移除；lease guard 用例更名扩展未削弱 | SELF-TEST PASS / 待独立复核 |

## 3. 残余风险与未验证项

| ID | 说明 | 影响 | 处置 |
|---|---|---|---|
| F-19（保留） | `outbox_persisted` ACK 不保证 Gateway/用户可见；duplicate dispatch 不重放 `emitDeltas` | 用户侧可能不可见/重复不可重放 | 明确保留 UNRESOLVED RISK；未改 Gateway/ChannelHub/reverse-pusher；交独立 Reviewer 裁定 |
| WAL + NORMAL | SQLite 崩溃一致性不覆盖真实掉电丢失窗口 | 掉电场景未证明 | 保留基线约束与文档说明，不做新承诺 |
| 跨表非事务 | 任务终态与 ledger 清理分两步，靠幂等顺序收敛而非跨表原子事务 | 进程间竞态依赖单 Brain lease | F-06 崩溃/重试用例覆盖；披露残余 |
| 外部 RPC in-flight | 崩溃在 `tasks.approve` 已发出未写回窗口可能重复调用一次 | host 侧重复审批风险受重试上限限制 | 本轮不改协议/跨服务幂等；披露 |
| 独立审查缺失 | `R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` MISSING；F-09 原条目无法逐字核对 | F-09 完整性受限 | 只处理允许文件内可见卫生项并披露 MISSING，等待独立 Reviewer 补核 |
| Windows 平台限制 | `pi-coding-delivery.test.ts` symlink（权限）/POSIX FIFO 2 用例 SKIPPED | Windows 未执行这 2 条 | 不计为通过；Linux/WSL2 实际通过，文档分平台记录 |

## 4. 矩阵变化说明

- 原 D2 lease guard 用例未删除覆盖：在 `393c1b8` 中就地扩展并更名为 `F-R3F-01: lease loss reports rejected_by_lease and never fabricates pending/exhausted state`，保留并强化原 lease false 时拒绝写入断言，同时断言结构化失败、无伪造 `exhausted`、reconcile 不 RPC/不发告警。
- coordinator 用例数：基线 33 → 候选 `be1eab2` 43（净增 10）；F-R3F 标签 11 个（含上述更名用例）。outbox 4 个；双平台 targeted 共 47 passed。
- 没有将任何 Windows skipped 条目标为 PASS；没有删除或降级任何历史失败条目。