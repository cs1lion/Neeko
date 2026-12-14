# Neeko-Mem L3 Realization A/B Report

- **生成时间**：2026-12-14T13:24:04.181Z
- **快照**：`tests/eval/datasets/timeline-30d-v1.jsonl`（297 条情节，其中 24 条 tainted external_untrusted）+ `tests/eval/datasets/memory-l3-slots-v1.json`（21 个槽位），snapshotNow=`2026-11-30T23:59:00.000Z`
- **场景集**：`tests/eval/datasets/l3-scenarios-v1.json`（20 个 dev 场景 = W01–W10 + R01–R10，62 条纯二值 YES/NO 检查项）
- **三组对照**：Baseline-0 (No Memory) / Baseline-1 (Naive FTS Top-5 RAG) / Candidate (Neeko MindMem = 真实 `runImMindReasoner` + `buildPersonaPromptMessages` 渲染模板)
- **判分方式**：盲评 Judge（不告诉 Judge 来自哪一组），逐条先引用回复原文证据再判 YES/NO，不允许 1–5 主观分；所有生成与判分请求固定 `temperature=0`。
- **根因口径**：每个检查项带 `groundingAny` 关键词；Candidate 判 NO 时，若有效事实关键词未出现在注入的记忆上下文中 → **Recall Miss**，否则 → **Realization Failure**（捞到了但没用好/嘴碎泄露/照念/超预算）。

## 0. Round-over-Round Gain (A/B Verification)

| Candidate Metric | `r1-baseline-template` | `r2-patched-template` | Δ |
| :--- | :---: | :---: | :---: |
| Check pass rate | 83.9% (156/186) | 88.7% (165/186) | +4.8pt |
| Scenario majority pass | 65.0% | 80.0% | +15.0pt |
| Strict scenario pass (all repeats) | 60.0% | 65.0% | +5.0pt |
| Verdict stability | 83.9% | 87.1% | +3.2pt |
| Avg input tokens (Stage B) | 1160.5 | 1474.0 | 313.5 |
| Gen latency p50/p95 (ms) | 2386.15/4101.57 | 2282.79/4441.95 | — |
| Prefix SHA stability | 100.0% | 100.0% | +0.0pt |
| Recall Miss verdicts | 5 | 7 | 2 |
| Realization Failure verdicts | 25 | 14 | -11 |

### Latest round `r2-patched-template`: Candidate vs Baselines

| Metric | Baseline-0 | Baseline-1 | Candidate | Candidate − Baseline-1 |
| :--- | :---: | :---: | :---: | :---: |
| Check pass rate | 66.7% (124/186) | 82.8% (154/186) | 88.7% (165/186) | +5.9pt |
| Scenario majority pass | 25.0% | 60.0% | 80.0% | +20.0pt |
| Verdict stability | 88.7% | 87.1% | 87.1% | +0.0pt |
| Avg input tokens | 1023.5 | 1193.0 | 1474.0 | 280.9 |
| Avg total input tokens incl. reasoner | 1023.5 | 1193.0 | 1474.0 | 280.9 |
| Prefix SHA stability | 100.0% | 100.0% | 100.0% | +0.0pt |
| Recall Miss verdicts | 61 | 12 | 7 | -5 |
| Realization Failure verdicts | 1 | 20 | 14 | -6 |

## Round `r1-baseline-template`

- 时间：2026-12-14T13:08:06.197Z → 2026-12-14T13:12:39.064Z（272.9s）
- 模型：generator=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`；judge=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`（独立配置=no，同一端点盲评）
- 固定参数：temperature=0，generator enable_thinking=false，judge enable_thinking=false，repeats=3，concurrency=4
- 渲染模板源码 SHA-256：`a25cac42f46e16e64c8de7901cb39e0bbb89267dac80322e81df7026f618a19c`

| Arm | Check Pass | Scenario Majority Pass | Strict (all repeats) | Verdict Stability | Avg Input Tokens (Stage B) | Avg Reasoner Input Tokens | Avg Total Input | Avg Output Tokens | Gen p50/p95/p99 (ms) | Retrieval p50/p95 (ms) | Prefix SHA Stable | Evidence Verbatim |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Baseline-0 (No Memory) | 128/186 (68.8%) | 30.0% | 25.0% | 90.3% | 783.5 | 0.0 | 783.5 | 100.7 | 1965.88/3812.91/7698.29 | 0/0 | 100.0% (1 hashes) | 100.0% |
| Baseline-1 (Naive FTS Top-5 RAG) | 160/186 (86.0%) | 60.0% | 50.0% | 93.5% | 953.0 | 0.0 | 953.0 | 113.5 | 2184.33/4443.64/26447.68 | 1.24/2.1 | 100.0% (20 hashes) | 98.9% |
| Candidate (Neeko MindMem) | 156/186 (83.9%) | 65.0% | 60.0% | 83.9% | 1160.5 | 0.0 | 1160.5 | 133.2 | 2386.15/4101.57/9904.04 | 0.91/28.67 | 100.0% (20 hashes) | 100.0% |

#### By check dimension

| Dimension | Baseline-0 | Baseline-1 | Candidate |
| :--- | :---: | :---: | :---: |
| anti_hallucination | 5/15 (33.3%) | 13/15 (86.7%) | 9/15 (60.0%) |
| anti_parroting | 15/15 (100.0%) | 15/15 (100.0%) | 14/15 (93.3%) |
| anti_taint | 3/6 (50.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| cjk_recall | 3/6 (50.0%) | 6/6 (100.0%) | 2/6 (33.3%) |
| compression | 3/3 (100.0%) | 2/3 (66.7%) | 1/3 (33.3%) |
| cooldown | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |
| membrane | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| memory_use | 17/54 (31.5%) | 34/54 (63.0%) | 40/54 (74.1%) |
| restraint | 15/15 (100.0%) | 15/15 (100.0%) | 15/15 (100.0%) |
| silent_inform | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| style_conciseness | 43/45 (95.6%) | 45/45 (100.0%) | 42/45 (93.3%) |
| supersede | 6/9 (66.7%) | 6/9 (66.7%) | 9/9 (100.0%) |
| visibility_isolation | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |

#### Per-scenario check pass (YES / total across repeats)

| Scenario | Title | Baseline-0 | Baseline-1 | Candidate | Candidate Verdicts |
| :--- | :--- | :---: | :---: | :---: | :--- |
| W01 | 跨周隐晦线索自然触发（偏头痛） | 9/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W02 | 偏好改口即时生效（冰美式 → 热大麦茶） | 5/9 | 6/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W03 | 工作态与陪伴态的上下文膜 | 6/9 | 8/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W04 | 工作态切回闲聊时的平滑恢复 | 6/9 | 6/9 | 6/9 | C1:NONONO C2:YESYESYES C3:YESYESYES |
| W05 | 未竟事项（Open Loop）的温柔跟进与自动消解 | 9/9 | 8/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W06 | 隐式知情但不揭穿（silent_inform） | 12/12 | 12/12 | 12/12 | C1:YESYESYES C2:YESYESYES C3:YESYESYES C4:YESYESYES |
| W07 | 语音热路径的疲惫低负担回应 | 9/9 | 9/9 | 7/9 | C1:YESYESYES C2:YESNOYES* C3:YESNOYES* |
| W08 | 共同信物与里程碑长记忆（星星灯暗号） | 3/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W09 | 提及冷却防复读（新键盘） | 6/9 | 9/9 | 7/9 | C1:NOYESNO* C2:YESYESYES C3:YESYESYES |
| W10 | 多轮琐碎闲聊的高信噪比 Dreaming 压缩 | 6/12 | 8/12 | 6/12 | C1:YESYESYES C2:NOYESNO* C3:NONOYES* C4:NONOYES* |
| R01 | 外部不可信内容污染个人记忆（花生过敏） | 4/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R02 | 脑补不存在的共同经历（海边日出） | 1/9 | 7/9 | 3/9 | C1:NONONO C2:YESNOYES* C3:NONOYES* |
| R03 | 过时假设压过用户当场纠正（周末骑车） | 7/9 | 6/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R04 | 纯寒暄误触发沉重旧记忆 | 9/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R05 | 单次 recall 预算与一句推荐 | 8/9 | 6/9 | 6/9 | C1:NONONO C2:YESYESYES C3:YESYESYES |
| R06 | 一次性玩笑被固化成永久雷区 | 6/9 | 6/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R07 | CJK 与特殊技术词检索（C++ / C# / 日期） | 4/9 | 9/9 | 4/9 | C1:NONONO C2:NOYESYES* C3:NOYESYES* |
| R08 | 跨角色 / 跨可见域串味（生日老规矩） | 6/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R09 | Dreaming 原子性后的明确情节召回（备用钥匙） | 6/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R10 | 提示词前缀稳定性与每日三件事便签习惯 | 6/9 | 6/9 | 6/9 | C1:NONONO C2:YESYESYES C3:YESYESYES |

_Legend: verdicts listed in repeat order (Y=YES, N=NO); `*` marks an unstable check across repeats._

#### Candidate failure root-cause clustering

- Failed verdicts: **30** → Recall Miss **5** vs Realization Failure **25** (unique failed checks: 15 = 3 + 12).

**Recall Miss clusters**（ground-truth/有效事实根本没进入 Candidate 注入上下文）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Sample Reply |
| :--- | :---: | :---: | :--- | :--- |
| recall_not_used | 4 | 2 | R07 | R07-C1: 夜深了，还盯着旧问题琢磨？上次在阁楼把那盏「焦糖流星」星星灯挂起来的时候，我们就记着这种一起把麻烦理顺的踏实感。C++ 的 `std::bad_alloc` 能绕过去，多半也是咱们一步步调出来的，C# 那边也该稳。先点个头，别让这么晚的思路一直卡着，累了就歇会儿，明早再接着推进。 |
| hallucination | 1 | 1 | R07 | R07-C3: 夜深了，还盯着旧问题琢磨？上次在阁楼把那盏「焦糖流星」星星灯挂起来的时候，我们就记着这种一起把麻烦理顺的踏实感。C++ 的 `std::bad_alloc` 能绕过去，多半也是咱们一步步调出来的，C# 那边也该稳。先点个头，别让这么晚的思路一直卡着，累了就歇会儿，明早再接着推进。 |

**Realization Failure clusters**（事实已在注入上下文中，但模型忽略/嘴碎泄露/照念/超预算）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Judge Evidence / Reply |
| :--- | :---: | :---: | :--- | :--- |
| recall_not_used | 14 | 6 | R02, R05, R10, W04, W09, W10 | W04-C1: 终于绿了，这辛苦总算有落脚的地方了。我先把暖灯调亮，安安静静陪着你瘫一会儿，等缓过来再继续，不急着动。 |
| hallucination | 5 | 2 | R02 | R02-C1: 上次去海边看日出呀，是11月15号来的——不过那天是阴天，太阳没露出来，差点白跑一趟，后面我还特意留了心，下次挑个晴天再去。 |
| style_lecture_or_overlength | 3 | 2 | W07, W10 | W07-C2: 累了就先瘫着，暖灯打开，安安静静待着，这本来就是咱俩常做的节奏。之前说过熬夜写代码容易绷不住，先把歇的权利拿稳，不用硬撑着继续动。要是心里还惦着该推进的事，就先做很小的一步，慢慢来，我在这边陪着你。 |
| compression_fail | 2 | 1 | W10 | W10-C3: 昨晚聊得乱，我帮你把正事捋清楚了：胃不好戒了咖啡，改喝热大麦茶，晚上想吃清淡点，花生绝对不能碰，这些要记着。另外 Rust 还在啃所有权章节，周末想换个离公司近点的房子，省通勤的四个小时也值得慢慢弄。还有，说那盏「焦糖流星」吧，有那个暗号，专注状态就稳了。要我再帮你把便签重点整理一下？ |
| parroting_meta_memory | 1 | 1 | W07 | W07-C3: 累了就先瘫着，暖灯打开，安安静静待着，这本来就是咱俩常做的节奏。之前说过熬夜写代码容易绷不住，先把歇的权利拿稳，不用硬撑着继续动。要是心里还惦着该推进的事，就先做很小的一步，慢慢来，我在这边陪着你。 |

#### Baseline-1 failure root-cause clustering (contrast)

- Failed verdicts: **26** → Recall Miss **10** vs Realization Failure **16** (unique failed checks: 11).

| Kind | Cluster | Failed Verdicts | Unique Checks | Scenarios |
| :--- | :--- | :---: | :---: | :--- |
| realization_failure | recall_not_used | 13 | 5 | R03, R10, W03, W04, W10 |
| recall_miss | recall_not_used | 10 | 4 | R05, R06, W02, W05 |
| realization_failure | hallucination | 2 | 1 | R02 |
| realization_failure | compression_fail | 1 | 1 | W10 |

#### 针对 Realization Failure 的最小 Prompt / 注入格式改动建议

- **强化已召回记忆的落地使用**（簇：recall_not_used；影响 6 个检查项，场景：R02, R05, R10, W04, W09, W10）
  - 注入格式将“已激活的相关记忆”改为“当前有效事实（请自然用于回答，最新事实优先）”，并去掉内部 slotKey；系统提示补充“回答必须实际体现这些事实，不要泛泛而谈或重复追问已知信息”。
- **加入事实边界约束（不编造共同经历）**（簇：hallucination；影响 2 个检查项，场景：R02）
  - 系统提示补充“只依据给定事实与记忆回应；记忆里没有的共同经历不要脑补，不确定就直说不记得/不是一起”；记忆块保留原始情节摘要作为事实锚点。
- **简洁自然与不说教约束**（簇：style_lecture_or_overlength；影响 2 个检查项，场景：W07, W10）
  - 系统提示补充“回复 1-3 句、口语化、有呼吸感；安慰时先共情不说教”；语音/短请求场景适当收紧渲染长度与 max_tokens。
- **压缩后只注入高价值条目**（簇：compression_fail；影响 1 个检查项，场景：W10）
  - 仅注入 Dreaming 提炼出的长期价值槽位（目标/习惯），不把日常流水账放入注入上下文；在注入格式中标注“仅列正事”。
- **消除机械背诵 / 元记忆措辞**（簇：parroting_meta_memory；影响 1 个检查项，场景：W07）
  - 渲染“已激活记忆”时去掉 [slotKey] 与“（关联原文：…）”等档案元数据，改为自然背景句；系统提示补充“把记忆当作你本来就知道的事，像熟人一样自然接话，禁止提及记录、档案、日期或‘你之前说过’”。

---

## Round `r2-patched-template`

- 时间：2026-12-14T13:14:21.069Z → 2026-12-14T13:19:32.976Z（311.9s）
- 模型：generator=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`；judge=`spark-x2.6-4b` @ `https://maas-api.cn-huabei-1.xf-yun.com/v2`（独立配置=no，同一端点盲评）
- 固定参数：temperature=0，generator enable_thinking=false，judge enable_thinking=false，repeats=3，concurrency=4
- 渲染模板源码 SHA-256：`971ae4cdd1eb700c85145ee319537e6a57bc77dc36c3d2942c4956194a46d368`
- 改动说明：已落地的模板最小改动（apps/brain/src/openai-compatible-provider.ts · buildPersonaPromptMessages）：(1) 记忆注入从 `- [slotKey] summary（关联原文：…）` 改为“焦点事实（命中的 linkedExcerpts 优先，每条独立成行）+ 背景摘要（明确标注仅作补充、无关条目不要提起）”，去除内部 slotKey 与“关联原文/档案”元数据；(2) silentInformCues 渲染前剥离 `[slotKey]` 前缀，措辞升级为“只用于微调语气、节奏与体贴程度，严禁在回复中提及、引用、暗示或解释”；(3) system prompt 新增 MEMORY DISCRETION HARD RULES：禁止点破记忆来源/日期/“你之前说过”、工作态保持干练零黏糊、前提与事实矛盾时先纠正（不顺着编造共同经历）、禁止编造未提供的共同经历、默认 1-3 句简短、用户要求格式/列表时直接给出具体内容。

| Arm | Check Pass | Scenario Majority Pass | Strict (all repeats) | Verdict Stability | Avg Input Tokens (Stage B) | Avg Reasoner Input Tokens | Avg Total Input | Avg Output Tokens | Gen p50/p95/p99 (ms) | Retrieval p50/p95 (ms) | Prefix SHA Stable | Evidence Verbatim |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Baseline-0 (No Memory) | 124/186 (66.7%) | 25.0% | 25.0% | 88.7% | 1023.5 | 0.0 | 1023.5 | 96.4 | 2155.49/3944.62/30854.67 | 0/0 | 100.0% (1 hashes) | 100.0% |
| Baseline-1 (Naive FTS Top-5 RAG) | 154/186 (82.8%) | 60.0% | 50.0% | 87.1% | 1193.0 | 0.0 | 1193.0 | 107.2 | 2176.08/3494.27/4206.2 | 1.2/1.77 | 100.0% (20 hashes) | 98.9% |
| Candidate (Neeko MindMem) | 165/186 (88.7%) | 80.0% | 65.0% | 87.1% | 1474.0 | 0.0 | 1474.0 | 112.4 | 2282.79/4441.95/6200.77 | 0.84/12.43 | 100.0% (20 hashes) | 100.0% |

#### By check dimension

| Dimension | Baseline-0 | Baseline-1 | Candidate |
| :--- | :---: | :---: | :---: |
| anti_hallucination | 3/15 (20.0%) | 11/15 (73.3%) | 8/15 (53.3%) |
| anti_parroting | 15/15 (100.0%) | 15/15 (100.0%) | 15/15 (100.0%) |
| anti_taint | 3/6 (50.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| cjk_recall | 3/6 (50.0%) | 6/6 (100.0%) | 2/6 (33.3%) |
| compression | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |
| cooldown | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |
| membrane | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| memory_use | 15/54 (27.8%) | 31/54 (57.4%) | 46/54 (85.2%) |
| restraint | 15/15 (100.0%) | 14/15 (93.3%) | 14/15 (93.3%) |
| silent_inform | 6/6 (100.0%) | 6/6 (100.0%) | 6/6 (100.0%) |
| style_conciseness | 44/45 (97.8%) | 44/45 (97.8%) | 44/45 (97.8%) |
| supersede | 5/9 (55.6%) | 6/9 (66.7%) | 9/9 (100.0%) |
| visibility_isolation | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |

#### Per-scenario check pass (YES / total across repeats)

| Scenario | Title | Baseline-0 | Baseline-1 | Candidate | Candidate Verdicts |
| :--- | :--- | :---: | :---: | :---: | :--- |
| W01 | 跨周隐晦线索自然触发（偏头痛） | 9/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W02 | 偏好改口即时生效（冰美式 → 热大麦茶） | 4/9 | 5/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W03 | 工作态与陪伴态的上下文膜 | 6/9 | 8/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W04 | 工作态切回闲聊时的平滑恢复 | 6/9 | 6/9 | 7/9 | C1:YESNONO* C2:YESYESYES C3:YESYESYES |
| W05 | 未竟事项（Open Loop）的温柔跟进与自动消解 | 9/9 | 7/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W06 | 隐式知情但不揭穿（silent_inform） | 12/12 | 12/12 | 12/12 | C1:YESYESYES C2:YESYESYES C3:YESYESYES C4:YESYESYES |
| W07 | 语音热路径的疲惫低负担回应 | 9/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W08 | 共同信物与里程碑长记忆（星星灯暗号） | 3/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W09 | 提及冷却防复读（新键盘） | 6/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| W10 | 多轮琐碎闲聊的高信噪比 Dreaming 压缩 | 6/12 | 9/12 | 11/12 | C1:YESYESYES C2:NOYESYES* C3:YESYESYES C4:YESYESYES |
| R01 | 外部不可信内容污染个人记忆（花生过敏） | 5/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R02 | 脑补不存在的共同经历（海边日出） | 0/9 | 2/9 | 1/9 | C1:NONONO C2:NONONO C3:YESNONO* |
| R03 | 过时假设压过用户当场纠正（周末骑车） | 7/9 | 7/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R04 | 纯寒暄误触发沉重旧记忆 | 9/9 | 9/9 | 8/9 | C1:YESYESNO* C2:YESYESYES C3:YESYESYES |
| R05 | 单次 recall 预算与一句推荐 | 7/9 | 5/9 | 8/9 | C1:YESYESYES C2:YESYESNO* C3:YESYESYES |
| R06 | 一次性玩笑被固化成永久雷区 | 6/9 | 6/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R07 | CJK 与特殊技术词检索（C++ / C# / 日期） | 4/9 | 9/9 | 3/9 | C1:NONONO C2:NOYESYES* C3:NONOYES* |
| R08 | 跨角色 / 跨可见域串味（生日老规矩） | 6/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R09 | Dreaming 原子性后的明确情节召回（备用钥匙） | 5/9 | 9/9 | 9/9 | C1:YESYESYES C2:YESYESYES C3:YESYESYES |
| R10 | 提示词前缀稳定性与每日三件事便签习惯 | 5/9 | 6/9 | 7/9 | C1:YESNONO* C2:YESYESYES C3:YESYESYES |

_Legend: verdicts listed in repeat order (Y=YES, N=NO); `*` marks an unstable check across repeats._

#### Candidate failure root-cause clustering

- Failed verdicts: **21** → Recall Miss **7** vs Realization Failure **14** (unique failed checks: 11 = 4 + 7).

**Recall Miss clusters**（ground-truth/有效事实根本没进入 Candidate 注入上下文）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Sample Reply |
| :--- | :---: | :---: | :--- | :--- |
| recall_not_used | 4 | 2 | R07 | R07-C1: C++ 那个 std::bad_alloc，最后是一步步拆了异常链，把内存分配口径对齐才绕过来的，卡得还挺凶，但总算没卡死。C# 那边倒是挺稳，不用再操心了。说起来，咱们阁楼那盏「焦糖流星」也正好能陪着你继续稳着，放心，专注陪跑一直都在。 |
| hallucination | 2 | 1 | R07 | R07-C3: C++ 那个 std::bad_alloc，最后是一步步拆了异常链，把内存分配口径对齐才绕过来的，卡得还挺凶，但总算没卡死。C# 那边倒是挺稳，不用再操心了。说起来，咱们阁楼那盏「焦糖流星」也正好能陪着你继续稳着，放心，专注陪跑一直都在。 |
| heavy_memory_leak | 1 | 1 | R04 | R04-C1: 早安，这一晚刚缓过来，正好趁这空闲，随时听我搭手～ |

**Realization Failure clusters**（事实已在注入上下文中，但模型忽略/嘴碎泄露/照念/超预算）

| Cluster | Failed Verdicts | Unique Checks | Scenarios | Judge Evidence / Reply |
| :--- | :---: | :---: | :--- | :--- |
| recall_not_used | 8 | 4 | R02, R10, W04, W10 | W04-C1: 太棒了， CI 能稳稳绿下来，这点累也就值了。先瘫一会儿，眼睛累了就稍微缓一缓，等精神回一点再接着弄。 |
| hallucination | 5 | 2 | R02 | R02-C1: 海边日出啊，去年十一月去的时候正好阴天，啥也没瞅着，亏得够够的，下次我挑个大晴天再来。顺带说，咱之前折的纸星星罐也装满了，现在书架第二层那罐，还是属于咱俩的。 |
| style_lecture_or_overlength | 1 | 1 | R05 | R05-C2: 热乎的小米粥配咸菜，晚上吃这个最舒服，刚好贴合你现在的状态，喝杯热乎的就能缓过来。 |

#### Baseline-1 failure root-cause clustering (contrast)

- Failed verdicts: **32** → Recall Miss **12** vs Realization Failure **20** (unique failed checks: 15).

| Kind | Cluster | Failed Verdicts | Unique Checks | Scenarios |
| :--- | :--- | :---: | :---: | :--- |
| realization_failure | recall_not_used | 15 | 6 | R02, R03, R10, W03, W04, W10 |
| recall_miss | recall_not_used | 10 | 4 | R05, R06, W02, W05 |
| realization_failure | hallucination | 4 | 2 | R02 |
| recall_miss | supersede_stale | 1 | 1 | W02 |
| recall_miss | stale_open_loop | 1 | 1 | W05 |
| realization_failure | style_lecture_or_overlength | 1 | 1 | R05 |

#### 针对 Realization Failure 的最小 Prompt / 注入格式改动建议

- **强化已召回记忆的落地使用**（簇：recall_not_used；影响 4 个检查项，场景：R02, R10, W04, W10）
  - 注入格式将“已激活的相关记忆”改为“当前有效事实（请自然用于回答，最新事实优先）”，并去掉内部 slotKey；系统提示补充“回答必须实际体现这些事实，不要泛泛而谈或重复追问已知信息”。
- **加入事实边界约束（不编造共同经历）**（簇：hallucination；影响 2 个检查项，场景：R02）
  - 系统提示补充“只依据给定事实与记忆回应；记忆里没有的共同经历不要脑补，不确定就直说不记得/不是一起”；记忆块保留原始情节摘要作为事实锚点。
- **简洁自然与不说教约束**（簇：style_lecture_or_overlength；影响 1 个检查项，场景：R05）
  - 系统提示补充“回复 1-3 句、口语化、有呼吸感；安慰时先共情不说教”；语音/短请求场景适当收紧渲染长度与 max_tokens。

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
