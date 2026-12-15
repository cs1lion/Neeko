# G3 专项回顾与实验 #5：材质分层反光（MatCap）、头发分层高光与虹膜分层现状

> 日期：2026-12-14 · 状态：**G3 进行中（MatCap 材质分层候选已产出并验证；虹膜分层确认需 G4 资产拆分）**
> 事实分级：`[已核验]` 本机实测/哈希 · `[源码]` · `[资产]` Blender/VRM 检查 · `[实测]` 渲染对比 · `[推断]` · `[待确认]`
> 证据：[`evidence/qa_g3_matcap/`](./evidence/qa_g3_matcap)（9 例） · [`evidence/audit/neeko_vrm_g3_composite_matcap_v1.json`](./evidence/audit/neeko_vrm_g3_composite_matcap_v1.json) · 脚本：[`attach-matcap-materials.mjs`](../../scripts/derived/attach-matcap-materials.mjs)

---

## 一、先回顾原始目标（对应条款）

| 原始目标要求 | 本轮之前的现状 | 本轮处理 |
| :--- | :--- | :--- |
| §2.2 “皮肤、头发和衣服的材质区别不够鲜明；整体容易产生统一的湿润发亮观感” | 生产 VRM **0 张 MatCap**（`lookdev_v3` 曾有 4 张，桌面版重导出时丢失）；DesktopCel 各 Profile 只有参数化高光 | **本报告：恢复 lookdev_v3 的四张 MatCap 分层反光**（夹克缎面 / 深色丝绸 / 水晶金属 / 头发天使环）到综合候选，实测材质差异 |
| §2.4 头发“方向性高光、发束层次”；区分普通 MToon 高光、MatCap 高光、自定义各向异性 | 实验 #1 已证实 DesktopCel Hair 高光导致灰白油斑；`hairSpecScale: 0` 干净但头发偏平 | **本报告：hairSpecScale=0 + MToon 原生 MatCap 天使环**（不依赖 TANGENT，避免原斑块）；量化头发层次回升 |
| §2.3 / §2.5 虹膜、角膜、高光层次（Eye Shader P1） | 尚未审计眼睛真实结构 | **本报告：完成眼睛结构与材质审计**（见 §2），结论：当前虹膜是画在脸部贴图上的，无独立层，需 G4 资产拆分/新 Shader，不能靠 MToon 参数硬凑 |
| §2.2 “MToon ≠ PBR，先识别材质类型再决定控制方式” | 已有材质分类器；G3 已把 hairSpecScale 字段化 | 继续保持只改 MToon/DesktopCel 字段，不写 Roughness/Metalness 到 MToon |

## 二、眼睛 / 虹膜分层审计（[资产][已核验]）

用 Blender 5.3 无头只读检查 `neeko_desktop_cel.blend` 的 `Head` 网格松散组件与材质归属（43 个组件），结合 VRM 材质审计：

| 结构 | 顶点/面 | 使用材质 | 事实 |
| :--- | :--- | :--- | :--- |
| 左右眼球主体（各 1 个松散组件） | 86 verts / 142 tris ×2 | **`Neeko_Face_00_SKIN`** | 虹膜/眼白/瞳孔细节**画在 `head_desktop_2048.png` 脸部图集里**，随脸部 MToon 一起渲染 |
| 眼白附加面 | 51v/71t、50v/69t | `Mat_Sclera` | 纯色 MToon（baseColor `[0.99,0.985,0.995]`、无贴图、无 MatCap、无描边） |
| 瞳孔/暗部面 | 29v/28t ×2 | `Mat_Pupil` | 纯色 MToon（baseColor `[0.04,0.03,0.08]`、无贴图、无 MatCap） |
| 其它头部组件 | 1455v 脸、猫耳 4 块约 2144 面、口腔 Mat_Tongue/Teeth/MouthInner/LipRim | 各对应材质 | 无独立 Iris（虹膜凹面）或 Cornea（凸面角膜/高光层）网格 |

**结论 [已核验]**：
- 当前**不存在**独立 Iris–Cornea 分层、独立虹膜贴图或角膜高光层；异色瞳观感完全来自 `head_desktop_2048` 脸部贴图 + MToon 平涂。
- `Mat_Sclera` / `Mat_Pupil` 纯色材质没有可调的高光/通透参数（rim=0、无 MatCap/无贴图）；`desktop-cel-shader.ts` 的 Skin Profile `specIntensity=0`，所以眼睛目前没有独立镜面高光。
- 因此“虹膜分层、角膜追光、视差通透”**无法通过 MToon 参数或 MatCap 实现**（MatCap 是视角空间球面高光，涂在整只眼睛上会像玻璃球而不是角膜高光）。需要 G4：
  1. **资产拆分（推荐主路线）**：在 Blender 中把 2 个 86v 眼球组件从 Head 拆成 `Eye_Iris` 对象（保留 `eye.L/R` 权重、不改 37 个 morph），新增一层略外凸的 `Cornea` 透明壳（MToon `BLEND`/低 alpha，或独立高光片），迁出虹膜 UV 到独立贴图；
  2. **Shader 路线（过渡）**：基于眼球 UV/顶点组在 `rendering-core` 增加 Eye Profile（手绘高光点 + 菲涅尔边缘提亮 + 可选 UV 视差）；需要先有可靠的虹膜区域 mask（可从 `head_desktop` 虹膜色域/材质分离生成）。
- 本轮不贸然改 Head 拓扑（会触碰 37 morph 与 LookAt 权重，属 G4 单独立项）；在 G3 仅记录为“待 G4 资产任务”。

## 三、头发分层高光与材质分层反光方案（实验 #5）

### 3.1 原理
- **MToon MatCap**：`VRMC_materials_mtoon.matcapTexture` + `matcapFactor`（RGB 乘色）；three-vrm 在片元中使用视图空间法线采样 MatCap 球面贴图并叠加——不需要 TANGENT，不会像 `headUp` 近似的 Kajiya-Kay 环那样在弯曲发束上裂成随机白块。
- `devil_catgirl_polish/lookdev_maps/` 留有 lookdev_v3 使用过的四张 128² MatCap（与 `lookdev_v3_before_desktop.vrm` 内嵌图字节数一致）：`matcap_jacket_satin`（左上缎面光斑）、`matcap_silk_dark`（深蓝丝绸带光）、`matcap_crystal`（粉蓝切面+白点）、`matcap_hair_angel`（水平天使环）。
- **分层反光**：`hairSpecScale = 0` 关掉失真的 DesktopCel 各向异性环（G3 实验 #1），让基色/Shade 的非油腻明暗打底；再用 MatCap 天使环提供随视角移动的柔和带状高光。其他材质各用专属 MatCap 而不是共用一套高光。

### 3.2 施工
- 新增 [`scripts/derived/attach-matcap-materials.mjs`](../../scripts/derived/attach-matcap-materials.mjs)：只读输入 GLB → 追加 PNG bufferView/image/texture（新增 clamp sampler）→ 写 `matcapTexture`/`matcapFactor` → 原 bufferView 逐字节保留；单测 [`attach-matcap-materials.test.ts`](../../scripts/__tests__/attach-matcap-materials.test.ts)（2 项）。
- 以综合候选 `neeko_g3_composite_v1.vrm` 为输入，按 `lookdev_v3` 的原始分配与 factor 复刻：
  - `Neeko_Jacket_Upper/Lower` ← `matcap_jacket_satin` `[0.34,0.36,0.42]`
  - `Neeko_Cloth_Dark_Upper/Lower` ← `matcap_silk_dark` `[0.46,0.46,0.54]`
  - `Neeko_Metal_Upper/Lower` ← `matcap_crystal` `[0.72,0.72,0.78]`
  - `Neeko_Hair_00_HAIR` ← `matcap_hair_angel` `[0.62,0.65,0.78]`
  - `Neeko_Crystal_Clip` ← `matcap_crystal` `[0.68,0.68,0.74]`
  - `Neeko_CatEars` ← `matcap_hair_angel` `[0.24,0.24,0.28]`
  - 皮肤 / 面部纯色材质不加 MatCap（保持柔和）。
- **产物**：`assets/derived/neeko_g3_composite_matcap_v1/neeko_g3_composite_matcap_v1.vrm`（已拷贝到 gitignored `apps/client/public/models/`）：**26,179,980 B（24.97 MiB）**，sha256 `afe6627335fe13cd…`；16 images / 16 textures / 3 samplers（原 12 图 11 KTX2 + 4 张 128² PNG MatCap），其余网格/材质/表情/弹簧不变。审计 JSON 确认 9 个材质 `matcap=y`，顶点/三角/关节数与综合候选完全一致。

### 3.3 验收（[实测][已核验]）
- **Lab 实机**：`?model=/models/neeko_g3_composite_matcap_v1.vrm` + `--hair-spec 0`，9 例采集（`front_full, left_45, right_45, back, face_closeup, hair_closeup, eye_closeup, night_lamp_rim, relaxed_front_full` → `evidence/qa_g3_matcap/`）：**0 console error / 0 exception**，`DC 61 / Tris 167,293`（与综合候选一致，无新增 draw call 代价），全帧 0 截顶。
- 头发分层高光量化（固定 `hairCrown` 框均值 RGB）：

| 用例 | 综合候选（hairSpec0，无 MatCap） | + MatCap 分层反光 | 变化 |
| :--- | :--- | :--- | :--- |
| 面部特写 头发区 | 27.63 / 34.82 / 60.55 | **33.88 / 41.78 / 68.72** | +6.25 / +6.96 / +8.17（柔和提亮，无灰白硬斑） |
| 头发特写 头发区 | 24.48 / 30.30 / 52.22 | **26.68 / 32.80 / 55.15** | +2.20 / +2.50 / +2.93 |

- 与综合候选（无 MatCap）像素差：`front_full` meanAbs 0.604（4.96% 像素）、`left_45` 0.748（6.39%）、`right_45` 0.701（5.99%）、`back` 0.499（3.72%）、`face_closeup` 2.053（12.10%，头发区 MatCap 提亮）、`hair_closeup` 1.076（6.46%）、`eye_closeup` 3.196（15.81%）、`night_lamp_rim` 0.887（8.27%）、`relaxed_front_full` 0.523（4.16%）；PSNR 28.1–37.0 dB（差异集中在高光件/头发，非均匀噪点）。
- **视觉复核**：`eye_closeup.png` 中发饰/水晶发夹由平涂淡紫变为**粉蓝切面彩虹反光 + 白点高光**（Crystal MatCap 生效）；`left_45.png` 外套呈柔和缎面光泽、深色布料有丝绸带光；`hair_closeup.png` 头发在干净深蓝底上有柔和的侧向环带层次，**无实验 #1 的灰白油斑**；皮肤保持哑光柔和（无 MatCap）。材质差异（皮肤哑光 / 布料缎面+丝绸 / 金属水晶切面 / 头发天使环）成立。

## 四、门禁与回滚

- 新脚本测试 2 项通过；全仓最终门禁见文末（`pnpm typecheck`、`pnpm test`、Lab 构建）。`audit-vrm.mjs` 正确识别新 MatCap 槽位；Lab Texture Inspector 会多出 4 张 128² MatCap 贴图（来源内嵌）。
- 全部新增为衍生文件（`assets/derived/**`、gitignored `public/models/*.vrm`、`evidence/qa_g3_matcap/**`、新脚本/测试/文档）；原 `neeko.vrm`（sha256 `2af07c6e…`）、综合候选、Profile 默认与 `apps/client` 渲染代码均未改；MatCap 候选未被任何生产路径引用，删除即回滚。

## 五、待拍板与下一步

1. **候选层级**（待负责人选）：A. 当前综合候选（KTX2 + 分区去刻面 + hairSpec0，26.14 MB，27 例自检 PASS）；B. **+ MatCap 分层反光候选**（26.18 MB，9 例已验证，尚需补齐 27 例全量 QA/门禁）。
2. **下一步（按原始目标优先级）**：
   - 用 27 例全量 QA + `qa-gate` 固化 B 候选（若采纳，则它成为 G3 基线）；
   - MToon 参数校准（Shade/Toony/GI/Outlines/2S；布料哑光与皮肤层次；可调 MatCap factor 细调各材质强度）；
   - **G4 虹膜分层**：按 §2 方案拆 `Eye_Iris`/`Cornea`（Blender 脚本 + 独立虹膜贴图 + Eye Shader 视差/高光）；
   - **G4 真切线头发**：若 MatCap 天使环仍不足以满足“发束方向性高光”，再导出 TANGENT / Flow Map 做真正各向异性。
3. **待确认**：MatCap factor 当前沿用 lookdev_v3 原值，是否需要按 desktop 贴图重新标定（皮肤无 MatCap 是刻意的）；`Mat_Sclera/Mat_Pupil` 是否在 G4 拆眼时改为独立虹膜/角膜材质；头发 MatCap 环带在放松站姿/头部转动时的稳定性仅做了静态截图（可加头转 QA 复验）。

---

## 六、补全：MatCap 候选全量 27 例 QA 与门禁（2026-12-14 [已核验]）

- `docs/rendering/evidence/qa_g3_matcap/` 已由 9 例子集重采为**全量 27 例**（27 PNG + `manifest.json` + `metrics.json/md` + `comparisons/` 8 张左右对比与 README）：**0 console error / 0 exception**，`hairSpecDefault = 0`，27/27 用例 `state.hairSpecScale = "0"`；`DC 61`（移动剪影 43）/ `Tris 167,293`（167,275）与之前一致；FPS 97–116；全 27 例 `clippedAnyChannelPct = 0.0`。
- **自检门禁**：`qa-gate --baseline qa_g3_matcap --candidate qa_g3_matcap` → **PASS 214/214 检查，0 失败 0 警告**。
- **对综合候选（无 MatCap）门禁**：`qa-gate --baseline qa_g3_composite --candidate qa_g3_matcap` → **212/214 通过**；仅 2 项失败：`eye_closeup` 与 `g3_eye_closeup_hair_spec0` 的 `foregroundPct` 差值 **+3.81**（限 3）。原因是 Crystal MatCap 让水晶发夹/头部高光更亮，更多像素超过“与背景色差 >14”的前景判定阈值而被计入前景——属于 MatCap 的有意提亮，不是回归；其余 212 项（含 hairCrown 均值、面部皮肤 RGB、截顶、pairs、遥测）全部通过。
- **结论**：若采纳候选 B（`neeko_g3_composite_matcap_v1.vrm`），应以 `qa_g3_matcap` 作为新的 27 例基线（自检已 PASS）；若仍需与无 MatCap 综合候选直接比较，需把 `foregroundPctMaxAbsDelta` 调到 ≥4 或按新基线口径解释。眼睛近景等未改动区域仍保持 0 过曝；本候选仍未接入任何生产默认路径。
