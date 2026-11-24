---
id: "ADR-008"
title: "InstaBox 云端大脑部署与三层密钥边界"
date: "2026-11-23"
status: "active"
superseded_by: null
topics: ["instabox", "deploy", "systemd", "secrets", "docker", "patrol", "dreaming"]
---

# ADR-008: InstaBox 云端大脑部署与三层密钥边界

## Context
- Step 4 需要把 `apps/brain` 常驻到免费 4C8G 的 `instabox.sh` microVM，同时把 Gateway 留在可公网访问的外部节点。二者共享 `NEEKO_INTERNAL_TOKEN`，但长期模型 Key、GitHub PAT、邮箱密码不允许以明文落在 VM 磁盘。
- InstaBox 的 max-run 冷却机制要求 Brain 在任务结束后尽快进入空闲 Pause，因此巡检节奏与夜间 Dreaming 不能沿用“随时唤醒”的旧假设。
- 部署脚本必须能在本地预演（零网络、零远端修改），且能证明密钥确实被运行中的进程看到，而不是假定继承成功。

## Decision
1. **三层密钥边界**
   - Tier 1 InstaBox Org Secrets：`NEEKO_LLM_API_KEY`、`NEEKO_PERSONA_API_KEY`（legacy alias `NEEKO_LLM_PERSONA_API_KEY`）、`NEEKO_GITHUB_TOKEN`、`NEEKO_INTERNAL_TOKEN`，仅存在于进程环境。
   - Tier 2 Gateway 外部环境变量：主人口令、InstaBox API Key、飞书/Telegram/Bark、IMAP/SMTP、Webhook 密钥；永不进入 VM。
   - Tier 3 `/data/neeko/runtime.env`（`chmod 600`）：只允许 URL、模型名、端口、时区、仓库白名单、日 Token 预算等非密钥参数。
2. **systemd 继承与可验证性**
   - 单元以 `/bin/bash -lc 'set -a && source runtime.env && set +a && exec node …'` 启动，从而继承平台注入的 Org Secrets 与出站代理配置。
   - 部署脚本不假定成功：调用带内部令牌的 `/internal/health`，仅以布尔 `envReady`（`llmKeyPresent` / `githubTokenPresent` / `soulLoaded`）与 `dataDirWritable` 判定，`ok=false` 即部署失败。
3. **打包与发布**
   - `pnpm deploy:brain` 仅打包 `packages/protocol`、`packages/memory`、`apps/brain`、`soul/` 与根清单文件，排除 `.env*`、SQLite、测试、`node_modules`、`.ryugi/`；支持 `--dry-run` 预演与 `--snapshot` 快照。
   - Gateway 以根目录多阶段 `Dockerfile` 构建（Node 22 slim、非 root 运行、`NEEKO_GATEWAY_HOST=0.0.0.0`、内置健康检查），与 Brain 镜像边界分离。
4. **VO 节奏与 max-run 保护**
   - 巡检间隔下限 `45` 分钟（默认 `60`），`00:00–07:00` 停巡检、仅 `04:00` 触发一次幂等 Dreaming；`NEEKO_CLOUD_SLEEP_MODE=true` 允许 Brain 在空闲 30 分钟后自然 Pause。
   - 唤醒控制器将 InstaBox `409 machine_cooldown` 映射为 `BrainCooldownError`，Gateway 以 `503 + retryAfterSeconds` 返回，IM 通道转成人话提示。

## Consequences
- 部署顺序被固定：先 Org Secrets，再 `deploy:brain`，最后 Gateway；任一密钥缺失会在部署或启动阶段显式失败。
- `runtime.env` 由 shell `source` 执行，禁止写入任何含命令替换或引号的动态值；该文件只能由部署脚本生成。
- 若未来把 Brain 迁出 InstaBox，Tier 划分与 `envReady` 校验协议保持不变即可复用。
