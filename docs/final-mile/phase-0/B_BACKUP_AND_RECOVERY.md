# P0 / 阶段 B — 可恢复备份与验证

- **备份建立时间**: `2026-12-15 22:12–22:15 +0800`（在阶段 A 冻结之后、任何整合操作之前）
- **备份位置（均在仓库之外）**: `D:\neeko-pre-p0.bundle` 与 `D:\neeko-p0-backup\`
- **备份源**: 主仓库 `D:\Neeko-project` + 全部 4 个外部 linked worktree（`D:\Neeko-agent-base`、`D:\Neeko-g8-hair-polish`、`D:\Neeko-m8-orchestration`、`D:\Neeko-orchestrator`）；主仓库内 `.claude/worktrees/` 下 8 个 linked worktree 随主仓库一并备份。
- **未修改源工作区**。

## 1. Git 历史备份（Bundle）

### 执行命令

```bash
cd /d/Neeko-project
git bundle create ../neeko-pre-p0.bundle --all
git bundle verify ../neeko-pre-p0.bundle
cp -p ../neeko-pre-p0.bundle /d/neeko-p0-backup/neeko-pre-p0.bundle
```

### 结果

| 项目 | 值 |
|---|---|
| 主路径 | `D:\neeko-pre-p0.bundle` |
| 副本路径 | `D:\neeko-p0-backup\neeko-pre-p0.bundle` |
| 大小 | 96 MiB（100,663,296 bytes 左右） |
| SHA-256（两份相同） | `a13952b5127f83ab67119907f419e257cd2fef36a46ca8fa0dc342de5bfd307e` |
| `git bundle verify` | `is okay`；`The bundle records a complete history.`；hash algorithm `sha1` |
| 包含 refs | **38**（含 `HEAD`、13 个 `refs/heads/*`、6 个 `refs/remotes/origin/*`、3 个 `refs/tags/*`、`refs/stash`、2 个 `refs/cindy/savepoints/*`，以及 12 个 linked worktree 的 `worktrees/*/HEAD`） |
| 可达 commit 数 | **251**（与冻结时 `git rev-list --all --count` 一致） |

引用清单见 `D:\neeko-p0-audit\raw\bundle_heads.txt`。

### 恢复演练（已执行）

在仓库外新建临时恢复目录，从 bundle 镜像克隆并比对全部引用：

```bash
git clone --mirror D:/neeko-pre-p0.bundle D:/neeko-p0-audit/restore-test/repo.git
git -C D:/neeko-p0-audit/restore-test/repo.git for-each-ref --format='%(refname) %(objectname)' | sort
```

验证结果：

- `original_refs.txt` 与 `restored_refs.txt` **diff 为空**（全部本地分支、远端跟踪分支、Tag、stash、cindy savepoints 的 SHA 一致）。
- 恢复仓库 `HEAD = 4eb0c2652a5ba4fddf82c47094c2852ad06cbe22`，`rev-list --all --count = 251`。
- `git fsck --full` 无输出（通过）。

**边界说明**：Git bundle 只打包从 refs 可达的对象。冻结时 `git fsck --no-reflogs --unreachable` 发现的不可达 commit（如 `e4e698d`、`c0c8b0b`、`d45ec02`）**不在 bundle 中**，但已通过下面的完整工作区备份（含 `.git` 目录）保护。验证：`git --git-dir=D:/neeko-p0-backup/workspace/Neeko-project/.git cat-file -t e4e698d` → `commit`；`c0c8b0b` → `commit`。

## 2. 完整工作区快照

### 方法

使用 Windows `robocopy` 逐根复制，保留文件内容、时间戳、属性；`/XJ` 避免 junction 循环；`/SL` 保留符号链接语义（见下）；仅排除 `node_modules` 目录。**没有排除** `assets/`、`data/`、`docs/rendering/evidence`、`.env`、`.eval-results`、`.mcp-trash`、`.ryugi`、Unity `Library/` 等任何 ignored/本地内容。

```powershell
robocopy <src> <dst> /E /XJ /SL /XD node_modules /COPY:DAT /DCOPY:DAT /R:1 /W:1 /MT:16 /NP /NFL /NDL /LOG:<log>
```

| 备份子目录 | 源 | 复制文件数 | 复制字节数（robocopy 报告） | 跳过的目录数（含 node_modules） |
|---|---|---:|---:|---:|
| `D:\neeko-p0-backup\workspace\Neeko-project` | `D:\Neeko-project`（含 8 个 `.claude/worktrees/*`） | 40,207 | 6.130 GB（6.13 GiB） | 84 |
| `...\Neeko-agent-base` | `D:\Neeko-agent-base` | 834 | 36.30 MB | 9 |
| `...\Neeko-g8-hair-polish` | `D:\Neeko-g8-hair-polish` | 1,006 | 374.30 MB | 12 |
| `...\Neeko-m8-orchestration` | `D:\Neeko-m8-orchestration` | 720 | 38.96 MB | 10 |
| `...\Neeko-orchestrator` | `D:\Neeko-orchestrator` | 613 | 35.60 MB | 8 |
| **合计** | 5 个根 | **43,380**（robocopy） | ~6.62 GB | 123 |

> 哈希校验清单中的文件数为 **43,388**（比 robocopy 多 8 个：5 个 `.claude/skills/*` 链接目标内容与相关目录条目在逻辑清单中的计法差异；见下）。

### 明确排除的内容及理由

- **所有 `node_modules` 目录**（123 个目录；主仓库 ignored 列表中有 210,882 条 `node_modules/*` 记录；主仓库顶层 `node_modules` 约 385 MB，G8 worktree 的 `node_modules` 约 385 MB）：可由 `pnpm install --frozen-lockfile` 重建的第三方依赖；其中含大量 pnpm junction，直接复制有循环/失效风险。
- 除此之外 **无任何排除**。包括：
  - 主仓库 `.git/`（157 MB，含不可达对象与 reflog）；
  - 主仓库及所有 worktree 的已跟踪、未跟踪、已暂存（无）和 ignored 文件；
  - `.env`（本地配置，未在文档中展开内容）；
  - `assets/`（2.1 GB）、`data/`（31 MB）、`docs/`（29 MB，含 ignored 证据 PNG）、`.eval-results/`、`.mcp-trash/`、`.ryugi/`、`.claude/`（含 skills 与 worktrees）；
  - Unity `experiments/unity-urp-eval/Library/` 等缓存（为保持工作区完整一致，未排除）。

### 符号链接说明

主仓库 `.claude/skills/` 下有 5 个指向 `.agents/skills/*` 的链接（`capture-idea`、`code-review`、`diagnosing-bugs`、`neeko-journal`、`repo-slimming`）。`robocopy /XJ` 跳过了这些 reparse point；备份中已用 **独立目录副本** 物化其内容（不依赖源链接）。这保证备份可独立读取；内容与原链接目标一致。原仓库的链接未被改动。

## 3. 一致性验证

在仓库外运行 `D:\neeko-p0-audit\verify_backup.py`：对 5 个根逐文件生成逻辑清单（相对路径、类型、大小、SHA-256），跳过 `node_modules`，对目录链接跟随到目标内容进行逻辑比较，然后比较源与备份。结果保存于 `D:\neeko-p0-audit\raw\backup_verify.json`。

| 根 | 结果 | 文件数 | 目录数 | 字节数 | missing / extra / changed |
|---|---|---:|---:|---:|---|
| `Neeko-project` | **OK** | 40,215 | 3,937 | 6,582,427,750 | 0 / 0 / 0 |
| `Neeko-agent-base` | **OK** | 834 | 221 | 38,067,660 | 0 / 0 / 0 |
| `Neeko-g8-hair-polish` | **OK** | 1,006 | 177 | 392,488,924 | 0 / 0 / 0 |
| `Neeko-m8-orchestration` | **OK** | 720 | 110 | 40,859,790 | 0 / 0 / 0 |
| `Neeko-orchestrator` | **OK** | 613 | 93 | 37,339,388 | 0 / 0 / 0 |
| **合计** | **all_ok = true** | **43,388** | **4,538** | **7,091,183,512** | **0 / 0 / 0** |

- 首次校验因 5 个 skills 链接在备份中被物化为目录而报 `missing`；物化后以逻辑内容重跑，全部通过。
- 备份中 `.git` 可直接读取：`git --git-dir=... for-each-ref | wc -l = 25`（本地 refs 数量与冻结时一致）；`main = 4eb0c26...`；`e4e698d`/`c0c8b0b` 对象可读。
- 校验过程中备份可读、可遍历、可哈希；源与备份内容逐字节一致。

## 4. 恢复方法

### 4.1 仅恢复 Git 历史（不含工作区文件）

```powershell
git clone --mirror D:\neeko-pre-p0.bundle D:\neeko-restore-repo.git
git -C D:\neeko-restore-repo.git fsck --full
git -C D:\neeko-restore-repo.git for-each-ref --format="%(refname) %(objectname)"
```

Bundle 包含分支、Tag、stash、cindy savepoints 和 worktree HEAD 引用，但不包含未提交修改、未跟踪/ignored 文件、`.git` 中的不可达对象或 worktree 元数据；要恢复这些内容必须使用 4.2 的完整工作区快照。

### 4.2 完整恢复到冻结状态（推荐，需在无进程写入时执行）

1. 停止所有可能写入仓库的 Agent/Editor/脚本（参考阶段 A §1）。
2. 先保留当前现场（不要删除）：把现有目录重命名为 `<name>.before-p0-restore`，例如：
   ```powershell
   Move-Item D:\Neeko-project D:\Neeko-project.before-p0-restore
   Move-Item D:\Neeko-agent-base D:\Neeko-agent-base.before-p0-restore
   Move-Item D:\Neeko-g8-hair-polish D:\Neeko-g8-hair-polish.before-p0-restore
   Move-Item D:\Neeko-m8-orchestration D:\Neeko-m8-orchestration.before-p0-restore
   Move-Item D:\Neeko-orchestrator D:\Neeko-orchestrator.before-p0-restore
   ```
3. 将备份复制回原路径（保持目录名与盘符，linked worktree 的 `.git` 文件使用绝对路径指向 `D:/Neeko-project/.git/worktrees/...`）：
   ```powershell
   Copy-Item D:\neeko-p0-backup\workspace\Neeko-project D:\Neeko-project -Recurse
   Copy-Item D:\neeko-p0-backup\workspace\Neeko-agent-base D:\Neeko-agent-base -Recurse
   Copy-Item D:\neeko-p0-backup\workspace\Neeko-g8-hair-polish D:\Neeko-g8-hair-polish -Recurse
   Copy-Item D:\neeko-p0-backup\workspace\Neeko-m8-orchestration D:\Neeko-m8-orchestration -Recurse
   Copy-Item D:\neeko-p0-backup\workspace\Neeko-orchestrator D:\Neeko-orchestrator -Recurse
   ```
   - `.claude/skills/*` 在备份中是普通目录副本，可保留；如需恢复原链接，可在确认后重建。
   - 若恢复到不同盘符/路径：需执行 `git worktree repair` 或重新 `git worktree add`，并手动更新外部 worktree 的 `.git` 文件中的 `gitdir:` 路径。
4. 恢复依赖（可选，仅运行需要时）：在各根执行 `pnpm install --frozen-lockfile`（依赖 pnpm store / 网络）。
5. 验证：
   ```powershell
   git -C D:\Neeko-project status --short --branch
   git -C D:\Neeko-project fsck --full
   git -C D:\Neeko-project log --oneline -5
   git -C D:\Neeko-project worktree list
   ```
   预期：`main` clean、ahead 33；HEAD `4eb0c26`；`git worktree list` 13 个；5 个脏 worktree 的状态与 `A_WORKSPACE_SNAPSHOT.md` §3 一致；`e4e698d` 等不可达对象可读。

### 4.3 从 Git 历史中找回不可达对象（无需整库恢复）

如果只需查看/恢复不可达 WIP（例如 `e4e698d`），在**冻结时的 `.git`** 下执行：

```bash
git show e4e698d
git branch recover/m7-3-wip e4e698d   # 仅在批准后执行；会创建新分支
```

或在备份 `.git` 上只读查看：

```bash
git --git-dir=D:/neeko-p0-backup/workspace/Neeko-project/.git show --stat e4e698d
```

## 5. 备份完整性结论

- Bundle：**已通过** `git bundle verify`、引用比对与镜像克隆恢复演练。
- 工作区快照：**已通过** 全量 SHA-256 比对（0 missing / 0 extra / 0 changed），可读。
- 所有本地分支、Tag、stash、cindy 引用、worktree HEAD 均在 bundle 中；全部工作区文件（含未提交、未跟踪、重要 ignored 文件与不可达 Git 对象）均在完整快照中。
- 未排除任何“可能重要”的资产；唯一排除项为可重建的 `node_modules`，已在上面记录。
- 证据：`D:\neeko-p0-audit\raw\backup_verify.json`、`robocopy_*.log`、`bundle_heads.txt`、`restored_refs.txt`、`original_refs.txt`、`bundle_clone.log`。

**阶段 B 结论**：可靠备份已建立并验证；满足进入阶段 C 的前提。

---

## 6. 恢复会话增量保护（2026-12-15 22:38–22:52 +0800）

由于 §1–§5 的备份建立于 22:12–22:15，而 22:33 主仓库新增了 G8 合并（`eac366c`/`a66ad97`）且 G8 worktree 随后被清空，在任何整合动作之前追加以下只读/外部备份：

1. **增量 bundle**：`D:\neeko-p0-backup\resume-2238\neeko-resume-2238.bundle`（101,058,226 字节，`git bundle verify` = okay，36 个 refs）。包含 22:38 全部可达引用，含 `a66ad97`、`eac366c`、`refs/stash`、两个 `refs/cindy/savepoints`。当前引用与各脏 worktree 状态文本：`D:\neeko-p0-backup\resume-2238\refs-and-status.txt`。
2. **脏 worktree 补丁 + 未跟踪文件副本**（均在 `D:\neeko-p0-backup\resume-2238\`）：
   - `m8-tracked.patch`（约 96 KB，M8 的 10 个已跟踪文件改动）与 `untracked\m8\`（4 个新文件：`Live2DCanvas.tsx`、`body-hotswap.ts`、`m8-body-hotswitch.test.ts`、`m8-live2d-19dim.test.ts`）；
   - `a6da-tracked.patch` 与 `untracked\a6da\split-brain-store.ts`；
   - `ab45` 无已跟踪改动，副本为 `untracked\ab45\eval-memory-l1.ts`；
   - `g0unity-tracked.patch`（`QualitySettings.asset`，582 字节）。
3. **P0 文档副本**：`resume-2238\phase0-docs\`（A/B 初版）。
4. **补充目录备份** `D:\neeko-p0-backup\aux-dirs\`（robocopy `/E /XJ /SL`，排除可重建 `node_modules`；日志 `D:\neeko-p0-audit\raw\robocopy_aux_*.log`）：
   - `Neeko-Mem`：7 个文件（无任何 commit 的独立原型仓库，含 3 份早期 memory 文档）；
   - `Neeko-Live2D`：241 个文件 / 210.8 MB（含 `assets/` 118 项；早期独立 WebGL2 Live2D Studio 原型）；
   - `Neeko-rendering-lab`：1 个非依赖文件（残留壳，真正 G0–G6 成果在已备份的 `.claude/worktrees/rendering-lab-g0-*`）；
   - `Neeko-wt-wave3`：1 个日志文件；
   - `Neeko-g7-anime-lookdev`：0 个源文件（仅 `node_modules` 壳，成果已由 `4eb0c26` 合并）。
5. **分层覆盖边界（重要）**：
   - 22:12 bundle：冻结时 38 refs / 251 commits，**不含** 22:33 的 G8 提交。
   - 22:38 增量 bundle：36 refs（G8 本地分支与其 linked-worktree HEAD 引用随删除减少 2 个），包含当前 `main` 全部提交。
   - 22:15 完整工作区快照：仍是未提交修改、未跟踪/ignored 文件以及不可达 Git 对象（`e4e698d`、`c0c8b0b`、`d45ec02` 等）的唯一全量副本。
   - M8/a6da/ab45/g0 另有独立补丁与单文件副本，可不依赖整库直接恢复。
6. **未在恢复会话重跑 7 GB 全量 SHA 比对**：源工作区在备份后已发生可解释漂移（G8 清空、main 前进），直接用旧校验脚本比对“源 vs 备份”会出现预期内差异。备份目录自身创建后未被写入；创建时的逐文件校验结论以 §3 为准，恢复会话仅抽查 G8 关键文件可读且与 `eac366c` 哈希一致。若 E 阶段前需要复核，应针对**备份目录自身清单/哈希**重跑 `D:\neeko-p0-audit\verify_backup.py` 的清单模式，而不是与已漂移的源目录直接比较。
