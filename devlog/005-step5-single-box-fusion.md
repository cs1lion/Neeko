---
id: "005"
title: "005 - Step 5：¥0 单台 InstaBox 合体、飞书 HTTP Webhook 与外部 cron 唤醒"
date: "2026-11-23"
phase: "Phase 5"
status: "Done"
topics: ["instabox", "single-box", "feishu", "webhook", "encrypt", "cron", "github-actions", "systemd", "deploy", "gateway", "brain", "security"]
decisions: ["ADR-002", "ADR-007", "ADR-008"]
---

# 005 · Step 5：¥0 单台 InstaBox 合体、飞书 HTTP Webhook 与外部 cron 唤醒

## 1. 今日目标（Goal）

- 把「Gateway 外置 + Brain 在 InstaBox」的两机拓扑压成一台 ¥0 盒子：Gateway 监听 `0.0.0.0:4100` 并托管 3D 客户端，Brain 只监听 `127.0.0.1:4101`。
- 飞书从只支持 WebSocket 长连接，扩展为可选 HTTP Webhook（含加密、签名、`url_verification`、事件去重与卡片回调），同时不破坏本地 `dev:live` 的 WS 体验。
- 单机空间不再跑进程内巡检，改用 GitHub Actions 每小时外部唤醒 `/internal/cron-patrol`，让 InstaBox 仍能 30 分钟空闲休眠。
- `pnpm deploy:cloud` 一键构建 Client、同步双服务、写入 0600 runtime env，并自动校验两个健康端点。

## 2. 核心决策（Key Decisions）

- **连接模式显式互斥**：`FEISHU_CONNECTION_MODE=ws|webhook` 默认 `ws`；webhook 模式不启动 WSClient，只挂 `POST /api/feishu/events` 与 `POST /api/feishu/cards`。同一应用不要同时开两种模式。
- **先 ACK 再投递**：消息事件校验 token/签名后立即 HTTP 200，再异步进入现有 `FeishuChannelAdapter`；避免飞书 3 秒超时。`event_id` 以 10 分钟 TTL / 1000 条上限内存去重。
- **加密零依赖**：`FEISHU_ENCRYPT_KEY` 使用 `node:crypto` AES-256-CBC；签名 `sha256(timestamp + nonce + key + rawBody)`，时间窗 ±5 分钟。无 key 允许明文；带 `encrypt` 但无 key 一律 401。
- **复用单主人边界**：Webhook 不新建一套鉴权；消息继续走 p2p + `FEISHU_ALLOWED_OPEN_ID`，卡片继续由 adapter 校验操作者并投递审批事件。
- **休眠友好**：`NEEKO_SINGLE_BOX_MODE=true` 时不创建 `GatewayPatrolScheduler` 的 `setInterval`；外部 cron 按北京时间静默 00:00–06:59，04:00 只发 Dreaming，其余整点 patrol，`force` 可覆盖。
- **密钥分层修订**：LLM/GitHub 443 代理密钥仍只在 InstaBox Org Secrets，由 `/bin/bash -lc` 继承；单机 runtime env 只额外承载非 443 的 Owner/Internal/Feishu 凭证，`chmod 600` 且位于 `/data/neeko`（工作区沙盒外）。

## 3. 实现与验证（Implementation & Verification）

- **Gateway**：新增 `feishu-webhook.ts`、`cron-patrol.ts`；`feishu-adapter.ts` 增加 v2/旧版解析与 `connectionMode`；`gateway-server.ts` 增加 `/internal/cron-patrol`；`main.ts` 接入两条 Feishu 路由、cron 服务与 single-box 开关。
- **部署**：`deploy-instabox.ts` 新增 `--mode allinone` / `--dry-run` / `--snapshot` / `--skip-client-build`；构建 `apps/client/dist`，写两个 systemd 单元，校验 `4101/internal/health` 与 `4100/api/health`；`package.json` 增加 `deploy:cloud`。
- **CI**：`.github/workflows/neeko-patrol.yml` 每小时 + 手动触发；secrets 缺失跳过；配置时用 `curl --retry 3 --retry-delay 3 --retry-all-errors` 调 cron。
- **门禁结果**：
  - `pnpm typecheck`：5 个 workspace 子包 + scripts 全绿。
  - `pnpm test`：**36 个测试文件 / 155 条用例** 全部通过。
  - `pnpm --filter @neeko/client build`：Vite 生产构建通过。
- **未做实机验证**：未执行真实 InstaBox 部署、未在飞书开发者后台切换线上回调；公网 Webhook/卡片回调需真实域名与 Org Secrets 后按 `docs/CLOUD_SETUP_GUIDE.md` 点火。

## 4. 踩坑笔记（Pitfalls & Notes）

1. **Webhook 秒回必须与业务解耦**：如果 `await adapter.handleTextMessage()` 再发 200，冷启动的 LLM 会把飞书 3 秒预算吃光；正确顺序是 token/签名/去重后立刻 ACK，业务 Promise 只挂 `.catch` 日志。
2. **Encrypt Key 不能半开**：设置 key 后业务事件必须带 `encrypt` + 合法签名；仅放行飞书一次性 `url_verification` 明文 challenge（仍需 Verification Token），否则后台首次配置 URL 可能校验失败。
3. **Feishu AES 不是直接把 Key 当 AES key**：飞书密文是 `base64(iv[16] + AES-256-CBC(SHA256(EncryptKey), PKCS7(body)))`；IV 在密文前缀里，EncryptKey 是任意字符串。早期实现误把 Key 当 32 字节 AES key 会导致线上解密失败。
4. **事件重试会重复回复**：飞书 503 重试同一 `event_id`，Gateway 侧内存去重必须先于 adapter 的 `seenMessageIds`，否则同一条消息仍可能二次进 Brain。
5. **单机巡检会打死休眠**：`NEEKO_SINGLE_BOX_MODE` 必须比 `NEEKO_PATROL_ENABLED` 优先级高，否则运维残留的 true 会让盒子永不休眠。
6. **runtime env 的 shell 转义**：文件由 `source` 读取，含 `$`/引号的值必须单引号转义；部署脚本已对非安全字符加引号，避免 token 被 shell 展开。

### 4.1 后续审计：env 与云端指南对齐

- `.env.example` 与 `docs/CLOUD_SETUP_GUIDE.md` 统一使用 canonical 名称：`NEEKO_PROVIDER_MODE`、`NEEKO_DAILY_TOKEN_BUDGET`、`NEEKO_PERSONA_*`；旧名 `NEEKO_LLM_PROVIDER`、`NEEKO_LLM_DAILY_TOKEN_BUDGET`、`NEEKO_LLM_PERSONA_*` 仅作兼容别名。
- `deploy-instabox.ts` 现在会读取仓库根 `.env`（已有 shell 环境优先、值不打印），并输出 canonical runtime 键；`pnpm deploy:cloud -- --dry-run` 可直接使用本地 `.env`。
- 真实本地 `.env` 已从 54 项对齐到 73 项：旧名迁移为 canonical 且保留原值，`NEEKO_PROVIDER_MODE` 归一为 `auto`；补齐工具/LLM 默认项。单机 Webhook 仍需用户填 `FEISHU_VERIFICATION_TOKEN`；本地 `FEISHU_CONNECTION_MODE` 保持 `ws`，`deploy:cloud` 的 runtime 会覆盖为 `webhook`。
- 门禁更新：`pnpm typecheck` 全绿；`pnpm test` **36 文件 / 156 条用例** 全绿；`pnpm --filter @neeko/client build` 通过。

### 4.2 线上卡片签名热修

- 现象：`POST /api/feishu/events` 正常，但卡片点击回调 `/api/feishu/cards` 报 `invalid X-Lark-Signature`（飞书 200671）。
- 修复：签名输入改为 `Buffer.concat([timestamp, nonce, key, rawBodyBuffer])`，不再把原始 body 转成字符串；卡片回调同时支持 64 位 `SHA-256(encryptKey)` 与 40 位 `SHA-1(verificationToken)`，均使用 `timingSafeEqual`，并继续要求 payload token 校验。
- 诊断日志只输出 `route/sigLen/isEncrypted/hasTimestamp/hasNonce`，不打印签名、token 或正文。
- 新增 40 位 SHA-1 正常通过、缺失签名、篡改 rawBody、错误 payload token、错误 verificationToken 五类断言；既有 SHA-256 测试保持不动。
- 卡片回调现在必须携带签名，仅放行飞书一次性 `url_verification` challenge；缺签名直接 401，不再保留 payload-token-only 的兼容路径。
- 门禁：`pnpm typecheck` 全绿；`pnpm test` **36 文件 / 161 条用例** 全绿。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：等她第一次在单台小盒子里同时听见 Gateway 与 Brain 的呼吸，再补写。]*

## 6. 下期预告（Next Up）

- 真实 InstaBox 点火：`pnpm deploy:cloud -- --box <name> --snapshot`，随后在飞书后台切换事件/卡片回调 URL。
- 观察一周外部 cron 与 30 分钟休眠的实际节律，必要时调整 cron 频率或 Box 休眠策略。
