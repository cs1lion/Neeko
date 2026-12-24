# R3 Follow-up Remediation Round 3 — Reviewer Handoff（交独立 Reviewer C）

> **状态声明（请先读）**：本目录全部内容是 **实施方自测（IMPLEMENTATION SELF-TEST ONLY）** 的交付物与证据索引。**不是 PASS，不构成 Merge Authorization，不构成 Stage A Closure，也不预设任何 FIXED / CLOSED 结论。** 本目录中出现的 `EXIT_CODE=0`、`passed` 计数仅陈述“某命令在某 SHA 的某次运行中记录到的输出”，是否满足 Gate 由独立 Reviewer C 判断。

## 1. SHA 绑定（冻结记录）

| 项 | 值 |
|---|---|
| 基线（R2 审计快照） | `cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b` |
| 冻结代码候选 | `92b87e4fd94b3a87dcf310c77a62de1782c87640` |
| 候选分支 | `fix/r3-followup-remediation-r3`（隔离 worktree；`main` 未动，未 merge、未 push、未删除任何分支或 worktree） |
| 候选提交链（6 个，`cd255dc..92b87e4`） | `ce0cbf090afbfae40506f0b55eaa3cc3c95f8ccc`（REV-R2-01 脱敏 3 md + 6 log + R2 manifest）→ `5cf4aee7bb077fae3f8545e0b2514ce967e24caa`（REV-R2-04）→ `c928f2c1964a8bf92618fe4d8669bd478120fd34`（REV-R2-03）→ `8d80ea1946dbd67ab434fb439bef726e5963978f`（REV-R2-02）→ `3a92bf190d9c0b8032ef263d437ae2db9f9ca68f`（REV-R2-05）→ `92b87e4fd94b3a87dcf310c77a62de1782c87640`（测试 + 2 处严格 TS 收窄） |
| 候选 diff | `18 files changed, 3249 insertions(+), 267 deletions(-)`（5 生产 + 3 测试 + 10 R2 审计文档/日志/manifest） |
| 最终审计快照 commit | **本文件所在提交**（只新增 `remediation-r3/` 下 8 份文档 + 24 份脱敏日志；parent 为 `92b87e4…`）。文档无法自包含自身提交 SHA，请用 `git log -1 --format=%H -- docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3/R3_FOLLOWUP_REMEDIATION_R3_REVIEWER_HANDOFF.md` 取得；核对其 `git show --stat` 仅包含本目录文件，且 `git diff 92b87e4..<snapshot> -- . ':!docs/audit/stage-a-2026-12-22/remediation-round3-followup/remediation-r3'` 为空 |
| 交付物 | 见 `R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md`（8 份文档 + `logs/` 24 份 + 逐文件哈希清单） |

**范围声明**：`cd255dc..92b87e4` 精确包含白名单 18 文件（见 `R3_FOLLOWUP_REMEDIATION_R3_PLAN.md` §2）；未触碰 `scripts/ci/check-hygiene.mjs`、`apps/brain/src/reverse-pusher.ts`、Gateway / ChannelHub / 飞书适配器、`pnpm-lock.yaml`、数据库 schema / 迁移、`packages/*`；未改写任何 git 历史；`brain-store.ts` 仅新增 6 行只读 `hasSystemState(key)`（`split-brain-store.ts` 仅新增 7 行委派，memory 路由显式 throw），是 §G.1 第 3 条允许的只读方案，已由项目所有者批准。

## 2. 交付物入口

| 文档 | 用途 |
|---|---|
| `R3_FOLLOWUP_REMEDIATION_R3_PLAN.md` | 范围、白名单、6 提交方案、验证计划、8 份交付锁、边界与回退 |
| `R3_FOLLOWUP_REMEDIATION_R3_IMPLEMENTATION_REPORT.md` | 逐 finding 实现说明（含行号/API/差异说明/未触碰确认） |
| `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md` | 双平台 24 份日志逐文件证据、4 份首次 `EXIT=1` 如实记录、隔离复跑、SKIPPED / NOT RUN 边界 |
| `R3_FOLLOWUP_REMEDIATION_R3_FINDINGS_MATRIX.md` | REV-R2-01..05 × §G.1 × commit × 测试 × 日志 闭环矩阵 + R3-REM-01..05 回归矩阵 |
| `R3_FOLLOWUP_REMEDIATION_R3_RESIDUAL_RISKS.md` | 17 项残余风险台账（`R3F-RR-01..17`，含 F-19 **UNRESOLVED / NOT FIXED**、RR-R3-01/02） |
| `R3_FOLLOWUP_REMEDIATION_R3_LOG_REDACTION_MANIFEST.md` | 24 份日志逐文件原/脱敏 SHA-256、Git blob SHA-1、替换行号与恢复方法 |
| `R3_FOLLOWUP_REMEDIATION_R3_REVIEWER_HANDOFF.md` | 本文件：复核入口 |
| `R3_FOLLOWUP_REMEDIATION_R3_DELIVERY_INDEX.md` | 交付索引与最终审计快照冻结记录 |
| `logs/`（24 份） | 11 份 `windows-*` + 13 份 `linux-*`（脱敏后，`.log` 被 `.gitignore` 忽略，已 `git add -f` 入库） |

## 3. 建议复核顺序与命令（全部绑定 `<snapshot>` / `92b87e4`）

> 在 Windows 与 Linux/WSL2 各自基于**最终审计快照 commit**的干净 worktree 中执行（代码内容与 `92b87e4` 相同，仅多 `docs/.../remediation-r3/`）。Linux 下请用 Linux 原生 Node 与 `pnpm.mjs`，避免命中 Windows shim。

```bash
# 0) 冻结现场
git rev-parse HEAD
git status --porcelain          # 期望为空
git log --oneline cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b..HEAD
git diff --stat cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b..92b87e4fd94b3a87dcf310c77a62de1782c87640
git diff --name-only cd255dc4d0bd6e6244d7dd2fed3b8f6ee637f61b..92b87e4fd94b3a87dcf310c77a62de1782c87640

# 1) 卫生门禁（§G.2 必须 EXIT=0）
node scripts/ci/check-hygiene.mjs
pnpm ci:hygiene

# 2) 类型与架构
pnpm typecheck
pnpm lint:arch

# 3) L2 / 延迟 / 平台
pnpm test:integration:l2
pnpm test:latency
pnpm test:platform

# 4) 定向与全量
pnpm exec vitest run apps/brain/src/__tests__/remote-task-coordinator.test.ts apps/brain/src/__tests__/outbox.test.ts apps/brain/src/__tests__/http-server-approval-alerts.test.ts apps/brain/src/__tests__/split-brain-store.test.ts --maxWorkers=2
pnpm exec vitest run apps/brain --maxWorkers=2
pnpm test:unit        # CI 原命令（默认并发）；失败时请以实际退出码为准，见 §4 披露

# 5) Linux 专项（POSIX 能力真实覆盖）
pnpm exec vitest run apps/mcp-host/src/__tests__/pi-coding-delivery.test.ts --reporter=verbose --maxWorkers=1   # 期望 20 passed (20), 0 skipped
```

**实施方自测在 `92b87e4` 上的实测结果（仅供参考，不替代独立复核）**：`check-hygiene.mjs`/`ci:hygiene`、`typecheck`、`lint:arch`、`test:integration:l2`、`test:latency`、`test:platform` 双平台均 `EXIT=0`；targeted 68/68、`apps/brain --maxWorkers=2` 402/402、Linux `pi-coding-delivery` 20/20（0 skipped）、Windows related `66 passed | 2 skipped`。逐项见 `R3_FOLLOWUP_REMEDIATION_R3_TEST_EVIDENCE.md`。

## 4. 已知首次失败与复跑波动（必须知悉，未隐藏）

以下 4 份日志 `EXIT_CODE=1`，**原样保留在 `logs/` 中**，不删除、不替换：

1. `windows-test-unit.log`（`pnpm test:unit`，默认并发）：worker V8 堆 OOM（`FATAL ERROR: Reached heap limit`，`Scavenge 4057.7 (4134.7) -> 4054.5 (4152.9) MB`、`ERR_IPC_CHANNEL_CLOSED`）；同轮另见 `apps/model-gateway/src/__tests__/model-gateway.test.ts` 4 条 `fetch failed`、`tests/integration/feishu-fc-handler.test.ts` 用例 9 断言失败。隔离 `--maxWorkers=1` 复跑这两文件两轮均 `35 passed (35)`（exit 0）。
2. `linux-related.log`（6 文件 related，`--maxWorkers=2`）：`apps/mcp-host/src/__tests__/durable-session-flow.test.ts > delivers mid-flight steer via POST /sessions/:id/send`（`:330:28` `expect(ack.accepted).toBe(true)` → `expected false to be true`）；其余 67/68 通过。
3. `linux-apps-brain-full-default.log`（`apps/brain` 默认并发）：`apps/brain/src/__tests__/memreal-bench-eval.test.ts:87` p50 墙钟 `expected 1.5059 to be less than 1.5`；`--maxWorkers=2` 复跑 402/402 通过，`test:latency`（`--maxWorkers=1`）通过。
4. `linux-test-unit.log`（`pnpm test:unit`）：`1 failed | 248 passed (249)` files，`1 failed | 1749 passed | 1 skipped (1751)`；唯一失败同为 `durable-session-flow.test.ts:330`；1 skipped 为 `coding-project.test.ts` 的 Windows 条件用例。

**关于 `durable-session-flow` 的准确表述**：该文件不在 R3 diff 内；它在**默认并发首跑失败，且在 `--maxWorkers=1` 隔离复跑中也不稳定**——上一轮记录 1 次 `23 passed (23)`，本轮 snapshot 准备阶段 8 次复跑中 **5 次 23/23 通过、3 次 22/23 失败（同一用例同一断言）**。因此本交付**不宣称**该文件“隔离通过”，只如实记录为时间敏感间歇失败（`R3F-RR-17`），留给 Reviewer C 判定其对局部复核的影响。

## 5. 边界声明

- **F-19（outbox ACK 缺口）**：明确 **UNRESOLVED / NOT FIXED**（未改 Gateway / reverse-pusher）。
- **不在本轮范围**：`approved` 转发无 durable 重试 + 误导日志（基线既有，`R3F-RR-10`）、`executeForwardApprovalDecision` 直调无终态守卫（`R3F-RR-09`）、以及 `R3F-RR-02..08`、`R3F-RR-11..17`。
- **不是 PASS**：本目录及本文件不构成 Stage A PASS、Pre-Merge Final Gate 通过或 Merge Authorization；是否进入 Pre-Merge Final Gate 由项目所有者在独立复核后决定。
- **未执行的动作**：未 merge、未 push、未删除分支/worktree、未改写历史、未启动 Stage B；既有 Reviewer worktree 与历史证据原样保留。
- **返工规则**：若 Reviewer C 提出返工，将在 `92b87e4`（或新的快照 HEAD）之上追加新 commit，不 amend / 不 rebase 已交付的候选 SHA，重新冻结并重跑 §3 命令；旧日志保留作历史。