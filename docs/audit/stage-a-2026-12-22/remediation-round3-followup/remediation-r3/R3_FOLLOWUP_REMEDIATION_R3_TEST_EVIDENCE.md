# R3 Follow-up Remediation Round 3 — Test Evidence (双平台自测，24 份日志)

> **状态声明**：实施方自测证据（IMPLEMENTATION SELF-TEST ONLY）。**不是 PASS，不构成 Merge Authorization，不构成 Stage A Closure**。所有命令均实测于同一冻结候选 `92b87e4fd94b3a87dcf310c77a62de1782c87640`；本文件如实记录 4 份首次 `EXIT_CODE=1` 日志（原样保留，不删除、不替换）与隔离复跑观察，并明确列出 NOT RUN / SKIPPED。最终复核由独立 Reviewer C 执行。

- 候选 SHA：`92b87e4fd94b3a87dcf310c77a62de1782c87640`（分支 `fix/r3-followup-remediation-r3`）
- 日志目录：`docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/logs/`（共 24 个文件，已统一脱敏；逐文件哈希见 `R3_FOLLOWUP_REMEDIATION_R3_LOG_REDACTION_MANIFEST.md`）
- 采集日期：2026-12-23（UTC+8）

## 1. 环境与 SHA 绑定

| 平台 | 环境（来自 `*-environment.txt`） | 工作树占位符 | 核对项 |
|---|---|---|---|
| Windows 11 | `Windows_NT 10.0.26300 x64 cpus=16`，Node `v22.24.0`，pnpm `11.21.0` | `<windows-worktree>` | `commit=92b87e4…`，`branch=fix/r3-followup-remediation-r3`，`status_porcelain_count=0`，`date=2026-12-23T12:55:17.905Z` |
| Linux / WSL2 | `Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 GNU/Linux cpus=16`，Node `v22.24.0`，pnpm `11.21.0` | `<linux-worktree>` | `commit=92b87e4…`，`branch=fix/r3-followup-remediation-r3`，`status_porcelain_count=0`，`date=2026-12-23T13:07:20.447Z` |

- 22 份 `.log` 均内嵌 `COMMAND` / `WORKTREE` / `COMMIT_BEFORE: 92b87e4…` / `OS` / `NODE` / `PNPM` / `START` 头部，以及 `EXIT_CODE=<n>` / `COMMIT_AFTER: 92b87e4…` / `STATUS_PORCELAIN_COUNT: 0` / `END` 尾部（逐文件核对，无一例外）；2 份 `*-environment.txt` 提供 commit/branch/os/status 记录（无 `COMMAND`/`EXIT_CODE` 字段）。
- 所有运行前后 `git status --porcelain` 计数为 0（`STATUS_PORCELAIN_COUNT: 0`），`COMMIT_BEFORE` = `COMMIT_AFTER` = `92b87e4…`。

## 2. Windows 11 —— 11 份日志

| # | 日志文件 | 命令 | EXIT | 日志内结果 |
|---:|---|---|---:|---|
| W1 | `windows-environment.txt` | —（环境记录） | — | `commit=92b87e4…`，`os=Windows_NT 10.0.26300 x64 cpus=16`，`status_porcelain_count=0` |
| W2 | `windows-typecheck.log` | `pnpm typecheck` | 0 | `16/16 targets passed in 28237ms (concurrency=8)` |
| W3 | `windows-lint-arch.log` | `pnpm lint:arch` | 0 | `1 passed (1)` files、`14 passed (14)` tests、6.87s |
| W4 | `windows-hygiene.log` | `pnpm ci:hygiene` | 0 | `check-hygiene.mjs` 通过；`node --test scripts/ci/check-hygiene.test.mjs`：tests 14 / pass 14 / fail 0（263.6249ms） |
| W5 | `windows-l2.log` | `pnpm test:integration:l2` | 0 | `1 passed (1)`（`verification-runner-l2.test.ts`；Duration 104.46s） |
| W6 | `windows-latency.log` | `pnpm test:latency` | 0 | `2 passed (2)` files、`4 passed (4)` tests（4.38s，`--maxWorkers=1`） |
| W7 | `windows-platform.log` | `pnpm test:platform` | 0 | `1 passed (1)`、`5 passed (5)`（12.15s，`--maxWorkers=1`） |
| W8 | `windows-targeted.log` | `pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=2` | 0 | `4 passed (4)` files、`68 passed (68)` tests（32.11s；53+4+7+4） |
| W9 | `windows-related.log` | `pnpm exec vitest run apps/brain/src/__tests__/brain-core.test.ts apps/brain/src/__tests__/brain-store-remote-tasks.test.ts apps/brain/src/__tests__/governed-brain-redlines.test.ts apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts tests/integration/pi-coding-delivery.test.ts apps/mcp-host/src/__tests__/durable-session-flow.test.ts --maxWorkers=2` | 0 | `6 passed (6)` files、`66 passed \| 2 skipped (68)`（27.93s；2 skipped 为 `pi-coding-delivery.test.ts` 的 Windows 条件 symlink/FIFO 用例，见 §6） |
| W10 | `windows-apps-brain-full.log` | `pnpm exec vitest run apps/brain --maxWorkers=2` | 0 | `63 passed (63)` files、`402 passed (402)` tests（62.25s） |
| W11 | `windows-test-unit.log` | `pnpm test:unit`（默认并发） | **1** | **首次失败，原样保留**：默认高并发 worker V8 堆 OOM（`FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`，`Scavenge 4057.7 (4134.7) -> 4054.5 (4152.9) MB`，随后 `ERR_IPC_CHANNEL_CLOSED` / `Channel closed`），并出现 4 条 `model-gateway` 用例 `fetch failed` 与 1 条 `feishu-fc-handler` 用例断言失败（详见 §4.1） |

## 3. Linux / WSL2 —— 13 份日志

| # | 日志文件 | 命令 | EXIT | 日志内结果 |
|---:|---|---|---:|---|
| L1 | `linux-environment.txt` | —（环境记录） | — | `commit=92b87e4…`，`kernel=Linux 6.18.58.1-microsoft-standard-WSL2 x86_64 GNU/Linux`，`status_porcelain_count=0` |
| L2 | `linux-typecheck.log` | `pnpm typecheck` | 0 | `16/16 targets passed in 26516ms (concurrency=8)` |
| L3 | `linux-lint-arch.log` | `pnpm lint:arch` | 0 | `1 passed (1)` files、`14 passed (14)` tests、4.05s |
| L4 | `linux-hygiene.log` | `pnpm ci:hygiene` | 0 | `check-hygiene.mjs` 通过；tests 14 / pass 14 / fail 0（76.438725ms） |
| L5 | `linux-l2.log` | `pnpm test:integration:l2` | 0 | `1 passed (1)`（67.84s） |
| L6 | `linux-latency.log` | `pnpm test:latency` | 0 | `2 passed (2)` files、`4 passed (4)` tests（2.27s，`--maxWorkers=1`） |
| L7 | `linux-platform.log` | `pnpm test:platform` | 0 | `1 passed (1)`、`5 passed (5)`（8.39s，`--maxWorkers=1`） |
| L8 | `linux-targeted.log` | 同 W8 的 4 文件 targeted（`--maxWorkers=2`） | 0 | `4 passed (4)` files、`68 passed (68)` tests（13.17s） |
| L9 | `linux-related.log` | 同 W9 的 6 文件 related（`--maxWorkers=2`） | **1** | **首次失败，原样保留**：`1 failed \| 5 passed (6)` files，`1 failed \| 67 passed (68)` tests（7.43s）；失败用例 `apps/mcp-host/src/__tests__/durable-session-flow.test.ts > delivers mid-flight steer via POST /sessions/:id/send`，断言 `durable-session-flow.test.ts:330:28` `expect(ack.accepted).toBe(true)` → `expected false to be true` |
| L10 | `linux-pi-coding-verbose.log` | `pnpm exec vitest run apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts --reporter=verbose --maxWorkers=1` | 0 | `1 passed (1)` files、**`20 passed (20)`（0 skipped）**（616ms）；真实 symlink（5ms）与 POSIX FIFO（8ms）两条 `✓` |
| L11 | `linux-apps-brain-full-default.log` | `pnpm exec vitest run apps/brain`（默认并发） | **1** | **首次失败，原样保留**：`1 failed \| 62 passed (63)` files，`1 failed \| 401 passed (402)` tests（17.04s）；失败用例 `apps/brain/src/__tests__/memreal-bench-eval.test.ts > achieves >= 1000x fast-clock speedup over MindMem 1700ms baseline on 1000 episodes x 21 slots`，`memreal-bench-eval.test.ts:87` `expected 1.5059 to be less than 1.5` |
| L12 | `linux-apps-brain-full-mw2.log` | `pnpm exec vitest run apps/brain --maxWorkers=2` | 0 | `63 passed (63)` files、`402 passed (402)` tests（26.43s） |
| L13 | `linux-test-unit.log` | `pnpm test:unit` | **1** | **首次失败，原样保留**：`1 failed \| 248 passed (249)` files，`1 failed \| 1749 passed \| 1 skipped (1751)` tests（32.97s）；唯一失败为同一 `durable-session-flow.test.ts:330`；1 skipped 为 `apps/mcp-host/src/__tests__/coding-project.test.ts` 的 Windows 条件用例 |

## 4. 首次 `EXIT_CODE=1` 日志逐条记录（4 份，全部保留原样）

### 4.1 `windows-test-unit.log`（`pnpm test:unit`，默认并发，EXIT=1）

- 运行方式：`pnpm test:unit`（CI 同命令：默认并发，已排除 `platform`/`l2`/`memreal-bench-eval`/`fast-recall` 四个文件）。
- 现象一（进程崩溃）：Vitest worker 在 4 GB V8 堆上限下 OOM —— `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`（`Scavenge 4057.7 (4134.7) -> 4054.5 (4152.9) MB`），tinypool 报 `Unhandled Rejection: Error: Channel closed` / `code: 'ERR_IPC_CHANNEL_CLOSED'`，因此日志无最终 `Test Files/Tests` 汇总行。
- 现象二（并发/端口相关失败，输出中明确列出）：
  - `apps/model-gateway/src/__tests__/model-gateway.test.ts` 4 条用例 `→ fetch failed`：SSE streaming 用例、dual-token fail-closed auth 用例、413 body size 用例、`/internal/decision` 220ms deadline bulkhead 用例。
  - `tests/integration/feishu-fc-handler.test.ts` 用例 9 `sleeping card callback returns the wake toast and schedules async /api/health polling` → `expected [] to have a length of 1 but got +0`。
- 是否与 R3 diff 相关：上述 3 个测试文件均不在 `cd255dc..92b87e4` 的 18 个文件内；本轮 R3 生产改动仅在 `apps/brain/src/*`（remote-task-coordinator / brain-store / split-brain-store / http-server / main）。隔离 `--maxWorkers=1` 复跑见 §5。

### 4.2 `linux-related.log`（6 文件 related，`--maxWorkers=2`，EXIT=1）

- `apps/mcp-host/src/__tests__/durable-session-flow.test.ts` 23 条中 1 条失败：`delivers mid-flight steer via POST /sessions/:id/send`（216ms）；`durable-session-flow.test.ts:330:28`：`expect(ack.accepted).toBe(true)` → `AssertionError: expected false to be true`。
- 该文件不在 R3 diff 内。

### 4.3 `linux-apps-brain-full-default.log`（`apps/brain` 全量，默认并发，EXIT=1）

- `apps/brain/src/__tests__/memreal-bench-eval.test.ts` 1 条墙钟微基准失败：`memreal-bench-eval.test.ts:87` → `AssertionError: expected 1.5059 to be less than 1.5`（p50 墙钟阈值 1.5ms 在默认并发负载下抖动）。
- 该文件与 `packages/memory` 不在 R3 diff 内；CI 通过 `test:unit` 排除该文件、`test:latency`（`--maxWorkers=1`）隔离运行它；本证据中 `linux-latency.log` 与 `windows-latency.log` 均 `EXIT=0`，`--maxWorkers=2` 的 `linux-apps-brain-full-mw2.log` 亦 `EXIT=0`（402 passed）。

### 4.4 `linux-test-unit.log`（`pnpm test:unit`，EXIT=1）

- `1 failed | 248 passed (249)` files、`1 failed | 1749 passed | 1 skipped (1751)` tests；唯一失败仍为 `durable-session-flow.test.ts:330`（228ms）；1 skipped 为 `coding-project.test.ts` 的 Windows 条件用例（`it.runIf(process.platform === 'win32')`）。
- 该文件中 `tests/integration/remote-task-e2e.test.ts (1 test)` 为 `✓`（471ms，见 L366）；`windows-test-unit.log` 中同为 `✓`（1442ms）。

## 5. 隔离诊断重跑（仅用于归因，不替代 §4 的首次失败日志）

| 平台 | 复跑命令 | 观察结果 |
|---|---|---|
| Windows | `pnpm exec vitest run apps/model-gateway/src/__tests__/model-gateway.test.ts tests/integration/feishu-fc-handler.test.ts --maxWorkers=1` | 上一轮收尾记录：`35 passed (35)`（5.58s，exit 0）。本轮 snapshot 准备阶段复跑（21:36 本地）：`2 passed (2)` files、`35 passed (35)` tests，exit 0（Duration 19.71s）；worktree 仍为 `92b87e4`。 |
| Linux / WSL2 | `pnpm exec vitest run apps/mcp-host/src/__tests__/durable-session-flow.test.ts --maxWorkers=1`（Linux 原生 `node` + `pnpm.mjs` 调用） | **不是稳定通过**：上一轮收尾记录 1 次 `23 passed (23)`（4.42s，exit 0）；本轮 snapshot 准备阶段共复跑 **8 次**：**5 次 `23 passed (23)`（exit 0）**、**3 次 `1 failed | 22 passed (23)`（exit 1）**，失败均为同一用例 `delivers mid-flight steer via POST /sessions/:id/send`（`durable-session-flow.test.ts:330:28`，`expected false to be true`）。 |

**归因与表述边界**：
- 三个涉及文件（`model-gateway.test.ts`、`feishu-fc-handler.test.ts`、`durable-session-flow.test.ts`）均不在 R3 的 18 文件 diff 内；其中 Windows `model-gateway`/`feishu-fc` 在单 worker 隔离下 2/2 次稳定全过。
- `durable-session-flow` 的 mid-flight steer 用例是**时间敏感竞态**：同一命令 `--maxWorkers=1` 下也在 8 次复跑中失败 3 次（同一断言第 330 行），说明它既不是“稳定通过”，也无法用一次隔离通过来证明首次并发失败与之无关——准确结论是：**该用例存在既有的间歇性失败，首次 related / test:unit 的失败与之同源；R3 未改动该文件**，留给独立 Reviewer C 与后续治理（记入 `R3F-RR-17`）。
- 因此本证据**不**宣称“隔离重跑通过即可视为门禁通过”；`linux-related.log` 与 `linux-test-unit.log` 的 EXIT=1 原样保留。

## 6. SKIPPED（明确列出，不计入 PASS）

| 平台 | 测试文件 / 用例 | 位置与原因 | 是否计为通过 | 真实通过证据 |
|---|---|---|---|---|
| Windows | `pi-coding-delivery.test.ts > rejects a symlink planted at the artifact path without following it` | `apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts:182` 定义；Windows 无 symlink 创建特权时 `ctx.skip()` | 否（SKIPPED） | Linux `linux-pi-coding-verbose.log` 真实 `✓`（5ms） |
| Windows | `pi-coding-delivery.test.ts > rejects a POSIX FIFO planted at the artifact path without blocking` | 同文件 `:209` 定义；非 POSIX 平台 `ctx.skip()` | 否（SKIPPED） | Linux `linux-pi-coding-verbose.log` 真实 `✓`（8ms） |
| Linux（`test:unit`） | `coding project > runs pnpm.cmd through Node without a shell` | `coding-project.test.ts`：`it.runIf(process.platform === 'win32')`（Windows 专用条件用例） | 否（SKIPPED） | 属平台条件跳过，与 `1749 passed | 1 skipped` 对应 |

Windows `related` 的 2 skipped 即上表前两条；Windows targeted 68 与 `apps/brain` 全量 402 均 0 skipped。

## 7. NOT RUN（未验证项，明确列出）

- 未在 Windows 上用限并发重跑完整 `pnpm test:unit`（仅对失败文件做了 `--maxWorkers=1` 隔离重跑）；`test:unit` 在 Windows 的正式结果只有 §4.1 的首次失败日志。
- 未执行 `pnpm verify` / `verify:all` / `verify:closure` 等 L3 编排脚本；未做真实物理掉电 / `SIGKILL` 进程崩溃注入；未做真实 Gateway / IM 投递与 F-19 复现注入（属任务书禁碰边界）。
- 未单独对 `apps/gateway`、`apps/client` 套件全量跑（不在 R3 diff 内；Linux `test:unit` 已覆盖其被包含的用例文件，且最终以 `EXIT=1` 记录）。
- 未测试 `SplitBrainStore` memory 路由下 ledger 写入路径的完整端到端（`hasSystemState` 对 memory 路由抛错已由单测覆盖；实际 ledger key 走 brain 路由）。
- 未重新在真实远端 MCP host 上证明 D2 幂等契约（沿用 Reviewer R2 报告的结论边界）。

## 8. 覆盖映射（对照 Reviewer §G.2 最低复核要求）

| §G.2 要求 | 覆盖日志 | 说明 |
|---|---|---|
| `check-hygiene.mjs` + `pnpm ci:hygiene` `EXIT=0` | W4、L4 | 两平台 `EXIT_CODE=0`，14/14 node:test |
| `pnpm typecheck` | W2、L2 | 16/16 targets |
| `pnpm test:integration:l2` | W5、L5 | 1 passed，双平台 `EXIT=0`（R2 时因 `ci_hygiene:false` 失败，本轮已解） |
| `pnpm test:latency` | W6、L6 | 4 passed，双平台 `EXIT=0` |
| `pnpm test:platform` | W7、L7 | 5 passed，双平台 `EXIT=0` |
| `pnpm lint:arch` | W3、L3 | 14 passed，双平台 `EXIT=0` |
| coordinator + outbox targeted | W8、L8 | 4 文件 68 passed（含 coordinator 53、http-server-approval-alerts 7、split-brain-store 4、outbox 4） |
| `apps/brain` 全量 `--maxWorkers=2` | W10、L12 | 63 files / 402 tests passed |
| `apps/brain` 默认并发（如实报告） | L11（失败）、W10（Windows 用 `--maxWorkers=2` 不适用默认并发口径） | L11 失败保留；`--maxWorkers=2` 通过；`test:unit` L13/W11 亦如实 |
| Linux `pi-coding-delivery` 20/20（真实 symlink/FIFO） | L10 | 20 passed (20)，0 skipped |
| Linux `remote-task-e2e` | L13（`test:unit` 内 `✓`）、W11（Windows 内 `✓`） | 未单独跑；包含在 `pnpm test:unit` 中并 `✓`（L366 / L547） |
| REV-R2-03/04/02 定向测试 | W8、L8、W10、L12 | `TC-R3-03..31`、`REV-R2-03` store 用例全部在 targeted 与 `apps/brain` 全量中 `✓` |
| 重启恢复（post-persist unwoken close/reopen） | W8、L8 | `TC-R3-17b` 使用 `store.close()` + 新实例重开模拟（非 kill -9 物理崩溃） |

## 9. 重新执行命令（供 Reviewer C 独立复跑；在 `<windows-worktree>` / `<linux-worktree>` 的 `92b87e4` 上）

```bash
node scripts/ci/check-hygiene.mjs
pnpm ci:hygiene
pnpm typecheck
pnpm lint:arch
pnpm test:integration:l2
pnpm test:latency
pnpm test:platform
pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=2
pnpm exec vitest run apps/brain --maxWorkers=2
pnpm test:unit   # CI 原命令；默认并发，运行结果以实际退出码为准
```

- Linux 下调用 pnpm 时需使用 Linux 原生 Node 与 pnpm（`<linux-node-dir>/bin/node` + `pnpm.mjs`），避免误调 Windows shim；`test:unit` 中 `durable-session-flow` 的 mid-flight steer 用例已知存在间歇失败（见 §5）。
- `pnpm exec vitest run apps/brain`（不带 `--maxWorkers`）在 16 核 WSL2 上存在 `memreal-bench-eval` p50 墙钟抖动失败（L11），CI 规范是用 `test:unit` + `test:latency` 隔离跑它，不把它当作 `apps/brain` 默认并发的稳定门禁。