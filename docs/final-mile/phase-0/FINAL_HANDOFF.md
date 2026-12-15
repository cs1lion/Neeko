# P0 最终交接报告（FINAL HANDOFF）

- 项目：`D:\Neeko-project`（Neeko monorepo，远端 `https://github.com/cs1lion/Neeko`）
- 生成时间：2026-12-15 23:40 前后（Asia/Shanghai）
- 阶段：A 冻结 → B 备份 → C 审计 → D 方案 → E 整合 → F 验证与安全推送，均已执行。
- **边界**：按用户最终指令，P0 完成后**停止**，不进入“验证工作台”建设，也不启动后续 Phase 1，等待用户审阅本报告与 P0 文档。

> SHA 自引用说明：本文件属于“F + 交接”第二个文档提交，无法在提交内写入该提交自身的 SHA。已推送核验的代码基线是 `b784df1`；文档提交推送后的**最终 main SHA** 见仓库外回执 `D:\neeko-p0-audit\P0_FINAL_RECEIPT.md` 与最终对话摘要。

---

## 1. 提交清单

### 1.1 已推送到 `origin/main` 的快进范围 `91cd2c0..b784df1`：37 个提交

构成：

- 阶段 C 审计确认的历史开发提交 **35 个**（31 个非合并 + 4 个合并节点 `44e4771`、`4a9749d`、`4eb0c26`、`a66ad97`），覆盖 M3 记忆/语音/CI、M4 SAIBA 编排、M5 遥测、M6.1 闭环、UI 连续性 `d93ae4d`、G0–G8 渲染线、M7/B4/SMR 等；
- P0 新增文档提交 **2 个**：
  - `eaf0a2cf05753f2d082cc52c4744278b27812ef4` — `docs(memory): archive pre-monorepo Neeko-Mem prototype docs (2026-12-11)`（4 文件，+317）；
  - `b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2` — `docs(p0): recovery snapshot, verified backup, history/workspace audit and consolidation log`（phase-0 的 A–E 共 11 个文件）。

合并节点（尤其 G8 的 `a66ad97` 与其内容提交 `eac366c`）保留了 `--no-ff` 历史边界，未做历史改写、未 rebase、未 squash 既有提交。

### 1.2 M8 独立分支 `feat/m8-orchestration-finale`：相对 merge-base `a61180e` 共 6 个提交

| SHA | 说明 |
|-----|------|
| `16d4c45` | fix(m8.1): flow/sleep 竞态、快照顺序、useFrame 零分配 |
| `9a69fa2` | feat(m8.2): 精简语音 prompt、7 个新表情、确定性自动拟合求解器 |
| `74a8388` | feat(m8.3): 口腔音频仲裁、双 TTS 韵律、加权 WSS 跟踪、IM/里程碑提示 |
| `dd06e9c` | feat(m8.4): 抽取 `@neeko/live2d` 包、BodyRealizer v2 |
| `c67ee3e4abbb60fba98be7fc640a59891ead94d9` | **M8.5 拆分提交 1**：live2d 19 维求解器、body realizer v2、信号总线（8 文件，+1439/−282） |
| `4d0b4f4f655a7a691791888370855224dd536dad` | **M8.5 拆分提交 2（分支 tip）**：client Live2D 画布、VRM3D↔Live2D 热切换、bodyMode 持久化（6 文件，+1239/−21） |

M8 **未合并 main**，已作为新远端分支推送并设置 upstream。

### 1.3 “F + 交接”文档提交（本提交）

在 `b784df1` 之上新增 `F_BASELINE_VERIFICATION.md`、`F_REMOTE_SYNC_REPORT.md`、`FINAL_HANDOFF.md`（若有回执回填则仅在仓库外，不制造第三个提交）。推送方式仍为普通快进，推送前重新 fetch 核验。

---

## 2. 归档清单（tag / stash / 外部资产）

### 2.1 已推送的 4 个 `archive/p0/*` 附注标签（原始对象全部保留，未删 stash、未 gc）

| Tag | tag 对象 | 指向 | 内容 |
|-----|----------|------|------|
| `archive/p0-m12-wip-projection-subscribers` | `f43755b…` | stash `81979138…` | M12 WIP：projection/subscribers（stash 父 `7a0a74a` index、`1a99eb0` untracked） |
| `archive/p0-wip-m73-memory-flow-e4e698d` | `b6c9b1a…` | `e4e698d2…` | M7.3 记忆流 WIP（原不可达提交） |
| `archive/p0-archive-pre-desktop-lookdev-c0c8b0b` | `a678100…` | `c0c8b0bf…` | 桌面 LookDev 合并前检查点（含旧 Blender 清单/旧 VRM 实现） |
| `archive/p0-checkpoint-performance-orchestrator-d45ec02` | `06113db…` | `d45ec027…` | 性能编排器检查点 |

`git stash list` 仍保留 `stash@{0}: On main: m12-wip-projection-subscribers`。

另有 3 个**更早的本地历史 tag**（远端原本就没有，本次未在授权推送集合内，故仅本地 + bundle 保留）：

- `archive/step3-brain-memory-bridge` → `1184544`
- `archive/step4-cloud-house-and-senses` → `3ab4e73`
- `archive/step5b-living-loft` → `2c391f6`

### 2.2 Neeko-Mem 独立原型（已入 git）

- 复制（非移动）到 `docs/memory/archive/neeko-mem-standalone-20261211/`：`PROVENANCE.md` + `docs/DESIGN.md`、`docs/EVAL_PROTOCOL.md`、`docs/SPEC_SCENARIOS.md`，提交 `eaf0a2c`。
- 原目录 `D:\Neeko-Mem`（0 commit 的 unborn 原型仓库）保持不动；完整副本在 `D:\neeko-p0-backup\aux-dirs\Neeko-Mem`（7 文件）。

### 2.3 Neeko-Live2D 早期原型（按决策不进 git）

- 非 git 目录 `D:\Neeko-Live2D`：**241 文件 / 221,014,937 字节**，原样保留。
- 外部完整备份：`D:\neeko-p0-backup\aux-dirs\Neeko-Live2D\`。
- 逐文件 SHA-256 清单：外部 `D:\neeko-p0-backup\aux-dirs\Neeko-Live2D.manifest.csv`，并复制元数据清单 `AUX_NEEKO_LIVE2D_MANIFEST.csv`（241 行）随 P0 文档提交。
- 仓库内只留清单与来源说明，不提交大体积资产。

---

## 3. 工作区 / 未提交修改 / 忽略资产

- **主 worktree `D:\Neeko-project`**：E4 后干净，`## main...origin/main`；F 文档提交后再次干净并与远端同步。
- **M8 worktree `D:\Neeko-m8-orchestration`**：M8.5 已全部拆成 `c67ee3e`、`4d0b4f4` 两个提交，工作区干净。
- **按批准原样保留的 3 个脏 worktree（未清理、未提交、未丢弃）**：
  1. `.claude\worktrees\agent-a6da4053522e9c45a`：`apps/brain/src/index.ts`、`main.ts` 修改 + 未跟踪 `split-brain-store.ts`。阶段 C 已做 blob 哈希，证明其内容与已提交的 `3541485` **完全相同**（属检出/复制漂移，非新工作）。
  2. `.claude\worktrees\agent-ab45f82c9638f1014`：未跟踪 `scripts/eval-memory-l1.ts`，是 `308a7d7` 修复前草稿（仅 3 增 4 删差异）；保留在磁盘与 resume 补丁中。
  3. `.claude\worktrees\rendering-lab-g0-e7989f`：`experiments/unity-urp-eval/ProjectSettings/QualitySettings.asset`（约 582B）Unity 编辑器副作用改动。
- 其余 worktree（agent-base、orchestrator、a338/a42a/a456/a4ca/adc4 等）按 A/C 记录为 clean，分支与绝对路径指针未改动。
- **忽略/可重建资产**：`node_modules` 等依赖目录未纳入 22:15 文件级备份（可由 pnpm 重建）；提交对象、源码、脚本、PNG、文档均在 bundle 与文件备份内。
- **未跟踪的大体积/外部目录**：`D:\Neeko-Mem`、`D:\Neeko-Live2D`、`D:\Neeko-g8-hair-polish`（G8 源目录在分支/worktree 删除后仅剩空壳与 `node_modules`；其 15 个代码/脚本/PNG 已逐一哈希证明等于 `eac366c`，4 个 QA/状态文档新旧两版分别在备份与 `4eb0c26`/`eac366c`）。

---

## 4. 功能单元、覆盖、重复、冲突结论

- **主线已整合单元**：M3 记忆/语音/CI、M4 SAIBA Performance IR 与 headless 编排、M5 OTel 遥测、M6.1 六幕闭环、M7/B4 躯体记忆与 SMR 评测、UI 连续性、G0–G8 角色渲染/LookDev/毛发/Unity 评测线。详见 `C_FEATURE_COMPLETENESS_CATALOG.md`、`C_COMMIT_AUDIT.md`、`findings\`。
- **唯一未合并活分支**：M8（M8.1–M8.5），已独立推送，是否合并由后续评审决定；P0 不替用户做合并决策。
- **重复但非冲突的历史**：`wave2-memory-v2`/`wave3-persona-3d`/`fix/ktx2-loader-linux-test` 原支与 main 上 squash `436a23c`/`9f970c8`/`23908f8` 树完全等价（`git diff` 为空），属于“远端原支 + main squash”并存，无需再合并。
- **同名异内容**：`D:\Neeko-Mem\docs\*` 与现 `docs/memory/*` 是不同版本，已用 `archive/neeko-mem-standalone-20261211/` 隔离，未覆盖现版。
- **冲突处理**：E 阶段未发生需要改写历史的合并冲突；M8.5 是在其自有分支上提交，未与 main 合并，因此不存在强行解冲突。
- **计划外远端差异**：F2 发现远端旧分支被删、远端 0 tag；已按约束暂停并取得“不恢复旧分支、继续推送”的明确决策（见 `F_REMOTE_SYNC_REPORT.md` §1）。

---

## 5. 进程与环境收尾

- `gemlatch.exe` **PID 73456**：E0 先核查——仅监听 `127.0.0.1:3006`、无已建立连接/子任务、累计 CPU 极低、`D:\Neeko-agent-base` clean；23:13:50 使用**不带 `/F` 的 `taskkill /PID 73456` 优雅终止**，端口释放。未强杀。
- 同级 `ngrok.exe` **PID 29176** 未被点名，**保留运行**（其父 shell 已退出，隧道指向已关闭的本地 3006，实际无后端）；gemlatch 专用 Chrome/调试 profile 未关闭。二者均不影响仓库与推送，留待用户决定。
- 未修改系统环境变量、未重装依赖、未做镜像重建。

---

## 6. 测试结果（摘要，详见 `F_BASELINE_VERIFICATION.md`）

在 `b784df1`、Node v22.23.2 / pnpm 11.21.0 / `CI=true`：

| 门禁 | 结果 |
|------|------|
| `pnpm typecheck` | 退出 0，127 s |
| `pnpm lint:arch` | 1 文件 / 13 用例通过，退出 0 |
| `pnpm test` | **167 文件 / 958 用例全部通过**，退出 0（79.80 s） |
| `pnpm --filter @neeko/client build` | 退出 0，19 s（仅 chunk 体积警告） |
| M8.5 拆分提交 c1 | live2d 4/4 + 包级 typecheck 0 |
| M8.5 拆分提交 c2 | client 8/8 + 包级 typecheck 0 |

未运行/外部阻塞/历史留档失败项（M8 合并集成、M6.2 镜像重建、`eval:l1`/`verify:all` 本轮复跑、G4 QA FAIL、真实第三方联调）已在 F 报告 §3 如实列出，未掩盖、未改码凑绿。

---

## 7. 远端同步状态

- 推送前每次重新 fetch；main 为纯快进 `91cd2c0..b784df1`，M8 与 4 tag 均为新增引用；**无 force、无远端删除**。
- 推送后 `origin/main == main == b784df1`，`origin/feat/m8-orchestration-finale == 4d0b4f4`，4 tag 远端对象与 peel 目标逐一匹配，`left-right = 0/0`。
- 远端 heads 仅有 `main` 与 `feat/m8-orchestration-finale`（旧 wave/agent/fix 分支按用户决策不恢复；`feat/agent-base-v2` 本地保留 `c5be89f`）。
- F 文档提交将在最后一次快进推送后达到新的最终 SHA，以 `P0_FINAL_RECEIPT.md` 为准。

---

## 8. 备份与恢复方案

所有备份在 `D:\` 独立目录，**不在 git 工作区内**：

| 路径 | 内容 |
|------|------|
| `D:\neeko-pre-p0.bundle`（副本 `D:\neeko-p0-backup\neeko-pre-p0.bundle`） | 22:12 冻结 bundle，100,279,692 B，38 refs / 251 commits，`git bundle verify` 通过 |
| `D:\neeko-p0-backup\workspace\` | 22:15 完整工作区文件级备份，约 6.94 GB；创建时 43,388 文件 SHA 校验 0 差异（排除可重建 `node_modules`），含 `Neeko-project` 与各外部 worktree 根 |
| `D:\neeko-p0-backup\resume-2238\neeko-resume-2238.bundle` | 22:38 漂移后增量 bundle，101,058,226 B，36 refs；附 M8 tracked patch、untracked、各 worktree 补丁、`phase0-docs\`、refs/status |
| `D:\neeko-p0-backup\pre-E-20261215-231248.bundle` | E0 重新冻结 bundle，101,174,686 B，36 refs，verify okay |
| `D:\neeko-p0-backup\m85-20261215-231248\` | M8.5 改动专用：tracked patch（96,411 B）、status、4 个未跟踪文件 |
| `D:\neeko-p0-backup\post-E-20261215-232349.bundle` | E 完成 bundle，101,392,495 B，40 refs，verify okay |
| `D:\neeko-p0-backup\aux-dirs\` | `Neeko-Mem`、`Neeko-Live2D`（241 文件）+ 清单 CSV，以及 rendering-lab/wave3/g7 残留 |
| `D:\neeko-p0-audit\` | A–F 全部命令原始日志、哈希校验、`raw\phase-e\`、`raw\phase-f\` 证据与 findings |

恢复要点（详见 `B_BACKUP_AND_RECOVERY.md`）：

1. **整库对象恢复**：`git clone D:\neeko-p0-backup\post-E-20261215-232349.bundle Neeko-restored`（或 `git fetch <bundle> 'refs/*:refs/*'`），再按需 checkout `main`/M8/tag。
2. **工作区文件恢复**：关闭所有进程后，将 `workspace\Neeko-project` 等目录复制回原盘符路径；外部 linked worktree 的 `.git` 用绝对路径指向主仓 `.git\worktrees\*`，若改盘符/路径需对每个 worktree 执行 `git worktree repair`。
3. **M8.5 未提交态**（理论上已全部提交，此为双保险）：用 `m85-20261215-231248\` 内 patch 与未跟踪文件还原。
4. **单文件找回**：G8 等已提交文件直接 `git show <sha>:<path>`；未跟踪草稿从 `workspace\`、`resume-2238\` 或 `aux-dirs\` 取回。
5. **远端灾备**：main、M8 与 4 个 p0 tag 已在 GitHub；即使本地磁盘故障，也可从远端重新 clone 到文档基线（但 3 个 step tag、保留的脏 worktree 草稿与 `node_modules` 不在远端，依赖上述本地备份）。

---

## 9. 未决事项与“仍可能未推送/未归档”的内容

1. **F + 交接文档提交的最后一次推送**：执行后以 receipt 回填最终 SHA（本轮收尾动作）。
2. **3 个 `archive/step*` 历史 tag 仅本地 + bundle**，未推远端；如需异地，可后续显式 `git push origin <tag>`（本次未擅自扩大推送集合）。
3. **3 个保留脏 worktree 的未提交改动**：按批准不清理、不代提交；其来源/等价提交已记录，磁盘与补丁均有备份。是否将 ab45 草稿等转为正式提交，由用户决定。
4. **M8 未合并 main**；合并时机、PR 与冲突解决属下一阶段决策。
5. **远端已删除的 4 个旧分支**按用户决策不恢复；wave2/wave3/fix 内容在 main 等价 squash 与 bundle，`feat/agent-base-v2` 本地保留。
6. **`D:\Neeko-Mem`、`D:\Neeko-Live2D` 原目录未移动/删除**；Live2D 仅外部备份 + 清单。
7. **ngrok PID 29176 与 gemlatch Chrome profile** 仍保留，可由用户手动关闭。
8. **M6.2 镜像重建、`eval:l1`/`verify:all` 复跑、G4 QA 指标**等外部/未复跑项见 F 报告，不在 P0 宣称完成。

---

## 10. 最终基线

- 已推送并双向核验的代码/历史基线（F 验证运行点）：**`b784df1f4e1394c175d0e9ac8c010e7cf9b3e1f2`**（`origin/main`）。
- M8 基线：**`4d0b4f4f655a7a691791888370855224dd536dad`**（`origin/feat/m8-orchestration-finale`）。
- 包含 F + 交接文档的**最终 main SHA**：以 `D:\neeko-p0-audit\P0_FINAL_RECEIPT.md` 与最终对话为准（提交自引用限制，见文首说明）。

**P0 到此停止：不建设验证工作台，不启动 Phase 1，等待用户审阅。**
