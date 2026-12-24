# T2 / AUD-02 + D-02 + D-06 自进化审批整改实施方案（所有者已拍板）

- 基线：`e4ef09689aa5eea228088040aac416e0cc9525a7`
- 分支：`fix/t02-self-evo-approval`
- 状态：所有者已最终拍板（凭证方案 A、A+B 类修改接口范围、propose/L3 语义、IM `/dream` 策略 1 以及两项源码级修正），本文档为实施依据，不再有待确认项。
- 现状核对（与任务书一致）：
  - `apps/brain/src/http-server.ts:106-118`：`SelfEvoProposeBodySchema` 直接接收调用方 `trigger.trustLevel/tainted/anonymized`，`SelfEvoStartBodySchema` 接收调用方 `ownerApproved: boolean` / 任意 `approvalId`。
  - `apps/brain/src/self-evo-orchestrator.ts:299-302`：L3 只看 `opts?.ownerApproved !== true`；`approvalId` 仅存储，不回查 `deferred_approvals`；`detectAndPropose()` 不创建审批记录。
  - `apps/brain/src/http-server.ts:245`：唯一鉴权是 `x-neeko-internal-token`；`apps/gateway` 全目录不暴露任何 self-evo 路由。
  - `apps/gateway/src/brain-transport.ts:196-205`：`requestJson` 只附带 `x-neeko-internal-token`，不携带 owner 凭证；全进程共用同一个 `HttpBrainTransport` 实例（`/api/*`、IM Webhook/适配器、`cron-patrol`、`patrol-scheduler`）。
  - `apps/brain/src/brain-store.ts:1433-1443`：`listPendingApprovals()` 返回所有 `pending/executing` 审批，不区分通用工具审批与控制面审批。
  - `apps/brain/src/main.ts`：尚未读取 `NEEKO_OWNER_TOKEN` / `NEEKO_OWNER_ACCESS_TOKEN`；`apps/gateway/src/main.ts:109-124` 已按 `NEEKO_OWNER_TOKEN || NEEKO_OWNER_ACCESS_TOKEN` 构造 `OwnerAuthManager`（production 要求 >= 24 字符）。

## 1. owner 凭证如何从 Gateway 到达 Brain（方案 A，已拍板）

**采用 `x-neeko-owner-token` 请求头 + Brain 常量时间比对。**

- **Brain 读取与 fail-fast**：
  - `apps/brain/src/main.ts` 读取 `NEEKO_OWNER_TOKEN`，并兼容回退读取旧变量 `NEEKO_OWNER_ACCESS_TOKEN`（与 `apps/gateway/src/main.ts` 及 `OwnerAuthManager` 规则保持一致），传入 `BrainHttpServer` 的 `ownerToken` 选项。
  - `NODE_ENV=production` 时缺失或长度 `< 24` 字符直接 fail-fast 启动失败。
  - 非 production 未配置时保持现有开发行为（不启用 owner 门）；一旦配置则强制启用 owner 门。
  - 测试显式传入 `ownerToken`。
- **Brain 校验**：新增 `verifyOwnerToken(received, expected)`，用 `timingSafeEqual(sha256(received), sha256(expected))` 做常量时间比对（长度不同也不抛 `RangeError`）。**严禁记录 `x-neeko-owner-token` 或 token 原文**；未授权日志只记录 `method` 和 `path`。
- **鉴权层次**：修改类接口要求 **内部 token + owner 凭证** 两层；只有内部 token 返回 401。
- **Gateway 传递边界（源码级硬约束）**：
  - `HttpBrainTransport` 新增可选构造选项 `ownerToken`（`apps/gateway/src/main.ts` 传入已解析的 `NEEKO_OWNER_TOKEN || NEEKO_OWNER_ACCESS_TOKEN`）。
  - **禁止在 `HttpBrainTransport.requestJson` 中按“非 GET”全局附带 `x-neeko-owner-token`**。仅在明确的控制面修改类转发方法 `setPreferredModel`、`simulate`、`debugEmotion`、`debugDreaming` 内显式向 `requestJson` 传入 owner 凭证开关，由 `requestJson` 仅在该显式开关为真且 `ownerToken` 非空时附加请求头。
  - `enqueueEvent`（`POST /internal/inbox`）、`cancelEvent`（`POST /internal/inbox/:id/cancel`）、`fastRecall`（`POST /internal/mind/fast-recall`）及所有 GET 请求**必须确保不携带** `x-neeko-owner-token`。
  - 不新增路由，不改动登录/Cookie/CSRF 机制；Gateway 改动限定在 `apps/gateway/src/brain-transport.ts`、`apps/gateway/src/main.ts` 及 `/dream` 相关调用点。
- **IM `/dream` 斜杠命令（策略 1，单列信任边界）**：
  - 允许已通过渠道白名单校验的 owner IM（Feishu：`chatType === 'p2p'` 且 `senderOpenId === allowedOpenId`；Telegram：`chat.type === 'private'` 且 `senderId === allowedUserId`）触发 `/dream`。
  - 该调用点经 `handleSlashCommand('/dream') -> brainTransport.debugDreaming()` 转发至 `POST /internal/debug/dreaming`，由 Gateway **仅在该显式控制面调用点**透传 `x-neeko-owner-token`。
  - **信任边界**：普通 Webhook、群聊/非白名单发送者消息、普通 IM 文本消息与 `approval_decision` 回流走 `enqueueEvent -> POST /internal/inbox`，**绝不携带 owner 凭证**；`POST /api/debug/dreaming` 同样只在已通过 Gateway owner 会话 + CSRF（及 debug 路由开关）校验后经 `debugDreaming()` 携带 owner 凭证。
- **本机运维/命令行**：`scripts/digest-telemetry.ts --propose`、`scripts/live-verify-e2e.ts`（`/internal/debug/dreaming`）、`scripts/dev-live.ts`（`/internal/shutdown`）按修改类路由补 `x-neeko-owner-token`，值来自 `NEEKO_OWNER_TOKEN || NEEKO_OWNER_ACCESS_TOKEN`；数据面调用（`/internal/tick`、`/internal/inbox` 等）不附带 owner 凭证。

## 2. L3 审批记录由谁创建、如何绑定参数并只用一次（已拍板）

**复用现有 `deferred_approvals` 表与 CAS，不新建审批系统、不改数据库 schema（`payload_json` 列已存在）。**

- **创建者**：`SelfEvoOrchestrator.detectAndPropose()` 服务端创建。仅当提案为 `tier === 'L3'` 且通过 taint firewall / L4 阻断 / fuse 检查、即将写入 `PROPOSED` run 时，在同一流程内调用 `brainStore.createApproval()` 写入一条 `status: 'pending'` 审批记录：
  - `id: appr_self_evo_<uuid>`，`actionType: 'self_evo.start_dev_run'`（常量 `SELF_EVO_START_APPROVAL_ACTION_TYPE`），`target: runId`，`riskLevel: 'high'`。
  - `actionInvocation: { actionName: 'self_evo.start_dev_run', arguments: { runId, tier: 'L3', targetPaths, summary } }`（冻结参数，固定字段顺序规范化）。
  - `payload: { kind: 'self_evo_l3', runId, tier: 'L3', argsSha256 }`，其中 `argsSha256 = SHA-256(规范化 JSON({ runId, tier, targetPaths, summary }))`（沿用 T6 摘要做法，建单时写入 `payload_json`）。
  - run 记录的 `approvalId` 回填为该审批 ID，`propose` 响应随之带出；L1/L2 不创建审批，`approvalId` 保持 `null`。
- **参数绑定（启动时双重校验）**：`POST /internal/self-evo/runs/:id/start` 进入 `SelfEvoOrchestrator.startDevRun(runId, { approvalId })` 后，L3 必须完成以下校验，任一不符即拒绝且**不消费 CAS、不改写审批状态**：
  1. `run.approvalId === approvalId`（跨 run 复用被拒）；
  2. `approval.actionType === 'self_evo.start_dev_run'` 且 `approval.target === runId`；
  3. `approval.payload.kind === 'self_evo_l3'`、`payload.runId === runId`、`payload.argsSha256` 为 64 位小写十六进制；
  4. `approval.actionInvocation.actionName === 'self_evo.start_dev_run'`，冻结 `arguments` 形状合法；
  5. 用审批记录冻结的 `actionInvocation.arguments` 重算摘要，必须等于 `payload.argsSha256`（审批创建后被篡改即拒）；
  6. 用当前 run 记录的 `{ runId, tier, targetPaths, summary }` 重算摘要，必须等于同一摘要（审批后 run 参数被改即拒）。
- **只用一次**：通过校验后调用现有 `brainStore.claimApprovalForExecution(approvalId, nowIso)` 做原子 CAS `pending -> executing`；只有 CAS 成功者能继续启动。`executed`、`executing`、`failed`、`rejected`、`expired` 状态均在 CAS 前被 fail-closed 拒绝。启动成功后 `finalizeApproval('executed')`；CAS 后任何启动失败路径 `finalizeApproval('failed')`；进程在 claim 后崩溃则停在 `executing`（不可复用，Brain 启动恢复流程会将其标记为 `failed` 而绝不重放）。
- **批准语义与入口**：不经过通用 `approval_decision -> actionRegistry` 执行链（避免把 self-evo 动作暴露到模型可见工具表或让 governed-brain 耦合 self-evo 执行）。批准动作就是 owner 携内部 token + owner 凭证 + 对应 `approvalId` 调用 `POST /internal/self-evo/runs/:id/start`，完成 `argsSha256` 双重校验 + CAS + finalize。
  - `SelfEvoStartBodySchema` 改为 `.strict()` 且只接受 `{ approvalId?: string }`；出现 `ownerApproved` 等未声明字段直接 400。
  - 移除 `startDevRun` 的 `ownerApproved` 布尔门；L3 缺少 `approvalId` 拒绝；L1/L2 传入 `approvalId` 拒绝。run 记录的 `ownerApproved` 仅作为成功后由服务端写入的审计标记（L3 经真实审批消费后为 `true`），不接受调用方输入。
- **`deferred_approvals` 通用审批链隔离（必须落实）**：
  - `apps/brain/src/governed-brain.ts` 的 `handleApprovalDecisionEvent`（`approval_decision` 入口）在查到审批记录后，对 `actionType === 'self_evo.start_dev_run'` 做显式 fail-closed 拦截：在调用 `claimApprovalForExecution` / `rejectApprovalIfPending` 之前直接返回空增量，不得消费 CAS、不得改写审批状态、不得进入 `actionRegistry.execute`。
  - `SqliteBrainStore.listPendingApprovals()` 的展示/过滤边界：SQL 查询排除 `action_type = 'self_evo.start_dev_run'`，因此该类控制面审批不会出现在通用待审批列表、`getSnapshot().pendingApprovals`、`/approvals` 卡片或 pending 计数中；只能通过 `propose` 响应中的 `approvalId` + `getApproval()` 供 self-evo `start` 入口直接读取。`listExecutingApprovals()` 保持不变，仍供崩溃恢复把残留 `executing` 审批标记为 `failed`（不重放）。
- **残余风险披露**：`mark-deployed-verified` 的 `postDeployVerifyPassed` 仍为调用方布尔位，属独立验证端口/回执（T9/D-03 verifier 域）；T2 只给它加 owner 凭证与内部 token，不伪造部署验证能力，该残余风险在实施报告中显式列明。

## 3. 哪些接口算修改类（A 类 + B 类同批纳入 T2，已拍板）

**A. self-evo 写接口（6 个，全部要求内部 token + owner 凭证）**

| 路由 | 说明 |
|---|---|
| `POST /internal/self-evo/propose` | 创建 run（L3 同时创建待审批记录）；信任等级由服务端推导 |
| `POST /internal/self-evo/runs/:id/start` | 启动自进化运行；L3 需真实审批记录 + 摘要校验 + CAS |
| `POST /internal/self-evo/runs/:id/open-pr` | 创建 PR |
| `POST /internal/self-evo/runs/:id/mark-merged` | 变更 run 状态 |
| `POST /internal/self-evo/runs/:id/mark-deployed-verified` | 变更 run 状态 |
| `POST /internal/self-evo/runs/:id/abort` | 中止 run |

**propose 的信任等级由服务端推导**：请求体 `trigger` 使用 `.strict()` 对象，只允许 `source`（可选，仅 `owner_instruction` / `telemetry_aggregate`）、`summary`、`metricKey`；外层请求体同样 `.strict()`。调用方自报的 `trustLevel` / `tainted` / `anonymized` 一律 400 拒绝。校验 owner 凭证后由服务端构造 `SelfEvoTriggerInput`：
- `source` 缺省或 `owner_instruction` → `{ source: 'owner_instruction', trustLevel: 'owner_trusted', tainted: false }`；
- `source: 'telemetry_aggregate'` → `{ source: 'telemetry_aggregate', trustLevel: 'system_aggregate', tainted: false, anonymized: true }`；
- 其他 source 一律 400。

**B. 其他 Brain 控制面写接口（7 个，同批要求内部 token + owner 凭证）**

- `POST /internal/models`
- `POST /internal/simulate`
- `POST /internal/debug/emotion`
- `POST /internal/debug/dreaming`
- `POST /internal/hosts/reconnect`
- `POST /internal/approval-forward-alerts/:id/retry`
- `POST /internal/shutdown`

**C. 非修改类/数据面（维持现有鉴权，不得附带 owner 凭证）**

- 全部 GET 只读接口（health/quota/models/snapshot/desk-brief/voice/context/self-awareness/artifacts/approval-forward-alerts/self-evo runs 与 run 详情）。
- `POST /internal/mind/fast-recall`
- `POST /internal/tick`
- `POST /internal/inbox`、`POST /internal/inbox/:id/cancel`

## 4. 改动文件、Gateway 改动、与 T6 的关系

**Brain**

- `apps/brain/src/http-utils.ts`：新增 `verifyOwnerToken`（常量时间、SHA-256 先哈希）、`resolveOwnerToken`（读取新/旧 owner token 环境变量与 production fail-fast 规则）。
- `apps/brain/src/self-evo-guard.ts`：新增常量 `SELF_EVO_START_APPROVAL_ACTION_TYPE`。
- `apps/brain/src/self-evo-orchestrator.ts`：`detectAndPropose()` 为 L3 创建 `deferred_approvals` 审批并绑定 `argsSha256`；`startDevRun()` 移除 `ownerApproved` 布尔门，改为真实审批记录双重摘要校验 + `claimApprovalForExecution` CAS + `finalizeApproval('executed' | 'failed')`。
- `apps/brain/src/http-server.ts`：`ownerToken` 选项与修改类路由 owner 门（A+B 类）；propose 服务端推导 trigger + `.strict()`；start schema `.strict()` 且仅接受 `approvalId`。
- `apps/brain/src/main.ts`：解析 owner token（新/旧变量回退，production fail-fast）并传入 `BrainHttpServer`。
- `apps/brain/src/brain-store.ts`：`listPendingApprovals()` 过滤 `self_evo.start_dev_run` 控制面审批（边界见 §2）。
- `apps/brain/src/governed-brain.ts`：`approval_decision` 入口对 `self_evo.start_dev_run` fail-closed 拦截（不消费 CAS、不改状态）。

**Gateway（单列批准的最小定向范围）**

- `apps/gateway/src/brain-transport.ts`：`HttpBrainTransport` 新增 `ownerToken` 选项；仅在 `setPreferredModel`、`simulate`、`debugEmotion`、`debugDreaming` 显式携带 `x-neeko-owner-token`；`enqueueEvent`/`cancelEvent`/`fastRecall`/所有 GET 不携带；不按“非 GET”全局附带。
- `apps/gateway/src/main.ts`：把已解析的 `NEEKO_OWNER_TOKEN || NEEKO_OWNER_ACCESS_TOKEN` 传给 `HttpBrainTransport`。
- `/dream` 相关调用点：`apps/gateway/src/channels/slash-commands.ts`（以及其白名单入口 Feishu/Telegram 适配器）仅经 `debugDreaming()` 走上述显式透传，不扩大任何 Webhook/普通消息的凭证范围。
- 不新增路由、不改登录/Cookie/CSRF。

**脚本**

- `scripts/digest-telemetry.ts`：`--propose` 请求体不再发送 `trustLevel/tainted/anonymized`（由 Brain 服务端推导），并解析/携带 `x-neeko-owner-token`（`NEEKO_OWNER_TOKEN || NEEKO_OWNER_ACCESS_TOKEN`）。
- `scripts/live-verify-e2e.ts`：仅 `POST /internal/debug/dreaming` 补 `x-neeko-owner-token`（复用已读取的 `ownerToken`）；`tick`/`inbox`/GET 不附带。
- `scripts/dev-live.ts`：`POST /internal/shutdown` 补 `x-neeko-owner-token`（读取新/旧 owner token 变量）。

**测试（先写负向测试并保留旧代码首次失败日志）**

- Brain：`apps/brain/src/__tests__/self-evo-approval-binding.test.ts`（新增，L3 审批创建/摘要/一次性消费/执行失败/重放/跨 run 与参数篡改）、`apps/brain/src/__tests__/http-server-owner-gate.test.ts`（新增，A+B 类缺/错 owner 凭证、propose 伪造 `trustLevel/tainted/anonymized`、start 伪造 `ownerApproved: true`、非修改类无需 owner 凭证）、`apps/brain/src/__tests__/approval-chain-isolation.test.ts`（新增，`approval_decision` 对 `self_evo.start_dev_run` 批准/拒绝 fail-closed 且不破坏原审批记录、`listPendingApprovals()` 不暴露该类审批）。
- Gateway：`apps/gateway/src/__tests__/brain-transport-owner-credential.test.ts`（新增，四个控制面方法携带 owner 头；`enqueueEvent`/`cancelEvent`/`fastRecall`/GET 绝不携带；`/dream` 路径携带）。
- 更新既有：`http-server-self-evo.test.ts`、`self-evo-orchestrator.test.ts`、`tests/eval/telemetry-digestor.test.ts`（适配新 schema/真实审批/owner 凭证；不放宽断言）。

**与 T6 的关系与文件重叠说明**

- 两者都从 `e4ef096` 各自切分支：`fix/t06-import-approval-binding`、`fix/t02-self-evo-approval`。
- **T2 不依赖 T6 的代码**，不 merge、不 cherry-pick T6：T2 只复用 T6 的**做法**（建单时把规范化参数 SHA-256 摘要写入 `deferred_approvals.payload_json`，执行前重算比对，并沿用 `claimApprovalForExecution` CAS 做一次性消费）。
- **重叠文件**：`apps/brain/src/governed-brain.ts` 同时被 T6（工具审批建单时写入 `candidateFileSha256`）与 T2（`approval_decision` 入口隔离 `self_evo.start_dev_run`）修改，但改动位置互不重叠；需待两项独立复核通过后再统一集成，集成时人工核对两处改动均保留。

## 5. 已关闭的所有者确认项

1. 凭证传递：方案 A（`x-neeko-owner-token` 原始头经回环 + Brain 常量时间比对）。
2. 修改类范围：A 类 + B 类同批纳入 T2；Gateway 仅做最小定向改动；非修改类不带 owner 凭证。
3. `propose` 强制内部 token + owner 凭证；L3 批准语义为真实 `deferred_approvals` 记录 + `argsSha256` 双重校验 + CAS；`mark-deployed-verified` 的 `postDeployVerifyPassed` 残余风险归 T9/D-03 verifier 域并在报告披露。
4. IM `/dream`：策略 1（渠道白名单校验后的 owner IM 经 Gateway 显式控制面调用点透传 owner 凭证）。
5. 两项源码级修正：禁止 `requestJson` 全局附带 owner 凭证（仅四个显式控制面方法）；`approval_decision` 对 `self_evo.start_dev_run` fail-closed 隔离 + `listPendingApprovals()` 过滤边界。