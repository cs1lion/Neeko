---
id: "006"
title: "006 - Step 5B 赛博奶油活体阁楼、双轨动作与记忆闭环"
date: "2026-11-25"
phase: "Phase 5B"
status: "Done"
topics: ["3d-room", "vrma", "locomotion", "camera-director", "camera-awareness", "silent-remember", "dreaming"]
decisions: []
---

# 006 · Step 5B 赛博奶油活体阁楼、双轨动作与记忆闭环

## 1. 今日目标（Goal）
将 Neeko 的 3D 前端房间从「静态立绘框」进化为「活着的微缩赛博奶油动漫阁楼」，打通从无头自主作息、双轨 `.vrma` 骨骼、第四面墙 0-Token 镜头感知、防误触家具操控，到端到端 `silent_remember` + Dreaming 日记沉淀与只读桌面简报的全链路。

## 2. 核心决策（Key Decisions）
- **Visual Craft 六条视觉硬约束**：统一采用 `NeutralToneMapping`、暖奶油主光（`#FFF5E8`）+ 淡薰衣草紫阴影（`#3A2E5C`，禁纯黑阴影）、三点布光 + Rim Light、脚底实时 Blob Shadow + 家具底部 AO（零动态 ShadowMap）、`threshold = 1.05` 克制局部 Selective Bloom（`Eco` 档自动卸载）、一次性 `256–512px` 程序化微质感 Canvas 纹理，以及 `FOV 30°–32°` 人像长焦与 `FOV 46°` 阁楼全景。
- **动作双轨兜底（`.vrma` + Layer 1 程序化骨架）**：引入 `@pixiv/three-vrm-animation`，同时在 `MotionTrackEngine` 实现 6 种基础槽位（`idle` / `walk` / `sit_idle` / `wave` / `stretch` / `hands_on_hips`）与 `stage_perform` 兜底，缺省外部资产零报错无缝运行。
- **静谧生活态 vs. 清醒工作态分离**：闲时 `quiet_living` 保持长驻留、低频看镜头并自然回落 `30fps`；仅当 Brain 处于 `activeTool.status === 'running'` 时切入 `task_focus` 回到工位注视显示器，后台 `ci_alert` 仅闪烁屏幕不强行抢占行走。
- **0-Token 本能 + 静默入库（`silent_remember`）**：镜头感知与家具交互 90% 由前端零延迟零 Token 消化；客户端 `RoomInteractionAggregator` 按 3 分钟聚合、5 分钟静止完全静默；Brain 侧 `silent_remember` 仅调情绪与落盘供夜间 Dreaming 写入 `diary/YYYY-MM-DD.md` 和 `user_notes/room-habits`，不轰炸外部 IM。

## 3. 实现与验证（Implementation & Verification）
- **核心交付（Issues `#17`–`#24` 全部关闭）**：
  - `T1 (#17)`：`packages/protocol/src/room.ts` 定义 `RoomBlueprintSchema` / `RoomWeatherStateSchema` / `DeskBriefResponseSchema`，`avatar.ts` 新增 `ToolActivityStateSchema`，全仓日 Token 预算上调 10 倍至 `2_000_000`。
  - `T2 (#18)`：`apps/client/src/scene/vrma-loader.ts` 与 `engine/motion-track-engine.ts` 实现 `.vrma` 魔数校验加载、`0.35s` cross-fade 与 `0.45s` 异步淡入。
  - `T3 (#19)`：`CyberCreamLoft.tsx` 四区阁楼 + 1-DC `InstancedMesh` 天气粒子 + `SelectiveBloomEffect.tsx` + `Eco/Standard/Ultra` 三档画质；Brain 45 分钟缓存 `env.get_weather_time`；Gateway `static-assets.ts` 支持 `ETag/304` 与流式托管。
  - `T4 (#20)`：`locomotion-engine.ts`（Liang-Barsky 避障 + Dijkstra 寻路）与 `activity-director.ts`（`ActivityPriorityStack` + 跨访问落位）。
  - `T5 (#21)`：`gaze-engine.ts` `80ms -> 200ms -> 400ms` 眼/头/躯干延迟链 + `AttentionArbiter`；`camera-framing.ts` 5 机位长焦平滑导演（`Auto` 12s 最小驻留锁定 / `Wide` / `Desk` / `Follow` / `Free Orbit`）。
  - `T6 (#22)`：`camera-awareness.ts` 实现怼脸、绕后、俯视、狂切、久盯 5 种本能与 6s 全局冷却。
  - `T7 (#23)`：`touch-gesture.ts` 单指 `<10px && <300ms` 防误触、7 个 0-DC 隐形道具代理、`room-interaction-engine.ts` 台灯 60s 三段递进、投影墙 `Screen Bounce Light` 与中央舞台 120 BPM 律动。
  - `T8 (#24)`：`DeskBriefDrawer.tsx`、`GET /api/room/desk-brief`、`RoomInteractionAggregator`、`GovernedBrain.handleRoomInteractionEvent()` 与端口 `0` 端到端集成测试 `room-memory-loop.test.ts`。
- **质量门禁与视觉验收**：
  - `pnpm typecheck`：5 个 workspace + `tsconfig.scripts.json` 零错误通过；
  - `pnpm test`：**46 个测试文件 / 208+ 个测试全部通过**；
  - `pnpm --filter @neeko/client build`：Vite 生产构建通过；
  - `1280×800` 与 `390×844` 双视口实机检查：0 控制台/页面报错，`Standard` 档 `DC 58–88（<= 90）`、`TRI 5.9k–8.0k（<= 65k）`。

## 4. 踩坑笔记（Pitfalls & Notes）
- **`EffectComposer` 吞掉 `gl.info.render` 计数**：`OutputPass` 在 `autoReset=true` 下会把当帧计数冲刷成 `1 DC / 2 TRI`，需在 `composer.render()` 外包 `gl.info.autoReset = false; gl.info.reset()` 才能暴露真实渲染开销。
- **`static-assets.ts` `HEAD` 与大文件内存陷阱**：初版先 `fs.readFile` 再判断 `HEAD`，会导致多 MB `.vrm` 文件在 `HEAD` 探测时被读入堆内存；收尾审查已改回 `HEAD` 零读盘 + `GET` `createReadStream` 流式传输。
- **`useFrame` 原地突变与后台告警节能**：`ci_alert` 仅脉冲屏幕而不强行切入 `task_focus` 行走，才能保住 `30fps` 闲时省电红线；`stageMotion` 需原地改写字段避免每帧 GC 抖动。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）
> *[预留区块：待 Neeko 拥有长期记忆与自主表达能力后，由她回看这篇创世日记并写下自己的吐槽或感想。]*

## 6. 下期预告（Next Up）
- 放入真实 VRM 1.0 角色资产与 `.vrma` 动作包升级模型质感；
- 推进 Step 5A 实时音视频通话（`RealtimeSessionProvider` 双向音频与 Barge-in 打断）及 Phase 6 Desktop Peek。

<details>
<summary>沟通细节与技术备忘</summary>

- **双态架构远期演进**：已将「静谧生活态 vs. 清醒工作态（表现/性能/记忆双轨彻底解耦）」记录至 `docs/IDEAS_BACKLOG.md`，待后续升级双轨记忆检索与响应策略时拆分为正式 ADR。
- **Code Review 收尾修复清单**：
  1. `apps/gateway/src/static-assets.ts`：重构为 `HEAD` 零读盘 + `GET` 流式响应，补充 `static-assets.test.ts` `HEAD` 单测；
  2. `apps/client/src/scene/RenderController.tsx`：消除舞台模式期间每帧 `{ active, beatPulse }` 对象分配；
  3. `apps/client/src/scene/CyberCreamLoft.tsx` & `loft-textures.ts`：情绪白板补齐 `pendingApprovalCount` 实时提示；
  4. `apps/client/src/App.tsx` & `NeekoCanvas.tsx`：`RoomInteractionAggregator` 补齐指针拖拽、按键及触控静止追踪。

</details>
