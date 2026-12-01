"""Inspect any Hunyuan 3D / external GLB, GLTF, FBX, OBJ, or VRM asset in Blender 5.3.0
and render a 5-panel EEVEE studio contact sheet (Front, 3/4, Side, Back, Bust Close-up).

Usage:
    "D:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --python \
        d:/Neeko-project/scripts/blender/inspect_hunyuan_asset.py -- \
        --input d:/Neeko-project/assets/redesign/hunyuan_test/outfitA_v6_50k.glb \
        --name outfitA_v6_50k
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Vector


RENDER_DIR_DEFAULT = Path(r"d:\Neeko-project\assets\redesign\renders")

# Minimal 5x7 uppercase bitmap font for clean contact sheet panel headers
_FONT_5X7: dict[str, list[str]] = {
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
    "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
}


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Inspect and render a 3D asset in Blender 5.3.")
    parser.add_argument("--input", required=True, help="Path to .glb/.gltf/.fbx/.obj/.vrm asset.")
    parser.add_argument("--name", default=None, help="Output suffix name (defaults to input stem).")
    parser.add_argument("--out-dir", default=str(RENDER_DIR_DEFAULT), help="Directory for rendered PNG + JSON.")
    parser.add_argument("--panel-width", type=int, default=520, help="Per-panel render width.")
    parser.add_argument("--panel-height", type=int, default=780, help="Per-panel render height.")
    parser.add_argument("--yaw-offset", type=float, default=0.0, help="Extra Z rotation (deg) to align Front to -Y.")
    parser.add_argument("--no-render", action="store_true", help="Skip EEVEE rendering, run structural audit only.")
    parser.add_argument("--wireframe-overlay", action="store_true", help="Also render a wireframe+clay check strip.")
    return parser.parse_args(argv)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_asset(path: Path) -> float:
    t0 = time.perf_counter()
    ext = path.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(path))
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path), automatic_bone_orientation=False)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path))
    elif ext == ".vrm":
        bpy.ops.import_scene.vrm(filepath=str(path))
    else:
        raise ValueError(f"Unsupported asset format: {ext}")
    return time.perf_counter() - t0


def count_loose_islands(mesh: bpy.types.Mesh) -> int:
    """Fast BFS count of connected vertex islands using bmesh."""
    if len(mesh.vertices) == 0:
        return 0
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    visited = [False] * len(bm.verts)
    islands = 0
    for v in bm.verts:
        if visited[v.index]:
            continue
        islands += 1
        stack = [v]
        visited[v.index] = True
        while stack:
            cur = stack.pop()
            for e in cur.link_edges:
                ov = e.other_vert(cur)
                if not visited[ov.index]:
                    visited[ov.index] = True
                    stack.append(ov)
    bm.free()
    return islands


def inspect_uv_coverage(mesh: bpy.types.Mesh) -> dict[str, Any]:
    layers = [uv.name for uv in mesh.uv_layers]
    if not layers or len(mesh.polygons) == 0:
        return {
            "uv_layers": layers,
            "uv_valid_poly_ratio": 0.0,
            "uv_in_01_ratio": 0.0,
            "uv_bounds": None,
            "uv_total_area": 0.0,
        }

    uv_data = mesh.uv_layers.active.data
    n_loops = len(mesh.loops)
    coords = np.empty(n_loops * 2, dtype=np.float32)
    uv_data.foreach_get("uv", coords)
    uv = coords.reshape((-1, 2))

    min_u, min_v = float(uv[:, 0].min()), float(uv[:, 1].min())
    max_u, max_v = float(uv[:, 0].max()), float(uv[:, 1].max())
    in_01 = float(np.mean((uv[:, 0] >= -0.001) & (uv[:, 0] <= 1.001) & (uv[:, 1] >= -0.001) & (uv[:, 1] <= 1.001)))

    # Fast vectorized UV area computation (supports 1M+ poly meshes in <0.2s)
    n_polys = len(mesh.polygons)
    loop_totals = np.empty(n_polys, dtype=np.int32)
    loop_starts = np.empty(n_polys, dtype=np.int32)
    mesh.polygons.foreach_get("loop_total", loop_totals)
    mesh.polygons.foreach_get("loop_start", loop_starts)

    valid_polys = 0
    total_uv_area = 0.0

    # Triangles (fast vectorized)
    tri_mask = loop_totals == 3
    if np.any(tri_mask):
        s = loop_starts[tri_mask]
        p0, p1, p2 = uv[s], uv[s + 1], uv[s + 2]
        areas = 0.5 * np.abs((p1[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]) - (p2[:, 0] - p0[:, 0]) * (p1[:, 1] - p0[:, 1]))
        valid_polys += int(np.sum(areas > 1e-10))
        total_uv_area += float(np.sum(areas))

    # Quads (fast vectorized)
    quad_mask = loop_totals == 4
    if np.any(quad_mask):
        s = loop_starts[quad_mask]
        p0, p1, p2, p3 = uv[s], uv[s + 1], uv[s + 2], uv[s + 3]
        a1 = 0.5 * np.abs((p1[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]) - (p2[:, 0] - p0[:, 0]) * (p1[:, 1] - p0[:, 1]))
        a2 = 0.5 * np.abs((p2[:, 0] - p0[:, 0]) * (p3[:, 1] - p0[:, 1]) - (p3[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]))
        areas = a1 + a2
        valid_polys += int(np.sum(areas > 1e-10))
        total_uv_area += float(np.sum(areas))

    # Ngons (rare fallback)
    ngon_indices = np.nonzero(loop_totals > 4)[0]
    for idx in ngon_indices:
        st = int(loop_starts[idx])
        cnt = int(loop_totals[idx])
        pts = uv[st : st + cnt]
        x, y = pts[:, 0], pts[:, 1]
        area = 0.5 * abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))
        if area > 1e-10:
            valid_polys += 1
            total_uv_area += area

    return {
        "uv_layers": layers,
        "uv_valid_poly_ratio": round(valid_polys / len(mesh.polygons), 4),
        "uv_in_01_ratio": round(in_01, 4),
        "uv_bounds": [round(min_u, 4), round(min_v, 4), round(max_u, 4), round(max_v, 4)],
        "uv_total_area": round(total_uv_area, 4),
    }


def analyze_image_stats(img: bpy.types.Image, is_color: bool) -> dict[str, Any]:
    w, h = img.size[0], img.size[1]
    info: dict[str, Any] = {
        "name": img.name,
        "width": w,
        "height": h,
        "resolution_tier": (
            "8K+" if max(w, h) >= 7680 else
            "4K" if max(w, h) >= 3840 else
            "2K" if max(w, h) >= 1920 else
            "1K" if max(w, h) >= 960 else
            f"{w}x{h}"
        ),
        "channels": img.channels,
        "colorspace": img.colorspace_settings.name,
        "packed": img.packed_file is not None,
        "filepath": img.filepath,
    }
    if w > 0 and h > 0 and is_color:
        try:
            # Stride-sample pixels to keep 4K/8K analysis under 0.15s
            pix = np.empty(w * h * img.channels, dtype=np.float32)
            img.pixels.foreach_get(pix)
            pix = pix.reshape((-1, img.channels))
            step = max(1, pix.shape[0] // 65536)
            sample = pix[::step]
            rgb = sample[:, :3]
            if img.channels >= 4:
                mask = sample[:, 3] > 0.1
                if np.any(mask):
                    rgb = rgb[mask]
            # Exclude near-pure black UV padding pixels (< 0.005)
            non_pad = np.max(rgb, axis=1) > 0.005
            if np.any(non_pad):
                rgb = rgb[non_pad]
            lum = 0.2126 * rgb[:, 0] + 0.7152 * rgb[:, 1] + 0.0722 * rgb[:, 2]
            p05, p50, p95 = np.percentile(lum, [5, 50, 95])
            very_dark = float(np.mean(lum < 0.06))
            clipped_hi = float(np.mean(lum > 0.96))
            info["albedo_luminance"] = {
                "p05": round(float(p05), 3),
                "median": round(float(p50), 3),
                "p95": round(float(p95), 3),
                "very_dark_ratio": round(very_dark, 4),
                "clipped_hi_ratio": round(clipped_hi, 4),
            }
        except Exception as exc:
            info["albedo_luminance_error"] = str(exc)
    return info


def world_aabb(objects: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    found = False
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mw = eval_obj.matrix_world
        for corner in eval_obj.bound_box:
            wc = mw @ Vector(corner)
            mins.x = min(mins.x, wc.x)
            mins.y = min(mins.y, wc.y)
            mins.z = min(mins.z, wc.z)
            maxs.x = max(maxs.x, wc.x)
            maxs.y = max(maxs.y, wc.y)
            maxs.z = max(maxs.z, wc.z)
            found = True
    if not found:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    return mins, maxs


def inspect_scene(input_path: Path, import_sec: float) -> dict[str, Any]:
    bpy.context.view_layer.update()
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    arm_objs = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    other_objs = [o for o in bpy.data.objects if o.type not in ("MESH", "ARMATURE")]

    total_verts = 0
    total_polys = 0
    total_tris = 0
    total_quads = 0
    total_ngons = 0
    total_eval_tris = 0

    mesh_reports: list[dict[str, Any]] = []
    for obj in sorted(mesh_objs, key=lambda o: o.name):
        me = obj.data
        n_verts = len(me.vertices)
        n_polys = len(me.polygons)
        poly_sizes = Counter(p.loop_total for p in me.polygons)
        n_tris = poly_sizes.get(3, 0)
        n_quads = poly_sizes.get(4, 0)
        n_ngons = sum(cnt for sz, cnt in poly_sizes.items() if sz > 4)
        eval_tris = sum(max(1, p.loop_total - 2) for p in me.polygons)
        quad_ratio = round(n_quads / n_polys, 4) if n_polys else 0.0
        smooth_polys = sum(1 for p in me.polygons if p.use_smooth)
        smooth_ratio = round(smooth_polys / n_polys, 4) if n_polys else 0.0

        total_verts += n_verts
        total_polys += n_polys
        total_tris += n_tris
        total_quads += n_quads
        total_ngons += n_ngons
        total_eval_tris += eval_tris

        omin, omax = world_aabb([obj])
        osize = omax - omin
        sk_names = [kb.name for kb in me.shape_keys.key_blocks] if me.shape_keys else []
        vg_names = [vg.name for vg in obj.vertex_groups]
        mat_names = [m.name if m else None for m in me.materials]

        uv_info = inspect_uv_coverage(me)
        islands = count_loose_islands(me)

        mesh_reports.append({
            "name": obj.name,
            "parent": obj.parent.name if obj.parent else None,
            "verts": n_verts,
            "polys": n_polys,
            "tris": n_tris,
            "quads": n_quads,
            "ngons": n_ngons,
            "eval_tris": eval_tris,
            "quad_ratio": quad_ratio,
            "smooth_ratio": smooth_ratio,
            "loose_islands": islands,
            "materials": mat_names,
            "shape_key_count": len(sk_names),
            "vertex_group_count": len(vg_names),
            "bbox_min": [round(omin.x, 4), round(omin.y, 4), round(omin.z, 4)],
            "bbox_max": [round(omax.x, 4), round(omax.y, 4), round(omax.z, 4)],
            "bbox_size": [round(osize.x, 4), round(osize.y, 4), round(osize.z, 4)],
            **uv_info,
        })

    # Materials & texture links
    color_image_names: set[str] = set()
    mat_reports: list[dict[str, Any]] = []
    for mat in bpy.data.materials:
        nt = mat.node_tree
        m_info: dict[str, Any] = {
            "name": mat.name,
            "has_node_tree": nt is not None,
            "blend_method": getattr(mat, "blend_method", None),
            "textures": {},
        }
        if nt:
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf:
                m_info["metallic"] = round(float(bsdf.inputs["Metallic"].default_value), 3)
                m_info["roughness"] = round(float(bsdf.inputs["Roughness"].default_value), 3)
            for link in nt.links:
                if link.from_node.type == "TEX_IMAGE" and link.from_node.image:
                    img = link.from_node.image
                    sock_name = f"{link.to_node.name}.{link.to_socket.name}"
                    m_info["textures"][sock_name] = {
                        "image": img.name,
                        "size": [img.size[0], img.size[1]],
                        "colorspace": img.colorspace_settings.name,
                    }
                    if "Base Color" in link.to_socket.name or "Color" == link.to_socket.name:
                        color_image_names.add(img.name)
            # Also trace image textures feeding via Mix/SeparateColor/NormalMap
            for node in nt.nodes:
                if node.type == "TEX_IMAGE" and node.image:
                    if not any(v["image"] == node.image.name for v in m_info["textures"].values()):
                        m_info["textures"][f"node:{node.name}"] = {
                            "image": node.image.name,
                            "size": [node.image.size[0], node.image.size[1]],
                            "colorspace": node.image.colorspace_settings.name,
                        }
                        if node.image.colorspace_settings.name == "sRGB":
                            color_image_names.add(node.image.name)
        mat_reports.append(m_info)

    img_reports = [
        analyze_image_stats(img, img.name in color_image_names or img.colorspace_settings.name == "sRGB")
        for img in bpy.data.images
        if img.type == "IMAGE" and not img.name.startswith("Render Result")
    ]

    # Armature & animation summary
    arm_reports: list[dict[str, Any]] = []
    for arm in arm_objs:
        bones = [b.name for b in arm.data.bones]
        arm_reports.append({
            "name": arm.name,
            "bone_count": len(bones),
            "sample_bones": bones[:25],
        })

    gmin, gmax = world_aabb(mesh_objs)
    gsize = gmax - gmin
    overall_quad_ratio = round(total_quads / total_polys, 4) if total_polys else 0.0

    # Symmetry & orientation quick check (compare X spread vs Y spread)
    report: dict[str, Any] = {
        "file": str(input_path),
        "file_size_bytes": input_path.stat().st_size,
        "file_size_mb": round(input_path.stat().st_size / (1024 * 1024), 2),
        "import_seconds": round(import_sec, 3),
        "object_counts": {
            "meshes": len(mesh_objs),
            "armatures": len(arm_objs),
            "others": [(o.name, o.type) for o in other_objs],
        },
        "geometry_totals": {
            "verts": total_verts,
            "polys": total_polys,
            "tris": total_tris,
            "quads": total_quads,
            "ngons": total_ngons,
            "eval_tris": total_eval_tris,
            "quad_ratio": overall_quad_ratio,
        },
        "world_bbox": {
            "min": [round(gmin.x, 4), round(gmin.y, 4), round(gmin.z, 4)],
            "max": [round(gmax.x, 4), round(gmax.y, 4), round(gmax.z, 4)],
            "size": [round(gsize.x, 4), round(gsize.y, 4), round(gsize.z, 4)],
            "width_to_height": round(gsize.x / max(1e-5, gsize.z), 3),
            "depth_to_height": round(gsize.y / max(1e-5, gsize.z), 3),
        },
        "armatures": arm_reports,
        "action_count": len(bpy.data.actions),
        "materials": mat_reports,
        "images": img_reports,
        "meshes": mesh_reports,
    }
    return report


def print_report(report: dict[str, Any]) -> None:
    print("=" * 78)
    print(f"HUNYUAN ASSET INSPECTION: {report['file']}")
    print(
        f"Size: {report['file_size_mb']} MB ({report['file_size_bytes']:,} bytes) | "
        f"Import: {report['import_seconds']}s"
    )
    gt = report["geometry_totals"]
    oc = report["object_counts"]
    wb = report["world_bbox"]
    print(
        f"Objects: {oc['meshes']} mesh(es), {oc['armatures']} armature(s), "
        f"{len(oc['others'])} other(s) | Actions: {report['action_count']}"
    )
    print(
        f"Topology: {gt['verts']:,} verts | {gt['polys']:,} polys "
        f"(quads={gt['quads']:,}, tris={gt['tris']:,}, ngons={gt['ngons']:,}) | "
        f"quad_ratio={gt['quad_ratio']*100:.1f}% | eval_tris={gt['eval_tris']:,}"
    )
    print(
        f"World BBox: min={wb['min']} max={wb['max']} "
        f"size(W,D,H)={wb['size']} (W/H={wb['width_to_height']}, D/H={wb['depth_to_height']})"
    )

    if report["armatures"]:
        print("\n--- Armatures ---")
        for a in report["armatures"]:
            print(f"  {a['name']}: {a['bone_count']} bones | sample={a['sample_bones'][:12]}")

    print(f"\n--- Meshes ({len(report['meshes'])}) ---")
    for m in report["meshes"]:
        print(
            f"  {m['name']:28s} verts={m['verts']:6d} polys={m['polys']:6d} "
            f"quad={m['quad_ratio']*100:5.1f}% smooth={m['smooth_ratio']*100:5.1f}% eval_tris={m['eval_tris']:6d} "
            f"islands={m['loose_islands']:4d} uv_valid={m['uv_valid_poly_ratio']*100:5.1f}% "
            f"uv_in01={m['uv_in_01_ratio']*100:5.1f}% sk={m['shape_key_count']} vg={m['vertex_group_count']} "
            f"mats={m['materials']}"
        )

    print(f"\n--- Materials ({len(report['materials'])}) ---")
    for mat in report["materials"]:
        tex_desc = ", ".join(
            f"{k}->{v['image']}({v['size'][0]}x{v['size'][1]},{v['colorspace']})"
            for k, v in mat["textures"].items()
        )
        print(
            f"  {mat['name']:28s} metal={mat.get('metallic')} rough={mat.get('roughness')} | {tex_desc}"
        )

    print(f"\n--- Images ({len(report['images'])}) ---")
    for im in report["images"]:
        lum = im.get("albedo_luminance")
        lum_str = (
            f" lum[p05={lum['p05']}, med={lum['median']}, p95={lum['p95']}, dark={lum['very_dark_ratio']*100:.1f}%]"
            if lum
            else ""
        )
        print(
            f"  {im['name']:24s} {im['width']}x{im['height']} ({im['resolution_tier']}) "
            f"ch={im['channels']} cs={im['colorspace']} packed={im['packed']}{lum_str}"
        )
    print("=" * 78)


def _draw_text_on_rgb(buf: np.ndarray, text: str, x0: int, y0: int, scale: int = 2, color=(0.95, 0.96, 1.0)) -> None:
    """Draw simple crisp uppercase bitmap text onto an (H, W, 4) float32 image (top-down row coords)."""
    h, w, _ = buf.shape
    cx = x0
    for ch in text.upper():
        glyph = _FONT_5X7.get(ch, _FONT_5X7[" "])
        for ry, row in enumerate(glyph):
            for rx, bit in enumerate(row):
                if bit == "1":
                    py0 = y0 + ry * scale
                    px0 = cx + rx * scale
                    if 0 <= py0 and py0 + scale <= h and 0 <= px0 and px0 + scale <= w:
                        buf[py0 : py0 + scale, px0 : px0 + scale, 0] = color[0]
                        buf[py0 : py0 + scale, px0 : px0 + scale, 1] = color[1]
                        buf[py0 : py0 + scale, px0 : px0 + scale, 2] = color[2]
                        buf[py0 : py0 + scale, px0 : px0 + scale, 3] = 1.0
        cx += 6 * scale


def compose_contact_sheet(panel_items: list[tuple[str, Path]], out_path: Path) -> None:
    """Stitch equal-sized panel PNGs horizontally with crisp labels using numpy + bpy.data.images."""
    loaded = []
    for label, p in panel_items:
        im = bpy.data.images.load(str(p), check_existing=False)
        iw, ih = im.size
        arr = np.empty(iw * ih * 4, dtype=np.float32)
        im.pixels.foreach_get(arr)
        # Flip vertically so row 0 is top of image while drawing header bar
        arr = arr.reshape((ih, iw, 4))[::-1].copy()
        bpy.data.images.remove(im)
        loaded.append((label, arr))

    ph, pw, _ = loaded[0][1].shape
    header_h = 34
    sep_w = 4
    total_w = pw * len(loaded) + sep_w * (len(loaded) - 1)
    total_h = ph + header_h

    canvas = np.zeros((total_h, total_w, 4), dtype=np.float32)
    canvas[:, :, 0] = 0.10
    canvas[:, :, 1] = 0.11
    canvas[:, :, 2] = 0.16
    canvas[:, :, 3] = 1.0

    for idx, (label, arr) in enumerate(loaded):
        x = idx * (pw + sep_w)
        # Header background slightly lighter
        canvas[0:header_h, x : x + pw, 0:3] = (0.14, 0.16, 0.23)
        _draw_text_on_rgb(canvas, label, x + 14, 10, scale=2, color=(0.94, 0.96, 1.0))
        canvas[header_h : header_h + ph, x : x + pw, :] = arr

    # Flip back to Blender bottom-up layout and save
    out_flat = canvas[::-1].reshape(-1)
    comp = bpy.data.images.new("HunyuanContactSheet", width=total_w, height=total_h, alpha=True)
    comp.colorspace_settings.name = "sRGB"
    comp.pixels.foreach_set(out_flat)
    comp.filepath_raw = str(out_path)
    comp.file_format = "PNG"
    comp.save()
    bpy.data.images.remove(comp)


def render_contact_sheet(
    out_path: Path,
    panel_w: int,
    panel_h: int,
    yaw_offset_deg: float = 0.0,
) -> Path:
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError("No mesh objects found to render.")

    # Optional root yaw offset to normalize facing direction
    if abs(yaw_offset_deg) > 1e-3:
        roots = [o for o in bpy.data.objects if o.parent is None]
        pivot = bpy.data.objects.new("_InspectPivot", None)
        bpy.context.scene.collection.objects.link(pivot)
        for r in roots:
            r.parent = pivot
        pivot.rotation_euler = Euler((0.0, 0.0, math.radians(yaw_offset_deg)), "XYZ")
        bpy.context.view_layer.update()

    gmin, gmax = world_aabb(mesh_objs)
    center = (gmin + gmax) * 0.5
    size = gmax - gmin
    height = max(size.z, 0.1)
    radius_xy = max(size.x, size.y, height * 0.35) * 0.5

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = panel_w
    scene.render.resolution_y = panel_h
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.exposure = 0.15

    # Clean neutral studio world
    world = bpy.data.worlds.new("EvalWorld")
    scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    bg = world.node_tree.nodes.get("Background") if world.node_tree else None
    if bg:
        bg.inputs[0].default_value = (0.20, 0.22, 0.28, 1.0)
        bg.inputs[1].default_value = 0.85

    # Balanced 3-point + soft rear fill studio lighting (shows sculpt + delighted albedo accurately)
    def add_light(name: str, ltype: str, loc: Vector, target: Vector, energy: float, color: tuple[float, float, float], size_val: float = 1.5) -> None:
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "AREA":
            ld.size = size_val
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        direction = (target - loc).normalized()
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    d_light = height * 2.2
    add_light("Eval_Key", "AREA", center + Vector((d_light * 0.7, -d_light * 1.0, height * 0.7)), center, 130.0 * (height ** 2), (1.0, 0.98, 0.96), height * 1.4)
    add_light("Eval_Fill", "AREA", center + Vector((-d_light * 0.9, -d_light * 0.8, height * 0.3)), center, 65.0 * (height ** 2), (0.90, 0.94, 1.0), height * 1.8)
    add_light("Eval_Rim", "AREA", center + Vector((0.0, d_light * 1.1, height * 0.65)), center, 110.0 * (height ** 2), (0.86, 0.92, 1.0), height * 1.4)
    add_light("Eval_BackFill", "AREA", center + Vector((-d_light * 0.6, d_light * 0.95, height * 0.2)), center, 55.0 * (height ** 2), (0.98, 0.97, 1.0), height * 1.6)

    # Clean matte studio ground disc at gmin.z
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=max(height * 0.55, radius_xy * 1.45), depth=height * 0.015, location=(center.x, center.y, gmin.z - height * 0.0075))
    floor = bpy.context.active_object
    floor.name = "Eval_StudioFloor"
    mat_f = bpy.data.materials.new("Eval_Floor_Mat")
    if mat_f.node_tree is None:
        mat_f.use_nodes = True
    bsdf_f = mat_f.node_tree.nodes.get("Principled BSDF") if mat_f.node_tree else None
    if bsdf_f:
        bsdf_f.inputs["Base Color"].default_value = (0.30, 0.32, 0.40, 1.0)
        bsdf_f.inputs["Roughness"].default_value = 0.88
    floor.data.materials.append(mat_f)

    # Camera + Track-To target
    cam_data = bpy.data.cameras.new("EvalCam")
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_height = 24.0
    cam_data.lens = 50.0
    cam_data.clip_start = 0.01
    cam_data.clip_end = 500.0
    cam = bpy.data.objects.new("EvalCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    tgt = bpy.data.objects.new("EvalTarget", None)
    scene.collection.objects.link(tgt)
    cns = cam.constraints.new(type="TRACK_TO")
    cns.target = tgt
    cns.track_axis = "TRACK_NEGATIVE_Z"
    cns.up_axis = "UP_Y"

    # Compute exact vertical/horizontal FOV for VERTICAL sensor fit so full body fills ~84% of frame
    vfov = 2.0 * math.atan(cam_data.sensor_height / (2.0 * 50.0))
    hfov = 2.0 * math.atan(math.tan(vfov * 0.5) * (panel_w / panel_h))
    full_dist = (height * 0.58) / math.tan(vfov * 0.5)
    horiz_dist = (max(size.x, size.y) * 0.60) / math.tan(hfov * 0.5)
    dist = max(full_dist, horiz_dist)

    full_tgt = Vector((center.x, center.y, gmin.z + height * 0.50))
    bust_tgt = Vector((center.x, center.y, gmin.z + height * 0.77))
    bust_vfov = 2.0 * math.atan(cam_data.sensor_height / (2.0 * 65.0))
    bust_dist = (height * 0.23) / math.tan(bust_vfov * 0.5)

    views = [
        ("FRONT", full_tgt + Vector((0.0, -dist, height * 0.02)), full_tgt, 50.0),
        ("3/4", full_tgt + Vector((dist * 0.62, -dist * 0.78, height * 0.05)), full_tgt, 50.0),
        ("SIDE", full_tgt + Vector((dist, 0.0, height * 0.02)), full_tgt, 50.0),
        ("BACK", full_tgt + Vector((0.0, dist, height * 0.02)), full_tgt, 50.0),
        ("BUST CLOSE-UP", bust_tgt + Vector((bust_dist * 0.14, -bust_dist, height * 0.01)), bust_tgt, 65.0),
    ]

    tmp_dir = out_path.parent / f"_tmp_{out_path.stem}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    panel_files: list[tuple[str, Path]] = []

    for idx, (label, cam_loc, tgt_loc, lens) in enumerate(views):
        cam_data.lens = lens
        cam.location = cam_loc
        tgt.location = tgt_loc
        p = tmp_dir / f"panel_{idx}.png"
        scene.render.filepath = str(p)
        bpy.ops.render.render(write_still=True)
        panel_files.append((label, p))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    compose_contact_sheet(panel_files, out_path)

    for _, p in panel_files:
        p.unlink(missing_ok=True)
    try:
        tmp_dir.rmdir()
    except OSError:
        pass
    return out_path


def main() -> None:
    args = parse_args()
    in_path = Path(args.input).resolve()
    if not in_path.exists():
        raise FileNotFoundError(f"Asset not found: {in_path}")

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = args.name or in_path.stem

    clear_scene()
    import_sec = import_asset(in_path)
    report = inspect_scene(in_path, import_sec)
    print_report(report)

    json_path = out_dir / f"hunyuan_eval_{stem}.json"
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[Saved JSON] {json_path}")

    if not args.no_render:
        png_path = out_dir / f"hunyuan_eval_{stem}.png"
        t_r = time.perf_counter()
        render_contact_sheet(png_path, args.panel_width, args.panel_height, args.yaw_offset)
        print(f"[Saved Render] {png_path} ({time.perf_counter() - t_r:.2f}s)")


if __name__ == "__main__":
    main()
