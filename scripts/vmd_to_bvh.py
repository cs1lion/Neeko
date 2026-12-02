"""Convert MMD (.vmd) dance motions into Neeko-proportioned BVH clips for `pnpm bake:vrma`.

Supports:
  - Shift-JIS (`cp932`) Japanese MMD bone decoding & cubic Bezier keyframe interpolation
  - MMD left-handed -> Blender right-handed coordinate/quaternion transform
  - Standard MMD A-pose (~35 deg) -> VRM T-pose arm rest offset
  - Sibling `下半身` (Hips) vs `上半身` (Spine) decoupling under `センター`/`グルーブ`
  - Analytical 2-bone Foot IK solver for `左足ＩＫ` / `右足ＩＫ` with knee pole steering
  - Optional highlight window trimming (`--start-sec`, `--duration-sec`) and smooth loop closure

Usage:
  python scripts/vmd_to_bvh.py --input path/to/dance.vmd --output apps/client/assets/mocap_inbox/dance_gokuraku.bvh --start-sec 46 --duration-sec 18 --loop
"""

from __future__ import annotations

import argparse
import bisect
import math
import struct
import sys
from pathlib import Path
from typing import NamedTuple

# Reuse exact Neeko skeleton proportions, math helpers, and BVH serializer
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import generate_custom_bvh as bvh_lib  # noqa: E402

Mat3 = bvh_lib.Mat3
Vec3 = bvh_lib.Vec3
IDENT_M3 = bvh_lib.IDENT_M3

MMD_FPS = 30.0
# Standard MMD model (e.g. Shimakaze / Miku) is ~1.58m tall, 1 MMD unit ~ 0.08m;
# scale slightly to Neeko's 1.43m leg ratio (~0.070m per MMD unit).
DEFAULT_MMD_TO_M = 0.070
MMD_A_POSE_DEG = 35.0


class VmdKey(NamedTuple):
    frame: int
    pos: Vec3
    quat: tuple[float, float, float, float]  # (qx, qy, qz, qw)
    interp: bytes  # 64 bytes


def eval_vmd_bezier(x1: int, y1: int, x2: int, y2: int, t: float) -> float:
    """Evaluate MMD 0..127 cubic Bezier ease curve for normalized time t in [0, 1]."""
    t = bvh_lib.clamp(t, 0.0, 1.0)
    if x1 == y1 and x2 == y2:
        return t
    cx1, cy1 = x1 / 127.0, y1 / 127.0
    cx2, cy2 = x2 / 127.0, y2 / 127.0

    # Binary search parameter u in [0, 1] such that Bx(u) == t
    lo, hi = 0.0, 1.0
    for _ in range(14):
        mid = 0.5 * (lo + hi)
        inv = 1.0 - mid
        bx = 3.0 * inv * inv * mid * cx1 + 3.0 * inv * mid * mid * cx2 + mid * mid * mid
        if bx < t:
            lo = mid
        else:
            hi = mid
    u = 0.5 * (lo + hi)
    inv = 1.0 - u
    return 3.0 * inv * inv * u * cy1 + 3.0 * inv * u * u * cy2 + u * u * u


def mmd_quat_to_blender_m3(qx: float, qy: float, qz: float, qw: float) -> Mat3:
    """Convert left-handed MMD quaternion (x,y,z,w) to Blender right-handed 3x3 matrix."""
    # mmd_tools convention: q_blender = (qw, -qx, -qz, -qy)
    w, x, y, z = qw, -qx, -qz, -qy
    norm = math.sqrt(w * w + x * x + y * y + z * z)
    if norm < 1e-8:
        return IDENT_M3
    w, x, y, z = w / norm, x / norm, y / norm, z / norm
    return (
        (1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)),
        (2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)),
        (2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)),
    )


def slerp_quat(
    q0: tuple[float, float, float, float],
    q1: tuple[float, float, float, float],
    t: float,
) -> tuple[float, float, float, float]:
    x0, y0, z0, w0 = q0
    x1, y1, z1, w1 = q1
    dot = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1
    if dot < 0.0:
        x1, y1, z1, w1 = -x1, -y1, -z1, -w1
        dot = -dot
    if dot > 0.9995:
        x = x0 + (x1 - x0) * t
        y = y0 + (y1 - y0) * t
        z = z0 + (z1 - z0) * t
        w = w0 + (w1 - w0) * t
        n = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
        return (x / n, y / n, z / n, w / n)
    theta_0 = math.acos(bvh_lib.clamp(dot, -1.0, 1.0))
    sin_theta_0 = math.sin(theta_0)
    theta = theta_0 * t
    s0 = math.cos(theta) - dot * math.sin(theta) / sin_theta_0
    s1 = math.sin(theta) / sin_theta_0
    return (
        s0 * x0 + s1 * x1,
        s0 * y0 + s1 * y1,
        s0 * z0 + s1 * z1,
        s0 * w0 + s1 * w1,
    )


def parse_vmd(path: Path) -> tuple[dict[str, list[VmdKey]], int]:
    data = path.read_bytes()
    header = data[:30].split(b"\x00")[0].decode("ascii", "ignore")
    if not header.startswith("Vocaloid Motion Data"):
        raise ValueError(f"Not a valid VMD file: {path}")

    count = struct.unpack_from("<I", data, 50)[0]
    needed = 54 + count * 111
    if len(data) < needed:
        raise ValueError(f"Truncated VMD file {path}: expected {needed} bytes, got {len(data)}")

    tracks: dict[str, list[VmdKey]] = {}
    frames_by_bone: dict[str, list[int]] = {}
    max_frame = 0
    off = 54
    for _ in range(count):
        name = data[off : off + 15].split(b"\x00")[0].decode("cp932", "replace")
        frame = struct.unpack_from("<I", data, off + 15)[0]
        pos = struct.unpack_from("<3f", data, off + 19)
        quat = struct.unpack_from("<4f", data, off + 31)
        interp = data[off + 47 : off + 111]
        if frame > max_frame:
            max_frame = frame
        tracks.setdefault(name, []).append(VmdKey(frame, pos, quat, interp))
        off += 111

    for name, keys in tracks.items():
        keys.sort(key=lambda k: k.frame)
        # Deduplicate identical frame indices keeping the latest record
        dedup: list[VmdKey] = []
        for k in keys:
            if dedup and dedup[-1].frame == k.frame:
                dedup[-1] = k
            else:
                dedup.append(k)
        tracks[name] = dedup
        frames_by_bone[name] = [k.frame for k in dedup]

    return tracks, max_frame


def sample_vmd_track(
    tracks: dict[str, list[VmdKey]],
    frame_index_cache: dict[str, list[int]],
    bone: str,
    frame_f: float,
) -> tuple[Vec3, Mat3]:
    keys = tracks.get(bone)
    if not keys:
        return (0.0, 0.0, 0.0), IDENT_M3
    frames = frame_index_cache[bone]
    if frame_f <= frames[0]:
        k = keys[0]
        return k.pos, mmd_quat_to_blender_m3(*k.quat)
    if frame_f >= frames[-1]:
        k = keys[-1]
        return k.pos, mmd_quat_to_blender_m3(*k.quat)

    idx = bisect.bisect_right(frames, frame_f)
    k0 = keys[idx - 1]
    k1 = keys[idx]
    span = float(k1.frame - k0.frame)
    if span <= 1e-6:
        return k1.pos, mmd_quat_to_blender_m3(*k1.quat)
    t = (frame_f - k0.frame) / span

    # MMD interpolation layout (64 bytes, first 16 bytes describe X,Y,Z,R curves at stride 4 or 16)
    ip = k1.interp
    tx = eval_vmd_bezier(ip[0], ip[4], ip[8], ip[12], t)
    ty = eval_vmd_bezier(ip[1], ip[5], ip[9], ip[13], t)
    tz = eval_vmd_bezier(ip[2], ip[6], ip[10], ip[14], t)
    tr = eval_vmd_bezier(ip[3], ip[7], ip[11], ip[15], t)

    pos = (
        k0.pos[0] + (k1.pos[0] - k0.pos[0]) * tx,
        k0.pos[1] + (k1.pos[1] - k0.pos[1]) * ty,
        k0.pos[2] + (k1.pos[2] - k0.pos[2]) * tz,
    )
    q = slerp_quat(k0.quat, k1.quat, tr)
    return pos, mmd_quat_to_blender_m3(*q)


def solve_leg_ik(
    side: str,
    hip_pos: Vec3,
    target_ankle: Vec3,
    pole_hint: Vec3,
) -> tuple[Mat3, Mat3]:
    """2-bone analytical leg IK returning world delta rotations (upper_leg, lower_leg) in Blender space."""
    l1 = math.dist(bvh_lib.NEEKO_REST_HEADS[f"{side}UpLeg"], bvh_lib.NEEKO_REST_HEADS[f"{side}Leg"])
    l2 = math.dist(bvh_lib.NEEKO_REST_HEADS[f"{side}Leg"], bvh_lib.NEEKO_REST_HEADS[f"{side}Foot"])

    diff = bvh_lib.v_sub(target_ankle, hip_pos)
    dist = bvh_lib.clamp(bvh_lib.v_len(diff), 0.12, (l1 + l2) * 0.996)
    dir_ha = bvh_lib.v_norm(diff, (0.0, 0.0, -1.0))

    perp = bvh_lib.v_sub(pole_hint, bvh_lib.v_scale(dir_ha, bvh_lib.v_dot(pole_hint, dir_ha)))
    if bvh_lib.v_len(perp) < 1e-5:
        perp = (0.0, -1.0, 0.0)
    bend_dir = bvh_lib.v_norm(perp)

    cos_a = bvh_lib.clamp((l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist), -1.0, 1.0)
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
    knee_pos = bvh_lib.v_add(
        hip_pos,
        bvh_lib.v_add(bvh_lib.v_scale(dir_ha, l1 * cos_a), bvh_lib.v_scale(bend_dir, l1 * sin_a)),
    )

    u_dir = bvh_lib.v_norm(bvh_lib.v_sub(knee_pos, hip_pos))
    s_dir = bvh_lib.v_norm(bvh_lib.v_sub(target_ankle, knee_pos))

    # Compute non-flipping lateral (+X Left) hinge axis directly from forward pole_hint x leg_dir:
    # (-Y forward) x (-Z down) = +X (Left), never flips sign even on straight legs!
    x_raw = bvh_lib.v_cross(bend_dir, dir_ha)
    if bvh_lib.v_len(x_raw) < 1e-5:
        x_ax = (1.0, 0.0, 0.0)
    else:
        x_ax = bvh_lib.v_norm(x_raw)

    def frame_from_down_and_x(down_vec: Vec3) -> Mat3:
        z_ax = bvh_lib.v_scale(down_vec, -1.0)
        y_ax = bvh_lib.v_norm(bvh_lib.v_cross(z_ax, x_ax))
        x_orth = bvh_lib.v_norm(bvh_lib.v_cross(y_ax, z_ax))
        return bvh_lib.m3_from_cols(x_orth, y_ax, z_ax)

    return frame_from_down_and_x(u_dir), frame_from_down_and_x(s_dir)


def mmd_pos_to_blender(p: Vec3, scale: float) -> Vec3:
    return (p[0] * scale, p[2] * scale, p[1] * scale)


def convert_vmd_to_bvh(
    vmd_path: Path,
    out_bvh_path: Path,
    start_sec: float,
    duration_sec: float,
    loop: bool,
    mmd_scale: float = DEFAULT_MMD_TO_M,
    a_pose_deg: float = MMD_A_POSE_DEG,
) -> tuple[int, float]:
    tracks, max_frame = parse_vmd(vmd_path)
    frame_index_cache = {name: [k.frame for k in keys] for name, keys in tracks.items()}

    start_f = max(0.0, start_sec * MMD_FPS)
    max_avail_sec = max(1.0, (max_frame - start_f) / MMD_FPS)
    actual_dur = min(duration_sec, max_avail_sec) if duration_sec > 0 else max_avail_sec
    num_frames = max(6, int(round(actual_dur * MMD_FPS)) + 1)

    a_pose_rad = math.radians(a_pose_deg)
    # In Blender (-Y forward): rotating LeftArm (+X) around +Y by +a_pose_rad lowers arm (-Z);
    # rotating RightArm (-X) around +Y by -a_pose_rad lowers arm (-Z).
    r_apose_l = bvh_lib.rot_axis_angle((0.0, 1.0, 0.0), +a_pose_rad)
    r_apose_r = bvh_lib.rot_axis_angle((0.0, 1.0, 0.0), -a_pose_rad)

    mmd_finger_map = {
        "Thumb": ("親指", ("０", "１", "２")),
        "Index": ("人指", ("１", "２", "３")),
        "Middle": ("中指", ("１", "２", "３")),
        "Ring": ("薬指", ("１", "２", "３")),
        "Pinky": ("小指", ("１", "２", "３")),
    }

    poses: list[bvh_lib.PoseBuilder] = []
    for i in range(num_frames):
        f = start_f + (i / float(num_frames - 1)) * (actual_dur * MMD_FPS)

        p_root, r_root = sample_vmd_track(tracks, frame_index_cache, "全ての親", f)
        p_ctr, r_ctr = sample_vmd_track(tracks, frame_index_cache, "センター", f)
        p_grv, r_grv = sample_vmd_track(tracks, frame_index_cache, "グルーブ", f)
        _, r_lower = sample_vmd_track(tracks, frame_index_cache, "下半身", f)
        _, r_upper = sample_vmd_track(tracks, frame_index_cache, "上半身", f)
        _, r_upper2 = sample_vmd_track(tracks, frame_index_cache, "上半身2", f)
        _, r_neck = sample_vmd_track(tracks, frame_index_cache, "首", f)
        _, r_head = sample_vmd_track(tracks, frame_index_cache, "頭", f)

        hips_delta = bvh_lib.v_add(
            mmd_pos_to_blender(p_root, mmd_scale),
            bvh_lib.v_add(mmd_pos_to_blender(p_ctr, mmd_scale), mmd_pos_to_blender(p_grv, mmd_scale)),
        )
        r_base = bvh_lib.m3_mul(r_root, bvh_lib.m3_mul(r_ctr, r_grv))
        r_hips = bvh_lib.m3_mul(r_base, r_lower)

        # Sibling spine! In MMD, 上半身 does not inherit 下半身 rotation.
        r_spine = bvh_lib.m3_mul(r_base, r_upper)
        r_chest = bvh_lib.m3_mul(r_spine, bvh_lib.m3_mul(r_upper2, IDENT_M3))
        r_upper_chest = r_chest
        r_neck_w = bvh_lib.m3_mul(r_upper_chest, r_neck)
        r_head_w = bvh_lib.m3_mul(r_neck_w, r_head)

        pb = bvh_lib.PoseBuilder(hips_delta=hips_delta)
        pb.set_world_rot("Hips", r_hips)
        pb.set_world_rot("Spine", r_spine)
        pb.set_world_rot("Spine1", r_chest)
        pb.set_world_rot("Spine2", r_upper_chest)
        pb.set_world_rot("Neck", r_neck_w)
        pb.set_world_rot("Head", r_head_w)

        # Arms (MMD A-pose rest converted to VRM T-pose)
        for side, prefix, r_apose in (("Left", "左", r_apose_l), ("Right", "右", r_apose_r)):
            _, r_sh = sample_vmd_track(tracks, frame_index_cache, f"{prefix}肩", f)
            _, r_arm = sample_vmd_track(tracks, frame_index_cache, f"{prefix}腕", f)
            _, r_elb = sample_vmd_track(tracks, frame_index_cache, f"{prefix}ひじ", f)
            _, r_wri = sample_vmd_track(tracks, frame_index_cache, f"{prefix}手首", f)

            r_sh_w = bvh_lib.m3_mul(r_upper_chest, r_sh)
            r_arm_w = bvh_lib.m3_mul(r_sh_w, bvh_lib.m3_mul(r_apose, r_arm))
            r_elb_w = bvh_lib.m3_mul(r_arm_w, r_elb)
            r_wri_w = bvh_lib.m3_mul(r_elb_w, r_wri)

            pb.set_world_rot(f"{side}Shoulder", r_sh_w)
            pb.set_world_rot(f"{side}Arm", r_arm_w)
            pb.set_world_rot(f"{side}ForeArm", r_elb_w)
            pb.set_world_rot(f"{side}Hand", r_wri_w)

            # Fingers (inherit hand rotation if unkeyframed)
            for bvh_fname, (mmd_fname, nums) in mmd_finger_map.items():
                cur_r = r_wri_w
                for idx_ph, num_ch in enumerate(nums, start=1):
                    mmd_b = f"{prefix}{mmd_fname}{num_ch}"
                    if mmd_b in tracks:
                        _, r_f = sample_vmd_track(tracks, frame_index_cache, mmd_b, f)
                        cur_r = bvh_lib.m3_mul(cur_r, r_f)
                    pb.set_world_rot(f"{side}Hand{bvh_fname}{idx_ph}", cur_r)

        # Legs: solve 2-bone Foot IK from 左足ＩＫ / 右足ＩＫ when present, else direct FK
        pb.compute_positions(["Hips", "LeftUpLeg", "RightUpLeg"])
        for side, prefix in (("Left", "左"), ("Right", "右")):
            ik_name = f"{prefix}足ＩＫ"
            _, r_thigh_fk = sample_vmd_track(tracks, frame_index_cache, f"{prefix}足", f)
            _, r_shin_fk = sample_vmd_track(tracks, frame_index_cache, f"{prefix}ひざ", f)
            _, r_ankle_fk = sample_vmd_track(tracks, frame_index_cache, f"{prefix}足首", f)

            if ik_name in tracks:
                p_ik, r_ik = sample_vmd_track(tracks, frame_index_cache, ik_name, f)
                ankle_rest = bvh_lib.NEEKO_REST_HEADS[f"{side}Foot"]
                ik_delta = mmd_pos_to_blender(p_ik, mmd_scale)
                # Center X/Y also shifts base foot target if 全ての親 is moved
                root_shift = mmd_pos_to_blender(p_root, mmd_scale)
                target_ankle = bvh_lib.v_add(ankle_rest, bvh_lib.v_add(root_shift, ik_delta))
                # Pole steered by hip forward (-Y) + optional FK thigh hint
                r_pole_ref = bvh_lib.m3_mul(r_hips, r_thigh_fk)
                pole = bvh_lib.m3_vec(r_pole_ref, (0.0, -1.0, 0.0))
                r_upleg_w, r_lowleg_w = solve_leg_ik(side, pb.world_pos[f"{side}UpLeg"], target_ankle, pole)
                # Combine leg roll around shin/foot with IK target rotation
                r_foot_w = bvh_lib.m3_mul(r_ik, r_ankle_fk)
            else:
                r_upleg_w = bvh_lib.m3_mul(r_hips, r_thigh_fk)
                r_lowleg_w = bvh_lib.m3_mul(r_upleg_w, r_shin_fk)
                r_foot_w = bvh_lib.m3_mul(r_lowleg_w, r_ankle_fk)

            pb.set_world_rot(f"{side}UpLeg", r_upleg_w)
            pb.set_world_rot(f"{side}Leg", r_lowleg_w)
            pb.set_world_rot(f"{side}Foot", r_foot_w)
            pb.set_world_rot(f"{side}ToeBase", r_foot_w)

        poses.append(pb)

    # Optional smooth loop closure over final 10%
    if loop and num_frames >= 12:
        blend_n = max(4, int(round(num_frames * 0.10)))
        start_idx = num_frames - blend_n
        p0 = poses[0]
        for k in range(blend_n):
            idx = start_idx + k
            alpha = bvh_lib.smoothstep01((k + 1) / float(blend_n))
            pk = poses[idx]
            pk.hips_delta = bvh_lib.v_lerp(pk.hips_delta, p0.hips_delta, alpha)
            for b in bvh_lib.BONE_PARENT:
                pk.world_rot[b] = bvh_lib.blend_mat3(pk.world_rot[b], p0.world_rot[b], alpha)

    # Serialize BVH
    bone_order: list[str] = []
    bvh_lib.collect_bone_order("Hips", bone_order)
    header = ["HIERARCHY", *bvh_lib.format_bvh_hierarchy("Hips")]
    motion_lines = [
        "MOTION",
        f"Frames: {num_frames}",
        f"Frame Time: {1.0 / MMD_FPS:.6f}",
    ]
    for pb in poses:
        hx, hy, hz = bvh_lib.to_bvh_vec(bvh_lib.v_add(bvh_lib.NEEKO_REST_HEADS["Hips"], pb.hips_delta))
        vals: list[str] = [f"{hx:.6f}", f"{hy:.6f}", f"{hz:.6f}"]
        for b in bone_order:
            parent = bvh_lib.BONE_PARENT[b]
            p_rot = pb.world_rot[parent] if parent else IDENT_M3
            local_rot = bvh_lib.m3_mul(bvh_lib.m3_transpose(p_rot), pb.world_rot[b])
            rz, rx, ry = bvh_lib.m3_to_bvh_euler_zxy(local_rot)
            vals.extend((f"{rz:.4f}", f"{rx:.4f}", f"{ry:.4f}"))
        motion_lines.append(" ".join(vals))

    out_bvh_path.parent.mkdir(parents=True, exist_ok=True)
    out_bvh_path.write_text("\n".join(header + motion_lines) + "\n", encoding="utf-8")
    return num_frames, round(actual_dur, 2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert MMD .vmd dance to Neeko BVH.")
    parser.add_argument("--input", required=True, help="Path to .vmd file")
    parser.add_argument("--output", required=True, help="Output .bvh path")
    parser.add_argument("--start-sec", type=float, default=0.0, help="Trim start time in seconds")
    parser.add_argument("--duration-sec", type=float, default=18.0, help="Clip duration in seconds (0 = full)")
    parser.add_argument("--loop", action="store_true", help="Blend tail smoothly back to frame 0")
    parser.add_argument("--scale", type=float, default=DEFAULT_MMD_TO_M, help="MMD unit to meters scale")
    parser.add_argument("--apose-deg", type=float, default=MMD_A_POSE_DEG, help="MMD arm A-pose angle in degrees")
    args = parser.parse_args()

    frames, dur = convert_vmd_to_bvh(
        Path(args.input),
        Path(args.output),
        start_sec=args.start_sec,
        duration_sec=args.duration_sec,
        loop=args.loop,
        mmd_scale=args.scale,
        a_pose_deg=args.apose_deg,
    )
    print(f"[vmd2bvh] OK {args.output} frames={frames} durationSec={dur:.2f}")


if __name__ == "__main__":
    main()
