# 跨端状态机、生命周期与热路径只读审计报告（Phase B）

- **审计日期**：2026-12-14
- **审计基线**：`main` @ `1c009d2`（含工作区当前只读内容；部分非本报告范围文件正由主会话并行修改，行号均按本报告落盘时的快照核对）
- **审计范围**：`apps/gateway`、`apps/brain`、`apps/client/src/live`、`apps/client/src/audio`、`apps/client/src/engine` + `apps/client/src/scene`（`useFrame`）、`apps/mcp-host`
- **约束**：本阶段只读扫描，未修改任何实现文件；以下 `file:line` 均指审计快照中的位置。
- **分级口径**：`P0 必修` = 直接破坏 30 分钟空闲休眠 / 状态撕裂 / 重复播报；`P1 建议` = 特定时序下可复现的状态/一致性问题或明确的零 GC 规则违背；`P2 观察` = 资源滞留、退化风险或需要条件触发的隐患。

---

## 结论摘要

1. **30 分钟空闲休眠仍被打断**：`/ws` 25s 常驻 ping（P0-1）、Brain cloud-sleep 模式每 5 分钟 reconcile 定时器（P0-2）、语音通话打开摄像头后 3s 视觉帧无限重置 idleTimer + `/ws/voice` 15s ping（P0-3）。
2. **`/ws` 重连/快照与增量广播存在 seq 竞争**：快照在 `await getSnapshot()` 后读取最新 `this.seq`，可把旧状态标成新序号，导致客户端永久丢失中间 delta（P0-4）。
3. **语音中断链路存在并发派发与旧轮次 finally 重启后台任务的竞态**：可产生重复/错序 `voice.turn_aborted`、barge-in 期间重新开口播报后台任务（P0-5、P0-6）。
4. **`voice.task_completed` 与 `need_approval` 的幂等/事务边界不足**：Brain→Gateway 重试可造成重复播报或重复 IM fallback（P1-1）；`need_approval` 三次独立写库可留下无审批行的 `waiting_approval` 孤儿任务（P1-2）。
5. **`useFrame` / `ChoreographyEngine` 仍有多处逐帧堆分配**：`SegmentDurationTracker.step` 返回对象、`AvatarRuntime.step` 输入字面量、`ActivityDirector` 每帧 push 对象、`CameraAwareness` 每帧数组、`computeTurntableLightPosition` 每帧返回三元组（P1-4～P1-6）。

---

## P0 必修

### P0-1 `/ws` 25s 常驻心跳 + 隐藏页不关连接，阻止 InstaBox 30 分钟空闲休眠

- **位置**：
  - `apps/gateway/src/gateway-server.ts:130`（`heartbeatIntervalMs` 默认 `25_000`）
  - `apps/gateway/src/gateway-server.ts:248-266`（只要有客户端连接，`setInterval` 每 25s 对所有连接 `ws.ping()`）
  - `apps/gateway/src/gateway-server.ts:321-345`（`handleWsConnection` 添加客户端并启动心跳，连接期间无空闲超时）
  - `apps/client/src/live/connection-machine.ts:235-242`（`setHidden(true)` 只清 reconnect timer，不关闭已有 socket；浏览器随后自动回应 WS pong）
- **触发时序**：
  1. 3D 客户端连接 `/ws` 并保持页面/桌面窗口打开（可隐藏到后台，`setHidden(true)` 仍保留 socket）。
  2. 客户端 30 分钟无交互。
  3. Gateway 每 25s 发一次 WS ping，客户端浏览器协议栈自动回 pong，网络双向小包持续存在到 30 分钟以后；`/ws` 没有空闲断开机制。
  4. InstaBox 空闲检测持续观察到活动，无法进入 30 分钟 auto-pause，甚至触发 max-run cooldown。
- **最小复现**：
  ```ts
  // 以 heartbeatIntervalMs: 100 构造 GatewayServer，连一个 ws 客户端后不发任何业务消息
  // 2 秒内应观察到约 20 次 frame ping + pong，且 clients.size 始终为 1
  ```
  生产等价：客户端打开后 30 分钟不关页，抓包可见 `ws.ping`/`pong` 每 25s 持续。

### P0-2 cloud-sleep / single-box 模式仍每 5 分钟 reconcile，零任务也会唤醒 SQLite

- **位置**：
  - `apps/brain/src/main.ts:354-356`（`cloudSleepMode` 判定）
  - `apps/brain/src/main.ts:386-402`（`reconcileIntervalMs = cloudSleepMode ? Math.max(base, 300_000) : base`，`remoteTaskCoordinator` 存在时注册 `setInterval`；`unref()` 只影响进程退出，不阻止定时触发）
  - `apps/brain/src/main.ts:185-203`（配置了 MCP host 时即会创建 `remoteTaskCoordinator`）
  - `apps/brain/src/governed-brain.ts:563-599`（每次触发执行 `remoteReconcileBudgetMs` 超时包装）
  - `apps/brain/src/remote-task-coordinator.ts:520-545`（`reconcileActiveTasks` 即使没有活跃任务也先执行 `expireStaleRemoteTasks()` 再查 `listActiveRemoteTasks()`）
- **触发时序**：
  1. 单机部署设置 `NEEKO_SINGLE_BOX_MODE=true` / `NEEKO_CLOUD_SLEEP_MODE=true`，并配置了 MCP host。
  2. `tickInterval` 被关闭，但 `reconcileInterval` 仍以 300s 周期存在。
  3. 30 分钟空闲期间该定时器固定触发 6 次：唤醒事件循环、访问 SQLite（`expireStaleRemoteTasks`）、即使 0 个活跃任务也产生定时器唤醒。
  4. 与 M6.1「30 分钟空闲 → 零空转流量与零 `SessionMonitor` 定时器唤醒」及 InstaBox 30 分钟自动休眠目标冲突。
- **最小复现**：
  - 单元测试：注入带 spy 的 `remoteTasks` / 替换 `reconcileRemoteTasks`，使用 fake timers，将 `NEEKO_SINGLE_BOX_MODE=true` 且 `NEEKO_MCP_RECONCILE_INTERVAL_MS` 设为默认，推进 30 分钟，断言调用次数为 6；或直接检查 `remoteTaskCoordinator` 存在时 `reconcileInterval !== null`。
- **建议方向**：与 `SessionMonitor` 一样按活跃远端任务（或 projection 事件）按需启停，零活跃任务时无定时器；或把兜底周期拉长到 >30min 且仅在存在活跃任务时注册。

### P0-3 语音通话开启摄像头后，3s 视觉帧无限重置 idleTimer（叠加 15s voice ping）

- **位置**：
  - `apps/client/src/audio/voice-session-controller.ts:1711-1713`（开启摄像头后 `setInterval(..., 3_000)` 周期抓拍）
  - `apps/client/src/audio/voice-session-controller.ts:1745-1779`（`snapVisionFrame` 每 3s 调用 `sendVisionUp`）
  - `apps/gateway/src/voice/voice-coordinator.ts:515`（`idleTimeoutMs` 默认 `300_000`）
  - `apps/gateway/src/voice/voice-coordinator.ts:934-951`（`resetIdleTimer` 重置 300s `setTimeout`）
  - `apps/gateway/src/voice/voice-coordinator.ts:1368-1373`（`handleBinaryFrame` 在区分 `frameType` **之前**对所有二进制帧调用 `resetIdleTimer`；视觉帧是 `0x02`，见 `1398-1405`）
  - `apps/gateway/src/voice/voice-ws-server.ts:80, 237-254`（活跃语音连接默认 15s WS ping）
- **触发时序**：
  1. 通话中点击“看镜头”，摄像头保持开启。
  2. 客户端每 3s 发送一帧 `0x02` 视觉 JPEG（`sendVisionUp`），持续上传。
  3. 服务端 `handleBinaryFrame` 对每个视觉帧执行 `resetIdleTimer`，300s 空闲挂断永远不会触发；同时 `/ws/voice` 每 15s 发 ping。
  4. 即使主人完全不说话，连接、视觉上传与心跳无限持续，30 分钟空闲休眠被彻底打断（且持续消耗上行带宽/CPU 视觉编码与服务器 Buffer base64 转换）。
- **最小复现**：
  - coordinator 单测：使用 fake clock / 直接调用 `handleBinaryFrame(state, visionFrame)` 每 3s 一次，推进 400s，断言 `state.idleTimer` 每次都重置、`state.closed === false`；若只有 `voice.ping` 则不会重置（`voice-coordinator.ts:1343-1344` 已正确排除）。
  - 端到端：开摄像头进入语音通话后静置 6 分钟，预期自动 `IDLE_TIMEOUT` 挂断，实际不断开。
- **建议方向**：`resetIdleTimer` 只对音频帧 `0x01` 与明确用户交互控制消息触发，视觉帧 `0x02` 不应续命；同时视觉自动抓拍应有上限或随空闲停止。

### P0-4 Gateway 快照与增量广播的 `seq` 竞争，导致 `/ws` 客户端状态永久撕裂

- **位置**：
  - `apps/gateway/src/gateway-server.ts:348-362`（`await this.brainTransport.getSnapshot()` 之后才构造消息，并在 `358` 读取当前 `this.seq`；快照内容与 `this.seq` 不是同一时刻的版本）
  - `apps/gateway/src/gateway-server.ts:451-469`、`472-478`（增量广播调用 `nextSeq()` 并发送）
  - `apps/gateway/src/gateway-server.ts:341-343`、`391-393`（每个 WS 消息 `void handleWsMessage` 并发执行，多个 `snapshot.request` 可重叠）
  - `apps/client/src/live/connection-machine.ts:388-391`、`397-403`（普通消息仅在 `seq > lastSeq + 1` 或 epoch 变化时请求重同步；不处理 `seq <= lastSeq`）
  - `apps/client/src/live/connection-machine.ts:467-490`（`applySnapshot` 无条件用快照覆盖全部状态并把 `lastSeq` 设为快照 `seq`）
- **触发时序**：
  1. 客户端连接（或 `snapshot.request`），Gateway 进入 `sendAuthoritativeSnapshot` 并挂起在 `await getSnapshot()`。
  2. 此间 Brain 发生 remote_task 回调 / `session.projected` / `approval.updated` 等事件，Gateway 通过 `broadcastDeltaEvents` 发出 seq=`N+1` 的增量并递增 `this.seq`。
  3. `getSnapshot()` 返回的是增量前（或更早）的状态；Gateway 组装快照时读取最新 `this.seq = N+1` 并发送。
  4. 客户端先收到增量后收到快照（或反过来），`applySnapshot` 用旧状态覆盖并设 `lastSeq = N+1`；被覆盖掉的 delta 已不可能触发 gap 检测，客户端 HUD/审批/情绪状态与 Brain 永久不一致，直到下一次手动重连/epoch 变化。
  5. 多次重叠的 `snapshot.request` 还可能乱序到达，旧快照覆盖新快照并携带相同/更高 seq。
- **最小复现**：
  - 给 `brainTransport.getSnapshot` 注入可控 deferred；连接客户端后立即对 `/internal/brain-events` POST 一条 `session.projected` delta；随后 resolve `getSnapshot`（返回该 delta 之前的 snapshot）；检查客户端状态缺少该投影但 `lastSeq` 已等于 delta 的 seq。
  - 或连续发两次 `snapshot.request` 并在假 transport 中让第二次先返回，观察旧快照最终覆盖新状态。
- **建议方向**：快照和增量共享同一版本序号（在 Brain 快照中返回版本/seq 或由 Gateway 在读取快照前分配版本并在 await 期间缓冲广播）；客户端拒绝 `seq < lastSeq` 的旧快照；每个连接串行化 snapshot 发送。

### P0-5 `VoiceWsServer` 每连接并发派发消息，`barge_in` / `bye` / ASR 收尾可交错撕裂状态

- **位置**：
  - `apps/gateway/src/voice/voice-ws-server.ts:160-162`（`ws.on('message', ... void this.dispatchMessage(...))`，无 per-socket 串行队列）
  - `apps/gateway/src/voice/voice-ws-server.ts:165-206`（`dispatchMessage` 异步 `await` 控制消息/二进制帧 handler）
  - `apps/gateway/src/voice/voice-coordinator.ts:1719-1737`（`handleBargeIn` 在 `await state.activeTts.abort()` 处让出执行权）
  - `apps/gateway/src/voice/voice-coordinator.ts:1109-1135`（`voice.utterance.end` 等待 `asr.finishUtterance()`）
  - `apps/gateway/src/voice/voice-coordinator.ts:2515-2550`（`finalizeSession` 在 `voice.bye` / close 路径异步清理、回退 IM）
- **触发时序**：
  1. 客户端快速连发 `voice.barge_in` 后立刻发 `voice.bye`（或 ASR `voice.utterance.end` 与 `voice.barge_in` 相邻到达）。
  2. 第一个消息进入 `handleBargeIn` 后停在 `await activeTts.abort()`；第二个 `dispatchMessage` 立即并发进入 `handleClientMessage`，读取同一个 `state`。
  3. 可观察到：`activeOutputTurnId` 被连续 `+= 1` 两次（`1730`），发出两条基于不同 turnId 的 `voice.turn_aborted`；或 `finalizeSession` 与 `handleBargeIn` 交错，在 `state.closed=true` 之后仍写 `voice.turn_aborted`/历史/窗口；叠加客户端 `turnBus` 的 stale 判断（见 `voice-session-controller.ts:1436-1446`）可造成 turn 编号与客户端 fence 短暂错位。
- **最小复现**：
  - 用 `VoiceWsServer` + 自定义 `sessionFactory`，让 `onClientMessage` 对 `voice.barge_in` 等待 deferred；同步触发两次 `dispatchMessage`，断言第二次在第一次未完成前已进入 handler。
  - 或在 coordinator 集成测试中同时 `Promise.all([handleClientMessage(bargeIn), handleClientMessage(bye)])`，断言出现重复 `voice.turn_aborted` / 关闭后发送。
- **建议方向**：在 `ActiveVoiceEntry` 上增加单条 Promise 链（`entry.queue = entry.queue.then(() => dispatch...)`），保证同一 socket 的消息严格 FIFO 串行（`voice.ping` 可仍即时响应）。

### P0-6 被中断/被替代轮次的 `finally` 无条件 drain 后台任务队列，barge-in 期间重开播报或重复口播

- **位置**：
  - `apps/gateway/src/voice/voice-coordinator.ts:1729-1745`（`handleBargeIn` 同步置 `assistantBusy=false`、`downlinkRunner.abort()`，随后 `await activeTts.abort()` 才清理 `inFlightTask` / `latestPlayedMs`）
  - `apps/gateway/src/voice/voice-coordinator.ts:2411-2416`（被 abort 的后台任务在 `catch` 中按 `state.inFlightTask && state.latestPlayedMs < MIN_BARGE_IN_PLAYED_MS` 重新 `unshift` 到 `pendingTaskQueue`）
  - `apps/gateway/src/voice/voice-coordinator.ts:2429-2456`（`finally` 无论本 turn 是正常完成、被 barge-in 还是被 superseded，只要 `!state.closed && !queuedUserTurn` 就调用 `drainPendingTaskQueue(state)`；`queuedUserTurn` 且 `userSpeaking` 为 false 时直接走入 else）
  - `apps/gateway/src/voice/voice-coordinator.ts:2460-2488`（`drainPendingTaskQueue` 仅检查 `userSpeaking/asrFinishing/assistantBusy/queuedUserTurn`）
  - `apps/gateway/src/voice/voice-coordinator.ts:1095-1099`（`voice.utterance.end` 先置 `state.userSpeaking = false` 再处理 ASR/决策）
- **触发时序（A：显式 barge-in / 用户刚开口）**：
  1. 后台任务轮次 T 正在播报，`state.inFlightTask = T`，`activeOutputTurnId = 5`。
  2. 客户端发 `voice.barge_in`（或 VAD 触发 barge-in 后尚未收到 `voice.utterance.start`，此时 `userSpeaking === false`）。
  3. `handleBargeIn` 置 `activeOutputTurnId = 6`、`assistantBusy = false`、`downlinkRunner.abort()`，停在 `await activeTts.abort()`。
  4. 被 abort 的 T 轮次进入 `catch`：若 `latestPlayedMs < MIN_BARGE_IN_PLAYED_MS`，把 T 重新 `unshift` 回队列并在 `finally` 调用 `drainPendingTaskQueue`；此时 `assistantBusy=false`、`userSpeaking=false`，队列立即被取出并 `launch` 为新的后台任务轮次（`activeOutputTurnId = 7`），在 `handleBargeIn` 尚未返回、用户新一轮尚未建立前开始发 `voice.assistant.*` / TTS。
  5. 若随后 `launchUserTurn` 又 abort 该任务轮次，任务再次被 `unshift`，形成「打断 → 重播 → 再打断」的重复/错序播报；`voice.turn_aborted(5)` 也晚于新 turn 消息发出。
- **最小复现**：
  - 构造 `VoiceSessionCoordinator` + 阻塞 `abort()` 的假 TTS；让一轮 `isBackgroundTask` 以 `playedMs=0` 运行且 `pendingTaskQueue` 含第二个已完成任务；保持 `state.userSpeaking=false` 调用 `handleBargeIn(state, 5, 0)`；断言 `handleBargeIn` 返回前 `downlinkRunner.launch` 已被再次调用并发出新的 `voice.assistant.*`。
- **建议方向**：`finally` 中仅当 `state.activeOutputTurnId === turnId && !abortCtrl.aborted` 时才 drain；被中断后台任务的重排与 `inFlightTask` 清理放在同一临界区（先完成状态清理再 `await` 取消外部 TTS），并给后台任务队列增加 `taskId` 去重。

---

## P1 建议

### P1-1 `voice.task_completed` 无幂等：Brain→Gateway 重试会造成重复播报 / 重复 IM fallback

- **位置**：
  - `apps/brain/src/reverse-pusher.ts:52-89`（网络错误或 5xx 时对同一 `batch` 整批重试，无 eventId 幂等键；前一次可能已在 Gateway 处理成功但响应丢失）
  - `apps/gateway/src/gateway-server.ts:488-503`（`/internal/brain-events` 无事件去重，直接 `broadcastDeltaEvents` 并 `await onBrainDeltaEvents`；`mapBrainDeltaToServerMessage` 对 `voice.task_completed` 返回 null，见 `apps/gateway/src/brain-event-mapping.ts:50-51`，仅进入 voice coordinator）
  - `apps/gateway/src/voice/voice-coordinator.ts:875-912`（`handleVoiceTaskCompleted` 只检查 `cancelledTaskIds`，没有已处理 `taskId` 集合，每次都 `pendingTaskQueue.push` 并 drain）
  - `apps/gateway/src/voice/voice-coordinator.ts:888-890`、`914-931`（旧/无会话时 `dispatchFallbackToIm` 直接用 `crypto.randomUUID()` 生成 `idempotencyKey`，Brain 侧 Inbox 无法去重）
- **触发时序**：
  1. Brain 产出 `voice.task_completed` delta，`SerialReversePusher` POST 到 Gateway。
  2. Gateway 已执行 `onBrainDeltaEvents`，coordinator 完成排队/播报或已向 Brain 入队 IM fallback；但 HTTP 响应在回程丢失，或 Gateway 返回 5xx。
  3. Brain 2s/重试策略重发完全相同的 batch。
  4. coordinator 再次把同一 taskId 推入 `pendingTaskQueue`（活跃通话时）或再次 `dispatchFallbackToIm`（无活跃会话/旧 sessionId 时）→ 重复口播/重复 IM 补发。
- **最小复现**：
  - 启动真实 Gateway loopback + `VoiceSessionCoordinator` stub socket，向 `/internal/brain-events` 连续 POST 两次相同 `BrainEventPushBatch`（包含同一 `voice.task_completed`），断言 `pendingTaskQueue` 出现 2 条；无会话时断言两次不同的 `voice_fallback` 入队事件。
- **建议方向**：Gateway 侧按 `eventId`/`taskId` 维护有界 LRU 去重；`dispatchFallbackToIm` 使用稳定的 `taskId` 派生 `idempotencyKey`；与 M1.3 里程碑去重键保持一致。

### P1-2 `need_approval` 三次独立 SQLite 写，可产生孤儿 `waiting_approval`

- **位置**：
  - `apps/brain/src/remote-task-coordinator.ts:301-304`（重复 `need_approval` 看到已有 `waiting_approval` 直接返回 `applied: false`）
  - `apps/brain/src/remote-task-coordinator.ts:306-309`（第一次独立事务：任务状态 `queued/running → waiting_approval`）
  - `apps/brain/src/remote-task-coordinator.ts:314-338`（第二次独立写：`createApproval`）
  - `apps/brain/src/remote-task-coordinator.ts:340-344`（第三次独立事务：回填 `approvalId`）
- **触发时序**：
  1. 回调到达 `handleNeedApprovalEvent`，`transitionRemoteTaskStatus(..., 'waiting_approval')` 提交成功。
  2. 进程在 `createApproval` 之前崩溃，或 `createApproval` 抛错；此时任务已是 `waiting_approval` 但没有 `DeferredApproval` 行。
  3. 网关/主机重试同一 `need_approval`（或 reconcile 重建 id 不同的 need_approval），`301-304` 因状态已是 `waiting_approval` 直接 `return { applied: false }`，永远不会补建审批卡 → 任务永久卡在等待审批且主人看不到审批。
  4. 若崩溃发生在 `338` 与 `341` 之间，则任务缺 `approvalId`，后续 `forwardApprovalDecision` 依赖 `taskProgressId` 可工作但投影/HUD 的 `approvalId` 缺失。
- **最小复现**：
  - stub `brainStore.createApproval` 抛错（或在 `307` 后关闭/重开 DB），再次投递同一 `need_approval`；查询 `getRemoteTask(jobId).status === 'waiting_approval'` 且 `listPendingApprovals()` 为空、重复投递返回 `applied=false`。
- **建议方向**：把「状态迁移 + 创建审批 + 回填 approvalId」收敛为 `SqliteBrainStore` 内单个 `runInTransaction` 原子方法；或将审批创建放在状态迁移之前并在失败时回滚/保持非 waiting_approval 状态以便重试。

### P1-3 `submitTask` 的 `remote_tasks` 与 `agent_sessions` 写入不在同一事务

- **位置**：
  - `apps/brain/src/remote-task-coordinator.ts:159-162`（先 `createRemoteTaskIdempotent` 事务，再调用 `ensureAgentSession`）
  - `apps/brain/src/remote-task-coordinator.ts:196-227`（单独的 `upsertAgentSession` + `projectionBus.emit`）
  - `apps/brain/src/brain-store.ts:1413`（`createRemoteTaskIdempotent` 自带事务）、`apps/brain/src/brain-store.ts:2444`（`upsertAgentSession` 为独立语句，非同一事务）
- **触发时序**：
  1. `submitTask` 远端控制面 `tasks.submit` 成功，`remote_tasks` 已落库。
  2. `upsertAgentSession` 抛错/SQLite busy/进程崩溃，`agent_sessions` 缺失且未发 `session.started`。
  3. 若之后没有同 `requestId` 重试（或仅靠回调/reconcile 推进），状态机与 HUD/协作记忆按 `jobId` 查不到 session，会话投影链路缺失；M1.1 的 `getAgentSessionByJobId` 返回 null 后回调路径不会 `projectSessionUpdate`。
- **最小复现**：
  - 在 `upsertAgentSession` 前注入抛错（或关闭 store 模拟崩溃后重开 DB），查 `getRemoteTask(jobId)` 存在但 `getAgentSessionByJobId(jobId)` 为 null；模拟 reconcile/回调后验证不会补建 session。
- **建议方向**：在 `SqliteBrainStore` 提供 `createRemoteTaskWithAgentSession` 单事务写入，或 `ensureAgentSession` 失败时回滚/由 reconcile 从 `remote_tasks` 自愈补建。

### P1-4 `ChoreographyEngine.step` 每帧分配：`SegmentDurationTracker.step` 返回新对象

- **位置**：
  - `apps/client/src/engine/choreography-engine.ts:1196-1202`（每帧 `dt > 0` 调用 `this.durationTracker.step(dt)` 并读取返回值）
  - `apps/client/src/engine/duration-aligner.ts:188-216`（`step()` 无论是否有活跃 segment，都在 `194` 或 `211-215` 返回新的对象字面量 `{ timeScale, holdActive, shouldRelease }`）
  - 叠加 `apps/client/src/engine/choreography-engine.ts:1203-1205` 在 combo 活跃时进入 `flushComboStepsUpTo`，`905` 使用 `Object.entries(step.expressions)`，在 combo 步骤触发帧额外分配键值对数组
- **触发时序**：
  1. `RenderController` 每帧 `bridge.runtime.step()` → `AvatarRuntime.step` → `ChoreographyEngine.step`（`avatar-runtime.ts:376-384`）。
  2. `dt > 0` 时 `durationTracker.step(dt)` 返回全新对象，即使没有任何 TTS segment 也走 `194` 的 `{1,false,false}` 新对象；60fps 下每秒 60 个短命对象进入年轻代。
  3. 语音 combo 活跃时步骤边界还会额外产生 `Object.entries` 数组与元组数组。
- **最小复现**：
  - 单测直接 `const a = tracker.step(0.016); const b = tracker.step(0.016); expect(a).not.toBe(b)` 即可证明无活跃 segment 也分配。
  - 性能回归：循环 10 万次 `choreography.step(1/60, ...)`，Chrome DevTools Allocation sampling 或 `node --trace-gc` 可见 `duration-aligner.ts:194/211` 分配热点。
- **建议方向**：改为 `stepInto(dt, out)` 复用预分配对象/字段（返回 `timeScale/holdActive/shouldRelease` 标量或写回成员）；`flushComboStepsUpTo` 预计算/索引表达式而不是每步 `Object.entries`。

### P1-5 `AvatarRuntime.step` / `ActivityDirector` / `CameraAwarenessEngine` 逐帧分配对象与数组

- **位置**：
  - `apps/client/src/engine/avatar-runtime.ts:454-467`（每帧向 `activityDirector.step` 传新的 `ActivityStepInputs` 对象字面量）
  - `apps/client/src/engine/avatar-runtime.ts:488-498`（存在 `cameraWorldPos || cameraMode` 时每帧向 `cameraAwareness.step` 传新的 `CameraAwarenessStepInput` 对象字面量）
  - `apps/client/src/engine/activity-director.ts:295-300`、`321-326`、`344-350`（`stack.push({...})` 在 stage/task/autonomous 分支每帧新建 `ActivityDirective`；`autonomous_routine` 分支每帧必执行，`139-141` 直接存引用导致每帧旧对象变垃圾）
  - `apps/client/src/engine/camera-awareness.ts:115-121`（`step` 在 `dt > 0` 时每帧新建 `kinds` 数组字面量）
- **触发时序**：
  - 每帧 `AvatarRuntime.step` 至少产生：activity 输入对象 1 个 + autonomous routine 指令对象 1 个；通常再加 camera 输入对象 1 个 + camera kinds 数组 1 个；若 stage/任务运行还会再 push 对象。全部在 60fps 热路径上。
- **最小复现**：
  - 构造 `AvatarRuntime`，固定 1/60 dt 循环调用 `step` 上千帧，用 Chrome Allocation Timeline 过滤 `activity-director.ts:344`、`avatar-runtime.ts:456/489`、`camera-awareness.ts:115` 可见逐帧分配；或为 `stepInto` 改造后加回归单测断言固定草稿对象引用不再变化。
- **建议方向**：在 `AvatarRuntime` 上预分配 `activityStepInputScratch` / `cameraAwareStepInputScratch`；`ActivityDirector` 改为按 layer 复用指令对象（或 `pushInto` 写字段）；`CameraAwarenessEngine` 使用模块级常量 `KINDS` 数组或直接 `for...of` 常量列表。

### P1-6 `computeTurntableLightPosition` 每帧返回新三元组数组（`useFrame` 热路径）

- **位置**：
  - `apps/client/src/engine/lookdev-qa.ts:117-129`（返回 `[x, y, z]` 新数组）
  - `apps/client/src/scene/CyberCreamLoft.tsx:440, 459-465`（`useFrame` 中无条件调用并解构 `const [kx, ky, kz] = ...`）
  - `apps/client/src/scene/VrmAvatar.tsx:1141-1149`（`useFrame` 中当桌面三渲二/面部 SDF handles 存在时每帧调用）
- **触发时序**：每个渲染帧在 `CyberCreamLoft` 至少 1 次、`VrmAvatar` 在桌面合成开启时再 1 次调用 `computeTurntableLightPosition`，每次 `return [x,y,z]` 分配一个 JS 数组（destructuring 不能消除分配）。
- **最小复现**：
  - 单测：`expect(computeTurntableLightPosition(0, 45)).not.toBe(computeTurntableLightPosition(0, 45))`。
  - 运行时：打开 DevTools Allocation sampling，过滤 `lookdev-qa.ts:129` 或 `CyberCreamLoft.tsx:459`，可见逐帧数组分配。
- **建议方向**：提供 `computeTurntableLightPositionInto(out: {x,y,z}, ...)` 或 `writeTurntableLightPosition(targetVec, ...)`，两处 `useFrame` 复用预分配 `Vector3`/scratch，或直接在调用点内联三角运算。

### P1-7 `VoiceWsClient` 旧 socket 的 `onclose` 未做身份守卫，可触发重复连接/误触 `onClose`

- **位置**：
  - `apps/client/src/live/voice-ws-client.ts:170-192`（`sock.onclose` 只在 `this.socket === sock` 时置空，但之后无论 `this.socket` 是否仍为该 socket，都会调用 `onClose` 并可能设置 `reconnectTimer` 调用 `openSocket()`）
  - `apps/client/src/live/voice-ws-client.ts:104-127`（`connect()`/`openSocket()` 不关闭/解绑旧的 `this.socket`，直接覆盖）
- **触发时序**：
  1. 某次连接握手/复用期间调用 `connect()` 再次打开新 socket（或重连定时器已排队时又手动连接），`this.socket` 指向新 sock，旧 sock 仍挂有 onclose。
  2. 旧 sock 以非 1000/4009（如 1006）关闭 → `onclose` 进入 `if (this.socket === sock)` 为 false，但继续调用 `onClose`、若未达上限则安排重连；重连回调 `openSocket()` 覆盖当前正常的新连接，导致双连接竞争/被服务端 4009 替换。
  3. 若 `onClose` 回调是 `VoiceSessionController` 的 4009/1000 停止逻辑之外的普通关闭，还可能错误触发 `onReconnectExhausted` → `stopCall`。
- **最小复现**：
  - 用 fake socket 实现：调用 `connect()` 两次得到 sock1/sock2；触发 sock1 的 `onclose({code:1006,reason:''})`；断言 `onClose` 被调用且 `reconnectTimer` 被设置（随后会创建第三个 socket）。
- **建议方向**：`onclose` 开头统一 `if (this.socket !== sock) return;`；`connect()/openSocket()` 先解绑并关闭旧 socket；重连回调里检查 socket 仍为占位/无活跃连接。

---

## P2 观察

### P2-1 mcp-host `httpServer.keepAliveTimeout = 0` 永不回收空闲 keep-alive 连接

- **位置**：`apps/mcp-host/src/mcp-server.ts:313`
- **说明**：Node 语义中 `keepAliveTimeout = 0` 禁用空闲超时，Brain `StreamableHttpMcpClient` 复用 keep-alive 连接会在无请求时长期保持 TCP socket（直到进程关闭 `closeAllConnections`）。不产生网络流量，但占用 fd，且容器内长期运行/多客户端复用时可能累积。
- **最小复现**：启动 host server，用一个 `http.Agent({ keepAlive: true })` 发起 `POST /mcp` 后空闲 60s，`server.getConnections` 仍为 1、连接保持 ESTABLISHED。
- **建议**：设置合理 `keepAliveTimeout`（如 5–65s）并让 headersTimeout 大于它。

### P2-2 `PiDurableSessionDriver.close()` 最终 flush 遇 `SQLITE_BUSY` 会在 close 后重新挂 retry 定时器

- **位置**：
  - `apps/mcp-host/src/durable-driver.ts:924-988`（`persistSession` catch `SQLITE_BUSY` 在 `retryAttempt=0` 时即使 `this.closed === true` 也会 `setTimeout` 并写入 `pendingPersistTimers`；入口判断 `(this.closed && retryAttempt > 0)` 放过了首次调用）
  - `apps/mcp-host/src/durable-driver.ts:1759-1793`（`close()` 先 `this.closed = true`、清空 `pendingPersistTimers`，随后对每个 pending session 调用 `persistSession(record, 0)`；若这里 busy 会重新创建定时器，且 `indexDb` 随后被关闭）
- **触发时序**：关闭时最后一次落盘遇到 `SQLITE_BUSY` → 新建 unref timer（10ms 后回调，因 `closed && retryAttempt>0` 直接 return，无持久化效果，但 `pendingPersistTimers` 已为空后仍留下一次定时器回调）。
- **最小复现**：mock `indexDb.prepare().run()` 在 close 的最终 flush 抛 `SQLITE_BUSY`，调用 `close()` 后 spy `setTimeout` 被调用、`pendingPersistTimers` 非空（随后 driver 已关闭）。
- **建议**：`persistSession` 在 `this.closed` 时直接不做 retry 调度（仅首次同步尝试或直接放弃），close 只同步 best-effort flush。

### P2-3 single-box 模式默认仍启用 Feishu WS 长连接（外部 SDK 心跳）

- **位置**：
  - `apps/gateway/src/main.ts:146-155`（`FEISHU_CONNECTION_MODE` 缺省回退 `'ws'`）
  - `apps/gateway/src/main.ts:177`（构造 `FeishuChannelAdapter(connectionMode: feishuConnectionMode)`）
  - `apps/gateway/src/main.ts:213-216`（仅 single-box 跳过 Telegram polling；没有对 Feishu ws 做等价处理/告警）
  - `apps/gateway/src/channels/feishu-adapter.ts:248-318`（启用后 `lark.WSClient.start` 维持长连接，SDK 内部重连/心跳由外部库管理）
- **说明**：若部署启用了 Feishu 且未显式设置 `FEISHU_CONNECTION_MODE=webhook`，即使 `NEEKO_SINGLE_BOX_MODE=true`，飞书 SDK 的 WS 长连接仍可能产生持续心跳/重连流量，影响 InstaBox 空闲休眠。属外部依赖行为，需要部署侧确认；建议单机休眠模式对 Feishu ws 给出显式告警或默认切 webhook。

### P2-4 客户端 15s `flushReadyRoomInteractions` 定时器在空闲时仍唤醒 JS 事件循环

- **位置**：`apps/client/src/App.tsx:776-778, 780-782`（组件生命周期内固定 15s interval，卸载清理正确）
- **说明**：`RoomInteractionAggregator.drainReady` 在 5 分钟无交互后返回空（`apps/client/src/live/room-interaction-aggregator.ts:84-88`），因此**不会**产生服务器流量，但浏览器标签页仍每 15s 唤醒一次；移动端耗电/后台定时器节流可观察。若浏览器被隐藏，现代浏览器会节流 timer，风险较低，列为观察。
- **最小复现**：DevTools Performance 录制 1 分钟空闲页面，观察每 15s 一次 timer 回调（无 fetch/WS 发送）。
- **建议**：隐藏页暂停该 interval，或仅在 `aggregator.hasPendingReady()` 时调度下一次 flush。

---

## 已核查未发现同类问题的路径（防重复排查）

1. **`SessionMonitor` 按需启停（M1.1）**：`apps/brain/src/main.ts:218-228, 332-341` 与 `apps/brain/src/session-monitor.ts:138-184`、`pollOnce` 的 `finally` 在活跃会话归零后 `stop()`；零活跃会话时 `isRunning() === false`，无空闲轮询定时器；`main.ts` shutdown 调用 `dispose()` 清理订阅和 timer。
2. **Brain tick / leaseGuard**：`apps/brain/src/main.ts:372-384` 在 cloud-sleep 模式关闭 2s tick；`apps/brain/src/brain-core.ts:491-509` 的 lease 续约 interval 只在 `flush()` 期间存在、`finally` 中 `stopLeaseGuard()` 清除；`flushTimer` 在 `enqueueEvent` 合并并在 shutdown 清理。cloud-sleep 模式仍残留的定时器是 P0-2 的 reconcile interval。
3. **Gateway 巡检/Telegram polling**：`apps/gateway/src/main.ts:416-426` 在 `singleBoxMode` 下不创建 `GatewayPatrolScheduler`；`213-216` 跳过 Telegram polling；`patrol-scheduler.ts:85-88` timer `unref` 且 `stop()` 清理（非单机模式）。Feishu ws 例外见 P2-3。
4. **Gateway `/ws` 与 `/ws/voice` 定时器清理**：客户端断开后 `gateway-server.ts:326-345, 262-264` 会停止心跳；`voice-ws-server.ts:208-268` 在替换/关闭/停止时清理心跳和 active entry（语义问题 P0-1/P0-3 已单列，非泄漏）。
5. **客户端语音 barge-in / 重连播放栅栏**：`apps/client/src/audio/turn-interrupt-bus.ts` 单调 `abortedUpToTurnId` + `minValidTurnId`；`apps/client/src/audio/voice-session-controller.ts:1194-1205, 1436-1450, 1539-1555` 与 `apps/client/public/worklets/voice-playback-processor.js:25-40, 82-125` 在 `voice.ready`/barge-in/换 turn 时递增 epoch、清空 ring buffer、丢弃 stale turn 进度；`VoiceAudioStitcher` 订阅 `turnBus` 中断/重置并清空 `pendingTtsChunks`/filler fetch（`voice-audio-stitcher.ts:240-250`）。本次未发现客户端旧 turn 音频泄漏，主要竞态位于服务端（P0-5/P0-6）与 `/ws` 快照（P0-4）。
6. **mcp-host `JobManager` / durable timeout / callback**：`job-manager.ts:770-783` 在任务结束 `finally` 清理 `ttlTimers` 与 abortController；`durable-driver.ts:1510-1535, 1700-1735, 1759-1767` 在完成/取消/关闭时清理 `timeoutTimer`；`callback-client.ts:63-123` 仅使用短 `sleep` 退避，无遗留 interval；`JobManager.close` 显式清空全部 `ttlTimers`（`job-manager.ts:512-526`）。

---

## 附：建议修复顺序（仅建议，未改代码）

1. **先修空闲休眠三条**：P0-1、P0-3、P0-2（改动面小，直接恢复 InstaBox 30 分钟自动休眠）。
2. **再修 `/ws` 快照一致性**：P0-4（版本号/按连接串行化快照，客户端拒绝旧快照）。
3. **收口语音并发与去重**：P0-5（per-socket 串行队列）→ P0-6（aborted turn 不 drain）→ P1-1（`taskId`/`eventId` 去重）→ P1-7。
4. **SQLite 原子化**：P1-2、P1-3（单事务封装）。
5. **零 GC 热路径**：P1-4、P1-5、P1-6（复用 scratch / out-param，补零分配回归单测）。
6. **P2 清理**：P2-1、P2-2、P2-3、P2-4 可随对应模块 issue 处理。
