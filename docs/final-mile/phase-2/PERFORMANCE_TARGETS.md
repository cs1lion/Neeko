# Neeko Phase 2 性能优化工作负载与目标定义（PERFORMANCE_TARGETS）

- **协议依据**：`12.16temp/02_PERFORMANCE_100X.md` §1 & §6
- **对照基线 Commit**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`（Phase 1 冻结基线，零生产代码修改）
- **核心口径声明**：严禁笼统宣称“整体快 100x”。对每条路径明确工作负载模型、冷/热态、输入规模、统计口径（p50/p95/p99 + 均值 + 离群值）以及**本地可控耗时 vs 外部 Provider 等待**的拆分边界。

---

## 1. 五大目标工作负载定义

| 编号 | 工作负载与系统路径 | 输入规模 / 并发 / 冷热态 | 关键测量指标 | 外部等待拆解 | 优化前基线 $B$（`f9eca7a`） | Phase 2 现实目标 $O$ 与挑战口径 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`W1`** | **高并发后台会话下的前台 `user_im` 响应开销**（`verify:chaos` C4，`GovernedBrain` + `FileMemoryStore` + `SqliteBrainStore`） | 4 路并发 `mcp_host` 突发流（100 事件）+ 20 轮串行前台 `user_im`；热态；stub 0ms LLM（纯本地可控开销） | `chat_p99_overhead_under_4_sessions_ms`（硬门禁 `<= 50ms`）、p50/p95/mean、`FileMemoryStore` I/O 调用次数 | 纯本地可控（0ms 外部 LLM） | `verify:chaos` 实测 **`50.02ms` / `80.49ms`（FAIL）**；3 轮 Profile p50 `31.66–32.45ms`、p99 **`34.99–58.77ms`**；每轮 16 次 FS 操作 | **必达**：`verify:chaos` 稳定 `PASS`（p99 `<= 35ms`），`FileMemoryStore` 读盘降为 `0` 次/轮，p50 降至 `< 15ms`（局部 I/O 调用减幅 > 80%，本地加速 `2–3x`） |
| **`W2`** | **生产态磁盘 WAL 双库 `SplitBrainStore` 快速回忆**（`queryFastMindEngine` 经 `SplitBrainStore` → `memory.sqlite`） | 1,000 与 5,000 情节 × 21 槽位 × 200 混合中英文/技术词查询（3 轮独立采样，前 20 次预热）；磁盘 WAL 热态 | p50 / p95 / p99 / max（ms）、QPS、`EXPLAIN QUERY PLAN` | 纯本地可控（0-LLM FastClock） | 5k 磁盘 WAL：p50 `1.95–2.05ms`、**p95 `46.71–49.43ms`、p99 `54.05–60.37ms`、max `72.39ms`**（超出 25ms 语音快回忆熔断阈值！） | **必达**：5k 磁盘 WAL p95 压回 `< 10ms`、p99 `< 15ms`（相对 2B MindMem 1,700ms 维持 `> 500x` 局部加速，磁盘尾延迟提速 **`4–10x`**） |
| **`W3`** | **客户端 60fps 渲染热路径与首屏产物包体**（`CyberCreamLoft.tsx` `useFrame` + `AvatarRuntime.step` + `@neeko/client build`） | 100,000 次光照坐标计算 + 30,000 帧 `AvatarRuntime.step`（V8 `--expose-gc`）；生产构建 `dist/assets/` 体积 | 单帧耗时（µs）、堆分配（bytes/iter）、最大 JS chunk 体积（KB） | 纯本地可控 | `CyberCreamLoft.tsx:483,493` 逐帧分配 `[x,y,z]`；`dist/assets/` 含 2 个超 900 KB 告警包（`index` `937.8 KB`、`r3f` `909.3 KB`） | **必达**：`CyberCreamLoft.tsx` 逐帧分配清零（`0` 数组分配）；消除 `>900 KB` chunk 体积警告 |
| **`W4`** | **全仓研发验证门禁耗时**（`pnpm typecheck` 与单测） | 12 workspace 包/应用 + `tsconfig.scripts.json` + `tsconfig.tests.json` | 端到端壁钟耗时（s）、单包独立耗时 | 纯本地可控 | 14 项独立 `tsc` 累计 **`163.1s`**（全仓 `pnpm typecheck` 冷跑约 `45–127s`） | 在不放松 `strict: true` 与类型覆盖前提下，引入并行/增量检查显著降低重复反馈延迟 |
| **`W5`** | **实时语音全双工端到端 TTFA（本地编排 + 外部 ASR/LLM/TTS）** | 真实中文语音 60 轮（见 `UET-03`）；冷/热态 | 拆分为 `local_orchestration_ms` 与 `external_provider_wait_ms` | **外部 Provider 主导**（`spark-x2.6-4b` TTFT p50 `1052.6ms`） | 离线编排 `eval:orchestration` p50 `6ms` / p95 `14ms`；外部 LLM TTFT p50 `1052.6ms`（端到端不可单靠本地代码达成 100x） | 诚实拆分本地与外部；真实端到端测量转交 `USER_EXECUTION_REQUIRED`（`UET-03`） |

---

## 2. 不可违背的语义与可靠性红线

1. **绝不放宽任何门禁阈值**：`chaos` C4 的 `<= 50ms`、`memory-suite` 的 `<= 5ms` 均保持原值。
2. **绝不牺牲崩溃持久性**：`atomicWriteFile` 的临时文件写入 + `handle.sync()` (`fsync`) + 原子 `rename` 语义必须 100% 保留。
3. **绝不引入陈旧脏读**：任何内存缓存必须是写入提交后更新（write-through after durable commit）且返回防御性副本（防调用方原地修改污染缓存），同时保持虚拟时钟滑动窗口剪枝语义严格等价。
4. **单变量推进与独立回滚**：每项优化（`OPT-1`, `OPT-2`, ...）独立成步，前后在完全相同输入下复测并记录 `OPTIMIZATION_LOG.md`。
