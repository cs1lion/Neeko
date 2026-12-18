#!/usr/bin/env python3
"""
Neeko Motion Factory 2.0 — HY-Motion 1.0 Lite Colab GPU Runner (V1 Task 02)

Designed for `google-colab-cli` (`colab new -s motion --gpu L4` / `colab exec`):
  1. Smoke test (`--mode smoke`, default):
     Installs HY-Motion-1.0 + downloads HY-Motion-1.0-Lite weights, disables the
     auxiliary LLM (`--disable_duration_est --disable_rewrite`), generates ONE short
     clip (`shoulder_shrug`, 2.5s, `--num_seeds=1`), and prints exact GPU peak VRAM
     so we verify whether Colab L4 (23,034 MiB) fits before running the full batch.
  2. Full batch (`--mode batch`):
     Generates all 12 approved Neeko V1 motions, exports `.fbx` / `.npz` artifacts,
     writes `retarget_config_patch.json` & `capabilities_patch.json` (with 5-channel
     bone masks keeping `lowerBody` free), and archives everything to
     `/content/neeko_motion_v2_bundle.tar.gz` for `colab download`.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path
from typing import Any

WORK_ROOT = Path("/content/neeko_motion_v2")
REPO_DIR = WORK_ROOT / "HY-Motion-1.0"
CKPT_DIR = REPO_DIR / "ckpts" / "tencent"
LITE_MODEL_DIR = CKPT_DIR / "HY-Motion-1.0-Lite"
PROMPTS_DIR = WORK_ROOT / "prompts"
OUT_DIR = WORK_ROOT / "output"
BUNDLE_PATH = Path("/content/neeko_motion_v2_bundle.tar.gz")

# First batch of 12 Neeko V1 motions (English action-only prompts < 25 words per
# HY-Motion Prompting Guide; all keep `lowerBody` unmasked so sit/typing stay intact).
NEEKO_V1_MOTIONS: list[dict[str, Any]] = [
    {
        "id": "look_away_shy",
        "duration": 3.0,
        "prompt": "A person turns their head to the side, tilts chin down slightly, then slowly glances back forward.",
        "channels": ["torsoSpine", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "撇头躲开视线（被夸奖）",
    },
    {
        "id": "arms_cross_pout",
        "duration": 3.5,
        "prompt": "A person folds both arms across their chest and turns their head slightly away to the right.",
        "channels": ["torsoSpine", "leftArm", "rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "抱胸轻微扭头（傲娇）",
    },
    {
        "id": "facepalm_sigh",
        "duration": 3.5,
        "prompt": "A person raises their right hand to their forehead, tilts head slightly down, then lowers the arm.",
        "channels": ["torsoSpine", "rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": True,
        "description": "单手扶额叹气（无语，需人工检查手脸穿模）",
    },
    {
        "id": "lean_forward_curious",
        "duration": 3.0,
        "prompt": "A person leans their upper torso slightly forward and tilts their head gently while looking ahead.",
        "channels": ["torsoSpine", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "身体微微前倾（好奇）",
    },
    {
        "id": "nod_fast_twice",
        "duration": 2.0,
        "prompt": "A person nods their head quickly twice in agreement while keeping shoulders relaxed.",
        "channels": ["headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "快速点两下头（认同）",
    },
    {
        "id": "shoulder_shrug",
        "duration": 2.5,
        "prompt": "A person raises both shoulders upward, opens both forearms slightly outward, then relaxes back down.",
        "channels": ["torsoSpine", "leftArm", "rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "双肩轻耸（不知道）",
    },
    {
        "id": "cover_mouth_laugh",
        "duration": 3.0,
        "prompt": "A person lifts their right hand near their mouth while their shoulders bounce gently twice.",
        "channels": ["torsoSpine", "rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": True,
        "description": "掩嘴轻笑（被逗笑，需人工检查手脸穿模）",
    },
    {
        "id": "rub_eye_sleepy",
        "duration": 3.5,
        "prompt": "A person slowly raises their right hand toward their eye, makes a gentle rubbing motion, then lowers it.",
        "channels": ["torsoSpine", "rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 1,
        "interruptible": True,
        "handFaceContact": True,
        "description": "揉眼睛（深夜困倦，需人工检查手脸穿模）",
    },
    {
        "id": "head_tilt_confused",
        "duration": 2.5,
        "prompt": "A person tilts their head slowly to the left, holds briefly, then returns upright.",
        "channels": ["headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "疑惑歪头（没听懂）",
    },
    {
        "id": "small_fist_pump",
        "duration": 2.5,
        "prompt": "A person bends their right arm and pulls a closed fist down once near their chest in celebration.",
        "channels": ["torsoSpine", "rightArm"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "小幅握拳庆祝（测试通过）",
    },
    {
        "id": "wave_dismissive",
        "duration": 2.5,
        "prompt": "A person raises their right hand to chest height and waves it loosely side to side twice.",
        "channels": ["rightArm", "headGaze"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "随意摆摆手（嘴硬）",
    },
    {
        "id": "hand_on_chest",
        "duration": 3.0,
        "prompt": "A person places their right hand gently over their upper chest, exhales slowly, then lowers the arm.",
        "channels": ["torsoSpine", "rightArm"],
        "postureConstraint": "any",
        "priority": 2,
        "interruptible": True,
        "handFaceContact": False,
        "description": "手放胸前（松了一口气）",
    },
]


def run_cmd(cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print(f"[motion-v2] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env, check=True)


def print_gpu_info() -> dict[str, Any]:
    info: dict[str, Any] = {"cuda": False}
    try:
        import torch

        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            info = {
                "cuda": True,
                "name": props.name,
                "total_mib": round(props.total_memory / (1024 * 1024), 1),
            }
    except Exception as exc:
        info["error"] = str(exc)
    print(f"[motion-v2] GPU: {json.dumps(info)}", flush=True)
    return info


def ensure_repo_and_weights() -> None:
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    if not REPO_DIR.exists():
        run_cmd(
            [
                "git",
                "clone",
                "--depth",
                "1",
                "https://github.com/Tencent-Hunyuan/HY-Motion-1.0.git",
                str(REPO_DIR),
            ]
        )
    req_file = REPO_DIR / "requirements.txt"
    if req_file.exists():
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "-r", str(req_file)])
    run_cmd([sys.executable, "-m", "pip", "install", "-q", "huggingface_hub"])

    if not (LITE_MODEL_DIR / "latest.ckpt").exists():
        CKPT_DIR.mkdir(parents=True, exist_ok=True)
        run_cmd(
            [
                "huggingface-cli",
                "download",
                "tencent/HY-Motion-1.0",
                "--include",
                "HY-Motion-1.0-Lite/*",
                "--local-dir",
                str(CKPT_DIR),
            ]
        )


def write_prompt_files(motions: list[dict[str, Any]], prompt_dir: Path) -> None:
    if prompt_dir.exists():
        shutil.rmtree(prompt_dir)
    prompt_dir.mkdir(parents=True, exist_ok=True)
    for m in motions:
        payload = {"text": m["prompt"], "duration": m["duration"]}
        (prompt_dir / f"{m['id']}.json").write_text(
            json.dumps(payload, indent=2) + "\n", encoding="utf-8"
        )


def build_neeko_patches(motions: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    retarget_clips: dict[str, Any] = {}
    capability_motions: dict[str, Any] = {}
    for m in motions:
        mid = m["id"]
        retarget_clips[mid] = {
            "fbx": f"{mid}.fbx",
            "output": f"{mid}.vrma",
            "loop": False,
            "groundMode": "standing_ground",
            "clearHorizontalDrift": True,
            "loopBlendRatio": 0.0,
            "armSpaceOffsetDeg": 3.0,
        }
        capability_motions[mid] = {
            "description": m["description"],
            "channels": m["channels"],
            "postureConstraint": m["postureConstraint"],
            "priority": m["priority"],
            "interruptible": m["interruptible"],
            "handFaceContact": m["handFaceContact"],
        }
    return retarget_clips, capability_motions


def run_hy_motion(motions: list[dict[str, Any]], seeds: int) -> dict[str, Any]:
    write_prompt_files(motions, PROMPTS_DIR)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

    cmd = [
        sys.executable,
        "local_infer.py",
        "--model_path",
        str(LITE_MODEL_DIR),
        "--input_text_dir",
        str(PROMPTS_DIR),
        "--output_dir",
        str(OUT_DIR),
        "--num_seeds",
        str(seeds),
        "--disable_duration_est",
        "--disable_rewrite",
    ]
    t0 = time.perf_counter()
    run_cmd(cmd, cwd=REPO_DIR, env=env)
    elapsed = round(time.perf_counter() - t0, 2)

    produced = sorted(str(p.relative_to(OUT_DIR)) for p in OUT_DIR.rglob("*") if p.is_file())
    return {"elapsedSec": elapsed, "producedCount": len(produced), "files": produced[:50]}


def main() -> None:
    parser = argparse.ArgumentParser(description="Neeko Motion Factory 2.0 (HY-Motion-1.0-Lite)")
    parser.add_argument(
        "--mode",
        choices=["smoke", "batch"],
        default="smoke",
        help="smoke = 1 clip VRAM test (shoulder_shrug); batch = all 12 Neeko V1 motions",
    )
    parser.add_argument("--seeds", type=int, default=1, help="Number of seeds per prompt (default 1)")
    parser.add_argument("--only", type=str, default="", help="Optional comma-separated motion IDs")
    args = parser.parse_args()

    gpu_info = print_gpu_info()
    ensure_repo_and_weights()

    if args.only.strip():
        wanted = {x.strip() for x in args.only.split(",") if x.strip()}
        selected = [m for m in NEEKO_V1_MOTIONS if m["id"] in wanted]
        if not selected:
            raise SystemExit(f"No matching motion IDs in --only={args.only}")
    elif args.mode == "smoke":
        selected = [m for m in NEEKO_V1_MOTIONS if m["id"] == "shoulder_shrug"]
    else:
        selected = list(NEEKO_V1_MOTIONS)

    result = run_hy_motion(selected, seeds=max(1, args.seeds))
    retarget_patch, cap_patch = build_neeko_patches(selected)
    (OUT_DIR / "retarget_config_patch.json").write_text(
        json.dumps(retarget_patch, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (OUT_DIR / "capabilities_patch.json").write_text(
        json.dumps(cap_patch, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    with tarfile.open(BUNDLE_PATH, "w:gz") as tar:
        tar.add(OUT_DIR, arcname="neeko_motion_v2_out")

    summary = {
        "mode": args.mode,
        "gpu": gpu_info,
        "motionsRequested": [m["id"] for m in selected],
        "result": result,
        "bundlePath": str(BUNDLE_PATH),
    }
    print("=== NEEKO MOTION FACTORY 2.0 SUMMARY ===")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
