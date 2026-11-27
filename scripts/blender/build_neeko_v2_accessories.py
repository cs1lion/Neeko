"""Build & UV-map Neeko 2.0's 4 signature 3D accessories anchored to VRM bones.

Accessories created (skinned 1.0 to anchor VRM bones):
1. Accessory_Headphones (J_Bip_C_Head): Compact Cyber-Cream & Charcoal gaming headset with cyan-mint LED rings.
2. Accessory_Hairpin    (J_Bip_C_Head): Mismatched coral-peach </> & cyan-mint D-pad hairclips on front-left bangs.
3. Accessory_Glasses    (J_Bip_C_Head): Lightweight thin cyber-frame blue-light coding glasses (12-face thin tinted lenses).
4. Accessory_InternBadge (J_Bip_C_UpperChest): Glowing mini pixel-terminal / retro cartridge dev charm on left hoodie lapel.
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

TEXTURES_DIR = Path(__file__).resolve().parents[2] / "assets" / "redesign" / "textures"


def _save_and_pack_image(img: bpy.types.Image, filename: str) -> None:
    TEXTURES_DIR.mkdir(parents=True, exist_ok=True)
    out_path = TEXTURES_DIR / filename
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    # Never call img.update() before img.save() — update() discards dirty in-memory pixels!
    img.save()
    img.pack()


# UV Atlas Quadrant Sub-rectangles (u0, v0, u1, v1)
UV_HP_CREAM = (0.04, 0.54, 0.22, 0.96)
UV_HP_CHARCOAL = (0.28, 0.54, 0.46, 0.72)
UV_HP_LED = (0.28, 0.78, 0.46, 0.96)

UV_PIN_CORAL = (0.52, 0.52, 0.74, 0.98)
UV_PIN_MINT = (0.76, 0.52, 0.98, 0.98)

UV_GL_FRAME = (0.04, 0.04, 0.36, 0.46)
UV_GL_ACCENT = (0.41, 0.04, 0.47, 0.46)

UV_BADGE_CASE = (0.52, 0.02, 0.74, 0.48)
UV_BADGE_SCREEN = (0.76, 0.02, 0.98, 0.48)


@dataclass
class CharacterBounds:
    head_bone: Vector
    upper_chest_bone: Vector
    eye_left: Vector
    eye_right: Vector
    eye_width: float
    eye_height: float
    eye_front_y: float
    nose_bridge: Vector
    hair_top_z: float
    hair_side_left_x: float
    hair_side_right_x: float
    ear_y: float
    ear_z: float
    bangs_pos: Vector
    bangs_normal: Vector
    lapel_pos: Vector
    lapel_normal: Vector


def _hex_to_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    s = hex_str.lstrip("#")
    r = int(s[0:2], 16) / 255.0
    g = int(s[2:4], 16) / 255.0
    b = int(s[4:6], 16) / 255.0
    return (r, g, b, alpha)


def _paint_rect(
    buf: list[float],
    width: int,
    height: int,
    u0: float,
    v0: float,
    u1: float,
    v1: float,
    rgba: tuple[float, float, float, float],
) -> None:
    x0 = max(0, min(width - 1, int(round(u0 * width))))
    x1 = max(0, min(width, int(round(u1 * width))))
    y0 = max(0, min(height - 1, int(round(v0 * height))))
    y1 = max(0, min(height, int(round(v1 * height))))
    r, g, b, a = rgba
    for y in range(y0, y1):
        row = y * width
        for x in range(x0, x1):
            idx = (row + x) * 4
            buf[idx] = r
            buf[idx + 1] = g
            buf[idx + 2] = b
            buf[idx + 3] = a


def _draw_pixel_glyph(
    buf: list[float],
    width: int,
    height: int,
    rect: tuple[float, float, float, float],
    rows: list[str],
    fg_rgba: tuple[float, float, float, float],
    pad: float = 0.14,
) -> None:
    u0, v0, u1, v1 = rect
    ru0 = u0 + (u1 - u0) * pad
    ru1 = u1 - (u1 - u0) * pad
    rv0 = v0 + (v1 - v0) * pad
    rv1 = v1 - (v1 - v0) * pad
    n_rows = len(rows)
    n_cols = len(rows[0]) if n_rows else 0
    if n_rows == 0 or n_cols == 0:
        return
    du = (ru1 - ru0) / n_cols
    dv = (rv1 - rv0) / n_rows
    for r_idx, line in enumerate(rows):
        # Row 0 is top of glyph (high v)
        cy1 = rv1 - r_idx * dv
        cy0 = cy1 - dv
        for c_idx, ch in enumerate(line):
            if ch == "#":
                cx0 = ru0 + c_idx * du
                cx1 = cx0 + du
                _paint_rect(buf, width, height, cx0, cy0, cx1, cy1, fg_rgba)


def ensure_accessory_images() -> tuple[bpy.types.Image, bpy.types.Image, bpy.types.Image]:
    """Create or refresh procedural 512x512 albedo, emissive mask, and 128x128 MatCap."""
    w, h = 512, 512
    cream = _hex_to_rgba("#F0ECE4")
    charcoal = _hex_to_rgba("#2A3042")
    dark_charcoal = _hex_to_rgba("#1C202E")
    cyan_mint = _hex_to_rgba("#5CE1E6")
    coral_peach = _hex_to_rgba("#FF758F")
    mint_hi = _hex_to_rgba("#B6FCFF")
    coral_hi = _hex_to_rgba("#FFB8C6")
    screen_bg = _hex_to_rgba("#121722")
    black = (0.0, 0.0, 0.0, 1.0)

    # 1. Albedo Atlas
    albedo_buf = [0.16, 0.18, 0.24, 1.0] * (w * h)
    # Headphones
    _paint_rect(albedo_buf, w, h, 0.0, 0.5, 0.25, 1.0, cream)
    _paint_rect(albedo_buf, w, h, 0.25, 0.5, 0.5, 0.75, charcoal)
    _paint_rect(albedo_buf, w, h, 0.25, 0.75, 0.5, 1.0, cyan_mint)
    _paint_rect(albedo_buf, w, h, 0.25, 0.93, 0.5, 1.0, coral_peach)  # subtle coral accent band
    # Hairpins (Coral D-pad + Cyan </> matching neeko_v2_details.png)
    _paint_rect(albedo_buf, w, h, 0.5, 0.5, 0.75, 1.0, coral_peach)
    _paint_rect(albedo_buf, w, h, 0.51, 0.94, 0.74, 0.99, coral_hi)
    _paint_rect(albedo_buf, w, h, 0.75, 0.5, 1.0, 1.0, screen_bg)
    _draw_pixel_glyph(
        albedo_buf,
        w,
        h,
        UV_PIN_MINT,
        [
            "..#...#..#..",
            ".#....#...#.",
            "#....#.....#",
            ".#...#....#.",
            "..#.#....#..",
        ],
        cyan_mint,
        pad=0.14,
    )
    # Glasses
    _paint_rect(albedo_buf, w, h, 0.0, 0.0, 0.38, 0.5, dark_charcoal)
    _paint_rect(albedo_buf, w, h, 0.38, 0.0, 0.5, 0.5, cyan_mint)
    # InternBadge / Dev Lapel Charm (dark gunmetal housing + glowing cyan bordered >_ terminal)
    _paint_rect(albedo_buf, w, h, 0.5, 0.0, 0.75, 0.5, charcoal)
    _paint_rect(albedo_buf, w, h, 0.52, 0.04, 0.73, 0.12, dark_charcoal)  # subtle bezel shadow
    _paint_rect(albedo_buf, w, h, 0.52, 0.40, 0.73, 0.48, (0.62, 0.66, 0.72, 1.0))  # metallic clip loop
    _paint_rect(albedo_buf, w, h, 0.75, 0.0, 1.0, 0.5, screen_bg)
    # Glowing cyan-mint rectangular frame border on terminal screen
    _paint_rect(albedo_buf, w, h, 0.765, 0.03, 0.985, 0.05, cyan_mint)
    _paint_rect(albedo_buf, w, h, 0.765, 0.45, 0.985, 0.47, cyan_mint)
    _paint_rect(albedo_buf, w, h, 0.765, 0.03, 0.785, 0.47, cyan_mint)
    _paint_rect(albedo_buf, w, h, 0.965, 0.03, 0.985, 0.47, cyan_mint)
    # Pixel `>_` prompt + coral status LED on badge screen
    _draw_pixel_glyph(
        albedo_buf,
        w,
        h,
        UV_BADGE_SCREEN,
        [
            ".........",
            "#........",
            ".#.......",
            "..#......",
            ".#.......",
            "#...####.",
            ".........",
        ],
        cyan_mint,
        pad=0.22,
    )
    _paint_rect(albedo_buf, w, h, 0.80, 0.06, 0.84, 0.10, coral_peach)

    albedo_img = bpy.data.images.get("Neeko_Acc_Atlas") or bpy.data.images.new(
        "Neeko_Acc_Atlas", width=w, height=h, alpha=True
    )
    if albedo_img.size[0] != w or albedo_img.size[1] != h:
        albedo_img.scale(w, h)
    albedo_img.colorspace_settings.name = "sRGB"
    albedo_img.pixels.foreach_set(albedo_buf)
    _save_and_pack_image(albedo_img, "Neeko_Acc_Atlas.png")

    # 2. Emissive Mask Atlas (black everywhere except LEDs & pixel-terminal screen)
    em_buf = [0.0, 0.0, 0.0, 1.0] * (w * h)
    # Headphone LED ring emission (cyan-mint)
    _paint_rect(em_buf, w, h, 0.25, 0.75, 0.5, 0.93, (0.30, 0.88, 0.92, 1.0))
    # Hairpin </> cyan glyph subtle glow
    _draw_pixel_glyph(
        em_buf,
        w,
        h,
        UV_PIN_MINT,
        [
            "..#...#..#..",
            ".#....#...#.",
            "#....#.....#",
            ".#...#....#.",
            "..#.#....#..",
        ],
        (0.18, 0.55, 0.58, 1.0),
        pad=0.14,
    )
    # InternBadge pixel-terminal screen border + `>_` + coral dot
    _paint_rect(em_buf, w, h, 0.75, 0.0, 1.0, 0.5, black)
    _paint_rect(em_buf, w, h, 0.765, 0.03, 0.985, 0.05, (0.28, 0.82, 0.86, 1.0))
    _paint_rect(em_buf, w, h, 0.765, 0.45, 0.985, 0.47, (0.28, 0.82, 0.86, 1.0))
    _paint_rect(em_buf, w, h, 0.765, 0.03, 0.785, 0.47, (0.28, 0.82, 0.86, 1.0))
    _paint_rect(em_buf, w, h, 0.965, 0.03, 0.985, 0.47, (0.28, 0.82, 0.86, 1.0))
    _draw_pixel_glyph(
        em_buf,
        w,
        h,
        UV_BADGE_SCREEN,
        [
            ".........",
            "#........",
            ".#.......",
            "..#......",
            ".#.......",
            "#...####.",
            ".........",
        ],
        (0.36, 0.92, 0.95, 1.0),
        pad=0.22,
    )
    _paint_rect(em_buf, w, h, 0.80, 0.06, 0.84, 0.10, (1.0, 0.46, 0.56, 1.0))

    emissive_img = bpy.data.images.get("Neeko_Acc_Emissive") or bpy.data.images.new(
        "Neeko_Acc_Emissive", width=w, height=h, alpha=True
    )
    if emissive_img.size[0] != w or emissive_img.size[1] != h:
        emissive_img.scale(w, h)
    emissive_img.colorspace_settings.name = "sRGB"
    emissive_img.pixels.foreach_set(em_buf)
    _save_and_pack_image(emissive_img, "Neeko_Acc_Emissive.png")

    # 3. Hard-Specular MatCap (128x128)
    mw, mh = 128, 128
    mc_buf = [0.0] * (mw * mh * 4)
    for y in range(mh):
        ny = (y / (mh - 1)) * 2.0 - 1.0
        for x in range(mw):
            nx = (x / (mw - 1)) * 2.0 - 1.0
            r2 = nx * nx + ny * ny
            idx = (y * mw + x) * 4
            if r2 > 1.0:
                val = 0.04
            else:
                # Crisp anime rim + upper-left hard specular hotspot
                nz = math.sqrt(max(0.0, 1.0 - r2))
                spec = max(0.0, nx * -0.45 + ny * 0.55 + nz * 0.70)
                hard = 0.65 if spec > 0.94 else (0.18 if spec > 0.82 else 0.0)
                rim = 0.24 * pow(1.0 - nz, 2.5)
                val = min(1.0, hard + rim)
            mc_buf[idx] = val * 0.92
            mc_buf[idx + 1] = val * 0.96
            mc_buf[idx + 2] = val * 1.0
            mc_buf[idx + 3] = 1.0

    matcap_img = bpy.data.images.get("Neeko_HardSpec_MatCap") or bpy.data.images.new(
        "Neeko_HardSpec_MatCap", width=mw, height=mh, alpha=True
    )
    if matcap_img.size[0] != mw or matcap_img.size[1] != mh:
        matcap_img.scale(mw, mh)
    matcap_img.colorspace_settings.name = "sRGB"
    matcap_img.pixels.foreach_set(mc_buf)
    _save_and_pack_image(matcap_img, "Neeko_HardSpec_MatCap.png")

    return albedo_img, emissive_img, matcap_img


def ensure_accessory_materials() -> tuple[bpy.types.Material, bpy.types.Material]:
    """Create Neeko_Accessories_MToon and Accessory_GlassesHiLens_01_MATCAP."""
    albedo_img, emissive_img, matcap_img = ensure_accessory_images()

    mat_acc = bpy.data.materials.get("Neeko_Accessories_MToon")
    if mat_acc is None:
        mat_acc = bpy.data.materials.new("Neeko_Accessories_MToon")
    m1 = mat_acc.vrm_addon_extension.mtoon1
    m1.enabled = True
    m1.alpha_mode = "OPAQUE"
    m1.pbr_metallic_roughness.base_color_factor = (1.0, 1.0, 1.0, 1.0)
    m1.pbr_metallic_roughness.base_color_texture.index.source = albedo_img
    m1.emissive_factor = (1.0, 1.0, 1.0)
    m1.emissive_texture.index.source = emissive_img
    m1.extensions.khr_materials_emissive_strength.emissive_strength = 1.0
    mtoon = m1.extensions.vrmc_materials_mtoon
    mtoon.shade_color_factor = (0.62, 0.58, 0.68)
    mtoon.shade_multiply_texture.index.source = albedo_img
    mtoon.shading_shift_factor = -0.10
    mtoon.shading_toony_factor = 0.84
    mtoon.gi_equalization_factor = 0.82
    mtoon.matcap_factor = (0.65, 0.65, 0.65)
    mtoon.matcap_texture.index.source = matcap_img
    mtoon.outline_width_mode = "none"
    mtoon.outline_width_factor = 0.0

    mat_lens = bpy.data.materials.get("Accessory_GlassesHiLens_01_MATCAP")
    if mat_lens is None:
        mat_lens = bpy.data.materials.new("Accessory_GlassesHiLens_01_MATCAP")
    ml = mat_lens.vrm_addon_extension.mtoon1
    ml.enabled = True
    ml.alpha_mode = "BLEND"
    ml.pbr_metallic_roughness.base_color_factor = (0.88, 0.97, 1.0, 0.09)
    ml.emissive_factor = (0.0, 0.0, 0.0)
    ml.extensions.khr_materials_emissive_strength.emissive_strength = 0.0
    ml_mtoon = ml.extensions.vrmc_materials_mtoon
    ml_mtoon.shade_color_factor = (0.94, 0.99, 1.0)
    ml_mtoon.shading_shift_factor = 0.25
    ml_mtoon.shading_toony_factor = 0.25
    ml_mtoon.gi_equalization_factor = 1.0
    ml_mtoon.matcap_factor = (0.28, 0.38, 0.48)
    ml_mtoon.matcap_texture.index.source = matcap_img
    ml_mtoon.outline_width_mode = "none"
    ml_mtoon.outline_width_factor = 0.0
    if hasattr(mat_lens, "surface_render_method"):
        mat_lens.surface_render_method = "BLENDED"
    if hasattr(mat_lens, "use_backface_culling"):
        mat_lens.use_backface_culling = False

    return mat_acc, mat_lens


def _raycast_object(obj: bpy.types.Object, origin: Vector, direction: Vector, max_dist: float = 0.5) -> tuple[Vector, Vector] | None:
    if obj is None or obj.type != "MESH":
        return None
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    mesh = eval_obj.to_mesh()
    try:
        world_mat = eval_obj.matrix_world
        inv_mat = world_mat.inverted()
        local_origin = inv_mat @ origin
        local_dir = (inv_mat.to_3x3() @ direction).normalized()
        bvh = BVHTree.FromPolygons(
            [v.co for v in mesh.vertices],
            [p.vertices[:] for p in mesh.polygons],
        )
        loc, norm, _idx, _dist = bvh.ray_cast(local_origin, local_dir, max_dist)
        if loc is None or norm is None:
            return None
        w_loc = world_mat @ loc
        w_norm = (world_mat.to_3x3() @ norm).normalized()
        return w_loc, w_norm
    finally:
        eval_obj.to_mesh_clear()


def measure_character_bounds(
    armature_obj: bpy.types.Object,
    face_obj: bpy.types.Object,
    hair_obj: bpy.types.Object,
    body_obj: bpy.types.Object,
) -> CharacterBounds:
    """Measure exact bone and mesh bounds on the target VRM character."""
    arm_mat = armature_obj.matrix_world
    bones = armature_obj.data.bones

    head_b = bones.get("J_Bip_C_Head")
    head_bone = (arm_mat @ head_b.head_local) if head_b else Vector((0.0, 0.02, 1.24))
    head_tail = (arm_mat @ head_b.tail_local) if head_b else (head_bone + Vector((0.0, 0.0, 0.095)))

    uc_b = bones.get("J_Bip_C_UpperChest") or bones.get("J_Bip_C_Chest")
    upper_chest_bone = (arm_mat @ uc_b.head_local) if uc_b else Vector((0.0, -0.004, 1.05))

    eye_l_b = bones.get("J_Adj_L_FaceEye")
    eye_r_b = bones.get("J_Adj_R_FaceEye")
    if eye_l_b and eye_r_b:
        eye_left = arm_mat @ eye_l_b.head_local
        eye_right = arm_mat @ eye_r_b.head_local
    else:
        eye_left = Vector((0.048, head_bone.y - 0.02, head_bone.z + 0.055))
        eye_right = Vector((-0.048, head_bone.y - 0.02, head_bone.z + 0.055))

    # Measure actual EyeIris mesh bounds for accurate anime glasses framing
    eye_width = 0.042
    eye_height = 0.044
    eye_front_y = head_bone.y - 0.095
    if face_obj and face_obj.type == "MESH":
        fm = face_obj.matrix_world
        iris_mats = {i for i, m in enumerate(face_obj.data.materials) if m and "eyeiris" in m.name.lower()}
        l_iris = []
        r_iris = []
        for poly in face_obj.data.polygons:
            if poly.material_index in iris_mats:
                for vi in poly.vertices:
                    wp = fm @ face_obj.data.vertices[vi].co
                    if wp.x > 0.01:
                        l_iris.append(wp)
                    elif wp.x < -0.01:
                        r_iris.append(wp)
        if l_iris and r_iris:
            lx0, lx1 = min(p.x for p in l_iris), max(p.x for p in l_iris)
            lz0, lz1 = min(p.z for p in l_iris), max(p.z for p in l_iris)
            rx0, rx1 = min(p.x for p in r_iris), max(p.x for p in r_iris)
            rz0, rz1 = min(p.z for p in r_iris), max(p.z for p in r_iris)
            eye_left = Vector((0.5 * (lx0 + lx1), 0.5 * (min(p.y for p in l_iris) + max(p.y for p in l_iris)), 0.5 * (lz0 + lz1)))
            eye_right = Vector((0.5 * (rx0 + rx1), 0.5 * (min(p.y for p in r_iris) + max(p.y for p in r_iris)), 0.5 * (rz0 + rz1)))
            eye_width = max(0.036, lx1 - lx0)
            eye_height = max(0.038, lz1 - lz0)
            eye_front_y = min(min(p.y for p in l_iris), min(p.y for p in r_iris))

    # Raycast front-center nose bridge on Face
    eye_mid_z = 0.5 * (eye_left.z + eye_right.z)
    nose_hit = _raycast_object(
        face_obj,
        Vector((0.0, head_bone.y - 0.25, eye_mid_z)),
        Vector((0.0, 1.0, 0.0)),
    )
    nose_bridge = nose_hit[0] if nose_hit else Vector((0.0, eye_front_y - 0.010, eye_mid_z))

    # Measure Hair crown & side ear-level bounds (ignoring wild ponytail tips far behind head)
    hair_top_z = head_tail.z + 0.09
    hair_side_left_x = 0.132
    hair_side_right_x = -0.132
    if hair_obj and hair_obj.type == "MESH":
        hm = hair_obj.matrix_world
        crown_zs = []
        side_l_xs = []
        side_r_xs = []
        for v in hair_obj.data.vertices:
            wp = hm @ v.co
            if abs(wp.x) < 0.06 and abs(wp.y - head_bone.y) < 0.07 and wp.z > eye_mid_z:
                crown_zs.append(wp.z)
            if abs(wp.z - eye_mid_z) < 0.045 and abs(wp.y - head_bone.y) < 0.065:
                if wp.x > 0.06:
                    side_l_xs.append(wp.x)
                elif wp.x < -0.06:
                    side_r_xs.append(wp.x)
        if crown_zs:
            # Use 90th percentile so crooked ahoge spikes don't push the headband above the skull
            crown_zs.sort()
            hair_top_z = crown_zs[int(0.90 * (len(crown_zs) - 1))]
        if side_l_xs:
            side_l_xs.sort()
            hair_side_left_x = min(side_l_xs[int(0.88 * (len(side_l_xs) - 1))], 0.145)
        if side_r_xs:
            side_r_xs.sort(reverse=True)
            hair_side_right_x = max(side_r_xs[int(0.88 * (len(side_r_xs) - 1))], -0.145)

    ear_y = head_bone.y - 0.008
    ear_z = eye_mid_z - 0.012

    # Raycast front-left bangs (+X, -Y) for Hairpin right above left eye
    bang_target_x = max(abs(eye_left.x) * 1.05, 0.056)
    bang_target_z = eye_mid_z + 0.056
    bang_origin = Vector((bang_target_x + 0.020, head_bone.y - 0.25, bang_target_z + 0.012))
    bang_dir = (Vector((bang_target_x, head_bone.y - 0.02, bang_target_z)) - bang_origin).normalized()
    bang_hit = _raycast_object(hair_obj, bang_origin, bang_dir)
    if bang_hit:
        bangs_pos, bangs_normal = bang_hit
    else:
        bangs_pos = Vector((0.054, head_bone.y - 0.072, bang_target_z))
        bangs_normal = Vector((0.45, -0.82, 0.35)).normalized()

    # Raycast front-left upper chest (+X, -Y) for InternBadge on left hoodie lapel
    lapel_x = 0.058
    lapel_z = upper_chest_bone.z + 0.036
    lapel_hit = _raycast_object(
        body_obj,
        Vector((lapel_x, -0.35, lapel_z)),
        Vector((0.0, 1.0, 0.0)),
    )
    if lapel_hit:
        lapel_pos, lapel_normal = lapel_hit
    else:
        lapel_pos = Vector((lapel_x, -0.095, lapel_z))
        lapel_normal = Vector((0.18, -0.96, 0.20)).normalized()

    return CharacterBounds(
        head_bone=head_bone,
        upper_chest_bone=upper_chest_bone,
        eye_left=eye_left,
        eye_right=eye_right,
        eye_width=eye_width,
        eye_height=eye_height,
        eye_front_y=eye_front_y,
        nose_bridge=nose_bridge,
        hair_top_z=hair_top_z,
        hair_side_left_x=hair_side_left_x,
        hair_side_right_x=hair_side_right_x,
        ear_y=ear_y,
        ear_z=ear_z,
        bangs_pos=bangs_pos,
        bangs_normal=bangs_normal,
        lapel_pos=lapel_pos,
        lapel_normal=lapel_normal,
    )


def _assign_uv_rect(bm: bmesh.types.BMesh, faces: Iterable[bmesh.types.BMFace], rect: tuple[float, float, float, float]) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    u0, v0, u1, v1 = rect
    uc = 0.5 * (u0 + u1)
    vc = 0.5 * (v0 + v1)
    du = 0.35 * (u1 - u0)
    dv = 0.35 * (v1 - v0)
    for f in faces:
        n = len(f.loops)
        for i, loop in enumerate(f.loops):
            ang = (i / max(1, n)) * math.tau
            loop[uv_layer].uv = (uc + du * math.cos(ang), vc + dv * math.sin(ang))


def _assign_planar_uv(
    bm: bmesh.types.BMesh,
    faces: Iterable[bmesh.types.BMFace],
    rect: tuple[float, float, float, float],
    axis_u: int = 0,
    axis_v: int = 2,
) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    face_list = list(faces)
    if not face_list:
        return
    us = [l.vert.co[axis_u] for f in face_list for l in f.loops]
    vs = [l.vert.co[axis_v] for f in face_list for l in f.loops]
    min_u, max_u = min(us), max(us)
    min_v, max_v = min(vs), max(vs)
    span_u = max(1e-6, max_u - min_u)
    span_v = max(1e-6, max_v - min_v)
    u0, v0, u1, v1 = rect
    for f in face_list:
        for loop in f.loops:
            tu = (loop.vert.co[axis_u] - min_u) / span_u
            tv = (loop.vert.co[axis_v] - min_v) / span_v
            loop[uv_layer].uv = (u0 + tu * (u1 - u0), v0 + tv * (v1 - v0))


def _finalize_accessory_object(
    name: str,
    mesh_name: str,
    bm: bmesh.types.BMesh,
    materials: list[bpy.types.Material],
    armature_obj: bpy.types.Object,
    bone_name: str,
) -> bpy.types.Object:
    existing = bpy.data.objects.get(name)
    if existing is not None:
        bpy.data.objects.remove(existing, do_unlink=True)
    old_mesh = bpy.data.meshes.get(mesh_name)
    if old_mesh is not None and old_mesh.users == 0:
        bpy.data.meshes.remove(old_mesh)

    mesh = bpy.data.meshes.new(mesh_name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    for mat in materials:
        mesh.materials.append(mat)

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    obj.parent = armature_obj
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add(list(range(len(mesh.vertices))), 1.0, "REPLACE")
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = armature_obj
    return obj


def build_headphones(
    bounds: CharacterBounds,
    mat_acc: bpy.types.Material,
    armature_obj: bpy.types.Object,
) -> bpy.types.Object:
    """Compact Cyber-Cream & Charcoal gaming headset with glowing cyan-mint LED rings."""
    bm = bmesh.new()
    bm.loops.layers.uv.verify()

    half_w = max(abs(bounds.hair_side_left_x), abs(bounds.hair_side_right_x), 0.116) + 0.006
    top_z = max(bounds.hair_top_z + 0.015, bounds.ear_z + 0.175)
    ear_z = bounds.ear_z
    ear_y = bounds.ear_y
    arch_rx = half_w + 0.008
    arch_rz = top_z - ear_z

    # 1. Headband outer shell (Cyber-Cream) + inner cushion (Charcoal)
    n_seg = 24
    ang_start_deg = 12.0
    ang_span_deg = 156.0
    band_half_y = 0.015
    band_thick = 0.010
    ring_verts_outer: list[list[bmesh.types.BMVert]] = []
    ring_verts_inner: list[list[bmesh.types.BMVert]] = []

    for i in range(n_seg + 1):
        t = i / n_seg
        ang = math.radians(ang_start_deg + t * ang_span_deg)
        cx = math.cos(ang) * arch_rx
        cz = ear_z + math.sin(ang) * arch_rz
        nx = math.cos(ang)
        nz = math.sin(ang)

        # Outer rectangle profile
        p_o = [
            Vector((cx + nx * band_thick, ear_y - band_half_y, cz + nz * band_thick)),
            Vector((cx + nx * band_thick, ear_y + band_half_y, cz + nz * band_thick)),
            Vector((cx, ear_y + band_half_y * 1.05, cz)),
            Vector((cx, ear_y - band_half_y * 1.05, cz)),
        ]
        ring_verts_outer.append([bm.verts.new(p) for p in p_o])

        if 0.16 <= t <= 0.84:
            pad_thick = 0.006
            p_i = [
                Vector((cx, ear_y - band_half_y * 0.82, cz)),
                Vector((cx, ear_y + band_half_y * 0.82, cz)),
                Vector((cx - nx * pad_thick, ear_y + band_half_y * 0.72, cz - nz * pad_thick)),
                Vector((cx - nx * pad_thick, ear_y - band_half_y * 0.72, cz - nz * pad_thick)),
            ]
            ring_verts_inner.append([bm.verts.new(p) for p in p_i])

    cream_faces: list[bmesh.types.BMFace] = []
    charcoal_faces: list[bmesh.types.BMFace] = []
    led_faces: list[bmesh.types.BMFace] = []

    def _bridge_rings(rings: list[list[bmesh.types.BMVert]], target_list: list[bmesh.types.BMFace]) -> None:
        if len(rings) < 2:
            return
        target_list.append(bm.faces.new(rings[0][::-1]))
        for s in range(len(rings) - 1):
            r0, r1 = rings[s], rings[s + 1]
            for k in range(4):
                kn = (k + 1) % 4
                target_list.append(bm.faces.new((r0[k], r0[kn], r1[kn], r1[k])))
        target_list.append(bm.faces.new(rings[-1]))

    _bridge_rings(ring_verts_outer, cream_faces)
    _bridge_rings(ring_verts_inner, charcoal_faces)

    # 2. Left & Right Earcups (compact rounded studio gamer cups + cyan-mint LED ring)
    end_ang_rad = math.radians(ang_start_deg)
    arch_end_x = math.cos(end_ang_rad) * (arch_rx + 0.5 * band_thick)
    arch_end_z = ear_z + math.sin(end_ang_rad) * (arch_rz + 0.5 * band_thick)

    for side in (-1.0, 1.0):
        cup_cx = side * half_w
        # Continuous yoke slider arm from earcup housing directly into the headband arch end
        p_bot = Vector((cup_cx + side * 0.008, ear_y, ear_z + 0.008))
        p_top = Vector((side * arch_end_x, ear_y, arch_end_z + 0.004))
        stem_vec = p_top - p_bot
        stem_len = max(0.02, stem_vec.length)
        stem_mid = 0.5 * (p_bot + p_top)
        stem_rot = stem_vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        yoke_res = bmesh.ops.create_cube(bm, size=1.0)
        yoke_verts = yoke_res["verts"]
        bmesh.ops.scale(bm, vec=(0.007, 0.015, stem_len), verts=yoke_verts)
        bmesh.ops.transform(bm, matrix=Matrix.Translation(stem_mid) @ stem_rot, verts=yoke_verts)
        for v in yoke_verts:
            for f in v.link_faces:
                if f not in charcoal_faces:
                    charcoal_faces.append(f)

        # Inner ear cushion torus-like cylinder (Charcoal)
        cush_mat = Matrix.Translation((cup_cx - side * 0.004, ear_y, ear_z)) @ Matrix.Rotation(
            math.radians(90.0), 4, "Y"
        )
        cush_res = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=16,
            radius1=0.033,
            radius2=0.036,
            depth=0.016,
            matrix=cush_mat,
        )
        for v in cush_res["verts"]:
            for f in v.link_faces:
                if f not in charcoal_faces:
                    charcoal_faces.append(f)

        # Outer Cyber-Cream earcup dome
        dome_mat = Matrix.Translation((cup_cx + side * 0.008, ear_y, ear_z)) @ Matrix.Rotation(
            math.radians(90.0), 4, "Y"
        )
        dome_res = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=16,
            radius1=0.035,
            radius2=0.025,
            depth=0.018,
            matrix=dome_mat,
        )
        for v in dome_res["verts"]:
            for f in v.link_faces:
                if f not in cream_faces:
                    cream_faces.append(f)

        # Glowing Cyan-Mint LED Ring (slightly proud on outer cup face)
        ring_segs = 16
        r_in, r_out = 0.019, 0.024
        x_led = cup_cx + side * 0.0175
        ring_in_v = []
        ring_out_v = []
        for s in range(ring_segs):
            a = (s / ring_segs) * math.tau
            dy = math.cos(a)
            dz = math.sin(a)
            ring_in_v.append(bm.verts.new((x_led, ear_y + dy * r_in, ear_z + dz * r_in)))
            ring_out_v.append(bm.verts.new((x_led, ear_y + dy * r_out, ear_z + dz * r_out)))
        for s in range(ring_segs):
            sn = (s + 1) % ring_segs
            verts_q = (
                (ring_in_v[s], ring_out_v[s], ring_out_v[sn], ring_in_v[sn])
                if side > 0
                else (ring_in_v[sn], ring_out_v[sn], ring_out_v[s], ring_in_v[s])
            )
            led_faces.append(bm.faces.new(verts_q))

        # Center Charcoal cap inside LED ring
        cap_mat = Matrix.Translation((cup_cx + side * 0.0165, ear_y, ear_z)) @ Matrix.Rotation(
            math.radians(90.0), 4, "Y"
        )
        cap_res = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=12,
            radius1=0.017,
            radius2=0.015,
            depth=0.004,
            matrix=cap_mat,
        )
        for v in cap_res["verts"]:
            for f in v.link_faces:
                if f not in charcoal_faces:
                    charcoal_faces.append(f)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_uv_rect(bm, cream_faces, UV_HP_CREAM)
    _assign_uv_rect(bm, charcoal_faces, UV_HP_CHARCOAL)
    _assign_uv_rect(bm, led_faces, UV_HP_LED)

    return _finalize_accessory_object(
        "Accessory_Headphones",
        "Accessory_Headphones_Mesh",
        bm,
        [mat_acc],
        armature_obj,
        "J_Bip_C_Head",
    )


def build_hairpin(
    bounds: CharacterBounds,
    mat_acc: bpy.types.Material,
    armature_obj: bpy.types.Object,
) -> bpy.types.Object:
    """Mismatched coral-peach D-pad & cyan-mint pixel </> hairclips on front bangs."""
    bm = bmesh.new()
    bm.loops.layers.uv.verify()

    # Build local surface frame aligned to bangs_normal (+Z_local = outward normal)
    n = bounds.bangs_normal.normalized()
    up_ref = Vector((0.0, 0.0, 1.0))
    tangent_u = up_ref.cross(n).normalized()
    if tangent_u.length < 1e-4:
        tangent_u = Vector((1.0, 0.0, 0.0))
    tangent_v = n.cross(tangent_u).normalized()
    frame = Matrix((tangent_u, tangent_v, n)).transposed().to_4x4()
    anchor = bounds.bangs_pos + n * 0.0085

    # Clip 1 (Front-left bangs, +X): Coral-Peach D-pad (`+`) on charcoal clip bar
    dpad_verts: list[bmesh.types.BMVert] = []
    for sx, sy in ((0.017, 0.006), (0.006, 0.017)):
        res = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(sx, sy, 0.0042), verts=res["verts"])
        dpad_verts.extend(res["verts"])
    rot1 = Matrix.Rotation(math.radians(-10.0), 4, "Z")
    xf1 = Matrix.Translation(anchor) @ frame @ rot1
    bmesh.ops.transform(bm, matrix=xf1, verts=dpad_verts)
    coral_faces = list({f for v in dpad_verts for f in v.link_faces})

    # Clip 2 (Adjacent upper bangs): Dark charcoal clip with glowing Cyan-Mint pixel `</>`
    clip2_res = bmesh.ops.create_cube(bm, size=1.0)
    clip2_verts = clip2_res["verts"]
    bmesh.ops.scale(bm, vec=(0.024, 0.010, 0.0040), verts=clip2_verts)
    offset2 = anchor - tangent_u * 0.010 + tangent_v * 0.013 + n * 0.0032
    rot2 = Matrix.Rotation(math.radians(12.0), 4, "Z")
    xf2 = Matrix.Translation(offset2) @ frame @ rot2
    bmesh.ops.transform(bm, matrix=xf2, verts=clip2_verts)
    mint_faces = list({f for v in clip2_verts for f in v.link_faces})

    uv_layer = bm.loops.layers.uv.verify()
    for xf_m, rect, face_set in ((xf1, UV_PIN_CORAL, coral_faces), (xf2, UV_PIN_MINT, mint_faces)):
        inv_m = xf_m.inverted()
        local_pts = [inv_m @ l.vert.co for f in face_set for l in f.loops]
        min_x = min(p.x for p in local_pts)
        max_x = max(p.x for p in local_pts)
        min_y = min(p.y for p in local_pts)
        max_y = max(p.y for p in local_pts)
        sx = max(1e-6, max_x - min_x)
        sy = max(1e-6, max_y - min_y)
        u0, v0, u1, v1 = rect
        for f in face_set:
            for loop in f.loops:
                lp = inv_m @ loop.vert.co
                loop[uv_layer].uv = (
                    u0 + ((lp.x - min_x) / sx) * (u1 - u0),
                    v0 + ((lp.y - min_y) / sy) * (v1 - v0),
                )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _finalize_accessory_object(
        "Accessory_Hairpin",
        "Accessory_Hairpin_Mesh",
        bm,
        [mat_acc],
        armature_obj,
        "J_Bip_C_Head",
    )


def build_glasses(
    bounds: CharacterBounds,
    mat_acc: bpy.types.Material,
    mat_lens: bpy.types.Material,
    armature_obj: bpy.types.Object,
) -> bpy.types.Object:
    """Sleek rounded-wayfarer dark cyber coding frames with ultra-clear sky-cyan lenses."""
    bm = bmesh.new()
    bm.loops.layers.uv.verify()

    eye_sep = max(0.042, abs(bounds.eye_left.x - bounds.eye_right.x) * 0.5)
    eye_z = 0.5 * (bounds.eye_left.z + bounds.eye_right.z) - 0.002
    lens_y = min(bounds.nose_bridge.y, bounds.eye_front_y) - 0.017
    lens_w = max(0.046, bounds.eye_width * 1.24)
    lens_h = max(0.032, bounds.eye_height * 0.78)
    cx_off = eye_sep * 1.02

    frame_faces: list[bmesh.types.BMFace] = []
    accent_faces: list[bmesh.types.BMFace] = []
    lens_faces: list[bmesh.types.BMFace] = []

    def _add_bar(p0: Vector, p1: Vector, thickness: float, depth: float, target: list[bmesh.types.BMFace]) -> None:
        vec = p1 - p0
        length = vec.length
        if length < 1e-5:
            return
        mid = 0.5 * (p0 + p1)
        rot_q = Vector((1.0, 0.0, 0.0)).rotation_difference(vec.normalized())
        res = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(length, depth, thickness), verts=res["verts"])
        bmesh.ops.transform(bm, matrix=Matrix.Translation(mid) @ rot_q.to_matrix().to_4x4(), verts=res["verts"])
        for v in res["verts"]:
            for f in v.link_faces:
                if f not in target:
                    target.append(f)

    def _sweep_closed_rim(
        loop_pts: list[Vector],
        widths: list[float],
        depth: float,
        target: list[bmesh.types.BMFace],
    ) -> None:
        n = len(loop_pts)
        rings: list[list[bmesh.types.BMVert]] = []
        cy_center = sum(p.y for p in loop_pts) / n
        cx_center = sum(p.x for p in loop_pts) / n
        cz_center = sum(p.z for p in loop_pts) / n
        center = Vector((cx_center, cy_center, cz_center))
        for i, p in enumerate(loop_pts):
            out_dir = Vector((p.x - center.x, 0.0, p.z - center.z))
            if out_dir.length < 1e-5:
                out_dir = Vector((1.0, 0.0, 0.0))
            else:
                out_dir.normalize()
            w_rim = widths[i]
            p_in = Vector((p.x - out_dir.x * (w_rim * 0.45), p.y, p.z - out_dir.z * (w_rim * 0.45)))
            p_out = Vector((p.x + out_dir.x * (w_rim * 0.65), p.y, p.z + out_dir.z * (w_rim * 0.65)))
            hd = depth * 0.5
            ring = [
                bm.verts.new((p_out.x, p_out.y - hd, p_out.z)),
                bm.verts.new((p_out.x, p_out.y + hd, p_out.z)),
                bm.verts.new((p_in.x, p_in.y + hd, p_in.z)),
                bm.verts.new((p_in.x, p_in.y - hd, p_in.z)),
            ]
            rings.append(ring)
        for i in range(n):
            r0 = rings[i]
            r1 = rings[(i + 1) % n]
            for k in range(4):
                kn = (k + 1) % 4
                target.append(bm.faces.new((r0[k], r0[kn], r1[kn], r1[k])))

    # Sculpted curved nose bridge saddle
    bridge_x = cx_off - lens_w * 0.46
    bridge_z = eye_z + lens_h * 0.24
    _add_bar(
        Vector((-bridge_x, lens_y - 0.0005, bridge_z)),
        Vector((0.0, lens_y - 0.0022, bridge_z + 0.0018)),
        0.0026,
        0.0028,
        frame_faces,
    )
    _add_bar(
        Vector((0.0, lens_y - 0.0022, bridge_z + 0.0018)),
        Vector((bridge_x, lens_y - 0.0005, bridge_z)),
        0.0026,
        0.0028,
        frame_faces,
    )

    temple_end_x = max(abs(bounds.hair_side_left_x), 0.068) - 0.008
    for side in (-1.0, 1.0):
        cx = side * cx_off
        hw = lens_w * 0.5
        hh = lens_h * 0.5
        # 12-point smooth rounded-wayfarer contour (slight brow flare at outer corner)
        # Local normalized offsets (dx outward/inward * side, dz)
        profile = [
            (-0.88, 0.86, 0.0030),   # top-inner brow
            (-0.40, 0.98, 0.0032),   # top-inner-mid
            (0.25, 1.00, 0.0032),    # top-outer-mid
            (0.86, 0.96, 0.0034),    # top-outer corner
            (1.06, 0.72, 0.0028),    # outer wayfarer wing
            (1.00, 0.15, 0.0022),    # outer mid
            (0.84, -0.52, 0.0020),   # outer lower curve
            (0.45, -0.92, 0.0018),   # bottom outer
            (-0.15, -0.98, 0.0018),  # bottom center
            (-0.68, -0.82, 0.0019),  # bottom inner curve
            (-0.94, -0.35, 0.0020),  # inner lower
            (-0.96, 0.35, 0.0023),   # inner mid
        ]
        # Slight wrap-around curvature in Y so glasses hug the face contour naturally
        pts = [
            Vector((cx + side * hw * dx, lens_y + 0.0028 * max(0.0, dx), eye_z + hh * dz))
            for dx, dz, _w in profile
        ]
        widths = [w for _dx, _dz, w in profile]
        _sweep_closed_rim(pts, widths, 0.0028, frame_faces)

        # Temple hinge + subtle cyan accent bar + slim temple arm back to ear
        hinge = Vector((cx + side * hw * 1.05, lens_y + 0.003, eye_z + hh * 0.68))
        hinge_tab = Vector((cx + side * hw * 1.14, lens_y + 0.006, eye_z + hh * 0.68))
        mid_arm = Vector((side * temple_end_x, bounds.ear_y - 0.018, bounds.ear_z + 0.016))
        tip_arm = Vector((side * (temple_end_x - 0.003), bounds.ear_y + 0.022, bounds.ear_z + 0.002))
        _add_bar(hinge, hinge_tab, 0.0026, 0.0024, accent_faces)
        _add_bar(hinge_tab, mid_arm, 0.0020, 0.0020, frame_faces)
        _add_bar(mid_arm, tip_arm, 0.0018, 0.0020, frame_faces)

        # Ultra-thin curved wayfarer lens (single front & back 12-gon sheet = low-poly & crystal clear)
        l_pts_f = [Vector((p.x * 0.996 + cx * 0.004, p.y - 0.0003, p.z)) for p in pts]
        l_pts_b = [Vector((p.x * 0.996 + cx * 0.004, p.y + 0.0003, p.z)) for p in pts]
        vf = [bm.verts.new(p) for p in l_pts_f]
        vb = [bm.verts.new(p) for p in l_pts_b]
        lens_faces.append(bm.faces.new(vf if side > 0 else vf[::-1]))
        lens_faces.append(bm.faces.new(vb[::-1] if side > 0 else vb))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_uv_rect(bm, frame_faces, UV_GL_FRAME)
    _assign_uv_rect(bm, accent_faces, UV_GL_ACCENT)
    for f in lens_faces:
        f.material_index = 1

    return _finalize_accessory_object(
        "Accessory_Glasses",
        "Accessory_Glasses_Mesh",
        bm,
        [mat_acc, mat_lens],
        armature_obj,
        "J_Bip_C_Head",
    )


def build_intern_badge(
    bounds: CharacterBounds,
    mat_acc: bpy.types.Material,
    armature_obj: bpy.types.Object,
) -> bpy.types.Object:
    """Glowing mini pixel-terminal / retro cartridge dev charm on left hoodie lapel."""
    bm = bmesh.new()
    bm.loops.layers.uv.verify()

    n = bounds.lapel_normal.normalized()
    up_ref = Vector((0.0, 0.0, 1.0))
    tangent_u = up_ref.cross(n).normalized()
    if tangent_u.length < 1e-4:
        tangent_u = Vector((1.0, 0.0, 0.0))
    tangent_v = n.cross(tangent_u).normalized()
    frame = Matrix((tangent_u, tangent_v, n)).transposed().to_4x4()
    anchor = bounds.lapel_pos + n * 0.0055

    # 1. Square-ish dark gunmetal Dev Lapel Charm housing (26mm x 28mm x 6mm)
    case_res = bmesh.ops.create_cube(bm, size=1.0)
    case_verts = case_res["verts"]
    bmesh.ops.scale(bm, vec=(0.026, 0.028, 0.006), verts=case_verts)

    # Top metallic clip loop
    clip_res = bmesh.ops.create_cube(bm, size=1.0)
    clip_verts = clip_res["verts"]
    bmesh.ops.scale(bm, vec=(0.011, 0.006, 0.004), verts=clip_verts)
    bmesh.ops.translate(bm, vec=(0.0, 0.016, 0.0), verts=clip_verts)

    all_case_verts = case_verts + clip_verts
    xf = Matrix.Translation(anchor) @ frame @ Matrix.Rotation(math.radians(-6.0), 4, "Z")
    bmesh.ops.transform(bm, matrix=xf, verts=all_case_verts)
    case_faces = list({f for v in all_case_verts for f in v.link_faces})

    # 2. Glowing Pixel-Terminal Screen Insert on front face (21mm x 20mm)
    scr_res = bmesh.ops.create_cube(bm, size=1.0)
    scr_verts = scr_res["verts"]
    bmesh.ops.scale(bm, vec=(0.021, 0.020, 0.0018), verts=scr_verts)
    bmesh.ops.translate(bm, vec=(0.0, 0.001, 0.0032), verts=scr_verts)
    bmesh.ops.transform(bm, matrix=xf, verts=scr_verts)
    screen_faces = list({f for v in scr_verts for f in v.link_faces})

    inv_xf = xf.inverted()
    uv_layer = bm.loops.layers.uv.verify()
    for rect, face_set in ((UV_BADGE_CASE, case_faces), (UV_BADGE_SCREEN, screen_faces)):
        local_pts = [inv_xf @ l.vert.co for f in face_set for l in f.loops]
        min_x = min(p.x for p in local_pts)
        max_x = max(p.x for p in local_pts)
        min_y = min(p.y for p in local_pts)
        max_y = max(p.y for p in local_pts)
        sx = max(1e-6, max_x - min_x)
        sy = max(1e-6, max_y - min_y)
        u0, v0, u1, v1 = rect
        for f in face_set:
            for loop in f.loops:
                lp = inv_xf @ loop.vert.co
                loop[uv_layer].uv = (
                    u0 + ((lp.x - min_x) / sx) * (u1 - u0),
                    v0 + ((lp.y - min_y) / sy) * (v1 - v0),
                )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _finalize_accessory_object(
        "Accessory_InternBadge",
        "Accessory_InternBadge_Mesh",
        bm,
        [mat_acc],
        armature_obj,
        "J_Bip_C_UpperChest",
    )


def build_all_accessories(
    armature_obj: bpy.types.Object,
    face_obj: bpy.types.Object,
    hair_obj: bpy.types.Object,
    body_obj: bpy.types.Object,
) -> dict[str, bpy.types.Object]:
    """Measure character bounds and build/bind all 4 Neeko 2.0 accessories."""
    bounds = measure_character_bounds(armature_obj, face_obj, hair_obj, body_obj)
    mat_acc, mat_lens = ensure_accessory_materials()

    created = {
        "Accessory_Headphones": build_headphones(bounds, mat_acc, armature_obj),
        "Accessory_Hairpin": build_hairpin(bounds, mat_acc, armature_obj),
        "Accessory_Glasses": build_glasses(bounds, mat_acc, mat_lens, armature_obj),
        "Accessory_InternBadge": build_intern_badge(bounds, mat_acc, armature_obj),
    }
    print(
        f"[build_neeko_v2_accessories] Built 4 accessories. "
        f"head={tuple(round(x, 4) for x in bounds.head_bone)}, "
        f"bangs={tuple(round(x, 4) for x in bounds.bangs_pos)}, "
        f"lapel={tuple(round(x, 4) for x in bounds.lapel_pos)}"
    )
    return created


if __name__ == "__main__":
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    face = next((o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("Face")), None)
    hair = next((o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("Hair")), None)
    body = next((o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("Body")), None)
    if not all((arm, face, hair, body)):
        raise RuntimeError("Expected Armature, Face, Hair, and Body objects in active Blender scene.")
    build_all_accessories(arm, face, hair, body)
