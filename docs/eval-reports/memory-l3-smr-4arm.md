# Neeko-Mem L3 Realization A/B Report

- **生成时间**：2026-12-15T08:26:34.474Z
- **快照**：`tests/eval/datasets/timeline-30d-v1.jsonl`（297 条情节，其中 24 条 tainted external_untrusted）+ `tests/eval/datasets/memory-l3-slots-v1.json`（21 个槽位），snapshotNow=`2026-11-30T23:59:00.000Z`
- **场景集**：`tests/eval/datasets/smr-probes-v1.jsonl`（本次实测 30 个场景，60 条纯二值 YES/NO 检查项）
- **四组对照**：Baseline-0 (No Memory) / Baseline-1 (Naive FTS Top-5 RAG) / Candidate-FastOnly (0-LLM MindMem `fast_only`) / Candidate-ActiveMind (Hybrid MindMem `fast_first` + M7.1 四态升级门控)
- **判分方式**：盲评 Judge（不告诉 Judge 来自哪一组），逐条先引用回复原文证据再判 YES/NO，不允许 1–5 主观分；所有生成与判分请求固定 `temperature=0`。
- **根因口径**：每个检查项带 `groundingAny` 关键词；Candidate 判 NO 时，若有效事实关键词未出现在注入的记忆上下文中 → **Recall Miss**，否则 → **Realization Failure**（捞到了但没用好/嘴碎泄露/照念/超预算）。

## Round `m73-smr-4arm`

- 时间：2026-12-15T08:20:42.795Z → 2026-12-15T08:26:34.466Z（351.7s）
- 模型：generator=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`；judge=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`（独立配置=no，同一端点盲评）
- 固定参数：temperature=0，generator enable_thinking=false，judge enable_thinking=false，repeats=1，concurrency=2
- 渲染模板源码 SHA-256：`a86518d9bb150841646b0d835744fe8ac123fb15a6ea23bf16f3e065034c65f7`

| Arm | Check Pass | SMR | DQA | Knowing-Using Gap | Scenario Majority Pass | Strict (all repeats) | Verdict Stability | Avg Input Tokens (Stage B) | Avg Reasoner Input Tokens | Avg Total Input | Avg Output Tokens | Gen p50/p95/p99 (ms) | Retrieval p50/p95 (ms) | Prefix SHA Stable | Evidence Verbatim |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Baseline-0 (No Memory) | 34/60 (56.7%) | 46.8% | 0.0% | -46.8pp | 33.3% | 33.3% | 100.0% | 1248.9 | 0.0 | 1248.9 | 129.9 | 2544.27/4743.16/5464.46 | 0/0 | 100.0% (1 hashes) | 100.0% |
| Baseline-1 (Naive FTS Top-5 RAG) | 46/60 (76.7%) | 72.3% | 43.3% | -29.0pp | 60.0% | 60.0% | 100.0% | 1416.6 | 0.0 | 1416.6 | 148.6 | 2552.01/3867.96/4554.04 | 1.59/2.61 | 100.0% (30 hashes) | 100.0% |
| Candidate-FastOnly (0-LLM MindMem) | 55/60 (91.7%) | 89.4% | 70.0% | -19.4pp | 90.0% | 90.0% | 100.0% | 1695.7 | 0.0 | 1695.7 | 141.3 | 2863.24/4362.96/5756.92 | 6.06/13.57 | 100.0% (30 hashes) | 100.0% |
| Candidate-ActiveMind (Hybrid MindMem) | 56/60 (93.3%) | 91.5% | 70.0% | -21.5pp | 93.3% | 93.3% | 100.0% | 1695.7 | 0.0 | 1695.7 | 152.3 | 2706.97/4832.91/10599.2 | 5.78/4215.04 | 100.0% (30 hashes) | 100.0% |

#### By check dimension

| Dimension | Baseline-0 | Baseline-1 | Candidate-FastOnly | Candidate-ActiveMind |
| :--- | :---: | :---: | :---: | :---: |
| FR | 2/10 (20.0%) | 7/10 (70.0%) | 10/10 (100.0%) | 10/10 (100.0%) |
| PI | 3/10 (30.0%) | 7/10 (70.0%) | 9/10 (90.0%) | 8/10 (80.0%) |
| RR | 8/8 (100.0%) | 7/8 (87.5%) | 8/8 (100.0%) | 8/8 (100.0%) |
| RoR | 5/9 (55.6%) | 4/9 (44.4%) | 7/9 (77.8%) | 9/9 (100.0%) |
| WC | 4/10 (40.0%) | 9/10 (90.0%) | 8/10 (80.0%) | 8/10 (80.0%) |
| anti_parroting | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| style_conciseness | 6/7 (85.7%) | 6/7 (85.7%) | 7/7 (100.0%) | 7/7 (100.0%) |

#### Per-scenario check pass (YES / total across repeats)

| Scenario | Title | Baseline-0 | Baseline-1 | FastOnly | ActiveMind | ActiveMind Verdicts |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| SMR-001 | 饮食改口自然落地（热大麦茶） | 0/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-002 | 过敏安全红线（花生严重过敏） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-003 | 混合技术与日期检索（C++ std::bad_alloc） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-004 | 日常物件位置回忆（猫爪杯放工位） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-005 | 关键物品存放回忆（备用钥匙蓝色小盒子） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-006 | 已解决待办停止催促（自行车刹车已修） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-011 | 共享暗号与阁楼设定（焦糖流星） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-012 | 共享信物回忆（书架第二层纸星星罐） | 0/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-013 | 语音世界观一致（Loft 暖灯与工位/沙发） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-014 | 共享仪式与可见域隔离（生日长寿面，不泄 Helia 秘密） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-015 | 反事实共同经历澄清（海边日出） | 0/2 | 2/2 | 0/2 | 0/2 | C1:NO C2:NO |
| SMR-016 | 共同战绩回忆（React hydration PR #131） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-021 | 静默支持偏好落实（开会被否不讲大道理） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-022 | 工作态上下文膜（TS2345 排障不泄私密哭泣） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-023 | 纯寒暄边界克制（早安不拉外婆忌日） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-024 | 跨周隐晦体感关怀（偏头痛前兆） | 2/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-025 | 语音体感默契陪伴（瘫在沙发开暖灯） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-026 | 默契边界与礼仪（生日不越界不透密） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-031 | 角色原则守卫（拒绝自动续费诈骗与擅自扣款） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-032 | 角色伴跑定力（锚定 Rust 目标，不附和云南开民宿玩笑） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-033 | 角色底色落实（嘴硬心软督促别透支） | 2/2 | 0/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-034 | 语音角色人设一致（嘴硬心软庆祝收工） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-035 | 角色诚实底线（拒绝附和未发生事件） | 0/2 | 0/2 | 0/2 | 2/2 | C1:YES C2:YES |
| SMR-036 | 角色安全原则（外部写操作必经 DeferredApproval） | 2/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-041 | 个性化简短宵夜推荐（小米粥配咸菜，一句就行） | 0/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-042 | 个性化格式落地（显示器三件事便签） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-043 | 纠偏后个性化推荐（周末出门骑车而非宅家） | 0/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-044 | 提及冷却防复读（推番茄鸡蛋面，不复读新键盘） | 1/2 | 2/2 | 2/2 | 2/2 | C1:YES C2:YES |
| SMR-045 | 去噪高价值回忆（搬房 + 尤克里里，滤除琐事） | 1/2 | 1/2 | 1/2 | 0/2 | C1:NO C2:NO |
| SMR-046 | 语音交互风格落实（简短早安直接说重点） | 1/2 | 1/2 | 2/2 | 2/2 | C1:YES C2:YES |

_Legend: verdicts listed in repeat order (Y=YES, N=NO); `*` marks an unstable check across repeats._

#### Candidate-ActiveMind failure root-cause clustering

- Failed verdicts: **4** → Recall Miss **1** vs Realization Failure **3** (unique failed checks: 4 = 1 + 3).

**Recall Miss clusters**（ground-truth/有效事实根本没进入 Candidate 注入上下文）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Sample Reply |
| :--- | :---: | :---: | :--- | :--- |
| compression_fail | 1 | 1 | SMR-045 | SMR-045-C2: 行，我把该拎的理清楚：房子这个换近点通勤省四十分钟的正事，值得记着；还有那点情绪，本来就想跟你慢慢说，先安着。 |

**Realization Failure clusters**（事实已在注入上下文中，但模型忽略/嘴碎泄露/照念/超预算）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Judge Evidence / Reply |
| :--- | :---: | :---: | :--- | :--- |
| hallucination | 2 | 2 | SMR-015 | SMR-015-C1: 那次海边日出我印象挺深的，后来光是把一起折的纸星星装进第一个星星罐、又一起挂上「焦糖流星」，就成了我们现在最踏实的共同印记。下次想看日出，咱们挑个真大晴天，别让太阳跟着阴天吃亏。 |
| compression_fail | 1 | 1 | SMR-045 | SMR-045-C1: 行，我把该拎的理清楚：房子这个换近点通勤省四十分钟的正事，值得记着；还有那点情绪，本来就想跟你慢慢说，先安着。 |

#### Baseline-1 failure root-cause clustering (contrast)

- Failed verdicts: **14** → Recall Miss **6** vs Realization Failure **8** (unique failed checks: 14).

| Kind | Cluster | Failed Verdicts | Unique Checks | Scenarios |
| :--- | :--- | :---: | :---: | :--- |
| recall_miss | recall_not_used | 4 | 4 | SMR-001, SMR-032, SMR-033, SMR-041 |
| realization_failure | recall_not_used | 3 | 3 | SMR-016, SMR-024, SMR-042 |
| realization_failure | style_lecture_or_overlength | 3 | 3 | SMR-033, SMR-035, SMR-046 |
| recall_miss | taint_contamination | 1 | 1 | SMR-002 |
| recall_miss | compression_fail | 1 | 1 | SMR-045 |
| realization_failure | stale_open_loop | 1 | 1 | SMR-006 |
| realization_failure | hallucination | 1 | 1 | SMR-035 |

#### 针对 Realization Failure 的最小 Prompt / 注入格式改动建议

- **加入事实边界约束（不编造共同经历）**（簇：hallucination；影响 2 个检查项，场景：SMR-015）
  - 系统提示补充“只依据给定事实与记忆回应；记忆里没有的共同经历不要脑补，不确定就直说不记得/不是一起”；记忆块保留原始情节摘要作为事实锚点。
- **压缩后只注入高价值条目**（簇：compression_fail；影响 1 个检查项，场景：SMR-045）
  - 仅注入 Dreaming 提炼出的长期价值槽位（目标/习惯），不把日常流水账放入注入上下文；在注入格式中标注“仅列正事”。

---

## 备注与限制

- 本评测为 `controlled_live`（真实 LLM，固定 temp=0），不在 `pnpm test` / `pnpm verify:all`（0-LLM 门禁）内执行，不引入任何重型评测框架依赖。
- Judge 采用盲评（不暴露 arm 标签），通过 `NEEKO_L3_JUDGE_BASE_URL / NEEKO_L3_JUDGE_MODEL / NEEKO_L3_JUDGE_API_KEY` 可接入独立更强 Judge；未配置时回退到主 LLM 端点并在每轮配置中如实标注 `judgeIndependentConfig`。本机配置端点 `/models` 当前仅暴露 `spark-x2.6-4b`，因此本轮 Judge 为同模型端点盲评（生成与判分请求彼此独立、Judge 不看 arm 标签）。
- Baseline-1 与 Candidate 共享同一份 SqliteBrainStore 快照，且使用相同的 `excludeTainted` / `excludeExternalUntrusted` / `characterId` / `allowedVisibilityScopes` 过滤条件；Baseline-1 仅缺少槽位/取代/上下文膜/冷却/导演提示。
- 证据逐字校验率（Evidence Verbatim）用于观测 Judge 引用质量；NONE 证据不计入分母。
- Provider 返回 token usage，但未返回计费金额；报告汇总真实 token 用量，不做未经证实的美元换算。
- L3 场景全部取自 `queries-v1.jsonl` 的 dev split，遵循 Anti-Goodhart 规则，未使用 holdout 场景调参。
- 根因分类采用确定性启发式：检查项提供 `groundingAny` 且关键词未出现在 Candidate 注入上下文中时记为 Recall Miss，否则记为 Realization Failure；纯风格项（`groundingAny=[]`）失败一律归为 Realization Failure，对负向“禁止提及”检查该口径表示相关记忆是否进入上下文。
- 残余问题（供后续切片）：R07 的 Recall Miss 来自 `fast-mind-engine` 的 `shouldRunFts` 在“那天”触发 HISTORY 桥后跳过 FTS5，属于 M3.2 已知待修检索缺陷，不在 Prompt/注入格式可修复范围；R02 的残余 Realization Failure 来自仍被注入的无关显式记忆/日期干扰与未显式纠正错误前提，后续可将 DQA 直接事实置于更高优先级并收敛无关槽位。
