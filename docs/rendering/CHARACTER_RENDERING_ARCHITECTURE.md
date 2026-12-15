# 角色渲染架构与模块边界设计

> 覆盖主题：`CHARACTER_RENDERING_ARCHITECTURE` · `MODULE_BOUNDARIES` · `RENDERING_CORE_API` · `RENDERING_LAB_MVP` · `EXTRACTION_ROADMAP`

---

## 1. 总体渲染架构与五域职责 (`CHARACTER_RENDERING_ARCHITECTURE`)

### 源码确认的事实
在 G0 之前，`apps/client` 将渲染着色器补丁、LookDev QA 参数、VRM 规范化、后处理合成器与 Neeko 房间/语音/表情业务逻辑耦合在同一应用目录中。G0 抽离后，角色渲染体系按职责划分为五个清晰域：

| 域 | 包 / 应用路径 | 核心职责 | 严禁耦合内容 |
| :--- | :--- | :--- | :--- |
| **1. 渲染内核域** | `packages/rendering-core` | Profile v1.0 契约、LookDev QA 状态/光照矩阵、材质分类与非破坏性调优、DesktopCel & FaceSDF GLSL 补丁、框架无关后处理管线（`EffectComposer`） | React / R3F、Neeko 业务逻辑、语音/脑部协议、网络/FS |
| **2. 资产适配域** | `packages/vrm-adapter` | GLB 魔数校验、BasisU KTX2 单例挂载、VRM 0.x/1.0 加载与规范化（`rotateVRM0`、骨架/变形合并、脚底贴地、骨骼高度测量、SpringBone 重置）、结构审计与安全释放 | Neeko 专属服装节点（`Accessory_*`）、Neeko 业务表情策略、React UI |
| **3. 独立实验台域** | `apps/rendering-lab` | 脱离聊天/语音/房间系统的纯净 LookDev 工作台：9 固定机位预设、光照/色调映射/视图模式切换、Profile JSON 导入导出、材质与表情检查 | Gateway / Brain / MCP / 语音流 |
| **4. 生产客户端域** | `apps/client` | Neeko 业务运行时：薄转发层接入渲染内核与 VRM 适配层，保留 `writeRelaxedIdlePose`、`overrideMouth` 降级、服装/VFX 节点、房间光影与全双工语音互动 | 重复维护着色器源码或独立后处理实现 |
| **5. 离线资产域** | `scripts/blender/` · `scripts/slim-neeko-vrm.mjs` | Blender 5.3 脚本化法线传递、部件替换、VRMA 动作重定向、KTX2 压缩瘦身与 GLB 结构检查 | 运行时 WebGL 逻辑 |

### 技术推断
- 将渲染内核与 VRM 适配从 `apps/client` 解耦，可使着色器迭代与资产审计在 `apps/rendering-lab` 中秒级验证，避免被房间的 `CyberCreamLoft` 道具、语音 VAD 与状态机干扰。

---

## 2. 模块边界、依赖约束与复用价值 (`MODULE_BOUNDARIES`)

### 源码确认的事实
- **依赖单向图**：
  - `packages/rendering-core` → 仅依赖 `three`、`@pixiv/three-vrm`（无 React，无 `@neeko/protocol`）。
  - `packages/vrm-adapter` → 依赖 `@neeko/rendering-core`、`three`、`@pixiv/three-vrm`。
  - `apps/rendering-lab` → 依赖 `@neeko/rendering-core`、`@neeko/vrm-adapter`、`react`、`@react-three/fiber`、`three`、`@pixiv/three-vrm`。
  - `apps/client` → 依赖 `@neeko/protocol`、`@neeko/rendering-core`、`@neeko/vrm-adapter`、`react`、`@react-three/fiber`、`three`、`@pixiv/three-vrm`、`@pixiv/three-vrm-animation`。
- **单实例去重约束**：`apps/client/vite.config.ts`、`apps/rendering-lab/vite.config.ts`、`apps/showcase/vite.config.ts` 均配置 `resolve.dedupe` 包含 `'three'`、`'@react-three/fiber'`、`'@pixiv/three-vrm'`，防止 monorepo 软链导致多份 `THREE` 上下文或 `instanceof` 失效。
- **架构不变量守卫**：`tests/architecture/invariants.test.ts` 已将 `packages/rendering-core`、`packages/vrm-adapter`、`apps/rendering-lab` 加入 `WORKSPACE_PACKAGE_DIRS`，自动强制：
  - Rule 1：零 AI 厂商 SDK 依赖；
  - Rule 4：禁止浏览器/渲染包引入 `@neeko/telemetry` 或 `@opentelemetry/*`；
  - Rule 5d：`apps/client/src/scene/SelectiveBloomEffect.tsx` 显式保留 `gl.info.autoReset = false` 与 `gl.info.reset()`；
  - Rule 6：非测试源码零显式 `any`。

### 拆分原因、风险与复用价值

| 拆分项 | 拆分原因 | 主要风险与缓解 | 复用价值 |
| :--- | :--- | :--- | :--- |
| `@neeko/rendering-core` | 将 GLSL 补丁（DesktopCel / FaceSDF）、材质分类与 EffectComposer 脱离 R3F 与 Neeko 业务 | `three` 多实例导致 `instanceof THREE.Mesh` 失败 → 通过 `vite.config.ts` `resolve.dedupe` 强制单实例 | 可直接复用于 `apps/client`、`apps/rendering-lab`、`apps/showcase` 及未来 headless 截图 CLI |
| `@neeko/vrm-adapter` | 抽离通用 VRM 规范化与 KTX2 管线，保留业务钩子（`onBeforeMeasurePose` / `onPostNormalize`） | 丢失 Neeko 特有姿态与 `overrideMouth` 降级 → 通过钩子注入并在 `apps/client` 保留薄封装与单测 | 任何第三方或新版本 VRM 模型均可零改造接入实验台对比 |
| `apps/rendering-lab` | 消除房间/语音耦合，提供可复现的固定机位与光照对照环境 | 与生产 `apps/client` 参数漂移 → 共享同一份 `NEEKO_BASELINE_PROFILE` 与 `createLookDevComposerPipeline` | 作为 G1–G6 着色器研发、资产验收与截图回归的统一基座 |

---

## 3. `@neeko/rendering-core` API 与 Profile v1.0 Schema (`RENDERING_CORE_API`)

### 源码确认的事实
`packages/rendering-core/src/index.ts` 导出七大能力模块：
1. **LookDev QA 工具** (`lookdev-qa.ts`)：`DEFAULT_LOOKDEV_QA_STATE`、`LOOKDEV_LIGHTING_MATRIX`（`studio` / `sunset_room` / `night_lamp`）、`TONE_MAPPING_EXPOSURE`（`AgX: 0.98` / `Neutral: 1.0` / `ACES: 0.94`）、`computeTurntableLightPosition`、`computeFovCompensatedDistance`、`clampAnimationTimeScale`。
2. **QA 材质覆盖** (`lookdev-qa-materials.ts`)：`createAvatarQaMaterialCache`、`applyFaceReceiveShadow`、`applyAvatarQaMaterialMode`（`normal` / `silhouette` / `unlit`）、`disposeAvatarQaMaterialCache`。
3. **Profile v1.0 契约** (`rendering-profile.ts`)：`RenderingProfile`、`NEEKO_BASELINE_PROFILE`、`parseRenderingProfile`、`serializeRenderingProfile`。
4. **DesktopCel 着色器补丁** (`shaders/desktop-cel-shader.ts`)：`DesktopCelProfile`（`Skin`/`Hair`/`Cloth`/`Metal`/`Crystal`）、`DEFAULT_HAIR_SPEC_INTENSITY = 0.44`、`clampHairSpecScale`、`applyDesktopCelHairSpecScale`（G3：按 `celExtension.hairSpecScale` 仅缩放 Hair Profile 高光）、`injectDesktopCelGlsl`、`patchMToonDesktopCelShader`、`patchVrmDesktopCelMaterials`、`syncDesktopCelLighting`。
5. **Face SDF 着色器补丁** (`shaders/face-sdf-shader.ts`)：`injectFaceSdfGlsl`、`patchMToonFaceSdfShader`、`patchVrmFaceMaterialsWithSdf`、`setFaceSdfTexture`、`syncFaceSdfFromHeadObject`。
6. **材质分类与 Profile 应用** (`materials/material-classifier.ts`)：`isMToonMaterial`、`isPbrMaterial`、`isUnlitMaterial`、`classifyMaterialKind`、`snapshotMToonMaterials`、`applyLookTuningToMToonSnapshots`、`applyVrmTextureAnisotropy`、`inspectModelMaterials`、`applyRenderingProfileToRoot`（硬约束：绝不向 `MToonMaterial` 写入 `roughness`/`metalness`）。
7. **后处理合成器** (`post/composer-pipeline.ts`)：`createLookDevComposerPipeline`（WebGL2 MSAA HalfFloat Target + `RenderPass` → `BloomGuardShader` → `UnrealBloomPass` → `VignetteShader` → `SMAAPass` → `CASSharpenShader` → `OutputPass`）。

### RenderingProfile v1.0 JSON Schema（对应 `packages/rendering-core/src/rendering-profile.ts`）

```json
{
  "version": "1.0",
  "name": "neeko-baseline",
  "renderer": {
    "toneMapping": "AgX",
    "exposure": 0.98,
    "maxDpr": 1.75,
    "msaaSamples": 4,
    "shadowMapSize": 4096
  },
  "lighting": {
    "keyLight": { "azimuthDeg": 36, "elevationDeg": 44, "intensity": 1.15, "colorHex": "#fff5e8" },
    "rimLight": { "intensity": 1.15, "colorHex": "#9e78ff" },
    "ambient": { "intensity": 0.72, "colorHex": "#f2d9f0" },
    "ibl": { "enabled": true, "intensity": 0.28 }
  },
  "postProcessing": {
    "bloom": { "enabled": true, "threshold": 1.8, "strength": 0.18, "radius": 0.34, "halfResolution": true },
    "bloomGuard": { "enabled": false, "maxLuminance": 0.92 },
    "vignette": { "enabled": true, "strength": 0.08 },
    "smaa": { "enabled": true },
    "cas": { "enabled": true, "sharpness": 0.22 }
  },
  "materialRules": {
    "shaderModel": "mtoon",
    "maxAnisotropy": 8,
    "celExtension": {
      "enabled": true,
      "useKeyFilter": true,
      "hairSpecScale": 1.0,
      "faceSdf": {
        "enabled": true,
        "softness": 0.075,
        "sssIntensity": 0.16,
        "shadowStrength": 0.85,
        "sssOuterHex": "#F5A66E",
        "sssInnerHex": "#F26B8A"
      }
    },
    "mtoonTuning": { "rimLightIntensity": 1, "shadeSoftnessOffset": 0 }
  }
}
```

---

## 4. `apps/rendering-lab` G0 MVP 说明 (`RENDERING_LAB_MVP`)

### 源码确认的事实
- **运行入口**：`pnpm --filter @neeko/rendering-lab dev`（Vite 默认端口 `5178`，静态资源目录复用 `../client/public`）。
- **9 个固定机位预设**（`apps/rendering-lab/src/camera-presets.ts`）：`front_full`、`face_closeup`、`left_45`、`right_45`、`left_side`、`right_side`、`back`、`hair_closeup`、`eye_closeup`，全部按归一化后的 `heightMeters` 与 `headY` 动态缩放并支持 FOV 距离补偿。
- **实时检视能力**（`App.tsx` + `LabViewport.tsx`）：
  - 默认加载 `/models/neeko.vrm` 并支持本地拖拽/选择任意 `.vrm` 对比；
  - 视口切换：`desktop` 全宽与 `mobile_390x844` 移动端仿真框；
  - 实时遥测：FPS、Draw Calls、Triangles（经由 `gl.info.autoReset = false` 诚实累计）；
  - 材质与结构检视（G2 已升级）：Material Inspector 将 35 个运行时槽位按材质名合并为 18 行，展示贴图槽、`s/t/g` 参数、worldCoordinates 描边 mm、`2S/NRM/MC/OL` 特性与 tooltip；Texture Inspector 列出 14 张贴图（12 内嵌 + 2 旁挂）的缩略图、槽位/材质数、尺寸、sRGB/Linear、来源；
  - 表情权重滑块与 Profile JSON 导入/导出；
  - G2 新增：姿态 T-Pose ↔ 放松站姿 + 头部左右/俯仰控制、本地灯光预设保存/加载、本地 Profile 槽位与基线 diff、Before(A) ↔ After(B) 开关对比与参数差异列表。

### G1 增补（2026-12-14 已核验）
- **特写机位修正**：`camera-presets.ts` 中 `hair` 目标点改为 `min(height, headY + height*0.035) + 0.005`（不再高于头顶），`eye` 目标点改为 `headY + 0.002`（眼睛中心≈头骨高度），对应 `camera-presets.test.ts` 新增锚点断言；修复后 `hair_closeup` 头顶留白由 ~37% 降到约 22%，`eye_closeup` 双眼回到画面中心。
- **自动化 QA 地基**：`scripts/rendering-lab/qa-capture.mjs`（Chrome headless + CDP，零 npm 依赖）可自动切换机位/表情/灯光/视图/移动端参考框并导出 Canvas 无损 PNG + `manifest.json`（含 FPS/DC/Tris 与控件状态、运行时错误计数）；`scripts/rendering-lab/qa-analyze.py` 生成区域 RGB/过曝/亮斑/像素差指标。当前 16 例基线见 `docs/rendering/evidence/qa_g1/`。
- **视口说明**：`390×844 竖屏` 是 Lab 内的预览画框按钮（`frameMode`），不是浏览器视口缩放；移动端 QA 用例通过该按钮采集（canvas 386×840）。

### G2 增补（2026-12-14 已核验）
- **新增 Lab 模块**：`material-inspector.ts`（去重/参数摘要/Profile 叶子级 diff）、`texture-inspector.ts`（运行时贴图去重与缩略图）、`lab-presets.ts`（localStorage 灯光预设/Profile 槽位解析与校验）；`pose-presets.ts` 下沉到 `@neeko/vrm-adapter`（子路径导出 `@neeko/vrm-adapter/pose-presets`，`apps/client/src/engine/gesture-engine.ts` 改为复用同一旋转表，行为不变）。
- **QA 扩展**：`qa-capture.mjs` 23 例（16 基线 + 7 个放松站姿/头部转角）；`qa-gate.mjs` 阈值门禁 + 根 `qa:gate` 脚本；新基线 `evidence/qa_g2/`。
- **G2 实测结论**：放松站姿下袖带/臀侧飘带自然垂落、`*_CharakitEnd` 飘带不再横穿尾巴；`relaxed_left_45` 中橙色尾部仍从外套下摆侧面穿出（尾部-外套穿插未完全解决，留 G3/G4）。

### G3 增补（2026-12-14 进行中）
- `RenderingProfile.materialRules.celExtension.hairSpecScale`（0..2，可选默认 1）已落地；Lab「头发高光强度」滑块读写该字段；候选 Profile `docs/rendering/profiles/neeko-g3-hair-spec-off.profile.json`（`hairSpecScale: 0`）；`qa_g3` 27 例基线 + `qa-gate` 对 `qa_g2` PASS（23 例 0 失败 1 警告）。详见 [`G3_HAIR_HIGHLIGHT_AB.md`](./G3_HAIR_HIGHLIGHT_AB.md)。

### 剩余工具路线（G3+，[建议]）
1. **G3 需要**：Hair Shader / Face Shadow Lab（高光与阴影参数开关、贴图槽 A/B）；GPU 性能面板（帧耗时分解，仅观测）；空场景背景板/头发掩膜口径修正。
2. **P2（按需）**：Eye Shader Lab、Shader Playground、双模型/双 Profile 全屏分屏（当前 A/B 为开关式切换）、SSIM 阈值与 CI 阻断接线、移动真机截图。

---

## 5. 无损抽离与回归路线图 (`EXTRACTION_ROADMAP`)

### 源码确认的事实（G0 三个切片）
1. **Slice 1**：建立 `packages/rendering-core` 与 `packages/vrm-adapter` 并补齐核心单元测试（Profile 校验、材质分类、着色器补丁、VRM 规范化与释放）。
2. **Slice 2**：建立独立 `apps/rendering-lab` MVP 与机位预设单测。
3. **Slice 3（当前切片）**：`apps/client` 7 处渲染模块薄适配接入 + `vite.config.ts` `dedupe` + `tests/architecture/invariants.test.ts` 注册 + `docs/rendering/` 架构文档落盘。

### 命令验证的事实
- `apps/client` 所有原有导出符号名与类型签名 100% 保留，既有单测（含 `vrm-loader-optimization.test.ts`、`desktop-cel-shader.test.ts`、`face-sdf-shader.test.ts`、`ktx2-loader.test.ts`、`lookdev-qa.test.ts`）无需改写调用方即可通过。
- 副本 worktree（基于 `main@4deb840`）复跑：`pnpm typecheck` 通过；`pnpm test` 122 文件 / 756 用例全过；`pnpm --filter @neeko/client build`（767 ms）与 `pnpm --filter @neeko/rendering-lab build`（625 ms）通过；`scripts/__tests__/audit-vrm.test.ts` 新增通过。

### 与用户原始架构边界的对照（G1 核对）
- 用户五域（Neeko Application / VRM Adapter / Character Rendering Core / Rendering Lab / Asset Pipeline）与当前拆分一致；离线资产域 `scripts/audit-vrm.mjs`、`scripts/rendering-lab/*`、`scripts/slim-neeko-vrm.mjs`、`scripts/blender/*` 属于 Asset Pipeline / 研发工装，不进入运行时 bundle。
- Charakuru / Tripo 仅作为离线生产链路存在（见 `ASSET_PROVENANCE_AND_AUDIT.md`），运行时代码无任何对它们的依赖（[源码] `invariants.test.ts` 校验禁止 AI SDK 清单）。
