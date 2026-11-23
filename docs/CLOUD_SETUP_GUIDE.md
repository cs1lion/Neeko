# Step 4 云端安家与多通道实机点火指南（InstaBox + Gateway + 飞书/Telegram/iOS）

本文档提供零明文密钥落盘 VM 的 Step 4 实机上线清单，配套脚本 `pnpm deploy:brain` 与根目录 `Dockerfile`。

## 1. 密钥分层边界（务必先核对）

| 位置 | 允许存放的环境变量 | 禁止存放 |
| --- | --- | --- |
| **InstaBox Org Secrets** | `NEEKO_LLM_API_KEY`、`NEEKO_LLM_PERSONA_API_KEY`、`NEEKO_GITHUB_TOKEN`（细粒度 PAT，仅授权 `api.github.com` 与白名单仓库）、`NEEKO_INTERNAL_TOKEN` | 邮箱密码、飞书/Telegram 密钥 |
| **Gateway 外部托管环境变量** | `NEEKO_OWNER_ACCESS_TOKEN`（≥24 位）、`INSTABOX_API_KEY`、`INSTABOX_MACHINE_ID`、`FEISHU_*`、`TELEGRAM_*`、`BARK_PUSH_URL`、`NEEKO_IMAP_*`、`NEEKO_SMTP_*`、`NEEKO_*_WEBHOOK_SECRET` | — |
| **Brain `/data/neeko/runtime.env` (`chmod 600`)** | 模型 Base URL / Model 名、`NEEKO_DATA_DIR=/data/neeko`、`NEEKO_CLOUD_SLEEP_MODE=true`、时区与白名单仓库名 | 任何长效 API Key / PAT |

---

## 2. 第一步：创建飞书自建机器人（免备案/免公网域名）

1. 登录飞书开放平台创建企业自建应用，开启「机器人」能力。
2. 权限管理至少开通：`im:message`、`im:message:send_as_bot`、`im:message:update`、`im:message.p2p_msg:readonly`。
3. 事件订阅与卡片回调均选择 **「使用长连接接收事件（WebSocket 模式）」**，订阅 `im.message.receive_v1` 与卡片回传动作 `card.action.trigger`。
4. 获取 `App ID`、`App Secret` 及你的个人 `open_id`（`ou_...`），填入 Gateway 的 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ALLOWED_OPEN_ID`。

---

## 3. 第二步：把 Neeko 大脑送进 InstaBox

1. 在 InstaBox 控制台将以下 Org Secrets 绑定目标 Host 并授权给 `neeko-brain`：
   - `NEEKO_LLM_API_KEY` → 对应模型厂商域名（如 `api.deepseek.com` / `openrouter.ai` / `generativelanguage.googleapis.com`）
   - `NEEKO_GITHUB_TOKEN` → `api.github.com`
   - `NEEKO_INTERNAL_TOKEN` → Gateway 回推通道
2. 本地预演检查打包文件列表与 `systemd` 单元（零网络、零外部修改）：
   ```bash
   pnpm deploy:brain -- --dry-run --box neeko-brain
   ```
3. 执行一键部署（自动排除 `apps/client`、`apps/gateway`、`.env` 与 `.sqlite`，设置 `/data/neeko/runtime.env` 为 `chmod 600`，`systemd` 通过 `/bin/bash -lc` 继承 Org Secrets 占位符与 HTTPS 代理 CA 证书，并仅校验 `/internal/health` 布尔 `envReady`）：
   ```bash
   pnpm deploy:brain -- --box neeko-brain --snapshot
   ```

---

## 4. 第三步：部署常驻 Gateway（含静态 3D 客户端）

1. 本地 Docker 验证构建与启动：
   ```bash
   docker build -t neeko-gateway .
   docker run --rm -p 4100:4100 --env-file .env neeko-gateway
   ```
2. 海外轻量节点（Fly.io / Railway / VPS）直接基于根目录 `Dockerfile` 部署，并设置：
   - `NODE_ENV=production`
   - `NEEKO_OWNER_ACCESS_TOKEN=<24+位随机口令>`
   - `NEEKO_WAKE_MODE=instabox`
   - `NEEKO_PATROL_ENABLED=true`、`NEEKO_PATROL_INTERVAL_MINUTES=60`（≥45 分钟，且 `00:00–07:00` 仅保留 04:00 1 次 Dreaming，保障 InstaBox 自然满 30 分钟 Pause，零冷却撞限）
   - 若启用 Telegram Webhook，必须同时设置 `TELEGRAM_WEBHOOK_SECRET`（缺失时 Gateway 直接启动失败）
   - 若启用 GitHub / 邮箱 Webhook，生产环境必须设置 `NEEKO_GITHUB_WEBHOOK_SECRET` / `NEEKO_EMAIL_WEBHOOK_SECRET`，否则对应端点返回 `503`（fail-closed）；`/api/webhooks/website` 已不再对外暴露

---

## 5. 第四步：iPhone Safari PWA 首次解锁与多端联调验证

1. 在 iPhone Safari 打开 `https://your-neeko-gateway.example.com`，输入 `NEEKO_OWNER_ACCESS_TOKEN` 解锁（网关签发 30 天 `HttpOnly` + `SameSite=Lax` Cookie，不写 `localStorage`）。
2. 在飞书私聊发送 `/status` 核对 Brain 唤醒与今日 Token 用量；发送 `/approvals` 查看审批队列。
3. 触发高风险写操作审批后，分别在飞书或 3D 房间点击批准/拒绝，确认两端卡片与界面同步消卡。
4. 在飞书发送 `/call`，点击卡片中的 `/?callId=...` 链接（URL 不含任何密钥），确认直达已鉴权的 3D 房间接听面板。
