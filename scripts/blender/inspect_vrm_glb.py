"""Inspect a VRM 1.0 / GLB binary file and print structural metrics."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path


def read_glb_json(path: Path) -> dict:
    with path.open("rb") as f:
        magic, version, total_length = struct.unpack("<III", f.read(12))
        if magic != 0x46546C67:
            raise ValueError(f"Invalid GLB magic: {hex(magic)}")
        chunk_len, chunk_type = struct.unpack("<II", f.read(8))
        if chunk_type != 0x4E4F534A:
            raise ValueError(f"Expected JSON chunk, got {hex(chunk_type)}")
        return json.loads(f.read(chunk_len).decode("utf-8"))


def inspect_vrm(path_str: str) -> None:
    path = Path(path_str)
    size_bytes = path.stat().st_size
    gltf = read_glb_json(path)

    print(f"=== VRM GLB Inspection: {path} ===")
    print(f"File size: {size_bytes} bytes ({size_bytes / (1024 * 1024):.2f} MB)")
    print(f"Asset: {gltf.get('asset')}")
    print(f"ExtensionsUsed: {gltf.get('extensionsUsed', [])}")

    accessors = gltf.get("accessors", [])
    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    materials = gltf.get("materials", [])
    textures = gltf.get("textures", [])
    images = gltf.get("images", [])

    print(f"\nCounts: nodes={len(nodes)}, meshes={len(meshes)}, materials={len(materials)}, textures={len(textures)}, images={len(images)}")

    print("\n--- Key Nodes (mesh / accessory / head / chest / hips) ---")
    for idx, node in enumerate(nodes):
        name = node.get("name", "")
        has_mesh = "mesh" in node
        is_key = has_mesh or any(
            k in name
            for k in (
                "Maid",
                "Accessory",
                "Body",
                "Face",
                "Hair",
                "J_Bip_C_Head",
                "J_Bip_C_UpperChest",
                "J_Bip_C_Chest",
                "J_Bip_C_Hips",
                "VFX",
                "Blush",
            )
        )
        if is_key:
            print(
                f"  node[{idx:3d}] {name!r:28s} mesh={node.get('mesh')} "
                f"trans={node.get('translation')} children={len(node.get('children', []))}"
            )

    print("\n--- Meshes & Triangles ---")
    total_tris = 0
    for mi, mesh in enumerate(meshes):
        m_tris = 0
        mat_indices = []
        morph_count = 0
        pos_bounds = None
        for prim in mesh.get("primitives", []):
            idx_acc = prim.get("indices")
            if idx_acc is not None:
                m_tris += accessors[idx_acc]["count"] // 3
            else:
                pos_acc = prim["attributes"]["POSITION"]
                m_tris += accessors[pos_acc]["count"] // 3
            mat_indices.append(prim.get("material"))
            morph_count = max(morph_count, len(prim.get("targets", [])))
            pos_acc_obj = accessors[prim["attributes"]["POSITION"]]
            if "min" in pos_acc_obj and "max" in pos_acc_obj:
                if pos_bounds is None:
                    pos_bounds = [list(pos_acc_obj["min"]), list(pos_acc_obj["max"])]
                else:
                    for axis in range(3):
                        pos_bounds[0][axis] = min(pos_bounds[0][axis], pos_acc_obj["min"][axis])
                        pos_bounds[1][axis] = max(pos_bounds[1][axis], pos_acc_obj["max"][axis])
        total_tris += m_tris
        print(
            f"  mesh[{mi:2d}] {mesh.get('name', ''):28s} prims={len(mesh.get('primitives', [])):2d} "
            f"tris={m_tris:6d} morphs={morph_count:2d} mats={mat_indices} bounds={pos_bounds}"
        )
    print(f"Total mesh triangles: {total_tris}")

    print("\n--- Materials & MToon ---")
    for i, mat in enumerate(materials):
        mtoon = mat.get("extensions", {}).get("VRMC_materials_mtoon", {})
        pbr = mat.get("pbrMetallicRoughness", {})
        print(
            f"  mat[{i:2d}] {mat.get('name', ''):32s} alpha={mat.get('alphaMode', 'OPAQUE'):6s} "
            f"emissive={mat.get('emissiveFactor')} baseCol={pbr.get('baseColorFactor')} "
            f"outline=({mtoon.get('outlineWidthMode')}, {mtoon.get('outlineWidthFactor')}) "
            f"shadeCol={mtoon.get('shadeColorFactor')} shift={mtoon.get('shadingShiftFactor')} "
            f"toony={mtoon.get('shadingToonyFactor')} gi={mtoon.get('giEqualizationFactor')} "
            f"matcap={bool(mtoon.get('matcapTexture'))} emissiveTex={bool(mat.get('emissiveTexture'))}"
        )

    vrmc = gltf.get("extensions", {}).get("VRMC_vrm", {})
    if vrmc:
        print(f"\n--- VRMC_vrm (specVersion={vrmc.get('specVersion')}) ---")
        print(f"  meta.name: {vrmc.get('meta', {}).get('name')!r}")
        human_bones = vrmc.get("humanoid", {}).get("humanBones", {})
        print(f"  humanBones ({len(human_bones)}): {list(human_bones.keys())}")
        presets = vrmc.get("expressions", {}).get("preset", {})
        customs = vrmc.get("expressions", {}).get("custom", {})
        print(f"  preset expressions ({len(presets)}): {list(presets.keys())}")
        print(f"  custom expressions ({len(customs)}): {list(customs.keys())}")
    else:
        print("\nWARNING: No VRMC_vrm extension found! Legacy VRM 0.x?")
        if "VRM" in gltf.get("extensions", {}):
            print("  Found legacy VRM 0.x extension")

    sb = gltf.get("extensions", {}).get("VRMC_springBone", {})
    if sb:
        print(
            f"\n--- VRMC_springBone ---\n  colliders={len(sb.get('colliders', []))}, "
            f"colliderGroups={len(sb.get('colliderGroups', []))}, springs={len(sb.get('springs', []))}"
        )
        for sp in sb.get("springs", []):
            print(f"    spring: {sp.get('name')!r} joints={len(sp.get('joints', []))} cgroups={sp.get('colliderGroups', [])}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python inspect_vrm_glb.py <path-to-vrm>")
        sys.exit(1)
    inspect_vrm(sys.argv[1])
