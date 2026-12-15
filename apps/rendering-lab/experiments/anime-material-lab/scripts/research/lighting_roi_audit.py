#!/usr/bin/env python3
"""Read-only lighting/color ROI audit over existing G3 QA evidence.

Purpose
-------
Provides reproducible [实测] numbers for LIGHTING_RESEARCH_DRAFT.md without
starting a server or editing the Lab. It reads existing PNGs under
docs/rendering/evidence/ and existing textures under .cache/neeko_textures/
and assets/derived/.

Important scope limits
----------------------
- These are *proxy material ROIs*: fixed normalized boxes per camera preset
  combined with conservative color/brightness masks. They are NOT pixel-exact
  material mattes. Boxes around tiny accessories (metal / crystal / ribbon)
  intentionally include a minority of adjacent pixels; use them for relative
  A/B regression, not as absolute material coverage.
- Pixel-exact mattes should come from the Lab's flat unlit role-ID pass
  (`roles.ts`: hair/metal/crystal/ribbon/cloth/jacket/skin/face/other) once
  paired captures exist. The role colors and names below match that pass.
- Luma = Rec.709 on sRGB-encoded 8-bit PNG values in [0,1], matching
  scripts/rendering-lab/qa-analyze.py. Saturation = HSV S. Neutral-bright =
  luma > 0.42 and saturation < 0.38 (same convention as qa-analyze.py).
- Mask heuristics:
    hair  : non-background & B > R + 0.035 & B > G + 0.005 (deep blue hair)
    skin  : non-background & R > B + 0.025 & R > G + 0.012 & luma > 0.22
    cloth : non-background & luma > 0.20 & sat < 0.46 & B >= R * 0.95
            (light lavender jacket; not dark cloth)
    all   : non-background only
  Background = median of top-left 1/40 x 1/40 patch; non-background =
  max-channel abs diff > 14/255 (same threshold as qa-analyze.py).

Usage (from repo root):
    python apps/rendering-lab/experiments/anime-material-lab/scripts/research/lighting_roi_audit.py
    python .../lighting_roi_audit.py --json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

SCRIPT = Path(__file__).resolve()
ROOT = SCRIPT.parents[6]
EVIDENCE = ROOT / "docs" / "rendering" / "evidence"
CACHE = ROOT / "apps" / "rendering-lab" / "experiments" / "anime-material-lab" / ".cache" / "neeko_textures"

ROI_SPECS: dict[str, list[tuple[str, tuple[float, float, float, float], str]]] = {
    "qa_g3/face_closeup.png": [
        ("hair_bangs", (0.32, 0.18, 0.68, 0.38), "hair"),
        ("face_center", (0.42, 0.52, 0.58, 0.64), "skin"),
        ("face_image_left", (0.42, 0.53, 0.50, 0.63), "skin"),
        ("face_image_right", (0.50, 0.53, 0.58, 0.63), "skin"),
        ("forehead_visible", (0.43, 0.43, 0.57, 0.50), "skin"),
        ("crystal_proxy", (0.24, 0.28, 0.37, 0.50), "all"),
    ],
    "qa_g3/g3_face_closeup_hair_spec0.png": [
        ("hair_bangs", (0.32, 0.18, 0.68, 0.38), "hair"),
        ("face_center", (0.42, 0.52, 0.58, 0.64), "skin"),
    ],
    "qa_g3/hair_closeup.png": [
        ("hair_crown", (0.24, 0.28, 0.68, 0.62), "hair"),
        ("hair_top", (0.28, 0.32, 0.60, 0.48), "hair"),
    ],
    "qa_g3/g3_hair_closeup_hair_spec0.png": [
        ("hair_crown", (0.24, 0.28, 0.68, 0.62), "hair"),
        ("hair_top", (0.28, 0.32, 0.60, 0.48), "hair"),
    ],
    "qa_g3/front_full.png": [
        ("hair_head", (0.42, 0.09, 0.58, 0.26), "hair"),
        ("jacket_cloth", (0.15, 0.22, 0.85, 0.60), "cloth"),
        ("skin_legs", (0.42, 0.66, 0.58, 0.85), "skin"),
        ("crystal_proxy", (0.445, 0.125, 0.485, 0.19), "all"),
        ("metal_buckle", (0.50, 0.412, 0.537, 0.453), "all"),
        ("metal_arm_proxy", (0.33, 0.23, 0.405, 0.56), "all"),
        ("ribbon_left", (0.38, 0.60, 0.43, 0.75), "all"),
    ],
    "qa_g3/left_45.png": [
        ("jacket_cloth", (0.20, 0.25, 0.80, 0.62), "cloth"),
        ("hair_head", (0.36, 0.05, 0.65, 0.28), "hair"),
    ],
    "qa_g3/right_45.png": [
        ("jacket_cloth", (0.20, 0.25, 0.80, 0.62), "cloth"),
        ("hair_head", (0.35, 0.05, 0.64, 0.28), "hair"),
    ],
    "qa_g3/back.png": [
        ("jacket_cloth", (0.20, 0.25, 0.80, 0.62), "cloth"),
        ("hair_head", (0.40, 0.07, 0.58, 0.28), "hair"),
    ],
    "qa_g3/night_lamp_rim.png": [
        ("jacket_cloth", (0.20, 0.25, 0.80, 0.62), "cloth"),
        ("hair_head", (0.36, 0.05, 0.65, 0.28), "hair"),
    ],
}


def load_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB")).astype(np.float32) / 255.0


def luma(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def background_of(img: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    return np.median(img[: max(4, h // 40), : max(4, w // 40)].reshape(-1, 3), axis=0)


def crop(arr: np.ndarray, box: tuple[float, float, float, float]) -> np.ndarray:
    h, w = arr.shape[:2]
    x0, y0, x1, y1 = box
    return arr[int(round(y0 * h)) : int(round(y1 * h)), int(round(x0 * w)) : int(round(x1 * w))]


def mask_for(rgb: np.ndarray, bg: np.ndarray, kind: str) -> np.ndarray:
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = luma(rgb)
    mx, mn = rgb.max(-1), rgb.min(-1)
    sat = np.where(mx > 1e-5, (mx - mn) / np.maximum(mx, 1e-5), 0.0)
    nonbg = np.abs(rgb - bg).max(-1) > 14.0 / 255.0
    if kind == "hair":
        return nonbg & (b > r + 0.035) & (b > g + 0.005)
    if kind == "skin":
        return nonbg & (r > b + 0.025) & (r > g + 0.012) & (lum > 0.22)
    if kind == "cloth":
        return nonbg & (lum > 0.20) & (sat < 0.46) & (b >= r * 0.95)
    if kind == "all":
        return nonbg
    if kind == "box":
        return np.ones(lum.shape, dtype=bool)
    raise ValueError(f"unknown mask kind: {kind}")


def pct(vals: np.ndarray, q: float) -> float:
    return round(float(np.percentile(vals, q)), 3)


def region_stats(img: np.ndarray, box: tuple[float, float, float, float], kind: str) -> dict:
    bg = background_of(img)
    rgb = crop(img, box)
    m = mask_for(rgb, bg, kind)
    n = int(m.sum())
    if n == 0:
        return {"pixels": 0}
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = luma(rgb)
    mx, mn = rgb.max(-1), rgb.min(-1)
    sat = np.where(mx > 1e-5, (mx - mn) / np.maximum(mx, 1e-5), 0.0)
    ll = lum[m]
    ss = sat[m]
    hue = np.degrees(
        np.arctan2(np.sqrt(3.0) * (g[m] - b[m]), 2.0 * r[m] - g[m] - b[m])
    )
    return {
        "pixels": n,
        "maskCoveragePct": round(float(m.mean() * 100.0), 1),
        "meanLuma": round(float(ll.mean()), 3),
        "lumaStd": round(float(ll.std()), 3),
        "p5Luma": pct(ll, 5),
        "p10Luma": pct(ll, 10),
        "p50Luma": pct(ll, 50),
        "p90Luma": pct(ll, 90),
        "p95Luma": pct(ll, 95),
        "p95MinusP5": round(float(np.percentile(ll, 95) - np.percentile(ll, 5)), 3),
        "meanSat": round(float(ss.mean()), 3),
        "neutralBrightPct": round(float(((ll > 0.42) & (ss < 0.38)).mean() * 100.0), 1),
        "clippedPct": round(float((rgb[m].max(-1) >= 250.0 / 255.0).mean() * 100.0), 3),
        "darkPct": round(float((ll < 0.25).mean() * 100.0), 1),
        "meanRGB": [round(float(x) * 255.0, 1) for x in rgb[m].mean(axis=0)],
        "meanHueDeg": round(float(hue.mean()), 1),
    }


def roi_suite() -> dict:
    out: dict[str, dict] = {}
    for rel, specs in ROI_SPECS.items():
        img = load_rgb(EVIDENCE / rel)
        out[rel] = {name: region_stats(img, box, kind) for name, box, kind in specs}
    return out


def fixed_box_pair(rel_a: str, rel_b: str, box: tuple[float, float, float, float]) -> dict:
    """Fixed-box pair stats matching the G3 hair A/B convention (all pixels in box)."""
    a = crop(load_rgb(EVIDENCE / rel_a), box)
    b = crop(load_rgb(EVIDENCE / rel_b), box)
    la, lb = luma(a), luma(b)
    d = np.abs(a - b).max(-1)
    return {
        "box": list(box),
        "aMeanRGB": [round(float(x) * 255.0, 2) for x in a.reshape(-1, 3).mean(axis=0)],
        "bMeanRGB": [round(float(x) * 255.0, 2) for x in b.reshape(-1, 3).mean(axis=0)],
        "aMeanLuma": round(float(la.mean()), 4),
        "bMeanLuma": round(float(lb.mean()), 4),
        "deltaMeanLuma": round(float(lb.mean() - la.mean()), 4),
        "meanAbsDiff8bit": round(float(np.abs(a - b).mean() * 255.0), 3),
        "changedPixelsPct": round(float((d > 2.0 / 255.0).mean() * 100.0), 2),
        "clippedPctA": round(float((a.max(-1) >= 250.0 / 255.0).mean() * 100.0), 3),
        "clippedPctB": round(float((b.max(-1) >= 250.0 / 255.0).mean() * 100.0), 3),
    }


def hair_spec_pairs() -> dict:
    return {
        "face_closeup_hair_region_fixed_box": fixed_box_pair(
            "qa_g3/face_closeup.png",
            "qa_g3/g3_face_closeup_hair_spec0.png",
            (0.30, 0.12, 0.70, 0.38),
        ),
        "hair_closeup_fixed_box": fixed_box_pair(
            "qa_g3/hair_closeup.png",
            "qa_g3/g3_hair_closeup_hair_spec0.png",
            (0.20, 0.25, 0.80, 0.68),
        ),
    }


def texture_midfreq_stats(path: Path) -> dict:
    """7x7 Sobel energy on a 512px downsample: facet-scale (mid-frequency) gradient."""
    rgb = load_rgb(path)
    l = luma(rgb)
    ls = cv2.resize(l, (512, 512), interpolation=cv2.INTER_AREA)
    gx = cv2.Sobel(ls, cv2.CV_32F, 1, 0, ksize=7)
    gy = cv2.Sobel(ls, cv2.CV_32F, 0, 1, ksize=7)
    mid = np.sqrt(gx * gx + gy * gy)
    return {
        "meanLuma": round(float(l.mean()), 3),
        "stdLuma": round(float(l.std()), 3),
        "midGradMean": round(float(mid.mean()), 2),
    }


def defacet_pair() -> dict:
    out: dict[str, dict] = {}
    tex_pairs = {
        "upper_desktop_midfreq": (CACHE / "00_Neeko_Upper_Desktop_2K.png", ROOT / "assets/derived/neeko_g3_defacet_v1/textures/upper_desktop_2048.png"),
        "lower_desktop_midfreq": (CACHE / "03_Neeko_Lower_Desktop_2K.png", ROOT / "assets/derived/neeko_g3_defacet_v1/textures/lower_desktop_2048.png"),
    }
    for key, (pa, pb) in tex_pairs.items():
        if pa.exists() and pb.exists():
            sa, sb = texture_midfreq_stats(pa), texture_midfreq_stats(pb)
            out[key] = {
                "before": sa,
                "after": sb,
                "midGradReducedPct": round((1.0 - sb["midGradMean"] / sa["midGradMean"]) * 100.0, 1),
            }
    boxes = {
        "front_full": (0.15, 0.22, 0.85, 0.60),
        "left_45": (0.20, 0.25, 0.80, 0.62),
        "back": (0.20, 0.25, 0.80, 0.62),
    }
    for case, box in boxes.items():
        pa = EVIDENCE / f"qa_g3/{case}.png"
        pb = EVIDENCE / f"qa_g3_defacet/{case}.png"
        if not (pa.exists() and pb.exists()):
            continue
        a, b = load_rgb(pa), load_rgb(pb)
        bg = background_of(a)
        ra, rb = crop(a, box), crop(b, box)
        m = mask_for(ra, bg, "cloth")
        d = np.abs(ra - rb)
        if int(m.sum()) == 0:
            continue
        out[f"{case}_cloth_mask"] = {
            "pixels": int(m.sum()),
            "meanAbsDiff8bit": round(float(d[m].mean() * 255.0), 2),
            "changedPixelsGt2Pct": round(float((d[m].max(-1) > 2.0 / 255.0).mean() * 100.0), 1),
        }
    return out


def erode(mask: np.ndarray, k: int) -> np.ndarray:
    return cv2.erode(
        mask.astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)),
    ).astype(bool)


def dilate(mask: np.ndarray, k: int) -> np.ndarray:
    return cv2.dilate(
        mask.astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)),
    ).astype(bool)


def coarse_silhouette(rel: str, box: tuple[float, float, float, float]) -> dict:
    """Coarse subject-mask edge bands; NOT a semantic rim-light measurement."""
    img = load_rgb(EVIDENCE / rel)
    bg = background_of(img)
    lum = luma(img)
    r = crop(img, box)
    ll = crop(lum, box)
    mask = np.abs(r - bg).max(-1) > 14.0 / 255.0
    mask = cv2.morphologyEx(
        mask.astype(np.uint8), cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)),
    ).astype(bool)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    if n > 1:
        mask = labels == (1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])))
    inv = (~mask).astype(np.uint8)
    ff = inv.copy()
    cv2.floodFill(ff, np.zeros((ff.shape[0] + 2, ff.shape[1] + 2), np.uint8), (0, 0), 2)
    mask = mask | (ff != 2)
    ring = mask & ~erode(mask, 4)
    inner = erode(mask, 4) & ~erode(mask, 14)
    outer = dilate(mask, 5) & ~mask
    ring_l = float(np.median(ll[ring])) if ring.any() else 0.0
    inner_l = float(np.median(ll[inner])) if inner.any() else 0.0
    outer_l = float(np.median(ll[outer])) if outer.any() else 0.0
    return {
        "scope": "coarse subject edge band (4px) vs 4-14px inner band vs 5px outer band; includes outlines/cloth",
        "maskCoveragePct": round(float(mask.mean() * 100.0), 1),
        "ringMedianLuma": round(ring_l, 3),
        "innerMedianLuma": round(inner_l, 3),
        "outerMedianLuma": round(outer_l, 3),
        "ringMinusInnerLuma": round(ring_l - inner_l, 3),
        "ringMinusOuterLuma": round(abs(ring_l - outer_l), 3),
    }


def silhouette_suite() -> dict:
    specs = {
        "qa_g3/face_closeup.png": (0.14, 0.07, 0.84, 0.72),
        "qa_g3/hair_closeup.png": (0.12, 0.18, 0.82, 0.72),
        "qa_g3/left_45.png": (0.10, 0.08, 0.82, 0.40),
        "qa_g3/back.png": (0.18, 0.08, 0.82, 0.44),
        "qa_g3/night_lamp_rim.png": (0.10, 0.08, 0.82, 0.40),
    }
    return {rel: coarse_silhouette(rel, box) for rel, box in specs.items()}


def face_sweep_suite() -> dict:
    """Face skin ROI response to key-light azimuth -60 / 0 / +60 (baseline QAg3)."""
    out: dict[str, dict] = {}
    for case in ("face_closeup", "face_light_sweep_neg60", "face_light_sweep_pos60"):
        img = load_rgb(EVIDENCE / f"qa_g3/{case}.png")
        out[case] = region_stats(img, (0.42, 0.52, 0.58, 0.64), "skin")
    return out


def main() -> int:
    data = {
        "notes": __doc__,
        "roi_suite": roi_suite(),
        "hair_spec_pairs": hair_spec_pairs(),
        "defacet_pair": defacet_pair(),
        "silhouette_suite": silhouette_suite(),
        "face_sweep_suite": face_sweep_suite(),
    }
    if "--json" in sys.argv:
        print(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    print("== Proxy material ROIs (QA G3 baseline; QA pose = T-Pose) ==")
    for rel, rows in data["roi_suite"].items():
        print(f"\n[{rel}]")
        for name, s in rows.items():
            if not s.get("pixels"):
                print(f"  {name}: <empty>")
                continue
            print(
                f"  {name:17s} n={s['pixels']:5d} cov={s['maskCoveragePct']:5.1f}% "
                f"L={s['meanLuma']:.3f} sd={s['lumaStd']:.3f} p5={s['p5Luma']:.3f} "
                f"p10={s['p10Luma']:.3f} p95={s['p95Luma']:.3f} span={s['p95MinusP5']:.3f} "
                f"sat={s['meanSat']:.3f} nb={s['neutralBrightPct']:5.1f}% "
                f"rgb={s['meanRGB']} hue={s['meanHueDeg']:.0f}"
            )
    print("\n== Fixed-box hair spec pairs (spec=1.00 vs spec=0.00) ==")
    print(json.dumps(data["hair_spec_pairs"], ensure_ascii=False, indent=2))
    print("\n== Defacet texture mid-frequency + screenshot cloth mask diff ==")
    print(json.dumps(data["defacet_pair"], ensure_ascii=False, indent=2))
    print("\n== Coarse silhouette band metrics (interpret with scope caveat) ==")
    print(json.dumps(data["silhouette_suite"], ensure_ascii=False, indent=2))
    print("\n== Face skin ROI under key azimuth sweep (-60 / 0 / +60) ==")
    for case, s in data["face_sweep_suite"].items():
        print(
            f"  {case:26s} L={s['meanLuma']:.3f} sd={s['lumaStd']:.3f} "
            f"p5={s['p5Luma']:.3f} p95={s['p95Luma']:.3f} "
            f"nb={s['neutralBrightPct']:.1f}% clipped={s['clippedPct']:.3f}%"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
