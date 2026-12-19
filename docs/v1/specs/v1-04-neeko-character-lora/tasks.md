# V1 Task 04 Neeko Character LoRA V1 - 实施计划

> 边界：本切片只产出数据集规范、manifest、配置模板、评测门禁与回滚方案；训练在 Colab/GPU 环境执行，本机 4C8G 不跑训练。仓库内不存权重/大图，不执行 git 操作，不改客户端 `public/` 与业务代码。

## Task 1: v3 素材清点与训练图筛选（20–30 张）
- **Status**: `pending`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 清点 v3 可用来源：`D:\charakuru-2.0.0\neeko_v3_base\tripo_final\renders\*.png`、`previews/`、`work/preview/`、`apps/client/public/neeko-assets/v3/` 露出层；纹理贴图、多视图 sheet 原图、UI/水印/文字图排除。
  - 按正面/四分之三/侧面/背面/面部/表情/视线/步态覆盖选 20–30 张；多视图 sheet 切分为单主体后再入集；每张记录来源路径、SHA-256、分辨率、视角、服装、选择理由。
  - 以 `scripts/lora/neeko-v3-v1-manifest.template.json` 为 schema 生成实际 manifest 到 `data/lora/neeko-v3-v1/manifest.json`；显式登记排除来源：G7 `apps/client/public/models/neeko_g4_v2.vrm`、`neeko_g4_face_shadow_mask.png`、`neeko_face_sdf_g7.png`（及 `g4_*` / `*_g7*` mask/SDF/阴影贴图）、`apps/client/public/neeko-assets/classic-v2/`。
- **Acceptance Criteria Addressed**: AC-1, AC-5
- **Test Requirements**:
  - `rule` TR-1.1: manifest 条数 20–30；每条路径可访问、SHA-256 可复算；无排除目录/排除贴图引用。
  - `rule` TR-1.2: 覆盖视角/表情分布有记录；同类重复视图不超过清单约定比例（避免发型/服装单视角过拟合）。
- **Notes**: 素材不足时暂停报告缺口，禁止用 G7/Classic-v2 或非授权素材补足。

## Task 2: 数据集规范与校验脚本
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 落地 `scripts/validate-neeko-lora-dataset.ts`，导出 `validateNeekoLoraDataset()`：校验张数区间、schema 字段、哈希存在、来源不在排除清单（含 G7 mask/SDF 贴图与 `g4_*`/`*_g7*` 模式）、标签不含禁用角色名（G7/devil/classic-v2 等）、视角/服装枚举合法、`live2d_layer` 单主体完整度准入。
  - 固化数据集规范：分辨率与裁切、单主体、背景处理、去重、caption 触发词规则、`live2d_layer` 准入条件；写入 manifest 同级说明或脚本注释，供第二批素材复用。
- **Acceptance Criteria Addressed**: AC-1, AC-5
- **Test Requirements**:
  - `rule` TR-2.1: 校验器正向通过冻结 manifest；反向用例覆盖：张数 <20 / >30、引用 G7 vrm/mask/classic-v2 路径、缺哈希、标签含禁用词、非法视角、不合格 `live2d_layer`（局部部件贴图），均拒绝且退出非 0。
  - `rule` TR-2.2: 脚本不引入训练框架依赖；不读取凭证、不触达公网。
- **Notes**: 不做自动打标、抠图或人物检测流水线；图像预处理仅记录规范，不在本切片实现。

## Task 3: 单底模训练配置模板与产物目录约定
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 新建 `scripts/lora/neeko-v3-v1-config.template.json`：底模（Illustrious XL 系，checkpoint 名/版本/SHA-256 记录位）、rank、alpha、学习率、batch、repeat/epoch、唯一触发词、输出目录、评测提示词与种子位；超参取值与底模具体哈希待训练前在 GPU 环境冻结回写，本机只交付字段位与边界声明。
  - 约定产物目录：权重/触发词表落 `data/lora/neeko-v3-v1/`；样本图/日志/报告落 `.eval-results/neeko-lora-v1/`；两处均已 gitignore，不入 Git。
  - 配置中显式声明：本轮仅一套底模，不并行第二底模；触发词不含其他角色名。
- **Acceptance Criteria Addressed**: AC-2, AC-4, AC-5
- **Test Requirements**:
  - `rule` TR-3.1（本机 P0）: 配置模板通过 schema 校验；底模字段唯一，无第二套底模配置；触发词字段存在且禁用词检查通过。具体取值与 checkpoint 哈希冻结属训练前动作，不在本机验收证据内。
  - `rule` TR-3.2: 产物路径与既有 gitignore 命中核对一致；模板不含真实权重下载 URL 或密钥。
- **Notes**: 超参具体取值与底模哈希在 GPU 环境冻结后回写配置并记录；本机不安装训练依赖，不生成冻结后配置。

## Task 4: 本机评测门禁准备与回滚核对
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 冻结评测集：≥4 提示词 × ≥3 种子，定义与训练集去重的核对方法；本机不生成样本图、不跑模型推理。
  - 落地一致性核对清单：发色、瞳色、猫耳、服装、面部轮廓对照 v3 参考图；出现 G7 角/黑红配色或 Classic-v2 面部即判失败，整组不通过（判定记录在 GPU 阶段产出，见 TR-4.3）。
  - 核对产物目录约定与回滚步骤：删除 `data/lora/neeko-v3-v1/` 与 `.eval-results/neeko-lora-v1/` 即恢复原状；确认 `apps/client/public/` 零改动。
- **Acceptance Criteria Addressed**: AC-3, AC-4, AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 评测提示词/种子固定且训练/评测去重方法落档；一致性清单与回滚步骤可查；本任务不要求样本图或逐项判定记录。
  - `rule` TR-4.2: 回滚步骤可执行描述完整；`git status --short` 显示客户端 public 与业务源码零改动；产物均在 gitignore 目录内。
  - `rule` TR-4.3（条件触发 · GPU/Colab 阶段，非本机 P0）: v1 LoRA 权重在 GPU 产出后，按冻结评测集生成样本网格、逐项出具通过/失败判定，失败样本原图归档 `.eval-results/neeko-lora-v1/samples/`；对应 AC-6，本机切片不闭环此项。
- **Notes**: 门禁失败时保留原始样本与判定记录，不放宽清单或替换来源；第二底模对比、多服装 LoRA、Live2D 回流均属进阶/条件触发项。
