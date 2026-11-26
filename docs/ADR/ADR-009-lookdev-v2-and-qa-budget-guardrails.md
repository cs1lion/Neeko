---
id: "ADR-009"
title: "LookDev V2 二次元质感规范与移动端渲染预算硬约束"
date: "2026-11-26"
status: "active"
superseded_by: null
topics: ["3d", "lookdev", "vrm", "mtoon", "shadows", "bloom", "performance", "qa"]
---

# ADR-009: LookDev V2 二次元质感规范与移动端渲染预算硬约束

## Context

在完成 Neeko 活体阁楼、双轨 `.vrma` 动作与二期情绪/饰品扩展后，默认 VRoid 材质与渲染管线暴露出四类影响二次元番剧质感与移动端红线（`TRI <= 65k`、`DC <= 90`）的问题：

1. **面部碎影与形态键冲突**：鼻翼与眼窝在侧光下存在碎三角阴影；若直接在 Blender 5.3 对带有 60 个形态键（59 个相对 Morph Targets）的 `Face` 网格应用 `DATA_TRANSFER` 修改器，会报错或破坏表情数据。
2. **描边与动态阴影导致三角面翻倍**：对 5 个材质开启 MToon 双 Pass 描边并对全部 VRM 网格开启 `castShadow` 时，36k+ 面数会连同描边网格一起被 ShadowMap Pass 重复渲染，导致实测 `TRI` 飙升至 `125.4k`、`Off-Duty DC` 达到 `99–100`。
3. **白围裙与无贴图自发光泛白**：`UnrealBloomPass` 在 `threshold = 1.05` 下会将明亮的白色女仆围裙/袖口误判为高光泛出白晕；同时部分自建 MToon 材质残留了 `emissive_factor = (1, 1, 1)`。
4. **缺乏结构化 LookDev 审片工具**：缺少不污染生产渲染、零空闲开销的灯光/焦段/剪影/明度对比验收工装。

## Decision

1. **形态键安全的脸部法线平滑回写**：
   - 在 `Face` 网格创建仅覆盖纯皮肤区域、严格排除眼球/眉毛/眼线/口腔的梯度顶点组 `VG_FaceNormalSmooth`（额头与脸颊 `0.86–0.92`，鼻梁中线保留 `~0.48` 以留出 3/4 侧面俏皮鼻影，下颌/颈部接缝羽化至 `0.0`）。
   - 复制临时 `Face` 副本并清空形态键，在临时副本上对参考椭球 `FaceNormalProxy` 执行 `DATA_TRANSFER`（`CUSTOM_NORMAL` / `POLYINTERP_NEAREST` / `mix_factor = 0.85`），读取 Blender 5.3 `corner_normals` 后通过 `normals_split_custom_set` 非破坏性回写至原 `Face` 网格。
2. **3 材质描边剪枝**：
   - 仅保留 **3 个核心轮廓材质** 开启 `worldCoordinates` 描边：`Face_00_SKIN`（搭配 `256x256` 鼻嘴内轮廓抑制遮罩 `Neeko_Face_OutlineMask`）、`Tops_01_CLOTH_01`、`Tops_01_CLOTH_02`；关闭 `Hair_00_HAIR` 与 `Body_00_SKIN` 的描边双 Pass，并禁止在描边中出现纯黑与过粗线宽。
3. **`Body` 单网格动态投射阴影**：
   - `VrmAvatar` 仅允许非描边 `Body` 主网格开启 `castShadow = true`，对 `Face`、`Hair`、饰品、特效及全部 MToon 描边网格关闭 `castShadow`；默认开启 `Face` 隔离阴影（`faceReceiveShadow = false`），配合随坐姿高度自动抬升的 `blobShadowRef`（沙发 `0.383`、书桌凳 `0.44`）兼顾落地感与性能预算。
4. **选择性 Bloom 阈值 `1.35` 与 `AgXToneMapping`**：
   - 默认色调映射切换为 `THREE.AgXToneMapping`（`exposure = 1.02`），将 `UnrealBloomPass` 阈值从 `1.05` 抬升至 `1.35`（强度 `0.24 / 0.30`），并提高霓虹灯带、台灯灯丝与 `InternBadge` 的 HDR 发光强度，确保只有真实 HDR 光源轻微辉光，白布料与皮肤永不过曝。
5. **9 合 1 审片级 LookDev QA 工装**：
   - 在 `CreatorDrawer`「外观」页签内置默认折叠的「质感验收（LookDev QA）」面板，涵盖布光预设（`studio`/`sunset_room`/`night_lamp`）、ToneMapping 切换、球面打光转盘、`28°/34°/45°` 等距 FOV、纯黑剪影/无光色块无损缓存切换、黑白素描、脸部影遮罩、`BloomGuardPass`（关闭时 `enabled = false` 零开销）及 `0.1x–1.0x` 慢放。

## Consequences

- **正收益**：
  - 实机 `390x844` 复测下，Work 模式降至 **`DC 55–56` / `TRI 51.6k`**，Off-Duty + `night_lamp` 模式降至 **`DC 54–55` / `TRI 48.2k`**，全部大幅低于 `DC <= 90` 与 `TRI <= 65k` 红线。
  - 白围裙与袖口过曝白晕完全消除，90°/135° 侧光下脸颊明暗交界干净平滑，全部 59 个相对形态键无损保留。
- **权衡与约束**：
  - 头发与裸露皮肤不再绘制 MToon 背面扩边描边，改由低对比轮廓与边缘光承接层次；后续新增高面数饰品或服装时，仍需遵守「仅 `Body` 主网格投射动态阴影」与「描边材质不超过 3–4 个」的约束。
