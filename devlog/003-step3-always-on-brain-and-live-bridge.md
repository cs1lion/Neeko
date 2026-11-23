---
id: "003"
title: "003 - Step 3：Neeko 持久记忆内核、Always-On 大脑与 3D 房间实时联机闭环"
date: "2026-11-23"
phase: "Phase 3/4"
status: "Done"
topics: ["memory", "dreaming", "always-on", "sqlite", "brain", "gateway", "ws", "security", "ios"]
decisions: ["ADR-002", "ADR-003", "ADR-005"]
---

# 003 · Step 3：Neeko 持久记忆内核、Always-On 大脑与 3D 房间实时联机闭环

## 1. 今日目标（Goal）
- 在严格坚守 **100% 模型无关 / 零 AI 厂商 SDK 锁定**（[ADR-003](file:///d:/Neeko-project/docs/ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md)）的前提下，打通横跨 `@neeko/protocol`、`@neeko/memory`、`@neeko/brain`、`@neeko/gateway` 与 `@neeko/client` 五个工作区的完整端到端活体闭环，并沉淀正式规格书 [step3-brain-memory-bridge.md](file:///d:/Neeko-project/docs/specs/step3-brain-memory-bridge.md)。
- 落地可 100% 离线确定性测试的纯文件记忆与夜间 Dreaming 内核（`@neeko/memory`），让情绪、笔记、防复读记录、任务进度与观察日记跨刷新与重启持续演化。
- 落地运行态基于 Node 22 内置 `node:sqlite` 的 Always-On 大脑（`@neeko/brain`），贯通单活租约与 Fencing 校验、Timers 周期/跟进调度、零信任防注入、非阻塞审批挂起恢复（`DeferredApproval`）与时钟可控 Outbox/来电闭环。
- 建立 `@neeko/gateway` 双进程无状态通信网桥与 WS 实时总线，并将 `@neeko/client` 3D 小房间升级为“无后端静默降级回 Step 2、在线全链路同步、复古小显示器 30fps 环境叙事 + iOS 审批浮卡/来电预演/5-Tab 事件模拟”的双模活体。

## 2. 核心决策（Key Decisions）
- **混合双存储引擎（纯文件记忆 + `node:sqlite` WAL 运行态）**：
  - `@neeko/memory` 保持 100% 人类可读文件系统（`user_rules.md`、`user_notes/` 索引+按需正文、`past_messages.json`、`task_progress/`、`mood_state.json`、`dreaming_state.json`、`diary/YYYY-MM-DD.md`），内置零依赖 CRLF/首行锚定 Frontmatter 编解码与同目录 `.tmp → fsync → rename`（Windows `EPERM`/`EBUSY` 退避重试）原子写盘。
  - `@neeko/brain` 采用 Node 22 原生 `node:sqlite`（`WAL`、`busy_timeout=5000`、`foreign_keys=ON`、`synchronous=NORMAL`、`user_version` 迁移、6 表 + 3 索引），零 C++/`node-gyp` 编译依赖，并通过 [sqlite-compat.ts](file:///d:/Neeko-project/apps/brain/src/sqlite-compat.ts) 精准过滤 `ExperimentalWarning` 保持日志干净。
- **单活 Fencing、毒丸隔离与严格双写顺序**：
  - Worker 通过带 TTL 的 `worker_lease` 互斥，所有 `flush()`/`tick()`/调试情绪变更走非毒化串行操作链；`tick()` 必须先续约成功才扫表；每条事件先幂等写文件记忆（`lastAppliedEventIds` / `digestedEventIds` 限 500 条滑窗），后带 `lease_id` Fencing 校验提交 SQLite；合批遇到单条毒丸仅隔离重试该条至 `dead_letter`，不连累同批正常事件。
- **零信任边界与审批原子 CAS**：
  - `github`/`email`/`website` 入库强制降级为 `untrusted`（公开 Webhook `/api/webhooks/:source` 严格白名单限制仅放行这三类），经随机 Nonce 分隔符包裹并做注入扫描，命中即硬阻断写操作提案并高优告警。
  - `ApprovalDecision`（`approved`/`rejected`）与 6 态 `ApprovalStatus`（`pending → executing → executed | failed | rejected | expired`）拆分；批准与拒绝均走 SQLite 原子 CAS（失配时仍回推当前真实 `approval.updated` 防止前端卡死），批准后仅读取冻结 DB 参数在事务外执行并 `try/catch` 兜底，重启发现遗留 `executing` 严禁重放而直接标 `failed(interrupted_during_execution)`。
- **人格脑/工具脑解耦与全注入时钟（[ADR-005](file:///d:/Neeko-project/docs/ADR/ADR-005-persona-and-tool-decoupling.md)）**：
  - 新增 `PersonaExpressionProvider` 接口与 `StubPersonaProvider`（合规 Zod 校验 + 客服禁语安全兜底）；Outbox 去重、00:00–07:00 静默时段、30 分钟来电冷却及持久化 `expiresAt` 30s 响铃超时全量通过可注入 `Clock` 计算，并提供 `tick()`/`flush()` 步进入口实现零等待确定性单测。
- **双进程通信、WS `serverEpoch` 与前端双模降级**：
  - Brain ↔ Gateway 走带 SHA-256 + `timingSafeEqual` 校验（`X-Neeko-Internal-Token`）与 1MB (`413`) 限制的双向无状态 HTTP（空闲零心跳兼容 `instabox.sh` 休眠），Gateway 直通 Brain `GET /internal/snapshot` 不维护易分叉副本；WS 仅广播增量递增 `seq` 并携带 `serverEpoch`，客户端同源 `/api` & `/ws` 经 Vite 代理直连，无后端静默退回 Step 2 离线体验，复古小显示器在 `useFrame` 内零 GC 脉冲复用 30fps 待机帧率。

## 3. 实现与验证（Implementation & Verification）
- **正式规格与 Ticket 归档**：[step3-brain-memory-bridge.md](file:///d:/Neeko-project/docs/specs/step3-brain-memory-bridge.md) 及 GitHub Issues `#1`–`#7` 全部完成并关闭。
- **工程化落地**：
  - `@neeko/protocol`（commit `21f8d6b`）：新增 `ApprovalDecision`、6 态 `ApprovalStatus`、`ToolFact`、`PersonaExpressionProvider`、`RoomAmbientState`、`ActiveCallInvite`/`CallOutcome`、`BrainWakeController`、`Clock` 与版本化 WS 信封。
  - `@neeko/memory`（commit `a126e1c`）：实现 `atomic-fs.ts`、`frontmatter.ts`、`memory-store.ts`、`dreaming.ts`（`StubReasoningProvider` + 4 步幂等 `runNightlyDreaming`）。
  - `@neeko/brain`（commits `26a1e7c`、`95c62d2`）：实现 `SqliteBrainStore`、缓存 `Intl` 与 2 年搜索上限 5 段 Cron、`AlwaysOnBrain`、`security.ts`、`actions.ts`（7 个内置分权工具）、`outbox.ts`、`GovernedBrain`、`SerialReversePusher` 与 `BrainHttpServer`。
  - `@neeko/gateway` + `scripts/dev-live.ts`（commits `4e45c03`、`57f8c4b`）：实现 `LocalWakeController`、`HttpBrainTransport`、`GatewayServer`（25s `ping` 僵尸清理、多端消卡广播）与 `pnpm dev:live` 一键联调脚本。
  - `@neeko/client`（commits `c51832c`、`622a81f`）：实现 Vite 同源代理、`LiveConnectionMachine`、30fps 小显示器环境脉冲、`ConnectionBadge`、`ApprovalCardOverlay`、`CallInviteOverlay` 及 5-Tab 造物主抽屉（「模拟」Tab 6 大场景）。
  - **Code Review 加固与回归修复**（commit `1075257`）：经双轴 `/code-review` 修复了 Webhook 白名单 403、非毒化 `operationChain`、Brain 同日 Dreaming 真实历史事件幂等、`late_night_coding` 抢占后续场景文案、WS 广播专属 `seq` 多端不误清气泡、拒绝态 SQL CAS 与异常动作 `failed` 收口、以及 Windows 优雅停机与进程树清理。
- **自动化门禁与实机验证**：
  - `pnpm typecheck`：全仓 5 个 workspace 子包 + `tsconfig.scripts.json` 零错误通过。
  - `pnpm test`：Vitest **19 个测试文件、93 条确定性用例** 100% 通过（含端口 `0` 真实 HTTP/WS 多客户端集成测试，耗时 ~5.4s，零 `ExperimentalWarning` 噪声）。
  - `pnpm --filter @neeko/client build`：Vite 生产构建零报错通过（365ms）。
  - **实机联调**：通过 `pnpm dev:live` 启动三端并完成 6 大模拟场景端到端联机实测。

## 4. 踩坑笔记（Pitfalls & Notes）
1. **SQLite 同毫秒时间戳并发与外部 Clock 偏差**：`FixedClock` 或同毫秒连续入队时，按 `created_at, id(UUID)` 排序会按随机 UUID 乱序，必须补 `rowid` 次级排序；同时 `inbox_events.available_at` 必须取 Brain 自身 `Clock` 而非外部发送方 `timestamp`，避免时区/时钟偏差导致事件卡在未来不可见。
2. **HTTP Keep-Alive、WS 异步测试队列与 Windows `tsx` 进程树**：Node 22 `fetch()` 默认复用的 Keep-Alive 连接会阻塞 `server.close()` 导致测试挂死，停机必须配齐 `closeIdleConnections()` + `closeAllConnections()` + `ws.terminate()`；测试等待器内部切忌在 `while (waiters.length > 0)` 中让未命中回调原地 `push` 自己；Windows 下 `tsx` 会拉起孙子进程，`dev:live` 停机需先走内部 HTTP 通知 Brain 释放租约再对残留 PID 执行 `taskkill /T /F`。
3. **WS 全局递增 `seq` 与同日 Dreaming 合成事件 ID**：若单播 `session.snapshot` / `pong` 与广播共享递增 `seq`，第二标签页建连会导致第一标签页误判跳号触发 `snapshot.request` 并清掉刚弹出的台词气泡；另外 Dreaming 必须读取 `inbox_events` 真实已消费事件 ID 喂给水位线，否则每次生成新 UUID 会破坏同日幂等。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）
> *[预留区块：待后续接入真实推理与语音模型后，由 Neeko 回顾自己拥有持久记忆、夜间写日记、桌面小红灯告警和主动打骚扰电话的第一天。]*

## 6. 下期预告（Next Up）
- 合并 `feat/step3-brain-memory-bridge` 至 `main` 并清理临时分支；
- 接下来可按路线图切入 **可插拔真实模型适配层**（接入 `RealtimeSessionProvider` 双向低延迟语音/视觉流，以及为 `ReasoningModelProvider` / `PersonaExpressionProvider` 接入真实后端推理模型）或 **部署 `apps/brain` 至 `instabox.sh` 云端房子**。

---

<details>
<summary>沟通细节与技术备忘</summary>

### 关键架构收口（两轮 `/grill-me` + 边界加固）
1. **存储边界**：`packages/memory` 零第三方 YAML 库、零 AI SDK，通过 `os.tmpdir()` 独立单测；`apps/brain` 封装 `BrainStore` 接口隔离 `node:sqlite`，保留未来迁移或替换空间。
2. **安全与审批铁律**：任何外部 `untrusted` 数据永不改写 `user_rules.md`；任何审批决策只传 `approvalId + decision + clientRequestId`，执行参数严格只读 DB 冻结快照；崩溃恢复遇到 `executing` 绝不重放。
3. **测试接缝（4 层）**：`packages/protocol` Schema 边界 → `packages/memory` 临时目录 + 注入 `Clock` + `StubReasoningProvider` → `apps/brain` `:memory:`/重开库 + `tick()`/`flush()` → `apps/gateway` + Brain 端口 `0` 环回 + `apps/client` 无头状态机与 30fps `LightingComposer`。

</details>
