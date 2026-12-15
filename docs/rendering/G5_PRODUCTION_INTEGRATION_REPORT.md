# Neeko Character Rendering Lab — G5 生产集成报告（`apps/client` Cyber-Cream Loft）

> 日期：2026-12-15 · 分支：`claude/rendering-lab-g0-e7989f` · 默认生产载体：`neeko_g4_v1.vrm` + `NEEKO_G4_ANIME_PROFILE`

---

## 一、背景（现状、承接决策与边界）

- **G4 已验收交付（`09f1d8d`）**：`neeko_g4_v1.vrm`、`neeko_g4_face_shadow_mask.png`、`eye-shader.ts`、`face-sdf-shader.ts`（v2：眼鼻遮罩 + 刘海投影）及 `NEEKO_G4_ANIME_PROFILE` 已在 `@neeko/rendering-core`、`@neeko/vrm-adapter` 与 `apps/rendering-lab` 完成 27 例 QA 与全仓 Green Gate。
- **G5 目标**：将 G4 资产与着色管线稳定合入 `apps/client` 正式舞台（Cyber-Cream Loft），验证角色对话态平静呼吸/凝视（已修复摇头晃脑 `5f08ab5`）、Loft 三点分层布光、资源加载释放与移动竖屏 `390×844` 端到端渲染，同时保留原 `neeko.vrm` 与 `?profile=baseline&model=legacy` 一键回滚通道。
- **工程边界**：不修改主仓库 `main`；不覆盖 `apps/client/public/models/neeko.vrm`；严格遵守 `tests/architecture/invariants.test.ts`（客户端零 `process.env`、`useFrame` 零分配与零 `setState`、Bloom `gl.info` 真实计数）。

---

## 二、原理（生产舞台如何承接 G4 着色与资产）

1. **端到端一致的 Sidecar + Shader 管线**：`apps/client/src/scene/vrm-loader.ts` 与 `apps/rendering-lab` 共用 `@neeko/vrm-adapter` 的 `initializeNormalizedVrm`，在开启 `g4_anime` 管线时同时加载 `neeko_face_sdf.png`、`neeko_hair_spec_mask.png`、`neeko_g4_face_shadow_mask.png`、`neeko_hair_flow_map.png`、`neeko_hair_strand_mask.png`，并在 `disposeLoadedVrm` 中统一销毁全部纹理与 Shader Handle（防止切换模型或热更新显存泄漏）。
2. **Loft 逐帧光照同步（零堆分配）**：`VrmAvatar.tsx` 在 `useFrame` 中将 Loft 转盘主光方向同步给 `syncDesktopCelLighting`、`syncFaceSdfFromHeadObject` 与 `syncEyeShaderLighting`；并根据 `qa.faceSdfEnabled` 与 `bridge.renderingProfileId === 'g4_anime'` 实时控制 `uFaceShadowMaskStrength`（`0.70`）与 `uBangShadowStrength`（`0.42`），切回 `baseline` 时自动归零不串扰。
3. **向后兼容回滚机制**：默认入口加载 `neeko_g4_v1.vrm` + `NEEKO_G4_ANIME_PROFILE`（`ACES` 色调映射），若新模型缺失则静默回退 `neeko.vrm`；同时支持 URL `?profile=baseline&model=legacy` 或造物主调试抽屉（`CreatorDrawer`）即时切回 `基线 (AgX)` / `Anime v1`。

---

## 三、方案与施工明细

- [scene-bridge.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/scene/scene-bridge.ts)：`ClientRenderingProfileId` 新增 `'g4_anime'`，`createSceneBridge()` 初始值设为 `'g4_anime'`。
- [vrm-loader.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/scene/vrm-loader.ts)：扩展 `LoadedVrmAsset`（`eyeShaderHandles`、`faceShadowMaskTexture`）；`tryLoadDefaultVrm` 默认地址更新为 `/models/neeko_g4_v1.vrm` 并加载 `/models/neeko_g4_face_shadow_mask.png`；`loadVrmFromFile` 在 `animeMaterial` 开启时同步加载对应 sidecar 贴图；`disposeLoadedVrm` 完整释放所有 G4 Handle 与纹理。
- [VrmAvatar.tsx](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/scene/VrmAvatar.tsx)：`useFrame` 接入 `syncEyeShaderLighting`，并随 `qa.faceSdfEnabled` 与 `bridge.renderingProfileId` 动态同步 `uFaceShadowMaskStrength` 和 `uBangShadowStrength`。
- [App.tsx](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/App.tsx) & [CreatorDrawer.tsx](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/components/CreatorDrawer.tsx)：
  - 默认启用 `g4_anime`（`NEEKO_G4_ANIME_PROFILE` + `ACES`）与 `/models/neeko_g4_v1.vrm`（带 `/models/neeko.vrm` 自动回退及 `?model=legacy`、`?profile=baseline` 支持）；
  - `CreatorDrawer` 管线预设升级为 4 键网格（`G4 终版 (ACES)` / `Anime v1 (ACES)` / `Anime v1 (AgX)` / `基线 (AgX)`）。
- [public-assets-integrity.test.ts](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/apps/client/src/scene/__tests__/public-assets-integrity.test.ts)：在保留 `neeko.vrm` 原有用例基础上，新增 `neeko_g4_v1.vrm`（VRM 1.0、`KHR_texture_basisu`、`>= 37` 面部形态键、`Neeko_Eye_Iris`/`Neeko_Eye_Cornea`/`Neeko_Hair_Bangs` 材质存在性）与 `neeko_g4_face_shadow_mask.png` 完整性断言。

---

## 四、验收与实测结果

1. **全仓工程 Green Gate**：
   - `pnpm typecheck`：12/12 工程 + scripts + tests **PASS**；
   - `pnpm test`：131 文件 / 806 用例 **全部通过**（含 `tests/architecture/invariants.test.ts` 与 `public-assets-integrity.test.ts`）；
   - `pnpm --filter @neeko/client build`：Vite 生产构建 **PASS**（`805ms`）。
2. **`apps/client` 生产构建包真实 Chrome WebGL Loft E2E（`vite preview` @ `127.0.0.1:5179`）**：
   - 证据清单：[loft-verify.json](file:///D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/g5_client_loft/loft-verify.json)（桌面 `1280×800`、移动竖屏 `390×844` 初帧 & `+2.2s` 隔帧、`?profile=baseline&model=legacy` 回滚入口）。
   - 网络加载：`neeko_g4_v1.vrm` 及 5 张 sidecar 贴图均返回 HTTP `200`；回滚入口正确加载 `neeko.vrm` 返回 HTTP `200`。
   - 运行时错误：`exceptions: []`、`consoleErrors: []`（0 报错）。
   - 目视比对结果（`g5_loft_mobile_390x844_g4.png` vs `g5_loft_mobile_390x844_baseline_legacy.png`）：
     - 头发灰白油光与发夹金属刺眼反光显著收敛，发丝呈现紫蓝方向性各向异性光泽；
     - 袖口飘带与深色布料/革带呈丝缎层次，坐姿下猫尾、肩袖与刘海无穿模；
     - 初帧与 `+2.2s` 隔帧姿态自然稳定（无摇头晃脑高频抖动）。
3. **现状与未覆盖项（直说）**：
   - 本次无头 Chrome 仅在离线预览（无 Gateway 进程）下验证了 3D Loft 首屏、`390×844` 竖屏、2 秒待机与 `?profile=baseline&model=legacy` 回滚链路，**未**运行实时语音通话口型（`/ws/voice`）及在线 IM 唤醒联动；
   - `claude/rendering-lab-g0-e7989f` 工作树尚未合并至主仓库 `main`（按「只动建模/渲染这条线」隔离要求保留在本分支）。
