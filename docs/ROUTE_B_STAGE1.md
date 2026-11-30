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
```

## Stage 1 results

| Gate | Result |
| --- | --- |
| Native Hunyuan face/body/hair | Preserved |
| VRoid geometry imported | No |
| PBR maps | Albedo / ORM / Normal preserved at 2K |
| Rest pose | Native **A-pose** (see below) |
| Outfit A triangles | 54,698 |
| Outfit B triangles | 53,598 |
| Armature bones | 84 |
| Unweighted vertices | 0 |
| Orphaned vertex groups | 0 |
| Vertices over 4 influences | 0 (pruned when writing) |
| Facial shape keys | 0 |
| Worst face stretch, arms raised | 3.0x, 0 faces over 4x |
| Outfit A boot sole min Z | `+0.00014 m` |
| Outfit B boot sole min Z | `-0.00008 m` |
| Forearm twist | `COPY_ROTATION`, influence `0.45` |
| Cat tail | Single continuous S-curve, native tail UV/PBR region |
| Skirt | 6 radial sectors / 12 skirt bones, monotonic leg blend |

`DC <= 90` and `TRI <= 65k` remain telemetry guardrails, not reasons to flatten the face or silhouette.

## Two decisions that fixed the Stage 1 deformation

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

`route_b_render_verify.py` measures the worst face-area inflation with both arms
raised and fails the run above 4x. The blend ramp endpoints were chosen by
sweeping against that metric rather than by hand; `JACK` in `route_b_rig.py`
records the winning set.

## Verification renders

- `assets/route-b/renders/stage1_apose_verified.png`
- `assets/route-b/renders/stage1_arms_raised_twist_verified.png`
- `assets/route-b/renders/stage1_high_leg_lift_skirt_verified.png`
- `assets/route-b/renders/stage1_back_and_tail_verified.png`

The tail centreline lives once, in `TAIL_CONTROLS` (`route_b_prep.py`), and the
rig imports it, so skeleton and mesh cannot drift. Its silhouette follows the
source figure: hangs from the hips, sweeps outward, then hooks up into a single
soft teardrop plume (the source fork is dropped).

**Fluff is shading, not geometry.** Spiky low-poly tufts read as lumps once the
material is glossy, so the tube stays round and smooth while the fur comes from
fine axial strands in the albedo/normal maps plus sheen for the fuzzy rim
(`build_tail_material`). The tip is closed with a tapered dome; capping a
uniform tube instead looked like a cut pipe, and tapering too early looked like
a sausage.

`route_b_measure_tail.py` recovers the source scale: the tail spans z 0.26-0.58,
y 0.02-0.33, with perpendicular radius 0.019-0.039. The centreline itself is
authored rather than auto-extracted, because the source `part_3` tail is ~1800
fur clumps and both a PCA fit and a skeleton walk produced a folded, knotted
tail. Compare against the source with the side/back panels of
`hunyuan_eval_outfitA_1m_4k.png`.

`stage1_render_audit.json` also carries `arm_stretch`, the per-mesh worst
face-area ratio under the raised-arm stress pose.

Machine-readable audits:

- `assets/route-b/audit/stage1a_prep_audit.json`
- `assets/route-b/audit/stage1_rig_audit.json`
- `assets/route-b/renders/stage1_render_audit.json`

Stage 2 (native Hunyuan facial rig, ARKit/custom shape keys) starts only after owner approval of the Stage 1 renders.
