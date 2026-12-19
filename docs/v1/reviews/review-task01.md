# Reviewer 复核报告 — Workline A / V1 Task 01（中文口型校准，PR #104）

- 复核对象：`cs1lion/Neeko` 分支 `feat/v1-01-lipsync-calibration`，commit `88347440c535c68c898be86de9affe87a92bbb8a`，父提交 `3a6766ab6f0b69af318b74d60dbf750eeff3fe70`（origin/main）。
- PR：https://github.com/cs1lion/Neeko/pull/104 （**未合并，复核期间未做任何 add/commit/push/checkout/merge**）。
- 复核方式：独立复跑离线校准、合成自测、typecheck、audio 测试、A/B 对比；逐条核对原始输出、退出码、产物一致性与代码真实性。**未采信自述数据。**
- 复核环境：Windows PowerShell 7.6.4，仓库 `D:\Neeko-project`；临时产物全部落在 gitignored 的 `data/lipsync-calibration/` 下；未重新调用外网 TTS（语料已在本地）。

## 1. 复核范围与依据

依据：`docs/HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md` 第 3 节验收门禁：
1. 脚本自动校验 `calibratedAccuracy > defaultAccuracy`，否则退出码 `1`。
2. `bilabialMeanDipRatio`：仅当 `> 0.35` 且肉眼确认穿帮时才补闭唇补偿。
3. 完成后补做 VRM + Live2D 同音频 A/B 对比。

复核项：
- Git 改动范围、排除项是否入仓、工作区是否 clean；
- 离线校准可复现（质心、元数据、评估指标与入仓 profile 一致）；
- 合成 dry-run 数值可复现；
- typecheck 14/14、audio 测试 20/20 可复现；
- A/B 产物（json/md/svg）与 docs/eval-reports 入仓产物逐值一致；
- 代码真实性：是否真实调用生产函数、参数是否与线上一致、麦克风是否隔离、是否阻塞播放、是否含敏感信息、测试是否空转。

## 2. 复跑记录（命令 / 退出码 / 原始关键输出）

### 2.1 Git 范围与工作区状态

命令：
```
git status
git log --oneline -5
git show --stat 8834744
git diff 3a6766a..8834744 --stat
git diff 3a6766a..8834744 --name-status
git rev-parse 8834744^
```
退出码：`0 / 0 / 0 / 0 / 0 / 0`。

`git show --stat` / `git diff --stat`（10 文件，+3796 / -4）：

| 状态 | 文件 |
|---|---|
| A | `apps/client/public/profiles/neeko-voice-profile.json` |
| A | `apps/client/src/audio/__tests__/neeko-voice-profile.test.ts` |
| M | `apps/client/src/audio/mfcc-lipsync.ts` |
| A | `apps/client/src/audio/neeko-voice-profile.ts` |
| M | `apps/client/src/audio/voice-session-controller.ts` |
| A | `docs/eval-reports/lipsync-ab-20261218.json` |
| A | `docs/eval-reports/lipsync-ab-20261218.md` |
| A | `docs/eval-reports/lipsync-ab-timeline.svg` |
| A | `scripts/calibrate-lipsync-profile.ts` |
| A | `scripts/compare-lipsync-ab.ts` |

排除项核查：`scripts/colab/hy_motion_factory_v2.py`、`docs/HANDOFF_*`、`.trae/`、`data/**`、`*.wav` **均未出现在提交中**（name-status 过滤 `colab|HANDOFF|trae|data/|.wav` 无命中）。
工作区：仅存在 3 个允许的 untracked（`.trae/`、`docs/HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md`、`scripts/colab/hy_motion_factory_v2.py`）；`git diff --stat` 为空，**未改动任何 tracked 文件**。
语料：`data/lipsync-calibration/` 下 105 条 `.wav`（`git check-ignore data/lipsync-calibration` 命中），另有历史探针 `.ts` 与 `run.log`，均 gitignored。

### 2.2 复跑离线校准（产物写到 gitignored 目录，未覆盖 tracked 产物）

命令：
```
npx tsx scripts/calibrate-lipsync-profile.ts --calibrate --input-dir data/lipsync-calibration --out data/lipsync-calibration/review-profile.json
```
退出码：`0`。stdout 关键摘录：
```
[lipsync-calibrate] wrote profile to data/lipsync-calibration/review-profile.json
{
  "loadedWavFiles": 105,
  "defaultAccuracy": "20.0%",
  "calibratedAccuracy": "51.4%",
  "acceptancePassed": true,
  "perVowelDefault":  { "aa": 0, "ih": 0, "ou": 1, "ee": 0, "oh": 0 },
  "perVowelCalibrated": { "aa": 0.7143, "ih": 0.8571, "ou": 0.2857, "ee": 0.4286, "oh": 0.2857 },
  "bilabialMeanDipRatio": 0.028,
  "bilabialCompensationRecommended": false
}
```

与入仓 `apps/client/public/profiles/neeko-voice-profile.json` 逐字段对比（node 脚本）：
- 五个元音质心向量：**最大绝对差 0**（完全一致，`calibratedAt` 除外）；
- 元数据一致：`voiceProvider=fish`、`voiceId=d48d8cd2382e4ca19ab4f713c4cf96c4`、`sampleRateHz=24000`、`fftSize=512`、`numMelFilters=20`、`numMfcc=12`；
- 评估块一致：`heldOutUtterances=35`、`defaultAccuracy=0.2`、`calibratedAccuracy=0.5143`、`bilabialMeanDipRatio=0.0282`、`bilabialCompensationRecommended=false`。

结论：入仓 profile 可由本地 105 条 WAV 离线复现，无手工篡改。

### 2.3 复跑合成自测 `--dry-run-synthetic`

命令：
```
npx tsx scripts/calibrate-lipsync-profile.ts --dry-run-synthetic
```
退出码：`0`。stdout 关键摘录：
```
{
  "mode": "dry-run-synthetic",
  "calibrationUtterances": 70,
  "heldOutUtterances": 35,
  "defaultAccuracy": "65.7%",
  "calibratedAccuracy": "100.0%",
  "perVowelDefault":  { "aa": 1, "ih": 1, "ou": 0.1429, "ee": 1, "oh": 0.1429 },
  "perVowelCalibrated": { "aa": 1, "ih": 1, "ou": 1, "ee": 1, "oh": 1 },
  "bilabialMeanDipRatio": 0.078,
  "bilabialCompensationRecommended": false
}
```
与自述（65.7%→100.0%、bilabial 0.078、ou/oh 默认 14.3%）一致。

### 2.4 门禁：typecheck

命令：
```
node scripts/ci/run-typecheck.mjs
```
退出码：`0`。stdout 末尾：
```
[typecheck] 14/14 targets passed in 51738ms (concurrency=8)
```
14 个 target 全部 PASS（rendering-lab / showcase / client / memory / protocol / brain / live2d / gateway / mcp-host / rendering-core / telemetry / vrm-adapter / tsconfig.tests / tsconfig.scripts）。

### 2.5 门禁：audio 测试

命令：
```
node ./node_modules/vitest/vitest.mjs run --root apps/client src/audio/__tests__/neeko-voice-profile.test.ts src/audio/__tests__/mfcc-lipsync.test.ts src/audio/__tests__/voice-session-controller.test.ts
```
退出码：`0`。stdout 末尾：
```
 ✓ src/audio/__tests__/neeko-voice-profile.test.ts (4 tests) 25ms
 ✓ src/audio/__tests__/mfcc-lipsync.test.ts (5 tests) 38ms
 ✓ src/audio/__tests__/voice-session-controller.test.ts (11 tests) 319ms
 Test Files  3 passed (3)
      Tests  20 passed (20)
```
4 + 5 + 11 = **20/20 通过**。日志中的 `manifest load failed ... /audio/fillers/manifest.json` 为既有 jsdom 环境噪音（fetch 未 stub），对应用例仍通过，非本次引入。

### 2.6 复跑 A/B 对比

命令：
```
npx tsx scripts/compare-lipsync-ab.ts --out data/lipsync-calibration/review-ab.json --markdown data/lipsync-calibration/review-ab.md --svg data/lipsync-calibration/review-ab.svg
```
退出码：`0`。stdout 聚合：

| 指标 | Default | Calibrated |
|---|---:|---:|
| 频谱 Top-1 准确率 | 0.2000 | 0.5143 |
| VRM Top-1 准确率 | 0.2000 | 0.4857 |
| Live2D Top-1 准确率 | 0.2000 | 0.5429 |
| VRM 目标元音权重占比 | 0.2433 | 0.2821 |
| VRM 逐帧命中率 | 0.2205 | 0.3658 |
| VRM 帧间 L1 抖动 | 0.0635 | 0.0715 |
| Live2D 目标形状距离 | 0.3418 | 0.2696 |
| Live2D 逐帧命中率 | 0.2029 | 0.3434 |

与入仓 `docs/eval-reports/lipsync-ab-20261218.json` 对比：
- 聚合 18 个数值：**逐项差值 0**；
- 35 条逐条预测（spectralPred / vrmPred / live2dPred / vrmTargetShare / live2dTargetShapeDist）：**0 处不一致**；
- SVG：SHA256 与入仓 `lipsync-ab-timeline.svg` **完全相同**（`ABA67A16…324288`）；
- JSON：剔除 `generatedAt` 时间戳后与入仓文件**完全相等**（仅生成时间不同）。

自述 A/B（VRM 20.0%→48.6%、Live2D 20.0%→54.3%）复现一致。

### 2.7 补充探针（速率一致性，gitignored 临时脚本 `_sr-probe.ts` / 既有 `_split-acc.ts` / `_rate-probe.ts`）

`_split-acc.ts` 退出码 `0`：
```
calibration calibrated 78.6% default 21.4% n=70
test        calibrated 51.4% default 20.0% n=35
```

`_rate-probe.ts` 退出码 `0`：
```
A) cal24/eval24: 20.0 -> 51.4
B) cal48/eval48: 20.0 -> 54.3
C) cal24-profile used at 48k eval: 57.1%
```

`_sr-probe.ts` 退出码 `0`（三臂对照）：
```
A matched-24k analyzer + 24k frames:            Top-1 51.4% (18/35)
B analyzer-48k + 24k frames (bin freq mis-map): Top-1 20.0% (7/35)
C live-proxy upsample-48k frames + analyzer-48k:Top-1 57.1% (20/35)
```
说明：忠实的 48k 特征代理（臂 C）上，24k 训练质心得分 57.1%，未出现灾难性退化；臂 B 是“分析器 48k + 24k 帧”的双重错配（bin 频率映射错位），**并非线上路径**，仅作对照。

## 3. 门禁逐项判定

| 门禁（handoff §3） | 判定 | 依据 |
|---|---|---|
| `calibratedAccuracy > defaultAccuracy`，否则退出码 1 | ✅ 通过 | 复跑 51.4% > 20.0%，`acceptancePassed=true`，退出码 0；代码 `calibrate-lipsync-profile.ts:837/859-864` 未达标时置 `process.exitCode=1` |
| `bilabialMeanDipRatio > 0.35` 且肉眼确认穿帮才补闭唇补偿 | ✅ 通过（未补补偿，符合规则） | 实测 0.028（profile 0.0282），远低于 0.35 阈值；`bilabialCompensationRecommended=false`。代码阈值见 `calibrate-lipsync-profile.ts:554-557`。注意：代码内没有“肉眼确认穿帮”的人工确认环节，因未触发阈值故不影响本次结论 |
| 补 VRM + Live2D 同音频 A/B 对比 | ⚠️ 部分满足（口径受限，见 Major-1） | A/B 脚本真实调用生产 `LipSyncEngine`、`mapVisemeWeightsToLive2DLipSync`、`solveMouthPose`（`compare-lipsync-ab.ts:27-31,176-199`）；但为**离线频谱复算**，未做浏览器/VRM/Live2D 实机录屏；md 第 21 行已披露该口径 |

## 4. 代码与真实性审查

### 4.1 是否真实调用生产函数

- 校准脚本引入生产 `MfccLipSyncAnalyzer`、`parseNeekoVoiceProfile`（`calibrate-lipsync-profile.ts:27-35`）；A/B 脚本引入 `MfccLipSyncAnalyzer`、`LipSyncEngine`、`mapVisemeWeightsToLive2DLipSync`、`solveMouthPose`、`decodeWavPcm16`、`extractWebAudioAnalyserFrames`（`compare-lipsync-ab.ts:27-42`）。
- A/B 未用 mock 替身：VRM 路径走 `vrmEngine.step(...)`（`compare-lipsync-ab.ts:176-188`），Live2D 路径走真实反推 + `solveMouthPose`（191-199）。
- `mfcc-lipsync.ts` 新增 `applyCustomCentroids()`（249-256）与 `extractNormalizedMfcc()`（262-267），均为对既有零分配分析器的最小扩展。

### 4.2 线上采样参数一致性核对

| 参数 | 线上（控制器 / 采样器） | 离线复算（校准 / A/B） | 一致 |
|---|---|---|---|
| fftSize | `voice-session-controller.ts:942` = 512 | 校准 `:271/394`；A/B `:136` = 512 | ✅ |
| smoothingTimeConstant | `voice-session-controller.ts:943` = 0.65 | 校准 `:273`；A/B `:155` = 0.65 | ✅ |
| noiseFloor（门限） | `voice-session-controller.ts:397` = 0.012 | 校准 `:506`；A/B `:45` = 0.012 | ✅ |
| gainScale | `voice-session-controller.ts:398` = 5.5 | 校准 `:506`；A/B `:46` = 5.5 | ✅ |
| Analyser 窗 | WebAudio Blackman（W3C） | 离线复刻 Blackman 窗（`calibrate-lipsync-profile.ts:276-284`） | ✅ |

### 4.3 麦克风隔离 / 是否阻塞播放

- 播放采样器：`voice-session-controller.ts:396-402` 构造 `AudioLipSyncSampler`，仅在有 `voiceProfile` 时注入 `mfccOptions`；异步 profile 加载在 `408-413` 通过 `applyCustomCentroids` 热更新到**播放采样器**分析器。
- 麦克风分析器：`mic-lipsync.ts:18` 持有独立 `sampler = new AudioLipSyncSampler({ noiseFloor: 0.018, gainScale: 5.2 })`，构造时**未传入任何 mfccOptions / 质心**；`scene-bridge.ts:127` `new MicLipSyncAnalyzer()` 独立实例。profile 数据流不触及麦克风。
- 不阻塞播放：`loadNeekoVoiceProfile`（`neeko-voice-profile.ts:158-171`）全程 try/catch，404/抛错返回 `null` 回退默认质心；控制器用 `void promise.then(...)` 异步落盘，不等待、不阻塞 TTS 播放。
- 热更新不重分配 scratch buffer：`applyCustomCentroids` 仅 `rebuildCentroids()`（`mfcc-lipsync.ts:249-256`）。

### 4.4 敏感信息 / 入仓适当性

- 全提交扫描 `apiKey|api_key|secret|token|password|Bearer|NEEKO_TTS`：仅出现环境变量读取与 `Bearer ${apiKey}` 拼接，**无硬编码密钥**；密钥仍在 `.env` / 环境变量。
- 入仓 profile 内嵌账号相关 Fish **reference voice ID**：`d48d8cd2382e4ca19ab4f713c4cf96c4`（`neeko-voice-profile.json:4`）。它不是 API Key/凭证，但绑定 Fish 账号；是否可随公开仓库发布需确认（见 Minor-6）。
- 客户端新代码无 `@opentelemetry/*` 依赖、无 `any`（diff 扫描为空），符合 AGENTS.md 客户端约束。

### 4.5 测试是否空转

- `neeko-voice-profile.test.ts` 4 条用例均有真实断言：schema 校验/拒绝（45-91）、404/抛错回退 null（93-101）、偏移女声频谱校准后 5/5 与热换 5/5（103-167）、播放/麦克风隔离（169-191）。
- 既有 `mfcc-lipsync.test.ts`（5）、`voice-session-controller.test.ts`（11）随本次复跑通过。
- 隔离用例断言偏弱（见 Minor-1），但不存在“无断言空转”。

## 5. Found Issues

### Blocker
无。

### Major

**Major-1：profile 训练采样率（24k）与线上分析器默认采样率（48k）之间没有一致性校验，且“实机渲染路径”未被测量。**
- 位置：`apps/client/public/profiles/neeko-voice-profile.json:6`（`sampleRateHz=24000`）；`apps/client/src/audio/neeko-voice-profile.ts:140-151`（`toMfccLipSyncOptions` 丢弃 `sampleRateHz`）；`apps/client/src/audio/audio-lipsync.ts:38,55-60`（attach 时按 `context.sampleRate` 配置分析器，默认 48000）；`apps/client/src/audio/mfcc-lipsync.ts:275-278`（自定义质心直接拷贝进当前配置空间，不按运行时率重推）。
- 依据：
  1. `profile.sampleRateHz` 仅做正数校验（`neeko-voice-profile.ts:55`），**从未与线上 AudioContext 实际采样率比对**；跨率使用质心时没有回退/告警。
  2. 本次所有 A/B 数字均为离线对 24k WAV 的频谱复算；浏览器/VRM/Live2D 实机录屏、真实设备 AudioContext 速率与播放链路均未验证。handoff 门禁第 3 条“VRM + Live2D 同音频 A/B”在落地时被解释为离线复算，md 第 21 行有口径披露，但缺实机观感证据。
- 实测边界：忠实 48k 特征代理（臂 C）上 24k 质心 57.1%，未出现灾难性退化；臂 B 双重错配才掉到 20.0%。因此问题定级为 Major（需补证据/补防护），而非 Blocker（未证实线上损坏）。
- 建议修复（择一或组合，按“最小可用优先”）：
  - 补一次浏览器内同音频 VRM + Live2D 录屏 A/B，核对口型观感与离线 Top-1 是否同向；
  - 在 profile 加载处比对 `profile.sampleRateHz` 与 `context.sampleRate`，不一致时回退默认质心或在运行时率空间重推质心；
  - 后续校准直接以线上目标采样率（48k）提取特征，避免跨率质心。

### Minor

**Minor-1：隔离用例断言偏弱，未真正回读“播放已套质心 / 麦克风仍是默认质心”。**
- 位置：`apps/client/src/audio/__tests__/neeko-voice-profile.test.ts:169-191`。
- 依据：用例名称声称“applies Neeko voice profile strictly to TTS playback without affecting MicLipSyncAnalyzer”，但实际断言仅为 `fetchFn` 调用 1 次、mic `isActive()===false`、controller `idle`；未读取 playback 采样器分析器的自定义质心，也未对比 mic 分析器质心是否保持默认。代码层面隔离由 `mic-lipsync.ts:18` 独立构造保证，结构上成立，但测试覆盖不到该保证。
- 建议：断言 playback 分析器已应用 profile 质心、mic 分析器仍为默认 formant 质心（可通过暴露的 analyzer 读取相似度/质心摘要）。

**Minor-2：热换质心不 `reset()`，可能残留一段旧平滑权重尾迹。**
- 位置：`apps/client/src/audio/mfcc-lipsync.ts:249-256`（`applyCustomCentroids` 调 `rebuildCentroids` 但未 `reset()`）；`configure()` 内才在 `rebuildCentroids` 后 `reset()`（241-242）。
- 依据：profile 异步加载完成瞬间，`smoothedWeights`/`dominantViseme` 仍是上一帧状态，可能出现短暂混合口型尾迹。为“不打断播放”刻意为之，影响轻微。
- 建议：在注释中明确该尾迹权衡；或在质心切换后做一次轻量平滑衰减而非全量 reset。

**Minor-3：Live2D 口型形状常量在 A/B 脚本中复制了一份，存在漂移风险。**
- 位置：`scripts/compare-lipsync-ab.ts:75-81`（`LIVE2D_VOWEL_SHAPES`）对照 `packages/live2d/src/engine/mouth-solver.ts:28-33`（`VOWEL_SHAPES`）。
- 依据：当前 `widthX/roundness/openScale` 五元音数值逐项一致，但属于手工镜像；后续 mouth-solver 改形状时 A/B 脚本不会同步。
- 建议：从生产模块导出形状常量并复用，删除副本。

**Minor-4：合成 dry-run 的 100.0% 是自证分布，不能当作真实判别力指标。**
- 位置：`scripts/calibrate-lipsync-profile.ts:321-377`（合成女声元音 PCM）、`774-813`（dry-run）。
- 依据：合成元音由 `DEFAULT_VOWEL_FORMANTS` 生成，校准质心又从同一批合成帧提取，再在同一分布上评测，100% 是管线自测通过，不代表对真实 TTS 的识别率。handoff 已标注 self-test，建议在脚本注释/报告中进一步写明“非真实准确率”。

**Minor-5：保留集标注为整句目标元音，真实句子含多元音/辅音；逐元音命中率不均。**
- 位置：`scripts/calibrate-lipsync-profile.ts:70-111`（HELD_OUT_TEST_ITEMS）；复跑 per-vowel calibrated：aa 0.714 / ih 0.857 / ou 0.286 / ee 0.429 / oh 0.286。
- 依据：Top-1 是整句投票而非音素级识别，ou/oh 捕获偏弱；md 第 21 行已披露口径。准确率天花板天然偏粗，不宜对外表述为“逐帧音素识别率”。

**Minor-6：入仓 profile 携带账号绑定的 Fish reference voice ID，已在后续修订中移除。**
- 位置：`apps/client/public/profiles/neeko-voice-profile.json:4`（`voiceId=neeko-cn-v1`）。
- 依据：非密钥，但属账号相关标识；若 Fish 参考音色为私有/账号绑定，公开仓库暴露该 ID 需评估。该字段在运行时仅作元数据记录，不参与加载。

**Minor-7：校准集内准确率 78.6% 为样本内结果，不得当作保留集成绩引用。**
- 位置：探针 `data/lipsync-calibration/_split-acc.ts`（gitignored）；复跑 `calibration 78.6% / test 51.4%`。
- 依据：质心由校准集同批帧提取，78.6% 是 in-sample；入仓 profile 的评估块只报保留集 51.4%（正确），但任何后续文档引用 78.6% 时必须标注“样本内”。

## 6. 结论

**PASS WITH ISSUES**

- 自述数据全部独立复现且与入仓产物一致：保留集 20.0%→51.4%、bilabial 0.028、合成 65.7%→100.0%、typecheck 14/14、audio 20/20、A/B VRM 20.0%→48.6%、Live2D 20.0%→54.3%；JSON/SVG 产物逐值可复现（SVG 哈希一致，JSON 仅时间戳差异）。
- 代码 fail-closed、麦克风隔离、播放不阻塞、无硬编码密钥、客户端无 OTel/any；改动范围干净，排除项未入仓，工作区未被污染。
- 必须跟进：**Major-1**（采样率一致性防护 + 实机 VRM/Live2D 同音频渲染证据）；Minor 项可在后续任务择机处理，不构成本次合并阻断。
- 复核期间未合并 PR #104，未执行 add/commit/push/checkout/merge，未重新调用外网 TTS；临时文件均位于 gitignored `data/lipsync-calibration/`。

---

# 第二轮复核（r2）— HEAD `01386a6`

- 复核对象：commit `01386a6bc6b62b3b92c30559ee3b2a1bb99bc3d7`，父提交 `8834744`；PR #104 仍**未合并**。
- 触发：作者按 r1 报告修订并 push；本轮独立复跑全部门禁与产物，审查新代码正确性，不采信自述。
- 约束同 r1：不改 tracked 文件、不做 git 写操作/merge、不调外网 TTS；临时文件仅放 gitignored `data/lipsync-calibration/`。

## R2.1 Git 范围与工作区

命令：
```
git rev-parse HEAD
git log --oneline -4
git status --short
git show --stat 01386a6
git diff 8834744..01386a6 --name-status
```
退出码：全部 `0`。
- HEAD = `01386a6`，父 = `8834744`，与任务一致。
- R2 改动 12 文件（全部为本轮预期文件）：
  `neeko-voice-profile.json`、`neeko-voice-profile.test.ts`、`audio-lipsync.ts`、`mfcc-lipsync.ts`、`neeko-voice-profile.ts`、`voice-session-controller.ts`、`lipsync-ab-20261218.json/.md`、`lipsync-ab-timeline.svg`、`mouth-solver.ts`、`calibrate-lipsync-profile.ts`、`compare-lipsync-ab.ts`。
- 排除项复核：`colab/`、`HANDOFF_*`、`.trae/`、`data/`、`*.wav` **未入仓**；工作区仅 3 个允许 untracked（`.trae/`、HANDOFF 文档、colab 脚本）；`git diff --stat` 为空，**未改动 tracked 文件**。

## R2.2 复跑记录（命令 / 退出码 / 原始关键输出）

### R2.2.1 48k 离线校准

命令：
```
npx tsx scripts/calibrate-lipsync-profile.ts --calibrate --input-dir data/lipsync-calibration --out data/lipsync-calibration/review-profile-48k.json
```
退出码：`0`。stdout 关键摘录：
```
[lipsync-calibrate] wrote profile to data/lipsync-calibration/review-profile-48k.json
{
  "loadedWavFiles": 105,
  "analysisSampleRateHz": 48000,
  "defaultAccuracy": "20.0%",
  "calibratedAccuracy": "54.3%",
  "acceptancePassed": true,
  "perVowelDefault":    { "aa": 0, "ih": 0, "ou": 1, "ee": 0, "oh": 0 },
  "perVowelCalibrated": { "aa": 0.8571, "ih": 0.8571, "ou": 0.2857, "ee": 0.4286, "oh": 0.2857 },
  "bilabialMeanDipRatio": 0.019,
  "bilabialCompensationRecommended": false
}
```

与入仓 `apps/client/public/profiles/neeko-voice-profile.json` 对比（node 脚本）：
- 五元音质心向量：**最大绝对差 0**（完全一致，`calibratedAt` 除外）；
- 元数据一致：`sampleRateHz=48000`、`fftSize=512`、`numMelFilters=20`、`numMfcc=12`；
- 评估块一致：`heldOutUtterances=35`、`defaultAccuracy=0.2`、`calibratedAccuracy=0.5429`、`bilabialMeanDipRatio=0.0194`、`bilabialCompensationRecommended=false`。

入仓 profile 已确认为 48k 空间（r1 为 24k）；可由本地 105 条 WAV 离线复现。

### R2.2.2 合成自测 `--dry-run-synthetic`

命令：
```
npx tsx scripts/calibrate-lipsync-profile.ts --dry-run-synthetic
```
退出码：`0`。stdout 关键摘录：
```
{
  "mode": "dry-run-synthetic",
  "analysisSampleRateHz": 48000,
  "calibrationUtterances": 70,
  "heldOutUtterances": 35,
  "defaultAccuracy": "65.7%",
  "calibratedAccuracy": "100.0%",
  "perVowelDefault":  { "aa": 1, "ih": 1, "ou": 0.1429, "ee": 1, "oh": 0.1429 },
  "perVowelCalibrated": { "aa": 1, "ih": 1, "ou": 1, "ee": 1, "oh": 1 },
  "bilabialMeanDipRatio": 0.076,
  "bilabialCompensationRecommended": false
}
```
与 r2 摘要一致（65.7%→100.0%、bilabial 0.076；r1 为 0.078，差异来自 24k→48k 重采样）。

### R2.2.3 门禁：typecheck

命令：
```
node scripts/ci/run-typecheck.mjs
```
退出码：`0`。stdout 末尾：
```
[typecheck] 14/14 targets passed in 51567ms (concurrency=8)
```
14 个 target 全部 PASS。

### R2.2.4 门禁：audio 测试

命令：
```
node ./node_modules/vitest/vitest.mjs run --root apps/client src/audio/__tests__/neeko-voice-profile.test.ts src/audio/__tests__/mfcc-lipsync.test.ts src/audio/__tests__/voice-session-controller.test.ts
```
退出码：`0`。stdout 末尾：
```
 ✓ src/audio/__tests__/mfcc-lipsync.test.ts (5 tests) 33ms
 ✓ src/audio/__tests__/neeko-voice-profile.test.ts (5 tests) 84ms
 ✓ src/audio/__tests__/voice-session-controller.test.ts (11 tests) 303ms
 Test Files  3 passed (3)
      Tests  21 passed (21)
```
5 + 5 + 11 = **21/21 通过**。日志中 `manifest load failed ... /audio/fillers/manifest.json` 仍为既有 jsdom 噪音，用例通过，非本轮引入。

### R2.2.5 A/B 对比复跑

命令：
```
npx tsx scripts/compare-lipsync-ab.ts --out data/lipsync-calibration/review-ab-48k.json --markdown data/lipsync-calibration/review-ab-48k.md --svg data/lipsync-calibration/review-ab-48k.svg
```
退出码：`0`。stdout 聚合：

| 指标 | Default | Calibrated |
|---|---:|---:|
| 频谱 Top-1 准确率 | 0.2000 | 0.5429 |
| VRM Top-1 准确率 | 0.2000 | 0.4857 |
| Live2D Top-1 准确率 | 0.1714 | 0.5143 |
| VRM 目标元音权重占比 | 0.2394 | 0.2773 |
| VRM 逐帧命中率 | 0.2135 | 0.3618 |
| VRM 帧间 L1 抖动 | 0.0341 | 0.0383 |
| Live2D 目标形状距离 | 0.3535 | 0.2767 |
| Live2D 逐帧命中率 | 0.2075 | 0.3313 |

与入仓 `docs/eval-reports/lipsync-ab-20261218.json` 对比：
- 聚合 18 个数值：**逐项差值 0**；
- 35 条逐条预测（spectralPred / vrmPred / live2dPred / vrmTargetShare / live2dTargetShapeDist）：**0 处不一致**；
- SVG：SHA256 与入仓 `lipsync-ab-timeline.svg` **完全相同**（`9EA2088A…21BB41C`）；
- JSON：剔除 `generatedAt` 后与入仓文件**完全相等**（仅生成时间不同）。

r2 自述 A/B（VRM 20.0%→48.6%、Live2D 17.1%→51.4%、shape dist 0.354→0.277）复现一致。

### R2.2.6 重采样行为校验（临时探针 `_resample-check.ts`）

退出码：`0`。输出：
```
24k len 2400 -> 48k len 4800 ratio 2.000
same-rate identity: true
48k len 4800 -> 24k len 2400 non-finite 0
silence out len 200 all zero true
```
结论：上采样 2×、下采样 0.5×、同速率恒等、无非有限值、静音保持零；重采样路径真实生效，非空操作。

## R2.3 新代码正确性审查

### R2.3.1 采样率兼容判定（r1 Major-1 前半）

- 新增 `isVoiceProfileCompatibleWithSampleRate(profile, runtimeRate, tol=0.15)`（`neeko-voice-profile.ts:14-31`）：双侧有限/正数校验；相对差 `|runtime-profile|/profile ≤ tol`。
  - 48k↔48k 通过；48k↔44.1k（8.1%）通过；48k↔24k（50%）拒绝；NaN 拒绝。测试 `neeko-voice-profile.test.ts:171-176` 覆盖。
- `AudioLipSyncSampler` 新增 `voiceProfile` / `voiceProfileActive`（`audio-lipsync.ts:35-36`）：
  - `setVoiceProfile(profile)` 存储后调 `applyVoiceProfileToAnalyzer()`（92-94）；
  - 分析器未配置 → `active=false` 直接返回（97-100），profile 保留，待 `attach()` 后再判定；
  - 无 profile → 回退默认质心（102-106）；
  - 兼容 → `active=true` 套校准质心（108-111）；不兼容 → `active=false` 并回退默认（112-115）；
  - `attach()` 在 `configure()` 后每次重算兼容性（61-64）；重 attach 到不兼容率会掉落 active（测试 201-202）。
- `VoiceSessionController` 注入路径改为 `playbackSampler.setVoiceProfile(...)`（`voice-session-controller.ts:402`、`:412`）；`toMfccLipSyncOptions` 注入路径已从控制器移除。
- 未 attach 行为：构造期 set profile 时分析器未配置，不套质心、active=false；idle/未启动时回退默认，安全。
- 麦克风隔离未被破坏：`MicLipSyncAnalyzer` 仍独立构造自有 sampler（`mic-lipsync.ts:18`），不调用 `setVoiceProfile`；控制器只作用于 playback sampler。

### R2.3.2 热换 reset（r1 Minor-2）

- `applyCustomCentroids` 重建质心后调用 `reset()`（`mfcc-lipsync.ts:255-257`），清掉对上一质心空间平滑的权重/主导 viseme/能量，避免陈旧尾迹。✅ 已修复。

### R2.3.3 Live2D 形状常量复用（r1 Minor-3）

- `mouth-solver.ts:28` `VOWEL_SHAPES` 由 `const` 改 `export const`；A/B 脚本 `compare-lipsync-ab.ts:31` 直接导入复用，删除手工镜像副本（75-81 改为引用 `VOWEL_SHAPES.a/e/i/u/o`）。✅ 已修复，漂移风险消除。

### R2.3.4 脚本重采样是否真实生效

- 校准：24k TTS PCM 经 `resamplePcm(..., analysisRate=48000)` 后入特征提取（`calibrate-lipsync-profile.ts:875-879`）；profile `sampleRateHz` 取分析速率（604）。
- A/B：两条臂使用同一份重采样到 `profile.sampleRateHz` 的音频（`compare-lipsync-ab.ts:464-468`），默认/校准公平对照。
- `--analysis-rate` 有界校验（8k–192k，否则默认 48k）；合成自测同样重采样到分析速率（812-820）。
- 重采样器为 Hann-windowed sinc（radius 8，cutoff 0.95），静音/边界/非有限值校验通过；属离线校准精度，非运行时重采样。

### R2.3.5 其它漏洞扫描

- R2 diff 扫描 `@opentelemetry` / `: any` / `as any` / `apiKey` / `secret` / `Bearer`：**无命中**；客户端无 OTel/any，无硬编码密钥。
- `toMfccLipSyncOptions`（`neeko-voice-profile.ts:158`）现仅被测试引用，生产路径已不再使用；`AudioLipSyncSamplerOptions.mfccOptions` 构造选项（`audio-lipsync.ts:16,42`）在控制器/麦克风侧均未传入，处于休眠状态。
- `runCalibrationFromAudio` 仍以字面量 `24_000` 初始化 `sampleRateHz`（`calibrate-lipsync-profile.ts:440`），随后被首条音频条目（48k）覆盖；属 cosmetic 残留，不影响结果。

## R2.4 r1 Findings 状态核对

| r1 编号 | 结论 | r2 状态 | 依据 |
|---|---|---|---|
| Major-1 | 采样率一致性无防护 + 实机渲染证据缺失 | **部分修复**：防护已落地；实机观感验证仍缺（见 R2.5 Major-1'） | 兼容判定 + fail-closed 回退 + 重 attach 掉落均有测试；A/B 仍为离线频谱复算 |
| Minor-1 | 隔离用例断言偏弱 | **基本修复（残留轻微）** | 播放 sampler 已回读 `getVoiceProfile()`/`isVoiceProfileActive()`（test 220-231）；麦克风侧质心是否保持默认仍未做直接对比断言 |
| Minor-2 | 热换不 reset 留尾迹 | **已修复** | `mfcc-lipsync.ts:255-257` 重建后 `reset()` |
| Minor-3 | Live2D 形状常量镜像漂移 | **已修复** | `VOWEL_SHAPES` 导出并复用，副本删除 |
| Minor-4 | 合成 100% 为自证分布，非真实指标 | **未变（保留）** | 脚本未改；报告/注释应继续标注“非真实准确率” |
| Minor-5 | 整句标注粒度、ou/oh 偏弱 | **未变（保留）** | 48k 复跑 ou 0.286 / oh 0.286 仍偏弱；md 已披露口径 |
| Minor-6 | 账号绑定 Fish reference voiceId 入仓待确认 | **已闭环** | 公开 profile 已改用稳定别名 `neeko-cn-v1`，不再携带账号绑定标识 |
| Minor-7 | 样本内 78.6% 不得当保留集成绩 | **未变（保留）** | 探针仅 gitignored；入仓评估块只报保留集 54.3%，引用 78.6% 须标 in-sample |

## R2.5 R2 新发现

### Blocker
无。

### Major

**Major-1'：采样率代码防护已补齐，但“真实浏览器 / VRM / Live2D 实机渲染观感”仍未验证。**
- 位置：离线复算入口 `scripts/compare-lipsync-ab.ts`；运行时采样器 `apps/client/src/audio/audio-lipsync.ts:92-115`。
- 依据：r1 Major-1 的代码侧（兼容判定、fail-closed 回退、重 attach 掉落）已由 `isVoiceProfileCompatibleWithSampleRate` + 测试闭环；但本轮 A/B 数字仍是对 24k TTS WAV 重采样后的离线频谱复算，未在浏览器 AudioContext、VRM AvatarRuntime、Live2D 渲染链路实机录屏；真实设备采样率、播放音色、观感对口程度均无证据。
- 定级说明：代码风险已显著下降（不兼容即回退默认质心，不会套错空间）；残留项是“缺实机观感验收”，与项目“真实平台限制只在实机出现后暂停修复、不提前过度设计”的约束一致。建议在有可演示环境时补一次同音频 VRM + Live2D 录屏 A/B，核对离线 Top-1 与观感是否同向。

### Minor

**Minor-R2-A：`mfccOptions` 构造选项与 `toMfccLipSyncOptions` 在生产路径休眠，存在两条注入路径的残留。**
- 位置：`audio-lipsync.ts:16,42`（`mfccOptions`）；`neeko-voice-profile.ts:158`（`toMfccLipSyncOptions`，仅测试引用）。
- 依据：控制器与麦克风均不再经 `mfccOptions` 注入；保留旧选项与映射函数容易让后续改动误用第二条路径。建议要么统一到 `setVoiceProfile()` 并删除休眠选项/未用映射，要么显式标注其用途。低风险。

**Minor-R2-B：`runCalibrationFromAudio` 初始化字面量仍为 `24_000`。**
- 位置：`scripts/calibrate-lipsync-profile.ts:440`。
- 依据：虽被首条音频条目（48k）覆盖，但字面量与 48k 目标空间不一致，易误读；建议改为 `DEFAULT_ANALYSIS_SAMPLE_RATE_HZ` 或直接由条目推导。cosmetic。

**Minor-R2-C：重采样器为离线 sinc 近似，精度有限，不可在运行时复用。**
- 位置：`scripts/calibrate-lipsync-profile.ts:225-253`（`resamplePcm`）。
- 依据：radius 8 Hann-windowed sinc、cutoff 0.95，足以支撑离线 MFCC 特征；但不是生产级重采样（无抗混叠滤波细化/相位校正）。需在注释中明确“仅校准/A/B 离线使用”，避免被运行时链路引用。

## R2.6 第二轮结论

**PASS WITH ISSUES**

- r2 全部门禁独立复现：48k 校准 20.0%→54.3%、bilabial 0.019、合成 65.7%→100.0%（bilabial 0.076）、typecheck 14/14、audio 21/21、A/B VRM 20.0%→48.6% / Live2D 17.1%→51.4% / shape dist 0.354→0.277；JSON/SVG 产物逐值可复现（SVG 哈希一致，JSON 仅时间戳差异），入仓 profile 质心与离线复现完全一致。
- r1 Major-1 的代码防护、Minor-2（reset）、Minor-3（形状常量复用）已修复并由测试覆盖；麦克风隔离、播放不阻塞、fail-closed、无硬编码密钥、客户端无 OTel/any 均复核成立；改动范围干净，排除项未入仓，工作区未被污染。
- 残留跟进：**Major-1'**（补实机 VRM/Live2D 同音频渲染观感证据）；Minor-R2-A/B/C 与 r1 保留项（Minor-4/5/6/7）可后续择机处理，不构成本次合并阻断。
- 复核期间未合并 PR #104，未执行 add/commit/push/checkout/merge，未重新调用外网 TTS；临时文件（`review-profile-48k.json`、`review-ab-48k.json/.md/.svg`、`_resample-check.ts`、`_sr-probe.ts` 等）均位于 gitignored `data/lipsync-calibration/`。

---

# 第三轮复核（r3）— HEAD `04033b6`

- 复核对象：commit `04033b6a62347b22f19fa1852077c8541f7d3dee`，父提交 `01386a6`；PR #104 仍**未合并**。
- 触发：作者针对 r2 次要点再提交；本轮快速复核 HEAD/范围、复跑门禁、核对三项关闭情况。
- 约束同前：不改 tracked 文件、不做 git 写操作/merge、不调外网 TTS；临时文件仅放 gitignored `data/lipsync-calibration/`。

## R3.1 Git 范围与工作区

命令：
```
git rev-parse HEAD
git show --stat 04033b6
git diff 01386a6..04033b6 --name-status
git status --short
git diff --stat
```
退出码：全部 `0`。
- HEAD = `04033b6`，父 = `01386a6`，与任务一致。
- 改动 4 文件（与摘要一致）：
  - `apps/client/src/audio/__tests__/neeko-voice-profile.test.ts`（M）
  - `apps/client/src/audio/audio-lipsync.ts`（M）
  - `apps/client/src/audio/neeko-voice-profile.ts`（M）
  - `scripts/calibrate-lipsync-profile.ts`（M）
- 排除项未入仓；`git diff --stat` 为空，工作区仅 3 个允许 untracked（`.trae/`、HANDOFF 文档、colab 脚本），**未改动 tracked 文件**。

## R3.2 复跑记录（命令 / 退出码 / 原始关键输出）

### R3.2.1 离线校准

命令：
```
npx tsx scripts/calibrate-lipsync-profile.ts --calibrate --input-dir data/lipsync-calibration --out data/lipsync-calibration/review-profile-r3.json
```
退出码：`0`。stdout 关键摘录：
```
[lipsync-calibrate] wrote profile to data/lipsync-calibration/review-profile-r3.json
{
  "loadedWavFiles": 105,
  "analysisSampleRateHz": 48000,
  "defaultAccuracy": "20.0%",
  "calibratedAccuracy": "54.3%",
  "acceptancePassed": true,
  "perVowelCalibrated": { "aa": 0.8571, "ih": 0.8571, "ou": 0.2857, "ee": 0.4286, "oh": 0.2857 },
  "bilabialMeanDipRatio": 0.019,
  "bilabialCompensationRecommended": false
}
```
与入仓 `neeko-voice-profile.json` 对比：质心最大绝对差 **0**；评估块一致（0.2 / 0.5429 / 0.0194）；`sampleRateHz=48000`。

### R3.2.2 audio 测试

命令：
```
node ./node_modules/vitest/vitest.mjs run --root apps/client src/audio/__tests__/neeko-voice-profile.test.ts src/audio/__tests__/mfcc-lipsync.test.ts src/audio/__tests__/voice-session-controller.test.ts
```
退出码：`0`。stdout 末尾：
```
 ✓ src/audio/__tests__/mfcc-lipsync.test.ts (5 tests) 40ms
 ✓ src/audio/__tests__/neeko-voice-profile.test.ts (5 tests) 88ms
 ✓ src/audio/__tests__/voice-session-controller.test.ts (11 tests) 325ms
 Test Files  3 passed (3)
      Tests  21 passed (21)
```
**21/21 通过**（5 + 5 + 11）。`manifest load failed` 仍为既有 jsdom 噪音，用例通过。

### R3.2.3 typecheck（补充）

命令：
```
node scripts/ci/run-typecheck.mjs
```
退出码：`0`。stdout 末尾：`[typecheck] 14/14 targets passed in 48181ms (concurrency=8)`。移除导出/导入后类型链路无破损。

## R3.3 r2 次要点关闭核对

| r2 编号 | 摘要 | r3 状态 | 依据（文件:行） |
|---|---|---|---|
| Minor-R2-A | 删除休眠 `mfccOptions` 与 `toMfccLipSyncOptions`，统一注入路径 | **已关闭** | `audio-lipsync.ts` 移除 `mfccOptions` 字段与 `MfccLipSyncOptions` 导入，构造改为 `new MfccLipSyncAnalyzer()`（41）；`neeko-voice-profile.ts` 删除 `toMfccLipSyncOptions` 及类型导入；测试移除该导入，旧断言改为 `valid?.centroids.aa).toHaveLength(12)`。全仓 grep 无 `mfccOptions` / `toMfccLipSyncOptions` 残留；`MfccLipSyncOptions` 类型仅作为分析器自身构造选项保留（`mfcc-lipsync.ts:4,116`），无第二条注入路径 |
| Minor-R2-B | 校准默认采样率字面量改为 48k 常量 | **已关闭** | `calibrate-lipsync-profile.ts:442` `let sampleRateHz = DEFAULT_ANALYSIS_SAMPLE_RATE_HZ;`；常量 `= 48_000`（`:57`），与 `--analysis-rate` 默认值一致 |
| Minor-R2-C | resamplePcm 标注离线专用、不可进实时链路 | **已关闭** | `calibrate-lipsync-profile.ts:228-229` 注释：`Offline only — never reuse this in the real-time playback path (the browser AudioWorklet resamples to the AudioContext rate itself)` |

### R3.3.1 代码正确性补充检查

- 注入路径单一化后：`AudioLipSyncSampler` 构造无自定义选项，校准质心仅经 `setVoiceProfile()` → `applyVoiceProfileToAnalyzer()`（带采样率门槛）进入；麦克风分析器仍独立构造、不调用 `setVoiceProfile`，隔离未受影响。
- 其余 `new MfccLipSyncAnalyzer(...)` 调用均为分析器自身选项（`fftBinCount` / `sampleRateHz` / `customCentroids`），不依赖被删除的采样器级选项。
- R3 diff 扫描 `@opentelemetry` / `any` / 密钥：无新增命中。

## R3.4 残留项与定级

- **Major-1'（保留为后续验证项，非代码阻断）**：真实浏览器 / VRM / Live2D 实机渲染录屏 A/B 仍未做；本轮无新增实机证据。代码侧 fail-closed 与离线复算链路已闭环，残留项是环境依赖的观感验收，符合项目“真实平台限制只在实机出现后暂停修复、不提前过度设计”的约束。建议在有可演示环境时补同音频录屏，核对离线 Top-1 与观感同向。
- **保留 Minor（未变，后续择机）**：
  - Minor-4：合成 100% 为自证分布，非真实准确率；
  - Minor-5：整句标注粒度，ou/oh 偏弱（0.286）；
  - Minor-6：账号绑定 Fish reference voiceId 入仓待确认（已闭环，公开 profile 使用 `neeko-cn-v1`）；
  - Minor-7：样本内 78.6% 引用须标 in-sample。

## R3.5 第三轮结论

**PASS WITH ISSUES**

- r3 门禁独立复现：校准 20.0%→54.3%（bilabial 0.019，48k）、audio **21/21**、typecheck **14/14**；入仓 profile 质心与离线复现完全一致；改动范围干净，未污染工作区。
- r2 三项次要点（Minor-R2-A/B/C）**全部关闭**，注入路径已统一为 `setVoiceProfile()` + 采样率门槛；麦克风隔离、播放不阻塞、fail-closed 复核成立。
- 残留：**Major-1'** 实机渲染观感录屏（后续验证项，不阻断合并）；Minor-4/5/6/7 保留后续择机。
- 复核期间未合并 PR #104，未执行 add/commit/push/checkout/merge，未重新调用外网 TTS；临时文件（`review-profile-r3.json` 等）均位于 gitignored `data/lipsync-calibration/`。
