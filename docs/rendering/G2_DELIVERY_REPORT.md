# Neeko 角色渲染 G2 五层交付报告（Rendering Lab 基础工具）

- **日期**：2026-12-14
- **副本 worktree**：`D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f`（分支 `claude/rendering-lab-g0-e7989f`，基于 `main@4deb840`）
- **本轮范围**：G2“Rendering Lab 基础工具”（G2-1 … G2-7）+ 23 例 QA 基线 `qa_g2`；G0 抽离与 G1 审计成果原样保留
- **隔离声明**：未修改 `D:/Neeko-project`（main）、`D:/Neeko-rendering-lab` 及任何母版资产（`.blend` / `.vrm` / `desktop_textures`）；副本 worktree 内改动**全部未提交**
- **阶段出口**：停在 G2 交付点；所有新增能力都在 Lab 与脚本侧，未改生产渲染行为，未启动 G3 画质改动
- **写入边界**：本文件只写 `docs/rendering/G2_DELIVERY_REPORT.md`；其余 `docs/rendering/*` 文档由主线另行同步

> **事实分级**：`[已核验]` 本轮命令/文件/JSON 实测 · `[源码]` 代码或脚本确认 · `[实测]` 浏览器渲染或交互实测 · `[推断]` 技术推断 · `[待确认]` 尚未验证 · `[建议]` 尚未实施。
> **链接约定**：本文件位于 `docs/rendering/`；文档与证据用相对链接（`./evidence/...`），源码链接文本为仓库根相对路径（实链指向 `../../...`）。

---

## 一、背景

### 1.1 G0 / G1 已完成什么 `[已核验]`
- **G0（地基）**：渲染内核抽到 `@neeko/rendering-core`，VRM 加载/规范化抽到 `@neeko/vrm-adapter`，独立实验台 `apps/rendering-lab` 脱离房间与语音系统，`apps/client` 保留薄转发层；9 机位基线截图存于 `docs/rendering/evidence/rendering-lab_neeko_vrm_*.png`，详见 [G0_COPY_LINE_VERIFICATION_REPORT.md](./G0_COPY_LINE_VERIFICATION_REPORT.md)。
- **G1（资产事实与标尺）**：完成只读资产溯源与逆向审计（`evidence/audit/*.json` 4 份）、修正 Lab 特写机位锚点、落地零依赖 16 例 QA 自动采集 + 图像指标脚本与历史基线 [`qa_g1`](./evidence/qa_g1/metrics.md)，并在 [G1_DELIVERY_REPORT.md](./G1_DELIVERY_REPORT.md) 列出 G2–G7 路线。G1 交付轮门禁为 123 文件 / 757 用例（对账修订后 123 文件 / 762 用例）。

### 1.2 G1 留下的、必须靠“工具”才能回答的问题 `[已核验]`
- **材质参数不可见** `[源码]`：生产资产 18 个 MToon 材质 + 17 个 three-vrm 运行时描边克隆，共 35 个运行时槽位；Lab 只显示槽位总数，看不到每个材质的 `shadingShiftFactor` / `shadingToonyFactor` / `giEqualizationFactor` / 描边宽度，G3 调参前无法先记录“现在是什么”。
- **贴图口径不可见** `[已核验]`：VRM 内嵌 12 张图，另有 2 张旁挂图（`neeko_hair_spec_mask.png`、`neeko_face_sdf.png`）由加载器挂载；色彩空间、分辨率、被哪些材质引用没有集中视图，而它们直接决定采样正确性与显存预算。
- **姿态污染未隔离** `[已核验]`：Lab 默认 T-Pose 是模型原生姿态，而 `apps/client` 实际以放松站姿运行；G1 清单 C10/Q2 明确“飘带/尾部穿模是否 T-Pose 特有”未定，没有姿态切换就无法证伪。
- **实验不可对比** `[已核验]`：G1 只能导出 Profile，没有 Before/After 快照、没有参数差异列表、没有本地灯光/Profile 槽位；G3 每次单变量实验都缺“改了什么、差在哪”的记录。
- **回归没有阈值门禁** `[已核验]`：G1 有 `qa-capture.mjs`（0 runtime error 退出码 2）+ `qa-analyze.py`，但没有基线对比、阈值容差、漂移报告与统一退出码（清单 C6 / G2-7）。
- **指标口径仍粗** `[已核验]`：`foreground*` 是场景背景差分（含 Loft 地面/光晕），`hairCrown` 是固定矩形框（含背景/猫耳/皮肤），不是角色/头发掩膜（清单 C11/Q9）。

### 1.3 G2 增加什么、为什么工具优先
G2 不直接改画面，而是给 G3 造**可观察、可对比、可实验、可回滚**的仪表：在 Lab 里只读观察运行时材质/贴图（G2-1、G2-2），切换姿态与头部转角（G2-3），保存/恢复灯光与 Profile（G2-4、G2-6），用快照 A/B 看参数差异（G2-5），用阈值门禁把“画质有没有退化/进步”变成可复现的退出码（G2-7）。全部实验只在 Lab 进程与浏览器本地状态进行，不触碰生产 `apps/client` 渲染路径、母版资产与 `qa_g1` 历史基线，因此 G3 可以放心地做单变量 A/B，失败即回滚。

---

## 二、原理

### 2.1 Material Inspector：为什么合并 base 与 three-vrm 描边克隆 `[源码/实测]`
- `[源码]` [material-inspector.ts](../../apps/rendering-lab/src/material-inspector.ts) 的 `normalizeMaterialBaseName` 去掉 ` (Outline)` 后缀，`buildMaterialInspectorRows` 以基础名为键合并：`variantCount` 记录槽位变体数，`hasOutline` 标记存在描边，`outlineWidthMm` 取最大值，`textureSlots` 取并集，主行优先非描边 base 行（无 base 时退回首行，未命名归为 `(unnamed)`）。
- `[源码]` [LabViewport.tsx](../../apps/rendering-lab/src/LabViewport.tsx) 的 `buildLabModelInspection` 从**运行时材质对象**读取 `doubleSided`、`outlineWidthMode`、`outlineWidthFactor`、`shadingShiftFactor`、`shadingToonyFactor`、`giEqualizationFactor`，与 `inspectVrmStructure` 的槽位名/类型/alphaMode/贴图槽合成 `LabMaterialRow`；`formatOutlineWidthMm` 只接受 `worldCoordinates` 且因子为正有限数，把米制因子乘以 1000 保留两位小数。
- `[实测]` 浏览器中显示 **材质 18（合并描边变体 / 原始槽位 35）**：每个材质一行，含名称、贴图槽、`s/t/g` 摘要、描边 mm、特性徽标（`2S/1S`、`NRM`、`MC`、`OL`、非不透明 alphaMode）与完整 tooltip；表格 `clientWidth 283 = scrollWidth 283`，无横向溢出。
- **原理**：17 个 `(Outline)` 材质不是 GLB 里的独立美术材质，而是 three-vrm 加载 MToon 描边时生成的克隆；把它们逐行列出会让“18 个材质”看起来像 35 个，且描边参数会脱离本体。合并后一行对应美术视角下的一个材质，同时用 `variantCount` 与“原始槽位 35”保留与 G1 审计（18 材质 / 17 描边克隆）的对账能力，改动不改变渲染结果。

### 2.2 Texture Inspector：色彩空间、尺寸与来源为什么重要 `[源码/实测]`
- `[源码]` [texture-inspector.ts](../../apps/rendering-lab/src/texture-inspector.ts) 的 `collectLabTextureRows` 遍历网格材质，按 `THREE.Texture` 对象身份去重；同一贴图只出一行，聚合 `slots`（13 个材质贴图槽的并集）与 `materialCount`（不同材质名计数），排序为内嵌优先、面积降序、名称升序。
- `[源码]` 行字段：`width/height` 取图片 `naturalWidth/width`（压缩纹理或 `DataTexture` 无法直接取时返回 `null`）；`colorSpace` 归为 `sRGB`（`SRGBColorSpace`）、`Linear`（`NoColorSpace` 或空串）、`Other`；记录 `flipY`、`source: embedded | sidecar`；浏览器内用 canvas 生成 40px PNG `thumbnailDataUrl`，`flipY=false` 时先翻转绘制，保证缩略图方向正确。
- **原理**：颜色贴图必须按 sRGB 解码，法线/阴影/MatCap/旁挂控制遮罩必须保持线性；错标会直接改变明暗阈值和阴影色（表现为整体发灰或过暗），所以 Inspector 把 `sRGB` / `Linear` 显式标出。分辨率决定清晰度上限与显存预算（G1 审计：原始 RGBA8+mip 口径 186.75 MiB）；`source` 区分 GLB 内嵌图与加载器旁挂的 FaceSDF / 头发高光遮罩——后者不在 VRM 内、却参与着色，KTX2 瘦身时也最容易漏掉。
- `[实测]` 浏览器中 **14 行 = 12 内嵌 + 2 旁挂**：旁挂 `neeko_hair_spec_mask`（1024×1024 · Linear · 旁挂）与 `neeko_face_sdf`（512×512 · Linear · 旁挂），缩略图均正常渲染。

### 2.3 姿态与头部旋转：为什么放 `@neeko/vrm-adapter`、为什么标准化骨 + 重置弹簧 `[源码/已核验]`
- `[源码]` [pose-presets.ts](../../packages/vrm-adapter/src/pose-presets.ts) 导出 `POSE_BONE_NAMES`（18 根标准化人形骨）、`RELAXED_IDLE_POSE_OVERRIDES`（15 根骨的放松站姿旋转，数值与原 `apps/client` 的 `writeRelaxedIdlePose` 完全一致）、`HEAD_YAW_LIMIT_DEG = 45`、`HEAD_PITCH_LIMIT_DEG = 20`、`createZeroPoseBoneRotations`、`createPoseBoneRotations(mode, yaw, pitch)` 与 `applyVrmPosePreset(vrm, mode, yaw, pitch)`。
- `[源码]` `createPoseBoneRotations` 先建全零姿态表，`relaxed` 时复制覆盖值；头部左右/俯仰经 `clamp` 夹到 ±45° / ±20°（非有限数归零）后叠加到 `head.y` / `head.x`，返回独立可变副本而非共享表。`applyVrmPosePreset` 只写 `humanoid.getNormalizedBoneNode(bone).rotation`，随后 `humanoid.update()` 同步原始骨，再调用 `springBoneManager?.reset()` 清掉上一姿态/转台残留的弹簧动量，**不触碰表情/BlendShape**。
- `[源码]` LabViewport 在模型加载、规范化与相机测量**之后**应用姿态（注释明确相机预设继续使用 T-Pose 的 height/headY 测量值），并在 `poseMode/headYawDeg/headPitchDeg/modelSource` 变化时重新应用；默认 `t_pose / 0 / 0` 与原生 T-Pose 等价，因此 G1 的 16 例机位与 QA 基线语义不变。
- `[已核验]` 共享方式：`@neeko/vrm-adapter` 增加子路径导出 `./pose-presets`，`apps/client/src/engine/gesture-engine.ts` 改为 `import { RELAXED_IDLE_POSE_OVERRIDES } from '@neeko/vrm-adapter/pose-presets'`，`writeRelaxedIdlePose` 仍逐骨写同一张表，行为不变；`gesture-engine` 9 用例通过。`[源码]` 之所以用子路径而非从 barrel 导入，是因为 barrel 会把依赖 DOM 的 `vrm-normalizer` 拉进 `tsconfig.scripts/tests` 的类型检查。
- **原理**：姿态写标准化骨而非直接改原始骨，由 three-vrm 负责重定向/归一化映射，不依赖本资产的具体骨名；`humanoid.update()` 确保渲染用的原始骨姿态立即生效；重置 SpringBone 让切换姿态在 Lab 中可重复，否则松散发束/飘带会带着上一姿态的惯性漂移，A/B 无法归因。

### 2.4 Before/After：快照 + 叶子级 diff `[源码/实测]`
- `[源码]` [App.tsx](../../apps/rendering-lab/src/App.tsx) 中 `AbSnapshot = { profile, lightingPreset, faceReceiveShadow }`：点“记录 Before(A)”冻结当前快照；切到“显示 Before(A)”时先把当前实时参数存入 ref 再载入 A（视口叠加红色徽标），切回“显示 After(B)”用 ref 恢复实时参数（绿色徽标）；清除时若正在看 A 同样先恢复实时参数再丢弃基准。
- `[源码]` `diffRenderingProfiles` 把嵌套对象/数组扁平化为 `a.b[0].c` 形式的路径，标量 `JSON.stringify` 后按路径排序比较，输出 `{ path, before, after }` 列表；A/B 列表比较的是 `{ profile, lightingPreset, faceReceiveShadow }` 三块结构，因此灯光既可显示为 `profile.lighting.keyLight.azimuthDeg`，也可显示为预设名 `lightingPreset`，普通灯光滑块只出现在前者。
- `[实测]` 浏览器实测 A=36°、B=-60°，切换可分别恢复两侧画面，差异列表显示 `profile.lighting.keyLight.azimuthDeg` 与顶部徽标项数；清除后基准移除。单次“清除”自动化断言因 toast 文案包含旧词误报，人工核对 UI 与状态已清空（见 §5.2 注）。
- **原理**：A/B 不新建第二个渲染器，只在同一画布上切换参数，因此相机、姿态、表情、动画相位天然一致，唯一变量是快照里的参数；叶子级 diff 给出精确路径而非肉眼印象，可直接抄进 G3 实验记录或 commit。

### 2.5 阈值门禁：独立维度 + 显式容差，而不是“看着像” `[源码/已核验]`
- `[源码]` [qa-gate.mjs](../../scripts/rendering-lab/qa-gate.mjs) 为零依赖 ESM（Node 22），读取基线/候选两目录的 `manifest.json` + `metrics.json`，导出纯函数 `evaluateQaGate(...)` 与 `formatGateReportMarkdown(...)`；CLI `--baseline <dir> --candidate <dir> [--thresholds file] [--out dir] [--allow-missing-pairs]`，退出码 `0` 通过 / `1` 门禁失败 / `2` 用法、IO 或解析错误，写出 `gate-report.json` + `gate-report.md`（`--out` 缺省为候选目录）。
- `[源码]` **硬门禁**：`runtimeErrors = 0`、基线用例覆盖（缺基线用例失败；候选多出的用例仅告警）、PNG 尺寸与基线一致（取自 manifest/metrics 元数据）。**带容差门禁**：遥测 `maxDc 90`、`dcRelativeMax 0.10`、`trisRelativeMax 0.015`；图像 `clippedMaxPct 0`、`meanRgbMaxAbsDelta 12`、`foregroundPctMaxAbsDelta 3`、`hairBrightMaxAbsDelta 1.5`、`faceRgbMaxAbsDelta 8`；成对对照 `pairDiffRelativeMax 0.25`（`meanAbsDiff` 相对变化）。阈值 JSON 可只覆盖任意子集；`--allow-missing-pairs` 把缺失的基线 pair 从失败降为告警。
- **原理**：单看 SSIM 或肉眼无法区分“多画了 10 个 draw call”“过曝了”“脸变暗了”“只是灯光扫掠 pair 漂了”。门禁把运行时错误、性能预算、截顶、整体 RGB 漂移、背景差分区变化、头发高光框、面部皮肤均值、成对差异拆成独立维度，失败项能直接指向原因；绝对容差吸收 headless 浮点/采样噪声，相对容差只在 G3 声称“改善/不变”的方向上允许变化，避免把任何像素改动都当成退化（例如修复头发白斑本应显著改变 hair 指标）。阈值不是写死的审美标准，而是每次实验可显式覆写的回归护栏。

---

## 三、方案

### 3.1 关键取舍 `[源码/推断]`

| 决策点 | 采用方案 | 备选 | 取舍理由 |
| :--- | :--- | :--- | :--- |
| 预设/槽位持久化 | 浏览器 `localStorage` 两个带版本键（`neeko.rendering-lab.lighting-presets.v1`、`…profile-slots.v1`），最多 8 条，按 id upsert，解析时丢弃非法条目，读写包 try/catch | 写文件/接后端/仅内存 | 无需新依赖或服务端，刷新与重开标签页仍在，Lab 只读源文件边界不破；代价是不跨浏览器同步，Profile JSON 导入导出仍是跨机通道（灯光预设目前无文件导出） |
| Before/After 呈现 | 同画布切换 + 视口徽标 + 右侧叶子级差异列表 | 分屏双 canvas / 红蓝叠加 | 单 WebGL 上下文零额外 GPU 开销，相机/姿态/表情/动画时刻严格一致；差异列表精确到字段。代价是一次只能看一侧，尚不能并排导出对比图 |
| 状态提示 | 单个悬浮徽标（当前 A/B + 差异项数）+ 面板折叠差异列表 | 双 canvas 各自角标 / 全屏 diff 视图 | 低风险、不遮挡角色主体、不增加第二渲染循环；徽标通过不同边框/底色区分 A（琥珀）与 B（青绿） |
| QA 自动化栈 | 沿用零 npm 依赖的 CDP 采集 + 独立零依赖 `qa-gate.mjs` | 引入 Playwright / pixelmatch / SSIM 库 | 不新增依赖即可在现有 Chrome 158 + Node 22 环境跑；门禁纯函数可被 vitest 直接单测，阈值可配置。代价是采集选择器与 UI 文案耦合（`归零姿态`、`头部左右`、`头部俯仰` 等改文案需同步脚本） |
| 默认姿态 | 保持 `T-Pose（原生）/ 0 / 0`，放松站姿与头转需显式开启 | 默认改成放松站姿 | G1 的 16 例机位基准与 `qa_g1` 继续有效，新增对比只改姿态一个变量；副作用是 Lab 默认姿态与生产 `apps/client` 不同，需用 7 个 `relaxed_*` 用例补足 |
| 放松站姿常量归属 | 提升到 `@neeko/vrm-adapter/pose-presets`，Lab 与 client 共用 | 在 Lab 复制一份数值 | 单一事实来源，Lab 里看到的姿态就是生产待机姿态；数值未改、client 行为不变。代价是 `gesture-engine.ts` 增加对适配器子路径的依赖（client 已依赖 `@neeko/vrm-adapter`） |
| 头部转角范围 | 左右 ±45°、俯仰 ±20°，步进 1°，代码夹取 + 非有限数归零 | 不限制或更大角度 | 覆盖刘海投影/面部阴影观察所需范围，降低大角度自穿插与弹簧剧烈抽动；QA 用例取 +35/-35/向下 12 |
| 门禁判定 | 多维独立阈值 + 可覆写容差 + 三态退出码；额外用例/额外 pair 只告警 | 全帧像素零容忍或人工目检 | 允许 G3 合法改动通过、对退化给出失败原因；`exit 2` 与门禁失败分离，便于脚本/CI 区分基础设施错误与画质回归 |

---

## 四、施工

### 4.1 文件级清单 `[已核验]`

| 文件 | 状态/规模 | 内容与作用 |
| :--- | :--- | :--- |
| [packages/vrm-adapter/src/pose-presets.ts](../../packages/vrm-adapter/src/pose-presets.ts) | 新增 · 138 行 | 18 根标准化骨名、放松站姿覆盖表（15 根骨）、头转限值 45°/20°、`createZeroPoseBoneRotations`、`createPoseBoneRotations`（夹取 + NaN 安全）、`applyVrmPosePreset`（写标准化骨 → `humanoid.update()` → `springBoneManager?.reset()`，不碰表情） |
| [packages/vrm-adapter/src/__tests__/pose-presets.test.ts](../../packages/vrm-adapter/src/__tests__/pose-presets.test.ts) | 新增 · 91 行 · 5 用例 | T-Pose 全零；放松站姿覆盖且不改共享表；头转夹取为弧度并叠加；`applyVrmPosePreset` 写标准化骨并调用 `humanoid.update()`；每次返回独立零姿态表 |
| [packages/vrm-adapter/src/index.ts](../../packages/vrm-adapter/src/index.ts) · [package.json](../../packages/vrm-adapter/package.json) | 修改 | barrel 增加 `export * from './pose-presets.js'`；`exports` 增加 `"./pose-presets": "./src/pose-presets.ts"` 子路径，供 client 与脚本类型检查绕开 DOM 依赖 |
| [apps/client/src/engine/gesture-engine.ts](../../apps/client/src/engine/gesture-engine.ts) | 修改（仅常量来源） | 顶部改为从 `@neeko/vrm-adapter/pose-presets` 导入 `RELAXED_IDLE_POSE_OVERRIDES`，`writeRelaxedIdlePose` 仍清空全部骨后写覆盖表，行为不变；`gesture-engine` 9 用例通过 |
| [apps/rendering-lab/src/material-inspector.ts](../../apps/rendering-lab/src/material-inspector.ts) | 新增 · 218 行 | `normalizeMaterialBaseName`、`formatOutlineWidthMm`、`buildMaterialInspectorRows`（base + outline 克隆合并为一行，生成徽标/s/t/g 摘要/描边摘要/tooltip）、`diffRenderingProfiles`（叶子级稳定 diff） |
| [apps/rendering-lab/src/__tests__/material-inspector.test.ts](../../apps/rendering-lab/src/__tests__/material-inspector.test.ts) | 新增 · 116 行 · 4 用例 | 名称规范化与 mm 换算；base+outline 去重并保留合并事实；仅描边/未命名行不丢数据；嵌套 Profile 叶子级 diff 确定性 |
| [apps/rendering-lab/src/texture-inspector.ts](../../apps/rendering-lab/src/texture-inspector.ts) | 新增 · 198 行 | `collectLabTextureRows` 按 `Texture` 身份去重，聚合 slots/materialCount，记录尺寸、`sRGB/Linear/Other`、`flipY`、`embedded/sidecar`，canvas 生成 40px 缩略图 dataURL；压缩纹理/DataTexture/Node 环境返回 `null` 缩略图 |
| [apps/rendering-lab/src/lab-presets.ts](../../apps/rendering-lab/src/lab-presets.ts) | 新增 · 209 行 | 两个 localStorage 键、`MAX_SAVED_ITEMS = 8`；灯光预设与 Profile 槽位的创建/防御性解析/序列化/upsert 追加；`createSavedProfileSlot` 经 `parseRenderingProfile` 校验；`readStorageItem/writeStorageItem` 容错封装 |
| [apps/rendering-lab/src/__tests__/lab-tools.test.ts](../../apps/rendering-lab/src/__tests__/lab-tools.test.ts) | 新增 · 145 行 · 4 用例 | 灯光预设深拷贝往返；畸形条目丢弃与 8 条上限；Profile 槽位经 v1.0 schema 校验并往返；贴图按身份去重并记录槽位/材质数/色彩空间/旁挂 |
| [apps/rendering-lab/src/LabViewport.tsx](../../apps/rendering-lab/src/LabViewport.tsx) | 修改 · 766 行（累计） | 采集运行时 MToon 事实进 `LabMaterialRow`；`collectLabTextureRows` 附带 FaceSDF 与头发高光旁挂贴图；新增 `poseMode/headYawDeg/headPitchDeg` props，在规范化/测量之后应用姿态并在变化时重应用 |
| [apps/rendering-lab/src/App.tsx](../../apps/rendering-lab/src/App.tsx) | 修改 · 1394 行（累计） | 材质表（18 行/35 槽位）、贴图列表（缩略图/槽位/色彩空间/来源）、姿态与头部转角区（T-Pose（原生）/放松站姿/归零姿态 + 头部左右/俯仰滑块）、灯光预设保存/加载/删除 chips、A/B 记录/切换/清除 + 视口徽标 + 差异列表、Profile 槽位 + 与 `NEEKO_BASELINE_PROFILE` 差异折叠列表 |
| [scripts/rendering-lab/qa-gate.mjs](../../scripts/rendering-lab/qa-gate.mjs) | 新增 · 997 行 | 零依赖门禁 CLI 与 `evaluateQaGate` / `formatGateReportMarkdown`；默认阈值、`--thresholds` 覆写、`--out`、`--allow-missing-pairs`；退出码 0/1/2；写 `gate-report.json` + `gate-report.md` |
| [scripts/__tests__/qa-gate.test.ts](../../scripts/__tests__/qa-gate.test.ts) | 新增 · 564 行 · 10 用例 | 同基线通过并写默认报告；runtime error 失败与 `--out`；maxDc/DC/tris 回归；缺基线用例；PNG 尺寸不符；clipped/RGB/背景差分/头发/皮肤/pair 漂移；阈值放宽后通过；pair 缺失与 `--allow-missing-pairs`；额外候选用例仅告警；用法/缺文件/解析错误 exit 2 |
| [scripts/rendering-lab/qa-capture.mjs](../../scripts/rendering-lab/qa-capture.mjs) | 修改 · 754 行（累计） | 每例重置额外点击 `归零姿态`；用例支持 `poseMode/headYaw/headPitch`；state 记录 `headYaw/headPitch`；默认矩阵扩为 23 例（G1 16 例 + 7 例放松/头转） |
| [package.json](../../package.json) | 修改 | 仅新增 `"qa:gate": "node scripts/rendering-lab/qa-gate.mjs"` |
| [docs/rendering/evidence/qa_g2/](./evidence/qa_g2/metrics.md) | 新增 | 23 张 PNG（桌面 1080×852；移动剪影 386×840）+ `manifest.json` + `metrics.json` + `metrics.md`；[`qa_g1`](./evidence/qa_g1/metrics.md) 16 例历史基线原样保留 |
| `docs/rendering/G2_DELIVERY_REPORT.md` | 新增 | 本报告 |

### 4.2 Agent 协作与边界
- **主线 Agent**：实现 G2-1…G2-6 全部 Lab 侧工具（材质/贴图 Inspector、姿态预设及 `vrm-adapter` 抽离、`gesture-engine` 共享常量、灯光/Profile 槽位、A/B 对比）并扩展 `qa-capture.mjs`、重采 `qa_g2`；负责最终浏览器实测与全套门禁。
- **并行工作流 Agent（qa-gate）**：与 Lab 工具开发并行，独立交付 `scripts/rendering-lab/qa-gate.mjs` 与 `scripts/__tests__/qa-gate.test.ts`（10 用例），并接入根 `package.json` 的 `qa:gate`；只依赖 `manifest.json`/`metrics.json` 契约，不改 Lab 源码，避免与主线文件冲突。
- **文档与验收 Agent（本报告）**：只写 `docs/rendering/G2_DELIVERY_REPORT.md`，逐文件核对源码、证据 JSON 与门禁结果后成文；其余 `docs/rendering/*` 由主线同步，禁止本任务改动。

### 4.3 施工注意（踩坑记录） `[已核验]`
- **子路径导出**：client 的 `gesture-engine.ts` 若从 `@neeko/vrm-adapter` barrel 导入共享常量，会把依赖 DOM 的 `vrm-normalizer` 带入 `tsconfig.scripts/tests` 类型检查而失败；改为导出 `@neeko/vrm-adapter/pose-presets` 子路径后 `pnpm typecheck` 通过。
- **A/B 清除的 toast 误报**：浏览器脚本化验证清除 A/B 时，toast 文案（含确认词）导致一次朴素文本断言误报，随后核对 UI 徽标/差异列表与状态确认基准已清除；人工目检以 UI 为准。
- **姿态复位不是逐像素相等**：切回 T-Pose 后截图相对初始 T-Pose 仍有少量残差（见 §5.2），来自弹簧/转场收敛与采样时刻，不应写成像素级等价；门禁按容差判定。

---

## 五、验收

### 5.1 命令与结果 `[已核验]`

| 检查项 | 命令 | 结果 | 备注 |
| :--- | :--- | :--- | :--- |
| 类型检查 | `pnpm typecheck` | **exit 0** | 覆盖 workspace + scripts/tests TS；子路径导出修复后通过 |
| 全仓测试 | `pnpm test` | **PASS 127 文件 / 785 用例（25.92s）** | 较 G1 的 123 文件 / 762 用例净增 4 文件 / 23 用例（pose 5 + material-inspector 4 + lab-tools 4 + qa-gate 10） |
| Lab 构建 | `pnpm --filter @neeko/rendering-lab build` | **PASS（548ms）** | — |
| Client 构建 | `pnpm --filter @neeko/client build` | **PASS（1.87s）** | 验证共享姿态常量后生产客户端仍可构建；`gesture-engine` 定向 9 用例通过 |
| QA 采集 | `node scripts/rendering-lab/qa-capture.mjs --start-dev --out docs/rendering/evidence/qa_g2` | **23 例完成，console error 0 / exception 0** | 桌面 canvas 1080×852；移动剪影 386×840；生成 manifest + 23 PNG |
| QA 指标 | `python scripts/rendering-lab/qa-analyze.py docs/rendering/evidence/qa_g2` | **通过** | 生成 `metrics.json` / `metrics.md`；23 例 `clippedAnyChannelPct = 0.0` |
| 门禁自检 | `node scripts/rendering-lab/qa-gate.mjs --baseline docs/rendering/evidence/qa_g2 --candidate docs/rendering/evidence/qa_g2` | **PASS · 23 cases / 0 failures / 0 warnings** | 同基线应零漂移 |
| 门禁基线对比 | `node scripts/rendering-lab/qa-gate.mjs --baseline docs/rendering/evidence/qa_g1 --candidate docs/rendering/evidence/qa_g2` | **PASS · 16 compared / 0 failures / 1 warning** | 16 个基线用例全部通过；1 条告警 = 候选多出 7 个 `relaxed_*` 用例（仅告警） |
| 浏览器控制台 | Preview 浏览器复测 Lab | **0 console error** | 工具交互见 §5.2 |

> 门禁报告默认写入 `--out` 目录（缺省为候选目录）；本轮 `qa_g2/` 证据目录未落盘 `gate-report.*`，随时可用上表命令重新生成，不影响 `qa_g1`/`qa_g2` 原始证据。

### 5.2 浏览器实测清单 `[实测]`

| 功能 | 实测结果 |
| :--- | :--- |
| G2-1 Material Inspector | 标题“材质 18（合并描边变体 / 原始槽位 35）”；18 行含名称、贴图槽、`s/t/g` 摘要、描边 mm、徽标与 tooltip；表格 `clientWidth 283 = scrollWidth 283`，无横向滚动 |
| G2-2 Texture Inspector | 共 14 行 = 12 内嵌 + 2 旁挂；`neeko_hair_spec_mask` 1024×1024 Linear 旁挂、`neeko_face_sdf` 512×512 Linear 旁挂；内嵌与旁挂缩略图均渲染 |
| G2-3 姿态与头部转角 | T-Pose vs 放松站姿改变 **21.23%** canvas 像素（平均最大通道差 11.8）；放松 vs 头部左右 +35° 改变 **5.23%**（2.88）；复位回 T-Pose 残差 **3.62%** 像素、均值 1.48（弹簧/收敛噪声，非逐像素相等） |
| G2-4 Lighting Studio | 保存当前灯光 → 把方位角改到 -60 → 点预设 chip 恢复为 36；localStorage 条数 1；删除后为 `[]` |
| G2-5 Before/After | A=36°、B=-60°，切换分别恢复两侧画面；差异列表出现 `profile.lighting.keyLight.azimuthDeg` 与 `lightingPreset`（预设名变化）；清除移除基准并清零徽标 |
| G2-6 Profile 管理 | 保存/应用/删除 Profile 槽位成功，删除后对应存储空；与 `NEEKO_BASELINE_PROFILE` 差异折叠列表可展开 |
| 姿态预设控件 | 提供“T-Pose（原生）”“放松站姿”“归零姿态”按钮与“头部左右”(-45..45)、“头部俯仰”(-20..20) 滑块；默认 T-Pose / 0 / 0 |

### 5.3 `qa_g2` 指标摘要与门禁结论 `[已核验]`（数据源：[manifest.json](./evidence/qa_g2/manifest.json) · [metrics.md](./evidence/qa_g2/metrics.md) · [metrics.json](./evidence/qa_g2/metrics.json)）

23 例 = G1 16 例原样重采 + 7 例新增：`relaxed_front_full`、`relaxed_left_45`、`relaxed_back`、`relaxed_hair_closeup`、`relaxed_head_yaw_pos35`、`relaxed_head_yaw_neg35`、`relaxed_head_pitch_down12`。采集条件沿用 G1（Chrome 158 headless、视口 1440×900 DPR 1、基线 Profile、主光方位 36°/仰角 44°、表达式默认全 0），每例先点 `归零姿态`。

| 放松站姿 / 头转用例 | 尺寸 | DC / Tris | 过曝像素%（全帧/统计区） | 背景差分占比%† | 记录状态 |
| :--- | :--- | :--- | :---: | ---: | :--- |
| `relaxed_front_full` | 1080×852 | 61 / 167,293 | 0.0 | 41.4 | 放松站姿，yaw 0 / pitch 0 |
| `relaxed_left_45` | 1080×852 | 61 / 167,293 | 0.0 | 40.42 | 放松站姿 |
| `relaxed_back` | 1080×852 | 61 / 167,293 | 0.0 | 41.77 | 放松站姿 |
| `relaxed_hair_closeup` | 1080×852 | 61 / 167,293 | 0.0 | 38.15 | 放松站姿 |
| `relaxed_head_yaw_pos35` | 1080×852 | 61 / 167,293 | 0.0 | 37.11 | 面部特写，`headYaw` = 35 |
| `relaxed_head_yaw_neg35` | 1080×852 | 61 / 167,293 | 0.0 | 36.29 | 面部特写，`headYaw` = -35 |
| `relaxed_head_pitch_down12` | 1080×852 | 61 / 167,293 | 0.0 | 37.33 | 面部特写，`headPitch` = 12 |

† 沿用 G1 口径：与左上角中位背景色最大通道差 >14 的场景背景差分区域，含 Loft 地面/光晕，**不是角色掩膜**。全部 23 例 `clippedAnyChannelPct = 0.0%`、console error 0、exception 0；移动剪影仍为 386×840、DC 43 / Tris 167,275。

- **门禁自检** `[已核验]`：`qa_g2` 对自身 **PASS 23 cases / 0 failures / 0 warnings**。
- **跨基线门禁** `[已核验]`：基线 `qa_g1` → 候选 `qa_g2` **PASS 16 compared / 0 failures / 1 warning**；唯一告警为候选多出的 7 个 `relaxed_*` 用例（按源码设计仅告警），16 个 G1 用例的运行时、遥测、尺寸、图像与 6 组 pair 指标全部在容差内。
- **G2 关键视觉发现** `[已核验]`：放松站姿下袖带与髋部飘带自然垂落于袖口/裙摆（[relaxed_front_full.png](./evidence/qa_g2/relaxed_front_full.png)、[relaxed_back.png](./evidence/qa_g2/relaxed_back.png)），刚性带条不再穿透尾部——G0/G1 观察到的“飘带悬空、飘带穿尾”很大程度是 **T-Pose 特有假象**。**但仍存在**：`relaxed_left_45` 在中景左侧机位可见橙色尾部色块从髋部附近外套下摆穿出（[relaxed_left_45.png](./evidence/qa_g2/relaxed_left_45.png)，尾部—外套穿插在部分姿态仍存在）；外套烘焙刻面与头发油亮白斑未变，仍属 G3 目标（对照 [relaxed_hair_closeup.png](./evidence/qa_g2/relaxed_hair_closeup.png)）；头部偏转/下俯截图见 [relaxed_head_yaw_pos35.png](./evidence/qa_g2/relaxed_head_yaw_pos35.png)、[relaxed_head_yaw_neg35.png](./evidence/qa_g2/relaxed_head_yaw_neg35.png)、[relaxed_head_pitch_down12.png](./evidence/qa_g2/relaxed_head_pitch_down12.png)。

### 5.4 测试与回归计数 `[已核验]`
- 本轮新增 4 个测试文件共 **23 用例**：`pose-presets.test.ts` 5、`material-inspector.test.ts` 4、`lab-tools.test.ts` 4、`qa-gate.test.ts` 10；全仓由 G1 的 123 文件 / 762 用例升至 **127 文件 / 785 用例**。
- 既有回归：`apps/client` 构建通过，`gesture-engine` 定向 9 用例通过；`qa_g1` 历史证据（16 PNG + manifest/metrics）未被覆盖或改写（文件时间戳早于 `qa_g2`）；`tests/architecture/invariants.test.ts` 与零业务依赖边界随全仓测试通过。

---

## 与原始目标的差异/待确认

| # | 事项 | 标签 | 现状与证据 | 下一步 / 去向 |
| :-: | :--- | :--- | :--- | :--- |
| D1 | 头部左右/俯仰的符号与语义只做了定性核对 | `[待确认]` | `[源码]` `pose-presets.ts` 注释约定 `+yaw` 转向模型左侧（+X）、`+pitch` 低头；`[已核验]` manifest 记录 `headYaw` 35 / -35、`headPitch` 12，截图可见偏转/下俯，但未用面部特征点或数值断言验证左右方向与“俯仰正负对应抬头/低头” | G3 采集中加特征点/眼鼻位置断言，或与 Blender 参考朝向核对后再固化语义 |
| D2 | 尚无分屏并排 canvas，只有同画布切换 | `[已核验]` | `[源码]` G2-5 只实现 toggle + 视口徽标 + 差异列表；没有双视口同时渲染，也没有并排对比图导出（单侧 PNG 截图保留） | `[建议]` 需要并排审阅时再加第二画布或离屏渲染合成；当前优先保单上下文一致性 |
| D3 | A/B 只比较 profile + lightingPreset + faceReceiveShadow | `[源码]` | 姿态、头部转角、表情、机位、viewMode、frameMode 不在快照内；切换时画面一致是因为共用同一视口状态，而不是快照保存了相机。看 Before 时仍可改姿态/表情，差异列表不会提示 | G3 若需姿态/表情入 A/B，再扩展 `AbSnapshot` 与徽标；或在文档/UI 明示当前比较范围（`[建议]`） |
| D4 | 压缩贴图缩略图不可用；Texture Inspector 未显示 sha256 | `[源码/待确认]` | `isDrawableImage` 拒绝 `CompressedTexture` mip 数组与 `DataTexture`，缩略图回退 `null`（UI 显示 `TEX` 占位），尺寸可能为 `null`；当前 `neeko.vrm` 全 PNG 故 14/14 有缩略图；运行时贴图无哈希，G1 计划中的 sha256 未进入 Inspector（哈希在 `evidence/audit/*.json`） | G3 生成 KTX2 衍生包时扩展缩略图（或由采集脚本从源图/转码图生成）并评估是否补哈希列 |
| D5 | localStorage 不跨浏览器/设备同步 | `[源码]` | 两个键按 origin 隔离；换浏览器或换开发端口即看不到旧槽位；QA 采集用全新浏览器 profile，默认无槽位，不受污染 | 用 Profile JSON 导入导出跨机传递；灯光预设如需跨机再补导出/导入 |
| D6 | QA 阈值门禁尚未接入 CI | `[待确认]` | 已有 `qa-gate.mjs`、10 个单测与 `pnpm qa:gate`，但无 CI job；本轮门禁结果为手工运行；`qa_g2` 证据目录也未保留 `gate-report.*` | `[建议]` CI 先 dry-run：选定带 Chrome 与 Pillow/numpy 的 runner，产出采集目录与 gate 报告工件，再决定阻断策略 |
| D7 | `pairDiffRelativeMax` 对极小基线敏感 | `[实测/推断]` | `[已核验]` 基线 `face_closeup__vs__expr_mouth_aa` 的 `meanAbsDiff` 仅 0.072；`[源码]` 门禁按相对变化判定，该 pair 的绝对抖动很小也会超过 25% 相对阈值（本次 `qa_g1→qa_g2` 通过） | `[建议]` G3 前为 pair 相对阈值增加绝对下限（如 `max(absFloor, baseline*ratio)`）或对微小基线改用绝对容差；实验期可用 `--thresholds` 临时放宽 |
| D8 | 头发/前景指标仍是背景差分与固定框 | `[已核验]` | `metrics.json` 的 `foregroundPct` 仍是与背景色差 >14 的场景差分（含 Loft 地面/光晕）；`hairCrown` 仍是固定矩形框中性亮斑占比（含背景/猫耳/皮肤），G1 清单 C11/Q9 未关闭 | G3 先加空场景背景板/剪影/头发掩膜重算并重采基线，再把手指标用于强门禁 |
| D9 | 画面质量问题仍未修复（留给 G3） | `[已核验]` | 放松站姿已排除“飘带穿尾”大部分假象，但 `relaxed_left_45` 仍有橙色尾部色块从外套下摆髋部附近穿出；外套烘焙刻面、头发油亮白斑不变；另有 G1 遗留腿线、光扫 ±60° 不对称（27.14% vs 10.53%）、FaceSDF/法线待查 | G3：KTX2 → Base Color 清理与遮罩 → MToon 调参/头发 A/B/颜色管理；姿态穿插视严重度决定是否进 G3 轻度调整或 G4 几何 |
| D10 | 落地形态与 G1 §4.3 计划有出入 | `[源码]` | G2-1/G2-2 未新建独立 `components/MaterialInspector.tsx` / `TextureInspector.tsx`，而是纯函数模块 + `App.tsx` 内联表格；G2-3 的姿态单测放在 `packages/vrm-adapter` 而非 `apps/rendering-lab`；G2-7 未改 `qa-capture.mjs` 加 `--baseline/--thresholds`，而是独立 `qa-gate.mjs --baseline/--candidate/--thresholds`；G2-6 未改 Profile schema，复用现有 `parseRenderingProfile` 与 lab-tools 测试 | 功能目标均已覆盖且改动更集中；后续若 UI 继续膨胀再把 Inspector 拆成组件 |
| D11 | 门禁“PNG 尺寸”取自元数据而非重新解码图片 | `[源码]` | `qa-gate.mjs` 从 `manifest.png` 或 `metrics.json` 的宽高比对基线，不重新读取 PNG 校验真实像素尺寸或文件完整性 | 可接受（采集已由 `qa-capture.mjs` 读回 canvas 尺寸）；若 CI 长期依赖，再评估用文件头校验 |

---

## 回滚方式

- **主仓与母版未动** `[已核验]`：`D:/Neeko-project`（main）、`D:/Neeko-rendering-lab`、`.blend`/`.vrm`/`desktop_textures` 本轮均未写入；副本 worktree 零 commit、零 push，全部改动保持未提交。
- **整轮回滚** `[已核验]`：丢弃副本 worktree 即可完全撤销；或保留 worktree 时删除本轮新增文件/目录：`packages/vrm-adapter/src/pose-presets.ts`、`packages/vrm-adapter/src/__tests__/pose-presets.test.ts`、`apps/rendering-lab/src/material-inspector.ts`、`texture-inspector.ts`、`lab-presets.ts`、`apps/rendering-lab/src/__tests__/material-inspector.test.ts`、`lab-tools.test.ts`、`scripts/rendering-lab/qa-gate.mjs`、`scripts/__tests__/qa-gate.test.ts`、`docs/rendering/evidence/qa_g2/`、`docs/rendering/G2_DELIVERY_REPORT.md`。
- **单点回退** `[源码]`：
  - `apps/client/src/engine/gesture-engine.ts` 还原为本地 `writeRelaxedIdlePose` 覆盖表并删除 `@neeko/vrm-adapter/pose-presets` 导入（数值相同，行为不变；若保留 G0 副本需从 G0 版本恢复，避免 `git checkout` 同时丢掉 G0 薄改动）。
  - `packages/vrm-adapter/src/index.ts` 去掉 `pose-presets` 导出、`packages/vrm-adapter/package.json` 去掉 `"./pose-presets"`；根 `package.json` 去掉 `qa:gate` 行。
  - `apps/rendering-lab/src/App.tsx`、`LabViewport.tsx`、`scripts/rendering-lab/qa-capture.mjs` 恢复 G1 末尾副本（这些目录整体为 G0 起未跟踪新增，未提交前 `git checkout` 无法还原，需依赖改前备份或提交后 `git revert`）。
- **生产行为不受回滚影响** `[源码/已核验]`：本轮唯一触及 `apps/client` 的改动是共享常量来源，数值与旧实现逐项一致，`gesture-engine` 9 用例通过；回退不涉及着色器、Profile 默认值或资产。Lab 默认 T-Pose 保持不变，因此即使删除 G2 工具，`qa_g1` 16 例基线与 G1 机位语义仍然有效；`qa_g2` 新增的 7 例只是附加证据，可整目录移除。
- **浏览器本地状态清理** `[源码]`：在 Lab origin 的 DevTools 中删除 `localStorage` 键 `neeko.rendering-lab.lighting-presets.v1` 与 `neeko.rendering-lab.profile-slots.v1`（或 `localStorage.removeItem(...)`），即可清除已保存的灯光预设与 Profile 槽位；不影响源码、证据文件或 `qa_g1`/`qa_g2`。
- **门禁输出清理** `[源码]`：`qa-gate.mjs` 只读基线与候选目录，只向 `--out`（缺省为候选目录）写 `gate-report.json` / `gate-report.md`；未传 `--out` 运行后若要还原证据目录，删除候选目录下这两个报告文件即可。本轮 `qa_g2/` 中无报告残留。
