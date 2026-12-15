# P0 / 阶段 E — 整合执行日志

- 执行时间：2026-12-15 23:10–23:25（+0800）。
- 授权：用户在批准 D 方案的同时给出 10 条附加约束；本日志按时间顺序记录实际操作、结果与恢复点。
- 纪律：未使用 `reset --hard`、未 force、未删除分支/tag/stash/worktree、未 `git clean`、未修改业务代码；所有写操作仅为 M8 两个新提交、main 一个文档归档提交、4 个新 tag，以及仓库外备份。
- 原始输出：`D:\neeko-p0-audit\raw\phase-e\`（`E0-refreeze.txt`、`E1-*.log`、`E2-E3-archive.txt`、`E5-changeset.txt`）。

## E0 — 执行前重新冻结与漂移核对（23:10–23:12）

- 时间：2026-12-15 23:10:04 +0800。
- `main` HEAD `a66ad97f675a2343c11a7cfb88af6b85f11ac5d8`，`status -sb = ## main...origin/main [ahead 35]`，唯一未跟踪 `docs/final-mile/`（P0 文档）；暂存区空。
- stash 仍为 `stash@{0}: On main: m12-wip-projection-subscribers`；原 3 个 `archive/step*` tag 不变。
- 12 个 worktree 与脏计数：main=1（P0 文档）、M8=14、a6da=3、ab45=1、g0=1，其余 0；与 A/C 文档一致。
- **M8 14 个文件逐一与 22:15 完整备份做 blob 哈希比对，全部 `SAME`**（证据 `E0-refreeze.txt`），证明 A–D 完成后 M8 无漂移。
- `git ls-remote origin refs/heads/main` = `91cd2c0…`，远端无新增。
- 引用与 22:38 bundle 对比：除 bundle 额外记录的 `HEAD` 与 `worktrees/*/HEAD` 伪引用外，`refs/heads|remotes|tags|stash|cindy` 的名称与 SHA **完全一致**。
- 近 45 分钟源码写入仅到 22:33:49（G8 合并检出时间戳）与 22:27–22:28 的 SQLite `-shm` 临时文件；E0 时无活动写入。

### 后台 Agent / 进程处置（约束 6）

- `gemlatch.exe` PID 73456：路径 `…\gemlatch-v0.5.2-windows-x86_64\gemlatch.exe`，参数 `--root D:\Neeko-agent-base --host 127.0.0.1 --port 3006 …`；累计 CPU 0.67s、工作集约 1.2MB、`Responding=True`；仅 `Listen 127.0.0.1:3006`，**无已建立连接、无子任务**，唯一子进程为 conhost；父进程 40364 已不存在。`D:\Neeko-agent-base` worktree clean。
- 23:13:50 使用**非强制** `taskkill /PID 73456`（不带 `/F`）发送终止信号：`SUCCESS: Sent termination signal`，进程退出，端口 3006 释放。未使用 `Stop-Process -Force`/`taskkill /F`。
- 同级 `ngrok.exe` PID 29176（同一已退出父 shell 启动的隧道进程）**未在授权点名范围内，未停止**；其指向的本地 3006 已无服务。留作用户决定，见 `F_BASELINE_VERIFICATION.md`/交接说明。
- gemlatch 启动的独立 Chrome（`gemlatch-chrome-profile`，含 gemini.google.com 标签）未关闭，避免影响用户浏览器会话。

### E0 备份

- 执行前 bundle：`D:\neeko-p0-backup\pre-E-20261215-231248.bundle`（101,174,686 字节，`git bundle verify` okay，36 refs）。
- M8.5 专用备份目录：`D:\neeko-p0-backup\m85-20261215-231248\`
  - `m85-tracked.patch`（96,411 字节）、`m85-staged.patch`（空）、`status.txt`；
  - `untracked\` 下 4 个新文件（`Live2DCanvas.tsx` 9,344B、`body-hotswap.ts` 9,477B、`m8-body-hotswitch.test.ts` 12,388B、`m8-live2d-19dim.test.ts` 17,888B）。

## E1 — M8.5 测试与拆分提交（约束 2）

位置 `D:\Neeko-m8-orchestration`，起始 `dd06e9c`。

1. **提交前定向测试（完整 M8.5 工作树）**：
   `pnpm exec vitest run m8-body-hotswitch.test.ts m8-live2d-19dim.test.ts`
   结果 **2 文件 / 8 用例全部通过**（约 13.3s）。日志 `E1-m85-targeted-fulltree.log`。
2. 拆分判断：依赖方向为 client → `@neeko/live2d`，live2d 引擎 7 改 + 其 1 个测试可独立成包级提交；client 3 改 + 3 新为接线提交。满足“两个独立、可编译、可测试”的优先条件，故采用方案 A（未触发合并为单提交的回退）。
3. **提交 1（live2d）`c67ee3e4abbb60fba98be7fc640a59891ead94d9`**
   `feat(live2d): M8.5 19-dim solver, body realizer v2 and signal bus`
   8 文件，+1439/−282（含新增 `m8-live2d-19dim.test.ts`）。
   提交后独立验证：live2d 定向测试 **4/4 通过**；`packages/live2d` 下 `pnpm typecheck`（`tsc --noEmit`）**退出码 0**。日志 `E1-commit1-live2d.log`。
4. **提交 2（client）`4d0b4f4f655a7a691791888370855224dd536dad`**
   `feat(client): M8.5 Live2D canvas, VRM3D<->Live2D hot-swap and bodyMode persistence`
   6 文件，+1239/−21（含 `Live2DCanvas.tsx`、`body-hotswap.ts`、`m8-body-hotswitch.test.ts`）。
   提交后复跑两个测试文件：**8/8 通过**；`apps/client` 下 `pnpm typecheck` **退出码 0**。日志 `E1-commit2-client.log`。
5. 提交后 `git status -sb` 干净（仅分支行，无未提交跟踪改动；忽略文件不显示）。M8 分支相对 merge-base `a61180e` 现有 7 个提交？——以 `git log a61180e..HEAD` 实际输出为 **6 个**：`16d4c45 9a69fa2 74a8388 dd06e9c c67ee3e 4d0b4f4`（注：`a61180e` 为 merge-base 本身，不计入）。
6. **未合并 main、未推送**（推送在 F 门禁后）。
- 回滚：两提交均在本地 M8 分支；如需撤销提交但保留全部改动，可 `git reset --soft dd06e9c`（禁止 `--hard`），或使用 `m85-20261215-231248` 补丁/文件副本。

## E2 — 归档 Tag（约束 3）

在主仓库创建 4 个 annotated tag（未移动/删除任何原引用，stash 保留）：

| Tag | Tag 对象 | peel 目标 | 目标说明 |
|---|---|---|---|
| `archive/p0-m12-wip-projection-subscribers` | `f43755b` | `8197913` | `stash@{0}` M12 WIP（父 `7a0a74a`/`1a99eb0` 随 tag 可达） |
| `archive/p0-wip-m73-memory-flow-e4e698d` | `b6c9b1a` | `e4e698d` | 不可达 M7.3 memory-flow WIP |
| `archive/p0-archive-pre-desktop-lookdev-c0c8b0b` | `a678100` | `c0c8b0b` | 桌面合并前 LookDev 实验实现归档 |
| `archive/p0-checkpoint-performance-orchestrator-d45ec02` | `06113db` | `d45ec02` | 编排器 rebase 前检查点 |

`git stash list` 仍显示原 stash；原 3 个 `archive/step*` tag 未变。日志 `E2-E3-archive.txt`。

## E3 — 早期原型归档（约束 4）

- **Neeko-Mem 文档**：复制到 `docs/memory/archive/neeko-mem-standalone-20261211/docs/`（3 份，SHA-256 记录于 `PROVENANCE.md` 与 E2-E3 日志），并新增 `PROVENANCE.md` 说明来源、未复制的根元数据哈希与外部备份位置。原 `D:\Neeko-Mem` 未移动/删除。
- 提交 **`eaf0a2cf05753f2d082cc52c4744278b27812ef4`**
  `docs(memory): archive pre-monorepo Neeko-Mem prototype docs (2026-12-11)`
  4 文件 +317。
- **Neeko-Live2D**：原型源码/资产**未进入 git**。仓库外完整备份 `D:\neeko-p0-backup\aux-dirs\Neeko-Live2D\`（241 文件 / 221,014,937 字节），逐文件 SHA-256 清单：
  - 外部：`D:\neeko-p0-backup\aux-dirs\Neeko-Live2D.manifest.csv`
  - 随 P0 文档保存一份：`docs/final-mile/phase-0/AUX_NEEKO_LIVE2D_MANIFEST.csv`（仅元数据清单，无原型内容）。
  - 顶层分布：`.mcp-trash=13, assets=118, output=3, raw.jpg=1, studio=90, tools=16`（不含被排除的 `node_modules`）。

## E4 — P0 文档第一批提交（A–E）

- 暂存范围**仅** `docs/final-mile/phase-0/`（A/B/C×5/D、`AUX_NEEKO_LIVE2D_MANIFEST.csv`、本日志与 `E_FINAL_CHANGESET_AUDIT.md`），不夹带业务代码、`.env`、数据或忽略资产。
- 提交 SHA 在提交完成后由 `F_REMOTE_SYNC_REPORT.md` 与 `FINAL_HANDOFF.md` 记录（文档无法在自身提交内预知其 SHA）；提交前 main 为 `eaf0a2c`，提交后 `main` 相对 `origin/main` 为 ahead 37。
- F 阶段报告与 `FINAL_HANDOFF.md` 按约束 5 作为**第二个文档提交**。

## E5 — 整合后变更集核对（摘要，详见 `E_FINAL_CHANGESET_AUDIT.md`）

- M8 工作区干净；main 除 P0 未跟踪目录外无其他修改；a6da/ab45/g0 的既有未提交项按计划**原样保留**（内容已在 C 阶段证明归属/备份）。
- 12 个 worktree、12 个本地分支、7 个 tag（3 旧 +4 新）、stash、cindy 引用均在；未删除任何分支/worktree/tag/stash。
- 未发生未预期冲突（M8 提交在其自身分支完成，未与 main 合并）；未出现备份异常；无无法解释的新增修改。

## 执行中遇到的非阻断事项

1. PowerShell 递归扫描 vitest 配置时因遍历 `node_modules` 超过 120s 被转入后台，已停止该扫描；改用根 `vitest.config.ts` 直接运行，不影响结果。
2. Git 提示 LF→CRLF 换行转换（仓库既有 `autocrlf`/属性行为），仅警告，未改变文件内容归属；提交统计与预期一致。
3. `for-each-ref refs/tags/archive/p0`（无前导通配）未按前缀列出 tag，改用 `rev-parse <tag>^{commit}` 显式 peel 验证，目标全部正确。
