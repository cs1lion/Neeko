# P0 / 阶段 D — 整合方案（待批准，未执行）

- 制定时间：2026-12-15 22:58（+0800）。
- **本文件仅为方案。阶段 E/F 的任何 commit、tag、push、worktree 操作均未开始；必须收到用户明确批准后才执行。**
- 最高优先级：不丢工作、保留提交边界、只做快进推送、不 force、不删分支/worktree/stash、不把无法解释的修改当废弃内容。

## 1. 目标基线与非目标

- **最终主分支**：`main`，当前基线 `a66ad97`（G8 合并）。远端 `origin/main` 实时为 `91cd2c0`，缓存 ahead 35 / behind 0。
- P0 目标：把所有有效工作“落到提交/归档引用/异地备份”，把 `main` 以普通快进推到远端，并产出真实验证报告与恢复说明。
- **非目标**：不在 P0 解决 M8↔main 合并冲突、不修业务 Bug、不重写历史、不 squash 35 个提交、不清理已合并 worktree/分支（除非另行明确批准）。

## 2. 建议的 E 阶段操作顺序（每步可核对、可回滚）

> 下列命令为批准后执行的脚本级计划；实际输出逐条写入 `E_CONSOLIDATION_LOG.md`。所有 `git commit` 均在对应 linked worktree 内完成，不切换主工作树分支。

### 步骤 E0 — 执行前最后冻结与第三层保护

1. 记录时间、`main`/M8 SHA、`status`、`ls-remote`；如用户授权，退出/停止仍可能写 M8 的 Agent（当前仅见 gemlatch 在 agent-base，clean；见 U-10）。
2. 再建一个执行前 bundle（覆盖 E 开始瞬间全部 refs）：
   `git -C D:\Neeko-project bundle create D:\neeko-p0-backup\pre-E-<时间戳>.bundle --all` 并 `verify`。
3. 把 M8 补丁/未跟踪目录再复制一份带时间戳快照（已有 `resume-2238`，此步为幂等双保险）。
- 回滚：该步只新增仓库外文件，无需回滚。

### 步骤 E1 — M8.5 工作区形成提交（U-01/U-02）

位置：`D:\Neeko-m8-orchestration`（`feat/m8-orchestration-finale`，HEAD `dd06e9c`）。

- 提交前先跑**定向验证并如实记录**（不修改无关代码）：
  - `pnpm --filter @neeko/live2d test -- m8-live2d-19dim`（或仓库实际 vitest 过滤写法）；
  - 对 `apps/client/src/session/__tests__/m8-body-hotswitch.test.ts` 跑定向 vitest；
  - 若包脚本支持，跑 M8 worktree 的 typecheck。
  - 失败不阻塞“保护提交”，但必须在 E 日志与 F 报告中标红，且提交信息不谎称 green（可用 `wip(m8.5): ... (preserve uncommitted work; targeted tests <结果>)`）。
- 提交粒度（**二选一，批准时指定；默认方案 A 失败则降级 B**）：
  - **方案 A（2 个逻辑提交，保留边界）**：
    1. `feat(live2d): M8.5 19-dim solver, deformer/runtime/signal-bus and tests`
       — `packages/live2d/**`（9 个修改中的引擎/运行时文件 + `__tests__/m8-live2d-19dim.test.ts`）。
    2. `feat(client): M8.5 Live2D canvas, body hot-swap, bodyMode persistence and tests`
       — `apps/client/**`（`App.tsx`、`vite.config.ts`、`preferences.ts`、`Live2DCanvas.tsx`、`body-hotswap.ts`、`m8-body-hotswitch.test.ts`）。
    - 风险：第 1 个提交可能因 client 尚未接线而独立 typecheck 不完整；若 E 中发现拆分导致中间提交不可编译，**停止拆分并改用方案 B**，不强行制造坏历史。
  - **方案 B（1 个 M8.5 提交，推荐兜底）**：上述 14 个路径合为
    `feat(m8.5): Live2D 19-dim channels, VRM3D<->Live2D hot-swap and persistence`。
- 提交后核对：`git status` 应无遗留已跟踪改动（未跟踪忽略文件保持不动）；`git show --stat HEAD` 文件清单与 C 工作区审计 14 项一致；记录新 SHA。
- **不 merge 进 main**（U-03 建议推迟）。
- 回滚：提交仅在本地 M8 分支、未推送前可用 `git reset --soft dd06e9c` 撤销提交并完整保留工作区改动（**禁止 `--hard`**）；或直接用 `resume-2238\m8-tracked.patch` + 未跟踪副本恢复。

### 步骤 E2 — 归档引用：stash / 不可达提交（U-04/U-05）

在主仓库创建**新的 annotated tags**（不移动/删除任何原引用，不 drop stash）：

- `archive/p0-m12-wip-projection-subscribers` → `8197913`（stash 提交；其父 `7a0a74a`/`1a99eb0` 随 tag 可达）。
- `archive/p0-wip-m73-memory-flow-e4e698d` → `e4e698d`。
- `archive/p0-archive-pre-desktop-lookdev-c0c8b0b` → `c0c8b0b`。
- `archive/p0-checkpoint-performance-orchestrator-d45ec02` → `d45ec02`。
- 可选：为 G8 合并点加 `archive/p0-g8-merged-a66ad97`（非必需，因合并节点本身已保留；默认不加，避免 tag 噪声）。

命令形态：`git -C D:\Neeko-project tag -a <name> <sha> -m "P0 recovery archive ..."`。
- 回滚：tag 为新增引用，未推送前 `git tag -d <name>` 即可，不影响提交对象与 stash。

### 步骤 E3 — 早期原型归档（U-08）

- **Neeko-Mem（小，建议入 git）**：把 `D:\Neeko-Mem\docs\{DESIGN,EVAL_PROTOCOL,SPEC_SCENARIOS}.md`（以及 `AGENTS.md`/`package.json`/`tsconfig.json`/`.gitignore` 如批准）复制到
  `D:\Neeko-project\docs\memory\archive\neeko-mem-standalone-20261211\`，在 main 形成一个 **docs-only 提交**：
  `docs(memory): archive pre-monorepo Neeko-Mem prototype docs (2026-12-11)`。
  - 复制而非移动；`D:\Neeko-Mem` 原目录保留不动。
- **Neeko-Live2D（210.8 MB，默认不进 git）**：在 `docs/final-mile/phase-0/` 增加一份 `AUX_ASSET_MANIFEST.md`（路径、文件数、字节数、可选 SHA-256 清单生成结果、备份位置 `aux-dirs\Neeko-Live2D`），随 P0 文档提交；不把大体积 assets 提交进 main。若用户要求异地/独立归档仓库，作为 E 中可选项另行确认。
- 回滚：docs 提交未推送前可 soft reset；外部目录始终未被修改。

### 步骤 E4 — P0 文档第一批提交（U-09）

- 将 `docs/final-mile/phase-0/` 中 **A/B/C/D** 与 E 执行日志（E 过程中写）、`E_FINAL_CHANGESET_AUDIT.md` 形成提交：
  `docs(p0): recovery snapshot, verified backup, history/workspace audit and approved consolidation log`。
- F 报告与 `FINAL_HANDOFF.md` 因含真实推送 SHA，放在 F 完成后的第二个 docs 提交（见 F3）。
- 提交前 `git status` 核对：只暂存 `docs/final-mile/`（及 E3 的 archive 文档），不夹带任何业务代码、`.env`、数据或忽略资产。
- 回滚：soft reset 到 E 前 main SHA；文件保留为未跟踪/未暂存。

### 步骤 E5 — 整合后变更集审计（产出 `E_FINAL_CHANGESET_AUDIT.md`）

逐项核对并记录：

1. M8 新提交文件清单 == C 审计 14 项；无遗漏、无额外文件。
2. main 工作区除 P0 文档/归档文档外无意外修改；`git status` 干净（忽略文件除外）。
3. 所有应保留引用：main、M8、各本地分支、3 个原 tag、4 个新 archive tag、stash、cindy 均存在（`for-each-ref` 前后对比）。
4. 未删除任何分支/worktree/stash；G8 虽已在冻结后被外部删除，但其提交在 main 且有 bundle（在报告中说明，非 E 操作）。
5. 记录 E 前后 SHA、每步命令结果与恢复方法。

## 3. 阶段 F — 验证与安全推送（需在 E 完成后、推送前再次确认）

### F1 — 本地验证（在 `a66ad97` + E 文档提交上；真实输出写入 `F_BASELINE_VERIFICATION.md`）

按根 `package.json` 实际脚本执行（main 已有 `node_modules`；如需安装先 `pnpm install --frozen-lockfile` 并记录）：

1. `pnpm typecheck`
2. `pnpm lint:arch`
3. `pnpm test`（vitest 全量；记录文件/用例数与失败详情）
4. `pnpm --filter @neeko/client build`（CI 同款构建）
5. 可选 CI 对齐项：`pnpm eval:l1`（若耗时/环境允许）。

M8 定向测试结果来自 E1，单独列节。**不为转绿修改无关源码**；区分：历史既有失败（如 G4 QA FAIL 留档、flow-race P0 待 M8 合并、UI 无测试）与本次文档/提交整理引入的失败（理论上 docs-only 与分支提交不影响 main 代码）。

### F2 — 推送前远端比对（强制门禁）

```powershell
git -C D:\Neeko-project fetch origin --prune
git -C D:\Neeko-project rev-parse origin/main
git -C D:\Neeko-project rev-list --left-right --count origin/main...main
```

- 仅当 `origin/main` 仍为 `91cd2c0`（或其新提交经确认已整合且本地为正常快进）、且本地领先提交全部为预期内容时，才执行普通推送。
- **若远端出现未知新提交、需要 force/rebase、或任何非快进：立即停止，写 `F_REMOTE_SYNC_REPORT.md` 标记 BLOCKED，交用户决定。**

### F3 — 推送内容（均为新增或快进，禁止 force）

1. `git push origin main`（预期 `91cd2c0..<E-docs-SHA>` 快进；范围约 35 + E3/E4 文档提交）。
2. `git push origin feat/m8-orchestration-finale`（新远端分支；含 M8.1–8.4 + E1 的 M8.5）。
3. `git push origin refs/tags/archive/p0-*`（4 个新归档 tag；如批准）。
4. **不推送**：cindy 内部引用、被删除的 G8 分支（成果已在 main）、任何 `worktree-agent-*` 临时分支（除非用户另行要求）。

推送后：

```powershell
git -C D:\Neeko-project fetch origin --prune
git -C D:\Neeko-project status -sb
git -C D:\Neeko-project log --all --graph --decorate --oneline
git -C D:\Neeko-project ls-remote origin refs/heads/main refs/heads/feat/m8-orchestration-finale "refs/tags/archive/p0-*"
```

核对本地/远端 SHA 一致，写 `F_REMOTE_SYNC_REPORT.md`（推送前后 SHA、推送命令、远端核对、未推送项及原因）。

### F4 — 收尾文档

- 写 `FINAL_HANDOFF.md`，回答任务“最终交付报告”的 14 个问题；数字以实际命令输出为准，不能确认的标 `NOT_VERIFIED`。
- 把 F 两份报告 + HANDOFF 作为**第二个 docs 提交**，再次普通快进推送 main（F3 之后新增一个 docs commit，属正常 FF）。
- 最终再核对一次 `origin/main == 本地 main == 第二个 docs 提交 SHA`。

## 4. 预期提交图（E/F 后）

```text
origin/main 91cd2c0
   └─(既有 35 commits，含 4 个合并节点)─ a66ad97
        ├─ E3: docs(memory): archive Neeko-Mem prototype   (可选)
        ├─ E4: docs(p0): A–E audit/plan/log
        └─ F4: docs(p0): verification, remote sync, handoff
feat/m8-orchestration-finale:
   dd06e9c └─ E1: feat(m8.5) ... (1 或 2 个提交)
archive tags: p0-m12 / p0-e4e698d / p0-c0c8b0b / p0-d45ec02
```

## 5. 回滚总表

| 阶段 | 失败/反悔情形 | 恢复手段（不使用 `reset --hard`、不删备份） |
|---|---|---|
| E1 | M8 提交拆分失败或测试异常 | `git reset --soft dd06e9c` 保留改动；或用 `resume-2238` 补丁/未跟踪副本还原；分支未推送，无远端影响 |
| E2/E3 | 归档 tag/文档提交不符合预期 | 未推送前删本地新 tag；main docs 提交 `reset --soft <pre-E SHA>`，文件保留 |
| F1 | 验证失败 | 不阻塞“保护提交/归档”，但 F 报告如实记录；是否推送由用户按失败性质决定；不擅自改代码 |
| F2 | 远端非快进/有新提交 | 立即停止；本地所有提交与 bundle 完好；生成差异报告等待决策，禁止 force |
| F3 | 推送中断/被拒 | 本地与 bundle 不受影响；按报错处理，不重试 force；用 `ls-remote` 核对远端实际状态后再决定 |
| 任意时刻 | 需要整库恢复 | B §4：22:12/22:38 bundle、22:15 完整工作区、`resume-2238` 补丁、`aux-dirs`；恢复到新目录后 `git worktree repair` |

## 6. 批准清单（请逐项确认或修改）

1. **U-01 M8.5 提交粒度**：方案 A（2 提交，失败降级为 1 个）／方案 B（直接 1 个）／暂不提交仅保留补丁。
2. **U-02 M8 分支推送**：推送新远端分支／暂不推送。
3. **U-03 M8 与 main 合并**：P0 内**不合并**（建议）／要求尝试合并并解冲突（范围与风险显著增加，需单独授权）。
4. **U-04/U-05 归档 tag**：是否创建并推送 4 个 `archive/p0/*`（M12 stash + 3 个不可达提交）。
5. **U-06 旧 agent worktree**：默认保持原样；是否需要在 E 中额外留归档提交（默认不需要，因内容已在 main/补丁）。
6. **U-07 Unity 设置**：保持未提交（建议）／提交到 g0 分支／还原（需明确授权）。
7. **U-08 原型归档**：Mem 文档复制进 `docs/memory/archive/`（建议）；Live2D 仅外部备份+清单（建议）／其他方式。
8. **U-09 P0 文档**：按 E4/F4 两个 docs 提交并随 main 推送（建议）／只保留本地不提交。
9. **U-10 gemlatch 等进程**：是否授权在 E0 停止可能写仓库的 Agent 进程（当前仅 gemlatch，agent-base clean）。
10. **F 验证范围**：typecheck + lint:arch + `pnpm test` + client build（建议）；是否追加 `eval:l1`/`verify:all`（耗时更长）。
11. **F 推送授权**：仅允许对 `main` 与 M8 新分支、新 archive tag 的**普通快进/新增推送**；明确**禁止 force、禁止删除远端引用**；遇非快进即停。

> 未收到对以上清单（或“按建议全部执行”）的明确回复前，停留在阶段 D，不进入 E/F。
