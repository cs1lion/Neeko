# G3 实验 #1：头发油光白斑来源 A/B 定位（DesktopCel Hair 高光强度）

> 日期：2026-12-14 · 状态：**G3 进行中（实验 #1 完成；`hairSpecScale` 已字段化并产出候选 Profile 与 `qa_g3` 基线；生产默认仍为 1.00×）** · 事实分级：`[源码]` `[已核验]` `[实测]` `[推断]` `[待确认]`
> 证据目录：[`evidence/g3_hair/`](./evidence/g3_hair)（12 个文件：A/B PNG + `metrics.json`） · 候选 Profile：[`profiles/neeko-g3-hair-spec-off.profile.json`](./profiles/neeko-g3-hair-spec-off.profile.json) · 27 例 QA 基线：[`evidence/qa_g3/`](./evidence/qa_g3)

---

## 一、背景

- G1 已确认：头发油亮灰白斑块**不在 albedo 里**（`hair_desktop_2048.png` 为深蓝紫绘画纹理）；`neeko_hair_spec_mask.png` 与 `desktop_textures/hair_spec_mask_1024.png` 同哈希，mask 本身含随机亮块；现有 `DesktopCel` Hair Profile 用 `uCelHeadUpWorld` 近似发丝方向并叠加双 Kajiya-Kay 天使环。
- G2 已交付：Lab 的姿态/头转、A/B 开关、23 例 QA 基线（`qa_g2`）与 `qa-gate.mjs` 阈值门禁；默认 Profile 不变。
- 本实验要回答的问题：**灰白油光斑块里，DesktopCel 头发各向异性高光贡献多少？** 这是 G3“先 MToon/参数校准，不先写新 Shader”的第一个单变量实验。

## 二、原理

`packages/rendering-core/src/shaders/desktop-cel-shader.ts` 中 Hair Profile（`uCelProfile = 1`）：

```
maskVal = texture(uHairSpecMask, uv).r
shift1 = (maskVal - 0.5) * 0.24 + 0.09 ;  shift2 = (maskVal - 0.5) * 0.36 - 0.14
ring1 = smoothstep(0.78, 0.89, pow(sinTH1, 52)) * (0.40 + 0.60 * maskVal)
ring2 = smoothstep(0.65, 0.82, pow(sinTH2, 22)) * (0.22 * maskVal)
color = (specColor*ring1 + specSecondaryColor*ring2) * litGate * frontLight * uCelSpecIntensity * lightColor / PI
```

- 基线 `uCelSpecIntensity = 0.44`（本轮抽出为 `DEFAULT_HAIR_SPEC_INTENSITY` 单一常量）；`specColor = #98bcff`、secondary `#5c78e0`。
- 高光被加法叠加到 MToon 漫反射之上。由于没有真实切线/流向，`strandDir` 由世界“头顶向上”向量投影近似；叠加上 mask 的随机亮块与 `pow(...,52)` 的高次幂硬阈值，弯曲发束上就呈现为**边界生硬的灰白斑块**。
- 本次只缩放 `uCelSpecIntensity`（不换贴图、不改 albedo、不改 MToon、不改灯光/后处理），因此画面差异可归因于该项。

## 三、方案（实验设计）

- Lab 新增“G3 实验开关 → 头发高光强度”滑块（0.00–2.00×，默认 **1.00× = 基线**，仅作用于 `DesktopCelProfile.Hair` 的 `uCelSpecIntensity`，`Crystal` 等其它 Profile 不动）；不写入 `RenderingProfile`、不改 `NEEKO_BASELINE_PROFILE`、不影响 `qa_g2` 既有基线。
- 在 Lab 中固定机位与姿态（默认 T-Pose、面部中性、基线灯光），分别取 `1.00×（0.44）`、`0.50×（0.22）`、`0.25×（0.11）`、`0.00×（0）` 四个档位，采集 `头发特写 / 面部特写 / 眼部特写` 无损 PNG；眼部特写另以 2.5s+1.8s 稳定等待复采（早期快采受 SpringBone 收敛影响，已删除并标注）。

## 四、施工

| 文件 | 改动 |
| :--- | :--- |
| `packages/rendering-core/src/shaders/desktop-cel-shader.ts` | 新增导出 `DEFAULT_HAIR_SPEC_INTENSITY = 0.44`，Hair 默认值改用它（值不变） |
| `apps/rendering-lab/src/LabViewport.tsx` | 新增 `hairHighlightScale` prop + `applyHairHighlightScale()`（仅改 `uCelProfile === Hair` 的 `uCelSpecIntensity = 0.44 × scale`，clamp 0–2）；加载后与滑块变化时应用 |
| `apps/rendering-lab/src/App.tsx` | 新增 `hairHighlightScale` 状态（默认 1）+「G3 实验开关」滑块与“重置 1.00×”按钮 |
| `docs/rendering/evidence/g3_hair/` | 12 个产物：`hair_closeup_spec{1.00,0.50,0.25,0.00}.png`、`face_closeup_spec{1.00,0.50,0.25,0.00}.png`、`eye_closeup_settled_spec{1.00,0.00}.png`、`relaxed_hair_closeup_spec0.00.png`、`metrics.json` |

## 五、验收（实测结果）

**视觉 [实测]**
- `face_closeup_spec1.00.png`：刘海与头顶发束存在大片灰白硬边斑块；切到 `spec0.00.png` 后斑块**完全消失**，头发回到干净的深蓝 MToon 明暗，无过曝/截顶。
- `hair_closeup_spec1.00.png` vs `spec0.00.png`：头顶与刘海的灰白角状亮斑消失；`spec0.25.png` 仍残留淡而碎的斑块痕迹；`spec0.50.png` 处于中间态。
- 结论：**灰白油光斑块的主要来源是 DesktopCel Hair Profile 的各向异性高光项（在 headUp 近似 + 亮块 mask 下失真）**，而不是贴图基色或 MToon 阴影。关闭后仍略有顺滑蓝色高光，是 MToon/正常受光，不再“油腻发白”。

**量化 [已核验]**（固定框口径见 `metrics.json`）

| 机位 / 指标 | 1.00× | 0.50× | 0.25× | 0.00× |
| :--- | ---: | ---: | ---: | ---: |
| 头发特写 `hairCrown` 框 均值 RGB | 28.9 / 35.9 / 59.0 | 27.2 / 33.8 / 56.6 | 26.0 / 32.3 / 54.9 | **24.6 / 30.2 / 52.4** |
| 面部特写 头发区 均值 RGB | 33.4 / 45.0 / 73.5 | 28.7 / 39.4 / 67.2 | 25.4 / 35.5 / 62.8 | **21.2 / 29.7 / 56.2** |
| 头发特写 `neutralBrightPct`（luma>0.42 且 sat<0.38） | 6.879% | 6.766% | 6.764% | 6.763% |
| 面部特写 `neutralBrightPct` | 5.224% | 4.689% | 4.604% | 4.550% |

- 像素差（1.00× vs 0.00×）：`hair_closeup` 8.66% 像素改变（meanAbsDiff 2.49，max 171）；`face_closeup` 6.15%（meanAbsDiff 2.02，max 125）；`eye_closeup`（稳定复采）7.28%（meanAbsDiff 3.39，max 99）。
- **口径教训**：既有 `hairCrown.neutralBrightPct` 对蓝灰色高光不敏感（变化 <0.12%），因为斑块是偏蓝的浅灰而非低饱和纯白；G3 的头发指标应改为“相对 spec=0 基线的高光增量/局部亮度提升”并结合变暗像素占比。均值 RGB 与变化像素占比能稳定反映该变化。
- 全组截顶像素 0（`clippedPct = 0.0`）。

**门禁 [已核验]**
- `pnpm typecheck` exit 0；`pnpm test` **127 文件 / 785 用例全部通过**；`@neeko/rendering-lab build` 704 ms 通过。
- 默认 `hairHighlightScale = 1` 保证现有 Lab/QA 基线与生产行为零变化；`qa_g2` 未重采（默认不变）。

## 六、结论与下一步（G3 路线调整）

1. **推荐**：在候选中先把 `DesktopCel` Hair 高光强度降为 `0`（或 ≤0.25 的克制值）以消除白斑，再决定是否用更可控的方式恢复“天使环”：① 重制 Hair Highlight Mask 为**沿发束走向的细带/分段**而非随机亮块（贴图路线，需 hair UV 对位）；② 或用 MToon/MatCap 做柔和受控高光；③ 真实 TANGENT/Flow 各向异性留 G4 条件触发。
2. **接入方式（下一步施工）**：给 `RenderingProfile` 增加向后兼容的 `celExtension.hairSpecScale`（默认 1.0 保持旧 JSON 有效），Lab 滑块绑定该字段，G3 产出候选 Profile（如 `hairSpecScale: 0`）并重采 23 例 + `qa-gate.mjs` 对比；通过后再谈 G5 生产集成。
3. **未做/待确认**：KTX2 衍生包（`slim-neeko-vrm.mjs` 需联网装 `ktx2-encoder`+`sharp`，本轮未跑）；Base Color 去烘焙刻面（`upper_body_clean.png` 同样含菱形刻面，需要重绘/清理而非换图即可）；`relaxed_hair_closeup_spec0.00.png` 仅作放松姿态下 spec=0 参考图；本轮只验证 T-Pose 标准灯光下的单变量效果，未验证夜景/棚拍三点光下的观感。

---

## 七、第二轮：`celExtension.hairSpecScale` 字段化、候选 Profile 与 `qa_g3` 验收（2026-12-14 已核验）

### 7.1 改动（向后兼容，不改生产默认）
- **Profile v1.0 Schema**：`CelExtensionProfileConfig` 新增可选 `hairSpecScale?: number`（0..2，默认 1）；`NEEKO_BASELINE_PROFILE` 显式 `hairSpecScale: 1.0`；`parseRenderingProfile` 对旧版无此字段的 JSON 默认补 `1`，越界/非数字抛出明确错误；序列化→解析逐字段相等（单测覆盖）。
- **共享应用函数**：`desktop-cel-shader.ts` 新增 `clampHairSpecScale()` 与 `applyDesktopCelHairSpecScale(handles, scale)`（仅作用于 `DesktopCelProfile.Hair`，`Cloth/Metal/Crystal/Skin` 不变）；`applyRenderingProfileToRoot` 在打补丁后调用它；`applyLookTuning` 不再重复实现。
- **Lab 绑定 Profile**：移除上一轮组件局部 `hairHighlightScale` 状态；滑块直接读写 `profile.materialRules.celExtension.hairSpecScale`，因此随「导出/导入 Profile JSON」、Profile 本地槽位与 Before(A)↔After(B) 对比一起生效；`LabViewport` 在字段变化时实时调用共享函数更新 uniform（默认 1.00× 与旧行为完全等价）。
- **候选 Profile**：[`profiles/neeko-g3-hair-spec-off.profile.json`](./profiles/neeko-g3-hair-spec-off.profile.json)（`name: "neeko-g3-hair-spec-off"`，其余字段与基线一致，仅 `hairSpecScale: 0`；经 `serializeRenderingProfile` 生成并 `parseRenderingProfile` 回读校验）。
- **QA 扩展**：[`qa-capture.mjs`](../../scripts/rendering-lab/qa-capture.mjs) 复位时把「头发高光强度」置 1，新增 4 个 G3 用例（共 **27 例**），manifest 的 state 记录 `hairSpecScale`；[`qa-analyze.py`](../../scripts/rendering-lab/qa-analyze.py) 为 G3 头部/头发用例补齐 `faceSkin`/`hairCrown` 区域指标。

### 7.2 `qa_g3` 实测（`docs/rendering/evidence/qa_g3/`，27 例，headless Chrome，0 console error / 0 exception）

| 用例 | hairSpecScale | DC / Tris | hairCrown 固定框均值 RGB | 与基线 `qa_g2` 同名用例像素差 |
| :--- | :-: | :--- | :--- | :--- |
| `face_closeup`（基线） | 1 | 61 / 167,293 | 36.96 / 46.45 / 73.60 | — |
| `g3_face_closeup_hair_spec0` | 0 | 61 / 167,293 | **27.63 / 34.81 / 60.55** | 4.16% 像素（meanAbs 1.43，max 109） |
| `hair_closeup`（基线） | 1 | 61 / 167,293 | 27.79 / 34.56 / 57.22 | — |
| `g3_hair_closeup_hair_spec0` | 0 | 61 / 167,293 | **24.48 / 30.30 / 52.21** | 3.32% 像素（meanAbs 1.16，max 101） |
| `eye_closeup`（基线） | 1 | 61 / 167,293 | — | — |
| `g3_eye_closeup_hair_spec0` | 0 | 61 / 167,293 | — | 5.56% 像素（meanAbs 2.54，max 106） |
| `relaxed_hair_closeup`（基线） | 1 | 61 / 167,293 | — | — |
| `g3_relaxed_hair_closeup_hair_spec0` | 0 | 61 / 167,293 | 23.66 / 29.54 / 51.36 | 3.32% 像素（meanAbs 1.16，max 110） |

- 全 27 例 `clippedAnyChannelPct = 0.0`（无过曝/截顶）；G3 四例在 T-Pose 与放松站姿下均生效，DC/Tris 不变（无新增绘制成本）。
- **门禁**：`node scripts/rendering-lab/qa-gate.mjs --baseline docs/rendering/evidence/qa_g2 --candidate docs/rendering/evidence/qa_g3 --out <tmp>` → **PASS**：23 例同名基线全部通过（0 失败；表现无回归），1 条 warning 为多出的 4 个 G3 用例（预期）。
- **测试与构建**：`pnpm typecheck` exit 0；`pnpm test` **127 文件 / 786 用例通过**（`rendering-core.test.ts` +1 用例：旧 JSON 默认 1、0 往返、越界报错；材质分类测试断言 `hairSpecScale: 0.5 → hair 0.22 / skin 0`）；`@neeko/rendering-lab build` 669 ms、`@neeko/client build` 880 ms 通过。

### 7.3 验收判断与后续
- `hairSpecScale` 字段化完成：Lab 滑块 = Profile 字段 = 候选 JSON = QA 基线四方一致；**是否把默认基线从 1.0 改为 0（或 0.15–0.25 的克制值）仍待负责人拍板**，本轮只提供候选 Profile，不改 `NEEKO_BASELINE_PROFILE` 默认与 `apps/client` 生产行为。
- 下一步 G3：① 若确认 `hairSpecScale: 0` 作为新基线，把基线默认值改为 0/低值并同步 `qa_g1/g2/g3` 说明与生产 Profile（G5 前不直接改 client）；② Base Color 去烘焙刻面需要重绘/清理外套与下装贴图，不能只换 `upper_body_clean`（同样含菱形刻面）；③ KTX2 瘦身仍未执行（需联网安装 `ktx2-encoder` + `sharp`）；④ 头发可再设计更克制的高光（细带 mask / MatCap）作为 `hairSpecScale` 之外的可选升级。
