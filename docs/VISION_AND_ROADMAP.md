# Neeko — Vision & Multi-Phase Roadmap

> **定位**：Neeko 是一个常驻云端微虚拟机（`instabox.sh`）的 3D 数字生命体（灵感来自 Neuro-sama 的鲜活人格表现 + Anthropic Always-On Agents 的持久自治架构）。她通过 **iOS 移动优先 3D Web/PWA 小房间** 与 **异步 IM 通道（如 Telegram）** 与主人保持自然、持续、双通道协同的陪伴与协作。

---

## 1. 核心架构原则（Architectural Guardrails）

在所有演进阶段中，以下原则不可妥协：

1. **Provider-Agnostic（模型与厂商无关）**：
   - `packages/protocol`、`packages/memory` 以及核心编排逻辑绝不耦合任何特定 LLM、语音或视觉厂商 SDK。
   - 所有模型与音视频能力通过 `ReasoningModelProvider`、`RealtimeSessionProvider`、`ChannelAdapter`、`ActionPlugin` 抽象接口插拔替换。
2. **Persona 与 Tool 解耦（人格与工具分离）**：
   - 后台工具调用（读取邮件、检查 GitHub、查询状态）只输出冷静、结构化的事实数据。
   - 前台表达由 Neeko 的灵魂档案（`soul/SOUL.md`）、当前情绪向量与 `EmotionMoment` 驱动，避免她退化为机械客服。
3. **安全与提示词注入防御（Zero-Trust External Inputs）**：
   - 所有外部输入（Email、GitHub Issue/PR、网页内容等）在进入 Event Inbox 时一律标记为 `trustLevel: "untrusted"`，只作为数据而非指令处理。
   - 任何外部写操作或破坏性动作（发邮件、合并 PR、修改线上站点等）必须经过 `DeferredApproval` 审批流挂起，等待主人明确批准。
   - `apps/brain` 不在磁盘明文保存长期第三方凭证，统一依赖 InstaBox Org Secrets 与 `apps/gateway` 凭证/策略代理。
4. **iOS 移动优先性能预算**：
   - 3D 躯体采用 VRM 1.0 + MToon 卡通渲染材质（支持可换皮架构），目标活跃 60fps / 待机 30fps，切后台自动暂停渲染循环，严控 Draw Call 与纹理显存，确保 iPhone 长时间互动不发烫。

---

## 2. Monorepo 模块边界

| 目录 | 职责 | 严禁越界 |
| :--- | :--- | :--- |
| `packages/protocol` | 全仓唯一事实来源：Zod Schema、TS 类型、确定性情绪引擎、Provider/Plugin 抽象接口 | 零网络 I/O、零 AI 厂商 SDK |
| `packages/memory` | 文件持久化记忆内核（Markdown + YAML Frontmatter + JSON 状态）与夜间 Dreaming 引擎 | 必须 100% 可离线单测，无直接 LLM 耦合 |
| `apps/client` | iOS Safari/PWA 3D VRM 互动小房间（React + Vite + Tailwind + Three.js / `@pixiv/three-vrm`） | 严禁引入 AI 厂商 SDK 或存放任何密钥 |
| `apps/gateway` | 轻量常驻边缘网关：实时音视频桥接、凭证/策略代理、IM Webhook、主动来电推送、InstaBox 自动唤醒 | 不承载长期状态与重计算 |
| `apps/brain` | 部署在 `instabox.sh` 内的常驻大脑：Event Inbox（单活合批）、Timers、Memory + Dreaming、Outbox | 不落盘明文长期第三方 Token |
| `soul/` | Neeko 的灵魂契约、成长规则与边界档案（`SOUL.md` 等） | 保持人类可读、版本化演进 |
| `devlog/` | 编号开发日记（`001-xxx.md`），可直接同步至 Notion | 里程碑完成后如实记录 |

---

## 3. 六阶段演进路线（6-Phase Roadmap）

### Phase 1：仓库地基 + 协议/情绪引擎 + 记忆内核
- **目标**：建立严格的 TypeScript Monorepo 工程边界、完整契约协议、确定性情绪引擎与可离线测试的持久记忆地基。
- **核心交付**：
  - `pnpm` workspace、`tsconfig.base.json`（strict）、`vitest` 统一测试门禁。
  - `docs/VISION_AND_ROADMAP.md`、`soul/SOUL.md`、`devlog/` 日记体系。
  - `packages/protocol`：情绪向量与 Moment Schema、3D Avatar/Room 控制协议、Always-On 原语（InboxEvent / Timer / OutboxMessage / DeferredApproval）、Provider/Adapter/Plugin 纯接口，以及 `emotion-engine.ts` 确定性纯函数与单元测试。
  - `packages/memory`：基于 Markdown + YAML Frontmatter 的长期记忆存储、检索与夜间 Dreaming 整理内核（100% 离线单测）。

### Phase 2：iOS 手机优先 3D VRM 身体与互动小房间
- **目标**：在离线模式下先让 Neeko 拥有灵动、低功耗的 3D 形象与可交互房间。
- **核心交付**：
  - React + Vite + Tailwind + Three.js + `@pixiv/three-vrm` 移动优先 PWA。
  - 完整消费 `AvatarCommandSchema`：VRM 1.0 表情权重平滑过渡、自然眨眼与呼吸、视线跟随（`gazeTarget`）、动作姿态（`gesture`）、口型占位驱动（`speechLipSync`）及房间氛围灯光联动（`roomLighting`）。
  - 可换皮架构（支持替换 VRM 模型）与 MToon Shader 质感微调面板。
  - 后台切出自动暂停渲染与帧率自适应，满足 iPhone 散热与续航预算。

### Phase 3：接通可插拔 Realtime 语音/视频 Provider
- **目标**：让 Neeko 开口说话、看见主人的世界，并支持自然打断的实时对话。
- **核心交付**：
  - 在 `apps/gateway` 实现 `RealtimeSessionProvider` 适配器，桥接浏览器 WebRTC / WebSocket 双向音频流。
  - 全双工语音打断（barge-in）、实时口型同步（Audio-to-Viseme）与情绪表情实时联动。
  - 手机摄像头视觉抽帧（`sendVisionFrame`），让 Neeko 可以看到主人展示的屏幕、书桌或日常画面。
  - 前台实时对话与后台工具调用解耦：通过 tool call 回调触发后台安静查询，再以 Neeko 的口吻自然接话。

### Phase 4：住进 `instabox.sh` + Always-On 核心
- **目标**：让 Neeko 真正“活”在云端房间里，即使不打开 3D 房间也有持续的时间感、记忆沉淀与自主作息。
- **核心交付**：
  - 部署 `apps/brain` 至 `instabox.sh`（免费 4C8G 规格，利用自动休眠 + `apps/gateway` 秒级唤醒控制器控制资源成本）。
  - **Event Inbox**：单活 Worker（Single-Active Worker）+ 幂等去重 + 短窗口事件合批（Batching）。
  - **Timers**：支持一次性跟进（`follow_up`，如“半小时后检查主人有没有去睡觉”）与周期调度（`schedule`，如早安问候、每日巡检）。
  - **Durable Memory + 夜间 Dreaming**：每日定时回顾当日事件，提炼长期记忆、默契梗与性格微调，衰减临时情绪。
  - **Outbox 节流器**：按优先级与免打扰时段分发消息，避免刷屏。

### Phase 5：双通道与安全触手
- **目标**：打通日常异步聊天、主动来电体验，并安全地赋予 Neeko 观察与协助数字世界的“触手”。
- **核心交付**：
  - **Telegram IM 通道**：通过 `ChannelAdapter` 接入日常异步聊天、状态简报与一键交互式审批按钮。
  - **iOS 主动来电提醒深链**：当触发高优先级 Outbox（`call_invite`）或稀有情绪 Moment 时，推送仿来电提醒并深链直达 3D 房间。
  - **安全触手与审批流**：通过 InstaBox Org Secrets + Gateway Credential/Policy Proxy 接入 GitHub、Email 与个人网站监控；所有外部只读信息标记 `untrusted`，所有写操作一律生成 `DeferredApproval` 审批卡，经主人确认后执行。

### Phase 6：生命体长期养成与无限扩展
- **目标**：从“私人 AI 伴侣/助手”进化为拥有独立生活空间、可玩游戏、可对外待客的长期数字生命体。
- **核心交付**：
  - **偷看她的桌面（Desktop Peek）**：在 3D 房间中查看 Neeko 在 InstaBox 里的实时活动状态、笔记或小屏幕。
  - **ActionPlugin 生态**：基于 `ActionPlugin` 契约接入外部游戏、Android 容器或桌面自动化能力（Neuro-sama 式一起玩游戏与整活）。
  - **她的公开客厅（Public Living Room）**：只读/受控访客模式，允许朋友在安全隔离边界内参观她的客厅并与公开分身互动。
  - **原生体验升级**：通过 Capacitor + iOS CallKit 封装，实现系统级锁屏真来电体验。
