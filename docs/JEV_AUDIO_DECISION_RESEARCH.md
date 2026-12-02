# Qwen-Audio-3.1-Jev 研究报告与 Neeko 接入方案

> **调研基准**：[`arXiv:2610.21614` (*Qwen-Audio-Jev: A Unified Interface for Audio Decisions*)](https://arxiv.org/abs/2610.21614)、[`FunAudioLLM/Qwen-Audio-3.1-Jev`](https://huggingface.co/FunAudioLLM/Qwen-Audio-3.1-Jev)、[`FunAudioLLM/Qwen-Audio-3.1-Jev-Tiny`](https://huggingface.co/FunAudioLLM/Qwen-Audio-3.1-Jev-Tiny) 与 [`QwenAudio/Qwen-Audio-Jev`](https://github.com/QwenAudio/Qwen-Audio-Jev)（2026-12 核对）。

---

## 1. 核心疑问解答：35B 版本不能实时流式，为什么也叫「Jev」？

**“Jev”指的不是“小模型”或“流式”，而是一种“剥离自回归文本生成头的类型化决策接口范式”。**

1. **命名渊源**：源自 TypeSafe AI 提出的 **Jev（System One Decision Model）** 范式（典故源自 *Jevons' Paradox* 与 Kahneman 快思考 System 1）。它的核心约束是：**模型不生成自由文本，只对预定义问题输出经过概率校准的离散选择（`CHOICE`）、真假概率（`NOUL`）与等级评分（`SCORE`）**。
2. **结构改造（`ar_head_removed: true`）**：在 `FunAudioLLM/Qwen-Audio-3.1-Jev` 的 `config.json` 中可以明确看到 `ar_head_removed: true`。传统音频大模型哪怕只回答一个 JSON 选项，也要经过逐 Token 自回归解码；`Qwen-Audio-Jev` 在 `Qwen-Audio-3.1-ASR-Flash-Next` 音频编码器与主干之上直接挂载 Jev 决策头，**单次前向传播即可直接吐出概率分布**，官方论文报告相比自回归音频大模型推理提速约 **`20×`**。
3. **35B Base vs 0.8B Tiny 的分工**：
   - **`Qwen-Audio-3.1-Jev`（`Qwen3.5-35B-A3B` MoE，40 层）**：不支持流式，定位是**高吞吐离线/批量音频裁判**（MMAU `79.23%`、MMSU `82.38%`、VoxCeleb1-O `94.20%`、NISQA Pearson `0.8164`），用于大规模音频筛选、声纹核验与语音质量打分。
   - **`Qwen-Audio-3.1-Jev-Tiny`（`Qwen3.5-0.8B` Dense，24 层 3:1 混合注意力 + 5 块因果音频编码器）**：面向实时交互的紧凑版本，支持**每 `2560` 采样 @ 16kHz（即 `160 ms`）发射一次流式决策**（AISHELL-4 流式语音活动检测 `92.03%`，滚动信噪比 MAE `0.6348`）。

---

## 2. 客观边界与避坑清单

在将 `Qwen-Audio-3.1-Jev-Tiny` 考虑接入 Neeko 全双工语音链路前，必须看清官方公开的 4 个硬边界：

1. **参考流式会话不保证实时延迟**：`Qwen-Audio-3.1-Jev-Tiny` Model Card 明确提示——参考实现 `JevStreamingSession` 会**重算因果前缀（recomputes the causal prefix）**，不保证生产级恒定低延迟。随会话变长，单步耗时会上升，必须在 Colab T4/L4 上实测窗口长度与延迟拐点（控制对话窗口或滑窗重置，死守 `< 220ms` 预算）。
2. **流式与整段推理的概率漂移**：官方提示 BF16 整文件与 `JevStreamingSession` 概率分布存在差异，**阈值必须按真实运行路径校准**，不能直接照搬离线阈值。
3. **流式通用决策仍在演进中**：`QwenAudio/Qwen-Audio-Jev` 当前 README Roadmap 中，`[x]` 已勾选项为流式 VAD 与滚动 SNR；“扩展流式决策到更多通用音频理解/决策任务”仍处于 `[ ]` 待扩展状态。因此在流式全双工场景中，更稳妥的做法是**“短滑窗（160–480ms）声学状态判断 + 文本/ASR 双重交叉验证”**。
4. **许可证约束（`CC BY-NC-SA 4.0`）**：个人自研自用 Neeko（非商业用途）可合规研究部署；若未来 Neeko 走向商业化分发，不得直接打包该权重，需切换为商用许可的决策模型或托管 API。

---

## 3. 与 Neeko 架构的融合方案（已落地适配底座）

Neeko 在 `packages/protocol/src/fast-decision.ts` 与 `apps/gateway/src/voice/fast-decision-provider.ts` 已建立供应商无关的 `FastDecisionProvider` 抽象：

| Neeko 全双工能力 | 对应 Jev 原语 | 声学输入信号 | 驱动动作与表现层输出 |
| :--- | :--- | :--- | :--- |
| **声学打断 vs 附和区分** | `Choice` (`backchannel` / `barge_in` / `noise`) | Neeko 说话期间最新 `160–480ms` 16kHz PCM 滑窗 | 附和保留 TTS 并微笑点头；真打断立即 `voice.turn_aborted` |
| **主人说话/情绪直觉** | `Noul` + `Choice`（疲惫/急躁/愉悦/平静） | 完整短句或滑窗音频 + 上下文 | 触发猫耳状态（如 `droop` 安抚、`curious` 歪头）与 Foley 呼吸回应 |
| **语音质量 / 噪底门控** | `Score` (1–5) + 滚动 SNR | 环境音频段 | 过滤键盘敲击与外放串音，动态调节 `FillerRouter` 与倾听灵敏度 |
| **离线资产质检（35B Base）** | `Score` (自然度 / 情绪契合度) | `apps/client/public/audio/{fillers,foley}/*.pcm` | 在 Colab 批量筛除机械感/断句生硬的预烘焙语料 |

### 工程部署路径（匹配 API 优先 + 无独显 NPU + Colab 条件）
1. **阶段 A（Colab 基准实测）**：使用 `scripts/colab/qwen_audio_jev_lab.ipynb` 在 Google Colab GPU 上对 `Qwen-Audio-3.1-Jev-Tiny` 做真实录音评测与 160ms 滑窗延迟压测，并可通过内置 FastAPI 端点直连本地 Gateway 的 `QwenAudioJevProvider`（220ms 严格超时 + `DeterministicFastDecisionFallback` 0ms 兜底）。
2. **阶段 B（长期运行路径）**：
   - 若阿里云百炼 / DashScope 开放 `qwen-audio-jev` 系列托管 API，直接配置 `QwenAudioJevProvider` 接入（全 API 零运维）；
   - 若追求零 API 延迟且仅个人使用，鉴于 `Tiny` 为 `0.8B` Dense 且 `ar_head_removed: true`（无自回归循环），后续可专项探索固定长度音频编码器 + 决策头的 ONNX 导出与本机 NPU 推理。

---

## 4. Colab Pro (`NVIDIA L4 24GB`) 实测结果与工程结论（2026-12-01）

在 Google Colab Pro（`gy59321508@gmail.com`，`NVIDIA L4 23034 MiB` + High-RAM）实跑 [`scripts/colab/qwen_audio_jev_lab.ipynb`](file:///d:/Neeko-project/scripts/colab/qwen_audio_jev_lab.ipynb)（`FunAudioLLM/Qwen-Audio-3.1-Jev-Tiny`, `torch.bfloat16`）获得以下实测观测：

1. **源码关键发现（避开每请求启子进程）**：
   - 官方 `JevModel.predict()`（`hf_runner.py`）定位为离线 CLI/单次验证工具，**每次调用都会 `subprocess.run` 启动独立 `worker` 并重新校验/加载权重**。
   - 线上常驻服务与低延迟压测必须直接加载常驻对象 `JevForAudioDecision` + `JevProcessor` + `JevStreamingSession`（单次冷加载耗时 `14.2s`）。
2. **整段常驻推理实测（PyTorch fallback，未编译 `flash-linear-attention` / `causal-conv1d`）**：
   - `sample_noise_480ms.wav`（480ms 16kHz）：
     - `NOUL`（是否指向 AI 的人声）：`295.0 ms`，概率 `0.0067`
     - `CHOICE`（`backchannel` / `barge_in` / `noise`）：`302.5 ms`，选中 `'noise'`，置信度 **`0.9546`**（`backchannel: 0.0154`, `barge_in: 0.03`）
     - `SCORE`（疲劳度 1–5）：`290.2 ms`
   - `sample_tone_2400ms.wav`（2.4s 纯音）：`CHOICE` `314.1 ms`（`'noise': 0.79`），`NOUL` `450.1 ms`
3. **`JevStreamingSession` 160ms 步进实测（15 步，2.40s）**：
   - 15 步耗时：`[418.4, 199.4, 195.1, 197.3, 195.4, 205.2, 203.9, 204.0, 204.0, 204.1, 204.4, 203.9, 199.8, 212.5, 207.3] ms`
   - **`P50 = 204.0 ms`、`P95 = 274.3 ms`**（首步冷启动约 `418ms`，后续稳态在 `~195–212ms` 区间）。
4. **Neeko 架构调优结论**：
   - `Qwen3.5-0.8B` 含有 3:1 `linear_attention`，在未安装 `flash-linear-attention` 与 `causal-conv1d` CUDA kernel 时会回退到 PyTorch 串行实现，导致 L4 上仍需 `~204ms`（`JevStreamingSession`）或 `~300ms`（整段重算），**恰好踩在 Neeko `220ms` 预算边缘**。
   - **最佳实践**：
     1. 保持 `QwenAudioJevProvider` 作为 **“文本局部语义兜底 + 异步声学仲裁/整段情绪打分”**，严格保留 `220ms` 超时与 `DeterministicFastDecisionFallback`；
     2. 若要在 Colab 上跑 `/decide` 实时桥接，需额外安装 `flash-linear-attention` 与 `causal-conv1d` 或仅用于 **35B Base 离线语料质检 / 微调实验**。
