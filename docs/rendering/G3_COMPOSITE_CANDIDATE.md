# G3 合成候选：掩码去刻面 + KTX2 瘦身 + `hairSpecScale: 0`（`neeko_g3_composite_v1`）

> 日期：2026-12-14 · 状态：**G3 合成候选已验证（27 例 QA + 门禁 + 审计），待负责人拍板；生产默认、Profile 默认与母版均未改，未提交**
> 事实分级：`[已核验]` 本机实测/哈希 · `[源码]` · `[实测]` 画面/像素对比 · `[推断]` · `[待确认]`
> 证据：[`evidence/qa_g3_composite/`](./evidence/qa_g3_composite)（27 例 QA + `manifest.json` + `metrics.json/md` + `composite_vs_g3_deltas.json` + `comparisons/`） · 审计：[`evidence/audit/neeko_vrm_g3_composite_v1.json`](./evidence/audit/neeko_vrm_g3_composite_v1.json) · 产物：`assets/derived/neeko_g3_composite_v1/`

---

## 一、背景

- G3 实验 #1（[`G3_HAIR_HIGHLIGHT_AB.md`](./G3_HAIR_HIGHLIGHT_AB.md)）定位头发灰白油光斑块主因是 DesktopCel Hair 各向异性高光，并落地向后兼容字段 `celExtension.hairSpecScale`（0..2，默认 1）、候选 Profile [`profiles/neeko-g3-hair-spec-off.profile.json`](./profiles/neeko-g3-hair-spec-off.profile.json) 与 27 例基线 [`evidence/qa_g3/`](./evidence/qa_g3)（23 例 hairSpecScale=1 + 4 例 hairSpecScale=0 对照）。
- G3 实验 #2/#3（[`G3_KTX2_AND_DEFACET.md`](./G3_KTX2_AND_DEFACET.md)）分别验证：KTX2 衍生包 `neeko_g3_ktx2_v1.vrm` 42.35→26.14 MB、保守显存 186.75→27.75 MiB、Lab 8 例 PSNR 44.2–49.7 dB；全局双边滤波去刻面原型（外套刻面明显削弱，但**全局作用于整张基色**，皮肤/五金被波及且未同步 Shade 贴图）。
- 上一报告遗留的“标准合成”下一步：把 ① KTX2 瘦身、② 带布料掩码且同步 Shade 的去刻面、③ `hairSpecScale: 0` 合成为**单个候选资产**，做全量 27 例 QA、审计与门禁，供负责人决定是否设为新基线。本报告即该合成候选 `neeko_g3_composite_v1` 的交付与验收记录。

## 二、原理

### 2.1 三个因子，一个资产
| 因子 | 做法 | 针对问题 |
| :--- | :--- | :--- |
| 掩码双边去刻面 | 仅对 Upper/Lower Desktop + Shade 4 张贴图的 CIELAB **L 通道**做双遍双边滤波，保留色度 a/b 与 45% 高频细节；用冷/浅布料掩码限制作用区 | 外套/下装烘焙的三角面片明暗块（“硬刻面”） |
| Shade 掩码复用 | Shade 贴图经 `--mask-from <同部位 desktop 贴图>` 复用基色掩码，而非在阴影图上重算颜色阈值 | 基色平滑后 `shadeMultiplyTexture` 仍露出刻面 / 掩码漂移 |
| KTX2 瘦身 | Desktop 4×2048² 保持全分辨率 UASTC；Shade 4 张→1024²、Normal 3 张→512² UASTC；`Neeko_Face_OutlineMask` 128² 保留 PNG | 42 MB PNG 体积、186.75 MiB RGBA8 显存 |
| Profile `hairSpecScale: 0` | 关闭 DesktopCel Hair 各向异性高光加法层（本候选以 QA `--hair-spec 0` 全局采集验证） | 头发灰白硬边油光斑块 |

### 2.2 掩码去刻面 `[源码]`（`scripts/rendering-lab/g3-defacet-albedo.py`）
- 去刻面：`passes=2` 遍 `cv2.bilateralFilter`（`sigmaSpace=36, sigmaColor=22`）仅平滑 L；叠回 `detail=0.45` 的 2px 高频细节；a/b 通道原样保留。
- `--mask cool-light` 判据（sRGB 归一化到 0..1，`blue = B/255`、`red = R/255`）：`lum > 0.28 && blue >= red*0.85 && (red - blue) < 0.12`，即**亮、偏冷、红蓝差小**的像素（淡紫/白色外套、荷叶边、裙摆布料）；再以 `--feather 10`（σ=10px 高斯羽化）得到 `[0,1]` 浮点掩码，按 `原图*(1-m) + 去刻面图*m` 混合。掩码外（皮肤、黑皮衣、金扣、皮带、描边）逐像素保持。
- Shade 贴图（`upper_shade_2048` / `lower_shade_2048`）通过 `--mask-from <对应 desktop.png>` 复用基色掩码；4 张图均为 2048² RGB。
- 掩码覆盖率（`(mask > 0.5)` 像素占比，`[已核验]` 用脚本同公式对母版基色复算）：**Upper Desktop 61.1%、Lower Desktop 32.6%**（羽化前原始判据覆盖 61.0% / 34.8%；预览 [`evidence/g3_defacet/masks/`](./evidence/g3_defacet/masks) 与浮点掩码量化结果逐像素一致）。
- 局限 `[待确认]`：`cool-light` 是颜色阈值原型掩码，不是 UV 岛/手绘掩码；偏白皮肤/亮部高光等近似色有可能落入选区，强刻面处仅“削弱”而非完全消除。

### 2.3 KTX2（沿用实验 #2）
- `KHR_texture_basisu`（UASTC LDR 4×4 + RDO + Zstd 超压缩），sRGB Desktop/Shade 带 sRGB 传输函数，Normal 以 normal 标志编码。`KHR_texture_basisu` 在 `extensionsRequired` 中：**使用方必须支持 KTX2**（Lab 经 `@neeko/vrm-adapter` 的 ktx2 加载路径已实测 0 error；不支持的旧加载器需回退 PNG 母版）。

## 三、方案与取舍

| 决策 | 选择 | 理由 / 备选 |
| :--- | :--- | :--- |
| 去刻面作用面 | 仅 4 张：Upper/Lower Desktop + Upper/Lower Shade | 刻面集中在外套/下装；Hair/Head/Normal 不动以避开脸部与头发风险。审计确认其余 8 张图与 `neeko_g3_ktx2_v1` 哈希逐字节相同 `[已核验]` |
| 掩码 | `cool-light` + `--feather 10`，Shade 复用基色掩码 | 备选：全局（实验 #3，皮肤/五金被波及，弃用）；手绘/UV 掩码留待正式版 |
| 双边参数 | sigmaSpace 36 / sigmaColor 22 / detail 0.45 / passes 2 | 沿用实验 #2/#3 已验证参数，本轮未做新档位扫描 |
| 资产形态 | 独立衍生包 `assets/derived/neeko_g3_composite_v1/`（`textures/` + `_png.vrm` 中间件 + 瘦身后 `.vrm`） | 不覆盖母版、不改 `apps/client` 默认 URL 与 `NEEKO_BASELINE_PROFILE`；衍生目录与 `public/models/*.vrm` 均 gitignored |
| Lab 验证方式 | `?model=/models/neeko_g3_composite_v1.vrm` + `qa-capture --hair-spec 0` | 27 例全部以全局 `hairSpecScale=0` 采集（含 4 个 `g3_*_hair_spec0` 对照用例）；候选 Profile 仅作候选，不写回默认 |

## 四、施工

流水线 `[已核验]`：`apps/client/public/models/neeko.vrm`（PNG 母版，只读）→ ① 掩码去刻面 → ② `swap-vrm-textures.mjs` 替换 4 图 → `neeko_g3_composite_v1_png.vrm`（43,732,780 B）→ ③ `slim-neeko-vrm.mjs` → `neeko_g3_composite_v1.vrm`（26,139,464 B）。

| 步骤 | 命令 / 工具 | 产物与核验 |
| :--- | :--- | :--- |
| ① 掩码去刻面 | `python scripts/rendering-lab/g3-defacet-albedo.py <basecolor.png> <out.png> --mask cool-light --feather 10`；Shade 另加 `--mask-from <desktop.png>`（sigma/detail/passes 用默认） | `assets/derived/neeko_g3_composite_v1/textures/{upper,lower}_{desktop,shade}_2048.png`（4×2048² RGB）；掩码预览 [`evidence/g3_defacet/masks/`](./evidence/g3_defacet/masks) |
| ② 贴图替换 | `node scripts/derived/swap-vrm-textures.mjs --input apps/client/public/models/neeko.vrm --output assets/derived/neeko_g3_composite_v1/neeko_g3_composite_v1_png.vrm --replace Neeko_Upper_Desktop_2K=… --replace Neeko_Lower_Desktop_2K=… --replace Neeko_Upper_Shade_2K=… --replace Neeko_Lower_Shade_2K=…` | `neeko_g3_composite_v1_png.vrm` **43,732,780 B**（41.71 MiB），sha256 `254d93cb94710e9edc6d954ca8fc27d9401aabfade37d4251c115f4b1dc6021f`。`[已核验]` 恰好这 4 张图哈希变化，其余 8 张与母版逐字节一致；新图哈希与 `textures/*.png` 4 文件一一相同 |
| ③ KTX2 瘦身 | `node scripts/slim-neeko-vrm.mjs --input …_png.vrm --output assets/derived/neeko_g3_composite_v1/neeko_g3_composite_v1.vrm`。7 条覆盖：4×Shade→1024 UASTC、3×Normal→512 UASTC（normal 标志）；4×Desktop 走默认 2048 sRGB UASTC；OutlineMask 128² PNG；共 11 张 KTX2 | `neeko_g3_composite_v1.vrm` **26,139,464 B（24.93 MiB）**，sha256 `32c86647044e6dc0ed0c73ede0fa2f039c7ae81e16e7d02479f6ae13051d4ccc`；拷贝至 gitignored `apps/client/public/models/neeko_g3_composite_v1.vrm`（同哈希、同大小） |
| ④ 审计 | `node scripts/audit-vrm.mjs` | [`evidence/audit/neeko_vrm_g3_composite_v1.json`](./evidence/audit/neeko_vrm_g3_composite_v1.json)（78,606 B） |
| ⑤ 全量 QA | `node scripts/rendering-lab/qa-capture.mjs --start-dev --url "http://127.0.0.1:5178/?model=/models/neeko_g3_composite_v1.vrm" --hair-spec 0 --out docs/rendering/evidence/qa_g3_composite` → `python scripts/rendering-lab/qa-analyze.py docs/rendering/evidence/qa_g3_composite` | [`evidence/qa_g3_composite/`](./evidence/qa_g3_composite)：27 PNG + `manifest.json` + `metrics.json/md` + `composite_vs_g3_deltas.json`（capture exit 0，analyze exit 0） |
| ⑥ 对比图 | Pillow 拼接，左=基线 `qa_g3`（PNG 母版，hairSpec=1），右=合成候选 | [`evidence/qa_g3_composite/comparisons/`](./evidence/qa_g3_composite/comparisons/README.md)：8 张全帧（2172×852）+ `left_45_jacket_crop` 外套 2× 裁切（1916×800），共 9 PNG + README；左右半幅已逐像素校验 |
| ⑦ 单测补强 | `scripts/__tests__/swap-vrm-textures.test.ts`（新）：PNG→JPEG/PNG 成功替换与对齐、PNG/JPEG 尺寸不符拒绝、未知图名拒绝、输入只读 | `pnpm exec vitest run scripts/__tests__/swap-vrm-textures.test.ts` → **4/4 通过**（本报告复核 4 passed，598 ms）；`pnpm typecheck` exit 0（该子任务） |

> 范围说明：采集与验收过程未编辑 `apps/**` 或 `scripts/**` 源码、未提交 commit。`scripts/slim-neeko-vrm.mjs` 等属既有 G3 工作区改动（本 worktree 未提交）。

## 五、验收（实测结果）

### 5.1 产物、瘦身与审计 `[已核验]`
| 文件 | 字节 | MiB | sha256 |
| :--- | ---: | ---: | :--- |
| `assets/derived/neeko_g3_composite_v1/neeko_g3_composite_v1_png.vrm`（瘦身前） | 43,732,780 | 41.71 | `254d93cb94710e9edc6d954ca8fc27d9401aabfade37d4251c115f4b1dc6021f` |
| `assets/derived/neeko_g3_composite_v1/neeko_g3_composite_v1.vrm`（瘦身后） | **26,139,464** | **24.93** | `32c86647044e6dc0ed0c73ede0fa2f039c7ae81e16e7d02479f6ae13051d4ccc` |
| `apps/client/public/models/neeko.vrm`（母版，未动） | 42,350,076 | 40.39 | `2af07c6ec1a8f1a0fe1d5d3969bd6dbc9f6852adb095077f55f50d835fe33abe` |

- **体积**：瘦身 43.73 MB → 26.14 MB（**−40.2%**；对 PNG 母版 42.35 MB 为 **−38.3%**）；slim 日志 `GLB size: 41.71 MB -> 24.93 MB`（`[已核验]` 26,139,464 B）。内嵌图片字节 17,410,901（纯 KTX2 版 `neeko_g3_ktx2_v1` 为 17,406,871，+4,030 B；总文件 +4,032 B）。
- **显存**：slim 日志解码后 GPU 显存估算 **186.75 → 27.75 MB（−85.1%）**，满足 ≤30 MiB 预算。注意审计里的 `estimatedVramMB = 110.75` 是“原始 RGBA8 + 全 mip 链”上限模型且**忽略 KTX2 压缩**，不是实际显存口径。
- **审计摘要**（`evidence/audit/neeko_vrm_g3_composite_v1.json`）：VRM 1.0（VRMC_vrm 1.0）/ glTF 2.0；12 图 = **11 KTX2 + 1 PNG**：4×2048² Desktop（Upper/Lower/Hair/Head，sRGB UASTC）、4×1024² Shade（Upper/Lower/Hair/Head，UASTC）、3×512² Normal（Upper/Lower/Hair，UASTC）、`Neeko_Face_OutlineMask` 128² PNG；场景 1 / 节点 129 / mesh 7 / primitive 23 / skin 1 / joints 122 / 材质 18（18 MToon、12 带描边、18 doubleSided、18 OPAQUE）/ 纹理 12 / 人类骨骼 54；三角 **83,959** / 顶点 **66,121** / morph 跨 primitive 296 / 唯一 morph 名称 37；`extensionsRequired: ["KHR_texture_basisu"]`。以上计数与 `neeko_vrm_g3_ktx2_v1` 审计完全一致；与纯 KTX2 版相比仅 Upper/Lower Desktop+Shade 4 张图字节变化。

### 5.2 全量 27 例 QA `[已核验]`（`evidence/qa_g3_composite/manifest.json`）
- `qa-capture` exit 0；**27/27 PNG**（无缺失/多余；26 张 1080×852 + `mobile_390x844_silhouette` 386×840）；`qa-analyze.py` exit 0，`metrics.json/md` 已生成。
- 采集状态：`url = http://127.0.0.1:5178/?model=/models/neeko_g3_composite_v1.vrm`，`capturedAt = 2026-12-14T15:03:04.385Z`，`hairSpecDefault = 0`，**27/27 例 `state.hairSpecScale = "0"`**，`consoleErrors: []`，`exceptions: []`（0 console error / 0 exception）；`initialLoad: {loading:false, ready:true, dc:61, tris:167293, totalTris:83959, canvas:1080×852}`。
- 遥测：**DC 61**（26 例桌面）/ **43**（mobile silhouette）；**Tris 167,293** / **167,275**；fps 112–120。与 `qa_g3` 基线（DC 61/43、Tris 167,293/167,275）完全一致，无性能回归；过曝像素全 27 例为 0。
- 4 个 `g3_*_hair_spec0` 用例在全局 `hairSpecDefault=0` 下与 `face_closeup` / `hair_closeup` / `eye_closeup` / `relaxed_hair_closeup` **字节完全相同**（958,173 / 758,567 / 1,248,586 / 679,466 B；预期且计入 27 例）。

### 5.3 门禁 `[已核验]`（报告输出在临时目录，未入库，可按命令复现）
- **自检门禁 PASS（exit 0）**：`node scripts/rendering-lab/qa-gate.mjs --baseline docs/rendering/evidence/qa_g3_composite --candidate docs/rendering/evidence/qa_g3_composite --out <tmp>` → `casesCompared=27`，**214/214 checks 通过，failures=0，warnings=0**（runtimeErrors 1、caseCoverage 1、dimensions 27、telemetry 81、imageMetrics 98、pairs 6）。
- **对 `qa_g3` 门禁 FAIL（exit 1）**：`--baseline docs/rendering/evidence/qa_g3 --candidate docs/rendering/evidence/qa_g3_composite --out <tmp>` → `casesCompared=27`，**211/214 通过，failures=3，warnings=0**。3 项失败全部是 `pairs` 相对变化检查（阈值 `pairDiffRelativeMax = 25%`），且**候选的 pair 差均比 hairSpec=1 基线更小**：

  | 失败检查（原文 id） | 基线 (qa_g3) | 候选 (composite) | Δ / 相对变化 |
  | :--- | ---: | ---: | ---: |
  | `pairs:face_closeup__vs__face_light_sweep_neg60` | 2.847 | 1.598 | −1.249 / **−43.87%** |
  | `pairs:face_closeup__vs__face_light_sweep_pos60` | 1.380 | 0.638 | −0.742 / **−53.77%** |
  | `pairs:face_light_sweep_neg60__vs__pos60` | 3.219 | 1.975 | −1.244 / **−38.65%** |

  - 解释 `[推断]`（有强证据）：这 3 项度量「同一角色在正面光 / 两侧 60° 扫光下的**内部差异应保持**」。候选有意把 `hairSpecScale` 由 1 降为 0，去掉了随灯光角度变化剧烈的头发高光加法层，人脸特写在三个灯光下本身更接近（pair 差下降 39–54%），并非画面劣化；`qa-gate` 却拿它与 hairSpec=1 的旧基线做相对比较，故触发阈值。其余 3 个 pair 通过：`face_closeup` vs `expr_happy` +1.23%（0.324→0.328）、`expr_blink` +0.46%（0.651→0.654）、`expr_mouth_aa` 0%（0.072→0.072）。
  - **208/208 项非 pair 检查全部通过**：runtimeErrors；caseCoverage 27/27；dimensions 27/27；telemetry 27 例×3（`dcRelative`/`dcMax`/`trisRelative` 全部 Δ=0）；imageMetrics 98/98——`clippedAnyChannelPct` max|Δ|=0；`foregroundMeanRgb` 单通道 max|Δ|=1.59（`eye_closeup`，限 12）；`foregroundPct` max|Δ|=2.12（`relaxed_head_yaw_neg35`，限 3）；`hairCrownNeutralBrightPct` max|Δ|=0.739（`face_closeup`，限 1.5）；`faceSkinMeanRgb` max|Δ|=0.12（限 8）。
  - 结论：exit 1 是**有意的 `hairSpecScale 1→0` 与 pairs 相对阈值的口径冲突**，所有绝对画面/运行时/性能指标均通过；是否以新基线重跑门禁见 §6.1。

### 5.4 像素差（候选 vs `qa_g3`，三因子合成差）`[已核验]`
来源：[`composite_vs_g3_deltas.json`](./evidence/qa_g3_composite/composite_vs_g3_deltas.json)（14 例同名对比；Pillow RGB→float32，逐通道绝对差；`changedPct` = max-channel 差 >2 的像素占比；`>8%`/`>16%` 为 max-channel 差 >8/>16 的补充占比）。**差值同时包含 hairSpec 1→0 + 掩码去刻面 + KTX2（UASTC/降采样），不可单独归因**。

| 用例 | meanAbsDiff | changedPct (>2) | maxDiff | >8% | >16% |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `front_full` | 0.579 | 7.98% | 137 | 2.05% | 0.50% |
| `left_45` | 0.768 | 10.61% | 138 | 2.80% | 0.57% |
| `right_45` | 0.891 | 10.97% | 158 | 3.03% | 0.87% |
| `back` | 0.499 | 7.22% | 135 | 2.07% | 0.43% |
| `night_lamp_rim` | 0.652 | 9.69% | 138 | 2.44% | 0.44% |
| `relaxed_front_full` | 0.525 | 6.67% | 158 | 1.75% | 0.53% |
| `face_closeup` | 2.260 | 16.95% | 109 | 6.12% | 3.64% |
| `hair_closeup` | 1.679 | 10.33% | 103 | 4.70% | 2.87% |
| `eye_closeup` | **3.094** | 12.43% | 132 | 6.31% | 4.84% |
| `expr_happy` / `expr_blink` / `expr_mouth_aa` | 2.261 / 2.254 / 2.259 | 16.99 / 16.82 / 16.95% | 109 | 6.13 / 6.11 / 6.12% | 3.64 / 3.63 / 3.64% |
| `relaxed_hair_closeup` | 1.347 | 5.68% | 136 | 3.25% | 2.60% |
| `mobile_390x844_silhouette` | **0.005** | 0.07% | 27 | 0.05% | 0.01% |

- 全距：meanAbsDiff **0.005–3.094**（最小 mobile silhouette、最大 eye_closeup），changedPct **0.07%–16.99%**，maxDiff **27–158**。高 maxDiff 集中在发丝/描边/高光边缘的局部像素；mobile silhouette 基本不变（不受 hair/KTX2 影响，仅 0.07% 边缘像素）。
- **归因（扣掉 hairSpec 1→0）**：用 `qa_g3` 自带的 hairSpec=0 对照帧做同口径比较，hairSpec 1→0 占特写差值的大头（`qa_g3` 内部 hairSpec1 vs hairSpec0：face 1.425 / hair 1.164 / eye 2.536 / relaxed_hair 1.155）；候选 vs 基线 hairSpec0 对照帧的**残余（去刻面 + KTX2）**明显更小（本报告复算一致）：

  | 特写 | 候选 vs 基线 spec0：meanAbsDiff | >2 像素 | >16 像素 | maxDiff |
  | :--- | ---: | ---: | ---: | ---: |
  | `face_closeup` | 0.862 | 13.04% | 0.39% | 105 |
  | `hair_closeup` | 0.534 | 7.16% | 0.29% | 99 |
  | `eye_closeup` | 0.606 | 7.47% | 0.13% | 132 |
  | `relaxed_hair_closeup` | 0.210 | 2.51% | 0.03% | 136 |

  >16 水平（差异显著）像素 ≤0.39%；残余 maxDiff 高值（最高 136）为局部的发丝/描边边缘与去刻面掩码边界，全局均值很低。去刻面与 KTX2 各自贡献多少**待确认**（现有证据不可分）。

### 5.5 视觉复核 `[实测]`
- 对比图位于 [`evidence/qa_g3_composite/comparisons/`](./evidence/qa_g3_composite/comparisons/README.md)：`front_full`、`left_45`、`right_45`、`back`、`face_closeup`、`hair_closeup`、`eye_closeup`、`relaxed_hair_closeup`、`night_lamp_rim` 全帧（左=基线 `qa_g3` PNG hairSpec=1，右=合成候选 hairSpec=0），外加 `left_45_jacket_crop`（外套 2× 放大）。
- **外套刻面**：`left_45_jacket_crop` 右图外套前襟/袖子的三角、菱形明暗刻面明显被抹平、明暗过渡柔和；黑皮衣、腰带、金扣、裙褶与描边保持清晰（掩码外未动）。袖子外缘等强刻面处仅削弱、未完全消失。
- **头发白斑**：`hair_closeup` / `face_closeup` 左图发顶与刘海的灰白硬边油光块在右图消失，头发呈干净深蓝紫、高光连续，无锯齿、空洞或贴图丢失。
- **整体**：`front_full` / `left_45` / `back` 轮廓、服装层次、皮肤观感与基线一致地平滑，无可见伪影、无缺图/色偏；与 27 例 0 过曝、0 console error 一致。
- **KTX2 压缩画质参照（实验 #2 数据，非本合成包单独实测）**：纯 KTX2 版 `neeko_g3_ktx2_v1` 在 Lab 8 例对 PNG 基线的 PSNR 为 **44.2–49.7 dB**（front 45.6 / face 47.9 / hair 49.7 / eye 45.6 / night 49.5），无可见压缩块/色偏（见 [`G3_KTX2_AND_DEFACET.md`](./G3_KTX2_AND_DEFACET.md) §5.1）。本候选未单独计算 PSNR，其 KTX2 因子贡献 `[待确认]`。

## 六、待拍板 / 下一步 / 未做与回滚

### 6.1 待负责人拍板
1. **`hairSpecScale` 基线取值**：接受 `0` 作为新默认（或折中 0.15–0.25）？若接受，需同步 `NEEKO_BASELINE_PROFILE` / 默认 Profile 与 `qa-gate` 口径：用同因子 `hairSpec=0` 基线重跑（预期 214/214 PASS），或为 pairs 相对阈值记录已知豁免。
2. **原型去刻面是否进入候选资产**：`cool-light` 是颜色阈值原型掩码（非手绘 UV 岛）；是先做正式掩码/重绘再晋升，还是以此原型版先走 G5 验证。
3. **KTX2 晋升路径**：`KHR_texture_basisu` 为 `extensionsRequired`，需在 G5 验证生产端/移动端兼容、真机 FPS 与热控；PNG 母版保留不删。
4. **本候选是否单列为 G3 新基线**：`evidence/qa_g3_composite/` 作为新基线（或仅作实验证据归档）。

### 6.2 下一步（建议，非本轮范围）
- 复跑门禁于「纯 hairSpec=0 PNG 基线」或重采，把去刻面 + KTX2 残余差单独纳入阈值门禁。
- 掩码精修：UV 岛/手绘外套掩码，评估是否覆盖 Head Shade 或收窄边界；扫描 1–2 档 `detail / feather` 平衡纹理锐度。
- G3 其余校准：MToon 参数、眼部基础 MToon、描边/2S 清理、Tone Mapping/AA/CAS 核查、MatCap/新头发高光遮罩、尾部-外套穿插。

### 6.3 明确未做（范围边界）
- **生产默认未动**：`apps/client` 默认模型 URL、`NEEKO_BASELINE_PROFILE`、默认 Profile 均未改；`hairSpecScale` 字段默认仍为 1；候选 Profile 仍仅为 `profiles/neeko-g3-hair-spec-off.profile.json`。
- **未提交**：全部改动留在当前 worktree（未 commit）；`docs/rendering/`、`scripts/derived/`、`scripts/rendering-lab/` 为未跟踪新增，`scripts/slim-neeko-vrm.mjs` 为既有工作区改动。
- 未做 MToon/眼部/AA/色彩校准，未做正式手绘掩码，未做移动真机实测，未做 Unity 对照；本候选仅在 Rendering Lab 验证。
- 门禁报告落在系统临时目录（`neeko_gate_self` / `neeko_gate_vs_g3` 下的 `gate-report.json/md`），未纳入仓库；证据目录内的 27 PNG、`manifest.json`、`metrics.*`、`composite_vs_g3_deltas.json` 与 `comparisons/` 完整。

### 6.4 回滚
- **衍生资产可整体删除**：`assets/derived/neeko_g3_composite_v1/`（`textures/` 4 PNG、`neeko_g3_composite_v1_png.vrm`、`neeko_g3_composite_v1.vrm`）与 `apps/client/public/models/neeko_g3_composite_v1*.vrm` 均被 `.gitignore` 覆盖（`assets/`、`apps/client/public/models/*.vrm`），删除即完全回退，不影响已提交内容。
- **母版未动**：`apps/client/public/models/neeko.vrm` 为只读输入，sha256 仍为 `2af07c6ec1a8f1a0fe1d5d3969bd6dbc9f6852adb095077f55f50d835fe33abe`（42,350,076 B）。
- **Lab/脚本回退**：撤销 `docs/rendering/` 新增文档（含本文件）与 `scripts/derived/swap-vrm-textures.mjs`、`scripts/rendering-lab/g3-defacet-albedo.py`、`scripts/__tests__/swap-vrm-textures.test.ts` 即可；Lab 不传 `?model=` 时行为与原基线完全一致；`hairSpecScale` 可在 Profile 中一键回 1.0。不涉及生产构建、数据库、gateway/brain 或任何母版覆盖。
