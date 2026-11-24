# Spec: Step 5 — 单台 InstaBox 合体部署（Gateway + Brain + 飞书 HTTP Webhook）

- **Status**: Implemented（2026-11-23）
- **Scope**: `apps/gateway`, `scripts/deploy-instabox.ts`, `.github/workflows/neeko-patrol.yml`, `apps/client` build, `docs/CLOUD_SETUP_GUIDE.md`
- **Related ADRs**: [ADR-002](../ADR/ADR-002-instabox-and-always-on-architecture.md), [ADR-007](../ADR/ADR-007-gateway-owner-trust-boundary.md), [ADR-008](../ADR/ADR-008-cloud-brain-deploy-and-secret-tiering.md)

> 本文件记录**实际已实现**的单机合体契约。早期草案中的 `127.0.0.1:4102` 独立内部管理面、持久化 `GatewayInboxBuffer`、`/api/cron/*`、`/api/channels/feishu/webhook` 与 `pnpm deploy:box` 未采纳；请勿按旧草案实现。

## Problem

Step 4 的 Gateway 默认部署在外部节点，单人项目需要额外托管与域名。单台 InstaBox 合体可以做到 ¥0 固定成本，但必须解决：

1. 飞书 Webhook 必须在 3 秒内 ACK，不能等 Brain/LLM 冷启动。
2. 飞书 token/签名/加密校验必须 fail-closed，事件重试不能重复回复。
3. 公网 Gateway 与回环 Brain 必须分端口，Brain 不暴露公网。
4. 进程内巡检会让 InstaBox 无法进入 30 分钟空闲休眠，需要外部低频唤醒。
5. 部署必须同时安装 Gateway + Brain + Client 静态产物，并保持 Org Secrets 不落盘。

## Implemented contracts

### 1. 飞书连接模式

环境变量：

- `FEISHU_CONNECTION_MODE=ws|webhook`，默认 `ws`。
- `FEISHU_VERIFICATION_TOKEN`：webhook 模式必填。
- `FEISHU_ENCRYPT_KEY`：可选，飞书后台配置的 Encrypt Key（任意字符串）；配置后业务回调必须加密并校验 `X-Lark-Signature`（一次性 `url_verification` challenge 可明文）。

路由（仅在 webhook 模式注册）：

- `POST /api/feishu/events`
- `POST /api/feishu/cards`

行为：

- `url_verification` 校验 token 后返回 `{ challenge }`。
- 明文 JSON 与 AES-256-CBC 加密回调均支持；加密使用 `node:crypto`，不新增依赖。
- token 或签名失败返回 `401`；请求体上限 256KB。
- 合法消息事件立即 `200`，异步投递 Brain；不阻塞等 LLM。
- 按 `event_id` 内存去重，TTL 10 分钟、上限 1000 条；卡片缺少 event_id 时使用 `card_<messageId>_<approvalId>_<decision>` 幂等键。
- 复用 `FeishuChannelAdapter`：p2p + `FEISHU_ALLOWED_OPEN_ID` 白名单、slash commands、审批卡片与出站消息。
- 卡片回调兼容 v2 `card.action.trigger` 与旧版扁平 `action_value`；操作者非主人时返回 error toast，不投递审批。

### 2. 单机休眠与外部 cron

环境变量：

- `NEEKO_SINGLE_BOX_MODE=true`：关闭 Gateway 进程内 `GatewayPatrolScheduler` 的 `setInterval`。
- `NEEKO_INTERNAL_TOKEN`：同时用于内部路由与 cron Bearer 鉴权。

路由：

- `POST /internal/cron-patrol`，支持 `Authorization: Bearer <token>` 与旧 `x-neeko-internal-token`，使用 `timingSafeEqual`。
- 按 `Asia/Shanghai`（默认 `NEEKO_TIMEZONE`）判断：
  - `00:00–06:59` 静默；
  - `04:00` 触发 `nightly_dreaming`；
  - 其余整点触发 `gateway_patrol`；
  - body `{ "force": true }` 覆盖静默窗口。
- 事件 `source=timer`、`trustLevel=trusted`；幂等键：
  - `cron_dream:<date>`
  - `cron_patrol:<date>:<hour>`
  - `cron_patrol_force:<date>:<hour>:<nowMs>`

外部调度：`.github/workflows/neeko-patrol.yml`

- `cron: '0 * * * *'` + `workflow_dispatch`。
- `secrets.NEEKO_PUBLIC_URL` 或 `secrets.NEEKO_INTERNAL_TOKEN` 缺失时退出 `0`。
- 使用 `curl --retry 3 --retry-delay 3 --retry-all-errors`，兼容 InstaBox 冷启动 `503`。

### 3. 一键合体部署

命令：

```bash
pnpm deploy:cloud -- --box neeko-brain
pnpm deploy:cloud -- --box neeko-brain --dry-run
pnpm deploy:cloud -- --box neeko-brain --snapshot
```

`--mode allinone` 在 `deploy-instabox.ts` 中实现，保留 brain-only 模式。

落位：

- 应用目录 `/opt/neeko`
- 数据目录 `/data/neeko`
- 运行时 env `/data/neeko/runtime.env`，`chmod 600`，位于工作区沙盒目录之外

两个 systemd 单元：

- `neeko-brain.service`：`127.0.0.1:4101`，`After=neeko-gateway.service`
- `neeko-gateway.service`：`0.0.0.0:4100`，托管 `apps/client/dist`

allinone runtime env 关键项：

```dotenv
NEEKO_SINGLE_BOX_MODE=true
NEEKO_BRAIN_HOST=127.0.0.1
NEEKO_BRAIN_PORT=4101
NEEKO_BRAIN_URL=http://127.0.0.1:4101
NEEKO_GATEWAY_HOST=0.0.0.0
NEEKO_GATEWAY_PORT=4100
NEEKO_GATEWAY_URL=http://127.0.0.1:4100
NEEKO_CLIENT_DIST_DIR=/opt/neeko/apps/client/dist
NEEKO_LLM_BASE_URL=https://api.deepseek.com/v1
NEEKO_LLM_MODEL=deepseek-chat
NEEKO_PROVIDER_MODE=auto
NEEKO_LLM_JSON_MODE=auto
NEEKO_LLM_TIMEOUT_MS=30000
NEEKO_DAILY_TOKEN_BUDGET=200000
NEEKO_MAX_TOOL_TURNS=4
NEEKO_DREAMING_TIMEOUT_MS=25000
NEEKO_PERSONA_BASE_URL=
NEEKO_PERSONA_MODEL=
NEEKO_GITHUB_ALLOWED_REPOS=cs1lion/Neeko
NEEKO_WATCH_URLS=
NEEKO_CITY_NAME=Shanghai
NEEKO_LAT=31.2304
NEEKO_LON=121.4737
NEEKO_ENABLE_DEBUG_ROUTES=false
FEISHU_CONNECTION_MODE=webhook
NEEKO_INTERNAL_TOKEN=<random>
NEEKO_OWNER_TOKEN=<at-least-24-random-chars>
FEISHU_APP_ID=...
FEISHU_APP_SECRET=...
FEISHU_ALLOWED_OPEN_ID=...
FEISHU_VERIFICATION_TOKEN=...
# FEISHU_ENCRYPT_KEY=<encrypt key>
```

`NEEKO_LLM_API_KEY`、`NEEKO_PERSONA_API_KEY`、`NEEKO_GITHUB_TOKEN` 仍只走 InstaBox Org Secrets，由 `/bin/bash -lc 'set -a && source ...'` 继承，不写入 `runtime.env`。

部署后校验：

- `127.0.0.1:4101/internal/health`：`envReady.llmKeyPresent/githubTokenPresent/soulLoaded` 与 `dataDirWritable`
- `127.0.0.1:4100/api/health`：`{ ok: true }`

## Test seams

- `apps/gateway/src/__tests__/feishu-webhook.test.ts`
  - challenge/token
  - 明文 ACK + `event_id` 去重
  - 加密/签名/过期时间戳/超大 body/无 key 加密拒收
  - v2 与旧版卡片回调、越权操作者
  - webhook 模式不启动 WS transport
  - 复用 adapter 的 p2p/owner 白名单
- `apps/gateway/src/__tests__/cron-patrol.test.ts`
  - 北京时间静默、04:00 Dreaming、日间 patrol、force
  - `/internal/cron-patrol` Bearer 鉴权、未配置 503、参数校验
- `scripts/__tests__/deploy-instabox.test.ts`
  - allinone bundle 过滤
  - runtime env 仅非 443 凭证、两个 systemd 单元
  - env 校验、`--mode allinone --dry-run`、未知 mode
- 原 `feishu-channel.test.ts` / `gateway-security-and-proxy.test.ts` / `wake-and-patrol.test.ts` 保持兼容。

## Gates

```bash
pnpm typecheck
pnpm test
pnpm --filter @neeko/client build
```
