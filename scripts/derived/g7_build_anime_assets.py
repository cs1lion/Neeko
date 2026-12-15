#!/usr/bin/env python3
"""Build all G7 anime rendering assets from `neeko_g4_v1_png.vrm` and Blender AO bakes.

Outputs:
1. Sidecar maps (copied to `apps/client/public/models/`):
   - `neeko_face_brow_mask.png` (1024x1024 RGBA: R=eyebrows, G=upper lashes, B=combined)
   - `neeko_hair_shift_map.png` (512x512 RGBA: strand-aligned anisotropic shift & breakup)
   - `neeko_upper_ilm.png` / `neeko_lower_ilm.png` (1024x1024 RGBA: R=AO, G=shift, B=spec, A=outline)
2. Cleaned VRM textures (`assets/derived/neeko_g7_v1/textures/`):
   - `Neeko_Upper_Desktop_2K.png` & `Neeko_Upper_Shade_2K.png` (MatID jacket defaceted & brightened)
   - `Neeko_Lower_Desktop_2K.png` & `Neeko_Lower_Shade_2K.png` (jacket hem cleaned + calf seam micro-fix)
3. Clean MatCaps (`assets/derived/neeko_g7_v1/matcaps/`):
   - `jacket_satin.png`, `silk_dark.png`, `crystal.png`, `hair_angel.png`
"""
from __future__ import annotations

import argparse
import io
import json
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def read_glb_chunks(vrm_path: Path) -> tuple[dict, bytes]:
    data = vrm_path.read_bytes()
    jlen, _ = struct.unpack_from("<II", data, 12)
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    blen, _ = struct.unpack_from("<II", data, 20 + jlen)
    bin_buf = data[28 + jlen : 28 + jlen + blen]
    return gltf, bin_buf


def get_accessor(gltf: dict, bin_buf: bytes, idx: int) -> np.ndarray:
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    comp = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    dt = np.dtype(comp)
    if stride == 0 or stride == ncomp * dt.itemsize:
        return np.frombuffer(bin_buf, dtype=dt, count=acc["count"] * ncomp, offset=off).reshape(acc["count"], ncomp)
    arr = np.zeros((acc["count"], ncomp), dtype=dt)
    for i in range(acc["count"]):
        arr[i] = np.frombuffer(bin_buf, dtype=dt, count=ncomp, offset=off + i * stride)
    return arr


def extract_named_image(gltf: dict, bin_buf: bytes, name: str) -> Image.Image:
    for img_def in gltf.get("images", []):
        if img_def.get("name") == name:
            bv = gltf["bufferViews"][img_def["bufferView"]]
            raw = bin_buf[bv.get("byteOffset", 0) : bv.get("byteOffset", 0) + bv["byteLength"]]
            return Image.open(io.BytesIO(raw)).convert("RGBA")
    raise FileNotFoundError(f"Embedded image '{name}' not found")


def rasterize_material_uv_mask(gltf: dict, bin_buf: bytes, mat_names: set[str], size: int) -> np.ndarray:
    mask_im = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask_im)
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material")
            if mat_idx is None:
                continue
            mname = gltf["materials"][mat_idx].get("name", "")
            if mname not in mat_names:
                continue
            uv = get_accessor(gltf, bin_buf, prim["attributes"]["TEXCOORD_0"])
            idx = get_accessor(gltf, bin_buf, prim["indices"]).reshape(-1)
            for t in range(0, len(idx), 3):
                a, b, c = int(idx[t]), int(idx[t + 1]), int(idx[t + 2])
                pts = [(float(uv[k, 0] % 1.0) * size, float(uv[k, 1] % 1.0) * size) for k in (a, b, c)]
                draw.polygon(pts, fill=255)
    return np.asarray(mask_im) > 0


def dilate_bool(mask: np.ndarray, radius: int) -> np.ndarray:
    im = Image.fromarray(mask.astype(np.uint8) * 255, "L").filter(ImageFilter.MaxFilter(radius * 2 + 1))
    return np.asarray(im) > 127


def build_brow_lash_mask(gltf: dict, bin_buf: bytes, out_path: Path) -> None:
    """Extract crisp eyebrow + upper-eyelash UV mask from Neeko_Head_Desktop_2K."""
    head_rgb = np.asarray(extract_named_image(gltf, bin_buf, "Neeko_Head_Desktop_2K").convert("RGB"))
    face_uv = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Face_00_SKIN"}, 2048)

    lum = 0.299 * head_rgb[..., 0] + 0.587 * head_rgb[..., 1] + 0.114 * head_rgb[..., 2]
    yy, xx = np.ogrid[:2048, :2048]
    # Exact UV box around both eyes & brows (excludes top hairline, ears, nose/mouth)
    roi = face_uv & (xx >= 420) & (xx <= 725) & (yy >= 800) & (yy <= 1740)
    strokes = roi & (lum < 122)

    # Eyebrows sit cleanly to the right (x > 615) of upper lashes in Neeko's rotated face UV
    brows_raw = strokes & (xx >= 615)
    lashes_raw = strokes & (xx < 615)

    # Keep only connected components >= 12 px to drop isolated compression specks
    def clean_components(mask_bool: np.ndarray, min_area: int) -> np.ndarray:
        num, labels, stats, _ = cv2.connectedComponentsWithStats(mask_bool.astype(np.uint8), connectivity=8)
        out = np.zeros_like(mask_bool)
        for lbl in range(1, num):
            if stats[lbl, cv2.CC_STAT_AREA] >= min_area:
                out |= labels == lbl
        return out

    brows_clean = clean_components(brows_raw, 18)
    lashes_clean = clean_components(lashes_raw, 14)

    # Gentle 2px dilation + 1.2px Gaussian feather for smooth screen-space alpha
    k3 = np.ones((3, 3), np.uint8)
    brows_f = cv2.GaussianBlur(cv2.dilate(brows_clean.astype(np.uint8) * 255, k3, iterations=1), (0, 0), 1.4)
    lashes_f = cv2.GaussianBlur(cv2.dilate(lashes_clean.astype(np.uint8) * 255, k3, iterations=1), (0, 0), 1.2)
    combined = np.maximum(brows_f, lashes_f)

    rgba_2k = np.stack([brows_f, lashes_f, combined, np.full_like(combined, 255)], axis=-1)
    out_1k = cv2.resize(rgba_2k, (1024, 1024), interpolation=cv2.INTER_AREA)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out_1k, "RGBA").save(out_path, optimize=True)
    print(f"[g7_assets] Brow/Lash mask saved -> {out_path} (brow px={int(brows_clean.sum())}, lash px={int(lashes_clean.sum())})")


def build_hair_shift_map(flow_map_path: Path, strand_mask_path: Path, out_path: Path) -> None:
    """Synthesize strand-aligned anisotropic shift texture for jagged anime hair highlights."""
    flow_rgba = np.asarray(Image.open(flow_map_path).convert("RGBA").resize((512, 512), Image.Resampling.BILINEAR))
    strand_l = np.asarray(Image.open(strand_mask_path).convert("L").resize((512, 512), Image.Resampling.BILINEAR)).astype(np.float32) / 255.0

    # Flow direction in UV space
    fx = (flow_rgba[..., 0].astype(np.float32) / 255.0) * 2.0 - 1.0
    fy = (flow_rgba[..., 1].astype(np.float32) / 255.0) * 2.0 - 1.0
    coh = flow_rgba[..., 2].astype(np.float32) / 255.0

    yy, xx = np.mgrid[:512, :512].astype(np.float32) / 512.0
    # Perpendicular coordinate across strands (rotates flow 90 deg)
    px = -fy
    # Pure strand-scale fine sawtooth waves along horizontal/vertical UV axes weighted by local flow direction
    h_weight = np.abs(fx) / (np.abs(fx) + np.abs(fy) + 1e-4)
    w_coarse_h = np.sin(yy * 185.0 + strand_l * 4.2 + np.sin(xx * 26.0) * 0.85)
    w_fine_h = np.sin(yy * 360.0 + strand_l * 6.0 + xx * 22.0)
    w_coarse_v = np.sin(xx * 185.0 + strand_l * 4.2 + np.sin(yy * 26.0) * 0.85)
    w_fine_v = np.sin(xx * 360.0 + strand_l * 6.0 + yy * 22.0)
    w_coarse = h_weight * w_coarse_h + (1.0 - h_weight) * w_coarse_v
    w_fine = h_weight * w_fine_h + (1.0 - h_weight) * w_fine_v

    shift1 = np.clip(0.5 + (0.24 * w_coarse + 0.14 * w_fine) * (0.50 + 0.50 * coh), 0.0, 1.0)
    shift2 = np.clip(0.5 + (0.20 * w_fine - 0.15 * w_coarse + 0.08 * strand_l), 0.0, 1.0)
    breakup = np.clip(0.46 + 0.38 * strand_l + 0.16 * (0.5 + 0.5 * w_coarse), 0.0, 1.0)

    out_rgba = np.stack(
        [
            (shift1 * 255.0).round().astype(np.uint8),
            (shift2 * 255.0).round().astype(np.uint8),
            (breakup * 255.0).round().astype(np.uint8),
            np.full((512, 512), 255, dtype=np.uint8),
        ],
        axis=-1,
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out_rgba, "RGBA").save(out_path, optimize=True)
    print(f"[g7_assets] Hair shift map saved -> {out_path}")


def build_ilm_map(
    gltf: dict,
    bin_buf: bytes,
    ao_path: Path,
    skin_mat: str,
    jacket_mat: str,
    cloth_mat: str,
    metal_mat: str,
    out_path: Path,
) -> None:
    """Pack Blender AO + material-tiered Specular/Outline channels into 1024x1024 ILM RGBA."""
    size = 1024
    ao_im = Image.open(ao_path).convert("L").resize((size, size), Image.Resampling.BILINEAR)
    ao = np.asarray(ao_im).astype(np.float32) / 255.0
    darkness = np.clip((1.0 - ao) * 1.35, 0.0, 1.0)

    m_skin = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {skin_mat}, size), 3)
    m_jacket = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {jacket_mat}, size), 3)
    m_cloth = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {cloth_mat}, size), 3)
    m_metal = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {metal_mat}, size), 3)

    # R: AO crease darkening weight (kept super subtle on skin so skin stays clean/bright)
    r_ch = darkness * 0.55
    r_ch = np.where(m_cloth, np.clip(darkness * 0.92, 0.0, 1.0), r_ch)
    r_ch = np.where(m_jacket, np.clip(darkness * 0.72, 0.0, 1.0), r_ch)
    r_ch = np.where(m_metal, np.clip(darkness * 0.55, 0.0, 1.0), r_ch)
    r_ch = np.where(m_skin, np.clip(darkness * 0.16, 0.0, 0.18), r_ch)

    # G: Specular threshold / hardness tier
    g_ch = np.full((size, size), 0.45, dtype=np.float32)
    g_ch = np.where(m_skin, 0.15, g_ch)
    g_ch = np.where(m_cloth, 0.40, g_ch)
    g_ch = np.where(m_jacket, 0.55, g_ch)
    g_ch = np.where(m_metal, 0.88, g_ch)

    # B: Specular intensity mask
    b_ch = np.full((size, size), 0.25, dtype=np.float32)
    b_ch = np.where(m_skin, 0.0, b_ch)
    b_ch = np.where(m_cloth, 0.26, b_ch)
    b_ch = np.where(m_jacket, 0.34, b_ch)
    b_ch = np.where(m_metal, 0.95, b_ch)

    # A: Outline / seam weight
    a_ch = np.full((size, size), 0.80, dtype=np.float32)
    a_ch = np.where(m_skin, 0.55, a_ch)
    a_ch = np.where(m_cloth, 0.85, a_ch)
    a_ch = np.where(m_jacket, 0.80, a_ch)
    a_ch = np.where(m_metal, 0.95, a_ch)

    rgba = np.stack(
        [
            (np.clip(r_ch, 0.0, 1.0) * 255.0).round().astype(np.uint8),
            (np.clip(g_ch, 0.0, 1.0) * 255.0).round().astype(np.uint8),
            (np.clip(b_ch, 0.0, 1.0) * 255.0).round().astype(np.uint8),
            (np.clip(a_ch, 0.0, 1.0) * 255.0).round().astype(np.uint8),
        ],
        axis=-1,
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(out_path, optimize=True)
    print(f"[g7_assets] ILM map saved -> {out_path}")


def defacet_jacket_and_polish_textures(gltf: dict, bin_buf: bytes, out_dir: Path) -> None:
    """Clean Tripo diamond facets on white jacket islands and polish residual lower-calf micro-artifacts."""
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1) Upper Desktop & Shade (2048x2048): target strictly Neeko_Jacket_Upper UV triangles (+10px bleed)
    # Exclude the top-left shoulder/chest skin UV island where legacy MatID shares some collar triangles.
    j_upper = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Jacket_Upper"}, 2048), 10)
    s_upper = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Body_Upper_SKIN"}, 2048), 10)
    yy_u, xx_u = np.ogrid[:2048, :2048]
    shoulder_skin_protect = (yy_u < 560) & (xx_u < 790)
    j_upper_only = j_upper & (~s_upper) & (~shoulder_skin_protect)

    for img_name, is_shade in (("Neeko_Upper_Desktop_2K", False), ("Neeko_Upper_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        bgr = cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2BGR)
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)

        L = lab[..., 0]
        A = lab[..., 1]
        B = lab[..., 2]

        # Multi-scale pyramid bilateral removes 40-80px Tripo diamond facets in <1s while preserving dark seams
        L_u8 = np.clip(L, 0, 255).astype(np.uint8)
        L_small = cv2.resize(L_u8, (512, 512), interpolation=cv2.INTER_AREA)
        for _ in range(3):
            L_small = cv2.bilateralFilter(L_small, d=21, sigmaColor=38, sigmaSpace=24)
        L_smooth = cv2.resize(L_small, (2048, 2048), interpolation=cv2.INTER_CUBIC).astype(np.float32)

        A_small = cv2.resize(np.clip(A, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA)
        B_small = cv2.resize(np.clip(B, 0, 255).astype(np.uint8), (512, 512), interpolation=cv2.INTER_AREA)
        A_small = cv2.bilateralFilter(A_small, d=17, sigmaColor=32, sigmaSpace=20)
        B_small = cv2.bilateralFilter(B_small, d=17, sigmaColor=32, sigmaSpace=20)
        A_u8 = cv2.resize(A_small, (2048, 2048), interpolation=cv2.INTER_CUBIC)
        B_u8 = cv2.resize(B_small, (2048, 2048), interpolation=cv2.INTER_CUBIC)

        # Preserve crisp dark seam lines/zippers while homogenizing bright fabric panels
        fine_edges = np.clip((L - cv2.GaussianBlur(L, (0, 0), 2.2)), -36.0, 36.0)
        dark_detail = np.clip((152.0 - L) / 48.0, 0.0, 1.0)
        edge_keep = 0.14 + 0.78 * dark_detail

        L_clean = np.clip(L_smooth + fine_edges * edge_keep, 0, 255)
        A_clean = A_u8.astype(np.float32)
        B_clean = B_u8.astype(np.float32)

        # On bright white/cream jacket fabric (L_clean > 150), neutralize muddy yellow/greenish cast toward crisp anime cool-white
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
        rgb_clean = cv2.cvtColor(cv2.cvtColor(lab_clean, cv2.COLOR_LAB2BGR), cv2.COLOR_BGR2RGB)

        feather = cv2.GaussianBlur(j_upper_only.astype(np.float32), (0, 0), 6.0)[..., None]
        out_rgba = rgba.copy()
        out_rgba[..., :3] = np.clip(
            rgba[..., :3].astype(np.float32) * (1.0 - feather) + rgb_clean.astype(np.float32) * feather,
            0,
            255,
        ).round().astype(np.uint8)
        Image.fromarray(out_rgba, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)
        print(f"[g7_assets] Jacket defaceted -> {img_name}.png")

    # 2) Lower Desktop & Shade (2048x2048): defacet Neeko_Jacket_Lower hem + polish residual calf gray triangles
    j_lower = dilate_bool(rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Jacket_Lower"}, 2048), 10)
    s_lower = rasterize_material_uv_mask(gltf, bin_buf, {"Neeko_Body_Lower_SKIN"}, 2048)
    s_lower_zone = dilate_bool(s_lower, 12)
    j_lower_only = j_lower & (~s_lower_zone)

    for img_name, is_shade in (("Neeko_Lower_Desktop_2K", False), ("Neeko_Lower_Shade_2K", True)):
        rgba = np.asarray(extract_named_image(gltf, bin_buf, img_name))
        out_rgba = rgba.copy()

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
        feather = cv2.GaussianBlur(j_lower_only.astype(np.float32), (0, 0), 5.0)[..., None]
        out_rgba[..., :3] = np.clip(
            out_rgba[..., :3].astype(np.float32) * (1.0 - feather) + rgb_clean.astype(np.float32) * feather,
            0,
            255,
        ).round().astype(np.uint8)

        # Calf micro-artifact cleanup (faint gray/cyan triangles near left-bottom calf UV border, excluding black garter)
        yy, xx = np.ogrid[:2048, :2048]
        rgb_f = out_rgba[..., :3].astype(np.float32)
        rr, gg, bb = rgb_f[..., 0], rgb_f[..., 1], rgb_f[..., 2]
        garter_band = (xx >= 238) & (xx <= 296)
        calf_bad = (
            s_lower_zone
            & (yy >= 1490)
            & (xx <= 1380)
            & (~garter_band)
            & ((rr - bb) < 12)
            & (rr > 80)
            & (rr < 225)
        )
        calf_bad = cv2.dilate(calf_bad.astype(np.uint8), np.ones((5, 5), np.uint8), iterations=1) > 0
        if calf_bad.any():
            out_bgr = cv2.cvtColor(out_rgba[..., :3], cv2.COLOR_RGB2BGR)
            inpainted = cv2.inpaint(out_bgr, calf_bad.astype(np.uint8) * 255, 7, cv2.INPAINT_TELEA)
            out_rgba[..., :3] = cv2.cvtColor(inpainted, cv2.COLOR_BGR2RGB)
            print(f"[g7_assets] Polished {int(calf_bad.sum())} residual calf pixels in {img_name}")

        Image.fromarray(out_rgba, "RGBA").save(out_dir / f"{img_name}.png", optimize=True)


def build_clean_matcaps(out_dir: Path) -> None:
    """Generate luminous, crisp 128x128 anime MatCaps free of muddy grey haze."""
    out_dir.mkdir(parents=True, exist_ok=True)
    n = 128
    yy, xx = np.mgrid[:n, :n].astype(np.float32)
    nx = (xx + 0.5) / n * 2.0 - 1.0
    ny = 1.0 - (yy + 0.5) / n * 2.0
    r2 = nx * nx + ny * ny
    nz = np.sqrt(np.maximum(0.0, 1.0 - r2))
    inside = r2 <= 1.0

    def save_mc(name: str, rgb: np.ndarray) -> None:
        rgb_masked = np.where(inside[..., None], np.clip(rgb, 0.0, 1.0), 0.0)
        alpha = np.where(inside, 255, 0).astype(np.uint8)
        rgba = np.concatenate([(rgb_masked * 255.0).round().astype(np.uint8), alpha[..., None]], axis=-1)
        Image.fromarray(rgba, "RGBA").save(out_dir / f"{name}.png", optimize=True)

    # 1. jacket_satin: crisp clean cool-white silk specular + subtle fresnel bounce (no dirty grey floor)
    lx, ly, lz = -0.38, 0.48, 0.79
    ndotl = np.clip(nx * lx + ny * ly + nz * lz, 0.0, 1.0)
    sheen = (ndotl ** 14.0) * 0.52 + (ndotl ** 4.0) * 0.14
    rim = (np.clip(1.0 - nz, 0.0, 1.0) ** 3.2) * 0.24
    jacket_rgb = np.stack([0.92 * sheen + 0.80 * rim, 0.95 * sheen + 0.86 * rim, 1.0 * sheen + 1.0 * rim], axis=-1)
    save_mc("jacket_satin", jacket_rgb)

    # 2. silk_dark: crisp lavender-indigo silk band for dark skirt/top/ribbons
    band = np.exp(-((ny - 0.18 + 0.10 * nx) ** 2) / 0.032) * 0.48
    rim_s = (np.clip(1.0 - nz, 0.0, 1.0) ** 2.8) * 0.28
    silk_rgb = np.stack([0.62 * band + 0.56 * rim_s, 0.66 * band + 0.62 * rim_s, 1.0 * (band + rim_s)], axis=-1)
    save_mc("silk_dark", silk_rgb)

    # 3. crystal: sharp prismatic glint + cool/pink rim
    facet = np.clip(ndotl ** 32.0, 0.0, 1.0) * 0.95
    c_rim = np.clip(1.0 - nz, 0.0, 1.0) ** 2.2
    irid_t = np.clip(0.5 + 0.5 * nx, 0.0, 1.0)
    crystal_rgb = np.stack(
        [
            facet + c_rim * (0.42 + 0.52 * irid_t),
            facet * 0.98 + c_rim * (0.86 - 0.36 * irid_t),
            facet + c_rim * 0.96,
        ],
        axis=-1,
    )
    save_mc("crystal", crystal_rgb)

    # 4. hair_angel: soft gentle violet-blue top sheen (complements jagged Kajiya-Kay without wireframes)
    h_band = np.exp(-((ny - 0.32) ** 2) / 0.025) * 0.24
    hair_rgb = np.stack([0.62 * h_band, 0.72 * h_band, 1.0 * h_band], axis=-1)
    save_mc("hair_angel", hair_rgb)
    print(f"[g7_assets] Clean MatCaps saved -> {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--ao-dir", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--public-models-dir", required=True, type=Path)
    args = parser.parse_args()

    gltf, bin_buf = read_glb_chunks(args.input.resolve())
    out_dir = args.out_dir.resolve()
    pub_dir = args.public_models_dir.resolve()
    ao_dir = args.ao_dir.resolve()

    build_brow_lash_mask(gltf, bin_buf, pub_dir / "neeko_face_brow_mask.png")
    build_hair_shift_map(
        pub_dir / "neeko_hair_flow_map.png",
        pub_dir / "neeko_hair_strand_mask.png",
        pub_dir / "neeko_hair_shift_map.png",
    )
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
    defacet_jacket_and_polish_textures(gltf, bin_buf, out_dir / "textures")
    build_clean_matcaps(out_dir / "matcaps")


if __name__ == "__main__":
    main()
