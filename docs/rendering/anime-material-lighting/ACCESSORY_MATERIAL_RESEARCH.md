# Neeko Rendering Lab — 二次元多材质饰品专项研究（ACCESSORY_MATERIAL_RESEARCH）

> **会话编号**：`GB-CD2A-9F6E-B0DA`  
> **基准资产**：`apps/client/public/models/neeko.vrm`（SHA-256 `2af07c6ec1a8f1a0fe1d5d3969bd6dbc9f6852adb095077f55f50d835fe33abe`）  
> **隔离实验台**：`apps/rendering-lab/experiments/anime-material-lab/`  
> **量化证据集**：`docs/rendering/evidence/anime_material_lab/matrix_v1/`（Suite C + 10 视角精确角色 ID 蒙版）  
> **证据分级约定**：`[资产]` 资产二进制解析；`[源码]` 代码核验；`[实测]` `matrix_v1` 量化与零串扰验证；`[已核验]` 交叉确认结论；`[推断]` 理论框架；`[待确认]` 待扩展资产验证项。

---

## 1. Neeko 当前模型饰品资产盘点与研究优先级 `[资产]` `[已核验]`

严格遵循“根据模型实际存在的饰品决定研究优先级，不凭空捏造资产”的原则，对 `neeko.vrm` 全部 7 个 Mesh / 23 个 Primitive / 18 个 MToon 材质完成逐一审计：

| 材质类别 | `neeko.vrm` 实际对应网格与材质 | 三角面数 | 贴图/材质耦合情况 | 实验台隔离方式 | 研究优先级 |
| :--- | :--- | :---: | :--- | :--- | :---: |
| **1. 金属（Metal）** | `Neeko_Metal_Upper`（237 tris）+ `Neeko_Metal_Lower`（482 tris） | **719 tris** | 独立 MToon 材质槽，但共享 Upper/Lower 服装图集 | 按材质名直接命中 `metal` 角色，无需拆网 | **P1（最高）** |
| **2. 宝石/水晶（Crystal）** | `Neeko_Crystal_Clip`（3 个闭合焊接壳体） | **1,592 tris** | 独立 MToon 材质槽（`OPAQUE`），但与头发共享 2K Hair 图集（仅占 0.487% UV） | 按材质名直接命中 `crystal` 角色；头发侧车贴图已将 Crystal UV 孤岛清零 | **P1（最高）** |
| **3. 丝带/织物饰品（Ribbon）** | `Spring_04_ribbons`（2 个 Primitive：426 + 154 tris，绑定物理弹簧链） | **580 tris** | **无独立材质槽**：复用 `Neeko_Cloth_Dark_Upper` 与 `Neeko_Cloth_Dark_Lower` | 通过 `roles.ts` 中 `cloneRibbonMaterials` 仅对 `Spring_04_ribbons` 浅克隆材质实例（**0 额外 Draw Call**，因为原本即独立 Mesh/Primitive） | **P1（高）** |
| **4. 塑料/树脂（Plastic/Resin）** | **当前 `neeko.vrm` 无独立材质槽** | 0 | 无 | 实验台在 `crystal_resin` 模式中用头饰壳体做了树脂质感对照验证 | **P2（技术储备）** |
| **5. 珍珠/陶瓷（Pearl/Ceramic）** | **当前 `neeko.vrm` 无独立材质槽** | 0 | 无 | 仅给出参数化着色模型与未来新服装/新配饰接入规范 | **P3（理论框架）** |

> **已验证结论 `[资产]`**：Neeko 当前模型的饰品总计 **2,891 tris**（占全模型 3.4%），涵盖 **金属、宝石/水晶、丝带** 三大真实可测类别。若不针对这三类建立差异化材质响应，全角色在 MToon 默认漫反射下会呈现“发饰、金属扣、丝带全都是哑光塑料”的同质化观感。

---

## 2. 零串扰材质隔离实证（Suite C） `[实测]` `[已核验]`

由于 `Neeko_Crystal_Clip` 共享头发图集、`Spring_04_ribbons` 复用深色布料材质，工程上最大的风险是“改饰品材质时误伤头发或衣服”。`matrix_v1` Suite C 利用 1 像素腐蚀后的精确角色 ID 蒙版，在局部特写与全身视角下实证了**绝对零串扰**：

| 隔离实验模式 | 测试视角 | 目标角色变化（vs `baseline`） | 相邻/共享图集角色 ΔRGB（变化像素%） | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| `acc__crystal_only` | `accessory_head` | Crystal Y `0.3889 → 0.4974`，Peak `0.1682 → 0.1874`，ΔRGB `29.69`（99.7% px） | **Hair ΔRGB = `0.00` (0.0%)**；**Face ΔRGB = `0.00` (0.0%)** | `[已核验]` 共享图集下完全零串扰 |
| `acc__metal_only` | `accessory_torso` | Metal Y `0.4059 → 0.5685`，P95 `0.5811 → 0.7278`，ΔRGB `40.89`（99.5% px） | **Jacket ΔRGB = `0.00` (0.0%)**；**Cloth ΔRGB = `0.00` (0.0%)** | `[已核验]` 胸口/腰部金属件独立可控 |
| `acc__ribbon_only` | `full_back` | Ribbon Y `0.1563 → 0.2700`，Span `0.5292 → 0.5734`，Peak `0.4898 → 0.3894`，ΔRGB `28.88`（99.9% px） | **Cloth ΔRGB = `0.00` (0.0%)**；**Jacket ΔRGB = `0.00` (0.0%)** | `[已核验]` `cloneRibbonMaterials` 零 DC、零串扰 |

---

## 3. 三类真实饰品专项研究与实测表现

### 3.1 金属材质（Metal：`Neeko_Metal_Upper/Lower`）
- **核心痛点**：在当前生产管线中，MToon **不采样 `scene.environment`（RoomEnvironment 0.28）IBL** `[源码]`；因此金属扣件在默认 MToon 下缺乏高对比度明暗阶跃和锐利高光，显得像“灰色塑料块”。
- **Toon Metal vs PBR Metal 对比 `[已核验]` `[推断]`**：
  - 纯 PBR Metal（`metallic = 1.0, roughness = 0.2`）高度依赖高质量环境反射贴图；在室内弱 IBL 下会发黑，在强 IBL 下又容易反射出与二次元画风割裂的写实杂色，且破坏整体卡通明暗语言。
  - **风格化 Toon Metal（实验台 `stylized_v1` / `metal_only` 方案）**：在 MToon 片段内构建**双段锐利高光波瓣 + 视角依赖的拟环境反射带（Horizon/Sky-Ground Synthetic Reflection Band）+ 边缘金属菲涅尔（Colored Fresnel）+ 压暗阴影面与冷暖对比**。
- **量化实测（`matrix_v1` `accessory_torso` / `three_quarter`） `[实测]`**：
  - `accessory_torso`：Metal 均值亮度从 `0.4059` 提升至 `0.5685`，高光 95 分位（P95）从 `0.5811` 跃升至 **`0.7278`**，呈现精致锐利的金属亮边，同时 **0.00% 过曝**。
  - `three_quarter`：相对基线（Y `0.3190`, P95 `0.5657`, Peak `0.2926`），金属质感与相邻外套（Y `0.4777`, Span `0.3254`）拉开清晰的高光峰度差，不再呈现灰色塑料感。

### 3.2 宝石与透明装饰（Crystal：`Neeko_Crystal_Clip`）
- **真实折射 vs 艺术化二次元着色器 `[已核验]` `[推断]`**：
  - Three.js `MeshPhysicalMaterial`（`transmission > 0`）需要额外的全场景不透明物体二次渲染 Pass（Transmission RenderTarget），不仅带来显著 GPU 带宽与 Draw Call 开销，而且 `Neeko_Crystal_Clip` 在 VRM 中为 `OPAQUE` 且背面紧贴头发，真实折射只会放大背后的深蓝发丝导致宝石发暗变脏。
  - **艺术化二次元宝石 Shader（`stylized_v1` / `crystal_only`）**：保持 `OPAQUE` 零额外 Pass，在单次 MToon 片段中叠加：
    1. **内部深度与反向明暗渐变（Internal Depth & Reverse Gradient）**：迎光面通透提亮、背光内部保留晶莹色深，模拟折射聚焦感；
    2. **锐利切面高光（Crisp Facet Specular）**：高指数窄波瓣提供“宝石闪烁点”；
    3. **彩色菲涅尔边缘（Fresnel Rim）**：勾勒晶体轮廓与折射色散感；
    4. **背光透射近似（Backlit Translucency）**：根据 `pow(clamp(dot(V, -L + N * distort), 0, 1), p)` 在逆光时产生通透发光。
- **量化实测与边界观察 `[实测]` `[实验观察]`**：
  - 正面/特写 `accessory_head`：Crystal Y `0.3889 → 0.4974`，Peak `0.1682 → 0.1874`，0% 过曝，呈现清透水润的蓝水晶质感。
  - 树脂对照 `acc__crystal_resin`：`accessory_head` Y `0.5176`，Peak `0.2120`，饱和度 `0.164`（更高亮柔和、内部色深更均匀），证明同一套着色框架可通过参数切换区分“晶莹宝石”与“饱满树脂”。
  - **边界问题 `[实验观察]`**：在强逆光 `stylized_v1_backlit` 下，Crystal Y 由 `0.3494` 升至 **`0.6089`**，同时 Peak 压缩至 `0.1029`（整体过亮偏平）。**校准建议**：在生产集成中将宝石背光透射项系数下调至当前值的 **`0.65×–0.70×`**，并引入上限钳位，确保逆光时既通透又不丢失切面高光峰度。

### 3.3 丝带、布料与柔性装饰（Ribbon：`Spring_04_ribbons`）
- **核心目标**：与头发的“沿发束窄光带”和金属的“锐利高对比亮点”形成明确材质区分，表现织物/缎带的柔和漫反射与掠射柔光（Fabric Sheen）。
- **着色机制（`ribbon_only` / `stylized_v1`） `[源码]` `[实测]`**：
  - 使用改进的 **Charlie / Inverted-Gaussian 织物掠射高光（Fabric Sheen）** 替代镜面高光：亮区集中在 `1.0 - NdotV` 中高角度的柔和丝绸光晕，而非正面油亮斑点。
  - 保留褶皱区域的柔和明暗过渡，不引入硬边卡通阶跃。
- **量化实测（`full_back`） `[实测]`**：
  - Ribbon 亮度从 `0.1563` 柔和抬升至 `0.2700`，明暗跨度从 `0.5292` 拓宽至 **`0.5734`**，同时峰值集中度（Peak）从 `0.4898` **下降至 `0.3894`**——数据直接证明高光从“局部硬亮斑”转变为“更宽、更柔和的丝绸掠射光泽”，与头发、金属形成三足鼎立的材质签章。

---

## 4. 珍珠、陶瓷与树脂的材质区分框架（面向未来扩展资产） `[推断]`

虽然当前 `neeko.vrm` 尚无独立的珍珠/陶瓷/塑料槽位，但为确保 Neeko 换装体系具备可复用材质库，以下明确三者的着色特征差异（拒绝仅靠拉高/拉低 Roughness 或 Metallic 区分）：

| 材质类型 | 高光波瓣特征 | 色彩与菲涅尔特征 | 明暗与次表面表现 | 建议 MToon 扩展参数思路 |
| :--- | :--- | :--- | :--- | :--- |
| **珍珠（Pearl）** | 宽广柔和的主高光 + 极微弱次级宽晕（无尖锐镜面点） | **虹彩菲涅尔偏移（Iridescent Fresnel）**：随观察角在粉/青/金之间做低饱和度微移 | 阴影极其柔和、高环境光抬升、暗部偏暖粉而非发灰 | 宽 Roughness + 柔和 2-stop 虹彩 Rim + 高 Shadow Lift |
| **陶瓷（Ceramic）** | 干净、连续但克制的清漆层高光（Clearcoat-like 窄但低强度） | 釉面高光保持中性白，底色饱和度纯净稳定 | 明暗过渡平滑连续，暗部干净不脏 | 低强度锐利清漆波瓣 + 平滑漫反射斜率 |
| **树脂/高级塑料（Resin）** | 相对饱满的中等宽度高光，边缘略柔 | **带底色透感的内部深度**：受光亮部微暖、阴影内部加深饱和度 | 轻微边缘透光（弱于宝石、强于普通塑料） | 中等高光 + 弱化版 Crystal 内部深度梯度（已在 `crystal_resin` 验证） |

---

## 5. 饰品专项技术 8 问评估表

| 技术方案 | 1. 解决的视觉问题 | 2. 依赖的数据/贴图/Shader | 3. Neeko 当前是否具备条件 | 4. Three.js + VRM 实现方式 | 5. 是否需要自定义 Shader | 6. 性能与兼容性 | 7. A/B 判据 | 8. 是否进入生产 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **风格化金属 (`metal_only`)** | 消除无 IBL 下金属像灰塑料的问题，建立干净金属质感 | 独立金属材质槽 + 世界/视图法线 | **完全具备** `[资产]` | MToon `onBeforeCompile` 注入双段高光 + 拟环境反射带 + 金属色相暗部 | **是**（片段注入） | 0 额外 DC / 0 额外贴图，~15 ALU，全端兼容 | `accessory_torso` P95 显著跃升、无镜面杂色、0% Clip、邻域 ΔRGB=0 | **P1 推荐进入** |
| **艺术化二次元宝石 (`crystal_only`)** | 解决 OPAQUE 头饰像实心蓝塑料、无晶莹通透感的问题 | 独立宝石材质槽 + 法线/视角/光照方向 | **完全具备** `[资产]` | MToon `onBeforeCompile` 注入内部深度 + 锐利高光 + Fresnel + 门控背光透射 | **是**（片段注入） | 0 额外 Pass/DC（规避 Transmission RT 昂贵开销），~18 ALU | `accessory_head` 亮度与峰度同步提升、与头发 ΔRGB=0、逆光钳位后不过曝 | **P1 推荐进入（需将背光透射系数回调至 0.65–0.70×）** |
| **物理真实折射 (`MeshPhysicalMaterial`)** | 提供物理精确的折射与色散 | Transmission RT + 独立透明排序 | 资产为 OPAQUE 且紧贴头发，物理条件不利 | 替换为 `MeshPhysicalMaterial` | 否 | **高开销**（全场景二次渲染 Pass），且易显暗脏 | 性能成本远高于二次元视觉收益 | **否决（不建议进入）** `[推断]` |
| **织物掠射丝带 (`ribbon_only` + `cloneRibbonMaterials`)** | 区分丝带与头发/硬质布料，表现缎面柔光 | `Spring_04_ribbons` 网格识别 + 材质浅克隆 + Sheen 公式 | **完全具备** `[已核验]` | 加载 VRM 后对 `Spring_04_ribbons` 浅克隆 MToon 实例并注入 Sheen | **是**（轻度片段注入） | **0 额外 DC**，+~8 ALU，与衣服 ΔRGB=0，完全兼容 SpringBone | `full_back` 丝带 Span 拓宽、Peak 柔和化、与布料 ΔRGB=0 | **P1 推荐进入** |
| **珍珠/陶瓷/树脂扩展库** | 为后续新角色/换装提供多材质差异化 | 未来 VRM 需拆分对应材质槽或提供 Material ID Mask | **当前模型无槽位** `[资产]` | 纳入 `DesktopCel` Role Profile 参数表 | 复用同一注入框架 | 几乎零新增开销 | 新资产上线时按角色 ID 蒙版做 A/B | **条件进入（待新资产具备材质槽后启用）** |
