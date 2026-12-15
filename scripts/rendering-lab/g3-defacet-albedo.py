#!/usr/bin/env python3
"""G3 albedo de-facet experiment: bilateral smoothing of CIELAB luminance.

Removes mid-frequency triangulated "facet" shading baked into Tripo/desktop
base-color textures while keeping chroma, silhouettes and a little fine detail.
Optional `--mask cool-light` restricts the edit to cool/light fabric pixels
(jacket, ruffles, lavender cloth) derived from a base-color texture so skin,
leather, metal and gold trims stay sharp; shade maps can reuse the base-color
mask via `--mask-from <desktop.png>`.
Optional `--mask matid` with `--matid <matid.png>` restricts the edit strictly
to the green jacket channel `(g > 160) & (r < 96) & (b < 96)` in a 2K MatID PNG
so skin, dark cloth and metal stay completely untouched.

This is an EXPERIMENT prototype (not a final art asset); the source file is
read-only and output goes to a separate derived path.

Usage:
  python scripts/rendering-lab/g3-defacet-albedo.py <in.png> <out.png>
         [--sigma-space 36] [--sigma-color 22] [--detail 0.45] [--passes 2]
         [--mask none|cool-light|matid] [--mask-from <basecolor.png>]
         [--matid <matid.png>] [--mask-out <mask.png>] [--feather 8|10]
"""
from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np


def defacet(
    bgr: np.ndarray,
    sigma_space: int = 36,
    sigma_color: int = 22,
    detail: float = 0.45,
    passes: int = 2,
) -> np.ndarray:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    lum = lab[..., 0].astype(np.float32)
    chroma = lab[..., 1:].astype(np.float32)
    smoothed = np.clip(lum, 0, 255).astype(np.uint8)
    for _ in range(passes):
        smoothed = cv2.bilateralFilter(smoothed, d=0, sigmaColor=sigma_color, sigmaSpace=sigma_space)
    fine = lum - cv2.GaussianBlur(lum, (0, 0), 2.0)
    out_lum = np.clip(smoothed.astype(np.float32) + detail * fine, 0, 255)
    out = np.empty_like(lab)
    out[..., 0] = out_lum.astype(np.uint8)
    out[..., 1:] = np.clip(chroma, 0, 255).astype(np.uint8)
    return cv2.cvtColor(out, cv2.COLOR_LAB2BGR)


def cool_light_mask(bgr: np.ndarray) -> np.ndarray:
    """Float mask [0,1] for cool/light fabric pixels (lavender jacket / white ruffles)."""
    rgb = bgr.astype(np.float32) / 255.0
    blue = rgb[..., 0]
    red = rgb[..., 2]
    green = rgb[..., 1]
    lum = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    mask = (lum > 0.28) & (blue >= red * 0.85) & ((red - blue) < 0.12)
    return mask.astype(np.float32)


def matid_jacket_mask(matid_bgr: np.ndarray) -> np.ndarray:
    """Float mask [0,1] for green jacket channel in MatID PNG: (g > 160) & (r < 96) & (b < 96)."""
    b = matid_bgr[..., 0]
    g = matid_bgr[..., 1]
    r = matid_bgr[..., 2]
    mask = (g > 160) & (r < 96) & (b < 96)
    return mask.astype(np.float32)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--sigma-space", type=int, default=36)
    ap.add_argument("--sigma-color", type=int, default=22)
    ap.add_argument("--detail", type=float, default=0.45)
    ap.add_argument("--passes", type=int, default=2)
    ap.add_argument("--mask", choices=["none", "cool-light", "matid"], default="cool-light")
    ap.add_argument("--mask-from", default=None, help="Optional base-color image to derive the cool-light mask from")
    ap.add_argument("--matid", default=None, help="2K MatID PNG path required when --mask matid")
    ap.add_argument("--mask-out", default=None, help="Optional path to save the feathered mask preview")
    ap.add_argument(
        "--feather",
        type=int,
        default=None,
        help="Gaussian feather radius (px) for the mask edge (default: 8 for matid, 10 for cool-light)",
    )
    args = ap.parse_args()

    src = Path(args.input)
    bgr = cv2.imread(str(src), cv2.IMREAD_COLOR)
    if bgr is None:
        raise SystemExit(f"Cannot read image: {src}")

    faceted = defacet(bgr, args.sigma_space, args.sigma_color, args.detail, args.passes)
    if args.mask in ("cool-light", "matid"):
        if args.mask == "matid":
            if not args.matid:
                raise SystemExit("--matid <path> is required when --mask matid")
            matid_bgr = cv2.imread(args.matid, cv2.IMREAD_COLOR)
            if matid_bgr is None:
                raise SystemExit(f"Cannot read MatID image: {args.matid}")
            if matid_bgr.shape[:2] != bgr.shape[:2]:
                matid_bgr = cv2.resize(matid_bgr, (bgr.shape[1], bgr.shape[0]), interpolation=cv2.INTER_NEAREST)
            mask = matid_jacket_mask(matid_bgr)
            feather = 8 if args.feather is None else args.feather
        else:
            mask_src = bgr
            if args.mask_from:
                mask_src = cv2.imread(args.mask_from, cv2.IMREAD_COLOR)
                if mask_src is None:
                    raise SystemExit(f"Cannot read mask source: {args.mask_from}")
                if mask_src.shape[:2] != bgr.shape[:2]:
                    mask_src = cv2.resize(mask_src, (bgr.shape[1], bgr.shape[0]), interpolation=cv2.INTER_AREA)
            mask = cool_light_mask(mask_src)
            feather = 10 if args.feather is None else args.feather

        if feather > 0:
            mask = cv2.GaussianBlur(mask, (0, 0), feather)
        mask3 = np.repeat(mask[..., None], 3, axis=2)
        result = np.clip(bgr.astype(np.float32) * (1.0 - mask3) + faceted.astype(np.float32) * mask3, 0, 255).astype(np.uint8)
        coverage = float(100.0 * (mask > 0.5).mean())
        if args.mask_out:
            Path(args.mask_out).parent.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(args.mask_out, np.clip(mask * 255.0, 0, 255).astype(np.uint8))
    else:
        result = faceted
        coverage = 100.0

    dst = Path(args.output)
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(dst), result):
        raise SystemExit(f"Cannot write image: {dst}")
    print(f"defacet {src.name} {bgr.shape[1]}x{bgr.shape[0]} mask={args.mask} coverage={coverage:.1f}% -> {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
