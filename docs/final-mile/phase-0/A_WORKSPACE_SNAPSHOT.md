# P0 / 阶段 A — 工作现场冻结快照

- **冻结完成时间（官方快照）**: `2026-12-15 22:07:24 +0800`；只读快照写入时间 `2026-12-15 22:07:47 +0800`
- **初次探测时间**: `2026-12-15 22:00:03 +0800`（当时仍有 Antigravity Agent 在 G8 worktree 写文件，故 **不作为最终冻结态**）
- **仓库绝对路径**: `D:\Neeko-project`
- **执行模式**: 只读审计；除本阶段交付文档外，未修改任何项目文件。本文件所在目录 `docs/final-mile/phase-0/` 为任务要求新建，冻结快照与备份均早于该目录创建。

## 1. 冻结动作（停止可能继续修改仓库的自动化）

在正式快照前发现并停止了以下会/可能继续修改仓库或 worktree 的进程：

| 进程 | PID | 关联路径 | 处理 | 结果 |
|---|---:|---|---|---|
| `Unity.exe`（Unity 6.6 Editor，`unity-urp-eval`） | 10412 | `D:\Neeko-project\.claude\worktrees\rendering-lab-g0-e7989f\experiments\unity-urp-eval` | `CloseMainWindow()` 优雅关闭 | 已退出；退出时写入了 `ProjectSettings/QualitySettings.asset` 的 1 行改动（已纳入快照） |
| `gemlatch.exe`（--root `D:\Neeko-agent-base`，--enable-shell-exec） | 10612 | `D:\Neeko-agent-base` | `Stop-Process` | 已停止；其 Chrome 调试配置/ngrok 辅助进程仍在（无 gemlatch 服务端，不能执行仓库命令） |
| `Antigravity.exe` + `language_server.exe` | 70492 / 52656 | 窗口标题含 Neeko 渲染方案；`D:\Neeko-g8-hair-polish` | 先停止其 shell/node 子进程，再 `CloseMainWindow()` | 已优雅退出 |
| `pwsh.exe` + `node.exe`（`scripts/slim-neeko-vrm.mjs ... --output apps/client/public/models/neeko_g4_v2.vrm --no-install`） | 56020 / 3384 | `D:\Neeko-g8-hair-polish` | `Stop-Process` | 已停止（运行于 22:03:57–22:07 左右；未完成，见 §7） |
| Antigravity 派生的 `git.exe` | 56272 / 66820 | `D:\Neeko-g8-hair-polish` | 已自行退出/停止 | 已无残留 |

冻结后再次扫描：没有匹配 `Neeko` 路径的 `node`/`Unity`/`language_server`/`gemlatch` 写入进程；所有 worktree 均无 `index.lock` 或其他 Git 锁文件。Git 无进行中的 merge/rebase/cherry-pick/revert/bisect。

> 说明：Antigravity 在 22:00–22:01 仍写入了 G8 的派生纹理与 ILM PNG（时间戳 22:00–22:01）。因此官方冻结态以 22:07 停止进程后的快照为准，`D:\neeko-p0-audit\raw\worktrees\*.txt` 与 `raw/main_snapshot.txt` 均在该时刻之后生成。

## 2. 主仓库基本状态

| 项目 | 值 |
|---|---|
| 仓库路径 | `D:\Neeko-project` |
| 当前分支 | `main` |
| HEAD | `4eb0c2652a5ba4fddf82c47094c2852ad06cbe22` |
| HEAD 提交 | `merge: G7 luminous anime LookDev pipeline (neeko_g4_v2, brow-through, sculpted Face SDF, ILM AO)` |
| 上游 | `origin/main` |
| 上游缓存 SHA | `91cd2c00bca2e74a6fac7890f7d5be4a414b293e`（2026-12-14 21:27:56 +0800） |
| 本地/上游关系 | `ahead 33`, `behind 0` |
| 远端实时 SHA（`git ls-remote origin`，只读） | `refs/heads/main = 91cd2c0...`，与本地 `origin/main` 一致，冻结时远端无新增 commit |
| 工作区 | clean（`nothing to commit, working tree clean`） |
| 暂存区 | 空（`git diff --cached` 无输出） |
| 未跟踪文件 | 无（`git ls-files --others --exclude-standard` 无输出） |
| Stash | `stash@{0}: On main: m12-wip-projection-subscribers`（`8197913`，2026-12-14 20:33:40） |
| 额外内部引用 | `refs/cindy/savepoints/76114580-...` (`f945c5c`)、`refs/cindy/savepoints/e888fa24-...` (`515c3cb`) |

### 主仓库要求命令的输出摘要

完整原始输出（含 278,698 条忽略文件路径）保存在仓库外：`D:\neeko-p0-audit\raw\main_snapshot.txt`（279,042 行，生成于 22:07:47）。包含：

```
git status --short --branch
git status
git branch -avv
git tag --list
git remote -v
git log --all --graph --decorate --oneline
git diff
git diff --cached
git ls-files --others --exclude-standard
git ls-files --others --ignored --exclude-standard
```

关键输出：

```
## main...origin/main [ahead 33]

On branch main
Your branch is ahead of 'origin/main' by 33 commits.
nothing to commit, working tree clean

origin  https://github.com/cs1lion/Neeko.git (fetch)
origin  https://github.com/cs1lion/Neeko.git (push)

Tags:
archive/step3-brain-memory-bridge
archive/step4-cloud-house-and-senses
archive/step5b-living-loft
```

## 3. 全部 worktree 状态（13 个）

`git worktree list --porcelain` 显示 1 个主工作树 + 12 个 linked worktree：

| # | 路径 | 分支 | HEAD | 状态（冻结后） | 说明 |
|---:|---|---|---|---|---|
| 1 | `D:/Neeko-project` | `main` | `4eb0c26` | clean | 主仓库 |
| 2 | `D:/Neeko-agent-base` | `feat/agent-base-v2` | `c5be89f` | clean | 已合并入 main |
| 3 | `D:/Neeko-g8-hair-polish` | `feat/g8-hair-mesh-lookdev` | `4eb0c26` | **dirty**: 14 修改 + 1 未跟踪 | G8 进行中工作；另有多项 ignored 派生资产 |
| 4 | `D:/Neeko-m8-orchestration` | `feat/m8-orchestration-finale` | `dd06e9c` | **dirty**: 10 修改 + 4 未跟踪路径 | M8 分支领先 main 4 个 commit；工作区含 M8.5/后续 WIP |
| 5 | `D:/Neeko-orchestrator` | `feat/performance-orchestrator` | `3f575f9` | clean | 分支 tip 已在 main 历史中 |
| 6 | `.claude/worktrees/agent-a3386dd5df99efc6a` | `worktree-agent-a3386...` | `439b58f` | clean | 已合并 |
| 7 | `.claude/worktrees/agent-a42a2cb556ca30d8a` | `worktree-agent-a42a...` | `7dab007` | clean | 已合并 |
| 8 | `.claude/worktrees/agent-a456daaa4c7c623b2` | `worktree-agent-a456...` | `c9a77bf` | clean | 已合并（M4 WIP 的 merge parent） |
| 9 | `.claude/worktrees/agent-a4cade81853db110c` | `worktree-agent-a4ca...` | `3358e76` | clean | 已合并 |
| 10 | `.claude/worktrees/agent-a6da4053522e9c45a` | `worktree-agent-a6da...` | `91cd2c0` | **dirty**: 2 修改 + 1 未跟踪 | `apps/brain/src/index.ts`、`main.ts` 修改；`split-brain-store.ts` 未跟踪 |
| 11 | `.claude/worktrees/agent-ab45f82c9638f1014` | `worktree-agent-ab45...` | `91cd2c0` | **dirty**: 0 修改 + 1 未跟踪 | `scripts/eval-memory-l1.ts` 未跟踪 |
| 12 | `.claude/worktrees/agent-adc48cd243afbd37e` | `worktree-agent-adc4...` | `b6fc107` | clean | 已合并 |
| 13 | `.claude/worktrees/rendering-lab-g0-e7989f` | `claude/rendering-lab-g0-e7989f` | `e9ea099` | **dirty**: 1 修改 | `experiments/unity-urp-eval/ProjectSettings/QualitySettings.asset`（Unity 关闭时写入，非人工确认修改）；大量 Unity/证据 ignored 文件 |

所有 worktree 的暂存区均为空。逐 worktree 快照见 `D:\neeko-p0-audit\raw\worktrees\*.txt`。

### 脏 worktree 文件清单（冻结后）

**D:/Neeko-g8-hair-polish**（`feat/g8-hair-mesh-lookdev`）— 14 modified, 1 untracked, 0 staged：

```
M apps/client/public/models/neeko_lower_ilm.png
M apps/client/public/models/neeko_upper_ilm.png
M apps/client/src/scene/CyberCreamLoft.tsx
M apps/client/src/scene/VrmAvatar.tsx
M apps/rendering-lab/src/LabViewport.tsx
M docs/rendering/profiles/neeko-g7-anime.profile.json
M packages/rendering-core/src/__tests__/rendering-core.test.ts
M packages/rendering-core/src/lookdev-qa-materials.ts
M packages/rendering-core/src/rendering-profile.ts
M packages/rendering-core/src/shaders/anime-material-shader.ts
M packages/rendering-core/src/shaders/brow-through-shader.ts
M packages/rendering-core/src/shaders/eye-shader.ts
M packages/vrm-adapter/src/vrm-normalizer.ts
M scripts/derived/g7_tune_vrm_materials.mjs
?? scripts/derived/g8_fix_mesh_and_textures.py
```

**D:/Neeko-m8-orchestration**（`feat/m8-orchestration-finale`）— 10 modified, 4 untracked, 0 staged：

```
M apps/client/src/App.tsx
M apps/client/src/storage/preferences.ts
M apps/client/vite.config.ts
M packages/live2d/src/engine/avatar-runtime.ts
M packages/live2d/src/engine/deformer.ts
M packages/live2d/src/engine/mouth-solver.ts
M packages/live2d/src/engine/types.ts
M packages/live2d/src/live/signal-bus.ts
M packages/live2d/src/live2d-body-realizer.ts
M packages/live2d/src/runtime.ts
?? apps/client/src/scene/Live2DCanvas.tsx
?? apps/client/src/session/__tests__/m8-body-hotswitch.test.ts
?? apps/client/src/session/body-hotswap.ts
?? packages/live2d/src/__tests__/m8-live2d-19dim.test.ts
```

**`.claude/worktrees/agent-a6da4053522e9c45a`**：

```
M apps/brain/src/index.ts
M apps/brain/src/main.ts
?? apps/brain/src/split-brain-store.ts
```

**`.claude/worktrees/agent-ab45f82c9638f1014`**：

```
?? scripts/eval-memory-l1.ts
```

**`.claude/worktrees/rendering-lab-g0-e7989f`**：

```
M experiments/unity-urp-eval/ProjectSettings/QualitySettings.asset
```

## 4. 分支、远端、Tag 与额外引用

### 本地分支（13）

`main`, `claude/rendering-lab-g0-e7989f`, `feat/agent-base-v2`, `feat/g8-hair-mesh-lookdev`, `feat/m8-orchestration-finale`, `feat/performance-orchestrator`, `worktree-agent-a3386dd5df99efc6a`, `worktree-agent-a42a2cb556ca30d8a`, `worktree-agent-a456daaa4c7c623b2`, `worktree-agent-a4cade81853db110c`, `worktree-agent-a6da4053522e9c45a`, `worktree-agent-ab45f82c9638f1014`, `worktree-agent-adc48cd243afbd37e`。

其中只有 `feat/m8-orchestration-finale` 不是 `main` 的祖先（`git branch --no-merged main`）。

### 远端跟踪分支（6 含 HEAD）

- `origin/main` = `91cd2c0`（本地缓存，与实时 `ls-remote` 一致）
- `origin/feat/agent-base-v2` = `c5be89f`
- `origin/feat/wave2-memory-v2` = `80fd4e5`
- `origin/feat/wave3-persona-3d` = `d855bfe`
- `origin/fix/ktx2-loader-linux-test` = `bf3449a`
- `origin/HEAD -> origin/main`

说明：wave2 / wave3 / fix 三个远端分支在提交图上是独立分支，但阶段 C 已验证其树内容分别与 main 上的 squash commit `436a23c` / `9f970c8` / `23908f8` **完全一致**（`git diff` 为空），并非未整合工作。

### Tag（3，均保留）

- `archive/step3-brain-memory-bridge` → `1184544`
- `archive/step4-cloud-house-and-senses` → `3ab4e73`
- `archive/step5b-living-loft` → `2c391f6`

### 其他引用

- `refs/stash` → `8197913`（`On main: m12-wip-projection-subscribers`，附带 untracked 提交 `1a99eb0` 与 index 提交 `7a0a74a`）
- `refs/cindy/savepoints/76114580-a4dc-4b24-bc65-bd4c07c6414a` → `f945c5c`
- `refs/cindy/savepoints/e888fa24-a970-4b33-b15b-243399dc7d31` → `515c3cb`

## 5. 特殊版本管理内容检查

| 检查项 | 结果 |
|---|---|
| 进行中的 merge/rebase/cherry-pick/revert/bisect | 全部 absent（主仓库及所有 worktree） |
| Submodule | 无 `.gitmodules`；`git submodule status --recursive` 空 |
| Git LFS | `git lfs version` 存在（3.8.1），但 `git lfs ls-files` 为空；无 LFS 跟踪文件；`lfs.repositoryformatversion=0` |
| Shallow clone | 否（`git rev-parse --is-shallow-repository` = false） |
| Alternates / partial clone | 无 `.git/objects/info/alternates`；对象目录为完整 pack + loose |
| 特殊 worktree 配置 | `extensions.worktreeconfig=true`；无异常自定义 hook 被触发 |
| 未完成 Git 锁 | 无 `index.lock` / `*.lock` |
| 不可达对象 | `git fsck --no-reflogs --unreachable` 发现 105 个 unreachable commit（含近期 e4e698d / c0c8b0b / d45ec02 等）；完整 `.git` 已纳入工作区备份，bundle 仅覆盖可达 refs |

## 6. 忽略规则与忽略文件概况

`.gitignore` 覆盖：`.env*`（保留 `.env.example`）、`coverage/`、`.eval-results/`、`.mcp-trash/`、日志/OS 文件、`/data/`、`apps/*/data/`、`.ryugi/`、`tools/voice-key-wizard.html`、`.claude/skills/`、本地 VRM/GLB/Blender 源资产、`assets/`、`docs/rendering/evidence/**/*.png`、`.claude/`、Unity `Library/Temp/Obj/Logs/UserSettings/.vs/Builds` 等。`.git/info/exclude` 额外排除 `.worktrees/`、`/.cindy-worktrees/`、`.mcp-trash/`、`.claude/worktrees/`。

主仓库 `git ls-files --others --ignored --exclude-standard` 共 **278,698** 条。按顶层汇总：

| 顶层 | 条数 | 备注 |
|---|---:|---|
| `node_modules` | 210,882 | 可重建依赖；备份排除 |
| `apps` | 55,564 | 含各 app 的 `node_modules`、`dist`、`public/models/*.vrm`、`client/assets`、`rendering-lab` 实验资产、`brain/data` 等 |
| `packages` | 11,670 | 含各 package 的 `node_modules` |
| `assets` | 342 | 2.1G；模型/纹理/Blender/渲染源资产（`redesign/`、`route-b/`、`derived/`、`archive/` 等） |
| `.eval-results` | 115 | 评测日志与报告（含 L3/SMR 报告） |
| `.ryugi` | 35 | 本地工具状态/artifacts |
| `docs` | 27 | `docs/rendering/evidence/**/*.png` 重证据图（G7 QA 等） |
| `.claude` | 17 | skills 链接 + launch.json 等；`worktrees/` 另行统计 |
| `.mcp-trash` | 16 | 本地 MCP 任务报告/状态 |
| `scripts` | 15 | `__pycache__` 等 |
| `data` | 14 | `data/memory`、`data/brain`、`data/phoenix` 等 SQLite/运行时状态 |
| `.env` | 1 | 本地密钥配置；未打印内容，已纳入备份 |

**重要提示**：`docs/final-mile` 在冻结时不存在；本目录及本文件是阶段 A–D 新生成的交付物，不属于冻结前现场。主仓库在冻结时没有未跟踪文件；所有未提交工作集中在上述 4 个非主 worktree（G8、M8、agent-a6da、agent-ab45）及 rendering-lab 的 Unity 设置改动中。

## 7. 冻结时发现的异常与风险

1. **G8 正在被外部 Agent 修改**：Antigravity 在 `D:\Neeko-g8-hair-polish` 运行 `slim-neeko-vrm.mjs`（22:03:57 启动），并在 22:00–22:01 写入了派生纹理与 ILM PNG。已停止进程；`apps/client/public/models/neeko_g4_v2.vrm` 最后修改时间仍为 `20:28:56`（25,867,784 bytes），未发现 `.tmp/.part` 残留，但该命令 **未完成**，是否需要重跑待阶段 C/D 决定。
2. **Unity 关闭导致 1 行受跟踪修改**：`rendering-lab-g0-e7989f/experiments/unity-urp-eval/ProjectSettings/QualitySettings.asset` 在优雅关闭时被 Unity 写入。属于冻结动作的副作用，必须保留并交由用户决定去留，不能当作“废弃修改”清理。
3. **不可达 WIP commit**：`e4e698d`（WIP on main: 4a9749d，M7.3 事实锚定/测试改动）不在任何 ref 中，也不在 `--all` bundle 内，但存在于完整 `.git` 备份；这是阶段 C 重点核查的潜在遗漏工作。
4. **旧实验归档 commit**：`c0c8b0b`（archive(lookdev): 留档桌面合并前实验实现）同样不可达，含 G7 之前的实验实现与 `docs/NEEKO_BLENDER_REMODEL_CHECKLIST.md`，不应直接判定无价值。
5. **G8 工作未写入 CURRENT_STATE**：`docs/CURRENT_STATE.md` 只记录了 G0–G7 合并与 M8 worktree，没有提及 `D:\Neeko-g8-hair-polish` 或 Antigravity 的 G8 工作。
6. **主仓库与 worktree 认知偏差风险**：仅看 `D:\Neeko-project` 会误判“工作区完全干净、无未提交工作”；实际有 4 个非主 worktree 带未提交修改、1 个 stash、1 个未合并分支、1 个不可达 WIP commit。

## 8. 证据索引

- 官方主快照：`D:\neeko-p0-audit\raw\main_snapshot.txt`
- 各 worktree 快照：`D:\neeko-p0-audit\raw\worktrees\01_*.txt` … `13_*.txt`
- 冻结前进程列表：`D:\neeko-p0-audit\raw\processes_before_freeze.json`
- Bundle 引用列表：`D:\neeko-p0-audit\raw\bundle_heads.txt`
- 备份校验结果：`D:\neeko-p0-audit\raw\backup_verify.json`
- 备份复制日志：`D:\neeko-p0-audit\raw\robocopy_*.log`

**阶段 A 结论**：现场已冻结；主仓库 clean 但存在 5 个脏 worktree（含 Unity 副作用）、1 个未合并分支、1 个 stash、1 个未跟踪 WIP commit 及 105 个不可达 commit。可以进入阶段 B 备份（实际已在下一步完成）。

---

## 9. 恢复会话复验补记（2026-12-15 22:37–22:52 +0800）

本补记为只读复验，未改变任何受版本控制文件；新增内容仅为仓库外备份/证据与本 P0 文档。

### 9.1 冻结后发生且可解释的漂移

- 主仓库：`4eb0c26`（ahead 33）→ **`a66ad97`（ahead 35）**。`git reflog` 显示 `2026-12-15 22:33:49` 执行了 `merge feat/g8-hair-mesh-lookdev`（ort 策略，合并提交为 `a66ad97`）；实际 G8 内容提交为 `eac366c`（parent `4eb0c26`），`a66ad97` 的两个 parent 为 `4eb0c26` 与 `eac366c`，且合并 tree 与 `eac366c` 相同（`d465dc2`），属于保留分支边界的 `--no-ff` 形态合并。
- 冻结时 G8 的 14 个已修改文件 + 1 个未跟踪脚本**全部进入 `eac366c`**。恢复会话对这 15 个文件逐一做了磁盘 blob 与 `eac366c:<path>` 的哈希比对，结果 **15/15 MATCH**（证据：`D:\neeko-p0-audit\raw\phase-c-resume.txt`）。
- `eac366c` 另含 4 个冻结快照之后才重新生成/修改的文档：`docs/CURRENT_STATE.md`、`docs/rendering/evidence/qa_g7_anime/{manifest.json,metrics.json,metrics.md}`。22:15 备份中这 4 个文件的 blob 与 `4eb0c26` 完全相同，证明其改动发生在备份之后、22:33 提交之前；新旧两版均未丢失（旧版在完整备份与 `4eb0c26`，新版在 `eac366c`）。
- 合并后本地分支 `feat/g8-hair-mesh-lookdev` 被删除，`D:\Neeko-g8-hair-polish` 从 worktree 注册表移除，活动目录源文件被清空（复验时仅剩 `apps/`、`packages/` 空目录与 `node_modules/` 壳，无 `.git`，非 `node_modules` 文件数为 0）。被删分支在 22:12 bundle 中的 tip 为 `4eb0c26`；G8 实际成果已在 `main` 历史（`eac366c`、`a66ad97`）。
- `git ls-remote origin refs/heads/main` 复验仍为 `91cd2c00bca2e74a6fac7890f7d5be4a414b293e`，冻结至恢复会话期间远端无新增。

### 9.2 其余现场（与 §3–§5 一致，无新增写入）

- M8（`D:\Neeko-m8-orchestration`，`dd06e9c`）仍为 10 个已跟踪修改 + 4 个未跟踪文件（M8.5 工作）；补丁与未跟踪副本见 B 文档 §6。
- `agent-a6da…`、`agent-ab45…`、`rendering-lab-g0…` 三个 worktree 状态同 §3；其内容归属结论见 `C_WORKSPACE_CHANGE_AUDIT.md`。
- 未发现 `index.lock` 等 Git 锁。发现 `gemlatch.exe`（PID 73456，`--root D:\Neeko-agent-base`）在恢复会话期间重新运行；该 worktree 为 clean，源文件最后写入停留在 2026-12-14，未观察到活动写入。是否停止该进程未擅自决定，列入 `C_UNRESOLVED_ITEMS.md`。
- 新发现 B 初版 5 个根之外的非 worktree 目录 `D:\Neeko-Mem`、`D:\Neeko-Live2D`（及若干残留壳目录），已在 B §6 补充备份并在 C 文档登记。
- 主仓库当前唯一未跟踪条目为 `docs/final-mile/`（本 P0 系列文档，属任务交付物，非冻结前现场）。
