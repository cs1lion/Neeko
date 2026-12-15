#!/usr/bin/env python3
"""
Build deterministic hair sidecar maps for the Neeko anime material lab.

Outputs (never overwrites the VRM or any original texture):
  assets/hair_flow_map.png              1024x1024 RGB
      R = du * 0.5 + 0.5   (UV-u flow, glTF TEXCOORD_0 orientation)
      G = dv * 0.5 + 0.5   (UV-v flow, glTF TEXCOORD_0 orientation: v increases down the PNG)
      B = coherence         (0..1 confidence; 0 outside hair UV islands)
      Decode direction with normalize(vec2(R, G) * 2.0 - 1.0); B is confidence/coherence.
      Sign is canonical (du >= 0); the strand axis itself is undirected for anisotropic shading.
  assets/hair_strand_mask.png           1024x1024 8-bit grayscale
      Soft ridge / strand highlight mask (0..1), 0 outside hair UV islands.
  assets/hair_flow_preview.png          1536x1536 RGB contact sheet
  docs/rendering/evidence/anime_material_lab/diagnostics/hair_flow_preview.png (same contact sheet)
  .cache/asset-audit/hair_maps_stats.json   statistics merged by asset-audit.mjs

Inputs:
  .cache/neeko_textures/06_Neeko_Hair_Desktop_2K.png  (hair base/albedo)
  .cache/neeko_textures/07_Neeko_Hair_Shade_2K.png    (hair shade multiply)
  apps/client/public/models/neeko_hair_spec_mask.png   (existing spec mask, for comparison only)
  .cache/asset-audit/hair_uv_occupancy_1024.png        (written by asset-audit.mjs;
                                                         auto-runs asset-audit.mjs if missing)

Reproducible pipeline (fixed constants, no randomness, no time-dependent state):
  node apps/rendering-lab/experiments/anime-material-lab/scripts/asset-audit.mjs
  python apps/rendering-lab/experiments/anime-material-lab/scripts/build-hair-maps.py
  node apps/rendering-lab/experiments/anime-material-lab/scripts/asset-audit.mjs   # merges map stats

Algorithm summary
  * Hair UV domain: 1024x1024 center-sampled occupancy from asset-audit
    (hair_main + hair_spring only; crystal-clip UV islands are excluded).
  * Flow: multi-scale structure tensor on a normalized mix of hair base luma (0.55)
    and hair shade luma (0.45). Gaussian feature smoothing sigma=3.5 px, tensor
    integration sigma=56 px (both in 1024 px atlas pixels), plus a mild horizontal
    axis prior: Jyy += 0.30 * median(trace). Tangent = perpendicular to the dominant
    gradient eigenvector; canonical sign du >= 0. Coherence = (l1 - l2)/(l1 + l2).
    Result: smooth, mostly-horizontal strand flow with vertical/curved UV islands
    in the left/bottom atlas regions retained where the evidence is strong.
  * Strand mask: domain-normalized base luma (0.42) + positive local band contrast
    DoG(L, 3px) - DoG(L, 18px) normalized at the 95th percentile (0.48) +
    smoothed coherence (0.10); smoothstep(0.05, 0.80), Gaussian soften sigma=4 px,
    edge feather sigma=1.2 px, masked to hair UV islands.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
LAB_DIR = SCRIPT_DIR.parent
REPO_ROOT = LAB_DIR.parents[3]

SIZE = 1024
BASE_NAME = "06_Neeko_Hair_Desktop_2K.png"
SHADE_NAME = "07_Neeko_Hair_Shade_2K.png"
SPEC_MASK_REL = Path("apps/client/public/models/neeko_hair_spec_mask.png")

# Fixed algorithm parameters (all sigmas in 1024-px atlas pixels).
BASE_SHADE_WEIGHTS = (0.55, 0.45)
LUMA_WEIGHTS = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
FEATURE_GAUSS_SIGMA = 3.5
TENSOR_GAUSS_SIGMA = 56.0
HORIZONTAL_PRIOR = 0.30  # Jyy += prior * median(trace before prior)

MASK_W_GLOBAL = 0.42
MASK_W_LOCAL = 0.48
MASK_W_COHERENCE = 0.10
MASK_DOG_FINE_SIGMA = 3.0
MASK_DOG_MID_SIGMA = 18.0
MASK_COHERENCE_SIGMA = 8.0
MASK_SMOOTHSTEP = (0.05, 0.80)
MASK_SOFTEN_SIGMA = 4.0
MASK_EDGE_FEATHER_SIGMA = 1.2

PREVIEW_TILE = 768


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def gblur(a: np.ndarray, sigma: float) -> np.ndarray:
    return cv2.GaussianBlur(a, (0, 0), float(sigma), borderType=cv2.BORDER_REFLECT)


def percentile_norm(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    a, b = np.percentile(x, lo), np.percentile(x, hi)
    return np.clip((x - a) / (b - a + 1e-8), 0.0, 1.0).astype(np.float32)


def smoothstep(x: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return (t * t * (3.0 - 2.0 * t)).astype(np.float32)


def read_rgb(path: Path) -> np.ndarray:
    bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bgr is None:
        raise FileNotFoundError(f"Could not read image: {path}")
    return bgr[:, :, ::-1].copy()


def read_rgba(path: Path) -> np.ndarray:
    bgr = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    if bgr is None:
        raise FileNotFoundError(f"Could not read image: {path}")
    if bgr.ndim == 2:
        bgr = cv2.cvtColor(bgr, cv2.COLOR_GRAY2BGR)
    if bgr.shape[2] == 4:
        bgr = cv2.cvtColor(bgr, cv2.COLOR_BGRA2BGR)
    return bgr[:, :, ::-1].copy()


def resize_rgb(img: np.ndarray, size: int) -> np.ndarray:
    """Resize an 8-bit RGB image and convert to float32 0..1."""
    interp = cv2.INTER_AREA if img.shape[0] > size else cv2.INTER_LINEAR
    resized = cv2.resize(img, (size, size), interpolation=interp).astype(np.float32)
    if resized.max() > 1.5:
        resized /= 255.0
    return resized


def quantile_stats(values: np.ndarray, ps=(0, 1, 10, 25, 50, 75, 90, 95, 99, 100)) -> dict:
    q = np.percentile(values, ps)
    keys = {0: "min", 1: "p01", 10: "p10", 25: "p25", 50: "p50", 75: "p75", 90: "p90", 95: "p95", 99: "p99", 100: "max"}
    return {keys[int(p)]: round(float(v), 5) for p, v in zip(ps, q)}


def float_stats(values: np.ndarray) -> dict:
    return {
        "mean": round(float(values.mean()), 5),
        "std": round(float(values.std()), 5),
        **quantile_stats(values),
    }


def corr(a: np.ndarray, b: np.ndarray) -> float:
    a = a.astype(np.float64).ravel()
    b = b.astype(np.float64).ravel()
    if a.size < 2 or a.std() < 1e-12 or b.std() < 1e-12:
        return 0.0
    return round(float(np.corrcoef(a, b)[0, 1]), 4)


def ensure_occupancy(cache_dir: Path, textures_dir: Path, spec_mask: Path, audit_out: Path) -> Path:
    occ_path = cache_dir / "hair_uv_occupancy_1024.png"
    if occ_path.exists():
        return occ_path
    audit_script = LAB_DIR / "scripts" / "asset-audit.mjs"
    print(f"[build-hair-maps] missing {occ_path}; running asset-audit.mjs to generate UV occupancy...")
    cmd = [
        "node", str(audit_script),
        "--textures-dir", str(textures_dir),
        "--cache-dir", str(cache_dir),
        "--spec-mask", str(spec_mask),
        "--out", str(audit_out),
    ]
    try:
        subprocess.run(cmd, cwd=str(REPO_ROOT), check=True)
    except FileNotFoundError as exc:
        raise RuntimeError("hair_uv_occupancy_1024.png missing and `node` was not found; run asset-audit.mjs first") from exc
    if not occ_path.exists():
        raise RuntimeError(f"asset-audit.mjs did not create {occ_path}")
    return occ_path


def build_domain(occ_path: Path) -> tuple[np.ndarray, np.ndarray, float]:
    """Return (hair_domain_bool, clip_domain_bool, coverage_pct) from the audit debug image.
    Debug encoding: R=clip present, G=hair present, B=hair present.
    Hair-only texels exclude crystal-clip islands: G>128 and R<128.
    """
    occ = read_rgb(occ_path)
    r, g, b = occ[:, :, 0], occ[:, :, 1], occ[:, :, 2]
    hair_any = g > 128
    clip_any = r > 128
    hair_only = hair_any & (~clip_any)
    return hair_only, clip_any, float(hair_only.mean() * 100.0)


def compute_flow(base_l: np.ndarray, shade_l: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict]:
    b_n = percentile_norm(base_l, 2, 95)
    s_n = percentile_norm(shade_l, 2, 96)
    mix = BASE_SHADE_WEIGHTS[0] * b_n + BASE_SHADE_WEIGHTS[1] * s_n
    feature = percentile_norm(mix, 1, 99)

    smoothed = gblur(feature, FEATURE_GAUSS_SIGMA)
    gx = cv2.Sobel(smoothed, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(smoothed, cv2.CV_32F, 0, 1, ksize=3)
    jxx = gblur(gx * gx, TENSOR_GAUSS_SIGMA)
    jxy = gblur(gx * gy, TENSOR_GAUSS_SIGMA)
    jyy_raw = gblur(gy * gy, TENSOR_GAUSS_SIGMA)
    trace_raw = jxx + jyy_raw
    prior_strength = HORIZONTAL_PRIOR * float(np.median(trace_raw))
    jyy = jyy_raw + prior_strength
    trace = jxx + jyy
    diff = np.sqrt((jxx - jyy) ** 2 + 4.0 * jxy * jxy + 1e-12)
    coherence = (diff / (trace + 1e-12)).astype(np.float32)

    # Dominant gradient angle a; tangent is perpendicular: (-sin a, cos a).
    a = 0.5 * np.arctan2(2.0 * jxy, jxx - jyy)
    tx = -np.sin(a)
    ty = np.cos(a)
    norm = np.sqrt(tx * tx + ty * ty) + 1e-8
    tx /= norm
    ty /= norm
    # Canonical sign: du > 0; exact vertical tie -> dv > 0.
    flip = (tx < 0) | ((np.abs(tx) < 1e-7) & (ty < 0))
    tx = np.where(flip, -tx, tx).astype(np.float32)
    ty = np.where(flip, -ty, ty).astype(np.float32)
    # Re-normalize after float32 cast.
    nn = np.sqrt(tx * tx + ty * ty) + 1e-8
    tx /= nn
    ty /= nn

    meta = {
        "feature": {
            "baseLumaWeight": BASE_SHADE_WEIGHTS[0],
            "shadeLumaWeight": BASE_SHADE_WEIGHTS[1],
            "baseNormPercentiles": [2, 95],
            "shadeNormPercentiles": [2, 96],
            "mixNormPercentiles": [1, 99],
            "luma": "sRGB-encoded Rec.709 luma 0.2126R+0.7152G+0.0722B",
        },
        "gaussianFeatureSigmaPx": FEATURE_GAUSS_SIGMA,
        "gaussianTensorSigmaPx": TENSOR_GAUSS_SIGMA,
        "horizontalPriorWeight": HORIZONTAL_PRIOR,
        "horizontalPriorTraceMedian": round(prior_strength, 6),
        "coherence": "structure-tensor (l1-l2)/(l1+l2) after horizontal prior",
    }
    return tx, ty, coherence, meta


def compute_strand_mask(base_l: np.ndarray, coherence: np.ndarray, domain: np.ndarray) -> tuple[np.ndarray, dict]:
    d = domain.astype(bool)
    # Domain-calibrated normalization (fixed percentiles over hair islands only).
    lo, hi = np.percentile(base_l[d], 3), np.percentile(base_l[d], 97)
    global_dom = np.clip((base_l - lo) / (hi - lo + 1e-8), 0.0, 1.0).astype(np.float32)

    fine = gblur(base_l, MASK_DOG_FINE_SIGMA)
    mid = gblur(base_l, MASK_DOG_MID_SIGMA)
    local = fine - mid
    local_pos = np.clip(local, 0.0, None)
    local_scale = float(np.percentile(local_pos[d], 95)) + 1e-8
    local_norm = np.clip(local_pos / local_scale, 0.0, 1.0).astype(np.float32)

    coh_smooth = gblur(coherence, MASK_COHERENCE_SIGMA)
    raw = MASK_W_GLOBAL * global_dom + MASK_W_LOCAL * local_norm + MASK_W_COHERENCE * coh_smooth
    ridge = smoothstep(raw, MASK_SMOOTHSTEP[0], MASK_SMOOTHSTEP[1])
    ridge = gblur(ridge, MASK_SOFTEN_SIGMA)
    edge_soft = gblur(d.astype(np.float32), MASK_EDGE_FEATHER_SIGMA)
    ridge = np.clip(ridge * edge_soft, 0.0, 1.0).astype(np.float32)
    ridge[~d] = 0.0

    meta = {
        "formula": "soften(smoothstep(0.42*globalBaseLuma + 0.48*positiveLocalDoG + 0.10*smoothedCoherence), 0.05..0.80)) * edgeFeather, masked to hair UV domain",
        "baseLumaWeight": MASK_W_GLOBAL,
        "localContrastWeight": MASK_W_LOCAL,
        "coherenceWeight": MASK_W_COHERENCE,
        "globalLumaPercentiles": [3, 97],
        "globalLumaPercentilesScope": "hair UV domain",
        "localDoG": {"fineSigmaPx": MASK_DOG_FINE_SIGMA, "midSigmaPx": MASK_DOG_MID_SIGMA, "positiveOnly": True, "normalizationP95": round(local_scale, 6)},
        "coherenceBlurSigmaPx": MASK_COHERENCE_SIGMA,
        "smoothstep": list(MASK_SMOOTHSTEP),
        "softenSigmaPx": MASK_SOFTEN_SIGMA,
        "edgeFeatherSigmaPx": MASK_EDGE_FEATHER_SIGMA,
    }
    return ridge, meta


def neighbor_angle_stats(tx: np.ndarray, ty: np.ndarray, domain: np.ndarray) -> dict:
    # Undirected-axis angular change between adjacent texels (both inside the hair domain).
    h_dot = np.abs(tx[:, :-1] * tx[:, 1:] + ty[:, :-1] * ty[:, 1:])
    h_dot = np.clip(h_dot, 0.0, 1.0)
    h_mask = domain[:, :-1] & domain[:, 1:]
    v_dot = np.abs(tx[:-1, :] * tx[1:, :] + ty[:-1, :] * ty[1:, :])
    v_dot = np.clip(v_dot, 0.0, 1.0)
    v_mask = domain[:-1, :] & domain[1:, :]
    diffs = np.concatenate([
        np.degrees(np.arccos(h_dot[h_mask])),
        np.degrees(np.arccos(v_dot[v_mask])),
    ])
    return {
        "pairs": int(diffs.size),
        "meanDeg": round(float(diffs.mean()), 5),
        "p50Deg": round(float(np.percentile(diffs, 50)), 5),
        "p90Deg": round(float(np.percentile(diffs, 90)), 5),
        "p95Deg": round(float(np.percentile(diffs, 95)), 5),
        "p99Deg": round(float(np.percentile(diffs, 99)), 5),
        "maxDeg": round(float(diffs.max()), 5),
    }


def hsv_flow_visual(tx: np.ndarray, ty: np.ndarray, coherence: np.ndarray, domain: np.ndarray) -> np.ndarray:
    theta = np.arctan2(ty, tx)
    hue = ((theta + np.pi) / (2.0 * np.pi)) % 1.0
    sat = np.clip(coherence, 0.0, 1.0) * domain.astype(np.float32)
    val = np.where(domain, 0.94, 0.12).astype(np.float32)
    hsv = np.stack([hue * 179.0, sat * 255.0, val * 255.0], axis=-1)
    return cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32) / 255.0


def sample_bilinear(arr: np.ndarray, x: float, y: float) -> float:
    s = arr.shape[0]
    x = min(max(x, 0.0), s - 1.001)
    y = min(max(y, 0.0), s - 1.001)
    x0, y0 = int(x), int(y)
    ax, ay = x - x0, y - y0
    return float(
        arr[y0, x0] * (1 - ax) * (1 - ay)
        + arr[y0, x0 + 1] * ax * (1 - ay)
        + arr[y0 + 1, x0] * (1 - ax) * ay
        + arr[y0 + 1, x0 + 1] * ax * ay
    )


def make_streamline_overlay(base: np.ndarray, tx: np.ndarray, ty: np.ndarray, coherence: np.ndarray,
                            domain: np.ndarray, size: int = SIZE) -> np.ndarray:
    """Brightened base + translucent flow hue + streamlines traced only inside hair UV islands."""
    canvas = np.clip(base * 1.9, 0.0, 1.0).astype(np.float32)
    flow_vis = hsv_flow_visual(tx, ty, coherence, domain)
    dom_f = domain.astype(np.float32)[:, :, None]
    out = np.clip(canvas * 0.68 + flow_vis * 0.32 * dom_f, 0.0, 1.0)
    img = (out * 255.0).astype(np.uint8).copy()
    step = 16
    trace_step = 2.0
    length_steps = 30
    for sy in range(8, size - 8, step):
        for sx in range(8, size - 8, step):
            if not domain[sy, sx]:
                continue
            for direction in (1.0, -1.0):
                pts = [(float(sx), float(sy))]
                fx, fy = float(sx), float(sy)
                for _ in range(length_steps):
                    dx = sample_bilinear(tx, fx, fy) * direction
                    dy = sample_bilinear(ty, fx, fy) * direction
                    fx += dx * trace_step
                    fy += dy * trace_step
                    ix, iy = int(fx), int(fy)
                    if ix < 0 or iy < 0 or ix >= size or iy >= size or not domain[iy, ix]:
                        break
                    pts.append((fx, fy))
                if len(pts) > 2:
                    for (ax0, ay0), (bx0, by0) in zip(pts[:-1], pts[1:]):
                        cv2.line(
                            img,
                            (int(round(ax0)), int(round(ay0))),
                            (int(round(bx0)), int(round(by0))),
                            (248, 246, 230), 1, cv2.LINE_AA,
                        )
    return img.astype(np.float32) / 255.0


def label_tile(img_u8: np.ndarray, text: str) -> np.ndarray:
    out = img_u8.copy()
    bar_h = 42
    bar = (out[:bar_h].astype(np.float32) * 0.25 + np.array([10.0, 12.0, 18.0], dtype=np.float32) * 0.75).astype(np.uint8)
    out[:bar_h] = bar
    cv2.putText(out, text, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (6, 6, 10), 3, cv2.LINE_AA)
    cv2.putText(out, text, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (250, 248, 240), 1, cv2.LINE_AA)
    return out


def make_contact_sheet(base: np.ndarray, tx: np.ndarray, ty: np.ndarray, coherence: np.ndarray,
                       domain: np.ndarray, strand_mask: np.ndarray, overlay: np.ndarray) -> np.ndarray:
    def to_tile_rgb(rgb01: np.ndarray) -> np.ndarray:
        x = (np.clip(rgb01, 0.0, 1.0) * 255.0).astype(np.uint8)
        return cv2.resize(x, (PREVIEW_TILE, PREVIEW_TILE), interpolation=cv2.INTER_AREA)

    def to_tile_gray(gray01: np.ndarray) -> np.ndarray:
        x = (np.clip(gray01, 0.0, 1.0) * 255.0).astype(np.uint8)
        x = cv2.resize(x, (PREVIEW_TILE, PREVIEW_TILE), interpolation=cv2.INTER_AREA)
        return cv2.cvtColor(x, cv2.COLOR_GRAY2RGB)

    base_vis = np.clip(base * 1.9, 0.0, 1.0)
    flow_vis = hsv_flow_visual(tx, ty, coherence, domain)
    # Dim outside-domain pixels in flow preview so the UV island structure is obvious.
    flow_panel = np.where(domain[:, :, None], flow_vis, np.array([0.055, 0.065, 0.09], dtype=np.float32))
    tiles = [
        label_tile(to_tile_rgb(base_vis), "A  Hair base 06_Desktop (raw atlas; clip islands excluded in maps)"),
        label_tile(to_tile_rgb(flow_panel), "B  hair_flow_map: hue = flow axis, sat = coherence B"),
        label_tile(to_tile_gray(strand_mask), "C  hair_strand_mask.png (soft painted-ridge mask)"),
        label_tile(to_tile_rgb(overlay), "D  Flow check: streamlines inside hair UV islands on base"),
    ]
    return np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:])])


def main() -> None:
    parser = argparse.ArgumentParser(description="Build deterministic hair flow + strand mask sidecar maps.")
    parser.add_argument("--textures-dir", default=str(LAB_DIR / ".cache" / "neeko_textures"))
    parser.add_argument("--cache-dir", default=str(LAB_DIR / ".cache" / "asset-audit"))
    parser.add_argument("--assets-dir", default=str(LAB_DIR / "assets"))
    parser.add_argument("--diagnostics-dir", default=str(REPO_ROOT / "docs" / "rendering" / "evidence" / "anime_material_lab" / "diagnostics"))
    parser.add_argument("--stats-out", default=str(LAB_DIR / ".cache" / "asset-audit" / "hair_maps_stats.json"))
    parser.add_argument("--spec-mask", default=str(REPO_ROOT / SPEC_MASK_REL))
    parser.add_argument("--audit-out", default=str(REPO_ROOT / "docs" / "rendering" / "evidence" / "anime_material_lab" / "asset_audit.json"))
    parser.add_argument("--skip-preview", action="store_true")
    args = parser.parse_args()

    textures_dir = Path(args.textures_dir).resolve()
    cache_dir = Path(args.cache_dir).resolve()
    assets_dir = Path(args.assets_dir).resolve()
    diag_dir = Path(args.diagnostics_dir).resolve()
    stats_out = Path(args.stats_out).resolve()
    spec_mask_path = Path(args.spec_mask).resolve()
    audit_out = Path(args.audit_out).resolve()

    for p in (assets_dir, cache_dir, diag_dir, stats_out.parent):
        p.mkdir(parents=True, exist_ok=True)

    base_path = textures_dir / BASE_NAME
    shade_path = textures_dir / SHADE_NAME
    for p in (base_path, shade_path, spec_mask_path):
        if not p.exists():
            raise FileNotFoundError(f"Required input missing: {p}")
    occ_path = ensure_occupancy(cache_dir, textures_dir, spec_mask_path, audit_out)

    domain, clip_domain, coverage_pct = build_domain(occ_path)
    if coverage_pct < 50.0:
        raise RuntimeError(f"Unexpected hair UV domain coverage {coverage_pct:.2f}% - check occupancy raster")
    soft_domain = gblur(domain.astype(np.float32), MASK_EDGE_FEATHER_SIGMA)
    soft_domain = np.clip(soft_domain, 0.0, 1.0)

    # Load + resample inputs to 1024.
    base = resize_rgb(read_rgb(base_path), SIZE)
    shade = resize_rgb(read_rgb(shade_path), SIZE)
    spec_rgb = resize_rgb(read_rgb(spec_mask_path), SIZE)
    spec_gray = spec_rgb[:, :, 0]
    base_l = base @ LUMA_WEIGHTS
    shade_l = shade @ LUMA_WEIGHTS

    # 1) Flow field.
    tx, ty, coherence, flow_meta = compute_flow(base_l, shade_l)

    # RG encode UV-space direction; B encode coherence (zero outside hair UV domain).
    r_u8 = np.clip(np.rint((0.5 + 0.5 * tx) * 255.0), 0, 255).astype(np.uint8)
    g_u8 = np.clip(np.rint((0.5 + 0.5 * ty) * 255.0), 0, 255).astype(np.uint8)
    b_u8 = np.clip(np.rint(coherence * soft_domain * 255.0), 0, 255).astype(np.uint8)
    flow_rgb_u8 = np.stack([r_u8, g_u8, b_u8], axis=-1)
    flow_path = assets_dir / "hair_flow_map.png"
    cv2.imwrite(str(flow_path), flow_rgb_u8[:, :, ::-1])

    # 2) Strand mask.
    strand_mask, mask_meta = compute_strand_mask(base_l, coherence, domain)
    strand_u8 = np.clip(np.rint(strand_mask * 255.0), 0, 255).astype(np.uint8)
    mask_path = assets_dir / "hair_strand_mask.png"
    cv2.imwrite(str(mask_path), strand_u8)

    # 3) Preview contact sheet (also stored in docs diagnostics).
    preview_path = assets_dir / "hair_flow_preview.png"
    diag_preview_path = diag_dir / "hair_flow_preview.png"
    overlay = None
    if not args.skip_preview:
        overlay = make_streamline_overlay(base, tx, ty, coherence, domain)
        sheet = make_contact_sheet(base, tx, ty, coherence, domain, strand_mask, overlay)
        cv2.imwrite(str(preview_path), np.clip(sheet, 0, 255).astype(np.uint8)[:, :, ::-1])
        diag_preview_path.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(diag_preview_path), np.clip(sheet, 0, 255).astype(np.uint8)[:, :, ::-1])

    # 4) Statistics over hair UV texels.
    d = domain
    tx_d, ty_d, coh_d = tx[d], ty[d], coherence[d]
    angle = np.degrees(np.arctan2(ty_d, tx_d))  # [-90, 90] with rightward canonical sign
    abs_angle = np.abs(angle)
    mask_d = strand_mask[d]
    spec_d = spec_gray[d]
    base_l_d = base_l[d]
    shade_l_d = shade_l[d]
    coh_d_smooth = gblur(coherence, MASK_COHERENCE_SIGMA)[d]

    stats = {
        "schemaVersion": 1,
        "deterministic": True,
        "randomness": "none (fixed Gaussian sigmas / percentiles / constants; no RNG, no timestamps)",
        "generatedBy": "apps/rendering-lab/experiments/anime-material-lab/scripts/build-hair-maps.py",
        "inputs": {
            "baseTexture": {"file": str(base_path.relative_to(REPO_ROOT)).replace("\\", "/"), "sha256": sha256_file(base_path)},
            "shadeTexture": {"file": str(shade_path.relative_to(REPO_ROOT)).replace("\\", "/"), "sha256": sha256_file(shade_path)},
            "existingSpecMask": {"file": str(spec_mask_path.relative_to(REPO_ROOT)).replace("\\", "/"), "sha256": sha256_file(spec_mask_path)},
            "uvOccupancy": {"file": str(occ_path.relative_to(REPO_ROOT)).replace("\\", "/"), "source": "asset-audit.mjs 1024 center-sampled hair-only UV occupancy (crystal clip excluded)"},
        },
        "outputs": {
            "flowMap": {"file": str(flow_path.relative_to(REPO_ROOT)).replace("\\", "/"), "size": [SIZE, SIZE], "channels": "RGB", "bytes": flow_path.stat().st_size, "sha256": sha256_file(flow_path)},
            "strandMask": {"file": str(mask_path.relative_to(REPO_ROOT)).replace("\\", "/"), "size": [SIZE, SIZE], "channels": "grayscale 8-bit", "bytes": mask_path.stat().st_size, "sha256": sha256_file(mask_path)},
            "preview": {"file": str(preview_path.relative_to(REPO_ROOT)).replace("\\", "/"), "diagnosticsCopy": str(diag_preview_path.relative_to(REPO_ROOT)).replace("\\", "/"), "size": [PREVIEW_TILE * 2, PREVIEW_TILE * 2]} if not args.skip_preview else None,
        },
        "uvOrientation": {
            "selected": "gltf_v_down",
            "mapping": "PNG pixel (x,y) <-> glTF TEXCOORD_0 (u=x/1024, v=y/1024), consistent with glTF upper-left UV origin and three.js glTF loader flipY=false",
            "note": "asset-audit.mjs selected gltf_v_down because the crystal-clip UV islands land on the bright/colorful painted clip region (score 0.5756 vs flipped 0.4777).",
        },
        "flowEncoding": {
            "R": "du * 0.5 + 0.5",
            "G": "dv * 0.5 + 0.5",
            "B": "coherence 0..1 (multiplicatively feathered to 0 outside hair UV islands)",
            "decode": "vec2 dir = normalize(texture(flowMap, uv).rg * 2.0 - 1.0); du=dir.x, dv=dir.y in glTF UV space (v down in PNG)",
            "signConvention": "canonical du > 0 (exact vertical tie: dv > 0); treat the field as an undirected strand axis for anisotropic highlights",
            "samplingNote": "Load as linear/no-color-space data; if loaded with three.js TextureLoader outside glTF, set flipY=false to match glTF UV orientation.",
        },
        "domain": {
            "texels": int(d.sum()),
            "atlasTexels": SIZE * SIZE,
            "pctOfAtlas": round(coverage_pct, 3),
            "excluded": "crystal-clip UV islands (R channel in occupancy debug)",
            "rasterSource": "asset-audit.mjs center-sampled 1024 occupancy of hair_main + hair_spring only",
            "softEdgeNote": "maps are zero/feathered outside the raw 1024 hair domain; flow RG keeps the smooth full-atlas field so bilinear sampling at island borders stays valid",
        },
        "flow": {
            "algorithm": flow_meta,
            "coherence": float_stats(coh_d),
            "coherenceAbove0_5Pct": round(float((coh_d > 0.5).mean() * 100.0), 2),
            "coherenceAbove0_75Pct": round(float((coh_d > 0.75).mean() * 100.0), 2),
            "absAngleFromUDeg": float_stats(abs_angle),
            "angleFromUDegP25P75P95": {
                "p25": round(float(np.percentile(abs_angle, 25)), 2),
                "p75": round(float(np.percentile(abs_angle, 75)), 2),
                "p95": round(float(np.percentile(abs_angle, 95)), 2),
            },
            "within15DegOfHorizontalPct": round(float((abs_angle < 15.0).mean() * 100.0), 2),
            "within30DegOfHorizontalPct": round(float((abs_angle < 30.0).mean() * 100.0), 2),
            "neighborAxisChangeDeg": neighbor_angle_stats(tx, ty, domain),
            "smoothnessNote": "neighborAxisChangeDeg uses the undirected axis (abs dot), adjacent hair-texel pairs both inside the domain",
        },
        "strandMask": {
            "algorithm": mask_meta,
            "stats": {
                **float_stats(mask_d),
                "pctAbove_0_30": round(float((mask_d > 0.30).mean() * 100.0), 2),
                "pctAbove_0_50": round(float((mask_d > 0.50).mean() * 100.0), 2),
                "pctAbove_0_70": round(float((mask_d > 0.70).mean() * 100.0), 2),
            },
            "correlations": {
                "withBaseLuminance": corr(mask_d, base_l_d),
                "withShadeLuminance": corr(mask_d, shade_l_d),
                "withCoherence": corr(mask_d, coh_d),
                "withSmoothedCoherence": corr(mask_d, coh_d_smooth),
                "withExistingSpecMask": corr(mask_d, spec_d),
                "n": int(d.sum()),
            },
            "contrastNote": "Mask is intentionally aligned with painted raised strokes (strong positive base/shade correlation) and has zero outside hair UV islands; it is not a randomized blobs mask.",
        },
        "existingSpecMaskComparison": {
            "mean": round(float(spec_d.mean()), 4),
            "std": round(float(spec_d.std()), 4),
            "pctAbove_0_50": round(float((spec_d > 0.5).mean() * 100.0), 2),
            "pctAbove_0_70": round(float((spec_d > 0.7).mean() * 100.0), 2),
            "pctAbove_0_85": round(float((spec_d > 0.85).mean() * 100.0), 2),
            "corrWithBaseLuminance": corr(spec_d, base_l_d),
            "corrWithShadeLuminance": corr(spec_d, shade_l_d),
            "note": "Measured on the same 1024 hair-only texel domain for direct comparison with the new strand mask.",
        },
        "caveats": [
            "The flow field is smooth and low-frequency by design (Gaussian tensor sigma 56 px + horizontal prior); it captures stroke/clump direction, not individual micro-hairs.",
            "Left-edge and bottom-left vertical/curved UV islands legitimately produce vertical/diagonal flow (reported by within15DegOfHorizontalPct < 100%); they have lower coherence where the horizontal prior pulls against vertical evidence.",
            "Direction is an undirected axis: sign flips are irrelevant for Kajiya-Kay/anisotropic highlights, and the canonical rightward sign can be discontinuous exactly at vertical orientations.",
            "Strand mask is derived from painted albedo contrast (which itself contains strong painted shading: base-vs-shade luma r~0.92), so it is a stylized painted-ridge mask, not a physically reconstructed normal/height map.",
            "All map construction uses the 1024 atlas grid; the GPU should sample these as linear data maps (no sRGB decode) in the same glTF UV orientation.",
        ],
    }
    stats_out.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")

    print(f"[build-hair-maps] hair UV domain: {int(d.sum())}/{SIZE*SIZE} texels ({coverage_pct:.2f}% of atlas)")
    print(f"[build-hair-maps] flow: horizontal<15deg={stats['flow']['within15DegOfHorizontalPct']}% <30deg={stats['flow']['within30DegOfHorizontalPct']}%, "
          f"coherence mean={stats['flow']['coherence']['mean']} p50={stats['flow']['coherence']['p50']}, "
          f"neighbor axis change mean={stats['flow']['neighborAxisChangeDeg']['meanDeg']}deg")
    print(f"[build-hair-maps] strand mask: mean={stats['strandMask']['stats']['mean']} p50={stats['strandMask']['stats']['p50']} "
          f">0.5={stats['strandMask']['stats']['pctAbove_0_50']}% >0.7={stats['strandMask']['stats']['pctAbove_0_70']}%; "
          f"r(base)={stats['strandMask']['correlations']['withBaseLuminance']} r(shade)={stats['strandMask']['correlations']['withShadeLuminance']}")
    print(f"[build-hair-maps] wrote {flow_path}")
    print(f"[build-hair-maps] wrote {mask_path}")
    if not args.skip_preview:
        print(f"[build-hair-maps] wrote {preview_path}")
        print(f"[build-hair-maps] wrote {diag_preview_path}")
    print(f"[build-hair-maps] wrote {stats_out}")


if __name__ == "__main__":
    main()
