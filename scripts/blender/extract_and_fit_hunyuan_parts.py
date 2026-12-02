"""Extract, clean, decimate, shade (MToon 1.0 + 2K delighted PNGs), and fit
Hunyuan 3D figure-grade semantic parts from outfitA_preseg.glb & outfitB_preseg.glb
onto VRoid's clean quad Face & Body core in Blender 5.3.0+.

Stage 1 ONLY: NO Step 2 ARKit / Ear_Airplane / Face_Blush shape keys created here.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

REPO_ROOT = Path(__file__).resolve().parents[2]
HUNYUAN_DIR = REPO_ROOT / "assets" / "redesign" / "hunyuan_studio"
PREP_TEX_DIR = REPO_ROOT / "assets" / "redesign" / "accessories_prep" / "textures"
OUT_TEX_DIR = REPO_ROOT / "assets" / "redesign" / "textures"

OUTFIT_A_GLB = HUNYUAN_DIR / "outfitA_preseg.glb"
OUTFIT_B_GLB = HUNYUAN_DIR / "outfitB_preseg.glb"


@dataclass
class VRoidLandmarks:
    armature: bpy.types.Object
    body: bpy.types.Object
    face: bpy.types.Object
    hips: Vector
    spine: Vector
    chest: Vector
    upper_chest: Vector
    neck: Vector
    head: Vector
    eye_left: Vector
    eye_right: Vector
    eye_center: Vector
    face_min: Vector
    face_max: Vector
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
    waist_z: float
    skirt_waist_z: float
    skirt_hem_z: float


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _get_bone_head(arm: bpy.types.Object, names: Iterable[str], fallback: Vector) -> Vector:
    bones = arm.data.bones
    mw = arm.matrix_world
    for n in names:
        b = bones.get(n)
        if b is not None:
            return mw @ b.head_local
    return fallback.copy()


def measure_vroid_landmarks(
    arm: bpy.types.Object,
    body: bpy.types.Object,
    face: bpy.types.Object,
) -> VRoidLandmarks:
    hips = _get_bone_head(arm, ("Hips", "J_Bip_C_Hips"), Vector((0.0, -0.004, 0.792)))
    spine = _get_bone_head(arm, ("Spine", "J_Bip_C_Spine"), Vector((0.0, -0.015, 0.840)))
    chest = _get_bone_head(arm, ("Chest", "J_Bip_C_Chest"), Vector((0.0, -0.018, 0.941)))
    upper_chest = _get_bone_head(arm, ("UpperChest", "J_Bip_C_UpperChest"), Vector((0.0, -0.005, 1.037)))
    neck = _get_bone_head(arm, ("Neck", "J_Bip_C_Neck"), Vector((0.0, 0.029, 1.155)))
    head = _get_bone_head(arm, ("Head", "J_Bip_C_Head"), Vector((0.0, 0.021, 1.219)))
    eye_l = _get_bone_head(arm, ("LeftEye", "J_Adj_L_FaceEye"), Vector((0.032, -0.048, 1.270)))
    eye_r = _get_bone_head(arm, ("RightEye", "J_Adj_R_FaceEye"), Vector((-0.032, -0.048, 1.270)))

    # Refine eye_center directly from EyeIris polygons if present
    mw_f = face.matrix_world
    f_pts = [mw_f @ v.co for v in face.data.vertices]
    f_min = Vector((min(p.x for p in f_pts), min(p.y for p in f_pts), min(p.z for p in f_pts)))
    f_max = Vector((max(p.x for p in f_pts), max(p.y for p in f_pts), max(p.z for p in f_pts)))

    iris_pts: list[Vector] = []
    for mi, m in enumerate(face.data.materials):
        if m and "eyeiris" in m.name.lower():
            for p in face.data.polygons:
                if p.material_index == mi:
                    for vi in p.vertices:
                        iris_pts.append(mw_f @ face.data.vertices[vi].co)
    if iris_pts:
        eye_center = sum(iris_pts, Vector((0.0, 0.0, 0.0))) / len(iris_pts)
    else:
        eye_center = Vector((0.0, f_min.y + 0.026, 0.5 * (eye_l.z + eye_r.z)))

    sh_l = _get_bone_head(arm, ("LeftShoulder", "J_Bip_L_Shoulder"), Vector((0.020, 0.022, 1.132)))
    sh_r = _get_bone_head(arm, ("RightShoulder", "J_Bip_R_Shoulder"), Vector((-0.020, 0.022, 1.132)))
    ua_l = _get_bone_head(arm, ("LeftUpperArm", "J_Bip_L_UpperArm"), Vector((0.099, 0.022, 1.120)))
    ua_r = _get_bone_head(arm, ("RightUpperArm", "J_Bip_R_UpperArm"), Vector((-0.099, 0.022, 1.120)))
    la_l = _get_bone_head(arm, ("LeftLowerArm", "J_Bip_L_LowerArm"), Vector((0.295, 0.022, 1.120)))
    la_r = _get_bone_head(arm, ("RightLowerArm", "J_Bip_R_LowerArm"), Vector((-0.295, 0.022, 1.120)))
    hd_l = _get_bone_head(arm, ("LeftHand", "J_Bip_L_Hand"), Vector((0.481, 0.022, 1.120)))
    hd_r = _get_bone_head(arm, ("RightHand", "J_Bip_R_Hand"), Vector((-0.481, 0.022, 1.120)))
    ul_l = _get_bone_head(arm, ("LeftUpperLeg", "J_Bip_L_UpperLeg"), Vector((0.068, 0.0, 0.757)))
    ul_r = _get_bone_head(arm, ("RightUpperLeg", "J_Bip_R_UpperLeg"), Vector((-0.068, 0.0, 0.757)))
    ll_l = _get_bone_head(arm, ("LeftLowerLeg", "J_Bip_L_LowerLeg"), Vector((0.068, 0.006, 0.438)))
    ll_r = _get_bone_head(arm, ("RightLowerLeg", "J_Bip_R_LowerLeg"), Vector((-0.068, 0.006, 0.438)))
    ft_l = _get_bone_head(arm, ("LeftFoot", "J_Bip_L_Foot"), Vector((0.068, 0.028, 0.074)))
    ft_r = _get_bone_head(arm, ("RightFoot", "J_Bip_R_Foot"), Vector((-0.068, 0.028, 0.074)))
    to_l = _get_bone_head(arm, ("LeftToes", "J_Bip_L_ToeBase"), Vector((0.068, -0.067, 0.020)))
    to_r = _get_bone_head(arm, ("RightToes", "J_Bip_R_ToeBase"), Vector((-0.068, -0.067, 0.020)))

    waist_z = 0.5 * (spine.z + chest.z)
    skirt_waist_z = hips.z + 0.095
    skirt_hem_z = ul_l.z - 0.200
    return VRoidLandmarks(
        armature=arm,
        body=body,
        face=face,
        hips=hips,
        spine=spine,
        chest=chest,
        upper_chest=upper_chest,
        neck=neck,
        head=head,
        eye_left=eye_l,
        eye_right=eye_r,
        eye_center=eye_center,
        face_min=f_min,
        face_max=f_max,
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
        waist_z=waist_z,
        skirt_waist_z=skirt_waist_z,
        skirt_hem_z=skirt_hem_z,
    )


# ---------------------------------------------------------------------------
# Texture & MToon 1.0 Material Helpers
# ---------------------------------------------------------------------------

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


def _grade_hunyuan_srgb_pixels(arr: np.ndarray, is_outfit_b: bool = False) -> np.ndarray:
    """Restore rich anime saturation (+26%-36%) and deep royal midnight-indigo darks/midtones
    on Hunyuan delighted sRGB textures while preserving crisp white lace/frills and porcelain skin.
    """
    out = arr.copy()
    rgb = np.clip(out[:, :, :3], 0.0, 1.0)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin

    v = cmax
    s = np.where(cmax > 1e-6, delta / np.maximum(cmax, 1e-6), 0.0)

    # Compute hue in [0, 1)
    h = np.zeros_like(cmax)
    nz = delta > 1e-6
    rm = nz & (cmax == r)
    gm = nz & (cmax == g) & (~rm)
    bm = nz & (~rm) & (~gm)
    h[rm] = ((g[rm] - b[rm]) / delta[rm]) % 6.0
    h[gm] = ((b[gm] - r[gm]) / delta[gm]) + 2.0
    h[bm] = ((r[bm] - g[bm]) / delta[bm]) + 4.0
    h = (h / 6.0) % 1.0

    # Smooth masks so zero harsh banding occurs across texture seams
    def _np_smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
        t = np.clip((x - e0) / max(1e-6, e1 - e0), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    # Protect pure white lace / frills & porcelain skin
    w_white = (1.0 - _np_smoothstep(0.05, 0.14, s)) * _np_smoothstep(0.70, 0.84, v)
    is_warm_hue = np.where((h < 0.12) | (h > 0.95), 1.0, 0.0)
    w_skin = is_warm_hue * (1.0 - _np_smoothstep(0.26, 0.42, s)) * _np_smoothstep(0.60, 0.74, v)
    w_protect = np.clip(np.maximum(w_white, w_skin), 0.0, 1.0)
    w_grade = 1.0 - w_protect

    # Periwinkle / lavender / sakura-pink hair & tail range: h in [0.56, 0.95], mid-bright v > 0.36
    w_hair_hue = _np_smoothstep(0.54, 0.60, h) * (1.0 - _np_smoothstep(0.92, 0.98, h))
    w_hair = w_grade * w_hair_hue * _np_smoothstep(0.36, 0.50, v)

    # Deep royal midnight-indigo fabric range: darker v < 0.52
    w_dark_cloth = w_grade * (1.0 - _np_smoothstep(0.36, 0.56, v))

    # Antique gold trims: h in [0.06, 0.18], s > 0.12
    w_gold = w_grade * _np_smoothstep(0.05, 0.09, h) * (1.0 - _np_smoothstep(0.16, 0.22, h)) * _np_smoothstep(0.10, 0.22, s)

    # Neon cyan/aqua accents (Outfit B >_ badge & hem stripe): h in [0.46, 0.57]
    w_cyan = w_grade * _np_smoothstep(0.44, 0.48, h) * (1.0 - _np_smoothstep(0.55, 0.60, h)) * _np_smoothstep(0.18, 0.35, s)

    # Base saturation boost + targeted boosts
    s_mult = 1.0 + w_grade * 0.28 + w_hair * 0.14 + w_dark_cloth * 0.12 + w_gold * 0.10 + w_cyan * 0.25
    s_add = w_hair * 0.045 + w_dark_cloth * 0.030 + w_cyan * 0.060
    s_new = np.clip(s * s_mult + s_add, 0.0, 0.97)

    # Gentle richness gamma curve (deepen chalky darks & pale pastels while keeping lace & cyan bright)
    gamma = 1.0 + w_dark_cloth * (0.24 if not is_outfit_b else 0.20) + w_hair * 0.11 + w_gold * 0.04 - w_cyan * 0.08
    v_new = np.power(np.clip(v, 0.0, 1.0), gamma)
    # Keep pure white lace super crisp & clean
    v_new = np.where(w_white > 0.5, np.clip(v * 1.03, 0.0, 1.0), v_new)
    # Keep cyan accents super bright
    v_new = np.clip(v_new + w_cyan * 0.08, 0.0, 1.0)

    # Shift dull grey-blue hair subtly toward richer periwinkle/violet-pink
    # HSV -> RGB
    h6 = h * 6.0
    i = np.floor(h6).astype(np.int32) % 6
    f = h6 - np.floor(h6)
    p = v_new * (1.0 - s_new)
    q = v_new * (1.0 - f * s_new)
    t = v_new * (1.0 - (1.0 - f) * s_new)

    r_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [v_new, q, p, p, t, v_new])
    g_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [t, v_new, v_new, q, p, p])
    b_out = np.select([i == 0, i == 1, i == 2, i == 3, i == 4, i == 5], [p, p, t, v_new, v_new, q])

    out[:, :, 0] = np.clip(r_out, 0.0, 1.0)
    out[:, :, 1] = np.clip(g_out, 0.0, 1.0)
    out[:, :, 2] = np.clip(b_out, 0.0, 1.0)
    return out


def _downscale_and_save_2k(
    src_img: bpy.types.Image,
    out_name: str,
    is_outfit_b: bool = False,
) -> bpy.types.Image:
    """Downscale 4K Hunyuan delighted sRGB texture cleanly to sharp 2048x2048 sRGB PNG
    with vibrant anime LookDev color grading (rich saturation & royal midnight-indigo darks).
    """
    OUT_TEX_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_TEX_DIR / out_name

    # Duplicate image so we never mutate the source in-place before saving
    dup = src_img.copy()
    dup.name = out_name
    dup.colorspace_settings.name = "sRGB"
    if dup.size[0] != 2048 or dup.size[1] != 2048:
        dup.scale(2048, 2048)

    w, h = dup.size[0], dup.size[1]
    ch = dup.channels
    buf = np.empty(w * h * ch, dtype=np.float32)
    dup.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, ch))
    graded = _grade_hunyuan_srgb_pixels(arr, is_outfit_b=is_outfit_b)
    dup.pixels.foreach_set(graded.ravel())
    dup.update()

    dup.filepath_raw = str(out_path)
    dup.file_format = "PNG"
    dup.save()

    # Reload cleanly from saved PNG and pack
    existing = bpy.data.images.get(out_name)
    if existing and existing != dup:
        bpy.data.images.remove(existing)
    bpy.data.images.remove(dup)
    loaded = bpy.data.images.load(str(out_path), check_existing=False)
    loaded.name = out_name
    loaded.colorspace_settings.name = "sRGB"
    loaded.pack()
    return loaded


def _ensure_mtoon_material(
    name: str,
    base_color: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0),
    shade_color: tuple[float, float, float] = (0.64, 0.58, 0.78),
    base_tex: bpy.types.Image | None = None,
    matcap_tex: bpy.types.Image | None = None,
    matcap_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_factor: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emissive_tex: bpy.types.Image | None = None,
    emissive_strength: float = 1.0,
    alpha_mode: str = "OPAQUE",
    alpha_cutoff: float = 0.5,
    toony: float = 0.78,
    shift: float = -0.10,
    gi: float = 0.74,
    outline_width: float = 0.0,
    outline_color: tuple[float, float, float] = (0.11, 0.10, 0.24),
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


def _create_smooth_tail_gradient_image() -> bpy.types.Image:
    """Create a rich, saturated periwinkle-blue -> vivid violet-lavender -> sakura-rose pink
    gradient texture matching Neeko's canonical hair/tail palette with zero strand streaks.
    """
    name = "Neeko_CatTail_Gradient.png"
    existing = bpy.data.images.get(name)
    if existing is not None:
        bpy.data.images.remove(existing)
    w, h = 64, 256
    img = bpy.data.images.new(name, width=w, height=h, alpha=True)
    img.colorspace_settings.name = "sRGB"

    # V=1 (root) = rich periwinkle-blue (#6C78F4), V=0.46 = vivid violet-lavender (#9E74F2), V=0 (tip) = sakura-rose (#F074CA)
    c_root = np.array([0.424, 0.471, 0.957], dtype=np.float32)
    c_mid = np.array([0.620, 0.455, 0.949], dtype=np.float32)
    c_tip = np.array([0.941, 0.455, 0.792], dtype=np.float32)

    ys = np.linspace(0.0, 1.0, h, dtype=np.float32)  # 0=tip, 1=root
    arr = np.ones((h, w, 4), dtype=np.float32)
    for y_i, v in enumerate(ys):
        if v < 0.46:
            t = _smoothstep(0.0, 0.46, float(v))
            rgb = c_tip * (1.0 - t) + c_mid * t
        else:
            t = _smoothstep(0.46, 1.0, float(v))
            rgb = c_mid * (1.0 - t) + c_root * t
        arr[y_i, :, :3] = rgb

    img.pixels.foreach_set(arr.ravel())
    OUT_TEX_DIR.mkdir(parents=True, exist_ok=True)
    out_p = OUT_TEX_DIR / name
    img.filepath_raw = str(out_p)
    img.file_format = "PNG"
    img.save()
    img.pack()
    return img


def _create_gemini_star_crystal_image() -> bpy.types.Image:
    """Create a luminous 512x512 Gemini aurora neon crystal texture:
    neon cyan (#4EF0FF) -> electric periwinkle (#7B88FF) -> neon violet-magenta (#F25CEB)
    with crisp 4-quadrant faceted jewel planes and central specular sparkle.
    """
    name = "Neeko_GeminiStar_Crystal.png"
    existing = bpy.data.images.get(name)
    if existing is not None:
        bpy.data.images.remove(existing)
    w, h = 512, 512
    img = bpy.data.images.new(name, width=w, height=h, alpha=True)
    img.colorspace_settings.name = "sRGB"

    u = np.linspace(0.0, 1.0, w, dtype=np.float32)
    v = np.linspace(0.0, 1.0, h, dtype=np.float32)  # 0=bottom, 1=top
    uu, vv = np.meshgrid(u, v)

    # Diagonal aurora parameter: top-left (u=0,v=1) = 0 (neon cyan) -> center = 0.5 (periwinkle) -> bottom-right (u=1,v=0) = 1 (violet-magenta)
    t_diag = np.clip(0.55 * uu + 0.55 * (1.0 - vv) - 0.05, 0.0, 1.0)
    c_cyan = np.array([0.306, 0.941, 1.000], dtype=np.float32)     # #4EF0FF
    c_peri = np.array([0.482, 0.533, 1.000], dtype=np.float32)     # #7B88FF
    c_mage = np.array([0.949, 0.361, 0.922], dtype=np.float32)     # #F25CEB

    t1 = np.clip(t_diag * 2.0, 0.0, 1.0)[:, :, None]
    t2 = np.clip((t_diag - 0.5) * 2.0, 0.0, 1.0)[:, :, None]
    rgb = np.where(
        t_diag[:, :, None] < 0.5,
        c_cyan * (1.0 - t1) + c_peri * t1,
        c_peri * (1.0 - t2) + c_mage * t2,
    )

    # 4-quadrant diamond crystal facets meeting at (0.5, 0.5) matching gemini_star_emblem_atlas.png
    dx = uu - 0.5
    dy = vv - 0.5
    facet = np.where(
        (dx < 0.0) & (dy >= 0.0), 1.14,
        np.where((dx >= 0.0) & (dy >= 0.0), 0.96,
        np.where((dx < 0.0) & (dy < 0.0), 0.94, 0.84))
    )
    rgb = np.clip(rgb * facet[:, :, None], 0.0, 1.0)

    # Crisp 4-point star bevel glow along center axes + jewel catchlight orb upper-left
    r_center = np.sqrt(dx * dx + dy * dy)
    star_axis = np.exp(-np.abs(dx) * 22.0) * np.exp(-np.abs(dy) * 3.8) + np.exp(-np.abs(dy) * 22.0) * np.exp(-np.abs(dx) * 3.8)
    core_glow = np.exp(-(r_center ** 2) / 0.018) * 0.58 + np.clip(star_axis, 0.0, 1.0) * 0.32
    orb = np.exp(-(((uu - 0.39) ** 2 + (vv - 0.61) ** 2) / 0.0042)) * 0.72
    glow = np.clip(core_glow + orb, 0.0, 1.0)[:, :, None]
    rgb = np.clip(rgb * (1.0 - glow * 0.55) + np.array([0.92, 0.98, 1.0], dtype=np.float32) * glow, 0.0, 1.0)

    arr = np.ones((h, w, 4), dtype=np.float32)
    arr[:, :, :3] = rgb
    img.pixels.foreach_set(arr.ravel())

    OUT_TEX_DIR.mkdir(parents=True, exist_ok=True)
    out_p = OUT_TEX_DIR / name
    img.filepath_raw = str(out_p)
    img.file_format = "PNG"
    img.save()
    img.pack()
    return img


def _build_outfit_b_neon_emissive_mask(
    img_b_2k: bpy.types.Image,
    outfit_b_skirt: bpy.types.Object,
    outfit_b_jacket: bpy.types.Object,
) -> bpy.types.Image:
    """Generate a razor-clean 2048x2048 emissive mask PNG for Outfit B:
    1) Pleated skirt aurora neon hem stripe (cyan -> electric violet -> magenta)
    2) Left sleeve >_ terminal badge (vibrant neon cyan)
    Everything else is pure (0,0,0) black so zero fabric/lace glows unintentionally.
    """
    name = "OutfitB_NeonEmissive_2K.png"
    existing = bpy.data.images.get(name)
    if existing is not None:
        bpy.data.images.remove(existing)

    w, h = img_b_2k.size[0], img_b_2k.size[1]
    buf = np.empty(w * h * img_b_2k.channels, dtype=np.float32)
    img_b_2k.pixels.foreach_get(buf)
    src = buf.reshape((h, w, img_b_2k.channels))[:, :, :3]

    mask_skirt = np.zeros((h, w), dtype=bool)
    mask_badge = np.zeros((h, w), dtype=bool)

    def _mark_uv_bboxes(obj: bpy.types.Object, target_mask: np.ndarray, face_pred: Callable[[Vector], bool], pad_px: int = 2) -> None:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        uvl = bm.loops.layers.uv.active
        if uvl is None:
            bm.free()
            return
        for f in bm.faces:
            c = f.calc_center_median()
            if not face_pred(c):
                continue
            us = [l[uvl].uv.x for l in f.loops]
            vs = [l[uvl].uv.y for l in f.loops]
            x0 = max(0, int(min(us) * (w - 1)) - pad_px)
            x1 = min(w - 1, int(max(us) * (w - 1)) + pad_px)
            y0 = max(0, int(min(vs) * (h - 1)) - pad_px)
            y1 = min(h - 1, int(max(vs) * (h - 1)) + pad_px)
            if x1 >= x0 and y1 >= y0:
                target_mask[y0 : y1 + 1, x0 : x1 + 1] = True
        bm.free()

    # 1. Skirt pleated neon hem band (Z in [0.655, 0.735])
    _mark_uv_bboxes(outfit_b_skirt, mask_skirt, lambda c: 0.655 <= c.z <= 0.738, pad_px=2)
    # 2. Jacket left sleeve >_ terminal badge (X > 0.135, Z in [1.115, 1.190])
    _mark_uv_bboxes(outfit_b_jacket, mask_badge, lambda c: c.x > 0.135 and 1.115 <= c.z <= 1.190, pad_px=3)

    r, g, b = src[:, :, 0], src[:, :, 1], src[:, :, 2]
    is_cyan = (b > r + 0.10) & (g > r + 0.05) & (b > 0.36)
    is_magenta = (r > g + 0.11) & (b > g + 0.05) & (r > 0.42) & (b > 0.35)
    # Also catch bright aqua/white-cyan cores inside neon lines
    is_bright_aqua = (b > 0.62) & (g > 0.56) & ((b - r) > 0.05)

    em = np.zeros((h, w, 4), dtype=np.float32)
    em[:, :, 3] = 1.0

    # Paint glowing neon cyan on >_ terminal badge
    badge_hits = mask_badge & (is_cyan | is_bright_aqua)
    em[badge_hits, 0] = 0.25
    em[badge_hits, 1] = 0.94
    em[badge_hits, 2] = 1.00

    # Paint glowing aurora cyan / neon magenta on pleated skirt hem stripe
    hem_cyan = mask_skirt & (is_cyan | is_bright_aqua)
    hem_mage = mask_skirt & is_magenta & (~hem_cyan)
    em[hem_cyan, 0] = 0.30
    em[hem_cyan, 1] = 0.94
    em[hem_cyan, 2] = 1.00
    em[hem_mage, 0] = 0.95
    em[hem_mage, 1] = 0.36
    em[hem_mage, 2] = 0.92

    # Crisp 1-px max dilation so thin neon stripes & >_ strokes stay razor-readable at 2K
    rgb_em = em[:, :, :3].copy()
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        shifted = np.roll(np.roll(rgb_em, dy, axis=0), dx, axis=1)
        # Keep dilation strictly inside mask_skirt | mask_badge
        allowed = (mask_skirt | mask_badge)[:, :, None]
        em[:, :, :3] = np.where(allowed, np.maximum(em[:, :, :3], shifted * 0.82), em[:, :, :3])

    out_img = bpy.data.images.new(name, width=w, height=h, alpha=True)
    out_img.colorspace_settings.name = "sRGB"
    out_img.pixels.foreach_set(em.ravel())
    OUT_TEX_DIR.mkdir(parents=True, exist_ok=True)
    out_p = OUT_TEX_DIR / name
    out_img.filepath_raw = str(out_p)
    out_img.file_format = "PNG"
    out_img.save()
    out_img.pack()
    print(f"[HunyuanExtract] OutfitB neon emissive mask: badge_px={int(badge_hits.sum())}, hem_cyan_px={int(hem_cyan.sum())}, hem_magenta_px={int(hem_mage.sum())}")
    return out_img


def _build_hunyuan_mtoon_materials(
    img_a_2k: bpy.types.Image,
    img_b_2k: bpy.types.Image,
    img_b_emissive: bpy.types.Image | None = None,
) -> dict[str, bpy.types.Material]:
    img_crystal = _load_prep_image("Neeko_Crystal_MatCap.png")
    img_silk = _load_prep_image("Neeko_Silk_MatCap.png")
    img_holo = _load_prep_image("neeko_holo_ui_and_earclip_sprites.png")
    img_tail_grad = _create_smooth_tail_gradient_image()
    img_star_crystal = _create_gemini_star_crystal_image()

    mats: dict[str, bpy.types.Material] = {}
    mats["hair"] = _ensure_mtoon_material(
        "Hunyuan_Hair_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.55, 0.46, 0.78),
        base_tex=img_a_2k,
        matcap_tex=img_silk,
        matcap_factor=(0.06, 0.05, 0.09),
        toony=0.76,
        shift=-0.10,
        gi=0.66,
        outline_width=0.00050,
        outline_color=(0.14, 0.11, 0.28),
        double_sided=True,
    )
    mats["ears_tail"] = _ensure_mtoon_material(
        "Hunyuan_CatEars_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.55, 0.46, 0.78),
        base_tex=img_a_2k,
        matcap_tex=img_silk,
        matcap_factor=(0.05, 0.04, 0.08),
        toony=0.76,
        shift=-0.10,
        gi=0.68,
        outline_width=0.00048,
        outline_color=(0.14, 0.11, 0.28),
        double_sided=False,
    )
    mats["tail_aurora"] = _ensure_mtoon_material(
        "Gemini_CatTail_Aurora_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.54, 0.45, 0.78),
        base_tex=img_tail_grad,
        matcap_tex=img_silk,
        matcap_factor=(0.05, 0.04, 0.08),
        toony=0.74,
        shift=-0.10,
        gi=0.68,
        outline_width=0.00048,
        outline_color=(0.14, 0.11, 0.28),
        double_sided=False,
    )
    mats["hairpin_gold"] = _ensure_mtoon_material(
        "Hunyuan_HairpinGold_MToon",
        base_color=(1.0, 0.94, 0.78, 1.0),
        shade_color=(0.64, 0.48, 0.30),
        base_tex=img_a_2k,
        matcap_tex=img_crystal,
        matcap_factor=(0.24, 0.20, 0.12),
        toony=0.72,
        shift=-0.10,
        gi=0.76,
        outline_width=0.00038,
        outline_color=(0.20, 0.14, 0.10),
        double_sided=True,
    )
    mats["star_neon_crystal"] = _ensure_mtoon_material(
        "Gemini_StarNeonCrystal_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.48, 0.44, 0.92),
        base_tex=img_star_crystal,
        matcap_tex=img_crystal,
        matcap_factor=(0.34, 0.38, 0.48),
        emissive_factor=(0.88, 0.92, 1.0),
        emissive_tex=img_star_crystal,
        emissive_strength=1.65,
        toony=0.62,
        shift=-0.10,
        gi=0.86,
        outline_width=0.00038,
        outline_color=(0.22, 0.18, 0.52),
        double_sided=True,
    )
    mats["outfitA_cloth"] = _ensure_mtoon_material(
        "Hunyuan_OutfitA_Cloth_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.46, 0.42, 0.68),
        base_tex=img_a_2k,
        toony=0.82,
        shift=-0.08,
        gi=0.64,
        outline_width=0.00056,
        outline_color=(0.09, 0.08, 0.22),
        double_sided=True,
    )
    mats["outfitA_silk"] = _ensure_mtoon_material(
        "Hunyuan_OutfitA_Silk_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.46, 0.40, 0.70),
        base_tex=img_a_2k,
        matcap_tex=img_silk,
        matcap_factor=(0.06, 0.05, 0.10),
        toony=0.78,
        shift=-0.08,
        gi=0.66,
        outline_width=0.00050,
        outline_color=(0.10, 0.08, 0.24),
        double_sided=True,
    )
    mats["outfitB_cloth"] = _ensure_mtoon_material(
        "Hunyuan_OutfitB_Cloth_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.46, 0.42, 0.68),
        base_tex=img_b_2k,
        emissive_factor=(1.0, 1.0, 1.0) if img_b_emissive is not None else (0.0, 0.0, 0.0),
        emissive_tex=img_b_emissive,
        emissive_strength=1.80 if img_b_emissive is not None else 1.0,
        toony=0.82,
        shift=-0.08,
        gi=0.64,
        outline_width=0.00056,
        outline_color=(0.09, 0.08, 0.22),
        double_sided=True,
    )
    mats["outfitB_patch_indigo"] = _ensure_mtoon_material(
        "Hunyuan_OutfitB_SkirtBack_MToon",
        base_color=(0.020, 0.022, 0.072, 1.0),
        shade_color=(0.010, 0.011, 0.042),
        toony=0.82,
        shift=-0.08,
        gi=0.64,
        outline_width=0.0,
        double_sided=True,
    )
    mats["outfitB_silk"] = _ensure_mtoon_material(
        "Hunyuan_OutfitB_Silk_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.46, 0.42, 0.68),
        base_tex=img_b_2k,
        matcap_tex=img_silk,
        matcap_factor=(0.06, 0.05, 0.10),
        toony=0.78,
        shift=-0.08,
        gi=0.66,
        outline_width=0.00048,
        outline_color=(0.09, 0.08, 0.22),
        double_sided=True,
    )
    mats["glasses_frame"] = _ensure_mtoon_material(
        "Hunyuan_GlassesFrame_MToon",
        base_color=(1.0, 1.0, 1.0, 1.0),
        shade_color=(0.56, 0.56, 0.72),
        base_tex=img_b_2k,
        matcap_tex=img_crystal,
        matcap_factor=(0.24, 0.24, 0.30),
        toony=0.74,
        shift=-0.10,
        gi=0.76,
        double_sided=True,
    )
    mats["glasses_lens"] = _ensure_mtoon_material(
        "Gemini_GlassesLens_MToon",
        base_color=(0.86, 0.94, 1.0, 0.08),
        shade_color=(0.94, 0.98, 1.0),
        matcap_tex=img_crystal,
        matcap_factor=(0.22, 0.28, 0.38),
        alpha_mode="BLEND",
        toony=0.25,
        shift=0.25,
        gi=1.0,
        double_sided=True,
    )
    mats["stockings_silk"] = _ensure_mtoon_material(
        "Gemini_Stockings_Silk_MToon",
        base_color=(0.032, 0.028, 0.098, 1.0),
        shade_color=(0.014, 0.012, 0.052),
        matcap_tex=img_silk,
        matcap_factor=(0.07, 0.06, 0.11),
        toony=0.78,
        shift=-0.08,
        gi=0.66,
        outline_width=0.00048,
        outline_color=(0.07, 0.06, 0.16),
    )
    mats["safety_shorts"] = _ensure_mtoon_material(
        "Gemini_SafetyShorts_MToon",
        base_color=(0.048, 0.044, 0.125, 1.0),
        shade_color=(0.024, 0.022, 0.070),
        toony=0.84,
        shift=-0.08,
        gi=0.66,
    )
    mats["holo_ui"] = _ensure_mtoon_material(
        "Gemini_HoloUI_MToon",
        base_color=(1.0, 1.0, 1.0, 0.94),
        shade_color=(0.82, 0.88, 1.0),
        base_tex=img_holo,
        emissive_factor=(0.48, 0.86, 1.0),
        emissive_tex=img_holo,
        emissive_strength=1.65,
        alpha_mode="BLEND",
        toony=0.90,
        shift=0.50,
        gi=0.96,
        double_sided=True,
    )
    return mats


def _assign_neon_star_material(
    obj: bpy.types.Object,
    star_mat: bpy.types.Material,
    src_img: bpy.types.Image,
    face_pred: Callable[[bmesh.types.BMFace, Vector, tuple[float, float, float]], bool],
    side_axis: str = "front",
) -> int:
    """Assign Gemini_StarNeonCrystal_MToon to matching ✦ star faces on obj and project clean
    per-cluster planar UVs strictly onto those star faces (never affecting surrounding cloth/gold UVs!).
    """
    if obj is None or len(obj.data.polygons) == 0:
        return 0
    rgb_arr, w, h = _image_to_rgb_array(src_img)
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    uvl = bm.loops.layers.uv.active
    if uvl is None:
        uvl = bm.loops.layers.uv.new("UVMap")

    matched: set[int] = set()
    for f in bm.faces:
        c = f.calc_center_median()
        u = sum(l[uvl].uv.x for l in f.loops) / len(f.loops)
        v = sum(l[uvl].uv.y for l in f.loops) / len(f.loops)
        ix = max(0, min(w - 1, int(u * (w - 1))))
        iy = max(0, min(h - 1, int(v * (h - 1))))
        px = rgb_arr[iy, ix]
        if face_pred(f, c, (float(px[0]), float(px[1]), float(px[2]))):
            matched.add(f.index)

    if not matched:
        bm.free()
        return 0

    star_slot = next((i for i, m in enumerate(me.materials) if m == star_mat), None)
    if star_slot is None:
        star_slot = len(me.materials)
        me.materials.append(star_mat)

    # Group matched faces into connected clusters for independent clean planar UV projection
    visited: set[int] = set()
    for fi in matched:
        if fi in visited:
            continue
        stack = [bm.faces[fi]]
        visited.add(fi)
        comp: list[bmesh.types.BMFace] = []
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.edges:
                for lf in e.link_faces:
                    if lf.index in matched and lf.index not in visited:
                        visited.add(lf.index)
                        stack.append(lf)

        # Compute local cluster bounds for planar projection
        verts = {v for f in comp for v in f.verts}
        xs = [v.co.x for v in verts]
        ys = [v.co.y for v in verts]
        zs = [v.co.z for v in verts]
        use_yz = (side_axis == "side") or (
            side_axis == "auto" and (max(ys) - min(ys)) > (max(xs) - min(xs)) * 1.15
        )
        u_vals = ys if use_yz else xs
        u_min, u_max = min(u_vals), max(u_vals)
        z_min, z_max = min(zs), max(zs)
        u_span = max(1e-4, u_max - u_min)
        z_span = max(1e-4, z_max - z_min)

        for f in comp:
            f.material_index = star_slot
            for l in f.loops:
                coord_u = l.vert.co.y if use_yz else l.vert.co.x
                nu = 0.06 + 0.88 * ((coord_u - u_min) / u_span)
                nv = 0.06 + 0.88 * ((l.vert.co.z - z_min) / z_span)
                l[uvl].uv = (nu, nv)

    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.update()
    print(f"[HunyuanExtract] {obj.name:22s} assigned Gemini_StarNeonCrystal_MToon -> {len(matched):4d} faces")
    return len(matched)


def _upgrade_vroid_face_textures_and_shaders(face: bpy.types.Object) -> None:
    """Upgrade VRoid Face iris, catchlight, eyelash, brow, and skin textures in-place
    so Neeko has luminous anime heterochromia eyes (pink #F43F98->#FF8AD4 / amber #F5A623->#FFE27A),
    winged dark-plum-brown eyelashes, soft periwinkle brows, peach blush, and crisp :3 cat smile!
    """
    OUT_TEX_DIR.mkdir(parents=True, exist_ok=True)

    for mat in face.data.materials:
        if mat is None:
            continue
        mname = mat.name.lower()
        m1 = mat.vrm_addon_extension.mtoon1
        if not m1.enabled:
            continue
        mt = m1.extensions.vrmc_materials_mtoon
        img = m1.pbr_metallic_roughness.base_color_texture.index.source

        # 1. Vibrant Luminous Anime Heterochromia Irises (Left=Pink, Right=Golden-Amber)
        if "eyeiris" in mname and img is not None:
            w, h = img.size[0], img.size[1]
            ch = img.channels
            buf = np.empty(w * h * ch, dtype=np.float32)
            img.pixels.foreach_get(buf)
            arr = buf.reshape((h, w, ch)).copy()

            # Detect exact existing iris circles on left half (u<0.5) & right half (u>=0.5)
            alpha_orig = arr[:, :, 3] if ch == 4 else np.ones((h, w), dtype=np.float32)
            rgb_orig = arr[:, :, :3]
            non_bg = (alpha_orig > 0.15) & (
                (rgb_orig[:, :, 0] < 0.98) | (rgb_orig[:, :, 1] < 0.98) | (rgb_orig[:, :, 2] < 0.98)
            )
            yy_grid, xx_grid = np.mgrid[0:h, 0:w].astype(np.float32)

            new_arr = np.zeros((h, w, ch), dtype=np.float32)
            if ch == 4:
                new_arr[:, :, 3] = 0.0

            # Left half of texture (x < w//2) = vibrant pink (#F43F98 -> #FF8AD4)
            # Right half of texture (x >= w//2) = vibrant golden-amber (#F5A623 -> #FFE27A)
            palettes = [
                (
                    0, w // 2,
                    np.array([0.30, 0.08, 0.28], dtype=np.float32),   # soft plum outer limbal ring
                    np.array([0.52, 0.12, 0.42], dtype=np.float32),   # rich upper jewel shadow
                    np.array([0.957, 0.280, 0.620], dtype=np.float32), # vibrant #F43F98 mid
                    np.array([1.000, 0.680, 0.900], dtype=np.float32), # luminous #FF8AD4 lower crescent
                    np.array([0.26, 0.07, 0.25], dtype=np.float32),   # rich dark berry pupil (softer than stark black!)
                ),
                (
                    w // 2, w,
                    np.array([0.36, 0.16, 0.06], dtype=np.float32),   # soft warm-brown outer limbal ring
                    np.array([0.62, 0.29, 0.08], dtype=np.float32),   # rich upper amber shadow
                    np.array([0.965, 0.655, 0.160], dtype=np.float32), # vibrant #F5A623 mid
                    np.array([1.000, 0.915, 0.560], dtype=np.float32), # luminous #FFE27A lower crescent
                    np.array([0.32, 0.14, 0.07], dtype=np.float32),   # rich cocoa-amber pupil (softer than stark black!)
                ),
            ]

            for x_lo, x_hi, c_rim, c_top, c_mid, c_low, c_pupil in palettes:
                sub_mask = np.zeros((h, w), dtype=bool)
                sub_mask[:, x_lo:x_hi] = non_bg[:, x_lo:x_hi]
                ys_m, xs_m = np.where(sub_mask)
                if len(xs_m) < 20:
                    continue
                cx = 0.5 * (float(xs_m.min()) + float(xs_m.max()))
                cy = 0.5 * (float(ys_m.min()) + float(ys_m.max()))
                rx = max(8.0, 0.5 * (float(xs_m.max()) - float(xs_m.min())))
                ry = max(8.0, 0.5 * (float(ys_m.max()) - float(ys_m.min())))

                dx = (xx_grid - cx) / rx
                dy = (yy_grid - cy) / ry  # +1=top, -1=bottom
                r = np.sqrt(dx * dx + dy * dy)
                ang = np.arctan2(dy, dx)

                inside = r <= 1.02
                soft_edge = np.clip((1.02 - r) / 0.06, 0.0, 1.0)

                # Rich velvety anime vertical jewel gradient (deep shadow top -> saturated mid -> glowing lower crescent)
                t_vert = np.clip((dy + 1.0) * 0.5, 0.0, 1.0)  # 0=bottom, 1=top
                # Ultra-subtle velvety iris texture (<=0.020 — zero spiky starburst stripes!)
                fibers = 1.0 + 0.018 * np.sin(ang * 20.0) + 0.010 * np.cos(ang * 10.0)
                t_up = np.clip((t_vert - 0.34) / 0.66, 0.0, 1.0)[:, :, None]

                col = c_mid * (1.0 - t_up * 0.90) + c_top * (t_up * 0.90)
                # Luminous velvety lower crescent (dy in [-0.82, -0.02], r in [0.22, 0.88])
                crescent = np.exp(-(((dy + 0.42) / 0.34) ** 2)) * np.clip(1.0 - np.abs(dx) * 0.72, 0.0, 1.0) * np.clip((0.88 - r) / 0.16, 0.0, 1.0)
                col = col * (1.0 - crescent[:, :, None] * 0.84) + c_low * (crescent[:, :, None] * 0.84)
                col = np.clip(col * fibers[:, :, None], 0.0, 1.0)

                # Rich velvety upper-eyelid cast shadow across top 34% of iris (signature anime jewel depth!)
                top_sh = np.clip((dy - 0.24) / 0.62, 0.0, 1.0)[:, :, None]
                col = col * (1.0 - top_sh * 0.52)

                # Soft dark outer limbal ring
                rim_w = np.clip((r - 0.82) / 0.15, 0.0, 1.0)[:, :, None]
                col = col * (1.0 - rim_w * 0.80) + c_rim * (rim_w * 0.80)

                # Soft larger velvety anime pupil + luminous inner jewel ring
                r_pup = np.sqrt((dx / 0.31) ** 2 + ((dy - 0.02) / 0.35) ** 2)
                pup_w = np.clip((1.06 - r_pup) / 0.26, 0.0, 1.0)[:, :, None]
                halo_w = np.exp(-(((r_pup - 1.16) / 0.26) ** 2)) * np.clip((0.25 - dy), 0.0, 1.0)
                col = np.clip(col + c_low * halo_w[:, :, None] * 0.38, 0.0, 1.0)
                col = col * (1.0 - pup_w * 0.90) + c_pupil * (pup_w * 0.90)

                # Dreamy big upper-left anime catchlight + lower-right sparkle + micro twin sparkle
                hl1 = np.exp(-(((dx + 0.33) / 0.22) ** 2 + ((dy - 0.32) / 0.19) ** 2))
                hl2 = np.exp(-(((dx - 0.32) / 0.11) ** 2 + ((dy + 0.35) / 0.11) ** 2)) * 0.90
                hl3 = np.exp(-(((dx - 0.28) / 0.07) ** 2 + ((dy - 0.36) / 0.07) ** 2)) * 0.65
                hl = np.clip(hl1 + hl2 + hl3, 0.0, 1.0)[:, :, None]
                col = np.clip(col * (1.0 - hl * 0.92) + np.array([1.0, 0.99, 1.0], dtype=np.float32) * hl, 0.0, 1.0)

                for c_i in range(3):
                    new_arr[:, :, c_i] = np.where(inside, col[:, :, c_i], new_arr[:, :, c_i])
                if ch == 4:
                    new_arr[:, :, 3] = np.where(inside, soft_edge, new_arr[:, :, 3])

            img.pixels.foreach_set(new_arr.ravel())
            img.update()
            out_p = OUT_TEX_DIR / "Neeko_Face_EyeIris_Upgraded.png"
            img.filepath_raw = str(out_p)
            img.file_format = "PNG"
            img.save()
            img.pack()

            # Luminous MToon iris shader (subtle self-glow so eyes shine like anime jewels!)
            mt.shade_color_factor = (0.84, 0.80, 0.92)
            mt.gi_equalization_factor = 0.92
            mt.shading_toony_factor = 0.45
            m1.emissive_factor = (0.28, 0.28, 0.28)
            m1.emissive_texture.index.source = img
            m1.extensions.khr_materials_emissive_strength.emissive_strength = 0.38

        # 2. EyeWhite: paint soft cool-lavender upper-eyelid shadow across top 30% of sclera (anime depth!)
        elif "eyewhite" in mname and img is not None:
            w, h = img.size[0], img.size[1]
            ch = img.channels
            buf = np.empty(w * h * ch, dtype=np.float32)
            img.pixels.foreach_get(buf)
            arr = buf.reshape((h, w, ch)).copy()
            yy_grid = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None]  # 0=bottom, 1=top
            # Soft cool lavender-grey cast shadow from upper eyelid on upper 35% of sclera
            sh_w = np.clip((yy_grid - 0.52) / 0.34, 0.0, 1.0) ** 1.25
            sh_col = np.array([0.76, 0.74, 0.87], dtype=np.float32)
            for c_i in range(3):
                arr[:, :, c_i] = arr[:, :, c_i] * (1.0 - sh_w * 0.85) + sh_col[c_i] * (sh_w * 0.85)
            img.pixels.foreach_set(arr.ravel())
            img.update()
            out_p = OUT_TEX_DIR / "Neeko_Face_EyeWhite_Upgraded.png"
            img.filepath_raw = str(out_p)
            img.file_format = "PNG"
            img.save()
            img.pack()
            mt.shade_color_factor = (0.84, 0.82, 0.92)
            mt.gi_equalization_factor = 0.90

        # 2B. EyeHighlight: crisp luminous catchlight boost
        elif "eyehighlight" in mname and img is not None:
            m1.emissive_factor = (0.72, 0.72, 0.72)
            m1.emissive_texture.index.source = img
            m1.extensions.khr_materials_emissive_strength.emissive_strength = 1.15

        # 3. FaceEyeline: plush dark-plum-brown anime upper eyelashes + cute cat-eye outer wing + ultra-soft crease!
        elif "eyeline" in mname and img is not None:
            w, h = img.size[0], img.size[1]
            ch = img.channels
            buf = np.empty(w * h * ch, dtype=np.float32)
            img.pixels.foreach_get(buf)
            arr = buf.reshape((h, w, ch)).copy()
            alpha_orig = arr[:, :, 3] if ch == 4 else np.ones((h, w), dtype=np.float32)
            rgb_orig = arr[:, :, :3]
            lum_orig = 0.2126 * rgb_orig[:, :, 0] + 0.7152 * rgb_orig[:, :, 1] + 0.0722 * rgb_orig[:, :, 2]
            dark_lash = (alpha_orig > 0.2) & (lum_orig < 0.28)

            new_arr = np.zeros((h, w, ch), dtype=np.float32)
            yy_grid, xx_grid = np.mgrid[0:h, 0:w].astype(np.float32)
            lash_col = np.array([0.16, 0.06, 0.17], dtype=np.float32)   # rich dark-plum-brown
            crease_col = np.array([0.78, 0.56, 0.56], dtype=np.float32) # warm soft peach double-eyelid crease

            # Left half (x < w//2) outer corner is toward x_min; Right half (x >= w//2) outer corner is toward x_max
            for side_i, (x_lo, x_hi) in enumerate(((0, w // 2), (w // 2, w))):
                sub = np.zeros((h, w), dtype=bool)
                sub[:, x_lo:x_hi] = dark_lash[:, x_lo:x_hi]
                ys_m, xs_m = np.where(sub)
                if len(xs_m) < 10:
                    continue
                x0, x1 = float(xs_m.min()), float(xs_m.max())
                y0, y1 = float(ys_m.min()), float(ys_m.max())
                span_x = max(10.0, x1 - x0)
                span_y = max(6.0, y1 - y0)

                if side_i == 0:
                    t_out = (x1 - xx_grid) / span_x
                else:
                    t_out = (xx_grid - x0) / span_x

                # Soft relaxed anime almond upper lash draping cleanly over top of iris + upturned cat-eye outer wing!
                t_cl = np.clip(t_out, 0.0, 1.0)
                y_base = y0 + span_y * 0.18
                arch_y = y_base + span_y * (0.44 * np.sin(t_cl * math.pi * 0.90))
                wing_lift = span_y * 0.42 * (np.clip((t_out - 0.80) / 0.28, 0.0, 1.0) ** 1.30)
                center_y = arch_y + wing_lift

                # Visibly plush, expressive anime upper lash line (thickened smoothly over center-outer arch!)
                sin_pos = np.maximum(0.0, np.sin(t_cl * math.pi))
                half_thick = span_y * (
                    0.18
                    + 0.40 * (sin_pos ** 0.72)
                    + 0.18 * np.exp(-(((t_out - 0.86) / 0.12) ** 2))
                ) * np.clip((1.09 - t_out) / 0.14, 0.0, 1.0) * np.clip((t_out + 0.02) / 0.10, 0.0, 1.0)

                dist_lash = np.abs(yy_grid - center_y)
                lash_a = np.clip((half_thick - dist_lash) / 2.2, 0.0, 1.0) * ((t_out >= -0.02) & (t_out <= 1.10))

                # Cute upturned outer cat-eye wing & subtle upper lash flare!
                flick_y = center_y + span_y * 0.30 * np.clip((t_out - 0.78) / 0.24, 0.0, 1.0)
                flick_th = span_y * 0.14 * np.clip((t_out - 0.78) / 0.08, 0.0, 1.0) * np.clip((1.06 - t_out) / 0.10, 0.0, 1.0)
                flick_a = np.clip((flick_th - np.abs(yy_grid - flick_y)) / 1.8, 0.0, 1.0) * ((t_out >= 0.76) & (t_out <= 1.08))

                # Ultra-soft warm-peach double-eyelid crease (alpha <= 0.20, NEVER a harsh floating bar!)
                crease_y = center_y + span_y * 0.95
                crease_th = span_y * 0.06 * np.maximum(0.0, np.sin(np.clip((t_out - 0.18) / 0.64, 0.0, 1.0) * math.pi))
                crease_a = np.clip((crease_th - np.abs(yy_grid - crease_y)) / 2.6, 0.0, 1.0) * 0.18 * ((t_out >= 0.18) & (t_out <= 0.82))

                tot_lash = np.clip(np.maximum(lash_a, flick_a), 0.0, 1.0)
                for c_i in range(3):
                    col_mix = np.where(tot_lash > crease_a, lash_col[c_i], crease_col[c_i])
                    new_arr[:, :, c_i] = np.where((tot_lash > 0.01) | (crease_a > 0.01), col_mix, new_arr[:, :, c_i])
                if ch == 4:
                    new_arr[:, :, 3] = np.maximum(new_arr[:, :, 3], np.maximum(tot_lash, crease_a))

            img.pixels.foreach_set(new_arr.ravel())
            img.update()
            out_p = OUT_TEX_DIR / "Neeko_Face_Eyeline_Upgraded.png"
            img.filepath_raw = str(out_p)
            img.file_format = "PNG"
            img.save()
            img.pack()
            mt.shade_color_factor = (0.18, 0.07, 0.20)
            mt.gi_equalization_factor = 0.85

        # 4. FaceBrow: soft periwinkle-lavender arched brows matching Neeko's hair (gentle alpha, never stark dark lines!)
        elif "facebrow" in mname and img is not None:
            w, h = img.size[0], img.size[1]
            ch = img.channels
            buf = np.empty(w * h * ch, dtype=np.float32)
            img.pixels.foreach_get(buf)
            arr = buf.reshape((h, w, ch)).copy()
            if ch == 4:
                vis = arr[:, :, 3] > 0.05
                arr[vis, 0] = 0.42
                arr[vis, 1] = 0.36
                arr[vis, 2] = 0.72
                arr[vis, 3] = arr[vis, 3] * 0.82
                img.pixels.foreach_set(arr.ravel())
                img.update()
                out_p = OUT_TEX_DIR / "Neeko_Face_Brow_Upgraded.png"
                img.filepath_raw = str(out_p)
                img.file_format = "PNG"
                img.save()
                img.pack()
            mt.shade_color_factor = (0.40, 0.34, 0.70)

        # 5. Face_00_SKIN: enrich soft peach-pink cheek blush + wider crisp cute :3 cat smile!
        elif "face_00_skin" in mname and img is not None:
            w, h = img.size[0], img.size[1]
            ch = img.channels
            buf = np.empty(w * h * ch, dtype=np.float32)
            img.pixels.foreach_get(buf)
            arr = buf.reshape((h, w, ch)).copy()
            rgb = arr[:, :, :3]

            yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
            mouth_box = (yy > 0.18 * h) & (yy < 0.32 * h) & (xx > 0.38 * w) & (xx < 0.62 * w)
            mouth_stroke = mouth_box & ((rgb[:, :, 0] - rgb[:, :, 1]) > 0.12) & (rgb[:, :, 1] < 0.78)
            if np.any(mouth_stroke):
                ys_m, xs_m = np.where(mouth_stroke)
                mx_c = 0.5 * (float(xs_m.min()) + float(xs_m.max()))
                my_c = 0.5 * (float(ys_m.min()) + float(ys_m.max()))
                m_half_w = max(24.0, 0.5 * (float(xs_m.max()) - float(xs_m.min())) * 1.18)

                # Softly paint surrounding porcelain skin over original narrow stroke first so we draw ONE clean wider :3!
                skin_sample = arr[int(my_c + 18), int(mx_c), :3].copy()
                clear_box = (np.abs(xx - mx_c) < m_half_w * 1.15) & (np.abs(yy - my_c) < 16.0)
                fade = clear_box & ((rgb[:, :, 0] - rgb[:, :, 1]) > 0.08) & (rgb[:, :, 1] < 0.80)
                for c_i in range(3):
                    arr[fade, c_i] = skin_sample[c_i]

                # Crisp anti-aliased cute :3 cat-smile curve (~18% wider, warm rose-pink #CC5270, gently upturned tips!)
                u = (xx - mx_c) / m_half_w  # [-1, +1]
                # Double-wave cat smile: dips slightly at |u|=0.50, peaks gently at center u=0, turns sweetly up at |u|->1
                y_curve = my_c + 4.8 * (
                    -np.sin(np.clip(np.abs(u), 0.0, 1.0) * math.pi)
                    + 0.42 * np.exp(-((u / 0.24) ** 2))
                    + 0.65 * (np.clip(np.abs(u) - 0.68, 0.0, 0.36) / 0.36) ** 1.5
                )
                dist_m = np.abs(yy - y_curve)
                taper = np.clip((1.04 - np.abs(u)) / 0.12, 0.0, 1.0)
                stroke_w = 2.4 * (0.65 + 0.35 * taper)
                m_alpha = np.clip((stroke_w - dist_m) / 1.4, 0.0, 1.0) * (np.abs(u) <= 1.04) * taper
                smile_col = np.array([0.80, 0.31, 0.44], dtype=np.float32)
                for c_i in range(3):
                    arr[:, :, c_i] = arr[:, :, c_i] * (1.0 - m_alpha * 0.92) + smile_col[c_i] * (m_alpha * 0.92)

            # Enrich soft warm peach-pink anime cheek blush right below both eyes!
            blush_col = np.array([1.00, 0.66, 0.73], dtype=np.float32)
            for bx in (0.335 * w, 0.665 * w):
                by = 0.358 * h
                d2 = ((xx - bx) / (0.092 * w)) ** 2 + ((yy - by) / (0.068 * h)) ** 2
                bw = np.exp(-d2) * 0.24
                for c_i in range(3):
                    arr[:, :, c_i] = arr[:, :, c_i] * (1.0 - bw) + blush_col[c_i] * bw

            img.pixels.foreach_set(arr.ravel())
            img.update()
            out_p = OUT_TEX_DIR / "Neeko_Face_Skin_Upgraded.png"
            img.filepath_raw = str(out_p)
            img.file_format = "PNG"
            img.save()
            img.pack()

            # Soft anime face MToon shading (zero harsh triangular shadows!)
            mt.shade_color_factor = (0.92, 0.78, 0.78)
            mt.shading_toony_factor = 0.56
            mt.shading_shift_factor = -0.16
            mt.gi_equalization_factor = 0.86
            mt.outline_width_mode = "worldCoordinates"
            mt.outline_width_factor = 0.00038
            mt.outline_color_factor = (0.30, 0.17, 0.22)


def _sculpt_anime_vroid_face_mesh(face: bpy.types.Object) -> None:
    """Conform VRoid's round doll Face mesh (Basis + ALL existing Fcl_* shape keys,
    STRICTLY 0 Step 2 shape keys added!) into a sleek anime Gemini catgirl face:
    1) Heart/V-tapered delicate chin & slimmed lower cheeks/jaw (verified front & 3/4)
    2) ~1.35x-1.45x larger luminous anime eye assembly (Iris, White, Highlight, Eyeline, Eyelid sockets, Brows)
    3) Smooth spherical facial custom normals eliminating triangular cheek shadows!
    """
    me = face.data
    mat_vidxs: dict[str, set[int]] = {
        "skin": set(),
        "iris": set(),
        "white": set(),
        "highlight": set(),
        "eyeline": set(),
        "brow": set(),
        "mouth": set(),
    }
    for p in me.polygons:
        m = me.materials[p.material_index] if p.material_index < len(me.materials) else None
        if m is None:
            continue
        mn = m.name.lower()
        if "face_00_skin" in mn:
            key = "skin"
        elif "eyeiris" in mn:
            key = "iris"
        elif "eyewhite" in mn:
            key = "white"
        elif "eyehighlight" in mn:
            key = "highlight"
        elif "eyeline" in mn:
            key = "eyeline"
        elif "facebrow" in mn:
            key = "brow"
        elif "facemouth" in mn:
            key = "mouth"
        else:
            continue
        mat_vidxs[key].update(p.vertices)

    sk = me.shape_keys
    basis = sk.key_blocks[0] if (sk and len(sk.key_blocks) > 0) else None
    n_verts = len(me.vertices)
    old_coords = [
        (basis.data[i].co.copy() if basis is not None else me.vertices[i].co.copy())
        for i in range(n_verts)
    ]

    # Measure exact L/R iris centers
    iris_l = [old_coords[i] for i in mat_vidxs["iris"] if old_coords[i].x > 0.0]
    iris_r = [old_coords[i] for i in mat_vidxs["iris"] if old_coords[i].x < 0.0]
    if not iris_l or not iris_r:
        return
    eye_c_l = sum(iris_l, Vector((0.0, 0.0, 0.0))) / len(iris_l)
    eye_c_r = sum(iris_r, Vector((0.0, 0.0, 0.0))) / len(iris_r)
    eye_cx = 0.5 * (abs(eye_c_l.x) + abs(eye_c_r.x))  # ~0.0370
    eye_cy = 0.5 * (eye_c_l.y + eye_c_r.y)            # ~-0.0485
    eye_cz = 0.5 * (eye_c_l.z + eye_c_r.z)            # ~1.2685

    # Exact eyelid opening center measured on VRoid Face_00_SKIN: slightly outboard of iris center
    open_cx = eye_cx + 0.0025
    open_cz = eye_cz - 0.0002

    # Compute target anime coordinates + per-vertex eye morph scale weight for blink fidelity
    new_coords: list[Vector] = [c.copy() for c in old_coords]
    eye_morph_w: list[float] = [0.0] * n_verts

    for vi, co in enumerate(old_coords):
        p = co.copy()
        sgn = 1.0 if p.x >= 0.0 else -1.0

        # A. Eye sub-meshes (Iris, White, Highlight, Eyeline):
        #    Soft relaxed anime almond eyes: large vertically-oval iris filling ~75% width & ~100% height,
        #    top 22-25% tucked snugly beneath plush dark-plum winged upper eyelashes (ZERO staring sclera!)
        if vi in mat_vidxs["iris"]:
            ec = Vector((sgn * eye_cx, eye_cy, eye_cz))
            rel = p - ec
            # Slightly vertically-oval anime jewel iris (~34.7mm W x 39.9mm H), top tucked smoothly under upper lash!
            p = Vector((ec.x + rel.x * 1.44, ec.y + rel.y * 1.06 - 0.0014, ec.z + rel.z * 1.32 + 0.0012))
            eye_morph_w[vi] = 1.0

        elif vi in mat_vidxs["highlight"]:
            ec = Vector((sgn * eye_cx, eye_cy, eye_cz))
            rel = p - ec
            p = Vector((ec.x + rel.x * 1.42, ec.y + rel.y * 1.06 - 0.0020, ec.z + rel.z * 1.30 + 0.0010))
            eye_morph_w[vi] = 1.0

        elif vi in mat_vidxs["white"]:
            ec = Vector((sgn * open_cx, eye_cy, open_cz))
            rel = p - ec
            sz_w = 1.08 if rel.z >= 0.0 else 1.22
            p = Vector((ec.x + rel.x * 1.20, ec.y + rel.y * 1.05, ec.z + rel.z * sz_w))
            eye_morph_w[vi] = 1.0

        elif vi in mat_vidxs["eyeline"]:
            ec = Vector((sgn * open_cx, eye_cy, open_cz))
            rel = p - ec
            # Plush arched upper lash hugging the lowered almond eyelid rim & draping over top ~22% of iris!
            outer_lift = 0.0020 * _smoothstep(0.044, 0.068, abs(p.x))
            p = Vector((ec.x + rel.x * 1.22, ec.y + rel.y * 1.05 - 0.0014, ec.z + rel.z * 1.08 - 0.0018 + outer_lift))
            eye_morph_w[vi] = 1.0

        elif vi in mat_vidxs["brow"]:
            # Soft low relaxed anime brows resting comfortably beneath feathered bangs (never floating high!)
            p.x *= 1.02
            arch = 0.0012 * _smoothstep(0.022, 0.042, abs(p.x)) * (1.0 - _smoothstep(0.044, 0.064, abs(p.x)))
            p.z += 0.0008 + arch
            p.y -= 0.0010

        elif vi in mat_vidxs["mouth"]:
            # Keep mouth seated snugly inside compact cute heart-V chin
            p.x *= 1.00
            p.y += 0.0006

        elif vi in mat_vidxs["skin"]:
            # 1) Compact cute anime heart/V-chin & sleek slimmed lower cheeks (matching hunyuan_eval Panel 5!)
            t_front = 1.0 - _smoothstep(-0.012, 0.025, p.y)
            if p.z < 1.275 and t_front > 0.0:
                x_taper_chin = 0.12 * (1.0 - _smoothstep(1.190, 1.216, p.z))
                x_taper_jaw = 0.12 * _smoothstep(1.190, 1.214, p.z) * (1.0 - _smoothstep(1.226, 1.268, p.z))
                p.x *= 1.0 - (x_taper_chin + x_taper_jaw) * t_front

                # Subtle +1.2mm compact lift at chin tip (prevents any vertical face elongation!)
                w_chin_tip = (1.0 - _smoothstep(0.0, 0.032, abs(co.x))) * (1.0 - _smoothstep(1.190, 1.214, co.z)) * (
                    1.0 - _smoothstep(-0.035, -0.012, co.y)
                )
                p.z += 0.0012 * w_chin_tip
                p.y -= 0.0010 * w_chin_tip

                # Smooth sleek 3/4 cheek/jaw tuck on outer lower cheeks
                w_cheek_tuck = (
                    _smoothstep(0.028, 0.064, abs(co.x))
                    * (1.0 - _smoothstep(1.224, 1.262, co.z))
                    * _smoothstep(1.192, 1.206, co.z)
                    * t_front
                )
                p.y += 0.0038 * w_cheek_tuck

            # 2) Relaxed anime almond eyelid socket:
            #    Upper lid opens minimally (+6%) so plush lashes drape over top ~22% of iris; lower opens softly (+20%)!
            if co.y < -0.016 and 1.222 < co.z < 1.322 and abs(co.x) > 0.010:
                ec_x = sgn * open_cx
                nx = (co.x - ec_x) / 0.0175
                nz = (co.z - open_cz) / 0.0135
                r_ell = math.sqrt(nx * nx + nz * nz)
                w_eye = (1.0 - _smoothstep(1.05, 2.30, r_ell)) * _smoothstep(0.010, 0.019, abs(co.x))
                if w_eye > 1e-4:
                    p.x += (co.x - ec_x) * 0.18 * w_eye
                    z_expand = 0.06 if (co.z >= open_cz) else 0.20
                    p.z += (co.z - open_cz) * z_expand * w_eye
                    # Subtle outer cat-eye upsweep on outer eyelid rim
                    p.z += 0.0012 * _smoothstep(0.044, 0.064, abs(co.x)) * w_eye
                    eye_morph_w[vi] = w_eye

        new_coords[vi] = p

    # Apply to Basis & mesh vertices, AND propagate cleanly onto EVERY existing VRoid Fcl_* shape key!
    for vi in range(n_verts):
        me.vertices[vi].co = new_coords[vi]
        if basis is not None:
            basis.data[vi].co = new_coords[vi]

    if sk is not None and len(sk.key_blocks) > 1:
        for kb in sk.key_blocks[1:]:
            is_eye_key = kb.name.startswith(("Fcl_EYE_", "Fcl_ALL_"))
            for vi in range(n_verts):
                rel = kb.data[vi].co - old_coords[vi]
                if is_eye_key and eye_morph_w[vi] > 1e-4 and rel.length_squared > 1e-10:
                    w_e = eye_morph_w[vi]
                    rel.x *= 1.0 + 0.18 * w_e
                    rel.z *= 1.0 + 0.14 * w_e
                kb.data[vi].co = new_coords[vi] + rel

    me.update()

    # 3) Smooth spherical facial custom normals on front Face_00_SKIN (eliminates harsh triangular cheek shadows!)
    if hasattr(me, "normals_split_custom_set_from_vertices"):
        sphere_center = Vector((0.0, -0.004, eye_cz - 0.008))
        custom_v_normals: list[tuple[float, float, float]] = []
        for vi, v in enumerate(me.vertices):
            n_orig = v.normal.normalized() if v.normal.length > 1e-5 else Vector((0.0, -1.0, 0.0))
            if vi in mat_vidxs["skin"] and v.co.y < 0.015 and 1.182 < v.co.z < 1.365:
                n_sph = (v.co - sphere_center)
                if n_sph.length > 1e-5:
                    n_sph.normalize()
                    # Blend 72% smooth anime sphere normal + 28% surface normal for silky cheek shading
                    w_blend = 0.72 * (1.0 - _smoothstep(-0.010, 0.015, v.co.y))
                    n_mix = (n_orig * (1.0 - w_blend) + n_sph * w_blend).normalized()
                    custom_v_normals.append((n_mix.x, n_mix.y, n_mix.z))
                    continue
            custom_v_normals.append((n_orig.x, n_orig.y, n_orig.z))
        try:
            me.normals_split_custom_set_from_vertices(custom_v_normals)
        except Exception as exc:
            print(f"[HunyuanExtract] Warning setting spherical facial normals: {exc}")
    me.update()
    print(f"[HunyuanExtract] Sculpted anime V-chin & 1.4x luminous eyes on Face ({n_verts} verts, {len(sk.key_blocks) if sk else 0} existing shape keys preserved)")


def _refine_vroid_face_body_materials(face: bpy.types.Object, body: bpy.types.Object) -> None:
    """Ensure VRoid Face & Body MToon materials have zero pure-black outlines and zero unintended emissive=(1,1,1)."""
    for obj in (face, body):
        for mat in obj.data.materials:
            if mat is None:
                continue
            m1 = mat.vrm_addon_extension.mtoon1
            if not m1.enabled:
                continue
            ef = tuple(m1.emissive_factor)
            if ef[0] > 0.9 and ef[1] > 0.9 and ef[2] > 0.9:
                m1.emissive_factor = (0.0, 0.0, 0.0)
            mt = m1.extensions.vrmc_materials_mtoon
            if mt.outline_width_mode != "none":
                oc = tuple(mt.outline_color_factor)
                if oc[0] < 0.02 and oc[1] < 0.02 and oc[2] < 0.02:
                    mt.outline_color_factor = (0.24, 0.14, 0.20)
            if "face_00_skin" in mat.name.lower():
                mt.outline_width_mode = "worldCoordinates"
                mt.outline_width_factor = 0.00045
                mt.outline_color_factor = (0.24, 0.14, 0.20)
            elif "body_00_skin" in mat.name.lower():
                mt.outline_width_mode = "worldCoordinates"
                mt.outline_width_factor = 0.00048
                mt.outline_color_factor = (0.24, 0.14, 0.20)


# ---------------------------------------------------------------------------
# Fast UV Pixel Sampling + Mesh Cleanup + Decimation Helpers
# ---------------------------------------------------------------------------

def _image_to_rgb_array(img: bpy.types.Image) -> tuple[np.ndarray, int, int]:
    w, h = img.size[0], img.size[1]
    buf = np.empty(w * h * img.channels, dtype=np.float32)
    img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, img.channels))[:, :, :3].copy()
    return arr, w, h


def _sample_face_rgb(
    bm: bmesh.types.BMesh,
    uv_layer: bmesh.types.BMLayerItem,
    rgb_arr: np.ndarray,
    w: int,
    h: int,
) -> dict[int, tuple[float, float, float]]:
    out: dict[int, tuple[float, float, float]] = {}
    for f in bm.faces:
        u = sum(l[uv_layer].uv.x for l in f.loops) / len(f.loops)
        v = sum(l[uv_layer].uv.y for l in f.loops) / len(f.loops)
        ix = max(0, min(w - 1, int(u * (w - 1))))
        iy = max(0, min(h - 1, int(v * (h - 1))))
        px = rgb_arr[iy, ix]
        out[f.index] = (float(px[0]), float(px[1]), float(px[2]))
    return out


def _is_skin_rgb(r: float, g: float, b: float) -> bool:
    """Detect Hunyuan warm porcelain skin pixels (vs dark indigo cloth / purple / gold)."""
    # In sRGB [0,1] (Blender Image.pixels for PNG is linear or sRGB; handle both via luminance & warm tone)
    # Wait: Blender Image.pixels returns linear floats when colorspace is sRGB!
    # Check warm bright peach/cream: R >= 0.42, G >= 0.30, B >= 0.26, R >= G >= B*0.92, and not bright white lace
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return (lum > 0.36) and (r > 0.44) and (r > b + 0.035) and (r - b < 0.38) and (g > 0.28)


def _strip_vcols_and_apply_world(obj: bpy.types.Object) -> None:
    """Bake object matrix_world into mesh vertices and remove all segmentation color attributes."""
    me = obj.data
    mw = obj.matrix_world.copy()
    if mw != Matrix.Identity(4):
        me.transform(mw)
        obj.matrix_world = Matrix.Identity(4)
    for ca in list(me.color_attributes):
        me.color_attributes.remove(ca)
    me.update()


def _weld_and_clean_mesh(
    obj: bpy.types.Object,
    weld_dist: float = 1e-5,
    min_island_faces: int = 12,
) -> None:
    """Weld split GLB vertices (preserving loop UVs!) and drop tiny floating noise shards."""
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    if weld_dist > 0.0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld_dist)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)

    if min_island_faces > 0 and len(bm.faces) > min_island_faces * 2:
        bm.faces.ensure_lookup_table()
        visited = [False] * len(bm.faces)
        small_faces: list[bmesh.types.BMFace] = []
        for f in bm.faces:
            if visited[f.index]:
                continue
            stack = [f]
            comp: list[bmesh.types.BMFace] = []
            visited[f.index] = True
            while stack:
                cur = stack.pop()
                comp.append(cur)
                for e in cur.edges:
                    for lf in e.link_faces:
                        if not visited[lf.index]:
                            visited[lf.index] = True
                            stack.append(lf)
            if len(comp) < min_island_faces:
                small_faces.extend(comp)
        if small_faces and len(small_faces) < len(bm.faces) * 0.4:
            bmesh.ops.delete(bm, geom=small_faces, context="FACES")

    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.update()


def _decimate_to_target(obj: bpy.types.Object, target_tris: int, delimit_uv: bool = True) -> int:
    """Collapse-decimate mesh cleanly to target triangle budget while preserving UV borders."""
    me = obj.data
    cur_tris = sum(max(1, len(p.vertices) - 2) for p in me.polygons)
    if cur_tris <= target_tris or cur_tris == 0:
        return cur_tris

    ratio = max(0.015, min(0.98, target_tris / float(cur_tris)))
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new(name="HunyuanDecimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    if delimit_uv:
        mod.delimit = {"UV"}
    bpy.ops.object.modifier_apply(modifier=mod.name)

    # Second pass without UV delimit ONLY if UV seams blocked reaching within 1.25x target
    after_tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
    if after_tris > int(target_tris * 1.28):
        ratio2 = max(0.05, min(0.95, target_tris / float(after_tris)))
        mod2 = obj.modifiers.new(name="HunyuanDecimate2", type="DECIMATE")
        mod2.decimate_type = "COLLAPSE"
        mod2.ratio = ratio2
        mod2.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod2.name)
        after_tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)

    for p in obj.data.polygons:
        p.use_smooth = True
    obj.data.update()
    return after_tris


def _extract_submesh_by_predicate(
    src_obj: bpy.types.Object,
    name: str,
    face_keep_fn: Callable[[bmesh.types.BMFace, Vector], bool],
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    """Copy src_obj and keep only faces matching face_keep_fn(face, centroid)."""
    new_me = src_obj.data.copy()
    new_me.name = f"{name}_Mesh"
    bm = bmesh.new()
    bm.from_mesh(new_me)
    del_faces = [f for f in bm.faces if not face_keep_fn(f, f.calc_center_median())]
    if del_faces:
        bmesh.ops.delete(bm, geom=del_faces, context="FACES")
    bm.normal_update()
    bm.to_mesh(new_me)
    bm.free()
    obj = bpy.data.objects.new(name, new_me)
    collection.objects.link(obj)
    return obj


def _join_objects(objs: list[bpy.types.Object], name: str, collection: bpy.types.Collection) -> bpy.types.Object:
    valid = [o for o in objs if o is not None and len(o.data.polygons) > 0]
    if not valid:
        raise RuntimeError(f"Cannot join empty object list for {name}")
    if len(valid) == 1:
        res = valid[0]
        res.name = name
        if res.name not in collection.objects:
            collection.objects.link(res)
        return res
    bpy.ops.object.select_all(action="DESELECT")
    for o in valid:
        if o.name not in bpy.context.scene.collection.objects and o.name not in collection.objects:
            collection.objects.link(o)
        o.hide_viewport = False
        o.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    bpy.ops.object.join()
    res = bpy.context.active_object
    res.name = name
    for c in list(res.users_collection):
        c.objects.unlink(res)
    collection.objects.link(res)
    return res


def _ensure_collection(name: str) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def _assign_single_material(obj: bpy.types.Object, mat: bpy.types.Material) -> None:
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def _transform_mesh(obj: bpy.types.Object, mat: Matrix) -> None:
    obj.data.transform(mat)
    obj.data.update()


def _scale_about_pivot(pivot: Vector, scale: Vector) -> Matrix:
    return (
        Matrix.Translation(pivot)
        @ Matrix.Diagonal((scale.x, scale.y, scale.z, 1.0))
        @ Matrix.Translation(-pivot)
    )


# ---------------------------------------------------------------------------
# Specialized Geometric Fixes (Cat Tail, Hair->Face Fit, A->T Pose Arms, Body Masking)
# ---------------------------------------------------------------------------

def _build_clean_sculpted_cat_tail(
    lm: VRoidLandmarks,
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    """Sculpt ONE clean, seamless, fluffy gradient CatTail matching Hunyuan's graceful
    S-curve silhouette (zero forked stump, zero garbled UVs), with root tucked cleanly
    below Outfit A's rear bow & Outfit B's upper rear skirt so zero lavender pokes through.
    """
    me = bpy.data.meshes.new("CatTail_Mesh")
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # Root emerges neatly under rear skirt/bow (below Outfit A rear bow & Outfit B rear seam)
    root = Vector((0.0, lm.hips.y + 0.088, lm.hips.z - 0.072))
    # Smooth cubic Bezier / Catmull-like control curve matching Hunyuan's fluffy curl to +X
    ctrl = [
        root,
        root + Vector((0.015, 0.055, -0.105)),
        root + Vector((0.065, 0.135, -0.235)),
        root + Vector((0.185, 0.175, -0.320)),
        root + Vector((0.295, 0.145, -0.295)),
        root + Vector((0.335, 0.105, -0.225)),
    ]

    def _eval_curve(u: float) -> Vector:
        # Smooth Bernstein Bezier of degree 5
        n = len(ctrl) - 1
        p = Vector((0.0, 0.0, 0.0))
        for i, c in enumerate(ctrl):
            b = math.comb(n, i) * (u ** i) * ((1.0 - u) ** (n - i))
            p += c * b
        return p

    n_rings = 34
    n_segs = 20
    centers = [_eval_curve(i / float(n_rings - 1)) for i in range(n_rings)]
    rings: list[list[bmesh.types.BMVert]] = []

    prev_up = Vector((0.0, 0.0, 1.0))
    for ri in range(n_rings):
        t = ri / float(n_rings - 1)
        if ri == 0:
            tang = (centers[1] - centers[0]).normalized()
        elif ri == n_rings - 1:
            tang = (centers[-1] - centers[-2]).normalized()
        else:
            tang = (centers[ri + 1] - centers[ri - 1]).normalized()

        # Parallel-transport frame for twist-free smooth tube
        side = tang.cross(prev_up)
        if side.length < 1e-4:
            side = Vector((1.0, 0.0, 0.0))
        else:
            side.normalize()
        up = side.cross(tang).normalized()
        prev_up = up

        # Fluffy cat-tail radius profile: slender root -> plump mid-tip -> smooth rounded tip
        if t < 0.78:
            r_base = 0.020 + 0.028 * (t ** 1.15)
        else:
            u_tip = (t - 0.78) / 0.22
            r_base = 0.045 * math.cos(u_tip * math.pi * 0.46)
        r_base = max(0.005, r_base)

        ring: list[bmesh.types.BMVert] = []
        for si in range(n_segs):
            ang = 2.0 * math.pi * si / n_segs
            fluff = 1.0 + 0.045 * math.sin(ang * 3.0 + t * 4.0) * _smoothstep(0.35, 0.78, t) * (1.0 - _smoothstep(0.80, 1.0, t))
            rad = r_base * fluff
            pos = centers[ri] + (side * math.cos(ang) + up * math.sin(ang)) * rad
            ring.append(bm.verts.new(pos))
        rings.append(ring)

    # Create quad faces with clean periwinkle-root -> rose-pink-tip UV mapping
    for ri in range(n_rings - 1):
        t0 = ri / float(n_rings - 1)
        t1 = (ri + 1) / float(n_rings - 1)
        v0 = 0.96 - 0.92 * t0
        v1 = 0.96 - 0.92 * t1
        for si in range(n_segs):
            s2 = (si + 1) % n_segs
            u0 = 0.10 + 0.80 * (si / float(n_segs))
            u1 = 0.10 + 0.80 * ((si + 1) / float(n_segs))
            f = bm.faces.new((rings[ri][si], rings[ri][s2], rings[ri + 1][s2], rings[ri + 1][si]))
            f.smooth = True
            uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv

    # Clean rounded end caps (consistent outward winding verified by radial normal check)
    v_root_c = bm.verts.new(centers[0] - (centers[1] - centers[0]).normalized() * 0.008)
    v_tip_c = bm.verts.new(centers[-1] + (centers[-1] - centers[-2]).normalized() * 0.010)
    for si in range(n_segs):
        s2 = (si + 1) % n_segs
        f0 = bm.faces.new((rings[0][s2], rings[0][si], v_root_c))
        f0.smooth = True
        for loop in f0.loops:
            loop[uv_layer].uv = (0.5, 0.96)
        f1 = bm.faces.new((rings[-1][si], rings[-1][s2], v_tip_c))
        f1.smooth = True
        for loop in f1.loops:
            loop[uv_layer].uv = (0.5, 0.04)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    # Explicitly guarantee every face normal points outward (positive dot with radial vector from center!)
    mean_c = sum(centers, Vector((0.0, 0.0, 0.0))) / len(centers)
    for f in bm.faces:
        fc = f.calc_center_median()
        nearest_c = min(centers, key=lambda c: (fc - c).length_squared)
        if f.normal.dot(fc - nearest_c) < 0.0:
            f.normal_flip()
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.update()

    obj = bpy.data.objects.new("CatTail", me)
    collection.objects.link(obj)
    return obj


def _enforce_surface_clearance(
    garment_obj: bpy.types.Object,
    ref_obj: bpy.types.Object,
    min_clearance: float = 0.005,
    max_dist: float = 0.028,
    region_fn: Callable[[Vector], bool] | None = None,
    smooth_iters: int = 2,
) -> None:
    """Push any garment vertex penetrating or within min_clearance of ref_obj smoothly
    outward along ref_obj's surface normal, then gently relax the displaced neighborhood
    so zero bare skin or stocking seams poke through opaque garments.
    """
    if garment_obj is None or ref_obj is None:
        return
    bvh = BVHTree.FromObject(ref_obj, bpy.context.evaluated_depsgraph_get())
    moved_idxs: set[int] = set()
    for vi, v in enumerate(garment_obj.data.vertices):
        p = v.co
        if region_fn is not None and not region_fn(p):
            continue
        loc, norm, _idx, dist = bvh.find_nearest(p)
        if loc is None or dist > max_dist:
            continue
        signed = (p - loc).dot(norm)
        if signed < min_clearance:
            push_dir = norm.normalized() if norm.length > 1e-5 else Vector((0.0, -1.0, 0.0))
            v.co = loc + push_dir * min_clearance
            moved_idxs.add(vi)

    if moved_idxs and smooth_iters > 0:
        bm = bmesh.new()
        bm.from_mesh(garment_obj.data)
        bm.verts.ensure_lookup_table()
        verts_to_smooth = {bm.verts[i] for i in moved_idxs if i < len(bm.verts)}
        # Include 1-ring border so transitions stay silky smooth
        verts_to_smooth |= {e.other_vert(v) for v in list(verts_to_smooth) for e in v.link_edges}
        for _ in range(smooth_iters):
            bmesh.ops.smooth_vert(
                bm,
                verts=list(verts_to_smooth),
                factor=0.35,
                use_axis_x=True,
                use_axis_y=True,
                use_axis_z=True,
            )
        bm.normal_update()
        bm.to_mesh(garment_obj.data)
        bm.free()
    garment_obj.data.update()


def _patch_outfit_b_rear_skirt_hole(skirt_obj: bpy.types.Object, lm: VRoidLandmarks) -> None:
    """Close the rear center-back tail-exit hole in OutfitB_Skirt (already in VRoid world space!)
    by adding a curved dark-indigo rear skirt backing panel UV-mapped directly from an adjacent
    dark-indigo upper rear skirt loop so zero bare back/pelvis skin shows through!
    """
    bm = bmesh.new()
    bm.from_mesh(skirt_obj.data)
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.active

    # Sample a clean mid-indigo pleat UV from the adjacent upper-rear skirt pleats (avoid black shadow pixels!)
    sample_uvs = []
    cy = lm.hips.y - 0.006
    for f in bm.faces:
        c = f.calc_center_median()
        if 0.065 < abs(c.x) < 0.125 and c.y > 0.040 and 0.68 < c.z < 0.85:
            # Prefer outward-facing mid-pleat faces
            if f.normal.y > 0.35:
                for l in f.loops:
                    sample_uvs.append(l[uv_layer].uv.copy())
    dark_uv = sample_uvs[len(sample_uvs) // 2] if sample_uvs else Vector((0.5, 0.5))

    # Build a snug curved rear-center backing panel sitting cleanly outside Body & flush with rear skirt pleats!
    # Tag its faces with material_index = 1 so we assign an exact midnight-indigo MToon match (never black shadow UV!).
    n_z = 8
    n_a = 10
    z_top = 0.896
    z_bot = 0.692
    grid: list[list[bmesh.types.BMVert]] = []
    for zi in range(n_z):
        t = zi / float(n_z - 1)
        z = z_top + (z_bot - z_top) * t
        rx = 0.102 + 0.074 * t
        ry = 0.100 + 0.072 * t
        row = []
        for ai in range(n_a):
            ang = math.radians(66.0 + 48.0 * (ai / float(n_a - 1)))
            p = Vector((math.cos(ang) * rx, cy + math.sin(ang) * ry, z))
            row.append(bm.verts.new(p))
        grid.append(row)

    for zi in range(n_z - 1):
        for ai in range(n_a - 1):
            f = bm.faces.new((grid[zi][ai], grid[zi][ai + 1], grid[zi + 1][ai + 1], grid[zi + 1][ai]))
            f.smooth = True
            f.material_index = 1
            for l in f.loops:
                l[uv_layer].uv = dark_uv
            # Ensure outward (+Y rear) normal
            if f.normal.y < 0.0:
                f.normal_flip()

    while len(skirt_obj.data.materials) < 2:
        skirt_obj.data.materials.append(None)
    bm.normal_update()
    bm.to_mesh(skirt_obj.data)
    bm.free()
    skirt_obj.data.update()


def _patch_outfit_b_turtleneck_front(jacket_obj: bpy.types.Object, lm: VRoidLandmarks) -> None:
    """Add a clean snug dark-indigo backing collar strip behind the starry turtleneck front
    (Z in [1.08, 1.185], |x| < 0.062) so VRoid's upper-chest/clavicle skin NEVER pokes
    through any thin gap above the white chest ruffle!
    """
    bm = bmesh.new()
    bm.from_mesh(jacket_obj.data)
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.active

    # Sample clean dark-indigo turtleneck UV from front collar faces (z in [1.14, 1.19], |x| < 0.05)
    sample_uvs = []
    front_ys = []
    for f in bm.faces:
        c = f.calc_center_median()
        if abs(c.x) < 0.048 and 1.135 < c.z < 1.195 and c.y < 0.01:
            for l in f.loops:
                sample_uvs.append(l[uv_layer].uv.copy())
            front_ys.append(c.y)
    dark_uv = sample_uvs[len(sample_uvs) // 2] if sample_uvs else Vector((0.5, 0.5))

    # Curved front neck/clavicle backing patch sitting ~6mm outside VRoid neck/upper-chest
    n_z = 6
    n_a = 10
    z_top = lm.neck.z + 0.025
    z_bot = lm.upper_chest.z + 0.032
    cy = lm.neck.y - 0.008
    grid: list[list[bmesh.types.BMVert]] = []
    for zi in range(n_z):
        t = zi / float(n_z - 1)
        z = z_top + (z_bot - z_top) * t
        rx = 0.050 + 0.026 * t
        ry = 0.054 + 0.036 * t
        row = []
        for ai in range(n_a):
            ang = math.radians(-145.0 + 110.0 * (ai / float(n_a - 1)))
            p = Vector((math.cos(ang) * rx, cy + math.sin(ang) * ry, z))
            row.append(bm.verts.new(p))
        grid.append(row)

    for zi in range(n_z - 1):
        for ai in range(n_a - 1):
            f = bm.faces.new((grid[zi][ai], grid[zi][ai + 1], grid[zi + 1][ai + 1], grid[zi + 1][ai]))
            f.smooth = True
            for l in f.loops:
                l[uv_layer].uv = dark_uv
            if f.normal.y > 0.0:
                f.normal_flip()

    bm.normal_update()
    bm.to_mesh(jacket_obj.data)
    bm.free()
    jacket_obj.data.update()


def _push_hair_clear_of_face(hair_obj: bpy.types.Object, face_obj: bpy.types.Object, lm: VRoidLandmarks) -> None:
    """Push any Hunyuan hair vertices that penetrate inside VRoid's Face outward so VRoid's
    heterochromia eyes, brows, nose, and :3 mouth shine cleanly without clipping.
    """
    bvh = BVHTree.FromObject(face_obj, bpy.context.evaluated_depsgraph_get())
    face_center = Vector((0.0, lm.head.y - 0.015, lm.eye_center.z - 0.005))
    eye_z = lm.eye_center.z
    eye_y = lm.eye_center.y

    moved_idxs: set[int] = set()
    for vi, v in enumerate(hair_obj.data.vertices):
        p = v.co
        # Only inspect hair near the face volume
        if p.z < lm.face_min.z - 0.015 or p.z > lm.face_max.z + 0.025:
            continue
        if abs(p.x) > 0.125 or p.y > 0.055:
            continue

        loc, norm, _idx, dist = bvh.find_nearest(p)
        if loc is None:
            continue
        to_p = p - loc
        signed = to_p.dot(norm)
        # Keep >= 5.2mm clearance outside front face/cheeks, >= 8.5mm over enlarged anime eyes/brows so bangs float cleanly
        in_eye_band = (abs(p.x) < 0.076) and (eye_z - 0.036 < p.z < eye_z + 0.056) and (p.y < eye_y + 0.028)
        clearance = 0.0085 if in_eye_band else 0.0054
        if signed < clearance and dist < 0.035:
            push_dir = norm.normalized() if norm.length > 1e-5 else (p - face_center).normalized()
            v.co = loc + push_dir * clearance
            moved_idxs.add(vi)
        # Gentle cheek-frame widen if side locks crowd enlarged eye corners
        if (eye_z - 0.022 < p.z < eye_z + 0.024) and (0.042 < abs(p.x) < 0.080) and (p.y < eye_y + 0.012):
            sgn = 1.0 if p.x >= 0.0 else -1.0
            v.co.x += sgn * 0.0040
            v.co.y -= 0.0030
            moved_idxs.add(vi)
        # Very gentle side-lock frame beside sleeker lower cheeks (zero jaw poke-through!)
        if (lm.face_min.z - 0.010 < p.z < eye_z - 0.028) and (0.064 < abs(p.x) < 0.098) and (p.y < -0.008):
            t_ch = 1.0 - _smoothstep(lm.face_min.z, eye_z - 0.028, p.z)
            sgn = 1.0 if p.x >= 0.0 else -1.0
            v.co.x -= sgn * (0.0018 * t_ch)
            moved_idxs.add(vi)

    # Smooth the pushed front-hair neighborhood so zero dark jagged pinches form beside the eyes!
    if moved_idxs:
        bm = bmesh.new()
        bm.from_mesh(hair_obj.data)
        bm.verts.ensure_lookup_table()
        ring = {bm.verts[i] for i in moved_idxs if i < len(bm.verts)}
        ring |= {e.other_vert(v) for v in list(ring) for e in v.link_edges}
        for _ in range(3):
            bmesh.ops.smooth_vert(bm, verts=list(ring), factor=0.40, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        bm.normal_update()
        bm.to_mesh(hair_obj.data)
        bm.free()

    hair_obj.data.update()


def _align_rigid_arm_part_to_tpose(
    obj: bpy.types.Object,
    side: str,
    src_top: Vector,
    src_bot: Vector,
    dst_top: Vector,
    dst_bot: Vector,
    girth_scale: float = 1.0,
) -> None:
    """Rigidly orient & scale a detached Hunyuan A-Pose arm part (sleeve, cuff, glove)
    from its A-Pose axis (src_top -> src_bot) onto VRoid's T-Pose arm segment (dst_top -> dst_bot).
    """
    src_vec = src_bot - src_top
    dst_vec = dst_bot - dst_top
    src_len = max(1e-4, src_vec.length)
    dst_len = max(1e-4, dst_vec.length)
    src_dir = src_vec / src_len
    dst_dir = dst_vec / dst_len

    # Construct consistent orthonormal frames (preserving front -Y facing!)
    front_hint = Vector((0.0, -1.0, 0.0))
    src_up = src_dir.cross(front_hint)
    if side == "Left":
        src_up = -src_up
    if src_up.length < 1e-4:
        src_up = Vector((0.0, 0.0, 1.0))
    src_up.normalize()
    src_fwd = src_up.cross(src_dir).normalized() if side == "Left" else src_dir.cross(src_up).normalized()

    dst_up = Vector((0.0, 0.0, 1.0))
    dst_fwd = dst_up.cross(dst_dir).normalized() if side == "Left" else dst_dir.cross(dst_up).normalized()
    # Make sure src_fwd and dst_fwd both point toward -Y (front)
    if src_fwd.y > 0:
        src_fwd = -src_fwd
        src_up = -src_up
    if dst_fwd.y > 0:
        dst_fwd = -dst_fwd
        dst_up = -dst_up

    len_scale = dst_len / src_len

    for v in obj.data.vertices:
        rel = v.co - src_top
        c_along = rel.dot(src_dir) * len_scale
        c_fwd = rel.dot(src_fwd) * girth_scale
        c_up = rel.dot(src_up) * girth_scale
        v.co = dst_top + dst_dir * c_along + dst_fwd * c_fwd + dst_up * c_up
    obj.data.update()


def _raise_jacket_sleeves_apose_to_tpose(
    jacket_obj: bpy.types.Object,
    lm: VRoidLandmarks,
) -> None:
    """Use a clean temporary A-Pose Armature + Dual-Quaternion Armature Modifier
    to smoothly lift Outfit B's attached jacket sleeves from A-Pose (~52° droop) to VRoid's
    horizontal T-Pose with zero shoulder tearing or lapel distortion, then Apply & clean up.
    """
    me = jacket_obj.data
    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in me.vertices])

    # Measure actual A-Pose sleeve axis on left (+X) & right (-X) sides of the aligned jacket
    sh_z = lm.upper_arm_l.z
    sh_y = lm.upper_arm_l.y
    sh_x = abs(lm.upper_arm_l.x) + 0.008

    # Estimate cuff centroid on each side (outermost X points below shoulder)
    l_mask = (pts[:, 0] > sh_x + 0.045) & (pts[:, 2] < sh_z)
    r_mask = (pts[:, 0] < -(sh_x + 0.045)) & (pts[:, 2] < sh_z)
    if not np.any(l_mask) or not np.any(r_mask):
        return

    l_sub = pts[l_mask]
    r_sub = pts[r_mask]
    l_tip = Vector(l_sub[l_sub[:, 2] <= np.percentile(l_sub[:, 2], 18)].mean(axis=0))
    r_tip = Vector(r_sub[r_sub[:, 2] <= np.percentile(r_sub[:, 2], 18)].mean(axis=0))
    l_root = Vector((sh_x, sh_y, sh_z + 0.005))
    r_root = Vector((-sh_x, sh_y, sh_z + 0.005))

    l_vec = l_tip - l_root
    r_vec = r_tip - r_root
    l_dir = l_vec.normalized()
    r_dir = r_vec.normalized()

    # Build temporary armature
    arm_data = bpy.data.armatures.new("Temp_OutfitB_APose")
    temp_arm = bpy.data.objects.new("Temp_OutfitB_APose", arm_data)
    bpy.context.scene.collection.objects.link(temp_arm)
    bpy.context.view_layer.objects.active = temp_arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    b_torso = eb.new("Torso")
    b_torso.head = Vector((0.0, sh_y, lm.chest.z))
    b_torso.tail = Vector((0.0, sh_y, lm.neck.z))

    b_l = eb.new("Arm_L")
    b_l.head = l_root
    b_l.tail = l_root + l_dir * max(0.18, l_vec.length * 1.15)
    b_l.parent = b_torso

    b_r = eb.new("Arm_R")
    b_r.head = r_root
    b_r.tail = r_root + r_dir * max(0.18, r_vec.length * 1.15)
    b_r.parent = b_torso

    bpy.ops.object.mode_set(mode="OBJECT")

    # Assign clean arm-vs-torso weights for A-Pose -> T-Pose lift:
    # Include the ENTIRE hanging sleeve + wide rolled cuff (no d_perp drop!) while locking torso & lapels!
    for vg in list(jacket_obj.vertex_groups):
        jacket_obj.vertex_groups.remove(vg)
    vg_t = jacket_obj.vertex_groups.new(name="Torso")
    vg_l = jacket_obj.vertex_groups.new(name="Arm_L")
    vg_r = jacket_obj.vertex_groups.new(name="Arm_R")

    for vi, v in enumerate(me.vertices):
        p = v.co
        ax = abs(p.x)
        # Strict torso/lapel lock: center chest, front white lapels, and inner side torso
        # Note: in Hunyuan A-pose (already scaled), the cropped jacket body ends at |x| <= sh_x + 0.018
        # while the hanging sleeves + cuffs extend outward to |x| = sh_x + 0.025 .. 0.25!
        is_torso = (
            (ax <= sh_x - 0.008)
            or (p.y < sh_y - 0.068 and ax <= sh_x + 0.032)
            or (p.z < sh_z - 0.045 and ax <= sh_x + 0.022)
        )
        if is_torso:
            vg_t.add([vi], 1.0, "REPLACE")
            continue

        # Smooth transition strictly across the armhole band (sh_x - 0.008 -> sh_x + 0.038);
        # EVERYTHING outboard of sh_x + 0.038 (entire sleeve + wide rolled cuff!) is 100% Arm_L/R!
        w_arm = _smoothstep(sh_x - 0.008, sh_x + 0.038, ax)
        w_t = 1.0 - w_arm
        if w_t > 1e-4:
            vg_t.add([vi], w_t, "REPLACE")
        if w_arm > 1e-4:
            (vg_l if p.x >= 0.0 else vg_r).add([vi], w_arm, "ADD")

    # Bind with Dual-Quaternion preserve volume
    mod = jacket_obj.modifiers.new(name="TempAPoseToTPose", type="ARMATURE")
    mod.object = temp_arm
    mod.use_deform_preserve_volume = True

    # Rotate temp arms to match VRoid horizontal T-Pose + extend sleeve reach cleanly to mid-forearm
    bpy.context.view_layer.objects.active = temp_arm
    bpy.ops.object.mode_set(mode="POSE")
    for bname, src_d, target_d in (
        ("Arm_L", l_dir, (lm.hand_l - lm.upper_arm_l).normalized()),
        ("Arm_R", r_dir, (lm.hand_r - lm.upper_arm_r).normalized()),
    ):
        pb = temp_arm.pose.bones[bname]
        pb.rotation_mode = "QUATERNION"
        # Compute world-space rotation from src_d to target_d, convert to bone-local
        q_world = src_d.rotation_difference(target_d)
        bone_rest_m = temp_arm.data.bones[bname].matrix_local.to_3x3()
        q_local = (bone_rest_m.inverted() @ q_world.to_matrix() @ bone_rest_m).to_quaternion()
        pb.rotation_quaternion = q_local
        # Slight scale along sleeve axis so jacket cuffs reach cleanly ~70% along forearm (right above fingerless gloves)
        desired_sleeve_len = (lm.lower_arm_l - lm.upper_arm_l).length + 0.62 * (lm.hand_l - lm.lower_arm_l).length
        actual_len = max(0.14, (l_vec.length if bname == "Arm_L" else r_vec.length))
        s_along = max(1.0, min(1.42, desired_sleeve_len / actual_len))
        pb.scale = (1.12, s_along, 1.12)
    bpy.ops.object.mode_set(mode="OBJECT")

    # Apply modifier & delete temporary armature
    bpy.context.view_layer.objects.active = jacket_obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    for vg in list(jacket_obj.vertex_groups):
        jacket_obj.vertex_groups.remove(vg)

    # Gentle localized smooth ONLY on the armhole seam ring to erase any kink
    bm = bmesh.new()
    bm.from_mesh(me)
    seam_verts = [
        v for v in bm.verts
        if (sh_x - 0.015 <= abs(v.co.x) <= sh_x + 0.045) and (v.co.z >= sh_z - 0.075)
    ]
    if seam_verts:
        for _ in range(3):
            bmesh.ops.smooth_vert(bm, verts=seam_verts, factor=0.38, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.update()

    bpy.data.objects.remove(temp_arm, do_unlink=True)
    bpy.data.armatures.remove(arm_data)


def _keep_components_matching(
    obj: bpy.types.Object,
    pred: Callable[[list[bmesh.types.BMFace]], bool],
) -> None:
    """Filter connected face components of obj, keeping only components satisfying pred(comp)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    visited = [False] * len(bm.faces)
    drop: list[bmesh.types.BMFace] = []
    kept = 0
    for f in bm.faces:
        if visited[f.index]:
            continue
        stack = [f]
        comp: list[bmesh.types.BMFace] = []
        visited[f.index] = True
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.edges:
                for lf in e.link_faces:
                    if not visited[lf.index]:
                        visited[lf.index] = True
                        stack.append(lf)
        if pred(comp):
            kept += len(comp)
        else:
            drop.extend(comp)
    if drop and kept > 0:
        bmesh.ops.delete(bm, geom=drop, context="FACES")
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _repaint_vroid_body_black_bra_to_skin(body: bpy.types.Object) -> None:
    """Replace VRoid's built-in pure-black sports bra & briefs pixels on Body_00_SKIN
    with matching warm porcelain skin color so dark underwear bands NEVER peek through
    Outfit A's keyhole crop top or Outfit B's starry inner top!
    """
    skin_mat = next((m for m in body.data.materials if m and "body_00_skin" in m.name.lower()), None)
    if skin_mat is None:
        return
    m1 = skin_mat.vrm_addon_extension.mtoon1
    img = m1.pbr_metallic_roughness.base_color_texture.index.source
    if img is None:
        return
    w, h = img.size[0], img.size[1]
    if w == 0 or h == 0:
        return
    buf = np.empty(w * h * img.channels, dtype=np.float32)
    img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, img.channels)).copy()
    rgb = arr[:, :, :3]
    lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]

    # Sample median bright porcelain skin tone from Body texture
    skin_mask = (lum > 0.45) & (rgb[:, :, 0] > rgb[:, :, 2])
    if np.any(skin_mask):
        skin_rgb = np.median(rgb[skin_mask], axis=0)
    else:
        skin_rgb = np.array([0.96, 0.80, 0.75], dtype=np.float32)

    # Replace dark black underwear pixels (lum < 0.14) cleanly with warm porcelain skin
    dark_mask = lum < 0.14
    if np.any(dark_mask):
        arr[dark_mask, 0] = skin_rgb[0]
        arr[dark_mask, 1] = skin_rgb[1]
        arr[dark_mask, 2] = skin_rgb[2]
        img.pixels.foreach_set(arr.ravel())
        img.update()
        try:
            img.pack()
        except Exception:
            pass


def _strip_vroid_legacy_parts_and_mask_body(
    body: bpy.types.Object,
    lm: VRoidLandmarks,
) -> tuple[bpy.types.Object, bpy.types.Object]:
    """1. Strip legacy VRoid HairBack, CatEar, CatTail polygons from Body.
    2. Duplicate clean quad Stockings (ankle to thigh-high line) & opaque SafetyShorts from Body legs/pelvis.
    3. Shrink hidden Body vertices deep inside opaque Hunyuan boots (Z < 0.205) so zero toes/ankles poke through!
    """
    shared_col = _ensure_collection("Shared_Core")

    # Step A: Duplicate Body BEFORE shrinking feet so we can extract crisp quad Stockings & SafetyShorts
    stockings_me = body.data.copy()
    stockings_me.name = "Stockings_Mesh"
    shorts_me = body.data.copy()
    shorts_me.name = "SafetyShorts_Mesh"

    skin_mat_idxs = {
        mi for mi, m in enumerate(body.data.materials)
        if m is not None and "body_00_skin" in m.name.lower()
    }
    if not skin_mat_idxs:
        skin_mat_idxs = {0}

    # Build Stockings mesh (Z in [0.165, 0.568], strictly legs |x| < 0.22):
    # Weld split VRoid UV seam vertices, verify outward radial normals from each leg axis,
    # and offset +2.4mm strictly OUTWARD so ZERO vertical peach seam & ZERO flipped faces!
    bm_st = bmesh.new()
    bm_st.from_mesh(stockings_me)
    del_st = []
    for f in bm_st.faces:
        c = f.calc_center_median()
        if f.material_index not in skin_mat_idxs or c.z < 0.165 or c.z > 0.568 or abs(c.x) > 0.22:
            del_st.append(f)
    if del_st:
        bmesh.ops.delete(bm_st, geom=del_st, context="FACES")
    bmesh.ops.remove_doubles(bm_st, verts=bm_st.verts, dist=2e-4)
    # Flatten top boundary edge ring of Stockings to a crisp horizontal Z = 0.562 (zero zigzag cut edge!)
    for v in bm_st.verts:
        if v.is_boundary and v.co.z > 0.50:
            v.co.z = 0.562
    bm_st.normal_update()
    # Explicitly orient every face outward from its leg centerline (left +X / right -X)
    for f in bm_st.faces:
        c = f.calc_center_median()
        leg_cx = lm.lower_leg_l.x if c.x >= 0.0 else lm.lower_leg_r.x
        leg_cy = lm.lower_leg_l.y
        radial = Vector((c.x - leg_cx, c.y - leg_cy, 0.0))
        if radial.length > 1e-5 and f.normal.dot(radial) < 0.0:
            f.normal_flip()
    bm_st.normal_update()
    for v in bm_st.verts:
        leg_cx = lm.lower_leg_l.x if v.co.x >= 0.0 else lm.lower_leg_r.x
        leg_cy = lm.lower_leg_l.y
        rad = Vector((v.co.x - leg_cx, v.co.y - leg_cy, 0.0))
        if rad.length > 1e-5:
            v.co += rad.normalized() * 0.0024
    bm_st.to_mesh(stockings_me)
    bm_st.free()
    stockings = bpy.data.objects.new("Stockings", stockings_me)
    shared_col.objects.link(stockings)

    # Build SafetyShorts mesh (Z in [0.640, 0.805], |x| < 0.22, welded + outward radial offset +2.4mm)
    bm_sh = bmesh.new()
    bm_sh.from_mesh(shorts_me)
    del_sh = []
    for f in bm_sh.faces:
        c = f.calc_center_median()
        if f.material_index not in skin_mat_idxs or c.z < 0.640 or c.z > 0.805 or abs(c.x) > 0.22:
            del_sh.append(f)
    if del_sh:
        bmesh.ops.delete(bm_sh, geom=del_sh, context="FACES")
    bmesh.ops.remove_doubles(bm_sh, verts=bm_sh.verts, dist=2e-4)
    bm_sh.normal_update()
    for f in bm_sh.faces:
        c = f.calc_center_median()
        radial = Vector((c.x, c.y - lm.hips.y, 0.0))
        if radial.length > 1e-5 and f.normal.dot(radial) < 0.0:
            f.normal_flip()
    bm_sh.normal_update()
    for v in bm_sh.verts:
        rad = Vector((v.co.x, v.co.y - lm.hips.y, 0.0))
        if rad.length > 1e-5:
            v.co += rad.normalized() * 0.0024
    bm_sh.to_mesh(shorts_me)
    bm_sh.free()
    shorts = bpy.data.objects.new("SafetyShorts", shorts_me)
    shared_col.objects.link(shorts)

    # Step B: Strip legacy VRoid HairBack/CatEar/CatTail faces from Body & delete interior boot feet (Z < 0.175)
    bm = bmesh.new()
    bm.from_mesh(body.data)
    del_body = []
    for f in bm.faces:
        if f.material_index not in skin_mat_idxs:
            del_body.append(f)
            continue
        c = f.calc_center_median()
        # Completely remove feet & lower shin buried inside opaque boots (Z < 0.175)
        if c.z < 0.175 and abs(c.x) < 0.22:
            del_body.append(f)
    if del_body:
        bmesh.ops.delete(bm, geom=del_body, context="FACES")

    # Tuck Body calf under boot cuff, covered leg skin under Stockings (-1.8mm), and covered chest bust band (-8.5mm)
    bm.normal_update()
    for v in bm.verts:
        if 0.170 <= v.co.z <= 0.220 and abs(v.co.x) < 0.22:
            t = 1.0 - _smoothstep(0.175, 0.220, v.co.z)
            v.co -= v.normal * (0.004 * t)
        elif 0.220 < v.co.z <= 0.560 and abs(v.co.x) < 0.22:
            t_top = 1.0 - _smoothstep(0.545, 0.562, v.co.z)
            v.co -= v.normal * (0.0018 * t_top)
        elif 0.946 <= v.co.z <= 1.052 and abs(v.co.x) < 0.115:
            t_lo = _smoothstep(0.946, 0.962, v.co.z)
            t_hi = 1.0 - _smoothstep(1.036, 1.052, v.co.z)
            v.co -= v.normal * (0.0085 * t_lo * t_hi)

    bm.to_mesh(body.data)
    bm.free()

    # Prune unused material slots from Body (keep ONLY Body_00_SKIN)
    for mi in range(len(body.data.materials) - 1, -1, -1):
        if mi not in skin_mat_idxs:
            body.data.materials.pop(index=mi)
    body.data.update()
    _repaint_vroid_body_black_bra_to_skin(body)

    # Copy vertex group names intact on Stockings & SafetyShorts (they already inherited VRoid Body weights!)
    for extra in (stockings, shorts):
        for vg in body.vertex_groups:
            if extra.vertex_groups.get(vg.name) is None:
                extra.vertex_groups.new(name=vg.name)

    return stockings, shorts


def _create_glasses_lenses(glasses_obj: bpy.types.Object, lens_mat: bpy.types.Material) -> None:
    """Add two crisp low-poly thin glass lens planes inside Hunyuan's half-rim glasses frame."""
    me = glasses_obj.data
    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in me.vertices])
    if len(pts) == 0:
        return
    min_x, max_x = float(pts[:, 0].min()), float(pts[:, 0].max())
    min_y, max_y = float(pts[:, 1].min()), float(pts[:, 1].max())
    min_z, max_z = float(pts[:, 2].min()), float(pts[:, 2].max())
    cx = 0.5 * (min_x + max_x)
    cy = min_y + 0.008
    cz = 0.5 * (min_z + max_z)
    rx = 0.205 * (max_x - min_x)
    rz = 0.42 * (max_z - min_z)
    offset_x = 0.24 * (max_x - min_x)

    lens_slot = len(me.materials)
    me.materials.append(lens_mat)

    bm = bmesh.new()
    bm.from_mesh(me)
    for sx in (-1.0, 1.0):
        center = Vector((cx + sx * offset_x, cy, cz))
        ring_v = []
        n_seg = 12
        for i in range(n_seg):
            ang = 2.0 * math.pi * i / n_seg
            px = center.x + math.cos(ang) * rx
            pz = center.z + math.sin(ang) * rz
            # Slight curvature matching anime glasses lens
            py = center.y + 0.0025 * (math.cos(ang) ** 2)
            ring_v.append(bm.verts.new((px, py, pz)))
        f = bm.faces.new(ring_v)
        f.material_index = lens_slot
        f.smooth = True
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.update()


def _create_holo_ui(lm: VRoidLandmarks, mat_holo: bpy.types.Material, col_b: bpy.types.Collection) -> bpy.types.Object:
    """Create lightweight 4-tri toggleable Accessory_HoloUI (2 crisp HUD cards: pixel-cat & >_ terminal)
    positioned cleanly clear of hair, buns, and raised arms in Outfit B.
    """
    me = bpy.data.meshes.new("Accessory_HoloUI_Mesh")
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 2 crisp floating translucent quad cards (4 tris total), zero stray ring over hair/arms
    cards = [
        (Vector((0.255, lm.head.y - 0.055, lm.head.z + 0.055)), 0.095, 0.072, -18.0, (0.04, 0.52, 0.48, 0.96)),
        (Vector((-0.265, lm.head.y - 0.045, lm.head.z + 0.025)), 0.082, 0.064, 20.0, (0.52, 0.52, 0.96, 0.96)),
    ]
    for center, w, h, yaw_deg, (u0, v0, u1, v1) in cards:
        rot = Matrix.Rotation(math.radians(yaw_deg), 3, "Z")
        corners = [
            Vector((-0.5 * w, 0.0, -0.5 * h)),
            Vector((0.5 * w, 0.0, -0.5 * h)),
            Vector((0.5 * w, 0.0, 0.5 * h)),
            Vector((-0.5 * w, 0.0, 0.5 * h)),
        ]
        uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        vs = [bm.verts.new(center + rot @ c) for c in corners]
        f = bm.faces.new(vs)
        for loop, uv in zip(f.loops, uvs):
            loop[uv_layer].uv = uv
        f.smooth = True

    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()

    obj = bpy.data.objects.new("Accessory_HoloUI", me)
    col_b.objects.link(obj)
    obj.data.materials.append(mat_holo)
    return obj


def _create_skirt_weight_proxy(lm: VRoidLandmarks, skirt_objs: list[bpy.types.Object]) -> bpy.types.Object:
    """Create a single smooth frustum Skirt_WeightProxy enclosing ALL Outfit A & B skirt layers
    (hidden in viewport & render) for unified DATA_TRANSFER (POLYINTERP_NEAREST).
    """
    zs = []
    for o in skirt_objs:
        if o is not None:
            zs.extend(v.co.z for v in o.data.vertices)
    z_top = max(zs) + 0.015 if zs else lm.skirt_waist_z + 0.015
    z_bot = min(zs) - 0.015 if zs else lm.skirt_hem_z - 0.025

    me = bpy.data.meshes.new("Skirt_WeightProxy_Mesh")
    bm = bmesh.new()
    n_rings = 18
    n_segs = 36
    cy = lm.hips.y - 0.008

    rings: list[list[bmesh.types.BMVert]] = []
    for ri in range(n_rings):
        t = ri / float(n_rings - 1)
        z = z_top + (z_bot - z_top) * t
        rx = 0.118 + 0.165 * (t ** 0.85)
        ry = 0.098 + 0.145 * (t ** 0.85)
        ring = []
        for si in range(n_segs):
            ang = 2.0 * math.pi * si / n_segs
            ring.append(bm.verts.new((math.cos(ang) * rx, cy + math.sin(ang) * ry, z)))
        rings.append(ring)

    for ri in range(n_rings - 1):
        for si in range(n_segs):
            s2 = (si + 1) % n_segs
            bm.faces.new((rings[ri][si], rings[ri][s2], rings[ri + 1][s2], rings[ri + 1][si]))

    bm.normal_update()
    bm.to_mesh(me)
    bm.free()

    proxy = bpy.data.objects.new("Skirt_WeightProxy", me)
    bpy.context.scene.collection.objects.link(proxy)
    proxy.hide_viewport = True
    proxy.hide_render = True
    return proxy


# ---------------------------------------------------------------------------
# Main Extraction & Fitting Entrypoint
# ---------------------------------------------------------------------------

def extract_and_fit_hunyuan_parts(
    arm: bpy.types.Object,
    body: bpy.types.Object,
    face: bpy.types.Object,
    legacy_hair: bpy.types.Object | None = None,
) -> dict[str, object]:
    """Import outfitA_preseg.glb & outfitB_preseg.glb, strip segmentation vertex colors,
    save 2K delighted PNGs, build clean MToon 1.0 shaders, extract/clean/decimate every
    figure-grade part, align seamlessly onto VRoid's Face & Body in T-Pose, and return
    references for Step 1 rigging.
    """
    _refine_vroid_face_body_materials(face, body)
    # Sculpt sleek anime V-chin & 1.4x luminous eyes on VRoid Face (preserving ALL Fcl_* shape keys!)
    _sculpt_anime_vroid_face_mesh(face)
    _upgrade_vroid_face_textures_and_shaders(face)
    lm = measure_vroid_landmarks(arm, body, face)

    # Remove legacy VRoid Hair mesh completely (replaced 100% by Hunyuan wavy hair + buns + ahoge)
    if legacy_hair is not None and legacy_hair.name in bpy.data.objects:
        bpy.data.objects.remove(legacy_hair, do_unlink=True)

    shared_col = _ensure_collection("Shared_Core")
    col_a = _ensure_collection("OutfitA_FullOrnate")
    col_b = _ensure_collection("OutfitB_WorkHoloTech")

    # Strip VRoid legacy cat ears/tail/hairback & create quad Stockings + SafetyShorts
    stockings, shorts = _strip_vroid_legacy_parts_and_mask_body(body, lm)

    # -----------------------------------------------------------------------
    # 1. Import Outfit A preseg GLB (998k tris, 16 parts, 4K delighted PNGs)
    # -----------------------------------------------------------------------
    existing_objs = set(bpy.data.objects)
    existing_imgs = set(bpy.data.images)
    bpy.ops.import_scene.gltf(filepath=str(OUTFIT_A_GLB))
    a_objs = {o.name: o for o in bpy.data.objects if o not in existing_objs and o.type == "MESH"}
    a_new_imgs = [im for im in bpy.data.images if im not in existing_imgs]
    a_albedo_src = next((im for im in a_new_imgs if im.colorspace_settings.name == "sRGB"), a_new_imgs[0])
    a_rgb_arr, a_w, a_h = _image_to_rgb_array(a_albedo_src)
    img_a_2k = _downscale_and_save_2k(a_albedo_src, "OutfitA_Hunyuan_2K.png")

    for o in a_objs.values():
        _strip_vcols_and_apply_world(o)

    # Compute exact Outfit A global base transform (Hunyuan space -> VRoid world space)
    # Outfit A center X = -0.0036, Y = -0.034, height = 1.1358 -> scale 1.355 maps Z=0..1.136 -> 0..1.539m!
    S_A = 1.355
    a_center_x = -0.0036
    a_center_y = -0.0340
    # VRoid torso Y center is ~0.000
    base_mat_a = (
        Matrix.Translation((0.0, 0.004, 0.0))
        @ Matrix.Diagonal((S_A, S_A, S_A, 1.0))
        @ Matrix.Translation((-a_center_x, -a_center_y, 0.0))
    )

    # Measure Hunyuan Outfit A face anchor from part_13 (z > 0.87) for exact head/hair alignment
    p13_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in a_objs["part_13"].data.vertices])
    hy_face = p13_pts[p13_pts[:, 2] > 0.875]
    hy_face_cx = 0.5 * (float(hy_face[:, 0].min()) + float(hy_face[:, 0].max()))
    hy_face_front_y = float(hy_face[:, 1].min())
    hy_face_z_min = float(hy_face[:, 2].min())
    hy_face_z_max = float(hy_face[:, 2].max())
    hy_eye_z = hy_face_z_min + 0.52 * (hy_face_z_max - hy_face_z_min)

    # Head alignment matrix: aligns Hunyuan hair/ears/hairpin cleanly around VRoid Face
    # +5mm Z aligns feathery bangs naturally to brow/upper-lash level (zero bare forehead triangles!)
    S_HEAD = 1.345
    head_mat_a = (
        Matrix.Translation((0.0, lm.face_min.y - 0.007, lm.eye_center.z + 0.005))
        @ Matrix.Diagonal((S_HEAD, S_HEAD, S_HEAD, 1.0))
        @ Matrix.Translation((-hy_face_cx, -hy_face_front_y, -hy_eye_z))
    )

    # --- Extract Shared Hair, Ahoge, Hairpin_Chain, CatEars, CatTail from Outfit A ---
    p15 = a_objs["part_15"]
    _weld_and_clean_mesh(p15, weld_dist=1e-5, min_island_faces=18)

    # Split Ahoge (top curl z > 1.066 & |x| < 0.055) vs main wavy Hair + Twin Buns + front Hairpin Star
    # Keep the hair bun & ear base intact on Hair (zero hair-bun bleed into Hairpin_Chain!)
    ahoge_obj = _extract_submesh_by_predicate(
        p15, "Ahoge",
        lambda _f, c: c.z > 1.066 and abs(c.x - hy_face_cx) < 0.055,
        shared_col,
    )
    hair_obj = _extract_submesh_by_predicate(
        p15, "Hair",
        lambda _f, c: not (c.z > 1.066 and abs(c.x - hy_face_cx) < 0.055),
        shared_col,
    )

    p9_chain = a_objs["part_9"]
    _weld_and_clean_mesh(p9_chain, weld_dist=1e-5, min_island_faces=8)
    hairpin_obj = _join_objects([p9_chain], "Hairpin_Chain", shared_col)

    ear_r = a_objs["part_0"]
    ear_l = a_objs["part_5"]
    _weld_and_clean_mesh(ear_r, weld_dist=1e-5, min_island_faces=12)
    _weld_and_clean_mesh(ear_l, weld_dist=1e-5, min_island_faces=12)
    cat_ears_obj = _join_objects([ear_l, ear_r], "CatEars", shared_col)

    # Clean single sculpted fluffy CatTail (zero forked stump, zero UV distortion, tucked below rear bow/skirt!)
    tail_obj = _build_clean_sculpted_cat_tail(lm, shared_col)

    # Apply head alignment to Hair, Ahoge, CatEars, Hairpin_Chain
    for obj in (hair_obj, ahoge_obj, cat_ears_obj, hairpin_obj):
        _transform_mesh(obj, head_mat_a)

    # Slight 2% temple-wrap width on Hair so side locks hug cheeks cleanly with zero scalp edge peek
    _transform_mesh(hair_obj, _scale_about_pivot(Vector((0.0, lm.head.y, lm.eye_center.z)), Vector((1.022, 1.015, 1.0))))
    # Push any stray front hair vertices clear of VRoid Face eyes/brows/cheeks
    _push_hair_clear_of_face(hair_obj, face, lm)

    # --- Extract Outfit A Garments: Top_Collar, Skirt (+WaistChains+RearBow), Sleeves (+Cuffs), Garter, Boots ---
    p6 = a_objs["part_6"]
    _weld_and_clean_mesh(p6, weld_dist=1e-5, min_island_faces=16)

    # Split part_6 cleanly into OutfitA_Top_Collar vs OutfitA_Skirt (plus catch any sleeve ribbon overflow |x|>0.105, z>0.68)
    outfit_a_top = _extract_submesh_by_predicate(
        p6, "OutfitA_Top_Collar",
        lambda _f, c: (c.z >= 0.692 and abs(c.x - a_center_x) <= 0.108 and not (c.y > 0.032 and c.z < 0.720)),
        col_a,
    )
    outfit_a_skirt = _extract_submesh_by_predicate(
        p6, "OutfitA_Skirt",
        lambda _f, c: (c.z < 0.692) or (c.y > 0.032 and c.z < 0.720),
        col_a,
    )
    _transform_mesh(outfit_a_top, base_mat_a)
    _transform_mesh(outfit_a_skirt, base_mat_a)

    # Align OutfitA_Top_Collar snugly onto VRoid Chest/UpperChest/Neck (+6mm front bust breathing room)
    top_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in outfit_a_top.data.vertices])
    top_z_max = float(top_pts[:, 2].max())
    top_y_mean = float(top_pts[:, 1].mean())
    top_pivot = Vector((0.0, top_y_mean, 0.5 * (float(top_pts[:, 2].min()) + top_z_max)))
    top_fit = (
        Matrix.Translation((0.0, (lm.upper_chest.y - 0.017) - top_y_mean, (lm.neck.z + 0.040) - top_z_max))
        @ _scale_about_pivot(top_pivot, Vector((1.06, 1.09, 1.02)))
    )
    _transform_mesh(outfit_a_top, top_fit)

    # Align OutfitA_Skirt snugly onto VRoid Hips/Waist
    sk_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in outfit_a_skirt.data.vertices])
    sk_z_max = float(sk_pts[:, 2].max())
    sk_y_mid = 0.5 * (float(sk_pts[:, 1].min()) + float(sk_pts[:, 1].max()))
    sk_pivot = Vector((0.0, sk_y_mid, 0.5 * (float(sk_pts[:, 2].min()) + sk_z_max)))
    sk_fit = (
        Matrix.Translation((0.0, (lm.hips.y - 0.008) - sk_y_mid, (lm.skirt_waist_z + 0.025) - sk_z_max))
        @ _scale_about_pivot(sk_pivot, Vector((1.04, 1.04, 1.00)))
    )
    _transform_mesh(outfit_a_skirt, sk_fit)

    # Outfit A Flared Bow Sleeves (part_7=L, part_4=R) + Upper-Arm Ruffle Cuffs (part_8=L, part_11=R)
    # Rigidly align from Hunyuan A-Pose to VRoid T-Pose along UpperArm -> LowerArm -> Hand!
    a_sleeve_parts: list[bpy.types.Object] = []
    for nm, side, seg_start, seg_end, girth in (
        ("part_8", "Left", lm.upper_arm_l + Vector((0.042, 0.0, 0.0)), lm.upper_arm_l + Vector((0.138, 0.0, 0.0)), 1.34),
        ("part_11", "Right", lm.upper_arm_r + Vector((-0.042, 0.0, 0.0)), lm.upper_arm_r + Vector((-0.138, 0.0, 0.0)), 1.34),
        ("part_7", "Left", lm.upper_arm_l + Vector((0.095, 0.0, 0.0)), lm.hand_l + Vector((0.008, 0.0, 0.0)), 1.40),
        ("part_4", "Right", lm.upper_arm_r + Vector((-0.095, 0.0, 0.0)), lm.hand_r + Vector((-0.008, 0.0, 0.0)), 1.40),
    ):
        obj = a_objs[nm]
        _weld_and_clean_mesh(obj, weld_dist=1e-5, min_island_faces=12)
        pts = np.array([[v.co.x, v.co.y, v.co.z] for v in obj.data.vertices])
        c_hi = Vector(pts[pts[:, 2] >= np.percentile(pts[:, 2], 88)].mean(axis=0))
        c_lo = Vector(pts[pts[:, 2] <= np.percentile(pts[:, 2], 12)].mean(axis=0))
        _align_rigid_arm_part_to_tpose(obj, side, c_hi, c_lo, seg_start, seg_end, girth_scale=girth)
        a_sleeve_parts.append(obj)
    outfit_a_sleeves = _join_objects(a_sleeve_parts, "OutfitA_Sleeves", col_a)

    # Outfit A Garter + Stocking Top Band (part_10=L band, part_12=R garter) -> center individually on VRoid thighs!
    a_garter_parts = []
    for nm, leg_x in (("part_10", lm.upper_leg_l.x), ("part_12", lm.upper_leg_r.x)):
        obj = a_objs[nm]
        _weld_and_clean_mesh(obj, weld_dist=1e-5, min_island_faces=8)
        _transform_mesh(obj, base_mat_a)
        pts = np.array([[v.co.x, v.co.y, v.co.z] for v in obj.data.vertices])
        cx = 0.5 * (float(pts[:, 0].min()) + float(pts[:, 0].max()))
        cy = 0.5 * (float(pts[:, 1].min()) + float(pts[:, 1].max()))
        cz_min = float(pts[:, 2].min())
        piv = Vector((cx, cy, cz_min + 0.015))
        # Center on VRoid thigh at Stocking top (Z = 0.558) with +4% snug outer clearance
        mat_g = (
            Matrix.Translation((leg_x - cx, (lm.upper_leg_l.y + 0.004) - cy, 0.555 - cz_min))
            @ _scale_about_pivot(piv, Vector((1.06, 1.06, 1.00)))
        )
        _transform_mesh(obj, mat_g)
        a_garter_parts.append(obj)
    outfit_a_garter = _join_objects(a_garter_parts, "OutfitA_Garter", col_a)

    # Outfit A Ornate Block-Heel Boots (part_1 + part_2 = Left, part_14 = Right)
    for nm in ("part_1", "part_2", "part_14"):
        _weld_and_clean_mesh(a_objs[nm], weld_dist=1e-5, min_island_faces=10)
    boot_a_l = _join_objects([a_objs["part_1"], a_objs["part_2"]], "BootA_L_Tmp", col_a)
    boot_a_r = a_objs["part_14"]
    for b_obj, target_foot in ((boot_a_l, lm.foot_l), (boot_a_r, lm.foot_r)):
        _transform_mesh(b_obj, base_mat_a)
        pts = np.array([[v.co.x, v.co.y, v.co.z] for v in b_obj.data.vertices])
        # Align top cuff center (top 15% of boot) with VRoid ankle X/Y & snap sole to Z = 0.000
        z_hi = np.percentile(pts[:, 2], 85)
        cuff_pts = pts[pts[:, 2] >= z_hi]
        cx = float(cuff_pts[:, 0].mean())
        cy = float(cuff_pts[:, 1].mean())
        min_z = float(pts[:, 2].min())
        _transform_mesh(
            b_obj,
            Matrix.Translation((target_foot.x - cx, (target_foot.y - 0.005) - cy, -min_z)),
        )
    outfit_a_boots = _join_objects([boot_a_l, boot_a_r], "OutfitA_Boots", col_a)

    # Remove unused raw Outfit A objects (part_3 forked tail, part_13 body/face, original part_15, part_6)
    for nm in ("part_3", "part_13", "part_15", "part_6"):
        obj = a_objs.get(nm)
        if obj is not None and obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)

    # -----------------------------------------------------------------------
    # 2. Import Outfit B preseg GLB (991k tris, 17 parts, 4K delighted PNGs)
    # -----------------------------------------------------------------------
    existing_objs = set(bpy.data.objects)
    existing_imgs = set(bpy.data.images)
    bpy.ops.import_scene.gltf(filepath=str(OUTFIT_B_GLB))
    b_objs = {o.name: o for o in bpy.data.objects if o not in existing_objs and o.type == "MESH"}
    b_new_imgs = [im for im in bpy.data.images if im not in existing_imgs]
    b_albedo_src = next((im for im in b_new_imgs if im.colorspace_settings.name == "sRGB"), b_new_imgs[0])
    b_rgb_arr, b_w, b_h = _image_to_rgb_array(b_albedo_src)
    img_b_2k = _downscale_and_save_2k(b_albedo_src, "OutfitB_Hunyuan_2K.png", is_outfit_b=True)

    for o in b_objs.values():
        _strip_vcols_and_apply_world(o)

    S_B = 1.355
    b_center_x = -0.0094
    b_center_y = -0.0450
    base_mat_b = (
        Matrix.Translation((0.0, 0.004, 0.0))
        @ Matrix.Diagonal((S_B, S_B, S_B, 1.0))
        @ Matrix.Translation((-b_center_x, -b_center_y, 0.0))
    )

    # --- Outfit B Jacket + Inner Starry Top + Collar Ruffle (part_16 upper + part_5) & Pleated Skirt + Hip Pouch (part_16 lower + part_10) ---
    p16 = b_objs["part_16"]
    _weld_and_clean_mesh(p16, weld_dist=1e-5, min_island_faces=16)

    # Pre-sample UV RGB on p16 so we strip the bare porcelain midriff skin cleanly!
    bm16 = bmesh.new()
    bm16.from_mesh(p16.data)
    bm16.faces.ensure_lookup_table()
    uv16 = bm16.loops.layers.uv.active
    rgb16 = _sample_face_rgb(bm16, uv16, b_rgb_arr, b_w, b_h)
    skin_midriff_fids = set()
    for f in bm16.faces:
        c = f.calc_center_median()
        if 0.665 <= c.z <= 0.742 and abs(c.x - b_center_x) < 0.082:
            r, g, b = rgb16[f.index]
            if _is_skin_rgb(r, g, b):
                skin_midriff_fids.add(f.index)
    # Also delete skin faces directly from p16 before splitting
    if skin_midriff_fids:
        bmesh.ops.delete(bm16, geom=[bm16.faces[i] for i in skin_midriff_fids], context="FACES")
    bm16.normal_update()
    bm16.to_mesh(p16.data)
    bm16.free()
    p16.data.update()

    # Now split p16 cleanly using exact measured empty sky gap between jacket cuffs & flared skirt:
    # At z=0.69..0.71 gap is at |x-cx|~0.088; at z=0.67..0.69 -> 0.098; at z=0.65..0.67 -> 0.112; at z=0.63..0.65 -> 0.122
    def _is_jacket_face(_f: bmesh.types.BMFace, c: Vector) -> bool:
        if c.z >= 0.708:
            return True
        if c.z < 0.632:
            return False
        thresh_x = 0.092 + max(0.0, (0.705 - c.z) * 0.48)
        return abs(c.x - b_center_x) > thresh_x

    p16_jacket = _extract_submesh_by_predicate(p16, "OutfitB_Jacket_Raw", _is_jacket_face, col_b)
    p16_skirt = _extract_submesh_by_predicate(p16, "OutfitB_Skirt_Raw", lambda f, c: not _is_jacket_face(f, c), col_b)

    # Filter connected components so ZERO skirt shards can ever leak into Jacket and ZERO sleeve shards into Skirt!
    _keep_components_matching(p16_jacket, lambda comp: max(f.calc_center_median().z for f in comp) > 0.75)
    _keep_components_matching(p16_skirt, lambda comp: min(f.calc_center_median().z for f in comp) < 0.63)

    p5_ruffle = b_objs["part_5"]
    _weld_and_clean_mesh(p5_ruffle, weld_dist=1e-5, min_island_faces=8)
    outfit_b_jacket = _join_objects([p16_jacket, p5_ruffle], "OutfitB_Jacket_Top", col_b)
    _transform_mesh(outfit_b_jacket, base_mat_b)

    # Fit OutfitB_Jacket_Top torso snugly onto VRoid Chest/UpperChest/Neck BEFORE raising sleeves A->T!
    jk_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in outfit_b_jacket.data.vertices])
    jk_z_max = float(jk_pts[:, 2].max())
    jk_torso = jk_pts[np.abs(jk_pts[:, 0]) < 0.09]
    jk_y_mid = float(jk_torso[:, 1].mean()) if len(jk_torso) else float(jk_pts[:, 1].mean())
    jk_piv = Vector((0.0, jk_y_mid, 0.5 * (float(jk_pts[:, 2].min()) + jk_z_max)))
    jk_fit = (
        Matrix.Translation((0.0, (lm.upper_chest.y - 0.014) - jk_y_mid, (lm.neck.z + 0.044) - jk_z_max))
        @ _scale_about_pivot(jk_piv, Vector((1.06, 1.09, 0.98)))
    )
    _transform_mesh(outfit_b_jacket, jk_fit)

    # Smoothly raise Outfit B jacket sleeves from A-Pose -> T-Pose using Dual-Quaternion temp Armature!
    _raise_jacket_sleeves_apose_to_tpose(outfit_b_jacket, lm)
    # Add dark-indigo turtleneck backing strip so VRoid clavicle/neck skin NEVER pokes above white ruffle!
    _patch_outfit_b_turtleneck_front(outfit_b_jacket, lm)

    # Outfit B Pleated Skirt + Hip Pouch (part_10)
    p10_pouch = b_objs["part_10"]
    _weld_and_clean_mesh(p10_pouch, weld_dist=1e-5, min_island_faces=10)
    outfit_b_skirt = _join_objects([p16_skirt, p10_pouch], "OutfitB_Skirt", col_b)
    _transform_mesh(outfit_b_skirt, base_mat_b)
    bsk_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in outfit_b_skirt.data.vertices])
    bsk_z_max = float(bsk_pts[:, 2].max())
    bsk_y_mid = 0.5 * (float(bsk_pts[:, 1].min()) + float(bsk_pts[:, 1].max()))
    bsk_piv = Vector((0.0, bsk_y_mid, 0.5 * (float(bsk_pts[:, 2].min()) + bsk_z_max)))
    bsk_fit = (
        Matrix.Translation((0.0, (lm.hips.y - 0.008) - bsk_y_mid, (lm.skirt_waist_z + 0.022) - bsk_z_max))
        @ _scale_about_pivot(bsk_piv, Vector((1.05, 1.05, 1.00)))
    )
    _transform_mesh(outfit_b_skirt, bsk_fit)
    # Patch the rear center-back tail-exit hole in VRoid world space with curved dark-indigo skirt backing!
    _patch_outfit_b_rear_skirt_hole(outfit_b_skirt, lm)

    # Outfit B Fingerless Bow Gloves (part_11 + part_7 = Left, part_12 + part_13 = Right)
    # Strip porcelain finger/skin faces via UV RGB sampling so VRoid's 30-bone fingers emerge cleanly!
    b_glove_parts = []
    for glove_nm, bow_nm, side, dst_top, dst_bot in (
        ("part_11", "part_7", "Left", lm.hand_l + Vector((-0.072, 0.0, 0.0)), lm.hand_l + Vector((0.056, 0.0, 0.0))),
        ("part_12", "part_13", "Right", lm.hand_r + Vector((0.072, 0.0, 0.0)), lm.hand_r + Vector((-0.056, 0.0, 0.0))),
    ):
        g_obj = b_objs[glove_nm]
        bw_obj = b_objs[bow_nm]
        _weld_and_clean_mesh(g_obj, weld_dist=1e-5, min_island_faces=8)
        _weld_and_clean_mesh(bw_obj, weld_dist=1e-5, min_island_faces=8)

        # Strip skin-colored bare fingers from g_obj using 4K albedo RGB
        bm_g = bmesh.new()
        bm_g.from_mesh(g_obj.data)
        bm_g.faces.ensure_lookup_table()
        uv_g = bm_g.loops.layers.uv.active
        rgb_g = _sample_face_rgb(bm_g, uv_g, b_rgb_arr, b_w, b_h)
        skin_f = [f for f in bm_g.faces if _is_skin_rgb(*rgb_g[f.index])]
        if skin_f and len(skin_f) < len(bm_g.faces) * 0.85:
            bmesh.ops.delete(bm_g, geom=skin_f, context="FACES")
        bm_g.normal_update()
        bm_g.to_mesh(g_obj.data)
        bm_g.free()
        g_obj.data.update()

        joined_g = _join_objects([g_obj, bw_obj], f"Glove_{side}_Tmp", col_b)
        pts = np.array([[v.co.x, v.co.y, v.co.z] for v in joined_g.data.vertices])
        c_hi = Vector(pts[pts[:, 2] >= np.percentile(pts[:, 2], 85)].mean(axis=0))
        c_lo = Vector(pts[pts[:, 2] <= np.percentile(pts[:, 2], 15)].mean(axis=0))
        _align_rigid_arm_part_to_tpose(joined_g, side, c_hi, c_lo, dst_top, dst_bot, girth_scale=1.34)
        b_glove_parts.append(joined_g)
    outfit_b_gloves = _join_objects(b_glove_parts, "OutfitB_Gloves", col_b)

    # Outfit B Garter Straps (extract non-skin garter bands from part_15!)
    p15_b = b_objs["part_15"]
    _weld_and_clean_mesh(p15_b, weld_dist=1e-5, min_island_faces=8)
    bm_gb = bmesh.new()
    bm_gb.from_mesh(p15_b.data)
    bm_gb.faces.ensure_lookup_table()
    uv_gb = bm_gb.loops.layers.uv.active
    rgb_gb = _sample_face_rgb(bm_gb, uv_gb, b_rgb_arr, b_w, b_h)
    keep_garter = [
        f for f in bm_gb.faces
        if not _is_skin_rgb(*rgb_gb[f.index]) and f.calc_center_median().z <= 0.505
    ]
    if len(keep_garter) > 30:
        del_gb = [f for f in bm_gb.faces if f not in set(keep_garter)]
        bmesh.ops.delete(bm_gb, geom=del_gb, context="FACES")
    bm_gb.normal_update()
    bm_gb.to_mesh(p15_b.data)
    bm_gb.free()
    p15_b.name = "OutfitB_Garter"
    for c in list(p15_b.users_collection):
        c.objects.unlink(p15_b)
    col_b.objects.link(p15_b)
    _transform_mesh(p15_b, base_mat_b)
    # Center Outfit B garter rings cleanly onto VRoid thighs at stocking top Z=0.555
    gb_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in p15_b.data.vertices])
    if len(gb_pts):
        gb_min_z = float(gb_pts[:, 2].min())
        gb_cy = 0.5 * (float(gb_pts[:, 1].min()) + float(gb_pts[:, 1].max()))
        _transform_mesh(p15_b, Matrix.Translation((0.0, (lm.upper_leg_l.y + 0.004) - gb_cy, 0.555 - gb_min_z)))
    outfit_b_garter = p15_b

    # Outfit B Lace-Up Work Boots (part_14 z<=0.172 & x>0 = Left Boot; part_9 = Right Boot)
    p14_b = b_objs["part_14"]
    _weld_and_clean_mesh(p14_b, weld_dist=1e-5, min_island_faces=10)
    boot_b_l = _extract_submesh_by_predicate(
        p14_b, "BootB_L_Tmp",
        lambda _f, c: c.z <= 0.172 and c.x > 0.0,
        col_b,
    )
    boot_b_r = b_objs["part_9"]
    _weld_and_clean_mesh(boot_b_r, weld_dist=1e-5, min_island_faces=10)
    for b_obj, target_foot in ((boot_b_l, lm.foot_l), (boot_b_r, lm.foot_r)):
        _transform_mesh(b_obj, base_mat_b)
        pts = np.array([[v.co.x, v.co.y, v.co.z] for v in b_obj.data.vertices])
        z_hi = np.percentile(pts[:, 2], 85)
        cuff_pts = pts[pts[:, 2] >= z_hi]
        cx = float(cuff_pts[:, 0].mean())
        cy = float(cuff_pts[:, 1].mean())
        min_z = float(pts[:, 2].min())
        _transform_mesh(
            b_obj,
            Matrix.Translation((target_foot.x - cx, (target_foot.y - 0.005) - cy, -min_z)),
        )
    outfit_b_boots = _join_objects([boot_b_l, boot_b_r], "OutfitB_Boots", col_b)

    # Outfit B Half-Rim Glasses (part_1) aligned directly to VRoid's eyes + thin translucent lens planes!
    glasses_obj = b_objs["part_1"]
    _weld_and_clean_mesh(glasses_obj, weld_dist=1e-5, min_island_faces=6)
    glasses_obj.name = "Accessory_Glasses"
    for c in list(glasses_obj.users_collection):
        c.objects.unlink(glasses_obj)
    col_b.objects.link(glasses_obj)
    gl_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in glasses_obj.data.vertices])
    gl_cx = 0.5 * (float(gl_pts[:, 0].min()) + float(gl_pts[:, 0].max()))
    gl_min_y = float(gl_pts[:, 1].min())
    gl_cz = 0.5 * (float(gl_pts[:, 2].min()) + float(gl_pts[:, 2].max()))
    gl_w = max(0.05, float(gl_pts[:, 0].max()) - float(gl_pts[:, 0].min()))
    # Target width across enlarged anime eyes ~0.155m with generous height (~1.24x) so frames clear lashes & lower irises!
    gl_scale = 0.155 / gl_w
    gl_mat = (
        Matrix.Translation((0.0, lm.face_min.y - 0.014, lm.eye_center.z + 0.0020))
        @ Matrix.Diagonal((gl_scale, gl_scale, gl_scale * 1.24, 1.0))
        @ Matrix.Translation((-gl_cx, -gl_min_y, -gl_cz))
    )
    _transform_mesh(glasses_obj, gl_mat)

    # Remove unused raw Outfit B parts
    for nm in ("part_0", "part_2", "part_3", "part_4", "part_6", "part_8", "part_14", "part_16"):
        obj = b_objs.get(nm)
        if obj is not None and obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)

    # -----------------------------------------------------------------------
    # 3. Clean Per-Part Collapse Decimation (Active Budget ~47k-54k tris/outfit!)
    # -----------------------------------------------------------------------
    decimate_targets: list[tuple[bpy.types.Object, int]] = [
        (hair_obj, 10800),
        (ahoge_obj, 550),
        (cat_ears_obj, 1900),
        (hairpin_obj, 1400),
        (outfit_a_top, 4200),
        (outfit_a_skirt, 7800),
        (outfit_a_sleeves, 4600),
        (outfit_a_garter, 950),
        (outfit_a_boots, 3600),
        (outfit_b_jacket, 7400),
        (outfit_b_skirt, 5200),
        (outfit_b_gloves, 2200),
        (outfit_b_garter, 700),
        (outfit_b_boots, 3600),
        (glasses_obj, 900),
    ]
    for obj, tgt in decimate_targets:
        after = _decimate_to_target(obj, tgt, delimit_uv=True)
        print(f"[HunyuanExtract] {obj.name:22s} decimated -> {after:6d} tris (target {tgt})")

    # -----------------------------------------------------------------------
    # 3B. Enforce Clean BVH Surface Clearance Outside Body / Stockings (0 skin slits!)
    # -----------------------------------------------------------------------
    # Outfit A opaque bodice & sleeves clear of Body (leaves open diamond keyhole skin untouched!)
    _enforce_surface_clearance(outfit_a_top, body, min_clearance=0.0052, max_dist=0.028, smooth_iters=2)
    _enforce_surface_clearance(outfit_a_sleeves, body, min_clearance=0.0065, max_dist=0.032, smooth_iters=2)
    # Outfit B turtleneck, collar, bodice, jacket, and rear skirt clear of Body
    _enforce_surface_clearance(outfit_b_jacket, body, min_clearance=0.0060, max_dist=0.030, smooth_iters=2)
    _enforce_surface_clearance(outfit_b_skirt, body, min_clearance=0.0055, max_dist=0.030, smooth_iters=2)
    _enforce_surface_clearance(outfit_b_gloves, body, min_clearance=0.0042, max_dist=0.024, smooth_iters=1)
    # Garters snugly clear of BOTH Stockings & Body thighs so straps never clip during +74° leg lift
    for garter_obj in (outfit_a_garter, outfit_b_garter):
        _enforce_surface_clearance(garter_obj, body, min_clearance=0.0055, max_dist=0.026, smooth_iters=1)
        _enforce_surface_clearance(garter_obj, stockings, min_clearance=0.0042, max_dist=0.024, smooth_iters=1)

    # -----------------------------------------------------------------------
    # 4. Assign Rich MToon 1.0 Materials + Luminous Gemini Neon Crystal ✦ Stars & Outfit B Emissives
    # -----------------------------------------------------------------------
    img_b_emissive = _build_outfit_b_neon_emissive_mask(img_b_2k, outfit_b_skirt, outfit_b_jacket)
    mats = _build_hunyuan_mtoon_materials(img_a_2k, img_b_2k, img_b_emissive=img_b_emissive)
    _assign_single_material(hair_obj, mats["hair"])
    _assign_single_material(ahoge_obj, mats["hair"])
    _assign_single_material(cat_ears_obj, mats["ears_tail"])
    _assign_single_material(tail_obj, mats["tail_aurora"])
    _assign_single_material(hairpin_obj, mats["hairpin_gold"])
    _assign_single_material(stockings, mats["stockings_silk"])
    _assign_single_material(shorts, mats["safety_shorts"])

    _assign_single_material(outfit_a_top, mats["outfitA_cloth"])
    _assign_single_material(outfit_a_skirt, mats["outfitA_cloth"])
    _assign_single_material(outfit_a_sleeves, mats["outfitA_silk"])
    _assign_single_material(outfit_a_garter, mats["outfitA_silk"])
    _assign_single_material(outfit_a_boots, mats["outfitA_cloth"])

    _assign_single_material(outfit_b_jacket, mats["outfitB_cloth"])
    # Preserve material_index = 1 on rear skirt backing patch (NEVER call .clear(), which resets all poly indices to 0!)
    while len(outfit_b_skirt.data.materials) < 2:
        outfit_b_skirt.data.materials.append(None)
    outfit_b_skirt.data.materials[0] = mats["outfitB_cloth"]
    outfit_b_skirt.data.materials[1] = mats["outfitB_patch_indigo"]
    _assign_single_material(outfit_b_gloves, mats["outfitB_silk"])
    _assign_single_material(outfit_b_garter, mats["outfitB_silk"])
    _assign_single_material(outfit_b_boots, mats["outfitB_cloth"])
    _assign_single_material(glasses_obj, mats["glasses_frame"])
    _create_glasses_lenses(glasses_obj, mats["glasses_lens"])

    # Assign dedicated Gemini_StarNeonCrystal_MToon onto ALL ✦ crystal stars (keeping gold hanging chains & hair buns clean!)
    # 1A) Big front 4-point Hairpin ✦ Star on Hair (neutral bright silver-white star at X=[0.065,0.165], Y=[-0.09,-0.015], Z=[1.29,1.42];
    #     strictly excludes purple/blue hair & pink/white cat ear fluff!)
    _assign_neon_star_material(
        hair_obj,
        mats["star_neon_crystal"],
        img_a_2k,
        lambda _f, c, rgb: (
            0.065 <= c.x <= 0.165
            and -0.090 <= c.y <= -0.012
            and 1.290 <= c.z <= 1.425
            and (max(rgb) - min(rgb)) < 0.19
            and min(rgb) > 0.44
        ),
        side_axis="front",
    )
    # 1B) Hairpin_Chain: ONLY the two lower dangling ✦ crystal charms (Z < 1.258, bright neutral); ALL hanging gold chains stay GOLD!
    _assign_neon_star_material(
        hairpin_obj,
        mats["star_neon_crystal"],
        img_a_2k,
        lambda _f, c, rgb: (
            c.z < 1.256
            and min(rgb) > 0.54
            and (max(rgb) - min(rgb)) < 0.18
        ),
        side_axis="auto",
    )
    # 2) OutfitA_Top_Collar: strictly the standalone chest keyhole ✦ star island (Z >= 1.066, ZERO white bust lace ruffle!)
    _assign_neon_star_material(
        outfit_a_top,
        mats["star_neon_crystal"],
        img_a_2k,
        lambda _f, c, _rgb: abs(c.x) < 0.026 and c.y < -0.050 and 1.066 <= c.z <= 1.128,
        side_axis="front",
    )
    # 3) OutfitA_Skirt: front-left hip ✦ star (strictly above white petticoat!) + L/R dangling skirt-tip ✦ stars
    _assign_neon_star_material(
        outfit_a_skirt,
        mats["star_neon_crystal"],
        img_a_2k,
        lambda _f, c, rgb: (
            (c.z < 0.548 and abs(c.x) > 0.160 and rgb[0] > 0.45 and rgb[1] > 0.45 and rgb[2] > 0.45)
            or (
                0.072 <= c.x <= 0.140
                and c.y < -0.125
                and 0.728 <= c.z <= 0.812
                and min(rgb) > 0.54
                and (max(rgb) - min(rgb)) < 0.20
            )
        ),
        side_axis="front",
    )
    # 4) OutfitA_Boots: front shin/ankle ✦ star emblems
    _assign_neon_star_material(
        outfit_a_boots,
        mats["star_neon_crystal"],
        img_a_2k,
        lambda _f, c, rgb: (
            0.128 <= c.z <= 0.166
            and c.y < -0.032
            and 0.046 <= abs(c.x) <= 0.084
            and rgb[0] > 0.48
            and rgb[1] > 0.42
        ),
        side_axis="front",
    )
    # 5) OutfitB_Boots: outer-ankle strap ✦ star emblems
    _assign_neon_star_material(
        outfit_b_boots,
        mats["star_neon_crystal"],
        img_b_2k,
        lambda _f, c, rgb: (
            0.152 <= c.z <= 0.188
            and abs(c.x) > 0.084
            and -0.025 <= c.y <= 0.040
            and rgb[0] > 0.46
            and rgb[1] > 0.38
            and (rgb[0] - rgb[2]) > 0.05
        ),
        side_axis="side",
    )
    # 6) OutfitB_Jacket_Top: cute ✦ lapel star pin on front-left lapel!
    _assign_neon_star_material(
        outfit_b_jacket,
        mats["star_neon_crystal"],
        img_b_2k,
        lambda _f, c, rgb: (
            0.066 <= c.x <= 0.106
            and c.y < -0.068
            and 1.042 <= c.z <= 1.102
            and rgb[0] > 0.55
            and rgb[1] > 0.45
            and rgb[2] > 0.40
            and 0.03 < (rgb[0] - rgb[2]) < 0.26
        ),
        side_axis="front",
    )

    holo_obj = _create_holo_ui(lm, mats["holo_ui"], col_b)

    # Create Skirt_WeightProxy enclosing BOTH Outfit A and Outfit B skirts (hidden)
    skirt_proxy = _create_skirt_weight_proxy(lm, [outfit_a_skirt, outfit_b_skirt])

    # Bind every new mesh to Armature (parent + ARMATURE modifier)
    all_new_meshes = [
        hair_obj, ahoge_obj, cat_ears_obj, hairpin_obj, tail_obj, stockings, shorts,
        outfit_a_top, outfit_a_skirt, outfit_a_sleeves, outfit_a_garter, outfit_a_boots,
        outfit_b_jacket, outfit_b_skirt, outfit_b_gloves, outfit_b_garter, outfit_b_boots,
        glasses_obj, holo_obj,
    ]
    for obj in all_new_meshes:
        obj.parent = arm
        arm_mod = next((m for m in obj.modifiers if m.type == "ARMATURE"), None)
        if arm_mod is None:
            arm_mod = obj.modifiers.new(name="Armature", type="ARMATURE")
        arm_mod.object = arm
        # Dual-Quaternion preserve volume on skirts prevents linear-blend volume collapse during +74° leg lift
        if obj.name in ("OutfitA_Skirt", "OutfitB_Skirt"):
            arm_mod.use_deform_preserve_volume = True

    # Purge unused GLB source meshes, materials, and 4K temporary images so .blend has ZERO orphan preseg/Attribute materials!
    for _ in range(3):
        for me_blk in list(bpy.data.meshes):
            if me_blk.users == 0:
                bpy.data.meshes.remove(me_blk)
        for m in list(bpy.data.materials):
            if m.users == 0:
                bpy.data.materials.remove(m)
        for im in list(bpy.data.images):
            if im.users == 0:
                bpy.data.images.remove(im)

    return {
        "landmarks": lm,
        "skirt_proxy": skirt_proxy,
        "shared": [hair_obj, ahoge_obj, cat_ears_obj, hairpin_obj, tail_obj, stockings, shorts],
        "outfit_a": [outfit_a_top, outfit_a_skirt, outfit_a_sleeves, outfit_a_garter, outfit_a_boots],
        "outfit_b": [outfit_b_jacket, outfit_b_skirt, outfit_b_gloves, outfit_b_garter, outfit_b_boots, glasses_obj, holo_obj],
    }
