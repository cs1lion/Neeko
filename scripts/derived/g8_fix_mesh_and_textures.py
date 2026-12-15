#!/usr/bin/env python3
"""G8 Mesh Surgery & Matte-Velvet Anime Texture Pipeline.

Performs:
1. Reassigns misclassified bare-shoulder/collarbone triangles from `Neeko_Jacket_Upper`
   (`prim 1`) to `Neeko_Body_Upper_SKIN` (`prim 0`) on `body_00001.001`, preserving all
   skinning, SpringBones, and `head_00033.001`'s 37 facial Morph Targets untouched.
2. De-glares hair albedo (`Neeko_Hair_Desktop_2K` / `Neeko_Hair_Shade_2K`) and blends
   flow-aligned matte-velvet hand-painted strand grain from Nano Banana tile strictly
   inside hair UVs (preserving `Neeko_Crystal_Clip`).
3. Unifies bare shoulder/chest/neck skin to warm peach-cream matching face, cleans
   white jacket Tripo facets & lower-hem orange tail bleed, and removes residual
   outer-calf faint grey streak.
4. Regenerates `neeko_upper_ilm.png` and `neeko_lower_ilm.png` from the updated mesh.
"""
from __future__ import annotations

import argparse
import io
import json
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from g7_build_anime_assets import (
    build_ilm_map,
    dilate_bool,
    extract_named_image,
    get_accessor,
    rasterize_material_uv_mask,
    read_glb_chunks,
)

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942

ATTR_META = {
    "POSITION": (5126, "VEC3", 3, np.float32),
    "NORMAL": (5126, "VEC3", 3, np.float32),
    "TEXCOORD_0": (5126, "VEC2", 2, np.float32),
    "JOINTS_0": (5121, "VEC4", 4, np.uint8),
    "WEIGHTS_0": (5126, "VEC4", 4, np.float32),
}


def write_glb(out_path: Path, gltf: dict, bin_buf: bytearray) -> None:
    raw_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    j_pad = (4 - (len(raw_json) % 4)) % 4
    j_chunk = raw_json + b" " * j_pad
    b_pad = (4 - (len(bin_buf) % 4)) % 4
    b_chunk = bytes(bin_buf) + b"\x00" * b_pad
    total = 12 + 8 + len(j_chunk) + 8 + len(b_chunk)
    header = struct.pack("<III", GLB_MAGIC, 2, total)
    jh = struct.pack("<II", len(j_chunk), CHUNK_JSON)
    bh = struct.pack("<II", len(b_chunk), CHUNK_BIN)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + jh + j_chunk + bh + b_chunk)


def append_accessor(
    gltf: dict,
    bin_buf: bytearray,
    arr: np.ndarray,
    comp_type: int,
    acc_type: str,
    target: int,
    with_minmax: bool = False,
) -> int:
    while len(bin_buf) % 4 != 0:
        bin_buf.append(0)
    raw = np.ascontiguousarray(arr).tobytes()
    bv_idx = len(gltf["bufferViews"])
    gltf["bufferViews"].append(
        {
            "buffer": 0,
            "byteOffset": len(bin_buf),
            "byteLength": len(raw),
            "target": target,
        }
    )
    bin_buf.extend(raw)
    acc: dict = {
        "bufferView": bv_idx,
        "componentType": comp_type,
        "count": int(arr.shape[0]),
        "type": acc_type,
    }
    if with_minmax:
        acc["min"] = [float(x) for x in arr.min(axis=0)]
        acc["max"] = [float(x) for x in arr.max(axis=0)]
    acc_idx = len(gltf["accessors"])
    gltf["accessors"].append(acc)
    return acc_idx


def select_shoulder_skin_tris(gltf: dict, bin_buf: bytes) -> np.ndarray:
    """Select exact bare-shoulder/collarbone triangles misassigned to Neeko_Jacket_Upper."""
    p_j = gltf["meshes"][0]["primitives"][1]
    uv = get_accessor(gltf, bin_buf, p_j["attributes"]["TEXCOORD_0"])
    pos = get_accessor(gltf, bin_buf, p_j["attributes"]["POSITION"])
    idx = get_accessor(gltf, bin_buf, p_j["indices"]).reshape(-1, 3)

    tuv = uv[idx].mean(axis=1)
    tpos = pos[idx].mean(axis=1)

    in_box = (tuv[:, 0] < 0.39) & (tuv[:, 1] >= 0.070) & (tuv[:, 1] <= 0.246) & (tpos[:, 1] > 1.225)
    box_tris = np.where(in_box)[0]

    # Spatial 3D vertex welding so UV seams don't fragment the shoulder skin patch
    vert_map: dict[tuple[int, int, int], list[int]] = {}
    for ti in box_tris:
        for v in idx[ti]:
            key = (int(round(pos[v, 0] * 10000)), int(round(pos[v, 1] * 10000)), int(round(pos[v, 2] * 10000)))
            vert_map.setdefault(key, []).append(int(ti))

    visited: set[int] = set()
    comps: list[list[int]] = []
    for ti in box_tris:
        t_int = int(ti)
        if t_int in visited:
            continue
        stack = [t_int]
        visited.add(t_int)
        comp: list[int] = []
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for v in idx[cur]:
                key = (int(round(pos[v, 0] * 10000)), int(round(pos[v, 1] * 10000)), int(round(pos[v, 2] * 10000)))
                for nb in vert_map.get(key, ()):
                    if nb not in visited:
                        visited.add(nb)
                        stack.append(nb)
        comps.append(comp)

    comps.sort(key=len, reverse=True)
    # Seed is largest connected component (the bare shoulders & chest), plus any welded seams inside its UV hull
    seed = comps[0]
    seed_mask = np.zeros(len(idx), dtype=bool)
    seed_mask[seed] = True
    # Also absorb tiny neighboring split-seam components strictly inside shoulder UV band (not upper-right collar U>0.28,V<0.145)
    for comp in comps[1:]:
        c_u = float(tuv[comp, 0].mean())
        c_v = float(tuv[comp, 1].mean())
        is_blue_collar = c_u > 0.285 and c_v < 0.215
        is_bottom_strap = c_v > 0.238
        if not is_blue_collar and not is_bottom_strap and len(comp) <= 12:
            seed_mask[comp] = True

    return seed_mask


def reassign_shoulder_mesh(vrm_in: Path, vrm_out: Path, debug_out: Path | None = None) -> tuple[dict, bytes]:
    gltf, bin_raw = read_glb_chunks(vrm_in)
    bin_buf = bytearray(bin_raw)

    p0 = gltf["meshes"][0]["primitives"][0]
    p1 = gltf["meshes"][0]["primitives"][1]
    assert gltf["materials"][p0["material"]]["name"] == "Neeko_Body_Upper_SKIN"
    assert gltf["materials"][p1["material"]]["name"] == "Neeko_Jacket_Upper"

    move_mask = select_shoulder_skin_tris(gltf, bytes(bin_raw))
    p0_idx = get_accessor(gltf, bytes(bin_raw), p0["indices"]).reshape(-1, 3).astype(np.int32)
    p1_idx = get_accessor(gltf, bytes(bin_raw), p1["indices"]).reshape(-1, 3).astype(np.int32)

    move_tris = p1_idx[move_mask]
    keep_tris = p1_idx[~move_mask]

    if debug_out is not None:
        uv1 = get_accessor(gltf, bytes(bin_raw), p1["attributes"]["TEXCOORD_0"])
        upper_im = extract_named_image(gltf, bytes(bin_raw), "Neeko_Upper_Desktop_2K").resize((2048, 2048))
        dbg = upper_im.copy()
        draw = ImageDraw.Draw(dbg, "RGBA")
        for t in move_tris:
            pts = [(float(uv1[k, 0]) * 2048, float(uv1[k, 1]) * 2048) for k in t]
            draw.polygon(pts, fill=(0, 220, 120, 110), outline=(255, 255, 0, 200))
        debug_out.parent.mkdir(parents=True, exist_ok=True)
        dbg.crop((0, 0, 860, 620)).save(debug_out)

    # Remap referenced vertices from prim 1 into prim 0
    unique_v1, inv = np.unique(move_tris.reshape(-1), return_inverse=True)
    p0_vcount = int(gltf["accessors"][p0["attributes"]["POSITION"]]["count"])
    new_vcount = p0_vcount + len(unique_v1)
    assert new_vcount < 65535, f"Vertex count overflow: {new_vcount}"

    for attr_name, (ctype, atype, _, dtype) in ATTR_META.items():
        a0 = get_accessor(gltf, bytes(bin_raw), p0["attributes"][attr_name]).astype(dtype)
        a1 = get_accessor(gltf, bytes(bin_raw), p1["attributes"][attr_name]).astype(dtype)
        merged = np.concatenate([a0, a1[unique_v1]], axis=0)
        p0["attributes"][attr_name] = append_accessor(
            gltf,
            bin_buf,
            merged,
            ctype,
            atype,
            target=34962,
            with_minmax=(attr_name == "POSITION"),
        )

    remapped_move = (inv + p0_vcount).reshape(-1, 3).astype(np.uint16)
    new_p0_idx = np.concatenate([p0_idx.astype(np.uint16), remapped_move], axis=0).reshape(-1, 1)
    p0["indices"] = append_accessor(gltf, bin_buf, new_p0_idx, 5123, "SCALAR", target=34963)
    p1["indices"] = append_accessor(gltf, bin_buf, keep_tris.astype(np.uint16).reshape(-1, 1), 5123, "SCALAR", target=34963)
    gltf["buffers"][0]["byteLength"] = len(bin_buf)

    write_glb(vrm_out, gltf, bin_buf)
    print(f"[g8_mesh] Reassigned {len(move_tris)} shoulder tris: Body_Upper_SKIN={len(p0_idx)}->{len(new_p0_idx)//3}, Jacket_Upper={len(p1_idx)}->{len(keep_tris)}")
    return read_glb_chunks(vrm_out)


def build_seamless_hair_detail(tile_path: Path, size: int = 1024) -> np.ndarray:
    """Extract zero-mean horizontal strand brush detail from Nano Banana tile with seamless wraparound."""
    im = Image.open(tile_path).convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    bgr = cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)
    # Cross-fade horizontal edges (32px wrap margin) so UV tiling never has hard edges
    m = 32
    roll = np.roll(bgr, size // 2, axis=1).astype(np.float32)
    alpha = np.zeros((size, size), dtype=np.float32)
    ramp = np.linspace(0.0, 1.0, m, dtype=np.float32)
    alpha[:, :m] = 1.0 - ramp[None, :]
    alpha[:, -m:] = ramp[None, :]
    seamless_bgr = (bgr.astype(np.float32) * (1.0 - alpha[..., None]) + roll * alpha[..., None]).astype(np.uint8)
    lab = cv2.cvtColor(seamless_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    L = lab[..., 0]
    detail = L - cv2.GaussianBlur(L, (0, 0), 12.0)
    # Normalize to clean subtle [-10..+10] Lab L strand grain
    std = float(np.std(detail)) + 1e-5
    return np.clip(detail * (3.6 / std), -12.0, 12.0)


def polish_hair_textures(
    gltf: dict,
    bin_buf: bytes,
    flow_map_path: Path,
    tile_path: Path | None,
    out_dir: Path,
) -> None:
    """De-glare Tripo hair blobs into matte velvety midnight-indigo with fine hand-painted strands."""
    m_hair = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Hair_00_HAIR", "Neeko_Hair_Bangs"}, 2048)
    m_crystal = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Crystal_Clip"}, 2048), 8)
    hair_only = m_hair & (~m_crystal)
    feather = cv2.GaussianBlur(hair_only.astype(np.float32), (0, 0), 3.0)[..., None]

    # Flow direction determines whether horizontal or rotated 90deg strands align with UV hair lock
    flow_rgba = np.asarray(Image.open(flow_map_path).convert("RGBA").resize((2048, 2048), Image.Resampling.BILINEAR))
    fx = (flow_rgba[..., 0].astype(np.float32) / 255.0) * 2.0 - 1.0
    fy = (flow_rgba[..., 1].astype(np.float32) / 255.0) * 2.0 - 1.0
    h_align = np.abs(fx) / (np.abs(fx) + np.abs(fy) + 1e-4)

    detail_2k = None
    if tile_path is not None and tile_path.exists():
        d_tile = build_seamless_hair_detail(tile_path, 1024)
        d_h = np.tile(d_tile, (2, 2))
        d_v = np.rot90(d_h)
        detail_2k = h_align * d_h + (1.0 - h_align) * d_v
        print(f"[g8_tex] Blended Nano Banana matte strand brush from {tile_path.name}")

    for img_name, is_shade in (("Neeko_Hair_Desktop_2K", False), ("Neeko_Hair_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        lab = cv2.cvtColor(cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2BGR), cv2.COLOR_BGR2LAB).astype(np.float32)
        L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]

        # Compress baked bright grey Tripo highlights (L > 42) smoothly into rich deep midnight-indigo matte range
        L_smooth = cv2.GaussianBlur(L, (0, 0), 4.0)
        high_excess = np.maximum(0.0, L_smooth - 36.0)
        L_matte = np.where(L_smooth > 36.0, 36.0 + high_excess * 0.18, L_smooth)
        # Keep genuine dark root crevice contrast while lifting dead blacks slightly
        L_matte = np.clip(L_matte * 0.85 + 7.5, 11.0, 46.0)
        if is_shade:
            L_matte = np.clip(L_matte * 0.86 + 3.0, 9.0, 38.0)

        if detail_2k is not None:
            L_matte = np.clip(L_matte + detail_2k * (0.65 if is_shade else 0.90), 8.0, 48.0)

        # Preserve delicate violet/indigo hue where already saturated, pull washed-out grey blobs to cool indigo
        target_A = 131.5 if not is_shade else 133.0
        target_B = 112.0 if not is_shade else 108.5
        A_clean = np.clip(A * 0.35 + target_A * 0.65, 122.0, 142.0)
        B_clean = np.clip(B * 0.35 + target_B * 0.65, 98.0, 122.0)

        lab_clean = np.stack([L_matte, A_clean, B_clean], axis=-1).astype(np.uint8)
        rgb_clean = cv2.cvtColor(cv2.cvtColor(lab_clean, cv2.COLOR_LAB2BGR), cv2.COLOR_BGR2RGB)

        out = rgba.copy()
        out[..., :3] = np.clip(
            rgba[..., :3].astype(np.float32) * (1.0 - feather) + rgb_clean.astype(np.float32) * feather,
            0,
            255,
        ).round().astype(np.uint8)
        Image.fromarray(out, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)
        print(f"[g8_tex] De-oiled matte hair saved -> {img_name}.png")


def polish_upper_and_lower(gltf: dict, bin_buf: bytes, ao_dir: Path, out_dir: Path) -> None:
    """Unify shoulder skin, defacet jacket on clean mesh masks, remove tail orange bleed & calf streak."""
    # 1. Upper Desktop & Shade
    s_upper = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Body_Upper_SKIN"}, 2048)
    s_upper_dil = dilate_bool(s_upper, 10)
    j_upper = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Jacket_Upper"}, 2048), 8) & (~s_upper_dil)

    # Top-left bare shoulder/chest island (excluding midriff/lower torso skin elsewhere if any)
    yy_u, xx_u = np.ogrid[:2048, :2048]
    shoulder_skin_uv = s_upper_dil & (xx_u < 840) & (yy_u < 560)
    upper_ao = np.asarray(Image.open(ao_dir / "upper_ao_raw.png").convert("L").resize((2048, 2048))).astype(np.float32) / 255.0

    for img_name, is_shade in (("Neeko_Upper_Desktop_2K", False), ("Neeko_Upper_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        out = rgba.copy()

        # Jacket multi-scale pyramid bilateral defaceting (safe: bare shoulders are now in s_upper!)
        bgr = cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2BGR)
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
        L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]

        L_small = cv2.resize(np.clip(L, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA)
        for _ in range(3):
            L_small = cv2.bilateralFilter(L_small, d=21, sigmaColor=38, sigmaSpace=24)
        L_smooth = cv2.resize(L_small, (2048, 2048), interpolation=cv2.INTER_CUBIC).astype(np.float32)
        A_u8 = cv2.resize(cv2.bilateralFilter(cv2.resize(np.clip(A, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), d=17, sigmaColor=32, sigmaSpace=20), (2048, 2048), interpolation=cv2.INTER_CUBIC)
        B_u8 = cv2.resize(cv2.bilateralFilter(cv2.resize(np.clip(B, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), d=17, sigmaColor=32, sigmaSpace=20), (2048, 2048), interpolation=cv2.INTER_CUBIC)

        fine_edges = np.clip((L - cv2.GaussianBlur(L, (0, 0), 2.2)), -36.0, 36.0)
        dark_detail = np.clip((152.0 - L) / 48.0, 0.0, 1.0)
        edge_keep = 0.14 + 0.78 * dark_detail
        L_clean = np.clip(L_smooth + fine_edges * edge_keep, 0, 255)
        A_clean = A_u8.astype(np.float32)
        B_clean = B_u8.astype(np.float32)

        bright_cloth = np.clip((L_clean - 150.0) / 55.0, 0.0, 1.0)
        if not is_shade:
            L_clean = np.clip(L_clean * (1.0 - 0.35 * bright_cloth) + 238.0 * (0.35 * bright_cloth), 0, 248)
            A_clean = A_clean * (1.0 - 0.80 * bright_cloth) + 128.5 * (0.80 * bright_cloth)
            B_clean = B_clean * (1.0 - 0.80 * bright_cloth) + 123.5 * (0.80 * bright_cloth)
        else:
            L_clean = np.clip(L_clean * (1.0 - 0.30 * bright_cloth) + 216.0 * (0.30 * bright_cloth), 0, 232)
            A_clean = A_clean * (1.0 - 0.72 * bright_cloth) + 129.0 * (0.72 * bright_cloth)
            B_clean = B_clean * (1.0 - 0.72 * bright_cloth) + 119.5 * (0.72 * bright_cloth)

        lab_clean = np.stack([L_clean, A_clean, B_clean], axis=-1).astype(np.uint8)
        rgb_jacket = cv2.cvtColor(cv2.cvtColor(lab_clean, cv2.COLOR_LAB2BGR), cv2.COLOR_BGR2RGB)
        j_feather = cv2.GaussianBlur(j_upper.astype(np.float32), (0, 0), 5.0)[..., None]
        out[..., :3] = np.clip(
            out[..., :3].astype(np.float32) * (1.0 - j_feather) + rgb_jacket.astype(np.float32) * j_feather,
            0,
            255,
        ).round().astype(np.uint8)

        # Clean any baked orange-brown tail bleed on Neeko_Jacket_Upper hem (including waist/hem overlap zone)
        cloth_upper = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Cloth_Dark_Upper"}, 2048), 3)
        rf, gf, bf = out[..., 0].astype(np.float32), out[..., 1].astype(np.float32), out[..., 2].astype(np.float32)
        hem_orange_zone = (
            ((yy_u >= 1310) & (yy_u <= 1520) & (xx_u >= 650) & (xx_u <= 1580))
            | ((yy_u >= 1760) & (yy_u <= 2048) & (xx_u >= 640) & (xx_u <= 1560))
        )
        hem_bleed = ((j_upper & (~cloth_upper)) | hem_orange_zone) & ((rf - bf) > 12.0) & (rf > 50.0)
        hem_bleed = dilate_bool(hem_bleed, 5)
        if hem_bleed.any():
            coat_target = np.array([226.0, 229.0, 240.0] if not is_shade else [180.0, 190.0, 222.0], dtype=np.float32)
            hb_feather = cv2.GaussianBlur(hem_bleed.astype(np.float32), (0, 0), 3.0)[..., None]
            out[..., :3] = np.clip(
                out[..., :3].astype(np.float32) * (1.0 - hb_feather) + coat_target[None, None, :] * hb_feather,
                0,
                255,
            ).round().astype(np.uint8)
            print(f"[g8_tex] Cleaned {int(hem_bleed.sum())} tail-bleed px in {img_name}")

        # Unify bare shoulders/chest skin to clean warm peach matching Neeko_Face_00_SKIN + gentle AO collarbone curve
        base_skin = np.array([245.0, 216.0, 200.0] if not is_shade else [223.0, 181.0, 171.0], dtype=np.float32)
        ao_shade = np.clip(0.92 + 0.08 * upper_ao, 0.90, 1.0)[..., None]
        skin_rgb = np.clip(base_skin[None, None, :] * ao_shade, 0, 255)
        s_feather = cv2.GaussianBlur(shoulder_skin_uv.astype(np.float32), (0, 0), 4.0)[..., None]
        out[..., :3] = np.clip(
            out[..., :3].astype(np.float32) * (1.0 - s_feather) + skin_rgb * s_feather,
            0,
            255,
        ).round().astype(np.uint8)

        Image.fromarray(out, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)
        print(f"[g8_tex] Upper texture saved -> {img_name}.png")

    # 2. Lower Desktop & Shade
    s_lower = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Body_Lower_SKIN"}, 2048)
    s_lower_zone = dilate_bool(s_lower, 10)
    j_lower = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Jacket_Lower"}, 2048), 8) & (~s_lower_zone)
    cloth_lower = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Cloth_Dark_Lower"}, 2048)
    # 3D coat-hem triangles that leaked into Neeko_Body_Lower_SKIN (billowing hem r^2 > 0.024, y > 0.72)
    p_lskin = gltf["meshes"][0]["primitives"][4]
    ls_pos = get_accessor(gltf, bin_buf, p_lskin["attributes"]["POSITION"])
    ls_uv = get_accessor(gltf, bin_buf, p_lskin["attributes"]["TEXCOORD_0"])
    ls_idx = get_accessor(gltf, bin_buf, p_lskin["indices"]).reshape(-1, 3)
    ls_tp = ls_pos[ls_idx].mean(axis=1)
    coat_hem_skin_tris = ls_idx[(ls_tp[:, 1] > 0.72) & ((ls_tp[:, 0] ** 2 + ls_tp[:, 2] ** 2) > 0.024)]
    hem_im = Image.new("L", (2048, 2048), 0)
    hem_draw = ImageDraw.Draw(hem_im)
    for t in coat_hem_skin_tris:
        hem_draw.polygon([(float(ls_uv[k, 0]) * 2048, float(ls_uv[k, 1]) * 2048) for k in t], fill=255)
    coat_hem_skin_mask = dilate_bool(np.asarray(hem_im) > 0, 5)
    j_lower_all = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Jacket_Lower"}, 2048) | coat_hem_skin_mask
    yy_l, xx_l = np.ogrid[:2048, :2048]

    for img_name, is_shade in (("Neeko_Lower_Desktop_2K", False), ("Neeko_Lower_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        out = rgba.copy()

        # Jacket lower hem defacet
        bgr = cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2BGR)
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
        L_small = cv2.resize(np.clip(lab[..., 0], 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA)
        for _ in range(3):
            L_small = cv2.bilateralFilter(L_small, d=21, sigmaColor=38, sigmaSpace=24)
        L_smooth = cv2.resize(L_small, (2048, 2048), interpolation=cv2.INTER_CUBIC).astype(np.float32)
        A_u8 = cv2.resize(cv2.bilateralFilter(cv2.resize(np.clip(lab[..., 1], 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), d=17, sigmaColor=32, sigmaSpace=20), (2048, 2048), interpolation=cv2.INTER_CUBIC)
        B_u8 = cv2.resize(cv2.bilateralFilter(cv2.resize(np.clip(lab[..., 2], 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA), d=17, sigmaColor=32, sigmaSpace=20), (2048, 2048), interpolation=cv2.INTER_CUBIC)
        L_clean = L_smooth
        bright_cloth = np.clip((L_clean - 150.0) / 55.0, 0.0, 1.0)
        if not is_shade:
            L_clean = np.clip(L_clean * (1.0 - 0.35 * bright_cloth) + 238.0 * (0.35 * bright_cloth), 0, 248)
        lab_clean = np.stack([L_clean, A_u8.astype(np.float32), B_u8.astype(np.float32)], axis=-1).astype(np.uint8)
        rgb_clean = cv2.cvtColor(cv2.cvtColor(lab_clean, cv2.COLOR_LAB2BGR), cv2.COLOR_BGR2RGB)
        feather = cv2.GaussianBlur(j_lower.astype(np.float32), (0, 0), 5.0)[..., None]
        out[..., :3] = np.clip(
            out[..., :3].astype(np.float32) * (1.0 - feather) + rgb_clean.astype(np.float32) * feather,
            0,
            255,
        ).round().astype(np.uint8)

        # Remove orange-brown tail bleed baked onto white jacket lower hem (including coat-hem tris on Lower_SKIN)
        rf, gf, bf = out[..., 0].astype(np.float32), out[..., 1].astype(np.float32), out[..., 2].astype(np.float32)
        lower_bleed = j_lower_all & ((rf - bf) > 13.0) & (rf > 55.0)
        lower_bleed = dilate_bool(lower_bleed, 5)
        if lower_bleed.any():
            coat_target = np.array([226.0, 229.0, 240.0] if not is_shade else [180.0, 190.0, 222.0], dtype=np.float32)
            lb_feather = cv2.GaussianBlur(lower_bleed.astype(np.float32), (0, 0), 3.0)[..., None]
            out[..., :3] = np.clip(
                out[..., :3].astype(np.float32) * (1.0 - lb_feather) + coat_target[None, None, :] * lb_feather,
                0,
                255,
            ).round().astype(np.uint8)
            print(f"[g8_tex] Cleaned {int(lower_bleed.sum())} lower jacket tail-bleed px in {img_name}")

        # Clean residual right-outer-calf bluish/grey streak (protect only dark garter ink rf<85, not whole column)
        rf, gf, bf = out[..., 0].astype(np.float32), out[..., 1].astype(np.float32), out[..., 2].astype(np.float32)
        garter_ink = dilate_bool((rf < 85.0) & (bf < 95.0) & (xx_l >= 232) & (xx_l <= 304), 2)
        calf_bad = (
            s_lower_zone
            & (yy_l >= 1400)
            & (xx_l <= 1400)
            & (~garter_ink)
            & (rf >= 85.0)
            & (((bf > rf - 12.0) | ((rf - bf) < 16.0)) | (rf < 218.0))
        )
        calf_bad = dilate_bool(calf_bad, 3) & (~garter_ink) & (rf >= 85.0)
        if calf_bad.any():
            skin_target = np.array([242.0, 212.0, 206.0] if not is_shade else [220.0, 174.0, 168.0], dtype=np.float32)
            cb_feather = cv2.GaussianBlur(calf_bad.astype(np.float32), (0, 0), 3.0)[..., None]
            out[..., :3] = np.clip(
                out[..., :3].astype(np.float32) * (1.0 - cb_feather) + skin_target[None, None, :] * cb_feather,
                0,
                255,
            ).round().astype(np.uint8)
            print(f"[g8_tex] Polished {int(calf_bad.sum())} residual calf pixels in {img_name}")

        Image.fromarray(out, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)
        print(f"[g8_tex] Lower texture saved -> {img_name}.png")


def polish_head_neck_seam(gltf: dict, bin_buf: bytes, out_dir: Path) -> None:
    """Clean jagged pale-grey/brown triangles along lower neck border of Neeko_Face_00_SKIN."""
    p_f = gltf["meshes"][3]["primitives"][0]
    uv = get_accessor(gltf, bin_buf, p_f["attributes"]["TEXCOORD_0"])
    pos = get_accessor(gltf, bin_buf, p_f["attributes"]["POSITION"])
    idx = get_accessor(gltf, bin_buf, p_f["indices"]).reshape(-1, 3)
    tpos = pos[idx].mean(axis=1)
    low_tris = idx[tpos[:, 1] < 1.426]

    neck_mask_im = Image.new("L", (2048, 2048), 0)
    draw = ImageDraw.Draw(neck_mask_im)
    for t in low_tris:
        pts = [(float(uv[k, 0]) * 2048, float(uv[k, 1]) * 2048) for k in t]
        draw.polygon(pts, fill=255)
    # Dilate 6px to catch seam edge bleed, strictly keeping left-edge neck & back-neck islands
    neck_mask = dilate_bool(np.asarray(neck_mask_im) > 0, 6)
    feather = cv2.GaussianBlur(neck_mask.astype(np.float32), (0, 0), 4.0)[..., None]

    for img_name, is_shade in (("Neeko_Head_Desktop_2K", False), ("Neeko_Head_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        target = np.array([245.0, 216.0, 199.0] if not is_shade else [224.0, 182.0, 172.0], dtype=np.float32)
        out = rgba.copy()
        out[..., :3] = np.clip(
            rgba[..., :3].astype(np.float32) * (1.0 - feather) + target[None, None, :] * feather,
            0,
            255,
        ).round().astype(np.uint8)
        Image.fromarray(out, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)
        print(f"[g8_tex] Cleaned neck seam -> {img_name}.png")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--ao-dir", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--public-models-dir", required=True, type=Path)
    parser.add_argument("--hair-tile", required=False, type=Path)
    parser.add_argument("--debug-shoulder", required=False, type=Path)
    args = parser.parse_args()

    out_dir = args.out_dir.resolve()
    tex_dir = out_dir / "textures"
    tex_dir.mkdir(parents=True, exist_ok=True)
    pub_dir = args.public_models_dir.resolve()
    ao_dir = args.ao_dir.resolve()

    mesh_vrm = out_dir / "neeko_g8_mesh.vrm"
    gltf, bin_buf = reassign_shoulder_mesh(
        args.input.resolve(),
        mesh_vrm,
        debug_out=args.debug_shoulder.resolve() if args.debug_shoulder else None,
    )

    polish_hair_textures(
        gltf,
        bin_buf,
        pub_dir / "neeko_hair_flow_map.png",
        args.hair_tile.resolve() if args.hair_tile else None,
        tex_dir,
    )
    polish_upper_and_lower(gltf, bin_buf, ao_dir, tex_dir)
    polish_head_neck_seam(gltf, bin_buf, tex_dir)

    # Regenerate Upper/Lower ILM using the updated shoulder material masks!
    build_ilm_map(
        gltf,
        bin_buf,
        ao_dir / "upper_ao_raw.png",
        "Neeko_Body_Upper_SKIN",
        "Neeko_Jacket_Upper",
        "Neeko_Cloth_Dark_Upper",
        "Neeko_Metal_Upper",
        pub_dir / "neeko_upper_ilm.png",
    )
    build_ilm_map(
        gltf,
        bin_buf,
        ao_dir / "lower_ao_raw.png",
        "Neeko_Body_Lower_SKIN",
        "Neeko_Jacket_Lower",
        "Neeko_Cloth_Dark_Lower",
        "Neeko_Metal_Lower",
        pub_dir / "neeko_lower_ilm.png",
    )
    # Keep bare calves free of weird AO creases in neeko_lower_ilm.png
    ilm_low_path = pub_dir / "neeko_lower_ilm.png"
    ilm_im = Image.open(ilm_low_path).convert("RGBA")
    ilm_arr = np.asarray(ilm_im).copy()
    h_ilm, w_ilm = ilm_arr.shape[:2]
    yy_i, xx_i = np.ogrid[:h_ilm, :w_ilm]
    skin_ilm = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Body_Lower_SKIN"}, w_ilm), 4)
    garter_i = (xx_i >= int(232 * w_ilm / 2048)) & (xx_i <= int(304 * w_ilm / 2048))
    calf_ilm_clean = skin_ilm & (yy_i >= int(1400 * h_ilm / 2048)) & (xx_i <= int(1400 * w_ilm / 2048)) & (~garter_i)
    ilm_arr[..., 0] = np.where(calf_ilm_clean, np.minimum(ilm_arr[..., 0], 18), ilm_arr[..., 0])
    Image.fromarray(ilm_arr, "RGBA").save(ilm_low_path, optimize=True)


if __name__ == "__main__":
    main()
