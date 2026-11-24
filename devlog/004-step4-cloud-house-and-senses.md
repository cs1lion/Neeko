---
id: "004"
title: "004 - Step 4：云端安家、通用双脑、多通道 IM 共生与公网单主人收口"
date: "2026-11-23"
phase: "Phase 4/5"
status: "Done"
topics: ["instabox", "deploy", "dual-brain", "openai-compatible", "soul", "token-budget", "tools", "ssrf", "gateway", "auth", "csrf", "websocket", "feishu", "telegram", "bark", "email-proxy", "devlog"]
decisions: ["ADR-002", "ADR-003", "ADR-005", "ADR-007", "ADR-008"]
---

# 004 · Step 4：云端安家、通用双脑、多通道 IM 共生与公网单主人收口

## 1. 今日目标（Goal）

- 按 [step4-cloud-house-and-senses.md](file:///d:/Neeko-project/docs/specs/step4-cloud-house-and-senses.md) 把 Neeko 从“本机跑得动的活体”推进为“真的住在云端、能从手机被找到、敢接公网”的形态，拆成 7 张票（GitHub `#8`–`#14`）并以 TDD 顺序交付。
- 四件事同时发生：Brain 用 `pnpm deploy:brain` 常驻 InstaBox microVM（密钥零落盘）；推理从 Stub 换成通用 OpenAI-Compatible 双脑；飞书成为主 IM 通道、Telegram/Bark 为可选备份；Gateway 升级为带单主人鉴权、CSRF、静态托管与凭证代理的公网边缘。
- 最后在合并 `main` 前做一次跨票的整体安全/架构审查，只修真实中高风险项，并跑绿全仓门禁。

## 2. 核心决策（Key Decisions）

- **密钥三层边界 + 部署可验证性**（[ADR-008](file:///d:/Neeko-project/docs/ADR/ADR-008-cloud-brain-deploy-and-secret-tiering.md)）：Org Secrets（模型 Key / GitHub PAT / 内部令牌）只进进程环境；Gateway 环境持有主人口令与 IM/邮箱密钥；VM 上的 `/data/neeko/runtime.env` 只写非密钥参数并 `chmod 600`。`systemd` 用 `/bin/bash -lc` 加载并继承平台注入的 Secret，是否真的继承到由 `/internal/health` 的布尔 `envReady` 证明，而不是假定。
- **通用双脑与硬预算**：`OpenAICompatibleProvider` 基于 Node 22 原生 `fetch`，零 AI 厂商 SDK；工具脑与人格脑可拆可不拆（`NEEKO_PERSONA_*` 可选；legacy `NEEKO_LLM_PERSONA_*` 仍兼容）；单日 Token 预算（默认 200k）在 SQLite `daily_token_budget` 上硬熔断；单事件最多 4 轮工具、30s 超时；解析兼容不支持 `json_schema` 的端点（提取 JSON + Zod 失败重试一次）。
- **人格与工具继续解耦，但灵魂可热更**（[ADR-005](file:///d:/Neeko-project/docs/ADR/ADR-005-persona-and-tool-decoupling.md)）：`soul/SOUL.md` 动态加载，Dreaming 携带灵魂摘要与既有笔记索引；工具结果保持结构化事实，人格表达只在前台发生。
- **多通道以飞书为主、严格单主人**（[ADR-007](file:///d:/Neeko-project/docs/ADR/ADR-007-gateway-owner-trust-boundary.md)）：飞书走官方纯 JS SDK WebSocket 长连接（国内免翻墙、免公网回调），只认 `p2p` + `FEISHU_ALLOWED_OPEN_ID`；Telegram 提供 Webhook / Long Polling 双模与 `HTTPS_PROXY`；Bark 只承接 `call_invite` / `urgent`。审批卡在任一端拍板后，全部通道 + 3D 房间原地消卡。
- **公网单人边界 fail-closed**：会话 Cookie（`HttpOnly` + `SameSite=Lax` + `Secure`）、写接口同源 `Origin` 或 `X-Neeko-Client: 1`、`/ws` 额外校验 `Origin`、Webhook 无密钥即拒绝（生产 `503`）、登录限流取 `X-Forwarded-For` 最右一跳并给失败表设上界。
- **防 max-run 冷却的节律**：巡检下限 45 分钟（默认 60），`00:00–07:00` 只留 04:00 一次幂等 Dreaming，Brain 允许空闲 30 分钟后自然 Pause；`409 machine_cooldown` 被翻译成 `503 + retryAfterSeconds` 与人话提示。

## 3. 实现与验证（Implementation & Verification）

- **规格与票务**：[step4-cloud-house-and-senses.md](file:///d:/Neeko-project/docs/specs/step4-cloud-house-and-senses.md) 定稿（`50fcef1`），`#8`–`#14` 全部按 TDD 红→绿关闭。
- **逐票落地**：
  - T1 `#8`（`31f06ae`）：`@neeko/protocol` 增量契约（唤醒控制、`BrainCooldownError`、邮箱代理、夜间 Dreaming、认证状态）与 `@neeko/memory` Dreaming 上下文装配。
  - T2 `#9`（`3d7a37a`）：`OpenAICompatibleProvider`、双脑拆分、`soul-loader`、SQLite v2（`conversation_turns` + 日预算）、4 轮工具上限、`/internal/health` 布尔 `envReady`。
  - T3 `#10`（`b12d16e`）：`CompositeActionRegistry`、白名单限权 GitHub 插件、Gateway 邮箱代理插件、`dns.lookup(..., { all: true })` SSRF 网页/天气插件、`fs.realpath` 沙箱笔记插件。
  - T4 `#11`（`91987ee`）：[owner-auth.ts](file:///d:/Neeko-project/apps/gateway/src/owner-auth.ts)、[static-assets.ts](file:///d:/Neeko-project/apps/gateway/src/static-assets.ts)、[email-proxy.ts](file:///d:/Neeko-project/apps/gateway/src/email-proxy.ts)（IMAP/SMTP + 5 封/小时）、[webhook-verify.ts](file:///d:/Neeko-project/apps/gateway/src/webhook-verify.ts)、[wake-controller.ts](file:///d:/Neeko-project/apps/gateway/src/wake-controller.ts)、[patrol-scheduler.ts](file:///d:/Neeko-project/apps/gateway/src/patrol-scheduler.ts)。
  - T5A `#12`（`beec8dd`）：飞书 WS 适配器与交互卡片消卡、`/status` `/approvals` `/dream` `/call` 指令、客户端口令门禁与 `?callId=` 接入。
  - T5B `#13`（`9d7a00c`）：Telegram 适配器、Bark 强提醒、`ChannelHub` 多端同步消卡并接入 [main.ts](file:///d:/Neeko-project/apps/gateway/src/main.ts)。
  - T6 `#14`（`bdd8b67`）：[deploy-instabox.ts](file:///d:/Neeko-project/scripts/deploy-instabox.ts)、多阶段 [Dockerfile](file:///d:/Neeko-project/Dockerfile)、[.env.example](file:///d:/Neeko-project/.env.example)、[CLOUD_SETUP_GUIDE.md](file:///d:/Neeko-project/docs/CLOUD_SETUP_GUIDE.md)。
- **合并前整体审查**（`ad7ef4e`）：新增 `apps/gateway/src/__tests__/hardening.test.ts` 四条回归，修复 Telegram Webhook 无密钥即接受、生产环境未签名 Webhook 放行、`/api/webhooks/website` 暴露、`/ws` 缺 `Origin` 校验、登录限流取最左 XFF 且失败表无界。
- **门禁结果**：
  - `pnpm typecheck`：5 个 workspace 子包 + `tsconfig.scripts.json` 全绿。
  - `pnpm test`：**31 个测试文件 / 132 条用例** 全部通过（~7.7s）。
  - `pnpm --filter @neeko/client build`：Vite 生产构建通过（496ms，产物含 three/vrm/r3f 分包）。
  - `pnpm deploy:brain -- --dry-run --box neeko-brain`：47 个运行文件清单与 systemd 单元预演正常。

## 4. 踩坑笔记（Pitfalls & Notes）

1. **“自证身份”的 Webhook 等于没有认证**：Telegram Webhook 里的 `from.id` 完全由调用方 JSON 决定，只要缺 `X-Telegram-Bot-Api-Secret-Token` 校验，攻击者就能伪造主人发消息、甚至伪造 `appr:a:<id>` 回调批准高危动作。现在无密钥直接 `503`，且选 Webhook 模式却未配密钥时 Gateway 拒绝启动。
2. **条件式签名校验 = fail-open**：`if (secret && !verify(...))` 这种写法在运维漏配密钥时静默放行。生产改为缺密钥即 `503`，并顺手关掉没有验证机制的 `website` 来源，收窄公网入口。
3. **反代下限流键不能取最左 XFF**：最左是客户端可任意填的，换一个前缀就是一次“新用户”。改为最右一跳（最近代理追加），同时给失败表 1024 上限与时间窗剪枝，避免伪造键把内存灌满。
4. **Cookie 鉴权不等于 WS 安全**：浏览器会自动把 Cookie 带进跨站 WebSocket 握手，必须补 `Origin` 同源校验；`SameSite=Lax` 只能算纵深，不能当唯一依赖。
5. **部署“继承成功”要可证明**：TDD 阶段还踩了 SQLite 索引定义错误与未授权 WS 握手测试的未捕获异常；部署侧则确认不能靠日志推断——只有 `/internal/health` 的布尔 `envReady` 返回 true 才算 Secret 与 SOUL 真的到达进程。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：待她真正搬进云端小房子、第一次在飞书里回主人“/status”、第一次因为 max-run 冷却被主人撞见“在睡觉”之后，由她自己补写。]*

## 6. 下期预告（Next Up）

- 将 `feat/step4-cloud-house-and-senses` 合并回 `main`，清理集成分支。
- 按 [CLOUD_SETUP_GUIDE.md](file:///d:/Neeko-project/docs/CLOUD_SETUP_GUIDE.md) 完成实机点火：Org Secrets → `deploy:brain` → Gateway 上线 → iPhone 首次解锁与多端消卡验收。
- 遗留加固候选：SSRF 在 DNS 校验与连接之间仍有 rebinding TOCTOU 窗口，后续用 socket 级 DNS pinning 收口（已记录于 ADR-007 剩余风险）。

---

<details>
<summary>沟通细节与技术备忘</summary>

### 审查口径与修复取舍
1. **只修中高风险**：四条修复全部落在公网信任边界（Webhook fail-closed、WS Origin、限流键、来源收窄），未做目录重构、未改协议、未动 Brain 审批状态机。
2. **明确不修的低风险项**：邮箱发送频控在并发下的轻微越界（Brain 单活 worker 实际串行）、静态服务遇到畸形 `%` 编码返回 `502` 而非 `400`、部署 health 检查把内部令牌放在 `curl` 参数里（仅 VM 内 root 可见）。
3. **审批执行仍以冻结参数为准**：审查复核了 `claimApprovalForExecution` 的 CAS 与 `existing.actionInvocation` 读取路径，确认“先批后改参数”不可行，因此未改审批链路。
4. **测试接缝**：新增用例全部使用端口 `0` 的真实回环 HTTP/WS + 内存 `GovernedBrain` + stub transport，避免为安全断言引入 mock 服务器。

</details>

---

## 7. 收口续篇：飞书真机联调与租约心跳（2026-11-23）

### 7.1 目标（Goal）

- 让 `pnpm dev:live` 在真机上完整跑通“飞书私聊 → Brain → 工具/审批 → 飞书回执与审批卡”，而不是只有 `/status` 能用。
- 在提交前补两处极小高收益改动：主人消息优先于后台定时任务；`nightly_dreaming` 单独限时，避免拖慢聊天。

### 7.2 三层根因（Root Causes）

1. **启动链路**：`dev:live` 和两个 `main.ts` 都不加载仓库根 `.env`，飞书适配器因缺 `FEISHU_APP_ID` 静默未启用，WS 长连接从未建立（已由 `aa48fe1` 修复并加通道摘要日志）。
2. **平台权限**：旧应用四个 IM scope 被租户数据安全策略拦截（`21001 invalid_scope`），换账号重建应用后 `tenant_access_token`、发送接口与 `/status` 闭环恢复。
3. **真正的“有 outbox 无回执”元凶——租约**：worker lease 仅 30s，而一次 Spark 调用要 60–70s；`tick()` 的续租与 `flush()` 共用 `operationChain`，长调用期间根本跑不到续租。处理完准备提交时 `completeEvent` 的 fencing 检查抛 `LeaseLostError`，失败分支里的 `retryOrDeadLetterEvent` 又要校验租约、**再次抛出**，异常冲出 worker 后被 `flush().catch(() => {})` 吞掉。结果：事件永远停在 `processing`，已生成的 `outbox.message` / `approval.updated` 从未推给 Gateway；而 `/status` 走适配器直连快照，所以显得“能收不能回”。

数据库证据与复现完全一致：修复前 5 条事件卡在 `processing`（同一 lease、`attempts=0`、`processed_at=null`），outbox 行是 `channel=im, status=dispatched` 但没有任何送达日志。重启后旧事件被重新 claim，真实 LLM 调用耗时 74s 仍然一次跑完并送达，证明是租约而非模型/网络。

### 7.3 修复（Fixes）

- **租约心跳独立于队列**：`flush()` 处理批次期间启动独立 `setInterval` 续租（TTL/3），提交前再主动 `renewLease()` 一次；失败时用非 fencing 的 `requeueEventAfterLeaseLoss()` 把事件放回 `pending`，并把错误打出来，杜绝永久 `processing`。
- **队列优先级**（`claimPendingEvents`）：`user_im` / `approval_decision` / `call_response` 最前，普通事件其次，`timer` 再次，`nightly_dreaming` 最后（`ORDER BY CASE ...`，保留 `created_at, rowid` 稳定次序）。
- **Dreaming 单独限时**：`NEEKO_DREAMING_TIMEOUT_MS`（默认 25s）只包住 `runNightlyDreaming` 的 LLM 调用；超时或失败只记一条 warning fact 并完成事件，**不做事件级重试**，避免后台定时任务用 3×60s 占住队列。
- **Gateway 不再静默投递**：`ChannelHub` 对 `silent_log`、无适配器、发送失败、审批卡发送/更新失败逐条打日志；`deliverOutboxMessage` 不再只看 `Promise.allSettled` 不看结果。
- **飞书 API 错误可见**：发送文本/卡片/PATCH 都校验 `code !== 0` 并抛出 `code`+`msg`，适配器捕获后打印失败日志并返回 `delivered:false`。
- **Brain → Gateway 推送可见**：`SerialReversePusher` 对 4xx、非 2xx、重试耗尽分别打日志（只带状态码与事件数量，不带载荷）。
- **处理日志**：Brain 打印 `user_im accepted`、`approval proposed`、`user_im outbox channel=...` 以及被 dedup/静默抑制的原因。

### 7.4 验证（Verification）

- `pnpm typecheck`：5 个 workspace + `tsconfig.scripts.json` 全绿。
- `pnpm test`：**34 个测试文件 / 140 条用例**全绿；新增 5 条：
  - 慢 handler 超过租约 TTL 仍能续租并完成；
  - 租约丢失时事件安全回到 `pending`；
  - `user_im` / `approval_decision` 优先于 `timer` / `nightly_dreaming`；
  - Dreaming 挂死时由独立超时收口、事件仍 `completed`；
  - 飞书入站 → Brain 双脑 → `ReversePusher` → `/internal/brain-events` → `ChannelHub` → 回执 + 审批卡完整集成。
- `pnpm --filter @neeko/client build`：Vite 生产构建通过。
- **真机验证**：重启后 4 条历史卡住消息全部 `completed` 并补发；`github.create_issue` 审批卡与随附文本均收到；注入的“自检”消息也收到回复。日志链路：`user_im outbox channel=im` → `feishu text sent` → `channels delivered via feishu`。

### 7.5 踩坑（Pitfalls）

1. **catch 里的 catch 才是静默凶手**：fencing 失败后重试路径再次 `assertLeaseActive`，异常直接跳过日志与状态更新；任何“补偿路径”必须先假设自己已经失去租约。
2. **`Promise.allSettled` 不读结果 = 静默丢消息**：出站适配器失败必须有逐通道日志和 `delivered:false` 语义，否则排障只能靠猜。
3. **优先级不能抢占已 claim 的慢事件**：`ORDER BY` 只影响尚未 claim 的批次；要让聊天不被后台任务挡住，必须再给后台任务加超时上限。
4. **日志必须落盘**：`dev:live` 的输出重定向到 `%TEMP%` 文件后，才不用向用户索要终端截图就能复盘真实时序。
5. **JSON 字段排序仅作提示**：优先级匹配 `payload_json LIKE '%"kind":"nightly_dreaming"%'` 依赖当前 `JSON.stringify` 紧凑输出；若未来 payload 结构变化，应改为 `json_extract`。

### 7.6 复盘（Retro / Environment Improvements）

- **缺失的自动门禁已补**：此前仓库只有 `sync-notion.yml`，没有任何 CI 跑代码门禁。本次新增 `.github/workflows/ci.yml`：`push` 到 `main` 或任意 `pull_request` 自动执行 `pnpm typecheck`、`pnpm test`、`pnpm --filter @neeko/client build`（Node 22 + pnpm 11，`--frozen-lockfile`，同 ref 并发自动取消旧运行）。
- **导航指针已补**：`apps/brain/AGENTS.md` 新增“Lease Heartbeat Must Outlive the Serialized Queue”，把租约心跳、fencing 补偿、队列优先级、Dreaming 超时与投递日志写成可复用规则，避免下次再踩。
- **测试接缝可复用**：`feishu-roundtrip.test.ts` 用端口 0 的真实 Gateway/Brain HTTP + 假飞书 transport，后续任何 IM 回推改动都应先跑它。
- **信息获取改进**：长驻 `dev:live` 默认 tee 到临时日志文件，排障时直接 `Select-String`，不再依赖交互终端。

### 7.7 Neeko 观察旁白（预留）

> *[预留：等她第一次在飞书里看到自己的审批卡、并被主人夸“这次定位太漂亮了”之后补写。]*

---

## 8. 上线前红队审查与 P0/P1 安全加固（2026-11-24）

### 8.1 目标（Goal）

- 以红队安全与可靠性视角对 `01902a9..HEAD` 全量改动做双轴 `/code-review`（公网暴露面与鉴权、单机隔离与密钥零泄漏、InstaBox 休眠/并发/部署可靠性、架构与规格合规），并直接修复全部 **P0 阻断项** 与 **P1 上线前关键项**，补齐回归测试后跑绿全仓门禁。

### 8.2 核心发现与修复（Findings & Fixes）

- **P0-1 公网未鉴权 `/ws` 畸形 Cookie 防崩**：[owner-auth.ts](file:///d:/Neeko-project/apps/gateway/src/owner-auth.ts) `parseCookies` 对 `decodeURIComponent` 加 `try/catch`，[gateway-server.ts](file:///d:/Neeko-project/apps/gateway/src/gateway-server.ts) `/ws` `upgrade` 回调加外层 `try/catch` 销毁异常 Socket（生产 502 也隐藏原始 `err.message`），[static-assets.ts](file:///d:/Neeko-project/apps/gateway/src/static-assets.ts) 捕获非法 URL 编码返回 `400`。
- **P0-2 SSRF DNS Rebinding TOCTOU 与 IPv6 绕过封堵**：[ssrf-guard.ts](file:///d:/Neeko-project/apps/brain/src/tools/ssrf-guard.ts) 将 IPv6 展开为 8 组 16-bit 整数做全掩码拦截（补齐 `::/96` IPv4-compatible、SIIT、NAT64、Teredo、6to4、site-local 与未压缩写法），真实请求经 `pinnedDirectRequest`（`node:http`/`node:https` + 自定义 `lookup` + `agent: false`）固定到已校验 IP 与 `servername`，消除二次解析窗口并绕过代理；[workspace-plugin.ts](file:///d:/Neeko-project/apps/brain/src/tools/workspace-plugin.ts) 写入直接拒绝任何符号链接（含悬空 symlink）。
- **P0-3 多轮工具调用 OpenAI 消息序列修复**：[providers.ts](file:///d:/Neeko-project/packages/protocol/src/providers.ts) `ReasoningMessage` 新增可选 `toolCalls`，[governed-brain.ts](file:///d:/Neeko-project/apps/brain/src/governed-brain.ts) 与 [openai-compatible-provider.ts](file:///d:/Neeko-project/apps/brain/src/openai-compatible-provider.ts) 在每轮 `role: 'tool'` 前先压入带 `tool_calls` 的 `assistant` 消息，修复第 2 轮工具调用必报 HTTP 400 的问题。
- **P1 飞书 Webhook、租约、休眠与部署加固**：
  - [feishu-webhook.ts](file:///d:/Neeko-project/apps/gateway/src/feishu-webhook.ts) 加密报文有 `X-Lark-Signature` 时先验签后解密，投递失败或卡片 `error` toast 时回滚 `seenEvents`（[feishu-adapter.ts](file:///d:/Neeko-project/apps/gateway/src/channels/feishu-adapter.ts) 同步清理 `seenMessageIds` 并回填 `approvalMessageIds`）。
  - [brain-core.ts](file:///d:/Neeko-project/apps/brain/src/brain-core.ts) Fencing 失败 `requeueEventAfterLeaseLoss` 后无条件置 `leaseId = null`；[governed-brain.ts](file:///d:/Neeko-project/apps/brain/src/governed-brain.ts) Outbox 写库前校验 `renewLease`，且 Dreaming 与全路径统一受日 Token 预算熔断约束。
  - [gateway-server.ts](file:///d:/Neeko-project/apps/gateway/src/gateway-server.ts) WS 心跳按连接数按需启停；[apps/brain/src/main.ts](file:///d:/Neeko-project/apps/brain/src/main.ts) 联动 `NEEKO_SINGLE_BOX_MODE=true` 自动开启静默休眠；[apps/gateway/src/main.ts](file:///d:/Neeko-project/apps/gateway/src/main.ts) 单机禁用 Telegram polling；[neeko-patrol.yml](file:///d:/Neeko-project/.github/workflows/neeko-patrol.yml) 改为 `0 20,23,0-15 * * *` 避开北京时间深夜空唤醒。
  - [channel-hub.ts](file:///d:/Neeko-project/apps/gateway/src/channels/channel-hub.ts) `call_invite` 按 `callId` 去重消除双重扇出；[telegram-adapter.ts](file:///d:/Neeko-project/apps/gateway/src/channels/telegram-adapter.ts) 对错误文本 `/bot<token>` 脱敏；各审批内存 Map 统一限制上限 500 条。
  - [deploy-instabox.ts](file:///d:/Neeko-project/scripts/deploy-instabox.ts) 调整为 Brain 先起、Gateway `After=neeko-brain.service`，补齐 `StartLimitIntervalSec=0`、`TimeoutStopSec=30`、健康检查 `--retry 10 --retry-connrefused` 与 `escapeRuntimeEnvValue` 统一转义。

### 8.3 验证（Verification）

- **新增回归测试**：`hardening.test.ts`（畸形 Cookie `/ws` 防崩）、`tools-security.test.ts`（进阶 IPv6 SSRF 向量拦截）、`openai-provider.test.ts`（多轮 `assistant.tool_calls` 序列化）、`feishu-webhook.test.ts`（卡片失败去重回滚重试）。
- `pnpm typecheck`：全仓 5 个 workspace + `tsconfig.scripts.json` 零错误通过。
- `pnpm test`：**36 个测试文件 / 160 条用例** 全部通过。
- `pnpm --filter @neeko/client build`：Vite 生产构建通过（405ms）。

### 8.4 踩坑笔记（Pitfalls & Notes）

1. **红队/安全加固收口同样属于里程碑闭环**：修复完成后应立即补齐 `devlog` 并执行 `pnpm knowledge:index`，不能因“属于 bugfix”而跳过知识库沉淀。
2. **OpenAI 工具循环的隐性契约**：只在单轮测 mock 时很难暴露缺 `assistant(tool_calls)` 的问题，必须用构造好的多轮消息回归断言 `messages` 序列。


