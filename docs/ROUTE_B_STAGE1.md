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
| Outfit A triangles | 55,564 |
| Outfit B triangles | 52,464 |
| Armature bones | 84 |
| Unweighted vertices | 0 |
| Orphaned vertex groups | 0 |
| Facial shape keys | 0 |
| Outfit A boot sole min Z | `+0.00014 m` |
| Outfit B boot sole min Z | `-0.00008 m` |
| Forearm twist | `COPY_ROTATION`, influence `0.45` |
| Cat tail | Single continuous S-curve, native tail UV/PBR region |
| Sleeve refinement | Tapered radial volume, shoulder anchor blend, 1.8 mm rim |
| Skirt refinement | 6 radial sectors / 12 skirt bones with monotonic leg blend |

`DC <= 90` and `TRI <= 65k` remain telemetry guardrails, not reasons to flatten the face or silhouette.

## Verification renders

- `assets/route-b/renders/stage1_tpose_verified.png`
- `assets/route-b/renders/stage1_arms_raised_twist_verified.png`
- `assets/route-b/renders/stage1_high_leg_lift_skirt_verified.png`
- `assets/route-b/renders/stage1_back_and_tail_verified.png`

Machine-readable audits:

- `assets/route-b/audit/stage1a_prep_audit.json`
- `assets/route-b/audit/stage1_rig_audit.json`
- `assets/route-b/renders/stage1_render_audit.json`

Stage 2 (native Hunyuan facial rig, ARKit/custom shape keys) starts only after owner approval of the Stage 1 renders.
