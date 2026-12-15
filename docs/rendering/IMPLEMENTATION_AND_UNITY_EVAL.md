# 实施路线图（G0–G6）、Agent 职责表与 Unity 迁移评估门禁

> 覆盖主题：`IMPLEMENTATION_ROADMAP` · `AGENT_TASK_BREAKDOWN` · `UNITY_MIGRATION_EVALUATION`
> 最近更新：2026-12-14（按用户最新原始目标对齐 G0–G6 定义，保留既有决策并记录路线映射差异）

---

## 1. G0–G6 阶段实施规划与回滚方案 (`IMPLEMENTATION_ROADMAP`)

### 1.1 与 G0 版路线的差异说明（先列冲突，不覆盖既有成果）
- 用户原始目标定义：**G0** 架构与独立 Viewer → **G1** 资产溯源与逆向审计 → **G2** Lab 基础工具（Material Inspector / Lighting Studio / 固定镜头 / 截图对比 / Profile 管理）→ **G3** 基础画质优化（材质校准 / 光照阴影 / 色彩管理 / 清晰度 / 头发 / 眼睛）→ **G4** 专用二次元 Shader（Face Shadow / Bang Shadow / Hair Highlight / Eye Shader / 必要时 SDF）→ **G5** 生产集成 → **G6** 引擎评估。
- G0 版文档曾把 G2–G5 定义为“G2 面部与阴影 P0 → G3 头发材质 → G4 描边眼部 → G5 12+ 视角回归”。**处理方式**：保留全部既有技术任务，不删除任何已完成代码；按用户 G0–G6 定义重新归位（映射见下表）。**路线调整原因**：G1 审计证实当前问题首因位于资产贴图（烘焙刻面/光照）与 MToon 参数/遮罩层，而不是缺少新 Shader；用户原则“不得先开发复杂 Shader 再寻找实际问题、优先评估现有 MToon”。**影响**：原 G2 中“新建 Face SDF”转为“校准已有 Face SDF（P2，按需）”；QA 自动化提前到 G2 地基（本轮已落地脚本原型）。

| 旧路线内容 | 新阶段归属 |
| :--- | :--- |
| G0 渲染解耦 / Lab MVP / 文档 | **G0（保持）** |
| 原 G1 资产基线治理（KTX2 + 法线） | **G1 审计已完成**；KTX2 瘦身与贴图清理进入 **G3**，法线/切线进入 **G4 条件触发** |
| 原 G2 Face SDF 精校 + 阴影 | **G3**（MToon 校准与光照阴影）→ 若仍不足，**G4** 再做 Face Shadow Mask/SDF/Bang Shadow |
| 原 G3 头发 TANGENT / Flow / Kajiya-Kay / MatCap | **G3**（MToon/MatCap/高光遮罩校准）→ 真正切线各向异性 **G4 条件触发** |
| 原 G4 描边 / Eye Shader | 清理 doubleSided/描边归 **G3**；Eye Shader 归 **G4** |
| 原 G5 12+ 视角自动化回归 | 固定截图/指标地基提前到 **G2**（本轮已交脚本与 16 例基线）；CI 阈值门禁在 **G5** 前固化 |
| 原 G6 Unity URP 对照 | **G6（保持）** |

### 1.2 阶段表

| 阶段 | 状态 | 目标与核心交付 | 验收门禁 | 回滚方案 |
| :--- | :-: | :--- | :--- | :--- |
| **G0 架构与独立 Viewer** | ✅ 完成 | `@neeko/rendering-core`、`@neeko/vrm-adapter`、`apps/rendering-lab` MVP、`apps/client` 薄适配、`invariants` 注册、`docs/rendering/` | 副本线实测：typecheck 通过；`pnpm test` 122 文件/756 用例全过；client + lab 构建通过；Lab 加载 neeko.vrm 0 error（详见 `G0_COPY_LINE_VERIFICATION_REPORT.md`） | 原始 worktree 与 main 未动；副本未提交改动可整体丢弃 |
| **G1 资产溯源与逆向审计** | ✅ 审计部分完成（2026-12-14） | `scripts/audit-vrm.mjs` 只读审计工具 + 单测；生产/历史 VRM、blend、贴图、授权元数据、Tripo/Charakuru 指纹、可编辑性评级、缺失资产清单；Lab 特写机位修正；16 例 QA 自动化与基线指标 | 详见 `ASSET_PROVENANCE_AND_AUDIT.md` 与 `G1_DELIVERY_REPORT.md`：所有结论有哈希/字段证据；单测通过；16 例 QA 0 error | 只增只读脚本/证据/文档；机位修正为 `apps/rendering-lab/src/camera-presets.ts` 的 4 处锚点逻辑并与 `camera-presets.test.ts` 断言耦合（该目录当前未跟踪，需从 G0 副本一并恢复或提交后 revert/checkout 两文件） |
| **G2 渲染 Lab 基础工具** | ✅ 完成（2026-12-14） | Material Inspector（35 槽位→18 材质行，MToon s/t/g、描边 mm、贴图槽）；Texture Inspector（14 张：12 内嵌+2 旁挂，缩略图/尺寸/色彩空间）；姿态 T-Pose↔放松站姿（共享 `@neeko/vrm-adapter/pose-presets`）+ 头部 ±45°/±20°；Lighting Studio 本地灯光预设保存/加载/删除；Before(A)↔After(B) 开关对比 + 参数 diff；Profile 本地槽位 + 基线 diff；`qa-gate.mjs` 阈值门禁 + 10 测试；23 例 QA 基线 `evidence/qa_g2/` | `pnpm typecheck` exit 0；`pnpm test` 127 文件/785 用例通过；Lab/Client build 通过；浏览器验证：材质 18 行无横向溢出、贴图 14 行缩略图、姿态/头部/灯光预设/AB/Profile 槽位实测生效；23 例 QA 0 console error、0 异常、0 截顶；`qa-gate` 自检 PASS 23 例 0 失败 | 新增文件均在 `packages/vrm-adapter/src/pose-presets.ts`、`apps/rendering-lab/src/*`、`scripts/rendering-lab/qa-gate.mjs`；`apps/client` 仅 `gesture-engine.ts` 改 import 同一旋转表 + `package.json` 子路径导出，行为不变；回退仅需撤销这些文件/导入 |
| **G3 基础画质优化** | 🔄 进行中（实验 #1/#2/#3 完成，合成候选 #4 + MatCap 分层反光 #5 已验证待拍板） | ① **KTX2 衍生包完成**：`neeko_g3_ktx2_v1.vrm` 42.35→26.14 MB（−38.3%），保守显存 186.75→27.75 MiB（≤30），Lab 8 例 PSNR 44.2–49.7 dB、0 error；待晋升决策；② **去刻面原型完成**：双边滤波 L 通道 + `swap-vrm-textures.mjs`，外套刻面明显削弱（原型，需分区精修 + shade 同步）；**合成候选 #4 完成**：掩码去刻面（Upper/Lower Desktop+Shade，`cool-light` 掩码，Shade 复用基色掩码）+ KTX2 瘦身 + `hairSpecScale: 0` → `neeko_g3_composite_v1.vrm` 43.73→26.14 MB（24.93 MiB，对母版 −38.3%），解码显存 186.75→27.75 MB（−85.1%），27 例 QA 0 error（DC 61 / Tris 167,293 不变），自检门禁 214/214 PASS、对 `qa_g3` 211/214（3 项 pairs 相对阈值因 hairSpec 1→0 有意变化），详见 `G3_COMPOSITE_CANDIDATE.md`；**实验 #5 MatCap 分层反光**：`attach-matcap-materials.mjs` 在综合候选上恢复 lookdev_v3 四张 MatCap（9 材质）→ `neeko_g3_composite_matcap_v1.vrm` 26,179,980 B（24.97 MiB），全量 27 例 QA 0 error / DC 不变 / 0 截顶，自检门禁 214/214 PASS（对综合候选 212/214，2 项眼特写 foregroundPct +3.81 因水晶发夹提亮），头发天使环柔和提亮、水晶发夹粉蓝切面、外套缎面，详见 `G3_MATERIAL_REVIEW_AND_MATCAP.md`；**眼睛审计**：虹膜画在 `head_desktop_2048` 脸部图集（`Neeko_Face_00_SKIN` 86v/142t×2）、`Mat_Sclera/Mat_Pupil` 纯色无贴图，无独立 Iris/Cornea → **虹膜分层归 G4 拆眼**；待晋升决策；③ **MToon 全局校准完成（实验 #6）**：Lab 实时 mtoonTuning 面板 + qa-capture `--mtoon-rim/--mtoon-soft`；扫描 Rim 0/1.0/1.15/1.6 与柔和度 ±0.2（候选 B+hairSpec0，4 机位，0 截顶）：Rim 0 发灰不可取、Rim 1.6 偏亮不推荐、Rim 1.15 可轻提亮、柔和度 ±0.2 仅局部微调 → 默认 Rim 1.0 / 柔和 0 保持，详见 `G3_MTOON_CALIBRATION.md`；按材质类 MToon 校准待做；④ 头发：**实验 #1 完成**，`hairSpecScale` 字段化（0..2 默认 1）+ 候选 Profile + `qa_g3` 27 例（`qa-gate` 对 `qa_g2` PASS）+ MatCap 天使环分层高光原型；基线取值待拍板；真切线/Flow 各向异性留 G4；⑤ 颜色管理/Tone Mapping/AA/CAS 核查待做；⑥ 眼部：审计完成，虹膜/角膜分层归 G4；⑦ 尾部-外套穿插待做 | 每次实验：27 例 QA 重采 + 指标 + `qa-gate` 0 失败（衍生版可用 `?model=` 子集采集并对比 PSNR/像素差）；无过曝；G3 头发用对蓝灰高光敏感的指标（`neutralBrightPct` 不敏感已记录）；DC ≤ 90 / Tris 不劣化；37 morph/47 表情/LookAt/SpringBone 不回归；衍生 VRM 加载 0 console error；合成候选：全量 27 例 0 console error / 0 exception、0 过曝、DC/Tris 不变、自检 `qa-gate` 214/214 PASS（对 `qa_g3` 211/214，3 项 pairs 为 hairSpec 1→0 有意变化，需用 hairSpec=0 基线重定口径） | 衍生资产全部在 `assets/derived/` + gitignored `public/models/`，`apps/client` 默认 URL 与 `NEEKO_BASELINE_PROFILE` 默认不动；KTX2/去刻面/候选 Profile 均为独立文件，删除或回退 `?model=` 即恢复；`hairSpecScale` 可一键回 1.0；合成候选同属 `assets/derived/` + gitignored `public/models/`，删除即回退 |
| **G4 专用二次元 Shader** | ⏳ 条件触发 | 仅当 G3 证实现有 MToon + 贴图 + 法线不足时：Face Shadow Mask / Bang Shadow（刘海投影）→ 视需要 Face SDF 精校 → Hair Highlight 各向异性（TANGENT 或 Flow Map）→ Eye Shader（视差/角膜高光）→ 彩色描边/透眉 | 每项 shader 均有 A/B 与 16 例 QA 证据；不改坏基础 MToon 回退路径；性能不超预算 | 全部通过 `RenderingProfile` 开关或独立模块接入；关闭开关即回 G3 基线 |
| **G5 生产集成** | ⏳ 待 G4/G3 | 将验收过的渲染配置与资产集成回 `apps/client`；补齐生产角色行为（表情/LookAt/SpringBone/服装切换/语音）回归；资源释放与生命周期检查；`apps/client` 生产构建与关键页面实测 | `pnpm typecheck && pnpm test` 全绿；`apps/client` 浏览器实测（含语音/房间）无 console error；回退到旧 VRM/旧 Profile 可运行 | 集成改动限于薄适配与资产 URL；保留旧资产与旧 Profile；单提交 revert |
| **G6 引擎评估** | ⏳ 待 G5 | Three.js 最终优化版 vs Unity URP 同模型对照原型（同一 VRM、同一 16 例机位/灯光、相近灯光条件），输出技术选型报告 | 下表四维度量化评分 + 同机位截图对照；未达必要条件保持 Three.js | 评估原型独立目录，不影响生产链路 |

---

## 2. Agent 职责表 (`AGENT_TASK_BREAKDOWN`)

| 角色 / Agent | 核心职责 | 允许修改边界 | 必须交付的验证证据 |
| :--- | :--- | :--- | :--- |
| **Rendering Core Agent** | 维护 `packages/rendering-core`（Profile Schema、材质分类器、GLSL 补丁、后处理管线） | `packages/rendering-core/**` | `pnpm --filter @neeko/rendering-core typecheck` + 单测 + 架构不变量 |
| **VRM Adapter Agent** | 维护 `packages/vrm-adapter`（加载/规范化/KTX2/结构审计/释放） | `packages/vrm-adapter/**` | typecheck + 单测 + 16 例 QA 加载回归 |
| **Asset & Blender Agent** | `scripts/audit-vrm.mjs`、`scripts/blender/*.py`、衍生资产生成与 KTX2 瘦身；严禁覆盖母版 | `scripts/audit-vrm.mjs`、`scripts/blender/**`、`assets/derived/**`、`scripts/slim-neeko-vrm.mjs` | 审计 JSON、衍生文件 sha256/体积/显存、Blender 结构检查、hash 对比 |
| **Lab & QA Agent** | `apps/rendering-lab/**`（Material/Lighting Inspector、Before/After、姿态）、`scripts/rendering-lab/qa-capture.mjs`、`qa-analyze.py`、固定机位与 QA 基线 | `apps/rendering-lab/**`、`scripts/rendering-lab/**`、`docs/rendering/evidence/**` | Lab typecheck/build + 16 例 QA manifest（0 error）+ `metrics.md` + 机位/工具单测 |
| **Client Integration Agent** | `apps/client` 薄适配、生产集成回归、不变量守卫 | `apps/client/**`、`tests/architecture/invariants.test.ts` | client typecheck/build + 全仓 `pnpm test` + 浏览器实测记录 |
| **Docs & Evaluation Agent** | `docs/rendering/**` 文档同步、冲突/差距清单、Unity 评估记录 | `docs/rendering/**` | 五层交付文档 + 事实分级标注 + 证据链接 |

协作顺序：G3 每个实验 = Lab & QA 出 A/B 基线（23 例，`qa-capture.mjs`）→ Core/Asset 改一项 → 重采 + `qa-analyze.py` + `qa-gate.mjs` 对比 → Client 集成只在 G5。**单任务单目标**，禁止同 PR 捆绑重构与修 Bug。G2 已交付可复现工具链；G3 可直接开始，无需等待 Lab 再开发（Hair/Shadow 开关 Lab 可在 G3 实验过程中按需补充）。

---

## 3. Three.js vs Unity URP 同模型对照评估门禁 (`UNITY_MIGRATION_EVALUATION`)

### 3.1 原则（[推断] + [建议]）
不凭引擎理论能力决定迁移。只有用**同一份 G3/G4 治理后的 VRM 资产**，在 Three.js（`apps/rendering-lab`）与 Unity URP（lilToon / URP MToon / 自定义 HLSL）下运行同一 16 例 QA 矩阵与 3 组光照，并满足全部必要条件，才建议迁移。

| 维度 | Three.js 对照基线 | Unity URP 对照项 | 触发迁移的必要条件 |
| :--- | :--- | :--- | :--- |
| 1 视觉质量上限 | AgX + MToon 校准 + 可选桌面着色补丁 | Shader Graph/HLSL、原生阴影/后处理/描边/透眉 | 同模型 16 例盲评 URP 显著领先，且差距被证实为 WebGL2 硬瓶颈而非资产/贴图缺陷 |
| 2 性能与热控 | 浏览器 WebGL2；当前桌面 headless 92–118 FPS（中位 116；`eye_closeup` 92、`expr_blink` 112 为低值）、DC 61；移动端真机数据待测 | 原生 Metal/Vulkan | 开启全部必要特效后 Three.js 在目标真机无法稳定 ≥45 FPS 或持续热降频/超内存 |
| 3 研发部署成本 | 零原生打包，直接复用 React/Gateway/WS 栈 | 需 Mac/云构建、原生壳与语音桥接 | 视觉/性能收益足以覆盖跨端桥接、双栈维护 |
| 4 架构可逆性 | Profile v1.0 与资产管线独立于引擎 | 需复用同一 VRM 与 Profile 语义 | 即便迁移也保留 `rendering-core` Profile 语义与资产管线 |

### 3.2 当前判定
**暂不迁移**：G1 已证实当前差距主因是资产（PNG 体积/显存、烘焙刻面的 albedo、无 TANGENT/控制贴图、眼部未分层）与默认渲染配置，而非 Three.js 能力上限。按 G3 → G4 → 实测决定 G6 是否启动 Unity 对照原型。

---

## 4. G6 同模型实测收口（2026-12-15 [已核验]）

G6 已在隔离目录 `experiments/unity-urp-eval/` 完成 **Unity `6000.6.11f1` + URP `17.6.0` + `UniVRM v0.131.5`** 对照原型（加载 `neeko_g4_v1_png.vrm`，`1080×852` 共 13 组视角/扫光/表情截图），实测数据与四维评估详见 [`G6_UNITY_URP_EVALUATION.md`](./G6_UNITY_URP_EVALUATION.md)：

- **维持既有选型结论（不迁移 Unity）**：Three.js G4/G5 在 `FaceShadowMask` 刘海阴影（侧光扫脸变化幅度 `9.902` / `51.68%` vs Unity 原生 `MToon10` `4.504` / `23.53%`）、定制虹膜高光、KTX2 体积（`25.04 MiB` vs PNG `41.72 MiB`）与 React/WebSocket 零桥接成本上综合占优；Unity `4×MSAA + SMAA High`（`avgFrameMs = 1.071 ms`）留作离线 Lookdev 与未来原生端技术参考。
