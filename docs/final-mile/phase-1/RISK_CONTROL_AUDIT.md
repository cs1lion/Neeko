# Neeko 风险控制与故障路径审计（RISK_CONTROL_AUDIT）

- **审计基线**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **审计方法**：对照 `12.16temp/01_PROVE_THE_SYSTEM.md` §4 的 11 类故障维度，对 2026-12-14 `docs/audit/flow-race-audit.md` 全部历史问题逐条源码复核，并叠加本轮本地实跑（`verify:chaos`、安全红队 `R01–R05`、集成测试）与代码深挖的新增发现。

---

## 1. 历史风险台账（`flow-race-audit.md`）在 `f9eca7a` 源码逐条核验

| 原编号 | 缺陷描述 | 当前状态 | `f9eca7a` 精确代码证据 | 备注 |
| :--- | :--- | :---: | :--- | :--- |
| `P0-1` | `/ws` 25s 常驻 ping 打断 30min 休眠 | **已关闭** | `apps/gateway/src/gateway-server.ts:145-148, 268-291`；`apps/gateway/src/main.ts:380-385` | 引入 `wsIdleTimeoutMs`（休眠模式默认 20min 按业务活跃关闭） |
| `P0-2` | cloud-sleep 每 5min 空转 reconcile | **已关闭** | `apps/brain/src/main.ts:426-458` | 改为 `RemoteTaskReconcileScheduler` 按活跃任务按需启停 |
| `P0-3` | 语音视觉帧 `0x02` 无限续命 `idleTimer` | **已关闭** | `apps/gateway/src/voice/voice-coordinator.ts:2210-2211`；`apps/client/src/audio/vision-capture.ts` | 仅 `0x01` 音频帧调用 `resetIdleTimer`；叠加 Change-Gate |
| `P0-4` | `/ws` 快照与增量 `seq` 竞争撕裂 | **已修复主路径（留溢出边界）** | `apps/gateway/src/gateway-server.ts:403-450, 545-549` | 先锚定 `baseSeq` 并缓冲增量，但见下表新增 `RISK-04` 缓冲上限截断 |
| `P0-5` | `VoiceWsServer` 每连接并发派发交错 | **已关闭** | `apps/gateway/src/voice/voice-ws-server.ts:134, 162-172` | 增加每连接 FIFO `entry.messageQueue` 串行链 |
| `P0-6` | 被中断轮次 `finally` 无条件 drain 后台队列 | **已关闭** | `apps/gateway/src/voice/voice-coordinator.ts:3700-3702` | 补齐 `activeOutputTurnId === turnId && !abortCtrl.aborted` 守卫 |
| `P1-1` | `voice.task_completed` 重试重复播报/IM 补发 | **已关闭** | `apps/gateway/src/voice/voice-coordinator.ts:1466-1469, 1516-1518` | 增加 `processedVoiceTaskIds` 去重与稳定 `taskId` 幂等键 |
| `P1-4` | `SegmentDurationTracker.step` 逐帧分配 | **已关闭** | `apps/client/src/engine/duration-aligner.ts:287-313` | 提供零分配 `stepInto` |
| `P1-5` | `AvatarRuntime` / `ActivityDirector` / `CameraAwareness` 逐帧分配 | **已关闭** | `apps/client/src/engine/activity-director.ts:285-365` | 改为预分配 scratch 与 `setLayer` |
| `P1-7` | `VoiceWsClient` 旧 socket `onclose` 误重连 | **已关闭** | `apps/client/src/live/voice-ws-client.ts:113-131, 189-192` | 增加 `this.socket !== sock` 身份守卫与旧 socket 解绑 |
| **`P1-2`** | **`need_approval` 三次独立写库留孤儿 `waiting_approval`** | **未关闭（高危）** | `apps/brain/src/remote-task-coordinator.ts:338-381` | **确认现网存在**，见 `RISK-01` |
| **`P1-3`** | **`submitTask` 双事务写 `remote_tasks` 与 `agent_sessions`** | **未关闭（中高危）** | `apps/brain/src/remote-task-coordinator.ts:183-184` | **确认现网存在**，见 `RISK-02` |
| **`P1-6`** | **`useFrame` 内 `computeTurntableLightPosition` 逐帧数组分配** | **回归未修净（中危）** | `apps/client/src/scene/CyberCreamLoft.tsx:483, 493` | `g7LayeredLighting` 与 `animeLayeredLighting` 两分支仍逐帧分配数组 |
| **`P2-1`** | `mcp-host` `httpServer.keepAliveTimeout = 0` | **未关闭（低危）** | `apps/mcp-host/src/mcp-server.ts:313` | 永不回收空闲 keep-alive TCP fd |
| **`P2-2`** | `PiDurableSessionDriver.close()` 遇 `SQLITE_BUSY` 挂 retry timer | **未关闭（低危）** | `apps/mcp-host/src/durable-driver.ts:1759-1793` | 关闭末次 flush 遇锁仍调度 10ms 定时器 |
| **`P2-3`** | `NEEKO_SINGLE_BOX_MODE=true` 下飞书默认 `ws` 长连接 | **未关闭（中危）** | `apps/gateway/src/main.ts:154-155, 213-216` | 未像 Telegram polling 那样自动禁用或强告警 |
| **`P2-4`** | 客户端 15s `flushReadyRoomInteractions` 定时器空闲唤醒 | **未关闭（低危）** | `apps/client/src/App.tsx:776-782` | 不发网络流量，仅本地事件循环周期唤醒 |

---

## 2. 11 类故障路径系统审计表

| 故障维度（协议 §4） | 预期不变量 | 现网机制与故障注入验证点 | 实测结果 / 残余缺口 | 风险分级 |
| :--- | :--- | :--- | :--- | :---: |
| 1. 重复事件与重复请求 | 同一 `event_id` / `idempotencyKey` / `requestId` / `taskId` 至多产生 1 次副作用 | Inbox `idempotencyKey` 唯一约束；飞书 10m 去重；MCP `requestId` 幂等；审批 SQL CAS；`processedVoiceTaskIds` 去重；`verify:chaos` `duplicate_side_effect_count == 0` | 确定性单测与 chaos PASS；**例外**：`SplitBrainStore` 跨三介质崩溃重放幂等未注入验证 | 中 |
| 2. 并发修改与竞争条件 | 单活 Brain 串行提交；单语音连接严格 FIFO；4 并发后台会话不阻塞前台 IM | `BrainCore` 串行 Promise 链 + Lease；`VoiceWsServer` FIFO 队列；`verify:chaos` C4（4 sessions + 20 `user_im`） | **实测 FAIL（`CONTRADICTED`）**：`verify:chaos` C4 两次测得 `50.02ms` 与 `80.49ms`（阈值 `<= 50ms`），系 `flush()` 批处理排空同批次 `mcp_host` 事件 + Windows NTFS 临时目录 I/O 抖动 + `samples=20` 取最大值叠加 | **高（阻塞项）** |
| 3. 超时、取消与迟到结果 | 迟到 TTS/LLM/prewarm/Dreaming 不得污染当前状态或覆盖新轮次 | `TurnInterruptBus` 单调 `turn_id`；`AbortController` 取消 prewarm/Dreaming；30s LLM 超时；MCP TTL 中止与进程组清理 | 单元测试与 `eval:golden` PASS；**未验证**：真实高抖动弱网下迟到音频包乱序 | 低 |
| 4. 执行成功但回执丢失 | 回调丢失时由 reconcile 兜底收敛，重试不产生重复播报 | `RemoteTaskReconcileScheduler` 轮询 `tasks.status`；`SerialReversePusher` 5xx 重试；`processedVoiceTaskIds` 去重 | `remote-task-e2e` 与单测 PASS；若 `need_approval` 首次写库在中间崩溃，重试会被行 338 静默丢弃（`RISK-01`） | **高** |
| 5. 部分成功、部分失败 | 复合状态写操作要么全部落盘，要么可安全重试自愈 | `RemoteTaskCoordinator`（`submitTask`、`handleNeedApprovalEvent`）；`SplitBrainStore`（Markdown + `memory.sqlite` + `brain.sqlite`） | **`CONTRADICTED`**：`RISK-01`（P1-2）与 `RISK-02`（P1-3）均存在确定性部分写入失败漏洞；`SplitBrainStore` 无跨库原子提交边界 | **高** |
| 6. 进程崩溃、服务重启 | 重启后未完成任务自动恢复且零重复副作用 | `mcp-host` 启动 `reconcileOnStartup()`；`PiDurableSessionDriver` SQLite 状态恢复；`verify:chaos` C1/C2 | 进程级回环 `crash_recovery_rate=1`、`approval_resume_success_rate=1`；真 Docker 容器 `SIGKILL` 重启未测（`UET-01`）；`P2-2` 关停遇锁残余 timer | 中 |
| 7. 网络断开与恢复 | `/ws` 与 `/ws/voice` 断线重连后状态最终一致，不产生双 socket | `LiveConnectionMachine` 指数退避 + `snapshot.request`；`VoiceWsClient` 身份守卫 | 主路径单测 PASS；**隐患 `RISK-04`**：`gateway-server.ts:545-549` 快照在途期间增量超出 `MAX_SNAPSHOT_BUFFERED_DELTAS` 静默丢弃，可能漏同步 | 中 |
| 8. 权限撤销或范围变化 | 敏感操作必经审批；污点数据永不升权；L4 安全核不可修改 | `DeferredApproval` 冻结参数快照；`BrowserActionPolicy` 3 级拦截；`self-evo-guard` L4 路径规范化；红队 `R01–R05` | 全部红队单测 PASS；**未验证**：生产运行中动态轮换 `NEEKO_INTERNAL_TOKEN` / `NEEKO_OWNER_TOKEN` 无热加载测试 | 低 |
| 9. 持久化失败、读写不一致 | 写入失败不静默腐蚀状态；分词索引与查询口径严格一致 | `atomic-fs.ts` 写临时文件后 rename；SQLite WAL 模式 | **`CONTRADICTED` (`RISK-05`)**：`apps/brain/src/fts-tokenizer.ts:102-107` 与 `packages/memory/src/storage/fts-tokenizer.ts:104-109` 截断顺序已发生漂移 | **中高** |
| 10. 队列积压、重试风暴与资源泄漏 | 30 分钟空闲零空转；无 FD/Timer/堆分配泄漏 | `wsIdleTimeoutMs`、按需 `SessionMonitor`/`ReconcileScheduler`、有界失败表 | **`CONTRADICTED` (`RISK-03`)**：`CyberCreamLoft.tsx:483,493` 逐帧堆分配；`P2-1` `keepAliveTimeout=0`；`P2-3` 单盒飞书默认 `ws`；真实 30min+ Soak 未测（`UET-04`） | 中 |
| 11. 子任务/委派任务生命周期异常 | 终态永不回退；未知 job 不误判终态；拒绝信号立即中止零多余回合 | `canTransitionRemoteTaskStatus`；`job_not_found_on_host` 非终态哨兵；`durable-driver` 直接拒绝中止测试 | 单测与集成 PASS；仍受 `RISK-01` / `RISK-02` 原子性缺口影响 | 中 |

---

## 3. 现网已证实高危缺陷复现档案（只审计，未修改生产代码）

- **`RISK-01`（P1-2，高危 · 产品缺陷）**：`apps/brain/src/remote-task-coordinator.ts:338-381`
  - **触发与复现**：stub `brainStore.createApproval` 抛错后投递 `need_approval`；第 344 行先提交 `status='waiting_approval'`，第 375 行抛错中止；重投同一 `need_approval` 时，第 338 行见 `existing.status === 'waiting_approval'` 直接 `return { applied: false }`。结果：任务永久卡在 `waiting_approval` 且无任何待办审批卡。
  - **建议动作**：在获批的正确性止血或 Phase 4/5 中，将“状态迁移 + 创建审批 + 回填 `approvalId`”合并入 `SqliteBrainStore` 单个 `runInTransaction`。
- **`RISK-02`（P1-3，中高危 · 产品缺陷）**：`apps/brain/src/remote-task-coordinator.ts:183-184`
  - **触发与复现**：在 `createRemoteTaskIdempotent` 成功后注入 `upsertAgentSession` 异常；结果：`remote_tasks` 存在记录但 `agent_sessions` 缺失，后续回调按 `jobId` 查不到 session 导致 HUD 投影失明。
  - **建议动作**：合并为单事务 `createRemoteTaskWithAgentSession`，并在 reconcile 路径补建缺失 session。
- **`RISK-03`（P1-6 回归，中危 · 热路径违背）**：`apps/client/src/scene/CyberCreamLoft.tsx:483, 493`
  - **触发与复现**：在 `g7LayeredLighting` 或 `animeLayeredLighting` 模式下运行 `useFrame`，每帧调用返回 `[x, y, z]` 新数组的 `computeTurntableLightPosition()`。
  - **建议动作**：改为 `computeTurntableLightPositionInto(fillLightRef.current.position, ...)`，并在 Phase 2/5 补齐零分配回归测试。
- **`RISK-04`（新增边界隐患，中危 · 状态同步）**：`apps/gateway/src/gateway-server.ts:545-549`
  - **触发与复现**：延迟 `getSnapshot()` 返回，期间并发广播超过 `MAX_SNAPSHOT_BUFFERED_DELTAS` 条增量；超额增量被静默丢弃，若后续无新消息触发客户端 gap 检测，HUD 状态永久缺失。
  - **建议动作**：缓冲溢出时标记 `overflowed = true`，快照发完后主动发 `resync_required` 或直接重发一次快照。
- **`RISK-05`（新增漂移缺陷，中高危 · 数据一致性）**：`apps/brain/src/fts-tokenizer.ts:102-107` vs `packages/memory/src/storage/fts-tokenizer.ts:104-109`
  - **触发与复现**：对含长中文句子 + 末尾 ASCII 专名（如 `C++`/`std::bad_alloc` 以外的英文符号）的查询，`memory` 版保留 ASCII 词项，而 `brain` 版被前 24 个 CJK 2-gram 截断。
  - **建议动作**：在 Phase 3 删除 `apps/brain/src/fts-tokenizer.ts`，统一复用 `@neeko/memory` 导出。
- **`RISK-06`（实测失败，高危 · 架构 + 评测环境叠加）**：`tests/eval/platform/suites/chaos-suite.ts:418-505`
  - **实测现象**：`pnpm verify:all` 与 `pnpm verify:chaos` 两次运行分别录得 `chat_p99_overhead_under_4_sessions_ms = 50.02ms` 与 `80.49ms`（门槛 `<= 50ms`，`baselines/main.json` 为 `48ms`）。
  - **归因拆解**：产品侧 `BrainCore.flush()` 一次按 `maxBatchSize` 排空队列使前台 `user_im` 等待同批次 `mcp_host` 事件处理；叠加 `FileMemoryStore` 落在 Windows NTFS 临时盘的单次原子写入尖峰，以及 `samples=20` 下 p99 等价于最大值。需在 Phase 2 先做延迟 Profile 拆解再优化。
