# Neeko Character Rendering Lab — G4 交付报告（资产无损分级 + 专用二次元 Shader）

> 日期：2026-12-15 · 分支：`claude/rendering-lab-g0-e7989f` · 目标资产：`Neeko_Devil_Catgirl` (`neeko_g4_v1.vrm`)

---

## 一、背景（现状、历史决策与边界）

- **G0–G3 已落地基线**：`@neeko/rendering-core`、`@neeko/vrm-adapter`、`apps/rendering-lab` 已完成独立化拆包；`6affa95` 关闭了 G3 尾巴（MatID 局部去刻面、`doubleSided` 收缩及 P1 `anime-material-shader` 接入）；`5f08ab5` 修复了 `apps/client` 的 `calmIdleVrmAnimation` 与凝视摇头晃脑问题。
- **G3 遗留现实问题（经 Screenshot 与 `.blend` 拓扑确认）**：
  1. `Spring_04_ribbons` 左右袖口飘带（`Ribbon_Cuff_R` 28 顶、两股 `Ribbon_Wrist_L` 92 顶）在 T-Pose 下悬空于深色袖口下方约 4 cm，视觉上有明显脱落感；
  2. `Spring_03_tail` 起始骨骼穿入背部外套内部再从左后腰硬穿出，`tail` 弹簧仅绑定了前裙摆碰撞体（`skirt_f`）而漏绑后摆/躯干碰撞体；
  3. `Spring_01_hair` 后发梢在背面视角下会略微穿入白色连帽衫背部；
  4. `Head` 虹膜未独立分材质，且缺少角膜透明反光层；前发（刘海）与后发共用 `Neeko_Hair_00_HAIR`；面部缺少针对眼窝/鼻梁阴影保护与刘海柔和投影的贴图通道。
- **工程与安全红线**：
  - 全程不覆盖原始 `neeko.vrm`、`D:\Neeko-project\assets\` 源文件及主仓库 `main`；
  - 保留 `Head` 全部 **38 个 Shape Keys** 及已烘焙的球面化面部法线（实测颊部法线与多边形法线软化平滑）；
  - G4 仅在 `@neeko/rendering-core`、`@neeko/vrm-adapter` 与 `apps/rendering-lab` 验证落地，**尚未合入 `apps/client` 正式生产链路**（待 G5 审签）。

---

## 二、原理（为什么这样做）

1. **原位多边形 `material_index` 重分配 + 外挂 `Eye_Cornea` 蒙皮罩（零 Shape Key 破坏）**
   - Blender Shape Key 与顶点索引严格绑定，增删顶点会导致 37 个有效 Morph Target（`uniqueMorphTargetNames: 37`）全部错位或失效。
   - 在 `Head` 上只按连通分量（86 顶 × 2 虹膜岛）与 `eye.L`/`eye.R` 权重定位多边形并原位修改 `material_index -> Neeko_Eye_Iris`，0 顶点增减即可独立着色；而透明角膜罩 `Eye_Cornea`（沿世界 `-Y` 前移 `0.00055 m`，仍位于闭眼眼皮内侧约 9.5 mm）作为独立蒙皮网格绑定 `eye.L`/`eye.R`，通过 `BLEND` + Fresnel 边缘光与双点高光叠加立体透亮感且 `expr_blink` 零穿帮。
2. **FaceShadowMask（R：眼鼻保护，G：刘海投影）与 MToon `shading` 联动**
   - 直接在片元阶段把 `shading` 强压固定灰暗会让二次元皮肤发脏；将 `G` 通道的 Hair BVHTree 光线投射 + 发际线渐变衰减写入 MToon `shading`，使额头刘海影自然走 `Neeko_Head_Shade_2K` 暖皮肤阴影色，且随头部旋转始终贴合发际线；同时 `R` 通道抬高眼窝/鼻梁周围在强侧光（`±60°`）下的最低 `shading`，避免眼球边缘与眼袋被 SDF 硬阴影糊黑。
3. **Physics / 几何精准偏移**：同步平移 `Spring_04_ribbons` 孤岛顶点与对应 `Ribbon_*` 骨骼头尾，确保 T-Pose 与动作物理静止点严格重合；`Spring_03_tail` 与 `Tail_1..4` 同步下移出 `z=0.833` 衣摆下缘，并用 `upperChest` `HoodieGuard`（`radius=0.165`）阻挡后发穿入兜帽。

---

## 三、方案选型与取舍

| 事项 | 采用方案 | 备选方案及放弃理由 |
| --- | --- | --- |
| 虹膜材质分离 | `Head` 原位重分配 `Neeko_Eye_Iris` + 独立 `Eye_Cornea` 透明罩 | 物理拆出眼球网格到新对象：必须手工重建 37 条表情 Shape Key 驱动，风险极高 |
| 刘海阴影 | Blender `BVHTree` 预烘焙 UV 贴图 `neeko_g4_face_shadow_mask.png` (`512×512`) | WebGL 实时发影 Shadow Map / 二次 Pass Mask：移动端多 1 次 Shadow Pass 且自阴影易产生锯齿瑕疵 |
| 眼球着色 | 在 `@pixiv/three-vrm` `MToonMaterial` 内部通过 `onBeforeCompile` 注入虹膜微视差/环暗化/双高光 | 替换为 PBR `MeshPhysicalMaterial`：破坏 MToon 与整体二次元色阶统一 |
| 合入策略 | 先止步于 `rendering-lab` 独立验证，`NEEKO_BASELINE_PROFILE` 保持不变 | 直接改 `apps/client` 默认配置：违反「未经 QA 验收不得改正式生产」原则 |

---

## 四、施工明细

### G4-A 资产管线与 Blender 自动化升级
- [g4_upgrade_neeko_assets.py](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/scripts/blender/g4_upgrade_neeko_assets.py)：只读打开 `neeko_desktop_cel.blend` 并导出 `neeko_g4_raw.vrm` 与原始遮罩数组：
  - 修复 `Ribbon_Cuff_R`（28 顶 / 3 骨）与 `Ribbon_Wrist_L`（92 顶 / 4 骨）缩进袖口内部；
  - `Spring_03_tail`（815 顶 / 5 骨）整体移至 `(0, +0.025, -0.105)`，并在 `VRMC_springBone` 添加 `HoodieGuard`（`radius=0.165`）及补齐 `tail` 后摆/躯干 5 组碰撞；
  - 原位划分 `Neeko_Eye_Iris`（284 面）、新建 `Eye_Cornea`（838 顶 / 284 面）、原位划分 `Neeko_Hair_Bangs`（5074 / 10102 面）；
  - 烘焙 `Head` 面部 UV 阴影遮罩与刘海投射遮罩。
- [g4_bake_mask_feather.py](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/scripts/rendering-lab/g4_bake_mask_feather.py)：10px UV 接缝扩张 + 高斯羽化，生成 `apps/client/public/models/neeko_g4_face_shadow_mask.png`（`512×512`，`R max=145, G max=230`）。
- 下游无损后处理链：`swap-vrm-textures.mjs`（注入 G3 MatID 2K 上下装基础/阴影图）→ `cleanup-doublesided.mjs`（8 个封闭实体 `doubleSided=false` + `Neeko_Eye_Iris` 去轮廓 + `Neeko_Eye_Cornea` 去 Rim）→ `slim-neeko-vrm.mjs`（KTX2）→ `attach-matcap-materials.mjs`（含 `Neeko_Hair_Bangs=hair_angel:0.48,0.52,0.65`）→ 输出 `assets/derived/neeko_g4_v1/neeko_g4_v1.vrm`（`26,260,136 B` / `25.04 MiB`）与审计 `docs/rendering/evidence/audit/neeko_vrm_g4_v1.json`。

### G4-B 专用二次元 Shader 与 Rendering Lab 接入
- [eye-shader.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/rendering-core/src/shaders/eye-shader.ts)：新增虹膜微视差/瞳环对比度/高光与角膜 Fresnel + 锐利聚光高光着色器（支持独立 GLSL 与 `@pixiv/three-vrm` 实时输出锚点）。
- [face-sdf-shader.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/rendering-core/src/shaders/face-sdf-shader.ts)：扩展 `uFaceShadowMaskMap`、`uFaceShadowMaskStrength`、`uBangShadowStrength`（独立于 SDF 主贴图开关也可工作），程序缓存键升级为 `neekoFaceSdf:v2`。
- [desktop-cel-shader.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/rendering-core/src/shaders/desktop-cel-shader.ts) & [anime-material-shader.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/rendering-core/src/shaders/anime-material-shader.ts)：跳过 `Neeko_Eye_Cornea` 以保证透明角膜玻璃罩纯净度。
- [rendering-profile.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/rendering-core/src/rendering-profile.ts) & [neeko-g4-anime.profile.json](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/profiles/neeko-g4-anime.profile.json)：新增可选字段并导出预设 `NEEKO_G4_ANIME_PROFILE`（`NEEKO_BASELINE_PROFILE` 零改动）。
- [vrm-normalizer.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/packages/vrm-adapter/src/vrm-normalizer.ts)：支持 `sidecarMaps.faceShadowMaskUrl` 自动加载、`applyRenderingProfileToRoot` 绑定及 `disposeNormalizedVrm` 释放。
- [LabViewport.tsx](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/rendering-lab/src/LabViewport.tsx)、[App.tsx](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/rendering-lab/src/App.tsx)、[texture-inspector.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/rendering-lab/src/texture-inspector.ts)：接入 `DEFAULT_FACE_SHADOW_MASK_URL`、新增「G4 终版 (ACES)」预设按钮与眼鼻保护/刘海投影/眼球着色器实时滑条；[qa-capture.mjs](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/scripts/rendering-lab/qa-capture.mjs) 新增 `--profile-button`。

---

## 五、验收与现状落差

1. **VRM 资产审计（`audit-vrm.mjs`）**：`neeko_g4_v1.vrm` 体积 `25.04 MiB`（vs G3 `24.97 MiB`），保留 `humanBones=54`、`uniqueMorphTargetNames=37`、`expressions=18+27`，`doubleSided=11`（10 封闭实体全部 `1S`），`spring=19/67 joints/17 colliders/12 groups`。
2. **27 例同光照资产对照（`qa_g4_v1` vs `qa_g3_matid`，均在 Baseline AgX + `hairSpecScale=0`）**：
   - 运行时 `console=0`、`exception=0`，桌面 `108–120 FPS`，过曝 `0.0%`，皮肤 R 截顶 `0.0%`；
   - `qa-gate`：26/27 全项通过；唯一超限项为 `mobile_390x844_silhouette:telemetry:dcRelative`（实测 `DC=48 > 43 × 1.1 = 47.3`，仍远低于全局上限 `maxDc=90`），原因是 G4 故意拆出 `Neeko_Eye_Iris`、`Neeko_Eye_Cornea`、`Neeko_Hair_Bangs`（+ 轮廓）带来 `+4/+5 DC`。
3. **27 例端到端效果验证（`qa_g4_anime`，即 `neeko_g4_v1.vrm` + `G4 终版 (ACES)`）**：
   - 运行时 `console=0`、`exception=0`，桌面 `96–113 FPS`（`DC=65`），27 例全部 `0.0%` 过曝、皮肤 R 截顶 `0.0%`；
   - `hair_closeup` 头发皇冠区中性亮斑降至 `6.28%`（vs `qa_g3_matid` `6.531%`），侧光响应 `face_light_sweep_neg60__vs__pos60` `meanAbsDiff=9.902`（vs `qa_g3_matid` `1.912`）；
   - 目视检查 `front_full`、`back`、`relaxed_front_full`、`face_closeup`、`eye_closeup`、`expr_blink`、`face_light_sweep_neg60`：袖口飘带已贴合、猫尾无衣摆穿模、后发完全清出白色兜帽、闭眼无角膜穿透、双色各向异性发丝高光与刘海/眼球表现显著增强；
   - `qa-gate` 对 `qa_g3_matid` 报 26 项色彩/亮度/pair 差异，均源于 `G4 终版 (ACES)` 主动切换三点分层布光 + ACES 色调映射所致（预期差异）。
4. **工程 Green Gate**：`pnpm typecheck`（12 工程）、`pnpm test`（131 文件 / 805 用例）及 `@neeko/client` / `@neeko/rendering-lab` 构建全部通过；`apps/client` 生产代码保持未改动状态（已预留到 G5 统一切换集成）。
5. **未完成 / 下一阶段（G5）**：
   - 待用户拍板后，进入 G5 将 `neeko_g4_v1.vrm`、`neeko_g4_face_shadow_mask.png` 与 `NEEKO_G4_ANIME_PROFILE` 集成至 `apps/client` 正式环境并做 Loft 舞台端到端回归测试。
