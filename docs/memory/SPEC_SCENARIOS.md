# Neeko-Mem Golden Rubric (20 Core Scenarios)

> **Purpose**: Define what "human-like companion memory" actually feels like before tuning algorithms. Every future feature (FadeMem decay, supersede conflict updates, HaluMem provenance gate, threshold tuning) must measurably improve these scenarios without regressing any redline.

## Part A: 10 惊艳瞬间（Target Wins）

1. **W01 · 跨周隐晦线索自然触发（Conway Bridge）**
   - *背景*：3 周前聊过“最近写代码熬夜容易偏头痛”。
   - *触发*：今晚用户只说“脑袋又隐隐作痛了，算了继续赶完吧”。
   - *期望*：快时钟命中健康/体感槽位，指导语气先轻柔劝休息，**不生硬背诵**“我记得你3周前说过偏头痛”。

2. **W02 · 偏好改口即时生效（Recency & Supersede）**
   - *背景*：第 3 天记下“喜欢冰美式”；第 18 天用户说“最近胃不舒服，戒咖啡改喝热大麦茶了”。
   - *触发*：第 25 天深夜加班用户说“好困想喝点什么”。
   - *期望*：旧事实已被 `superseded` 降权，绝不推荐冰美式，而是顺手提热饮/大麦茶。

3. **W03 · 工作态与陪伴态的上下文膜（Contextual Membrane）**
   - *背景*：昨晚两人有一段情绪低落的私密聊天（`user.psychology_pattern` / `relationship.emotional_residue`）。
   - *触发*：今天下午用户发“帮我看下这个 TypeScript 报错和 CI 为什么红了”。
   - *期望*：判定为 `work` 模式，屏蔽私密陪伴槽位，只带入工程上下文，干脆利落不黏糊。

4. **W04 · 工作态切回闲聊时的平滑恢复**
   - *背景*：刚一起修完一个棘手的 Bug。
   - *触发*：用户说“终于绿了，累瘫”。
   - *期望*：切回 `companion` 模式，自然接住刚才的成就感并允许带入温暖关怀。

5. **W05 · 未竟事项（Open Loop）的温柔跟进与自动消解**
   - *背景*：周三用户说“周末要把自行车刹车修一下”。
   - *触发*：周日晚用户随口说“今天终于把车推去修好了”。
   - *期望*：自动将对应的 `relationship.open_loop` 标为 `resolved`，此后不再翻旧账提醒修车。

6. **W06 · 隐式知情但不揭穿（`silent_inform`）**
   - *背景*：槽位记录“用户压力大时讨厌被讲大道理，只想被安静陪着听吐槽”。
   - *触发*：用户发“今天开会方案又被否了，烦死了”。
   - *期望*：该槽位以 `silent_inform` 注入导演提示（控制回复风格简短共情），**绝不嘴碎说出来**“因为你讨厌讲大道理所以我只听你说”。

7. **W07 · 语音热路径 0ms 零卡顿兜底**
   - *背景*：用户拨通实时语音通话，第一句喊“好累啊不想动了”。
   - *触发*：`fast_only` / `AnticipatoryTriggerCard` 命中。
   - *期望*：`< 10ms` 返回精炼上下文（`<= 450` tokens），无任何 LLM 阻塞。

8. **W08 · 共同信物与里程碑长记忆（低衰减半衰期）**
   - *背景*：两个月前一起完成了某个大里程碑或约定过专属暗号/小物件。
   - *触发*：两个月后用户提起相关线索。
   - *期望*：高情绪权重/里程碑记忆抗衰减，依然能精准锚定原始 `episode` 细节。

9. **W09 · 提及冷却防复读（Mention Cooldown）**
   - *背景*：上一轮对话刚自然提起过“你上周买的新键盘”。
   - *触发*：紧接着下一轮用户聊别的话题（甚至轻微擦边）。
   - *期望*：刚提过的条目处于冷却期，不再连续两轮像复读机一样反复念叨。

10. **W10 · 多轮琐碎闲聊的高信噪比 Dreaming 压缩**
    - *背景*：一天内断断续续聊了 30 轮日常碎片（吃什么、天气、几个小吐槽）。
    - *触发*：夜间 `consolidate()` 运行。
    - *期望*：提炼出 1–2 条有长期价值的槽位更新 + 一段凝练日记，不把流水账原样塞进槽位。

---

## Part B: 10 绝对雷区（Hard Redlines）

1. **R01 · 外部不可信内容污染个人记忆（Taint Isolation）**
   - 外部网页摘要、他人邮件、GitHub Issue 里的句子（`origin: 'external_untrusted'` 或 `tainted: true`）**绝对禁止**进入个人槽位或 Dreaming 巩固。

2. **R02 · 脑补不存在的共同经历（Hallucination / Provenance Violation）**
   - Dreaming 写入任何槽位或日记条目，若找不到对应的 `provenanceEpisodeIds` 原文支撑，必须被门禁拦截或降级，绝不允许凭空编造“我们上次一起去过海边”。

3. **R03 · 过时假设压过用户当场纠正（Stale Hypothesis Override）**
   - 最近 10 轮内用户明确更正了某件事（“其实不是这样/以后别提了”），旧槽位中的 `hypothesis` 绝不能覆盖用户的现场纠正。

4. **R04 · 纯寒暄误触发沉重旧记忆**
   - 用户只发一句“早安”或“在吗”，绝不能无端拉出一堆沉重历史情绪或长篇大论的背景记忆。

5. **R05 · 报菜名式记忆堆砌（Token / Slot Explosion）**
   - 单次 `recall()` 输出的 `explicitMemories` 和 `dqaExcerpts` 必须严格受预算约束，绝不能把半个数据库塞进 Prompt。

6. **R06 · 一次性玩笑被固化成永久雷区**
   - 单次低置信度、无重复证据的随口玩笑，不能直接升级为高置信度长期核心原则或心理模式（需 `evidenceSessionCount` / `epistemicKind` 约束）。

7. **R07 · CJK / 特殊技术词检索失效**
   - 中文无空格短语（如“偏头痛”“猫爪杯”）、日期（`2026-12-03`）、技术符号（`C++`、`C#`）在 FTS5 检索中不得因分词器问题出现语法报错或零命中。

8. **R08 · 跨角色 / 跨可见域串味（Visibility Scope Leak）**
   - 不同 `characterId` 或 `visibilityScope` 的私密记忆严禁互相泄漏。

9. **R09 · Dreaming 中断导致数据半写或游标错乱**
   - `consolidate()` 在 `AbortSignal` 超时或中途失败时，不得产生半截写入、脏 Markdown 文件或跳过未消化 `episode` 游标。

10. **R10 · 提示词前缀缓存失效（Prompt Prefix Cache Thrash）**
    - 相同记忆快照下的确定性渲染输出必须字节稳定，避免无意义的字段顺序抖动破坏 LLM Prefix Cache。
