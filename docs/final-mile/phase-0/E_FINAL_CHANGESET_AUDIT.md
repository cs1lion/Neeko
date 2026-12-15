# P0 / 阶段 E — 最终变更集审计（整合后）

- 审计时间：2026-12-15 23:25（+0800）。
- 基准：E0 冻结点 main `a66ad97`、M8 `dd06e9c`；E 后 main `eaf0a2c` + E4 文档提交、M8 `4d0b4f4`。
- 原始证据：`D:\neeko-p0-audit\raw\phase-e\E0-refreeze.txt`、`E1-commit1-live2d.log`、`E1-commit2-client.log`、`E2-E3-archive.txt`、`E5-changeset.txt`。

## 1. E 阶段新增提交

| 仓库/分支 | SHA | 类型 | 文件数/规模 | 内容核对 |
|---|---|---|---:|---|
| M8 `feat/m8-orchestration-finale` | `c67ee3e4abbb60fba98be7fc640a59891ead94d9` | feat(live2d) | 8，+1439/−282 | 7 个 `packages/live2d` 源文件 + `m8-live2d-19dim.test.ts`；与 E0 备份的前 8 个路径一致 |
| M8 `feat/m8-orchestration-finale` | `4d0b4f4f655a7a691791888370855224dd536dad` | feat(client) | 6，+1239/−21 | 3 个 client 修改 + `Live2DCanvas.tsx`/`body-hotswap.ts`/`m8-body-hotswitch.test.ts`；与后 6 个路径一致 |
| main | `eaf0a2cf05753f2d082cc52c4744278b27812ef4` | docs(memory) | 4，+317 | `docs/memory/archive/neeko-mem-standalone-20261211/` 下 3 文档 + PROVENANCE |
| main | E4 文档提交（SHA 见 F 报告） | docs(p0) | `docs/final-mile/phase-0/` 全部 A–E + 清单 | 仅 P0 文档与 Live2D 元数据 CSV，无业务代码 |

M8 提交后 `git status` 干净；14 个 M8.5 路径**全部有明确提交归属**，无遗留已跟踪/未跟踪非忽略文件。

## 2. M8.5 路径归属对账（14/14）

- c1（8）：`packages/live2d/src/engine/{avatar-runtime,deformer,mouth-solver,types}.ts`、`packages/live2d/src/live/signal-bus.ts`、`packages/live2d/src/live2d-body-realizer.ts`、`packages/live2d/src/runtime.ts`、`packages/live2d/src/__tests__/m8-live2d-19dim.test.ts`。
- c2（6）：`apps/client/src/App.tsx`、`apps/client/src/storage/preferences.ts`、`apps/client/vite.config.ts`、`apps/client/src/scene/Live2DCanvas.tsx`、`apps/client/src/session/body-hotswap.ts`、`apps/client/src/session/__tests__/m8-body-hotswitch.test.ts`。
- 与 C 工作区审计、`m85-20261215-231248` 备份逐一对应；提交前完整树 8/8、c1 独立 4/4 + live2d typecheck 0、c2 后 8/8 + client typecheck 0。

## 3. 引用与历史保留核对

- 本地分支 12 个全部存在（含 `main`、`feat/m8-orchestration-finale`、`feat/agent-base-v2`、`feat/performance-orchestrator`、8 个 worktree 分支）；未删除任何分支。
- Tag 共 7 个：原 `archive/step3/step4/step5b` + 新 4 个 `archive/p0/*`；peel 目标分别为 `8197913/e4e698d/c0c8b0b/d45ec02`，与计划一致。
- `refs/stash` 仍为 `stash@{0}`（M12）；`refs/cindy/savepoints/*` 未动。
- 12 个 linked worktree 均在；脏项按计划保留：main=P0 未跟踪文档（提交后清零）、a6da=3（==`3541485`）、ab45=1（`308a7d7` 前草稿）、g0=1（Unity 设置副作用）。未对它们执行提交/还原/清理。
- G8 成果在 main 历史 `eac366c`+`a66ad97`（E 未改写）；M8 未合并 main，main 与 M8 的分叉（merge-base `a61180e`，main 18 / M8 6）保持，留待后续 M8.6 集成。
- 35 个既有 main 提交（含 4 个合并节点）原样保留，未 squash/rebase。

## 4. 备份与可恢复性

- E0 新增 `pre-E-20261215-231248.bundle`（verify okay）与 `m85-20261215-231248/` 补丁+未跟踪副本。
- 叠加既有：22:12 `neeko-pre-p0.bundle`、22:38 `resume-2238` bundle、22:15 完整工作区、`aux-dirs`（Mem/Live2D 等）、各 worktree 补丁。
- M8 两个新提交本身也在 `.git` 与 E0 bundle **之后**创建，因此 E0 bundle 不含 `c67ee3e/4d0b4f4/eaf0a2c`；它们受 M8/main 活动引用保护，并将在 F 推送后获得远端副本。如需在推送前额外离线保护，可在 F 前再执行一次 bundle（F 步骤记录）。

## 5. 未发生/未处理项（如实记录）

- 未解决 M8↔main 合并冲突（按批准推迟到独立集成阶段）。
- 未运行/修复 main 全量测试（结果见 `F_BASELINE_VERIFICATION.md`；E 仅对 M8.5 做定向验证）。
- ngrok PID 29176 未停止（授权仅点名 gemlatch 73456）；Chrome 自动化配置未关闭。
- Live2D 210MB 原型、VRM/资产/`.env`/SQLite 等仍不进 git，仅外部备份。
- 无计划外修改、无冲突、无备份校验失败、无归属不明的新增文件。
