# Neeko PC 远程研发交付（PR-B / PR-C）

## 目标与范围

主人发起普通研发任务（`domain: 'coding'`）后，执行机在离线或 Brain 休眠期间继续完成编辑与独立复验，完成后通过三段鉴权下载链取回基于明确 `baseSha` 的补丁（`changes.patch`）和证据（`verification.json`）。本阶段仅交付待审补丁，禁止自动推送、开 PR 或合并；PR-C 补充可选的只读资料中介（`coding-research`，`--profile research`），默认不开启。

## 架构与信任边界

- **执行引擎开关**：`NEEKO_SANDBOX_ENGINE` 默认 `pi_durable`；设为 `pi_coding` 时，`withPiCoding()` 仅拦截 `req.role === 'coding'`，`self_dev` / `research` 及审批挂起继续交由底层 `pi-durable` 处理。
- **隔离的 `pi --mode rpc` 子进程**：固定使用 `@earendil-works/pi-coding-agent@1.10.0`（通过 `import.meta.resolve('@earendil-works/pi-coding-agent/rpc-entry')` 定位同目录 `dist/bundle/cli.js`），以最小白名单环境与任务独占 `PI_CODING_AGENT_DIR` 启动；写入 `defaultProjectTrust: "never"` 与锁定 `api: "openai-completions"` / `authHeader: true` 的 `models.json`。
- **安全参数**：
  - 未启用 `research` 时：显式传入 `--no-approve --no-extensions --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-session --tools read,edit,write,grep,find,ls`（普通 coding 禁 `bash`、禁 MCP、禁目标仓库 `AGENTS.md` 自动注入）。
  - 启用 `research`（PR-C）时：写入任务目录 `mcp.json`（显式 `"exposure": "direct"` 与 `"autoEnableCodemode": false`，仅注册本任务回环 `neeko` 服务），切换为 `--no-extensions -e builtin:mcp`（去掉 `--no-mcp`）并精确放行 `--tools read,edit,write,grep,find,ls,mcp__neeko__research`（已实测屏蔽 `bash`、`codemode`、`tool_search` 与其它 MCP 服务）。
- **只读资料中介（PR-C，`--profile research`）**：
  - `coding-research` 服务监听内部 `8787`（`POST /research`），仅与 `coding-sandbox` 共享独立内部密钥 `NEEKO_RESEARCH_TOKEN`；该密钥不会进入 `pi` 子进程环境。
  - 上游凭据文件（`NEEKO_RESEARCH_SECRETS_PATH` → `/run/secrets:ro`）与私有摘录目录（`NEEKO_RESEARCH_DOCS_PATH` → `/run/neeko-research:ro`）仅只读挂载到 `coding-research`，且须对容器 UID `1000` 可读。
  - 任务级回环桥 `coding-research.ts` 限制单任务总调用 32 次、仅接受 `POST` 且拒绝带 `Origin` 的请求，将返回结果包裹在 `<untrusted_sources>` 边界内，并把收集到的引用写入 `verification.json` 的 `sources`。
  - **已知安全边界**：关键词过滤无法绝对保证私有摘录内容绝不外发给所选模型；仅登记允许发往该模型的资料别名与 `NEEKO_RESEARCH_DOC_HOSTS`。真实登录态外部站点尚未验证。
- **计量与终止语义**：所有模型请求经本任务回环代理 `coding-meter.ts` 转发并按实测用量记账；触发 `402 budget_exceeded`、长度截断（`length`）、助手错误（`error`）、中止（`aborted`）、未完成工具调用或缺少最终摘要均判失败（不依赖 CLI 退出码），且严格使用 LF-only JSONL 切分，不采用 `node:readline`。
- **独立复验（`coding-verifier`）**：仅接入内部 `verifier_net`（无 `coding_net` 或公网出口），只读挂载 `/repo:ro`、`/workspace:ro` 与预热后的离线 pnpm store 卷 `/pnpm/store:ro`。对干净基线克隆应用补丁并执行固定三步检查，拦截越界路径、软链/junction、敏感文件、B4b 受保护验证文件/红线测试与空补丁。所有 HTTP 请求（含 `/health` 与 `/verify`）必须携带共享 Bearer 密钥 `NEEKO_CODING_VERIFIER_TOKEN`（缺失或短于 16 字符时拒绝启动/拒绝请求）；`coding-sandbox` 与 `coding-verifier` 共用同一密钥。
  - **验证独立性：PARTIAL（D-03）**：`coding-verifier` 目前在网络与只读挂载上隔离，但与 `coding-sandbox` 共享同一 `NEEKO_CODING_VERIFIER_TOKEN`，尚无独立认证域；独立认证域/身份留待 Stage B。
- **三段式鉴权下载链**：
  1. Gateway `GET /api/artifacts/:jobId/:file`（`ownerAuth` 校验，返回 `attachment` + `nosniff` + `private, no-store`，`HttpBrainTransport.downloadArtifact()` 使用 ≤ 2 MiB 有界流式读取）。
  2. Brain `GET /internal/artifacts/:jobId/:file`（`verifyInternalToken` 校验，仅在配置 `NEEKO_MCP_HOST_URL` 时接线）。
  3. `mcp-host` `GET /artifacts/:jobId/:file`（强制 `verifyHostBearer`，禁止 `allowUnauthenticated` 绕过；校验 `domain === 'coding'`、`status === 'completed'`、`realpath`、`O_NOFOLLOW`、`nlink === 1` 与 `#sha256` 摘要）。
- **无自动重放**：独立 `coding.sqlite` 持久化任务快照与 `baseSha`；启动 `init()` 幂等将残留 `status === 'running'` 标记为 `pi_coding_interrupted`。

## Compose 运行步骤

1. 将 `NEEKO_CODING_REPO_PATH` 指向独立干净 Git 克隆（与 `self_dev` 可写的 `NEEKO_SANDBOX_REPO_PATH` 分离）。
2. 在受信机器通过 `deploy/mcp-host/prepare-store.Dockerfile` 与 `scripts/prepare-coding-store.mjs` 预热离线 Linux pnpm 卷（`NEEKO_CODING_STORE_VOLUME`）。
3. 配置 `deploy/mcp-host/.env` 中的 `NEEKO_SANDBOX_ENGINE=pi_coding`、`NEEKO_CODING_VERIFIER_TOKEN`（≥16 字符的独立随机密钥，`coding-sandbox` 与 `coding-verifier` 共用）、正数 `NEEKO_CODING_INPUT_PRICE` / `NEEKO_CODING_OUTPUT_PRICE` / `NEEKO_CODING_BUDGET_USD`（保留 `NEEKO_SANDBOX_DRIVER=pi_durable`），以 `--profile verifier` 启动 `coding-verifier`、`coding-sandbox` 和 `mcp-host`。
4. 如需启用只读资料检索：额外生成独立的 `NEEKO_RESEARCH_TOKEN`，按需配置 `NEEKO_RESEARCH_SEARXNG_URL`（HTTPS）、`NEEKO_RESEARCH_DOC_HOSTS`、`NEEKO_RESEARCH_PRIVATE_DOCS` 以及仓外目录 `NEEKO_RESEARCH_DOCS_PATH` / `NEEKO_RESEARCH_SECRETS_PATH`，启动时追加 `--profile research` 与服务 `coding-research`。
5. 主人登录 Gateway 后下载补丁和证据，核对 `baseSha`（及开启检索时的 `sources`）后在干净副本手工执行 `git apply --check changes.patch`。
