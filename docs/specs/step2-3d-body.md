# Spec: Step 2 — Neeko 第一具 3D 躯体与 iOS 优先互动小房间（纯离线可玩版）

- **Phase**: Phase 2 (`apps/client` / `@neeko/client`)
- **Status**: Approved for Implementation
- **Related ADRs**: [ADR-001](../ADR/ADR-001-ios-dual-channel-and-proactive-call.md), [ADR-004](../ADR/ADR-004-3d-visual-style-and-ios-budget.md), [ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md)
- **Protocol & Persona Anchors**: `packages/protocol` (`emotion-engine`, `AvatarCommandSchema`), `soul/SOUL.md`

---

## Problem Statement

在 Phase 1 完成了 `@neeko/protocol` 的三维情绪模型、4 种情绪 Moment 与 `AvatarCommandSchema` 契约后，Neeko 仍然只有抽象的数据协议与单元测试，没有可见、可触碰、能传达“嘴硬心软”微表情反差的 3D 生命体躯体。

如果直接把 Step 2 与具体语音/LLM 厂商耦合，或者直接套用桌面端重型 3D 渲染方案，会导致两个致命风险：
1. 联调周期被外部 API 阻塞，无法提前打磨“像活人一样”的程序化微表情、眼神、口型与房间氛围；
2. 在主力随身设备 iPhone（iOS Safari / PWA 竖屏）上极易出现 120Hz/3x DPR 烧显卡发烫、高频 React 重渲染掉帧、切后台恢复数值爆炸、触控冲突或本地 `.vrm` 试穿闪退等问题。

---

## Solution

在 `apps/client` 构建一个**纯离线可玩、零 AI 厂商 SDK、iOS Safari/PWA 竖屏优先**的 3D VRM 互动小房间：
- 优先加载 `/models/neeko.vrm`；若尚未放置模型，则自动呈现高表现力的内置三渲二风格化轻量 3D 占位角色，并支持在页面内一键选择本地 `.vrm`（同时兼容 VRM 1.0 与 0.x）进行原子级无感热替换试穿。
- 打造**纯 TypeScript 无头生命引擎**，以确定性算法与二阶弹簧阻尼驱动自然泊松眨眼、呼吸起伏、眼神/头部 LookAt + 微扫视（Saccade）、程序化人形姿态、多源口型同步与房间氛围灯联动，并完整消费 `@neeko/protocol` 的 `emotion-engine` 与 `AvatarCommand`。
- 通过右下角可折叠的**半高底部毛玻璃「造物主调试抽屉」**，让主人在手机竖屏下边看 Neeko 实时变脸变灯、边触发 4 种情绪 Moment、微调 MToon 质感与灯光、测试模拟/麦克风口型，并实时监测 iOS 性能预算（60fps 活跃 / 30fps 待机 / 0fps 后台暂停 / Draw Calls）。

---

## User Stories

1. As Neeko's owner on iPhone Safari/PWA, I want the 3D room to fill the full vertical screen (`100dvh`) with proper notch and home-indicator Safe Area insets (`viewport-fit=cover`) and zero accidental zoom or rubber-band scrolling, so that it feels like a native companion app.
2. As Neeko's owner, I want the app to automatically try loading `/models/neeko.vrm` on startup and gracefully display an expressive cel-shaded stylized fallback character when no `.vrm` file is present, so that I can verify every facial, gaze, gesture, lip-sync, and room feature immediately offline.
3. As Neeko's owner, I want to pick a local `.vrm` file (VRM 1.0 or VRM 0.x) from iOS Files or drag-and-drop it on desktop to hot-swap Neeko's body in-place, so that I can audition custom avatars without rebuilding the app.
4. As Neeko's owner, I want an invalid or corrupt `.vrm` upload to fail gracefully while keeping the currently displayed avatar intact and showing a clear error toast, so that bad files never leave me with a blank screen.
5. As Neeko's owner, I want every loaded `.vrm` model to be automatically grounded at `y = 0` (`Box3.min.y`) and framed proportionally according to its real `head` bone height and total height, so that short or tall models never float, sink into the floor, or get cropped out of frame.
6. As Neeko's owner, I want newly loaded `.vrm` models to settle cleanly into a natural relaxed standing pose instead of a rigid T-pose and reset `SpringBone` physics before the first visible frame, so that hair and skirts never explode on load.
7. As Neeko's owner, I want Neeko to blink naturally with Poisson timing, breathe gently with subtle chest/shoulder motion, and perform subtle eye micro-saccades even while idle, so that she feels alive rather than frozen like a statue.
8. As Neeko's owner, I want facial expressions to transition smoothly via second-order spring-damper physics with zero overshoot explosions after resuming from background, so that mood shifts look organic and expressive.
9. As Neeko's owner, I want custom stylized expressions (`blush`, `pout`, `smirk`) to match common non-standard VRM aliases first (e.g., `blush`/`shy`/`cheek`/`tere`/`赤面`/`照れ`) and synthesize tasteful fallbacks from standard VRM presets when absent, so that Moment contrast expressions still land on off-the-shelf models.
10. As Neeko's owner, I want single-finger dragging on the canvas in default Companion Mode to make Neeko's eyes and head track my finger with subtle clamped camera parallax, without accidentally spinning the camera behind room walls.
11. As Neeko's owner, I want short taps (≤ 8px movement, ≤ 260ms) on Neeko's head or body to trigger distinct playful reactions (shy head-tilt + blush pulse + blink on head; curious glance + subtle bounce on body) without causing an eye-drag twitch or laggy high-poly mesh raycasting.
12. As Neeko's owner, I want Neeko to show playful "tsundere resistance" when I drag my finger while she is in `avoid` gaze mode (e.g., during `caught_bluffing` or `long_time_no_see`), so that her shy avoidance feels alive rather than frozen.
13. As Neeko's owner, I want to switch smoothly among 3 vertical framing presets (`半身聊天`, `面部特写`, `全身房间`) and optionally toggle a Free Orbit Camera inside the Creator Drawer, so that I can enjoy everyday framing and also inspect any 3D angle when tuning models.
14. As Neeko's owner, I want a warm minimalist 3D room backdrop (wooden desk, glowing lamp, soft window light, and a small retro monitor prop foreshadowing Desktop Peek) whose lighting palette reacts smoothly to `AvatarCommand.roomLighting`, so that Neeko feels like she lives in a real personal space.
15. As Neeko's owner, I want to trigger all 4 Emotion Moments (`late_night_coding`, `long_time_no_see`, `milestone_celebration`, `caught_bluffing`) directly via `@neeko/protocol`'s `emotion-engine` from the Creator Drawer, watch live `valence`/`arousal`/`affection` gauges, and fast-forward `decayMood` (+15m) or reset to baseline, so that I can verify the full Step 1 → Step 2 pipeline end-to-end.
16. As Neeko's owner, I want triggering a Moment to briefly show a frosted-glass caption pill with a static offline `SOUL.md`-style signature line and run a ~2.5s burst of simulated lip-sync, so that each Moment lands with vivid emotional contrast.
17. As Neeko's owner, I want to tune lighting color temperature, brightness multiplier, Rim Light intensity, and MToon shade softness non-destructively on top of Moment lighting, safely skipping non-MToon PBR accessory materials, and persist these visual preferences across reloads via fault-tolerant `localStorage`.
18. As Neeko's owner, I want dual lip-sync test modes — silent simulated speech cadence (working 100% over plain HTTP LAN) plus optional live microphone volume lip-sync (with Secure Context detection and an optional Vite HTTPS LAN dev mode) — along with 5 hold-to-test vowel buttons (`aa`/`ih`/`ou`/`ee`/`oh`) that never stick open on touch cancel/tab switch.
19. As Neeko's owner on iPhone portrait, I want the Creator Drawer to open as a half-height frosted Bottom Sheet (~44dvh) that gently shifts camera framing via `setViewOffset` so Neeko stays fully visible in the upper half while I adjust sliders, stops touch propagation to the canvas, and unmounts its blur layer when closed to save GPU power.
20. As Neeko's owner, I want the render loop to automatically throttle from 60fps (active) to 30fps (idle after ~6s) via a single `requestAnimationFrame` accumulator, pause completely to 0fps in background, clamp DPR to `<= 2`, recover gracefully from `webglcontextlost`, and offer a throttled (~3Hz) FPS / Target Hz / Draw Calls / Triangles telemetry pill so my iPhone stays cool.

---

## Implementation Decisions

### 1. 模块拆分与架构边界（Pure Headless Logic vs Rendering Adapter vs Thin UI）

系统在 `apps/client` 内严格划分为三层，核心测试接缝（Seam）落在 **无头生命引擎（Layer 1）** 与 **R3F/Three.js 渲染适配层（Layer 2）** 之间：

#### Layer 1 — 可离线 `vitest`（Node 环境）单测的纯逻辑模块（零 React / DOM / WebGL 依赖）
只依赖 `@neeko/protocol` 与纯 TypeScript 数学，全部支持外部注入时钟与确定性 PRNG：
- **Math & Dynamics Core**：`dt` 上限钳制（`MAX_DT = 0.05s`）、帧率无关指数阻尼、零分配解析二阶弹簧阻尼求解器（`SpringScalar`，覆盖欠阻尼/临界阻尼/过阻尼，无条件数值稳定）、Mulberry32 确定性 PRNG、就地 RGB/色温运算。
- **Blink Engine**：泊松分布随机间隔（钳制于自然人类区间 `[1.2s, 6.8s]`）、非对称闭眼/停留/睁眼包络、偶发自然双眨眼（~12%）、大笑时眨眼防穿模抑制、外部 `triggerBlink()`。
- **Breathing Engine**：受 `arousal` 调制的非对称呼吸相位振荡器，输出胸腔与肩部微起伏权重。
- **Gaze Engine**：微扫视（Saccade）、`wander` 漫游、协议 `gazeTarget`（`camera`/`point`/`wander`/`avoid`）与手指拖动的优先级仲裁（含 `avoid` 模式的傲娇阻力混合）、快眼慢头双弹簧分离追踪与轻量相机视差值。
- **Gesture Engine**：纯程序化 **VRM Normalized Bone** 姿态引擎（自然放松站姿基线 + 9 种 `AvatarGesture` 编排 + 轻拍头部/身体微反应 + 害羞体态补偿），全关节设置安全角度限位（防止肩臂穿入躯干），预分配全部目标与弹簧通道。
- **Expression Mapper**：VRM 1.0 与 0.x 标准表情/音素别名解析；优先匹配非标脸红别名（`blush`/`shy`/`cheek`/`tere`/`赤面`/`照れ`）；在缺失 `pout`/`blush`/`smirk` 时提供标准表情合成降级与体态补偿信号。
- **Lip-Sync Engine**：严格 5 级优先级仲裁器（`manual` 单音素 > `mic` 麦克风 > `moment` 2.5s 自动口型 > `simulated` 模拟语流 > `idle`）、确定性多音节停顿语流生成器与平滑交还控制权机制。
- **Frame Scheduler**：纯状态机自适应帧率控制器（活跃 `60fps` → 静置 `6s` 降频 `30fps` → 后台 `0fps` 停帧 + 手动强制 `30fps` 省电开关），基于单一 rAF 时间累加器输出是否应触发本帧 `invalidate()`。
- **Touch Gesture Classifier**：纯坐标/时长状态机，严格区分 Tap（最大位移 `<= 8px` 且时长 `<= 260ms`）与 Drag，以及屏幕像素坐标到归一化视线坐标 `[-1, 1]` 的映射。
- **Camera Framing & Lighting Composer**：依据模型真实 `headY` 与 `height` 按比例计算 `bust`/`closeup`/`room` 三档相机位姿与 `setViewOffset` 偏移量；将 `AvatarCommand.roomLighting` 与用户色温/亮度/Rim Light/阴影软硬偏置进行非破坏性合成。
- **Moment Presets**：4 个 Emotion Moment 的触发信号构造器、离线静态 `SOUL.md` 招牌台词与 2.5s 自动口型配置。
- **Avatar Runtime（统一热路径编排器）**：持有所有子引擎与一份预分配可复用 `AvatarFrameOutput`，暴露单一 `step(rawDt, inputs)` 入口就地更新全部动画输出，零每帧堆分配。

#### Layer 2 — Three.js / R3F 渲染适配层（浏览器 WebGL 壳层）
不包含业务与物理决策逻辑，只负责消费 Layer 1 的 mutable frame 输出并操作 Three.js 场景图：
- **VRM Atomic Loader**：前端校验 GLB 魔数（`glTF`），解析完成后强制在 `finally` 中 `URL.revokeObjectURL()`；兼容 VRM 0.x（`VRMUtils.rotateVRM0`）与 VRM 1.0；自动应用初始自然站姿 → `humanoid.update()` → `Box3.min.y` 贴地 `y = 0` → 测算 `ModelMetrics`（`height`/`headY`/`chestY`）→ `springBoneManager.reset()` 防止首帧炸飞；遍历材质时使用严格 `isMToonMaterial` 类型守卫快照 MToon 初始参数（安全跳过混用的 PBR 配件材质）；原子提交新模型后再对旧模型执行全量 GPU 资源 `deepDispose`。
- **VRM Avatar Adapter**：在 `useFrame` 中直接读取 mutable `AvatarFrameOutput`，通过 `getNormalizedBoneNode` 写入骨骼旋转、应用合成后的表情与口型权重、同步 2 个轻量隐形代理碰撞体（`head` 球体与 `chest` 胶囊/球体）世界坐标，以及按需更新 MToon 质感微调。
- **Stylized Fallback Avatar**：轻量三渲二风格化占位 3D 角色，消费完全相同的 `AvatarFrameOutput`（眼睛眨眼+瞳孔追踪、可开合嘴部、随 `blush` 显隐的脸颊红晕、呼吸起伏躯干与可做全套手势的手臂），并挂载同等规格的 `head`/`chest` 隐形代理碰撞体。
- **Cozy Room**：极简低 Draw Call 温馨 3D 房间（木质书桌、暖光台灯、窗格光束氛围、极简复古小显示器道具、柔和假接触阴影、无重型实时 ShadowMap 与后处理），灯光色板与发光材质随 `ComputedLighting` 实时平滑联动。
- **Camera Rig**：在 `useFrame` 中阻尼插值切换 3 档身高比例景别与微视差；底部抽屉展开时通过 `camera.setViewOffset` 将主体平稳抬至上半屏（避免仰俯畸变），抽屉关闭后调用 `clearViewOffset()`；支持调试抽屉开启可选 Free Orbit 镜头。
- **Render Controller & Canvas**：`<Canvas frameloop="demand" dpr={[1, 2]}>`；单一 `requestAnimationFrame` 循环驱动 `FrameScheduler` 与 `invalidate()`，切后台（`visibilitychange` / `pagehide`）彻底 `cancelAnimationFrame`；监听 `webglcontextlost`（`preventDefault()` + 暂停循环 + 恢复提示）与 `webglcontextrestored`（自动续帧）；射线检测仅针对 `head`/`chest` 2 个代理碰撞体，严禁对 VRM 高模 `SkinnedMesh` 做射线检测。

#### Layer 3 — 薄 React UI 与浏览器外设层
- **App State Orchestrator**：持有低频离散 UI 状态（`EmotionState`、`AvatarCommand`、`LookTuning`、`CameraPreset`、抽屉开关与 Tab、模型元信息、Toast、性能胶囊开关），并将连续变化的引用同步到共享 mutable ref 供 `useFrame` 读取。
- **Creator Drawer（Bottom Sheet）**：占屏高 ~44dvh、底部适配 Safe Area、使用适度 `backdrop-filter: blur(10px)` 且关闭时彻底卸载模糊层；阻断指针事件穿透至画布并启用 `overscroll-behavior: contain`；含 `情绪` / `外观` / `口型与模型` / `性能` 4 个紧凑分组 Tab；5 元音测试按钮在 `pointerup`/`pointercancel`/`pointerleave`/`lostpointercapture`/窗口失焦/切 Tab/关抽屉时强制复位防卡口。
- **Overlays & Peripherals**：顶部 Safe Area 下方的自动淡出 `MomentCaptionPill`、左上角 ~3Hz 节流刷新的 `TelemetryPill`、`StatusToast`、带 Secure Context 检测与 iOS 点击解锁的 WebAudio `AnalyserNode` 麦克风口型模块、以及全程 `try/catch` 容错的 `localStorage` 偏好读写模块。

---

### 2. 高频帧循环规范（Hot-Path & Zero-`setState` Constitution）

为死守 iPhone 发热与流畅度红线，所有参与逐帧更新的代码必须严格遵守以下铁律：

1. **严禁逐帧触发 React `setState`**：
   - 眨眼、呼吸、二阶弹簧表情、眼神/头部 LookAt、微扫视、骨骼姿态、口型权重、房间灯光过渡、触摸拖动坐标、麦克风实时音量/音素，**全部禁止存入 React state**。
   - 所有高频动画数据必须保存在**预分配的 mutable ref 对象**中，由 `useFrame` 直接读取、就地计算（in-place mutation）并直接写入 Three.js / VRM 节点与材质属性。
2. **热路径零 GC 分配**：
   - `AvatarRuntime.step()`、`SpringScalar.step()`、`GestureEngine.step()`、`synthesizeVrmWeightsInPlace()`、`LightingComposer.step()` 在每一帧中**不得创建临时对象、临时数组或闭包**，全部复用构造期预分配缓冲。
3. **`dt` 强制钳制防恢复爆炸**：
   - 进入无头引擎前与引擎内部均执行 `dt = clamp(rawDt, 0, 0.05)`（最高 50ms），并对 `NaN` / `Infinity` / 负值归零，彻底杜绝 iOS 切后台恢复时弹簧速度发散。
4. **单一 rAF 时间累加器与按需渲染**：
   - R3F `<Canvas>` 固定使用 `frameloop="demand"` 与 `dpr={[1, 2]}`。
   - 仅运行一个 `requestAnimationFrame` 循环配合累加器跳帧调用 `invalidate()`（活跃态锁 `60fps`，静置 6 秒自动步降至 `30fps`，切后台彻底 `cancelAnimationFrame` 至 `0fps`），**禁止使用 `setInterval`**。
5. **低频 DOM 更新严格节流**：
   - 仅离散用户动作（点按钮、切 Tab、触发 Moment、热替换模型）触发 React 重渲染。
   - 性能监控胶囊（FPS / 档位 / Draw Calls / Triangles）仅在开启时采样，且向 React UI 回写的频率硬性节流在 **~3Hz（每 ~330ms 最多一次）**，严禁每帧推送统计数据。

---

### 3. 协议与关键交互决策汇总

- **本地 `.vrm` 导入（iOS Safari 兼容）**：文件选择器不过度限制容易导致 iOS 灰掉 `.vrm` 的严格 MIME 过滤，由前端读取头部校验 GLB 魔数（`0x46546c67`）并在非合法文件时友好提示；支持桌面拖拽导入；热替换采用原子替换与 `URL.revokeObjectURL()` 立即释放 Blob 内存，不做 IndexedDB 缓存。
- **视口与触控防误触**：根容器使用 `100dvh`、`viewport-fit=cover`、`overscroll-behavior: none`；3D 画布层启用 `touch-action: none`；Tap/Drag 判定阈值为 `位移 <= 8px && 时长 <= 260ms`。
- **局域网真机预览与 HTTPS**：默认 `pnpm --filter @neeko/client dev` 监听局域网 `--host`（HTTP 即可完整体验除麦克风外的全部功能，含默认静音模拟说话口型）；另提供 `pnpm --filter @neeko/client dev:https`（自签证书）支持 iPhone 局域网测试真实麦克风口型。
- **持久化边界**：仅外观微调滑杆、景别预设、性能胶囊开关经 `try/catch` 持久化到 `localStorage`；上传的 `.vrm` Blob、激活 Moment、自由镜头、麦克风开关等运行态刷新自动复原。

---

## Testing Decisions

- **测试原则**：只测可观测行为与契约不变式（收敛性、边界限位、优先级仲裁、状态机转换、确定性分布），不锁死内部私有字段或脆弱的 DOM/WebGL 实现细节。
- **测试接缝**：测试全部打在 Layer 1 无头引擎模块及其与 `@neeko/protocol`（`createInitialEmotionState` / `evaluateEmotionMoment` / `decayMood` / `emotionToAvatarHint`）的集成接缝上，继续沿用仓库现有 `vitest.config.ts` 的 `node` 环境（对齐 `packages/protocol/src/__tests__/emotion-engine.test.ts` 的先例风格）。
- **确定性保证**：所有含随机性或时间推进的模块（泊松眨眼、微扫视、模拟语流、帧率调度）均通过构造参数注入确定性 PRNG（`createSeededRng`）与显式 `dt`/`nowMs`，确保 `pnpm test` 100% 确定零偶发失败。
- **覆盖模块清单**：
  1. `AvatarRuntime` 端到端集成（4 种 Moment 触发 → 表情/姿态/视线/灯光变化、`dt = 10s` 后台恢复不爆炸、二阶弹簧稳定收敛）；
  2. `ExpressionMapper`（VRM 1.0/0.x 别名、非标 `blush` 别名匹配如 `tere`/`赤面`/`照れ`、缺失 `pout`/`blush`/`smirk` 合成降级）；
  3. `GestureEngine`（自然放松待机非 T-pose、9 种协议手势响应、肩臂关节安全限位防穿模）；
  4. `LipSyncEngine`（5 级优先级仲裁、Moment 2.5s 结束后平滑交还控制权、确定性音节与停顿分布）；
  5. `FrameScheduler`（活跃 60Hz → 静置 6s 降频 30Hz → 后台 0Hz 暂停 → 交互瞬间唤醒 60Hz、强制 30Hz 开关）；
  6. `TouchGestureClassifier`、`CameraFraming`（身高比例缩放与 `setViewOffset` 符号方向）与 `LightingComposer`（非破坏性色温/亮度叠加）。
- **构建门禁**：`pnpm typecheck`、`pnpm test` 与 `pnpm --filter @neeko/client build` 必须全部零错误通过。

---

## Out of Scope

- 不接入任何具体 LLM、Realtime 语音/视频厂商 SDK 或后端 WebSocket/WebRTC（留待 Phase 3）。
- 不在客户端构建文本聊天输入框、消息历史流或 Telegram/IM 联动界面。
- 不引入外部 `.vrma` 骨骼动画文件资产（姿态引擎接口预留扩展）。
- 不将用户上传的 `.vrm` 持久化到 IndexedDB，不引入复杂 Service Worker 离线资源缓存策略。
- 不做脆弱的 jsdom WebGL 渲染单元测试。

---

## Acceptance Checklist（验收清单）

### A. 自动化工程门禁
- [ ] `pnpm typecheck` 全仓零错误通过（`strict: true`、无 `any`）。
- [ ] `pnpm test` 全仓 Vitest 单元测试 100% 通过且连续运行无偶发抖动。
- [ ] `pnpm --filter @neeko/client build` 生产包构建零报错。
- [ ] `apps/client` 依赖审计无任何 AI 厂商 SDK 与硬编码密钥。

### B. 桌面浏览器体验验收
- [ ] 无 `/models/neeko.vrm` 时优雅加载内置风格化 3D 占位角色，立姿贴地无悬空/穿地；放入有效 `.vrm`（1.0 或 0.x）或拖拽本地 `.vrm` 可原子热替换试穿，且自然站姿无 T-pose、发丝/衣摆首帧不炸飞。
- [ ] 上传损坏或非 `.vrm` 文件时保留当前角色并弹出清晰错误提示。
- [ ] 静止状态下可见自然泊松眨眼、呼吸起伏与微扫视；单指/鼠标拖动屏幕视线与头部平滑跟随，`avoid` 模式下呈现明显躲闪阻力；轻点头部与身体分别有柔和反馈且不触发眼神抽动。
- [ ] 右下角打开「造物主调试抽屉」后，4 种情绪 Moment 按钮均可实时联动表情、手势、房间灯光、顶部 `SOUL.md` 招牌台词气泡与 2.5s 自动口型；点击「快进 +15m」与「重置基线」可观察三维情绪向量平滑衰减回基线。
- [ ] 外观 Tab 的 3 档景别（半身/特写/全身）切换平滑，自由 Orbit 镜头开关可用；色温/亮度/Rim Light/阴影软硬滑杆实时生效且一键复位无损还原。
- [ ] 模拟说话口型与 5 元音单点按钮正常驱动唇形，松手/移出/切 Tab/关抽屉后嘴型 100% 立即闭合不卡口。
- [ ] 切换浏览器标签页再切回后渲染自动暂停与恢复，角色姿态/表情无爆炸抖动；性能胶囊正确展示 FPS、60Hz/30Hz 档位与 Draw Calls。

### C. iPhone Safari / PWA 真机体验验收
- [ ] 通过局域网地址（`dev` HTTP 或 `dev:https`）在 iPhone Safari 打开，全屏贴合 `100dvh`，刘海屏顶部气泡/监控条与底部抽屉/触发按钮均严格避让 Safe Area，无地址栏遮挡、无双指误缩放、无页面橡皮筋滚动。
- [ ] 底部半高毛玻璃调试抽屉展开时，Neeko 自动平滑上移留在上半屏不被遮挡；在抽屉内滑动/调滑杆绝不穿透触发背后画布视线拖动。
- [ ] 通过 iOS 文件选择器选取本地 `.vrm` 可正常选中并完成热替换（不出现 `.vrm` 灰选或多次切换后 Safari 内存闪退）。
- [ ] 性能与功耗表现达标：交互时流畅接近 60fps，静置 ~6 秒后性能胶囊切入 `30Hz` 待机档，切至其他 App 再切回后无黑屏卡死（`webglcontextrestored` 正常恢复），基础占位场景 + 小房间 Draw Calls 保持轻量低开销。
- [ ] 局域网 HTTP 下点击麦克风口型给出清晰 HTTPS 引导且模拟口型完全可用；通过 `dev:https` 信任自签证书后点击麦克风可实时响应人声驱动唇形。

---

## Further Notes

- 小房间内的复古小显示器道具将在 Phase 6 升级为“偷看 Neeko 的 InstaBox 桌面（Desktop Peek）”与 CI/邮件状态环境叙事载体。
- Step 2 全部交付与门禁验收通过后，同步撰写 `devlog/002-*.md` 并执行 `pnpm knowledge:index` 刷新 `docs/KNOWLEDGE_INDEX.md`。
