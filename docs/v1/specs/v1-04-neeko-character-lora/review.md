# V1 Task 04 Neeko Character LoRA V1 - Independent Review

## 复核范围 / 依据

- **被复核文件**
  - `D:\Neeko-project\.trae\specs\v1-04-neeko-character-lora\spec.md`（134 行）
  - `D:\Neeko-project\.trae\specs\v1-04-neeko-character-lora\tasks.md`（59 行）
- **复核基线（已亲自打开核对，不采信作者口述）**
  - `D:\Neeko-project\.agents\skills\lean-issue-design\SKILL.md`
  - `D:\Neeko-project\docs\HANDOFF_V1_EXPERIENCE_AND_COLAB_20261218.md` §5（Task 04 素材 / 张数 / 单底模约束）
  - 资产与源码：`apps/client/public/models/vrm-manifest.json`、`neeko_v3.vrm`、`neeko_g4_v2.vrm`、`apps/client/public/neeko-assets/v3/`、`classic-v2/`、`sets.json`、`docs/ASSET_GUIDE.md`、`docs/IDEAS_BACKLOG.md`、本地母版 `D:\charakuru-2.0.0\neeko_v3_base\`、`.gitignore`
  - 既有样例：`.trae/specs/remote-closure-b1-b3/review.md`、`review-r3.md`、`.trae/specs/selfdev-coordinator-b5/review.md`
- **复核方式**：逐条核对 lean 规则与 §5 硬约束；实际清点目录、回读 manifest 哈希与文件名；未修改 spec.md / tasks.md 正文，未执行任何 git 写操作。

## Found Issues

### Blocker

无。

### Major

- **V04-MAJ-1（AC 范围错配：本机 P0 与 GPU 阶段验收混在同一 AC）** — `spec.md` AC-3（L109-114）与 `tasks.md` TR-4.1（L56）把两类不同阶段的产物写进同一条验收：
  - **本机 P0 可产出**：固定提示词 × 固定种子评测集、与训练集去重、一致性核对清单、回滚步骤（对应 Goals L11、NFR-4 L77「训练在 Colab/GPU 环境执行；本机仅做清单校验、配置冻结与评测归档」）。
  - **必须 GPU/Colab 阶段才能产出**：样本网格图、每张样本逐项通过/失败判定记录、失败样本原图归档（AC-3 Evidence L114；TR-4.1 L56「每张样本逐项有通过/失败判定记录」）。
  - 按当前写法，下一个会话在本机切片内无法闭环 AC-3：要么越界启动 GPU 训练/生图（违反 NFR-4 与 Non-Goals L17「不在本机 4C8G 环境跑训练」），要么验收证据缺失被记为未完成。
  - **建议**：把 AC-3 拆成两项——(a) P0 本机：评测集（≥4 提示词 × ≥3 种子）固定、训练/评测去重、一致性清单与回滚步骤落档；(b) 条件触发（GPU 阶段）：样本生成、逐项判定表与失败样本归档，触发条件为 v1 LoRA 权重在 Colab/GPU 产出。`tasks.md` Task 4 的 TR-4.1 同步拆分，本机只验收 (a)。
  - 依据：`spec.md:11`（P0 = 固定评测集与门禁）、`spec.md:17`（不在本机跑训练）、`spec.md:77`（NFR-4 本机仅做清单校验/配置冻结/评测归档）、`spec.md:109-114`（AC-3 样本与判定证据）、`tasks.md:51,56`。

### Minor

- **V04-MIN-1（素材类型与 schema 张力）** — `spec.md:59` manifest `sourceType` 含 `live2d_layer`，但清点 `apps/client/public/neeko-assets/v3/` 后，2D 素材绝大多数为局部部件贴图（`Eye_Iris_L/R`、`Arm_Forearm_L/R`、`Hair_Bang_*`、`Skirt_*` 等 57 个部件 PNG），与 P0 规范「单主体单视图」（`spec.md:61`）及 `view` 枚举（`front|three_quarter|side|back|face|expression|gaze|walk`，无局部特写条目）存在张力。`spec.md:87` Assumption 虽限制「v3 Live2D 露出层仅在面部/头发完整、背景干净时少量选用」，但校验器规则未把这条写死。建议在规范/校验器中明确：`live2d_layer` 条目必须通过单主体完整度检查，否则 V1 仅允许 `render` 来源；避免后续把局部部件贴图误纳入训练集。
  - 依据：`spec.md:34,59,61,87`；v3 目录清点结果（部件 PNG 清单见本次复核）。
- **V04-MIN-2（排除清单粒度）** — `spec.md:24` 要求排除 G7 与 Classic-v2「目录与相关贴图/预览」，但 `models/` 目录下 G7 相关贴图除 `neeko_g4_v2.vrm` 本体外，还有 `neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png` 等 mask/贴图。建议 `excludedSources[]`（`spec.md:59`）显式列出这些 G7 贴图文件名，而不仅是 vrm 本体目录，防止按路径前缀校验时漏网。
  - 依据：`spec.md:15,24,59`；`apps/client/public/models/` 目录清点（`neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png`、`neeko_face_sdf_g7.png` 等）。
- **V04-MIN-3（篇幅 / 记录项）** — `spec.md` 正文 2618 个汉字（`tasks.md` 883 字），略超 lean 模板「单张 Issue 正文 ≤ 2,000 字」的 Issue 正文指引。按 spec / tasks 拆分格式，内容为素材边界、manifest schema、配置字段与门禁清单，未发现注水或插件化抽象；建议交付时注明篇幅由来。
  - 依据：`SKILL.md` L15；字数统计见本次复核 PowerShell 读数。
- **V04-MIN-4（流程项 / 信息）** — `tasks.md` Task 4（L46-58）为评测准备、样本归档与回滚核对，属本切片收尾流程，不构成 Bug 捆绑或重构；与既有 B1-B3 / B5 复核任务体例一致。其中样本归档部分受 V04-MAJ-1 约束，本机只做准备。

## Lean 规则检查表

| # | 规则（SKILL.md） | 结论 | 证据 |
|---|---|---|---|
| 1 | 先找 1 行现网 Bug；不搬论文/重算力架构进 P0 | ✅ 适用通过 | 本切片是 LoRA 资料与门禁准备，非 Bug 修复；P0 不含训练框架代码、不引入训练运行时依赖（`spec.md:36,75`）；真人风/多形态衍生 LoRA 列入条件触发（`spec.md:47`）。 |
| 2 | 三层严格分拣：P0 / 进阶 / 条件触发；验收只列 P0 | ⚠️ 一处越界 | 分层文本正确：P0 为 manifest 溯源、数据集规范+校验、单底模配置模板、评测门禁+回滚（`spec.md:31-39`）；进阶为第二底模 A/B、表情姿态扩充、多服装、2D 回流、触发词挖掘（`spec.md:41-44`）；条件触发为其他画风/多形态衍生、Release 打包（`spec.md:46-48`）。但 AC-3 把 GPU 阶段验收混入本机 P0（见 V04-MAJ-1），属验收分层越界。 |
| 3 | 一 Issue/PR 只干一件事，严禁 Bug 捆绑大重构 | ✅ 通过 | 单目标 = v3 单角色 LoRA V1 资料与门禁（`spec.md:81`）；不改 3D VRM / Live2D 工程 / 客户端运行时，不接入客户端生成链路（`spec.md:17`）；只读引用清单（`spec.md:56-57`）。 |
| 4 | 验收可判真假：命令 / 阈值 / 证据 | ⚠️ 一处不可判 | AC-1 条数 20–30、路径+SHA-256+来源类型、排除清单、正反用例退出非 0（`spec.md:92-98`）可判；AC-2 单底模、checkpoint 名/版本/哈希、字段冻结可判（`spec.md:100-106`）；AC-4 目录清单 + `public/` 零改动 + 回滚步骤可判（`spec.md:116-122`）。AC-3 样本判定证据在本机不可判（V04-MAJ-1）。 |
| 5 | 防过度设计 / 防加戏红线 | ✅ 通过 | 不做多底模并行、不做插件化超参系统、配置模板只留 v1 必需字段（`spec.md:38`）；不做自动打标、人物检测/抠图流水线（`spec.md:36`）；不做 LoRA 融合、底模权重合并搜索、多服装/多角色 LoRA（`spec.md:16`）。 |
| 6 | 篇幅 / 结构 | ⚠️ 记录项 | 见 V04-MIN-3；结构完整（Overview / Goals / Non-Goals / 分层 / 接口边界 / FR / NFR / AC）。 |

## §5 硬约束逐条核对（HANDOFF 20261218 §5 L97）

| 硬约束 | 规格落地 | 资产复核 |
|---|---|---|
| 仅用 Neeko v3 默认形象，不混入 G7 / Classic-v2 | Non-Goals `spec.md:15`；P0 溯源 manifest `spec.md:32`；AC-1 `spec.md:96` 无条目指向 G7 / `classic-v2/`；校验器拒排除目录引用（`spec.md:67`、TR-2.1 `tasks.md:28`）；排除来源显式登记（`tasks.md:12`） | ✅ v3 为默认形象：`sets.json` `"default": "v3"`；`vrm-manifest.json` default `v3`；`neeko-assets/v3/` 与 `classic-v2/` 目录并存且被列为排除对象 |
| 20–30 张训练图 | `spec.md:32,61`；AC-1 条数区间 20–30（`spec.md:92-97`）；TR-1.1 `tasks.md:15` | ✅ 素材量可满足：母版 `tripo_final/renders/` 单视图 PNG 共 26 张（`01_front.png`…`26_walk_front.png`），`work/preview/` 另有 `final_*`/`model_*` 单视图若干；不足 20 张时暂停报告缺口、禁止越界补足（`spec.md:133`、`tasks.md:17`） |
| 首轮只选一套底模，优先 Illustrious XL 系 | P0 配置模板 `spec.md:37`；FR-2 单底模 + checkpoint 名/版本/SHA-256 记录位（`spec.md:68`）；AC-2 仅一套底模、无第二套并行配置（`spec.md:104-105`）；TR-3.1 `tasks.md:42`；Assumption `spec.md:86` 具体 checkpoint 训练前冻结并记哈希 | ✅ 边界表述为「单底模 + Illustrious XL 系」，未预设具体版本号；第二底模 A/B 列入进阶（`spec.md:42`） |

## 事实准确性核对（spec 引用 vs 仓库现状）

| spec 引用 | 复核结果 |
|---|---|
| 3D `apps/client/public/models/neeko_v3.vrm`，manifest sha256 `3dc4b0df…2197`，Release `assets-vrm-v3-20261218` | ✅ 一致（`vrm-manifest.json`：sha256 `3dc4b0df1e20bad…e7500e92197`，releaseTag `assets-vrm-v3-20261218`，bytes 24,569,324） |
| G7 `apps/client/public/models/neeko_g4_v2.vrm`（Devil Catgirl 黑红配色与角），sha256 `66f86519…bb1cd` | ✅ 一致（manifest：`66f865193a40791b…252508f7cb0b605bb1cd`，label `Neeko_Devil_Catgirl`，releaseTag `assets-vrm-g7-20261218`） |
| Classic-v2 `apps/client/public/neeko-assets/classic-v2/` | ✅ 目录存在（含 `assets/parts/` 59 部件 PNG + manifest/meshes） |
| 2D `apps/client/public/neeko-assets/v3/` | ✅ 目录存在（57 部件 PNG + `neeko_rig_manifest.json` / `neeko_studio_meshes.json`） |
| 本地母版 `D:\charakuru-2.0.0\neeko_v3_base\tripo_final\renders\01_front.png … 26_walk_front.png`、`previews/`、`work/preview/` | ✅ 一致：renders 26 张 PNG；`previews/` 为 9 张对照 sheet（`*_sheet.png` 等，符合「contact sheet 需切分」描述）；`work/preview/` 12 张（`final_*` / `model_*` / `noFace_*` / `noHair_*`） |
| 部分为多视图对照 sheet，需切分为单主体后方可入集；纹理贴图不是角色立绘 | ✅ 一致（`previews/*sheet*`；母版 `textures/` 与 v3 部件贴图均被规范排除，`spec.md:25,33,63`） |
| `docs/ASSET_GUIDE.md`：母版 `.blend` 与旧 Release 不改动；衍生候选经负责人确认后修正元数据 | ✅ 一致（ASSET_GUIDE L18-19、L162；本 LoRA 产物属本地实验资产、不进发布流程，`spec.md:26`） |
| 产物落 `/data/` 与 `.eval-results/`，均 gitignore | ✅ 一致（`.gitignore:18` `.eval-results/`；`.gitignore:29` `/data/`）；`data/lora/neeko-v3-v1/` 被 `/data/` 覆盖 |
| 排除条目：G7 文件名 `neeko_g4_v2.vrm` | ✅ models 目录实际文件名一致 |

## 可执行性评估

- 本机切片可直接开工的部分：清点 v3 母版渲染与 2D 素材 → 生成 manifest（路径 + SHA-256 + 来源类型 + 视角/服装标签）→ 校验脚本（张数区间、来源合法、哈希存在、禁用词、枚举合法）→ 单底模配置模板（字段位 + 冻结记录位）→ 评测集（提示词 × 种子）与回滚步骤。任务依赖 Task 1 → 2 → 3 → 4（`tasks.md:8,22,35,49`），拆分单目标、可验证。
- 不可在本机闭环的部分：LoRA 权重训练、样本生成与逐项判定（V04-MAJ-1），需在规格拆分后归入 GPU/Colab 阶段验收。
- 落地前建议先修 MAJ-1（拆 AC-3 / TR-4.1）；MIN-1/MIN-2 在校验器规则中补死即可，不阻塞开工。

## 结论

**PASS WITH ISSUES**

- 无 Blocker；§5 三项素材约束（仅 v3 形象、20–30 张、首轮单底模优先 Illustrious XL 系）在规格与资产清点上全部落实；三层分拣、单目标、防加戏红线总体符合 lean 规则。
- 必须修复：**V04-MAJ-1** —— AC-3 / TR-4.1 拆分本机 P0 准备项与 GPU 阶段样本判定项，避免下一阶段越界跑训练或验收证据缺失。
- 建议修复（Minor）：MIN-1 明确 live2d_layer 单主体准入规则；MIN-2 排除清单显式列入 G7 mask 贴图；MIN-3 篇幅说明；MIN-4 流程项记录。

## 第二轮复核（r2）

- **复核方式**：重读修订后 `spec.md`（149 行）/ `tasks.md`（59 行），逐条核对 r1 findings 关闭状态；清点 `apps/client/public/models/` 下全部 G7 文件、回读 v3/G7 manifest 哈希；未改动 spec/tasks，未执行 git 操作。

### Finding 关闭状态

| Finding | 级别 | r2 状态 | 证据 |
|---|---|---|---|
| V04-MAJ-1 AC-3/TR-4.1 本机 P0 与 GPU 阶段验收混层 | Major | **Closed** | 验收分层已拆开：① AC-3（`spec.md:114-120`）改为「评测集、门禁清单与回滚步骤在本机冻结落档（本机 P0）」，明确「本 AC 不要求样本图或逐项判定记录」；② 新增 AC-6（`spec.md:138-145`）为条件触发 GPU/Colab 阶段验收，含样本网格、逐项判定、失败样本归档；③ FR-3/FR-4 标注「本机 P0」（L71-72），FR-6 标注「条件触发 · GPU/Colab 阶段，非本机 P0」（L74）；④ tasks 侧 TR-4.1 为本机项（`tasks.md:56`），TR-4.3 为条件触发 GPU 项（`tasks.md:58`）并对应 AC-6。Goals（L11）、P0-4（L39）、Non-Goals（L17-18）、NFR-4（L80）、AC-4（L126）引用一致，未发现残留混层。 |
| V04-MIN-1 live2d_layer 准入规则未写死 | Minor | **Closed** | `spec.md:63` 训练图规范写死准入条件（完整面部/头发、背景干净、单主体；眼/手臂/刘海/裙子等局部部件一律排除；不满足则 v1 仅允许 `render`/`preview`）；校验器按此拒绝不合格 `live2d_layer`；FR-1（L69）、AC-1（L103）、TR-2.1（`tasks.md:28`）同步覆盖。 |
| V04-MIN-2 排除清单粒度 | Minor | **Closed** | `spec.md:24,60` 显式列出 `neeko_g4_v2.vrm`、`neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png`，并以 `g4_*` / `*_g7*` 模式覆盖同目录其余 G7 mask/SDF/阴影贴图；`classic-v2/` 整目录排除。复核 models 目录：G7 文件恰为上述 3 个（`neeko_g4_v2.vrm`、`neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png`），清单与模式全覆盖。 |
| V04-MIN-3 篇幅说明 | Minor | **Closed** | `spec.md:87` Constraints 新增「篇幅说明」，明确按 `.trae/specs` 格式编写、无注水或插件化抽象。 |
| V04-MIN-4 流程项记录 | Info | **Closed（无需动作）** | Task 4 为本机评测准备与回滚核对流程步骤；样本归档部分已归入 GPU 阶段 TR-4.3，未构成捆绑。 |

### 新发现问题

- **Blocker**：无。
- **Major**：无。
- **V04-MIN-5（Minor，残留时点歧义，建议措辞对齐）** — AC-2（`spec.md:106-112`）的 Evidence 项「冻结后配置文件、底模哈希记录」属训练前动作；按 P0-3（L37）与 TR-3.1（`tasks.md:42`），本机 P0 只交付含字段位的配置模板与单底模/触发词校验，超参与底模具体哈希在训练前冻结回写（Assumption L90、Task3 Notes `tasks.md:44`）。NFR-4（L80）把「配置冻结」列为本机动作，与 Task3 Notes「GPU 环境冻结后回写」存在轻微措辞张力。建议在 AC-2/FR-2 注明：模板字段齐全与单底模为本机 P0 证据；取值与 checkpoint 哈希冻结记录为训练前（GPU 阶段前）动作，避免把训练侧产物当本机验收证据。不阻塞开工。

### 一致性复核

- 三层分拣未变：P0（manifest 溯源、规范+校验、配置模板、门禁准备+回滚）；进阶（第二底模 A/B、表情姿态扩充、多服装、2D 回流、触发词挖掘）；条件触发（其他画风/多形态衍生、Release 打包）。AC-6 归入条件触发 GPU 阶段，未越层进 P0。
- §5 硬约束复核：仅 v3 形象（`sets.json`/manifest default v3，G7 与 classic-v2 列入排除清单）、20–30 张（母版 renders 26 张单视图 PNG，不足时暂停补缺口）、首轮单底模 Illustrious XL 系——均保持。
- 未发现新增前后矛盾：FR-5 产物清单（L73）与 AC-4 目录约定（L126）一致；`.eval-results/` 与 `/data/` gitignore 覆盖（`.gitignore:18,29`）；v3/G7 哈希与 `vrm-manifest.json` 一致。

### r2 结论

**PASS WITH ISSUES**

- r1 Major（V04-MAJ-1）已关闭，MIN-1/2/3 均关闭；无新增 Blocker/Major。
- 剩余仅 1 条 Minor（V04-MIN-5）：AC-2 冻结时点证据口径建议对齐，属措辞澄清，不阻塞本机切片开工。

## 第三轮复核（r3）

- **复核方式**：重读修订后 `spec.md`（149 行）/ `tasks.md`（59 行），核对 V04-MIN-5 关闭状态；重点交叉 AC-2 / NFR-1 / NFR-4 / FR-2 / P0-3 / Goals 与 tasks Task3 Description、TR-3.1、Notes 的本机 P0 口径一致性；未改动 spec/tasks，未执行 git 操作。

### Finding 关闭状态

| Finding | 级别 | r3 状态 | 证据 |
|---|---|---|---|
| V04-MIN-5 AC-2 冻结时点证据口径歧义 | Minor | **Closed** | 口径已全链路对齐为「本机 P0 交付模板字段位/边界/触发词；具体超参与 checkpoint 哈希为训练前（GPU 阶段前）冻结动作，不计本机 P0 证据」：<br>• Goals L10：字段位齐全，具体取值训练前在 GPU 环境冻结；<br>• P0-3（`spec.md:37`）：本机 P0，超参字段位预留，取值待训练前冻结；<br>• FR-2（L70）：标注「本机 P0」，明确取值与哈希不在本机 P0 证据内；<br>• NFR-1（L77）：冻结配置/哈希记录在训练前/GPU 阶段产出，不在本机 P0 证据内；<br>• NFR-4（L80）：本机仅做清单校验、配置模板与字段位预留、评测准备与归档；超参与哈希训练前于 GPU 冻结回写，不在本机生成；<br>• AC-2（L106-113）：标题标注「本机 P0」，Then 为本机字段/边界校验，单设「训练前动作（非本机 P0 证据）」段，Evidence 明确冻结后配置文件与底模哈希记录不在本机证据内；<br>• tasks Task3 Description（L37）、TR-3.1（L42）、Notes（L44）同步：本机只交付字段位与边界声明，取值/哈希冻结不在本机验收证据内。 |

### 一致性复核（未发现新矛盾）

- AC-2 Pass Condition（L112）仅要求模板 schema 校验通过、无第二套底模并行配置、触发词禁用词检查通过，均可本机判定，与 TR-3.1（`tasks.md:42`）一致。
- Assumption（`spec.md:90`）「checkpoint 版本在 GPU 训练前冻结并记入配置」与 AC-2「训练前动作」口径一致，未把训练前产物回写为本机交付。
- NFR-1 可复现性表述以「训练前冻结后」为前提，记录产物归属训练前/GPU 阶段，与 FR-2 / AC-2 无冲突。
- FR-5 产物清单（L73）与 AC-4 目录约定（L127）仍为目录归属契约，未把 GPU 阶段产物当成本机 P0 验收项；AC-6 条件触发分层保持不变。
- §5 硬约束保持：仅 v3 形象、20–30 张、首轮单底模 Illustrious XL 系；G7/Classic-v2 排除清单与 r2 复核一致。

### 新发现问题

- **Blocker**：无。
- **Major**：无。
- **Minor**：无。

### r3 结论

**PASS**

r1 Major 与全部 Minor 均已关闭，无新增 Blocker/Major/Minor；规格口径自洽，可直接进入实施。
