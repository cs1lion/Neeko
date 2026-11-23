---
id: "ADR-007"
title: "公网单主人信任边界与多通道身份锁"
date: "2026-11-23"
status: "active"
superseded_by: null
topics: ["gateway", "auth", "csrf", "websocket", "webhook", "rate-limit", "im"]
---

# ADR-007: 公网单主人信任边界与多通道身份锁

## Context
- Step 4 将 `apps/gateway` 变为可公网独立托管的单主人边缘服务：同源托管 3D PWA、暴露 `/api/*` 与 `/ws`、接收 GitHub/邮箱 Webhook、并接入飞书 / Telegram 两个 IM 通道与 Bark 推送。
- 单主人意味着没有多租户隔离兜底：任何一个入口的身份判断被绕过，等价于把 3D 房间、审批拍板与凭证代理整体交出。审查中发现四类真实缺口：Telegram Webhook 在未配置密钥时仍接受任意 `from.id`、GitHub/邮箱 Webhook 在缺密钥时放行未签名事件、登录限流键取自可伪造的最左 `X-Forwarded-For`、`/ws` 升级未校验 `Origin`。

## Decision
1. **会话与传输层**
   - 生产环境强制 `NEEKO_OWNER_ACCESS_TOKEN`（≥24 字符），签发 30 天 `HttpOnly` + `SameSite=Lax` + `Secure` 的 HMAC Session Cookie；`/api/*` 与 `/ws` 统一校验；未鉴权 `/api/health` 仅返回 `{ ok: true }`。
   - 所有 Cookie 写接口要求同源 `Origin`，或客户端自动携带的 `X-Neeko-Client: 1`；网关不添加任何宽松 CORS 头，使自定义头构成有效 CSRF 防线。
   - `/ws` 升级在 Cookie 之外增加 `Origin` 同源校验（无 Origin 的本地/原生客户端放行），封堵跨站 WebSocket 劫持。
2. **Webhook 与 IM 身份**
   - 公网 Webhook 仅保留 `github`（`X-Hub-Signature-256` HMAC）与 `email`（共享密钥头）两类；生产环境签名密钥缺失即 `503`（fail-closed），本地开发保留无签名联调能力。`/api/webhooks/website` 不再对外暴露。
   - Telegram Webhook 模式必须配置 `TELEGRAM_WEBHOOK_SECRET`（经 `X-Telegram-Bot-Api-Secret-Token` 校验），缺失则启动失败；Long Polling 模式不暴露公网入口。消息与回调均叠加 `TELEGRAM_ALLOWED_USER_ID` + 私聊限制。
   - 飞书以 WebSocket 长连接接收事件，强锁 `p2p` 私聊 + `FEISHU_ALLOWED_OPEN_ID`；卡片回调同样校验操作者 open_id。
   - 任何通道的审批决策只向 Brain 转发 `approvalId + decision + clientRequestId`，绝不转发客户端动作参数；执行参数由 Brain 的冻结快照提供。
3. **限流**
   - 登录失败限流（10 次 / 15 分钟）以 `X-Forwarded-For` 最右一跳为键，并对失败表设置容量上限与过期剪枝。

## Consequences
- 公网部署必须显式配置主人口令与各通道密钥，缺项会得到明确的启动失败或 `503`，而不是静默降级。
- 剩余风险：直连公网（无反向代理）时最右一跳同样可被客户端伪造，此时限流退化为可绕过但受 24+ 字符口令熵保护；SSRF 的 DNS 校验与连接之间仍存在 rebinding TOCTOU 窗口，留待后续以 socket 级 DNS pinning 收口。
