#!/usr/bin/env python3
"""Quantitative pixel-exact role-ID matte analyzer and contact-sheet builder for Anime Material Lab matrix_v1.

Reads:
  - <matrix_dir>/manifest.json
  - <matrix_dir>/*.png
  - <matrix_dir>/masks/<camera>.png (+ <matrix_dir>/extra_masks/masks/<camera>.png if present)

Writes:
  - <matrix_dir>/metrics_full.json
  - <matrix_dir>/metrics_summary.md
  - <matrix_dir>/contact_sheets/*.png
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROLE_COLORS: dict[str, tuple[int, int, int]] = {
    "hair": (255, 0, 0),
    "metal": (0, 255, 0),
    "crystal": (0, 0, 255),
    "ribbon": (255, 255, 0),
    "cloth": (255, 0, 255),
    "jacket": (0, 255, 255),
    "skin": (255, 128, 0),
    "face": (128, 255, 0),
    "other": (128, 128, 128),
}

KERNEL_3 = np.ones((3, 3), np.uint8)
KERNEL_7 = np.ones((7, 7), np.uint8)
KERNEL_11 = np.ones((11, 11), np.uint8)
KERNEL_21 = np.ones((21, 21), np.uint8)
KERNEL_25 = np.ones((25, 25), np.uint8)
KERNEL_41 = np.ones((41, 41), np.uint8)


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0


def load_rgb_u8(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.uint8)


def luma(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def hsv_sat_hue(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    diff = mx - mn
    sat = np.where(mx > 1e-5, diff / np.maximum(mx, 1e-5), 0.0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    hue = np.zeros_like(mx)
    nz = diff > 1e-5
    r_max = nz & (mx == r)
    g_max = nz & (mx == g) & (~r_max)
    b_max = nz & (~r_max) & (~g_max)
    hue[r_max] = (60.0 * (((g[r_max] - b[r_max]) / diff[r_max]) % 6.0))
    hue[g_max] = (60.0 * (((b[g_max] - r[g_max]) / diff[g_max]) + 2.0))
    hue[b_max] = (60.0 * (((r[b_max] - g[b_max]) / diff[b_max]) + 4.0))
    return sat, hue


def circular_mean_deg(hues_deg: np.ndarray, weights: np.ndarray | None = None) -> float | None:
    if hues_deg.size == 0:
        return None
    rad = np.deg2rad(hues_deg)
    if weights is None:
        s = float(np.mean(np.sin(rad)))
        c = float(np.mean(np.cos(rad)))
    else:
        wsum = float(np.sum(weights))
        if wsum <= 1e-8:
            return None
        s = float(np.sum(np.sin(rad) * weights) / wsum)
        c = float(np.sum(np.cos(rad) * weights) / wsum)
    if abs(s) < 1e-8 and abs(c) < 1e-8:
        return None
    deg = math.degrees(math.atan2(s, c))
    return round(deg % 360.0, 1)


def decode_role_masks(mask_path: Path) -> dict[str, np.ndarray]:
    raw = load_rgb_u8(mask_path).astype(np.int16)
    masks: dict[str, np.ndarray] = {}
    fg = np.zeros(raw.shape[:2], dtype=bool)
    for role, (rr, gg, bb) in ROLE_COLORS.items():
        dist = np.abs(raw[..., 0] - rr) + np.abs(raw[..., 1] - gg) + np.abs(raw[..., 2] - bb)
        m = dist <= 18
        # Erode 1px for large roles to avoid AA fringe; keep small roles (<800px) un-eroded if erosion empties them
        if int(m.sum()) >= 800:
            eroded = cv2.erode(m.astype(np.uint8), KERNEL_3, iterations=1).astype(bool)
            masks[role] = eroded if int(eroded.sum()) >= 100 else m
        else:
            masks[role] = m
        fg |= m
    masks["character"] = fg
    return masks


def compute_role_stats(
    rgb: np.ndarray,
    mask: np.ndarray,
    base_rgb: np.ndarray | None = None,
) -> dict[str, Any]:
    n = int(mask.sum())
    if n == 0:
        return {"pixels": 0}
    pix = rgb[mask]
    y = luma(pix)
    sat, hue = hsv_sat_hue(pix)
    mx = pix.max(axis=-1)

    p5, p10, p50, p95, p99 = [float(x) for x in np.percentile(y, [5, 10, 50, 95, 99])]
    nb = float(np.mean((y > 0.42) & (sat < 0.38)) * 100.0)
    hi = float(np.mean(y > 0.65) * 100.0)
    clipped = float(np.mean(mx >= 250.0 / 255.0) * 100.0)
    crush = float(np.mean(mx < 8.0 / 255.0) * 100.0)

    sat_mask = sat > 0.08
    mean_hue = circular_mean_deg(hue[sat_mask], sat[sat_mask]) if int(sat_mask.sum()) >= 10 else None
    q20_thresh = float(np.percentile(y, 20))
    shadow_sat = float(np.mean(sat[y <= q20_thresh])) if int((y <= q20_thresh).sum()) > 0 else float(np.mean(sat))

    out: dict[str, Any] = {
        "pixels": n,
        "mean_y": round(float(np.mean(y)), 4),
        "std_y": round(float(np.std(y)), 4),
        "p5": round(p5, 4),
        "p10": round(p10, 4),
        "p50": round(p50, 4),
        "p95": round(p95, 4),
        "p99": round(p99, 4),
        "span": round(p95 - p5, 4),
        "peak": round(p99 - p50, 4),
        "nb_pct": round(nb, 2),
        "hi_pct": round(hi, 2),
        "clipped_pct": round(clipped, 3),
        "crush_pct": round(crush, 2),
        "mean_sat": round(float(np.mean(sat)), 4),
        "shadow_sat": round(shadow_sat, 4),
        "hue_deg": mean_hue,
    }

    if base_rgb is not None:
        bpix = base_rgb[mask]
        by = luma(bpix)
        abs_diff = np.abs(pix - bpix) * 255.0
        changed = abs_diff.max(axis=-1) > 2.0
        out["mean_abs_diff"] = round(float(np.mean(abs_diff)), 3)
        out["changed_pct"] = round(float(np.mean(changed) * 100.0), 2)
        out["delta_y"] = round(float(np.mean(y) - np.mean(by)), 4)
    return out


def compute_rim_and_silhouette(rgb: np.ndarray, char_mask: np.ndarray) -> dict[str, Any]:
    if int(char_mask.sum()) < 500:
        return {}
    m_u8 = char_mask.astype(np.uint8)
    edge_band = char_mask & (~cv2.erode(m_u8, KERNEL_7, iterations=1).astype(bool))
    inner_12 = cv2.erode(m_u8, KERNEL_25, iterations=1).astype(bool)
    inner_20 = cv2.erode(m_u8, KERNEL_41, iterations=1).astype(bool)
    interior = inner_12 & (~inner_20)
    outer_5 = cv2.dilate(m_u8, KERNEL_11, iterations=1).astype(bool)
    outer_10 = cv2.dilate(m_u8, KERNEL_21, iterations=1).astype(bool)
    outer_annulus = outer_10 & (~outer_5)

    y_img = luma(rgb)
    res: dict[str, Any] = {}
    if int(edge_band.sum()) > 50 and int(interior.sum()) > 50:
        ye = y_img[edge_band]
        yi = y_img[interior]
        p50_e = float(np.median(ye))
        p50_i = float(np.median(yi))
        res["rim_delta"] = round(p50_e - p50_i, 4)
        res["rim_cov_pct"] = round(float(np.mean(ye > (p50_i + 0.03)) * 100.0), 2)
    if int(edge_band.sum()) > 50 and int(outer_annulus.sum()) > 50:
        p50_e = float(np.median(y_img[edge_band]))
        p50_o = float(np.median(y_img[outer_annulus]))
        res["silhouette_contrast"] = round(abs(p50_e - p50_o), 4)
        res["outer_bg_y"] = round(p50_o, 4)
    return res


def make_contact_sheet(
    items: list[tuple[str, Path]],
    out_path: Path,
    cols: int,
    tile_w: int = 540,
    tile_h: int = 426,
    crop_box: tuple[float, float, float, float] | None = None,
) -> None:
    valid = [(label, p) for label, p in items if p.exists()]
    if not valid:
        return
    rows = math.ceil(len(valid) / cols)
    label_h = 30
    canvas = Image.new("RGB", (cols * tile_w, rows * (tile_h + label_h)), (18, 20, 28))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("arial.ttf", 18)
    except Exception:
        font = ImageFont.load_default()

    for idx, (label, p) in enumerate(valid):
        r, c = divmod(idx, cols)
        x0 = c * tile_w
        y0 = r * (tile_h + label_h)
        with Image.open(p) as im:
            im = im.convert("RGB")
            if crop_box is not None:
                w, h = im.size
                im = im.crop((
                    int(crop_box[0] * w),
                    int(crop_box[1] * h),
                    int(crop_box[2] * w),
                    int(crop_box[3] * h),
                ))
            im = im.resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        canvas.paste(im, (x0, y0 + label_h))
        draw.rectangle([x0, y0, x0 + tile_w, y0 + label_h], fill=(28, 32, 44))
        draw.text((x0 + 10, y0 + 5), label, fill=(235, 240, 255), font=font)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, optimize=True)


def main() -> None:
    matrix_dir = Path(sys.argv[1]).resolve()
    manifest_path = matrix_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # Load all role-ID masks
    masks_by_cam: dict[str, dict[str, np.ndarray]] = {}
    for mask_dir in [matrix_dir / "masks", matrix_dir / "extra_masks" / "masks"]:
        if mask_dir.is_dir():
            for p in sorted(mask_dir.glob("*.png")):
                masks_by_cam[p.stem] = decode_role_masks(p)

    # Load baseline images by camera
    baseline_rgb: dict[str, np.ndarray] = {}
    for p in sorted(matrix_dir.glob("baseline__*.png")):
        name = p.stem
        if "__bg_" in name:
            continue
        cam = name.split("baseline__", 1)[1]
        baseline_rgb[cam] = load_rgb(p)

    # Inspect manifest telemetry & integrity
    captures = manifest.get("cases", [])
    dc_values = sorted({c.get("telemetry", {}).get("drawCalls") for c in captures if c.get("telemetry")})
    tri_values = sorted({c.get("telemetry", {}).get("triangles") for c in captures if c.get("telemetry")})
    console_errors = len(manifest.get("consoleErrors", []))
    page_errors = len(manifest.get("exceptions", []))
    injection_failures = manifest.get("sceneDiagnostics", {}).get("shader", {}).get("injectionFailures", [])

    # Restore parity check
    base_34 = matrix_dir / "baseline__three_quarter.png"
    rest_34 = matrix_dir / "diagnostics__restore_baseline.png"
    restore_exact = (
        base_34.exists()
        and rest_34.exists()
        and sha256_file(base_34) == sha256_file(rest_34)
    )

    results: dict[str, Any] = {}
    for cap in captures:
        exp_id = cap["id"]
        suite = cap.get("suite", exp_id.split("__")[0])
        cam = cap.get("config", {}).get("camera")
        img_path = matrix_dir / Path(cap["file"]).name
        if not img_path.exists():
            continue
        rgb = load_rgb(img_path)
        full_clipped = round(float(np.mean(rgb.max(axis=-1) >= 250.0 / 255.0) * 100.0), 4)

        entry: dict[str, Any] = {
            "id": exp_id,
            "suite": suite,
            "camera": cam,
            "file": cap["file"],
            "full_clipped_pct": full_clipped,
            "drawCalls": cap.get("telemetry", {}).get("drawCalls"),
            "triangles": cap.get("telemetry", {}).get("triangles"),
            "roles": {},
        }
        cam_masks = masks_by_cam.get(cam)
        base_img = baseline_rgb.get(cam) if exp_id != f"baseline__{cam}" else None
        if cam_masks:
            for role, rmask in cam_masks.items():
                stats = compute_role_stats(rgb, rmask, base_img)
                if stats["pixels"] > 0:
                    entry["roles"][role] = stats
            entry["edge"] = compute_rim_and_silhouette(rgb, cam_masks["character"])
        results[exp_id] = entry

    summary_payload = {
        "matrix_dir": str(matrix_dir),
        "capturedAt": manifest.get("capturedAt"),
        "total_captures": len(captures),
        "masks_available": sorted(masks_by_cam.keys()),
        "integrity": {
            "drawCalls_set": dc_values,
            "triangles_set": tri_values,
            "console_errors": console_errors,
            "page_errors": page_errors,
            "injection_failures": injection_failures,
            "restore_baseline_sha256_match": restore_exact,
            "max_full_clipped_pct": max((r["full_clipped_pct"] for r in results.values()), default=0.0),
            "assets": manifest.get("assets", {}),
        },
        "experiments": results,
    }
    (matrix_dir / "metrics_full.json").write_text(
        json.dumps(summary_payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # Build concise Markdown summary for human & synthesis consumption
    lines: list[str] = []
    lines.append("# Anime Material Lab `matrix_v1` Quantitative Metrics Summary")
    lines.append("")
    lines.append(f"- Captured At: `{manifest.get('capturedAt')}` | Total captures: **{len(captures)}**")
    lines.append(f"- Exact Role-ID Masks: `{', '.join(sorted(masks_by_cam.keys()))}`")
    lines.append(f"- Draw Calls set: `{dc_values}` | Triangles set: `{tri_values}`")
    lines.append(f"- Console errors: `{console_errors}` | Page errors: `{page_errors}` | Injection failures: `{len(injection_failures)}`")
    lines.append(f"- State restore exact SHA256 match (`diagnostics__restore_baseline` == `baseline__three_quarter`): **{restore_exact}**")
    lines.append(f"- Max full-frame clipped% (>=250/255) across all {len(captures)} captures: **{summary_payload['integrity']['max_full_clipped_pct']}%**")
    lines.append("")

    def fmt_row(exp_id: str, role: str) -> str:
        r = results.get(exp_id, {}).get("roles", {}).get(role)
        if not r:
            return f"| `{exp_id}` | — | — | — | — | — | — | — | — |"
        return (
            f"| `{exp_id}` | {r['mean_y']:.4f} | {r['span']:.4f} | {r['p95']:.4f} | "
            f"{r['nb_pct']:.1f}% | {r['mean_sat']:.3f} | {r['hue_deg']} | "
            f"{r.get('mean_abs_diff', 0):.2f} ({r.get('changed_pct', 0):.1f}%) | {r['clipped_pct']:.2f}% |"
        )

    # 1. Baseline per-role on three_quarter & front_bust
    lines.append("## 1. Baseline Per-Role Anchor (`baseline__three_quarter`)")
    lines.append("| Role | Pixels | Mean Y | Span (P95-P5) | P10 | P95 | Peak (P99-P50) | NB% | Mean Sat | Shadow Sat | Hue° | Crush% | Clipped% |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
    b34 = results.get("baseline__three_quarter", {}).get("roles", {})
    for role in ["hair", "metal", "crystal", "ribbon", "cloth", "jacket", "skin", "face", "other", "character"]:
        r = b34.get(role)
        if not r:
            continue
        lines.append(
            f"| {role} | {r['pixels']} | {r['mean_y']:.4f} | {r['span']:.4f} | {r['p10']:.4f} | {r['p95']:.4f} | "
            f"{r['peak']:.4f} | {r['nb_pct']:.1f}% | {r['mean_sat']:.3f} | {r['shadow_sat']:.3f} | "
            f"{r['hue_deg']} | {r['crush_pct']:.1f}% | {r['clipped_pct']:.2f}% |"
        )
    lines.append("")

    # 2. Suite B: Hair modes on hair_macro and three_quarter
    for cam in ["hair_macro", "three_quarter", "front_bust", "side_left", "back_bust"]:
        lines.append(f"## 2. Suite B — Hair Modes (`{cam}`, `hair` role matte)")
        lines.append("| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |")
        lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
        for mode in ["baseline", "off", "pbr_reference", "art_mask", "flow_single", "flow_dual", "flow_dual_color"]:
            lines.append(fmt_row(f"hair__{mode}__{cam}", "hair"))
        if cam in ("three_quarter", "hair_macro"):
            lines.append(fmt_row(f"hair__flow_dual_color_backlit__{cam}", "hair"))
        lines.append("")

    # 3. Suite C: Accessory isolation & signature
    lines.append("## 3. Suite C — Accessory Modes & Single-Factor Isolation Proof")
    lines.append("### 3.1 `accessory_head` (Crystal focus + Hair non-bleed check)")
    lines.append("| Experiment | Crystal Mean Y | Crystal Peak | Crystal Sat | Crystal ΔRGB (Chg%) | Hair ΔRGB (Chg%) | Face ΔRGB (Chg%) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for v in ["baseline", "stylized_v1", "metal_only", "crystal_only", "ribbon_only", "crystal_resin", "baseline_backlit", "stylized_v1_backlit"]:
        eid = f"accessory__{v}__accessory_head"
        roles = results.get(eid, {}).get("roles", {})
        cr = roles.get("crystal", {})
        hr = roles.get("hair", {})
        fr = roles.get("face", {})
        if cr:
            lines.append(
                f"| `{eid}` | {cr['mean_y']:.4f} | {cr['peak']:.4f} | {cr['mean_sat']:.3f} | "
                f"{cr.get('mean_abs_diff',0):.2f} ({cr.get('changed_pct',0):.1f}%) | "
                f"{hr.get('mean_abs_diff',0):.2f} ({hr.get('changed_pct',0):.1f}%) | "
                f"{fr.get('mean_abs_diff',0):.2f} ({fr.get('changed_pct',0):.1f}%) |"
            )
    lines.append("")

    lines.append("### 3.2 `accessory_torso` (Metal focus + Cloth/Jacket non-bleed check)")
    lines.append("| Experiment | Metal Mean Y | Metal Peak | Metal P95 | Metal ΔRGB (Chg%) | Jacket ΔRGB (Chg%) | Cloth ΔRGB (Chg%) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for v in ["baseline", "stylized_v1", "metal_only", "crystal_only", "ribbon_only", "crystal_resin"]:
        eid = f"accessory__{v}__accessory_torso"
        roles = results.get(eid, {}).get("roles", {})
        mt = roles.get("metal", {})
        jk = roles.get("jacket", {})
        cl = roles.get("cloth", {})
        if mt:
            lines.append(
                f"| `{eid}` | {mt['mean_y']:.4f} | {mt['peak']:.4f} | {mt['p95']:.4f} | "
                f"{mt.get('mean_abs_diff',0):.2f} ({mt.get('changed_pct',0):.1f}%) | "
                f"{jk.get('mean_abs_diff',0):.2f} ({jk.get('changed_pct',0):.1f}%) | "
                f"{cl.get('mean_abs_diff',0):.2f} ({cl.get('changed_pct',0):.1f}%) |"
            )
    lines.append("")

    lines.append("### 3.3 `full_back` (Ribbon focus + Cloth non-bleed check)")
    lines.append("| Experiment | Ribbon Mean Y | Ribbon Span | Ribbon Peak | Ribbon ΔRGB (Chg%) | Cloth ΔRGB (Chg%) | Jacket ΔRGB (Chg%) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for v in ["baseline", "stylized_v1", "ribbon_only"]:
        eid = f"accessory__{v}__full_back"
        roles = results.get(eid, {}).get("roles", {})
        rb = roles.get("ribbon", {})
        cl = roles.get("cloth", {})
        jk = roles.get("jacket", {})
        if rb:
            lines.append(
                f"| `{eid}` | {rb['mean_y']:.4f} | {rb['span']:.4f} | {rb['peak']:.4f} | "
                f"{rb.get('mean_abs_diff',0):.2f} ({rb.get('changed_pct',0):.1f}%) | "
                f"{cl.get('mean_abs_diff',0):.2f} ({cl.get('changed_pct',0):.1f}%) | "
                f"{jk.get('mean_abs_diff',0):.2f} ({jk.get('changed_pct',0):.1f}%) |"
            )
    lines.append("")

    # 4. Suite D: Lighting presets
    lines.append("## 4. Suite D — Lighting Presets (`front_bust` & `three_quarter`)")
    lines.append("| Experiment | Face Mean Y (Span) | Jacket Mean Y (Span, NB%) | Hair Mean Y (NB%) | RimΔ | RimCov% | SilContrast |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for cam in ["front_bust", "three_quarter"]:
        for preset in ["baseline", "key_fill", "layered_v1", "soft_highkey", "backlit"]:
            eid = f"lighting__{preset}__{cam}"
            e = results.get(eid, {})
            roles = e.get("roles", {})
            fa = roles.get("face", {})
            jk = roles.get("jacket", {})
            hr = roles.get("hair", {})
            ed = e.get("edge", {})
            if fa and jk and hr:
                lines.append(
                    f"| `{eid}` | {fa['mean_y']:.4f} ({fa['span']:.4f}) | "
                    f"{jk['mean_y']:.4f} ({jk['span']:.4f}, {jk['nb_pct']:.1f}%) | "
                    f"{hr['mean_y']:.4f} ({hr['nb_pct']:.1f}%) | "
                    f"{ed.get('rim_delta',0):+.4f} | {ed.get('rim_cov_pct',0):.1f}% | {ed.get('silhouette_contrast',0):.4f} |"
                )
    lines.append("")

    # 5. Suite E: Shading modes
    lines.append("## 5. Suite E — Shading Modes (`three_quarter`)")
    lines.append("| Experiment | Jacket Mean Y (Span, NB%) | Hair Mean Y (Span) | Face Mean Y (Span) | Metal Peak | Crystal Peak | Char ΔRGB (Chg%) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for mode in ["stock", "soft_param", "soft_uniform", "soft_profile", "ramp3"]:
        eid = f"shading__{mode}__three_quarter"
        roles = results.get(eid, {}).get("roles", {})
        jk, hr, fa, mt, cr, ch = [roles.get(k, {}) for k in ["jacket", "hair", "face", "metal", "crystal", "character"]]
        if ch:
            lines.append(
                f"| `{eid}` | {jk.get('mean_y',0):.4f} ({jk.get('span',0):.4f}, {jk.get('nb_pct',0):.1f}%) | "
                f"{hr.get('mean_y',0):.4f} ({hr.get('span',0):.4f}) | "
                f"{fa.get('mean_y',0):.4f} ({fa.get('span',0):.4f}) | "
                f"{mt.get('peak',0):.4f} | {cr.get('peak',0):.4f} | "
                f"{ch.get('mean_abs_diff',0):.2f} ({ch.get('changed_pct',0):.1f}%) |"
            )
    lines.append("")

    # 6. Suite Color & Clarity
    lines.append("## 6. Suite Color & Clarity (`three_quarter`)")
    lines.append("| Experiment | Face Mean Y (Hue°, Sat) | Jacket Mean Y (Span, NB%) | Hair Mean Y (NB%) | Char ΔRGB (Chg%) | Full Clipped% |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: |")
    for v in ["baseline", "bloom_off", "cas_off", "smaa_off", "neutral", "aces", "agx_exp108", "anisotropy_1", "anisotropy_8"]:
        eid = f"color__{v}__three_quarter"
        e = results.get(eid, {})
        roles = e.get("roles", {})
        fa, jk, hr, ch = [roles.get(k, {}) for k in ["face", "jacket", "hair", "character"]]
        if ch:
            lines.append(
                f"| `{eid}` | {fa.get('mean_y',0):.4f} ({fa.get('hue_deg')}°, {fa.get('mean_sat',0):.3f}) | "
                f"{jk.get('mean_y',0):.4f} ({jk.get('span',0):.4f}, {jk.get('nb_pct',0):.1f}%) | "
                f"{hr.get('mean_y',0):.4f} ({hr.get('nb_pct',0):.1f}%) | "
                f"{ch.get('mean_abs_diff',0):.2f} ({ch.get('changed_pct',0):.1f}%) | {e.get('full_clipped_pct',0):.3f}% |"
            )
    lines.append("")

    # 7. Suite F: Combined V1, V2, Ablations & Backgrounds
    lines.append("## 7. Suite F — Combined V1 / V2 / Ablations / Backgrounds (`three_quarter` & `front_bust`)")
    lines.append("| Experiment | Face Y (Span) | Jacket Y (Span, NB%) | Hair Y (NB%, Peak) | RimΔ | SilContrast | Char ΔRGB (Chg%) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for eid in [
        "baseline__three_quarter",
        "combined__v1__three_quarter",
        "combined__v2__three_quarter",
        "combined__no_hair__three_quarter",
        "combined__no_acc__three_quarter",
        "combined__no_light__three_quarter",
        "combined__no_shade__three_quarter",
        "combined__v1_backlit__three_quarter",
        "baseline__bg_light__three_quarter",
        "combined__v1_lightbg__three_quarter",
        "baseline__bg_loft__three_quarter",
        "combined__v1_loftbg__three_quarter",
        "baseline__front_bust",
        "combined__v1__front_bust",
        "combined__v1_backlit__front_bust",
        "baseline__bg_light__front_bust",
        "combined__v1_lightbg__front_bust",
    ]:
        e = results.get(eid, {})
        roles = e.get("roles", {})
        fa, jk, hr, ch = [roles.get(k, {}) for k in ["face", "jacket", "hair", "character"]]
        ed = e.get("edge", {})
        if ch:
            lines.append(
                f"| `{eid}` | {fa.get('mean_y',0):.4f} ({fa.get('span',0):.4f}) | "
                f"{jk.get('mean_y',0):.4f} ({jk.get('span',0):.4f}, {jk.get('nb_pct',0):.1f}%) | "
                f"{hr.get('mean_y',0):.4f} ({hr.get('nb_pct',0):.1f}%, {hr.get('peak',0):.4f}) | "
                f"{ed.get('rim_delta',0):+.4f} | {ed.get('silhouette_contrast',0):.4f} | "
                f"{ch.get('mean_abs_diff',0):.2f} ({ch.get('changed_pct',0):.1f}%) |"
            )
    lines.append("")

    (matrix_dir / "metrics_summary.md").write_text("\n".join(lines), encoding="utf-8")

    # Build contact sheets
    cs_dir = matrix_dir / "contact_sheets"
    make_contact_sheet(
        [
            ("A: baseline", matrix_dir / "hair__baseline__hair_macro.png"),
            ("B0: hair off", matrix_dir / "hair__off__hair_macro.png"),
            ("B1: pbr_reference", matrix_dir / "hair__pbr_reference__hair_macro.png"),
            ("B2: art_mask", matrix_dir / "hair__art_mask__hair_macro.png"),
            ("B3: flow_single", matrix_dir / "hair__flow_single__hair_macro.png"),
            ("B4: flow_dual", matrix_dir / "hair__flow_dual__hair_macro.png"),
            ("B5: flow_dual_color", matrix_dir / "hair__flow_dual_color__hair_macro.png"),
            ("B5 backlit", matrix_dir / "hair__flow_dual_color_backlit__hair_macro.png"),
        ],
        cs_dir / "01_hair_macro_modes.png",
        cols=4,
    )
    make_contact_sheet(
        [
            ("Crystal: baseline", matrix_dir / "accessory__baseline__accessory_head.png"),
            ("Crystal: stylized_v1 (Gem)", matrix_dir / "accessory__stylized_v1__accessory_head.png"),
            ("Crystal: crystal_resin", matrix_dir / "accessory__crystal_resin__accessory_head.png"),
            ("Crystal: stylized_v1 backlit", matrix_dir / "accessory__stylized_v1_backlit__accessory_head.png"),
            ("Metal: baseline", matrix_dir / "accessory__baseline__accessory_torso.png"),
            ("Metal: metal_only", matrix_dir / "accessory__metal_only__accessory_torso.png"),
            ("Ribbon: baseline (back)", matrix_dir / "accessory__baseline__full_back.png"),
            ("Ribbon: ribbon_only (back)", matrix_dir / "accessory__ribbon_only__full_back.png"),
        ],
        cs_dir / "02_accessories_ab.png",
        cols=4,
    )
    make_contact_sheet(
        [
            ("D0: baseline (3/4)", matrix_dir / "lighting__baseline__three_quarter.png"),
            ("D1: key_fill (3/4)", matrix_dir / "lighting__key_fill__three_quarter.png"),
            ("D2: layered_v1 (3/4)", matrix_dir / "lighting__layered_v1__three_quarter.png"),
            ("D3: soft_highkey (3/4)", matrix_dir / "lighting__soft_highkey__three_quarter.png"),
            ("D4: backlit (3/4)", matrix_dir / "lighting__backlit__three_quarter.png"),
            ("D4: backlit (front)", matrix_dir / "lighting__backlit__front_bust.png"),
        ],
        cs_dir / "03_lighting_presets.png",
        cols=3,
    )
    make_contact_sheet(
        [
            ("E0: stock", matrix_dir / "shading__stock__three_quarter.png"),
            ("E1: soft_param", matrix_dir / "shading__soft_param__three_quarter.png"),
            ("E2: soft_uniform", matrix_dir / "shading__soft_uniform__three_quarter.png"),
            ("E3: soft_profile", matrix_dir / "shading__soft_profile__three_quarter.png"),
            ("E4: ramp3", matrix_dir / "shading__ramp3__three_quarter.png"),
            ("Color: neutral (0.98)", matrix_dir / "color__neutral__three_quarter.png"),
            ("Color: aces (0.98)", matrix_dir / "color__aces__three_quarter.png"),
            ("Color: agx_exp108", matrix_dir / "color__agx_exp108__three_quarter.png"),
        ],
        cs_dir / "04_shading_and_tonemap.png",
        cols=4,
    )
    make_contact_sheet(
        [
            ("Baseline: front_bust", matrix_dir / "baseline__front_bust.png"),
            ("Combined V1: front_bust", matrix_dir / "combined__v1__front_bust.png"),
            ("Baseline: three_quarter", matrix_dir / "baseline__three_quarter.png"),
            ("Combined V1: three_quarter", matrix_dir / "combined__v1__three_quarter.png"),
            ("Baseline: side_left", matrix_dir / "baseline__side_left.png"),
            ("Combined V1: side_left", matrix_dir / "combined__v1__side_left.png"),
            ("Baseline: lightbg", matrix_dir / "baseline__bg_light__three_quarter.png"),
            ("Combined V1: lightbg", matrix_dir / "combined__v1_lightbg__three_quarter.png"),
        ],
        cs_dir / "05_combined_v1_vs_baseline.png",
        cols=4,
    )

    print(f"OK: analyzed {len(results)} captures, wrote metrics_full.json, metrics_summary.md, and 5 contact sheets.")


if __name__ == "__main__":
    main()
