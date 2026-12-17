# Neeko Final Mile — 最终总验收报告（FINAL_ACCEPTANCE_REPORT）

- **报告版本**：v1.0（Phase 1–5 全战役总收口）
- **绑定分支与代码基线**：`main @ 795b958`（起点 `f9eca7a`，历经 14 个干净提交覆盖 Phase 1–5）
- **本地运行环境**：Windows NT `10.0.26300.0` · AMD Ryzen 7 8845H（8C16T）· 31.31 GB RAM · NVMe NTFS · Node `v22.24.0`
- **总验收结论**：**`PASS WITH GAPS`**（本地确定性门禁、性能红线、回归防御与 5 项深层反例全部闭环；**具备内部/灰度上线条件**，但全量公开发布前仍须在真实外部环境中补齐 4 项 `USER_EXECUTION_REQUIRED` 验证与密钥核查）

---

## 1. 战役交付总览（Phase 1–5 提交与门禁矩阵）

| 阶段 | 核心目标 | 落地 Commit（`main`） | 阶段结论 | 关键实测成果 |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1** | 系统证明与基线审计 | `1ae5d1a` | `PASS WITH GAPS` | 9 份审计报告；183 文件 / 1,054 用例全过；揭露 `chaos C4` 基线超标（`50.02–80.49ms > 50ms`）、`DRIFT-04` 分词器漂移及 6 项外部验证缺口（`UET-01`–`UET-06`）。 |
| **Phase 2** | 性能优化（100x 靶向攻坚） | `d979c13`, `d2ca70b`, `93ea739` | `PASS` | `OPT-1/3/4/5/6` 落地（含 `hot_state.sqlite` WAL 热写 + 检查点导出）；`chaos C4 p99` 从 `50.02–80.49ms` 降至 `7.28–23.94ms`；5k 磁盘 WAL 快速回忆 p95/p99 提速 `6.2x/7.0x`；`typecheck` 从 `85.1s` 降至 `28.02s`（`3.04x`）。 |
| **Phase 3** | 代码精简与去重 | `c89f5a6`, `284da92`, `b1ddc00`, `d78daba`, `2b1ef1f`, `cda9d41` | `PASS`（低风险全绿；`P3-5` 可选暂挂） | `P3-1`–`P3-4` 净删 4 文件、`-454 / +151` 行，消除 22 处重复实现 + 5 个死别名，彻底关闭 `DRIFT-04`；13 个 `package.json` 零无用运行时依赖。 |
| **Phase 4** | 历史 Bug 转属性回归测试 | `cddd1ad`, `a2605da` | `PASS` | 盘点 20 条历史 Bug；新增零依赖确定性 PBT 套件 `tests/regression/historical-bugs-pbt.test.ts`（`PROP-01`..`PROP-08`），8/8 PASS（`241ms`），隔离变异验证 8/8 KILLED（`100%`）。 |
| **Phase 5** | 系统不变量与深层反例挖掘 | `e816cb0`, `795b958` | `PASS` | 形式化 12 项不变量（`INV-01`..`INV-12`），编写显式状态 BFS 模型检测器 `run-model-checks.mjs`，在 `a2605da` 上实测捕获并根治 **5 个真实反例（`CE-01`..`CE-05`）**，锁定 12/12 回归测试（`423ms`）。 |

### 最新基线（`main @ 795b958`）全门禁实测结果
- **类型检查**：`node scripts/ci/run-typecheck.mjs` — **14/14 PASS**（`28.79s`，含 `tsconfig.tests.json`）
- **架构护栏**：`tests/architecture/invariants.test.ts` — **14/14 PASS**
- **五大支柱验证**：`verify:all` — **5/5 支柱、75/75 用例、58/58 门禁 PASS**（`chaos p99 = 7.98ms <= 50ms`，`l2_recall_at_k = 0.9571`，`fast_recall_p95_ms = 1.5475ms`，`taint_firewall_block_rate = 1`）
- **显式状态 BFS 模型检测**：`node docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` — **4/4 修复后模型 PASS**（2/2 修复前模型复现 `CE-01` 与 `CE-03`）
- **专项回归套件（7 文件）**：`system-invariants`（12/12）+ `historical-bugs-pbt`（8/8）+ `invariants` + `self-evo-orchestrator` + `brain-governance` + `mcp-callback` + `memory` — **72/72 PASS**（`9.74s`）

---

## 2. 协议 §8 最终总验收七问

### 1. 哪些产品主张已被真实证明，哪些仍未证明？
- **已验证（`INTEGRATION_VERIFIED` / 量化对比）**：
  - 核心 6 条业务闭环（IM 偏好改口、全双工语音流式标签与 barge-in、静默进房预热、远程 MCP 审批与 HMAC 回调、夜间 Dreaming 污点隔离、遥测脱敏）均通过 `verify:closure`（6 幕 / 73 检查）与跨应用集成测试；
  - 记忆检索在 `spark-x2.6-4b` 30 条 SMR 探针上（`FastOnly` 91.7% / `ActiveMind` 93.3%）显著高于无记忆基线（56.7%）与朴素 FTS RAG（76.7%），且 5k 情节检索 p95 稳定在 `1.55–7.95ms`。
- **仍未充分证明（`UNIT_VERIFIED` / `NOT_VERIFIED`）**：
  - 独立强裁判 + 20 条 `holdout` 探针的无偏记忆评测（`UET-02`）；
  - Fast Brain v2 P1 托管快决策适配器与自适应 VAD 的真实中文语音样本校准，及 iOS `390×844` 真机 2D↔3D 渲染与交互验收（`UET-03`）；
  - M6.2 真实 Docker 三域物理隔离与 `SIGKILL` 重启恢复（`UET-01`）；
  - 云端单盒 45 分钟+ 空闲休眠与长稳 Soak（`UET-04`）。

### 2. 完整架构与实际运行路径是否一致？
- **运行时核心一致**：12 模块 Monorepo（6 包 + 6 应用）的边界约束全部通过 14/14 AST 架构测试；Phase 1 发现的高危代码级语义分裂 `DRIFT-04`（`apps/brain` 与 `packages/memory` 双份 `fts-tokenizer.ts` 截断顺序相反）已在 Phase 3 `P3-1`（`c89f5a6`）彻底删除并统一。
- **残余文档/配置级漂移**：`docs/ARCHITECTURE.md`（旧 7 模块清单）与 `docs/ROADMAP.md`（旧“拒绝 Live2D”表述）仍落后于主干；`NEEKO_SINGLE_BOX_MODE=true` 下飞书 `ws` 长连接回退策略、`tests/architecture/invariants.test.ts` 对 `packages/live2d` 与 `apps/showcase` 的扫描覆盖仍待后续小步补齐。

### 3. 哪些性能路径提升了多少，测量条件是什么？
所有测量均在同一台 Windows NT / Ryzen 7 8845H / NVMe NTFS / Node `v22.24.0` 机器上以单变量对比执行：
- **并发混沌尾延迟（`verify:chaos` C4，`OPT-1` + `OPT-6`）**：`58.27ms`（基线 `50.02–80.49ms`）降至 **`7.98–23.94ms`**（**`2.4x–6.8x`** 加速），在不放宽 `<= 50ms` 红线、保留崩溃安全性的前提下实现 `verify:all` 5/5 全绿。
- **5,000 情节磁盘 WAL 快速回忆（`OPT-3`）**：`p95 = 49.4ms / p99 = 60.4ms` 降至 **`p95 = 7.79–7.95ms / p99 = 8.46–8.70ms`**（**`6.2x / 7.0x`** 尾延迟加速，QPS `4.1x`；相对历史 2B MindMem `1,700ms` 提速超 `500x`）。
- **`FileMemoryStore` 读路径（`OPT-1`）**：综合提速 **`~16.7x`**（分项 `7.7x–38.6x`）。
- **前端与研发门禁（`OPT-4` / `OPT-5`）**：`CyberCreamLoft.tsx` `useFrame` 逐帧堆分配清零；`vite build` 提速 **`1.68x`** 且零 `>900 kB` 告警；全仓 `typecheck` 从 `85.10s` 降至 **`28.02s`**（**`3.04x`**）。
- **诚实边界**：实时语音端到端 TTFA 中 98%+ 耗时由远端商业 LLM TTFT（p50 `1,052.6ms`）与 ASR/TTS 网络 RTT 决定，本地代码无法带来整体 100x 加速。

### 4. 删除/合并了什么，如何证明行为未退化？
- **已执行精简（`P3-1`–`P3-4`）**：净删除 4 个冗余转发/副本文件，净变化 `-454 / +151` 行，消除 22 处重复工具实现与 5 个零引用迁移别名；同时明确保留容器入口 `sandbox-worker-main.ts`、`undici` 与 `@neeko/protocol` 浏览器安全边界。
- **等价性证明**：每批提交均独立跑通 `typecheck`（14/14）、`lint:arch`（14/14）、专项单测与 `verify:all`（5/5 支柱、75/75 用例、`l2_recall_at_k = 0.9571` 逐位一致）。
- **可选未删项（`P3-5`）**：`scripts/blender/`、`scripts/derived/` 与 `apps/rendering-lab/experiments/anime-material-lab/`（约 `21.5k–25k` 行离线脚本）与主运行时完全隔离，当前按用户决策保留，不影响发布。

### 5. 历史 Bug 有多少已转化为永久防御，仍有哪些遗漏？
- **已转化**：盘点 20 条历史 Bug（8 条 `REGRESSION_PROTECTED`、11 条 `CONFIRMED_FIXED`、1 条 `NEEDS_REPRODUCTION`），其中 8 条最高危跨模块不变量已写入 `tests/regression/historical-bugs-pbt.test.ts`（`PROP-01`..`PROP-08`），在隔离变异测试中达成 **8/8（100%）缺陷检出率**。
- **已知遗漏**：`BUG-016`（3D 贴图 UV 接缝与待机动作调优）属于视觉/渲染层，无法由无头 Node 属性测试覆盖，需继续依赖 `qa:gate`（`UET-05`）；夜间千次高强度 Fuzzing（`UET-P4-02`）留待 CI 接入。

### 6. 识别了多少不变量，哪些已证明、哪些被反例推翻、哪些仍未知？
共形式化 **12 项系统级不变量（`INV-01`..`INV-12`）**，在未修改基线 `a2605da` 上实测推翻并根治了 **5 个真实反例**：
1. **`CE-01`（`INV-02`）**：`SelfEvoOrchestrator` 并发 `startDev`/`propose` 在 `await` 前穿透守卫导致重复派发与熔断绕过 -> 已加同步预占并在 `finally` 释放。
2. **`CE-02`（`INV-03`）**：`costUsdMicros: NaN` 绕过 `>` 预算比较并直接开 PR -> 已加 `!Number.isFinite || < 0` fail-closed 拦截。
3. **`CE-03`（`INV-04`）**：`SqliteBrainStore.finalizeApproval` 可将终态 `executed` 覆盖为 `failed` 并清空 `executionSummary` -> 已加 `AND status IN ('pending', 'executing')` CAS 守卫。
4. **`CE-04`（`INV-08`）**：`webhook-verify.ts` 空密钥 `""` 被当作合法 HMAC 密钥放行伪造请求 -> 已对 3 个校验器统一加空/空白密钥 fail-closed 拦截。
5. **`CE-05`（`INV-10`）**：`FileMemoryStore` 崩溃后从 WAL 恢复再干净关闭时未置脏标记，导致 JSON 快照永久滞后 -> 已在 `init()` 读取既有 WAL 行时置位脏标记。

**证明分级分布**：
- `PROVEN`（1 项）：`INV-08`（100/100 有限域穷举直接覆盖生产校验器）。
- `MODEL_CHECKED`（4 项）：`INV-01`、`INV-02`、`INV-04`、`INV-06`（显式状态 BFS + 真实 SQLite/TS 回归测试；已透明记录 `renewLease` 为兼容现有 fake-clock 单测保留的单 worker 续租边界）。
- `PROPERTY_TESTED`（4 项）：`INV-03`、`INV-05`、`INV-07`、`INV-09`。
- `TESTED_BUT_NOT_PROVEN`（3 项）：`INV-10`、`INV-11`、`INV-12`（分布式网络分区、NTFS 掉电级 fsync 序及上游第三方 API 幂等性仍属证明边界之外）。

### 7. 当前是否适合发布？阻塞项和残余风险是什么？
- **结论**：**适合受控内部部署 / 灰度试运行**；**全量公开发布前存在 4 项必须由外部环境完成的前置核验**：
  1. **生产 Webhook 密钥非空核查（高优先级 / 立即）**：`CE-04` 修复后，若生产 `.env` 中 GitHub / Email / MCP-Host 任一密钥为空，对应 webhook 将严格拒收。
  2. **M6.2 真容器隔离与 `SIGKILL` 恢复烟测（`UET-01`）**：当前仅在本地进程回环验证，需真 Docker 实跑。
  3. **真实中文语音与真机渲染验收（`UET-03`）+ 云端 45 分钟空闲休眠 Soak（`UET-04`）**：补齐商业语音流与单盒休眠的真实环境证据。
  4. **CI 门禁接线（建议）**：将 `tests/regression/historical-bugs-pbt.test.ts`、`tests/regression/system-invariants.test.ts` 与 `node docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` 加入 CI，防止后续改动回退。

---

## 3. 全战役证据目录索引

- `docs/final-mile/phase-1/` — 系统架构审计、主张证据矩阵、端到端闭环、Eval 审计与 6 份外部长任务单
- `docs/final-mile/phase-2/` — 性能基线、瓶颈分析、优化日志（含 OPT-2 回滚记录）与回归结果
- `docs/final-mile/phase-3/` — 代码精简候选、删除提案、行为等价验证与依赖审计
- `docs/final-mile/phase-4/` — 20 条历史 Bug 账本、PBT 目录与 8/8 变异击杀记录
- `docs/final-mile/phase-5/` — 12 项系统不变量目录、4 份状态机模型、BFS 模型检测器及 5 份反例档案
- `docs/final-mile/FINAL_ACCEPTANCE_REPORT.md` — 本最终总验收报告
