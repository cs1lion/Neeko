# Neeko Rendering Lab — 主线 Rendering Core 集成建议与实施路线（IMPLEMENTATION_RECOMMENDATIONS）

> **会话编号**：`GB-CD2A-9F6E-B0DA`  
> **适用范围**：将本专项在 `apps/rendering-lab/experiments/anime-material-lab/` 验证通过的头发、饰品、光照与清透度方案，平滑、无破坏地合入主线 `@neeko/rendering-core` 与 `apps/client` 桌面端（Tauri v2 + iGPU Tier-B）渲染管线。  
> **红线遵守**：本阶段未修改 `apps/client`、`packages/rendering-core`、`packages/vrm-adapter` 及原始 `neeko.vrm`；所有集成项均按主线既有架构（`RenderingProfile` + `DesktopCel`）接口化设计。

---

## 1. 分阶段落地路线（P0 / P1 / 条件触发）

### Phase P0：零 Shader 风险、立即可合入主线（与当前 G3 候选无缝衔接）
1. **头发旧高光开关与洁净基线（与 G3 已落地 `hairSpecScale: 0` 对齐）**：
   - 保持 `celExtension.hairSpecScale: 0`（已由主线 G3 实验 #1 与本专项 `hair__off` 双重证实），彻底消除旧稀疏贴图灰白斑块。
2. **锁定清晰度后处理守则**：
   - 保持 **SMAA ON**、**纹理各向异性 8×（移动端 4×）**、**Bloom threshold ≥ 1.8**；严禁通过提高 AgX 曝光（已证伪）或拉高 CAS 锐化掩盖材质问题。
3. **主线 Tone Mapping 评审拍板（高优先级）**：
   - 提交 `04_color_clarity_tonemapping.png` 与量化指标供主线评审：在 **ACES Filmic @ 0.98**（即开即用，外套跨度 `+0.1438`、肤色色相 Δ+0.2°、0% 过曝）与 **Khronos Neutral @ ~1.07（需补一轮等亮度复测）** 之间决策，替代当前导致白衣发灰的 AgX @ 0.98。

### Phase P1：核心材质与光照升级（零额外 Draw Call，合入 `DesktopCel` v1.1）
1. **头发双层各向异性光带（`flow_single` / `flow_dual_color`）**：
   - 打包两张 1024² 确定性侧车贴图（`hair_flow_map.png` + `hair_strand_mask.png`，可压为 KTX2 与 G3 衍生包并行分发，**无需改动原始 `neeko.vrm`**）。
   - 在 `DesktopCel` 头发分支引入 `cotangentFrame` + 双层 Kajiya-Kay 与色彩分层；提供 `off` / `art_mask` / `flow_single`（轻量档）/ `flow_dual_color`（高画质主推档，强度标定为 Lab 原值的 **0.75×**）四档配置。
2. **三类真实饰品差异化着色 + 零 DC 丝带隔离**：
   - 在 `@neeko/vrm-adapter` 加载钩子中集成 `cloneRibbonMaterials`（仅对 `Spring_04_ribbons` 浅克隆 MToon 实例，**0 额外 Draw Call**，已证与深色布料 ΔRGB = `0.00`）。
   - 在 `DesktopCel` 按材质角色分派 **Metal（双段高光 + 拟环境带）**、**Crystal（艺术化内部深度 + 锐利高光 + Fresnel + 0.65× 钳位背光透射）**、**Ribbon（织物掠射 Sheen）**。
3. **三点分层灯光与分角色明暗曲线**：
   - 合入收敛版 `layered_v1`（Key 增幅收敛至 **`+8%–10%`** + 冷 Fill + 方向门控 Rim）作为默认照明预设；同步注册 `backlit` 为氛围/剧情灯光预设。
   - 合入 `soft_profile` 分角色明暗曲线（软布/皮肤柔和，金属/宝石保硬，FaceSDF 85% 权限不变）。

### Phase P2 / 条件触发（依赖新资产或主线后续决策）
1. **与 G3 MatCap 候选（`neeko_g3_composite_matcap_v1.vrm`）的互斥/融合策略**：
   - 若主线采纳 G3 的 MatCap 方案作为低开销基础层，则头发与宝石的 `DesktopCel` 高光强度需按 MatCap 叠加量重新标定，避免双重高光叠加过曝；若主线采纳本专项的 `flow_dual_color` + `stylized_v1`，则头发/宝石/金属无需依赖视角空间 MatCap，可获得更真实的随发束/视角流动响应。
2. **珍珠 / 陶瓷 / 树脂材质库**：待未来新服装或换装 VRM 拆分独立材质槽（或提供 Material ID Mask）后直接启用，不在当前 `neeko.vrm` 上强行拆分。
3. **三段式 Ramp（`ramp3`）**：仅作为布料/头发的可选风格化档位，不作为默认必选项。

---

## 2. `RenderingProfile` v1.1 向后兼容 Schema 增量建议 `[源码]`

所有新增字段均带默认值，严格兼容现有 `RenderingProfile` v1.0（缺省时 100% 回退现生产基线）：

```ts
export interface CelExtensionV1_1 {
  // 既有字段（G3 已落地）
  hairSpecScale?: number; // 0..2, 默认 1（启用 hairMode !== 'legacy' 时优先由 hairSpec 控制）

  // 新增：头发各向异性与色彩分层
  hairMode?: 'legacy' | 'off' | 'art_mask' | 'flow_single' | 'flow_dual' | 'flow_dual_color';
  hairFlowStrength?: number;       // 推荐默认 0.60（即 Lab 0.80 的 0.75× 标定值）
  hairSecondaryTintHex?: string;   // 次级暖粉高光色相偏移
  hairRimBacklitOnly?: boolean;    // 默认 true（方向门控，禁止 360° 均匀描边）

  // 新增：多材质饰品开关与分轨参数
  accessoryStylized?: boolean;     // 默认 false，开启后启用 metal / crystal / ribbon 分轨
  crystalBacklitClamp?: number;    // 推荐 0.65（防止强逆光下宝石过亮偏平）
  ribbonSheenStrength?: number;    // 推荐 0.55

  // 新增：分角色明暗曲线
  shadingProfileMode?: 'legacy' | 'soft_profile' | 'ramp3';
}
```

---

## 3. 明确记录的主线依赖与待验证事项 `[待确认]`

本专项不自行假设未完成的主线接口，以下 4 项必须在合入生产前与主线 Rendering Core 联调确认：

1. **主线 G3 资产基线拍板依赖**：主线目前有 `neeko_g3_composite_v1.vrm`（KTX2 + 外套去刻面 + `hairSpecScale: 0`）与 `neeko_g3_composite_matcap_v1.vrm` 两个待拍板候选。本专项所有 Shader 注入均基于标准 MToon 结构，完全兼容 KTX2 衍生包，但需在主线定版衍生资产后，用最终资产重跑一次 `matrix_v1` 回归确认参数标定。
2. **客户端实时阴影（Shadow Caster）与刘海投影联调**：实验台 `scene-lab.ts` 当前关闭了角色自身投影（`rawShadow = 1.0`），而 `apps/client/src/components/VrmAvatar.tsx` 开启了非描边网格 `castShadow / receiveShadow` 且 Skin Profile 对硬件阴影做了 32% 衰减。合入客户端后必须实测“刘海投射到额头 + FaceSDF 85% 融合”的阴影偏移与观感，防止出现阴影粉刺或额头黑斑。
3. **Tone Mapping 与 UI/背景生态协同**：切换 ACES @ 0.98 或 Khronos Neutral（待补测 `1.05–1.10` 等亮度曲线）会影响整个 WebGL Canvas（含场景地面、背景图或粒子特效）。需由主线确认背景/房间场景在 ACES/Neutral 下的曝光匹配，避免角色清透但背景过暗/过艳。
4. **Desktop iGPU Tier-B 实机帧时验证**：虽然 `matrix_v1` 已证实 0 额外 Draw Call 且 ALU 增量极小（单片段合计 +20–30 ALU，+2 次 1K 贴图采样），合入前仍需在目标核显设备上跑 60 fps 稳态帧时测试（与 SpringBone 物理更新、表情 Morph 及 SMAA+CAS 全链路并发）。

---

## 4. 回归门禁与一键回滚方案

- **自动化验收门禁**：将本专项的 `apps/rendering-lab/experiments/anime-material-lab/scripts/analyze-matrix.py` 指标断言纳入主线 `qa-gate.mjs`：
  - `consoleErrors === 0` & `injectionFailures === 0`；
  - `drawCalls <= 61`（0 额外 DC）；
  - 全帧 `Clipped% === 0.000%`；
  - 头发正面 `NB% <= 12%`（经 `0.75×` 标定后）；
  - 三类饰品在邻近/共享图集区域 `ΔRGB === 0.00`；
  - `light` / `loft` 背景下 `SilContrast >= 0.20`（远高于 `0.12` 最低辨识线）。
- **零风险回滚开关**：所有 P1 能力全部挂载在 `RenderingProfile.celExtension` 可选字段下；生产环境只需将 `hairMode: 'off'`、`accessoryStylized: false`、`shadingProfileMode: 'legacy'` 即可单字段瞬间回退至 G3 洁净基线，无需回滚模型文件或代码架构。
