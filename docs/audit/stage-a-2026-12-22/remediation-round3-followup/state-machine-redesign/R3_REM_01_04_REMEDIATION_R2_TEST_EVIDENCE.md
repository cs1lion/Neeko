# R3-REM-01/04 — Follow-up Remediation Round 2 Test Evidence

- 日期：2026-12-23（Asia/Shanghai）
- 被测候选提交：`be1eab2232c5d49813e2825be395c3566b96b169`（Windows 与 Linux/WSL2 同一提交）
- 基线：`5e94209c42f81a50316344620a907b8255d7728a`
- 结论边界：以下全部为**实施方自测**，不冒充独立 Reviewer 结果；不宣告 REMEDIATION VERIFIED / Stage A PASS / Pre-Merge Gate PASS / merge 许可 / Stage B 授权。

## 1. 环境

| 环境 | 记录 |
|---|---|
| Windows 本地 | OS：Microsoft Windows 11 家庭版 中文版 10.0.26300 build 26300；Node `v22.23.2`；pnpm `11.21.0`；PowerShell 7.6.4；worktree `<windows-worktree>`；分支 `fix/r3-followup-remediation` @ `be1eab2`（记录文件：`logs/windows-environment.txt`） |
| Linux / WSL2 | 发行版 Ubuntu-26.04（WSL2）；kernel `Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 GNU/Linux`；Linux 原生 Node `v22.24.0`（`<linux-node-dir>/bin/node`）；pnpm `11.21.0`（Linux 原生 CLI）；worktree `<linux-worktree>`（Linux 文件系统，detached HEAD @ `be1eab2`）；依赖通过 `pnpm install --frozen-lockfile --offline` 安装，未改 lockfile（记录文件：`logs/linux-environment.txt`） |

## 2. Windows 结果

| # | 命令（在目标 worktree 执行） | Exit | 结果 | 日志 |
|---|---|---|---|---|
| W1 | `pnpm typecheck` | 0 | 16/16 targets passed（23811ms，concurrency=8） | `logs/windows-typecheck.log` |
| W2 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts --maxWorkers=2` | 0 | 2 files passed；47 tests passed（coordinator 43 + outbox 4；0 failed / 0 skipped）；15.79s | `logs/windows-targeted-coordinator-outbox.log` |
| W3 | `pnpm exec vitest run apps/brain/src/__tests__/brain-core.test.ts apps/brain/src/__tests__/brain-store-remote-tasks.test.ts apps/brain/src/__tests__/governed-brain-redlines.test.ts apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts tests/integration/pi-coding-delivery.test.ts apps/mcp-host/src/__tests__/durable-session-flow.test.ts --maxWorkers=2` | 0 | 6 files passed；66 passed \| 2 skipped (68)；27.75s | `logs/windows-related-modules.log` |
| W4 | `pnpm exec vitest run apps/brain --maxWorkers=2` | 0 | 62 files passed；384 tests passed（0 failed / 0 skipped）；77.67s | `logs/windows-apps-brain-full.log` |

W3 的 2 个 skipped 均来自 `apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts`，为 POSIX 平台用例在 Windows 显式跳过（SKIPPED，不得记为通过）：

- `rejects a symlink planted at the artifact path without following it`（Windows symlink 权限/创建不可用分支 skip）
- `rejects a POSIX FIFO planted at the artifact path without blocking`（POSIX-only，Windows skip）

## 3. Linux / WSL2 结果

在同一 Linux 文件系统 worktree（`<linux-worktree>`）@ `be1eab2` 执行与 Windows 同套命令：

| # | 命令（在 Linux worktree 执行，Linux Node 22.24.0 + pnpm 11.21.0） | Exit | 结果 | 日志 |
|---|---|---|---|---|
| L1 | `pnpm typecheck` | 0 | 16/16 targets passed（23179ms，concurrency=8） | `logs/linux-typecheck.log` |
| L2 | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts --maxWorkers=2` | 0 | 2 files passed；47 tests passed（0 failed / 0 skipped）；6.84s | `logs/linux-targeted-coordinator-outbox.log` |
| L3 | `pnpm exec vitest run apps/brain/src/__tests__/brain-core.test.ts apps/brain/src/__tests__/brain-store-remote-tasks.test.ts apps/brain/src/__tests__/governed-brain-redlines.test.ts apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts tests/integration/pi-coding-delivery.test.ts apps/mcp-host/src/__tests__/durable-session-flow.test.ts --maxWorkers=2` | 0 | 6 files passed；68 tests passed（0 failed / 0 skipped）；6.65s | `logs/linux-related-modules.log` |
| L4 | `pnpm exec vitest run apps/brain --maxWorkers=2` | 0 | 62 files passed；384 tests passed（0 failed / 0 skipped）；22.32s | `logs/linux-apps-brain-full.log` |

Linux L3 中 `pi-coding-delivery.test.ts` 20/20 通过，已实际覆盖 Windows SKIPPED 的 symlink 与 POSIX FIFO 用例（`mkfifo` 可用）。

## 4. 覆盖映射（本轮新增/增强）

`remote-task-coordinator.test.ts` 共 43 个 `it` 用例（基线 33；其中 11 个 F-R3F 标签用例，含 1 个由原 D2 lease guard 用例扩展更名，净新增 10 个）：

- R3-REM-04a 增强：205 真实 completed 历史 + 1 真实 `waiting_approval`（耗尽后 1 条 `pending_delivery` alert）；迁移+裁剪最旧 6 条后 `forwards/alerts/terminals` 三集合均为 200；被剪 `appr_hist_000` 三集合均消失；`migration.entries` provenance 保留；活跃记录保留；reconcile/重启无额外 RPC 或告警；pruning 后重复 dispatch 同 eventId 第二次 `duplicate=true` 且 outbox 仅 1 行。
- R3-REM-04b 增强：103 legacy live retry + 102 unalerted exhausted + 1 真实 waiting 耗尽（live=308）；`forwards=206`、`alerts=102` 全部 pinned 保留、无裁剪，输出 `live=308 cap=200` 与 `retaining all live entries` warning，且无 `pruned` 日志。
- F-R3F-04 waiting/pending：205 真实 `waiting_approval` + 205 `pending_delivery`；全部保留并输出 `live=410 cap=200` / `retaining all live entries` warning；reconcile/restart 不新增 RPC 且不重复投递；交付 205 条 `handed_off` 后 alert 压缩至 200，5 条被剪明细由 terminal tombstone 的 `alertEventId/alertState` 摘要保留；任务全部转 cancelled 后下一次 mutation 将 pinned 溢出历史收敛到 200，随后重启仍不重发旧告警。
- F-R3F-04 failed：205 真实 failed（200 终态历史 + 5 个 active retrying recovery）；裁剪终态历史后 5 个 `retrying` recovery forward 保留；重复 reconcile/重启不发多余 RPC、不丢状态。
- F-R3F-01：lease 丢失返回 `ledgerMutationFailure: rejected_by_lease` 且不伪造 `exhausted`；corrupt ledger + `forceExhausted` 不覆盖/无告警；SQLite 写失败返回 `storage_error` 阻止 delivery 并在恢复后可收敛。
- F-R3F-02：3 次 delivery 失败 → `delivery_failed`（attempts=3）；一次性 `console.error` 含 eventId/jobId/approvalId/attempts/lastError/人工入口；`hasPendingApprovalForwardWork()===false`；重启不自动重试；`retryApprovalForwardAlert` 重置 attempts=0、manualRetryCount=1 后成功 `handed_off` 且无重复投递。
- F-R3F-06：cancelled ack 先写任务终态，restart 清理无 RPC；首条 transition 写失败保留 forward retryable，幂等重试收敛且无假告警。
- F-R3F-07：legacy active 时 `hasPendingApprovalForwardWork()` 返回 true，setSystemState 零调用、leaseCheck 零调用；仅 reconcile 触发迁移写 v2。
- F-R3F-08：SQLite 直写非法 JSON 文本、8 种损坏 v2 shape、legacy 非对象根/坏单条均 fail-closed，不覆盖、无 RPC/告警；未知额外字段兼容；迁移写失败重试成功；并发 reconcile 只写一次 v2。
- F-R3F-05：PM-REM-01 改为 v2 真实状态断言（forward/terminal resolved，无 exhausted alert）；全测试目录 grep 已复查旧 key 引用仅余迁移 seed 与 legacy 校验/迁移用例。

## 5. 失败与复跑记录

- 实现期首次运行 F-R3F-04 failed 用例时，断言期望日志包含 `pruned 6 terminal record(s)`，实际日志为 `pruned 0 terminal record(s), 6 forward record(s)`（200 个 terminal 正好等于 cap，仅 forward 超限）。修正断言匹配实际分集合计数后复跑 `--testNamePattern=F-R3F-04`：exit 0，2 passed / 37 skipped（目标用例 2/2 通过）。
- 实现期 `pnpm typecheck` 曾两次因测试 helper `LedgerShape` 缺少新字段失败：先缺 `alertEventId/alertState`，补充后又缺 `lastError`。扩展 `LedgerShape` 类型声明后最终复跑：16/16 targets passed（Windows W1、Linux L1 均为 exit 0）。
- 最终 Windows W1–W4、Linux L1–L4 全部 exit 0，无失败、无重跑掩盖。

## 6. NOT RUN / SKIPPED / 未覆盖边界

- **NOT RUN**：独立 Reviewer 复核/最终审查；真实 Gateway/IM 端到端投递（F-19 仍 UNRESOLVED RISK）；真实掉电注入（WAL+NORMAL 已知限制）；真实进程崩溃注入测试（仅通过重启/状态重建模拟）；性能/负载测试；`apps/mcp-host` 全量（只运行了本轮相关 `pi-coding-delivery` 与 integration 文件及 `durable-session-flow`）；`apps/gateway`/`apps/client` 全量；Stage B。
- **SKIPPED（仅 Windows）**：`pi-coding-delivery.test.ts` 的 symlink（权限不可用分支）与 POSIX FIFO 两个用例；已在 Linux/WSL2 实际通过，不将 Windows SKIPPED 记为通过。
- **未修改/未验证**：`brain-store.ts`、`reverse-pusher.ts`、Gateway/ChannelHub 不变；`outbox_persisted` 之后的用户可见性不在保证范围；`R3_REM_01_04_INDEPENDENT_FINAL_REVIEW.md` 缺失（MISSING），F-R3F-09 原条目无法逐字核对。

## 7. 日志清单

全部日志位于本轮审计目录 `logs/`（相对本文件）：

- `logs/windows-environment.txt`、`logs/windows-typecheck.log`、`logs/windows-targeted-coordinator-outbox.log`、`logs/windows-related-modules.log`、`logs/windows-apps-brain-full.log`
- `logs/linux-environment.txt`、`logs/linux-typecheck.log`、`logs/linux-targeted-coordinator-outbox.log`、`logs/linux-related-modules.log`、`logs/linux-apps-brain-full.log`

未修改或删除任何历史日志。