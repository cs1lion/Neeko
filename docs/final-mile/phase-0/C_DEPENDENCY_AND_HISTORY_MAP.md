# P0 / 阶段 C-4 — 依赖关系与历史地图

- 目的：说明提交/分支/worktree/备份之间的派生与依赖，为 D 方案的操作顺序与回滚提供依据。
- 所有 SHA 均为完整仓库 `D:\Neeko-project` 内对象；外部目录与备份路径单独标注。

## 1. 主干派生关系（简化 DAG）

```text
origin/main 91cd2c0 (= M6.2 merge)
   │
   ├─ 1f717d0 → dc56d21 → 3541485 → c2e0ade → 308a7d7 ─┐
   │                                                     │
   │   c9a77bf (agent-a456 WIP, 父 91cd2c0) ────────────┤
   │                                                     ├─ merge 44e4771 (M4)
   │                                                     │
   │                          c72d511 → fd4bbb3 → b67f630 → d93ae4d
   │                                                     │
   │   G0–G6 侧支: 5ecb7ff→5f08ab5→cfedc43→6affa95       │
   │              →09f1d8d→feb78e2→5440cc4→1898487→e9ea099
   │                                                     ├─ merge 4a9749d
   │                                                     │
   │   M7/B4: c47cd55→f3de6fb→68cd1e4→719f32b→8150be0    │
   │          →a61180e→245a0a8→52c73b6→fadb8ff→bd56e2a   │
   │                                                     │
   │   G7 侧支: 83ea2d6 ─────────────────────────────────├─ merge 4eb0c26
   │                                                     │
   │   G8 侧支(冻结时为未提交工作): eac366c ──────────────┴─ merge a66ad97 (= main HEAD)
   │
   └─(M8 分支) merge-base = a61180e
            16d4c45 → 9a69fa2 → 74a8388 → dd06e9c (feat/m8-orchestration-finale)
                 + 工作区 M8.5 未提交（10 改 + 4 新）
```

- `91cd2c0..a66ad97`：35 commits（31 非合并 + 4 合并）。
- `main...dd06e9c`（merge-base `a61180e`）：**left 18 / right 4**。即 M8 分出后，main 前进了 18 个提交（G6 合并、M7/B4、G7、G8），M8 有 4 个独立提交 + 未提交 M8.5。
- 已合并的 agent 侧支：`worktree-agent-a338…(439b58f)`、`a42a…(7dab007)`、`a456…(c9a77bf)`、`a4ca…(3358e76)`、`adc4…(b6fc107)` 等，均通过对应 merge 进入 main 或为其祖先。

## 2. 分支 / Worktree / 远端 / 备份对照

| 引用 | 当前 SHA | Worktree 路径 | 与 main 关系 | 远端 | P0 保护副本 |
|---|---|---|---|---|---|
| `main` | `a66ad97` | `D:\Neeko-project` | HEAD；ahead origin 35 | `origin/main=91cd2c0`（实时 ls-remote 一致） | 22:38 bundle + 22:15 `.git` |
| `feat/m8-orchestration-finale` | `dd06e9c` | `D:\Neeko-m8-orchestration`（dirty M8.5） | 未合并（right 4 + 工作区） | **无** | 22:15 整库 + 22:38 bundle + M8 补丁/未跟踪副本 |
| `feat/agent-base-v2` | `c5be89f` | `D:\Neeko-agent-base`（clean） | 已合并 | `origin/feat/agent-base-v2` 同 SHA | bundle + 工作区 |
| `feat/performance-orchestrator` | `3f575f9` | `D:\Neeko-orchestrator`（clean） | tip 已在 main | 无同名远端 | bundle + 工作区；旧检查点 `d45ec02` 不可达，仅 `.git` |
| `claude/rendering-lab-g0-e7989f` | `e9ea099` | `.claude/worktrees/rendering-lab-g0-*`（1 Unity 文件 dirty；664 PNG ignored） | 已由 `4a9749d` 合并 | 无 | bundle + 22:15 整库（含 PNG/Library）+ g0 补丁 |
| `worktree-agent-a6da…` | `91cd2c0` | `.claude/worktrees/agent-a6da…`（3 文件“dirty”） | 内容 == `3541485`，已整合 | 无 | bundle + 补丁/单文件 |
| `worktree-agent-ab45…` | `91cd2c0` | `.claude/worktrees/agent-ab45…`（1 未跟踪） | 旧草稿，被 `308a7d7` 取代 | 无 | bundle + 未跟踪副本 |
| 其余 5 个 `worktree-agent-*` | 见 A §3 | `.claude/worktrees/*` | 已合并、clean | 无 | bundle + 整库 |
| ~~`feat/g8-hair-mesh-lookdev`~~ | 删除前 bundle tip `4eb0c26`；实际成果 `eac366c` | 目录已注销清空 | 已由 `a66ad97` 合并 | 无 | 22:12/22:38 bundle；22:15 G8 工作区；哈希 15/15 一致 |
| `origin/feat/wave2-memory-v2` | `80fd4e5` | — | 树 == main squash `436a23c` | 有 | 远端 + bundle |
| `origin/feat/wave3-persona-3d` | `d855bfe` | — | 树 == `9f970c8` | 有 | 远端 + bundle |
| `origin/fix/ktx2-loader-linux-test` | `bf3449a` | — | 树 == `23908f8` | 有 | 远端 + bundle |
| Tag `archive/step3/4/5b` | `1184544/3ab4e73/2c391f6` | — | 历史归档 | 未确认已推送（F 核对） | bundle |
| `refs/stash` | `8197913` | 主仓库 | M12 WIP（父 `7a0a74a`/`1a99eb0`） | 不随普通 push | bundle + `.git` |
| `refs/cindy/savepoints/*` | `f945c5c`/`515c3cb` | — | 工具保存点 | 否 | bundle |
| 不可达 `e4e698d`/`c0c8b0b`/`d45ec02` | — | — | 无 ref | 否 | **仅** 22:15 完整 `.git`（22:12/22:38 bundle 不含） |
| `D:\Neeko-Mem` / `D:\Neeko-Live2D` | 无 commit / 非 git | 独立目录 | 早期原型 | 否 | `aux-dirs\`（Mem 7 文件；Live2D 241 文件/210.8 MB） |

## 3. 关键依赖与潜在冲突（供 D 与后续 M8 合并使用）

1. **M8 ↔ main 的重叠文件**（M8 未提交改动 + M8 提交，与 main 18 个新提交交叉）：
   - `apps/client/src/App.tsx`：M8.5 +220；main 侧 `d93ae4d`（UI 连续性大改）、G4/G5/G7/G8 多次改 profile/模型/场景接线。**最高冲突风险**。
   - `apps/client/vite.config.ts`：M8.5 +139（`@neeko/live2d` 别名/优化）；main 渲染线可能改 dedupe/端口/插件。
   - `apps/client/src/storage/preferences.ts`：M8.5 新增 `bodyMode`；main 可能新增渲染偏好字段。
   - `packages/live2d/**`：M8.4 刚抽取为独立包，main 在 `a61180e` 之后主要改 `packages/rendering-core`、`vrm-adapter`、brain/voice，直接重叠较小，但 workspace/锁文件与 `apps/client` 接线可能冲突。
   - M8 `16d4c45` 修复的 gateway/brain/voice 竞态，与 main 的 `68cd1e4`/`719f32b`/`245a0a8`（跨通道流、25ms 熔断、体感聚合）位于同一批文件，合并需人工语义核对，不能简单选边。
2. **G8 提交自包含**：`eac366c` parent 为 `4eb0c26`，合并 `a66ad97` 为 ort 且 tree 与侧支相同；main 当前即 G8 内容，无待解决冲突。
3. **a6da/ab45 依赖关系已闭合**：其内容分别由 `3541485`、`308a7d7` 进入 main；旧 worktree 仅因停在 `91cd2c0` 而显示“未提交”。在对应目录做任何提交/清理前都应保留补丁副本（已做）。
4. **资产依赖链**：G0–G8 的 QA/模型复现依赖被忽略的 VRM、`assets/redesign` 源文件与 664 张证据 PNG；这些不在任何远端，仅本地与 22:15 备份。代码提交不包含它们，克隆后测试中的模型完整性用例会 skip。
5. **备份恢复路径依赖**：外部 linked worktree（M8/agent-base/orchestrator）的 `.git` 文件用绝对路径指向 `D:\Neeko-project\.git\worktrees\*`；整库恢复需保持盘符/路径或执行 `git worktree repair`（详见 B §4.2）。

## 4. 推送拓扑预期（阶段 F，需批准后执行）

- 正常快进：`origin/main: 91cd2c0 → a66ad97`（35 commits，含 4 个合并节点）。前提是 F 前 `git fetch` 确认远端仍为 `91cd2c0`、无他人新提交；否则停止。
- 新引用（均为新增、非强制）：`feat/m8-orchestration-finale`（若批准推送）、若干 `archive/p0/*` tag/分支（若批准）。
- 不推送：被删除的 G8 分支（成果已在 main）、wave/fix 旧分支（保持远端现状）、cindy 工具引用（除非用户另有要求）。
- 推送后用 `git fetch --all --prune` + `ls-remote`/`rev-parse` 核对本地与远端 SHA 完全一致。

## 5. 历史可追溯性边界（整合时必须保留）

- 保留 M4、G0–G6、G7、G8 的合并节点（不要把 35 个提交压成一个）；它们对应后续 Bug→Property Tests 与架构演进分析的阶段边界。
- M8 的 4 个提交与 M8.5 新提交应保留在 `feat/m8-orchestration-finale`，P0 不强行 merge 进 main（冲突解决属于下一阶段集成工作）。
- M12 stash、`e4e698d`/`c0c8b0b`/`d45ec02`、Mem/Live2D 原型以“归档引用或外部备份 + 清单”保留，不做删除式清理。
