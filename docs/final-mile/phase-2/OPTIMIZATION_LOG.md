# Neeko Phase 2 单变量优化实施日志（OPTIMIZATION_LOG）

- **协议依据**：`12.16temp/02_PERFORMANCE_100X.md` §4（一次只引入一类可测量变化、保留优化前基准、不牺牲一致性与持久性、诚实记录回滚项）
- **基线 Commit**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **本阶段工作树变更状态**：当前所有保留优化（`OPT-1`、`OPT-3`、`OPT-4a/4b`、`OPT-5`、`OPT-6`）已就位并完成全量回归（共修改 11 个跟踪文件、新增 1 个脚本 `scripts/ci/run-typecheck.mjs`）

---

## 优化项总览（6 项实施：5 项保留 / 1 项回滚）

| 编号 | 目标工作负载 | 状态 | 改动文件 | 基线 $B$ | 优化后 $O$ | 局部加速比 $B/O$ | 语义与持久性影响 |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- | :--- |
| **`OPT-1`** | `W1`（`FileMemoryStore` 读盘与原子写 syscall） | **保留** | `packages/memory/src/atomic-fs.ts`<br>`packages/memory/src/memory-store.ts` | 20 轮 `user_im` 读盘合计 `~250 ms`（`listPastMessages` `47.52ms`、`loadMoodState` `49.11ms`、`listUserNoteIndex` `23.02ms`） | 读盘合计 `~15 ms`（`listPastMessages` `1.23ms`、`loadMoodState` `2.93ms`、`listUserNoteIndex` `0.84ms`） | 读路径 **`7.7x – 38.6x`**（综合 **`~16.7x`**） | **零降级**：100% 保留 `handle.sync()` + 原子 `rename`；缓存仅在落盘成功后 write-through，读返回防御性克隆并保持虚拟时钟滑动窗口剪枝 |
| **`OPT-2`** | `W1`（并行 `outbox` 与 `mood_state` 写盘） | **已回滚** | `apps/brain/src/governed-brain.ts`（已 `git checkout` 还原） | 3 轮并发 p50 `31.66–32.45ms`、p95 `34.27–36.63ms`、p99 `34.99–58.77ms` | p50 降至 `21.15–26.20ms`，但 p95 恶化至 `42.90–62.44ms`、p99 恶化至 **`61.37–86.07ms`** | **尾延迟退化**（NTFS 目录锁竞争） | 已完整回滚；避免引入局部失败下的双写异常语义分叉 |
| **`OPT-3`** | `W2`（5k 情节磁盘 WAL `SplitBrainStore` 快速回忆） | **保留** | `packages/memory/src/storage/sqlite-repo.ts`<br>`packages/memory/src/storage/migrate-from-brain.ts` | 5k 磁盘 WAL 3 轮：p95 `46.71–49.43ms`、p99 `54.05–60.37ms`、mean `9.17–9.57ms`、max `72.39ms`、QPS `104–109` | 5k 磁盘 WAL 3 轮：p95 **`7.79–7.95ms`**、p99 **`8.46–8.70ms`**、mean **`2.22–2.34ms`**、max **`8.69–11.50ms`**、QPS **`427–451`** | p95 **`6.0x–6.2x`**<br>p99 **`6.4x–7.0x`**<br>QPS **`4.1x`** | **100% 语义等价**：锁定 `episodes_fts.rowid === episodes.seq` + CTE 延迟回表 + `PRAGMA temp_store=MEMORY / cache_size=-16384 / mmap_size=64MB`；旧库打开自动单次对齐自愈；排序与 Top IDs 完全一致 |
| **`OPT-4a`** | `W3`（客户端 `useFrame` 逐帧堆分配） | **保留** | `apps/client/src/scene/CyberCreamLoft.tsx`<br>`apps/client/src/engine/__tests__/m8-zero-alloc.test.ts` | `CyberCreamLoft.tsx:483,493` 每帧分配 `[x, y, z]` 三元组（违反 `P1-6` 零分配红线） | 切换至 `computeTurntableLightPositionInto`，逐帧数组分配 **`0`**，并加静态回归守护测试 | 帧热路径数组分配 **`∞`（清零）** | 数学坐标完全一致（`m8-zero-alloc.test.ts` 10 位小数精度校验 PASS） |
| **`OPT-4b`** | `W3`（Vite 8 Rolldown 客户端首屏分包） | **保留** | `apps/client/vite.config.ts` | `index` `960.14 kB` + `r3f` `931.09 kB`（双 `>900 kB` 告警），`vite build` `3.56s` | 最大 chunk `three-core` `743.88 kB`、`index` **`652.73 kB`**（`-32.0%`）、`r3f` **`167.25 kB`**（`-82.0%`）、`vrm` `149.94 kB`，**零警告**，`vite build` **`2.12s`** | 构建耗时 **`1.68x`**；主包减容 **`-32.0%`** | `no-otel.test.ts` 3/3 PASS，生产产物零 `@opentelemetry` 渗入 |
| **`OPT-5`** | `W4`（全仓 14 项 `pnpm typecheck` 门禁） | **保留** | `package.json`<br>`scripts/ci/run-typecheck.mjs` | 串行 `pnpm -r typecheck && scripts && tests`：**`85,095 ms`**（`47.08s + 19.28s + 18.74s`） | 并行 14 项 `tsc --noEmit`（LPT 调度，`concurrency=8`）：OPT-6 后复测 **`28,022 ms`**（历史 `37.67–48.99s`） | **`1.74x – 3.04x`** | 零依赖 Node 脚本；保持全部 `tsconfig` `strict: true` 与报错退出码；注入 `TS2322` 实测 6/14 受影响目标全部检出（`exit=1`） |
| **`OPT-6`** | `W1`（`verify:chaos` C4 高频 `mood_state` / `past_messages` 热写） | **保留** | `packages/memory/src/memory-store.ts`<br>`packages/memory/src/atomic-fs.ts`<br>`packages/memory/src/dreaming.ts`<br>`apps/brain/src/brain-core.ts`<br>`packages/memory/src/__tests__/memory.test.ts` | Windows NTFS 2× `fsync+rename` 导致 C4 `chat_p99_overhead_under_4_sessions_ms` = `50.02–80.49 ms`（OPT-1 后 `58.27 ms`，超 `<= 50ms` 红线） | 迁入 `hot_state.sqlite` WAL（`PRAGMA synchronous = NORMAL`）热写 + `close()` / Dreaming 检查点导出 JSON：连续 3 轮 `verify:chaos` **`15.99 / 23.94 / 21.02 ms`**，`verify:all` 中 **`8.59 ms`** | **`2.4x – 6.8x`**（`58.27ms -> 8.59–23.94ms`） | **零持久性降级**：WAL 事务崩溃安全，未调用 `close()` 重启可完整恢复；优雅退出与夜间 Dreaming 仍导出人类可读 `mood_state.json` / `past_messages.json` 快照（新增单测守护） |

---

## 逐项变更细节与风险评估

### OPT-1：`FileMemoryStore` 写透缓存与 `atomicWriteFile` 冗余系统调用消除（保留）
- **改动点**：
  1. `packages/memory/src/atomic-fs.ts`：引入有界目录集合 `knownDirs`（上限 256，防泄漏）跳过重复 `fs.mkdir`，抽取 `openTempFile()` 在 `ENOENT` 时自动重建目录；仅在 `rename` 失败分支才执行 `fs.unlink(tmpPath)`；`removeTreeRobust` 清理 `knownDirs`。
  2. `packages/memory/src/memory-store.ts`：为 `user_rules.md`、`user_notes/_index.json`、`past_messages.json`、`mood_state.json`、`dreaming_state.json` 及 `diary/` 日期列表添加写透缓存；所有读方法返回 `structuredClone` 或浅拷贝，暴露 `invalidateCache()`；`init()` 5 路初始化改为 `Promise.all`。
- **成本转移与风险检查**：常驻内存增量 `< 200 KB`（受 `maxPastMessages=100`、`maxTrackedEventIds=500` 边界约束）；若同一目录存在外部进程并发修改 JSON 文件，需调用 `invalidateCache()`（当前架构由单活 `apps/brain` 独占写入，契约成立）。
- **原始证据**：`.eval-results/phase-2/profile-c4-opt1.json`、`.eval-results/phase-2/opt1-memory-tests.log`、`.eval-results/phase-2/opt1-brain-part{1,2}.log`。

### OPT-2：`handleUserImEvent` 双文件并行写入（已回滚）
- **改动点与回滚原因**：曾尝试将 `outboxDispatcher.dispatch`（写 `past_messages.json`）与 `saveMoodState`（写 `mood_state.json`）通过 `Promise.all` 并行。实测显示虽在微基准与 `p50` 带来收益，但在 Windows NTFS 同目录并发 `FlushFileBuffers + rename` 下引发目录元数据锁争抢，导致 `profile-c4` p99 反而从 `35–59ms` 恶化至 `61–86ms`（`verify:chaos` 测得 `85.68ms / 52.28ms`）。按稳定性优先原则，通过 `git checkout -- apps/brain/src/governed-brain.ts` 完整回滚。
- **原始证据**：`.eval-results/phase-2/profile-c4-opt2.json`、`.eval-results/phase-2/opt2-chaos-r{1,2}.log`。

### OPT-3：`SqliteMemoryRepository` FTS5 整数主键对齐 + 延迟回表 + SQLite PRAGMA（保留）
- **改动点**：
  1. `packages/memory/src/storage/sqlite-repo.ts`：`init()` 新增 `PRAGMA temp_store = MEMORY`、`PRAGMA cache_size = -16384`（16 MB）及磁盘库 `PRAGMA mmap_size = 67108864`（64 MB）；`appendEpisode` 与 `rebuildEpisodesFts` 显式写入 `episodes_fts(rowid, episode_id, search_tokens)` 使 `rowid === episodes.seq`；`migrateSchema` 启动时执行 `SELECT 1 ... LIMIT 1` 检查未对齐旧库并自动单次重建自愈；`searchEpisodesFts` 改写为 CTE 延迟回表（先在 `episodes_fts JOIN episodes ON e.seq = episodes_fts.rowid` 上仅取 `_seq, _rank` 排序截断，再按主键取全列）。
  2. `packages/memory/src/storage/migrate-from-brain.ts`：迁移重建 FTS5 时同步显式写入 `rowid = ep.seq`。
- **成本转移与风险检查**：每实例 SQLite 页缓存上限从 2 MB 升至 16 MB（对 32 GB 宿主机与 1–2 GB 云微虚拟机完全安全）；Schema 与 `inspectPragmas()` 接口零破坏，可随时直接回滚。
- **原始证据**：`.eval-results/phase-2/bench-split-brain-opt3.json`、`.eval-results/phase-2/opt3-memory-tests.log`。

### OPT-4：`CyberCreamLoft.tsx` 零分配与 Vite 8 Rolldown 精细分包（保留）
- **改动点**：
  1. `apps/client/src/scene/CyberCreamLoft.tsx`：L483 / L493 切换至 `computeTurntableLightPositionInto(fillLightRef.current.position, ...)`，删除分配版函数导入。
  2. `apps/client/src/engine/__tests__/m8-zero-alloc.test.ts`：新增 `P1-6` 源码级防回归断言。
  3. `apps/client/vite.config.ts`：替换旧 `rollupOptions.output.manualChunks` 为 Vite 8 原生 `rolldownOptions.output.codeSplitting`（`includeDependenciesRecursively: false`，明确划分 `vrm`、`three-addons`、`three-core`、`r3f`、`react-vendor`、`protocol-vendor`）。
- **原始证据**：`.eval-results/phase-2/reg-client-vite-build.log`、`.eval-results/phase-2/reg-client-zero-alloc-no-otel.log`。

### OPT-5：全仓 `typecheck` 并行调度器（保留）
- **改动点**：新增零外部依赖 `scripts/ci/run-typecheck.mjs`，将 `package.json` 的 `typecheck` 切为 `node scripts/ci/run-typecheck.mjs`，按最慢优先顺序以 `min(8, CPU)` 并发直接运行全部 14 个 `tsc -p <tsconfig> --noEmit`（可通过 `NEEKO_TYPECHECK_CONCURRENCY` 在低内存 CI 环境下限流）。
- **成本转移与风险检查**：瞬时多核 CPU 利用率提升换取壁钟减半；在 2 核 GitHub Actions runner 上 `os.availableParallelism()` 自动降为 `2`，不会导致 OOM。
- **原始证据**：`.eval-results/phase-2/opt5-pnpm-r-before.log`、`.eval-results/phase-2/opt5-typecheck-after-r{1,2}.log`、`.eval-results/phase-2/opt5-typecheck-err-equiv.log`。

### OPT-6：`hot_state.sqlite` WAL 热写 + 检查点导出 JSON（方案 A，保留）
- **改动点**：
  1. `packages/memory/src/memory-store.ts`：引入同目录 `hot_state.sqlite`（`PRAGMA journal_mode = WAL`、`PRAGMA synchronous = NORMAL`）承载每轮高频写入的 `mood_state` 与 `past_messages`；保留启动时从既有 JSON 平滑迁入兼容，新增 `exportHotStateSnapshots()` 与 `close()` 在优雅退出时原子落盘人类可读 JSON 快照。
  2. `packages/memory/src/dreaming.ts`：`runNightlyDreaming` 步骤 4 在衰减 `mood_state` 后调用 `exportHotStateSnapshots()` 刷出每日检查点快照。
  3. `apps/brain/src/brain-core.ts`：`AlwaysOnBrain.stop()` 增加 `await this.memoryStore.close()` 确保停机导出快照并释放 SQLite 句柄。
  4. `packages/memory/src/atomic-fs.ts`：补强 SQLite 句柄关闭与目录清理鲁棒性。
  5. `packages/memory/src/__tests__/memory.test.ts`：新增跨异常重启（不调 `close()`）WAL 恢复与优雅退出 JSON 快照导出单测。
- **成本转移与风险检查**：每个 `FileMemoryStore` 根目录新增轻量 `hot_state.sqlite`（`< 64 KB`）；未优雅退出时 `past_messages.json` / `mood_state.json` 滞后至最近一次检查点，但重启时由 `hot_state.sqlite` 作为权威热状态恢复，不丢失任何已提交轮次。
