# Neeko 非语言人声触发器（`FoleyDirector`）设计、门控规则与全双工声画联动方案

> **适用基线**：`main`（`ad120f2` — PR #60 全双工 Jev 音频 + Stage 2 Cel VRM + 5 通道动作合成器）  
> **适配资产**：`apps/client/public/audio/foley/manifest.json`（由 `scripts/bake-voice-fillers.mjs` 烘焙的 **6 组 17 类共 37 条** 24kHz / 16-bit LE / mono PCM，8ms 淡入淡出，`gainDb` 分级已预烘入波形）  
> **架构前提**：零破坏 `#29`（`TurnInterruptBus` 客户端不猜 `turnId`）、`#30`（VRM `overrideMouth` 软上限）、`#31`（`VoiceAudioStitcher` 双锚点字节时钟）以及 `apps/client/src/engine/` 无头边界（`engine/` 不反向依赖 `audio/`）。

---

## 一、相对初版草稿的关键修正（对齐 `ad120f2` 现网实现）

在 PR #60 合并上 `main` 后，仓库已合入初版 Foley 资产与 `FoleySoundBank` 雏形（原 `46fa393`），同时也暴露出初版 `FoleyDirector` 草稿的 5 处不兼容或隐患，本文档已全部修正：

1. **统一 `FoleyCategory` 枚举命名（对齐已烘焙清单）**：
   - 初版草稿使用了 `inhale_soft` / `uhhuh_soft` / `shy_hmm` 等类别名；实际 `apps/client/public/audio/foley/manifest.json` 与 `apps/client/src/audio/foley-bank.ts` 已经使用 **`breath_inhale` / `backchannel_uhhuh` / `emotion_shy`** 等 17 个 `FoleyCategory` 名称，clip ID 才是 `inhale_soft_01~03`、`uhhuh_soft_01~03`。下文全部采用代码中的真实枚举名，无需重烘素材。
2. **修正音频路径、缓存哈希与 PCM 解码**：
   - 不可使用 `/audio/fillers/${clipId}.pcm` 与 `new Int16Array(buf)`；必须通过 `/audio/foley/manifest.json` 加载带 `?v=<hash8>` 的 `audioUrl`（受 `public-assets-integrity.test.ts` 约束），并使用 `decodePcm24LeToFloat32`（`DataView` 小端按偶数长度读取）。
3. **修正 Track A 入队时机，遵守 `#29`（绝不猜测下一轮 `turnId`）**：
   - 客户端在 `thinking` 阶段尚未收到网关的权威新 `turnId`，因此 `thinking_hum`、`work_mutter`、`aha_found` 改走 **Track B One-Shot + 首包/filler 到达时 25ms 线性淡出**。
   - **唯一保留在 Track A（`VoiceAudioStitcher`）的是 `breath_inhale`**：当 `handleDownlinkTtsPcm` 收到已带权威 `turnId` 的首包、且本轮未播放带词垫话（且距上轮结束沉默 > 1.5s）时，由 Stitcher 从内部缓存前插 `inhale_soft` 再入队真实 TTS 字节，并同步计入 `turnQueuedBytesAtFirstTts`，不破坏 `#31` 锚点时钟。
4. **对齐全双工打断路径与 `FastReaction.foleyCategory`**：
   - `ad120f2` 将 `bargeInOnSpeechStart` 默认设为 `false`（`voice-session-controller.ts:293`），本地 VAD `speech_start` 不再直接调 `triggerBargeIn()`，打断改为网关下发 `voice.turn_aborted`。同时 `FastReactionSchema.foleyCategory`（`packages/protocol/src/fast-decision.ts:20`）和 `fast-decision-provider.ts` 已会生成 `'interrupted_oh'` / `'backchannel_empathy'`，但下行尚未透传给客户端。`interrupted_oh` 与共情接话需改接服务端权威事件。
5. **修复现网 4 个运行时问题**：
   - 给 Track B 增加 `GainNode` + **25–30ms 线性淡出**，解决 `t=0` Adaptive Filler Gate directive（`fillerDelayGateMs = 250`）或冷启动拉取期间触发的 Foley 与 Track A 叠音的问题。
   - 仅在 `fetchPcm` 成功且 `audioContext.state === 'running'` **真正起播后**才写入 `lastPlayedAtMs` 冷却时间戳，避免失败请求空耗冷却。
   - 播 Foley 时向 `AdaptiveVadEngine.step()` 注入 `foleyGuardUntilMs = now + durationMs + 120`，防止外放 `0 dB` 笑声/`aha_found` 自激触发 `voice.utterance.start`。
   - 补齐 `NeekoCanvas.tsx:112` 在非通话状态的音频决策（当前 `audioContext` 仅在 `startCall()` 解锁，`stopCall()` 即关闭）。

---

## 二、核心架构：双轨音频 + `FoleyDirector` 门控

```text
触发源（戳脸/摸头 / VAD 停顿 / Thinking 延迟 / voice.tool.queued / 服务端 FastReaction / voice.turn_aborted / off_duty 待机）
        │
        ▼
  FoleyDirector（apps/client/src/audio/foley-director.ts）
  ├─ 1. 阶段与话筒门控：phase ∈ {idle, listening, thinking, speaking} + !vad.isSpeaking() / !pttPressed（倾听类除外）
  ├─ 2. 全局防吵闹间隔（globalMinGapMs = 1_800，显式交互/工具可豁免）+ 分类冷却 + 概率克制
  ├─ 3. 防复读变体轮换（相邻两次不播同一条 _01 / _02 / _03）+ off_duty 夜间路由切换
  └─ 4. 派发与视觉联动（仅在真实起播后记冷却、刷新 VAD 保护窗）
        ├──▶ Track A（VoiceAudioStitcher 内联前插，共享 TurnInterruptBus 轮次栅栏）
        │     └─ breath_inhale（仅限无垫话轮次的 handleDownlinkTtsPcm 首包前，记入 turnQueuedBytesAtFirstTts）
        ├──▶ Track B（升级后的 FoleySoundBank / FoleyOneShotPlayer，基于 /audio/foley/manifest.json）
        │     ├─ AudioBufferSourceNode ──▶ GainNode ──▶ destination（<5ms 起播，独立于 Stitcher 字节时钟）
        │     ├─ TurnInterruptBus / handleDownlinkAudio 首包 / voice.assistant.filler 到达时 25~30ms 线性淡出
        │     └─ 起播时设置 foleyGuardUntilMs = now + durationMs + 120，使 VAD 切换保守阈值（0.068 / 320ms）
        └──▶ onFoleyCue(cue) ──▶ App.tsx ──▶ AvatarRuntime / FacialMicroLifeEngine / CatEarEngine（声画同步）
```

### 为什么不让 Foley 直接连 `playbackAnalyser` 做口型？
- `VoiceSessionController.isPlaybackLipSyncActive()`（`voice-session-controller.ts:517-519`）在 `speaking` / `assistantPlaying` 之外返回 `false`，且 `AudioLipSyncSampler` 做的是说话元音共振峰分类，不适用于 `-8 dB` 吸气、叹气与轻笑。
- 通过 `onFoleyCue` 向 `AvatarRuntime` 发送轻量结构化提示（由 `App.tsx` 桥接，保持 `engine/` 不导入 `audio/`），才能与 `facial-micro-life.ts` 精确同步微抬胸、微张嘴、点头、害羞脸红和抖耳。

---

## 三、6 组 17 类（37 条）触发、轨道与门控规则表

| 组别 | 类别 (`FoleyCategory`) | 资产条目（共 37 条） | 轨道 | 允许阶段 (`phase`) | 冷却 | 概率 | 触发时机与联动视觉 (`FoleyVisualCue`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `breath_inhale` | `inhale_soft_01~03` (`-8~-9 dB`) | **Track A** | `thinking`/`listening`→首包前 | 4s | 0.65 | 沉默超 1.5s 后、本轮无带词垫话的 `handleDownlinkTtsPcm` 首包前插；`inhale_anticipation`（微抬胸+微张嘴） |
| 1 | `breath_exhale` | `exhale_soft_01~02` (`-6 dB`) | Track B | `listening` | 15s | 0.35 | 播完 >= 4.5–6s 长回复并完全 drain 后；`exhale_relax` |
| 1 | `sigh_warm` | `sigh_warm_01~02` (`-5 dB`) | Track B | `idle` / `listening` | 35s | 0.30 | 安慰对话或静默 >12s 的放松间隙；`sigh_relaxed` *(当前未接入)* |
| 1 | `sigh_pout` | `sigh_pout_01~02` (`-3 dB`) | Track B | `idle` / `listening` | 30s | 0.45 | 被冷落或 `pout` 情绪持续过渡时；`sigh_pout` *(当前未接入)* |
| 2 | `backchannel_uhhuh` | `uhhuh_soft_01~03` (`-8~-9 dB`) | Track B | `listening` | 10s | 0.55 | 用户连说 >3.2s 后的 380–700ms 短停顿（`off_duty` 下自动切 `off_duty_whisper`）；`nod_soft` |
| 2 | `backchannel_curious` | `oh_curious_01~02` (`-4 dB`) | Track B | `listening` | 14s | 0.40 | 用户尾音上扬/疑问停顿，或服务端下发好奇反应；`head_tilt_curious` *(当前未接入)* |
| 2 | `backchannel_empathy` | `aww_empathy_01~02` (`-5 dB`) | Track B | `listening` | 20s | 0.40 | 服务端 Jev `FastReaction` 判定低落/共情停顿时；`empathy_soft` *(当前未接入)* |
| 3 | `thinking_hum` | `think_hum_01~03` (`-4 dB`) | Track B（25ms 淡出让位） | `thinking` | 8s | 0.60 | 用户说完后 >= 450–900ms 仍未收到 TTS/filler 时；`gaze_think` |
| 3 | `work_mutter` | `work_mutter_01~02` (`-2 dB`) | Track B（25ms 淡出让位） | `thinking` / `listening` | 12s | 0.85 | 收到 `voice.tool.queued` 时（豁免全局间隔）；`mcp_working` |
| 3 | `aha_found` | `aha_found_01~02` (`0 dB`) | Track B（仅前摇未开说时） | `listening` / `thinking` | 8s | 0.90 | MCP 异步结果带着 `vfx_bulb` 回到客户端、TTS 尚未出声前（豁免全局间隔）；`vfx_bulb_look_camera` |
| 4 | `emotion_giggle` | `giggle_soft_01~03` (`0 dB`) | Track B | `idle` / `listening` | 12s | 0.50 | 轻戳身体交互或开心微笑响应；`happy_squint` |
| 4 | `emotion_gasp` | `gasp_light_01~02` (`-2 dB`) | Track B | `idle` / `listening` | 15s | 0.65 | `surprised` 指令且本轮尚未进入 `fillerDelayGate` 冲突窗；`surprised_pop` |
| 4 | `emotion_shy` | `shy_hmm_01~02` (`-4 dB`) | Track B | `idle` / `listening` / `thinking` | 3s | 0.90 | 戳头/戳脸交互（豁免全局间隔）或 `blush` 微反应；`blush_shy` |
| 4 | `emotion_pout` | `pout_hmph_01~02` (`-1 dB`) | Track B | `idle` / `listening` / `thinking` | 6s | 0.80 | 连续戳脸或 `pout` 显式反应（豁免全局间隔）；`pout_turn` |
| 5 | `interrupted_oh` | `interrupted_oh_01~02` (`-5 dB`) | Track B | `listening` | 18s | 0.25 | 收到 `voice.turn_aborted` / Jev `interrupted_oh`（原播音 >= 1.2s 且随后停顿 >240ms 未继续开说）；`interrupted_blink` |
| 6 | `off_duty_yawn` | `yawn_soft_01` (`-5 dB`) | Track B | `idle` / `listening`（仅 `off_duty`） | 120s | 0.50 | `off_duty` 居家态待机 >= 45s 无对话且非说话中；`sleepy_yawn` |
| 6 | `off_duty_whisper` | `whisper_hum_01~02` (`-7 dB`) | Track B | `listening`（仅 `off_duty`） | 10s | 0.65 | 替代白天的 `backchannel_uhhuh`，或 `off_duty` 夜间轻声陪伴回应；`nod_soft` |

> **关键克制参数**：
> - `globalMinGapMs = 1_800`（除显式交互 `emotion_shy`、`emotion_pout`、`work_mutter`、`aha_found` 外，两条 Foley 之间至少间隔 1.8 秒）。
> - **避让 `t=0` Filler Gate**：网关发 `t=0` directive 时客户端不可立即触发 `1000ms` 级别的 `emotion_gasp`/`emotion_shy`；或借助 `GainNode.fadeOut(25)` 在 250ms 后真声音到达时顺滑压低让位。

---

## 四、实施参考骨架（下一步可拆 2 个小 PR 落地）

### 1. 升级 `apps/client/src/audio/foley-bank.ts` 播放与淡出能力（Track B）

在保留现有 `/audio/foley/manifest.json` 加载、`outfitFilter` 过滤与 `decodePcm24LeToFloat32` 解码的基础上，增加 `GainNode` 追踪与起播后置冷却：

```ts
// 关键增强点（替换直接 destination 连接与前置冷却）：
// 1. activeSource + activeGain 追踪当前播放的 one-shot；
// 2. fadeOut(fadeMs = 30)：linearRampToValueAtTime(0.0001, now + fadeSec) + src.stop(...)；
// 3. pickCandidate() 只选条目（不写 lastPlayedAtMs），待 fetchPcm() 返回且 audioContext.state === 'running'
//    并调用 source.start() 时，才正式记录 lastPlayedAtMs 与 rotationCursor，同时通知 onFoleyPlayed(entry)。
```

### 2. 新增门控调度器 `apps/client/src/audio/foley-director.ts`

```ts
export type FoleyCategory =
  | 'breath_inhale'
  | 'breath_exhale'
  | 'sigh_warm'
  | 'sigh_pout'
  | 'backchannel_uhhuh'
  | 'backchannel_curious'
  | 'backchannel_empathy'
  | 'thinking_hum'
  | 'work_mutter'
  | 'aha_found'
  | 'emotion_giggle'
  | 'emotion_gasp'
  | 'emotion_shy'
  | 'emotion_pout'
  | 'interrupted_oh'
  | 'off_duty_yawn'
  | 'off_duty_whisper';

export type FoleySessionPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

export type FoleyVisualCueType =
  | 'inhale_anticipation'
  | 'exhale_relax'
  | 'sigh_relaxed'
  | 'sigh_pout'
  | 'nod_soft'
  | 'head_tilt_curious'
  | 'empathy_soft'
  | 'gaze_think'
  | 'mcp_working'
  | 'vfx_bulb_look_camera'
  | 'happy_squint'
  | 'surprised_pop'
  | 'blush_shy'
  | 'pout_turn'
  | 'interrupted_blink'
  | 'sleepy_yawn';

export interface FoleyVisualCue {
  readonly category: FoleyCategory;
  readonly clipId: string;
  readonly mood: string;
  readonly visual: FoleyVisualCueType;
  readonly durationMs: number;
}
```

`FoleyDirector` 核心门控逻辑：
1. 若 `rawCategory === 'backchannel_uhhuh' && ctx.offDuty`，自动改派 `'off_duty_whisper'`。
2. 校验 `offDutyOnly`、`allowedPhases.includes(ctx.phase)`；对非 `listening` 类倾听响应（如 `work_mutter` / `emotion_*` / `aha_found`），在 `ctx.userSpeaking || ctx.pttPressed` 时一并拦截，不抢主人话头。
3. 校验 `globalMinGapMs`（`bypassGlobalGap` 或 `explicitInteraction` 可豁免）、单类 `cooldownMs`（优先读取规则表，支持覆盖）及 `random() <= probability`。
4. **仅在播放端真正返回起播成功时才提交冷却时间**，同步触发 `onFoleyCue(cue)` 并通知外层刷新 `foleyGuardUntilMs = nowMs() + entry.durationMs + 120`。

---

## 五、分步落地清单与待拍板决策

### 开工前先拍板两个小问题
1. **`FastReaction.foleyCategory` 下行传输形式**：
   - `packages/protocol/src/fast-decision.ts` 已产出 `foleyCategory`，建议在 `packages/protocol/src/voice.ts` 给 `VoiceDirectivePayloadSchema` 与 `voice.turn_aborted` 增加可选 `foleyCategory` 字段（或新增轻消息 `voice.assistant.foley`），把网关 Jev 决策透传给客户端。
2. **非通话期间戳脸交互（`NeekoCanvas.tsx:112`）是否放开声音**：
   - 当前仅通话期存在活跃 `AudioContext`。若希望平时在 3D 客厅戳脸也会羞哼/轻笑，需要在点击交互时惰性解锁轻量 `AudioContext` 并空闲预取 `/audio/foley/manifest.json`；否则就明确约定 Foley 仅在语音连麦态生效。

### 推荐分两步推进（每次保持绿灯门禁 `pnpm typecheck && pnpm test`）
- **Step A（音频防打架与全双工对齐）**：
  1. 在 `foley-bank.ts` 补齐 `GainNode` + `fadeOut(25~30ms)`，把冷却记录后移至真正起播时刻。
  2. 落地 `FoleyDirector`（`globalMinGapMs`、概率克制、`off_duty` 路由、VAD/PTT 互斥）并在 `voice-session-controller.ts` 接入 `turnBus.subscribe`、`handleDownlinkAudio` 首包抢占、`voice.turn_aborted` 与 `foleyGuardUntilMs`。
  3. 打通网关 `FastReaction.foleyCategory` 到客户端，激活 `sigh_warm`、`sigh_pout`、`backchannel_curious`、`backchannel_empathy`。
- **Step B（零缝吸气与声画同帧联动）**：
  1. 在 `VoiceAudioStitcher.handleDownlinkTtsPcm`（仅无 filler 且沉默 >1.5s 的首包路径）可选前插缓存的 `breath_inhale` 并计入 `turnQueuedBytesAtFirstTts`。
  2. 通过 `onFoleyCue` 经 `App.tsx` 接入 `AvatarRuntime` / `FacialMicroLifeEngine` / `CatEarEngine`，让微抬胸、轻点头、害羞脸红、惊叹与呼吸声锁在同一帧。
