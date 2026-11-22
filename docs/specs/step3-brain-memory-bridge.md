# Spec: Step 3 — Neeko 持久记忆、Always-On 大脑与 3D 房间实时联机闭环

- **Phase**: Phase 3 / 4 融合骨架（`@neeko/protocol`、`@neeko/memory`、`@neeko/brain`、`@neeko/gateway`、`@neeko/client`）
- **Status**: Approved for Implementation
- **Related ADRs**: [ADR-001](../ADR/ADR-001-ios-dual-channel-and-proactive-call.md), [ADR-002](../ADR/ADR-002-instabox-and-always-on-architecture.md), [ADR-003](../ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md), [ADR-004](../ADR/ADR-004-3d-visual-style-and-ios-budget.md), [ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md)
- **Protocol & Persona Anchors**: `packages/protocol`（情绪引擎、Always-On 原语、Provider 接口、实时联机协议）、`soul/SOUL.md`

---

## Problem Statement

在 Step 1 和 Step 2 之后，Neeko 已经拥有了契约协议、三维情绪引擎以及能在 iPhone 竖屏 60fps/30fps 流畅运行的 3D 小房间，但此时的她仍然是一个**纯前端、无持久记忆、刷新即失忆、无法自主感知外部世界事件**的“离线静态展品”：

1. **没有跨会话生命连续性**：刷新页面后情绪立即归零，没有长期笔记、防复读记忆、跨 session 任务进度，也无法在夜间通过 Dreaming 沉淀观察日记与成长默契。
2. **没有 Always-On 自治骨架**：缺少持久化 Event Inbox、单活并发互斥、定时跟进/周期日程、外部输入防 Prompt Injection 隔离、外部写操作审批挂起与恢复（`DeferredApproval`）以及防打扰 Outbox 节流机制。
3. **缺少边缘通信与环境叙事联机闭环**：3D 小房间与未来部署在 `instabox.sh` 的大脑之间尚未建立清晰的边缘网关边界，小房间里的复古显示器仍是装饰品，也无法在 iOS 竖屏下体验挂起审批拍板与 Neeko 主动来电提醒。
4. **必须坚持 100% 模型无关与零厂商锁定**：在尚未接入具体 LLM/实时语音厂商 SDK 之前，必须先用可插拔 Provider 契约与纯确定性 Stub 跑通完整端到端活体闭环，确保后续任意模型接入时零重构。

---

## Solution

横跨 5 个 workspace（`packages/protocol`、`packages/memory`、`apps/brain`、`apps/gateway`、`apps/client`）构建一条**零 AI 厂商 SDK、100% 确定性可测、兼顾本地联调与未来 `instabox.sh` 自动休眠部署**的端到端数字生命闭环：

1. **持久文件记忆与夜间 Dreaming（`packages/memory`）**：建立人类可读的纯本地文件记忆体系（必载边界规则、带索引的按需主题笔记、防复读滑动窗口、跨 session 任务进度、持久化情绪状态、水位线游标与每日观察日记），通过零依赖 Frontmatter 编解码与 `fsync + rename` 原子写盘确保跨平台（含 Windows）崩溃安全，并基于 `ReasoningModelProvider`（内置确定性 `StubReasoningProvider`）落地幂等夜间 Dreaming 蒸馏管线。
2. **Always-On 大脑核心（`apps/brain`）**：基于 Node 22 内置 `node:sqlite`（WAL 模式 + 抽象 `BrainStore`）落地单活 Worker（持久化 Lease + Fencing 校验 + 毒丸隔离合批）、内置零依赖 5 段 Cron 的 Timers 调度器、零信任 `untrusted` 提示词注入隔离包装、支持 `pending → executing → executed | failed` 原子 CAS 的非阻塞审批恢复状态机、按注入时钟节流的 Outbox 分发器，以及严格贯彻人格与工具分离的 `PersonaExpressionProvider`（内置 `SOUL.md` 风格确定性 `StubPersonaProvider` 与 Zod 安全兜底）。
3. **轻量边缘通信网关（`apps/gateway`）**：与 Brain 物理分进程运行，前向通过可插拔 `BrainWakeController`（为未来 InstaBox 秒级唤醒预留插槽）将外部事件与客户端审批投递至 Brain Inbox，反向接收 Brain 无状态 HTTP 增量推送（空闲零心跳，天然兼容 InstaBox 30 分钟自动休眠），并向客户端提供带 `serverEpoch`、单调 `seq` 与僵尸连接心跳清理的 WebSocket 实时总线。
4. **在线/离线双模 3D 活体小房间（`apps/client`）**：通过相对路径 `/api` 与 `/ws`（开发期由 Vite proxy 透传，iPhone 局域网 HTTP/HTTPS 零 CORS 直连）接入 Gateway；无后端时静默无缝降级回 Step 2 纯离线体验；在线时以 Brain 为唯一真相源，升级复古小显示器环境叙事（零 GC、30fps 省电脉冲告警），新增适配 iOS `390×844` Safe Area 的非侵入式「挂起审批浮卡」「主动来电预演浮层」以及造物主抽屉第 5 个「模拟」Tab，一键跑通完整 `Gateway → Inbox → Brain → Memory → Outbox → 3D 房间` 闭环。

---

## User Stories

1. As Neeko's owner, I want Neeko's rules, topic notes, recent utterance history, task progress, mood state, and daily diaries to persist as human-readable Markdown/YAML/JSON files under a configurable data directory, so that I can inspect, back up, and evolve her memories across sessions without vendor lock-in.
2. As Neeko's owner, I want `user_rules.md` to always load as immutable safety boundaries that cannot be overwritten by external untrusted events, so that Neeko's core red lines stay intact.
3. As Neeko's owner, I want topic notes under `user_notes/` to maintain a lightweight index (`_index.json`) and load full Markdown bodies only when matched, with strict slug sanitization and path-boundary validation, so that context stays lean and immune to path traversal.
4. As Neeko's owner, I want a bounded sliding anti-repetition window (`past_messages`) so that Neeko avoids nagging me with duplicate alerts or repeated phrasing.
5. As Neeko's owner, I want multi-step or suspended workflows to persist under `task_progress/` so that Neeko can resume where she left off after restarts or after I approve a deferred action.
6. As Neeko's owner, I want Neeko's emotional state (`mood_state.json`) to survive page refreshes and service restarts without double-applying replayed events, so that her mood feels continuous over time.
7. As Neeko's owner, I want nightly Dreaming to distill new events past a durable watermark into `diary/YYYY-MM-DD.md`, update `user_notes/`, compact `past_messages`, and decay `mood_state.json` exactly once per time span, so that repeating Dreaming on the same day is strictly idempotent.
8. As Neeko's owner, I want memory file writes to use same-directory temp files with `fsync` and atomic `rename` (with Windows `EPERM`/`EBUSY` backoff retries) and CRLF-safe frontmatter parsing anchored only at line 1, so that mid-write crashes or Windows file locks never corrupt Neeko's memory.
9. As Neeko's owner, I want `apps/brain`'s operational queues (Inbox, Timers, DeferredApprovals, Outbox, Worker Lease) to run on Node 22's built-in `node:sqlite` in WAL mode with zero native C++ build dependencies, so that transactional invariants hold reliably across both Windows dev machines and Linux InstaBox microVMs.
10. As Neeko's owner, I want `apps/brain` to enforce a single-active worker lease with fencing-token checks on every state transition and graceful lease release on `SIGINT`/`SIGTERM`, so that duplicate processes or stale resumed microVMs can never corrupt state and local hot reloads are never blocked.
11. As Neeko's owner, I want Inbox events to deduplicate via a database-level unique `idempotencyKey`, coalesce bursts within a short window while letting `urgent`/approval/call events bypass immediately, and isolate poison-pill failures per event with bounded retries into a dead-letter state, so that one malformed event never blocks or poisons healthy events.
12. As Neeko's owner, I want persistent `follow_up` and 5-field `schedule` timers (with timezone support and bounded search horizon) to atomically enqueue Inbox events when due, so that Neeko has an autonomous sense of time for check-ins and nightly Dreaming.
13. As Neeko's owner, I want every event from `github`, `email`, or `website` to be unconditionally forced to `trustLevel: 'untrusted'`, wrapped in randomized nonce data delimiters, and scanned for prompt-injection attempts that hard-block any resulting write-action proposal, so that malicious external content can never hijack Neeko.
14. As Neeko's owner, I want read-only tools (inspecting CI, reading email summaries, searching notes) to run automatically in Auto Mode while external write actions (sending email, merging PRs, updating websites) always suspend into non-blocking `DeferredApproval` cards with frozen parameters and a TTL expiry, so that Neeko stays helpful without ever acting recklessly behind my back.
15. As Neeko's owner, I want approving a card to atomically claim `pending → executing` inside SQLite before running the frozen action outside the DB lock, then finalize as `executed` or `failed`, and on crash recovery immediately mark any interrupted `executing` approval as `failed` (`interrupted_during_execution`) without replaying it, so that double-clicks or crashes can never send duplicate emails or merge PRs twice.
16. As Neeko's owner, I want background tool results to remain calm structured facts that pass through a pluggable `PersonaExpressionProvider` (backed by a deterministic `SOUL.md`-aligned stub with Zod schema and anti-customer-service fallbacks), so that Neeko never degrades into a robotic support bot.
17. As Neeko's owner, I want Outbox dispatch to enforce deduplication, local quiet hours (`00:00–07:00`, with urgent/late-night-care exceptions), durable 30s call-ring timeout, and 30-minute post-decline/missed call cooldown — all driven by an injectable `Clock` — so that Neeko is respectful of my attention and 100% deterministic to test at any hour.
18. As Neeko's owner, I want `apps/brain` and `apps/gateway` to run as decoupled processes communicating over authenticated stateless internal HTTP (`X-Neeko-Internal-Token` + ordered reverse push queue + pluggable `BrainWakeController`), so that there is zero idle heartbeat traffic and future `instabox.sh` 30-minute auto-pause works cleanly.
19. As Neeko's owner, I want a single `pnpm dev:live` command to launch Brain, Gateway, and Client together and tear them down cleanly on Windows/POSIX signals with zero zombie processes, so that local full-loop testing is effortless.
20. As Neeko's owner on iPhone Safari/PWA (over LAN HTTP or `dev:https`), I want the 3D room to connect to Gateway strictly through relative `/api` and `/ws` paths proxied by Vite in dev, with `serverEpoch` + monotonic `seq` gap detection, server ping cleanup, and foreground `visibilitychange` resync, so that LAN real-device testing works with zero CORS issues and stays synchronized across restarts and background switches.
21. As Neeko's owner, I want the 3D room to silently degrade to Step 2's full offline experience whenever Gateway is not running, retry with capped exponential backoff (`<= 30s`) paused in background tabs, and cleanly clear local offline timers/lip-sync state when transitioning to online authoritative snapshots, so that offline 3D play is never disrupted by error popups.
22. As Neeko's owner on iPhone portrait (`390×844`), I want pending approval cards to appear non-intrusively (one active card with `+N` queue badge, collapsing when the Creator Drawer opens), lock into `submitting` on tap until confirmed by server `approval.updated`, and cleanly unlock into a disabled state if disconnected mid-submit, so that I can safely approve or reject actions with one thumb.
23. As Neeko's owner, I want incoming `call_invite` messages to present a sleek translucent upper call overlay (leaving Neeko's expression visible) where Accept triggers a delighted preview reaction + simulated speech burst (with an `onCallAccepted` slot for future live voice), Decline triggers a playful tsundere response + cooldown, and timeout or resolution on another tab dismisses the overlay across all open tabs simultaneously.
24. As Neeko's owner, I want the cozy room's retro desktop monitor prop to shift color and pulse smoothly in `useFrame` for active ambient events (`ci_alert` red blink, `email_urgent` amber breathe, `approval_pending` violet pulse, `dreaming` soft blue) without pinning 60fps or allocating per-frame objects, so that room environmental storytelling stays cool on iPhone battery.
25. As Neeko's owner, I want a 5th compact `模拟` tab inside the Creator Drawer with 6 one-tap end-to-end simulation buttons (Important Email + Approval, GitHub CI Alert + PR Approval, 2 AM Commit, Nightly Dreaming, Proactive Call Invite, Prompt-Injection Attack Test) plus a compact live memory summary, so that I can verify the entire Gateway → Inbox → Brain → Memory → Outbox → 3D Room loop directly from my phone or desktop.

---

## Implementation Decisions

### 1. Monorepo 包职责、依赖红线与运行根目录

- **绝对模型无关与零重型依赖**：
  - `packages/protocol`：保持零网络 I/O、零 AI 厂商 SDK，仅依赖 `zod`。
  - `packages/memory`：仅依赖 `@neeko/protocol`、`zod` 与 Node 内置模块（零第三方 YAML 库、零网络 I/O）。
  - `apps/brain`：仅依赖 `@neeko/protocol`、`@neeko/memory`、`zod` 与 Node 22 内置模块（`node:sqlite`、`node:http`、`node:crypto`、`node:fs/promises`）。
  - `apps/gateway`：依赖 `@neeko/protocol`、`zod`、Node 22 `node:http` 与轻量 `ws`（+ `@types/ws`）。
  - `apps/client`：不新增任何 AI SDK 或重型网络库，直接复用浏览器原生 `fetch` 与 `WebSocket`。
- **本地运行时数据目录**：默认落在仓库根 `data/`（列入 `.gitignore`），支持环境变量 `NEEKO_DATA_DIR` 覆盖，划分为 `data/memory/`（持久文件记忆）与 `data/brain/brain.sqlite`（SQLite 运行态）。所有单元测试必须使用 `os.tmpdir()` 与 `:memory:`（或临时文件）完全隔离，绝不污染工作区。

---

### 2. `packages/protocol` 契约扩展（全仓唯一真相源）

所有新增跨进程/跨端结构统一用 Zod Schema 定义并导出类型：

1. **审批意图与生命周期状态拆分**：
   - 新增 `ApprovalDecisionSchema = z.enum(['approved', 'rejected'])` 表示主人决策意图。
   - 升级 `ApprovalStatusSchema = z.enum(['pending', 'executing', 'executed', 'rejected', 'expired', 'failed'])`，并在 `DeferredApprovalSchema` 增补可选字段 `executionSummary?: string` 与 `executionError?: string`。同步更新协议层既有单测。
2. **人格表达抽象接口（[ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md)）**：
   - 新增结构化工具事实 `ToolFactSchema`（`factId`, `source`, `category`, `summary`, `severity`, `details`, `untrusted`, `injectionSuspected`）。
   - 新增 `PersonaExpressionInput` / `PersonaExpressionOutputSchema`（`utterance`, 可选 `avatarCommand`, `channel`, `priority`, 可选 `suggestedMoment`）及纯接口 `PersonaExpressionProvider`（`providerId` + `express(input): Promise<PersonaExpressionOutput>`）。
3. **房间环境叙事独立契约**：
   - 新增 `RoomMonitorModeSchema = z.enum(['idle', 'ci_alert', 'email_urgent', 'approval_pending', 'dreaming'])` 与 `RoomAmbientStateSchema`（`monitorMode`, `accentHex`, `pulse: 'steady' | 'breathe' | 'alert_blink'`, `label`, `updatedAt`），独立于 `AvatarCommand.roomLighting`，避免告警视觉冲毁情绪灯光。
4. **主动来电状态与结果契约**：
   - 新增 `CallOutcomeSchema = z.enum(['accepted', 'declined', 'missed'])` 与 `ActiveCallInviteSchema`（`callId`, `reason`, `content`, `priority`, `suggestedMoment?`, `createdAt`, `expiresAt`）。
5. **实时 WebSocket 双向协议信封（`protocolVersion: 1`）**：
   - **Server → Client**（均携带 `protocolVersion: 1`, `serverEpoch`, 单调 `seq`, `timestamp`）：
     - `session.snapshot`：全量对齐快照（`emotionState`, `avatarCommand`, `ambientState`, `pendingApprovals`, `activeCallInvite`, `recentOutbox`, `memorySummary`）；
     - `emotion.updated`、`avatar.command`、`ambient.updated`、`outbox.message`、`approval.updated`、`call.invited`、`call.resolved`（`callId`, `outcome`）、`pong`。
   - **Client → Server**（均携带 `protocolVersion: 1`）：
     - `approval.decide`（`approvalId`, `decision: ApprovalDecision`, `clientRequestId`）；
     - `call.response`（`callId`, `outcome: 'accepted' | 'declined'`）；
     - `snapshot.request`、`ping`。
6. **云端唤醒与模拟事件契约**：
   - 新增 `BrainWakeController` 纯接口（`ensureAwake(): Promise<void>`），为未来 `instabox.sh` 秒级唤醒提供无侵入替换插槽。
   - 新增事件模拟请求 Schema（覆盖 6 类内置演示场景及可选 `bypassCooldown` 标志）与 Brain 记忆摘要 Schema（`diaryCount`, `noteCount`, `pendingApprovalCount`, `lastDreamingDate`, `lastDigestedAt`）。

---

### 3. `packages/memory` 持久文件记忆与夜间 Dreaming 引擎

1. **原子安全写盘与跨平台硬约束**：
   - 所有文件写入统一通过原子写盘原语：在**目标文件同目录**创建临时文件（`<name>.<pid>.<rand>.tmp`）→ 写入后显式 `fileHandle.sync()` (`fsync`) → `rename` 替换目标；在 Windows 上遇到 `EPERM`/`EBUSY` 时执行短指数退避重试（最多 5 次），失败时清理残留 `.tmp`。
   - 自研零依赖 YAML Frontmatter 编解码器：兼容 `CRLF`（`\r\n`）与 `LF`（`\n`），**仅解析从文件第 1 行起始的闭合 `---` 块**（避免误伤正文中的 Markdown 水平分割线 `---`），支持标量、数字、布尔、`null`、数组及转义字符串。
2. **7 类持久化记忆模块**：
   - `user_rules.md`：必载边界规则；缺失时自动以默认安全基线初始化；只允许受信任显式更新，绝不接受 `untrusted` 外部事件修改。
   - `user_notes/_index.json` + `user_notes/<slug>.md`：维护轻量索引（`id/slug/title/tags/summary/updatedAt`），支持按 tag/关键词先查索引再按需加载命中的正文 `.md`；对 `slug` 实施严格白名单清洗（仅保留 `[a-z0-9-_]` 并截断长度）及 `path.resolve` 越界校验，彻底杜绝路径穿越。
   - `past_messages.json`：防复读滑动窗口（默认保留最近 `100` 条且不超过 `48h`，基于注入 `Clock` 裁剪），存储 `id/channel/topicKey/contentHash/snippet/createdAt`，提供确定性重复度查询。
   - `task_progress/<taskId>.json`：跨 session 任务续跑单（`taskId/title/status/approvalId/steps/context/createdAt/updatedAt`），支持按 `taskId` 或 `approvalId` 查回上下文。
   - `mood_state.json`：持久化 `EmotionState` 与**有界滑动集合 `lastAppliedEventIds`（最多保留 500 条）**，同一 `eventId` 重放时幂等跳过情绪变更。
   - `dreaming_state.json`：Dreaming 水位线状态（`lastDigestedEventId`, `lastDigestedAt`, `lastDiaryDate`, `lastMoodDecayAt`, 以及**有界滑动集合 `digestedEventIds`（最多保留 500 条）**）。
   - `diary/YYYY-MM-DD.md`：每日观察日记（YAML Frontmatter 记录 `date/watermarkAt/digestedCount/moodSummary`）。
3. **夜间 Dreaming 幂等蒸馏管线**：
   - 依赖 `packages/protocol` 的 `ReasoningModelProvider`（内置纯确定性 `StubReasoningProvider`，零网络调用）与可注入 `Clock`。
   - 每次执行按水位线过滤未消化事件：
     - 若当日已消化且无新事件，直接返回幂等 no-op（不重复写日记、不重复衰减情绪）；
     - 若存在新事件或距 `lastMoodDecayAt` 有新增流逝时间，确定性完成：① 写入或增量追加 `diary/YYYY-MM-DD.md`；② 提炼更新 `user_notes/` 与 `_index.json`；③ 裁剪 `past_messages.json`；④ 仅按 `(now - lastMoodDecayAt)` 对 `mood_state.json` 执行一次 `decayMood` 并推进 `dreaming_state.json` 水位线。

---

### 4. `apps/brain` Always-On 大脑核心循环

1. **`BrainStore` 与 `node:sqlite` 表结构（WAL 强一致）**：
   - 打开 `brain.sqlite` 时强制执行：`PRAGMA journal_mode = WAL`、`PRAGMA busy_timeout = 5000`、`PRAGMA foreign_keys = ON`、`PRAGMA synchronous = NORMAL`，通过 `PRAGMA user_version` 管理迁移。
   - 6 张核心表及显式索引：
     - `worker_lease`（单行 `id = 1`：`lease_id, owner_pid, acquired_at, heartbeat_at, expires_at`）；
     - `inbox_events`（`id PK, source, idempotency_key UNIQUE, timestamp, trust_level, payload_json, status, lease_id, attempts, last_error, available_at, created_at, processed_at`），建显式索引 `idx_inbox_status_available ON inbox_events(status, available_at)`；
     - `timers`（`id PK, kind, label, status, fire_at, cron, timezone, next_fire_at, payload_json, created_at, updated_at`），建显式索引 `idx_timers_status_next_fire ON timers(status, next_fire_at)`；
     - `deferred_approvals`（`id PK, action_type, target, summary, risk_level, status, action_invocation_json, task_progress_id, source_event_id, requested_at, expires_at, resolved_at, execution_result_json, payload_json`）；
     - `outbox_messages`（`id PK, channel, priority, content, suggested_moment, metadata_json, status, dedup_key, created_at, dispatched_at`），建显式索引 `idx_outbox_dedup_created ON outbox_messages(dedup_key, created_at)`；
     - `system_state`（`key PK, value_json, updated_at`：存 `ambient_state`、`active_call_invite`、`call_cooldown_until`）。
2. **单活 Worker、Fencing、合批毒丸隔离与双写顺序**：
   - **Lease 互斥与优雅退出**：启动抢占租约（默认 TTL 30s、心跳 10s）；监听 `SIGINT`/`SIGTERM` 主动带 `WHERE lease_id = ?` 释放租约并停止循环，避免开发期重启被旧租约阻塞。
   - **Fencing 校验**：所有 `inbox_events` 状态提交（`completed` / 重试退回 / `dead_letter`）必须带 `WHERE id = ? AND status = 'processing' AND lease_id = ?` 并校验 `changes === 1`，校验失败即判定失锁并中止当轮提交，杜绝休眠苏醒旧进程脑裂覆盖。
   - **合批与紧急旁路**：新事件入队后等待 `350ms` 短窗口（上限 20 条）合批，但 `approval_decision`、`call_response` 或 `urgent` 事件立即旁路 flush。
   - **毒丸隔离**：批内每条事件独立边界处理与落盘，单条抛错只累增该条 `attempts`（`< 3` 次带短退避回 `pending`，`>= 3` 次移入 `dead_letter` 并落系统告警），绝不拖累同批正常事件。
   - **双写崩溃幂等铁律**：严格按 `① 校验 lease 有效 → ② 幂等写盘 packages/memory（凭 eventId/水位线去重） → ③ SQLite Fencing 提交 inbox_events = 'completed' 并写入 outbox_messages` 执行。
3. **Timers 调度器与零依赖 5 段 Cron**：
   - 到期扫描在单个 SQLite 事务内完成：原子插入 `inbox_events`（幂等键 `timer:<id>:<fireAtIso>`），同时将 `follow_up` 标为 `fired` 或为 `schedule` 计算并更新下一次 `next_fire_at`。
   - 内置纯 TS 5 段 Cron 解析器，**复用缓存的 `Intl.DateTimeFormat` 实例**，并设置**最大向后搜索跨度上限（2 年）**，防止非法日期组合（如 2 月 30 日）导致死循环。
   - 启动时确保存在默认的每日夜间 Dreaming `schedule` 定时器（默认 `0 4 * * *`）。
4. **零信任防注入、权限分级与审批原子状态机**：
   - **Untrusted 隔离包装**：`github`、`email`、`website` 来源入库一律强制降级为 `trustLevel: 'untrusted'`；送入分析前经 `wrapUntrustedData()` 包裹一次性随机 Nonce 边界标签（`<<<UNTRUSTED_DATA_<nonce>>>> ... <<<END_UNTRUSTED_DATA_<nonce>>>>`）并过确定性注入特征扫描（覆盖指令、绕过审批、套取密钥/系统提示词等）；命中即置 `injectionSuspected: true`、**强行阻断任何写操作提案**并向主人发出安全告警。
   - **内置 7 个确定性 Action**：
     - Auto Mode 只读放行：`email.read_summary`、`github.inspect_ci`、`github.read_pr`、`memory.search_notes`；
     - 强制 `DeferredApproval` 挂起：`email.send`、`github.merge_pr`、`website.update_page`（挂起期间不阻塞其他事件，支持多单并存，默认 TTL `24h`，超时自动转 `expired` 并通知撤卡）。
   - **原子 CAS 恢复与崩溃不重放原则**：
     - 审批决定进入 Inbox 后，若为 `rejected` 则原子更新 `pending → rejected` 并由 Persona 俏皮收尾；
     - 若为 `approved`，先执行 DB 原子 CAS：`UPDATE deferred_approvals SET status = 'executing', resolved_at = ? WHERE id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`，校验 `changes === 1`；若 CAS 失配（`changes === 0`，如该单已过期、已拒绝或已终结），**仍向 Gateway 回推该审批单当前真实的 `approval.updated` 状态**，避免客户端卡死在 `submitting` 转圈态；
     - **退出 DB 事务后**，严格仅从 DB 冻结的 `action_invocation_json` 读取参数执行动作（绝不信任客户端回传参数）；执行完先更新 `task_progress/` 与记忆，再将审批记录更新为 `executed` 或 `failed`；
     - **启动崩溃恢复铁律**：Brain 启动恢复时扫描所有遗留处于 `executing` 状态的审批单，**严禁自动重放外部写操作**，直接标记为 `failed`（原因 `interrupted_during_execution`）并推送状态变更上报主人。
5. **人格表达兜底、可注入时钟 Outbox 节流与测试可控步进**：
   - 工具执行只产出 `ToolFact[]`，经 `PersonaExpressionProvider`（默认内置符合 `SOUL.md` 嘴硬心软风格、零客服腔的 `StubPersonaProvider`）生成话语与 `AvatarCommand`；Brain 对输出做 Zod 校验与客服禁语/超长文本守卫，异常时降级为内置安全模板兜底。
   - Outbox 节流、免打扰时段（默认 `00:00–07:00` 软静默，将 `low`/`normal` 降级为 `silent_log`，`urgent` 及 `late_night_coding` 关心例外放行）、10 分钟 `dedupKey` / `past_messages` 去重、30 分钟来电冷却（调试模拟支持 `bypassCooldown: true`）以及 30 秒来电响铃超时**全部强制通过可注入 `Clock` 计算，禁止裸用 `Date.now()`**。
   - `call_invite` 携带唯一 `callId` 与持久化 `expiresAt`（存于 `system_state` 并由周期扫描校验），即使进程重启也不会丢失超时判定导致客户端永久响铃，到期自动落 `missed` 并推送 `call.resolved`。
   - **测试可控步进入口**：Brain Worker 暴露可确定性直接调用的步进控制方法（如 `flush()` 立即执行合批消费、`tick()` 驱动一次 Timers 到期扫描与审批/来电超时巡检），使单测完全脱离真实 `setTimeout`/`setInterval` 等待，执行飞快且零抖动。

---

### 5. `apps/gateway` 边缘网关、内部通信安全与一键联调

1. **Brain ↔ Gateway 双向无状态 HTTP 通信（兼容 InstaBox 自动休眠）**：
   - **前向（Gateway → Brain）**：经 `BrainWakeController.ensureAwake()` 调用 `POST /internal/inbox`、`GET /internal/snapshot`、`POST /internal/debug/emotion`、`POST /internal/debug/dreaming`、`GET /internal/health`。
   - **反向（Brain → Gateway）**：Brain 维护**内存串行保序推送队列**，将增量事件（情绪/表情/环境/审批/Outbox/来电变更）逐批 `POST /internal/brain-events` 推送给 Gateway（失败短指数退避重试）；空闲时零心跳流量，完美契合 InstaBox 30 分钟自动 Pause。
   - **内部鉴权与请求体积护栏**：所有 `/internal/*` 接口要求 `X-Neeko-Internal-Token`，校验时统一对预期与输入 token 先做 **SHA-256 摘要（或先长度校验）后再 `crypto.timingSafeEqual`**，彻底避免长度不等抛 `RangeError`；所有 `node:http` 入口硬性限制最大请求体体积为 `1MB`（超限返回 `413`）。
2. **Gateway 对外 API 与 WebSocket 实时总线**：
   - HTTP API 挂载在 `/api/*`：`GET /api/health`、`GET /api/snapshot`、`POST /api/events/simulate`、`POST /api/webhooks/:source`、`POST /api/debug/emotion`、`POST /api/debug/dreaming`。
   - WS 服务挂载在 `/ws`：启动生成随机 `serverEpoch`（UUID）+ 单调 `seq`；**客户端建连或发送 `snapshot.request` 时，Gateway 直接穿透调用 Brain `GET /internal/snapshot` 获取权威基线**（不在 Gateway 侧维护容易与 Brain 重启分叉的长期内存副本）；每 `25s` 发送原生 WS `ping`，清理连续 2 周期未回 `pong` 的僵尸连接；广播 `approval.updated` 与 `call.resolved` 保障多标签页状态同步消卡；支持通过可注入 `BrainTransport`（含进程内实现）供集成测试零端口冲突运行。
3. **开发一键联调脚本**：
   - 根 `package.json` 新增 `pnpm dev:brain`、`pnpm dev:gateway` 与 `pnpm dev:live`（零依赖 `tsx` 编排脚本并行拉起 Brain `:4101` + Gateway `:4100` + Client `:5173`，兼容 Windows 控制台信号与进程树清理，确保停机时 Brain 完整释放 `worker_lease`、不留僵尸子进程）。

---

### 6. `apps/client` 在线/离线双模 3D 小房间升级

1. **同源相对路径与 Vite 开发代理**：
   - 客户端所有 HTTP 请求走 `/api/*`，WS 自动依据页面协议推导 `ws(s)://<host>/ws`；Vite 开发服务器配置 `/api` 与 `/ws`（`ws: true`）反向代理至本地 Gateway（默认 `http://127.0.0.1:4100`，支持 `VITE_GATEWAY_PROXY_TARGET`），保证桌面、iPhone 局域网 HTTP 与 `dev:https` 零 CORS 直连。
2. **在线/离线双模状态机与权威接管**：
   - 独立无头连接状态机管理 `offline | connecting | online | reconnecting`：
     - 首次建连失败时**静默降级为 Step 2 纯离线模式**（无报错遮挡，顶部显示低调灰点），指数退避重试并封顶 `30s`，切后台（`document.hidden`）暂停重连省电；
     - 监听 `visibilitychange` 回到前台时立即执行连接探活与按需重连；
     - 检测 `serverEpoch` 变化或 `seq` 跳号时发送 `snapshot.request` 重新全量对齐；
     - 切入在线收到 `session.snapshot` 时，**先清理本地离线态的临时定时器（台词计时器等）与口型突发状态**，再以服务端状态原子接管渲染；在线态下原「情绪」Tab 操作转由 Gateway 驱动后端并持久化到 `mood_state.json`，离线态无缝退回本地 `emotion-engine`。
3. **非侵入式审批浮卡、来电浮层与多端同步（适配 iOS `390×844`）**：
   - **挂起审批浮卡**：默认停靠底部触发按钮上方，仅展开最优先 1 张（其余显示 `+N` 队列角标），造物主抽屉展开时自动收折为右上角紧凑角标不遮挡 Neeko 脸部；点击「批准/拒绝」立即锁定为 `submitting` 态，唯一以服务端 `approval.updated` 推进终态；若在 `submitting` 期间 WS 断开，及时解除加载态并转入断网禁用态，重连后以 `session.snapshot` 对齐。
   - **主动来电预演浮层**：采用中上部半透明磨砂来电条（可同时观察 Neeko 表情）；点击「接听」发送 `call.response(accepted)` 并触发欢喜反应、台词气泡与模拟口型突发（预留 `onCallAccepted` 插槽对接后续实时语音）；点击「挂断」发送 `call.response(declined)` 并展示嘴硬吐槽；收到 `call.resolved`（超时 `missed` 或其他标签页操作）自动同步收卡。
4. **复古小显示器环境叙事（零 GC + 30fps 省电）**：
   - 将 `RoomAmbientState` 同步至预分配可变 `SceneBridge.inputs.ambientState`，由 `LightingComposer` 在 `useFrame` 内就地计算小显示器颜色与正弦闪烁相位（`ci_alert` 红闪 / `email_urgent` 琥珀呼吸 / `approval_pending` 紫脉 / `dreaming` 柔蓝 / `idle` 跟随房间色板），直接复用于 30fps 待机帧率，**严禁拉高 `wantsHighFps`**，死守 iPhone 6s 降频红线。
5. **造物主抽屉第 5 个「模拟」Tab**：
   - 顶栏 5 个 Tab 精简为 `情绪 / 模拟 / 外观 / 口型 / 性能`（单行紧凑排版 + `overflow-x-auto` 兜底适配 390px 窄屏）。
   - 「模拟」Tab 提供 6 个一键端到端演示按钮（重要邮件+审批 / GitHub CI 告警+PR 审批 / 凌晨 2 点 Commit / 夜间 Dreaming / 主动来电 / Prompt Injection 攻击拦截测试）及后端记忆摘要（日记数/笔记数/待审数/连接态）；离线模式下点击则温和引导运行 `pnpm dev:live`。

---

## Testing Decisions

### 测试原则与核心接缝（Seams）

- **测试原则**：严格只测可观测外部行为与系统不变式（幂等性、崩溃恢复、Fencing 互斥、CAS 原子性、注入拦截、时钟确定性、协议校验、双模状态转换），不耦合私有内部字段或脆弱的 DOM/WebGL 渲染细节。
- **核心接缝（4 个高层无头接缝）**：
  1. **`packages/protocol` 契约接缝**：Zod Schema 合法/非法边界、新增 6 态 `ApprovalStatus` 与 WS 信封解析；
  2. **`packages/memory` 文件存储与 Dreaming 接缝**：真实临时目录（`os.tmpdir()`）+ 注入 `Clock` + `StubReasoningProvider`，覆盖 CRLF/正文 `---` Frontmatter、slug 越界拦截、有界 500 条滑动集合、同日重复 Dreaming 幂等；
  3. **`apps/brain` Always-On 核心接缝**：真实 `node:sqlite`（`:memory:` 与临时文件重开模拟崩溃）+ 临时目录 `MemoryStore` + 注入 `Clock` + `tick()`/`flush()` 可控步进 + `StubPersonaProvider`，验证单活租约与 Fencing 拒写、合批/紧急旁路/毒丸隔离、双写崩溃重放幂等、Cron 缓存与 2 年边界、Untrusted 降级与注入阻断写操作、审批 CAS 防连点与失配回推真实状态及重启 `executing → failed(interrupted_during_execution)` 不重放、Outbox 静默/去重/冷却/持久化 30s 超时；
  4. **`apps/gateway` + `apps/client` 联机协议与无头状态机接缝**：
     - Gateway + Brain 真实本地环回（端口 `0`，零端口冲突）HTTP + WS 端到端集成测试：验证 `X-Neeko-Internal-Token` 长度不等安全拒绝、1MB 请求体拦截、Gateway 快照直通 Brain（重启无陈旧副本分叉）、`serverEpoch`/`seq` 快照对齐、串行反推保序、完整 `POST /api/events/simulate → Inbox → Brain → Memory → Outbox → WS` 闭环及多客户端同步消卡；
     - Client 无头状态机与 `LightingComposer` 单测：验证离线静默降级、退避 30s 封顶与切后台暂停、断网解锁 `submitting` 态、切入在线清理离线状态、`serverEpoch` 变更触发重新对齐，以及复古小显示器环境告警颜色脉冲零 GC 且不破坏 30fps 待机。

### 既有测试先例

- 延续 `vitest.config.ts` 的 `node` 环境测试体系，对齐 `packages/protocol` 情绪引擎单测与 `apps/client` 无头生命引擎单测的纯确定性风格（注入 `Clock` 与确定性 PRNG，零真实网络与固定端口依赖）。

### 自动化工程门禁

- `pnpm typecheck` 全仓零错误通过（`strict: true`，无 `any`）。
- `pnpm test` 全仓 Vitest 单元测试与环回集成测试 100% 通过，且在任意本地时间连续运行零偶发抖动。
- `pnpm --filter @neeko/client build` 生产构建零报错。
- 依赖审计确认全仓无任何 AI 厂商 SDK 与硬编码第三方密钥。

---

## Out of Scope

- 不接入任何具体 LLM、Realtime 语音/视频厂商 SDK（如 OpenAI/Gemini/Anthropic SDK），留待后续阶段通过已定义的 Provider 接口零改动插入。
- 不接入真实外部邮件（Gmail/IMAP）、真实 GitHub API 或 Telegram Bot 通道（`ChannelAdapter` 与 Webhook 入口预留插槽，留待 Phase 5）。
- 不实现真实 `instabox.sh` 云端部署脚本与远程唤醒 API 调用（仅落地 `BrainWakeController` 抽象与本地默认实现）。
- 不在 3D 房间内增加文本聊天输入框、长消息流界面或真实 WebRTC 音频流（来电「接听」先完成视觉/口型/协议预演并预留 `onCallAccepted` 插槽）。
- 不构建真实浏览器端到端 WebGL 截图自动化脚本（真机与 `390×844` 竖屏视觉仍按 `apps/client/AGENTS.md` 执行人工/实机核查）。

---

## Acceptance Checklist（验收清单）

### A. 自动化工程门禁
- [ ] `pnpm typecheck`、`pnpm test`、`pnpm --filter @neeko/client build` 全部零错误通过。
- [ ] 任意时段运行 `pnpm test` 100% 确定性通过（无裸 `Date.now()` 导致的免打扰/超时偶发失败）。
- [ ] 审计 `packages/protocol`、`packages/memory`、`apps/brain`、`apps/gateway`、`apps/client` 依赖：零 AI 厂商 SDK、零原生 C++ 编译依赖（`node-gyp`）、零硬编码第三方密钥。

### B. 持久记忆与 Always-On 大脑行为验收
- [ ] 启动后在 `data/memory/` 自动初始化 `user_rules.md`，事件流转正确落盘 `mood_state.json`、`past_messages.json`、`task_progress/`、`user_notes/` 与 `diary/YYYY-MM-DD.md`；重启 Brain 后状态完整延续。
- [ ] 重复投递相同 `idempotencyKey` 事件自动去重；同批内注入 1 条非法/异常毒丸事件不会导致正常兄弟事件进入 `dead_letter`。
- [ ] 注入携带提示词注入文本的 `email`/`github` 事件被强制标为 `untrusted`、扫描拦截写操作提案并向主人汇报安全警报。
- [ ] 触发外部写操作生成 `DeferredApproval` 期间，Brain 继续正常处理其他事件；快速连点批准仅执行一次；模拟 `executing` 态崩溃重启后自动标为 `failed(interrupted_during_execution)` 绝不重复执行。
- [ ] 同一天连续触发 2 次夜间 Dreaming，第 2 次无新事件时严格幂等 no-op，不产生重复日记段落或二次情绪衰减。

### C. 端到端联机、降级与 iPhone `390×844` 体验验收
- [ ] 仅运行 `pnpm --filter @neeko/client dev`（无后端）时，3D 房间静默无报错进入离线模式，Step 2 全部功能 100% 可用。
- [ ] 运行 `pnpm dev:live` 后，桌面及 iPhone 局域网访问前端自动通过 `/api`、`/ws` 代理上线（零 CORS），`Ctrl+C` 停止后 Brain 正常释放租约且无残留僵尸进程。
- [ ] 在造物主抽屉「模拟」Tab 依次点击 6 个场景：
  - GitHub CI 挂了 → 复古小显示器红闪 + Neeko 表情/台词响应 + 弹出修复 PR 审批浮卡；点「批准」经历 `submitting → executing → executed` 后收卡并汇报结果；
  - 重要邮件 → 小显示器琥珀呼吸 + 回复邮件审批卡；点「拒绝」触发 Neeko 嘴硬收尾并取消任务；
  - 凌晨 2 点 Commit → 触发 `late_night_coding` 认真关心灯光与情绪落盘（刷新页面情绪仍在）；
  - 夜间 Dreaming → 生成 `diary/YYYY-MM-DD.md`、更新记忆摘要计数且小显示器呈现柔蓝状态；
  - 主动来电 → 弹出顶部磨砂来电条，支持接听预演/挂断冷却/30s 超时自动收起，并在双浏览器标签页间同步消卡；
  - 提示词注入测试 → 展示安全告警且不产生任何非法写操作审批卡。
- [ ] 在 `390×844` 竖屏视口下检查 5 个抽屉 Tab 无溢出换行、顶部连接胶囊/来电条/底部审批浮卡严格避让 Safe Area、抽屉打开时审批卡自动收折不遮脸，且告警闪烁期间仍正常步降至 30fps 省电档。

---

## Further Notes

- 本 Spec 确认后进入实现阶段时，建议按自底向上顺序分包 TDD 落地：`packages/protocol` → `packages/memory` → `apps/brain` → `apps/gateway` → `apps/client` → 根 `pnpm dev:live` 联调与全仓验收。
- Step 3 全部交付验收通过后，将依据 `AGENTS.md` 与 `/neeko-journal` 沉淀 `devlog/003-*.md`、按需补充 ADR 并运行 `pnpm knowledge:index` 刷新 [KNOWLEDGE_INDEX.md](../KNOWLEDGE_INDEX.md)。
