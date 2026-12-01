"""Stage 1 v2 Pipeline: Hunyuan Figure-Grade Part Extraction, Hybrid Assembly onto
VRoid Clean Quad Face/Body, Unity Humanoid Skeleton, 45% ForearmTwist, Smooth
Shoulder/Chest Weights, Skirt_WeightProxy Data Transfer, Boot Z=0.000 Calibration,
Strict Self-Audit & High-Res Studio EEVEE Verification Renders.

STRICT STAGE 1 GATE:
- Replaces 100% of procedural garments/hair/boots with Hunyuan figure-grade parts
- Keeps VRoid's clean quad Face (heterochromia pink/amber eyes, :3 mouth) & Body core
- STOPS BEFORE Step 2 (NO 52 ARKit / Ear_Airplane / Eye_Star_Scale / Face_Blush / Face_Shadow!)
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from extract_and_fit_hunyuan_parts import (
    VRoidLandmarks,
    extract_and_fit_hunyuan_parts,
    measure_vroid_landmarks,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INPUT = REPO_ROOT / "assets" / "redesign" / "gemini_catgirl_base.vrm"
DEFAULT_BLEND = REPO_ROOT / "assets" / "redesign" / "neeko_gemini_stage1_v2.blend"
DEFAULT_RENDER_DIR = REPO_ROOT / "assets" / "redesign" / "renders"

# VRoid J_Bip / J_Adj -> Unity Humanoid bone naming map
VROID_TO_UNITY: dict[str, str] = {
    "J_Bip_C_Hips": "Hips",
    "J_Bip_C_Spine": "Spine",
    "J_Bip_C_Chest": "Chest",
    "J_Bip_C_UpperChest": "UpperChest",
    "J_Bip_C_Neck": "Neck",
    "J_Bip_C_Head": "Head",
    "J_Adj_L_FaceEye": "LeftEye",
    "J_Adj_R_FaceEye": "RightEye",
    "J_Bip_L_Shoulder": "LeftShoulder",
    "J_Bip_L_UpperArm": "LeftUpperArm",
    "J_Bip_L_LowerArm": "LeftLowerArm",
    "J_Bip_L_Hand": "LeftHand",
    "J_Bip_R_Shoulder": "RightShoulder",
    "J_Bip_R_UpperArm": "RightUpperArm",
    "J_Bip_R_LowerArm": "RightLowerArm",
    "J_Bip_R_Hand": "RightHand",
    "J_Bip_L_UpperLeg": "LeftUpperLeg",
    "J_Bip_L_LowerLeg": "LeftLowerLeg",
    "J_Bip_L_Foot": "LeftFoot",
    "J_Bip_L_ToeBase": "LeftToes",
    "J_Bip_R_UpperLeg": "RightUpperLeg",
    "J_Bip_R_LowerLeg": "RightLowerLeg",
    "J_Bip_R_Foot": "RightFoot",
    "J_Bip_R_ToeBase": "RightToes",
}

for _s, _u in (("L", "Left"), ("R", "Right")):
    for _f, _uf in (
        ("Thumb", "Thumb"),
        ("Index", "Index"),
        ("Middle", "Middle"),
        ("Ring", "Ring"),
        ("Little", "Little"),
    ):
        VROID_TO_UNITY[f"J_Bip_{_s}_{_f}1"] = f"{_u}{_uf}Proximal"
        VROID_TO_UNITY[f"J_Bip_{_s}_{_f}2"] = f"{_u}{_uf}Intermediate"
        VROID_TO_UNITY[f"J_Bip_{_s}_{_f}3"] = f"{_u}{_uf}Distal"

VRM1_HUMANOID_TO_UNITY: dict[str, str] = {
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
        VRM1_HUMANOID_TO_UNITY[f"{_side_l}_{_fl}_proximal"] = f"{_side_u}{_fu}Proximal"
        VRM1_HUMANOID_TO_UNITY[f"{_side_l}_{_fl}_intermediate"] = f"{_side_u}{_fu}Intermediate"
        VRM1_HUMANOID_TO_UNITY[f"{_side_l}_{_fl}_distal"] = f"{_side_u}{_fu}Distal"


def _parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    p = argparse.ArgumentParser(description="Stage 1 v2 Hunyuan + VRoid Hybrid Rig Pipeline")
    p.add_argument("--input", default=str(DEFAULT_INPUT), help="Path to gemini_catgirl_base.vrm")
    p.add_argument("--output-blend", default=str(DEFAULT_BLEND), help="Output neeko_gemini_stage1_v2.blend path")
    p.add_argument("--render-dir", default=str(DEFAULT_RENDER_DIR), help="Directory for Stage 1 v2 renders")
    p.add_argument("--skip-renders", action="store_true", help="Skip rendering verification PNGs")
    return p.parse_args(argv)


def _clear_scene() -> None:
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.images,
        bpy.data.armatures,
        bpy.data.cameras,
        bpy.data.lights,
    ):
        for item in list(col):
            if item.users == 0:
                col.remove(item)


def _resolve_core_objects() -> tuple[bpy.types.Object, bpy.types.Object, bpy.types.Object, bpy.types.Object]:
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and "BlenderVrmAddonImport" in obj.name:
            bpy.data.objects.remove(obj, do_unlink=True)

    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    if arm is None:
        raise RuntimeError("No Armature found after importing VRM.")

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    face = next((o for o in meshes if "face" in o.name.lower()), None)
    hair = next((o for o in meshes if o != face and "hair" in o.name.lower()), None)
    body = next((o for o in meshes if o not in (face, hair) and "body" in o.name.lower()), None)
    if not all((face, hair, body)):
        raise RuntimeError(f"Could not resolve Body/Face/Hair from {[m.name for m in meshes]}")

    old_face_name = face.name
    body.name = "Body"
    face.name = "Face"
    hair.name = "Legacy_VRoid_Hair"

    vrm1 = arm.data.vrm_addon_extension.vrm1
    for expr in (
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
        for bind in expr.morph_target_binds:
            if bind.node.mesh_object_name == old_face_name:
                bind.node.mesh_object_name = "Face"

    return arm, body, face, hair


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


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
# 1. Unity Humanoid Skeleton + ForearmTwist (0.45) + Secondary Bones
# ---------------------------------------------------------------------------

def convert_to_unity_skeleton_and_add_helpers(
    arm: bpy.types.Object,
    lm: VRoidLandmarks,
) -> None:
    renamed_map: dict[str, str] = {}
    for old_name, new_name in VROID_TO_UNITY.items():
        bone = arm.data.bones.get(old_name)
        if bone is not None and arm.data.bones.get(new_name) is None:
            bone.name = new_name
            renamed_map[old_name] = new_name

    # Keep only clean HairChain_* names from VRoid hair chains (we will add clean Hunyuan HairChain bones too)
    hair_idx = 1
    for bone in list(arm.data.bones):
        if bone.name.startswith("J_Sec_"):
            if "hair" in bone.name.lower():
                new_h = f"HairChain_{hair_idx:02d}"
                hair_idx += 1
                renamed_map[bone.name] = new_h
                bone.name = new_h

    for obj in bpy.data.objects:
        if obj.type == "MESH":
            for old_n, new_n in renamed_map.items():
                vg = obj.vertex_groups.get(old_n)
                if vg is not None and obj.vertex_groups.get(new_n) is None:
                    vg.name = new_n

    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones

    def _ensure_bone(
        name: str,
        head: Vector,
        tail: Vector,
        parent_name: str,
        roll: float = 0.0,
        use_connect: bool = False,
    ) -> bpy.types.EditBone:
        b = eb.get(name) or eb.new(name)
        b.head = head
        b.tail = tail
        b.roll = roll
        parent_b = eb.get(parent_name)
        if parent_b is not None:
            b.parent = parent_b
            b.use_connect = use_connect
        return b

    # Remove legacy VRoid J_Opt_* & J_Sec_* bust/skirt bones
    for bn in [b.name for b in eb if b.name.startswith("J_Opt_") or b.name.startswith("J_Sec_")]:
        eb.remove(eb[bn])

    # ForearmTwist sibling of Hand under LowerArm (zero dependency cycle!)
    for side in ("Left", "Right"):
        la = eb.get(f"{side}LowerArm")
        hd = eb.get(f"{side}Hand")
        if la and hd:
            hd.parent = la
            hd.use_connect = False
            mid = la.head.lerp(hd.head, 0.48)
            _ensure_bone(
                f"{side}ForearmTwist",
                mid,
                hd.head.copy(),
                f"{side}LowerArm",
                roll=la.roll,
                use_connect=False,
            )

    # Measure actual Hunyuan CatEars, Ahoge, Hair, CatTail geometry to place secondary bones accurately!
    ears_obj = bpy.data.objects.get("CatEars")
    ahoge_obj = bpy.data.objects.get("Ahoge")
    tail_obj = bpy.data.objects.get("CatTail")

    # Cat Ears (under Head)
    ear_base_z = lm.face_max.z - 0.015
    ear_tip_z = 1.515
    if ears_obj is not None and len(ears_obj.data.vertices):
        ezs = [v.co.z for v in ears_obj.data.vertices]
        ear_base_z = min(ezs) + 0.012
        ear_tip_z = max(ezs) - 0.005
    for side_lbl, sx in (("Left", 1.0), ("Right", -1.0)):
        p_root = Vector((sx * 0.068, lm.head.y - 0.005, ear_base_z))
        p_mid = Vector((sx * 0.104, lm.head.y - 0.006, 0.5 * (ear_base_z + ear_tip_z)))
        p_tip = Vector((sx * 0.138, lm.head.y - 0.002, ear_tip_z))
        _ensure_bone(f"{side_lbl}CatEar_Base", p_root, p_mid, "Head")
        _ensure_bone(f"{side_lbl}CatEar_Tip", p_mid, p_tip, f"{side_lbl}CatEar_Base", use_connect=True)

    # Ahoge (under Head)
    ah_base_z = lm.face_max.z + 0.030
    ah_tip_z = 1.538
    if ahoge_obj is not None and len(ahoge_obj.data.vertices):
        azs = [v.co.z for v in ahoge_obj.data.vertices]
        ah_base_z = min(azs)
        ah_tip_z = max(azs)
    _ensure_bone(
        "Ahoge_01",
        Vector((0.0, lm.head.y - 0.008, ah_base_z)),
        Vector((-0.015, lm.head.y - 0.010, 0.5 * (ah_base_z + ah_tip_z))),
        "Head",
    )
    _ensure_bone(
        "Ahoge_02",
        Vector((-0.015, lm.head.y - 0.010, 0.5 * (ah_base_z + ah_tip_z))),
        Vector((0.016, lm.head.y - 0.006, ah_tip_z)),
        "Ahoge_01",
        use_connect=True,
    )

    # Twin Coiled Hair Buns (under Head)
    for lbl, sx in (("L", 1.0), ("R", -1.0)):
        bc = Vector((sx * 0.125, lm.head.y + 0.015, lm.face_max.z - 0.018))
        _ensure_bone(f"HairBun_{lbl}", bc, bc + Vector((sx * 0.042, 0.0, 0.008)), "Head")

    # CatTail_01..04 (following the actual cleaned Hunyuan single CatTail curve!)
    if tail_obj is not None and len(tail_obj.data.vertices) > 10:
        t_verts = [v.co for v in tail_obj.data.vertices]
        # Order along arc: root is minimum Y / highest Z -> tip is max X
        t_verts_sorted = sorted(t_verts, key=lambda p: (p.y * 0.7 + p.x * 1.1 - p.z * 0.5))
        n = len(t_verts_sorted)
        tail_pts = []
        for k in range(5):
            i0 = int(max(0, (k / 4.0 - 0.05) * n))
            i1 = int(min(n, (k / 4.0 + 0.05) * n))
            if i1 <= i0:
                i1 = min(n, i0 + 1)
            seg = t_verts_sorted[i0:i1]
            tail_pts.append(sum(seg, Vector((0.0, 0.0, 0.0))) / len(seg))
    else:
        tr = Vector((0.0, lm.hips.y + 0.072, lm.hips.z - 0.010))
        tail_pts = [
            tr,
            tr + Vector((0.035, 0.095, -0.095)),
            tr + Vector((0.110, 0.195, -0.220)),
            tr + Vector((0.215, 0.255, -0.340)),
            tr + Vector((0.315, 0.240, -0.310)),
        ]
    for ti in range(4):
        parent_n = "Hips" if ti == 0 else f"CatTail_0{ti}"
        p0, p1 = tail_pts[ti], tail_pts[ti + 1]
        if (p1 - p0).length < 0.02:
            p1 = p0 + Vector((0.04, 0.04, -0.04))
        _ensure_bone(f"CatTail_0{ti + 1}", p0, p1, parent_n, use_connect=(ti > 0))

    # Skirt Swing Chains (6 radial chains under Hips for Skirt_WeightProxy)
    z_sk_top = lm.skirt_waist_z + 0.008
    z_sk_mid = 0.5 * (lm.skirt_waist_z + lm.skirt_hem_z)
    z_sk_bot = lm.skirt_hem_z - 0.020
    skirt_sectors = (
        ("Skirt_Front_L", -60.0),
        ("Skirt_Front_R", -120.0),
        ("Skirt_Side_L", 0.0),
        ("Skirt_Side_R", 180.0),
        ("Skirt_Back_L", 60.0),
        ("Skirt_Back_R", 120.0),
    )
    for sk_name, ang_deg in skirt_sectors:
        ang = math.radians(ang_deg)
        p0 = Vector((math.cos(ang) * 0.110, lm.hips.y + math.sin(ang) * 0.095, z_sk_top))
        p1 = Vector((math.cos(ang) * 0.185, lm.hips.y + math.sin(ang) * 0.155, z_sk_mid))
        p2 = Vector((math.cos(ang) * 0.250, lm.hips.y + math.sin(ang) * 0.210, z_sk_bot))
        _ensure_bone(f"{sk_name}_01", p0, p1, "Hips")
        _ensure_bone(f"{sk_name}_02", p1, p2, f"{sk_name}_01", use_connect=True)

    # Calibrate Foot & Toes bone placement cleanly on ankle & ball-of-foot crease
    for side_lbl in ("Left", "Right"):
        ll = eb.get(f"{side_lbl}LowerLeg")
        ft = eb.get(f"{side_lbl}Foot")
        to = eb.get(f"{side_lbl}Toes")
        if ll and ft and to:
            ankle_z = max(0.082, ft.head.z)
            ll.tail = Vector((ft.head.x, ft.head.y, ankle_z))
            ft.head = Vector((ft.head.x, ft.head.y, ankle_z))
            ball_y = ft.head.y - 0.092
            ball_z = 0.022
            ft.tail = Vector((ft.head.x, ball_y, ball_z))
            to.head = Vector((ft.head.x, ball_y, ball_z))
            to.tail = Vector((ft.head.x, ball_y - 0.048, 0.016))
            ft.roll = 0.0
            to.roll = 0.0

    bpy.ops.object.mode_set(mode="OBJECT")

    # 3. Map ALL 54 VRM 1.0 humanoid bones to Unity Humanoid names
    vrm1 = arm.data.vrm_addon_extension.vrm1
    hb = vrm1.humanoid.human_bones
    for attr_name, unity_bone in VRM1_HUMANOID_TO_UNITY.items():
        prop = getattr(hb, attr_name, None)
        if prop is not None and arm.data.bones.get(unity_bone) is not None:
            prop.node.bone_name = unity_bone

    # Clean SpringBone chains & register valid secondary chains (ZERO chain for waist chains!)
    sb = arm.data.vrm_addon_extension.spring_bone1
    valid_bones = set(arm.data.bones.keys())
    for idx in range(len(sb.springs) - 1, -1, -1):
        sp = sb.springs[idx]
        sname = (sp.canonical_name if hasattr(sp, "canonical_name") else sp.name).lower()
        j_names = [j.node.bone_name for j in sp.joints]
        has_valid = len(j_names) > 0 and all(bool(jn) and jn in valid_bones for jn in j_names)
        is_drop = any(k in sname for k in ("skirt", "bust", "chain", "cat", "ahoge", "ear", "tail"))
        if not has_valid or is_drop:
            sb.springs.remove(idx)

    # Purge orphaned vertex groups across all existing meshes
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            for vg in list(obj.vertex_groups):
                if vg.name not in valid_bones:
                    obj.vertex_groups.remove(vg)

    def _add_spring_chain(title: str, bone_names: list[str], stiffness: float, drag: float, radius: float) -> None:
        sp = sb.springs.add()
        sp.name = title
        for bn in bone_names:
            if arm.data.bones.get(bn) is not None:
                j = sp.joints.add()
                j.node.bone_name = bn
                j.stiffness = stiffness
                j.drag_force = drag
                j.hit_radius = radius

    _add_spring_chain("LeftCatEar", ["LeftCatEar_Base", "LeftCatEar_Tip"], 0.65, 0.45, 0.025)
    _add_spring_chain("RightCatEar", ["RightCatEar_Base", "RightCatEar_Tip"], 0.65, 0.45, 0.025)
    _add_spring_chain("Ahoge", ["Ahoge_01", "Ahoge_02"], 0.50, 0.40, 0.015)
    _add_spring_chain("CatTail", ["CatTail_01", "CatTail_02", "CatTail_03", "CatTail_04"], 0.45, 0.42, 0.030)
    for sk_name, _ang in skirt_sectors:
        _add_spring_chain(sk_name, [f"{sk_name}_01", f"{sk_name}_02"], 0.55, 0.48, 0.035)

    # 4. PoseMode: ForearmTwist COPY_ROTATION (LOCAL Y, influence=0.45)
    bpy.ops.object.mode_set(mode="POSE")
    for side in ("Left", "Right"):
        pb = arm.pose.bones.get(f"{side}ForearmTwist")
        if pb is None:
            continue
        for c in list(pb.constraints):
            pb.constraints.remove(c)
        cns = pb.constraints.new(type="COPY_ROTATION")
        cns.name = f"{side}ForearmTwist_CopyHandY"
        cns.target = arm
        cns.subtarget = f"{side}Hand"
        cns.use_x = False
        cns.use_y = True
        cns.use_z = False
        cns.target_space = "LOCAL"
        cns.owner_space = "LOCAL"
        cns.mix_mode = "REPLACE"
        cns.influence = 0.45
    bpy.ops.object.mode_set(mode="OBJECT")


# ---------------------------------------------------------------------------
# 2. Boot Z=0.000 Calibration & Skinning (Outfit A & B)
# ---------------------------------------------------------------------------

def calibrate_boots_and_ground_z0(arm: bpy.types.Object) -> dict[str, dict[str, float]]:
    calib: dict[str, dict[str, float]] = {}
    ft_l = arm.data.bones["LeftFoot"].head_local
    to_l = arm.data.bones["LeftToes"].head_local

    for boot_name, heel_lift_deg, heel_z_offset in (
        ("OutfitA_Boots", 10.0, 0.010),
        ("OutfitB_Boots", 4.0, 0.004),
    ):
        boot = bpy.data.objects.get(boot_name)
        if boot is None:
            continue

        # Snap BOTH Left (+X) and Right (-X) boots independently to exact Z = 0.000
        zs_l = [(boot.matrix_world @ v.co).z for v in boot.data.vertices if (boot.matrix_world @ v.co).x >= 0.0]
        zs_r = [(boot.matrix_world @ v.co).z for v in boot.data.vertices if (boot.matrix_world @ v.co).x < 0.0]
        min_l = min(zs_l) if zs_l else 0.0
        min_r = min(zs_r) if zs_r else 0.0
        inv = boot.matrix_world.inverted()
        for v in boot.data.vertices:
            wp = boot.matrix_world @ v.co
            wp.z -= min_l if wp.x >= 0.0 else min_r
            v.co = inv @ wp
        boot.data.update()

        final_min_z = min((boot.matrix_world @ v.co).z for v in boot.data.vertices)

        # Smooth skinning across LowerLeg -> Foot -> Toes
        for vg in list(boot.vertex_groups):
            boot.vertex_groups.remove(vg)
        vg_ll = boot.vertex_groups.new(name="LeftLowerLeg")
        vg_rl = boot.vertex_groups.new(name="RightLowerLeg")
        vg_lf = boot.vertex_groups.new(name="LeftFoot")
        vg_rf = boot.vertex_groups.new(name="RightFoot")
        vg_lt = boot.vertex_groups.new(name="LeftToes")
        vg_rt = boot.vertex_groups.new(name="RightToes")

        for vi, v in enumerate(boot.data.vertices):
            wp = boot.matrix_world @ v.co
            is_left = wp.x >= 0.0
            vg_leg = vg_ll if is_left else vg_rl
            vg_ft = vg_lf if is_left else vg_rf
            vg_toe = vg_lt if is_left else vg_rt

            w_leg = _smoothstep(ft_l.z - 0.012, ft_l.z + 0.052, wp.z)
            w_toe = (1.0 - w_leg) * _smoothstep(to_l.y + 0.018, to_l.y - 0.025, wp.y) * (1.0 - _smoothstep(0.050, 0.092, wp.z))
            w_ft = max(0.0, 1.0 - w_leg - w_toe)
            tot = w_leg + w_ft + w_toe
            if tot < 1e-5:
                vg_ft.add([vi], 1.0, "REPLACE")
            else:
                if w_leg > 1e-4:
                    vg_leg.add([vi], w_leg / tot, "ADD")
                if w_ft > 1e-4:
                    vg_ft.add([vi], w_ft / tot, "ADD")
                if w_toe > 1e-4:
                    vg_toe.add([vi], w_toe / tot, "ADD")
        _normalize_and_limit_weights(boot, limit=4)

        calib[boot_name] = {
            "min_z": round(final_min_z, 6),
            "ankle_z": round(ft_l.z, 4),
            "toes_z": round(to_l.z, 4),
            "heel_pitch_deg": heel_lift_deg,
            "hips_z_comp": heel_z_offset,
        }

    arm["outfit_foot_calibration"] = {
        "outfit_a": calib.get("OutfitA_Boots", {}),
        "outfit_b": calib.get("OutfitB_Boots", {}),
    }
    return calib


# ---------------------------------------------------------------------------
# 3. Smooth Shoulder / UpperChest / ForearmTwist / Head / Tail / Garment Skinning
# ---------------------------------------------------------------------------

def optimize_shoulder_and_chest_weights(arm: bpy.types.Object, body: bpy.types.Object, lm: VRoidLandmarks) -> None:
    mesh = body.data
    wm = body.matrix_world
    for bn in ("UpperChest", "LeftShoulder", "RightShoulder", "LeftUpperArm", "RightUpperArm"):
        if body.vertex_groups.get(bn) is None:
            body.vertex_groups.new(name=bn)

    vg_idx = {vg.name: vg.index for vg in body.vertex_groups}
    uc_i = vg_idx["UpperChest"]
    target_names = {"UpperChest", "LeftShoulder", "RightShoulder", "LeftUpperArm", "RightUpperArm"}
    target_idxs = {vg_idx[n] for n in target_names}

    ua_l_x = abs(arm.data.bones["LeftUpperArm"].head_local.x)
    sh_z = arm.data.bones["LeftUpperArm"].head_local.z

    for vi, v in enumerate(mesh.vertices):
        wp = wm @ v.co
        if wp.z < lm.chest.z - 0.02 or wp.z > lm.neck.z + 0.03:
            continue
        cur = {g.group: g.weight for g in v.groups}
        band_sum = sum(w for gi, w in cur.items() if gi in target_idxs)
        if band_sum < 0.25:
            continue

        ax = abs(wp.x)
        side = "Left" if wp.x >= 0.0 else "Right"
        sh_i = vg_idx[f"{side}Shoulder"]
        ua_i = vg_idx[f"{side}UpperArm"]

        if ax < 0.048:
            for gi in list(cur.keys()):
                if gi in target_idxs:
                    cur[gi] = 0.0
            cur[uc_i] = band_sum
        elif ax < ua_l_x + 0.045:
            t_x = _smoothstep(0.042, ua_l_x + 0.040, ax)
            is_armpit = wp.z < (sh_z - 0.012) and ax < (ua_l_x + 0.028)
            w_uc = (1.0 - t_x) ** 1.25
            if is_armpit:
                w_uc = max(w_uc, 0.34 * (1.0 - _smoothstep(ua_l_x - 0.01, ua_l_x + 0.035, ax)))
            w_ua = (t_x ** 1.45) * (0.72 if is_armpit else 1.0)
            w_sh = max(0.0, 1.0 - w_uc - w_ua)
            tot = w_uc + w_sh + w_ua
            for gi in list(cur.keys()):
                if gi in target_idxs:
                    cur[gi] = 0.0
            cur[uc_i] = band_sum * (w_uc / tot)
            cur[sh_i] = band_sum * (w_sh / tot)
            cur[ua_i] = band_sum * (w_ua / tot)

        for gi in target_idxs:
            vg = body.vertex_groups[gi]
            val = cur.get(gi, 0.0)
            if val > 1e-4:
                vg.add([vi], val, "REPLACE")
            else:
                try:
                    vg.remove([vi])
                except RuntimeError:
                    pass

    _normalize_and_limit_weights(body, limit=4)


def split_forearm_twist_weights(arm: bpy.types.Object, obj: bpy.types.Object) -> None:
    if obj is None or obj.type != "MESH":
        return
    mesh = obj.data
    wm = obj.matrix_world

    for side in ("Left", "Right"):
        la_name = f"{side}LowerArm"
        tw_name = f"{side}ForearmTwist"
        vg_la = obj.vertex_groups.get(la_name)
        if vg_la is None:
            continue
        vg_tw = obj.vertex_groups.get(tw_name) or obj.vertex_groups.new(name=tw_name)

        la_b = arm.data.bones[la_name]
        hd_b = arm.data.bones[f"{side}Hand"]
        p0 = arm.matrix_world @ la_b.head_local
        p1 = arm.matrix_world @ hd_b.head_local
        axis = p1 - p0
        len_sq = max(1e-6, axis.length_squared)

        for vi, v in enumerate(mesh.vertices):
            w_la = 0.0
            for g in v.groups:
                if g.group == vg_la.index or g.group == vg_tw.index:
                    w_la += g.weight
            if w_la <= 1e-5:
                continue
            wp = wm @ v.co
            t = max(0.0, min(1.0, (wp - p0).dot(axis) / len_sq))
            tw_frac = _smoothstep(0.15, 0.92, t)
            new_la = w_la * (1.0 - tw_frac)
            new_tw = w_la * tw_frac
            if new_la > 1e-4:
                vg_la.add([vi], new_la, "REPLACE")
            else:
                try:
                    vg_la.remove([vi])
                except RuntimeError:
                    pass
            if new_tw > 1e-4:
                vg_tw.add([vi], new_tw, "REPLACE")
            else:
                try:
                    vg_tw.remove([vi])
                except RuntimeError:
                    pass

    _normalize_and_limit_weights(obj, limit=4)


def transfer_weights_data_transfer(src_obj: bpy.types.Object, dst_obj: bpy.types.Object) -> None:
    if src_obj is None or dst_obj is None:
        return
    for vg in list(dst_obj.vertex_groups):
        dst_obj.vertex_groups.remove(vg)
    for sg in src_obj.vertex_groups:
        dst_obj.vertex_groups.new(name=sg.name)

    bpy.context.view_layer.objects.active = dst_obj
    mod = dst_obj.modifiers.new(name="WeightTransfer", type="DATA_TRANSFER")
    mod.object = src_obj
    mod.use_vert_data = True
    mod.data_types_verts = {"VGROUP_WEIGHTS"}
    mod.vert_mapping = "POLYINTERP_NEAREST"
    mod.layers_vgroup_select_src = "ALL"
    mod.layers_vgroup_select_dst = "NAME"

    try:
        bpy.ops.object.modifier_move_to_index(modifier=mod.name, index=0)
    except Exception:
        pass
    try:
        bpy.ops.object.datalayout_transfer(modifier=mod.name)
    except Exception:
        pass
    bpy.ops.object.modifier_apply(modifier=mod.name)
    _normalize_and_limit_weights(dst_obj, limit=4)


def skin_rigid_head_and_secondary_parts(arm: bpy.types.Object, lm: VRoidLandmarks) -> None:
    """Skin Hair (Head + HairBun_L/R + subtle Chest follow on very long back tips),
    Ahoge (Ahoge_01/02), CatEars (Left/RightCatEar_Base/Tip), Hairpin_Chain (Head),
    CatTail (CatTail_01..04), Accessory_Glasses (Head), Accessory_HoloUI (UpperChest).
    """
    def _rigid(obj_name: str, bone_name: str) -> None:
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            return
        for vg in list(obj.vertex_groups):
            obj.vertex_groups.remove(vg)
        vg = obj.vertex_groups.new(name=bone_name)
        vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")

    _rigid("Hairpin_Chain", "Head")
    _rigid("Accessory_Glasses", "Head")
    _rigid("Accessory_HoloUI", "UpperChest")

    # Hair: Head + subtle HairBun_L/R + smooth UpperChest/Chest follow on lower back hair tips (below neck)
    hair = bpy.data.objects.get("Hair")
    if hair is not None:
        for vg in list(hair.vertex_groups):
            hair.vertex_groups.remove(vg)
        vg_hd = hair.vertex_groups.new(name="Head")
        vg_bl = hair.vertex_groups.new(name="HairBun_L")
        vg_br = hair.vertex_groups.new(name="HairBun_R")
        vg_uc = hair.vertex_groups.new(name="UpperChest")
        bun_l = arm.data.bones["HairBun_L"].head_local
        bun_r = arm.data.bones["HairBun_R"].head_local
        for vi, v in enumerate(hair.data.vertices):
            p = v.co
            dl = (p - bun_l).length
            dr = (p - bun_r).length
            if dl < 0.058:
                wb = 0.65 * (1.0 - _smoothstep(0.015, 0.058, dl))
                vg_bl.add([vi], wb, "ADD")
                vg_hd.add([vi], 1.0 - wb, "ADD")
            elif dr < 0.058:
                wb = 0.65 * (1.0 - _smoothstep(0.015, 0.058, dr))
                vg_br.add([vi], wb, "ADD")
                vg_hd.add([vi], 1.0 - wb, "ADD")
            elif p.z < lm.neck.z - 0.04 and p.y > 0.02:
                # Subtle torso follow on very long wavy hair ends so they don't stiffly jab forward on head tilt
                w_uc = 0.35 * _smoothstep(lm.neck.z - 0.04, lm.chest.z - 0.05, p.z)
                vg_uc.add([vi], w_uc, "ADD")
                vg_hd.add([vi], 1.0 - w_uc, "ADD")
            else:
                vg_hd.add([vi], 1.0, "REPLACE")
        _normalize_and_limit_weights(hair, limit=4)

    # Ahoge -> Head / Ahoge_01 / Ahoge_02
    ahoge = bpy.data.objects.get("Ahoge")
    if ahoge is not None and len(ahoge.data.vertices):
        for vg in list(ahoge.vertex_groups):
            ahoge.vertex_groups.remove(vg)
        vg_h = ahoge.vertex_groups.new(name="Head")
        vg_1 = ahoge.vertex_groups.new(name="Ahoge_01")
        vg_2 = ahoge.vertex_groups.new(name="Ahoge_02")
        zs = [v.co.z for v in ahoge.data.vertices]
        z0, z1 = min(zs), max(zs)
        span = max(0.01, z1 - z0)
        for vi, v in enumerate(ahoge.data.vertices):
            t = (v.co.z - z0) / span
            if t < 0.18:
                w1 = _smoothstep(0.0, 0.18, t)
                vg_h.add([vi], 1.0 - w1, "ADD")
                if w1 > 1e-4:
                    vg_1.add([vi], w1, "ADD")
            else:
                w2 = _smoothstep(0.35, 0.85, t)
                vg_1.add([vi], 1.0 - w2, "ADD")
                if w2 > 1e-4:
                    vg_2.add([vi], w2, "ADD")
        _normalize_and_limit_weights(ahoge, limit=4)

    # CatEars -> Head / LeftCatEar_Base/Tip & RightCatEar_Base/Tip
    ears = bpy.data.objects.get("CatEars")
    if ears is not None and len(ears.data.vertices):
        for vg in list(ears.vertex_groups):
            ears.vertex_groups.remove(vg)
        vg_h = ears.vertex_groups.new(name="Head")
        vg_lb = ears.vertex_groups.new(name="LeftCatEar_Base")
        vg_lt = ears.vertex_groups.new(name="LeftCatEar_Tip")
        vg_rb = ears.vertex_groups.new(name="RightCatEar_Base")
        vg_rt = ears.vertex_groups.new(name="RightCatEar_Tip")
        zs = [v.co.z for v in ears.data.vertices]
        z0, z1 = min(zs), max(zs)
        span = max(0.01, z1 - z0)
        for vi, v in enumerate(ears.data.vertices):
            t = (v.co.z - z0) / span
            is_l = v.co.x >= 0.0
            vb = vg_lb if is_l else vg_rb
            vt = vg_lt if is_l else vg_rt
            wh = 1.0 - _smoothstep(0.0, 0.22, t)
            wt = _smoothstep(0.45, 0.90, t) * (1.0 - wh)
            wb = max(0.0, 1.0 - wh - wt)
            if wh > 1e-4:
                vg_h.add([vi], wh, "ADD")
            if wb > 1e-4:
                vb.add([vi], wb, "ADD")
            if wt > 1e-4:
                vt.add([vi], wt, "ADD")
        _normalize_and_limit_weights(ears, limit=4)

    # CatTail -> Hips / CatTail_01..04 (smooth nearest-segment projection along bone chain)
    tail = bpy.data.objects.get("CatTail")
    if tail is not None and len(tail.data.vertices):
        for vg in list(tail.vertex_groups):
            tail.vertex_groups.remove(vg)
        chain_names = ["Hips", "CatTail_01", "CatTail_02", "CatTail_03", "CatTail_04"]
        vgs = [tail.vertex_groups.new(name=n) for n in chain_names]
        # Sample bone chain midpoints for smooth arc-parameter mapping
        pts = [arm.data.bones["CatTail_01"].head_local] + [
            arm.data.bones[f"CatTail_0{i}"].tail_local for i in range(1, 5)
        ]
        for vi, v in enumerate(tail.data.vertices):
            p = v.co
            best_s = 0.0
            best_d = 1e9
            for seg_i in range(4):
                a, b = pts[seg_i], pts[seg_i + 1]
                ab = b - a
                l2 = max(1e-6, ab.length_squared)
                u = max(0.0, min(1.0, (p - a).dot(ab) / l2))
                proj = a + ab * u
                d = (p - proj).length
                if d < best_d:
                    best_d = d
                    best_s = seg_i + u  # in [0, 4]
            # Gaussian/tent blend across [Hips, CatTail_01..04]
            # s=0 -> 60% Hips + 40% Tail01; s=1 -> Tail01/02; ...; s=4 -> Tail04
            w_all = [0.0] * 5
            if best_s < 0.35:
                f = _smoothstep(0.0, 0.35, best_s)
                w_all[0] = 0.65 * (1.0 - f)
                w_all[1] = 1.0 - w_all[0]
            else:
                idx = min(3, int(best_s))
                frac = best_s - idx
                w_all[idx + 1] = 1.0 - frac * 0.5
                if idx + 2 < 5:
                    w_all[idx + 2] = frac * 0.5
                else:
                    w_all[4] = 1.0
            tot = sum(w_all)
            for k, w in enumerate(w_all):
                if w > 1e-4:
                    vgs[k].add([vi], w / tot, "ADD")
        _normalize_and_limit_weights(tail, limit=4)


def skin_upper_garments_and_arms(arm: bpy.types.Object, body: bpy.types.Object, lm: VRoidLandmarks) -> None:
    """Skin OutfitA_Top_Collar, OutfitA_Sleeves, OutfitB_Jacket_Top, OutfitB_Gloves,
    OutfitA_Garter, OutfitB_Garter cleanly with smooth shoulder/collar stability and 45% ForearmTwist.
    """
    # 1. OutfitA_Top_Collar: transfer from Body then lock collar & chest keyhole brooch rigidly to UpperChest/Neck
    top_a = bpy.data.objects.get("OutfitA_Top_Collar")
    if top_a is not None:
        transfer_weights_data_transfer(body, top_a)
        vg_uc = top_a.vertex_groups.get("UpperChest") or top_a.vertex_groups.new(name="UpperChest")
        vg_ch = top_a.vertex_groups.get("Chest") or top_a.vertex_groups.new(name="Chest")
        vg_nk = top_a.vertex_groups.get("Neck") or top_a.vertex_groups.new(name="Neck")
        arm_g = {
            top_a.vertex_groups[n].index
            for n in ("LeftShoulder", "RightShoulder", "LeftUpperArm", "RightUpperArm")
            if n in top_a.vertex_groups
        }
        for vi, v in enumerate(top_a.data.vertices):
            p = v.co
            if abs(p.x) < 0.088 and p.z >= lm.chest.z - 0.02:
                for g in list(v.groups):
                    if g.group in arm_g or g.group not in (vg_uc.index, vg_ch.index, vg_nk.index):
                        try:
                            top_a.vertex_groups[g.group].remove([vi])
                        except RuntimeError:
                            pass
                w_nk = _smoothstep(lm.neck.z - 0.006, lm.neck.z + 0.026, p.z)
                w_ch = 1.0 - _smoothstep(lm.chest.z - 0.015, lm.upper_chest.z + 0.012, p.z)
                w_uc = max(0.0, 1.0 - w_nk - w_ch)
                tot = max(1e-5, w_nk + w_ch + w_uc)
                if w_ch > 1e-4:
                    vg_ch.add([vi], w_ch / tot, "REPLACE")
                if w_uc > 1e-4:
                    vg_uc.add([vi], w_uc / tot, "ADD")
                if w_nk > 1e-4:
                    vg_nk.add([vi], w_nk / tot, "ADD")
        _normalize_and_limit_weights(top_a, limit=4)

    # 2. OutfitA_Sleeves & OutfitB_Gloves: pure arm-chain weights (UpperArm -> LowerArm -> ForearmTwist -> Hand)
    for obj_name in ("OutfitA_Sleeves", "OutfitB_Gloves"):
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            continue
        for vg in list(obj.vertex_groups):
            obj.vertex_groups.remove(vg)
        vgs = {
            bn: obj.vertex_groups.new(name=bn)
            for bn in (
                "LeftUpperArm", "LeftLowerArm", "LeftForearmTwist", "LeftHand",
                "RightUpperArm", "RightLowerArm", "RightForearmTwist", "RightHand",
            )
        }
        for vi, v in enumerate(obj.data.vertices):
            p = v.co
            side = "Left" if p.x >= 0.0 else "Right"
            ua_p = arm.data.bones[f"{side}UpperArm"].head_local
            la_p = arm.data.bones[f"{side}LowerArm"].head_local
            hd_p = arm.data.bones[f"{side}Hand"].head_local
            ax_u = la_p - ua_p
            t_u = (p - ua_p).dot(ax_u) / max(1e-6, ax_u.length_squared)
            if t_u < 0.88:
                w_la = _smoothstep(0.68, 0.94, t_u)
                vgs[f"{side}UpperArm"].add([vi], 1.0 - w_la, "REPLACE")
                if w_la > 1e-4:
                    vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
            else:
                ax_f = hd_p - la_p
                t_f = max(0.0, min(1.15, (p - la_p).dot(ax_f) / max(1e-6, ax_f.length_squared)))
                w_ua = max(0.0, 1.0 - _smoothstep(-0.08, 0.14, t_f))
                w_hd = _smoothstep(0.88, 1.04, t_f) if obj_name == "OutfitB_Gloves" else 0.0
                w_rem = max(0.0, 1.0 - w_ua - w_hd)
                w_tw = w_rem * _smoothstep(0.15, 0.92, min(1.0, t_f))
                w_la = w_rem - w_tw
                if w_ua > 1e-4:
                    vgs[f"{side}UpperArm"].add([vi], w_ua, "ADD")
                if w_la > 1e-4:
                    vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
                if w_tw > 1e-4:
                    vgs[f"{side}ForearmTwist"].add([vi], w_tw, "ADD")
                if w_hd > 1e-4:
                    vgs[f"{side}Hand"].add([vi], w_hd, "ADD")
        _normalize_and_limit_weights(obj, limit=4)

    # 3. OutfitB_Jacket_Top: lock torso/lapels/side-panels below real underarm crease strictly to Chest/UpperChest!
    jkt = bpy.data.objects.get("OutfitB_Jacket_Top")
    if jkt is not None:
        for vg in list(jkt.vertex_groups):
            jkt.vertex_groups.remove(vg)
        j_vgs = {
            bn: jkt.vertex_groups.new(name=bn)
            for bn in (
                "Spine", "Chest", "UpperChest", "Neck",
                "LeftShoulder", "LeftUpperArm", "LeftLowerArm", "LeftForearmTwist",
                "RightShoulder", "RightUpperArm", "RightLowerArm", "RightForearmTwist",
            )
        }
        sh_x = abs(lm.upper_arm_l.x)
        sh_y = lm.upper_arm_l.y
        sh_z = lm.upper_arm_l.z
        for vi, v in enumerate(jkt.data.vertices):
            p = v.co
            ax = abs(p.x)
            side = "Left" if p.x >= 0.0 else "Right"
            ua_p = arm.data.bones[f"{side}UpperArm"].head_local
            la_p = arm.data.bones[f"{side}LowerArm"].head_local
            hd_p = arm.data.bones[f"{side}Hand"].head_local

            # Strict torso/lapel/collar/inner-top/side-panel lock (ZERO bat-wing pull when arms raise +135°!):
            # Real sleeve tube is centered at Z=sh_z (1.120) with radius ~0.046 -> underarm crease at Z=sh_z-0.044!
            is_strict_torso = (
                (ax < sh_x + 0.002)
                or (p.z < sh_z - 0.044 and ax < sh_x + 0.068)
                or (p.y < sh_y - 0.056 and ax < sh_x + 0.045)
            )
            if is_strict_torso:
                w_nk = _smoothstep(lm.neck.z - 0.008, lm.neck.z + 0.025, p.z)
                w_ch = 1.0 - _smoothstep(lm.chest.z - 0.020, lm.upper_chest.z + 0.015, p.z)
                w_uc = max(0.0, 1.0 - w_nk - w_ch)
                tot = max(1e-5, w_nk + w_ch + w_uc)
                if w_ch > 1e-4:
                    j_vgs["Chest"].add([vi], w_ch / tot, "ADD")
                if w_uc > 1e-4:
                    j_vgs["UpperChest"].add([vi], w_uc / tot, "ADD")
                if w_nk > 1e-4:
                    j_vgs["Neck"].add([vi], w_nk / tot, "ADD")
            elif ax < sh_x + 0.048:
                # Smooth armhole ring strictly around the shoulder/armpit crease
                t_x = _smoothstep(sh_x + 0.002, sh_x + 0.048, ax)
                t_z = _smoothstep(sh_z - 0.052, sh_z - 0.012, p.z)
                t = t_x * (0.25 + 0.75 * t_z)
                w_uc = (1.0 - t) ** 1.25
                w_ua = t ** 1.35
                w_sh = max(0.0, 1.0 - w_uc - w_ua)
                tot = w_uc + w_sh + w_ua
                if w_uc > 1e-4:
                    j_vgs["UpperChest"].add([vi], w_uc / tot, "ADD")
                if w_sh > 1e-4:
                    j_vgs[f"{side}Shoulder"].add([vi], w_sh / tot, "ADD")
                if w_ua > 1e-4:
                    j_vgs[f"{side}UpperArm"].add([vi], w_ua / tot, "ADD")
            else:
                # Sleeve tube along UpperArm -> LowerArm -> ForearmTwist
                ax_u = la_p - ua_p
                t_u = (p - ua_p).dot(ax_u) / max(1e-6, ax_u.length_squared)
                if t_u < 0.88:
                    w_la = _smoothstep(0.68, 0.94, t_u)
                    j_vgs[f"{side}UpperArm"].add([vi], 1.0 - w_la, "REPLACE")
                    if w_la > 1e-4:
                        j_vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
                else:
                    ax_f = hd_p - la_p
                    t_f = max(0.0, min(1.0, (p - la_p).dot(ax_f) / max(1e-6, ax_f.length_squared)))
                    w_ua = max(0.0, 1.0 - _smoothstep(-0.08, 0.14, t_f))
                    w_rem = 1.0 - w_ua
                    w_tw = w_rem * _smoothstep(0.15, 0.92, t_f)
                    w_la = w_rem - w_tw
                    if w_ua > 1e-4:
                        j_vgs[f"{side}UpperArm"].add([vi], w_ua, "ADD")
                    if w_la > 1e-4:
                        j_vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
                    if w_tw > 1e-4:
                        j_vgs[f"{side}ForearmTwist"].add([vi], w_tw, "ADD")
        _normalize_and_limit_weights(jkt, limit=4)

    # 4. Garters -> UpperLeg (Left / Right)
    for g_name in ("OutfitA_Garter", "OutfitB_Garter"):
        g_obj = bpy.data.objects.get(g_name)
        if g_obj is None:
            continue
        for vg in list(g_obj.vertex_groups):
            g_obj.vertex_groups.remove(vg)
        vg_l = g_obj.vertex_groups.new(name="LeftUpperLeg")
        vg_r = g_obj.vertex_groups.new(name="RightUpperLeg")
        for vi, v in enumerate(g_obj.data.vertices):
            (vg_l if v.co.x >= 0.0 else vg_r).add([vi], 1.0, "REPLACE")


# ---------------------------------------------------------------------------
# 4. Skirt_WeightProxy + Data Transfer (POLYINTERP_NEAREST)
# ---------------------------------------------------------------------------

def assign_skirt_proxy_weights_and_transfer(
    skirt_proxy: bpy.types.Object,
    lm: VRoidLandmarks,
    target_names: list[str],
) -> None:
    for vg in list(skirt_proxy.vertex_groups):
        skirt_proxy.vertex_groups.remove(vg)

    vg_hips = skirt_proxy.vertex_groups.new(name="Hips")
    vg_ul = skirt_proxy.vertex_groups.new(name="LeftUpperLeg")
    vg_ur = skirt_proxy.vertex_groups.new(name="RightUpperLeg")
    sector_angles = (
        ("Skirt_Front_L", -60.0),
        ("Skirt_Front_R", -120.0),
        ("Skirt_Side_L", 0.0),
        ("Skirt_Side_R", 180.0),
        ("Skirt_Back_L", 60.0),
        ("Skirt_Back_R", 120.0),
    )
    sector_vgs = {
        name: (
            skirt_proxy.vertex_groups.new(name=f"{name}_01"),
            skirt_proxy.vertex_groups.new(name=f"{name}_02"),
        )
        for name, _ in sector_angles
    }

    zs = [v.co.z for v in skirt_proxy.data.vertices]
    z_top = max(zs)
    z_bot = min(zs)
    z_span = max(0.01, z_top - z_bot)
    cx = sum(v.co.x for v in skirt_proxy.data.vertices) / len(skirt_proxy.data.vertices)
    cy = sum(v.co.y for v in skirt_proxy.data.vertices) / len(skirt_proxy.data.vertices)

    hip_pivot_z = 0.5 * (lm.upper_leg_l.z + lm.upper_leg_r.z)
    # STRICTLY BELOW HIP PIVOT & MONOTONIC DRAPE RULE:
    # 1. Waistband + Outfit A belt-hugging waist chains (above hip_pivot_z): 100% Hips, 0% UpperLeg.
    # 2. Below hip_pivot_z: smooth monotonic UpperLeg ramp (~0.36 upper-mid -> 0.65 ceiling at hem)
    #    so flared front hem (already ~55° forward of vertical) rotates ~46° cleanly ON TOP OF the
    #    +74° lifted thigh with ZERO thigh poke-through AND ZERO upside-down hem inversion!
    tv_hip = max(0.10, min(0.55, (z_top - (hip_pivot_z - 0.004)) / z_span))
    tv_mid = min(0.95, tv_hip + 0.45)

    for vi, v in enumerate(skirt_proxy.data.vertices):
        tv = max(0.0, min(1.0, (z_top - v.co.z) / z_span))
        ang = math.atan2(v.co.y - cy, v.co.x - cx)

        # Waistband & belt-hugging waist chains locked strictly to Hips down to hip_pivot_z
        w_hips = 1.0 - _smoothstep(max(0.10, tv_hip - 0.02), min(0.68, tv_hip + 0.24), tv)
        w_swing_total = 1.0 - w_hips

        # Strictly below hip_pivot_z: monotonic front + front-outer thigh-follow capped cleanly at ~0.66
        front_raw = max(0.0, (-math.sin(ang) + 0.22) / 1.22)
        front_factor = front_raw ** 0.55
        leg_ramp = _smoothstep(tv_hip, tv_mid, tv)
        w_leg_tot = w_swing_total * 0.66 * front_factor * leg_ramp
        w_sk_tot = max(0.0, w_swing_total - w_leg_tot)

        dx_norm = max(-1.0, min(1.0, (v.co.x - cx) / 0.028))
        frac_l = 0.5 + 0.5 * math.sin(dx_norm * (math.pi * 0.5))
        w_ul = w_leg_tot * frac_l
        w_ur = w_leg_tot * (1.0 - frac_l)

        sec_weights: dict[str, float] = {}
        sec_sum = 0.0
        for name, deg in sector_angles:
            d_ang = math.atan2(math.sin(ang - math.radians(deg)), math.cos(ang - math.radians(deg)))
            val = max(0.0, math.cos(d_ang * 1.15)) ** 2
            sec_weights[name] = val
            sec_sum += val
        if sec_sum < 1e-5:
            sec_weights["Skirt_Front_L"] = 1.0
            sec_sum = 1.0

        frac_02 = _smoothstep(0.38, 0.92, tv)
        frac_01 = 1.0 - frac_02

        if w_hips > 1e-4:
            vg_hips.add([vi], w_hips, "ADD")
        if w_ul > 1e-4:
            vg_ul.add([vi], w_ul, "ADD")
        if w_ur > 1e-4:
            vg_ur.add([vi], w_ur, "ADD")
        for name, val in sec_weights.items():
            if val <= 1e-4:
                continue
            ws = w_sk_tot * (val / sec_sum)
            vg1, vg2 = sector_vgs[name]
            if ws * frac_01 > 1e-4:
                vg1.add([vi], ws * frac_01, "ADD")
            if ws * frac_02 > 1e-4:
                vg2.add([vi], ws * frac_02, "ADD")

    _normalize_and_limit_weights(skirt_proxy, limit=4)

    for tname in target_names:
        dst = bpy.data.objects.get(tname)
        if dst is not None:
            transfer_weights_data_transfer(skirt_proxy, dst)
            print(f"[Stage1v2] Data-Transferred weights from Skirt_WeightProxy -> {tname}")


# ---------------------------------------------------------------------------
# 5. Strict Stage 1 Self-Audit
# ---------------------------------------------------------------------------

def audit_stage1_v2(arm: bpy.types.Object, calib: dict[str, dict[str, float]]) -> dict[str, object]:
    # 1. Zero Step 2 shape keys
    forbidden_sk_prefixes = ("NEEKO_", "VFX_", "Ear_Airplane", "Eye_Star_Scale", "Face_Blush", "Face_Shadow")
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data.shape_keys:
            for kb in obj.data.shape_keys.key_blocks:
                if kb.name.startswith(forbidden_sk_prefixes):
                    raise RuntimeError(f"Stage 1 Gate Violation: found Step 2 shape key {kb.name!r} on {obj.name}")

    # 2. Zero unweighted vertices across EVERY rigged mesh
    total_unweighted = 0
    mesh_stats: dict[str, dict[str, int]] = {}
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.name == "Skirt_WeightProxy":
            continue
        if not any(m.type == "ARMATURE" for m in obj.modifiers):
            continue
        unweighted = 0
        for v in obj.data.vertices:
            if len(v.groups) == 0 or sum(g.weight for g in v.groups) < 1e-4:
                unweighted += 1
        total_unweighted += unweighted
        tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
        mesh_stats[obj.name] = {"verts": len(obj.data.vertices), "tris": tris, "unweighted": unweighted}
    if total_unweighted > 0:
        raise RuntimeError(f"Audit FAILED: {total_unweighted} unweighted vertices: {mesh_stats}")

    # 3. Zero orphaned vertex groups
    valid_bones = set(arm.data.bones.keys())
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            orphans = [vg.name for vg in obj.vertex_groups if vg.name not in valid_bones]
            if orphans:
                raise RuntimeError(f"Audit FAILED: orphaned vertex groups on {obj.name}: {orphans}")

    # 4. 54 valid VRM 1.0 humanoid bones
    hb = arm.data.vrm_addon_extension.vrm1.humanoid.human_bones
    valid_humanoid = 0
    for attr_name in VRM1_HUMANOID_TO_UNITY:
        prop = getattr(hb, attr_name, None)
        if prop is not None and prop.node.bone_name in valid_bones:
            valid_humanoid += 1
    if valid_humanoid != 54:
        raise RuntimeError(f"Audit FAILED: expected 54 valid VRM1 humanoid bones, got {valid_humanoid}")

    # 5. Zero invalid SpringBones & zero waist-chain SpringBones
    sb = arm.data.vrm_addon_extension.spring_bone1
    for i, sp in enumerate(sb.springs):
        if "waist" in sp.name.lower():
            raise RuntimeError(f"Audit FAILED: forbidden waist-chain SpringBone {sp.name!r}")
        if len(sp.joints) == 0 or any(not j.node.bone_name or j.node.bone_name not in valid_bones for j in sp.joints):
            raise RuntimeError(f"Audit FAILED: invalid SpringBone[{i}] {sp.name!r}")

    # 6. ForearmTwist constraints
    for side in ("Left", "Right"):
        pb = arm.pose.bones.get(f"{side}ForearmTwist")
        if pb is None:
            raise RuntimeError(f"Missing {side}ForearmTwist")
        cns = next((c for c in pb.constraints if c.type == "COPY_ROTATION"), None)
        if cns is None or abs(cns.influence - 0.45) > 1e-4 or cns.target_space != "LOCAL" or not cns.use_y:
            raise RuntimeError(f"Invalid ForearmTwist constraint on {side}ForearmTwist")

    # 7. Boot Z=0.000 ± 0.5mm
    for bn, info in calib.items():
        if abs(info["min_z"]) > 0.0005:
            raise RuntimeError(f"Audit FAILED: {bn} sole min_z={info['min_z']} exceeds ±0.5mm")

    # 8. Skirt_WeightProxy hidden
    proxy = bpy.data.objects.get("Skirt_WeightProxy")
    if proxy is None or not proxy.hide_viewport or not proxy.hide_render:
        raise RuntimeError("Audit FAILED: Skirt_WeightProxy must be hidden in viewport & render")

    # 9. Active triangle counts per outfit
    shared_tris = sum(
        v["tris"] for k, v in mesh_stats.items()
        if not k.startswith("OutfitA_") and not k.startswith("OutfitB_") and not k.startswith("Accessory_")
    )
    outfit_a_tris = shared_tris + sum(v["tris"] for k, v in mesh_stats.items() if k.startswith("OutfitA_"))
    outfit_b_tris = shared_tris + sum(
        v["tris"] for k, v in mesh_stats.items() if k.startswith("OutfitB_") or k.startswith("Accessory_")
    )

    ears = bpy.data.objects.get("CatEars")
    ahoge = bpy.data.objects.get("Ahoge")
    cat_ear_top = max((v.co.z for v in ears.data.vertices), default=0.0) if ears else 0.0
    ahoge_top = max((v.co.z for v in ahoge.data.vertices), default=0.0) if ahoge else 0.0

    summary = {
        "total_bones": len(arm.data.bones),
        "valid_vrm1_humanoid": valid_humanoid,
        "valid_springs": len(sb.springs),
        "total_unweighted": total_unweighted,
        "cat_ear_top_z": round(cat_ear_top, 4),
        "ahoge_top_z": round(ahoge_top, 4),
        "shared_tris": shared_tris,
        "outfit_a_tris": outfit_a_tris,
        "outfit_b_tris": outfit_b_tris,
        "boot_calib": calib,
        "meshes": mesh_stats,
    }
    print(f"[Stage1v2Audit] {summary}")
    return summary


# ---------------------------------------------------------------------------
# 6. High-Res Studio EEVEE Verification Renders
# ---------------------------------------------------------------------------

def _compose_horizontal_images(img_paths: list[Path], out_path: Path) -> None:
    loaded = [bpy.data.images.load(str(p), check_existing=False) for p in img_paths]
    total_w = sum(im.size[0] for im in loaded)
    h = max(im.size[1] for im in loaded)
    out_buf = [0.15, 0.17, 0.23, 1.0] * (total_w * h)

    x_off = 0
    for im in loaded:
        iw, ih = im.size
        src = list(im.pixels)
        for y in range(ih):
            dst_row = y * total_w + x_off
            src_row = y * iw
            out_buf[dst_row * 4 : (dst_row + iw) * 4] = src[src_row * 4 : (src_row + iw) * 4]
        x_off += iw

    comp = bpy.data.images.new("TempComposite", width=total_w, height=h, alpha=True)
    comp.colorspace_settings.name = "sRGB"
    comp.pixels.foreach_set(out_buf)
    comp.filepath_raw = str(out_path)
    comp.file_format = "PNG"
    comp.save()
    bpy.data.images.remove(comp)
    for im in loaded:
        bpy.data.images.remove(im)


def _setup_render_rig() -> tuple[bpy.types.Object, bpy.types.Object, bpy.types.Object]:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.image_settings.file_format = "PNG"
    # Use Standard view transform (faithful vibrant MToon anime colors & emissive neon stars,
    # zero AgX highlight washout; matches Three.js/VRM runtime rendering accurately!)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = -0.08

    world = scene.world or bpy.data.worlds.new("Stage1v2World")
    scene.world = world
    if world.node_tree:
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.14, 0.16, 0.24, 1.0)
            bg.inputs[1].default_value = 0.50

    def _light(name: str, ltype: str, loc: tuple[float, float, float], rot_deg: tuple[float, float, float], energy: float, color: tuple[float, float, float]) -> None:
        if bpy.data.objects.get(name):
            return
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ")

    _light("S1v2_Key", "SUN", (2.0, -3.0, 3.0), (46.0, 0.0, 26.0), 1.45, (1.0, 0.97, 0.96))
    _light("S1v2_Fill", "AREA", (-1.8, -1.8, 1.4), (72.0, 0.0, -45.0), 20.0, (0.90, 0.93, 1.0))
    _light("S1v2_Rim", "AREA", (0.4, 2.2, 1.8), (112.0, 0.0, 170.0), 42.0, (0.74, 0.90, 1.0))

    floor = bpy.data.objects.get("S1v2_GroundZ0")
    if floor is None:
        bpy.ops.mesh.primitive_grid_add(x_subdivisions=16, y_subdivisions=16, size=1.4, location=(0.0, 0.0, 0.0))
        floor = bpy.context.active_object
        floor.name = "S1v2_GroundZ0"
        mat_f = bpy.data.materials.new("S1v2_Ground_Mat")
        if mat_f.node_tree:
            bsdf = mat_f.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                bsdf.inputs["Base Color"].default_value = (0.28, 0.31, 0.41, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.85
        floor.data.materials.append(mat_f)

    cam_data = bpy.data.cameras.get("S1v2Cam") or bpy.data.cameras.new("S1v2Cam")
    cam_obj = bpy.data.objects.get("S1v2Cam") or bpy.data.objects.new("S1v2Cam", cam_data)
    if cam_obj.name not in scene.collection.objects:
        scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    tgt = bpy.data.objects.get("S1v2Target") or bpy.data.objects.new("S1v2Target", None)
    if tgt.name not in scene.collection.objects:
        scene.collection.objects.link(tgt)
    for c in list(cam_obj.constraints):
        cam_obj.constraints.remove(c)
    cns = cam_obj.constraints.new(type="TRACK_TO")
    cns.target = tgt
    cns.track_axis = "TRACK_NEGATIVE_Z"
    cns.up_axis = "UP_Y"
    return cam_obj, tgt, floor


def _set_active_outfit(outfit: str) -> None:
    col_a = bpy.data.collections.get("OutfitA_FullOrnate")
    col_b = bpy.data.collections.get("OutfitB_WorkHoloTech")
    if col_a:
        for obj in col_a.objects:
            obj.hide_render = (outfit != "A")
            obj.hide_viewport = (outfit != "A")
    if col_b:
        for obj in col_b.objects:
            obj.hide_render = (outfit != "B")
            obj.hide_viewport = (outfit != "B")


def _reset_pose(arm: bpy.types.Object) -> None:
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
    bpy.ops.object.mode_set(mode="OBJECT")


def render_stage1_v2_views(arm: bpy.types.Object, render_dir: Path) -> list[Path]:
    render_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = render_dir / "_stage1_v2_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    cam, tgt, floor = _setup_render_rig()
    results: list[Path] = []

    def _shoot(fname: str, outfit: str, cam_loc: tuple[float, float, float], tgt_loc: tuple[float, float, float], lens: float = 48.0) -> Path:
        _set_active_outfit(outfit)
        cam.data.lens = lens
        cam.location = cam_loc
        tgt.location = tgt_loc
        p = tmp_dir / fname
        bpy.context.scene.render.filepath = str(p)
        bpy.ops.render.render(write_still=True)
        return p

    # 1. stage1_v2_tpose_ground_z0.png: Outfit A Full + Outfit B Full + Bust Close-up A + Bust Close-up B + Boot Z=0 A + Boot Z=0 B
    _reset_pose(arm)
    bpy.context.scene.render.resolution_x = 520
    bpy.context.scene.render.resolution_y = 880
    p1 = _shoot("z0_a_full.png", "A", (0.45, -2.55, 0.80), (0.0, 0.0, 0.78), 46.0)
    p2 = _shoot("z0_b_full.png", "B", (-0.45, -2.55, 0.80), (0.0, 0.0, 0.78), 46.0)
    p3 = _shoot("z0_a_bust.png", "A", (0.12, -0.92, 1.29), (0.0, -0.02, 1.24), 56.0)
    p4 = _shoot("z0_b_bust.png", "B", (-0.12, -0.92, 1.29), (0.0, -0.02, 1.24), 56.0)
    p5 = _shoot("z0_a_boot.png", "A", (0.34, -0.58, 0.09), (0.0, 0.0, 0.055), 55.0)
    p6 = _shoot("z0_b_boot.png", "B", (-0.34, -0.58, 0.09), (0.0, 0.0, 0.055), 55.0)
    out1 = render_dir / "stage1_v2_tpose_ground_z0.png"
    _compose_horizontal_images([p1, p2, p3, p4, p5, p6], out1)
    results.append(out1)

    # 2. stage1_v2_arms_raised_twist.png (+135° arms raised + +105° wrist twist)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    for side, sgn in (("Left", 1.0), ("Right", -1.0)):
        sh = arm.pose.bones.get(f"{side}Shoulder")
        ua = arm.pose.bones.get(f"{side}UpperArm")
        la = arm.pose.bones.get(f"{side}LowerArm")
        hd = arm.pose.bones.get(f"{side}Hand")
        if sh:
            sh.rotation_mode = "XYZ"
            sh.rotation_euler = (0.0, 0.0, math.radians(16.0 * sgn))
        if ua:
            ua.rotation_mode = "XYZ"
            ua.rotation_euler = (math.radians(-10.0), 0.0, math.radians(44.0 * sgn))
        if la:
            la.rotation_mode = "XYZ"
            la.rotation_euler = (0.0, 0.0, math.radians(14.0 * sgn))
        if hd:
            hd.rotation_mode = "XYZ"
            hd.rotation_euler = (0.0, math.radians(105.0 * sgn), 0.0)
    bpy.ops.object.mode_set(mode="OBJECT")

    bpy.context.scene.render.resolution_x = 800
    bpy.context.scene.render.resolution_y = 920
    pa1 = _shoot("arms_a.png", "A", (0.24, -2.15, 1.24), (0.0, 0.0, 1.15), 44.0)
    pa2 = _shoot("arms_b.png", "B", (-0.24, -2.15, 1.24), (0.0, 0.0, 1.15), 44.0)
    out2 = render_dir / "stage1_v2_arms_raised_twist.png"
    _compose_horizontal_images([pa1, pa2], out2)
    results.append(out2)

    # 3. stage1_v2_high_leg_lift_skirt.png (true forward +74° thigh lift, -80° knee bend, relaxed arms)
    _reset_pose(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    ul = arm.pose.bones.get("LeftUpperLeg")
    ll = arm.pose.bones.get("LeftLowerLeg")
    ua_l = arm.pose.bones.get("LeftUpperArm")
    ua_r = arm.pose.bones.get("RightUpperArm")
    if ul:
        ul.rotation_mode = "XYZ"
        ul.rotation_euler = (math.radians(74.0), 0.0, math.radians(6.0))
    if ll:
        ll.rotation_mode = "XYZ"
        ll.rotation_euler = (math.radians(-80.0), 0.0, 0.0)
    if ua_l:
        ua_l.rotation_mode = "XYZ"
        ua_l.rotation_euler = (0.0, 0.0, math.radians(-48.0))
    if ua_r:
        ua_r.rotation_mode = "XYZ"
        ua_r.rotation_euler = (0.0, 0.0, math.radians(48.0))
    bpy.ops.object.mode_set(mode="OBJECT")

    bpy.context.scene.render.resolution_x = 640
    bpy.context.scene.render.resolution_y = 920
    pl1 = _shoot("leg_a.png", "A", (1.12, -1.92, 0.76), (0.02, -0.04, 0.76), 44.0)
    pl2 = _shoot("leg_b.png", "B", (1.12, -1.92, 0.76), (0.02, -0.04, 0.76), 44.0)
    pl3 = _shoot("leg_a_cu.png", "A", (0.78, -0.82, 0.68), (0.04, -0.08, 0.68), 48.0)
    pl4 = _shoot("leg_b_cu.png", "B", (0.78, -0.82, 0.68), (0.04, -0.08, 0.68), 48.0)
    out3 = render_dir / "stage1_v2_high_leg_lift_skirt.png"
    _compose_horizontal_images([pl1, pl2, pl3, pl4], out3)
    results.append(out3)

    # 4. stage1_v2_back_and_tail.png (Full Back Outfit A + Full Back Outfit B + Close-up CatTail & Rear Skirt)
    _reset_pose(arm)
    bpy.context.scene.render.resolution_x = 680
    bpy.context.scene.render.resolution_y = 920
    pb1 = _shoot("back_a.png", "A", (0.0, 2.45, 0.80), (0.0, 0.0, 0.78), 46.0)
    pb2 = _shoot("back_b.png", "B", (0.0, 2.45, 0.80), (0.0, 0.0, 0.78), 46.0)
    pb3 = _shoot("back_tail_a.png", "A", (0.24, 1.15, 0.62), (0.04, 0.10, 0.58), 50.0)
    out4 = render_dir / "stage1_v2_back_and_tail.png"
    _compose_horizontal_images([pb1, pb2, pb3], out4)
    results.append(out4)

    # 5. stage1_v2_face_and_neon_closeup.png:
    #    (1) Outfit A Front Face & Chest Star, (2) Outfit A 3/4 Face & Ear Star Hairpin,
    #    (3) Outfit B Front Face w/ Glasses & >_ Badge, (4) Outfit B 3/4 Face & Neon Skirt Hem
    _reset_pose(arm)
    bpy.context.scene.render.resolution_x = 720
    bpy.context.scene.render.resolution_y = 920
    pc1 = _shoot("cu_a_front.png", "A", (0.0, -0.78, 1.24), (0.0, -0.02, 1.21), 58.0)
    pc2 = _shoot("cu_a_34.png", "A", (0.44, -0.66, 1.31), (0.03, -0.01, 1.28), 60.0)
    pc3 = _shoot("cu_b_front.png", "B", (0.12, -0.82, 1.23), (0.05, -0.02, 1.20), 54.0)
    pc4 = _shoot("cu_b_34.png", "B", (0.64, -1.26, 1.02), (0.02, -0.02, 0.98), 46.0)
    out5 = render_dir / "stage1_v2_face_and_neon_closeup.png"
    _compose_horizontal_images([pc1, pc2, pc3, pc4], out5)
    results.append(out5)

    # Restore clean T-Pose + Outfit A active and remove temp studio rig
    _reset_pose(arm)
    _set_active_outfit("A")
    bpy.data.objects.remove(floor, do_unlink=True)
    bpy.data.objects.remove(cam, do_unlink=True)
    bpy.data.objects.remove(tgt, do_unlink=True)
    for f in tmp_dir.glob("*.png"):
        f.unlink(missing_ok=True)
    try:
        tmp_dir.rmdir()
    except OSError:
        pass
    return results


# ---------------------------------------------------------------------------
# Main Stage 1 v2 Orchestrator
# ---------------------------------------------------------------------------

def run_stage1_v2_pipeline(args: argparse.Namespace) -> None:
    _clear_scene()
    in_path = Path(args.input).resolve()
    if not in_path.exists():
        raise FileNotFoundError(f"Base VRM not found: {in_path}")

    out_blend = Path(args.output_blend).resolve()
    out_blend.parent.mkdir(parents=True, exist_ok=True)

    print(f"[Stage1v2] Importing VRoid base VRM: {in_path}")
    bpy.ops.import_scene.vrm(filepath=str(in_path))
    arm, body, face, legacy_hair = _resolve_core_objects()

    # 1. Extract, clean, decimate, shade, and fit ALL Hunyuan parts onto VRoid core
    built = extract_and_fit_hunyuan_parts(arm, body, face, legacy_hair)
    lm: VRoidLandmarks = built["landmarks"]  # type: ignore[assignment]
    skirt_proxy: bpy.types.Object = built["skirt_proxy"]  # type: ignore[assignment]

    # 2. Convert skeleton to Unity Humanoid + ForearmTwist (0.45) + Secondary Chains
    convert_to_unity_skeleton_and_add_helpers(arm, lm)

    # 3. Calibrate Outfit A & B boots strictly to Z = 0.000 & skin LowerLeg/Foot/Toes
    calib = calibrate_boots_and_ground_z0(arm)

    # 4. Smooth Shoulder/Clavicle/UpperChest weights on Body + split ForearmTwist + sync Stockings/SafetyShorts
    optimize_shoulder_and_chest_weights(arm, body, lm)
    split_forearm_twist_weights(arm, body)
    for leg_layer in ("Stockings", "SafetyShorts"):
        ll_obj = bpy.data.objects.get(leg_layer)
        if ll_obj is not None:
            transfer_weights_data_transfer(body, ll_obj)

    # 5. Skin Head/Hair/Ahoge/CatEars/Hairpin/CatTail/Glasses/HoloUI + Upper Garments & Sleeves/Gloves/Garters
    skin_rigid_head_and_secondary_parts(arm, lm)
    skin_upper_garments_and_arms(arm, body, lm)

    # 6. Skirt_WeightProxy + DATA_TRANSFER (POLYINTERP_NEAREST) across Outfit A & B skirts (including belt-hugging waist chains!)
    assign_skirt_proxy_weights_and_transfer(
        skirt_proxy,
        lm,
        ["OutfitA_Skirt", "OutfitB_Skirt"],
    )

    # 7. Strict Stage 1 Audit
    audit_stage1_v2(arm, calib)

    # 8. Purge all orphan meshes/materials/images (ensuring 0 unused preseg Attribute materials remain!) & save .blend
    for _ in range(3):
        for blk_col in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for item in list(blk_col):
                if item.users == 0:
                    blk_col.remove(item)
    _reset_pose(arm)
    _set_active_outfit("A")
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"[Stage1v2] Saved: {out_blend}")

    # 9. Render verification PNGs
    if not args.skip_renders and args.render_dir:
        renders = render_stage1_v2_views(arm, Path(args.render_dir).resolve())
        print(f"[Stage1v2] Rendered {len(renders)} views: {[str(r) for r in renders]}")


if __name__ == "__main__":
    run_stage1_v2_pipeline(_parse_args())
