"""Route B Stage 1b: native Hunyuan T-pose, Unity-style humanoid rig and weights.

Loads the Stage 1a prep blend, deform-skins the A-pose arms into T-pose,
builds a 70+ bone humanoid/secondary skeleton, assigns deterministic regional
weights, audits the result, and exports inspection GLBs.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_INPUT = REPO_ROOT / "assets" / "route-b" / "neeko_route_b_stage1a_prep.blend"
DEFAULT_OUT = REPO_ROOT / "assets" / "route-b"
SCALE = 1.355
A_CENTER_X = -0.0036
A_CENTER_Y = -0.0340
SKIRT_SECTORS = (
    ("Skirt_Front_L", -60.0),
    ("Skirt_Front_R", -120.0),
    ("Skirt_Side_L", 0.0),
    ("Skirt_Side_R", 180.0),
    ("Skirt_Back_L", 60.0),
    ("Skirt_Back_R", 120.0),
)


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--input", default=str(DEFAULT_INPUT))
    p.add_argument("--out-dir", default=str(DEFAULT_OUT))
    return p.parse_args(argv)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def closest_on_segment(p: Vector, a: Vector, b: Vector) -> tuple[Vector, float, float]:
    ab = b - a
    denom = ab.length_squared
    t = 0.0 if denom < 1e-12 else max(0.0, min(1.0, (p - a).dot(ab) / denom))
    q = a + ab * t
    return q, t, (p - q).length


def object_bbox(obj: bpy.types.Object) -> tuple[Vector, Vector]:
    coords = [obj.matrix_world @ vert.co for vert in obj.data.vertices]
    mn = Vector(tuple(min(coords, key=lambda p: p[i])[i] for i in range(3)))
    mx = Vector(tuple(max(coords, key=lambda p: p[i])[i] for i in range(3)))
    return mn, mx


def tri_count(obj: bpy.types.Object) -> int:
    return sum(max(1, len(poly.vertices) - 2) for poly in obj.data.polygons)


def decimate_to(obj: bpy.types.Object, target: int) -> int:
    current = tri_count(obj)
    if current <= target:
        return current
    bpy.context.view_layer.objects.active = obj
    modifier = obj.modifiers.new(name="RouteB_PostSolidifyDecimate", type="DECIMATE")
    modifier.decimate_type = "COLLAPSE"
    modifier.ratio = max(0.01, min(0.98, target / float(current)))
    modifier.use_collapse_triangulate = True
    modifier.delimit = {"UV"}
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    return tri_count(obj)


def source_arm(side: str) -> tuple[Vector, Vector, Vector]:
    sign = 1.0 if side == "Left" else -1.0
    return (
        Vector((sign * 0.150, 0.000, 1.040)),
        Vector((sign * 0.270, 0.000, 0.900)),
        Vector((sign * 0.350, 0.000, 0.780)),
    )


def target_arm(side: str) -> tuple[Vector, Vector, Vector]:
    sign = 1.0 if side == "Left" else -1.0
    return (
        Vector((sign * 0.150, 0.000, 1.040)),
        Vector((sign * 0.320, 0.000, 1.040)),
        Vector((sign * 0.500, 0.000, 1.040)),
    )


def target_point_on_arm(side: str, t: float) -> Vector:
    s, e, w = target_arm(side)
    if t <= 0.5:
        return s.lerp(e, t * 2.0)
    return e.lerp(w, (t - 0.5) * 2.0)


def deform_point_to_tpose(p: Vector, side: str, force_full: bool) -> Vector:
    s, e, w = source_arm(side)
    q1, t1, d1 = closest_on_segment(p, s, e)
    q2, t2, d2 = closest_on_segment(p, e, w)
    if d1 <= d2:
        q, t, dist = q1, t1 * 0.5, d1
    else:
        q, t, dist = q2, 0.5 + t2 * 0.5, d2
    if force_full:
        mask = 1.0
    else:
        region = smoothstep(0.10, 0.14, abs(p.x)) * (1.0 - smoothstep(1.10, 1.16, p.z))
        mask = region * (1.0 - smoothstep(0.055, 0.125, dist))
    return p + (target_point_on_arm(side, t) - q) * mask


def refine_sleeve_cuffs(obj: bpy.types.Object) -> None:
    if obj.name not in {"OutfitA_Sleeves", "OutfitB_Jacket"}:
        return
    if obj.name == "OutfitA_Sleeves":
        root_factor, cuff_factor = 0.55, 0.25
    else:
        root_factor, cuff_factor = 0.75, 0.50
    for vert in obj.data.vertices:
        ax = abs(vert.co.x)
        t = smoothstep(0.150, 0.585, ax)
        factor = root_factor + (cuff_factor - root_factor) * t
        vert.co.y *= factor
        vert.co.z = 1.040 + (vert.co.z - 1.040) * factor
    obj.data.update()


def add_solidify(obj: bpy.types.Object, thickness: float) -> None:
    bpy.context.view_layer.objects.active = obj
    modifier = obj.modifiers.new(name="RouteB_Solidify", type="SOLIDIFY")
    modifier.thickness = thickness
    modifier.offset = 0.0
    modifier.use_even_offset = True
    modifier.use_quality_normals = True
    modifier.use_rim_only = True
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def deform_arms(obj: bpy.types.Object) -> int:
    full = obj.name in {"OutfitA_Sleeves", "OutfitB_Gloves"}
    changed = 0
    for vert in obj.data.vertices:
        p = vert.co
        if p.x >= 0.0:
            new_p = deform_point_to_tpose(p, "Left", full)
        else:
            new_p = deform_point_to_tpose(p, "Right", full)
        if (new_p - p).length > 1e-7:
            changed += 1
            vert.co = new_p
    obj.data.update()
    return changed


def add_bone(edit_bones, name: str, head: Vector, tail: Vector, parent: str | None = None, connected: bool = False):
    bone = edit_bones.get(name) or edit_bones.new(name)
    bone.head = head
    bone.tail = tail
    if parent:
        bone.parent = edit_bones[parent]
        bone.use_connect = connected
    return bone


def build_skeleton() -> bpy.types.Object:
    arm_data = bpy.data.armatures.new("Neeko_RouteB_Humanoid")
    arm = bpy.data.objects.new("Neeko_RouteB_Humanoid", arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    add_bone(eb, "Hips", Vector((0.0, 0.0, 0.780)), Vector((0.0, 0.0, 0.880)))
    add_bone(eb, "Spine", Vector((0.0, 0.0, 0.880)), Vector((0.0, 0.0, 0.960)), "Hips", True)
    add_bone(eb, "Chest", Vector((0.0, 0.0, 0.960)), Vector((0.0, 0.0, 1.030)), "Spine", True)
    add_bone(eb, "UpperChest", Vector((0.0, 0.0, 1.030)), Vector((0.0, 0.0, 1.100)), "Chest", True)
    add_bone(eb, "Neck", Vector((0.0, 0.0, 1.100)), Vector((0.0, 0.0, 1.170)), "UpperChest", True)
    add_bone(eb, "Head", Vector((0.0, 0.0, 1.170)), Vector((0.0, 0.0, 1.290)), "Neck", True)
    add_bone(eb, "LeftEye", Vector((0.035, -0.052, 1.280)), Vector((0.035, -0.075, 1.280)), "Head")
    add_bone(eb, "RightEye", Vector((-0.035, -0.052, 1.280)), Vector((-0.035, -0.075, 1.280)), "Head")

    for side, sign in (("Left", 1.0), ("Right", -1.0)):
        add_bone(eb, f"{side}Shoulder", Vector((sign * 0.055, 0.0, 1.055)), Vector((sign * 0.150, 0.0, 1.040)), "UpperChest")
        add_bone(eb, f"{side}UpperArm", Vector((sign * 0.150, 0.0, 1.040)), Vector((sign * 0.320, 0.0, 1.040)), f"{side}Shoulder", True)
        add_bone(eb, f"{side}LowerArm", Vector((sign * 0.320, 0.0, 1.040)), Vector((sign * 0.500, 0.0, 1.040)), f"{side}UpperArm", True)
        add_bone(eb, f"{side}ForearmTwist", Vector((sign * 0.410, 0.0, 1.040)), Vector((sign * 0.500, 0.0, 1.040)), f"{side}LowerArm")
        add_bone(eb, f"{side}Hand", Vector((sign * 0.500, 0.0, 1.040)), Vector((sign * 0.580, 0.0, 1.040)), f"{side}LowerArm", True)

        add_bone(eb, f"{side}UpperLeg", Vector((sign * 0.075, 0.0, 0.780)), Vector((sign * 0.085, 0.0, 0.430)), "Hips")
        add_bone(eb, f"{side}LowerLeg", Vector((sign * 0.085, 0.0, 0.430)), Vector((sign * 0.090, 0.0, 0.100)), f"{side}UpperLeg", True)
        add_bone(eb, f"{side}Foot", Vector((sign * 0.090, 0.0, 0.100)), Vector((sign * 0.090, -0.105, 0.030)), f"{side}LowerLeg", True)
        add_bone(eb, f"{side}Toes", Vector((sign * 0.090, -0.105, 0.030)), Vector((sign * 0.090, -0.150, 0.022)), f"{side}Foot", True)

        finger_y = {"Index": -0.022, "Middle": -0.007, "Ring": 0.008, "Little": 0.023}
        for finger, y in finger_y.items():
            base = Vector((sign * 0.555, y, 1.040))
            mid = base + Vector((sign * 0.024, y * 0.25, 0.0))
            tip = mid + Vector((sign * 0.020, y * 0.20, -0.002))
            end = tip + Vector((sign * 0.014, y * 0.15, -0.004))
            add_bone(eb, f"{side}{finger}Proximal", base, mid, f"{side}Hand")
            add_bone(eb, f"{side}{finger}Intermediate", mid, tip, f"{side}{finger}Proximal", True)
            add_bone(eb, f"{side}{finger}Distal", tip, end, f"{side}{finger}Intermediate", True)
        thumb_base = Vector((sign * 0.530, -0.038, 1.025))
        thumb_mid = thumb_base + Vector((sign * 0.022, -0.010, -0.004))
        thumb_tip = thumb_mid + Vector((sign * 0.018, -0.006, -0.003))
        thumb_end = thumb_tip + Vector((sign * 0.012, -0.004, -0.002))
        add_bone(eb, f"{side}ThumbProximal", thumb_base, thumb_mid, f"{side}Hand")
        add_bone(eb, f"{side}ThumbIntermediate", thumb_mid, thumb_tip, f"{side}ThumbProximal", True)
        add_bone(eb, f"{side}ThumbDistal", thumb_tip, thumb_end, f"{side}ThumbIntermediate", True)

    ears = bpy.data.objects.get("Core_CatEars")
    if ears:
        mn, mx = object_bbox(ears)
        for side, sign in (("Left", 1.0), ("Right", -1.0)):
            base = Vector((sign * 0.100, 0.0, mn.z + 0.010))
            mid = Vector((sign * 0.120, 0.0, (mn.z + mx.z) * 0.5))
            tip = Vector((sign * 0.135, 0.0, mx.z - 0.005))
            add_bone(eb, f"{side}CatEar_Base", base, mid, "Head")
            add_bone(eb, f"{side}CatEar_Tip", mid, tip, f"{side}CatEar_Base", True)
    ahoge = bpy.data.objects.get("Core_Ahoge")
    if ahoge:
        mn, mx = object_bbox(ahoge)
        p0 = Vector((0.0, 0.0, mn.z))
        p1 = Vector((-0.020, 0.0, (mn.z + mx.z) * 0.5))
        p2 = Vector((0.020, 0.0, mx.z))
        add_bone(eb, "Ahoge_01", p0, p1, "Head")
        add_bone(eb, "Ahoge_02", p1, p2, "Ahoge_01", True)

    hair_points = [
        ("Left", (0.10, 0.04, 1.30), (0.18, 0.08, 1.18)),
        ("Left", (0.12, 0.06, 1.25), (0.20, 0.12, 1.05)),
        ("Left", (0.08, 0.08, 1.20), (0.14, 0.16, 1.00)),
        ("Right", (-0.10, 0.04, 1.30), (-0.18, 0.08, 1.18)),
        ("Right", (-0.12, 0.06, 1.25), (-0.20, 0.12, 1.05)),
        ("Right", (-0.08, 0.08, 1.20), (-0.14, 0.16, 1.00)),
    ]
    for idx, (_side, a, b) in enumerate(hair_points, start=1):
        add_bone(eb, f"HairChain_{idx:02d}", Vector(a), Vector(b), "Head")

    base_a = (
        Matrix.Translation((0.0, -A_CENTER_Y * SCALE, 0.0))
        @ Matrix.Diagonal((SCALE, SCALE, SCALE, 1.0))
        @ Matrix.Translation((-A_CENTER_X, -A_CENTER_Y, 0.0))
    )
    tail_controls = [
        Vector((0.000, 0.020, 0.560)),
        Vector((0.005, 0.100, 0.480)),
        Vector((0.010, 0.200, 0.400)),
        Vector((0.045, 0.280, 0.420)),
        Vector((0.110, 0.320, 0.480)),
        Vector((0.190, 0.300, 0.550)),
        Vector((0.235, 0.255, 0.575)),
    ]
    tail_points = [base_a @ point for point in tail_controls]
    for idx in range(4):
        add_bone(
            eb,
            f"CatTail_0{idx + 1}",
            tail_points[idx],
            tail_points[idx + 2],
            "Hips" if idx == 0 else f"CatTail_0{idx}",
            idx > 0,
        )

    for sector, angle_deg in SKIRT_SECTORS:
        angle = math.radians(angle_deg)
        p0 = Vector((math.cos(angle) * 0.110, math.sin(angle) * 0.100, 0.940))
        p1 = Vector((math.cos(angle) * 0.190, math.sin(angle) * 0.170, 0.720))
        p2 = Vector((math.cos(angle) * 0.270, math.sin(angle) * 0.240, 0.490))
        add_bone(eb, f"{sector}_01", p0, p1, "Hips")
        add_bone(eb, f"{sector}_02", p1, p2, f"{sector}_01", True)

    bpy.ops.object.mode_set(mode="OBJECT")
    arm.show_in_front = True
    arm.display_type = "WIRE"
    arm_data.display_type = "OCTAHEDRAL"
    arm["route_b_stage"] = 1
    return arm


def bone_segments(arm: bpy.types.Object, names: list[str]) -> list[tuple[str, Vector, Vector]]:
    return [(name, arm.data.bones[name].head_local, arm.data.bones[name].tail_local) for name in names]


def nearest_weights(p: Vector, segments: list[tuple[str, Vector, Vector]], count: int = 2) -> dict[str, float]:
    scored = []
    for name, a, b in segments:
        _q, _t, dist = closest_on_segment(p, a, b)
        scored.append((dist, name))
    scored.sort(key=lambda item: item[0])
    chosen = scored[:count]
    weights = {name: 1.0 / ((dist + 0.006) ** 3) for dist, name in chosen}
    total = sum(weights.values())
    return {name: value / total for name, value in weights.items()}


def torso_weights(z: float) -> dict[str, float]:
    anchors = [
        (0.72, "Hips"),
        (0.84, "Hips"),
        (0.90, "Spine"),
        (0.98, "Chest"),
        (1.06, "UpperChest"),
        (1.14, "Neck"),
    ]
    if z <= anchors[0][0]:
        return {anchors[0][1]: 1.0}
    for (z0, n0), (z1, n1) in zip(anchors, anchors[1:]):
        if z <= z1:
            t = smoothstep(z0, z1, z)
            return {n0: 1.0 - t, n1: t}
    return {anchors[-1][1]: 1.0}


def side_leg_weights(p: Vector, z: float) -> dict[str, float]:
    side = "Left" if p.x >= 0.0 else "Right"
    if z < 0.055:
        return {f"{side}Toes": 0.75, f"{side}Foot": 0.25}
    if z < 0.130:
        t = smoothstep(0.055, 0.130, z)
        return {f"{side}Toes": 0.75 * (1.0 - t), f"{side}Foot": 0.25 + 0.55 * t, f"{side}LowerLeg": 0.20 * t}
    if z < 0.300:
        t = smoothstep(0.130, 0.300, z)
        return {f"{side}Foot": 0.80 * (1.0 - t), f"{side}LowerLeg": 0.20 + 0.80 * t}
    return {f"{side}LowerLeg": 1.0}


def assign_weights(obj: bpy.types.Object, arm: bpy.types.Object) -> dict:
    for existing in list(obj.vertex_groups):
        obj.vertex_groups.remove(existing)
    bone_names = list(arm.data.bones.keys())
    groups = {name: obj.vertex_groups.new(name=name) for name in bone_names}
    accum: dict[str, tuple[list[int], list[float]]] = {name: ([], []) for name in bone_names}

    arm_names = []
    for side in ("Left", "Right"):
        arm_names.extend([f"{side}Shoulder", f"{side}UpperArm", f"{side}LowerArm", f"{side}ForearmTwist", f"{side}Hand"])
    arm_segments = bone_segments(arm, arm_names)
    finger_names = []
    for side in ("Left", "Right"):
        for finger in ("Thumb", "Index", "Middle", "Ring", "Little"):
            finger_names.extend([f"{side}{finger}Proximal", f"{side}{finger}Intermediate", f"{side}{finger}Distal"])
    finger_segments = bone_segments(arm, finger_names)
    tail_segments = bone_segments(arm, ["CatTail_01", "CatTail_02", "CatTail_03", "CatTail_04"])
    skirt_sector_names = [name for name, _angle in SKIRT_SECTORS]
    sector_angles = dict(SKIRT_SECTORS)
    mn, mx = object_bbox(obj)

    def skirt_weights(p: Vector) -> dict[str, float]:
        span = max(0.05, mx.z - mn.z)
        t = max(0.0, min(1.0, (mx.z - p.z) / span))
        if t <= 0.12:
            return {"Hips": 1.0}
        angle = math.degrees(math.atan2(p.y, p.x))
        sector = min(
            skirt_sector_names,
            key=lambda name: abs((angle - sector_angles[name] + 180.0) % 360.0 - 180.0),
        )
        skirt_total = 0.75 * smoothstep(0.12, 1.0, t)
        leg_total = 0.25 * smoothstep(0.45, 1.0, t)
        chain_split = smoothstep(0.35, 1.0, t)
        side_t = smoothstep(-0.02, 0.02, p.x)
        return {
            "Hips": 1.0 - skirt_total - leg_total,
            f"{sector}_01": skirt_total * (1.0 - chain_split),
            f"{sector}_02": skirt_total * chain_split,
            "LeftUpperLeg": leg_total * side_t,
            "RightUpperLeg": leg_total * (1.0 - side_t),
        }

    def emit(vi: int, weights: dict[str, float]) -> None:
        total = sum(weights.values())
        if total <= 1e-8:
            raise RuntimeError(f"Empty weights for {obj.name} vertex {vi}")
        for name, value in weights.items():
            if value <= 1e-6:
                continue
            verts, values = accum[name]
            verts.append(vi)
            values.append(value / total)

    def arm_weights(p: Vector, include_fingers: bool = False) -> dict[str, float]:
        side = "Left" if p.x >= 0.0 else "Right"
        if include_fingers and abs(p.x) > 0.545:
            normal = nearest_weights(p, finger_segments, 2)
        else:
            normal = nearest_weights(p, arm_segments, 2)
        shoulder = arm.data.bones[f"{side}Shoulder"].head_local
        distance = (p - shoulder).length
        if distance >= 0.110:
            return normal
        t = smoothstep(0.025, 0.110, distance)
        anchor = {"UpperChest": 0.30, f"{side}Shoulder": 0.70}
        blended = {name: weight * (1.0 - t) for name, weight in anchor.items()}
        for name, weight in normal.items():
            blended[name] = blended.get(name, 0.0) + weight * t
        return blended

    for vi, vert in enumerate(obj.data.vertices):
        p = vert.co
        name = obj.name
        if name == "Core_Head":
            if p.z < 1.205:
                t = smoothstep(1.165, 1.205, p.z)
                emit(vi, {"Neck": 1.0 - t, "Head": t})
            else:
                emit(vi, {"Head": 1.0})
        elif name in {"Core_Hair", "Core_Ahoge", "Core_CatEars", "Core_Hairpin_Chain", "OutfitB_Glasses"}:
            emit(vi, {"Head": 1.0})
        elif name == "Core_CatTail":
            emit(vi, nearest_weights(p, tail_segments, 2))
        elif name == "Core_Body":
            if p.z > 1.140:
                t = smoothstep(1.140, 1.180, p.z)
                emit(vi, {"Neck": 1.0 - t, "Head": t})
            elif abs(p.x) > 0.125 and p.z > 0.680:
                emit(vi, arm_weights(p, include_fingers=True))
            elif p.z < 0.310:
                emit(vi, side_leg_weights(p, p.z))
            else:
                emit(vi, torso_weights(p.z))
        elif name in {"OutfitA_Top_Collar"}:
            emit(vi, torso_weights(p.z))
        elif name in {"OutfitA_Sleeves", "OutfitB_Gloves"}:
            emit(vi, arm_weights(p, include_fingers=name == "OutfitB_Gloves"))
        elif name in {"OutfitA_Skirt", "OutfitB_Skirt"}:
            emit(vi, skirt_weights(p))
        elif name in {"OutfitA_Garter", "OutfitB_Garter"}:
            emit(vi, {"LeftUpperLeg" if p.x >= 0.0 else "RightUpperLeg": 1.0})
        elif name in {"OutfitA_Boots", "OutfitB_Boots"}:
            emit(vi, side_leg_weights(p, p.z))
        elif name == "OutfitB_Jacket":
            distances = [closest_on_segment(p, a, b)[2] for _n, a, b in arm_segments]
            if abs(p.x) > 0.125 and min(distances) < 0.105:
                emit(vi, arm_weights(p))
            else:
                emit(vi, torso_weights(p.z))
        else:
            emit(vi, torso_weights(p.z))

    for name, (verts, values) in accum.items():
        if verts:
            for vi, value in zip(verts, values):
                groups[name].add([vi], value, "REPLACE")

    for vert in obj.data.vertices:
        if not vert.groups or sum(group.weight for group in vert.groups) < 1e-5:
            groups["Hips"].add([vert.index], 1.0, "REPLACE")

    modifier = obj.modifiers.new(name="RouteB_Armature", type="ARMATURE")
    modifier.object = arm
    if hasattr(modifier, "use_deform_preserve_volume"):
        modifier.use_deform_preserve_volume = True
    obj.parent = arm

    unweighted = 0
    orphaned = [vg.name for vg in obj.vertex_groups if vg.name not in arm.data.bones]
    for vert in obj.data.vertices:
        if not vert.groups or sum(group.weight for group in vert.groups) < 1e-5:
            unweighted += 1
    return {
        "vertices": len(obj.data.vertices),
        "triangles": tri_count(obj),
        "vertex_groups": len(obj.vertex_groups),
        "unweighted_vertices": unweighted,
        "orphaned_groups": orphaned,
        "shape_keys": len(obj.data.shape_keys.key_blocks) if obj.data.shape_keys else 0,
        "bbox_min": [round(v, 5) for v in mn],
        "bbox_max": [round(v, 5) for v in mx],
    }


def export_selection(objects: list[bpy.types.Object], path: Path) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_animations=False,
        export_yup=True,
    )


def main() -> None:
    args = parse_args()
    input_path = Path(args.input).resolve()
    out_dir = Path(args.out_dir).resolve()
    bpy.ops.wm.open_mainfile(filepath=str(input_path))
    mesh_objects = [obj for obj in bpy.data.objects if obj.type == "MESH"]
    deform_targets = {"Core_Body", "OutfitA_Sleeves", "OutfitB_Gloves", "OutfitB_Jacket"}
    for obj in mesh_objects:
        if obj.name not in deform_targets:
            continue
        changed = deform_arms(obj)
        refine_sleeve_cuffs(obj)
        print(f"[RouteBRig] T-pose deform {obj.name:24s} changed_verts={changed}")

    for name, thickness, target in (
        ("OutfitA_Sleeves", 0.0018, 6000),
    ):
        obj = bpy.data.objects[name]
        add_solidify(obj, thickness)
        after = decimate_to(obj, target)
        print(f"[RouteBRig] Solidify+decimate {name:24s} -> {after} tris")

    arm = build_skeleton()
    for side in ("Left", "Right"):
        twist = arm.pose.bones[f"{side}ForearmTwist"]
        constraint = twist.constraints.new(type="COPY_ROTATION")
        constraint.name = "HandTwist_0.45"
        constraint.target = arm
        constraint.subtarget = f"{side}Hand"
        constraint.influence = 0.45
        constraint.target_space = "LOCAL"
        constraint.owner_space = "LOCAL"

    original_mesh_names = {obj.name for obj in mesh_objects}
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and obj.name not in original_mesh_names:
            bpy.data.objects.remove(obj, do_unlink=True)

    reports = {}
    for obj in mesh_objects:
        reports[obj.name] = assign_weights(obj, arm)
        print(
            f"[RouteBRig] Weights {obj.name:24s} "
            f"unweighted={reports[obj.name]['unweighted_vertices']} "
            f"groups={reports[obj.name]['vertex_groups']}"
        )

    core = [obj for obj in mesh_objects if obj.name.startswith("Core_")]
    outfit_a = [obj for obj in mesh_objects if obj.name.startswith("OutfitA_")]
    outfit_b = [obj for obj in mesh_objects if obj.name.startswith("OutfitB_")]
    blend_path = out_dir / "neeko_route_b_stage1_rigged.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    glb_a = out_dir / "route_b_outfitA_stage1_rigged.glb"
    glb_b = out_dir / "route_b_outfitB_stage1_rigged.glb"
    export_selection(core + outfit_a + [arm], glb_a)
    export_selection(core + outfit_b + [arm], glb_b)

    all_unweighted = sum(report["unweighted_vertices"] for report in reports.values())
    all_orphans = {name: report["orphaned_groups"] for name, report in reports.items() if report["orphaned_groups"]}
    all_shape_keys = {name: report["shape_keys"] for name, report in reports.items() if report["shape_keys"]}
    audit = {
        "bone_count": len(arm.data.bones),
        "bones": list(arm.data.bones.keys()),
        "objects": reports,
        "outfitA_triangles": sum(tri_count(obj) for obj in core + outfit_a),
        "outfitB_triangles": sum(tri_count(obj) for obj in core + outfit_b),
        "unweighted_vertices": all_unweighted,
        "orphaned_groups": all_orphans,
        "shape_keys": all_shape_keys,
        "outputs": [str(blend_path), str(glb_a), str(glb_b)],
    }
    audit_path = out_dir / "audit" / "stage1_rig_audit.json"
    audit_path.parent.mkdir(parents=True, exist_ok=True)
    audit_path.write_text(json.dumps(audit, indent=2, ensure_ascii=False), encoding="utf-8")
    if all_unweighted or all_orphans or all_shape_keys:
        raise RuntimeError(f"Stage 1 rig audit failed: unweighted={all_unweighted}, orphans={all_orphans}, shape_keys={all_shape_keys}")
    print(json.dumps({
        "blend": str(blend_path),
        "audit": str(audit_path),
        "bone_count": audit["bone_count"],
        "outfitA_triangles": audit["outfitA_triangles"],
        "outfitB_triangles": audit["outfitB_triangles"],
        "unweighted_vertices": all_unweighted,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
