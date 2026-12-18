# Neeko V1 Task 01 — 同一真实 TTS 音频 VRM + Live2D 口型 A/B 对比

- 生成时间：2026-12-18T14:25:18.327Z
- 音频：Fish 真实 TTS 24 kHz WAV，保留测试集 35 条（`data/lipsync-calibration`，已 gitignore）
- 配置文件：`apps/client/public/profiles/neeko-voice-profile.json`（voiceProvider=`fish`，sampleRateHz=24000）
- 管线：与线上 `VoiceSessionController` 播放口型完全一致的离线复算（`AnalyserNode` fftSize=512 / Blackman 窗 / smoothing=0.65 / hop=256；采样门限 noiseFloor=0.012、gainScale=5.5；VRM 走 `LipSyncEngine`，Live2D 走 `mapVisemeWeightsToLive2DLipSync` + `solveMouthPose`）。

## 1. 汇总对比（默认质心 → 校准质心）

| 指标 | Default（默认质心） | Calibrated（校准质心） | 变化 |
|---|---:|---:|---:|
| 频谱主元音 Top-1 准确率（整句投票） | 20.0% | 51.4% | 31.4 pp |
| VRM Top-1 准确率（`LipSyncEngine` viseme 混合投票） | 20.0% | 48.6% | 28.6 pp |
| VRM 逐帧命中率（主导 viseme == 标注） | 22.1% | 36.6% | 14.5 pp |
| VRM 目标元音权重占比（均值） | 24.3% | 28.2% | 3.9 pp |
| VRM 帧间 L1 抖动（越小越稳） | 0.064 | 0.072 | 0.008 |
| Live2D MouthPose Top-1 准确率（喉形反推） | 20.0% | 54.3% | 34.3 pp |
| Live2D 逐帧命中率（MouthPose == 目标口型） | 20.3% | 34.3% | 14.1 pp |
| Live2D 与目标口型形状距离（越小越准） | 0.3418 | 0.2696 | -0.0722 |

> 说明：保留测试集标注为“整句目标元音”，真实汉语句子包含多元音/辅音，该准确率是离线回归口径，不等于逐帧音素识别率；重点看同一音频下 Default vs Calibrated 的相对变化。

## 2. 逐条结果

| Utterance | 文本 | 标注 | Default 频谱/VRM/Live2D | Calibrated 频谱/VRM/Live2D | VRM 目标权重占比 D→C | Live2D 形状距离 D→C |
|---|---|---|---|---|---|---|
| test_aa_01 | 哈哈太棒啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 21.9% → 41.0% | 0.328 → 0.104 |
| test_aa_02 | 大家早上好呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.5% → 30.1% | 0.371 → 0.113 |
| test_aa_03 | 那把茶拿来吧 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.6% → 34.7% | 0.309 → 0.075 |
| test_aa_04 | 慢慢来别着急呀 | aa | ou✗ / ou✗ / o✗ | ee✗ / ee✗ / a✓ | 9.3% → 19.3% | 0.311 → 0.081 |
| test_aa_05 | 晚安啦好梦呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 17.6% → 30.2% | 0.362 → 0.113 |
| test_aa_06 | 妈妈马上回来啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.2% → 29.0% | 0.309 → 0.106 |
| test_aa_07 | 拜拜明天见呀 | aa | ou✗ / ou✗ / o✗ | ee✗ / ih✗ / a✓ | 9.4% → 16.9% | 0.288 → 0.055 |
| test_ih_01 | 你今天真厉害 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 19.4% → 38.7% | 0.567 → 0.135 |
| test_ih_02 | 一起听雨滴声 | ih | ou✗ / ou✗ / e✗ | ih✓ / ih✓ / i✓ | 32.2% → 64.3% | 0.489 → 0.079 |
| test_ih_03 | 秘密只告诉你 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 17.0% → 44.0% | 0.677 → 0.164 |
| test_ih_04 | 别急我一直在这里 | ih | ou✗ / ou✗ / e✗ | ih✓ / ih✓ / i✓ | 30.7% → 53.8% | 0.458 → 0.124 |
| test_ih_05 | 眯一会儿休息吧 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / e✗ | 22.5% → 40.4% | 0.550 → 0.197 |
| test_ih_06 | 几点起来喝茶 | ih | ou✗ / ou✗ / o✗ | aa✗ / aa✗ / a✗ | 11.5% → 16.1% | 0.602 → 0.263 |
| test_ih_07 | 嘻嘻被你发现啦 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / a✗ | 19.6% → 37.4% | 0.519 → 0.171 |
| test_ou_01 | 不要熬夜太久哦 | ou | ou✓ / ou✓ / o✗ | ee✗ / ee✗ / o✗ | 39.7% → 22.0% | 0.141 → 0.475 |
| test_ou_02 | 呼呼的风好舒服 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 49.7% → 30.9% | 0.156 → 0.367 |
| test_ou_03 | 呜呜我才没有哭 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 42.7% → 27.5% | 0.128 → 0.353 |
| test_ou_04 | 注意保暖别着凉 | ou | ou✓ / ou✓ / o✗ | ee✗ / ee✗ / e✗ | 41.2% → 21.2% | 0.223 → 0.596 |
| test_ou_05 | 屋子里好暖和呀 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 39.4% → 21.6% | 0.203 → 0.465 |
| test_ou_06 | 出去散散步吧 | ou | ou✓ / ou✓ / o✗ | ih✗ / ih✗ / a✗ | 42.2% → 19.1% | 0.226 → 0.654 |
| test_ou_07 | 书桌上放着奶茶 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 37.1% → 20.3% | 0.181 → 0.436 |
| test_ee_01 | 诶真的可以吗 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 14.6% → 28.9% | 0.487 → 0.200 |
| test_ee_02 | 这个主意很不错 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / o✗ | 12.9% → 26.6% | 0.597 → 0.263 |
| test_ee_03 | 谢谢你陪着我 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 11.3% → 22.5% | 0.520 → 0.132 |
| test_ee_04 | 别客气尽管说 | ee | ou✗ / ou✗ / o✗ | ih✗ / ih✗ / e✓ | 12.0% → 24.5% | 0.527 → 0.196 |
| test_ee_05 | 有点累先歇歇 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 12.2% → 22.8% | 0.478 → 0.087 |
| test_ee_06 | 明天天气特别好 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 9.6% → 24.4% | 0.580 → 0.173 |
| test_ee_07 | 可是我觉得挺好 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 13.5% → 26.5% | 0.521 → 0.208 |
| test_oh_01 | 哦原来是这样 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / e✗ | 29.8% → 21.3% | 0.090 → 0.432 |
| test_oh_02 | 宝宝乖快睡觉 | oh | ou✗ / ou✗ / o✓ | oh✓ / oh✓ / o✓ | 32.3% → 26.1% | 0.104 → 0.352 |
| test_oh_03 | 哇好漂亮的星空 | oh | ou✗ / ou✗ / o✓ | aa✗ / aa✗ / o✓ | 31.9% → 25.0% | 0.105 → 0.361 |
| test_oh_04 | 多多喝点温水哦 | oh | ou✗ / ou✗ / o✓ | oh✓ / ee✗ / o✓ | 29.7% → 23.6% | 0.154 → 0.360 |
| test_oh_05 | 困得睁不开眼咯 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / o✓ | 30.2% → 23.3% | 0.116 → 0.392 |
| test_oh_06 | 我都记在心里啦 | oh | ou✗ / ou✗ / o✓ | ih✗ / ih✗ / a✗ | 28.9% → 18.5% | 0.121 → 0.519 |
| test_oh_07 | 周末一起看电影 | oh | ou✗ / ou✗ / o✓ | ih✗ / ih✗ / e✗ | 23.8% → 14.6% | 0.165 → 0.634 |

## 3. 时间线图（`test_aa_06` 妈妈马上回来啦）

![same-audio lipsync A/B timeline](lipsync-ab-timeline.svg)

SVG 源文件：`docs/eval-reports/lipsync-ab-timeline.svg`。上两条为 VRM 主导 viseme 轨迹，下两条为 Live2D `solveMouthPose` 反推口型轨迹（颜色图例见 SVG 底部）；黑色虚线为峰值 gate 帧。

## 4. 复现命令

```powershell
cd D:\Neeko-project
npx tsx scripts/compare-lipsync-ab.ts --input-dir data/lipsync-calibration --profile apps/client/public/profiles/neeko-voice-profile.json --out docs/eval-reports/lipsync-ab-20261218.json --markdown docs/eval-reports/lipsync-ab-20261218.md --svg docs/eval-reports/lipsync-ab-timeline.svg
```

