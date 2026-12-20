"""Batch retarget Mixamo FBX animations onto Neeko's VRM 1.0 skeleton and export pure .vrma clips.

Usage (headless Blender 5.3+):
  blender.exe --background --python scripts/retarget_mocap_to_vrma.py -- --config scripts/retarget_config.json
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
from pathlib import Path
from typing import Any

import bpy
from mathutils import Matrix, Quaternion, Vector


# Ordered parent-to-child VRM 1.0 humanoid bone list (matches Vrm1HumanBonesPropertyGroup attributes)
VRM_HUMANOID_ORDER: tuple[str, ...] = (
    "hips",
    "spine",
    "chest",
    "upper_chest",
    "neck",
    "head",
    "left_shoulder",
    "left_upper_arm",
    "left_lower_arm",
    "left_hand",
    "left_thumb_metacarpal",
    "left_thumb_proximal",
    "left_thumb_distal",
    "left_index_proximal",
    "left_index_intermediate",
    "left_index_distal",
    "left_middle_proximal",
    "left_middle_intermediate",
    "left_middle_distal",
    "left_ring_proximal",
    "left_ring_intermediate",
    "left_ring_distal",
    "left_little_proximal",
    "left_little_intermediate",
    "left_little_distal",
    "right_shoulder",
    "right_upper_arm",
    "right_lower_arm",
    "right_hand",
    "right_thumb_metacarpal",
    "right_thumb_proximal",
    "right_thumb_distal",
    "right_index_proximal",
    "right_index_intermediate",
    "right_index_distal",
    "right_middle_proximal",
    "right_middle_intermediate",
    "right_middle_distal",
    "right_ring_proximal",
    "right_ring_intermediate",
    "right_ring_distal",
    "right_little_proximal",
    "right_little_intermediate",
    "right_little_distal",
    "left_upper_leg",
    "left_lower_leg",
    "left_foot",
    "left_toes",
    "right_upper_leg",
    "right_lower_leg",
    "right_foot",
    "right_toes",
)

VRM_PARENT_MAP: dict[str, str | None] = {
    "hips": None,
    "spine": "hips",
    "chest": "spine",
    "upper_chest": "chest",
    "neck": "upper_chest",
    "head": "neck",
    "left_shoulder": "upper_chest",
    "left_upper_arm": "left_shoulder",
    "left_lower_arm": "left_upper_arm",
    "left_hand": "left_lower_arm",
    "right_shoulder": "upper_chest",
    "right_upper_arm": "right_shoulder",
    "right_lower_arm": "right_upper_arm",
    "right_hand": "right_lower_arm",
    "left_upper_leg": "hips",
    "left_lower_leg": "left_upper_leg",
    "left_foot": "left_lower_leg",
    "left_toes": "left_foot",
    "right_upper_leg": "hips",
    "right_lower_leg": "right_upper_leg",
    "right_foot": "right_lower_leg",
    "right_toes": "right_foot",
}

for _side in ("left", "right"):
    _hand = f"{_side}_hand"
    VRM_PARENT_MAP[f"{_side}_thumb_metacarpal"] = _hand
    VRM_PARENT_MAP[f"{_side}_thumb_proximal"] = f"{_side}_thumb_metacarpal"
    VRM_PARENT_MAP[f"{_side}_thumb_distal"] = f"{_side}_thumb_proximal"
    for _finger in ("index", "middle", "ring", "little"):
        VRM_PARENT_MAP[f"{_side}_{_finger}_proximal"] = _hand
        VRM_PARENT_MAP[f"{_side}_{_finger}_intermediate"] = f"{_side}_{_finger}_proximal"
        VRM_PARENT_MAP[f"{_side}_{_finger}_distal"] = f"{_side}_{_finger}_intermediate"

# Normalized (lowercase, prefix-stripped) Mixamo bone names -> VRM 1.0 attribute names
MIXAMO_TO_VRM: dict[str, str] = {
    "hips": "hips",
    "pelvis": "hips",
    "spine": "spine",
    "spine1": "chest",
    "spine2": "upper_chest",
    "chest": "chest",
    "upperchest": "upper_chest",
    "neck": "neck",
    "head": "head",
    "leftshoulder": "left_shoulder",
    "leftarm": "left_upper_arm",
    "leftupperarm": "left_upper_arm",
    "leftforearm": "left_lower_arm",
    "leftlowerarm": "left_lower_arm",
    "lefthand": "left_hand",
    "rightshoulder": "right_shoulder",
    "rightarm": "right_upper_arm",
    "rightupperarm": "right_upper_arm",
    "rightforearm": "right_lower_arm",
    "rightlowerarm": "right_lower_arm",
    "righthand": "right_hand",
    "leftupleg": "left_upper_leg",
    "leftupperleg": "left_upper_leg",
    "leftleg": "left_lower_leg",
    "leftlowerleg": "left_lower_leg",
    "leftfoot": "left_foot",
    "lefttoebase": "left_toes",
    "lefttoes": "left_toes",
    "rightupleg": "right_upper_leg",
    "rightupperleg": "right_upper_leg",
    "rightleg": "right_lower_leg",
    "rightlowerleg": "right_lower_leg",
    "rightfoot": "right_foot",
    "righttoebase": "right_toes",
    "righttoes": "right_toes",
    "lefthandthumb1": "left_thumb_metacarpal",
    "lefthandthumb2": "left_thumb_proximal",
    "lefthandthumb3": "left_thumb_distal",
    "lefthandindex1": "left_index_proximal",
    "lefthandindex2": "left_index_intermediate",
    "lefthandindex3": "left_index_distal",
    "lefthandmiddle1": "left_middle_proximal",
    "lefthandmiddle2": "left_middle_intermediate",
    "lefthandmiddle3": "left_middle_distal",
    "lefthandring1": "left_ring_proximal",
    "lefthandring2": "left_ring_intermediate",
    "lefthandring3": "left_ring_distal",
    "lefthandpinky1": "left_little_proximal",
    "lefthandpinky2": "left_little_intermediate",
    "lefthandpinky3": "left_little_distal",
    "righthandthumb1": "right_thumb_metacarpal",
    "righthandthumb2": "right_thumb_proximal",
    "righthandthumb3": "right_thumb_distal",
    "righthandindex1": "right_index_proximal",
    "righthandindex2": "right_index_intermediate",
    "righthandindex3": "right_index_distal",
    "righthandmiddle1": "right_middle_proximal",
    "righthandmiddle2": "right_middle_intermediate",
    "righthandmiddle3": "right_middle_distal",
    "righthandring1": "right_ring_proximal",
    "righthandring2": "right_ring_intermediate",
    "righthandring3": "right_ring_distal",
    "righthandpinky1": "right_little_proximal",
    "righthandpinky2": "right_little_intermediate",
    "righthandpinky3": "right_little_distal",
}

# SMPL / HumanML3D / GVHMR BVH bone names -> VRM 1.0 attribute names
SMPL_TO_VRM: dict[str, str] = {
    "pelvis": "hips",
    "hips": "hips",
    "root": "hips",
    "spine1": "spine",
    "spine2": "chest",
    "spine3": "upper_chest",
    "neck": "neck",
    "head": "head",
    "leftcollar": "left_shoulder",
    "lcollar": "left_shoulder",
    "leftshoulder": "left_upper_arm",
    "lshoulder": "left_upper_arm",
    "leftelbow": "left_lower_arm",
    "lelbow": "left_lower_arm",
    "leftwrist": "left_hand",
    "lwrist": "left_hand",
    "rightcollar": "right_shoulder",
    "rcollar": "right_shoulder",
    "rightshoulder": "right_upper_arm",
    "rshoulder": "right_upper_arm",
    "rightelbow": "right_lower_arm",
    "relbow": "right_lower_arm",
    "rightwrist": "right_hand",
    "rwrist": "right_hand",
    "lefthip": "left_upper_leg",
    "lhip": "left_upper_leg",
    "leftknee": "left_lower_leg",
    "lknee": "left_lower_leg",
    "leftankle": "left_foot",
    "lankle": "left_foot",
    "leftfoot": "left_toes",
    "lfoot": "left_toes",
    "righthip": "right_upper_leg",
    "rhip": "right_upper_leg",
    "rightknee": "right_lower_leg",
    "rknee": "right_lower_leg",
    "rightankle": "right_foot",
    "rankle": "right_foot",
    "rightfoot": "right_toes",
    "rfoot": "right_toes",
}

FINGER_PHALANGES: dict[str, tuple[str, str, str]] = {
    "thumb": ("thumb_metacarpal", "thumb_proximal", "thumb_distal"),
    "index": ("index_proximal", "index_intermediate", "index_distal"),
    "middle": ("middle_proximal", "middle_intermediate", "middle_distal"),
    "ring": ("ring_proximal", "ring_intermediate", "ring_distal"),
    "little": ("little_proximal", "little_intermediate", "little_distal"),
}


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Batch retarget Mixamo FBX to Neeko VRMA.")
    parser.add_argument(
        "--config",
        default="scripts/retarget_config.json",
        help="Path to retarget_config.json",
    )
    parser.add_argument(
        "--only",
        default="",
        help="Comma-separated list of clip keys to process (defaults to all)",
    )
    parser.add_argument(
        "--allow-missing",
        action="store_true",
        help="Skip missing FBX files instead of failing",
    )
    return parser.parse_args(argv)


def normalize_bone_key(name: str) -> str:
    if ":" in name:
        name = name.split(":")[-1]
    return name.replace("_", "").replace("-", "").replace(" ", "").lower()


def align_quat(q: Quaternion, ref: Quaternion) -> Quaternion:
    return -q if q.dot(ref) < 0.0 else q.copy()


def smoothstep01(u: float) -> float:
    t = max(0.0, min(1.0, u))
    return t * t * (3.0 - 2.0 * t)


def extract_vrm_bone_map(arm: bpy.types.Object) -> dict[str, str]:
    vrm1 = arm.data.vrm_addon_extension.vrm1
    hb = vrm1.humanoid.human_bones
    mapping: dict[str, str] = {}
    for attr in VRM_HUMANOID_ORDER:
        item = getattr(hb, attr, None)
        if item is not None and item.node.bone_name:
            mapping[attr] = item.node.bone_name
    return mapping


def map_source_bones(src_arm: bpy.types.Object, bone_map_mode: str = "auto") -> dict[str, str]:
    keys = {normalize_bone_key(b.name) for b in src_arm.data.bones}
    use_smpl = bone_map_mode == "smpl" or (
        bone_map_mode == "auto"
        and bool(keys & {"leftcollar", "lcollar", "lefthip", "lhip", "leftelbow", "lelbow"})
    )
    table = SMPL_TO_VRM if use_smpl else MIXAMO_TO_VRM
    mapping: dict[str, str] = {}
    for bone in src_arm.data.bones:
        key = normalize_bone_key(bone.name)
        vrm_attr = table.get(key)
        if vrm_attr and vrm_attr not in mapping:
            mapping[vrm_attr] = bone.name
    return mapping


def compute_leg_length(arm: bpy.types.Object, bone_map: dict[str, str]) -> float:
    lengths: list[float] = []
    for side in ("left", "right"):
        u = bone_map.get(f"{side}_upper_leg")
        l = bone_map.get(f"{side}_lower_leg")
        f = bone_map.get(f"{side}_foot")
        if u and l and f:
            bu = arm.matrix_world @ arm.data.bones[u].head_local
            bl = arm.matrix_world @ arm.data.bones[l].head_local
            bf = arm.matrix_world @ arm.data.bones[f].head_local
            lengths.append((bu - bl).length + (bl - bf).length)
    if lengths:
        return sum(lengths) / len(lengths)
    # Fallback to hips Z height if leg chain incomplete
    hips_name = bone_map.get("hips")
    if hips_name:
        return max(0.3, abs((arm.matrix_world @ arm.data.bones[hips_name].head_local).z))
    return 0.75


def compute_forward_alignment_quat(
    src_arm: bpy.types.Object, src_map: dict[str, str]
) -> Quaternion:
    """Detect source character facing direction in Blender XY plane and align to Neeko (-Y)."""
    src_arm.data.pose_position = "REST"
    bpy.context.view_layer.update()

    fwd_vec: Vector | None = None
    l_foot = src_map.get("left_foot")
    l_toes = src_map.get("left_toes")
    if l_foot and l_toes:
        p_foot = src_arm.matrix_world @ src_arm.data.bones[l_foot].head_local
        p_toes = src_arm.matrix_world @ src_arm.data.bones[l_toes].head_local
        v = Vector((p_toes.x - p_foot.x, p_toes.y - p_foot.y, 0.0))
        if v.length > 1e-4:
            fwd_vec = v.normalized()

    if fwd_vec is None:
        l_sh = src_map.get("left_upper_arm")
        r_sh = src_map.get("right_upper_arm")
        if l_sh and r_sh:
            p_l = src_arm.matrix_world @ src_arm.data.bones[l_sh].head_local
            p_r = src_arm.matrix_world @ src_arm.data.bones[r_sh].head_local
            lr = Vector((p_l.x - p_r.x, p_l.y - p_r.y, 0.0))
            if lr.length > 1e-4:
                # Left vector (+X) x Up (+Z) = Forward (-Y)
                fwd_vec = lr.normalized().cross(Vector((0.0, 0.0, 1.0))).normalized()

    if fwd_vec is None:
        return Quaternion((1.0, 0.0, 0.0, 0.0))

    target_fwd = Vector((0.0, -1.0, 0.0))
    angle = math.atan2(
        fwd_vec.x * target_fwd.y - fwd_vec.y * target_fwd.x,
        fwd_vec.x * target_fwd.x + fwd_vec.y * target_fwd.y,
    )
    return Quaternion(Vector((0.0, 0.0, 1.0)), angle)


def get_action_frame_range(action: bpy.types.Action) -> tuple[float, float]:
    f_start, f_end = action.frame_range
    if f_end <= f_start:
        return (0.0, 1.0)
    return (float(f_start), float(f_end))


def recenter_hips_horizontal(vrma_path: Path, loop: bool) -> dict[str, float]:
    """Strip the baked rest-head horizontal offset from the Hips translation track.

    The Neeko VRM rest Hips head carries a fixed forward offset in world space; the
    exported track stores that rest offset verbatim, which trips the loop-clip horizontal
    extent gate. Recentring frame 0 onto the origin (and closing the last frame back to
    origin for loops) keeps the pose sway intact while matching the shipped clip layout.
    """
    GLB_MAGIC = 0x46546c67
    JSON_CHUNK = 0x4e4f534a
    BIN_CHUNK = 0x004e4942
    data = vrma_path.read_bytes()
    if struct.unpack("<I", data[0:4])[0] != GLB_MAGIC:
        raise RuntimeError(f"Not a GLB: {vrma_path}")
    offset = 12
    json_obj: dict[str, Any] | None = None
    bin_buf = bytearray()
    while offset + 8 <= len(data):
        clen = struct.unpack("<I", data[offset:offset + 4])[0]
        ctype = struct.unpack("<I", data[offset + 4:offset + 8])[0]
        start = offset + 8
        end = start + clen
        if ctype == JSON_CHUNK:
            json_obj = json.loads(data[start:end].decode("utf-8"))
        elif ctype == BIN_CHUNK:
            bin_buf = bytearray(data[start:end])
        offset = end
    if json_obj is None:
        raise RuntimeError(f"Missing JSON chunk: {vrma_path}")

    hb = json_obj["extensions"]["VRMC_vrm_animation"]["humanoid"]["humanBones"]
    hips = hb["hips"]["node"]
    anim = json_obj["animations"][0]
    f0x = f0z = 0.0
    extent = 0.0
    recentered = False
    for ch in anim["channels"]:
        if ch["target"]["node"] != hips or ch["target"]["path"] != "translation":
            continue
        acc = json_obj["accessors"][anim["samplers"][ch["sampler"]]["output"]]
        n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
        bv = json_obj["bufferViews"][acc["bufferView"]]
        base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        stride = bv.get("byteStride", n * 4)
        count = acc["count"]
        f0x = struct.unpack("<f", bin_buf[base:base + 4])[0]
        f0z = struct.unpack("<f", bin_buf[base + 2 * 4:base + 3 * 4])[0]
        for i in range(count):
            row = [
                struct.unpack("<f", bin_buf[base + i * stride + c * 4:base + i * stride + c * 4 + 4])[0]
                for c in range(n)
            ]
            row[0] -= f0x
            row[2] -= f0z
            if loop and i == count - 1:
                row[0] = 0.0
                row[2] = 0.0
            for c in range(n):
                struct.pack_into("<f", bin_buf, base + i * stride + c * 4, row[c])
            extent = max(extent, math.hypot(row[0], row[2]))
        recentered = True
    if not recentered:
        raise RuntimeError(f"No Hips translation track: {vrma_path}")

    # Match the rest node's horizontal offset to the recentered track so the
    # initial pose does not start at the baked rest-head forward offset.
    hips_node = json_obj["nodes"][hips]
    rest_trans = hips_node.get("translation")
    if rest_trans and len(rest_trans) >= 3:
        rest_trans[0] -= f0x
        rest_trans[2] -= f0z

    json_bytes = json.dumps(json_obj, ensure_ascii=False).encode("utf-8")
    pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * pad
    jlen = len(json_bytes)
    bin_chunk_len = len(bin_buf)
    total_len = 12 + 8 + jlen + 8 + bin_chunk_len
    out = (
        struct.pack("<III", GLB_MAGIC, 2, total_len)
        + struct.pack("<II", jlen, JSON_CHUNK)
        + json_bytes
        + struct.pack("<II", bin_chunk_len, BIN_CHUNK)
        + bytes(bin_buf)
    )
    vrma_path.write_bytes(out)
    return {"removedX": round(f0x, 4), "removedZ": round(f0z, 4), "extentXz": round(extent, 4)}


def apply_relaxed_finger_fallback(
    q_deltas: dict[str, list[Quaternion]],
    src_map: dict[str, str],
    num_frames: int,
    finger_cfg: dict[str, Any],
) -> None:
    if not finger_cfg.get("enabled", True):
        return

    for side in ("left", "right"):
        side_bones = [
            f"{side}_{part}"
            for parts in FINGER_PHALANGES.values()
            for part in parts
        ]
        # Detect whether source FBX actually animates fingers on this hand
        max_angle_rad = 0.0
        for b in side_bones:
            if b not in src_map:
                continue
            hand_key = f"{side}_hand"
            for i in range(num_frames):
                rel = q_deltas[hand_key][i].inverted() @ q_deltas[b][i]
                max_angle_rad = max(max_angle_rad, abs(rel.angle))
        if max_angle_rad > math.radians(2.0):
            continue

        # Apply natural gentle curl in hand space
        curl_sign = 1.0 if side == "left" else -1.0
        for finger_name, parts in FINGER_PHALANGES.items():
            angles_deg = finger_cfg.get(finger_name, [14.0, 18.0, 12.0])
            cum_q = [Quaternion((1.0, 0.0, 0.0, 0.0)) for _ in range(num_frames)]
            for idx, part in enumerate(parts):
                bone_key = f"{side}_{part}"
                deg = float(angles_deg[idx])
                rad = math.radians(deg)
                for f in range(num_frames):
                    hand_q = q_deltas[f"{side}_hand"][f]
                    if finger_name == "thumb":
                        # Gentle thumb opposition inward toward palm
                        axis = (hand_q @ Vector((0.0, -0.35, -0.94 * curl_sign))).normalized()
                        step_q = Quaternion(axis, rad)
                    else:
                        axis = (hand_q @ Vector((0.0, curl_sign, 0.0))).normalized()
                        step_q = Quaternion(axis, rad)
                    cum_q[f] = step_q @ cum_q[f]
                    q_deltas[bone_key][f] = (cum_q[f] @ hand_q).normalized()


def apply_soft_torso_split(
    q_deltas: dict[str, list[Quaternion]],
    src_map: dict[str, str],
    num_frames: int,
    torso_cfg: dict[str, Any],
) -> None:
    blend_w = float(torso_cfg.get("blendWeight", 0.45))
    weights = torso_cfg.get("weights", [0.30, 0.35, 0.35])
    w0 = float(weights[0])
    w1 = float(weights[1])
    identity = Quaternion((1.0, 0.0, 0.0, 0.0))

    has_spine = "spine" in src_map
    has_chest = "chest" in src_map
    has_upper = "upper_chest" in src_map
    if not has_spine:
        return

    for f in range(num_frames):
        q_hips = q_deltas["hips"][f]
        if has_upper:
            q_top = q_deltas["upper_chest"][f]
        elif has_chest:
            q_top = q_deltas["chest"][f]
        else:
            q_top = q_deltas["spine"][f]

        q_total_rel = align_quat(q_hips.inverted() @ q_top, identity)
        q_dist_spine = (q_hips @ identity.slerp(q_total_rel, w0)).normalized()
        q_dist_chest = (q_hips @ identity.slerp(q_total_rel, w0 + w1)).normalized()

        raw_spine = q_deltas["spine"][f]
        raw_chest = q_deltas["chest"][f] if has_chest else q_dist_chest

        q_deltas["spine"][f] = raw_spine.slerp(align_quat(q_dist_spine, raw_spine), blend_w).normalized()
        q_deltas["chest"][f] = raw_chest.slerp(align_quat(q_dist_chest, raw_chest), blend_w).normalized()
        q_deltas["upper_chest"][f] = q_top.normalized()


def measure_neeko_mesh_heights(
    dst_arm: bpy.types.Object,
    dst_map: dict[str, str],
    body_obj: bpy.types.Object,
    shoe_mat_idx: int | None,
    skin_mat_idx: int | None,
) -> tuple[float, float | None]:
    """Return (min_shoe_z, seat_contact_z) in world space for the currently posed dst_arm."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ev = body_obj.evaluated_get(depsgraph)
    mesh = ev.to_mesh()

    shoe_min_z = 999.0
    if shoe_mat_idx is not None:
        for poly in mesh.polygons:
            if poly.material_index == shoe_mat_idx:
                for vi in poly.vertices:
                    wz = (ev.matrix_world @ mesh.vertices[vi].co).z
                    if wz < shoe_min_z:
                        shoe_min_z = wz
    if shoe_min_z > 900.0:
        # Fallback to foot/toe bones
        for attr in ("left_foot", "right_foot", "left_toes", "right_toes"):
            bname = dst_map.get(attr)
            if bname:
                wz = (dst_arm.matrix_world @ dst_arm.pose.bones[bname].matrix).to_translation().z
                shoe_min_z = min(shoe_min_z, wz)

    seat_contact_z: float | None = None
    if skin_mat_idx is not None:
        hips_name = dst_map.get("hips")
        l_leg = dst_map.get("left_upper_leg")
        r_leg = dst_map.get("right_upper_leg")
        vg_indices = {
            body_obj.vertex_groups[n].index
            for n in (hips_name, l_leg, r_leg)
            if n and n in body_obj.vertex_groups
        }
        hips_z = (
            (dst_arm.matrix_world @ dst_arm.pose.bones[hips_name].matrix).to_translation().z
            if hips_name
            else 0.9
        )
        skin_verts: set[int] = set()
        for poly in mesh.polygons:
            if poly.material_index == skin_mat_idx:
                skin_verts.update(poly.vertices)
        pelvis_zs: list[float] = []
        for vi in skin_verts:
            v = mesh.vertices[vi]
            if not any(g.group in vg_indices and g.weight > 0.35 for g in v.groups):
                continue
            wco = ev.matrix_world @ v.co
            if (hips_z - 0.19) < wco.z < (hips_z + 0.05) and abs(wco.x) < 0.22 and abs(wco.y) < 0.25:
                pelvis_zs.append(wco.z)
        if pelvis_zs:
            seat_contact_z = min(pelvis_zs)

    ev.to_mesh_clear()
    return (shoe_min_z, seat_contact_z)


def resolve_source_clip_path(
    clip_cfg: dict[str, Any],
    global_cfg: dict[str, Any],
    root_dir: Path,
) -> Path:
    inbox_dir = root_dir / global_cfg["inboxDir"]
    explicit = clip_cfg.get("source") or clip_cfg.get("fbx") or clip_cfg.get("bvh")
    if explicit:
        candidate = (inbox_dir / explicit).resolve()
        if candidate.exists():
            return candidate
        alt_bvh = candidate.with_suffix(".bvh")
        if alt_bvh.exists():
            return alt_bvh
        alt_fbx = candidate.with_suffix(".fbx")
        if alt_fbx.exists():
            return alt_fbx
        return candidate
    raise KeyError("Clip config missing 'source' / 'fbx' / 'bvh' field")


def retarget_single_clip(
    clip_key: str,
    clip_cfg: dict[str, Any],
    global_cfg: dict[str, Any],
    root_dir: Path,
) -> dict[str, Any]:
    vrm_path = str((root_dir / global_cfg["vrmPath"]).resolve())
    src_path_obj = resolve_source_clip_path(clip_cfg, global_cfg, root_dir)
    fbx_path = str(src_path_obj)
    out_vrma_path = str((root_dir / global_cfg["outputDir"] / clip_cfg["output"]).resolve())

    if not os.path.exists(fbx_path):
        raise FileNotFoundError(f"Missing mocap source for clip '{clip_key}': {fbx_path}")

    bpy.ops.wm.read_homefile(use_empty=True)
    bpy.ops.import_scene.vrm(filepath=vrm_path)
    vrm_armatures = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    if not vrm_armatures:
        raise RuntimeError(f"No armature found after importing {vrm_path}")
    dst_arm = vrm_armatures[0]
    dst_map = extract_vrm_bone_map(dst_arm)

    # Record Neeko rest pose orientations & leg length
    dst_arm.data.pose_position = "REST"
    bpy.context.view_layer.update()
    dst_rest_world_rot: dict[str, Quaternion] = {}
    for attr, bname in dst_map.items():
        dst_rest_world_rot[attr] = (
            dst_arm.matrix_world @ dst_arm.data.bones[bname].matrix_local
        ).to_quaternion().normalized()

    dst_hips_name = dst_map["hips"]
    dst_hips_rest_pos = (
        dst_arm.matrix_world @ dst_arm.data.bones[dst_hips_name].head_local
    ).copy()
    dst_leg_len = compute_leg_length(dst_arm, dst_map)

    scene = bpy.context.scene
    target_fps = int(global_cfg.get("fps", 30))

    # Import source Mixamo FBX or SMPL/HumanML3D BVH
    before_objs = set(bpy.data.objects.keys())
    if fbx_path.lower().endswith(".bvh"):
        scene.render.fps = target_fps
        scene.render.fps_base = 1.0
        bpy.ops.import_anim.bvh(
            filepath=fbx_path,
            axis_forward="-Z",
            axis_up="Y",
            global_scale=float(clip_cfg.get("bvhScale", 1.0)),
            use_fps_scale=True,
        )
    else:
        bpy.ops.import_scene.fbx(
            filepath=fbx_path,
            automatic_bone_orientation=False,
            use_anim=True,
        )
    imported_objs = [bpy.data.objects[k] for k in bpy.data.objects.keys() if k not in before_objs]
    src_arm_list = [o for o in imported_objs if o.type == "ARMATURE"]
    if not src_arm_list:
        raise RuntimeError(f"No armature found in mocap source {fbx_path}")
    src_arm = src_arm_list[0]
    src_map = map_source_bones(src_arm, str(clip_cfg.get("boneMap", "auto")))
    if "hips" not in src_map:
        raise RuntimeError(f"Could not find Hips bone in {fbx_path}")

    q_align_yaw = compute_forward_alignment_quat(src_arm, src_map)
    src_arm.data.pose_position = "REST"
    bpy.context.view_layer.update()
    src_rest_world_rot: dict[str, Quaternion] = {}
    for attr, bname in src_map.items():
        src_rest_world_rot[attr] = (
            q_align_yaw @ (src_arm.matrix_world @ src_arm.data.bones[bname].matrix_local).to_quaternion()
        ).normalized()

    src_hips_rest_pos = (
        src_arm.matrix_world @ src_arm.data.bones[src_map["hips"]].head_local
    ).copy()
    src_leg_len = compute_leg_length(src_arm, src_map)
    leg_scale = dst_leg_len / max(1e-4, src_leg_len)

    src_fps = float(scene.render.fps) / float(scene.render.fps_base or 1.0)

    src_action = src_arm.animation_data.action if src_arm.animation_data else None
    if src_action is None:
        raise RuntimeError(f"No animation action found in {fbx_path}")
    src_start, src_end = get_action_frame_range(src_action)
    duration_sec = max(1.0 / target_fps, (src_end - src_start) / max(1.0, src_fps))
    num_frames = max(2, int(round(duration_sec * target_fps)) + 1)

    # Sample source animation across resampled 30fps frames
    src_arm.data.pose_position = "POSE"
    q_deltas: dict[str, list[Quaternion]] = {
        attr: [Quaternion((1.0, 0.0, 0.0, 0.0)) for _ in range(num_frames)]
        for attr in VRM_HUMANOID_ORDER
    }
    src_hips_deltas: list[Vector] = []

    for f in range(num_frames):
        t = f / float(num_frames - 1)
        src_frame = src_start + t * (src_end - src_start)
        int_f = int(math.floor(src_frame))
        sub_f = src_frame - int_f
        scene.frame_set(int_f, subframe=sub_f)
        bpy.context.view_layer.update()

        src_hips_pb = src_arm.pose.bones[src_map["hips"]]
        src_hips_world = (src_arm.matrix_world @ src_hips_pb.matrix).to_translation()
        hips_delta = q_align_yaw @ (src_hips_world - src_hips_rest_pos)
        src_hips_deltas.append(hips_delta * leg_scale)

        for attr, bname in src_map.items():
            pb = src_arm.pose.bones[bname]
            r_pose = (q_align_yaw @ (src_arm.matrix_world @ pb.matrix).to_quaternion()).normalized()
            q_delta = (r_pose @ src_rest_world_rot[attr].inverted()).normalized()
            if f > 0:
                q_delta = align_quat(q_delta, q_deltas[attr][f - 1])
            q_deltas[attr][f] = q_delta

    # Fill any unmapped parent-relative bones by inheriting parent's delta
    for attr in VRM_HUMANOID_ORDER:
        if attr in src_map:
            continue
        parent_attr = VRM_PARENT_MAP.get(attr)
        if parent_attr:
            q_deltas[attr] = [q.copy() for q in q_deltas[parent_attr]]

    # Softly distribute torso across spine / chest / upper_chest
    apply_soft_torso_split(
        q_deltas, src_map, num_frames, global_cfg.get("torsoSplit", {})
    )

    # Relaxed finger fallback when source lacks finger motion
    apply_relaxed_finger_fallback(
        q_deltas, src_map, num_frames, global_cfg.get("relaxedFingerDefaults", {})
    )

    # Apply per-clip Arm-Space abduction offset to prevent white apron clipping
    arm_offset_rad = math.radians(float(clip_cfg.get("armSpaceOffsetDeg", 0.0)))
    if abs(arm_offset_rad) > 1e-5:
        for f in range(num_frames):
            torso_q = q_deltas["upper_chest"][f]
            torso_fwd = (torso_q @ Vector((0.0, -1.0, 0.0))).normalized()
            q_abd_l = Quaternion(torso_fwd, +arm_offset_rad)
            q_abd_r = Quaternion(torso_fwd, -arm_offset_rad)
            q_deltas["left_upper_arm"][f] = (q_abd_l @ q_deltas["left_upper_arm"][f]).normalized()
            q_deltas["right_upper_arm"][f] = (q_abd_r @ q_deltas["right_upper_arm"][f]).normalized()

    # Optional knee forward extension for low sofa sitting so butt contacts 0.383m without shoes sinking below floor
    knee_ext_rad = math.radians(float(clip_cfg.get("seatKneeExtendDeg", 0.0)))
    if abs(knee_ext_rad) > 1e-5:
        for f in range(num_frames):
            hips_q = q_deltas["hips"][f]
            hips_left = (hips_q @ Vector((1.0, 0.0, 0.0))).normalized()
            # In Blender (-Y forward, +Z up), rotating -Z (shin) around -X moves -Z toward -Y (forward!)
            q_ext = Quaternion(hips_left, -knee_ext_rad)
            q_foot_comp = Quaternion(hips_left, +knee_ext_rad * 0.55)
            for side in ("left", "right"):
                q_deltas[f"{side}_lower_leg"][f] = (q_ext @ q_deltas[f"{side}_lower_leg"][f]).normalized()
                q_deltas[f"{side}_foot"][f] = (q_foot_comp @ q_deltas[f"{side}_foot"][f]).normalized()
                q_deltas[f"{side}_toes"][f] = (q_foot_comp @ q_deltas[f"{side}_toes"][f]).normalized()

    # Optional thigh adduction to narrow seated knee splay cleanly without ankle/shoe overlap
    thigh_adduct_rad = math.radians(float(clip_cfg.get("seatThighAdductDeg", 0.0)))
    if abs(thigh_adduct_rad) > 1e-5:
        shin_ratio = float(clip_cfg.get("seatShinAdductRatio", 0.68))
        shin_adduct_rad = thigh_adduct_rad * shin_ratio
        for f in range(num_frames):
            hips_q = q_deltas["hips"][f]
            hips_up = (hips_q @ Vector((0.0, 0.0, 1.0))).normalized()
            q_thigh_l = Quaternion(hips_up, -thigh_adduct_rad)
            q_thigh_r = Quaternion(hips_up, +thigh_adduct_rad)
            q_shin_l = Quaternion(hips_up, -shin_adduct_rad)
            q_shin_r = Quaternion(hips_up, +shin_adduct_rad)
            q_deltas["left_upper_leg"][f] = (q_thigh_l @ q_deltas["left_upper_leg"][f]).normalized()
            q_deltas["right_upper_leg"][f] = (q_thigh_r @ q_deltas["right_upper_leg"][f]).normalized()
            for part in ("lower_leg", "foot", "toes"):
                q_deltas[f"left_{part}"][f] = (q_shin_l @ q_deltas[f"left_{part}"][f]).normalized()
                q_deltas[f"right_{part}"][f] = (q_shin_r @ q_deltas[f"right_{part}"][f]).normalized()

    # Horizontal drift handling (Blender XY = Three.js XZ)
    if clip_cfg.get("clearHorizontalDrift", False):
        if clip_cfg.get("loop", False):
            xy0 = Vector((src_hips_deltas[0].x, src_hips_deltas[0].y, 0.0))
            xy1 = Vector((src_hips_deltas[-1].x, src_hips_deltas[-1].y, 0.0))
            for f in range(num_frames):
                u = f / float(num_frames - 1)
                drift = xy0.lerp(xy1, u)
                src_hips_deltas[f].x = max(-0.04, min(0.04, src_hips_deltas[f].x - drift.x))
                src_hips_deltas[f].y = max(-0.04, min(0.04, src_hips_deltas[f].y - drift.y))
        else:
            x0, y0 = src_hips_deltas[0].x, src_hips_deltas[0].y
            for f in range(num_frames):
                src_hips_deltas[f].x = max(-0.06, min(0.06, src_hips_deltas[f].x - x0))
                src_hips_deltas[f].y = max(-0.06, min(0.06, src_hips_deltas[f].y - y0))
    elif clip_cfg.get("centerStartXz", False):
        x0, y0 = src_hips_deltas[0].x, src_hips_deltas[0].y
        for f in range(num_frames):
            src_hips_deltas[f].x -= x0
            src_hips_deltas[f].y -= y0

    # Looping SLERP over final 10%-12% back to frame 0 (handling double-cover)
    is_loop = bool(clip_cfg.get("loop", False))
    blend_ratio = float(clip_cfg.get("loopBlendRatio", 0.11))
    if is_loop and blend_ratio > 0.0 and num_frames >= 6:
        blend_count = max(3, int(round(num_frames * blend_ratio)))
        blend_count = min(blend_count, num_frames - 1)
        start_idx = num_frames - blend_count
        for k in range(blend_count):
            idx = start_idx + k
            alpha = smoothstep01((k + 1) / float(blend_count))
            for attr in VRM_HUMANOID_ORDER:
                q_cur = q_deltas[attr][idx]
                q_t = align_quat(q_deltas[attr][0], q_cur)
                q_deltas[attr][idx] = q_cur.slerp(q_t, alpha).normalized()
            src_hips_deltas[idx] = src_hips_deltas[idx].lerp(src_hips_deltas[0], alpha)

    # Enforce sign continuity on every track after blending
    for attr in VRM_HUMANOID_ORDER:
        for f in range(1, num_frames):
            q_deltas[attr][f] = align_quat(q_deltas[attr][f], q_deltas[attr][f - 1])

    # Remove imported FBX objects cleanly before baking & exporting Neeko
    for obj in imported_objs:
        bpy.data.objects.remove(obj, do_unlink=True)

    # Set up target scene @ 30fps and bake rotations first
    scene.render.fps = target_fps
    scene.render.fps_base = 1.0
    scene.frame_start = 0
    scene.frame_end = num_frames - 1

    dst_arm.data.pose_position = "POSE"
    bpy.context.view_layer.objects.active = dst_arm
    bpy.ops.object.mode_set(mode="POSE")

    if not dst_arm.animation_data:
        dst_arm.animation_data_create()
    dst_action = bpy.data.actions.new(name=f"Neeko_{clip_key}")
    dst_arm.animation_data.action = dst_action

    # Clear any non-humanoid pose bone transforms
    humanoid_bone_names = set(dst_map.values())
    for pb in dst_arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = Quaternion((1.0, 0.0, 0.0, 0.0))
        pb.location = Vector((0.0, 0.0, 0.0))

    hips_pb = dst_arm.pose.bones[dst_hips_name]
    hips_rest_mat3_inv = dst_arm.data.bones[dst_hips_name].matrix_local.to_3x3().inverted()
    hips_world_mat3_inv = (dst_arm.matrix_world.to_3x3() @ dst_arm.data.bones[dst_hips_name].matrix_local.to_3x3()).inverted()

    # Precompute bone local rest matrices for fast hierarchy evaluation
    rest_local_mat: dict[str, Matrix] = {}
    for attr in VRM_HUMANOID_ORDER:
        bname = dst_map.get(attr)
        if not bname:
            continue
        bone = dst_arm.data.bones[bname]
        parent_attr = VRM_PARENT_MAP.get(attr)
        parent_bname = dst_map.get(parent_attr) if parent_attr else None
        if parent_bname and bone.parent and bone.parent.name == parent_bname:
            rest_local_mat[attr] = bone.parent.matrix_local.inverted() @ bone.matrix_local
        elif bone.parent:
            rest_local_mat[attr] = bone.parent.matrix_local.inverted() @ bone.matrix_local
        else:
            rest_local_mat[attr] = bone.matrix_local.copy()

    # Locate Body mesh & material indices for exact shoe sole / sitting thigh measurement
    body_obj = bpy.data.objects.get("Body")
    if body_obj is None:
        body_candidates = [o for o in bpy.data.objects if o.type == "MESH" and "Body" in o.name]
        body_obj = body_candidates[0] if body_candidates else None
    shoe_mat_idx = None
    skin_mat_idx = None
    if body_obj is not None:
        for i, m in enumerate(body_obj.data.materials):
            if m and "Shoes" in m.name and shoe_mat_idx is None:
                shoe_mat_idx = i
            if m and "Body_00_SKIN" in m.name and skin_mat_idx is None:
                skin_mat_idx = i

    hips_world_positions: list[Vector] = []
    shoe_z_samples: list[float] = []
    seat_z_samples: list[float] = []

    for f in range(num_frames):
        scene.frame_set(f)
        # Apply ungrounded hips delta first
        raw_hips_world = dst_hips_rest_pos + src_hips_deltas[f]
        hips_pb.location = hips_world_mat3_inv @ (raw_hips_world - dst_hips_rest_pos)

        # Solve hierarchy rotations parent-to-child in world space
        cur_world_rot: dict[str, Quaternion] = {}
        for attr in VRM_HUMANOID_ORDER:
            bname = dst_map.get(attr)
            if not bname:
                continue
            pb = dst_arm.pose.bones[bname]
            target_world_rot = (q_deltas[attr][f] @ dst_rest_world_rot[attr]).normalized()

            parent_attr = VRM_PARENT_MAP.get(attr)
            if parent_attr and parent_attr in cur_world_rot:
                parent_world_q = cur_world_rot[parent_attr]
            elif pb.parent:
                parent_world_q = (
                    dst_arm.matrix_world.to_3x3() @ pb.parent.matrix.to_3x3()
                ).to_quaternion().normalized()
            else:
                parent_world_q = dst_arm.matrix_world.to_quaternion().normalized()

            cur_rest_world_q = (parent_world_q @ rest_local_mat[attr].to_quaternion()).normalized()
            local_q = (cur_rest_world_q.inverted() @ target_world_rot).normalized()
            pb.rotation_quaternion = local_q
            pb.keyframe_insert(data_path="rotation_quaternion", frame=f)
            cur_world_rot[attr] = target_world_rot

        bpy.context.view_layer.update()
        hips_world_positions.append(raw_hips_world.copy())
        if body_obj is not None:
            shoe_z, seat_z = measure_neeko_mesh_heights(
                dst_arm, dst_map, body_obj, shoe_mat_idx, skin_mat_idx
            )
            shoe_z_samples.append(shoe_z)
            if seat_z is not None:
                seat_z_samples.append(seat_z)

    # Grounding pass: adjust Hips Z accurately without double-offsetting runtime seatOffsetY
    ground_mode = clip_cfg.get("groundMode", "standing_ground")
    runtime_cfg = global_cfg.get("runtime", {})
    sofa_cushion_z = float(runtime_cfg.get("sofaCushionHeightM", 0.383))
    runtime_seat_offset = float(runtime_cfg.get("runtimeSeatOffsetY", -0.22))

    if ground_mode == "sofa_sit":
        # At runtime: world_seat_Y = runtime_seat_offset + local_seat_Z = 0.383 => local_seat_Z = 0.603
        target_local_seat_z = sofa_cushion_z - runtime_seat_offset
        if seat_z_samples:
            sorted_seats = sorted(seat_z_samples)
            median_seat_z = sorted_seats[len(sorted_seats) // 2]
            z_shift = target_local_seat_z - median_seat_z
        else:
            z_shift = 0.603 - (dst_hips_rest_pos.z - 0.10)
        # Ensure shoes never penetrate floor at runtime (local_shoe_z + runtime_seat_offset >= -0.005)
        if shoe_z_samples:
            min_shoe_after = min(shoe_z_samples) + z_shift + runtime_seat_offset
            if min_shoe_after < -0.015:
                z_shift += (-0.015 - min_shoe_after)
        for f in range(num_frames):
            hips_world_positions[f].z += z_shift
    else:
        if clip_cfg.get("preserveAirborneZ", False) and shoe_z_samples:
            # Uniformly ground the lowest shoe contact across the clip so airborne jump frames stay lifted
            ground_z = min(shoe_z_samples)
            for f in range(num_frames):
                hips_world_positions[f].z -= ground_z
        else:
            # Standing: plant lowest shoe sole at Z = 0.0 on every frame
            for f in range(num_frames):
                if f < len(shoe_z_samples):
                    hips_world_positions[f].z -= shoe_z_samples[f]

    # Re-enforce loop closure on hips_world_positions for looping clips
    if is_loop and blend_ratio > 0.0 and num_frames >= 6:
        blend_count = min(max(3, int(round(num_frames * blend_ratio))), num_frames - 1)
        start_idx = num_frames - blend_count
        for k in range(blend_count):
            idx = start_idx + k
            alpha = smoothstep01((k + 1) / float(blend_count))
            hips_world_positions[idx] = hips_world_positions[idx].lerp(
                hips_world_positions[0], alpha
            )

    # Bake final Hips location keyframes
    for f in range(num_frames):
        scene.frame_set(f)
        delta_w = hips_world_positions[f] - dst_hips_rest_pos
        hips_pb.location = hips_world_mat3_inv @ delta_w
        hips_pb.keyframe_insert(data_path="location", frame=f)

    # Verify zero non-humanoid fcurves exist on dst_action
    os.makedirs(os.path.dirname(out_vrma_path), exist_ok=True)
    res = bpy.ops.export_scene.vrma(
        filepath=out_vrma_path, armature_object_name=dst_arm.name
    )
    if "FINISHED" not in res:
        raise RuntimeError(f"VRMA export failed for {clip_key}: {res}")

    # Strip the rest-head horizontal offset from the exported Hips track so loop
    # clips meet the horizontal extent gate; loop clips also close back to origin.
    recenter = recenter_hips_horizontal(Path(out_vrma_path), is_loop)

    # Quick audit of exported GLB
    data = Path(out_vrma_path).read_bytes()
    jlen = struct.unpack("<I", data[12:16])[0]
    glb_json = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    hb_nodes = {
        v["node"]
        for v in glb_json.get("extensions", {})
        .get("VRMC_vrm_animation", {})
        .get("humanoid", {})
        .get("humanBones", {})
        .values()
    }
    channels = glb_json.get("animations", [{}])[0].get("channels", [])
    leaked = [
        glb_json["nodes"][ch["target"]["node"]].get("name")
        for ch in channels
        if ch["target"]["node"] not in hb_nodes
    ]
    if leaked:
        raise RuntimeError(f"Non-humanoid tracks leaked into {out_vrma_path}: {leaked}")

    actual_duration = round((num_frames - 1) / float(target_fps), 2)
    return {
        "clip": clip_key,
        "output": out_vrma_path,
        "frames": num_frames,
        "durationSec": actual_duration,
        "channels": len(channels),
        "legScale": round(leg_scale, 4),
        "recenter": recenter,
    }


def update_metadata_files(
    results: list[dict[str, Any]],
    global_cfg: dict[str, Any],
    root_dir: Path,
) -> None:
    dur_by_key = {r["clip"]: r["durationSec"] for r in results}

    manifest_path = root_dir / global_cfg["manifestPath"]
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = {"version": 1, "slots": {}, "stagePerformances": []}

    slots = manifest.setdefault("slots", {})
    stage_perfs = manifest.setdefault("stagePerformances", [])
    for clip_key, clip_cfg in global_cfg["clips"].items():
        if clip_cfg.get("isStagePerformance", False):
            slots.pop(clip_key, None)
            if clip_key not in stage_perfs:
                stage_perfs.append(clip_key)
        else:
            slots[clip_key] = {
                "url": f"/animations/{clip_cfg['output']}",
                "loop": bool(clip_cfg.get("loop", True)),
                "optional": True,
            }
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    cap_path = root_dir / global_cfg["capabilitiesPath"]
    if cap_path.exists():
        caps = json.loads(cap_path.read_text(encoding="utf-8"))
        cap_slots = caps.get("animations", {}).get("slots", {})
        for clip_key, dur in dur_by_key.items():
            if clip_key in cap_slots:
                cap_slots[clip_key]["durationSec"] = dur
        cap_path.write_text(
            json.dumps(caps, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )


def main() -> None:
    args = parse_args()
    root_dir = Path(__file__).resolve().parent.parent
    cfg_path = Path(args.config)
    if not cfg_path.is_absolute():
        cfg_path = (root_dir / cfg_path).resolve()
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    only_keys = {k.strip() for k in args.only.split(",") if k.strip()} if args.only else None
    results: list[dict[str, Any]] = []

    for clip_key, clip_cfg in cfg["clips"].items():
        if only_keys is not None and clip_key not in only_keys:
            continue
        src_path = resolve_source_clip_path(clip_cfg, cfg, root_dir)
        if not src_path.exists() and args.allow_missing:
            print(f"[retarget] SKIP missing mocap source: {src_path}")
            continue
        info = retarget_single_clip(clip_key, clip_cfg, cfg, root_dir)
        results.append(info)
        print(
            f"[retarget] OK {info['clip']:14s} frames={info['frames']:3d} "
            f"durationSec={info['durationSec']:.2f} channels={info['channels']} "
            f"legScale={info['legScale']:.4f}"
        )

    if results:
        update_metadata_files(results, cfg, root_dir)
        print(f"[retarget] Updated manifest & capabilities for {len(results)} clip(s).")


if __name__ == "__main__":
    main()
