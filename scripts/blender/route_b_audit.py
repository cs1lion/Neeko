"""Read-only structural audit for Hunyuan Route B source assets.

Outputs material node graphs and connected-component summaries for semantic
parts. It never writes to the source asset directory.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--components", action="append", default=[])
    return p.parse_args(argv)


def component_report(obj: bpy.types.Object, min_faces: int = 8) -> list[dict]:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    visited = [False] * len(bm.faces)
    comps: list[dict] = []
    for seed in bm.faces:
        if visited[seed.index]:
            continue
        stack = [seed]
        visited[seed.index] = True
        faces = []
        while stack:
            face = stack.pop()
            faces.append(face)
            for edge in face.edges:
                other = next((candidate for candidate in edge.link_faces if candidate != face), None)
                if other is not None and not visited[other.index]:
                    visited[other.index] = True
                    stack.append(other)
        if len(faces) < min_faces:
            continue
        center = sum((f.calc_center_median() for f in faces), Vector()) / len(faces)
        mn = Vector((1e9, 1e9, 1e9))
        mx = Vector((-1e9, -1e9, -1e9))
        for face in faces:
            for vert in face.verts:
                for axis in range(3):
                    mn[axis] = min(mn[axis], vert.co[axis])
                    mx[axis] = max(mx[axis], vert.co[axis])
        comps.append({
            "faces": len(faces),
            "center": [round(v, 5) for v in center],
            "bbox_min": [round(v, 5) for v in mn],
            "bbox_max": [round(v, 5) for v in mx],
        })
    bm.free()
    comps.sort(key=lambda item: item["faces"], reverse=True)
    return comps


def material_report(mat: bpy.types.Material) -> dict:
    nt = mat.node_tree
    if nt is None:
        return {"name": mat.name, "nodes": [], "links": []}
    nodes = []
    for node in nt.nodes:
        entry = {
            "name": node.name,
            "type": node.type,
            "inputs": {},
            "outputs": {},
        }
        for sock in node.inputs:
            if hasattr(sock, "default_value"):
                value = sock.default_value
                if isinstance(value, (int, float, str, bool)):
                    entry["inputs"][sock.name] = value
                elif hasattr(value, "__len__"):
                    entry["inputs"][sock.name] = [round(float(v), 5) for v in value]
            if sock.is_linked:
                entry["inputs"][sock.name] = {
                    "linked_from": f"{sock.links[0].from_node.name}.{sock.links[0].from_socket.name}"
                }
        for sock in node.outputs:
            if sock.is_linked:
                entry["outputs"][sock.name] = [
                    f"{link.to_node.name}.{link.to_socket.name}" for link in sock.links
                ]
        if node.type == "TEX_IMAGE" and node.image:
            entry["image"] = {
                "name": node.image.name,
                "size": list(node.image.size),
                "colorspace": node.image.colorspace_settings.name,
                "packed": node.image.packed_file is not None,
            }
        nodes.append(entry)
    links = [
        {
            "from": f"{link.from_node.name}.{link.from_socket.name}",
            "to": f"{link.to_node.name}.{link.to_socket.name}",
        }
        for link in nt.links
    ]
    return {"name": mat.name, "nodes": nodes, "links": links}


def main() -> None:
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(Path(args.input).resolve()))
    bpy.context.view_layer.update()
    meshes = {obj.name: obj for obj in bpy.data.objects if obj.type == "MESH"}
    report = {
        "input": str(Path(args.input).resolve()),
        "meshes": {
            name: {
                "verts": len(obj.data.vertices),
                "polys": len(obj.data.polygons),
                "attributes": [attr.name for attr in obj.data.attributes],
                "uv_layers": [uv.name for uv in obj.data.uv_layers],
                "materials": [mat.name if mat else None for mat in obj.data.materials],
            }
            for name, obj in sorted(meshes.items())
        },
        "materials": [material_report(mat) for mat in bpy.data.materials],
        "components": {
            name: component_report(meshes[name])
            for name in args.components
            if name in meshes
        },
    }
    out = Path(args.output).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({
        "output": str(out),
        "mesh_count": len(meshes),
        "material_count": len(bpy.data.materials),
        "component_parts": list(report["components"]),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
