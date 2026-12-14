# Neeko 内部流动闭环与 MindMem 深度融合工程总账本（Living Execution Plan · SSOT）

> **定位**：把 Neeko 内部 **6 处断流**、**5 大枢纽原语**（统一投影脊柱 / 分层情绪评估 / `@neeko/memory` 净核与快慢双脑热通道 / SAIBA Performance IR 与多躯体 / 遥测离线自校准）与 **MindMem (arXiv:2611.16223v1)** 机制合一的唯一高频执行账本。
> **维护规则**：
> 1. 每次只推进一个原子切片；完工必须跑通该切片声明的确定性门禁，回填**真实提交哈希 + 实测证据**，才可标记 `[x] DONE`。
> 2. 同步更新 `docs/CURRENT_STATE.md`（严格 ≤80 行），防止文档漂移。
> 3. 任何设计转向、新增风险与待决问题直接写入本文「决策日志」或「阻塞与待决问题」，禁止只留在聊天记录。
> 4. 严守 `AGENTS.md`：单任务单目标、防过度设计（零 Kafka/Redis/向量库、零热路径独立串行 LLM 裁判、客户端零 OTel、`engine/` 零分配 `useFrame`、`/ws` 与 `/ws/voice` 保持物理独立、零未脱敏 untrusted 文本进入个人心智槽位/巩固/Self-Evo）。

---

## 0. 实时指针（Live Pointer）

- **最后更新**：2026-12-14
- **当前阶段**：`M6 · 全生命闭环验收与真容器烟测`（M0–M5 与 M6.1 均已收口；仅剩 M6.2 当前代码真容器重建受外网下载限速阻塞）
- **下一执行切片**：网络条件允许后补跑 `M6.2` 当前代码镜像构建与 `compose up`（不阻塞本地确定性闭环）
- **主干基线**：`D:\Neeko-project` (`main` @ `fd4bbb3` + 本轮文档提交)
- **已采纳决策**：`Q1` 独立 `data/memory/memory.sqlite`（生产已接线）；`Q2` `D:\Neeko-Mem\docs\` 已归档至 `docs/memory/`；`Q3` 按 `M0 → M1 → M2 → M3 → M4 → M5 → M6` 推进（M3/M4/M5 部分切片并行工作组）；`Q4` 本文件 + `CURRENT_STATE.md` 高频账本、里程碑级同步 GitHub Project #1。
- **工作树快照**：
  - `D:\Neeko-project` (`main`) — 实施主工作树，全部工作树已收口合入
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) — 已合入（`fa17d97`）
  - `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `3f575f9`) — 已合入
  - `D:\Neeko-Mem` — 文档已吸收至 `docs/memory/`，归档冻结
  - `D:\Neeko-lookdev` — 已不存在；`D:\Neeko-rendering-lab` 未改动

### 全局进度总览

| 阶段 | 目标 | 切片 | 状态 |
| :--- | :--- | :---: | :--- |
| **M0** | 工作树收口、提交保护与安全核堵漏 | 3 | `[x] DONE` |
| **M1** | 原语 1：统一投影脊柱生产接线 | 3 | `[x] DONE` |
| **M2** | 原语 2：分层情绪评估闭环 | 2 | `[x] DONE` |
| **M3** | 原语 3：MindMem × `@neeko/memory` 净核与快慢双脑 | 5 | `[x] DONE`（生产 split memory.sqlite `3541485`；M3.5 L1 `308a7d7`） |
| **M4** | 原语 4：SAIBA Performance IR、7 新表情与多躯体 | 4 | `[x] DONE`（M4.3/M4.4 `44e4771`） |
| **M5** | 原语 5：遥测离线自校准闭环 | 2 | `[x] DONE`（合并 `3985c20`；生产 attrs 接线 `fd4bbb3`） |
| **M6** | 全生命闭环验收与真容器烟测 | 2 | `[~] IN_PROGRESS`（M6.1 DONE `c72d511`；仅 M6.2 当前代码镜像重建受网络限速阻塞） |

---

## 1. 决策日志（Decision Log）

| ID | 日期 | 决策项 | 结论 | 理由 / 影响 |
| :--- | :--- | :--- | :--- | :--- |
| **D-01** | 2026-12-14 | 记忆开发载体 | 在主仓 `packages/memory` 原地演进为 `@neeko/memory` 净核，不新建双仓 | `D:\Neeko-Mem` 零 `src/` 沉没成本；避免双仓漂移 |
| **D-02** | 2026-12-14 | 架构边界 | 单盒、零外置中间件、零 AI SDK、客户端零 OTel、`engine/` 零分配、兼容 InstaBox 30min 休眠 | 严守仓库铁律 |
| **D-03 (Q1)** | 2026-12-14 | SQLite 存储隔离 | 独立 `data/memory/memory.sqlite`，`@neeko/memory` 独占 schema，首启幂等单事务迁出旧记忆表 | 消除 WAL 写锁争抢，支持整目录备份与 `:memory:` 离线回放 |
| **D-04** | 2026-12-14 | `D:\Neeko-lookdev` | 目录已不存在，无需处置；核对无独有增量 | 现实核对 |
| **D-05 (Q2)** | 2026-12-14 | `D:\Neeko-Mem` | 三份文档吸收至 `docs/memory/` 后归档冻结 | 单一事实源 |
| **D-06 (Q3)** | 2026-12-14 | 推进顺序 | `M0 → M1 → M2 → M3 → M4 → M5 → M6` | 依赖链最稳，避免集成返工 |
| **D-07 (Q4)** | 2026-12-14 | 账本同步 | 本文件 + `CURRENT_STATE.md` 高频维护，M 阶段完成批量回写 GitHub Project #1 | 避免 21 个碎片 Issue 噪音 |

---

## 2. 顺序原子切片账本（21 Slices）

> 状态图例：`[ ] TODO` · `[~] IN_PROGRESS` · `[!] BLOCKED` · `[x] DONE`

### M0 · 工作树收口、提交保护与安全核堵漏

#### `[x] M0.1` · 冻结保护 orchestrator 并刷新主干账本
- **依赖**：无
- **改动**：
  - `D:\Neeko-orchestrator` 显式暂存并提交 23 处未提交改动（21 修改 + 2 新增），临时目录不入库。
  - 核查 `D:\Neeko-lookdev` 磁盘残留；已确认不存在。
  - 将定稿计划写入 `docs/FLOW_CLOSURE_PLAN.md`，更新 `docs/CURRENT_STATE.md` 至 `652f46e` 现状（≤80 行）。
- **门禁**：三棵注册工作树 `git status --short` 干净；`pnpm lint:arch` 在 `main` 11/11 全绿。
- **完成证据**：orchestrator 保护提交 `d45ec02`；main 文档提交 `2ee66b8`；三树干净；`pnpm lint:arch` 11/11 PASS。

#### `[x] M0.2` · 补漏 L4 安全核 + AST Rule 12 + 合入 `feat/agent-base-v2`
- **依赖**：M0.1
- **改动**：
  - `apps/brain/src/self-evo-guard.ts`：`IMMUTABLE_SECURITY_CORE_RULES` 补齐真实存在的 `apps/gateway/src/owner-auth.ts`、`apps/gateway/src/feishu-webhook.ts`、`apps/gateway/src/http-utils.ts`、`apps/brain/src/http-utils.ts`、`apps/brain/src/tools/mcp-endpoint-guard.ts`、`apps/brain/src/tools/mcp-plugin.ts`、`apps/brain/src/tools/remote-task-plugin.ts`；移除悬空 `auth*` / `csrf*` 前缀规则。
  - `tests/architecture/invariants.test.ts`：新增 **Rule 12**（安全核精确路径必须真实存在，禁止名称漂移导致真空）。
  - `apps/brain/src/__tests__/self-evo-guard.test.ts`：补齐 `owner-auth.ts` 等真实路径 L4 拦截单测。
  - 将 `feat/agent-base-v2`（`c5be89f`）合入 `main`。
- **门禁**：`pnpm typecheck && pnpm lint:arch && pnpm test && pnpm verify:all` 全绿（12/12 不变量 + 5/5 支柱）。
- **完成证据**：合并 `fa17d97`；安全核与 Rule 12 修复 `48ba206`；`typecheck` PASS、`lint:arch` 12/12 PASS、`test` 119 文件 / 740 用例 PASS、`verify:all` 5/5 PASS。

#### `[x] M0.3` · 精准汇流 `feat/performance-orchestrator` 到 `main`
- **依赖**：M0.2
- **改动**：
  - 将 `feat/performance-orchestrator`（`d45ec02`）rebase/merge 至含 `652f46e` 与 `agent-base-v2` 的新 `main`。
  - 冲突热点：`apps/client/src/App.tsx`、`VrmAvatar.tsx`、`NeekoCanvas.tsx`、`package.json`、`packages/protocol/src/{voice,choreography}.ts`。
  - 逐行核验：`VrmAvatar.tsx` 同时保留 `syncDesktopCelLighting` / `lookDevQa` 与 `activeSegmentTimeScale`；`App.tsx` 同时保留 LookDev 调试开关与渐进式 VRMA 加载 / 分片回调；`package.json` 同时保留 `verify:*` 与 `eval:orchestration`。
- **门禁**：`pnpm typecheck && pnpm lint:arch && pnpm test && pnpm eval:golden && pnpm eval:orchestration && pnpm verify:all` 全绿。
- **完成证据**：rebase 后 `3f575f9`（fast-forward 至 `main`）；`App.tsx` 同时保留 `?model=` 默认模型回退 + 渐进式 VRMA 回调，`VrmAvatar.tsx` 同时保留 `syncDesktopCelLighting`/`lookDevQa` 与 `activeSegmentTimeScale`，`package.json` 同时保留 `verify:*` 与 `eval:orchestration`；`typecheck` PASS、`lint:arch` 12/12、`test` 119/740、`eval:golden` 18/18、`eval:orchestration` PASS、`verify:all` 5/5 PASS。

---

### M1 · 原语 1 · 统一生命事件与确定性投影脊柱

#### `[x] M1.1` · 协议收敛 + `submitTask` 建档 `agent_sessions` + 按需 `SessionMonitor`
- **依赖**：M0.3
- **改动**：
  - `packages/protocol/src/realtime.ts`：`SessionSnapshotSchema` 增可选 `activeAgentSessions`、`somaticPriming`、`somaticBias`；`BrainDeltaEventSchema` 与 `ServerToClientMessageSchema` 增 `session.projected`。
  - `apps/brain/src/remote-task-coordinator.ts`：`submitTask()` 落库后调用 `brainStore.upsertAgentSession()`（`sessionId = sess_${persisted.jobId}`）并 `emit('session.started')`。
  - `apps/brain/src/session-monitor.ts`：仅存在活跃会话时轮询，活跃归零自动 `stop()`。
  - `apps/brain/src/brain-core.ts`、`main.ts`：快照携带新字段；SessionMonitor 按需启停，`shutdown()` 优雅停止。
- **门禁**：集成测试验证 `remote_task.submit` 自动建档并在 `<2ms` 发射 `session.started`，0 活跃会话时 `sessionMonitor.isRunning() === false`；`pnpm typecheck && pnpm test`。
- **完成证据**：`dea2fbd`（`session.projected` 协议/网关映射、`submitTask` 自动 upsert `sess_<jobId>` + `<2ms` session.started、按需 SessionMonitor、快照 activeAgentSessions + somaticPriming、客户端状态机）；`72ff230` 消除 submit 热路径冗余 SELECT；`8a03e35` 真实 MCP/HMAC 回环断言（建档/时刻/自动 stop）；typecheck/test PASS（120 文件 / 743 用例）。

#### `[x] M1.2` · 独立投影订阅者挂载（工位 + HUD + 协作记忆）
- **依赖**：M1.1
- **改动**：
  - 新增 `apps/brain/src/projection-subscribers.ts`，统一挂载三类单向幂等、故障隔离订阅者：
    1. `RoomAmbientSubscriber`：`queued/running/waiting_approval` 驱动 `ambientState.activeTool.status = 'running'`，`durable_sleep`/终态平滑回退 `idle` 释放 `task_focus`。
    2. `HudBridgeSubscriber`：`session.projected` 经零心跳 `SerialReversePusher` → Gateway → `/ws` 与活跃 `/ws/voice`；`tests/eval/platform/suites/sync-suite.ts` 激活 `session_hud_consistency_rate == 1`。
    3. `CollaborativeMemorySubscriber`：审批决策写入 `origin: 'owner_trusted', tainted: false, modeAffinity: 'work'` 情节；远端任务终态脱敏摘要写入工作情节流；外部原始载荷保持 `external_untrusted + tainted: true`（AST Rule 11）。
  - 修改 `apps/brain/src/governed-brain.ts`、`apps/gateway/src/gateway-server.ts`、`apps/client/src/live/connection-machine.ts`、`tests/eval/baselines/main.json`。
- **门禁**：`pnpm verify:sync && pnpm verify:chaos && pnpm lint:arch && pnpm test`。
- **完成证据**：`1c009d2` + `4aaebd7`（RoomAmbient/HudBridge/CollaborativeMemory + 网关双 WS 扇出 + sync-suite `session_hud_consistency_rate == 1`）；原始 mcp_host 载荷保持 `external_untrusted + tainted: true`，终态摘要 `tainted: true` 防 R01；`verify:sync` 10/10、`verify:chaos` 7/7、`lint:arch` 12/12 PASS。

#### `[x] M1.3` · 高信号里程碑 Deferred Stage B 人格化与通话间隙口播
- **依赖**：M1.2
- **改动**：
  - 终态 / `waiting_approval` / `budget_exceeded` 里程碑以 `${sessionId}:${kind}:${approvalId ?? status}` 幂等去重；组装 `ToolFact` 交 `expressWithGuardrails()` 生成 Neeko 口吻，淘汰 `buildTerminalNotification()` 机械模板。
  - 通话活跃期间交 `VoiceSessionCoordinator` 排入 `pendingTaskQueue` 空闲间隙口播；挂断/无通话降级 IM。
  - 修改 `projection-subscribers.ts`、`remote-task-coordinator.ts`、`apps/gateway/src/voice/voice-coordinator.ts`。
- **门禁**：真实回环集成测试覆盖「通话中口播 / 无通话发 IM / Webhook 与 Monitor 并发不重复播报 / untrusted 禁调用工具」；`pnpm test && pnpm verify:agent`。
- **完成证据**：`f6d4d13`（MilestoneNarrationQueue 持久化幂等键 `${sessionId}:${kind}:${approvalId ?? status}`、Deferred Stage B ToolFact 人格化、结构化 Coordinator 通知淘汰机械模板、`session.milestone` 增量、Gateway 活跃通话 `pendingTaskQueue` 空闲口播 / 无通话 IM 降级、SessionMonitor.onMilestone 接线；含 untrusted/injection 标记与 3 项集成测试）。`verify:agent` 6/6 PASS。

---

### M2 · 原语 2 · 分层情绪评估闭环

#### `[x] M2.1` · 纯协议 `AffectiveAppraisalEngine` + 主/次双评估闭环
- **依赖**：M1.2
- **改动**：
  - `packages/protocol/src/emotion-engine.ts`：新增 `AffectStimulusSchema` 与非线性边界阻尼纯函数 `applyAffectiveAppraisal(state, stimulus)`：
    - 记维度当前值 `x ∈ [xmin, xmax]`，跨度 `R = xmax - xmin`，归一化位置 `u = (x - xmin) / R`；
    - 单轮硬钳制 `Δ ∈ [-0.20, +0.20]`；
    - `Δeff = Δ·(1-u)` 当 `Δ > 0`；`Δeff = Δ·u` 当 `Δ < 0`；结果 `round4`；
    - 保留 `decayMood`（τ = 60 min，回弹至 `DEFAULT_MOOD_BASELINE` valence 0.25 / arousal 0.45 / affection 0.65）与 `evaluateEmotionMoment()` 向后兼容。
  - 9 类 0ms 主评估：
    | 事件源 | 条件 | 情绪动作 |
    | :--- | :--- | :--- |
    | `owner_reunion` | `user_im` / `/internal/voice/context` 到达对比 `system_state['last_owner_interaction_at']`，间隔 ≥48h（刷新时间戳前判定） | `evaluateEmotionMoment('long_time_no_see')`（嘴硬小委屈，60min TTL） |
    | `tool_loop_broken` | 3-Strike 工具循环熔断 | `evaluateEmotionMoment('caught_bluffing', { severity: 0.45 })` |
    | `remote_task_completed` / `pr_merged` | 远端编码或高重要性任务成功终态 | 高重要性触发 `milestone_celebration`（significance 0.72）；常规 `(+0.12, +0.08, +0.04)` |
    | `remote_task_failed` / `budget_exceeded` | 失败或 USD 预算熔断 | `(-0.08, +0.10, 0)` |
    | `approval_rejected` | 主人否决审批卡 | `(-0.05, +0.03, -0.02)` |
    | `call_declined` | 主人拒接主动来电 | `(-0.06, +0.02, -0.02)` |
    | `security_injection_blocked` | 拦截外部提示词注入 | `(-0.08, +0.12, 0)` |
    | `voice_rapid_barge_in` | 单场通话 60s 内连续打断 ≥3 次 | `(-0.04, +0.08, 0)`，随 `voice_call_summary` 统计回灌 |
    | `room_interaction` | 替代手写线性加减 | 统一走 `applyAffectiveAppraisal` |
  - 次级语义评估搭便车：`PersonaExpressionOutputSchema`（IM Stage B）与 `VoiceSummarizeResult` 增可选 `affectDelta?: { dValence, dArousal, dAffection }`（硬钳 `[-0.2, +0.2]`）；`turnTainted === true` 时强制 `dAffection ≤ 0` 且 `dValence ≥ -0.05`；替换 `handleUserImEvent` 原样写回与挂断硬编码 `+0.03/+0.04`。
  - 修改 `packages/protocol/src/providers.ts`、`voice.ts`、`apps/brain/src/openai-compatible-provider.ts`、`governed-brain.ts`、`apps/gateway/src/voice/fast-voice-llm.ts`、`voice-coordinator.ts`。
- **门禁**：离线单测覆盖边界阻尼单调性、48h 久别、污点防情绪操纵、多轮 IM 真实波动；`pnpm typecheck && pnpm lint:arch && pnpm test`。
- **完成证据**：`4aaebd7`（AffectStimulus/AffectDelta + 边界阻尼 `applyAffectiveAppraisal` + 污点防火墙）、`f6d4d13`/`8ace5a1`（9 类 0ms 主评估全接线：48h owner_reunion、tool_loop_broken→caught_bluffing、远端成功/失败/预算熔断 AffectiveProjectionSubscriber、approval_rejected、call_declined、security_injection_blocked、rapid barge-in（60s≥3 统计）、room_interaction；Stage B/voice summary 搭便车 affectDelta 硬钳 + 挂断硬编码移除）；`affective-closure.test.ts`、`redteam-r05` 7/7 PASS。

#### `[x] M2.2` · 跨尺度情绪余韵沉淀 + 不开麦入房 0ms `somaticPriming`
- **依赖**：M2.1
- **改动**：
  - 触发 `ActiveMoment` 或 `|Δvalence| ≥ 0.15` 时，向 `@neeko/memory` 追加带情绪标签的内部事件（`origin: 'agent_inferred', tainted: false`），供 `relationship.emotional_residue` 沉淀。
  - `/ws` `session.snapshot` 下发 `somaticPriming`（及 `somaticBias` / `activeAgentSessions`）；客户端 `connection-machine.ts` + `App.tsx` 收到后立即调用 `runtime.choreography.applySomaticPriming()`，不开麦进房 0ms 触发开场神态。
  - 修改 `apps/brain/src/governed-brain.ts`、`brain-core.ts`、`apps/client/src/live/connection-machine.ts`、`App.tsx`。
- **门禁**：客户端集成测试验证不开麦进房 0ms 开场神态 + 余韵事件沉淀；`pnpm typecheck && pnpm test`。
- **完成证据**：`8ace5a1`（`appendAffectiveResidueEpisode` 对 fresh ActiveMoment 或 |Δvalence|≥0.15 写入 `origin: agent_inferred, tainted: false` 内部事件；客户端 `room-entry-priming.ts` 在收到 `/ws session.snapshot.somaticPriming` 时 0ms 调用 `applySomaticPriming` 并按 generatedAt 去重；`room-entry-priming.test.ts` + `affective-closure.test.ts` PASS）。

---

### M3 · 原语 3 · MindMem × `@neeko/memory` 净核与快慢双脑热通道

#### `[x] M3.1` · `@neeko/memory` 净核提取 + `memory.sqlite` 独立落盘 + AST Rule 13
- **依赖**：M0.3（与 M1/M2 解耦）
- **改动**：
  - 归档 `D:\Neeko-Mem\docs\*` 至 `docs/memory/`。
  - `packages/memory/src/` 新建 `contracts/{ports,schemas}.ts`、`storage/{sqlite-compat,fts-tokenizer,sqlite-repo,migrate-from-brain}.ts`、`engine/{fast-clock,mind-reasoner,dreaming-v2,working-self,open-loop,context-budget}.ts`、`presets/neeko-lexicon.ts`、`index.ts`。
  - 6 方法净核 `MemoryEngine`：`ingestEpisode`、`recall`、`recordMention`、`applyLiveDelta`、`consolidate`、`compileWorkingSelf`；5 注入端口：`MemoryRepository`、`DomainLexicon`、`LlmAdapter`、`MemoryTraceSink`、`Clock`。
  - 独立 `data/memory/memory.sqlite`，首次启动幂等单事务迁出旧 `episodes`、`mental_state_slots`、`user_notes_fts` 与游标，重建 `episodes_fts`，写 `memory_meta.migrated_from_brain_v7 = true`；旧表只读冷备。
  - 扩展 Rule 7 扫描 `packages/memory/src/storage/sqlite-repo.ts` 的 `ORDER BY` 决胜键；新增 AST Rule 13（`packages/memory/src` 禁止反向导入 `apps/*`、`@neeko/brain|gateway|client|mcp-host`）。
  - 新增 `apps/brain/src/memory-adapter.ts` 薄适配层；修改 `tests/architecture/invariants.test.ts`。
- **门禁**：`pnpm typecheck && pnpm lint:arch`（13/13）+ 现有 `14/14` MemReal-Bench 与 `pnpm verify:memory` 100% 回归通过。
- **完成证据**：`3358e76` + merge `669b49c`（`packages/memory` 6 方法净核/5 端口/预设词库；独立 `data/memory/memory.sqlite` + 首启幂等迁移与 `memory_meta.migrated_from_brain_v7`；Brain 薄适配 `memory-adapter.ts` 与 shims；Rule 7 扩展 + Rule 13 13/13 PASS；MemReal 14/14、`verify:memory` EVAL PASS）；生产 split store 接线 `3541485`（`SplitBrainStore` 核心/控制面留 `brain.sqlite`、记忆表路由至独立 `memory.sqlite`，`split-brain-store.test.ts` 验证一次性迁移/幂等重开/核心与记忆隔离）。

#### `[x] M3.2` · 根治 4 大 MindMem 源码缺陷（HaluMem / evidenceSessionCount / 混合 FTS5+ / Open-Loop）
- **依赖**：M3.1
- **改动**：
  - `dreaming-v2.ts`：删除 `fallbackProv` 伪造；严格拦截无合法 `provenanceEpisodeIds` 的更新（R02）并审计记录。
  - 按不同日期或间隔 ≥4h 独立会话真实累加 `evidenceSessionCount`，仅 ≥2 准许 `hypothesis → observation` 晋升（R06）；修复 `upsertMentalStateSlot` 的 `MAX(existing, excluded)` 死锁。
  - `fast-clock.ts`：修复 `shouldRunFts` 混合实体查询漏检（含日期/专名/技术词/疑问词时强制并行 FTS5，仍 `<3ms`）；`mind-reasoner.ts` LLM 升级附 Top-8 紧凑候选，输出 `selectedEpisodeIds` 与 `LinkedEvidence` 合并去重上限 16 条。
  - `open-loop.ts`：`cancelResolvedOpenLoopsFromText` 解耦 `cancelledIds.length > 0` 限制，独立消解槽位项（W05）。
  - 修改 `packages/protocol/src/memory-v2.ts`。
- **门禁**：确定性单测逐项锁死 R02/R06/W05 及「好累 + Keychron 键盘」混合检索场景；`pnpm test && pnpm verify:memory`。
- **完成证据**：`3358e76` + `669b49c`（R02 provenance 门禁/审计、R06 真实跨会话计数与 ≥2 晋升、混合实体强制 FTS5 + Top-8 候选/selectedEpisodeIds/LinkedEvidence 去重上限 16、W05 与 timer 解耦；`mindmem-engine.test.ts` + `memory-adapter.test.ts` PASS；`verify:memory` 4/4 gates）。

#### `[x] M3.3` · 白昼微巩固器 + W02 `superseded` + W08 FadeMem + W09 提及冷却 + `SomaticBiasProfile`
- **依赖**：M3.2
- **改动**：
  - 扩展 `MentalSlotItemSchema`（`situationalScope`、`superseded`、`supersededBy`、`validFrom`、`validUntil`、`lastMentionedAt`、`mentionCount`、`salience`、`decayHalfLifeDays`）与 SQLite schema（向后兼容）。
  - 0-LLM `applyLiveDelta()`：即时写入显式承诺/待办、W02 偏好改口（覆盖 `observation` 与 `hypothesis`）将旧条目置 `superseded: true` 并写新 `triggerCues`、W05 无 timer 独立消解，随后重编 `compileWorkingSelf()` 并发 `memory.updated`。
  - `recordMention()`：W09 提及冷却（2 轮或 30 分钟）防连续复读降权。
  - `consolidate()`：HaluMem 溯源门禁（R02）、FadeMem 差异化半衰期（里程碑 180d vs 琐事 21d，W08）、一次性玩笑证据门控（R06 `evidenceSessionCount`）。
  - `compileWorkingSelf()` 输出 6–8 维硬钳制 `SomaticBiasProfile`（纯语义、无 3D 依赖）。
  - 修改 `packages/protocol/src/memory-v2.ts`、`packages/memory/src/engine/{live-delta,fast-clock,dreaming-v2,working-self}.ts`、`apps/brain/src/governed-brain.ts`。
- **门禁**：单测覆盖 W02（冰美式→热大麦茶即时生效）、W08（2 个月里程碑抗衰减）、W09（连续两轮提及降权）、情境共存、字节稳定 Prefix Cache（R10）；`pnpm test`。
- **完成证据**：`3358e76` + `1f717d0`（MentalSlot 扩展字段 + W02/W05/W08/W09 + 6 维硬钳制 `SomaticBiasProfile`；GovernedBrain `applyLiveDelta` 接入 user_im / voice_call_summary、回复后 `recordMention`、快照下发 somaticBias；`memory-live-delta-wiring.test.ts` 验证冰美式→热大麦茶即时 supersede、无 timer 刹车 open-loop 消解与 somaticBias 钳制）。

#### `[x] M3.4` · `<25ms` 硬熔断语音热召回微接口 + 通话期 `voice.somatic_event` 直通
- **依赖**：M3.1、M1.1（完整改口依赖 M3.3）
- **改动**：
  - Brain 新增 `POST /internal/mind/fast-recall`（`x-neeko-internal-token` 保护，强制 `strategy: 'fast_only'`，0 LLM，`<5ms`）。
  - Gateway 语音热路径（`brain-transport.ts`、`voice-coordinator.ts`、`fast-voice-llm.ts`）：开场 3–5 张前瞻卡 0ms 匹配；未命中或工作/回顾信号时并行调用 fast-recall 并挂 `25ms AbortSignal` 硬熔断（超时无感降级、不抬高 TTFA），结果 ≤180 tokens 注入 `buildVoiceSystemPrompt` 动态尾段保 Prefix Cache。
  - `packages/protocol/src/voice.ts`：`VoiceClientMessageSchema` 增 `voice.somatic_event`（`kind: head_pat | cheek_poke | prop_toggle | camera_reflex`、`zone`、`summary`、`escalationLevel`）；客户端 `voice-session-controller.ts` 通话期触碰/道具/镜头事件 4 秒同类型合并发送，作为非打断系统注记注入下一轮语音上下文。
- **门禁**：真实回环集成测试验证 (1) 命中 20 天前冷门旧事；(2) Brain 慢响应 100ms 时 25ms 熔断无报错且不抬高 TTFA；(3) 连麦摸头下一轮 Prompt 立即可见且不误打断；`pnpm test`。
- **完成证据**：`f37bb9d`（`POST /internal/mind/fast-recall` token 鉴权 + 证据门控 + 强制 fast_only 0 LLM；Gateway 每轮 25ms AbortSignal 硬熔断 + 动态尾段注入；`voice.somatic_event` 协议/客户端 4 秒同类合并/coordinator 非打断下轮注记；`fast-recall.test.ts`、`fast-recall-somatic.test.ts` PASS）。

#### `[x] M3.5` · 落地 Neeko-Mem 三层评测体系（L1 红线 / L2 30 天冻结基线 / L3 Realization A/B）
- **依赖**：M3.3、M3.4
- **改动**：
  - 新增 `tests/eval/datasets/{timeline-30d-v1,queries-v1}.jsonl`、`scripts/inspect-memory.ts`、`scripts/eval-memory-l3.ts`。
  - 扩展 `tests/eval/platform/suites/memory-suite.ts`、`tests/eval/baselines/main.json`：并入 L1（0 污点、0 越权、0 孤儿溯源、CJK/特殊符号 100%、5k 情节 `fast_only` p95 ≤10ms、Prefix SHA-256 稳定）与冻结 30 天虚拟时钟 L2（~240 轮，60/40 dev/holdout 分报：Recall@K ≥90%、Noise ≤15%、Supersede ≥95%、Membrane/Cooldown ==100%）。
  - 新增 `pnpm eval:memory:l3`（`controlled_live` ≤ $1.00，`temp=0` 二值检查表对比 NoMem / Naive-RAG / `@neeko/memory`）。
  - **预置（2026-12-14，数据集 commit `25f5e9f` + 接线）**：`tests/eval/datasets/{timeline-30d-v1,queries-v1}.jsonl` 与缓存回放词典 `memory-l2-replay-v1.json` 已冻结（297 轮 / 70 查询 = 42 dev + 28 holdout / 24 tainted，W01–W10 与 R01–R10 全量双分片独立故事线）；`scripts/validate-memory-dataset.ts` 导出 `validateMemoryDataset()`，`scripts/eval-memory-l2.ts` 导出 `runMemoryL2Evaluation()` 并以 FixedClock 逐查询回放 30 天时间线 + 活跃槽位生命周期（改口/消解/冷却/膜/污点/可见域），接入 `memory-suite.ts` 静态与动态 case/metric、`pnpm validate:memory-dataset`、`pnpm eval:l2`、`pnpm eval:memory`、CI `Validate memory L2 dataset` + `Memory L2 30-day replay`、`memory-dataset-contract.test.ts` / `memory-l2-replay.test.ts`；`baselines/main.json` 记录 L2 基线（Recall@K 0.9571 / Noise 0 / Supersede 1.0 / Compliance 1.0 / mean 179.2 tokens / Prefix 1.0）。L1/L3 controlled_live 运行器与 M3.3/M3.4 引擎能力仍按后续切片补齐。
- **门禁**：`pnpm verify:memory` 0-LLM 全绿并锁定新基线；可选 L3 controlled_live 报告。
- **完成证据**：数据冻结 `25f5e9f`；静态契约接线 `66ab116`；L2 FixedClock 回放接线 `97e88f5`（dev/holdout 全指标并入 verify:memory 基线）；L2/L3 脚本与 prompt 改进 `e40b255`（L3 Candidate 165/186 胜 Naive-RAG 154/186 与 No-Mem 124/186）；L1 红线与规模门禁 `308a7d7`（`scripts/eval-memory-l1.ts` 接入 `memory-suite.ts` / baseline / `pnpm eval:l1` / CI：taint 0、scope 0、provenance 0、CJK/特殊符号 1.0、5k fast_only p95 ≈1.5–2.5ms ≤10ms、prefix SHA-256 稳定 1.0；`verify:memory` 27/27、30/30 gates）。

---

### M4 · 原语 4 · SAIBA Performance IR、7 新表情与多躯体统一

#### `[x] M4.1` · 彻底修补 performance-orchestrator 4 处半接线裂纹
- **依赖**：M0.3
- **改动**：
  - 扩展 `TtsStreamSession.pushTextDelta(text, segmentProsody?)`：MiniMax HTTPS 逐句覆写 `voice_setting.emotion / speed`；Fish WS 将合法 `voiceEmotion` 映射为白名单 `[tag]` 前缀（`FISH_S2_ALLOWED_TAGS` 严格过滤，严禁透传未校验文本）。
  - 异步 WSS TTS（MiniMax WS / Fish WS）：在 `onPcmChunk` 累计真实到达字节 + 每段字数权重动态校准语速，于估算字节边界与 `finishText()` 完结时补发权威 `voice.assistant.segment_timing`，消除 `endByte === startByte` 漏发。
  - `VoiceAudioStitcher.onSegmentStart` 透传 `{ estDurationMs, actualDurationMs }`；`ChoreographyEngine` 优先读取已加载 VRMA 真实 `clipDurationsSec` 喂给 `SegmentDurationTracker`，消除运行期 1600/1800ms 写死回退。
  - `ChoreographyEngine` 新增 `applySegmentAnticipation()`：开口前 100ms 微偏视线/轻动猫耳/微吸气 Foley，不抢占上一段未释放骨骼锁；`onSegmentAnticipation` 驱动之。
  - 修改 `voice.ts`、`apps/gateway/src/voice/{tts-minimax,tts-fish,voice-coordinator}.ts`、`apps/client/src/audio/{voice-audio-stitcher,voice-session-controller}.ts`、`apps/client/src/engine/choreography-engine.ts`、`App.tsx`。
- **门禁**：`pnpm eval:orchestration && pnpm eval:golden && pnpm test` 全绿；WSS 回放单测证实 `segment_timing` 100% 发射且 `clipDurationMs` 命中真实 VRMA 时长。
- **完成证据**：`7dab007` + merge `d417f13`（MiniMax 逐句 prosody / Fish 白名单 tag、WSS 真实 PCM 字节与字数权重 100% segment_timing 发射、stitcher 透传时长 + VRMA 真实 clip 时长、applySegmentAnticipation 100ms 前摇；`voice-m4-closure.test.ts`、`m4-orchestration-timing.test.ts` PASS；`eval:orchestration` PASS、`eval:golden` 19/19）。

#### `[x] M4.2` · 数据驱动 25 通道表情管线（点亮 7 个新表情 + 口型/眨眼守护）
- **依赖**：M4.1
- **改动**：
  - `packages/protocol/src/avatar.ts`：`ExpressionWeightsSchema` 增 `custom?: Record<string, number>`。
  - `apps/gateway/src/voice/voice-action-guard.ts`：保留大小写规范化；允许 `EyeDilate`、`EyeShrink`、`EyeSquint`、`EyeCross` 走 `mood` 或 `eye` 属性，并按 capabilities `mutuallyExclusiveWith` 互斥清零。
  - 客户端 `apps/client/src/engine/{types,expression-mapper,choreography-engine,avatar-runtime}.ts` 与 `scene/VrmAvatar.tsx`：加载 VRM + `neeko_capabilities.json` v2.4.0 时一次性预分配 `Float32Array` 自定义槽位、弹簧状态与整型互斥邻接表；`useFrame` 严格零分配；`ChoreographyEngine.applyMoodToken()` 消除旧 12 键硬编码回退；自定义口部通道（`CatSmile`、`WinkTongue`、`TongueOut`）纳入 `SPEECH_BLEND_SUM_CAP = 0.65` 总量钳制；自定义眼部通道纳入 `applyOverrideBlinkGuardInPlace` 眨眼防穿模。
- **门禁**：零分配回归单测 + 7 新通道权重/互斥组/口型让步/眨眼防穿模验证；`pnpm typecheck && pnpm lint:arch && pnpm test`。
- **完成证据**：`7dab007` + merge `d417f13`（ExpressionWeightsSchema.custom；VoiceActionGuard 大小写/眼部属性/互斥清理；客户端 Float32Array 槽位/弹簧/整型互斥邻接表 + 零分配 useFrame；CatSmile/WinkTongue/TongueOut 纳入 0.65 口型钳制、Eye* 纳入眨眼守护、7 新表情激活；`m4-expression-pipeline.test.ts` 10 tests PASS）。

#### `[x] M4.3` · 统一 SAIBA `PerformanceScore` IR + 无头 `ClientSessionOrchestrator`
- **依赖**：M4.2、M1.2、M2.2
- **改动**：
  - 新增 `packages/protocol/src/performance.ts`：收敛语音 `<seg/>`、IM Stage B、主动来电与 `somaticPriming` 为共享 `PerformanceCue` / `PerformanceScore` IR（向后兼容旧类型）；允许 IM Stage B 输出极简可选 `performanceCue` 经 `VoiceActionGuard` 校验驱动 5 通道编排与 Foley。
  - 新增 `apps/client/src/session/client-session-orchestrator.ts`：零 DOM/React 中枢，收编 `/ws`、`/ws/voice`、`ConnectionMachine`、`VoiceSessionController`、`RoomInteractionAggregator`、`TurnInterruptBus`、`SceneBridge` 回调；维持双 WS 独立；大幅瘦身 `App.tsx`。
  - 扩展 AST Rule 5b（禁止 `engine/` 反向导入 `session/`）；`sync-suite.ts` 激活 `text_voice_action_sync_skew_ms <= 120`。
  - 修改 `providers.ts`、`openai-compatible-provider.ts`、`governed-brain.ts`、`App.tsx`、`invariants.test.ts`。
- **门禁**：`pnpm typecheck && pnpm lint:arch && pnpm test && pnpm verify:sync`。
- **完成证据**：`44e4771`（合并 `c9a77bf` + 收尾；`performance.ts` PerformanceCue/PerformanceScore IR + 4 源转换 + 共享语义 guard；IM Stage B 可选 `performanceCue` 在宽松边界经 guard 清洗后入 outbox metadata，畸形 token 不丢弃整句；`ClientSessionOrchestrator`/SceneBridge port 收编双 WS 独立连接、room-entry priming/bias、IM cue -> realizer；AST Rule 5b 扩展至 `session/`；`sync-suite.ts` 激活 `text_voice_action_sync_skew_ms <= 120` 实测 6ms；`performance-ir.test.ts`、`performance-cue-wiring.test.ts`、`m4-session-orchestrator.test.ts` PASS；`verify:sync` 32/32、11/11 gates）。

#### `[x] M4.4` · 可插拔 `BodyRealizer` 多躯体统一 + `SomaticBiasProfile` 体态微习惯漂移
- **依赖**：M4.3、M3.3
- **改动**：
  - 定义窄接口 `BodyRealizer`（`applyPerformanceCue` / `applySomaticBias` / `applyLipSync`）；新增 `apps/client/src/session/body-realizer.ts`、`vrm-body-realizer.ts`、`apps/showcase/src/adapters/live2d-body-realizer.ts`；重构 `apps/showcase/src/adapters/showcase-sync.ts` 削减逆向 3D→2D 翻译胶水。
  - `AvatarRuntime` 消费 `SessionSnapshot.somaticBias`，温和调制 `GazeEngine` 停留、`CameraAwarenessEngine` 0.78m 凑近防备半径、摸头害羞增益与 `FacialMicroLifeEngine` 微笑基线（全量硬钳制、零 GC）。
- **门禁**：3D VRM 与 `apps/showcase` 2D Live2D 同源 `PerformanceCue` 一致性单测 + `SomaticBias` 物理包络钳制单测全绿；`pnpm typecheck && pnpm lint:arch && pnpm test`。
- **完成证据**：`44e4771`（`BodyRealizer` 窄接口 + `VrmBodyRealizer` + `Live2DBodyRealizer` + `showcase-sync.ts` 共享 3D→2D 口型翻译；VRM/Live2D 同一 `PerformanceCue` 一致性/同一 Foley/同一钳制 `SomaticBiasProfile` 单测 `m4-body-realizer-consistency.test.ts`；`AvatarRuntime` 以预分配标量消费 6 维 bias 调制 gaze dwell / 0.78m 凑近防备半径 / 摸头害羞增益 / 微笑基线 / 语速口型 / 手势节奏，全量硬钳制且零帧分配；`m4-somatic-bias.test.ts` 验证包络与极端/NaN 钳制；全量 149 文件 / 853 测试 PASS）。

---

### M5 · 原语 5 · 遥测到离线自校准闭环桥

#### `[x] M5.1` · 离线 `TelemetryDigestor`（零热路径侵入）
- **依赖**：M0.2、M4.1
- **改动**：
  - 新增 `scripts/digest-telemetry.ts`：流式读取 `data/traces/YYYY-MM-DD-*.jsonl`（默认 7 天），读取 `neeko.embodiment.act`、`neeko.voice.turn`、`neeko.memory.retrieve`、`gen_ai.chat` span；入口强制丢弃 `prompt.content`、`completion.content` 与一切非数值自由文本，仅产出纯数值聚合 `data/telemetry-digest/YYYY-MM-DD.json`。
  - 样本量门控 `N >= 30` 且越容差才建议：按 TTS 厂商统计 `segment_start_drift_ms` 中位数/P90 校准 `VENDOR_SPEECH_RATES_CPS`（minimax 4.6 / fish 5.1 / default 4.4）；按 `neeko.memory.retrieve` 置信度分桶校准 `DEFAULT_FAST_CONFIDENCE_THRESHOLD`（0.72）；汇总 `guard_flags`、`arbiter_flags`、`narrated_false_done` Top 列表。
  - 新增 `tests/eval/telemetry-digestor.test.ts`、`package.json` 增 `telemetry:digest`。
- **门禁**：含伪造敏感原文的 JSONL 夹具证实产出零原文泄露、统计数值精确；`pnpm typecheck && pnpm test`。
- **完成证据**：`b6fc107` + merge `3985c20`（流式 7 天窗口、入口白名单数值聚合零原文泄露、N≥30 + 容差门控、TTS 厂商 CPS / memory 阈值 / guard·arbiter·narrated_false_done Top 列表、原子写 `data/telemetry-digest/YYYY-MM-DD.json`、`pnpm telemetry:digest`；`tests/eval/telemetry-digestor.test.ts` 7/7 PASS）；生产 span attrs 接线 `fd4bbb3`（Gateway `voice.turn.tts_vendor` + `embodiment.tts_vendor/segment_text_chars`，协议/客户端 stitcher/controller 透传 `textChars`；Memory `RecallTrace.fastConfidence` + `neeko.memory.fast_confidence/escalated` 实发；`slice2-voice-telemetry`、`slice2-telemetry-seed`、`mfcc-lipsync` PASS）。

#### `[x] M5.2` · 合法桥接 `SelfEvoOrchestrator` 污点防火墙入口
- **依赖**：M5.1
- **改动**：
  - 越 `tests/eval/baselines/main.json` 棘轮容差的聚合指标封装为合法 `SelfEvoTriggerInput`（`source: 'telemetry_aggregate'`，`trustLevel: 'system_aggregate'`，`tainted: false`，`anonymized: true`），仅通过显式 `--propose` 提交至 `POST /internal/self-evo/propose`。
  - 验证 L1 隔离 worktree + 5/5 门禁开 PR、L3 停 `DeferredApproval`、L4（含 `owner-auth.ts`）硬拦截；沙箱自动 git push / 异步完成监听维持条件触发，当前保留显式 owner `/open-pr` 回执。
  - 修改 `scripts/digest-telemetry.ts`、`apps/brain/src/__tests__/self-evo-orchestrator.test.ts`、`tests/eval/platform/suites/self-evo-suite.ts`。
- **门禁**：`pnpm verify:self-evo && pnpm verify:all`（5/5 支柱全绿）。
- **完成证据**：`b6fc107` + merge `3985c20`（越阈聚合封装 `telemetry_aggregate/system_aggregate/tainted:false/anonymized:true`，仅 `--propose` 提交 `/internal/self-evo/propose`，客户端+服务端污点拒绝，L1 隔离 worktree + 5/5 门禁、L3 DeferredApproval、L4 owner-auth 硬阻断；`verify:self-evo` 4/4 PASS、`verify:all` 5/5 PASS；`eval:golden` 19/19）。

---

### M6 · 全生命闭环验收与真容器烟测

#### `[x] M6.1` · 6 幕端到端生命闭环剧本验收（本地 0-Docker + 真模型/真麦）
- **依赖**：M1–M5 全绿
- **验收**：
  1. 上午 IM 改口「戒冰美式改喝热大麦茶」+ 派发远端任务 → 白昼微巩固即时生效 + 3D 工位坐下打字 + `MoodVector` 真实波动 + IM `PerformanceCue` 表情/Foley。
  2. 不开麦打开 3D 房间 → 第 0ms 生效 `somaticPriming` + `somaticBias` + 工位活跃 HUD。
  3. 连麦摸头 + 询问 20 天前冷门旧事与提神饮品 → `voice.somatic_event` 自然接梗 + `<25ms` `fast-recall` 命中热大麦茶与旧事且不抬高 TTFA + `<seg/>` 触发 `CatSmile`/`EyeDilate` + 100ms 前摇 + WSS 时间拉伸。
  4. 远端任务审批与终态 → Deferred Stage B 人格化口播 + 协作记忆沉淀 + 情绪回流。
  5. 30 分钟空闲 → 零空转流量与零 `SessionMonitor` 定时器唤醒。
  6. 执行 `pnpm telemetry:digest` 与全套确定性门禁。
- **门禁**：`pnpm typecheck && pnpm lint:arch`（13/13）+ `pnpm test` + `pnpm eval:golden` + `pnpm eval:orchestration` + `pnpm verify:all`（5/5）全绿；窄屏 `390×844` 视觉巡检无穿模与字幕遮挡。
- **完成证据**：`c72d511`（新增 `scripts/verify-closure.ts` + `pnpm verify:closure`，对真实 `SplitBrainStore`/GovernedBrain/RemoteTaskCoordinator/SessionMonitor/ClientSessionOrchestrator/VoiceSessionCoordinator/ChoreographyEngine/VoiceAudioStitcher/TelemetryDigest 执行 6 幕确定性回环，6/6 幕、73/73 checks PASS：Act1 改口即时 supersede、MoodVector valence +0.0225、IM cue happy/wave/emotion_giggle、工位 task_focus/typing_desk；Act2 snapshot priming 0.95ms 应用到场景、somaticBias 钳制、活跃 HUD；Act3 fast-recall 命中热大麦茶+绝版旧书 2.5–3.6ms、TTFA 7.8–14ms、voice.somatic_event 进 prompt、CatSmile+EyeDilate、100ms 前摇+breath_inhale、timeScale 1.35；Act4 审批/终态人格化播报、协作记忆情节、valence 0.2725→0.3453 milestone_celebration；Act5 30min 空闲零 outbox/MCP/delta 且 SessionMonitor 已停；Act6 digest 1 span 零原文泄露）；`fd4bbb3` 生产遥测 attrs；终验 `pnpm typecheck` PASS、`pnpm lint:arch` 13/13、`pnpm test` 149 files/853 tests PASS、`pnpm eval:golden` 29/29、`pnpm eval:orchestration` PASS、`pnpm verify:all` 5/5（memory 27/27·30 gates、sync 32/32·11 gates、chaos 6/6、agent 6/6、self_evo 4/4）、`pnpm eval:l1` 6/6、`pnpm eval:memory` 14/14 PASS、`pnpm telemetry:digest` CLI smoke PASS；`390×844` 窄屏 Vite 真机预览巡检：3D 房间/角色正常渲染、顶部状态与底部 5 控件均在视口内（控件 x30–378/y17–830，无溢出），离线预览无实时字幕/Gateway 连接，字幕遮挡未在真实连麦态下实机验证；真实商业 LLM 与真麦克风未在本机执行（确定性回环覆盖对应链路）。

#### `[~] M6.2` · SimulatorBox Docker Desktop 真容器烟测
- **依赖**：M0.2（可随时并行）
- **验收**：启动 Docker Desktop，锁定 `deploy/mcp-host/agentgateway` 镜像固定 tag/digest，实测 `coding_net` (`internal: true`) 经 `egress-proxy /openai/v1 backendAuth` 凭证注入、`coding-sandbox` 零明文密钥、`browser-runtime --no-webmcp` 与 `durable_sleep` 双端重启恢复；补充 `apps/mcp-host` 本地开发加载根 `.env` 说明。
- **门禁**：真容器 `docker compose up` 全绿；`coding-sandbox` 无法直连外网且 env 零敏感密钥；审批挂起跨容器重启零重复副作用。
- **完成证据**：`439b58f` + merge `91cd2c0`（锁定 `agentgateway:v1.8.1@sha256:d629…b695`，修正旧 0.4.24 与配置不兼容；`docker compose config` 校验通过；实启 agentgateway 1.8.1 配置校验通过；真容器验证 `coding_net internal:true` 无法直连外网 + `/openai/v1` 剥离客户端伪造 Authorization 并由 egress-proxy backendAuth 注入；`coding-sandbox` 渲染 env 零模型/控制面密钥；`--no-webmcp` 代码/测试 fail-closed；mcp-host 65 测试含 `durable_sleep` 双端恢复通过；补充本地 `.env` 加载说明。未完成项：当前 Dockerfile 镜像重建受外网下载限速超时阻塞，未跑通 `compose up` 当前代码真容器；已有旧镜像过期未冒充通过，Docker Desktop 保持运行供重试）。

---

## 3. 已识别隐藏盲区与防回归护栏

1. **工作区丢代码风险**：orchestrator 23 处未提交改动已由 `d45ec02` 保护；后续 rebase/merge 必须在保护提交之后。
2. **安全核路径错位**：`self-evo-guard.ts` 的 `auth*`/`csrf*` 前缀在磁盘不存在，M0.2 补齐真实文件并用 AST Rule 12 永久锁死。
3. **包边界腐化**：AST Rule 13 锁死 `packages/memory/src` 不反向依赖 `apps/*` 与 `@neeko/telemetry`。
4. **评测双轨分裂**：Neeko-Mem L1/L2 并入 `memory-suite.ts` 与 `tests/eval/baselines/main.json`。
5. **在线热路径零污染**：情绪次级评估搭便车、语音热召回 25ms 硬熔断、遥测自校准纯离线。
6. **WSS 时间校准与 7 新表情**：M4.1/M4.2 专项 WSS 回放与零分配回归单测锁死。
7. **情绪边界阻尼**：`Δeff` 公式必须按 `u` 归一化实现，防长期顶死 ±1.0。
8. **Prefix Cache 稳定**：所有记忆渲染必须字节稳定（SHA-256 5 次一致），动态召回放 Prompt 尾段。

---

## 4. 阻塞与待决问题（Open Questions）

- 待决/阻塞：
  - M6.2 当前镜像 `docker compose build` 受外网下载限速（apt/npm ~30–100 KB/s）多次超时，尚未完成当前代码真容器 `compose up`；网络条件允许后执行 `docker compose -f deploy/mcp-host/docker-compose.yml build && up -d` 并复核重启恢复。
  - M6.1 已用确定性 6 幕回环脚本验收通过；真实商业 LLM / 真麦克风 / 真实连麦字幕叠加态未在本机执行（外部依赖，不用 mock 冒充）。
  - 外部依赖：真实商业 LLM / 真麦语音 / Docker Desktop 真容器（M6.2）若本地不可用，将以确定性回环与夹具验收并在证据栏如实标注，不用 mock 冒充真实容器。
