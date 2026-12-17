# Neeko 证明缺口与阻塞项账本（PROOF_GAPS）

- **审计基线**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **分类标准**：严格区分「确定性反例 / 门禁失败（`CONTRADICTED`）」「真实生产/效果未验证（`NOT_VERIFIED`）」「工程架构与治理债（Governance Debt）」，明确列出进入 Phase 2（性能优化）前必须补齐的基线与可选微型止血项。

---

## 1. 确定性门禁失败与源码反例（`CONTRADICTED` — 最高优先级）

| 缺口编号 | 类别 | 精确位置与证据 | 影响范围 | 处置阶段建议 |
| :--- | :--- | :--- | :--- | :--- |
| `GAP-01` | **全仓门禁 `verify:all` 实测失败** | `tests/eval/platform/suites/chaos-suite.ts:418-505`；`.eval-results/phase-1/verify-all.log` & `verify-chaos-retry.log`（`chat_p99_overhead_under_4_sessions_ms` 两次实测 `50.02ms` 与 `80.49ms`，超 `<= 50ms` 阈值） | 直接推翻 `docs/CURRENT_STATE.md:9` “`verify:all 5/5 pillars PASS`” 声明；暴露 `BrainCore.flush()` 批处理串行等待 + Windows NTFS 原子写 I/O 抖动 + `samples=20` 取最大值叠加问题 | **Phase 2 首要剖析与优化靶点**（严禁放宽 `<= 50ms` 阈值） |
| `GAP-02` | **远程任务 `need_approval` 非原子写（P1-2）** | `apps/brain/src/remote-task-coordinator.ts:338-381` | 中间崩溃或 `createApproval` 异常将永久留下无审批卡的 `waiting_approval` 僵死任务，且重试被行 338 拦截 | 建议在获批的微型止血窗口或 Phase 4 收敛为单事务 |
| `GAP-03` | **远程任务 `submitTask` 双事务撕裂（P1-3）** | `apps/brain/src/remote-task-coordinator.ts:183-184` | `remote_tasks` 与 `agent_sessions` 非同一事务，中间崩溃导致后续回调无法投影至 HUD | 同 `GAP-02` 合并入单事务并增加 reconcile 补建 |
| `GAP-04` | **分词器双份实现逻辑漂移** | `apps/brain/src/fts-tokenizer.ts:102-107` vs `packages/memory/src/storage/fts-tokenizer.ts:104-109` | 长混合中英文查询下两处 24 词截断优先级不一致，导致直连 `SqliteBrainStore` 的评测与生产 `SplitBrainStore` 检索语义分叉 | Phase 3 首要删重合并项 |
| `GAP-05` | **`useFrame` 热路径残留逐帧数组分配（P1-6 回归）** | `apps/client/src/scene/CyberCreamLoft.tsx:483, 493` | G7 与 Anime 分层光照每帧调用分配新 `[x,y,z]` 数组的 `computeTurntableLightPosition()`，违反 60fps 零分配红线 | Phase 2 改为 `computeTurntableLightPositionInto` 并加零分配单测 |
| `GAP-06` | **L3 记忆实测反事实幻觉与 CJK 召回退化** | `docs/eval-reports/memory-l3-baseline.md`（`R02` 1/9、`R07` 3/9）；`memory-l3-smr-4arm.md`（`SMR-015` 0/2、`SMR-045` 0/2）；`eval-l2.log`（`Q012/Q013/Q029` 漏召） | 面对未发生共同经历诱导时模型偶发顺从编造；历史时间桥触发后跳过 FTS5 导致技术词漏召 | 待 `UET-02` 强裁判复核后做针对性最小修复 |
| `GAP-07` | **语音 Live-Stress 场景 Rubric 通过率偏低** | `docs/audit/voice-live-stress-report.md:33`（84 场景通过率 `67.9%`，27/84 失败，`monotony_motion` 54 次） | 多轮连续对话下动作多样性与情绪急转稳定度不足 | 待 `UET-03` 叠加 Fast Brain v2 重测建立新基线 |

---

## 2. 真实环境与产品效果未验证边界（`NOT_VERIFIED`）

| 缺口编号 | 未验证内容 | 依赖外部条件 | 对应转交任务单 |
| :--- | :--- | :--- | :--- |
| `GAP-08` | M6.2 远程 MCP Host 真 Docker 三域隔离与 `SIGKILL` 容器重启恢复 | Docker Desktop + 外网镜像拉取 | `UET-01` |
| `GAP-09` | Neeko-Mem L3 异构独立强裁判 + 20 条 `holdout` 探针 + 强 Mind 模型真实升级增益 | 独立强裁判 API Key 与商业模型额度 | `UET-02` |
| `GAP-10` | Fast Brain v2 P1 托管快决策（`GeminiDecisionProvider` / `OpenAiDecisionsProvider`）、自适应 VAD 收窄与真实中文语音/iOS Safari 端到端时延 | 真实麦克风、iPhone 真机、ASR/TTS/决策 API | `UET-03` |
| `GAP-11` | 云端单盒 30 分钟+ 真实空闲休眠（含飞书 webhook 模式实测，规避 `P2-3` 默认 `ws` 长连接打断）与 RSS/FD 长稳曲线 | InstaBox 实例 + 45 分钟+ 挂机窗口 | `UET-04` |
| `GAP-12` | G7/G8 派生模型 `neeko_g4_v2.vrm` 正式 `qa-gate` 报告与 `d93ae4d` 前端 UI 交互自动化测试 | 本地派生 `.vrm` + 无头 WebGL2 环境 | `UET-05` |
| `GAP-13` | 真实多日夜间 Dreaming LLM 巩固质量与真实端到端 PR 自进化闭环增益（当前自进化全靠 `HarnessPorts` 桩） | 多日运行数据与受控实验仓库 | `EXP-03` / 后续迭代 |

---

## 3. 工程治理与测试基础设施债（Governance & Tooling Gaps）

1. **`GAP-14` AST 架构护栏漏扫**：`tests/architecture/invariants.test.ts:15-26` 的 `WORKSPACE_PACKAGE_DIRS` 漏掉 `packages/live2d` 与 `apps/showcase`；且无 Rule 守护 `scripts/` 54 处穿透 `../apps/*/src/*.js`。
2. **`GAP-15` 不可移植硬编码路径**：`apps/client/vite.config.ts:11` 硬编码 `D:/Neeko-Live2D`；`package.json:46` 硬编码 `D:/Program Files/Blender...`；`docs/ROADMAP.md:22-25` 含 `file:///d:/Neeko-project/...`。
3. **`GAP-16` 仓库卫生与工作区债**：`12.16temp/` 处于未跟踪状态；本地保留 3 个历史 worktree 与 `stash@{0}`；`experiments/unity-urp-eval/`（74 文件）与 `.cache/`（约 42.7 MB）占用仓库体积；Dependabot PR #88–#92 待分诊。
4. **`GAP-17` 缺 PBT 与变异测试工具链**：全仓未安装 `fast-check` 或变异测试框架，现有 1,054 用例全为示例驱动测试（影响 Phase 4/5 推进）。
5. **`GAP-18` `/ws` 快照缓冲溢出边界与单盒飞书默认 `ws`**：`gateway-server.ts:545-549` 缓冲满后静默丢 delta；`gateway/main.ts:154-155` 单盒模式未禁用/告警飞书 `ws`。

---

## 4. 进入 Phase 2（性能优化）前必须补齐的基线清单

在进入 Phase 2 实施任何性能优化前，必须先确立以下 5 项基线（本轮 Phase 1 已采集前 3 项，Phase 2 开篇补齐后 2 项）：

1. **已采基线 — 记忆与确定性编排基线**：`eval:l1` 5k 情节 `p50=1.1643ms / p95=2.5403ms`；`bench-mindmem` 5k `p50=1.6012ms / p95=3.1764ms`；`eval:orchestration` `p50StartDrift=6ms / p95StartDrift=14ms`（已落盘 `.eval-results/phase-1/`）。
2. **已采基线 — `chaos` C4 并发延迟基线（当前失败项）**：`chat_p99_overhead_under_4_sessions_ms = 50.02ms`（全量跑）/ `80.49ms`（单跑），将作为 Phase 2 重点优化对象。
3. **待补微基准 — `SplitBrainStore` 磁盘 WAL 双库查询延迟**：当前 `eval:l1/l2` 仅测内存 `SqliteBrainStore`，进入 Phase 2 需补测真实磁盘 WAL 下 `SplitBrainStore`（`brain.sqlite` + `memory.sqlite`）的 `fast-recall` p50/p95/p99。
4. **待补微基准 — 研发门禁耗时分项 Profile**：记录 `pnpm typecheck` 与 `pnpm test:unit` 各包耗时分布，作为构建/测试加速优化的 $B$ 基线。
5. **待补微基准 — 客户端 `useFrame` 单帧分配与首屏包体积拆解**：记录 `@neeko/client build` 各 chunk 体积明细及修复 `CyberCreamLoft.tsx:483,493` 前的单帧堆分配基线。
