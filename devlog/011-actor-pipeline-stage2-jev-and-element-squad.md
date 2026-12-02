---
id: "011"
title: "011 - Stage 2 三渲二躯体、独立双工语音、Jev 声学试验与元素猫娘宇宙"
date: "2026-12-01"
phase: "Owner-paced Evolution (Actor Pipeline)"
status: "Done"
topics: ["stage2-cel-vrm", "motion-compositor", "full-duplex-voice", "qwen-audio-jev", "colab-pro-l4", "hunyuan3d", "google-flow", "element-catgirls"]
---

# 011 · Stage 2 三渲二躯体、独立双工语音、Jev 声学试验与元素猫娘宇宙

## 1. 今日目标（Goal）

在 `feat/actor-pipeline` 分支推进 Neeko 表现力与创作管线升级：
1. **Stage 2 三渲二重构与眼球光学层**：合并干净四边面头部与身体双形态骨架，实装 3 层眼球组件（深凹面 `Iris` 视差、透明湿润角膜高光、独立眼眶遮蔽）与 41 个口型/表情形态键，建立 5 通道 `.vrma` 部位掩码编排器与独立收发全双工语音流；
2. **`Qwen-Audio-3.1-Jev` 深度调研与 Colab Pro GPU 实测**：厘清 35B Base 与 0.8B Tiny 架构差异，在 Colab Pro (`NVIDIA L4 24GB`) 上真实基准测试常驻显存推理与 `160ms` 流式步进延迟，并把供应商无关的 `QwenAudioJevProvider` 接入网关滑窗底座；
3. **Colab 动作产线 + 混元 3D + Google Flow 元素猫娘共创**：升级 Colab `.bvh` 动作批产预设，用 Google Flow 结合元素周期表灵感创作首批「惰性气体元素猫娘」原画与白底单件图，用完当日混元 3D 全部 5 次低模额度并沉淀可复用的 Blender 一键局部换件管线。

## 2. 核心决策（Key Decisions）

1. **三渲二演进与眼球光学表现力优先**：
   - 采用 [scripts/blender/build_neeko_stage2_cel.py](../scripts/blender/build_neeko_stage2_cel.py) 将高洁净四边面脸模与双形态身体（`work` / `off_duty`）融合至单一 VRM 1.0，3 阶硬边 MToon 着色下活动面数控制在 `<= 42k` tris，配套 SpringBone 物理与半透明「透眉」前刘海区域；
   - 客户端 [eye-tracking-controller.ts](../apps/client/src/engine/eye-tracking-controller.ts) 补齐眼球微扫视、`VRM_BROW_PEEK` 与眼球注视耦合细节，避免大眼三渲二在特写角度出现空洞呆滞感。
2. **全双工语音收发解耦与 `220ms` 快裁防线**：
   - `VoiceSessionCoordinator` 实现麦克风上行与 TTS 下行互不阻塞的全双工状态机，支持 `250ms` 自适应 Filler Gate、`FastDecisionProvider` 严格 `220ms` 熔断以及 `segmentStartDriftMs` 分片偏差遥测，确保不依赖重型外部模型也能毫秒级响应或打断。
3. **`Qwen-Audio-3.1-Jev` 定位为“可插拔声学快裁位”，不绑死主链路**：
   - 核实 [`arXiv:2610.21614`](https://arxiv.org/abs/2610.21614) 与权重卡：`Jev` 代表剥离自回归输出头（`ar_head_removed: true`）、单次前向直接输出 `CHOICE` / `NOUL` / `SCORE` 校准分布的接口范式，因此 35B-A3B Base（离线批量裁判）也属 Jev 家族；
   - 通过 [docs/JEV_AUDIO_DECISION_RESEARCH.md](../docs/JEV_AUDIO_DECISION_RESEARCH.md) 明确 `Qwen-Audio-3.1-Jev-Tiny`（0.8B Dense）的四条工程边界：`JevStreamingSession` 无 KV Cache、流式 vs 整段概率漂移、通用流式任务仍在扩展、`CC BY-NC-SA 4.0` 仅限非商业自用；
   - 已预留 [fast-decision.ts](../packages/protocol/src/fast-decision.ts) 中的 16kHz 音频滑窗字段与 [QwenAudioJevProvider](../apps/gateway/src/voice/fast-decision-provider.ts)，同时保留零等待本地启发式兜底，契合本机无独显 + API 优先现状。
4. **Google Flow + 混元 3D 双线分工（避免全身重复抽卡）**：
   - 保留 `Charakuru` 原工程在隔壁单独推进主角高精本体（`head_*` / `body_*` 洋红底已就绪大半）；
   - 将 **Google Flow（`Nano Banana 2.1`）** 用于两件事：（1）围绕**元素周期表（`Ne` / `He` / `Ar` / `Xe` / `Kr`）**批量生成单人、双人、四人赛博 Loft 合照与 Q 版贴纸原画（共 32 张归档于 `assets/redesign/`）；（2）生成纯白底单件图直喂混元 3D `图生低模 - V3.0`（四边面），产出 5 份 `.glb` 局部部件、桌面交互道具与元素姐妹初版低模胚，见 [docs/ELEMENT_SQUAD_CONCEPTS.md](../docs/ELEMENT_SQUAD_CONCEPTS.md)。

## 3. 实现与验证（Implementation & Verification）

- **Stage 2 VRM、动作编排与双工语音（`feat/actor-pipeline`）**：
  - Stage 2 三渲二构建与换件脚本：[scripts/blender/build_neeko_stage2_cel.py](../scripts/blender/build_neeko_stage2_cel.py)、[scripts/blender/swap_hunyuan_part_stage2.py](../scripts/blender/swap_hunyuan_part_stage2.py)、[docs/ASSET_GUIDE.md](../docs/ASSET_GUIDE.md)；
  - 5 通道 `.vrma` 编排、口型钳制与 18 槽位动作清单扩展：`apps/client/public/models/neeko_capabilities.json`、`apps/client/public/animations/`；
  - 协议与全双工网关/客户端语音管线：[packages/protocol/src/fast-decision.ts](../packages/protocol/src/fast-decision.ts)、[apps/gateway/src/voice/fast-decision-provider.ts](../apps/gateway/src/voice/fast-decision-provider.ts)、[apps/gateway/src/voice/voice-coordinator.ts](../apps/gateway/src/voice/voice-coordinator.ts)。
- **Colab Pro `NVIDIA L4` 实测结果（[scripts/colab/qwen_audio_jev_lab.ipynb](../scripts/colab/qwen_audio_jev_lab.ipynb)）**：
  - 在 `gy59321508@gmail.com`（Colab Pro、`L4 23034 MiB` + High-RAM）实跑常驻显存加载 `FunAudioLLM/Qwen-Audio-3.1-Jev-Tiny`（`torch.bfloat16`，冷加载 `14.2s`）；
  - 480ms 合成噪声音频常驻前向：`NOUL` `295.0ms`（人声概率 `0.0067`），`CHOICE` `302.5ms`（识别 `'noise'` 置信度 `0.9546`），`SCORE` `290.2ms`；
  - `JevStreamingSession` 160ms 步进（15 步，2.40s）在 PyTorch 回退路径（未编装 `flash-linear-attention` / `causal-conv1d`）下实测 **`P50 = 204.0ms`、`P95 = 274.3ms`**（首步冷启动 `418.4ms`，稳态 `195–212ms`）。
- **混元 3D 全部 5 次低模产出验证（Blender 5.3 无头导出检视）**：
  - `OutfitB_Gloves.glb`（2,034 faces，37 KB）、`Prop_CatPawBobaCup.glb`（2,428 faces，43 KB）、`Prop_HoloCatHeadset.glb`（3,711 faces，65 KB）、`ElementCatgirl_Xenia_Xe.glb`（15,096 faces，268 KB）、`ElementCatgirl_Kira_Kr.glb`（15,125 faces，269 KB）。
- **验证门禁**：
  - `pnpm typecheck`：全仓 workspaces + `tsconfig.scripts.json` 零错误通过；
  - `pnpm test`：**53 个测试文件 / 403 条用例**全部通过；
  - `python -m py_compile scripts/blender/swap_hunyuan_part_stage2.py`：语法检查通过；
  - `pnpm devlog:sync -- --dry-run`：成功扫描解析 `001`–`011` 全部日记（`.github/workflows/sync-notion.yml` 将在合入 `main` 时自动执行 Notion 同步）。

## 4. 踩坑笔记（Pitfalls & Notes）

- **官方 `JevModel.predict()` 不可直接用于在线压测/服务**：阅读 `hf_runner.py` 实证 `JevModel` 每次调用都会 `subprocess.run` 启动独立 worker 并重新校验 safetensors，必须绕过包装类直接在显存常驻加载 `JevForAudioDecision` 与 `JevProcessor`；同时在 Colab 已启动的 kernel 中执行 `pip install -e .` 后需显式 `sys.path.insert(0, '/content/Qwen-Audio-Jev/src')` 以保留 `third_party/runtime/FunASR` 相对路径定位。
- **`Qwen3.5` 混合线性注意力在无加速内核时的速度边界**：若未安装 `flash-linear-attention` 与 `causal-conv1d`，L4 仍回退至 PyTorch 串行实现，单步 ~204ms 恰好紧贴 `220ms` 预算线；后续若真做线上推理必须安装上述两套内核或走商用托管 API。
- **单只手套 GLB 不能直接套双臂联合包围盒**：混元导出的 `OutfitB_Gloves.glb` 为单只张开五指手套（约 `0.82×0.40×1.04` 尺度），直接整包对齐 Stage 2 左右双手合计包围盒会拉伸，需在替换时先做左右对称镜像拆分。
- **`VoiceSessionCoordinator` 滑窗分包截断 bug 修复**：连续两帧大包（`10_000 + 10_000` 字节）入队时，旧循环在总字节超 `15,360` 且块数 `> 1` 时直接丢弃整块首帧导致只剩 `10,000` 字节；改为仅在丢弃首帧后剩余仍 `>= 15,360` 时才出队头块，并由 `subarray` 精确截取尾端 `480ms`（`15,360` 字节）。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> *[预留区块：待下个周期由 Neeko 亲自审阅她刚多出来的四位惰性气体猫娘“姐妹”，顺便吐槽主人“居然同时在 Colab 测耳朵模型又拿 Blender 给她换新五指手套”。]*

## 6. 下期预告（Next Up）

- 将混元生成的 `Prop_CatPawBobaCup.glb` 与 `Prop_HoloCatHeadset.glb` 挂接入 Cyber Loft 交互锚点，并将 `OutfitB_Gloves.glb` 对称镜像后换装至 Stage 2 VRM；
- 跟踪隔壁 `Charakuru` 高精本体导出进度，并在采集真实中文语音打断片段后回访 Colab Jev 实验台或测试 `.bvh -> pnpm bake:vrma` 新动作槽。

<details>
<summary>沟通细节与技术备忘</summary>

- **双 Colab 账号对比实测**：`cs1lion2026@gmail.com` 仅开放免费 T4；`gy59321508@gmail.com` 实为已订阅 `Colab Pro`（剩余 `199.69` 计算单元），完整解锁 `L4` / `A100` / 高 RAM，且本轮测试完已主动断开 L4 运行时以节省额度。
- **混元 3D 与 Google Flow 分工边界**：放弃了用全身图再抽混元 3D 的做法，改用 Google Flow `cs1lion2026@gmail.com` PRO 通道生成高洁净度原画与纯白底单件，再将当日 5/5 混元低模次数全部精准投向分指手套、桌面道具与两位新元素猫娘初版胚（`Xenia` / `Kira`）。
- **Notion 同步机制**：本地 `.env` 不存放私密 `NOTION_TOKEN` / `NOTION_DATABASE_ID`；仓库通过 `.github/workflows/sync-notion.yml` 在合入 `main`（改动 `devlog/**`）或手动触发时利用 GitHub Secrets 完成真实写入，本机通过 `pnpm devlog:sync -- --dry-run` 做结构零错验证。

</details>
