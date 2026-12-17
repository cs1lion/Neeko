# Neeko 完整运行闭环审计（END_TO_END_CLOSURE）

- **审计基线**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **审计标准**：按 `12.16temp/01_PROVE_THE_SYSTEM.md` §3，逐条追踪 6 大核心业务闭环的 8 个生命周期环节（输入校验 → 上下文读取 → 决策规划 → 执行/委派 → 结果与错误回传 → 状态持久化 → 用户反馈 → 中断/重试/恢复），明确标注代码位置、实测证据与未闭合边界。

---

## 闭环总览矩阵

| 闭环编号 | 核心业务场景 | 代码闭环完整度 | 确定性本地证据 | 真实生产环境状态 | 关键未闭合 / 已知断点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `LOOP-01` | IM 对话、记忆改口与多通道回复 | 完整 | `verify:closure` Act 1；`memory-flow-wiring.test.ts`；L2/L3 评测 | `INTEGRATION_VERIFIED`（真实 IM Webhook 未复测） | L2/L3 评测测 `SqliteBrainStore` 而非 `SplitBrainStore`；`brain` 与 `memory` 分词器已漂移 |
| `LOOP-02` | 全双工实时语音 + Fast Brain v2 + 3D/Live2D 同步 | 代码完整；托管 P1 未实麦校准 | `verify:closure` Act 3；`eval:golden` 29/29；`eval:orchestration`；Fast Brain v2 24/24 | `INTEGRATION_VERIFIED`（真实 ASR/TTS/iOS PWA `NOT_VERIFIED`） | `voice-live-stress` 场景 Rubric 仅 67.9%；托管决策 API 与 `vad.endpoint_hint` 零实麦校准 |
| `LOOP-03` | 静默进房、体感驱动与 3D↔2D 具身热切换 | 完整 | `verify:closure` Act 2；`apps/client` 46 单测（302 用例） | `UNIT_VERIFIED`（真机渲染 `NOT_VERIFIED`） | `CyberCreamLoft.tsx:483,493` 逐帧分配；G4 QA 留档 FAIL；`d93ae4d` UI 无自动测试；`vite.config.ts` 硬编码 Live2D 路径 |
| `LOOP-04` | 远程 MCP 任务委派、审批门控与终态播报 | **存在非原子崩溃缺口** | `tests/integration/remote-task-e2e.test.ts`；`verify:closure` Act 4；`verify:chaos` C1–C3 | 进程回环 `INTEGRATION_VERIFIED`；崩溃原子性 `CONTRADICTED`；容器 `NOT_VERIFIED` | **P1-2**（`need_approval` 三步写留孤儿任务）；**P1-3**（`submitTask` 双事务撕裂）；M6.2 真容器受外网阻塞 |
| `LOOP-05` | 夜间 Dreaming 记忆巩固与污点隔离 | 完整 | `eval:l1` 6/6；`memory-suite`；`redteam-r01` | `INTEGRATION_VERIFIED`（真实长周期 LLM 压缩质量 `NOT_VERIFIED`） | L2 仍有 3 条 `dreaming_compression` 单条漏召（`Q012`/`Q013`/`Q029`）；L3 `SMR-045` 压缩去噪失败（0/2） |
| `LOOP-06` | 遥测聚合 → 自进化提案 → 隔离安全核门禁 | 仅桩端口闭环 | `verify:closure` Act 6；`self-evo-suite` 4/4；`redteam-r03` | 护栏 `INTEGRATION_VERIFIED`；真实自进化增益 `NOT_VERIFIED` | 全部运行在 `HarnessPorts` 内存桩上，零真实 PR/指标闭环实证 |

---

## LOOP-01：IM 对话、记忆召回与偏好改口闭环

```text
Owner (Feishu/Telegram)
  │ 1. HTTP Webhook / WS 消息
  ▼
Gateway (ChannelHub + FeishuWebhookReceiver / FeishuChannelAdapter)
  │    - 验签 (AES-256-CBC + timingSafeEqual) + 10m event_id 去重 + 立即 200 ACK
  │ 2. POST /internal/inbox (NEEKO_INTERNAL_TOKEN, trustLevel="trusted")
  ▼
Brain (BrainCore.enqueueEvent -> flush() [Lease Guard TTL/3])
  │ 3. 读取 SplitBrainStore (brain.sqlite + memory.sqlite) + FileMemoryStore + loadLiveMoodState()
  │ 4. runImMindReasoner (FastClock / Hybrid Gate) -> Tool Brain (max 4 rounds, SSRF pinned)
  │ 5. Persona Brain (buildPersonaPromptMessages -> PersonaExpressionOutput)
  │ 6. 写入 FileMemoryStore + memory.sqlite (episodes/slots) + brain.sqlite (outbox + completeEvent)
  │ 7. SerialReversePusher -> Gateway /internal/brain-events -> ChannelHub 回复 + /ws Delta
  ▼
Owner 收到 IM 回复 & 3D 房间同步 PerformanceCue
```

- **8 环节核查**：
  1. **输入接收/规范化**：`apps/gateway/src/channels/feishu-webhook.ts` 验签、解密、去重；`apps/brain/src/brain-core.ts` 校验 `InboxEventSchema` 并按 `idempotencyKey` 幂等入库。
  2. **上下文与状态读取**：`apps/brain/src/governed-brain.ts` 读取 `SplitBrainStore`（`apps/brain/src/split-brain-store.ts`）与 `FileMemoryStore`，读时衰减 `MoodVector`。
  3. **决策与规划**：`apps/brain/src/mind-reasoner.ts` 运行 FastClock 或四态混合升级门控；规则层 0ms 跳过纯寒暄，非寒暄走工具脑/表达脑。
  4. **工具执行**：`apps/brain/src/actions.ts` 与 `ssrf-guard.ts` 执行受控只读工具；外部写动作转 `DeferredApproval` 冻结参数快照。
  5. **结果与错误回传**：工具输出标记 `untrusted: true`（AST Rule 11），3-strike 循环熔断器触发 `caught_bluffing`。
  6. **状态持久化**：先写 `FileMemoryStore` / `memory.sqlite`，再在 `brain.sqlite` 做租约围栏提交；**隐患**：三介质无分布式事务，崩溃重放全路径幂等未获形式化证明。
  7. **用户反馈**：`SerialReversePusher` 推送到 Gateway，驱动 IM 发出与 `/ws` 表情广播。
  8. **中断/重试/恢复**：`BrainCore.startLeaseGuard()` 每 `TTL/3` 续租；失租调用 `requeueEventAfterLeaseLoss()` 回队；Gateway 出站失败由 Outbox 状态追踪。
- **代码与测试证据**：`scripts/verify-closure.ts` Act 1 PASS（`.eval-results/phase-1/verify-closure.log`）；`apps/brain/src/__tests__/memory-flow-wiring.test.ts`、`governed-brain-redlines.test.ts` PASS。

---

## LOOP-02：全双工实时语音 + Fast Brain v2 + 具身声画同步闭环

```text
Client (AudioWorklet VAD + VisionFrameChangeGate)
  │ 1. /ws/voice: 0x01 PCM16 帧 / 0x02 变化门控 JPEG / voice.somatic_event / voice.barge_in
  ▼
Gateway (VoiceWsServer [per-socket FIFO queue] -> VoiceSessionCoordinator)
  │ 2. ASR (Paraformer) onPartial:
  │    - InstantCommandRouter (<1ms): "别查了"/静音/切2D/3D/换装 -> voice.instant_command 或取消后台任务
  │    - 只读 fast-recall 预热 (350ms 窗口, >=6字, 25ms 熔断, Bigram>=0.75 复用, 零脏写)
  │ 3. FastDecisionProvider (Rules / QwenAudioJev / GeminiDecision / OpenAiDecisions)
  │    - 可选发 voice.vad.endpoint_hint (尾静音 550ms -> 280ms)
  │ 4. FastVoiceLlmStream (SSE):
  │    - 工具 JSON 闭合即刻派发 POST /internal/inbox (不等待正文结束)
  │    - DirectiveStreamParser 剥离 <seg/> -> VoiceActionGuard (neeko_capabilities.json v2.4.0)
  │    - SentenceChunker -> FillerRouter (<5ms) + MiniMax/Fish TTS
  │ 5. 下发 PCM + GuardedVoiceDirectivePayload (带 turn_id 围栏)
  ▼
Client (TurnInterruptBus -> VoiceAudioStitcher -> OralAudioArbiter -> ChoreographyEngine -> VRM/Live2D)
```

- **8 环节核查**：
  1. **输入校验**：`VoiceWsServer` 强制同源 `Origin` + Owner Cookie；二进制帧类型分派（`0x01` 续命 `idleTimer`，`0x02` 视觉帧不续命，已修复 P0-3）。
  2. **上下文读取**：通话建连拉取 `GET /internal/voice/context`（2.5s 超时 + 延迟热注入）；半句/终稿调 `POST /internal/voice/fast-recall`（实测 4.27ms）。
  3. **决策规划**：`InstantCommandRouter`（`apps/gateway/src/voice/instant-command-router.ts`）与 `FastDecisionProvider`（`apps/gateway/src/voice/fast-decision-provider.ts`）；支持 `escalateToSlowBrain` 与 `VoiceBudgetTracker` 月度 ¥50 预算计费。
  4. **工具与外部执行**：`FastVoiceLlmStream` 通过 `onToolCallReady` 提前异步入队 Brain，按 `toolCallIndex` 去重。
  5. **结果与错误回传**：Brain 完成后通过 `voice.task_completed` 推送回 Gateway，按 `processedVoiceTaskIds` 去重（已修复 P1-1）；挂断后按稳定 `taskId` 幂等键回退 IM。
  6. **状态持久化**：预算原子落盘 `${NEEKO_DATA_DIR}/voice-usage.json`（`chmod 600`）；语音摘要经 `agent_inferred` 写回记忆，严禁预热脏写。
  7. **用户反馈**：客户端 `VoiceAudioStitcher` 对齐 TTS 分段时长与 `ChoreographyEngine` 100ms 预备动作 + 安全变速 `[0.85, 1.35]`。
  8. **中断/重试/恢复**：`voice.barge_in` 经每连接 FIFO 队列串行化（已修复 P0-5），取消在途 prewarm/TTS 并递增 `activeOutputTurnId`；被中断轮次 `finally` 不再误 drain 后台队列（已修复 P0-6）；纯 `barge_in_stop` 静音不重触发 LLM。
- **代码与测试证据**：`scripts/verify-closure.ts` Act 3（18 checks PASS，recall `4.274ms`，`ttfaAfterRecallMs=8.977ms`）；`eval:golden`（29/29 PASS）；`eval:orchestration`（`zeroLeakRate=1`，`p95SegmentStartDriftMs=14ms`）；`apps/gateway` 29 文件 173 测试 PASS。**未验证**：真实中文语音流、真实 Paraformer/MiniMax/Fish 与 Gemini/OpenAI 决策 API 联调。

---

## LOOP-03：静默进房、体感偏置与 3D↔2D 具身热切换闭环

- **链路追踪**：`apps/client` 建连 `/ws` → Gateway `sendAuthoritativeSnapshot` 先锚定 `baseSeq` 并置 `snapshotInFlight=true` 缓冲并发增量 → Brain `getSnapshot` 返回含 0ms `somaticPriming`、`somaticBias` 与活跃 `agent_sessions` 的快照 → 客户端 `LiveConnectionMachine.applySnapshot` 应用权威状态并回放 `seq > baseSeq` 缓冲增量 → `ClientSessionOrchestrator` 经 `BodyHotSwapController` 将统一 `PerformanceScore` 分发给 `VrmBodyRealizer` 或 `Live2DBodyRealizer`。
- **关键缺陷与边界**：
  - `apps/gateway/src/gateway-server.ts:545-549`：`snapshotInFlight` 期间若并发增量超过 `MAX_SNAPSHOT_BUFFERED_DELTAS` 会被静默丢弃。
  - `apps/client/src/scene/CyberCreamLoft.tsx:483, 493`：G7 与 Anime 分层光照在 `useFrame` 内逐帧调用返回新三元组数组的 `computeTurntableLightPosition()`。
  - `apps/client/vite.config.ts:11`：Live2D 资产默认指向 `D:/Neeko-Live2D`，脱离本机目录即失效。
- **证据**：`verify:closure` Act 2（10 checks PASS，`primingLatencyMs=0.954ms`）；`apps/client` 46 文件 302 测试 PASS；`packages/live2d` 1 文件通过。

---

## LOOP-04：远程 MCP 任务委派、DeferredApproval 与终态播报闭环

```text
Brain (GovernedBrain -> RemoteTaskCoordinator.submitTask)
  │ 1. MCP Streamable-HTTP tasks.submit (Bearer Auth, requestId 幂等)
  ▼
mcp-host (JobManager -> CodingRunnerAdapter -> coding-sandbox | BrowserRunner -> browser-runtime)
  │ 2. Brain 落库: createRemoteTaskIdempotent() [事务1] -> ensureAgentSession() [事务2 — P1-3 撕裂点!]
  │ 3. 执行遇敏感写操作 -> 停驻 DeferredApproval (host-issued approvalId)
  │ 4. HMAC Webhook POST /api/webhooks/mcp_host (x-neeko-mcp-signature) -> Gateway -> Brain Inbox (untrusted)
  ▼
Brain (RemoteTaskCoordinator.handleNeedApprovalEvent)
  │ 5. transitionRemoteTaskStatus('waiting_approval') [事务1]
  │    -> createApproval() [事务2 — P1-2 崩溃即永久孤儿!]
  │    -> transitionRemoteTaskStatus(..., approvalId) [事务3]
  │ 6. 推 IM 审批卡 + /ws HUD；主人批准 -> SQL CAS -> MCP tasks.approve(remoteApprovalId)
  │ 7. 终态回调 completed/failed -> Deferred Stage B 播报 + 协作记忆 episode + Mood 反馈 + SessionMonitor 自动停表
```

- **已验证闭环**：`tests/integration/remote-task-e2e.test.ts`（真实 MCP server + 真实 HMAC 回调，1/1 PASS）；`tests/integration/browser-domain.test.ts` 与 `sandbox-isolation.test.ts` PASS；`verify:closure` Act 4（19 checks PASS）；`verify:chaos` C1–C3（重启恢复 `1.0`、零重复副作用 `0`、审批恢复 `1.0`、Steer 投递 `1.0`）。
- **已证伪/未闭合点**：
  - **P1-2 崩溃反例**：`apps/brain/src/remote-task-coordinator.ts:338-381` 三步非原子写，且行 338 拦截二次 `need_approval`，中间崩溃将永久产生无审批卡的 `waiting_approval` 僵死任务。
  - **P1-3 崩溃反例**：`apps/brain/src/remote-task-coordinator.ts:183-184` 任务行与会话行分属两次独立写，缺少单事务或 reconcile 自愈补建。
  - **M6.2 容器缺口**：Docker 真容器编排（`deploy/mcp-host/docker-compose.yml`）因外网构建超时尚未完成当前代码验证（列入 `UET-01`）。

---

## LOOP-05：夜间 Dreaming 记忆巩固与污点隔离闭环

- **链路追踪**：外部 Cron（`.github/workflows/neeko-patrol.yml` 04:00 CST）或本地 Timer 触发 `nightly_dreaming` → `BrainCore` 按最低优先级领取并启动 `AbortController`（防僵尸写入）→ `runChunkedDreamingV2` 仅拉取 `excludeTainted: true` & `excludeExternalUntrusted: true` 情节 → 校验引用出处（provenance gate）后原子更新 `diary/YYYY-MM-DD.md`、`user_notes/*.md` 与 `mental_state_slots` → 触发 `onDreamingCompleted` 重编译 `SpeculativeWorkingSelf` 缓存卡片。
- **证据与局限**：`eval:l1` 6/6 红线 PASS（`taint_leak_rate=0`、`provenance_orphan_rate=0`）；`tests/security/redteam-r01-memory-poisoning.test.ts` PASS；`memory-suite` 4/4 PASS。局限：确定性门禁使用 stub LLM，真实多日夜间 LLM 压缩幻觉与漏压缩率（如 L2 `Q012/Q013/Q029` 与 L3 `SMR-045`）仍需真模型长周期实验验证。

---

## LOOP-06：遥测聚合 → 自进化提案闭环

- **链路追踪**：Brain / Gateway / MCP Host 实时发射 12 类 OTel Span → `RedactingSpanProcessor` 脱敏写本地 JSONL → 离线 `TelemetryDigestor`（`scripts/digest-telemetry.ts`）提取纯数值聚合指标（零正文）→ `buildSelfEvoProposalsFromDigest` 生成 `telemetry_aggregate` 触发器 → `SelfEvoOrchestrator` 经污点防火墙（阻断一切外部来源）+ L4 安全核（23+ 保护路径 + NTFS 路径规范化）+ 预算熔断（单次 $2 / 日 $10 / 并发 2 / PR 上限 5）在隔离 worktree 开 PR。
- **证据与局限**：`verify:closure` Act 6（3 checks PASS，纯数值零原文泄露）；`verify:self-evo` 4/4 PASS；`tests/security/redteam-r03-self-evo-core.test.ts` PASS。局限：执行端与 PR 端全为 `HarnessPorts` 桩实现，尚无真实线上自进化闭环产出证据。
