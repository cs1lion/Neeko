# Neeko 产品效果实验与对照消融目录（PRODUCT_EXPERIMENT_CATALOG）

- **审计基线**：`main @ f9eca7aa89430c8cbdc62e457fad5a1c4c9dfa5b`
- **设计原则**（遵循 `12.16temp/01_PROVE_THE_SYSTEM.md` §7–§8）：每项实验绑定可证伪主张、精确分子/分母指标、采样单位、对照与消融臂（Control vs Ablation vs Full System）及混杂因素控制说明，拒绝无意义指标或单一弱裁判自证。

---

## 实验总览矩阵

| 实验编号 | 关联主张 | 实验名称 | 对照 / 消融设计（4 臂标准） | 核心量化指标（分子 / 分母） | 执行方式 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `EXP-01` | `CLM-01`、`CLM-02` | 独立强裁判 Neeko-Mem L3 全量 50 探针（Dev + Holdout）四臂评测 | Arm-0 无记忆 / Arm-1 Naive FTS Top-5 RAG / Arm-2 MindMem `fast_only`（消融 Mind LLM）/ Arm-3 MindMem `active_mind` 完整版 | 二值检查通过率（通过检查数 / 总检查数）、SMR 场景全过率、反事实拒绝率（`SMR-015/035`）、升级有效增益 $\Delta(\text{Arm3}-\text{Arm2})$ | `USER_EXECUTION_REQUIRED`（`UET-02`） |
| `EXP-02` | `CLM-05` | Fast Brain v2 实时语音端到端延迟与体感质量对照消融 | Arm-A 规则基线（关闭 P1 托管决策与动态 VAD）/ Arm-B 仅开启 `voice.vad.endpoint_hint` / Arm-C 开启 `GeminiDecisionProvider` 音频多问 + 预热复用 | 用户感知首字音频延迟 TTFA（p50/p95/p99，本地编排耗时与外部 API 等待分列）、半句预热命中率（命中复用次数 / 终稿有效轮次）、提前工具派发提前量（ms）、误打断率（误截断轮次 / 总语音轮次） | `USER_EXECUTION_REQUIRED`（`UET-03`） |
| `EXP-03` | `CLM-03`、`CLM-04` | 多日连续运行人格一致性与 Dreaming 纵向记忆代谢实验 | Arm-A 无 Dreaming 巩固（消融夜间提炼）/ Arm-B 完整 Neeko（含 `Silent Remember` + 夜间 Dreaming v2 + `MoodVector` 衰减） | 跨日事实保留率（第 $N$ 日正确召回跨日事实数 / 植入跨日事实总数）、重复反思率（重复槽位写入数 / 总提炼数）、无依据结论率（人工抽检幻觉条目 / 抽检总条目）、双盲人工偏好胜率 | `USER_EXECUTION_REQUIRED`（`UET-04` 扩展） |
| `EXP-04` | `CLM-06` | 角色渲染 G7/G8 与 3D↔2D 具身表现力量化门禁 | Arm-A 历史 `neeko_g4_v1` 基线 / Arm-B 当前 `neeko_g4_v2.vrm` 候选（桌面 + 移动档位） | 9 视角像素溢出率、肤色/发丝色差漂移、Draw Call 与三角形数、单帧 JS 堆分配字节数（`0 B/frame` 目标） | `USER_EXECUTION_REQUIRED`（`UET-05`） |
| `EXP-05` | `CLM-07`、`CLM-08` | 真实容器隔离与云端单盒 30 分钟+ 空闲休眠 Soak 实验 | Arm-A 单盒开启飞书 `ws`（现网默认配置）/ Arm-B 单盒配置飞书 `webhook` + `wsIdleTimeoutMs=20m` | 30 分钟静默窗口内出站网络包数与定时器唤醒次数、容器 `SIGKILL` 后任务恢复率（成功恢复任务数 / 中断任务数）、重复副作用次数（目标 `0`） | `USER_EXECUTION_REQUIRED`（`UET-01`、`UET-04`） |

---

## 详细实验设计与控制变量说明

### EXP-01：独立强裁判 Neeko-Mem L3 全量 50 探针四臂评测
- **采样单位与规模**：`tests/eval/datasets/smr-probes-v1.jsonl` 全量 **50 条探针**（30 条 `dev` + 20 条 `holdout`），每条 2 项二值检查共 **100 条检查项**，固定 `temperature=0`、`repeats=3`（共 300 次判断/臂）。
- **混杂因素控制**：4 臂共享同一只读 `SqliteBrainStore` 快照与相同污点/可见域过滤器；独立强裁判（通过 `NEEKO_L3_JUDGE_*` 配置与生成器异构的更强模型）盲评，先逐字引用回复证据再判 `YES/NO`，程序自动校验引用子串存在性（Evidence Verbatim）。
- **观察重点**：验证在脱离 `spark-x2.6-4b` 同源裁判后，`FastOnly` 与 `ActiveMind` 相对 `Naive FTS Top-5 RAG` 的优势是否在未见过的 20 条 `holdout` 上依然成立，并量化更强 Mind LLM 消除校验回退后的真实升级收益。

### EXP-02：Fast Brain v2 实时语音端到端延迟与体感质量消融
- **采样单位与规模**：至少 **60 轮**真实中文语音样本（覆盖短指令“别查了/静音/切 2D”、带停顿长句、后台工具派发查询、情绪切换、连续打断 5 类场景），在相同网络与同一时段下交替运行 Arm-A / Arm-B / Arm-C。
- **混杂因素控制**：固定同一 TTS 音色与文本生成模型，关闭无关后台下载；严格拆分并记录 `asr_final_ms`、`fast_decision_ms`、`prewarm_hit`、`llm_ttft_ms`、`tts_ttfa_ms` 五段时间戳，防止将网络波动误归因于架构优化。

### EXP-03：多日纵向人格一致性与 Dreaming 记忆代谢实验
- **采样单位与规模**：连续 **7 个自然日**模拟/真实日常交互（每日 ≥ 15 轮 IM + 语音混合交互 + 1 次夜间 04:00 Dreaming 巩固），在第 1/3/5/7 日植入 15 条可核验跨日事实、5 条偏好改口与 3 条外部不可信文本。
- **盲评准则**：第 7 日结束后由主人对盲化历史片段进行双盲辨识度与“活人感/不黏糊/不复读”偏好评分，结合 `diary/*.md` 与 `mental_state_slots` 人工核查无依据结论率。

### EXP-04：角色渲染 G7/G8 与 3D↔2D 热切换帧预算门禁
- **采样单位与规模**：固定 9 个标准相机机位（全身/半身/面部特写/侧光/背光/暗光等），分别在 Desktop 与 Mobile（`390×844`）档位采集帧率、Draw Call、显存占用及修复 `CyberCreamLoft.tsx:483,493` 前后的 V8 Allocation Profile。

### EXP-05：真容器故障注入与单盒 30 分钟+ 空闲休眠 Soak
- **采样单位与规模**：在真实 `deploy/mcp-host/docker-compose.yml` 三网络隔离环境下注入 `docker kill -s SIGKILL` 中断运行中任务，测量恢复一致性；在 InstaBox 单盒模式下连续静默观察 **45 分钟**，抓包与查进程日志核验 30 分钟 auto-pause 窗口是否零心跳打断。
