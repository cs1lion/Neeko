# Step 4/5 云端安家指南（InstaBox 单机合体 + 飞书 HTTP Webhook + ¥0 定时唤醒）

本文档覆盖三种部署形态，默认推荐本地开发继续用 WebSocket，线上用单台 InstaBox 合体以压到 ¥0 固定成本：

| 形态 | 适用场景 | 飞书接入 | 进程位置 |
| --- | --- | --- | --- |
| 本地 `pnpm dev:live` | 日常开发、真机调试 | WebSocket 长连接 | Gateway + Brain 本机 |
| 单机 InstaBox 合体（`pnpm deploy:cloud`） | ¥0 线上常驻、个人使用 | HTTP Webhook | Gateway + Brain 同一台 InstaBox |
| Gateway 外置 + Brain InstaBox | 多通道/公网 Gateway 独立扩容 | WebSocket 或 Webhook | Gateway 在 Fly/Railway/VPS，Brain 在 InstaBox |

---

## 1. 密钥分层边界（务必先核对）

| 位置 | 允许存放的环境变量 | 禁止存放 |
| --- | --- | --- |
| **InstaBox Org Secrets** | `NEEKO_LLM_API_KEY`、`NEEKO_PERSONA_API_KEY`（可选双模型）、`NEEKO_GITHUB_TOKEN`（细粒度 PAT，仅授权 `api.github.com` 与白名单仓库）、`TINYFISH_API_KEY`（可选 `NEEKO_SEARCH_API_KEY`，**仅授权 `api.search.tinyfish.ai`**）、`NEEKO_AGNES_API_KEY`（国际站）、`NEEKO_AGNES_API_KEY_CN`（中国区，独立绑定，见 §3.5） | 邮箱密码、飞书/Telegram 密钥、Owner Token |
| **Gateway 外部托管环境变量** | `NEEKO_OWNER_TOKEN`（canonical，≥24 位；兼容旧名 `NEEKO_OWNER_ACCESS_TOKEN`）、`NEEKO_INTERNAL_TOKEN`（外置 Gateway 与 Brain 互信）、`INSTABOX_API_KEY`、`INSTABOX_MACHINE_ID`、`FEISHU_*`、`TELEGRAM_*`、`BARK_PUSH_URL`、`NEEKO_IMAP_*`、`NEEKO_SMTP_*`、`NEEKO_*_WEBHOOK_SECRET` | — |
| **单机 `/data/neeko/runtime.env` (`chmod 600`)** | 非密钥配置（URL/端口/时区/模型名），以及**仅限单机合体**的非 443 代理凭证：`NEEKO_INTERNAL_TOKEN`、`NEEKO_OWNER_TOKEN`、`FEISHU_APP_ID/SECRET`、`FEISHU_VERIFICATION_TOKEN`、`FEISHU_ENCRYPT_KEY` | `NEEKO_LLM_API_KEY`、`NEEKO_GITHUB_TOKEN` 等 443 代理密钥 |

单机合体的 `runtime.env` 由 `deploy-instabox --mode allinone` 写入，严格位于工作区沙盒目录之外（`/data/neeko/runtime.env`），文件权限 `600`。`NEEKO_LLM_API_KEY` / `NEEKO_GITHUB_TOKEN` 仍只放在 InstaBox Org Secrets，由三个 systemd 单元的 `/bin/bash -lc 'set -a && source ...'` 继承，不落盘。

变量命名以 canonical 为准：`NEEKO_PROVIDER_MODE`、`NEEKO_DAILY_TOKEN_BUDGET`、`NEEKO_PERSONA_BASE_URL` / `NEEKO_PERSONA_MODEL` / `NEEKO_PERSONA_API_KEY`。旧部署仍可用 `NEEKO_LLM_PROVIDER`、`NEEKO_LLM_DAILY_TOKEN_BUDGET`、`NEEKO_LLM_PERSONA_*` 作为兼容别名，但新配置不要再写旧名。

---

## 2. 飞书自建机器人：两种连接模式

登录飞书开放平台创建企业自建应用，开启「机器人」能力。权限至少开通：`im:message`、`im:message:send_as_bot`、`im:message:update`、`im:message.p2p_msg:readonly`。

### 2.1 本地开发：WebSocket 长连接（默认，不需要公网域名）

1. 「事件订阅」选择 **使用长连接接收事件（WebSocket 模式）**，订阅 `im.message.receive_v1`。
2. 卡片回调选择长连接，订阅 `card.action.trigger`。
3. Gateway 保持默认：
   ```dotenv
   FEISHU_CONNECTION_MODE=ws
   FEISHU_APP_ID=cli_xxx
   FEISHU_APP_SECRET=xxx
   FEISHU_ALLOWED_OPEN_ID=ou_xxx
   ```
4. `pnpm dev:live` 会启动 `WSClient`，日志出现 `websocket long-connection ready`。

### 2.2 单机线上：HTTP Webhook + 卡片回调 URL

先把 InstaBox 的公网 443 域名准备好（下文用 `https://neeko.example.com` 代指），再在飞书开发者后台切换：

1. **事件订阅** → 选择「将事件发送至开发者服务器」→ 请求地址填：
   ```
   https://neeko.example.com/api/feishu/events
   ```
2. 订阅事件 `im.message.receive_v1`；把后台的 **Verification Token** 填入 Gateway 的 `FEISHU_VERIFICATION_TOKEN`。如果后台开启了 Encrypt Key，把后台的 Encrypt Key 填入 `FEISHU_ENCRYPT_KEY`（飞书会用 SHA256 派生 AES 密钥，Key 本身不必是 32 字节）。
3. **卡片回调** → 选择「将回调发送至开发者服务器」→ 请求地址填：
   ```
   https://neeko.example.com/api/feishu/cards
   ```
4. 订阅 `card.action.trigger`。卡片按钮的 `value` 保持 `approvalId` + `decision`（`approved` / `rejected`）。
5. Gateway 环境变量切换为：
   ```dotenv
   FEISHU_CONNECTION_MODE=webhook
   FEISHU_VERIFICATION_TOKEN=xxx
   # 可选；设置后业务回调必须加密并校验 X-Lark-Signature（一次性 url_verification challenge 除外）
   FEISHU_ENCRYPT_KEY=feishu-encrypt-key
   ```
6. 保存后飞书会立即发起 `url_verification`，Gateway 校验 token 后返回 `{ "challenge": "..." }`，后台显示验证通过。

实现行为：

- `POST /api/feishu/events` 支持 `url_verification`、纯明文 JSON、可选 AES-256-CBC 加密（Node 内置 `node:crypto`，无第三方依赖）。
- Token 或 `X-Lark-Signature` 校验失败一律 `401`；签名时间窗 ±5 分钟。
- 合法消息事件**先返回 HTTP 200**，再异步投递 Brain，避免飞书 3 秒超时。
- 按 `event_id` 内存去重（TTL 10 分钟、上限 1000 条），飞书 503 重试不会重复回复。
- 复用现有 `FeishuChannelAdapter`：仅 p2p、`FEISHU_ALLOWED_OPEN_ID` 白名单、`/status` `/approvals` `/dream` `/call` 命令、审批卡片与出站消息全部保持一致。
- `POST /api/feishu/cards` 同时兼容 v2 `card.action.trigger` 与旧版扁平动作回调；操作者不是 `FEISHU_ALLOWED_OPEN_ID` 时返回 error toast 且不投递审批，授权操作会投递 Brain 并同步更新双端审批卡。

> 同一时间只选一种连接模式。切到 Webhook 后不要再让同一飞书应用跑 WebSocket，否则可能收到重复事件。本地开发仍用 `FEISHU_CONNECTION_MODE=ws`。

### 2.3 进阶：Cloudflare Worker 边缘门房（消除休眠 15 秒重试 + 半秒表情回执）

当控制盒允许空闲休眠时，飞书直连 Webhook 在冷启动期间超过 3 秒会触发飞书约 15 秒的退避重试，且等待期间没有任何提示。可在飞书与控制盒之间前置一个零依赖的 Cloudflare Worker（[worker.mjs](../deploy/feishu-worker/worker.mjs)、[wrangler.toml.example](../deploy/feishu-worker/wrangler.toml.example)），无需修改 Gateway 代码：

- **秒回 `200`**：边缘校验 Token / `X-Lark-Signature`（支持明文、AES-256-CBC 加密与 `url_verification`）后 300ms 内返回 `200`，消除飞书退避重试。
- **即时标识**：对 `FEISHU_ALLOWED_OPEN_ID` 的私聊文本立即贴表情回应（默认 `OnIt`，可设 `FEISHU_ACK_EMOJI=none` 关闭）。
- **原样透传 + 快速唤醒重试**：保留原始请求字节与飞书签名头，按 1–2.5 秒短间隔在约 24 秒预算内重试转发 `/api/feishu/events`；可选配置 `INSTABOX_API_KEY` + `INSTABOX_MACHINE_ID` 在首个 `503` 时主动触发唤醒。
- **卡片回调降级**：`/api/feishu/cards` 限时约 2.2 秒透传；若控制盒仍在休眠，立刻返回“正在唤醒 Neeko 大脑，请 5 秒后再点一次”并在后台唤醒健康接口。

部署要点：
1. 在飞书开放平台补充权限 **`im:message.reaction:write_only`** 并重新发布应用版本。
2. 复制 `deploy/feishu-worker/wrangler.toml.example` 为 `deploy/feishu-worker/wrangler.toml`（已加入 `.gitignore`），填写 `NEEKO_UPSTREAM_ORIGIN`。
3. 在 `deploy/feishu-worker/` 执行 `npx wrangler deploy`，并通过 `npx wrangler secret put` 写入 `FEISHU_VERIFICATION_TOKEN`、`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ALLOWED_OPEN_ID`（以及按需写入 `FEISHU_ENCRYPT_KEY`、`INSTABOX_API_KEY`、`INSTABOX_MACHINE_ID`）。切勿把大模型密钥或 `NEEKO_OWNER_TOKEN` 放进 Worker。
4. 将飞书后台事件订阅地址改为 `https://<你的-worker>.workers.dev/api/feishu/events`，卡片回调地址改为 `https://<你的-worker>.workers.dev/api/feishu/cards`。

### 2.4 推荐：阿里云 FC 3.0（中国香港）边缘门房

飞书（国内）服务器无法访问 `*.workers.dev`（保存请求地址会报“请求3秒超时”，Cloudflare 侧无请求日志）。改用 **阿里云函数计算 FC 3.0 中国香港地域（`cn-hongkong`）** 的事件函数 + HTTP 触发器：自带 `*.fcapp.run` HTTPS 域名，飞书可直连，出站到海外 InstaBox 也干净，无需域名/备案。

- **代码**：[fc-handler.mjs](../deploy/feishu-worker/fc-handler.mjs) 复用 [worker.mjs](../deploy/feishu-worker/worker.mjs) 的验签/解密/表情/重试逻辑，无需改 Gateway。
- **关键差异（CPU 冻结）**：FC 按量实例在同步 HTTP 响应结束后会冻结 CPU，不能照搬 Worker 的 `waitUntil` 后台任务。`fc-handler.mjs` 采用“同步入口 + 异步自调用”：
  1. 同步入口完成验签/解密/`url_verification`，同步贴 `OnIt` 表情（上限 1.2 秒），再用请求头 `X-Fc-Invocation-Type: Async` 把原始字节和飞书签名头异步投递给同一函数，立刻回飞书 `200`。
  2. 异步调用（独立 CPU 预算）重新验签后跑 24 秒短间隔重试转发 `/api/feishu/events`；卡片回调在休眠降级时异步轮询 `/api/health`。
  3. 异步任务用 `x-neeko-fc-task` + `x-neeko-fc-task-auth` 区分与防伪，公网伪造会直接忽略。
- **部署要点**：
  1. 新建事件函数（地域选中国香港），运行环境选控制台内置的 **Node.js 20**（当前最高版本），代码包 ZIP 根目录放 `worker.mjs` + `fc-handler.mjs`，请求处理程序填 **`fc-handler.handler`**，执行超时时间 **60 秒**。
  2. 环境变量（JSON 模式粘贴）：`NEEKO_UPSTREAM_ORIGIN`、`FEISHU_DOMAIN=feishu`、`FEISHU_ACK_EMOJI=OnIt`、`FEISHU_VERIFICATION_TOKEN`、`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ALLOWED_OPEN_ID`、`FEISHU_ENCRYPT_KEY`。不需要把大模型密钥或 `NEEKO_OWNER_TOKEN` 放进来。
  3. 创建 **HTTP 触发器**：认证方式选 **无需认证**，请求方法保留 GET/POST（POST 必需），CORS 禁用；拿到公网地址 `https://<trigger>.cn-hongkong.fcapp.run`。
  4. 飞书后台事件订阅地址填 `https://<trigger>.cn-hongkong.fcapp.run/api/feishu/events`，卡片回调地址填 `https://.../api/feishu/cards`；`url_verification` 由函数直接秒过。
- **可选唤醒**：`INSTABOX_API_KEY` / `INSTABOX_MACHINE_ID` 第一版可不配（HTTP 重试本身会触发 InstaBox 按需唤醒)；若实测休眠首句 24 秒内仍未醒，再加这两个环境变量即可生效。
- **注意**：FC 默认未开启 SLS 日志（会产生少量费用）；本机若走 Clash 等代理，`*.fcapp.run` 可能因 fake-IP 握手失败，可用 `curl --resolve <host>:443:<真实IP>` 验证，不影响飞书直连。

---

## 3. 单机 InstaBox 合体部署（¥0 固定成本）

`pnpm deploy:cloud` 会自动读取仓库根 `.env`（已有 shell 环境变量优先，且不会打印值）；也可以直接用 shell 环境变量覆盖。

### 3.1 前置条件

- 一台 InstaBox（默认 box 名 `neeko-brain`，也可用 `--box` 指定）。
- InstaBox Org Secrets 已绑定并授权：
  - `NEEKO_LLM_API_KEY` → 模型厂商域名
  - `NEEKO_GITHUB_TOKEN` → `api.github.com`
  - `TINYFISH_API_KEY`（或 `NEEKO_SEARCH_API_KEY`）→ **仅** `api.search.tinyfish.ai`（保持账号在 **Hobby** 免费计划：12,000 次/天、30 次/分，超额硬性 429 不扣费；**不要**授权 `agent.tinyfish.ai` 或 `api.browser.tinyfish.ai`）
- 本地已登录 `instabox` CLI，并能 `instabox exec <box> -- true`。
- 公网 443 域名已指向 InstaBox 的 Gateway 端口（4100）。

### 3.2 本地预演（零网络、零外部修改）

```bash
pnpm deploy:cloud -- --dry-run --box neeko-brain
```

预演会打印：

- 合体 bundle 文件数量（brain + gateway + model-gateway + `apps/client/dist`，排除 `.env`、sqlite、测试、`node_modules`）
- `runtime.env` 的**键名列表**（值全部脱敏，不打印 secret）
- `neeko-gateway.service` / `neeko-brain.service` / `neeko-model-gateway.service` 三个 systemd 单元

### 3.3 正式部署

```bash
# 先在本地构建 @neeko/client，再打包上传、安装三个 systemd 服务并做健康检查
pnpm deploy:cloud -- --box neeko-brain --snapshot
```

脚本会按 **备份 → staged 安装 → 原子切换 → 健康检查 → 清理** 的顺序执行，而不是直接清空 `/opt/neeko`：

1. 本地执行 `pnpm --filter @neeko/client build`，把生产包 `apps/client/dist` 一并打包。
2. **部署前备份**：备份目录 `/data/neeko/backups/pre-deploy-<ts>/` 只收纳 `/data/neeko` 下 SQLite 在线备份、`runtime.env` / `runtime.voice.env` 与 `/etc/systemd/system/neeko-*.service`；旧 `/opt/neeko` 代码树不在此归档（swap 时保留为 `/opt/neeko.old`）。随后做一次 best-effort `instabox snapshot save`（`--no-pre-snapshot` 可跳过快照步骤，备份目录仍会生成）。
3. **staged 安装**：bundle 先解到 `/opt/neeko.new` 并在其中 `pnpm install --frozen-lockfile`，不触碰正在运行的 `/opt/neeko`。
4. **原子切换**：健康检查通过前，旧树保留为 `/opt/neeko.old`；新树就绪后 swap 为 `/opt/neeko`，写入 `/data/neeko/runtime.env`（`chmod 600`，位于工作区沙盒目录之外）并安装三个 unit。
5. **健康检查**：校验 `127.0.0.1:4101/internal/health` 的 `envReady`、`127.0.0.1:4102/health` 的 `{ ok: true }` 与 `127.0.0.1:4100/api/health` 的 `{ ok: true }`；全绿后清理 `/opt/neeko.old`（staged 已切为 `/opt/neeko`）。
6. **失败回滚**：回滚针对 swap 之后的步骤——swap 前失败不会触碰线上树；swap 后若健康检查不通过，由 `/opt/neeko.old` 恢复旧树、从备份目录恢复 `runtime.env` / `runtime.voice.env` / unit 并重启对应服务，现场保留供排查。
7. **部署台账**：`/opt/neeko/.deploy-meta.json` 记录 `commit`、`deployedAt`、`mode`（allinone / 其他），便于核对现网版本与回滚定位。

`runtime.env` 包含：

- `NEEKO_SINGLE_BOX_MODE=true`
- `NEEKO_BRAIN_HOST=127.0.0.1` / `NEEKO_BRAIN_PORT=4101`
- `NEEKO_GATEWAY_HOST=0.0.0.0` / `NEEKO_GATEWAY_PORT=4100`
- `NEEKO_BRAIN_URL=http://127.0.0.1:4101` / `NEEKO_GATEWAY_URL=http://127.0.0.1:4100`
- `NEEKO_MODEL_GATEWAY_HOST=127.0.0.1` / `NEEKO_MODEL_GATEWAY_PORT=4102` / `NEEKO_MODEL_GATEWAY_URL=http://127.0.0.1:4102` / `NEEKO_MODEL_GATEWAY_EXTRA_HOSTS=<Tailscale IP>`
- `NEEKO_CLIENT_DIST_DIR=/opt/neeko/apps/client/dist`
- `FEISHU_CONNECTION_MODE=webhook`
- `NEEKO_INTERNAL_TOKEN` / `NEEKO_OWNER_TOKEN` / `FEISHU_*`
- LLM：`NEEKO_LLM_BASE_URL` / `NEEKO_LLM_MODEL`、`NEEKO_PROVIDER_MODE`、`NEEKO_LLM_JSON_MODE`、`NEEKO_LLM_TIMEOUT_MS`、`NEEKO_DAILY_TOKEN_BUDGET`、`NEEKO_MAX_TOOL_TURNS`、`NEEKO_DREAMING_TIMEOUT_MS`、可选 `NEEKO_PERSONA_BASE_URL` / `NEEKO_PERSONA_MODEL`
- 工具：`NEEKO_GITHUB_ALLOWED_REPOS`、`NEEKO_WATCH_URLS`、`NEEKO_CITY_NAME` / `NEEKO_LAT` / `NEEKO_LON`、`NEEKO_SOUL_PATH`、`NEEKO_ENABLE_DEBUG_ROUTES`

三个 unit 与监听：

- `neeko-model-gateway.service`：`127.0.0.1:4102`（+ `EXTRA_HOSTS` 白名单），`After=network-online.target tailscaled.service`。
- `neeko-brain.service`：`127.0.0.1:4101`，依赖 model-gateway / gateway 就绪后启动。
- `neeko-gateway.service`：`0.0.0.0:4100`，托管 `apps/client/dist`。

可选参数：

```bash
pnpm deploy:cloud -- --box neeko-brain --dry-run
pnpm deploy:cloud -- --box neeko-brain --snapshot
pnpm deploy:cloud -- --box neeko-brain --no-pre-snapshot
pnpm deploy:cloud -- --box neeko-brain --skip-client-build
```

> `--skip-client-build` 仅在你已手动构建过 `apps/client/dist` 时使用，否则脚本会因缺少 `index.html` 失败。

### 3.4 环境变量样例（单机）

```dotenv
NODE_ENV=production
NEEKO_SINGLE_BOX_MODE=true
NEEKO_BRAIN_HOST=127.0.0.1
NEEKO_BRAIN_PORT=4101
NEEKO_GATEWAY_HOST=0.0.0.0
NEEKO_GATEWAY_PORT=4100
NEEKO_BRAIN_URL=http://127.0.0.1:4101
NEEKO_GATEWAY_URL=http://127.0.0.1:4100
NEEKO_CLIENT_DIST_DIR=/opt/neeko/apps/client/dist
NEEKO_DATA_DIR=/data/neeko
NEEKO_CLOUD_SLEEP_MODE=true
NEEKO_WAKE_MODE=local
NEEKO_PATROL_ENABLED=false
NEEKO_TIMEZONE=Asia/Shanghai
NEEKO_PUBLIC_ORIGIN=https://neeko.example.com
NEEKO_INTERNAL_TOKEN=<random>
NEEKO_OWNER_TOKEN=<at-least-24-random-chars>

# LLM reasoning brain (base URL/model are runtime; API key stays in Org Secrets)
NEEKO_LLM_BASE_URL=https://api.deepseek.com/v1
NEEKO_LLM_MODEL=deepseek-chat
NEEKO_PROVIDER_MODE=auto
NEEKO_LLM_JSON_MODE=auto
NEEKO_LLM_TIMEOUT_MS=30000
NEEKO_DAILY_TOKEN_BUDGET=200000
NEEKO_MAX_TOOL_TURNS=4
NEEKO_DREAMING_TIMEOUT_MS=25000

# Optional persona brain (defaults to the reasoning model)
NEEKO_PERSONA_BASE_URL=
NEEKO_PERSONA_MODEL=

# Central model gateway (:4102, loopback; EXTRA_HOSTS is Tailscale/intranet only)
NEEKO_MODEL_GATEWAY_HOST=127.0.0.1
NEEKO_MODEL_GATEWAY_PORT=4102
NEEKO_MODEL_GATEWAY_URL=http://127.0.0.1:4102
# NEEKO_MODEL_GATEWAY_EXTRA_HOSTS=100.104.222.121

# Agnes dual-region (keys stay in Org Secrets; values are placeholders here)
NEEKO_AGNES_BASE_URL_INTL=https://apihub.agnes-ai.com
NEEKO_AGNES_BASE_URL_CN=https://api.agnes-ai.cn
# NEEKO_AGNES_API_KEY=            # INTL key (default apihub.agnes-ai.com)
# NEEKO_AGNES_API_KEY_CN=         # CN key, independently bound to api.agnes-ai.cn

# Voice LLM route: auto | gateway | direct (see §3.5)
NEEKO_VOICE_LLM_ROUTE=auto

# Optional non-secret tools / debug
NEEKO_GITHUB_ALLOWED_REPOS=cs1lion/Neeko
NEEKO_WATCH_URLS=
NEEKO_CITY_NAME=Shanghai
NEEKO_LAT=31.2304
NEEKO_LON=121.4737
NEEKO_SOUL_PATH=
NEEKO_ENABLE_DEBUG_ROUTES=false

FEISHU_CONNECTION_MODE=webhook
FEISHU_DOMAIN=feishu
FEISHU_APP_ID=<cli_xxx>
FEISHU_APP_SECRET=<secret>
FEISHU_ALLOWED_OPEN_ID=<ou_xxx>
FEISHU_VERIFICATION_TOKEN=<token>
# FEISHU_ENCRYPT_KEY=<encrypt key>
```

`NEEKO_LLM_API_KEY`、`NEEKO_PERSONA_API_KEY`、`NEEKO_GITHUB_TOKEN` 只放 InstaBox Org Secrets，不写进 `runtime.env`。

> 单机合体的 `runtime.env` 不写入 IMAP/SMTP App Password，也不自动开启 `NEEKO_ENABLE_EMAIL_TOOL`；邮箱工具继续走「Gateway 外置 + InstaBox Brain」形态（见第 5 节）。

### 3.5 模型网关、Agnes 双区与语音路由治理

**监听与暴露**：

- `neeko-model-gateway` 默认只绑 `127.0.0.1:4102`；`NEEKO_MODEL_GATEWAY_EXTRA_HOSTS` 逗号分隔追加 Tailscale / 私网 IP 白名单（如 `100.104.222.121`）。Cloudflare Worker / 阿里云 FC 门房经 Tailscale 回源到盒子；**不要把 4102、4101 暴露到公网**。
- `NEEKO_MODEL_PROXY_TOKEN` 与 `NEEKO_INTERNAL_TOKEN` 不同：仅放行 `/v1/*` 白名单 profile，访问 `/internal/*`、`/health/quota`、decision profile 返回 403。

**Agnes 双区 Secret**：

- `NEEKO_AGNES_API_KEY` 绑国际站 `apihub.agnes-ai.com`（旧别名 `NEEKO_AGNES_API_KEY_INTL` 仍读）；`NEEKO_AGNES_API_KEY_CN` 独立绑 `api.agnes-ai.cn`。
- 未绑 CN key 时，CN 通道回退复用共享 key；单区 401/403 按区域退避重试，不再整轮误杀。显式 `NEEKO_AGNES_BASE_URL_CN` 兼容复用共享 key。
- 400 / 422 等请求体错误不重试；错误日志里的签名 / Key 一律脱敏。

**语音 LLM 路由（`NEEKO_VOICE_LLM_ROUTE=auto|gateway|direct`）**：

- `auto`（缺省）：配了专用语音 `NEEKO_VOICE_LLM_BASE_URL` + `NEEKO_VOICE_LLM_API_KEY` 时直连豁免、保 TTFT；未配专用语音 key 时，文本 / 视觉经 `:4102`，带 `x-neeko-profile: text.reason | vision`。
- `gateway`：即使有专用 key 也强制走 `:4102`。
- `direct`：强制直连专用 / 基础模型（TTFT 豁免，不带网关头）。
- ASR、TTS、Agnes Video **不经** `:4102`；Fast Decision 走 `/internal/decision`。

---

## 4. 单机休眠友好：外部定时唤醒（GitHub Actions）

InstaBox 空闲 30 分钟会自动休眠。单机模式做了两层配合：

1. Gateway 启动时读取 `NEEKO_SINGLE_BOX_MODE=true`，**不注册进程内 `setInterval` 巡检**，避免自己把机器一直唤醒。
2. GitHub Actions 每小时调用一次 `POST /internal/cron-patrol`：
   - 北京时间 `00:00–07:00` 静默，不产生日常 patrol；
   - `04:00` 触发一次夜间 Dreaming；
   - 其余整点触发 `gateway_patrol`；
   - 请求体 `{ "force": true }` 可覆盖静默窗口，强制执行 patrol。

### 4.1 配置 GitHub Secrets

在仓库 Settings → Secrets and variables → Actions 添加：

| Secret | 含义 |
| --- | --- |
| `NEEKO_PUBLIC_URL` | 单机 Gateway 公网地址，如 `https://neeko.example.com`（不要带结尾 `/`） |
| `NEEKO_INTERNAL_TOKEN` | 与 `/data/neeko/runtime.env` 中相同的内部令牌 |

任一缺失时，`.github/workflows/neeko-patrol.yml` 会打印跳过信息并以 `0` 退出，不会让仓库变红。

`NEEKO_PUBLIC_URL` 只作为 GitHub Actions Secret 使用，不是 `/data/neeko/runtime.env` 或 `.env.example` 中的变量；单机运行时对应变量是 `NEEKO_PUBLIC_ORIGIN`。

### 4.2 手动触发

Actions → **Neeko Patrol** → Run workflow，可勾选 `force` 跳过静默窗口。

### 4.3 首次唤醒 503 兼容

InstaBox 休眠时首个请求可能返回 `503`。workflow 使用：

```bash
curl --retry 3 --retry-delay 3 --retry-all-errors ...
```

最多重试 3 次，覆盖 InstaBox 冷启动窗口；仍失败才退出非 0。飞书 Webhook 自身也建议在开发者后台保留重试；若冷启动超过 3 秒，飞书可能会重试事件，Gateway 侧 `event_id` 去重会避免重复回复。

---

## 5. 外置 Gateway 形态（保留）

若 Gateway 不放在 InstaBox，可继续用根目录 `Dockerfile` 部署到 Fly.io / Railway / VPS：

```bash
docker build -t neeko-gateway .
docker run --rm -p 4100:4100 --env-file .env neeko-gateway
```

需要设置：

- `NODE_ENV=production`
- `NEEKO_OWNER_TOKEN=<24+位随机口令>`（旧部署可继续用 `NEEKO_OWNER_ACCESS_TOKEN`）
- `NEEKO_INTERNAL_TOKEN=<与 Brain 相同>`（Gateway 回推 `/internal/brain-events`）
- `NEEKO_BRAIN_URL=<Brain 地址>`、`NEEKO_PUBLIC_ORIGIN=<公网 HTTPS 地址>`
- `NEEKO_WAKE_MODE=instabox`；InstaBox 侧 `INSTABOX_BOX_NAME` / `INSTABOX_MACHINE_ID` / `INSTABOX_API_KEY`；自托管 API 可另设 `INSTABOX_API_BASE_URL`
- Telegram：`TELEGRAM_BOT_TOKEN` / `TELEGRAM_ALLOWED_USER_ID` / `TELEGRAM_MODE`，Webhook 模式另加 `TELEGRAM_WEBHOOK_SECRET`
- `NEEKO_PATROL_ENABLED=true`、`NEEKO_PATROL_INTERVAL_MINUTES=60`（≥45 分钟；`00:00–07:00` 仅保留 04:00 1 次 Dreaming）
- Telegram Webhook 必须同时设置 `TELEGRAM_WEBHOOK_SECRET`（缺失时启动失败）
- GitHub / 邮箱 Webhook 生产必须设置 `NEEKO_GITHUB_WEBHOOK_SECRET` / `NEEKO_EMAIL_WEBHOOK_SECRET`，否则端点 `503`（fail-closed）
- 如启用邮箱工具：`NEEKO_ENABLE_EMAIL_TOOL=true`，并配置 `NEEKO_IMAP_*` / `NEEKO_SMTP_*`（含 `NEEKO_IMAP_SECURE` / `NEEKO_SMTP_SECURE`）
- 邮箱可选限流/过滤：`NEEKO_EMAIL_MAX_SENDS_PER_HOUR`、`NEEKO_VIP_EMAIL_SENDERS`、`NEEKO_VIP_EMAIL_KEYWORDS`、`NEEKO_SMTP_FROM`
- 可选：需要出网代理时设 `HTTPS_PROXY`；Bark 分组设 `BARK_GROUP`

此形态不要设置 `NEEKO_SINGLE_BOX_MODE=true`，否则会关闭进程内巡检；外部 cron 仅适用于单机合体。

---

## 6. iPhone Safari PWA 首次解锁与联调

1. 在 iPhone Safari 打开 `https://neeko.example.com`，输入 `NEEKO_OWNER_TOKEN` 解锁（网关签发 30 天 `HttpOnly` + `SameSite=Lax` Cookie，不写 `localStorage`）。
2. 飞书私聊 `/status` 核对 Brain 唤醒与今日 Token 用量；`/approvals` 查看审批队列；`/dream` 手动触发 Dreaming；`/call` 发起 3D 房间通话邀请。
3. 触发高风险写操作审批后，分别在飞书或 3D 房间点击批准/拒绝，确认两端卡片同步消卡。
4. 点击 `/call` 卡片中的 `/?callId=...` 链接（URL 不含任何密钥），确认直达已鉴权的 3D 房间接听面板。

---

## 7. 排障速查

| 现象 | 排查 |
| --- | --- |
| 飞书后台 URL 校验失败 | `FEISHU_CONNECTION_MODE` 是否为 `webhook`、`FEISHU_VERIFICATION_TOKEN` 是否与后台一致、公网 443 是否可达 `/api/feishu/events` |
| Webhook 一直 401 | Token 不匹配；或开启 `FEISHU_ENCRYPT_KEY` 后请求没有 `X-Lark-Signature` / 时间戳超出 ±5 分钟 |
| 卡片回调 401 | 回调 URL 是否填 `/api/feishu/cards`；Encrypt Key 是否与后台一致 |
| 飞书重复回复 | 确认没有同时开 WebSocket 和 Webhook；同 `event_id` 会被 10 分钟内存去重 |
| 单机不巡检 | 检查 `NEEKO_SINGLE_BOX_MODE=true` 是否为预期；外部 cron 是否配置 `NEEKO_PUBLIC_URL` / `NEEKO_INTERNAL_TOKEN` |
| 部署后 4100 不通 | 看 `journalctl -u neeko-gateway.service`；确认 `apps/client/dist/index.html` 存在、`NEEKO_CLIENT_DIST_DIR` 正确 |
| 部署后 4101 envReady false | `journalctl -u neeko-brain.service`；确认 Org Secrets 中 LLM/GitHub Key 已绑定且 443 代理域名正确 |
