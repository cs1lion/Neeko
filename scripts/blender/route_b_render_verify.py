"""Render Route B Stage 1 verification sheets from the rigged blend."""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
INSPECTOR = Path(r"D:/Neeko-project/scripts/blender/inspect_hunyuan_asset.py")


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--input", default=str(REPO_ROOT / "assets" / "route-b" / "neeko_route_b_stage1_rigged.blend"))
    p.add_argument("--out-dir", default=str(REPO_ROOT / "assets" / "route-b" / "renders"))
    return p.parse_args(argv)


def load_inspector():
    spec = importlib.util.spec_from_file_location("route_b_inspector", INSPECTOR)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load inspector from {INSPECTOR}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def set_world_rotation(pose_bone, world_rotation: Quaternion) -> None:
    rest_rotation = pose_bone.bone.matrix_local.to_quaternion()
    local_rotation = rest_rotation.inverted() @ world_rotation @ rest_rotation
    pose_bone.rotation_mode = "XYZ"
    pose_bone.rotation_euler = local_rotation.to_euler("XYZ")


def set_world_orientation(pose_bone, desired_world_rotation: Quaternion) -> None:
    bpy.context.view_layer.update()
    rest_rotation = pose_bone.bone.matrix_local.to_quaternion()
    if pose_bone.parent is None:
        basis_rotation = rest_rotation.inverted() @ desired_world_rotation
    else:
        parent_rest = pose_bone.parent.bone.matrix_local.to_quaternion()
        parent_pose = pose_bone.parent.matrix.to_quaternion()
        basis_rotation = rest_rotation.inverted() @ parent_rest @ parent_pose.inverted() @ desired_world_rotation
    pose_bone.rotation_mode = "QUATERNION"
    pose_bone.rotation_quaternion = basis_rotation


def reset_pose(arm: bpy.types.Object) -> None:
    for pose_bone in arm.pose.bones:
        pose_bone.rotation_mode = "XYZ"
        pose_bone.matrix_basis.identity()


def clean_eval_objects() -> None:
    for obj in list(bpy.data.objects):
        if obj.name.startswith("Eval") or obj.name.startswith("_InspectPivot"):
            bpy.data.objects.remove(obj, do_unlink=True)
    for world in list(bpy.data.worlds):
        if world.name.startswith("EvalWorld") and world.users == 0:
            bpy.data.worlds.remove(world)


def evaluated_bbox(objects: list[bpy.types.Object]) -> dict:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        for corner in evaluated.bound_box:
            point = evaluated.matrix_world @ Vector(corner)
            for axis in range(3):
                mn[axis] = min(mn[axis], point[axis])
                mx[axis] = max(mx[axis], point[axis])
    return {"min": [round(v, 5) for v in mn], "max": [round(v, 5) for v in mx]}


def measure_stretch(arm: bpy.types.Object) -> dict:
    """Raise both arms and report the worst face-area inflation per mesh.

    Proximity-based weights used to put unrelated bones (Hand vs UpperLeg,
    Shoulder vs Neck) on the corners of the same triangle, which shredded the
    coarse native body mesh by 100-600x. This gate keeps that from coming back.
    """
    meshes = [
        o
        for o in bpy.data.objects
        if o.type == "MESH" and not o.name.startswith(("Eval", "Icosphere"))
    ]
    rest = {o.name: [poly.area for poly in o.data.polygons] for o in meshes}
    for side, angle in (("Left", -70.0), ("Right", 70.0)):
        set_world_orientation(
            arm.pose.bones[f"{side}UpperArm"],
            Quaternion((0.0, 1.0, 0.0), math.radians(angle)),
        )
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()

    report = {}
    for obj in meshes:
        areas = rest[obj.name]
        ev = obj.evaluated_get(deps)
        me = ev.to_mesh()
        worst = 0.0
        count = 0
        for i, poly in enumerate(me.polygons):
            # Sub-millimetre slivers inflate by huge ratios without being visible.
            if poly.area < 4e-4:
                continue
            if areas[i] <= 1e-9:
                continue
            ratio = poly.area / areas[i]
            worst = max(worst, ratio)
            if ratio > 4.0:
                count += 1
        report[obj.name] = {"worst_ratio": round(worst, 2), "faces_over_4x": count}
    for side in ("Left", "Right"):
        arm.pose.bones[f"{side}UpperArm"].rotation_quaternion.identity()
    return report


def main() -> None:
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(Path(args.input).resolve()))
    inspector = load_inspector()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    arm = bpy.data.objects["Neeko_RouteB_Humanoid"]
    # Measure both outfits before dropping Outfit B from the sheet renders.
    report: dict = {"arm_stretch": measure_stretch(arm)}
    reset_pose(arm)
    print("[RouteBStretch] " + json.dumps(report["arm_stretch"], ensure_ascii=False))

    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and obj.name.startswith("OutfitB_"):
            bpy.data.objects.remove(obj, do_unlink=True)
    meshes = [obj for obj in bpy.data.objects if obj.type == "MESH"]
    renders: dict = {}

    def render_pose(name: str) -> None:
        clean_eval_objects()
        bpy.context.view_layer.update()
        path = out_dir / f"stage1_{name}_verified.png"
        inspector.render_contact_sheet(path, 520, 780, 0.0)
        renders[name] = {
            "render": str(path),
            "bbox": evaluated_bbox(meshes),
            "pose": {
                bone.name: [round(math.degrees(value), 3) for value in bone.rotation_quaternion.to_euler()]
                if bone.rotation_mode == "QUATERNION"
                else [round(math.degrees(value), 3) for value in bone.rotation_euler]
                for bone in arm.pose.bones
                if any(abs(value) > 1e-6 for value in bone.rotation_euler)
            },
        }
        print(f"[RouteBRender] {name}: {path}")

    reset_pose(arm)
    render_pose("apose")

    reset_pose(arm)
    # Raise from the native A-pose rest to horizontal T, then counter-rotate the
    # forearms so the stress test measures shoulder/sleeve deformation only.
    set_world_orientation(
        arm.pose.bones["LeftUpperArm"],
        Quaternion((0.0, 1.0, 0.0), math.radians(-70)),
    )
    set_world_orientation(
        arm.pose.bones["RightUpperArm"],
        Quaternion((0.0, 1.0, 0.0), math.radians(70)),
    )
    bpy.context.view_layer.update()
    set_world_orientation(arm.pose.bones["LeftLowerArm"], Quaternion((1.0, 0.0, 0.0), math.radians(15)))
    set_world_orientation(arm.pose.bones["RightLowerArm"], Quaternion((1.0, 0.0, 0.0), math.radians(-15)))
    render_pose("arms_raised_twist")

    reset_pose(arm)
    set_world_rotation(arm.pose.bones["LeftUpperLeg"], Quaternion((1.0, 0.0, 0.0), math.radians(-74)))
    arm.pose.bones["LeftLowerLeg"].rotation_euler = (math.radians(18), 0.0, 0.0)
    for bone_name, angle in (
        ("Skirt_Front_L_01", -22.0),
        ("Skirt_Front_L_02", -18.0),
        ("Skirt_Side_L_01", -16.0),
        ("Skirt_Side_L_02", -12.0),
    ):
        set_world_rotation(arm.pose.bones[bone_name], Quaternion((1.0, 0.0, 0.0), math.radians(angle)))
    render_pose("high_leg_lift_skirt")

    reset_pose(arm)
    arm.pose.bones["CatTail_01"].rotation_euler = (0.0, math.radians(12), 0.0)
    arm.pose.bones["CatTail_02"].rotation_euler = (0.0, math.radians(18), 0.0)
    arm.pose.bones["CatTail_03"].rotation_euler = (0.0, math.radians(22), 0.0)
    render_pose("back_and_tail")

    report["renders"] = renders
    stretch = report["arm_stretch"]

    report_path = out_dir / "stage1_render_audit.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    bad = {
        name: data
        for name, data in stretch.items()
        if data["faces_over_4x"] > 0 or data["worst_ratio"] > 4.0
    }
    if bad:
        raise RuntimeError(f"Stage 1 stretch gate failed: {bad}")
    print(json.dumps({"audit": str(report_path), "renders": list(report)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
