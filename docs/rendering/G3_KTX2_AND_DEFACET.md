# G3 实验 #2 & #3：KTX2 瘦身衍生包 与 Base Color 去刻面原型

> 日期：2026-12-14 · 状态：**G3 进行中（两项实验均产出衍生资产与 A/B 证据；母版与生产默认未改）**
> 事实分级：`[已核验]` 本机实测/哈希 · `[源码]` · `[实测]` 渲染/像素对比 · `[推断]` · `[待确认]`
> 证据：[`evidence/qa_g3_ktx2/`](./evidence/qa_g3_ktx2)（KTX2 衍生版 8 例） · [`evidence/qa_g3_defacet/`](./evidence/qa_g3_defacet)（去刻面衍生版 6 例） · [`evidence/g3_defacet/`](./evidence/g3_defacet)（前后对比图） · 审计：[`evidence/audit/neeko_vrm_g3_ktx2_v1.json`](./evidence/audit/neeko_vrm_g3_ktx2_v1.json)

---

## 一、背景

- G1 审计确认生产 `neeko.vrm` 为 42,350,076 B（40.39 MiB）、12 张 PNG（11 张 2048²/1024²，1 张 128²），保守估算显存 186.75 MiB；外套三角刻面已证实烘焙在 `upper_desktop_2048.png` 基色中，且 `upper_body_clean.png`（4096²）同样带菱形刻面——不能靠“换一张现有 clean 图”解决。
- G2 交付了 A/B 对比、23 例 QA 基线（`qa_g2`）与 `qa-gate.mjs` 阈值门禁；随后 G3 实验 #1 定位了头发灰白油光斑块主因（DesktopCel Hair 高光），并把 `hairSpecScale` 字段化、产出 `qa_g3`（27 例）。
- 本轮（G3 实验 #2/#3）目标：① 在不覆盖母版前提下，把 42.35 MB PNG 版压成满足 `<= 30 MiB` 保守显存预算的 KTX2 衍生包，并在 Lab 实机加载验证画质；② 验证程序化去刻面 albedo 能否显著削弱外套三角刻面。

## 二、原理

### 2.1 KTX2（Basis Universal / KHR_texture_basisu）
- GPU 需要块压缩纹理才能降低显存：PNG/JPEG 解码后是 RGBA8（4 B/texel + mip ≈ 1.33×），而 KTX2 经 `KTX2Loader` 转码为 GPU 压缩格式（UASTC→BC7/ASTC 等，约 1 B/texel，脚本按 1 B/texel × 4/3 保守估算）。
- 本资产全部是 `OPAQUE` MToon；UASTC + Zstd 超压缩 + RDO（rate-distortion optimization）在保真与体积间折中；法线贴图以 `isNormalMap=true` 编码，sRGB 贴图带 sRGB transfer function，遮罩类 128² PNG 保留无损。
- 限制：3 个 2K Shade 共享图若保留 2K 会使保守显存达 46.75 MiB（超出 30 MiB 预算），因此裁到 1024²；3 个 1K 法线裁到 512²；4 张 2K Desktop 基色保持全分辨率（脸部/花纹细节命脉）。

### 2.2 Base Color 去刻面（双边滤波亮度层）
- 烘焙刻面本质是基色贴图 **CIELAB 亮度通道 L 上的中频三角面片明暗块**，色相/彩度（a/b）基本不受影响。
- 原型做法（`scripts/rendering-lab/g3-defacet-albedo.py`）：转 CIELAB → 仅对 L 做两遍双边滤波（`sigmaSpace=36, sigmaColor=22`，保留强边缘如皮带/金属扣/轮廓）→ 叠回 45% 的 2px 高频细节（`detail=0.45`）避免完全糊掉 → 与原始 a/b 合成回 RGB。不染指 alpha/UV/网格。
- 这只是**实验原型**：双边滤波会轻微软化细纹理（织物缝线/笔触），且 `shadeMultiplyTexture`、法线贴图未同步处理；正式版本应在 Krita/Blender 中做分区重绘或加 mask 的导向滤波。

## 三、方案与取舍

| 决策 | 选择 | 理由 / 备选 |
| :--- | :--- | :--- |
| KTX2 分辨率策略 | Desktop 2K / Shade 1K / Normal 512 / Mask 128 PNG | 保守 27.75 MiB ≤ 30；备选全 2K→46.75 MiB 超预算，或 ETC1S 全压（细节损失更大，未采） |
| 衍生资产位置 | `assets/derived/neeko_g3_ktx2_v1/neeko_g3_ktx2_v1.vrm`（gitignored） | 遵守 Immutable Source Policy；不改 `apps/client` 默认 URL |
| 在 Lab 里测衍生资产 | 新增同源只读查询参数 `?model=/models/<file>.vrm`（仅接受 `/models/[A-Za-z0-9._-]+\.vrm`） | 无需改默认模型或覆盖基线文件；文件拷贝到 gitignored `apps/client/public/models/` 供 dev server 提供 |
| 去刻面实现 | 双边滤波 L 通道原型 + `scripts/derived/swap-vrm-textures.mjs` 替换内嵌图片生成衍生 VRM | 快速验证“刻面来自 albedo”的视觉收益；正式版需分区/人工清理，未定稿 |
| 不覆盖任何母版 | 输入 `neeko.vrm` 只读（sha256 仍为 `2af07c6ec1a8f1a0…`） | 所有衍生写入 `assets/derived/...` 与 gitignored models |

## 四、施工

| 文件 | 改动 |
| :--- | :--- |
| `scripts/slim-neeko-vrm.mjs` | `TEXTURE_OVERRIDES` 新增当前 Devil_Catgirl 资产 7 条规则：4 张 `Neeko_*_Shade_2K` → UASTC 1024；3 张 `Neeko_*_Normal_1K` → UASTC 512（normal 标志），其余走既有默认策略 |
| `scripts/derived/swap-vrm-textures.mjs`（新） | 零依赖只读输入 GLB 贴图替换工具：按 glTF image 名校验尺寸后替换载荷，其余 bufferView 逐字节保留并 4 字节对齐重写 |
| `scripts/rendering-lab/g3-defacet-albedo.py`（新） | OpenCV 双边滤波亮度去刻面原型（可调 sigma/detail/passes） |
| `apps/rendering-lab/src/LabViewport.tsx` | 新增 `resolveDefaultVrmUrl(search)` 与 `?model=` 加载支持（白名单正则；错误提示同步显示实际 URL） |
| `scripts/audit-vrm.mjs` | 修复 `KHR_texture_basisu` 纹理的 image 引用解析（`t.extensions.KHR_texture_basisu.source`），KTX2 衍生版材质槽位可正确显示贴图名（5 项单测保持通过） |
| 产物 | `assets/derived/neeko_g3_ktx2_v1/neeko_g3_ktx2_v1.vrm`（26,135,432 B，sha256 `4cf90b19b0b33c1b…`）；`assets/derived/neeko_g3_defacet_v1/`（2 张去刻面 2048² PNG + `neeko_g3_defacet_v1.vrm` 43,377,784 B，sha256 `b1908807486632ad…`）；另拷贝至 `apps/client/public/models/neeko_g3_ktx2_v1.vrm`、`neeko_g3_defacet_v1.vrm`（均 gitignored） |

## 五、验收（实测结果）

### 5.1 KTX2 衍生包 `[已核验]`
- 编码：`node scripts/slim-neeko-vrm.mjs --input apps/client/public/models/neeko.vrm --output assets/derived/neeko_g3_ktx2_v1/neeko_g3_ktx2_v1.vrm`（首次在 `%TEMP%\neeko-ktx2-tools` 安装 `ktx2-encoder@^0.6` + `sharp@^0.35`，UASTC+RDO 编码 11 张纹理约 8 分钟）。
- 体积：**42,350,076 B（40.39 MiB）→ 26,135,432 B（24.92 MiB），−38.3%**；内嵌图片字节 33.62 MB → 17.41 MB。
- 保守显存估算（KTX2 = 1 B/texel + mip）：**186.75 MiB → 27.75 MiB（−85.1%）**，满足 `<= 30 MiB` 预算守卫。
- 结构审计（`neeko_vrm_g3_ktx2_v1.json`）：VRM 1.0 扩展新增 `KHR_texture_basisu`；节点 129 / mesh 7 / primitive 23 / 三角 83,959 / 顶点 66,121 / 材质 18（12 描边）/ 表情 morph 37 / 弹簧 19-67 全部不变；11 张 KTX2（4×2048² Desktop、4×1024² Shade、3×512² Normal）+ 1 张 128² PNG OutlineMask。
- **Lab 实机加载**（`?model=/models/neeko_g3_ktx2_v1.vrm`，headless QA 8 例：`front_full, face_closeup, hair_closeup, eye_closeup, left_45, back, expr_happy, night_lamp_rim` → `evidence/qa_g3_ktx2/`）：**0 console error / 0 exception**，`DC 61 / Tris 167,293` 与基线一致；与 PNG 基线渲染帧对比 PSNR **44.2–49.7 dB**（front 45.6 / face 47.9 / hair 49.7 / eye 45.6 / night 49.5），像素变化 1.8%–5.0%；直读 `face_closeup.png` 无可见压缩块/色偏。**画质等价性通过**。

### 5.2 Base Color 去刻面原型 `[已核验/实测]`
- 生成：`python scripts/rendering-lab/g3-defacet-albedo.py <orig> <out>` 处理 `upper_desktop_2048.png` / `lower_desktop_2048.png` → `swap-vrm-textures.mjs` 替换为 `neeko_g3_defacet_v1.vrm`。
- Lab 加载（`?model=/models/neeko_g3_defacet_v1.vrm`，6 例 `front_full, left_45, right_45, back, face_closeup, hair_closeup` → `evidence/qa_g3_defacet/`）：0 error，DC 61 / Tris 167,293 不变。
- 与 `qa_g3` 同名基线像素差：外套区域（归一化框 x .30–.70, y .34–.60）`front_full` 变化 **39.1%** 像素（meanAbs 2.70）、`left_45` 37.1%（2.45）、`right_45` 44.5%（2.94）、`back` 15.2%（0.95）；其余区域（脸/发）仅 6–12% 像素随外套边缘/披肩轻微变化。
- 视觉对照（[`compare_left_45_before_after.png`](./evidence/g3_defacet/compare_left_45_before_after.png)、[`compare_front_full_before_after.png`](./evidence/g3_defacet/compare_front_full_before_after.png)、[`compare_upper_texture_crop.png`](./evidence/g3_defacet/compare_upper_texture_crop.png)，左=基线，右=原型）：**外套前襟/袖子的硬三角刻面明显消失**，明暗过渡平滑；代价是极细笔触/织物纹理略软（`detail=0.45`），尚未处理 shade 贴图与法线；属于有前景的原型，**非最终资产**。

### 5.3 门禁与回滚 `[已核验]`
- `pnpm typecheck` exit 0；`pnpm test` **127 文件 / 786 用例全部通过**（含 `audit-vrm.test.ts` 5 项、`rendering-core` 8 项、lab 14 项）；`@neeko/rendering-lab build` 666 ms 通过；dev server 与临时服务已关闭、端口 0 占用。
- 回滚/隔离：原始 `neeko.vrm` sha256 未变；`NEEKO_BASELINE_PROFILE`、`apps/client` 默认模型/渲染行为未改；衍生 VRM 与贴图均在 `assets/derived/` 与 gitignored `public/models/` 下，删除即可；`?model=` 仅白名单同源 `.vrm`，不传参数时行为与原先完全一致；`swap-vrm-textures.mjs` 与 `g3-defacet-albedo.py` 为新增独立脚本。

## 六、待拍板 / 下一步

1. **标准合成**：建议下一轮把三项 G3 改动合成一个候选资产/Profile 做完整 27 例 QA：`KTX2 衍生包` + `hairSpecScale: 0`（或 0.15–0.25）+ `去刻面 albedo（精修版）`；通过 `qa-gate` 后由负责人决定是否晋升（G5 前不改生产默认）。
2. **去刻面精修**：当前双边滤波是全局作用于 Upper/Lower 基色，下一步用 UV 岛/材质掩码只处理外套/布料区域（保留皮肤、金属扣、皮带清晰度），并同步清理 `shadeMultiplyTexture` 的刻面；或 Krita 分区重绘。可调 `sigmaSpace/sigmaColor/detail` 做 2–3 档 A/B。
3. **KTX2 候选晋升**：若要采用 26 MB 衍生包，需同步 `apps/client` 默认模型路径/加载兼容测试（KTX2Loader 已在 `@neeko/vrm-adapter` 接好，Lab 已验证可加载），并在 G5 做移动真机 FPS/热控复测；旧 PNG 母版保留不删。
4. **未做**：MToon 参数校准、眼睛/描边/2S 清理、色彩/AA/清晰度核查、MatCap/新头发高光遮罩、`qa_g3` 基线扩展到 KTX2/去刻面版本。
