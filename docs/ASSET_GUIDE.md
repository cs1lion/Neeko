# Neeko 3D Asset & LookDev V2 Guide

Canonical reference for Neeko's VRM 1.0 character look-dev (`LookDev V2`), Blender 5.3 export pipeline, Mixamo-to-`.vrma` motion baking, and mobile rendering telemetry envelopes.

> **表现力优先原则**：本指南中的 Draw Call（`DC`）、三角面（`TRI`）与帧率数据均为**观测用遥测参考基线（Telemetry Reference）**，用于保障 iPhone 流畅度与散热，绝非以牺牲微表情、角色层次或活人感为代价的僵化红线。

---

## 1. LookDev V2 Character & Shader Craft

Source baseline: `neeko_lookdev_v2.blend` → `apps/client/public/models/neeko.vrm` (`~9.82 MB`, `36,454` mesh tris, `59` relative morph targets / `60` shape keys, `3` outline materials).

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
Config lives in [scripts/retarget_config.json](file:///d:/Neeko-project/scripts/retarget_config.json) (driven by [scripts/retarget_mocap_to_vrma.py](file:///d:/Neeko-project/scripts/retarget_mocap_to_vrma.py)).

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

- [apps/client/public/animations/manifest.json](file:///d:/Neeko-project/apps/client/public/animations/manifest.json) — declares the 8 animation slots above (`optional: true` so missing binaries fall back cleanly to procedural `MotionTrackEngine`).
- [apps/client/public/models/neeko_capabilities.json](file:///d:/Neeko-project/apps/client/public/models/neeko_capabilities.json) (`v2.1.0`) — declares the 14 VRM 1.0 expression presets, 9 custom expressions/VFX (`blush`, `pout`, `smirk`, `star_eyes`, `dark_eyes`, `spiral_eyes`, `vfx_anger`, `vfx_question`, `vfx_bulb`), `work` / `off_duty` outfit nodes, badge emission states, animation slots, and the 5 choreographed combos (`tsundere_retort`, `eureka_flash`, `blank_out`, `flustered_intern`, `off_duty_ritual`).

---

## 3. Stage 2 Cel VRM & Hunyuan3D Part Replacement Workflow

- **Stage 2 Pipeline**: [scripts/blender/build_neeko_stage2_cel.py](file:///d:/Neeko-project/scripts/blender/build_neeko_stage2_cel.py) merges Route-B's body/outfits/hair (`assets/route-b/neeko_route_b_stage1_rigged.blend`) with clean quad face topology (`assets/redesign/gemini_catgirl_base.vrm`), builds the 3-part optical eye assembly, authors 18 VRM 1.0 presets + 23 custom expressions, and exports `assets/route-b/neeko_stage2_cel.vrm` (`<= 42k` tris per active outfit).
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
