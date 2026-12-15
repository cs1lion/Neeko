# G6：Unity 6 URP 同模型对照原型与引擎选型评估报告

> **结论（先说人话）**：**现阶段不迁移 Unity**，继续使用 **Three.js + `@neeko/rendering-core`（G4/G5 管线）** 作为 Neeko Web/移动端正式渲染底座。同模型实测表明：Unity 6 URP 凭硬件 `4×MSAA + SMAA High` 在头发与轮廓抗锯齿及原生 DX12 GPU 帧耗（`1.071 ms`）上确有优势，但原生 `MToon10` 开箱缺乏我们 G4 已落地的刘海遮罩/FaceShadow（侧光扫脸变化幅度 `4.504` vs Three.js G4 `9.902`）与定制虹膜高光；且在浏览器端迁移 Unity WebGL 会带来 KTX2 兼容（当前 PNG 模型 `41.72 MiB` vs KTX2 `25.04 MiB`）、React/WS 桥接与移动端首屏包体/内存的额外成本，**现实收益不足以覆盖迁移代价**。
> **事实分级说明**：本文数据全部来自本分支实测输出（`docs/rendering/evidence/qa_g6_unity_urp/unity-metrics.json`、`docs/rendering/evidence/qa_g4_anime/metrics.json`、`scripts/rendering-lab/qa-analyze.py` 同口径像素对比、以及 `experiments/unity-urp-eval/Logs/Editor.log`），未测项如实标明限制，不做推算补齐。

---

## 一、背景（Background）

1. **前置基线继承**：
   - **G3** 完成 `neeko_g3_matid_v1.vrm` 材质 ID 分离与 MatCap 分层。
   - **G4** 构建 `assets/derived/neeko_g4_v1/neeko_g4_v1.vrm`（`26,260,136 B` / `25.04 MiB`，KTX2 压缩），修复袖口飘带悬浮与尾巴穿外套问题，拆出 `Neeko_Eye_Iris`/`Eye_Cornea`/`Neeko_Hair_Bangs`（保留 38 个形态键），烘焙 `neeko_g4_face_shadow_mask.png`，并落地 `eye-shader.ts`、`face-sdf-shader.ts` v2 与 `NEEKO_G4_ANIME_PROFILE`（见 [`G4_IMPLEMENTATION_REPORT.md`](./G4_IMPLEMENTATION_REPORT.md)）。
   - **G5** 将 G4 模型与 `g4_anime` Profile 集成至 `apps/client` Cyber-Cream Loft 默认管线，并保留 `?profile=baseline&model=legacy` 无损回滚（见 [`G5_PRODUCTION_INTEGRATION_REPORT.md`](./G5_PRODUCTION_INTEGRATION_REPORT.md)）。
2. **G6 目标**：按 [`IMPLEMENTATION_AND_UNITY_EVAL.md`](./IMPLEMENTATION_AND_UNITY_EVAL.md) §3 门禁，在隔离目录 `experiments/unity-urp-eval/` 使用 **Unity `6000.6.11f1` + URP `17.6.0` + `UniVRM v0.131.5`** 加载完全同构的 G4 模型（`neeko_g4_v1_png.vrm`），复现 `NEEKO_G4_ANIME_PROFILE` 的 3 点光照、ACES 色调映射与 13 组 QA 机位，输出四维量化选型结论。
3. **明确不改什么**：**不修改** `apps/client`、`packages/rendering-core` 生产代码，不覆盖 `apps/client/public/models/neeko.vrm` 与主工作区 `main`。

---

## 二、原理（Technical Principles）

### 2.1 坐标系与朝向差异（UniVRM 1.0 vs `@pixiv/three-vrm`）
- **实测现象**：G6 首轮截图将 `headBone.forward.z < -0.2f` 当作背面判定，结果翻转了方向，导致 `front_full` 拍成背面、冷蓝轮廓光（`#9fc2ff`）打在正脸上造成皮肤发冷发灰。
- **原理根因**：在 `neeko_g4_v1_png.vrm` 导入 Unity（左手系）后，模型脸部实际朝向 **`+Z`**，而 Blender/UniVRM 导出的 `HumanBodyBones.Head` 局部骨骼前向轴朝向 `-Z`（`ControlRigGenerationOption.None` 保留了骨骼局部轴差异）。同时 glTF 右手系 `+X` 经 UniVRM 取反后，在相机位于 `(0, y, +dist)` 朝 `-Z` 观察时，屏幕左侧为 `+X`、屏幕右侧为 `-X`。因此相机与三点光在 Unity 需使用 `forwardSign = +1f` 与 `xSign = -1f`，才能与 Three.js `camera-presets.ts` 保持 1:1 左右方位与受光一致。

### 2.2 URP 原生 `MToon10` vs Three.js G4 定制二次元 Shader
- **Face Shadow & 刘海投影**：Unity URP 原生 `VRM10/Universal Render Pipeline/MToon10` 仅依赖主方向光 N·L 阴影阶梯与真实 ShadowMap；由于 Neeko 刘海为薄双面发片，在 URP `shadowBias` / ShadowMap 纹素密度下无法在额头投出稳定干净的动画风刘海阴影。Three.js G4 则通过 `face-sdf-shader.ts` v2 注入 `uFaceShadowMask`（`neeko_g4_face_shadow_mask.png`）与 `BangShadow` 偏移逻辑，使额头与颧骨明暗边界可随主光方位精确雕琢。
- **肤色与色调映射**：Unity `PC_RPAsset` 在 `ToneMappingMode.ACES` + `RenderSettings.ambientLight`（线性平铺 `#f2eeff × 0.42`）下整体抬高了皮肤亮部亮度（`skinRGB = [171.66, 157.94, 153.09]`）；Three.js G4 经过 `HemisphereLight` 天地色差与 `face-sdf` 暖色阶梯校准后，肤色更温润饱满（`[140.79, 119.68, 114.96]`），两者红通道截顶率均控制为 `0.0%`。
- **硬件抗锯齿（MSAA + SMAA）vs WebGL 管线**：Unity DX12 运行在 `4×MSAA + SMAA High`，细发丝与黑色描边轮廓的抗锯齿平滑度明显优于无头 WebGL 默认渲染；但该差距属于渲染管线后处理/MSAA 配置差异，而非不可在 Three.js 侧继续优化的引擎天花板问题。

### 2.3 EditMode 表情系统与资产压缩差异
- **EditMode 表情限制**：在 Unity EditMode 调用 `Vrm10Instance.Runtime.Expression.SetWeight(...)` + `Runtime.Process()` 时，UniVRM 输出警告 `Vrm10Runtime expects runtime behaviour.`，BlendShape 权重不会在非 PlayMode 下即时生效（导致 `expr_happy`/`expr_blink` 与 `face_closeup` 像素差为 `0.0%`）；而 Three.js `@pixiv/three-vrm` 的 `expressionManager.setValue() + update()` 无状态依赖，在 Lab 截图工具与 Web UI 中可即时刷新。
- **贴图压缩与 Triangle 口径**：Three.js 生产管线已使用 KTX2/BasisU（`neeko_g4_v1.vrm`，`25.04 MiB`）；原生 UniVRM 不带 KTX2 解码扩展时需使用无损 PNG 孪生模型（`neeko_g4_v1_png.vrm`，`41.72 MiB`，体积 `+66.6%`）。几何面上 Unity 报 `modelTriangles = 84,243`（单遍原始三角面），Three.js `qa_g4_anime` 报 `tris = "167,293"`（因 MToon 背面挤出描边 Pass 与地面网格计入总提交三角面）。

---

## 三、方案对比与四维评估（Options & 4-Dimension Gate）

### 3.1 方案对比

| 方案 | 核心做法 | 优点 | 缺点与代价 |
| :--- | :--- | :--- | :--- |
| **方案 A（推荐）**：生产保留 Three.js，Unity 留作离线 Lookdev 参照 | 生产端继续迭代 `@neeko/rendering-core`（G4/G5）；`experiments/unity-urp-eval/` 保留作为未来桌面/原生客户端参考基座 | 零迁移风险；复用 React + R3F + WS + KTX2（`25.04 MiB`）；Face/Eye Shader 成果不丢失 | 浏览器端发丝超细边缘抗锯齿仍需关注 DPR / TAA 或 SMAA 预算 |
| **方案 B**：全量迁移至 Unity 6 URP（WebGL 或原生套壳） | 将 `apps/client` 角色视图重写为 Unity URP 工程并通过 WebGL/原生桥接接入业务 | 原生 DX12/Metal 帧耗极低（`1.071 ms`）、MSAA+SMAA 边缘锐利平滑 | 需在 Unity HLSL/ShaderGraph 重建 FaceShadowMask/BangShadow/EyeShader；Unity WebGL 首屏 WASM+PNG 加载体积翻倍、移动端 Safari 内存压力大、与 React/Voice 双向状态桥接重 |

### 3.2 四维同模型实测对照表（`neeko_g4_v1` 同模型 · `1080×852`）

| 评估维度 | Three.js G4/G5（`qa_g4_anime` / WebGL2） | Unity 6 URP（`qa_g6_unity_urp` / `6000.6.11f1` + `MToon10`） | 实测差距与结论 |
| :--- | :--- | :--- | :--- |
| **1. 视觉质量（核心指标）** | • `face_closeup` 肤色：`[140.79, 119.68, 114.96]`（`0.0%` 截顶）<br>• 侧光扫脸（`neg60` vs `pos60`）：`meanAbsDiff = 9.902`，变化像素 `51.68%`（含刘海投影）<br>• `hair_closeup` 亮区占比：`6.28%`<br>• `expr_happy`/`expr_blink` 差异：`2.1%` / `2.32%`<br>• 定制 `EyeShader` 角膜层高光 | • `face_closeup` 肤色：`[171.66, 157.94, 153.09]`（`0.0%` 截顶，偏亮冷）<br>• 侧光扫脸（`neg60` vs `pos60`）：`meanAbsDiff = 4.504`，变化像素 `23.53%`（缺刘海投影）<br>• `hair_closeup` 亮区占比：`8.067%`<br>• EditMode 表情差异：`0.0%`（需 PlayMode）<br>• `4×MSAA + SMAA High` 边缘明显更顺滑 | Unity 在边缘抗锯齿胜出，但原生 `MToon10` 缺少 G4 定制人脸阴影雕琢与眼部层，**画质表现不增反降（需二次开发 HLSL 才能追平）** |
| **2. GPU 性能与资产占用** | • 无头 SwiftShader 软渲染：`96–112 FPS`（`~8.9–10.4 ms/帧`）<br>• `DC = 65`（移动端档 `48`），`tris = 167,293`<br>• 模型体积：**`25.04 MiB`（KTX2）** | • 本地 DX12 GPU 离屏：`avgFrameMs = 1.071 ms`（`0.772–1.730 ms`）<br>• 冷加载：`952.77 ms`；`8` Renderer / `21` 材质 / `84,243` 模型三角面<br>• 模型体积：**`41.72 MiB`（PNG）**<br>• 编辑器内存：`789.28 MB` alloc / `1771.20 MB` reserved<br>• 注：EditMode 离屏下 `UnityStats`/`ProfilerRecorder` 返回 `0` | Unity 原生桌面 GPU 帧耗极佳，但若部署 Web 需承担 `+66.6%` 贴图体积（未接 KTX2）与 Unity WebGL 引擎运行时体积 |
| **3. 开发与部署成本** | • 与 `apps/client`（React/R3F/WebSocket/Voice）同仓同语言（TS），`pnpm typecheck && pnpm test` 零跨端成本<br>• iOS/桌面浏览器直开 | • 需 Unity 授权体系（Windows MSIX Hub CLI 许可受限，`Unity.exe -batchmode` 返回 `EXIT=198`）<br>• 需 C#↔JS 通信桥、URP 定制 Pass 移植、独立 CI 打包管线 | 当前阶段投入产出比过低，违背“最小可用优先”原则 |
| **4. 架构可逆性** | • `RenderingProfile` 与 `@neeko/vrm-adapter` 已完全解耦 | • `experiments/unity-urp-eval/` 独立于主链路存在，不污染 Neeko 运行时 | 可逆性高；随时可复用 `experiments/unity-urp-eval/` 做原生端技术预研 |

> **跨引擎共同资产现象记录（用户实查复核）**：在 Unity `left_45.png` 与 Three.js `qa_g4_anime/left_45.png` 中，角色左腿外侧均存在一条垂直红线，经对照确认为 `neeko_g4_v1` 皮肤贴图自带的 UV 接缝/红晕溢出条纹，属于模型纹理资产层历史遗留，**非 Unity 或 Three.js 引擎渲染异常**。

---

## 四、施工内容与产物清单（Implementation & Artifacts）

1. **隔离原型工程**：[`experiments/unity-urp-eval/`](../../experiments/unity-urp-eval)
   - Unity `6000.6.11f1` + `URP 17.6.0`（`PC_RPAsset.asset` 启用 `4×MSAA`、`shadowDistance = 12f`、ACES Tonemapping、Bloom `threshold=1.8 / intensity=0.18 / scatter=0.34`、SMAA High）+ 本地解包 `Packages/com.vrmc.gltf` & `Packages/com.vrmc.vrm`（`v0.131.5`）。
   - 自动化评测脚本：[`NeekoG6Capture.cs`](../../experiments/unity-urp-eval/Assets/Editor/NeekoG6Capture.cs)（`forwardSign = +1f`, `xSign = -1f`，对应 `Neeko G6/Run URP Benchmark & Capture` 菜单与 `.autorun_g6` 自动触发）及 [`NeekoG6Eval.Editor.asmdef`](../../experiments/unity-urp-eval/Assets/Editor/NeekoG6Eval.Editor.asmdef)。
2. **无损对照模型**：`assets/derived/neeko_g4_v1/neeko_g4_v1_png.vrm`（`43,745,128 B`）→ 拷贝至 `experiments/unity-urp-eval/Assets/Models/neeko_g4_v1_png.vrm`。
3. **对照证据目录**：[`docs/rendering/evidence/qa_g6_unity_urp/`](./evidence/qa_g6_unity_urp)
   - `unity-metrics.json` + 13 张 `1080×852` PNG（`front_full`、`face_closeup`、`left_45`、`right_45`、`left_side`、`right_side`、`back`、`hair_closeup`、`eye_closeup`、`expr_happy`、`expr_blink`、`face_light_sweep_neg60`、`face_light_sweep_pos60`）。
4. **Git 边界**：`.gitignore` 已屏蔽 Unity `Library/`、`Temp/`、`Obj/`、`Logs/`、`UserSettings/`、`Packages/com.vrmc.*/`、`*.vrm` 与证据 PNG，仅留轻量源码、工程设置与评估文档入库。

---

## 五、验收与回滚（Verification & Rollback）

1. **实际核验结果**：
   - `Editor.log`（line 8828 / 8859）：`Materials=21, Renderers=8, Tris=84243, Shaders=[VRM10/Universal Render Pipeline/MToon10]`；`Completed 13 URP captures -> ... (avgFrameMs=1.07)`。
   - 人工目视检查全部正前方、45°、特写、扫光图，确认朝向、机位、三点光方向与 `qa_g4_anime` 对齐，且无材质丢失（0 粉色/洋红 Shader 错误）。
   - 已知实测局限（不遮掩）：① EditMode `Vrm10Runtime` 警告导致 `expr_happy`/`expr_blink` 未变形（`0.0%` 像素差）；② EditMode 离屏 `cam.Render()` 下 `UnityStats`/`ProfilerRecorder` 的 DrawCall/SetPass 字段记为 `0`（已用 `modelTriangles` 与实测 `frameMs` 补充说明）。
   - Monorepo 绿灯门禁（`pnpm typecheck && pnpm test`）于收口提交前全量复跑确认。
2. **回滚方案**：本原型完全隔离在 `experiments/unity-urp-eval/` 与 `docs/rendering/evidence/qa_g6_unity_urp/`，不参与 `pnpm build` 或生产部署；如需移除，直接删除 `experiments/unity-urp-eval/` 目录与 `.gitignore` 对应规则即可零副作用回滚。
