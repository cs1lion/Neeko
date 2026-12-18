# Neeko 3D Asset & LookDev V2 Guide

Canonical reference for Neeko's VRM 1.0 character look-dev (`LookDev V2`), Blender 5.3 export pipeline, Mixamo-to-`.vrma` motion baking, and mobile rendering telemetry envelopes.

> **表现力优先原则**：本指南中的 Draw Call（`DC`）、三角面（`TRI`）与帧率数据均为**观测用遥测参考基线（Telemetry Reference）**，用于保障 iPhone 流畅度与散热，绝非以牺牲微表情、角色层次或活人感为代价的僵化红线。

---

## 0. 双版本角色资产总览（2026-12-17）

| 维度 | 默认（新） | 经典（可切换） | 位置 / 切换入口 |
| :--- | :--- | :--- | :--- |
| **3D VRM** | `neeko_v3.vrm`：`Neeko v3 · Cream Celestial Cat-Girl`（18 预设 + 47 自定义表情，54 humanoid 骨，26 morph，4 `tripo_mat_*` 材质 / 4 张 JPEG，19,792,976 B，Release `assets-vrm-v3` / `assets-vrm`，SHA-256 `88a5b528…dd03e`） | `neeko_g4_v2.vrm`：G7 LookDev（`Neeko_Devil_Catgirl`，KTX2，25,271,104 B，Release `assets-vrm-g7` / `assets-vrm`，SHA-256 `22d908ac…347d`） | `apps/client/public/models/`（`vrm-manifest.json` 统一管理，`.vrm` 不入 Git）；Creator Drawer「外观 → 角色形象套装 / 独立 3D 模型」、`?character=v3\|classic` / `?model=v3\|g7` |
| **2D Live2D** | `apps/client/public/neeko-assets/v3/`：v3.7（20 张 Nano Banana 3 分层板重切 + 4K 露出层，57 部件 / 6,285 顶点 / 10,172 三角，`15.01 MiB`，单文件均 < 2 MiB，含 `:3` 猫嘴 / 鼓嘴 / 连肩比心挥手比耶飞吻姿态件，Release `assets-live2d-v3`） | `apps/client/public/neeko-assets/classic-v2/`：经典 v2（manifest 59 部件 / 6,503 顶点 / 10,196 三角，62 PNG，10.66 MiB） | `apps/client/public/neeko-assets/sets.json`（`default: "v3"`）；2D 舞台左上角「立绘」胶囊、`?live2d=v3` / `?live2d=classic-v2` |

**外部工作区 → Neeko 更新流程**
- 2D：在 `D:\Neeko-Live2D\v3` 重新导出后运行 `pnpm assets:live2d --set v3 --from D:/Neeko-Live2D/v3`（只拷 manifest / meshes / manifest 引用的 PNG，自动清理多余 PNG），`--check` 复核后提交，并同步打包上传 Release `assets-live2d-v3`。实时调试可设 `NEEKO_LIVE2D_V3_ROOT=D:/Neeko-Live2D/v3`（经典版用 `NEEKO_LIVE2D_ROOT=D:/Neeko-Live2D`）。
- 3D：在 `D:\charakuru-2.0.0\neeko_v3_base` 重新导出 VRM → 覆盖 `apps/client/public/models/neeko_v3.vrm` → `gh release upload assets-vrm-v3 apps/client/public/models/neeko_v3.vrm --clobber` → 更新 `apps/client/public/models/vrm-manifest.json` 的 `bytes/sha256` → `pnpm assets:vrm --set v3 --check`。
- 注意：`neeko_v3.vrm` 元数据仍为 `allowRedistribution: false` / `modification: prohibited`；对外分发前需在母版 `.blend` 填写许可后重导。

---

## 1. LookDev V2 Character & Shader Craft

Source baseline: `neeko_lookdev_v2.blend` → `apps/client/public/models/neeko.vrm` (`9.44 MB` GLB after KTX2 slimming, `22.29 MB` decoded GPU VRAM vs `176.54 MB` pre-slim baseline, `36,454` mesh tris, `59` Face relative morph targets / `66` total morph targets, `3` outline materials).

### 1.0 KTX2 GPU Texture Compression & `<= 30 MB` VRAM Budget Guard

To keep mobile WebGL memory safe without blurring Face/Eyes/Hair/Primary Outfit details, `neeko.vrm` encodes 24 textures via `KHR_texture_basisu` (Basis Universal UASTC+Zstd / ETC1S with full mip chains) and resizes the VRM thumbnail (`2048×2048 → 256×256` PNG):

| Texture Tier | Count | Policy | Decoded GPU VRAM |
| :--- | :---: | :--- | :---: |
| **VRM Thumbnail** (`Thumbnail`) | 1 | `2048×2048 → 256×256` PNG (lossless `VRMMetaLoaderPlugin` compat) | `0.33 MB` *(was `21.33 MB`)* |
| **Utility / MatCap / Masks** (`<= 256px`) | 7 | Kept lossless PNG (`OutlineMask`, `Blush`, `MatCap`, `8×8` fallbacks) | `0.54 MB` |
| **Primary Outfit / Face / Eyes / Hair** | 17 | Full native resolution KTX2 **UASTC + Zstd** (`1 byte/texel × 4/3`) | `15.00 MB` |
| **Body Skin / Secondary Cloth / Normals** | 4 | `2048×2048 → 1024×1024` Lanczos3 + KTX2 **UASTC + Zstd** | `5.33 MB` |
| **Emissive Masks & Flat Face Normal** | 3 | KTX2 **ETC1S** (`_05` flat normal `1024→256`, emissive masks native) | `1.08 MB` |
| **Total (32 Embedded Images)** | **32** | **Conservative GPU VRAM (`<= 30 MB` CI budget guard)** | **`22.29 MB`** *(was `176.54 MB`, **-87.4%**)* |

- **Runtime Transcoder**: `apps/client/public/basis/{basis_transcoder.js,basis_transcoder.wasm}` (copied from `three/examples/jsm/libs/basis/`) loaded via `attachKtx2Loader(loader, renderer)` in `apps/client/src/scene/vrm/ktx2-loader.ts`.
- **Reproducible Slimming**:
  ```bash
  node scripts/slim-neeko-vrm.mjs
  ```
  Supports `--input <path>`, `--output <path>`, and `--dry-run`. Automated header/VRAM/morph-target verification lives in `apps/client/src/scene/__tests__/public-assets-integrity.test.ts`.

### 1.1 Shape-Key-Safe Face Normal Transfer (Blender 5.3)

Applying `DATA_TRANSFER` directly to a `Face` mesh that carries 60 shape keys (59 morph targets) either errors out or corrupts facial blendshapes. Use this non-destructive transfer workflow instead:

1. **Gradient Vertex Group (`VG_FaceNormalSmooth`)**:
   - Create `VG_FaceNormalSmooth` on `Face` covering **pure skin only** — strictly exclude eyeballs, eyebrows, eyeliner, and mouth interior.
   - Weights: forehead & cheeks `0.86–0.92`; nose bridge centerline `~0.48` (preserves playful 3/4-profile nose shadow); jaw/neck seam feathered to `0.0`.
2. **Temporary Proxy Transfer & Writeback**:
   - Duplicate `Face` into a temporary object (`tmp_obj`) and call `shape_key_clear()`.
   - Add a `DATA_TRANSFER` modifier on `tmp_obj` targeting smooth ellipsoid `FaceNormalProxy`:
     - Data type: `CUSTOM_NORMAL`
     - Mapping: `POLYINTERP_NEAREST`
     - `mix_factor = 0.85`
     - Vertex group: `VG_FaceNormalSmooth`
   - Evaluate/apply on `tmp_obj`, read Blender 5.3 `tmp_obj.data.corner_normals`, and write back non-destructively onto the original `Face` mesh via `face_obj.data.normals_split_custom_set(normals)`.
   - Delete `tmp_obj` and `FaceNormalProxy`, preserving all 59 relative morph targets intact.

### 1.2 5-Tier MToon Grading & 3-Material Outline Pruning

- **5-Tier MToon Material Separation**:
  1. **Skin** (`Face_00_SKIN`, `Body_00_SKIN`): e.g. `Face_00_SKIN` `shade_color=(0.88, 0.67, 0.65)`, `shift=-0.10`, `toony=0.78`, `gi=0.68`.
  2. **Hair** (`Hair_00_HAIR`): `128x128` angel-ring MatCap highlight.
  3. **Matte Cloth** (`Tops_01_CLOTH_01`, `Tops_01_CLOTH_02` apron/collar/cuffs): `base_color=(0.82, 0.81, 0.85, 1.0)`, `shade_color=(0.60, 0.59, 0.76)`, `gi=0.72`; `64x128` stocking gradient with cylindrical UVs.
  4. **Hard-Specular Accessories**: 12-face thin glass lenses, metal frames, headphones.
  5. **High-GI Eyes & Emissive Nodes**: eye highlights + `Neeko_Accessories_MToon` (`Neeko_Acc_Emissive` mask for `Accessory_InternBadge` idle `0.72` / thinking pulse / alert `1.45`).
- **Clear Spurious Emissive**: Zero out unintended `emissive_factor = (1, 1, 1)` on non-emissive MToon cloth/stocking/ribbon materials so white fabrics never wash out.
- **3-Material Outline Pruning**:
  - Enable `worldCoordinates` MToon back-face outline pass **only** on 3 core silhouette materials:
    1. `Face_00_SKIN` (`outline_width=0.00055` paired with `256x256` nose/mouth suppression mask `Neeko_Face_OutlineMask`)
    2. `Tops_01_CLOTH_01`
    3. `Tops_01_CLOTH_02`
  - Disable outline double-pass on `Hair_00_HAIR` and `Body_00_SKIN` (use rim lighting and low-contrast edges instead), and avoid pure-black or overly thick outline strokes.

### 1.3 Single-`Body` `castShadow` & Lighting / Bloom Pipeline

- **Single-Mesh Shadow Caster**: In `VrmAvatar`, enable `castShadow = true` **only** on the non-outline `Body` main mesh. Keep `castShadow = false` on `Face`, `Hair`, accessories, VFX meshes, and all MToon outline meshes (avoids doubling shadow-pass triangle counts).
- **Face Shadow Isolation & Blob Shadow**: Default `faceReceiveShadow = false` to eliminate jagged cheek shadow artifacts; lift `blobShadowRef` dynamically to seated surface height (`0.383` on sofa, `0.44` on desk stool).
- **Color & Selective Bloom (`AgXToneMapping` + `1.35`)**:
  - Default renderer tone mapping: `THREE.AgXToneMapping` (`exposure = 1.02`).
  - `UnrealBloomPass` threshold raised from `1.05` to **`1.35`** (`strength = 0.24 / 0.30`). Boost HDR emissive intensity on neon strips, desk lamp filament, and `InternBadge` so only true HDR emitters glow softly while the white maid apron and skin never clip.
- **9-in-1 LookDev QA Suite**: Collapsible panel in `CreatorDrawer` (`Look` tab) offering lighting presets (`studio` / `sunset_room` / `night_lamp`), tone mapping toggle, spherical light turntable, `28°/34°/45°` isometric FOV, lossless silhouette/unlit color-block overrides, monochrome sketch, face shadow toggle, on-demand `BloomGuardPass` (`enabled = false` when closed for zero idle overhead), and `0.1x–1.0x` slow-mo.

### 1.4 Mobile Telemetry Reference Envelope

Observed `390×844` mobile browser measurements under LookDev V2:
- **Work Mode (`34°` portrait / `90°·135°` turntable)**: `DC 55–56`, `TRI 51.6k`
- **Off-Duty + `night_lamp`**: `DC 54–55`, `TRI 48.2k`
- **Reference Guardrail**: `DC <= 90`, `TRI <= 65k` (measured honestly by wrapping `composer.render()` with `gl.info.autoReset = false; gl.info.reset()` so `OutputPass` does not mask multi-pass draw calls).

---

## 2. Motion Sources & `.vrma` Retargeting Pipeline

All 7 custom motion slots (excluding `wave.vrma`, sourced from `VRMA_02` Greeting in `VRMA_MotionPack.zip`) are exported from Adobe Mixamo using the `Y Bot` rig into `apps/client/assets/mocap_inbox/*.fbx` (gitignored) and retargeted via Blender 5.3 into `apps/client/public/animations/*.vrma`.

Run baking via:
```bash
pnpm bake:vrma
```
Config lives in [scripts/retarget_config.json](../scripts/retarget_config.json) (driven by [scripts/retarget_mocap_to_vrma.py](../scripts/retarget_mocap_to_vrma.py)).

### 2.1 Global Mixamo Export Settings

- **Character Rig**: `Y Bot`
- **Format**: `FBX Binary (.fbx)` (`fbx7_2019`)
- **Skin**: `With Skin`
- **Frames per Second**: `30`
- **Keyframe Reduction**: `none`
- **Character Arm-Space**: `62` (prevents hand/forearm clipping against Neeko's white apron)

### 2.2 Downloaded Slots (`apps/client/assets/mocap_inbox/`)

| Target `.fbx` | Output `.vrma` | Mixamo Clip | Arm-Space | In Place | Trim | Raw Frames (30fps) | Selection & Retarget Notes |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `idle.fbx` | `idle.vrma` | `Happy Idle` (Var 1) | `62` | N/A | `0–100%` | 61 (`2.0s`, loop) | Gentle upright breathing sway; `armSpaceOffsetDeg: 5.0` |
| `walk.fbx` | `walk.vrma` | `Female Walk` | `62` | `true` | `0–100%` | 32 (`1.17s`, loop) | `In Place` avoids root drift; `armSpaceOffsetDeg: 6.0` |
| `sit_idle.fbx` | `sit_idle.vrma` | `Sitting Idle` | `62` | N/A | `0–100%` | 130 (`4.3s`, loop) | `sofa_sit` ground mode, `seatKneeExtendDeg: 36.0`, `runtimeSeatOffsetY: -0.22` |
| `hands_on_hips.fbx` | `hands_on_hips.vrma` | `Angry` (Standing Angrily) | `62` | N/A | `0–100%` | 218 (`19.17s`, loop) | Fallback for `Hands On Hips`; `armSpaceOffsetDeg: 3.5` |
| `stretch.fbx` | `stretch.vrma` | `Arm Stretching` | `62` | N/A | `0–100%` | 267 (`8.87s`, once) | Natural arm stretch; `armSpaceOffsetDeg: 4.0` |
| `trip_recover.fbx` | `trip_recover.vrma` | `Edge Slip` | `62` | N/A | `0–62%` | 47 of 75 (`1.53s`, once) | Trimmed at `~62%` (`46/74`) right after upright recovery; `centerStartXz: true` |
| `peek.fbx` | `peek.vrma` | `Look Around` (Nervously) | `62` | N/A | `0–100%` | 135 (`4.47s`, once) | Curious/nervous glance; `armSpaceOffsetDeg: 4.5` |
| *(VRMA Pack)* | `wave.vrma` | `VRMA_02` (Greeting) | — | — | — | `7.27s`, once | From `VRMA_MotionPack.zip` (other `VRMA_01/03–07` didn't fit target behavior slots) |

### 2.3 Capability & Asset Manifests

- [apps/client/public/animations/manifest.json](../apps/client/public/animations/manifest.json) — declares the 8 animation slots above (`optional: true` so missing binaries fall back cleanly to procedural `MotionTrackEngine`).
- [apps/client/public/models/neeko_capabilities.json](../apps/client/public/models/neeko_capabilities.json) (`v2.1.0`) — declares the 14 VRM 1.0 expression presets, 9 custom expressions/VFX (`blush`, `pout`, `smirk`, `star_eyes`, `dark_eyes`, `spiral_eyes`, `vfx_anger`, `vfx_question`, `vfx_bulb`), `work` / `off_duty` outfit nodes, badge emission states, animation slots, and the 5 choreographed combos (`tsundere_retort`, `eureka_flash`, `blank_out`, `flustered_intern`, `off_duty_ritual`).

---

## 3. Stage 2 Cel VRM & Hunyuan3D Part Replacement Workflow

- **Stage 2 Pipeline**: [scripts/blender/build_neeko_stage2_cel.py](../scripts/blender/build_neeko_stage2_cel.py) merges Route-B's body/outfits/hair (`assets/route-b/neeko_route_b_stage1_rigged.blend`) with clean quad face topology (`assets/redesign/gemini_catgirl_base.vrm`), builds the 3-part optical eye assembly, authors 18 VRM 1.0 presets + 23 custom expressions, and exports `assets/route-b/neeko_stage2_cel.vrm` (`<= 42k` tris per active outfit).
- **Priority Hunyuan3D Browser Regen Candidates**:
  1. `OutfitB_Gloves` — fingerless cyber gloves with **clearly separated open fingers** (A-pose/T-pose, palm down, avoiding Stage 1 webbed-finger artifacts).
  2. `Core_Hair` *(optional polish)* — single-shell sculpted twin-buns + periwinkle-to-pink aurora strands avoiding double-walled crown crease artifacts.
- **One-Command Swap**: Drop regenerated GLBs into `assets/redesign/hunyuan_inputs/replacements/<PartName>.glb` and run:
  ```bash
  "D:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background \
    --python scripts/blender/swap_hunyuan_part_stage2.py -- \
    --part OutfitB_Gloves \
    --input-glb assets/redesign/hunyuan_inputs/replacements/OutfitB_Gloves.glb
  ```

## Dual VRM candidates

2026-12-18 本地评审，详见 [双 VRM 视效与创意方案](DUAL_VRM_ART_DIRECTION.md)。本节只适用于候选，正式 manifest 和下载标签维持原值。

| 文件 | 原始 bytes → 候选 bytes | 单模型 DC / TRI 前后相同 | 候选 SHA-256 |
| --- | --- | --- | --- |
| neeko_v3.vrm | 19,792,976 → 24,569,564 (+24.1%) | 6 / 80,696 | `0c2f5a8d6977a7e48c81328ab238f5fa28f54296e4281a28dafdd999f4810bc0` |
| neeko_g4_v2.vrm | 25,271,104 → 24,578,376 (−2.7%) | 47 / 181,019 | `74b106d14b718de3d28817e05cfa69ebde4a7b26073bc11ffe220a6a99feb862` |

本机 `.eval-results/dual-vrm/` 中，source 为按正式 manifest 核验的原件，final/neeko_v3.vrm 和 release/neeko_g4_v2.vrm 为本轮候选。report/room.html 为房间对比页，report/index.html 保留上轮记录。最终 v3 内壁修正复用了本轮已编码的 KTX2，直接更新 POSITION 并重新封装，完整重建的 JSON 排列及文件哈希可能不同。完整性测试仅在对应候选存在时执行。重建需要匹配的 v3 原始贴图、G7 PNG 母版、Python NumPy/OpenCV/Pillow 和 slim-neeko-vrm.mjs 的本地编码依赖。取得改作授权后，在仓库根目录使用独立的新输出目录。

```powershell
$out = ".eval-results/dual-vrm/rebuild-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $out
python -I scripts/derived/build_dual_vrm.py --source .eval-results/dual-vrm/source --textures D:/charakuru-2.0.0/neeko_v3_base/tripo_final/textures --classic assets/derived/neeko_g7_v1/neeko_g4_v2_png.vrm --output $out
Get-FileHash "$out/*.vrm" -Algorithm SHA256
```

两份元数据均为 `allowRedistribution=false`、`modification=prohibited`。G7 另有 `avatarPermission=onlyAuthor` 和作者占位符 `__CHARAKIT_REVIEW__`。先核验作者、改作和公开再分发授权，在真机复核口腔、光照和热稳定性。经 DeferredApproval 确认新标签后才可发布，保留旧 Release。上传后回读校验字节数和 SHA-256，再同步 manifest 的 bytes、sizeMb、sha256、releaseTag 与 onboarding 下载测试。
