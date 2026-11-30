"""Route B Stage 1a: native Hunyuan mesh preparation and PBR-preserving decimation.

This stage deliberately keeps Hunyuan's native head/body/hair and PBR maps.
It does not import VRoid geometry, does not create facial shape keys, and does
not modify the source asset directory.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_OUT = REPO_ROOT / "assets" / "route-b"
SCALE = 1.355
A_CENTER_X = -0.0036
A_CENTER_Y = -0.0340
B_CENTER_X = -0.0094
B_CENTER_Y = -0.0450


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--outfit-a", required=True)
    p.add_argument("--outfit-b", required=True)
    p.add_argument("--out-dir", default=str(DEFAULT_OUT))
    return p.parse_args(argv)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def tri_count(obj: bpy.types.Object) -> int:
    return sum(max(1, len(poly.vertices) - 2) for poly in obj.data.polygons)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def ensure_collection(name: str) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def move_to_collection(obj: bpy.types.Object, col: bpy.types.Collection) -> None:
    for old in list(obj.users_collection):
        old.objects.unlink(obj)
    col.objects.link(obj)


def remove_segmentation_attributes(obj: bpy.types.Object) -> None:
    for attr in list(obj.data.attributes):
        if attr.name.lower() == "color":
            obj.data.attributes.remove(attr)


def save_image_2k(img: bpy.types.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.scale(2048, 2048)
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    img.pack()


def image_array(img: bpy.types.Image) -> tuple[np.ndarray, int, int]:
    w, h = img.size
    pixels = np.empty(w * h * img.channels, dtype=np.float32)
    img.pixels.foreach_get(pixels)
    return pixels.reshape((h, w, img.channels)), w, h


def build_pbr_material(
    name: str,
    source_mat: bpy.types.Material,
    tex_dir: Path,
) -> tuple[bpy.types.Material, tuple[np.ndarray, int, int]]:
    nt = source_mat.node_tree
    if nt is None:
        raise RuntimeError(f"Material {source_mat.name} has no node tree")
    albedo = None
    orm = None
    normal = None
    for node in nt.nodes:
        if node.type != "TEX_IMAGE" or node.image is None:
            continue
        targets = {link.to_node.type for link in node.outputs[0].links}
        if "NORMAL_MAP" in targets:
            normal = node.image
        elif "SEPARATE_COLOR" in targets:
            orm = node.image
        elif node.image.colorspace_settings.name == "sRGB":
            albedo = node.image
    if not all((albedo, orm, normal)):
        raise RuntimeError(f"Could not resolve Albedo/ORM/Normal from {source_mat.name}")

    rgb_arr, rgb_w, rgb_h = image_array(albedo)
    albedo_path = tex_dir / f"{name}_albedo_2k.png"
    orm_path = tex_dir / f"{name}_orm_2k.png"
    normal_path = tex_dir / f"{name}_normal_2k.png"
    save_image_2k(albedo, albedo_path)
    save_image_2k(orm, orm_path)
    save_image_2k(normal, normal_path)
    albedo_2k = bpy.data.images.load(str(albedo_path), check_existing=False)
    orm_2k = bpy.data.images.load(str(orm_path), check_existing=False)
    normal_2k = bpy.data.images.load(str(normal_path), check_existing=False)
    albedo_2k.colorspace_settings.name = "sRGB"
    orm_2k.colorspace_settings.name = "Non-Color"
    normal_2k.colorspace_settings.name = "Non-Color"
    for image in (albedo_2k, orm_2k, normal_2k):
        image.pack()

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (520, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (220, 0)
    bsdf.inputs["IOR"].default_value = 1.5
    bsdf.inputs["Coat Weight"].default_value = 0.08
    bsdf.inputs["Coat Roughness"].default_value = 0.28
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_a = nodes.new("ShaderNodeTexImage")
    tex_a.image = albedo_2k
    tex_a.location = (-520, 180)
    links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nodes.new("ShaderNodeTexImage")
    tex_orm.image = orm_2k
    tex_orm.location = (-520, -40)
    sep = nodes.new("ShaderNodeSeparateColor")
    sep.location = (-260, -40)
    links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    tex_n = nodes.new("ShaderNodeTexImage")
    tex_n.image = normal_2k
    tex_n.location = (-520, -260)
    normal_map = nodes.new("ShaderNodeNormalMap")
    normal_map.location = (-260, -260)
    normal_map.inputs["Strength"].default_value = 1.0
    links.new(tex_n.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    return mat, (rgb_arr, rgb_w, rgb_h)


def import_preseg(
    path: Path,
    prefix: str,
    tex_dir: Path,
) -> tuple[dict[int, bpy.types.Object], bpy.types.Material, tuple[np.ndarray, int, int]]:
    old_objects = set(bpy.data.objects)
    old_images = set(bpy.data.images)
    old_materials = set(bpy.data.materials)
    bpy.ops.import_scene.gltf(filepath=str(path))
    new_objects = [obj for obj in bpy.data.objects if obj not in old_objects and obj.type == "MESH"]
    new_images = [img for img in bpy.data.images if img not in old_images]
    new_materials = [mat for mat in bpy.data.materials if mat not in old_materials]
    if not new_materials:
        raise RuntimeError(f"No material imported from {path}")
    mat, rgb = build_pbr_material(f"{prefix}_NativePBR", new_materials[0], tex_dir)
    parts: dict[int, bpy.types.Object] = {}
    for obj in new_objects:
        idx = int(obj.name.split("_")[-1].split(".")[0])
        obj.name = f"{prefix}_part_{idx:02d}"
        remove_segmentation_attributes(obj)
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        parts[idx] = obj
    for old_mat in new_materials:
        if old_mat.users == 0:
            bpy.data.materials.remove(old_mat)
    return parts, mat, rgb


def extract_faces(
    src: bpy.types.Object,
    name: str,
    predicate,
    col: bpy.types.Collection,
) -> bpy.types.Object:
    mesh = src.data.copy()
    mesh.name = f"{name}_Mesh"
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    delete = [face for face in bm.faces if not predicate(face.calc_center_median())]
    if delete:
        bmesh.ops.delete(bm, geom=delete, context="FACES")
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return obj


def join_objects(objs: list[bpy.types.Object], name: str, col: bpy.types.Collection) -> bpy.types.Object:
    objs = [obj for obj in objs if obj is not None]
    if not objs:
        raise RuntimeError(f"No objects to join for {name}")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    move_to_collection(obj, col)
    return obj


def filter_components(obj: bpy.types.Object, keep_component) -> None:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    visited = [False] * len(bm.faces)
    delete: list[bmesh.types.BMFace] = []
    for seed in bm.faces:
        if visited[seed.index]:
            continue
        stack = [seed]
        visited[seed.index] = True
        comp: list[bmesh.types.BMFace] = []
        while stack:
            face = stack.pop()
            comp.append(face)
            for edge in face.edges:
                for candidate in edge.link_faces:
                    if candidate != face and not visited[candidate.index]:
                        visited[candidate.index] = True
                        stack.append(candidate)
        if not keep_component(comp):
            delete.extend(comp)
    if delete:
        bmesh.ops.delete(bm, geom=delete, context="FACES")
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def is_skin_rgb(rgb: tuple[float, float, float]) -> bool:
    r, g, b = rgb
    return r > 0.42 and g > 0.24 and r > g * 1.08 and g > b * 1.02 and (r - b) > 0.08


def filter_b_garter(obj: bpy.types.Object, rgb: tuple[np.ndarray, int, int]) -> None:
    arr, w, h = rgb
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    uv = bm.loops.layers.uv.active
    delete = []
    for face in bm.faces:
        center = face.calc_center_median()
        if center.z > 0.505:
            delete.append(face)
            continue
        u = sum(loop[uv].uv.x for loop in face.loops) / len(face.loops)
        v = sum(loop[uv].uv.y for loop in face.loops) / len(face.loops)
        px = min(w - 1, max(0, int(u * w)))
        py = min(h - 1, max(0, int(v * h)))
        if is_skin_rgb(tuple(float(c) for c in arr[py, px, :3])):
            delete.append(face)
    if delete:
        bmesh.ops.delete(bm, geom=delete, context="FACES")
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def transform_mesh(obj: bpy.types.Object, matrix: Matrix) -> None:
    for vert in obj.data.vertices:
        vert.co = matrix @ vert.co
    obj.data.update()


def decimate_to(obj: bpy.types.Object, target: int) -> int:
    current = tri_count(obj)
    if current <= target:
        return current
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new(name="RouteB_Decimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = max(0.01, min(0.98, target / float(current)))
    mod.use_collapse_triangulate = True
    mod.delimit = {"UV"}
    bpy.ops.object.modifier_apply(modifier=mod.name)
    after = tri_count(obj)
    if after > int(target * 1.25):
        mod = obj.modifiers.new(name="RouteB_Decimate_Finish", type="DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = max(0.01, min(0.95, target / float(after)))
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
        after = tri_count(obj)
    return after


# Single source of truth for the tail, in Hunyuan source space (z up, +y back).
# Both the mesh builder and route_b_rig.py read these, so they cannot drift.
#
# The centreline is authored, not auto-extracted: the source `part_3` tail is
# ~1800-vertex fur clumps with an extra fork, so neither a PCA fit nor a
# skeleton walk recovers a clean axis (both produced a folded, knotted tail).
# Magnitudes come from route_b_measure_tail.py: the real tail spans z 0.26-0.58
# and y 0.02-0.33 with a perpendicular radius of 0.019-0.039. The shape keeps
# one prong and sweeps up into the plume, matching the source figure minus fork.
TAIL_CONTROLS = [
    (-0.015, 0.029, 0.554),
    (0.000, 0.094, 0.482),
    (0.020, 0.176, 0.412),
    (0.062, 0.248, 0.348),
    (0.128, 0.284, 0.306),
    (0.192, 0.280, 0.312),
    (0.236, 0.256, 0.362),
    (0.252, 0.232, 0.428),
]

# Slim root -> fat plume -> rounded point. The source end is a teardrop: it
# swells to ~0.045 mid-plume and then tapers to a soft tip. Closing a uniform
# tube with a dome instead reads as a sausage.
TAIL_RADII = [0.019, 0.023, 0.028, 0.034, 0.040, 0.044, 0.037, 0.017]


def tail_control_vectors() -> list[Vector]:
    return [Vector(point) for point in TAIL_CONTROLS]


def tail_radius_at(t: float) -> float:
    """Linear interpolation over the measured radius profile (source space)."""
    pos = max(0.0, min(1.0, t)) * (len(TAIL_RADII) - 1)
    i = min(len(TAIL_RADII) - 2, int(pos))
    f = pos - i
    return TAIL_RADII[i] * (1.0 - f) + TAIL_RADII[i + 1] * f


def _hash_noise(i: int, j: int) -> float:
    """Deterministic 0..1 value noise so fur tufts stay irregular but reproducible."""
    n = (i * 73856093) ^ (j * 19349663)
    return ((n * 1103515245 + 12345) >> 7 & 0xFFFF) / 65535.0


def build_native_pbr_tail(src: bpy.types.Object, col: bpy.types.Collection) -> bpy.types.Object:
    uv_layer = src.data.uv_layers.active
    controls = tail_control_vectors()

    def distance_to_path(point: Vector) -> float:
        best = 1e9
        for a, b in zip(controls, controls[1:]):
            ab = b - a
            t = max(0.0, min(1.0, (point - a).dot(ab) / max(1e-12, ab.length_squared)))
            best = min(best, (point - (a + ab * t)).length)
        return best

    uv_coords = [
        loop.uv
        for loop_index, loop in enumerate(uv_layer.data)
        if distance_to_path(src.data.vertices[src.data.loops[loop_index].vertex_index].co) < 0.085
    ]
    if not uv_coords:
        uv_coords = [loop.uv for loop in uv_layer.data]
    u_min = min(uv.x for uv in uv_coords)
    u_max = max(uv.x for uv in uv_coords)
    v_min = min(uv.y for uv in uv_coords)
    v_max = max(uv.y for uv in uv_coords)

    def catmull(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
        t2 = t * t
        t3 = t2 * t
        return 0.5 * (
            (2.0 * p1)
            + (-p0 + p2) * t
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
        )

    rings = 48
    sides = 25
    centers: list[Vector] = []
    for i in range(rings):
        t = i / float(rings - 1)
        scaled = t * (len(controls) - 1)
        idx = min(len(controls) - 2, int(scaled))
        local = scaled - idx
        p0 = controls[max(0, idx - 1)]
        p1 = controls[idx]
        p2 = controls[idx + 1]
        p3 = controls[min(len(controls) - 1, idx + 2)]
        centers.append(catmull(p0, p1, p2, p3, local))

    verts: list[Vector] = []
    ring_verts = len(centers) * 0  # filled after the tube rings are built
    last_frame: dict[str, Vector] = {}
    for i, center in enumerate(centers):
        t = i / float(rings - 1)
        tangent = (centers[min(rings - 1, i + 1)] - centers[max(0, i - 1)]).normalized()
        reference = Vector((0.0, 0.0, 1.0))
        if abs(tangent.dot(reference)) > 0.92:
            reference = Vector((0.0, 1.0, 0.0))
        normal = tangent.cross(reference).normalized()
        binormal = tangent.cross(normal).normalized()
        # Measured profile: slim root, fat mid-length bulge, a slight waist,
        # then a second swell for the tufted tip.
        radius = tail_radius_at(t)
        for j in range(sides):
            angle = 2.0 * math.pi * j / sides
            # A fluffy silhouette needs many small, irregular tufts. A handful of
            # large angular sine lobes reads as a pomegranate, so use high
            # circumferential frequencies plus per-vertex hash jitter and taper
            # the displacement to nothing at the very tip for a round cap.
            # Geometric fur stayed subtle: a spiky silhouette reads as lumps on a
            # glossy material, so fluff is carried by shading instead (see
            # build_tail_material). Keep only a gentle irregular wobble here.
            tuft = (
                0.30 * math.sin(angle * 17.0 + t * 5.0)
                + 0.22 * math.sin(angle * 29.0 - t * 8.0)
                + 0.48 * _hash_noise(j, i)
                - 0.26
            )
            amount = radius * 0.10 * tuft
            amount *= 1.0 - smoothstep(0.95, 1.0, t)
            axial = 0.55 * amount
            radial_dir = normal * math.cos(angle) + binormal * math.sin(angle)
            verts.append(center + radial_dir * (radius + amount) + tangent * axial)
        if i == rings - 1:
            last_frame.update(tangent=tangent, normal=normal, binormal=binormal, center=center)
            radius_last = radius
    ring_verts = len(verts)
    tangent_last = last_frame["tangent"]
    normal_last = last_frame["normal"]
    binormal_last = last_frame["binormal"]

    # Close the plume into a rounded dome instead of a flat n-gon disc, which
    # read as a cut pipe on the previous pass.
    cap_rings = 7
    for k in range(1, cap_rings + 1):
        f = k / float(cap_rings + 1)
        r = math.cos(f * math.pi * 0.5)
        z = math.sin(f * math.pi * 0.5)
        centre = centers[-1] + tangent_last * (radius_last * 1.35 * z)
        for j in range(sides):
            angle = 2.0 * math.pi * j / sides
            radial_dir = normal_last * math.cos(angle) + binormal_last * math.sin(angle)
            verts.append(centre + radial_dir * radius_last * r)

    faces = []
    for i in range(rings - 1):
        for j in range(sides):
            a = i * sides + j
            b = i * sides + (j + 1) % sides
            c = (i + 1) * sides + (j + 1) % sides
            d = (i + 1) * sides + j
            faces.append((a, b, c, d))
    # Dome rings occupy [ring_verts, ring_verts + cap_rings*sides); the strip
    # only spans adjacent rings, and the final ring fans into the apex.
    for k in range(cap_rings - 1):
        base = ring_verts + k * sides
        nxt = ring_verts + (k + 1) * sides
        for j in range(sides):
            a = base + j
            b = base + (j + 1) % sides
            c = nxt + (j + 1) % sides
            d = nxt + j
            faces.append((a, b, c, d))
    apex = len(verts)
    verts.append(centers[-1] + tangent_last * (radius_last * 1.35))
    dome_last = ring_verts + (cap_rings - 1) * sides
    for j in range(sides):
        faces.append((dome_last + j, dome_last + (j + 1) % sides, apex))
    faces.append(tuple(reversed(range(sides))))

    mesh = bpy.data.meshes.new("Core_CatTail_Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    total_rings = rings + cap_rings
    for poly in mesh.polygons:
        for loop in poly.loop_indices:
            vert_idx = mesh.loops[loop].vertex_index
            if vert_idx == apex:
                uv.data[loop].uv = (u_min + 0.5 * (u_max - u_min), v_max)
                continue
            ring = min(vert_idx // sides, total_rings - 1)
            side = vert_idx % sides
            u = u_min + (side / sides) * max(1e-5, u_max - u_min)
            v = v_min + (ring / float(total_rings - 1)) * max(1e-5, v_max - v_min)
            uv.data[loop].uv = (u, v)
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new("Core_CatTail", mesh)
    col.objects.link(obj)
    mesh.materials.append(src.data.materials[0])
    return obj


def delete_objects(objs) -> None:
    for obj in objs:
        if obj is not None and obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)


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
    path_a = Path(args.outfit_a).resolve()
    path_b = Path(args.outfit_b).resolve()
    out_dir = Path(args.out_dir).resolve()
    tex_dir = out_dir / "textures"
    tex_dir.mkdir(parents=True, exist_ok=True)
    clear_scene()

    source_hashes = {str(path_a): sha256(path_a), str(path_b): sha256(path_b)}
    core_col = ensure_collection("Core_NativeHunyuan")
    a_col = ensure_collection("OutfitA_OffDutyOrnate")
    b_col = ensure_collection("OutfitB_WorkHoloTech")

    a, mat_a, rgb_a = import_preseg(path_a, "OutfitA", tex_dir)
    head = extract_faces(a[13], "Core_Head", lambda c: c.z >= 0.86, core_col)
    body = extract_faces(a[13], "Core_Body", lambda c: c.z < 0.86, core_col)
    ahoge = extract_faces(a[15], "Core_Ahoge", lambda c: c.z > 1.066 and abs(c.x) < 0.055, core_col)
    hair = extract_faces(a[15], "Core_Hair", lambda c: not (c.z > 1.066 and abs(c.x) < 0.055), core_col)
    ears = join_objects([a[0], a[5]], "Core_CatEars", core_col)
    hairpin = a[9]
    hairpin.name = "Core_Hairpin_Chain"
    move_to_collection(hairpin, core_col)
    tail = build_native_pbr_tail(a[3], core_col)

    top_a = extract_faces(
        a[6],
        "OutfitA_Top_Collar",
        lambda c: c.z >= 0.692 and abs(c.x - A_CENTER_X) <= 0.108 and not (c.y > 0.032 and c.z < 0.720),
        a_col,
    )
    skirt_a = extract_faces(
        a[6],
        "OutfitA_Skirt",
        lambda c: c.z < 0.692 or (c.y > 0.032 and c.z < 0.720),
        a_col,
    )
    sleeves_a = join_objects([a[4], a[7], a[8], a[11]], "OutfitA_Sleeves", a_col)
    garter_a = join_objects([a[10], a[12]], "OutfitA_Garter", a_col)
    boots_a = join_objects([a[1], a[2], a[14]], "OutfitA_Boots", a_col)
    delete_objects([a[3], a[13], a[15], a[6]])

    b, mat_b, rgb_b = import_preseg(path_b, "OutfitB", tex_dir)

    def b_jacket_predicate(c: Vector) -> bool:
        if c.z >= 0.708:
            return True
        if c.z < 0.632:
            return False
        threshold = 0.092 + max(0.0, (0.705 - c.z) * 0.48)
        return abs(c.x - B_CENTER_X) > threshold

    jacket_raw = extract_faces(b[16], "OutfitB_Jacket_Raw", b_jacket_predicate, b_col)
    skirt_raw = extract_faces(b[16], "OutfitB_Skirt_Raw", lambda c: not b_jacket_predicate(c), b_col)
    filter_components(jacket_raw, lambda comp: max(face.calc_center_median().z for face in comp) > 0.75)
    filter_components(skirt_raw, lambda comp: min(face.calc_center_median().z for face in comp) < 0.63)
    jacket_b = join_objects([jacket_raw, b[5]], "OutfitB_Jacket", b_col)
    skirt_b = join_objects([skirt_raw, b[10]], "OutfitB_Skirt", b_col)
    gloves_b = join_objects([b[11], b[7], b[12], b[13]], "OutfitB_Gloves", b_col)
    garter_b = b[15]
    garter_b.name = "OutfitB_Garter"
    move_to_collection(garter_b, b_col)
    filter_b_garter(garter_b, rgb_b)
    boot_b_l = extract_faces(b[14], "OutfitB_Boot_L", lambda c: c.z <= 0.172 and c.x > 0.0, b_col)
    boots_b = join_objects([boot_b_l, b[9]], "OutfitB_Boots", b_col)
    glasses_b = b[1]
    glasses_b.name = "OutfitB_Glasses"
    move_to_collection(glasses_b, b_col)
    delete_objects([b[0], b[2], b[3], b[4], b[6], b[8], b[14], b[16]])

    base_a = (
        Matrix.Translation((0.0, -A_CENTER_Y * SCALE, 0.0))
        @ Matrix.Diagonal((SCALE, SCALE, SCALE, 1.0))
        @ Matrix.Translation((-A_CENTER_X, -A_CENTER_Y, 0.0))
    )
    base_b = (
        Matrix.Translation((0.0, 0.004 - B_CENTER_Y * SCALE, 0.0))
        @ Matrix.Diagonal((SCALE, SCALE, SCALE, 1.0))
        @ Matrix.Translation((-B_CENTER_X, -B_CENTER_Y, 0.0))
    )
    core_objects = [head, body, hair, ahoge, ears, hairpin, tail]
    a_objects = [top_a, skirt_a, sleeves_a, garter_a, boots_a]
    b_objects = [jacket_b, skirt_b, gloves_b, garter_b, boots_b, glasses_b]
    for obj in core_objects + a_objects:
        transform_mesh(obj, base_a)
    for obj in b_objects:
        transform_mesh(obj, base_b)

    targets = {
        "Core_Head": 12000,
        "Core_Body": 9000,
        "Core_Hair": 10000,
        "Core_Ahoge": 500,
        "Core_CatEars": 1500,
        "Core_Hairpin_Chain": 800,
        # Generate at final density: decimating the dome flattens the rounded
        # tip and erases the fur wobble, so the budget matches what we build.
        "Core_CatTail": 2700,
        "OutfitA_Top_Collar": 4000,
        "OutfitA_Skirt": 6500,
        "OutfitA_Sleeves": 4000,
        "OutfitA_Garter": 700,
        "OutfitA_Boots": 3000,
        "OutfitB_Jacket": 6000,
        "OutfitB_Skirt": 5000,
        "OutfitB_Gloves": 1800,
        "OutfitB_Garter": 600,
        "OutfitB_Boots": 3000,
        "OutfitB_Glasses": 700,
    }
    for obj in core_objects + a_objects + b_objects:
        before = tri_count(obj)
        after = decimate_to(obj, targets[obj.name])
        print(f"[RouteBPrep] {obj.name:24s} {before:7d} -> {after:6d} tris (target {targets[obj.name]})")

    for obj in core_objects + a_objects:
        obj.data.materials.clear()
        obj.data.materials.append(mat_a)
    for obj in b_objects:
        obj.data.materials.clear()
        obj.data.materials.append(mat_b)

    bpy.context.view_layer.update()
    blend_path = out_dir / "neeko_route_b_stage1a_prep.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    export_selection(core_objects + a_objects, out_dir / "route_b_outfitA_stage1a_prep.glb")
    export_selection(core_objects + b_objects, out_dir / "route_b_outfitB_stage1a_prep.glb")

    def object_report(obj: bpy.types.Object) -> dict:
        coords = [vert.co for vert in obj.data.vertices]
        mn = [min(coords, key=lambda p: p[i])[i] for i in range(3)]
        mx = [max(coords, key=lambda p: p[i])[i] for i in range(3)]
        return {
            "triangles": tri_count(obj),
            "vertices": len(obj.data.vertices),
            "bbox_min": [round(v, 5) for v in mn],
            "bbox_max": [round(v, 5) for v in mx],
            "shape_keys": len(obj.data.shape_keys.key_blocks) if obj.data.shape_keys else 0,
            "materials": [mat.name for mat in obj.data.materials],
        }

    report = {
        "source_sha256": source_hashes,
        "source_unchanged": {path: sha256(Path(path)) == digest for path, digest in source_hashes.items()},
        "scale": SCALE,
        "objects": {obj.name: object_report(obj) for obj in core_objects + a_objects + b_objects},
        "outfitA_triangles": sum(tri_count(obj) for obj in core_objects + a_objects),
        "outfitB_triangles": sum(tri_count(obj) for obj in core_objects + b_objects),
        "outputs": [str(blend_path), str(out_dir / "route_b_outfitA_stage1a_prep.glb"), str(out_dir / "route_b_outfitB_stage1a_prep.glb")],
    }
    report_path = out_dir / "audit" / "stage1a_prep_audit.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({
        "blend": str(blend_path),
        "audit": str(report_path),
        "outfitA_triangles": report["outfitA_triangles"],
        "outfitB_triangles": report["outfitB_triangles"],
        "source_unchanged": report["source_unchanged"],
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
