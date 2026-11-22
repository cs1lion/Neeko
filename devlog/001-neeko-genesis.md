---
title: "001 - Neeko Genesis：仓库地基、总蓝图、灵魂档案与核心协议引擎"
date: "2026-11-22"
phase: "Phase 1"
status: "Done"
tags: ["neeko", "devlog", "phase-1", "protocol", "architecture"]
---

# 001 · Neeko Genesis：仓库地基、总蓝图、灵魂档案与核心协议引擎

## 1. 今日目标（Goal）
- 初始化基于 `pnpm` workspace 与 TypeScript `strict` 模式的 Monorepo 仓库地基（Node 22+），严格落实 `AGENTS.md` 规定的模块边界与模型无关（Provider-Agnostic）原则。
- 沉淀 6 阶段演进总蓝图 `docs/VISION_AND_ROADMAP.md` 与 Neeko 第一版灵魂契约 `soul/SOUL.md`。
- 完整实现 `@neeko/protocol`（零网络 I/O、零 AI 厂商 SDK 依赖）：包含情绪与状态、3D 躯体与房间控制、Always-On 原语（InboxEvent / Timer / OutboxMessage / DeferredApproval）、四大可扩展 Provider/Plugin 纯 TS 接口，以及确定性情绪引擎 `emotion-engine.ts`。
- 补全 `vitest` 单元测试、建立 `devlog/` 开发日记体系，确保 `pnpm install`、`pnpm typecheck` 与 `pnpm test` 全部通过。

## 2. 核心决策（Key Decisions）
1. **严格分层与零厂商耦合**：`packages/protocol` 仅依赖 `zod`，不引入任何网络客户端或 AI SDK；`ReasoningModelProvider`、`RealtimeSessionProvider`、`ChannelAdapter`、`ActionPlugin` 均以纯 TypeScript 接口沉淀在 `packages/protocol/src/providers.ts`，确保后续可自由混用或替换任意模型与音视频供应商。
2. **安全边界协议化**：
   - `InboxEventSchema` 显式携带 `trustLevel: "trusted" | "untrusted"` 与 `idempotencyKey`，从协议层贯彻外部输入零信任（防 Prompt Injection）与事件幂等。
   - `DeferredApprovalSchema` 与 `ActionDescriptor.requiresApproval` 联动，强制外部写操作/高危动作走挂起审批流。
3. **Timer 采用判别联合（Discriminated Union）**：`TimerSchema` 以 `kind: "follow_up" | "schedule"` 区分一次性跟进（必填 `fireAt`）与周期调度（必填 `cron`），在编译期与运行时同时消除歧义。
4. **确定性纯函数情绪引擎**：`decayMood` 采用指数平滑衰减（默认时间常数 $\tau = 60$ 分钟）回归人格基线并自动清理过期 `activeMoment`；`evaluateEmotionMoment` 确定性覆盖 4 种核心反差 Moment（`late_night_coding`、`long_time_no_see`、`milestone_celebration`、`caught_bluffing`）；`emotionToAvatarHint` 输出经 `AvatarCommandSchema` 校验的默认 3D 表情/视线/动作/房间灯光指令。

## 3. 实现与验证（Implementation & Verification）
- **目录与基础工程**：完成 `pnpm-workspace.yaml`、`package.json`、`tsconfig.base.json`、`vitest.config.ts`、`.gitignore`、`.env.example`，以及 `packages/protocol`、`packages/memory`、`apps/client`、`apps/gateway`、`apps/brain`、`docs/`、`soul/`、`devlog/` 目录初始化。
- **验证结果**：
  - `pnpm install`：所有 6 个 workspace 项目解析并安装完成（`esbuild` postinstall 通过）。
  - `pnpm typecheck`：5/5 子包（`packages/protocol`、`packages/memory`、`apps/client`、`apps/gateway`、`apps/brain`）零报错通过。
  - `pnpm test`：Vitest 运行 **2 个测试文件、18 条测试用例全部通过**（`schemas.test.ts` 9 passed，`emotion-engine.test.ts` 9 passed，耗时 885ms）。

## 4. 踩坑笔记（Pitfalls & Notes）
1. **pnpm v11 构建脚本白名单**：`pnpm v11` 默认拦截依赖的 postinstall 脚本（`ERR_PNPM_IGNORED_BUILDS: esbuild@0.28.2`），且配置键名为 `pnpm-workspace.yaml` 中的 `allowBuilds`（而非早期版本的 `onlyBuiltDependencies`）。添加 `allowBuilds: { esbuild: true }` 后解决。
2. **本机 Windows `pnpm` 全局 Shim 异常**：本机 `PATH` 中靠前的 `C:\Users\18712\AppData\Local\pnpm\bin\pnpm.CMD` 指向一个已丢失的 `pnpm.mjs`；切换/前置 `C:\Users\18712\AppData\Local\pi-node\current`（pnpm 11.21.0）后所有命令正常执行。建议后续清理或修复用户环境变量中的失效 shim。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）
> *[预留区块：待 Neeko 拥有长期记忆与自主表达能力后，由她回看这篇创世日记并写下自己的吐槽或感想。]*

## 6. 下期预告（Next Up）
- 进入 Phase 1 下一步：实现 `packages/memory`（基于 Markdown + YAML Frontmatter 的文件持久化记忆与离线可测的夜间 Dreaming 引擎），随后开启 Phase 2（iOS 移动优先 3D VRM 小房间）。
