# Neeko 角色渲染 G1 五层交付报告（资产溯源与逆向审计）

- **日期**：2026-12-14
- **副本 worktree**：`D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f`（分支 `claude/rendering-lab-g0-e7989f`，基于 `main@4deb840`）
- **本轮范围**：G1 资产溯源 + 逆向审计 + Lab 特写机位修正 + 16 例 QA 自动化基线 + 文档同步纠偏；G0 抽离成果原样保留
- **隔离声明**：未修改 `D:/Neeko-project`（main）、`D:/Neeko-rendering-lab` 及任何母版资产（`.blend` / `.vrm` / `desktop_textures`）；副本 worktree 内改动**全部未提交**（11 个已跟踪修改文件属 G0 薄适配，其余为未跟踪新增）
- **阶段出口**：停在 G1 交付点，下一步进入 G2（Lab 基础工具），未启动生产集成

> **事实分级**：`[已核验]` 本机命令/文件哈希/截图指标实测 · `[源码]` 代码或脚本确认 · `[资产]` VRM / `.blend` 结构检查 · `[推断]` 技术推断 · `[假设]` 待验证 · `[建议]` 尚未实施。
> **链接约定**：本文件位于 `docs/rendering/`；文档与证据用相对链接（`./evidence/...`），源码链接文本为仓库根相对路径（实链指向 `../../...`）。

---

## 一、背景

### 1.1 项目现状
Neeko 是常驻 3D 数字生命体；`apps/client` 为移动优先的 3D Cyber-Cream Loft（R3F + `@pixiv/three-vrm`），生产角色 `apps/client/public/models/neeko.vrm` 被 git 忽略、仅存在于本地/副本。G0 已完成渲染解耦：渲染内核抽到 `@neeko/rendering-core`，VRM 加载/规范化抽到 `@neeko/vrm-adapter`，独立实验台 `apps/rendering-lab` 脱离房间与语音系统，`apps/client` 保留薄转发层并在 `tests/architecture/invariants.test.ts` 注册新工作区包。G1 在 G0 副本线上以只读方式回答“这份资产到底是什么、为什么当前画面会这样、下一步先修哪里”。

### 1.2 历史决策与已有成果
- **资产谱系** `[资产]`：生产 `neeko.vrm` 可直接追溯到 `D:/Neeko-project/assets/redesign/devil_catgirl_polish/neeko_desktop_cel.blend`；网格底模保留 Tripo 指纹（前代 `neeko_devil_catgirl_before_face_polish.vrm` 材质名 `tripo_mat_01a25928*`、贴图 `*_clean`），骨架带 CharaKit 权重迁移指纹（`CharaKit_Weights_2fbfeb71_Rig`、122 骨、VRM 内 19 个 `*_CharakitEnd` 节点），审查导出留下 Charakuru 元数据占位符（`authors: ["__CHARAKIT_REVIEW__"]`、`version: "undefined"`）。
- **直接前版** `[资产]`：`assets/archive/neeko_devil_catgirl_lookdev_v3_before_desktop.vrm` 为 10,875,408 B（10.37 MiB / 10.88 MB）、12 images / 16 textures（4 张 JPEG 基色 + 8 张 PNG：3 法线 + 4 MatCap + 1 outline mask，**无 KTX2**）、原始 RGBA8+mip 口径估算 VRAM 40.75 MiB、含 4 张独立 MatCap 贴图（Jacket_Satin / Silk_Dark / Crystal / Hair_AngelRing，被 9 个材质槽引用；该版无独立 shade 图，shade 槽复用基色 JPEG）。当前 42,350,076 B（40.39 MiB / 42.35 MB）生产版是桌面贴图重烘焙后以 12 张 PNG 重新导出的结果，不是改名。
- **独立谱系与附带资产** `[资产]`：VRoid v1（36,454 tris / 21 材质 / 32 图）、VRoid v2 KTX2（38,527 tris / 20 材质 / 32 图，原始口径显存 86.54 MiB）、Gemini base 与 Route B `neeko_stage2_cel.vrm`（53,011 tris / 21 mesh / 23 材质）均非当前角色谱系，已归档进 [historical_vrms.json](./evidence/audit/historical_vrms.json)（共 8 个历史 VRM）。其中两条是附带/非谱系资产：`neeko.original-uncompressed.vrm`（14,440,048 B，V2 未瘦身基线，原始口径显存 176.54 MiB，同 `historical_vrms.json` 记录的旧 `uniqueMorphTargetNames=6` 应为 66）与第三方样例 `sample_anime.vrm`（18,492,744 B，VRM 0.x，`pixiv VRoid Project`，`CC_BY_NC_SA`，原始口径显存 139 MiB）；两者仍位于 `apps/client/public/models/`（静态直出、git 忽略），分发前应移出静态目录或显式标注来源/许可。
- **G0 成果** `[已核验]`：类型检查通过、`pnpm test` 122 文件 / 756 用例通过、client 与 lab 构建通过、Lab 加载 `neeko.vrm` 0 console error，9 机位 1162×1260 基线截图存于 `docs/rendering/evidence/rendering-lab_neeko_vrm_*.png`（详见 [G0_COPY_LINE_VERIFICATION_REPORT.md](./G0_COPY_LINE_VERIFICATION_REPORT.md)）。
- **G1 成果** `[已核验]`：只读审计工具与 4 份审计 JSON、Lab 特写机位修正、零依赖 16 例 QA 自动采集 + 图像指标脚本与基线、全套文档的溯源/原理/路线/验收更新。G1 交付时的门禁为 123 文件 / 757 用例（新增 `audit-vrm.test.ts` 1 文件 1 用例）；随后对账修订把 `audit-vrm.test.ts` 扩到 5 用例、`camera-presets.test.ts` 由 5 增至 6 用例，定向 2 文件 / 11 用例通过（全仓结果见 §5.1）。

### 1.3 G0 与本轮 G1 的关系
G0 交付的是**架构与独立 Viewer（地基）**；G1 交付的是**资产事实与根因证据（体检 + 标尺）**。G1 复用 G0 的 Lab 作为测量仪器，未改动渲染架构，未触碰 `apps/client` / `packages/*` 源码；只在 `apps/rendering-lab/src/camera-presets.ts` 修正两处特写锚点（对账后明确为 4 处锚点逻辑：2 个偏移 + 2 个目标高度分支，并与单测断言同步），并新增只读脚本、证据与文档。G0 的 9 机位截图作为历史基线保留，G1 的 16 例 1080×852 采集成为后续 A/B 的活动基线。门禁用例数由 G0 的 122 文件 / 756 用例变为 G1 交付时的 123 文件 / 757 用例（新增 `audit-vrm.test.ts` 1 文件 1 用例）；对账修订后该文件 5 用例、camera 文件 6 用例，全仓数字见 §5.1。

### 1.4 来源隔离与副本状态
`[已核验]` 本轮**只读**访问 `D:/Neeko-project/assets/**`、`D:/charakuru-2.0.0-*`、`D:/vroidmcp` 等目录；母版 `.blend`、`.vrm`、`desktop_textures` 未写入，审计 JSON 记录了生产 VRM sha256 与 12 张内嵌图对本地文件的哈希匹配。`D:/Neeko-project`（main）与 `D:/Neeko-rendering-lab` 本轮未被修改；副本 worktree 未做任何 commit。worktree 当前状态：`apps/client` 9 个文件 + `pnpm-lock.yaml` + `tests/architecture/invariants.test.ts` 为 G0 已跟踪修改（未提交）；`packages/rendering-core/`、`packages/vrm-adapter/`、`apps/rendering-lab/`、`scripts/audit-vrm.mjs`、`scripts/__tests__/audit-vrm.test.ts`、`scripts/rendering-lab/`、`docs/rendering/` 均为未跟踪新增；副本内 `apps/client/public/models/neeko.vrm` 为本地拷贝（42,350,076 B，未入库）。

---

## 二、原理

### 2.1 MToon vs PBR：资产字段决定 MToon 的上限 `[源码/资产]`
- `[源码]` [material-classifier.ts](../../packages/rendering-core/src/materials/material-classifier.ts) 与 `applyRenderingProfileToRoot` 对 `MToonMaterial` 只写 MToon 参数，`pbrOverrides`（envMapIntensity/roughness/metalness）严格跳过 MToon；不得把 Roughness/Metalness 当 MToon 通用参数。
- `[资产]` 生产 `neeko.vrm` 为 18 个 MToon 材质、0 个 PBR 材质；全部 `OPAQUE` + `doubleSided`；12 个带 `worldCoordinates` 描边（宽度 0.0006–0.0011 m）；**0 个 MatCap、0 个 `shadingShiftTexture`**；12/18 个有 `shadeMultiplyTexture`（其余 6 个为面部纯色材质）。
- MToon 靠 `baseColor`、`shadeColor`/`shadeMultiplyTexture`、`shadingShiftFactor`、`shadingToonyFactor`、`giEqualizationFactor`、MatCap、参数化 Rim 与描边工作。资产是否提供 Shade/ShadingGrade/MatCap/法线/控制遮罩，直接决定在 MToon 内能调出多少层次；当前缺 MatCap 与 ShadingGrade，参数只能整体平移明暗阈值。

### 2.2 Base Color 烘焙光照/刻面：会与实时卡通着色打架 `[资产/推断]`
- `[资产]` `upper_desktop_2048.png`、`head_basecolor_clean.png` 等基色贴图**本身已带绘画式明暗与三角刻面**（外套绗缝区域为明显块面）；4 套 2048² “desktop” 基色/阴影贴图的 sha256 与 `desktop_textures/` 本地文件逐一匹配（第 12 张 `Neeko_Face_OutlineMask` 匹配 `lookdev_maps/head_outline_mask_128.png`），排除了“贴图不是这一版”的可能。这**推翻了 G0“仅缺 TANGENT 导致刻面”的单一假设**（TANGENT 缺失仍是法线/各向异性的限制项）。
- `[推断]` MToon/DesktopCel 还会在烘焙过光照的基色上再乘 `shadeColor`、阈值与高光，导致外套“刻面化”高光边界与阴影区双层色阶。该叠加量化需在 G3 用“清理 albedo vs 现状”同机位 A/B 验证，当前不写成已证实结论。

### 2.3 TANGENT 缺失：法线贴图与各向异性的限制项 `[资产/源码/推断]`
- `[资产]` 全部 23 个 primitive 的属性只有 `POSITION / NORMAL / TEXCOORD_0 / JOINTS_0 / WEIGHTS_0`，**无 `TANGENT`、无 `TEXCOORD_1`、无 `COLOR`**；`.blend` 中每个网格仅 1 个 `UVMap`。
- `[推断]` 切线空间法线贴图与 Kajiya-Kay 各向异性高光都需要稳定的发束/面片切线。Three.js 只能以屏幕空间导数近似切线/副法线，法线贴图的逐面片差异会被放大；现有 `DesktopCel` Hair Profile 不以切线为输入，而用全局 `uCelHeadUpWorld` 投影近似发丝方向（见 2.4），在丸子头/弯曲发束上必然错位。
- `[资产/推断]` 无第二套 UV（`TEXCOORD_1`），任何新增 ShadingGrade / Face Shadow Mask / Flow Map 都必须与现有 atlas 对位，或先在 Blender 重排 UV。

### 2.4 头发高光路线与现有 DesktopCel `headUp` 近似 `[源码/资产/推断]`
- `[源码]` [desktop-cel-shader.ts](../../packages/rendering-core/src/shaders/desktop-cel-shader.ts) 的 Hair Profile 以 `uCelHeadUpWorld`（世界“头上方向”）投影近似发丝切线，双环公式为 `ring1 = smoothstep(0.78, 0.89, pow(sinTH1, 52.0)) * (0.40 + 0.60 * maskVal)`、`ring2 = smoothstep(0.65, 0.82, pow(sinTH2, 22.0)) * (0.22 * maskVal)`，`maskVal` 来自旁挂 1024² `uHairSpecMask`。
- `[已核验]` 旁挂 `apps/client/public/models/neeko_hair_spec_mask.png`（662,268 B）的 sha256 与 `desktop_textures/hair_spec_mask_1024.png` **完全一致**（`e6efc14e25399a26…`）；`[资产]` hair 基色本身不含白斑。因此“头发灰白油亮斑块”来自贴图/参数/近似共同作用，而非 albedo 自带。
- `[推断]` 全局 `headUp` 近似 + 高次幂环（52/22）+ 亮块状 mask → 硬边斑块，且弯发/丸子头上环带方向失真。三因子（DesktopCel 头发高光 / MToon 参数 / mask）各自贡献比例仍属 `[假设]`，G3 用关闭/降权 A/B 实测。
- `[已核验]` QA 基线中所有 16 例**全帧与统计区均 0 个 ≥250 通道截顶像素**（`metrics.json` 的 `clippedAnyChannelPct = 0.0%`，复算全帧最大通道值 203；面部皮肤 R 截顶 `0.0%`）——当前基线**不存在过曝/红通道溢出**。头发“油光”用固定 `hairCrown` 采样框中性亮斑像素占比（luma>0.42 且饱和度<0.38；框内**全部像素**均值，未做头发语义分割，含背景/猫耳/皮肤像素）量化：`face_closeup` 框（95,904 px）**8.793%**、`hair_closeup` 框（237,168 px）**6.413%**——仅作同机位相对基线，不等于纯头发区域高光占比。
- `[资产]` 头发几何占整模 41.7%（Hair 10,102 + Spring_01_hair 24,893 = 34,995 tris），全部 OPAQUE doubleSided，无透眉/透明分层；前发 50 个松散组件、后发 87 个组件——发束融合成片也受材质模式与分层缺失限制。

### 2.5 五种“阴影/明暗控制”不是一回事 `[源码/资产/推断]`

| 技术 | 作用层 | 本质 | 解决什么 | 不解决什么 | 当前资产/代码状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Shading Grade Texture** | MToon 材质内 | 一张与 UV 对齐的灰度图偏移 `shadingShift` | 衣褶常暗、局部受光阈值微调、发束/布料层次 | 不表达头部转向后的几何阴影边界 | `shadingShiftTexture` 0/18（全为 null） |
| **Face Shadow Mask** | 面部专用控制贴图 | 脸部 UV 上标注允许投影/屏蔽区域，常配合光照方向偏移采样 | 刘海压额、眼窝/鼻侧限制、表情穿帮区限定 | 本身不算真实遮挡；依赖脸部 UV 岛干净程度 | 无；Head 单 mesh 含脸/猫耳/口腔/眼 8 材质、43 个松散组件，脸部 UV 岛干净程度待确认 |
| **Face SDF** | 面部专用阴影边界 | 预编码不同水平光向的受光/阴影遮罩（R/G 双通道），按光向插值 | 鼻影/脸颊阴影随转头保持干净弧形边界，不受法线噪声影响 | 不感知真实几何遮挡（刘海影子仍靠 Shadow Map） | `face-sdf-shader.ts` 已有且默认开启；旁挂 `neeko_face_sdf.png` 64,812 B；来源脚本未找到 |
| **Shadow Map** | 场景实时投影 | 从光源渲染深度并比较片元深度 | 真实投影（刘海、手臂投到脸和身体） | 分辨率/偏置导致锯齿与自阴影；卡通脸常需限权或关闭 | 阴影贴图 4096，`PCFSoftShadowMap` 已回退 `PCFShadowMap`；光扫有效但 ±60° 不对称（27.14% vs 10.53%）待查 |
| **Normal Editing** | 几何受光方向 | 修改顶点/面/自定义法线，改变 `N·L` 分布 | 脸部像椭球般干净受光、减少三角碎影、改善金属/头发高光形状 | 不改 albedo 烘焙阴影；需 shape-key 安全 | `.blend` 导出对象 `has_custom_normals=True`，是否为平滑代理法线未验证 |

`[源码]` [face-sdf-shader.ts](../../packages/rendering-core/src/shaders/face-sdf-shader.ts) 在 MToon 着色上叠加双通道 SDF 与暖琥珀/玫红 SSS 过渡带；面光扫 `-60°` 相对 `face_closeup` 改变 27.14% 像素、`+60°` 仅 10.53%，`-60° vs +60°` 改变 30.34%。`[假设]` 正负不对称与面部明暗偏弱可能源于 FaceSDF 覆盖、主光方位符号/头骨朝向及高 ambient/IBL 稀释，G3 用 SDF/参数开关 A/B 查因。

### 2.6 清晰度链路：先分清“资产原生柔”与“后处理锐化” `[源码/资产/推断]`
- `[源码]` 渲染链路：WebGL2 MSAA(4) HalfFloat RT → BloomGuard → UnrealBloom(threshold 1.8 / radius 0.34 / strength 0.18, half-res) → Vignette(0.08) → SMAA → CAS(sharpness 0.22) → OutputPass（AgX，exposure 0.98）；`maxDpr 1.75`、阴影 4096、`maxAnisotropy 8`。
- `[资产]` 贴图为 2048² desktop / 1024² normal / 128² outline mask，且 2048 基色本身是绘画式笔触与烘焙光照，不是高锐度像素；`[推断]` 因此“整体偏柔”有一部分是资产原生属性，不能靠加大 CAS 掩盖。`[已核验]` QA 截图直读 `canvas.toDataURL('image/png')` 无损、DPR=1（视口 1440×900 → canvas 1080×852），排除了截图压缩因素。分辨率/过滤/CAS/AA 的独立贡献列入 G3 清晰度核查。

---

## 三、方案

### 3.1 三条资产治理路线对比与推荐 `[建议]`

| 路线 | 做法 | 优点 | 代价与风险 | 推荐时机 |
| :--- | :--- | :--- | :--- | :--- |
| **A. KTX2 瘦身（最小改动）** | 用 `scripts/slim-neeko-vrm.mjs` 对当前 VRM 输出到 `assets/derived/...`，不覆盖母版 | 当天把 12 张 PNG 压到压缩资产量级（对照前版 10.37 MiB / 40.75 MiB，该前版无 KTX2）；不改几何/材质语义 | 不解决烘焙刻面与头发油光根因；`slim-neeko-vrm.mjs` 按需经 npm 安装 `ktx2-encoder@^0.6` + `sharp@^0.35` 到临时目录（**不依赖 gltf-transform/toktx**；本机临时工具目录为空，首次运行可能需联网） | **G3 先做**（衍生版；G3 目标文件 ≤15 MB、VRAM ≤30 MB） |
| **B. 清理 Base Color + 重建控制贴图（保留 MToon）** | 用更干净母图或在 Krita 去明暗/去刻面；按现有 `UVMap` 重建 Shade / Shading Grade / Face Shadow Mask / Hair Highlight Mask；Blender shape-key-safe 重导出并保留 37 morph | 直接消除外套刻面与双层色阶根因；符合“先 MToon、后自定义 Shader” | UV 对位手工/半自动工作量大；`before_face_polish` 的 `*_clean` 图多为 1024 jpeg（head 2048），是否无刻面 `[假设]` 需目检；每次重导需回归 37 morph/47 表情 | **G3 主路线** |
| **C. 几何重构 / TANGENT / 拆眼** | Blender 5.3：删 `Spring_03_tail` 3 顶点孤立碎片、清理 `Spring_02_skirt` 3 顶点/7 顶点小碎片、修 `Spring_04_ribbons` 7 个松散组件权重/碰撞体、导出 `TANGENT`、可选拆 Iris/Cornea | 解锁切线空间法线、真实各向异性高光、眼部视差通透 | 工作量大、影响面广；`TANGENT` 会增加顶点数据（`[推断]`）；须保证 37 个 glTF morph target（36 已绑定）/LookAt/SpringBone 不回归 | **G4 条件触发**（A+B 仍不足时，单独 PR + 衍生文件） |

**推荐**：A 与 B 互补而非二选一——A 先买回移动端体积/显存预算，B 决定画质上限；C 仅在 G3 证明现有 MToon + 贴图 + 法线不足时启动。所有衍生写入 `assets/derived/<asset>_<stage>_<version>/` 并附 manifest（源 sha256、脚本参数、Profile 版本、QA 路径），母版与 `apps/client` 默认资产 URL 在 G5 前不动。

### 3.2 G2–G4 分阶段优先级与理由
按用户原始优先级矩阵 `[已核验：本轮路线对齐]`：**P0** = MToon 参数校准 / Shading Grade Texture / Shadow Map / Color Management / Tone Mapping / Anti-aliasing；**P1** = Face Shadow Mask / Hair Highlight Mask / MatCap / Normal Editing / Eye Shader / Post Processing；**P2** = Face SDF / Anisotropic Hair Shader（旧文档曾把 Face SDF 列为 P0，已重标 P2；现有 FaceSDF 代码保留，转为按需校准）。
- **G2（下一步，Lab 基础工具）**：Material Inspector 去重、Texture Inspector、Lighting Studio、Before/After A/B、姿态切换（T-Pose ↔ 放松站姿）+ 头部旋转、Profile 管理、QA 阈值门禁。**理由**：G1 证明当前矛盾是“资产/参数原因分不清”——没有 A/B 开关与松弛姿态，G3 实验无法证伪，飘带/尾部穿模也无法判定是否 T-Pose 特有。
- **G3（基础画质，P0 为主）**：KTX2 衍生包 → Base Color 清理 + Shade/ShadingGrade 重建 → MToon 参数校准（Shade/Shift/Toony/GI/Rim/Outline/2S 清理）→ 头发高光 A/B（先关闭/降权 DesktopCel 头发高光，再重制 Highlight Mask 或 MatCap）→ 颜色管理/Tone Mapping/AA/CAS 清晰度核查 → 眼部基础 MToon 校准。**理由**：G1 审计显示首因在资产基底与 MToon 参数/遮罩层，而不是缺少新 Shader；改动小、可用 16 例指标验收。
- **G4（专用二次元 Shader，条件触发）**：Face Shadow Mask / Bang Shadow → Face SDF 精校（P2）→ Hair Highlight 真切线各向异性（TANGENT 或 Flow Map，P2）→ Eye Shader（视差/角膜高光）→ 描边/透眉深化。**理由**：每项都需 A/B + 16 例 QA 证据与 Profile 开关回退；仅当 G3 组合仍不足时启动，性能不超观测护栏（DC ≤ 90 / Tris 参考 ≤ 65k 仅作观测，不牺牲表现力）。

### 3.3 为什么现在不迁移 Unity `[建议/推断]`
G1 已证实当前差距主因是资产（PNG 42.35 MB / 186.75 MiB、烘焙刻面的 albedo、无 TANGENT/控制贴图、眼部未分层）与默认渲染配置，而非 Three.js 能力上限；桌面 headless 实测 DC 61、Tris 167,293（含描边）、FPS 92–118，尚无移动真机数据。按 [IMPLEMENTATION_AND_UNITY_EVAL.md](./IMPLEMENTATION_AND_UNITY_EVAL.md) §3 的四维门禁（视觉上限、性能与热控、研发部署成本、架构可逆性），只有同一份 G3/G4 治理后的 VRM 在同一 16 例矩阵下由 Unity URP（lilToon/URP MToon/HLSL）显著领先，且差距被证实为 WebGL2 硬瓶颈而非资产缺陷，才建议迁移。**当前判定：保持 Three.js，先走完 G3 → G4，再决定是否启动 G6 对照原型。**

---

## 四、施工

### 4.1 本轮完成的文件级清单 `[已核验]`

| 文件 | 状态/规模 | 内容与作用 |
| :--- | :--- | :--- |
| [scripts/audit-vrm.mjs](../../scripts/audit-vrm.mjs) | 新增 · 691 行 | 零依赖只读 GLB JSON/BIN 审计：VRM 1.0/0.x、MToon 槽位、attributeUsage、内嵌图尺寸/sha256 与 `--compare <dir>` 目录哈希匹配、RGBA8+mip 显存估算（显式标注为原始上界，KTX2 元数据齐全）、表情/SpringBone/人形骨（含 `missingHumanBones` 必需 15 骨校验）；对账修订：跨 mesh 去重并集 morph 名称、VRM 0.x meta/spring/lookAt 归一化、JPEG/KTX2/WebP/截断图边界保护、external/data-URI 图上报、严格参数解析（拒绝缺值/未知 flag）、多 compare 合并、多输入 extract 分子目录、输出 cwd 相对路径；`--json` / `--extract` 输出 |
| [scripts/__tests__/audit-vrm.test.ts](../../scripts/__tests__/audit-vrm.test.ts) | 新增 · 5 用例 | 除最小 VRM 1.0 GLB 外，对账修订新增：多 mesh morph 名称并集、VRM 0.x meta/spring/lookAt、JPEG/KTX2/WebP/截断/data-URI/external 图像解析、`--compare` 合并与输入不变性、缺值/未知参数/坏 GLB 报错 |
| [scripts/rendering-lab/qa-capture.mjs](../../scripts/rendering-lab/qa-capture.mjs) | 新增 · 735 行 | 零 npm 依赖的 Chrome headless CDP 采集：Node 22 全局 `WebSocket`+`fetch`；16 例默认矩阵；自动归零控件、按钮/滑块驱动、`canvas.toDataURL('image/png')` 无损读回；写 `manifest.json`（FPS/DC/Tris/控件态/console error/exception）；有运行时错误退出码 2；对账修订：**暂存目录成功后发布**、缺省写入新的时间戳目录而非覆盖 `qa_g1`、`--start-dev` 严格校验本地 5178 来源/服务器身份/端口漂移/子进程早退/fetch 超时、统一 try/finally 清理进程树与 Chrome profile（`--keep-browser` 可选保留）、CDP 断连/导航错误/二进制帧处理、就绪判定改用页面总面数与 telemetry 对比、activeControls 只匹配真正激活开关 |
| [scripts/rendering-lab/qa-analyze.py](../../scripts/rendering-lab/qa-analyze.py) | 新增 · 251 行 | Pillow+numpy 图像指标：场景背景差分统计（显式口径说明：含 Loft 地面/光晕，非角色掩膜）、面部皮肤/`hairCrown`/外套固定采样框、过曝（≥250）、中性亮斑（luma>0.42 且 sat<0.38）、对照像素差；对账修订：pairs 仅按 manifest 实际用例计算（支持 `--only` 子集）、`metrics.json` 写入 method/区域框/跳过说明、`metrics.md` 加脚注与中性 pair 标题、UTF-8 stdout 重配、图像上下文管理、区域框仅校准 1080×852 的告警 |
| [apps/rendering-lab/src/camera-presets.ts](../../apps/rendering-lab/src/camera-presets.ts) | 修改（仅锚点逻辑） | `hair` 目标改为 `min(safeHeight, safeHeadY + safeHeight*0.035 + offset)` + 偏移 `0.005`；`eye` 目标改为 `min(safeHeight, safeHeadY + offset)` + 偏移 `0.002`；`safeHeadY` 先夹取到 `[0.3, safeHeight]`，并注释原偏移过高原因 |
| [apps/rendering-lab/src/__tests__/camera-presets.test.ts](../../apps/rendering-lab/src/__tests__/camera-presets.test.ts) | 修改（+锚点断言） | 6 用例：9 机位定义、动态缩放 + hair/eye 锚点范围、FOV 距离补偿、越界/非法测量夹取、零业务依赖边界 ×2（浏览器源码扫描改为递归并跳过 `__tests__`） |
| [docs/rendering/](./README.md) 各文档 | 新增/更新 | `README.md` 索引与状态；`ASSET_PROVENANCE_AND_AUDIT.md` 溯源/审计/可编辑性 B/三路线；`RENDERING_PIPELINE_AND_RESEARCH.md` 图号纠偏、16 例基线、技术矩阵、工具实查；`IMPLEMENTATION_AND_UNITY_EVAL.md` G0–G6 重映射、Agent 职责、Unity 门禁；`CHARACTER_RENDERING_ARCHITECTURE.md` 机位修正/QA 自动化/G2 清单；`G0_COPY_LINE_VERIFICATION_REPORT.md` 保留 G0 基线并作为对照被引用与纠偏；本报告 `G1_DELIVERY_REPORT.md` |
| [docs/rendering/evidence/audit/](./evidence/audit/neeko_vrm_prod.json) | 新增 · 4 JSON | `neeko_vrm_prod.json`（77,465 B）、`historical_vrms.json`（657,682 B，8 个历史 VRM）、`blend_neeko_desktop_cel_inspect.json`（34,781 B，Blender 5.3 只读：57 对象 / 31 材质 / 14 图）、`blend_neeko_desktop_cel_geometry.json`（29,294 B，松散组件/包围盒/顶点组） |
| [docs/rendering/evidence/qa_g1/](./evidence/qa_g1/metrics.md) | 新增 · 16 PNG + 3 文件 | `manifest.json`、`metrics.json`、`metrics.md` 与 16 张 PNG（桌面 1080×852、移动画框 386×840）；G0 的 9 张 `evidence/rendering-lab_neeko_vrm_*.png` 保留 |

**施工注意（踩坑记录）** `[已核验]`：首次完整 QA 用浏览器视口模拟做 390×844 移动端，截出的 canvas 只有 30px 宽；改为点击 Lab 自带的“390×844 竖屏”画框按钮（`frameMode`）后 canvas 为 386×840，证明移动端用例必须走 Lab 画框而非 CDP 视口覆盖。

### 4.2 Agent 分工与边界

| 角色 | 核心职责 | 允许修改边界 | 必须交付的验证证据 | 本轮 G1 实际执行 |
| :--- | :--- | :--- | :--- | :--- |
| Rendering Core Agent | Profile Schema、材质分类、DesktopCel/FaceSDF GLSL、后处理管线 | `packages/rendering-core/**` | typecheck + 单测 + 架构不变量 | 无源码改动；只读核对 Hair Profile / FaceSDF 公式作为原理证据 |
| VRM Adapter Agent | 加载/规范化/KTX2/结构审计/释放 | `packages/vrm-adapter/**` | typecheck + 单测 + QA 加载回归 | 无源码改动；保留 G0 实现供 Lab 加载 |
| Asset & Blender Agent | 审计脚本、Blender 脚本、衍生资产、KTX2 瘦身；严禁覆盖母版 | `scripts/audit-vrm.mjs`、`scripts/blender/**`、`assets/derived/**`、`scripts/slim-neeko-vrm.mjs` | 审计 JSON、衍生 sha256/体积/显存、哈希对比 | 交付审计脚本 + 单测 + 4 份审计 JSON + 溯源结论；母版只读 |
| Lab & QA Agent | Lab 工具、机位、QA 采集与指标、证据目录 | `apps/rendering-lab/**`、`scripts/rendering-lab/**`、`docs/rendering/evidence/**` | Lab build + 16 例 manifest（0 error）+ metrics + 单测 | 机位修正 + 单测；`qa-capture.mjs` / `qa-analyze.py`；`qa_g1/` 基线 |
| Client Integration Agent | `apps/client` 薄适配、生产回归、不变量守卫 | `apps/client/**`、`tests/architecture/invariants.test.ts` | client build + 全仓测试 + 浏览器实测 | 本轮不改 client 源码；仅随全仓门禁做 typecheck/test/build 回归 |
| Docs & Evaluation Agent | 文档同步、冲突/差距、Unity 评估 | `docs/rendering/**` | 五层交付文档 + 事实分级 + 证据链接 | 同步 6 份文档并产出本报告；维护冲突/待确认清单 |

协作纪律 `[建议]`：G3 每次实验 = QA 出基线 → 单变量改动（Core 或 Asset）→ 重采 16 例 + metrics 对比 → 通过后 G5 才集成 client；单任务单目标，禁止同 PR 捆绑修 Bug 与大规模重构。

### 4.3 下一步 G2 具体原子任务（按依赖顺序）

工具前置（实查 `[已核验]`）：已装 Blender 5.3 + VRM Add-on 4.10.5、Node 22.23.1、pnpm 11.21.0、Chrome 158.0.8127.108、Anaconda Python（Pillow 12.3.0 / numpy 2.2.6）、Krita、RenderDoc（`qrenderdoc.exe`/`renderdoccmd.exe` 不在 PATH）；缺 `gltf-transform` CLI、glTF Validator、Spector.js、项目级 Playwright npm 依赖（`ms-playwright` 缓存存在）、Substance 3D Painter、`toktx`。`scripts/slim-neeko-vrm.mjs` 实际使用 `ktx2-encoder@^0.6` + `sharp@^0.35`（首次运行经 npm 安装到临时目录，当前该临时工具目录为空、可能需联网；不依赖 gltf-transform/toktx）。G2 全部任务不需要新 npm 依赖。

| 顺序 | 原子任务 | 文件范围 | 依赖与验收要点 |
| :-: | :--- | :--- | :--- |
| G2-1 | Material Inspector：按材质名去重，显示 MToon 字段、贴图槽、alphaMode/doubleSided、描边模式与世界空间宽度 | `apps/rendering-lab/src/App.tsx`、`LabViewport.tsx`、拟新增 `apps/rendering-lab/src/components/MaterialInspector.tsx` 与 `src/__tests__/material-inspector.test.ts`；必要时只读复用 `packages/rendering-core/src/materials/material-classifier.ts` 的 inspect 输出 | 无前置；对齐运行时 35 槽位与 GLB 18 材质，单测覆盖去重与字段展示；不改渲染结果 |
| G2-2 | Texture Inspector：贴图缩略图、色彩空间、分辨率、内嵌/旁挂来源、sha256 | `apps/rendering-lab/src/**`、拟新增 `apps/rendering-lab/src/components/TextureInspector.tsx` 与测试；若需运行时贴图元数据，扩展 `packages/vrm-adapter/src/**`（不引入业务逻辑） | 依赖 G2-1；无业务依赖边界测试仍通过；不读取 `process.env` |
| G2-3 | 姿态切换（T-Pose ↔ 放松站姿）+ 头部旋转控制，用于复验飘带/尾部穿模与刘海投影 | `packages/vrm-adapter/src/**`（拟新增纯函数/钩子）；`apps/client/src/engine/gesture-engine.ts` 仅薄转发（如需抽离 `writeRelaxedIdlePose`，独立提交）；`apps/rendering-lab/src/LabViewport.tsx`、`App.tsx`；`packages/vrm-adapter/src/__tests__/**`、`apps/rendering-lab/src/__tests__/pose-presets.test.ts` | 可与 G2-1/2 并行；复用 G0 `onBeforeMeasurePose`/`onPostNormalize` 钩子；验收：37 morph 名称 / 47 表情不受影响，姿态切换后 16 例 QA 无崩溃、无 console error |
| G2-4 | Lighting Studio：灯光预设保存/加载、主光方位/仰角与头转联动对比 | `apps/rendering-lab/src/App.tsx`、`LabViewport.tsx`；拟扩展 `packages/rendering-core/src/lookdev-qa.ts`（仅新增预设常量/类型）与对应单测 | 依赖 G2-3（头部旋转）；验收：保存→重置→加载后控件态与截图一致，manifest 记录 azimuth/elevation |
| G2-5 | Before/After 对比：同机位同参数 A/B 分屏或开关、参数差异列表、导出对照图 | `apps/rendering-lab/src/**`（拟新增对比组件与测试） | 依赖 G2-1、G2-4（参数源）；验收：A/B 切换不丢机位/灯光/表情状态，导出 PNG 无损 |
| G2-6 | Profile 管理：导入/导出往返校验、本地保存、与基线 diff | `packages/rendering-core/src/rendering-profile.ts`、`apps/rendering-lab/src/App.tsx`；拟新增 `packages/rendering-core/src/__tests__/rendering-profile.test.ts`、`apps/rendering-lab/src/__tests__/rendering-profile-roundtrip.test.ts` | 依赖 G2-4/5（新字段先入 schema）；验收：序列化→解析逐字段相等，非法版本/字段有明确报错 |
| G2-7 | QA 阈值门禁：基于 16 例 `manifest.json`+`metrics.json` 增加基线对比（指标阈值/可选 SSIM）、漂移报告与退出码；CI job 先 dry-run | 拟新增 `scripts/rendering-lab/qa-gate.mjs` 与 `scripts/__tests__/qa-gate.test.ts`；小幅扩展 `scripts/rendering-lab/qa-capture.mjs`（增加 `--baseline`/`--thresholds` 支持）；根 `package.json` 增加 script 入口 | 依赖 G2-1..6 稳定后采新基线；验收：阈值可配置、噪声下不误报、0 runtime error 仍由 `qa-capture.mjs` 退出码 2 保证；CI 阻断接线待确认 |

---

## 五、验收

### 5.1 命令与结果 `[已核验]`

| 检查项 | 命令 | 结果 | 备注 |
| :--- | :--- | :--- | :--- |
| 类型检查 | `pnpm typecheck` | **exit 0** | 覆盖全部 workspace + `tsconfig.scripts.json` + `tsconfig.tests.json` |
| 全仓测试 | `pnpm test` | **PASS 123 文件 / 762 用例**（对账修订后全量重跑，exit 0）；G1 交付轮为 **123 文件 / 757 用例** | 用例净增 5：`audit-vrm.test.ts` 1→5、`camera-presets.test.ts` 5→6；交付轮较早一次全量运行出现 2 个既有计时敏感失败（`memreal-bench-eval.test.ts`、`tests/eval/platform/__tests__/platform.test.ts`），孤立重跑与随后全量均通过 |
| Lab 构建 | `pnpm --filter @neeko/rendering-lab build` | **PASS（1.18s）** | — |
| Client 构建 | `pnpm --filter @neeko/client build` | **PASS（1.22s）** | 本轮未改 client 源码，仅验证 G0 薄适配可构建 |
| 定向单测（对账修订后复跑） | `pnpm exec vitest run scripts/__tests__/audit-vrm.test.ts apps/rendering-lab/src/__tests__/camera-presets.test.ts` | **2 文件 / 11 用例通过** | audit-vrm 5 + camera-presets 6（含 1 个新增夹取/非法测量用例与 2 个零业务依赖边界） |
| 类型检查（对账修订后复跑） | `pnpm typecheck` | **exit 0** | 覆盖 scripts 测试 TS 类型 |
| 资产审计 | `node scripts/audit-vrm.mjs apps/client/public/models/neeko.vrm --json …` + 8 历史 VRM + Blender 5.3 后台只读 | **通过** | 产出 `evidence/audit/*.json` 4 份；母版未写入 |
| QA 采集 | `node scripts/rendering-lab/qa-capture.mjs --start-dev --out docs/rendering/evidence/qa_g1` | **16 例完成，console error 0 / exception 0** | 见 5.2；跑完自动停 dev server |
| QA 指标 | `python scripts/rendering-lab/qa-analyze.py docs/rendering/evidence/qa_g1` | **通过** | 产出 `metrics.json` / `metrics.md` |

### 5.2 16 例 QA 基线与关键指标 `[已核验]`（数据源：[manifest.json](./evidence/qa_g1/manifest.json) · [metrics.md](./evidence/qa_g1/metrics.md) · [metrics.json](./evidence/qa_g1/metrics.json)）

16 例 = 9 固定机位（`front_full`、`face_closeup`、`left_45`、`right_45`、`left_side`、`right_side`、`back`、`hair_closeup`、`eye_closeup`）+ 3 表情（`expr_happy` Happy 0.85、`expr_blink` Blink 1.0、`expr_mouth_aa` Mouth Aa 0.8）+ 2 光扫（`face_light_sweep_neg60` / `pos60`）+ 1 夜景（`night_lamp_rim`，左 45° + 台灯夜景）+ 1 移动剪影（`mobile_390x844_silhouette`，390×844 画框 + Silhouette 视图）。采集条件：Chrome 158 headless、视口 1440×900 DPR 1、基线 Profile（主光方位 36°/仰角 44°）、默认表情全 0。

| 用例组 | 尺寸 | DC / Tris | FPS（单次读回） | 指标摘要 |
| :--- | :--- | :--- | :--- | :--- |
| 9 固定机位 | 1080×852 | DC 61 / Tris 167,293 | 116–117（`eye_closeup` 单次 92） | **场景背景差分区**占比† 38.24%（`right_side`）–69.96%（`eye_closeup`）；全 16 例全帧与统计区 0 过曝；`face_closeup` 皮肤均值 RGB **127.22 / 113.81 / 113.36**、皮肤 R 截顶 0.0%；固定 `hairCrown` 采样框（含背景/猫耳/皮肤像素，非纯头发掩膜）中性亮斑‡：face 框 **8.793%**、hair_closeup 框 **6.413%** |
| 3 表情 | 1080×852 | DC 61 / Tris 167,293 | 116 / 112 / 116 | 相对 `face_closeup` 变化像素：happy **1.21%**（meanAbsDiff 0.324）、blink **1.93%**（0.651）、mouth_aa **0.14%**（0.072，变化弱）；blink 后面部均值 RGB 139.73 / 121.0 / 119.16 |
| 2 光扫 | 1080×852 | DC 61 / Tris 167,293 | 116 / 116 | `-60°` 相对基线改变 **27.14%** 像素（meanAbsDiff 2.847）；`+60°` 改变 **10.53%**（1.38）；`-60° vs +60°` 改变 **30.34%**（3.219） |
| 夜景台灯 | 1080×852 | DC 61 / Tris 167,293 | 118 | 场景背景差分区†均值 RGB 111.71 / 104.02 / 122.75，p95 亮度 0.5348，0 过曝 |
| 移动剪影 | 386×840 | **DC 43 / Tris 167,275** | 116 | 场景背景差分区† 63.72%（含 Loft 地面/光晕，非角色掩膜），背景差分区均值 RGB 24.74 / 26.24 / 37.11，p95 0.2836，0 过曝 |
| 全部 16 例 | — | — | 92–118（中位 116；`eye_closeup` 92、`expr_blink` 112） | `clippedAnyChannelPct = 0.0%`（全帧复算亦 0，最大通道 203）、皮肤 `clippedRedPct = 0.0%`、console error 0、exception 0 |

† `metrics.json` 的 `foregroundPct` / `foreground` / `bboxForegroundPct` 为“与左上角中位背景色 max-channel 差 >14”的**场景背景差分**统计（Loft 地面与光晕会并入，16 例 bbox x 均为 [0,100]），**不是角色抠像掩膜**；上表沿用该区域数值但改标为“背景差分区”，G2 需改用背景板/剪影掩膜重算。
‡ `hairCrown` 为固定归一化矩形框内全部像素均值（luma>0.42 且 sat<0.38）：`face_closeup` 框 (0.30,0.12,0.70,0.38)=95,904 px（23.91% 像素在背景差分掩膜之外）；`hair_closeup` 框 (0.20,0.25,0.80,0.68)=237,168 px（53.7% 在掩膜之外，包含背景、猫耳内毛与脸皮肤）。只能作同机位相对基线。

**机位修复目检** `[已核验]`：`hair_closeup` 头顶留白由约 37% 降至约 22%（[hair_closeup.png](./evidence/qa_g1/hair_closeup.png)）；`eye_closeup` 双眼回到画面中心（[eye_closeup.png](./evidence/qa_g1/eye_closeup.png)）。**视觉问题仍存**（属 G3 处理对象）：[hair_closeup.png](./evidence/qa_g1/hair_closeup.png) / [face_closeup.png](./evidence/qa_g1/face_closeup.png) 头发灰白硬边亮斑、外套三角刻面、袖带/飘带与尾部穿模、腿部红线。

### 5.3 事实分级与证据索引

| 级别 | 含义 | 本轮代表事实 | 证据 |
| :--- | :--- | :--- | :--- |
| `[已核验]` | 命令/哈希/截图实测 | 42,350,076 B；sha256 `2af07c6ec1a8f1a0…`；12 内嵌 PNG 哈希全匹配本地文件（11 张 `desktop_textures` + 1 张 `lookdev_maps/head_outline_mask_128.png`）；嵌入图 33,620,745 B（79.4%）；原始 RGBA8+mip 显存估算 195,821,564 B = 186.75 MiB；16 例 0 error / 全帧 0 过曝 | [neeko_vrm_prod.json](./evidence/audit/neeko_vrm_prod.json)、[manifest.json](./evidence/qa_g1/manifest.json)、[metrics.md](./evidence/qa_g1/metrics.md) |
| `[源码]` | 代码/脚本确认 | Hair Profile `uCelHeadUpWorld` + ring1/ring2 公式；MToon 跳过 PBR 覆盖；QA 采集/分析逻辑；机位锚点公式 | [desktop-cel-shader.ts](../../packages/rendering-core/src/shaders/desktop-cel-shader.ts)、[material-classifier.ts](../../packages/rendering-core/src/materials/material-classifier.ts)、[qa-capture.mjs](../../scripts/rendering-lab/qa-capture.mjs)、[camera-presets.ts](../../apps/rendering-lab/src/camera-presets.ts) |
| `[资产]` | VRM / `.blend` 结构检查 | 129 节点 / 7 mesh / 23 primitive / 83,959 tris / 66,121 verts / 122 joints / 54 人形骨（15 必需骨齐全，含 eye.L/R；可选 jaw 缺失）+ 19 `*_CharakitEnd`；18 MToon 全 OPAQUE 2S、12 个描边材质定义（17 个描边 primitive → 17 个 outline 克隆，共 35 槽位）、0 MatCap、0 ShadingShiftTex；无 TANGENT/TEXCOORD_1/COLOR；37 个 morph 名称 = 1 个未使用 `Basis.001` + 36 个 `EA_*`（`head_00033.001` 8 primitive 共 296 target）、47 表达式全为 morph 绑定（绑定索引 1..36）；Spring 19/67/16/11（5 hair×4 + 5 ribbons/18 + 8 skirt×3 + tail×5）；blend 122 骨、Head 38 shape keys（Basis + 37 导出 morph）43 组件、tail 孤立 3 顶点 1 面、skirt 3 顶点/7 顶点小碎片、ribbons 7 组件、未导出 Cube(12 tris, `hide_render=false`) 与 EA_MaskSkin(1,824 tris, 12 shape keys, `hide_render=true`)；blend 共 57 对象 / 31 材质 / 14 图像 | [neeko_vrm_prod.json](./evidence/audit/neeko_vrm_prod.json)、[historical_vrms.json](./evidence/audit/historical_vrms.json)、[blend inspect](./evidence/audit/blend_neeko_desktop_cel_inspect.json)、[blend geometry](./evidence/audit/blend_neeko_desktop_cel_geometry.json) |
| `[推断]` | 技术推断 | 高光斑块由全局 headUp 近似 + 高次幂环 + 亮块 mask 共同造成；烘焙光照经 MToon 叠加形成双层色阶；导数切线导致法线逐面片跳变 | 见 §2.2/§2.3/§2.4，待 G3 A/B 验证 |
| `[假设]` | 待验证 | ±60° 光扫不对称源于 FaceSDF/ambient 稀释；`*_clean` 母图去刻面是否足够；放松站姿下飘带/尾部是否仍穿模；Head 自定义法线是否为平滑代理 | 见“待确认清单” |
| `[建议]` | 尚未实施 | KTX2 衍生包、BaseColor 清理与遮罩重建、TANGENT/拆眼、G2 工具、Unity 对照 | 见 §3、§4.3 |

**证据注（对账修订）**：① `historical_vrms.json` 由修复多 mesh morph 名称聚合前的脚本生成：`neeko.original-uncompressed.vrm` / `neeko_v2_cyber_prodigy.vrm` / `neeko_v1_intern_maid.vrm` 的 `totals.uniqueMorphTargetNames` 记为 6（三个 mesh 应并集为 59+1+6=66），`neeko_stage2_cel.vrm` 记为 7（应为 74+1+7=82）；脚本已修复并新增多 mesh 单测，按“证据只读”原则未覆盖原 JSON。② `blend_neeko_desktop_cel_inspect.json` 另记录：骨架携带审查态 `vrm_meta`（`vrm_name:"Motion review"`、`version:""`、`authors:["__CHARAKIT_REVIEW__"]`、`modification:"prohibited"`）与 `vrm_err: TypeError('Vrm1ExpressionsPresetPropertyGroup' object is not iterable)`；57 对象 = 9 MESH + 1 ARMATURE + 45 EMPTY（19 `EA_MaskFollower` + 8 `EA_MaskPoint` + 18 `*Collider*`）+ 1 CAMERA + 1 LIGHT；31 材质 = 18 导出 + 12 `MToon Outline (…)` + `Material`；14 图像 = 12 打包 FILE + `Render Result` + `Viewer Node`。③ `neeko_vrm_prod.json` / `historical_vrms.json` 中为旧版脚本写出的机内绝对路径与 `null` 占位字段（`glb.jsonChunkBytes`、`vrm.missingHumanBones`）同样保留原样；新跑脚本输出 cwd 相对路径并填充这两字段。④ `qa_g1/metrics.json` 与 `metrics.md` 仍是对账前脚本的产物（旧表头/旧 pair 标题，数值不变；修订后的 `qa-analyze.py` 在临时副本上复算得到相同数值与相同 6 组 pairs，仅新增 `method` 口径元数据、脚注与 `pairsSkipped`），按“证据只读”未覆盖证据目录；重跑 analyzer 即可刷新文案。

### 5.4 与用户 13 个文档主题的覆盖矩阵 `[已核验]`

| # | 主题标识 | 承载文档与章节 | G1 状态 / 证据锚点 |
| :-: | :--- | :--- | :--- |
| 1 | `CHARACTER_RENDERING_ARCHITECTURE` | [CHARACTER_RENDERING_ARCHITECTURE.md](./CHARACTER_RENDERING_ARCHITECTURE.md) §1 | 已覆盖：五域职责与边界 |
| 2 | `MODULE_BOUNDARIES` | 同上 §2 | 已覆盖：单向依赖、dedupe、invariants 守卫 |
| 3 | `RENDERING_CORE_API` | 同上 §3 | 已覆盖：7 大能力模块 + Profile v1.0 Schema |
| 4 | `RENDERING_LAB_MVP` | 同上 §4 + 本报告 §4.3 | 已覆盖：G0 MVP 现状、G1 机位/QA 增补、G2 工具清单（未实施标注） |
| 5 | `EXTRACTION_ROADMAP` | 同上 §5 | 已覆盖：G0 三切片与复跑事实 |
| 6 | `ASSET_PROVENANCE` | [ASSET_PROVENANCE_AND_AUDIT.md](./ASSET_PROVENANCE_AND_AUDIT.md) §1 | 已覆盖：Tripo → Blender → CharaKit → Charakuru → VRM 链、缺失清单、授权风险 |
| 7 | `VRM_ASSET_AUDIT` / `ASSET_EDITABILITY` | 同上 §2–§5 | 已覆盖：逐项审计表、可编辑性综合 **B 级**、问题→资产证据映射 |
| 8 | `ASSET_PIPELINE` | 同上 §6 | 已覆盖：Immutable Source Policy + KTX2/清理/重构三路线 |
| 9 | `RENDERING_PIPELINE_AUDIT` | [RENDERING_PIPELINE_AND_RESEARCH.md](./RENDERING_PIPELINE_AND_RESEARCH.md) §1 | 已覆盖：运行时事实、16 例实测基线、图1 vs 图2 根因矩阵 |
| 10 | `RENDERING_TECHNICAL_RESEARCH` | 同上 §2–§3 | 已覆盖：五类阴影技术澄清、14 项技术矩阵、头发三路线、控制贴图流程 |
| 11 | `RENDERING_QA_SPEC` | 同上 §4 | 已覆盖：16 例固定条件/指标/回归门禁现状（CI 阈值门禁未接线，G2-7） |
| 12 | `TOOLING_REQUIREMENTS` | 同上 §5 | 已覆盖：已装/缺失/替代/运行条件 |
| 13 | `IMPLEMENTATION_ROADMAP` / `AGENT_TASK_BREAKDOWN` / `UNITY_MIGRATION_EVALUATION` | [IMPLEMENTATION_AND_UNITY_EVAL.md](./IMPLEMENTATION_AND_UNITY_EVAL.md) §1–§3 | 已覆盖：G0–G6 路线与回滚、Agent 职责表、Unity 四维门禁（当前不迁移） |

### 5.5 与原始目标的冲突/差距清单表

| # | 事项 | 类型 | 当前处理 / 去向 |
| :-: | :--- | :--- | :--- |
| C1 | 图号方向写反（G0 版“图1 当前 / 图2 目标”） | 冲突·已修 | 统一为图1 = 高质量二次元参考设定图、图2 = 当前 Three.js 实际截图 |
| C2 | 旧 G2–G5 路线与用户 G0–G6 定义不一致 | 冲突·已重映射 | 保留全部既有技术任务与代码，按用户定义归位（见 [IMPLEMENTATION_AND_UNITY_EVAL.md](./IMPLEMENTATION_AND_UNITY_EVAL.md) §1.1） |
| C3 | Face SDF 旧文档列 P0，用户矩阵为 P2 | 冲突·已重标 | 降为 P2；现有 FaceSDF 代码与默认开关保留，G4 按需精校 |
| C4 | 旧 lookdev“59+ morph targets / 3 outline 材质”与当前资产不符 | 冲突·已纠正 | 当前为 37 个 morph 名称（1 未使用 `Basis.001` + 36 `EA_*`）/ 47 表达式、12 个描边材质定义（17 个 outline 克隆，运行时 18+17=35）；旧表述属 VRoid/历史谱系 |
| C5 | Tripo 原始 GLB/FBX/任务记录、Charakuru 项目记录本机缺失 | 差距·不可补齐 | 仅以材质名/骨架/节点/元数据占位指纹定性溯源，列缺失清单 |
| C6 | 16 例 QA 已自动化，但阈值/SSIM 对比与 CI 阻断未接线 | 差距·G2 | 已具备一键采集 + 指标 + 0 error 退出码；阈值门禁列 G2-7 |
| C7 | `apps/client` 浏览器交互本轮未重跑 | 差距·回归范围 | 仅验证 typecheck/test/build；语音/房间行为沿用 G0，G5 集成时重测 |
| C8 | 授权元数据占位/限制（`__CHARAKIT_REVIEW__`、`version:"undefined"`、`avatarPermission: onlyAuthor`、`commercialUsage: personalNonProfit`、`modification: prohibited`、`allowRedistribution: false`、`creditNotation: required`、四项 `allow*Usage: false`） | 差距·待确认 | G1 只报告不修改；对外分发前由负责人确认后母版修正重导；再分发被禁止且要求署名 |
| C9 | KTX2 瘦身未执行（`scripts/slim-neeko-vrm.mjs` 用 `ktx2-encoder`+`sharp`，临时工具目录为空；本机无全局 gltf-transform/toktx） | 差距·G3 | 列入 G3 第一项；衍生输出到 `assets/derived/` |
| C10 | Lab 默认 T-Pose 非 `apps/client` 放松站姿 | 差距·G2 | 飘带/尾部穿模是否 T-Pose 特有未定；G2-3 加姿态切换后复验 |
| C11 | QA 指标口径：`foreground*` 为场景背景差分（含地面/光晕），`hairCrown` 为固定框含背景/猫耳/皮肤像素；已落盘 `historical_vrms.json` 多 mesh `uniqueMorphTargetNames` 旧值 | 差距·已标注（证据未覆盖） | 文档按真实口径重标；`qa-analyze.py` 加 method/脚注/子集 pairs 支持，`audit-vrm.mjs` 修复并加单测；按“证据只读”保留旧 JSON，掩膜口径重采列入 G2/G3 |
| C12 | 两个附带 VRM（`neeko.original-uncompressed.vrm`、第三方 `sample_anime.vrm`，后者 CC_BY_NC_SA）位于 `apps/client/public/models/` 静态直出目录 | 差距·分发风险 | 已补入溯源表并标注；对外分发前移出静态目录或显式记录来源/许可 |

### 5.6 回滚方式
- **母版未动** `[已核验]`：`D:/Neeko-project` 与 `D:/Neeko-rendering-lab` 的 `.blend` / `.vrm` / `desktop_textures` 本轮全部只读；生产 VRM sha256 已入审计 JSON，可用于复核。`assets/derived/` 本阶段尚未生成任何衍生资产。
- **副本未提交** `[已核验]`：worktree 零 commit、零 push，`D:/Neeko-rendering-lab` 保持原 G0 修改状态。整轮回滚 = 丢弃副本 worktree 或直接删除未跟踪新增目录（`apps/rendering-lab/`、`packages/rendering-core/`、`packages/vrm-adapter/`、`scripts/rendering-lab/`、`scripts/audit-vrm.mjs`、`scripts/__tests__/audit-vrm.test.ts`、`docs/rendering/`）。
- **单文件还原**：G0 已跟踪修改（`apps/client` 9 文件、`pnpm-lock.yaml`、`tests/architecture/invariants.test.ts`）可用 `git checkout -- <path>` 单文件回退；G1 唯一改动的源码文件是 `apps/rendering-lab/src/camera-presets.ts`（**4 处锚点逻辑**：`hair`/`eye` 的 `targetYOffsetMeters` 由 0.04/0.025 改为 0.005/0.002，`resolveTargetY` 的 `hair`/`eye` 两个分支改为头部中心/眼高并在加偏移后夹取到 `safeHeight`）及其单测 `__tests__/camera-presets.test.ts`（锚点断言与新增夹取用例耦合）。因整个 `apps/rendering-lab/` 为未跟踪新增，未提交前 `git checkout -- apps/rendering-lab/src/camera-presets.ts` 无法还原，必须把 `camera-presets.ts` 与 `camera-presets.test.ts` 一并从 G0 副本恢复，或先提交 G0/G1 后用 `git revert` / `git checkout <G0-commit> -- <两文件>` 还原。`docs/rendering/` 与 `evidence/` 为纯文档/证据，可整目录移除。

---

## 与原始目标的差异与冲突处理

1. **图号方向反转已修正**：G0 版文档曾把“图1（当前）vs 图2（目标）”写反；本轮在 [RENDERING_PIPELINE_AND_RESEARCH.md](./RENDERING_PIPELINE_AND_RESEARCH.md) 顶部明确约定 **图1 = 高质量二次元角色多角度设定图（目标参考），图2 = Neeko 当前 Three.js 实际运行截图**，并统一 §1.3 根因矩阵的表述。
2. **Roadmap G2–G5 重映射**：用户原始定义为 G0 架构、G1 资产审计、G2 Lab 工具、G3 基础画质、G4 专用 Shader（条件）、G5 生产集成、G6 引擎评估；G0 版文档曾用“G2 面部与阴影 → G3 头发 → G4 描边眼部 → G5 12+ 视角回归”。处理：**不删除任何任务或已完成代码**，按用户定义归位——KTX2/贴图清理/法线切线进入 G3/G4，QA 地基提前到 G2，逐项映射见 [IMPLEMENTATION_AND_UNITY_EVAL.md](./IMPLEMENTATION_AND_UNITY_EVAL.md) §1.1。
3. **Face SDF 优先级降级但保留代码**：旧文档列 P0，用户矩阵 P2（与 Anisotropic Hair Shader 同列）。处理：文档重标 P2；`packages/rendering-core/src/shaders/face-sdf-shader.ts` 与 `faceSdf.enabled: true` 默认行为不变，G3 先用开关 A/B 判断其对面部明暗/光扫不对称的真实贡献，G4 再决定是否精校或重生成 SDF 贴图。
4. **旧 lookdev 表述纠正为当前资产事实**：早期文档沿用 LookDev V2 的“59+ morph targets / 66 total”“3 个 outline 材质”；`[已核验]` 当前生产资产为 37 个唯一 morph 名称（296 个 primitive target）、18 预设 + 29 自定义 = 47 个表达式、12 个 `worldCoordinates` 描边材质。历史审计 JSON 显示 3 个 outline 常见于 VRoid v1/v2 等旧谱系，已明确区分。
5. **Tripo / Charakuru 原始记录缺失**：本机搜索未找到 Tripo 原始 GLB/FBX/OBJ、4K 原图、任务/模型 ID 记录，也未找到 Charakuru `projects/`、`local/config.json`、`.charakit` 等项目数据。因此溯源结论仅基于可核验指纹（`tripo_mat_01a25928*`、`*_clean` 贴图名、`CharaKit_Weights_2fbfeb71_Rig`、19 个 `*_CharakitEnd`、`__CHARAKIT_REVIEW__` 出现于 `export-review.py` / `integrate-expressions.py` 的写入逻辑与 `public/review-vrm.mjs` 的校验拒绝逻辑，均属 Charakuru 审查工具链，charakuru-1.1.1 无此字符串），不编造缺失链路。
6. **QA 16 例已落地，但 CI 门禁未接线**：本轮交付 `qa-capture.mjs` + `qa-analyze.py` + `qa_g1/` 基线，`qa-capture.mjs` 遇到 console error/exception 会返回非零退出码；但像素阈值/SSIM 基线对比、阈值配置、CI job 阻断尚未实现，已列为 G2-7，不把“有脚本”写成“有 CI 门禁”。
7. **`apps/client` 浏览器交互本轮未重跑**：G1 只对 `apps/client` 做了全仓 typecheck/test/build 与构建验证，没有重新拉起浏览器实测语音、麦克风、房间状态与放松站姿；生产集成与客户端实测统一归 G5，避免把 G0 的浏览器实测结论当作本轮新证据。

---

## 待确认清单

| # | 待确认事项 | 现状与已知证据 | 下一步验证 | 阶段 |
| :-: | :--- | :--- | :--- | :-: |
| Q1 | 腿部红色竖线的 UV/贴图来源 | 左右 45° 与侧面截图可见沿腿纵向红线；`[假设]` 为 `lower_desktop_2048.png` 贴图接缝或烘焙边线，尚未定位到具体 UV 像素 | Blender UV 视口核对 + 贴图逐像素直查（只读），定位后决定改贴图或改 UV | G2/G3 |
| Q2 | 放松站姿下飘带/尾部是否仍悬空/穿模 | Lab 默认 T-Pose（模型原生姿态）；`[资产]` `Spring_04_ribbons` 7 个松散组件（ArmStrap_R×2、Wrist_L×2、Cuff_R×1、Hip_L z 0.537–1.018、Hip_R z 0.539–0.969），`Spring_03_tail` 含 1 个孤立三角碎片；T-Pose 下悬空/穿模已确认 | G2-3 加“松弛站姿切换”后重采 16 例，对比 `writeRelaxedIdlePose` 前后 | G2 |
| Q3 | 头发高光斑块的三因子贡献比例 | `[源码]` DesktopCel Hair 双环高次幂 + `uCelHeadUpWorld` 近似；`[已核验]` 旁挂 `neeko_hair_spec_mask.png` 与 `hair_spec_mask_1024.png` 同哈希；固定 `hairCrown` 采样框中性亮斑 8.793% / 6.413%（框含背景/猫耳/皮肤像素，非纯头发掩膜）；三者贡献未拆 | G3 A/B：单独关闭 DesktopCel 头发高光、降权/调幂次、替换或关闭 mask，逐项记录指标；作门禁前先把固定框改为头发掩膜 | G3 |
| Q4 | `FaceSDF` 旁挂贴图来源与时效 | `apps/client/public/models/neeko_face_sdf.png` 64,812 B，sha256 `2e07232c99dd766c…`（与临时备份同哈希）；生成脚本未找到，是否匹配当前 Head 法线与 37 morph 未验证 | 追溯生成脚本/参数；G3 做 SDF 开关 A/B 与光扫复测，必要时用当前 Head 重烘 | G3/G4 |
| Q5 | Head 自定义法线质量 | `.blend` 中 Head 等导出对象 `has_custom_normals=True`，但未证实是否为平滑代理法线，也未可视化对比三角碎影 | Blender 法线可视化 + 光扫 ±60°/±30° 头转复测；若需重传按 Shape-Key-Safe 流程 | G3/G4 |
| Q6 | 主光 ±60° 扫掠不对称原因 | `[已核验]` -60° 改变 27.14%、+60° 改变 10.53%、-60° vs +60° 30.34%；`[假设]` 与 FaceSDF 通道、方位符号/头骨朝向、高 ambient/IBL 稀释有关 | G3 用 FaceSDF 开关、ambient/IBL 与主光方向 A/B 逐项排除 | G3 |
| Q7 | 授权元数据与对外分发范围 | GLB 原文：`authors: ["__CHARAKIT_REVIEW__"]`、`version: "undefined"`、`avatarPermission: onlyAuthor`（审计规范化字段 `allowedUserName`）、`commercialUsage: personalNonProfit`、`modification: prohibited`、**`allowRedistribution: false`、`creditNotation: required`**、四项 `allow*Usage: false`（原文无 `thumbnailImage` 键） | 负责人确认后，在母版 `.blend` 填写真实作者/版本/许可再导出；G1 不擅自修改 | 对外分发前 |
| Q8 | 移动真机性能与内存 | 仅有桌面 headless 的移动画框数据（386×840、DC 43 / Tris 167,275 / FPS 116）与原始口径显存估算 186.75 MiB，无真机采样 | G3 KTX2 衍生包后在目标真机测 FPS/内存/热降频，再决定 AA/后处理档位 | G3/G5 |
| Q9 | QA 指标口径（掩膜/固定框）与附带资产位置 | `foregroundPct`/前景均值/p95/`bboxForegroundPct` 为场景背景差分（含 Loft 地面/光晕，非角色掩膜）；`hairCrown` 为固定矩形框均值（含背景/猫耳/皮肤像素）；`desktop_maps/` 7 张 AO/MatID 未打包未引用；`sample_anime.vrm`（CC_BY_NC_SA）与 `neeko.original-uncompressed.vrm` 仍在 `public/models/` | G2 先加空场景背景板或剪影掩膜（及头发掩膜）重算并重采基线；确认 `desktop_maps` 来源；对外分发前移出附带 VRM 或显式标注来源/许可 | G2/分发前 |
