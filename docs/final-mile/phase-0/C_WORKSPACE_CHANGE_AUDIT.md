# P0 / 阶段 C-2 — 工作区、未跟踪与忽略文件变更审计

- 审计时间：2026-12-15 22:37–22:55（+0800）。
- 两个时间基准：**冻结态 22:07**（`A_WORKSPACE_SNAPSHOT.md`，原始输出 `D:\neeko-p0-audit\raw\`）与**恢复态 22:37 后**（本文，证据 `D:\neeko-p0-audit\raw\phase-c-resume.txt`、`D:\neeko-p0-backup\resume-2238\`）。
- 原则：不把未跟踪/忽略/临时文件默认视为废弃；逐项给出去向或备份位置。

## 1. 主工作树 `D:\Neeko-project`

- 恢复态：HEAD `a66ad97`，`git status -sb` = `## main...origin/main [ahead 35]`，唯一未跟踪条目为 `docs/final-mile/`（本 P0 交付物，任务要求新建）。
- 已跟踪文件无未提交修改、暂存区为空。冻结时主树为 clean（HEAD `4eb0c26`），22:33 的 G8 合并是冻结后唯一的主树历史变化。
- Stash：`stash@{0}: On main: m12-wip-projection-subscribers`（`8197913`）。改动 10 文件 +396/−32：
  - `apps/brain/src/{brain-core,governed-brain,index,main}.ts`、`apps/client/src/audio/voice-session-controller.ts`、`apps/gateway/src/{gateway-server,voice/voice-ws-server}.ts`、`packages/protocol/src/voice.ts`、`tests/eval/baselines/main.json`、`tests/eval/platform/suites/sync-suite.ts`（+231，投影订阅/同步测试）。
  - 含 index 父提交 `7a0a74a` 与 untracked 父提交 `1a99eb0`；bundle 与完整 `.git` 均保护。**未丢弃、未 pop**。

## 2. G8 worktree（冻结时有未提交工作；恢复时已提交并注销）

冻结态 `D:\Neeko-g8-hair-polish`（分支 `feat/g8-hair-mesh-lookdev`）：14 改 + 1 未跟踪，暂存空。

| 冻结文件 | 22:15 备份 blob 与 `eac366c` 比对 |
|---|---|
| `apps/client/public/models/neeko_{lower,upper}_ilm.png` | MATCH |
| `apps/client/src/scene/{CyberCreamLoft,VrmAvatar}.tsx` | MATCH |
| `apps/rendering-lab/src/LabViewport.tsx` | MATCH |
| `docs/rendering/profiles/neeko-g7-anime.profile.json` | MATCH |
| `packages/rendering-core/src/__tests__/rendering-core.test.ts` | MATCH |
| `…/lookdev-qa-materials.ts`、`rendering-profile.ts` | MATCH |
| `…/shaders/{anime-material,brow-through,eye-shader}.ts` | MATCH |
| `packages/vrm-adapter/src/vrm-normalizer.ts` | MATCH |
| `scripts/derived/g7_tune_vrm_materials.mjs` | MATCH |
| `scripts/derived/g8_fix_mesh_and_textures.py`（原未跟踪，570 行） | MATCH |

- 另有 4 个文件在 22:15 备份时仍等于 `4eb0c26`，但在 22:33 提交中为新版本（备份后由 QA/文档流程再生成）：`docs/CURRENT_STATE.md`、`docs/rendering/evidence/qa_g7_anime/{manifest.json,metrics.json,metrics.md}`。新旧版本均保留。
- 恢复态：目录无 `.git`、非依赖源文件数为 0，仅剩空 `apps/packages` 与 `node_modules`（22:34 有写入）；worktree 管理目录与本地分支已删除。**结论：G8 冻结工作零丢失地进入 `main`（`eac366c` + 合并 `a66ad97`）；被忽略的派生 VRM/纹理/`node_modules` 不在 git，但在 22:15 完整备份中。**

## 3. M8 worktree `D:\Neeko-m8-orchestration`（当前最大未提交工作，M8.5）

HEAD `dd06e9c`（分支 `feat/m8-orchestration-finale`，无远端）。恢复态仍为 10 改 + 4 未跟踪，暂存空；补丁 `D:\neeko-p0-backup\resume-2238\m8-tracked.patch`（约 96 KB），新文件副本 `…\untracked\m8\`。

已跟踪修改（`git diff --stat`，合计约 **+1379/−303**）：

| 文件 | 增删（约） | 内容方向 |
|---|---:|---|
| `packages/live2d/src/live2d-body-realizer.ts` | +633 区段大改 | Live2D 身体实现 v2/热切换适配 |
| `apps/client/src/App.tsx` | +220 | 接入 Live2D 画布/bodyMode/热切换 |
| `apps/client/vite.config.ts` | +139 | `@neeko/live2d` 包/别名/依赖优化 |
| `packages/live2d/src/engine/deformer.ts` | +204 | 变形器/19 维求解 |
| `…/engine/avatar-runtime.ts` | +128 | 运行时通道 |
| `…/engine/mouth-solver.ts` | +124 | 口型求解 |
| `…/engine/types.ts` | +106 | 19 维/身体模式类型 |
| `…/live/signal-bus.ts` | +89 | 信号总线 |
| `…/runtime.ts` | +27 | 包导出/装配 |
| `apps/client/src/storage/preferences.ts` | +12 | `bodyMode` 持久化 |

未跟踪新文件（4 个，均已复制）：

- `apps/client/src/scene/Live2DCanvas.tsx`：Live2D React 画布。
- `apps/client/src/session/body-hotswap.ts`（约 9.5 KB）：导出 `BodyHotSwapController`、`syncLive2DLipSyncFromBridge`、`mapAvatarCommandToLive2D`；负责 VRM3D↔Live2D 不拆端口热切换、TurnInterruptBus 重绑、somaticBias 重放、唇同步清理与 detach 回退。
- `apps/client/src/session/__tests__/m8-body-hotswitch.test.ts`：4 个用例（热切换生命周期/回退、唇同步源优先级、12 基础+7 自定义通道映射与 forceBlushPout 下限、bodyMode 持久化与非法值回退）。
- `packages/live2d/src/__tests__/m8-live2d-19dim.test.ts`：4 个用例（19 连续通道 clamp、眼 VFX 互斥零残留、5 种猫耳/表情网格差异、4 维 `setExpression` 兼容与 19 维分发）。

完整性判断：代码与测试成对出现，`CURRENT_STATE.md:30` 将其列为 **M8.5（2D 19 维 + 客户端热切换）**；但**尚未提交、未运行测试/typecheck**，且基于 `a61180e`，与 main 上 18 个后续提交（尤其 `App.tsx`、`vite.config.ts`、渲染线）存在合并重叠风险。

## 4. 两个 agent 旧 worktree 的“脏文件”——已被 main 吸收

### 4.1 `agent-a6da4053522e9c45a`（HEAD `91cd2c0`）

冻结/恢复态：`apps/brain/src/index.ts`、`main.ts` 修改 + 未跟踪 `split-brain-store.ts`。

blob 哈希直接比对（恢复会话）：

```text
split-brain-store.ts  worktree b6fcbcbb == 3541485:b6fcbcbb
apps/brain/src/index.ts worktree 7f7db8c4 == 3541485:7f7db8c4
apps/brain/src/main.ts  worktree c62bac7b == 3541485:c62bac7b
```

结论：与 main 上 `3541485`（SplitBrainStore 生产路由）**逐字节相同**，属“已在他处提交、旧 worktree 未清理”，无独有修改。补丁/副本：`resume-2238\a6da-tracked.patch`、`untracked\a6da\`。

### 4.2 `agent-ab45f82c9638f1014`（HEAD `91cd2c0`）

唯一未跟踪 `scripts/eval-memory-l1.ts`（1503 行）。与 `308a7d7` 提交版（1593 行）对比仅 **3 增 4 删、两个 hunk**，均在 `evaluateScopeIsolation`（约 406、562 行）；标识符计数基本一致（taint 62、provenance 51、cjk 19、prefix 31 等）。结合 `308a7d7` 提交说明“Fix inverted scope-isolation sanity assertions”，判定为**同一 L1 评测的修复前草稿，已被提交版取代**。仍保留副本 `resume-2238\untracked\ab45\eval-memory-l1.ts` 与完整工作区备份。

## 5. Unity 副作用 worktree `rendering-lab-g0-e7989f`

- 唯一修改：`experiments/unity-urp-eval/ProjectSettings/QualitySettings.asset`（补丁 582 B，`resume-2238\g0unity-tracked.patch`）。阶段 A 记录为 Unity 6.6 优雅关闭时自动写入，**非人工功能修改**，但按约束不擅自丢弃。该 worktree 另有 664 个被忽略的证据 PNG（恢复会话实测仍在）与 Unity 缓存，已随 22:15 主目录完整备份。

## 6. 其余 linked worktree

`agent-a338…/a42a…/a456…/a4ca…/adc4…` 与外部 `Neeko-agent-base`（`c5be89f`）、`Neeko-orchestrator`（`3f575f9`）均 clean，其分支 tip 已在 `main` 历史或有对应远端分支；详见 A 文档 §3 与 `D:\neeko-p0-audit\raw\worktrees\*.txt`。

## 7. 未跟踪与忽略文件（不能只看 git）

主仓库冻结时无“未跟踪但未忽略”文件；`git ls-files --others --ignored --exclude-standard` 共 **278,698** 条，A 文档 §6 已按顶层汇总。恢复会话确认 22:15 备份中：

| 类别 | 备份位置（`D:\neeko-p0-backup\workspace\Neeko-project\`） | 规模 | 说明 |
|---|---|---:|---|
| 本地密钥 | `.env` | 1 文件 | 存在；内容未打印、未提交。 |
| 运行时数据 | `data/` | 14 文件 / 30.9 MB | memory/brain/phoenix SQLite 等。 |
| 评测产物 | `.eval-results/` | 115 / 2.9 MB | 含 L3/SMR 报告原始结果。 |
| 本地工具状态 | `.mcp-trash/`、`.ryugi/` | 16 + 35 文件 | MCP 报告/状态、ryugi artifacts。 |
| 源资产与派生模型 | `assets/` | 约 2.1 GB（A §6） | `.blend`、纹理、VRM 派生、`redesign/route-b/derived/archive`；git 忽略。 |
| 渲染视觉证据 | `.claude/worktrees/rendering-lab-g0-*/docs/rendering/evidence/` | 664 PNG（实测） | G1–G6/lab 截图；git 忽略，主工作树没有。 |
| 依赖 | 各 `node_modules/` | 未复制 | 可由 pnpm 重建；主树与 M8 的 `node_modules` 恢复时仍在原位。 |
| 已提交的大文件 | `apps/rendering-lab/experiments/anime-material-lab/.cache/` | 24 文件约 42 MB | 实际被 git 跟踪（与忽略源纹理重复），在 bundle 中。 |

VRM 二进制（`neeko.vrm`、`neeko_g4_v1/v2.vrm`、G3 派生模型等）均被 `*.vrm` 忽略，**无法从远端恢复**，只存在于本地/完整备份；G8 活动目录清空后，其忽略派生资产以 22:15 备份为准。

## 8. B 初版未覆盖的独立目录（恢复会话补查、补备份）

`D:\` 下多个 `Neeko-*` 目录并非已注册 worktree，B 初版 5 根未包含，已在 `D:\neeko-p0-backup\aux-dirs\` 补复制（排除 `node_modules`）：

| 目录 | 版本控制状态 | 内容 | 去向判定 |
|---|---|---|---|
| `D:\Neeko-Mem` | 独立 git 仓库，**0 commit**（unborn `master`），5 个未跟踪条目；自带 `.git`（25.7 KB） | `AGENTS.md`、`package.json`、`tsconfig.json`、`docs/{DESIGN,EVAL_PROTOCOL,SPEC_SCENARIOS}.md`（`src/` 为空） | 早期记忆原型；3 份文档与现 `docs/memory/` 同名但**哈希不同**（旧版）。已外部备份；是否归档进主仓库由 D 计划决定。 |
| `D:\Neeko-Live2D` | 非 git | 241 文件 / 210.8 MB（`studio/` 源码、`assets/`118、`tools/`、`output/`、`.mcp-trash/`） | 12/8–12/11 的独立“neeko-live2d-studio” WebGL2 原型（59 部件/Delaunay/2.5D/AEIOU/物理/FBO/全息 shader），早于 M8 `@neeko/live2d`。无远端；仅外部备份，是否入 git 归档待定（体积大，倾向外部备份+清单）。 |
| `D:\Neeko-rendering-lab` | 非 git | 1 个非依赖文件（`.mcp-trash`），余为空壳/`node_modules` | G0–G6 期外部目录残留；实际成果在主仓库与 `.claude/worktrees/rendering-lab-g0-*`。 |
| `D:\Neeko-wt-wave3` | 非 git | 1 个 `.dev-client-wave3.log` + 空 `apps/` | 旧 wave3 worktree 残留；wave3 成果已在 main（`9f970c8`）与远端分支。 |
| `D:\Neeko-g7-anime-lookdev` | 非 git | 0 个源文件，仅空目录与 `node_modules` | G7 合并（`4eb0c26`）后的残留壳。 |
| `D:\Neeko-g8-hair-polish` | 原 linked worktree，现 `.git` 已移除 | 0 个源文件 + `node_modules` | 见 §2；无需再备份源（已提交+完整备份）。 |

## 9. 工作区审计结论

- 有明确功能内容、尚未形成提交的仅剩 **M8.5（10 改 + 4 新，含 8 个测试用例）** 与 **M12 stash**；二者均已在仓库外有补丁/整库保护。
- a6da/ab45 为“已整合/已取代”的旧 agent 草稿；Unity 设置为工具副作用；其余目录为已合并工作树、残留壳或早期原型（Mem/Live2D 已补外部备份）。
- 所有忽略的密钥、数据、资产、视觉证据均已在 22:15 完整备份（除可重建 `node_modules`），恢复会话另存了文本补丁与小目录副本。
- 未对任何工作区文件执行 checkout/reset/clean/stash drop/删除。
