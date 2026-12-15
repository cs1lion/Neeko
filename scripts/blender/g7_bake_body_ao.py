#!/usr/bin/env python3
"""Blender 5.3 headless Ambient Occlusion baker for Neeko Upper/Lower ILM maps.

Imports `neeko_g4_v1_png.vrm` read-only (with G4-repaired ribbon/tail poses and
exact production UVs), keeps all character meshes as ray-trace occluders, and
bakes local-distance Ambient Occlusion (`ShaderNodeAmbientOcclusion` -> `EMIT`)
into 1024x1024 `upper_ao_raw.png` and `lower_ao_raw.png`.

Usage:
  blender --background --python scripts/blender/g7_bake_body_ao.py -- \
    --input assets/derived/neeko_g4_v1/neeko_g4_v1_png.vrm \
    --out-dir assets/derived/neeko_g7_v1/baked
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import bpy


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--size", type=int, default=1024)
    parser.add_argument("--samples", type=int, default=24)
    parser.add_argument("--distance", type=float, default=0.28)
    return parser.parse_args(argv)


def setup_ao_bake_material(
    mat: bpy.types.Material,
    target_image: bpy.types.Image,
    ao_samples: int,
    ao_distance: float,
) -> None:
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = ao_samples
    ao.only_local = True
    ao.inputs["Distance"].default_value = ao_distance

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = target_image
    nt.nodes.active = tex
    tex.select = True

    nt.links.new(ao.outputs["AO"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])


def main() -> None:
    args = parse_args()
    in_path = args.input.resolve()
    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(in_path))

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = args.samples
    scene.cycles.use_adaptive_sampling = True
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.use_clear = False
    scene.render.bake.margin = 16
    scene.render.bake.margin_type = "EXTEND"

    upper_img = bpy.data.images.new("upper_ao_raw", width=args.size, height=args.size, alpha=False)
    lower_img = bpy.data.images.new("lower_ao_raw", width=args.size, height=args.size, alpha=False)
    white_pixels = [1.0] * (args.size * args.size * 4)
    upper_img.pixels.foreach_set(white_pixels)
    lower_img.pixels.foreach_set(white_pixels)

    upper_mats = {
        "Neeko_Body_Upper_SKIN",
        "Neeko_Jacket_Upper",
        "Neeko_Cloth_Dark_Upper",
        "Neeko_Metal_Upper",
    }
    lower_mats = {
        "Neeko_Body_Lower_SKIN",
        "Neeko_Jacket_Lower",
        "Neeko_Cloth_Dark_Lower",
        "Neeko_Metal_Lower",
    }

    for mat in bpy.data.materials:
        base_name = mat.name.split(".")[0]
        if base_name in upper_mats or mat.name in upper_mats:
            setup_ao_bake_material(mat, upper_img, max(8, args.samples // 2), args.distance)
        elif base_name in lower_mats or mat.name in lower_mats:
            setup_ao_bake_material(mat, lower_img, max(8, args.samples // 2), args.distance)

    target_mats = upper_mats | lower_mats
    bake_objs = [
        obj
        for obj in bpy.data.objects
        if obj.type == "MESH"
        and len(obj.data.uv_layers) > 0
        and any(
            slot.material is not None and slot.material.name.split(".")[0] in target_mats
            for slot in obj.material_slots
        )
    ]
    if not bake_objs:
        raise RuntimeError("No target body meshes found for AO baking")

    for obj in bpy.data.objects:
        if obj.type == "MESH":
            obj.hide_render = False
            obj.select_set(False)

    for obj in bake_objs:
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        print(f"[g7_bake_body_ao] Baking AO for {obj.name} ({len(obj.data.polygons)} polys)...")
        bpy.ops.object.bake(type="EMIT")

    upper_out = out_dir / "upper_ao_raw.png"
    lower_out = out_dir / "lower_ao_raw.png"
    upper_img.filepath_raw = str(upper_out)
    upper_img.file_format = "PNG"
    upper_img.save()
    lower_img.filepath_raw = str(lower_out)
    lower_img.file_format = "PNG"
    lower_img.save()
    print(f"[g7_bake_body_ao] Saved {upper_out} & {lower_out}")


if __name__ == "__main__":
    main()
