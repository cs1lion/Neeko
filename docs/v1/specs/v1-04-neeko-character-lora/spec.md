# V1 Task 04 Neeko Character LoRA V1 - 需求规格

## Overview
- **Summary**: 为 Neeko v3 默认形象产出一套可复现的 Character LoRA V1：仅使用 v3 形象素材、精选 20–30 张训练图、首轮锁定一套 Illustrious XL 系底模；在仓库内落地数据集规范、筛选 manifest、训练配置模板、评测门禁与回滚方案。
- **Purpose**: 先把角色形象边界、素材溯源、评测口径和回滚路径钉死，再上 GPU 训练；避免混入 G7/Classic-v2 特征、避免多底模并行试错和权重残留。
- **Target Users**: 后续在 Colab/GPU 环境执行 LoRA 训练的操作者、角色资产审查者、客户端资产维护者。

## Goals
- 冻结一份 20–30 张、全部可溯源到 Neeko v3 默认形象的训练图清单（manifest + SHA-256 + 标签）。
- 明确单底模（Illustrious XL 系）训练配置模板：rank/alpha/学习率/步数/批次/触发词/输出目录字段位齐全；具体取值训练前在 GPU 环境冻结。
- 在本机冻结评测集（提示词 + 种子）与一致性门禁清单：v3 发色/瞳色/猫耳/服装/面部一致；出现 G7 或 Classic-v2 特征即判失败（样本生成与判定在 GPU 阶段验收，见 AC-6）。
- 产出物全部落独立 gitignored 目录，客户端 `public/` 零改动；回滚 = 删除独立目录即可恢复。

## Non-Goals
- 不混入 G7（`neeko_g4_v2.vrm` / Devil Catgirl 黑红配色与角）与 Classic-v2（`neeko-assets/classic-v2/`）任何素材、配色或面部特征。
- 首轮不试第二套底模；不做 LoRA 间融合、底模权重合并搜索、多服装/多角色 LoRA。
- 不修改 3D VRM、Live2D 工程或客户端运行时；不把 LoRA 接入客户端生成链路。
- 不在本机 4C8G 环境跑训练；仓库内不存放训练权重与大图（产物落 `/data/` 或 `.eval-results/`，已 gitignore）。
- 不自动上传 Release、不发布模型分享页；不生成授权范围外的商用素材。
- 不 commit/push/checkout/worktree；不改本规格之外的业务代码与既有 specs。

## Background & Context
- v3 默认形象资产：3D `apps/client/public/models/neeko_v3.vrm`（manifest sha256 `3dc4b0df…2197`，Release `assets-vrm-v3-20261218`）；2D `apps/client/public/neeko-assets/v3/`；本地母版渲染 `D:\charakuru-2.0.0\neeko_v3_base\tripo_final\renders\01_front.png … 26_walk_front.png`、`previews/`、`work/preview/`。
- 必须排除的形象：G7 `apps/client/public/models/neeko_g4_v2.vrm`（Devil Catgirl，sha256 `66f86519…bb1cd`）及其 mask/贴图 `neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png`（含任何 `g4_*` / `*_g7*` mask、SDF、阴影贴图）；Classic-v2 `apps/client/public/neeko-assets/classic-v2/`。以上目录与相关贴图/预览一律不得进入训练集。
- 训练素材现状：v3 母版渲染含正面/四分之三/侧面/背面/面部/表情/口型/视线/步态等单视图 PNG；部分为多视图对照 sheet（contact sheet），需切分为单主体后方可入集；纹理贴图（`textures/*.png`）不是角色立绘，不作为训练图。
- 既有资产纪律见 `docs/ASSET_GUIDE.md`：母版 `.blend` 与旧 Release 不改动；衍生发布候选经负责人确认后再修正元数据。本 LoRA 产物属本地实验资产，不进入发布流程。
- 本机 `.gitignore` 已覆盖 `/data/` 与 `.eval-results/`；训练权重、样本对比图、日志均落此两处，不入 Git。

## 分层分拣（P0 必做 / 进阶预留 / 条件触发）

### P0 必做
1. **v3 训练图筛选与溯源 manifest**（20–30 张）
   - *防加戏红线*：不扩充多角色、多服装、多套配色；不使用纹理贴图、UI 截图、带水印/文字的对照 sheet 原图。
   - *接口预留*：manifest 预留 `sourceType: render | live2d_layer | preview`、`tags[]`、`excludedSources[]` 字段，供后续第二批素材复用同一 schema。
2. **数据集规范与校验**：分辨率/构图/去重/切图/标签/触发词规范；脚本校验张数区间、来源合法、哈希存在、无排除目录引用、标签不含其他角色名；`live2d_layer` 单主体完整度准入规则写死（见「训练图规范」）。
   - *防加戏红线*：不做自动打标、不做人物检测/抠图流水线；不引入图像训练框架代码进仓库源码树。
3. **单底模训练配置模板与输出目录约定（本机 P0）**：Illustrious XL 系边界与 checkpoint 版本/哈希记录位；v1 超参字段位预留（取值待训练前冻结）；唯一角色触发词；产物落独立目录。
   - *防加戏红线*：不做多底模并行、不做插件化超参系统；配置模板只保留 v1 必需字段。
4. **评测门禁准备与回滚方案（本机 P0）**：固定提示词+种子评测集、训练/评测去重方法、一致性核对清单；产物目录约定与「删目录即回滚」核对步骤。样本网格生成与逐项判定属条件触发 GPU 阶段（AC-6）。

### 进阶规格（保留设计，暂不阻塞本切片）
- 第二底模 A/B 对比（如 SDXL 原生/Pony 系）与 LoRA 融合权重搜索；待 v1 通过门禁后单独立项。
- 表情/姿态覆盖扩充、多服装 LoRA、2D 立绘回流 Live2D 生产管线。
- 触发词自动挖掘与标签清洗自动化。

### 条件触发，暂不排期
- 真人风/其他画风 LoRA、角色多形态（G7/经典）衍生 LoRA：触发条件为 v3 单一形象 LoRA 上线使用且有明确衍生需求；当前明确不做，避免形象污染。
- 模型分享页/Release 打包：触发条件为负责人书面确认授权范围后另行流程；本切片不触碰。

## 接口与文件边界
- **新增（本切片唯一写入面，位于 `.trae/specs/v1-04-neeko-character-lora/` 与下列仓库内规范文件）**
  - `scripts/lora/neeko-v3-v1-manifest.template.json`：训练图清单模板（schema、字段枚举、排除来源占位，入仓）；实际 manifest 复制到 `data/lora/neeko-v3-v1/manifest.json`（`/data/` 已 gitignore，大图/权重不入库）。
  - `scripts/validate-neeko-lora-dataset.ts`：导出 `validateNeekoLoraDataset()`，按 spec 校验 manifest。
  - `scripts/lora/neeko-v3-v1-config.template.json`：训练配置模板（底模、超参、触发词、输出路径、评测种子位）。
  - `.eval-results/neeko-lora-v1/`：评测样本对比图（GPU 阶段产物，见 AC-6）、报告、训练日志归档（gitignore）。
- **只读引用，不得修改**
  - `apps/client/public/models/`、`apps/client/public/neeko-assets/`、`D:\charakuru-2.0.0\neeko_v3_base\` 母版素材、`docs/ASSET_GUIDE.md`。
- **manifest 条目 schema**
  - `imageId: string`（唯一）；`sourcePath: string`（仓库相对路径或本地母版绝对路径）；`sha256: string`；`sourceType: render | live2d_layer | preview`；`resolution: {w, h}`；`tags: string[]`；`view: front | three_quarter | side | back | face | expression | gaze | walk`；`outfit: string`；`selectionReason: string`；`excludedSources: string[]`（G7/Classic-v2 路径清单，全表共享，须显式列出文件名，见下）。
  - `excludedSources[]` 必须显式列出：`apps/client/public/models/neeko_g4_v2.vrm`、`apps/client/public/models/neeko_g4_face_shadow_mask.png`、`apps/client/public/models/neeko_face_sdf_g7.png`，并以 `g4_*` / `*_g7*` 模式覆盖同目录其余 G7 mask/SDF/阴影贴图；`apps/client/public/neeko-assets/classic-v2/` 整目录。
- **训练图规范（P0 硬性）**
  - 张数 20–30；全部来自 v3 素材；单主体单视图；多视图 sheet 必须先切分为单主体。
  - `live2d_layer` 准入：仅当图层呈现完整面部或完整头发、背景干净、单主体时方可选用；眼睛/手臂/刘海/裙子等局部部件贴图一律排除。不满足该准入时，v1 训练集仅允许 `render` / `preview` 来源；校验器按此规则拒绝不合格的 `live2d_layer` 条目。
  - 不放大超过源分辨率；肖像/全身构图按 Illustrious XL 常用尺寸（如 832×1216 或 1024×1024）等比裁切；纯色/中性背景优先。
  - 排除：水印/文字/UI、肢体重复或截断、纹理贴图、布料/眼睛局部贴图、G7 mask/SDF/阴影贴图、含 G7 角/黑红配色或 Classic-v2 面部的任何图像。
  - 标签：唯一角色触发词（如 `neeko_v3`）+ 视角/表情/服装标签；caption 中不得出现其他角色名、底模角色名或 G7/classic 字样。

## Functional Requirements
- **FR-1**: manifest 列出 20–30 张训练图，逐条可溯源（路径 + SHA-256 + 来源类型）；校验器拒绝张数越界、来源指向排除目录（含 G7 mask/SDF 贴图）、哈希缺失、标签含禁用词、不合格 `live2d_layer` 条目。
- **FR-2（本机 P0）**: 交付单底模配置模板：锁定 Illustrious XL 系边界，预留 checkpoint 名称/版本/SHA-256 记录位；rank、alpha、学习率、batch、repeat/epoch、触发词、评测提示词与种子字段齐全；模板内声明仅一套底模、触发词唯一且不含禁用词。具体超参取值与 checkpoint 哈希为训练前（GPU 阶段前）冻结动作，不在本机 P0 证据内。
- **FR-3（本机 P0）**: 冻结评测集：固定提示词 × 固定种子（至少 4 提示词 × 3 种子），定义评测/训练集去重核对方法；落地一致性核对清单（发色、瞳色、猫耳、服装、面部轮廓对照 v3 参考图）与回滚步骤。本机不生成样本图、不跑模型推理。
- **FR-4（本机 P0）**: 一致性门禁清单作为后续判定依据落档：出现 G7 角/黑红配色或 Classic-v2 面部特征即判失败，整组不通过；清单不要求本机产出判定记录。
- **FR-5**: 产物清单明确：LoRA 权重（`.safetensors`）、触发词表、manifest、训练日志、底模记录；全部位于独立目录；客户端 `public/` 零改动。
- **FR-6（条件触发 · GPU/Colab 阶段，非本机 P0）**: 触发条件为 v1 LoRA 权重在 Colab/GPU 产出后，按冻结评测集生成样本网格、逐项通过/失败判定并归档失败样本原图；见 AC-6。

## Non-Functional Requirements
- **NFR-1**: 可复现：训练前冻结后，同 manifest + 同底模 + 同配置 + 同种子可复跑；冻结配置与 manifest 记录实际使用的底模哈希与超参（该记录在训练前/GPU 阶段产出，不在本机 P0 证据内）。
- **NFR-2**: 仓库内不存放权重、大图、训练日志；脚本与模板不引入训练框架运行时依赖到 `apps/` / `packages/` 生产链路。
- **NFR-3**: 不得为通过门禁而替换训练图来源、放宽一致性清单或混入 G7/Classic-v2 素材；门禁失败保留原始样本与记录。
- **NFR-4**: 训练在 Colab/GPU 环境执行；本机仅做清单校验、配置模板与字段位预留、评测准备与归档，不要求 GPU 依赖；超参与底模具体哈希在训练前于 GPU 环境冻结回写，不在本机生成。

## Constraints
- **Technical**: 校验脚本沿用 `scripts/validate-*.ts` 与既有 tsx/Vitest 约定；产物路径遵守既有 gitignore 约定。
- **Business**: 本切片单目标 = v3 单角色 LoRA V1 资料与门禁；不捆绑其他角色、3D 资产或客户端链路改动。
- **Dependencies**: 依赖 v3 母版渲染与 2D v3 素材可读；若母版路径变更，manifest 与校验器同步更新。
- **Delivery**: 仅写上述新增文件；不执行 git 操作；不发布 Release。
- **篇幅说明**: 本 spec/tasks 按仓库既有 `.trae/specs` 交付格式编写（素材边界、manifest schema、配置字段、门禁清单可追溯），正文略超 lean 模板「单张 Issue 正文 ≤ 2,000 字」的 Issue 正文指引；内容无注水或插件化抽象，篇幅由可追溯条目构成。

## Assumptions
- Illustrious XL 系底模的具体 checkpoint 版本在 GPU 训练前按可用性冻结，并把哈希记入配置；本规格只锁定「单底模 + Illustrious XL 系」边界，不预设具体版本号。
- v1 训练图以母版 3D 渲染为主；`live2d_layer` 仅在完整面部/头发、背景干净、单主体的准入条件下少量选用，不满足准入即不用 2D 图层；具体取舍由 manifest `selectionReason` 记录。
- LoRA 产出用于后续 2D 角色参考/立绘生成；是否回流 Live2D 属进阶项，不在本切片验收内。

## Acceptance Criteria

> AC-1…AC-5 为本机 P0 验收；AC-6 为条件触发 GPU/Colab 阶段验收，不计入本机 P0，触发条件见该条。

### AC-1: 训练集 20–30 张且全部溯源到 v3
- **Type**: `rule`
- **Given**: 初筛 v3 母版渲染与 2D v3 素材。
- **When**: 生成 manifest 并运行校验器。
- **Then**: 条数在 20–30；每条含路径、SHA-256、来源类型、视角/服装标签；无任何条目指向 G7（`neeko_g4_v2.vrm` 及其 mask/SDF/阴影贴图）或 `classic-v2/` 目录；`excludedSources` 清单显式列出上述文件名与目录。
- **Pass Condition**: 校验器退出 0；反向用例（引用 G7 vrm/mask、classic-v2 路径、张数越界、哈希缺失、标签含禁用角色名、不合格 `live2d_layer`）均被拒绝。
- **Evidence**: manifest 条目计数、SHA-256 记录、校验器正反用例输出、排除清单。

### AC-2: 单底模配置模板与触发词校验通过（本机 P0）
- **Type**: `rule`
- **Given**: 配置模板与 manifest。
- **When**: 本机准备阶段校验模板字段与边界。
- **Then（本机 P0）**: 模板锁定 Illustrious XL 系且仅一套底模；checkpoint 名称/版本/SHA-256 记录位存在；rank、alpha、学习率、batch、repeat/epoch、触发词、评测提示词与种子字段齐全；触发词唯一、不含其他角色名或 G7/classic 字样。
- **训练前动作（非本机 P0 证据）**: 具体超参取值与 checkpoint 哈希在 GPU 训练前冻结回写配置并记录；该步产物不计入本机切片验收。
- **Pass Condition**: 模板通过 schema/校验器检查；不存在第二套底模并行配置；触发词禁用词检查通过。
- **Evidence（本机 P0）**: 模板字段清单、单底模声明、触发词表；冻结后配置文件与底模哈希记录为训练前产物，不在本机证据内。

### AC-3: 评测集、门禁清单与回滚步骤在本机冻结落档（本机 P0）
- **Type**: `rule`
- **Given**: 本机准备阶段，尚无 LoRA 权重。
- **When**: 编写评测集、一致性门禁清单与回滚步骤。
- **Then**: 评测集固定 ≥4 提示词 × ≥3 种子；定义训练/评测集去重核对方法；一致性核对清单覆盖发色、瞳色、猫耳、服装、面部轮廓对照 v3 参考图；回滚步骤落档；本机不生成样本图、不跑模型推理。
- **Pass Condition**: 评测集条目、去重核对方法、门禁清单、回滚步骤在配置模板/manifest 同级文档中可查；本 AC 不要求样本图或逐项判定记录。
- **Evidence**: 评测集提示词/种子条目、训练/评测去重核对记录、一致性清单文档、回滚步骤记录。

### AC-4: 产出物清单与回滚可执行
- **Type**: `rule`
- **Given**: 完成态。
- **When**: 核对产物目录与客户端资产。
- **Then**: 权重、触发词表、manifest、训练日志、底模记录约定落 `data/lora/neeko-v3-v1/`；样本图/判定记录（GPU 阶段产物，见 AC-6）约定落 `.eval-results/neeko-lora-v1/`；`apps/client/public/` 零改动；回滚步骤为删除上述两个独立目录，删除后仓库与客户端资产恢复原状。
- **Pass Condition**: 目录清单与 spec 一致；`git status` 显示客户端 public 与业务源码零改动；回滚步骤写入 manifest 或规格附件。
- **Evidence**: 产物目录树、`git status --short` 摘录、回滚步骤记录。

### AC-5: 交付边界与环境约束
- **Type**: `rule`
- **Given**: 完成态工作树。
- **When**: 核对写入文件与执行环境。
- **Then**: 仓库内仅含 manifest 模板、校验脚本、配置模板与本规格文档；无权重/大图入库；本机未执行训练；无 git 操作、无 Release 上传。
- **Pass Condition**: 文件清单与 spec「接口与文件边界」一致；`/data/` 与 `.eval-results/` 产物未被 Git 追踪。
- **Evidence**: 新增文件清单、gitignore 命中核对、产物位置记录。

### AC-6: 样本生成与逐项判定（条件触发 · GPU/Colab 阶段，不计入本机 P0）
- **Type**: `rule`
- **Trigger**: v1 LoRA 权重在 Colab/GPU 环境产出后，方进入本验收；本机切片不闭环此项。
- **Given**: 已产出的 LoRA 权重 + 本机冻结的评测集与一致性清单。
- **When**: GPU 阶段按固定提示词 × 固定种子生成样本网格，并对照 v3 参考图逐项核对。
- **Then**: 每张样本按发色/瞳色/猫耳/服装/面部轮廓清单出具通过/失败判定；任一出现 G7 角/黑红配色或 Classic-v2 面部即判失败；失败样本原图与标记归档 `.eval-results/neeko-lora-v1/samples/`；不通过时不产出「合格 LoRA」结论。
- **Pass Condition**: 逐项判定表与失败样本归档落盘；判定口径与本机冻结清单一致；评测图与训练集无重叠复核通过。
- **Evidence**: 样本网格图、逐项判定表、失败样本归档、训练/评测集去重复核记录。

## Open Questions
- 无。若 GPU 环境可用底模不止一套 Illustrious XL  checkpoint，按「单底模」边界任选一套冻结并记录哈希；第二套对比属进阶项，不在本轮排期。若 v3 素材数量不足 20 张可用单视图，暂停并报告缺口，不用 G7/Classic-v2 或非授权素材补足。
