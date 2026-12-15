# 角色资产溯源、VRM 结构审计与资产管线规范

> 覆盖主题：`ASSET_PROVENANCE` · `VRM_ASSET_AUDIT` · `ASSET_PIPELINE` · `ASSET_EDITABILITY`
> 最近更新：2026-12-14（G1 资产溯源与逆向审计，副本 worktree `rendering-lab-g0-e7989f`）
> 事实分级：**[已核验]** 本机实测/文件哈希 · **[源码]** 代码/脚本确认 · **[资产]** VRM/.blend 结构检查 · **[推断]** 技术推断 · **[假设]** 待验证 · **[建议]** 未实施

---

## 1. 资产溯源 (`ASSET_PROVENANCE`)

### 1.1 结论摘要

当前生产资产 `apps/client/public/models/neeko.vrm` 的**直接母版**是 `D:\Neeko-project\assets\redesign\devil_catgirl_polish\neeko_desktop_cel.blend`（2026-12-14 15:48），其网格底模带 **Tripo 生成指纹**，绑定骨架带 **Charakuru / CharaKit 权重迁移指纹**，并通过 **VRM Add-on for Blender 4.10.5** 导出。

```
Tripo 生成的 catgirl 底模（原始 GLB/FBX/任务记录：本机未找到）
  → Blender 精修（assets/redesign/devil_catgirl_polish/*.blend；Tripo 材质名 tripo_mat_01a25928* 见于前代 before_face_polish.vrm，当前导出材质已重命名为 Neeko_* / Mat_*）
  → CharaKit 权重迁移骨架 CharaKit_Weights_2fbfeb71_Rig（122 骨骼含 19 个 *_CharakitEnd，VRM 内 122 joints）
  → Charakuru 审查导出元数据（authors=["__CHARAKIT_REVIEW__"], version="undefined"）
  → neeko_desktop_cel.blend（37.2 MB，2026-12-14 15:48）
  → apps/client/public/models/neeko.vrm（42,350,076 B，2026-12-14 15:48）
```

同目录同时存在更早的 `neeko_lookdev_v3.blend`（13:38）→ `assets/archive/neeko_devil_catgirl_lookdev_v3_before_desktop.vrm`（10,875,408 B = 10.37 MiB / 10.88 MB，同为 83,959 面、18 MToon 材质，**12 张内嵌图 / 16 个 glTF texture 条目：4 张 JPEG 基色 + 8 张 PNG〔3 法线 + 4 MatCap + 1 outline mask〕，无 KTX2**；4 张 MatCap 被 9 个材质槽引用；按原始 RGBA8+mip 口径估算显存 40.75 MiB）。**当前 42,350,076 B（40.39 MiB / 42.35 MB）生产版是“桌面版贴图重烘焙后以 12 张 PNG 重新导出”的结果，而不是对 `lookdev_v3` 的简单改名。**

### 1.2 历史资产谱系（[已核验] 文件系统 + [资产] VRM 审计）

| 日期 | 资产 / 位置 | 规模 | 关键指纹 | 与本轮角色的关系 |
| :--- | :--- | :--- | :--- | :--- |
| 2026-11-25 | `D:\vroidmcp\neeko-work\final\Neeko_Intern_Maid.vrm` → `assets/archive/neeko_v1_intern_maid.vrm` | 10,293,660 B（9.82 MiB / 10.29 MB）· 36,454 tris · 21 材质 · 32 PNG | VRoid Studio via VRoid-Character-MCP | 前代 v1（非当前角色） |
| 2026-11-27 | `D:\vroidmcp\neeko-v2-work\final\neeko_v2_vroid_raw.vrm` → `assets/archive/neeko_v2_cyber_prodigy.vrm` | 9,894,216 B（9.44 MiB / 9.89 MB）· 38,527 tris · 20 材质 · 32 图（24 KTX2 Basis + 8 PNG）· 原始口径显存 86.54 MiB | VRoid Studio 2.16 · authors `Neeko Project VRoid-MCP` | 前代 v2（KTX2）；`docs/ASSET_GUIDE.md` 中 LookDev V2 资产 |
| 2026-11-28 | `assets/redesign/gemini_catgirl_base.vrm` | 14,650,616 B（13.97 MiB / 14.65 MB）· 45,444 tris · 12 材质 · 22 图 | VRoid Studio-2.16.0 | Gemini/Hunyuan Route B 分支，非当前资产 |
| 2026-12-01 | `assets/route-b/neeko_stage2_cel.vrm` / `neeko_stage2_cel.blend` | 28,582,632 B（27.26 MiB / 28.58 MB）· 53,011 tris · 21 mesh · 23 材质 | VRM Add-on 4.10.5 | Hunyuan Route B 分支，非当前资产 |
| 2026-12-10 | `assets/redesign/devil_catgirl_polish/neeko_face_polish.blend` → `neeko_face_polished.blend` | 52–54 MB blend | 贴图（head_basecolor_painted 等） | 当前角色面部精修过程文件 |
| 2026-12-10 | `assets/archive/neeko_devil_catgirl_before_face_polish.vrm` | 9,540,940 B（9.10 MiB / 9.54 MB）· 83,959 tris · 7 mesh / 15 primitive · 10 材质（4 `tripo_mat_01a25928*` + 6 `Mat_*`）· 4 JPEG · 259 primitive morph target（37 唯一）· 0 outline · 全材质 emissive `[1,1,1]` · 37.33 MiB | Tripo 材质名 + `*_clean` 贴图名 + `__CHARAKIT_REVIEW__` | 当前角色面部精修前存档；仅此受审文件保留 Tripo 材质名 |
| 2026-12-14 13:38 | `neeko_lookdev_v3.blend` → `assets/archive/neeko_devil_catgirl_lookdev_v3_before_desktop.vrm` | 10,875,408 B（10.37 MiB / 10.88 MB）· 12 images / 16 textures（4 JPEG 基色 + 8 PNG：3 法线 + 4 MatCap + 1 outline mask；**无 KTX2**）· 4 MatCap 被 9 材质引用 · 原始口径显存 40.75 MiB | VRM Add-on 4.10.5 · `__CHARAKIT_REVIEW__` | 当前拓扑的直接前版 |
| 2026-12-14 15:48 | `neeko_desktop_cel.blend` → **`apps/client/public/models/neeko.vrm`** | 42,350,076 B（40.39 MiB / 42.35 MB）· 12 PNG images / 12 textures · 83,959 tris | 同上 + 11 张 `desktop_textures` + 1 张 `lookdev_maps` 哈希匹配 | **当前生产目标资产** |
| 2026-11-27（mtime） | `apps/client/public/models/neeko.original-uncompressed.vrm` | 14,440,048 B（13.77 MiB / 14.44 MB）· 38,527 tris · 20 材质 · 32 PNG（无 KTX2）· 原始口径显存 176.54 MiB | VRM 1.0 · VRM Add-on 4.10.5 · meta `Neeko_Cyber_Prodigy` v2.0.0 / authors `Neeko Project VRoid-MCP` | **附带·非当前谱系**：V2 未瘦身基线（与 KTX2 版 v2 同几何/材质；`historical_vrms.json` 旧值 `uniqueMorphTargetNames=6`，正确并集 66） |
| 2026-12-13（mtime） | `apps/client/public/models/sample_anime.vrm` | 18,492,744 B（17.64 MiB / 18.49 MB）· VRM 0.x（exporterVersion `VRoid Studio-2.13.0` / generator `UniGLTF-2.64.1`）· 29,542 tris · 15 材质 · 27 PNG · 原始口径显存 139 MiB | meta `AvatarSample_A` · `pixiv VRoid Project` · `CC_BY_NC_SA` | **附带·第三方样例**：与 Neeko 无关；位于 `public/models`（静态直出、git 忽略），分发前应移出该目录或显式标注来源/许可 |

> 说明：① 表中 `MiB` 为二进制（1 MiB = 1,048,576 B），括注 MB 为十进制（1 MB = 1,000,000 B）；审计 JSON 字段名 `fileSizeMB` / `estimatedVramMB` 实际按 1024² 计算，数值为 MiB。② 后两行（`neeko.original-uncompressed.vrm`、`sample_anime.vrm`）是 `historical_vrms.json` 8 个受审文件中不在当前角色谱系内的附带资产（两者均位于 `D:/Neeko-project/apps/client/public/models/`，大小与 sha256 已核验）；`sample_anime.vrm` 是第三方 pixiv 样例（`CC_BY_NC_SA`），不应随产品静态分发。③ `historical_vrms.json` 由修复前脚本生成：多 mesh 模型的 `totals.uniqueMorphTargetNames` 仅取最后一个非空 mesh（`neeko.original-uncompressed` / `neeko_v2_cyber_prodigy` / `neeko_v1_intern_maid` 记为 6，应为 59+1+6=66；`neeko_stage2_cel` 记为 7，应为 74+1+7=82）；脚本已改为跨 mesh 去重并集并新增单测，按“证据只读”原则**未覆盖**已落盘 JSON。生产 `neeko.vrm` 的 37 个名称全在 `head_00033.001`，不受该缺陷影响。

**Tripo 指纹证据 [已核验/资产]**
- `assets/archive/neeko_devil_catgirl_before_face_polish.vrm`（9,540,940 B = 9.10 MiB / 9.54 MB；同 83,959 tris / 7 mesh / **15 primitive** / 37 唯一 morph 名称 / 259 primitive morph target，10 材质）是**唯一保留 Tripo 材质名的受审文件**：材质 `tripo_mat_01a25928`、`tripo_mat_01a25928.001/.002/.003` + 6 个 `Mat_*`，**0 个 outline**，4 张内嵌 JPEG（upper/lower/hair 为 1024² `*_clean`；head 为 2048² 较早版本 363,247 B，与 `tex_neeko/head_basecolor_clean_2048.jpg` 732,991 B 不同），10 个材质 `emissiveFactor` 均为 `[1,1,1]`，原始口径显存 37.33 MiB。当前 `neeko_desktop_cel.blend` 的导出材质与生产 `neeko.vrm` 已无 `tripo_mat_*` 名称（改用 `Neeko_*` / `Mat_*`），仅沿用 `*_clean` 贴图命名线索。
- 当前 VRM 与 blend 保留 `body_00001.001`、`head_00039.001`、`head_00033.001`、`head_00001.001`、`body_00052.001`、`body_00111.001`、`body_00142.001` 等 Tripo/CharaKit 风格部件命名（节点 extras 还记录 `assetPath` / `charakitRole`）。
- `D:\tmp\neeko-merge-backup-20261214-165211\NEEKO_BLENDER_REMODEL_CHECKLIST.md` 明确称目标模型为 “Tripo 生成素体”，并要求删除 “Tripo 糊脸贴图上的手绘五官”。

**Charakuru / CharaKit 指纹证据 [已核验/资产]**
- `neeko_desktop_cel.blend` 骨架对象名 `CharaKit_Weights_2fbfeb71_Rig`（122 骨）。
- 生产 `neeko.vrm` 节点中有 **19 个 `*_CharakitEnd` 节点**（`Ribbon_Hip_L_3_CharakitEnd`、`Skirt_B_2_CharakitEnd` 等）。
- 元数据 `authors: ["__CHARAKIT_REVIEW__"]`：该占位符出现在 `D:\charakuru-2.0.0-2026-12-06T10-31-10-566Z` 的 3 个文件中——`scripts/export-review.py:66`（写入占位作者）、`scripts/integrate-expressions.py:192`（authors 为空时写入）以及 `public/review-vrm.mjs:60`（保存审查元数据时拒绝把 `__CHARAKIT_REVIEW__` 当真实作者），均属 Charakuru 审查导出工具链；`charakuru-1.1.1` 无此字符串（[源码]）。`version: "undefined"` 为字符串，系审查导出时未填版本号的痕迹。
- 本机装有 `D:\charakuru-2.0.0-2026-12-06T10-31-10-566Z` 与 `charakuru-1.1.1-...`，其 `skills/tripo-agent-workflow` 描述了 Tripo Studio MCP 的 `tripo_multiview_to_model` / `tripo_uv_unwrap` / `tripo_texture_model` 流程。

### 1.3 缺失 / 待确认清单（[已核验] 本机搜索未找到）

| 目标 | 搜索范围 | 状态 |
| :--- | :--- | :--- |
| Tripo 原始 GLB/FBX/OBJ、4K 原始贴图、UV 导出、模型 ID/任务记录 | `D:\charakuru-2.0.0-*`、`D:\charakuru-1.1.1-*`、`D:\vroidmcp`、`D:\Neeko-project\assets`、Downloads/Documents/Desktop/AppData 常见目录（深度 ≤3–4） | **未找到**。仅存处理后的 `*_clean` 贴图与 VRM/blend。 |
| Charakuru 项目数据（`projects/`、`local/config.json`、`.charakit`、提示词/设计图/生成配置） | Charakuru 安装目录（`.gitignore` 忽略 `projects/` 与 `local/`，实际目录不存在）、`D:\` 深度 4 内 `*.charakit` | **未找到**。无法还原当时的 Charakuru 项目记录。 |
| 角色设计参考图 / 提示词 | 上述目录 + `assets/redesign/concept`（`element_squad/` 20 张 + `neeko_v2_details.png` / `neeko_v2_turnaround.png` 两张 V2 时代概念图；无当前 Devil_Catgirl 对应设计图） | **未与当前 Devil_Catgirl 一一对应**；需用户指认。 |
| 原始 `.vrm` 母版不可覆盖性 | 当前生产文件在 git 中为 ignored，二进制无版本历史 | 仅靠 `assets/archive/*` 与 `devil_catgirl_polish/` 副本；**必须遵守 §5 Immutable Source Policy**。 |

### 1.4 授权与元数据风险（[资产]）

生产 `neeko.vrm` 的 GLB JSON 原文 `extensions.VRMC_vrm.meta` 为（VRM 1.0 字段名）：

```json
{
  "name": "Neeko_Devil_Catgirl",
  "version": "undefined",
  "authors": ["__CHARAKIT_REVIEW__"],
  "licenseUrl": "https://vrm.dev/licenses/1.0/",
  "avatarPermission": "onlyAuthor",
  "allowExcessivelyViolentUsage": false,
  "allowExcessivelySexualUsage": false,
  "commercialUsage": "personalNonProfit",
  "allowRedistribution": false,
  "modification": "prohibited",
  "allowPoliticalOrReligiousUsage": false,
  "allowAntisocialOrHateUsage": false,
  "creditNotation": "required"
}
```

> 原文没有 `thumbnailImage` 键（`audit-vrm.mjs` 规范化输出补成 `null`）；VRM 1.0 也没有 `allowedUserName`，那是 `audit-vrm.mjs` 把 `avatarPermission` 映射成的规范化别名字段（见 `neeko_vrm_prod.json` 的 `meta`，该 JSON 是规范化摘要，不是原文全量）。本块为直接解析 GLB JSON 的原始字段。

- `modification: "prohibited"`、`avatarPermission: "onlyAuthor"`（规范化别名 `allowedUserName`）、`allowRedistribution: false`、`creditNotation: "required"`（禁止再分发且要求署名）与四个 `allow*Usage: false`，加上 `authors` 为占位符，属于**元数据层面的合规风险**（该项目自有资产可通过填写真实作者/授权与版本号修正，但在对外分发前必须由负责人确认并在母版修元数据后重新导出）。本轮不擅自修改。

---

## 2. 原理：资产侧为什么决定二次元渲染上限

- **Base Color 里烘焙了光照/刻面，会与实时卡通着色打架 [资产] [推断]**：`upper_desktop_2048.png` 与 `head_basecolor_clean.png` 本身带绘画式明暗与三角刻面（外套绗缝区域是明显的多边形块面）。MToon/DesktopCel 还会在其上再乘 `shadeColor`、阈值与高光，导致 (a) 外套出现“刻面化”高光边界、(b) 阴影区域出现双层色阶。**这不是单纯 Shader 或法线贴图造成的**——本次审计推翻了 G0 报告中“仅缺 TANGENT 导致刻面”的单一假设（TANGENT 缺失仍是法线/各向异性的限制项）。
- **MToon ≠ PBR [源码]**：MToon 用 `baseColor`、`shadeColor`（或 `shadeMultiplyTexture`）、`shadingShiftFactor`、`shadingToonyFactor`、`giEqualizationFactor`、MatCap、参数化 Rim 与描边工作，没有 Roughness/Metalness 语义；因此资产是否带 `shadeMultiplyTexture`、MatCap、法线、切线、控制遮罩，直接决定在 MToon 内能调出多少层次。
- **TANGENT 与各向异性**：切线空间法线贴图与 Kajiya-Kay 高光都需要稳定的发束/面片切线。本资产全部 23 个 primitive 无 `TANGENT`，Three.js 只能使用屏幕空间导数求切线（近似副法线）或如现有 `DesktopCel` 用 `uCelHeadUpWorld` 投影近似发丝方向 → 法线贴图的逐面片差异与头发天使环在弯曲发束上错位。
- **UV 与遮罩**：每个网格只有一个 `UVMap`（`TEXCOORD_0`），没有 `TEXCOORD_1`。ShadingGrade / Face Shadow Mask / ILM / Flow Map 都依赖现有 UV 图集，因此任何新控制贴图都必须与现有 atlas 对位（或先在 Blender 重排 UV）。
- **眼部层次**：当前 Head 网格内的眼睛是松散组件 + 独立材质（`Mat_Sclera`、`Mat_Pupil`），没有 Iris 凹面/Cornea 凸面的独立层；MToon 无法凭空产生视差通透感。
- **VRM 元数据与体积**：18 个材质全为 `OPAQUE + doubleSided`，没有 `MASK` 蕾丝/透眉层；12 张 PNG 2048/1024 贴图占 33.6 MB（占文件 79.4%），原始 RGBA8+mip 估算显存 **186.75 MiB**（详见 §3）。

---

## 3. `neeko.vrm` 深度审计（G1 实证）

审计工具：[`scripts/audit-vrm.mjs`](../../scripts/audit-vrm.mjs)（零依赖、只读 GLB JSON/BIN 解析；单测 `scripts/__tests__/audit-vrm.test.ts`）。
原始数据：`docs/rendering/evidence/audit/neeko_vrm_prod.json`、`historical_vrms.json`、`blend_neeko_desktop_cel_inspect.json`、`blend_neeko_desktop_cel_geometry.json`。

### 3.1 容器与元数据

| 项目 | 实测值 | 证据 |
| :--- | :--- | :--- |
| 文件 | 42,350,076 B（40.39 MiB）sha256 `2af07c6ec1a8f1a0…` | [已核验] |
| 规范 | VRM 1.0（`VRMC_vrm 1.0`、`VRMC_materials_mtoon`、`VRMC_springBone`、`KHR_materials_unlit`、`KHR_materials_emissive_strength`） | [资产] |
| 生成器 | `VRM Add-on for Blender v4.10.5 with Khronos glTF Blender I/O v5.3.43` | [资产] |
| 节点/Skin | 129 nodes · 1 skin · 122 joints · 54 humanoid bones（15 项必需骨齐全，含 eye.L/R；可选 `jaw` 缺失）+ 19 个 `*_CharakitEnd`（skin/spring joints，不计入 humanoid 槽位） | [资产] |
| 表情 | 18 VRM 预设 + 29 自定义 = **47**（运行时面板一致）；morph target 唯一名称 **37**（全在 `head_00033.001` 的 8 个 primitive 上，共 296 个 primitive target = **1 个未使用的 `Basis.001` + 36 个 `EA_*`**；47 个表达式全部为 morph 绑定，仅绑定索引 1..36，0 个材质/纹理绑定） | [资产] |
| SpringBone | 19 springs · 67 joints · 16 colliders · 11 colliderGroups（hair 5 链×4=20 joints；ribbons 5 springs=18 joints〔3/3/4/4/4〕；skirt 8 向×3=24；tail 1 链×5=5〔4 段 + CharakitEnd〕） | [资产] |
| LookAt | `type: bone`（水平内 16/外 18、垂直下 15/上 14） | [资产] |

> 纠偏：早期文档沿用 LookDev V2 的“59+ morph targets / 66 total”表述，对当前 Devil_Catgirl 不成立；当前为 37 个唯一 morph 名称（36 个已绑定 `EA_*` + 1 个未使用 `Basis.001`）、47 个表情。

### 3.2 贴图（12 张，全部 PNG；11 张 SHA-256 匹配 `devil_catgirl_polish/desktop_textures/*`，第 12 张匹配 `lookdev_maps/head_outline_mask_128.png`，12 张全部哈希核验）

| # | 名称 | 尺寸 | 字节 | 匹配的本地文件 |
| :-: | :--- | :--- | ---: | :--- |
| 0 | Neeko_Upper_Desktop_2K | 2048² | 4,762,110 | `desktop_textures/upper_desktop_2048.png` |
| 1 | Neeko_Upper_Shade_2K | 2048² | 4,627,172 | `upper_shade_2048.png` |
| 2 | Neeko_Upper_Normal_1K | 1024² | 555,289 | `upper_normal_1024.png` |
| 3 | Neeko_Lower_Desktop_2K | 2048² | 4,936,037 | `lower_desktop_2048.png` |
| 4 | Neeko_Lower_Shade_2K | 2048² | 4,278,121 | `lower_shade_2048.png` |
| 5 | Neeko_Lower_Normal_1K | 1024² | 300,953 | `lower_normal_1024.png` |
| 6 | Neeko_Hair_Desktop_2K | 2048² | 3,969,761 | `hair_desktop_2048.png` |
| 7 | Neeko_Hair_Shade_2K | 2048² | 2,933,341 | `hair_shade_2048.png` |
| 8 | Neeko_Hair_Normal_1K | 1024² | 523,811 | `hair_normal_1024.png` |
| 9 | Neeko_Head_Desktop_2K | 2048² | 3,273,695 | `head_desktop_2048.png` |
| 10 | Neeko_Head_Shade_2K | 2048² | 3,454,507 | `head_shade_2048.png` |
| 11 | Neeko_Face_OutlineMask | 128² | 5,948 | `lookdev_maps/head_outline_mask_128.png` |

- 内嵌图片总计 **33,620,745 B**（占文件 79.4%）；按 RGBA8 + 完整 mip 链估算显存 **195,821,564 B ≈ 186.75 MiB**（**原始未压缩上界**；脚本字段 `vramEstimateModel = raw RGBA8 + full mip chain upper bound`，对 KTX2/JPEG 也不折算压缩率）。
- 对照（同一“原始 RGBA8+mip”口径）：当前生产 **186.75 MiB** > 旧 V2 未瘦身基线 `neeko.original-uncompressed.vrm` **176.54 MiB** > 旧 V2 KTX2 `neeko_v2_cyber_prodigy.vrm` **86.54 MiB**（该口径对 24 张 KTX2 仍按 4 B/texel 估算，是偏高的上界）；直接前版 `lookdev_v3_before_desktop.vrm` **40.75 MiB**（文件 10.37 MiB / 10.88 MB；12 images / 16 textures = 4 JPEG 基色 + 8 PNG，**无 KTX2**）。`docs/ASSET_GUIDE.md` 所记旧 V2 “22.29 MB”是更早的保守 KTX2 显存估算口径，不能与上表原始口径直接相减。**按文件大小（40.39 MiB）与同口径原始估算（186.75 MiB），当前生产版都是最重的一版。**
- 旁挂贴图：`apps/client/public/models/neeko_hair_spec_mask.png`（1024²，662,268 B，sha256 `e6efc14e25399a26…`）与 `desktop_textures/hair_spec_mask_1024.png` SHA-256 完全一致；`neeko_face_sdf.png`（512×512，64,812 B）sha256 `2e07232c99dd766c…`，未在 polish 目录找到同哈希源文件（G1 采证时记录与临时备份同哈希，当前备份路径已不在磁盘），来源待确认。

**旁挂 / 未打包贴图盘点（只读）**

| 位置 | 内容 | 关系 / 状态 |
| :--- | :--- | :--- |
| `apps/client/public/models/neeko_hair_spec_mask.png` | 1024²，662,268 B | 与 `desktop_textures/hair_spec_mask_1024.png` 同哈希；DesktopCel Hair Profile 的 `uHairSpecMask` |
| `apps/client/public/models/neeko_face_sdf.png` | 512×512，64,812 B | FaceSDF 双通道贴图；生成脚本未找到，待确认 |
| `devil_catgirl_polish/desktop_maps/` | 7 张 2048² AO/MatID PNG：`hair_ao_2048.png` 971,144 B、`hair_matid_2048.png` 178,444 B、`head_ao_2048.png` 1,740,745 B、`lower_ao_2048.png` 1,671,202 B、`lower_matid_2048.png` 271,353 B、`upper_ao_2048.png` 3,115,345 B、`upper_matid_2048.png` 323,576 B | **未打包进 `neeko_desktop_cel.blend`（其 12 张打包图不含这些文件）、也未嵌入 VRM 或任何受审历史 VRM**；来源/用途未证实，G1 待确认 |
| `devil_catgirl_polish/lookdev_maps/` | 8 张 PNG：`hair_normal_256.png`、`upper_body_normal_512.png`、`lower_body_normal_512.png`、4 张 `matcap_*.png`、`head_outline_mask_128.png` | 8 张哈希全部匹配 `lookdev_v3` 的 8 张非基色内嵌图（生产版也复用其中 `head_outline_mask_128.png`） |
| `devil_catgirl_polish/tex_neeko/` | 4 张 JPG：`hair_basecolor_1024.jpg`、`upper_body_clean_1024.jpg`、`lower_body_clean_1024.jpg`、`head_basecolor_clean_2048.jpg`（732,991 B） | 4 张哈希全部匹配 `lookdev_v3` 的 4 张 `*_opt` JPEG；`before_face_polish` 的 `head_basecolor_clean`（363,247 B）与其中 head 图不同 |

### 3.3 材质（18 个，全部 MToon / OPAQUE / doubleSided；12 个带 worldCoordinates 描边，0 个 MatCap）

| 材质 | 基色/法线/Shade 贴图 | shift / toony / gi | outline 宽度 | 备注 |
| :--- | :--- | :--- | ---: | :--- |
| Neeko_Body_Upper_SKIN / Lower_SKIN | Upper/Lower Desktop + Shade，无法线 | -0.08 / 0.74 / 0.66 | 0.00078 | 皮肤 |
| Neeko_Jacket_Upper / Lower | Desktop + Normal + Shade | -0.02 / 0.85 / 0.74 | 0.0011 | 外套 |
| Neeko_Cloth_Dark_Upper / Lower | Desktop + Normal + Shade | +0.02 / 0.84 / 0.72 | 0.0011 | 深色布料/裙/尾/飘带 |
| Neeko_Metal_Upper / Lower | Desktop + Normal + Shade | -0.04 / 0.72 / 0.65 | 0.0009 | 金属件 |
| Neeko_Hair_00_HAIR | Hair Desktop + Normal + Shade | -0.02 / 0.84 / 0.75 | 0.0009 | 头发（35k 面中的大部分） |
| Neeko_Crystal_Clip | **复用 Hair 贴图** | -0.04 / 0.68 / 0.60 | 0.0008 | 无独立金属/水晶贴图 |
| Neeko_Face_00_SKIN | Head Desktop + Shade，无法线 | -0.10 / 0.72 / 0.65 | 0.0006 | 脸部（`Mat_LipRim` 等为纯色） |
| Neeko_CatEars | **复用 Head 贴图** | -0.02 / 0.82 / 0.72 | 0.00095 | 猫耳 |
| Mat_LipRim / MouthInner / Teeth / Tongue / Sclera / Pupil | 无贴图（纯色） | — | none | 6 个面部内腔/眼部材质 |

- 所有材质 `shadingShiftTexture = null`、`matcapTexture = null`（`lookdev_v3` 曾有 4 张 128² MatCap：Jacket_Satin / Silk_Dark / Crystal / Hair_AngelRing，被 9 个材质槽引用；`lookdev_v3` 的 `shadeMultiplyTexture` 复用基色 JPEG，无独立 shade 图）。
- 所有材质 `alphaMode = OPAQUE`、`doubleSided = true`、`emissiveFactor` 除 Metal/Crystal 外为 0。

### 3.4 网格（7 mesh / 23 primitive / 66,121 顶点 / 83,959 三角；全部仅 `POSITION/NORMAL/TEXCOORD_0/JOINTS_0/WEIGHTS_0`，**无 TANGENT / TEXCOORD_1 / COLOR**）

| Blender 对象（blend） | glTF mesh | 顶点 / 三角 | Primitive 材质 | 结构证据（blend 几何检查） |
| :--- | :--- | ---: | :--- | :--- |
| `Body` | `body_00001.001` | 25,643 / 32,768 | 8：Upper/Lower 的 SKIN、Jacket、Cloth_Dark、Metal | 126 个松散组件；含上衣、外套、下装、四肢皮肤 |
| `Hair` | `head_00039.001` | 7,672 / 10,102 | 2：Hair、Crystal_Clip | 50 组件（刘海/丸子/发饰），全部绑定 head |
| `Head` | `head_00033.001` | 5,141 / 6,797 | 8：Face、LipRim、MouthInner、Teeth、Tongue、Sclera、Pupil、CatEars | 43 个松散组件：脸 1,455 顶点、猫耳 4 组件、眼 R/L 各 86 顶点等；**38 个 Blender shape keys（Basis + 37 个导出为 glTF morph targets；glTF 名称中 1 个为未使用的 `Basis.001` + 36 个 `EA_*`）** |
| `Spring_01_hair` | `head_00001.001` | 19,098 / 24,893 | 1：Hair | 87 组件，16 个顶点组（Hair_Back/Side L/R/C 链） |
| `Spring_02_skirt` | `body_00052.001` | 6,937 / 7,224 | 1：Cloth_Dark_Lower | 54 组件（裙摆褶）；`top_components` 除 2 个主体（3,259 / 822 顶点）外还列出 1 个 **3 顶点/1 面**碎片与多个 **7 顶点/5–6 面**小碎片（均为 `hips` 权重，z≈1.046–1.070 m），结构 QA 项 |
| `Spring_03_tail` | `body_00111.001` | 1,184 / 1,595 | 1：Cloth_Dark_Lower | 2 组件：主体 812 顶点 + **1 个孤立三角碎片**（3 顶点，z≈0.414m） |
| `Spring_04_ribbons` | `body_00142.001` | 446 / 580 | 2：Cloth_Dark_Upper + Lower | 7 组件：Ribbon_ArmStrap_R×2、Wrist_L×2、Cuff_R×1、Hip_L×1（z 0.537–1.018）、Hip_R×1（0.539–0.969） |

- `neeko_desktop_cel.blend` 共 **57 对象**（9 MESH、1 ARMATURE、45 EMPTY、1 CAMERA、1 LIGHT）、**31 材质**、**14 图像**。未导出/辅助项：`Cube`（12 tris，`hide_render=false`，因不在 rig 层级内未导出）、`EA_MaskSkin`（1,824 tris，12 shape keys，`hide_render=true`）、45 个空物体 = 19 个 `EA_MaskFollower_0..18` + 8 个 `EA_MaskPoint_*` + 18 个 `*Collider*`。
- 骨架对象携带审查态 VRM 元数据：`vrm_meta = { vrm_name: "Motion review", version: "", authors: ["__CHARAKIT_REVIEW__"], allowed_user_name: null, commercial_usage: "personalNonProfit", modification: "prohibited", spec_version: "1.0" }`，且读取表达式组时报错 `vrm_err = TypeError('Vrm1ExpressionsPresetPropertyGroup' object is not iterable)`。
- 31 材质 = 18 个导出材质（12 个 `Neeko_*` 带贴图/描边 + 6 个纯色 `Mat_*`）+ 12 个 `MToon Outline (…)` 辅助材质 + `Material`；14 图像 = 12 张打包 FILE 生产贴图 + `Render Result` + `Viewer Node`（V2 之外的 `desktop_maps` AO/MatID 未打包进 blend）。
- 材质/节点耗时占比：头发 34,995 tris（Hair 10,102 + Spring_01_hair 24,893）= 整模 **41.7%**；身体 32,768（39.0%）；头 6,797（8.1%）；裙 7,224（8.6%）；尾+飘带 2,175（2.6%）。

---

## 4. 可编辑性逐项评估（[资产] 证据）

| 项目 | 检查结果 | 证据 | 评级 |
| :--- | :--- | :--- | :-: |
| Mesh 可分离性 | 头/头发/长后发/身体/裙/尾/飘带为 7 个可独立编辑对象；但眼睛、口腔、猫耳与脸同属 Head 单个 mesh（靠材质/松散组件区分） | blend object 列表 + 组件分析 | B |
| UV | 每个 mesh 仅 1 个 `UVMap`/`TEXCOORD_0`，共享图集，无第二套 UV | glTF attributeUsage + blend | B |
| Normal | 全部 primitive 有 NORMAL；blend 对象 `has_custom_normals=True`；是否已做面部平滑法线传递未证实 | audit + blend | B |
| Tangent | **全部 23 primitive 无 `TANGENT`** | attributeUsage | C（对法线/各向异性路线） |
| Base Color | 4 套 2048² “desktop” PNG，带烘焙明暗/刻面与绘画式笔触，非纯 albedo | 贴图直读 + sha 匹配 | C（需清理/重制 albedo 才能发挥卡通着色） |
| Normal Map | 3 套 1024²（upper/lower/hair）PNG 法线，细节偏弱（以笔触浮雕为主），无切线依赖可用 | 贴图直读 | B |
| Shadow / Shade 贴图 | 12 个带贴图材质有 MToon `shadeMultiplyTexture`（共享 4 套 2048² shade：Upper/Lower/Hair/Head）；6 个纯色面部内腔/眼部材质（`Mat_LipRim/MouthInner/Teeth/Tongue/Sclera/Pupil`）无贴图也无 shade；无 Shading Shift Texture、无 Face Shadow Mask / ILM | audit mtoonSlots | B |
| Mask / 局部控制 | 内嵌仅 128² `Neeko_Face_OutlineMask`；旁挂 512² `neeko_face_sdf.png` + 1024² `hair_spec_mask`（与 desktop_textures 同哈希）；无 ILM/ShadingGrade/FlowMap；生产版 MatCap 全无（`desktop_maps/` 的 7 张 AO/MatID 未打包未引用） | audit + sha256 | C |
| Bone | 122 joints；54 humanoid bones（15 项必需骨齐全，含 eye.L/R；可选 `jaw` 缺失）+ 19 个 `*_CharakitEnd`（spring/skin joints，非 humanoid 槽位）；Spring 链命名清晰 | audit | A |
| BlendShape | 37 个唯一 morph targets（1 个未使用 `Basis.001` + 36 个 `EA_*`；Head 的 8 个 primitive 共 296 个 primitive targets；Blend 内 Head 为 38 个 shape keys 含 Basis），18 预设 + 29 自定义 = 47 表情全部为 morph 绑定；实测 happy（1.21%）/ blink（1.93%）明显变化，`Mouth Aa 0.8` 仅 0.14% 像素变化（可见但弱，口型区需单独复验） | audit + QA 截图 | B |
| SpringBone | 19 springs / 67 joints / 16 colliders / 11 groups；但 `Spring_03_tail` 含 1 个孤立三角碎片，`Spring_02_skirt` 含 3 顶点/7 顶点小碎片，`Spring_04_ribbons` 7 个松散组件在 T-Pose 下悬空/穿模 | audit + blend 几何 + QA | B |
| 体积 / 显存 | 42.35 MB（40.39 MiB），PNG 占 33.6 MB；同口径原始 RGBA8+mip 估算显存 186.75 MiB（旧 V2 未瘦身基线 176.54 MiB / KTX2 版 86.54 MiB；`docs/ASSET_GUIDE.md` 的 22.29 MB 为旧保守口径） | audit | D（必须治理） |
| 元数据 / 授权 | 作者占位符、version 字符串 `"undefined"`、`modification: prohibited`、`avatarPermission: onlyAuthor`（规范化别名 `allowedUserName`）、`allowRedistribution: false`、`creditNotation: required`、四项 `allow*Usage: false` | audit meta + raw GLB JSON | C |

### 综合评级：**B 级（可编辑基础完整、需局部资产修复 + 贴图/体积治理）**
- 支撑 B 的达标项：VRM 1.0 结构完整；54 bones（15 必需骨齐全）+ 37 morph（36 已绑定）+ 47 表情可驱动；MToon 18 材质参数与 12 材质 Shade 贴图齐全；头发/脸/身体可独立在 Blender 编辑；有直接母版 `.blend` 与多代存档。
- 限制上限的扣分项：① 体积/显存 D（PNG 42.35 MB / 186.75 MiB）；② Base Color 烘焙刻面与绘画光照（C）；③ 无 TANGENT、无 ILM/ShadingGrade/Face Shadow Mask、无 MatCap（C）；④ 眼部未分层、猫耳/水晶复用贴图；⑤ 授权元数据为审查占位态且禁止再分发；⑥ tail/skirt 碎片与飘带物理绑定待修。
- 未评 A 的原因：不具备“完整优化基础”（需要重制/清理 albedo 贴图与补控制贴图），但远未到 D（无需重新生成模型）。

---

## 5. 画面问题 → 资产证据映射（对应 G0/G1 截图发现）

| # | 观察到的问题（QA 截图 `docs/rendering/evidence/qa_g1/`） | 证据等级 | 已证实 / 推断 |
| :-: | :--- | :--- | :--- |
| 1 | 头发大片灰白油亮斑块（hair_closeup / eye_closeup / face_closeup） | [源码]+[资产] | `desktop-cel-shader.ts` 头发 Profile 用 `uCelHeadUpWorld` 近似发丝切线，`ring1 = smoothstep(0.78,0.89,pow(sinTH,52)) * (0.40+0.60*maskVal)`、`ring2` 叠加；旁挂 spec mask 是随机亮块（与 `hair_spec_mask_1024.png` 同哈希）。**推断**：无真实切线/流向 + 高次幂环 + mask 亮块 → 高光呈硬边斑块；hair albedo 本身不含白斑。需 G3 用 lab A/B（关闭桌面高光 / 改亮度与阈值）证实贡献比例。 |
| 2 | 外套/袖子三角刻面感 | [资产] | **已推翻单一 Shader 假设**：`upper_desktop_2048.png` 基色贴图本身已有三角刻面烘焙（与 head/upper 贴图直读一致）。TANGENT 缺失让法线贴图按面片近似，是次要放大因素。优先清理 albedo，再评估法线。 |
| 3 | 袖口/臂侧绑带悬空，臀部飘带僵硬穿过尾侧 | [资产]+[已核验] | `Spring_04_ribbons` 7 个松散组件绑定 Ribbon_ArmStrap_R/Wrist_L/Cuff_R/Hip_L/R 等 spring 骨。**G2 复验（`qa_g2/relaxed_front_full.png`、`relaxed_back.png`）**：放松站姿下袖带/臀侧飘带自然垂落、不再横穿尾巴 → 该问题主要是原生 T-Pose 观察条件造成的姿态伪影，而非权重脱节。尾部 `Spring_03_tail` 另有 1 个孤立三角碎片仍待清理。 |
| 4 | 橙色尾尖从外套下摆穿出（45°/侧面） | [资产]+[已核验] | `Spring_03_tail` 包围盒 z 0.40–1.02m、x 0.035–0.349，与外套下摆空间重叠。**G2 复验**：`qa_g2/relaxed_left_45.png` 放松站姿下仍可见橙色尾部从左髋外套下摆侧面穿出（正/背面不明显）→ 尾部-外套穿插真实存在，留 G3/G4 处理（权重/碰撞体/外套层）。 |
| 5 | 腿部红色竖线 | [资产]+[推断] | 疑似 `lower_desktop_2048.png` 贴图接缝或烘焙边线（side/45° 可见），尚未定位到具体 UV 像素，列入 G1 待定位（Blender UV 视口核对）。 |
| 6 | 头发特写构图偏低、眼部特写偏离中心 | [已核验] | Lab 机位计算问题（`hair` 目标点高于头顶、`eye` 目标点高于眼中心约 5cm）；本次已修复 `apps/rendering-lab/src/camera-presets.ts` 并新增单测（见 §7）。 |
| 7 | 背面头发与外套层次糊、发束融合 | [资产]+[推断] | 长后发 24,893 tris 全双面 OPAQUE + 无透眉/透明分层，头发与外套共用同亮度高光；与参考图差距需 G3 组合调整。 |

**G1 QA 量化基线（`evidence/qa_g1/metrics.json`，2026-12-14）**
- 过曝：全部 16 例全帧与统计区均 **0 个 ≥250 截顶像素**（全帧最大通道值 203；`clippedAnyChannelPct = 0.0%`、`faceSkin.clippedRedPct = 0.0%`）→ 基线不存在过曝/红通道溢出，头发“油光”不是高光截顶造成。
- 颜色/亮斑：`face_closeup` 面部皮肤固定框均值 RGB **127.22 / 113.81 / 113.36**；固定 `hairCrown` 采样框中性亮斑（luma>0.42 且 sat<0.38，框内全部像素均值）**8.793%**（face 框 95,904 px）/ **6.413%**（hair_closeup 框 237,168 px）。注意：该固定矩形框未做头发语义分割，框内含背景、猫耳内毛与脸皮肤（face 框 23.91%、hair 框 53.7% 的像素位于背景差分掩膜之外），只能作同机位相对基线，不能解读为“纯头发高光占比”。
- 光扫/表情：主光方位 -60°/+60° 相对 `face_closeup` 分别改变 **27.14% / 10.53%** 像素，-60° vs +60° 改变 **30.34%**（正负不对称）；happy / blink / mouth_aa 分别改变 1.21% / 1.93% / **0.14%**（口型变化弱）。
- 性能/错误：桌面 DC 61 / Tris 167,293（含 outline），移动剪影（386×840）DC 43 / Tris 167,275；headless FPS **92–118（中位 116；`eye_closeup` 92、`expr_blink` 112 为低值）**；console error 0 / exception 0。
- 口径警告：`foregroundPct`、`foreground` 均值/p95 与 `bboxForegroundPct` 来自“与左上角背景色 max-channel 差 >14”的**场景背景差分**，Loft 地面/光晕会并入前景（如 `mobile_390x844_silhouette` 报 63.72%、全部用例 bbox x=[0,100]），**不是角色抠像掩膜**；引用时必须带此限定（脚本 `qa-analyze.py` 已加口径元数据与脚注，G2 改用背景板/剪影掩膜后再重算）。

---

## 6. 方案：资产管线与治理（`ASSET_PIPELINE`）

### 6.1 强制规范：原资产不可覆盖（Immutable Source Policy）[建议]
1. **母版只读**：`apps/client/public/models/neeko.original-uncompressed.vrm`、`assets/archive/*`、`assets/redesign/devil_catgirl_polish/*.blend` 与 `desktop_textures` 原始文件永不原地覆盖；所有衍生写入 `assets/derived/<asset>_<stage>_<version>/`。
2. **版本化命名**：衍生 VRM 用 `neeko_<stage>_v<N>.vrm`（如 `neeko_g1_ktx2_v1.vrm`），并在旁挂 `manifest.json` 记录：源文件 sha256、生成脚本与参数、`RenderingProfile` 版本、QA 证据路径、通过日期。
3. **旁挂控制贴图**：Face SDF、Hair Spec Mask、未来 ILM/ShadingGrade/FlowMap 以旁挂资产（`assets/derived/.../maps/` 或 `apps/client/public/models/`）管理并由 `RenderingProfile` / `sidecarMaps` 显式引用，不改动 `.vrm` 二进制即可迭代与回滚。
4. **晋升流程**：Lab 16 项 QA → 指标对比 → 人工确认 → 更新 `apps/client` 默认 URL/资产（单独提交，可单次 revert）。
5. **元数据修正**：对外分发前由负责人确认授权范围，在母版 `.blend` 填写真实 `authors`/`version`/`license` 后导出（当前只报告风险，不修改）。

### 6.2 资产治理路线对比（G1 范围）

| 路线 | 做法 | 优点 | 风险/代价 | 推荐 |
| :--- | :--- | :--- | :--- | :--- |
| A. KTX2 瘦身（最小改动） | 对当前 42.35 MB VRM 运行 `scripts/slim-neeko-vrm.mjs --input neeko.vrm --output assets/derived/...` | 当天可把 12 PNG 压回 ~10 MB 内，恢复移动端预算；不改几何 | 不解决烘焙刻面/油光根因；脚本按需用 npm 安装 `ktx2-encoder@^0.6` + `sharp@^0.35` 到临时目录（当前为空、首次需联网；**不依赖 gltf-transform/toktx**） | **G3 先做**（衍生版，不覆盖母版） |
| B. 清理 Base Color（去烘焙光照）+ 保留现有 MToon | 用 `head_basecolor_clean`/`upper_body_clean` 等更干净的母图或在 Krita 去明暗/去刻面；重建 Shade/ShadingGrade 遮罩；重新导出（保留 37 morph） | 直接消除外套刻面与双层阴影；符合“先 MToon 后自定义 Shader” | 需要 UV 对齐的手工/半自动修图；需 Blender Shape-Key-Safe 导出 | **G3 主路线** |
| C. 几何/外层重构（TANGENT、眼部拆层、飘带权重、尾部碎片） | Blender 5.3：删除 tail 碎片、重算飘带权重/碰撞体、导出 TANGENT、可选拆分 Iris/Cornea | 解锁法线/A 各向异性/眼部视差上限 | 工作量大、影响面广，必须单独 PR 与衍生文件 | **G4 条件触发**（仅当 A+B 仍不足） |

### 6.3 G1 已验证工具
- `node scripts/audit-vrm.mjs <vrm> [--json <out>] [--extract <dir>] [--compare <dir>]`：对任意 VRM/GLB 输出结构审计 JSON（本次生产 + 8 个历史 VRM 均已跑通）。**G1 对账后更新**：跨 mesh 去重并集 morph 名称、VRM 0.x meta/spring/lookAt 归一化、KTX2/JPEG/WebP/截断图边界保护、显式 `vramEstimateModel` 原始口径说明、`missingHumanBones` 数组与 `jsonChunkBytes`、严格参数解析、`--compare` 多目录合并、多输入 `--extract` 分子目录、输出改为 cwd 相对路径（已落盘的历史审计 JSON 保留旧格式未覆盖）。
- Blender 5.3 后台只读检查脚本（本次以 `/tmp` 脚本运行，结论落到 `evidence/audit/blend_*.json`）。

---

## 7. 施工与验收（本轮已完成项）

| 施工项 | 文件范围 | 结果 |
| :--- | :--- | :--- |
| VRM 结构审计工具 + 单测 | `scripts/audit-vrm.mjs`、`scripts/__tests__/audit-vrm.test.ts` | 通过；生成 `evidence/audit/*.json` |
| 生产/历史资产与 blend 审计 | 只读访问 `D:\Neeko-project\assets\...`、`D:\charakuru-2.0.0-*`、`D:\vroidmcp` | 完成；母版未改动 |
| Lab 特写机位修正 | `apps/rendering-lab/src/camera-presets.ts`、`__tests__/camera-presets.test.ts` | `hair_closeup` 头顶留白 ~37%→约 22%，`eye_closeup` 眼睛从 ~300px 偏下回到画面中心；G1 对账后 camera 单测增至 6 项通过（新增夹取/非法测量用例；依赖边界扫描改为递归并跳过 `__tests__`） |
| 文档纠偏 | 本文件、`RENDERING_PIPELINE_AND_RESEARCH.md`、`IMPLEMENTATION_AND_UNITY_EVAL.md`、`README.md` | 完成 |

**验收标准（G1）**
- 任何关于资产的结论必须指向 `evidence/audit/*.json` 字段或文件哈希；无法证实的进入“待确认清单”。
- `pnpm typecheck && pnpm test` 全绿（本次最终数字见 `G1_DELIVERY_REPORT.md`）。
- 回滚：本阶段只新增只读脚本/证据/文档；`apps/rendering-lab/src/camera-presets.ts` 的机位修正为 **4 处锚点逻辑**（`hair`/`eye` 的 `targetYOffsetMeters` 0.04→0.005、0.025→0.002，以及 `resolveTargetY` 的 `hair`/`eye` 两个分支）并与 `camera-presets.test.ts` 的锚点断言耦合。`apps/rendering-lab/` 当前为未跟踪新增，未提交前 `git checkout -- apps/rendering-lab/src/camera-presets.ts` 无法还原；需把 `camera-presets.ts` 与 `camera-presets.test.ts` 一并从 G0 副本恢复，或先提交 G0/G1 后用 `git revert` / `git checkout <G0-commit> -- <两文件>` 还原。

**G1 待确认（转入 G2/G3）**
1. 腿部红线对应的 UV/贴图位置与成因。
2. ~~放松站姿下飘带/尾部是否仍悬空/穿模~~ → G2 已复验（见 §5 #3/#4）：飘带悬空/穿尾为 T-Pose 伪影；尾部-外套穿插在 `relaxed_left_45` 仍存在，转入 G3/G4。
3. 头发高光斑块中 DesktopCel 高光、MToon 参数、mask 贴图各自的贡献比例（G3 做 A/B 开关实验）；固定 `hairCrown` 采样框含背景/猫耳/皮肤像素，若要作 G3 门禁需先改为头发掩膜口径。
4. `neeko_face_sdf.png` 的生成脚本与最新精度（G1 采证时记录与临时备份同哈希，当前备份路径已不在磁盘；来源脚本未找到）。
5. 当前 Head 自定义法线是否为平滑代理法线（需在 Blender 可视化对比 shading）。
6. QA 的 `foregroundPct`/前景均值/`bboxForegroundPct` 为场景背景差分（含 Loft 地面/光晕），需 G2 用空场景背景板或剪影掩膜重算并重采基线。
7. `desktop_maps/` 7 张 AO/MatID 的生成来源与用途；`sample_anime.vrm`、`neeko.original-uncompressed.vrm` 仍位于 `public/models/` 静态目录的处理。
