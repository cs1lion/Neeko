# Neeko Rendering Lab — 二次元材质与光照实验矩阵（MATERIAL_EXPERIMENT_MATRIX）

> **会话编号**：`GB-CD2A-9F6E-B0DA`  
> **实验运行批次**：`matrix_v1`（2026-12-14T16-35-30-632Z）  
> **隔离实验台**：`apps/rendering-lab/experiments/anime-material-lab/`  
> **原始证据目录**：`docs/rendering/evidence/anime_material_lab/matrix_v1/`（229 张 PNG + `manifest.json` + 10 视角精确角色 ID 蒙版 + `metrics_full.json` + `metrics_summary.md` + 5 张对比接触表）

---

## 1. 固定控制变量与可复现基线 `[已核验]`

为保证 A–F 全部 229 次渲染严格可比，实验台锁定以下控制变量（严禁使用球体或 Suzanne 替代）：
- **固定模型版本**：生产真实 `apps/client/public/models/neeko.vrm`（42,350,076 B，SHA-256 `2af07c6ec1a8f1a0fe1d5d3969bd6dbc9f6852adb095077f55f50d835fe33abe`，83,959 tris / 66,121 verts / 18 MToon）。
- **固定姿势与表情**：统一标准中立站姿与默认表情，关闭随机眨眼与微动。
- **固定分辨率与色彩管理基线**：固定视口与 DPR，基线默认 `AgX @ Exposure 0.98`，MSAA 4× `HalfFloatType` RT，仅在 Color & Clarity 专项中单变量变更 Tone Mapping / Exposure / Bloom / CAS / SMAA / Anisotropy。
- **固定 10 个评测机位**：
  - 常规视角：`front_bust`（正面半身）、`three_quarter`（斜侧面 3/4 主视角）、`side_left`（正侧面）、`back_bust`（背面半身）、`full_front`（正面全身）、`full_34`（3/4 全身）、`full_back`（背面全身）。
  - 局部特写：`hair_macro`（头发发束特写）、`accessory_head`（水晶发夹与刘海接触特写）、`accessory_torso`（胸/腰金属扣与外套特写）。
- **固定背景组**：`dark`（默认深色评测背景）、`light`（浅亮背景，防白外套消失）、`loft`（室内暖调参考背景）。
- **精确角色 ID 蒙版（Exact Role-ID Matte）**：10/10 机位均采集了像素级材质角色 ID 渲染图（`masks/` 5 张 + `extra_masks/masks/` 5 张），分析脚本 `scripts/analyze-matrix.py` 对每个角色区域做 **1 像素形态学腐蚀（1-px erosion）** 剔除边缘抗锯齿混合像素，独立统计 `face`、`hair`、`metal`、`crystal`、`ribbon`、`jacket`、`cloth`、`skin` 的亮度均值 `Y`、动态跨度 `Span`（P95 − P05）、高光峰度 `Peak`、近白比例 `NB%`、饱和度 `Sat`、平均色相 `Hue°`、暗部死黑 `Crush%`、过曝 `Clipped%` 以及相对 `baseline` 的 `ΔRGB` 与变化像素占比。

---

## 2. 完整性与状态回滚门禁验证 `[实测]` `[已核验]`

| 验收门禁项 | 实测结果 | 判定 |
| :--- | :--- | :---: |
| 总采集帧数 | **229 / 229** PNG 完整落盘 + `manifest.json`（2.5 MB） | **PASS** |
| 运行时错误 | `consoleErrors = 0`、`pageErrors = 0`、`injectionFailures = 0` | **PASS** |
| 基线无损恢复检验 | `diagnostics__restore_baseline.png` 与 `baseline__three_quarter.png` **SHA-256 完全一致（`True`）** | **PASS** |
| Draw Call 与面数守恒 | 基线与全部 MToon 实验模式均严格维持 **`61 DC / 167,293 tris`**（仅 `pbr_reference` 替换材质、背景切换或视锥裁剪出现 `48/58/60 DC`） | **PASS** |
| 全局过曝上限 | 全矩阵最大过曝率 `0.3458%`（仅来自 `hair__pbr_reference`）；**所有 MToon/Lab 实验模式全帧 `Clipped = 0.000%`** | **PASS** |

---

## 3. A–F 完整实验矩阵与判定总表 `[实测]`

### Suite A：基线与多背景锚点（Baseline）
| 实验 ID | 变更变量 | 覆盖机位/背景 | 关键基线读数（`three_quarter`） | 角色定位 |
| :--- | :--- | :--- | :--- | :--- |
| `baseline` | 现生产默认参数（AgX 0.98 + 旧头发 spec + 默认灯光） | 全部 10 机位（`dark`） | Hair Y `0.1504` (NB `5.0%`, Sat `0.743`)；Metal Y `0.3190` (P95 `0.5657`)；Crystal Y `0.3729` (Peak `0.1627`)；Jacket Y `0.4777` (Span `0.3254`, NB `76.0%`)；Face Y `0.5248` (Span `0.1962`, Sat `0.222`) | 唯一量化对照原点 |
| `baseline__bg_light` / `bg_loft` | 仅切换浅色 / 室内背景 | `three_quarter`, `front_bust`, `full_34` | 角色像素 ΔRGB 仅 `0.11`（0.6% 边缘 AA），证明背景不污染角色基色 | 背景可读性基线 |

### Suite B：仅改变头发材质（Hair Only）
| 实验 ID | 变更变量 | 关键实测（`hair_macro` → `three_quarter`） | 判定与去留 |
| :--- | :--- | :--- | :---: |
| `hair__off` | 关闭旧 `neeko_hair_spec_mask` 高光 | `hair_macro` Y `0.1460→0.1220`, Sat `0.739→0.782`, ΔRGB `6.26`；`three_quarter` Y `0.1330` | **PASS（P0 洁净基线）** |
| `hair__pbr_reference` | 替换为 `MeshStandardMaterial` | `front_bust` Y **`0.6184`**, NB **`95.9%`**, Clip **`3.02%`**, Sat `0.142`；`hair_macro` Clip `0.95%` | **REJECT（油腻泛灰过曝）** |
| `hair__art_mask` | 使用新 `hair_strand_mask` 艺术化遮罩 | `hair_macro` Y `0.2098`, NB `6.2%`, Sat `0.554`, ΔRGB `17.59`；0% Clip | **CONDITIONAL（无 Flow Map 降级档）** |
| `hair__flow_single` | 单层 Kajiya-Kay + `hair_flow_map` | `hair_macro` Y `0.1790`, NB `5.5%`, Sat `0.669`, ΔRGB `14.57`；`three_quarter` Y `0.1634`, Sat `0.717`；0% Clip | **PASS（P1 轻量默认档）** |
| `hair__flow_dual` | 双层 Kajiya-Kay（冷主 + 暖粉次） | `hair_macro` Y `0.2124`, NB `6.9%`, Sat `0.548`；`three_quarter` Y `0.1849`, Hue `227.8°→231.5°`；0% Clip | **PASS（中间阶跃对照）** |
| `hair__flow_dual_color` | 双层 Kajiya-Kay + 色相分层 + 门控背光 Rim | `hair_macro` Y `0.2343`, Span `0.4791`, NB `10.4%`；`three_quarter` Y `0.1999`, Span `0.4842`；`backlit` Span `0.5103`, Sat `0.763`；0% Clip | **PASS（P1 主推档，联调需 0.75× 回调）** |

### Suite C：仅改变饰品材质（Accessories Only）
| 实验 ID | 变更变量 | 目标区域实测 | 非目标区零串扰验证 | 判定 |
| :--- | :--- | :--- | :--- | :---: |
| `acc__crystal_only` | 仅启用艺术化二次元宝石 | `accessory_head`: Crystal Y `0.3889→0.4974`, Peak `0.1682→0.1874`, ΔRGB `29.69` (99.7%) | Hair ΔRGB **`0.00`**；Face ΔRGB **`0.00`** | **PASS** |
| `acc__metal_only` | 仅启用风格化金属 | `accessory_torso`: Metal Y `0.4059→0.5685`, P95 `0.5811→0.7278`, ΔRGB `40.89` (99.5%) | Jacket ΔRGB **`0.00`**；Cloth ΔRGB **`0.00`** | **PASS** |
| `acc__ribbon_only` | `cloneRibbonMaterials` + 织物 Sheen | `full_back`: Ribbon Y `0.1563→0.2700`, Span `0.5292→0.5734`, Peak `0.4898→0.3894`, ΔRGB `28.88` (99.9%) | Cloth ΔRGB **`0.00`**；Jacket ΔRGB **`0.00`** | **PASS** |
| `acc__crystal_resin` | 头饰切为饱满树脂对照 | `accessory_head`: Crystal Y `0.5176`, Peak `0.2120`, Sat `0.164` | Hair/Face ΔRGB `0.00` | **PASS（材质库对照）** |
| `acc__stylized_v1` / `_backlit` | 三饰品同步启用（标准/逆光） | 标准光 0% Clip，材质签章分明；逆光 Crystal Y `0.3494→0.6089`（Peak 降至 `0.1029`） | 无串扰 | **PASS（逆光透射需 0.65–0.70× 钳位）** |

### Suite D：仅改变主光与补光（Lighting Only）
| 实验 ID | 变更变量 | `three_quarter` 指标 | `front_bust` 指标 | 判定 |
| :--- | :--- | :--- | :--- | :---: |
| `light__layered_v1` | 分层主光(+15%) + 冷补 + 方向 Rim | RimΔ `+0.1654→+0.1833`, SilContrast `0.2833→0.3245`, Face Y `0.5475`, Jacket NB `82.0%` | SilContrast `0.2587→0.2962` | **PASS（Key 增幅收敛至 +8–10%）** |
| `light__key_fill` | 强主补对比，弱 Rim | Face Y `0.5493`, Jacket NB `82.0%`, SilContrast `0.3053` | 边缘分离弱于 `layered_v1` | **SUPERSEDED** |
| `light__soft_highkey` | 高调柔和补光 | Jacket Y `0.4933`, Span `0.3254→0.3147`, NB `80.5%` | 偏平 | **REJECT（非默认）** |
| `light__backlit` | 逆光主轮廓 + 0.45 冷补护脸 | RimΔ **`+0.2178`**, Jacket Span **`0.3546`**, NB **`64.3%`**, Face Y `0.5169` | RimΔ `-0.0190→+0.0266`, Face Y `0.5280` | **PASS（氛围预设）** |

### Suite E：仅改变明暗分区策略（Shading Only）
| 实验 ID | 变更变量 | 全角色 ΔRGB（`three_quarter`） | Jacket / Metal / Crystal / Face 表现 | 判定 |
| :--- | :--- | :---: | :--- | :---: |
| `shade__soft_param` | 零 Shader 全局调软 | `1.66` (23.8%) | Jacket NB +2.3 pt、Span -0.0087；Crystal Peak 降至 `0.1493` | **REJECT（削弱硬质饰品）** |
| `shade__soft_uniform` | 全局统一柔化 Shader | `0.45` (9.9%) | Jacket Span -0.0030 | **SUPERSEDED** |
| `shade__soft_profile` | 分角色明暗曲线 | `0.37` (7.8%) | Metal Peak 完好 (`0.2927` vs `0.2926`)，Face Span 恒定 `0.1962` | **PASS（P1 稳健分轨）** |
| `shade__ramp3` | 三段式 Ramp | `1.76` (23.2%) | Jacket Y `0.4726`, NB `75.8%`, Metal Peak `0.3020` | **CONDITIONAL（布料/头发可选）** |

### Color & Clarity 专项（色彩与清晰度消融）
| 实验 ID | 变更变量 | 核心实测（`three_quarter`） | 判定 |
| :--- | :--- | :--- | :---: |
| `color__bloom_off` | 关闭 UnrealBloom | **ΔRGB = `0.00`（0.0% 像素变化）** | **证伪 Bloom 泛白嫌疑** |
| `color__cas_off` | 关闭 CAS 0.22 | ΔRGB `0.41` (3.1% px)，仅微边缘对比 | **仅留作末级轻锐化** |
| `color__smaa_off` | 关闭 SMAA | ΔRGB `0.81` (5.6% px)，轮廓/发丝锯齿增加 | **必须保持开启** |
| `color__anisotropy_1` | 纹理各向异性 8×→1× | ΔRGB `0.37` (4.7% px)，Jacket Span `0.3254→0.3187` | **保持 8×（移动 4×）** |
| `color__agx_exp108` | AgX 曝光 0.98→1.08 | Face Sat 降 `0.222→0.215`，Jacket NB 恶化至 `80.4%` | **REJECT** |
| `color__neutral` | Khronos Neutral @ 0.98 | Jacket Span `+0.0953` (`0.4207`), NB `-31.6 pt` (`44.4%`), Hair NB `0%`, Face Y `0.4531` | **PASS（需 1.05–1.10 复测）** |
| `color__aces` | ACES Filmic @ 0.98 | Jacket Span **`+0.1438` (`0.4692`)**, NB **`-14.4 pt` (`61.6%`)**, Hair NB `0%`, Face Y `0.5432` (Hue Δ+0.2°), 0% Clip | **STRONG PASS（0.98 冠军）** |

### Suite F：综合方案、消融与多背景（Combined + Ablations + Backgrounds）
| 实验 ID | 组合构成 | 关键实测（`three_quarter` / `front_bust`） | 判定 |
| :--- | :--- | :--- | :---: |
| `combined__v1` | `flow_dual_color` + `stylized_v1` + `layered_v1` + `soft_profile` | `three_quarter`: SilContrast **`0.3486`**, RimΔ **`+0.1810`**, Hair Y `0.2326` (NB `15.3%`), 0% Clip, 61 DC；`front_bust`: Hair NB `19.3%`（偏热，需回调） | **PASS（需回调头发强度 0.75× + Key 增幅收敛）** |
| `combined__v1_no_hair` / `_no_acc` / `_no_light` / `_no_shade` | 单模块剔除消融 | 逐项验证各模块独立贡献：`no_hair` Hair NB `15.3%→7.3%`；`no_light` Jacket NB `82.0%→76.1%`；`no_acc` 饰品回退基线 | **PASS（因果闭环）** |
| `combined__v1_lightbg` / `_loftbg` | 综合方案 + 浅色/室内背景 | `lightbg` SilContrast `0.3245`（3/4）/ `0.3482`（正面）；`loftbg` `0.3369` — 远高于 `0.12` 阈值 | **PASS（三背景可读）** |
| `combined__v2` | 综合变体（含 `flow_single` / `ramp3` / 逆光等组合对照） | 全程 0% Clip、61 DC 守恒，验证不同风格档可无缝切换 | **PASS（可选风格档）** |

### Suite G（补充标定批次 `calibration_v2`：40 例，0 错误，61 DC / 167,293 tris 守恒） `[实测]`
证据目录：`docs/rendering/evidence/anime_material_lab/calibration_v2/`（`metrics_calibration.json/md` + 接触表 `06_calibrated_v2_and_neutral_sweep.png`）

| 实验 ID | 变更变量 | 关键实测（`three_quarter` / `front_bust` / 特写） | 判定 |
| :--- | :--- | :--- | :---: |
| `calibration__neutral_exp105 / 107 / 110` | Khronos Neutral 曝光扫描（`1.05 / 1.07 / 1.10`） | `three_quarter`: Face Y `0.4710 → 0.4759 → 0.4832`（仍低于 AgX `0.5248` / ACES `0.5432`），Jacket Span `0.4334 → 0.4399`，NB `47.1% → 50.0%`，0% Clip | **SUPERSEDED（整体偏暗）** |
| `calibration__v1_cal_agx` | 标定组合（`hair 0.75×` + `key 1.25` + `crystal backlit 1.0`）@ AgX 0.98 | `front_bust` Hair NB 从 `19.3%` 降至 **`12.72%`**，`three_quarter` Hair NB **`10.72%`**，0% Clip；但 AgX 下白外套 NB 仍为 `80.05%`（Span `0.3202`） | **PASS（AgX 兼容安全档）** |
| `calibration__v1_cal_neutral107` | 标定组合 @ Neutral 1.07 | `three_quarter`: Hair NB `0.10%`, Jacket Span `0.4381` (NB `53.62%`), Face Y `0.4966`；但特写下 Metal 出现 `0.14%`、Crystal 出现 `0.072%` 轻微过曝 | **CONDITIONAL** |
| `calibration__v1_cal_aces`（含 `lightbg`/`loftbg`） | **标定组合 @ ACES 0.98** | `front_bust`: Hair NB **`4.40%`** (Span `0.4919`), Face Y `0.5497` (Sat `0.3202`)；`three_quarter`: Hair NB **`3.73%`**, Jacket Span **`0.4667`**, NB **`66.63%`**, RimΔ **`+0.1898`**（light/loft 背景 `+0.1970/+0.1966`）；Metal P95 `0.8472`、Crystal Peak `0.2610`、Ribbon Span `0.6797`；**全视角 `0.000%` 过曝** | **FINAL CHAMPION（主推候选）** |
| `calibration__v1_cal_backlit_agx / _aces` | 逆光宝石透射钳位（`1.5 → 1.0`） | `accessory_head`: AgX 下 Crystal Y 从 `0.6089` 回落至 `0.5790`；ACES 下 Crystal Peak 由 `0.1029` 恢复至 **`0.1500`**（Span `0.2680`，P95 `0.7173`，0% Clip） | **PASS（逆光钳位生效）** |
