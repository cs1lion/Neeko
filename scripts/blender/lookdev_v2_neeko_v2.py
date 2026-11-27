"""LookDev V2 pipeline for Neeko 2.0 ("Cyber-Cream Game & Code Prodigy").

Applies per docs/ASSET_GUIDE.md:
1. Shape-key-safe Face Normal Transfer via VG_FaceNormalSmooth + DATA_TRANSFER + corner_normals.
2. 5-tier MToon material grading + clearing unintended emissive_factor=(1,1,1).
3. 3-material outline pruning (Face skin w/ nose/mouth mask + primary Tops + primary Bottoms).
4. Procedural Neeko_Blush, Neeko_VFX, NEEKO_POUT, NEEKO_SMIRK & 9 VRM1 custom expressions.
5. Builds & binds 4 Neeko 2.0 accessories via build_neeko_v2_accessories.py.
6. Saves neeko_v2_lookdev.blend, exports neeko.vrm (VRM 1.0), and renders verification views.

Usage (Blender 5.3+):
  blender.exe --background --python scripts/blender/lookdev_v2_neeko_v2.py -- ^
    --input D:/vroidmcp/neeko-v2-work/final/neeko_v2_vroid_raw.vrm ^
    --output-vrm d:/Neeko-project/apps/client/public/models/neeko.vrm ^
    --output-blend d:/Neeko-project/assets/redesign/neeko_v2_lookdev.blend ^
    --render-dir d:/Neeko-project/assets/redesign/renders
"""

from __future__ import annotations

import argparse
import math
import os
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_neeko_v2_accessories import (
    _save_and_pack_image,
    build_all_accessories,
    measure_character_bounds,
)


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Neeko 2.0 LookDev V2 Blender pipeline")
    parser.add_argument("--input", required=True, help="Path to raw VRoid VRM 1.0 file")
    parser.add_argument("--output-vrm", required=True, help="Output runtime VRM 1.0 path")
    parser.add_argument("--output-blend", required=True, help="Output LookDev .blend path")
    parser.add_argument("--render-dir", default="", help="Optional directory for multi-angle verification renders")
    parser.add_argument("--skip-renders", action="store_true", help="Skip rendering verification PNGs")
    return parser.parse_args(argv)


def _clear_scene() -> None:
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.armatures, bpy.data.cameras, bpy.data.lights):
        for item in list(col):
            if item.users == 0:
                col.remove(item)


def _find_core_objects() -> tuple[bpy.types.Object, bpy.types.Object, bpy.types.Object, bpy.types.Object]:
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    if arm is None:
        raise RuntimeError("No Armature found after importing VRM.")

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    face = next((o for o in meshes if "face" in o.name.lower()), None) or next(
        (o for o in meshes if any("face_00_skin" in m.name.lower() for m in o.data.materials if m)),
        None,
    )
    hair = next((o for o in meshes if o != face and "hair" in o.name.lower()), None) or next(
        (o for o in meshes if o != face and any("hair_00_hair" in m.name.lower() for m in o.data.materials if m)),
        None,
    )
    body = next((o for o in meshes if o not in (face, hair) and "body" in o.name.lower()), None) or next(
        (
            o
            for o in meshes
            if o not in (face, hair)
            and any("body_00_skin" in m.name.lower() or "tops" in m.name.lower() for m in o.data.materials if m)
        ),
        None,
    )
    if not all((face, hair, body)):
        raise RuntimeError(f"Could not resolve Face/Hair/Body meshes from {[m.name for m in meshes]}")

    # Ensure deterministic mesh object names for client & shadow pass (single `Body` mesh castShadow)
    old_face_name = face.name
    body.name = "Body"
    face.name = "Face"
    hair.name = "Hair"

    # Re-point any VRM1 expression morph_target_binds if Face object was renamed
    vrm1 = arm.data.vrm_addon_extension.vrm1
    for expr_group in (
        vrm1.expressions.preset.aa,
        vrm1.expressions.preset.ih,
        vrm1.expressions.preset.ou,
        vrm1.expressions.preset.ee,
        vrm1.expressions.preset.oh,
        vrm1.expressions.preset.happy,
        vrm1.expressions.preset.angry,
        vrm1.expressions.preset.sad,
        vrm1.expressions.preset.relaxed,
        vrm1.expressions.preset.surprised,
        vrm1.expressions.preset.neutral,
        vrm1.expressions.preset.blink,
        vrm1.expressions.preset.blink_left,
        vrm1.expressions.preset.blink_right,
    ):
        for b in expr_group.morph_target_binds:
            if b.node.mesh_object_name == old_face_name:
                b.node.mesh_object_name = "Face"

    return arm, body, face, hair


def apply_shape_key_safe_face_normal_transfer(
    armature_obj: bpy.types.Object,
    face_obj: bpy.types.Object,
) -> None:
    """Apply smooth anime face normals via VG_FaceNormalSmooth without touching facial shape keys."""
    mesh = face_obj.data
    skin_mat_indices = {
        idx
        for idx, mat in enumerate(mesh.materials)
        if mat and "face_00_skin" in mat.name.lower()
    }
    if not skin_mat_indices:
        skin_mat_indices = {
            idx
            for idx, mat in enumerate(mesh.materials)
            if mat and "skin" in mat.name.lower()
        }

    skin_vert_indices: set[int] = set()
    for poly in mesh.polygons:
        if poly.material_index in skin_mat_indices:
            for vi in poly.vertices:
                skin_vert_indices.add(vi)

    # Strictly exclude vertices that also belong to non-skin materials (eyes, brow, eyeline, mouth)
    non_skin_vert_indices: set[int] = set()
    for poly in mesh.polygons:
        if poly.material_index not in skin_mat_indices:
            for vi in poly.vertices:
                non_skin_vert_indices.add(vi)

    pure_skin_verts = skin_vert_indices - non_skin_vert_indices
    if not pure_skin_verts:
        print("[FaceNormalTransfer] WARNING: No pure skin vertices found, skipping.")
        return

    skin_coords = [mesh.vertices[vi].co for vi in pure_skin_verts]
    min_x = min(c.x for c in skin_coords)
    max_x = max(c.x for c in skin_coords)
    min_y = min(c.y for c in skin_coords)
    max_y = max(c.y for c in skin_coords)
    min_z = min(c.z for c in skin_coords)
    max_z = max(c.z for c in skin_coords)
    cx = 0.5 * (min_x + max_x)
    cy = 0.5 * (min_y + max_y)
    cz = 0.5 * (min_z + max_z)

    eye_l = armature_obj.data.bones.get("J_Adj_L_FaceEye")
    eye_z = eye_l.head_local.z if eye_l else (min_z + 0.55 * (max_z - min_z))

    vg = face_obj.vertex_groups.get("VG_FaceNormalSmooth") or face_obj.vertex_groups.new(
        name="VG_FaceNormalSmooth"
    )
    vg.remove(list(range(len(mesh.vertices))))

    for vi in pure_skin_verts:
        co = mesh.vertices[vi].co
        # Base weight for forehead & cheeks (0.88)
        w = 0.88
        # Nose bridge preservation (~0.48) so 3/4 view retains playful nose shadow
        if abs(co.x - cx) < 0.013 and (eye_z - 0.032) <= co.z <= (eye_z + 0.008) and co.y < cy:
            w = 0.48
        # Feather jaw/neck seam smoothly to 0.0
        neck_band = min_z + 0.024
        if co.z < neck_band:
            t = max(0.0, (co.z - min_z) / 0.024)
            w *= t
        if co.y > cy + 0.025:
            t_back = max(0.0, 1.0 - (co.y - (cy + 0.025)) / 0.030)
            w *= t_back
        vg.add([vi], w, "REPLACE")

    # Duplicate Face -> tmp_obj and clear shape keys
    tmp_mesh = mesh.copy()
    tmp_obj = bpy.data.objects.new("FaceNormalTransferTmp", tmp_mesh)
    bpy.context.scene.collection.objects.link(tmp_obj)
    tmp_obj.matrix_world = face_obj.matrix_world.copy()
    bpy.context.view_layer.objects.active = tmp_obj
    if tmp_obj.data.shape_keys:
        tmp_obj.shape_key_clear()

    # Smooth ellipsoid FaceNormalProxy fitted to skin bounds
    rx = max(0.05, 0.52 * (max_x - min_x))
    ry = max(0.05, 0.52 * (max_y - min_y))
    rz = max(0.06, 0.52 * (max_z - min_z))
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=24, radius=1.0, location=(cx, cy, cz))
    proxy = bpy.context.active_object
    proxy.name = "FaceNormalProxy"
    proxy.scale = (rx, ry, rz)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for poly in proxy.data.polygons:
        poly.use_smooth = True

    mod = tmp_obj.modifiers.new(name="FaceNormalTransfer", type="DATA_TRANSFER")
    mod.object = proxy
    mod.use_loop_data = True
    mod.data_types_loops = {"CUSTOM_NORMAL"}
    mod.loop_mapping = "POLYINTERP_NEAREST"
    mod.mix_factor = 0.85
    mod.vertex_group = "VG_FaceNormalSmooth"

    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_tmp = tmp_obj.evaluated_get(depsgraph)
    eval_mesh = eval_tmp.to_mesh()
    try:
        normals = [tuple(cn.vector) for cn in eval_mesh.corner_normals]
    finally:
        eval_tmp.to_mesh_clear()

    if len(normals) == len(mesh.loops):
        mesh.normals_split_custom_set(normals)
        print(
            f"[FaceNormalTransfer] Wrote {len(normals)} corner_normals non-destructively "
            f"(preserved {len(mesh.shape_keys.key_blocks) if mesh.shape_keys else 0} shape keys)."
        )
    else:
        print(f"[FaceNormalTransfer] WARNING: loop count mismatch {len(normals)} != {len(mesh.loops)}")

    bpy.data.objects.remove(proxy, do_unlink=True)
    bpy.data.objects.remove(tmp_obj, do_unlink=True)
    if tmp_mesh.users == 0:
        bpy.data.meshes.remove(tmp_mesh)


def _create_hair_angel_ring_matcap() -> bpy.types.Image:
    w, h = 128, 128
    buf = [0.0] * (w * h * 4)
    for y in range(h):
        ny = (y / (h - 1)) * 2.0 - 1.0
        for x in range(w):
            nx = (x / (w - 1)) * 2.0 - 1.0
            r2 = nx * nx + ny * ny
            idx = (y * w + x) * 4
            if r2 > 1.0:
                val = 0.0
            else:
                # Crisp anime angel-ring band around ny in [0.18, 0.44]
                ring = math.exp(-pow((ny - 0.30) / 0.09, 2.0)) * (1.0 - 0.35 * abs(nx))
                # Subtle cyan-mint rim reflection near outer edge
                nz = math.sqrt(max(0.0, 1.0 - r2))
                rim = 0.16 * pow(1.0 - nz, 2.2)
                val = min(1.0, 0.42 * ring + rim)
            buf[idx] = val * 0.78
            buf[idx + 1] = val * 0.94
            buf[idx + 2] = val * 0.98
            buf[idx + 3] = 1.0

    img = bpy.data.images.get("Neeko_Hair_AngelRing_MatCap") or bpy.data.images.new(
        "Neeko_Hair_AngelRing_MatCap", width=w, height=h, alpha=True
    )
    if img.size[0] != w or img.size[1] != h:
        img.scale(w, h)
    img.colorspace_settings.name = "sRGB"
    img.pixels.foreach_set(buf)
    _save_and_pack_image(img, "Neeko_Hair_AngelRing_MatCap.png")
    return img


def _create_face_outline_mask(face_obj: bpy.types.Object) -> bpy.types.Image:
    """Create 256x256 outline mask suppressing nose/mouth back-face outlines while keeping jawline."""
    w, h = 256, 256
    buf = [1.0] * (w * h * 4)

    mesh = face_obj.data
    uv_layer = mesh.uv_layers.active
    skin_mats = {i for i, m in enumerate(mesh.materials) if m and "face_00_skin" in m.name.lower()}

    suppress_uvs: list[tuple[float, float]] = []
    if uv_layer and skin_mats:
        skin_coords = [
            v.co
            for p in mesh.polygons
            if p.material_index in skin_mats
            for vi in p.vertices
            for v in (mesh.vertices[vi],)
        ]
        min_z = min(c.z for c in skin_coords)
        max_z = max(c.z for c in skin_coords)
        min_y = min(c.y for c in skin_coords)
        for poly in mesh.polygons:
            if poly.material_index not in skin_mats:
                continue
            for loop_idx in poly.loop_indices:
                vco = mesh.vertices[mesh.loops[loop_idx].vertex_index].co
                # Front nose & mouth interior zone (exclude outer jawline & chin bottom)
                if (
                    abs(vco.x) < 0.032
                    and vco.y < min_y + 0.048
                    and (min_z + 0.018) < vco.z < (min_z + 0.56 * (max_z - min_z))
                ):
                    uv = uv_layer.data[loop_idx].uv
                    suppress_uvs.append((uv.x % 1.0, uv.y % 1.0))

    # Compute tight UV region (with fallback to standard VRoid Face UV nose/mouth box)
    if suppress_uvs:
        u0 = max(0.28, min(u for u, _ in suppress_uvs) - 0.04)
        u1 = min(0.72, max(u for u, _ in suppress_uvs) + 0.04)
        v0 = max(0.15, min(v for _, v in suppress_uvs) - 0.04)
        v1 = min(0.56, max(v for _, v in suppress_uvs) + 0.04)
    else:
        u0, u1, v0, v1 = 0.31, 0.69, 0.18, 0.53

    uc = 0.5 * (u0 + u1)
    vc = 0.5 * (v0 + v1)
    ru = max(0.05, 0.5 * (u1 - u0))
    rv = max(0.05, 0.5 * (v1 - v0))

    for y in range(h):
        vy = y / (h - 1)
        for x in range(w):
            ux = x / (w - 1)
            du = (ux - uc) / ru
            dv = (vy - vc) / rv
            d = math.sqrt(du * du + dv * dv)
            if d < 1.0:
                # Smoothstep from 0.06 at center to 1.0 at edge
                t = max(0.0, min(1.0, (d - 0.55) / 0.45))
                val = 0.06 + 0.94 * (t * t * (3.0 - 2.0 * t))
            else:
                val = 1.0
            idx = (y * w + x) * 4
            buf[idx] = val
            buf[idx + 1] = val
            buf[idx + 2] = val
            buf[idx + 3] = 1.0

    img = bpy.data.images.get("Neeko_Face_OutlineMask") or bpy.data.images.new(
        "Neeko_Face_OutlineMask", width=w, height=h, alpha=True
    )
    if img.size[0] != w or img.size[1] != h:
        img.scale(w, h)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(buf)
    _save_and_pack_image(img, "Neeko_Face_OutlineMask.png")
    return img


def apply_5_tier_mtoon_and_outline_pruning(face_obj: bpy.types.Object) -> None:
    """Apply 5-tier MToon grading, clear spurious emissives, and prune outlines to 3 materials."""
    hair_matcap = _create_hair_angel_ring_matcap()
    face_outline_mask = _create_face_outline_mask(face_obj)

    # Identify the 3 core silhouette materials for back-face outlines
    outline_face_mat: bpy.types.Material | None = None
    outline_tops_mat: bpy.types.Material | None = None
    outline_bottoms_mat: bpy.types.Material | None = None

    for mat in bpy.data.materials:
        if not mat or not mat.vrm_addon_extension.mtoon1.enabled:
            continue
        lname = mat.name.lower()
        if lname.startswith("mtoon outline"):
            continue
        if "face_00_skin" in lname and outline_face_mat is None:
            outline_face_mat = mat
        elif "01_tops_01" in lname:
            outline_tops_mat = mat
        elif "tops" in lname and outline_tops_mat is None:
            outline_tops_mat = mat
        elif ("bottoms" in lname or "skirt" in lname) and outline_bottoms_mat is None:
            outline_bottoms_mat = mat

    if outline_bottoms_mat is None:
        # Fallback to second Tops material if Bottoms shares a name
        for mat in bpy.data.materials:
            if (
                mat
                and not mat.name.lower().startswith("mtoon outline")
                and mat != outline_tops_mat
                and "tops" in mat.name.lower()
            ):
                outline_bottoms_mat = mat
                break

    outline_set = {m for m in (outline_face_mat, outline_tops_mat, outline_bottoms_mat) if m is not None}
    soft_outline_color = (0.14, 0.11, 0.18)

    for mat in bpy.data.materials:
        if not mat:
            continue
        lname = mat.name.lower()
        if lname.startswith("mtoon outline"):
            continue
        m1 = mat.vrm_addon_extension.mtoon1
        if not m1.enabled:
            continue

        mtoon = m1.extensions.vrmc_materials_mtoon
        # Skip custom accessory/vfx materials managed separately
        if mat.name in ("Neeko_Accessories_MToon", "Accessory_GlassesHiLens_01_MATCAP", "Neeko_Blush_MToon", "Neeko_VFX_MToon"):
            continue

        # Clear unintended emissive_factor=(1,1,1) on non-emissive MToon materials
        m1.emissive_factor = (0.0, 0.0, 0.0)
        m1.extensions.khr_materials_emissive_strength.emissive_strength = 0.0

        # 5-tier grading
        if "face_00_skin" in lname:
            mtoon.shade_color_factor = (0.88, 0.67, 0.65)
            mtoon.shading_shift_factor = -0.10
            mtoon.shading_toony_factor = 0.78
            mtoon.gi_equalization_factor = 0.68
        elif "body_00_skin" in lname:
            mtoon.shade_color_factor = (0.86, 0.64, 0.63)
            mtoon.shading_shift_factor = -0.12
            mtoon.shading_toony_factor = 0.80
            mtoon.gi_equalization_factor = 0.62
        elif "hair" in lname:
            m1.emissive_factor = (0.03, 0.02, 0.03)
            mtoon.shade_color_factor = (0.48, 0.38, 0.50)
            mtoon.shading_shift_factor = -0.14
            mtoon.shading_toony_factor = 0.72
            mtoon.gi_equalization_factor = 0.60
            mtoon.matcap_factor = (0.55, 0.55, 0.55)
            mtoon.matcap_texture.index.source = hair_matcap
        elif any(k in lname for k in ("eyeiris", "eyehighlight", "eyewhite", "facebrow", "faceeyeline")):
            mtoon.shade_color_factor = (0.94, 0.90, 0.92)
            mtoon.shading_shift_factor = 0.60
            mtoon.shading_toony_factor = 0.92
            mtoon.gi_equalization_factor = 0.95
        elif "facemouth" in lname:
            mtoon.shade_color_factor = (0.82, 0.56, 0.56)
            mtoon.shading_shift_factor = 0.45
            mtoon.shading_toony_factor = 0.88
            mtoon.gi_equalization_factor = 0.82
        elif any(k in lname for k in ("tops", "innertop", "bottoms", "skirt", "socks", "shoes", "arm", "cloth")):
            # Crisp matte separates cloth (prevents cream/white washout under AgX + Bloom)
            mtoon.shade_color_factor = (0.54, 0.52, 0.70)
            mtoon.shading_shift_factor = -0.08
            mtoon.shading_toony_factor = 0.84
            mtoon.gi_equalization_factor = 0.74
            mtoon.matcap_factor = (0.18, 0.18, 0.22)

        # 3-material outline pruning
        if mat in outline_set:
            mtoon.outline_width_mode = "worldCoordinates"
            mtoon.outline_color_factor = soft_outline_color
            if mat == outline_face_mat:
                mtoon.outline_width_factor = 0.00055
                mtoon.outline_width_multiply_texture.index.source = face_outline_mask
            elif mat == outline_tops_mat:
                mtoon.outline_width_factor = 0.00072
            else:
                mtoon.outline_width_factor = 0.00065
        else:
            mtoon.outline_width_mode = "none"
            mtoon.outline_width_factor = 0.0

    print(
        f"[LookDevV2] Outlines pruned to {len(outline_set)} materials: "
        f"{[m.name for m in outline_set]}"
    )


def apply_cyan_hair_streaks(armature_obj: bpy.types.Object, hair_obj: bpy.types.Object) -> None:
    """Assign a cyan-mint (#5CE1E6) gradient tip/streak hair material to selected inner-bang,
    side-ponytail, and under-layer hair strand islands (preserving VRoid hair alpha cutouts)."""
    if not hair_obj or hair_obj.type != "MESH" or not hair_obj.data.materials:
        return
    base_mat = hair_obj.data.materials[0]
    if base_mat is None:
        return

    m1_base = base_mat.vrm_addon_extension.mtoon1
    base_tex = m1_base.pbr_metallic_roughness.base_color_texture.index.source
    if base_tex is None or base_tex.size[0] == 0 or base_tex.size[1] == 0:
        return

    w, h = base_tex.size[0], base_tex.size[1]
    src_px = list(base_tex.pixels)
    cyan_px = list(src_px)
    # Paint electric cyan-mint (#5CE1E6 = 0.361, 0.882, 0.902) gradient onto lower hair tips (v < 0.48)
    cr, cg, cb = 0.361, 0.882, 0.902
    for y in range(h):
        v = y / max(1, h - 1)
        if v < 0.48:
            # Smooth blend: 1.0 at tips (v <= 0.22), tapering to 0.0 at v = 0.48
            t = max(0.0, min(1.0, (0.48 - v) / 0.26))
            blend = t * t * (3.0 - 2.0 * t)
            row = y * w
            for x in range(w):
                idx = (row + x) * 4
                a = src_px[idx + 3]
                if a > 0.05:
                    # Keep subtle strand shading contrast while preserving vibrant #5CE1E6 cyan-mint saturation
                    lum = max(0.75, min(1.10, 0.65 + (src_px[idx] + src_px[idx + 1] + src_px[idx + 2]) * 0.9))
                    cyan_px[idx] = src_px[idx] * (1.0 - blend) + (cr * lum) * blend
                    cyan_px[idx + 1] = src_px[idx + 1] * (1.0 - blend) + (cg * lum) * blend
                    cyan_px[idx + 2] = src_px[idx + 2] * (1.0 - blend) + (cb * lum) * blend

    cyan_img = bpy.data.images.get("Neeko_Hair_CyanStreak_Tex") or bpy.data.images.new(
        "Neeko_Hair_CyanStreak_Tex", width=w, height=h, alpha=True
    )
    if cyan_img.size[0] != w or cyan_img.size[1] != h:
        cyan_img.scale(w, h)
    cyan_img.colorspace_settings.name = "sRGB"
    cyan_img.pixels.foreach_set(cyan_px)
    _save_and_pack_image(cyan_img, "Neeko_Hair_CyanStreak_Tex.png")

    cyan_mat = bpy.data.materials.get("N00_000_Hair_CyanAccent_MToon") or base_mat.copy()
    cyan_mat.name = "N00_000_Hair_CyanAccent_MToon"
    cm1 = cyan_mat.vrm_addon_extension.mtoon1
    cm1.pbr_metallic_roughness.base_color_texture.index.source = cyan_img
    cm1.emissive_texture.index.source = cyan_img
    cm1.emissive_factor = (0.02, 0.08, 0.09)
    cm1.extensions.vrmc_materials_mtoon.shade_multiply_texture.index.source = cyan_img
    cm1.extensions.vrmc_materials_mtoon.shade_color_factor = (0.28, 0.62, 0.72)
    cm1.extensions.vrmc_materials_mtoon.outline_width_mode = "none"
    cm1.extensions.vrmc_materials_mtoon.outline_width_factor = 0.0

    if cyan_mat.name not in [m.name for m in hair_obj.data.materials if m]:
        hair_obj.data.materials.append(cyan_mat)
    cyan_slot = [i for i, m in enumerate(hair_obj.data.materials) if m == cyan_mat][0]

    # Prune tiny detached stray curl floating behind right ear (cx < -0.19, cy > 0.13)
    bm_prune = bmesh.new()
    bm_prune.from_mesh(hair_obj.data)
    visited_p = set()
    stray_faces = []
    for f in bm_prune.faces:
        if f.index in visited_p:
            continue
        st = [f]
        comp = []
        visited_p.add(f.index)
        while st:
            cur = st.pop()
            comp.append(cur)
            for v in cur.verts:
                for nf in v.link_faces:
                    if nf.index not in visited_p:
                        visited_p.add(nf.index)
                        st.append(nf)
        pts = [v.co for cf in comp for v in cf.verts]
        cx = sum(p.x for p in pts) / len(pts)
        cy = sum(p.y for p in pts) / len(pts)
        if len(comp) <= 60 and cx < -0.19 and cy > 0.13:
            stray_faces.extend(comp)
    if stray_faces:
        bmesh.ops.delete(bm_prune, geom=stray_faces, context="FACES")
        bm_prune.to_mesh(hair_obj.data)
        hair_obj.data.update()
        print(f"[LookDevV2] Pruned {len(stray_faces)} stray floating hair faces.")
    bm_prune.free()

    # Identify strand islands for cyan streaks:
    # 1) 2 front inner bang strands (near forehead center, slightly inner Y)
    # 2) Side mini-ponytail strands (|x| > 0.125, low Z)
    # 3) Back/side under-layer tips (low Z < 1.18)
    head_b = armature_obj.data.bones.get("J_Bip_C_Head")
    head_y = head_b.head_local.y if head_b else 0.02
    eye_b = armature_obj.data.bones.get("J_Adj_L_FaceEye")
    eye_z = eye_b.head_local.z if eye_b else 1.22

    bm = bmesh.new()
    bm.from_mesh(hair_obj.data)
    visited = set()
    front_candidates = []
    side_tail_candidates = []
    back_inner_candidates = []
    selected_faces: list[int] = []

    for f in bm.faces:
        if f.index in visited:
            continue
        stack = [f]
        comp = []
        visited.add(f.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for v in cur.verts:
                for nf in v.link_faces:
                    if nf.index not in visited:
                        visited.add(nf.index)
                        stack.append(nf)
        if len(comp) < 8:
            continue
        pts = [v.co for cf in comp for v in cf.verts]
        cx = sum(p.x for p in pts) / len(pts)
        cy = sum(p.y for p in pts) / len(pts)
        min_z = min(p.z for p in pts)
        max_z = max(p.z for p in pts)
        # 1. Side mini-ponytail / side-lock low tips (outer side tuft, pick selective inner/lower strands)
        if abs(cx) > 0.115 and min_z < eye_z - 0.03 and max_z < eye_z + 0.14:
            side_tail_candidates.append((min_z, comp))
        # 2. Inner under-layer back/side strands (smaller cy = closer to neck, underneath outer espresso shell!)
        elif cy > head_y - 0.02 and min_z < eye_z - 0.09:
            back_inner_candidates.append((cy, cx, comp))
        # 3. Front bangs candidates (in front of eyes, reaching eye level)
        elif cy < head_y - 0.075 and min_z < eye_z + 0.025 and abs(cx) < 0.055:
            front_candidates.append((abs(cx), comp))

    # Pick up to 2 inner front-bang strands
    front_candidates.sort(key=lambda item: item[0])
    for _dist, comp in front_candidates[:2]:
        selected_faces.extend(cf.index for cf in comp)

    # Pick lowest 4 side-ponytail strands so dark espresso roots/outer strands layer over cyan tips
    side_tail_candidates.sort(key=lambda item: item[0])
    for _mz, comp in side_tail_candidates[:4]:
        selected_faces.extend(cf.index for cf in comp)

    # Pick selective inner-most back strands (every 2nd inner strand, capped at 7) so outer back hair stays espresso-plum!
    back_inner_candidates.sort(key=lambda item: item[0])
    for idx_b, (_cy, _cx, comp) in enumerate(back_inner_candidates[:14]):
        if idx_b % 2 == 0:
            selected_faces.extend(cf.index for cf in comp)

    bm.free()

    for fi in selected_faces:
        hair_obj.data.polygons[fi].material_index = cyan_slot
    hair_obj.data.update()
    print(f"[LookDevV2] Applied cyan-mint hair streaks to {len(selected_faces)} hair faces.")


def ensure_stylized_vfx_and_expressions(
    armature_obj: bpy.types.Object,
    face_obj: bpy.types.Object,
) -> None:
    """Ensure Neeko_Blush, Neeko_VFX, NEEKO_POUT, NEEKO_SMIRK & 9 VRM1 custom expressions exist."""
    vrm1 = armature_obj.data.vrm_addon_extension.vrm1
    existing_custom = {c.custom_name: c for c in vrm1.expressions.custom}

    bounds = measure_character_bounds(armature_obj, face_obj, bpy.data.objects.get("Hair"), bpy.data.objects.get("Body"))
    eye_l = bounds.eye_left
    eye_r = bounds.eye_right
    eye_mid_z = 0.5 * (eye_l.z + eye_r.z)
    head_bone = bounds.head_bone

    # 1. Procedural Neeko_Blush_Tex (128x64) & Neeko_VFX_Atlas (512x512)
    bw, bh = 128, 64
    blush_buf = [0.0] * (bw * bh * 4)
    for y in range(bh):
        vy = y / (bh - 1)
        for x in range(bw):
            ux = x / (bw - 1)
            dx = (ux - 0.5) / 0.42
            dy = (vy - 0.5) / 0.36
            falloff = max(0.0, 1.0 - (dx * dx + dy * dy))
            # Soft diagonal anime blush strokes
            stroke = 0.55 + 0.45 * math.sin((ux * 9.0 + vy * 3.0) * math.pi)
            alpha = min(1.0, pow(falloff, 1.4) * (0.45 + 0.55 * max(0.0, stroke)))
            idx = (y * bw + x) * 4
            blush_buf[idx] = 1.0
            blush_buf[idx + 1] = 0.44
            blush_buf[idx + 2] = 0.56
            blush_buf[idx + 3] = alpha * 0.85

    blush_img = bpy.data.images.get("Neeko_Blush_Tex") or bpy.data.images.new(
        "Neeko_Blush_Tex", width=bw, height=bh, alpha=True
    )
    if blush_img.size[0] != bw or blush_img.size[1] != bh:
        blush_img.scale(bw, bh)
    blush_img.colorspace_settings.name = "sRGB"
    blush_img.pixels.foreach_set(blush_buf)
    _save_and_pack_image(blush_img, "Neeko_Blush_Tex.png")

    mat_blush = bpy.data.materials.get("Neeko_Blush_MToon") or bpy.data.materials.new("Neeko_Blush_MToon")
    mb = mat_blush.vrm_addon_extension.mtoon1
    mb.enabled = True
    mb.alpha_mode = "BLEND"
    mb.pbr_metallic_roughness.base_color_factor = (1.0, 1.0, 1.0, 1.0)
    mb.pbr_metallic_roughness.base_color_texture.index.source = blush_img
    mb.emissive_factor = (0.0, 0.0, 0.0)
    mb.extensions.vrmc_materials_mtoon.shade_color_factor = (0.95, 0.56, 0.60)
    mb.extensions.vrmc_materials_mtoon.shading_shift_factor = 0.5
    mb.extensions.vrmc_materials_mtoon.gi_equalization_factor = 0.95
    mb.extensions.vrmc_materials_mtoon.outline_width_mode = "none"

    # Build Neeko_Blush mesh (hidden inside head at rest, popped forward by NEEKO_BLUSH shape key)
    if bpy.data.objects.get("Neeko_Blush") is None:
        bm_b = bmesh.new()
        uv_b = bm_b.loops.layers.uv.verify()
        cheek_y = bounds.nose_bridge.y + 0.017
        cheek_z = eye_mid_z - 0.032
        for side in (-1.0, 1.0):
            x_in = side * (abs(eye_l.x) * 0.72)
            x_out = side * (abs(eye_l.x) * 1.48)
            y_in = cheek_y
            y_out = cheek_y + 0.012
            pts = (
                [Vector((x_out, y_out, cheek_z - 0.008)), Vector((x_in, y_in, cheek_z - 0.008)),
                 Vector((x_in, y_in, cheek_z + 0.008)), Vector((x_out, y_out, cheek_z + 0.008))]
                if side < 0
                else [Vector((x_in, y_in, cheek_z - 0.008)), Vector((x_out, y_out, cheek_z - 0.008)),
                      Vector((x_out, y_out, cheek_z + 0.008)), Vector((x_in, y_in, cheek_z + 0.008))]
            )
            verts = [bm_b.verts.new(p) for p in pts]
            face_q = bm_b.faces.new(verts)
            uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
            for lp, uv_val in zip(face_q.loops, uvs):
                lp[uv_b].uv = uv_val
        bmesh.ops.recalc_face_normals(bm_b, faces=bm_b.faces)
        m_b = bpy.data.meshes.new("Neeko_Blush_Mesh")
        bm_b.to_mesh(m_b)
        bm_b.free()
        m_b.materials.append(mat_blush)
        obj_b = bpy.data.objects.new("Neeko_Blush", m_b)
        bpy.context.scene.collection.objects.link(obj_b)
        obj_b.parent = armature_obj
        vg = obj_b.vertex_groups.new(name="J_Bip_C_Head")
        vg.add(list(range(len(m_b.vertices))), 1.0, "REPLACE")
        obj_b.modifiers.new(name="Armature", type="ARMATURE").object = armature_obj
        sk_basis = obj_b.shape_key_add(name="Basis", from_mix=False)
        # Hide slightly behind face skin at Basis
        for v in sk_basis.data:
            v.co.y += 0.018
        sk_blush = obj_b.shape_key_add(name="NEEKO_BLUSH", from_mix=False)
        for v in sk_blush.data:
            v.co.y -= 0.023

    # 2. Procedural Neeko_VFX_Atlas (512x512, 3x2 grid tiles)
    vw, vh = 512, 512
    vfx_buf = [0.0] * (vw * vh * 4)

    def _paint_vfx_tile(col: int, row: int, fn) -> None:
        # row 0 = bottom (v: 0..0.5), row 1 = top (v: 0.5..1.0); col in 0,1,2
        x0 = int(col * vw / 3)
        x1 = int((col + 1) * vw / 3)
        y0 = int(row * vh / 2)
        y1 = int((row + 1) * vh / 2)
        for y in range(y0, y1):
            ty = ((y - y0) / max(1, y1 - y0 - 1)) * 2.0 - 1.0
            for x in range(x0, x1):
                tx = ((x - x0) / max(1, x1 - x0 - 1)) * 2.0 - 1.0
                r, g, b, a = fn(tx, ty)
                idx = (y * vw + x) * 4
                vfx_buf[idx] = r
                vfx_buf[idx + 1] = g
                vfx_buf[idx + 2] = b
                vfx_buf[idx + 3] = a

    def _tile_star(tx: float, ty: float) -> tuple[float, float, float, float]:
        # 4-point glowing amber/gold sparkle star
        d = abs(tx) * 0.45 + abs(ty) * 0.45
        cross = min(abs(tx), abs(ty))
        a = 1.0 if (abs(tx) < 0.16 and abs(ty) < 0.85) or (abs(ty) < 0.16 and abs(tx) < 0.85) or (d < 0.42) else 0.0
        if cross < 0.25 and (tx * tx + ty * ty) < 0.72:
            a = max(a, 0.85)
        return (1.0, 0.86, 0.28, a)

    def _tile_dark(tx: float, ty: float) -> tuple[float, float, float, float]:
        r = math.sqrt(tx * tx + ty * ty)
        a = 0.92 if r < 0.86 else 0.0
        return (0.08, 0.06, 0.14, a)

    def _tile_spiral(tx: float, ty: float) -> tuple[float, float, float, float]:
        r = math.sqrt(tx * tx + ty * ty)
        if r > 0.88:
            return (0.0, 0.0, 0.0, 0.0)
        ang = math.atan2(ty, tx)
        s = math.sin(r * 18.0 - ang * 2.0)
        if s > 0.2:
            return (0.16, 0.14, 0.22, 1.0)
        return (0.96, 0.96, 0.98, 0.95)

    def _tile_anger(tx: float, ty: float) -> tuple[float, float, float, float]:
        # Coral-red anime cross-vein `#` arcs in 4 corners
        in_ring = (0.35 < abs(tx) < 0.88 and abs(abs(tx) - abs(ty)) < 0.18) or (
            abs(tx * tx + ty * ty - 0.45) < 0.14 and abs(tx) > 0.22 and abs(ty) > 0.22
        )
        # Simpler 4 curved corners:
        a = 0.0
        for sx in (-1.0, 1.0):
            for sy in (-1.0, 1.0):
                d = math.sqrt((tx - sx * 0.72) ** 2 + (ty - sy * 0.72) ** 2)
                if 0.34 < d < 0.54:
                    a = 1.0
        return (1.0, 0.34, 0.44, a)

    def _tile_question(tx: float, ty: float) -> tuple[float, float, float, float]:
        # Coral-pink `?`
        r_top = math.sqrt(tx * tx + (ty - 0.32) ** 2)
        in_hook = (0.24 < r_top < 0.52 and (ty > 0.25 or tx > 0.0))
        in_stem = (abs(tx) < 0.14 and -0.22 < ty < 0.12)
        in_dot = (math.sqrt(tx * tx + (ty + 0.56) ** 2) < 0.16)
        a = 1.0 if (in_hook or in_stem or in_dot) else 0.0
        return (1.0, 0.46, 0.56, a)

    def _tile_bulb(tx: float, ty: float) -> tuple[float, float, float, float]:
        r_glass = math.sqrt(tx * tx + (ty - 0.18) ** 2)
        in_glass = r_glass < 0.52
        in_base = abs(tx) < 0.22 and -0.58 < ty < -0.22
        if in_glass:
            return (1.0, 0.88, 0.32, 1.0)
        if in_base:
            return (0.45, 0.48, 0.58, 1.0)
        return (0.0, 0.0, 0.0, 0.0)

    _paint_vfx_tile(0, 1, _tile_star)
    _paint_vfx_tile(1, 1, _tile_dark)
    _paint_vfx_tile(2, 1, _tile_spiral)
    _paint_vfx_tile(0, 0, _tile_anger)
    _paint_vfx_tile(1, 0, _tile_question)
    _paint_vfx_tile(2, 0, _tile_bulb)

    vfx_img = bpy.data.images.get("Neeko_VFX_Atlas") or bpy.data.images.new(
        "Neeko_VFX_Atlas", width=vw, height=vh, alpha=True
    )
    if vfx_img.size[0] != vw or vfx_img.size[1] != vh:
        vfx_img.scale(vw, vh)
    vfx_img.colorspace_settings.name = "sRGB"
    vfx_img.pixels.foreach_set(vfx_buf)
    _save_and_pack_image(vfx_img, "Neeko_VFX_Atlas.png")

    mat_vfx = bpy.data.materials.get("Neeko_VFX_MToon") or bpy.data.materials.new("Neeko_VFX_MToon")
    mv = mat_vfx.vrm_addon_extension.mtoon1
    mv.enabled = True
    mv.alpha_mode = "BLEND"
    mv.pbr_metallic_roughness.base_color_factor = (1.0, 1.0, 1.0, 1.0)
    mv.pbr_metallic_roughness.base_color_texture.index.source = vfx_img
    mv.emissive_factor = (0.35, 0.35, 0.35)
    mv.emissive_texture.index.source = vfx_img
    mv.extensions.vrmc_materials_mtoon.shade_color_factor = (0.95, 0.92, 0.95)
    mv.extensions.vrmc_materials_mtoon.gi_equalization_factor = 0.95
    mv.extensions.vrmc_materials_mtoon.outline_width_mode = "none"

    if bpy.data.objects.get("Neeko_VFX") is None:
        bm_v = bmesh.new()
        uv_v = bm_v.loops.layers.uv.verify()
        # Quads tucked inside head at Basis, popped out by shape keys
        park_l = Vector((eye_l.x, head_bone.y + 0.01, eye_mid_z))
        park_r = Vector((eye_r.x, head_bone.y + 0.01, eye_mid_z))
        park_h = Vector((0.0, head_bone.y + 0.01, eye_mid_z))

        def _add_parked_quad(center: Vector, col: int, row: int) -> list[bmesh.types.BMVert]:
            u0, u1 = col / 3.0 + 0.01, (col + 1) / 3.0 - 0.01
            v0, v1 = row / 2.0 + 0.01, (row + 1) / 2.0 - 0.01
            vs = [bm_v.verts.new(center) for _ in range(4)]
            f = bm_v.faces.new(vs)
            for lp, uv_val in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_v].uv = uv_val
            return vs

        star_l = _add_parked_quad(park_l, 0, 1)
        star_r = _add_parked_quad(park_r, 0, 1)
        dark_l = _add_parked_quad(park_l, 1, 1)
        dark_r = _add_parked_quad(park_r, 1, 1)
        spir_l = _add_parked_quad(park_l, 2, 1)
        spir_r = _add_parked_quad(park_r, 2, 1)
        anger_q = _add_parked_quad(park_h, 0, 0)
        quest_q = _add_parked_quad(park_h, 1, 0)
        bulb_q = _add_parked_quad(park_h, 2, 0)

        bm_v.verts.index_update()
        star_l_idx = [v.index for v in star_l]
        star_r_idx = [v.index for v in star_r]
        dark_l_idx = [v.index for v in dark_l]
        dark_r_idx = [v.index for v in dark_r]
        spir_l_idx = [v.index for v in spir_l]
        spir_r_idx = [v.index for v in spir_r]
        anger_idx = [v.index for v in anger_q]
        quest_idx = [v.index for v in quest_q]
        bulb_idx = [v.index for v in bulb_q]

        m_v = bpy.data.meshes.new("Neeko_VFX_Mesh")
        bm_v.to_mesh(m_v)
        bm_v.free()
        m_v.materials.append(mat_vfx)
        obj_v = bpy.data.objects.new("Neeko_VFX", m_v)
        bpy.context.scene.collection.objects.link(obj_v)
        obj_v.parent = armature_obj

        vg_l = obj_v.vertex_groups.new(name="J_Adj_L_FaceEye")
        vg_r = obj_v.vertex_groups.new(name="J_Adj_R_FaceEye")
        vg_h = obj_v.vertex_groups.new(name="J_Bip_C_Head")
        for idxs in (star_l_idx, dark_l_idx, spir_l_idx):
            vg_l.add(idxs, 1.0, "REPLACE")
        for idxs in (star_r_idx, dark_r_idx, spir_r_idx):
            vg_r.add(idxs, 1.0, "REPLACE")
        for idxs in (anger_idx, quest_idx, bulb_idx):
            vg_h.add(idxs, 1.0, "REPLACE")
        obj_v.modifiers.new(name="Armature", type="ARMATURE").object = armature_obj

        obj_v.shape_key_add(name="Basis", from_mix=False)

        def _set_quad_pose(sk_name: str, pairs: list[tuple[list[int], Vector, float]]) -> None:
            sk = obj_v.shape_key_add(name=sk_name, from_mix=False)
            for idxs, c, half_sz in pairs:
                coords = [
                    Vector((c.x - half_sz, c.y, c.z - half_sz)),
                    Vector((c.x + half_sz, c.y, c.z - half_sz)),
                    Vector((c.x + half_sz, c.y, c.z + half_sz)),
                    Vector((c.x - half_sz, c.y, c.z + half_sz)),
                ]
                for v_idx, target in zip(idxs, coords):
                    sk.data[v_idx].co = target

        eye_front_y = bounds.nose_bridge.y + 0.002
        _set_quad_pose("VFX_STAR_EYES", [
            (star_l_idx, Vector((eye_l.x, eye_front_y, eye_l.z)), 0.015),
            (star_r_idx, Vector((eye_r.x, eye_front_y, eye_r.z)), 0.015),
        ])
        _set_quad_pose("VFX_DARK_EYES", [
            (dark_l_idx, Vector((eye_l.x, eye_front_y, eye_l.z)), 0.015),
            (dark_r_idx, Vector((eye_r.x, eye_front_y, eye_r.z)), 0.015),
        ])
        _set_quad_pose("VFX_SPIRAL_EYES", [
            (spir_l_idx, Vector((eye_l.x, eye_front_y, eye_l.z)), 0.015),
            (spir_r_idx, Vector((eye_r.x, eye_front_y, eye_r.z)), 0.015),
        ])
        _set_quad_pose("VFX_ANGER", [
            (anger_idx, Vector((-0.052, bounds.nose_bridge.y - 0.008, eye_mid_z + 0.055)), 0.015),
        ])
        _set_quad_pose("VFX_QUESTION", [
            (quest_idx, Vector((-0.115, head_bone.y - 0.01, bounds.hair_top_z + 0.055)), 0.028),
        ])
        _set_quad_pose("VFX_BULB", [
            (bulb_idx, Vector((0.0, head_bone.y - 0.01, bounds.hair_top_z + 0.065)), 0.032),
        ])

    # 3. Sculpt expressive NEEKO_POUT & NEEKO_SMIRK shape keys on Face
    if face_obj.data.shape_keys:
        sk_blocks = face_obj.data.shape_keys.key_blocks
        basis = sk_blocks["Basis"]
        skin_mats = {i for i, m in enumerate(face_obj.data.materials) if m and "face_00_skin" in m.name.lower()}
        mouth_mats = {i for i, m in enumerate(face_obj.data.materials) if m and "facemouth" in m.name.lower()}
        skin_vset = {vi for p in face_obj.data.polygons if p.material_index in skin_mats for vi in p.vertices}
        mouth_vset = {vi for p in face_obj.data.polygons if p.material_index in mouth_mats for vi in p.vertices}
        mouth_z = (
            sum(basis.data[vi].co.z for vi in mouth_vset) / max(1, len(mouth_vset))
            if mouth_vset
            else (eye_mid_z - 0.058)
        )
        face_front_y = bounds.nose_bridge.y

        if "NEEKO_POUT" in sk_blocks:
            face_obj.shape_key_remove(sk_blocks["NEEKO_POUT"])
        sk_pout = face_obj.shape_key_add(name="NEEKO_POUT", from_mix=False)
        for src_name, w in (("Fcl_BRW_Angry", 0.52), ("Fcl_MTH_Small", 0.48), ("Fcl_MTH_Close", 0.32), ("Fcl_MTH_Up", 0.22)):
            src = sk_blocks.get(src_name)
            if src:
                for i in range(len(basis.data)):
                    sk_pout.data[i].co += (src.data[i].co - basis.data[i].co) * w
        # Sculpt cute puffed lower cheeks on pure skin vertices
        for vi in skin_vset:
            co = basis.data[vi].co
            ax = abs(co.x)
            dz = abs(co.z - (mouth_z + 0.008))
            if 0.018 < ax < 0.068 and dz < 0.028 and co.y < face_front_y + 0.035:
                falloff = max(0.0, (1.0 - abs(ax - 0.042) / 0.026) * (1.0 - dz / 0.028))
                sk_pout.data[vi].co.y -= 0.0046 * falloff
                sk_pout.data[vi].co.x += math.copysign(0.0032 * falloff, co.x)

        if "NEEKO_SMIRK" in sk_blocks:
            face_obj.shape_key_remove(sk_blocks["NEEKO_SMIRK"])
        sk_smirk = face_obj.shape_key_add(name="NEEKO_SMIRK", from_mix=False)
        src_fun = sk_blocks.get("Fcl_MTH_Fun") or sk_blocks.get("Fcl_MTH_Joy")
        src_brw_fun = sk_blocks.get("Fcl_BRW_Fun")
        src_brw_ang = sk_blocks.get("Fcl_BRW_Angry")
        src_eye_fun = sk_blocks.get("Fcl_EYE_Fun")
        for i in range(len(basis.data)):
            x_val = basis.data[i].co.x
            asym_mouth = 0.72 if x_val >= 0.0 else 0.12
            if src_fun:
                sk_smirk.data[i].co += (src_fun.data[i].co - basis.data[i].co) * asym_mouth
            if src_brw_fun and x_val >= 0.0:
                sk_smirk.data[i].co += (src_brw_fun.data[i].co - basis.data[i].co) * 0.42
            if src_brw_ang and x_val < 0.0:
                sk_smirk.data[i].co += (src_brw_ang.data[i].co - basis.data[i].co) * 0.28
            if src_eye_fun and x_val >= 0.0:
                sk_smirk.data[i].co += (src_eye_fun.data[i].co - basis.data[i].co) * 0.18
            # Unilateral cheeky mouth-corner uptick on +X side
            co = basis.data[i].co
            if 0.005 < co.x < 0.036 and abs(co.z - mouth_z) < 0.015 and co.y < face_front_y + 0.025:
                t_c = max(0.0, (1.0 - abs(co.x - 0.020) / 0.018) * (1.0 - abs(co.z - mouth_z) / 0.015))
                sk_smirk.data[i].co.z += 0.0040 * t_c
                sk_smirk.data[i].co.x += 0.0020 * t_c

    # 4. Register all 9 VRM1 custom expressions cleanly
    def _ensure_custom(name: str, binds: list[tuple[str, str, float]]) -> None:
        if name in existing_custom:
            return
        c = vrm1.expressions.custom.add()
        c.custom_name = name
        for mesh_name, sk_name, weight in binds:
            obj = bpy.data.objects.get(mesh_name)
            if obj and obj.data.shape_keys and sk_name in obj.data.shape_keys.key_blocks:
                b = c.morph_target_binds.add()
                b.node.mesh_object_name = mesh_name
                b.index = sk_name
                b.weight = weight

    _ensure_custom("blush", [("Neeko_Blush", "NEEKO_BLUSH", 1.0)])
    _ensure_custom("pout", [("Face", "NEEKO_POUT", 1.0)])
    _ensure_custom("smirk", [("Face", "NEEKO_SMIRK", 1.0)])
    _ensure_custom("star_eyes", [("Neeko_VFX", "VFX_STAR_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0), ("Face", "Fcl_EYE_Iris_Hide", 1.0)])
    _ensure_custom("dark_eyes", [("Neeko_VFX", "VFX_DARK_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0), ("Face", "Fcl_EYE_Iris_Hide", 1.0)])
    _ensure_custom("spiral_eyes", [("Neeko_VFX", "VFX_SPIRAL_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0), ("Face", "Fcl_EYE_Iris_Hide", 1.0)])
    _ensure_custom("vfx_anger", [("Neeko_VFX", "VFX_ANGER", 1.0)])
    _ensure_custom("vfx_question", [("Neeko_VFX", "VFX_QUESTION", 1.0)])
    _ensure_custom("vfx_bulb", [("Neeko_VFX", "VFX_BULB", 1.0)])


def _setup_studio_render_scene() -> tuple[bpy.types.Object, bpy.types.Object]:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 960
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"

    world = scene.world or bpy.data.worlds.new("LookDevWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.16, 0.18, 0.22, 1.0)
        bg.inputs[1].default_value = 0.8

    def _add_light(name: str, ltype: str, loc: tuple[float, float, float], rot_deg: tuple[float, float, float], energy: float, color: tuple[float, float, float]) -> None:
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ")

    _add_light("KeyLight", "SUN", (2.0, -3.0, 3.0), (52.0, 0.0, 30.0), 2.4, (1.0, 0.97, 0.94))
    _add_light("FillLight", "AREA", (-1.8, -1.6, 1.4), (72.0, 0.0, -45.0), 45.0, (0.88, 0.94, 1.0))
    _add_light("RimLight", "AREA", (0.6, 2.0, 1.8), (110.0, 0.0, 165.0), 75.0, (0.65, 0.94, 1.0))

    cam_data = bpy.data.cameras.new("LookDevCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("LookDevCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    target = bpy.data.objects.new("CamTarget", None)
    scene.collection.objects.link(target)
    cns = cam_obj.constraints.new(type="TRACK_TO")
    cns.target = target
    cns.track_axis = "TRACK_NEGATIVE_Z"
    cns.up_axis = "UP_Y"
    return cam_obj, target


def render_verification_views(render_dir: Path, accessories: dict[str, bpy.types.Object]) -> list[Path]:
    render_dir.mkdir(parents=True, exist_ok=True)
    cam_obj, target = _setup_studio_render_scene()

    # Measure total height from Body
    body = bpy.data.objects["Body"]
    zs = [v.co.z for v in body.data.vertices]
    height = (max(zs) - min(zs)) if zs else 1.43
    mid_z = height * 0.50
    head_z = height * 0.85

    def _set_mode(work_mode: bool) -> None:
        accessories["Accessory_Glasses"].hide_render = not work_mode
        accessories["Accessory_Headphones"].hide_render = work_mode
        accessories["Accessory_Hairpin"].hide_render = False
        accessories["Accessory_InternBadge"].hide_render = False

    shots = [
        ("v2_front_work.png", True, (0.0, -2.15, mid_z + 0.04), (0.0, 0.0, mid_z), 50.0, {}),
        ("v2_three_quarter_work.png", True, (1.45, -1.65, mid_z + 0.12), (0.0, 0.0, mid_z), 50.0, {}),
        ("v2_side_offduty.png", False, (2.10, -0.15, mid_z + 0.08), (0.0, 0.0, mid_z), 50.0, {}),
        ("v2_back_offduty.png", False, (0.25, 2.15, mid_z + 0.10), (0.0, 0.0, mid_z), 50.0, {}),
        ("v2_closeup_work.png", True, (0.22, -0.76, head_z + 0.04), (0.0, 0.0, head_z + 0.03), 58.0, {}),
        ("v2_closeup_offduty.png", False, (-0.28, -0.82, head_z + 0.05), (0.0, 0.0, head_z + 0.04), 56.0, {}),
        ("v2_expr_smirk.png", True, (0.18, -0.70, head_z + 0.05), (0.0, 0.0, head_z + 0.04), 64.0, {"Face:NEEKO_SMIRK": 1.0}),
        ("v2_expr_pout.png", False, (-0.18, -0.74, head_z + 0.05), (0.0, 0.0, head_z + 0.04), 62.0, {"Face:NEEKO_POUT": 1.0, "Neeko_Blush:NEEKO_BLUSH": 0.90}),
        ("v2_expr_happy.png", False, (0.0, -0.74, head_z + 0.05), (0.0, 0.0, head_z + 0.04), 62.0, {"Face:Fcl_ALL_Joy": 1.0, "Neeko_Blush:NEEKO_BLUSH": 0.70}),
    ]

    def _apply_expr_weights(weights: dict[str, float]) -> None:
        for obj_name in ("Face", "Neeko_Blush", "Neeko_VFX"):
            obj = bpy.data.objects.get(obj_name)
            if obj and obj.data.shape_keys:
                for kb in obj.data.shape_keys.key_blocks:
                    if kb.name != "Basis":
                        kb.value = 0.0
        for key, val in weights.items():
            obj_name, sk_name = key.split(":", 1)
            obj = bpy.data.objects.get(obj_name)
            if obj and obj.data.shape_keys and sk_name in obj.data.shape_keys.key_blocks:
                obj.data.shape_keys.key_blocks[sk_name].value = val

    rendered: list[Path] = []
    for fname, is_work, cam_loc, tgt_loc, lens, expr_weights in shots:
        _set_mode(is_work)
        _apply_expr_weights(expr_weights)
        cam_obj.data.lens = lens
        cam_obj.location = cam_loc
        target.location = tgt_loc
        out_path = render_dir / fname
        bpy.context.scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        rendered.append(out_path)

    _apply_expr_weights({})
    # Restore all visible before export
    for acc in accessories.values():
        acc.hide_render = False
    return rendered


def run_pipeline(args: argparse.Namespace) -> None:
    _clear_scene()
    in_path = Path(args.input).resolve()
    out_vrm = Path(args.output_vrm).resolve()
    out_blend = Path(args.output_blend).resolve()
    out_vrm.parent.mkdir(parents=True, exist_ok=True)
    out_blend.parent.mkdir(parents=True, exist_ok=True)

    print(f"[LookDevV2] Importing raw VRM: {in_path}")
    bpy.ops.import_scene.vrm(filepath=str(in_path))

    arm, body, face, hair = _find_core_objects()

    # Set VRM 1.0 metadata
    vrm1 = arm.data.vrm_addon_extension.vrm1
    vrm1.meta.vrm_name = "Neeko_Cyber_Prodigy"
    vrm1.meta.version = "2.0.0"

    # 1. Shape-Key-Safe Face Normal Transfer
    apply_shape_key_safe_face_normal_transfer(arm, face)

    # 2. 5-tier MToon grading & 3-material outline pruning
    apply_5_tier_mtoon_and_outline_pruning(face)

    # 2b. Cyan-mint (#5CE1E6) inner bangs, side-tail, and under-layer hair streaks
    apply_cyan_hair_streaks(arm, hair)

    # 3. Ensure custom stylized expressions & comic VFX
    ensure_stylized_vfx_and_expressions(arm, face)

    # 4. Build & bind 4 Neeko 2.0 accessories
    accessories = build_all_accessories(arm, face, hair, body)

    # Refresh MToon outlines in Blender 5.3
    try:
        bpy.ops.vrm.refresh_mtoon1_outline()
    except Exception as exc:
        print(f"[LookDevV2] Note: refresh_mtoon1_outline returned: {exc}")

    # Pack all generated images & save .blend
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"[LookDevV2] Saved LookDev .blend: {out_blend}")

    # Measure & log exact heightMeters, hipsY, headY for motion-aliveness calibration
    body_zs = [v.co.z for v in body.data.vertices]
    min_z = min(body_zs) if body_zs else 0.0
    max_z = max(body_zs) if body_zs else 1.43
    hips_b = arm.data.bones.get("J_Bip_C_Hips")
    head_b = arm.data.bones.get("J_Bip_C_Head")
    hips_y = (hips_b.head_local.z - min_z) if hips_b else 0.73
    head_y = (head_b.head_local.z - min_z) if head_b else 1.13
    print(
        f"[LookDevV2] Metrics: heightMeters={max_z - min_z:.4f} hipsY={hips_y:.4f} headY={head_y:.4f}"
    )

    # Export VRM 1.0
    bpy.ops.export_scene.vrm(
        filepath=str(out_vrm),
        export_invisibles=True,
        armature_object_name=arm.name,
        ignore_warning=True,
    )
    print(f"[LookDevV2] Exported VRM 1.0: {out_vrm} ({out_vrm.stat().st_size} bytes)")

    # Render multi-angle verification PNGs
    if not args.skip_renders and args.render_dir:
        rendered = render_verification_views(Path(args.render_dir), accessories)
        print(f"[LookDevV2] Rendered {len(rendered)} verification views to {args.render_dir}")


if __name__ == "__main__":
    run_pipeline(_parse_args())
