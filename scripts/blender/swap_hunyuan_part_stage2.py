"""Swap a regenerated Hunyuan3D GLB part cleanly into `neeko_stage2_cel.blend`
and re-export `neeko_stage2_cel.vrm` with weights, 3-toon MToon materials,
decimation, audit JSON, and verification render.

Usage (Blender 5.3 headless):
  "D:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background ^
    --python scripts/blender/swap_hunyuan_part_stage2.py -- ^
    --part OutfitB_Gloves ^
    --input-glb assets/redesign/hunyuan_inputs/replacements/OutfitB_Gloves.glb
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_neeko_stage2_cel import (
    DEFAULT_AUDIT_JSON,
    DEFAULT_OUT_BLEND,
    DEFAULT_OUT_VRM,
    _audit_exported_vrm,
    _normalize_and_limit_weights,
    _render_verification_sheets,
)


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    p = argparse.ArgumentParser(description="Swap a Hunyuan3D GLB part into Stage 2 Cel VRM")
    p.add_argument("--blend", default=str(DEFAULT_OUT_BLEND), help="Input Stage 2 .blend path")
    p.add_argument("--part", required=True, help="Target mesh object name (e.g. OutfitB_Gloves, Core_Hair)")
    p.add_argument("--input-glb", required=True, help="Path to new Hunyuan3D .glb/.gltf")
    p.add_argument("--target-tris", type=int, default=0, help="Optional target triangle budget (0 = match old part)")
    p.add_argument("--keep-new-albedo", action="store_true", help="Keep imported GLB baseColor image on MToon")
    p.add_argument("--output-blend", default=str(DEFAULT_OUT_BLEND))
    p.add_argument("--output-vrm", default=str(DEFAULT_OUT_VRM))
    p.add_argument("--audit-json", default=str(DEFAULT_AUDIT_JSON))
    p.add_argument("--render-dir", default="")
    p.add_argument("--skip-renders", action="store_true")
    return p.parse_args(argv)


def _world_bbox(obj: bpy.types.Object) -> tuple[Vector, Vector, Vector, Vector]:
    mw = obj.matrix_world
    pts = [mw @ Vector(c) for c in obj.bound_box]
    bmin = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    bmax = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    center = 0.5 * (bmin + bmax)
    size = bmax - bmin
    return bmin, bmax, center, size


def _clean_mesh_topology(obj: bpy.types.Object) -> None:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-4)
    degenerate = [f for f in bm.faces if f.calc_area() < 1e-9]
    if degenerate:
        bmesh.ops.delete(bm, geom=degenerate, context="FACES")
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _extract_first_albedo_image(obj: bpy.types.Object) -> bpy.types.Image | None:
    for mat in obj.data.materials:
        if not mat or not mat.use_nodes or not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "TEX_IMAGE" and getattr(node, "image", None) is not None:
                return node.image
    return None


def _import_and_merge_glb(glb_path: Path) -> bpy.types.Object:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    imported = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in imported if o.type == "MESH" and len(o.data.polygons) > 0]
    if not meshes:
        raise RuntimeError(f"No valid meshes imported from {glb_path}")

    for o in imported:
        if o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)

    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    merged = bpy.context.view_layer.objects.active
    assert merged is not None
    return merged


def run_swap(args: argparse.Namespace) -> None:
    blend_path = Path(args.blend).resolve()
    glb_path = Path(args.input_glb).resolve()
    if not blend_path.exists():
        raise FileNotFoundError(f"Stage 2 blend not found: {blend_path}")
    if not glb_path.exists():
        raise FileNotFoundError(f"Input GLB not found: {glb_path}")

    bpy.ops.wm.open_mainfile(filepath=str(blend_path))

    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    old_part = bpy.data.objects.get(args.part)
    if arm is None or old_part is None or old_part.type != "MESH":
        raise RuntimeError(f"Missing armature or target mesh '{args.part}' in {blend_path}")

    old_tris = sum(max(1, len(p.vertices) - 2) for p in old_part.data.polygons)
    old_materials = [m for m in old_part.data.materials if m is not None]
    old_col = old_part.users_collection[0] if old_part.users_collection else bpy.context.scene.collection
    old_visible = not old_part.hide_viewport

    _, _, old_center, old_size = _world_bbox(old_part)
    new_part = _import_and_merge_glb(glb_path)
    _clean_mesh_topology(new_part)
    new_albedo = _extract_first_albedo_image(new_part) if args.keep_new_albedo else None

    _, _, new_center, new_size = _world_bbox(new_part)
    ratios = [
        old_size.x / max(1e-5, new_size.x),
        old_size.y / max(1e-5, new_size.y),
        old_size.z / max(1e-5, new_size.z),
    ]
    uniform_scale = sum(ratios) / 3.0
    new_part.location = old_center - new_center * uniform_scale
    new_part.scale = (uniform_scale, uniform_scale, uniform_scale)
    bpy.ops.object.select_all(action="DESELECT")
    new_part.select_set(True)
    bpy.context.view_layer.objects.active = new_part
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Transfer skinning weights cleanly from old_part -> new_part
    for vg in old_part.vertex_groups:
        if vg.name not in new_part.vertex_groups:
            new_part.vertex_groups.new(name=vg.name)

    dt_mod = new_part.modifiers.new(name="SwapWeightTransfer", type="DATA_TRANSFER")
    dt_mod.object = old_part
    dt_mod.use_vert_data = True
    dt_mod.data_types_verts = {"VGROUP_WEIGHTS"}
    dt_mod.vert_mapping = "POLYINTERP_NEAREST"
    bpy.ops.object.modifier_apply(modifier=dt_mod.name)
    _normalize_and_limit_weights(new_part, limit=4)

    # Decimate to target budget
    budget = args.target_tris if args.target_tris > 0 else old_tris
    cur_tris = sum(max(1, len(p.vertices) - 2) for p in new_part.data.polygons)
    if cur_tris > budget and budget > 200:
        dec = new_part.modifiers.new(name="SwapDecimate", type="DECIMATE")
        dec.ratio = max(0.05, min(1.0, budget / float(cur_tris)))
        bpy.ops.object.modifier_apply(modifier=dec.name)
        _normalize_and_limit_weights(new_part, limit=4)

    # Assign existing cel MToon material(s)
    new_part.data.materials.clear()
    for m in old_materials:
        mat_to_use = m
        if new_albedo is not None and m == old_materials[0]:
            mat_to_use = m.copy()
            mat_to_use.name = f"{m.name}_{args.part}_Swapped"
            if mat_to_use.use_nodes and mat_to_use.node_tree:
                for node in mat_to_use.node_tree.nodes:
                    if node.type == "TEX_IMAGE" and "base" in node.name.lower():
                        node.image = new_albedo
        new_part.data.materials.append(mat_to_use)

    # Parent to armature cleanly
    new_part.parent = arm
    arm_mod = new_part.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm
    for col in list(new_part.users_collection):
        col.objects.unlink(new_part)
    old_col.objects.link(new_part)
    new_part.hide_viewport = not old_visible

    # Replace old mesh object
    old_part_name = old_part.name
    bpy.data.objects.remove(old_part, do_unlink=True)
    new_part.name = old_part_name

    # Collect updated mesh_tris & re-export
    mesh_tris: dict[str, int] = {}
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.parent == arm:
            mesh_tris[obj.name] = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)

    out_blend = Path(args.output_blend).resolve()
    out_vrm = Path(args.output_vrm).resolve()
    audit_json = Path(args.audit_json).resolve()
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    bpy.ops.export_scene.vrm(
        filepath=str(out_vrm),
        export_invisibles=True,
        armature_object_name=arm.name,
        ignore_warning=True,
    )

    audit = _audit_exported_vrm(out_vrm, mesh_tris, arm)
    if not args.skip_renders and args.render_dir:
        turn_sheet, expr_sheet = _render_verification_sheets(Path(args.render_dir).resolve())
        audit["turnaround_sheet"] = str(turn_sheet)
        audit["expressions_sheet"] = str(expr_sheet)

    audit_json.write_text(json.dumps(audit, indent=2), encoding="utf-8")
    print(f"[SwapHunyuanPart] Swapped '{args.part}' ({old_tris} -> {mesh_tris.get(args.part, 0)} tris)")
    print(f"[SwapHunyuanPart] Audit: {json.dumps(audit, indent=2)}")


if __name__ == "__main__":
    run_swap(_parse_args())
