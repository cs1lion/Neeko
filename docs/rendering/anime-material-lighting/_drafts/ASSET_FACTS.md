# 资产事实底稿：Neeko 头发几何、UV/贴图、侧挂流向图与配饰分类（ASSET_FACTS）

> 状态：只读资产审计 + 确定性衍生侧挂图；未改 VRM、原始贴图、生产渲染路径、既有证据或其他轨道草稿。
> 事实分级：`[源码]` 仓库代码；`[已核验]` 可由脚本/JSON/哈希复算；`[实测]` 像素/统计实测或对证据图的人工目视检查；`[资产]` VRM/GLB/贴图直读；`[推断]` 有依据的技术解释；`[待确认]` 尚无证据。
> 权威数据：[`asset_audit.json`](../../evidence/anime_material_lab/asset_audit.json)（含 `hairMaps`）；脚本：[`asset-audit.mjs`](../../../../apps/rendering-lab/experiments/anime-material-lab/scripts/asset-audit.mjs) · [`build-hair-maps.py`](../../../../apps/rendering-lab/experiments/anime-material-lab/scripts/build-hair-maps.py)；预览：[`hair_flow_preview.png`](../../evidence/anime_material_lab/diagnostics/hair_flow_preview.png)。

## 0. 一页结论

- **头发不是 alpha 卡片/透明刘海** `[资产/已核验]`：两个头发 primitive（`Hair` 8,510 tris + `Spring_01_hair` 24,893 tris = 33,403 tris）共用 `Neeko_Hair_00_HAIR`，全 OPAQUE、doubleSided MToon；基色贴图为 RGB 无 alpha；索引/位置焊接显示 56 个分片、11 个封闭壳、非零厚度三维发束。无 TANGENT / TEXCOORD_1 / COLOR_0。**不要按透明卡片或 cutout 方案处理**。
- **拓扑能证明与不能证明** `[已核验/推断]`：能证明不是 alpha cards、有封闭与开放三维壳、应以 doubleSided 保留；**不能**仅凭索引数据证明背面在实际机位是否可见、建模方式或开放边界是否故意。详见 §4。
- **UV 与贴图** `[实测]`：512 网格上头发 UV 占据 68.8%（UV 面积和 68.69%）；头发基色为深蓝绘画贴图，均值 sRGB (21.04, 30.22, 68.81)，luma 均值 0.1218、p95 0.3248、蓝主导 99.98%。现有 `neeko_hair_spec_mask.png` 为纯灰度，luma 均值 0.2682，仅 1.89% 纹素 >0.7（5.56% >0.5）；**与 base luma r=0.2975、与 shade luma r=0.6102** `[实测]` —— 它并非纯随机噪声，而是稀疏、贴近烘焙 shade 高光的遮罩；所谓“随机亮块”更准确表述是“在 UV 空间按烘焙高光分布出现、与三维发束朝向脱节”。
- **V 朝向定案** `[实测]`：glTF `v` 向下（PNG 行 = `v*height`，`flipY=false`）。把 `Neeko_Crystal_Clip` 的 UV 投到头发图集：A（glTF v-down）平均 luma 0.3193、luma>0.35 占 42.01%、彩度>0.12 占 55.02%；B（翻转）平均 luma 0.1240、luma>0.35 仅 0.71%、蓝主导 100%、暗蓝 99.29%，落在深蓝头发绘制区 → A 明确命中彩色星形发夹绘制区。
- **配饰资产** `[资产/已核验]`：Metal 实存 719 tris（上 237 + 下 482）；Crystal_Clip 实存 1,592 tris（与头发共用 base/normal/shade 图集，Opaque MToon，无透射/玻璃语义）；Fabric-ribbon 实存 580 tris（独立 mesh `Spring_04_ribbons`，但复用 `Neeko_Cloth_Dark_*` 材质）；**无独立 plastic/resin 与 pearl/ceramic 资产**。详见 §6。
- **新侧挂图可用** `[实测]`：`hair_flow_map.png` 1024 RGB（R,G=glTF UV 流向 du,dv 编码 0..1，B=coherence 0..1）；`hair_strand_mask.png` 1024 灰度。流向 88.76% 在水平 ±15° 内、92.45% 在 ±30° 内；相邻轴角变化均值 0.088°（p99 1.285°）；coherence 均值 0.571、中位 0.663。发束脊线 mask 均值 0.203、中位 0.074、>0.5 占 15.34%、>0.7 占 9.56%，与 base luma r=0.9083、shade luma r=0.8304；与旧 spec mask 仅 r=0.2396（有意做成不同的柔和脊线遮罩）。

## 1. 数据来源、工具与复算

| 项 | 值 / 路径 |
| :--- | :--- |
| 模型 | `apps/client/public/models/neeko.vrm`，42,350,076 B，sha256 前缀 `2af07c6ec1a8f1a0` `[资产]` |
| 结构 | 7 meshes / 23 primitives / 129 nodes / 18 materials / 12 embedded images / 12 textures；83,959 tris / 66,121 verts `[已核验]` |
| 贴图缓存 | `apps/rendering-lab/experiments/anime-material-lab/.cache/neeko_textures/`（只读；06/07 2048 RGB，08 1024 RGB，其余见缓存） |
| 既有 spec mask | `apps/client/public/models/neeko_hair_spec_mask.png`（1024 RGB 但三通道相等，sha256 前缀 `e6efc14e25399a26`） |
| 审计脚本 | `.../scripts/asset-audit.mjs`：纯 Node ESM、零依赖，直接解析 GLB JSON+BIN，内置 zlib PNG 解码；输出 JSON + `.cache/asset-audit/hair_uv_triangles.json` + `hair_uv_occupancy_512.png` / `_1024.png` |
| 侧挂图脚本 | `.../scripts/build-hair-maps.py`：Python + numpy + cv2 + PIL（**不使用 scipy**，本机 scipy 与 numpy 2.2.6 不兼容）；固定 sigma/分位数/常数，无随机数、无时间戳 |
| 复算顺序 | ① `node .../asset-audit.mjs` → ② `python .../build-hair-maps.py` → ③ 再跑 ① 合并 `hairMaps`（若缓存缺失，②会自动先跑①） |
| 确定性验证 | 连续运行 ② 后三张图 sha256 完全一致 `[已核验]`；flow sha256 前缀 `1369bdaee19a9b14`，mask 前缀 `2fcb27fddcc62554` |

方法口径 `[已核验]`：连接分量给两套——**indexed**（按 glTF 顶点索引，UV/法线缝会拆点）与 **positionWelded**（按 float32 精确坐标相等合并重复点，另报 0.1 mm 网格去重数）；边界边=仅 1 面共享，非流形边=>2 面共享；零面积阈值 `<=1e-12 m²`；退化重复三角同时查索引空间与焊接后；PCA 给 2σ 主轴延展（mm）。所有 Y/Z/X 为模型本地米（身高约 1.65 m，+Z 前，+X 为角色左/正视画面右） `[资产]`。

## 2. 全模型材料/网格映射摘要与运行时含义

- **材质** `[已核验]`：18/18 MToon；18/18 `OPAQUE`；18/18 `doubleSided=true`；12/18 在原始 glTF 中声明非 `none` outline。**没有任何 MASK / BLEND 或透明头发/刘海**。
- **属性** `[已核验]`：23/23 primitives 仅含 `POSITION / NORMAL / TEXCOORD_0 / JOINTS_0 / WEIGHTS_0`；`TANGENT=0/23`、`TEXCOORD_1=0/23`、`COLOR_0=0/23`。无顶点切线，各向异性发丝高光只能用 UV 流向侧挂图或程序近似。
- **共享贴图组** `[已核验]`（脚本按 base/normal/shade 图集自动分组）：

| 贴图组（base / normal / shade） | 材质 | 合计 tris | 备注 |
| :--- | :--- | ---: | :--- |
| Hair_Desktop / Hair_Normal / Hair_Shade | `Neeko_Hair_00_HAIR`, `Neeko_Crystal_Clip` | **34,995** | 33,403 头发 + 1,592 发夹；**改头发贴图/遮罩会波及 Crystal_Clip** |
| Upper_Desktop / Upper_Normal / Upper_Shade | `Neeko_Jacket_Upper`, `Neeko_Cloth_Dark_Upper`, `Neeko_Metal_Upper` | 18,932 | 发夹以外的上部金属也走同一组 |
| Lower_Desktop / Lower_Normal / Lower_Shade | `Neeko_Jacket_Lower`, `Neeko_Cloth_Dark_Lower`, `Neeko_Metal_Lower` | 20,949 | Ribbons 的下段复用本组 |
| Upper_Desktop / — / Upper_Shade | `Neeko_Body_Upper_SKIN` | 1,057 | 上部皮肤 |
| Lower_Desktop / — / Lower_Shade | `Neeko_Body_Lower_SKIN` | 1,229 | 下部皮肤 |
| Head_Desktop / — / Head_Shade | `Neeko_Face_00_SKIN`, `Neeko_CatEars` | 6,089 | 脸部 37 morph 在 Face mesh |
| 无贴图 | `Mat_LipRim/MouthInner/Teeth/Tongue/Sclera/Pupil` | 708 | 纯色 MToon |

运行时含义 `[资产/推断]`：① 头发为 2 个独立 skinned primitive（`Hair` mesh1 prim0、`Spring_01_hair` mesh3 prim0）+ 1 个共用发图集的 `Neeko_Crystal_Clip`（mesh1 prim1），共 3 个 draw 单元共享一套发图集；② 全不透明双面 → 无需透明排序/alpha test，但**未测前不要改单面**（开放边界可能露洞）；③ 无 TANGENT，读 UV 流向图时需自带切线基或屏幕/UV 导数；④ 任何 hair base/spec/mask 修改在材质层会同时影响发夹，除非按材质名或 B/遮罩域隔离（新侧挂图已把发夹 UV 排除在 hair domain 之外）；⑤ 金属/水晶的“金属感/晶莹感”是绘画图集 + MToon 的结果，不是 PBR metallic/transmission。

## 3. 重点 primitive 几何审计表 `[已核验]`

| 角色（JSON role） | node / mesh.prim | material | tris | verts | morph | indexed comps | welded comps（闭/开） | 边界边 idx→weld | 非流形边 weld | 零面积 | UV bounds (u,v) | 位置包围盒 mm |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: | :--- | :--- |
| `hair_main` | Hair / head_00039.001.0 | Neeko_Hair_00_HAIR | 8,510 | 6,639 | 0 | 278（174 单三角） | 17（3/14） | 4,228→283 | 85 | 0 | (0.0012,0.0022)–(0.9988,0.9988) | 323.8×268.6×305.2 |
| `hair_spring` | Spring_01_hair / head_00001.001.0 | Neeko_Hair_00_HAIR | 24,893 | 19,098 | 0 | 686（374 单三角） | 39（8/31） | 11,947→664 | 180 | 1 | (0,0.0117)–(0.9988,1) | 360.5×615.7×359.6 |
| `accessory_crystal_clip` | Hair / head_00039.001.1 | Neeko_Crystal_Clip | 1,592 | 1,033 | 0 | 16 | 3（2/1） | 442→4 | 2 | 0 | (0.0232,0.4465)–(0.9959,0.9949) | 70.8×79.2×82.3 |
| `accessory_metal_upper` | Body / body_00001.001.3 | Neeko_Metal_Upper | 237 | 142 | 0 | 2 | 2（0/2） | 43→43 | 0 | 0 | (0.6860,0.8183)–(0.9983,0.9168) | 110.4×531.0×222.6 |
| `accessory_metal_lower` | Body / body_00001.001.7 | Neeko_Metal_Lower | 482 | 360 | 0 | 14 | 5（2/3） | 214→30 | 0 | 5 | (0,0.1218)–(0.9753,1) | 72.0×59.9×28.8 |
| `ribbon_upper` | Spring_04_ribbons / body_00142.001.0 | Neeko_Cloth_Dark_Upper | 426 | 324 | 0 | 9 | 5（2/3） | 204→12 | 0 | 0 | (0.0448,0.0012)–(0.9972,0.9988) | 1178.4×392.8×144.1 |
| `ribbon_lower` | Spring_04_ribbons / body_00142.001.1 | Neeko_Cloth_Dark_Lower | 154 | 122 | 0 | 4 | 2（1/1） | 82→4 | 0 | 0 | (0.1865,0.3140)–(0.8591,0.9988) | 467.9×480.8×144.1 |

- 全部关注 primitive：重复索引三角=0、索引重复三角=0、焊接后重合重复三角=0、越界索引=0；仅 `hair_spring` 有 1 个零面积三角、`Metal_Lower` 有 5 个 `[已核验]`。
- 顶点位置与 accessor min/max 全部吻合；所有关注 primitive 无 TANGENT/COLOR_0/TEXCOORD_1，0 morph targets（37 个 morph 都在 Face mesh） `[已核验]`。
- Hair 两 primitive 合计：33,403 tris / 25,737 verts / 精确焊接唯一位置 17,089 / 表面积 0.98005 m²；索引 964 分量 → 精确焊接 56 分量（11 闭 + 45 开） `[已核验]`。

## 4. 头发是片状卡片还是闭合发束？能证明与不能证明什么

**已测拓扑事实** `[已核验]`：
- 不焊接时 `Hair` 278 分量（174 个单三角）、`Spring_01_hair` 686 分量（374 个单三角），0 闭壳；这是 UV/法线缝拆点，不代表数百张独立卡片。精确位置焊接合并 2,261 + 6,387 个重复缝点后，降到 **17 + 39 = 56 个分片**（0.1 mm 网格再合并仅多减 10 点，结论稳健）。
- 焊接后 **11 个封闭壳**（Hair：192/168/162 tris；Spring：218/214/202/152/150/148/108/108 tris），共 1,822 tris = **5.45%** 头发三角；其余 45 个为开放壳。焊接边界边 283（Hair，占 12,856 边的 2.20%；原始报告 2.2%）+ 664（Spring，占 37,565 边的 1.77%）= 947；焊接非流形边 85 + 180 = 265（总边 50,421 的 0.53%）。
- 最大焊接分量具明显三维体积，不是平面卡片：Hair 前三 2σ 主轴延展 100.7×65.3×32.2 mm、133.9×86.7×27.2 mm、134.2×86.1×27.0 mm（左右镜像成对）；Spring 最大 15,565 tris 分量 349.5×190.9×99.8 mm（bbox 360.5×615.7×315.8 mm），另有镜像 148×64×22 mm 侧发束。封闭小壳最小主轴 1.9–4.3 mm，符合有厚度的细发束/薄壳。
- 开放边界/非流形接头仍在，因此严格说不是“全封闭水密发束”：存在开放端（发根/发梢或接合处）和 >2 面共享边的复杂接合；`Zero` 重复三角与偶尔 1 个零面积三角说明整体网格质量尚可但有自动处理痕迹。

**结论与边界** `[推断/待确认]`：
- 可判定 `[推断]`：这是带 UV 缝的手绘风格**三维发束/发绺几何**，轮廓由 33,403 tris 几何提供；不是靠 alpha cutout 的卡片，且所有相关材质 OPAQUE、doubleSided。
- 不能判定 `[待确认]`：背面在实际机位/运动中的可见比例（索引数据无法测）；作者建模手法（管状/雕刻/挤出带/减面）；开放边界与非流形是故意发根接合还是自动网格处理副产物。
- doubleSided 取舍 `[推断]`：3 个共发图集 primitive 均 doubleSided；开放边界 + 非流形 + 可能的法线不一致下，单面化有露洞风险，需专门测试后再动；本审计不做生产改动。

## 5. 头发 UV 占用与 base / shade / spec mask 统计

**UV 占用**（512×512 像素中心光栅化；行为 u、列为 v 图像坐标，已由 §1 V 朝向定案验证） `[已核验/实测]`：

| 集合 | 占用纹素 / 262,144 | 占用% | UV 面积和（可重叠） | 平均/最大 overdraw |
| :--- | ---: | ---: | ---: | :---: |
| Hair 两 primitive（主 + Spring） | 180,355 | **68.80%** | 0.6869 (68.69%) | 1.016 / 8 |
| Crystal_Clip 单独 | 1,276 | 0.487% | 0.0049 (0.49%) | 1.107 / 10 |
| 发图集全部（Hair + Clip） | 181,631 | 69.287% | 0.6918 (69.18%) | 1.016 / 10 |

**glTF V 朝向验证** `[实测]`：在 512 UV 栅格上对同一占用集合采样两张 1024/2048 贴图：

| 假设 | Hair base luma 均值 / 蓝主导 / 暗蓝% | Crystal_Clip 处 base luma 均值 / 彩度>0.12 / luma>0.35 / 蓝主导 |
| :--- | :--- | :--- |
| A `gltf_v_down`（PNG y=`v*H`） | 0.1218 / 99.98% / 96.56% | **0.3193 / 55.02% / 42.01% / 36.83%** |
| B `flipped_v_up`（PNG y=`(1-v)*H`） | 0.1241 / 99.45% / 96.39% | 0.1240 / 72.02% / 0.71% / 100% |

判定 A 胜出（脚本评分 0.5756 vs 0.4777）：A 把发夹 UV 投到高亮、多色星形绘制区，B 全落在深蓝头发绘制区；与 glTF 左上 UV 原点及 three glTF loader `flipY=false` 一致 `[已核验/资产]`。故侧挂图与采样都按 `v` 向下。

**基色与 spec mask 分布**（仅头发 UV 占用纹素；sRGB 编码 Rec.709 luma；不改原贴图） `[实测]`：

| 指标 | 06 Hair Desktop base | `neeko_hair_spec_mask.png`（R=G=B） |
| :--- | :--- | :--- |
| 平均 sRGB | (21.04, 30.22, 68.81) | (68.39, 68.39, 68.39) |
| luma 均值 ± 标准差 | 0.1218 ± 0.0877 | 0.2682 ± 0.1135 |
| luma 分位 p25 / p50 / p75 / p95 / p99 | 0.0590 / 0.0919 / 0.1540 / 0.3248 / 0.3914 | 0.2186 / 0.2363 / 0.2706 / 0.5366 / 0.7755 |
| 备注 | 蓝主导 99.98%，暗蓝(<0.35) 96.56%，bright>0.35 仅 3.43%，HSV 饱和均值 0.7396 | min 0.0863，max 0.9971；>0.5 **5.56%**，>0.7 **1.89%**，>0.85 **0.50%**，>0.9 0.28%；通道差 0 |

- **相关性** `[实测]`（180,355 个占用纹素）：`spec vs base luma r=0.2975`；`spec vs shade luma r=0.6102`；`base vs shade luma r=0.9241`。在高 spec 区（>0.7，3,408 纹素）base luma 均值 0.1862、shade 0.1428；低 spec 区（<0.3，149,101 纹素）分别 0.1033、0.0379。
- **对“随机高光 mask”的修正** `[实测/推断]`：旧 mask 的亮纹素稀疏且沿烘焙 shade 高光分布（r≈0.61），并与基色绘画亮部同向（r≈0.30），**不是均匀独立随机噪声**；但它是贴在 UV 图集上、为旧线性/高光烘焙服务的分布，与三维发束方向无关。用世界“头顶向上”近似发丝方向去乘它，就会把烘焙亮块搬成生硬灰白斑块。后续材料实验应把它当“旧烘焙高光遮罩”，新做柔和脊线遮罩时对齐实际绘画发束（§7）。
- 其它 hair 贴图在头发 UV 域：shade luma 均值 0.0480、p95 0.1238；normal 的 XY 斜率幅值均值 0.0106（法线贴图很平缓）、B 通道≈1.0。`[实测]`

## 6. 配饰分类表（资产 + 贴图 + 渲染证据） `[资产/已核验/推断]`

| 类别 | Neeko 是否有？ | 承载资产 / 材质 | tris | 关键证据 | 备注 / 置信度 |
| :--- | :---: | :--- | ---: | :--- | :--- |
| Metal 金属 | **是** | `Neeko_Metal_Upper`（mesh0 prim3，237）+ `Neeko_Metal_Lower`（mesh0 prim7，482），node `Body` | **719** | 材质命名明确 Metal；共用 Upper/Lower 图集、OPAQUE MToon，无 PBR metallic/roughness；渲染 `front_full.png` 腰部可见带扣、手臂侧可见吊带扣件 | 金属类“硬表面几何”实存；具体合金/零件身份 `[推断]` |
| Crystal-gem 水晶/宝石 | **是（Opaque MToon 造型）** | `Neeko_Crystal_Clip`（mesh1 prim1，1,033 verts），node `Hair`；与 Hair 共用 base/normal/shade 图集 | **1,592** | 名称 Crystal；3 个焊接壳（2 闭 1 开；728/556/308 tris）；位于角色右鬓角 70.8×79.2×82.3 mm；该 UV 区在头发图集为高亮多色（luma 0.3193、42% >0.35、55% 彩度>0.12）；`face_closeup.png` 见四角星发夹+环扣、蓝绿粉彩面 | 是水晶风配饰，但**无玻璃/透射/IOR，材质是 Opaque MToon**；物理上是否水晶/珐琅/树脂 `[待确认]` |
| Plastic-resin 塑料/树脂 | **否（无独立资产/材质）** | — | 0 | 全模型/贴图/节点命名无 plastic/resin/acrylic；18 材质全是 Opaque MToon，无独立树脂着色/高光材质；唯一彩色件名为 Crystal | 只能判定“没有单独塑料/树脂材质槽”；水晶夹外观是否被设想为树脂 `[待确认]` |
| Fabric-ribbon 织物/缎带 | **是（独立 mesh，共享布料材质）** | `Spring_04_ribbons`（mesh6 body_00142.001）：prim0 `Neeko_Cloth_Dark_Upper` 426 + prim1 `Neeko_Cloth_Dark_Lower` 154 | **580** | 独立 node/mesh；426+154=580、446 verts 确认；材质与主服装共享、无独立缎带贴图/材质；prim0 跨 x ±0.58 m、y 0.911–1.304（肩/臂吊带）；prim1 y 0.537–1.018（侧后长垂带）；焊接 5+2=7 壳、边界边 16、非流形 0；渲染见黑色垂带 | 织带几何与蒙皮（SpringBone 命名）实存；丝/缎/化纤等纤维身份未编码 `[推断]` |
| Pearl-ceramic 珍珠/陶瓷 | **否（无专用资产/材质）** | — | 0 | 12 张内嵌图、节点与材质均无 pearl/ceramic/porcelain；全部 18 材质为 MToon + 共享图集；**未见专用材质槽或几何** | 极小亮点可能烘在图集或属 Metal_* 零件，但无可控珍珠/陶瓷材质 `[推断/待确认]` |

细分几何证据 `[已核验]`：
- **Metal_Upper**：2 个开放壳（无闭壳、0 非流形），整体 bbox 110.4×531.0×222.6 mm，位于负 X 侧（角色右）x −0.3617..−0.2514、y 0.8426..1.3736、z 0.0759..0.2985 m。大壳 213 tris、bbox 31.2×11.1×34.7 mm、中心 (−0.348, 1.370, 0.094)（肩/上臂高度）；小壳 24 tris、bbox 16.7×21.2×16.7 mm、中心 (−0.261, 0.853, 0.291)（垂带末端/髋前）。`[推断]` 与渲染中右侧袖/吊带系统的扣具、滑扣一致，**不是完整金属甲片**。
- **Metal_Lower**：5 个焊接壳（2 闭 3 开，边界边 30，0 非流形；含 5 个零面积三角），bbox 72.0×59.9×28.8 mm，x 0.0065..0.0785、y 1.0093..1.0692、z 0.1771..0.2059 m（腰前中线偏角色左/画面右）。最大闭壳 174 tris，另 96-tri 闭壳 bbox 25.0×37.2×21.2 mm。`[推断]` 与 `front_full.png` 腰带方形带扣+扣针/铆件位置吻合（腰带星形挂饰另属别处/未在本 primitive 边界内）。
- **Crystal_Clip**：3 焊接壳：728-tri 开壳（41.4×40.1×4.7 mm 延展；4 边界边/2 非流形边）、556-tri 闭壳（79.5×16.4×4.7 mm；bbox 68.6×38.5×80.4 mm）、308-tri 闭壳（9.4×5.9×4.0 mm）。`[推断]` 层叠星形主体 + 内嵌/环扣小件；精确分件名未存。其 UV 占用 0.487%、在发图集上命中亮彩区（见 §5）。
- **Ribbons**：prim0（426 tris）5 壳（2 闭）、边界 12、0 非流形；prim1（154 tris）2 壳（1 闭）、边界 4、0 非流形。两个 primitive 各为独立 draw（材质名不同），但它们与主服装`Cloth_Dark` 共享贴图材质 → 若要只调缎带外观，需要在 Lab/Profile 里按角色 clone/拆材质，不能只改图集。`[已核验/推断]`
- 金属/水晶的“特殊材质感”全部由共享绘画图集 + MToon 产生；因此实验中不存在可调的 metalness/roughness/transmission 资产槽，需要自绘材质或新增材质层。`[已核验]`

## 7. 头发侧挂图：`hair_flow_map.png` 与 `hair_strand_mask.png`

| 产物 | 路径 | 规格 / 编码 |
| :--- | :--- | :--- |
| 流向图 | `apps/rendering-lab/experiments/anime-material-lab/assets/hair_flow_map.png` | 1024² RGB。R=`du*0.5+0.5`，G=`dv*0.5+0.5`（glTF UV，u 向右、v 向下），B=coherence 0..1（发域外 0；RG 保留全图平滑场以利岛边缘双线性）；解码 `dir=normalize(rg*2-1)`，符号约定 `du>=0`（恰垂直时 `dv>=0`），各向异性视作无向轴 |
| 发束脊线 mask | `.../assets/hair_strand_mask.png` | 1024² 8-bit 灰度；发域外严格 0，岛边缘 1.2 px 羽化；平滑脊线高光权重 |
| 预览联络图 | `.../assets/hair_flow_preview.png` 与 `docs/rendering/evidence/anime_material_lab/diagnostics/hair_flow_preview.png` | 1536² RGB，2×2：A 基色、B 流向色相+coherence 饱和、C mask、D 发域内流线叠加 |
| 统计 | `.cache/asset-audit/hair_maps_stats.json`（已并入 `asset_audit.json.hairMaps`） | 输入/输出 sha256、参数、域、分位数、相关性、caveats |

**算法（固定常数，全 1024 像素坐标）** `[已核验]`：
- 发域：`asset-audit.mjs` 的 1024 像素中心占用（仅 Hair 两 primitive；排除发夹岛），domain 722,569 texels = **68.91%**。
- 流向：base luma 0.55 + shade luma 0.45（各自分位归一）；特征 Gaussian σ=3.5 px（reflect）；结构张量 `Jxx,Jxy,Jyy` 用 σ=56 px 积分；加水平轴先验 `Jyy += 0.30 * median(trace)`；切向 = 主梯度特征向量垂直方向；coherence=(l1−l2)/(l1+l2)；规范化符号。试过更小 σ/无先验的早期张量：仍会跟着大色块边界产生红/青团块；改为大尺度张量+水平先验后，89% 落在水平 ±15° 内且流线连续，左缘/左下竖向与弯曲 UV 岛仍保留竖/斜方向。`[实测]`
- 脊线 mask：0.42×发域归一 base luma（p3–p97）+ 0.48×正向局部带通 `G(σ3)−G(σ18)`（p95 归一）+ 0.10×coherence（σ=8 平滑）；`smoothstep(0.05,0.80)` → Gaussian σ=4 px 柔化 → ×1.2 px 羽化 edge mask → 发域外 0。

**图统计（发域 722,569 texels）** `[实测]`：
- 流向：水平 ±15° 内 **88.76%**、±30° 内 **92.45%**；绝对角均值 8.52°、p25 0.99°、p75 4.94°、p95 70.65°（双峰：主群近水平 + 左/下竖向岛群）。coherence 均值 0.571、p10 0.188、p50 0.663、p90 0.779；>0.5 占 71.48%、>0.75 占 20.77%。相邻（发域内）轴角变化：均值 **0.088°**、p50 0.020°、p95 0.301°、p99 1.285°、max 86.91°（极少数垂直过渡/符号/边界离群）；平滑度证据充分。
- mask：均值 0.203 ± 0.270；p25 0.021、p50 0.074、p75 0.274、p90 0.683、p95 0.868、p99 0.977、max 0.9998；>0.3 23.53%、>0.5 **15.34%**、>0.7 **9.56%**。与 base luma r=**0.9083**、与 shade luma r=**0.8304**、与 coherence r=0.1894、与旧 spec mask r=**0.2396**（n=722,569）。
- 同 1024 发域上的旧 spec mask 对照：均值 0.2683、>0.5 5.64%、>0.7 1.99%、与 base r=0.3024、与 shade r=0.6158。新 mask 有意做成“沿绘画发束的柔和脊线”，覆盖比旧 spec 更宽更连续；若用于替代旧高光遮罩，应通过系数/曲线做等覆盖率匹配，不要直接假设亮度等价。`[实测/推断]`
- 目视核查 `[实测]`：`hair_flow_preview.png` 的 D 板上，发域内描出的流线紧贴基色横向绘笔；左边缘竖岛与左下弯曲/斜向岛方向随绘笔旋转；B 板色相连续、无高频椒盐；C 板脊线沿亮笔/凸起，沟槽暗，无随机闪点。发夹星形彩色岛在 B/C 中为域外（被排除）。

**限制与使用注意**：
- `[已核验]` 这是低频平滑“发束/发绺”方向场，不是单根微发丝切线；σ=56 px 会抹平局部小卷曲。
- `[实测]` 左/下竖斜岛合法地造成 7.55% 纹素偏离水平 30° 以上；这些区域 coherence 较低（p10=0.188），B 通道可用于在着色器中降权/回退。
- `[推断]` UV 流向由绘画亮度+shade 张量得到，非真实 3D 几何切线；可作 G3/G4 各向异性方向/偏移输入，但须在 Lab 中与几何法线/视线核验，尤其运动后和背面。
- `[已核验]` 加载：按线性数据（`NoColorSpace` / LinearSRGB），glTF 路径 `flipY=false`；若单独用 three `TextureLoader`，显式 `flipY=false`。RG 解码后归一化；B 为 0..1 原始 coherence，不是 `0.5+0.5*coh`。
- `[推断]` 若头发 shader 与发夹共享材质贴图，需按材质名或 B/mask 域权重隔离：侧挂图已把发夹岛排除在 B/mask 外（B=0、mask=0），但流向 RG 全图有效，直接无门控使用会仍给发夹一个流向轴。

## 8. 对材质/灯光实验的直接含义

1. **头发基线/路线** `[源码/已核验]`：既有 G3 已证实白斑主因是 DesktopCel Hair 各向异性项（`hairSpecScale=0` 清零）；本审计补上资产侧解释：基色深蓝（均值 sRGB 21/30/69）且本身烘入强绘制明暗（base-shade r=0.924），旧 spec mask 稀疏（1.89% >0.7）且贴烘焙 shade 高光（r=0.61），因此“世界头顶近似 + 旧 mask + pow 硬阈值”会放大成块状灰白。继续用 OPAQUE 实体发束路径，无需 alpha 测试/透明排序。
2. **流向高光实验** `[推断]`：用 `hair_flow_map` 的 `normalize(rg*2-1)` 构造 UV 切线/偏移方向（B 作 confidence 权重），用 `hair_strand_mask` 做沿发束的柔和高光带/遮罩，替代 `uCelHeadUpWorld` + 旧 spec mask；先保持 `hairSpecScale=0` 低基线，逐级加流向后高光，观察 1.00×/0.5×/0.25× 的等覆盖对比，并检查发夹是否被误加发丝高光。
3. **覆盖率匹配** `[实测/推断]`：旧 spec mask 仅 5.56% 纹素 >0.5、1.89% >0.7；新脊线 mask 15.34% >0.5、9.56% >0.7（均值 0.203）。若目标是“同样的窄亮带”，应对新 mask 施加阈值/曲线/强度（例如保留高值段或乘 0.35–0.5 级别后再实测），不要把它当相同稀疏度直接替换。
4. **材质域隔离** `[已核验]`：Hair/Clip 共用 3 张发图集，金属/布料/裙装等共用 Upper/Lower 图集。任何 base/spec/shade 图层修改会影响同组全部材质；单独调 Ribbons（580 tris）需按 mesh/role clone 材质；单独调金属/水晶需新材质或按材质名分支，不能假定 PBR 金属/玻璃参数存在。
5. **灯光实验边界** `[资产]`：没有独立 pearl/ceramic 或 plastic/resin 可做高光/次表面测试；金属的高光主要来自 MToon/绘画贴图（`Metallic_Upper/Lower` 无 metallicFactor 语义）；水晶夹是 Opaque MToon（无透射/折射）；发束轮廓由几何决定，不依赖 alpha。灯光/后处理对头发的提升应集中在受控高光形状、rim 与阴影色温，而非透明/次表面伪影。`[推断]`

## 9. 待确认清单 `[待确认]`

- Metal_Upper 两个壳在渲染中具体对应的扣具名称/数量（几何位置与渲染位置吻合，但无对象命名）；Metal_Lower 是否含腰带星形挂饰（bbox 高度 1.009–1.069 m 仅到带扣区，挂饰更低，需逐部件对位）。
- Crystal_Clip 三个焊接壳（728/556/308 tris）分别对应星体/内嵌面/环扣的确切归属；物理上设定为水晶、珐琅还是树脂。
- Ribbon 的纤维材质（丝/缎/化纤）与主服装是否应视为同类；是否需要为缎带独立 clone 材质。
- 头发开放边界/非流形边的成因为建模接合还是自动网格处理；背面在实际动作/机位下的可见比例。
- 新流向图在真实 MToon/DesktopCel UV 采样（含 `flipY`、法线重算/切线空间、不同轮廓通道）中的视觉方向是否与 Lab 预览一致——本审计只做到资产侧挂与离线预览，未改 Lab shader。
