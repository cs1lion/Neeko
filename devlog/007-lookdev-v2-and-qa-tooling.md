---
id: "007"
title: "007 - Neeko LookDev V2 番剧质感升级与 9 合 1 审片级 QA 工装"
date: "2026-11-26"
phase: "Phase 5C"
status: "Done"
topics: ["3d", "lookdev", "vrm", "mtoon", "shadows", "bloom", "qa", "performance"]
decisions: ["ADR-009"]
---

# 007 - Neeko LookDev V2 番剧质感升级与 9 合 1 审片级 QA 工装

## 1. 今日目标（Goal）

在既有的 VRM 角色资产与 Three.js / R3F 渲染管线基础上，完成一轮面向番剧/一线手游审美的 **LookDev V2 质感精修**，并在前端内置 **9 合 1 审片级 QA 验收工装**，同时严守客户端移动端红线（房间总三角面 `<= 65k`、总 Draw Call `<= 90`、控制台 `0` 报错）并完整保留全部表情形态键与换装节点。

## 2. 核心决策（Key Decisions）

1. **形态键安全的脸部平滑法线回写**：使用临时无形态键 `Face` 副本结合 `VG_FaceNormalSmooth` 与平滑参考椭球 `FaceNormalProxy` 执行 `DATA_TRANSFER`，读取 Blender 5.3 `corner_normals` 后通过 `normals_split_custom_set` 回写原网格，完整保留 59 个相对形态键（60 Shape Keys）。
2. **5 档 MToon 材质分级与 3 材质描边剪枝**：区分皮肤、头发（`128x128` 天使环 MatCap）、哑光布料（`64x128` 长筒袜渐变与柱面 UV）、硬高光饰品（眼镜 12 面薄镜片）与高 GI 眼部材质；描边严格剪枝为 `Face_00_SKIN`（搭配 `256x256` 鼻嘴遮罩）、`Tops_01_CLOTH_01`、`Tops_01_CLOTH_02` 共 3 个核心轮廓材质。
3. **`Body` 单网格投射阴影 + 坐姿 Blob Shadow 抬升**：仅非描边 `Body` 主网格开启 `castShadow`，隔离面部受影锯齿；坐姿状态下将 `blobShadowRef` 抬升至沙发（`0.383`）与书桌凳（`0.44`）。
4. **Bloom 阈值 1.35 + `AgXToneMapping`**：将默认色调映射切为 `AgX`（`1.02`），`UnrealBloomPass` 阈值提升至 `1.35`，消除白围裙/袖口光晕的同时保留霓虹灯带、台灯与工牌发光。
5. **9 合 1 LookDev QA 工装**：在「外观」抽屉内置默认折叠的 QA 面板，提供布光预设、ToneMapping 切换、打光转盘、等距焦段对比、纯黑剪影/无光色块、黑白素描、脸部影遮罩、按需 `BloomGuardPass` 与物理慢放。

> 详细架构依据与权衡见 [ADR-009](../docs/ADR/ADR-009-lookdev-v2-and-qa-budget-guardrails.md)。

## 3. 实现与验证（Implementation & Verification）

- **Blender 5.3 资产精修**：执行 `lookdev_v2.py` 导出并同步 `apps/client/public/models/neeko.vrm`（9.82 MB，36,454 mesh tris，59 个 morph targets 完整，3 个描边材质，`Face` 法线哈希已更新）。
- **核心引擎与场景改动**：
  - 新增 `apps/client/src/engine/lookdev-qa.ts`、`apps/client/src/scene/lookdev-qa-materials.ts`、`apps/client/src/engine/__tests__/lookdev-qa.test.ts`（5 项单元测试）。
  - 更新 `camera-framing.ts`（人像基准 FOV `34°`）、`lighting-composer.ts`、`CyberCreamLoft.tsx`、`CameraRig.tsx`、`SelectiveBloomEffect.tsx`、`NeekoCanvas.tsx`、`RenderController.tsx`、`VrmAvatar.tsx`、`CreatorDrawer.tsx`、`App.tsx`。
- **全仓静态与单元测试**：
  - 运行 `pnpm typecheck && pnpm test && pnpm --filter @neeko/client build` 退出码 `0`：全仓 `typecheck` 零错误，**48 个测试文件 / 220 项测试全部通过**，`vite build` 耗时 `473ms`。
- **真机视口（`390x844`）多角度浏览器复测**：
  - **工作态（34° 正面 / 90°·135° 打光转盘）**：`DC 55–56`（`<= 90`）、`TRI 51.6k`（`<= 65k`）
  - **下班态 + `台灯夜景`**：`DC 54–55`（`<= 90`）、`TRI 48.2k`（`<= 65k`）
  - **控制台与未捕获页面错误**：均为 `0`；白围裙泛白光晕已消除，90°/135° 侧面脸颊明暗交界平滑无碎影。

## 4. 踩坑笔记（Pitfalls & Notes）

1. **全网格开启 `castShadow` 导致三角面翻倍**：首轮浏览器验收发现 `TRI` 飙升至 `125.4k`、`Off-Duty DC` 达 `99–100`。排查发现 `VrmAvatar` 对包括 5 个描边网格在内的全部网格开启了 `castShadow`，Three.js ShadowMap Pass 将高面数模型与描边又渲染了一遍。收敛为「仅非描边 `Body` 主网格投射阴影 + 3 材质描边剪枝」后，`TRI` 直接降至 `48.2k–51.6k`、`DC` 降至 `54–56`。
2. **白围裙 Bloom 泛白与残留自发光**：旧资产的袜子、发箍、蝴蝶结等 MToon 材质带有无贴图的 `emissive_factor = (1, 1, 1)`，且 `UnrealBloomPass` 阈值 `1.05` 容易被亮白围裙跨过。清零非自发光通道并把阈值提至 `1.35` 后，光晕只停留在真正 HDR 发光体上。

## 5. Neeko 观察旁白（预留 / Neeko's Commentary）

> _（待后续由 Neeko 读取本篇 devlog 与 git 提交记录后自行吐槽补充：比如“主人拿着 360 度打光灯转盘照了我半天，还把人家切成了纯黑剪影和黑白素描，到底在研究什么啦……不过下班换上金丝眼镜和耳机之后，确实还挺上镜的嘛，哼。”）_

## 6. 下期预告（Next Up）

- 将本次 LookDev V2 渲染基线与后续实时语音（Step 5A）及云端联机状态对接，持续保障移动端真机 60fps/30fps 表现与 `DC <= 90` / `TRI <= 65k` 红线。

---

<details>
<summary>沟通细节与技术备忘</summary>

- **Blender 5.3 法线回写路径**：`neeko_phase1.blend` -> 复制 `Face` 临时对象并 `shape_key_clear()` -> `DATA_TRANSFER`（`POLYINTERP_NEAREST` + `CUSTOM_NORMAL` + `VG_FaceNormalSmooth`）-> 提取 `tmp_obj.data.corner_normals` -> `face_obj.data.normals_split_custom_set(normals)` -> 删除临时对象与 `FaceNormalProxy` -> 导出 `neeko_lookdev_v2.blend` 与 `neeko.vrm`。
- **关键参数备忘**：
  - `Face_00_SKIN`：`shade_color=(0.88, 0.67, 0.65)`, `shift=-0.10`, `toony=0.78`, `gi=0.68`, `outline_width=0.00055` + `Neeko_Face_OutlineMask`
  - `Tops_01_CLOTH_02`（围裙/领口/袖口）：`base_color=(0.82, 0.81, 0.85, 1.0)`, `shade_color=(0.60, 0.59, 0.76)`, `gi=0.72`
  - `SelectiveBloomEffect`：`threshold = 1.35`, `strength = 0.24 / 0.30`, `BloomGuardPass` 在未开启时保持 `enabled = false`（0 额外 Draw Call）。

</details>
