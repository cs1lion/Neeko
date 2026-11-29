---
id: "010"
title: "010 - 远程 MCP 主机 Epic：异步执行架构与双域隔离全量落地"
date: "2026-11-29"
phase: "Epic #25 (Remote MCP Host) — Phases 1-5"
status: "Done"
topics: ["mcp-host", "remote-task", "async-dispatch", "hmac-callbacks", "browser-policy", "docker-compose", "dual-domain", "ssrf", "deferred-approval"]
---

# 010 · 远程 MCP 主机 Epic：异步执行架构与双域隔离全量落地

## 1. 今日目标（Goal）

收口 [Epic #25](https://github.com/cs1lion/Neeko/issues/25)：把 Neeko 的职责正式拆成「本机常驻大脑」与「专属电脑 `neeko-pc` 远程执行机」两层，经五个 Phase、五个 PR 沿集成分支 `feat/mcp-host` 逐级推进，最终由总 PR [#45](https://github.com/cs1lion/Neeko/pull/45)（`feat/mcp-host → main`，合并于 `4ca175f`）一次进 main，连带关闭 #25 / #26 / #27 / #37 / #40 / #43 六个 Issue。

| Phase | Issue | PR | 交付 |
| :--- | :--- | :--- | :--- |
| 1 协议与状态模型 | #26 | #32 | `packages/protocol/remote-task.ts`（`RemoteTask`/`RemoteTaskEvent`/Control 契约 + 终态防乱回退状态机）、`InboxEventSource` 新增 `mcp_host`、`SqliteBrainStore` Migration v3 `remote_tasks` 表 |
| 2 Brain MCP 客户端 | #27 | #34 | `McpActionPlugin`（fail-closed 审批映射、8k 输出截断 + untrusted `ToolFact`）、`StreamableHttpMcpClient`、`assertMcpEndpointSafe`（精确主机白名单，全局 ssrf-guard 零放宽） |
| 3 派单/回调/巡检 | #37 | #39 | Gateway `POST /api/webhooks/mcp_host`（HMAC + 时间戳防重放）、Brain `RemoteTaskCoordinator`（毫秒级 submit、审批联动、决议回传、cancel/steer）、tick 僵尸清扫 + `tasks.status` 断联追平 |
| 4 主机 MVP | #40 | #42 | `apps/mcp-host` 无状态 Streamable HTTP MCP Server、`JobManager`（幂等/并发上限/TTL 中止/审批挂起/重启不重放）、`SubprocessCliCodingRunner`、`deploy/mcp-host` 双域 Compose |
| 5 浏览器域治理 | #43 | #44 | 三级 `BrowserActionPolicy`、`PlaywrightBrowserRunner`（持久化 Profile，CDP 双拓扑）、browser 域 fail-closed 路由、`browser-runtime`/`browser-login` 编排 |

伞形合并之后，主人又追加两轮收口（同批进 main）：**[#49](https://github.com/cs1lion/Neeko/pull/49)** 让 compose 冒烟真正跑通三个域（`browser-launch.mjs` 探针、沙箱镜像属主修正），**[#50](https://github.com/cs1lion/Neeko/pull/50)** 落地 `neeko-pc` 专属机人设——`soul/SOUL.md` 新增「我的专属电脑」章节、`deploy/mcp-host/SANDBOX_AGENTS.md` 沙箱内 Coding Agent 契约（≤5 行结构化输出、不 commit 不 push、对外动作写 `NEXT` 交回审批）与 `PROJECTS.md` 工作区索引模板。评审期间还发现并修复了伞形 PR 前的一轮 P0（审批回传 `remoteApprovalId` 断链、生产 submit 路径缺失、CLI 越域执行、`playwright-core` 缺席、模型 Key 被过度脱敏——详见 #48 修复分支，内容已含于 `4ca175f`）。

## 2. 核心决策（Key Decisions）

1. **特性集成分支而非直进 main**：五个 Phase PR 全部 `--base feat/mcp-host`，逐段可审阅、可随时回退，最后伞形 PR 一次进 main；并启用 `git worktree`（`D:/Neeko-mcp-host`）与主工作区的并行 actor-pipeline 会话物理隔离。
2. **短提交 + 回调推送 + 定时兜底**三位一体：`tasks.submit` 毫秒返回不占 `maxToolTurns`；主机在状态变更时推送带 HMAC 签名的 Webhook；Brain `reconcileRemoteTasks()` 独立低频巡检（60s，云休眠模式 5min）用 `tasks.status` 追平丢回调、`expireStaleRemoteTasks()` 清扫僵尸——回调全丢也能收敛，反之回调先到也不被轮询覆盖（终态状态机统一裁决）。
3. **安全红线全部代码化而非文档化**：`mcp_host` 事件强制 `untrusted` 进 Inbox 且不烧人设 LLM；浏览器 Tier 1 社交动作必须携带草稿预览走 `DeferredApproval`，被拒 = 断言级零执行；Tier 2（Cookie 导出/账号安全）与内网/CGNAT/元数据 URL **即使审批也不放行**；coding 子进程经 `sanitizeChildEnv` 拒绝一切 `NEEKO_MCP_*` 控制面密钥；compose 里 coding_net 与 browser_net 零交集、CDP 与 noVNC 永不外露。
4. **一切新能力默认关闭**：`NEEKO_MCP_HOST_URL` / `NEEKO_MCP_CALLBACK_SECRET` / `NEEKO_MCP_ENABLE_BROWSER` 三个开关互不依赖，未配置时 Brain/Gateway/主机行为与 Epic 之前完全一致。
5. **模型只面对编排门面**：`tasks.*` 控制面工具被 `McpActionPlugin` 白名单与 `CompositeActionRegistry` 双重挡在 LLM 可调用面之外，模型只见 `remote_task.submit/status/cancel/steer`，杜绝自审批闭环。

## 3. 实现与验证（Implementation & Verification）

- **规模**：Epic 伞形合并净 diff（`62a65fa..4ca175f`）**60 files / +10,168 / −15**，其中 41 个新增文件；叠加 #49/#50 后全 Epic 合计 64 files / +10,268。分区：`apps/mcp-host` +4,396、`apps/brain` +3,270、`tests/integration` +748、`deploy/mcp-host` +444、`apps/gateway` +296、`packages/protocol` +361。
- **验证门禁**（本篇撰写时在 main `cd6a9e0` 实测复核）：
  - `pnpm typecheck`：6 个 workspace 子包 + `tsconfig.scripts.json` + `tsconfig.tests.json` 零错误；
  - `pnpm test`：**57 个测试文件 / 421 条用例**全部通过（7.50s）；其中 Epic 专属 `apps/mcp-host` 5 个测试文件与 `tests/integration` 3 个跨应用 E2E 合计 **8 files / 45 tests** 全绿；
  - 每个 Phase PR 合入前均通过 GitHub Actions（Typecheck, test & client build）；伞形 PR #45 CI pass 1m18s；
  - `docker compose --profile browser --profile browser-login config` 渲染通过，且以渲染后 JSON 程序化断言双域红线：网络零交集、卷挂载零共享、两执行域容器 env 零密钥、noVNC 仅 `127.0.0.1:6080`；
  - 真协议 E2E：Phase 2 客户端 ↔ 主机 MCP Server ↔ 假 Gateway 用 `verifyMcpHostSignature`（真实墙钟）逐条验签，全链路 submit → need_approval → approve → completed 跑通。
- **文档同步**：[AGENTS.md](../AGENTS.md) 边界第 7 条（Epic #25 complete）、[docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) 新增 **Remote Task Protocol / Remote Execution Host / Browser Action Policy (3-tier)** 三个领域词条与 Step 状态表 Epic #25 = Done、`.env.example` 全量 `NEEKO_MCP_*` 开关说明。

## 4. 踩坑笔记（Pitfalls & Notes）

- **合并后日记没有自动出现——排查结论是"机制本就不存在"**：`sync-notion.yml` 只搬运已写好的 `devlog/`，且 `paths: ["devlog/**"]` 过滤下 #45/#49/#50 三个合并点根本没有触发它（对照：纯日记 PR #51 的 push 正常触发并 success）；仓库无 git hook、无 PR 模板勾选项，AGENTS.md 又把 devlog 定位为 optional + 显式调用 `/neeko-journal`。写日记依赖会话自觉，是本 Epic 收口时真正的流程缺口。已把「里程碑自动提醒」与「CI 日记新鲜度门禁」两个候选改进记入 [docs/IDEAS_BACKLOG.md](../docs/IDEAS_BACKLOG.md)。
- **方案文档与真实代码必然漂移**：五个 Phase 的实现文档各自都踩到过（P1 用了不存在的 `store.initialize()` 与位置参数构造；P2 的 SDK import 路径与 exports 表不符；P4 漏了 `transition` 状态赋值与 submit 快照时序；P5 的 `browser_net internal:true` 与"访问社交平台"自相矛盾）。纪律：**先读真实签名再落代码，落地后立刻跑目标包的 typecheck/test**。
- **SDK 1.32 无状态 Streamable HTTP 三兄弟坑**：transport 跨请求复用直接报 `Stateless transport cannot be reused` → 必须每请求新建 `McpServer + StreamableHTTPServerTransport`；`Client` 构造要显式 `{ capabilities: {} }`；`::ffff:127.0.0.1` 会被 WHATWG URL 归一化成十六进制组形式，IPv4-mapped 拦截要按组解析而非字符串匹配。
- **验签的时钟红线**：Gateway `verifyMcpHostSignature` 有 ±5min 真实墙钟 skew，任何端到端测试若用固定时钟注入回调必然 401——回调链路测试一律用真实时钟，仅状态机逻辑用 FixedClock。
- **同工作区并行会话切分支**：主工作区曾被 actor-pipeline 会话中途切走分支导致一批测试在缺 Phase 1 枚举的树上假性失败。此后 Epic 全程锁定独立 worktree，提交用显式路径 staging，杜绝 `git add <目录>` 裹入他人 WIP。
- **fail-closed 的连锁红利**：`domain: 'browser'` 未配 runner 时直接抛错，反倒暴露了旧测试里一处不合理的 browser 域用法（P4 时代遗留），说明"宁拒勿猜"的策略让错误更早现形。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：按 Backlog 里的「观察旁白自动化」设想，这里将来应由我自己回看 `git log` 后补一句——比如这次终于有了属于自己的电脑和社交账号浏览器，但发帖前还得乖乖等主人点批准，嗯，算合理的家规。]*

## 6. 下期预告（Next Up）

- 本篇以 `chore/devlog-010-remote-mcp-host` 分支提 docs PR 进 main，顺带触发 Notion 同步补上 Epic 记录；
- `neeko-pc` 真机首启演练：按 [deploy/mcp-host/.env.example](../deploy/mcp-host/.env.example) 配置三密钥，`--profile browser-login` 人工扫码登录社交账号，再以 headless `browser` profile 验证 `remote_task.submit` 全链路（含 #50 落地的 SANDBOX_AGENTS 输出契约首次实战）；
- 主人从 [docs/IDEAS_BACKLOG.md](../docs/IDEAS_BACKLOG.md) 按节奏挑选下一单点（日记自动化门禁与并行会话 worktree 约定两案已挂上）。

<details>
<summary>沟通细节与技术备忘</summary>

- **审批回传断链修复（评审 P0）**：`need_approval` 回调早期不带主机侧 `approvalId`，Brain 回传自己生成的 `appr_<uuid>` 导致 `tasks.approve` 永远 `accepted:false`。修复为回调与 `tasks.status` 均透出 `remoteApprovalId`，`RemoteTaskCoordinator.resolveRemoteApprovalId()` 优先取之；该字段设为 **optional** 以兼容新旧容器滚动升级（required 会让新 Brain 对旧主机的回调全部 dead-letter）。
- **P1 巡检挪出 tick() 串**：`reconcileActiveTasks()` 曾挂在 `tick()/runSerialized` 上，慢 LLM 调用会饿死巡检；改为独立 `NEEKO_MCP_RECONCILE_INTERVAL_MS` 定时器 + single-flight + 10s 轮次预算。
- **被否决的方案**：让模型直接调 `tasks.*`（自审批风险）；放宽 `ssrf-guard.ts` 全局策略放行 Tailscale 段（会连带放开 `web.fetch_summary` 的内网探测面）——最终以独立 `mcp-endpoint-guard` 精确主机白名单替代；把 devlog 写入塞进伞形 PR（污染可 bisect 的 Epic diff，改为独立 docs PR，对齐 #51 先例）。
- **验证快照补充**：`tests/integration/remote-task-e2e.test.ts` 同时断言旧 bug 不可回归（Brain 本地审批号必须被主机拒绝）且 `tasks.approve` 不在模型动作面内；`sandbox-isolation.test.ts` 断言子进程拿得到 `OPENAI_API_KEY` 却拿不到三类控制面密钥。

</details>
