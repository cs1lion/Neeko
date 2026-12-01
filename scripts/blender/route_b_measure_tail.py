"""Measure the source Hunyuan tail centreline and radius profile.

Tail shape/thickness was previously invented by hand. This probes the real
part_3 mesh so TAIL_CONTROLS and the radius curve can come from measurements.

Usage:
    blender --background --python scripts/blender/route_b_measure_tail.py -- \
        --input D:/Neeko-project/assets/redesign/hunyuan_studio/outfitA_preseg.glb
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--part", default="part_3")
    p.add_argument("--output", default="")
    return p.parse_args(argv)


def largest_island(obj: bpy.types.Object) -> list[int]:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    seen = [False] * len(bm.verts)
    best: list[int] = []
    for seed in bm.verts:
        if seen[seed.index]:
            continue
        stack = [seed]
        seen[seed.index] = True
        comp: list[int] = []
        while stack:
            v = stack.pop()
            comp.append(v.index)
            for e in v.link_edges:
                other = e.other_vert(v)
                if not seen[other.index]:
                    seen[other.index] = True
                    stack.append(other)
        if len(comp) > len(best):
            best = comp
    bm.free()
    return best


def main() -> None:
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(Path(args.input).resolve()))
    obj = bpy.data.objects.get(args.part)
    if obj is None:
        raise RuntimeError(f"{args.part} not found; have {[o.name for o in bpy.data.objects if o.type == 'MESH'][:20]}")

    verts = np.array([[v.co.x, v.co.y, v.co.z] for v in obj.data.vertices], dtype=np.float64)
    print(f"{args.part}: {len(verts)} verts, bbox min={verts.min(axis=0).round(4)} max={verts.max(axis=0).round(4)}")

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    seen = [False] * len(bm.verts)
    islands: list[list[int]] = []
    for seed in bm.verts:
        if seen[seed.index]:
            continue
        stack = [seed]
        seen[seed.index] = True
        comp: list[int] = []
        while stack:
            v = stack.pop()
            comp.append(v.index)
            for e in v.link_edges:
                other = e.other_vert(v)
                if not seen[other.index]:
                    seen[other.index] = True
                    stack.append(other)
        islands.append(comp)
    bm.free()
    islands.sort(key=len, reverse=True)
    print("top islands:", [len(c) for c in islands[:6]])

    # The source tail mesh contains an unwanted fork. Measure ONLY the largest
    # island, otherwise the centreline jumps between branches and the rebuilt
    # tail folds back on itself.
    main = islands[0]
    pts = verts[np.array(main)]
    print(f"largest island: {len(pts)} of {len(verts)} verts")

    # Walk the skeleton of the tube by following the point that is both near the
    # current cursor and far from the start, which traces the long axis reliably.
    start_pt = pts[np.argmax(np.linalg.norm(pts - pts.mean(axis=0), axis=1))]
    cursor = start_pt
    visited = np.zeros(len(pts), dtype=bool)
    path = [cursor]
    for _ in range(220):
        d = np.linalg.norm(pts - cursor, axis=1)
        step = 0.020
        cand = np.where((d > step * 0.55) & (d < step * 1.9) & ~visited)[0]
        if len(cand) == 0:
            cand = np.where((d > step * 0.4) & (d < step * 2.6) & ~visited)[0]
        if len(cand) == 0:
            break
        # Prefer continuing the current direction instead of doubling back.
        if len(path) > 2:
            direction = path[-1] - path[-2]
            direction = direction / max(1e-9, np.linalg.norm(direction))
            forward = (pts[cand] - cursor) @ direction
            score = np.linalg.norm(pts[cand] - cursor, axis=1) - 0.03 * forward
        else:
            score = np.linalg.norm(pts[cand] - cursor, axis=1)
        nxt = cand[int(np.argmin(score))]
        visited[nxt] = True
        path.append(pts[nxt])
    path = np.array(path)
    seg = np.linalg.norm(np.diff(path, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])

    n = 20
    ts = np.linspace(0.0, 1.0, n)
    centre = np.zeros((n, 3))
    for i, t in enumerate(ts):
        target = t * cum[-1]
        j = int(np.searchsorted(cum, target)) - 1
        j = max(0, min(len(path) - 2, j))
        f = (target - cum[j]) / max(1e-9, cum[j + 1] - cum[j])
        centre[i] = path[j] * (1 - f) + path[j + 1] * f

    # Orient the walk so index 0 is the root (closest to the body centre).
    body = np.array([0.0, 0.0, 0.55])
    if np.linalg.norm(centre[0] - body) > np.linalg.norm(centre[-1] - body):
        centre = centre[::-1]

    rows = []
    for i in range(n):
        c = centre[i]
        ahead = centre[min(n - 1, i + 1)]
        behind = centre[max(0, i - 1)]
        tangent = ahead - behind
        tangent = tangent / max(1e-9, np.linalg.norm(tangent))
        d = np.linalg.norm(pts - c, axis=1)
        near = pts[d < 0.045]
        if len(near) < 8:
            near = pts[np.argsort(d)[:40]]
        rel = near - c
        # Perpendicular radius in the local frame: a global axis fit inflates
        # the radius wherever the tail curves.
        perp = rel - np.outer(rel @ tangent, tangent)
        r = np.linalg.norm(perp, axis=1)
        rows.append({
            "s": round(float(i / (n - 1)), 3),
            "centre": [round(float(v), 4) for v in c],
            "r_p50": round(float(np.percentile(r, 50)), 4),
            "r_p90": round(float(np.percentile(r, 90)), 4),
        })

    report = {
        "part": args.part,
        "bbox_min": [round(float(v), 4) for v in pts.min(axis=0)],
        "bbox_max": [round(float(v), 4) for v in pts.max(axis=0)],
        "arc_length": round(float(cum[-1]), 4),
        "profile": rows,
    }
    print(json.dumps(rows, indent=1))
    if args.output:
        out = Path(args.output)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"saved {out}")


if __name__ == "__main__":
    main()
