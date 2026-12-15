#!/usr/bin/env python3
"""
Dilates UV island seams and applies smooth Gaussian feathering to the raw float32
FaceShadowMask + ForeheadBangShadow array baked by Blender `g4_upgrade_neeko_assets.py`.
Writes an 8-bit PNG suitable for Three.js `NoColorSpace`, `flipY=false`.
"""
import argparse
from pathlib import Path

import cv2
import numpy as np


def dilate_mask_seams(data: np.ndarray, cov: np.ndarray, pixels: int = 8) -> np.ndarray:
    """Propagate valid texels outward across UV seams by `pixels` steps."""
    out = data.copy()
    valid = cov > 0.5
    kernel = np.ones((3, 3), dtype=np.uint8)
    for _ in range(pixels):
        empty = ~valid
        if not np.any(empty):
            break
        dilated_mask = cv2.dilate(valid.astype(np.uint8), kernel, iterations=1) > 0
        ring = dilated_mask & empty
        if not np.any(ring):
            break
        # Average 3x3 valid neighbors per channel
        valid_f = valid.astype(np.float32)
        denom = np.maximum(cv2.boxFilter(valid_f, -1, (3, 3), normalize=False), 1e-6)
        for ch in range(out.shape[2]):
            num = cv2.boxFilter(out[..., ch] * valid_f, -1, (3, 3), normalize=False)
            out[ring, ch] = (num / denom)[ring]
        valid |= ring
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--input-npy', required=True)
    ap.add_argument('--output-png', required=True)
    ap.add_argument('--blur-sigma', type=float, default=6.0)
    args = ap.parse_args()

    raw = np.load(args.input_npy)  # [H, W, 3] floats in R, G, Coverage
    rg = np.clip(raw[..., :2], 0.0, 1.0)
    cov = raw[..., 2]

    dilated = dilate_mask_seams(rg, cov, pixels=10)
    r_smooth = cv2.GaussianBlur(dilated[..., 0], (0, 0), sigmaX=args.blur_sigma, sigmaY=args.blur_sigma)
    g_smooth = cv2.GaussianBlur(dilated[..., 1], (0, 0), sigmaX=args.blur_sigma, sigmaY=args.blur_sigma)

    h, w = r_smooth.shape
    # OpenCV writes BGR: B=0, G=BangShadow, R=ShadowProtection
    bgr = np.zeros((h, w, 3), dtype=np.uint8)
    bgr[..., 2] = np.clip(np.round(r_smooth * 255.0), 0, 255).astype(np.uint8)
    bgr[..., 1] = np.clip(np.round(g_smooth * 255.0), 0, 255).astype(np.uint8)
    bgr[..., 0] = 0

    out_path = Path(args.output_png)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(out_path), bgr):
        raise RuntimeError(f'Failed to write PNG: {out_path}')

    print(
        f'[g4_bake_mask_feather] wrote {w}x{h} PNG -> {out_path} '
        f'(R max={bgr[..., 2].max()}, G max={bgr[..., 1].max()})'
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
