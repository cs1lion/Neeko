# Neeko 产品主张—证据分级矩阵（CLAIM_EVIDENCE_MATRIX）

- **审计基线**：`neeko-monorepo` · 分支 `main` · HEAD `f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`（工作树 `modified=0`，`untracked=6` 仅 `12.16temp/`）
- **证据等级定义**（严格遵循 `12.16temp/00_INDEX.md` §5，非自动升级阶梯）：
  - `IMPLEMENTED`：代码中存在实现
  - `UNIT_VERIFIED`：单元层验证通过
  - `INTEGRATION_VERIFIED`：真实组件组合/调用链验证通过
  - `LIVE_VERIFIED`：在实际运行环境验证通过
  - `PRODUCT_EFFECT_VERIFIED`：有适当实验数据证明用户可感知的效果
  - `NOT_VERIFIED`：证据不足或尚未验证
  - `CONTRADICTED`：观察到反例，或证据与主张冲突

---

## 1. 八大核心产品域主张—证据矩阵

| 编号 | 主张域 | 可证伪定义与成功标准 | 当前证据等级 | 强证据范围（命令 / 文件 / 日志） | 已知反例（`CONTRADICTED`）与未验证边界（`NOT_VERIFIED`） |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `CLM-01` | **记忆写入、召回与改口覆盖** | 30 天时间线内精确召回最新事实、实时覆盖过时偏好且不漏私人秘密；Recall@K ≥ 90%，Noise ≤ 15%，Supersede ≥ 95%，FastClock 5k 情节 p95 ≤ 10ms | 底层机制 `INTEGRATION_VERIFIED`；产品效果局部 `CONTRADICTED` / `NOT_VERIFIED` | `pnpm eval:l1` PASS（5k p95=`2.5403ms`，Prefix SHA 5/5 稳定）；`pnpm eval:l2` PASS（70 查询 Recall@K=`95.71%`，Noise=`0%`，Supersede=`100%`）；`bench-mindmem.ts`（5k p95=`3.1764ms`）；L3 30-dev SMR FastOnly 91.7% vs Naive RAG 76.7%（`docs/eval-reports/memory-l3-smr-4arm.md`） | **反例 1**：L3 `R02`（1/9）与 `SMR-015`（0/2）面对“海边日出”反事实诱导仍顺从编造共同经历；**反例 2**：L3 `R07` CJK/技术词检索仅 3/9（劣于 Naive RAG 9/9）；**反例 3**：`apps/brain/src/fts-tokenizer.ts:102-107` 与 `packages/memory/src/storage/fts-tokenizer.ts:104-109` 截断顺序已漂移；**未验证**：L2/L3 测 `SqliteBrainStore` 而非生产 `SplitBrainStore`；20 条 SMR holdout 未跑；L3 裁判与生成同为 `spark-x2.6-4b` |
| `CLM-02` | **记忆污点隔离与出处门禁** | `tainted=true` 或 `external_untrusted` 外部输入绝不进入长期槽位、Dreaming 提示词或系统提示；无出处结论写入率 = 0 | `INTEGRATION_VERIFIED` | `pnpm eval:l1` PASS（`taint_leak_rate=0`、`scope_leak_rate=0`、`provenance_orphan_rate=0`）；`tests/security/redteam-r01-memory-poisoning.test.ts` PASS；`memory-suite` DreamingV2 污点隔离 PASS（`.eval-results/phase-1/test-platform.log`） | 确定性内存库与 stub Reasoner 下完全成立；真实多日夜间 LLM 压缩下是否存在隐晦语义污染仍需 `UET-02` / `UET-04` 长周期验证 |
| `CLM-03` | **夜间 Dreaming 记忆巩固与防僵尸写入** | 定时/外部触发 Dreaming 提炼高信噪比日记与长期槽位，超时可中止且不覆写并发新事实 | `INTEGRATION_VERIFIED`；压缩去噪效果局部 `CONTRADICTED` | `packages/memory/src/dreaming.ts`、`apps/brain/src/dreaming-v2.ts`；`eval:l1` 与 `memory-suite` Dreaming 用例 PASS | **反例**：`pnpm eval:l2` 出现 3 条 `dreaming_compression` 单条漏召（`Q012`、`Q013`、`Q029`）；`memory-l3-smr-4arm.md` `SMR-045`（去噪高价值回忆）ActiveMind 0/2 失败；真实多日 LLM 夜间跑批未测 |
| `CLM-04` | **非线性人格情绪动力学与 0ms 体感预热** | `MoodVector` 随时间指数衰减，受 `0ms` 主评估与阻尼公式更新且恒在合法区间；进房快照 0ms 附带 `somaticPriming` 与 `somaticBias` | 动力学 `INTEGRATION_VERIFIED`；跨多日真实人格体感 `NOT_VERIFIED` | `packages/protocol/src/emotion-engine.ts`；`apps/brain/src/__tests__/affective-closure.test.ts`；`tests/security/redteam-r05-affect-manipulation.test.ts`；`verify:closure` Act 2（`primingLatencyMs=0.954ms`） | 缺少真实多日连续对话的人格维度一致性与盲测偏好评估（列入 `EXP-03` / `UET-04`） |
| `CLM-05` | **全双工实时语音 + Fast Brain v2 + 声画同步** | 语音流式零原始 `<seg/>` 泄露；barge-in 干净取消且不误播后台任务；半句预热复用与流式提前工具派发降低 TTFA；TTS 与 3D/Live2D 动作对齐 | 编排与规则 `INTEGRATION_VERIFIED`；真实多模态与托管 P1 `NOT_VERIFIED` / 局部 `CONTRADICTED` | `pnpm eval:golden` 29/29 PASS；`pnpm eval:orchestration` PASS（`zeroLeakRate=1`、`p95SegmentStartDriftMs=14ms`、`p95SegmentEndOverflowMs=8ms`）；`verify:closure` Act 3（18 checks PASS）；`tests/security/redteam-r04-voice-directive-tts.test.ts` PASS | **反例**：`docs/audit/voice-live-stress-report.md` 84 场景 Rubric 通过率仅 `67.9%`（27/84 失败，`monotony_motion` 54 次、`emotion_flip_missed` 9 次）；**未验证**：`GeminiDecisionProvider` / `OpenAiDecisionsProvider` 与 `voice.vad.endpoint_hint` 零中文实麦校准；真实 Paraformer/MiniMax/Fish 与 iOS Safari WebAudio 端到端时延未实测（列入 `UET-03`） |
| `CLM-06` | **3D VRM / 2D Live2D 具身渲染与 60fps 零分配热路径** | 3D VRM 与 2D Live2D 共享统一 `PerformanceScore` 可热切换；`useFrame` 帧循环零堆分配；渲染通过 LookDev QA 门禁 | 契约 `UNIT_VERIFIED`；零分配与渲染 QA 局部 `CONTRADICTED` | `pnpm capabilities:check` PASS（v2.4.0）；`apps/client` 46 文件 302 单测 PASS；`packages/live2d` 单测 PASS | **反例 1**：`apps/client/src/scene/CyberCreamLoft.tsx:483, 493` 在 `useFrame` 内逐帧调用返回新三元组数组的 `computeTurntableLightPosition()`；**反例 2**：G4 渲染 QA 留档 FAIL，G7/G8 无正式 `qa-gate` 归档且未接 CI（`UET-05`）；**反例 3**：`vite.config.ts:11` 硬编码 `D:/Neeko-Live2D`；**未验证**：iPhone 真机 60/30fps 与 `d93ae4d` UI 改版无自动测试 |
| `CLM-07` | **Agent 编排、远程 MCP 任务与 DeferredApproval 门禁** | 外部写入必须经审批冻结快照与 SQL CAS；远程编码与社交浏览器物理隔离且零密钥泄露；重启恢复零重复副作用 | 回环 `INTEGRATION_VERIFIED`；崩溃原子性 `CONTRADICTED`；容器 `NOT_VERIFIED` | `tests/integration/remote-task-e2e.test.ts`、`browser-domain.test.ts`、`sandbox-isolation.test.ts` PASS；`tests/security/redteam-r02-deferred-approval.test.ts`（20 族诱导 0 越权）PASS；`verify:closure` Act 4（19 checks PASS） | **反例 1（P1-2）**：`apps/brain/src/remote-task-coordinator.ts:338-381` `need_approval` 三步独立写库，中间崩溃留永久孤儿 `waiting_approval`；**反例 2（P1-3）**：`remote-task-coordinator.ts:183-184` `submitTask` 双事务写任务与会话；**反例 3（`verify:chaos` C4）**：4 并发会话下前台 `user_im` p99 两次实测 `50.02ms` 与 `80.49ms`（超 `<= 50ms` 阈值）；**未验证**：M6.2 真 Docker 容器重建恢复（`UET-01`） |
| `CLM-08` | **Runtime 云端 30 分钟空闲自动休眠与自进化安全闭环** | 单盒部署下 30 分钟无交互零空转流量与零定时器唤醒，支持 InstaBox auto-pause；自进化仅接受纯数值遥测或主人指令且锁死 L4 安全核 | 逻辑与护栏 `INTEGRATION_VERIFIED`；真云长稳与真实自进化 `NOT_VERIFIED` | `verify:closure` Act 5（30m 模拟空闲零流量）与 Act 6（纯数值 digest 零原文泄露）PASS；`verify:self-evo` 4/4 PASS；`tests/security/redteam-r03-self-evo-core.test.ts` PASS | **隐患**：`apps/gateway/src/main.ts:154-155` 单盒模式下飞书默认仍为 `ws` 长连接；`apps/mcp-host/src/mcp-server.ts:313` `keepAliveTimeout=0`；**未验证**：真实 InstaBox 30 分钟+ 挂机休眠曲线（`UET-04`）与真实端到端 PR 自进化增益（目前全靠 `HarnessPorts` 桩） |

---

## 2. 结论绑定元数据（可复现锚点）

- **Git Commit / Worktree**：`f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`（`main`），`modified=0`，`untracked=6`（`12.16temp/`）
- **运行环境**：Windows NT `10.0.26300.0` · AMD Ryzen 7 8845H · 31.31 GB RAM · Node `v22.24.0` · pnpm `11.21.0`
- **原始日志目录**：`.eval-results/phase-1/`（包含全仓 183 文件 Vitest 切片日志、`lint-arch.log`、`ci-hygiene.log`、`capabilities-check.log`、`validate-memory-dataset.log`、`eval-l1.log`、`eval-l2.log`、`eval-golden.log`、`eval-orchestration.log`、`eval-l3-dryrun.log`、`bench-mindmem.log`、`verify-closure.log`、`verify-all.log`、`verify-chaos-retry.log`、`typecheck.log`、`client-build.log`）
