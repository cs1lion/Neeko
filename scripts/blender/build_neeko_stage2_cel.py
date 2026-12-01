"""Stage 2 Cel-Shaded LookDev Pipeline for Gemini Catgirl Neeko (VRM 1.0).

Combines Route-B's body, 3-tier hair, cat ears, ahoge, tail, hairpin chain, and
dual outfits (Outfit A Off-Duty / Outfit B Work Holo-Tech) from
`neeko_route_b_stage1_rigged.blend` with the clean quad anime `Face` topology
and 58 base shape keys from `gemini_catgirl_base.vrm`.

Implements:
1. Seamless scale/fit & neck-bridge stitching of quad `Face` onto Route-B head.
2. True 3-part optical eye assembly (recessed sclera -2.0mm, concave iris dish
   -1.1mm w/ #F43F98 pink & #F5A623 gold heterochromia, floating highlight card
   +0.35mm, convex transparent cornea dome +0.55mm).
3. VRM 1.0 18 standard presets + T1 custom micro-expression shape keys +
   `Neeko_Blush` + `Neeko_VFX` (`Neeko_VFX_Atlas_v3.png` 4x2 grid w/ `tear_glint`).
4. De-lit / cel-graded 2K albedo textures, 6-tier MToon 1.0 materials, colored
   outlines + `Neeko_Face_OutlineMask`, translucent brow-peek bangs (`透眉`),
   shape-key-safe `VG_FaceNormalSmooth` (0.48 nose bridge weight), and
   interior decimation to <= 42k tris per active outfit.
5. `VRMC_springBone` wiring (`CatEar`, `Ahoge`, `CatTail`, `Hair`, `Skirt`),
   VRM 1.0 export, GLB audit JSON, and EEVEE AgX 6-angle + 8-expression sheets.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Callable

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
ASSETS_ROOT = Path("D:/Neeko-project/assets")
DEFAULT_ROUTE_B_BLEND = ASSETS_ROOT / "route-b" / "neeko_route_b_stage1_rigged.blend"
DEFAULT_BASE_VRM = ASSETS_ROOT / "redesign" / "gemini_catgirl_base.vrm"
DEFAULT_PREP_TEX_DIR = ASSETS_ROOT / "redesign" / "accessories_prep" / "textures"
DEFAULT_OUT_VRM = ASSETS_ROOT / "route-b" / "neeko_stage2_cel.vrm"
DEFAULT_OUT_BLEND = ASSETS_ROOT / "route-b" / "neeko_stage2_cel.blend"
DEFAULT_OUT_TEX_DIR = ASSETS_ROOT / "route-b" / "textures" / "stage2_cel"
DEFAULT_AUDIT_JSON = ASSETS_ROOT / "route-b" / "audit" / "stage2_cel_audit.json"


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    p = argparse.ArgumentParser(description="Build Stage 2 Cel-Shaded Neeko VRM 1.0")
    p.add_argument("--route-b-blend", default=str(DEFAULT_ROUTE_B_BLEND))
    p.add_argument("--base-vrm", default=str(DEFAULT_BASE_VRM))
    p.add_argument("--prep-tex-dir", default=str(DEFAULT_PREP_TEX_DIR))
    p.add_argument("--output-vrm", default=str(DEFAULT_OUT_VRM))
    p.add_argument("--output-blend", default=str(DEFAULT_OUT_BLEND))
    p.add_argument("--output-tex-dir", default=str(DEFAULT_OUT_TEX_DIR))
    p.add_argument("--audit-json", default=str(DEFAULT_AUDIT_JSON))
    p.add_argument("--render-dir", default="")
    p.add_argument("--skip-renders", action="store_true")
    return p.parse_args(argv)


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _np_smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / max(1e-6, e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _save_and_pack_image(img: bpy.types.Image, out_dir: Path, filename: str) -> bpy.types.Image:
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / filename
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    img.save()
    img.pack()
    return img


def _load_prep_image(prep_dir: Path, filename: str, colorspace: str = "sRGB") -> bpy.types.Image:
    path = prep_dir / filename
    if not path.exists():
        raise FileNotFoundError(f"Missing prep texture: {path}")
    img = bpy.data.images.get(filename) or bpy.data.images.load(str(path), check_existing=True)
    img.name = filename
    img.colorspace_settings.name = colorspace
    try:
        img.pack()
    except Exception:
        pass
    return img


def _ensure_mtoon_material(
    name: str,
    base_color: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0),
    shade_color: tuple[float, float, float] = (0.64, 0.58, 0.78),
    base_tex: bpy.types.Image | None = None,
    shade_tex: bpy.types.Image | None = None,
    matcap_tex: bpy.types.Image | None = None,
    matcap_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_tex: bpy.types.Image | None = None,
    emissive_strength: float = 1.0,
    alpha_mode: str = "OPAQUE",
    alpha_cutoff: float = 0.5,
    toony: float = 0.78,
    shift: float = -0.10,
    gi: float = 0.72,
    outline_width: float = 0.0,
    outline_color: tuple[float, float, float] = (0.10, 0.09, 0.22),
    outline_mask_tex: bpy.types.Image | None = None,
    double_sided: bool = False,
) -> bpy.types.Material:
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m1 = mat.vrm_addon_extension.mtoon1
    m1.enabled = True
    m1.alpha_mode = alpha_mode
    m1.alpha_cutoff = alpha_cutoff
    m1.double_sided = double_sided
    m1.pbr_metallic_roughness.base_color_factor = base_color
    if base_tex is not None:
        m1.pbr_metallic_roughness.base_color_texture.index.source = base_tex
    m1.emissive_factor = emissive_factor
    if emissive_tex is not None:
        m1.emissive_texture.index.source = emissive_tex
    m1.extensions.khr_materials_emissive_strength.emissive_strength = emissive_strength

    mt = m1.extensions.vrmc_materials_mtoon
    mt.shade_color_factor = shade_color
    s_tex = shade_tex if shade_tex is not None else base_tex
    if s_tex is not None:
        mt.shade_multiply_texture.index.source = s_tex
    mt.shading_shift_factor = shift
    mt.shading_toony_factor = toony
    mt.gi_equalization_factor = gi
    mt.matcap_factor = matcap_factor
    if matcap_tex is not None:
        mt.matcap_texture.index.source = matcap_tex

    if outline_width > 0.0:
        mt.outline_width_mode = "worldCoordinates"
        mt.outline_width_factor = outline_width
        mt.outline_color_factor = outline_color
        if outline_mask_tex is not None:
            mt.outline_width_multiply_texture.index.source = outline_mask_tex
    else:
        mt.outline_width_mode = "none"
        mt.outline_width_factor = 0.0

    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED" if alpha_mode == "BLEND" else "DITHERED"
    if hasattr(mat, "use_backface_culling"):
        mat.use_backface_culling = not double_sided
    return mat


def _normalize_and_limit_weights(obj: bpy.types.Object, limit: int = 4) -> None:
    if obj is None or obj.type != "MESH" or len(obj.vertex_groups) == 0:
        return
    bpy.context.view_layer.objects.active = obj
    try:
        bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=limit)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    except Exception:
        for v in obj.data.vertices:
            tot = sum(g.weight for g in v.groups)
            if tot > 1e-6:
                for g in v.groups:
                    g.weight /= tot


# ---------------------------------------------------------------------------
# 1. Load Route-B Blend + Import VRM Face + Seamless Alignment & Neck Bridge
# ---------------------------------------------------------------------------

VRM1_HUMANOID_TO_ROUTE_B: dict[str, str] = {
    "hips": "Hips",
    "spine": "Spine",
    "chest": "Chest",
    "upper_chest": "UpperChest",
    "neck": "Neck",
    "head": "Head",
    "left_eye": "LeftEye",
    "right_eye": "RightEye",
    "left_shoulder": "LeftShoulder",
    "left_upper_arm": "LeftUpperArm",
    "left_lower_arm": "LeftLowerArm",
    "left_hand": "LeftHand",
    "right_shoulder": "RightShoulder",
    "right_upper_arm": "RightUpperArm",
    "right_lower_arm": "RightLowerArm",
    "right_hand": "RightHand",
    "left_upper_leg": "LeftUpperLeg",
    "left_lower_leg": "LeftLowerLeg",
    "left_foot": "LeftFoot",
    "left_toes": "LeftToes",
    "right_upper_leg": "RightUpperLeg",
    "right_lower_leg": "RightLowerLeg",
    "right_foot": "RightFoot",
    "right_toes": "RightToes",
    "left_thumb_metacarpal": "LeftThumbProximal",
    "left_thumb_proximal": "LeftThumbIntermediate",
    "left_thumb_distal": "LeftThumbDistal",
    "right_thumb_metacarpal": "RightThumbProximal",
    "right_thumb_proximal": "RightThumbIntermediate",
    "right_thumb_distal": "RightThumbDistal",
}

for _side_l, _side_u in (("left", "Left"), ("right", "Right")):
    for _fl, _fu in (("index", "Index"), ("middle", "Middle"), ("ring", "Ring"), ("little", "Little")):
        VRM1_HUMANOID_TO_ROUTE_B[f"{_side_l}_{_fl}_proximal"] = f"{_side_u}{_fu}Proximal"
        VRM1_HUMANOID_TO_ROUTE_B[f"{_side_l}_{_fl}_intermediate"] = f"{_side_u}{_fu}Intermediate"
        VRM1_HUMANOID_TO_ROUTE_B[f"{_side_l}_{_fl}_distal"] = f"{_side_u}{_fu}Distal"


def _import_vrm_face_onto_route_b(
    route_b_blend: Path,
    base_vrm: Path,
) -> tuple[bpy.types.Object, bpy.types.Object, bpy.types.Object]:
    """Open Route-B rigged blend, import VRoid quad `Face` from base VRM, fit cleanly,
    and build a low-poly `Core_Neck` seam bridge from `Core_Head` neck cylinder.
    """
    bpy.ops.wm.open_mainfile(filepath=str(route_b_blend))

    arm = bpy.data.objects.get("Neeko_RouteB_Humanoid") or next(
        (o for o in bpy.data.objects if o.type == "ARMATURE"), None
    )
    if arm is None:
        raise RuntimeError("Missing Route-B armature in blend file.")

    # Ensure every object is visible in viewport for editing
    for obj in bpy.data.objects:
        obj.hide_viewport = False
        obj.hide_render = False

    core_head = bpy.data.objects.get("Core_Head")
    if core_head is None:
        raise RuntimeError("Missing Core_Head in Route-B blend.")

    # Measure Route-B Core_Head landmarks before replacing front face
    ch_pts = [core_head.matrix_world @ v.co for v in core_head.data.vertices]
    ch_nose = min(ch_pts, key=lambda c: c.y)
    ch_min_x = min(c.x for c in ch_pts)
    ch_max_x = max(c.x for c in ch_pts)
    ch_max_z = max(c.z for c in ch_pts)
    ch_chin_pts = [c for c in ch_pts if 1.198 <= c.z <= 1.225 and c.y < 0.03]
    ch_chin_z = min((c.z for c in ch_chin_pts), default=1.202)
    ch_neck_pts = [c for c in ch_pts if c.z < 1.182]
    ch_neck_cy = sum(c.y for c in ch_neck_pts) / max(1, len(ch_neck_pts))

    # Track pre-existing objects before importing base VRM
    pre_objs = set(bpy.data.objects.keys())
    bpy.ops.import_scene.vrm(filepath=str(base_vrm))
    new_objs = [bpy.data.objects[k] for k in bpy.data.objects.keys() if k not in pre_objs]

    vrm_face: bpy.types.Object | None = None
    for o in new_objs:
        if o.type == "MESH" and "face" in o.name.lower():
            vrm_face = o
            break
    if vrm_face is None:
        raise RuntimeError("Could not locate imported Face mesh from gemini_catgirl_base.vrm")

    # Unlink and remove all other imported VRM objects (armature, Body, Hair, Cube, Temp)
    vrm_face.parent = None
    vrm_face.matrix_world = Matrix.Identity(4)
    for mod in list(vrm_face.modifiers):
        if mod.type == "ARMATURE":
            vrm_face.modifiers.remove(mod)
    for o in new_objs:
        if o != vrm_face:
            bpy.data.objects.remove(o, do_unlink=True)

    vrm_face.name = "Face"
    vrm_face.data.name = "Face_Mesh"
    if arm.users_collection:
        col = arm.users_collection[0]
        if vrm_face.name not in col.objects:
            col.objects.link(vrm_face)
        for oc in list(vrm_face.users_collection):
            if oc != col:
                oc.objects.unlink(vrm_face)

    # Compute exact affine fit (sx, sy, sz, dy, dz) aligning VRM Face onto Route-B Core_Head
    basis_pts = [v.co.copy() for v in vrm_face.data.vertices]
    f_nose = min(basis_pts, key=lambda c: c.y)
    f_min_x = min(c.x for c in basis_pts)
    f_max_x = max(c.x for c in basis_pts)
    f_chin_z = min(c.z for c in basis_pts)

    # Target width slightly snug inside Core_Hair side locks; nose & chin aligned to Core_Head
    target_w = (ch_max_x - ch_min_x) * 0.94
    src_w = max(0.05, f_max_x - f_min_x)
    sx = target_w / src_w
    sy = 0.96
    # Map chin (f_chin_z -> ch_chin_z + 0.002) and top of cranium cleanly inside Core_Hair
    sz = 0.94

    target_nose_y = ch_nose.y + 0.002
    target_nose_z = ch_nose.z + 0.001
    dy = target_nose_y - f_nose.y * sy
    dz = target_nose_z - f_nose.z * sz

    # Transform Basis + every Shape Key delta proportionally
    if vrm_face.data.shape_keys:
        for kb in vrm_face.data.shape_keys.key_blocks:
            for pt in kb.data:
                pt.co.x *= sx
                pt.co.y = pt.co.y * sy + dy
                pt.co.z = pt.co.z * sz + dz
    for v in vrm_face.data.vertices:
        v.co.x *= sx
        v.co.y = v.co.y * sy + dy
        v.co.z = v.co.z * sz + dz
    vrm_face.data.update()

    # Ensure chin/jaw bottom sits cleanly above neck seam and back-of-head hides inside Core_Hair
    fitted_pts = [v.co for v in vrm_face.data.vertices]
    fitted_chin_z = min(c.z for c in fitted_pts)
    print(
        f"[Stage2Fit] Face fitted: scale=({sx:.3f},{sy:.3f},{sz:.3f}) "
        f"offset=(0,{dy:.4f},{dz:.4f}) chinZ={fitted_chin_z:.4f} (Core_Head chinZ={ch_chin_z:.4f})"
    )

    # Convert Core_Head into a clean low-poly Core_Neck bridge (neck cylinder + under-chin tuck)
    # Delete front face polygons where quad Face sits (z > 1.242 or (z > 1.215 and y < 0.025))
    bm = bmesh.new()
    bm.from_mesh(core_head.data)
    del_faces = []
    for f in bm.faces:
        fc = sum((v.co for v in f.verts), Vector((0.0, 0.0, 0.0))) / len(f.verts)
        if fc.z > 1.242 or (fc.z > 1.215 and fc.y < 0.025):
            del_faces.append(f)
    if del_faces:
        bmesh.ops.delete(bm, geom=del_faces, context="FACES")
    orphan_vs = [v for v in bm.verts if len(v.link_faces) == 0]
    if orphan_vs:
        bmesh.ops.delete(bm, geom=orphan_vs, context="VERTS")
    # Gently taper upper neck vertices (z > 1.202) inward so Core_Neck tucks inside Face jaw cleanly
    for v in bm.verts:
        if v.co.z > 1.202:
            t = min(1.0, (v.co.z - 1.202) / 0.035)
            v.co.x *= 1.0 - 0.14 * t
            v.co.y = v.co.y * (1.0 - 0.10 * t) + 0.004 * t
    bm.to_mesh(core_head.data)
    bm.free()
    core_head.name = "Core_Neck"
    core_head.data.name = "Core_Neck_Mesh"

    # Lightly decimate Core_Neck so it stays ~350 tris
    if len(core_head.data.polygons) > 450:
        mod_dec = core_head.modifiers.new(name="NeckDecimate", type="DECIMATE")
        mod_dec.ratio = min(1.0, 350.0 / max(1, len(core_head.data.polygons)))
        bpy.context.view_layer.objects.active = core_head
        bpy.ops.object.modifier_move_to_index(modifier=mod_dec.name, index=0)
        bpy.ops.object.modifier_apply(modifier=mod_dec.name)

    # Re-weight Core_Neck smoothly between Neck and Head
    for vg in list(core_head.vertex_groups):
        core_head.vertex_groups.remove(vg)
    vg_neck = core_head.vertex_groups.new(name="Neck")
    vg_head = core_head.vertex_groups.new(name="Head")
    for vi, v in enumerate(core_head.data.vertices):
        w_h = _smoothstep(1.175, 1.215, v.co.z)
        w_n = 1.0 - w_h
        if w_n > 1e-4:
            vg_neck.add([vi], w_n, "REPLACE")
        if w_h > 1e-4:
            vg_head.add([vi], w_h, "REPLACE")

    # Re-bind Face vertex groups to Route-B bone names (`Head`, `Neck`, `LeftEye`, `RightEye`)
    rename_vgs = {
        "J_Bip_C_Head": "Head",
        "J_Bip_C_Neck": "Neck",
        "J_Adj_L_FaceEye": "LeftEye",
        "J_Adj_R_FaceEye": "RightEye",
    }
    for old_vg, new_vg in rename_vgs.items():
        vg = vrm_face.vertex_groups.get(old_vg)
        if vg is not None and vrm_face.vertex_groups.get(new_vg) is None:
            vg.name = new_vg
    valid_bones = set(arm.data.bones.keys())
    for vg in list(vrm_face.vertex_groups):
        if vg.name not in valid_bones:
            vrm_face.vertex_groups.remove(vg)

    # Guarantee 0 unweighted verts on Face
    head_vg = vrm_face.vertex_groups.get("Head") or vrm_face.vertex_groups.new(name="Head")
    for vi, v in enumerate(vrm_face.data.vertices):
        if sum(g.weight for g in v.groups) < 1e-5:
            head_vg.add([vi], 1.0, "REPLACE")

    vrm_face.parent = arm
    arm_mod = vrm_face.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm

    print(
        f"[Stage2Fit] Core_Neck bridge tris={len(core_head.data.polygons)}, "
        f"neck_cy={ch_neck_cy:.4f}, Face verts={len(vrm_face.data.vertices)}"
    )
    return arm, vrm_face, core_head


# ---------------------------------------------------------------------------
# 2. 3-Part Optical Eye Assembly + Heterochromia Iris & Cornea Dome
# ---------------------------------------------------------------------------

def _calibrate_eye_bones_and_build_3part_eyes(
    arm: bpy.types.Object,
    face_obj: bpy.types.Object,
    iris_tex: bpy.types.Image,
    crystal_matcap: bpy.types.Image,
) -> tuple[Vector, Vector, float, float]:
    """Build true 3-part optical eye assembly on `Face`:
    - Sclera recessed -2.0mm behind lash rim
    - Concave iris dish (16x4 rings, -1.1mm depth + -0.25mm pupil) w/ #F43F98 / #F5A623 heterochromia
    - Floating dual-highlight card (+0.35mm ahead of iris rim)
    - Convex transparent cornea dome (+0.55mm apex, alphaMode=BLEND, depthWrite=false)
    """
    mesh = face_obj.data
    mat_names = [m.name.lower() if m else "" for m in mesh.materials]
    iris_mi = next(i for i, n in enumerate(mat_names) if "eyeiris" in n)
    hl_mi = next(i for i, n in enumerate(mat_names) if "eyehighlight" in n)
    white_mi = next(i for i, n in enumerate(mat_names) if "eyewhite" in n)
    eyeline_mi = next(i for i, n in enumerate(mat_names) if "faceeyeline" in n)

    # Measure eye rim & iris bounds per side (+X = LeftEye / viewer-right, -X = RightEye / viewer-left)
    def _mat_side_pts(mi: int, is_left: bool) -> list[Vector]:
        vs = {vi for p in mesh.polygons if p.material_index == mi for vi in p.vertices}
        return [
            mesh.vertices[vi].co.copy()
            for vi in vs
            if (mesh.vertices[vi].co.x >= 0.0 if is_left else mesh.vertices[vi].co.x < 0.0)
        ]

    l_iris_pts = _mat_side_pts(iris_mi, True)
    r_iris_pts = _mat_side_pts(iris_mi, False)
    l_lash_pts = _mat_side_pts(eyeline_mi, True)
    r_lash_pts = _mat_side_pts(eyeline_mi, False)

    l_rim_y = min(p.y for p in l_lash_pts) if l_lash_pts else min(p.y for p in l_iris_pts)
    r_rim_y = min(p.y for p in r_lash_pts) if r_lash_pts else min(p.y for p in r_iris_pts)

    l_cx = 0.5 * (min(p.x for p in l_iris_pts) + max(p.x for p in l_iris_pts))
    l_cz = 0.5 * (min(p.z for p in l_iris_pts) + max(p.z for p in l_iris_pts))
    r_cx = 0.5 * (min(p.x for p in r_iris_pts) + max(p.x for p in r_iris_pts))
    r_cz = 0.5 * (min(p.z for p in r_iris_pts) + max(p.z for p in r_iris_pts))

    iris_rx = 0.5 * (max(p.x for p in l_iris_pts) - min(p.x for p in l_iris_pts)) * 1.04
    iris_rz = 0.5 * (max(p.z for p in l_iris_pts) - min(p.z for p in l_iris_pts)) * 1.04

    # Dish rim sits slightly behind lash rim so eyelids wrap cleanly without clipping
    l_dish_y = min(p.y for p in l_iris_pts) - 0.0002
    r_dish_y = min(p.y for p in r_iris_pts) - 0.0002
    l_center = Vector((l_cx, l_dish_y, l_cz))
    r_center = Vector((r_cx, r_dish_y, r_cz))

    # Calibrate LeftEye & RightEye bones 2.6mm behind each dish rim
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    for bname, ctr in (("LeftEye", l_center), ("RightEye", r_center)):
        b = eb.get(bname)
        if b is not None:
            b.head = Vector((ctr.x, ctr.y + 0.0026, ctr.z))
            b.tail = Vector((ctr.x, ctr.y - 0.020, ctr.z))
            b.roll = 0.0
    bpy.ops.object.mode_set(mode="OBJECT")

    # Configure EyeWhite sclera depth (-2.0mm behind dish rim center so concave iris never clips behind sclera)
    white_vs = {vi for p in mesh.polygons if p.material_index == white_mi for vi in p.vertices}
    center_white_ys = [
        mesh.vertices[vi].co.y
        for vi in white_vs
        if abs(abs(mesh.vertices[vi].co.x) - abs(l_cx)) < iris_rx * 0.9
    ]
    cur_white_ctr_y = min(center_white_ys) if center_white_ys else min(mesh.vertices[vi].co.y for vi in white_vs)
    sclera_target_y = min(l_dish_y, r_dish_y) + 0.0019
    sclera_push = max(0.0, sclera_target_y - cur_white_ctr_y)
    if sclera_push > 1e-5:
        if mesh.shape_keys:
            for kb in mesh.shape_keys.key_blocks:
                for vi in white_vs:
                    kb.data[vi].co.y += sclera_push
        for vi in white_vs:
            mesh.vertices[vi].co.y += sclera_push
        mesh.update()

    # Add Cornea material slot onto Face
    cornea_mat = _ensure_mtoon_material(
        "N00_000_00_EyeCornea_00_GLASS",
        base_color=(0.94, 0.97, 1.0, 0.09),
        shade_color=(0.88, 0.92, 1.0),
        matcap_tex=crystal_matcap,
        matcap_factor=(0.42, 0.44, 0.52),
        alpha_mode="BLEND",
        toony=0.92,
        shift=0.60,
        gi=0.95,
        outline_width=0.0,
    )
    mesh.materials.append(cornea_mat)
    cornea_mi = len(mesh.materials) - 1

    # Upgrade EyeIris (alpha_mode=MASK for crisp opaque sorting) & EyeHighlight materials
    iris_mat = mesh.materials[iris_mi]
    _ensure_mtoon_material(
        iris_mat.name,
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.96, 0.92, 0.96),
        base_tex=iris_tex,
        alpha_mode="MASK",
        alpha_cutoff=0.25,
        toony=0.92,
        shift=0.65,
        gi=0.95,
        outline_width=0.0,
    )
    hl_mat = mesh.materials[hl_mi]
    _ensure_mtoon_material(
        hl_mat.name,
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(1.0, 1.0, 1.0),
        base_tex=iris_tex,
        emissive_factor=(0.18, 0.18, 0.22),
        emissive_tex=iris_tex,
        emissive_strength=1.15,
        alpha_mode="BLEND",
        toony=0.95,
        shift=0.80,
        gi=0.95,
        outline_width=0.0,
    )

    # Record existing shape-key offsets per vertex before replacing old Iris & Highlight faces
    old_shape_names = [kb.name for kb in mesh.shape_keys.key_blocks] if mesh.shape_keys else ["Basis"]
    # Snapshot existing deltas on non-iris/non-highlight vertices so they stay 100% intact
    orig_vert_count = len(mesh.vertices)
    preserved_deltas: dict[str, list[Vector]] = {}
    if mesh.shape_keys:
        basis_kb = mesh.shape_keys.key_blocks["Basis"]
        for kb in mesh.shape_keys.key_blocks:
            if kb.name == "Basis":
                continue
            preserved_deltas[kb.name] = [
                (kb.data[i].co - basis_kb.data[i].co) for i in range(orig_vert_count)
            ]

    # Build replacement 3-part geometry in bmesh: delete old EyeIris & EyeHighlight faces
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()
    dvert_layer = bm.verts.layers.deform.verify()

    # Keep map from surviving vertex index -> old index
    v_orig_idx_layer = bm.verts.layers.int.new("orig_idx")
    for idx_v, v in enumerate(bm.verts):
        v[v_orig_idx_layer] = idx_v

    del_eye_faces = [f for f in bm.faces if f.material_index in (iris_mi, hl_mi)]
    if del_eye_faces:
        bmesh.ops.delete(bm, geom=del_eye_faces, context="FACES")
    orphan_vs = [v for v in bm.verts if len(v.link_faces) == 0]
    if orphan_vs:
        bmesh.ops.delete(bm, geom=orphan_vs, context="VERTS")

    vg_left_eye_idx = face_obj.vertex_groups["LeftEye"].index
    vg_right_eye_idx = face_obj.vertex_groups["RightEye"].index

    # Track new vertices by semantic tag so we can author exact shape keys after to_mesh()
    new_iris_l: list[tuple[bmesh.types.BMVert, int, Vector]] = []  # (vert, ring_idx, rel_offset)
    new_iris_r: list[tuple[bmesh.types.BMVert, int, Vector]] = []
    new_hl_l: list[bmesh.types.BMVert] = []
    new_hl_r: list[bmesh.types.BMVert] = []
    new_cornea_l: list[bmesh.types.BMVert] = []
    new_cornea_r: list[bmesh.types.BMVert] = []

    def _assign_eye_vg(v: bmesh.types.BMVert, vg_idx: int) -> None:
        v[v_orig_idx_layer] = -1
        v[dvert_layer][vg_idx] = 1.0

    # 1) Concave Iris Dish (16 radial x 4 concentric rings) per eye
    # Viewer-left / Character-right (x < 0) = Magenta-Pink (top-left tile uc=0.250, vc=0.750)
    # Viewer-right / Character-left (x > 0) = Amber-Gold (top-right tile uc=0.750, vc=0.750)
    radial_segs = 16
    ring_radii = [0.22, 0.45, 0.74, 1.00]
    ring_depths = [0.00135, 0.00118, 0.00062, 0.0]  # inner 2 rings extra -0.25mm pupil recess

    for is_left, ctr, vg_idx, uc_iris in (
        (True, l_center, vg_left_eye_idx, 0.7495),   # Viewer's right -> Amber-Gold
        (False, r_center, vg_right_eye_idx, 0.2495), # Viewer's left -> Magenta-Pink
    ):
        vc_iris = 0.7505
        ru_iris = 0.188
        rv_iris = 0.212

        center_v = bm.verts.new(Vector((ctr.x, ctr.y + 0.00140, ctr.z)))
        _assign_eye_vg(center_v, vg_idx)
        target_iris_list = new_iris_l if is_left else new_iris_r
        target_iris_list.append((center_v, 0, Vector((0.0, 0.0, 0.0))))

        rings: list[list[bmesh.types.BMVert]] = []
        for r_i, (rf, dy_depth) in enumerate(zip(ring_radii, ring_depths)):
            ring_vs: list[bmesh.types.BMVert] = []
            for s_i in range(radial_segs):
                ang = (s_i / radial_segs) * math.tau
                ca = math.cos(ang)
                sa = math.sin(ang)
                dx = ca * iris_rx * rf
                dz = sa * iris_rz * rf
                v = bm.verts.new(Vector((ctr.x + dx, ctr.y + dy_depth, ctr.z + dz)))
                _assign_eye_vg(v, vg_idx)
                target_iris_list.append((v, r_i + 1, Vector((dx, 0.0, dz))))
                ring_vs.append(v)
            rings.append(ring_vs)

        # Center fan + ring quads (CCW as viewed from -Y front camera so normals face -Y!)
        for s_i in range(radial_segs):
            s_next = (s_i + 1) % radial_segs
            f = bm.faces.new((center_v, rings[0][s_i], rings[0][s_next]))
            f.material_index = iris_mi
            f.smooth = True
            for lp in f.loops:
                rel_x = (lp.vert.co.x - ctr.x) / max(1e-5, iris_rx)
                rel_z = (lp.vert.co.z - ctr.z) / max(1e-5, iris_rz)
                lp[uv_layer].uv = (uc_iris + rel_x * ru_iris, vc_iris + rel_z * rv_iris)

        for r_i in range(len(rings) - 1):
            r_in = rings[r_i]
            r_out = rings[r_i + 1]
            for s_i in range(radial_segs):
                s_next = (s_i + 1) % radial_segs
                f = bm.faces.new((r_in[s_i], r_out[s_i], r_out[s_next], r_in[s_next]))
                f.material_index = iris_mi
                f.smooth = True
                for lp in f.loops:
                    rel_x = (lp.vert.co.x - ctr.x) / max(1e-5, iris_rx)
                    rel_z = (lp.vert.co.z - ctr.z) / max(1e-5, iris_rz)
                    lp[uv_layer].uv = (uc_iris + rel_x * ru_iris, vc_iris + rel_z * rv_iris)

        # 2) Convex Transparent Cornea Dome (12 radial x 3 rings, +0.55mm apex in -Y)
        c_segs = 12
        c_rings = [(0.38, -0.00048), (0.72, -0.00030), (1.02, -0.00004)]
        c_apex = bm.verts.new(Vector((ctr.x, ctr.y - 0.00055, ctr.z)))
        _assign_eye_vg(c_apex, vg_idx)
        target_cornea_list = new_cornea_l if is_left else new_cornea_r
        target_cornea_list.append(c_apex)

        cornea_rings: list[list[bmesh.types.BMVert]] = []
        for rf, dy_dome in c_rings:
            cr: list[bmesh.types.BMVert] = []
            for s_i in range(c_segs):
                ang = (s_i / c_segs) * math.tau
                v = bm.verts.new(
                    Vector((ctr.x + math.cos(ang) * iris_rx * rf, ctr.y + dy_dome, ctr.z + math.sin(ang) * iris_rz * rf))
                )
                _assign_eye_vg(v, vg_idx)
                target_cornea_list.append(v)
                cr.append(v)
            cornea_rings.append(cr)

        for s_i in range(c_segs):
            s_next = (s_i + 1) % c_segs
            f = bm.faces.new((c_apex, cornea_rings[0][s_i], cornea_rings[0][s_next]))
            f.material_index = cornea_mi
            f.smooth = True
            for lp in f.loops:
                lp[uv_layer].uv = (0.5, 0.5)
        for r_i in range(len(cornea_rings) - 1):
            c_in = cornea_rings[r_i]
            c_out = cornea_rings[r_i + 1]
            for s_i in range(c_segs):
                s_next = (s_i + 1) % c_segs
                f = bm.faces.new((c_in[s_i], c_out[s_i], c_out[s_next], c_in[s_next]))
                f.material_index = cornea_mi
                f.smooth = True
                for lp in f.loops:
                    lp[uv_layer].uv = (0.5, 0.5)

        # 3) Floating Highlight Card (+0.35mm ahead of iris rim, curved inside cornea)
        # Map cleanly onto specular highlight region in gemini_eye_iris_and_highlights.png:
        # u in [0.275, 0.458], v in [0.165, 0.368]
        hl_w = iris_rx * 0.96
        hl_h = iris_rz * 0.92
        hl_pts = [
            Vector((ctr.x - hl_w, ctr.y - 0.00028, ctr.z - hl_h)),
            Vector((ctr.x,        ctr.y - 0.00035, ctr.z - hl_h)),
            Vector((ctr.x + hl_w, ctr.y - 0.00028, ctr.z - hl_h)),
            Vector((ctr.x - hl_w, ctr.y - 0.00028, ctr.z + hl_h)),
            Vector((ctr.x,        ctr.y - 0.00035, ctr.z + hl_h)),
            Vector((ctr.x + hl_w, ctr.y - 0.00028, ctr.z + hl_h)),
        ]
        hl_uvs = [
            (0.275, 0.165), (0.366, 0.165), (0.458, 0.165),
            (0.275, 0.368), (0.366, 0.368), (0.458, 0.368),
        ]
        hl_vs: list[bmesh.types.BMVert] = []
        for p in hl_pts:
            v = bm.verts.new(p)
            _assign_eye_vg(v, vg_idx)
            hl_vs.append(v)
        target_hl_list = new_hl_l if is_left else new_hl_r
        target_hl_list.extend(hl_vs)

        for q_idxs in ((0, 1, 4, 3), (1, 2, 5, 4)):
            f = bm.faces.new([hl_vs[qi] for qi in q_idxs])
            f.material_index = hl_mi
            f.smooth = True
            for lp, qi in zip(f.loops, q_idxs):
                lp[uv_layer].uv = hl_uvs[qi]

    bm.verts.index_update()
    iris_l_indices = [(v.index, ring_i, rel) for v, ring_i, rel in new_iris_l]
    iris_r_indices = [(v.index, ring_i, rel) for v, ring_i, rel in new_iris_r]
    hl_l_indices = [v.index for v in new_hl_l]
    hl_r_indices = [v.index for v in new_hl_r]
    cornea_l_indices = [v.index for v in new_cornea_l]
    cornea_r_indices = [v.index for v in new_cornea_r]

    # Record surviving orig vertex mapping
    surviving_orig_map: dict[int, int] = {}
    for v in bm.verts:
        oi = v[v_orig_idx_layer]
        if oi >= 0:
            surviving_orig_map[v.index] = oi

    bm.verts.layers.int.remove(v_orig_idx_layer)

    # Clear old shape keys cleanly before writing updated topology, then restore preserved deltas!
    if mesh.shape_keys:
        face_obj.shape_key_clear()
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    # Rebuild Basis + all preserved VRoid shape keys + new iris/highlight hide deltas
    face_obj.shape_key_add(name="Basis", from_mix=False)
    for sk_name in old_shape_names:
        if sk_name == "Basis":
            continue
        sk = face_obj.shape_key_add(name=sk_name, from_mix=False)
        deltas = preserved_deltas.get(sk_name)
        if deltas:
            for new_vi, old_vi in surviving_orig_map.items():
                sk.data[new_vi].co += deltas[old_vi]
        # Wire hide shape keys onto new 3-part iris & highlight verts
        if sk_name == "Fcl_EYE_Iris_Hide":
            for vi, _ri, _rel in iris_l_indices + iris_r_indices:
                sk.data[vi].co.y += 0.015
        elif sk_name == "Fcl_EYE_Highlight_Hide":
            for vi in hl_l_indices + hl_r_indices:
                sk.data[vi].co.y += 0.014
        elif sk_name == "Fcl_EYE_Close":
            # Tuck highlights/cornea slightly back when fully closed to prevent eyelid poke
            for vi in hl_l_indices + hl_r_indices:
                sk.data[vi].co.y += 0.0020
        elif sk_name == "Fcl_EYE_Close_L":
            for vi in hl_l_indices:
                sk.data[vi].co.y += 0.0020
        elif sk_name == "Fcl_EYE_Close_R":
            for vi in hl_r_indices:
                sk.data[vi].co.y += 0.0020

    # Author T1 pupil & highlight morphs right here while we have exact ring indices!
    basis = face_obj.data.shape_keys.key_blocks["Basis"]

    sk_dilate = face_obj.shape_key_add(name="NEEKO_PUPIL_Dilate", from_mix=False)
    for vi, ring_i, rel in iris_l_indices + iris_r_indices:
        if ring_i in (1, 2):
            # Inner 2 pupil rings expand outward 1.28x
            sk_dilate.data[vi].co.x += rel.x * 0.28
            sk_dilate.data[vi].co.z += rel.z * 0.28

    sk_focus = face_obj.shape_key_add(name="NEEKO_PUPIL_Focus", from_mix=False)
    for vi, ring_i, rel in iris_l_indices + iris_r_indices:
        if ring_i in (1, 2):
            # Pupil pinches inward to 0.62x
            sk_focus.data[vi].co.x -= rel.x * 0.38
            sk_focus.data[vi].co.z -= rel.z * 0.38
        elif ring_i >= 3:
            # Outer iris shrinks subtly to 0.92x revealing crisp sclera ring
            sk_focus.data[vi].co.x -= rel.x * 0.08
            sk_focus.data[vi].co.z -= rel.z * 0.08

    sk_hl_x = face_obj.shape_key_add(name="NEEKO_HL_ShiftX", from_mix=False)
    sk_hl_y = face_obj.shape_key_add(name="NEEKO_HL_ShiftY", from_mix=False)
    for vi in hl_l_indices + hl_r_indices:
        sk_hl_x.data[vi].co.x += 0.00028  # ±0.28mm
        sk_hl_y.data[vi].co.z += 0.00028

    print(
        f"[Stage2Eyes] Built 3-part optical eyes: L={tuple(round(v,4) for v in l_center)}, "
        f"R={tuple(round(v,4) for v in r_center)}, iris_rx={iris_rx:.4f}, iris_rz={iris_rz:.4f}"
    )
    return l_center, r_center, iris_rx, iris_rz


# ---------------------------------------------------------------------------
# 3. T1 Custom Micro-Expression Shape Keys, Blush, VFX & 18+ Presets
# ---------------------------------------------------------------------------

def _author_t1_shape_keys_and_vfx(
    arm: bpy.types.Object,
    face_obj: bpy.types.Object,
    l_eye: Vector,
    r_eye: Vector,
    prep_dir: Path,
    out_tex_dir: Path,
) -> None:
    mesh = face_obj.data
    sk_blocks = mesh.shape_keys.key_blocks
    basis = sk_blocks["Basis"]

    mat_names = [m.name.lower() if m else "" for m in mesh.materials]
    skin_mi = next(i for i, n in enumerate(mat_names) if "face_00_skin" in n)
    eyeline_mi = next(i for i, n in enumerate(mat_names) if "faceeyeline" in n)
    brow_mi = next(i for i, n in enumerate(mat_names) if "facebrow" in n)
    mouth_mi = next(i for i, n in enumerate(mat_names) if "facemouth" in n)

    skin_vset = {vi for p in mesh.polygons if p.material_index == skin_mi for vi in p.vertices}
    lash_vset = {vi for p in mesh.polygons if p.material_index == eyeline_mi for vi in p.vertices}
    brow_vset = {vi for p in mesh.polygons if p.material_index == brow_mi for vi in p.vertices}
    mouth_vset = {vi for p in mesh.polygons if p.material_index == mouth_mi for vi in p.vertices}

    eye_mid_z = 0.5 * (l_eye.z + r_eye.z)
    mouth_z = sum(basis.data[vi].co.z for vi in mouth_vset) / max(1, len(mouth_vset))
    nose_y = min(basis.data[vi].co.y for vi in skin_vset)

    def _new_sk(name: str) -> bpy.types.ShapeKey:
        if name in sk_blocks:
            face_obj.shape_key_remove(sk_blocks[name])
        return face_obj.shape_key_add(name=name, from_mix=False)

    # 1) eyeSquintL / R (Duchenne lower-lid +1.5mm lift & upper-cheek bulge)
    for side_tag, is_left, eye_ctr in (("L", True, l_eye), ("R", False, r_eye)):
        sk = _new_sk(f"NEEKO_EYE_Squint_{side_tag}")
        src_fun = sk_blocks.get(f"Fcl_EYE_Fun")
        for vi in range(len(basis.data)):
            co = basis.data[vi].co
            if (is_left and co.x < -0.002) or (not is_left and co.x > 0.002):
                continue
            dx = abs(co.x - eye_ctr.x)
            dz_low = co.z - (eye_ctr.z - 0.012)
            if dx < 0.026 and -0.018 < dz_low < 0.014 and co.y < eye_ctr.y + 0.018:
                fall = max(0.0, (1.0 - dx / 0.026) * (1.0 - abs(dz_low) / 0.018))
                sk.data[vi].co.z += 0.0015 * fall
                sk.data[vi].co.y -= 0.0010 * fall
            if src_fun and vi in skin_vset | lash_vset:
                sk.data[vi].co += (src_fun.data[vi].co - basis.data[vi].co) * 0.25

    # 2) eyeWideL / R (upper lid +1.8mm lift without mouth open)
    for side_tag, is_left, eye_ctr in (("L", True, l_eye), ("R", False, r_eye)):
        sk = _new_sk(f"NEEKO_EYE_Wide_{side_tag}")
        src_spr = sk_blocks.get("Fcl_EYE_Spread") or sk_blocks.get("Fcl_EYE_Surprised")
        for vi in range(len(basis.data)):
            co = basis.data[vi].co
            if (is_left and co.x < -0.002) or (not is_left and co.x > 0.002):
                continue
            if src_spr and vi in skin_vset | lash_vset:
                sk.data[vi].co += (src_spr.data[vi].co - basis.data[vi].co) * 0.72
            dx = abs(co.x - eye_ctr.x)
            dz_up = co.z - (eye_ctr.z + 0.010)
            if vi in skin_vset | lash_vset and dx < 0.024 and -0.006 < dz_up < 0.016 and co.y < eye_ctr.y + 0.016:
                fall = max(0.0, (1.0 - dx / 0.024) * (1.0 - abs(dz_up - 0.004) / 0.014))
                sk.data[vi].co.z += 0.0018 * fall

    # 3) jito_half_lid (flat horizontal 42% upper-lid drop)
    sk_jito = _new_sk("NEEKO_EYE_Jito")
    src_close = sk_blocks.get("Fcl_EYE_Close")
    for vi in range(len(basis.data)):
        if src_close and vi in skin_vset | lash_vset:
            co = basis.data[vi].co
            # Only upper lid region above eye center
            if co.z >= eye_mid_z - 0.002:
                sk_jito.data[vi].co += (src_close.data[vi].co - basis.data[vi].co) * 0.44

    # 4) Brow T1 keys: browInnerUp, browOuterUpL/R, browDownL/R
    sk_bin = _new_sk("NEEKO_BRW_InnerUp")
    sk_bout_l = _new_sk("NEEKO_BRW_OuterUp_L")
    sk_bout_r = _new_sk("NEEKO_BRW_OuterUp_R")
    sk_bdn_l = _new_sk("NEEKO_BRW_Down_L")
    sk_bdn_r = _new_sk("NEEKO_BRW_Down_R")
    for vi in brow_vset | skin_vset:
        co = basis.data[vi].co
        if co.y > l_eye.y + 0.015:
            continue
        if eye_mid_z + 0.014 < co.z < eye_mid_z + 0.052:
            ax = abs(co.x)
            if 0.008 < ax < 0.032:
                w_in = _smoothstep(0.032, 0.016, ax)
                sk_bin.data[vi].co.z += 0.0022 * w_in
            if 0.024 < ax < 0.068:
                w_out = _smoothstep(0.024, 0.044, ax)
                if co.x >= 0.0:
                    sk_bout_l.data[vi].co.z += 0.0020 * w_out
                else:
                    sk_bout_r.data[vi].co.z += 0.0020 * w_out
            if 0.010 < ax < 0.064:
                w_dn = _smoothstep(0.064, 0.024, ax)
                if co.x >= 0.0:
                    sk_bdn_l.data[vi].co.z -= 0.0020 * w_dn
                else:
                    sk_bdn_r.data[vi].co.z -= 0.0020 * w_dn

    # 5) cat_smile (:3 twin-arc cat mouth)
    sk_cat = _new_sk("NEEKO_MTH_CatSmile")
    src_fung = sk_blocks.get("Fcl_MTH_SkinFung") or sk_blocks.get("Fcl_MTH_Fun")
    for vi in range(len(basis.data)):
        if src_fung:
            sk_cat.data[vi].co += (src_fung.data[vi].co - basis.data[vi].co) * 0.85
        co = basis.data[vi].co
        if vi in mouth_vset | skin_vset and abs(co.z - mouth_z) < 0.012 and co.y < nose_y + 0.030:
            ax = abs(co.x)
            if ax < 0.005:
                # subtle philtrum dip
                sk_cat.data[vi].co.z -= 0.0009 * (1.0 - ax / 0.005)
            elif 0.010 < ax < 0.028:
                # crisp upturned :3 corners
                tc = max(0.0, 1.0 - abs(ax - 0.019) / 0.009) * (1.0 - abs(co.z - mouth_z) / 0.012)
                sk_cat.data[vi].co.z += 0.0024 * tc

    # 6) Upgraded NEEKO_POUT & NEEKO_SMIRK
    sk_pout = _new_sk("NEEKO_POUT")
    for src_name, w in (("Fcl_BRW_Angry", 0.52), ("Fcl_MTH_Small", 0.48), ("Fcl_MTH_Close", 0.32), ("Fcl_MTH_Up", 0.22)):
        src = sk_blocks.get(src_name)
        if src:
            for i in range(len(basis.data)):
                sk_pout.data[i].co += (src.data[i].co - basis.data[i].co) * w
    for vi in skin_vset:
        co = basis.data[vi].co
        ax = abs(co.x)
        dz = abs(co.z - (mouth_z + 0.008))
        if 0.016 < ax < 0.068 and dz < 0.028 and co.y < nose_y + 0.038:
            fall = max(0.0, (1.0 - abs(ax - 0.042) / 0.026) * (1.0 - dz / 0.028))
            sk_pout.data[vi].co.y -= 0.0046 * fall
            sk_pout.data[vi].co.x += math.copysign(0.0032 * fall, co.x)

    sk_smirk = _new_sk("NEEKO_SMIRK")
    src_fun_m = sk_blocks.get("Fcl_MTH_Fun") or sk_blocks.get("Fcl_MTH_Joy")
    src_brw_f = sk_blocks.get("Fcl_BRW_Fun")
    src_brw_a = sk_blocks.get("Fcl_BRW_Angry")
    src_eye_f = sk_blocks.get("Fcl_EYE_Fun")
    for i in range(len(basis.data)):
        co = basis.data[i].co
        asym_m = 0.72 if co.x >= 0.0 else 0.12
        if src_fun_m:
            sk_smirk.data[i].co += (src_fun_m.data[i].co - basis.data[i].co) * asym_m
        if src_brw_f and co.x >= 0.0:
            sk_smirk.data[i].co += (src_brw_f.data[i].co - basis.data[i].co) * 0.42
        if src_brw_a and co.x < 0.0:
            sk_smirk.data[i].co += (src_brw_a.data[i].co - basis.data[i].co) * 0.28
        if src_eye_f and co.x >= 0.0:
            sk_smirk.data[i].co += (src_eye_f.data[i].co - basis.data[i].co) * 0.18
        if 0.005 < co.x < 0.036 and abs(co.z - mouth_z) < 0.015 and co.y < nose_y + 0.028:
            tc = max(0.0, (1.0 - abs(co.x - 0.020) / 0.018) * (1.0 - abs(co.z - mouth_z) / 0.015))
            sk_smirk.data[i].co.z += 0.0038 * tc
            sk_smirk.data[i].co.x += 0.0018 * tc

    # 7) Build Neeko_Blush mesh & material
    bw, bh = 128, 64
    blush_buf = [0.0] * (bw * bh * 4)
    for y in range(bh):
        vy = y / (bh - 1)
        for x in range(bw):
            ux = x / (bw - 1)
            dx = (ux - 0.5) / 0.42
            dy = (vy - 0.5) / 0.36
            fall = max(0.0, 1.0 - (dx * dx + dy * dy))
            stroke = 0.55 + 0.45 * math.sin((ux * 9.0 + vy * 3.0) * math.pi)
            alpha = min(1.0, pow(fall, 1.4) * (0.45 + 0.55 * max(0.0, stroke)))
            idx = (y * bw + x) * 4
            blush_buf[idx : idx + 4] = [1.0, 0.42, 0.55, alpha * 0.85]
    blush_img = bpy.data.images.get("Neeko_Blush_Tex") or bpy.data.images.new(
        "Neeko_Blush_Tex", width=bw, height=bh, alpha=True
    )
    blush_img.colorspace_settings.name = "sRGB"
    blush_img.pixels.foreach_set(blush_buf)
    _save_and_pack_image(blush_img, out_tex_dir, "Neeko_Blush_Tex.png")

    mat_blush = _ensure_mtoon_material(
        "Neeko_Blush_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.96, 0.55, 0.62),
        base_tex=blush_img,
        alpha_mode="BLEND",
        shift=0.50,
        gi=0.95,
        outline_width=0.0,
    )
    old_blush = bpy.data.objects.get("Neeko_Blush")
    if old_blush:
        bpy.data.objects.remove(old_blush, do_unlink=True)
    bm_b = bmesh.new()
    uv_b = bm_b.loops.layers.uv.verify()
    cheek_y = l_eye.y - 0.008
    cheek_z = eye_mid_z - 0.030
    for side in (-1.0, 1.0):
        x_in = side * (abs(l_eye.x) * 0.72)
        x_out = side * (abs(l_eye.x) * 1.48)
        y_out = cheek_y + 0.011
        pts = (
            [Vector((x_out, y_out, cheek_z - 0.008)), Vector((x_in, cheek_y, cheek_z - 0.008)),
             Vector((x_in, cheek_y, cheek_z + 0.008)), Vector((x_out, y_out, cheek_z + 0.008))]
            if side < 0
            else [Vector((x_in, cheek_y, cheek_z - 0.008)), Vector((x_out, y_out, cheek_z - 0.008)),
                  Vector((x_out, y_out, cheek_z + 0.008)), Vector((x_in, cheek_y, cheek_z + 0.008))]
        )
        vs = [bm_b.verts.new(p) for p in pts]
        f = bm_b.faces.new(vs)
        for lp, uv_val in zip(f.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
            lp[uv_b].uv = uv_val
    bmesh.ops.recalc_face_normals(bm_b, faces=bm_b.faces)
    m_b = bpy.data.meshes.new("Neeko_Blush_Mesh")
    bm_b.to_mesh(m_b)
    bm_b.free()
    m_b.materials.append(mat_blush)
    obj_b = bpy.data.objects.new("Neeko_Blush", m_b)
    arm.users_collection[0].objects.link(obj_b)
    obj_b.parent = arm
    obj_b.vertex_groups.new(name="Head").add(list(range(len(m_b.vertices))), 1.0, "REPLACE")
    obj_b.modifiers.new(name="Armature", type="ARMATURE").object = arm
    sk_bb = obj_b.shape_key_add(name="Basis", from_mix=False)
    for v in sk_bb.data:
        v.co.y += 0.018
    sk_bn = obj_b.shape_key_add(name="NEEKO_BLUSH", from_mix=False)
    for v in sk_bn.data:
        v.co.y -= 0.023

    # 8) Build Neeko_VFX using Neeko_VFX_Atlas_v3.png (4x2 grid)
    # Row 1 (v=0.5..1.0): col0=anger, col1=question, col2=bulb, col3=star_sparkle
    # Row 0 (v=0.0..0.5): col0=star_eyes, col1=dark_eyes, col2=spiral_eyes, col3=tear_glint
    vfx_img = _load_prep_image(prep_dir, "Neeko_VFX_Atlas_v3.png", "sRGB")
    mat_vfx = _ensure_mtoon_material(
        "Neeko_VFX_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.96, 0.94, 0.98),
        base_tex=vfx_img,
        emissive_factor=(0.78, 0.74, 0.88),
        emissive_tex=vfx_img,
        emissive_strength=1.65,
        alpha_mode="BLEND",
        shift=0.60,
        gi=0.95,
        outline_width=0.0,
    )
    old_vfx = bpy.data.objects.get("Neeko_VFX")
    if old_vfx:
        bpy.data.objects.remove(old_vfx, do_unlink=True)

    head_b = arm.data.bones.get("Head")
    head_y = head_b.head_local.y if head_b else 0.0
    hair_obj = bpy.data.objects.get("Core_Hair")
    hair_top_z = max((v.co.z for v in hair_obj.data.vertices), default=1.45) if hair_obj else 1.45

    bm_v = bmesh.new()
    uv_v = bm_v.loops.layers.uv.verify()
    park_l = Vector((l_eye.x, head_y + 0.015, l_eye.z))
    park_r = Vector((r_eye.x, head_y + 0.015, r_eye.z))
    park_h = Vector((0.0, head_y + 0.015, eye_mid_z))

    def _add_parked_quad(center: Vector, col: int, row: int) -> list[bmesh.types.BMVert]:
        u0, u1 = col / 4.0 + 0.008, (col + 1) / 4.0 - 0.008
        v0, v1 = row / 2.0 + 0.008, (row + 1) / 2.0 - 0.008
        vs = [bm_v.verts.new(center) for _ in range(4)]
        f = bm_v.faces.new(vs)
        for lp, uv_val in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
            lp[uv_v].uv = uv_val
        return vs

    star_l = _add_parked_quad(park_l, 0, 0)
    star_r = _add_parked_quad(park_r, 0, 0)
    dark_l = _add_parked_quad(park_l, 1, 0)
    dark_r = _add_parked_quad(park_r, 1, 0)
    spir_l = _add_parked_quad(park_l, 2, 0)
    spir_r = _add_parked_quad(park_r, 2, 0)
    tear_l = _add_parked_quad(park_l, 3, 0)
    tear_r = _add_parked_quad(park_r, 3, 0)
    anger_q = _add_parked_quad(park_h, 0, 1)
    quest_q = _add_parked_quad(park_h, 1, 1)
    bulb_q = _add_parked_quad(park_h, 2, 1)

    bm_v.verts.index_update()
    idx_groups = {
        "star_l": [v.index for v in star_l],
        "star_r": [v.index for v in star_r],
        "dark_l": [v.index for v in dark_l],
        "dark_r": [v.index for v in dark_r],
        "spir_l": [v.index for v in spir_l],
        "spir_r": [v.index for v in spir_r],
        "tear_l": [v.index for v in tear_l],
        "tear_r": [v.index for v in tear_r],
        "anger": [v.index for v in anger_q],
        "quest": [v.index for v in quest_q],
        "bulb": [v.index for v in bulb_q],
    }
    m_v = bpy.data.meshes.new("Neeko_VFX_Mesh")
    bm_v.to_mesh(m_v)
    bm_v.free()
    m_v.materials.append(mat_vfx)
    obj_v = bpy.data.objects.new("Neeko_VFX", m_v)
    arm.users_collection[0].objects.link(obj_v)
    obj_v.parent = arm

    vg_le = obj_v.vertex_groups.new(name="LeftEye")
    vg_re = obj_v.vertex_groups.new(name="RightEye")
    vg_hd = obj_v.vertex_groups.new(name="Head")
    for k in ("star_l", "dark_l", "spir_l", "tear_l"):
        vg_le.add(idx_groups[k], 1.0, "REPLACE")
    for k in ("star_r", "dark_r", "spir_r", "tear_r"):
        vg_re.add(idx_groups[k], 1.0, "REPLACE")
    for k in ("anger", "quest", "bulb"):
        vg_hd.add(idx_groups[k], 1.0, "REPLACE")
    obj_v.modifiers.new(name="Armature", type="ARMATURE").object = arm
    obj_v.shape_key_add(name="Basis", from_mix=False)

    def _set_quad_pose(sk_name: str, pairs: list[tuple[list[int], Vector, float, float]]) -> None:
        sk = obj_v.shape_key_add(name=sk_name, from_mix=False)
        for idxs, c, hx, hz in pairs:
            coords = [
                Vector((c.x - hx, c.y, c.z - hz)),
                Vector((c.x + hx, c.y, c.z - hz)),
                Vector((c.x + hx, c.y, c.z + hz)),
                Vector((c.x - hx, c.y, c.z + hz)),
            ]
            for vi, tgt in zip(idxs, coords):
                sk.data[vi].co = tgt

    vfx_eye_y = l_eye.y - 0.00042
    _set_quad_pose("VFX_STAR_EYES", [
        (idx_groups["star_l"], Vector((l_eye.x, vfx_eye_y, l_eye.z)), 0.015, 0.015),
        (idx_groups["star_r"], Vector((r_eye.x, vfx_eye_y, r_eye.z)), 0.015, 0.015),
    ])
    _set_quad_pose("VFX_DARK_EYES", [
        (idx_groups["dark_l"], Vector((l_eye.x, vfx_eye_y, l_eye.z)), 0.014, 0.016),
        (idx_groups["dark_r"], Vector((r_eye.x, vfx_eye_y, r_eye.z)), 0.014, 0.016),
    ])
    _set_quad_pose("VFX_SPIRAL_EYES", [
        (idx_groups["spir_l"], Vector((l_eye.x, vfx_eye_y, l_eye.z)), 0.014, 0.015),
        (idx_groups["spir_r"], Vector((r_eye.x, vfx_eye_y, r_eye.z)), 0.014, 0.015),
    ])
    _set_quad_pose("VFX_TEAR_GLINT", [
        (idx_groups["tear_l"], Vector((l_eye.x, vfx_eye_y - 0.0002, l_eye.z - 0.0112)), 0.014, 0.007),
        (idx_groups["tear_r"], Vector((r_eye.x, vfx_eye_y - 0.0002, r_eye.z - 0.0112)), 0.014, 0.007),
    ])
    _set_quad_pose("VFX_ANGER", [
        (idx_groups["anger"], Vector((-0.056, nose_y - 0.008, eye_mid_z + 0.055)), 0.015, 0.015),
    ])
    _set_quad_pose("VFX_QUESTION", [
        (idx_groups["quest"], Vector((-0.115, head_y - 0.01, hair_top_z + 0.045)), 0.026, 0.026),
    ])
    _set_quad_pose("VFX_BULB", [
        (idx_groups["bulb"], Vector((0.0, head_y - 0.01, hair_top_z + 0.055)), 0.030, 0.030),
    ])

    # 9) Register ALL 18 VRM 1.0 standard presets + all custom expressions
    vrm1 = arm.data.vrm_addon_extension.vrm1
    preset = vrm1.expressions.preset

    def _set_preset_binds(attr: str, binds: list[tuple[str, str, float]], override_mouth: str = "none") -> None:
        expr = getattr(preset, attr)
        expr.morph_target_binds.clear()
        expr.override_mouth = override_mouth
        for mesh_name, sk_name, w in binds:
            obj = bpy.data.objects.get(mesh_name)
            if obj and obj.data.shape_keys and sk_name in obj.data.shape_keys.key_blocks:
                b = expr.morph_target_binds.add()
                b.node.mesh_object_name = mesh_name
                b.index = sk_name
                b.weight = w

    _set_preset_binds("neutral", [("Face", "Fcl_ALL_Neutral", 1.0)])
    _set_preset_binds("happy", [("Face", "Fcl_ALL_Joy", 0.85), ("Face", "NEEKO_MTH_CatSmile", 0.45)], "blend")
    _set_preset_binds("angry", [("Face", "Fcl_ALL_Angry", 1.0)], "blend")
    _set_preset_binds("sad", [("Face", "Fcl_ALL_Sorrow", 1.0)], "blend")
    _set_preset_binds("relaxed", [("Face", "Fcl_ALL_Fun", 0.85), ("Face", "NEEKO_MTH_CatSmile", 0.25)], "blend")
    _set_preset_binds("surprised", [("Face", "Fcl_ALL_Surprised", 0.90), ("Face", "NEEKO_PUPIL_Focus", 0.40)], "blend")
    _set_preset_binds("blink", [("Face", "Fcl_EYE_Close", 1.0)])
    _set_preset_binds("blink_left", [("Face", "Fcl_EYE_Close_L", 1.0)])
    _set_preset_binds("blink_right", [("Face", "Fcl_EYE_Close_R", 1.0)])
    _set_preset_binds("aa", [("Face", "Fcl_MTH_A", 1.0)])
    _set_preset_binds("ih", [("Face", "Fcl_MTH_I", 1.0)])
    _set_preset_binds("ou", [("Face", "Fcl_MTH_U", 1.0)])
    _set_preset_binds("ee", [("Face", "Fcl_MTH_E", 1.0)])
    _set_preset_binds("oh", [("Face", "Fcl_MTH_O", 1.0)])
    # Ensure LookAt presets exist with subtle corrective lid/highlight binds
    _set_preset_binds("look_up", [("Face", "NEEKO_EYE_Wide_L", 0.14), ("Face", "NEEKO_EYE_Wide_R", 0.14)])
    _set_preset_binds("look_down", [("Face", "NEEKO_EYE_Jito", 0.16)])
    _set_preset_binds("look_left", [("Face", "NEEKO_HL_ShiftX", -0.25)])
    _set_preset_binds("look_right", [("Face", "NEEKO_HL_ShiftX", 0.25)])

    # Custom expressions (23 total: 9 core VFX/stylized + 14 T1 micro-channels)
    vrm1.expressions.custom.clear()

    def _add_custom(name: str, binds: list[tuple[str, str, float]], override_mouth: str = "none") -> None:
        c = vrm1.expressions.custom.add()
        c.custom_name = name
        c.override_mouth = override_mouth
        for mesh_name, sk_name, w in binds:
            obj = bpy.data.objects.get(mesh_name)
            if obj and obj.data.shape_keys and sk_name in obj.data.shape_keys.key_blocks:
                b = c.morph_target_binds.add()
                b.node.mesh_object_name = mesh_name
                b.index = sk_name
                b.weight = w

    _add_custom("blush", [("Neeko_Blush", "NEEKO_BLUSH", 1.0)])
    _add_custom("pout", [("Face", "NEEKO_POUT", 1.0)], "blend")
    _add_custom("smirk", [("Face", "NEEKO_SMIRK", 1.0)], "blend")
    _add_custom("star_eyes", [("Neeko_VFX", "VFX_STAR_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0)])
    _add_custom("dark_eyes", [("Neeko_VFX", "VFX_DARK_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0), ("Face", "Fcl_EYE_Iris_Hide", 0.85)])
    _add_custom("spiral_eyes", [("Neeko_VFX", "VFX_SPIRAL_EYES", 1.0), ("Face", "Fcl_EYE_Highlight_Hide", 1.0), ("Face", "Fcl_EYE_Iris_Hide", 1.0)])
    _add_custom("tear_glint", [("Neeko_VFX", "VFX_TEAR_GLINT", 1.0)])
    _add_custom("vfx_anger", [("Neeko_VFX", "VFX_ANGER", 1.0)])
    _add_custom("vfx_question", [("Neeko_VFX", "VFX_QUESTION", 1.0)])
    _add_custom("vfx_bulb", [("Neeko_VFX", "VFX_BULB", 1.0)])
    _add_custom("eyeSquintL", [("Face", "NEEKO_EYE_Squint_L", 1.0)])
    _add_custom("eyeSquintR", [("Face", "NEEKO_EYE_Squint_R", 1.0)])
    _add_custom("eyeWideL", [("Face", "NEEKO_EYE_Wide_L", 1.0)])
    _add_custom("eyeWideR", [("Face", "NEEKO_EYE_Wide_R", 1.0)])
    _add_custom("jito_half_lid", [("Face", "NEEKO_EYE_Jito", 1.0)])
    _add_custom("pupil_dilate", [("Face", "NEEKO_PUPIL_Dilate", 1.0)])
    _add_custom("pupil_focus", [("Face", "NEEKO_PUPIL_Focus", 1.0)])
    _add_custom("browInnerUp", [("Face", "NEEKO_BRW_InnerUp", 1.0)])
    _add_custom("browOuterUpL", [("Face", "NEEKO_BRW_OuterUp_L", 1.0)])
    _add_custom("browOuterUpR", [("Face", "NEEKO_BRW_OuterUp_R", 1.0)])
    _add_custom("browDownL", [("Face", "NEEKO_BRW_Down_L", 1.0)])
    _add_custom("browDownR", [("Face", "NEEKO_BRW_Down_R", 1.0)])
    _add_custom("cat_smile", [("Face", "NEEKO_MTH_CatSmile", 1.0)], "blend")


# ---------------------------------------------------------------------------
# 4. De-Light / Cel-Grade Textures, 6-Tier MToon, Outlines, 透眉 & Normals
# ---------------------------------------------------------------------------

def _delight_and_cel_grade_albedo(
    albedo_img: bpy.types.Image,
    orm_img: bpy.types.Image | None,
    out_dir: Path,
    out_name: str,
    is_outfit_b: bool = False,
) -> bpy.types.Image:
    """De-light baked PBR albedo using ORM ambient occlusion + anime cel saturation grading."""
    w, h = albedo_img.size[0], albedo_img.size[1]
    buf = np.empty(w * h * 4, dtype=np.float32)
    albedo_img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, 4))
    rgb = np.clip(arr[:, :, :3], 0.0, 1.0)

    # Subtle de-lighting: recover crushed baked shadows using AO channel from ORM without washing out hair
    if orm_img is not None and orm_img.size[0] == w and orm_img.size[1] == h:
        obuf = np.empty(w * h * 4, dtype=np.float32)
        orm_img.pixels.foreach_get(obuf)
        ao = np.clip(obuf.reshape((h, w, 4))[:, :, 0], 0.30, 1.0)[:, :, None]
        rgb = np.clip(rgb / np.power(ao, 0.18), 0.0, 1.0)

    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin
    v = cmax
    s = np.where(cmax > 1e-6, delta / np.maximum(cmax, 1e-6), 0.0)

    hh = np.zeros_like(cmax)
    nz = delta > 1e-6
    rm = nz & (cmax == r)
    gm = nz & (cmax == g) & (~rm)
    bm = nz & (~rm) & (~gm)
    hh[rm] = ((g[rm] - b[rm]) / delta[rm]) % 6.0
    hh[gm] = ((b[gm] - r[gm]) / delta[gm]) + 2.0
    hh[bm] = ((r[bm] - g[bm]) / delta[bm]) + 4.0
    hh = (hh / 6.0) % 1.0

    # Protect porcelain skin & white lace/frills from hue shifting
    w_white = (1.0 - _np_smoothstep(0.05, 0.14, s)) * _np_smoothstep(0.72, 0.86, v)
    is_warm = np.where((hh < 0.12) | (hh > 0.92), 1.0, 0.0)
    w_skin = is_warm * (1.0 - _np_smoothstep(0.24, 0.40, s)) * _np_smoothstep(0.62, 0.76, v)
    w_grade = 1.0 - np.clip(np.maximum(w_white, w_skin), 0.0, 1.0)

    w_hair = w_grade * _np_smoothstep(0.54, 0.60, hh) * (1.0 - _np_smoothstep(0.92, 0.98, hh)) * _np_smoothstep(0.38, 0.54, v)
    w_dark_cloth = w_grade * (1.0 - _np_smoothstep(0.38, 0.58, v))
    w_gold = w_grade * _np_smoothstep(0.05, 0.09, hh) * (1.0 - _np_smoothstep(0.16, 0.22, hh)) * _np_smoothstep(0.10, 0.22, s)
    w_cyan = w_grade * _np_smoothstep(0.44, 0.48, hh) * (1.0 - _np_smoothstep(0.55, 0.60, hh)) * _np_smoothstep(0.18, 0.35, s)

    s_new = np.clip(s * (1.0 + w_grade * 0.24 + w_hair * 0.30 + w_dark_cloth * 0.12 + w_cyan * 0.22) + w_hair * 0.06 + w_dark_cloth * 0.025, 0.0, 0.96)
    gamma = 1.0 + w_dark_cloth * (0.18 if not is_outfit_b else 0.15) + w_hair * 0.14 - w_cyan * 0.08
    v_new = np.power(v, gamma)
    v_new = np.where(w_white > 0.5, np.clip(v * 1.03, 0.0, 1.0), v_new)
    v_new = np.clip(v_new + w_cyan * 0.07, 0.0, 1.0)

    h6 = hh * 6.0
    i = np.floor(h6).astype(np.int32) % 6
    f = h6 - np.floor(h6)
    p = v_new * (1.0 - s_new)
    q = v_new * (1.0 - f * s_new)
    t = v_new * (1.0 - (1.0 - f) * s_new)

    r_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [v_new, q, p, p, t, v_new])
    g_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [t, v_new, v_new, q, p, p])
    b_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [p, p, t, v_new, v_new, q])

    out_arr = np.ones((h, w, 4), dtype=np.float32)
    out_arr[:, :, 0] = np.clip(r_out, 0.0, 1.0)
    out_arr[:, :, 1] = np.clip(g_out, 0.0, 1.0)
    out_arr[:, :, 2] = np.clip(b_out, 0.0, 1.0)
    out_arr[:, :, 3] = arr[:, :, 3]

    out_img = bpy.data.images.get(out_name) or bpy.data.images.new(out_name, width=w, height=h, alpha=True)
    if out_img.size[0] != w or out_img.size[1] != h:
        out_img.scale(w, h)
    out_img.colorspace_settings.name = "sRGB"
    out_img.pixels.foreach_set(out_arr.ravel())
    out_img.update()
    _save_and_pack_image(out_img, out_dir, out_name)
    return out_img


def _create_hair_angel_ring_matcap(out_dir: Path) -> bpy.types.Image:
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
                ring = math.exp(-pow((ny - 0.30) / 0.09, 2.0)) * (1.0 - 0.35 * abs(nx))
                nz = math.sqrt(max(0.0, 1.0 - r2))
                rim = 0.16 * pow(1.0 - nz, 2.2)
                val = min(1.0, 0.42 * ring + rim)
            buf[idx : idx + 4] = [val * 0.78, val * 0.90, val * 1.0, 1.0]
    img = bpy.data.images.get("Neeko_Hair_AngelRing_MatCap") or bpy.data.images.new(
        "Neeko_Hair_AngelRing_MatCap", width=w, height=h, alpha=True
    )
    img.colorspace_settings.name = "sRGB"
    img.pixels.foreach_set(buf)
    return _save_and_pack_image(img, out_dir, "Neeko_Hair_AngelRing_MatCap.png")


def _create_face_outline_mask(face_obj: bpy.types.Object, out_dir: Path) -> bpy.types.Image:
    """Create 256x256 outline mask + `Col_OutlineWeight` color attribute suppressing eyes/mouth/nose."""
    w, h = 256, 256
    buf = [1.0] * (w * h * 4)
    mesh = face_obj.data
    uv_layer = mesh.uv_layers.active
    skin_mats = {i for i, m in enumerate(mesh.materials) if m and "face_00_skin" in m.name.lower()}

    suppress_uvs: list[tuple[float, float]] = []
    if uv_layer and skin_mats:
        skin_coords = [
            mesh.vertices[vi].co
            for p in mesh.polygons
            if p.material_index in skin_mats
            for vi in p.vertices
        ]
        min_z, max_z = min(c.z for c in skin_coords), max(c.z for c in skin_coords)
        min_y = min(c.y for c in skin_coords)

        # Also encode Col_OutlineWeight vertex color attribute
        col_attr = mesh.color_attributes.get("Col_OutlineWeight") or mesh.color_attributes.new(
            name="Col_OutlineWeight", type="BYTE_COLOR", domain="CORNER"
        )
        for p in mesh.polygons:
            is_skin = p.material_index in skin_mats
            for li in p.loop_indices:
                vco = mesh.vertices[mesh.loops[li].vertex_index].co
                in_center_face = (
                    abs(vco.x) < 0.048
                    and vco.y < min_y + 0.045
                    and (min_z + 0.016) < vco.z < (min_z + 0.68 * (max_z - min_z))
                )
                weight = 0.03 if (not is_skin or in_center_face) else 1.0
                col_attr.data[li].color = (weight, weight, weight, 1.0)
                if is_skin and in_center_face:
                    uv = uv_layer.data[li].uv
                    suppress_uvs.append((uv.x % 1.0, uv.y % 1.0))

    if suppress_uvs:
        u0 = max(0.24, min(u for u, _ in suppress_uvs) - 0.04)
        u1 = min(0.76, max(u for u, _ in suppress_uvs) + 0.04)
        v0 = max(0.14, min(v for _, v in suppress_uvs) - 0.04)
        v1 = min(0.62, max(v for _, v in suppress_uvs) + 0.04)
    else:
        u0, u1, v0, v1 = 0.28, 0.72, 0.16, 0.58

    uc, vc = 0.5 * (u0 + u1), 0.5 * (v0 + v1)
    ru, rv = max(0.05, 0.5 * (u1 - u0)), max(0.05, 0.5 * (v1 - v0))
    for y in range(h):
        vy = y / (h - 1)
        for x in range(w):
            ux = x / (w - 1)
            d = math.sqrt(((ux - uc) / ru) ** 2 + ((vy - vc) / rv) ** 2)
            if d < 1.0:
                t = max(0.0, min(1.0, (d - 0.55) / 0.45))
                val = 0.04 + 0.96 * (t * t * (3.0 - 2.0 * t))
            else:
                val = 1.0
            idx = (y * w + x) * 4
            buf[idx : idx + 4] = [val, val, val, 1.0]

    img = bpy.data.images.get("Neeko_Face_OutlineMask") or bpy.data.images.new(
        "Neeko_Face_OutlineMask", width=w, height=h, alpha=True
    )
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(buf)
    return _save_and_pack_image(img, out_dir, "Neeko_Face_OutlineMask.png")


def _apply_shape_key_safe_face_normal_transfer(arm: bpy.types.Object, face_obj: bpy.types.Object) -> None:
    """Apply smooth anime face normals via VG_FaceNormalSmooth (0.48 nose bridge) non-destructively."""
    mesh = face_obj.data
    skin_mats = {i for i, m in enumerate(mesh.materials) if m and "face_00_skin" in m.name.lower()}
    skin_vs = {vi for p in mesh.polygons if p.material_index in skin_mats for vi in p.vertices}
    non_skin_vs = {vi for p in mesh.polygons if p.material_index not in skin_mats for vi in p.vertices}
    pure_skin = skin_vs - non_skin_vs
    if not pure_skin:
        return

    coords = [mesh.vertices[vi].co for vi in pure_skin]
    min_x, max_x = min(c.x for c in coords), max(c.x for c in coords)
    min_y, max_y = min(c.y for c in coords), max(c.y for c in coords)
    min_z, max_z = min(c.z for c in coords), max(c.z for c in coords)
    cx, cy, cz = 0.5 * (min_x + max_x), 0.5 * (min_y + max_y), 0.5 * (min_z + max_z)

    eye_l = arm.data.bones.get("LeftEye")
    eye_z = eye_l.head_local.z if eye_l else (min_z + 0.55 * (max_z - min_z))

    vg = face_obj.vertex_groups.get("VG_FaceNormalSmooth") or face_obj.vertex_groups.new(name="VG_FaceNormalSmooth")
    vg.remove(list(range(len(mesh.vertices))))
    for vi in pure_skin:
        co = mesh.vertices[vi].co
        w = 0.88
        if abs(co.x - cx) < 0.013 and (eye_z - 0.032) <= co.z <= (eye_z + 0.008) and co.y < cy:
            w = 0.48
        if co.z < min_z + 0.024:
            w *= max(0.0, (co.z - min_z) / 0.024)
        if co.y > cy + 0.025:
            w *= max(0.0, 1.0 - (co.y - (cy + 0.025)) / 0.030)
        vg.add([vi], w, "REPLACE")

    tmp_mesh = mesh.copy()
    tmp_obj = bpy.data.objects.new("FaceNormalTransferTmp", tmp_mesh)
    bpy.context.scene.collection.objects.link(tmp_obj)
    tmp_obj.matrix_world = face_obj.matrix_world.copy()
    bpy.context.view_layer.objects.active = tmp_obj
    if tmp_obj.data.shape_keys:
        tmp_obj.shape_key_clear()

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
        print(f"[Stage2Normals] Applied {len(normals)} custom corner_normals cleanly.")
    bpy.data.objects.remove(proxy, do_unlink=True)
    bpy.data.objects.remove(tmp_obj, do_unlink=True)
    if tmp_mesh.users == 0:
        bpy.data.meshes.remove(tmp_mesh)


def _apply_6_tier_mtoon_and_translucent_bangs(
    face_obj: bpy.types.Object,
    neck_obj: bpy.types.Object,
    l_eye: Vector,
    r_eye: Vector,
    prep_dir: Path,
    out_tex_dir: Path,
) -> None:
    hair_matcap = _create_hair_angel_ring_matcap(out_tex_dir)
    silk_matcap = _load_prep_image(prep_dir, "Neeko_Silk_MatCap.png", "sRGB")
    crystal_matcap = _load_prep_image(prep_dir, "Neeko_Crystal_MatCap.png", "sRGB")
    face_outline_mask = _create_face_outline_mask(face_obj, out_tex_dir)

    # De-light & cel-grade Route-B 2K PBR albedos
    tex_a = _delight_and_cel_grade_albedo(
        bpy.data.images["OutfitA_NativePBR_albedo_2k.png"],
        bpy.data.images.get("OutfitA_NativePBR_orm_2k.png"),
        out_tex_dir,
        "OutfitA_Cel_Albedo_2k.png",
        is_outfit_b=False,
    )
    tex_b = _delight_and_cel_grade_albedo(
        bpy.data.images["OutfitB_NativePBR_albedo_2k.png"],
        bpy.data.images.get("OutfitB_NativePBR_orm_2k.png"),
        out_tex_dir,
        "OutfitB_Cel_Albedo_2k.png",
        is_outfit_b=True,
    )

    # Smooth CatTail gradient matching aurora periwinkle -> lavender -> sakura pink
    tail_grad = bpy.data.images.get("Neeko_CatTail_Cel.png") or bpy.data.images.new(
        "Neeko_CatTail_Cel.png", width=64, height=256, alpha=True
    )
    tail_grad.colorspace_settings.name = "sRGB"
    c_root = np.array([0.46, 0.50, 0.95], dtype=np.float32)
    c_mid = np.array([0.66, 0.50, 0.94], dtype=np.float32)
    c_tip = np.array([0.95, 0.54, 0.80], dtype=np.float32)
    t_arr = np.ones((256, 64, 4), dtype=np.float32)
    for yi in range(256):
        v = yi / 255.0
        if v < 0.46:
            tt = _smoothstep(0.0, 0.46, v)
            t_arr[yi, :, :3] = c_tip * (1.0 - tt) + c_mid * tt
        else:
            tt = _smoothstep(0.46, 1.0, v)
            t_arr[yi, :, :3] = c_mid * (1.0 - tt) + c_root * tt
    tail_grad.pixels.foreach_set(t_arr.ravel())
    _save_and_pack_image(tail_grad, out_tex_dir, "Neeko_CatTail_Cel.png")

    # Color-grade VRoid Face_00_SKIN texture to match Route-B porcelain skin (#FCE0D8)
    face_skin_mat = next(m for m in face_obj.data.materials if m and "face_00_skin" in m.name.lower())
    f_src_tex = face_skin_mat.vrm_addon_extension.mtoon1.pbr_metallic_roughness.base_color_texture.index.source
    if f_src_tex is not None:
        fw, fh = f_src_tex.size[0], f_src_tex.size[1]
        fbuf = np.empty(fw * fh * 4, dtype=np.float32)
        f_src_tex.pixels.foreach_get(fbuf)
        farr = fbuf.reshape((fh, fw, 4))
        # Keep warm porcelain skin & rosy cheeks/nose alive while matching Core_Body
        farr[:, :, 0] = np.clip(farr[:, :, 0] * 1.01 + 0.01, 0.0, 1.0)
        farr[:, :, 1] = np.clip(farr[:, :, 1] * 1.01 + 0.01, 0.0, 1.0)
        farr[:, :, 2] = np.clip(farr[:, :, 2] * 1.02 + 0.02, 0.0, 1.0)
        f_cel = bpy.data.images.get("Neeko_Face_Skin_Cel.png") or bpy.data.images.new(
            "Neeko_Face_Skin_Cel.png", width=fw, height=fh, alpha=True
        )
        f_cel.colorspace_settings.name = "sRGB"
        f_cel.pixels.foreach_set(farr.ravel())
        _save_and_pack_image(f_cel, out_tex_dir, "Neeko_Face_Skin_Cel.png")
    else:
        f_cel = None

    # Tier 1: Face skin w/ plum-cocoa colored outline + suppression mask
    plum_cocoa = (0.24, 0.14, 0.20)
    navy_outline = (0.10, 0.09, 0.22)

    _ensure_mtoon_material(
        face_skin_mat.name,
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.86, 0.65, 0.68),
        base_tex=f_cel,
        toony=0.78,
        shift=-0.10,
        gi=0.68,
        outline_width=0.00050,
        outline_color=plum_cocoa,
        outline_mask_tex=face_outline_mask,
    )

    # Face secondary layers (Brows, Eyeline, Mouth, EyeWhite)
    for m in face_obj.data.materials:
        if not m:
            continue
        ln = m.name.lower()
        if any(k in ln for k in ("facebrow", "faceeyeline", "eyewhite")):
            _ensure_mtoon_material(
                m.name,
                base_color=(1.0, 1.0, 1.0, 1.0),
                shade_color=(0.94, 0.90, 0.94),
                base_tex=m.vrm_addon_extension.mtoon1.pbr_metallic_roughness.base_color_texture.index.source,
                alpha_mode=m.vrm_addon_extension.mtoon1.alpha_mode,
                toony=0.92,
                shift=0.60,
                gi=0.95,
                outline_width=0.0,
            )
        elif "facemouth" in ln:
            _ensure_mtoon_material(
                m.name,
                base_color=(1.0, 1.0, 1.0, 1.0),
                shade_color=(0.82, 0.56, 0.58),
                base_tex=m.vrm_addon_extension.mtoon1.pbr_metallic_roughness.base_color_texture.index.source,
                alpha_mode=m.vrm_addon_extension.mtoon1.alpha_mode,
                toony=0.88,
                shift=0.45,
                gi=0.82,
                outline_width=0.0,
            )

    # Neck bridge uses flat matching porcelain skin
    mat_neck = _ensure_mtoon_material(
        "Core_Neck_SKIN_MToon",
        base_color=(0.98, 0.89, 0.87, 1.0),
        shade_color=(0.86, 0.65, 0.68),
        toony=0.78,
        shift=-0.10,
        gi=0.68,
        outline_width=0.0,
    )
    neck_obj.data.materials.clear()
    neck_obj.data.materials.append(mat_neck)

    # Tier 1/3 shared Body material (contains skin + stockings)
    mat_body = _ensure_mtoon_material(
        "Body_00_SKIN_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.76, 0.64, 0.72),
        base_tex=tex_a,
        matcap_tex=silk_matcap,
        matcap_factor=(0.12, 0.12, 0.16),
        toony=0.80,
        shift=-0.11,
        gi=0.70,
        outline_width=0.0,
    )
    # Tier 2: 3-Tier Aurora Hair + CatEars + Ahoge + CatTail (no outline to prevent hair-card poke-through)
    mat_hair = _ensure_mtoon_material(
        "Hair_00_HAIR_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.54, 0.44, 0.74),
        base_tex=tex_a,
        matcap_tex=hair_matcap,
        matcap_factor=(0.16, 0.16, 0.22),
        toony=0.72,
        shift=-0.14,
        gi=0.66,
        outline_width=0.0,
    )
    mat_hair_bangs_alpha = _ensure_mtoon_material(
        "Hair_BangsAlpha_MToon",
        base_color=(1.0, 1.0, 1.0, 0.62),
        shade_color=(0.56, 0.46, 0.76),
        base_tex=tex_a,
        matcap_tex=hair_matcap,
        matcap_factor=(0.12, 0.12, 0.16),
        alpha_mode="BLEND",
        toony=0.72,
        shift=-0.14,
        gi=0.72,
        outline_width=0.0,
        double_sided=True,
    )
    mat_tail = _ensure_mtoon_material(
        "CatTail_00_HAIR_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.58, 0.46, 0.74),
        base_tex=tail_grad,
        matcap_tex=hair_matcap,
        matcap_factor=(0.38, 0.38, 0.44),
        toony=0.74,
        shift=-0.12,
        gi=0.68,
        outline_width=0.0,
    )
    # Tier 3: Matte Astral Cloth (Outfit A & B)
    mat_cloth_a_outline = _ensure_mtoon_material(
        "OutfitA_Cloth_Outline_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.48, 0.45, 0.68),
        base_tex=tex_a,
        toony=0.84,
        shift=-0.08,
        gi=0.74,
        outline_width=0.00066,
        outline_color=navy_outline,
    )
    mat_cloth_a = _ensure_mtoon_material(
        "OutfitA_Cloth_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.48, 0.45, 0.68),
        base_tex=tex_a,
        toony=0.84,
        shift=-0.08,
        gi=0.74,
        outline_width=0.0,
    )
    mat_cloth_b_outline = _ensure_mtoon_material(
        "OutfitB_Cloth_Outline_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.48, 0.45, 0.68),
        base_tex=tex_b,
        toony=0.84,
        shift=-0.08,
        gi=0.74,
        outline_width=0.00066,
        outline_color=navy_outline,
    )
    mat_cloth_b = _ensure_mtoon_material(
        "OutfitB_Cloth_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.48, 0.45, 0.68),
        base_tex=tex_b,
        toony=0.84,
        shift=-0.08,
        gi=0.74,
        outline_width=0.0,
    )
    # Tier 4: Soft Silk & Footwear / Garters
    mat_silk_a = _ensure_mtoon_material(
        "OutfitA_Silk_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.54, 0.48, 0.72),
        base_tex=tex_a,
        matcap_tex=silk_matcap,
        matcap_factor=(0.28, 0.28, 0.34),
        toony=0.76,
        shift=-0.10,
        gi=0.72,
        outline_width=0.0,
    )
    mat_silk_b = _ensure_mtoon_material(
        "OutfitB_Silk_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.54, 0.48, 0.72),
        base_tex=tex_b,
        matcap_tex=silk_matcap,
        matcap_factor=(0.28, 0.28, 0.34),
        toony=0.76,
        shift=-0.10,
        gi=0.72,
        outline_width=0.0,
    )
    # Tier 5: Metallic & Crystal Gems (Hairpin Chain + Glasses)
    mat_crystal_a = _ensure_mtoon_material(
        "Accessories_Crystal_A_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.64, 0.56, 0.84),
        base_tex=tex_a,
        matcap_tex=crystal_matcap,
        matcap_factor=(0.52, 0.52, 0.58),
        emissive_factor=(0.04, 0.06, 0.10),
        emissive_tex=tex_a,
        emissive_strength=1.10,
        toony=0.75,
        shift=-0.10,
        gi=0.78,
        outline_width=0.0,
    )
    mat_crystal_b = _ensure_mtoon_material(
        "Accessories_Crystal_B_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.64, 0.56, 0.84),
        base_tex=tex_b,
        matcap_tex=crystal_matcap,
        matcap_factor=(0.48, 0.48, 0.56),
        toony=0.78,
        shift=-0.08,
        gi=0.78,
        outline_width=0.0,
    )

    assignments = {
        "Core_Body": mat_body,
        "Core_Hair": mat_hair,
        "Core_CatEars": mat_hair,
        "Core_Ahoge": mat_hair,
        "Core_CatTail": mat_tail,
        "Core_Hairpin_Chain": mat_crystal_a,
        "OutfitA_Top_Collar": mat_cloth_a_outline,
        "OutfitA_Skirt": mat_cloth_a_outline,
        "OutfitA_Sleeves": mat_cloth_a,
        "OutfitA_Garter": mat_silk_a,
        "OutfitA_Boots": mat_silk_a,
        "OutfitB_Jacket": mat_cloth_b_outline,
        "OutfitB_Skirt": mat_cloth_b_outline,
        "OutfitB_Gloves": mat_cloth_b,
        "OutfitB_Garter": mat_silk_b,
        "OutfitB_Boots": mat_silk_b,
        "OutfitB_Glasses": mat_crystal_b,
    }
    for obj_name, mat in assignments.items():
        obj = bpy.data.objects.get(obj_name)
        if obj and obj.type == "MESH":
            obj.data.materials.clear()
            obj.data.materials.append(mat)

    # Translucent front-bang brow-peek (`透眉`) on Core_Hair polygons directly over brows/eyelids
    hair_obj = bpy.data.objects.get("Core_Hair")
    if hair_obj:
        hair_obj.data.materials.append(mat_hair_bangs_alpha)
        bang_slot = len(hair_obj.data.materials) - 1
        eye_mid_z = 0.5 * (l_eye.z + r_eye.z)
        bang_count = 0
        for p in hair_obj.data.polygons:
            fc = sum((hair_obj.data.vertices[vi].co for vi in p.vertices), Vector((0.0, 0.0, 0.0))) / len(p.vertices)
            if (
                abs(fc.x) < 0.068
                and fc.y < l_eye.y - 0.006
                and (eye_mid_z - 0.008) <= fc.z <= (eye_mid_z + 0.056)
            ):
                p.material_index = bang_slot
                bang_count += 1
        hair_obj.data.update()
        print(f"[Stage2LookDev] Assigned translucent brow-peek (`透眉`) to {bang_count} front-bang polys.")


# ---------------------------------------------------------------------------
# 5. Decimate Interior / Dense Meshes <= 42k Tris Per Active Outfit + SpringBones
# ---------------------------------------------------------------------------

def _decimate_and_wire_springbones(arm: bpy.types.Object) -> dict[str, int]:
    ratios = {
        "Core_CatEars": 0.90,
        "Core_CatTail": 0.65,
        "Core_Body": 0.80,
        "Core_Hairpin_Chain": 0.85,
        "OutfitA_Skirt": 0.54,
        "OutfitA_Sleeves": 0.65,
        "OutfitA_Top_Collar": 0.70,
        "OutfitA_Boots": 0.68,
        "OutfitA_Garter": 0.85,
        "OutfitB_Jacket": 0.85,
        "OutfitB_Skirt": 0.56,
        "OutfitB_Boots": 0.66,
        "OutfitB_Gloves": 0.70,
        "OutfitB_Garter": 0.85,
        "OutfitB_Glasses": 0.85,
    }
    for name, ratio in ratios.items():
        obj = bpy.data.objects.get(name)
        if obj is None or obj.type != "MESH":
            continue
        mod = obj.modifiers.new(name="Stage2Decimate", type="DECIMATE")
        mod.ratio = ratio
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_move_to_index(modifier=mod.name, index=0)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        _normalize_and_limit_weights(obj, limit=4)

    # Ensure HairChain_01..06 each have a child _Tip bone so SpringBone chains have >= 2 joints
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    for i in range(1, 7):
        hb = eb.get(f"HairChain_{i:02d}")
        tip_name = f"HairChain_{i:02d}_Tip"
        if hb is not None and eb.get(tip_name) is None:
            tip = eb.new(tip_name)
            tip.parent = hb
            tip.head = hb.tail.copy()
            tip.tail = hb.tail + (hb.tail - hb.head).normalized() * 0.05
            tip.roll = hb.roll
    bpy.ops.object.mode_set(mode="OBJECT")

    # Map all 54 humanoid bones cleanly to VRM 1.0
    vrm1 = arm.data.vrm_addon_extension.vrm1
    hb_map = vrm1.humanoid.human_bones
    for attr_name, bone_name in VRM1_HUMANOID_TO_ROUTE_B.items():
        prop = getattr(hb_map, attr_name, None)
        if prop is not None and arm.data.bones.get(bone_name) is not None:
            prop.node.bone_name = bone_name

    # Calibrate LookAt
    vrm1.look_at.type = "bone"
    vrm1.look_at.range_map_horizontal_inner.output_scale = 9.0
    vrm1.look_at.range_map_horizontal_outer.output_scale = 13.0
    vrm1.look_at.range_map_vertical_up.output_scale = 10.0
    vrm1.look_at.range_map_vertical_down.output_scale = 10.0

    # Wire VRMC_springBone colliders + springs for CatEar, Ahoge, CatTail, Hair, Skirt
    sb = arm.data.vrm_addon_extension.spring_bone1
    sb.springs.clear()
    sb.collider_groups.clear()
    sb.colliders.clear()

    def _add_sphere_collider(bone_name: str, offset: tuple[float, float, float], radius: float):
        col = sb.add_collider(bpy.context, arm)
        col.node.bone_name = bone_name
        col.shape_type = "Sphere"
        col.shape.sphere.offset = offset
        col.shape.sphere.radius = radius
        return col

    head_col = _add_sphere_collider("Head", (0.0, 0.015, 0.08), 0.095)
    chest_col = _add_sphere_collider("UpperChest", (0.0, 0.01, 0.03), 0.115)
    hips_col = _add_sphere_collider("Hips", (0.0, 0.01, 0.02), 0.110)

    cg_body = sb.add_collider_group()
    cg_body.vrm_name = "BodyColliders"
    for c in (head_col, chest_col, hips_col):
        ref = cg_body.add_collider()
        ref.collider_uuid = c.uuid

    def _add_spring(name: str, bones: list[str], stiffness: float, drag: float, radius: float, use_cg: bool = False) -> None:
        sp = sb.add_spring()
        sp.vrm_name = name
        for bn in bones:
            if arm.data.bones.get(bn) is not None:
                j = sp.add_joint()
                j.node.bone_name = bn
                j.stiffness = stiffness
                j.drag_force = drag
                j.hit_radius = radius
        if use_cg:
            cgr = sp.add_collider_group()
            cgr.collider_group_uuid = cg_body.uuid

    _add_spring("CatEar_L", ["LeftCatEar_Base", "LeftCatEar_Tip"], 0.65, 0.45, 0.024)
    _add_spring("CatEar_R", ["RightCatEar_Base", "RightCatEar_Tip"], 0.65, 0.45, 0.024)
    _add_spring("Ahoge", ["Ahoge_01", "Ahoge_02"], 0.52, 0.40, 0.015)
    _add_spring("CatTail", ["CatTail_01", "CatTail_02", "CatTail_03", "CatTail_04"], 0.45, 0.42, 0.030)
    for i in range(1, 7):
        _add_spring(f"Hair_{i:02d}", [f"HairChain_{i:02d}", f"HairChain_{i:02d}_Tip"], 0.52, 0.45, 0.025, use_cg=True)
    for sk in ("Skirt_Front_L", "Skirt_Front_R", "Skirt_Side_L", "Skirt_Side_R", "Skirt_Back_L", "Skirt_Back_R"):
        _add_spring(sk, [f"{sk}_01", f"{sk}_02"], 0.55, 0.48, 0.035, use_cg=True)

    # Measure tris per mesh & per active outfit
    counts: dict[str, int] = {}
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            counts[obj.name] = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    return counts


# ---------------------------------------------------------------------------
# 6. EEVEE AgX 6-Angle Turnaround & 8-Expression Contact Sheets
# ---------------------------------------------------------------------------

def _compose_grid_png(paths: list[Path], cols: int, rows: int, out_path: Path) -> None:
    imgs = [bpy.data.images.load(str(p), check_existing=False) for p in paths]
    if not imgs:
        return
    cw, ch = imgs[0].size[0], imgs[0].size[1]
    tw, th = cw * cols, ch * rows
    out_buf = [0.14, 0.16, 0.22, 1.0] * (tw * th)
    for idx, im in enumerate(imgs):
        r = idx // cols
        c = idx % cols
        # Top row first in visual grid -> higher Y in Blender image buffer
        y_off = (rows - 1 - r) * ch
        x_off = c * cw
        src = list(im.pixels)
        for y in range(ch):
            dst_row = (y_off + y) * tw + x_off
            src_row = y * cw
            out_buf[dst_row * 4 : (dst_row + cw) * 4] = src[src_row * 4 : (src_row + cw) * 4]
        bpy.data.images.remove(im)

    comp = bpy.data.images.new("ContactSheetTmp", width=tw, height=th, alpha=True)
    comp.colorspace_settings.name = "sRGB"
    comp.pixels.foreach_set(out_buf)
    comp.filepath_raw = str(out_path)
    comp.file_format = "PNG"
    comp.save()
    bpy.data.images.remove(comp)


def _render_verification_sheets(render_dir: Path) -> tuple[Path, Path]:
    render_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 640
    scene.render.resolution_y = 640
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"

    world = scene.world or bpy.data.worlds.new("Stage2World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.14, 0.16, 0.22, 1.0)
        bg.inputs[1].default_value = 0.85

    for o in list(bpy.data.objects):
        if o.type in ("LIGHT", "CAMERA") or o.name == "CamTarget":
            bpy.data.objects.remove(o, do_unlink=True)

    def _add_light(name: str, ltype: str, loc: tuple[float, float, float], rot_deg: tuple[float, float, float], energy: float, color: tuple[float, float, float]) -> None:
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ")

    _add_light("KeyLight", "SUN", (2.0, -3.0, 3.0), (54.0, 0.0, 28.0), 2.3, (1.0, 0.97, 0.94))
    _add_light("FillLight", "AREA", (-1.8, -1.6, 1.4), (72.0, 0.0, -45.0), 42.0, (0.88, 0.94, 1.0))
    _add_light("RimLight", "AREA", (0.6, 2.0, 1.8), (110.0, 0.0, 165.0), 70.0, (0.65, 0.92, 1.0))

    cam_data = bpy.data.cameras.new("Stage2Cam")
    cam_obj = bpy.data.objects.new("Stage2Cam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    target = bpy.data.objects.new("CamTarget", None)
    scene.collection.objects.link(target)
    cns = cam_obj.constraints.new(type="TRACK_TO")
    cns.target = target
    cns.track_axis = "TRACK_NEGATIVE_Z"
    cns.up_axis = "UP_Y"

    def _set_outfit(outfit_b: bool) -> None:
        for o in bpy.data.objects:
            if o.name.startswith("OutfitA_"):
                o.hide_render = outfit_b
            elif o.name.startswith("OutfitB_"):
                o.hide_render = not outfit_b

    def _apply_weights(weights: dict[str, float]) -> None:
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

    # 1) 6-angle turnaround sheet (3x2)
    turn_shots = [
        ("turn_0_front_a.png", False, (0.0, -2.25, 0.80), (0.0, 0.0, 0.78), 46.0),
        ("turn_1_3q_a.png", False, (1.45, -1.75, 0.84), (0.0, 0.0, 0.78), 46.0),
        ("turn_2_side_a.png", False, (2.20, 0.0, 0.82), (0.0, 0.05, 0.78), 46.0),
        ("turn_3_back_a.png", False, (0.15, 2.25, 0.82), (0.0, 0.05, 0.78), 46.0),
        ("turn_4_front_b.png", True, (0.0, -2.25, 0.80), (0.0, 0.0, 0.78), 46.0),
        ("turn_5_closeup_eyes.png", False, (0.16, -0.58, 1.29), (0.0, -0.02, 1.27), 62.0),
    ]
    turn_paths: list[Path] = []
    _apply_weights({"Face:NEEKO_MTH_CatSmile": 0.25, "Face:NEEKO_PUPIL_Dilate": 0.15})
    for fname, is_b, cloc, tloc, lens in turn_shots:
        _set_outfit(is_b)
        cam_obj.data.lens = lens
        cam_obj.location = cloc
        target.location = tloc
        p = render_dir / fname
        scene.render.filepath = str(p)
        bpy.ops.render.render(write_still=True)
        turn_paths.append(p)

    turn_sheet = render_dir / "stage2_cel_turnaround_sheet.png"
    _compose_grid_png(turn_paths, 3, 2, turn_sheet)

    # 2) 8-expression contact sheet (4x2) matching FACIAL_EYE_RIG_SPEC §3.4
    _set_outfit(False)
    cam_obj.data.lens = 64.0
    cam_obj.location = (0.10, -0.56, 1.29)
    target.location = (0.0, -0.02, 1.27)
    expr_shots = [
        ("expr_0_neutral.png", {"Face:Fcl_ALL_Fun": 0.12, "Face:NEEKO_MTH_CatSmile": 0.25, "Face:NEEKO_PUPIL_Dilate": 0.15}),
        ("expr_1_star_eyes.png", {"Neeko_VFX:VFX_STAR_EYES": 1.0, "Face:Fcl_EYE_Highlight_Hide": 1.0, "Face:Fcl_EYE_Iris_Hide": 0.25, "Face:Fcl_ALL_Joy": 0.55, "Face:NEEKO_EYE_Squint_L": 0.35, "Face:NEEKO_EYE_Squint_R": 0.35, "Face:NEEKO_MTH_CatSmile": 0.85, "Face:NEEKO_BRW_OuterUp_L": 0.45, "Face:NEEKO_BRW_OuterUp_R": 0.45, "Neeko_Blush:NEEKO_BLUSH": 0.40}),
        ("expr_2_happy.png", {"Face:Fcl_ALL_Joy": 1.0, "Face:NEEKO_EYE_Squint_L": 0.65, "Face:NEEKO_EYE_Squint_R": 0.65, "Face:NEEKO_MTH_CatSmile": 0.95, "Neeko_Blush:NEEKO_BLUSH": 0.50}),
        ("expr_3_smirk_jito.png", {"Face:NEEKO_SMIRK": 0.90, "Face:NEEKO_EYE_Jito": 0.72, "Face:NEEKO_EYE_Squint_L": 0.25, "Face:NEEKO_BRW_OuterUp_R": 0.50, "Face:NEEKO_BRW_Down_L": 0.25}),
        ("expr_4_pout.png", {"Face:NEEKO_POUT": 1.0, "Neeko_Blush:NEEKO_BLUSH": 0.85, "Face:NEEKO_BRW_Down_L": 0.55, "Face:NEEKO_BRW_Down_R": 0.55, "Face:NEEKO_BRW_InnerUp": 0.35, "Face:NEEKO_EYE_Jito": 0.20}),
        ("expr_5_surprised_focus.png", {"Face:Fcl_ALL_Surprised": 0.85, "Face:NEEKO_EYE_Wide_L": 0.90, "Face:NEEKO_EYE_Wide_R": 0.90, "Face:NEEKO_PUPIL_Focus": 0.85, "Face:NEEKO_BRW_InnerUp": 0.70, "Face:NEEKO_BRW_OuterUp_L": 0.80, "Face:NEEKO_BRW_OuterUp_R": 0.80}),
        ("expr_6_dark_eyes.png", {"Neeko_VFX:VFX_DARK_EYES": 1.0, "Face:Fcl_EYE_Highlight_Hide": 1.0, "Face:Fcl_EYE_Iris_Hide": 0.85, "Face:NEEKO_EYE_Jito": 0.55, "Face:NEEKO_BRW_Down_L": 0.45, "Face:NEEKO_BRW_Down_R": 0.45, "Face:Fcl_ALL_Sorrow": 0.25}),
        ("expr_7_tear_glint.png", {"Neeko_VFX:VFX_TEAR_GLINT": 1.0, "Neeko_Blush:NEEKO_BLUSH": 1.0, "Face:NEEKO_BRW_InnerUp": 0.85, "Face:NEEKO_EYE_Squint_L": 0.50, "Face:NEEKO_EYE_Squint_R": 0.50, "Face:Fcl_MTH_O": 0.22}),
    ]
    expr_paths: list[Path] = []
    for fname, weights in expr_shots:
        _apply_weights(weights)
        p = render_dir / fname
        scene.render.filepath = str(p)
        bpy.ops.render.render(write_still=True)
        expr_paths.append(p)

    expr_sheet = render_dir / "stage2_cel_expressions_sheet.png"
    _compose_grid_png(expr_paths, 4, 2, expr_sheet)

    _apply_weights({})
    for o in bpy.data.objects:
        if o.type == "MESH":
            o.hide_render = False
    # Clean temporary individual render tiles so only final sheets remain clean
    for p in turn_paths + expr_paths:
        try:
            p.unlink()
        except OSError:
            pass
    return turn_sheet, expr_sheet


def _audit_exported_vrm(vrm_path: Path, mesh_tris: dict[str, int], arm: bpy.types.Object) -> dict:
    with vrm_path.open("rb") as f:
        magic, _ver, _tot = struct.unpack("<III", f.read(12))
        if magic != 0x46546C67:
            raise RuntimeError("Exported VRM invalid GLB magic")
        chunk_len, _ctype = struct.unpack("<II", f.read(8))
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    vrmc = gltf.get("extensions", {}).get("VRMC_vrm", {})
    sb = gltf.get("extensions", {}).get("VRMC_springBone", {})
    presets = list(vrmc.get("expressions", {}).get("preset", {}).keys())
    customs = list(vrmc.get("expressions", {}).get("custom", {}).keys())
    human_bones = list(vrmc.get("humanoid", {}).get("humanBones", {}).keys())

    # Unweighted check across all Blender meshes
    total_unweighted = 0
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            for v in obj.data.vertices:
                if sum(g.weight for g in v.groups) < 1e-5:
                    total_unweighted += 1

    shared_tris = sum(v for k, v in mesh_tris.items() if not k.startswith("OutfitA_") and not k.startswith("OutfitB_"))
    outfit_a_tris = shared_tris + sum(v for k, v in mesh_tris.items() if k.startswith("OutfitA_"))
    outfit_b_tris = shared_tris + sum(v for k, v in mesh_tris.items() if k.startswith("OutfitB_"))

    audit = {
        "vrm_path": str(vrm_path),
        "file_size_bytes": vrm_path.stat().st_size,
        "spec_version": vrmc.get("specVersion"),
        "human_bones_count": len(human_bones),
        "preset_expressions_count": len(presets),
        "preset_expressions": presets,
        "custom_expressions_count": len(customs),
        "custom_expressions": customs,
        "spring_chains_count": len(sb.get("springs", [])),
        "collider_groups_count": len(sb.get("colliderGroups", [])),
        "total_unweighted_vertices": total_unweighted,
        "shared_tris": shared_tris,
        "outfit_a_active_tris": outfit_a_tris,
        "outfit_b_active_tris": outfit_b_tris,
        "meshes_tris": mesh_tris,
        "total_bones": len(arm.data.bones),
    }
    return audit


def run_pipeline(args: argparse.Namespace) -> None:
    route_b_blend = Path(args.route_b_blend).resolve()
    base_vrm = Path(args.base_vrm).resolve()
    prep_dir = Path(args.prep_tex_dir).resolve()
    out_vrm = Path(args.output_vrm).resolve()
    out_blend = Path(args.output_blend).resolve()
    out_tex_dir = Path(args.output_tex_dir).resolve()
    audit_json = Path(args.audit_json).resolve()

    out_vrm.parent.mkdir(parents=True, exist_ok=True)
    out_blend.parent.mkdir(parents=True, exist_ok=True)
    out_tex_dir.mkdir(parents=True, exist_ok=True)
    audit_json.parent.mkdir(parents=True, exist_ok=True)

    arm, face_obj, neck_obj = _import_vrm_face_onto_route_b(route_b_blend, base_vrm)

    vrm1 = arm.data.vrm_addon_extension.vrm1
    vrm1.meta.vrm_name = "Neeko_Gemini_Catgirl_Stage2_Cel"
    vrm1.meta.version = "2.1.0"

    iris_tex = _load_prep_image(prep_dir, "gemini_eye_iris_and_highlights.png", "sRGB")
    crystal_matcap = _load_prep_image(prep_dir, "Neeko_Crystal_MatCap.png", "sRGB")

    l_eye, r_eye, _rx, _rz = _calibrate_eye_bones_and_build_3part_eyes(
        arm, face_obj, iris_tex, crystal_matcap
    )
    _author_t1_shape_keys_and_vfx(arm, face_obj, l_eye, r_eye, prep_dir, out_tex_dir)
    _apply_6_tier_mtoon_and_translucent_bangs(face_obj, neck_obj, l_eye, r_eye, prep_dir, out_tex_dir)
    _apply_shape_key_safe_face_normal_transfer(arm, face_obj)

    mesh_tris = _decimate_and_wire_springbones(arm)

    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))

    # Export VRM 1.0 (both outfits exported so client toggles cleanly; OutfitB hidden by default)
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
    print(f"[Stage2Audit] {json.dumps(audit, indent=2)}")

    if audit["total_unweighted_vertices"] > 0:
        raise RuntimeError(f"Audit FAILED: unweighted vertices = {audit['total_unweighted_vertices']}")
    if audit["outfit_a_active_tris"] > 42000 or audit["outfit_b_active_tris"] > 42000:
        raise RuntimeError(
            f"Audit FAILED: active tris exceed 42k (A={audit['outfit_a_active_tris']}, B={audit['outfit_b_active_tris']})"
        )
    if audit["preset_expressions_count"] < 18:
        raise RuntimeError(f"Audit FAILED: expected 18 VRM1 presets, got {audit['preset_expressions_count']}")


if __name__ == "__main__":
    run_pipeline(_parse_args())
