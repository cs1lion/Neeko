# G3 实验 #6：MToon 参数校准（Rim 强度 / 明暗柔和度 A/B 扫描）

> 日期：2026-12-15 · 状态：**G3 进行中（MToon 全局调参扫描完成；默认保持基线，rim 1.15 为可选轻量提亮；尚未做按材质分档的 MToon 校准）**
> 事实分级：`[已核验]` 本机实测/指标 · `[源码]` · `[实测]` 渲染对比 · `[推断]` · `[待确认]`
> 证据：[`evidence/g3_mtoon/`](./evidence/g3_mtoon)（`summary.json` + 24 张无损 PNG + `compare_*__rim_sweep.png` 三联/四联对比条）
> 基线模型：候选 B `neeko_g3_composite_matcap_v1.vrm` + `hairSpecScale: 0`（KTX2 + 分区去刻面 + MatCap 分层反光）

---

## 一、背景

- 原始目标把 **MToon 参数校准列为 P0**，并要求“先识别材质类型再决定控制方式（MToon ≠ PBR）”“皮肤柔和不发油、不同材质区别鲜明”。G3 已完成：KTX2、分区去刻面、`hairSpecScale` 字段化、MatCap 分层反光（候选 B，27 例自检 PASS）。
- Profile v1.0 早有 `materialRules.mtoonTuning`（`rimLightIntensity` 默认 1.0、`shadeSoftnessOffset` 默认 0），`applyLookTuningToMToonSnapshots` 已实现，但 Lab 没有暴露实时控件、也没做过系统 A/B —— 无法回答“现有默认值是不是最优、加强/减弱边缘光与明暗柔和度会怎样”。
- 眼睛/虹膜分层审计已完成（见 [`G3_MATERIAL_REVIEW_AND_MATCAP.md`](./G3_MATERIAL_REVIEW_AND_MATCAP.md) §2）：虹膜画在 `head_desktop_2048` 脸部图集、无独立 Iris/Cornea 层，需 G4 拆眼；本轮不硬凑。

## 二、原理（[源码]）

`packages/rendering-core/src/materials/material-classifier.ts` → `applyLookTuningToMToonSnapshots(snapshots, tuning, rimTint=[1,1,1])`：

- **`rimLightIntensity`（0–2）**：对每个 MToon 快照，把 `parametricRimColorFactor` 按 `base × mult × (0.75 + tint×0.25)` 缩放，并把 `parametricRimLiftFactor` 抬升 `(mult−1)×0.08`；原本无 rim 的材质在 mult>1 时以 boost=(mult−1)×0.45 注入暖色 rim。它作用于 MToon 的视角空间边缘光（`directSpecular` 通道），不是 PBR 的 roughness/metalness。
- **`shadeSoftnessOffset`（实际滑杆 ±0.3，schema clamp ±0.5）**：`shadingToony = clamp(baseToony − delta×0.85)`，`shadingShift = clamp(baseShift + delta×0.25)`。负值更硬、更正 (toony 升高、shift 下移)，正值更软。
- 每次调用都从**基础快照**重算，因此可以实时反复滑动而无累计漂移；`applyRenderingProfileToRoot` 严格跳过 `MeshStandardMaterial`，不会向 MToon 写粗糙度/金属度。

## 三、方案与施工

- **Lab**：`LabViewport.tsx` 新增 `useEffect` 监听 `profile.materialRules.mtoonTuning`，调用 `applyLookTuningToMToonSnapshots(asset.mtoonSnapshots, …, [1,1,1])` 实现实时预览；`App.tsx` 在“材质/Shader/后处理”区新增「MToon 校准 · mtoonTuning」面板：`Rim 强度` 0–2× 滑杆与 `明暗柔和度` −0.3..+0.3 滑杆 + 重置（1.0 / 0），直接读写 Profile（随导出/导入、Profile 槽位、A/B diff 生效）。
- **QA 工具**：`scripts/rendering-lab/qa-capture.mjs` 新增 `--mtoon-rim <0..2>`、`--mtoon-soft <-0.3..0.3>` 全局默认参数；复位时把两者设为默认（1 / 0）；manifest 记录 `mtoonRimDefault`、`mtoonShadeSoftnessDefault`，每个用例 state 记录实际 `mtoonRim / mtoonShadeSoftness`（与 `hairSpecScale` 同口径）。既有 27 例基线默认值不变。
- **扫描**：固定候选 B、`--hair-spec 0`、4 个代表机位（`front_full, left_45, face_closeup, back`），headless 采集 6 个变体：基线 (1.00, 0)、Rim 0、Rim 1.15、Rim 1.60、柔和度 −0.20、柔和度 +0.20；全部 exit 0、0 console error、DC 61 / Tris 167,293 不变、全帧 `clip250% = 0`。

## 四、验收结果（[实测/已核验]，`evidence/g3_mtoon/summary.json`）

| 变体 | face_closeup 均值 RGB | face 亮度变化（meanLuma，基线 49.1） | face vs 基线：meanAbs / 变化像素 / PSNR | 说明 |
| :--- | :--- | ---: | :--- | :--- |
| **基线 Rim 1.00 / 柔和 0** | 44.7 / 48.7 / 67.0 | 49.1 | —（重复采集 0.000，确定性 0 像素差） | 参考 |
| Rim 0.00 | 39.2 / 42.2 / 58.4 | 42.7（−6.4） | 6.94 / 21.61% / 20.8 dB | 明显发灰发闷：猫耳内毛、发丝高光、外套层次弱化 → **不可取** |
| **Rim 1.15** | 45.4 / 49.5 / 68.0 | 49.9（+0.8） | 0.922 / 15.01% / 39.8 dB | 轻微提亮、层次稍清楚，无过曝；可选轻量调整 |
| Rim 1.60 | 47.8 / 52.1 / 71.1 | 52.6（+3.5） | 3.638 / 24.52% / 29.1 dB | 立体但整体偏亮/偏“发光”，容易走向参考图批评的湿润发亮感 → 不作默认 |
| 柔和度 −0.20 | 44.5 / 48.5 / 66.9 | 49.0（−0.1） | 0.238 / 3.21% / 43.4 dB | 明暗交界略收硬，影响局部 2–4% 像素；整体亮度基本不变 |
| 柔和度 +0.20 | 44.7 / 48.7 / 67.0 | 49.2（+0.1） | 0.179 / 3.47% / 48.1 dB | 略放软，影响局部 2–4% 像素；视觉差异细微 |

补充：`front_full` / `left_45` / `back` 与 face 同趋势——Rim 0 平均 RGB 降约 1.2–1.8，Rim 1.6 升约 0.8–1.8，Rim 1.15 升约 0.2–0.3；柔和度 ±0.2 对全身亮度影响 <0.1。

**结论**
1. **当前 Profile 默认值（Rim 1.0 / 柔和 0）是稳健基线**：去掉 Rim 明显掉质感，加到 1.6 虽无截顶但偏亮、有油亮风险；全局 `shadeSoftnessOffset` 在 ±0.2 内只是局部交界微调，没有足够收益改变默认。
2. **可选候选**：若想要比基线略“立体/通透”一点，可把 `mtoonTuning.rimLightIntensity` 设为 **1.15**（face 均值 RGB +0.7/+0.8/+1.0，PSNR 39.8 dB，0 截顶），风险低；1.60 不建议作为默认。
3. **“不同材质不同明暗/反光”不能只靠全局 rim/softness**：全局调参会把皮肤、布料、发丝一起拉亮。下一步若要按材质分档（例如皮肤保持柔和、布料更硬、金属/水晶更脆），应扩 `mtoonTuning` 的按材质类覆盖（Skin / Cloth / Metal / Crystal / Hair）或在 `DesktopCel` 各 Profile 内做对应校准，并继续走 27 例 QA + `qa-gate`。本轮不擅自扩 Schema。

## 五、回滚与门禁

- 仅改 `apps/rendering-lab/src/LabViewport.tsx`、`App.tsx`（新增实时调参面板/effect）与 `scripts/rendering-lab/qa-capture.mjs`（新增两个 CLI 参数与状态记录）；默认值 1.0 / 0 与旧行为一致，原有 `qa_g3*` 证据与 Profile 不受影响。
- 证据快照见 [`evidence/g3_mtoon/`](./evidence/g3_mtoon)：每变体 4 张无损 PNG + `summary.json` + `compare_face_closeup__rim_sweep.png` / `compare_left_45__rim_sweep.png` / `compare_front_full__rim_sweep.png`（0 / 1.00 / 1.15 / 1.60 四联）。
- 全仓门禁：见交付说明（`pnpm typecheck`、`pnpm test`、`@neeko/rendering-lab build`）。

## 六、待确认与下一步

1. 负责人选择：MToon 采用①默认 Rim 1.0（推荐）或②Rim 1.15 轻提亮；柔和度保持 0。
2. **G4 虹膜分层**（原始目标重点）：按 `G3_MATERIAL_REVIEW_AND_MATCAP.md` §2 方案在 Blender 拆 `Eye_Iris` + `Cornea` 透明壳 + 独立虹膜贴图 + Eye Shader 视差/角膜高光（保留 37 morph/眼骨权重）；仍待开发。
3. 若后续需要更鲜明的“布料哑光 / 皮肤柔和 / 金属水晶脆亮”，再做**按材质类 MToon/DesktopCel 校准**（当前 `hairSpecScale` 仅限头发，其余仍用 DesktopCel 固定默认）。
4. 其他未做：AA/CAS/清晰度核查、尾部-外套穿插、MatCap factor 重标定、真实移动真机 FPS/热控复测。
