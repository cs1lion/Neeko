# 头发与配饰实验计划草稿（HAIR_ACC_EXPERIMENT_PLAN）

> 状态：计划草稿（未执行、未改生产路径、不启动服务器）。配套研究：[`HAIR_ACC_RESEARCH_DRAFT.md`](./HAIR_ACC_RESEARCH_DRAFT.md)。
> 分级约定：`[源码]` / `[已核验]` / `[实测]` / `[资产]` / `[推断]` / `[待确认]`。**本文的 Lab 模式名、文件名、阈值、停留时长均为设计建议（未实测）；当前代码只实现了 `celExtension.hairSpecScale`（0..2，默认 1）与既有 `DesktopCel` Metal/Crystal/Cloth 分支**[源码]。不得把计划表当作已实现功能或已测结果。

## 1. 固定控制（所有 A/B 共用；任一漂移即作废重采）

| 类别 | 固定值 / 规则 | 证据 |
| :--- | :--- | :--- |
| 模型 | `apps/client/public/models/neeko.vrm`，42,350,076 B，sha256 `2af07c6ec1a8f1a0…`（记录全哈希）；83,959 tris / 66,121 verts；7 mesh / 23 primitive；18 MToon 全 OPAQUE 2S；无 TANGENT/TEXCOORD_1/COLOR | `[已核验]`/`[资产]` |
| 角色姿态/表情 | 表情权重全 0；姿态/头转状态按块显式固定：`HP-0`=T-Pose、头 0°/0°；`HP-R`=放松站姿；`HP-Y+/-`=放松 + yaw ±35°；`HP-P`=放松 + pitch down 12°；每状态切换后 SpringBone 复位并稳定等待 | `[源码]`（G2 姿态控制） |
| 机位 | 既有 preset：`hair_closeup`（az 28°, el 18°, fov 28, target hair）、`face_closeup`（0°, 2°, fov 28, target head）、`left_45`、`right_45`、`back`、`front_full`、`eye_closeup`；同一 preset 全组复用，禁止手拖 camera；配饰专用特写（见 §4）若 Lab 未实现，用固定归一化 ROI 兜底并注明局限 | `[源码]`（`camera-presets.ts`） |
| 呈现 | 1440×900 视口 → canvas 1080×852（DPR 1，桌面）；移动仿真 390×844 → canvas 386×840；同 Chrome 版本、同机器、无自动转台、同一 `canvas.toDataURL('image/png')` 无损采集 | `[已核验]`（QA 规范） |
| 色彩管理 | AgX，exposure 0.98，output sRGB；Base/Shade 贴图 sRGB；Normal、Spec Mask、Sidecar、Flow/Art Mask 设 NoColorSpace；PMREM = RoomEnvironment，`environmentIntensity=0.28`；禁止中途改色彩空间/曝光 | `[源码]`/`[已核验]` |
| 光照（默认） | 主光 az 36° / el 44° / int 1.15 / `#fff5e8`（`LS-F`）；rim az+150 / el 28 / int 1.15 / `#9e78ff`；Lab default hemi sky `#f4ecff` / ground `#3b3552` / int 0.72；主光 castShadow 4096、bias −0.00018、normalBias 0.012 | `[源码]`（`LabViewport.tsx`、`rendering-profile.ts`） |
| 光照状态（相对固定） | `LS-F`=基线（36°/44°）；`LS-L`=36−60=`-24°`、el 44°（对应既有负向 sweep 语义）；`LS-R`=36+60=`96°`、el 44°；`LS-B`=36+180=`216°`、el 44° 且 **rim int=0**（隔离背光/透光）；可选 `LS-BR` 同 `LS-B` 但 rim 恢复 1.15。除 `LS-B` 外 rim 默认；所有状态用同一设定并写 manifest | `[源码]`/设计建议 |
| 后处理 | 与基线一致：MSAA4 HalfFloat RT；BloomGuard off；UnrealBloom threshold 1.8 / strength 0.18 / radius 0.34 half-res；Vignette 0.08；SMAA on；CAS 0.22；禁止为 A/B 单独调锐化/曝光 | `[源码]`/`[已核验]` |
| 背景 | `BG-D` = Lab 默认暗背景 `#131622` + 地板 `#262b3d` + 网格（与既有证据一致）；`BG-N` = 建议的 Lab-only 中性平灰背景（如 `#6B707A`，隐藏地板/网格，其余光/后处理不变）用于暗飘带/暗头发边缘与客观掩膜；**若 BG-N 夹具未实现则 `[待确认]`，该块仅用 BG-D 并记录缺失，不得临时改曝光/灯光代偿** | `[源码]`/`[待确认]` |
| 采证稳定性 | 每状态切换后等待 3.0 s，再采一次；0.5 s 后重复采，若两帧差异 >0.2% 像素或 DC/Tris 不一致则延长等待重采（G3 特写曾因 SpringBone 收敛采用 2.5 s+1.8 s 稳定复采）；同组 A/B 在同一浏览器会话内先重采基线，再切候选，禁并发其他 agent 改代码 | `[实测]`（G3 等待经验）/设计建议 |
| 视角/掩膜 | 头发语义掩膜：用既有 silhouette/unlit 视图或 Lab 新增只读 mask 输出生成同机位头发掩膜，不用固定矩形框充当“纯头发”；配饰 ROI：优先并行轨道隔离诊断图与像素掩膜，否则固定归一化框并记录框坐标/含背景比例。`isolate_*.png` 与掩膜在检查时尚未落盘，`[待确认]` | `[源码]`/`[待确认]` |

## 2. 拟新增 Lab 配置（仅提案；当前未实现）

| 组 | 配置键（拟） | 取值 | 说明 |
| :--- | :--- | :--- | :--- |
| 头发 | `hair.mode` | `baseline`（保留 spec1）、`spec0`（现 `hairSpecScale=0`）、`art_mask`、`flow_single`、`flow_dual`、`flow_dual_color` | 仅作用于 `DesktopCelProfile.Hair` 的非描边片元；`baseline/spec0` 现在即可做，其余需先实现注入+sidecar 载入；任何模式不得作用于 Crystal/Cloth/Metal |
| 头发 | `hair.flowMap` / `hair.highlightMask` / `hair.strandMask` | 1024² NoColorSpace sidecar；编码与 UV 方向需在 manifest 写明 | 共享缓存 `.cache/neeko_textures/hair_flow_rgba_v1.png`、`hair_strand_mask_v1.png` 仅原型 `[待确认]`，不得冒充已验证；无有效 Flow 时 flow 模式必须硬回退 `art_mask` 或禁用并标红，不得回退 `headUp` |
| 头发/接触 | `hair.castShadow`、`face.receiveShadow` | off/on（默认 off/on，与当前 Lab 源码一致：VRM mesh 未设阴影标志）；开启时只对非描边 Hair 两 primitive 设 castShadow | 需 Lab-only 夹具；预算估计 +33,403 shadow tris（不含 outline）`[推断]`，单独成块评估 |
| 配饰 | `accessory.mode` | `baseline`、`stylized_v1`、`metal_only`、`crystal_only`、`ribbon_only`、`crystal_resin` | `metal_only/crystal_only/ribbon_only` 为单因素消融；`crystal_resin`=`stylized_v1` 下 Crystal 用树脂分支；Ribbon 仅通过 `Spring_04_ribbons` 的 2 个 primitive clone/role 生效，禁止修改全局 `Cloth_Dark_*` |
| 配饰 | 可选 `crystal.zoneMask` | NoColorSpace sidecar；R=水晶面、G=金环/夹 | 当前没有；仅当隔离诊断显示金环被 Gem 虹彩/透光污染时触发，且单独记为 +1 采样消融 |

## 3. B 套件：头发（Highlight / Color / Stability / Contact）

### 3.1 B 矩阵

| 块 | 模式 | 机位与姿态 | 光照 | 背景 | 预期结果与观察点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **B-P0 三分钟复核** | `baseline`, `spec0` | `hair_closeup`, `face_closeup` × `HP-0` | `LS-F` | `BG-D` | 复现 G3：`spec0` 去除灰白硬斑，均值下降、clipped=0、DC/Tris 不变；作为所有后续块的当轮基线锚点 |
| **B-P1 设计高光** | `spec0`, `art_mask`, `flow_single`, `flow_dual`, `flow_dual_color` | `hair_closeup`, `face_closeup` × `HP-0` | `LS-F` | `BG-D` + `BG-N`（若可用） | 比较“干净但哑”vs 单弧/双弧/多层彩弧/艺术带；高光应沿发束、有宽窄层次、不覆盖整头、不中性白 |
| **B-P2 光线/视角稳定** | `art_mask`, `flow_single`, `flow_dual`, `flow_dual_color` | `hair_closeup`, `face_closeup` × `HP-0`；另加 `HP-Y+/-` 于 `LS-F` | `LS-F`, `LS-L`, `LS-R`, `LS-B`（可选 `LS-BR`） | `BG-D` | 连续光扫时高光平滑移动/淡入淡出、无突跳/成分突增；`art_mask` 允许亮度门控但不应在 yaw±35° 出现“贴图钉死/突然消失”；`LS-B` 下主弧退场、背光边光克制 |
| **B-P3 弯曲发束** | `art_mask`, `flow_single`, `flow_dual`, `flow_dual_color` | `left_45`, `back`, `hair_closeup`；`HP-R`、`HP-Y+/-`（放松双马尾/卷发/丸子） | `LS-F`, `LS-R`, `LS-B` | `BG-D` | 双马尾/侧卷/丸子不得再出现 `headUp` 式闭合大块/跨发束亮条；Flow 弧贴合实际发束；艺术带沿预设计分区；放松姿态下 SpringBone 稳定后再采 |
| **B-P4 刘海接触阴影（条件）** | 胜出模式或 `spec0` | `face_closeup`, `hair_closeup` × `HP-0`, `HP-R` | `LS-F`, `LS-L` | `BG-D` | 对比 `castShadow` off/on × `face.receiveShadow` on/off；期望刘海有可读投影但不压脏眼周/额头、无 self-shadow acne/锯齿；同时记录阴影 pass 三角增量与 FPS；无增益则保持 off |
| **B-P5 性能/回归** | `baseline`, `spec0`, 胜出模式 | `front_full`, `mobile_390x844_silhouette` × `HP-0`；可加 1 张 `night_lamp` 仅做 sanity | `LS-F`（sanity 用 `night_lamp`） | `BG-D` | DC=61 / Tris=167,293 / 移动 DC=43 / Tris=167,275 不变；0 console error/exception；clipped=0；headless FPS 仅作观测不倒退异常 |

### 3.2 B 套件客观指标与决策规则（初始建议，先由 `baseline`/`spec0` 标定后锁定）

| 指标 ID | 定义（头发语义掩膜内，非固定矩形框） | 初始目标/判据（建议） |
| :--- | :--- | :--- |
| **H-COV** | 相对同机位 `spec0` 的“高光增量像素”占比：Δ亮度 > 阈值（或高光通道）且饱和度/色相在目标带；并报连通块数、最大连通块占比、中位带宽 | `art_mask`/`flow_*` 在 `LS-F` 覆盖率 **8–18%**；最大连通块 ≤ **2% 头发掩膜面积**；典型特写 ≤ **12** 个连通块；覆盖率 <4% 视为不可见，>25% 或出现 >5% 单一大块视为“亮斑/糊片”拒 |
| **H-NEUTRAL** | 头发掩膜内中性亮像素占比（沿用/重定义 `neutralBrightPct` 阈值 luma>0.42, sat<0.38）与高光区平均饱和度、Chroma | 较 `baseline` 明显下降；高光饱和度保持 **0.15–0.35**（青/薰衣草，不中性白）；不得比 `spec0` 新增大面积灰白；全图 clippedAnyChannelPct=0、≥250 像素=0 |
| **H-SHADE** | 阴影/暗发束/受光基底区域的 LCh 与死黑像素（RGB<8）占比；基底/阴影亮度比 | 阴影 hue 约 **245–275°**（蓝紫/紫罗兰而非黑灰）；死黑像素 **<5%**（建议）；对比保留层次（建议 1.3–2.2），不得被 `shadeColorFactor` 压成纯黑 |
| **H-STAB** | 沿 `LS-F→LS-L/ LS-R`（每隔 15° 加测亦可）及 yaw ±35° 的高光覆盖率相对变化、连通块数变化、新生孤立块面积、视觉连续性 | 相邻 15° 覆盖相对变化 ≤ **35%**（前半球；建议）、连通块数变化 ≤ **1**、无新出现 > **1%** 头发掩膜的孤立亮块；不出现沿 UV/切线的硬切/闪跳；违者判 popping 拒 |
| **H-CURVE** | `HP-R` 弯曲发束 ROI（双马尾/后卷/丸子）的亮块最大面积、长宽比/方向与局部发束一致性；对照 baseline 中 headUp 斑块 ROI | 不得出现闭合大块/跨发束亮斑；连通块沿发束拉长（长宽比高于 `baseline` 块）；无“丸子顶爆亮” |
| **H-CONTACT** | 开/关 `hair.castShadow` 的额头/眼周 ROI 亮度变化、硬边/锯齿主观评、阴影 pass 三角数与 FPS | 眼周不脏、无 acne/锯齿、投影可读才考虑；阴影三角增量约 +33.4k，性能不可超预算；仅条件通过，不进 P0 |

**晋级规则（建议）**：① 任何模式先过 H-NEUTRAL/H-SHADE 基础门禁与 clipped=0/DC 不变；② Flow 未验证或 B-P2/B-P3 出现跳变时，不启用 Flow，只保留 `spec0` +（mask 可用时）`art_mask`；③ Flow 稳定后：`flow_single` 若仅多一层且视觉/指标明显优于 `art_mask` 才进入 `flow_dual`；`flow_dual_color` 必须证明“宽色 sheen、窄亮弧、克制 rim/背光边”三层可分别测量且未造成覆盖/色度/截顶回归；④ 任一模式出现硬边白块、覆盖率超标、死黑阴影或角度跳变即淘汰，不以“主观更好看”替代指标。

## 4. C 套件：配饰（隔离诊断 / 消融 / 签名 / 背光 / Gem vs Resin）

**前置（C-ISO，只读，并行轨道）**：检查预期路径 `docs/rendering/evidence/anime_material_lab/diagnostics/isolate_*.png` 与对应 manifest/掩膜（当前尚未全部落盘，`[待确认]`）。确认三件事：① Metal 的 719 tris 对应哪些扣件/铆钉/鞋扣；② Crystal_Clip 内金色环/夹是否与水晶共用同一材质/UV 区（若共材质，要选低强度 Gem 或加 zone mask）；③ Ribbon 的 7 组件与暗色 Cloth_Dark 材质边界，建立各自 ROI/材质 mask。无隔离图时用固定 ROI 兜底并在结果中标明局限。

### 4.1 C 矩阵

| 块 | 模式 | 机位与姿态 | 光照 | 背景 | 预期结果与观察点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **C-P0 单因素消融** | `baseline`, `stylized_v1`, `metal_only`, `crystal_only`, `ribbon_only` | `face_closeup`（Crystal 夹）、`hair_closeup`（夹）、`left_45`（腰扣/腕带）、`relaxed_back`（颈/臂/臀飘带/金属）（`HP-R` 用于飘带，其余 `HP-0`） | `LS-F` | `BG-D` | 每个单开只改目标材质 ROI：目标区可见差异，非目标区不变；确认 `stylized_v1` 可分解，不互相串扰（尤其 Crystal-only 不改 Hair） |
| **C-P1 材质签名** | `baseline`, `stylized_v1`, `metal_only`, `crystal_only`, `ribbon_only` |同上 + `front_full`、`back`；配饰特写若可用优先 | `LS-F` | `BG-D` + `BG-N`（若可用） | Metal=crisp streak+柔和环境带；Crystal=紧 facet+Fresnel 青粉边+内部渐变；Ribbon=宽软 sheen+褶皱+fuzz；三者不再同为“白亮点/同一种塑料” |
| **C-P2 全角度/背光** | `baseline`, `stylized_v1`, `metal_only`, `crystal_only`, `ribbon_only`, `crystal_resin` | `face_closeup`/水晶特写、`left_45`、`relaxed_back`/飘带特写；`HP-0`/`HP-R` 分开 | `LS-F`, `LS-R`（侧向 96°；对称可加 `LS-L`）、`LS-B`（rim off；可选 `LS-BR`） | `BG-D`（Crystal/Resin 加 `BG-N`） | Metal：前/侧有形态，`LS-B` 仍有带色 env/rim 不黑；Crystal Gem：正面读切面/金环，侧面切面尖亮，`LS-B` 透光有边光不糊；Resin：更软更厚薄；Ribbon：前/侧软宽 sheen，`LS-B` 仅低权重边绒/背向软 sheen，无白条 |
| **C-P3 Gem vs Resin 决策** | `stylized_v1`（Gem）vs `crystal_resin`（Resin）；可加 `crystal_only` vs `crystal_only_resin` | `face_closeup`, `hair_closeup`（或水晶特写） × `HP-0` | `LS-F`, `LS-R`, `LS-B` | `BG-D`, `BG-N` | 对比切面可读性、Fresnel 虹彩是否过强/污染金环、软硬度、背光通透；Gem 保四角星/手绘切面；Resin 仅当更像圆润徽章或艺术方向偏好时胜出 |
| **C-P4 性能/回归** | `baseline`, `stylized_v1`（及各自特写） | `front_full`, `mobile_390x844_silhouette` × `HP-0`；大特写各 1 张 | `LS-F` | `BG-D` | DC=61、Tris=167,293、移动 43 / 167,275 不变（Ribbon clone 若增 DC 则必须查清并拒绝或改用 role，不得默认通过）；无新增 RT/pass、无新环境贴图；error=0、clipped=0 |
| **C-P5 光照 sanity（可选）** | `baseline`, `stylized_v1` | `face_closeup`, `relaxed_back`, `front_full` | `studio`, `night_lamp`（背景随 preset 固定，不跨 preset 比较背景） | preset 自带 | 背光/夜景下 Crystal 不 bloom 爆闪、Metal 不过曝、Ribbon 不发灰发白；所有 clipped=0、error=0 |

### 4.2 C 套件客观指标与决策规则（初始建议，先由 `baseline` 标定）

| 指标 ID | 定义（材质 ROI / mask 内） | 初始目标/判据（建议） |
| :--- | :--- | :--- |
| **A-ISO** | 单因素消融中目标 ROI 变化像素/meanAbsDiff vs 非目标材质 ROI 差异 | 目标 ROI 有可测变化（记录值）；非目标 ROI 变化像素 ≤0.3%、meanAbsDiff ≤0.5（建议）且 DC/Tris 不变；若 Crystal-only 改动 Hair ROI 即刻判失败（共图集/材质串扰） |
| **A-SPEC** | 高光宽度/覆盖率/中心峰：相对 baseline 的亮度增量掩膜面积%、最大连通块、带宽（面积/骨架长度）、峰值亮度；分别报 Metal/Crystal/Ribbon | Metal 窄亮叶（小覆盖+高中心峰）显著窄于 Ribbon；Ribbon 覆盖大、峰值低、无窄亮条（中位带宽 ≥2× 晶体/金属，建议）；Crystal 切面亮点面积受控，不铺满整夹；无 single 大块糊片 |
| **A-CHROMA** | Crystal Fresnel 边带 hue 分布（p10–p90）与饱和度；Metal 基色 hue 保持；Ribbon 饱和度；全图截顶 | Crystal 边带能测出青↔粉方向 hue 展开（建议 ≥12° 或清晰双端 hue；sat 0.20–0.45），非灰白；Metal 金色/蓝色各自保色、不彩虹化；Ribbon 低中饱和（冷蓝紫）；clippedAnyChannelPct=0、≥250 像素=0 |
| **A-BACK** | `LS-B`（rim 0）相对 `LS-F` 的 ROI 平均亮度/边缘带亮度增益与细节（标准差/边缘能量）；各材质分报 | Metal `LS-B` 不黑（亮度非零且高于 baseline 同状态），env/rim 保留；Crystal Gem `LS-B` 透光边有可测抬升且不压掉金环/切面；Ribbon `LS-B` 仅低权重边绒，无白条/整片发灰；Resin 透光弱于 Gem（建议） |
| **A-SIG** | 材质签名向量 `[中位带宽, 覆盖率, 峰值亮度, hue spread, LS-B 增益]`，两两比较（Metal/Crystal/Ribbon） | 每对材质至少在 2 个特征上有明显间隔（建议相对差 ≥20% 或 Δhue ≥12°；先记录 baseline 特征并锁定）；否则判“材质签名不分离”，退回对应单材质调整 |
| **A-GEM** | Gem vs Resin 对比：切面高光锐度（峰值/带宽）、Fresnel 虹彩强度/色相展开、`LS-B` 透光、软宽高光占比、金环区污染度 | Gem 应保切面尖亮与青粉边；Resin 应更软、无强虹彩、厚薄色阶更明显；金环区不可明显偏色/发亮；结合隔离诊断与艺术评审，Gem 为默认，Resin 仅明确更优才替换 |
| **A-PERF** | `manifest` 的 DC/Tris/FPS、GL 错误/异常、是否有额外 render target / pass | DC=61、Tris=167,293、移动 43 / 167,275 全组不变；0 console error/exception；0 新 RT/pass；新采样 ≤1（可选 zone mask 另计）；FPS 无异常跌落（仅观测，不作硬砍表现力门槛） |

**晋级规则（建议）**：① `metal_only`、`crystal_only`、`ribbon_only` 必须各自过 A-ISO + 相应视觉/指标门禁，才允许把对应 profile 合入 `stylized_v1`；某单材质不达标则只晋级达标者（按材质独立 Profile），不捆绑发布；② `stylized_v1` 必须同时过 A-SIG 与 A-PERF，且不回归头发（B 组 ROI 不变）；③ `crystal_resin` 只是决策对照，未经 C-P3 与隔离诊断支持不得改默认；④ `ribbon_only` 在 role/clone 未获批前 blocked，禁止直接改 `Cloth_Dark_*` 全局；⑤ Pearl/Ceramic/Resin 独立槽不在本计划，等未来真实资产槽出现再立新条件实验。

## 5. 证据、执行顺序与混淆控制清单

- **实验顺序**：① C-ISO 隔离诊断/掩膜 & 头发新遮罩/Flow 验证（不通过则跳过对应 Flow 块）；② B-P0 → B-P1；③ B-P2 → B-P3；④ C-P0 → C-P1；⑤ C-P2 → C-P3；⑥ B-P4（接触阴影，条件）与 B-P5/C-P4 性能回归；⑦ 汇总决策记录（每模式保留/淘汰/条件）。每阶段未过门禁不得进入下一阶段叠加变量。
- **证据目录（拟，未创建）**：`docs/rendering/evidence/anime_material_lab/<suite>_<stage>/`（PNG 原名、`manifest.json` 记录模式/参数/姿态/头角/光照/背景/相机/模型哈希/Chrome 版本/DC/Tris/FPS/settle 结果、`metrics.json` + `metrics.md`、结论与失败清单）。原始基线证据 `docs/rendering/evidence/qa_g2|qa_g3`、`g3_hair` 只读，不覆盖、不混入新证据。引用并行轨道诊断图必须写确切文件名与是否存在，未落盘就保持 `[待确认]`。
- **混淆控制（逐条签字）**：
  1. 同一 VRM 文件/哈希与同一衍生 sidecar 版本；A/B 同会话交替重采；不改 raw VRM、不改生产 `apps/client/src` / `packages/*/src` / 既有 `apps/rendering-lab/src`（Lab 模式夹具另开隔离分支/副本，不混入本计划草稿执行）。
  2. 同机位（不手拖）、同 FOV、同 DPR/分辨率、同姿态/头角/表情、同 settle 双采稳定检查；不同时改姿态与光照。
  3. 同色彩管理/贴图色彩空间（mask、flow、normal 全 NoColorSpace；map/shade sRGB）、同 AgX 0.98、同后处理参数、同一背景变体；`BG-D` 与 `BG-N` 分开对比，不跨背景比较 RGB 绝对值。
  4. 同灯位/强度/颜色/IBL/PMREM；光扫以相对方位步进，`LS-B` 仅额外关 rim 且两侧一致；暗背景高光掩膜阈值先由 `baseline`/`spec0` 标定，避免口径漂移。
  5. 统计用同机位语义掩膜或材质 ROI；掩膜生成规则固定并随 manifest 版本化；不从单张截图的固定矩形框推断“纯头发/纯配饰”结论。
  6. 记录全部失败与 clipped/FPS/runtime error；“效果更好”必须对应 H-COV/H-STAB/A-ISO/A-SIG 等客观项 + 艺术评审，缺一不晋级。
