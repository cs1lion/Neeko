"""Build Gemini Catgirl Neeko's complete Step 1 geometry, hair/cat features,
Outfit A (Full Ornate Original v6), Outfit B (Work Holo-Tech v6),
shared head accessories, and Skirt_WeightProxy in Blender 5.3+.

This module is Step 1 geometry-only: NO Step 2 ARKit/expression shape keys
are created here.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

REPO_ROOT = Path(__file__).resolve().parents[2]
PREP_TEX_DIR = REPO_ROOT / "assets" / "redesign" / "accessories_prep" / "textures"


@dataclass
class BodyLandmarks:
    armature: bpy.types.Object
    body: bpy.types.Object
    face: bpy.types.Object
    hair: bpy.types.Object
    hips: Vector
    spine: Vector
    chest: Vector
    upper_chest: Vector
    neck: Vector
    head: Vector
    head_top_z: float
    eye_left: Vector
    eye_right: Vector
    eye_front_y: float
    nose_bridge: Vector
    shoulder_l: Vector
    shoulder_r: Vector
    upper_arm_l: Vector
    upper_arm_r: Vector
    lower_arm_l: Vector
    lower_arm_r: Vector
    hand_l: Vector
    hand_r: Vector
    upper_leg_l: Vector
    upper_leg_r: Vector
    lower_leg_l: Vector
    lower_leg_r: Vector
    foot_l: Vector
    foot_r: Vector
    toe_l: Vector
    toe_r: Vector
    body_min_z: float
    waist_z: float
    skirt_waist_z: float
    skirt_hem_z: float
    ear_side_x: float
    ear_y: float
    ear_z: float
    crown_z: float


def _load_prep_image(filename: str, colorspace: str = "sRGB") -> bpy.types.Image:
    path = PREP_TEX_DIR / filename
    if not path.exists():
        raise FileNotFoundError(f"Missing prepared texture: {path}")
    img = bpy.data.images.get(filename)
    if img is None:
        img = bpy.data.images.load(str(path), check_existing=True)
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
    shade_color: tuple[float, float, float] = (0.20, 0.18, 0.36),
    base_tex: bpy.types.Image | None = None,
    matcap_tex: bpy.types.Image | None = None,
    matcap_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_tex: bpy.types.Image | None = None,
    emissive_strength: float = 1.0,
    alpha_mode: str = "OPAQUE",
    alpha_cutoff: float = 0.5,
    toony: float = 0.82,
    shift: float = -0.08,
    gi: float = 0.75,
    outline_width: float = 0.0,
    outline_color: tuple[float, float, float] = (0.10, 0.09, 0.22),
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
    if base_tex is not None:
        mt.shade_multiply_texture.index.source = base_tex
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
    else:
        mt.outline_width_mode = "none"
        mt.outline_width_factor = 0.0

    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED" if alpha_mode == "BLEND" else "DITHERED"
    if hasattr(mat, "use_backface_culling"):
        mat.use_backface_culling = not double_sided
    return mat


def ensure_gemini_materials() -> dict[str, bpy.types.Material]:
    """Create all Gemini Catgirl materials backed by prepared PNG textures & MatCaps."""
    img_aurora = _load_prep_image("Neeko_Hair_Aurora_Tex.png")
    img_lace = _load_prep_image("neeko_lace_alpha_and_skirt_trim.png")
    img_star = _load_prep_image("gemini_star_emblem_atlas.png")
    img_holo = _load_prep_image("neeko_holo_ui_and_earclip_sprites.png")
    img_crystal_mc = _load_prep_image("Neeko_Crystal_MatCap.png")
    img_silk_mc = _load_prep_image("Neeko_Silk_MatCap.png")

    mats: dict[str, bpy.types.Material] = {}
    mats["hair_aurora"] = _ensure_mtoon_material(
        "Gemini_Hair_Aurora_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.56, 0.44, 0.72),
        base_tex=img_aurora,
        matcap_tex=img_silk_mc,
        matcap_factor=(0.35, 0.35, 0.42),
        toony=0.72,
        shift=-0.12,
        gi=0.65,
        outline_width=0.00055,
        outline_color=(0.14, 0.11, 0.28),
    )
    mats["hair_bangs_alpha"] = _ensure_mtoon_material(
        "Gemini_Hair_BangsAlpha_MToon",
        base_color=(1.0, 1.0, 1.0, 0.72),
        shade_color=(0.58, 0.48, 0.76),
        base_tex=img_aurora,
        matcap_tex=img_silk_mc,
        matcap_factor=(0.25, 0.25, 0.30),
        alpha_mode="BLEND",
        toony=0.70,
        shift=-0.10,
        gi=0.70,
        double_sided=True,
    )
    mats["ear_inner"] = _ensure_mtoon_material(
        "Gemini_CatEar_Inner_MToon",
        base_color=(0.98, 0.76, 0.84, 1.0),
        shade_color=(0.86, 0.50, 0.64),
        toony=0.76,
        shift=-0.10,
        gi=0.75,
    )
    mats["indigo_cloth"] = _ensure_mtoon_material(
        "Gemini_IndigoCloth_MToon",
        base_color=(0.024, 0.026, 0.088, 1.0),
        shade_color=(0.010, 0.011, 0.042),
        toony=0.84,
        shift=-0.08,
        gi=0.74,
        outline_width=0.00068,
        outline_color=(0.05, 0.04, 0.14),
    )
    mats["star_skirt_trim"] = _ensure_mtoon_material(
        "Gemini_StarSkirtTrim_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.52, 0.48, 0.74),
        base_tex=img_lace,
        toony=0.84,
        shift=-0.08,
        gi=0.78,
        outline_width=0.00062,
        outline_color=(0.09, 0.08, 0.20),
        double_sided=True,
    )
    mats["lace_alpha"] = _ensure_mtoon_material(
        "Gemini_LaceAlpha_MToon",
        base_color=(0.96, 0.96, 1.0, 1.0),
        shade_color=(0.74, 0.74, 0.90),
        base_tex=img_lace,
        alpha_mode="MASK",
        alpha_cutoff=0.45,
        toony=0.80,
        shift=-0.06,
        gi=0.82,
        double_sided=True,
    )
    mats["white_ruffle"] = _ensure_mtoon_material(
        "Gemini_WhiteRuffle_MToon",
        base_color=(0.92, 0.93, 0.98, 1.0),
        shade_color=(0.68, 0.70, 0.86),
        toony=0.82,
        shift=-0.08,
        gi=0.76,
    )
    mats["silk_violet"] = _ensure_mtoon_material(
        "Gemini_SilkViolet_MToon",
        base_color=(0.48, 0.33, 0.70, 1.0),
        shade_color=(0.24, 0.16, 0.42),
        matcap_tex=img_silk_mc,
        matcap_factor=(0.30, 0.28, 0.38),
        toony=0.76,
        shift=-0.10,
        gi=0.76,
    )
    mats["stockings_silk"] = _ensure_mtoon_material(
        "Gemini_Stockings_MToon",
        base_color=(0.032, 0.028, 0.082, 1.0),
        shade_color=(0.012, 0.010, 0.040),
        matcap_tex=img_silk_mc,
        matcap_factor=(0.24, 0.22, 0.32),
        toony=0.78,
        shift=-0.08,
        gi=0.72,
    )
    mats["safety_shorts"] = _ensure_mtoon_material(
        "Gemini_SafetyShorts_MToon",
        base_color=(0.11, 0.11, 0.24, 1.0),
        shade_color=(0.06, 0.06, 0.15),
        toony=0.86,
        shift=-0.08,
        gi=0.72,
    )
    mats["gold_trim"] = _ensure_mtoon_material(
        "Gemini_GoldTrim_MToon",
        base_color=(0.95, 0.78, 0.36, 1.0),
        shade_color=(0.62, 0.42, 0.14),
        matcap_tex=img_crystal_mc,
        matcap_factor=(0.38, 0.34, 0.22),
        toony=0.74,
        shift=-0.12,
        gi=0.84,
    )
    mats["crystal_gem"] = _ensure_mtoon_material(
        "Gemini_CrystalGem_MToon",
        base_color=(0.76, 0.78, 1.0, 1.0),
        shade_color=(0.48, 0.34, 0.80),
        matcap_tex=img_crystal_mc,
        matcap_factor=(0.82, 0.78, 0.90),
        emissive_factor=(0.18, 0.22, 0.34),
        emissive_strength=1.25,
        toony=0.65,
        shift=-0.14,
        gi=0.90,
    )
    mats["star_emblem"] = _ensure_mtoon_material(
        "Gemini_StarEmblem_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.72, 0.68, 0.92),
        base_tex=img_star,
        matcap_tex=img_crystal_mc,
        matcap_factor=(0.45, 0.45, 0.52),
        emissive_factor=(0.36, 0.58, 0.72),
        emissive_tex=img_star,
        emissive_strength=1.45,
        alpha_mode="BLEND",
        toony=0.75,
        gi=0.92,
        double_sided=True,
    )
    mats["holo_ui"] = _ensure_mtoon_material(
        "Gemini_HoloUI_MToon",
        base_color=(1.0, 1.0, 1.0, 0.92),
        shade_color=(0.82, 0.88, 1.0),
        base_tex=img_holo,
        emissive_factor=(0.45, 0.82, 0.98),
        emissive_tex=img_holo,
        emissive_strength=1.55,
        alpha_mode="BLEND",
        toony=0.90,
        shift=0.50,
        gi=0.96,
        double_sided=True,
    )
    mats["glasses_lens"] = _ensure_mtoon_material(
        "Gemini_GlassesLens_MToon",
        base_color=(0.86, 0.95, 1.0, 0.10),
        shade_color=(0.94, 0.98, 1.0),
        matcap_tex=img_crystal_mc,
        matcap_factor=(0.30, 0.36, 0.46),
        alpha_mode="BLEND",
        toony=0.25,
        shift=0.25,
        gi=1.0,
        double_sided=True,
    )
    mats["boot_sole"] = _ensure_mtoon_material(
        "Gemini_BootSole_MToon",
        base_color=(0.08, 0.08, 0.14, 1.0),
        shade_color=(0.04, 0.04, 0.08),
        toony=0.86,
        shift=-0.06,
        gi=0.70,
    )
    return mats


def _get_bone_pos(arm: bpy.types.Object, names: Iterable[str], fallback: Vector) -> Vector:
    bones = arm.data.bones
    mat = arm.matrix_world
    for n in names:
        b = bones.get(n)
        if b is not None:
            return mat @ b.head_local
    return fallback.copy()


_BVH_CACHE: dict[tuple[str, int, int], BVHTree] = {}


def _raycast_mesh(obj: bpy.types.Object, origin: Vector, direction: Vector, max_dist: float = 0.6) -> tuple[Vector, Vector] | None:
    if obj is None or obj.type != "MESH" or len(obj.data.polygons) == 0:
        return None
    mesh = obj.data
    wm = obj.matrix_world
    inv = wm.inverted()
    key = (obj.name, len(mesh.vertices), len(mesh.polygons))
    bvh = _BVH_CACHE.get(key)
    if bvh is None:
        bvh = BVHTree.FromPolygons([v.co for v in mesh.vertices], [p.vertices[:] for p in mesh.polygons])
        _BVH_CACHE[key] = bvh
    loc, norm, _idx, _dist = bvh.ray_cast(inv @ origin, (inv.to_3x3() @ direction).normalized(), max_dist)
    if loc is None:
        return None
    return wm @ loc, (wm.to_3x3() @ norm).normalized()


def _body_ring_radius(body: bpy.types.Object, z: float, n_rays: int = 24, max_torso_x: float = 0.145) -> tuple[float, float, Vector]:
    """Measure horizontal torso radii (rx, ry) and center at height z, ignoring T-pose arms."""
    pts: list[Vector] = []
    for i in range(n_rays):
        ang = (i / n_rays) * math.tau
        d = Vector((-math.cos(ang), -math.sin(ang), 0.0))
        o = Vector((math.cos(ang) * 0.22, math.sin(ang) * 0.22, z))
        hit = _raycast_mesh(body, o, d, 0.24)
        if hit is not None and abs(hit[0].x) <= max_torso_x:
            pts.append(hit[0])
    if len(pts) < 6:
        return 0.095, 0.075, Vector((0.0, 0.0, z))
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    cx = 0.5 * (min(xs) + max(xs))
    cy = 0.5 * (min(ys) + max(ys))
    rx = min(max_torso_x, 0.5 * (max(xs) - min(xs)))
    ry = min(0.115, 0.5 * (max(ys) - min(ys)))
    return rx, ry, Vector((cx, cy, z))


def _body_limb_center_radius(body: bpy.types.Object, p0: Vector, p1: Vector, frac: float) -> tuple[Vector, float]:
    """Estimate limb cross-section center and radius at frac in [0,1] along p0->p1, ignoring opposite limb."""
    c = p0.lerp(p1, frac)
    axis = (p1 - p0).normalized()
    up = Vector((0.0, 0.0, 1.0)) if abs(axis.z) < 0.8 else Vector((1.0, 0.0, 0.0))
    u = axis.cross(up).normalized()
    v = axis.cross(u).normalized()
    hits: list[Vector] = []
    for k in range(12):
        ang = (k / 12.0) * math.tau
        d_out = u * math.cos(ang) + v * math.sin(ang)
        hit = _raycast_mesh(body, c + d_out * 0.095, -d_out, 0.11)
        if hit is not None and (hit[0] - c).length < 0.070:
            hits.append(hit[0])
    if len(hits) < 4:
        return c, 0.036
    avg_c = sum(hits, Vector((0.0, 0.0, 0.0))) / len(hits)
    # Keep limb center anchored near bone axis if partial hits skew it
    if (avg_c - c).length > 0.025:
        avg_c = c
    avg_r = sum((h - avg_c).length for h in hits) / len(hits)
    return avg_c, max(0.018, min(0.062, avg_r))


def _sample_torso_ring(body: bpy.types.Object, z: float, n_seg: int, pad: float, max_torso_x: float = 0.145) -> list[Vector]:
    """Ray-sample exact body surface contour at height z with outward normal padding (prevents bust clipping)."""
    rx, ry, cen = _body_ring_radius(body, z, n_rays=24, max_torso_x=max_torso_x)
    ring: list[Vector] = []
    for s in range(n_seg):
        ang = (s / n_seg) * math.tau
        d_out = Vector((math.cos(ang), math.sin(ang), 0.0))
        origin = Vector((cen.x, cen.y, z)) + d_out * 0.20
        hit = _raycast_mesh(body, origin, -d_out, 0.21)
        if hit is not None and abs(hit[0].x) <= max_torso_x:
            pt = hit[0] + d_out * pad
        else:
            pt = Vector((cen.x + math.cos(ang) * (rx + pad), cen.y + math.sin(ang) * (ry + pad), z))
        ring.append(pt)
    return ring


def _sample_limb_ring(body: bpy.types.Object, center: Vector, n_seg: int, pad: float) -> list[Vector]:
    """Ray-sample exact horizontal limb contour around center with outward padding."""
    ring: list[Vector] = []
    for s in range(n_seg):
        ang = (s / n_seg) * math.tau
        d_out = Vector((math.cos(ang), math.sin(ang), 0.0))
        hit = _raycast_mesh(body, center + d_out * 0.085, -d_out, 0.095)
        if hit is not None and (hit[0] - center).length < 0.065:
            ring.append(hit[0] + d_out * pad)
        else:
            ring.append(center + d_out * (0.042 + pad))
    return ring


def measure_body_landmarks(
    arm: bpy.types.Object,
    body: bpy.types.Object,
    face: bpy.types.Object,
    hair: bpy.types.Object,
) -> BodyLandmarks:
    """Measure exact landmarks on the imported VRM base regardless of naming stage."""
    hips = _get_bone_pos(arm, ("Hips", "J_Bip_C_Hips"), Vector((0.0, 0.0, 0.80)))
    spine = _get_bone_pos(arm, ("Spine", "J_Bip_C_Spine"), Vector((0.0, 0.0, 0.87)))
    chest = _get_bone_pos(arm, ("Chest", "J_Bip_C_Chest"), Vector((0.0, 0.0, 0.97)))
    upper_chest = _get_bone_pos(arm, ("UpperChest", "J_Bip_C_UpperChest"), Vector((0.0, 0.0, 1.06)))
    neck = _get_bone_pos(arm, ("Neck", "J_Bip_C_Neck"), Vector((0.0, 0.02, 1.17)))
    head = _get_bone_pos(arm, ("Head", "J_Bip_C_Head"), Vector((0.0, 0.02, 1.23)))
    eye_l = _get_bone_pos(arm, ("LeftEye", "J_Adj_L_FaceEye"), head + Vector((0.02, -0.02, 0.06)))
    eye_r = _get_bone_pos(arm, ("RightEye", "J_Adj_R_FaceEye"), head + Vector((-0.02, -0.02, 0.06)))

    sh_l = _get_bone_pos(arm, ("LeftShoulder", "J_Bip_L_Shoulder"), Vector((0.025, 0.02, 1.14)))
    sh_r = _get_bone_pos(arm, ("RightShoulder", "J_Bip_R_Shoulder"), Vector((-0.025, 0.02, 1.14)))
    ua_l = _get_bone_pos(arm, ("LeftUpperArm", "J_Bip_L_UpperArm"), Vector((0.105, 0.02, 1.13)))
    ua_r = _get_bone_pos(arm, ("RightUpperArm", "J_Bip_R_UpperArm"), Vector((-0.105, 0.02, 1.13)))
    la_l = _get_bone_pos(arm, ("LeftLowerArm", "J_Bip_L_LowerArm"), Vector((0.30, 0.02, 1.13)))
    la_r = _get_bone_pos(arm, ("RightLowerArm", "J_Bip_R_LowerArm"), Vector((-0.30, 0.02, 1.13)))
    hd_l = _get_bone_pos(arm, ("LeftHand", "J_Bip_L_Hand"), Vector((0.495, 0.02, 1.13)))
    hd_r = _get_bone_pos(arm, ("RightHand", "J_Bip_R_Hand"), Vector((-0.495, 0.02, 1.13)))

    ul_l = _get_bone_pos(arm, ("LeftUpperLeg", "J_Bip_L_UpperLeg"), Vector((0.072, 0.0, 0.76)))
    ul_r = _get_bone_pos(arm, ("RightUpperLeg", "J_Bip_R_UpperLeg"), Vector((-0.072, 0.0, 0.76)))
    ll_l = _get_bone_pos(arm, ("LeftLowerLeg", "J_Bip_L_LowerLeg"), Vector((0.072, 0.0, 0.44)))
    ll_r = _get_bone_pos(arm, ("RightLowerLeg", "J_Bip_R_LowerLeg"), Vector((-0.072, 0.0, 0.44)))
    ft_l = _get_bone_pos(arm, ("LeftFoot", "J_Bip_L_Foot"), Vector((0.072, 0.02, 0.085)))
    ft_r = _get_bone_pos(arm, ("RightFoot", "J_Bip_R_Foot"), Vector((-0.072, 0.02, 0.085)))
    to_l = _get_bone_pos(arm, ("LeftToes", "J_Bip_L_ToeBase"), Vector((0.072, -0.065, 0.025)))
    to_r = _get_bone_pos(arm, ("RightToes", "J_Bip_R_ToeBase"), Vector((-0.072, -0.065, 0.025)))

    body_zs = [(body.matrix_world @ v.co).z for v in body.data.vertices]
    body_min_z = min(body_zs) if body_zs else 0.0

    face_zs = [(face.matrix_world @ v.co).z for v in face.data.vertices]
    head_top_z = max(face_zs) if face_zs else (head.z + 0.19)

    hair_zs = [(hair.matrix_world @ v.co).z for v in hair.data.vertices]
    crown_z = max(head_top_z + 0.02, min(max(hair_zs) if hair_zs else head_top_z + 0.03, head_top_z + 0.045))

    eye_mid_z = 0.5 * (eye_l.z + eye_r.z)
    nose_hit = _raycast_mesh(face, Vector((0.0, head.y - 0.30, eye_mid_z - 0.01)), Vector((0.0, 1.0, 0.0)))
    nose_bridge = nose_hit[0] if nose_hit else Vector((0.0, head.y - 0.09, eye_mid_z - 0.01))
    eye_front_y = nose_bridge.y + 0.012

    # Ear & side hair width
    ear_side_x = 0.088
    if hair.data.vertices:
        hm = hair.matrix_world
        side_xs = [abs((hm @ v.co).x) for v in hair.data.vertices if abs((hm @ v.co).z - eye_mid_z) < 0.04 and abs((hm @ v.co).y - head.y) < 0.06]
        if side_xs:
            side_xs.sort()
            ear_side_x = min(0.118, max(0.082, side_xs[int(0.82 * (len(side_xs) - 1))]))

    waist_z = spine.z + 0.35 * (chest.z - spine.z)
    skirt_waist_z = hips.z + 0.055
    skirt_hem_z = ul_l.z - 0.175

    return BodyLandmarks(
        armature=arm,
        body=body,
        face=face,
        hair=hair,
        hips=hips,
        spine=spine,
        chest=chest,
        upper_chest=upper_chest,
        neck=neck,
        head=head,
        head_top_z=head_top_z,
        eye_left=eye_l,
        eye_right=eye_r,
        eye_front_y=eye_front_y,
        nose_bridge=nose_bridge,
        shoulder_l=sh_l,
        shoulder_r=sh_r,
        upper_arm_l=ua_l,
        upper_arm_r=ua_r,
        lower_arm_l=la_l,
        lower_arm_r=la_r,
        hand_l=hd_l,
        hand_r=hd_r,
        upper_leg_l=ul_l,
        upper_leg_r=ul_r,
        lower_leg_l=ll_l,
        lower_leg_r=ll_r,
        foot_l=ft_l,
        foot_r=ft_r,
        toe_l=to_l,
        toe_r=to_r,
        body_min_z=body_min_z,
        waist_z=waist_z,
        skirt_waist_z=skirt_waist_z,
        skirt_hem_z=skirt_hem_z,
        ear_side_x=ear_side_x,
        ear_y=head.y - 0.008,
        ear_z=eye_mid_z - 0.015,
        crown_z=crown_z,
    )


def clean_body_for_custom_outfits(lm: BodyLandmarks, mats: dict[str, bpy.types.Material]) -> None:
    """Strip any legacy VRoid default clothing polygons from Body, add safety shorts material,
    and gently inset foot vertices below the ankle so bare feet never poke through custom boots.
    """
    body = lm.body
    mesh = body.data

    # 1. Remove legacy VRoid clothing / static cat-ear / vertical cat-tail polygons from Body
    # Keep Body_00_SKIN and HairBack scalp cap (so scalp under bangs stays solid)
    keep_mat_idxs = {
        i
        for i, m in enumerate(mesh.materials)
        if m and ("skin" in m.name.lower() or "hairback" in m.name.lower())
    }
    if keep_mat_idxs and len(keep_mat_idxs) < len(mesh.materials):
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.verts.ensure_lookup_table()
        to_del = [f for f in bm.faces if f.material_index not in keep_mat_idxs]
        if to_del:
            bmesh.ops.delete(bm, geom=to_del, context="FACES")
            bm.to_mesh(mesh)
            mesh.update()
            print(f"[Garments] Stripped {len(to_del)} legacy VRoid clothing/ear/tail faces from Body (kept skin + scalp cap).")
        bm.free()

    # Shade HairBack scalp cap on Body with aurora hair texture; ensure Body_00_SKIN has crisp warm porcelain
    for i, m in enumerate(mesh.materials):
        if not m:
            continue
        if "hairback" in m.name.lower():
            mesh.materials[i] = mats["hair_aurora"]
        elif "skin" in m.name.lower() and m.vrm_addon_extension.mtoon1.enabled:
            m1 = m.vrm_addon_extension.mtoon1
            m1.emissive_factor = (0.0, 0.0, 0.0)
            m1.pbr_metallic_roughness.base_color_factor = (1.0, 0.96, 0.94, 1.0)
            m1.extensions.vrmc_materials_mtoon.shade_color_factor = (0.86, 0.65, 0.68)
            m1.extensions.vrmc_materials_mtoon.gi_equalization_factor = 0.68

    # 2. Assign opaque safety shorts material on pelvic band
    shorts_mat = mats["safety_shorts"]
    if shorts_mat.name not in [m.name for m in mesh.materials if m]:
        mesh.materials.append(shorts_mat)
    shorts_slot = [i for i, m in enumerate(mesh.materials) if m == shorts_mat][0]

    wm = body.matrix_world
    hip_z = lm.hips.z
    shorts_top = lm.skirt_waist_z + 0.015
    shorts_bot = lm.upper_leg_l.z - 0.055
    for poly in mesh.polygons:
        cz = sum((wm @ mesh.vertices[vi].co).z for vi in poly.vertices) / len(poly.vertices)
        cx = sum((wm @ mesh.vertices[vi].co).x for vi in poly.vertices) / len(poly.vertices)
        if shorts_bot <= cz <= shorts_top and abs(cx) < 0.16:
            poly.material_index = shorts_slot

    # 3. Gently tuck bare feet/toes below ankle slightly inward so boots wrap cleanly with zero poke-through
    ankle_z = min(lm.foot_l.z, lm.foot_r.z) - 0.012
    inv_wm = wm.inverted()
    for v in mesh.vertices:
        wp = wm @ v.co
        if wp.z < ankle_z:
            side_cx = lm.foot_l.x if wp.x >= 0 else lm.foot_r.x
            t = max(0.0, min(1.0, (ankle_z - wp.z) / max(0.03, ankle_z)))
            shrink = 1.0 - 0.24 * t
            wp.x = side_cx + (wp.x - side_cx) * shrink
            wp.y = lm.foot_l.y + (wp.y - lm.foot_l.y) * (1.0 - 0.14 * t)
            wp.z = max(0.016, wp.z + 0.014 * t)
            v.co = inv_wm @ wp
    mesh.update()
    _BVH_CACHE.clear()


def _get_or_create_collection(name: str, parent: bpy.types.Collection | None = None) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def _create_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    materials: list[bpy.types.Material],
    armature: bpy.types.Object,
    collection: bpy.types.Collection,
    default_bone: str | None = None,
    smooth: bool = True,
) -> bpy.types.Object:
    old = bpy.data.objects.get(name)
    if old is not None:
        bpy.data.objects.remove(old, do_unlink=True)
    mesh_name = f"{name}_Mesh"
    old_m = bpy.data.meshes.get(mesh_name)
    if old_m is not None and old_m.users == 0:
        bpy.data.meshes.remove(old_m)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(mesh_name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True
    for m in materials:
        mesh.materials.append(m)

    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    obj.parent = armature
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = armature
    if default_bone is not None:
        vg = obj.vertex_groups.new(name=default_bone)
        vg.add(list(range(len(mesh.vertices))), 1.0, "REPLACE")
    return obj


def _assign_uv_box(
    bm: bmesh.types.BMesh,
    faces: Iterable[bmesh.types.BMFace],
    rect: tuple[float, float, float, float],
    axis_u: int = 0,
    axis_v: int = 2,
) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    flist = list(faces)
    if not flist:
        return
    us = [l.vert.co[axis_u] for f in flist for l in f.loops]
    vs = [l.vert.co[axis_v] for f in flist for l in f.loops]
    u_min, u_max = min(us), max(us)
    v_min, v_max = min(vs), max(vs)
    su = max(1e-6, u_max - u_min)
    sv = max(1e-6, v_max - v_min)
    u0, v0, u1, v1 = rect
    for f in flist:
        for lp in f.loops:
            tu = (lp.vert.co[axis_u] - u_min) / su
            tv = (lp.vert.co[axis_v] - v_min) / sv
            lp[uv_layer].uv = (u0 + tu * (u1 - u0), v0 + tv * (v1 - v0))


def _assign_uv_solid(bm: bmesh.types.BMesh, faces: Iterable[bmesh.types.BMFace], uv: tuple[float, float]) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    for f in faces:
        for lp in f.loops:
            lp[uv_layer].uv = uv


def _add_tube_along_points(
    bm: bmesh.types.BMesh,
    points: list[Vector],
    radii: list[float] | list[tuple[float, float]],
    n_seg: int = 12,
    cap_start: bool = True,
    cap_end: bool = True,
    mat_idx: int = 0,
    v_range: tuple[float, float] = (0.0, 1.0),
    u_range: tuple[float, float] = (0.0, 1.0),
    twist_rad: float = 0.0,
) -> list[bmesh.types.BMFace]:
    uv_layer = bm.loops.layers.uv.verify()
    rings: list[list[bmesh.types.BMVert]] = []
    n_pts = len(points)
    for i, pt in enumerate(points):
        if i == 0:
            tangent = (points[1] - points[0]).normalized()
        elif i == n_pts - 1:
            tangent = (points[-1] - points[-2]).normalized()
        else:
            tangent = (points[i + 1] - points[i - 1]).normalized()
        ref = Vector((0.0, 1.0, 0.0)) if abs(tangent.y) < 0.88 else Vector((1.0, 0.0, 0.0))
        u_ax = tangent.cross(ref).normalized()
        v_ax = tangent.cross(u_ax).normalized()
        r_item = radii[i]
        rx, ry = r_item if isinstance(r_item, tuple) else (r_item, r_item)
        t_twist = (i / max(1, n_pts - 1)) * twist_rad
        ring: list[bmesh.types.BMVert] = []
        for s in range(n_seg):
            ang = (s / n_seg) * math.tau + t_twist
            off = u_ax * (math.cos(ang) * rx) + v_ax * (math.sin(ang) * ry)
            ring.append(bm.verts.new(pt + off))
        rings.append(ring)

    faces: list[bmesh.types.BMFace] = []
    u0, u1 = u_range
    v0, v1 = v_range
    for i in range(n_pts - 1):
        tv0 = v0 + (i / (n_pts - 1)) * (v1 - v0)
        tv1 = v0 + ((i + 1) / (n_pts - 1)) * (v1 - v0)
        r0, r1 = rings[i], rings[i + 1]
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            tu0 = u0 + (s / n_seg) * (u1 - u0)
            tu1 = u0 + ((s + 1) / n_seg) * (u1 - u0)
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = mat_idx
            for lp, uv in zip(f.loops, ((tu0, tv0), (tu1, tv0), (tu1, tv1), (tu0, tv1))):
                lp[uv_layer].uv = uv
            faces.append(f)

    if cap_start and len(rings[0]) >= 3:
        f = bm.faces.new(rings[0][::-1])
        f.material_index = mat_idx
        for lp in f.loops:
            lp[uv_layer].uv = (0.5 * (u0 + u1), v0)
        faces.append(f)
    if cap_end and len(rings[-1]) >= 3:
        f = bm.faces.new(rings[-1])
        f.material_index = mat_idx
        for lp in f.loops:
            lp[uv_layer].uv = (0.5 * (u0 + u1), v1)
        faces.append(f)
    return faces


def _add_solid_shell_from_rings(
    bm: bmesh.types.BMesh,
    rings: list[list[Vector]],
    lip_top: float = 0.0022,
    lip_bot: float = 0.0022,
    closed_u: bool = True,
    mat_outer: int = 0,
    mat_lip: int = 0,
    u_range: tuple[float, float] = (0.0, 1.0),
    v_range: tuple[float, float] = (0.0, 1.0),
    v_is_top_to_bot: bool = True,
) -> list[bmesh.types.BMFace]:
    """Create outer garment shell + top/bottom return lips (culled unseen interior) for 1.5-3mm rim thickness."""
    uv_layer = bm.loops.layers.uv.verify()
    n_rings = len(rings)
    n_seg = len(rings[0])

    outer_v: list[list[bmesh.types.BMVert]] = []
    for r in rings:
        outer_v.append([bm.verts.new(p) for p in r])

    faces: list[bmesh.types.BMFace] = []
    u0, u1 = u_range
    v0, v1 = v_range
    seg_count = n_seg if closed_u else (n_seg - 1)

    for i in range(n_rings - 1):
        t0 = i / (n_rings - 1)
        t1 = (i + 1) / (n_rings - 1)
        tv0 = (v1 - t0 * (v1 - v0)) if v_is_top_to_bot else (v0 + t0 * (v1 - v0))
        tv1 = (v1 - t1 * (v1 - v0)) if v_is_top_to_bot else (v0 + t1 * (v1 - v0))
        row0, row1 = outer_v[i], outer_v[i + 1]
        for s in range(seg_count):
            sn = (s + 1) % n_seg
            tu0 = u0 + (s / max(1, seg_count)) * (u1 - u0)
            tu1 = u0 + ((s + 1) / max(1, seg_count)) * (u1 - u0)
            f = bm.faces.new((row0[s], row0[sn], row1[sn], row1[s]))
            f.material_index = mat_outer
            for lp, uv in zip(f.loops, ((tu0, tv0), (tu1, tv0), (tu1, tv1), (tu0, tv1))):
                lp[uv_layer].uv = uv
            faces.append(f)

    def _add_lip(row: list[bmesh.types.BMVert], pts: list[Vector], inward: float, z_drop: float, flip: bool) -> None:
        if inward <= 0.0:
            return
        cx = sum(p.x for p in pts) / len(pts)
        cy = sum(p.y for p in pts) / len(pts)
        in_row: list[bmesh.types.BMVert] = []
        edge_row: list[bmesh.types.BMVert] = []
        for p in pts:
            d = Vector((cx - p.x, cy - p.y, 0.0))
            if d.length > 1e-5:
                d.normalize()
            p_in = p + d * inward
            in_row.append(bm.verts.new(p_in))
            edge_row.append(bm.verts.new(p_in + Vector((0.0, 0.0, z_drop))))
        for s in range(seg_count):
            sn = (s + 1) % n_seg
            q1 = (row[sn], row[s], in_row[s], in_row[sn]) if flip else (row[s], row[sn], in_row[sn], in_row[s])
            f1 = bm.faces.new(q1)
            f1.material_index = mat_lip
            for lp in f1.loops:
                lp[uv_layer].uv = (0.5 * (u0 + u1), v1 if flip else v0)
            faces.append(f1)
            if abs(z_drop) > 1e-5:
                q2 = (in_row[sn], in_row[s], edge_row[s], edge_row[sn]) if flip else (in_row[s], in_row[sn], edge_row[sn], edge_row[s])
                f2 = bm.faces.new(q2)
                f2.material_index = mat_lip
                for lp in f2.loops:
                    lp[uv_layer].uv = (0.5 * (u0 + u1), v1 if flip else v0)
                faces.append(f2)

    _add_lip(outer_v[0], rings[0], lip_top, -0.005, flip=False)
    _add_lip(outer_v[-1], rings[-1], lip_bot, 0.006, flip=True)
    return faces


def _add_faceted_star_gem(
    bm: bmesh.types.BMesh,
    center: Vector,
    normal: Vector,
    radius: float,
    thickness: float,
    mat_gem: int = 0,
    mat_bezel: int | None = None,
) -> list[bmesh.types.BMFace]:
    """Create a crisp 4-point faceted Gemini diamond-star gem (+ optional gold bezel)."""
    n = normal.normalized()
    up_ref = Vector((0.0, 0.0, 1.0)) if abs(n.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    tx = up_ref.cross(n).normalized()
    ty = n.cross(tx).normalized()
    xf = Matrix.Translation(center) @ Matrix((tx, ty, n)).transposed().to_4x4()

    # 8-point concave 4-point star profile
    r_tip = radius
    r_waist = radius * 0.30
    pts_2d = []
    for k in range(8):
        ang = k * (math.pi / 4.0)
        r = r_tip if k % 2 == 0 else r_waist
        pts_2d.append((math.cos(ang) * r, math.sin(ang) * r))

    uv_layer = bm.loops.layers.uv.verify()
    front_apex = bm.verts.new(xf @ Vector((0.0, 0.0, thickness * 0.7)))
    back_apex = bm.verts.new(xf @ Vector((0.0, 0.0, -thickness * 0.4)))
    rim_v = [bm.verts.new(xf @ Vector((px, py, 0.0))) for px, py in pts_2d]

    faces: list[bmesh.types.BMFace] = []
    for k in range(8):
        kn = (k + 1) % 8
        ff = bm.faces.new((front_apex, rim_v[k], rim_v[kn]))
        ff.material_index = mat_gem
        for lp in ff.loops:
            lp[uv_layer].uv = (0.5, 0.5)
        faces.append(ff)
        fb = bm.faces.new((back_apex, rim_v[kn], rim_v[k]))
        fb.material_index = mat_gem
        for lp in fb.loops:
            lp[uv_layer].uv = (0.5, 0.5)
        faces.append(fb)

    if mat_bezel is not None:
        outer_v = [bm.verts.new(xf @ Vector((px * 1.18, py * 1.18, -thickness * 0.15))) for px, py in pts_2d]
        for k in range(8):
            kn = (k + 1) % 8
            fbz = bm.faces.new((rim_v[k], outer_v[k], outer_v[kn], rim_v[kn]))
            fbz.material_index = mat_bezel
            for lp in fbz.loops:
                lp[uv_layer].uv = (0.5, 0.5)
            faces.append(fbz)
    return faces


def _add_ribbon_bow(
    bm: bmesh.types.BMesh,
    center: Vector,
    normal: Vector,
    width: float,
    height: float,
    tail_len: float,
    mat_idx: int = 0,
    mat_gem: int | None = None,
) -> list[bmesh.types.BMFace]:
    """Build a sculpted 3D ribbon bow (center knot, twin curved wings, twin trailing tails)."""
    n = normal.normalized()
    up_ref = Vector((0.0, 0.0, 1.0)) if abs(n.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    tx = up_ref.cross(n).normalized()
    ty = n.cross(tx).normalized()
    xf = Matrix.Translation(center) @ Matrix((tx, ty, n)).transposed().to_4x4()

    faces: list[bmesh.types.BMFace] = []
    # Center knot
    res_k = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=height * 0.24)
    bmesh.ops.scale(bm, vec=(0.95, 0.85, 0.72), verts=res_k["verts"])
    bmesh.ops.transform(bm, matrix=xf, verts=res_k["verts"])
    for v in res_k["verts"]:
        for f in v.link_faces:
            if f not in faces:
                f.material_index = mat_idx
                faces.append(f)

    # Twin bow loops
    for side in (-1.0, 1.0):
        pts = [
            xf @ Vector((side * height * 0.10, 0.0, 0.002)),
            xf @ Vector((side * width * 0.26, height * 0.26, 0.012)),
            xf @ Vector((side * width * 0.50, 0.0, 0.010)),
            xf @ Vector((side * width * 0.26, -height * 0.28, 0.006)),
            xf @ Vector((side * height * 0.10, -height * 0.04, 0.0)),
        ]
        radii = [
            (height * 0.14, 0.004),
            (height * 0.30, 0.005),
            (height * 0.34, 0.005),
            (height * 0.28, 0.004),
            (height * 0.14, 0.004),
        ]
        faces.extend(_add_tube_along_points(bm, pts, radii, n_seg=8, mat_idx=mat_idx))

        if tail_len > 0.005:
            t_pts = [
                xf @ Vector((side * height * 0.12, -height * 0.10, 0.002)),
                xf @ Vector((side * width * 0.18, -tail_len * 0.48, 0.014)),
                xf @ Vector((side * width * 0.28, -tail_len, 0.018)),
            ]
            t_radii = [(height * 0.14, 0.003), (height * 0.20, 0.003), (height * 0.26, 0.002)]
            faces.extend(_add_tube_along_points(bm, t_pts, t_radii, n_seg=6, mat_idx=mat_idx))

    if mat_gem is not None:
        faces.extend(_add_faceted_star_gem(bm, center + n * (height * 0.20), n, height * 0.24, 0.006, mat_gem=mat_gem))
    return faces


# ---------------------------------------------------------------------------
# 1. Hair & Cat Features (Cat Ears, Coiled Buns, 3-Tier Aurora Hair, Bangs, Ahoge, Cat Tail)
# ---------------------------------------------------------------------------

def build_cat_features_and_hair(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    shared_col: bpy.types.Collection,
) -> dict[str, bpy.types.Object]:
    created: dict[str, bpy.types.Object] = {}
    arm = lm.armature
    head = lm.head

    # Upgrade base VRoid Hair material with aurora texture & soft outline, and decimate dense VRoid hair if > 16k tris
    if lm.hair and lm.hair.type == "MESH":
        if len(lm.hair.data.polygons) > 16000:
            bpy.context.view_layer.objects.active = lm.hair
            dec = lm.hair.modifiers.new(name="HairBudgetDecimate", type="DECIMATE")
            dec.decimate_type = "COLLAPSE"
            dec.ratio = 12400.0 / len(lm.hair.data.polygons)
            dec.use_collapse_triangulate = True
            try:
                bpy.ops.object.modifier_move_to_index(modifier=dec.name, index=0)
            except Exception:
                pass
            bpy.ops.object.modifier_apply(modifier=dec.name)
            print(f"[Garments] Budgeted base Hair to {len(lm.hair.data.polygons)} tris.")
        for m in lm.hair.data.materials:
            if m and m.vrm_addon_extension.mtoon1.enabled:
                m1 = m.vrm_addon_extension.mtoon1
                m1.pbr_metallic_roughness.base_color_factor = (1.0, 1.0, 1.0, 1.0)
                m1.pbr_metallic_roughness.base_color_texture.index.source = _load_prep_image("Neeko_Hair_Aurora_Tex.png")
                mt = m1.extensions.vrmc_materials_mtoon
                mt.shade_color_factor = (0.54, 0.42, 0.70)
                mt.shade_multiply_texture.index.source = _load_prep_image("Neeko_Hair_Aurora_Tex.png")
                mt.matcap_texture.index.source = _load_prep_image("Neeko_Silk_MatCap.png")
                mt.matcap_factor = (0.35, 0.35, 0.42)
                mt.outline_width_mode = "none"
                mt.outline_width_factor = 0.0

    # A. Articulated Cat Ears (LeftCatEar_Base/Tip, RightCatEar_Base/Tip -> ~1.50-1.52m apex!)
    bm_ears = bmesh.new()
    uv_e = bm_ears.loops.layers.uv.verify()
    ear_base_z = lm.head_top_z - 0.032
    ear_tip_z = max(lm.head_top_z + 0.088, 1.515)  # ~1.52m target cat-ear top!
    ear_side_verts: dict[str, list[int]] = {"L_Base": [], "L_Tip": [], "R_Base": [], "R_Tip": []}

    for side_idx, side in enumerate((1.0, -1.0)):
        prefix = "L" if side > 0 else "R"
        p_root = Vector((side * 0.068, head.y - 0.005, ear_base_z))
        p_mid = Vector((side * 0.104, head.y - 0.006, 0.5 * (ear_base_z + ear_tip_z) + 0.006))
        p_tip = Vector((side * 0.132, head.y - 0.002, ear_tip_z))

        # Outer fur triangle-cone shell (rounded triangular anime cat ear)
        rings_pts: list[list[Vector]] = []
        n_rings = 7
        n_seg = 12
        for ri in range(n_rings):
            t = ri / (n_rings - 1)
            c = p_root.lerp(p_mid, min(1.0, t * 2.0)) if t < 0.5 else p_mid.lerp(p_tip, (t - 0.5) * 2.0)
            w_rad = (0.042 * (1.0 - 0.88 * (t ** 1.15)))
            d_rad = (0.022 * (1.0 - 0.85 * (t ** 1.1)))
            ring: list[Vector] = []
            for s in range(n_seg):
                ang = (s / n_seg) * math.tau
                # Slightly flattened front concave inner pocket
                dy = math.sin(ang) * d_rad
                if dy < 0.0:
                    dy *= 0.45
                dx = math.cos(ang) * w_rad
                ring.append(c + Vector((dx * 0.85, dy, -dx * side * 0.35)))
            rings_pts.append(ring)

        ring_vs = [[bm_ears.verts.new(p) for p in r] for r in rings_pts]
        for ri in range(n_rings - 1):
            t_mid = (ri + 0.5) / (n_rings - 1)
            for s in range(n_seg):
                sn = (s + 1) % n_seg
                f = bm_ears.faces.new((ring_vs[ri][s], ring_vs[ri][sn], ring_vs[ri + 1][sn], ring_vs[ri + 1][s]))
                # Only recessed center front pocket uses inner pink ear material; outer rim stays periwinkle-aurora
                ang_f = ((s + 0.5) / n_seg) * math.tau
                is_inner = (abs(math.cos(ang_f)) < 0.55) and (math.sin(ang_f) < -0.52) and (0.16 <= t_mid <= 0.68)
                f.material_index = 1 if is_inner else 0
                v_uv = 0.94 - (ri / (n_rings - 1)) * 0.38
                for lp in f.loops:
                    lp[uv_e].uv = (0.22, v_uv)

        # Cap tip & base
        bm_ears.faces.new(ring_vs[0][::-1]).material_index = 0
        bm_ears.faces.new(ring_vs[-1]).material_index = 0

        # Inner ear fluff tufts (2 cute wispy tufts at base of inner pinna)
        for tf_i in range(2):
            t_start = p_root + Vector((side * (0.010 + tf_i * 0.010), -0.014, 0.008))
            t_end = t_start + Vector((side * 0.022, -0.010, 0.028 - tf_i * 0.006))
            _add_tube_along_points(
                bm_ears,
                [t_start, t_start.lerp(t_end, 0.5), t_end],
                [0.007, 0.005, 0.0015],
                n_seg=6,
                mat_idx=1,
                u_range=(0.2, 0.4),
                v_range=(0.55, 0.85),
            )

        bm_ears.verts.index_update()
        # Record per-side weights by height along ear
        for v in bm_ears.verts:
            if (prefix == "L" and v.co.x > 0.0) or (prefix == "R" and v.co.x < 0.0):
                t_ear = max(0.0, min(1.0, (v.co.z - ear_base_z) / max(0.01, ear_tip_z - ear_base_z)))
                if t_ear < 0.45:
                    ear_side_verts[f"{prefix}_Base"].append(v.index)
                else:
                    ear_side_verts[f"{prefix}_Tip"].append(v.index)

    ears_obj = _create_mesh_object(
        "CatEars",
        bm_ears,
        [mats["hair_aurora"], mats["ear_inner"]],
        arm,
        shared_col,
    )
    vg_lb = ears_obj.vertex_groups.new(name="LeftCatEar_Base")
    vg_lt = ears_obj.vertex_groups.new(name="LeftCatEar_Tip")
    vg_rb = ears_obj.vertex_groups.new(name="RightCatEar_Base")
    vg_rt = ears_obj.vertex_groups.new(name="RightCatEar_Tip")
    for vi in range(len(ears_obj.data.vertices)):
        v = ears_obj.data.vertices[vi]
        t_ear = max(0.0, min(1.0, (v.co.z - ear_base_z) / max(0.01, ear_tip_z - ear_base_z)))
        w_tip = max(0.0, min(1.0, (t_ear - 0.25) / 0.55))
        w_base = 1.0 - w_tip
        if v.co.x >= 0.0:
            if w_base > 0.0:
                vg_lb.add([vi], w_base, "REPLACE")
            if w_tip > 0.0:
                vg_lt.add([vi], w_tip, "REPLACE")
        else:
            if w_base > 0.0:
                vg_rb.add([vi], w_base, "REPLACE")
            if w_tip > 0.0:
                vg_rt.add([vi], w_tip, "REPLACE")
    created["CatEars"] = ears_obj

    # B. Twin Coiled Side Buns + 3-Tier Aurora Wavy Locks + Translucent Front Bangs (透眉透眼)
    bm_buns = bmesh.new()
    for side in (-1.0, 1.0):
        bun_c = Vector((side * (lm.ear_side_x + 0.022), head.y + 0.010, lm.head_top_z - 0.048))
        # Spiral coiled cinnamon-roll bun (2.2 revolutions)
        c_pts: list[Vector] = []
        c_rads: list[float] = []
        steps = 26
        for i in range(steps):
            t = i / (steps - 1)
            ang = t * math.tau * 2.1
            rad_spiral = 0.036 * (1.0 - 0.72 * t)
            off_x = side * (0.004 + 0.026 * t)
            off_y = math.cos(ang) * rad_spiral
            off_z = math.sin(ang) * rad_spiral
            c_pts.append(bun_c + Vector((off_x, off_y, off_z)))
            c_rads.append(0.016 * (1.0 - 0.42 * t))
        _add_tube_along_points(bm_buns, c_pts, c_rads, n_seg=10, mat_idx=0, u_range=(0.05, 0.65), v_range=(0.55, 0.92))

        # Tier-2 & Tier-3 cascading wavy aurora side-locks falling below chest
        for strand_idx, (dy_off, r_strand, z_end) in enumerate(((-0.024, 0.018, lm.chest.z - 0.03), (0.012, 0.015, lm.waist_z + 0.04))):
            w_pts: list[Vector] = []
            w_rads: list[tuple[float, float]] = []
            n_w = 12
            start_p = bun_c + Vector((side * 0.010, dy_off, -0.022))
            for wi in range(n_w):
                tw = wi / (n_w - 1)
                pz = start_p.z * (1.0 - tw) + z_end * tw
                px = start_p.x + side * (0.035 * math.sin(tw * math.pi * 1.4 + strand_idx * 0.6) + 0.025 * tw)
                py = start_p.y + 0.018 * math.cos(tw * math.pi * 2.0) + 0.025 * tw
                w_pts.append(Vector((px, py, pz)))
                w_rads.append((r_strand * (1.0 - 0.65 * tw), r_strand * 0.65 * (1.0 - 0.65 * tw)))
            _add_tube_along_points(bm_buns, w_pts, w_rads, n_seg=8, mat_idx=0, u_range=(0.05, 0.65), v_range=(0.04, 0.85))

    buns_obj = _create_mesh_object("Hair_Buns_Locks", bm_buns, [mats["hair_aurora"]], arm, shared_col)
    vg_bl = buns_obj.vertex_groups.new(name="HairBun_L")
    vg_br = buns_obj.vertex_groups.new(name="HairBun_R")
    vg_hd = buns_obj.vertex_groups.new(name="Head")
    vg_uc = buns_obj.vertex_groups.new(name="UpperChest")
    for vi, v in enumerate(buns_obj.data.vertices):
        if v.co.z > lm.head.z:
            (vg_bl if v.co.x >= 0 else vg_br).add([vi], 0.85, "REPLACE")
            vg_hd.add([vi], 0.15, "ADD")
        else:
            t_low = max(0.0, min(1.0, (lm.head.z - v.co.z) / max(0.05, lm.head.z - lm.chest.z)))
            vg_hd.add([vi], 1.0 - 0.65 * t_low, "REPLACE")
            vg_uc.add([vi], 0.65 * t_low, "REPLACE")
    created["Hair_Buns_Locks"] = buns_obj

    # Translucent wispy forehead bang tips (透眉透眼) using right-hand alpha tips of Neeko_Hair_Aurora_Tex.png
    bm_bangs = bmesh.new()
    uv_bg = bm_bangs.loops.layers.uv.verify()
    eye_mid_z = 0.5 * (lm.eye_left.z + lm.eye_right.z)
    brow_y = lm.nose_bridge.y - 0.008
    for bi, bx in enumerate((-0.042, -0.022, -0.004, 0.015, 0.036)):
        b_pts = [
            Vector((bx, brow_y + 0.012, lm.head_top_z - 0.025)),
            Vector((bx * 1.08, brow_y - 0.002, eye_mid_z + 0.045)),
            Vector((bx * 1.15, brow_y - 0.005, eye_mid_z + 0.008)),
        ]
        hw = 0.0085
        rows: list[list[bmesh.types.BMVert]] = []
        for ri, bp in enumerate(b_pts):
            taper = 1.0 - 0.45 * (ri / 2.0)
            rows.append([
                bm_bangs.verts.new(bp + Vector((-hw * taper, 0.0, 0.0))),
                bm_bangs.verts.new(bp + Vector((0.0, -0.003, 0.0))),
                bm_bangs.verts.new(bp + Vector((hw * taper, 0.0, 0.0))),
            ])
        for ri in range(2):
            v_top = 0.62 - ri * 0.28
            v_bot = 0.62 - (ri + 1) * 0.28
            for ci in range(2):
                f = bm_bangs.faces.new((rows[ri][ci], rows[ri][ci + 1], rows[ri + 1][ci + 1], rows[ri + 1][ci]))
                f.material_index = 0
                u_l = 0.77 + ci * 0.10
                u_r = u_l + 0.10
                for lp, uv in zip(f.loops, ((u_l, v_top), (u_r, v_top), (u_r, v_bot), (u_l, v_bot))):
                    lp[uv_bg].uv = uv
    bangs_obj = _create_mesh_object("Hair_BangsAlpha", bm_bangs, [mats["hair_bangs_alpha"]], arm, shared_col, default_bone="Head")
    created["Hair_BangsAlpha"] = bangs_obj

    # C. Curved Top Ahoge (Ahoge_01 / Ahoge_02 -> apex ~1.54m)
    bm_aho = bmesh.new()
    aho_pts = [
        Vector((0.0, head.y - 0.004, lm.head_top_z - 0.004)),
        Vector((-0.012, head.y - 0.008, lm.head_top_z + 0.042)),
        Vector((-0.030, head.y - 0.006, lm.head_top_z + 0.088)),
        Vector((-0.012, head.y - 0.002, lm.head_top_z + 0.118)),
        Vector((0.022, head.y + 0.004, lm.head_top_z + 0.108)),
    ]
    aho_rads = [(0.007, 0.004), (0.008, 0.004), (0.006, 0.003), (0.004, 0.002), (0.001, 0.001)]
    _add_tube_along_points(bm_aho, aho_pts, aho_rads, n_seg=8, mat_idx=0, u_range=(0.05, 0.55), v_range=(0.60, 0.96))
    aho_obj = _create_mesh_object("Ahoge", bm_aho, [mats["hair_aurora"]], arm, shared_col)
    vg_a1 = aho_obj.vertex_groups.new(name="Ahoge_01")
    vg_a2 = aho_obj.vertex_groups.new(name="Ahoge_02")
    for vi, v in enumerate(aho_obj.data.vertices):
        t_a = max(0.0, min(1.0, (v.co.z - lm.head_top_z) / 0.10))
        if t_a < 0.45:
            vg_a1.add([vi], 1.0 - t_a, "REPLACE")
            vg_a2.add([vi], t_a, "ADD")
        else:
            vg_a1.add([vi], 1.0 - t_a, "REPLACE")
            vg_a2.add([vi], t_a, "ADD")
    created["Ahoge"] = aho_obj

    # D. Gradient Cat Tail (CatTail_01..04) — smooth continuous J/S curve
    bm_tail = bmesh.new()
    tail_root = Vector((0.0, lm.hips.y + 0.068, lm.hips.z - 0.010))
    tail_pts = [
        tail_root,
        tail_root + Vector((0.022, 0.068, -0.045)),
        tail_root + Vector((0.062, 0.122, -0.115)),
        tail_root + Vector((0.112, 0.165, -0.195)),
        tail_root + Vector((0.162, 0.192, -0.275)),
        tail_root + Vector((0.205, 0.202, -0.340)),
        tail_root + Vector((0.242, 0.192, -0.378)),
        tail_root + Vector((0.270, 0.168, -0.382)),
        tail_root + Vector((0.286, 0.138, -0.356)),
        tail_root + Vector((0.292, 0.116, -0.320)),
    ]
    tail_rads = [0.016, 0.019, 0.021, 0.023, 0.025, 0.026, 0.026, 0.024, 0.019, 0.011]
    _add_tube_along_points(
        bm_tail,
        tail_pts,
        tail_rads,
        n_seg=12,
        mat_idx=0,
        u_range=(0.10, 0.14),
        v_range=(0.95, 0.05),
    )
    tail_obj = _create_mesh_object("CatTail", bm_tail, [mats["hair_aurora"]], arm, shared_col)
    t_bones = [tail_obj.vertex_groups.new(name=f"CatTail_0{i}") for i in range(1, 5)]
    max_dy = max(0.01, max(v.co.y for v in tail_obj.data.vertices) - tail_root.y)
    min_tz = min(v.co.z for v in tail_obj.data.vertices)
    span_z = max(0.01, tail_root.z - min_tz)
    for vi, v in enumerate(tail_obj.data.vertices):
        s_t = max(0.0, min(1.0, 0.45 * ((v.co.y - tail_root.y) / max_dy) + 0.55 * ((tail_root.z - v.co.z) / span_z)))
        pos = s_t * 3.0
        idx0 = min(2, int(pos))
        frac = pos - idx0
        if 1.0 - frac > 0.001:
            t_bones[idx0].add([vi], 1.0 - frac, "REPLACE")
        if frac > 0.001:
            t_bones[idx0 + 1].add([vi], frac, "ADD")
    created["CatTail"] = tail_obj

    # E. Shared Star Hairpin + Chains (Accessory_Hairpin) & Star Ear-Cuff (Accessory_EarCuff)
    bm_pin = bmesh.new()
    pin_pos = Vector((lm.ear_side_x + 0.010, lm.nose_bridge.y + 0.008, lm.head_top_z - 0.038))
    pin_n = Vector((0.55, -0.78, 0.28)).normalized()
    _add_faceted_star_gem(bm_pin, pin_pos, pin_n, 0.024, 0.007, mat_gem=0, mat_bezel=1)
    # 3-link compact hanging star chain (short drop so zero shoulder clipping)
    for li in range(3):
        c_p = pin_pos + Vector((0.008, -0.002, -0.026 - li * 0.015))
        _add_faceted_star_gem(bm_pin, c_p, pin_n, 0.0075 - li * 0.001, 0.003, mat_gem=1 if li % 2 == 0 else 0)
    pin_obj = _create_mesh_object("Accessory_Hairpin", bm_pin, [mats["crystal_gem"], mats["gold_trim"]], arm, shared_col, default_bone="Head")
    created["Accessory_Hairpin"] = pin_obj

    bm_cuff = bmesh.new()
    cuff_c = Vector((0.068 + 0.036, head.y - 0.014, ear_base_z + 0.026))
    cuff_pts = [
        cuff_c + Vector((0.006, 0.008, 0.0)),
        cuff_c + Vector((0.012, -0.004, 0.0)),
        cuff_c + Vector((0.002, -0.010, -0.004)),
    ]
    _add_tube_along_points(bm_cuff, cuff_pts, [0.0022, 0.0024, 0.0022], n_seg=8, mat_idx=1)
    _add_faceted_star_gem(bm_cuff, cuff_c + Vector((0.011, -0.010, -0.003)), Vector((0.65, -0.75, 0.0)), 0.0085, 0.0035, mat_gem=0, mat_bezel=1)
    cuff_obj = _create_mesh_object("Accessory_EarCuff", bm_cuff, [mats["crystal_gem"], mats["gold_trim"]], arm, shared_col, default_bone="LeftCatEar_Base")
    created["Accessory_EarCuff"] = cuff_obj

    return created


# ---------------------------------------------------------------------------
# 2. Skirt_WeightProxy (Conical Frustum Proxy)
# ---------------------------------------------------------------------------

def build_skirt_weight_proxy(
    lm: BodyLandmarks,
    shared_col: bpy.types.Collection,
) -> bpy.types.Object:
    """Build clean conical frustum proxy Skirt_WeightProxy covering waist-to-hem skirt volume."""
    bm = bmesh.new()
    n_seg = 48
    n_rings = 16
    z_top = lm.skirt_waist_z + 0.020
    z_bot = lm.skirt_hem_z - 0.030

    rx_top, ry_top, cen_top = _body_ring_radius(lm.body, lm.skirt_waist_z)
    rx_top = max(rx_top + 0.012, 0.114)
    ry_top = max(ry_top + 0.012, 0.092)
    rx_bot = max(rx_top + 0.145, 0.255)
    ry_bot = max(ry_top + 0.135, 0.220)

    rings: list[list[bmesh.types.BMVert]] = []
    for ri in range(n_rings):
        t = ri / (n_rings - 1)
        z = z_top * (1.0 - t) + z_bot * t
        flare = t ** 0.85
        rx = rx_top * (1.0 - flare) + rx_bot * flare
        ry = ry_top * (1.0 - flare) + ry_bot * flare
        cx = cen_top.x
        cy = cen_top.y + 0.006 * t
        ring = []
        for s in range(n_seg):
            ang = (s / n_seg) * math.tau
            ring.append(bm.verts.new((cx + math.cos(ang) * rx, cy + math.sin(ang) * ry, z)))
        rings.append(ring)

    for ri in range(n_rings - 1):
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            bm.faces.new((rings[ri][s], rings[ri][sn], rings[ri + 1][sn], rings[ri + 1][s]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    old = bpy.data.objects.get("Skirt_WeightProxy")
    if old is not None:
        bpy.data.objects.remove(old, do_unlink=True)
    mesh = bpy.data.meshes.new("Skirt_WeightProxy_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    proxy = bpy.data.objects.new("Skirt_WeightProxy", mesh)
    shared_col.objects.link(proxy)
    proxy.parent = lm.armature
    proxy.hide_render = True
    proxy.hide_viewport = True
    proxy.display_type = "WIRE"
    return proxy


# ---------------------------------------------------------------------------
# 3. Outfit A (Full Ornate Original v6)
# ---------------------------------------------------------------------------

def build_outfit_a(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col_a: bpy.types.Collection,
) -> dict[str, bpy.types.Object]:
    out: dict[str, bpy.types.Object] = {}
    arm = lm.armature
    body = lm.body

    # 3.1 OutfitA_Top_Collar: Stand-up collar + keyhole chest ✦ brooch + cropped ruffled top
    bm_top = bmesh.new()
    # Stand-up neck collar
    neck_rx, neck_ry, neck_c = _body_ring_radius(body, lm.neck.z + 0.015)
    neck_rx = max(neck_rx + 0.005, 0.046)
    neck_ry = max(neck_ry + 0.005, 0.044)
    collar_rings = []
    for z_off, rad_sc in ((0.036, 1.04), (0.018, 1.01), (0.0, 1.04)):
        ring = []
        for s in range(24):
            ang = (s / 24.0) * math.tau
            ring.append(Vector((neck_c.x + math.cos(ang) * neck_rx * rad_sc, neck_c.y + math.sin(ang) * neck_ry * rad_sc, lm.neck.z + z_off)))
        collar_rings.append(ring)
    _add_solid_shell_from_rings(bm_top, collar_rings, lip_top=0.0022, lip_bot=0.0022, mat_outer=0, mat_lip=1)

    # Gold neck rim strip on collar top
    rim_pts = [p + Vector((0.0, 0.0, 0.001)) for p in collar_rings[0]] + [collar_rings[0][0] + Vector((0.0, 0.0, 0.001))]
    _add_tube_along_points(bm_top, rim_pts, [0.0022] * len(rim_pts), n_seg=6, cap_start=False, cap_end=False, mat_idx=1)

    # Cropped indigo bodice (from upper chest keyhole base down to cropped rib hem)
    bodice_rings = []
    z_top_b = lm.upper_chest.z + 0.036
    z_bot_b = lm.waist_z + 0.030
    for ri in range(6):
        t = ri / 5.0
        z = z_top_b * (1.0 - t) + z_bot_b * t
        ring = _sample_torso_ring(body, z, 28, pad=0.011)
        for s in range(28):
            ang = (s / 28.0) * math.tau
            if ri <= 1 and math.sin(ang) < -0.75:
                ring[s].z -= 0.022 * (1.0 - ri * 0.5) * ((-math.sin(ang) - 0.75) / 0.25)
        bodice_rings.append(ring)
    _add_solid_shell_from_rings(bm_top, bodice_rings, lip_top=0.0020, lip_bot=0.0022, mat_outer=0, mat_lip=1)

    # White ruffled hem under bodice
    ruffle_rings = []
    z_rf_top = z_bot_b + 0.004
    z_rf_bot = z_bot_b - 0.026
    rx_b, ry_b, cen_b = _body_ring_radius(body, z_rf_top)
    for ri in range(3):
        t = ri / 2.0
        z = z_rf_top * (1.0 - t) + z_rf_bot * t
        ring = []
        for s in range(36):
            ang = (s / 36.0) * math.tau
            pleat = 0.006 * math.sin(ang * 14.0) * t
            ring.append(Vector((cen_b.x + math.cos(ang) * (rx_b + 0.008 + 0.012 * t + pleat), cen_b.y + math.sin(ang) * (ry_b + 0.008 + 0.012 * t + pleat), z)))
        ruffle_rings.append(ring)
    _add_solid_shell_from_rings(bm_top, ruffle_rings, lip_top=0.0015, lip_bot=0.0018, mat_outer=2, mat_lip=2)

    # Keyhole straps + prominent chest ✦ crystal brooch
    rx_c, ry_c, cen_c = _body_ring_radius(body, lm.upper_chest.z + 0.032)
    brooch_pos = Vector((0.0, cen_c.y - ry_c - 0.014, lm.upper_chest.z + 0.028))
    _add_faceted_star_gem(bm_top, brooch_pos, Vector((0.0, -0.96, 0.26)), 0.028, 0.009, mat_gem=3, mat_bezel=1)
    for side in (-1.0, 1.0):
        strap_pts = [
            Vector((side * 0.024, neck_c.y - neck_ry, lm.neck.z + 0.004)),
            Vector((side * 0.042, cen_c.y - ry_c - 0.004, lm.upper_chest.z + 0.044)),
            Vector((side * 0.016, brooch_pos.y + 0.004, brooch_pos.z + 0.010)),
        ]
        _add_tube_along_points(bm_top, strap_pts, [0.0045, 0.004, 0.0035], n_seg=6, mat_idx=1)

    out["OutfitA_Top_Collar"] = _create_mesh_object(
        "OutfitA_Top_Collar",
        bm_top,
        [mats["indigo_cloth"], mats["gold_trim"], mats["white_ruffle"], mats["crystal_gem"]],
        arm,
        col_a,
    )

    # 3.2 OutfitA_Sleeves: Upper-arm white ruffle bands + bows + wide flared indigo sleeves w/ solidified cuffs
    bm_slv = bmesh.new()
    for side in (-1.0, 1.0):
        ua = lm.upper_arm_l if side > 0 else lm.upper_arm_r
        la = lm.lower_arm_l if side > 0 else lm.lower_arm_r
        hd = lm.hand_l if side > 0 else lm.hand_r
        arm_axis = (hd - ua).normalized()
        c_up, r_up = _body_limb_center_radius(body, ua, la, 0.42)
        c_el, r_el = _body_limb_center_radius(body, ua, la, 0.96)
        c_wr, r_wr = _body_limb_center_radius(body, la, hd, 0.90)

        # Upper arm white ruffle cuff band (generous clearance so zero bicep pinch)
        band_rings = []
        for bi, (off_x, rad_m) in enumerate(((-0.022, 1.24), (0.0, 1.38), (0.022, 1.24))):
            bc = c_up + arm_axis * off_x
            ring = []
            for s in range(18):
                ang = (s / 18.0) * math.tau
                flute = 0.003 * math.sin(ang * 9.0)
                ring.append(bc + Vector((0.0, math.cos(ang) * (r_up * rad_m + flute), math.sin(ang) * (r_up * rad_m + flute))))
            band_rings.append(ring)
        _add_solid_shell_from_rings(bm_slv, band_rings, lip_top=0.0018, lip_bot=0.0018, mat_outer=2, mat_lip=2)

        # Cute violet bow + gold ✦ charm on outer upper sleeve
        bow_c = c_up + Vector((0.0, 0.0, r_up * 1.42))
        _add_ribbon_bow(bm_slv, bow_c, Vector((0.0, -0.35, 0.94)), 0.048, 0.026, 0.032, mat_idx=3, mat_gem=1)

        # Wide flared indigo bell sleeve from mid-upper-arm past wrist
        slv_stations = [
            (c_up + arm_axis * 0.010, r_up * 1.24),
            (c_up.lerp(c_el, 0.50), r_up * 1.36),
            (c_el, r_el * 1.56),
            (c_el.lerp(c_wr, 0.5), r_el * 2.12),
            (c_wr + arm_axis * 0.010, r_wr * 3.12),
        ]
        slv_rings = []
        for sc, sr in slv_stations:
            ring = []
            for s in range(20):
                ang = (s / 20.0) * math.tau
                # Flared droop slightly downward (-Z) for authentic bell silhouette
                dz_droop = -0.012 if sc == slv_stations[-1][0] else 0.0
                ring.append(sc + Vector((0.0, math.cos(ang) * sr, math.sin(ang) * sr + dz_droop)))
            slv_rings.append(ring)
        _add_solid_shell_from_rings(bm_slv, slv_rings, lip_top=0.0022, lip_bot=0.0025, mat_outer=0, mat_lip=1)

        # White pleated inner cuff ruffle at sleeve end
        cuff_c = slv_stations[-1][0]
        cuff_r = slv_stations[-1][1] * 0.94
        cuff_rings = []
        for ci, off in enumerate((-0.012, 0.014)):
            ring = []
            for s in range(24):
                ang = (s / 24.0) * math.tau
                fl = 0.005 * math.sin(ang * 12.0) * ci
                ring.append(cuff_c + arm_axis * off + Vector((0.0, math.cos(ang) * (cuff_r + fl), math.sin(ang) * (cuff_r + fl) - 0.012)))
            cuff_rings.append(ring)
        _add_solid_shell_from_rings(bm_slv, cuff_rings, lip_top=0.0016, lip_bot=0.0018, mat_outer=2, mat_lip=2)

    out["OutfitA_Sleeves"] = _create_mesh_object(
        "OutfitA_Sleeves",
        bm_slv,
        [mats["indigo_cloth"], mats["gold_trim"], mats["white_ruffle"], mats["silk_violet"]],
        arm,
        col_a,
    )

    # 3.3 OutfitA_Overskirt: Multi-layered pointed starry overskirt + large rear violet bow
    bm_osk = bmesh.new()
    rx_w, ry_w, cen_w = _body_ring_radius(body, lm.skirt_waist_z)
    rx_w = max(rx_w + 0.009, 0.110)
    ry_w = max(ry_w + 0.009, 0.088)
    z_top = lm.skirt_waist_z + 0.014
    z_mid = lm.skirt_hem_z + 0.035
    z_tip = lm.skirt_hem_z - 0.025

    n_seg = 48
    osk_rings: list[list[Vector]] = []
    for ri in range(8):
        t = ri / 7.0
        flare = t ** 0.85
        rx = rx_w + 0.125 * flare
        ry = ry_w + 0.110 * flare
        ring = []
        for s in range(n_seg):
            ang = (s / n_seg) * math.tau
            # 6 pointed petal scallops (front open V-cut around -Y where sin(ang) ~ -1)
            front_open = max(0.0, (-math.sin(ang) - 0.82) / 0.18)
            scallop = 0.5 + 0.5 * math.cos(ang * 6.0)
            pleat = 0.007 * math.sin(ang * 18.0) * t
            z_cur = z_top * (1.0 - t) + (z_mid * (1.0 - 0.35 * scallop) + z_tip * (0.35 * scallop)) * t
            z_cur += front_open * 0.095 * t
            ring.append(Vector((cen_w.x + math.cos(ang) * (rx + pleat), cen_w.y + math.sin(ang) * (ry + pleat), z_cur)))
        osk_rings.append(ring)
    _add_solid_shell_from_rings(
        bm_osk,
        osk_rings,
        lip_top=0.0022,
        lip_bot=0.0020,
        mat_outer=0,
        mat_lip=1,
        u_range=(0.02, 0.98),
        v_range=(0.27, 0.65),
    )
    # Large rear violet bow at back waist
    rear_bow_pos = Vector((0.0, cen_w.y + ry_w + 0.022, z_top - 0.022))
    _add_ribbon_bow(bm_osk, rear_bow_pos, Vector((0.0, 0.96, 0.18)), 0.165, 0.095, 0.135, mat_idx=2, mat_gem=1)

    out["OutfitA_Overskirt"] = _create_mesh_object(
        "OutfitA_Overskirt",
        bm_osk,
        [mats["star_skirt_trim"], mats["gold_trim"], mats["silk_violet"]],
        arm,
        col_a,
    )

    # 3.4 OutfitA_Petticoat: Eyelet alpha-cutout ruffled petticoat under overskirt
    bm_pet = bmesh.new()
    pet_rings: list[list[Vector]] = []
    z_p_top = lm.skirt_waist_z + 0.006
    z_p_bot = lm.skirt_hem_z + 0.005
    for ri in range(6):
        t = ri / 5.0
        z = z_p_top * (1.0 - t) + z_p_bot * t
        rx = (rx_w - 0.003) + 0.105 * (t ** 0.85)
        ry = (ry_w - 0.003) + 0.092 * (t ** 0.85)
        ring = []
        for s in range(n_seg):
            ang = (s / n_seg) * math.tau
            pleat = 0.008 * math.sin(ang * 20.0) * t
            ring.append(Vector((cen_w.x + math.cos(ang) * (rx + pleat), cen_w.y + math.sin(ang) * (ry + pleat), z)))
        pet_rings.append(ring)
    _add_solid_shell_from_rings(
        bm_pet,
        pet_rings,
        lip_top=0.0015,
        lip_bot=0.0,
        mat_outer=0,
        mat_lip=0,
        u_range=(0.0, 1.0),
        v_range=(0.70, 0.98),
    )
    out["OutfitA_Petticoat"] = _create_mesh_object(
        "OutfitA_Petticoat",
        bm_pet,
        [mats["lace_alpha"]],
        arm,
        col_a,
    )

    # 3.5 OutfitA_WaistChains: Belt-hugging double gold waist chains + ✦ pendants (NO separate SpringBone!)
    bm_chn = bmesh.new()
    for ci, (z_off, sag_front, r_pad) in enumerate(((0.002, 0.012, 0.007), (-0.018, 0.042, 0.011))):
        c_pts = []
        for s in range(33):
            ang = (s / 32.0) * math.tau
            front_factor = max(0.0, -math.sin(ang))
            z = (z_top - 0.008 + z_off) - sag_front * (front_factor ** 1.4)
            rx_c, ry_c, cen_c = _body_ring_radius(body, z)
            rx_c = max(rx_c, rx_w) + 0.014 + r_pad
            ry_c = max(ry_c, ry_w) + 0.014 + r_pad
            c_pts.append(Vector((cen_c.x + math.cos(ang) * rx_c, cen_c.y + math.sin(ang) * ry_c, z)))
        _add_tube_along_points(bm_chn, c_pts, [0.0026] * len(c_pts), n_seg=6, cap_start=False, cap_end=False, mat_idx=0)
    # Front central ✦ clasp + two side ✦ pendants hugging contour
    for ang_deg, z_p, sz in ((-90.0, z_top - 0.018, 0.015), (-58.0, z_top - 0.050, 0.011), (-122.0, z_top - 0.050, 0.011)):
        a = math.radians(ang_deg)
        p_pos = Vector((cen_w.x + math.cos(a) * (rx_w + 0.025), cen_w.y + math.sin(a) * (ry_w + 0.025), z_p))
        p_norm = Vector((math.cos(a), math.sin(a), -0.15)).normalized()
        _add_faceted_star_gem(bm_chn, p_pos, p_norm, sz, 0.0045, mat_gem=1, mat_bezel=0)
    out["OutfitA_WaistChains"] = _create_mesh_object(
        "OutfitA_WaistChains",
        bm_chn,
        [mats["gold_trim"], mats["crystal_gem"]],
        arm,
        col_a,
    )

    # 3.6 OutfitA_Stockings: Thigh-high stockings + right-thigh ✦ garter strap
    out["OutfitA_Stockings"] = _build_thigh_high_stockings(
        "OutfitA_Stockings", lm, mats, col_a, right_double_strap=False
    )

    # 3.7 OutfitA_Boots: Low block-heel starry ankle boots strictly grounded at Z = 0.000
    out["OutfitA_Boots"] = _build_boots_outfit_a(lm, mats, col_a)

    return out


# ---------------------------------------------------------------------------
# 4. Outfit B (Work Holo-Tech v6)
# ---------------------------------------------------------------------------

def build_outfit_b(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col_b: bpy.types.Collection,
) -> dict[str, bpy.types.Object]:
    out: dict[str, bpy.types.Object] = {}
    arm = lm.armature
    body = lm.body

    # 4.1 OutfitB_Jacket_Top: Cropped scholar-tech jacket w/ thick lapels, >_ sleeve patch, ✦ pin + starry inner top
    bm_jkt = bmesh.new()
    # Starry inner crop top (high ruffled mock collar + starry bodice, contour-sampled over bust)
    z_in_top = lm.neck.z + 0.024
    z_in_bot = lm.waist_z + 0.026
    in_rings = []
    for ri in range(6):
        t = ri / 5.0
        z = z_in_top * (1.0 - t) + z_in_bot * t
        in_rings.append(_sample_torso_ring(body, z, 24, pad=0.0095))
    _add_solid_shell_from_rings(bm_jkt, in_rings, lip_top=0.0018, lip_bot=0.0018, mat_outer=2, mat_lip=3, u_range=(0.05, 0.95), v_range=(0.30, 0.62))

    # Open-front cropped jacket body + solidified thick lapels (3.0 mm)
    # Taper top shoulder ring slightly inward so open corners sit cleanly on collarbones (never spike over armpit)
    z_jk_top = lm.upper_chest.z + 0.064
    z_jk_bot = lm.waist_z + 0.038
    jkt_rings: list[list[Vector]] = []
    n_arc = 22
    for ri in range(6):
        t = ri / 5.0
        z = z_jk_top * (1.0 - t) + z_jk_bot * t
        ring = _sample_torso_ring(body, z, 32, pad=0.016 + 0.004 * t, max_torso_x=0.118)
        # Keep only open-front arc (ang from -62 deg around back to 242 deg)
        arc_ring: list[Vector] = []
        for s in range(n_arc):
            frac = s / (n_arc - 1)
            ang = math.radians(-62.0 + frac * 304.0)
            # Sample corresponding torso ray
            d_out = Vector((math.cos(ang), math.sin(ang), 0.0))
            rx_r, ry_r, cen_r = _body_ring_radius(body, z, max_torso_x=0.118)
            hit = _raycast_mesh(body, Vector((cen_r.x, cen_r.y, z)) + d_out * 0.18, -d_out, 0.19)
            if hit is not None and abs(hit[0].x) <= 0.118:
                pt = hit[0] + d_out * (0.016 + 0.004 * t)
            else:
                pt = Vector((cen_r.x + d_out.x * (rx_r + 0.016), cen_r.y + d_out.y * (ry_r + 0.016), z))
            # Clamp lateral extent below shoulder socket so torso jacket doesn't overhang into UpperArm
            max_side_x = 0.094 if ri <= 1 else 0.112
            if abs(pt.x) > max_side_x:
                pt.x = math.copysign(max_side_x, pt.x)
            arc_ring.append(pt)
        jkt_rings.append(arc_ring)
    _add_solid_shell_from_rings(bm_jkt, jkt_rings, closed_u=False, lip_top=0.0025, lip_bot=0.0030, mat_outer=0, mat_lip=1)

    # Thick sculpted vertical lapels (3.0 mm) on left & right front jacket edges
    for side in (-1.0, 1.0):
        ang_edge = math.radians(-62.0 if side > 0 else 242.0)
        lapel_rings = []
        for ri in range(5):
            t = ri / 4.0
            z = z_jk_top * (1.0 - t) + z_jk_bot * t
            rx, ry, cen = _body_ring_radius(body, z, max_torso_x=0.118)
            rx += 0.018
            ry += 0.018
            p_in = Vector((cen.x + math.cos(ang_edge) * rx, cen.y + math.sin(ang_edge) * ry, z))
            p_out = p_in + Vector((side * 0.022 * (1.0 - 0.35 * t), -0.006, 0.0))
            lapel_rings.append([p_in, p_out, p_out + Vector((0.0, 0.004, 0.0)), p_in + Vector((0.0, 0.004, 0.0))])
        for ri in range(4):
            for k in range(4):
                kn = (k + 1) % 4
                vs = [bm_jkt.verts.new(p) for p in (lapel_rings[ri][k], lapel_rings[ri][kn], lapel_rings[ri + 1][kn], lapel_rings[ri + 1][k])]
                bm_jkt.faces.new(vs).material_index = 3

    # 3/4 jacket sleeves + rounded shoulder cap + rolled cuffs (2.5 mm)
    for side in (-1.0, 1.0):
        sh = lm.shoulder_l if side > 0 else lm.shoulder_r
        ua = lm.upper_arm_l if side > 0 else lm.upper_arm_r
        la = lm.lower_arm_l if side > 0 else lm.lower_arm_r
        hd = lm.hand_l if side > 0 else lm.hand_r
        c0, r0 = _body_limb_center_radius(body, ua, la, 0.06)
        stations = [
            (sh.lerp(ua, 0.72), r0 + 0.016),
            _body_limb_center_radius(body, ua, la, 0.08),
            _body_limb_center_radius(body, ua, la, 0.35),
            _body_limb_center_radius(body, ua, la, 0.68),
            _body_limb_center_radius(body, ua, la, 0.96),
            _body_limb_center_radius(body, la, hd, 0.48),
        ]
        slv_rings = []
        for idx_s, (sc, sr) in enumerate(stations):
            rad = sr + (0.015 if idx_s < 5 else 0.019)
            slv_rings.append([sc + Vector((0.0, math.cos(a) * rad, math.sin(a) * rad)) for a in [(k / 16.0) * math.tau for k in range(16)]])
        _add_solid_shell_from_rings(bm_jkt, slv_rings, lip_top=0.0022, lip_bot=0.0025, mat_outer=0, mat_lip=3)

    # ✦ Lapel pin on left lapel (+X) & >_ glowing terminal patch on left outer sleeve
    rx_l, ry_l, cen_l = _body_ring_radius(body, lm.upper_chest.z + 0.035)
    _add_faceted_star_gem(bm_jkt, Vector((0.068, cen_l.y - ry_l - 0.018, lm.upper_chest.z + 0.032)), Vector((0.18, -0.96, 0.15)), 0.012, 0.004, mat_gem=5, mat_bezel=1)

    c_patch, r_patch = _body_limb_center_radius(body, lm.upper_arm_l, lm.lower_arm_l, 0.42)
    p_center = c_patch + Vector((0.0, 0.0, r_patch + 0.016))
    patch_vs = [
        bm_jkt.verts.new(p_center + Vector((-0.020, -0.018, 0.0))),
        bm_jkt.verts.new(p_center + Vector((0.020, -0.018, 0.0))),
        bm_jkt.verts.new(p_center + Vector((0.020, 0.018, 0.0))),
        bm_jkt.verts.new(p_center + Vector((-0.020, 0.018, 0.0))),
    ]
    fp = bm_jkt.faces.new(patch_vs)
    fp.material_index = 4
    uv_j = bm_jkt.loops.layers.uv.verify()
    for lp, uv in zip(fp.loops, ((0.03, 0.03), (0.47, 0.03), (0.47, 0.47), (0.03, 0.47))):
        lp[uv_j].uv = uv

    out["OutfitB_Jacket_Top"] = _create_mesh_object(
        "OutfitB_Jacket_Top",
        bm_jkt,
        [mats["indigo_cloth"], mats["gold_trim"], mats["star_skirt_trim"], mats["white_ruffle"], mats["star_emblem"], mats["crystal_gem"]],
        arm,
        col_b,
    )

    # 4.2 OutfitB_Skirt: Aurora-hem knife-pleated skirt + eyelet lace petticoat + hip pouch + slim gold chain
    bm_bsk = bmesh.new()
    rx_w, ry_w, cen_w = _body_ring_radius(body, lm.skirt_waist_z)
    rx_w = max(rx_w + 0.009, 0.110)
    ry_w = max(ry_w + 0.009, 0.088)
    z_top = lm.skirt_waist_z + 0.012
    z_bot = lm.skirt_hem_z + 0.012
    n_seg = 48
    sk_rings = []
    for ri in range(7):
        t = ri / 6.0
        z = z_top * (1.0 - t) + z_bot * t
        rx = rx_w + 0.112 * (t ** 0.85)
        ry = ry_w + 0.100 * (t ** 0.85)
        ring = []
        for s in range(n_seg):
            ang = (s / n_seg) * math.tau
            pleat = 0.007 * (1.0 if s % 2 == 0 else -1.0) * (0.25 + 0.75 * t)
            ring.append(Vector((cen_w.x + math.cos(ang) * (rx + pleat), cen_w.y + math.sin(ang) * (ry + pleat), z)))
        sk_rings.append(ring)
    _add_solid_shell_from_rings(
        bm_bsk,
        sk_rings,
        lip_top=0.0020,
        lip_bot=0.0020,
        mat_outer=0,
        mat_lip=0,
        u_range=(0.0, 1.0),
        v_range=(0.055, 0.235),  # Bottom aurora neon hem band of neeko_lace_alpha_and_skirt_trim.png!
    )
    # Eyelet lace petticoat peek below pleated skirt
    pet_rings = []
    for ri in range(4):
        t = ri / 3.0
        z = (z_bot + 0.045) * (1.0 - t) + (z_bot - 0.018) * t
        rx = (rx_w + 0.070) + 0.042 * t
        ry = (ry_w + 0.062) + 0.036 * t
        ring = [Vector((cen_w.x + math.cos(a) * rx, cen_w.y + math.sin(a) * ry, z)) for a in [(s / n_seg) * math.tau for s in range(n_seg)]]
        pet_rings.append(ring)
    _add_solid_shell_from_rings(bm_bsk, pet_rings, lip_top=0.0012, lip_bot=0.0, mat_outer=1, mat_lip=1, u_range=(0.0, 1.0), v_range=(0.70, 0.96))

    # Slim gold waist chain + hip pouch (left hip -X/+X per v6)
    ch_pts = []
    for s in range(33):
        ang = (s / 32.0) * math.tau
        z_c = z_top - 0.012 - 0.024 * max(0.0, math.cos(ang))
        ch_pts.append(Vector((cen_w.x + math.cos(ang) * (rx_w + 0.018), cen_w.y + math.sin(ang) * (ry_w + 0.018), z_c)))
    _add_tube_along_points(bm_bsk, ch_pts, [0.0022] * len(ch_pts), n_seg=6, cap_start=False, cap_end=False, mat_idx=2)

    pouch_res = bmesh.ops.create_cube(bm_bsk, size=1.0)
    bmesh.ops.scale(bm_bsk, vec=(0.026, 0.056, 0.068), verts=pouch_res["verts"])
    bmesh.ops.translate(bm_bsk, vec=(-(rx_w + 0.044), cen_w.y - 0.018, z_top - 0.058), verts=pouch_res["verts"])
    for v in pouch_res["verts"]:
        for f in v.link_faces:
            f.material_index = 3

    out["OutfitB_Skirt"] = _create_mesh_object(
        "OutfitB_Skirt",
        bm_bsk,
        [mats["star_skirt_trim"], mats["lace_alpha"], mats["gold_trim"], mats["indigo_cloth"]],
        arm,
        col_b,
    )

    # 4.3 OutfitB_Gloves: Fingerless bow cuffs (6 dense wrist rings for clean twist & zero wrist poke-through)
    bm_glv = bmesh.new()
    for side in (-1.0, 1.0):
        la = lm.lower_arm_l if side > 0 else lm.lower_arm_r
        hd = lm.hand_l if side > 0 else lm.hand_r
        arm_axis = (hd - la).normalized()
        c_wr, r_wr = _body_limb_center_radius(body, la, hd, 0.90)
        glv_rings = []
        for off, r_m in ((-0.045, 1.28), (-0.025, 1.22), (-0.005, 1.18), (0.015, 1.18), (0.032, 1.16), (0.046, 1.14)):
            gc = c_wr + arm_axis * off
            glv_rings.append([gc + Vector((0.0, math.cos(a) * r_wr * r_m, math.sin(a) * r_wr * r_m)) for a in [(k / 14.0) * math.tau for k in range(14)]])
        _add_solid_shell_from_rings(bm_glv, glv_rings, lip_top=0.0015, lip_bot=0.0015, mat_outer=0, mat_lip=1)
        _add_ribbon_bow(bm_glv, c_wr + Vector((0.0, 0.0, r_wr * 1.32)), Vector((0.0, -0.2, 0.98)), 0.036, 0.020, 0.018, mat_idx=2, mat_gem=1)
    out["OutfitB_Gloves"] = _create_mesh_object(
        "OutfitB_Gloves",
        bm_glv,
        [mats["indigo_cloth"], mats["gold_trim"], mats["silk_violet"]],
        arm,
        col_b,
    )

    # 4.4 OutfitB_Stockings & OutfitB_Boots (flat work boots, Z = 0.000)
    out["OutfitB_Stockings"] = _build_thigh_high_stockings(
        "OutfitB_Stockings", lm, mats, col_b, right_double_strap=True
    )
    out["OutfitB_Boots"] = _build_boots_outfit_b(lm, mats, col_b)

    # 4.5 Outfit B Accessories: Glasses, Open-Band ✦ Headset (NO crown pressure!), Toggleable HoloUI
    out["Accessory_Glasses"] = _build_half_rim_glasses(lm, mats, col_b)
    out["Accessory_Headphones"] = _build_open_band_headset(lm, mats, col_b)
    out["Accessory_HoloUI"] = _build_holo_ui(lm, mats, col_b)

    return out


def _build_thigh_high_stockings(
    name: str,
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
    right_double_strap: bool,
) -> bpy.types.Object:
    bm = bmesh.new()
    for side in (-1.0, 1.0):
        ul = lm.upper_leg_l if side > 0 else lm.upper_leg_r
        ll = lm.lower_leg_l if side > 0 else lm.lower_leg_r
        ft = lm.foot_l if side > 0 else lm.foot_r
        stations = [
            (_body_limb_center_radius(lm.body, ul, ll, 0.40)[0], 0.0052),
            (_body_limb_center_radius(lm.body, ul, ll, 0.58)[0], 0.0052),
            (_body_limb_center_radius(lm.body, ul, ll, 0.76)[0], 0.0055),
            (_body_limb_center_radius(lm.body, ul, ll, 0.89)[0], 0.0068),
            (_body_limb_center_radius(lm.body, ul, ll, 0.97)[0], 0.0075),
            (_body_limb_center_radius(lm.body, ul, ll, 1.00)[0], 0.0078),
            (_body_limb_center_radius(lm.body, ll, ft, 0.07)[0], 0.0072),
            (_body_limb_center_radius(lm.body, ll, ft, 0.18)[0], 0.0060),
            (_body_limb_center_radius(lm.body, ll, ft, 0.38)[0], 0.0052),
            (_body_limb_center_radius(lm.body, ll, ft, 0.68)[0], 0.0052),
            (_body_limb_center_radius(lm.body, ll, ft, 0.92)[0], 0.0052),
        ]
        rings = [_sample_limb_ring(lm.body, sc, 16, pad=pad) for sc, pad in stations]
        _add_solid_shell_from_rings(bm, rings, lip_top=0.0015, lip_bot=0.0, mat_outer=0, mat_lip=1)

        # Garter strap + ✦ charm on right thigh (side < 0 in world X)
        if side < 0:
            gc, gr = _body_limb_center_radius(lm.body, ul, ll, 0.34)
            g_pts = [gc + Vector((math.cos(a) * (gr + 0.004), math.sin(a) * (gr + 0.004), 0.0)) for a in [(k / 17.0) * math.tau for k in range(17)]]
            _add_tube_along_points(bm, g_pts, [0.003] * len(g_pts), n_seg=6, cap_start=False, cap_end=False, mat_idx=1)
            _add_faceted_star_gem(bm, gc + Vector((0.0, -(gr + 0.008), -0.012)), Vector((0.0, -1.0, 0.0)), 0.011, 0.004, mat_gem=2, mat_bezel=1)
            if right_double_strap:
                gc2, gr2 = _body_limb_center_radius(lm.body, ul, ll, 0.27)
                g2_pts = [gc2 + Vector((math.cos(a) * (gr2 + 0.004), math.sin(a) * (gr2 + 0.004), 0.0)) for a in [(k / 17.0) * math.tau for k in range(17)]]
                _add_tube_along_points(bm, g2_pts, [0.0028] * len(g2_pts), n_seg=6, cap_start=False, cap_end=False, mat_idx=0)
    return _create_mesh_object(name, bm, [mats["stockings_silk"], mats["gold_trim"], mats["crystal_gem"]], lm.armature, col)


def _build_boots_outfit_a(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    """Low block-heel starry ankle boots with sole strictly on Z = 0.000."""
    bm = bmesh.new()
    for side in (-1.0, 1.0):
        ll = lm.lower_leg_l if side > 0 else lm.lower_leg_r
        ft = lm.foot_l if side > 0 else lm.foot_r
        to = lm.toe_l if side > 0 else lm.toe_r
        c_calf, r_calf = _body_limb_center_radius(lm.body, ll, ft, 0.72)
        cx = ft.x
        cy_heel = ft.y + 0.010
        cy_toe = to.y - 0.056

        # 1. Boot shaft (folded white/gold cuff at top -> overlaps foot upper cleanly)
        shaft_rings = [
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.014), c_calf.y + math.sin(a) * (r_calf + 0.014), ft.z + 0.112)) for a in [(k / 16.0) * math.tau for k in range(16)]],
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.010), c_calf.y + math.sin(a) * (r_calf + 0.010), ft.z + 0.068)) for a in [(k / 16.0) * math.tau for k in range(16)]],
            [Vector((cx + math.cos(a) * 0.042, ft.y + math.sin(a) * 0.045, 0.034)) for a in [(k / 16.0) * math.tau for k in range(16)]],
        ]
        _add_solid_shell_from_rings(bm, shaft_rings, lip_top=0.0025, lip_bot=0.0, mat_outer=0, mat_lip=1)

        # White scalloped cuff lip + gold trim
        cuff_rings = [
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.018), c_calf.y + math.sin(a) * (r_calf + 0.018), ft.z + 0.118)) for a in [(k / 16.0) * math.tau for k in range(16)]],
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.015), c_calf.y + math.sin(a) * (r_calf + 0.015), ft.z + 0.092)) for a in [(k / 16.0) * math.tau for k in range(16)]],
        ]
        _add_solid_shell_from_rings(bm, cuff_rings, lip_top=0.0025, lip_bot=0.0020, mat_outer=1, mat_lip=2)

        # 2. Boot foot upper (flush onto 2.4cm block-heel & 0.8cm forefoot sole; extra toe vamp clearance)
        f_stations = [
            (cy_heel, 0.040, 0.022, ft.z + 0.010),
            (0.5 * (cy_heel + to.y), 0.042, 0.009, 0.072),
            (to.y - 0.010, 0.041, 0.005, 0.054),
            (cy_toe, 0.032, 0.005, 0.032),
        ]
        foot_rings = []
        for y_pos, hw, z_bot, z_top in f_stations:
            zc = 0.5 * (z_bot + z_top)
            hz = 0.5 * (z_top - z_bot)
            ring = []
            for k in range(12):
                ang = (k / 12.0) * math.tau
                ring.append(Vector((cx + math.cos(ang) * hw, y_pos, zc + math.sin(ang) * hz)))
            foot_rings.append(ring)
        for ri in range(len(foot_rings) - 1):
            r0 = [bm.verts.new(p) for p in foot_rings[ri]]
            r1 = [bm.verts.new(p) for p in foot_rings[ri + 1]]
            for k in range(12):
                kn = (k + 1) % 12
                bm.faces.new((r0[k], r0[kn], r1[kn], r1[k])).material_index = 0
        # Cap heel & toe
        bm.faces.new([bm.verts.new(p) for p in foot_rings[0][::-1]]).material_index = 0
        bm.faces.new([bm.verts.new(p) for p in foot_rings[-1]]).material_index = 0

        # 3. Low block heel (bottom strictly at Z = 0.000!) + contoured forefoot sole (bottom strictly at Z = 0.000!)
        heel_res = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(0.052, 0.048, 0.026), verts=heel_res["verts"])
        bmesh.ops.translate(bm, vec=(cx, cy_heel - 0.006, 0.013), verts=heel_res["verts"])
        for v in heel_res["verts"]:
            for f in v.link_faces:
                f.material_index = 2

        sole_pts = [
            (to.y + 0.020, 0.036),
            (to.y - 0.010, 0.038),
            (cy_toe + 0.008, 0.030),
            (cy_toe - 0.006, 0.018),
        ]
        s_bot_rings = [[bm.verts.new((cx + math.cos((k / 10.0) * math.tau) * hw, y_p, 0.0)) for k in range(10)] for y_p, hw in sole_pts]
        s_top_rings = [[bm.verts.new((cx + math.cos((k / 10.0) * math.tau) * hw, y_p, 0.011)) for k in range(10)] for y_p, hw in sole_pts]
        for ri in range(len(sole_pts) - 1):
            for k in range(10):
                kn = (k + 1) % 10
                bm.faces.new((s_bot_rings[ri][k], s_top_rings[ri][k], s_top_rings[ri + 1][k], s_bot_rings[ri + 1][k])).material_index = 4
            bm.faces.new((s_top_rings[ri][0], s_top_rings[ri][5], s_top_rings[ri + 1][5], s_top_rings[ri + 1][0])).material_index = 4
        # Simpler solid oval forefoot sole box matching toe contour
        for r_list in (s_bot_rings, s_top_rings):
            for row in r_list:
                for v in row:
                    bm.verts.remove(v)
        sole_mat = Matrix.Translation((cx, to.y - 0.014, 0.0055)) @ Matrix.Diagonal((0.036, 0.042, 0.0055, 1.0))
        sole_res = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=14, radius1=1.0, radius2=0.96, depth=2.0, matrix=sole_mat)
        for v in sole_res["verts"]:
            for f in v.link_faces:
                f.material_index = 4

        # Rear violet mini-bow + vamp ✦ crest
        _add_ribbon_bow(bm, Vector((cx, cy_heel + 0.036, ft.z + 0.082)), Vector((0.0, 1.0, 0.1)), 0.042, 0.024, 0.022, mat_idx=3, mat_gem=2)
        _add_faceted_star_gem(bm, Vector((cx, to.y - 0.005, 0.052)), Vector((0.0, -0.78, 0.62)), 0.012, 0.004, mat_gem=2, mat_bezel=2)

    return _create_mesh_object(
        "OutfitA_Boots",
        bm,
        [mats["indigo_cloth"], mats["white_ruffle"], mats["gold_trim"], mats["silk_violet"], mats["boot_sole"]],
        lm.armature,
        col,
    )


def _build_boots_outfit_b(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    """Flatter lace-up starry work boots with lug sole strictly on Z = 0.000."""
    bm = bmesh.new()
    for side in (-1.0, 1.0):
        ll = lm.lower_leg_l if side > 0 else lm.lower_leg_r
        ft = lm.foot_l if side > 0 else lm.foot_r
        to = lm.toe_l if side > 0 else lm.toe_r
        c_calf, r_calf = _body_limb_center_radius(lm.body, ll, ft, 0.66)
        cx = ft.x
        cy_heel = ft.y + 0.012
        cy_toe = to.y - 0.050

        # 1. Tall work boot shaft + white padded cuff (overlaps foot upper cleanly)
        shaft_rings = [
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.014), c_calf.y + math.sin(a) * (r_calf + 0.014), ft.z + 0.135)) for a in [(k / 16.0) * math.tau for k in range(16)]],
            [Vector((c_calf.x + math.cos(a) * (r_calf + 0.011), c_calf.y + math.sin(a) * (r_calf + 0.011), ft.z + 0.075)) for a in [(k / 16.0) * math.tau for k in range(16)]],
            [Vector((cx + math.cos(a) * 0.044, ft.y + math.sin(a) * 0.047, 0.026)) for a in [(k / 16.0) * math.tau for k in range(16)]],
        ]
        _add_solid_shell_from_rings(bm, shaft_rings, lip_top=0.0025, lip_bot=0.0, mat_outer=0, mat_lip=1)

        # 2. Flat-soled boot foot body (sits on 1.5cm flat lug sole)
        f_stations = [
            (cy_heel, 0.042, 0.014, ft.z + 0.012),
            (0.5 * (cy_heel + to.y), 0.044, 0.014, 0.068),
            (to.y - 0.008, 0.044, 0.014, 0.054),
            (cy_toe, 0.028, 0.014, 0.034),
        ]
        foot_rings = []
        for y_pos, hw, z_bot, z_top in f_stations:
            zc = 0.5 * (z_bot + z_top)
            hz = 0.5 * (z_top - z_bot)
            foot_rings.append([Vector((cx + math.cos((k / 12.0) * math.tau) * hw, y_pos, zc + math.sin((k / 12.0) * math.tau) * hz)) for k in range(12)])
        for ri in range(len(foot_rings) - 1):
            r0 = [bm.verts.new(p) for p in foot_rings[ri]]
            r1 = [bm.verts.new(p) for p in foot_rings[ri + 1]]
            for k in range(12):
                kn = (k + 1) % 12
                bm.faces.new((r0[k], r0[kn], r1[kn], r1[k])).material_index = 0
        bm.faces.new([bm.verts.new(p) for p in foot_rings[0][::-1]]).material_index = 0
        bm.faces.new([bm.verts.new(p) for p in foot_rings[-1]]).material_index = 0

        # 3. Full-length contoured flat lugged sole strictly on Z = 0.000 (0.000 .. 0.015m)
        sole_mat = Matrix.Translation((cx, 0.5 * (cy_heel + cy_toe), 0.0075)) @ Matrix.Diagonal((0.042, 0.5 * abs(cy_heel - cy_toe) + 0.014, 0.0075, 1.0))
        sole_res = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=1.0, radius2=0.96, depth=2.0, matrix=sole_mat)
        for v in sole_res["verts"]:
            for f in v.link_faces:
                f.material_index = 3

        # 4. Criss-cross white laces + outer star badge
        for li in range(4):
            lz = ft.z + 0.025 + li * 0.025
            ly = ft.y - 0.044 + li * 0.005
            _add_tube_along_points(bm, [Vector((cx - 0.016, ly, lz)), Vector((cx + 0.016, ly, lz + 0.010))], [0.0022, 0.0022], n_seg=6, mat_idx=1)
            _add_tube_along_points(bm, [Vector((cx + 0.016, ly, lz)), Vector((cx - 0.016, ly, lz + 0.010))], [0.0022, 0.0022], n_seg=6, mat_idx=1)
        _add_faceted_star_gem(bm, Vector((cx + side * 0.046, ft.y, ft.z + 0.085)), Vector((side, 0.0, 0.0)), 0.013, 0.004, mat_gem=2, mat_bezel=2)

    return _create_mesh_object(
        "OutfitB_Boots",
        bm,
        [mats["indigo_cloth"], mats["white_ruffle"], mats["gold_trim"], mats["boot_sole"]],
        lm.armature,
        col,
    )


def _build_half_rim_glasses(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    bm = bmesh.new()
    eye_sep = max(0.042, abs(lm.eye_left.x - lm.eye_right.x) * 0.5)
    eye_z = 0.5 * (lm.eye_left.z + lm.eye_right.z) - 0.002
    lens_y = min(lm.nose_bridge.y, lm.eye_front_y) - 0.018
    hw, hh = 0.023, 0.015

    # Nose bridge
    _add_tube_along_points(
        bm,
        [Vector((-eye_sep + hw * 0.85, lens_y, eye_z + hh * 0.55)), Vector((0.0, lens_y - 0.002, eye_z + hh * 0.65)), Vector((eye_sep - hw * 0.85, lens_y, eye_z + hh * 0.55))],
        [0.0018, 0.0018, 0.0018],
        n_seg=6,
        mat_idx=1,
    )
    for side in (-1.0, 1.0):
        cx = side * eye_sep * 1.02
        # Upper half-rim brow bar + thin lower rim wire
        top_pts = [
            Vector((cx - side * hw * 0.92, lens_y, eye_z + hh * 0.48)),
            Vector((cx, lens_y - 0.001, eye_z + hh * 0.96)),
            Vector((cx + side * hw * 1.02, lens_y + 0.003, eye_z + hh * 0.72)),
        ]
        _add_tube_along_points(bm, top_pts, [0.0022, 0.0026, 0.0024], n_seg=6, mat_idx=0)
        # Temple arm back to ear
        arm_pts = [
            top_pts[-1],
            Vector((side * (lm.ear_side_x - 0.008), lm.ear_y - 0.016, lm.ear_z + 0.016)),
            Vector((side * (lm.ear_side_x - 0.012), lm.ear_y + 0.022, lm.ear_z + 0.004)),
        ]
        _add_tube_along_points(bm, arm_pts, [0.0018, 0.0016, 0.0014], n_seg=6, mat_idx=1)

        # 12-face thin tinted lens
        pts_l = [
            Vector((cx + side * hw * math.cos(a), lens_y + 0.001, eye_z + hh * math.sin(a)))
            for a in [(k / 10.0) * math.tau for k in range(10)]
        ]
        vf = [bm.verts.new(p) for p in pts_l]
        bm.faces.new(vf if side > 0 else vf[::-1]).material_index = 2

    return _create_mesh_object("Accessory_Glasses", bm, [mats["indigo_cloth"], mats["gold_trim"], mats["glasses_lens"]], lm.armature, col, default_bone="Head")


def _build_open_band_headset(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    """Ergonomic open/rear-neck-band ✦ headset (NO crown pressure on cat ears!)."""
    bm = bmesh.new()
    ear_x = lm.ear_side_x + 0.014
    ear_y = lm.ear_y
    ear_z = lm.ear_z
    nape_y = lm.head.y + 0.095
    nape_z = lm.neck.z + 0.032

    # Rear-neck ergonomic open band (curves behind nape & temples, 100% clear of cat ears!)
    band_pts = []
    for i in range(19):
        t = i / 18.0
        ang = math.radians(-90.0 + t * 180.0)
        bx = math.sin(ang) * (ear_x + 0.008)
        by = nape_y + (ear_y - nape_y) * (abs(math.sin(ang)) ** 1.4)
        bz = nape_z + (ear_z - nape_z) * (abs(math.sin(ang)) ** 1.3)
        band_pts.append(Vector((bx, by, bz)))
    _add_tube_along_points(bm, band_pts, [0.0075] * len(band_pts), n_seg=10, mat_idx=0)

    uv_h = bm.loops.layers.uv.verify()
    for side in (-1.0, 1.0):
        cup_c = Vector((side * ear_x, ear_y, ear_z))
        # Earcup cushion + glowing ✦ outer cap
        cush_mat = Matrix.Translation(cup_c) @ Matrix.Rotation(math.radians(90.0), 4, "Y")
        res = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=0.034, radius2=0.028, depth=0.024, matrix=cush_mat)
        for v in res["verts"]:
            for f in v.link_faces:
                f.material_index = 0
        # Glowing circular ✦ LED disc on outer cup face
        disc_x = cup_c.x + side * 0.013
        disc_vs = [
            bm.verts.new((disc_x, ear_y + math.cos(a) * 0.024, ear_z + math.sin(a) * 0.024))
            for a in [(k / 12.0) * math.tau for k in range(12)]
        ]
        f_disc = bm.faces.new(disc_vs if side > 0 else disc_vs[::-1])
        f_disc.material_index = 1
        for k, lp in enumerate(f_disc.loops):
            ang = (k / 12.0) * math.tau
            lp[uv_h].uv = (0.86 + 0.11 * math.cos(ang), 0.14 + 0.11 * math.sin(ang))

    return _create_mesh_object("Accessory_Headphones", bm, [mats["indigo_cloth"], mats["star_emblem"]], lm.armature, col, default_bone="Head")


def _build_holo_ui(
    lm: BodyLandmarks,
    mats: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    """Toggleable Outfit B holo UI cards (NEEKO // WORK.TSX, pixel-cat card, forearm orbit ring)."""
    bm = bmesh.new()
    uv_h = bm.loops.layers.uv.verify()

    def _add_card(center: Vector, w: float, h: float, yaw_deg: float, rect: tuple[float, float, float, float]) -> list[bmesh.types.BMVert]:
        rot = Matrix.Rotation(math.radians(yaw_deg), 4, "Z")
        xf = Matrix.Translation(center) @ rot
        pts = [Vector((-w * 0.5, 0.0, -h * 0.5)), Vector((w * 0.5, 0.0, -h * 0.5)), Vector((w * 0.5, 0.0, h * 0.5)), Vector((-w * 0.5, 0.0, h * 0.5))]
        vs = [bm.verts.new(xf @ p) for p in pts]
        f = bm.faces.new(vs)
        f.material_index = 0
        u0, v0, u1, v1 = rect
        for lp, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
            lp[uv_h].uv = uv
        return vs

    # Pixel-cat holo window floating ~6cm clear outside right temple/hair locks (-X)
    cat_vs = _add_card(
        Vector((-0.265, lm.head.y - 0.06, lm.head.z + 0.045)),
        0.105,
        0.105,
        14.0,
        (0.54, 0.53, 0.95, 0.94),
    )
    # Code terminal window floating ~6cm clear outside left shoulder/hair locks (+X)
    code_vs = _add_card(
        Vector((0.275, lm.upper_chest.y - 0.10, lm.upper_chest.z + 0.11)),
        0.115,
        0.105,
        -18.0,
        (0.03, 0.53, 0.47, 0.94),
    )
    # Orbiting ✦ holo ring around right forearm
    orb_c = lm.lower_arm_r.lerp(lm.hand_r, 0.45)
    orb_vs = _add_card(
        orb_c + Vector((0.0, -0.055, 0.015)),
        0.115,
        0.090,
        8.0,
        (0.03, 0.03, 0.47, 0.46),
    )

    bm.verts.index_update()
    orb_set = {v.index for v in orb_vs}
    obj = _create_mesh_object("Accessory_HoloUI", bm, [mats["holo_ui"]], lm.armature, col)
    vg_uc = obj.vertex_groups.new(name="UpperChest")
    vg_fa = obj.vertex_groups.new(name="RightForearmTwist")
    for vi in range(len(obj.data.vertices)):
        (vg_fa if vi in orb_set else vg_uc).add([vi], 1.0, "REPLACE")
    return obj


# ---------------------------------------------------------------------------
# Entry Point
# ---------------------------------------------------------------------------

def build_all_gemini_garments(
    arm: bpy.types.Object,
    body: bpy.types.Object,
    face: bpy.types.Object,
    hair: bpy.types.Object,
) -> dict[str, object]:
    """Build complete Step 1 Gemini Catgirl geometry, outfits, and Skirt_WeightProxy."""
    lm = measure_body_landmarks(arm, body, face, hair)
    mats = ensure_gemini_materials()
    clean_body_for_custom_outfits(lm, mats)

    shared_col = _get_or_create_collection("Shared_Base")
    col_a = _get_or_create_collection("OutfitA_FullOrnate")
    col_b = _get_or_create_collection("OutfitB_WorkHoloTech")
    proxy_col = _get_or_create_collection("Step1_Proxies")

    cat_hair = build_cat_features_and_hair(lm, mats, shared_col)
    skirt_proxy = build_skirt_weight_proxy(lm, proxy_col)
    outfit_a = build_outfit_a(lm, mats, col_a)
    outfit_b = build_outfit_b(lm, mats, col_b)

    return {
        "landmarks": lm,
        "materials": mats,
        "shared": cat_hair,
        "skirt_proxy": skirt_proxy,
        "outfit_a": outfit_a,
        "outfit_b": outfit_b,
    }


if __name__ == "__main__":
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    face = next((o for o in bpy.data.objects if o.type == "MESH" and "face" in o.name.lower()), None)
    hair = next((o for o in bpy.data.objects if o.type == "MESH" and "hair" in o.name.lower()), None)
    body = next((o for o in bpy.data.objects if o.type == "MESH" and "body" in o.name.lower()), None)
    if not all((arm, body, face, hair)):
        raise RuntimeError("Expected Armature, Body, Face, and Hair objects in active scene.")
    res = build_all_gemini_garments(arm, body, face, hair)
    print(f"[build_gemini_catgirl_garments] Built shared={list(res['shared'].keys())}, "
          f"outfit_a={list(res['outfit_a'].keys())}, outfit_b={list(res['outfit_b'].keys())}")
