# HANDOFF: PR #134 / #135 审阅结论与 Daytona/Hybrid 上线外部配置（2026-12-20）

> **范围**：Neeko#134（PR-D2：底座修复 + 安全 GC）与 Neeko#135（PR-D1：本地 + Daytona 1+1>2 混用 + 409 verifier_busy 修复）的只读审阅收口，以及上线启用 `daytona` / `hybrid` 所需外部配置记录。
> **红线**：本轮未合并 PR、未改动 `docs/CURRENT_STATE.md` / `deploy/mcp-host/agentgateway.yaml` / 两个 PR 分支与 worktree、未启停容器、未记录任何真实密钥值。

---

## 1. 快照与审阅结论

- **基线**：`D:\Neeko-project` main @ `4e05156`；GitHub `cs1lion/Neeko` #134 / #135 均 `OPEN`、`MERGEABLE`、`mergeStateStatus=CLEAN`。
- **互斥性**：#134（7 文件 +3058/−30）与 #135（20 文件 +5645/−90）改动文件**零交集**，均以 `4e05156` 为基线；按 **先 #134（PR-D2）→ 再 #135（PR-D1）** 合入即可。

| PR | 分支 / head | 本地 worktree | 远端 CI | 审阅结论 | 合并前必须修 |
|---|---|---|---|---|---|
| #134（PR-D2） | `fix/pc-coding-store-and-gc` @ `4381f30` | `D:\Neeko-project-pc-d2`（干净、与 origin 同步） | Hygiene PASS 9s · Typecheck/test/eval/client PASS 4m31s（run `50599892968`） | **APPROVE WITH FOLLOW-UPS**：无 P0/P1，GC 保护/防穿越/fail-safe 与 `/src:ro` staging 已落实并被真实临时目录 + 真实 SQLite 测试覆盖 | 无 |
| #135（PR-D1） | `feat/pc-coding-hybrid-daytona` @ `dfccd57` | `D:\Neeko-project-pc-d1`（干净、与 origin 同步） | Hygiene PASS 15s · Typecheck/test/eval/client PASS 4m8s（run `50599911321`） | **APPROVE WITH FOLLOW-UPS**：无 P0/P1，未发现密钥外泄、静默回退、finally 漏销毁、无界重试、并发计数错误或状态机/幂等破坏 | 无 |

**合并后收尾（本次未执行，待人工作业）**
- 合入 #134 → 合入 #135 → 拉回本地 `main`。
- `docs/CURRENT_STATE.md` 待其他在途 PR（#115/#116/#119–#123）收口后统一刷新；本次不动。
- 待合并确认后再清理两个本地 worktree：`D:\Neeko-project-pc-d2`、`D:\Neeko-project-pc-d1`（及对应分支）。

---

## 2. 审阅发现摘要（均为后续跟踪项，不阻断合并）

### 2.1 PR #134（`4381f30`）

| 级别 | 位置 | 问题 / 建议 |
|---|---|---|
| P2 | `apps/mcp-host/src/coding-gc.ts:1051-1170`、`286-440` | GC 只删文件树不回写 `coding` 表，超期终态行会持续累积；后续由受控写路径清理陈旧行（保持 GC 只读）。 |
| P2 | `apps/mcp-host/src/coding-gc.ts:977-1001` | 未知 orphan 目录年龄只看 FS 最新 mtime，恢复/拷贝保留旧时间戳的目录可能被提前回收；后续改用更宽 TTL 或记录首次发现时间。 |
| P2 | `scripts/gc-coding-workspace.ts`（无部署接线） | GC 只是独立 CLI：无 package.json 脚本、无 compose 服务、无定时任务、镜像未 COPY GC 脚本；自动清理需外部调度（见 §3.6）。 |
| P3 | `scripts/prepare-coding-store.mjs:25-29` | PR body/注释写 “workspace package manifests”，实际只 stage 根级 3 个清单（`package.json`/`pnpm-lock.yaml`/`pnpm-workspace.yaml`）；行为正确，文案需修正。 |
| P3 | `scripts/prepare-coding-store.mjs:179-203, 241-247` | 失败路径 staging 清理错误被吞，可能残留临时目录；建议记入 errors/日志。 |
| P3 | `apps/mcp-host/src/coding-gc.ts:446-488` | 水位字节统计不含 symlink/目录条目，水位投影偏小；在文档/摘要注明口径。 |
| P3 | `apps/mcp-host/src/coding-gc.ts:20-26` | `TERMINAL_CODING_STATUSES` 含当前不会写入的 `completed`/`timed_out`，属前向兼容预留。 |

### 2.2 PR #135（`dfccd57`）

| 级别 | 位置 | 问题 / 建议 |
|---|---|---|
| P2 | `apps/mcp-host/src/sandbox-worker.ts:473-490`、`coding-executor.ts:222-229, 305-308` | Hybrid 准入上限按 `localCodingCap + daytonaCodingCap` 计数；被钉在本地的任务（research / 无 repoUrl）在本地槽满时仍会先被准入，再在执行期抛 `local_capacity_exhausted`，表现为失败而非 429 排队。失败闭合、无重复计费，但体验上是执行期报错；后续在准入前识别本地钉住任务并回 `sandbox_busy`。 |
| P2 | `apps/mcp-host/package.json:12`、`pnpm-lock.yaml` | `@daytonaio/sdk@0.242.0` 带入约 85 个 `@aws-sdk/*` 传递包（lockfile 新增 89 处 `@aws-sdk/` 条目），coding-sandbox 镜像体积与攻击面增大；后续评估裁剪/记录镜像体积。 |
| P3 | `apps/mcp-host/src/coding-verifier.ts:63` | 409 busy 判定为 `bodyText.includes('verifier_busy')` 子串匹配；后续改为精确错误标识。 |
| P3 | `apps/mcp-host/src/daytona-coding-executor.ts:1031-1033` | `modelId` 缺省回退 `gpt-4o-mini`、`pricing` 缺省回退 `{input:1,output:2}` 且无告警；建议缺省 fail-fast 或启动日志显著告警。 |
| P3 | `apps/mcp-host/src/daytona-coding-executor.ts:1158-1167` | 自定义 `NEEKO_DAYTONA_AGENT_CMD` 原样执行，属可信操作员配置；建议注释标注并加首段白名单护栏。 |

**PR 声称核对**：#135 的 8 条声称（默认 `local`、`ephemeral:true`+有界 TTL、finally 强删、Org Secret、Tier 1/2 省略 `domainAllowList`、`cloud_quota_exhausted` 零静默回退、纯 daytona 并发对齐、409 有界重试、Hybrid 溢出/研究钉本地）**全部属实**；#134 的 5 条声称（只读 SQLite、不碰未知路径、TTL+水位+dry-run+防穿越、DB 故障 fail-safe、staging 修复）**属实**（唯一“不符”是文案层面的 workspace manifests 表述）。PR 已声明的遗留：实测冒烟用零成本 `agentCommand`，未走付费上游 LLM；容器化 Daytona 出站规则待独立 `agentgateway.yaml` 切片。

---

## 3. 上线启用外部配置清单（`executor=daytona|hybrid`）

> 行号基于 PR head：`d1` = `D:\Neeko-project-pc-d1` @ `dfccd57`（#135），`d2` = `D:\Neeko-project-pc-d2` @ `4381f30`（#134）。下文路径均为仓库相对路径。

### 3.0 配置生效面（先弄清谁持有配置）

| 层 | 服务 | 持有配置 | 依据 |
|---|---|---|---|
| 控制面 | `mcp-host` | 只看 host token/callback secret/任务并发（`NEEKO_MCP_MAX_CONCURRENT_JOBS`）；**不接收 `NEEKO_DAYTONA_*`** | `deploy/mcp-host/docker-compose.yml:26-54`；`apps/mcp-host/src/main.ts:139` |
| 编码执行域 | `coding-sandbox` | 本地 `pi_coding` 配置 + 全部 Daytona / hybrid 变量 | `deploy/mcp-host/docker-compose.yml:82-123`；`apps/mcp-host/src/sandbox-worker.ts:657-741` |
| 出站代理 | `egress-proxy`（agentgateway v1.8.1） | 仅模型/GitHub 凭据注入；**当前不注入 `NEEKO_DAYTONA_API_KEY`** | `deploy/mcp-host/docker-compose.yml:230-234`；`deploy/mcp-host/agentgateway.yaml:15-119` |
| 网络边界 | `coding_net` / `verifier_net` | 均 `internal: true`；sandbox 不挂 `egress_net`，唯一出站是 egress-proxy | `deploy/mcp-host/docker-compose.yml:297-300` |

Daytona SDK 与 Hybrid 执行器跑在 `coding-sandbox` 进程内（镜像已 COPY `daytona-coding-executor.ts`：`deploy/mcp-host/coding-sandbox.Dockerfile:140`）。执行模式枚举：`local | daytona | hybrid`，默认 `local`（`apps/mcp-host/src/coding-executor.ts:7, 65-70`）。

### 3.1 A. 启用前必须项（Blocking）

#### A.1 既有部署红线（沿用，缺失即拒起或 fail-closed）

- `NEEKO_MCP_HOST_AUTH_TOKEN`、`NEEKO_MCP_CALLBACK_SECRET`（与 Brain/Gateway 一致，compose `:30-31`）
- `NEEKO_SANDBOX_WORKER_TOKEN`（≥16 字符，`sandbox-worker.ts:745-749`）
- `NEEKO_MCP_SANDBOX_URL=http://coding-sandbox:4210`（compose `:39`）
- 只读基线克隆挂载 `${NEEKO_CODING_REPO_PATH}:/repo:ro` 与 `NEEKO_SANDBOX_REPO_PATH`（compose `:128-130`）
- 离线 pnpm store 卷 `NEEKO_CODING_STORE_VOLUME`（`scripts/prepare-coding-store.mjs` 预热；#134 已修 `/src:ro` EROFS）

#### A.2 pi_coding / hybrid 前置开关（极易漏）

| 配置键 | 位置 | 取值 | 源码依据 | 缺失后果 |
|---|---|---|---|---|
| `NEEKO_SANDBOX_ENGINE` | `.env`（compose `:93` 默认 `pi_durable`） | **必须改为 `pi_coding`** | `sandbox-worker.ts:788-796`（仅 `engine==='pi_coding'` 才构建 piCoding 配置） | 保持 `pi_durable` 时全部 `NEEKO_CODING_EXECUTOR` / Daytona 变量被忽略 |
| `NEEKO_SANDBOX_DRIVER` | `.env`（compose `:92`） | 保持 `pi_durable` | 同上 | 改错会把 self_dev 审批链路切走 |
| `NEEKO_CODING_BUDGET_USD` / `NEEKO_CODING_INPUT_PRICE` / `NEEKO_CODING_OUTPUT_PRICE` | `.env`（compose `:98-100`） | 必须为正数 | `pi-coding-driver.ts:122-130` | `pi_coding requires positive budget...` 拒起 |
| `NEEKO_CODING_EXECUTOR` | `.env`（compose `:103` 默认 `local`） | `hybrid` 或 `daytona` | `coding-executor.ts:65-70` | 不设=纯本地，Daytona 凭据配了也不会被调用 |

#### A.3 Daytona 平台与模型配置（`coding-sandbox` 服务，compose `:106-118`）

| 配置键 | 设置位置 | 取值 / 格式 | 源码依据 | 缺失后果 |
|---|---|---|---|---|
| `NEEKO_DAYTONA_API_KEY` | `.env`（Daytona 控制台签发，`dtn_...`；兼容旧名 `DAYTONA_API_KEY`） | 平台密钥，仅进 `coding-sandbox`，被 denylist 挡在 CLI 子进程外 | `sandbox-worker.ts:667`；`daytona-coding-executor.ts:167-170`；`coding-runner.ts:135-136` | `daytona_not_configured`；hybrid 永不溢出云端 |
| `NEEKO_CODING_REPO_URL` | `.env`（compose `:104`） | **仅 HTTPS 公开仓库**；禁内嵌凭据、非 443、localhost/私网/Tailscale/纯 IP | `daytona-coding-executor.ts:198-252`；`coding-executor.ts:191-229` | 显式云端报 `daytona_repo_url_required`；hybrid 下任务被钉本地 |
| `NEEKO_DAYTONA_MODEL_BASE_URL` | `.env`（compose `:112`） | **https:// 公网域名** OpenAI 兼容端点（如 `https://host/v1`）；禁内嵌凭据/私网 IP | 校验 `daytona-coding-executor.ts:254-282`；必填守卫 `:1027-1029`、`:646-649` | `daytona_model_base_url_required`（配自定义 `AGENT_CMD` 可豁免） |
| `NEEKO_DAYTONA_MODEL_ID` | `.env`（compose `:113`） | 上游模型 ID（留空回退 `gpt-4o-mini`） | `pi-coding-driver.ts:86`；`daytona-coding-executor.ts:1033` | 可能落到未授权模型，上游 401/403 |
| `NEEKO_DAYTONA_MODEL_SECRET_NAME` | `.env`（compose `:114`） | **Daytona 控制台 Org Secret 的名称**（`^[A-Za-z0-9._-]{1,128}$`）；对应独立限额子 Key | `daytona-coding-executor.ts:34, 338-344` | 不走 Org Secret 透明注入；未配回退 Key 时云端无模型凭据 |
| `NEEKO_DAYTONA_MODEL_SECRET_ENV` | `.env`（compose `:115`，默认 `OPENAI_API_KEY`） | 沙箱内承接 Secret 的环境变量名；须匹配 `^[A-Z][A-Z0-9_]{0,63}$`，且不能是控制面保留名 | `daytona-coding-executor.ts:317-320, 351-362` | `invalid_daytona_secret_env` / `denied_daytona_secret_var` |
| `NEEKO_DAYTONA_MODEL_API_KEY` | `.env`（compose `:116`） | **仅 `MODEL_SECRET_NAME` 未设时**的封顶子 Key 回退；配了 Secret Name 则被覆盖 | `daytona-coding-executor.ts:338-348` | 无兜底凭据；注意与平台 Key 是两套 |

**Daytona 控制台动作**：新建 Org Secret（建议值 = 独立限额子 Key，控制上游模型消耗），名称填入 `NEEKO_DAYTONA_MODEL_SECRET_NAME`；免卡 `$100.00` 额度目前完好无扣费（用户 2026-12-20 口径，本轮未复核控制台）。

#### A.4 agentgateway.yaml 独立切片与出站路径（用户提醒项 ①）

> **已拍板（2026-12-20，主人确认）**：保留 `/daytona` 独立切片；后续按 `HANDOFF_MODEL_QUOTA_POOL_20261220.md` 把模型路由收敛为单一 `/neeko` 时，**不得误删 `/daytona` 切片**（含 `egress-proxy` 侧对应的 `NEEKO_DAYTONA_API_KEY` 注入）。

现状：`coding-sandbox` 所在的 `coding_net` 是 `internal: true`，Daytona SDK 默认访问 `https://app.daytona.io/api`（`daytona-coding-executor.ts:819-822`，SDK 默认值），**容器内直连公网不通**；`agentgateway.yaml` 现有 4 条 pathPrefix 路由：`/openai`、`/anthropic`、`/deepseek`、`/github`（`agentgateway.yaml:15-119`）。

必须做的部署动作：
1. **新增 `routes:` 条目**（与 github 平级追加在 `agentgateway.yaml:119` 之后）：`name: daytona`，`matches.path.pathPrefix: /daytona`，`urlRewrite.authority.full: app.daytona.io`、`urlRewrite.path.prefix: /`，`backends: host: app.daytona.io:443` + `backendTLS.hostname: app.daytona.io`。若使用自托管/其它区域 Daytona，`backends.host` 必须与 `NEEKO_DAYTONA_API_URL` 主机一致（代码不校验 `apiUrl` 主机）。
2. **设置 `NEEKO_DAYTONA_API_URL`** 指向代理入口（如 `http://egress-proxy:8080/daytona`，与切片 pathPrefix 对齐）；SDK 对 `http://` 内部地址的接受度需上线实测确认。否则 sandbox 出站到 `app.daytona.io` 会连接失败/超时。
3. **凭据注入拍板**（#135 代码未落地，二选一）：
   - 推荐：把真实 `NEEKO_DAYTONA_API_KEY` 加到 `egress-proxy` 的 `environment`（compose `:230-234` 现有 4 个），切片 `requestHeaderModifier.remove: [authorization]` + `backendAuth` 注入（与 openai/github 同款）；`coding-sandbox` 侧填非空占位串（满足 `isDaytonaConfigured`）。真实平台 Key 不进 sandbox env。
   - 或：切片直接透传 SDK 发来的 `Authorization: Bearer <NEEKO_DAYTONA_API_KEY>`（sandbox env 已持有真实 Key，仅 `coding-sandbox` 可见、CLI 子进程被 denylist 剥离）。
4. 只需放行 `app.daytona.io`（+ 自定义 `NEEKO_DAYTONA_API_URL` 主机）；`NEEKO_DAYTONA_MODEL_BASE_URL` 由 **Daytona 云端沙箱**调用，不经本地 egress-proxy，无需加网关路由。

#### A.5 并发配置（用户提醒项 ②，按代码口径校正）

- 代码事实：`NEEKO_MCP_MAX_CONCURRENT_JOBS` 是**控制面准入**（默认 `2`、下限 `1`，超额排队不拒绝；`main.ts:139` → `job-manager.ts:646`）；worker 侧另有 `NEEKO_CODING_LOCAL_MAX_CONCURRENT`（缺省 = `NEEKO_SANDBOX_MAX_CONCURRENT_JOBS`，默认 `2`；`sandbox-worker.ts:664-666, 792`）与 `NEEKO_DAYTONA_MAX_CONCURRENT`（默认 `4`、上限钳制 `32`；`:675`）；worker 准入上限 = 两者之和（hybrid 时；`sandbox-worker.ts:473-490`）。
- **注意**：只把控制面保留为 `2` 且本地槽=`2` 时永远不会触发云端溢出（与 `1+1>2` 目标不符）；要真正超出 2 并发在飞任务，必须同时：`NEEKO_MCP_MAX_CONCURRENT_JOBS` ≥ 3，且 `NEEKO_CODING_LOCAL_MAX_CONCURRENT` 显式设为 `1`（留出溢出空间）。
- **建议起点（4C8G，hybrid）**：`NEEKO_MCP_MAX_CONCURRENT_JOBS=3~4`、`NEEKO_CODING_LOCAL_MAX_CONCURRENT=1`、`NEEKO_DAYTONA_MAX_CONCURRENT=4`（按 Daytona 套餐并发额度下调）；`NEEKO_SANDBOX_MAX_CONCURRENT_JOBS` 仅作本地槽缺省回退，可不改（设了 `NEEKO_CODING_LOCAL_MAX_CONCURRENT` 后被覆盖）。
- 交接单 `docs/HANDOFF_PC_CLOUD_ZERO_QUOTA_20261220.md:89` 的「4C8G 下建议 `NEEKO_MCP_MAX_CONCURRENT_JOBS=1`」是纯本地保守口径；hybrid 下按上面起点上调，实测 CPU/内存压力大再降 host/local。

#### A.6 GC 自动清理的外部调度（#134 上线动作）

`scripts/gc-coding-workspace.ts` 只是 CLI，未接入 compose / package.json / workflow / 镜像。生产要定期清理，需任选其一补外部调度：宿主机 cron/systemd timer、独立一次性 compose 旁挂容器、或烤进镜像后 `docker exec`。默认参数：TTL `72h`、安全宽限 `60min`、水位默认关闭（`--max-bytes` 开启）；DB 缺失/损坏/符号链接 → fail-safe 零删除。首次务必 `--dry-run --json`（参数 `--workspace-dir`、`--state-dir`、`--db`、`--ttl-hours`、`--max-bytes`；帮助见 `scripts/gc-coding-workspace.ts:175-192`）。

### 3.2 B. 推荐项 / 默认值

| 配置键 | 默认 / 建议 | 作用 | 依据 |
|---|---|---|---|
| `NEEKO_DAYTONA_TTL_MINUTES` | 默认 `15`，钳制 `1..60` | 云端沙箱寿命（ephemeral，finally 强删） | `daytona-coding-executor.ts:16-18, 172-175` |
| `NEEKO_DAYTONA_TARGET` | 示例 `us`（留空用账号默认） | Daytona 区域 | `sandbox-worker.ts:669` |
| `NEEKO_DAYTONA_SNAPSHOT` | 留空用 SDK 默认镜像 | 预置环境快照 | `sandbox-worker.ts:670` |
| `NEEKO_DAYTONA_AGENT_CMD` | 留空用内置自包含 Node 编码代理（read/edit/write/grep/find/ls，无 bash） | 自定义命令；配了可豁免 `MODEL_BASE_URL` 必填 | `daytona-coding-executor.ts:488-496, 1026-1029, 1158-1167` |
| `NEEKO_DAYTONA_MODEL_API_KEY` | 默认留空（用 Org Secret） | 子 Key 回退 | 见 A.3 |
| `NEEKO_DAYTONA_LANGUAGE` | 默认 `typescript`（代码读取，模板未列） | 沙箱语言 | `sandbox-worker.ts:671, 702` |
| `NEEKO_RESEARCH_TOKEN` | 留空 = 关闭 research；一旦设置，hybrid 下任务默认钉本地（显式 `requiresResearch:false` 除外） | 只读资料中介 | `sandbox-worker.ts:732-739`；`coding-executor.ts:193-195` |
| `NEEKO_CODING_MODEL_BASE_URL` / `_MODEL_ID`（本地） | `http://egress-proxy:8080/openai/v1` / `gpt-4o-mini` | 本地 pi_coding 模型 | compose `:95-96` |

### 3.3 C. 易错点 / 明确不要设置项

1. **Tier 1/2 严禁填 `NEEKO_DAYTONA_DOMAIN_ALLOW_LIST`**（HTTP 400 拒建沙箱）；代码默认不传，仅 Tier 3+ opt-in（`daytona-coding-executor.ts:861-862, 1057`；`.env.example:77-78, 95-96`）。
2. **不要期待 `NEEKO_DAYTONA_*` / `DAYTONA_*` 进 CLI 子进程**：denylist 无条件剥离（`coding-runner.ts:131-136`）。
3. **`NEEKO_DAYTONA_MODEL_SECRET_ENV` 不能填控制面保留名**（`NEEKO_MCP_HOST_AUTH_TOKEN`、`NEEKO_MCP_CALLBACK_SECRET`、`NEEKO_RESEARCH_TOKEN`、`NEEKO_SANDBOX_WORKER_TOKEN`、`DAYTONA_API_KEY` 等）。
4. **不要混用两套模型密钥**：Org Secret 优先，`MODEL_API_KEY` 仅作未设 Secret 的回退。
5. **云端失败零静默回退**：`cloud_quota_exhausted` / `cloud_executor_timeout` / `cloud_executor_failed` 直接上抛，防双倍消耗；不要人为加本地重试。
6. **不要混淆三层配置**：`NEEKO_CODING_MODEL_*`（本地编码模型）、`NEEKO_DAYTONA_MODEL_*`（云端沙箱模型）、`NEEKO_DAYTONA_API_KEY`（Daytona 控制面凭据）。
7. **不要在 `NEEKO_SANDBOX_ENGINE=pi_durable` 下验证 hybrid**（配置不会被构建）。
8. **`NEEKO_CODING_REPO_URL` 不接受非 HTTPS / 内嵌凭据 / 私网 / Tailscale / 纯 IP / 非 443**。
9. 不在仓库、日志、终端打印或提交任何真实 Key。

### 3.4 D. 上线启用验证步骤（不回显密钥）

1. `docker compose config --quiet` 后仅 grep 键名核对：`NEEKO_SANDBOX_ENGINE=pi_coding`、`NEEKO_CODING_EXECUTOR=hybrid|daytona`、Daytona 键在 `coding-sandbox` 服务（不在 `mcp-host`）。
2. `docker compose --profile verifier up -d`；`docker compose logs coding-sandbox` 期望 `[sandbox-worker] listening ... (driver=pi_durable, engine=pi_coding, executor=hybrid|daytona)`，无 `refusing to start`。
3. `GET http://127.0.0.1:4210/health`（Bearer 取 `NEEKO_SANDBOX_WORKER_TOKEN`，不内联密钥）。
4. 对照 §A.4 确认 `/daytona` 切片与 `NEEKO_DAYTONA_API_URL` 生效；提交最小编码任务，观察日志 `[coding-executor] job=... route=local|daytona reason=local_default_zero_cost|local_saturated_overflow|explicit_cloud_isolation activeLocal=... activeCloud=...`（`coding-executor.ts:300-303`）。
5. 任务结束后在 Daytona 控制台确认无残留实例；本地 `coding-verifier` 三步复验与 `#sha256` 产物正常；触发一次限流/额度确认错误为 `cloud_quota_exhausted` 且不回退本地。
6. GC：先 `pnpm tsx scripts/gc-coding-workspace.ts --dry-run --json`（挂载路径对应容器内 `/workspace`、`/data/pi-state`），确认 `dbStatus=ok` 且 `plannedDeletes/skipped` 合理后再去掉 `--dry-run` 接调度。

### 3.5 E. 冲突 / 待确认（含已拍板项）

1. **文档过期（已修正 2026-12-20）**：`docs/HANDOFF_PC_CLOUD_ZERO_QUOTA_20261220.md:79` 原写 `NEEKO_CODING_EXECUTOR=local|daytona|modal`，已改为与代码一致的 `local|daytona|hybrid`（代码 `coding-executor.ts:65-70` 只接受 `local|daytona|hybrid`，`modal` 被拒，测试 `coding-executor.test.ts:93`）。
2. **agentgateway 收敛叠加（已拍板）**：`docs/HANDOFF_MODEL_QUOTA_POOL_20261220.md:181-183` 计划把现有 4 路由收敛为单一 `/neeko` 上游 model-gateway（`/github` 保留）；主人 2026-12-20 已确认**保留 `/daytona` 独立切片**，后续 `/neeko` 路由收敛时不得误删，`egress-proxy` 侧 `NEEKO_DAYTONA_API_KEY` 注入需同步保留。
3. **Daytona Tier 1/2 云端沙箱回连 `NEEKO_DAYTONA_MODEL_BASE_URL` 未实测**：尤其指向 Tailscale 私网/非 443 时（代码只校验本地 URL 为公网 https）；真实模型链路需控制台实测（PR 冒烟用零成本 `agentCommand`）。
4. **InstaBox 30 分钟自动休眠约束**（`ARCHITECTURE.md:103`、`CLOUD_SETUP_GUIDE.md:201-237`）：mcp-host 若随盒休眠，hybrid 派发的在途任务窗口与冷启动首请求 503 需确认可接受，或关闭休眠/走公网唤醒。
5. **模型额度池未接线**：`HANDOFF_MODEL_QUOTA_POOL_20261220.md` 尚属讨论态，`NEEKO_DAYTONA_MODEL_BASE_URL` 最终指向该中心网关与否待定。
6. **未暴露到部署模板的代码变量**：`NEEKO_SANDBOX_MAX_CONCURRENT_JOBS`（默认 2，本地槽缺省回退）、`NEEKO_SANDBOX_JOB_TIMEOUT_MS`（默认 30min）、`NEEKO_DAYTONA_LANGUAGE`、`NEEKO_CODING_MODEL_API_KEY`。
7. **GC 调度身份/路径**：外部调度器以何身份读写 pi-state / workspace 命名卷待部署时核定。

---

## 4. 备注

- 本轮仅产出审阅与配置记录；两个 PR 仍待人工合并（顺序：#134 → #135）。
- 合并并完成上述外部配置后，再统一刷新 `docs/CURRENT_STATE.md`、按需清理 worktree。