# MindMem 心智状态驱动记忆研究与 Mem0 互补架构分析（Neeko 专项映射）

> **论文标题**：*We Are What We Remember: Mental-State-Driven Memory for Long-Term Character Dialogue*
> **论文编号**：`arXiv:2611.16223`（发表于 2026-11-12）
> **作者与机构**：Zhicheng Jia, Shuchen Wu, Zhuoshi Tong, Haisen Liao, Sicheng Zhou（中国科学院大学 / 南洋理工大学 / 快看世界 Livo Team / 中国农业大学）
> **开源仓库**：[jiazhicheng7-ctrl/MindMem](https://github.com/jiazhicheng7-ctrl/MindMem)
> **整理日期**：2026-12-02

---

## 一、核心痛点诊断：为什么“记住事实 ≠ 活人感对话”

传统 Agent 记忆框架（包括经典向量 RAG、Mem0、A-Mem 等）普遍围绕 **“外部事实库 + 被动语义相似度检索”** 构建。论文一针见血地指出了该范式在长期陪伴/角色对话中的根本失效机制——**“知行鸿沟（The Knowing–Using Gap）”**：

1. **表面相似度陷阱**：向量/关键词检索容易召回字面话题相似的旧碎片，却遗漏在**情感轨迹或关系演进**上真正关键的经历。
2. **静态事实冲突不会动态权衡**：例如主人以前提过“心情不好时喜欢一个人待着”，但最近又流露出对即将到来的面试极度焦虑；被动检索召回旧的“偏好独处”标签后，模型会机械冷漠地退开，而真正有共情力的陪伴者会结合**当下关系阶段与近期心智状态**推断其潜台词，主动给予恰当支撑。
3. **即便把标准答案记忆直接塞给模型，模型依然用不好**：在论文构建的真实长周期基准 **MemReal-Bench** 上，哪怕做 **GroundTruth (Oracle) 目标记忆直注**，显式问答（DQA）高达 `96.67%`，但情境化记忆自然落地（SMR）却只有 `50.65%`——这证明瓶颈早已不只是“找不找得到”，而是缺少**将记忆转化为当下意图与行动的心智推理层**。

---

## 二、MindMem 核心架构与 MemReal-Bench 关键证据

受认知心理学 **自我记忆系统（Self-Memory System, SMS）** 启发，MindMem 将“后台状态巩固”与“在线心智推理”解耦为两大核心引擎：

### 1. 异步心智状态巩固器（Asynchronous State Consolidation）
- 不在每轮对话主路径做重型抽取，而是在后台异步将共同经历巩固为**带溯源指针（source-linked）、带归因与时间作用域的结构化心智状态（Mental States）**。
- 覆盖多维核心状态家族：
  - **User（用户状态）**：近期压力、偏好演化、情绪基线、未言明需求；
  - **Avatar / Role（角色自身状态）**：角色当前心境、自我认知、内心独白与行为防线；
  - **Relationship（关系状态）**：亲密度演进、共同梗、信任边界与未消解的摩擦；
  - **Emotional Events（情绪事件）**：高对比度的关系/情感转折点；
  - **Collective & Storyworld（群体与世界状态）**：多角色动态与世界观持续演化状态。

### 2. 回合级心智推理器（Mental-State-Guided Reasoner, `Mind`）
- 在每个对话回合，由专用的轻量推理器 `Mind`（论文使用 **2B 小模型经 SFT + GRPO 强化学习训练**，联合优化格式合规、证据选择精度与下游回复质量奖励）读取当前语境、持久化心智状态与稠密检索候选：
  1. **情境解读与潜台词预判（Thinking）**：结合演化中的关系轨迹解读表面话语背后的隐含需求；
  2. **主动意图生成（Proactive Intention）**：从“被动回答”转向“主动关心/追问/克制/调侃”；
  3. **心智引导的证据回捞（Source-Linked Evidence Recovery）**：通过状态上的溯源链接反向拉取表面相似度漏掉的关键原始情节（episodic evidence），并同步更新相关状态条目。

### 3. MemReal-Bench 评测体系与核心实验数据
- **基准设计**：基于真实用户长达一个月的双人与群聊长周期互动构建，区分两类正交能力：
  - **DQA（Direct Question Answering）**：显式事实追问（“记不记得”）；
  - **SMR（Situated Memory Realization）**：隐式情境化落地（“会不会自然地用”），细分为 5 个子维度——*Factual Realization (FR)*、*World Consistency (WC)*、*Relational Realization (RR)*、*Role Realization (RoR)*、*Personalization (PI)*。
- **核心结果对照**：

| 系统 | SMR (All) | DQA (All) | 关键启示 |
| :--- | :---: | :---: | :--- |
| **NoMem**（无历史） | `8.71%` | `0.00%` | 基线下界 |
| **Mem0**（代表性被动事实记忆） | `~34.84%` *(FR 32.87 / WC 33.33 / RR 25.53 / RoR 32.69)* | 基线水平 | 擅长事实存储与低延迟检索，但在关系与角色情境化应用上存在严重断层 |
| **GroundTruth (Oracle 直注)** | `50.65%` | `96.67%` | **最震撼的发现**：就算 100% 召回正确记忆，没有心智推理层仍有一半情境用不对 |
| **MindMem (SFT+GRPO-2B)** | **`59.03%`** | **`82.58%`** | **SMR 领先 Mem0 `+24.19pp`、反超 Oracle `+8.38pp`**；DQA 领先最强基线 `+9.19pp`；Knowing–Using Gap 压缩至 `~20.1pp` |

---

## 三、MindMem × Mem0：基础设施与认知推理的天然双层互补

把 **Mem0（及同范式记忆底座）** 与 **MindMem** 放在同一架构坐标系中审视，二者并非替代关系，而是**纵向分层、职责正交的天然互补**：

| 维度 | 底层：Mem0 范式（记忆基础设施层） | 上层：MindMem 范式（心智认知推理层） |
| :--- | :--- | :--- |
| **核心使命** | **存得住、更得准、找得快、省 Token** | **读得懂、想在前、拉得准、用得自然** |
| **核心原语** | 事实原子 / 实体关系 / 向量 + BM25 多路召回 / 生命周期合并与冲突覆盖 | 多维持久化心智状态（人/己/关系/情绪事件/世界观）+ 主动意图规划 + 状态溯源回捞 |
| **解决的问题** | 长程遗忘、低延迟检索、存储去重与预算控制 | **Knowing–Using Gap**、表面相似度误导、旧偏好与新处境冲突、OOC 割裂感 |
| **局限性** | 缺乏心理/关系维度抽象，召回结果平铺堆砌导致“像查数据库而非老朋友” | 依赖高质量底层情节与快速候选召回；若在语音主路径直接同步跑重型 Thinking 会增加 TTFA |
| **在 Neeko 中的落地形式** | **不直接引入重型云/容器全家桶**，而是以 **Local-First SQLite + Markdown** 复刻其核心能力（`episodes` + `Intl.Segmenter` FTS5 BM25 + 可选轻量 Embedding RRF + 双时态实体与溯源） | 升级 Neeko 的 `MoodVector` + `hot_context` 为 **Source-Linked Mental States**，在 IM 路径前置轻量 **`Mind Reasoner`**，在语音路径采用 **异步刷新 + 热缓存**，并由 **Dreaming v2** 承担异步心智巩固 |

---

## 四、对 Neeko 现有架构的精准落地映射

### 1. 打通“情绪协议 ↔ 记忆层 ↔ 五维活人感”的断层
- Neeko 现有 [emotion.ts](file:///d:/Neeko-project/packages/protocol/src/emotion.ts) 已定义短程数值情绪 `MoodVector (valence, arousal, affection)` 与高对比瞬态 `ActiveMoment`；现有 [schemas.ts](file:///d:/Neeko-project/packages/memory/src/schemas.ts) 定义了 `UserNoteIndexEntry` 与 `DreamingDigestOutput`。
- **升级方式**：在 `packages/memory` 引入 **MindMem 式结构化 `MentalStateSnapshot`（带 `provenance_episode_ids` 与 `validUntil`）**，覆盖：
  - `userMentalState`（主人近期压力、作息、未明说的担忧与情绪趋势）；
  - `neekoSelfState`（Neeko 近期心绪、傲娇嘴硬的暗线与挂念事项）；
  - `relationshipState`（阶段性默契、共同梗、刚发生的冷战或和好）；
  - `emotionalEvents`（高对比情感节点，与 `ActiveMoment` 形成“短程脉冲 → 长程沉淀”的闭环）；
  - `storyworldState`（Cyber-Cream Loft 领地细节与元素姐妹 `He/Ar/Xe/Kr` 动态）。
- 这使 `MoodVector` 不再只是孤立的 3 个浮点数，而成为有记忆与关系支撑的活体心智。

### 2. IM 路径 vs. 语音路径的差异化 `Mind Reasoner` 调度（平衡活人感与延迟红线）
- **IM 异步对话（可容忍 300–800ms）**：在底层多路召回（Mem0 范式基础设施）之后、Persona Brain 发言之前，插入轻量 **`Mind Reasoner`（System-1.5 认知步骤）**，输出紧凑 JSON `MindPlan`：
  - `latentNeed`：潜台词/情绪处境判断；
  - `proactiveIntention`：本轮主动策略（关心 / 调侃 / 克制留白 / 温柔唱反调）；
  - `recoveredEpisodeIds`：从心智状态溯源反捞的原始情节 ID（补足表面向量/BM25 漏召回）；
  - `visibilityDecision`：结合 `Reconsider` 三级权限决定某条记忆应“显性提及”还是“隐性体察但不点破”。
- **语音全双工通话（TTFA 硬红线 <300ms）**：严禁在开口前同步阻塞运行重型 Thinking Reasoner！改用 **异步回合后刷新 + 内存热区预计算**：每轮通话/IM 结束后由后台异步更新 `MentalStateSnapshot` 并预生成轻量 `activeProactiveCues`（≤200 Token）缓存在语音上下文中，通话时 0ms 直接读取，仅在需要精确事实时触发 `<10ms` 本地 FTS5 预检。

### 3. 升级 `nightly_dreaming` 为“证据锚定的异步心智巩固器”
- 结合此前已确立的安全红线（`TMA-NM` 防记忆洗白 + `llm-dream` 严禁无证据脑补）：
  - **只允许 `owner_trusted` 与 `agent_inferred` 情节驱动心智状态演化**，`external_untrusted`（邮件/网页/MCP 外部数据）严禁修改 `userMentalState` 或 `relationshipState`；
  - 每条心智状态条目必须强制携带 `provenance_episode_ids[]` 与 `confidence` / `expiresAt`，避免过度脑补导致人设畸变。

### 4. 与广义 Jev System-1 小脑（Wave 4）和独立 Eval（Wave 1）的联动
- **Eval 指标升级（Wave 1）**：在 `packages/eval` 黄金集中显式区分 **DQA（事实召回）** 与 **SMR（情境化自然落地）**，计算 **Knowing–Using Gap**；重点设计“旧偏好 vs. 新处境冲突”“隐性体察不突兀点破”“关系阶段演进”专项测试用例。
- **小模型小脑路线（Wave 4）**：论文证明 **2B 级专用模型（SFT + GRPO）** 即可充当高质量 `Mind Reasoner` 击败通用大模型被动检索——这与 Neeko 用轻量专用小脑承担 System-1/1.5 决策（`CHOICE`/`SCORE`/`MindPlan`）的演进路线完全同轨，未来可先用云端轻量 Flash 模型跑通接口与数据沉淀，再按需在 Colab Pro L4 验证本地 2B 级 Mind Selector。

---

## 五、实操落地避坑清单

1. **避免“双重脑补”导致延迟与成本翻倍**：`Mind Reasoner` 与 `80/20 意图路由` 应尽量合并为同一次轻量结构化调用（或在简单纯闲聊/指令路由时复用），且在 `MindPlan` 阶段严控输出 Token（≤150–250 Token）。
2. **避免过度“心理分析腔”**：`MindPlan` 是写给 Persona Brain 看的**内部导演笔记**，绝不可泄露心理学术语（如“根据你的焦虑心智状态我推断……”）到前台话术中，必须由 `SOUL.md` 转化为自然傲娇/克制的口语表达。
3. **强制保持“存储层与认知层解耦”**：底层基础设施（Mem0 范式）保证 100% 可回溯、可删除、确定性检索；上层心智状态（MindMem 范式）随时可以基于 `episodes` 重算回滚，不成为不可逆黑盒。
