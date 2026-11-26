# Spec: Step 5A — 模块化实时语音连麦、可打断管线与按需视觉对话

- **Phase**: Phase 5A（对应 Roadmap Phase 3 的实时音视频闭环）
- **Status**: Ready for Final Approval（Builder Check 已通过 · 2026-11-25）
- **Scope**: `packages/protocol`, `apps/gateway`, `apps/brain`, `apps/client`, `scripts/deploy-instabox.ts`, `scripts/verify-wss-proxy.ts`, `.env.example`
- **Related ADRs**: [ADR-001](../ADR/ADR-001-ios-dual-channel-and-proactive-call.md), [ADR-003](../ADR/ADR-003-typescript-monorepo-and-provider-agnostic.md), [ADR-005](../ADR/ADR-005-persona-and-tool-decoupling.md), [ADR-007](../ADR/ADR-007-gateway-owner-trust-boundary.md), [ADR-008](../ADR/ADR-008-cloud-brain-deploy-and-secret-tiering.md)
- **Existing Anchors**: [providers.ts](../../packages/protocol/src/providers.ts), [realtime.ts](../../packages/protocol/src/realtime.ts), [always-on.ts](../../packages/protocol/src/always-on.ts), [mic-lipsync.ts](../../apps/client/src/audio/mic-lipsync.ts), [gateway-server.ts](../../apps/gateway/src/gateway-server.ts), [proxy-fetch.ts](../../apps/gateway/src/proxy-fetch.ts), [governed-brain.ts](../../apps/brain/src/governed-brain.ts), [deploy-instabox.ts](../../scripts/deploy-instabox.ts), [apps/gateway/AGENTS.md](../../apps/gateway/AGENTS.md), [apps/client/AGENTS.md](../../apps/client/AGENTS.md)
- **Design Artifact Trail**: `.ryugi/artifacts/document/step5a-realtime-voice/doc.xml`（Round 1–2 对齐记录；本地预览服务不可达时于聊天完成 2 轮收敛与 Builder Check）

---

## 1. Intent & Why（目标与动因）

3D 阁楼房间（Step 5B）与单机云端大脑（Step 5）已经打通，但 Neeko 目前仍只能通过 IM 与字幕气泡互动。Step 5A 要让 Neeko 真正“开口打电话、看见主人的桌面”。

与原生端到端 Realtime Speech-to-Speech 大模型不同，主人在本阶段明确选择了**音色/人设优先 + 日常成本可控**路线：
- **为什么用模块化语音流水线**：把 `VAD 门控 + 流式 ASR → 口语化流式 LLM → 定制二次元流式 TTS` 封装进既有的 `RealtimeSessionProvider` 抽象（同时保留双适配器接口），既能使用 MiniMax `speech-2.6-turbo` / Fish Audio `s2-pro` 的二次元定制音色，又能 100% 沿用 `soul/SOUL.md`、三维情绪与夜间 Dreaming 记忆，并把月度语音总费用严格控制在 **¥50/月以内**。

### 1.1 Goals（本阶段必达）
1. **双适配器抽象**：保留 `RealtimeSessionProvider` / `RealtimeSessionHandle` 接口，Step 5A 落地 `PipelineRealtimeSessionProvider`，同时预留未来接入原生端到端 Realtime 厂商的接口槽位（不耦合上层）。
2. **低 TTFA 实时连麦与 Barge-in 打断**：首句按标点流式切句喂 TTS；支持 `耳机模式 / 外放模式` 自适应 VAD +「立即打断 / 按住说话（PTT）」按钮兜底；被打断时用递增 `turn_id` 严格丢弃残余音频与过期异步回调，仅将实际播出的文本前缀写回上下文。
3. **iOS Safari 真机可跑的 WebAudio 链路**：`AudioContext` 保持原生采样率并在用户手势内同步解锁；独立采集/播放 `AudioWorklet` 完成 `48kHz ↔ 16kHz / 24kHz` 重采样与环形缓冲；起播 100–200ms 轻微淡入帮助 iOS 硬件 AEC 收敛；播放流接入 `AnalyserNode` 驱动 VRM 元音口型；开启 Wake Lock 防锁屏断连。
4. **按需低频视觉**：连麦中支持开关摄像头或点击“给她看一眼”（≤1fps），长边 ≤768px、JPEG ~50KB，不阻塞同链路语音帧。
5. **记忆闭环与后台任务回流**：开麦 `2.5s` 超时兜底秒接通并支持晚到上下文热注入；挂断、WS 异常断连或静默超时均按 `callSessionId` 幂等汇总写入 `voice_call_summary`（跳过 0 轮误触，挂断后飞书立即可接话）；异步工具完成后若仍在通话则排队在间隙自然口播，否则回落飞书。
6. **单机 InstaBox 代理与密钥兼容层**：Gateway 上游 WS 统一走 `EnvHttpProxyAgent`，MiniMax 支持 `wss` / `https` 流式双传输，附带 InstaBox `wss://` 代理头替换最小实测脚本，规避线上 `401` 风险。

### 1.2 Non-Goals / Anti-Goals（明确不做）
- **不做**第一版即接入原生 OpenAI Realtime / Gemini Live 音频大模型（仅保留适配器扩展点）。
- **不做** WebRTC / STUN / TURN 媒体穿透服务器（统一走公网 443 反代下的 WSS）。
- **不做** MediaSource Extensions（MSE）音频播放（iOS Safari 兼容性与首帧延迟差，统一用 `AudioWorklet` 环形缓冲）。
- **不做**连麦全程默认常开 1fps 摄像头上传（必须由主人主动开关或点按触发）。
- **禁止**在 `apps/client` 引入任何 AI/ASR/TTS 厂商 SDK 或 API Key；**禁止**在任何连接或报错日志中打印 `Authorization` / API Key 头；**禁止**在语音通道绕过 `DeferredApproval` 直接执行外部写操作。

---

## 2. Constraints & Budget（工程约束与成本预算）

1. **Monorepo 边界**：
   - `packages/protocol`：零网络 I/O、零厂商 SDK，新增语音 WS 帧协议、工具与记忆摘要 Schema。
   - `apps/gateway`：持有 ASR/TTS/LLM 凭证（环境变量 / InstaBox Org Secrets / 单机 `runtime.env` 兜底），承载 `/ws/voice` 鉴权、流水线编排、限额与断连汇总。
   - `apps/brain`：提供只读语音上下文快照 `/internal/voice/context`、处理 `voice_call_summary` 与 `callScoped` 异步任务回流，不承载高并发流式音频。
   - `apps/client`：Layer 1 (`src/engine/`) 保持零 React/DOM/WebAudio 依赖；`AudioWorklet` 与重采样逻辑隔离在 `src/audio/`。
2. **月度预算护栏（目标 ≤ ¥50 / 月）**：
   - **ASR（阿里云百炼 `paraformer-realtime-v2`）**：按输入音频计费 `¥0.00024/秒（≈ ¥0.864/小时）`。靠前端 VAD 门控 + 后端单句 `run-task`/`finish-task` 起停消除静音计费；按每天有效开口 10–15 分钟计，月均约 **¥4–7**。
   - **TTS 主力（MiniMax 国内版 `speech-2.6-turbo`）**：`¥2.00/万字符`（汉字按 2 字符计 ≈ `¥0.40/千汉字`），通过口语短句系统提示词控制每轮回复字数（默认软上限 ~80–120 汉字），月留 ~¥30–35 可播约 **7.5–8.7 万汉字**。
   - **TTS 备选（Fish Audio `s2-pro` / `s2.1-pro`）**：`$15/1M UTF-8 bytes`（1 汉字 3B ≈ `¥0.32/千汉字`），作为同接口可切换备选（规避即将退役的 `s1`）。
   - **硬限额机制**：Gateway 记录每日/当月已发送 TTS 字符数与 ASR 有效秒数（原子持久化到 `${NEEKO_DATA_DIR}/voice-usage.json`，工作区外 `chmod 600`，默认 `NEEKO_VOICE_MONTHLY_BUDGET_CNY=50`），触发软告警后提示、达到硬限额拒绝新语音轮次并降级文字气泡提示。
3. **反代与长连接要求**：
   - 公网反代对 `/ws/voice` 必须关闭缓冲（如 Nginx `proxy_buffering off;` / `X-Accel-Buffering: no`）并放宽空闲读超时（配合 Gateway 15s 心跳保活）。

---

## 3. Architecture & Data Flow（整体架构与链路）

### 3.1 模块关系图
```mermaid
flowchart LR
  subgraph Client["apps/client (iOS Safari / Desktop)"]
    UI["VoiceCapsule + CallInviteOverlay<br/>耳机/外放 · 静音 · 打断 · PTT · 相机"]
    Cap["Capture AudioWorklet<br/>原生48kHz -> 16kHz Int16 PCM + 250ms预缓冲 + VAD"]
    Play["Playback AudioWorklet<br/>24kHz PCM -> 原生48kHz + 150ms淡入 + 环形缓冲"]
    Ana["AnalyserNode -> AvatarRuntime<br/>60fps 元音口型"]
    Cam["VisionCapture<br/>≤768px JPEG ~50KB ≤1fps"]
  end

  subgraph Gateway["apps/gateway (/ws/voice + PipelineRealtimeSessionProvider)"]
    Auth["OwnerAuth Cookie + Same-Origin + 单会话互斥锁"]
    VoiceCoord["VoiceSessionCoordinator<br/>turn_id 栅栏 · 待播队列 · 用量护栏 · 断连汇总"]
    ASR["AliyunParaformerAsrAdapter<br/>undici WS+Proxy · 按句 run/finish-task"]
    FastLLM["FastVoiceLlmStream<br/>首句标点切句 + 多模态切换 + 异步Tool派发"]
    TTS["MiniMax (wss/https双模) / FishAudio (s2-pro)<br/>24kHz PCM 流式输出"]
  end

  subgraph Brain["apps/brain (GovernedBrain)"]
    Ctx["GET /internal/voice/context<br/>2.5s超时降级 + 晚到热注入"]
    Inbox["POST /internal/inbox<br/>voice_call_summary & callScoped 异步任务"]
  end

  Cap -->|Binary Frame: 0x01 + PCM16| Auth
  Cam -->|Binary Frame: 0x02 + JPEG| Auth
  UI <-->|Text JSON: hello/vad/barge_in/transcript/meta| Auth
  Auth --> VoiceCoord
  VoiceCoord --> ASR --> FastLLM --> TTS
  TTS -->|Binary Frame: 0x11 + turn_id + PCM24| Play --> Ana
  VoiceCoord <-->|内部Token HTTP| Ctx
  VoiceCoord -->|幂等汇总 + 异步Tool + 未播任务回落飞书| Inbox
```

### 3.2 双适配抽象与协议契约（`packages/protocol`）
保留 `packages/protocol/src/providers.ts` 既有的 `RealtimeSessionProvider` 与 `RealtimeSessionHandle` 核心契约，并在不破坏现有签名的前提下新增 `packages/protocol/src/voice.ts`（由 `index.ts` 导出）：

1. **内部模块化子接口（供 `apps/gateway` 解耦厂商）**：
   - `AsrStreamSession` / `AsrStreamProvider`：`startUtterance(turnId)`、`pushPcm(chunk)`、`finishUtterance()`、`abort()`、`onPartial(cb)`、`onFinal(cb)`。
   - `TtsStreamSession` / `TtsStreamProvider`：`connect(turnId, voiceConfig)`、`pushTextDelta(text)`、`finishText()`、`abort()`、`onPcmChunk(cb)`。
2. **`/ws/voice` 帧协议（Binary + Text 混合，避免音频 Base64 膨胀 33%）**：
   - **Text JSON（控制信令 & 元数据，Zod 校验）**：
     - Client → Server：
       - `voice.hello`：`{ type, protocolVersion, clientSampleRateHz, vadProfile: 'headset' | 'speaker', mode: 'vad' | 'ptt', callId?: string, inviteReason?: string }`
       - `voice.utterance.start`：`{ type, turnId }`（VAD 触发或 PTT 按下时发送，通知服务端开启新 `paraformer` 句任务）
       - `voice.utterance.end`：`{ type, turnId }`（VAD 静音结束或 PTT 松开）
       - `voice.barge_in`：`{ type, interruptedTurnId, playedMs, playedCharHint? }`（打断信号，携带已播放毫秒数以便截断上文）
       - `voice.playback.progress`：`{ type, turnId, playedMs }`（播放期间每 ~250ms 或段尾上报，供精确统计已播出字数）
       - `voice.mode.update`：`{ type, vadProfile?, muted?, mode? }`
       - `voice.ping`：`{ type, clientTimeMs }`
       - `voice.bye`：`{ type, reason: 'user_hangup' }`
     - Server → Client：
       - `voice.ready`：`{ type, sessionId, activeTurnId, ttsSampleRateHz: 24000, budgetRemainingCny, vadProfile, contextStatus: 'loaded' | 'degraded' }`
       - `voice.asr.transcript`：`{ type, turnId, text, isFinal }`
       - `voice.assistant.text_delta`：`{ type, turnId, seq, textDelta, emotionHint? }`
       - `voice.assistant.turn_end`：`{ type, turnId, fullPlayedText, truncated: boolean }`
       - `voice.turn_aborted`：`{ type, turnId, reason: 'barge_in' | 'budget_limit' | 'upstream_error' }`
       - `voice.tool.queued`：`{ type, turnId, toolName, label }`（提示前台正在后台异步跑某个工具，同步触发工位屏幕感知）
       - `voice.error`：`{ type, code, message, recoverable }`
       - `voice.pong`：`{ type, clientTimeMs }`
   - **Binary Frame（紧凑自定义二进制包头，大端序 Big-Endian）**：
     - Client → Server 上行音频帧 `[0x01][turnId: uint32][pcm16LeBytes...]`（5 字节头 + 16kHz Int16 单声道 PCM，推荐每帧 20–40ms 即 640–1280B）。
     - Client → Server 上行视觉帧 `[0x02][turnId: uint32][timestampMs: uint64][jpegBytes...]`（长边 ≤768px，单帧硬上限 `<= 120KB`，推荐压缩至 ~50KB）。
     - Server → Client 下行音频帧 `[0x11][turnId: uint32][seq: uint32][pcm24LeBytes...]`（9 字节头 + 24kHz Int16 单声道 PCM）。
     - **Client/Gateway 强制校验**：接收任何 Binary Frame 时必须校验 `turnId === activeTurnId`；客户端收到过期 `turnId` 的音频帧直接丢弃不入环形缓冲。
3. **Brain 语音上下文、任务回流与通话汇总 Schema**：
   - `VoiceContextSnapshotSchema`（Brain → Gateway）：包含 `soulExcerpt`、当前 `emotionState`、最近 3 天日记/记忆摘要（控制总 token ≤ 1200）、活跃 `pendingApprovals` 简述、`toolDescriptors`（可派发给 Brain 的工具清单）。
   - `BrainDeltaEventSchema` 新增（或复用）通话作用域事件 `voice.task_completed`：`{ kind: 'voice.task_completed', voiceSessionId, taskId, fact: ToolFact, suggestedUtterance?, timestamp }`，用于 Gateway 待播队列回流与挂断回落飞书判断。
   - `VoiceCallTodoSchema`：`{ label: string, fireAtIso?: string }`。
   - `VoiceCallSummaryPayloadSchema`（写入已有 `InboxEventSourceSchema` 的 `'voice_call_summary'`）：`{ callSessionId, startedAt, endedAt, endReason: 'user_hangup' | 'ws_disconnect' | 'idle_timeout' | 'budget_exceeded', durationSec, validTurnCount, transcriptHighlights: string[], summaryText: string, todos: VoiceCallTodo[], visionObserved: boolean }`。

---

## 4. Detailed Subsystem Design（核心子系统设计）

### 4.1 阿里云百炼 `paraformer-realtime-v2` 按句生命周期管理
针对百炼流式 WS 在无音频输入超过 ~23s 会超时断链且空闲占用的特性，Gateway 的 `AliyunParaformerAsrAdapter` 采用**单句任务生命周期**：
1. 客户端平时在 `Capture AudioWorklet` 内部维护一个 **250ms（4000 采样 @ 16kHz = 8KB）循环预缓冲**；静音期**零网络发送**。
2. 当本地 VAD 检测到人声开始（或用户按下 PTT）：
   - Client 发送 `voice.utterance.start`，紧接着把预缓冲中的 250ms PCM 帧连同实时帧通过 `0x01` Binary Frame 发往 Gateway。
   - Gateway 复用/懒建到 `NEEKO_ASR_WS_URL`（如 `wss://{workspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`）的连接（经 `EnvHttpProxyAgent`）；收到 `voice.utterance.start` 时发送 `run-task`（`model: "paraformer-realtime-v2"`，`format: "pcm"`，`sample_rate: 16000`，`language_hints: ["zh", "en"]`）。
   - 若正在等待 `task-started` 确认期间收到音频帧，Gateway 在内存每句最多暂存 2s 音频并在 `task-started` 后立即冲刷。
3. 当本地 VAD 判定语句结束（默认尾静音 `~550ms`）或松开 PTT：
   - Client 发送 `voice.utterance.end` 并停止发送 `0x01` 帧。
   - Gateway 向百炼发送 `finish-task` 并等待 `task-finished` 拿到最终识别文本；单句结束即计入本次 ASR 有效秒数。
4. **空闲断开兜底**：若整通连麦超过 `18s` 未发起新句，Gateway 主动安全关闭上游 ASR WS，下次说话时透明重连（冷重连建链约 80–150ms，被前端 250ms 预缓冲无缝覆盖）。

### 4.2 流式 LLM 快速环、首句切句、异步工具回流与 ADR-005 解耦
1. **开麦上下文 `2.5s` 超时降级 + 晚到热注入**：
   - `/ws/voice` 握手时，Gateway 发起 `GET /internal/voice/context`，设置 **`2.5s` 请求超时**：
     - 若 `2.5s` 内返回（包括正常唤醒），直接作为本会话初始上下文并下发 `voice.ready (contextStatus: 'loaded')`。
     - 若遇 Brain 冷唤醒或 `BrainCooldownError` 超过 `2.5s`，Gateway 不阻塞建链，立刻使用本地兜底 `SOUL.md` 摘要 + 默认情绪下发 `voice.ready (contextStatus: 'degraded')` 实现秒接通；后台继续等待/重试一次该请求，一旦晚到返回即**静默热注入**当前会话提示词状态，供后续轮次使用。
   - 若 `voice.hello` 携带来自主动来电的 `inviteReason`，Gateway 在接通后立即自动触发一轮开场白合成（以 `inviteReason` 作为触发背景），让 Neeko 直接开口接话。
2. **口语化系统提示词约束**：
   - 注入**语音快速环专用提示词约束**：禁止 Markdown（`*`、`**`、`#`、代码块、列表符号）、禁止括号动作描写（避免 TTS 把“（笑）”念出来）、优先使用口语短句（单轮回复控制在 1–3 句、默认软上限 ~80–120 汉字），以压低 TTFA 并保护 ¥50/月 TTS 预算。
3. **首句标点切句送 TTS（压低 TTFA）**：
   - **首句激进切分**：达到最小字数（`>= 6` 汉字）且遇到 `[。！？!?；;\n]` 或长停顿逗号（`>= 12` 汉字后遇 `[，,]`）立刻把第一小句送入 `TtsStreamSession`；
   - **后续句标准切分**：遇到句末标点 `[。！？!?；;\n]` 或长度超出 `45` 字时在最近逗号切分下发；流结束冲刷剩余文本。
4. **视觉帧注入策略**：
   - Client 上传 `0x02` JPEG 帧（≤768px / ~50KB）后，Gateway 仅保留**最近 1 张且 8 秒内有效**的视觉帧缓存。
   - 当用户该句开口说话时，若缓存中有新鲜视觉帧，FastVoiceLLM 本轮自动切换至多模态配置（`NEEKO_VOICE_VISION_BASE_URL` / `NEEKO_VOICE_VISION_MODEL`，如 `gemini-2.5-flash`），将该 JPEG 作为 `image_url` 随用户语音文本一同送出；无视觉帧时继续走高性价比纯文本模型。
5. **ADR-005 异步工具派发与通话内待播队列回流**：
   - **只读与实时分离**：轻量只读查询（`query_workspace_or_status`）仅读取当前会话持有的 `/internal/voice/context` 快照；任何需要实时外部/仓库数据或执行动作的请求（如查 GitHub PR、查邮件、建提醒）统一通过 `dispatch_brain_task` 异步 `POST /internal/inbox`（携带 `voiceSessionId` 与 `callScoped: true`），同时下发 `voice.tool.queued` 点亮 3D 工位屏幕，前台不阻塞。
   - **会话级待播队列（不抢话）**：`GovernedBrain` 完成 `callScoped` 任务后，通过 `/internal/brain-events` 推送 `voice.task_completed` 给 Gateway，并**抑制本次重复的飞书 IM 推送**。Gateway 将其压入对应会话的**待播队列**——**严禁在主人正在说话或 Neeko 正在播音中途强行插播**，而是在当前轮次结束且处于空闲静音间隙时，由 FastVoiceLLM 将结构化结果演绎成口语短句并起一轮新 `turnId` 播报。
   - **挂断自动回落飞书**：若待播队列中仍有未及播报的结果时通话已挂断/断连，Gateway 立即调用 `POST /internal/inbox`（或触发标准 `im` 渠道回落补投），把结果推送到飞书，确保任务结果零丢失。
   - **安全铁律**：语音通道不直接执行需要 `DeferredApproval` 的写操作；若异步工具触发审批，依然生成审批卡推回 `/ws` 与飞书。

### 4.3 流式 TTS 双厂商适配（MiniMax 双传输 + Fish Audio 预留）
定义统一内部接口 `TtsStreamProvider`：
1. **`MiniMaxTtsStreamProvider`（默认主力）**：
   - **默认模型**：`speech-2.6-turbo`（配置项 `NEEKO_TTS_MODEL`，支持切换 `speech-02-turbo` / `speech-2.8-turbo` 等同系模型）。
   - **双传输模式（`NEEKO_TTS_TRANSPORT=wss | https`，默认 `wss` 可一键切 `https`）**：
     - `wss` 模式：连接 `wss://api.minimaxi.com/ws/v1/t2a_v2`（或 `t2a_v2_bidi`，走支持代理的 `undici` WebSocket）。
     - `https` 流式模式：请求 MiniMax `t2a_v2` HTTPS 接口（`stream: true`，经现有 [proxy-fetch.ts](../../apps/gateway/src/proxy-fetch.ts) 发送），按 SSE / chunked JSON 逐块解析音频。即使 InstaBox 代理不支持 `wss://` 密钥替换，也可无缝切 `https` 走 Tier 1 Org Secrets。
   - **音频配置**：请求 `format: "pcm"`、`sample_rate: 24000`、`channel: 1`、`voice_id: <NEEKO_TTS_VOICE_ID>`，逐块解出 PCM 推给客户端 `[0x11][turnId][seq]`。
2. **`FishAudioTtsStreamProvider`（可切换备选）**：
   - **默认模型**：`s2-pro` / `s2.1-pro`（配置项 `NEEKO_FISH_MODEL`，显式规避即将退役的 `s1`）。
   - **协议**：通过 `undici` WebSocket + `EnvHttpProxyAgent` 连接 `wss://api.fish.audio/v1/tts/live`（MessagePack 序列化），携带 `reference_id: <NEEKO_TTS_VOICE_ID>`、`format: "pcm"`、`sample_rate: 24000`、`chunk_length: 200`。
   - **切换开关**：通过 `NEEKO_TTS_PROVIDER=minimax | fish` 切换。

### 4.4 `turn_id` 栅栏、Barge-in 打断与“仅播文本”上下文写回
1. **单调递增 `turnId`**：
   - Gateway 维护会话级 `activeTurnId`（从 1 递增）。每当新句开始或发生 `voice.barge_in`，`activeTurnId` 立即前推，**所有旧轮次的 ASR 回调、LLM SSE chunk、TTS audio chunk 在发出前必须核对 `turnId === this.activeTurnId`**，不匹配立即丢弃且不计入后续上下文。
2. **打断执行顺序**：
   - Client 端：VAD 命中打断门限（或用户点「立即打断」/按下 PTT）→ 播放 `AudioWorklet` **立即清空环形缓冲** → 发送 `voice.barge_in { interruptedTurnId, playedMs }`。
   - Gateway 端：收到 `voice.barge_in` → 立即调用 `llmAbortController.abort()` 与 `ttsSession.abort()` → 向 Client 回发 `voice.turn_aborted` → 根据每小句累计 PCM 时长区间 `[startMs, endMs)` 与 `playedMs` 截断到已播出汉字/标点边界（末尾标记 `[被打断]`）写入语音会话短期历史。

### 4.5 Gateway `/ws/voice` 信任边界、单会话锁、代理探测与幂等汇总
1. **鉴权与同源防劫持**（遵循 `apps/gateway/AGENTS.md`）：
   - `upgrade` 仅接受 `/ws` 与 `/ws/voice`；`/ws/voice` 复用 `ownerAuth.isRequestAuthenticated(request)` 与 `originHeader && !ownerAuth.isOriginAllowed(request)` 拒绝跨站 WS 劫持。
2. **单会话互斥锁**：
   - 单主人同时只允许 **1 个活跃 `/ws/voice` 会话**。若新连接连入，先安全结算并关闭旧会话再授予锁，避免双麦/双 TTS 并行扣费。
3. **WS 代理支持、最小实测脚本与日志脱敏**：
   - Gateway 内所有上游 `wss://` 连接（阿里云百炼 ASR、MiniMax/Fish TTS）统一使用支持 `EnvHttpProxyAgent` 的客户端（`undici` `WebSocket`）。
   - 提供最小验证脚本 `scripts/verify-wss-proxy.ts`（`pnpm voice:probe-wss`），用于在真实 InstaBox 上发起一次带 `Authorization` 占位符的 `wss://` 握手探测，验证 InstaBox Org Secrets 443 代理是否支持对 `wss://` 握手头做密钥替换；若实测不支持，单机部署将密钥归入 `chmod 600` 的 `/data/neeko/runtime.env`（或 MiniMax 切 `NEEKO_TTS_TRANSPORT=https` 走 Org Secrets）。
   - **严格脱敏**：所有 HTTP/WS 连接失败、重连、超时日志只打印 `host`、状态码与错误码，**严禁打印任何 `Authorization`、`x-api-key` 或 URL 查询密钥**。
4. **心跳与幂等记忆汇总（3 条触发路径 + 2 条护栏）**：
   - Gateway 每 `15s` 发送 WS `ping`，连续 2 次无 `pong` 判定失联清理。
   - 正常挂断（`voice.bye`）、WS 异常断连（网络切换/心跳超时）、5 分钟静默超时均触发会话收尾：
     - **0 轮误触跳过**：若 `validTurnCount === 0`（接通后未产生任何有效语音往来即挂断），直接跳过 LLM 总结，不写入记忆或日记。
     - **按 `callSessionId` 幂等**：使用内存会话态 `summarized` 标记 + `InboxEvent.idempotencyKey = "voice_summary:${callSessionId}"` 双重防重。
     - **JSON 解析降级**：Gateway 调 FastVoiceLLM 生成紧凑结构化摘要 `{ summaryText, highlights, todos[] }`（~200 tokens）；若 LLM 返回非合法 JSON，则降级仅保留纯文本 `summaryText`、`todos: []`，照常投递 `voice_call_summary`。
   - `GovernedBrain.handleEvent` 新增 `'voice_call_summary'` 分支：将其作为 `trusted` 事件写入 `brainStore` 近期对话轮次（`conversation_turns`）与 `memoryStore.recordPastMessage`（保证挂断后紧接着在飞书发消息立刻接得上话，并进入夜间 Dreaming），温和更新情绪而不向飞书刷屏；**仅当 `todos[]` 非空时**才创建 `FollowUpTimer`（或单条待办提醒）。

### 4.6 iOS Safari WebAudio + `AudioWorklet` + 来电接听过渡与交互 UI
1. **音频上下文、主动来电无缝接通与降级**：
   - 点击「开始连麦」或 [CallInviteOverlay](../../apps/client/src/components/CallInviteOverlay.tsx) 的「接听」时，**在同步点击事件回调内**创建或 `resume()` 唯一 `AudioContext`（保持原生采样率如 48kHz，不指定 16kHz），并尝试 `navigator.wakeLock?.request('screen')`（`visibilitychange` 回前台时自动补申请）。
   - 当 `NEEKO_VOICE_ENABLED=true` 时，点击 `CallInviteOverlay`「接听」同步解锁 `AudioContext`，发送 `call.response('accepted')`（Brain 侧在客户端标注语音接管时抑制旧版 `"接通啦！..."` 静态文字回执），随即拉起 `/ws/voice` 并透传 `{ callId, inviteReason: invite.content }` 由 Neeko 语音开场。
   - **优雅降级**：若麦克风权限被拒（`permission_denied` / `insecure_context`）或 `/ws/voice` 建链超时失败，自动弹出明确 Toast 提示并退回原房间文字/气泡通道，不卡死在来电界面。
2. **双 `AudioWorklet` 处理器（静态文件 `public/worklets/` 规避 iOS PWA `blob:` CSP 限制）**：
   - **`voice-capture-processor.js`**：Worklet 线程内线性插值降采样（如 48kHz → 16kHz Int16）；维护 `250ms` 循环预缓冲；本地 VAD 检出人声或处于 PTT 态时先发预缓冲再按 `20ms`（640B）Transferable `ArrayBuffer` 送主线程发 `0x01`。
   - **`voice-playback-processor.js`**：维护 `~5s` `Float32Array` 环形缓冲；接收 `24kHz Int16` PCM 块并在输出时线性插值升采样至 `AudioContext.sampleRate`；**每次新 `turnId` 起播施加 `150ms`（100–200ms 可配）线性淡入包络**帮助 iOS 硬件 AEC 收敛；收到 `clear(newTurnId)` 瞬间归零清音；输出接 `AnalyserNode`（复用 [mic-lipsync.ts](../../apps/client/src/audio/mic-lipsync.ts) 抽出的零分配 `AudioLipSyncSampler`）驱动 VRM 60fps 口型。
3. **自适应 VAD 与模式切换 UI（`VoiceCallCapsule.tsx`）**：
   - 保留 90%+ 3D 阁楼视口，紧凑悬浮条提供：**接通/挂断**、**静音**、**「耳机模式 / 外放模式」快速切换**（耳机 ~180ms 灵敏门限 vs 外放播音期 ~320ms 高能量保守门限）、**「立即打断 / 按住说话 PTT」按钮**、**摄像头开关 & 「给她看一眼」快门**（长边 ≤768px、JPEG ~50KB、≤1fps 节流）。

---

## 5. Secrets & Configuration Matrix（环境变量与密钥分层）

严格遵守 `apps/gateway/AGENTS.md` 与 `scripts/deploy-instabox.ts` 分层边界：
- **Tier 1（InstaBox Org Secrets；若 `verify-wss-proxy` 实测不支持 `wss://` 密钥替换，则 `wss` 类 ASR/TTS 密钥在单机 `allinone` 下允许归入 Tier 3-single-box `chmod 600 /data/neeko/runtime.env`，而 MiniMax `https` 传输模式仍可完全留在 Tier 1）**：
  - `NEEKO_ASR_API_KEY`（阿里云百炼 API Key，授权 `*.aliyuncs.com`）
  - `NEEKO_TTS_API_KEY`（MiniMax 或 Fish Audio API Key，授权 `api.minimaxi.com` / `api.fish.audio`）
  - `NEEKO_VOICE_LLM_API_KEY` / `NEEKO_VOICE_VISION_API_KEY`（可选，未填时回退 `NEEKO_LLM_API_KEY`）
- **Tier 3（非密钥运行时配置，进 `/data/neeko/runtime.env` 及 `scripts/deploy-instabox.ts` `AllInOneRuntimeEnvConfig`）**：
  - `NEEKO_VOICE_ENABLED=true|false`
  - `NEEKO_ASR_PROVIDER=aliyun-paraformer`、`NEEKO_ASR_MODEL=paraformer-realtime-v2`、`NEEKO_ASR_WS_URL=...`
  - `NEEKO_TTS_PROVIDER=minimax|fish`、`NEEKO_TTS_TRANSPORT=wss|https`、`NEEKO_TTS_MODEL=speech-2.6-turbo`、`NEEKO_FISH_MODEL=s2-pro`、`NEEKO_TTS_VOICE_ID=...`、`NEEKO_TTS_WS_URL=...`
  - `NEEKO_VOICE_LLM_BASE_URL` / `NEEKO_VOICE_LLM_MODEL`、`NEEKO_VOICE_VISION_BASE_URL` / `NEEKO_VOICE_VISION_MODEL`
  - `NEEKO_VOICE_MONTHLY_BUDGET_CNY=50`、`NEEKO_VOICE_MAX_REPLY_CHARS=120`、`NEEKO_VOICE_IDLE_TIMEOUT_MS=300000`

---

## 6. Verification & Green Gates（验证与验收标准）

1. **Deterministic Unit Tests (`pnpm test`)**：
   - `packages/protocol`：`/ws/voice` Zod 控制帧与 Binary 编解码往返单测、`VoiceCallSummaryPayload` 校验。
   - `apps/gateway`：
     - `SentenceChunker` 首句激进切分、禁 Markdown 清洗单测；
     - `PipelineRealtimeSessionProvider` mock 上游单测：`turn_id` 乱序丢弃、`barge_in` 中止流并按 `playedMs` 截断记忆、待播队列空闲隙播报与挂断回落飞书、2.5s Brain 上下文超时降级 + 晚到热注入；
     - `MiniMaxTtsStreamProvider` (`wss` 与 `https` 双模式) & `AliyunParaformerAsrAdapter`（单句起停与 18s 空闲断开）mock 单测；
     - `VoiceBudgetTracker` 硬限额拦截单测；
     - 端口 `0` 回环集成测试：Cookie/Origin 鉴权、单会话互斥锁接管、`callSessionId` 幂等、0 轮误触跳过汇总、日志脱敏（不含 `Authorization`）。
   - `apps/brain`：`GET /internal/voice/context`、`voice_call_summary`（写入 `conversation_turns` + `recordPastMessage` + 非空 `todos[]` 建定时器 + JSON 降级纯文本）及 `callScoped` 任务回流单测。
   - `apps/client`：线性重采样数学精度、环形缓冲越界/150ms 淡入/清零、耳机/外放 VAD 状态机、`AudioLipSyncSampler` 零分配口型、权限被拒降级文字路径单测。
2. **Real-Device, Cloud Probe & Green Gates**：
   - `pnpm typecheck`、`pnpm test`、`pnpm --filter @neeko/client build` 全绿；
   - 云端跑通 `pnpm voice:probe-wss` 验证 InstaBox `wss://` 代理行为并锁定密钥放置；
   - 本地 `pnpm dev:live` + iOS Safari HTTPS 真机实测：同步解锁 `AudioContext`、耳机/外放打断、768px 拍照看画面、主动来电语音开场与挂断记忆接续。

---

## 7. Engineering Defaults & Left to the Builder（工程默认决定与实现细节）

以下项未再打扰主人二次确认，已按工程最佳实践直接收敛（标注 `[Our Call]` 供审阅核对）：
1. **`[Our Call]` Worklet 静态加载**：音频 Worklet 脚本置于 `apps/client/public/worklets/`（绕开部分 iOS PWA 对 `blob:` Worker 的 CSP 限制），由 Vite 打包进 `apps/client/dist/worklets/`。
2. **`[Our Call]` `playedMs` → 已播出文本截断算法**：按每小句对应的 24kHz PCM 采样数精确记录每句播放时间窗 `[startMs, endMs)`；打断时按 `playedMs` 落在当前句子窗口内的比例线性定位，向后吸附到最近中文标点或汉字边界并附 `[被打断]`。
3. **`[Our Call]` Brain 上下文晚到热注入边界**：`2.5s` 超时先以本地 `SOUL.md` 开聊，后台至多重试 1 次（超时 `8s`）；若当前仍处于本通连麦中，拉到后合并进下一轮系统提示词，不打断正在播放的开场白。
4. **`[Our Call]` 单会话锁接管策略**：同一主人从新标签页/设备连入 `/ws/voice` 时，采用“平滑接管”而非直接拒绝新连接——先安全触发旧会话断连汇总并关闭旧 WS，再将锁授予新连接。
5. **`[Our Call]` 用量持久化位置**：`VoiceBudgetTracker` 将当月/当日用量原子写入 `${NEEKO_DATA_DIR}/voice-usage.json`（工作区外 `chmod 600`，零密钥）。
