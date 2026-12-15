# Anime Lighting & Color Pipeline — Research + Root-Cause Audit Draft

> Scope: Neeko desktop rendering baseline (`NEEKO_BASELINE_PROFILE`, Three `0.187.0`, `@pixiv/three-vrm 3.5.5`) and the concurrent Anime Material Lab config (`apps/rendering-lab/experiments/anime-material-lab/src/config.ts`, read-only snapshot 2026-12-14).
> Tags: `[源码]` read from current source; `[已核验]` existing repo evidence/commands; `[实测]` reproduced pixel/statistics in this audit via `apps/rendering-lab/experiments/anime-material-lab/scripts/research/lighting_roi_audit.py`; `[资产]` VRM/texture inspection; `[推断]` technical inference; `[待确认]` needs Lab capture; `[建议]` design proposal.
> Evidence: `docs/rendering/evidence/qa_g3/` (27 cases, T-pose), `qa_g3_defacet/`, `qa_g3_ktx2/`, `g3_hair/metrics.json`, `evidence/audit/neeko_vrm_prod.json`; companion matrix: `_drafts/lighting_experiment_plan.md`.
> Caveat: existing `foreground*` / `hairCrown` boxes are background-diff or fixed rectangles, not material masks. New ROI numbers below are **proxy material ROIs** (fixed box + color mask). Pixel-exact mattes must use the Lab role-ID pass (`roles.ts`, `renderMaterialId`).

## 0. Runtime Truth Audit (what actually drives the image)

| Item | Actual state | Source / tag |
| :--- | :--- | :--- |
| Renderer / tone map | AgX, exposure 0.98, maxDpr 1.75, MSAA 4 on HalfFloat RT, shadow map 4096 | `rendering-profile.ts` `[源码]` |
| Post order | RenderPass → BloomGuard(disabled) → UnrealBloom(threshold 1.8, strength 0.18, radius 0.34, half-res) → Vignette(0.08) → SMAA → CAS(0.22) → OutputPass | `post/composer-pipeline.ts` `[源码]` |
| Color space | RT is linear HDR; OutputPass applies AgX + sRGB transfer. BaseColor & `shadeMultiplyTexture` are sRGB (`three-vrm` assigns `true` to shade texture); normal maps and sidecars `NoColorSpace` | Three chunks, `vrm-normalizer.ts` `[源码]` |
| Key light | az 36°, el 44°, intensity 1.15, `#fff5e8`; shadow bias -0.00018, normalBias 0.012, ortho ±1.8 / -0.6..2.2 | `rendering-profile.ts`, `LabViewport.tsx` `[源码]` |
| Rim light | directional intensity 1.15 `#9e78ff`, **fixed** at key az +150°, el 28°, r 3.2; profile has only intensity/color (no az/el) | `LabViewport.tsx` `[源码]` |
| Ambient / IBL | No `AmbientLight`. `profile.ambient` drives `HemisphereLight` intensity 0.72; Lab default hard-codes sky `#f4ecff` / ground `#3b3552` and ignores `profile.ambient.colorHex` (`#f2d9f0`). `scene.environment` = RoomEnvironment PMREM, intensity 0.28 | `LabViewport.tsx` `[源码]` |
| **IBL reachability** | `lights_fragment_maps` only adds `iblIrradiance` for STANDARD/LAMBERT/PHONG; `lights_fragment_end` adds it only for LAMBERT/PHONG. MToon has no `RE_IndirectSpecular` and no envmap sample. Therefore `scene.environment` reaches the PBR floor, **not the 18 MToon character materials**. DesktopCel can only weight ambient+hemi irradiance | Three r187 chunks + MToon fragment `[源码]`; runtime A/B `[待确认]` |
| Character shadows (Lab) | LabViewport/material Lab set `castShadow` only on key light + floor `receiveShadow`; **no VRM mesh gets `castShadow`**. G3 QA cache sets `receiveShadow` on `head_*` only, still no caster → `rawShadow = 1` everywhere on avatar | `LabViewport.tsx`, `scene-lab.ts`, `lookdev-qa-materials.ts` `[源码]` |
| Character shadows (client) | `VrmAvatar.tsx` sets all non-outline, non-VFX meshes `castShadow` and `receiveShadow`; Loft key light casts 4096 map (±1.25 x, -0.2..2.0 y) | `apps/client/src/scene/VrmAvatar.tsx`, `CyberCreamLoft.tsx` `[源码]` |
| Task-brief discrepancy | The brief’s “single Body caster” is **not** found in current Lab or client source. Current reality is either no avatar caster (Lab) or all-mesh casters (client). If an external baseline uses Body-only casting, hair/bang shadows cannot exist by construction | `[待确认]` against external setup |
| Pose | G3 QA = T-pose; new Anime Material Lab = fixed relaxed pose (180 settle steps, dt 1/60). Do not compare pixels across the two suites | `qa_g3/manifest.json`, `scene-lab.ts` `[源码]` |
| Geometry / materials | 83,959 tris, 23 primitives, 18 MToon (all OPAQUE, doubleSided, 12 with outline, 17 outline clones → 35 slots), no TANGENT, no MatCap, no `shadingShiftTexture`, no `aoMap` | `evidence/audit/neeko_vrm_prod.json` `[资产]` |
| Texture samplers | BaseColor textures use sampler 0 (`minFilter 9987`, mipmapped). Shade, normal and outline-mask textures use sampler 1 (`minFilter 9729`, **no mipmap flag**) | audit JSON `[资产]`; runtime effect `[待确认]` |

### 0.1 Pipeline execution trace (normal view)

1. **Geometry/VRM load** → `initializeNormalizedVrm`: rotate VRM0, combine skeletons/morphs, ground feet, load sidecar `neeko_face_sdf.png` and `neeko_hair_spec_mask.png` as `NoColorSpace`/`flipY=false`, then `applyRenderingProfileToRoot` `[源码]`.
2. **Material patch order**: `applyVrmTextureAnisotropy` (cap 8 on map/normal/shade/emissive/matcap slots) → MToon snapshot/tuning → `patchVrmDesktopCelMaterials` (skips outlines; 18 base materials) → `applyDesktopCelHairSpecScale` → `patchVrmFaceMaterialsWithSdf` (predicate `face_00_skin` only; `dualChannel=true` when sidecar exists) `[源码]`.
3. **Per-frame sync**: `syncDesktopCelLighting` sets `uCelKeyDirWorld` & `uCelHeadUpWorld` (head world-up); `syncFaceSdfFromHeadObject` sets head forward/right & key light dir; `vrm.update(dt)` updates springbones/expressions; composer render `[源码]`.
4. **Per-fragment MToon direct (key branch)**: `dotNL = clamp(N·L,-1,1)`; `shadow = skin? mix(1,rawShadow,.32):rawShadow` (Skin profile 0 covers face & body skin; Hair/Cloth/Metal/Crystal use rawShadow); `shading = getShading(dotNL, shadow, shadingShift)`; `colDirect = L * BRDF_Lambert(mix(shadeColor, diffuseColor, shading))`; add DesktopCel specular (non-outline) `[源码]`.
5. **Per-fragment secondary direct lights** (fill, rim, any non-key directional): `secWrap = smoothstep(.08,.72,dotNL)*rawShadow`; `col += L * BRDF_Lambert(mix(shadeColor*.45, diffuseColor,.55)) * secWrap * uCelSecondaryLightScale`; no DesktopCel specular; `reflectedLight.directSpecular += L * mix(.80,1,celIsKey)` for every directional light `[源码]`.
6. **Per-fragment indirect**: ambient + hemi irradiance (no IBL path) → `celGiWeight=(1-gi)*uCelGiScale`; `col += irradiance * celGiWeight * BRDF_Lambert(mix(shadeColor,diffuseColor,.22))`; `directSpecular += irradiance*(.25*celGiWeight)` `[源码]`.
7. **FaceSDF overlay** (face skin only): computes `sdfLit` from SDF texture, head axes, key dir and filtered `shadow`; `shading = mix(shading, sdfLit, shadowStrength=.85)`; adds amber→rose penumbra tint × diffuse × key color × 1/π × `sssIntensity .16` `[源码]`.
8. **Rim addition**: `rim = paramRimColor * pow(saturate(1−V·N+rimLift), rimFresnelPower)`; MToon divides `reflectedLight.directSpecular` by π (`PHYSICALLY_CORRECT_LIGHTS` not defined in r187), then `col += mix(1, directSpecular, .85) * rim`; plus emissive; outline pass replaces color using `outlineColorFactor` & `outlineLightingMixFactor .35` `[源码]`.
9. **Post**: RenderPass(HalfFloat MSAA4, linear) → BloomGuard(disabled) → Bloom(1.8/.18/.34 half-res) → Vignette(.08) → SMAA → CAS(.22) → OutputPass(AgX .98 + sRGB) → canvas 1080×852 PNG `[源码/已核验]`.

## 1. Root-Cause Audit of the Current Look

### 1.1 Quantified baseline (proxy material ROIs, QA G3 T-pose, AgX baseline)

| ROI (proxy definition) | Mean RGB (0–255) | Luma mean / sd | P5 / P10 / P95 | Saturation | Neutral-bright% | Hue (Lab-like) | Clipped% |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: |
| Face skin center `(0.42,0.52)-(0.58,0.64)` | 153.7 / 134.6 / 124.5 | 0.541 / 0.048 | 0.458 / 0.500 / 0.569 | 0.193 | 94.8 | 19° warm | 0.0 |
| Face image-left skin (proxy shadow side) | 154.5 / 135.6 / 127.6 | 0.545 / 0.036 | 0.495 / 0.503 / 0.595 | 0.175 | 98.7 | 18° | 0.0 |
| Face image-right skin (proxy key side) | 152.3 / 133.8 / 121.0 | 0.536 / 0.063 | 0.369 / 0.471 / 0.572 | 0.212 | 89.2 | 22° | 0.0 |
| Visible forehead skin (only 2.7% of band; bangs cover rest) | 150.5 / 135.7 / 129.3 | 0.543 / 0.028 | 0.488 / 0.493 / 0.567 | 0.142 | 100.0 | 15° | 0.0 |
| Hair bangs mask (`face_closeup`) | 40.8 / 55.0 / 87.4 | 0.213 / 0.134 | 0.061 / 0.068 / 0.435 | 0.612 | 4.8 | -137° | 0.0 |
| Hair crown mask (`hair_closeup`) | 42.0 / 53.9 / 87.3 | 0.211 / 0.130 | 0.059 / 0.066 / 0.439 | 0.589 | 4.9 | -134° | 0.0 |
| Jacket cloth (`front_full`) | 117.3 / 119.1 / 138.5 | 0.471 / 0.102 | 0.284 / 0.320 / 0.587 | 0.188 | 68.6 | -84° | 0.0 |
| Jacket cloth (`left_45`) | 117.8 / 120.2 / 141.7 | 0.475 / 0.106 | 0.272 / 0.316 / 0.595 | 0.198 | 70.8 | -90° | 0.0 |
| Jacket cloth (`back`) | 111.1 / 115.8 / 146.7 | 0.459 / 0.088 | 0.301 / 0.343 / 0.592 | 0.254 | 67.9 | -122° | 0.0 |
| Leg skin (`front_full`) | 151.3 / 128.2 / 126.6 | 0.521 / 0.044 | 0.427 / 0.462 / 0.554 | 0.170 | 96.1 | 5° | 0.0 |
| Metal buckle proxy (projected ROI) | 91.2 / 87.2 / 110.9 | 0.352 / 0.144 | 0.089 / 0.118 / 0.539 | 0.285 | 41.6 | -89° | 0.0 |
| Crystal clip proxy (`face_closeup` / `front_full`) | 80.6 / 82.1 / 103.4 | 0.327 / 0.159 | 0.050 / 0.073 / 0.551 | 0.382 | 32.1 | -92° | 0.0 |
| Ribbon left proxy (`front_full`) | 65.1 / 67.8 / 97.8 | 0.272 / 0.074 | 0.143 / 0.182 / 0.409 | 0.356 | 4.6 | -124° | 0.0 |

`[实测]` source: `_drafts/../scripts/research/lighting_roi_audit.py` (exact ROI boxes/masks in docstring). Proxy boxes around metal/crystal/ribbon include adjacent pixels; use for relative A/B, not absolute material coverage. Global QA facts: all 27 cases `clippedAnyChannelPct = 0.0`, max channel 203/255, DC 61 / Tris 167,293, 0 runtime errors `[已核验]`.

### 1.2 Symptom → cause matrix

| Symptom | Evidence | Primary cause | Secondary / contributing | Ruled out or low-confidence |
| :--- | :--- | :--- | :--- | :--- |
| **Oily/greasy hair with hard grey-white patches** | G3 A/B `[已核验]`: `hair_closeup` hairCrown mean RGB 28.94/35.85/59.04 → 24.58/30.21/52.39 at spec 1.00→0.00; `face_closeup` hair region 33.38/45.04/73.54 → 21.18/29.72/56.19 (mean luma 0.175→0.117); whole-frame changed pixels 8.66% hair / 6.15% face / 7.28% eye; 0 clipped. Our audit fixed boxes `[实测]`: face hair box luma 0.1819→0.1378 (32.0% box pixels >2/255), hair_closeup box 0.1363→0.1202 (12.1%) | **Material spec**: DesktopCel Hair branch (ring1 `pow(sinTH,52)` + `smoothstep(.78,.89)`, ring2 `pow(.22)`; spec intensity 0.44; #98bcff/#5c78e0) added to directDiffuse | Random-bright hair spec mask (512 preview mean 0.273, P95 0.573); `headUp` tangent approximation on curved/bun strands; hair normal map perturbs `geometryNormal`; mask-driven T shifts; no real TANGENT/flow | Albedo: Hair Desktop mean luma 0.122, P95 0.317, no white patches `[资产]`. Lighting/ambient: spec=0 under identical lights is clean `[实测]`. Tone mapping: 0 clipped, patches remain in AgX `[已核验]` |
| **Hair becomes flat/dark once spec is removed** | Spec=0 hair crown mean luma 0.197 (mask shifted) / fixed box 0.120; crop shows clean deep blue but little strand hierarchy | Removing the bad lobe leaves only MToon diffuse + dark baked shade (Hair Shade mean luma 0.049 vs Desktop 0.122) | No flow-map lobe, soft rim or controlled mid-band highlight; shade texture itself is very dark | Not a reason to restore the old DesktopCel ring; needs redesigned lobe/flow `[推断]` |
| **Accessories look plastic / same-y** | Metal buckle L 0.352, P95 0.539, hue -89°; Crystal L 0.327, P95 0.551, hue -92°; both sit inside the cloth blue-violet family; no ROI P95 exceeds 0.60; 0 clipped | Shared palette/textures: Crystal uses Hair Desktop + Hair Shade textures; Metal/Crystal/Cloth all blue-violet shadeColor (B/R ≈1.4–1.6); similar MToon toony 0.68–0.85; constant emissive [.04,.05,.08] / [.10,.12,.18] flattens contrast | DesktopCel metal/crystal lobes exist (pow48/pow72, Fresnel .35/.55) but are key-only, /π scaled, on tiny 237+482 and 1,592-tri surfaces; no environment gradient because IBL does not reach MToon; ribbons (580 tris) share `Neeko_Cloth_Dark_*` materials | Not a UV/normal resolution issue alone: identity comes from missing value/chroma/highlight separation `[推断]` |
| **Face flat, no bangs shadow on forehead** | Face center skin L 0.541 ±0.048, span P95-P5 = 0.111, 94.8% neutral-bright; left vs right face mean luma 0.545 vs 0.536 (Δ0.009); key sweep ±60° moves skin mean luma only 0.541 → 0.535 / 0.533, sd 0.048 → 0.050 / 0.049; visible forehead 2.7% band, L 0.543 vs face 0.541 | **Shadow/mask setup**: Lab has no avatar caster (`rawShadow=1`), so FaceSDF and MToon get no cast occlusion. Moreover DesktopCel replaces `shadow` with `mix(1, rawShadow, 0.32)` for Skin profile, and FaceSDF consumes that filtered `shadow` → even with a real caster only 32% of cast occlusion reaches face. **Asset**: Head Shade luma 0.540 vs Head Desktop 0.596 (91%) → very low shade-vs-diffuse contrast; FaceSDF mixes 85% over stock shading (`shadowStrength .85`) | OPAQUE doubleSided hair sheets cannot make wispy alpha-cutout shadows even in client; normalBias 0.012 m may detach fine shadows `[推断]`; FaceSDF sweep response is suspiciously small → SDF channel orientation/binding must be A/B audited (existing doc lists ±60 asymmetry unresolved) | Not simply “high ambient”: DesktopCel indirect weight on Face is `(1-0.65)*0.62 = 0.217`, plus hemi/ambient is only a small fraction vs key 1.15; IBL does not reach MToon `[源码]`. FaceSDF/asset contrast/absence of caster/skin shadow attenuation are stronger causes |
| **Cloth/jacket looks faceted, washed lavender** | Jacket cloth L 0.471, P95-P5 = 0.303, 68.6–70.8% neutral-bright, hue -84°..-90°, mean RGB 117/119/139; back hue shifts to -122° (B/R 1.32). Defacet prototype: texture 7×7-Sobel mid-gradient −22.4% (upper) / −21.3% (lower); screenshot cloth mask diff meanAbs 4.58/255 front (65.5% px >2), 4.10 left_45 (60.7%), 1.98 back (30.8%) | **Asset**: diamond/triangle lighting baked into Desktop & Shade textures (desktop luma P95 0.898); G3 doc showed 37–44% jacket-box pixel change after L-channel bilateral defacet | Material shade factors strongly cool/lavender (Jacket shadeColor linear [.68,.72,.94], Cloth_Dark [.56,.56,.84] B/R 1.5); key at el 44° gives modest large-form shading; prototype leaves Shade texture untreated | Not shadow map: motion of geometry shading cannot produce UV-aligned diamonds; Lab has no casters. Not KTX2: PSNR 44.2–49.7 dB, metrics unchanged `[已核验]`. Normal maps are secondary; baked facets exist in albedo `[资产]` |
| **Overall grey / dull / low material contrast** | Character ROI P95 sits at 0.54–0.60 for metal/crystal/cloth/skin; P10 jacket 0.30–0.34; skin 95–99% neutral-bright; global 0 clipped; hair P95 0.44 only | Intra-character dynamic range is compressed into a narrow high-mid band: high albedo (Desktop luma P95 0.84–0.90) + AgX soft shoulder/desaturation + very dark navy background (#080e1c after TM) makes everything mid-bright but similar | Bloom at threshold 1.8 likely rarely triggers; CAS/SMAA modify edges not tone range; overlap of blue-violet palette across cloth/metal/crystal/hair | Not underexposure (skin L 0.54, jacket 0.47). Attribution among AgX vs Neutral vs ACES vs exposure must come from color suite; do not “fix” with contrast/CAS `[待确认]` |
| **Rim/outline reads uniform blue-violet** | Coarse ring−inner median luma: face 0.302−0.161 = +0.141; hair 0.355−0.247 = +0.108; left_45 +0.035; back +0.084; night +0.060 (coarse includes outline/cloth edge) | Native MToon parametric rim uses `pow(1−V·N+lift, power)` with no light-direction gate, multiplied by `directSpecular` accumulated from **all** directional lights; DesktopCel metal/crystal Fresnel is outside `litGate`; all materials have blue/violet rim colors + 12 outlines | DesktopCel cloth velvet and spec lobes; new Lab hair/metal/crystal/ribbon rims are additive on top of native rim, not replacements | Not measured as pure rim: need role-mask edge-band metric to separate outline from rim `[待确认]` |
| **Softness / “mushy” detail** | Canvas 1080×852, DPR cap 1.75, MSAA4+SMAA+CAS 0.22; KTX2 44–50 dB; shade/normal glTF samplers lack mipmap flag | Painted brush-stroke textures + 1K normal maps without TANGENT + post AA; possible alias on unmipmapped Shade/Normal samplers | CAS in linear HDR, SMAA before OutputPass; CAS may add micro-contrast without adding asset detail | Not a single proven cause; do not raise CAS/contrast/exposure; run color/aniso/AA diagnostics `[待确认]` |

### 1.3 Material spec vs ambient washout vs tone mapping — attribution order

1. **Material spec first**: G3 proves hair patches vanish when only the Hair spec uniform is zeroed, under unchanged lights/ambient/tone mapping. Hair is a material bug, not an ambient washout `[实测]`.
2. **Asset shading second**: Face Shade/Desktop luma ratio 0.91 and cloth baked diamond facets are in the textures `[资产]`; no light or tone map can restore form that was never encoded. Defacet A/B changes 30–66% of cloth pixels with no light change `[实测]`.
3. **Lighting geometry third**: key at el 44° with no independent fill makes terminator placement shallow; but FaceSDF (85% override) and Face texture contrast limit what key changes can show. Hemi is weighted down to 10–22% by DesktopCel `(1−gi)*giScale`; IBL likely not on MToon at all. Ambient is therefore not the primary washout knob — verify with `ibl_off` / `hemi_low` `[源码/待确认]`.
4. **Tone mapping last**: AgX can compress/desaturate upper mids, but switching tone map cannot remove white spec patches or baked facets. Use color suite to decide whether Neutral/ACES yields a cleaner base without clipping, not to mask material issues `[建议]`.
5. **Post/bloom/CAS/SMAA**: likely low contributors on character at current settings (bloom threshold 1.8, strength 0.18; zero clipped); prove with off toggles instead of assuming `[待确认]`.

### 1.4 Per-material baseline truth table (grouped from audit JSON + source)

| Material group | Base / Shade textures | MToon shadeColor (linear) | Toony / Shift / GI | Native rim (color, power, lift) | Emissive | DesktopCel profile & defaults | Outline width |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | ---: |
| Body skin (Upper/Lower) | Upper/Lower Desktop 2K + Shade 2K | [.96,.83,.86] | .74 / -.08 / .66 | [.18,.13,.17], 5.2, .02 | 0 | Skin (gi .62, sec .22, spec 0) | .00078 |
| Face `Neeko_Face_00_SKIN` | Head Desktop 2K + Shade 2K | [.97,.85,.87] | .72 / -.10 / .65 | [.20,.14,.18], 5.2, .02 | 0 | Skin + FaceSDF | .00060 |
| Jacket Upper/Lower | Upper/Lower Desktop 2K + Normal 1K + Shade 2K | [.68,.72,.94] | .85 / -.02 / .74 | [.24,.34,.68], 4.4, .03 | 0 | Cloth (gi .44, sec .22, spec .85, velvet .16) | .00110 |
| Cloth_Dark Upper/Lower (top/skirt/ribbons/tail) | Upper/Lower Desktop 2K + Normal 1K + Shade 2K | [.56,.56,.84] | .84 / +.02 / .72 | [.28,.38,.78], 4.2, .03 | 0 | Cloth | .00110 |
| Metal Upper/Lower | Upper/Lower Desktop 2K + Normal 1K + Shade 2K | [.60,.62,.88] | .72 / -.04 / .65 | [.48,.62,.96], 3.2, .06 | [.04,.05,.08] | Metal (gi .55, sec .30, spec 1.05, sharp+halo+fine Fresnel) | .00090 |
| Crystal clip | Hair Desktop 2K + Hair Normal 1K + Hair Shade 2K | [.64,.66,.92] | .68 / -.04 / .60 | [.48,.66,1.0], 3.2, .08 | [.10,.12,.18] | Crystal (gi .55, sec .28, spec 1.10, facet+irid Fresnel) | .00080 |
| Hair `Neeko_Hair_00_HAIR` | Hair Desktop 2K + Normal 1K + Shade 2K + sidecar spec mask | [.56,.58,.88] | .84 / -.02 / .75 | [.26,.36,.78], 4.4, .03 | 0 | Hair (gi .42, sec .22, spec .44; 2 rings + frontLight gate) | .00090 |
| Cat ears `Neeko_CatEars` | Head Desktop 2K + Shade 2K | [.60,.58,.82] | .82 / -.02 / .72 | [.24,.30,.62], 4.8, .03 | 0 | Cloth (name contains `catears`; Lab role cloth) | .00095 |
| Face parts (LipRim/Mouth/Teeth/Tongue/Sclera/Pupil) | none (factors) | e.g. lip [.26,.10,.12], sclera [.83,.82,.91], pupil [.03,.02,.05] | .50–.98 / -0.05..+.20 / .88 | 0 (lift 1.0, mix 0) | 0 | Skin profile in DesktopCel, but no spec; outline none | none |

Implication: material sameness is largely authored into shared shade factors/textures and similar toony/rim settings; DesktopCel differentiates specular shape by profile but all are key-branch only and scaled by `/π`, so distinct lobes need planned value/chroma separation rather than one more global multiplier `[资产/源码/推断]`.

## 2. Lighting Design: Key / Fill / Rim / Ambient / IBL

### 2.1 Role of each layer and current problems

| Layer | Intended job | Current baseline problem | Code facts |
| :--- | :--- | :--- | :--- |
| **Key** | Shape the form, set warm/cool relationship, define clean lit zones | Single key at el 44° is overhead-biased: face front gets only `cos36·cos44 ≈ 0.59` of key; lower planes fall into baked shade quickly, cloth folds get weak large-form gradient; key intensity change also scales DesktopCel hair/acc spec linearly | Key light is the only `celIsKey` branch (dot with key dir ≥ 0.78 → full MToon + DesktopCel spec); Skin profile attenuates key `shadow` to `mix(1, rawShadow, .32)`, and FaceSDF receives that filtered value |
| **Fill** | Retain readable dark-side information and hue without flattening terminator | **No independent fill in baseline profile**; `RenderingProfile` has no fill field. Hemi is global and heavily GI-weighted, not directional fill | Any second directional falls into DesktopCel **secondary branch**: `smoothstep(.08,.72,N·L)*rawShadow` × `BRDF_Lambert(mix(shadeColor*0.45, diffuseColor, 0.55))` × `uCelSecondaryLightScale` (.22 skin/hair/cloth, .28 crystal, .30 metal). No DesktopCel specular is added. Lab fill 0.38–0.50 therefore gives only ~0.08–0.15 weighted diffuse |
| **Rim** | Separate silhouette, catch hair/metal/crystal edges, support backlight mood | Fixed at az+150°/el 28°, no per-layer az/el in profile; native MToon parametric rim is **not** light-direction gated → uniform edge glow; adds blue-violet to all surfaces; rim’s secondary diffuse is weak (~.22–.30 scale) | Rim feeds `reflectedLight.directSpecular += irradiance * mix(.80,1,celIsKey)`, which then multiplies parametric rim via `rimLightingMix .85`. Custom DesktopCel rim/Fresnel terms only run in key branch |
| **Hemisphere/ambient** | Colored sky/ground fill, keep shadow hue alive, prevent grey dead zones | Profile name `ambient` is confusing: it is hemisphere intensity, not ambient color; Lab ignores `ambient.colorHex` in default mode; 0.72 on top of baked bright albedo can look washed if shading is already flat | `celGiWeight = (1−giEqualization)*uCelGiScale`; `celGiTint = mix(shadeColor,diffuseColor,.22)`. Effective weights: face 0.217, body skin 0.211, hair 0.105, jacket 0.114, dark cloth 0.123, metal 0.193, crystal 0.220. Hemi sky/ground is the only indirect irradiance on MToon |
| **IBL** | Image-based ambient/spec coordination | Value 0.28 is effectively a **floor-only** knob under current shader reachability; changing 0.28→0.20 in `layered_v1` cannot be credited for character change | `lights_fragment_maps/end` excludes MToon; MToon has no envmap/reflection path; floor `MeshStandardMaterial` does receive it. Confirm with `ibl_off` `[源码/待确认]` |

### 2.2 Recommended starting presets (aligned with Anime Material Lab `config.ts`)

All presets keep baseline hair/accessory/shading unless combined; fill disabled in baseline; rim offset 150° / el 28° unless noted.

| Preset | Key (az/el/int/color) | Fill | Rim | Hemi (sky/ground/int) | IBL | Intent / expected A/B reading | Risk / decision note |
| :--- | :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `baseline` | 36° / 44° / 1.15 / `#fff5e8` | off | 1.15 `#9e78ff` | `#f4ecff` / `#3b3552` / 0.72 | 0.28 | Reference for every suite | Do not edit; QA gate reference |
| `key_fill` | 30° / 32° / 1.30 / `#fff1df` | on, -55° / 18° / 0.38 / `#b8c8ff` | baseline | baseline | 0.28 | Tests whether lower, warmer key + cool directional fill creates facial/cloth form and readable left shadow without touching rim/ambient | Key intensity +13% also increases DesktopCel hair/accessory spec → judge hair only with hair off/flow mode; fill is weak via secondary branch, so small delta may mean branch scale, not wrong fill direction |
| `layered_v1` | 32° / 32° / 1.32 / `#fff0dc` | on, -55° / 18° / 0.42 / `#bcc8ff` | 1.45 `#9fc2ff`, el 26° | `#f2eeff` / `#3a3352` / 0.42 | 0.20 | **Primary candidate**: warm key shapes, cool fill preserves hue, brighter cooler rim separates edge, lower hemi cleans shadow | Bundled change — attribute via custom single-variable ablations; increased key/spec again needs hair mode paired; rim could become outline-like if native rim not restrained |
| `soft_highkey` | 26° / 36° / 1.18 / `#fff4e6` | on, -50° / 20° / 0.50 / `#b8c8ff` | baseline | `#f4ecff` / `#3b3552` / 0.52 | 0.24 | Cleaner commercial high-key for light/loft backdrop; softer form, slightly lifted shadows | Highest washout risk: if jacket P95-P5 < 0.27 or neutral-bright > 80%, reject as “milky”; suitable only if contrast span preserved and face stays ≤0.62 mean |
| `backlit` | 155° / 32° / 1.45 / `#ffe8d8` | on, -25° / 12° / 0.45 / `#b9c6ff` | 1.25 `#9e78ff` | `#f4ecff` / `#3b3552` / 0.46 | 0.18 | Mood/silhouette test: key behind lights hem/hair edge, fill keeps front readable, DesktopCel hair `frontLight` gate naturally suppresses oily front spec | FaceSDF uses key direction only; front face can go dark/flat because fill goes through secondary diffuse and does not drive SDF. If front-face median luma < 0.15–0.18, raise fill / soften SDF for backlight or reject for primary UI; experimental hair lobe is gated by key-facing `litGate`, so hair rim may not appear from front camera |

### 2.3 Per-surface lighting rules (not all surfaces share one rule)

- **Face skin**: Key should be near-frontal and moderately low (az ~26–32°, el ~32–36°) so the SDF terminator crosses cheeks instead of sitting under the chin. Fill is only a rescue for the SDF shadow side; it does **not** enter SDF (`computeFaceSdfShading` receives only the key `shadow` variable — already attenuated to 32% by Skin profile — and key light direction). Keep face highlight P95 ≤ ~0.65, zero R clipping, warm hue 15–22°. Do not judge face shading by soft-toon changes: FaceSDF mixes 85% over stock shading, leaving ≤15% sensitivity `[源码]`.
- **Hair**: Needs directional key for a thin flow-aligned highlight and a cool fill/rim for depth, but **must not** get more energy into the old DesktopCel ring/mask. With the current asset prefer spec=0 or ≤0.25 until flow/strand mask highlight is chosen; key_fill/layered raise key intensity and would re-amplify old patches if tested alone. Shade stays deep indigo; mean luma target ~0.12–0.20 in hair ROI, highlight peaks controlled, no neutral-bright patch growth `[建议]`.
- **Jacket / cloth**: Key should reveal large-form folds and clean light/shadow split; fill cool-violet keeps shade chromatic rather than grey; edge softness medium (.28); avoid over-lifting shadows (shadow P10 shouldn't rise so far that span shrinks). Fix baked facets in albedo/shade separately; lighting cannot remove UV-aligned diamonds.
- **Dark cloth/skirt/ribbons**: Keep low-key, hue-shifted shadows; ribbons share `Neeko_Cloth_Dark_*` in baseline, so they cannot receive distinct sheen without cloning material slots (Lab does zero-DC cloning). Give ribbons satin sheen/fuzz, not metal glints.
- **Metal**: Needs a hard, small key core + broad halo + directional environment gradient independent of floor IBL, plus a light-gated rim; single key at 44° on tiny 237+482-tri pieces rarely produces a readable streak. Hard shading edge (.08), little diffuse shading around highlight.
- **Crystal**: Should have crisp facet glint, cool-to-warm Fresnel rim and pseudo-internal refraction/backlit translucency; keep neutral spec white-pink, not constant blue emissive. Hard edge (.08) for glints, softer rim/pulse for resin variant. Do not rely on scene IBL (unreachable to MToon).
- **Body skin**: No FaceSDF; uses Skin DesktopCel + soft shading. Needs soft edge (.34), warm shadow chroma, smaller specular (none); flat baseline legs (L 0.521, span 0.127) benefit from key/fill form separation without grey shadows.

### 2.4 Worked lighting budget (why preset sizes are small or big)

- **Direct key diffuse** for a lit surface ≈ `1.15/π * mix(shade, diffuse, shading)`; diffuse albedo is linearized sRGB (e.g. Head Desktop mean sRGB luma .596 → linear ≈ .30; Hair Desktop .122 sRGB → linear ≈ .013), so the same light yields much stronger relative response on bright skin/jacket than on hair; hair’s visibility comes mostly from spec/rim/shade lifts, not diffuse `[推断 from textures/source]`.
- **Hemisphere/ambient effective weight** `celGiWeight`: face .217, body skin .211, jacket .114, dark cloth .123, hair .105, metal .193, crystal .220; times irradiance ~.72 and `/π` → roughly 0.024–0.050 vs key ~0.366 pre-BRDF tint. Lowering hemi .72→.42 removes ~0.010–0.021 in linear diffuse; expect only a few 8-bit levels unless boosted by rim/spec coupling `[源码 + 计算]`.
- **Fill effective weight**: fill 0.38–0.50 in secondary branch × `uCelSecondaryLightScale` .22 (cloth/hair/skin) → 0.084–0.110 equivalent diffuse vs key 1.18–1.32; metal/crystal ×.28–.30 → .106–.150. This is enough to tint shadows/cool lift but **not** enough to replace key on dark side; if a backlit face needs 2–3× more fill, the requirement is to revisit fill light intensity (would also raise its contribution to MToon parametric rim via `directSpecular`) or add a fill weight in profile, not to recolor key `[源码 + 推断]`.
- **Rim/directSpecular coupling**: every directional adds `L * (0.8..1.0)` to MToon `directSpecular`; with baseline key 1.15 + rim 1.15, sum ≈ 2.07 (plus fill .30–.40 when enabled); MToon divides by π (macro not defined in Three r187) → ≈ .66–.79, then `rimMix ≈ .85 * that`, multiplying parametric rim. So increasing fill/rim also increases parametric rim on **all** materials even though secondary diffuse is small — watch edge coverage metrics `[源码/推断]`.
- **Hair/accessory highlight scaling**: DesktopCel key spec returns `base * uCelSpecIntensity * keyLightColor * litGate/frontLight /π`; raising key 1.15→1.30–1.45 (+13–26%) raises old hair spec and metal/crystal spec proportionally, so hair patch metrics must be read in paired hair mode, not lighting-only `[源码]`.

## 3. Shading Organization Methods

### 3.1 MToon anatomy, parameter-only limits, and injection ordering

- Stock MToon: `x = dotNL + shadingShift; shading = clamp((x - (-1+toony)) / (2*(1-toony)), 0, 1) * shadow; col = light * mix(shadeColor, diffuseColor, shading) / π`. `toony` near 1 narrows the band; values 0.68–0.85 already give 0.30–0.64 wide linear bands. `shadingShiftTexture` would add `tex.r * scale` to shift per pixel (none authored) `[源码]`.
- `giEqualizationFactor` is declared in stock MToon but not referenced in its fragment; only DesktopCel’s `RE_IndirectDiffuse` uses it: weight `(1−giEqualization)*giScale` `[源码]`. Parameter `giScale` therefore changes ambient/hemi influence only, not direct shading.
- Lab injection appends after `getShading(...)` line: `shading = animeLabApplyShading(shading, dotNL, shadow, shadingShift, role)`. FaceSDF injection sits later in the same block and overwrites `shading = mix(shading, sdfLit, .85)` for face only, so injected modes affect face by only 15%; all other roles take the injected curve fully. Secondary fill/rim branch never calls `getShading` or lab curve `[源码]`.
- Parameter-only (`soft_param`) can widen and shift the linear band per material but cannot create a flat mid plateau, smoother C1 terminator, or distinct per-role curves without editing many materials. Injected `softstep`/`ramp` do that in one shader hook at cost of one smoothstep (zero DC, custom GLSL cache key, must re-validate on three-vrm upgrades) `[源码/推断]`.

### 3.2 Eight-question technology summary (8 questions per row)

| Technology | 1. Visual problem solved | 2. Required data / shader capability | 3. Neeko readiness | 4. Three + VRM implementation | 5. Custom shader? | 6. Cost / compatibility | 7. A/B judgment (what result wins) | 8. Production recommendation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Toon (stock MToon)** | Crisp cel split, anime identity; baseline sanity | Existing shade textures/factors, toony, shift, gi | Fully present; all 18 MToon | Native `MToonMaterial`; DesktopCel patches direct/indirect | No | Zero DC; mobile-proven; no flow/plateau capability | Reference; fabric/face currently too hard in places yet contrast still low due texture/light | **P0 base**; don’t remove; fix inputs |
| **Soft Toon** (`soft_param`, `soft_uniform`, `soft_profile`) | Harsh terminators/normals noise; different softness for skin/hair/cloth vs hard accessories | `soft_param`: existing MToon fields only. `soft_*`: inject curve after `getShading`; role uniform | `soft_param` ready now; `soft_profile`/`soft_uniform` implemented in Material Lab, not production | `onBeforeCompile` GLSL injection keyed to MToon anchor; uniforms shared, no extra DC | `soft_param`: No; `soft_uniform/profile`: **Yes** (small) | 1 smoothstep + role branch; low mobile cost; anchor tied to three-vrm shader string; face 85% overridden by SDF | `soft_param`: edges wider but may look milky; `soft_profile` wins if cloth folds gain gradation while metal/crystal glints stay crisp and no clipping/banding; `soft_uniform` loses material distinction | **P0** test `soft_param`; **P1** `soft_profile` for layered candidate |
| **Ramp-based** (`ramp3`) | Two-value shading looks dull; cloth/hair needs shadow → mid plateau → lit values | Inject two smoothsteps with thresholds/plateau uniform; no texture | Prototype in Material Lab (`ramp3`) | `lower=smoothstep(-.46,-.24,x)*.42`, `upper=smoothstep(.12,.34,x)*.58`; clamp/shadow | **Yes** (small) | 2 smoothsteps; low cost; fixed thresholds may band on low-poly; face mostly SDF | Wins only if readable midtone band increases without extra contour lines/banding; if double terminator on skin/cloth → reject or role-restrict | **P1 / conditional**; good cloth/hair experiment, not default until A/B |
| **Shading Grade Texture** | Region-specific terminator: cloth folds always dark, strand/highlight threshold shifts, baked constant occlusion | UV-aligned grayscale map + scale; MToon native `shadingShiftTexture` | **Not ready**: all 18 have `shadingShiftTexture=null`; UV atlas mixed; three-vrm 3.5.5 marks `shadingShiftTexture` as sRGB (`true`) though used as data → must force `NoColorSpace` `[源码]` | Native MToon field; add texture asset + scale; no shader needed if colorSpace corrected | No (native) | 1 sampler/map; needs Blender/UV bake + maintenance; no extra DC | Wins if masked regions shadow consistently under key sweep without seams/UV bleed; must beat ramp/soft without new mask paint artifacts | **P1 after UV pipeline**; not P0 (no data yet) |
| **Shadow Mask** (Face bang/occlusion mask; projected/UV) | Fake or constrain bangs/eye-socket/nose shadow on face without full shadow map; prevent dirty eye area | Clean face UV/painted mask (or 2–3 direction masks) + shader sample; occlusion region guidance | **Partial**: FaceSDF sidecar exists; no clean face-only bang mask; Head atlas shares ears/eyes/mouth; no projector | Sample mask in face shader / multiply SDF penumbra; or project light-space mask onto forehead | **Yes** if not using existing SDF | 1 texture sample; asset authoring cost; stable in performant anime games | Wins if forehead shows readable bang-shaped shade that responds to key/head turn, without darkening eyes; static paint must not swim on head rotation | **P1 / G4 conditional**; best paid solution for missing bang shadow without alpha hair |
| **SDF Face Shadow** | Clean, normal-noise-free face terminator with controllable penumbra/SSS; avoids faceted cheek shadows | Dual-channel SDF map + head axes + light dir; existing `neeko_face_sdf.png` 512² | **Implemented & enabled** (`softness .075`, `sss .16`, `shadow .85`, amber/rose SSS); QA response flat and ±60° asymmetric → needs validation | `FaceSDF` injection in `RE_Direct_MToon`; `lit = smoothstep(angle±soft, sdfVal)*shadow` (key shadow filtered to 32% by DesktopCel Skin); penumbra ramp; mix with stock `.85` | **Already exists** | 1 sample + math; low cost; depends on SDF correctness | Wins if face shadow boundary sweeps left/right cleanly with head turn, no seam on forehead/cheek; A/B off must show intended difference; current sweep result fails this (skin L Δ<0.01) → investigate before layering | **P0 fix/validate**, not rebuild; keep as face-specific layer |
| **Normal-based** (normal editing + view-normal lobes) | Faceted/fragile N·L from low-poly or derivative-TBN normal maps; better face/cloth form, strand highlight direction, metal/crystal edge lobes | Edited vertex normals (Blender) **or** custom view-normal lobes; normal maps need stable TBN; true anisotropy needs TANGENT/flow | No TANGENT on any primitive; 1K derivative normal maps; 36 bound morph targets constrain normal edits; custom view-normal lobes exist in Lab hair/metal/crystal | Bake normals into glTF or compute lobes from `normal`/`viewDir`; derivative TBN fallback already used by three-vrm | Normal bake: No; view-normal lobes: **Yes** | Bake = 0 runtime, high pipeline/morph risk; lobes = low runtime; derivative TBN can seam | Wins if face/cloth gradients become continuous without changing silhouette/expressions and lobes follow view/light; derivatives must not flicker at grazing/UV seams | **P1** for view-normal accessory/hair lobes; **G4 conditional** for mesh normal editing/TANGENT |
| **PBR / Toon mix** | Adds physically plausible sheen/aniso/environment response, or uses PBR as diagnostic upper bound | PBR hair/accessory material or hybrid MToon diffuse + stylized lobes; env map/tangents | MToon-only production; Lab has `pbr_reference` hair (rough .3, aniso .85, env .7) and hybrid stylized lobes | Swap hair material to `MeshPhysicalMaterial` (gets real RoomEnvironment IBL, unlike MToon) or keep MToon diffuse + custom lobes | Swap: No; hybrid: **Yes** | PBR shader heavier, needs tangents/env, tends to realistic/oily; hybrid keeps mobile-friendly MToon base | `pbr_reference` expected to look more “real hair”/oily and lose anime cel control; hybrid wins if controlled highlight/edge separation beats both stock MToon and PBR with no clipped/plastic patches | **P2 diagnostic**; hybrid **P1**; full PBR **not production** for this character |

### 3.3 Concrete injected curves (Lab `lab-shader.ts`)

```glsl
// x is N·L + material.shadingShift; shadow is key-light shadow factor (1 when no caster).
// soft_uniform: e = 0.34
// soft_profile: role edges — hair 0.42; metal+crystal 0.08; ribbon+cloth+jacket 0.28; skin/face/other 0.34
float s = smoothstep(-e, +e, x) * shadow;            // softstep, full transition width 2e
// ramp3: lower=(-0.46,-0.24), upper=(0.12,0.34), mid plateau=0.42
float lower = smoothstep(-0.46, -0.24, x) * 0.42;     // shadow -> mid plateau
float upper = smoothstep( 0.12,  0.34, x) * (1.0 - 0.42);
float s = clamp(lower + upper, 0.0, 1.0) * shadow;    // plateau 0.42 for -0.24 < x < 0.12
// Colours remain stock: getDiffuse = light * BRDF_Lambert(mix(shadeColor, diffuseColor, s))
```

- `soft_param` alternative (no GLSL): `toony *= 0.72; shadingShift += 0.06; giEqualization *= 0.85`; e.g. hair band half-width becomes `1−0.84*0.72 = 0.395` vs stock `0.16`; `gi` lowers indirect weight via `(1−gi)`. Expect softer edges but no plateau; may look milky/less crisp if overdone `[源码/推断]`.
- `soft_profile` rationale: hair .42 (curved strands/normal noise), cloth .28 (folds readable but not plastic), skin .34, hard .08 (metal/crystal glints retain crispness). Do not use one uniform width for all.
- `ramp3` rationale: creates explicit midtone value band for cloth folds/hair; tests whether dullness is lack of midtone organization vs albedo/tone map. Watch for double contour/banding; if it appears, restrict ramp to cloth/hair roles (not currently per-role in `ramp3`).
- Future SDF fix path: validate `uFaceSdfMap` sampling, channel swap/rightDot sign, angleThreshold convention, and `shadowStrength` before adding bang masks; current sweep numbers imply SDF is not producing useful directional variation on the face ROI `[实测/待确认]`.

### 3.4 Per-surface shading recommendation (default candidate + rationale)

| Surface / role | Edge / curve | Shade tint strategy | What must stay distinct | Failure signature to reject |
| :--- | :--- | :--- | :--- | :--- |
| Face | FaceSDF (stock mix 15%); never `soft_uniform` | Warm amber→rose SDF penumbra + low-contrast Head Shade | Eyes/lashes unshadowed; skin hue 15–22°; no grey half-face | Waxy flat face, SDF seam, shadow over eyes, darkened brows |
| Hair | `soft_profile` .42 (or soft_param) + flow dual lobe | Deep indigo shade; controlled cyan-violet + optional pink lobe; low native rim | Strand-following localized highlight, not patches; mean luma ~.12–.20 | Milky broad highlight, hard white blotches, hair lifting above .22 mean |
| Jacket / light cloth | `soft_profile` .28; `ramp3` candidate | Cool violet-blue shadow, lower saturation than current; keep large-form gradient | Cloth fold midtone plateau; no UV diamonds | Plastic smooth ball shading; flat lavender wash; hard bands |
| Dark cloth / skirt | .28; cloth stays low-key | Deep violet-blue shade, preserve colored shadow | Silhouette vs light jacket/skin; not black crush | Shadow saturation lost → grey/black blob |
| Ribbon | .28 or hard .08 after material split; satin sheen/fuzz | Slight violet sheen, low strength; no point glints | Reads fabric, separate from jacket/cloth | Becomes metallic or disappears against dark cloth |
| Metal | .08 hard | Neutral-cool shade, bright warm-white key core, cool Fresnel rim | `P99−P50` highlight contrast > cloth; hue distinct from crystal/cloth | Constant emissive plastic, clipped ball highlight |
| Crystal | .08 hard (resin variant softer) | Cyan/rose Fresnel + white-pink facet glint + internal gradient | Iridescent edge, internal color variation, not flat blue | Looks like painted hair/plastic bead; bleeding bloom |
| Body skin | .34 | Warm rosy shade factor; low spec | Soft form gradient, warm shadow | Grey shadow, clipped red highlight, waxy uniform tone |

## 4. Environment, AO, Contact/Hair Shadows, Color Bleeding

### 4.1 Hemisphere + ambient + IBL interplay (and the “washout” myth)

- Hemisphere irradiance is `mix(ground, sky, 0.5*N·up+0.5) * intensity`; Lab baseline gives cool lilac top and plum underside. It is then multiplied through `celGiWeight` (0.105 hair … 0.217 face) and `celGiTint = mix(shadeColor,diffuseColor,.22)` — i.e., it is designed to tint shadows toward shadeColor, not wash them to white `[源码]`.
- With key 1.15/π vs indirect `≈0.72*0.11–0.22/π`, hemisphere contributes on the order of **6–13% of direct diffuse** before tone mapping `[推断 from source]`. Dropping hemi 0.72→0.42 in `layered_v1` should move character ROI by only a few levels unless another path (rim/Fresnel/spec) is involved. Treat claimed “ambient washout” as unproven; run `hemi_low` and `ibl_off` ablations.
- IBL: RoomEnvironment PMREM only reaches the floor/PBR path per shader reachability; floor is `MeshStandardMaterial(rough .86, metal .04)` and visibly brightens to luma ~0.25–0.27 in QA (coarse grid sample), compressing lower-body silhouette contrast. Changing floor tint/brightness or using cleaner dark/loft backdrop can improve perceived contrast without touching character lights `[源码/实测]`.
- Key elevation 44°: reduces frontal key share on face (`cos36*cos44 ≈ 0.59`); lowering to 32° raises frontal share (`cos30*cos32 ≈ 0.735`) and moves terminator across face/cloth. This is the most defensible lighting geometry change besides adding fill.

### 4.2 Colored shadow rationale

Anime shadows should shift **hue and saturation** with value: skin shadows warmer/rosy (FaceSDF amber `#F5A66E` → rose `#F26B8A`; shade factors [.96,.83,.86] / [.97,.85,.87]); cloth shadows blue-violet; hair indigo. Current cloth/metal/crystal share strongly lavender shade factors, which reads “washed lavender” on bright jacket and merges accessory hues. Keep hue separation: e.g. hair indigo, jacket cool violet but lower value/saturation, skin warm, metal cool-neutral with bright highlight, crystal cyan→pink iridescence; never neutral grey `[建议]`. Shadow quality metric should include chromaticity (saturation/hue of bottom-quintile pixels), not only luma.

### 4.3 Shadow map, AO, contact shadow, bangs

- **Resolution is not the blocker**: 4096 over 3.6 m width ≈ 0.88 mm/texel (client ±1.25 m ≈ 0.61 mm/texel). The absence of bangs/contact shadow in QA is because **no VRM mesh casts** and no Lab mesh receives except `head_*`; even with casters, the head receipt is only via `applyFaceReceiveShadow` in the QA lab, not wired in the new Material Lab `[源码]`. Additionally, DesktopCel attenuates skin/face `shadow = mix(1, rawShadow, 0.32)`, and FaceSDF reads that filtered value, so a true bang shadow would be capped at 32% occlusion unless this weight is revisited.
- **Alpha hair absent**: all 18 materials OPAQUE/doubleSided; the two hair primitives (8,510 + 24,893 tris) are solid cards with no alpha test/cutout. In client all-mesh casters produce opaque slab shadows; bang tips cannot shape shadow gaps. Double-sided shadow rendering may add back-face artifacts; `normalBias 0.012 m` (12 mm) is large relative to thin hair cards and can detach fine bang shadows `[推断]`.
- **No AO/SSAO/GI**: MToon has no `aoMap`; only baked Shade textures provide occlusion; no screen-space AO/contact AO; Lab has no avatar ground shadow (character appears slightly floating in QA front_full), while client Loft adds real-time cast shadow + static contact/blob shadows `[源码]`.
- **Test ladder for shadow** (before judging shading on face): (1) set all avatar `castShadow=true, receiveShadow=true`, capture with FaceSDF on; (2) hair-only caster vs body-only caster to identify which mesh produces bang shadow; (3) reduce `normalBias` 0.012→0.002–0.004 and inspect leaks/acne; (4) FaceSDF off/on × casters to separate SDF vs shadow map; (5) only then consider alpha-tested bangs (asset change, G4) or fake bang mask. Do not claim “hair shadow works” from current Lab captures.
- **AO/contact shadow production**: real-time shadow with all casters + PCF + low normalBias is P0/P1 if mobile frame budget allows; SSAO/contact AO textures are P2/conditional; a cheap forehead/bang AO gradient in Shade texture or Face Shadow Mask is cheaper than full SSAO.

### 4.4 Simplified color bleeding — low-cost options and when worth it

1. **Hemi ground/sky chroma** (already exists): global, zero cost; adjust ground/sky only if shadow chroma is wrong after fill/tone mapping. Given low DesktopCel indirect weight, expect subtle change.
2. **ShadeColor hue shift / Shade texture tint** (existing asset/profile): cheapest per-material colored bounce; keep skin warm, cloth cool; no runtime cost.
3. **One unshadowed bounce DirectionalLight** (from below/front, low intensity ~0.08–0.15, secondary branch): simulates floor bounce on all surfaces; no new DC, one extra light loop iteration; only worth it if shadow chroma metric stays grey after options 1–2 and mobile shader cost is acceptable. Avoid extra shadows.
4. **Local per-UV AO/color-bleed mask**: requires new UV-aligned textures and shader samples; P2, not justified before albedo/shade defacet and flow masks are done.
5. **SSAO / screen-space GI / true refraction**: reject for P0 mobile scope; potential stutter/bandwidth and sorting issues with double-sided opaque hair.

### 4.5 Shadow/contact diagnostic matrix (requires Lab caster wiring; current rawShadow=1)

| Diagnostic capture | Toggle / setup | Question answered | Pass / fail signal |
| :--- | :--- | :--- | :--- |
| `shadow_no_caster` | current Lab (default) | Baseline for no cast shadow; confirms rawShadow=1 | Face/forehead unaffected by `faceReceiveShadow`; floor no avatar shadow (expected) |
| `shadow_all_casters` | All non-outline VRM meshes `castShadow=true`; face/head `receiveShadow=true` | Does real-time map produce bang/body contact shadow? | Forehead skin band darkens in bang regions vs no-caster (Δ median Y ≥.02 or P10 ≥.03) without acne/leak |
| `shadow_hair_only` | Only hair meshes cast; face receives | Identifies hair as shadow source vs body/head | Shadow localized to bangs/hair silhouette; FaceSDF shadowStrength changes response as predicted |
| `shadow_body_only` | Body meshes cast; hair excluded | Counterfactual for “single Body caster” limitation | Proves no bang shadow from body-only; supports rejecting body-only baseline |
| `shadow_bias_sweep` | normalBias .012 → .004/.002, bias -0.00018 fixed; PCFSoft→PCF check | Does 12 mm normalBias detach/erase small bang shadow? | Bang shadow stays attached without forehead acne; record optimal bias; if no bias works, move to mask/alpha asset |
| `shadow_skin_weight` | Compare Skin-profile shadow mix `.32` vs 1.0 (requires profile/shader change later) | Quantify attenuation of FaceSDF cast shadow | Higher weight gives usable bang shadow without harsh face; if harsh, prefer Face Shadow Mask |
| `shadow_sdf_ab` | FaceSDF on/off × all casters | Separate SDF directional term vs real shadow map | Off/on differences localized to terminator; shadow map adds bangs; no double-dark band |
| `alpha_bang_probe` | G4 asset experiment only: alpha-cutout bang material/MASK + shadow | Long-term fix for wispy bangs | Only after above; needs alpha texture + MToon MASK + shadow alphaTest; not P0 |

## 5. Rim / Edge Lighting

- **Native MToon parametric rim** (`rim = rimColor * pow(saturate(1 - V·N + lift), fresnelPower)`, `rimMix = mix(1, directSpecular, rimLightingMix=.85)`) is per-material from VRM: hair pow 4.4/lift .03/color [.26,.36,.78]; jacket 4.4/.03/[.24,.34,.68]; cloth dark 4.2/.03/[.28,.38,.78]; metal 3.2/.06/[.48,.62,.96]; crystal 3.2/.08/[.48,.66,1]; face/skin 5.2/.02/[.20,.14,.18]. Because `directSpecular` accumulates **all** directional lights with only an 0.8/1.0 weight and no shadow gate, and because metal/crystal Fresnel terms in DesktopCel sit outside `litGate`, edge glow appears around the whole silhouette regardless of whether rim light faces that edge. That plus 12 dark outlines produces a uniform blue-violet edge, not selective rim separation `[源码/推断]`.
- **Conditions for a good rim**: gate by light side (`smoothstep` on `N·L` or `shading`), keep width in 2–5 px at 1080p via Fresnel power/lift, hue complementary to key but within character palette (cool cyan-violet vs warm key), intensity high enough to beat fill at edge by ≥0.04–0.06 luma without clipping; keep coverage localized (not 100% of perimeter). Avoid adding rim equally to interior/face; keep face rim minimal (`pow 5.2` already narrow).
- **Per-surface**: hair — soft ribbon-like rim along silhouette, subtle blue-lilac, gated by shading; new `flow_dual_color` adds `colorRimHex #a9c4ff * .38` via `pow(1−NdotV,3)*mix(.2,1,shading)`. Metal — crisp narrow cool-white Fresnel + broad env gradient (`rim .42 * pow(1−NdotV,2.6)`); crystal — dual cool `#6fe6ff` ↔ warm `#ff7bcf` Fresnel weight 1.35 plus glint; cloth/jacket — low velvet sheen/fuzz (`.45` on ribbons only), not bright violet halo; face — minimal, do not make a mask.
- **Backlight behavior**: with key at az 155°, front-facing surfaces are shaded on key side; DesktopCel hair `frontLight = smoothstep(-.15,.55,N·L)` and Lab hair `litGate = smoothstep(.04,.46,shading)` both suppress front highlights/rim from the lab lobe. Backlit rim therefore relies on native MToon/DesktopCel Fresnel and key-lit grazing edges; expect weak hair rim in `hair__flow_dual_color_backlit` unless an un-gated rim term is added later. Face in backlight needs fill: FaceSDF only reads key direction, fill is secondary diffuse, so backlit face will be darker/flatter than a standard front key — measure dark-side luma and judge as mood preset, not default portrait `[源码/推断/待确认]`.

## 6. Color & Clarity Pipeline

### 6.1 Order, color space, texture filtering

- Renderer: `antialias:false`, MSAA 4 on HalfFloat composer target, DPR cap 1.75; RenderPass into RT uses `NoToneMapping` (Three r187), all post before OutputPass operates in linear HDR; OutputPass applies AgX + linear→sRGB (default `SRGBColorSpace`). `gl.toneMapping` only becomes active at output; do not double-apply. `baseColor` & `shadeMultiplyTexture` are sRGB-decoded; normals and sidecar masks `NoColorSpace`; KTX2 path validated at 44.2–49.7 dB PSNR `[源码/已核验]`.
- Passes in linear HDR: BloomGuard (off) → UnrealBloom → Vignette → SMAA → CAS → OutputPass. CAS runs linear and clamps to `[minN*.96, maxN*1.04]`, adaptive edge weight suppresses outline halos. SMAA before OutputPass runs on linear HDR, not sRGB; edge thresholds may behave differently than standard sRGB placement (test, don’t assume) `[源码/推断]`.
- glTF samplers: desktop base maps use mipmap sampler (minFilter 9987); shade/normal/outline-mask maps use sampler 1 with minFilter 9729 (linear, no mipmap) `[资产]`. If GLTFLoader applies samplers unchanged, Shade/Normal lack mipmaps → oblique minification aliasing and anisotropy 1 vs 8 mainly affects base color maps; enabling mipmaps on all texture slots is a candidate clarity fix after verifying runtime sampler state `[待确认]`.
- KTX2 derived pack: 26.14 MB vs 42.35 MB, conservative VRAM 186.75→27.75 MiB, PSNR 44.2–49.7, pixel changes 1.8–5.0%, metrics/DC unchanged → compression is not the cause of overall softness/greyness. KTX2 Shade cut 2K→1K and Normal 1K→512 may slightly reduce micro-detail; keep as separate A/B `[已核验]`.

### 6.2 Tone mapping hypotheses (to be confirmed by color suite)

| Mode (Lab variant) | Expected visual shift `[推断]` | What experiment should show / decision |
| :--- | :--- | :--- |
| **AgX @0.98 (baseline)** | Smooth shoulder, desaturated highlights, gentle toe; can look grey/low-contrast on mid-heavy anime palette with few true HDR highlights | Reference. If Neutral/ACES raise span without clipping/hue wreck, AgX is a washout contributor; if all modes stay flat, lighting/texture dominate |
| **Neutral @0.98** (`color__neutral__*`) | Khronos PBR Neutral preserves midtone saturation/hue and pushes near-whites cleanly to white; likely brighter/punchier, less lavender-grey, whites whiter; risk skin/cloth clipping or overly bright floor | Wins if jacket/cloth P95-P5 ↑ ≥0.04, neutral-bright not blown, skin hue remains 15–24°, clipped remains 0 (≤baseline+0.05% max); reject if whites clip or skin turns orange |
| **ACES @0.98** (`color__aces__*`) | S-curve contrast, deeper shadows, warm/orange highlight skew, saturation increase; can crush mids or clip bright jacket | Wins if contrast span ↑ with shadow P10 not crushed (<0.12), skin hue Δ≤5°, clipped 0; else reject. Note Lab keeps exposure 0.98 vs existing Lab UI ACES default 0.94 → bundled brightness confound; optional follow-up at 0.94 for exposure-matched curve test |
| **AgX exposure 1.08** (`color__agx_exp108__*`) | Uniform lift, more neutral-bright pixels, possible clipping; does not add tonal organization | Use to measure highlight headroom; reject as “fix” if neutral-bright rises >5 pt on jacket or clipped >0.1% or span unchanged; keep 0.98 if no headroom benefit |
| **Bloom off / CAS off / SMAA off** | Bloom off: near-zero if threshold 1.8 rarely exceeded. CAS off: slight edge softening/less micro-contrast. SMAA off: stair-step on outlines/hair | Bloom off should yield ≤1/255 meanAbsDiff on character → bloom not root cause; CAS off tests whether CAS adds real clarity or halo; SMAA off quantifies AA necessity. Never raise CAS/contrast/exposure to mask texture/shading washout |
| **Anisotropy 1 vs 8** | 8 improves oblique base-color texture clarity, minimal front change; if shade/normal unmipmapped, their minification noise unaffected | Compare 2× crops on three_quarter/side/hair_macro; keep 8 only if oblique detail improves without shimmer; test 4 as mobile fallback. Separate KTX2/aniso tests |

### 6.3 Symptom → color/clarity diagnostic checklist

| Symptom / suspected cause | Minimal isolating test (existing Lab config) | Interpretation rule |
| :--- | :--- | :--- |
| Hair white patches | Hair `off` vs `baseline` (+ fixed-box hair ROI) | Delta concentrated in top bangs/crown + spec0 clean ⇒ material spec (already proven) |
| Grey/dull overall | `color__neutral`, `color__aces`, `color__agx_exp108` vs baseline; ROI span/sat/P95 | Tone map helps only if span/sat improve with clipped≈0 and hue stable; otherwise material/lighting |
| Ambient/IBL washout | `ibl_off` custom; `hemi_low` custom; compare character ROI | Character delta ≈0 for ibl off confirms shader reachability; small hemi delta confirms GI weighting; floor change is expected |
| Bloom veil | `color__bloom_off__*` | Character meanAbsDiff ≤1/255 → not a contributor; >2% near highlights → lower strength / guard |
| Sharpening/halo | `color__cas_off__*`; inspect 2× hair/outline crops & edge overshoot | If off loses only perceived crispness with no halo benefit, keep low/0.22; never compensate for defacet/flow-mask absence |
| AA quality | `color__smaa_off__*`, silhouette/outline crops | Stair-step increase proves AA value; keep for production unless cost blocks |
| Texture aliasing/shimmer | `anisotropy_1` vs `anisotropy_8`; later mipmap-on test for Shade/Normal | Improvement at oblique angles with no color shift; if zero on Shade/Normal, inspect sampler minFilter/mipmaps |
| Skin/cloth hue skew | Neutral/ACES/AgX exposure variants, role-mask hue/ΔE | Reject variants shifting skin hue >5–6° or saturating to clipped |

### 6.4 Tone-mapping / exposure comparison protocol (avoid brightness confound)

- Capture baseline, Neutral, ACES, and AgX exposure 1.08 on the same four color cameras + `baseline__bg_light__front_bust` / loft. Lab config keeps exposure 0.98 for Neutral/ACES; existing interactive Lab used Neutral 1.0 and ACES 0.94 — **do not compare Lab captures with historical UI screenshots**. If needed, a follow-up custom config at Neutral 1.0 / ACES 0.94 can separate curve from exposure `[源码/待确认]`.
- Report absolute mean/P95 **and** normalized shape metrics (span, `P50−P10`, neutral-bright, hue/chroma, clipped). A mode that only raises mean luma without increasing span or reducing clipped is not a tonal win.
- Keep key/fill/rim/background/hair mode identical across tone-map captures. Finish material/light changes under baseline AgX first, then re-check only the top 2 tone-map candidates on the combined config.

### 6.5 Guardrails against masking defects

- Do not add/raise contrast, saturation, exposure, CAS sharpness or bloom to hide baked facets, white hair patches, or flat face shading; these metrics can improve while artifacts remain. Each post parameter needs an independent off/on A/B reason.
- No new grading pass/LUT in this milestone; the pipeline already has AgX+exposure+vignette+bloom+CAS. Any extra grading needs measured basis after asset/light/shading fixes.
- Preserve texture color spaces: sidecars `NoColorSpace`; normals `NoColorSpace`; any future `shadingShiftTexture` data must be forced `NoColorSpace` after load because three-vrm 3.5.5 assigns sRGB to it `[源码]`.
- For KTX2 comparison, keep same tone/shader config and evaluate PSNR/ROI metrics; normal-map downsizing 1K→512 and shade 2K→1K may affect high-frequency glints, so check `hair_macro`/`accessory_head` not only full-body.

## 7. Visual Comparison Metrics & Production Recommendation

### 7.1 Masks and ROI definitions

- **Preferred (exact) matte**: Lab `renderMaterialId()` flat unlit role-ID pass: hair `#ff0000`, metal `#00ff00`, crystal `#0000ff`, ribbon `#ffff00`, cloth `#ff00ff`, jacket `#00ffff`, skin `#ff8000`, face `#80ff00`, other `#808080` (`roles.ts`). Capture per camera in the same pose; use role-ID nearest color + 1-px erosion to avoid AA fringe; keep outlines as separate edge band. `ribbon` is isolated via zero-DC cloned materials tagged `animeRole='ribbon'`; report `jacket` and `cloth` separately or combined as cloth family.
- **Interim (this audit)**: proxy boxes + color masks in `scripts/research/lighting_roi_audit.py` (hair: blue-dominant non-bg; skin: warm non-bg & Y>.22; cloth: non-bg & Y>.20 & S<.46 & B≥.95R; accessories: projected material-bound boxes + non-bg). Not pixel-exact; relative A/B only.
- **Views coverage**: front/front_bust, three_quarter/full_34, side_left (optional side_right), back/back_bust, backlit_bust, hair_macro, accessory_head/accessory_torso, full_front/full_back; dark/light/loft backgrounds; QA legacy `qa_hair_closeup` only for relaxed-pose regression.

### 7.2 Metric definitions

| Metric | Definition | Baseline anchors (`[实测]`) |
| :--- | :--- | :--- |
| Luma `Y` | Rec.709 weighted sRGB-encoded [0,1] per pixel | Face 0.541; jacket 0.471; hair 0.211; legs 0.521 |
| Contrast / tonal span | `P95−P5`, `P90−P10`, `std(Y)`, `IQR` | Face span .111; jacket .303–.337; legs .127; hair `.380–.425` (mask selection caveat) |
| Deep shadow | `P5`, `P10`, `darkPct = %(Y<0.25)` | Jacket P10 .303–.343, P5 .257–.301; hair P10 .06; face P10 .50 |
| Highlight / clipping | `neutralBright% = %(Y>.42 & S<.38)`, `P95`. `clipped% = %(max(R,G,B)≥250/255)`, `skinRedClip%`, `highlight% = %(Y>.65)` | Jacket NB 68–71%; skin NB 95–99%; global clipped 0; no ROI P95 > .60 |
| Colour | mean HSV `S`, circular mean hue (sat>.08), hue std, CIE Lab `a*, b*, C*`, `B/R`; shadow-chroma = `S` of bottom-quintile luma pixels | Face hue 19°, S .193; jacket hue -84°..-122°, S .188–.254; legs hue 5°, S .170; metal/crystal hue -89/-92° |
| Material separation | Pairwise Δ(mean Y), Δhue, ΔC* between material masks; highlight peak `P99−P50` per material | Metal P95 .539 vs crystal .551 vs cloth .587; all < .60; need new peaks for hard accessories |
| Backlight dark side | In `backlit` front_bust/three_quarter: median & P10 of face/body mask luma (key behind), ratio to baseline; shadow chroma | No true backlit QA case yet (`night_lamp_rim` still key az 36°) → `[待确认]` |
| Rim separation | For role mask: edge band `E = M & ~erode(M,3px)`, interior `I = erode(M,12px) & ~erode(M,20px)`; `rimDelta=P50(Y_E)−P50(Y_I)`; perimeter coverage = `%E with Y_E > Y_I+0.03`; hue/chroma of E vs I | Coarse QA edge−inner median: face +.141, hair +.108, left45 +.035, back +.084; not pure rim (includes outline/cloth) |
| Silhouette contrast | `abs(P50(Y_edgeband) − P50(Y_outer annulus 5–10px))`; report dark vs light bg separately | Dark bg outer luma .054; coarse ring−outer .248–.339. Light bg `#d9d5e2` luma ~.84 → test light-bg edge ≥.12 |
| Structure / perf | `DC`, `Tris` from capture telemetry vs suite baseline; console errors/exceptions; compile/injection failures; FPS observation only | QA baseline DC 61 / Tris 167,293; 0 runtime errors `[已核验]` |
| Determinism | Two captures same config/camera/pose → PNG SHA256 equal (or max pixel delta 0); fixed 180-step relaxed settle | Repeat-capture gate `[建议]` |

### 7.3 Suggested decision gates (calibrate on first Lab run; `[建议]`)

- **Hard fail**: clipped% increases above 0 (skin R clip > 0); DC/Tris change for light/shading/color config changes; shader injection/compile failure or console error; nondeterministic repeat; visible new banding/halo at 2× crops; face hue shifts >6° or skin P95 >0.65; hair patch area/neutral-bright grows vs baseline; cut out fine details (eye/lash) by shadow/rim.
- **Win thresholds (same camera & mask, vs baseline)**: cloth span +≥0.03 (or NB down 5–12 pt while span rises); shadow P10 +≥0.015 for fill without losing >0.02 span; face lit/shadow ratio ≥1.04–1.30 and span +≥0.02; hair spec mode mean luma not > baseline +0.02 and highlight localized; metal/crystal/ribbon highlight contrast/P95-P10 +≥0.04 with hue/chroma distinct from cloth and 0 clipped; rimDelta +≥0.02 without uniform 100% coverage; backlit dark-side face/body median Y ≥0.18–0.38, P10 ≥0.12, shadow saturation retained; Neutral/ACES span +≥0.04 with skin hue Δ≤5° and clipped 0; bloom/cas/smaa off character ROI meanAbsDiff ≤1/255 means non-factor.

### 7.4 P0 / P1 / conditional production recommendation

| Priority | Item | Why | Scope boundary |
| :--- | :--- | :--- | :--- |
| **P0** | Decide hair spec baseline: keep candidate `hairSpecScale: 0` (or ≤0.25) in production profile before any new highlight | G3 proves largest visual defect with zero cost; cannot ship “oiled white patches” | Profile value / candidate; no new asset |
| **P0** | Add independent cool fill light + lower key elevation (layered_v1 logic) after single-variable A/B; validate face/cloth/rim | Current profile lacks fill; key el 44° flattens form; Lab already has preset | Profile schema extension + client parity later; keep keys/values in JSON, no ad-hoc constants |
| **P0** | Validate/fix FaceSDF and shadow pipeline (Lab casters/receivers, normalBias, SDF binding/sweep) | Face flatness cannot be attributed/fixed while sweep Δ<0.01 and no caster exists; avoids stacking shaders over a broken base | Lab/diagnostic; production profile existing SDF fields |
| **P0 (diagnostic)** | Run color suite (bloom/CAS/SMAA/Neutral/ACES/exposure/aniso) and lighting/ shading matrices before adopting extra shader passes | Zero-cost if Neutral or bloom off wins; prevents masking defects; confirms IBL no-op | Config-only experiments |
| **P1** | Adopt `soft_profile` (or `soft_param` if sufficient) for cloth/hair/body with face kept SDF-dominated; `ramp3` only if wins cloth/hair | Per-role softness is key to non-plastic anime look; prototype exists | Custom GLSL injection anchored to MToon; keep stock fallback/feature flag |
| **P1** | Flow/strand-mask hair highlight + hair rim; clone ribbon materials for sheen/fuzz; stylized metal/crystal lobes (rim/glint/internal) | Fixes “flat hair after spec off” and accessory sameness without PBR; zero extra DC; preserves palette | Lab-validated shader layer/profile JSON; suppress old spec only for overridden roles |
| **P1** | Albedo+Shade defacet cleanup (cloth/jacket/ribbon) and complete KTX2 decision; optional Shade/Normal mipmap enable | Baked facet is asset-level; prototype proved −21–22% mid-gradient and visual gain; residual in Shade | Asset pipeline/derived VRM only; original immutable; keep texture hashes/manifests |
| **P1** | Tone mapping / exposure decision from color suite; move SMAA after OutputPass only if linear-SMAA proves weak | Tone map is free lever if data supports; do not bundle with material fixes | Profile/TOML only; no contrast node |
| **G4 / conditional** | True TANGENT/Flow anisotropy, Shading Grade Texture/Bang shadow mask, alpha-cutout hair, normal editing, SSAO/bounce light | Only after flow map/stylized lobes, defacet, soft shading, fill/rim still fail acceptance; needs new textures/UV/Blender | Separate asset milestone; not in first production patch |
| **Not recommended** | Full PBR hair/whole-character conversion, SSAO/GI/SSR heavy passes, raising CAS/contrast/exposure to hide washout, IBL tuning as character fix | Shader/cost/asset mismatches; masks defects; IBL unreachable to MToon `[源码]` | Keep PBR hair as diagnostic reference only |

### 7.5 Open questions `[待确认]`

1. Runtime A/B of `ibl_off` / `hemi_low`: confirm IBL truly has zero character effect and quantify hemi weight after AgX.
2. Why face skin ROI changes <0.01 luma across ±60° key sweep: inspect SDF texture channels/uv/direction/dualChannel, and A/B `faceSdf.enabled`; existing whole-frame ±60 asymmetry (27.14% vs 10.53%) remains unexplained.
3. Actual sampler/mipmap behavior of Shade/Normal textures in Lab runtime; whether anisotropy 1 vs 8 affects them.
4. Whether backlit preset leaves face readable with fill .45; whether Lab hair rim needs an un-gated backlit term.
5. Whether `lighting.fill` should be promoted to `RenderingProfile` with az/el fields, and whether secondary-light weighting `.22` needs a per-light/config multiplier for fill to be effective without raising total intensity.
6. Production cost of 3–4 directional lights + custom lobes on mobile; DC/Tris stay constant, FPS/thermal must be measured on device, not headless.
7. Shadow caster/receiver parity after new Material Lab pose; verify whether client all-mesh casters actually produce a usable forehead bang shadow on OPAQUE hair given normalBias 0.012 and the Skin-profile 0.32 shadow attenuation.

### 7.6 Handoff checklist for synthesis into `ANIME_LIGHTING_RESEARCH.md` / `MATERIAL_EXPERIMENT_MATRIX.md`

- Copy each material row from §1.4 with tags intact; do not turn proxy ROI numbers into “material-only” coverage claims.
- For every technology in §3.2 table, keep the 8 question columns and the P0/P1/conditional tag; add Lab A/B verdicts when captures arrive.
- Preserve three corrections to older docs: (a) `ambient` = hemisphere intensity, Lab ignores ambient color; (b) IBL does not reach MToon by shader path (pending `ibl_off` confirmation); (c) QA Lab has no avatar casters, client has all-mesh casters; Skin shadow is attenuated 32% before FaceSDF.
- Record evidence paths and script commit/command for every `[实测]` claim; mark any unrun experiment `[待确认]`, never “verified”.
- Attach final matrix rows from `lighting_experiment_plan.md` §7 verdict template (config diff, baseline→candidate metrics, verdict, confounds, production tag) to keep decisions auditable and reversible.
