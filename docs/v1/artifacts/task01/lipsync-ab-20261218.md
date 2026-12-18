# Neeko V1 Task 01 — 同一真实 TTS 音频 VRM + Live2D 口型 A/B 对比

- 生成时间：2026-12-18T14:41:22.912Z
- 音频：Fish 真实 TTS 24 kHz WAV，保留测试集 35 条（`data/lipsync-calibration`，已 gitignore）；分析前重采样至 48000 Hz（对齐浏览器 `AudioContext` 原生采样率，默认质心与校准质心使用同一份重采样音频）
- 配置文件：`apps/client/public/profiles/neeko-voice-profile.json`（voiceProvider=`fish`，sampleRateHz=48000）
- 管线：与线上 `VoiceSessionController` 播放口型完全一致的离线复算（`AnalyserNode` fftSize=512 / Blackman 窗 / smoothing=0.65 / hop=256；采样门限 noiseFloor=0.012、gainScale=5.5；VRM 走 `LipSyncEngine`，Live2D 走 `mapVisemeWeightsToLive2DLipSync` + `solveMouthPose`，口型形状常量直接取自 `VOWEL_SHAPES`）。

## 1. 汇总对比（默认质心 → 校准质心）

| 指标 | Default（默认质心） | Calibrated（校准质心） | 变化 |
|---|---:|---:|---:|
| 频谱主元音 Top-1 准确率（整句投票） | 20.0% | 54.3% | 34.3 pp |
| VRM Top-1 准确率（`LipSyncEngine` viseme 混合投票） | 20.0% | 48.6% | 28.6 pp |
| VRM 逐帧命中率（主导 viseme == 标注） | 21.4% | 36.2% | 14.8 pp |
| VRM 目标元音权重占比（均值） | 23.9% | 27.7% | 3.8 pp |
| VRM 帧间 L1 抖动（越小越稳） | 0.034 | 0.038 | 0.004 |
| Live2D MouthPose Top-1 准确率（喉形反推） | 17.1% | 51.4% | 34.3 pp |
| Live2D 逐帧命中率（MouthPose == 目标口型） | 20.8% | 33.1% | 12.4 pp |
| Live2D 与目标口型形状距离（越小越准） | 0.3535 | 0.2767 | -0.0767 |

> 说明：保留测试集标注为“整句目标元音”，真实汉语句子包含多元音/辅音，该准确率是离线回归口径，不等于逐帧音素识别率；重点看同一音频下 Default vs Calibrated 的相对变化。

## 2. 逐条结果

| Utterance | 文本 | 标注 | Default 频谱/VRM/Live2D | Calibrated 频谱/VRM/Live2D | VRM 目标权重占比 D→C | Live2D 形状距离 D→C |
|---|---|---|---|---|---|---|
| test_aa_01 | 哈哈太棒啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 20.9% → 39.6% | 0.319 → 0.098 |
| test_aa_02 | 大家早上好呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 19.0% → 29.2% | 0.340 → 0.102 |
| test_aa_03 | 那把茶拿来吧 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.3% → 32.9% | 0.297 → 0.070 |
| test_aa_04 | 慢慢来别着急呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / ee✗ / a✓ | 9.6% → 19.2% | 0.315 → 0.075 |
| test_aa_05 | 晚安啦好梦呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.1% → 29.7% | 0.352 → 0.106 |
| test_aa_06 | 妈妈马上回来啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.0% → 28.5% | 0.305 → 0.099 |
| test_aa_07 | 拜拜明天见呀 | aa | ou✗ / ou✗ / o✗ | ee✗ / ih✗ / e✗ | 10.1% → 17.6% | 0.313 → 0.057 |
| test_ih_01 | 你今天真厉害 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 17.2% → 36.9% | 0.602 → 0.142 |
| test_ih_02 | 一起听雨滴声 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / i✓ | 30.4% → 62.2% | 0.529 → 0.087 |
| test_ih_03 | 秘密只告诉你 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 14.6% → 42.4% | 0.727 → 0.176 |
| test_ih_04 | 别急我一直在这里 | ih | ou✗ / ou✗ / e✗ | ih✓ / ih✓ / i✓ | 28.4% → 54.9% | 0.528 → 0.125 |
| test_ih_05 | 眯一会儿休息吧 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / i✓ | 23.6% → 42.7% | 0.563 → 0.198 |
| test_ih_06 | 几点起来喝茶 | ih | ou✗ / ou✗ / o✗ | aa✗ / aa✗ / a✗ | 10.5% → 16.5% | 0.610 → 0.259 |
| test_ih_07 | 嘻嘻被你发现啦 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / a✗ | 17.6% → 36.6% | 0.576 → 0.178 |
| test_ou_01 | 不要熬夜太久哦 | ou | ou✓ / ou✓ / o✗ | oh✗ / ee✗ / o✗ | 39.9% → 21.4% | 0.159 → 0.501 |
| test_ou_02 | 呼呼的风好舒服 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 49.0% → 29.8% | 0.197 → 0.410 |
| test_ou_03 | 呜呜我才没有哭 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 44.3% → 26.8% | 0.117 → 0.377 |
| test_ou_04 | 注意保暖别着凉 | ou | ou✓ / ou✓ / o✗ | ee✗ / ee✗ / e✗ | 42.6% → 20.9% | 0.185 → 0.591 |
| test_ou_05 | 屋子里好暖和呀 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 39.1% → 20.9% | 0.206 → 0.479 |
| test_ou_06 | 出去散散步吧 | ou | ou✓ / ou✓ / o✗ | ih✗ / ih✗ / a✗ | 43.7% → 19.3% | 0.211 → 0.641 |
| test_ou_07 | 书桌上放着奶茶 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 38.3% → 20.1% | 0.207 → 0.479 |
| test_ee_01 | 诶真的可以吗 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 13.6% → 27.3% | 0.516 → 0.203 |
| test_ee_02 | 这个主意很不错 | ee | ou✗ / ou✗ / o✗ | ee✓ / ih✗ / o✗ | 11.6% → 25.5% | 0.601 → 0.257 |
| test_ee_03 | 谢谢你陪着我 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 10.2% → 22.0% | 0.542 → 0.143 |
| test_ee_04 | 别客气尽管说 | ee | ou✗ / ou✗ / o✗ | ih✗ / ih✗ / e✓ | 11.6% → 25.0% | 0.587 → 0.202 |
| test_ee_05 | 有点累先歇歇 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 11.4% → 21.8% | 0.514 → 0.095 |
| test_ee_06 | 明天天气特别好 | ee | ou✗ / ou✗ / o✗ | ih✗ / ih✗ / e✓ | 9.1% → 23.9% | 0.594 → 0.181 |
| test_ee_07 | 可是我觉得挺好 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 12.3% → 25.5% | 0.533 → 0.203 |
| test_oh_01 | 哦原来是这样 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / e✗ | 29.7% → 21.0% | 0.094 → 0.462 |
| test_oh_02 | 宝宝乖快睡觉 | oh | ou✗ / ou✗ / o✓ | oh✓ / oh✓ / o✓ | 32.3% → 26.0% | 0.110 → 0.377 |
| test_oh_03 | 哇好漂亮的星空 | oh | ou✗ / ou✗ / o✓ | aa✗ / aa✗ / a✗ | 31.6% → 24.4% | 0.114 → 0.375 |
| test_oh_04 | 多多喝点温水哦 | oh | ou✗ / ou✗ / o✓ | oh✓ / oh✓ / o✓ | 28.6% → 22.9% | 0.153 → 0.371 |
| test_oh_05 | 困得睁不开眼咯 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / o✓ | 29.5% → 23.0% | 0.109 → 0.401 |
| test_oh_06 | 我都记在心里啦 | oh | ou✗ / ou✗ / o✓ | ih✗ / ih✗ / a✗ | 28.9% → 18.3% | 0.103 → 0.542 |
| test_oh_07 | 周末一起看电影 | oh | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✗ | 24.4% → 15.4% | 0.143 → 0.623 |

## 3. 时间线图（`test_aa_06` 妈妈马上回来啦）

![same-audio lipsync A/B timeline](lipsync-ab-timeline.svg)

SVG 源文件：`docs/eval-reports/lipsync-ab-timeline.svg`。上两条为 VRM 主导 viseme 轨迹，下两条为 Live2D `solveMouthPose` 反推口型轨迹（颜色图例见 SVG 底部）；黑色虚线为峰值 gate 帧。

## 4. 复现命令

```powershell
cd D:\Neeko-project
npx tsx scripts/compare-lipsync-ab.ts --input-dir data/lipsync-calibration --profile apps/client/public/profiles/neeko-voice-profile.json --out docs/eval-reports/lipsync-ab-20261218.json --markdown docs/eval-reports/lipsync-ab-20261218.md --svg docs/eval-reports/lipsync-ab-timeline.svg
```

