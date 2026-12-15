# 渲染管线审计、技术研究、QA 规范与工具链清单

> 覆盖主题：`RENDERING_PIPELINE_AUDIT` · `RENDERING_TECHNICAL_RESEARCH` · `RENDERING_QA_SPEC` · `TOOLING_REQUIREMENTS`
> 最近更新：2026-12-14（G1：补齐实测基线、技术原理、QA 自动化与工具实查）
> 事实分级：**[源码]** · **[已核验]** 本机命令/截图指标实测 · **[资产]** 资产检查 · **[推断]** · **[假设]** · **[建议]**

> 图号约定（与用户原始目标一致）：**图1 = 高质量二次元角色多角度设定图（目标参考）**；**图2 = Neeko 当前 Three.js 实际运行截图**。
> （纠偏：G0 版文档曾把二者写成“图1（当前）vs 图2（目标）”，方向相反，本次统一更正。）

---

## 1. 现有渲染管线审计与图1 vs 图2 差距（`RENDERING_PIPELINE_AUDIT`）

### 1.1 运行时事实 [源码]
- 基础材质：`@pixiv/three-vrm` `MToonMaterial`（18 个 GLB 材质，全 OPAQUE/doubleSided；其中 12 个材质定义带 worldCoordinates 描边，23 个 primitive 中有 17 个使用这些描边材质 → `three-vrm` 为每个描边 primitive 克隆 1 个 outline 材质，Three 内表现为 **18 个基础 MToon 材质 + 17 个 outline 克隆变体 = 35 个材质槽位**，与运行时面板 `MToon/PBR 35/0` 一致）。
- 着色器注入（`onBeforeCompile` + `customProgramCacheKey`，零额外 Draw Call）：
  - `DesktopCel`（`packages/rendering-core/src/shaders/desktop-cel-shader.ts`）：材质分类 Skin/Hair/Cloth/Metal/Crystal；主光过滤 `uCelUseKeyFilter`；间接光偏向 `shadeColor`；**Hair Profile** 使用 `uCelHeadUpWorld` 投影近似发丝方向 + `uHairSpecMask`（旁挂 1024²）驱动双 Kajiya-Kay 天使环（`ring1 = smoothstep(0.78,0.89,pow(sinTH1,52))*(0.40+0.60*maskVal)`，`ring2 = smoothstep(0.65,0.82,pow(sinTH2,22))*(0.22*maskVal)`）；**Cloth** 走边缘丝绒 sheen；Metal/Crystal 走风格化高光。
  - `FaceSDF`（`face-sdf-shader.ts`）：在 `getShading` 上叠加双通道 SDF 与暖琥珀/玫红 SSS 过渡带；`faceSdf.enabled` 默认 true。
- 后处理（`post/composer-pipeline.ts`）：WebGL2 MSAA(4) HalfFloat RT → RenderPass → BloomGuard → UnrealBloom(threshold 1.8 / radius 0.34 / strength 0.18, half-res) → Vignette(0.08) → SMAA → CAS(sharpness 0.22) → OutputPass（AgX，exposure 0.98）。DPR 上限 `maxDpr 1.75`，阴影贴图 4096。
- 灯光基线：主光 azimuth 36° / elevation 44° / intensity 1.15 `#fff5e8`；rim 1.15 `#9e78ff`；ambient 0.72 `#f2d9f0`；IBL 0.28（PMREM）。

### 1.2 G1 实测基线（`docs/rendering/evidence/qa_g1/`，headless Chrome 158，1440×900 视口 → canvas 1080×852）[已核验]
- 16 项 QA 用例采集：`DC 61`（移动端剪影 `DC 43`）、`Tris 167,293`（含 outline 后渲染三角）、headless `FPS 92–118`（中位 116；`eye_closeup` 92、`expr_blink` 112 为低值，其余桌面例 116–118）、**console error 0 / exception 0**（2 条既有 warning：`THREE.Clock` 弃用、`PCFSoftShadowMap` 回退）。
- 图像指标（`metrics.json` / `metrics.md`，脚本 `scripts/rendering-lab/qa-analyze.py`）：
  - **无过曝**：所有 16 例统计区 `clippedAnyChannelPct = 0.0%`、面部皮肤 `clippedRedPct = 0.0%`；复算全帧同样 **0 个 ≥250 截顶像素**（最大通道值 203）——当前基线**不存在过曝/红通道溢出**。
  - 面部皮肤固定框（face_closeup）：均值 RGB **127.2 / 113.8 / 113.4**（偏暖，R/G≈1.12），背景差分统计区 p95 亮度 0.575。
  - **固定 `hairCrown` 采样框中性亮斑像素占比**（luma>0.42 且饱和度<0.38；脚本对归一化固定矩形框内**全部像素**取均值，未做头发/前景语义分割，框内含背景、猫耳内毛与皮肤像素）：`face_closeup` 框 (0.30,0.12,0.70,0.38) 95,904 px 中 **8.79%**（其中 23.91% 像素位于背景差分掩膜之外）、`hair_closeup` 框 (0.20,0.25,0.80,0.68) 237,168 px 中 **6.41%**（53.7% 在掩膜之外）。它只能作为同机位“灰白油光斑块”的相对回归基线，**不能解读为纯头发区域高光占比**；G3 若要将其作门禁，需先改为头发掩膜口径。
  - 表情驱动：相对中性 face_closeup，happy 改变 1.21% 像素、blink 1.93%、mouth_aa 0.14%（口型变化很弱，可见但需口型区单独复验）；blink 使面部均值 RGB 升至 139.7/121.0/119.2（眼睑皮肤替换异色瞳区域）。
  - 主光方位扫掠：-60° 相对基线改变 27.14% 像素（meanAbsDiff 2.85），+60° 改变 10.53%（1.38），-60° vs +60° 改变 30.34%（3.22）——**方向光有效但面部明暗变化偏弱**（推测受 FaceSDF 覆盖与高 ambient/IBL 稀释，G3 用开关 A/B 验证）。
  - **口径警告**：`foregroundPct` / `foreground` 均值与 p95 / `bboxForegroundPct` 是“与左上角中位背景色 max-channel 差 >14”的**场景背景差分**统计，Loft 地面与背景光晕会并入（全部 16 例 bbox x=[0,100]；`mobile_390x844_silhouette` 报 63.72% 主要是地面），**不是角色掩膜**。引用时需带此限定；G2 用空场景背景板/剪影掩膜重算。

### 1.3 图1 vs 图2 差距根因矩阵（结合 G1 资产审计）
| 差距维度 | 图2 现象 | 已证实原因（证据） | 待验证/推断 |
| :--- | :--- | :--- | :--- |
| 头发材质 | 油腻、塑料感、白斑硬边 | 旁挂 mask 为随机亮块；DesktopCel 双天使环高次幂 + `headUp` 近似；hair albedo 本身无白斑（[资产]+[源码]） | 高光/参数/mask 贡献比例（G3 A/B） |
| 头发几何层次 | 发束融合成片、轮廓柔 | 全 OPAQUE doubleSided；前发 50 组件静态绑定 head、后发 87 组件在 Spring_01_hair 全双面渲染；无透眉层 | 是否需拆分/透明排序（G4 条件触发） |
| 外套/布料 | 三角刻面、塑胶平涂 | `upper_desktop_2048.png` 基色里直接烘焙了三角刻面与光照（[资产] 贴图直读） | 法线贴图 + 无 TANGENT 的放大比例（G3） |
| 轮廓/描边 | 部分边缘发糊、尾侧硬带 | 18 材质全 2S；12 个 outline（含头发/金属/水晶）宽 0.0006–0.0011；飘带/尾碎片问题 | 关 2S/调 outline 的分层收益（G3/G4） |
| 脸部阴影 | 平淡、光扫变化弱 | FaceSDF 默认开启 + ambient/IBL 占比较高；无独立 Face Shadow Mask/Shading Grade | MToon 参数 vs SDF 关闭对比（G2/G3） |
| 眼部 | 近景缺水润通透 | 眼睛为 Head 内松散组件 + Mat_Sclera/Mat_Pupil 纯色 MToon，无 Iris 凹面/Cornea 凸面层（[资产]） | 纯 Shader 视差能拉回多少（G4） |
| 清晰度 | 整体偏柔偏油 | DPR 上限 1.75；HalfFloat RT + SMAA + CAS 0.22；2048 贴图本身是绘画式笔触，非高锐度像素 | 区分“锐化不足”vs“贴图/几何本身柔”（G3 分辨率对照） |

### 1.4 MToon 与 PBR 工程边界 [源码]
`material-classifier.ts` 区分 mtoon/pbr/unlit/other；`applyRenderingProfileToRoot` 对 `MToonMaterial` 只写 MToon 参数（rim、shadingShift、shadingToony）并挂 DesktopCel/FaceSDF；`pbrOverrides`（envMapIntensity/roughness/metalness）严格跳过 MToon。**不得把 Roughness/Metalness 当 MToon 通用参数。**

---

## 2. 技术研究矩阵（`RENDERING_TECHNICAL_RESEARCH`）

### 2.1 原理澄清：五种“阴影/明暗控制”不是一回事
| 技术 | 作用层 | 本质 | 解决的问题 | 不解决 |
| :--- | :--- | :--- | :--- | :--- |
| **Shading Grade Texture** | MToon 材质内 | 一张 UV 采样灰度图偏移 `shadingShift`（Three 中接入 `shadingShiftTexture` 的 offset/scale 语义），逐像素平移明暗交界线 | 衣褶常暗、局部受光阈值微调、发束/布料层次 | 不表达头部转向后的几何阴影边界 |
| **Face Shadow Mask** | 面部专用控制贴图 | 在脸部 UV 上手工/程序标注“哪些区域允许投影、哪些区域屏蔽刘海/鼻影”（常配合光照方向偏移采样） | 刘海投影压额头、眼窝/鼻侧限制、表情穿帮区域限定 | 本身不计算真实遮挡；依赖 UV 与 UV 图集质量 |
| **Face SDF** | 面部专用阴影边界 | 以距离场/朝向着色贴图预编码不同水平光向下的“受光/阴影遮罩”或边界（本仓库 `neeko_face_sdf.png` 为 R/G 双通道 + 着色器混合），按光源方向在遮罩空间插值，得到干净的赛璐璐明暗切面 | 鼻影、脸颊阴影在转头时有稳定的弧形边界；不受网格法线噪声影响 | 不感知真实几何遮挡（刘海投下的影子仍靠 Shadow Map）；需要精校贴图与头骨坐标同步 |
| **Shadow Map** | 场景实时投影 | 从光源渲染深度，比较片元深度得到遮挡 | 真实投影（刘海/手臂投影到脸和身体） | 分辨率/偏置导致锯齿与自阴影；卡通脸常需限制权重或关闭 |
| **Normal Editing** | 几何受光方向 | 修改顶点/面角法线（或自定义法线），改变 `N·L` 分布 | 让脸部像椭球一样干净受光、减少三角面碎影，改善金属/头发高光形状 | 不改 albedo 烘焙阴影；对形变网格要保证 shape key 安全 |

### 2.2 14 项技术矩阵（优先级按用户原始清单）

| 优先级 | 技术 | 原理与解决的问题 | 资产要求 | Three.js / MToon 兼容 | 性能成本 | 需 Blender / 新贴图 / 自定义 Shader | 可量化验收指标 |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| P0 | **MToon 参数校准** | 调 `shadeColor/ shadeMultiplyTexture`、`shadingShift`、`shadingToony`、`giEqualization`、rim、outline，校准明暗交界与材质区分；先恢复“干净 MToon”再谈扩展 | 12 个带贴图材质具备 Shade 贴图，6 个纯色材质无（本资产满足现有范围） | Three VRM MToon 原生字段；`RenderingProfile` 已驱动部分 | 0 额外 DC，参数级 | 否 / 现有贴图 / 否 | 16 例 QA 截图指标：皮肤 RGB 落点、固定 `hairCrown` 框中性亮斑% 下降（G3 门禁前建议换头发掩膜口径）、光扫变化幅度提升；面部无碎影 |
| P0 | **Shading Grade Texture** | 见 §2.1；控制衣褶常暗、高光阈值偏移 | 需与现有 `UVMap` 对齐的灰度/通道贴图 | MToon 标准字段 `shadingShiftTexture`；当前 VRM 为 null | 每材质 1 次纹理采样（可并入遮罩） | 程序烘焙 + Krita 可 / 需新贴图 / 可选（MToon 原生足够） | 阴影区内 AO/常暗区域与预期贴合；衣摆/袖褶暗部层次截图 A/B 可见 |
| P1 | **Face Shadow Mask** | 见 §2.1；限制/引导面部投影与阴影区域（刘海压额、眼窝保留层次） | 需脸 UV 干净布局；当前 Head 与猫耳/口腔共用图集需确认脸部岛 | Three `ShadowMap` + MToon 的 `receiveShadow` 权重与采样遮罩；或着色器注入 | 1 次贴图采样 | Blender 出脸 UV/位置底图 + 手修 / 新贴图 / 小注入 | 光扫 ±60°、头部 ±30° 下无碎影；刘海投影可读且不压脏眼周 |
| P2 | **Face SDF** | 见 §2.1；现有 `FaceSDF` 已实现双通道+SSS，需精校而非先重写 | 旁挂 `neeko_face_sdf.png`（现 64.8 KB）；需与头骨坐标/头部旋转同步 | `face-sdf-shader.ts` 已有；关闭开关在 Profile | 低（1-2 次采样） | 程序生成 SDF + 校色 / 需更新贴图 / 已有注入 | face_closeup 与灯扫 ±60° 无接缝/跳变；与关闭 SDF 对比差异可解释 |
| P0 | **Shadow Map** | 真实投影；收紧角色阴影视锥、调 bias/normalBias/软硬件过滤（当前阴影 4096，PCFSoft 已回退 PCF） | 无需新贴图 | Three DirectionalLight shadow；当前 `faceReceiveShadow` 可配 | 阴影 pass 主要成本；只让必要 mesh castShadow | 否 / 否 / 否 | 阴影边缘无条纹/锯齿；阴影 pass 三角数受控（当前仅主线策略在 client，Lab 需核对） |
| P1 | **Hair Highlight Mask** | 控制发束高光区域与强度（旁挂 mask 已存在但为 AI/绘画亮块，导致斑块） | 发束 UV 区域清晰；当前 hair UV 图集可用 | `uHairSpecMask` 已采样（NoColorSpace） | 1 次采样 | 程序/手修 mask / 需重制 / 否 | 固定 `hairCrown` 采样框中亮斑% 下降（或头发掩膜口径下降）、高光沿发束方向连续；眼/发特写无硬边白块 |
| P2 | **Anisotropic Hair Shader** | 真正依靠发丝切线/流向的各向异性高光（Kajiya-Kay/双环）；现有 `headUp` 近似在丸子头/弯发上失真 | **需 TANGENT 或烘焙 Flow/Shift Map**（当前无） | Three 标准材质无内建；需自定义 GLSL 注入（已有 DesktopCel Hair Profile 原型） | 低（片元计算） | 是（导 TANGENT/烘 Flow）/ 需 Flow 贴图 / 是 | hair_closeup 天使环贴合发束走向，转头/摆动时环带稳定，无斑块 |
| P1 | **MatCap** | 视角空间环境球贴图模拟艺术化高光/环境反射（丝绸、金属、水晶） | 需要各材质 MatCap 贴图；**当前生产 VRM 0 张（lookdev_v3 曾有 4 张）** | MToon 原生 `matcapTexture`（VRMC_materials_mtoon） | 1 次采样 | 不需 Blender / 需 MatCap 贴图 / 否 | 金属/水晶/头发有独立材质反馈；MatCap 开启前后 A/B 截图差异可控 |
| P1 | **Normal Editing** | 平滑脸部/服装受光法线，消除碎面阴影；Shape-Key-Safe 传递 | 现有 `.blend` 可编辑，Head 38 个 shape keys（Basis + 37 个导出为 glTF morph target，其中 1 个未使用 `Basis.001` + 36 个 `EA_*`） | 写入 glTF NORMAL 即可 | 0 | **是** / 否 / 否 | 光扫 ±60° 脸部渐变连续，无三角碎影；37 个 glTF morph target（36 已绑定）完整 |
| P1 | **Eye Shader** | 虹膜视差、角膜独立高光、通透感 | 当前眼睛为单层松散组件+纯色 MToon；完整效果需拆 Iris/Cornea | 自定义着色器或材质分层 | 低 | 完整版需 Blender 拆层 / 可能需虹膜贴图 / 是 | eye_closeup 有视差与锐利角膜高光；LookAt 转动不穿帮 |
| P0 | **Color Management** | 输入贴图色彩空间（sRGB vs Non-Color）、`renderer.outputColorSpace = SRGB`、法线/遮罩 NoColorSpace、避免双重 gamma | 贴图用途标注（当前 Base/Shade sRGB、Normal/OutlineMask Non-Color 正确） | Three `colorSpace`；KHR 贴图 metadata | 0 | 否 / 否 / 否 | 皮肤/头发/布料灰度与色相在参考区间；无发灰/过饱和；BaseColor 贴图与渲染 RGB 对照可解释 |
| P0 | **Tone Mapping** | AgX 高光柔滚降、防截顶；Neutral/ACES 备选 | 无 | Three `AgXToneMapping` exposure 0.98 已接 | 0 | 否 / 否 / 否 | 高光 clipped% 保持 0；暗部不死黑；三档切换对照记录 |
| P0 | **Anti-aliasing** | 几何边缘抗锯齿：MSAA(4) HalfFloat RT + SMAA 后处理；FXAA/TAA 为备选（TAA 对卡通描边有拖影风险，谨慎） | 无 | 现有 composer MSAA4 + SMAAPass | MSAA 显存/带宽；移动端需评估 | 否 / 否 / 否 | 轮廓与睫毛边缘锯齿显著度（截图 2× 放大人工评 + 边缘梯度指标）；移动端 FPS 不降级 |
| P1 | **Post Processing** | BloomGuard + UnrealBloom(threshold 1.8) + Vignette + CAS(0.22)：只让真正 HDR 发光溢出，避免糊脸 | 需 HDR emissive 才触发 bloom | 已接 `composer-pipeline.ts` | 多 pass；half-res bloom 控成本 | 否 / 否 / 否 | 脸部无 bloom 泛光；夜景/高光件发光自然；CAS 不产生白边振铃 |

### 2.3 头发高光三条路线对比（不假设资产已具备各向异性条件）
| 路线 | 前置条件 | 能到达的效果 | 代价 | 推荐时机 |
| :--- | :--- | :--- | :--- | :--- |
| ① MToon 原生高光 + 参数/MatCap | 仅需现有贴图 + 可选 MatCap/高光遮罩 | 稳定、无斑块、较克制的天使环（MatCap 形式） | 最低；不依赖切线 | **G3 先做**（关闭/降权现有 DesktopCel 头发高光并 A/B） |
| ② 贴图驱动（重制 Hair Highlight/Spec Mask + Shading Grade/Flow Shift Map） | 与 hair UV 对位的控制贴图（Blender/程序 + Krita） | 可在头发上画出贴合发束/丸子走向的亮带，控制宽窄与断续 | 中；需贴图制作与 UV 校验 | **G3 并行**（先出 mask，再评估是否需要 Flow） |
| ③ 自定义各向异性 Shader（真实切线/Flow） | 需 `TANGENT` 属性或 Flow Map（当前无） | 转头/发丝运动时高光沿发束真实滑动，最接近成熟二游 | 最高；Blender 导出 + Shader 维护 | **G4 条件触发**（①+②仍不足时） |

### 2.4 清晰度检查清单（独立于“加锐化”）
需逐项排查：模型几何/贴图分辨率（本资产 2048/1024 但细节为绘画式笔触）、浏览器 DPR 与 `maxDpr 1.75`、Render Target 分辨率与 HalfFloat、MSAA/SMAA/FXAA/TAA 适用性、Tone Mapping 与 Output Color Space、Bloom 强度/阈值/分辨率、CAS 是否必要与强度（0.22）、纹理过滤与 mipmap（当前 `maxAnisotropy 8`）、浏览器截图缩放/压缩（QA 用 canvas 无损 PNG）。
**禁止**用提高锐化强度掩盖低分辨率、错误贴图或资产烘焙问题。

---

## 3. Shadow Control Texture 制作与应用流程 [建议]

| 产出 | 可由 Blender 自动生成 | 程序化生成（Node/Python） | 需人工（Krita） | 依赖 UV/结构 | 资产版本管理 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Face Normal / 法线传递结果 | ✅ Shape-Key-Safe 代理椭球 Data Transfer | 可校验法线分布 | 鼻梁权重微调 | 依赖 Head 拓扑与 38 个 shape keys（Basis + 37 导出 morph target） | 存为衍生 `.blend` + VRM 版本目录 |
| Shading Grade / ILM 通道图 | ✅ AO、曲率、Position、Normal 烘焙 | ✅ 阈值化/AO 去噪/通道打包（R AO、G 高光阈值、B 强度、A 描边） | 衣褶笔触修正 | 强依赖现有 UV 图集（无 TEXCOORD_1） | 旁挂贴图 + 哈希写入资产 manifest |
| Face Shadow Mask | ✅ 脸 UV 岛/位置底图、Blender 法线/深度引导 | ✅ 按 UV 岛生成区域遮罩初版 | ✅ 眼窝/鼻侧/嘴角分区、刘海覆盖区精修 | 强依赖脸部 UV 岛干净程度 | 衍生 maps 目录版本化 |
| Face SDF | 可烘焙脸朝向前提数据 | ✅ 由脸法线/朝向或掩码生成双通道 SDF（离线多角度投影/距离场） | 着色阈值/SSS 校色 | 需与头骨朝向/头骨坐标绑定 | 旁挂 `neeko_face_sdf_vN.png` + Profile 记录 |
| Hair Highlight / Flow | ✅ 发束 UV 岛、发流方向矢量烘焙（Position/切向） | ✅ 方向平滑、mask 清理 | 高光带形状与宽度手修 | 依赖 hair UV 与发束拓扑；各向异性需 TANGENT/Flow | 旁挂 mask/flow 版本目录 |

制作原则：先确认 UV 图集可行 → Blender/程序出通道底图 → Krita 仅做艺术精修 → 通过 `RenderingProfile` / `sidecarMaps` 挂载 → QA 16 例验证 → 记入资产 manifest。

---

## 4. 视觉 QA 规范（`RENDERING_QA_SPEC`）

### 4.1 固定条件 [已核验]
同一 VRM（`neeko.vrm` + sha256 记录）、同一机位表（`camera-presets.ts`）、固定视口 1440×900（Canvas 1080×852，DPR 1）、固定表情（默认全 0）、固定 Profile `NEEKO_BASELINE_PROFILE`、固定灯光（基线主光 36°/44°/1.15）。工具：`node scripts/rendering-lab/qa-capture.mjs --start-dev --out docs/rendering/evidence/qa_g1`（Chrome headless CDP，零 npm 新依赖；自动置位与校验控件状态，读回 `canvas.toDataURL('image/png')` 无损 PNG；G1 对账后改为**暂存目录成功后发布**，未给 `--out` 时写入新的时间戳目录 `docs/rendering/evidence/qa_runs/qa_<timestamp>/`，不再默认覆盖 `qa_g1` 基线），随后 `python scripts/rendering-lab/qa-analyze.py <dir>` 生成 `metrics.json/md`（脚本已按 manifest 实际用例计算 pairs，支持 `--only` 子集）。

### 4.2 已落地 QA 矩阵：G1 16 例 + G2 姿态/头部 7 例 = 23 例（覆盖用户要求 1–12 项 + 光照/夜景/移动端/姿态/头转）
| # | 用例 ID | 配置 | 关注点 | 基线实测 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `front_full` | 正面全身 | 比例、整体色阶、袖带/飘带 | DC61 / 背景差分区 43.69%† |
| 2 | `face_closeup` | 面部特写 | 脸部明暗/刘海投影/皮肤 | 皮肤均值 127.2/113.8/113.4；R 截顶 0% |
| 3 | `left_45` | 左 45° | 侧脸/发束层次/衣领 | 背景差分区 43.87%† |
| 4 | `right_45` | 右 45° | 镜像对称性 | 背景差分区 44.61%† |
| 5 | `left_side` | 左侧面 | 侧影、发量、穿模 | 背景差分区 38.48%† |
| 6 | `right_side` | 右侧面 | 侧影对称性、尾穿模 | 背景差分区 38.24%† |
| 7 | `back` | 背面 | 后发/裙摆/背面层次 | 背景差分区 43.85%† |
| 8 | `hair_closeup` | 头发特写（已修构图） | 天使环、发梢、斑块 | 固定 `hairCrown` 框中性亮斑 6.41%‡ |
| 9 | `eye_closeup` | 眼部特写（已修构图） | 异色瞳、虹膜、睫毛 | 背景差分区 69.96%† |
| 10 | `expr_happy` | 面部特写 + Happy 0.85 | 开心表情不穿帮 | 变化 1.21% 像素 |
| 11 | `expr_blink` | 面部特写 + Blink 1.0 | 眨眼眼皮/睫毛 | 变化 1.93% 像素 |
| 12 | `expr_mouth_aa` | 面部特写 + Mouth Aa 0.8 | 说话口型 | 变化 0.14% 像素（弱，需口型区复验） |
| 13 | `face_light_sweep_neg60` | 面部特写 + 主光方位 -60° | 左向光 SDF/阴影 | 变化 27.14% |
| 14 | `face_light_sweep_pos60` | 面部特写 + 主光方位 +60° | 右向光 SDF/阴影 | 变化 10.53%（正负不对称，G3 查因） |
| 15 | `night_lamp_rim` | 左 45° + 台灯夜景 | 暗部发灰/Bloom/rim | 背景差分区均值 RGB 111.7/104.0/122.8† |
| 16 | `mobile_390x844_silhouette` | Lab 390×844 竖屏 + Silhouette | 移动取景安全区、DC | canvas 386×840、DC 43、Tris 167,275 |

† 背景差分区 = 与左上角中位背景色 max-channel 差 >14 的像素（`metrics.json` 旧字段名 `foreground*`）；Loft 地面与光晕会并入，**不是角色抠像掩膜**（16 例 bbox x 均为 [0,100]）。
‡ `hairCrown` 为固定归一化矩形框内全部像素均值（含背景/猫耳/皮肤像素），不是头发语义分割；框定义见 `qa-analyze.py`。全 16 例全帧与统计区 0 个 ≥250 截顶像素（最大通道 203）。

**G2 新增 7 例（`docs/rendering/evidence/qa_g2/`，23 例全量重采，默认仍为 T-Pose/头部 0° 以保证与 G1 可比）[已核验]**
| # | 用例 ID | 配置 | 基线实测 |
| :-: | :--- | :--- | :--- |
| 17 | `relaxed_front_full` | 正面全身 + 放松站姿 | 背景差分区 41.40%，均值 RGB 71.7/74.1/98.3，0 截顶，DC 61 |
| 18 | `relaxed_left_45` | 左 45° + 放松站姿 | 背景差分区 40.42%；可见橙色尾部仍从外套下摆侧面穿出（未完全解决） |
| 19 | `relaxed_back` | 背面 + 放松站姿 | 背景差分区 41.77%；飘带自然垂于裙侧，不再横穿尾巴 |
| 20 | `relaxed_hair_closeup` | 头发特写 + 放松站姿 | 背景差分区 38.15%，均值 RGB 63.5/69.2/95.5 |
| 21 | `relaxed_head_yaw_pos35` | 面部特写 + 放松站姿 + 头部左右 +35° | 背景差分区 37.11%，头部转角实测生效 |
| 22 | `relaxed_head_yaw_neg35` | 面部特写 + 放松站姿 + 头部左右 -35° | 背景差分区 36.29% |
| 23 | `relaxed_head_pitch_down12` | 面部特写 + 放松站姿 + 头部俯仰 12° | 背景差分区 37.33% |

- 采集：`node scripts/rendering-lab/qa-capture.mjs --start-dev --out docs/rendering/evidence/qa_g2`（23 PNG + `manifest.json`，state 记录 `headYaw/headPitch` 与姿态按钮，0 console error/0 exception）；分析：`python scripts/rendering-lab/qa-analyze.py docs/rendering/evidence/qa_g2`。
- **G3 追加 4 例（共 27 例，`docs/rendering/evidence/qa_g3/`）[已核验]**：`g3_face_closeup_hair_spec0`、`g3_hair_closeup_hair_spec0`、`g3_eye_closeup_hair_spec0`、`g3_relaxed_hair_closeup_hair_spec0`（把「头发高光强度」滑块置 0 = `celExtension.hairSpecScale: 0`，manifest state 记录 `hairSpecScale`）；全 27 例 0 运行时错误、0 截顶、DC 61 / Tris 167,293 不变；`qa-gate --baseline qa_g2 --candidate qa_g3` PASS（23 例 0 失败，1 警告为多出的 4 例）。G3 高频回归用 `qa_g3`（27 例）作新基线。
- **G2 姿态结论 [已核验]**：放松站姿下袖口腕带/臂带与臀侧飘带自然垂落，`Spring_04_ribbons` 不再出现 T-Pose 下“悬空/横穿尾巴”的观感；G1 问题 #3 主要归因于原生 T-Pose 观察条件。问题 #4 尾部与外套穿插仍在 `relaxed_left_45` 可见（橙色尾部在左髋外套下摆处穿出），需 G3/G4（权重/碰撞体/姿态/外套层）处理。外套烘焙刻面与头发油光斑块在放松姿态下同样存在（G3 目标）。

### 4.3 每轮优化必须输出
原始截图、新版本截图、A/B 对照（同机位同参数）、修改参数、修改文件、区域 RGB 采样与过曝/斑块指标（`qa-analyze.py`）、性能数据（FPS/DC/Tris，来自 manifest）、回归测试结果（`pnpm typecheck && pnpm test` + 不变量）。
**验收不能只凭“效果变好了”的主观描述**；必须同时满足：视觉证据 + 参数记录 + 可重复实验 + 不破坏既有角色功能（表情/眨眼/口型/LookAt/SpringBone）。

### 4.4 回归门禁现状与待补 [已核验/建议]
- **已具备（G2 完成）**：
  - 一键 23 例采集（`qa-capture.mjs`，支持 `--only <ids>`、`--out` 显式目录、staging 失败不污染输出、console error/exception 非零退出）+ `qa-analyze.py` 指标；
  - **阈值门禁** `scripts/rendering-lab/qa-gate.mjs`（根脚本 `pnpm qa:gate`）：`node scripts/rendering-lab/qa-gate.mjs --baseline <dir> --candidate <dir> [--thresholds file] [--out dir] [--allow-missing-pairs]`；退出码 0 通过 / 1 门禁失败 / 2 用法或 IO 错误；输出 `gate-report.json` + `.md`。默认阈值：`maxDc 90`、`dcRelativeMax 0.10`、`trisRelativeMax 0.015`、`clippedMaxPct 0`、`meanRgbMaxAbsDelta 12`、`foregroundPctMaxAbsDelta 3`、`hairBrightMaxAbsDelta 1.5`、`faceRgbMaxAbsDelta 8`、`pairDiffRelativeMax 0.25`；硬门禁：运行时错误=0、用例覆盖、PNG 尺寸一致；
  - 实测：`qa_g2` 自检 PASS（23 例 / 0 失败 / 0 警告）；`qa_g1`→`qa_g2` PASS（16 例比较 / 0 失败 / 1 警告：多出 7 个 G2 用例）；`qa_g2`→`qa_g3` PASS（23 例比较 / 0 失败 / 1 警告：多出 4 个 G3 用例）；10 项 `qa-gate.test.ts` 单测覆盖 pass/fail/阈值覆盖/用法错误。
- **未具备（G3+）**：CI 阻断接线与阈值基线晋级流程；像素级 SSIM（当前为区域统计 + 像素差指标）；真机移动截图；头发/角色语义掩膜（仍为固定框或背景差分口径，见 §1.2）；`pairDiff` 对极小基线 `meanAbsDiff`（如 `mouth_aa` 0.072）过敏感，需设绝对下限；`qa_g1/metrics.json` 保持 G1 对账前文案（数值不变），活动基线以 `qa_g2` 为准。

---

## 5. 本机工具链实查（`TOOLING_REQUIREMENTS`，2026-12-14 [已核验]）

### 5.1 已安装
| 工具 | 位置 / 版本 | 本次用途 | 状态 |
| :--- | :--- | :--- | :--- |
| Blender | `D:\Program Files\Blender Foundation\Blender 5.3\blender.exe`（5.3.0） | 只读检查 `neeko_desktop_cel.blend`；后续法线/重导出 | 已用（后台模式正常） |
| VRM Add-on for Blender | 5.3 用户扩展 `vrm 4.10.5`（5.2 也有） | VRM 1.0 导入/导出；生成器与 VRM 一致 | 已装 |
| Node / pnpm / TS / Vitest | Node 22.23.1 · pnpm 11.21.0 · TS 5.9.3 · Vitest 3.2.7 | 审计脚本、QA 脚本、门禁 | 已用 |
| Google Chrome / Edge | Chrome 158.0.8127.108 · Edge 自带 | headless CDP 自动 QA 截图（`qa-capture.mjs`） | 已用 |
| Python (Anaconda) | PIL 12.3.0 · numpy 2.2.6 | `qa-analyze.py` 图像指标 | 已用 |
| Krita | `C:\Program Files\Krita (x64)\bin\krita.exe`（桌面快捷方式） | 后续 mask/贴图手修 | 已装，未用 |
| RenderDoc | `C:\Program Files\RenderDoc\qrenderdoc.exe`、`renderdoccmd.exe`；Downloads 有 `RenderDoc_1.47_64.msi` | 深度 GPU 帧/状态抓取（需要时） | 已装（注意未在 PATH，需用全路径） |

### 5.2 缺失 / 未装
| 工具 | 用途 | 优先级 | 替代方案 | 备注 |
| :--- | :--- | :-: | :--- | :--- |
| glTF-Transform CLI | GLB 优化、精简、写扩展 | P2 | `scripts/audit-vrm.mjs`（结构审计） + `scripts/slim-neeko-vrm.mjs`（KTX2 流程按需用 npm 安装 `ktx2-encoder`+`sharp` 到临时工具目录，**不依赖 gltf-transform**；本机当前无缓存） | 本轮未安装 |
| glTF Validator | 规范校验（accessor/材质/扩展合法性） | P2 | 现有单测 + `audit-vrm.mjs` 字段检查 | 可选 `npx gltf-validator` 时联网 |
| Spector.js | 单帧 WebGL 调用/Shader/纹理/DrawCall/深度混合检查 | P2 | Chrome DevTools + Three `renderer.info` + RenderDoc | 可浏览器扩展或注入页按需加载 |
| Playwright（npm） | 自动截图/回归测试 | P3 | **已自研零依赖 CDP QA 脚本**（`powershell`/Node WebSocket）；本机 `ms-playwright` 浏览器二进制缓存存在但无项目 npm 依赖 | 若需跨浏览器矩阵再引入 |
| Substance 3D Painter | 复杂 UV 贴图/手绘 mask | P3 | Krita + 程序化贴图脚本（当前资产 UV 简单，程序化优先） | 不装 |
| KTX-Software (`toktx`) | 离线 KTX2 编码 | P2 | `scripts/slim-neeko-vrm.mjs` 用 `ktx2-encoder@^0.6` + `sharp@^0.35`（经 npm 按需安装，非 `toktx`、非 `gltf-transform`；首次运行可能需联网） | 运行瘦身前需确认 |

运行条件提示：Blender 后台脚本读取 37–55 MB `.blend` 约 6–10 秒；Chrome headless QA 16 例约 60–90 秒（含 42 MB VRM 加载与 16 次切机位）；`qa-capture.mjs --start-dev` 会启动并清理它自己的 dev server（Windows 用 `taskkill /T /F`，POSIX 杀进程组；默认另存时间戳输出目录；`--start-dev` 只接受 `127.0.0.1|localhost:5178` 且失败/退出会快速报错）。

---

## 6. 待确认/未实施（不写成事实）
1. 面部 ±60° 光扫不对称的原因（FaceSDF R/G 通道、主光方位符号与头骨朝向）。
2. 现有 `DesktopCel` Hair 高光 vs MToon 原生参数 vs mask 的贡献比例（未做关闭 A/B）。
3. `neeko_face_sdf.png` 的来源脚本与是否仍匹配当前 Head 法线/表情（37 个 glTF morph target〔36 个已绑定〕下未验证）。
4. 浮空飘带/尾部穿模在 `apps/client` 放松站姿下的表现（Lab 暂无姿态切换）。
5. 贴图过滤/各向异性在真实移动 GPU 上的收益与成本（未在真机测）。
