#!/usr/bin/env python3
"""Region RGB / clipping / highlight metrics for Rendering Lab QA captures (G1 baseline).

Reads <qa_dir>/manifest.json + PNGs, writes metrics.json + metrics.md.
Requires Pillow + numpy (present in the local Anaconda Python).

Metric scope notes (important when interpreting metrics.json):
- `foregroundPct` / `foreground` / `bboxForegroundPct` are computed from a single
  top-left background sample (max-channel difference > 14). The Loft floor and
  background glow differ from that sample by far more than 14, so these fields are
  SCENE background-diff statistics, not a character matte.
- `hairCrown` is the mean over ALL pixels of a fixed normalized rectangle
  (`HAIR_BOX_DEFAULT` / `HAIR_BOX_HAIR_CLOSEUP`). The rectangle contains background,
  cat-ear inner fur and face-skin pixels; it is NOT a hair-only highlight metric.
- `faceSkin` and `jacket` are hand-tuned fixed normalized rectangles calibrated for
  the 1080x852 desktop canvas framing.

Usage: python scripts/rendering-lab/qa-analyze.py docs/rendering/evidence/qa_g1
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# Normalized [x0, y0, x1, y1] sample regions per case group (calibrated for 1080x852).
FACE_SKIN_BOX = (0.38, 0.52, 0.62, 0.66)
HAIR_BOX_DEFAULT = (0.30, 0.12, 0.70, 0.38)
HAIR_BOX_HAIR_CLOSEUP = (0.20, 0.25, 0.80, 0.68)
JACKET_BOX = (0.30, 0.34, 0.70, 0.60)

EXPECTED_DESKTOP_SIZE = (1080, 852)
FACE_CASE_IDS = {
    "face_closeup",
    "expr_happy",
    "expr_blink",
    "expr_mouth_aa",
    "face_light_sweep_neg60",
    "face_light_sweep_pos60",
}
JACKET_CASE_IDS = {"front_full", "left_45", "right_45", "back", "night_lamp_rim"}
PAIR_BASE = "face_closeup"
PAIR_TARGETS = ("expr_happy", "expr_blink", "expr_mouth_aa", "face_light_sweep_neg60", "face_light_sweep_pos60")


def luma(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def load_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB")).astype(np.float32)


def crop(arr: np.ndarray, box: tuple[float, float, float, float]) -> np.ndarray:
    h, w = arr.shape[:2]
    x0, y0, x1, y1 = box
    return arr[int(round(y0 * h)) : int(round(y1 * h)), int(round(x0 * w)) : int(round(x1 * w))]


def stats_from(region: np.ndarray) -> dict:
    if region.size == 0:
        return {}
    flat = region.reshape(-1, 3)
    lum = luma(flat) / 255.0
    mx = flat.max(axis=1)
    mn = flat.min(axis=1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0.0)
    return {
        "pixels": int(flat.shape[0]),
        "meanRGB": [round(float(v), 2) for v in flat.mean(axis=0)],
        "medianRGB": [round(float(v), 1) for v in np.median(flat, axis=0)],
        "meanLuma": round(float(lum.mean()), 4),
        "p95Luma": round(float(np.percentile(lum, 95)), 4),
        "clippedAnyChannelPct": round(float(100.0 * (mx >= 250).mean()), 3),
        "clippedRedPct": round(float(100.0 * (flat[:, 0] >= 250).mean()), 3),
        "darkPct": round(float(100.0 * (lum < 0.25).mean()), 3),
        "neutralBrightPct": round(float(100.0 * ((lum > 0.42) & (sat < 0.38)).mean()), 3),
        "meanSaturation": round(float(sat.mean()), 4),
    }


def analyze_case(path: Path, case: dict) -> dict:
    img = load_rgb(path)
    h, w = img.shape[:2]
    # Single top-left background sample; see module docstring: this is a scene background-diff mask.
    bg = np.median(img[: max(4, h // 40), : max(4, w // 40)].reshape(-1, 3), axis=0)
    dist = np.abs(img - bg).max(axis=2)
    fg_mask = dist > 14
    fg_pixels = img[fg_mask]
    out: dict = {
        "id": case["id"],
        "file": case["file"],
        "width": w,
        "height": h,
        "backgroundRGB": [round(float(v), 1) for v in bg],
        "foregroundPct": round(float(100.0 * fg_mask.mean()), 2),
        "bboxForegroundPct": None,
        "foreground": stats_from(fg_pixels.reshape(-1, 1, 3)) if fg_pixels.size else {},
        "telemetry": case.get("state", {}).get("telemetry"),
    }
    ys, xs = np.where(fg_mask)
    if len(xs):
        out["bboxForegroundPct"] = {
            "x": [round(float(100.0 * xs.min() / w), 1), round(float(100.0 * (xs.max() + 1) / w), 1)],
            "y": [round(float(100.0 * ys.min() / h), 1), round(float(100.0 * (ys.max() + 1) / h), 1)],
        }
    cid = case["id"]
    if cid in FACE_CASE_IDS or cid == "g3_face_closeup_hair_spec0":
        out["faceSkin"] = stats_from(crop(img, FACE_SKIN_BOX))
        out["hairCrown"] = stats_from(crop(img, HAIR_BOX_DEFAULT))
    if cid in {"hair_closeup", "g3_hair_closeup_hair_spec0", "g3_relaxed_hair_closeup_hair_spec0"}:
        out["hairCrown"] = stats_from(crop(img, HAIR_BOX_HAIR_CLOSEUP))
    if cid in JACKET_CASE_IDS:
        out["jacket"] = stats_from(crop(img, JACKET_BOX))
    return out


def diff_stats(a_path: Path, b_path: Path) -> dict:
    a = load_rgb(a_path)
    b = load_rgb(b_path)
    if a.shape != b.shape:
        return {"comparable": False}
    d = np.abs(a - b)
    return {
        "comparable": True,
        "meanAbsDiff": round(float(d.mean()), 3),
        "maxDiff": float(d.max()),
        "changedPixelsPct": round(float(100.0 * (d.max(axis=2) > 2).mean()), 2),
    }


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    qa_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/rendering/evidence/qa_g1")
    manifest = json.loads((qa_dir / "manifest.json").read_text(encoding="utf-8"))
    cases = manifest["cases"]
    present: dict[str, Path] = {}
    for c in cases:
        png_path = qa_dir / f"{c['id']}.png"
        if not png_path.exists():
            raise FileNotFoundError(f"Manifest lists case '{c['id']}' but {png_path} is missing")
        present[c["id"]] = png_path

    results = [analyze_case(present[c["id"]], c) for c in cases]

    # Fixed-box metrics are calibrated for the 1080x852 desktop canvas; warn if framing changed.
    expected_ids = (FACE_CASE_IDS | {"hair_closeup"}) | JACKET_CASE_IDS
    odd_sizes = sorted(
        {
            (r["id"], r["width"], r["height"])
            for r in results
            if r["id"] in expected_ids and (r["width"], r["height"]) != EXPECTED_DESKTOP_SIZE
        }
    )
    for cid, w, h in odd_sizes:
        print(
            f"WARNING: fixed region boxes are calibrated for {EXPECTED_DESKTOP_SIZE[0]}x{EXPECTED_DESKTOP_SIZE[1]}, "
            f"but {cid} is {w}x{h}",
            file=sys.stderr,
        )

    # Pairs only when both cases are part of this manifest (supports `--only` subset captures).
    pairs = {}
    pairs_skipped = []
    if PAIR_BASE in present:
        for b_id in PAIR_TARGETS:
            if b_id in present:
                pairs[f"{PAIR_BASE}__vs__{b_id}"] = diff_stats(present[PAIR_BASE], present[b_id])
            else:
                pairs_skipped.append(f"{PAIR_BASE}__vs__{b_id}: '{b_id}' not in manifest")
    else:
        pairs_skipped.append(f"{PAIR_BASE}__vs__*: '{PAIR_BASE}' not in manifest")
    if "face_light_sweep_neg60" in present and "face_light_sweep_pos60" in present:
        pairs["face_light_sweep_neg60__vs__pos60"] = diff_stats(
            present["face_light_sweep_neg60"], present["face_light_sweep_pos60"]
        )
    else:
        pairs_skipped.append("face_light_sweep_neg60__vs__pos60: sweep cases not both in manifest")

    metrics = {
        "qaDir": str(qa_dir).replace("\\", "/"),
        "capturedAt": manifest.get("capturedAt"),
        "runtimeErrors": {"consoleErrors": manifest.get("consoleErrors", []), "exceptions": manifest.get("exceptions", [])},
        "method": {
            "foregroundMask": "max-channel abs diff from top-left median background > 14; scene background-diff statistic (Loft floor/glow included), NOT a character matte",
            "legacyKeys": "foregroundPct / foreground / bboxForegroundPct use the scene background-diff mask described above",
            "regionBoxes": {
                "faceSkin": list(FACE_SKIN_BOX),
                "hairCrownDefault": list(HAIR_BOX_DEFAULT),
                "hairCrownHairCloseup": list(HAIR_BOX_HAIR_CLOSEUP),
                "jacket": list(JACKET_BOX),
            },
            "hairCrownNote": "mean over ALL pixels in the fixed normalized rectangle (luma>0.42 and saturation<0.38 for neutralBrightPct); includes background / cat-ear / face-skin pixels, not hair-only segmentation",
            "calibratedForCanvas": list(EXPECTED_DESKTOP_SIZE),
        },
        "cases": results,
        "pairs": pairs,
        "pairsSkipped": pairs_skipped,
    }
    (qa_dir / "metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")

    lines = [
        "# QA 图像指标（脚本生成）",
        "",
        f"- 采集时间：{manifest.get('capturedAt')}",
        f"- 运行时错误：console `{len(manifest.get('consoleErrors', []))}` / exception `{len(manifest.get('exceptions', []))}`",
        "- 口径说明：",
        "  - † “背景差分占比 / 背景差分均值 / 背景差分 p95 / 过曝像素%” 均基于 `与左上角中位背景色 max-channel 差 >14` 的场景背景差分区域；Loft 地面与背景光晕也会计入，**不是角色抠像掩膜**（bbox 因此常贴边）。",
        "  - ‡ `hairCrown 固定框中性亮斑%` 为固定归一化矩形框内**全部像素**的均值（luma>0.42 且 sat<0.38），框内含背景、猫耳与皮肤像素，**不是头发语义分割**；`faceSkin` 框为 (0.38,0.52,0.62,0.66)。",
        "",
        "| case | 尺寸 | 背景差分占比%† | 背景差分均值 RGB† | 背景差分 p95† | 过曝像素%† | 面部皮肤均值 RGB | 皮肤 R 通道截顶% | hairCrown 固定框中性亮斑%‡ |",
        "| --- | --- | ---: | --- | ---: | ---: | --- | ---: | ---: |",
    ]
    for r in results:
        fg = r.get("foreground", {})
        face = r.get("faceSkin", {})
        hair = r.get("hairCrown", {})
        lines.append(
            "| {id} | {w}×{h} | {cov}% | {rgb} | {p95} | {clip} | {face} | {rclip} | {hair} |".format(
                id=r["id"],
                w=r["width"],
                h=r["height"],
                cov=r["foregroundPct"],
                rgb="/".join(str(x) for x in fg.get("meanRGB", [])),
                p95=fg.get("p95Luma", "-"),
                clip=fg.get("clippedAnyChannelPct", "-"),
                face="/".join(str(x) for x in face.get("meanRGB", [])) if face else "-",
                rclip=face.get("clippedRedPct", "-") if face else "-",
                hair=hair.get("neutralBrightPct", "-") if hair else "-",
            )
        )
    lines += ["", "## 对照差异（pairs）", "", "| pair | meanAbsDiff | 变化像素(>2)% |", "| --- | ---: | ---: |"]
    for k, v in pairs.items():
        lines.append(f"| {k} | {v.get('meanAbsDiff', '-')} | {v.get('changedPixelsPct', '-')} |")
    if pairs_skipped:
        lines += ["", "未计算的 pairs（本次 manifest 缺少对应用例）：", ""]
        lines += [f"- {item}" for item in pairs_skipped]
    (qa_dir / "metrics.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
