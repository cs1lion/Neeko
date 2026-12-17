# Neeko Eval 与 Benchmark 资产审计（EVAL_BENCHMARK_AUDIT）

- **审计基线**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **审计范围**：全仓测试、门禁脚本、基准测试、数据集、评判器与模拟边界（严格区分“代码存在”“单元通过”“集成通过”“真实部署通过”“产品效果量化证明”）。

---

## 1. 本地门禁与评测套件全量实跑审计表（`f9eca7a` 实测）

| 套件 / 命令 | 真实执行入口 | 覆盖的生产路径 | Mock / Fake / Stub 边界 | 样本量 / 阈值 | 实测耗时与退出码 | 原始日志路径 | 独立可复现性 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| `pnpm typecheck` | 各包 `tsc --noEmit` + `tsconfig.{scripts,tests}.json` | 全仓 12 模块 + 脚本 + 测试类型契约 | 无运行时替身 | 零 TS 编译错误 | 完整至终包 `Done` | `.eval-results/phase-1/typecheck.log` | 可复现（全量冷跑约 45–127s） |
| `pnpm lint:arch` | `vitest run tests/architecture/invariants.test.ts` | 14 条 AST 静态依赖、零 `any`、零AI SDK、L4 安全核路径规则 | 静态 AST 扫描 | 14 用例全过 | `14.3s` / `exit=0` | `.eval-results/phase-1/lint-arch.log` | 完全可复现；**缺口**：`WORKSPACE_PACKAGE_DIRS` 漏扫 `live2d` 与 `showcase` |
| `pnpm ci:hygiene` | `scripts/ci/check-hygiene.mjs` + 自测 | 跟踪文件体积棘轮、死链、秘密模式、workflow SHA 锁定 | 静态仓检 | 14 自测全过 | `4.2s` / `exit=0` | `.eval-results/phase-1/ci-hygiene.log` | 完全可复现；**缺口**：跳过 `file:` 协议路径检查 |
| `pnpm capabilities:check` | `scripts/ci/check-capabilities.mjs` + 自测 | `neeko_capabilities.json`（v2.4.0）↔ protocol ↔ client ↔ gateway 漂移校验 | 静态契约校验 | 32 自测全过 | `2.1s` / `exit=0` | `.eval-results/phase-1/capabilities-check.log` | 完全可复现 |
| `pnpm test:unit`（11 切片全覆盖） | `vitest run --exclude tests/eval/platform/__tests__/platform.test.ts` | 12 workspace 包/应用与脚本单元测试 | 按单测隔离注入 Fake LLM/WS/FS | **182 文件 / 1,049 用例** | 各切片 `exit=0`（累计 ~228s） | `.eval-results/phase-1/unit-batch-*.log` | 可复现；`vitest.config.ts` 设 `CI ? 2 : 0` 重试，无覆盖率统计 |
| `pnpm test:platform` | `vitest run tests/eval/platform/__tests__/platform.test.ts --maxWorkers=1` | 外部化定量评测平台执行器（memory + sync 支柱） | 内存 SQLite + 固定时钟 | 1 文件 / 5 用例（`memory-suite` p95 ≤ 5ms） | `23.2s` / `exit=0` | `.eval-results/phase-1/test-platform.log` | 单进程隔离可复现 |
| `pnpm validate:memory-dataset` | `scripts/validate-memory-dataset.ts` | `timeline-30d-v1.jsonl`（297 情节）+ 21 槽位 + dev/holdout 查询契约 | 静态数据集校验 | 297 情节、70 查询、24 tainted | `2.6s` / `exit=0` | `.eval-results/phase-1/validate-memory-dataset.log` | 完全可复现 |
| `pnpm eval:l1` | `scripts/eval-memory-l1.ts` | 6 项记忆确定性红线（污点/可见域/出处/CJK/5k 规模/Prefix SHA） | 内存 `SqliteBrainStore` | 5,000 情节、30 查询样本；p95 ≤ 10ms（实测 `2.54ms`） | `4.1s` / `exit=0` | `.eval-results/phase-1/eval-l1.log` | 完全可复现；**局限**：直测 `SqliteBrainStore` 而非 `SplitBrainStore` |
| `pnpm eval:l2` | `scripts/eval-memory-l2.ts` | 30 天时间线 70 查询（42 dev + 28 holdout）FastClock 召回/取代/冷却/预算 | 缓存回放词典 `memory-l2-replay-v1.json` + 内存 `SqliteBrainStore` | Recall ≥ 90%（实测 `95.71%`）、Noise ≤ 15%（`0%`） | `7.6s` / `exit=0` | `.eval-results/phase-1/eval-l2.log` | 完全可复现；含 3 条 `dreaming_compression` 单条漏召（`Q012/Q013/Q029`） |
| `pnpm eval:golden` | `scripts/eval-golden.ts` | S1–S6 拟生与 `<seg/>` 指令边界解析/动作守护/时长对齐 | 固定 Golden 样例 | 29 用例全过 | `8.4s` / `exit=0` | `.eval-results/phase-1/eval-golden.log` | 完全可复现 |
| `pnpm eval:orchestration` | `scripts/eval-orchestration-replay.ts` | 离线 4 场景 11 段声画编排时序与零泄露回放 | 合成音频时序 + 真实 `ChoreographyEngine` | `zeroLeakRate=1`、`p95StartDrift=14ms`、`p95Overflow=8ms` | `2.7s` / `exit=0` | `.eval-results/phase-1/eval-orchestration.log` | 完全可复现 |
| `pnpm verify:closure` | `scripts/verify-closure.ts` | M6.1 六幕确定性全链路闭环（IM/进房/语音/远程任务/30m 空闲/遥测脱敏） | Fake ASR/TTS/LLM + 真实 `SplitBrainStore`/`GovernedBrain`/`VoiceSessionCoordinator`/`AvatarRuntime` | 6 幕 / 73 项检查（73/73 PASS） | `~6s` / `exit=0` | `.eval-results/phase-1/verify-closure.log` | 完全可复现（0-Docker、0-LLM） |
| `pnpm eval:memory:l3 -- --dry-run` | `scripts/eval-memory-l3.ts --dry-run` | L3 20 场景检索与 M7.1 四态升级门控路由（0 LLM 调用） | `SqliteBrainStore` + 规则门控 | 20 场景 grounding 覆盖 `43/44 (97.7%)`，预计升级 `2/20 (10%)` | `5.6s` / `exit=0` | `.eval-results/phase-1/eval-l3-dryrun.log` | 完全可复现 |
| **`pnpm verify:all` / `pnpm verify:chaos`** | `scripts/verify.ts --pillar=all` | 5 大定量支柱（memory / sync / chaos / agent / self_evo） | 真实进程回环 + 内存/临时目录存储 | `chaos` C4 要求 `chat_p99_overhead_under_4_sessions_ms <= 50ms` | **`exit=1`（FAIL）** | `.eval-results/phase-1/verify-all.log`；`verify-chaos-retry.log` | **稳定复现失败**：两次实测 `50.02ms` 与 `80.49ms` |

---

## 2. 留档重型/外部评测资产审计（未在本轮重跑）

| 资产名称 | 脚本与报告位置 | 样本量与模型配置 | 真实有效性评估与偏差限制 |
| :--- | :--- | :--- | :--- |
| **Neeko-Mem L3 Dev-20 A/B 评测** | `scripts/eval-memory-l3.ts`；`docs/eval-reports/memory-l3-baseline.md` | 20 场景 × 62 二值检查 × 3 repeats（186 判决）；`spark-x2.6-4b`（temp=0） | 验证了模板去元数据与离散化硬规则带来 `+4.8pt` 检查通过率（83.9% → 88.7%）；**限制**：同模型盲评裁判（`judgeIndependentConfig=no`），`R02`（1/9）与 `R07`（3/9）未解决 |
| **Neeko-Mem L3 SMR 四臂评测** | `scripts/eval-memory-l3.ts --suite=smr`；`docs/eval-reports/memory-l3-smr-4arm.md` | 50 探针数据集仅运行 30 dev（60 检查，1 repeat）；`spark-x2.6-4b` | 验证了 `FastOnly`（91.7%）显著超越 Naive RAG（76.7%）；**限制**：20 条 holdout 未运行；Mind LLM 4B 升级 3/3 因结构化输出缺字段回退 `fast_clock`，`ActiveMind` 增量增益未获有效证明 |
| **Voice Live Stress 84 场景压测** | `scripts/eval-voice-live-stress.ts`；`docs/audit/voice-live-stress-report.md` | 84 场景（4 身体状态 × 7 对话类型 × 3 变体）；`spark-x2.6-4b` | R3 标签零泄露 100%、自然度 98.8%，但 **Rubric 总通过率仅 67.9%（27/84 失败）**；测于 Fast Brain v2 合并前，且未包含真实 ASR/TTS 音频链路 |
| **G6 Unity 6 URP vs Three.js 渲染对照** | `experiments/unity-urp-eval/`；`docs/rendering/` | 同模型 `neeko_g4_v1` 跨引擎对照 | 支撑了留在 Three.js 的工程决策；**限制**：G4 QA 自身留档 FAIL，G7/G8 缺少同口径 `qa-gate` 基线归档 |

---

## 3. 关键质量区分（禁止混淆证据层级）

1. **已证明确定性机制正确**：AST 架构约束（14/14）、L1 记忆隔离红线（6/6）、Golden 流式标签防护（29/29）、六幕确定性闭环（73/73）、跨应用进程回环（5/5 集成套件）与安全红队（`R01–R05`）。
2. **明确存在现网退化或缺陷（`CONTRADICTED`）**：`verify:chaos` C4 并发延迟门禁（`50.02ms / 80.49ms > 50ms`）、`voice-live-stress` 场景 Rubric（67.9%）、L3 `R02/SMR-015` 反事实顺从与 `R07` CJK 检索退化、G4 QA FAIL。
3. **尚未获得生产/产品效果证明（`NOT_VERIFIED`）**：L3 独立强裁判 50 探针（含 holdout）、Fast Brain v2 P1 托管决策 API 与真实中文语音延迟收益、M6.2 真 Docker 容器重启恢复、真实 InstaBox 30 分钟+ 空闲休眠 Soak、真实多日自进化 PR 闭环。
