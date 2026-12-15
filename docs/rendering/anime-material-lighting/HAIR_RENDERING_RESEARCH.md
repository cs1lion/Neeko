# Neeko Rendering Lab — 二次元头发渲染专项研究（HAIR_RENDERING_RESEARCH）

> **会话编号**：`GB-CD2A-9F6E-B0DA`  
> **基准资产**：`apps/client/public/models/neeko.vrm`（42,350,076 B，SHA-256 `2af07c6ec1a8f1a0fe1d5d3969bd6dbc9f6852adb095077f55f50d835fe33abe`）  
> **隔离实验台**：`apps/rendering-lab/experiments/anime-material-lab/`  
> **量化证据集**：`docs/rendering/evidence/anime_material_lab/matrix_v1/`（229 张真实 `neeko.vrm` 截图 + 10 视角精确角色 ID 蒙版）  
> **证据分级约定**：`[资产]` 资产二进制解析结果；`[源码]` 仓库代码静态核验；`[实测]` `matrix_v1` 真实渲染量化与视觉检验；`[已核验]` 经实验与源码交叉确认的结论；`[实验观察]` 当前单模型/单场景下的实验现象；`[推断]` 理论推导或跨风格推演；`[待确认]` 尚未验证、需主线联调或人工审阅项。

---

## 1. 现状审计：Neeko 当前 VRM 头发几何、法线与贴图基线

### 1.1 几何与拓扑结构 `[资产]` `[已核验]`
对 `neeko.vrm` 进行 glTF 二进制结构与连通分量审计（`asset_audit.json`），核验结论如下：
- **网格与面数**：头发由主发 `Hair`（8,510 tris）与物理发束 `Spring_01_hair`（24,893 tris）共同构成，总计 **33,403 tris**（占全角色 83,959 tris 的 39.8%），绑定 5 条 SpringBone 链、20 根骨骼。
- **实体发束而非透明发片**：全网格由 **56 个焊接连通分量**构成（11 个闭合几何体 + 45 个开放壳体），**不存在透明插片（Alpha Card）**；全模型 18/18 个 MToon 材质均为 `OPAQUE` 且 `doubleSided: true`。
  - **已验证结论**：当前模型**不存在**透明发片导致的深度排序错误、Alpha-to-Coverage 锯齿或穿帮问题；但开放发束末端背面依赖双面法线翻转，需确保高光计算对 `gl_FrontFacing` 安全。
- **缺失顶点属性**：全模型 **0 `TANGENT`**、**0 `TEXCOORD_1`**、**0 `COLOR_0`**。
  - **关键约束**：无法直接依赖顶点切线（Vertex Tangent）或顶点色（Vertex Color）做发束 AO / 发梢渐变 / Kajiya-Kay 切线，必须在片段着色器内使用 `dFdx/dFdy` 构造切线基（`cotangentFrame`），并配合 UV 空间侧车贴图（Flow Map + Strand Mask）提供发束方向与层次信息。

### 1.2 UV 布局、图集耦合与现有高光贴图诊断 `[资产]` `[源码]` `[已核验]`
- **图集共享风险**：材质 `Neeko_Hair_00_HAIR` 与头饰宝石 `Neeko_Crystal_Clip`（1,592 tris）**共享同一套 2K Hair Desktop / Shade / 1K Normal 图集**（Hair 占 UV 面积 68.80%，Crystal 占 0.487%）。通过将 Crystal 网格 UV 投影至贴图空间，已实证确认 glTF UV 遵循 **V 向下（`flipY = false`）** 约定。
- **原发色统计**：Hair Base 贴图 sRGB 均值 `(21.04, 30.22, 68.81)`（深钴蓝，亮度均值 `0.1218`），Shade 贴图亮度均值 `0.0480`（深靛蓝，对比度 2.54×）。
- **现有高光贴图问题定位**：当前 `DesktopCel` 生产侧车贴图 `neeko_hair_spec_mask.png`（SHA-256 `e6efc14e25399a26`）亮度均值 `0.2682`，`>0.5` 像素仅占 5.56%，`>0.7` 仅占 1.89%；与 Base 亮度相关性仅 `r = 0.2975`，与 Shade 亮度相关性 `r = 0.6102`。
  - **已验证结论**：现有 `neeko_hair_spec_mask.png` 本质上是贴在 UV 暗部/烘焙阴影附近的稀疏斑块，**与 3D 发束走向脱耦**。在 `baseline` 基线渲染中，配合各向同性 Blinn-Phong 高光，表现为“固定在贴图上的灰白硬斑”，而不是随视角与发束流动的二次元光带。
- **贴图过滤与 Mipmap**：glTF 中 Shade 与 Normal 贴图使用 Sampler 1（`minFilter = 9729`，无 Mipmap），在远景发丝密集区可能引入轻微高频闪烁（已在实验台 `anisotropy` 测试中验证各向异性过滤 `8×` 的改善）。

### 1.3 确定性侧车贴图构建（无需改 VRM 模型） `[已核验]`
在不修改 `neeko.vrm` 的前提下，实验台通过 `scripts/build-hair-maps.py` 从 Hair Base + Normal 贴图确定性烘焙出两张 1024² 侧车贴图：
1. **`hair_flow_map.png`**（SHA-256 `1369bdaee19a9b14`，RGB）：RG 通道编码 glTF UV 空间的发束切线方向 `(du, dv)`，B 通道编码结构张量相干度（均值 `0.571`，中位数 `0.663`）；88.76% 有效像素位于水平 ±15° 内，邻域角度跳变均值 `0.088°`（P99 `1.285°`），方向场极其平滑连续。
2. **`hair_strand_mask.png`**（SHA-256 `2fcb27fddcc62554`，单通道 L）：均值 `0.203`，`>0.5` 占 15.34%，`>0.7` 占 9.56%；与 Base 亮度相关性达 `r = 0.9083`（Shade `r = 0.8304`，与旧 spec mask 仅 `r = 0.2396`），且 **Crystal UV 孤岛已显式清零**，确保与头饰零串扰。

---

## 2. 二次元头发高光方案深度对比与实测结论

在 `matrix_v1` Suite B 中，固定相机、姿势、AgX 0.98 色彩管理与基线灯光，对 6 种头发方案在 `hair_macro`、`three_quarter`、`front_bust`、`side_left`、`back_bust` 等多视角下完成了同条件 A/B 实测：

| 方案 ID | 技术路线 | `hair_macro` Y / NB% / Sat / Clip% | `three_quarter` Y / NB% / Sat / Hue° | 与基线 ΔRGB（`hair_macro`） | 核心视觉与量化结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `baseline` | 现生产 `DesktopCel`（稀疏 spec mask + 各向同性高光） | `0.1460` / `4.9%` / `0.739` / `0.00%` | `0.1504` / `5.0%` / `0.743` / `227.8°` | 0.00 | `[实测]` 存在局部灰白斑块，高光与发束方向脱耦 |
| `hair__off` | 关闭旧贴图高光（纯洁净 MToon 基线） | `0.1220` / `1.2%` / `0.782` / `0.00%` | `0.1330` / `2.1%` / `0.779` / `227.4°` | 6.26（17.5% px） | `[实测]` 彻底消除灰白硬斑，发色最深沉纯净，适合作为 **P0 洁净基线** |
| `hair__pbr_reference` | 替换标准 Three.js `MeshStandardMaterial` PBR | `0.4317` / `43.1%` / `0.301` / **`0.95%`** | `0.4581` / `51.8%` / `0.275` / `224.1°` | 82.4+ | `[实测]` **彻底否决**：`front_bust` 亮度飙至 `0.6184`、NB **95.9%**、过曝 **3.02%**，呈现严重油腻塑料感与泛灰脱色 |
| `hair__art_mask` | 基于新 `hair_strand_mask` 的艺术化遮罩高光 | `0.2098` / `6.2%` / `0.554` / `0.00%` | `0.1967` / `5.6%` / `0.616` / `228.5°` | 17.59（70.4% px） | `[实测]` 无 Flow Map 时的安全降级方案，但发束方向流动感弱于各向异性方案 |
| `hair__flow_single` | 单层 Kajiya-Kay + `hair_flow_map`（UV 切线重构） | `0.1790` / `5.5%` / `0.669` / `0.00%` | `0.1634` / `5.3%` / `0.717` / `228.3°` | 14.57（35.7% px） | `[实测]` **最克制干净的定向光带**：沿发束走向形成连续窄光带，发色饱和度保持 `0.717`，全视角 0% 过曝 |
| `hair__flow_dual` | 双层 Kajiya-Kay（主冷白光带 + 次级暖粉移位光带） | `0.2124` / `6.9%` / `0.548` / `0.00%` | `0.1849` / `7.4%` / `0.637` / `231.5°` | 21.8+ | `[实测]` 出现明确的双层高光层次，色相从 `227.8°` 微移至 `231.5°`（暖紫红次高光），0% 过曝 |
| `hair__flow_dual_color` | 双层 Kajiya-Kay + 受光/背光色相偏移 + 边缘透光 | `0.2343` / `10.4%` / `0.508` / `0.00%` | `0.1999` / `10.5%` / `0.610` / `231.8°` | 26.4+ | `[实测]` **发束层次与通透感最强**，背光 `three_quarter` 仍保持 `span 0.5103 / sat 0.763`；但与 `layered_v1` 主光 `+15%` 叠加时需回调强度 20–25% 以防正面近白色占比偏高 |

> **关键发现（实验观察与已验证结论区分）**：
> - `[已核验]` **为什么标准 PBR 在二次元头发上必然失败**：`MeshStandardMaterial` 会接收全向 `RoomEnvironment` IBL 与宽广 GGX 镜面波瓣，将深蓝底色（luma 0.1218）抬升 3.5–5 倍（`front_bust` NB 95.9%），直接破坏二次元明暗分区与发色纯度。
> - `[已核验]` **MToon 内置高光/MatCap 的局限**：Neeko VRM 含 0 张 MatCap，且 MToon 原生不提供沿切线拉伸的各向异性双波瓣；若仅使用视角空间球形 MatCap，旋转头或相机时高光不会跟随发束物理走向。
> - `[实验观察]` **联调耦合注意**：单独测试 `flow_dual_color` 时正面 `front_bust` NB 为 `13.2%`（克制）；当与 `layered_v1`（Key 光 `+15%`）合入 `combined__v1` 后，`front_bust` 头发 NB 升至 `19.3%`（Y `0.2735`）。生产集成时应将 `flow_dual_color` 主/次高光强度按 `0.75×` 标定，使组合状态下正面 NB 稳定控制在 `≤ 12%`。

---

## 3. 头发色彩层次与发束空间层次机制

### 3.1 拒绝“黑阴影 + 白高光”的色彩偏移模型 `[已核验]` `[推断]`
在 `lab-shader.ts`（`flow_dual_color`）中实现的二次元头发色彩分层结构如下：
1. **基础发色与明暗色相偏移**：
   - **受光面**：在深钴蓝基色上向青蓝方向微调并适度提升饱和度，避免发灰。
   - **背光/阴影面**：不向纯黑衰减，而是通过 `shadeColor` 偏移向深靛紫（Hue 略向长波偏移 + 保持高饱和度），维持“阴影干净且有色相”的二次元画风。
2. **双层高光色彩分离（Dual Specular Tint）**：
   - **主高光（Primary Lobe，窄且偏上移）**：冷冰蓝白（带轻微青白倾向），负责刻画发束表面清晰的光带形状。
   - **次级高光（Secondary Lobe，宽且沿切线反向偏移 `shift2`）**：暖紫粉色（实测使整体头发平均色相由 `227.8°` 柔和移至 `231.5°–231.8°`），模拟发丝内部多次散射后的色彩溢出，显著消除“单调白条”的塑料感。
3. **边缘轮廓与背光透光（Rim / Backlit Translucency）**：
   - 结合 `pow(1.0 - NdotV, rimPower)` 与主光背向因子 `smoothstep(-0.2, 0.8, -NdotL)` 门控，**只在逆光/侧逆光边缘触发**，避免在正面形成一圈均匀发亮的“霓虹描边”。实测背光视角下 `flow_dual_color` 将头发亮度跨度拉宽至 `0.5103` 且保持 `0.763` 高饱和。

### 3.2 发束间遮蔽、刘海投影与接触关系 `[资产]` `[源码]` `[待确认]`
- **发束交叠与发梢层次**：依赖 `hair_strand_mask` 中的高频发丝明暗权重调制高光强度与次级阴影深度；发梢开放壳体的微弱背光透射可在 `backlit` 视角提供通透边缘。
- **刘海对额头/面部投影的现状差距 `[源码]` `[待确认]`**：
  - 当前实验台 `scene-lab.ts` **未开启角色自身 Shadow Caster**（`rawShadow = 1.0`），因此 `matrix_v1` 未包含刘海在额头上的实时阴影投影。
  - 在生产客户端 `apps/client/src/components/VrmAvatar.tsx` 中，非描边网格均开启了 `castShadow / receiveShadow`，但 `DesktopCel` 的 Skin Profile 在进入 FaceSDF（85% 覆盖权重）之前会将硬件阴影衰减至 **32%**。
  - **待验证问题 `[待确认]`**：主线合并前，必须在生产客户端或开启 Shadow Map 的 Lab 分支中验证“刘海实时投射到额头”的软阴影偏移（`shadowBias / normalBias`）与 FaceSDF 85% 权重的叠加效果，防止出现阴影锯齿或刘海下黑块。

---

## 4. GLSL 核心原型摘要（基于 MToon `onBeforeCompile`） `[源码]` `[已核验]`

实验台 `apps/rendering-lab/experiments/anime-material-lab/src/lab-shader.ts` 验证了零额外 Draw Call（始终保持 **61 DC / 167,293 tris**）的 MToon 注入架构：

```glsl
// 1. 屏幕空间微分为无 TANGENT 顶点属性构造正交切线基
mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
  vec3 dp1 = dFdx(p);
  vec3 dp2 = dFdy(p);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-6);
  return mat3(T * invmax, B * invmax, N);
}

// 2. Kajiya-Kay 沿法线偏移切线并计算各向异性波瓣
vec3 shiftTangent(vec3 T, vec3 N, float shift) {
  return normalize(T + N * shift);
}

float strandSpecular(vec3 T, vec3 V, vec3 L, float exponent) {
  vec3 H = normalize(L + V);
  float dotTH = dot(T, H);
  float sinTH = sqrt(max(0.0, 1.0 - dotTH * dotTH));
  float dirAtten = smoothstep(-1.0, 0.0, dotTH);
  return dirAtten * pow(sinTH, exponent);
}
```

- **性能与兼容性实测**：注入后 229 次 headless 渲染 `consoleErrors = 0`、`injectionFailures = 0`，Draw Call 与顶点数零增加，完全兼容 VRM SpringBone 蒙皮变形（`dFdx/dFdy` 自动跟随蒙皮后世界/视图空间位置 `vViewPosition`）、Expression 与 LookAt。

---

## 5. 头发专项技术 8 问评估表

| 技术方案 | 1. 解决的视觉问题 | 2. 依赖的数据/贴图/Shader | 3. Neeko 当前是否具备条件 | 4. Three.js + VRM 实现方式 | 5. 是否需要自定义 Shader | 6. 性能与兼容性 | 7. A/B 判据 | 8. 是否进入生产 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **关闭旧高光 (`hair__off`)** | 消除旧稀疏贴图导致的灰白塑料硬斑 | 仅需调整现有 `DesktopCel` uniform | **完全具备** `[源码]` | 将现有 hair specular 强度置 0 | 否（复用现有） | 负开销（减少计算），100% 兼容 | `hair_macro` NB 降、饱和度升、无硬斑 | **P0 立即进入**（作为安全降级开关与洁净基线） |
| **标准 PBR 替换 (`pbr_reference`)** | 尝试用物理高光替代卡通高光 | `MeshStandardMaterial` + IBL | 具备但风格冲突 | 替换头发材质实例 | 否 | 略增 PBR/IBL 开销；破坏二次元画风 | `front_bust` NB 95.9%、过曝 3.02% | **否决（禁止进入）** `[已核验]` |
| **发丝遮罩高光 (`art_mask`)** | 替代与发束脱耦的旧高光贴图 | 1 张 1024² `hair_strand_mask.png` | **完全具备** `[资产]` | 替换侧车 mask 贴图并微调 Blinn 宽度 | 仅轻度改参数 | +1 张 1K 单通道采样，~0.1ms，兼容低端机 | 相对 baseline 斑块感消失，0% 过曝 | **备选降级**（iGPU 极致省电或无 Flow Map 资产的回退档） |
| **单层各向异性光带 (`flow_single`)** | 建立沿发束走向的定向光带，摆脱塑料圆斑 | `hair_flow_map.png` + `hair_strand_mask.png` + `cotangentFrame` | **完全具备** `[已核验]` | MToon `onBeforeCompile` 注入 Kajiya-Kay 单波瓣 | **是**（片段级注入） | +2 次 1K 采样 + 10 ALU，0 额外 DC，全兼容 SpringBone | `hair_macro` 出现连续沿发束窄光带，Sat≥0.66，0% Clip | **P1 推荐（轻量默认档）** |
| **双层各向异性 + 色彩分层 (`flow_dual_color`)** | 同时解决高光方向感、层次单调、发色偏平与背光不通透 | 同上 + 双波瓣偏移参数 + 受光/背光色相偏移 + 门控背光 Rim | **完全具备** `[已核验]` | MToon `onBeforeCompile` 注入双 Kajiya-Kay + 色彩分层 | **是**（片段级注入） | +2 次 1K 采样 + ~22 ALU，0 额外 DC，Tauri Desktop Tier-B 轻松承载 | 多视角光带稳定、次高光暖色相自然、与 `layered_v1` 联调后正面 NB≤12%、0% Clip | **P1 推荐（桌面高画质主推档，需将强度回调至 0.75×）** |
| **刘海额头实时投影** | 增强前发与额头空间立体关系 | Shadow Map + `VrmAvatar` cast/receive + Skin 衰减策略 | **部分具备**（客户端已开投影，Lab 未开） `[待确认]` | 校准定向光 Shadow Frustum/Bias 与 FaceSDF 融合权重 | 轻度调整阴影权重 | 受 Shadow Map 分辨率影响 | 额头投影柔和无锯齿、不破坏面部明快感 | **条件进入（需主线客户端实测校准）** `[待确认]` |
