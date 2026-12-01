"""Render the tail across a sway cycle to check fur shading holds while moving.

Fur carried by high-frequency normal stripes shimmers or moires once the
SpringBone tail swings, so this sheet captures several sway phases side by side.
"""

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
INSPECTOR = Path(r"D:/Neeko-project/scripts/blender/inspect_hunyuan_asset.py")
DEFAULT_INPUT = REPO_ROOT / "assets" / "route-b" / "neeko_route_b_stage1_rigged.blend"
DEFAULT_OUT = REPO_ROOT / "assets" / "route-b" / "renders"


def load_inspector():
    import importlib.util

    spec = importlib.util.spec_from_file_location("route_b_inspector", INSPECTOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def render_single(path: Path, width: int, height: int) -> None:
    """One camera view, not the 5-panel contact sheet (it nested inside itself)."""
    scene = bpy.context.scene
    for obj in list(bpy.data.objects):
        if obj.name.startswith(("SwayCam", "SwayTarget", "Eval", "_InspectPivot")):
            bpy.data.objects.remove(obj, do_unlink=True)
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.exposure = 0.0

    world = bpy.data.worlds.get("SwayWorld") or bpy.data.worlds.new("SwayWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.20, 0.22, 0.28, 1.0)
    bg.inputs[1].default_value = 0.85

    tail = bpy.data.objects["Core_CatTail"]
    coords = [tail.matrix_world @ v.co for v in tail.data.vertices]
    centre = sum(coords, Vector()) / len(coords)
    size = max(
        max(c[i] for c in coords) - min(c[i] for c in coords) for i in range(3)
    )
    for name, energy, loc in (
        ("SwayKey", 28.0, centre + Vector((size, -size, size * 0.6))),
        ("SwayFill", 12.0, centre + Vector((-size, -size * 0.8, 0.0))),
        ("SwayRim", 22.0, centre + Vector((0.0, size, size * 0.5))),
    ):
        data = bpy.data.lights.new(name, type="AREA")
        data.energy = energy * max(0.25, size)
        data.size = size * 1.4
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.location = loc
        direction = (centre - loc).normalized()
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    cam_data = bpy.data.cameras.new("SwayCam")
    cam_data.lens = 60.0
    cam = bpy.data.objects.new("SwayCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    target = bpy.data.objects.new("SwayTarget", None)
    scene.collection.objects.link(target)
    target.location = centre
    dist = size * 1.45
    cam.location = centre + Vector((-dist * 0.72, -dist * 0.72, dist * 0.10))
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def hide_non_tail() -> None:
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and obj.name != "Core_CatTail":
            bpy.data.objects.remove(obj, do_unlink=True)


def set_local_rotation(pose_bone, x_deg: float, z_deg: float) -> None:
    pose_bone.rotation_mode = "XYZ"
    pose_bone.rotation_euler = (math.radians(x_deg), 0.0, math.radians(z_deg))


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    inp = Path(argv[0]).resolve() if argv else DEFAULT_INPUT
    out_dir = Path(argv[1]).resolve() if len(argv) > 1 else DEFAULT_OUT
    out_dir.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.open_mainfile(filepath=str(inp))
    inspector = load_inspector()
    hide_non_tail()
    arm = bpy.data.objects["Neeko_RouteB_Humanoid"]
    chain = [f"CatTail_0{i}" for i in range(1, 5)]

    phases = [0.0, 0.30, 0.55, 0.80, 1.0]
    paths = []
    for k, p in enumerate(phases):
        for obj in list(bpy.data.objects):
            if obj.name.startswith("Eval") or obj.name.startswith("_InspectPivot"):
                bpy.data.objects.remove(obj, do_unlink=True)
        # Idle sway amplitudes only. An earlier pass used 16-43 deg per bone,
        # which no SpringBone idle reaches and which folded the tail into a knot,
        # so the sheet measured nothing real.
        for i, name in enumerate(chain):
            amp = 3.0 + 2.2 * i
            phase = p * 2.0 * math.pi + i * 0.5
            set_local_rotation(arm.pose.bones[name], 0.0, amp * math.sin(phase))
        bpy.context.view_layer.update()
        path = out_dir / f"tail_sway_{k}_phase{p:.2f}.png"
        render_single(path, 700, 700)
        paths.append((f"SWAY {p:.2f}", path))
        print(f"[RouteBSway] {path}")

    inspector.compose_contact_sheet(paths, out_dir / "tail_sway_sheet.png")
    print(f"[RouteBSway] sheet: {out_dir / 'tail_sway_sheet.png'}")


if __name__ == "__main__":
    main()
