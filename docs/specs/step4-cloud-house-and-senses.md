# Spec: Step 4 — Neeko 云端安家（InstaBox）、真实双脑模型、飞书/Telegram 多通道与安全信息源

- **Phase**: Phase 4 / 5（`@neeko/protocol`、`@neeko/memory`、`@neeko/brain`、`@neeko/gateway`、`@neeko/client`、`scripts/`）
- **Status**: Approved for Implementation
- **Related ADRs**: [ADR-001](../ADR/ADR-001-ios-dual-channel-and-proactive-call.md), [ADR-002](../ADR/ADR-002-instabox-and-always-on-architecture.md), [ADR-003](../ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md), [ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md), [ADR-006](../ADR/ADR-006-progressive-knowledge-base-and-devlog.md)
- **Prerequisite Spec**: [Step 3 — 持久记忆、Always-On 大脑与 3D 房间实时联机闭环](step3-brain-memory-bridge.md)
- **Protocol & Persona Anchors**: `packages/protocol`（Provider/Channel/Action/Wake 抽象契约）、`soul/SOUL.md`

---

## Problem Statement

完成 Step 3 后，Neeko 已经具备持久文件记忆、`node:sqlite` Always-On 骨架、非阻塞审批状态机和在线/离线双模 3D 小房间，但她目前仍被困在开发者的本地电脑上，且大脑与感官全部由离线 Stub 模拟，距离“真正住进云端、随时随地通过 iPhone 陪伴并协助日常数字生活”还差 5 块关键拼图：

1. **尚未住进云端房子且存在免费额度冷却风险**：`apps/brain` 还没有一键部署至 `instabox.sh` 的工程化路径与 `systemd` 自愈托管，也缺少真实的 `InstaBoxWakeController`；如果不针对 InstaBox Free Plan 的“30 分钟空闲自动 Pause（零冷却） vs 120–480 分钟连续运行触发 `max-run` 惩罚冷却（`409 machine_cooldown`）”做专门调度与静默设计，盒子很容易被频繁轮询拖入长冷却导致失联。
2. **缺少真实推理大脑与动态灵魂注入**：`ReasoningModelProvider` 与 `PersonaExpressionProvider` 仍停留在离线 Stub，`soul/SOUL.md` 尚未在运行时动态加载，`user_im` 私聊与真实事件尚未跑通“工具脑产出客观事实 → 人格脑演绎 Neeko 语音与情绪”的双脑流水线，也缺乏 Token 日预算硬熔断与不同兼容端点的 JSON 容错能力。
3. **没有随身专属 IM 通道与多端同步审批**：在 iPhone 上无法通过免翻墙的飞书（或可选 Telegram）随时私聊 Neeko、接收她主动发现的异常与来电深链，也无法在 IM 交互卡片与 3D 房间审批浮卡之间实时双向同步消卡。
4. **公网暴露缺少单主人安全边界**：Step 3 仅面向本机与局域网，Gateway 的 `/api/*`、`/ws` 与调试模拟接口尚无身份鉴权与 CSRF 防护，也未整合 3D 前端静态产物的一体化公网托管，不能直接上公网运行。
5. **缺少零信任约束下的真实信息源与常用工具**：Neeko 还无法读取主人的真实 GitHub 仓库/CI 状态、筛选重要邮件、探活个人网站、感知实时天气与时间，或在受限工作区维护个人笔记；同时必须严守 ADR-002 密钥红线（绝不在 InstaBox VM 磁盘存放第三方明文长效密钥，且外部数据一律 `untrusted` 防注入）。

---

## Solution

在不破坏 Step 3 全部确定性离线单测与零厂商锁定原则的前提下，跨越 5 个 workspace 与部署脚本完成 Neeko 的云端安家与真实感官接入：

1. **云端安家与防 `max-run` 冷却拓扑**：通过一键部署脚本（`pnpm deploy:brain`）将 `apps/brain` 部署至免费 4C8G `instabox.sh` 盒子（数据落盘 `/data/neeko/`，进程由 `systemd` 托管且强制加载登录环境继承 Org Secrets 占位符与出站代理配置）；在 `apps/gateway` 实现真实 `InstaBoxWakeController`（Public Port 自动唤醒 + Wake API 状态识别 + `409 machine_cooldown` 优雅排队/提示）以及脉冲式低频巡检调度器（白天间隔 `>= 45` 分钟、默认 `60` 分钟，深夜 `00:00–07:00` 仅跑 `04:00` 夜间 Dreaming），让 Brain 每次完成任务后顺利进入 30 分钟空闲 Pause 避开惩罚冷却。
2. **通用真实双脑模型与动态灵魂注入**：在 `apps/brain` 基于 Node 22 原生 `fetch`（零 AI 厂商 SDK）实现通用的 `OpenAICompatibleProvider`，支持单配置起步与工具脑/人格脑可选双模型拆分、兼容不支持严格 `json_schema` 的端点（提取 JSON 代码块 + Zod 校验失败重试 1 次 + 安全兜底）、单日 Token 预算硬熔断（默认 `200,000` tokens/天）、单事件最多 `4` 轮工具调用与 `30s` 请求超时；严格贯彻 ADR-005（工具脑永不直接对人发言），动态加载 `soul/SOUL.md` 与短期对话窗口驱动人格脑，并升级 `runNightlyDreaming` 使其携带灵魂摘要与既有笔记索引。
3. **多通道 IM 共生与统一同步审批（飞书主通道 + 可选 Telegram + 可选 Bark）**：在 `apps/gateway` 实现多 `ChannelAdapter` 按环境变量独立启停与统一广播/同步消卡路由：主通道落地基于 WebSocket 长连接的 `FeishuChannelAdapter`（采用飞书官方纯 JS SDK `@larksuiteoapi/node-sdk`，国内 iPhone 免翻墙、免公网回调域名与备案，强锁 `FEISHU_ALLOWED_OPEN_ID` 单主人私聊并支持交互卡片原地更新消卡）；同时保留可选 `TelegramChannelAdapter`（Webhook/Long Polling 双模、`HTTPS_PROXY` 代理透传、单主人 ID 锁）与可选 `BarkChannelAdapter`（iOS 自定义铃声强提醒 + 3D 房间深链）；任一端（飞书 / Telegram / 3D 房间）拍板审批，所有已启用通道与 3D 房间同步消卡，并统一支持 `/status`、`/approvals`、`/dream`、`/call` 四个单主人快捷指令。
4. **公网单主人鉴权、CSRF 保护与静态前端一体化托管**：将 `apps/gateway` 升级为云就绪部署单元（方案 C：代码满足公网独立托管并同源托管 `apps/client` 构建产物，联调期可先本机运行，后续一键迁至 Fly.io/Railway/VPS）；生产环境强制启用 `NEEKO_OWNER_ACCESS_TOKEN` 驱动的 HttpOnly HMAC Session Cookie（覆盖 `/api/*` 与 `/ws`），对所有 Cookie 写接口强制校验同源 `Origin` 或 `X-Neeko-Client: 1` 头防 CSRF，并默认锁死生产环境调试/模拟接口。
5. **真实信息源与零信任安全工具箱**：
   - **GitHub**：通过 InstaBox Org Secret（白名单仅限 `api.github.com`）与仓库白名单 `NEEKO_GITHUB_ALLOWED_REPOS` 提供全量只读查询（仓库、Commits、Issues/PRs、Actions CI 失败详情）及受 `DeferredApproval` 保护的评论/建 Issue 能力（Step 4 严禁真实代码写入与合并 PR）。
   - **邮箱**：采用 Gateway 凭证代理模式（IMAP/SMTP 应用专用密码只留在 Gateway 环境变量，VM 零明文邮箱密钥），支持只读收件箱摘要与 VIP/关键词高优筛选；外发/回复强制走 `DeferredApproval` 并在 Gateway 代理层叠加每小时最多 `5` 封的硬频控（同时保留 `/api/webhooks/email` 入口）。
   - **个人网站 / 上网 / 天气 / 笔记**：内置严格 DNS 解析后 IPv4/IPv6 私网与云元数据拦截的 SSRF 防护网页探活/摘要工具、免 Key 的 Open-Meteo 天气时间工具，以及锚定 `/data/neeko/workspace`（`realpath` 越界校验）的受限个人笔记工具；所有外部读取内容强制标记 `untrusted` 并走随机 Nonce 隔离与注入拦截。

---

## User Stories

1. As Neeko's owner, I want to deploy `apps/brain` to a dedicated free 4C8G `instabox.sh` box with one repeatable command (`pnpm deploy:brain`) storing all durable memory, SQLite state, and workspace notes under `/data/neeko/`, so that Neeko has a persistent cloud home while source code stays managed in my local Git repo.
2. As Neeko's owner, I want `apps/brain` inside InstaBox to run under a `systemd` service (`neeko-brain.service`) that loads the box's login shell environment and verifies that InstaBox Org Secret placeholders (`NEEKO_LLM_API_KEY`, `NEEKO_GITHUB_TOKEN`) and outbound proxy settings are actually present inside the running service, so that cold boots auto-recover and Org Secrets never silently resolve to `undefined`.
3. As Neeko's owner, I want `apps/gateway` to wake an idle-paused InstaBox via a real `InstaBoxWakeController` (public port wake + InstaBox Wake API status/cooldown detection) and handle `409 machine_cooldown` gracefully with a friendly status notice instead of hanging or dropping my message, so that cloud sleep/wake feels transparent and reliable.
4. As Neeko's owner, I want Gateway's periodic background patrol interval to be enforced at `>= 45` minutes (default `60` minutes) during active hours (`07:00–24:00`) and completely paused during quiet hours (`00:00–07:00`, running only the `04:00` nightly Dreaming pulse), and I want Brain to stay idle-quiet when its queue is empty, so that the Free Plan box reliably enters 30-minute idle auto-pause with zero cooldown instead of hitting `max-run` penalties.
5. As Neeko's owner, I want all third-party long-lived credentials strictly isolated across three clear tiers — HTTPS 443 API keys (`NEEKO_LLM_API_KEY`, `NEEKO_GITHUB_TOKEN`) in InstaBox Org Secrets, non-HTTPS/channel/owner credentials (Feishu App credentials, IMAP/SMTP, Telegram, Bark, `INSTABOX_API_KEY`, `NEEKO_OWNER_ACCESS_TOKEN`) solely in `apps/gateway`, and only a rotatable internal shared token (`NEEKO_INTERNAL_TOKEN`) in Brain's `chmod 600` runtime env — so that no third-party raw secret ever touches the VM disk or snapshots.
6. As Neeko's owner, I want `apps/brain` to support any OpenAI-compatible LLM endpoint via native `fetch` (zero AI vendor SDKs) with a simple single-model default and an optional separate model override for the Persona brain, plus ready-to-fill `.env.example` templates for OpenRouter, DeepSeek, and Gemini OpenAI-compatible endpoints, so that I can switch models freely without vendor lock-in.
7. As Neeko's owner, I want `OpenAICompatibleProvider` to tolerate endpoints that do not support strict `json_schema` by extracting JSON from Markdown fences, validating with Zod, automatically retrying once with a compact repair hint, and falling back safely to guardrail templates if validation or network fails, so that Neeko never crashes or leaks raw JSON to me.
8. As Neeko's owner, I want hard runtime guardrails on LLM usage — a persistent daily token budget (default `200,000` tokens/day), at most `4` tool-calling turns per event, and a `30s` per-request timeout — so that a runaway loop or noisy external source can never blow up my API bill.
9. As Neeko's owner, I want `apps/brain` to dynamically load `soul/SOUL.md` at runtime and strictly enforce ADR-005 (Tool Brain only runs tools and emits calm structured `ToolFact[]`, never speaking directly to me; Persona Brain transforms facts + mood + `SOUL.md` + recent dialogue + `past_messages` into Neeko's natural voice), so that real tools never turn Neeko into a robotic customer-support assistant.
10. As Neeko's owner, I want Brain to retain a bounded short-term IM conversation history (e.g., recent 12 turns in SQLite) alongside durable `packages/memory` notes, so that multi-turn IM chats (Feishu / Telegram) with Neeko feel continuous and contextual.
11. As Neeko's owner, I want nightly Dreaming to run against the real `ReasoningModelProvider` with optional `soul/SOUL.md` voice guidance and the existing `user_notes` index summary (while keeping offline `StubReasoningProvider` tests 100% green), so that daily diaries sound like Neeko and note updates reuse consistent slugs without duplicates.
12. As Neeko's owner, I want to keep `StubReasoningProvider` and `StubPersonaProvider` seamlessly selectable via config (and default in tests/offline mode), so that CI and local offline development remain 100% deterministic with zero API keys or network calls.
13. As Neeko's owner, I want to chat privately with Neeko primarily via a Feishu (Lark) self-built app using WebSocket long connection on my iPhone (working smoothly in mainland China without VPN or public callback domains), with strict single-owner enforcement (`FEISHU_ALLOWED_OPEN_ID`, `p2p` private chats only) that silently drops and audits any message or button press from anyone else.
14. As Neeko's owner, I want `apps/gateway` to also support optional `TelegramChannelAdapter` (public HTTPS Webhook verified with `X-Telegram-Bot-Api-Secret-Token` + local Long Polling + `HTTPS_PROXY` + `TELEGRAM_ALLOWED_USER_ID`) and optional `BarkChannelAdapter` (`BARK_PUSH_URL` custom-ringtone iOS push), each independently toggleable via environment variables without breaking other enabled channels.
15. As Neeko's owner, I want pending `DeferredApproval` requests to fan out to all enabled IM channels (Feishu Interactive Cards, optional Telegram Inline Keyboard cards) simultaneously with my 3D Room, and when I approve or reject on ANY channel (Feishu, Telegram, or 3D Room) or when an approval expires, every enabled channel automatically updates its card in place to remove buttons and display the final outcome.
16. As Neeko's owner, I want proactive `call_invite` messages to reach all enabled IM/push channels (Feishu card, optional Telegram message, optional Bark custom-ringtone alert) with a direct deep-link to my 3D PWA Room (`?callId=...`, containing zero secret tokens), so that Neeko can reliably reach out to me on iPhone.
17. As Neeko's owner, I want four consistent owner-only slash commands (`/status`, `/approvals`, `/dream`, `/call`) across my enabled IM channels (Feishu & optional Telegram) so that I can inspect Neeko's cloud/mood/token-budget status, re-display pending approvals, trigger an idempotent Dreaming pass, or test a call invite directly from chat.
18. As Neeko's owner, I want `apps/gateway` to serve the built `apps/client` 3D PWA statically from the same origin and protect all `/api/*` and `/ws` endpoints in production with a fail-closed single-owner HttpOnly HMAC Session Cookie (unlocked once on my iPhone via a clean passphrase gate), while keeping local development frictionless when unconfigured.
19. As Neeko's owner, I want every Cookie-authenticated write route (`POST`/`PUT`/`PATCH`/`DELETE /api/*`) to verify same-origin `Origin` or require a custom `X-Neeko-Client: 1` header (automatically sent by `apps/client`), and I want `/api/events/simulate` and `/api/debug/*` disabled by default in production unless explicitly opted in, so that public deployment is hardened against CSRF and unauthorized probing.
20. As Neeko's owner, I want Neeko to read my GitHub repositories, recent commits, issues/PRs, and Actions CI failure summaries automatically (via InstaBox Org Secret locked to `api.github.com`), while requiring `DeferredApproval` (and repo allowlist verification) for creating issues or commenting on issues/PRs, and strictly forbidding real code writes or PR merges in Step 4.
21. As Neeko's owner, I want Neeko to inspect my recent/unread inbox summaries and filter high-priority VIP emails via a Gateway IMAP/SMTP credential proxy (with `/api/webhooks/email` also preserved), while strictly requiring `DeferredApproval` for sending/replying to plain-text emails (max 3 recipients, no attachments) plus an independent hard hourly send rate limit (default 5 emails/hour) enforced in Gateway.
22. As Neeko's owner, I want Neeko to check the uptime/status of my configured personal websites (`NEEKO_WATCH_URLS`), fetch and summarize public web pages through strict SSRF protections (blocking private/loopback/link-local/cloud-metadata IPv4 & IPv6 addresses across DNS resolution and redirects), and check local weather and time via keyless Open-Meteo.
23. As Neeko's owner, I want Neeko to maintain collaborative drafts and personal notes inside `/data/neeko/workspace` using Auto Mode tools restricted strictly by `realpath` sandbox checks, text-only extensions (`.md`, `.txt`, `.json`), per-file size cap (`256KB`), and total file count cap (`100`), so that she has a useful scratchpad without risking path traversal or filling `/data`.
24. As Neeko's owner, I want every piece of external data fetched from GitHub, Email, or Websites to be forced to `untrusted`, wrapped in randomized Nonce delimiters, and scanned for prompt injection — hard-blocking any write-action proposal in the same turn and alerting me immediately if injection is detected.
25. As Neeko's owner, I want daytime routine patrols to stay completely silent (`silent_log`) when nothing notable or urgent has happened, only messaging me on my enabled IM channels (Feishu / optional Telegram) for genuine events (new CI failure, website outage, VIP high-priority email, security alert, or replies to my own chat), so that Neeko feels thoughtful and never spams me.

---

## Implementation Decisions

### 1. Monorepo 包边界与新增依赖红线

严格延续 [ADR-003](../ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md) 与 Step 3 包边界，全仓严禁引入任何 AI 厂商 SDK（OpenAI / Anthropic / Gemini SDK）或原生 C++ (`node-gyp`) 依赖：

- **`packages/protocol`**：零网络 I/O、零第三方 SDK，仅依赖 `zod`。
- **`packages/memory`**：零网络 I/O、零 AI SDK，仅依赖 `@neeko/protocol`、`zod` 与 Node 内置模块；保持 Step 3 全部离线单测 100% 向后兼容。
- **`apps/brain`**：仅依赖 `@neeko/protocol`、`@neeko/memory`、`zod` 与 Node 22 内置模块（`node:sqlite`、`node:http`、`node:crypto`、`node:dns/promises`、`node:fs/promises`、原生 `fetch`）。所有 OpenAI-compatible 调用、GitHub REST API、Open-Meteo、SSRF 安全网页抓取与 Gateway 内部代理调用均基于原生 `fetch`。
- **`apps/gateway`**：依赖 `@neeko/protocol`、`zod`、`ws` 与 Node 22 内置模块；飞书主通道允许引入飞书官方纯 JS SDK `@larksuiteoapi/node-sdk`（WebSocket 长连接与 OpenAPI，零原生 C++ 编译依赖），并封装在可注入 `FeishuTransport` 接口之后确保离线零网络单测；对外 HTTP 请求（Telegram / Bark / InstaBox API）支持 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`（通过轻量代理 dispatcher 如 `undici` 的 `EnvHttpProxyAgent` 或 Node 22 原生 env proxy 适配，确保 Windows 与 Linux 行为一致）；邮箱 IMAP/SMTP 凭证代理层引入纯 JS 零原生编译依赖的客户端库（如 `imapflow` + `nodemailer`），并封装在可注入 `EmailTransport` 接口之后，确保测试零真实网络连接。
- **`apps/client`**：零 AI SDK、零密钥存储；仅扩展同源请求头（`X-Neeko-Client: 1`）与极简公网单主人解锁门禁 UI，离线无后端时维持 Step 2 静默降级体验。
- **`scripts/`**：新增 `deploy-instabox` 部署与环境验证脚本（`pnpm deploy:brain`）与云端初始化检查清单，归入根 `tsconfig.scripts.json` 类型检查门禁。

---

### 2. `packages/protocol` 契约增量扩展

所有新增跨进程/跨端结构统一在 `packages/protocol` 以 Zod 定义并导出：

1. **云端唤醒与冷却契约**：
   - 新增 `BrainWakeStateSchema = z.enum(['awake', 'waking', 'paused', 'cooldown', 'unreachable'])` 与 `BrainWakeStatusSchema`（`state`, `cooldownUntil?`, `retryAfterSeconds?`, `message?`）。
   - 保留 `BrainWakeController.ensureAwake(): Promise<void>` 并增补可选 `getStatus?(): Promise<BrainWakeStatus>`；约定命中 InstaBox `409 machine_cooldown` 时抛出结构化可判定的 `BrainCooldownError`（携带 `cooldownUntil` 与 `retryAfterSeconds`），便于 Gateway 立即向飞书/Telegram/前端输出优雅冷却提示。
2. **多通道审批终态同步契约**：
   - 在 `ChannelAdapter` 接口增补可选方法 `updateApprovalCard?(approval: DeferredApproval): Promise<ChannelDeliveryResult>`，使审批在任一端（3D 房间、飞书或 Telegram）终结或超时过期后，Gateway 能统一同步更新外部 IM 卡片并移除交互按钮。
3. **运行态健康探针与预算摘要契约**：
   - 新增 `BrainHealthStatusSchema`（`ok`, `service`, `dataDirWritable`, `providerId`, `dailyTokenUsage`, `dailyTokenBudget`, `budgetExhausted`, `envReady: { llmKeyPresent, githubTokenPresent, soulLoaded }`）。**铁律**：`envReady` 严格仅输出布尔存在性，严禁回传或记录任何密钥或占位符文本。
   - 扩展 `MemorySummarySchema`（或伴生运行摘要字段）支持暴露只读的 `dailyTokenUsage` / `dailyTokenBudget` 供 `/status` 展示。
4. **Gateway 邮箱凭证代理内部契约**：
   - 新增 `EmailMessageSummarySchema`（`uid`, `messageId`, `from`, `to`, `subject`, `date`, `snippet`, `unread`, `isVip`）、`EmailMessageDetailSchema`（含 `textBody`，上限截断 `8KB`）。
   - 新增 `EmailProxyListRequestSchema` / `EmailProxyReadRequestSchema` / `EmailProxySendRequestSchema`（强制要求非空 `approvalId`、`to` 数组长度为 `1..3`、纯文本 `subject` 与 `body`、可选 `inReplyTo`，**禁止附件字段**）。
5. **公网单主人鉴权契约**：
   - 新增 `OwnerLoginRequestSchema`（`token`）与 `AuthStatusSchema`（`authenticated`, `authRequired`, `debugRoutesEnabled`）。
6. **对话与巡检脉冲事件 Payload 约定**：
   - 标准化 `source: 'user_im'` 事件 Payload（`channelId`, `externalUserId`, `externalMessageId`, `text`, `command?`）及 `source: 'timer'` 脉冲巡检 Payload（`kind: 'gateway_patrol'`, `scopes: ('github' | 'email' | 'website')[]`）。

---

### 3. 通用 OpenAI-Compatible 双脑适配层、动态 `SOUL.md` 与预算护栏

1. **Provider-Agnostic `OpenAICompatibleProvider`（`apps/brain`）**：
   - 基于 Node 22 原生 `fetch` 调用标准 OpenAI-compatible Chat Completions 接口（`POST ${baseUrl}/chat/completions`），同时适配 `ReasoningModelProvider` 与 `PersonaExpressionProvider`：
     - **单/双模型灵活配置**：默认读取 `NEEKO_LLM_BASE_URL`、`NEEKO_LLM_API_KEY`、`NEEKO_LLM_MODEL`；若配置了 `NEEKO_PERSONA_MODEL`（及可选 `NEEKO_PERSONA_BASE_URL` / `NEEKO_PERSONA_API_KEY`），人格脑自动使用独立模型参数，未配置时共享主模型。
     - **零密钥 / 离线安全回退**：当 `NEEKO_PROVIDER_MODE=stub` 或未配置 `NEEKO_LLM_API_KEY`（非生产默认）时，自动回退 Step 3 的 `StubReasoningProvider` 与 `StubPersonaProvider`，确保离线 CI 与本地单测零网络依赖。
     - **JSON / 结构化输出降级容错**：
       - 支持通过 `NEEKO_LLM_JSON_MODE`（`auto | json_object | prompt_only`，默认 `auto`）控制是否发送 `response_format: { type: 'json_object' }`；若上游返回 `400` 提示不支持 `response_format`，自动降级为纯提示词 JSON 模式重试；
       - 响应解析器自动兼容纯 JSON、Markdown ` ```json ... ``` ` 代码块及前后多余说明文本（定位首个平衡 JSON 对象），并严格交由传入的 `Zod` Schema 校验；
       - 若首轮解析或 `Zod` 校验失败，自动附带精简 Schema 错误摘要**重试 1 次**；若第 2 次仍失败，抛出受控解析错误并由上层 `expressWithGuardrails` / 工具环安全降级至确定性模板，绝不向主人输出原始 JSON 或崩溃。
     - **超时与工具调用护栏**：单次 HTTP 请求硬超时 `30s`（`AbortSignal.timeout(30_000)`）；工具调用循环硬上限 `4` 轮（`NEEKO_MAX_TOOL_TURNS=4`）。
2. **持久化日级 Token 预算硬熔断**：
   - 在 SQLite `system_state` 持久化当日（按 `NEEKO_TIMEZONE` 本地自然日 `YYYY-MM-DD` 滚动归零）的 `inputTokens`、`outputTokens` 与请求次数；
   - 默认预算上限 `NEEKO_DAILY_TOKEN_BUDGET=200000`（`input + output` 总计）；每次调用 LLM 前先校验余额，超限即触发熔断——跳过外部 LLM 调用，仅记录事实并以 Neeko 口吻安全模板提醒主人今日额度已用完（零静默烧钱）。
3. **严格 ADR-005 双脑解耦流水线与短期对话记忆**：
   - **短期对话表（SQLite `conversation_turns`）**：通过 `PRAGMA user_version` 迁移新增 `conversation_turns`（`id, role, channel, content, created_at`，保留有界最近记录如 `100` 条），为多轮 IM 私聊（飞书 / Telegram）提供连贯上下文。
   - **动态灵魂加载器**：启动时及按需读取 `soul/SOUL.md`（路径支持 `NEEKO_SOUL_PATH` 覆盖，默认从仓库/部署根 `soul/SOUL.md` 加载），与 `memory/user_rules.md` 合并作为人格边界输入（修复 Step 3 中 `soulExcerpt` 仅传 `user_rules.md` 的占位行为）。
   - **阶段 A — 工具脑（`ReasoningModelProvider.generateWithTools`）**：
     - 仅注入客观事实采集系统指令、`user_rules.md`、命中的 `user_notes` 摘要、最近 `12` 轮对话上下文与已注册工具 Schema（绝不注入角色扮演长提示词）；
     - 最多循环 `4` 轮：
       - 只读工具立即执行；凡来自 `github`/`email`/`website` 的返回内容立即经随机 Nonce `wrapUntrustedData()` 包裹并过 `scanPromptInjection()` 扫描；
       - 一旦工具脑提出任何 `requiresApproval: true` 写操作，**立即挂起绝不执行**；若本轮任意工具结果或输入事件已置 `injectionSuspected === true`，**强行阻断该写提案**并生成高危安全告警 `ToolFact`；否则将冻结参数写入 SQLite `deferred_approvals`（`pending`）并记录 `task_progress/`；
     - 阶段结束仅产出冷静结构化的 `ToolFact[]`，**工具脑产生的自由文本严禁直接发往 Outbox**。
   - **阶段 B — 人格脑（`PersonaExpressionProvider`）**：
     - 输入：`soul/SOUL.md` + `user_rules.md` + 当前 `EmotionState` + `past_messages`（防复读）+ 最近 `6` 轮对话片段 + `ToolFact[]` + `pendingApproval`；
     - 经 `expressWithGuardrails` 校验 Schema 与客服禁语黑名单，产出最终口吻鲜活的 `utterance`、`avatarCommand`、`channel`、`priority` 与 `suggestedMoment`；纯日常闲聊（无工具调用）同样经人格脑收口演绎，确保一致的人格温度。
4. **夜间 Dreaming 真实化升级（`packages/memory` + `apps/brain`）**：
   - `runNightlyDreaming` 增补可选参数 `soulExcerpt?: string` 与 `existingNoteSummaries?: readonly { slug: string; title: string; tags: readonly string[] }[]`（缺省时不改变 Step 3 既有行为，保证旧单测零破坏）；
   - Brain 调用 Dreaming 时注入 `soul/SOUL.md` 摘要与当前 `user_notes/_index.json` 列表，使真实 LLM 产出的每日观察日记符合 Neeko 性格，且优先更新已有笔记 slug 而非反复新建重复主题文件。
5. **三套默认兼容端点配置样例**：
   - 在仓库根 `.env.example`（及部署说明）中预置 **OpenRouter**、**DeepSeek**、**Gemini OpenAI-compatible** 三套清晰的注释模板（含推荐 Base URL、对应 InstaBox Org Secret 允许 Host 与示例模型名），绝不包含真实密钥。

---

### 4. 真实信息源与零信任安全工具箱

`apps/brain` 将 Step 3 的单类 `BuiltinActionRegistry` 扩展为支持多 `ActionPlugin` 组合的 `CompositeActionRegistry`（保留 Step 3 离线模拟场景兼容），并落地 4 组真实能力插件：

1. **GitHub 插件（`github.*`，`apps/brain`）**：
   - **凭证边界**：读取环境变量 `NEEKO_GITHUB_TOKEN`（生产环境由 InstaBox Org Secret 注入占位符，代理严格锁定出站 Host 仅允许 `api.github.com`）；
   - **仓库白名单**：通过 `NEEKO_GITHUB_ALLOWED_REPOS`（逗号分隔 `owner/repo`，大小写规范化）约束范围；所有写操作**必须**命中白名单，未命中直接拒绝；
   - **只读工具（Auto Mode）**：
     - `github.list_repos`：列出认证账号下近期活跃仓库摘要；
     - `github.list_commits`：查询指定仓库近期提交记录；
     - `github.list_issues_prs`：查询指定仓库开放的 Issues 与 Pull Requests 摘要；
     - `github.read_issue_pr`：读取单条 Issue/PR 详情与最近评论（正文与评论强制截断并走 `untrusted` + 注入扫描）；
     - `github.inspect_ci`：查询指定仓库最新 GitHub Actions Workflow Runs、失败 Job 列表及截断的错误步骤摘要；
   - **写工具（强制 `DeferredApproval` + 仓库白名单）**：
     - `github.create_issue`（冻结 `repo`、`title`、`body`、`labels?`）；
     - `github.comment_issue_pr`（冻结 `repo`、`issueNumber`、`body`）；
   - **Step 4 明确禁用项**：真实 GitHub 插件**不实现也不开放**代码写入（Contents write）、分支删除或 `merge_pr` 执行（原 `github.merge_pr` 仅留于离线模拟 Stub）。
2. **邮箱插件（`email.*`，`apps/brain`）+ Gateway 邮箱凭证代理（`apps/gateway`）**：
   - **零明文落盘隔离**：IMAP/SMTP 应用专用密码（`NEEKO_IMAP_*`、`NEEKO_SMTP_*`）严格只存在于 `apps/gateway` 外部环境变量中，绝不进入 InstaBox VM；
   - **Gateway 内部代理路由**（均要求 `X-Neeko-Internal-Token`）：
     - `POST /internal/proxy/email/list`：拉取 `INBOX` 最近/未读邮件头与前 `500` 字纯文本摘要（剥离 HTML 标签与脚本，不下载附件），根据 `NEEKO_VIP_EMAIL_SENDERS`（逗号分隔邮箱/域名）与高优关键词标记 `isVip`；
     - `POST /internal/proxy/email/read`：按 `uid` 拉取单封纯文本正文（硬截断 `8KB`，自动剥离 HTML/附件）；
     - `POST /internal/proxy/email/send`：执行已批准的纯文本发信/回复；强制校验非空 `approvalId`、收件人数 `1..3`、无附件，并在 Gateway 侧强制实施**基于可注入 `Clock` 的滚动 1 小时发信频控**（默认上限 `NEEKO_EMAIL_SEND_HOURLY_LIMIT=5`，超限返回 `429` 拒绝执行）；
   - **Brain 工具封装**：
     - 只读（Auto Mode）：`email.list_recent`、`email.read_message`（结果强制 `untrusted` + Nonce 隔离 + 注入扫描）；
     - 写操作（强制 `DeferredApproval`）：`email.send`（审批单摘要与详情完整呈现收件人、主题与正文预览，批准后由 Brain 凭冻结参数 + `approvalId` 调用 Gateway 代理发信）；
   - **被动 Webhook 兼容**：保留 `POST /api/webhooks/email`（可选配置 `NEEKO_EMAIL_WEBHOOK_SECRET` 验签），可随时叠加邮件转发规则。
3. **个人网站探活、安全网页抓取与天气时间插件（`web.*` / `env.*`，`apps/brain`）**：
   - **`web.check_sites`（Auto Mode）**：批量探活环境变量 `NEEKO_WATCH_URLS` 列表，返回各站点 HTTP 状态码、响应耗时（ms）与页面标题（超 `10s` 标超时异常），用于巡检宕机告警；
   - **`web.fetch_summary`（Auto Mode，严格 SSRF 防护）**：
     - 仅允许 `http:` / `https:` 协议，拒绝含内嵌账号密码的 URL；
     - 请求前及**每一次 HTTP 重定向后（上限 `3` 次）**强制通过 `dns.lookup(host, { all: true })` 校验目标主机返回的全部 IPv4/IPv6 记录，只要命中任一非公网地址即拦截：IPv4 `0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`、`127.0.0.0/8`、`169.254.0.0/16`（云元数据）、`172.16.0.0/12`、`192.168.0.0/16`、`224.0.0.0/4` 及 IPv6 `::1`、`::`、`fc00::/7`、`fe80::/10`、IPv4-mapped 私网地址；
     - 响应体硬上限 `512KB`、超时 `10s`，提取清洗后的纯文本摘要，强制标记 `untrusted` 并过注入扫描；
   - **`env.get_weather_time`（Auto Mode）**：免 API Key 调用 Open-Meteo 实时天气接口（按 `NEEKO_CITY_NAME`、`NEEKO_LAT`、`NEEKO_LON`、`NEEKO_TIMEZONE` 配置，默认 `Asia/Shanghai`），输出当前当地时间与简明天气状况。
4. **受限个人笔记插件（`workspace.*`，`apps/brain`）**：
   - 锚定目录 `/data/neeko/workspace`（本地开发为 `${NEEKO_DATA_DIR}/workspace`）；
   - 工具清单（Auto Mode 沙箱放行）：`workspace.list_notes`、`workspace.read_note`、`workspace.write_note`；
   - **沙箱铁律**：所有相对路径拒绝 `..` 与绝对路径，并对父目录及目标文件执行 `fs.realpath` 校验确保真实路径严格位于工作区根目录之内（彻底阻断 symlink 越界）；仅允许 `.md`、`.txt`、`.json` 扩展名；单文件上限 `256KB`；工作区总文件数上限 `100`；沿用原子写盘原语防止半写损坏；与 `packages/memory/user_notes/` 职责清晰分离。

---

### 5. 多通道 IM 共生（飞书主通道 + 可选 Telegram + 可选 Bark）与统一同步消卡（`apps/gateway`）

1. **`FeishuChannelAdapter`（主通道，实现 `ChannelAdapter`）**：
   - **长连接与可测试抽象**：基于可注入 `FeishuTransport` 接口封装（生产对接飞书官方纯 JS SDK `@larksuiteoapi/node-sdk` 的 WebSocket 长连接模式，免公网回调域名与备案，国内 iPhone 免翻墙直连），离线测试零真实网络调用；
   - **凭证边界**：`FEISHU_APP_ID`、`FEISHU_APP_SECRET` 严格仅驻留 `apps/gateway` 外部环境变量（永不进 InstaBox VM）；
   - **单主人硬锁**：强制校验 `FEISHU_ALLOWED_OPEN_ID`，仅处理该主人的私聊（`chat_type === 'p2p'`）文本消息与交互卡片按钮回调；任何其他用户或群聊消息一律静默丢弃并写脱敏审计日志；
   - **双向审批消卡**：收到 Brain `pending` 审批单后发送飞书交互卡片（Interactive Card，含风险等级配色头、动作类型、目标、摘要、正文预览与 `✅ 批准` / `❌ 拒绝` 按钮，回调载荷仅携带紧凑 `approvalId` + `decision`，绝不回传动作参数）；任一端（飞书 / 3D 房间 / Telegram）完成拍板或超时过期后，经 `updateApprovalCard()` 原地更新飞书卡片展示终态并移除交互按钮；
   - **主动来电、冷却提示与快捷指令**：收到 `call.invited` 时发送附带 `https://<NEEKO_PUBLIC_ORIGIN>/?callId=<callId>` 深链按钮的交互卡片（严禁拼入任何密钥）；遇到 `BrainCooldownError` 立即返回 Neeko 风格冷却提示；支持 `/status`、`/approvals`、`/dream`、`/call` 四个单主人快捷指令。
2. **`TelegramChannelAdapter`（可选通道，实现 `ChannelAdapter`）**：
   - **代理与密钥隔离**：`TELEGRAM_BOT_TOKEN` 仅存在于 `apps/gateway`（未配置 Token 时自动跳过启用）；所有请求 `https://api.telegram.org` 自动经 Gateway 的 `HTTPS_PROXY`-aware HTTP 客户端发出；
   - **单主人硬锁**：强制要求 `TELEGRAM_ALLOWED_USER_ID`（纯数字用户 ID）；仅处理来自该 ID 的私聊消息（`chat.type === 'private'`）与按钮回调（`callback_query.from.id`）；其余用户、群聊、频道消息一律静默忽略并写脱敏审计日志；
   - **Webhook / Long Polling 双模切换**：公网模式（`TELEGRAM_MODE=webhook`）挂载 `POST /api/channels/telegram/webhook` 并用 `timingSafeEqual` 校验 `X-Telegram-Bot-Api-Secret-Token`；本地过渡模式（`TELEGRAM_MODE=polling`）启动后台 `getUpdates` 长轮询循环（含退避重连与优雅停机 `AbortController`）；
   - **完整交互能力**：支持私聊 `typing` 反馈、`BrainCooldownError` 冷却提示、Inline Keyboard 审批卡 + `answerCallbackQuery` + `updateApprovalCard()` 原地 `editMessageText` 移除按钮、带 3D 深链的 `call_invite` 卡片以及 `/status`、`/approvals`、`/dream`、`/call` 四个快捷指令。
3. **`BarkChannelAdapter`（可选强提醒，实现 `ChannelAdapter`）**：
   - 当配置了 `BARK_PUSH_URL` 时，针对 `call_invite` 与 `urgent` 消息并行发送带自定义铃声与同源 3D 房间深链（不含任何密钥）的 iOS Bark 通知；未配置时静默跳过。
4. **多通道统一广播与审批同步路由（`ChannelHub`）**：
   - 按环境变量独立启停飞书 / Telegram / Bark 任意组合（例如飞书单通道、飞书 + Bark、飞书 + Telegram + Bark，或全部未配置仅服务 3D Web/WS）；
   - 收到 Brain 推送的 `outbox.message`、`approval.updated`、`call.invited` 后向全部已启用且支持该通道类型的 `ChannelAdapter` 扇出分发，并按 `approvalId → Map<channelId, externalMessageRef>` 追踪各通道卡片引用；当任一端（飞书 / Telegram / 3D 房间）拍板或审批过期，统一通知所有已启用通道原地消卡并广播 3D 前端 WS。
5. **Webhook 源验签加固**：
   - `POST /api/webhooks/github` 配置 `NEEKO_GITHUB_WEBHOOK_SECRET` 后强制校验 `X-Hub-Signature-256`（对原始请求体字节流计算 HMAC-SHA256 + `timingSafeEqual`）；`POST /api/webhooks/email` 配置 `NEEKO_EMAIL_WEBHOOK_SECRET` 后强制校验签名头；未通过一律返回 `401/403`。

---

### 6. 公网单主人鉴权、CSRF 防护与 3D 前端一体化托管

1. **单主人 HttpOnly Session Cookie（`apps/gateway`）**：
   - **Fail-Closed 策略**：当 `NODE_ENV === 'production'` 时，若未配置长度达标（如 `>= 24` 字符）的 `NEEKO_OWNER_ACCESS_TOKEN`，Gateway 启动直接抛错拒绝监听；开发态未配置时保持免登录，不影响 `pnpm dev:live`；
   - **登录与会话签发**：
     - `POST /api/auth/login`：接受 `{ token }`，经 SHA-256 + `timingSafeEqual` 比对（并内置基于 IP 的轻量登录失败限流，如 15 分钟内最多 10 次失败），校验通过后签发自包含无状态 HMAC-SHA256 令牌（`payload = { sub: 'owner', iat, exp }`，默认有效期 30 天），以 `Set-Cookie: neeko_session=<signed>; HttpOnly; Path=/; SameSite=Lax`（HTTPS/生产附 `Secure`）写回；
     - `POST /api/auth/logout`：清除 Cookie；
     - `GET /api/auth/me`：返回 `{ authenticated, authRequired, debugRoutesEnabled }`；
   - **全接口与 WS 守门**：
     - 免 Cookie 白名单仅限：`GET /api/health`（未鉴权时仅返回 `{ ok: true }`，不暴露 `brainReachable` 或内部 epoch）、`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/channels/telegram/webhook`（独立 Secret Token 验签）、`POST /api/webhooks/:source`（独立源验签）以及静态登录页资源；
     - 所有其余 `/api/*` 与 `/ws` HTTP Upgrade 握手均必须携带有效 `neeko_session` Cookie，未通过返回 `401` 或在 Upgrade 阶段返回 `401 Unauthorized` 并销毁 Socket（严禁接受 URL Query 里的密钥）；
   - **CSRF 硬防护（Q9 强化）**：
     - 所有经 Cookie 鉴权的写接口（`POST`、`PUT`、`PATCH`、`DELETE` 下的 `/api/*`，含 `/api/auth/logout`）在通过 Cookie 校验后，**强制执行 CSRF 守卫**：
       1. 若请求带有 `Origin` 头，则必须严格匹配当前服务预期源（`NEEKO_PUBLIC_ORIGIN` 或同源 `Host`），否则直接 `403 Forbidden`；
       2. 同时要求满足 **同源 `Origin` 存在且匹配** 或 **携带自定义头 `X-Neeko-Client: 1`**（由于跨站表单与简单 CORS 请求无法伪造自定义头，双保险阻断 CSRF）；
   - **生产环境调试路由锁死**：
     - `/api/events/simulate`、`/api/debug/emotion`、`/api/debug/dreaming` 在 `NODE_ENV === 'production'` 下默认返回 `403 Forbidden`，仅当显式设置 `NEEKO_ENABLE_DEBUG_ROUTES=true` 且通过主人鉴权 + CSRF 校验后开放。
2. **静态 3D 前端托管与客户端最小改造（`apps/gateway` + `apps/client`）**：
   - `apps/gateway` 支持 `NEEKO_CLIENT_DIST_DIR`（默认探测构建产物目录），以同源静态文件服务器托管 3D PWA（严格校验 `path.resolve` 防越界，明确映射关键 MIME 类型：`.vrm` → `model/gltf-binary`、`.webmanifest` → `application/manifest+json`、`.svg` → `image/svg+xml` 及 `.js`/`.css`/`.html`/`.png`/`.wasm` 与缓存头，未知非 `/api` 非 `/ws` 路径回退 `index.html`）；
   - `apps/client`：
     - 所有发往 `/api/*` 的 `fetch` 请求统一携带 `X-Neeko-Client: 1` 与 `credentials: 'same-origin'`；
     - 启动探活 `/api/auth/me`：若返回 `authRequired: true && authenticated: false`，展示极简磨砂口令解锁卡片（提交 `POST /api/auth/login` 成功后立即建立 `/ws` 并在地址栏保留 `?callId=` 上下文）；若请求网络不可达（无后端本地启动），仍按 Step 3 逻辑静默进入 Step 2 纯离线 3D 体验。

---

### 7. InstaBox 云端安家、防冷却调度、三层凭证与一键部署

1. **`InstaBoxWakeController`（`apps/gateway`）**：
   - 通过环境变量 `NEEKO_WAKE_MODE=local | instabox` 切换（默认 `local` 保持本地联调零侵入）；
   - `instabox` 模式下配置 `NEEKO_INSTABOX_MACHINE_ID`（或名称）、`INSTABOX_API_KEY`（最小范围 `machines:read,machines:write`）与 `NEEKO_BRAIN_URL`（`instabox port publish` 获得的 HTTPS Public URL）；
   - `ensureAwake()` 合并并发调用（单飞 In-flight Promise 避免惊群），先检查缓存的短时活跃窗口（如刚成功通信 `< 15s` 直接放行），否则尝试唤醒：优先通过 Public Port 健康探测或 InstaBox Wake API (`POST /v1/machines/{id}/wake`) 触发秒级唤醒并轮询等待就绪（超时上限如 `20s`）；若收到 `409 machine_cooldown`，解析 `Retry-After` / `cooldownUntil` 缓存冷却截止时间并立即抛出 `BrainCooldownError`，冷却期内短路返回避免无效轰炸。
2. **防 `max-run` 冷却调度拓扑（`apps/gateway` + `apps/brain`）**：
   - **Gateway 脉冲巡检调度器（`GatewayPatrolScheduler`）**：
     - 注入 `Clock` 与 `NEEKO_TIMEZONE`（默认 `Asia/Shanghai`）；
     - 巡检间隔通过 `NEEKO_PATROL_INTERVAL_MINUTES` 配置，**代码层面强制钳位下限 `>= 45` 分钟（默认 `60` 分钟）**；
     - 仅在活跃时段（`07:00–24:00`）按间隔向 Brain 投递 `gateway_patrol` 脉冲事件（依次执行 GitHub 增量巡检、VIP 邮件摘要、监控网站探活）；若三者均无新增异常/高优事件，Brain 仅写 `silent_log` 不打扰主人；
     - 深夜时段（`00:00–07:00`）**严格停发一切常规巡检**，仅在 `04:00` 触发 1 次夜间 Dreaming 脉冲（写日记静默落库）；
   - **Brain 云端省电静默模式（`NEEKO_CLOUD_SLEEP_MODE=true`）**：
     - 相比本地开发 2 秒高频 `setInterval`，云端模式下 Brain 仅在有待处理事件、活跃 `call_invite` 或到期 `follow_up` 时激活短周期调度，并在队列完全空闲时停止高频轮询（等待下一次 Gateway HTTP 唤醒请求），确保每次干完活后 CPU 迅速归零，稳定凑满 30 分钟空闲自然 Pause（零冷却）。
3. **三层凭证落位矩阵与 `systemd` Org Secrets 继承保障（Q12 强化）**：
   - **Layer 1 · InstaBox Org Secrets**（VM 内仅见 `ibsec_...` 占位符，代理锁定精确 Host）：
     - `NEEKO_LLM_API_KEY`（限所选 LLM API Host）
     - `NEEKO_GITHUB_TOKEN`（限 `api.github.com`）
   - **Layer 2 · `apps/gateway` 外部环境变量**（永不进入 InstaBox VM）：
     - `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ALLOWED_OPEN_ID`、`TELEGRAM_BOT_TOKEN`、`TELEGRAM_ALLOWED_USER_ID`、`TELEGRAM_WEBHOOK_SECRET`、`BARK_PUSH_URL`、`NEEKO_IMAP_*`、`NEEKO_SMTP_*`、`INSTABOX_API_KEY`、`NEEKO_OWNER_ACCESS_TOKEN`、`NEEKO_GITHUB_WEBHOOK_SECRET`、`NEEKO_EMAIL_WEBHOOK_SECRET`
   - **Layer 3 · Brain `/data/neeko/runtime.env`（`chmod 600`）**：
     - 仅存放可随时轮换的内网互信 `NEEKO_INTERNAL_TOKEN` 及非敏感运行配置（`NODE_ENV=production`、`NEEKO_DATA_DIR=/data/neeko`、`NEEKO_BRAIN_HOST=0.0.0.0`、`NEEKO_BRAIN_PORT=4101`、`NEEKO_GATEWAY_URL`、`NEEKO_CLOUD_SLEEP_MODE=true`、`NEEKO_LLM_BASE_URL`、`NEEKO_LLM_MODEL`、`NEEKO_GITHUB_ALLOWED_REPOS`、`NEEKO_WATCH_URLS`、`NEEKO_TIMEZONE` 等），**严禁存放任何第三方长期凭证**；
   - **`systemd` 继承 Org Secrets 与代理环境硬保障**：
     - `neeko-brain.service` 使用 `EnvironmentFile=/data/neeko/runtime.env` 并通过登录 Shell 启动（`ExecStart=/bin/bash -lc 'exec node ...'`），确保自动加载 `/etc/profile` 与 `/etc/profile.d/*.sh` 中 InstaBox 注入的 Org Secrets 占位符（`NEEKO_LLM_API_KEY`、`NEEKO_GITHUB_TOKEN`）以及 HTTPS 代理/信任根证书变量（`HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`）；
     - 若某些 InstaBox 环境文件位于托管路径且未由 `/etc/profile.d` 导出，启动包装脚本显式按需 `source` 系统环境配置，且**严禁打印任何环境变量值到日志或 stdout**；
     - `scripts/deploy-instabox.ts`（`pnpm deploy:brain`）执行完整闭环：① 本地校验并生成精简部署包（强制排除 `node_modules`、`.git`、`.env*`、`data/`、`apps/client/dist`）；② `instabox push` 至 `/data/neeko/app`；③ 远程 `pnpm install --frozen-lockfile --prod`；④ 安装/刷新 `neeko-brain.service` 并触发 `instabox secrets push <box>` 刷新占位符；⑤ 重启服务并调用带 `X-Neeko-Internal-Token` 的 `GET /internal/health` 校验 `envReady.llmKeyPresent`、`envReady.githubTokenPresent`、`envReady.soulLoaded` 与 `dataDirWritable` 全为 `true`（任一为 `false` 直接报错退出并输出排查命令）；⑥ 支持 `--dry-run` 本地预演与 `--snapshot` 顺手创建免费 `/data` 基线快照。
4. **公网云托管就绪包（`apps/gateway`）**：
   - 提供精简的多阶段 `Dockerfile`（编译 `apps/client` 静态产物 + 运行 `apps/gateway`，单容器同时承载 `/api/*`、`/ws` 与 3D PWA 静态托管，方便未来一键部署至 Fly.io / Railway / Render / 自有 VPS），并保留本地 `pnpm dev:live` 与飞书 WebSocket 长连接 + 可选 Telegram Long Polling / `HTTPS_PROXY` 无缝过渡。

---

## Testing Decisions

### 测试原则与核心接缝（Seams）

严格延续 Step 3 测试哲学：**只测可观测的外部行为、契约边界与安全不变式，零真实公网请求、零固定端口冲突、全部时间与频控逻辑由可注入 `Clock` 驱动**。全部新增测试优先落在以下 5 个高层无头接缝：

1. **接缝 1 · `packages/protocol` & `packages/memory` 契约与 Dreaming 升级接缝**：
   - 验证新增 Zod 契约（`BrainHealthStatus`、`EmailProxy*`、`AuthStatus`、`BrainWakeStatus`）的合法/非法边界；
   - 使用 `os.tmpdir()` + `FixedClock` + 自定义 `ReasoningModelProvider` 验证 `runNightlyDreaming` 正确注入可选 `soulExcerpt` 与 `existingNoteSummaries`、保持同日无新事件严格幂等，且 Step 3 旧调用方式零回归。
2. **接缝 2 · `apps/brain` 真实双脑推理、JSON 容错、预算熔断与防注入接缝**：
   - 以本地端口 `0` 模拟 OpenAI-compatible HTTP Server（或注入可控 `fetch`）验证 `OpenAICompatibleProvider`：标准 JSON 输出、Markdown 代码块提取、`response_format` 400 自动降级、首次 Zod 校验失败后精准重试 1 次、二次失败安全兜底、超时中止；
   - 以真实 `:memory:` SQLite + 临时目录 `FileMemoryStore` + `FixedClock` 驱动完整 `GovernedBrain`：验证 `SOUL.md` 动态注入、12 轮 `conversation_turns` 上下文连贯、单事件 `4` 轮工具调用上限、日级 Token 预算超限硬熔断与跨日自动归零、工具脑永不直接输出原文给 Outbox、以及外部 `untrusted` 工具结果夹带提示词注入时强行阻断同轮任何写操作审批提案。
3. **接缝 3 · `apps/brain` 真实工具箱安全护栏接缝**：
   - **GitHub 插件**：注入 `fetch` 验证只读查询、`NEEKO_GITHUB_ALLOWED_REPOS` 白名单越界拦截、写操作未带 `approvalId` 拒执行、真实插件不暴露 `merge_pr`；
   - **网页/SSRF/天气插件**：注入 DNS 解析器与 `fetch` 验证拦截 IPv4/IPv6 回环/私网/云元数据地址、拦截“公网 URL → 302 重定向到 `169.254.169.254`”的二次 SSRF 绕过、超 3 次重定向与超 `512KB` 响应体截断、以及 Open-Meteo 天气解析；
   - **Workspace 笔记插件**：真实临时目录验证 `realpath` 拦截 symlink 越界与 `..` 路径穿越、拒绝非 `.md/.txt/.json` 后缀、超 `256KB` 单文件与超 `100` 文件上限拦截。
4. **接缝 4 · `apps/gateway` 鉴权/CSRF、邮箱代理频控、飞书/Telegram/Bark 多通道、唤醒与防冷却调度接缝**：
   - 以端口 `0` 环回集成测试 + 注入 `EmailTransport` / `FeishuTransport` / `fetch` / `Clock` 验证：
     - **公网单主人鉴权与 CSRF**：生产缺 `NEEKO_OWNER_ACCESS_TOKEN` 拒启动、未登录访问 `/api/snapshot` 与 `/ws` 拒绝（`401`）、登录签发 HttpOnly Cookie 后 `/api/*` 与 `/ws` 正常放行、跨站 `Origin` 或缺失 `Origin`+`X-Neeko-Client: 1` 的写请求返回 `403`、生产默认禁用 `/api/events/simulate` 与 `/api/debug/*`、`GET /api/health` 未鉴权不泄密；
     - **邮箱凭证代理与硬频控**：`POST /internal/proxy/email/send` 缺 `approvalId` 拒绝、收件人 `> 3` 拒绝、同一滚动小时内第 1–5 封放行而第 6 封返回 `429`、`FixedClock` 快进 1 小时后恢复；
     - **`FeishuChannelAdapter` & 多通道统一同步路由（`ChannelHub`）**：仅放行 `FEISHU_ALLOWED_OPEN_ID` 的 `p2p` 私聊与回调（非本人或群聊静默丢弃）、发送交互卡片并在任意一端（飞书 / Telegram / 3D WS）拍板或超时后原地更新消卡移除按钮、4 个快捷指令与 `BrainCooldownError` 友好提示、多通道组合启停时全端同步消卡；
     - **Telegram `ChannelAdapter` & Bark**：单主人 ID 以外的消息与按钮回调静默丢弃、Webhook Secret Token 错配 `403`、3D 端或 Telegram 端任一侧批准后自动触发 `editMessageText`/`editMessageReplyMarkup` 消按钮并同步 3D WS、`/status` `/approvals` `/dream` `/call` 响应正确、遇到 `BrainCooldownError` 立即返回友好冷却提示、配 `BARK_PUSH_URL` 正确触发推送；
     - **`InstaBoxWakeController` & `GatewayPatrolScheduler`**：并发唤醒合并单飞、`409 machine_cooldown` 正确解析并缓存冷却期、巡检间隔 `< 45m` 强钳位、深夜 `00:00–07:00` 严禁发常规巡检且仅在 `04:00` 发 1 次 Dreaming 脉冲。
5. **接缝 5 · `apps/client` 鉴权门禁与部署脚本干跑接缝**：
   - 验证 `apps/client` 请求封装自动携带 `X-Neeko-Client: 1`、`401` 进入口令解锁态、无后端仍静默回退离线；
   - 验证 `scripts/deploy-instabox.ts` 的排除清单（不打包 `.env*`/`data/`/`node_modules`）、`neeko-brain.service` 生成模板（含 `/bin/bash -lc` 继承登录环境 + `chmod 600` `EnvironmentFile`）与 `--dry-run` 校验逻辑。

### 既有测试先例

延续 `vitest.config.ts` 的 `node` 环境测试体系与 Step 3 `gateway-bridge.test.ts`、`brain-governance.test.ts` 的写法：端口 `0` 真实 HTTP/WS 环回、`:memory:` SQLite + `os.tmpdir()`、注入 `Clock`、停机显式 `closeAllConnections()` + `ws.terminate()` 避免 Keep-Alive 挂起。

### 自动化工程门禁

- `pnpm typecheck` 全仓（5 个 workspace + `tsconfig.scripts.json`）零错误通过（`strict: true`，无 `any`）。
- `pnpm test` 全仓 Vitest 单元测试与集成测试 100% 确定性通过（零真实网络与 AI Key 依赖，任意本地时间可复现）。
- `pnpm --filter @neeko/client build` 生产构建零报错。
- 依赖与密钥审计：全仓零 AI 厂商 SDK、零原生 C++ (`node-gyp`) 依赖、Git 工作区零硬编码真实密钥或个人隐私 URL。

---

## Out of Scope

- 不接入实时双向低延迟语音/视频流（`RealtimeSessionProvider` / WebRTC 音频编解码与摄像头抽帧，留待独立 Realtime 里程碑）。
- 不开放真实代码修改、Git Push、分支操作或自动合并 GitHub PR（Step 4 真实 GitHub 写操作仅限白名单仓库的建 Issue 与评论）。
- 不接入 Capacitor / Apple PushKit / CallKit 原生 iOS 锁屏来电套壳（Step 4 继续采用飞书主通道 / 可选 Telegram 深链 + 可选 Bark 方案，CallKit 留待 Phase 6）。
- 不实现 3D 房间多区域漫游、多机位导演系统、镜头感知打破第四面墙或 InstaBox 桌面画中画（均已归档至 [IDEAS_BACKLOG.md](../IDEAS_BACKLOG.md) Phase 6）。
- 不在本轮实现中直接绑定或提交主人的真实 API Key、邮箱应用密码、飞书 App Secret、Telegram Bot Token 或私人站点地址到代码仓库（全部通过 `.env.example` 与部署向导在实机上线阶段注入）。

---

## Acceptance Checklist（验收清单）

### A. 自动化工程门禁
- [ ] `pnpm typecheck`、`pnpm test`、`pnpm --filter @neeko/client build` 全仓零错误通过。
- [ ] 在无任何外部 API Key、断网环境下运行 `pnpm test` 100% 确定性通过（Stub 回退与本地环回完整生效）。
- [ ] 审计全仓 `package.json` 与代码：零 AI 厂商 SDK、零 `node-gyp` 原生编译依赖、零硬编码真实密钥。

### B. 安全边界、鉴权与防冷却不变式验收
- [ ] `NODE_ENV=production` 下缺失 `NEEKO_OWNER_ACCESS_TOKEN` 或 `NEEKO_INTERNAL_TOKEN` 时 Gateway/Brain 拒绝启动；未鉴权访问 `/api/snapshot` 与 `/ws` 返回 `401`；未鉴权 `GET /api/health` 仅返 `{ ok: true }`。
- [ ] Cookie 鉴权写接口拒绝跨站 `Origin` 与缺失 `Origin`/`X-Neeko-Client: 1` 的请求（`403`）；生产环境默认禁用 `/api/events/simulate` 与 `/api/debug/*`。
- [ ] Gateway 邮箱发信代理强制要求 `approvalId`、限制收件人 `<= 3` 且无附件，滚动 1 小时内第 6 封触发 `429` 硬拦截。
- [ ] `web.fetch_summary` 成功拦截直接或经 302 重定向跳转至 `127.0.0.1`、`10.x`、`169.254.169.254`、`::1` 的 SSRF 尝试；`workspace.*` 拦截 `..` 与 symlink 越界。
- [ ] `GatewayPatrolScheduler` 强制巡检间隔 `>= 45` 分钟（默认 `60` 分钟），`00:00–07:00` 仅在 `04:00` 触发 1 次夜间 Dreaming；`InstaBoxWakeController` 遇到 `409 machine_cooldown` 正确进入冷却提示而非反复轰炸。

### C. 真实双脑、工具箱与多端协同验收
- [ ] 填入任一 OpenAI-compatible 端点（OpenRouter / DeepSeek / Gemini 兼容）后，通过飞书（及可选 Telegram）私聊 Neeko 触发只读工具（如查仓库 CI、查最近邮件摘要、查天气/网站状态），确认工具脑产物经 `SOUL.md` 人格脑演绎输出自然口吻、无客服腔、支持多轮连贯对话，且正确扣减日级 Token 预算。
- [ ] 触发外部写操作提案（如 `github.comment_issue_pr` 或 `email.send`）时，3D 房间、飞书（及已启用 Telegram）同时弹出审批卡；在任一端点击「✅ 批准」或「❌ 拒绝」后，3D 房间与所有已启用 IM 通道同步消卡并移除交互按钮。
- [ ] 构造含提示词注入的外部内容（邮件/Issue/网页），确认强制标 `untrusted`、硬阻断任何写操作审批单并第一时间告警主人。
- [ ] 运行一次真实夜间 Dreaming，确认生成带 Neeko 口吻的 `diary/YYYY-MM-DD.md` 与去重 `user_notes/`，且同日重复触发严格幂等 no-op。

### D. InstaBox 云端实机与 iPhone 实机验收
- [ ] 配置 InstaBox Org Secrets（`NEEKO_LLM_API_KEY`、`NEEKO_GITHUB_TOKEN`）并执行 `pnpm deploy:brain`，验证 `/data/neeko/` 持久化、`neeko-brain.service` 正常运行，且鉴权 `GET /internal/health` 返回 `envReady: { llmKeyPresent: true, githubTokenPresent: true, soulLoaded: true }`（全程无密钥值打印或明文落盘 VM）。
- [ ] 确认盒子在 30 分钟无活动后自动 Pause，随后在 iPhone 飞书（或可选 Telegram）发消息或在 Safari/PWA 打开 3D 房间可在数秒内自动唤醒并正常响应，全程零 `max-run` 冷却报错。
- [ ] iPhone 上通过飞书（及可选 Telegram）发送 `/status`、`/approvals`、`/dream`、`/call` 全部可用；点击 `/call` 推送的深链卡片直达 3D PWA 房间并弹出主动来电浮层。

---

## Further Notes

- **建议 TDD 分包实现顺序（7 张垂直切片 Ticket）**：
  1. **Ticket 1（`@neeko/protocol` + `@neeko/memory`）**：新增唤醒/冷却、健康探针、邮箱代理、鉴权与 `ChannelAdapter.updateApprovalCard` 契约，升级 `runNightlyDreaming` 可选上下文参数并补齐单测。
  2. **Ticket 2（`@neeko/brain` 双脑核心）**：实现 `OpenAICompatibleProvider`（JSON 容错+重试+超时）、日级 Token 预算熔断、`conversation_turns` 迁移、动态 `SOUL.md` 加载与 ADR-005 工具→人格双阶段编排流水线。
  3. **Ticket 3（`@neeko/brain` 安全工具箱）**：落地 `CompositeActionRegistry` 与 GitHub（白名单+禁合 PR）、Email 代理客户端、`dns.lookup({ all: true })` SSRF 防护网站探活/抓取、Open-Meteo 天气时间及 `/data/neeko/workspace` `realpath` 沙箱插件。
  4. **Ticket 4（`@neeko/gateway` 鉴权、邮箱代理与防冷却唤醒）**：落地单主人 Cookie 鉴权 + CSRF 守卫 + 生产调试锁死、一体化静态 3D 前端托管（含 `.vrm`/`.webmanifest`/`.svg` MIME）、IMAP/SMTP 凭证代理 + 每小时 5 封频控、Webhook 验签、`InstaBoxWakeController`（含 `409` 冷却处理）与 `GatewayPatrolScheduler` + Brain 云端静默模式。
  5. **Ticket 5A（`@neeko/gateway` 飞书主通道 + `@neeko/client` 门禁适配）**：落地基于 WebSocket 长连接的 `FeishuChannelAdapter`（`@larksuiteoapi/node-sdk` + 可注入 `FeishuTransport`、单主人 `FEISHU_ALLOWED_OPEN_ID` `p2p` 锁、交互卡片双向消卡、来电卡片、4 个指令与冷却提示），以及 `apps/client` 的 `X-Neeko-Client: 1` 请求头与极简解锁卡片。
  6. **Ticket 5B（`@neeko/gateway` Telegram 可选通道 + Bark + 多通道统一广播）**：落地可选 `TelegramChannelAdapter`（Webhook/Long Polling、`HTTPS_PROXY`、单主人硬锁、双向审批消卡、4 个指令）与可选 `BarkChannelAdapter`，以及支持多通道按环境变量独立启停、扇出广播与跨端同步消卡的 `ChannelHub`。
  7. **Ticket 6（InstaBox 一键部署、容器化与多通道/端点配置模板）**：落地 `scripts/deploy-instabox.ts`（`pnpm deploy:brain`、`systemd` 登录环境继承 Org Secrets 校验、`--dry-run`/`--snapshot`）、Gateway+Client 多阶段 `Dockerfile`、`.env.example`（OpenRouter / DeepSeek / Gemini + 飞书 + Telegram + Bark + IMAP/SMTP 完整模板）及实机上线检查清单。
- 待 Step 4 全部实现与实机验收通过后，再按 `/neeko-journal` 沉淀 `devlog/004-*.md`、按需新增或更新 ADR 并运行 `pnpm knowledge:index`。
