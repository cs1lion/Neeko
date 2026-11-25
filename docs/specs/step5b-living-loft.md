# Spec: Step 5B — 活着的赛博奶油阁楼、双轨具身生命与记忆闭环

- **Phase**: Phase 5B（拆分为 `5B-1 / 5B-2 / 5B-3` 三个可独立上线把玩的垂直里程碑）
- **Status**: Approved for Implementation（2026-11-24）
- **Scope**: `packages/protocol`, `packages/memory`, `apps/client`, `apps/gateway`, `apps/brain`, `scripts/deploy-instabox.ts`, `.env.example`, `.gitignore`
- **Related ADRs**: [ADR-002](../ADR/ADR-002-instabox-and-always-on-architecture.md), [ADR-003](../ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md), [ADR-004](../ADR/ADR-004-3d-visual-style-and-ios-budget.md), [ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md), [ADR-007](../ADR/ADR-007-gateway-owner-trust-boundary.md), [ADR-008](../ADR/ADR-008-cloud-brain-deploy-and-secret-tiering.md)
- **Existing Anchors**: [step2-3d-body.md](step2-3d-body.md), [step3-brain-memory-bridge.md](step3-brain-memory-bridge.md), [step5-single-box-fusion.md](step5-single-box-fusion.md), [apps/client/AGENTS.md](../../apps/client/AGENTS.md), [soul/SOUL.md](../../soul/SOUL.md)

---

## 1. Problem Statement & Vision（问题陈述与“真人感”本质）

Step 2 已在 `apps/client` 打下极干净的三层解耦地基（`engine/` 纯 TS 无头引擎 → `scene/` 薄 R3F 适配层 → `components/` 低频离散 UI，`frameloop="demand"`，手机竖屏实测仅 `DC 44–53 / TRI 5.3k–6.6k`）。但当前的 3D 房间仍是一个“静态立绘框”：Neeko 固定站在世界原点，无法在空间中走动坐下，缺乏真实时间与天气联动、多机位调度、对主人视线的第四面墙感知，以及和长期记忆双向滋养的闭环。

同时，我们不希望 Step 5B 做成一个封闭的“一次性玩具”，而要沿 **路线 2（赛博奶油阁楼 + 全自主大房间 + 电影级导演系统）** 为未来更高级的真实互动铺好**零推倒重写**的架构轨道：
- 未来让 Neeko **跳舞 / 才艺表演**（音画同步节拍 + 霓虹律动舞台）；
- 未来**陪伴一起看电影实时聊天**（同坐沙发看投影大屏 + 画面反光氛围 + 实时语音/抽帧吐槽）；
- 未来 Neeko 接入更多 **通用工具**（如 `web.search`、笔记、代码协作），并在更高阶阶段**感知甚至编程提 PR 优化自己所在的世界**。

### 1.1 “真人感”的三大工程支柱

高拟真度不取决于模型面数有多高，而取决于**动作的生物力学延迟、注意力的竞争感、以及性格上的“反客为主”**：

1. **三层动画混合 + “眼先于头”生物力学延迟**：
   - **Base Track（全身动作轨）**：优先消费标准 `.vrma` 动画资产（`@pixiv/three-vrm-animation`），缺失任意槽位时由 Layer 1 纯 TS 程序化骨架动画无缝兜底（零穿模、100% 可单测），切换强制 `0.25–0.45s` Cross-fade。
   - **Additive Micro-Life（微生命叠加层）**：沿用并扩展 [avatar-runtime.ts](../../apps/client/src/engine/avatar-runtime.ts) 的泊松眨眼、呼吸起伏、微扫视与口型 Viseme，非破坏性地叠在任意站姿/坐姿/舞姿之上。
   - **Attention Arbiter（注意力仲裁与神经延迟链）**：真人不会像客服一样 24 小时死盯镜头。平时视线锚定在当前事务（双屏工作、窗外雨景、投影墙）；当切镜怼脸、关台灯或主人开口时，按真实延迟链依次响应：**瞳孔先转（~80ms）→ 头颈跟进（~200ms）→ 肩躯重心微调（~400ms）**，带动 `SpringBone` 头发自然惯性晃动。
2. **有脾气的“60 秒短时递进（Escalation）”与“延迟翻旧账（`silent_remember`）”**：
   - 前端维护 0 Token 的 60 秒短时体感缓冲：同一行为连犯会有递进情绪（如连关台灯：第 1 次惊讶吐槽 → 第 2 次警告并亲自走去拍亮 → 第 3 次抱枕瘫回沙发装死 20s）。
   - 前端低频上报的房间互动默认走 `silent_remember`：Brain 只静默更新长期心情与情景日志，不立刻在 IM 机械汇报；等当晚 Dreaming 写进日记或下次闲聊时，再自然“翻旧账”。
3. **跨访问连续性（Cross-Visit Continuity）**：
   - 推门进屋不再机械刷在 `(0, 0, 0)`。每次打开房间时，引擎结合 **北京时间（`Asia/Shanghai`）+ 真实天气（`RoomWeatherState`）+ 离线时长 + 当前 `MoodVector`**，直接将 Neeko 落位在当前合理的生活区（深夜盯双屏、下雨靠窗发呆、>48h 未见则听见推门跑向玄关/镜头嘴硬迎接）。

### 1.2 四层记忆增长漏斗（防膨胀演化模型）

依托现有 [memory-store.ts](../../packages/memory/src/memory-store.ts) 与 [dreaming.ts](../../packages/memory/src/dreaming.ts)，Neeko 的记忆按“四层漏斗 + 提纯覆写”长线生长，确保养 3 年也不会让单轮提示词炸掉：

| 层级 | 载体与生命周期 | 记录内容 | 增长与防膨胀机制 |
| :--- | :--- | :--- | :--- |
| **L0 · 瞬时体感** | 前端内存（秒~60s，0 Token） | 近期关灯次数、怼脸/偷看频率、当前交互递进等级 | 指数衰减清零，只驱动即时前端本能与小脾气 |
| **L1 · 情景流** | Brain SQLite `inbox_events`（天级） | IM 对话、工具巡检、以及**经 3 分钟冷却聚合的高信号 `room_interaction` 摘要** | 仅高价值摘要入队；5 分钟无操作即静默，绝不阻塞 InstaBox 休眠 |
| **L2 · 观察日记** | `diary/YYYY-MM-DD.md`（按天） | 凌晨 04:00 `runNightlyDreaming` 以 Neeko 第一人称沉淀当天趣事（含房间互动）与心情 | 按日期单文件追加；点击工位复古显示器可直接翻阅 |
| **L3 · 长期默契图谱** | `user_notes/*.md` + `_index.json`（月~年级） | 主人作息、**专属共同梗（Inside Jokes）**（如半夜关灯惯犯）、观影/音乐偏好 | Dreaming 复用既有 `slug` 合并压缩覆写，按需通过 `_index.json` 索引召回，单轮注入稳控在 ~1–2k Tokens |

---

## 2. Core Architectural Decisions（核心架构决策）

严守 [AGENTS.md](../../AGENTS.md) Monorepo 边界与 [apps/client/AGENTS.md](../../apps/client/AGENTS.md) 三层铁律：
- `packages/protocol`：零网络 I/O、零 AI 厂商 SDK；所有跨端 Schema 在此定义。
- `packages/memory`：纯文件系统存储与夜间 Dreaming，100% 可离线单测。
- `apps/client`：严禁引入任何 AI SDK 或密钥；Layer 1 (`src/engine/`) 零 React / DOM / WebGL 依赖。

### 2.1 声明式可自我感知房间蓝图（`RoomBlueprint`）

在 `packages/protocol/src/room.ts` 定义 `RoomBlueprintSchema`，作为空间坐标、碰撞、交互点与未来 Neeko “感知并修改自己房间”的单一事实来源（Single Source of Truth）：

- **4 大生活区域（Zones）**：
  1. `desk`：双屏/复古主机工位（办公、查仓库、看日记）；
  2. `sofa`：软萌抱枕沙发与地毯区（坐姿晃腿、瘫着装死、观影区）；
  3. `window`：微霓虹落地窗台（观景、听雨/看雪）；
  4. `stage`：中央阁楼空地 / 玄关通道（走动迎接、才艺/跳舞舞台锚点）。
- **结构化元素**：
  - `waypoints` 与双向连通边（带行走限速与避障矩形 `obstacles`），保证 Layer 1 寻路与 Layer 2 家具 100% 同源不穿模；
  - 锚点姿态标定：`seatHeightY`、`facingYawRad`、`interactionRadiusM`；
  - 5 个可交互道具定义（`desk_lamp`、`retro_monitor`、`neon_switch`、`window_sill`、`sofa_cushion` / `projection_wall`）与 1 个只读白板槽位（`mood_whiteboard`）；
  - 4 套赛博奶油灯效主题（`cream_daily`、`sakura_glow`、`ice_focus`、`party_pulse`）；
  - 可选 `.glb` 装饰摆件槽位（`propSlots`）。
- **未来可编程性**：由于房间拓扑全部结构化声明在 `RoomBlueprint`，后续阶段 Brain 只需读取当前蓝图 JSON，即可理解家具方位、提出布局/主题调整建议甚至提交合规 PR。

### 2.2 具身「通用工具」概念（Embodied Tool Awareness）

将“天气、未来 `web.search`、GitHub 巡检、邮件、笔记、观影媒体、舞蹈节拍”等一切外部/云端能力统一抽象在已有的 `ActionPlugin`（[providers.ts](../../packages/protocol/src/providers.ts)）与 `CompositeActionRegistry`（[composite-registry.ts](../../apps/brain/src/tools/composite-registry.ts)）之下，并补齐 3D 具身感知协议：

- 在 `packages/protocol/src/avatar.ts` 新增 `ToolActivityStateSchema`：
  - `toolName: string`（如 `'env.get_weather_time'`、`'github.inspect_ci'`、未来的 `'web.search'`）
  - `category: 'weather' | 'search' | 'github' | 'email' | 'notes' | 'media' | 'custom'`
  - `label: string`（人话短标签，如 `"正在查上海天气"`、`"正在检索资料"`）
  - `status: 'running' | 'completed' | 'failed'`
  - `startedAt: string`（ISO datetime）
- `RoomAmbientStateSchema` 可选携带 `activeTool?: ToolActivityState | null`（随 `SessionSnapshot` 与 `ambient.updated` 广播）。
- **具身联动效果**：每当 Brain 执行任意 `ActionPlugin`，复古显示器 Canvas 实时切出对应工具状态与脉动指示；若 Neeko 处于闲置作息且未在舞台表演/接听来电，会自然朝工位望一眼或踱步回桌前看屏幕。后续仓库每接入一个新工具（如 `web.search`），无需修改 3D 协议即可立刻在阁楼中“看得见”。

### 2.3 赛博奶油阁楼混合建造架构 & 未来影院/舞台灵魂接口

1. **空间建造（混合架构 Q2-C）**：
   - **核心功能骨架（程序化精装几何 + 动态 Canvas 纹理）**：奶油哑光墙面与暖木地板、软萌抱枕沙发、双屏复古工位（主屏实时映出 `RoomAmbientState` + `ToolActivityState`，副屏预留 Phase 6 Desktop Peek）、可开关暖光台灯、微霓虹可调色灯带、涂鸦情绪白板（只读 Canvas：展示当日日期、当前情绪标签、待审批提示）、高挑落地窗 + `InstancedMesh` 1-DC 窗外天气粒子、地面柔和假接触阴影（**严禁动态 ShadowMap**）。
   - **可插拔 `.glb` 装饰槽位**：读取 `apps/client/public/props/` 下的可选轻量化 `.glb` 摆件并受统一 `<= 12MB / DC <= 90` 预算门禁约束。
2. **面向未来「一起看电影 Watch Party」的原生接口**：
   - 沙发正对面的阁楼墙面内置一块**动态媒体投影屏（`ProjectionWall`）**。
   - 材质层原生抽象 `MediaTextureSlot`（当前阶段绑定轻量动态 `CanvasTexture` 模拟赛博片源预览；未来可直接挂入 `VideoTexture` / WebRTC 媒体流）。
   - **Screen Bounce Light（屏幕反光氛围光）**：从投影屏提取主色调（降采样/Canvas 平均色，零 GPU Readback 卡顿），实时驱动一盏低开销 `PointLight` + 墙面柔光晕，让电影光影同步照亮沙发上的 Neeko 与房间（`Eco` 画质档自动关闭此光源）。
3. **面向未来「跳舞 / 才艺表演」的原生接口**：
   - 房间中央预留无遮挡的 **`stage` 舞台区**。
   - Layer 1 定义 `StageActivity` 独占状态轨，预留外部时间轴对齐字段 **`audioTimeSec?: number`** 与节拍脉冲字段 **`beatPulse: number`（`0..1`）**；`beatPulse` 直接调制阁楼微霓虹灯带亮度与 Rim Light 脉动。
   - 在 `5B-3` 顺手提供轻量彩蛋入口：点击舞台触发或直接拖入任意 `.vrma` 舞蹈文件，Neeko 走到舞台中央、灯带切入派对律动，播放完优雅收势归位。

#### 2.3.1 Visual Craft 高级动漫视觉 6 条硬约束（主要落入 `T3` 与 `T5` 验收标准）

1. **赛博奶油色板与禁纯黑阴影**：暖奶油主光（`#FFF5E8`）+ 淡薰衣草紫阴影基调（`#3A2E5C`，严禁使用死黑 `#000000` 阴影）+ `NeutralToneMapping` 保留二次元清透发色不发灰。
2. **三点动漫布光 + 边缘光（Rim Light）**：暖主光（台灯/窗光）+ 柔粉/浅紫补光（提亮面部暗部）+ 侧后强轮廓 Rim Light，勾勒发丝与肩颈通透发光边。
3. **零动态 ShadowMap 的假接触阴影**：角色脚底增加实时跟随柔和径向 Blob Shadow，桌腿/沙发/柜底增加柔和烘培感 AO 贴片阴影，彻底杜绝“角色/家具浮空塑料感”。
4. **克制的高阈值局部微光（Selective Bloom）**：`Standard` / `Ultra` 档开启轻量高阈值（`threshold > 0.95`）微光，仅作用于台灯灯芯、微霓虹灯带、屏幕与窗外光点，严禁导致角色面部/皮肤泛白糊掉（`Eco` 档自动关闭）。
5. **启动期程序化微质感 Canvas 纹理**：杜绝纯色塑料块，启动时一次性生成 `256–512px` 哑光奶油微颗粒壁纸、低饱和暖木地板、柔毛地毯渐变、带微弱扫描线与动态表情的复古主机屏（运行期 0 额外计算）。
6. **影视人像长焦焦段 + 90% 留白极简 UI**：`Desk` / `Follow` / 特写机位统一使用 `FOV 28°–34°` 人像焦段（仅 `Wide` 全景用 `44°–48°`），避免广角大头畸变；常态界面 90% 空间留给角色与阁楼，控件极简半透绝不遮脸。

### 2.4 双轨动画系统（`.vrma` + Layer 1 程序化骨架兜底）

- **标准 `.vrma` 管线**：在 `apps/client` 引入 `@pixiv/three-vrm-animation`（`VRMAnimationLoaderPlugin` + `createVRMAnimationClip`），从 `apps/client/public/animations/manifest.json` 异步加载标准 `.vrma`（校验二进制魔数 `0x46546c67`，拒绝 Vite SPA HTML 回退误判）。
- **标准动作槽位清单**：
  - `idle.vrma`（自然呼吸微晃站姿）
  - `walk.vrma`（轻快步行循环）
  - `sit_idle.vrma`（沙发/椅面坐姿 + 轻晃腿）
  - `wave.vrma`（招手打招呼）
  - `stretch.vrma`（伸懒腰）
  - `hands_on_hips.vrma`（叉腰/生气警告）
  - 扩展舞台槽：`dance_*.vrma`（支持日后直接放入 Pixiv `VRMA_MotionPack` 或 BOOTH 舞蹈资产自动识别）。
- **Layer 1 程序化骨架兜底（强制要求）**：
  - 上述全部 6 个基础动作槽位（站、走、坐姿晃腿、招手、伸懒腰、叉腰）在 `apps/client/src/engine/gesture-engine.ts` / `locomotion-engine.ts` 必须同时具备纯 TS Normalized Bone 程序化实现，支持严格关节角度限位、零穿模与 100% Node 环境 `vitest` 单测。
  - 当某槽位未放入 `.vrma` 文件（或加载失败）时，**零报错、无缝回退程序化骨架轨**；一旦放入真实 `.vrma`，同一状态槽自动平滑升级为 `.vrma` 驱动。
- **跨轨叠加与防炸发**：无论当前由 `.vrma` 还是程序化骨架驱动，Additive 层（眨眼、呼吸、眼先于头视线、口型）持续叠加上去；每次模型加载或跨区瞬移落位时立即执行 `humanoid.update()` + `Box3.min.y` 贴地 + `springBoneManager.reset()`。

### 2.5 空间导航、自主作息与活动优先级抢占栈

- **无头 Waypoint 导航（`apps/client/src/engine/locomotion-engine.ts`）**：
  - 读取 `RoomBlueprint` 节点与边，使用确定性最短路径（BFS / Dijkstra）逐段移动；包含平滑角速度转向、起步加速/到点减速与到达阈值判定，严禁直接直线穿越家具障碍矩形。
  - 到达 `sofa` 或 `desk` 锚点并进入 `sitting` 态时，将 `hips` 对齐蓝图定义的精确 `seatHeightY` 与 `facingYawRad`，保证臀部贴合坐垫、脚尖不穿地。
- **活动优先级抢占栈（`ActivityPriorityStack`）**：
  1. `autonomous_routine`（最低）：自主生活作息（在工位查仓库、沙发晃腿、窗边看雨、伸懒腰）；
  2. `prop_reaction` / `camera_reflex`（中）：家具交互反应（跑回桌边开灯/瘫坐沙发）与镜头感知动作；
  3. `stage_activity`（最高，独占）：`perform_dance`（`.vrma` 舞台彩蛋）、以及为未来预留的 `watch_party`、`voice_call`、`ActiveCallInvite` 来电态。
- **跨访问连续性（Spawn Resolver）**：进屋首帧按 `(beijingHour, weatherKind, offlineDurationSec, moodState)` 决定初始区位与姿态：
  - `offlineDurationSec >= 48 * 3600` → 站在玄关/中央迎向镜头（配合 `long_time_no_see`）；
  - 雨/雪天且非深夜 → 优先在 `window` 窗台看景；
  - 深夜 `23:00–05:00` → 优先在 `desk` 工位或 `sofa` 陪伴；
  - 其余时间按确定性加权分布落位于 `desk` / `sofa` / `stage`。

### 2.6 5 机位导演系统与 5 种镜头感知本能（0 Token 确定性阈值）

#### 5 机位平滑导演（`CameraDirector`）
- `Auto`：根据 Neeko 当前区位与活动自动选择最佳机位（内置 **`12s` 最小驻留锁定**，防止她一转身相机就乱甩）；
- `Wide`：赛博奶油阁楼广角全景（展示 4 区全貌与窗外天光）；
- `Desk`：工位桌边陪伴构图（兼顾 Neeko 半身与双屏复古显示器）；
- `Follow`：温柔跟随特写（平滑追踪 Neeko 移动中的真实头骨坐标）；
- `Free Orbit`：360° 自由环绕偷看（通过 Three.js `OrbitControls`，切回任意固定机位时由二阶弹簧阻尼丝滑归位）。
- 所有非自由机位均沿用并适配 `camera.setViewOffset` 竖屏构图保护，确保 `390×844` 打开底部毛玻璃抽屉时主体和头部稳稳抬升至上半屏且无透视仰俯畸变。

#### 5 种镜头感知本能（Layer 1 确定性规则，0 Token）

| 触发条件（精确阈值） | 即时前端本能反应（眼先于头 + 表情 + 傲娇气泡） | 同类冷却 |
| :--- | :--- | :---: |
| **1. 怼脸 (`closeup_intrude`)**：相机距头骨 `< 0.78m` 持续 `>= 1.5s` | 瞳孔锁定镜头 → 脸红后仰躲闪视线（`avoid` 阻力）+ 嘴硬吐槽 | `25s` |
| **2. 绕后 (`behind_peek`)**：`Free Orbit` 落入角色正背后 `±50°` 扇区持续 `>= 1.8s` | 察觉动静 → 先眼神侧瞄 → 回头斜眼盯镜头 | `30s` |
| **3. 俯视 (`topdown_stare`)**：相机俯角 `> 52°` 持续 `>= 2.0s` | 疑惑抬头望向天花板“找摄像头” | `35s` |
| **4. 狂切 (`rapid_switch`)**：`5s` 滑动窗口内切机位 `>= 4` 次 | 晕镜头捂头抗议（`dizzy/flustered` 微动作） | `45s` |
| **5. 久盯 (`long_stare`)**：正脸视野下无触控/语音/切镜操作静止注视 `>= 8.0s` | 歪头挑眉反盯回来 | `40s` |

- **全局防鬼畜冷却**：任意两种镜头感知本能之间强制 **`6s` 全局冷却**。
- **高优活动保护**：处于 `StageActivity`（舞台跳舞彩蛋）或 `ActiveCallInvite` 来电态时，镜头感知降级为“仅瞳孔微瞥”，绝不打断表演或通话。

### 2.7 5 个可操控家具、iPhone 触控防误触与 60s 递进脾气

- **iPhone 防误触硬规范**：
  - 扩展 `TouchGestureTracker`（[touch-gesture.ts](../../apps/client/src/engine/touch-gesture.ts)）：所有 3D 角色轻拍（`head`/`body`）与 5 个房间道具点击，**必须**通过单指 confirmed tap 判定（`pointerdown` 到 `pointerup` 全程最大位移 `< 10px` 且时长 `< 300ms`，同时排除双指缩放/多点触控）。
  - **严禁**直接使用 R3F mesh `onClick`（否则用户在 `Free Orbit` 或 Companion 模式拖拽旋转/视差松手时必定误触台灯或显示器）。
  - 5 个道具交互碰撞体全部使用零 Draw Call 隐形代理网格（`<meshBasicMaterial visible={false} />` 且保持 `mesh.visible = true`），严禁对高模或装饰网格做射线检测。

- **5 个首期交互道具 + 1 个只读白板**：
  1. **暖光台灯 (`desk_lamp`)**：切换开关，触发 **60s 短时递进状态机**：
     - Level 1（第 1 次关灯）：原地惊讶回头 + 嘴硬吐槽；
     - Level 2（60s 内第 2 次关灯）：叉腰警告，并由无头导航驱动亲自走回桌边重新把灯按亮；
     - Level 3（60s 内第 3 次关灯）：直接摆烂走去沙发瘫躺 20s 装死不理人，随后恢复自主作息。
  2. **主复古显示器 (`retro_monitor`)**：屏幕 Canvas 实时显示 `RoomAmbientState`（CI 告警/审批/Dreaming）与 `ToolActivityState`；点击弹出半高毛玻璃「桌面简报抽屉」，在线请求 `GET /api/room/desk-brief` 展示真实日记与笔记摘要，离线展示本地示例卡片。
  3. **阁楼微霓虹灯带开关 (`neon_switch`)**：点击循环切换 4 套灯光主题（奶油日常 / 樱粉微醺 / 冰蓝专注 / 派对律动），并持久化至 `localStorage`。
  4. **落地窗台 (`window_sill`)**：点击在“跟随真实天气”与试玩天气（晴 / 雨 / 雪 / 星空）之间切换；切到雨雪且处于空闲态时触发她走到窗边看景。
  5. **抱枕沙发 & 观影投影墙 (`sofa_cushion` / `projection_wall`)**：点击沙发招呼她过来坐下晃腿；点击投影墙切换「未来观影 `Screen Bounce Light` 预览模式」（内置动态 Canvas 模拟片源主色调，实时反光照亮墙面与角色）。
  - **只读涂鸦白板 (`mood_whiteboard`)**：动态 Canvas 展示当前日期、Neeko 今日情绪标签与待审批计数（首期只读）。

### 2.8 记忆闭环（`room_interaction`、`silent_remember`、Dreaming 消费）与 10x 预算

1. **安全与协议扩展**：
   - [always-on.ts](../../packages/protocol/src/always-on.ts)：`InboxEventSourceSchema` 新增 `'room_interaction'`。
   - [security.ts](../../apps/brain/src/security.ts) & [gateway-server.ts](../../apps/gateway/src/gateway-server.ts)：`'room_interaction'` 仅允许通过已鉴权主人 WS 上行消息 `room.interaction` 投递并强制标记 `trustLevel: 'trusted'`；公网 `/api/webhooks/:source` 严格拒绝。
   - [realtime.ts](../../packages/protocol/src/realtime.ts)：`ClientToServerMessageSchema` 新增 `type: 'room.interaction'`，携带 `clientEventId`、`interactionKind`（`'camera_reflex' | 'prop_toggle' | 'poke' | 'stage_easter_egg' | 'visit_reunion'`）、`zone`、`escalationLevel`、`deliveryMode`（`'silent_remember' | 'reply_in_room'`）及人类可读 `summary`。
2. **前端 3 分钟冷却聚合 & 空闲静默**：
   - 客户端 `RoomInteractionAggregator` 在 **3 分钟滑动窗口** 内合并同类高频操作（如多次开关灯/切机位只吐 1 条聚合摘要，记录次数与最高 `escalationLevel`）。
   - 若用户连续 **5 分钟无任何指针/按键/语音操作**，前端彻底静默停止任何上行心跳或事件，确保 InstaBox 30 分钟空闲自动休眠不受任何影响。
3. **双投递模式（增强真人感）**：
   - **默认 `deliveryMode: 'silent_remember'`**：Brain 收到后仅在事务中按事件类型微调持久化 `MoodVector`（`mood_state.json`），并将结构化摘要与可读 `summary` 作为 `status='completed'` 记录归档至 SQLite `inbox_events`；**严禁即时推送飞书/Telegram IM，也不强制立刻调用 LLM 回复**。
   - **偶发 `deliveryMode: 'reply_in_room'`**：仅当命中强情绪峰值（如台灯递进 Level 3 或 48h 久别重逢）且距上次云端房间吐槽 **`>= 10 分钟`** 时，调用 Persona Brain 结合近期记忆回传 1 句房间限定吐槽（`outbox.message` 标明 `metadata.roomOnly = true`，ChannelHub 仅推 WS 房间气泡与口型，不打扰 IM）。
4. **Dreaming 闭环消费强制要求**：
   - [brain-core.ts](../../apps/brain/src/brain-core.ts)（`listCompletedNonDreamingEvents`）已将已完成事件喂给 [runNightlyDreaming](../../packages/memory/src/dreaming.ts#L108)；须确保 `room_interaction` 摘要携带清晰中文上下文，且 `StubReasoningProvider` 与真实推理 Prompt 均能提炼当晚房间互动进 `diary/YYYY-MM-DD.md` 并在高频重复互动（如连关台灯）时沉淀进 `user_notes/`（如 `room-habits`）。
5. **10x 日 Token 预算上调**：
   - 将全仓默认 `DEFAULT_DAILY_TOKEN_BUDGET` 从 `200_000` 统一上调 10 倍至 **`2_000_000`**（涉及 [brain-core.ts](../../apps/brain/src/brain-core.ts)、[main.ts](../../apps/brain/src/main.ts)、[.env.example](../../.env.example)、[deploy-instabox.ts](../../scripts/deploy-instabox.ts)）。

### 2.9 真实天气缓存与只读桌面简报接口

- **45 分钟天气缓存（`RoomWeatherState`）**：
  - 在 `packages/protocol/src/room.ts` 定义 `RoomWeatherStateSchema`（`city`, `condition: 'clear' | 'cloudy' | 'rain' | 'snow' | 'storm'`, `temperatureC`, `weatherCode`, `updatedAt`）。
  - Brain 侧复用现有 `WebWeatherActionPlugin`（`env.get_weather_time`），内置 **45 分钟内存/SQLite 缓存**（首连按需或随巡检懒刷新，绝不频繁刷 Open-Meteo），随 `SessionSnapshot` 与增量 `weather.updated` 推送至客户端。
  - 客户端本地始终按 `Asia/Shanghai` 北京时间计算日出/日正/夕阳/深夜天光，并叠加 `RoomWeatherState`（或离线手动天气预览）与 `MoodVector` 氛围。
- **只读桌面简报路由**：
  - 新增单主人鉴权路由 `GET /api/room/desk-brief`（Gateway 鉴权后透传 Brain `GET /internal/desk-brief`）。
  - 返回严格截断的只读 JSON（最新 3 篇 `diary/YYYY-MM-DD.md` 标题与正文摘录、最新 5 条 `user_notes` 索引标签、待审批数量、`ambientState`、`weatherState`），绝不泄露任何内部路径、Token 或未脱敏凭证。

### 2.10 资产目录、Gateway `ETag/304` 强缓存、异步淡入与 `deploy:cloud` 兼容

1. **标准资产目录规范**：
   - `apps/client/public/models/neeko.vrm`：本地自选现成 VRM 1.0/0.x 形象（`.gitignore` 忽略 `.vrm` / `.glb` 大二进制，避免污染 Git 历史；缺省时无缝使用风格化占位角色）。
   - `apps/client/public/animations/manifest.json` + `*.vrma`：随仓库管理轻量化开源基础动作清单与 `.vrma` 槽位（任意缺失自动回退 Layer 1 程序化骨架）。
   - `apps/client/public/props/*.glb`：可选装饰摆件槽位目录（`.gitignore` 忽略大二进制，缺省跳过）。
2. **Gateway 静态缓存策略（[static-assets.ts](../../apps/gateway/src/static-assets.ts)）**：
   - 补齐 `.vrma: 'model/gltf-binary'` MIME 类型。
   - **优先 `ETag` + `304 Not Modified`**：基于 `(stat.size, stat.mtimeMs)` 计算稳定 `ETag` 并对比请求头 `If-None-Match`；命中则**零磁盘读取**直接返回 `304`。
   - **分层 `Cache-Control`**：
     - `.html`：`no-cache`；
     - Vite 带指纹构建产物（`/assets/*`）：`public, max-age=31536000, immutable`；
     - 非哈希 3D 二进制资产（`.vrm` / `.vrma` / `.glb`）：**`public, max-age=300, stale-while-revalidate=604800` + `ETag`**——确保 iPhone 每次进屋无需重复下载几 MB 模型，同时原地替换 `neeko.vrm` 后 ETag 变化可在后台自动热更新，不会永久锁死旧皮肤。
3. **客户端渐进加载**：
   - 页面打开 **< 300ms** 优先渲染亮灯的赛博奶油阁楼与天空窗光；后台并发拉取 `.vrm` 与 `.vrma` 资源，完成解析与 `springBoneManager.reset()` 后执行 **`0.45s` 平滑淡入**。
4. **`deploy:cloud` 资产兼容性（[deploy-instabox.ts](../../scripts/deploy-instabox.ts)）**：
   - Vite 生产构建会自动将存在的 `apps/client/public/models/*.vrm`、`animations/*.vrma`、`props/*.glb` 拷贝进 `apps/client/dist/`。
   - `shouldIncludeInAllInOneBundle` 与 `collectBundleFiles`（遍历文件系统而非仅依赖 `git ls-files`）**必须完整保留** `apps/client/dist/` 下的全部 `.vrm` / `.vrma` / `.glb` 文件（不误裁剪）；当本地尚未放置 `neeko.vrm` 时，`pnpm deploy:cloud` 不得报错中断，正常完成构建部署并在运行时自动降级为内置占位角色。

---

## 3. Quality Tiers, Performance Budgets & Definition of Done（画质档位与验收红线）

### 3.1 三档画质开关（`localStorage` 持久化，默认 `Standard`）

| 档位 | `dpr` 上限 | 天气粒子（`InstancedMesh`） | 屏幕反光氛围光（`Screen Bounce Light`） | 帧率预算 |
| :--- | :---: | :--- | :--- | :--- |
| **`Eco`** | `<= 1.25` | 关闭 | 关闭（Selective Bloom 同步关闭） | 最高 30fps（后台 0fps） |
| **`Standard`（默认）** | `<= 1.75` | 启用轻量粒子（1 Draw Call） | 开启（低开销 PointLight + `threshold > 0.95` 局部微光） | 活跃 60fps / 静置 6s 降 30fps / 后台 0fps |
| **`Ultra`** | `<= 2.0` | 全密度粒子 | 开启 + 高清 Canvas 屏/白板 + `threshold > 0.95` 微光增强 | 活跃 60fps / 静置 30fps / 后台 0fps |

### 3.2 合并回 `main` 的硬性验收门禁（Definition of Done）

1. **自动化质量门禁全绿**：`pnpm typecheck` 与 `pnpm test` 零错误通过，覆盖：
   - Layer 1 无头测试：Waypoint 寻路避障、`ActivityPriorityStack` 抢占、6 种基础程序化骨架动作限位、眼先于头延迟、`Auto/Wide/Desk/Follow/FreeOrbit` 机位计算、5 种镜头感知阈值与 6s 全局冷却、Tap `<10px && <300ms` 防误触判定、台灯 60s 3 段递进、`RoomInteractionAggregator` 3 分钟聚合与 5 分钟空闲静默；
   - 端到端集成测试（端口 `0` 真实 HTTP/WS + 内存 SQLite + 临时目录 `FileMemoryStore`）：
     - **记忆闭环 E2E**：WS 发送 `room.interaction` → Brain `silent_remember`（断言不发 IM 外推、不额外烧即时 LLM）→ 触发 `runNightlyDreaming` → 验证 `diary/YYYY-MM-DD.md` 与 `user_notes` 实际消费并落盘 → `GET /api/room/desk-brief` 真实读出该日记摘要；
     - **Gateway 静态资源缓存测试**：`.vrm` / `.vrma` 返回 `model/gltf-binary`、`ETag` 与 `stale-while-revalidate` 策略，带匹配 `If-None-Match` 返回 `304`；
     - **`deploy:cloud` 资产兼容测试**：`shouldIncludeInAllInOneBundle` / `collectBundleFiles` 在有/无 `neeko.vrm` 两种情况下均正确打包 `dist/` 下 `.vrm/.vrma/.glb` 且无误删；
     - **10x 预算校验**：默认日预算为 `2_000_000`。
2. **iPhone Safari 性能与 Visual Craft 视觉红线**：
   - 总外部 3D 资源建议上限 `<= 12MB`；
   - `Standard` 档实时渲染 **`DC <= 90`、`TRI <= 65k`**、零动态 `ShadowMap`、热路径零 React `setState`、零每帧堆内存分配；
   - 严格落实 2.3.1 的 6 条 Visual Craft 硬约束：`NeutralToneMapping`、暖奶油 `#FFF5E8` + 淡薰衣草 `#3A2E5C` 非黑阴影、三点动漫布光 + Rim Light、脚底跟随 Blob Shadow + 家具底部 AO 贴片、高阈值（`threshold > 0.95`）克制局部 Bloom 不糊脸、一次性 `256–512px` 程序化微质感 Canvas 纹理、以及 `FOV 28°–34°` 人像长焦焦段（`Wide` 用 `44°–48°`）+ 90% 留白极简 UI。
3. **真实浏览器双视口视觉验收（`390×844` iPhone 竖屏 + 桌面宽屏）**：
   - 阁楼优先亮灯渲染 + 角色淡入无闪烁、抽屉展开后主体稳居上半屏无裁切；
   - Neeko 在 4 区之间走动转向与沙发/工位坐姿贴合不穿模；
   - 拖拽视角不误触台灯，轻点台灯触发 3 段递进、点显示器弹出真实日记、缺 `.vrma` 兜底自然、拖入 `.vrma` 成功在中央舞台切霓虹律动表演。

---

## 4. Vertical Slice Ticket Breakdown & Dependency Topology（垂直切片清单与依赖拓扑）

Step 5B 拆分为 **3 个里程碑、共 8 张独立可测可合并的垂直切片 Ticket（`T1`–`T8`）**；每张 Ticket 均包含清晰测试接缝，并按红→绿 TDD 顺序推进：

```mermaid
flowchart LR
  T1["T1 (5B-1a): 协议契约 / RoomBlueprint / ToolActivity / 10x 预算"]
  T2["T2 (5B-1b): VRMA 双轨动作管线 + 程序化骨架兜底 + 异步淡入"]
  T3["T3 (5B-1c): 赛博奶油阁楼 + 天光天气缓存 + 三档画质 + ETag/部署"]
  T4["T4 (5B-2a): Waypoint 导航 + 自主作息 + 优先级栈 + 跨访问连续性"]
  T5["T5 (5B-2b): 眼先于头注意力仲裁 + 5 机位平滑导演"]
  T6["T6 (5B-3a): 5 种镜头感知本能 + 全局冷却 + 0-Token 傲娇气泡"]
  T7["T7 (5B-3b): 5 家具防误触操控 + 60s 递进脾气 + 投影反光 & 舞台彩蛋"]
  T8["T8 (5B-3c): 桌面日记简报 + silent_remember + Dreaming 端到端闭环"]

  T1 --> T2
  T1 --> T3
  T2 --> T4
  T3 --> T4
  T4 --> T5
  T5 --> T6
  T5 --> T7
  T1 --> T8
  T7 --> T8
```

### Milestone `5B-1`：视觉阁楼、双轨躯体与公网资产缓存

| Ticket | 标题与核心交付 | 主要改动范围 | 核心验收标准 |
| :--- | :--- | :--- | :--- |
| **`T1` (`5B-1a`)** | **协议基线、声明式 `RoomBlueprint`、具身 `ToolActivityState` 与 10x 预算** | `packages/protocol`, `apps/brain`, `.env.example`, `scripts/deploy-instabox.ts` | 新增 `room.ts`（`RoomBlueprintSchema` / `RoomWeatherStateSchema` / `CameraDirectorMode` / `RoomQualityTier`）；`avatar.ts` 新增 `ToolActivityStateSchema`；`always-on.ts` & `realtime.ts` 新增 `room_interaction`（强制 `trusted`、Webhook 403 拒绝）与 `weather.updated`；默认 `DAILY_TOKEN_BUDGET` 上调至 `2_000_000` 并通过全套 Schema/安全单测。 |
| **`T2` (`5B-1b`)** | **`.vrma` 双轨动作系统、Layer 1 程序化骨架兜底与角色异步淡入** | `apps/client` | 安装 `@pixiv/three-vrm-animation`；实现 `public/animations/manifest.json` + GLB 魔数加载器；Layer 1 实现 6 个基础状态纯 TS 骨架动画（含坐姿晃腿）与 `0.25–0.45s` Cross-fade；缺失 `.vrma` 零报错自动回退，放入真实 `.vrma` 无缝覆盖；支持角色后台加载与 `0.45s` 淡入 + `SpringBone` 重置。 |
| **`T3` (`5B-1c`)** | **赛博奶油阁楼 4 区场景、Visual Craft 六大视觉约束、天光/天气缓存、三档画质、`ETag/304` 与 `deploy:cloud` 兼容** | `apps/client`, `apps/gateway`, `apps/brain`, `scripts/deploy-instabox.ts`, `.gitignore` | 实现 `CyberCreamLoft.tsx`（4 区 + 零 ShadowMap + 脚底跟随 Blob Shadow & 家具底部 AO 贴片 + 1-DC 天气粒子 + 情绪白板 + 投影墙动态材质槽）；严格落实 Visual Craft 6 条硬约束（`NeutralToneMapping`、`#FFF5E8` 暖奶油 + `#3A2E5C` 淡紫阴影、三点布光 + Rim Light、`Standard/Ultra` `threshold > 0.95` 局部 Bloom 不糊脸、`256–512px` 一次性微质感 Canvas 纹理、`FOV 30°–32°` 人像默认与 `45°` 广角全景、90% 留白极简 UI）；Brain 45 分钟缓存 `env.get_weather_time` 下发 `RoomWeatherState` 并同步当前工具至 `ambientState.activeTool`；落地 `Eco/Standard/Ultra` 三档开关；Gateway `static-assets.ts` 支持 `.vrma` MIME、`ETag/304` 与分层缓存；验证 `deploy-instabox` 有/无 `neeko.vrm` 均可携带资产正常打包。 |

### Milestone `5B-2`：活体自主作息、眼先于头与多机位导演

| Ticket | 标题与核心交付 | 主要改动范围 | 核心验收标准 |
| :--- | :--- | :--- | :--- |
| **`T4` (`5B-2a`)** | **无头 Waypoint 导航、走/站/坐状态机、活动优先级栈与跨访问连续性** | `apps/client/src/engine/`, `apps/client/src/scene/` | 实现 `locomotion-engine.ts`（蓝图图搜索、转向减速、零障碍穿模、`seatHeightY` 精确坐姿贴合）、`activity-director.ts`（`autonomous_routine` < `prop_reaction/camera_reflex` < `stage_activity`）及跨访问初始落位算法；`ToolActivityState` 变更时联动工位屏幕与 Neeko 关注反应。 |
| **`T5` (`5B-2b`)** | **“眼先于头”注意力仲裁器与 5 机位长焦平滑导演系统** | `apps/client/src/engine/`, `apps/client/src/scene/`, `apps/client/src/components/` | 升级 `gaze-engine.ts` 实现 `80ms → 200ms → 400ms` 眼/头/躯干延迟链；扩展 `camera-framing.ts` & `CameraRig.tsx` 支持 `Auto`（12s 最小驻留）/`Wide`/`Desk`/`Follow`/`Free Orbit` 5 机位二阶弹簧切换（`Desk`/`Follow`/特写严格 `FOV 28°–34°`，`Wide` 用 `44°–48°`）与 `390×844` `setViewOffset` 构图保护，自由视角切回无跳变。 |

### Milestone `5B-3`：打破第四面墙、家具操控与云端记忆闭环

| Ticket | 标题与核心交付 | 主要改动范围 | 核心验收标准 |
| :--- | :--- | :--- | :--- |
| **`T6` (`5B-3a`)** | **5 种镜头感知本能引擎、全局防鬼畜冷却与 0-Token 傲娇气泡** | `apps/client/src/engine/`, `apps/client/src/components/` | 实现 `camera-awareness.ts` 精确识别怼脸(`<0.78m, 1.5s`)、绕后(`±50°, 1.8s`)、俯视(`>52°, 2.0s`)、狂切(`5s >= 4次`)、久盯(`>=8.0s`)；严格执行各自冷却与 `6s` 全局冷却、以及 `StageActivity`/`ActiveCallInvite` 期间仅眼动不打断保护；驱动前端 0-Token 表情、动作与气泡吐槽。 |
| **`T7` (`5B-3b`)** | **5 家具防误触操控、60s 递进脾气、投影反光预览与 `.vrma` 舞台彩蛋** | `apps/client` | `TouchGestureTracker` 统一收口头像轻拍与 5 道具点击（`位移 < 10px && 时长 < 300ms`），拖拽视角零误触；全部道具使用零 DC 隐形代理；落地台灯 3 段 60s 递进（含走回开灯/瘫沙发装死）、霓虹 4 主题、窗台天气试玩、沙发邀请与投影墙 `Screen Bounce Light` 预览；提供中央舞台 `.vrma` 舞蹈试演彩蛋（含 `audioTimeSec` & `beatPulse` 灯带律动接口）。 |
| **`T8` (`5B-3c`)** | **桌面只读日记简报、`room_interaction` 聚合、`silent_remember` 与 Dreaming 端到端闭环** | `apps/client`, `apps/gateway`, `apps/brain`, `packages/memory` | 实现 Gateway `GET /api/room/desk-brief` + Brain `GET /internal/desk-brief` 与显示器半高日记弹窗；客户端 `RoomInteractionAggregator`（3 分钟聚合 + 5 分钟空闲静默）；Brain 实现 `silent_remember`（静默更新 `mood_state` + 归档可读 `summary`，零 IM 轰炸）与 `>=10m` 冷却房间限定吐槽；补齐端到端集成测试验证“房间互动 → `silent_remember` → `runNightlyDreaming` 写入 `diary/YYYY-MM-DD.md` & `user_notes` → 桌面简报可读”，并完成双视口实机截图与 `DC <= 90 / TRI <= 65k` 验收。 |

---

## 5. Explicit Non-Goals（本阶段明确不做，严格防蔓延）

1. **实时音视频流与 Barge-in 对话**（`RealtimeSessionProvider` 双向音频、摄像头抽帧）留待 Step 5A，不与 Step 5B 混写。
2. **真实电影点播 / 音频 FFT 踩点引擎**（Step 5B 仅落地投影墙 `MediaTextureSlot`、`Screen Bounce Light` 与舞台 `audioTimeSec`/`beatPulse` 接口，具体媒体同步与实时陪看吐槽在后续扩展实现）。
3. **白板自由手写画板**与 **Neeko 自主向仓库发 PR 改写 `RoomBlueprint`**（留待 Phase 6 自我演化阶段，5B 先落好声明式蓝图地基）。
