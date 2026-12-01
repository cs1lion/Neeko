"""Measure native A-pose arm axis from the prep blend (read-only)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import bpy

BLEND = Path(r"D:/Neeko-project/.cindy-worktrees/route-b-hunyuan/assets/route-b/neeko_route_b_stage1a_prep.blend")
OUT = Path(r"D:/Neeko-project/.cindy-worktrees/route-b-hunyuan/assets/route-b/audit/arm_axis.json")


def main() -> None:
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
    report = {}
    for name in ("OutfitA_Sleeves", "Core_Body", "OutfitB_Gloves"):
        obj = bpy.data.objects.get(name)
        if obj is None:
            continue
        bins = {}
        for vert in obj.data.vertices:
            p = vert.co
            if p.x < 0.12:
                continue
            key = round(p.x * 20) / 20
            entry = bins.setdefault(key, [0, 0.0, 0.0, 0.0])
            entry[0] += 1
            entry[1] += p.y
            entry[2] += p.z
        report[name] = [
            {
                "x": x,
                "count": data[0],
                "y": round(data[1] / data[0], 4),
                "z": round(data[2] / data[0], 4),
            }
            for x, data in sorted(bins.items())
            if data[0] >= 6
        ]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: v[:14] for k, v in report.items()}, indent=1))


if __name__ == "__main__":
    main()