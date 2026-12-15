#!/usr/bin/env python3
"""Cross-validation analyzer for neeko_g3_composite_v1.vrm under v1_cal (AgX & ACES) + Contact Sheet #07."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ac", SCRIPT_DIR / "analyze-calibration.py")
ac = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(ac)

REPO_ROOT = SCRIPT_DIR.parents[4]
m_dir = REPO_ROOT / "docs/rendering/evidence/anime_material_lab/matrix_v1"
c_dir = REPO_ROOT / "docs/rendering/evidence/anime_material_lab/calibration_v2"
g_dir = REPO_ROOT / "docs/rendering/evidence/anime_material_lab/g3_composite_xval"

mf = json.loads((g_dir / "manifest.json").read_text(encoding="utf-8"))
masks = ac.load_masks(m_dir)

errs = (
    len(mf.get("consoleErrors", [])),
    len(mf.get("exceptions", [])),
    len(mf.get("sceneDiagnostics", {}).get("shader", {}).get("injectionFailures", [])),
)
lines = [
    "# G3 Composite V1 (`neeko_g3_composite_v1.vrm`) Cross-Validation Summary",
    "",
    f"- Captures: **{len(mf['cases'])}** | consoleErrors: **{errs[0]}** | exceptions: **{errs[1]}** | injectionFailures: **{errs[2]}**",
    f"- DrawCalls: `{sorted({x.get('telemetry', {}).get('drawCalls') for x in mf['cases']})}` | Triangles: `{sorted({x.get('telemetry', {}).get('triangles') for x in mf['cases']})}`",
    "",
    "| ID | Cam | Hair Y / NB% / Sat | Jacket Y / Span / NB% | Face Y / Sat | Crystal/Metal/Ribbon | Clip% |",
    "| :--- | :--- | :---: | :---: | :---: | :---: | :---: |",
]

for cap in mf["cases"]:
    eid = cap["id"]
    cam = cap["config"]["camera"]
    rgb = ac.am.load_rgb(g_dir / Path(cap["file"]).name)
    cm = masks[cam]
    h = ac.am.compute_role_stats(rgb, cm["hair"])
    j = ac.am.compute_role_stats(rgb, cm["jacket"])
    f = ac.am.compute_role_stats(rgb, cm["face"])
    cl = round(float((rgb.max(axis=-1) >= 250.0 / 255.0).mean() * 100.0), 4)
    extra = "—"
    if "accessory_head" in eid:
        st = ac.am.compute_role_stats(rgb, cm["crystal"])
        extra = f"Crystal Y={st.get('mean_y')} Peak={st.get('peak')} P95={st.get('p95')}"
    elif "accessory_torso" in eid:
        st = ac.am.compute_role_stats(rgb, cm["metal"])
        extra = f"Metal Y={st.get('mean_y')} P95={st.get('p95')} Span={st.get('span')}"
    elif "full_back" in eid:
        st = ac.am.compute_role_stats(rgb, cm["ribbon"])
        extra = f"Ribbon Y={st.get('mean_y')} Span={st.get('span')} Sat={st.get('mean_sat')}"
    lines.append(
        f"| `{eid}` | `{cam}` | {h.get('mean_y')} / {h.get('nb_pct')}% / {h.get('mean_sat')} | "
        f"{j.get('mean_y')} / {j.get('span')} / {j.get('nb_pct')}% | "
        f"{f.get('mean_y')} / {f.get('mean_sat')} | {extra} | {cl}% |"
    )

md_text = "\n".join(lines) + "\n"
(g_dir / "metrics_g3_xval.md").write_text(md_text, encoding="utf-8")

sheet_rows = [
    (
        "Row 1 — Prod neeko.vrm vs G3 Composite (KTX2 + Defacet) under v1_cal ACES 0.98",
        [
            ("Prod Baseline (AgX)", m_dir / "baseline__three_quarter.png"),
            ("G3 Composite Baseline (AgX)", g_dir / "baseline__three_quarter.png"),
            ("Prod v1_cal ACES (3/4)", c_dir / "calibration__v1_cal_aces__three_quarter.png"),
            ("G3 Comp v1_cal ACES (3/4)", g_dir / "calibration__v1_cal_aces__three_quarter.png"),
        ],
    ),
    (
        "Row 2 — G3 Composite v1_cal ACES Closeups (Front / Hair Macro / Crystal Backlit / Metal)",
        [
            ("G3 Comp v1_cal ACES (Front)", g_dir / "calibration__v1_cal_aces__front_bust.png"),
            ("G3 Comp Hair Macro (ACES)", g_dir / "calibration__v1_cal_aces__hair_macro.png"),
            ("G3 Comp Crystal Backlit (ACES)", g_dir / "calibration__v1_cal_backlit_aces__accessory_head.png"),
            ("G3 Comp Metal Torso (ACES)", g_dir / "calibration__v1_cal_aces__accessory_torso.png"),
        ],
    ),
]
ac.build_contact_sheet(g_dir / "07_g3_composite_xval.png", sheet_rows)
ac.build_contact_sheet(m_dir / "contact_sheets" / "07_g3_composite_xval.png", sheet_rows)
print(md_text)
