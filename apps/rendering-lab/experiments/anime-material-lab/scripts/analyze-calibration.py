#!/usr/bin/env python3
"""Analyze calibration_v2 against matrix_v1 baselines & exact role-ID masks, and build Contact Sheet #06."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("analyze_matrix", SCRIPT_DIR / "analyze-matrix.py")
am = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(am)


def load_masks(matrix_dir: Path) -> dict[str, dict[str, Any]]:
    masks: dict[str, dict[str, Any]] = {}
    for sub in [matrix_dir / "masks", matrix_dir / "extra_masks" / "masks"]:
        if not sub.exists():
            continue
        for p in sorted(sub.glob("*.png")):
            cam = p.stem
            if cam not in masks:
                masks[cam] = am.decode_role_masks(p)
    return masks


def build_contact_sheet(
    out_path: Path,
    rows: list[tuple[str, list[tuple[str, Path]]]],
    tile_w: int = 360,
    tile_h: int = 284,
) -> None:
    cols = max(len(r[1]) for r in rows)
    pad = 12
    row_hdr = 28
    cap_h = 22
    w = pad + cols * (tile_w + pad)
    h = pad + len(rows) * (row_hdr + tile_h + cap_h + pad)
    canvas = Image.new("RGB", (w, h), (18, 20, 28))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("arial.ttf", 15)
        font_hdr = ImageFont.truetype("arialbd.ttf", 17)
    except Exception:
        font = ImageFont.load_default()
        font_hdr = font

    y = pad
    for title, items in rows:
        draw.text((pad, y + 3), title, fill=(220, 230, 255), font=font_hdr)
        y += row_hdr
        x = pad
        for label, img_path in items:
            if img_path.exists():
                with Image.open(img_path) as im:
                    im_r = im.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
                    canvas.paste(im_r, (x, y))
            else:
                draw.rectangle([x, y, x + tile_w, y + tile_h], outline=(180, 60, 60))
                draw.text((x + 12, y + 12), f"MISSING: {img_path.name}", fill=(255, 120, 120), font=font)
            draw.text((x + 4, y + tile_h + 3), label, fill=(200, 208, 224), font=font)
            x += tile_w + pad
        y += tile_h + cap_h + pad

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, optimize=True)


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: analyze-calibration.py <matrix_v1_dir> <calibration_v2_dir>")
        sys.exit(1)
    m_dir = Path(sys.argv[1]).resolve()
    c_dir = Path(sys.argv[2]).resolve()

    manifest = json.loads((c_dir / "manifest.json").read_text(encoding="utf-8"))
    masks_by_cam = load_masks(m_dir)

    base_cache: dict[str, Any] = {}
    results: list[dict[str, Any]] = []

    for cap in manifest.get("cases", []):
        exp_id = cap["id"]
        cam = cap.get("config", {}).get("camera")
        img_path = c_dir / Path(cap["file"]).name
        if not img_path.exists():
            continue
        rgb = am.load_rgb(img_path)

        if cam not in base_cache:
            base_path = m_dir / f"baseline__{cam}.png"
            base_cache[cam] = am.load_rgb(base_path) if base_path.exists() else None
        base_rgb = base_cache[cam]

        cam_masks = masks_by_cam.get(cam, {})
        roles_out: dict[str, Any] = {}
        for role, mask in cam_masks.items():
            roles_out[role] = am.compute_role_stats(rgb, mask, base_rgb)

        rim_sil = am.compute_rim_and_silhouette(rgb, cam_masks["character"]) if "character" in cam_masks else {}
        full_clip = float(((rgb.max(axis=-1)) >= 250.0 / 255.0).mean() * 100.0)

        results.append(
            {
                "id": exp_id,
                "camera": cam,
                "file": Path(cap["file"]).name,
                "drawCalls": cap.get("telemetry", {}).get("drawCalls"),
                "triangles": cap.get("telemetry", {}).get("triangles"),
                "full_clipped_pct": round(full_clip, 4),
                "rim_sil": rim_sil,
                "roles": roles_out,
            }
        )

    out_json = {
        "captures": len(results),
        "consoleErrors": manifest.get("consoleErrors", []),
        "exceptions": manifest.get("exceptions", []),
        "injectionFailures": manifest.get("sceneDiagnostics", {}).get("shader", {}).get("injectionFailures", []),
        "results": results,
    }
    (c_dir / "metrics_calibration.json").write_text(json.dumps(out_json, indent=2), encoding="utf-8")

    lines: list[str] = [
        "# Calibration V2 Quantitative Summary",
        "",
        f"- Captures: **{len(results)}** | consoleErrors: **{len(out_json['consoleErrors'])}** | exceptions: **{len(out_json['exceptions'])}** | injectionFailures: **{len(out_json['injectionFailures'])}**",
        f"- DrawCalls set: `{sorted({r['drawCalls'] for r in results})}` | Triangles set: `{sorted({r['triangles'] for r in results})}` | Max Full Clipped%: `{max(r['full_clipped_pct'] for r in results):.4f}%`",
        "",
        "## 1. Neutral Exposure Sweep (`three_quarter` & `front_bust`)",
        "| ID | Cam | Face Y / Sat / Hue° | Jacket Y / Span / NB% | Hair Y / NB% / Sat | Clipped% |",
        "| :--- | :--- | :---: | :---: | :---: | :---: |",
    ]

    by_id = {r["id"]: r for r in results}
    for exp_id in [
        "calibration__neutral_exp105__three_quarter",
        "calibration__neutral_exp107__three_quarter",
        "calibration__neutral_exp110__three_quarter",
        "calibration__neutral_exp105__front_bust",
        "calibration__neutral_exp107__front_bust",
        "calibration__neutral_exp110__front_bust",
    ]:
        r = by_id.get(exp_id)
        if not r:
            continue
        f = r["roles"].get("face", {})
        j = r["roles"].get("jacket", {})
        h = r["roles"].get("hair", {})
        lines.append(
            f"| `{exp_id}` | `{r['camera']}` | {f.get('mean_y')} / {f.get('mean_sat')} / {f.get('hue_deg')}° | "
            f"{j.get('mean_y')} / {j.get('span')} / {j.get('nb_pct')}% | "
            f"{h.get('mean_y')} / {h.get('nb_pct')}% / {h.get('mean_sat')} | {r['full_clipped_pct']}% |"
        )

    lines += [
        "",
        "## 2. Calibrated Combined V1 (`v1_cal`: Hair 0.75x, Key 1.25, Crystal Backlit 1.0)",
        "| ID | Cam | Hair Y / Span / NB% / Sat | Face Y / Sat / Hue° | Jacket Y / Span / NB% | RimΔ / SilContrast | Clip% |",
        "| :--- | :--- | :---: | :---: | :---: | :---: | :---: |",
    ]
    for exp_id in [
        "calibration__v1_cal_agx__front_bust",
        "calibration__v1_cal_agx__three_quarter",
        "calibration__v1_cal_agx__hair_macro",
        "calibration__v1_cal_agx__side_left",
        "calibration__v1_cal_agx__back_bust",
        "calibration__v1_cal_aces__front_bust",
        "calibration__v1_cal_aces__three_quarter",
        "calibration__v1_cal_aces__hair_macro",
        "calibration__v1_cal_neutral107__front_bust",
        "calibration__v1_cal_neutral107__three_quarter",
        "calibration__v1_cal_neutral107__hair_macro",
        "calibration__v1_cal_aces_lightbg__front_bust",
        "calibration__v1_cal_aces_lightbg__three_quarter",
        "calibration__v1_cal_aces_loftbg__front_bust",
        "calibration__v1_cal_aces_loftbg__three_quarter",
    ]:
        r = by_id.get(exp_id)
        if not r:
            continue
        h = r["roles"].get("hair", {})
        f = r["roles"].get("face", {})
        j = r["roles"].get("jacket", {})
        rs = r["rim_sil"]
        lines.append(
            f"| `{exp_id}` | `{r['camera']}` | {h.get('mean_y')} / {h.get('span')} / {h.get('nb_pct')}% / {h.get('mean_sat')} | "
            f"{f.get('mean_y')} / {f.get('mean_sat')} / {f.get('hue_deg')}° | "
            f"{j.get('mean_y')} / {j.get('span')} / {j.get('nb_pct')}% | "
            f"{rs.get('rim_delta')} / {rs.get('sil_contrast')} | {r['full_clipped_pct']}% |"
        )

    lines += [
        "",
        "## 3. Accessories & Backlit Crystal Clamp Verification",
        "| ID | Cam | Role | Y | P95 | Span | Peak | Sat | Clip% |",
        "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    acc_checks = [
        ("calibration__v1_cal_agx__accessory_head", "crystal"),
        ("calibration__v1_cal_aces__accessory_head", "crystal"),
        ("calibration__v1_cal_neutral107__accessory_head", "crystal"),
        ("calibration__v1_cal_backlit_agx__accessory_head", "crystal"),
        ("calibration__v1_cal_backlit_aces__accessory_head", "crystal"),
        ("calibration__v1_cal_backlit_agx__three_quarter", "crystal"),
        ("calibration__v1_cal_backlit_aces__three_quarter", "crystal"),
        ("calibration__v1_cal_agx__accessory_torso", "metal"),
        ("calibration__v1_cal_aces__accessory_torso", "metal"),
        ("calibration__v1_cal_neutral107__accessory_torso", "metal"),
        ("calibration__v1_cal_agx__full_back", "ribbon"),
        ("calibration__v1_cal_aces__full_back", "ribbon"),
        ("calibration__v1_cal_neutral107__full_back", "ribbon"),
    ]
    for exp_id, role in acc_checks:
        r = by_id.get(exp_id)
        if not r:
            continue
        st = r["roles"].get(role, {})
        lines.append(
            f"| `{exp_id}` | `{r['camera']}` | `{role}` | {st.get('mean_y')} | {st.get('p95')} | {st.get('span')} | "
            f"{st.get('peak')} | {st.get('mean_sat')} | {st.get('clipped_pct')}% |"
        )

    (c_dir / "metrics_calibration.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    sheet_rows = [
        (
            "Row 1 — Tone Mapping & Neutral Exposure Sweep (three_quarter)",
            [
                ("AgX 0.98 (Baseline)", m_dir / "baseline__three_quarter.png"),
                ("Neutral 0.98", m_dir / "color__neutral__three_quarter.png"),
                ("Neutral 1.05", c_dir / "calibration__neutral_exp105__three_quarter.png"),
                ("Neutral 1.07", c_dir / "calibration__neutral_exp107__three_quarter.png"),
                ("Neutral 1.10", c_dir / "calibration__neutral_exp110__three_quarter.png"),
                ("ACES 0.98", m_dir / "color__aces__three_quarter.png"),
            ],
        ),
        (
            "Row 2 — Combined V1 (Raw) vs Calibrated V1 across Tone Mappings (front_bust)",
            [
                ("Baseline (AgX 0.98)", m_dir / "baseline__front_bust.png"),
                ("Combined V1 Raw (AgX)", m_dir / "combined__v1__front_bust.png"),
                ("V1 Calibrated (AgX 0.98)", c_dir / "calibration__v1_cal_agx__front_bust.png"),
                ("V1 Calibrated (ACES 0.98)", c_dir / "calibration__v1_cal_aces__front_bust.png"),
                ("V1 Calibrated (Neutral 1.07)", c_dir / "calibration__v1_cal_neutral107__front_bust.png"),
                ("V1 Cal ACES (Light BG)", c_dir / "calibration__v1_cal_aces_lightbg__front_bust.png"),
            ],
        ),
        (
            "Row 3 — Calibrated V1 Details: Hair Macro, Crystal Backlit Clamp, Metal & Loft BG",
            [
                ("Hair Macro (V1 Raw AgX)", m_dir / "combined__v1__hair_macro.png"),
                ("Hair Macro (V1 Cal ACES)", c_dir / "calibration__v1_cal_aces__hair_macro.png"),
                ("Crystal Backlit Raw (AgX)", m_dir / "accessory__stylized_v1_backlit__accessory_head.png"),
                ("Crystal Backlit Cal (AgX)", c_dir / "calibration__v1_cal_backlit_agx__accessory_head.png"),
                ("Crystal Backlit Cal (ACES)", c_dir / "calibration__v1_cal_backlit_aces__accessory_head.png"),
                ("V1 Cal ACES (Loft BG 3/4)", c_dir / "calibration__v1_cal_aces_loftbg__three_quarter.png"),
            ],
        ),
    ]
    sheet_c = c_dir / "06_calibrated_v2_and_neutral_sweep.png"
    sheet_m = m_dir / "contact_sheets" / "06_calibrated_v2_and_neutral_sweep.png"
    build_contact_sheet(sheet_c, sheet_rows)
    build_contact_sheet(sheet_m, sheet_rows)
    print(f"OK: analyzed {len(results)} captures -> {c_dir / 'metrics_calibration.md'} & {sheet_m}")


if __name__ == "__main__":
    main()
