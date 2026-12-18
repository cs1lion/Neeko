# Fast Brain v2 — Full-Duplex Voice Fast-Loop Plan

> **Status**: `P0 + P1 VOICE COMPLETE` — P0 (Slice 1–3) merged on `main @ b4f5161`; P1 hosted typed decision adapters (`GeminiDecisionProvider` / `OpenAiDecisionsProvider` + `VoiceBudgetTracker` billing) and opt-in adaptive VAD endpoint narrowing (`voice.vad.endpoint_hint`) completed on `feat/fast-brain-v2-p1`.
> **Origin branch**: `feat/fast-brain-v2` (branched from `main @ 900f59b`); implementation merged into `main`.
> **Reference**: Absorbs *Freefall* (`walidboulanouar/freefall`) + *Skydive* typed-decision & streaming-overlap patterns while preserving Neeko's `<3ms` `@neeko/memory` FastClock, 3D/Live2D 6ms choreography sync, custom TTS voice, and hard `DeferredApproval` safety gate.

## 0. Locked Scope & Decisions (2026-12-16)
- **Q1 = A**: Focus strictly on **real-time voice full-duplex fast brain** (`apps/gateway/src/voice`, `apps/client/src/audio`, `packages/protocol`). No IM MindReasoner rewrite or desktop GUI control in this track.
- **Q2 = D + Seamless Model Slot**: P0 adds **zero new paid APIs** (0ms deterministic rules + existing `QwenAudioJevProvider` / local fallback), while keeping protocol schemas, coordinator consumption, and provider factory slots ready for drop-in P1 typed decision models (`gemini-decision-1` / `gpt-6-luna` / `jev`).
- **Q3 = A**: **Conservative partial prewarm** only (0ms instant commands + read-only `fast-recall` prewarm on partial ASR). No speculative LLM generation rollback in P0.
- **Q4 = B**: `NEEKO_FAST_DECISION_REQUIRE_ADDRESSED=false` by default (private 1-on-1 call); protocol field `addressedToAgentProb` reserved for speaker/noisy rooms.
- **Q5 = A**: **100% preserve hard security gates** (`DeferredApproval`, `untrusted` taint firewall, `BrowserActionPolicy`). Fast decisions may only tighten or route — never bypass approval.
- **Q6 = A**: Deliver atomically in isolated worktree (`Slice 1 → 2 → 3`) with green gate (`pnpm typecheck && pnpm lint:arch && pnpm test`) per slice.

---

## 先讲人话
当前 Neeko 语音连麦已有 `FastDecisionProvider`、流式 `<seg/>` 与 `<3ms` `fast-recall` 骨架，但存在四处真实断点：(1) 摄像头每 3 秒无差别编码上传静止画面；(2) `dispatch_brain_task` 要等整段 LLM 正文流结束才派发；(3) `asr.onPartial` 未做 0ms 瞬时指令拦截与只读记忆预热；(4) `escalateToSlowBrain` 字段悬空且缺未来外部决策模型的无侵入插拔位。本计划用 3 个零新费用的 P0 原子切片接通上述断点，再按需在 P1 接入托管类型化决策 API。

---

## P0 必做核心项（已逐片落地）

### 1. Slice 1 · 客户端视觉 Change-Gate `[x]`
- **落点**：`apps/client/src/audio/vision-capture.ts`、`apps/client/src/audio/voice-session-controller.ts`
- **动作**：新增复用离屏 `96×60` 灰度缓冲的 `VisionFrameChangeGate`（MAD 阈值 `1.5`，静态心跳 `9_000ms`），在 `512px` JPEG 编码前门控；自动抓拍未变化返回 `'unchanged_skipped'` 并由控制器静默跳过；手动“看一眼”始终直通。
- **防加戏红线**：不改 `apps/client/src/engine/` 零分配帧循环；不引入端侧 CV/ML 模型；保持 `visionIdleStopMs` 休眠语义。
- **接口预留**：门控阈值与开关透传配置，后续可接入 `NEEKO_VOICE_VISION_CHANGE_GATE`。

### 2. Slice 2 · 语音工具流式提前派发 `[x]`
- **落点**：`apps/gateway/src/voice/fast-voice-llm.ts`、`apps/gateway/src/voice/voice-coordinator.ts`
- **动作**：`VoiceTurnStreamInput` 增加 `onToolCallReady?: (req, toolCallIndex) => void`；SSE 流中参数 JSON 一旦闭合（或 `finish_reason === 'tool_calls'`）即按索引去重提前派发 `dispatch_brain_task` 至 Brain `/internal/inbox` 并下发 `voice.tool.queued`，不再等整段正文流结束。
- **防加戏红线**：不改变 `voice_llm` 工具的 `DeferredApproval` 审批策略；不新增新的工具协议。
- **接口预留**：统一派发辅助函数保留 `toolCallIndex` 去重与取消链路一致。

### 3. Slice 3 · 0ms 瞬时指令 + 半句只读预热 + 无缝决策模型插拔口 `[x]`
- **落点**：`packages/protocol/src/fast-decision.ts`、`apps/gateway/src/voice/instant-command-router.ts`（新增）、`apps/gateway/src/voice/fast-decision-provider.ts`、`apps/gateway/src/voice/voice-coordinator.ts`、`apps/gateway/src/main.ts`、`.env.example`
- **动作**：
  1. `InstantCommandRouter`（`<1ms` 纯函数，`≤10` 有效字 + 上下文守卫）：局部转写即可即时取消后台任务或触发忙碌急停；
  2. `asr.onPartial` 只读预热 `fast-recall`（`≥6` 字触发、每轮最多 2 次、`25ms` 熔断、绑定 `inputTurnId` + `AbortController`；终稿 CJK Bigram 重叠度 `≥0.75` 时 `0ms` 复用，绝不脏写记忆）；
  3. 激活悬空的 `escalateToSlowBrain` 与可选 `addressedToAgentProb` 消费逻辑，并在 `createFastDecisionProviderFromEnv` 预留自定义/外部 typed decision provider 工厂插槽，实现 P1 模型接入零改动编排器。
- **防加戏红线**：绝不将局部转写或预热结果写入 `@neeko/memory`；绝不替换 `<3ms` `FastClock`；绝不在空闲轮 `utterance.end` 后引入同步远程等待（守住 `#74`）。
- **接口预留**：`FastDecisionOutputSchema` 可选字段（`addressedToAgentProb` / `intentCompleteProb` / `instantCommand` / `memoryHintDomain`）已在本提交先行落盘。

---

## 进阶规格（P1 进展）
- [x] **托管类型化快决策适配器**：原生 `fetch`（零 AI SDK）新增 `wrapPcm16LeAsWav`、`GeminiDecisionProvider`（`gemini-decision-1`，支持 16kHz `audio/wav` 音频切片 + 文本单次多问）与 `OpenAiDecisionsProvider`（`gpt-6-luna`，纯文本/JSON），已接入 `createFastDecisionProviderFromEnv` 与 `VoiceBudgetTracker.recordDecisionTokens`。
- [x] **自适应端点收窄**：`NEEKO_VOICE_ADAPTIVE_ENDPOINT=true` 时，在 `intentCompleteProb >= 0.85` 触发单次 `voice.vad.endpoint_hint` 将客户端当前轮次 `AdaptiveVadEngine` 尾静音安全收窄至 `280ms`（钳制 `[180, 550]`，轮末自动复位 `550ms`）。
- [ ] **IM 10% 升级记忆选槽可选适配**：独立评估是否在 `apps/brain` 适配层对接 Decision API（零改动 `packages/memory`）。

## 条件触发，暂不排期（已同步记入 `docs/IDEAS_BACKLOG.md`）
- 激进半句抢跑 LLM 生成与闪回回滚（仅当 P0+P1 实测 TTFA 仍不达标时触发）。
- `apps/mcp-host` 接入 Freefall MCP 桌面 GUI 伴随操控（归属“赛博合租”独立 Epic）。
- 端到端原生多模态语音（`RealtimeSessionProvider`）与端侧 NPU/ONNX 定长前端导出。

---

## 验收标准（仅限 P0）
- [x] **Slice 1**：静态画面 30s 内上传帧数降幅 `≥ 70%`，手动“看一眼” 100% 放行，客户端单测通过。
- [x] **Slice 2**：`dispatch_brain_task` 在 SSE 正文结束前即入 Brain 队列，流尾收尾零重复派发。
- [x] **Slice 3**：局部转写命中“别查了” `<5ms` 取消任务；预热命中（Bigram `≥0.75`）零二次 `fast-recall` RPC；`barge_in` 100% 取消在途预热且零记忆脏写；`escalateToSlowBrain` 与外部 provider 工厂插槽具备确定性单测。
- [x] **全仓门禁**：`pnpm typecheck && pnpm lint:arch` 及全部语音核心/新增单测全绿。
