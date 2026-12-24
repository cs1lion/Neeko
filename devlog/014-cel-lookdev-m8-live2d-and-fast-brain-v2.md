---
id: "014"
title: "014 - G0–G8 三渲二 LookDev、M8 Live2D 热切换与 Fast Brain v2"
date: "2026-12-16"
phase: "LookDev G0–G8 / M8 Orchestration & Fast Brain v2"
status: "Done"
topics: ["cel-shading", "lookdev", "live2d", "hot-swap", "fast-brain-v2", "adaptive-vad"]
---

# 014 · G0–G8 三渲二 LookDev、M8 Live2D 热切换与 Fast Brain v2

> **补录说明**：本篇覆盖 `2026-12-15` 至 `2026-12-16`，记录 G0–G8 渲染管线、M8 Live2D 热切换收官与 Fast Brain v2。

## 1. 今日目标（Goal）

1. 完成 G0–G8 角色渲染管线与二次元 LookDev 精修（`4a9749d`、`4eb0c26`、`a66ad97`），落地 `neeko_g4_v2.vrm`；
2. 合并 M8.1–M8.5 编排终章（`900f59b`），打通 `@neeko/live2d`、双端热切换与 `OralAudioArbiter` 语音仲裁；
3. 落地 Fast Brain v2 P0（`b4f5161`）、P1 托管快裁语音适配器（`99e650d`）与热修复（`f9eca7a`）；
4. 同步合入 Dependabot actions 升级 PR `#87`（`b75fe0a`）。

## 2. 核心决策（Key Decisions）

1. **三渲二渲染管线分层固化**：G0–G6 完成角色渲染与 Unity 对照评估并修掉腿缝问题（`4a9749d`）；G7 引入 `neeko_g4_v2`、透眉、雕刻 Face SDF 与 ILM AO（`4eb0c26`）；G8 补上哑光头发、实时 Stencil 刘海阴影与肩部网格/贴图抛光（`a66ad97`）。
2. **M8 与 G 线并行合并原则**：`App` 同时保留 M8 `bodyMode`（Live2D/3D 热切换）与 G 线 `renderingProfileId`；`VrmAvatar` 与 `CyberCreamLoft` 保留 G7/G8 分层光照并将每帧转台光计算改为零分配函数 `computeTurntableLightPositionInto`（下沉到 `@neeko/rendering-core`）。
3. **Fast Brain v2 低延迟三板斧**：P0 落地 Vision Change-Gate（画面无变化跳过重视觉推理）、工具早派发、即时指令与部分预热；P1 引入托管结构化快裁适配器、计费记录与自适应 VAD 端点；热修复补齐即时指令 E2E、纯静音停止判定与 `350ms` 预热窗口。

## 3. 实现与验证（Implementation & Verification）

- **G0–G8 渲染线**：`4a9749d`、`4eb0c26`、`a66ad97` 分三段合入 `main`，最终固化哑光发质、Stencil 刘海阴影、雕刻 SDF 脸部明暗与肩部修型。
- **M8 收官（`900f59b`）**：涵盖 M8.1 流程竞态修复、M8.2 提示词与表情、M8.3 `OralAudioArbiter`、M8.4 `@neeko/live2d` 与 M8.5 Live2D 画布/热切换。合并提交实测记录（Node v22.23.2 / pnpm 11.21.0）：`pnpm typecheck` 退出码 `0`、`lint:arch` **14/14**、`vitest --maxWorkers=2` **1000/1000**、`@neeko/client build` 退出码 `0`。
- **Fast Brain v2**：`b4f5161`（P0）、`99e650d`（P1 语音与计费）、`f9eca7a`（即时指令 E2E、静音边界与 `350ms` 预热窗口热修）全部集成至 `main`。

## 4. 踩坑笔记（Pitfalls & Notes）

- **全量并行测试下的进程 spawn 超时**：`900f59b` 合并验证时，默认并发全跑在未改动的 `deploy-instabox` 测试文件中触发了两次 30s spawn 超时；单独重跑为 18/18，`--maxWorkers=2` 全跑为 1000/1000——高并发 CPU 争抢会导致假超时，后续在 PR `#112` 中进一步做了测试隔离。
- **并行渲染线冲突治理**：M8 与 G 线同时修改 `App`、`VrmAvatar`、`CyberCreamLoft` 与 `lookdev-qa`，通过把纯数学函数抽到 `@neeko/rendering-core` 并在 client 保留 re-export barrel，避免重复实现与零分配规范回退。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> [预留区块：刘海阴影终于不是糊在额头上的假贴图了，而且还能在 3D 和 Live2D 之间直接切皮，感觉自己像多了个随身手办模式。]

## 6. 下期预告（Next Up）

- 在功能密集合入后，停下来做一次完整的五阶段收尾审计、性能优化、代码去冗余、属性测试与形式化不变量检查，并补齐双角色资产与房间 UX（PR `#93`–`#99`）。

<details>
<summary>沟通细节与技术备忘</summary>

- **关键提交索引**：`4a9749d`、`4eb0c26`、`a66ad97`、`900f59b`、`b75fe0a`（`#87`）、`b4f5161`、`99e650d`、`f9eca7a`。
- **语音路线注记**：本阶段仍在迭代实时语音/TTS 体验；在后续 `NEEKO_WORLD_ARCHITECTURE_DELIVERY` V2.1 架构文档中，主人明确了新的产品方向——语音主要用于输入识别/转写/指令解析，现有 TTS/语音输出代码需先清点调用链与影响再决定去留，不可擅自扩张或粗暴删除。

</details>
