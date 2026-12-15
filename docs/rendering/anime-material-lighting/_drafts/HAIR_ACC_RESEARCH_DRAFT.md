# 头发与配饰深度技术研究草稿（HAIR_ACC_RESEARCH_DRAFT）

> 状态：研究草稿（未接生产、未运行服务器、未修改原始 VRM / 生产渲染路径 / 既有证据）。配套计划：[`HAIR_ACC_EXPERIMENT_PLAN.md`](./HAIR_ACC_EXPERIMENT_PLAN.md)。
> 事实分级：`[源码]` 仓库代码；`[已核验]` 本机文件/哈希/统计/复算；`[实测]` 既有 Lab 截图 A/B 指标；`[资产]` VRM 结构与贴图直读；`[推断]` 有依据的技术推断；`[待确认]` 尚无证据。**所有参数范围、阈值、模式名均为“设计建议（未实测）”**，不得当作已有结果引用。
> 主要依据：`docs/rendering/RENDERING_PIPELINE_AND_RESEARCH.md` §2、`G3_HAIR_HIGHLIGHT_AB.md`、`ASSET_PROVENANCE_AND_AUDIT.md` §3–§5、`evidence/audit/neeko_vrm_prod.json`、`packages/rendering-core/src/shaders/desktop-cel-shader.ts`、`rendering-profile.ts`、`packages/vrm-adapter/src/vrm-normalizer.ts`、`apps/rendering-lab/src/LabViewport.tsx`、`apps/client/src/scene/VrmAvatar.tsx`、共享缓存 `.cache/neeko_textures/` 与并行轨道 `evidence/anime_material_lab/asset_audit.json`。

## 0. 结论摘要（给集成用）

- **头发 P0**：先采用已验证的 `celExtension.hairSpecScale: 0`（或 `<=0.25`）作干净基线；不改贴图、不改 DC/Tris（61 / 167,293）[实测]。现有 `headUp + 随机 spec mask + smoothstep(pow(...,52))` 高光不应继续保留。
- **头发 P1 顺序**：`art_mask`（新设计的高光遮罩，1 次额外采样）→ `flow_single`（需先验证 UV Flow 与切线）→ `flow_dual` → `flow_dual_color`（多层：宽色 sheen + 窄硬边弧 + 克制 rim/透光边）。**不使用普通 PBR/GGX，也不把 MeshPhysical 各向异性当生产方案**；新模式不再使用 `uCelHeadUpWorld` 近似。Flow 资产目前只有共享缓存原型，编码/UV 对位 `[待确认]`，不可直接当已验证生产贴图。
- **头发色彩 P0/P1**：现有贴图是深靛蓝/钴蓝手绘（均值 sRGB 21/30/68；shade 8/12/33），但 `shadeColorFactor=(0.56,0.58,0.88)` 乘极暗 shade 贴图后阴影像素很暗[资产/源码]。纯参数可做“关高光 + 调 rim/shift/toony/强度”；要把阴影提到紫罗兰/蓝紫、实现可控青/薰衣草高光与冷品红紫 rim，需**修改贴图或自定义片段**（`RenderingProfile` 当前没有逐材质 shade/rim 颜色字段）。
- **配饰现状**：独立材质只有 Metal（上 237 + 下 482 = 719 tris）、Crystal_Clip（1,592 tris，**与头发共用 2K 图集**）、Ribbon 实体（580 tris，**复用 Cloth_Dark 材质**）；**没有**独立 plastic/resin/pearl/ceramic 材质槽，不能虚构资产。Ribbon 需先做材质 clone/role 映射（2 个 primitive 已各自成 draw，clone 可保持 DC 不变，待实测确认）。
- **配饰 P1**：在 MToon 自定义片元内做 `stylized_v1`（Toon Metal + Crystal Gem + Ribbon Satin），零新增渲染 pass / 零环境贴图资产；按 `metal_only / crystal_only / ribbon_only` 消融验收，`crystal_resin` 仅作 A/B 备选；Gem 与当前四角星水晶夹几何/手绘切面相符，默认 Gem，Resin 仅在隔离诊断证明“徽章/糖果感”更合适时采用。
- **必须记住的交叉风险**：① 改 Hair Desktop/Shade 贴图会同时改 Crystal_Clip（共图集；Crystal UV 约占 512² 图格的 0.49%）；② 改 Cloth_Dark 材质会连带上衣、腰带、裙、尾、袜与飘带；③ **Lab 基线没有任何 VRM 网格开 `castShadow/receiveShadow`**，只有主光投影 + 地板接收；生产 `VrmAvatar` 却对所有非描边网格开了阴影[源码]；④ `docs/ASSET_GUIDE.md` 是旧 LookDev V2，不是当前 83,959 tris 资产的事实源。

## 1. 头发几何/拓扑现实

### 1.1 已核验硬事实

| 项 | 事实 | 分级 |
| :--- | :--- | :--- |
| 网格拆分 | `head_00039.001` → `Neeko_Hair_00_HAIR` 8,510 tris / 6,639 verts（50 松散组件，含刘海、丸子、近头静态件；同 mesh 另有 Crystal 1,592 tris）；`head_00001.001` → `Spring_01_hair` 24,893 tris / 19,098 verts（87 组件） | `[资产]` |
| 头发总量 | 头发材质覆盖 33,403 tris（整模 39.8%，不含 Crystal）；共享同一 `Neeko_Hair_00_HAIR`、同一套 Hair 贴图 | `[资产]` |
| 材质 | 18 材质全 MToon、全 **OPAQUE**、全 `doubleSided=true`；Hair outline `worldCoordinates` 宽 0.0009，颜色 factor `[0.06,0.08,0.18]` | `[资产]` |
| 顶点属性 | 0/23 有 `TANGENT`、`TEXCOORD_1`、`COLOR`；头发仅 POSITION/NORMAL/TEXCOORD_0/JOINTS_0/WEIGHTS_0 | `[资产]` |
| UV | 单 UV 图集，无第二套；Hair UV 占 512² 网格 68.8%，加 Crystal 后 69.29%；Crystal 独占约 0.49%；sampler wrap 为 REPEAT；贴图/遮罩须沿用同一左上原点/glTF UV 方向 | `[已核验]`（`asset_audit.json`） |
| Spring | 19 springs / 67 joints；头发 5 链 × 4 = 20 joints；后发是真实骨骼/弹簧层，不是静态片 | `[资产]` |
| 贴图 | Hair Desktop 2048²：均值 sRGB **(21,30,68)**，p5/50/95 亮度 0.035/0.093/0.317，饱和蓝紫手绘发束 + 烘焙刻面块 + 少量黄/青点缀；Shade 2048²：均值 **(8,12,33)**；Normal 1024² 均值 (127.5,127.5,255)，视觉上近平面浅笔触浮雕 | `[资产]`/`[已核验]` |
| 旁挂 Spec Mask | `neeko_hair_spec_mask.png` 1024² 灰度；全图均值 69.7、中位 60、61.5% 像素 <64、6.5% >128、1.6% >192；阈值 128 下 452 个连通块，116 个 ≥64 px，最大 5,729 px；与基色亮度相关系数仅 r≈0.30（占用纹素） | `[已核验]` |
| 共享缓存原型 | `.cache/neeko_textures/` 另有 `hair_flow_rgba_v1.png`（实际 RGB 1024²）、`hair_strand_mask_v1.png`（L 1024²）；文件存在/尺寸已核验，但编码定义、UV 对位、产生脚本未在本稿确认，视觉上为较粗区域块而非清晰细发丝流向 → 仅作原型，`[待确认]` | `[已核验]`/`[待确认]` |

### 1.2 法线/切线/UV 充分性与“三层头发架构 vs 实际”

- **法线**：NORMAL 存在（custom normals），Normal Map 为切线空间。因为无 TANGENT，`@pixiv/three-vrm` 3.5.5 的 MToon 片元走 `getTangentFrame(-vViewPosition, normal, normalMapUv)`（屏幕导数重建 TBN），可用但切线方向取决于 UV 参数化而非发流；`DOUBLE_SIDED` 下 normal 与 tbn[0]/tbn[1] 乘 `faceDirection`[源码]。因此不要把“屏幕导数 TBN”误当作真实发束切线。
- **切线/流向**：无逐顶点 TANGENT，也无 Flow 贴图打包。自定义 KK 必须二选一：用 Flow/发束方向贴图经 `dFdx/dFdy` 从 UV 映射到切平面（推荐），或用发束亮度/高度标量场梯度取 `cross(N, grad)`（退化多、需 fallback）；现有 `headUp` 投影不是发流。
- **UV 充分性**：单 UV 图集可支撑新遮罩/Flow；但图集充满 68.8%，重排 UV 会破坏既有 2K 手绘与小饰件共享，不建议为头发重排；新控制图需与现有 UV 对位并避开 Crystal 岛（0.49% UV 可用现有 UV 栅格化掩膜排除）。
- **理想三层 vs 实际**：① 近头静态雕塑层 = 实际有（Hair 8,510 tris）；② 动态后发层 = 实际有（Spring_01 24,893 tris，5 条链）；③ 细碎叠层（透明刘海/发丝片/流向高光层/独立 AO 层）= **实际没有**。全部不透明双面、无 alpha card、无独立发丝高光网格。3-tier 只能作为条件触发的资产演进目标，不能当成现状。

## 2. 头发高光模型对比与推荐算法

### 2.1 现有失败根因（[源码] + [实测]）

```glsl
// 现有 Hair Profile 核心（desktop-cel-shader.ts）
strandDir = normalize(-upV - N * dot(-upV, N) + 1e-4);
maskVal   = texture(uHairSpecMask, uv).r;
shift1 = (maskVal - 0.5) * 0.24 + 0.09;  shift2 = (maskVal - 0.5) * 0.36 - 0.14;
ring1 = smoothstep(0.78, 0.89, pow(sinTH1, 52.0)) * (0.40 + 0.60 * maskVal);
ring2 = smoothstep(0.65, 0.82, pow(sinTH2, 22.0)) * (0.22 * maskVal);
spec  = (specColor*ring1 + specSecondaryColor*ring2) * litGate * frontLight * uCelSpecIntensity * lightColor / PI;
```

问题叠加：① `headUp` 投影在丸子/双马尾/侧卷曲处与真实发流偏差大，且 `-upV` 与 N 近平行时投影长度趋零；② `N·H=0` 等值线在失真的 T 上闭合成块；③ `maskVal` 同时驱动 ±0.12/±0.18 的大切向偏移和强度，而 mask 本身是随机亮块（与基色亮度弱相关）；④ `pow(sin,52)` 后接 0.11 窄 `smoothstep`，把连续 lobe 剪成硬边环；⑤ `HAIR_SPEC_INTENSITY=0.44` 以加法叠在深蓝漫反射上，暗底一亮就显灰白。G3 A/B：spec 1.00→0.00，面部特写固定头发框均值 RGB 36.96/46.45/73.60 → 27.63/34.81/60.55，变化 4.16% 像素；头发特写 27.79/34.56/57.22 → 24.48/30.30/52.21，变化 3.32%；全组 clipped=0、DC/Tris 不变[实测]。

### 2.2 模型横向对比

| 模型 | 机制 | 必要数据 | 主要风险 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| 普通 PBR（GGX / MeshPhysical anisotropy） | 微表面 BRDF + RoomEnvironment IBL；Physical 可加 anisotropy/clearcoat | roughness/metalness（MToon 无此语义；导出因子 1/1 无意义）；真实/对齐发流的 TANGENT 或 UV 切线；PBR 材质替换 | 等向 GGX 在发壳上成圆/湿塑料高光；`getTangentFrame` 生成的各向异性轴跟 UV 切线而非发丝流向，仍非发束环带；clearcoat 更油；丢失 MToon shade 分层/描边一致性；BRDF/IBL 片元更重、需材质转换 | **不生产**；仅可作为实验室诊断对照（可选，不纳入 Lab 主模式） |
| 原生 MToon（spec=0 + 参数） | `getDiffuse = mix(shadeColor, diffuseColor, shading)` + 原生参数 rim，无真实镜面叶 | 现有 12 贴图 + 材质参数；无需新 Shader | 干净但偏哑光、无发束弧光；rim 颜色/阴影只靠材质因子，且 `RenderingProfile` 仅暴露全局 rimLightIntensity/shift/toony | **P0 基线与保底**；不能单独实现天使环 |
| KK Flow Single（`flow_single`） | Flow→UV 导数重建切平面 T；单条 N-shift 连续叶 `pow(sinTH,e)`；软 mask + lit/view 门控 | 与 UV 对位的方向图（Flow/结构张量）+ 发束 mask/breakup；或可靠梯度 fallback | Flow 错/反向则环带错位或跨缝跳动；仍需遮罩塑形；需要真机验证 ALU/采样 | **P1 条件推荐**（Flow 验证后）；优先于 dual |
| KK Flow Dual（`flow_dual`） | 宽+窄双偏移叶（“天使环”）：宽 e≈8–14、窄 e≈40–64；strand mask 塑形；连续门控 | 同 Single + 1 张发束/分区遮罩 | 两层若权重/颜色失衡会糊成一片或过亮；uv seam sign 跳变 | **P1 条件**；在 Single 稳定后 |
| Flow Dual Color / 多层（`flow_dual_color`） | `flow_dual` + 宽色 sheen（青蓝/薰衣草）+ 窄亮弧 + 克制 rim/背光透边 + 低频率颜色 zone；能量软限幅 | Flow + 分区/色调 mask（可与 strand mask 打包）；可选 rim 遮罩 | 多色过饱和/彩虹感；rim 与 MToon 原生 rim 叠加过亮；白色高光/截顶 | **P1 目标形态**；必须通过 chroma/clipped/角度稳定性门禁 |
| 艺术遮罩（`art_mask`） | 离线设计高光带 mask（沿发束亮度/相干性 + 手修）→ 软遮罩塑形 + 连续 half/view/light 门控；无需 TANGENT；可轻微 half-vector 驱动变化 | 与 Hair UV 对位的高光带图（R=带形、G=细发束 breakup、B=沟槽/AO 可选）；现有 spec mask 不可直接用 | 贴图位置固定，头/光转动时偏“画上去”；若 mask 不沿发束会像贴纸；需排除 Crystal 岛 | **P1 低风险首选**（新 mask 可用后）；无 Flow 时的最佳折中 |

### 2.3 推荐算法（GLSL 级伪代码；均工作于 view space，仅非描边、仅 Hair profile）

**(a) 由 Flow + UV 导数重建发束切线（无需 TANGENT）**

```glsl
vec3 computeFlowTangent(vec3 Pview, vec3 N, vec2 uv, sampler2D flowTex) {
  vec3 dpdx = dFdx(Pview), dpdy = dFdy(Pview);          // Pview = -vViewPosition
  vec2 dudx = vec2(dFdx(uv.x), dFdy(uv.x));
  vec2 dvdx = vec2(dFdx(uv.y), dFdy(uv.y));
  float det = dudx.x * dvdx.y - dudx.y * dvdx.x;
  if (abs(det) < 1e-10) return vec3(0.0);
  vec3 Tu = (dpdx * dvdx.y - dpdy * dvdx.x) / det;       // dP/du
  vec3 Tv = (-dpdx * dudx.y + dpdy * dudx.x) / det;      // dP/dv
  vec2 f  = texture2D(flowTex, uv).rg * 2.0 - 1.0;       // 建议编码；离线需统一 +v/+u 约定
  vec3 T  = Tu * f.x + Tv * f.y;
  T = T - N * dot(T, N);                                 // 投到切平面
  float len = length(T);
  return len > 1e-4 ? T / len : vec3(0.0);               // 无效→回退 art_mask，不用 headUp
}
// 无 Flow 图的替代初值（仅用于实验，须检查 UV/法线退化）：标量发束高度场 h(uv)
// g = dFdx(h)*Tu + dFdy(h)*Tv（切平面梯度，横跨发丝）；T = normalize(cross(N, g))
// 符号不唯一：需用根→梢方向场/UV 主轴规范化，否则 N-shift 会反向跳变。
```

**(b) 连续 Kajiya-Kay 叶、门控与多层颜色**

```glsl
float sinTH(vec3 T, vec3 H) {
  float th = clamp(dot(normalize(T), H), -1.0, 1.0);
  return sqrt(max(0.0, 1.0 - th * th));
}
// 连续叶：不做窄 smoothstep 阈值；靠 exponent + 软 mask 控制宽窄
float lobe(vec3 T, vec3 H, float exponent) { return pow(sinTH(T, H), exponent); }
vec3 T1 = normalize(baseT + N * shiftNarrow);  // shiftNarrow +0.08..+0.16（根/法线侧）
vec3 T2 = normalize(baseT + N * shiftBroad);   // shiftBroad  -0.18..-0.10（反向偏移）
float narrow = lobe(T1, H, eNarrow);           // 40..64
float broad  = lobe(T2, H, eBroad);            // 8..16（sheen）
float strand = mix(0.25, 1.0, strandMask);     // 软塑形，0.25..1.0，不用随机亮块直接乘
float breakup = 1.0 - breakupDepth * (1.0 - strandBreakup); // depth 0.20..0.40
float litGate  = mix(0.04, 1.0, shading);      // 连续；避免硬分档
float frontGate = smoothstep(-0.25, 0.35, dot(N, L));
float viewGate  = smoothstep(0.06, 0.22, abs(dot(N, V)));
float energy    = min((wBroad*broad*colBroad + wNarrow*narrow*colNarrow) * strand * breakup,
                      vec3(uHairSpecCap));     // 软限幅；cap 0.35..0.60（相对当前 0.44 标定）
vec3 sheenSpec = energy * litGate * frontGate * viewGate;
// 背光/透光边（单独、不乘 frontGate；颜色冷品红紫，权重 0.08..0.16）
float back     = pow(saturate(dot(-N, L)), 1.5) * pow(1.0 - abs(dot(N, V)), 3.5);
vec3 backRim   = uHairBackRimColor * back * uHairBackRimWeight * strand;
```

```glsl
// art_mask（无 Flow 依赖）：静态设计遮罩 + 连续 half/light/view 门控，不伪装成流向高光
vec3  m        = texture2D(uHairArtMask, uv).rgb;   // R=设计带形(软 0..1)，G=细发束 breakup，B=槽(可选)
float halfGate = mix(0.35, 1.0, pow(clamp(dot(N,H),0.0,1.0), uArtHalfExp)); // uArtHalfExp 2..4
float band     = m.r * (1.0 - uArtBreakup * (1.0 - m.g));                    // uArtBreakup 0.20..0.40
vec3  artAdd   = uArtColor * band * halfGate
               * mix(0.04, 1.0, shading) * smoothstep(-0.25,0.35,dot(N,L))
               * smoothstep(0.06,0.22,abs(dot(N,V))) * uArtWeight;           // uArtWeight 0.45..0.65
// 低频率颜色 zone（flow_dual_color；禁止逐像素随机）：
// zone = texture(uHairZoneMask, uv).b; colBroad = mix(#7FB6FF, #9C82FF, smoothstep(0.25,0.75,zone)); colNarrow 同理
// 仅当有效 Flow 存在时才允许沿流向微移采样：uv' = uv + flowUV * (dot(N,H)-0.5) * uArtFlowDrift (0.003..0.010)
```

- **连续 vs 硬边**：保留 `pow(sinTH, e)` 的连续解析峰值，去掉 `smoothstep(0.78,0.89,pow(...,52))` 式高窄阈值；窄弧由 `eNarrow` 与软 mask 决定，边缘自然衰减。`pow(sinTH,e)` 在 T 连续时解析连续；要防的是 Flow 符号在 UV seam 翻转导致 `T+N*shift` 的偏移方向突变——离线统一根→梢符号并在缝处平滑权重。
- **为何 `headUp` 失效**：`-upV - N·(-upV·N)` 只表达“头向下”在切平面的投影；双马尾/后卷发横向与弯曲分量、丸子顶面（`-upV≈±N` 投影趋零）都被压扁，`N·H=0` 等值线不再是沿发束的细弧而闭合为块；再叠加大幅 mask 偏移与窄 smoothstep，即 G3 截图里的硬边灰白斑块[推断，与 G3 A/B 一致]。
- **前/侧/背光行为**：`litGate` 随 shading 连续降权、`frontGate` 在背光收窄，保证主高光只在前/侧出现；背光由独立 `backRim`（透射/边光）接棒，金属/水晶/头发均不会在背光“主高光扫过却亮白一片”。`viewGate` 抑制掠射处被拉成长条贴边。

### 2.4 Lab 模式与建议参数范围（设计建议，未实测）

| Lab 模式（拟新增，当前未实现） | 算法栈 | 建议起点（连续可调，A/B 后锁定） | 颜色起点 | 预期定位 |
| :--- | :--- | :--- | :--- | :--- |
| `art_mask` | 新设计遮罩：`band(R)`、`breakup(G)`、可选 groove(B)；`NdotH`/shading/view 软门控；无 TANGENT/Flow 依赖 | weight 0.45–0.65；breakupDepth 0.20–0.40；band 软边；gate: litGate + frontGate(−0.25..0.35) + viewGate(0.06..0.22)；`uArtHalfExp` 2–4（halfGate 0.35–1）；仅有效 Flow 存在时可选 UV drift 0.003–0.010 | 窄弧 `#D2E8FF → #C8B6FF`；带形可偏青蓝 `#A8CEFF`；饱和度保持 0.15–0.35 | 无 Flow 时首选；可控、低风险、1 额外采样 |
| `flow_single` | Flow→导数切线；单窄叶；软 strand mask + 连续门控 | eNarrow 40–64；shiftNarrow +0.08..+0.16；wNarrow 0.40–0.65；strandMask 0.25–0.95；maskShiftMod ±0.04；weight 乘 1/π 或按现有 0.44 标定 | 近白青 `#D6ECFF`（混 <=15% 白）；避免纯白 | Flow 验证后的最小可用 KK 弧 |
| `flow_dual` | Flow 切线；宽+窄双叶；同一/分通道 mask 塑形 | 宽：eBroad 8–14，shiftBroad −0.18..−0.10，wBroad 0.10–0.24；窄：eNarrow 40–64，shiftNarrow +0.08..+0.16，wNarrow 0.35–0.60；总 cap 0.35–0.55 | 宽 `#7FA8FF`；窄 `#D2E8FF` | 更接近传统天使环；需防两层糊成亮带 |
| `flow_dual_color` | `flow_dual` + 色彩分区 + 克制 back rim；可选 groove 压暗 | 继承 dual；宽色 zone 低频率（crown/bangs→tails）；backRim weight 0.08–0.16，rimPow 3.2–4.2，backPow 1.5–2.0；总 cap 0.40–0.60；若要保留原生 MToon rim 则先降其强度或避免重复叠加 | 宽：`#7FB6FF → #9C82FF`；窄：`#D6ECFF → #C8B6FF`；背光边：`#B27CFF`；避免中性白 | 目标“宽彩 sheen + 窄硬边弧 + 克制 rim”的多层形态 |

**遮罩重制要求**：新 `hair_highlight_mask_v1` 不能复用旧随机亮块 mask（旧图 452 个 >128 连通块、与基色亮度 r≈0.30）。建议从 Base/Shade 发束亮度、结构张量相干性（主方向沿发束平滑、横跨发束锐利）生成底图，再按头顶/刘海/侧发/双马尾分区手修成有粗细节奏的条带；输出 R=设计带形（软 0..1、外区严格 0）、G=沿发束细 breakup、B=沟槽/谷地权重；按 Hair UV 栅格化做 Crystal 岛清零。输出需校验：覆盖率、无跨岛串色、无随机大块。

**保持“有设计形状”、避免均匀亮斑的硬规则**：① mask 不是全局乘 1，必须带明确带形/渐变与零地板；② 用 soft mask + 连续叶，不用窄 smoothstep 硬切；③ 叶宽由偏移量与 exponent 控制，不让强 mask 大幅改 shift（mod ≤±0.05）；④ 能量软上限 `min(..., cap)`，高光峰值预色调映射不冲白（目标 luma 峰值 ≤0.85–0.90，sat 0.15–0.35）；⑤ 双层颜色从低频率 zone 取色，不取逐像素随机色；⑥ 逐帧/逐角度稳定性见计划 B-P2：固定 `hair_closeup`，以 15° 步长扫 key az（36°→−24°、36°→96°），另测 `LS-B`（rim off）及 `HP-Y±35`，在头发语义掩膜内比较高光覆盖率、连通块数/面积、质心位移与视觉连贯性；不出现新孤立高光块、连通块数不突增、覆盖率无跳变；`art_mask` 无 Flow 时用 half/view 门控模拟淡入淡出，若转头 ±35° 明显“贴纸感”→仅作无 Flow 过渡，不晋级最终形态。

## 3. 头发色彩层级

### 3.1 当前真实颜色（与文档差异）

| 层 | 当前真实值 | 证据 |
| :--- | :--- | :--- |
| Base/lit 贴图 | Desktop 2048 均值 sRGB **21/30/68**（≈`#151E44`），线性均值 (0.0077,0.0131,0.0576)；p95 约 (73,78,138)，含手绘 periwinkle 亮笔触与刻面块 | `[资产]`/`[已核验]` |
| Shade 贴图 × factor | Shade 贴图均值 sRGB **8/12/33**（≈`#080B21`），线性均值 (0.0024,0.0036,0.0155)；`shadeColorFactor` 线性 `[0.56,0.58,0.88]`（sRGB 约 `#C5C8F1`）乘在 shade 贴图上，使阴影更暗且略偏蓝 | `[资产]`/`[源码]` |
| 高光 | `DesktopCel` 当前 specColor `#98bcff`、secondary `#5c78e0`，强度 0.44×`hairSpecScale`；G3 设定 0× 后灰白斑块消失 | `[源码]`/`[实测]` |
| Rim | 材质 `rimColorFactor` 线性 `[0.26,0.36,0.78]`（sRGB 约 `#8BA2E5`，蓝紫/periwinkle），`rimPower=4.4`、`rimLift=0.03`、`rimLightingMix=0.85`；场景 rim 光 `#9e78ff` int 1.15；**不是**强品红紫 | `[资产]`/`[源码]` |
| 渲染结果 | spec1→spec0：face hairCrown 36.96/46.45/73.60 → 27.63/34.81/60.55；hair_closeup 27.79/34.56/57.22 → 24.48/30.30/52.21；0 截顶 | `[实测]`（`qa_g3/metrics.md`、G3 §7.2） |

> 文档偏差提醒：`RENDERING_PIPELINE_AND_RESEARCH.md` 记录 ambient `#f2d9f0`，Lab default 实际固定 hemi sky `#f4ecff` / ground `#3b3552` × profile ambient intensity 0.72（`profile.lighting.ambient.colorHex` 在 default 分支未参与）[源码]。`docs/ASSET_GUIDE.md` 为旧 V2（36k tris、Hair MatCap、仅 Body castShadow），不可用于当前资产。旧 G3 第一轮表与 `qa_g3` 27 例均值略有差异（两次采集/框口径），门禁以 `qa_g3` 为准。

### 3.2 建议色阶（设计建议，sRGB 观感起点，不是实测结果）

| 层级 | 建议目标 | 作用/边界 | 实现路径 |
| :--- | :--- | :--- | :--- |
| Base | 保留现状靛蓝/钴蓝手绘（均值 `#151E44`，亮笔触 `#4E68B5` 区间） | 不动 2K 基色可避免连带 Crystal；不要用高饱和重涂盖住发束笔触 | 贴图保留；P0 参数/后期不动 |
| 暗发束沟槽 | `#0E163C`–`#16204A`，非纯黑 | 靠 Base/Shade 已有暗笔触 + 轻度 valley 压暗，保留 3D 发束层次 | 贴图/新控制图 B 通道；P1 可选 Shader |
| 阴影（violet/blue-violet） | `#25245E`–`#302C72`，色相约 250–265°，L* 约 18–26；目标阴影死黑像素（RGB<8）<5%（建议阈值） | 现有 shade×factor 偏黑；需要抬升/换色，不可只乘小于 1 的 factor | 改 shade 贴图或自定义 shadow lift/染色（P1）；因共享 Hair 图集改 Shade 会影响 Crystal，需 UV 蒙版或只走 Shader |
| 宽色 sheen | `#7FA8FF`→`#9C82FF`（青蓝→薰衣草，中低频 zone） | 宽 e≈8–14；只覆盖发束受光脊，不铺满整头 | `flow_dual_color` 自定义片元 |
| 窄高光弧 | `#D2E8FF`→`#C8B6FF`，可混 ≤15% 白，避免纯白 | e≈40–64、软 mask、`front/lit/view` 门控；亮度峰值软限幅，不触发 bloom 1.8 | `flow_single/dual/dual_color` 或 `art_mask` |
| Rim/透光边 | 冷品红紫 `#B27CFF`（可向 `#D08CFF`），权重 0.08–0.16；避免与原生 rim 叠加过亮 | 背光/轮廓处，不新增 DC，不乘 frontGate | 自定义 Shader（或逐材质改 rim 因子，但当前 Profile 不暴露） |

### 3.3 MToon 机制与“仅参数 vs 必须自定义”

- **源码机制**（`@pixiv/three-vrm@3.5.5` MToon + DesktopCel）：`diffuseColor = colorFactor * sRGB(map)`；`shadeColor = shadeColorFactor * sRGB(shadeMultiplyTexture)`；`shading = linearstep(-1+toony, 1-toony, dotNL + shadingShift) * shadow`；直接主光 `lightColor * (1/π) * mix(shadeColor, diffuseColor, shading)`；DesktopCel 间接补光向 `shadeColor` 偏置（22% 混 diffuse），Hair 另有 `mix(0.14,1,shading)` 的加法高光；DirectSpecular 仅服务 MToon 参数化 rim。无 Roughness/Metalness 语义，`pbrOverrides` 硬跳过 MToon[源码]。
- **仅参数可做**：`hairSpecScale=0`（现有字段）、全局 `rimLightIntensity`、`shadeSoftnessOffset`（调 toony/shift）、材质导出时的 `shadeColorFactor/rimColorFactor`（需改资产/材质，不在 Profile 白名单；不可改原 VRM，只能衍生资产或运行时材质覆盖）。能减少斑块、微调明暗交界与 rim 强弱。
- **必须贴图/自定义 Shader**：把阴影抬到紫罗兰而不压暗；宽/窄两层可控发束环；背光透边；沿发束流向移动的高光；分区青→薰衣草颜色；沟槽 AO 层。这些用 MToon 原字段无法表达；`DesktopCel` 已用 `onBeforeCompile` 注入，新增模式仍在该片元内实现最省（零额外 DC，保留 MToon outline 与 FaceSDF 锚点顺序；注意 `injectDesktopCelGlsl` 用 `computeDesktopCelSpecular` 标识，扩展时保持锚点与 `#ifndef OUTLINE`）。

## 4. 发束分层、沟槽与接触阴影

- **暗沟槽层次**：已烘焙在 Base/Shade 笔触与暗色描边里；新 Shader 可采样 Base/Shade 局部亮度或新 `groove` 通道，用 `mix(0.72,1.0, groove)` 轻压谷地，但不要覆盖原画笔触；`hair_ao_2048.png` 等 7 张 `desktop_maps` 未打包进 VRM/blend、来源与质量未证实，`[待确认]`，不得假定可用。
- **刘海/额头接触**：当前 **Lab 基线** `LabViewport` 未给任何 VRM mesh 设 `castShadow`/`receiveShadow`（默认 false），仅主光 `castShadow` + 地板 `receiveShadow`；`faceReceiveShadow` 默认 true 仅切换面部 `receiveShadow`，因无 caster，Lab 内实际没有刘海投影[源码]。**生产** `VrmAvatar` 对所有非描边、非 VFX/Blush mesh 开 `castShadow=true` 与 `receiveShadow=true`（含 Hair/Spring/Crystal/Metal/Ribbon）[源码]，与旧 ASSET_GUIDE 不同。因此：Lab 观感不能代表生产阴影；若要评估刘海压额，需在 Lab 增加可复现的 `hairCastShadow` 夹具并单独 A/B。
- **FaceSDF 交互**：`FaceSDF` 的 `lit = smoothstep(...) * shadow`，且 `shading = mix(shading, sdfLit, shadowStrength)`[源码]；阴影=0 会同时压掉 SDF 受光。开刘海投影后要么得到真实遮挡层次，要么把眼周/额头压脏或产生锯齿/自阴影 acne；需同时记录 `faceReceiveShadow` 开/关与阴影 bias。
- **代价估计**：若仅让两个 Hair 基础网格 castShadow，阴影 pass 增量约 **+33,403 tris**（8,510+24,893；不含 outline；若误含 outline/整模更多）[资产/推断]，4096 shadow map 的片元/几何开销与移动热预算需实测；双面薄壳可能自阴影 acne（现有 bias −0.00018、normalBias 0.012）；MToon 双面阴影需验证。结论：**不在 P0 开**；仅在 B 套件证明收益且性能/干净度达标后条件采用。
- **双面/背面法线/描边**：全 2S；MToon `normal *= faceDirection`，背面法线翻转；Normal Map TBN 也乘 faceDirection；outline 为世界坐标反壳，Hair outline 0.0009、颜色 `#455076`（线性 factor 编码），可轻微加厚轮廓但无需单独 alpha；Crystal 共享 Hair 图集且同为 2S/OPAQUE，其贴图/材质必须单独处理，不能把 Hair shader 的 `strand` 参数套给 Crystal。
- **无透明刘海**：18 材质全 OPAQUE，无 alpha card/无 MASK/BLEND → 当前不存在透明排序问题，也不需要 alpha bangs[资产]。代价是刘海/发梢边缘是实几何，无透眉细丝；未来“bangs alpha layer / 2–3 层卡片 / 独立发梢片”是资产条件触发项（同时引入排序、MASK alphaTest、阴影与描边策略），不是纯 Shader 能补的。
- **未来资产触发**：Flow bake + 新 highlight/strand/AO 遮罩（P1，Flow 验证后）；NG 透明刘海/发丝片（仅当 art 方向明确要求且接受排序/预算）；独立切线导出（仅在 Flow 仍不足且 Blender 重导出可接受时，G4 条件触发）。当前资产不做重排 UV。

## 5. 配饰真实类别与证据（不做虚构）

| 类别 | 实际 primitive / 材质 | 三角/顶点 | 贴图与当前 Profile | 已核验/待确认 |
| :--- | :--- | ---: | :--- | :--- |
| Metal（上/下） | `body_00001.001` 两个 primitive：`Neeko_Metal_Upper`、`Neeko_Metal_Lower` | Upper 237/142；Lower 482/360；合计 **719 tris** | 分别用 Upper/Lower Desktop+Normal+Shade；DesktopCel **Metal**（spec `#fff2d8`/`#b8d0ff`，强度 1.05）；outline 0.0009；emissive 线性 `[0.04,0.05,0.08]`；`shadeColorFactor [0.60,0.62,0.88]`、`rimColorFactor [0.48,0.62,0.96]` | 数量/材质[资产]；在截图中对应领口扣、腰带扣/铆钉、鞋扣等小硬件[推断]；精确部件映射以隔离诊断为准 `[待确认]` |
| Crystal Clip | `head_00039.001` 第 2 primitive：`Neeko_Crystal_Clip` | **1,592 tris / 1,033 verts** | **复用 Hair Desktop 2K + Hair Shade + Hair Normal**；DesktopCel **Crystal**（spec `#e8f6ff`/`#f48fd0`，强度 1.10）；outline 0.0008；emissive 线性 `[0.10,0.12,0.18]`；`shadeColorFactor [0.64,0.66,0.92]`、`rimColorFactor [0.48,0.66,1.0]`、rimLift 0.08 | 共享图集/材质事实[资产]；Hair 贴图左下含青/粉/金切面像素；截图为四角星+金色环/夹的夹子，金色环很可能也在同一 Crystal 材质内[推断]，需隔离诊断 `[待确认]` |
| Ribbons / 飘带 | `Spring_04_ribbons`（mesh `body_00142.001`），2 primitive：`Neeko_Cloth_Dark_Upper` 426 tris/324 verts + `Neeko_Cloth_Dark_Lower` 154 tris/122 verts | 合计 **580 tris / 446 verts**，7 松散组件（ArmStrap_R×2、Wrist_L×2、Cuff_R、Hip_L、Hip_R） | 复用 Cloth_Dark Upper/Lower 材质与 Upper/Lower 贴图；当前 DesktopCel **Cloth**（velvet `pow(1-NdotV,3.6)*0.16`，spec `#dce6ff`/`#9fb4ff`，强度 0.85）；outline 0.0011 | 网格/材质共享[资产]；同一材质还被上衣 9,972、裙 7,224、尾 1,595、下装 7,989 等使用 → **不能全局改 Cloth_Dark**；需 clone/role 或资产拆分 |
| Resin/Plastic/Pearl/Ceramic | **没有独立槽位**（18 材质：12 贴图 `Neeko_*` + 6 纯色 `Mat_*`；没有名为 plastic/resin/pearl/ceramic 的材质或独立网格） | — | 当前无对应材质/遮罩/几何 | `[资产]` 事实；仅可把 Crystal_Clip 的“树脂/塑料处理”作为同一几何的备选风格，不宣称已有树脂件 |
| 诊断隔离图 | 预期路径：`docs/rendering/evidence/anime_material_lab/diagnostics/isolate_*.png`（由并行轨道产出） | — | 用于确认 Metal/Crystal/Ribbon 的视觉外观与 ROI/材质掩膜；本稿检查时该目录尚无 isolate 图，仅见 `asset_audit.json` | `[待确认]`；后续引用必须写确切文件名/哈希，不得虚构 |

## 6. 配饰风格化着色设计（GLSL 级，全部在 MToon 片元内、仅非描边）

### 6.1 Metal：PBR metal vs Toon Metal

- **为何现有 Metal 读作塑料**：现有分支 `specSharp=smoothstep(0.83,0.90,pow(NdotH,48))`、`specBroad=smoothstep(0.54,0.74,pow(NdotH,12))*0.24`、`fres=(1-NdotV)^2.8*0.35`，再 `metalTint=mix(1, diffuse*1.45, .45)*specColor` 加法叠加；高光接近中性白、带硬 smoothstep 边，没有环境渐变/地平线反射带，没有随反射方向变化的明暗层次；暗部仍走普通漫反射 shade，缺少“暗金属仍映出环境色”的金属感；`emissive [0.04,0.05,0.08]` 再给一层均匀蓝底，强化涂漆塑料观感[源码/资产/推断]。
- **PBR metal 不适用原因**：MToon 无 roughness/metalness，glTF 审计里的 `metallicFactor=1 / roughnessFactor=1` 是 VRM 导出占位，不可当材质意图；换 MeshStandardMaterial(metalness=1, roughness 0.2–0.35)+RoomEnvironment 会杀掉现有手绘金色/蓝色扣件色、丢 MToon shade 与描边一致性，并且金属反射读 RoomEnvironment 中性室内而非可控二次元环境。结论：**不做材质替换**，在 MToon 规则内做风格化金属。
- **建议算法**（不新增环境贴图资产；程序化 view-space 环境带；0 新增贴图采样）：

```glsl
// N,L,V,H view-space; diffuseColor 已含 MToon 基色; shading 来自 getShading
float NdotV = clamp(dot(N,V),0.,1.), NdotH = clamp(dot(N,H),0.,1.);
vec3 R = reflect(-V, N);
float y = clamp(R.y*0.5 + 0.5, 0.0, 1.0);
vec3 env = mix(uMetalEnvLow, uMetalEnvHigh, smoothstep(0.22,0.82,y));
float band = exp(-pow((R.y - uMetalBandY)/max(uMetalBandW,1e-3), 2.0));
env = mix(env, uMetalBandColor, band * uMetalBandStrength);
vec3 tint = mix(vec3(1.0), clamp(diffuseColor*1.6,0.0,1.0), uMetalTintMix); // 保留金/蓝扣件本色
vec3 envTerm = tint * env * uMetalEnvStrength;                              // 不乘 shading：暗部/背光仍显金属
float streakN = pow(NdotH, uMetalExpNarrow);                                // 96..180，紧
float streakW = pow(NdotH, uMetalExpWide);                                  // 16..32，宽
float keyLobe = uMetalNarrow*streakN + uMetalWide*streakW;
vec3 keyTerm = mix(vec3(1.0), tint, 0.35) * uMetalKeyColor
             * keyLobe * mix(0.35,1.0,litGate);                             // 连续；不乘 frontLight 到 env
float fres = pow(1.0 - NdotV, uMetalFresnelPow);                            // 2.4..3.6
vec3 rimTerm = mix(uMetalRimColor, tint, 0.5) * fres * uMetalFresnelStrength;// 0.10..0.24
vec3 metalAdd = envTerm + keyTerm * uMetalKeyStrength + rimTerm;
// 建议：uMetalEnvStrength 0.35..0.65；uMetalTintMix 0.45..0.70；uMetalBandStrength 0.25..0.50；
// uMetalExpNarrow 96..180 / uMetalExpWide 16..32；uMetalNarrow 0.55..0.90 / uMetalWide 0.18..0.35；
// uMetalKeyColor 用当前主光色或 #FFF4E0；uMetalRimColor #B8CEFA（可被 tint 混合）
// envLow/High 用低饱和冷暗/亮灰蓝，band 用 #B7C7FF 一类低中饱和亮带；实际按金色/蓝色扣件调 tint。
```

- **行为**：前光——两叶 key streak 在扣件法线/法线贴图上产生细亮核心 + 柔宽晕，tint 随基色（金/蓝不互串）；侧光——反射带随 R 扫过，不出现白圆球；背光——key 项衰减，但 `envTerm`（暗部带色环境）和 `rimTerm`（轮廓 Fresnel）保留，金属不会死黑，也不会整片白。`uMetalBandStrength` 过高会像全息/肥皂泡，需限制带只占低中亮度。**世界空间注意**：伪代码 `R.y` 是 view-space 近似；正式实现应把 R 乘 `mat3(inverse(viewMatrix))` 到世界空间（或传 `uWorldUpView`），否则相机俯仰会移动环境带中心。无新增贴图/DC；关键是不把 `envTerm` 染成彩虹，保持 2–3 个色阶。

### 6.2 Crystal Clip：Gem vs Resin/塑料

- **现状判断**：1,592 tris 的四角星/棱面夹 + 金色环；共享 Hair 图集，材质 `Neeko_Crystal_Clip` 已是独立 profile（Crystal），当前分支 `facet=smoothstep(0.87,0.94,pow(NdotH,72))*1.15`、`fres=(1-NdotV)^2.3`、`irid=mix(#e8f6ff,#f48fd0,smoothstep(0.15,0.85,1-NdotV))`，`emissive [0.10,0.12,0.18]`。硬 smoothstep 让切面 glint 边缘硬、缺少内部通透感，且与金色环/夹共用材质时无法分别控制[推断/待确认]。
- **Gem 方案（默认）**：Fresnel 青-粉边、紧切面 glint、简化内部渐变、背光透光、克制内部体光；无屏幕空间折射/无 transmission RT。

```glsl
float NdotV = clamp(abs(dot(N,V)),0.,1.), NdotH = clamp(dot(N,H),0.,1.);
float fres = pow(1.0 - NdotV, uGemFresnelPow);                 // 3.0..4.2
vec3 irid = mix(uGemCyan, uGemPink, smoothstep(0.15,0.85, 1.0-NdotV)); // #8FE6FF ↔ #F58AD6
float facet = pow(NdotH, uGemFacetExp);                        // 96..160（连续，不用硬 smoothstep）
vec3 facetTerm = mix(vec3(1.0), irid, 0.25) * facet * uGemFacetStrength
               * mix(0.25,1.0,litGate);                        // 0.55..0.85
float depth = pow(1.0 - NdotV, 1.5);                           // 厚度/边缘感
vec3 body = diffuseColor * mix(0.85, 1.25, depth);             // 保留手绘青/粉/金切面
vec3 innerGrad = mix(uGemEdgeColor, uGemCoreColor, depth);     // 低强度叠加 0.25..0.45，增强色深
float back = pow(saturate(dot(-N,L)), 1.5) * pow(1.0 - NdotV, 1.2);
vec3 trans = uGemTransColor * back * uGemTransStrength;        // #9FE8FF/#F58AD6 混合；0.25..0.45
vec3 gemAdd = facetTerm + irid * fres * uGemFresnelStrength    // 0.22..0.42
            + innerGrad * uGemInnerStrength + trans
            + uGemCoreGlow * (0.04..0.10);                     // 克制体光，不追 bloom 1.8
```

- **伪折射/内部渐变**：仅用 `N·V`/`1-N|·V` 驱动的 `depth` 色阶与已有手绘切面；若未来有 `crystal_zone` 遮罩（R=水晶面、G=金属环），可在水晶区用 `uv + N.xy * 0.02..0.03` 小视差二次采样基色营造折射位移（+1 采样），**当前无遮罩时不偏移**，避免金色环纹理错位。**不做真实屏幕空间/屏幕空间折射**：需要额外场景 RT/拷贝、与 composer MSAA/HalfFloat/SMAA 和 Bloom 链冲突、移动端带宽高，收益不抵成本。
- **Resin 方案（备选 A/B）**：宽软高光 `pow(NdotH,10..32)`（0.25–0.45），Fresnel 降到 pow 2.2–3.0 × 0.10–0.18，无明显青粉虹彩边；body 用 `pow(NdotV,0.8)` 做薄边/厚芯颜色深浅，背光透光权重降到 0.12–0.24，不用紧切面闪耀（exp>48 的 facet 关/≤0.1），可加柔和高光核心但无锐切面 glint；像半透明糖果/软胶徽章而非水晶。
- **Gem vs Resin 决策**：实际是带四角尖角与多色切面的星形水晶夹，**默认 Gem** 与几何/命名/手绘切面一致；只有隔离诊断显示当下更像圆润糖果徽章、或艺术方向要更软的树脂时髦感时，才选 Resin。金色环若与水晶共材质，强虹彩/透光可能污染金属环：先看 isolate 诊断确认；若不理想，加 zone 遮罩（触发式）或将 irid/trans 权重收在 0.25–0.35，不要直接全局改图集。

### 6.3 Ribbon / 布料：缎面软 sheen + 褶皱明暗 + 边缘绒光

- **为何不能直接用现 Cloth 或 Hair**：现 Cloth 是 `velvet = (1-NdotV)^3.6 * 0.16` 的均匀边缘丝绒，发带/腰带/裙共用，飘带没有独立角色；Hair 的窄 KK 弧和流向贴图不适合织物（会像硬发丝/塑料条）。飘带网格独立（580 tris、2 primitive），所以**无需改新资产即可做角色映射**：在 VRM normalizer/加载后给 `Spring_04_ribbons`（或 `body_00142.001`）的 2 个 primitive clone 材质并命名 `Neeko_Ribbon_Upper/Lower`（或在 role map 中显式标记），`resolveDesktopCelProfile` 先匹配 `ribbon` 再匹配 cloth；outline 克隆由 three-vrm 处理，保持原 wide 0.0011。原 mesh 的 2 个 primitive 原本就是 2 个 draw，clone 不增 primitive/DC/Tris（需在 C 套件实测确认）；不改全局 `Cloth_Dark_*`，避免腰带/裙/尾/袜被连带。资产拆分导出仅作为后续干净版本条件触发。
- **缎面算法**（大而软的方向性光泽，不出现锐利 streak；MToon 无 roughness，sheen 由自定义片元实现；无新增贴图必需）：

```glsl
float NdotV = clamp(abs(dot(N,V)),0.,1.), NdotH = clamp(dot(N,H),0.,1.);
float sheenLobe = pow(NdotH, uRibbonSheenExp);                 // 6..14（宽）
float foldGate  = mix(0.30, 1.0, shading);                     // 让褶皱/谷地压暗
float sheenMask = mix(0.55, 1.0, saturate(luma(Base or Shade)));// 借已有褶皱图避免平涂
float sheen = sheenLobe * sheenMask * foldGate * uRibbonSheenStrength; // 0.12..0.24
float edge = pow(1.0 - NdotV, uRibbonFuzzPow);                 // 3.2..4.5
float fuzz = edge * uRibbonFuzzStrength;                       // 0.06..0.14
float backSheen = pow(saturate(dot(-N,L)), 1.5) * edge * 0.08;  // 背光时低权重保留边绒
vec3 sheenCol = mix(uRibbonSheenColor, diffuseColor*1.4, 0.35); // 冷蓝紫/薰衣草低中饱和
vec3 ribbonAdd = sheenCol * (sheen + backSheen) + uRibbonFuzzColor * fuzz;
```

- **参数边界**：`uRibbonSheenExp` 不超过约 16，不用双叶/KK/N-shift；宽 sheen 覆盖率应明显大于水晶/金属亮斑，峰值亮度低于窄高光；`uRibbonSheenStrength` 保持低（0.12–0.24）避免暗飘带变灰；edge fuzz 低（0.06–0.14）仅轮廓提气。前光看软宽光泽+褶皱；侧光随 N·H 缓慢移动；背光关键丝高光退去，边绒/背向软 sheen 保留但不成白条。与主外套面料的区别：主 Jacket 保持 MToon/Cloth 不抢戏；深色飘带用更平滑、低强度缎面 sheen 与轻绒边，明显区别于头发（无窄弧/无流向）和深色裙（velvet 更均匀、无方向性柔光）。

### 6.4 Pearl / Ceramic / Resin（当前资产不存在；仅未来条件设计）

| 材质 | 光学/艺术逻辑 | 片元参数与公式要点（建议范围） | 所需数据/遮罩（资产新增时触发） |
| :--- | :--- | :--- | :--- |
| Pearl 珍珠 | 层状珠光：宽而柔的随视角珠光晕，低强度高光，表面温润非金属；不应有湿塑料的硬白点 | `fres = pow(1-N·V, 2.2–3.2)`；珠光色由 `mix(mint #BFE8E0, pink #E8C4E8, lavender #C9C4FF)` 随 `N·V`/法线低中频混合，权重 0.10–0.22、饱和度 0.10–0.22；基底提亮 `diffuseColor * (0.9 + 0.25*(1-N·V))`；可加极弱紧 glint ≤0.08；亮部不过曝 | 圆润光滑法线/低法线贴图强度；AO/曲率或厚度遮罩避免整片泛白；独立 Pearl 材质槽（非共用 Hair/Upper）；若有珍珠串几何需独立 slot |
| Ceramic 陶瓷 | 釉面电介质：干净彩色漫反射体 + 中性/偏冷的薄亮釉高光 + 很弱环境 Fresnel；无透光、无彩色反射 | `spec = pow(N·H, 80–160) * 0.35–0.60`；`fresNeutral = pow(1-N·V, 3.0–4.0) * 0.08–0.15`（中性冷白，不随基色强染）；MToon shading 保持较脆的明暗分界；可加裂纹/釉面 mask 控制高光连续性 | 干净连续法线（不能有碎面法线）；釉面/裂纹遮罩、AO；独立 Ceramic 槽；无厚度/透光需求 |
| Resin 树脂/半透明塑胶 | 软糖/树脂：宽软高光、厚处颜色深/薄处亮、轻背光透光、体色饱和；区别于塑料（无内部色深）与陶瓷（无釉面脆白高光） | `softSpec = pow(N·H, 10–32) * 0.25–0.45`；`fres = pow(1-N·V, 2.2–3.0)*0.10–0.18`；`bodyGrad = diffuseColor * mix(1.25, 0.85, pow(N·V,0.8))`（薄边提亮/厚芯加深）；`trans = uResinTrans * pow(saturate(-N·L),1.2–2.0) * 0.12–0.24`；无强切面/虹彩 | 基色饱和与厚度/曲率或 AO 遮罩（单层简化可先用 N·V/AO，多层折射不做）；独立 Resin 槽；若需真实内部物体再触发二层几何，当前不做 |

> 区分基线：Plastic = MToon 近邻（宽/中白高光、无内部色深/厚度渐变、Fresnel 弱、无背光透光）；Resin 多了厚度色阶与弱透光；Pearl 多了低中饱和随角珠光；Ceramic 走了脆釉白高光 + 干净体色。**当前不伪造任何 Pearl/Ceramic/Resin 资产或掩膜**；触发条件是未来资产实际出现独立材质槽/几何与新贴图，再按上表补 profile 与验证。

## 7. 配饰对比、成本、A/B 判据与 Lab 模式

| Lab 模式（拟新增，当前未实现） | 覆盖 profile | 预期变化 | DC/Tris 影响 |
| :--- | :--- | :--- | :--- |
| `baseline` | 无覆盖（当前 MToon + DesktopCel 默认） | 当前观感；对照锚点 | 61 / 167,293 |
| `stylized_v1` | Metal=Toon Metal；Crystal=Gem；Ribbon=Satin（需 role 映射） | 三类配饰各自建立材质签名，整体更像二次元角色而非同一种塑料 | 0 DC/0 Tris（同 primitive；仅片元 ALU 与可选采样；Ribbon clone 不增 primitive） |
| `metal_only` | 只启用 Toon Metal | 仅有金属硬件/扣件变化 | 0 |
| `crystal_only` | 只启用 Crystal Gem | 仅水晶星夹变化（不发生 Hair UV/贴图修改） | 0 |
| `ribbon_only` | 只启用 Ribbon Satin（依赖 role 映射） | 仅飘带/腕带/臂带变化；不动全局 Cloth_Dark | 0（前提：已隔离材质，2 primitive 原已存在） |
| `crystal_resin` | `stylized_v1` 基础上 Crystal 改为 Resin 参数 | 水晶软糖/树脂感对照 Gem | 0 |

- **建议验收指标**（全部先记录基线，再锁定阈值）：
  1. **高光宽度/覆盖率**：Metal 窄亮叶小覆盖高中心峰；Crystal 紧切面亮点 + Fresnel 边；Ribbon 宽 sheen（覆盖大、峰值低、无窄 streak）；相对 baseline 的 ROI 差异确认仅目标材质改变。
  2. **色度**：Crystal Fresnel 边带青↔粉（如 `#8FE6FF`↔`#F58AD6` 方向的 hue 展开，饱和度 0.20–0.45，非灰白）；Metal tint 跟基色（金/蓝各自保色，不高饱和彩虹）；Ribbon 低中饱和冷蓝紫；整图 `clippedAnyChannelPct=0`、`clippedRedPct` 不退化。
  3. **对比/背光细节**：metal `envTerm/rimTerm` 在 LS-B 保留且不黑；crystal `trans` 在 LS-B 有可测抬升、正面仍能读切面与金色环；ribbon 背光保留低权重边绒但无白条；背面/侧面高光不死白。
  4. **材质签名分离度**：对每个材质 ROI 提取 `[median spec width, spec coverage, peak L, hue spread, backlight gain]`，要求 Metal / Crystal / Ribbon 两两在至少两个特征上明显分开（避免“都是白亮块”）；Crystal Gem vs Resin 仅在软硬度/虹彩/透光上有可辨差异，且不损失金色环细节。
  5. **性能/回归**：DC=61、Tris=167,293、移动 fixture 基线（DC 43 / Tris 167,275）不变；无新增 RT/pass；无新环境贴图；console error/exception=0；glass 折射/transmission pass 不引入；只允许 +0–1 张贴图采样（可选 zone mask 另计）。
- **失败模式速查**：Metal — 正面像涂了白漆（key 过宽/白/无 env）；侧面只剩白点；背光发黑或全息彩虹。Crystal — 正面糊成乳白/发光过曝；侧面无切面闪点；背光无透光或透光污染金环。Ribbon — 正面/侧面出现像 Hair 的窄亮条或整条亮白、褶皱被 sheen 填平；背光变灰白条。
- **优先级**：P0 = 保持干净 baseline（头发 `hairSpecScale=0` 候选、配饰默认不动）；P1 = Crystal Gem（独立 profile 风险最低）、Metal Toon、Ribbon Satin（先做 role 映射与消融）；P1 条件 = `stylized_v1` 组合晋级（必须三消融 + 签名分离均过）；conditional = Crystal Resin（仅设计/诊断支持）与 Pearl/Ceramic/Resin 独立槽（需未来真实资产）。

## 8. 每项技术的八问评估

### 8.1 头发技术（问题 / 依赖数据 / Neeko readiness / Three+VRM 实现 / 需自定义 Shader / 性能兼容 / A-B 判据 / 是否值得生产）

| 问题 | MToon 干净基线（spec0+参数） | 普通 PBR / MeshPhysical 各向异性 | KK Flow Single（`flow_single`） | KK Flow Dual（`flow_dual`） | Flow Dual Color / 多层（`flow_dual_color`） | 艺术遮罩（`art_mask`） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1 问题** | 去斑块、保干净分层；缺发束高光 | 湿发/塑料高风险；硬光照物理反射 | 单条随发流的连续弧 | 宽+窄天使环、有层次 | 宽彩 sheen+窄亮弧+克制 rim/透边 | 无切线的可控艺术高光带 |
| **2 依赖数据** | 现有 12 贴图与材质参数；无新图 | 需 roughness/metalness/对齐 TANGENT/Flow；现无 | UV Flow/方向图 + strand mask；或可靠标量场梯度 | 同 Single + 分流/分层 mask | Flow + 分区/色调 mask + 可选 groove/rim | 新设计 highlight mask（R 带/G breakup/可选 B 槽），排除 Crystal 岛 |
| **3 Neeko readiness** | **就绪**；spec0 已实测 | 不推荐；全 MToon/描边，无 PBR 数据 | 未就绪/条件；无 TANGENT，缓存原型 `[待确认]` | 条件（同左） | 条件（需 Single/Dual 先稳） | 部分：旧 mask 不可用；新 mask `[待确认]` |
| **4 Three+VRM 实现** | Profile `hairSpecScale`/MToon 参数；不换材质 | 换 MeshStandard/Physical + PMREM；丢 MToon 描边一致性 | 现有 `onBeforeCompile` 注入；`dFdx/dFdy` 建 Tu/Tv，Flow 解码，T+N·shift；无顶点改造 | 同左；两层叶/权重/颜色 | 同左；放宽色 sheen + 窄弧 + backRim；`#ifndef OUTLINE` | 贴图采样 + half/light/view 软门控；不需导数切线 |
| **5 是否需自定义 Shader** | 否（现有字段/材质导出参数） | 否但需换材质系统（代价更大） | 是 | 是 | 是 | 是（轻量注入） |
| **6 性能兼容** | 0 DC/Tris/采样；最稳 | BRDF+IBL 更重；材质程序变复杂；移动不优 | 0 DC/Tris；+1 采样 + 导数 ALU；无 RT | 同 Single（+ALTA 少量） | 同 Dual（+0–1 分区采样） | 0 DC/Tris；+1 采样 + ALU；最轻自定义 |
| **7 A-B 判据** | G3 已证：斑块消失、均值降、clipped=0、DC 不变 | 圆高光/湿塑料、丢描边或色层次 → 拒 | 弧连续贴发束、≤阈值覆盖率/连通块、角度扫不跳 | 宽窄两层层级可读、无亮带糊、无截顶 | 三特征（宽彩/窄弧/rim）可分离、色相约束、背光边可控 | 带形沿发束、覆盖受控、角度门控不贴纸；无随机大块 |
| **8 是否值得生产** | **是（P0 保底）** | **否（拒绝生产）** | **P1 条件**（Flow 验证后） | **P1 条件**（Single 后） | **P1 目标形态**（Dual 后，需色彩门禁） | **P1 首选**（新 mask 可用）；无 Flow 最佳 |

### 8.2 配饰当前/备选技术八问

| 问题 | Metal PBR（换材质） | Metal Toon（`Metal`） | Crystal Gem | Crystal Resin（备选） | Ribbon Satin |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1 问题** | 写实金属反射 | 现有 Metal 像塑料；需金属色阶/环境反射/暗部 | 现有硬 smoothstep 切面、缺通透 | 水晶若更像软胶徽章时的替代 | 飘带复用 Cloth 无独立缎面/绒边角色 |
| **2 依赖数据** | metal/roughness/env maps；现无且 glTF 1/1 无意义 | 现有 Upper/Lower Desktop+Normal+Shade；无需新图/环境图 | 共享 Hair 图集+Normal；可选 crystal_zone 遮罩 | 同 Gem；可选厚度/色深遮罩 | 独立 mesh/2 prim 已有；需材质 clone/role 或拆分 |
| **3 Neeko readiness** | 未就绪且会离轨 | 就绪（Metal 719 tris，独立 profile） | 就绪（1,592 tris，独立 profile）；金环归属 `[待确认]` | 可作同一 Crystal 分支 uniform 对照 | 网格就绪，材质角色未隔离（改 Cloth 会连带裙/尾/上衣） |
| **4 Three+VRM 实现** | 换 MeshStandard(metal=1,rough .2–.35)+RoomEnv；丢 MToon 描边 | 改 `computeDesktopCelSpecular` Metal：程序化 env 带+两叶+rim | Crystal 分支：Fresnel 青粉、紧 facet、depth 内部渐变、back 透光 | 同分支切换 soft exp/Fresnel/厚度/透光权重 | Ribbon profile：宽 `pow(N·H,6–14)` + foldGate + edge fuzz；clone 2 material |
| **5 是否需自定义 Shader** | 否（换材质）但有系统性代价 | 是（现有注入内改） | 是（现有注入内改） | 是（uniform 切换） | 是（新增 Ribbon 分支） |
| **6 性能兼容** | PBR/IBL 更重；与 composer/描边耦合差 | 0 DC/Tris，0 新采样，+ALU；保描边 | 0 DC/Tris，0 新采样（无折射 pass），+ALU；保描边 | 同 Gem（更低 exp 无额外成本） | 0 DC/Tris（clone 已独立 prim），+1 采样可选；无 RT；移动需测 |
| **7 A-B 判据** | 反射真实但不符风格/丢扣件颜色 → 拒 | 两叶宽窄/覆盖率、tint 随基色、背面不黑、clipped=0 | Fresnel 青粉 hue 展开、facet 窄亮、LS-B trans 抬升、金环不被染糊 | Gem vs Resin 软硬度/虹彩/透光差异可解释，不损细节 | sheen 宽软无锐条、褶皱保留、edge fuzz 低、与 Hair/Crystal 可区分 |
| **8 是否值得生产** | **否**（不换材质） | **P1 值得**（`stylized_v1` 组成） | **P1 值得（默认）** | **conditional**：仅当 Gem 诊断/艺术评审不过 | **P1 值得**（先角色隔离；否则 blocked） |

### 8.3 未来材质框架八问（当前资产无独立槽，均为条件触发）

| 问题 | Pearl 珍珠 | Ceramic 陶瓷 | Resin 树脂（独立槽） |
| :--- | :--- | :--- | :--- |
| **1 问题** | 柔珠光/温润低强高光 | 脆釉高光 + 干净彩体 | 软胶/半透、厚薄色差与轻透光 |
| **2 依赖数据** | 圆润法线、AO/曲率、独立材质槽 | 干净法线、釉/裂纹 mask、独立槽 | 饱和基色、厚度/曲率/AO、独立槽 |
| **3 Neeko readiness** | 无资产 `[待确认]` | 无资产 `[待确认]` | 无独立槽；仅 Crystal 备选处理 |
| **4 Three+VRM 实现** | MToon 片元：低中饱和珠光随 `N·V` + 轻 Fresnel + 基底提亮 | MToon 片元：中性紧釉高光 + 弱 Fresnel + 体色 | MToon 片元：宽软高光 + `N·V` 厚薄色阶 + 弱背光透光 |
| **5 是否需自定义 Shader** | 是 | 是 | 是 |
| **6 性能兼容** | 0 DC/0 RT，低采样；需 mask 时 +1 采样 | 同左 | 同左；不做真实折射/双层内部物 |
| **7 A-B 判据** | 珠光色移低中饱和、不泛白、不塑料 | 高光脆而不硬、无碎法线/死白、体色干净 | 与 Plastic/Ceramic/Gem 在软度、厚薄色阶、背光透光上分离 |
| **8 是否值得生产** | **conditional**：出现真实珍珠槽+AOMask 后 | **conditional**：出现陶瓷槽+干净法线后 | **conditional**：出现独立 Resin 槽后；当前仅 Crystal_resin A/B |
