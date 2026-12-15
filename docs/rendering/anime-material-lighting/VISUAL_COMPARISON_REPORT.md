# Neeko Rendering Lab — A/B 视觉与量化对比报告（VISUAL_COMPARISON_REPORT）

> **会话编号**：`GB-CD2A-9F6E-B0DA`  
> **证据来源**：`docs/rendering/evidence/anime_material_lab/matrix_v1/`（229 张真实 `neeko.vrm` 截图 + 10 视角精确角色 ID 蒙版）  
> **对比接触表索引**（位于 `docs/rendering/evidence/anime_material_lab/matrix_v1/contact_sheets/`，供人工直接核验）：
> 1. `01_suite_b_hair_macro_and_34.png` — Suite B 头发 6 方案在 `hair_macro` 与 `three_quarter` 下的并排对比
> 2. `02_suite_c_accessories_closeups.png` — Suite C 水晶发夹、金属扣件与背面丝带特写零串扰对比
> 3. `03_suite_d_e_lighting_shading.png` — Suite D 灯光与 Suite E 明暗分区对比
> 4. `04_color_clarity_tonemapping.png` — Tone Mapping（AgX / Neutral / ACES）、Exposure、Bloom/CAS/SMAA 消融对比
> 5. `05_suite_f_combined_ablations_bg.png` — Suite F 综合方案 V1、四项消融及深/浅/室内三背景对比
> 6. `06_calibrated_v2_and_neutral_sweep.png` — `calibration_v2` 补充标定：Neutral 1.05/1.07/1.10 曝光扫描、`v1_cal` 在 AgX/ACES/Neutral 下的正面与微距对比、逆光宝石钳位与浅/室内背景对比

---

## 1. 总体视觉演变：从“塑料灰斑 + 偏闷基线”到“清透分层二次元”

在真实 `neeko.vrm` 全机位（正面、3/4 斜侧、正侧、背面、逆光、头发微距、饰品特写）与三套背景（深色、浅亮、室内暖调）的 229 帧评测中，核心视觉对比结论如下 `[实测]` `[已核验]`：

1. **基线诊断（Suite A）**：现生产 `baseline` 在整体曝光安全（0% 过曝），但存在三个影响“清爽通透感”的结构性短板：
   - 头发旧稀疏高光贴图与 3D 发束脱耦，微距下呈现局部灰白硬斑；
   - 水晶发夹、金属扣件与丝带缺乏独立材质响应，在默认 MToon 下趋同于哑光塑料；
   - AgX 0.98 曲线对高亮浅色区域（白外套 NB 76.0%、肤色饱和度 0.222）产生明显的退饱和压缩，导致白衣显灰、明暗跨度偏窄（Jacket Span 仅 `0.3254`）。
2. **单模块收益拆解（Suites B–E + Color）**：
   - **最大画质通透度解锁**：Tone Mapping 切换（ACES @ 0.98 将白外套明暗跨度提升 `+0.1438`、近白区减少 `14.4 pt`；Khronos Neutral @ 0.98 跨度 `+0.0953`、近白区减少 `31.6 pt`）。
   - **最大头发质感跃升**：`flow_single` / `flow_dual_color` 彻底消除贴图斑块，建立沿发束走向的连续各向异性光带与冷/暖粉双层色相层次。
   - **最大多材质辨识度跃升**：`stylized_v1` 让金属（P95 `+0.1467`）、宝石（Y `+0.1085` + 切面峰度）、丝带（Span `+0.0442` 且 Peak 柔化 `-0.1004`）呈现出截然不同的物理/二次元视觉签章，且相邻区域 ΔRGB 严格为 `0.00`。
   - **最大轮廓与立体感跃升**：`layered_v1` 将 3/4 视角轮廓对比度从 `0.2833` 提升至 `0.3245`（在 `combined__v1` 中进一步达到 `0.3486`），逆光 `backlit` 则在保住脸部清晰度（Y `0.5169–0.5280`）的同时拉出极具戏剧性的边缘光（RimΔ `+0.2178`）。

---

## 2. 分视角与分专项详细视觉对比

### 2.1 头发微距与多角度对比（`hair_macro` / `three_quarter` / `side_left` / `back_bust`） `[实测]`
对应接触表：`01_suite_b_hair_macro_and_34.png`
- **正面与 3/4 视角**：
  - `hair__pbr_reference` 在 `front_bust` 出现灾难性过曝（Clip `3.02%`，NB `95.9%`），深蓝发色退化为发灰塑料；确认完全不适用于 Neeko。
  - `hair__off` 立即清除了旧贴图灰斑（`hair_macro` 饱和度 `0.739 → 0.782`），但缺少发束高光引导，大面积深蓝略显沉重。
  - `hair__flow_single` 在发束弯曲处拉出干净、克制的窄光带（`three_quarter` NB 仅 `5.3%`，Sat `0.717`），无任何塑料油腻感。
  - `hair__flow_dual_color` 进一步呈现出“冷冰蓝主光带 + 暖紫粉次级偏移光带 + 暗部深靛紫层次”，在 `hair_macro` 下发束前后分离感最强（Span `0.4791`）。
- **正侧面（`side_left`）与背面（`back_bust`）**：
  - `flow_single` 在侧面（Y `0.1259`）与背面（Y `0.1308`）保持极高视角稳定性，无高光闪烁或接缝断裂；
  - `flow_dual_color` 在背面大发束区域保留了自然的弧形光带与微弱边缘透光，且 0% 过曝。

### 2.2 饰品局部特写对比（`accessory_head` / `accessory_torso` / `full_back`） `[实测]`
对应接触表：`02_suite_c_accessories_closeups.png`
- **头饰宝石特写（`accessory_head`）**：基线中 `Neeko_Crystal_Clip` 像深蓝色哑光塑料块（Y `0.3889`，Peak `0.1682`）；开启 `crystal_only` 后呈现内部通透渐变、锐利边缘高光与蓝白菲涅尔（Y `0.4974`，Peak `0.1874`），而紧邻的刘海发丝与额头皮肤 ΔRGB 为 **`0.00`**。对比 `crystal_resin`（Y `0.5176`，Sat `0.164`），宝石档更具晶莹切面感，树脂档更柔和饱满。
- **胸/腰金属特写（`accessory_torso`）**：基线金属扣缺乏亮部冲击力（Y `0.4059`，P95 `0.5811`）；开启 `metal_only` 后高光边缘瞬间立起（Y `0.5685`，P95 `0.7278`），与旁边纯白/深色外套形成鲜明的硬软材质反差，且外套/布料 ΔRGB = `0.00`。
- **背面丝带全身/特写（`full_back`）**：开启 `ribbon_only` 后，`Spring_04_ribbons` 呈现出宽广柔和的缎面掠射光泽（Span `0.5292 → 0.5734`，Peak `0.4898 → 0.3894`），与同图集的深色衣料（ΔRGB = `0.00`）彻底拉开材质层次。

### 2.3 光照、明暗与逆光对比（`front_bust` / `three_quarter` / `backlit`） `[实测]`
对应接触表：`03_suite_d_e_lighting_shading.png`
- **主光与轮廓**：`layered_v1` 在正面和 3/4 视角均显著改善了头肩轮廓分离度（`SilContrast +0.0375 ~ +0.0412`），但 `+15%` 主光增幅使原本就偏亮的白外套近白区升至 `82.0%`。
- **逆光测试**：`light__backlit` 验证了“逆光不黑脸”的关键能力——正面 0.45 冷补光将 Face Y 稳在 `0.5169–0.5280`，同时外套阴影层拉开至 `Span 0.3546`、发丝边缘出现清晰逆光轮廓（`RimΔ +0.2178`）。唯一需校准点是 `stylized_v1_backlit` 下宝石背光透射偏强（Crystal Y 飙至 `0.6089`），需回调透射系数至 `0.65–0.70×`。
- **明暗曲线**：`shade__soft_param` 肉眼可见地磨钝了宝石高光（Peak 降 `0.0134`）；`shade__soft_profile` 保护了所有硬质饰品峰度，同时保持 FaceSDF 85% 脸部明暗完全不受干扰。

### 2.4 清透度与色彩管理对比（Tone Mapping & Post-Processing） `[实测]`
对应接触表：`04_color_clarity_tonemapping.png`
- **Bloom 消融**：`color__bloom_off` 与基线逐像素对比 **0.0% 像素变化（ΔRGB 0.00）**，直观终结“Bloom 泛白”猜测。
- **AgX 提曝光（`agx_exp108`）**：肉眼发白偏平，肤色饱和度反而下降，白外套近白区恶化至 `80.4%`，属于错误方向。
- **ACES @ 0.98 与 Khronos Neutral @ 0.98**：两张对比图视觉通透度立竿见影——外套阴影与亮面拉出干净的明暗立体感，发色不再发灰发闷，肤色更有血色（ACES Face Sat `0.222 → 0.291`，Hue 仅差 `+0.2°`）。其中 ACES @ 0.98 无需调曝光即达到极佳平衡；Khronos Neutral @ 0.98 色彩最纯净但整体偏暗约 0.5 档，待在 `1.05–1.10` 曝光下做等亮度复测 `[待确认]`。

### 2.5 综合方案 V1、消融闭环与三背景可读性（Suite F） `[实测]`
对应接触表：`05_suite_f_combined_ablations_bg.png`
- **综合表现（`combined__v1`）**：在不增加任何 Draw Call（保持 `61 DC / 167,293 tris`）且 `0.000%` 过曝的前提下，同时实现了发束双层光带、三类饰品独立质感与立体轮廓光（`SilContrast 0.3486`）。
- **四项消融证明无虚假耦合**：移除头发、饰品、灯光或明暗任一模块后，其余模块指标均精准保持独立，无互相抵消或异常叠加。
- **叠加过热识别与标定修正 `[实验观察]`**：`combined__v1` 中 `layered_v1`（Key `+15%`）与 `flow_dual_color`（默认强度 `0.80`）叠加后，正面 `front_bust` 头发近白区升至 `19.3%`（略高于单测的 `13.2%`）。建议生产集成采用以下标定值：
  1. `flow_dual_color` 主/次高光强度回调至 **`0.75×`**（预计将正面头发 NB 压回 `≤ 12%`）；
  2. `layered_v1` 主光增幅从 `+15%` 收敛至 **`+8%–10%`**（防止白外套 NB 超出 `78%`）；
  3. 宝石背光透射项回调至 **`0.65×–0.70×`** 并加软钳位。
- **深/浅/室内三背景适应性**：`combined__v1_lightbg` 与 `loftbg` 下角色轮廓对比度分别保持 **`0.3245–0.3482`** 与 **`0.3369`**，白色外套在浅色背景前依然边缘清晰、主体突出，无“融进背景”现象。

### 2.6 `calibration_v2` 标定复测结论（Neutral 扫描与 `v1_cal` 最终定型） `[实测]` `[已核验]`
对应接触表：`06_calibrated_v2_and_neutral_sweep.png`（40 帧，0 错误，全帧严格 `61 DC / 167,293 tris`）
- **Neutral 曝光扫描收口**：实测 `Neutral @ 1.05 / 1.07 / 1.10` 后确认，即使提至 `1.10`，基线脸部亮度仍偏暗（`0.4832` vs ACES `0.5432`）；在 `v1_cal_neutral107` 组合下，金属（`0.14%`）与宝石（`0.072%`）还出现轻微高光截顶。
- **`v1_cal` 标定参数验证通过**：将 `flow_dual_color` 调至 `0.75×`（`lobe1 0.60 / lobe2 0.18 / rim 0.26`）、`layered_v1` Key 收敛至 `1.25`（+9%）、宝石背光透射钳位至 `1.0` 后：
  - 在 **AgX 0.98** 下，正面头发 NB 立即从 `19.3%` 降至 `12.72%`，3/4 降至 `10.72%`，逆光宝石 Y 从 `0.6089` 回落至 `0.5790`，0% 过曝；
  - 在 **ACES 0.98（`v1_cal_aces`，最终主推冠军）** 下，全视角与深/浅/室内三背景全部实现 **`0.000%` 过曝**：正面头发 NB 压至 **`4.40%`**（3/4 `3.73%`、微距 `5.28%`）、白外套跨度 **`0.4667`**（NB 降至 `66.63%`）、肤色健康清透（Y `0.5497–0.5648`, Sat `0.30–0.32`）、逆光宝石切面 Peak 恢复至 **`0.1500`**、金属 P95 达 **`0.8472`**、丝带跨度 **`0.6797`**，达到本专项“清透、分层、多材质、不油腻”的最佳平衡点。
