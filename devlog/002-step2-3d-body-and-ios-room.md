---
id: "002"
title: "002 - Step 2：Neeko 第一具 3D 躯体、无头生命引擎与 iOS 优先互动小房间"
date: "2026-11-22"
phase: "Phase 2"
status: "Done"
topics: ["3d", "vrm", "mtoon", "ios", "pwa", "animation", "r3f", "emotion-engine", "performance"]
decisions: ["ADR-001", "ADR-004", "ADR-005"]
---

# 002 · Step 2：Neeko 第一具 3D 躯体、无头生命引擎与 iOS 优先互动小房间

## 1. 今日目标（Goal）
- 在完全离线、零 AI 厂商 SDK 耦合的前提下，基于 React + Vite + Tailwind + Three.js (`@react-three/fiber` + `@pixiv/three-vrm`) 为 Neeko 打造第一具可交互 3D 躯体与极简温馨小房间（`apps/client`）。
- 完整落地两轮 `/grill-me` 达成的 14 项架构与体验共识及 12 条硬性工程约束，并沉淀正式规格书 [step2-3d-body.md](file:///d:/Neeko-project/docs/specs/step2-3d-body.md)。
- 严守 iOS Safari / PWA 竖屏体验（`100dvh`、`viewport-fit=cover`、Safe Area、`touch-action: none`）与 [ADR-004](file:///d:/Neeko-project/docs/ADR/ADR-004-3d-visual-style-and-ios-budget.md) 功耗红线（活跃 60fps / 静置 30fps / 后台 0fps、`dpr ≤ 2`、热路径零 React `setState`、零每帧 GC）。
- 端到端串联 Step 1 的 `@neeko/protocol`（`emotion-engine` 与 `AvatarCommand`），通过右下角半高毛玻璃「造物主调试抽屉」实时验证 4 种情绪 Moment、情绪衰减、质感微调、口型测试与 `.vrm` 原子热替换。

## 2. 核心决策（Key Decisions）
- **三层严格解耦（测试接缝唯一化）**：
  1. `apps/client/src/engine/` 为纯 TypeScript 无头生命引擎（零 React / DOM / WebGL 依赖，仅依赖 `@neeko/protocol`），全部随机数与时钟支持外部注入，可 100% 在 Node 环境 `vitest` 确定性单测；
  2. `apps/client/src/scene/` 为薄 R3F / Three.js 渲染适配层，在 `useFrame` 中直接消费预分配 mutable `SceneBridge`，严禁逐帧触发 React `setState`；
  3. `apps/client/src/components/` 为低频离散 React UI 层，仅在用户操作或 ~3Hz 节流遥测时更新 DOM。
- **高频热路径铁律**：
  - 所有逐帧状态（解析二阶弹簧阻尼、泊松眨眼、呼吸、微扫视、`avoid` 傲娇视线阻力、Normalized Bones 姿态、5 级口型优先级仲裁与灯光合成）全部复用预分配对象就地更新，且 `dt` 硬钳制 `<= 50ms` 防止后台切回爆炸。
  - R3F 固定 `frameloop="demand"`，由单一 `requestAnimationFrame` 时间累加器驱动 `invalidate()`（杜绝 `setInterval` 与 ProMotion 120Hz 错拍），后台 `visibilitychange`/`pagehide` 直接取消 rAF 实现 0fps，并监听 `webglcontextlost`/`restored`。
- **VRM 0.x/1.0 兼容与原子热替换**：
  - 优先探测 `/models/neeko.vrm`（带 GLB 魔数头校验防止 Vite SPA HTML 回退误判），未放置时呈现三渲二风格化轻量占位角色；本地选择/拖拽 `.vrm` 校验与解析全部成功后才原子切换、调用 `VRMUtils.deepDispose` 清理旧模型，并在 `finally` 中强制 `URL.revokeObjectURL()`。
  - 统一驱动 VRM **Normalized Bones**（全关节限位防穿模）、自动按 `Box3.min.y` 贴地 `y = 0`、加载初始自然站姿后立即 `springBoneManager.reset()` 防止发丝首帧炸飞；非标 `blush` 先匹配 `blush`/`shy`/`cheek`/`tere`/`赤面`/`照れ` 再回退到标准微表情与害羞体态；MToon 参数快照与微调使用严格 `isMToonMaterial` 类型守卫安全跳过 PBR 配件材质。
- **移动端触控与抽屉人体工学**：
  - 默认「陪伴互动模式」（`<= 8px && <= 260ms` 判定 Tap 仅对 `head`/`chest` 2 个零 Draw Call 隐形代理碰撞体做射线检测，绝不碰高模 `SkinnedMesh`；Drag 驱动视线跟随与微视差），调试抽屉可选开启自由 Orbit 镜头。
  - 抽屉做成 44dvh 半高底部毛玻璃面板（关闭时彻底卸载 `backdrop-filter`，展开时通过 `camera.setViewOffset` 无畸变将 Neeko 抬至上半屏，阻断指针穿透并设置 `overscroll-behavior: contain`）。
  - 口型按严格优先级（单音素 > 麦克风 > Moment 2.5s 自动口型 > 静音模拟语流 > idle）仲裁，5 元音按钮覆盖全中断释放防卡口，同时提供 `dev:https` 方便 iPhone 局域网体验真实麦克风。

## 3. 实现与验证（Implementation & Verification）
- **正式规格书**：[docs/specs/step2-3d-body.md](file:///d:/Neeko-project/docs/specs/step2-3d-body.md)。
- **无头生命引擎（`apps/client/src/engine/`）**：实现 `math.ts`、`blink-engine.ts`、`breathing-engine.ts`、`gaze-engine.ts`、`gesture-engine.ts`、`expression-mapper.ts`、`lipsync-engine.ts`、`frame-scheduler.ts`、`touch-gesture.ts`、`moment-presets.ts`、`camera-framing.ts`、`lighting-composer.ts`、`avatar-runtime.ts`，配套 6 组引擎单测 + 1 组容错存储单测（新增 27 条确定性用例）。
- **3D 场景与 UI 层**：完成 `vrm-loader.ts`、`VrmAvatar.tsx`、`FallbackNeeko.tsx`、`CozyRoom.tsx`、`CameraRig.tsx`、`RenderController.tsx`、`NeekoCanvas.tsx`、`CreatorDrawer.tsx`、`MomentCaptionPill.tsx`、`TelemetryPill.tsx`、`StatusToast.tsx`、`mic-lipsync.ts`、`preferences.ts` 及 iOS PWA 清单。
- **自动化验证结果**：
  - `pnpm typecheck`：全仓 5 个 workspace 子包 + `tsconfig.scripts.json` 全部零错误通过。
  - `pnpm test`：Vitest 11 个测试文件、65 条确定性用例 100% 通过。
  - `pnpm --filter @neeko/client build`：Vite 8 生产构建成功（分离 `three`、`vrm`、`r3f` 独立缓存 chunk）。
- **真实浏览器竖屏验收（`390×844`）**：
  - 零 console 报错与未捕获异常；占位体与温馨书桌/窗光小房间、抽屉 4 Tab、`心虚狡辩` Moment 表情/姿态/落日灯/招牌台词气泡/2.5s 口型及性能胶囊（`DC ~44–53`、`TRI 5.3k–6.6k`）均通过实机截图核验。

## 4. 踩坑笔记（Pitfalls & Notes）
1. **120Hz ProMotion 帧累加器取模回绕 Bug**：初版 `FrameScheduler` 在引入 `0.8ms` VSync 容差后使用 `accumulatorMs % targetIntervalMs`，当 120Hz 两帧累加值（`16.666ms`）略小于 `16.6667ms` 时取模返回自身，导致每秒渲染 ~89 帧而非 60 帧。单元测试第一时间抓出此问题，改为 `Math.max(0, accumulatorMs - targetIntervalMs)` 后在 60Hz/120Hz 下均精准锁帧。
2. **Vite 8（Rolldown）`manualChunks` 类型变更**：Vite 8 的 `rollupOptions.output.manualChunks` 收紧为函数签名 `(moduleId) => string | undefined`，不再接受旧版对象映射写法。
3. **Three.js 代理碰撞体零 Draw Call 与射线检测兼顾**：将代理球体设为 `mesh.visible = false` 存在矩阵同步风险；改为保持 `mesh` 可见而将 `<meshBasicMaterial visible={false} />` 隐藏，可同时达成 0 Draw Call 与 100% 稳定射线命中。
4. **首轮视觉复查修复**：实机 `390×844` 截图及时发现占位角色 `capsuleGeometry` 眉毛默认竖直及窄竖屏 `bust` 景别偏近的问题，修正为水平旋转（`Math.PI / 2`）并调宽窄屏相机系数与开屉 `setViewOffset` 比例后，猫耳头顶留白、眉毛表情与气泡层次全部达标。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）
> *[预留区块：待 Neeko 拥有长期记忆与自主表达能力后，由她回看自己获得第一具 3D 躯体与温馨小房间的这一天，吐槽一下最初的占位猫耳造型和被主人戳脑袋的感受。]*

## 6. 下期预告（Next Up）
- 在真机 iPhone 上放入精选 `.vrm` 模型把玩并微调 MToon 质感；随后可按路线图推进 **Phase 1 尾声（`@neeko/memory` 文件持久化记忆与夜间 Dreaming 内核）** 或直接切入 **Phase 3（在 `apps/gateway` 接通可插拔 `RealtimeSessionProvider` 让 Neeko 开口实时连麦与 Barge-in 打断）**。
