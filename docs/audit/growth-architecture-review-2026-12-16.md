# Neeko 成长路线架构健康度审视（2026-12-16）

> 审视基线：分支 `feat/ci-governance-hardening` HEAD `fd60420`，`main` = `origin/main` = `900f59b`（`git rev-list --left-right --count main...origin/main` = `0 0`）。
> 本版为 P0 落地后的复测口径：前轮识别的能力清单门禁、Notion 脱敏、记忆导入闭环、文档漂移均已整合并复跑通过；分支/worktree 尚未清理。结论来自本机只读查看、只读 git 命令与交付方复跑的门禁结果；未执行 git 写操作，除本报告外未改动其他文件。
> 约束：遵守 `AGENTS.md` §4 防过度设计铁律（P0 必做 / 进阶预留 / 条件触发）；路径一律使用仓库相对路径。

## 0. 一页式结论

**总体判定：亚健康偏健康（综合 7.2/10，趋势向好）。** 架构骨架与安全边界始终是强项；上一轮 P0 短板（文档漂移、能力清单漂移、出站脱敏、记忆导入信任闭环）本轮已闭环。当前最拖后腿的是**分支/worktree 尚未清理**，其次是双存储未收口、脚本→app 边界无守护。

- 分层方向正确：`protocol` 为纯 zod 叶子包，`memory / live2d → protocol`，渲染侧 `vrm-adapter → rendering-core`，服务端 app 只依赖 `protocol / telemetry`，包清单层面无层级倒置；14 条架构不变量由 `tests/architecture/invariants.test.ts` 机械守护。
- 已闭环（本轮复跑通过）：能力清单漂移门禁接入 CI、Notion/周 digest 出站脱敏、外部对话候选事实经 `DeferredApproval` 入隔离区、CURRENT_STATE/ARCHITECTURE 与 main 对齐。
- 剩余优先项：分支/worktree 审计 PR、brain↔memory 双存储收口、脚本边界守护、合并当前治理分支。

---

## 1. 仓库与模块地图

### 1.1 模块职责与依赖方向（来源：各 `package.json`、`pnpm-workspace.yaml`）

工作区仅收录 `packages/*` 与 `apps/*`。实测依赖方向：

| 层 | 模块 | 职责 | 直接 workspace 依赖 |
| :--- | :--- | :--- | :--- |
| 叶子协议 | `packages/protocol` | Zod schema、情绪/时刻引擎、provider/adapter/plugin 接口；零网络零 AI SDK | 仅 `zod` |
| 叶子领域 | `packages/memory` | Markdown/YAML 持久记忆、Dreaming、SQLite 存储，离线可测 | `protocol`, `zod` |
| 叶子领域 | `packages/live2d` | 2D Live2D 运行时序列与引擎，隔离 three/React/`@pixiv/` | `protocol` |
| 叶子渲染 | `packages/rendering-core` | Three/Vrm 材质与 shader | `three`, `@pixiv/three-vrm` |
| 叶子渲染 | `packages/vrm-adapter` | VRM 姿态预设、idle、动画适配 | `rendering-core`, three/vrm 系列 |
| 叶子可观测 | `packages/telemetry` | OTel Node bootstrap、JSONL 导出、脱敏；仅服务端消费 | OTel SDK 系列 |
| 应用 | `apps/brain` | 常驻认知核心：SQLite Inbox/Timers/Outbox/Approvals、双脑、SSRF 工具、Dreaming | `memory`, `protocol`, `telemetry` |
| 应用 | `apps/gateway` | 公网边缘：鉴权/CSRF、IM 通道、WS/语音桥、语音协调器、邮件代理 | `protocol`, `telemetry` |
| 应用 | `apps/mcp-host` | 隔离的远程任务 MCP host：任务状态机、coding sandbox、浏览器域 | `protocol`, `telemetry` |
| 应用 | `apps/client` | 移动优先 3D VRM 房间（engine 无头 + R3F 场景 + WebAudio） | `live2d`, `protocol`, `rendering-core`, `vrm-adapter` |
| 应用 | `apps/rendering-lab` | LookDev 实验台 | `rendering-core`, `vrm-adapter` |
| 应用 | `apps/showcase` | 展示壳，包装 client | `client`, `live2d`, `protocol` |

**方向判定**：包级依赖无环，服务端 app 不反向依赖客户端包；`client` 不引入 telemetry/OTel SDK（不变量 Rule 4，`tests/architecture/invariants.test.ts:211-249`）。未发现包清单层面的层级倒置。

### 1.2 模块规模（命令：`git ls-files` 按目录过滤 `.test.` 排除测试，本机实测非测试源文件数）

| 模块 | 非测试源文件 | 备注 |
| :--- | ---: | :--- |
| `apps/client/src` | 87 | 体量最大，场景/引擎/音频/组件混合 |
| `apps/gateway/src` | 37 | `channels/` 5、`voice/` 15，其余根级 |
| `apps/brain/src` | 46 | 源码平铺根目录，见 §1.3 |
| `packages/memory/src` | 21 | engine/ contracts/ storage/ 分层 |
| `packages/live2d/src` | 15 | engine/ runtime 分层 |
| `packages/rendering-core/src` | 11 | 含 shader |
| `apps/mcp-host/src` | 15 | 另有 7 个测试文件 |
| `apps/rendering-lab/src` | 7 | 源码 + 实验脚本 |
| `apps/showcase/src` | 5 | 包装 client |
| `packages/protocol/src` | 16 | 纯 schema/引擎/接口叶子 |
| `packages/telemetry/src` | 6 | OTel bootstrap + 脱敏 |
| `packages/vrm-adapter/src` | 5 | 适配层薄包 |

**巨型文件（按行数，单文件实测）**：

- 应用侧：`apps/brain/src/governed-brain.ts` 3621 行；`apps/gateway/src/voice/voice-coordinator.ts` 3077 行；`apps/brain/src/brain-store.ts` 2474 行；`apps/client/src/App.tsx` 1990 行；`apps/client/src/audio/voice-session-controller.ts` 1942 行；`apps/mcp-host/src/durable-driver.ts` 1878 行；`apps/client/src/components/CreatorDrawer.tsx` 1873 行。
- 脚本侧：`scripts/eval-voice-live-stress.ts` 3105 行、`scripts/eval-memory-l3.ts` 2444 行、`scripts/digest-telemetry.ts` 1850 行、`scripts/eval-memory-l1.ts` 1504 行。脚本偏重属评测/运维工具，暂不构成运行时耦合。

### 1.3 重复职责与边界观察

- **双存储迁移未收口（保留为 P1）**：`apps/brain/src/brain-store.ts`（legacy SQLite）与 `apps/brain/src/split-brain-store.ts`（路由到 `@neeko/memory` 的 `storage/sqlite-repo.ts`）并存；brain 内 `dreaming-v2.ts`/`mind-reasoner.ts`/`open-loop-engine.ts`/`speculative-working-self.ts` 对照 `packages/memory/src/engine/` 下同责模块。
- **脚本层穿透 app 内部模块（保留为 P1）**：`scripts/**` 直接 `import '../apps/brain/src/*.js'`、`../apps/gateway/src/*.js'`、`../apps/client/src/*.js'`（grep 命中 54 处，典型：`scripts/verify-closure.ts:47-68`、`scripts/eval-memory-l3.ts:43-58`）；`scripts/live-verify-e2e.ts:4` 穿透到 app 的 `node_modules/undici`。脚本不走包公开 exports，内部改名会连带打断评测/验收脚本。
- **brain 源码平铺**：`apps/brain/src` 46 个非测试 `.ts` 平铺在根目录，子目录化程度低于 gateway（`channels/`、`voice/`）。

## 2. 工程健康度实测

### 2.1 Git 分支 / worktree / stash（只读命令，未清理）

- `git worktree list`：主工作区外 4 个外部目录 worktree + 8 个 `.claude/worktrees/agent-*`，共 13 个登记 worktree。
- `git branch -vv`：16 个本地分支；`feat/agent-base-v2` 跟踪远端标注 `[gone]`；`feat/m8-orchestration-finale` 有远端；`backup/main-pre-m8-merge`、`integration/m8-to-main`（停在 `900f59b`）、7 个 `worktree-agent-*` 分支停在旧 commit；`stash@{0}: On main: m12-wip-projection-subscribers`。
- 仓库所在盘符根目录下另有 8 个未出现在 `git worktree list` 的遗留检出/备份目录。
- `main` 与 `origin/main` 完全同步；当前分支领先 1 个提交（`fd60420`），工作区含本轮未合并的治理改动。

### 2.2 跟踪文件、仓库体积与大文件

- `git ls-files`：1038 个跟踪文件；工作区跟踪文件合计约 77.4 MB；`.git` 目录约 149.7 MB（历史膨胀，未做 gc/瘦身评估）。
- 最大跟踪文件集中在 `apps/rendering-lab/experiments/anime-material-lab/.cache/`：8 张 2.5–4.8 MiB 纹理 PNG；`deepresearch/` 5 份 PDF 合计约 15.5 MiB；`experiments/unity-urp-eval/` 74 个 Unity 工程文件被跟踪。
- `.cache/` 与 >2 MiB 文件纳入 `scripts/ci/check-hygiene.mjs` 单向棘轮白名单（`TRACKED_CACHE_ALLOWLIST` 行 22-46、`LARGE_FILE_PREFIX_ALLOWLIST` 行 50-55），只减不增。

### 2.3 文档漂移（本轮已修复）

- `docs/CURRENT_STATE.md` 已刷新到 2026-12-16 当前分支与基线（29 行，满足 ≤80 行预算；行 5 注明 M8.1–M8.5 已合并，行 9 记录 181 文件 / 1030 tests 基线）。
- `docs/ARCHITECTURE.md:62` 清单版本已改为 `v2.4.0`，并注明由 `scripts/ci/check-capabilities.mjs` 在 CI 做漂移门禁。
- 残留可移植性问题：`docs/ROADMAP.md:24` 仍有 `file:///` 本机绝对链接；hygiene 门禁的 markdown 链接检查跳过 `file:` 协议（`scripts/ci/check-hygiene.mjs:205`），不在守护范围。
- 存量冻结白名单：`devlog/007-...md`（死链，行 58）、`devlog/001-...md`（个人路径，行 57），棘轮只减不增。

### 2.4 测试规模与结构

- 跟踪测试文件：181 个 vitest `*.test.ts/tsx` + 2 个 `node --test` mjs 自测（`check-hygiene.test.mjs`、`check-capabilities.test.mjs`）。复跑基线：`pnpm test` 全绿 181 文件 / 1030 tests（unit 180 文件 + platform 1 文件隔离运行）。
- 分布（`git ls-files` 分组）：brain 45、client 45、gateway 28、mcp-host 7、scripts 7+、telemetry 7、tests/eval 6、protocol 6、memory 6、tests/integration 5、tests/security 5，其余为各包与渲染侧小套件。
- 跨应用集成 5 个（`tests/integration/`，对真实 app 而非 mock 契约，见 `AGENTS.md:12`）；安全红队 5 个（`tests/security/redteam-r01…r05`）。
- 抖动处理：`tests/eval/platform/suites/memory-suite.ts:295` `p95Ms <= 5` 为 CPU 敏感棘轮，已由 `package.json:21` `test:platform` `--maxWorkers=1` 隔离，阈值未放宽。
- 新硬化：`scripts/__tests__/deploy-instabox.test.ts` 5 个 `runDeployCli` 用例在 180 文件并行 I/O 竞争下曾 30s 超时（隔离 18/18 通过，根因是 sync 扫仓库的并行 I/O 竞争）；已给这 5 个用例显式 90s 超时（`deploy-instabox.test.ts:199,362,380,415,448`）。
- `vitest.config.ts`：`retry: CI ? 2 : 0`，`testTimeout`/`hookTimeout` 30s；无覆盖率配置。

### 2.5 CI 门禁覆盖（`.github/workflows/ci.yml`）

- 双 job：`hygiene`（零安装，行 23-45）与 `verify`（行 47-97）。verify 顺序执行：typecheck → lint:arch → ci:hygiene → capabilities 门禁 → memory dataset/L1/L2 → golden → test → verify:all → client build。
- 能力清单门禁已接线：hygiene job 直跑 `node scripts/ci/check-capabilities.mjs` + 自测（ci.yml:47-51）；verify job 跑 `pnpm capabilities:check`（ci.yml:84-85）。根 `package.json:19` 注册 `capabilities:check`。
- **剩余缺口**：无依赖漏洞审计（`npm audit` 类）、无密钥扫描（gitleaks 类）、无未使用依赖检查（knip 类）、无覆盖率门禁；verify 各步骤串行，无 docs-only 路径分类跳过；`showcase` 自带 vitest script 但 CI 未单独构建；无 ESLint（显式 `any` 由 Rule 6 覆盖）。
- 工作流规范：action 锁 40 位 SHA，job 均有 `timeout-minutes`，顶层 `permissions`/`concurrency` 齐备（`check-hygiene.mjs:254-284` 强制）。
- 复跑结果（交付方）：typecheck PASS、lint:arch 14/14、ci:hygiene 1038 tracked +14 自测、capabilities:check +32 自测、eval:golden 29/29、verify:all 5/5、client build PASS。

### 2.6 依赖治理

- `pnpm-lock.yaml` 被跟踪，CI 以 `--frozen-lockfile` 安装（ci.yml:67）；Dependabot 覆盖 npm（minor/patch 分组，周更）与 github-actions（全量分组，周更），见 `.github/dependabot.yml`。
- 版本倾斜：`zod` 在 protocol/memory 为 `^3.24.2`，在 gateway/mcp-host 为 `^3.25.76`；未做 knip 级未使用依赖核验。
- 根 `devDependencies`：`@notionhq/client`、`@types/node`、`tsx`、`typescript`、`vitest`；`@notionhq/client` 被 `scripts/sync-notion.ts:4` 使用。

### 2.7 信任边界现状（memory / approval，导入与脱敏已闭环）

- 信任级别二元枚举：`packages/protocol/src/always-on.ts:20` `TrustLevelSchema = trusted | untrusted`；记忆来源三分：`memory-v2.ts:11-15` `owner_trusted / agent_inferred / external_untrusted`。
- 审批闸门：`DeferredApprovalSchema`（`always-on.ts:101-115`）；外部工具事实强制 `untrusted: true`（`always-on.ts:127`，Rule 11 守护 `governed-brain.ts`）；远程任务来源 `mcp_host` 强制 untrusted（`docs/ARCHITECTURE.md:52`）。
- **记忆冷启动导入闭环已落地**：`scripts/import-chat-history.ts`（extract/stage，`package.json:20-21`）+ `scripts/lib/chat-importers.ts` + `apps/brain/src/import-candidates.ts`；`apps/brain/src/actions.ts:112` 注册 `memory.import_candidates`，`requiresApproval: true`（actions.ts:123）。二次校验链：审批记录存在 → 状态非 pending/rejected/expired/failed → 动作名一致 → 路径走 `resolveSafeImportPath` 白名单 → 声明条数与文件实际条数一致（actions.ts:310-347）；写入隔离区 episode 标 `origin: external_untrusted`、`tainted: true`、`provenance: external_import`（actions.ts:362-378），按确定性 id 幂等去重。`apps/brain/src/main.ts:135` 注入 `<dataRoot>/imports` 导入根白名单。导入链路 16 个新用例通过。
- **出站脱敏已落地**：`scripts/sync-notion.ts:195-224` 覆盖常见密钥、主目录路径、邮箱、11+ 位长数字 ID；markdown 链接目标与裸 URL 保留（`LINK_OR_URL_RE`，行 213），脱敏为幂等纯函数；`scripts/__tests__/sync-notion.test.ts` 25 用例通过。
- **周 digest 复用同一脱敏器**：`scripts/weekly-digest.ts:12` 从 `./sync-notion.js` 引入 `sanitizeNotionText`，只读聚合 Dreaming diary（`weekly-digest.ts:80-104`），`package.json:22` 注册 `memory:weekly-digest`；5 个用例通过。

## 3. 架构风险与成长瓶颈（按严重度）

### P0 — 下一步必须收口

**P0-1 分支 / worktree 蔓延，主线合并风险累积（唯一未清的 P0）**
- 证据：13 个登记 worktree、16 个本地分支、1 个 `[gone]` 远端跟踪分支、1 个 stash、7 个停滞 `worktree-agent-*` 分支；磁盘另有 8 个未登记遗留目录（§2.1）。
- 影响：停滞检出基于旧提交，误合并会回灌陈旧状态；分支清单失真增加 review 与交接成本。
- 最小动作：先出只读审计清单（已并入 main / 失联 / stash 归属），再在独立 PR 归档或删除确认无用项；不擅自删用户分支。当前治理分支合入 main 前先完成本审计。

### P1 — 中期瓶颈，演进前收口或显式标注

**P1-2 brain↔memory 双存储与引擎镜像，迁移期双份真相**
- 证据：`brain-store.ts`（2474 行）+ `split-brain-store.ts` 路由；brain 内 `dreaming-v2.ts`/`mind-reasoner.ts`/`open-loop-engine.ts`/`speculative-working-self.ts` 对照 `packages/memory/src/engine/`。
- 影响：taint / provenance / Consolidation 修改要改两处，漏改一侧即记忆不一致；新功能容易误挂 legacy 存储。
- 最小动作：明确收口里程碑与归属（引擎归 memory 包、brain 只留适配层）；过渡期在 `memory-adapter.ts` 标注权威侧；不提前抽象第三套存储接口。

**P1-3 脚本层穿透 app 内部模块，边界无守护**
- 证据：54 处 `../apps/*/src/*.js` 深链；`live-verify-e2e.ts:4` 进入 app 的 `node_modules`；现有架构不变量未覆盖 scripts→apps 方向。
- 影响：内部重构连锁打断评测/验收脚本；脚本与应用形成隐式 API。
- 最小动作：高频脚本优先消费包公开 exports；短期在 `AGENTS.md` 写明「scripts 可读 app 内部、不得被 app 反向依赖」约定；不为此新建中间包。

**P1-4 CI 治理扫描缺口：无漏洞/密钥/未使用依赖检查**
- 证据：ci.yml 步骤清单（§2.5）；zod 版本倾斜未收口。
- 影响：依赖漏洞、误提交密钥、死依赖缺少机械发现手段。
- 最小动作：进阶先接 diff 模式密钥扫描与 knip；Dependabot 已覆盖升级，不重复造轮子。

**P1-5 测试可靠性残余：CPU 敏感棘轮 + 无覆盖率**
- 证据：`memory-suite.ts:295` p95≤5ms 棘轮；deploy 用例已加 90s 超时；CI retry=2；无 coverage 配置。
- 影响：延迟阈值在负载波动下仍可能误红；retry 掩盖偶发缺陷；无覆盖率使回归缺口不可见。
- 最小动作：维持隔离、不放宽阈值；进阶再评估 verify job 并行拆分与覆盖率门槛；不引入大型 coverage 工具链。

**P1-6 仓库体积与历史膨胀**
- 证据：跟踪 77.4 MB（24 项白名单 `.cache`、15.5 MiB deepresearch PDF、74 个 Unity 实验文件）；`.git` 149.7 MB。
- 影响：克隆、CI checkout、备份成本随资产线性增长。
- 最小动作：维持白名单棘轮只减不增；clone/CI 时间成为实测瓶颈时再迁大体积证据产物到 release 产物或对象存储，现阶段不做历史重写。

### 已闭环（前轮 P0，本轮复测通过，保留观察）

- **能力清单漂移门禁**：`scripts/ci/check-capabilities.mjs` + 32 用例，已接 `package.json:19` 与 CI 双 job（ci.yml:47-51,84-85）；当前 2.4.0 清单与 protocol/client/gateway 一致无漂移。后续改动能力时保持三方同步即可。
- **文档事实漂移**：CURRENT_STATE 与 ARCHITECTURE 已对齐 main 现实（§2.3）。
- **记忆导入信任闭环**：候选事实 `external_import/untrusted/tainted`，审批通过才入隔离区，幂等（§2.7）。
- **Notion 出站脱敏 + 周 digest**：密钥/路径/邮箱/长 ID redaction，周 digest 复用同一脱敏器（§2.7）。

### P2 — 观察项，条件触发再处理

- **P2-7 巨型文件**：`governed-brain.ts` 3621 行、`voice-coordinator.ts` 3077 行等。按 `AGENTS.md:29-30` 单任务单目标，仅在正常改动中顺手拆分，不立项大重构。
- **P2-8 文档可移植性**：`ROADMAP.md:24` 的 `file:///` 绝对链接在其他机器失效，且门禁跳过该协议；建议改为仓库相对路径或归档说明。
- **P2-9 接口预留充分性**：`providers.ts` 已预留 `ReasoningModelProvider`、`RealtimeSessionProvider`、`ChannelAdapter`、`ActionPlugin`、`PersonaExpressionProvider`（行 123/183/201/238/268）；`ActionPlugin` 仍是进程内 TS 接口，对单机阶段粒度恰当，未见过度抽象；插件 manifest 属条件触发。
- **P2-10 可观测性**：13 类 span 命名（`CURRENT_STATE.md:33`）+ JSONL 导出 + `telemetry:digest` 文本摘要；无本地 trace 时间线查看页，属进阶。

## 4. 成长路线健康评分卡

| 维度 | 评分（0-10） | 依据（实测证据） |
| :--- | :---: | :--- |
| 模块边界 | 7 | 包级依赖方向清晰、无环；14 条不变量守护；扣分于脚本穿透内部、双存储镜像、brain 源码平铺（§1.3） |
| 治理自动化 | 8 | hygiene 门禁 + SHA 锁定 + 双 job + Dependabot + 治理模板；新增能力清单门禁入 CI；扣分于仍缺漏洞/密钥/死依赖扫描 |
| 测试可靠性 | 7 | 181 文件 / 1030 tests 全绿，集成与红队套件齐全，deploy 超时已硬化；扣分于 CPU 敏感棘轮、CI retry=2、无覆盖率 |
| 文档一致性 | 8 | CURRENT_STATE/ARCHITECTURE 已对齐 main；死链/个人路径棘轮门禁有效；扣分于残留 `file:///` 绝对链接不在守护范围 |
| 发布/分支纪律 | 5 | main 与 origin 同步、工作区干净；扣分于 13 worktree/16 分支/gone 远端/停滞 stash/未登记遗留目录，尚未清理 |
| 安全信任边界 | 8 | 二元 trustLevel + 三分 origin + DeferredApproval + ToolFact untrusted + 5 红队用例；导入闭环走审批闸门与隔离区；扣分于信任模型较粗，未来新增来源类型需扩 provenance |
| 可观测性/运维 | 6.5 | OTel span 体系 + JSONL + digest + patrol cron；扣分于无 trace 可视化、摘要离线文本化 |

**综合：7.2 / 10（亚健康偏健康，趋势向好）**。架构与安全边界是强项；分支纪律是当前唯一仍处 P0 的短板。

### 4.1 未来 1–2 个里程碑排序（对照 lean-issue-design 分层）

**已完成（本轮 P0，复测通过）**
- 能力清单漂移门禁落地并接入 CI；Notion 出站脱敏 + 周 digest；记忆导入 extract/stage/审批落盘闭环；CURRENT_STATE/ARCHITECTURE 文档对齐。

**P0 下一步（独立 PR，单任务单目标）**
1. 分支/worktree 只读审计清单 → 独立 PR 归档已合并/失联分支与遗留目录（P0-1）。
2. 合入当前 `feat/ci-governance-hardening` 治理分支，保持 main 绿。

**P1 收口（演进前完成）**
- brain↔memory 双存储归属收口与兼容窗口（P1-2）；scripts→app 边界约定或导出收口（P1-3）。

**进阶预留（保留设计，暂不排期）**
- 只读记忆 MCP（`memory.search` / `memory.read_note`，owner Bearer，tainted 过滤，不进语音热路径）；changed-scope 路径分类；knip + diff 模式密钥扫描；本地 trace 查看页。

**条件触发（写清触发条件再立项）**
- 第三方/仓库外插件加载需求出现时，再做插件 manifest/协议；飞书长表格回复成为高频痛点且可挂既有沙箱边界时，再做 HTML→PNG 卡片；语音/3D 主线稳定且真机帧预算有余量时，再评估摄像头 MediaPipe 驱动。

**最不该做（防过度设计）**
- 不在无实测瓶颈前拆分巨型文件或新建中间抽象包；不提前设计跨端插件协议、第二套 channel 框架或通用记忆插件 SDK；不为求绿放宽延迟棘轮阈值；不把 scripts 对 app 内部的深链固化成新包边界；不在同一 PR 捆绑修 bug、文档刷新与大规模重构（`AGENTS.md:29-30`）。

## 5. 最高杠杆行动（一页式）

1. **分支/worktree 审计并清理**：先出只读合并/失联清单，再独立 PR 归档；这是当前唯一 P0，止住主线周边蔓延。
2. **收口记忆双存储**：明确 brain/memory 引擎归属，新记忆能力只挂权威侧；导入事实维持 `external_untrusted` + tainted 隔离区定位。
3. **固化脚本边界**：高频脚本改走公开 exports，`AGENTS.md` 补 scripts→apps 单向约定。
4. **合并治理分支**：能力门禁、脱敏、导入闭环已随当前分支就位，审计完成后合入 main。
5. **补齐最小治理扫描**：diff 模式密钥扫描 + 未使用依赖检查，接入现有 verify job，不引入重型工具链。

---

*审视方式：只读命令（`git ls-files / branch -vv / worktree list / log / status / rev-list`、`git grep`、文件读取与行数统计）；门禁与用例结果采用交付方复跑记录；未执行 git 写操作，未改动除本报告外的文件。*
