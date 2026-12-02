# Neeko Colab GPU Labs (Motion Factory + Qwen-Audio-3.1-Jev)

Two Colab GPU notebooks live here for `ego-browser`:
1. **`neeko_motion_factory.ipynb`** — Generate custom **Neeko-scaled `.bvh`** clips on Google Colab GPU and bake them locally into **5-channel bone-masked `.vrma`** animations.
2. **`qwen_audio_jev_lab.ipynb`** — Benchmark **`FunAudioLLM/Qwen-Audio-3.1-Jev-Tiny`** (`0.8B` Dense, `160ms` streaming) and optional `Qwen-Audio-3.1-Jev` (`35B-A3B`) on backchannel/barge-in/fatigue audio and optionally expose a `/decide` FastAPI bridge for Neeko's `QwenAudioJevProvider`.

## Motion Factory Pipeline Overview

1. **Open [neeko_motion_factory.ipynb](./neeko_motion_factory.ipynb) in Google Colab** (T4 GPU runtime).
2. Choose your capture/generation track:
   - **Track A (Text-to-Motion)**: Feed a HumanML3D / MotionGPT / MDM `(T, 22, 3)` `.npy` joint sequence into `joints22_to_neeko_bvh()`.
   - **Track B (Monocular Phone Video -> 3D Pose)**: Upload a `.mp4` / `.mov` video clip and run `video_to_neeko_bvh()` (MediaPipe 3D World Pose, or swap in WHAM/GVHMR).
3. Download the exported `.bvh` (already calibrated with Frame 0 T-pose, `30 fps`, and Neeko's `1.4313 m` stature / `0.7915 m` hips height).

## Local `pnpm bake:vrma` + Channel-Mask Workflow

1. Place the downloaded `<slot>.bvh` file into:
   ```text
   apps/client/assets/mocap_inbox/<slot>.bvh
   ```
2. Add the clip entry to `scripts/retarget_config.json` under `"clips"` (printed by Cell 5 in the notebook).
3. Bake the `.vrma` binary locally using Blender 5.3:
   ```bash
   pnpm bake:vrma
   ```
   This writes `apps/client/public/animations/<slot>.vrma` and updates `apps/client/public/animations/manifest.json`.
4. Annotate the slot in `apps/client/public/models/neeko_capabilities.json` (`v2.3.0+`) with its Phase 2 channel-mask metadata:
   - `channels`: subset of `["lowerBody", "torsoSpine", "leftArm", "rightArm", "headGaze"]` (keep arm/upper gestures off `lowerBody` so Neeko can keep sitting or typing while gesturing!).
   - `postureConstraint`: `"any" | "stand_only" | "sit_only"`
   - `priority`: `0` (ground), `1` (activity/idle), `2` (dialogue/LLM), `3` (reflex/high-priority)
   - `interruptible`: `true | false`
5. Verify everything passes:
   ```bash
   pnpm typecheck && pnpm test
   ```
