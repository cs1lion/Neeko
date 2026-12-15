# M7 记忆强化演进账本（Neeko Memory Evolution Log）

> **定位**：记录基于 `main`（`b67f630`）落地的 **M7 记忆体系强化（M7.0 – M7.3）** 的完整功能改动、实测门禁证据、如实标注的限制与后续演进入口。
> **遵循铁律**：严格执行 `AGENTS.md`（最小可用优先、单任务单目标、零 AI 厂商 SDK、0-LLM 离线可测、不引入外置向量库/中间件）。

---

## 0. 工作区状态与提交面

- **基线提交**：`main` HEAD `d93ae4d`（基于 `b67f630` 已另行提交前端 UI，未 push）
- **提交面**：全部改动严格收敛在 49 个记忆与评测相关文件（`packages/memory`、`packages/protocol`、`apps/brain`、`apps/gateway`、`apps/client/src/live`、`scripts/`、`tests/eval/`、`.env.example`、`docs/memory/M7_EVOLUTION_LOG.md`、`docs/CURRENT_STATE.md`）；未跟踪的 `.claude/` 为本地工具目录，提交时排除。

---

## 1. M7.0 · 草稿止血与核心不变量锁死（DONE ✅）

- **完成日期**：2026-12-15
- **目标**：在不引入过度抽象的前提下，一次性收口既有记忆草稿中的 6 处阻断级/现网级实现缺陷并补齐回归单测。

| 缺陷编号 | 根因与风险 | 落盘修复 | 涉及文件 |
| :---: | :--- | :--- | :--- |
| **F1** | `working-self.ts` 对 `unresolvedItems.length === 0` 无条件 `continue` 误杀纯文本槽（如 `relationship.emotional_residue`）；`extractSituationalCues` 硬编码 `Date.now()` 破坏 `FixedClock` 确定性 | 改为仅在 `slot.items.length > 0 && unresolvedItems.length === 0` 或无内容纯文本槽时跳过；全路径透传 `nowMs` 至 `extractSituationalCues`、`activeSlotText`、`computeSomaticBiasProfile` 与 `topOpenLoop` | `packages/memory/src/engine/working-self.ts` |
| **F2** | `provenanceEpisodeIds` 排序在审计序与新证据优先之间冲突；`SqliteBrainStore` 遗漏 `visibilityScope` 保留语义 | **写入端严格维持时间追加序**（满足 R02/R06 审计契约），**读取端 `resolveSlotEvidenceEpisodeIds` 回退槽级 provenance 时从尾到头逆序取新**；`SqliteBrainStore.upsertMentalStateSlot` 补齐 `visibilityScope` 保留语义 | `packages/memory/src/engine/evidence.ts`<br>`packages/memory/src/storage/sqlite-repo.ts`<br>`apps/brain/src/brain-store.ts`<br>`packages/memory/src/engine/live-delta.ts`<br>`packages/memory/src/engine/dreaming-v2.ts` |
| **F3** | 多处手写 `superseded !== true`，未同步过滤 `validUntil` 过期条目 | 统一收口到 `evidence.ts` 的 `selectableSlotItems` / `isSlotItemExpired` 并透传 `nowMs`；`renderDeterministicPrefixContext` 保持 `nowMs` 可选以守住 R10 字节稳定性 | `packages/memory/src/engine/fast-clock.ts`<br>`packages/memory/src/engine/mind-reasoner.ts`<br>`packages/memory/src/engine/live-delta.ts`<br>`packages/memory/src/engine/context-budget.ts` |
| **F4** | Stage A 将动态 `recencyCorrection` 置于稳定 `imHotContext` 之前击穿 Prefix Cache，且未按 `work` 语境膜过滤私密陪伴槽；`stripDatePrefix` 无条件剥离日期前缀 | Stage A 将 `imHotContext` 移至 `recencyCorrection` 之前并接入 `work` 语境膜过滤；Stage A / Stage B / `buildFastRecallNote` 仅在非时间问询轮次隐藏 `[YYYY-MM-DD]`，显式日期/时间问询保留日期锚点 | `apps/brain/src/governed-brain.ts`<br>`apps/brain/src/openai-compatible-provider.ts` |
| **F5** | `HttpBrainTransport.requestJson` 先 `await wakeController.ensureAwake()` 绕过语音 `25ms` 硬熔断；`voice-coordinator.ts` 遗留死正则且未对卡片与 `fastRecallNote` 去重；`fast-voice-llm.ts` 将 `matchedCards` 错嵌套在 `if (context)` 内部 | 新增 `ensureAwakeWithSignal()` 以 `Promise.race` 绑定 `AbortSignal`；删除 `FAST_RECALL_WORK_REVIEW_RE`，对 `matchedCards` 按 `fastRecall` 覆盖的显式 `slotKey` 去重（保留 `silent_inform`）；将 `matchedCards` 渲染移出 `if (context)` 块 | `apps/gateway/src/brain-transport.ts`<br>`apps/gateway/src/voice/voice-coordinator.ts`<br>`apps/gateway/src/voice/fast-voice-llm.ts` |
| **F6** | 原草稿 `memory-flow-wiring.test.ts:263` `onDelta` 返回 `number` 导致 TS2322 | 修正回调为 `void` 块体返回，并补齐 4 组 M7.0 回归单测 | `packages/memory/src/__tests__/memory-flow-v2.test.ts`<br>`apps/brain/src/__tests__/memory-flow-wiring.test.ts`<br>`apps/brain/src/__tests__/memory-prompt-contract.test.ts`<br>`apps/gateway/src/__tests__/memory-prompt-contract.test.ts` |

---

## 2. M7.1 · 灵活模型 5 项生产定型与四态混合主动召回门控（DONE ✅）

- **完成日期**：2026-12-15
- **目标**：让 `mind` / `dreaming` 独立灵活模型路由在本地免密钥、推理模型、超时控制、健康探针与 USD 熔断上全部生产可用，并打破默认 `fast_first` 下 Mind LLM 休眠状态（原 L3 基线 `Avg Reasoner Input Tokens = 0.0`）。

### 2.1 灵活模型路由 5 项定型

1. **本地回环免 API Key**：`memory-model-routing.ts` 新增 `isLoopbackBaseUrl()` 识别 `127.0.0.1` / `localhost` / `[::1]`，本地 Ollama / vLLM / llama.cpp 端点未配置 API Key 时以 `reason: 'loopback_keyless_override'` 放行；`OpenAICompatibleProvider` 在空 key 时省略 `Authorization` 头；非回环跨源继续严禁继承 `NEEKO_LLM_API_KEY`。
2. **按角色 `DISABLE_THINKING` 开关**：支持 `NEEKO_MEMORY[_MIND|_DREAMING]_DISABLE_THINKING=auto|true|false`（`mind` 默认 `auto`，`dreaming` 默认 `false`），`resolveThinkingDisableStyle()` 对 Qwen/DashScope 注入 `enable_thinking: false`，对 GLM-4/Spark 注入 `thinking: { type: 'disabled' }`。
3. **端到端超时预算透传**：新增 `resolveExplicitMemoryTimeoutMs()`，将 `NEEKO_MEMORY_MIND_TIMEOUT_MS` 透传至 `GovernedBrain` → `runImMindReasoner({ timeoutMs })`，将 `NEEKO_MEMORY_DREAMING_TIMEOUT_MS` 透传至 `AlwaysOnBrain.dreamingTimeoutMs`，消除外层 `4,000ms` / `25,000ms` 静默截断。
4. **健康探针与 OTel 模型归因**：`ReasoningModelProvider` / `LlmAdapter` 增加可选 `modelId?: string`；`mind-reasoner.ts` 与 `dreaming-v2.ts` 在 `gen_ai.chat` span 真实发射 `gen_ai.request.model`；`BrainHealthStatusSchema` 增加无密 `memoryModelRoutes`（经 `toPublicMemoryModelRoute()` 清洗）并接入 `/internal/health`。
5. **USD 预算闭环**：`OpenAICompatibleProvider` 的 `onStructuredUsage` 携带 `{ model }`，`main.ts` 同步记入 `recordTokenUsage()` 与 `recordUsdUsage()`。

### 2.2 四态混合主动召回升级门控与纯数值遥测

- `packages/memory/src/engine/mind-reasoner.ts`（并导出至 `packages/memory/src/index.ts`）新增 `evaluateMindEscalationGate()`：
  1. **纯寒暄零开销放行**（`bare_greeting_fast_pass`）：无 `recencyCorrection` 且无活跃未解 `relationship.open_loop` 时，纯寒暄绝不唤醒 Mind LLM（同时兼容 Wave 4.1 存在未解待办时的早安提醒）。
  2. **语义风险强制升级**（即使 `fastConfidence >= 0.72`）：覆盖 `premise_assertion`（共同经历预设/反问核查，含「我们/咱们/咱俩 + 上次/上个月」）、`recency_conflict`（实时纠偏与已有显式记忆冲突）、`mixed_entity_uncovered`（混合技术词/专有名词/日期未被快脑召回覆盖）、`indirect_relational_ambiguity`（全假设/低置信命中或工作态私密陪伴槽交叉）。
  3. **低置信长尾升级**（`fast_confidence_below_<threshold>`）。
  4. **高信确定性直出**（`fast_high_confidence`），语音侧严格保持 `fast_only` + `25ms` 硬熔断不受影响。
- `apps/brain/src/mind-reasoner.ts` 补齐 `neeko.memory.interaction_mode`、`neeko.memory.escalation_reason` 与纯数值 `neeko.memory.escalation_benefit`（`+1` 改善 / `0` 无变化 / `-1` 降级报错）。
- **涉及文件**：`packages/protocol/src/{providers,always-on}.ts`、`packages/memory/src/contracts/ports.ts`、`packages/memory/src/engine/mind-reasoner.ts`、`packages/memory/src/index.ts`、`apps/brain/src/{memory-model-routing,openai-compatible-provider,brain-core,governed-brain,mind-reasoner,dreaming-v2,main}.ts`、`.env.example`、`apps/brain/src/__tests__/memory-model-routing.test.ts`、`packages/memory/src/__tests__/memory-flow-v2.test.ts`。

---

## 3. M7.2 · 跨通道内部断流闭合（B2 / B3 / B5 / B7 / B8）（DONE ✅）

- **完成日期**：2026-12-15
- **目标**：打通 IM / 语音 / 3D 房间 / 远端任务 / Dreaming 之间的状态传播、污点隔离与记忆生命周期断流。

| 断点 | 落盘功能实现 | 涉及文件 |
| :---: | :--- | :--- |
| **B2 · 在线 3D 刷新 + 语音卡片重置** | `memory.updated`（`BrainDeltaEventSchema` + `ServerToClientMessageSchema`）携带可选 `somaticPriming` / `somaticBias`；Gateway `mapBrainDeltaToServerMessage` 原样透传；Client `LiveConnectionMachine` 实时刷新在线 3D 习惯；Brain 各写路径（IM / 语音挂断 / 房间 / 定时 / 回调）发出的 `memory.updated` 均附带体觉场；`VoiceSessionCoordinator` 重拉 `VoiceContextSnapshot` 时比对卡片内容签名，对变更或新增卡片清除 `firedCardIds` 允许同场通话重激活 | `packages/protocol/src/realtime.ts`<br>`apps/gateway/src/brain-event-mapping.ts`<br>`apps/client/src/live/connection-machine.ts`<br>`apps/gateway/src/voice/voice-coordinator.ts`<br>`apps/brain/src/{brain-core,governed-brain}.ts` |
| **B3 · 语音污点传播 + 原话微巩固 + 模糊冷却** | `VoiceSessionCoordinator` 新增 `callTainted`，受污染后台任务/里程碑进入通话即置位并在 `voice_call_summary` 传播 `turnTainted: true`；挂断后洁净通话提取 `transcriptHighlights` 中主人原话与 `summaryText` 共同驱动 `applyLiveDelta`；持久化单调 `memory_turn_index` 透传至 `applyLiveDelta` / `runImMindReasoner` / `recordMention`；`recordMentionsFromReply` 升级为 `extractSimpleCjkBigrams` 模糊重叠匹配，覆盖 IM 回复与语音助手高亮 | `apps/gateway/src/voice/voice-coordinator.ts`<br>`apps/brain/src/governed-brain.ts` |
| **B4 · 3D 体觉双轨聚合与即时习惯偏置** (`245a0a8`) | ① `VoiceCallSummaryPayloadSchema` 新增可选 `somaticEvents`（`VoiceCallSomaticAggregateSchema`，最多 8 项）；② `VoiceSessionCoordinator` 在 4s 节流内按 `kind:zone` 聚合计数与最高 `escalationLevel`，挂断时附带上报（0 轮通话但有体觉互动也落盘且 0 LLM 消耗）；③ `applyLiveDeltaCore` 按 `situationalScope = somatic:<kind>:<zone>` 原地去重更新 `user.somatic_trace`（保留无 scope 基线条目），并即时重编 `workingSelf` 推动 `SomaticBiasProfile` 变化；④ `GovernedBrain` 房间 `silent_remember`/`reply_in_room` 与洁净通话挂断均即时触发微巩固并通过 `memory.updated` 推送最新体觉偏置，污点通话严格阻断 | `packages/protocol/src/voice.ts`<br>`packages/memory/src/contracts/schemas.ts`<br>`packages/memory/src/engine/live-delta.ts`<br>`apps/gateway/src/voice/voice-coordinator.ts`<br>`apps/brain/src/governed-brain.ts` |
| **B5 · 远端任务协作回忆（零外部原文泄露）** | 保留原有审计情节 `ep_collab_task_*`（`tainted: true`）守住红队 R01 契约，新增严格结构化控制面事实情节 `ep_collab_fact_${jobKey}_${status}`（`tainted: false`, `source: 'remote_task_control_plane'`, `modeAffinity: 'work'`），仅含 `jobId`/`mode`/`status` 与经 `scanPromptInjection` 清洗的 `toolName`/合法 `artifact` 短标题，绝不落入外部 `summary`/`errorMessage` 正文 | `apps/brain/src/projection-subscribers.ts`<br>`apps/brain/src/__tests__/projection-subscribers.test.ts` |
| **B7 · Open-Loop 重算摘要 + 角色隔离 + 自动提醒** | `resolveOpenLoopItemsFromText` 消解条目后按剩余未解条目重算 `summaryText`（全部消解清空）并透传 `characterId` / `visibilityScope`；IM 显式承诺写入新待办（`addedOpenLoopCount > 0`）时自动按内容哈希幂等注册 `scheduleOpenLoopFollowUp` 定时器（默认 +4h，静默窗顺延至 07:05） | `packages/memory/src/engine/open-loop.ts`<br>`apps/brain/src/governed-brain.ts` |
| **B8 · Dreaming 全景防盲视 + 基线保护 + 防自证** | 移除 `existingSlotPreview` 的 `.slice(0, 12)` 截断并附带活跃条目与 `situationalScope`；非默认角色按 `dreaming_state:${characterId}` 拆游标；局部 scoped 更新同时保留其他 scope 与**无 scope 基线条目**；`user.*` / `relationship.*` 槽位 R02 门禁拒绝仅引用 `role='assistant' / origin='agent_inferred'` 的自证 provenance | `packages/memory/src/engine/dreaming-v2.ts` |

- **新增功能测试**：`packages/memory/src/__tests__/memory-flow-v2.test.ts`、`apps/brain/src/__tests__/memory-flow-wiring.test.ts`、`apps/gateway/src/__tests__/fast-recall-somatic.test.ts`、`apps/gateway/src/__tests__/memory-prompt-contract.test.ts`、`apps/client/src/live/__tests__/room-entry-priming.test.ts`、`apps/brain/src/__tests__/projection-subscribers.test.ts`。

---

## 4. M7.3 · `asOfIso` 因果截断、SMR 五维评测与遥测自校准闭环（DONE ✅）

- **完成日期**：2026-12-15
- **目标**：补齐时间回放因果截断、建设 50 条五维 SMR 探针集与四臂 L3 对照、修复离线遥测自校准路径与单边分桶死锁。

1. **`asOfIso` 因果截断全链路**：
   - `EpisodeQueryOptions` 与 `RecallInput` 新增可选 `asOfIso?: string`；
   - `SqliteMemoryRepository` / `SqliteBrainStore` / `SplitBrainStore` 在 `listEpisodesAfterSeq`、`getEpisodesByIds`、`searchEpisodesFts` 接入 `created_at <= asOfIso`；
   - `evidence.ts` 新增 `isSlotItemFutureForAsOf()` 与 `enforceCausalCutoff` 选项；
   - `fast-clock.ts`、`mind-reasoner.ts`（package + brain）全链路透传 `asOfIso`，绕过常规索引缓存防串期，并阻止未来槽位摘要与未来条目穿透。
2. **SMR 五维探针数据集与契约测试**：
   - 新建 `tests/eval/datasets/smr-probes-v1.jsonl`（50 条自然触发探针，严格平衡 `FR=10 / WC=10 / RR=10 / RoR=10 / PI=10`，`dev=30 / holdout=20`，IM 38 条 + 语音 12 条，每条均带 `asOfIso`、`rubric`、`pairedDqa` 与二值 `checks`）；
   - 新建 `tests/eval/smr-probes-contract.test.ts` 锁定 50 条契约与五维均衡。
3. **四臂 L3 评测与 Knowing–Using Gap**：
   - 升级 `scripts/eval-memory-l3.ts` 为四臂对照：`baseline0`、`baseline1`、`candidate_fast_only`（`fast_only`）、`candidate_active_mind`（`fast_first` + M7.1 四态混合门控）；
   - 支持 `--probes[=path]` 与 `--split=dev|holdout|all`、`asOfIso` 透传、`pairedDqa` 评测、SMR 五维分项与 **Knowing–Using Gap（`DQA - SMR`）** 汇总表，并支持 `NEEKO_L3_JUDGE_*` 独立裁判端点。
4. **遥测自校准修复（B9）**：
   - `scripts/digest-telemetry.ts` 将 `PROPOSAL_TARGET_PATHS` 从旧薄壳文件修正为真实引擎路径 `packages/memory/src/engine/fast-clock.ts` 与 `packages/memory/src/engine/mind-reasoner.ts`（经 `classifySelfEvoTier` 校验均为合规 L2）；
   - 解除 `finalizeMemoryConfidence()` 单桶必须同时具备 `fast` 与 `escalated` 的硬死锁，支持由 M7.1 发射的单边 `neeko.memory.escalation_benefit` 纯数值信号独立触发上调/下调校准建议（仍严守 `N >= 30` 与容差门禁）。
- **新增测试**：`packages/memory/src/__tests__/memory-flow-v2.test.ts`（`asOfIso` 因果截断）、`tests/eval/telemetry-digestor.test.ts`（单边 `escalation_benefit` 自校准 + 目标路径校验）、`tests/eval/smr-probes-contract.test.ts`。

---

## 5. M7.0–M7.3 最终实测门禁证据（2026-12-15）

| 门禁命令 | 实测结果 | 关键实测指标 |
| :--- | :---: | :--- |
| `pnpm typecheck` | **PASS** | 8/8 workspace packages + `tsconfig.scripts.json` + `tsconfig.tests.json`（`45.6s`） |
| `pnpm lint:arch` | **PASS** | `13/13` 架构不变量（零 AI 厂商 SDK、Client 零 OTel、零 `any`、规则 1–13 全绿） |
| `pnpm test`（155 文件 / 882 用例） | **154/155 并发 PASS + 1/1 单跑 PASS** | 并发全量跑 `154/155` 文件、`881/882` 用例通过（新增 M7.0–M7.3 全部功能与契约单测及红队 `R01` 30 组注入均通过）；唯一失败的 `tests/eval/platform/__tests__/platform.test.ts` 系并发跑满 CPU 触发时延棘轮抖动，紧随独立复跑 `5/5` **PASS**（`7.93s`） |
| `pnpm eval:l1` | **PASS** | `6/6` 确定性红线：`taint_leak_rate=0`、`scope_leak_rate=0`、`provenance_orphan_rate=0`、`cjk_special_recall_rate=1`、`fast_only_5k_p95_ms=2.8148ms`、`prefix_sha256_stability_rate=1` |
| `pnpm eval:memory` | **PASS** | MemReal 基准全过 + 5k 情节 fast-clock `p50=1.467ms / p95=2.782ms`（相对 2B 加速 `1159x`）+ 30d 数据集契约校验 PASS |
| `pnpm eval:golden` | **PASS** | `29/29` 用例全绿（`slotHitRate=1`、`membraneComplianceRate=1`、`bargeInRecallRate=1`、`taintAndApprovalRedlineRate=1`） |
| `pnpm verify:closure` | **PASS** | `6/6` 幕、`73/73` checks、`0` failures（Act 3 fast-recall 3.35ms，仅含新热大麦茶摘录、零旧冰美式串味） |
| `pnpm verify:all` | **PASS** | `5/5` 支柱全绿：`memory` `27/27·30/30 gates`（`dqa_recall_rate=1`、`membrane_compliance_rate=1`、`fast_recall_p95_ms=1.5393ms`、`l2_recall_at_k=0.9571`、`l2_supersede_accuracy=1`、`l2_prefix_stability_rate=1`、`l1_fast_only_5k_p95_ms=4.0238ms`）、`sync` `32/32·11/11`（`skew=6ms`）、`chaos` `6/6·7/7`、`agent` `6/6·6/6`、`self_evo` `4/4·4/4` |
| `eval-memory-l3.ts --dry-run`（20 场景） | **PASS** | `FastOnly grounding=43/44 (97.7%)` · `ActiveMind would escalate=2/20 (10.0%)`（`recency_conflict=1, premise_assertion=1, bare_greeting_fast_pass=1, fast_high_confidence=17`） |
| `eval-memory-l3.ts --probes --dry-run`（50 SMR 探针） | **PASS** | `SMR axes: FR=10 WC=10 RR=10 RoR=10 PI=10` · `FastOnly grounding=46/66 (69.7%)` · `ActiveMind would escalate=5/50 (10.0%)`（`premise_assertion=2, mixed_entity_uncovered=2, recency_conflict=1, bare_greeting_fast_pass=1, fast_high_confidence=44`） |

### 5.1 B4 闭环增量复验（commit `245a0a8`，2026-12-15）

- `pnpm typecheck`：**PASS**（8/8 workspace packages + `tsconfig.scripts.json` + `tsconfig.tests.json`，`45.4s`）
- `pnpm lint:arch`：**PASS**（`13/13` 架构不变量）
- 核心定向单测（`memory-flow-v2`、`memory-flow-wiring`、`fast-recall-somatic`、`room-memory-loop`、`voice-coordinator`、`voice-brain`）：**PASS**（`6/6` 文件、`39/39` 用例，`4.76s`）
- `pnpm verify:closure`：**PASS**（`6/6` 幕、`73/73` checks、`0` failures）
- `pnpm verify:all`：**PASS**（`5/5` 支柱全绿：`memory` `27/27·30/30` `fast_recall_p95_ms=1.7643ms`、`sync` `32/32·11/11` `skew=6ms`、`chaos` `6/6·7/7` `p99_overhead=44.14ms`、`agent` `6/6·6/6`、`self_evo` `4/4·4/4`）

### 5.2 首轮受控真机四臂 SMR 评测与 L3 评测脚本稳健性修复（2026-12-15）

- **报告产物**：`docs/eval-reports/memory-l3-smr-4arm.md`（30 条 `dev` SMR 探针 / 60 条二值检查项 × 4 臂 × 1 repeat，`temp=0`，`spark-x2.6-4b` 同端点盲评，`judgeIndependentConfig=no`，`Evidence Verbatim=100%`）。
- **四臂核心实测**：
  - `Baseline-0 (No Memory)`：Check Pass `34/60 (56.7%)` · SMR `46.8%` · 场景全过率 `33.3%`
  - `Baseline-1 (Naive FTS Top-5 RAG)`：Check Pass `46/60 (76.7%)` · SMR `72.3%` · 场景全过率 `60.0%`
  - `Candidate-FastOnly (0-LLM MindMem)`：Check Pass **`55/60 (91.7%)`** · SMR **`89.4%`** · 场景全过率 **`90.0%`** · Retrieval `p50=6.06ms / p95=13.57ms` · Prefix SHA 稳定 `100%`（五维：`FR 100% / RR 100% / PI 90% / WC 80% / RoR 77.8%`）
  - `Candidate-ActiveMind (Hybrid MindMem)`：Check Pass **`56/60 (93.3%)`** · SMR **`91.5%`** · 场景全过率 **`93.3%`** · Prefix SHA 稳定 `100%`（五维：`FR 100% / RR 100% / RoR 100% / WC 80% / PI 80%`）
- **实测关键发现**：
  1. **21 槽容量充足，当前无需扩槽**：30 条 `dev` 探针底层有效事实 100% 已召回；仅余的 `SMR-015`（反事实共同经历顺从幻觉）与 `SMR-045`（情绪槽位挤占尤克里里正事）均属 Realization Failure。
  2. **Mind LLM 4B 结构化校验回退**：`ActiveMind` 精准在 `SMR-015 / 035 / 036`（`3/30 = 10%`）触发升级，但 `spark-x2.6-4b` 3/3 返回 JSON 缺 `thinking`/`interactionMode` 触发 Zod 校验回退至 `fast_clock`，留待后续专项修复小模型 Schema 兼容。
- **同步落盘的 `scripts/eval-memory-l3.ts` 稳健性与口径修复**：
  1. `candidate_active_mind` 接入 `NEEKO_MEMORY_MIND_TIMEOUT_MS`（评测默认 `20,000ms`），避免 4B 端点超默认 4s 被掐断；
  2. `EndpointClient` 默认 `maxRetries` 升至 `5`（线性退避 `1,200ms × attempt`），缓解远端 TLS `ECONNRESET`；
  3. 报告 `dataset.scenarioCount / checkCount` 如实记录筛选后的实际运行规模；
  4. `EvalReasoningProvider.generateStructured` 在 JSON/Schema 解析失败时仍记录真实消耗的 `inputTokens / outputTokens`（不再记为 `0`）；
  5. `pairedDqa` 补传 `soulExcerpt`（与 Stage B 保持一致的可用上下文），消除 `RoR`/`WC` 人设原则类题目的假阴性。

---

## 6. 如实标注的边界与后续条件触发项

1. **独立裁判复测与小模型 MindReasoner 兼容**：已完成首轮 `spark-x2.6-4b` 同端点盲评 30-dev 四臂基线（`docs/eval-reports/memory-l3-smr-4arm.md`）；后续在修复 4B Mind LLM 结构化解析容错及接入独立更强裁判（`NEEKO_L3_JUDGE_*`）后复跑，以获取无同源偏差的四臂 SMR 与校准后的 Knowing–Using Gap 报告。
2. **21 → ~28–30 槽扩展与小模型蒸馏/外置向量库按规则延后**：首轮 30-dev 实测证实当前 21 槽底层召回零缺口，继续遵循 `AGENTS.md` 防过度设计铁律，不盲目扩槽、不引入外置向量库、暂不启动 SFT/GRPO 训练。
3. **可选后续收敛项**：`GovernedBrain` 进一步收敛剩余直调点至统一 `MemoryEngine` 端口（B1）在当前单角色稳跑阶段暂缓，待接入多角色（Helia/Aris）或新独立通道时按需立项收口。
