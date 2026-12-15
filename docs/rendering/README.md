# Neeko 角色渲染架构文档总索引 (`docs/rendering/`)

> **阶段状态（2026-12-15）**：**G0–G6 主线评估链路已闭环**。G0–G3 完成渲染解耦、资产审计、Lab 工具与 MatCap/MatID 基础校准；**G4** 完成 `neeko_g4_v1.vrm`（`25.04 MiB` KTX2）+ 拆眼/拆刘海/防穿模碰撞 + `FaceShadowMask`/`EyeShader`/`NEEKO_G4_ANIME_PROFILE`（见 [`G4_IMPLEMENTATION_REPORT.md`](./G4_IMPLEMENTATION_REPORT.md)）；**G5** 将 G4 默认集成至 `apps/client` Cyber-Cream Loft 并保留 `?profile=baseline&model=legacy` 回滚（见 [`G5_PRODUCTION_INTEGRATION_REPORT.md`](./G5_PRODUCTION_INTEGRATION_REPORT.md)）；**G6** 完成 Unity `6000.6.11f1` URP 同模型（`neeko_g4_v1_png.vrm`）13 机位实测对照与四维选型报告，结论为**现阶段继续保留 Three.js 生产底座、不迁移 Unity**（见 [`G6_UNITY_URP_EVALUATION.md`](./G6_UNITY_URP_EVALUATION.md)）。
> **事实分级约定**：**源码确认**、**已核验（命令/文件哈希/截图指标实测）**、**资产检查结果**、**技术推断**、**待验证假设**、**尚未实施的建议**——禁止混同或虚构。遇到不确定内容进入各文档“待确认清单”。

---

## 1. 13 个核心主题与文档映射

| # | 主题标识 | 所属文档 | 对应章节 |
| :-: | :--- | :--- | :--- |
| 1 | `CHARACTER_RENDERING_ARCHITECTURE` | [`CHARACTER_RENDERING_ARCHITECTURE.md`](./CHARACTER_RENDERING_ARCHITECTURE.md) | §1 总体架构与五域职责 |
| 2 | `MODULE_BOUNDARIES` | [`CHARACTER_RENDERING_ARCHITECTURE.md`](./CHARACTER_RENDERING_ARCHITECTURE.md) | §2 模块边界、依赖约束与复用价值 |
| 3 | `RENDERING_CORE_API` | [`CHARACTER_RENDERING_ARCHITECTURE.md`](./CHARACTER_RENDERING_ARCHITECTURE.md) | §3 `@neeko/rendering-core` API 与 Profile v1.0 Schema |
| 4 | `RENDERING_LAB_MVP` | [`CHARACTER_RENDERING_ARCHITECTURE.md`](./CHARACTER_RENDERING_ARCHITECTURE.md) | §4 Lab MVP 现状与 G2 工具清单 |
| 5 | `EXTRACTION_ROADMAP` | [`CHARACTER_RENDERING_ARCHITECTURE.md`](./CHARACTER_RENDERING_ARCHITECTURE.md) | §5 无损抽离与回归路线 |
| 6 | `ASSET_PROVENANCE` | [`ASSET_PROVENANCE_AND_AUDIT.md`](./ASSET_PROVENANCE_AND_AUDIT.md) | §1 资产溯源（Tripo → Blender → CharaKit → VRM 链与缺失清单） |
| 7 | `VRM_ASSET_AUDIT` / `ASSET_EDITABILITY` | [`ASSET_PROVENANCE_AND_AUDIT.md`](./ASSET_PROVENANCE_AND_AUDIT.md) | §2–§5 深度审计、可编辑性评级 B、问题证据映射 |
| 8 | `ASSET_PIPELINE` | [`ASSET_PROVENANCE_AND_AUDIT.md`](./ASSET_PROVENANCE_AND_AUDIT.md) | §6 不可覆盖规范与 KTX2/清理/重构三路线 |
| 9 | `RENDERING_PIPELINE_AUDIT` | [`RENDERING_PIPELINE_AND_RESEARCH.md`](./RENDERING_PIPELINE_AND_RESEARCH.md) | §1 管线审计、16 例实测基线、图1 vs 图2 根因矩阵 |
| 10 | `RENDERING_TECHNICAL_RESEARCH` | [`RENDERING_PIPELINE_AND_RESEARCH.md`](./RENDERING_PIPELINE_AND_RESEARCH.md) | §2–§3 原理澄清、14 项技术矩阵、头发三路线、Shadow Control Texture 流程 |
| 11 | `RENDERING_QA_SPEC` | [`RENDERING_PIPELINE_AND_RESEARCH.md`](./RENDERING_PIPELINE_AND_RESEARCH.md) | §4 16 例固定 QA 用例、指标与回归门禁 |
| 12 | `TOOLING_REQUIREMENTS` | [`RENDERING_PIPELINE_AND_RESEARCH.md`](./RENDERING_PIPELINE_AND_RESEARCH.md) | §5 本机工具实查（已装/缺失/替代/运行条件） |
| 13 | `IMPLEMENTATION_ROADMAP` / `AGENT_TASK_BREAKDOWN` / `UNITY_MIGRATION_EVALUATION` | [`IMPLEMENTATION_AND_UNITY_EVAL.md`](./IMPLEMENTATION_AND_UNITY_EVAL.md) | §1 G0–G6 路线与回滚 · §2 Agent 职责 · §3 Unity 对照门禁 |

**专项报告**
- [`G0_COPY_LINE_VERIFICATION_REPORT.md`](./G0_COPY_LINE_VERIFICATION_REPORT.md) — G0 副本线复跑验收（门禁/运行/9 机位基线）。
- [`G1_DELIVERY_REPORT.md`](./G1_DELIVERY_REPORT.md) — G1 五层交付报告（背景/原理/方案/施工/验收）、与原始目标的差距清单与下一步。
- [`G2_DELIVERY_REPORT.md`](./G2_DELIVERY_REPORT.md) — G2 五层交付报告（Lab 基础工具、23 例 QA 基线、阈值门禁、放松姿态/头部转角实测结论与回滚）。
- [`G3_HAIR_HIGHLIGHT_AB.md`](./G3_HAIR_HIGHLIGHT_AB.md) — G3 实验 #1：头发油光白斑来源 A/B 定位（DesktopCel Hair 高光强度 1.00/0.50/0.25/0.00× 证据与量化）+ `hairSpecScale` 字段化与 `qa_g3`。
- [`G3_KTX2_AND_DEFACET.md`](./G3_KTX2_AND_DEFACET.md) — G3 实验 #2/#3：KTX2 衍生包（42.35→26.14 MB，保守显存 27.75 MiB，Lab 8 例 PSNR 44.2–49.7 dB）与 Base Color 去刻面原型（外套刻面明显削弱，`?model=` 衍生资产加载）。
- [`G3_COMPOSITE_CANDIDATE.md`](./G3_COMPOSITE_CANDIDATE.md) — G3 综合候选：KTX2 + 分区去刻面（cool-light 掩码，Desktop+Shade）+ hairSpecScale 0，26,139,464 B / 27 例 QA 自检 214/214 PASS。
- [`G3_MATERIAL_REVIEW_AND_MATCAP.md`](./G3_MATERIAL_REVIEW_AND_MATCAP.md) — G3 专项回顾：眼睛/虹膜分层审计（虹膜画在脸部贴图、无独立 Iris/Cornea，需 G4 拆分）、恢复 lookdev_v3 四张 MatCap 的材质分层反光与头发天使环（`neeko_g3_composite_matcap_v1.vrm` 26.18 MB，9 例 0 error，水晶发夹彩虹切面/外套缎面/头发柔和环带）。
- [`G3_MTOON_CALIBRATION.md`](./G3_MTOON_CALIBRATION.md) — G3 实验 #6：MToon 全局调参扫描（Rim 0 / 1.0 / 1.15 / 1.6、明暗柔和度 ±0.2）；默认 Rim 1.0 / 柔和 0 稳健，Rim 1.15 可选轻提亮，Rim 1.6 偏亮不推荐；Lab 新增实时「MToon 校准」面板与 `qa-capture --mtoon-rim/--mtoon-soft`。
- [`G3_COMPOSITE_CANDIDATE.md`](./G3_COMPOSITE_CANDIDATE.md) — G3 合成候选 `neeko_g3_composite_v1`：Upper/Lower Desktop+Shade 掩码去刻面（`cool-light`，feather 10）+ KTX2 瘦身 + `hairSpecScale: 0`；26,139,464 B（24.93 MiB，解码显存 186.75→27.75 MB），27 例 QA 0 error，自检门禁 214/214 PASS、对 `qa_g3` 211/214（3 项 pairs 有意变化），9 张前后对比图；生产默认未动，待拍板。
- [`G4_IMPLEMENTATION_REPORT.md`](./G4_IMPLEMENTATION_REPORT.md) — G4 专项重构：`neeko_g4_v1.vrm`（`25.04 MiB` KTX2）、飘带/尾巴穿模修复、眼部/刘海拆分（38 个形态键保留）、`neeko_g4_face_shadow_mask.png`、`eye-shader.ts`、`face-sdf-shader.ts` v2 与 `NEEKO_G4_ANIME_PROFILE`。
- [`G5_PRODUCTION_INTEGRATION_REPORT.md`](./G5_PRODUCTION_INTEGRATION_REPORT.md) — G5 生产集成：将 `neeko_g4_v1.vrm` 与 `g4_anime` 默认接入 `apps/client` Cyber-Cream Loft，保留 `?profile=baseline&model=legacy` 回滚与 Loft 端到端验收。
- [`G6_UNITY_URP_EVALUATION.md`](./G6_UNITY_URP_EVALUATION.md) — G6 Unity `6000.6.11f1` URP 同模型对照原型（`experiments/unity-urp-eval/`，`13` 机位截图 + `unity-metrics.json`）与四维选型评估（结论：暂不迁移 Unity）。

**并行专项：二次元头发、多材质饰品与清透光照深度研究（`docs/rendering/anime-material-lighting/`）**
- [`HAIR_RENDERING_RESEARCH.md`](./anime-material-lighting/HAIR_RENDERING_RESEARCH.md) — 头发拓扑/UV/贴图审计、6 方案实测对比（否决 PBR，推荐 `flow_single` / `flow_dual_color`）、色彩分层、GLSL 原型与 8 问评估。
- [`ACCESSORY_MATERIAL_RESEARCH.md`](./anime-material-lighting/ACCESSORY_MATERIAL_RESEARCH.md) — 金属/宝石/丝带真实资产盘点、零 DC 丝带克隆与绝对零串扰实证（ΔRGB=0.00）、宝石逆光钳位与未来珍珠/陶瓷/树脂框架。
- [`ANIME_LIGHTING_RESEARCH.md`](./anime-material-lighting/ANIME_LIGHTING_RESEARCH.md) — 三点分层主光（`layered_v1`）、逆光预设（`backlit`）、分角色明暗曲线（`soft_profile`）、画面发灰 6 根因排雷（证伪 Bloom 0.00%、定位 AgX 退饱和压缩，ACES @ 0.98 跨度 +0.1438 / 0% 过曝）。
- [`MATERIAL_EXPERIMENT_MATRIX.md`](./anime-material-lighting/MATERIAL_EXPERIMENT_MATRIX.md) — 真实 `neeko.vrm` A–F 全量 229 例实验矩阵、10 视角精确角色 ID 蒙版指标、61 DC 守恒与基线无损恢复 SHA-256 验收。
- [`VISUAL_COMPARISON_REPORT.md`](./anime-material-lighting/VISUAL_COMPARISON_REPORT.md) — 全机位/三背景/消融视觉与量化对比、5 张对比接触表索引（`evidence/anime_material_lab/matrix_v1/contact_sheets/`）及联调标定修正。
- [`IMPLEMENTATION_RECOMMENDATIONS.md`](./anime-material-lighting/IMPLEMENTATION_RECOMMENDATIONS.md) — 主线 `@neeko/rendering-core` P0/P1 分阶段集成路线、`RenderingProfile` v1.1 向后兼容 Schema、主线依赖与 QA 门禁/回滚方案。

---

## 2. 当前状态快照（2026-12-14 [已核验]）

- **脚本工具**：`scripts/audit-vrm.mjs`（VRM/GLB 只读审计，生成 `evidence/audit/*.json`）、`scripts/rendering-lab/qa-capture.mjs`（零依赖 Chrome CDP 自动 16 例 QA 采集）、`scripts/rendering-lab/qa-analyze.py`（区域 RGB/过曝/亮斑/像素差指标）。
- **Lab 修正**：`camera-presets.ts` 修复 `hair_closeup` 目标点高于头顶、`eye_closeup` 目标点高于眼中心约 5 cm 的构图问题；单测新增锚点断言。
- **G1 核心结论**：生产 `neeko.vrm` = 42,350,076 B / 12 张 PNG（11 张与 `devil_catgirl_polish/desktop_textures` 哈希匹配，`Neeko_Face_OutlineMask` 匹配 `lookdev_maps/head_outline_mask_128.png`，12 张全部哈希核验）/ 18 MToon 全 OPAQUE 2S（12 个定义描边、17 个 outline 克隆 = 35 槽位；0 MatCap）/ 7 mesh 23 primitive / 83,959 tris / 66,121 verts / 37 个 morph 名称（1 个未用 `Basis.001` + 36 个 `EA_*`，47 表情）/ 19 springs-67 joints / 原始 RGBA8+mip 估算显存 186.75 MiB；无 TANGENT；元数据作者 `__CHARAKIT_REVIEW__`、`avatarPermission: onlyAuthor`、`allowRedistribution: false`、`creditNotation: required`、`modification: prohibited`。外套刻面已证实烘焙在 `upper_desktop_2048.png` 基色中；Tripo 材质名与 CharaKit 骨架/节点指纹均已找到，Tripo 原始文件与 Charakuru 项目记录本机未找到。
- **QA 基线**：`docs/rendering/evidence/qa_g1/`（16 PNG + `manifest.json` + `metrics.json/md`）；`DC 61`、`Tris 167,293`、0 console error、全帧 0 过曝像素、固定 `hairCrown` 采样框中性亮斑 8.79%（face_closeup 框）/ 6.41%（hair_closeup 框，**固定框含背景/猫耳/皮肤像素，非纯头发掩膜**）；`foregroundPct`/前景均值为场景背景差分（含地面，非角色掩膜）。
- **G2 工具与结论（2026-12-14 [已核验]）**：Material Inspector 把 35 个运行时槽位合并为 18 个材质行（含 s/t/g 参数、描边 mm、贴图槽）；Texture Inspector 列 14 张（12 内嵌 + 2 旁挂，缩略图/尺寸/色彩空间/来源）；姿态切换 T-Pose ↔ 放松站姿（与 `apps/client` 共享 `@neeko/vrm-adapter/pose-presets` 旋转表）+ 头部左右 ±45°/俯仰 ±20°；本地灯光预设与 Profile 槽位（localStorage，最多 8 项，解析按 v1.0 校验）；A/B 开关对比（Before(A) ↔ After(B)，视口角标 + 参数级 diff）；`scripts/rendering-lab/qa-gate.mjs` 阈值门禁（自检 PASS 23 例 0 失败；对比 G1 基线 PASS 16 例 0 失败 1 警告）。**放开松站姿后飘带自然垂落、不再僵硬穿过尾巴；但 `relaxed_left_45` 仍可见橙色尾部从外套下摆侧面穿出**。
- **G3 首轮结论（2026-12-14 [已核验]）**：`hairSpecScale` 1.00× → 0.00× 时面部特写头发区均值 RGB 36.96/46.45/73.60 → 27.63/34.81/60.55，头发特写 27.79/34.56/57.22 → 24.48/30.30/52.21，灰白硬边斑块消失、0 截顶；`qa_g3` 27 例 0 运行时错误，DC/Tris 不变（61 / 167,293）。默认基线仍为 1.00×（未改生产），候选 Profile 与证据见 [`profiles/neeko-g3-hair-spec-off.profile.json`](./profiles/neeko-g3-hair-spec-off.profile.json) 与 [`evidence/qa_g3/`](./evidence/qa_g3)。
- **G3 实验 #2/#3 结论（2026-12-14 [已核验]）**：KTX2 衍生包 `assets/derived/neeko_g3_ktx2_v1/neeko_g3_ktx2_v1.vrm` 26,135,432 B（−38.3%），保守显存 186.75→27.75 MiB（≤30 预算），Lab 8 例加载 0 error、PSNR 44.2–49.7 dB、DC/Tris 不变；Base Color 去刻面原型（双边滤波 L 通道 + `swap-vrm-textures.mjs` 生成 `neeko_g3_defacet_v1.vrm`）使外套区域 37–44% 像素变化、硬三角刻面明显削弱，属原型待精修；Lab 新增 `?model=/models/<file>.vrm` 加载衍生资产。
- **G3 合成候选（2026-12-14 [已核验]）**：`assets/derived/neeko_g3_composite_v1/neeko_g3_composite_v1.vrm` 26,139,464 B（24.93 MiB；瘦身前 `neeko_g3_composite_v1_png.vrm` 43,732,780 B），sha256 `32c86647044e6dc0…`；11 KTX2 + 1 PNG（4×2048² Desktop、4×1024² Shade、3×512² Normal、128² OutlineMask），83,959 tris / 66,121 verts / 18 MToon 不变；slim 解码显存 186.75→27.75 MB（−85.1%）。`?model=/models/neeko_g3_composite_v1.vrm` + `--hair-spec 0` 全量 27 例 QA：0 console error / 0 exception，DC 61（mobile 43）/ Tris 167,293（167,275）与 `qa_g3` 一致；自检门禁 PASS 214/214，对 `qa_g3` FAIL 211/214（3 项 pairs 相对阈值因 hairSpec 1→0 有意变化，非回归）。详见 [`G3_COMPOSITE_CANDIDATE.md`](./G3_COMPOSITE_CANDIDATE.md)。
- **G3 实验 #5 MatCap 分层反光与眼睛审计（2026-12-14 [已核验]）**：`attach-matcap-materials.mjs` 在综合候选上恢复 lookdev_v3 的四张 128² MatCap（9 个材质：夹克缎面 / 深色丝绸 / 金属水晶 / 头发天使环 / 猫耳）→ `neeko_g3_composite_matcap_v1.vrm` 26,179,980 B（24.97 MiB），全量 27 例 QA 0 error、DC61/Tris 不变、0 截顶，自检门禁 214/214 PASS（对无 MatCap 综合候选 212/214，仅眼特写 foregroundPct +3.81 因水晶发夹提亮）；水晶发夹出现粉蓝切面反光，头发在 hairSpec0 上获得柔和环带（面部特写头发区 RGB 27.63/34.82/60.55 → 33.88/41.78/68.72），皮肤保持哑光。眼睛审计：虹膜/眼白画在 `head_desktop_2048` 脸部图集（`Neeko_Face_00_SKIN`，86v/142t×2），`Mat_Sclera/Mat_Pupil` 纯色无贴图，**无独立 Iris/Cornea 层 → 虹膜分层需 G4 拆眼 + 新贴图/Shader**。详见 [`G3_MATERIAL_REVIEW_AND_MATCAP.md`](./G3_MATERIAL_REVIEW_AND_MATCAP.md)。
- **证据目录**：`evidence/rendering-lab_neeko_vrm_*.png`（G0 9 机位 1162×1260）、`evidence/qa_g1/`（G1 16 例 1080×852 历史基线）、`evidence/qa_g2/`（G2 23 例：16 基线 + 7 个放松姿态/头部转角）、`evidence/qa_g3/`（G3 27 例：23 + 4 个 hairSpecScale=0 对照）、`evidence/qa_g3_ktx2/`（KTX2 衍生版 8 例）、`evidence/qa_g3_defacet/`（去刻面衍生版 6 例）、`evidence/qa_g3_composite/`（G3 合成候选 27 例 + `manifest.json` + `metrics.*` + `composite_vs_g3_deltas.json` + `comparisons/` 9 张左右对比图）、`evidence/qa_g3_matcap/`（MatCap 分层反光候选全量 27 例 + comparisons）、`evidence/g3_mtoon/`（MToon 调参 6 变体 × 4 机位 + summary + 四联对比条）、`evidence/g3_hair/`（首轮 A/B 档位图）、`evidence/g3_defacet/`（去刻面前后对比图与 `masks/` 掩码预览）、`profiles/`（候选 Profile JSON）、`evidence/audit/`（VRM 与 blend 审计 JSON + KTX2 衍生版与合成候选审计）、`evidence/qa_g3*/metrics.json/md`。

---

## 3. 后续入口（G0–G6 完结后的可选深化）

- **G0–G6 已完结**：`apps/client` 默认渲染已升级至 G4/G5 管线，Unity 6 URP 对照评估（G6）已出具“暂不迁移、留作离线 Lookdev 参照”结论。
- **后续可选精修（非阻塞）**：清理 `neeko_g4_v1` 皮肤贴图外侧大腿处遗留红色 UV 接缝条纹；或在 `apps/client` 桌面高端档位探索 TAA/SMAA 细发丝抗锯齿深化。
- **G6 原型目录**：`experiments/unity-urp-eval/`（需本机 Unity `6000.6.11f1` 打开，不参与主仓 `pnpm build`）。
