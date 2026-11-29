---
id: "009"
title: "009 - Actor-Pipeline 四步曲：VRM 适配拆分、轮次栅栏、嘴部冲突软上限与情绪音画时间轴"
date: "2026-11-29"
phase: "Phase 5C -> Owner-paced Evolution (Actor-Pipeline)"
status: "Done"
topics: ["actor-pipeline", "expression-mapper", "turn-interrupt-bus", "vrm-override-mouth", "timeline-alignment", "voice", "3d", "refactor"]
---

# 009 · Actor-Pipeline 四步曲：VRM 适配拆分、轮次栅栏、嘴部冲突软上限与情绪音画时间轴

## 1. 今日目标（Goal）

沿 **Actor-Pipeline（级联管线分工 + 情绪表情联动）** 任务线，以 `feat/actor-pipeline` 主题集成分支连续推进 4 个 Issue（#28 → #29 → #30 → #31），最终经总 PR #47 以 merge commit 合入 `main`（`62a65fa`），四个 Issue 全部自动关闭：

1. **#28 结构地基**：拆分 `expression-mapper`——VRM 键名别名表与嘴部权重合成下沉至 `scene/vrm/`，`engine/` 恢复纯语义零 Three 依赖（零行为变更）；
2. **#29 轮次主权**：抽出前端 `TurnInterruptBus` 单一真相源，`abortedUpToTurnId` 栅栏取代客户端猜测 `assistantTurnId += 1`，三处重复打断清理收敛为一个漏斗；
3. **#30 嘴部防冲突**：VRM 适配层读取 `overrideMouth` 元数据，说话时对嘴部冲突情绪通道做平滑软上限收敛，解决"笑裂嘴"与"笑着变哑巴"；
4. **#31 音画对齐**：LLM 行内情绪标签绑定 TTS 句子分片下发，`VoiceAudioStitcher` 成为唯一播放时钟，情绪在句子音频真正进扬声器的瞬间才生效，彻底消除"先变脸后出声"。

## 2. 核心决策（Key Decisions）

1. **集成分支推进法**：4 个子 PR 各自 **Squash and merge** 进 `feat/actor-pipeline`（每步 1 个干净 commit），最后总 PR **Create a merge commit** 进 `main`——审查可按 commit 逐个看 diff，线上回归可精准 `git revert` 单步。
2. **#29 轮次主权归网关**：网关 `VoiceSessionCoordinator` 是 `activeOutputTurnId` 唯一权威递增方；前端本地 barge-in **只封口（seal）不自增**，`currentTurnId` 仅由服务端确认事件推进。`isStale(turnId) = turnId < currentTurnId || turnId <= abortedUpToTurnId`。审计确认网关所有异步回发点（TTS 分块/逐句/text_delta/turn_end/tool.queued）均已带 `turnId !== state.activeOutputTurnId` 栅栏，brain 不直发带轮次指令，故本步零网关/brain 改动。
3. **#30 软上限而非乘法衰减**：说话时按 `smoothstep(0.06→0.35)` 对 `happy/relaxed/surprised/angry/sad` 施加上限（`overrideMouth:'none'`→0.55/0.62/0.50/0.65/0.65；`blend/block`→更紧的 0.45/0.50/0.45/0.55/0.55），低于上限的微弱微笑原样保留；`blink/blush/neutral` 等不绑嘴的通道零干扰；加载期把 `'block'` 情绪运行时降级为 `'blend'`（保留原始元数据）防口型锁死。
4. **#31 字节锚点双保险（对原方案的关键修正）**：放弃方案里的 `startSeq` 锚点，改用 `{ startByte, estStartMs }` 双锚——`startByte` 是 TTS 字节流严格下界（vendor 顺序合成），`estStartMs` 是保守语速（4.2 字/秒，故意低估）的文本份额估计；客户端在自己字节精确的扬声器时间轴上取 `max(byteMs, ttsBaseMs + est)`，**永不提前、误差有界偏晚**，对 fire-and-forget 的 Fish/MiniMax WSS 与串行合成的 MiniMax HTTPS 一律成立。9 字节二进制音频帧头零改动，协议纯增量向后兼容。
5. **播放时钟归 stitcher、cue 队列归 choreography**：`VoiceAudioStitcher` 记账所有进 worklet 的字节（filler/呼吸静音/TTS，TTS byte-0 锚点只在真实 TTS 首字节上锁存）；`ChoreographyEngine` 缓存 `(turnId → segmentId → cue)`，迟到的 cue 命中已开播分片立即生效不丢单；打断/重置经 #29 的 bus 订阅全量清缓存。`engine/` 不反向 import `audio/`（结构化接口），保持无头契约。
6. **资产侧阶段 2/3 契约**（与代码解耦、随 issue 评审沉淀）：自有与底模全部 `overrideMouth:'none'`（5 标准情绪模型侧收嘴幅，禁 blend/block——three-vrm 的 blend 是跨通道**求和**压口型，复合情绪会击穿逐通道上限）；`happy.overrideBlink:'blend'`（切勿 `block`——`BASE_WARM_HAPPY=0.065` 常驻基线会让平静态永不眨眼）；补齐 9 个精确同名 custom 通道。

## 3. 实现与验证（Implementation & Verification）

- **产物链**：PR #33（#28）→ #36（#29）→ #38（#30）→ #41（docs）→ #46（#31）→ #47（总 PR，merge commit `62a65fa`）；合入 main 前另过一轮 review 修复 `7b65234`（W1 TTS 不可用时 directive 不带 `segmentId` 防 cue 排队等死；W4 `segment_boundary` 经 `acceptIncomingTurn` 收编轮次；W5 CreatorDrawer 连招改复用 `turnBus.getCurrentTurnId()`，清除"客户端自造轮次"残留尾巴；W2/N3 修正空转测试并以变异验证钉死）。
- **关键文件**：[turn-interrupt-bus.ts](../apps/client/src/audio/turn-interrupt-bus.ts)（新建）、[scene/vrm/expression-mapper.ts](../apps/client/src/scene/vrm/expression-mapper.ts)、[voice-audio-stitcher.ts](../apps/client/src/audio/voice-audio-stitcher.ts)、[voice-session-controller.ts](../apps/client/src/audio/voice-session-controller.ts)、[choreography-engine.ts](../apps/client/src/engine/choreography-engine.ts)、[voice-coordinator.ts](../apps/gateway/src/voice/voice-coordinator.ts)、[protocol/voice.ts](../packages/protocol/src/voice.ts)、[App.tsx](../apps/client/src/App.tsx)。
- **量化**：epic 净 diff **18 个文件 / +1,858 −356 行**（`845fe70..62a65fa`）；新增 23 条用例（bus 5 + 嘴部软上限 12 + 时间轴集成 6）并含网关 wire 契约断言；全仓测试 **307 → 336** 条。
- **验证门禁**（合入 main 前最终树）：
  - `pnpm test`：**44 个测试文件 / 336 条用例**全部通过；
  - `pnpm typecheck`：protocol / memory / gateway / client / brain 全部零错误；
  - `pnpm --filter @neeko/client build`：`tsc --noEmit && vite build` 通过；
  - 边界闸门：`rg "from '../audio|three-vrm|from 'three'" apps/client/src/engine/ --glob '!**/__tests__/**'` **0 命中**（#28/#29/#31 三条契约全程保持）；
  - 每个子 PR squash 合入后逐一核对 commit 文件清单与预期改动完全一致。

## 4. 踩坑笔记（Pitfalls & Notes）

- **同工作副本并行会话的分支污染事故（本轮最大教训）**：#29 提交期间另一会话把 HEAD 切去它自己的分支，导致我的 commit 落错分支、PR #35 的 squash 把无关的 #32（remote-task）内容误带进集成分支。修复：`force-reset feat/actor-pipeline` 清污染 → 独立 worktree cherry-pick 干净重放 → 重开 PR #36。从此本任务线铁律：**跨多 commit 的成体系工作一律 `git worktree` 隔离；commit/push 前校验当前分支与父提交；合并后核对文件清单**——#30/#31 全程照做，零事故。
- **外部粘贴稿不可照抄**：方案文档经网页复制出现 `[invalid URL]` 损坏行与 Google 跳转假链接。凡落地前必须逐文件对照真源码（本轮抓出 #30 方案首条测试自相矛盾：设 `blush=0.7` 却不注册 blush 通道，回退分支必破坏其自身断言）。
- **逐帧读 `lipSyncAmplitude` 会让笑肌随音节 6Hz 抽动**：lipsync 振幅是每音节归零的拱形包络（110–195ms/段），直接套上限使 `happy` 在 0.55↔1.0 间脉动，`damp(λ=14)` 压不住 150ms 周期纹波。解决：上限输入加**快攻慢放包络跟随器**（attack 40ms / release 450ms，状态存零分配 buffer，`dt` 为可选尾参保持旧调用兼容）；按真音节模型仿真 3s，`happy` 摆幅 **0.450 → 0.042（−91%）**。
- **`startSeq` 锚点在默认供应商上构造性失效**：Fish WSS / MiniMax WSS 的 `pushTextDelta` 是 fire-and-forget（`sock.send` 即返回，`downSeq++` 在异步 `onPcmChunk` 里），入队时刻读到的 seq 落在上一句音频中段——边界偏早几百 ms，恰好重建了 #31 要修的 bug。改为字节下界 + 保守语速估计双锚点（见 §2.4）。
- **TTS byte-0 锚点 off-by-silence**：`ttsFirstChunkReceived` 在呼吸静音入队**前**已置真，按它锁基址会把 180ms 静音算进 lead-in，使全部边界系统性偏早；须只在真实 TTS 音频字节入队时锁存。
- **"通过但没断言"的空转测试**（review W2/N3）：filler lead-in 用例没 mock fetch、没 await `handleFiller`，filler 实际被 TTS 首包抢跑丢弃，`not.toHaveBeenCalledWith` 恒真。修复后以变异验证（强制锚点归零 → 测试必须变红）钉死正确性。
- **three-vrm blend 是跨通道求和**：`mouth = max(0, 1 − Σ overrideMouthAmount)`，逐通道封顶防不住复合情绪帧（pout 回退 sad+angry≈1.10 → 口型 0%）。自有全 `none` 资产休眠，已连同修法记入 [IDEAS_BACKLOG](../docs/IDEAS_BACKLOG.md)。
- **误判勘误**：曾断言新底模缺 4 个 `look*` preset 会"注视冻死"——实为误判。两模型 `lookAt.type='bone'` 且均有真眼骨（`J_Adj_L/R_FaceEye`），客户端走 `vrm.lookAt.yaw/pitch` 骨骼注视器；老模型的 `look*` 本就是空占位。教训：**判定资产能力前必须解析到 humanBones/lookAt 层级实锤**（当时脚本误读 `v.humanBones` 而非 `v.humanoid.humanBones`）。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：等她的表情终于跟嘴巴说的话对齐之后，由她本人吐槽这段"脸比嘴快 1200 毫秒"的黑历史，以及主人那台被她俩同时抢方向盘的工作副本。]*

## 6. 下期预告（Next Up）

- **真机联调收尾项**：iPhone 上验证连打 2–3 次断后下一轮语音不被吞、高 `happy` 长句嘴部清晰不脉动、两句情绪转折在第二句首音节才变脸（总 PR 已按 review 通过合并，此项为体验回归清单）。
- **TTS vendor 语速校准 + 触发偏差埋点**（backlog 新增）：`estStartMs` 目前用固定 4.2 字/秒，接入第二个 vendor 前按 vendor 实际语速/原生时间戳校准，并埋点记录 `segment_start` 与实际首音节偏差分布。
- **`overrideMouth` 复合情绪总量钳制**（backlog）：第三方 blend/block 资产接入时落地 Σ≤0.65 钳制，并把原生 `pout`/`smirk` 纳入软上限通道清单。
- **资产侧 Blender 阶段 2/3**：按 issue #30 评审定稿的契约表导出新 Gemini 猫娘 `neeko.vrm`（9 个精确同名 custom + `happy.overrideBlink:'blend'` + 情绪嘴幅收敛 + `neeko_capabilities.json` 同步）。
