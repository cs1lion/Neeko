---
id: "008"
title: "008 - 仓库减脂重组与表现力优先立宪"
date: "2026-11-27"
phase: "Phase 5C -> Owner-paced Evolution"
status: "Done"
topics: ["architecture", "slimming", "expressiveness-first", "docs", "skills", "tests", "repo-slimming-skill"]
---

# 008 · 仓库减脂重组与表现力优先立宪

## 1. 今日目标（Goal）

在 Phase 5A（实时语音）、Phase 5B（赛博奶油活体阁楼）与 Phase 5C（LookDev V2）全部落地后，完成一次彻底的 **Wave 1 + Wave 2 仓库减脂与架构对齐**：
1. 压缩膨胀的文档与技能目录，消除历史 ADR/Spec/词典之间的重复与过时描述，建立少而精的唯一真相源；
2. 将 **「表现力优先，架构与性能限制为表现力让步」** 确立为全仓最高工程守则，把 `DC / TRI / fps` 收敛为观测护栏而非自我阉割的理由；
3. 清理客户端双轨编舞冗余与低效测试循环，并把整套瘦身方法论固化为可复用 Skill。

## 2. 核心决策（Key Decisions）

1. **表现力优先立宪（Rule #1）**：
   - 精简根目录 [AGENTS.md](../AGENTS.md)（33 行）并把 **表现力优先，架构与性能限制为表现力让步** 置于工程准则第一条；同步将 [apps/client/AGENTS.md](../apps/client/AGENTS.md) 中的 `<= 90 DC` 硬红线软化为散热观测用 Telemetry 参考护栏。
2. **文档体系收敛（Wave 1）**：
   - 新建 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) 作为当前 **Phase 5C** 真实状态的唯一真相源（5 包边界、现役领域术语、Feishu `ws/webhook` 双模、`383efba` 已收口的 SSRF DNS Pinning 等）；
   - 新建 [docs/ASSET_GUIDE.md](../docs/ASSET_GUIDE.md) 合并原 `ADR-009`（Blender 5.3 `VG_FaceNormalSmooth` / `FaceNormalProxy` / `normals_split_custom_set`、3 材质描边剪枝、单 `Body` `castShadow`、`AgX` + Bloom `1.35`）与 `docs/motion_sources.md` 的 Mixamo 重定向参数；
   - 清理 [docs/IDEAS_BACKLOG.md](../docs/IDEAS_BACKLOG.md) 中 4 项已交付条目，删除 10 份历史 ADR、7 份旧 Spec、`GLOSSARY.md`、`VISION_AND_ROADMAP.md`、`KNOWLEDGE_INDEX.md` 及 `docs/agents/`；
   - **取消预设长期路线图**：曾按参考文档生成过 `STEP5D_PLAN.md`（T1–T7 垂直切片），主人明确表示固化计划剥夺掌舵能力，已整体删除并改由主人按想法与节奏单点推进；演进灵感只留在 Ideas Backlog 作轻量参考。
3. **技能与脚本瘦身（Wave 1）**：
   - `.claude/skills/` 取消 Git 追踪（Windows 软链副本共 111 个文件）并加入 `.gitignore`；`.agents/skills/` 精简保留 `repo-slimming`（新增）、`capture-idea`（轻量写 Backlog）、`neeko-journal`（轻量写 Notion `devlog/`）、`diagnosing-bugs`、`code-review`；
   - 新增 [.agents/skills/repo-slimming/SKILL.md](../.agents/skills/repo-slimming/SKILL.md)：固化「先量化证据 → 读真实源码防重复造轮子 → 分桶（求同/存异/增/删）→ 只交审计与选项不写长期计划 → 分波执行（作者文件集互斥 + 只读 verifier）→ 删后清引用复测」全流程，并沉淀 7 条 Neeko 专属踩坑雷区对照表；
   - 删除 `build-knowledge-index.ts` 与 `verify-wss-proxy.ts`（将 `parseFrontmatter` 内联至 [scripts/sync-notion.ts](../scripts/sync-notion.ts) 以完整保留 `pnpm devlog:sync` 能力）。
4. **客户端编舞收口与测试提速（Wave 2）**：
   - 删除死代码 `audio-dsp.ts`；移除 `SceneBridge` 双重 `ChoreographyEngine` 实例与冗余 `PresetChoreographyFrameOutput` 状态机，统一经 `runtime.choreography.applyDirective(...)` 驱动 5 套连招；清理 `CreatorDrawer.tsx` 重复区块并将本地 `.vrm` 换皮收回「外观」页签；
   - 整合精简测试集，将循环内高频 `expect()` 外提，把死板魔法数字断言改为单调性/无穿模/防抖等不变量校验（完整保留闲置 `wantsHighFps === false` 守护与全部安全/租约/资产完整性护城河测试）。
5. **本地美术资产隔离**：
   - 50.6 MB 的 `assets/`（Blender 源文件、贴图、参考图）与 `scripts/__pycache__/` 加入 `.gitignore`，保持 Git 只追踪源码与轻量运行资产。

## 3. 实现与验证（Implementation & Verification）

- **文档与配置产物**：[AGENTS.md](../AGENTS.md)、[apps/client/AGENTS.md](../apps/client/AGENTS.md)、[docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)、[docs/ASSET_GUIDE.md](../docs/ASSET_GUIDE.md)、[docs/IDEAS_BACKLOG.md](../docs/IDEAS_BACKLOG.md)、[.agents/skills/repo-slimming/SKILL.md](../.agents/skills/repo-slimming/SKILL.md)、[scripts/sync-notion.ts](../scripts/sync-notion.ts)、[package.json](../package.json)、[.gitignore](../.gitignore)。
- **量化收益**：Git 追踪文件 `539 -> 428`（Skill 副本 `222 -> 5` 个技能目录）；测试文件 `72 -> 41`、用例 `348 -> 307`、墙钟 `9.89s -> 6.26s`；删除死代码 `audio-dsp.ts`(184L) 与 `pipeline-provider.ts`(215L)；本次提交合计 `+12,898 / -22,290` 行。
- **验证门禁**：
  - `pnpm typecheck`：全仓 5 个 workspace 子包 + `tsconfig.scripts.json` 零错误通过；
  - `pnpm test`：**41 个测试文件 / 307 条用例** 全部通过（`6.26s`）；
  - `pnpm --filter @neeko/client build`：`tsc --noEmit && vite build` 通过（124 modules，518ms）；
  - `pnpm devlog:sync -- --dry-run`：正常扫描并解析 `001`–`008` 号日记（兼容 Notion 同步）；
  - `git grep` 复查：`PipelineRealtimeSessionProvider`、`audio-dsp`、`PresetChoreography`、`STEP5D_PLAN` 等已删符号在活文档中零残留（历史 devlog 001–007 按主人决定原样保留，作为不可改写的过去时记录）。

## 4. 踩坑笔记（Pitfalls & Notes）

- **`scripts/sync-notion.ts` 对 `build-knowledge-index.ts` 的隐式耦合**：删除知识库索引脚本前及时发现 `sync-notion.ts` 复用了其中的 `parseFrontmatter`，将轻量 YAML frontmatter 解析器直接内联后，既彻底清除了索引包袱又保住了 Notion 日记同步。
- **lease-heartbeat 测试不可硬缩毫秒**：`brain-core.ts` 硬钳位 `Math.max(1_000, dreamingTimeoutMs)` 与 `Math.max(250, leaseTtlMs/3)` 心跳，直接把测试改成 80ms 必挂；正确解法是 `vi.useFakeTimers()`，提速后 `2.0s -> 0.6s`。
- **预设长期路线图的教训**：固化 T1–T7 计划虽信息完整，却剥夺主人对功能节奏的掌控；已连同“历史 Spec 是否归档”一起沉淀进 `repo-slimming` Skill 的 Non-negotiables（只交审计与选项，不写长期计划）。
- **收尾提交时混入的功能改动**：本次 push 前发现工作树同时包含主人自行开发的 orbit-camera / posture-overlay / cyber-loft-props 新功能、重定向后的 7 个 `.vrma` 与扩展的 `neeko_capabilities.json`。由于功能改动与瘦身改动耦合在同一批文件（`App.tsx`、`CameraRig.tsx`、`VrmAvatar.tsx`、`engine/index.ts`）中，按 hunk 强拆会留下无法编译的中间提交，故合并为一次提交，并在提交信息中如实分述两部分内容（若需拆分为独立提交，须在功能开发前先提交瘦身部分）。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：等 Neeko 真正拥有 0ms 躲闪和句中微节拍之后，由她回头吐槽这次“把一百多份啰嗦说明书瘦成四张硬核作战图”的大扫除。]*

## 6. 下期预告（Next Up）

- 由主人按自己的想法与节奏，从 [docs/IDEAS_BACKLOG.md](../docs/IDEAS_BACKLOG.md) 与现状 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) 中挑选下一个单点功能演进方向，以“一次对话一个功能点”的方式轻装推进。
