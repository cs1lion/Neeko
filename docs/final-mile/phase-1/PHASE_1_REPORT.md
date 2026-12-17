# Neeko Final Mile 阶段 1 总报告（PHASE_1_REPORT）

- **报告版本**：v1.0（Phase 1 — Prove the System）
- **绑定代码基线**：仓库 `D:\Neeko-project`（`neeko-monorepo`）· 分支 `main` · HEAD `f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **工作树状态**：`modified=0`，`untracked=6`（仅协议源目录 `12.16temp/`，SHA-256 已全部登记；Phase 1 全程 **0 行生产代码修改**）
- **本地运行环境**：Windows NT `10.0.26300.0` · AMD Ryzen 7 8845H · 31.31 GB RAM · Node `v22.24.0` · pnpm `11.21.0` · git `2.56.1.windows.2`
- **原始实跑证据目录**：`.eval-results/phase-1/`（涵盖全仓 183 个 Vitest 测试文件 / 1,054 用例切片日志及 14 项门禁/评测日志）

---

## 阶段门禁结论：`PASS WITH GAPS`（带明确缺口与反例通过，具备进入 Phase 2 条件，但不可直接宣称生产就绪）

**判定依据**：
1. **为何不是 `BLOCKED`**：Stage 1 协议要求的全部 9 份审计与设计交付物已完整落盘于 `docs/final-mile/phase-1/`；全仓 183 个跟踪测试文件（1,054 用例）、`typecheck`、`lint:arch`（14/14）、`ci:hygiene`、`capabilities:check`（v2.4.0）、`eval:l1`（6/6）、`eval:l2`、`eval:golden`（29/29）、`eval:orchestration`、`verify:closure`（6 幕 / 73 检查全过）及 `eval-memory-l3 --dry-run` 均在 `f9eca7a` 上新鲜实跑通过；进入 Phase 2（性能优化）所需的核心确定性基线已建立。
2. **为何不是无条件 `PASS`**：实跑揭露了 `docs/CURRENT_STATE.md` 未记录的硬门禁失败（`verify:all` / `verify:chaos` C4 并发延迟两次测得 `50.02ms` 与 `80.49ms`，超过 `<= 50ms` 阈值），同时源码审计坐实了 2 处远程任务非原子写缺陷（`P1-2` / `P1-3`）、`fts-tokenizer.ts` 双份实现漂移、`CyberCreamLoft.tsx` `useFrame` 逐帧数组分配回归、AST 架构护栏漏扫 2 个包/应用，以及 6 项必须由用户外部执行的真容器/真机/独立强裁判/长稳验证缺口（`UET-01`–`UET-06`）。

---

## 协议 §10 必答八问

### 1. 当前真实系统是什么？
Neeko 是一个采用 Node 22+ / TypeScript `strict: true` 构建的 **12 模块 Monorepo**（6 个核心包 `protocol`、`memory`、`live2d`、`rendering-core`、`vrm-adapter`、`telemetry` + 6 个应用 `brain`、`gateway`、`mcp-host`、`client`、`rendering-lab`、`showcase`）。运行时采用“公网无状态边缘（`apps/gateway`）+ 单活常驻认知核心（`apps/brain`，管理 `brain.sqlite`、`memory.sqlite` 与 `FileMemoryStore` 三存储）+ 移动优先 3D VRM / 2D Live2D 热切换双 WebSocket 客户端（`apps/client`）+ 物理三域隔离远程执行主机（`apps/mcp-host`）”架构，并已合入 Fast Brain v2 语音全双工加速链路（视觉 Change-Gate、SSE 提前派发工具、0ms 即时指令、350ms 半句只读预热及托管快决策适配器）。详见 `ACTUAL_ARCHITECTURE.md`。

### 2. 设计架构与实际实现有哪些差异？
共识别 **8 项架构/文档/护栏漂移（`DRIFT-01`–`DRIFT-08`）**：
- `docs/ARCHITECTURE.md` 仍停留在旧 7 模块清单，漏记 `live2d`、`rendering-core`、`vrm-adapter`、`rendering-lab`、`showcase` 及 `SplitBrainStore` / `SelfEvoOrchestrator` / Fast Brain v2；
- `docs/ROADMAP.md:13` 仍写“拒绝 Live2D”，与主干已合入的 M8.4/M8.5 `@neeko/live2d` 及 2D↔3D 热切换直接冲突；
- `apps/brain/src/fts-tokenizer.ts` 与 `packages/memory/src/storage/fts-tokenizer.ts` 已发生真实逻辑漂移（ASCII 专名与 CJK 2-gram 截断顺序相反）；
- `tests/architecture/invariants.test.ts` 的 `WORKSPACE_PACKAGE_DIRS` 漏扫 `packages/live2d` 与 `apps/showcase`；
- `apps/gateway/src/main.ts` 在 `NEEKO_SINGLE_BOX_MODE=true` 下仅跳过 Telegram polling，飞书缺省仍回退至 `ws` 长连接，与单盒休眠设计存在隐性冲突；
- `docs/CURRENT_STATE.md` 声称 `verify:all 5/5 PASS`，与本机两次实跑 `chaos` 失败矛盾；
- `apps/client/vite.config.ts:11` 与 `package.json:46` 仍含 `D:/` 本机硬编码路径。

### 3. 哪些核心链路已端到端验证？
- **确定性进程回环（`INTEGRATION_VERIFIED`）**：IM 偏好改口与多通道回复（`LOOP-01`）、全双工语音流式标签解析/barge-in/预热复用与声画同步（`LOOP-02`）、静默进房 0ms 体感预热（`LOOP-03`）、远程 MCP 任务提交/审批/HMAC 回调与终态播报（`LOOP-04`）、夜间 Dreaming 污点隔离（`LOOP-05`）及遥测数值脱敏（`LOOP-06`）均已通过 `verify:closure`（6 幕 / 73 检查全过）与 5 套跨应用集成测试（`tests/integration/*`）。
- **未完全闭合**：所有上述端到端验证均基于内存/本地回环与确定性 Stub ASR/TTS/LLM，真实商业媒体流、真 Docker 容器与真云 30 分钟+ 挂机尚未端到端闭环。

### 4. 哪些产品主张已有真实效果证据？
- **局部已有强对比量化支撑**：在 `spark-x2.6-4b` 盲评基准上，Neeko MindMem（`FastOnly` 91.7% / `ActiveMind` 93.3%）在 30 条 SMR 探针上显著超越无记忆基线（56.7%）与朴素 FTS Top-5 RAG（76.7%），证明结构化槽位 + 取代覆盖 + 上下文膜机制在已知场景集上有效；FastClock 5,000 情节检索 p95 稳定在 `2.54–3.18ms`（较 2B MindMem 1,700ms 提速超 500x）。
- **仍缺无偏产品效果证明**：上述评测存在同模型裁判（`judgeIndependentConfig=no`）且未运行 20 条 `holdout` 探针；语音 84 场景压测 Rubric 通过率仅 `67.9%`；跨多日真实人格体感与自进化增益尚无真实用户/线上效果数据。

### 5. 哪些只是实现或测试通过？
- Fast Brain v2 P1 托管快决策适配器（`GeminiDecisionProvider` / `OpenAiDecisionsProvider`）与自适应 VAD 端点收窄（`voice.vad.endpoint_hint`）：仅 `UNIT_VERIFIED`，零真实中文语音样本校准；
- 3D↔2D 热切换（M8.5）与前端交互改版（`d93ae4d`）：仅 `UNIT_VERIFIED`，无真机渲染与 UI 自动化回归；
- 自进化编排器（`SelfEvoOrchestrator`）：安全防火墙与 L4 守卫已通过 redteam 测试，但完整提案→开 PR→指标提升链路仅在 `HarnessPorts` 内存桩上运行；
- M6.2 Docker Compose 三域物理隔离：配置文件与单测就绪，当前代码真实容器构建与重启恢复尚未跑通。

### 6. 最危险的反例和发布阻塞项是什么？
1. **全仓门禁失败反例（`GAP-01`）**：`pnpm verify:all` / `pnpm verify:chaos` 在 `C4:concurrency_non_blocking` 上连续两次失败（`chat_p99_overhead_under_4_sessions_ms = 50.02ms` 与 `80.49ms` > `50ms`），暴露了并发后台会话下 `BrainCore.flush()` 批处理排空与磁盘 I/O 对前台 `user_im` 的尾延迟冲击。
2. **远程任务数据一致性反例（`GAP-02` / `GAP-03`）**：`remote-task-coordinator.ts:338-381`（`need_approval` 三步独立写库，中间崩溃留永久孤儿 `waiting_approval`）与 `183-184`（`submitTask` 双事务写任务与会话）。
3. **分词器语义分裂反例（`GAP-04`）**：`apps/brain/src/fts-tokenizer.ts` 与 `packages/memory/src/storage/fts-tokenizer.ts` 已漂移，混合中英文长查询召回结果不一致。
4. **反事实共同经历顺从与动作单一性（`GAP-06` / `GAP-07`）**：L3 `SMR-015`（0/2）顺从编造未发生经历；语音压测 `monotony_motion` 达 54/84。
5. **发布阻塞外部验证缺口**：M6.2 真容器恢复（`UET-01`）、L3 独立强裁判 holdout 验证（`UET-02`）、真机中文语音延迟与安全校准（`UET-03`）及云端 30 分钟+ 空闲休眠 Soak（`UET-04`）。

### 7. 哪些长时间实验需要用户转交执行？
已在 `USER_EXECUTION_TASKS.md` 中编写完整 10 要素独立任务单，均标注 `USER_EXECUTION_REQUIRED`：
- **`UET-01`**：M6.2 远程 MCP Host 真容器物理隔离与 `SIGKILL` 重启恢复烟测（15–30 分钟，$0）
- **`UET-02`**：Neeko-Mem L3 独立强裁判全量 50 探针（30 dev + 20 holdout，3 repeats）四臂评测（30–60 分钟，$1.5–$5）
- **`UET-03`**：Fast Brain v2 P1 真实中文语音与托管快决策校准 + iOS `390×844` 真机验测（30–60 分钟，¥1–¥5）
- **`UET-04`**：InstaBox 云端单盒 45 分钟空闲休眠与长稳 Soak 测试（45–90 分钟，< $0.05）
- **`UET-05`**：G7/G8 角色渲染 QA 基准重捕与 `qa-gate` 正式门禁归档（15–30 分钟，$0）
- **`UET-06`**：大规模 Property Fuzz（10,000+ runs）与定向变异测试（45–120 分钟，$0，Phase 4/5 预备）

### 8. 进入性能优化（Phase 2）前必须补齐哪些基线？
1. **已就绪基线**：记忆 L1/L2 延迟基线（`eval-l1.log`、`bench-mindmem.log`）、声画编排时序基线（`eval-orchestration.log`）以及本次捕获的 `chaos` C4 失败基线（`50.02ms / 80.49ms`）。
2. **Phase 2 启动首步必须补齐的 3 项微基准**：
   - 真实磁盘 WAL 模式下 `SplitBrainStore`（`brain.sqlite` + `memory.sqlite`）双库 `fast-recall` p50/p95/p99 基线；
   - 全仓 `pnpm typecheck` 与 `pnpm test:unit` 各包耗时分项 Profile（$B$ 基线）；
   - `@neeko/client build` 各 chunk 体积明细及 `CyberCreamLoft.tsx:483,493` 修复前单帧堆分配基线。

---

## 阶段 1 交付物清单核验（`docs/final-mile/phase-1/`）

1. `ACTUAL_ARCHITECTURE.md` — 已生成
2. `CLAIM_EVIDENCE_MATRIX.md` — 已生成
3. `END_TO_END_CLOSURE.md` — 已生成
4. `RISK_CONTROL_AUDIT.md` — 已生成
5. `EVAL_BENCHMARK_AUDIT.md` — 已生成
6. `PRODUCT_EXPERIMENT_CATALOG.md` — 已生成
7. `USER_EXECUTION_TASKS.md` — 已生成
8. `PROOF_GAPS.md` — 已生成
9. `PHASE_1_REPORT.md` — 已生成

---

## 下一步审批建议

请审阅 `docs/final-mile/phase-1/` 下全部 9 份交付报告及上述 `PASS WITH GAPS` 门禁结论。批准后建议按以下路径推进：
- **并行交由你按需执行**：`UET-01` 至 `UET-05` 外部/长时实验任务单；
- **Agent 进入 Phase 2（`02_PERFORMANCE_100X.md`）**：以 `chaos` C4 并发延迟（`50.02ms -> ≤ 35ms`）、`SplitBrainStore` 磁盘 WAL 查询、客户端 `useFrame` 零分配与构建/单测提速为靶点，先采集分项 Profile 基线，再逐项小步实施可回滚的单变量优化与等价性验证。
