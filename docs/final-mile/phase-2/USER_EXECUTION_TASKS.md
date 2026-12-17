# Phase 2 需用户转交执行的长时间 / 外部性能任务单（USER_EXECUTION_TASKS）

- **状态标记**：`USER_EXECUTION_REQUIRED`（遵循 `12.16temp/02_PERFORMANCE_100X.md` §7，长时间 soak、跨 OS 容器验证与真实商业 Provider 延迟/成本测试不得由 Agent 擅自启动）
- **绑定基线**：在 Phase 2 保留优化（`OPT-1` + `OPT-3` + `OPT-4` + `OPT-5` + `OPT-6`）提交后的工作树上执行
- **产物目录**：`.eval-results/user-handoff/<P2-UET-ID>/`（严禁写入任何真实 API Key / Token）

---

## P2-UET-01（已降级为可选确认）：Linux ext4 / 容器环境下 `verify:chaos` C4 跨文件系统对照基准

1. **假设与目的**：`OPT-6`（方案 A，`hot_state.sqlite` WAL 热写 + 检查点导出 JSON）已在 Windows NTFS 上将 C4 `chat_p99_overhead_under_4_sessions_ms` 压至 `8.59–23.94ms`（连续 3 轮 + `verify:all` 全绿）。本任务单降级为可选的 Linux ext4 生产环境基线确认。
2. **需要转交原因与预估资源**：需本地 Docker Desktop 或 InstaBox Linux 实例；耗时 **10–15 分钟**，费用 **$0.00**。
3. **启动命令**：
   ```bash
   mkdir -p .eval-results/user-handoff/P2-UET-01
   # 在 Linux 容器或 InstaBox 上拉取当前分支后连续跑 5 轮 verify:chaos
   for i in 1 2 3 4 5; do
     pnpm verify:chaos 2>&1 | tee ".eval-results/user-handoff/P2-UET-01/linux-chaos-r${i}.log"
   done
   ```
4. **采集内容与通过标准**：采集 5 轮 `chat_p99_overhead_under_4_sessions_ms` 与完整退出码；若 Linux ext4 上 5/5 稳定 `<= 25ms`，即证实 C4 仅受 Windows NTFS 双文件 `fsync` 拖累；若仍 `> 35ms`，则启动“将 `mood_state` / `past_messages` 热写并入 SQLite WAL”设计决策（见 `PHASE_2_REPORT.md`）。
5. **停止与清理**：运行完成后删除临时容器即可，无需保留容器卷。

---

## P2-UET-02：真实商业语音 Provider（ASR + Fast Brain v2 + LLM + TTS）端到端 TTFA 拆解对照

1. **假设与目的**：承接 Phase 1 `UET-03` / `EXP-02`，在真实商业 ASR（Paraformer）、托管快决策（`GeminiDecisionProvider`）与 TTS（MiniMax/Fish）下，严格拆分 `local_orchestration_ms` 与 `external_provider_wait_ms`，量化 Phase 2 本地优化（`OPT-1` + `OPT-3`）在真实端到端 TTFA 中的真实占比。
2. **需要转交原因与预估资源**：依赖真实麦克风、商业 API Key 与计费额度；耗时 **30–60 分钟**，费用 **¥1–¥5**（受 `NEEKO_VOICE_MONTHLY_BUDGET_CNY` 护栏保护）。
3. **环境变量名称（勿填密钥）**：`NEEKO_FAST_DECISION_PROVIDER`、`NEEKO_VOICE_ADAPTIVE_ENDPOINT`、`GEMINI_API_KEY`、`DASHSCOPE_API_KEY`、`MINIMAX_API_KEY`（或 `FISH_API_KEY`）、`NEEKO_VOICE_MONTHLY_BUDGET_CNY`。
4. **启动与采集**：同 Phase 1 `UET-03` 启动 `pnpm dev:live` 完成 60 轮中文语音交互，回传 OTel JSONL 轨迹与 `pnpm telemetry:digest` 输出至 `.eval-results/user-handoff/P2-UET-02/`。
5. **安全停止**：`Ctrl+C` 停止服务并恢复 `NEEKO_FAST_DECISION_PROVIDER=rules`。

---

## P2-UET-03：长时间高负载内存与磁盘 WAL 增长 Soak（60 分钟 / 50k 情节规模）

1. **假设与目的**：验证 `OPT-1`（`FileMemoryStore` 写透缓存与 `knownDirs` 上限 256）与 `OPT-3`（SQLite 16MB 页缓存 + 64MB `mmap_size`）在 60 分钟持续读写、50,000 情节增长下无 RSS 单调泄漏、无 WAL 文件失控膨胀。
2. **需要转交原因与预估资源**：持续运行 **60 分钟**，占用约 150 MB 临时磁盘空间，费用 **$0.00**。
3. **采集与通过标准**：每分钟记录 `process.memoryUsage().rss`、`heapUsed`、`memory.sqlite-wal` 字节数及 50k 规模下 `fast-recall` p95/p99；要求末尾 30 分钟 RSS 增长斜率趋近于 0 且 50k 情节 `fast-recall` p95 保持 `< 25ms`。
4. **安全停止与清理**：`Ctrl+C` 终止并清理临时数据目录。
