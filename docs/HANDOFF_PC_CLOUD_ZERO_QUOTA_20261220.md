# HANDOFF: Neeko PC Cloud — 零额度沙箱验证与接续开发（2026-12-20）

> **交接目标**：先在**零额外支出**前提下完成①商业托管沙箱免费额度探针（Daytona 优先 / Modal 备选）和②本机 `da94222` P2 Docker Compose 零费用容器演练收口；带着实测硬指标回到 `cs1lion/Neeko` 仓库，从最新 `origin/main` 另开隔离 worktree 接续开发。  
> **红线**：不绑卡升级付费套餐；不触碰主仓未跟踪文件及其他并行 worktree；不改 `docs/CURRENT_STATE.md`；不自动合并 PR；不提交或回显任何真实密钥/个人路径。

---

## 1. 基线快照（执行前请自行 `git`/`docker` 复核）

- **远端仓库**：`https://github.com/cs1lion/Neeko`
- **本地主仓**：`D:\Neeko-project`（存在并行任务产生的未跟踪文件与其他已注册 worktree，**禁止**直接在此分支写代码；返仓开发请新建独立 worktree 并从最新 `origin/main` 拉分支）
- **Phase 2 已合入主干 PR**：
  - PR-A（`#111`，`6afd8e0`）：`pi-durable` 响应/用量记账与休眠唤醒 `tasks.status` 对账
  - PR-B（`#117`，`4bcc75c`）：隔离 `pi-coding` RPC 引擎（`@earendil-works/pi-coding-agent@1.10.0`）、`verifier` profile 与三跳鉴权下载链（Gateway → Brain → `mcp-host`）
  - PR-C（`#124`，`da94222272e929f62441d240cbb811b2d9a26dde`，`2026-12-20T01:44:21Z` squash 合并，CI run `50566511595` `success`）：可选只读资料中介（`coding-research`，`--profile research`）与 loopback MCP 桥（`exposure: "direct"`、`autoEnableCodemode: false`、`-e builtin:mcp`、精确放行 `mcp__neeko__research`）
- **归档与已清理现场**：
  - `D:\Neeko-project-pc-cloud-pr-c` 与分支 `feat/neeko-pc-cloud-pr-c` 已清理
  - `D:\Neeko-project-pc-cloud` 与分支 `feat/neeko-pc-cloud` 已清理，本地附注归档标签 `archive/pc-cloud-opencode-03b6663` 指向 `03b6663cf544ba3e2ccd1bc82780737691750bfc`
- **本机环境基准**：Windows PC + Docker Desktop Engine `29.8.2` + Docker Compose `v5.6.0`（约 16 CPU / ~16.4 GB 内存）
- **既有常驻容器（勿动）**：`mcp-host-mcp-host-1`（占用 `127.0.0.1:4200->4200/tcp`）、`mcp-host-coding-research-1`、`mcp-host-coding-sandbox-1`、`mcp-host-coding-verifier-1`、`neeko-pc-model`；演练须继续使用独立项目名 `neeko-p2-da94222` 与覆盖端口 `127.0.0.1:14200:4200`
- **并行状态提醒**：`D:\Neeko-project` 的本地 `main` 此前已被其他任务推进（超过 `da94222`），本轮 P2 演练刻意通过 `git archive da94222` 固定基线；接续开发前先 `git fetch origin main` 对齐最新主干

### 关键源码锚点（基于 `da94222`）
- `apps/mcp-host/src/pi-coding-client.ts`：`DEFAULT_PI_CODING_TOOLS`、`RESEARCH_MCP_TOOL = 'mcp__neeko__research'`、`runPiCoding()`（`--mode rpc`、隔离 `PI_CODING_AGENT_DIR`、LF-only JSONL）
- `apps/mcp-host/src/pi-coding-driver.ts`：`withPiCoding()`、`coding.sqlite`、`recoverInterrupted()`（`pi_coding_interrupted`）、`startCodingMeter()`、`startCodingResearch()`、`requestVerification()`、`writeDelivery()`
- `apps/mcp-host/src/sandbox-worker.ts`：`NEEKO_SANDBOX_ENGINE=pi_coding`、`NEEKO_RESEARCH_TOKEN`、`NEEKO_RESEARCH_URL`、`NEEKO_SANDBOX_MAX_CONCURRENT_JOBS`（默认 `2`）
- `apps/mcp-host/src/coding-project.ts`：`prepareCodingProject()`、`verifyCodingProject()`（`MAX_PATCH = 2 MiB`、B4b 受保护文件校验、`finally` 清理 `/tmp/neeko-verify-*`）
- `apps/mcp-host/src/coding-verifier.ts` & `coding-verifier-main.ts`：固定三步命令（`prepare-coding-store.mjs install --local-store-dir .neeko-pnpm-store` → `pnpm typecheck` → `pnpm test`），并发 ≥ 2 返回 `409 verifier_busy`，监听 `0.0.0.0:8790`
- `apps/mcp-host/src/coding-artifacts.ts`：`writeDelivery()`（`0750`/`0640`、`flag: 'wx'`、`<= 2 MiB`）、`readDelivery()`（`realpath`、`O_NOFOLLOW`、`O_NONBLOCK`、`nlink === 1`、`#sha256`）
- `apps/mcp-host/src/research-service.ts`：屏蔽 `100.64.0.0/10`（Tailscale CGNAT）、纯 IP、`http://`、非 `443` 端口
- `apps/brain/src/main.ts` & `apps/brain/src/tools/mcp-endpoint-guard.ts`：目前仅读取单个 `NEEKO_MCP_HOST_URL` / `NEEKO_MCP_HOST_ID`，支持 `NEEKO_MCP_ALLOWED_HOSTS` 精确放行 Tailscale IP
- `deploy/mcp-host/coding-sandbox.Dockerfile` & `docker-compose.yml`：多阶段 `builder` / `verify-deps` / `verifier`（UID `1000`, GID `10000`）/ `research`（`USER node`）/ runtime（`coder` UID `10001`, GID `10000`, `2775` setgid）；网络 `coding_net` 与 `verifier_net` 均为 `internal: true`

---

## 2. 第一阶段：零额度验证（去执行）

### Track A：商业托管沙箱免费额度探针（~10 分钟，只选 1 家先试）
- **候选参考**（具体额度、并发与限制以注册时控制台实际页面为准，**不开付费订阅、不存无上限主力 Key**）：
  1. **首选 Daytona**：前期参考约 `$200` 一次性计算额度 + `~5 GiB` 存储，偏 coding agent 体验（Git/文件/快照较省心）。
  2. **备选 Modal（Starter）**：前期参考约 `$30/月` 刷新额度，适合长期零星免费跑任务，但需留意 JS/TS 接入形态。
  3. **次选 E2B（Hobby）**：前期参考约 `$100` 一次性额度，Firecracker 隔离 + 成熟 JS/TS SDK，但单次会话通常受限约 1 小时。
- **最小闭环验证步骤**：
  1. 用零成本/测试专用仓库（或仅拉公开分支的最小样本）和**独立限额子 API Key**（或本地回环/临时 fixture），绝不向云端沙箱传入 `NEEKO_MCP_HOST_AUTH_TOKEN`、`NEEKO_RESEARCH_TOKEN` 或 `research-secrets`。
  2. 跑通：`创建沙箱` → `克隆仓库并钉住 baseSha` → `执行单文件编辑（或跑 @earendil-works/pi-coding-agent@1.10.0）` → `导出 unified git diff（校验 <= 2 MiB）` → **`finally` 强制销毁/删除沙箱实例**。
  3. 在控制台确认实例已销毁且无残留计费卷/快照。
- **必须记录的硬指标**：平台与区域、SDK/CLI 精确版本、冷启动耗时（ms）、clone+编辑+导 diff 总耗时（ms）、到本地/InstaBox 的往返延迟、单次实扣额度（$ 或秒数）、是否支持精确禁用/限制出站域名、额度耗尽/超时的报错码与形态。

### Track B：本机 P2 Docker Compose 零费用容器演练收口
- **演练目录**：`%TEMP%\neeko-p2-da94222`
  - 已有内容：`src/`（`da94222` 源码）、`manifests/`（3 个锁文件清单）、`research-docs/fixture.txt`（内容 `research-proof`）、`research-secrets/`、`self-repo/`、`coding-repo/`（无远端、`core.autocrlf=false`、`HEAD=da94222`）、`p2.env`、`compose.override.yml`（仅将 `mcp-host` 覆盖为 `127.0.0.1:14200:4200`）、`fixture-model.mjs`（默认 `write_proof_with_research` 模式）。
- **已预热卷（演练结束后必须保留）**：
  - 卷名：`neeko-coding-store-da94222`（`~556M`）
  - 对应 `da94222` 的 `pnpm-lock.yaml` SHA-256：`bc0e4f55428e1c4afe41e606f24955fddd41c7a8128d1d4409982057b3fea8da`
  - 已知坑：`scripts/prepare-coding-store.mjs` 在 `/src:ro` 下执行 `pnpm fetch` 收尾时会尝试 `mkdir /src/node_modules` 报 `ENOENT`（`exit 254`）；预热时需先把 3 个清单拷到可写 `/work`。
- **执行清单**：
  1. 先复核当前镜像（`docker images`），确认 `neeko-p2-da94222-coding-sandbox:latest` 是否已完成构建；未完成则补建（并清理临时标签 `neeko-p2-da94222-verify-deps:tmp` 及 `build-sandbox.*` 日志）：
     ```powershell
     $p2 = Join-Path $env:TEMP 'neeko-p2-da94222'
     docker images --format '{{.Repository}}:{{.Tag}} | {{.ID}} | {{.Size}}' | findstr /i "neeko-p2 neeko-coding-store"
     # 若缺少 coding-sandbox 再执行：
     docker compose -f "$p2\src\deploy\mcp-host\docker-compose.yml" -f "$p2\compose.override.yml" --env-file "$p2\p2.env" --profile verifier --profile research build coding-sandbox
     ```
  2. 在 `coding_net` 上起 `fixture-model` 容器（挂 `fixture-model.mjs`，监听 `0.0.0.0:8080`），再拉起 `neeko-p2-da94222` 栈（`--profile verifier --profile research`）。
  3. 逐项实测并留证：
     - **UID/GID 与只读挂载权限**：`coding-verifier`（UID `1000` / GID `10000`）可读 `0750/0640` 产物目录与 `root:root` `/pnpm/store:ro` 无 `EACCES`；`coding-research`（UID `1000`）可读 `fixture.txt`。
     - **离线三步复验与 `tmpfs`**：`coding-verifier` 在断公网、`/repo:ro` + `/workspace:ro` + `/pnpm/store:ro` 下经 `tmpfs /tmp:exec` 执行 `prepare-coding-store.mjs install` → `pnpm typecheck` → `pnpm test`，确认无 `126` 权限/noexec 退出码。
     - **隔离与鉴权反证**：`coding-verifier` 无法访问公网/`coding_net`；`coding-sandbox` 环境变量无 `NEEKO_RESEARCH_TOKEN`/真实 Key 且不挂载私密目录；`coding-research` 未鉴权 `POST` 返回 `401`。
     - **端到端补丁下载**：经 `127.0.0.1:14200`（带临时 `NEEKO_MCP_HOST_AUTH_TOKEN`）提交/拉取终态产物（未鉴权必须 `401`），校验 `verification.json` 的 `sources` 与 `#sha256`，并对 `coding-repo` 执行 `git apply --check`。
  4. **清理（必做）**：执行 `docker compose ... down -v`、移除 `fixture-model` 容器与 `%TEMP%\neeko-p2-da94222` 临时目录；**确认命名卷 `neeko-coding-store-da94222` 完好保留，且既有 `mcp-host-*` / `neeko-pc-model` 容器未受影响**。

---

## 3. 第二阶段：回归 Neeko 仓库接续开发

基于 Track A/B 的实测结论，**新建隔离 worktree**（基于最新 `origin/main`），按下面 3 条独立小 PR 推进（不要捆绑在一个大 PR 里）：

1. **PR-D1（若 Track A 试用顺手且值得接）：可插拔 `CodingExecutor` 适配器**
   - 位置：`apps/mcp-host/src/`（围绕 `pi-coding-driver.ts` 拆分薄接口 `CodingExecutor`，环境变量 `NEEKO_CODING_EXECUTOR=local|daytona|hybrid`，**默认 `local`**）。
   - 不变边界：`coding.sqlite` 状态机（无自动重放/`pi_coding_interrupted`）、预算/错误终态语义、**补丁拉回本地 `<= 2 MiB` 后继续交由断网 `coding-verifier` 复验**、`writeDelivery()` 与三跳鉴权下载链均不改动。
   - 强制约束：
     - 进入 `DeferredApproval` / 等待主人处理前，在 `finally` 中**强制销毁远端沙箱实例**，防止空转烧额度。
     - 额度耗尽/超限/创建失败时直接按明确错误码（如 `cloud_quota_exhausted`）失败闭合，**禁止静默回退到 `local` 重跑**（防双倍消耗）。
     - 若某分支放弃云端方案，直接跳过 PR-D1，保持纯 `local` Docker。
2. **PR-D2（自建 Docker 必补维护）：两项小修**
   - 修复 `scripts/prepare-coding-store.mjs` 在 `/src:ro` 只读挂载下因 `pnpm fetch` 创建 `/src/node_modules` 报 `ENOENT`（`exit 254`）的问题（改为在临时可写清单目录执行或更新校验逻辑+补充测试）。
   - 新增安全的 TTL / 磁盘水位 GC 脚本，定期清理已完成或失败任务的 `/workspace/projects/<jobId>`、`/workspace/<jobId>/delivery/` 与 `/data/pi-state/pi-coding/<jobId>`（严格跳过 `running` 与保留窗口内的交付物，带 dry-run 与单测）。
3. **运维拓扑备忘（不急于改代码，等 P2 绿了再按需搭）**：
   - 规划拓扑：`3 × InstaBox` + `2–3 × Simular Box`（InstaBox-1：Brain/Gateway；InstaBox-2：`mcp-host` + `coding-sandbox` + `coding-verifier` + `egress-proxy` + 可选 `coding-research`，`4C8G` 下建议 `NEEKO_MCP_MAX_CONCURRENT_JOBS=1`；InstaBox-3：`browser-runtime` 或 Staging；Simular Box：独立 worktree 开发/审查/探针，不持有生产密钥）。
   - 跨机注意：`browser-runtime` 的 `9222` 无内置鉴权，只绑 Tailscale IP 并用 ACL 仅放行 InstaBox-2；`coding-research` 目前屏蔽 `100.64.0.0/10` 与 `http://`（若自建内网 SearXNG 需走公网 `443` HTTPS 或单开 PR 加内网白名单）。

### 返仓 PR 必备验证门禁（`--maxWorkers=1` 避免抢资源）
- 定向单测：`apps/mcp-host/src/__tests__/` 下相关文件 + 新增适配器/GC 单测
- 集成测试：`tests/integration/pi-coding-delivery.test.ts`
- 全仓门禁：`pnpm typecheck`、`pnpm lint:arch`、`pnpm ci:hygiene`、`pnpm eval:unit`、`git diff --check`
- 保持 `docs/CURRENT_STATE.md` 不改动（待其他在途 PR 收口后统一刷新）。

---

## 4. 回来时必须填写的回传收据模板

```text
[Track A — 云端沙箱零额度探针]
- 平台/区域/套餐:
- SDK/CLI 版本:
- 冷启动耗时 / 端到端耗时 / 单次实扣额度:
- <= 2 MiB diff 导出与 finally 销毁实测: PASS / FAIL（附控制台残留核查）
- 报错/限额/出站限制实测:
- 结论建议: 接 PR-D1 (指定平台) / 暂不接入保持 pure local

[Track B — 本机 P2 Docker 演练 (da94222)]
- 4 镜像状态 (mcp-host/coding-sandbox/coding-verifier/coding-research):
- UID 1000 / GID 10000 读取 & /pnpm/store:ro: PASS / FAIL
- verifier tmpfs /tmp:exec 三步命令 (无 exit 126): PASS / FAIL
- 断网/密钥隔离反证 & research 401: PASS / FAIL
- 14200 端口鉴权下载 & git apply --check: PASS / FAIL
- 清理确认: 临时容器/网络/%TEMP%\neeko-p2-da94222 已删，neeko-coding-store-da94222 卷已保留，既有 mcp-host-* 未受影响

[遗留风险 / 下一步 PR 选择]
- 已确认阻断项:
- 未验证项:
- 选择的下一步 PR: PR-D1 (指定平台) / 跳过 PR-D1 直接做 PR-D2 / 两者依次推进
- 返仓新 worktree 路径与分支名:
```

---

## 5. 已知遗留风险与跨交接对齐

1. **`prepare-coding-store.mjs` 在 `/src:ro` 下必失败**：`pnpm@11.21.0` 执行 `pnpm fetch` 收尾时会尝试 `mkdir /src/node_modules`，触发 `ENOENT`（`exit 254`）；预热当前需先将 3 个清单复制到可写临时 `/work`，待 PR-D2 根治。
2. **工作区与产物无 TTL 自动清理**：`coding-sandbox` / `mcp-host` 目前保留 `/workspace/projects/<jobId>`、`/workspace/<jobId>/delivery/` 和 `/data/pi-state/pi-coding/<jobId>`；长期运行会逐步占满卷空间，待 PR-D2 补安全 GC（跳过 `running` 与保留窗口内交付物）。
3. **`coding-research` 防泄密与网络边界**：关键词过滤无法绝对保证私有摘录内容绝不发往所选模型，只登记允许发往该模型的别名与 `NEEKO_RESEARCH_DOC_HOSTS`；真实 HTTPS SearXNG 与登录态外部站点均未验证，且 `research-service.ts` 屏蔽 `100.64.0.0/10`（Tailscale 段）、纯 IP、`http://` 和非 `443` 端口。
4. **云端试水凭据与额度风险（Track A）**：Daytona / Modal / E2B 免费额度及会话上限以控制台实际显示为准；若接入 PR-D1，须用独立限额子 API Key、进入 `DeferredApproval` 前在 `finally` 强删远端实例，且失败禁止静默回退 `local` 重跑（防双倍计费）。
5. **跨交接配置冲突（`deploy/mcp-host/`）**：并行交接单 `docs/HANDOFF_MODEL_QUOTA_POOL_20261220.md` 计划改造 `deploy/mcp-host/agentgateway.yaml`（收敛为单一 `/neeko` 路由）并记录了 InstaBox 30 分钟自动休眠约束；修改 `agentgateway.yaml` / `docker-compose.yml` 前先核对最新 `origin/main` 与该交接单。另：`browser-runtime` 的 `9222` 无内置鉴权，多机拆分时须只绑 Tailscale IP 并通过 ACL 仅放行 InstaBox-2。
6. **本机并发与端口干扰**：`D:\Neeko-project` 存在并行未跟踪文件（严禁 `git add .` 或在此分支直接开发）；`127.0.0.1:4200` 已被既有 `mcp-host-mcp-host-1` 占用，P2 演练须坚持使用 `neeko-p2-da94222` 与 `127.0.0.1:14200:4200`。
7. **未验证与暂缓项**：Linux Docker Compose 全链路实跑、真实上游模型 API、真实 SearXNG / 登录态站点与跨机 CDP 均尚未实测；`docs/CURRENT_STATE.md` 保持不改动，待在途 PR 收口后统一刷新。

---

## 6. 下一步第一步（接续 Agent 启动顺序）

1. 只读复核 `git fetch origin main`、现有 `docker images` 与卷 `neeko-coding-store-da94222` 状态，确认不触碰既有 `mcp-host-*` / `neeko-pc-model` 容器。
2. 先完成 **Track B**（P2 本机容器演练）：若仍缺 `neeko-p2-da94222-coding-sandbox:latest` 则补建 → 起 `fixture-model` 与隔离栈 → 逐项验证 UID/GID、`tmpfs /tmp:exec` 三步复验、断网与密钥隔离、研究服务 `401` 和 `14200` 下载 → `down -v` 并删 `%TEMP%\neeko-p2-da94222`（保留 `neeko-coding-store-da94222` 卷）。
3. 再执行 **Track A**（仅挑 1 家：Daytona 优先或按月刷新的 Modal Starter），跑通 10 分钟最小 diff 探针并核查控制台无残留计费实例。
4. 按 §4 模板填回实测硬指标，拍板是否接入 PR-D1；随后基于最新 `origin/main` **新建独立 worktree**，优先推进 PR-D2（`prepare-store` 修复 + TTL GC）或按需推进 PR-D1（可插拔 `CodingExecutor`，默认 `local`）。
