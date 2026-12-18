# V1 Task 03 中文打断识别与声学情绪评测回放工具 - 需求规格

## Overview
- **Summary**: 为 Gateway 全双工打断（barge-in）决策层搭建一个可离线复跑的回放评测工具，冻结首批中文标注集，输出误打断率、漏打断率、噪声误触发率、P50/P95 延迟与超时率、回退率、CPU/RSS 基线读数；保持现有 220ms/260ms 超时契约不变。
- **Purpose**: 在改动打断正则、决策 provider 或 VAD 端点策略之前，先有可重复、可判定的回归基线，避免分类行为静默退化；本轮只做测量与基线，不调模型、不调阈值。
- **Target Users**: Neeko 语音链路维护者、后续 Task 03 后续切片（音频模型评测/阈值调优）的执行者、代码审查者。

## Goals
- 一套离线可跑的回放 harness：注入 `FastDecisionProvider`（含离线 fetch 替身），对冻结标注集逐条决策并汇总指标。
- 冻结首批中文打断/附和/噪声/半成品语音标注集，schema 可校验、条目可溯源，不依赖公网、真实 LLM 或凭证。
- 指标口径固定为脚本可复算的公式，报告含每类计数与分母；基线读数归档到 `.eval-results/`。
- 守护现有决策超时契约：jev/http provider 默认 220ms，gemini/openai-decisions 默认 260ms，本轮不得改动。

## Non-Goals
- 不训练/微调音频或文本分类模型，不新增在线决策 provider。
- 不修改打断正则（`EXPLICIT_BARGE_IN_RE` / `INLINE_BARGE_IN_RE` / `BACKCHANNEL_RE`）、VAD hangover、噪声底跟踪或任何阈值。
- 不改 `voice-coordinator.ts` 的并发、状态机、回合排队与异步后台决策逻辑。
- 不做端到端语音通道回放（客户端 `AdaptiveVadEngine`、TTS 下行打断链路不在本切片）；声学情绪/疲劳概率（`immediateMood`/`fatigueScore`/`addressedToAgentProb`）的标注一致性评测不在 P0。
- 不在本切片接入真实远端 provider 联机跑分；不把 AI vendor SDK 引入 protocol/gateway 决策路径。
- 不 commit/push/checkout/worktree；不改本规格与 harness 之外的业务代码。

## Background & Context
- 决策契约位于 `packages/protocol/src/fast-decision.ts`：`FastDecisionInputSchema` / `FastDecisionOutputSchema` / `FastDecisionProvider.decide(input, signal?)`；输出 `turnAction ∈ {yield_and_listen, backchannel_only, interrupt_and_reply, ignore_noise}`，`source ∈ {remote, fallback}`，带 `latencyMs`、`confidence`。
- `apps/gateway/src/voice/fast-decision-provider.ts`：
  - L15-16 `DEFAULT_FAST_DECISION_TIMEOUT_MS = 220`、`DEFAULT_HOSTED_DECISION_TIMEOUT_MS = 260`；`QwenAudioJevProvider` / `HttpFastDecisionProvider` 默认 220ms，`GeminiDecisionProvider` / `OpenAiDecisionsProvider` 默认 260ms，超时经 `AbortSignal.timeout(...)` 熔断后走 deterministic fallback。
  - 本地兜底 `DeterministicFastDecisionFallback` 为 0ms 确定性分类；远端失败/ schema 校验失败/超时均回退到该兜底。
- `apps/gateway/src/voice/voice-coordinator.ts`：忙态（`assistantBusy`）同步等待 provider 决策；闲态先走本地兜底、远端分数异步刷新（L2032-2074：本地兜底 L2036，远端异步 Promise 发起 L2057-2059，回调落库 L2062-2066）；`instant-command-router.ts` 在 provider 之前先匹配 `barge_in_stop` 等即时指令。
- 客户端 VAD 为 `apps/client/src/audio/voice-vad.ts` 的 `AdaptiveVadEngine`（headset ~180ms / speaker ~320ms 确认窗 + EMA 噪声底），属客户端端点检测，本切片只在评测输入中携带 `vadProfile`，不回放 VAD 状态机。
- 既有回放/压力评测约定：`scripts/eval-orchestration-replay.ts`、`scripts/eval-voice-live-stress.ts`；冻结数据集约定见 `tests/eval/datasets/`（如 `timeline-30d-v1.jsonl`）；`.eval-results/` 与 `/data/` 已在 `.gitignore` 内。

## 分层分拣（P0 必做 / 进阶预留 / 条件触发）

### P0 必做
1. **冻结首批标注集与 schema 校验器**（精确文件见下「接口与文件边界」）
   - *防加戏红线*：不做训练集/验证集划分，不扩充多说话人/远场/方言样本；音频背书为可选字段，P0 以 transcript 标注为主。
   - *接口预留*：数据集条目保留 `audioRef`（相对仓库的 16kHz 单声道 WAV 路径）与 `vadProfile` 字段，供后续声学回放直接挂载。
2. **回放 harness 与指标计算**：逐条调用注入的 provider，按固定公式统计六类指标 + CPU/RSS，输出结构化报告（JSON + 控制台表格）。
   - *防加戏红线*：不做 provider 在线 A/B、不做自动阈值搜索、不画趋势图。
   - *接口预留*：provider 经工厂/构造注入，harness 不直接读环境变量；后续可替换为联机远端 provider 或新模型。
3. **超时契约守护**：测试断言默认预算常量仍为 220/260ms，既有 gateway voice 测试与 typecheck 全绿。
   - *防加戏红线*：不放宽既有测试断言，不为 harness 新增网络 I/O 或 vendor SDK。

### 进阶规格（保留设计，暂不阻塞本切片）
- 真实远端 provider 联机评测：带凭证、限流与样本外 held-out 标注集，记录远程延迟分布与回退原因细分。
- 声学情绪评测：对 `immediateMood` / `user_fatigue` / `addressedToAgentProb` 产出人工标注一致性（一致率/相关系数）。
- VAD 层回放：对 `AdaptiveVadEngine` 的 hangover、噪声底在同一批音频上回放端点误检/漏检。
- 语音情绪标签体系（开心/低落/惊讶/附和等）扩展与标注指南。

### 条件触发，暂不排期
- 基于回放数据微调 Jev-Tiny/本地 VAD 或训练中文打断分类器：触发条件为 P0 基线误打断率/漏打断率超出门禁，且累积 ≥ 一屏真实中文打断样本；记入 `docs/IDEAS_BACKLOG.md`（已有「Jev-Tiny 中文真人数据集调优」条目，复用不重复建）。
- NPU/定长前端导出、自动阈值搜索、多说话人远场噪声采集：同上，待首批线上样本与基线确认后再排期。

## 接口与文件边界
- **新增（本切片唯一写入面）**
  - `tests/eval/datasets/voice-bargein-v1.jsonl`：冻结标注集，每行一条（schema 见下）。
  - `scripts/validate-voice-bargein-dataset.ts`：导出 `validateVoiceBargeinDataset()`，校验 schema、标签合法、id 唯一、`audioRef` 存在（若提供）；供 harness 与单测复用。
  - `scripts/eval-voice-bargein-replay.ts`：回放 harness，CLI 可选 `--dataset`、`--provider <fallback|http|qwen-audio-jev|gemini-decision|openai-decisions>`、`--out-dir`；默认离线替身驱动。
  - 报告输出目录：`.eval-results/voice-bargein-v1/`（`report.json`、控制台日志；已 gitignore）。
- **只读引用，不得修改**
  - `apps/gateway/src/voice/fast-decision-provider.ts`、`voice-coordinator.ts`、`instant-command-router.ts`、`apps/client/src/audio/voice-vad.ts`、`packages/protocol/src/fast-decision.ts`。
- **数据集条目 schema（JSONL）**
  - `id: string`（唯一）；`category: explicit_bargein | backchannel | noise | yield_partial`；`transcript: string`；`isFinal: boolean`；`assistantBusy: boolean`；`playedMs?: number ≥ 0`；`vadProfile?: 'headset' | 'speaker'`；`audioRef?: string`（仓库相对路径，16kHz 单声道 PCM/WAV）；`groundTruth: FastTurnAction`；`note?: string`。
  - 首批下限（P0 最小可用）：总数 ≥ 60；`explicit_bargein` ≥ 18、`backchannel` ≥ 14、`yield_partial` ≥ 14、`noise` ≥ 14；`groundTruth=ignore_noise` 仅出现在 `noise` 类。
- **指标公式（脚本必须按此实现）**
  - 设 N = 参与决策的标注条目数；`I = {groundTruth=interrupt_and_reply}`；`N_Noise = {groundTruth=ignore_noise}`。
  - 误打断率 falseInterrupt = |{x ∉ I : pred(x)=interrupt_and_reply}| / |¬I|。
  - 漏打断率 missedInterrupt = |{x ∈ I : pred(x)≠interrupt_and_reply}| / |I|。
  - 噪声误触发率 noiseFalseTrigger = |{x ∈ N_Noise : pred(x)≠ignore_noise}| / |N_Noise|。
  - 回退率 fallbackRate = |{x : source=fallback}| / N。
  - 超时率 timeoutRate = |{x : timedOut=true}| / N；`timedOut` 由 provider 熔断/超时错误或 `latencyMs ≥ 当前 provider 预算` 判定；预算：jev/http 220ms，gemini/openai-decisions 260ms。
  - 延迟：全部条目 `latencyMs` 的 P50 / P95（远程条目单独一列，可选）。
  - 资源：整批前后 `process.cpuUsage()` 差值与 `process.memoryUsage().rss` 峰值；报告 CPU ms/决策、峰值 RSS MB。

## Functional Requirements
- **FR-1**: harness 能以注入方式运行任一 `FastDecisionProvider`；离线模式下远端 provider 使用可脚本化的 fetch 替身（固定延迟/可注入错误），不触达公网、不读取凭证。
- **FR-2**: 标注集经校验器通过后方可进入回放；缺 `groundTruth`、非法标签、重复 id、指向不存在 `audioRef` 的条目必须报错退出。
- **FR-3**: 报告 JSON 包含：数据集版本/条数、按 category 与 groundTruth 的混淆计数、六类指标值与分母、P50/P95、CPU/RSS、provider 标识与预算；控制台输出同口径摘要。
- **FR-4**: 超时契约守护测试断言 `DEFAULT_FAST_DECISION_TIMEOUT_MS === 220`、`DEFAULT_HOSTED_DECISION_TIMEOUT_MS === 260`，且工厂默认预算选择与现有实现一致。
- **FR-5**: 评测输入严格按 `FastDecisionInputSchema` 构造；`sessionId`/`inputTurnId`/`activeOutputTurnId` 等必填字段由 harness 填确定性占位值；schema 拒绝的条目不得进入 provider。

## Non-Functional Requirements
- **NFR-1**: 全流程确定性：同一数据集 + 同一替身响应必须复现同一指标值；不依赖墙钟时间、随机数或外部服务。
- **NFR-2**: harness 与校验器不得在 protocol/gateway 决策路径引入 AI vendor SDK、网络 I/O 或密钥读取；复用既有 `@neeko/protocol` 类型契约。
- **NFR-3**: 不得通过删改既有测试、放宽断言或调阈值使结果变绿；既有 voice 测试必须原样通过。
- **NFR-4**: 资源采样在 Node 本机完成；不要求 Docker、公网或真实 TTS/ASR。

## Constraints
- **Technical**: TypeScript strict、Vitest、既有 Zod schema；脚本沿用 `scripts/eval-*.ts` 的 tsx 运行方式；产物落 `.eval-results/`，不入 Git。
- **Business**: 本切片单目标 = 测量基线；不顺手重构决策层、不捆绑正则/VAD/模型改动。
- **Dependencies**: 依赖 `FastDecisionInput/Output` 契约保持不变；若后续契约变更，本规格需同步修订。
- **Delivery**: 仅写上述新增文件；不执行任何 git 操作。
- **篇幅说明**：本 spec/tasks 按仓库既有 `.trae/specs` 交付格式编写（schema、公式、AC 与证据项可追溯），正文略超 lean 模板「单张 Issue 正文 ≤ 2,000 字」的 Issue 正文指引；内容无注水或防御性抽象，篇幅由可追溯条目构成。

## Assumptions
- P0 标注以 transcript 为主即可暴露文本分类侧的误打断/漏打断；声学层噪声误触发先用标注 + 可选音频回放覆盖，不要求首批全量音频背书。
- `barge_in_stop` 即时指令在 provider 之前已被路由器拦截，harness 评测对象是 provider 输出；即时指令路由行为由既有 `instant-command-router` 测试守护，本切片不重复覆盖。
- 噪声误触发按「输出非 `ignore_noise` 即计」统计；`backchannel_only` 对噪声样本同样计为误触发。

## Acceptance Criteria（仅 P0）

### AC-1: 离线回放跑通并输出全量指标
- **Type**: `rule`
- **Given**: 冻结标注集与离线 fetch 替身。
- **When**: 运行 `tsx scripts/eval-voice-bargein-replay.ts`（默认 provider=fallback，替身驱动）。
- **Then**: 退出码 0；`.eval-results/voice-bargein-v1/report.json` 含误打断率、漏打断率、噪声误触发率、回退率、超时率、P50/P95、CPU/RSS，每项带计数与分母；控制台摘要与 JSON 一致。
- **Pass Condition**: 报告六类指标字段齐全且非空；替身响应固定时二次运行指标完全一致。
- **Evidence**: 命令退出码、`report.json` 字段与计数、两次运行一致性记录。

### AC-2: 标注集 schema 强制校验
- **Type**: `rule`
- **Given**: 标注集 JSONL。
- **When**: 运行校验器（harness 前置或 `validate` 子命令）。
- **Then**: 合法集通过；注入缺 `groundTruth`、非法 `turnAction`、重复 id、悬空 `audioRef`、`noise` 类误标非 `ignore_noise`、非 `noise` 类标注越类 GT（如 `backchannel` 样本 GT 标 `interrupt_and_reply`）的反向用例均被拒绝并退出非 0；P0 条数下限（≥60，四类分布）在报告中可核对。
- **Pass Condition**: 校验器单测覆盖正反向用例；数据集不依赖公网/LLM/凭证。
- **Evidence**: 校验器测试输出、数据集行数与分类计数、反向用例失败记录。

### AC-3: 220/260ms 超时契约不回归
- **Type**: `rule`
- **Given**: 本切片全部改动。
- **When**: 运行 gateway voice 相关测试与全仓 typecheck。
- **Then**: 守护断言 `220` / `260` 常量与工厂默认预算选择通过；既有 voice 测试全绿；harness 未修改默认超时常量，也未在决策路径新增 vendor SDK。
- **Pass Condition**: `pnpm --filter @neeko/gateway typecheck`（或仓库既有 typecheck 入口）退出 0；既有 `apps/gateway/src/__tests__/voice-*.test.ts` 全绿；全仓搜索确认 harness 未读取 `*_API_KEY`、未 import vendor SDK。
- **Evidence**: 测试/typecheck 退出码与计数、常量断言行号、搜索结果。

### AC-4: 指标口径可复算、可追溯
- **Type**: `rule`
- **Given**: 任一条标注样本与一条 provider 输出记录。
- **When**: 按规格公式手工复算任一指标。
- **Then**: 与报告值一致；报告混淆矩阵可定位每条误判样本（id、GT、pred、source、latencyMs、category）。
- **Pass Condition**: 报告含逐条判定明细；公式与脚本字段一一对应。
- **Evidence**: 报告明细片段、公式对照。

### AC-5: 交付边界
- **Type**: `rule`
- **Given**: 完成态工作树。
- **When**: 核对写入文件清单。
- **Then**: 仅新增本规格「接口与文件边界」列出的文件；无业务代码改动、无 git 操作、无密钥入库。
- **Pass Condition**: 文件清单与规格一致；`git status` 中业务源码零改动（由执行者核对并记录）。
- **Evidence**: 新增文件清单、`git status --short` 摘录。

## Open Questions
- 无。若执行中发现 transcript 标注无法区分某类真实误触发（必须音频才能判定），暂停并在报告中标记为「声学未覆盖」，不擅自扩样本或改阈值；样本扩充与音频背书属进阶/条件触发项。
