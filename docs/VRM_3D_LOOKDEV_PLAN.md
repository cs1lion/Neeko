# Gemini Catgirl Neeko — VRM 1.0 3D LookDev & Character Architecture Plan

> **Status**: Pre-Sculpting Master Architecture Spec (Phase 5C / Gemini Catgirl Redesign)
> **Pipeline Target**: Blender 5.3+ → `neeko_gemini_lookdev.blend` → `neeko.vrm` (VRM 1.0) → Three.js / R3F
> **Companion Specs**: [docs/FACIAL_EYE_RIG_SPEC.md](file:///d:/Neeko-project/docs/FACIAL_EYE_RIG_SPEC.md) · [docs/ASSET_GUIDE.md](file:///d:/Neeko-project/docs/ASSET_GUIDE.md)
> **Guiding Principle**: **表现力优先 (Expressiveness First)** — Keep `DC <= 90`, `TRI <= 65k` on `390×844` mobile as honest telemetry guardrails while allocating geometric and shader density where the eye actually looks (face, eyes, hair silhouette, upper torso).

---

## 1. Unified Proportion Lock & Framing Calibration

Replaces the earlier `1.4313 m` (`hipsY = 0.7915 m`, `headY = 1.2209 m`) Neeko 2.0 baseline with unified **Gemini Catgirl** proportions shared 1:1 between **Outfit A (Off-Duty Full Ornate)** and **Outfit B (Work Holo-Tech)**:

| Metric | Target Spec | Engineering & Camera Notes |
| :--- | :--- | :--- |
| **Head-to-Body Ratio** | **`5.8 – 6.0` heads** (youthful agile anime proportions) | Avoids super-deformed chibi bobble-head while preserving cute catgirl agility. |
| **Total Height (with Cat Ears + Ahoge)** | **`~1.50 – 1.55 m`** (`CAMERA SAFE TOP (CAT EARS)`) | Crown of head sits around `~1.41–1.43 m`; cat-ear tips reach `~1.50 m` and ahoge apex `~1.54 m`. Preserve at least `8–10%` top margin in `closeup` / `bust` framing so ears/ahoge never clip under HUD pills. |
| **Upper-Arm : Forearm Ratio** | **`1 : 1` balanced limb segments** | `ELBOW` lands cleanly halfway between shoulder joint and wrist; eliminates stubby-forearm VRoid artifact. |
| **Arm Reach / Fingertip Drop** | **Middle fingertips reach upper-mid thigh (`FINGERTIPS`)** | Matches natural standing silhouette and ensures `hands_on_hips`, `wave`, and `stretch` `.vrma` retargets align cleanly. |
| **Shoulder Width** | **Balanced girl shoulder width** | Broadened slightly vs legacy narrow VRoid base so shoulders visually support the wide **twin coiled side buns** without looking neckless or bobble-headed. |
| **Hips / Waist / Hem / Floor** | Identical `WAIST`, `HEM`, and `FLOOR (y = 0.000)` across Outfit A & B | Skirt hem hits mid-upper thigh (`~0.14 m` below hip joint) with opaque safety shorts underneath for `sit_idle` safety. |
| **Downstream Motion Re-Bake Hook** | Update `headHeightOffsetM` & `scripts/retarget_config.json` | After VRM export, update `headHeightOffsetM` in `GazeEngine` (via `asset.metrics.headY`) and re-verify `standingHipsHeightM` / `sofaSeatHeightY` in `retarget_config.json` via `pnpm bake:vrma`. |

---

## 2. Geometry Budget: "80% Above Chest" + Smart Lower Subtraction

Keep total character triangle count around **`~38k–44k` tris** (leaving generous room inside the **`<= 65k` room triangle guardrail** for the Cyber-Neon / Astral Loft props):

### 2.1 High-Density Hero Zone (`80%` Visual Detail Above Chest)
- **Face & 3-Part Eye Assembly** (`~7.5k–9k` tris): Smooth jawline, clean nose-shadow bridge, `18+` segment upper lashes, `二重` crease, concave iris dishes, convex cornea domes, floating highlight/star planes, and `T1` micro-expression topology (`FACIAL_EYE_RIG_SPEC.md`).
- **3-Tier Hair + Cat Ears + Ahoge** (`~11k–13k` tris): Sculpted coiled side buns with braided bevel relief, 3-tier layered locks, articulated cat ears (`J_Sec_CatEar_L/R`) with tufted inner fur cards, and crisp ahoge.
- **Collar, Clavicle & Chest Hero Focal Pieces** (`~4.5k–6k` tris):
  - **Outfit A**: Sculpted stand-up indigo collar with visible inner rim thickness, clean clavicle/upper-chest skin separation, faceted **4-point `✦` crystal chest keyhole brooch**, and ruffled top border.
  - **Outfit B**: Tailored jacket with **solidified thick lapels**, glowing cyan/pink `>_` sleeve terminal patch, `✦` lapel pin, and starry inner neckline showing collarbones.
- **Hairpin & Ear-Cuff** (`~1.2k` tris): Faceted dual-tone iridescent `✦` hairpin + compact hanging mini-star chain (`3` links, short drop to prevent wild shoulder clipping) + delicate single-ear star ear-cuff.

### 2.2 Smart Lower-Body Subtraction (Clean Silhouettes, Zero Tangle)
- **Belt-Hugging Gold Waist Chains (Outfit A)**: Do **not** build loose physics-simulated chain links below the waist! Model the double gold waist chains and `✦` pendants **curved snugly against the skirt waist belt contour**, sharing the skirt's bone/SpringBone weights (`0` extra SpringBone chains, `0` interpenetration during `walk` or `sit_idle`).
- **Alpha-Cutout Lace Edges**: Use high-detail **alpha-cutout (`MASK` / `alphaCutoff`) textures** (`assets/redesign/accessories_prep/textures/neeko_lace_alpha_and_skirt_trim.png`) on low-poly curved petticoat/cuff/collar trim strips instead of high-poly modeled lace loops — achieving crisp eyelet detail at **~1/10th the triangle cost**.
- **Toggleable `work` Holo-Tech Blendshapes (`Accessory_HoloUI`)**:
  - In Outfit B (`work`), support lightweight translucent floating accents near the shoulder/ear & forearm/hand: **floating 4-point `✦` orbit trail + mini pixel-cat / `>_` holographic code frame** (sourced from `neeko_holo_ui_and_earclip_sprites.png`).
  - Pack all holo cards into a single shared `Accessory_HoloUI` mesh (`1` Draw Call, parked inside upper chest via `HOLO_HIDE` shape key or toggled via `outfitPresets.work` node visibility so Off-Duty mode pays **0 Draw Calls**).

---

## 3. 3-Tier Hair Volume & Solidified Garment Rim Thickness

### 3.1 3-Tier Hair Volume Architecture
Avoid flat VRoid ribbon sheets by constructing hair in **three distinct radial layers**:
1. **Tier 1 — Base Volume Silhouette**: Solid closed inner cap + sculpted rear/side mass + twin coiled side buns establishing readable profile and `VG` head silhouette.
2. **Tier 2 — Mid Wave Strands**: Medium curved extruded tubes/ribbons (`4–6` cross-section segments with subtle central ridge) forming the periwinkle-to-lavender-to-pink cascading S-waves (`SpringBone` chains with chest/shoulder colliders).
3. **Tier 3 — Fine Wispy Locks & Translucent Front Bangs (`透眉透眼`)**: Thin tapered accent strands framing cheeks, coiled buns, and ears, plus **4–6 semi-translucent forehead bang tips** (`alpha 0.42–0.65` gradient) allowing eyebrows and `二重` creases to remain visible through bangs.

### 3.2 Garment Rim Thickness (No Paper-Thin Planes)
All key garment edges must carry real beveled/solidified thickness (`1.5–3.0 mm` in world space) so rim lights and MToon shading catch crisp anime edges:
- **Outfit A**: Stand-up collar edge (`2.2 mm`), upper-arm and wide flared sleeve cuffs (`2.5 mm`), pointed starry overskirt hem (`2.0 mm`), and ankle boot folded cuffs (`2.5 mm`).
- **Outfit B**: Cropped jacket **lapels & bottom hem (`3.0 mm`)**, rolled sleeve cuffs (`2.5 mm`), pleated skirt neon-trimmed hem (`2.0 mm`), fingerless glove cuffs (`1.5 mm`), and boot tongues/cuffs (`2.5 mm`).
- **Culling Rule**: Delete unseen interior backfaces behind solidified rims (keep only outer face + `2–3 mm` return lip) to preserve thickness visuals without doubling garment polygon count.

---

## 4. MToon Shader, MatCap Layering, Emission & Outline Rules

### 4.1 6-Tier MToon Material & MatCap Matrix
Build on LookDev V2's 5-tier grading (`ASSET_GUIDE.md` §1.2) with Gemini Catgirl MatCap & crystal upgrades while keeping spurious `emissive_factor` at `(0,0,0)` on non-glowing cloth/skin:

| Tier | Target Surfaces | MToon Base / Shade / Shift / Toony | MatCap / Emission / Rim Spec |
| :--- | :--- | :--- | :--- |
| **1. Skin & SSS Blush** | `Face_00_SKIN`, `Body_00_SKIN` | Warm porcelain base; `shade=(0.86, 0.65, 0.68)`, `shift=-0.10`, `toony=0.78`, `gi=0.68` | Subtle rosy SSS tint baked into diffuse at **fingertips, knees, ear tips, inner ears, nose tip, and clavicles**. `faceReceiveShadow = false`. |
| **2. 3-Tier Aurora Hair** | `Hair_00_HAIR` + `Hair_BangsAlpha` | Periwinkle `#7E7AE6` → lavender `#A78BFA` → pink `#F472B6`; `shade=(0.45, 0.36, 0.62)`, `shift=-0.14`, `toony=0.72` | **Angel-Ring MatCap** (`128×128` cyan-lavender sheen band) + soft cyan/pink Fresnel rim. |
| **3. Matte Astral Cloth & Lace** | Indigo tops, jackets, overskirt, petticoats, lace trim | Midnight indigo `#1E2044` w/ subtle hidden dark-indigo star print; `shade=(0.12, 0.11, 0.28)`, `shift=-0.08`, `toony=0.84` | **Zero** MatCap sheen on matte fabrics; **Cloth Fold AO** baked into base texture; `alphaMode: MASK` on eyelet lace. |
| **4. Soft Silk & Stockings** | Rear violet bow, thigh-high stockings, inner ruffles | Satin indigo/violet; `shade=(0.24, 0.18, 0.42)`, `toony=0.76` | **Soft Silk MatCap** (`0.22–0.32` factor) giving smooth vertical thigh-high highlight falloff & ribbon sheen. |
| **5. Metallic & Crystal Gems** | `✦` hairpin, chest keyhole `✦`, ear-cuff, waist chains, garter buckle, glasses rim | Gold `#F3C969` / prismatic cyan-violet-pink crystal | **Metallic MatCap** (`Neeko_HardSpec_MatCap`) on gold chains/glasses; **Dual-Tone Crystal MatCap** (magenta-cyan iridescent gradient) on `✦` gems; `12`-face thin glass lenses (`alpha = 0.09`). |
| **6. Emissives & Multi-Layer Eyes** | `>_` badge/sleeve patch, `star_eyes`, headset LED ring, Outfit B skirt neon hem, `HoloUI` | `gi=0.95`, `shading_shift=0.60`, `emissive_factor` cleared unless masked | Dedicated **Emission masks** driving `1.40–1.85` HDR intensity so only true Gemini emitters kiss the `1.35` `UnrealBloomPass` threshold under `AgXToneMapping`. Dual Fresnel rim modulated via `VrmAvatar` (`cyan` + `pink-violet`). |

### 4.2 Colored Outlines & Vertex-Color Suppression
- **NO Pure-Black `(0,0,0)` Outlines**: Use deep navy/dark-purple `(0.10, 0.09, 0.22)` on primary garment/hair outlines (`outline_width_factor = 0.00060–0.00072`) and warm plum-cocoa `(0.24, 0.14, 0.20)` on `Face_00_SKIN` (`0.00050`).
- **Outline Masking (`Col_OutlineWeight` / `Neeko_Face_OutlineMask`)**: Suppress outlines to `0.00–0.05` around eyes, lashes, mouth corners, nostrils, and clavicles; keep `1.0` along jawline, cheeks, jacket lapels, and skirt silhouettes. Keep MToon outline pass pruned to `<= 4` core silhouette materials (`Face_00_SKIN`, `Outfit_Tops`, `Outfit_Skirt`, optional `Hair_Base`) so outline draw calls stay comfortably under `DC <= 90`.

---

## 5. Hand-Painted Texture Density Plan

Coordinate with `assets/redesign/accessories_prep/textures/` so UV texel density prioritizes above-chest focal points:

| Texture / Atlas | Resolution | UV / Density Focus | Hand-Painted / Procedural Details |
| :--- | :---: | :--- | :--- |
| **Face & Skin Diffuse** | `2048×2048` | `65%` UV area dedicated to face, nose, lips, ears & clavicle | Subsurface scatter rosy tints on cheeks, nose tip, ear tips/inner-pinna, clavicles, fingertips, and knees (`neeko_skin_sss_and_cloth_ao_guide.png`). |
| **Heterochromia Iris & Highlights** | `1024×1024` | `512×512` per iris + crisp highlight/mask tiles | `gemini_eye_iris_and_highlights.png`: viewer-left magenta-pink `#F43F98` + viewer-right amber-gold `#F5A623` + nebula flecks + `star_eyes` + `dark_eyes` mask. |
| **Hair Aurora Diffuse** | `1024×1024` | Vertical V-axis gradient + strand AO | Smooth periwinkle → lavender → rose-pink root-to-tip gradient, crisp hair-strand shadow grooves, and alpha edge fade for `透眉` forehead tips. |
| **Garment Separates & Lace** | `2048×2048` + `1024×1024` trim | High-res collar, lapels, star patterns, pleated folds | Subtle hidden **dark-indigo micro-star pattern** in skirt/top weave, baked **cloth fold AO** along pleats & cuffs, `neeko_lace_alpha_and_skirt_trim.png` eyelet alpha + Outfit B aurora neon skirt hem. |
| **Accessories, Gems & Holo UI** | `1024×1024` each | `gemini_star_emblem_atlas.png` + `neeko_holo_ui_and_earclip_sprites.png` | Crisp 4-point `✦` gem facets, glowing `>_` terminal badge, open-band headset ring, and toggleable Outfit B holo code/pixel-cat cards. |
| **Eye/Head VFX Atlas** | `1024×1024` | `Neeko_VFX_Atlas.png` (4×2 grid) | `star_eyes`, `dark_eyes`, `spiral_eyes`, `tear_glint`, `vfx_anger`, `vfx_question`, `vfx_bulb`. |

---

## 6. Verification Gates for Future Blender Build

When Blender sculpting & LookDev (`lookdev_v2` / `v3` script) runs against this plan:
1. **Structural Gate**: `inspect_vrm_glb.py` confirms VRM 1.0 valid GLB, `~1.50–1.55 m` cat-ear bounds, `<= 45k` character tris (`<= 65k` in room), zero unintended `emissiveFactor=(1,1,1)`, and all `T1` custom expressions registered.
2. **Silhouette & Framing Gate**: Multi-angle Blender EEVEE AgX renders (`front`, `3/4`, `side`, `back`, `closeup`, `8-expression contact sheet`) verify `透眉` brow readability, 3-part eye parallax, solidified garment rims, and belt-hugging chain cleanliness.
3. **Live Browser QA Gate (`390×844` + Desktop)**: `DC <= 90`, `TRI <= 65k`, smooth `sit_idle` / `walk` / `hands_on_hips` without lace or chain clipping, and clean `work` ↔ `off_duty` holo/glasses/headset toggling.
