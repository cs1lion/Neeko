"""Step 1 Skeleton Spec, Unity Humanoid Mapping, Weight Optimization,
Data Transfer (Skirt_WeightProxy), Ground Z=0 Calibration, Audit & Renders
for Gemini Catgirl Neeko in Blender 5.3+.

STRICT STEP 1 GATE:
- Builds Unity Humanoid skeleton + ForearmTwist (0.45) + CatEar/Ahoge/CatTail/Skirt chains
- Smooths UpperChest -> Shoulder -> UpperArm & transfers garment/boot/skirt weights
- Transfers Outfit A & B skirt/petticoat/lace/waist-chain weights from Skirt_WeightProxy
- Calibrates Outfit A block-heel & Outfit B flat work boots strictly to Z = 0.000
- Audits 0 unweighted vertices and renders 3 Step 1 verification PNGs
- STOPS BEFORE Step 2 (NO 52 ARKit / Ear_Airplane / Face_Blush shape keys created!)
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

from build_gemini_catgirl_garments import (
    BodyLandmarks,
    build_all_gemini_garments,
    measure_body_landmarks,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INPUT = REPO_ROOT / "assets" / "redesign" / "gemini_catgirl_base.vrm"
DEFAULT_BLEND = REPO_ROOT / "assets" / "redesign" / "neeko_gemini_step1.blend"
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

# VRM 1.0 humanoid attribute -> Unity bone name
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
    p = argparse.ArgumentParser(description="Step 1 Skeleton & Weight Optimization for Gemini Catgirl Neeko")
    p.add_argument("--input", default=str(DEFAULT_INPUT), help="Path to gemini_catgirl_base.vrm")
    p.add_argument("--output-blend", default=str(DEFAULT_BLEND), help="Output neeko_gemini_step1.blend path")
    p.add_argument("--render-dir", default=str(DEFAULT_RENDER_DIR), help="Directory for Step 1 renders")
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
    # Clean stray VRM import temp meshes if any
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and "BlenderVrmAddonImport" in obj.name:
            bpy.data.objects.remove(obj, do_unlink=True)

    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    if arm is None:
        raise RuntimeError("No Armature found after importing VRM.")

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    face = next((o for o in meshes if "face" in o.name.lower()), None) or next(
        (o for o in meshes if any("face" in m.name.lower() for m in o.data.materials if m)),
        None,
    )
    hair = next((o for o in meshes if o != face and "hair" in o.name.lower()), None) or next(
        (o for o in meshes if o != face and any("hair" in m.name.lower() for m in o.data.materials if m)),
        None,
    )
    body = next((o for o in meshes if o not in (face, hair) and "body" in o.name.lower()), None) or next(
        (o for o in meshes if o not in (face, hair) and any("body" in m.name.lower() for m in o.data.materials if m)),
        None,
    )
    if not all((face, hair, body)):
        raise RuntimeError(f"Could not resolve Body/Face/Hair meshes from {[m.name for m in meshes]}")

    old_face_name = face.name
    body.name = "Body"
    face.name = "Face"
    hair.name = "Hair"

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


# ---------------------------------------------------------------------------
# Step 1A: Unity Humanoid Naming + Twist + Cat/Tail/Skirt Secondary Bones
# ---------------------------------------------------------------------------

def convert_to_unity_skeleton_and_add_helpers(
    arm: bpy.types.Object,
    lm: BodyLandmarks,
) -> None:
    """Rename VRoid bones to Unity Humanoid, add ForearmTwist + CatEar/Ahoge/CatTail/Skirt chains,
    preserve valid VRM1 humanoid mappings, and configure ForearmTwist COPY_ROTATION (0.45).
    """
    # 1. Rename core humanoid bones in Armature & all mesh vertex groups
    renamed_map: dict[str, str] = {}
    for old_name, new_name in VROID_TO_UNITY.items():
        bone = arm.data.bones.get(old_name)
        if bone is not None and arm.data.bones.get(new_name) is None:
            bone.name = new_name
            renamed_map[old_name] = new_name

    # Rename VRoid J_Sec hair chains cleanly while dropping legacy VRoid skirt/bust chains
    hair_idx = 1
    for bone in list(arm.data.bones):
        if bone.name.startswith("J_Sec_"):
            if "hair" in bone.name.lower():
                new_h = f"HairChain_{hair_idx:02d}"
                hair_idx += 1
                renamed_map[bone.name] = new_h
                bone.name = new_h

    # Sync vertex group names across all existing meshes
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            for old_n, new_n in renamed_map.items():
                vg = obj.vertex_groups.get(old_n)
                if vg is not None and obj.vertex_groups.get(new_n) is None:
                    vg.name = new_n

    # 2. EditMode: Insert ForearmTwist, Secondary CatEar/Ahoge/HairBun/CatTail/Skirt chains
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

    # Remove legacy VRoid J_Opt_* cat-ear / cat-tail bones (replaced by articulated Left/RightCatEar & CatTail_01..04)
    opt_bones = [b.name for b in eb if b.name.startswith("J_Opt_")]
    for obn in opt_bones:
        eb.remove(eb[obn])

    # Ensure Hand stays parented to LowerArm (NOT ForearmTwist) so COPY_ROTATION has zero cycle!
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

    # Cat Ears & EarCuff (under Head)
    ear_base_z = lm.head_top_z - 0.032
    ear_tip_z = max(lm.head_top_z + 0.088, 1.515)
    for side_lbl, sx in (("Left", 1.0), ("Right", -1.0)):
        p_root = Vector((sx * 0.068, lm.head.y - 0.005, ear_base_z))
        p_mid = Vector((sx * 0.104, lm.head.y - 0.006, 0.5 * (ear_base_z + ear_tip_z) + 0.006))
        p_tip = Vector((sx * 0.132, lm.head.y - 0.002, ear_tip_z))
        _ensure_bone(f"{side_lbl}CatEar_Base", p_root, p_mid, "Head")
        _ensure_bone(f"{side_lbl}CatEar_Tip", p_mid, p_tip, f"{side_lbl}CatEar_Base", use_connect=True)

    _ensure_bone(
        "EarCuff_01",
        Vector((0.104, lm.head.y - 0.014, ear_base_z + 0.026)),
        Vector((0.118, lm.head.y - 0.018, ear_base_z + 0.010)),
        "LeftCatEar_Base",
    )

    # Ahoge (under Head)
    _ensure_bone(
        "Ahoge_01",
        Vector((0.0, lm.head.y - 0.004, lm.head_top_z - 0.004)),
        Vector((-0.022, lm.head.y - 0.006, lm.head_top_z + 0.065)),
        "Head",
    )
    _ensure_bone(
        "Ahoge_02",
        Vector((-0.022, lm.head.y - 0.006, lm.head_top_z + 0.065)),
        Vector((0.018, lm.head.y + 0.002, lm.head_top_z + 0.115)),
        "Ahoge_01",
        use_connect=True,
    )

    # Twin Coiled Hair Buns (under Head)
    for lbl, sx in (("L", 1.0), ("R", -1.0)):
        bc = Vector((sx * (lm.ear_side_x + 0.022), lm.head.y + 0.010, lm.head_top_z - 0.048))
        _ensure_bone(f"HairBun_{lbl}", bc, bc + Vector((sx * 0.036, 0.0, 0.012)), "Head")

    # Gradient Cat Tail (4 segments under Hips)
    tail_root = Vector((0.0, lm.hips.y + 0.072, lm.hips.z - 0.010))
    tail_pts = [
        tail_root,
        tail_root + Vector((0.035, 0.090, -0.075)),
        tail_root + Vector((0.115, 0.165, -0.195)),
        tail_root + Vector((0.205, 0.215, -0.355)),
        tail_root + Vector((0.285, 0.130, -0.345)),
    ]
    for ti in range(4):
        parent_n = "Hips" if ti == 0 else f"CatTail_0{ti}"
        _ensure_bone(f"CatTail_0{ti + 1}", tail_pts[ti], tail_pts[ti + 1], parent_n, use_connect=(ti > 0))

    # Skirt Swing Chains (6 radial chains under Hips for Skirt_WeightProxy)
    z_sk_top = lm.skirt_waist_z + 0.006
    z_sk_mid = 0.5 * (lm.skirt_waist_z + lm.skirt_hem_z)
    z_sk_bot = lm.skirt_hem_z - 0.015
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
        p0 = Vector((math.cos(ang) * 0.105, lm.hips.y + math.sin(ang) * 0.090, z_sk_top))
        p1 = Vector((math.cos(ang) * 0.175, lm.hips.y + math.sin(ang) * 0.150, z_sk_mid))
        p2 = Vector((math.cos(ang) * 0.235, lm.hips.y + math.sin(ang) * 0.200, z_sk_bot))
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

    # 3. Ensure VRM 1.0 humanoid mapping points to Unity Humanoid names
    vrm1 = arm.data.vrm_addon_extension.vrm1
    hb = vrm1.humanoid.human_bones
    for attr_name, unity_bone in VRM1_HUMANOID_TO_UNITY.items():
        prop = getattr(hb, attr_name, None)
        if prop is not None and arm.data.bones.get(unity_bone) is not None:
            prop.node.bone_name = unity_bone

    # Clean up VRM1 SpringBone chains in reverse index order:
    # keep ONLY valid HairChain_* springs; remove empty/invalid/J_Opt_*/Bust/Skirt/Cat/Ahoge springs
    # and NEVER register any SpringBone chain for OutfitA_WaistChains!
    sb = arm.data.vrm_addon_extension.spring_bone1
    valid_bones = set(arm.data.bones.keys())
    for idx in range(len(sb.springs) - 1, -1, -1):
        sp = sb.springs[idx]
        sname = (sp.canonical_name if hasattr(sp, "canonical_name") else sp.name).lower()
        j_names = [j.node.bone_name for j in sp.joints]
        has_valid_joints = len(j_names) > 0 and all(bool(jn) and jn in valid_bones for jn in j_names)
        is_drop = any(k in sname for k in ("skirt", "bust", "chain", "cat", "ahoge", "ear", "tail"))
        if not has_valid_joints or is_drop:
            sb.springs.remove(idx)

    # Purge orphaned vertex groups (e.g. deleted J_Opt_* / non-existent bones) from ALL meshes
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

    # 4. PoseMode: Add ForearmTwist COPY_ROTATION constraints (LOCAL longitudinal Y axis, influence=0.45)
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
# Step 1B: Boot Z=0 Calibration + Foot/Toe Calibration
# ---------------------------------------------------------------------------

def calibrate_boots_and_ground_z0(arm: bpy.types.Object, lm: BodyLandmarks) -> dict[str, dict[str, float]]:
    """Snap both OutfitA_Boots (block heel) and OutfitB_Boots (flat work boot) strictly to Z = 0.000
    in T-Pose, skin boots smoothly across LowerLeg/Foot/Toes, and store calibrated Foot/Toes specs.
    """
    calib: dict[str, dict[str, float]] = {}

    for boot_name, heel_lift_deg, heel_z_offset in (
        ("OutfitA_Boots", 10.0, 0.010),
        ("OutfitB_Boots", 0.0, 0.0),
    ):
        boot = bpy.data.objects.get(boot_name)
        if boot is None:
            continue

        # Enforce exact Z = 0.000 sole bottom in world space
        zs = [(boot.matrix_world @ v.co).z for v in boot.data.vertices]
        min_z = min(zs)
        if abs(min_z) > 1e-6:
            inv = boot.matrix_world.inverted()
            for v in boot.data.vertices:
                wp = boot.matrix_world @ v.co
                wp.z -= min_z
                v.co = inv @ wp
            boot.data.update()

        final_zs = [(boot.matrix_world @ v.co).z for v in boot.data.vertices]
        final_min_z = min(final_zs)

        # Smooth skinning across LowerLeg -> Foot -> Toes
        for vg in list(boot.vertex_groups):
            boot.vertex_groups.remove(vg)
        vg_ll = boot.vertex_groups.new(name="LeftLowerLeg")
        vg_rl = boot.vertex_groups.new(name="RightLowerLeg")
        vg_lf = boot.vertex_groups.new(name="LeftFoot")
        vg_rf = boot.vertex_groups.new(name="RightFoot")
        vg_lt = boot.vertex_groups.new(name="LeftToes")
        vg_rt = boot.vertex_groups.new(name="RightToes")

        ft_l = arm.data.bones["LeftFoot"].head_local
        to_l = arm.data.bones["LeftToes"].head_local
        for vi, v in enumerate(boot.data.vertices):
            wp = boot.matrix_world @ v.co
            is_left = wp.x >= 0.0
            vg_leg = vg_ll if is_left else vg_rl
            vg_ft = vg_lf if is_left else vg_rf
            vg_toe = vg_lt if is_left else vg_rt

            # Ankle transition around ft_l.z ± 0.035
            w_leg = _smoothstep(ft_l.z - 0.015, ft_l.z + 0.045, wp.z)
            # Toe transition forward of ball-of-foot crease (to_l.y) and low height
            w_toe = (1.0 - w_leg) * _smoothstep(to_l.y + 0.018, to_l.y - 0.025, wp.y) * (1.0 - _smoothstep(0.055, 0.095, wp.z))
            w_ft = max(0.0, 1.0 - w_leg - w_toe)
            total = w_leg + w_ft + w_toe
            if total < 1e-5:
                vg_ft.add([vi], 1.0, "REPLACE")
            else:
                if w_leg > 1e-4:
                    vg_leg.add([vi], w_leg / total, "ADD")
                if w_ft > 1e-4:
                    vg_ft.add([vi], w_ft / total, "ADD")
                if w_toe > 1e-4:
                    vg_toe.add([vi], w_toe / total, "ADD")

        calib[boot_name] = {
            "min_z": round(final_min_z, 6),
            "ankle_z": round(ft_l.z, 4),
            "toes_z": round(to_l.z, 4),
            "heel_pitch_deg": heel_lift_deg,
            "hips_z_comp": heel_z_offset,
        }

    # Persist per-outfit foot calibration on Armature for Step 2 / runtime tools
    arm["outfit_foot_calibration"] = {
        "outfit_a": calib.get("OutfitA_Boots", {}),
        "outfit_b": calib.get("OutfitB_Boots", {}),
    }
    return calib


# ---------------------------------------------------------------------------
# Step 1C: Smooth Shoulder/Clavicle/UpperChest + ForearmTwist Weight Splitting
# ---------------------------------------------------------------------------

def _normalize_and_limit_weights(obj: bpy.types.Object, limit: int = 4) -> None:
    if obj.type != "MESH" or len(obj.vertex_groups) == 0:
        return
    bpy.context.view_layer.objects.active = obj
    try:
        bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=limit)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    except Exception:
        # Pure python fallback normalize
        for v in obj.data.vertices:
            tot = sum(g.weight for g in v.groups)
            if tot > 1e-6:
                for g in v.groups:
                    g.weight /= tot


def optimize_shoulder_and_chest_weights(arm: bpy.types.Object, body: bpy.types.Object, lm: BodyLandmarks) -> None:
    """Smooth UpperChest -> Shoulder -> UpperArm weights on Body so raising arms +135°
    never collapses armpits or lifts/floats the collar.
    """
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
        # Only refine upper-torso/clavicle/deltoid/armpit band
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

        # Keep center collarbone & neck base strictly anchored to UpperChest
        if ax < 0.048:
            for gi in list(cur.keys()):
                if gi in target_idxs:
                    cur[gi] = 0.0
            cur[uc_i] = band_sum
        elif ax < ua_l_x + 0.045:
            # Smooth cosine blend across UpperChest -> Shoulder -> UpperArm
            t_x = _smoothstep(0.042, ua_l_x + 0.040, ax)
            # Armpit underside retains extra UpperChest/Shoulder support so +135° lift doesn't pinch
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

        # Write weights back cleanly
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
    """Split LowerArm weights smoothly into LowerArm (elbow) + ForearmTwist (wrist half, 0%->100%)."""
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
                if g.group == vg_la.index:
                    w_la += g.weight
                elif g.group == vg_tw.index:
                    w_la += g.weight
            if w_la <= 1e-5:
                continue
            wp = wm @ v.co
            t = max(0.0, min(1.0, (wp - p0).dot(axis) / len_sq))
            # Smooth 0% at elbow (t<=0.15) -> 100% ForearmTwist near wrist (t>=0.92)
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


def transfer_weights_data_transfer(
    src_obj: bpy.types.Object,
    dst_obj: bpy.types.Object,
) -> None:
    """Transfer vertex group weights via Blender DATA_TRANSFER (POLYINTERP_NEAREST)."""
    if src_obj is None or dst_obj is None:
        return
    # Clear existing groups so destination gets clean interpolated weights
    for vg in list(dst_obj.vertex_groups):
        dst_obj.vertex_groups.remove(vg)

    # Pre-create matching vertex groups so datalayout_transfer / DATA_TRANSFER maps cleanly by name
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


def skin_arm_sleeves_and_jacket_cleanly(
    arm: bpy.types.Object,
    body: bpy.types.Object,
    lm: BodyLandmarks,
) -> None:
    """Skin OutfitA_Sleeves, OutfitB_Gloves, and OutfitB_Jacket_Top (separating torso vs sleeve
    connected components) so raising arms +135° produces zero armpit/shoulder tearing or cuff clipping.
    """
    # 1. OutfitA_Sleeves & OutfitB_Gloves: pure arm-chain weights (UpperArm -> LowerArm -> ForearmTwist -> Hand)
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
        wm = obj.matrix_world
        for vi, v in enumerate(obj.data.vertices):
            wp = wm @ v.co
            side = "Left" if wp.x >= 0.0 else "Right"
            ua_p = arm.matrix_world @ arm.data.bones[f"{side}UpperArm"].head_local
            la_p = arm.matrix_world @ arm.data.bones[f"{side}LowerArm"].head_local
            hd_p = arm.matrix_world @ arm.data.bones[f"{side}Hand"].head_local
            ax_arm = hd_p - ua_p
            t_el = max(0.0, min(1.0, (wp - ua_p).dot(ax_arm) / max(1e-6, (la_p - ua_p).dot(ax_arm))))
            # Before elbow: UpperArm -> LowerArm; past elbow: LowerArm -> ForearmTwist -> Hand
            if (wp - ua_p).dot(ax_arm) <= (la_p - ua_p).dot(ax_arm) * 0.88:
                w_la = _smoothstep(0.68, 0.92, (wp - ua_p).dot(ax_arm) / max(1e-6, (la_p - ua_p).dot(ax_arm)))
                w_ua = 1.0 - w_la
                if w_ua > 1e-4:
                    vgs[f"{side}UpperArm"].add([vi], w_ua, "REPLACE")
                if w_la > 1e-4:
                    vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
            else:
                fa_ax = hd_p - la_p
                t_fa = max(0.0, min(1.0, (wp - la_p).dot(fa_ax) / max(1e-6, fa_ax.length_squared)))
                w_ua = max(0.0, 1.0 - _smoothstep(-0.08, 0.14, t_fa))
                w_hd = _smoothstep(0.92, 1.06, t_fa) if obj_name == "OutfitB_Gloves" else 0.0
                w_rem = max(0.0, 1.0 - w_ua - w_hd)
                w_tw = w_rem * _smoothstep(0.15, 0.92, t_fa)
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

    # 2. OutfitB_Jacket_Top: separate torso shells vs sleeve shells by connected components
    jkt = bpy.data.objects.get("OutfitB_Jacket_Top")
    if jkt is None:
        return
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

    bm = bmesh.new()
    bm.from_mesh(jkt.data)
    bm.verts.ensure_lookup_table()
    visited: set[int] = set()
    sleeve_verts: set[int] = set()
    for v in bm.verts:
        if v.index in visited:
            continue
        stack = [v]
        comp: list[bmesh.types.BMVert] = []
        visited.add(v.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.link_edges:
                ov = e.other_vert(cur)
                if ov.index not in visited:
                    visited.add(ov.index)
                    stack.append(ov)
        max_ax = max(abs(cv.co.x) for cv in comp)
        if max_ax > 0.165:
            for cv in comp:
                sleeve_verts.add(cv.index)
    bm.free()

    wm = jkt.matrix_world
    for vi, v in enumerate(jkt.data.vertices):
        wp = wm @ v.co
        if vi in sleeve_verts:
            side = "Left" if wp.x >= 0.0 else "Right"
            sh_p = arm.matrix_world @ arm.data.bones[f"{side}Shoulder"].head_local
            ua_p = arm.matrix_world @ arm.data.bones[f"{side}UpperArm"].head_local
            la_p = arm.matrix_world @ arm.data.bones[f"{side}LowerArm"].head_local
            hd_p = arm.matrix_world @ arm.data.bones[f"{side}Hand"].head_local
            ax_x = abs(wp.x)
            # Smooth Shoulder -> UpperArm -> LowerArm -> ForearmTwist along sleeve
            if ax_x < abs(ua_p.x) + 0.025:
                w_ua = _smoothstep(abs(ua_p.x) - 0.022, abs(ua_p.x) + 0.025, ax_x)
                w_sh = 1.0 - w_ua
                if w_sh > 1e-4:
                    j_vgs[f"{side}Shoulder"].add([vi], w_sh, "REPLACE")
                if w_ua > 1e-4:
                    j_vgs[f"{side}UpperArm"].add([vi], w_ua, "ADD")
            else:
                ax_arm = hd_p - ua_p
                t_el = (wp - ua_p).dot(la_p - ua_p) / max(1e-6, (la_p - ua_p).length_squared)
                if t_el < 0.85:
                    w_la = _smoothstep(0.68, 0.92, t_el)
                    j_vgs[f"{side}UpperArm"].add([vi], 1.0 - w_la, "REPLACE")
                    if w_la > 1e-4:
                        j_vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
                else:
                    t_fa = max(0.0, min(1.0, (wp - la_p).dot(hd_p - la_p) / max(1e-6, (hd_p - la_p).length_squared)))
                    w_ua = max(0.0, 1.0 - _smoothstep(-0.08, 0.14, t_fa))
                    w_rem = 1.0 - w_ua
                    w_tw = w_rem * _smoothstep(0.15, 0.92, t_fa)
                    w_la = w_rem - w_tw
                    if w_ua > 1e-4:
                        j_vgs[f"{side}UpperArm"].add([vi], w_ua, "ADD")
                    if w_la > 1e-4:
                        j_vgs[f"{side}LowerArm"].add([vi], w_la, "ADD")
                    if w_tw > 1e-4:
                        j_vgs[f"{side}ForearmTwist"].add([vi], w_tw, "ADD")
        else:
            # Torso jacket body, lapels & inner top: pure Spine/Chest/UpperChest/Neck (0 UpperArm bleed!)
            w_nk = _smoothstep(lm.neck.z - 0.008, lm.neck.z + 0.022, wp.z)
            w_ch = 1.0 - _smoothstep(lm.chest.z - 0.025, lm.upper_chest.z + 0.015, wp.z)
            w_uc = max(0.0, 1.0 - w_nk - w_ch)
            # Subtle shoulder follow only on outer upper shoulder straps (|x| > 0.072, high Z)
            w_sh = 0.0
            if abs(wp.x) > 0.072 and wp.z > lm.upper_chest.z + 0.030:
                w_sh = 0.22 * _smoothstep(0.072, 0.095, abs(wp.x))
                w_uc = max(0.0, w_uc - w_sh)
            tot = w_nk + w_ch + w_uc + w_sh
            if w_ch > 1e-4:
                j_vgs["Chest"].add([vi], w_ch / tot, "ADD")
            if w_uc > 1e-4:
                j_vgs["UpperChest"].add([vi], w_uc / tot, "ADD")
            if w_nk > 1e-4:
                j_vgs["Neck"].add([vi], w_nk / tot, "ADD")
            if w_sh > 1e-4:
                side = "Left" if wp.x >= 0.0 else "Right"
                j_vgs[f"{side}Shoulder"].add([vi], w_sh / tot, "ADD")
    _normalize_and_limit_weights(jkt, limit=4)


def stabilize_upper_garment_collars(
    arm: bpy.types.Object,
    obj: bpy.types.Object,
    lm: BodyLandmarks,
) -> None:
    """Ensure collars, lapels, and chest keyhole brooch never float when arms raise +135°."""
    if obj is None or obj.type != "MESH":
        return
    vg_uc = obj.vertex_groups.get("UpperChest") or obj.vertex_groups.new(name="UpperChest")
    vg_nk = obj.vertex_groups.get("Neck") or obj.vertex_groups.new(name="Neck")
    arm_groups = {
        obj.vertex_groups[n].index
        for n in ("LeftShoulder", "RightShoulder", "LeftUpperArm", "RightUpperArm")
        if n in obj.vertex_groups
    }
    wm = obj.matrix_world
    for vi, v in enumerate(obj.data.vertices):
        wp = wm @ v.co
        # Collar / center chest zone (|x| < 0.068, above chest center): lock to UpperChest/Neck
        if abs(wp.x) < 0.068 and wp.z >= lm.chest.z:
            w_nk = _smoothstep(lm.neck.z - 0.010, lm.neck.z + 0.025, wp.z)
            w_uc = 1.0 - w_nk
            for gi in arm_groups:
                try:
                    obj.vertex_groups[gi].remove([vi])
                except RuntimeError:
                    pass
            # Also clear all other groups so collar/brooch is rigid against neck/chest
            for g in list(v.groups):
                if g.group not in (vg_uc.index, vg_nk.index):
                    try:
                        obj.vertex_groups[g.group].remove([vi])
                    except RuntimeError:
                        pass
            if w_uc > 1e-4:
                vg_uc.add([vi], w_uc, "REPLACE")
            if w_nk > 1e-4:
                vg_nk.add([vi], w_nk, "ADD")
    _normalize_and_limit_weights(obj, limit=4)


# ---------------------------------------------------------------------------
# Step 1D: Skirt_WeightProxy Weight Assignment + Data Transfer Across ALL Skirt Layers
# ---------------------------------------------------------------------------

def assign_skirt_proxy_weights_and_transfer(
    arm: bpy.types.Object,
    skirt_proxy: bpy.types.Object,
    lm: BodyLandmarks,
    target_names: list[str],
) -> None:
    """Assign smooth radial + vertical + subtle thigh-cushion weights on Skirt_WeightProxy,
    then transfer onto ALL skirt layers, petticoat, lace trim, and Outfit A waist chains
    using Blender DATA_TRANSFER (POLYINTERP_NEAREST).
    """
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
    for vi, v in enumerate(skirt_proxy.data.vertices):
        tv = max(0.0, min(1.0, (z_top - v.co.z) / z_span))
        ang = math.atan2(v.co.y - cy, v.co.x - cx)

        # Lock waistband & waist chains cleanly to Hips (tv <= 0.16 -> 100% Hips)
        w_hips = 1.0 - _smoothstep(0.14, 0.52, tv)
        w_swing_total = 1.0 - w_hips

        # CRITICAL: Only apply UpperLeg thigh-cushion STRICTLY BELOW the hip joint pivot!
        # Vertices above hip_pivot_z would swing backward/inward into the pelvis on +74° forward lift.
        tv_hip = max(0.0, min(1.0, (z_top - (hip_pivot_z - 0.018)) / z_span))
        front_factor = max(0.0, -math.sin(ang))
        w_leg_tot = w_swing_total * 0.76 * (front_factor ** 0.75) * _smoothstep(tv_hip, min(0.95, tv_hip + 0.36), tv)
        w_sk_tot = max(0.0, w_swing_total - w_leg_tot)

        # Split thigh cushion crisply between LeftUpperLeg (+X) and RightUpperLeg (-X)
        dx_norm = max(-1.0, min(1.0, (v.co.x - cx) / 0.032))
        frac_l = 0.5 + 0.5 * math.sin(dx_norm * (math.pi * 0.5))
        w_ul = w_leg_tot * frac_l
        w_ur = w_leg_tot * (1.0 - frac_l)

        # Split skirt swing across 6 overlapping cosine sectors and _01 / _02 vertical segments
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
            print(f"[Step1] Data-Transferred weights from Skirt_WeightProxy -> {tname}")


# ---------------------------------------------------------------------------
# Step 1E: Rig Audit (0 Unweighted Vertices, No Step 2 Shape Keys, Metrics)
# ---------------------------------------------------------------------------

def audit_step1_rig(arm: bpy.types.Object, calib: dict[str, dict[str, float]]) -> dict[str, object]:
    """Audit every vertex of every rigged mesh, Unity Humanoid names, ForearmTwist, and Step 1 gate."""
    # Check NO Step 2 shape keys created
    forbidden_sk_prefixes = ("NEEKO_", "VFX_", "Ear_Airplane", "Face_Blush")
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data.shape_keys:
            for kb in obj.data.shape_keys.key_blocks:
                if kb.name.startswith(forbidden_sk_prefixes):
                    raise RuntimeError(f"Step 1 Gate Violation: found Step 2 shape key {kb.name!r} on {obj.name}")

    # Check unweighted / isolated vertices across EVERY rigged mesh
    total_unweighted = 0
    mesh_stats: dict[str, dict[str, int]] = {}
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.name == "Skirt_WeightProxy":
            continue
        has_arm = any(m.type == "ARMATURE" for m in obj.modifiers)
        if not has_arm:
            continue
        mesh = obj.data
        unweighted = 0
        for vi, v in enumerate(mesh.vertices):
            tot = sum(g.weight for g in v.groups)
            if len(v.groups) == 0 or tot < 1e-4:
                unweighted += 1
        total_unweighted += unweighted
        tris = sum(max(1, len(p.vertices) - 2) for p in mesh.polygons)
        mesh_stats[obj.name] = {"verts": len(mesh.vertices), "tris": tris, "unweighted": unweighted}

    if total_unweighted > 0:
        raise RuntimeError(f"Step 1 Audit FAILED: {total_unweighted} unweighted vertices found: {mesh_stats}")

    # Verify 0 orphaned vertex groups across all meshes
    valid_bones = set(arm.data.bones.keys())
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            orphans = [vg.name for vg in obj.vertex_groups if vg.name not in valid_bones]
            if orphans:
                raise RuntimeError(f"Step 1 Audit FAILED: orphaned vertex groups on {obj.name}: {orphans}")

    # Verify all SpringBone joints point to valid bones
    sb = arm.data.vrm_addon_extension.spring_bone1
    for i, sp in enumerate(sb.springs):
        if len(sp.joints) == 0 or any(not j.node.bone_name or j.node.bone_name not in valid_bones for j in sp.joints):
            raise RuntimeError(f"Step 1 Audit FAILED: invalid SpringBone spring[{i}] ({sp.name})")

    # Verify Skirt_WeightProxy is hidden in viewport & render
    proxy = bpy.data.objects.get("Skirt_WeightProxy")
    if proxy and (not proxy.hide_viewport or not proxy.hide_render):
        raise RuntimeError("Step 1 Audit FAILED: Skirt_WeightProxy must have hide_viewport=True and hide_render=True")

    # Verify ForearmTwist constraints
    for side in ("Left", "Right"):
        pb = arm.pose.bones.get(f"{side}ForearmTwist")
        if pb is None:
            raise RuntimeError(f"Missing {side}ForearmTwist bone!")
        cns = next((c for c in pb.constraints if c.type == "COPY_ROTATION"), None)
        if cns is None or abs(cns.influence - 0.45) > 1e-4 or cns.target_space != "LOCAL" or not cns.use_y:
            raise RuntimeError(f"Invalid ForearmTwist constraint on {side}ForearmTwist")

    # Compute proportions & outfit triangle budgets
    ears = bpy.data.objects.get("CatEars")
    ahoge = bpy.data.objects.get("Ahoge")
    face = bpy.data.objects.get("Face")
    hair = bpy.data.objects.get("Hair")
    cat_ear_top = max(((ears.matrix_world @ v.co).z for v in ears.data.vertices), default=1.52) if ears else 1.52
    ahoge_top = max(((ahoge.matrix_world @ v.co).z for v in ahoge.data.vertices), default=1.54) if ahoge else 1.54
    chin_z = min(((face.matrix_world @ v.co).z for v in face.data.vertices), default=1.20) if face else 1.20
    crown_z = max(((hair.matrix_world @ v.co).z for v in hair.data.vertices if abs(v.co.x) < 0.06 and v.co.z < 1.46), default=1.43) if hair else 1.43
    head_h = max(0.20, crown_z - chin_z)
    head_ratio = crown_z / head_h

    shared_tris = sum(
        v["tris"]
        for k, v in mesh_stats.items()
        if not k.startswith("OutfitA_") and not k.startswith("OutfitB_") and k not in ("Accessory_Glasses", "Accessory_Headphones", "Accessory_HoloUI")
    )
    outfit_a_tris = shared_tris + sum(v["tris"] for k, v in mesh_stats.items() if k.startswith("OutfitA_"))
    outfit_b_tris = shared_tris + sum(
        v["tris"] for k, v in mesh_stats.items() if k.startswith("OutfitB_") or k in ("Accessory_Glasses", "Accessory_Headphones", "Accessory_HoloUI")
    )

    ua_len = (arm.data.bones["LeftUpperArm"].tail_local - arm.data.bones["LeftUpperArm"].head_local).length
    la_len = (arm.data.bones["LeftHand"].head_local - arm.data.bones["LeftLowerArm"].head_local).length

    summary = {
        "total_bones": len(arm.data.bones),
        "total_unweighted": total_unweighted,
        "cat_ear_top_z": round(cat_ear_top, 4),
        "ahoge_top_z": round(ahoge_top, 4),
        "human_crown_z": round(crown_z, 4),
        "head_ratio": round(head_ratio, 2),
        "upper_to_forearm_ratio": round(ua_len / max(1e-4, la_len), 3),
        "outfit_a_tris": outfit_a_tris,
        "outfit_b_tris": outfit_b_tris,
        "boot_calib": calib,
        "meshes": mesh_stats,
    }
    print(f"[Step1Audit] {summary}")
    return summary


# ---------------------------------------------------------------------------
# Step 1F: Crisp Side-by-Side Verification Renders
# ---------------------------------------------------------------------------

def _compose_horizontal_images(img_paths: list[Path], out_path: Path) -> None:
    """Composite multiple equal-height PNG renders side-by-side using pure Blender bpy.data.images."""
    loaded = [bpy.data.images.load(str(p), check_existing=False) for p in img_paths]
    total_w = sum(im.size[0] for im in loaded)
    h = max(im.size[1] for im in loaded)
    out_buf = [0.14, 0.16, 0.22, 1.0] * (total_w * h)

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
    scene.render.resolution_x = 760
    scene.render.resolution_y = 960
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"

    world = scene.world or bpy.data.worlds.new("Step1World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.17, 0.19, 0.26, 1.0)
        bg.inputs[1].default_value = 0.9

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

    _light("Step1_Key", "SUN", (2.0, -3.0, 3.0), (52.0, 0.0, 28.0), 2.6, (1.0, 0.98, 0.96))
    _light("Step1_Fill", "AREA", (-1.8, -1.8, 1.4), (72.0, 0.0, -45.0), 55.0, (0.90, 0.95, 1.0))
    _light("Step1_Rim", "AREA", (0.4, 2.2, 1.8), (112.0, 0.0, 170.0), 85.0, (0.68, 0.92, 1.0))

    # Ground plane at Z = 0.000 (clean studio calibration disc)
    floor = bpy.data.objects.get("Step1_GroundZ0")
    if floor is None:
        bpy.ops.mesh.primitive_grid_add(x_subdivisions=16, y_subdivisions=16, size=1.4, location=(0.0, 0.0, 0.0))
        floor = bpy.context.active_object
        floor.name = "Step1_GroundZ0"
        mat_f = bpy.data.materials.new("Step1_Ground_Mat")
        mat_f.use_nodes = True
        bsdf = mat_f.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = (0.28, 0.31, 0.42, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.85
        floor.data.materials.append(mat_f)

    cam_data = bpy.data.cameras.get("Step1Cam") or bpy.data.cameras.new("Step1Cam")
    cam_obj = bpy.data.objects.get("Step1Cam") or bpy.data.objects.new("Step1Cam", cam_data)
    if cam_obj.name not in scene.collection.objects:
        scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    tgt = bpy.data.objects.get("Step1Target") or bpy.data.objects.new("Step1Target", None)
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


def render_step1_verification_views(arm: bpy.types.Object, render_dir: Path) -> list[Path]:
    render_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = render_dir / "_step1_tmp"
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

    # 1. step1_tpose_ground_z0.png (Outfit A full + Outfit B full + Outfit A sole close-up + Outfit B sole close-up)
    _reset_pose(arm)
    bpy.context.scene.render.resolution_x = 560
    bpy.context.scene.render.resolution_y = 920
    p1 = _shoot("z0_a_full.png", "A", (0.55, -2.55, 0.78), (0.0, 0.0, 0.76), 46.0)
    p2 = _shoot("z0_b_full.png", "B", (-0.55, -2.55, 0.78), (0.0, 0.0, 0.76), 46.0)
    p3 = _shoot("z0_a_boot.png", "A", (0.36, -0.58, 0.09), (0.0, 0.0, 0.055), 55.0)
    p4 = _shoot("z0_b_boot.png", "B", (-0.36, -0.58, 0.09), (0.0, 0.0, 0.055), 55.0)
    out1 = render_dir / "step1_tpose_ground_z0.png"
    _compose_horizontal_images([p1, p2, p3, p4], out1)
    results.append(out1)

    # 2. step1_arms_raised_twist.png (Arms raised +135° & Hand Y-twist +105° showing collar/armpit & ForearmTwist 45%)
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
    out2 = render_dir / "step1_arms_raised_twist.png"
    _compose_horizontal_images([pa1, pa2], out2)
    results.append(out2)

    # 3. step1_high_leg_lift_skirt.png (True forward +74° thigh lift, -80° knee bend, arms relaxed A-pose)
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

    pl1 = _shoot("leg_a.png", "A", (1.12, -1.92, 0.76), (0.02, -0.04, 0.76), 44.0)
    pl2 = _shoot("leg_b.png", "B", (1.12, -1.92, 0.76), (0.02, -0.04, 0.76), 44.0)
    out3 = render_dir / "step1_high_leg_lift_skirt.png"
    _compose_horizontal_images([pl1, pl2], out3)
    results.append(out3)

    # Clean up temp renders & reset pose + restore Outfit A active for default inspection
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


def run_step1_pipeline(args: argparse.Namespace) -> None:
    _clear_scene()
    in_path = Path(args.input).resolve()
    if not in_path.exists():
        raise FileNotFoundError(f"Base VRM not found: {in_path}")

    out_blend = Path(args.output_blend).resolve()
    out_blend.parent.mkdir(parents=True, exist_ok=True)

    print(f"[Step1] Importing base VRM: {in_path}")
    bpy.ops.import_scene.vrm(filepath=str(in_path))
    arm, body, face, hair = _resolve_core_objects()

    # 1. Measure landmarks & convert skeleton to Unity Humanoid + ForearmTwist (0.45) + Secondary Chains
    lm_pre = measure_body_landmarks(arm, body, face, hair)
    convert_to_unity_skeleton_and_add_helpers(arm, lm_pre)

    # 2. Build Step 1 geometry (CatEars, Buns, 3-Tier Hair, Bangs, Ahoge, CatTail, Outfit A/B, Skirt_WeightProxy)
    built = build_all_gemini_garments(arm, body, face, hair)
    lm: BodyLandmarks = built["landmarks"]  # type: ignore[assignment]
    skirt_proxy: bpy.types.Object = built["skirt_proxy"]  # type: ignore[assignment]

    # 3. Boot Z=0.000 Calibration & Foot/Toe Skinning for BOTH Outfit A and Outfit B
    calib = calibrate_boots_and_ground_z0(arm, lm)

    # 4. Smooth Shoulder / Clavicle / UpperChest Weights + Transfer onto Upper Garments & Stockings
    optimize_shoulder_and_chest_weights(arm, body, lm)
    for gar_name in (
        "OutfitA_Top_Collar",
        "OutfitA_Stockings",
        "OutfitB_Stockings",
    ):
        g_obj = bpy.data.objects.get(gar_name)
        if g_obj is not None:
            transfer_weights_data_transfer(body, g_obj)
    stabilize_upper_garment_collars(arm, bpy.data.objects.get("OutfitA_Top_Collar"), lm)
    skin_arm_sleeves_and_jacket_cleanly(arm, body, lm)

    # 5. Split ForearmTwist weights smoothly along forearm on Body (sleeves/gloves already split cleanly)
    split_forearm_twist_weights(arm, body)

    # 6. Skirt_WeightProxy + DATA_TRANSFER (POLYINTERP_NEAREST) across ALL skirt layers & Outfit A WaistChains
    assign_skirt_proxy_weights_and_transfer(
        arm,
        skirt_proxy,
        lm,
        ["OutfitA_Overskirt", "OutfitA_Petticoat", "OutfitA_WaistChains", "OutfitB_Skirt"],
    )

    # 7. Strict Step 1 Audit (0 unweighted vertices, ForearmTwist, no Step 2 shape keys)
    audit_step1_rig(arm, calib)

    # 8. Pack textures & Save neeko_gemini_step1.blend in clean T-Pose
    _reset_pose(arm)
    _set_active_outfit("A")
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"[Step1] Saved Step 1 .blend: {out_blend}")

    # 9. Render Step 1 verification PNGs
    if not args.skip_renders and args.render_dir:
        renders = render_step1_verification_views(arm, Path(args.render_dir).resolve())
        print(f"[Step1] Rendered {len(renders)} Step 1 verification views: {[str(r) for r in renders]}")


if __name__ == "__main__":
    run_step1_pipeline(_parse_args())
