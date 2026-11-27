# Gemini Catgirl Neeko — Face, Eye, Cat-Ear & Ahoge Rig Specification

> **Status**: Design & Pre-Sculpt Specification (Phase 5C / Gemini Catgirl Redesign)
> **Pipeline Target**: Blender 5.3+ → VRM 1.0 (`VRMC_vrm`) → Three.js / React Three Fiber (`@pixiv/three-vrm`)
> **Companion Spec**: [docs/VRM_3D_LOOKDEV_PLAN.md](file:///d:/Neeko-project/docs/VRM_3D_LOOKDEV_PLAN.md)
> **Guiding Principle**: **表现力优先 (Expressiveness First)** — Telemetry targets (`DC <= 90`, `TRI <= 65k` on `390×844` mobile) are observation guardrails, never excuses to flatten eye life, micro-expressions, or catgirl silhouette aliveness.

---

## 1. Visual & Runtime Baseline

### 1.1 Canonical Gemini Catgirl Face Identity
Derived from [ref_gemini_catgirl_portrait.jpg](file:///d:/Neeko-project/assets/redesign/gemini_catgirl_refs/ref_gemini_catgirl_portrait.jpg) and [gemini_neeko_v5_ornate_unified.jpg](file:///d:/Neeko-project/assets/redesign/proposals/gemini_neeko_v5_ornate_unified.jpg):
- **Heterochromia (Strict Left/Right Convention)**:
  - **Viewer's Left / Character's Right (`J_Adj_R_FaceEye`)**: **Magenta-Pink** (`#F43F98` mid-iris, `#FFE1F0` lower crescent glow, deep plum-indigo `#2A1238` limbal ring, inner nebula flecks).
  - **Viewer's Right / Character's Left (`J_Adj_L_FaceEye`)**: **Amber-Gold** (`#F5A623` mid-iris, `#FFF3B0` lower crescent glow, deep burnt-umber `#3B1A0E` limbal ring, inner nebula flecks).
- **Specular Highlights**: Dual crisp white highlights on every default/warm frame — large rounded oval/teardrop primary highlight at upper-left (`~10 o'clock`), small crisp dot secondary highlight at lower-right (`~4 o'clock`), resting inside a multi-layer cornea/highlight assembly.
- **Mouth & Cheek Signature**: Soft rosy-peach oblique cheek blush (`Neeko_Blush`) paired with subtle `:3` cat-lip upturn (`cat_smile`) at rest/happy, expanding into asymmetric `smirk` or puffed `pout`.
- **Framing & Brow-Peek Silhouette**: 3-tier periwinkle-lavender-pink hair with **wispy translucent front bangs (`透眉透眼`)** revealing eyebrow expressions & `二重` (double-eyelid) creases cleanly, twin coiled side buns, prominent curved top **ahoge**, and articulated **cat ears** (one ear accented with a delicate **iridescent 4-point star ear-cuff/earring**).

### 1.2 Current Codebase Hooks (Verified Baseline)
- **LookAt & Gaze Cascade**: [gaze-engine.ts](file:///d:/Neeko-project/apps/client/src/engine/gaze-engine.ts) runs a `0.01s` ring-buffer biomechanical chain (`80ms eye -> 200ms head -> 400ms torso`), clamping eye rotation to `MAX_EYE_YAW_RAD = 0.28` (`~16°`) and `MAX_EYE_PITCH_RAD = 0.20` (`~11.5°`), plus micro-saccades (`saccadeTimerSec = 0.85–3.2s`, amplitude `±0.11` X / `±0.07` Y normalized). [VrmAvatar.tsx](file:///d:/Neeko-project/apps/client/src/scene/VrmAvatar.tsx#L774-L778) disables `vrm.lookAt.autoUpdate` and writes `vrm.lookAt.yaw` / `pitch` in degrees.
- **Facial Micro-Life**: [facial-micro-life.ts](file:///d:/Neeko-project/apps/client/src/engine/facial-micro-life.ts) layers warm baseline (`relaxed: 0.08`, `happy: 0.065`), breathing-synced `±5%` channel modulation, downward gaze eyelid droop (`0.10–0.22` into `blink`), upward eye brighten (`+0.045` into `surprised`), mouse proximity micro-reaction (`0.25s`), idle ripples (`squint`, `sigh`, `mouth_uptick` every `6–12s`), and `asymmetryPhase` eyelid offset.
- **Expression Synthesis & VFX**: [expression-mapper.ts](file:///d:/Neeko-project/apps/client/src/engine/expression-mapper.ts) maps 12 logical channels (`neutral`, `happy`, `angry`, `sad`, `relaxed`, `surprised`, `blink`, `blinkLeft`, `blinkRight`, `blush`, `pout`, `smirk`), 5 vowel visemes (`aa`, `ih`, `ou`, `ee`, `oh`), 3 eye VFX (`star_eyes`, `dark_eyes`, `spiral_eyes`), and 3 head VFX (`vfx_anger`, `vfx_question`, `vfx_bulb`).
- **LookDev V2 Blender Rules**: [lookdev_v2_neeko_v2.py](file:///d:/Neeko-project/scripts/blender/lookdev_v2_neeko_v2.py) and [ASSET_GUIDE.md](file:///d:/Neeko-project/docs/ASSET_GUIDE.md) enforce shape-key-safe `VG_FaceNormalSmooth` custom normal transfer on pure skin only, `Neeko_Face_OutlineMask`, `faceReceiveShadow = false`, and `AgXToneMapping` (`exposure = 1.02`) + `UnrealBloomPass` (`threshold = 1.35`).

---

## 2. True 3-Part Eye Anatomy, Optical Parallax & Normal/Outline Control

### 2.1 True 3-Part Eye Assembly (Concave Iris Dish + Convex Cornea + Floating Highlight/Star Plane)
Pure convex anime eye spheres look flat and clip eyelids at `±16°` yaw / `±11.5°` pitch; a single concave dish lacks wet glass gloss at grazing 3/4 angles. Build a **true 3-part optical assembly** (backed by a recessed sclera cup) per eye for genuine multi-layer parallax as the head or eyes turn:

| Part / Layer | Mesh & Material | Geometry & Depth Spec (Relative to Dish Rim `Y = 0`) | Optical & Clipping Role |
| :--- | :--- | :--- | :--- |
| **Backdrop: Sclera Socket** | `Face` (`N00_000_00_EyeWhite_00_EYE`) | Gently curved shallow cup (`R ≈ 26 mm` effective radius), recessed **`-1.8 to -2.4 mm`** behind upper lash rim. | Anchors medial/lateral canthus seams to skin; prevents sclera corner clipping during `blink`, `pout`, or `eyeSquint`. |
| **Part 1: Concave Iris Dish + Recessed Pupil** | `Face` (`N00_000_00_EyeIris_00_EYE`) | **Concave paraboloid dish** (`depth = -0.95 to -1.25 mm` inward at center pupil, `16` radial × `4` concentric rings). Pivot `J_Adj_L/R_FaceEye` placed **`2.6 mm` behind** the dish rim. Inner 2 rings recessed extra `-0.25 mm` for pupil. | Creates classic anime "following-iris" depth parallax when viewed from 3/4 angles; concentric rings enable clean radial vertex morphs (`pupil_dilate`, `pupil_focus`) with zero Z-fighting. |
| **Part 2: Slightly Convex Transparent Cornea Dome** | `Face` (`N00_000_00_EyeCornea_00_GLASS`, `alphaMode: BLEND`) | Smooth **convex low-poly spherical cap** (`+0.55 mm` outward apex over the iris aperture, `12×3` ring grid, `alpha ≈ 0.08–0.14`, thin Fresnel rim sheen / subtle MatCap gloss, **zero** outline, `castShadow = false`, `depthWrite = false`). | Refracts/catches room HDR & key-light gloss across the curved dome independent of the recessed concave iris, creating true liquid-eye optical separation during head turns! |
| **Part 3: Floating Highlight & 4-Point Star Plane** | `Face` (`N00_000_00_EyeHighlight_00_EYE`) + `Neeko_VFX` (`star_eyes` quad) | Curved non-clipping front card floating **`+0.35 mm` in front of the iris rim** (`0.20 mm` **inside** the cornea dome apex, `0.35 mm` **behind** the closed upper-lid sweep). | Gives crisp parallax separation *between* the recessed iris and outer cornea dome; supports `useFrame` saccade micro-jiggle (`±0.28 mm`) and clean `Fcl_EYE_Highlight_Hide` tucking for `dark_eyes` / `star_eyes`. |

> **LookAt Bone Calibration (`VRMC_vrm.lookAt`)**:
> Keep `type: "bone"` on `J_Adj_L_FaceEye` and `J_Adj_R_FaceEye`. Calibrate `rangeMapHorizontalInner: 9°`, `rangeMapHorizontalOuter: 13°`, `rangeMapVerticalUp: 10°`, `rangeMapVerticalDown: 10°` so `GazeEngine`'s `±16°` / `±11.5°` clamp drives full socket travel without exposing sclera borders. All 3 eye parts (`Iris`, `Cornea`, `Highlight`) weight `1.0` to `J_Adj_*_FaceEye` (with `Highlight` retaining additive local UV/morph micro-jiggle).

### 2.2 Eyelash Edge Loops, `二重` Crease & Translucent Bangs (`透眉透眼`)
- **Upper Eyelash Arch**: Minimum **18 edge-loop segments** across the upper lash curve (`FaceEyeline_00_FACE`), with tapered outer cat-eye wing (`+2.5 mm` lateral sweep) matching `ref_gemini_catgirl_portrait.jpg`.
- **Lower Eyelash Line**: **12–14 segments** with 2–3 crisp outer-corner accent lash ticks.
- **`二重` (Double-Eyelid) Crease**: Dedicated concentric loop **2.8–3.2 mm** above the upper lash line. During `blink`, `jito_half_lid`, and `eyeSquint`, translate the crease loop downward at `0.55×` the upper-lid delta so eyelids fold organically instead of stretching skin UVs.
- **Translucent Front-Bang Brow-Peek Mask (`透眉`)**:
  - In `ref_gemini_catgirl_portrait.jpg` and `v6`, wispy front bangs drape over the upper brow/eyelid zone. Keep the center/inner bang tips semi-translucent (`alpha 0.42–0.65` via gradient alpha mask on the inner-bang `HairFront` material slot, or thin alpha-cutout hair strands with `alphaMode: BLEND` on **only** the `~4–6` forehead tip strips, keeping `depthWrite: true` above threshold / `renderOrder` after `Face`) so **eyebrow tilt and `二重` creases read clearly through the hair** at both closeup and mobile `390×844` distances!

### 2.3 Vertex-Color Outline Masking & Deep-Indigo Tinting
Thick pure-black `(0,0,0)` outlines break delicate anime faces. Upgrade [lookdev_v2_neeko_v2.py](file:///d:/Neeko-project/scripts/blender/lookdev_v2_neeko_v2.py)'s outline pipeline as follows:
- **Colored Outlines (NO Pure Black)**:
  - **Skin (`Face_00_SKIN`, `Body_00_SKIN`)**: Warm plum-cocoa outline `(0.24, 0.14, 0.20)`, `outline_width_factor = 0.00050`.
  - **Hair & Astral Cloth (`Hair`, `Tops`, `Skirt`)**: Deep midnight-navy / dark-violet outline `(0.10, 0.09, 0.22)` — harmonizes with the Gemini `#1A1B3A`–`#9B72CB` palette without harsh ink halos.
- **Vertex-Color / UV Outline Suppression Mask (`Neeko_Face_OutlineMask`)**:
  - Encode outline width multiplier in `Face` vertex color (`Color Attribute` `Col_OutlineWeight`) AND/OR `256×256` `Neeko_Face_OutlineMask.png` (`outline_width_multiply_texture`):
    - **Zero (`0.00–0.05`)**: Eye sockets, upper/lower eyelash borders, `二重` crease, mouth corners/lips, nose bridge & nostrils, and sharp clavicle hollows (prevents black double-lines over lashes or `:3` mouth!).
    - **Ultra-Thin (`0.25–0.35`)**: Ear-rim folds and chin dimple.
    - **Full (`1.00`)**: Outer jaw contour, cheeks, and silhouette edges.
- **`VG_FaceNormalSmooth` Guardrail**: Strictly exclude `EyeWhite`, `EyeIris`, `EyeCornea`, `EyeHighlight`, `FaceEyeline`, `FaceBrow`, `FaceMouth`, and `二重` crease vertices from `VG_FaceNormalSmooth` so ellipsoid normal transfer only softens forehead/cheek/jaw skin.

---

## 3. VRM 1.0 Presets, Micro-Channels & Full 52-ARKit Parity Roadmap

### 3.1 Required VRM 1.0 Standard Presets
All 18 VRM 1.0 presets in [neeko_capabilities.json](file:///d:/Neeko-project/apps/client/public/models/neeko_capabilities.json) remain mandatory:
- **Emotions (6)**: `neutral`, `happy`, `angry`, `sad`, `relaxed`, `surprised`
- **Blinks (3)**: `blink`, `blinkLeft`, `blinkRight`
- **Lip-Sync Visemes (5)**: `aa`, `ih`, `ou`, `ee`, `oh`
- **LookAt (4)**: `lookUp`, `lookDown`, `lookLeft`, `lookRight`

### 3.2 Expanded Live Custom Channels (Gemini Catgirl Core)
Add these custom VRM 1.0 expressions on `Face` / `Neeko_Blush` / `Neeko_VFX`:

| VRM Custom Key | `Face` Shape Key(s) | Deformation & Biomechanical Role | Runtime Driver (`facial-micro-life` / `expression-mapper`) |
| :--- | :--- | :--- | :--- |
| `eyeSquintL` / `eyeSquintR` | `NEEKO_EYE_Squint_L/R` | **Duchenne lower-lid & upper-cheek push-up** (`+1.5 mm` Z lift on lower lid, cheek bulge). | Replaces raw `blinkLeft/Right` upper-lid drop on idle `squint` ripples; blends `0.35–0.65` into `happy`, `smirk`, `relaxed`. |
| `eyeWideL` / `eyeWideR` | `NEEKO_EYE_Wide_L/R` | Raises upper lid `+1.8 mm` & `二重` crease without forcing mouth open. | Driven by upward gaze (`eyePitch > 0`), proximity "noticed you", and `surprised` onset. |
| `jito_half_lid` | `NEEKO_EYE_Jito` | **Flat horizontal upper-lid drop** (`42%` aperture closure, level lash tangent). | Paired with `smirk` (`ジト目`), `dark_eyes`, or deadpan吐槽; yields to `blink`. |
| `pupil_dilate` | `NEEKO_PUPIL_Dilate` | Scales inner pupil ring outward (`1.28×` radius) & boosts inner iris glow. | Driven by affection, `star_eyes` warm-up, head-pat, `happy > 0.4`. |
| `pupil_focus` | `NEEKO_PUPIL_Focus` | Pinches pupil inward (`0.62×` radius) + slight iris shrink (`0.92×`) revealing crisp sclera ring. | Driven by `surprised` shock, alert warnings, or `task_focus` debugging stare. |
| `browInnerUp` | `NEEKO_BRW_InnerUp` | Lifts inner brow heads (`+2.2 mm`) into soft vulnerable/curious arch. | Combines with `sad`, `tear_glint`, `pout`, `vfx_question`. |
| `browOuterUpL` / `browOuterUpR` | `NEEKO_BRW_OuterUp_L/R` | Asymmetric outer-brow lift (`+2.0 mm`). | Drives curious tilt glance, `smirk` unilateral arch, `surprised`. |
| `browDownL` / `browDownR` | `NEEKO_BRW_Down_L/R` | Lowers & angles inner/mid brow down (`-2.0 mm`). | Combines asymmetrically for `smirk` or symmetrically for `angry` / `pout` / `dark_eyes`. |
| `cat_smile` | `NEEKO_MTH_CatSmile` | Crisp `:3` twin-arc cat mouth (`Fcl_MTH_SkinFung` refined w/ philtrum dip & upturned corners). | Blends `0.25` into `relaxed` baseline, `0.85` into `happy`/`smirk`, suppressed smoothly during speech (`lipSyncAmplitude`). |
| `pout` *(upgraded)* | `NEEKO_POUT` | Puffed lower cheeks (`-Y 4.6 mm`, `±X 3.2 mm`) + small `ω` cat-wiggle mouth + `browDown`. | Existing `pout` channel upgraded to catgirl cheek silhouette. |
| `smirk` *(upgraded)* | `NEEKO_SMIRK` | Unilateral `+X` `:3` uptick + fang hint (`Fcl_HA_Fung1_Up * 0.4`) + asymmetric brow. | Existing `smirk` + `hoverCuriosityBlend`. |
| `tear_glint` *(new)* | `Neeko_VFX:VFX_TEAR_GLINT` | Translucent lower-lid tear meniscus strip + corner bead highlight. | Combinable with `sad`, `blush`, `surprised`, or flustered `>_<`. |

### 3.3 Full 52-ARKit Blendshape Parity Roadmap
To future-proof Neeko for live iOS TrueDepth / webcam mocap (`VSeeFace` / `iFacialMocap` / WebRTC face tracking) while keeping runtime VRM size lean, implement ARKit parity in **3 clean tiers** (all shapes carved on `Face` from the same `Basis` topology):

| ARKit Group (52 Total) | Standard ARKit Shape Names | Neeko Implementation Strategy (VRM 1.0 & Custom Mapping) | Tier |
| :--- | :--- | :--- | :---: |
| **Eyes (14)** | `eyeBlinkLeft/Right`, `eyeLookDownLeft/Right`, `eyeLookInLeft/Right`, `eyeLookOutLeft/Right`, `eyeLookUpLeft/Right`, `eyeSquintLeft/Right`, `eyeWideLeft/Right` | `blinkLeft/Right` native VRM1; `eyeSquintL/R` & `eyeWideL/R` sculpted as custom shape keys (`Tier 1`); `eyeLook*` mapped to `J_Adj_L/R_FaceEye` bone rotations via `VRMC_vrm.lookAt` (zero extra morph targets needed, optional corrective lid droop via `eyePitch`). | **T1** |
| **Brows (5)** | `browDownLeft`, `browDownRight`, `browInnerUp`, `browOuterUpLeft`, `browOuterUpRight` | All 5 sculpted directly on `Face` (`NEEKO_BRW_*`) so asymmetric anime brows work independently of mouth presets. | **T1** |
| **Cheeks & Nose (5)** | `cheekPuff`, `cheekSquintLeft`, `cheekSquintRight`, `noseSneerLeft`, `noseSneerRight` | `cheekPuff` split/shared with `NEEKO_POUT` (`cheekPuff` isolated for mocap); `cheekSquintL/R` coupled into `NEEKO_EYE_Squint_L/R`; `noseSneerL/R` subtle upper-lip/nostril wrinkle (`0.8 mm` lift) for `angry`/`smirk` nuance. | **T2** |
| **Jaw & Tongue (5)** | `jawOpen`, `jawForward`, `jawLeft`, `jawRight`, `tongueOut` | `jawOpen` shares lower-jaw delta with `Fcl_MTH_A`; `jawLeft/Right/Forward` (`±1.5 mm` subtle anime jaw slide) + `tongueOut` (`blep` `:P` cat-tongue playful pose!) added in Tier 2. | **T2** |
| **Mouth Core & Smile/Frown (16)** | `mouthClose`, `mouthFunnel`, `mouthPucker`, `mouthLeft`, `mouthRight`, `mouthSmileLeft/Right`, `mouthFrownLeft/Right`, `mouthDimpleLeft/Right`, `mouthStretchLeft/Right`, `mouthPressLeft/Right`, `mouthUpperUpLeft/Right` *(see Lip/Roll below)* | `mouthFunnel` (`oh`), `mouthPucker` (`ou`), `mouthClose` (`Fcl_MTH_Close`) wired directly; split `mouthSmileL/R` (yielding unilateral `smirk` & `:3`), `mouthFrownL/R`, `mouthPressL/R`, `mouthLeft/Right` sculpted symmetrically/asymmetrically on `Face` (`T2–T3`). | **T2–T3** |
| **Lips & Chin Shrug (7)** | `mouthRollLower`, `mouthRollUpper`, `mouthShrugLower`, `mouthShrugUpper`, `mouthLowerDownLeft/Right`, `mouthUpperUpLeft/Right` | Sculpted in `T3` polish pass (`mouthShrugLower` enhances `pout` chin dimple; `mouthUpperUpL/R` reveals cat fang `Fcl_HA_Fung1_Up` cleanly during snarl/teasing!). | **T3** |

> **Runtime Budget Note**: `T1` (`14` new shape keys) ships in initial Gemini Catgirl Blender V1 bake for immediate autonomous/choreo payoff; `T2–T3` (`+28` lightweight localized mouth/jaw deltas, `4` look directions handled by eye bones) complete 52/52 ARKit mocap parity with negligible GLB size (`~0.35 MB` sparse morph deltas).

### 3.4 8-Panel Expression Matrix Recipe (Matching Proposal Sheet)
Each panel in `assets/redesign/proposals/gemini_neeko_eye_expression_sheet.jpg` maps to these deterministic channel weights:
1. **Living Neutral**: `relaxed: 0.12`, `cat_smile: 0.25`, `pupil_dilate: 0.15`, `asymmetryPhase` active, dual glossy highlights crisp.
2. **Sparkle `star_eyes`**: `star_eyes: 1.0`, `happy: 0.55`, `eyeSquintL/R: 0.35`, `cat_smile: 0.85`, `browOuterUpL/R: 0.45`, `blush: 0.40`.
3. **Happy Arch `^_^`**: `happy: 1.0` (`Fcl_EYE_Joy`), `eyeSquintL/R: 0.65`, `cat_smile: 0.95`, `blush: 0.50`.
4. **Smug `smirk` + Half-Lid `ジト目`**: `smirk: 0.90`, `jito_half_lid: 0.72`, `eyeSquintL: 0.25`, `browOuterUpR: 0.50`, `browDownL: 0.25`, `eyeYaw: -0.22 rad`.
5. **Tsundere `pout`**: `pout: 1.0`, `blush: 0.85`, `browDownL/R: 0.55`, `browInnerUp: 0.35`, `jito_half_lid: 0.20`, `eyeYaw: +0.20 rad`.
6. **Surprised / Focused Dilate**: `surprised: 0.85`, `eyeWideL/R: 0.90`, `pupil_focus: 0.85`, `browInnerUp: 0.70`, `browOuterUpL/R: 0.80`.
7. **`dark_eyes` Gloom / Deadpan**: `dark_eyes: 1.0`, `jito_half_lid: 0.55`, `browDownL/R: 0.45`, `sad: 0.25`, zero specular highlights (`Fcl_EYE_Highlight_Hide: 1.0`).
8. **Tearful Glint / Flustered `>_<`**: `tear_glint: 1.0`, `blush: 1.0` (crimson cheeks + bridge), `browInnerUp: 0.85`, `eyeSquintL/R: 0.50`, `oh: 0.22` (or `spiral_eyes: 1.0` dizzy alt).

---

## 4. Overlay & Shader Eye States & `useFrame` Dynamics

### 4.1 Eye VFX Layer Upgrade (`Neeko_VFX`)
- **Parenting & Curvature**: Bind left/right eye VFX quads `100%` to `J_Adj_L_FaceEye` / `J_Adj_R_FaceEye`, curved (`3×3` subdiv) at **`+0.20 mm` ahead of the iris dish rim** (nested safely inside the convex cornea dome so overlays never poke through eyelashes on 3/4 views).
- **Atlas & Draw Call Budget**: Pack `star_eyes`, `dark_eyes`, `spiral_eyes`, `tear_glint`, `vfx_anger`, `vfx_question`, `vfx_bulb` into **1** `1024×1024` RGBA `Neeko_VFX_Atlas.png` sharing **1** `Neeko_VFX_MToon` material (**+1 Draw Call total**).

### 4.2 Per-State Shading & Animation Rules
1. **`star_eyes` (Twinkling `✦`)**:
   - Mask `Fcl_EYE_Highlight_Hide = 1.0`; keep `Fcl_EYE_Iris_Hide` at **`0.0–0.30`** so the magenta-pink / amber-gold heterochromia iris rim stays visible behind the luminous 4-point Gemini `✦` star!
   - In `useFrame`, gently pulse scale/emissive (`1.0 + 0.08 * sin(elapsedSec * 7.5)`, counter-rotating `±4°`) with HDR emissive `1.42–1.60` (just kissing the `1.35` Bloom threshold).
2. **`dark_eyes` (Gloom / Deadpan)**:
   - Mask `Fcl_EYE_Highlight_Hide = 1.0` and drive `VFX_DARK_EYES` (smooth vertical alpha gradient: opaque deep `#141024` shadow across upper `52%`, fading smoothly over desaturated matte iris below). Zero emissive (`0,0,0`), suppressing cornea Fresnel sheen (`cornea.visible = false` or opacity `0` when `dark_eyes > 0.35`).
3. **`spiral_eyes` (`@_@`)**:
   - Mask `Fcl_EYE_Highlight_Hide = 1.0` + `Fcl_EYE_Iris_Hide = 1.0`. Spin UV/spiral phase at `±4.2 rad/s` in `useFrame` while active.
4. **`tear_glint` (Lower-Lid Shimmer)**:
   - Curved translucent meniscus strip (`4×2` quads per eye) parked behind sclera until `VFX_TEAR_GLINT` pops it `+0.3 mm` along the lower eyelash rim; animate horizontal caustic shimmer (`sin(elapsedSec * 5.2) * 0.12` UV-X, emissive `1.15–1.38`).

### 4.3 Highlight Micro-Jiggle Synced to Saccades (`useFrame`)
- **Signal**: `GazeEngine` micro-saccade impulse (`desiredEyeYaw - prevEyeYaw`, `desiredEyePitch - prevEyePitch`) + subtle breathing ripple (`sin(breathingPhase * 2.0) * 0.04`).
- **Zero-Allocation Spring**: Two pre-allocated `SpringScalar`s (`freq = 22 rad/s`, `damping = 0.42`) drive `EyeHighlight_00_EYE` `map.offset` (`±0.012` UV) or `NEEKO_HL_ShiftX/Y` (`±0.28 mm`) inside the `L3` floating highlight plane.
- **Gating**: Smoothly zero jiggle when `blink > 0.35`, `dark_eyes > 0.20`, or `spiral_eyes > 0.20`.

---

## 5. Cat-Ear, Ear-Cuff & Ahoge Synchronization Table

Gemini Catgirl Neeko uses **articulated cat ears** (`J_Sec_CatEar_L_01/02`, `J_Sec_CatEar_R_01/02`), a **single-ear iridescent star ear-cuff** (`J_Sec_EarCuff_01` parented to left cat ear rim, cleared from `Accessory_Headphones`), and a **top ahoge** (`J_Sec_Ahoge_01/02`).
Drive base bone rotations *before* `vrm.update(dt)` so `vrm.springBoneManager` supplies natural tip overshoot without fighting procedural pose offsets:

| Emotional / Gaze / Mode State | Cat-Ear Base Pitch (`X`), Roll (`Z`), Yaw (`Y`) | Ahoge Bounce / Tilt | Timing, Spring & Coupling Notes |
| :--- | :--- | :--- | :--- |
| **1. Warm Neutral & Living Gaze** | Upright alert (`pitch: 0°`, `roll: ±2°`), slow breathing sway `±1.5°`. | Slow idle bob (`±3°` at `0.5×` breathing phase). | Tip SpringBone stiffness `0.55`; ear-cuff sways passively (`0.42` stiffness). |
| **2. Saccade / Gaze Snap (`\|ΔeyeYaw\| > 0.08 rad`)** | **Micro-orientation twitch**: Leading ear perks `+4°` pitch & `3°` yaw toward gaze for `180 ms`. | Slight counter-lag (`-eyeYaw * 0.12 rad`) + spring rebound. | Fires on `GazeEngine` saccade / `pokeGlanceTimerSec`; decays in `0.22s`. |
| **3. Curiosity / `vfx_question` / Tilt** | **Asymmetric Radar**: One ear upright (`+8°`), opposite ear tilted back/out (`-10° roll`, `-6° pitch`). | Hook leans `+12°` toward `headRollRad` side. | Coupled to `browOuterUp` & `gazeCuriousHeadRollRad` (`±0.07 rad`). |
| **4. Happy / `star_eyes` / `eureka_flash`** | **Happy Ear Twitch**: Both ears perk `+10°` pitch with `6.5 Hz` double-flick (`±4°`) for `450 ms`. | `+15°` upward spring kick oscillating with `vfx_bulb`. | Coupled to `pupil_dilate` & `eyeSquint` smile onset. |
| **5. `task_focus` (Airplane Ears)** | **Focused Semi-Airplane**: Ears sweep slightly back & down (`pitch: -12°`, `roll: ±16°`) with micro-twitches on tool events (`badgeThinkingPulse`). | Forward concentrated dip (`-8°` pitch). | Signals deep coding/focus mode (`lifeMode === 'task_focus'`); snaps upright on completion! |
| **6. Smug `smirk` + `jito_half_lid`** | Half-back cool tilt (`pitch: -8°`, `roll: ±6°`), subtle single-ear flick on raised-brow side. | Lazy slow backward lean (`-6°`). | Matches dry teasing cadence. |
| **7. `pout` / Tsundere / `vfx_anger`** | **Full Airplane Flatten**: Ears fold back & out (`roll: ±28°`, `pitch: -18°`, `yaw: ∓12°`). | Rigid `+10°` perk with `11 Hz` irritation quiver when `vfx_anger > 0.2`. | Coupled to `browDown` & `gazeTarget.mode === 'avoid'`. |
| **8. Surprised / `trip_recover`** | `0–80 ms` snap back (`-14°`), `80–280 ms` high upright perk (`+16°`). | Exclamation boing (`+24°`) + damped overshoot. | Fires with `eyeWide` + `pupil_focus` + `browInnerUp`. |
| **9. `dark_eyes` Gloom / Sad** | Wilted droop (`roll: ±34°`, `pitch: -26°`), high drag (`0.85`). | Sags forward (`-22°`), zero bounce. | Suppresses idle ear twitches. |
| **10. Tearful `>_<` / Head-Pat Hover** | Shy half-flatten (`roll: ±20°`, `pitch: -12°`) with `4 Hz` flutter (`±3°`) during proximity hover. | Bashful forward curl (`-10°`). | Triggered by `mouseHoverActive` in face vicinity + `blush > 0.6`. |
| **11. Idle `ear_twitch` Ripple (6–12s)** | Single-ear `140 ms` crisp `14°` flick (`rng` L/R choice). | Sympathetic `3°` secondary bob. | Planned 4th `FacialMicroLifeRippleKind` for `quiet_living`. |

---

## 6. Pre-Sculpting Preparation Checklist (Before Blender Modeling)

- [ ] **Textures**:
  - [x] `assets/redesign/accessories_prep/textures/gemini_eye_iris_and_highlights.png` (`1024×1024` RGBA — magenta-pink & amber-gold irises, `star_eyes` `✦`, specular highlights, `dark_eyes` mask)
  - [ ] Upgrade `Neeko_VFX_Atlas.png` (`1024×1024` RGBA) adding `tear_glint` lower-lid shimmer tile + Gemini-palette `vfx_anger/question/bulb`
  - [ ] `Neeko_Blush_Tex.png` (`256×128` RGBA, oblique cheek strokes + subtle nose-bridge blush)
  - [ ] `Neeko_Face_OutlineMask.png` (`256×256` Non-Color) + `Col_OutlineWeight` vertex-color mask zeroing eye/mouth/nose/clavicle outlines
  - [ ] `HairFront` translucent inner-bang alpha-gradient mask (`透眉透眼`)
- [ ] **3-Part Eye & Topology Pre-Flight**:
  - [ ] Sclera cup (`-2.0 mm`), Concave Iris Dish (`-1.1 mm` + recessed pupil rings), Convex Transparent Cornea Dome (`+0.55 mm`), Floating Highlight/Star Card (`+0.35 mm`)
  - [ ] `18+` upper lash segments, `12+` lower lash segments, dedicated `二重` crease loop (`2.8–3.2 mm` above upper lash)
  - [ ] `VG_FaceNormalSmooth` strictly excluding eyes, cornea, lashes, brows, `二重` crease, and mouth interior
- [ ] **Skeleton & Shape Keys**:
  - [ ] `J_Sec_CatEar_L/R_01..02`, `J_Sec_EarCuff_01`, `J_Sec_Ahoge_01..02` registered in `VRMC_springBone`
  - [ ] `T1` custom shape keys (`eyeSquintL/R`, `eyeWideL/R`, `jito_half_lid`, `pupil_dilate`, `pupil_focus`, `browInnerUp`, `browOuterUpL/R`, `browDownL/R`, `cat_smile`, upgraded `NEEKO_POUT`, `NEEKO_SMIRK`, `VFX_TEAR_GLINT`, `NEEKO_HL_ShiftX/Y`)
  - [ ] Roadmap slots reserved for `T2–T3` (`38` remaining ARKit shapes including `tongueOut` `:P`)
