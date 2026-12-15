#!/usr/bin/env python3
"""Generate sculpted anime dual-channel Face SDF (`neeko_face_sdf_g7.png`) from Neeko's 3D head mesh.

Produces a clean 512x512 RGBA PNG (R = right-lit SDF threshold, G = left-lit SDF threshold)
directly rasterized from `Neeko_Face_00_SKIN` 3D vertex coordinates & UVs:
- Classic anime nose-bridge triangle wedge shadow (crisp, never muddy)
- Graceful cheekbone S-curve & jaw taper (keeps upper cheek/eye clean until steep side-light)
- Exact left/right symmetry across `R` (light from +X) and `G` (light from -X)
- 14px UV seam dilation + mild Gaussian antialias
"""
from __future__ import annotations

import argparse
import json
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


def read_glb_chunks(vrm_path: Path) -> tuple[dict, bytes]:
    data = vrm_path.read_bytes()
    jlen, _ = struct.unpack_from("<II", data, 12)
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    blen, _ = struct.unpack_from("<II", data, 20 + jlen)
    bin_buf = data[28 + jlen : 28 + jlen + blen]
    return gltf, bin_buf


def get_accessor(gltf: dict, bin_buf: bytes, idx: int) -> np.ndarray:
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    comp = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    dt = np.dtype(comp)
    if stride == 0 or stride == ncomp * dt.itemsize:
        return np.frombuffer(bin_buf, dtype=dt, count=acc["count"] * ncomp, offset=off).reshape(acc["count"], ncomp)
    arr = np.zeros((acc["count"], ncomp), dtype=dt)
    for i in range(acc["count"]):
        arr[i] = np.frombuffer(bin_buf, dtype=dt, count=ncomp, offset=off + i * stride)
    return arr


def smoothstep(e0: np.ndarray | float, e1: np.ndarray | float, x: np.ndarray) -> np.ndarray:
    denom = e1 - e0
    if isinstance(denom, (int, float)):
        if denom < 0:
            t = np.clip((x - e1) / max(1e-6, -denom), 0.0, 1.0)
            return 1.0 - (t * t * (3.0 - 2.0 * t))
        t = np.clip((x - e0) / max(1e-6, denom), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)
    pos = denom >= 0
    lo = np.where(pos, e0, e1)
    hi = np.where(pos, e1, e0)
    t = np.clip((x - lo) / np.maximum(1e-6, hi - lo), 0.0, 1.0)
    s = t * t * (3.0 - 2.0 * t)
    return np.where(pos, s, 1.0 - s)


def compute_sculpted_sdf_value(x_norm: np.ndarray, y_norm: np.ndarray, z_norm: np.ndarray) -> np.ndarray:
    """Compute stylized anime Face SDF threshold in [0, 1] for light coming from +X (viewer's right).

    Higher value = stays lit longer as light moves away from straight front (azimuth 0 -> 180).
    x_norm: [-1 (shadow side), +1 (lit side)] across front face width
    y_norm: [-1 (chin), +1 (forehead)] with 0 ≈ eye/upper-nose level
    z_norm: [0 (side/back), 1 (front-most nose tip)]
    """
    # 1. Base smooth wrap across face width: lit side stays high (~0.92), shadow side drops toward ~0.08
    base = 0.50 + 0.44 * np.tanh(x_norm * 1.45)

    # 2. Cheekbone & temple sculpting: upper cheek & brow arch stay brighter; lower jaw curves gracefully inward
    cheek_lift = 0.08 * np.exp(-((y_norm - 0.12) ** 2) / 0.14) * smoothstep(-0.65, 0.25, x_norm)
    jaw_taper = -0.09 * smoothstep(-0.15, -0.85, y_norm) * smoothstep(0.35, -0.55, x_norm)

    # 3. Classic anime nose-bridge triangle shadow on the shadowed side (-x_norm near nose center)
    # Located between brow bridge (y≈0.18) and nose tip (y≈-0.24), peaking cleanly just to the shadow side of x=0
    nose_y = smoothstep(-0.34, -0.16, y_norm) * (1.0 - smoothstep(0.06, 0.26, y_norm))
    # Triangle widens slightly toward nose tip (-0.22) and narrows up to the bridge (+0.15)
    wedge_width = 0.14 + 0.14 * smoothstep(0.16, -0.22, y_norm)
    nose_side = smoothstep(0.05, -0.02, x_norm) * (1.0 - smoothstep(-wedge_width, -wedge_width - 0.12, x_norm))
    nose_shadow = -0.22 * nose_y * nose_side

    # 4. Forehead center openness + back-of-head falloff
    back_drop = -0.35 * smoothstep(0.28, -0.15, z_norm)

    val = base + cheek_lift + jaw_taper + nose_shadow + back_drop
    return np.clip(val, 0.02, 0.98)


def build_face_sdf(vrm_path: Path, out_path: Path, size: int = 512) -> None:
    gltf, bin_buf = read_glb_chunks(vrm_path)

    prim = None
    for m in gltf.get("meshes", []):
        for p in m.get("primitives", []):
            mi = p.get("material")
            if mi is not None and gltf["materials"][mi].get("name") == "Neeko_Face_00_SKIN":
                prim = p
                break
        if prim is not None:
            break
    if prim is None:
        raise RuntimeError("Neeko_Face_00_SKIN primitive not found")

    pos = get_accessor(gltf, bin_buf, prim["attributes"]["POSITION"]).astype(np.float32)
    uv = get_accessor(gltf, bin_buf, prim["attributes"]["TEXCOORD_0"]).astype(np.float32)
    idx = get_accessor(gltf, bin_buf, prim["indices"]).reshape(-1)

    # Front-face reference frame (glTF VRM: Y is up, +Z is forward or -Z is forward; detect front via max abs Z)
    # Find front-most nose vertices: highest |Z| near X=0
    center_band = np.abs(pos[:, 0]) < 0.025
    front_sign = 1.0 if float(pos[center_band, 2].mean()) >= 0.0 else -1.0
    z_fwd = pos[:, 2] * front_sign
    front_mask = z_fwd > np.percentile(z_fwd, 55)

    x_scale = max(0.05, float(np.percentile(np.abs(pos[front_mask, 0]), 94)))
    y_min = float(np.percentile(pos[front_mask, 1], 4))
    y_max = float(np.percentile(pos[front_mask, 1], 96))
    y_mid = 0.5 * (y_min + y_max)
    y_half = max(0.05, 0.5 * (y_max - y_min))
    z_min = float(np.percentile(z_fwd, 10))
    z_max = float(np.percentile(z_fwd, 99))

    x_norm = np.clip(pos[:, 0] / x_scale, -1.5, 1.5)
    y_norm = np.clip((pos[:, 1] - y_mid) / y_half, -1.5, 1.5)
    z_norm = np.clip((z_fwd - z_min) / max(1e-4, z_max - z_min), 0.0, 1.0)

    # Note: In three-vrm VRM 1.0 (right-handed, face facing +Z), head right (+X) is viewer-left (-X in screen);
    # keep sign consistent with Neeko's existing neeko_face_sdf.png: R for rightDot >= 0 (+X), G for rightDot < 0 (-X).
    sdf_r_v = compute_sculpted_sdf_value(x_norm, y_norm, z_norm)
    sdf_g_v = compute_sculpted_sdf_value(-x_norm, y_norm, z_norm)

    # Rasterize per-triangle barycentric interpolation onto 512x512 UV grid
    r_buf = np.zeros((size, size), dtype=np.float32)
    g_buf = np.zeros((size, size), dtype=np.float32)
    cov = np.zeros((size, size), dtype=np.uint8)

    u_px = (uv[:, 0] % 1.0) * (size - 1)
    v_px = (uv[:, 1] % 1.0) * (size - 1)

    for t in range(0, len(idx), 3):
        a, b, c = int(idx[t]), int(idx[t + 1]), int(idx[t + 2])
        x0, y0 = u_px[a], v_px[a]
        x1, y1 = u_px[b], v_px[b]
        x2, y2 = u_px[c], v_px[c]

        min_x = max(0, int(np.floor(min(x0, x1, x2))))
        max_x = min(size - 1, int(np.ceil(max(x0, x1, x2))))
        min_y = max(0, int(np.floor(min(y0, y1, y2))))
        max_y = min(size - 1, int(np.ceil(max(y0, y1, y2))))
        if min_x > max_x or min_y > max_y:
            continue

        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-6:
            continue

        gx, gy = np.meshgrid(
            np.arange(min_x, max_x + 1, dtype=np.float32),
            np.arange(min_y, max_y + 1, dtype=np.float32),
        )
        w0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / denom
        w1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / denom
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -0.01) & (w1 >= -0.01) & (w2 >= -0.01)
        if not inside.any():
            continue

        rv = w0 * sdf_r_v[a] + w1 * sdf_r_v[b] + w2 * sdf_r_v[c]
        gv = w0 * sdf_g_v[a] + w1 * sdf_g_v[b] + w2 * sdf_g_v[c]
        r_buf[min_y : max_y + 1, min_x : max_x + 1][inside] = rv[inside]
        g_buf[min_y : max_y + 1, min_x : max_x + 1][inside] = gv[inside]
        cov[min_y : max_y + 1, min_x : max_x + 1][inside] = 255

    # UV seam dilation (14 iterations) so linear filtering never bleeds black/zero from outside UV islands
    r_dil = r_buf.copy()
    g_dil = g_buf.copy()
    c_dil = cov.copy()
    k3 = np.ones((3, 3), np.uint8)
    for _ in range(14):
        need = (c_dil == 0) & (cv2.dilate(c_dil, k3) > 0)
        if not need.any():
            break
        r_sum = cv2.boxFilter(r_dil * (c_dil > 0), -1, (3, 3), normalize=False)
        g_sum = cv2.boxFilter(g_dil * (c_dil > 0), -1, (3, 3), normalize=False)
        cnt = cv2.boxFilter((c_dil > 0).astype(np.float32), -1, (3, 3), normalize=False)
        ok = need & (cnt > 0.5)
        r_dil[ok] = r_sum[ok] / cnt[ok]
        g_dil[ok] = g_sum[ok] / cnt[ok]
        c_dil[ok] = 255

    # Fill uncovered background with neutral 0.95 so non-face areas stay lit
    r_dil[c_dil == 0] = 0.95
    g_dil[c_dil == 0] = 0.95

    # Gentle 1.5px Gaussian smoothing for razor-clean SDF contours without stair-stepping
    r_out = cv2.GaussianBlur(r_dil, (0, 0), 1.5)
    g_out = cv2.GaussianBlur(g_dil, (0, 0), 1.5)

    rgba = np.stack(
        [
            (np.clip(r_out, 0.0, 1.0) * 255.0).round().astype(np.uint8),
            (np.clip(g_out, 0.0, 1.0) * 255.0).round().astype(np.uint8),
            np.full((size, size), 128, dtype=np.uint8),
            np.full((size, size), 255, dtype=np.uint8),
        ],
        axis=-1,
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(out_path, optimize=True)
    print(f"[g7_build_face_sdf] Sculpted Face SDF saved -> {out_path} (front_sign={front_sign:+.0f}, cov={int((cov>0).sum())} px)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    build_face_sdf(args.input.resolve(), args.output.resolve())


if __name__ == "__main__":
    main()
