# Neeko VRM 1.0 Blender 精修改造指令清单（二游大厂标准）

> 目标：将当前 `apps/client/public/models/neeko.vrm`（Tripo 生成素体）在 **Blender 4.x + VRM Add-on for Blender** 中升级为符合 2026 二游客户端标准的高精 VRM 1.0 角色资产，直接替换 `apps/client/public/models/neeko.vrm` 即可被 `@neeko/client` 渲染管线自动识别并触发全部高级材质与表情通道。

---

## 一、必备工具栈

1. **Blender 4.2+ LTS** + **VRM Add-on for Blender（v2.20+，支持 VRM 1.0）**
   - 负责：面部重拓扑、3D 睫毛/多层眼球建模、法线编辑（Normal Edit / Data Transfer）、骨骼权重、ShapeKeys 绑定、SpringBone 物理、导出 VRM 1.0。
2. **贴图绘制**：Clip Studio Paint / Photoshop / Substance 3D Painter
   - 负责：剥离 AI 烘焙脏阴影，输出干净纯色 `BaseColor`、面部阴影阈值图 `Face SDF`、可选 `ILM/LightMap`。
3. **可选加速（强烈建议）**：使用 **Abnormal**（Blender 二次元法线插件）或 Data Transfer 从半椭球参考体一键传递面部平滑法线。

---

## 二、硬性工程预算与合规红线（导出后必须通过项目单测）

`apps/client/src/scene/__tests__/public-assets-integrity.test.ts` 对 `neeko.vrm` 有自动校验，务必遵守：

- **规范版本**：必须导出 **VRM 1.0**（包含 `VRMC_vrm`、`VRMC_materials_mtoon`、`VRMC_springBone`）。
- **整模性能预算**（核显 60fps 基线）：
  - 总三角面数（TRI）：`<= 110,000`（建议精修后控制在 55k–85k）。
  - 材质球 / DrawCall：尽量合并同类材质，整模 `< 20` 个材质槽（场景总 DC `<= 90`）。
- **贴图与显存预算**：
  - 总 GPU 显存估算 `<= 45 MB`（`images.length >= 4`）。
  - 推荐分辨率：头部/五官 `2048×2048`、头发 `1024×1024` 或 `2048×2048`、上衣 `2048×2048`、下装四肢 `2048×2048`；缩略图（`thumbnailImage`）`<= 256×256`。
  - 贴图格式：`PNG` / `JPEG`（或后续管线压缩为 KTX2）。
- **Morph Targets（形态键）基线**：
  - 脸部网格至少保留 `>= 37` 个形态键（不能删减原有 ARKit / 嘴型 / VFX 形态键数量）。

---

## 三、分模块改造指令（按优先级排序）

### 模块 1：面部重拓扑与下颌线精修（最高优先级）
1. **删除 Tripo 糊脸贴图上的手绘五官**
   - 在 `head_basecolor_clean_opt` 中把原本画在脸皮上的眉毛、睫毛、瞳孔、鼻影全部擦除，只保留干净无脏灰阴影的瓷白肤色底图（UV 需重新展开为正向对称 UV，不再使用旋转 90° 的 UV）。
2. **面部循环布线（Topology）**
   - 围绕眼眶、鼻梁、嘴唇重构同心圆环状四边面布线（Edge Loops），保证闭眼（Blink）和口型（`aa/ih/ou/ee/oh`）变形时眼皮与嘴角不拉扯、不穿模。
3. **瘦脸 V-Line 与侧颜骨点**
   - 收窄下脸颊婴儿肥，拉出清晰的二次元下颌折角与微翘小鼻尖侧面剪影，嘴唇保留微闭线（待机默认严格闭合，不露舌头/牙齿）。
4. **面部自定义法线（Critical — 决定赛璐珞阴影是否干净）**
   - 新建一个包裹头部中心、略微前倾的参考椭球体（Smooth Sphere/Ellipsoid），给脸部皮肤网格添加 **Data Transfer** 修改器，开启 `Face Corner Data -> Custom Normals`，从参考椭球体映射法线并 Apply（鼻尖与嘴唇内侧可降低权重保留少量立体感）。
   - 效果：从正面、3/4 侧颜到侧面，脸颊与下颌的明暗交界线呈一整块干净平滑的弧面，彻底消灭碎三角面阴影。

### 模块 2：独立 3D 睫毛、眉毛与多层眼球（视觉质变核心）
1. **独立 3D 上下睫毛与双眼皮折线**
   - 沿上眼睑边缘建立带厚度与尖端收细的独立 3D 睫毛片（含眼尾微翘猫眼羽翼），搭配 1 条纤细下睫毛与双眼皮折线。
   - **材质命名必须包含** `eyelash`（例如 `Mat_Eyelash`），使用深靛青/黑紫色调 MToon（`shadingToony = 1.0`，纯平无多余高光）。
   - 绑定到对应眼皮闭眼 ShapeKey（`blink` / `blinkLeft` / `blinkRight`），闭眼时随上眼皮同步下压。
2. **独立 3D 眉毛**
   - 在额头前方建立贴合眉骨的独立纤细眉片（置于刘海与皮肤之间，或开启适当的 RenderQueue 偏移以配合透视刘海），材质命名为 `Mat_Eyebrow`。
3. **三层独立眼球结构（左右异色瞳：左蓝紫、右琥珀金）**
   - **层 1（内凹虹膜底碗 `Mat_EyeIris`）**：做略微向内凹陷的碗状几何体（产生真实二次元视差深邃感），配 `1024×1024` 高清手绘渐变异色瞳贴图 + 下半圈发光月牙纹理。
   - **层 2（眼白巩膜 `Mat_Sclera`）**：纯亮白无灰边（`#F6F7FC`），上方可保留极淡的冷紫上眼睑投影，绝不带脏灰渐变。
   - **层 3（前端透明高光层 `Mat_EyeHighlight`）**：位于虹膜前方 `1–2mm` 的透明片，承载锐利的大小双星/圆点高光；**独立绑定 `star_eyes`、`dark_eyes`、`spiral_eyes` 形态键**，避免与基础 `EyeIris` 穿插。
   - **眼球骨骼**：确保左右眼分别绑定 `leftEye` / `rightEye` 骨骼，或使用 UV/Bone LookAt，使程序化视线追踪可正常驱动。

### 模块 3：口腔内部与默认闭唇规范
1. **独立口腔内壁 / 牙齿 / 舌头网格**
   - 材质分别命名为 `Mat_LipRim`、`Mat_MouthInner`、`Mat_Teeth`、`Mat_Tongue`（客户端代码会自动识别这些命名并在待机闭嘴时防穿模隐藏内腔）。
2. **默认 Basis（基础形态）**：上下唇自然轻抿闭合，外轮廓只用极细、柔和的玫瑰桃色唇线，绝不张嘴或暴露口腔。

### 模块 4：头发与服装分层材质（MToon + 工程对齐）
1. **头发（`Mat_Hair`）**
   - 将整块粘连头发拆分为带厚度的分层发片（前刘海、鬓角、后发、猫耳挑染发束），发梢做锐利渐变收尖，保留蓝紫-青蓝挑染，并按发束分配 `VRMC_springBone` 物理链。
2. **服装材质拆分（必须拆开！）**
   - **绝不允许**把裸露腿部皮肤和外套/裤袜放在同一个材质里：
     - 裸露皮肤（脸、颈、手、腿）统一使用 `Mat_Skin_Face`、`Mat_Skin_Body`（命名含 `skin`）。
     - 白色全息外套单独使用 `Mat_Cloth_Jacket`（可配合代码里的全息虹彩通道）。
     - 深色内搭与下装使用 `Mat_Cloth_Dark`、`Mat_Cloth_Lower`。
     - 胸口星芒徽章 / 金属扣件使用 `Mat_Accessory_Badge`（含 `Accessories` 且带 `emissiveMap`，以便客户端驱动思考/惊喜时的星芒脉冲发光）。

### 模块 5：VRM 1.0 表情与程序化通道对齐
导出前在 VRM 1.0 Expression 面板确认以下名称全部映射完整：
- **口型**：`aa`、`ih`、`ou`、`ee`、`oh`（`overrideMouth` 设为 `none` 或 `blend`）。
- **眼/眉拆分表情（强烈建议保留，用于待机闭唇微笑）**：
  - `relaxed_eye`、`happy_eye`、`brow_relaxed`、`brow_happy`（只动眼眉、绝不动嘴）。
- **基础情绪**：`happy`、`angry`、`sad`、`relaxed`、`surprised`、`neutral`、`blink`、`blinkLeft`、`blinkRight`。
- **扩展表情**：`blush`（害羞脸红贴图/片层，默认权重 0，绝不焊死在皮肤底图上）、`pout`、`smirk`。
- **漫画 VFX 形态键**：`star_eyes`、`dark_eyes`、`spiral_eyes`、`vfx_anger`、`vfx_question`、`vfx_bulb`。

---

## 四、导出与本地热更新验证流程

1. 在 Blender 中使用 VRM Add-on 导出为 `VRM 1.0`（勾选 Apply Modifiers，勾选 Only Deform Bones）。
2. 覆盖保存至：`apps/client/public/models/neeko.vrm`。
3. 在终端运行单测确认资产合规：
   ```bash
   pnpm --filter @neeko/client exec vitest run src/scene/__tests__/public-assets-integrity.test.ts
   ```
4. 启动开发预览（`http://localhost:5173/?model=neeko` 或点击右下角 **`模型`** 按钮切换至 Neeko），检查待机闭唇、眼部追随、眨眼与各视角阴影轮廓线。
