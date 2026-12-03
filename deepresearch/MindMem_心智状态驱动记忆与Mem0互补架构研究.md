# MindMem 全文精读 × Mem0 互补架构与 Neeko 现象级记忆蓝图

> **论文标题**：*We Are What We Remember: Mental-State-Driven Memory for Long-Term Character Dialogue*
> **论文编号**：`arXiv:2611.16223v1`（2026-11-12） · [HTML 全文](https://arxiv.org/html/2611.16223v1) · [官方仓库](https://github.com/jiazhicheng7-ctrl/MindMem)
> **作者与机构**：Zhicheng Jia, Shuchen Wu, Zhuoshi Tong, Haisen Liao, Sicheng Zhou（国科大 / NTU / 快看 Livo Team / 中国农大）
> **全文精读更新**：2026-12-03（基于 `2611.16223v1` 完整正文 + Appendix A–E 逐节审校）

---

## 一、论文全文核心机制与精准实验数据（已校对 Table 2 / 3 / 4 / A1–A19）

### 1. 真正的行业死穴：Knowing–Using Gap（知道 ≠ 会用）
传统记忆框架（Mem0 / A-Mem / SimpleMem / 向量 RAG）围绕“事实存储 + 被动相似度检索”构建，在真实长周期交互基准 **MemReal-Bench**（4,617 轮真实模式合成对话，310 条 SMR 探针 + 511 道 DQA）上暴露出剧烈断层：

| 系统 | FR | WC | RR | RoR | **PI (个人化)** | **SMR (All)** | **DQA (All)** | LoCoMo | LongMemEval-S |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **NoMem** | 7.69 | 3.03 | 6.38 | 15.38 | 11.43 | **8.71** | **0.00** | — | — |
| **GroundTruth (Oracle 直注)** | 53.85 | 63.64 | 42.55 | 61.54 | 20.00 | **50.65** | **96.67** | — | — |
| **Mem0** | 32.87 | 33.33 | 25.53 | 32.69 | **8.57** | **29.03** | 71.04 | 85.19 | 75.40 |
| **A-Mem** | 34.97 | 42.42 | 27.66 | 48.08 | 17.14 | **34.84** | 73.39 | 93.18 | 71.40 |
| **SimpleMem** | 36.36 | 39.39 | 23.40 | 44.23 | 17.14 | **33.87** | 72.80 | **93.70** | 72.20 |
| **MindMem (SFT+GRPO-2B)** | **61.54** | **66.67** | **55.32** | **61.54** | **42.86** | **59.03** | **82.58** | 91.95 | **87.20** |

**四个关键结论**：
1. **Mem0 的真实 SMR 仅 `29.03%`，个人化（PI）仅 `8.57%`**；MindMem 在 SMR 上超越 Mem0 **+30.00pp**、PI 翻 **5 倍**（`42.86%`），甚至反超 GroundTruth 目标记忆直注 **+8.38pp**（Oracle 的 PI 只有 `20.00%`）。
2. **LoCoMo 客观长程事实问答**：SimpleMem（`93.70%`）与 A-Mem（`93.18%`）反超 MindMem（`91.95%`）——**证明“底层事实存储与多路检索（Mem0/SimpleMem 范式）”与“上层心智认知推理（MindMem 范式）”绝对互补、缺一不可**。
3. **消融与实测延迟（Table 4 & Table A7）**：
   - `Qwen3.5-2B (SFT+GRPO)`：SMR `59.03%` / DQA `82.58%` / Selector 中位耗时 **`1.7s`**；
   - `Qwen3.5-0.8B (SFT+GRPO)`：SMR `50.97%` / DQA `81.02%` / 耗时 **`1.1s`**；
   - `w/o specialized Mind`（通用 `deepseek-v4-flash` 跑同套 Prompt）：SMR 暴跌 **-17.09pp** 至 **`41.94%`**，且耗时翻倍到 **`3.5s`**；
   - `w/o active recall`（仅 16 条向量证据）：SMR 跌至 `29.68%`、DQA 跌至 `66.34%`。
4. **失败归因解剖（§4.4 & Appendix D.2）**：抽检 100 条 MindMem 失败案例，**`36%` 是 `Recall Miss`（目标没进 16 条证据），`64%` 是 `Realization Failure`（目标已塞给生成器，但最终回复没演出来）**！

### 2. 论文极具价值的工程细节（Appendix A / B / E）
- **40 维 7 家族槽位（Tables A1–A2）**：`User(12)`、`Avatar(3)`、`Role(10)`、`Relationship(10)`、`Emotional event(1)`、`Collective(1)`、`Storyworld(3)`；区分 **`Text` 槽**（叙事综合）与 **`Structured` 槽**（离散列表）。
- **紧凑选择协议（Tables A8–A9）**：Mind 输出极简 JSON `{"thinking": "一段连续导演建议", "selected_slots": [{"id": 42}, {"id": 17, "c": [0, 1]}]}`；单槽超 8 条严禁整选，必须按 `c` 下标细选；选中的槽位由确定性管线解析 `LinkedEvidence(S_t; E_t)`，与向量候选合并去重截断至总计 `16` 条证据。
- **认识论边界**：`Core Kernel / Fixed Context` 标为 `already_injected` 不占 Mind 预算；**即时情绪只从当前对话/Session State 判断，不由长程记忆补充**；指代“之前给/借/留的物件”强制查 `relationship.gift`。
- **GRPO 复合奖励（§3.3 & B.2）**：$r = g(z)[\lambda_{\mathrm{fmt}} + \lambda_{\mathrm{acc}} a(x,z) + \lambda_{\mathrm{qual}} q(x,y)]$，权重 `0.10 / 0.30 / 0.60`（2,000 条 SFT + 200 步 GRPO，`G=8`）。

### 3. 原版 MindMem 的 3 处固有限制（论文 Limitations 亲自承认）
1. **在线全量喂 40 维槽位 + `1.7s–3.5s` 阻塞延迟**：上下文随时间膨胀，**绝无法直接塞进 `<300ms` 的全双工语音主路径**；
2. **异步快照滞后于最近对话纠偏**：刚聊到的状态反转可能还没刷进快照，必须以最新显式对话压制旧假说；
3. **过度泛化临时情绪 / 臆断关系变化**：无门控的心智巩固容易把一次临时吐糟错写成永久人设。

---

## 二、超越论文与 Mem0：面向 Neeko 的 5 项现象级创造性设计

MindMem 仅存在于**纯文字 RPG 聊天框**，Mem0 仅聚焦**通用事实仓库**。而 Neeko 同时拥有 **3D 活体阁楼 + 全双工语音 + Always-On 工程代理 + 陪伴/工作双态**。把这四者与 **Mem0 基础设施 × MindMem 心智推理** 融为一体，可以做出目前开源界与论文界尚未出现过的 5 项代际突破：

### 突破 1 · 多模态具身与体觉记忆（Embodied & Somatic Memory）+ 0ms 话前具身前馈
- **现有盲区**：Mem0 与 MindMem 都只能消费文字对话；但 Neeko 每天都在接收 **3D 小房间无声交互（`Silent Remember`：戳脸、拉近凝视、反复开关台灯、深夜开着界面发呆）**、**语音副语言信号（叹气、停顿、挂断后秒发飞书）** 与 **真实世界工程信号（凌晨 2 点 commit、CI 挂掉、审批被拒）**。
- **创造性设计**：
  1. 将 Layer 1 `episodes` 升级为 **统一多模态情节流**（`modality: 'dialogue' | 'voice_prosody' | 'room_somatic' | 'agency_event'`）；
  2. 在 Neeko 裁剪版心智状态（约 20 维，删去 RPG `avatar.*`）中首创 **`somatic_trace`（体觉/微习惯线索）** 与 **`relationship.emotional_residue`（长程情绪余韵）**；
  3. **话前具身前馈（Pre-Verbal Somatic Priming）**：主人刚打开 3D 房间或刚接通语音的第 **0ms**（开口之前），`MentalStateSnapshot` 的情绪余韵与 `open_loop` 直接驱动 `AvatarRuntime` 的开场姿态、视线回避/期待、微表情和第一声 Foley——**“还没开口说话，她的身体和神态已经记得昨晚发生的事”**。

### 突破 2 · 双时钟前瞻工作自我（Dual-Clock Speculative Working Self / 心智分支预测器）
- **现有盲区**：论文实测 Mind Selector 耗时 `1.1s–3.5s`，在实时全双工语音（TTFA `<300ms`）里完全不可用。
- **创造性设计**：借用 CPU **分支预测（Branch Prediction）** 思想，把 MindMem 拆成快慢双时钟：
  - **慢时钟（Post-Turn / Idle 后台预推理）**：每次对话结束或夜间 Dreaming 巩固 `MentalStateSnapshot` 时，顺带预生成 **3–5 张高概率 `Anticipatory Trigger Cards`（前瞻触发卡）**，每张卡提前绑定：`trigger_cues`（情绪/关键词/时段线索）+ `pre_resolved_episode_ids`（已反查好的原文证据）+ `director_note`（预写导演笔记）+ `somatic_hint / foley_hint`；
  - **快时钟（语音 `0ms` 命中 + `<10ms` FTS5 兜底）**：通话中一旦 ASR 中间文本、时间段或 `Jev` 语调特征命中前瞻卡，**0ms 热注入 `FastVoiceLlmStream`**，未命中则无缝回退 `<10ms` 本地 `Intl.Segmenter` FTS5——**用 `0ms` 在线延迟，在全双工语音里跑出原版 1.7s–3.5s 才有的心智主动激活！**

### 突破 3 · 三门禁认识论防火墙与可逆认知投影（Tri-Gate Epistemic Firewall）
- **现有盲区**：Mem0 原地覆写易丢时态、易被外部内容洗白（`TMA-NM`）；MindMem 存在“过度脑补临时偏好、异步快照落后于刚发生的纠偏”的风险。
- **创造性设计**：
  1. **信任起源门控（`Write-Time Origin Binding`）**：`owner_trusted | agent_inferred | external_untrusted` 写死在 `episodes` 上，外部邮件/网页/MCP 数据严禁改写 `user.*` 与 `relationship.*`；
  2. **观察 vs. 假说分层（`Observation vs. Hypothesis Tiering`） + 实时覆写（`Recency Override`）**：每条心智状态明确区分“硬事实”与“带置信度 + `Foresight TTL` 的软假说”；一旦最近 10 轮实时对话与旧快照冲突，强制以主人当下显式表达压制旧假说并触发置信度衰减；
  3. **可逆认知投影（Reversible Projection）**：底层 Mem0 范式 `episodes` 是唯一不可变真源，上层 MindMem `MentalStateSnapshot` 只是可随时重算的认知视图——支持精准遗忘某事件并级联重算，也支持换新基座模型时无损迁移灵魂记忆。

### 突破 4 · 工作/陪伴双态语境膜与“心知肚明但不点破”的留白门控（Contextual Membrane & `silent_inform`）
- **现有盲区**：论文和开源框架都只假设单一聊天场景；而 Neeko 白天是帮你盯 CI/写代码/审 PR 的极客搭档，晚上是 3D 阁楼里的陪伴生命。
- **创造性设计**：
  - 在底层 4 分区（`task_facts` / `companion_world` / `neeko_experience` / `opinions`）上叠加 **`mode_affinity: work | companion | bridge`** 语境膜；
  - 在 `MindPlan` 中落地 **`Reconsider` 三级得体性门控**：`retain`（只存不提）/ **`silent_inform`（心知肚明但不点破）** / `explicit_mention`（自然提及）。
  - *现象级效果*：工作日赶 deadline 时，Neeko 知道主人连续两天失眠紧绷，绝不突兀说教“你前天说失眠”，而是用 `silent_inform` **暗中改变协作风格**——回复更干练、主动把步骤拆成一键审批卡，等事情办完后才轻描淡写补一句关心。

### 突破 5 · 未完线索自发跟进引擎（Open-Loop Autonomy）+ 多猫娘认识论可见性（`visibility_scope`）
- **现有盲区**：MindMem 的 `relationship.open_loop` 与多角色 `visibility` 只停留在被动对话评测里。
- **创造性设计**：
  1. **Open-Loop 主动跟进**：将 `relationship.open_loop` / `storyworld.open_loop`（如“周四面试”“周末再看那个 PR”）与 Always-On Brain 的 `FollowUpTimer` 打通，到期结合心智状态和静默时段决定是**静默预备资料**还是**发一条低打扰轻关心**；
  2. **认识论可见性隔离（`character_id` + `visibility_scope`）**：在 `episodes` 与 `MentalStateSnapshot` 中同时预留 `character_id`（默认 `'neeko'`）与 `visibility_scope`（`private:neeko | shared_loft`），未来接入元素姐妹（`He/Ar/Xe/Kr`）时天然实现“只有我在场时主人跟我说的悄悄话，别的猫娘绝不知情”。

---

## 三、Neeko 裁剪版 ~20 维心智槽位 Schema（与 `MoodVector` 严格解耦）

| 归属层 | 维度 / 槽位 | 形态 | 职责与边界 |
| :--- | :--- | :---: | :--- |
| **瞬时工作层**<br>*(已有 `emotion.ts`)* | `MoodVector (valence, arousal, affection)` + `ActiveMoment` | 实时数值 | **唯一瞬时情绪真源**（60m 指数衰减），绝不由长程记忆倒灌覆盖 |
| **User (7)** | `reality.context`、`preference.life`、`goal`、`preference.interaction`、`psychology.pattern`、`support.pattern`、`somatic_trace`*(新增)* | Text / Structured | 主人现实背景、作息偏好、阶段目标、沟通习惯、体觉微痕迹（标注 `Observation` vs `Hypothesis`） |
| **Role (5)** | `values_principles`、`inner_landscape`、`goal`、`life_pattern`、`affection_style` | Text / Structured | Neeko 演化出的行为原则、傲娇底色与自主生活痕迹（静态 `CORE.md` 标为 `already_injected` 不占槽） |
| **Relationship (6)** | `stage`、`framework`、`turning_point`、`gift`、`emotional_residue`、`open_loop` | Text / Structured | 亲密度阶段、共享边界、关键转折、物件/约定、情绪余韵、待跟进未完事项 |
| **Shared (3)** | `memory.emotional_event`、`storyworld.state`、`storyworld.open_loop` | Structured | 高对比情感节点（由高强度 `ActiveMoment` 沉淀）、Loft 空间现状与元素姐妹动态 |

---

## 四、Wave 1–4 对应切片与 Eval 闭环

- **`#65`（Wave 1.3 Eval）**：引入论文 §4.4 / Appendix D.2 的 **`Recall Miss` vs `Realization Failure`** 自动二分归因，并新增体觉前馈与 `silent_inform` 留白探针；
- **`#66`（Wave 2.1 Mem0 底座）**：多模态不可变 `episodes` + `TMA-NM` + `character_id`/`visibility_scope` + `Intl.Segmenter` FTS5 BM25（`<10ms`）+ 双时态冲突消解 + `Reconsider` / `FadeMem`；
- **`#67`（Wave 2.2 MindMem 心智层）**：~20 维 `Text`/`Structured` 槽位 + 短整数 ID `{"id", "c"}` 协议 + 观察/假说分层与 Recency Override + `hot_context` 稳定前缀 + 修复语音 `user_rules.md` 截断与重复发言；
- **`#68`（Wave 2.3 IM 主动激活 & Dreaming v2）**：IM `Mind Reasoner`（双态语境膜 + `silent_inform` + `LinkedEvidence` 16 条上限）+ 证据锚定异步巩固器；
- **`#75`（Wave 2.4 王牌创新切片）**：**双时钟前瞻工作自我（`Anticipatory Trigger Cards` 0ms 语音心智分支预测器）+ 0ms 话前具身前馈接口 + Open-Loop 自动跟进引擎**；
- **`#70` / `#72` / `#74`（Wave 3–4 协同）**：`#70` 消费话前具身前馈；`#72` 80/20 路由只跳过 `Tool Brain`、保留情感闲聊的 Mind 激活；`#74` 探索用自有 OTel 轨迹与 Eval 奖励微调 **0.8B–2B 专用 Mind Selector（SFT+GRPO）**。
