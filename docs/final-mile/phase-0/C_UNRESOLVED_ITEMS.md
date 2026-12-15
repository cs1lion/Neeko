# P0 / 阶段 C-5 — 未决事项与风险清单

- 以下均为**需要用户决策或在阶段 E/F 处理**的事项；只读阶段不擅自选择破坏性方案。
- 状态：`OPEN` 待批准 / `PROTECTED` 已有备份仅待归属决策 / `NOT_VERIFIED` 未实际验证。

## A. 需要决策的工作归属（对应 D 方案选项）

| ID | 事项 | 现状与证据 | 可选处理 | 建议（仅供批准参考） |
|---|---|---|---|---|
| U-01 | **M8.5 未提交工作**（10 改 + 4 新，约 +1379/−303，含 8 测试用例） | M8 worktree `dd06e9c`；补丁 `resume-2238\m8-tracked.patch`、`untracked\m8\`；`body-hotswap.ts`/`Live2DCanvas.tsx` | (a) 在 M8 分支按“live2d 引擎 / client 热切换”拆 2 个提交；(b) 合成 1 个 `feat(m8.5)` 提交（避免中间提交不可 typecheck）；(c) 暂不提交，仅保留补丁与工作区 | **建议 (b) 或经依赖检查后 (a)**，提交前在 M8 worktree 跑其 typecheck/相关测试；不 merge main、不 force |
| U-02 | **M8 分支是否推送远端** | `feat/m8-orchestration-finale` 无远端；含 4 个已提交 + U-01 | 推送为新远端分支 / 仅本地+bundle | **建议推送新分支**做异地保护（普通 push，非 force） |
| U-03 | **M8 与 main 的整合时机** | merge-base `a61180e`，main 独有 18；`App.tsx`/`vite.config.ts`/`preferences.ts`/voice-brain 重叠，可能冲突 | P0 内 merge 并解冲突 / 推迟到专门 M8.6 集成会话 | **建议推迟 merge**：P0 只保护与推送分支，建立 main 基线；冲突解决+全量验证作为下一任务，避免在“历史整理”中改业务代码 |
| U-04 | **M12 stash（`8197913`）** | 10 文件 +396，sync-suite +231；基于旧 main，直接 pop 可能冲突 | 建归档分支/tag 后保留 stash / 在 E 尝试应用到新分支（不碰 main） / 仅依赖 bundle | **建议建 `archive/p0/m12-wip` 分支或 tag 指向 stash 提交，且不 drop stash**；是否 rebase 续作另开任务 |
| U-05 | **3 个不可达提交** `e4e698d`、`c0c8b0b`、`d45ec02` | 仅 22:15 完整 `.git` 可达；bundle 不含；分别为 M7.3 WIP、旧 LookDev 归档、编排器 rebase 前检查点 | 建 annotated tag/分支 `archive/p0/*` 并推送 / 仅保留本地与磁盘备份 | **建议建归档 tag 并推送**（新引用，无覆盖风险）；`e4e698d` 是否被 `c47cd55`/`bd56e2a` 完全取代可在续作中比对，不影响先归档 |
| U-06 | **ab45 旧草稿 / a6da 重复 worktree** | a6da 三文件 == `3541485`；ab45 文件是 `308a7d7` 修复前版本（3/4 行差异） | 保持原样 / 在对应 agent 分支留归档提交 / 批准后移除旧 worktree（**不删文件前已有补丁+整库备份**） | **P0 默认保持原样并在报告标注“已整合/已取代”**；如要清理，单独批准，禁止 `git clean`/强删 |
| U-07 | **Unity `QualitySettings.asset` 副作用** | g0 worktree，582B 补丁，Unity 关闭时写入 | 提交到 `claude/rendering-lab-g0-*` / 保留未提交 / 批准后还原该单行 | **建议保留未提交并随整库备份**，由渲染负责人决定，不代为还原 |
| U-08 | **Neeko-Mem 早期文档 / Neeko-Live2D 原型** | 无 commit/非 git；Mem 3 文档与现 `docs/memory` 同名异内容；Live2D 241 文件/210.8MB；已复制到 `aux-dirs\` | Mem 小文档归档进 main `docs/memory/archive/`；Live2D 仅外部备份+SHA 清单（体积大不建议直接进 git）/ 两者都建独立归档仓库或 orphan 分支 | **建议 Mem 入 `docs/memory/archive/neeko-mem-standalone-20261211/`；Live2D 保留外部备份并在仓库留清单与说明**；是否建 orphan 归档分支由用户定 |
| U-09 | **P0 文档提交方式** | `docs/final-mile/phase-0/` 当前未跟踪（A/B/C/D + 后续 E/F/HANDOFF） | A–D 一个 docs 提交、E/F 后第二个提交 / 全部最终一个提交 / 不提交仅本地 | **建议分 2 个 docs 提交**（计划基线、执行与验证报告），随 main 普通推送；提交信息标明 P0 恢复归档 |
| U-10 | **gemlatch 进程（PID 73456）** | `--root D:\Neeko-agent-base --enable-shell-exec`（恢复会话时在运行）；该 worktree clean、无新写入 | 停止 / 保留 | 未擅杀；若进入 E/F 前需要绝对静止，建议用户退出该 Agent 或授权停止 |

## B. 资产/远端/环境风险

| ID | 风险 | 说明 | 缓解 |
|---|---|---|---|
| R-01 | **忽略的二进制与证据无远端副本** | 所有 `*.vrm`（生产模型、G3/G4/G7/G8 派生）、`assets/` 源文件（约 2.1GB）、664 张渲染 PNG、`.env`、`data/*.sqlite` 不在 git；G8 活动目录已清空 | 仅本地 22:15 完整备份（7.09GB，排除 node_modules）与 `aux-dirs`；如需异地，建议后续拷至外置盘/对象存储。P0 不擅自 LFS 化（会改写历史/增加体积） |
| R-02 | **远端可能在 F 前变化** | 当前实时 `origin/main=91cd2c0`，本地可快进；但推送前仍需重新 `git fetch` 并比对 | 若出现远端新提交或非快进，**立即停止**，不 force、不 rebase 改写，交用户决定 |
| R-03 | **M8 验证可能暴露既有失败** | M8.5 未跑测试；main 侧 `d93ae4d` 无测试、G4 QA 为 FAIL 留档、flow-race P0 在 M8 才修 | F 如实记录，区分“历史既有失败”与“整合引入”；不为转绿修改无关业务代码 |
| R-04 | **依赖/锁文件** | main 与 M8 的 `node_modules` 均在；G8 未改 package/lock，M8 含 `@neeko/live2d` 抽取可能涉及 workspace/lock | 若 F 需要 `pnpm install --frozen-lockfile`，失败则记录网络/store 原因，不擅自升级依赖 |
| R-05 | **文档计数漂移** | `CURRENT_STATE.md:9` 称 155 文件/882 测试；findings 记录当前树测试文件约 167（G8 又增）；`FLOW_CLOSURE_PLAN.md` 停在 `fd4bbb3`；`CURRENT_STATE.md:11` 仍写“G0–G7”而第 5/26 行已写 G8 | 不在 P0 中“美化”数字；F 以实际 `pnpm test` 输出为准，文档修正可作为独立 docs 提交（需批准） |
| R-06 | **备份未做恢复演练的部分** | 22:12 bundle 做过 mirror 克隆与 ref 比对（B §1）；7GB 工作区做过创建时 SHA 全量比对；恢复会话未重跑整库哈希（源已漂移） | 如需额外保证，E 前对备份自身清单复核；恢复步骤见 B §4 |
| R-07 | **cindy/工具内部引用** | `refs/cindy/savepoints/*` 与 `.ryugi/`、`.mcp-trash/` 为外部工具状态 | 已随 bundle/文件备份；P0 不推送、不删除 |

## C. NOT_VERIFIED 清单（不得在最终报告写成通过）

1. `pnpm typecheck` / `lint:arch` / `test` / client build 在 `a66ad97` 的实际结果——阶段 F 执行前为 **NOT_VERIFIED**。
2. M8 分支与 M8.5 工作区的 typecheck/单测——**NOT_VERIFIED**。
3. `pnpm eval:golden/eval:l1/eval:memory/verify:*` 等历史声称——P0 未复跑。
4. G8 提交信息中的 DCC/DC、clip、VRAM 等指标——仅有仓库内 JSON/MD，未独立复算。
5. 备份到异机/外置介质的可恢复性——仅在本机做过 bundle 镜像演练与创建时哈希；未做异机整盘恢复。
6. 三个不可达提交 `e4e698d`/`c0c8b0b`/`d45ec02` 与现有 main 的语义等价程度——仅做了 stat/主题判断，未逐 hunk 判定是否完全被取代；归档优先，不做删除结论。

## D. 已确认“不是遗漏”的事项

- `origin/feat/wave2-memory-v2`、`origin/feat/wave3-persona-3d`、`origin/fix/ktx2-loader-linux-test` 与 main 上对应 squash 提交树完全相同（`git diff --quiet` 退出 0）。
- `feat/agent-base-v2`、`feat/performance-orchestrator` 及 5 个已合并 agent worktree 的 tip 均为 main 祖先或有远端备份。
- G8 冻结工作区 15 个文件与 `eac366c` 哈希一致；G8 目录清空发生在提交与 worktree 删除之后，且有完整备份。
- 主仓库当前无暂存内容、无 merge/rebase/cherry-pick 进行中、无 submodule/LFS 跟踪对象（A §5）。
