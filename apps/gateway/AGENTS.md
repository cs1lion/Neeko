# apps/gateway/AGENTS.md — 公网边缘网关工程守则

Scope：`apps/gateway` 是唯一面向公网的单主人边缘服务（鉴权、静态托管、IM 适配、凭证代理、唤醒与巡检）。以下规则来自 Step 4 实机收口审查，属于不可回退的信任边界。

## 1. 公网入口必须“服务端持有密钥”验证

- 绝不接受由请求体自证身份：IM webhook 里的 `from.id`、卡片回调里的 `operator.open_id` 都是调用方可伪造的 JSON/字段，只能作为“与已配置主人 ID 比对”的输入，不能作为认证依据。
- Webhook 签名/密钥缺失时必须 fail-closed：生产环境（`NODE_ENV=production`）对未配置密钥的 github/email webhook 返回 `503`；Telegram 选择 `TELEGRAM_MODE=webhook` 却没有 `TELEGRAM_WEBHOOK_SECRET` 时直接启动失败。
- `/ws` 升级要同时校验会话 Cookie 与 `Origin`（存在即必须同源）。浏览器会把 Cookie 自动带进跨站 WebSocket 握手，没有 Origin 校验就等于把快照与审批决策暴露给任意网页。
- Cookie 写接口沿用同源 `Origin` 或 `X-Neeko-Client: 1`。该自定义头只有在“不添加任何宽松 CORS 响应头”时才成立为 CSRF 防线，新增 CORS 必须同步重新评估。

## 2. 反代场景的限流键与内存上界

- 登录限流键取 `X-Forwarded-For` 的**最右一跳**（最近可信代理追加的那段）；最左侧全部由客户端控制，取它会形成“换前缀即绕过”的假限流。
- 任何以外部输入为键的内存表（登录失败、审批卡片、消息去重）都必须有容量上限和按时间窗的剪枝，否则可被伪造键灌爆进程。

## 3. 密钥分层与部署可验证性

- Gateway 长期密钥只来自环境变量（Tier 2），不落盘、不进客户端构建产物。
- 本地启动（`pnpm dev:live`、Gateway/Brain 直启）会自动加载仓库根 `.env`：只补缺失键、不覆盖既有环境变量、不打印任何值、`NODE_ENV=production` 时整体跳过。
- Brain 的 `/data/neeko/runtime.env` 只放非密钥参数（`chmod 600`），密钥走 InstaBox Org Secrets 由 `systemd` 环境继承；继承是否真正生效必须由 `/internal/health` 的布尔 `envReady` 证明，不能靠“假定继承成功”。

## 4. 安全回归测试习惯

- 每条信任边界规则都要有真实回环 HTTP/WS（端口 `0`）+ 内存 `GovernedBrain` + stub transport 的回归用例；参考 `src/__tests__/gateway-security-and-http.test.ts`。

## 5. 静态 3D 二进制托管与流式传输

- 托管 `.vrm` / `.vrma` / `.glb` 等数 MB 资产时，先基于 `(stat.size, stat.mtimeMs)` 校验 `If-None-Match` 直接返回 `304`（零读盘）；`HEAD` 仅用 `stat.size` 回写头信息，严禁 `fs.readFile`；`GET` 统一使用 `fs.createReadStream` 并监听 `res.close` 释放流，防止客户端断连泄漏文件句柄。对未带构建哈希的 3D 资产采用 `public, max-age=300, stale-while-revalidate=604800` + `ETag`，兼顾首屏秒开与原地换皮热更新。
