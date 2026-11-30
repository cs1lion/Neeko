# Route B — Hunyuan Native Stage 1

Stage 1 keeps Hunyuan's native head, body, hair, silhouette and PBR maps. It does not import VRoid geometry and does not create facial shape keys.

## Source assets (read-only)

- `D:/Neeko-project/assets/redesign/hunyuan_studio/outfitA_preseg.glb`
  - SHA-256: `2851acc0a10d063d710e979da29621f1475be8d8f858a448eee67225c15441f6`
- `D:/Neeko-project/assets/redesign/hunyuan_studio/outfitB_preseg.glb`
  - SHA-256: `445d6bd493694109b45d62a8ba41f5eb65ebf2978473d7b61a877704d755cdd2`

The pipeline verifies both hashes again after processing. All generated files stay under the ignored `assets/route-b/` directory in the isolated worktree.

## Reproduce

```bash
blender --background --python scripts/blender/route_b_prep.py -- \
  --outfit-a D:/Neeko-project/assets/redesign/hunyuan_studio/outfitA_preseg.glb \
  --outfit-b D:/Neeko-project/assets/redesign/hunyuan_studio/outfitB_preseg.glb \
  --out-dir assets/route-b

blender --background --python scripts/blender/route_b_rig.py -- \
  --input assets/route-b/neeko_route_b_stage1a_prep.blend \
  --out-dir assets/route-b

blender --background --python scripts/blender/route_b_render_verify.py -- \
  --input assets/route-b/neeko_route_b_stage1_rigged.blend \
  --out-dir assets/route-b/renders

blender --background --python scripts/blender/route_b_tail_sway.py -- \
  assets/route-b/neeko_route_b_stage1_rigged.blend assets/route-b/renders
```

## Stage 1 results

| Gate | Result |
| --- | --- |
| Native Hunyuan face/body/hair | Preserved |
| VRoid geometry imported | No |
| PBR maps | Albedo / ORM / Normal preserved at 2K |
| Rest pose | Native **A-pose** (see below) |
| Outfit A triangles | 55,298 |
| Outfit B triangles | 54,198 |
| Armature bones | 84 |
| Unweighted vertices | 0 |
| Orphaned vertex groups | 0 |
| Vertices over 4 influences | 0 (pruned when writing) |
| Facial shape keys | 0 |
| Worst face stretch, arms raised | 3.6x, 0 faces over 4x |
| Outfit A boot sole min Z | `+0.00014 m` |
| Outfit B boot sole min Z | `-0.00008 m` |
| Forearm twist | `COPY_ROTATION`, influence `0.45` |
| Skirt | 6 radial sectors / 12 skirt bones, monotonic leg blend |
| Cat tail | Single continuous loft, native tail atlas region, smooth under sway |

`DC <= 90` and `TRI <= 65k` remain telemetry guardrails, not reasons to flatten the face or silhouette.

## Three decisions that fixed the Stage 1 deformation

**Keep the native A-pose.** Forcing the Hunyuan figure into a T-pose tore the
flared sleeves into horizontal wings and smeared the atlas UVs into geometric
patchwork. VRM / `three-vrm` retarget an A-pose rest skeleton directly, so the
rig now follows the measured sleeve axis instead of fighting it.

**Never blend unrelated bones across one face.** The coarse native body mesh has
mittens that sit right beside the thighs at rest, and the shoulder bone passes
within ~0.12 m of the neck. Proximity-based weights therefore put `Hand` and
`UpperLeg`, or `Shoulder` and `Neck`, on the corners of the same triangle and
shredded it by 100-600x when the arm raised. Body mesh *islands* are now
classified as arm or leg regions with no cross-chain blend, and the jacket ramp
is a continuous distance comparison.

**Fluff is shading, not geometry.** Spiky low-poly tufts read as lumps once the
material is glossy, so the tail tube stays round and its softness comes from the
root-to-tip gradient plus a sheen rim.

`route_b_render_verify.py` measures the worst face-area inflation with both arms
raised and fails the run above 4x. `route_b_tail_sway.py` renders the tail across
an idle sway cycle to confirm the surface stays continuous while it bends. The
blend ramp endpoints were swept against the stretch metric rather than chosen by
hand; `JACK` in `route_b_rig.py` records the winning set.

## The tail banding, and how it was found

Ring-periodic bands ran along the tail and resisted five plausible fixes. Each
was eliminated by measurement instead of guessing:

| Hypothesis | Test | Result |
| --- | --- | --- |
| Geometric tufts | Remove circumferential wobble | bands stayed |
| Frame flip in the loft | Parallel-transport frame | bands stayed |
| Stripe modulation | Flatten albedo to a pure gradient, drop normal map | bands stayed |
| Sheen rim | Sheen weight 0 | bands stayed |
| Shadow acne | Disable cast/receive shadows | bands stayed |
| Faceting | Clay render, smooth vs flat | smooth clay was clean |

A plain-coloured tail was perfectly smooth while the textured one banded, so the
texture lookup was implicated. Dumping the UVs exposed the real defect: the loft
created a UV layer but never wrote per-loop coordinates, so every face kept the
default 0-1 square and each ring re-sampled the entire gradient. Assigning U
around the tube and V along its length removed the bands outright.

## Tail shape provenance

The centreline lives once, in `TAIL_CONTROLS` (`route_b_prep.py`), and the rig
imports it, so skeleton and mesh cannot drift. Its silhouette follows the source
figure: hangs from the hips, sweeps outward, then hooks up into a single swollen
plume; the source fork is dropped.

`route_b_measure_tail.py` reports the source scale (spans z 0.26-0.58, y 0.02-0.33).
The centreline is authored rather than auto-extracted, because the source
`part_3` tail is ~1800 fur clumps and both a PCA fit and a skeleton walk produced
a folded, knotted tail. Compare against the source using the side/back panels of
`hunyuan_eval_outfitA_1m_4k.png`.

## Verification renders

- `assets/route-b/renders/stage1_apose_verified.png`
- `assets/route-b/renders/stage1_arms_raised_twist_verified.png`
- `assets/route-b/renders/stage1_high_leg_lift_skirt_verified.png`
- `assets/route-b/renders/stage1_back_and_tail_verified.png`
- `assets/route-b/renders/tail_sway_sheet.png` (idle sway, five phases)

Machine-readable audits:

- `assets/route-b/audit/stage1a_prep_audit.json`
- `assets/route-b/audit/stage1_rig_audit.json`
- `assets/route-b/renders/stage1_render_audit.json` — includes `arm_stretch`, the
  per-mesh worst face-area ratio under the raised-arm stress pose

Stage 2 (native Hunyuan facial rig, ARKit/custom shape keys) starts only after owner approval of the Stage 1 renders.
