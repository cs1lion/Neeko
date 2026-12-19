# Neeko V1 Task 01 — 同一真实 TTS 音频 VRM + Live2D 口型 A/B 对比

- 生成时间：2026-12-19T00:08:47.905Z
- 音频：Fish 真实 TTS 24 kHz WAV，保留测试集 35 条（`data/lipsync-calibration`，已 gitignore）；分析前重采样至 48000 Hz（对齐浏览器 `AudioContext` 原生采样率，默认质心与校准质心使用同一份重采样音频）
- 配置文件：`apps/client/public/profiles/neeko-voice-profile.json`（voiceProvider=`fish`，sampleRateHz=48000）
- 管线：复算线上播放采样器与 VRM 口型数学，并在 Live2D 侧比较 `mapVisemeWeightsToLive2DLipSync` + `solveMouthPose` 的 solver 输出；该离线报告不包含 AvatarRuntime 的逐帧弹簧平滑。`AnalyserNode` 使用 fftSize=512 / Blackman 窗 / smoothing=0.65 / hop=256，采样门限 noiseFloor=0.012、gainScale=5.5，口型形状常量直接取自 `VOWEL_SHAPES`。连续均值统一以 gate > 0.01 的 active 帧为分母。

## 1. 汇总对比（默认质心 → 校准质心）

| 指标 | Default（默认质心） | Calibrated（校准质心） | 变化 |
|---|---:|---:|---:|
| 频谱主元音 Top-1 准确率（整句投票） | 20.0% | 54.3% | 34.3 pp |
| VRM Top-1 准确率（`LipSyncEngine` viseme 混合投票） | 20.0% | 48.6% | 28.6 pp |
| VRM 逐帧命中率（主导 viseme == 标注） | 21.4% | 36.2% | 14.8 pp |
| VRM 目标元音权重占比（均值） | 22.5% | 26.0% | 3.5 pp |
| VRM 帧间 L1 抖动（越小越稳） | 0.034 | 0.038 | 0.004 |
| Live2D MouthPose Top-1 准确率（喉形反推） | 17.1% | 51.4% | 34.3 pp |
| Live2D 逐帧命中率（MouthPose == 目标口型） | 20.8% | 33.1% | 12.4 pp |
| Live2D 与目标口型形状距离（越小越准） | 0.3296 | 0.2594 | -0.0703 |

> 说明：保留测试集标注为“整句目标元音”，真实汉语句子包含多元音/辅音，该准确率是离线回归口径，不等于逐帧音素识别率；重点看同一音频下 Default vs Calibrated 的相对变化。

## 2. 逐条结果

| Utterance | 文本 | 标注 | Default 频谱/VRM/Live2D | Calibrated 频谱/VRM/Live2D | VRM 目标权重占比 D→C | Live2D 形状距离 D→C |
|---|---|---|---|---|---|---|
| test_aa_01 | 哈哈太棒啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 20.0% → 38.0% | 0.306 → 0.094 |
| test_aa_02 | 大家早上好呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.0% → 27.6% | 0.321 → 0.096 |
| test_aa_03 | 那把茶拿来吧 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 17.8% → 32.1% | 0.290 → 0.069 |
| test_aa_04 | 慢慢来别着急呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / ee✗ / a✓ | 9.4% → 18.7% | 0.306 → 0.073 |
| test_aa_05 | 晚安啦好梦呀 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 18.0% → 29.5% | 0.349 → 0.105 |
| test_aa_06 | 妈妈马上回来啦 | aa | ou✗ / ou✗ / o✗ | aa✓ / aa✓ / a✓ | 17.4% → 27.5% | 0.295 → 0.096 |
| test_aa_07 | 拜拜明天见呀 | aa | ou✗ / ou✗ / o✗ | ee✗ / ih✗ / e✗ | 9.4% → 16.5% | 0.292 → 0.053 |
| test_ih_01 | 你今天真厉害 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 16.9% → 36.3% | 0.592 → 0.140 |
| test_ih_02 | 一起听雨滴声 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / i✓ | 28.8% → 58.9% | 0.501 → 0.083 |
| test_ih_03 | 秘密只告诉你 | ih | ou✗ / ou✗ / u✗ | ih✓ / ih✓ / e✗ | 13.2% → 38.5% | 0.660 → 0.160 |
| test_ih_04 | 别急我一直在这里 | ih | ou✗ / ou✗ / e✗ | ih✓ / ih✓ / i✓ | 25.8% → 49.8% | 0.479 → 0.113 |
| test_ih_05 | 眯一会儿休息吧 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / i✓ | 22.0% → 39.8% | 0.525 → 0.184 |
| test_ih_06 | 几点起来喝茶 | ih | ou✗ / ou✗ / o✗ | aa✗ / aa✗ / a✗ | 10.1% → 15.8% | 0.582 → 0.247 |
| test_ih_07 | 嘻嘻被你发现啦 | ih | ou✗ / ou✗ / o✗ | ih✓ / ih✓ / a✗ | 16.3% → 33.9% | 0.532 → 0.165 |
| test_ou_01 | 不要熬夜太久哦 | ou | ou✓ / ou✓ / o✗ | oh✗ / ee✗ / o✗ | 37.8% → 20.2% | 0.150 → 0.474 |
| test_ou_02 | 呼呼的风好舒服 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 43.2% → 26.2% | 0.174 → 0.361 |
| test_ou_03 | 呜呜我才没有哭 | ou | ou✓ / ou✓ / o✗ | ou✓ / ou✓ / o✗ | 42.0% → 25.4% | 0.111 → 0.357 |
| test_ou_04 | 注意保暖别着凉 | ou | ou✓ / ou✓ / o✗ | ee✗ / ee✗ / e✗ | 40.9% → 20.0% | 0.177 → 0.567 |
| test_ou_05 | 屋子里好暖和呀 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 37.7% → 20.2% | 0.198 → 0.462 |
| test_ou_06 | 出去散散步吧 | ou | ou✓ / ou✓ / o✗ | ih✗ / ih✗ / a✗ | 40.6% → 18.0% | 0.197 → 0.596 |
| test_ou_07 | 书桌上放着奶茶 | ou | ou✓ / ou✓ / o✗ | aa✗ / aa✗ / a✗ | 36.0% → 18.9% | 0.194 → 0.450 |
| test_ee_01 | 诶真的可以吗 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 12.6% → 25.5% | 0.481 → 0.189 |
| test_ee_02 | 这个主意很不错 | ee | ou✗ / ou✗ / o✗ | ee✓ / ih✗ / o✗ | 10.3% → 22.6% | 0.533 → 0.227 |
| test_ee_03 | 谢谢你陪着我 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 8.7% → 18.9% | 0.466 → 0.123 |
| test_ee_04 | 别客气尽管说 | ee | ou✗ / ou✗ / o✗ | ih✗ / ih✗ / e✓ | 10.3% → 22.2% | 0.520 → 0.179 |
| test_ee_05 | 有点累先歇歇 | ee | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✓ | 10.2% → 19.6% | 0.462 → 0.085 |
| test_ee_06 | 明天天气特别好 | ee | ou✗ / ou✗ / o✗ | ih✗ / ih✗ / e✓ | 8.6% → 22.4% | 0.557 → 0.169 |
| test_ee_07 | 可是我觉得挺好 | ee | ou✗ / ou✗ / o✗ | ee✓ / ee✓ / e✓ | 11.7% → 24.4% | 0.509 → 0.194 |
| test_oh_01 | 哦原来是这样 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / e✗ | 27.7% → 19.6% | 0.088 → 0.431 |
| test_oh_02 | 宝宝乖快睡觉 | oh | ou✗ / ou✗ / o✓ | oh✓ / oh✓ / o✓ | 28.9% → 23.3% | 0.099 → 0.337 |
| test_oh_03 | 哇好漂亮的星空 | oh | ou✗ / ou✗ / o✓ | aa✗ / aa✗ / a✗ | 29.5% → 22.7% | 0.106 → 0.350 |
| test_oh_04 | 多多喝点温水哦 | oh | ou✗ / ou✗ / o✓ | oh✓ / oh✓ / o✓ | 27.6% → 22.1% | 0.148 → 0.358 |
| test_oh_05 | 困得睁不开眼咯 | oh | ou✗ / ou✗ / o✓ | ee✗ / ee✗ / o✓ | 27.9% → 21.7% | 0.102 → 0.378 |
| test_oh_06 | 我都记在心里啦 | oh | ou✗ / ou✗ / o✓ | ih✗ / ih✗ / a✗ | 27.4% → 17.4% | 0.098 → 0.515 |
| test_oh_07 | 周末一起看电影 | oh | ou✗ / ou✗ / u✗ | ih✗ / ih✗ / e✗ | 23.4% → 14.8% | 0.137 → 0.596 |

## 3. 时间线图（`test_aa_06` 妈妈马上回来啦）

![same-audio lipsync A/B timeline](lipsync-ab-timeline.svg)

SVG 源文件：`docs/eval-reports/lipsync-ab-timeline.svg`。上两条为 VRM 主导 viseme 轨迹，下两条为 Live2D `solveMouthPose` 反推口型轨迹（颜色图例见 SVG 底部）；黑色虚线为峰值 gate 帧。

## 4. 复现命令

```powershell
cd D:\Neeko-project
npx tsx scripts/compare-lipsync-ab.ts --input-dir data/lipsync-calibration --profile apps/client/public/profiles/neeko-voice-profile.json --out docs/eval-reports/lipsync-ab-20261218.json --markdown docs/eval-reports/lipsync-ab-20261218.md --svg docs/eval-reports/lipsync-ab-timeline.svg
```

