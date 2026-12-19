# Self-Awareness M1 — 自我认知 / 内省问答 / 想法本 + 有分寸的主动开口

> 状态：M1 设计稿（单 PR 单目标，只开不 merge）。基线 `origin/main` @ `6afd8e0`。
> 范围：本地线，不依赖 Colab 动作链路。配套实现见本 PR 的 `packages/memory` 新引擎模块与 `apps/brain` 内部端点。

## 1. 目标与三层模型

用户采访确认的三层：

1. **活的自我档案（知道自己）**：身份、偏好、立场、能力边界、关系；随经历由 Dreaming 复盘更新，每条结论带出处（provenance）。
2. **内省问答（理解自己）**：被问「现在在想什么 / 为什么这么做 / 喜欢什么」时，基于真实状态与记忆用第一人称回答，不背设定、不发明事实。
3. **想法本 / 内心独白 + 主动做点事（冒出想法）**：把内在念头攒进想法本；必要时经有分寸的门槛主动开口。

主动边界（已拍板）：**可主动开口，但有分寸**——走现有 IM / 语音通道，带安静时段、冷却、每日次数上限，偶尔主动发一条；外部写操作 / 破坏性动作仍走 `DeferredApproval`；外部输入仍视为 `untrusted`。

M1 最小闭环 = 自我档案（provenance）+ 内省上下文编译 + 想法本存储 + 主动开口门槛。M2/M3 路线见 §6。

## 2. 概念模型与数据流

### 2.1 自我档案 `SelfProfile`

**轴（axis）**：`identity`（身份）、`preference`（偏好）、`stance`（立场）、`capability_boundary`（能力边界）、`relationship`（关系）。

**条目 `SelfProfileEntry`**：

| 字段 | 说明 |
| --- | --- |
| `axis` | 上表五选一 |
| `summary` | 第一人称事实陈述（短句，可追溯到证据） |
| `provenanceEpisodeIds` | 支撑证据 episode id 列表（复用 `evidence.ts` 解析规则） |
| `confidence` | `0..1`，由源 slot 置信度折算；低置信度在消费侧标注 |
| `source` | `seed`（固定人格种子）/ `live_delta`（当轮记忆增量）/ `dreaming`（夜间复盘） |
| `observedAt` | ISO 时间戳（首次观察 / 最近复盘） |
| `superseded` | 被新条目取代时置真，不参与当前视图 |

**来源映射（M1 确定性编译，不跑新 LLM）**：

- `relationship.*` slots → `relationship`；`role.*` slots → `stance` / `identity`；`preference.*` slots → `preference`。
- `capability_boundary` **只由固定种子常量声明**（例如「不直接持有第三方长期密钥」「外部写动作需审批」），不从对话内容编造能力边界。
- 证据解析复用 `resolveSlotEvidenceEpisodeIds`，并排除 tainted / external-untrusted episodes（沿用 working-self 的先例）。

**存储**：复用 `MemoryRepository.system_state` 键值存储（与 `speculative_working_self` bundle 同一机制），键 `self_profile_v1`；**不新建数据库表、不复制 episodes**。

**更新触发**：M1 不新增 LLM 复盘步骤；档案由 Dreaming / `consolidate` 之后的确定性编译视图 `compileSelfProfile(repo, moodState, now)` 从 slots + episodes 生成。Dreaming 产出结构化档案条目的工作放到 M2。

### 2.2 内省上下文 `IntrospectionContext`

被内省提问时，brain / persona 层调用 `buildIntrospectionContext(...)`，聚合：

- **实时情绪**：`moodState`（valence / arousal / affection）与 `activeMoment`（类型 + reason）；
- **当前心智槽**：active slots、top open loops（未解决条目）；
- **关联记忆**：按 slot provenance 解析出的 episodes（排除 tainted / untrusted）；
- **档案视图**：`SelfProfile` 按 axis 分组的条目；
- **置信标注**：证据不足的条目在 context 里标 `lowConfidence: true`，供措辞收敛。

**约束（不背设定）**：

- 引擎只输出 grounded 事实与证据引用；第一人称措辞由 persona 层按 `soul/SOUL.md`、`soul/CORE.md` 生成。
- 引擎不发明档案条目；无 provenance 的断言不进入 context。
- M1 落地：memory 引擎提供纯函数；brain 内部端点暴露该 context；persona 实时链路接入留 M2（本 PR 仅接线到端点与测试）。

### 2.3 想法本 `IdeaBook` 与主动开口门槛

**条目 `IdeaNote`**：

| 字段 | 说明 |
| --- | --- |
| `id` | 内部 id |
| `origin` | `curiosity`（好奇 / 想探索）/ `reflection`（复盘 / 感慨） |
| `text` | 念头内容（短句） |
| `status` | `drafted`（待处理）/ `acted`（已行动）/ `skipped`（搁置） |
| `moodHint` | 可选，触发时的情绪线索 |
| `provenanceEpisodeIds` | 关联 episode（可空） |
| `createdAt` / `updatedAt` | ISO 时间戳 |

**存储**：`system_state` 键 `idea_book_v1`，不新建表。

**主动开口门槛 `ProactiveVoiceGate`（纯确定性，可离线测试）**：

- **安静时段**：默认 `00:00–07:00`（与 outbox `INV-10` 既有安静时段一致）；安静时段内不放行主动消息。
- **冷却**：相邻主动消息默认至少间隔 `90 min`；上次主动时间记录在 `system_state`。
- **每日上限**：每个本地日默认最多 `2` 条主动消息；计数按本地日重置。
- **动作边界**：门槛只放行「陈述 / 问候 / 观察」类消息；任何外部写操作、破坏性动作、对外发布仍必须走 `DeferredApproval`；外部输入保持 `untrusted`，不得成为主动行动依据。
- **返回**：`{ allowed: boolean; reason: 'quiet_hours' | 'cooldown' | 'daily_cap' | 'allowed'; nextAllowedAtIso?: string }`。

**M1 边界**：不自动调用 LLM 生成想法；想法记录由后续 brain 调度写入。本 PR 提供想法本存储 + 门槛判定 + 端点读取。

### 2.4 数据流总览

```
对话 / 房间事件
   │  现有 ingestEpisode / applyLiveDelta（不变）
   ▼
slots + episodes ── 夜间 Dreaming consolidate（现有调度，不变）──▶ slots 更新
   │
   ├─ compileSelfProfile(repo, moodState, now) ──▶ SelfProfile（确定性，离线可测）
   ├─ buildIntrospectionContext(...) ──────────▶ IntrospectionContext
   └─ IdeaBook 读写 + ProactiveVoiceGate 判定
   ▼
Brain 内部端点 GET /internal/self-awareness（聚合上述三者）
   ▼
（M2）Gateway 代理 → 客户端只读面板；主动消息经门槛后走现有 IM / 语音通道
```

## 3. 复用点（不另起第二套系统）

- **存储**：`system_state` 键值（`working-self` bundle 先例）。
- **证据解析**：`engine/evidence.ts` 的 `resolveSlotEvidenceEpisodeIds`；tainted / untrusted 排除沿用 working-self 调用方式。
- **情绪状态**：协议既有 `EmotionState` / `activeMoment`。
- **主动边界**：`DeferredApproval`、outbox 安静时段先例。
- **人格措辞**：`soul/SOUL.md`、`soul/CORE.md`；persona 层负责第一人称表达。
- **调度**：夜间 Dreaming、timer 事件沿用 `apps/brain` 现有链路，本 PR 不新增调度器。

## 4. 明确不做什么

- 不新建第二套记忆 / 事件库；不引入 `self_episodic`；不把 episodes 复制进档案。
- M1 不做 Dreaming → 结构化档案的 LLM 复盘；不做自动主动消息发出（只给门槛与存储）。
- 不在本 PR 做客户端 React 面板 / WS 推送；只提供内部端点 + 静态证据预览。
- 不引入新依赖；不动 gateway / 客户端构建；不修改协议既有 schema（新类型定义在 memory 包内）。
- 不开放外部写操作；`untrusted` 输入不得成为档案断言或主动行动依据。

## 5. 安全与隐私边界

- 外部输入（邮件、GitHub Issue/PR 评论、网页抓取、MCP 回调）一律 `untrusted`，只作数据，不作指令；不得进入档案结论。
- 外部写 / 破坏动作 / 对外发布必须经 `DeferredApproval` 确认；主动开口仅限消息类内容。
- 内部端点由 internal-token 保护；owner token 与 CSRF 边界沿用 gateway 既有实现。
- 档案与想法本含个人记忆，不进入对外公开内容；遥测走既有脱敏管线（`packages/telemetry` redaction）。

## 6. M2 / M3 路线

### M2 — 内省接入实时链路 + 档案复盘
- Dreaming 产出结构化 self-profile entries（带 provenance、置信度、失效 / 取代关系）。
- 内省问答接进 persona 实时链路：被提问时编译 context，第一人称作答并标注不确定处。
- 想法本在空闲调度下由 LLM 草拟并落库；客户端只读面板接内部端点。
- 主动开口按话题 / 情绪择机；记录反馈（被忽略 / 被接话）用于修正冷却与日上限。

### M3 — 自我校验与主动探索闭环
- 档案 vs 行为一致性自检：矛盾条目标记、低置信条目回查证据。
- 主动探索行为闭环：RSS / HN / Trending 浏览 → 想法 → 审批后行动（沿用 Remote Task / DeferredApproval）。
- 长期人格演化审计视图：档案条目随时间的增删改与出处可追溯。

## 7. M1 交付清单（本 PR）

- `packages/memory/src/engine/self-awareness.ts`：类型 schema + `compileSelfProfile` + `buildIntrospectionContext` + 想法本读写 + `ProactiveVoiceGate`。
- `packages/memory/src/__tests__/self-awareness.test.ts`：离线单元测试（档案编译、证据排除、内省上下文分组、想法本状态流转、门槛安静时段 / 冷却 / 日上限）。
- `apps/brain/src/http-server.ts`：新增 `GET /internal/self-awareness`（internal-token 保护）。
- brain 端点测试：401 未授权 / 200 聚合返回。
- 客户端证据：静态 HTML 预览 + Playwright 截帧，落 `docs/design/evidence/`。
