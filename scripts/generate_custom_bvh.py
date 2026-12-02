"""Generate procedural anime-crafted BVH motion clips for Neeko's 6 extended slots.

Outputs directly into `apps/client/assets/mocap_inbox/*.bvh` matching Neeko's exact
VRM 1.0 rest proportions (`height=1.4313m`, `-Y` forward, `+Z` up, `+X` left),
ready for `pnpm bake:vrma`.

Usage:
  python scripts/generate_custom_bvh.py
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Callable

FPS = 30
TAU = math.pi * 2.0
ROOT_DIR = Path(__file__).resolve().parent.parent
INBOX_DIR = ROOT_DIR / "apps" / "client" / "assets" / "mocap_inbox"

# Exact Neeko VRM rest bone heads in Blender space (+X=Left, -Y=Forward, +Z=Up)
NEEKO_REST_HEADS: dict[str, tuple[float, float, float]] = {
    "Hips": (0.0, -0.0037, 0.7915),
    "Spine": (0.0, -0.0149, 0.8382),
    "Spine1": (0.0, -0.0177, 0.9390),
    "Spine2": (0.0, -0.0046, 1.0349),
    "Neck": (0.0, 0.0295, 1.1525),
    "Head": (0.0, 0.0217, 1.2146),
    "LeftShoulder": (0.0198, 0.0220, 1.1289),
    "LeftArm": (0.0890, 0.0220, 1.1189),
    "LeftForeArm": (0.2839, 0.0220, 1.1189),
    "LeftHand": (0.4678, 0.0220, 1.1189),
    "RightShoulder": (-0.0198, 0.0220, 1.1289),
    "RightArm": (-0.0890, 0.0220, 1.1189),
    "RightForeArm": (-0.2839, 0.0220, 1.1189),
    "RightHand": (-0.4678, 0.0220, 1.1189),
    "LeftUpLeg": (0.0681, -0.0005, 0.7562),
    "LeftLeg": (0.0681, 0.0061, 0.4432),
    "LeftFoot": (0.0681, 0.0274, 0.0874),
    "LeftToeBase": (0.0681, -0.0686, 0.0869),
    "RightUpLeg": (-0.0681, -0.0005, 0.7562),
    "RightLeg": (-0.0681, 0.0061, 0.4432),
    "RightFoot": (-0.0681, 0.0274, 0.0874),
    "RightToeBase": (-0.0681, -0.0686, 0.0869),
}

# Finger rest offsets (along +X for Left, -X for Right)
for _side, _sx in (("Left", 1.0), ("Right", -1.0)):
    _hx, _hy, _hz = NEEKO_REST_HEADS[f"{_side}Hand"]
    NEEKO_REST_HEADS[f"{_side}HandThumb1"] = (_hx + _sx * 0.018, _hy - 0.014, _hz - 0.006)
    NEEKO_REST_HEADS[f"{_side}HandThumb2"] = (_hx + _sx * 0.036, _hy - 0.024, _hz - 0.008)
    NEEKO_REST_HEADS[f"{_side}HandThumb3"] = (_hx + _sx * 0.052, _hy - 0.030, _hz - 0.010)
    for _fname, _fy, _fz in (
        ("Index", -0.014, 0.003),
        ("Middle", -0.002, 0.005),
        ("Ring", 0.010, 0.003),
        ("Pinky", 0.020, 0.0),
    ):
        NEEKO_REST_HEADS[f"{_side}Hand{_fname}1"] = (_hx + _sx * 0.050, _hy + _fy, _hz + _fz)
        NEEKO_REST_HEADS[f"{_side}Hand{_fname}2"] = (_hx + _sx * 0.074, _hy + _fy, _hz + _fz)
        NEEKO_REST_HEADS[f"{_side}Hand{_fname}3"] = (_hx + _sx * 0.092, _hy + _fy, _hz + _fz)

BONE_PARENT: dict[str, str | None] = {
    "Hips": None,
    "Spine": "Hips",
    "Spine1": "Spine",
    "Spine2": "Spine1",
    "Neck": "Spine2",
    "Head": "Neck",
    "LeftShoulder": "Spine2",
    "LeftArm": "LeftShoulder",
    "LeftForeArm": "LeftArm",
    "LeftHand": "LeftForeArm",
    "RightShoulder": "Spine2",
    "RightArm": "RightShoulder",
    "RightForeArm": "RightArm",
    "RightHand": "RightForeArm",
    "LeftUpLeg": "Hips",
    "LeftLeg": "LeftUpLeg",
    "LeftFoot": "LeftLeg",
    "LeftToeBase": "LeftFoot",
    "RightUpLeg": "Hips",
    "RightLeg": "RightUpLeg",
    "RightFoot": "RightLeg",
    "RightToeBase": "RightFoot",
}

for _side in ("Left", "Right"):
    for _fname in ("Thumb", "Index", "Middle", "Ring", "Pinky"):
        BONE_PARENT[f"{_side}Hand{_fname}1"] = f"{_side}Hand"
        BONE_PARENT[f"{_side}Hand{_fname}2"] = f"{_side}Hand{_fname}1"
        BONE_PARENT[f"{_side}Hand{_fname}3"] = f"{_side}Hand{_fname}2"

BONE_CHILDREN: dict[str, list[str]] = {k: [] for k in BONE_PARENT}
for _b, _p in BONE_PARENT.items():
    if _p is not None:
        BONE_CHILDREN[_p].append(_b)

END_SITE_OFFSETS: dict[str, tuple[float, float, float]] = {
    "Head": (0.0, -0.001, 0.094),
    "LeftToeBase": (0.0, -0.045, 0.0),
    "RightToeBase": (0.0, -0.045, 0.0),
}
for _side, _sx in (("Left", 1.0), ("Right", -1.0)):
    END_SITE_OFFSETS[f"{_side}HandThumb3"] = (_sx * 0.015, -0.004, 0.0)
    for _fname in ("Index", "Middle", "Ring", "Pinky"):
        END_SITE_OFFSETS[f"{_side}Hand{_fname}3"] = (_sx * 0.016, 0.0, 0.0)

UPPER_ARM_LEN = math.dist(NEEKO_REST_HEADS["LeftArm"], NEEKO_REST_HEADS["LeftForeArm"])
LOWER_ARM_LEN = math.dist(NEEKO_REST_HEADS["LeftForeArm"], NEEKO_REST_HEADS["LeftHand"])

# ---------------------------------------------------------------------------
# Minimal 3D vector & 3x3 rotation matrix helpers (zero external deps)
# ---------------------------------------------------------------------------

Vec3 = tuple[float, float, float]
Mat3 = tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]

IDENT_M3: Mat3 = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))

# M_to_bvh converts Blender (+X Left, -Y Forward, +Z Up) -> BVH (-X, +Z, +Y)
# Matches Blender `import_anim.bvh(axis_forward='-Z', axis_up='Y')`, det = +1.
M_TO_BVH: Mat3 = (
    (-1.0, 0.0, 0.0),
    (0.0, 0.0, 1.0),
    (0.0, 1.0, 0.0),
)
M_TO_BLENDER: Mat3 = (
    (-1.0, 0.0, 0.0),
    (0.0, 0.0, 1.0),
    (0.0, 1.0, 0.0),
)


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


def smoothstep01(u: float) -> float:
    u = clamp(u, 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def smootherstep01(u: float) -> float:
    u = clamp(u, 0.0, 1.0)
    return u * u * u * (u * (u * 6.0 - 15.0) + 10.0)


def v_add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_scale(a: Vec3, s: float) -> Vec3:
    return (a[0] * s, a[1] * s, a[2] * s)


def v_dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def v_cross(a: Vec3, b: Vec3) -> Vec3:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def v_len(a: Vec3) -> float:
    return math.sqrt(v_dot(a, a))


def v_norm(a: Vec3, fallback: Vec3 = (0.0, 0.0, 1.0)) -> Vec3:
    l = v_len(a)
    if l < 1e-8:
        return fallback
    return (a[0] / l, a[1] / l, a[2] / l)


def to_bvh_vec(v: Vec3) -> Vec3:
    return (-v[0], v[2], v[1])


def m3_mul(a: Mat3, b: Mat3) -> Mat3:
    return (
        (
            a[0][0] * b[0][0] + a[0][1] * b[1][0] + a[0][2] * b[2][0],
            a[0][0] * b[0][1] + a[0][1] * b[1][1] + a[0][2] * b[2][1],
            a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2] * b[2][2],
        ),
        (
            a[1][0] * b[0][0] + a[1][1] * b[1][0] + a[1][2] * b[2][0],
            a[1][0] * b[0][1] + a[1][1] * b[1][1] + a[1][2] * b[2][1],
            a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2] * b[2][2],
        ),
        (
            a[2][0] * b[0][0] + a[2][1] * b[1][0] + a[2][2] * b[2][0],
            a[2][0] * b[0][1] + a[2][1] * b[1][1] + a[2][2] * b[2][1],
            a[2][0] * b[0][2] + a[2][1] * b[1][2] + a[2][2] * b[2][2],
        ),
    )


def m3_transpose(m: Mat3) -> Mat3:
    return (
        (m[0][0], m[1][0], m[2][0]),
        (m[0][1], m[1][1], m[2][1]),
        (m[0][2], m[1][2], m[2][2]),
    )


def m3_vec(m: Mat3, v: Vec3) -> Vec3:
    return (
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    )


def rot_axis_angle(axis: Vec3, rad: float) -> Mat3:
    if abs(rad) < 1e-8:
        return IDENT_M3
    ux, uy, uz = v_norm(axis)
    c = math.cos(rad)
    s = math.sin(rad)
    ic = 1.0 - c
    return (
        (c + ux * ux * ic, ux * uy * ic - uz * s, ux * uz * ic + uy * s),
        (uy * ux * ic + uz * s, c + uy * uy * ic, uy * uz * ic - ux * s),
        (uz * ux * ic - uy * s, uz * uy * ic + ux * s, c + uz * uz * ic),
    )


def rot_euler_xyz(rx_deg: float, ry_deg: float, rz_deg: float) -> Mat3:
    """Intrinsic Z->Y->X or extrinsic X->Y->Z in Blender space: Rz @ Ry @ Rx."""
    mx = rot_axis_angle((1.0, 0.0, 0.0), math.radians(rx_deg))
    my = rot_axis_angle((0.0, 1.0, 0.0), math.radians(ry_deg))
    mz = rot_axis_angle((0.0, 0.0, 1.0), math.radians(rz_deg))
    return m3_mul(mz, m3_mul(my, mx))


def m3_from_cols(c0: Vec3, c1: Vec3, c2: Vec3) -> Mat3:
    return (
        (c0[0], c1[0], c2[0]),
        (c0[1], c1[1], c2[1]),
        (c0[2], c1[2], c2[2]),
    )


def v_lerp(a: Vec3, b: Vec3, w: float) -> Vec3:
    w = clamp(w, 0.0, 1.0)
    return (a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w)


def blend_mat3(m0: Mat3, m1: Mat3, w: float) -> Mat3:
    """Blend two orthonormal rotation matrices smoothly via column lerp + re-orthonormalization."""
    w = clamp(w, 0.0, 1.0)
    if w <= 1e-6:
        return m0
    if w >= 1.0 - 1e-6:
        return m1
    c0 = v_norm(v_lerp((m0[0][0], m0[1][0], m0[2][0]), (m1[0][0], m1[1][0], m1[2][0]), w))
    c2_approx = v_lerp((m0[0][2], m0[1][2], m0[2][2]), (m1[0][2], m1[1][2], m1[2][2]), w)
    c1 = v_norm(v_cross(c2_approx, c0))
    c2 = v_norm(v_cross(c0, c1))
    return m3_from_cols(c0, c1, c2)


def m3_to_bvh_euler_zxy(m_blender_world: Mat3) -> tuple[float, float, float]:
    """Convert Blender world rotation delta to BVH ZXY intrinsic Euler degrees (rz, rx, ry)."""
    r = m3_mul(M_TO_BVH, m3_mul(m_blender_world, M_TO_BLENDER))
    sx = clamp(r[2][1], -1.0, 1.0)
    rx = math.asin(sx)
    cx = math.cos(rx)
    if abs(cx) > 1e-6:
        rz = math.atan2(-r[0][1], r[1][1])
        ry = math.atan2(-r[2][0], r[2][2])
    else:
        ry = 0.0
        rz = math.atan2(r[1][0], r[0][0])
    return (math.degrees(rz), math.degrees(rx), math.degrees(ry))


def solve_arm_ik(
    side: str,
    shoulder_pos: Vec3,
    target_wrist: Vec3,
    pole_hint: Vec3,
    hand_roll_deg: float = 0.0,
) -> tuple[Mat3, Mat3, Mat3]:
    """Analytical 2-bone IK returning world delta rotations (upper_arm, lower_arm, hand) in Blender space."""
    sign = 1.0 if side == "Left" else -1.0
    l1 = UPPER_ARM_LEN
    l2 = LOWER_ARM_LEN

    diff = v_sub(target_wrist, shoulder_pos)
    dist = clamp(v_len(diff), 0.04, (l1 + l2) * 0.996)
    dir_sw = v_norm(diff, (sign, 0.0, 0.0))

    # Bend plane normal using pole_hint
    perp = v_sub(pole_hint, v_scale(dir_sw, v_dot(pole_hint, dir_sw)))
    if v_len(perp) < 1e-5:
        perp = (0.0, 0.0, -1.0)
    bend_dir = v_norm(perp)

    cos_a = clamp((l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist), -1.0, 1.0)
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))

    elbow_pos = v_add(
        shoulder_pos,
        v_add(v_scale(dir_sw, l1 * cos_a), v_scale(bend_dir, l1 * sin_a)),
    )

    u_dir = v_norm(v_sub(elbow_pos, shoulder_pos))
    f_dir = v_norm(v_sub(target_wrist, elbow_pos))

    # Consistent hinge normal: for left arm (+X rest), forward elbow bend has hinge along +Z/+Y
    hinge_raw = v_cross(u_dir, f_dir)
    if v_len(hinge_raw) < 1e-5:
        hinge_raw = (0.0, 0.0, sign)
    hinge = v_norm(hinge_raw)

    def frame_for_arm(limb_dir: Vec3) -> Mat3:
        # Rest arm points along (sign, 0, 0). Map x_axis = sign * limb_dir
        x_ax = v_scale(limb_dir, sign)
        # Choose z_ax from hinge or orthogonalized up so forearm twist stays natural
        z_ax = v_norm(v_sub(hinge, v_scale(x_ax, v_dot(hinge, x_ax))), (0.0, 0.0, 1.0))
        if v_dot(z_ax, (0.0, 0.0, 1.0)) < -0.5 and abs(limb_dir[2]) < 0.85:
            # Keep local Z generally upward when comfortable
            pass
        y_ax = v_norm(v_cross(z_ax, x_ax))
        z_ax = v_norm(v_cross(x_ax, y_ax))
        return m3_from_cols(x_ax, y_ax, z_ax)

    # Align upper arm with hinge axis scaled by sign so elbow flexion stays natural
    u_x = v_scale(u_dir, sign)
    # In rest pose, bending forearm forward (-Y) around +Z gives u_dir x f_dir = (+X)x(-Y) = -Z for Left!
    # Wait: for Right (-X) bending forward (-Y): (-X)x(-Y) = +Z!
    # So rest hinge axis for natural elbow flexion is (0, 0, -sign)!
    z_hinge = v_scale(hinge, -sign)
    u_y = v_norm(v_cross(z_hinge, u_x))
    u_z = v_norm(v_cross(u_x, u_y))
    r_upper = m3_from_cols(u_x, u_y, u_z)

    f_x = v_scale(f_dir, sign)
    f_y = v_norm(v_cross(z_hinge, f_x))
    f_z = v_norm(v_cross(f_x, f_y))
    r_lower = m3_from_cols(f_x, f_y, f_z)

    # Apply optional forearm/hand pronation-supination roll around limb axis
    r_hand = m3_mul(r_lower, rot_axis_angle((sign, 0.0, 0.0), math.radians(hand_roll_deg)))
    return r_upper, r_lower, r_hand


def orient_hand_toward(
    forearm_rot: Mat3,
    side: str,
    finger_dir: Vec3,
    palm_normal: Vec3,
) -> Mat3:
    """Build exact world rotation delta for hand so fingers point along `finger_dir` and palm faces `palm_normal`."""
    sign = 1.0 if side == "Left" else -1.0
    x_ax = v_scale(v_norm(finger_dir), sign)
    # In rest pose, palm faces -Z (downward), back of hand faces +Z
    z_proj = v_sub(v_scale(v_norm(palm_normal), -1.0), v_scale(x_ax, v_dot(v_scale(v_norm(palm_normal), -1.0), x_ax)))
    if v_len(z_proj) < 1e-5:
        return forearm_rot
    z_ax = v_norm(z_proj)
    y_ax = v_norm(v_cross(z_ax, x_ax))
    z_ax = v_norm(v_cross(x_ax, y_ax))
    return m3_from_cols(x_ax, y_ax, z_ax)


# ---------------------------------------------------------------------------
# Forward Kinematics evaluation in Blender space for tracking Head/Shoulder
# ---------------------------------------------------------------------------

class PoseBuilder:
    def __init__(self, hips_delta: Vec3 = (0.0, 0.0, 0.0)) -> None:
        self.hips_delta = hips_delta
        self.world_rot: dict[str, Mat3] = {b: IDENT_M3 for b in BONE_PARENT}
        self.world_pos: dict[str, Vec3] = {}

    def set_world_rot(self, bone: str, rot: Mat3) -> None:
        self.world_rot[bone] = rot

    def set_rel_euler(self, bone: str, rx_deg: float, ry_deg: float, rz_deg: float) -> None:
        parent = BONE_PARENT[bone]
        p_rot = self.world_rot[parent] if parent else IDENT_M3
        self.world_rot[bone] = m3_mul(p_rot, rot_euler_xyz(rx_deg, ry_deg, rz_deg))

    def compute_positions(self, bone_subset: list[str] | None = None) -> None:
        order = bone_subset or list(BONE_PARENT.keys())
        for b in order:
            parent = BONE_PARENT[b]
            if parent is None:
                self.world_pos[b] = v_add(NEEKO_REST_HEADS[b], self.hips_delta)
            else:
                rest_off = v_sub(NEEKO_REST_HEADS[b], NEEKO_REST_HEADS[parent])
                p_pos = self.world_pos[parent]
                p_rot = self.world_rot[parent]
                self.world_pos[b] = v_add(p_pos, m3_vec(p_rot, rest_off))

    def set_relaxed_fingers(
        self,
        side: str,
        thumb_deg: tuple[float, float, float] = (8.0, 12.0, 14.0),
        index_deg: tuple[float, float, float] = (14.0, 18.0, 12.0),
        middle_deg: tuple[float, float, float] = (17.0, 22.0, 15.0),
        ring_deg: tuple[float, float, float] = (20.0, 26.0, 18.0),
        little_deg: tuple[float, float, float] = (24.0, 30.0, 20.0),
    ) -> None:
        """Set explicit finger curls in hand space (positive deg = natural palmward curl)."""
        curl_sign = 1.0 if side == "Left" else -1.0
        hand_rot = self.world_rot[f"{side}Hand"]
        specs = (
            ("Thumb", thumb_deg),
            ("Index", index_deg),
            ("Middle", middle_deg),
            ("Ring", ring_deg),
            ("Pinky", little_deg),
        )
        for fname, degs in specs:
            cur = hand_rot
            for idx, deg in enumerate(degs, start=1):
                if fname == "Thumb":
                    axis = (0.0, -0.35, -0.94 * curl_sign)
                else:
                    axis = (0.0, curl_sign, 0.0)
                cur = m3_mul(cur, rot_axis_angle(axis, math.radians(deg)))
                self.world_rot[f"{side}Hand{fname}{idx}"] = cur


def setup_standing_legs(pb: PoseBuilder, knee_bend_deg: float = 4.0, toe_out_deg: float = 3.0, hip_drop: float = 0.0) -> None:
    """Natural relaxed standing leg base with optional bend and toe turnout."""
    pb.set_rel_euler("LeftUpLeg", -knee_bend_deg * 0.45, toe_out_deg, -1.2)
    pb.set_rel_euler("LeftLeg", knee_bend_deg, 0.0, 0.0)
    pb.set_rel_euler("LeftFoot", -knee_bend_deg * 0.55, 0.0, 1.2)
    pb.set_rel_euler("LeftToeBase", 0.0, 0.0, 0.0)

    pb.set_rel_euler("RightUpLeg", -knee_bend_deg * 0.45, -toe_out_deg, 1.2)
    pb.set_rel_euler("RightLeg", knee_bend_deg, 0.0, 0.0)
    pb.set_rel_euler("RightFoot", -knee_bend_deg * 0.55, 0.0, -1.2)
    pb.set_rel_euler("RightToeBase", 0.0, 0.0, 0.0)


def setup_seated_legs(pb: PoseBuilder, thigh_pitch_deg: float = -84.0, knee_bend_deg: float = 86.0, adduct_deg: float = 5.5) -> None:
    """Clean seated leg pose for Neeko's cyber desk chair (knees together, shins vertical)."""
    # In Blender space: +X is Left, -Y is Forward, +Z is Up.
    # Negative X rotation swings -Z thigh forward toward -Y!
    pb.set_rel_euler("LeftUpLeg", thigh_pitch_deg, 0.0, -adduct_deg)
    pb.set_rel_euler("LeftLeg", knee_bend_deg, 0.0, adduct_deg * 0.65)
    pb.set_rel_euler("LeftFoot", -(thigh_pitch_deg + knee_bend_deg) + 4.0, 0.0, 0.0)
    pb.set_rel_euler("LeftToeBase", -4.0, 0.0, 0.0)

    pb.set_rel_euler("RightUpLeg", thigh_pitch_deg, 0.0, adduct_deg)
    pb.set_rel_euler("RightLeg", knee_bend_deg, 0.0, -adduct_deg * 0.65)
    pb.set_rel_euler("RightFoot", -(thigh_pitch_deg + knee_bend_deg) + 4.0, 0.0, 0.0)
    pb.set_rel_euler("RightToeBase", -4.0, 0.0, 0.0)


def apply_relaxed_idle_arms(pb: PoseBuilder, spread_deg: float = 0.0) -> None:
    """Natural standing arms clear of maid apron, matching writeRelaxedIdlePose."""
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])
    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]
    # Natural relaxed wrist targets outside apron/skirt (apron X ~ ±0.16)
    l_wrist = v_add(l_sh, (0.10 + spread_deg * 0.002, -0.055, -0.345))
    r_wrist = v_add(r_sh, (-0.10 - spread_deg * 0.002, -0.055, -0.345))
    lu, ll, lh = solve_arm_ik("Left", l_sh, l_wrist, (0.45, 0.65, -0.35), hand_roll_deg=14.0)
    ru, rl, rh = solve_arm_ik("Right", r_sh, r_wrist, (-0.45, 0.65, -0.35), hand_roll_deg=-14.0)
    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)
    pb.set_relaxed_fingers("Left")
    pb.set_relaxed_fingers("Right")


# ---------------------------------------------------------------------------
# 6 Anime-Crafted Motion Generators
# ---------------------------------------------------------------------------

def gen_thinking_chin(u: float) -> PoseBuilder:
    """3.5s loop: Right hand cupped under chin tracking tilted head; left forearm across waist."""
    ph = u * TAU
    sway = math.sin(ph)
    ponder = math.sin(ph - 0.5)
    breathe = 0.5 + 0.5 * math.sin(ph * 2.0)

    # Subtle weight shift to left leg
    pb = PoseBuilder(hips_delta=(0.014 + sway * 0.008, 0.0, -0.004))
    pb.set_rel_euler("Hips", 0.5, -2.5 + sway * 1.5, -2.8 - sway * 1.2)
    pb.set_rel_euler("Spine", 1.8, 1.5 - sway * 1.0, 2.2 + sway * 1.0)
    pb.set_rel_euler("Spine1", 1.2 - breathe * 0.8, 1.0, 1.5)
    pb.set_rel_euler("Spine2", 0.8 - breathe * 0.6, 0.5, 1.2)
    pb.set_rel_euler("Neck", 2.0, -2.5 + ponder * 2.0, 4.0 + sway * 2.2)
    pb.set_rel_euler("Head", 3.5 + ponder * 1.8, -3.5 + ponder * 3.0, 6.5 + sway * 3.0)

    setup_standing_legs(pb, knee_bend_deg=4.0, toe_out_deg=3.5)

    pb.set_rel_euler("LeftShoulder", 0.0, -4.0, 3.0)
    pb.set_rel_euler("RightShoulder", -2.0, 6.0, -4.0)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Compute chin anchor in Head space so hand stays locked under chin with zero face clip!
    head_pos = pb.world_pos["Head"]
    head_rot = pb.world_rot["Head"]
    # Chin bottom in rest pose is ~Y=-0.068, Z=1.180 -> offset from Head (0, 0.0217, 1.2146) is (-0.016, -0.095, -0.048)
    chin_wrist_local = (-0.020, -0.102, -0.068 + ponder * 0.004)
    r_wrist = v_add(head_pos, m3_vec(head_rot, chin_wrist_local))

    r_sh = pb.world_pos["RightArm"]
    ru, rl, _ = solve_arm_ik("Right", r_sh, r_wrist, (-0.55, -0.35, -0.75))
    # Orient right fingers gently curled toward chin/cheek
    palm_target = m3_vec(head_rot, (0.25, 0.65, 0.55))
    finger_target = m3_vec(head_rot, (0.22, 0.25, 0.94))
    rh = orient_hand_toward(rl, "Right", finger_target, palm_target)

    # Left forearm folded gracefully across waist, clearing apron (Y ~ -0.165), loosely supporting near right elbow
    l_sh = pb.world_pos["LeftArm"]
    l_wrist = (-0.045 + sway * 0.008, -0.175, 0.935 + breathe * 0.006)
    lu, ll, lh_raw = solve_arm_ik("Left", l_sh, l_wrist, (0.65, -0.25, -0.75))
    lh = orient_hand_toward(ll, "Left", (-0.85, -0.25, 0.30), (0.0, 0.35, -0.92))

    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)

    # Right hand: thumb/index gently resting under chin, middle/ring/little softly curled
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(12.0, 14.0, 10.0),
        index_deg=(18.0, 26.0, 16.0),
        middle_deg=(28.0, 38.0, 24.0),
        ring_deg=(38.0, 48.0, 32.0),
        little_deg=(42.0, 52.0, 36.0),
    )
    pb.set_relaxed_fingers("Left")
    return pb


def gen_typing_desk(u: float) -> PoseBuilder:
    """3.0s loop (sofa_sit): Seated at desk chair, leaning slightly forward, crisp alternating keyboard typing."""
    ph = u * TAU
    breathe = 0.5 + 0.5 * math.sin(ph)
    scan_yaw = math.sin(ph) * 4.5 + math.sin(ph * 2.0) * 1.5
    head_nod = math.sin(ph * 3.0) * 1.5

    pb = PoseBuilder(hips_delta=(0.0, 0.0, 0.0))
    pb.set_rel_euler("Hips", -3.0, 0.0, 0.0)
    pb.set_rel_euler("Spine", 5.5, 0.0, 0.0)
    pb.set_rel_euler("Spine1", 4.0 - breathe * 0.8, 0.0, 0.0)
    pb.set_rel_euler("Spine2", 2.5 - breathe * 0.6, 0.0, 0.0)
    pb.set_rel_euler("Neck", -2.5, scan_yaw * 0.35, 0.0)
    pb.set_rel_euler("Head", 4.0 + head_nod, scan_yaw * 0.65, math.sin(ph) * 1.5)

    setup_seated_legs(pb, thigh_pitch_deg=-83.0, knee_bend_deg=85.0, adduct_deg=5.5)

    pb.set_rel_euler("LeftShoulder", 2.0, -7.0, -3.0)
    pb.set_rel_euler("RightShoulder", 2.0, 7.0, 3.0)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Desk keyboard top is ~0.35m above seat cushion; in rest-pelvis coords seat underside is ~0.68m,
    # so keyboard target is Z ~ 1.03m, Y ~ -0.30m forward, X = ±0.115m.
    tap_l = math.sin(ph * 12.0)
    tap_r = math.sin(ph * 12.0 + math.pi * 0.85)
    burst_l = 0.5 + 0.5 * math.sin(ph * 4.0)
    burst_r = 0.5 + 0.5 * math.sin(ph * 4.0 + 1.8)

    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]
    l_wrist = (0.115 + math.sin(ph * 3.0) * 0.014, -0.295 - burst_l * 0.015, 1.035 + tap_l * 0.008)
    r_wrist = (-0.115 + math.cos(ph * 3.0) * 0.014, -0.295 - burst_r * 0.015, 1.035 + tap_r * 0.008)

    lu, ll, _ = solve_arm_ik("Left", l_sh, l_wrist, (0.35, 0.35, -0.85))
    ru, rl, _ = solve_arm_ik("Right", r_sh, r_wrist, (-0.35, 0.35, -0.85))

    # Hands angled forward & slightly inward over keyboard, palms facing down (-Z)
    lh = orient_hand_toward(ll, "Left", (-0.12, -0.98, -0.10), (0.0, 0.0, -1.0))
    rh = orient_hand_toward(rl, "Right", (0.12, -0.98, -0.10), (0.0, 0.0, -1.0))

    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)

    # Active typing finger ripples
    li = 22.0 + 16.0 * max(0.0, math.sin(ph * 14.0))
    lm = 24.0 + 18.0 * max(0.0, math.sin(ph * 14.0 + 2.1))
    lr = 26.0 + 15.0 * max(0.0, math.sin(ph * 14.0 + 4.2))
    ri = 22.0 + 16.0 * max(0.0, math.sin(ph * 14.0 + 1.0))
    rm = 24.0 + 18.0 * max(0.0, math.sin(ph * 14.0 + 3.1))
    rr = 26.0 + 15.0 * max(0.0, math.sin(ph * 14.0 + 5.2))

    pb.set_relaxed_fingers(
        "Left",
        thumb_deg=(10.0, 12.0, 10.0),
        index_deg=(li, li + 10.0, 12.0),
        middle_deg=(lm, lm + 12.0, 14.0),
        ring_deg=(lr, lr + 10.0, 14.0),
        little_deg=(24.0, 28.0, 18.0),
    )
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(10.0, 12.0, 10.0),
        index_deg=(ri, ri + 10.0, 12.0),
        middle_deg=(rm, rm + 12.0, 14.0),
        ring_deg=(rr, rr + 10.0, 14.0),
        little_deg=(24.0, 28.0, 18.0),
    )
    return pb


def gen_adjust_glasses(u: float) -> PoseBuilder:
    """2.2s one-shot: Smooth anime glasses-push (lift -> touch frame -> push up -> hold -> return)."""
    # Key phases over u in [0, 1]:
    # 0.00 - 0.25: lift right arm in wide arc clear of hair/torso, slight head tuck
    # 0.25 - 0.45: align index/middle fingertips at right-side rim/bridge of Accessory_Glasses
    # 0.45 - 0.65: crisp upward+back push (+1.3cm) + confident chin lift
    # 0.65 - 1.00: smooth return to relaxed standing idle
    lift_w = smootherstep01(u / 0.28) if u < 0.28 else (1.0 if u < 0.62 else 1.0 - smootherstep01((u - 0.62) / 0.38))
    push_w = 0.0
    if 0.30 <= u < 0.48:
        push_w = smootherstep01((u - 0.30) / 0.18)
    elif 0.48 <= u < 0.66:
        push_w = 1.0 - 0.35 * smootherstep01((u - 0.48) / 0.18)
    elif 0.66 <= u:
        push_w = 0.65 * (1.0 - smootherstep01((u - 0.66) / 0.24))

    pb = PoseBuilder(hips_delta=(0.010 * lift_w, 0.0, -0.004 * lift_w))
    pb.set_rel_euler("Hips", 0.0, -3.5 * lift_w, -2.2 * lift_w)
    pb.set_rel_euler("Spine", 1.5 * (1.0 - lift_w), 2.5 * lift_w, 1.8 * lift_w)
    pb.set_rel_euler("Spine1", -1.5 * lift_w, 2.0 * lift_w, 1.2 * lift_w)
    pb.set_rel_euler("Spine2", -2.0 * lift_w, 1.5 * lift_w, 0.8 * lift_w)
    pb.set_rel_euler("Neck", 2.0 * lift_w - 3.5 * push_w, -4.0 * lift_w, -2.5 * lift_w)
    pb.set_rel_euler("Head", 3.0 * lift_w - 6.0 * push_w, -5.0 * lift_w, -3.5 * lift_w)

    setup_standing_legs(pb, knee_bend_deg=3.5, toe_out_deg=3.0)

    pb.set_rel_euler("LeftShoulder", 0.0, 0.0, -2.0 + 3.0 * lift_w)
    pb.set_rel_euler("RightShoulder", -3.0 * lift_w, 6.0 * lift_w, 2.0 - 9.0 * lift_w)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Left arm stays relaxed near left hip (subtle poise)
    l_sh = pb.world_pos["LeftArm"]
    l_wrist = v_add(l_sh, (0.095, -0.055 - 0.025 * lift_w, -0.340 + 0.02 * lift_w))
    lu, ll, lh = solve_arm_ik("Left", l_sh, l_wrist, (0.55, 0.65, -0.35), hand_roll_deg=14.0)
    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_relaxed_fingers("Left")

    # Right wrist: blend from relaxed idle wrist to glasses-bridge touch point in Head local space!
    r_sh = pb.world_pos["RightArm"]
    r_idle_wrist = v_add(r_sh, (-0.105, -0.055, -0.345))

    head_pos = pb.world_pos["Head"]
    head_rot = pb.world_rot["Head"]
    # Glasses front is at Y=-0.0941, Z=1.253..1.288. Head rest is (0, 0.0217, 1.2146).
    # Place wrist slightly right/below/in-front of bridge so extended index+middle tips reach (-0.015, -0.105, 1.272)!
    wrist_glasses_local = (-0.092, -0.140 + 0.010 * push_w, -0.018 + 0.014 * push_w)
    r_glass_wrist = v_add(head_pos, m3_vec(head_rot, wrist_glasses_local))

    # Add wide lateral clearance arc during lift/drop so hand never clips hair or torso
    arc_out = math.sin(math.pi * lift_w) * 0.065
    r_wrist = (
        r_idle_wrist[0] + (r_glass_wrist[0] - r_idle_wrist[0]) * lift_w - arc_out,
        r_idle_wrist[1] + (r_glass_wrist[1] - r_idle_wrist[1]) * lift_w - arc_out * 0.5,
        r_idle_wrist[2] + (r_glass_wrist[2] - r_idle_wrist[2]) * lift_w,
    )

    ru, rl, rh_idle = solve_arm_ik("Right", r_sh, r_wrist, (-0.75, -0.20, -0.55), hand_roll_deg=-14.0)
    rh_glass = orient_hand_toward(
        rl,
        "Right",
        m3_vec(head_rot, (0.72, 0.25, 0.65)),
        m3_vec(head_rot, (-0.20, 0.90, -0.35)),
    )
    # Blend hand orientation cleanly as hand approaches face
    blend_h = smoothstep01((lift_w - 0.25) / 0.55)
    rh = blend_mat3(rh_idle, rh_glass, blend_h)

    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)

    # Extend index & middle fingers during push; relax others
    ext = 1.0 - blend_h
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(10.0 + 10.0 * blend_h, 14.0 + 12.0 * blend_h, 14.0),
        index_deg=(14.0 * ext + 4.0, 18.0 * ext + 4.0, 12.0 * ext + 2.0),
        middle_deg=(17.0 * ext + 5.0, 22.0 * ext + 5.0, 15.0 * ext + 3.0),
        ring_deg=(20.0 + 28.0 * blend_h, 26.0 + 36.0 * blend_h, 18.0 + 26.0 * blend_h),
        little_deg=(24.0 + 30.0 * blend_h, 30.0 + 38.0 * blend_h, 20.0 + 28.0 * blend_h),
    )
    return pb


def gen_shy_fidget(u: float) -> PoseBuilder:
    """3.2s loop: Cute shy sway, slight inward knee pose, hands fidgeting in front of waist."""
    ph = u * TAU
    sway = math.sin(ph)
    twist = math.sin(ph + 0.4)
    wiggle = math.sin(ph * 2.0)

    pb = PoseBuilder(hips_delta=(sway * 0.018, 0.0, -0.008))
    pb.set_rel_euler("Hips", 1.5, twist * 4.5, sway * 3.5)
    pb.set_rel_euler("Spine", 3.5, -twist * 4.5, -sway * 3.0)
    pb.set_rel_euler("Spine1", 2.5, -twist * 3.0, -sway * 2.0)
    pb.set_rel_euler("Spine2", 2.0, -twist * 2.0, 0.0)
    pb.set_rel_euler("Neck", 4.5, twist * 3.5, 5.5 + sway * 2.5)
    pb.set_rel_euler("Head", 7.0 + wiggle * 1.2, twist * 4.0, 7.5 + sway * 3.0)

    # Cute shy stance: knees slightly bent & turned softly inward
    pb.set_rel_euler("LeftUpLeg", -6.0, -4.5, -1.5)
    pb.set_rel_euler("LeftLeg", 9.0, 0.0, 0.0)
    pb.set_rel_euler("LeftFoot", -3.0, 0.0, 1.5)
    pb.set_rel_euler("LeftToeBase", 0.0, 0.0, 0.0)

    pb.set_rel_euler("RightUpLeg", -6.0, 4.5, 1.5)
    pb.set_rel_euler("RightLeg", 9.0, 0.0, 0.0)
    pb.set_rel_euler("RightFoot", -3.0, 0.0, -1.5)
    pb.set_rel_euler("RightToeBase", 0.0, 0.0, 0.0)

    pb.set_rel_euler("LeftShoulder", 3.0, -6.0, 4.0)
    pb.set_rel_euler("RightShoulder", 3.0, 6.0, -4.0)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Hands clasped/fidgeting cleanly in front of lower chest/waist (Y ~ -0.185 clears apron -0.127)
    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]
    cx = sway * 0.015
    l_wrist = (0.048 + cx, -0.188 + wiggle * 0.008, 0.945 + wiggle * 0.008)
    r_wrist = (-0.048 + cx, -0.188 - wiggle * 0.008, 0.945 - wiggle * 0.008)

    lu, ll, _ = solve_arm_ik("Left", l_sh, l_wrist, (0.55, 0.25, -0.80))
    ru, rl, _ = solve_arm_ik("Right", r_sh, r_wrist, (-0.55, 0.25, -0.80))
    lh = orient_hand_toward(ll, "Left", (-0.75, -0.45, -0.45), (0.0, 0.70, -0.70))
    rh = orient_hand_toward(rl, "Right", (0.75, -0.45, -0.45), (0.0, 0.70, -0.70))

    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)

    wiggle_deg = 6.0 * wiggle
    pb.set_relaxed_fingers(
        "Left",
        thumb_deg=(12.0 + wiggle_deg, 16.0, 14.0),
        index_deg=(22.0 + wiggle_deg, 28.0, 18.0),
        middle_deg=(24.0 + wiggle_deg, 30.0, 20.0),
        ring_deg=(26.0, 32.0, 22.0),
        little_deg=(28.0, 34.0, 22.0),
    )
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(12.0 - wiggle_deg, 16.0, 14.0),
        index_deg=(22.0 - wiggle_deg, 28.0, 18.0),
        middle_deg=(24.0 - wiggle_deg, 30.0, 20.0),
        ring_deg=(26.0, 32.0, 22.0),
        little_deg=(28.0, 34.0, 22.0),
    )
    return pb


def gen_cheer_jump(u: float) -> PoseBuilder:
    """2.4s one-shot: Crouch anticipation -> airborne V-cheer hop -> cushioned landing -> mini bounce -> settle."""
    # Piecewise physical curves:
    # [0.00, 0.16]: crouch anticipation
    # [0.16, 0.42]: takeoff + airborne apex (+0.14m at u=0.29)
    # [0.42, 0.58]: landing squash cushion
    # [0.58, 0.78]: cheerful secondary hop (+0.04m at u=0.68)
    # [0.78, 1.00]: smooth settle to relaxed idle
    hips_z = 0.0
    knee_deg = 4.0
    spine_pitch = 1.5
    cheer_w = 0.0
    tuck_deg = 0.0

    if u < 0.16:
        t = smootherstep01(u / 0.16)
        hips_z = -0.075 * t
        knee_deg = 4.0 + 34.0 * t
        spine_pitch = 1.5 + 10.0 * t
        cheer_w = -0.22 * t
    elif u < 0.42:
        t = (u - 0.16) / 0.26
        arc = math.sin(math.pi * t)
        hips_z = -0.075 * (1.0 - min(1.0, t * 2.5)) + 0.145 * arc
        knee_deg = 38.0 * (1.0 - min(1.0, t * 3.0)) + 20.0 * arc
        tuck_deg = 16.0 * arc
        spine_pitch = 11.5 * (1.0 - min(1.0, t * 2.2)) - 8.5 * arc
        cheer_w = -0.22 * (1.0 - min(1.0, t * 2.5)) + 1.05 * smootherstep01(min(1.0, t * 1.4))
    elif u < 0.58:
        t = (u - 0.42) / 0.16
        squash = math.sin(math.pi * t)
        hips_z = -0.055 * squash
        knee_deg = 4.0 + 26.0 * squash
        spine_pitch = 1.5 + 6.0 * squash
        cheer_w = 1.05 - 0.20 * t
    elif u < 0.78:
        t = (u - 0.58) / 0.20
        arc2 = math.sin(math.pi * t)
        hips_z = 0.042 * arc2
        knee_deg = 4.0 + 10.0 * (1.0 - arc2)
        spine_pitch = -4.0 * arc2
        cheer_w = 0.85 + 0.15 * arc2
    else:
        t = smootherstep01((u - 0.78) / 0.22)
        hips_z = 0.0
        knee_deg = 4.0
        spine_pitch = 1.5 * t
        cheer_w = 0.85 * (1.0 - t)

    pb = PoseBuilder(hips_delta=(0.0, 0.0, hips_z))
    pb.set_rel_euler("Hips", spine_pitch * 0.25, 0.0, 0.0)
    pb.set_rel_euler("Spine", spine_pitch * 0.40, 0.0, 0.0)
    pb.set_rel_euler("Spine1", spine_pitch * 0.35, 0.0, 0.0)
    pb.set_rel_euler("Spine2", -max(0.0, cheer_w) * 4.0, 0.0, 0.0)
    pb.set_rel_euler("Neck", -max(0.0, cheer_w) * 3.0, 0.0, 0.0)
    pb.set_rel_euler("Head", -max(0.0, cheer_w) * 5.0, math.sin(u * TAU) * 3.0 * max(0.0, cheer_w), math.sin(u * TAU * 1.5) * 4.0 * max(0.0, cheer_w))

    # Legs bend symmetrically during crouch/landing and point toes slightly while airborne
    pb.set_rel_euler("LeftUpLeg", -knee_deg * 0.55, 3.0, -2.0 - 2.0 * max(0.0, cheer_w))
    pb.set_rel_euler("LeftLeg", knee_deg + tuck_deg, 0.0, 0.0)
    pb.set_rel_euler("LeftFoot", -knee_deg * 0.45 + tuck_deg * 0.8, 0.0, 2.0)
    pb.set_rel_euler("LeftToeBase", tuck_deg * 0.5, 0.0, 0.0)

    pb.set_rel_euler("RightUpLeg", -knee_deg * 0.55, -3.0, 2.0 + 2.0 * max(0.0, cheer_w))
    pb.set_rel_euler("RightLeg", knee_deg + tuck_deg, 0.0, 0.0)
    pb.set_rel_euler("RightFoot", -knee_deg * 0.45 + tuck_deg * 0.8, 0.0, -2.0)
    pb.set_rel_euler("RightToeBase", tuck_deg * 0.5, 0.0, 0.0)

    sh_lift = max(-4.0, cheer_w * 16.0)
    pb.set_rel_euler("LeftShoulder", 0.0, 0.0, sh_lift)
    pb.set_rel_euler("RightShoulder", 0.0, 0.0, -sh_lift)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]

    if cheer_w >= 0.0:
        cw = clamp(cheer_w, 0.0, 1.1)
        l_idle = v_add(l_sh, (0.10, -0.055, -0.345))
        r_idle = v_add(r_sh, (-0.10, -0.055, -0.345))
        l_high = v_add(l_sh, (0.16, -0.12, 0.25))
        r_high = v_add(r_sh, (-0.16, -0.12, 0.25))
        l_wrist = v_add(l_idle, v_scale(v_sub(l_high, l_idle), cw))
        r_wrist = v_add(r_idle, v_scale(v_sub(r_high, r_idle), cw))
        pole_l = (0.65, 0.35 - 0.5 * cw, -0.45)
        pole_r = (-0.65, 0.35 - 0.5 * cw, -0.45)
    else:
        bw = -cheer_w / 0.22
        l_wrist = v_add(l_sh, (0.12, -0.055 + 0.16 * bw, -0.345 + 0.04 * bw))
        r_wrist = v_add(r_sh, (-0.12, -0.055 + 0.16 * bw, -0.345 + 0.04 * bw))
        pole_l = (0.45, 0.65, 0.35)
        pole_r = (-0.45, 0.65, 0.35)

    lu, ll, lh = solve_arm_ik("Left", l_sh, l_wrist, pole_l, hand_roll_deg=10.0)
    ru, rl, rh = solve_arm_ik("Right", r_sh, r_wrist, pole_r, hand_roll_deg=-10.0)
    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)
    pb.set_relaxed_fingers("Left")
    pb.set_relaxed_fingers("Right")
    return pb


def gen_sleepy_nod(u: float) -> PoseBuilder:
    """4.0s loop: Heavy drowsy sway with asymmetric slow-droop & quick jolt-awake pecking rhythm."""
    ph = u * TAU
    sway = math.sin(ph)

    # Periodic asymmetric peck curve: slow droop from u=0.0->0.48, quick jolt up 0.48->0.60, gentle second bob 0.60->1.0
    if u < 0.48:
        nod = smoothstep01(u / 0.48)
        jolt = 0.0
    elif u < 0.60:
        t = (u - 0.48) / 0.12
        nod = 1.0 - smootherstep01(t) * 1.12
        jolt = math.sin(math.pi * t)
    elif u < 0.84:
        t = (u - 0.60) / 0.24
        nod = -0.12 + 0.52 * smoothstep01(t)
        jolt = 0.0
    else:
        t = (u - 0.84) / 0.16
        nod = 0.40 * (1.0 - smootherstep01(t))
        jolt = 0.0

    pb = PoseBuilder(hips_delta=(sway * 0.010, 0.0, -0.008 - 0.004 * max(0.0, nod)))
    pb.set_rel_euler("Hips", 1.5, 0.0, sway * 1.8)
    pb.set_rel_euler("Spine", 3.5 + 2.0 * nod, 0.0, -sway * 1.2)
    pb.set_rel_euler("Spine1", 2.5 + 2.5 * nod, 0.0, -sway * 1.0)
    pb.set_rel_euler("Spine2", 2.0 + 2.5 * nod, 0.0, 0.0)
    pb.set_rel_euler("Neck", 3.5 + 6.0 * nod, 0.0, sway * 2.5)
    pb.set_rel_euler("Head", 5.0 + 17.0 * nod, sway * 3.0, sway * 4.5)

    setup_standing_legs(pb, knee_bend_deg=6.0, toe_out_deg=3.0)

    pb.set_rel_euler("LeftShoulder", 2.5, -2.0, -3.5 + 4.5 * jolt)
    pb.set_rel_euler("RightShoulder", 2.5, 2.0, 3.5 - 4.5 * jolt)
    apply_relaxed_idle_arms(pb, spread_deg=1.5)
    return pb


def gen_head_pat_happy(u: float) -> PoseBuilder:
    """2.6s one-shot: Warm head-pat lean, cozy nuzzle sway, hands gently clasped near chest."""
    if u < 0.25:
        w = smootherstep01(u / 0.25)
    elif u < 0.72:
        w = 1.0
    else:
        w = 1.0 - smootherstep01((u - 0.72) / 0.28)

    nuzzle = math.sin(clamp((u - 0.20) / 0.55, 0.0, 1.0) * TAU * 1.5) * w
    happy_bob = 0.5 - 0.5 * math.cos(clamp((u - 0.18) / 0.58, 0.0, 1.0) * TAU * 2.0)

    pb = PoseBuilder(hips_delta=(0.008 * w + 0.006 * nuzzle, 0.0, -0.010 * w - 0.005 * happy_bob))
    pb.set_rel_euler("Hips", 1.5 * w, 0.0, 2.5 * w + 1.8 * nuzzle)
    pb.set_rel_euler("Spine", 2.0 * w, 0.0, -2.0 * w)
    pb.set_rel_euler("Spine1", 1.5 * w, 0.0, 1.5 * nuzzle)
    pb.set_rel_euler("Spine2", -1.5 * w, 0.0, 1.5 * nuzzle)
    pb.set_rel_euler("Neck", -3.0 * w, -3.0 * w, 4.0 * w + 2.5 * nuzzle)
    pb.set_rel_euler("Head", -5.5 * w, -4.5 * w + 3.0 * nuzzle, 9.5 * w + 4.0 * nuzzle)

    setup_standing_legs(pb, knee_bend_deg=4.0 + 6.0 * w + 3.0 * happy_bob, toe_out_deg=2.5)

    pb.set_rel_euler("LeftShoulder", 2.0 * w, -5.0 * w, -4.0 * w)
    pb.set_rel_euler("RightShoulder", 2.0 * w, 5.0 * w, 4.0 * w)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]
    l_idle = v_add(l_sh, (0.10, -0.055, -0.345))
    r_idle = v_add(r_sh, (-0.10, -0.055, -0.345))
    # Gently clasped near chest/solar plexus, well clear of badge & apron (Y ~ -0.185)
    l_cozy = (0.055 + 0.008 * nuzzle, -0.188, 0.995 + 0.008 * happy_bob)
    r_cozy = (-0.055 + 0.008 * nuzzle, -0.188, 0.995 + 0.008 * happy_bob)
    l_wrist = v_lerp(l_idle, l_cozy, w)
    r_wrist = v_lerp(r_idle, r_cozy, w)

    lu, ll, lh_idle = solve_arm_ik("Left", l_sh, l_wrist, (0.60, 0.15, -0.78), hand_roll_deg=14.0)
    ru, rl, rh_idle = solve_arm_ik("Right", r_sh, r_wrist, (-0.60, 0.15, -0.78), hand_roll_deg=-14.0)
    lh_cozy = orient_hand_toward(ll, "Left", (-0.60, -0.25, 0.72), (0.0, 0.85, -0.45))
    rh_cozy = orient_hand_toward(rl, "Right", (0.60, -0.25, 0.72), (0.0, 0.85, -0.45))
    blend_h = smoothstep01((w - 0.20) / 0.60)
    lh = blend_mat3(lh_idle, lh_cozy, blend_h)
    rh = blend_mat3(rh_idle, rh_cozy, blend_h)

    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)
    pb.set_relaxed_fingers("Left", index_deg=(24.0, 30.0, 20.0), middle_deg=(26.0, 32.0, 22.0))
    pb.set_relaxed_fingers("Right", index_deg=(24.0, 30.0, 20.0), middle_deg=(26.0, 32.0, 22.0))
    return pb


def gen_cheek_poke_shy(u: float) -> PoseBuilder:
    """2.4s one-shot: Cute startled flinch away from cheek poke + shielding cheek shyly."""
    if u < 0.18:
        w = smootherstep01(u / 0.18)
    elif u < 0.68:
        w = 1.0
    else:
        w = 1.0 - smootherstep01((u - 0.68) / 0.32)

    shy_wiggle = math.sin(clamp((u - 0.18) / 0.50, 0.0, 1.0) * TAU * 1.5) * w

    pb = PoseBuilder(hips_delta=(0.018 * w, 0.0, -0.008 * w))
    pb.set_rel_euler("Hips", 1.0 * w, 4.0 * w, -3.0 * w)
    pb.set_rel_euler("Spine", 3.5 * w, -3.0 * w, 2.5 * w)
    pb.set_rel_euler("Spine1", 2.5 * w, -2.5 * w, 2.0 * w)
    pb.set_rel_euler("Spine2", 2.0 * w, -2.0 * w, 1.5 * w)
    pb.set_rel_euler("Neck", 3.0 * w, -6.0 * w, 5.0 * w + 2.0 * shy_wiggle)
    pb.set_rel_euler("Head", 5.5 * w, -10.0 * w, 10.5 * w + 3.0 * shy_wiggle)

    setup_standing_legs(pb, knee_bend_deg=4.0 + 4.5 * w, toe_out_deg=1.5)

    pb.set_rel_euler("LeftShoulder", 2.0 * w, -5.0 * w, 3.0 * w)
    pb.set_rel_euler("RightShoulder", -2.0 * w, 7.0 * w, -7.0 * w)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Left arm pulls shyly across waist, clearing apron
    l_sh = pb.world_pos["LeftArm"]
    l_idle = v_add(l_sh, (0.10, -0.055, -0.345))
    l_shy = (0.04, -0.180, 0.925)
    l_wrist = v_lerp(l_idle, l_shy, w)
    lu, ll, lh_idle = solve_arm_ik("Left", l_sh, l_wrist, (0.65, 0.05, -0.75), hand_roll_deg=14.0)
    lh_shy = orient_hand_toward(ll, "Left", (-0.82, -0.35, -0.20), (0.0, 0.60, -0.78))
    blend_h = smoothstep01((w - 0.18) / 0.55)
    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", blend_mat3(lh_idle, lh_shy, blend_h))
    pb.set_relaxed_fingers("Left")

    # Right hand swiftly lifts with wide clearance arc to lightly shield right cheek without clipping Face
    r_sh = pb.world_pos["RightArm"]
    r_idle = v_add(r_sh, (-0.105, -0.055, -0.345))
    head_pos = pb.world_pos["Head"]
    head_rot = pb.world_rot["Head"]
    # Cheek surface is around X=-0.075, Y=-0.080; keep wrist outside at (-0.108, -0.108, -0.015) relative to Head
    r_cheek = v_add(head_pos, m3_vec(head_rot, (-0.108, -0.108, -0.015)))
    arc_out = math.sin(math.pi * w) * 0.055
    r_wrist = (
        r_idle[0] + (r_cheek[0] - r_idle[0]) * w - arc_out,
        r_idle[1] + (r_cheek[1] - r_idle[1]) * w - arc_out * 0.4,
        r_idle[2] + (r_cheek[2] - r_idle[2]) * w,
    )
    ru, rl, rh_idle = solve_arm_ik("Right", r_sh, r_wrist, (-0.75, -0.15, -0.60), hand_roll_deg=-14.0)
    rh_cheek = orient_hand_toward(
        rl,
        "Right",
        m3_vec(head_rot, (0.18, 0.28, 0.94)),
        m3_vec(head_rot, (0.78, 0.55, -0.25)),
    )
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", blend_mat3(rh_idle, rh_cheek, blend_h))
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(12.0, 14.0, 12.0),
        index_deg=(10.0, 14.0, 8.0),
        middle_deg=(12.0, 16.0, 10.0),
        ring_deg=(16.0, 20.0, 14.0),
        little_deg=(20.0, 24.0, 16.0),
    )
    return pb


def gen_eureka_point(u: float) -> PoseBuilder:
    """2.5s one-shot: Anticipation dip -> crisp Eureka point upward-forward with left hand on hip."""
    hips_z = 0.0
    knee_deg = 4.0
    if u < 0.14:
        t = smootherstep01(u / 0.14)
        hips_z = -0.025 * t
        knee_deg = 4.0 + 14.0 * t
        w = 0.0
    elif u < 0.34:
        t = smootherstep01((u - 0.14) / 0.20)
        hips_z = -0.025 * (1.0 - t) + 0.006 * t
        knee_deg = 18.0 * (1.0 - t) + 3.0 * t
        w = t
    elif u < 0.72:
        hips_z = 0.004
        knee_deg = 3.0
        w = 1.0
    else:
        t = smootherstep01((u - 0.72) / 0.28)
        hips_z = 0.004 * (1.0 - t)
        knee_deg = 3.0 + 1.0 * t
        w = 1.0 - t

    nod_pulse = math.sin(clamp((u - 0.34) / 0.22, 0.0, 1.0) * math.pi) * w

    pb = PoseBuilder(hips_delta=(-0.012 * w, 0.0, hips_z))
    pb.set_rel_euler("Hips", -1.5 * w, -4.0 * w, 2.5 * w)
    pb.set_rel_euler("Spine", -2.5 * w, 3.0 * w, -1.5 * w)
    pb.set_rel_euler("Spine1", -3.0 * w, 2.5 * w, -1.0 * w)
    pb.set_rel_euler("Spine2", -2.5 * w, 2.0 * w, 0.0)
    pb.set_rel_euler("Neck", -2.0 * w + 2.0 * nod_pulse, -2.5 * w, -2.0 * w)
    pb.set_rel_euler("Head", -4.5 * w + 4.5 * nod_pulse, -3.5 * w, -3.5 * w)

    setup_standing_legs(pb, knee_bend_deg=knee_deg, toe_out_deg=3.5)

    pb.set_rel_euler("LeftShoulder", 0.0, -3.0 * w, 5.0 * w)
    pb.set_rel_euler("RightShoulder", -4.0 * w, 8.0 * w, -14.0 * w)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    # Left hand confidently on hip (clear of skirt)
    l_sh = pb.world_pos["LeftArm"]
    l_idle = v_add(l_sh, (0.10, -0.055, -0.345))
    l_hip = (0.165, -0.035, 0.875)
    l_wrist = v_lerp(l_idle, l_hip, w)
    lu, ll, lh_idle = solve_arm_ik("Left", l_sh, l_wrist, (0.85, 0.55, -0.15), hand_roll_deg=14.0)
    lh_hip = orient_hand_toward(ll, "Left", (-0.65, -0.35, -0.65), (-0.80, 0.35, -0.45))
    blend_h = smoothstep01((w - 0.15) / 0.55)
    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", blend_mat3(lh_idle, lh_hip, blend_h))
    pb.set_relaxed_fingers("Left")

    # Right arm shoots forward-upward in crisp "Eureka!" index-point
    r_sh = pb.world_pos["RightArm"]
    r_idle = v_add(r_sh, (-0.105, -0.055, -0.345))
    r_point = v_add(r_sh, (-0.075, -0.255, 0.175))
    arc_out = math.sin(math.pi * w) * 0.05
    r_wrist = (
        r_idle[0] + (r_point[0] - r_idle[0]) * w - arc_out,
        r_idle[1] + (r_point[1] - r_idle[1]) * w,
        r_idle[2] + (r_point[2] - r_idle[2]) * w,
    )
    ru, rl, rh_idle = solve_arm_ik("Right", r_sh, r_wrist, (-0.55, 0.35, -0.75), hand_roll_deg=-14.0)
    rh_point = orient_hand_toward(rl, "Right", (0.04, -0.38, 0.92), (0.20, 0.90, 0.38))
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", blend_mat3(rh_idle, rh_point, blend_h))

    ext = 1.0 - blend_h
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(8.0 + 36.0 * blend_h, 12.0 + 40.0 * blend_h, 14.0 + 26.0 * blend_h),
        index_deg=(14.0 * ext + 3.0, 18.0 * ext + 3.0, 12.0 * ext + 2.0),
        middle_deg=(17.0 + 44.0 * blend_h, 22.0 + 48.0 * blend_h, 15.0 + 34.0 * blend_h),
        ring_deg=(20.0 + 44.0 * blend_h, 26.0 + 48.0 * blend_h, 18.0 + 34.0 * blend_h),
        little_deg=(24.0 + 42.0 * blend_h, 30.0 + 46.0 * blend_h, 20.0 + 32.0 * blend_h),
    )
    return pb


def gen_cat_ear_pose(u: float) -> PoseBuilder:
    """3.2s loop: Playful anime cat-paw pose near cheeks/temples with bouncy sway."""
    ph = u * TAU
    sway = math.sin(ph)
    bob = 0.5 - 0.5 * math.cos(ph * 2.0)

    pb = PoseBuilder(hips_delta=(sway * 0.020, 0.0, -0.010 - 0.008 * bob))
    pb.set_rel_euler("Hips", 1.5, sway * 4.0, sway * 3.5)
    pb.set_rel_euler("Spine", 1.5, -sway * 3.5, -sway * 2.5)
    pb.set_rel_euler("Spine1", -1.0, -sway * 2.5, -sway * 1.5)
    pb.set_rel_euler("Spine2", -1.5, -sway * 1.5, 0.0)
    pb.set_rel_euler("Neck", -2.0, sway * 3.0, -sway * 4.5)
    pb.set_rel_euler("Head", -3.0 + bob * 2.0, sway * 4.5, -sway * 7.5)

    setup_standing_legs(pb, knee_bend_deg=5.0 + 5.0 * bob, toe_out_deg=4.0)

    pb.set_rel_euler("LeftShoulder", -2.0, -5.0, 8.0)
    pb.set_rel_euler("RightShoulder", -2.0, 5.0, -8.0)
    pb.compute_positions(["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftShoulder", "RightShoulder", "LeftArm", "RightArm"])

    l_sh = pb.world_pos["LeftArm"]
    r_sh = pb.world_pos["RightArm"]
    # Keep cat-paw wrists outside hair & glasses (Hair X=±0.16, Y=-0.10)
    l_bob = math.sin(ph) * 0.016
    r_bob = -math.sin(ph) * 0.016
    l_wrist = (0.175 + sway * 0.012, -0.145, 1.215 + l_bob)
    r_wrist = (-0.175 + sway * 0.012, -0.145, 1.215 + r_bob)

    lu, ll, _ = solve_arm_ik("Left", l_sh, l_wrist, (0.68, -0.18, -0.68))
    ru, rl, _ = solve_arm_ik("Right", r_sh, r_wrist, (-0.68, -0.18, -0.68))
    lh = orient_hand_toward(ll, "Left", (-0.25, -0.35, 0.90), (-0.20, -0.92, -0.30))
    rh = orient_hand_toward(rl, "Right", (0.25, -0.35, 0.90), (0.20, -0.92, -0.30))

    pb.set_world_rot("LeftArm", lu)
    pb.set_world_rot("LeftForeArm", ll)
    pb.set_world_rot("LeftHand", lh)
    pb.set_world_rot("RightArm", ru)
    pb.set_world_rot("RightForeArm", rl)
    pb.set_world_rot("RightHand", rh)

    # Curled cat-paw fingers bobbing playfully
    l_paw = 8.0 * max(0.0, math.sin(ph))
    r_paw = 8.0 * max(0.0, -math.sin(ph))
    pb.set_relaxed_fingers(
        "Left",
        thumb_deg=(24.0, 30.0, 24.0),
        index_deg=(42.0 + l_paw, 56.0 + l_paw, 44.0),
        middle_deg=(44.0 + l_paw, 58.0 + l_paw, 46.0),
        ring_deg=(44.0 + l_paw, 58.0 + l_paw, 46.0),
        little_deg=(42.0 + l_paw, 54.0 + l_paw, 42.0),
    )
    pb.set_relaxed_fingers(
        "Right",
        thumb_deg=(24.0, 30.0, 24.0),
        index_deg=(42.0 + r_paw, 56.0 + r_paw, 44.0),
        middle_deg=(44.0 + r_paw, 58.0 + r_paw, 46.0),
        ring_deg=(44.0 + r_paw, 58.0 + r_paw, 46.0),
        little_deg=(42.0 + r_paw, 54.0 + r_paw, 42.0),
    )
    return pb


# ---------------------------------------------------------------------------
# BVH Serialization
# ---------------------------------------------------------------------------

def format_bvh_hierarchy(bone: str, indent: int = 0) -> list[str]:
    pad = "  " * indent
    parent = BONE_PARENT[bone]
    if parent is None:
        head_word = "ROOT"
        ox, oy, oz = to_bvh_vec(NEEKO_REST_HEADS[bone])
        channels = "CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation"
    else:
        head_word = "JOINT"
        ox, oy, oz = to_bvh_vec(v_sub(NEEKO_REST_HEADS[bone], NEEKO_REST_HEADS[parent]))
        channels = "CHANNELS 3 Zrotation Xrotation Yrotation"

    lines = [
        f"{pad}{head_word} {bone}",
        f"{pad}{{",
        f"{pad}  OFFSET {ox:.6f} {oy:.6f} {oz:.6f}",
        f"{pad}  {channels}",
    ]
    children = BONE_CHILDREN[bone]
    if children:
        for ch in children:
            lines.extend(format_bvh_hierarchy(ch, indent + 1))
    else:
        ex, ey, ez = to_bvh_vec(END_SITE_OFFSETS[bone])
        lines.extend(
            [
                f"{pad}  End Site",
                f"{pad}  {{",
                f"{pad}    OFFSET {ex:.6f} {ey:.6f} {ez:.6f}",
                f"{pad}  }}",
            ]
        )
    lines.append(f"{pad}}}")
    return lines


def collect_bone_order(bone: str, out: list[str]) -> None:
    out.append(bone)
    for ch in BONE_CHILDREN[bone]:
        collect_bone_order(ch, out)


def write_bvh_clip(
    filename: str,
    duration_sec: float,
    loop: bool,
    generator: Callable[[float], PoseBuilder],
) -> Path:
    num_frames = max(6, int(round(duration_sec * FPS)) + 1)
    bone_order: list[str] = []
    collect_bone_order("Hips", bone_order)

    header = ["HIERARCHY", *format_bvh_hierarchy("Hips")]
    frame_time = 1.0 / float(FPS)
    motion_lines = [
        "MOTION",
        f"Frames: {num_frames}",
        f"Frame Time: {frame_time:.6f}",
    ]

    for f in range(num_frames):
        # For looping clips, u runs 0.0 -> 1.0 inclusive so frame 0 == frame N-1 cleanly
        u = f / float(num_frames - 1)
        if loop and f == num_frames - 1:
            u = 0.0
        pb = generator(u)

        hx, hy, hz = to_bvh_vec(v_add(NEEKO_REST_HEADS["Hips"], pb.hips_delta))
        vals: list[str] = [f"{hx:.6f}", f"{hy:.6f}", f"{hz:.6f}"]
        for b in bone_order:
            parent = BONE_PARENT[b]
            p_rot = pb.world_rot[parent] if parent else IDENT_M3
            local_rot = m3_mul(m3_transpose(p_rot), pb.world_rot[b])
            rz, rx, ry = m3_to_bvh_euler_zxy(local_rot)
            vals.extend((f"{rz:.4f}", f"{rx:.4f}", f"{ry:.4f}"))
        motion_lines.append(" ".join(vals))

    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    out_path = INBOX_DIR / filename
    out_path.write_text("\n".join(header + motion_lines) + "\n", encoding="utf-8")
    return out_path


def main() -> None:
    specs: list[tuple[str, float, bool, Callable[[float], PoseBuilder]]] = [
        ("thinking_chin.bvh", 3.5, True, gen_thinking_chin),
        ("typing_desk.bvh", 3.0, True, gen_typing_desk),
        ("adjust_glasses.bvh", 2.2, False, gen_adjust_glasses),
        ("shy_fidget.bvh", 3.2, True, gen_shy_fidget),
        ("cheer_jump.bvh", 2.4, False, gen_cheer_jump),
        ("sleepy_nod.bvh", 4.0, True, gen_sleepy_nod),
        ("head_pat_happy.bvh", 2.6, False, gen_head_pat_happy),
        ("cheek_poke_shy.bvh", 2.4, False, gen_cheek_poke_shy),
        ("eureka_point.bvh", 2.5, False, gen_eureka_point),
        ("cat_ear_pose.bvh", 3.2, True, gen_cat_ear_pose),
    ]
    for fname, dur, loop, fn in specs:
        p = write_bvh_clip(fname, dur, loop, fn)
        print(f"[bvh] generated {p} ({dur:.2f}s, loop={loop})")


if __name__ == "__main__":
    main()
