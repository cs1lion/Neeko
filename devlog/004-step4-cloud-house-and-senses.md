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
- **通用双脑与硬预算**：`OpenAICompatibleProvider` 基于 Node 22 原生 `fetch`，零 AI 厂商 SDK；工具脑与人格脑可拆可不拆（`NEEKO_LLM_PERSONA_*` 可选）；单日 Token 预算（默认 200k）在 SQLite `daily_token_budget` 上硬熔断；单事件最多 4 轮工具、30s 超时；解析兼容不支持 `json_schema` 的端点（提取 JSON + Zod 失败重试一次）。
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
