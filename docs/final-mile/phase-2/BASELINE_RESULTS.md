# Neeko Phase 2 性能基线实测结果（BASELINE_RESULTS）

- **测量 Commit**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`（生产源码 `modified=0`）
- **硬件与运行时环境**：Windows NT `10.0.26300.0` · AMD Ryzen 7 8845H（8C16T）· 31.31 GB RAM · 本地 NVMe NTFS · Node `v22.24.0` · pnpm `11.21.0`
- **原始数据目录**：`.eval-results/phase-2/`（与 Phase 1 同步日志 `.eval-results/phase-1/`）

---

## 1. W1 基线：`verify:chaos` C4 前台 `user_im` 延迟（3 轮并发 + 1 轮零并发对照）

- **脚本与原始产物**：`.eval-results/phase-2/profile-c4.ts` → `.eval-results/phase-2/profile-c4-out.json`；门禁实跑 `.eval-results/phase-1/verify-all.log` & `verify-chaos-retry.log`
- **工作负载**：4 路并发 `mcp_host` 突发流（100 事件）+ 20 轮串行前台 `user_im`，每轮统计 `enqueueEvent + flush` 延迟；外加 1 轮零 `mcp_host` 对照组。

| 采样组 | `mcp_host` 事件数 | `user_im` min | p50 | p95 | p99 (max) | mean | `FileMemoryStore` 调用数 / 累计耗时 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `pnpm verify:all`（chaos 支柱） | 100 | — | — | — | **`50.02 ms` (FAIL)** | — | — |
| `pnpm verify:chaos`（独立复跑） | 100 | — | — | — | **`80.49 ms` (FAIL)** | — | — |
| Profile Trial 1（并发） | 100 | `27.12 ms` | `32.15 ms` | `36.63 ms` | **`58.77 ms`** | `33.46 ms` | `321` / `759.20 ms` |
| Profile Trial 2（并发） | 100 | `28.48 ms` | `31.66 ms` | `34.27 ms` | `34.99 ms` | `32.00 ms` | `321` / `751.73 ms` |
| Profile Trial 3（并发） | 100 | `29.13 ms` | `32.45 ms` | `36.06 ms` | **`55.78 ms`** | `33.95 ms` | `321` / `795.00 ms` |
| **Profile Trial 0（零并发对照）** | **0** | `26.96 ms` | `30.81 ms` | `34.77 ms` | `35.03 ms` | `30.82 ms` | **`321` / `735.18 ms`** |

- **离群值关键事实**：Trial 3 峰值 `55.78 ms` 出现在 `i=7, mcpDelta=0`（当次 `flush` 未夹带任何后台事件，其中 `FileMemoryStore` 耗时 `59.35 ms`）；Trial 1 峰值 `58.77 ms` 出现在 `i=0, mcpDelta=4`（`fsMsDelta=45.83 ms`）。

---

## 2. W2 基线：`SplitBrainStore` 磁盘 WAL vs 内存 `SqliteBrainStore` 快速回忆

- **脚本与原始产物**：`.eval-results/phase-2/bench-split-brain.ts` → `.eval-results/phase-2/bench-split-brain-out.json`
- **工作负载**：1,000 / 5,000 情节 × 21 槽位；预热 20 次查询后运行 3 轮 × 200 次混合中英文/技术词查询（共 600 次有效采样/规模）。

| 存储实现与规模 | Seed 耗时 | 轮次 | p50 (ms) | p95 (ms) | p99 (ms) | Mean (ms) | Max (ms) | QPS |
| :--- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `memory-SqliteBrainStore` · 1,000 | `471.1 ms` | R1–R3 | `0.87–0.96` | `3.32–3.48` | `3.90–5.39` | `1.20–1.37` | `11.94` | `729–833` |
| `disk-WAL-SplitBrainStore` · 1,000 | `1447.3 ms` | R1–R3 | `0.77–1.00` | `3.02–3.98` | `3.72–5.37` | `1.11–1.42` | `7.99` | `703–898` |
| `memory-SqliteBrainStore` · 5,000 | `1889.6 ms` | R1–R3 | `1.25–1.64` | `10.77–13.43` | `11.91–14.32` | `2.42–2.91` | `16.23` | `344–414` |
| **`disk-WAL-SplitBrainStore` · 5,000** | **`5588.6 ms`** | **R1–R3** | **`1.95–2.05`** | **`46.71–49.43`** | **`54.05–60.37`** | **`9.17–9.57`** | **`72.39`** | **`104–109`** |

- **`EXPLAIN QUERY PLAN` 实测证据**（`memory.sqlite`，`journal_mode=wal`）：
  - `episodes_fts` 查询执行 `SCAN episodes_fts VIRTUAL TABLE INDEX 0:M2` + `USE TEMP B-TREE FOR ORDER BY`；源码 `packages/memory/src/storage/sqlite-repo.ts:563` 实际使用 `JOIN episodes e ON e.id = episodes_fts.episode_id`（非整数 `rowid` 连接），在高频词命中数千行时触发海量随机二级索引与主表磁盘页回查。

---

## 3. W3 基线：客户端热路径与首屏构建产物

- **脚本与原始产物**：`.eval-results/phase-2/bench-client-hotpath.ts` → `.eval-results/phase-2/bench-client-hotpath-out.json`；构建产物目录 `apps/client/dist/assets/`
- **无头引擎 CPU 基线**：`AvatarRuntime.step`（30,000 帧）总耗时 `842.89 ms`，均值 **`28.10 µs/frame`**（占 60fps 16.67ms 帧预算的 `0.17%`），堆增量 `81.13 B/frame`。
- **源码逐帧分配热点**：`apps/client/src/scene/CyberCreamLoft.tsx:483`（`g7LayeredLighting`）与 `L493`（`animeLayeredLighting`）每帧调用返回新数组 `[x, y, z]` 的 `computeTurntableLightPosition()`。
- **首屏构建产物明细**（Vite `8.3.8` / Rolldown，构建时间 `4.5s`）：
  - `index-CtCINSOn.js`：**`937.8 KB`**（触发 `>900 KB` 告警）
  - `r3f-CnUxNpnC.js`：**`909.3 KB`**（触发 `>900 KB` 告警）
  - `basis_transcoder-*.wasm`：`515.0 KB`（按需加载）
  - `three-C4f--N97.js`：`207.2 KB`（大量 Three.js 核心漏入 `r3f`/`index`）
  - `vrm-DYesRb9B.js`：`146.4 KB`；`index-*.css`：`81.8 KB`；`CreatorDrawer-*.js`：`45.0 KB`

---

## 4. W4 基线：全仓 `typecheck` 14 项独立耗时分布

实测各包独立 `tsc --noEmit` 耗时（全部 `exit=0`，单核串行总和 **`163,115 ms`**）：

| 目标 | 耗时 (ms) | 目标 | 耗时 (ms) |
| :--- | ---: | :--- | ---: |
| `tsconfig.scripts.json` | `19,284` | `apps/brain` | `10,665` |
| `tsconfig.tests.json` | `18,736` | `apps/rendering-lab` | `9,466` |
| `apps/gateway` | `18,649` | `packages/memory` | `9,202` |
| `apps/mcp-host` | `15,392` | `packages/protocol` | `8,136` |
| `apps/client` | `14,869` | `packages/live2d` | `7,714` |
| `apps/showcase` | `13,128` | `packages/rendering-core` | `7,509` |
| `packages/vrm-adapter` | `5,342` | `packages/telemetry` | `5,008` |
