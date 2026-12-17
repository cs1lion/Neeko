# Neeko Phase 2 正确性与性能回归验证结果（REGRESSION_RESULTS）

- **协议依据**：`12.16temp/02_PERFORMANCE_100X.md` §5（前后同负载 Benchmark、Unit/Integration/E2E 回归、语义等价、错误检出等价与波动分析）
- **验证对象**：保留 `OPT-1` + `OPT-3` + `OPT-4a/4b` + `OPT-5` + **`OPT-6`**（`OPT-2` 已回滚）后的最终工作树状态
- **原始日志目录**：`.eval-results/phase-2/`

---

## 1. 全量确定性门禁与测试回归表

| 验证项 / 命令 | 退出码 | 耗时 | 关键结果与断言摘要 | 原始日志路径 |
| :--- | :---: | ---: | :--- | :--- |
| `pnpm typecheck`（OPT-6 终态复测） | **`0`** | **`28.02s`** | **14/14 targets PASS**（`concurrency=8`，历史 `37.67s / 48.99s`），零 TS 错误 | `node scripts/ci/run-typecheck.mjs`（实测） |
| `pnpm typecheck`（**错误检出等价探针**） | **`1`**（预期失败） | `35.46s` | 临时在 `packages/telemetry/src/index.ts` 注入 `TS2322`，精准捕获 **6/14** 受影响目标并报错退出，随后洁净还原 | `.eval-results/phase-2/opt5-typecheck-err-equiv.log` |
| `pnpm lint:arch`（OPT-6 终态复测） | **`0`** | `5.39s` | **14/14** AST 架构不变量 PASS | `vitest run tests/architecture/invariants.test.ts`（实测） |
| `pnpm ci:hygiene` | **`0`** | `4.63s` | 仓库卫生与 14 项自测 PASS | `.eval-results/phase-2/reg-ci-hygiene.log` |
| `pnpm capabilities:check` | **`0`** | `1.70s` | `neeko_capabilities.json` v2.4.0 漂移检查与 32 自测 PASS | `.eval-results/phase-2/reg-capabilities-check.log` |
| `pnpm validate:memory-dataset` | **`0`** | `1.72s` | 297 情节 / 70 查询数据集契约 PASS | `.eval-results/phase-2/reg-validate-memory-dataset.log` |
| `vitest run packages/memory`（OPT-6 终态复测） | **`0`** | `5.37s` | **6/6 文件 / 37/37 用例 PASS**（含新增 `hot_state.sqlite` WAL 崩溃恢复与退出快照导出单测） | `vitest run packages/memory`（实测） |
| `vitest run apps/brain`（全量 2 切片） | **`0`** | `43.44s` | **46/46 文件 / 200/200 用例 PASS**（含情感、治理、记忆与自进化） | `.eval-results/phase-2/opt1-brain-part{1,2}.log` |
| `pnpm test:platform` | **`0`** | `21.38s` | **1/1 文件 / 5/5 用例 PASS**（单进程隔离延迟评测） | `.eval-results/phase-2/reg-final-platform-tests.log` |
| `vitest run m8-zero-alloc & no-otel` | **`0`** | `5.37s` | **2/2 文件 / 9/9 用例 PASS**（含新增 `P1-6` `CyberCreamLoft` 静态守护 + 生产包零 OTel） | `.eval-results/phase-2/reg-client-zero-alloc-no-otel.log` |
| `pnpm --filter @neeko/client exec vite build` | **`0`** | `5.53s`（built in `2.12s`） | **0 警告**；`three-core` `743.88 kB`、`index` `652.73 kB`、`r3f` `167.25 kB`、`vrm` `149.94 kB` | `.eval-results/phase-2/reg-client-vite-build.log` |
| `pnpm eval:l1` | **`0`** | `4.22s` | 6/6 红线 PASS：`taint_leak=0`、`scope_leak=0`、`orphan=0`、`cjk=4/4`、`5k p95=2.8623ms`、`prefix SHA 5/5` | `.eval-results/phase-2/reg-eval-l1.log` |
| `pnpm eval:l2` | **`0`** | `7.60s` | 70 查询 PASS：`Recall@K=0.9571`（dev `0.9524` / holdout `0.9643`）、`Noise=0.0000`、`Supersede=1.0000`（与优化前逐位等价） | `.eval-results/phase-2/reg-eval-l2.log` |
| `pnpm eval:golden` | **`0`** | `5.69s` | 29/29 S1–S6 Golden 拟生与 `<seg/>` 防泄露 PASS | `.eval-results/phase-2/reg-eval-golden.log` |
| `pnpm eval:orchestration` | **`0`** | `1.81s` | 离线 4 场景声画编排零泄露与时序漂移 PASS | `.eval-results/phase-2/reg-eval-orchestration.log` |
| `pnpm verify:closure` | **`0`** | `4.31s` | **6/6 幕 / 73/73 检查 PASS**（含 30m 空闲零流量与遥测数值脱敏） | `.eval-results/phase-2/reg-verify-closure.log` |

---

## 2. 五大定量支柱回归表（`scripts/verify.ts` — `verify:all` 5/5 全绿）

| 支柱命令 | 状态 | 实测耗时 | 关键定量指标与基线对比 | 验证方式 |
| :--- | :---: | ---: | :--- | :--- |
| `memory`（`verify:all`） | **PASS** | `6.84s` | 27/27 用例 / 30/30 门禁：`fast_recall_p95_ms=1.4466ms`（`<= 5ms`）、`l1_fast_only_5k_p95_ms=2.1237ms`、`l2_recall_at_k=0.9571`、`l2_noise_ratio=0` | `scripts/verify.ts --pillar=all` |
| `sync`（`verify:all`） | **PASS** | `0.32s` | 32/32 用例 / 11/11 门禁：`golden_pass_rate=1`、`avg_fast_decision_latency_ms=0.17ms`、`projection_fast_path_p95_ms=0.09ms`、`text_voice_action_sync_skew_ms=6ms` | `scripts/verify.ts --pillar=all` |
| **`chaos`（连续 3 轮 + `verify:all`）** | **PASS（4/4）** | `1.24–1.37s` | 6/6 用例 / **7/7 门禁全过**：C4 `chat_p99_overhead_under_4_sessions_ms` 连续 3 轮 **`15.99 / 23.94 / 21.02 ms`**，`verify:all` 中 **`8.59 ms`**（远低于 `<= 50ms` 红线）；`crash_recovery_rate=1`、`duplicate_side_effect_count=0` | `scripts/verify.ts --pillar=chaos`（×3）+ `--pillar=all` |
| `agent`（`verify:all`） | **PASS** | `0.64s` | 6/6 用例 / 6/6 门禁：`sandbox_secret_leak_count=0`、`budget_hard_stop_error_pct=0`、`browser_no_webmcp_enforced=1` | `scripts/verify.ts --pillar=all` |
| `self_evo`（`verify:all`） | **PASS** | `0.05s` | 4/4 用例 / 4/4 门禁：`taint_firewall_block_rate=1`、`immutable_security_core_block_rate=1`、`worktree_isolation_rate=1`、`pr_only_enforcement_rate=1` | `scripts/verify.ts --pillar=all` |

---

## 3. 前后性能对比与波动分析汇总

| 工作负载 | 核心指标 | 基线 $B$（`f9eca7a`） | 优化后 $O$ | 加速比 $B/O$ | 重复波动区间 |
| :--- | :--- | ---: | ---: | ---: | :--- |
| `W1` 读路径（OPT-1） | 20 轮 `FileMemoryStore` 读盘总耗时 | `~250 ms` | **`~15 ms`** | **`~16.7x`** | 各读方法 `7.7x – 38.6x` 稳定提速 |
| `W1` 端到端 C4（OPT-6 WAL 热写） | `chat_p99_overhead_under_4_sessions_ms` | `50.02 / 80.49 ms`（OPT-1 后 `58.27 ms`） | **`8.59 – 23.94 ms`**（4 轮均 `<= 50ms` PASS） | **`2.4x – 6.8x`**（较基线峰值 **`9.4x`**） | 连续 3 轮 `15.99 / 23.94 / 21.02 ms` + `verify:all` `8.59 ms`，全程稳定全绿 |
| `W2` 磁盘 WAL 5k（OPT-3） | `fast-recall` p95 / p99 / QPS | `46.71–49.43ms` / `54.05–60.37ms` / `104–109 QPS` | **`7.79–7.95ms`** / **`8.46–8.70ms`** / **`427–451 QPS`** | **p95 `6.0x–6.2x`** / **p99 `6.4x–7.0x`** / **QPS `4.1x`** | 3 轮 × 200 查询波动 `< 2.5%`，极度稳定 |
| `W3` 客户端构建（OPT-4） | 最大 chunk / `index` / `r3f` / `vite build` | `960.14 kB` / `960.14 kB` / `931.09 kB` / `3.56s` | **`743.88 kB`** / **`652.73 kB`** / **`167.25 kB`** / **`2.12s`** | 构建 **`1.68x`**；`r3f` `-82%`；`index` `-32%` | 零 `>900 kB` 告警，`useFrame` 分配清零 |
| `W4` 全仓类型检查（OPT-5） | 14 项 `pnpm typecheck` 壁钟 | `85.10 s` | **`28.02 s`**（OPT-6 复测，历史 `37.67–48.99s`） | **`1.74x – 3.04x`** | 热缓存下稳定 `< 38s`，显著低于串行基线 |
