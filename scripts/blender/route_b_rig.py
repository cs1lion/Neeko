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
import numpy as np
from mathutils import Matrix, Vector
from mathutils.kdtree import KDTree

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from route_b_prep import tail_control_vectors
DEFAULT_INPUT = REPO_ROOT / "assets" / "route-b" / "neeko_route_b_stage1a_prep.blend"
DEFAULT_OUT = REPO_ROOT / "assets" / "route-b"
SCALE = 1.355
A_CENTER_X = -0.0036
A_CENTER_Y = -0.0340
# Jacket torso/arm blend ramp, chosen by sweeping endpoints against the
# raised-arm face-stretch metric in route_b_render_verify.py. Values below 0.42
# tear the shoulder yoke (7-13 faces over 4x); values at 0.52 damp the stretch
# further but only by keeping the upper sleeve welded to the chest.
JACK = (0.085, 0.42, 1.02, 1.12)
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


def mirrored(v: Vector, sign: float) -> Vector:
    return Vector((sign * v.x, v.y, v.z))


def shoulder_joint() -> Vector:
    return Vector((0.100, 0.060, 1.030))


def elbow_joint() -> Vector:
    return Vector((0.205, 0.055, 0.915))


def wrist_joint() -> Vector:
    return Vector((0.300, 0.048, 0.822))


def hand_end() -> Vector:
    return Vector((0.375, 0.040, 0.745))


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


_ALBEDO_CACHE: dict[str, tuple[np.ndarray, int, int]] = {}


def albedo_array(obj: bpy.types.Object) -> tuple[np.ndarray, int, int] | None:
    if not obj.data.materials or obj.data.materials[0] is None:
        return None
    mat = obj.data.materials[0]
    if mat.node_tree is None:
        return None
    for node in mat.node_tree.nodes:
        if node.type != "TEX_IMAGE" or node.image is None:
            continue
        if node.image.colorspace_settings.name != "sRGB":
            continue
        if node.image.name not in _ALBEDO_CACHE:
            w, h = node.image.size
            pixels = np.empty(w * h * node.image.channels, dtype=np.float32)
            node.image.pixels.foreach_get(pixels)
            _ALBEDO_CACHE[node.image.name] = (pixels.reshape((h, w, node.image.channels)), w, h)
        return _ALBEDO_CACHE[node.image.name]
    return None


def is_fabric_uv(obj: bpy.types.Object, uv: tuple[float, float]) -> bool:
    data = albedo_array(obj)
    if data is None:
        return True
    arr, w, h = data
    x = min(w - 1, max(0, int(uv[0] * w)))
    y = min(h - 1, max(0, int(uv[1] * h)))
    r, g, b = (float(arr[y, x, i]) for i in range(3))
    return b > r * 1.06 and b > g * 1.01 and max(r, g, b) > 0.035


def capture_uv_kdtree(obj: bpy.types.Object, fabric_only: bool = True) -> tuple[KDTree, list[tuple[float, float]]]:
    uv_layer = obj.data.uv_layers.active
    if uv_layer is None:
        raise RuntimeError(f"{obj.name} has no active UV layer")
    vert_uv: list[tuple[float, float] | None] = [None] * len(obj.data.vertices)
    for loop in obj.data.loops:
        if vert_uv[loop.vertex_index] is None:
            uv = uv_layer.data[loop.index].uv
            vert_uv[loop.vertex_index] = (uv.x, uv.y)
    candidates = [
        index
        for index, uv in enumerate(vert_uv)
        if uv is not None and (not fabric_only or is_fabric_uv(obj, uv))
    ]
    if len(candidates) < 32:
        candidates = [index for index, uv in enumerate(vert_uv) if uv is not None]
    tree = KDTree(len(candidates))
    uvs: list[tuple[float, float]] = []
    for candidate_index, vertex_index in enumerate(candidates):
        tree.insert(obj.data.vertices[vertex_index].co, candidate_index)
        uvs.append(vert_uv[vertex_index] or (0.0, 0.0))
    tree.balance()
    return tree, uvs


def transferred_uv(tree: KDTree, uvs: list[tuple[float, float]], point: Vector) -> tuple[float, float]:
    _co, index, _dist = tree.find(point)
    return uvs[index]


def replace_mesh_object(old: bpy.types.Object, mesh: bpy.types.Mesh, collections: list[bpy.types.Collection]) -> bpy.types.Object:
    name = old.name
    bpy.data.objects.remove(old, do_unlink=True)
    obj = bpy.data.objects.new(name, mesh)
    for col in collections:
        col.objects.link(obj)
    return obj


def build_rig_sleeves(old: bpy.types.Object) -> bpy.types.Object:
    tree, uvs = capture_uv_kdtree(old)
    verts: list[Vector] = []
    faces: list[tuple[int, int, int]] = []
    rings = 28
    sides = 18
    for sign in (1.0, -1.0):
        offset = len(verts)
        for i in range(rings):
            t = i / float(rings - 1)
            x = sign * (0.150 + 0.405 * t)
            radius = 0.050 + 0.040 * smoothstep(0.0, 1.0, t)
            for j in range(sides):
                angle = 2.0 * math.pi * j / sides
                ruffle = 1.0 + 0.08 * math.sin(angle * 8.0) * (t ** 3)
                verts.append(Vector((x, math.cos(angle) * radius * ruffle, 1.040 + math.sin(angle) * radius * ruffle)))
        for i in range(rings - 1):
            for j in range(sides):
                a = offset + i * sides + j
                b = offset + i * sides + (j + 1) % sides
                c = offset + (i + 1) * sides + (j + 1) % sides
                d = offset + (i + 1) * sides + j
                faces.extend(((a, b, c), (a, c, d)))
    mesh = bpy.data.meshes.new("OutfitA_Sleeves_Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        uv.data[loop.index].uv = transferred_uv(tree, uvs, mesh.vertices[loop.vertex_index].co)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.materials.append(old.data.materials[0])
    return replace_mesh_object(old, mesh, list(old.users_collection))


def build_rig_skirt(old: bpy.types.Object, outfit: str) -> bpy.types.Object:
    tree, uvs = capture_uv_kdtree(old)
    waist_z = 0.940
    hem_z = 0.490 if outfit == "A" else 0.670
    hem_radius = 0.285 if outfit == "A" else 0.225
    rings = 16
    sides = 48
    layers = 2
    verts: list[Vector] = []
    faces: list[tuple[int, int, int]] = []
    for layer in range(layers):
        offset = len(verts)
        layer_scale = 1.0 if layer == 0 else 0.93
        layer_drop = 0.0 if layer == 0 else 0.018
        for i in range(rings):
            t = i / float(rings - 1)
            radius = (0.115 + (hem_radius - 0.115) * t) * layer_scale
            for j in range(sides):
                angle = 2.0 * math.pi * j / sides
                pleat = 1.0 + (0.055 if layer == 0 else 0.085) * math.cos(angle * 12.0)
                hem_wave = 0.010 * math.cos(angle * 6.0) * (t ** 2)
                verts.append(Vector((
                    math.cos(angle) * radius * pleat,
                    math.sin(angle) * radius * pleat * 0.88,
                    waist_z - (waist_z - hem_z) * t - layer_drop + hem_wave,
                )))
        for i in range(rings - 1):
            for j in range(sides):
                a = offset + i * sides + j
                b = offset + i * sides + (j + 1) % sides
                c = offset + (i + 1) * sides + (j + 1) % sides
                d = offset + (i + 1) * sides + j
                faces.extend(((a, b, c), (a, c, d)))
    mesh = bpy.data.meshes.new(f"Outfit{outfit}_Skirt_Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        uv.data[loop.index].uv = transferred_uv(tree, uvs, mesh.vertices[loop.vertex_index].co)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.materials.append(old.data.materials[0])
    return replace_mesh_object(old, mesh, list(old.users_collection))


def build_tail_material(tex_dir: Path) -> bpy.types.Material:
    """Fluffy tail carried by shading, not by a spiky silhouette.

    A low-poly tail with geometric tufts reads as lumps once the material is
    glossy, so the tube stays round and smooth and fur comes from fine axial
    strands (normal + albedo streaks), high broad roughness, and sheen for the
    fuzzy rim. U axis runs around the tail, V along its length.
    """
    tex_dir.mkdir(parents=True, exist_ok=True)
    width, height = 512, 1024
    v = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    u = np.linspace(0.0, 1.0, width, dtype=np.float32)[None, :]

    root = np.array([0.56, 0.43, 0.86], dtype=np.float32)
    tip = np.array([0.96, 0.66, 0.88], dtype=np.float32)
    # Gradient only varies along V, so broadcast it across the full map.
    rgb = np.zeros((height, width, 3), dtype=np.float32)
    rgb += (root[None, None, :] + (tip - root)[None, None, :] * v[:, None, :])

    # Strand pattern: many fine axial lines with slow wobble along the length.
    strands = (
        np.sin((u * 148.0 + v * 5.0 + 0.9 * np.sin(v * 22.0)) * 2.0 * math.pi)
        + 0.55 * np.sin((u * 211.0 - v * 3.0) * 2.0 * math.pi)
        + 0.35 * np.sin((u * 77.0 + v * 9.0) * 2.0 * math.pi)
    )
    strands = strands / strands.max()
    # Lighter root, slightly deeper tip so strands stay visible on the plume.
    depth = 0.10 + 0.06 * v  # (height, 1), broadcasts across U
    rgb = np.clip(rgb * (1.0 + depth * strands)[..., None], 0.0, 1.0)

    albedo_arr = np.ones((height, width, 4), dtype=np.float32)
    albedo_arr[:, :, :3] = rgb
    albedo_arr[:, :, 3] = 1.0

    # Fur is matte: high roughness with strand modulation, no metallic coat.
    rough = 0.72 + 0.14 * strands
    orm_arr = np.ones((height, width, 4), dtype=np.float32)
    orm_arr[:, :, 0] = 1.0
    orm_arr[:, :, 1] = np.clip(rough, 0.0, 1.0)
    orm_arr[:, :, 2] = 0.0

    # Axial grooves: perturb the U normal only, so highlights streak lengthwise.
    d_strand = (
        np.cos((u * 148.0 + v * 5.0 + 0.9 * np.sin(v * 22.0)) * 2.0 * math.pi) * 148.0
        + 0.55 * np.cos((u * 211.0 - v * 3.0) * 2.0 * math.pi) * 211.0
    )
    d_strand = d_strand / np.abs(d_strand).max()
    normal_arr = np.ones((height, width, 4), dtype=np.float32)
    normal_arr[:, :, 0] = np.clip(0.5 + 0.30 * d_strand, 0.0, 1.0)
    normal_arr[:, :, 1] = 0.5
    normal_arr[:, :, 2] = 1.0

    def save_array(name: str, array: np.ndarray, colorspace: str) -> bpy.types.Image:
        image = bpy.data.images.new(name, width=width, height=height, alpha=True)
        image.colorspace_settings.name = colorspace
        image.pixels.foreach_set(array.ravel())
        path = tex_dir / f"{name}.png"
        image.filepath_raw = str(path)
        image.file_format = "PNG"
        image.save()
        image.pack()
        return image

    albedo = save_array("RouteB_Tail_Albedo", albedo_arr, "sRGB")
    orm = save_array("RouteB_Tail_ORM", orm_arr, "Non-Color")
    normal = save_array("RouteB_Tail_Normal", normal_arr, "Non-Color")
    mat = bpy.data.materials.new("RouteB_Tail_FurPBR")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    # Sheen is what makes the silhouette read fuzzy at grazing angles; coat 0
    # removes the plastic specular that flattened the earlier attempt.
    bsdf.inputs["Sheen Weight"].default_value = 0.85
    bsdf.inputs["Sheen Roughness"].default_value = 0.32
    bsdf.inputs["Sheen Tint"].default_value = (1.0, 0.86, 0.95, 1.0)
    bsdf.inputs["Coat Weight"].default_value = 0.0
    bsdf.inputs["Subsurface Weight"].default_value = 0.04
    bsdf.inputs["Subsurface Radius"].default_value = (0.012, 0.006, 0.009)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex_a = nodes.new("ShaderNodeTexImage")
    tex_a.image = albedo
    links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])
    tex_orm = nodes.new("ShaderNodeTexImage")
    tex_orm.image = orm
    sep = nodes.new("ShaderNodeSeparateColor")
    links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    tex_n = nodes.new("ShaderNodeTexImage")
    tex_n.image = normal
    normal_map = nodes.new("ShaderNodeNormalMap")
    links.new(tex_n.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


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
        sh, el, wr, hd = (
            mirrored(shoulder_joint(), sign),
            mirrored(elbow_joint(), sign),
            mirrored(wrist_joint(), sign),
            mirrored(hand_end(), sign),
        )
        twist_mid = mirrored(
            Vector(((elbow_joint().x + wrist_joint().x) * 0.5, 0.05, (elbow_joint().z + wrist_joint().z) * 0.5)),
            sign,
        )
        add_bone(eb, f"{side}Shoulder", Vector((sign * 0.055, 0.020, 1.055)), sh, "UpperChest")
        add_bone(eb, f"{side}UpperArm", sh, el, f"{side}Shoulder", True)
        add_bone(eb, f"{side}LowerArm", el, wr, f"{side}UpperArm", True)
        add_bone(eb, f"{side}ForearmTwist", twist_mid, wr, f"{side}LowerArm")
        add_bone(eb, f"{side}Hand", wr, hd, f"{side}LowerArm", True)

        add_bone(eb, f"{side}UpperLeg", Vector((sign * 0.075, 0.0, 0.780)), Vector((sign * 0.085, 0.0, 0.430)), "Hips")
        add_bone(eb, f"{side}LowerLeg", Vector((sign * 0.085, 0.0, 0.430)), Vector((sign * 0.090, 0.0, 0.100)), f"{side}UpperLeg", True)
        add_bone(eb, f"{side}Foot", Vector((sign * 0.090, 0.0, 0.100)), Vector((sign * 0.090, -0.105, 0.030)), f"{side}LowerLeg", True)
        add_bone(eb, f"{side}Toes", Vector((sign * 0.090, -0.105, 0.030)), Vector((sign * 0.090, -0.150, 0.022)), f"{side}Foot", True)

        # Fingers continue along the measured A-pose hand direction.
        hand_dir = (hand_end() - wrist_joint()).normalized()
        finger_spread = {"Index": -0.020, "Middle": -0.007, "Ring": 0.006, "Little": 0.019}
        for finger, offset in finger_spread.items():
            base = wrist_joint() + Vector((0.0, offset, 0.0)) + hand_dir * 0.006
            mid = base + hand_dir * 0.026
            tip = mid + hand_dir * 0.022
            end = tip + hand_dir * 0.015
            add_bone(eb, f"{side}{finger}Proximal", Vector((sign * base.x, base.y, base.z)), Vector((sign * mid.x, mid.y, mid.z)), f"{side}Hand")
            add_bone(eb, f"{side}{finger}Intermediate", Vector((sign * mid.x, mid.y, mid.z)), Vector((sign * tip.x, tip.y, tip.z)), f"{side}{finger}Proximal", True)
            add_bone(eb, f"{side}{finger}Distal", Vector((sign * tip.x, tip.y, tip.z)), Vector((sign * end.x, end.y, end.z)), f"{side}{finger}Intermediate", True)
        thumb_base = wrist_joint() + Vector((0.0, -0.034, -0.004)) + hand_dir * 0.010
        thumb_mid = thumb_base + hand_dir * 0.020 + Vector((0.012, -0.010, 0.0))
        thumb_tip = thumb_mid + hand_dir * 0.017
        thumb_end = thumb_tip + hand_dir * 0.012
        add_bone(eb, f"{side}ThumbProximal", Vector((sign * thumb_base.x, thumb_base.y, thumb_base.z)), Vector((sign * thumb_mid.x, thumb_mid.y, thumb_mid.z)), f"{side}Hand")
        add_bone(eb, f"{side}ThumbIntermediate", Vector((sign * thumb_mid.x, thumb_mid.y, thumb_mid.z)), Vector((sign * thumb_tip.x, thumb_tip.y, thumb_tip.z)), f"{side}ThumbProximal", True)
        add_bone(eb, f"{side}ThumbDistal", Vector((sign * thumb_tip.x, thumb_tip.y, thumb_tip.z)), Vector((sign * thumb_end.x, thumb_end.y, thumb_end.z)), f"{side}ThumbIntermediate", True)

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
    tail_points = [base_a @ point for point in tail_control_vectors()]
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


def smooth_bone_weights(
    p: Vector,
    segments: list[tuple[str, Vector, Vector]],
    radius: float,
    power: float = 3.0,
    limit: int = 4,
) -> dict[str, float]:
    """Continuous nearest-bone weighting with a smooth radial falloff.

    Every weight is a continuous function of the vertex position, so two
    neighbouring vertices can never land on unrelated bones. Hard distance
    cutoffs previously stretched faces by 100-600x when the arm raised.
    """
    scored: list[tuple[float, str]] = []
    for name, a, b in segments:
        ab = b - a
        denom = ab.length_squared
        t = 0.0 if denom < 1e-12 else max(0.0, min(1.0, (p - a).dot(ab) / denom))
        dist = (p - (a + ab * t)).length
        if dist < radius:
            scored.append(((radius - dist) ** power, name))
    if not scored:
        best = min(
            ((closest_on_segment(p, a, b)[2], name) for name, a, b in segments),
            default=None,
        )
        return {best[1]: 1.0} if best else {}
    scored.sort(reverse=True)
    # Prune by relative magnitude instead of a fixed rank. Rank-based top-N
    # selection flips discontinuously when two bone distances swap order,
    # which re-introduced collar tearing after the 4-influence glTF cap.
    peak = scored[0][0]
    chosen = [(w, n) for w, n in scored if w >= peak * 0.14][:limit]
    total = sum(w for w, _ in chosen)
    return {name: weight / total for weight, name in chosen}


def chain_distance(p: Vector, segments: list[tuple[str, Vector, Vector]]) -> float:
    return min(closest_on_segment(p, a, b)[2] for _n, a, b in segments)


def blend_by_gain(rigid: dict[str, float], arm: dict[str, float], gain: float) -> dict[str, float]:
    """Mix a torso-dominant and an arm-dominant weight set by a continuous gain."""
    if gain <= 1e-4:
        return rigid
    if gain >= 1.0 - 1e-4:
        return arm
    out = {name: weight * (1.0 - gain) for name, weight in rigid.items()}
    for name, weight in arm.items():
        out[name] = out.get(name, 0.0) + weight * gain
    return out


def vertex_islands(obj: bpy.types.Object) -> list[set[int]]:
    """Connected vertex islands of a mesh (used to classify body regions)."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = [False] * len(bm.verts)
    islands: list[set[int]] = []
    for seed in bm.verts:
        if visited[seed.index]:
            continue
        stack = [seed]
        visited[seed.index] = True
        comp: set[int] = set()
        while stack:
            v = stack.pop()
            comp.add(v.index)
            for e in v.link_edges:
                other = e.other_vert(v)
                if not visited[other.index]:
                    visited[other.index] = True
                    stack.append(other)
        islands.append(comp)
    bm.free()
    return islands


def assign_weights(obj: bpy.types.Object, arm: bpy.types.Object) -> dict:
    for existing in list(obj.vertex_groups):
        obj.vertex_groups.remove(existing)
    bone_names = list(arm.data.bones.keys())
    groups = {name: obj.vertex_groups.new(name=name) for name in bone_names}

    torso = bone_segments(arm, ["Hips", "Spine", "Chest", "UpperChest", "Neck"])
    head_neck = bone_segments(arm, ["Head", "Neck"])
    arm_side: dict[str, list] = {}
    leg_side: dict[str, list] = {}
    for side in ("Left", "Right"):
        arm_side[side] = bone_segments(
            arm, [f"{side}Shoulder", f"{side}UpperArm", f"{side}LowerArm", f"{side}Hand"]
        )
        leg_side[side] = bone_segments(
            arm, [f"{side}UpperLeg", f"{side}LowerLeg", f"{side}Foot", f"{side}Toes"]
        )
    arm_all = [seg for side in ("Left", "Right") for seg in arm_side[side]]
    leg_all = [seg for side in ("Left", "Right") for seg in leg_side[side]]
    body_all = torso + arm_all + leg_all + head_neck
    garment_arm_all = torso + arm_all
    tail_all = bone_segments(arm, ["CatTail_01", "CatTail_02", "CatTail_03", "CatTail_04"]) + torso[:1]
    skirt_all = torso[:1] + leg_all[:2] + leg_all[4:6] + bone_segments(
        arm,
        [f"{sector}_{step:02d}" for sector, _angle in SKIRT_SECTORS for step in (1, 2)],
    )

    def weights_for(name: str, p: Vector, on_arm: bool = False) -> dict[str, float]:
        if name == "Core_Head":
            return smooth_bone_weights(p, head_neck, radius=0.16, power=2.0)
        if name in {"Core_Hair", "Core_Ahoge", "Core_CatEars", "Core_Hairpin_Chain", "OutfitB_Glasses"}:
            return {"Head": 1.0}
        if name == "Core_CatTail":
            return smooth_bone_weights(p, tail_all, radius=0.16, power=2.5)
        if name in {"OutfitA_Top_Collar"}:
            return smooth_bone_weights(p, torso, radius=0.16, power=2.5)
        if name in {"OutfitA_Sleeves", "OutfitB_Gloves"}:
            return smooth_bone_weights(p, garment_arm_all, radius=0.15, power=3.0)
        if name == "OutfitB_Jacket":
            # The jacket crosses the back centerline. Mixing both shoulders there
            # tore faces when only one arm raised, so the centre stays on the
            # torso and each flank follows its own side. The collar ridge above
            # the shoulder joint must never ride UpperArm, or it spikes upward.
            side = "Left" if p.x >= 0.0 else "Right"
            rigid = smooth_bone_weights(p, torso + head_neck, radius=0.16, power=2.5)
            arm_w = smooth_bone_weights(p, arm_side[side], radius=0.13, power=3.0)
            gain = smoothstep(JACK[0], JACK[1], abs(p.x)) * (1.0 - smoothstep(JACK[2], JACK[3], p.z))
            return blend_by_gain(rigid, arm_w, gain)
        if name in {"OutfitA_Skirt", "OutfitB_Skirt"}:
            return smooth_bone_weights(p, skirt_all, radius=0.30, power=2.5)
        if name in {"OutfitA_Garter", "OutfitB_Garter"}:
            return smooth_bone_weights(p, leg_all[:2] + leg_all[4:6] + torso[:1], radius=0.16, power=3.0)
        if name in {"OutfitA_Boots", "OutfitB_Boots"}:
            return smooth_bone_weights(p, leg_all, radius=0.16, power=3.0)
        # Structured garments and the torso must not partly follow the arm near
        # the centreline: the shoulder bone passes close to the collar, so pure
        # proximity gave centre vertices 50% UpperArm while their neighbours stayed
        # on UpperChest, tearing faces up to 80x when one arm raised.
        side = "Left" if p.x >= 0.0 else "Right"
        if on_arm:
            # Whole mesh islands (the mittens) ride the arm chain. In the A-pose
            # rest the mittens sit right beside the thighs, so any proximity blend
            # put Hand and UpperLeg weights on the same face and tore it ~500x
            # when the arm raised. Island classification makes the split total.
            return smooth_bone_weights(p, arm_side[side], radius=0.13, power=3.0)
        return smooth_bone_weights(p, torso + head_neck + leg_side[side], radius=0.13, power=3.0)

    accum: dict[str, tuple[list[int], list[float]]] = {name: ([], []) for name in bone_names}

    def emit(vi: int, weights: dict[str, float]) -> None:
        total = sum(weights.values())
        if total <= 1e-8:
            raise RuntimeError(f"Empty weights for {obj.name} vertex {vi}")
        # glTF/VRM allow at most 4 joint influences. Truncating here (largest
        # weights first) matches what the exporter would silently do, so the
        # audit reflects the skinning that actually ships.
        ranked = sorted(((w / total, n) for n, w in weights.items() if w > 1e-5), reverse=True)[:4]
        kept_total = sum(w for w, _ in ranked) or 1.0
        for value, name in ranked:
            verts, values = accum[name]
            verts.append(vi)
            values.append(value / kept_total)

    arm_island_flags = [False] * len(obj.data.vertices)
    if obj.name == "Core_Body":
        for island in vertex_islands(obj):
            pts = [obj.data.vertices[i].co for i in island]
            xs = [abs(v.x) for v in pts]
            zs = [v.z for v in pts]
            is_mitten = (
                min(xs) >= 0.150
                and min(zs) >= 0.520
                and max(zs) <= 0.960
                and len(island) <= 6000
            )
            if is_mitten:
                for i in island:
                    arm_island_flags[i] = True

    for vi, vert in enumerate(obj.data.vertices):
        emit(vi, weights_for(obj.name, vert.co, arm_island_flags[vi]))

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
    over_limit = 0
    for vert in obj.data.vertices:
        if not vert.groups or sum(group.weight for group in vert.groups) < 1e-5:
            unweighted += 1
        if len(vert.groups) > 4:
            over_limit += 1
    mn, mx = object_bbox(obj)
    return {
        "vertices": len(obj.data.vertices),
        "triangles": tri_count(obj),
        "vertex_groups": len(obj.vertex_groups),
        "unweighted_vertices": unweighted,
        "vertices_over_4_influences": over_limit,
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
    # Route B keeps the native Hunyuan A-pose. Forcing a T-pose tore the flared
    # sleeves into horizontal wings and smeared the atlas UVs; VRM/three-vrm
    # retargeting consumes A-pose rest skeletons directly.
    mesh_names = [obj.name for obj in mesh_objects]
    mesh_objects = [bpy.data.objects[name] for name in mesh_names]

    def clean_degenerate(obj: bpy.types.Object) -> int:
        import bmesh

        bm = bmesh.new()
        bm.from_mesh(obj.data)
        before = len(bm.faces)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)
        dead = [f for f in bm.faces if len(f.verts) < 3]
        if dead:
            bmesh.ops.delete(bm, geom=dead, context="FACES")
        bm.normal_update()
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()
        return before - len(obj.data.polygons)

    removed = 0
    for obj in mesh_objects:
        removed += clean_degenerate(obj)
    print(f"[RouteBRig] Removed {removed} degenerate faces across garments")

    tail = bpy.data.objects["Core_CatTail"]
    tail.data.materials.clear()
    tail.data.materials.append(build_tail_material(out_dir / "textures"))

    for name, thickness, target in ():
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
    over_limit = {name: report["vertices_over_4_influences"] for name, report in reports.items() if report["vertices_over_4_influences"]}
    audit = {
        "bone_count": len(arm.data.bones),
        "bones": list(arm.data.bones.keys()),
        "objects": reports,
        "outfitA_triangles": sum(tri_count(obj) for obj in core + outfit_a),
        "outfitB_triangles": sum(tri_count(obj) for obj in core + outfit_b),
        "unweighted_vertices": all_unweighted,
        "orphaned_groups": all_orphans,
        "shape_keys": all_shape_keys,
        "vertices_over_4_influences": over_limit,
        "outputs": [str(blend_path), str(glb_a), str(glb_b)],
    }
    audit_path = out_dir / "audit" / "stage1_rig_audit.json"
    audit_path.parent.mkdir(parents=True, exist_ok=True)
    audit_path.write_text(json.dumps(audit, indent=2, ensure_ascii=False), encoding="utf-8")
    if all_unweighted or all_orphans or all_shape_keys or over_limit:
        raise RuntimeError(
            f"Stage 1 rig audit failed: unweighted={all_unweighted}, orphans={all_orphans}, "
            f"shape_keys={all_shape_keys}, over_4_influences={over_limit}"
        )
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
