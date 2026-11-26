# Neeko Motion Sources (Mixamo Mocap + VRMA Pack Audit)

All 7 motion slots (excluding `wave.vrma`, which uses `VRMA_02` Greeting from `VRMA_MotionPack.zip`) are sourced from Adobe Mixamo using the standard `Y Bot` rig and exported to `apps/client/assets/mocap_inbox/*.fbx` (gitignored via `.gitignore`) for Blender retargeting into `apps/client/public/animations/*.vrma`.

## Global Mixamo Export Settings

- **Character Rig**: `Y Bot`
- **Format**: `FBX Binary (.fbx)` (`fbx7_2019`)
- **Skin**: `With Skin`
- **Frames per Second**: `30`
- **Keyframe Reduction**: `none`
- **Character Arm-Space**: `62` (prevents hand/forearm clipping against Neeko's white apron)

## Downloaded Slots (`apps/client/assets/mocap_inbox/`)

| Target File | Mixamo Clip Name | Mixamo Description | Arm-Space | In Place | Trim | Raw Frames (30fps) | Size (bytes) | Selection Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `idle.fbx` | `Happy Idle` | Happy Idle Variation 1 | `62` | N/A | `0–100%` | 61 | 2,194,928 | Primary choice; gentle upright breathing sway |
| `walk.fbx` | `Female Walk` | Female Normal Walk | `62` | `true` | `0–100%` | 32 | 2,062,624 | Primary choice; `In Place` enabled to avoid root drift |
| `sit_idle.fbx` | `Sitting Idle` | Sitting With Breathing Idle | `62` | N/A | `0–100%` | 130 | 2,239,248 | Primary choice; subtle seated breathing |
| `hands_on_hips.fbx` | `Angry` | Standing Angrily | `62` | N/A | `0–100%` | 218 | 3,397,216 | Fallback #1 (`Hands On Hips` returned no Mixamo match) |
| `stretch.fbx` | `Arm Stretching` | Stretching Arms By Pushing The Elbows | `62` | N/A | `0–100%` | 267 | 2,730,512 | Primary choice; natural arm stretch |
| `trip_recover.fbx` | `Edge Slip` | Slipping Off An Edge Then Regaining Balance | `62` | N/A | `0–62%` | 47 (trimmed from 75) | 2,143,664 | Fallback (`Slipping` search); trimmed at ~62% (`46/74`) right after upright balance recovery, cutting trailing forward bend |
| `peek.fbx` | `Look Around` | Look Around Nervously | `62` | N/A | `0–100%` | 135 | 2,333,200 | Primary choice; gentle curious/nervous glance |

## `VRMA_MotionPack.zip` Audit Note

Audited `C:\Users\18712\Downloads\VRMA_MotionPack.zip`:

- `VRMA_01`: Show full body
- `VRMA_02`: Greeting (already used by `apps/client/public/animations/wave.vrma`)
- `VRMA_03`: Peace sign
- `VRMA_04`: Shoot
- `VRMA_05`: Spin
- `VRMA_06`: Model pose
- `VRMA_07`: Squat

None of `VRMA_01`–`VRMA_07` match the 7 target behavior slots above, so all 7 slots were collected from Mixamo.
