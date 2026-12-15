#!/usr/bin/env python3
"""Clean baked UV-seam red stripes and sawtooth bleed on Neeko lower-body skin textures.

Reads a PNG-bearing Neeko VRM/GLB read-only, extracts the `Neeko_Lower_Desktop_2K` and
`Neeko_Lower_Shade_2K` images alongside the `Neeko_Body_Lower_SKIN` UV triangle mask,
repairs only anomalous reddish UV-seam lines and cyan/gray sawtooth artifacts inside the
leg skin zone (preserving the black thigh garter strap, thigh-high sock, and all non-skin
garment islands untouched), and writes the repaired PNGs to `--out-dir`.

Intended to be followed by `scripts/derived/swap-vrm-textures.mjs` and `scripts/slim-neeko-vrm.mjs`.
"""
from __future__ import annotations

import argparse
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def read_glb_chunks(vrm_path: Path) -> tuple[dict, bytes]:
    """Parse glTF JSON chunk and BIN buffer from a VRM/GLB file."""
    data = vrm_path.read_bytes()
    jlen, _ = struct.unpack_from("<II", data, 12)
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    blen, _ = struct.unpack_from("<II", data, 20 + jlen)
    bin_buf = data[28 + jlen : 28 + jlen + blen]
    return gltf, bin_buf


def get_accessor(gltf: dict, bin_buf: bytes, idx: int) -> np.ndarray:
    """Decode a glTF accessor (supporting tightly packed and strided bufferViews)."""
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


def dilate_mask(mask: np.ndarray, radius: int) -> np.ndarray:
    """Dilate a boolean 2D mask using PIL MaxFilter without scipy dependency."""
    im = Image.fromarray((mask.astype(np.uint8) * 255), "L").filter(ImageFilter.MaxFilter(radius * 2 + 1))
    return np.asarray(im) > 127


def extract_named_image(gltf: dict, bin_buf: bytes, name: str) -> Image.Image:
    """Extract an embedded PNG image by glTF image name."""
    for img_def in gltf.get("images", []):
        if img_def.get("name") == name:
            bv = gltf["bufferViews"][img_def["bufferView"]]
            raw = bin_buf[bv.get("byteOffset", 0) : bv.get("byteOffset", 0) + bv["byteLength"]]
            return Image.open(io.BytesIO(raw)).convert("RGBA")
    raise FileNotFoundError(f"Embedded image '{name}' not found in VRM")


def find_lower_skin_primitive(gltf: dict) -> dict:
    """Locate the primitive referencing material `Neeko_Body_Lower_SKIN`."""
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat_idx = prim.get("material")
            if mat_idx is not None and gltf["materials"][mat_idx].get("name") == "Neeko_Body_Lower_SKIN":
                return prim
    raise RuntimeError("Material 'Neeko_Body_Lower_SKIN' primitive not found")


def inpaint_bad_region(
    arr_rgba: np.ndarray,
    bad_mask: np.ndarray,
    valid_anchor: np.ndarray,
    bbox: tuple[int, int, int, int] = (1480, 2048, 0, 1460),
    iters: int = 160,
) -> np.ndarray:
    """Seed anomaly pixels via normalized Gaussian skin blur and relax harmonically."""
    y0, y1, x0, x1 = bbox
    sub = arr_rgba[y0:y1, x0:x1, :3].astype(np.float32)
    b = bad_mask[y0:y1, x0:x1]
    v = valid_anchor[y0:y1, x0:x1]

    num_u8 = np.where(v[..., None], arr_rgba[y0:y1, x0:x1, :3], 0).astype(np.uint8)
    den_u8 = v.astype(np.uint8) * 255
    seed = sub.copy()
    for sigma in (36, 16, 6, 2):
        n_blur = np.asarray(Image.fromarray(num_u8, "RGB").filter(ImageFilter.GaussianBlur(sigma))).astype(np.float32)
        d_blur = np.asarray(Image.fromarray(den_u8, "L").filter(ImageFilter.GaussianBlur(sigma))).astype(np.float32) / 255.0
        ok = d_blur > 0.005
        fill = np.where(ok[..., None], n_blur / np.maximum(d_blur[..., None], 0.005), seed)
        seed = np.where(b[..., None] & ok[..., None], fill, seed)

    cur = seed.copy()
    # Keep surrounding non-skin cloth islands from bleeding into bad border pixels during Jacobi relaxation
    outside_cloth = (~b) & (~v)
    base_for_relax = np.where(outside_cloth[..., None], seed, sub)
    for _ in range(iters):
        avg = (
            np.roll(cur, 1, axis=0)
            + np.roll(cur, -1, axis=0)
            + np.roll(cur, 1, axis=1)
            + np.roll(cur, -1, axis=1)
        ) * 0.25
        cur = np.where(b[..., None], avg, base_for_relax)

    feather = (
        np.asarray(Image.fromarray((b.astype(np.uint8) * 255), "L").filter(ImageFilter.GaussianBlur(1.2))).astype(
            np.float32
        )
        / 255.0
    )
    feather = np.clip(feather * 1.25, 0.0, 1.0)

    out = arr_rgba.copy()
    blended = sub * (1.0 - feather[..., None]) + cur * feather[..., None]
    out[y0:y1, x0:x1, :3] = np.clip(np.round(blended), 0, 255).astype(np.uint8)
    return out


def repair_leg_textures(vrm_path: Path, out_dir: Path) -> None:
    """Detect leg red-seam/sawtooth artifacts and write cleaned 2K Desktop and Shade PNGs."""
    gltf, bin_buf = read_glb_chunks(vrm_path)
    desk_im = extract_named_image(gltf, bin_buf, "Neeko_Lower_Desktop_2K")
    shade_im = extract_named_image(gltf, bin_buf, "Neeko_Lower_Shade_2K")
    w, h = desk_im.size
    if (w, h) != (2048, 2048) or shade_im.size != (2048, 2048):
        raise ValueError(f"Expected 2048x2048 lower textures, got desktop={desk_im.size} shade={shade_im.size}")

    prim = find_lower_skin_primitive(gltf)
    uv = get_accessor(gltf, bin_buf, prim["attributes"]["TEXCOORD_0"])
    idx = get_accessor(gltf, bin_buf, prim["indices"]).reshape(-1)

    mask_im = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask_im)
    for t in range(0, len(idx), 3):
        a, b, c = int(idx[t]), int(idx[t + 1]), int(idx[t + 2])
        pts = [(float(uv[k, 0] % 1.0) * w, float(uv[k, 1] % 1.0) * h) for k in (a, b, c)]
        draw.polygon(pts, fill=255)

    skin_uv_mask = np.asarray(mask_im) > 0
    skin_zone = dilate_mask(skin_uv_mask, 16)
    yy, xx = np.ogrid[:h, :w]
    skin_zone &= (yy >= 1480) & (xx <= 1455)
    garter_band = (xx >= 240) & (xx <= 292)

    desk_arr = np.asarray(desk_im)
    shade_arr = np.asarray(shade_im)
    rgb_d = desk_arr[..., :3].astype(np.float32)
    rd, gd, bd = rgb_d[..., 0], rgb_d[..., 1], rgb_d[..., 2]

    red_seam = (rd > 75) & ((rd - gd) >= 38) & (((rd - gd) / np.maximum(rd, 1.0)) >= 0.24)
    sawtooth = (rd > 155) & ((rd - gd) < 15) & ((rd - bd) < 15)
    dark_sawtooth = skin_uv_mask & (rd > 85) & (rd <= 165) & ((rd - gd) < 14) & ((bd - rd) >= -8)
    blue_sawtooth = skin_uv_mask & (xx <= 1405) & (rd > 60) & (bd >= rd - 8)
    border_seam = skin_zone & (~skin_uv_mask) & ((rd - gd) >= 30) & (rd > 65)

    bad = skin_zone & (red_seam | sawtooth | dark_sawtooth | blue_sawtooth | border_seam)
    bad &= ~(garter_band & (rd < 130))
    bad = skin_zone & dilate_mask(bad, 4) & (~(garter_band & (rd < 130)))

    rgb_s = shade_arr[..., :3].astype(np.float32)
    rs, gs, bs = rgb_s[..., 0], rgb_s[..., 1], rgb_s[..., 2]
    shade_extra = skin_zone & (
        (((rs - gs) >= 56) & (rs > 105)) | (skin_uv_mask & (xx <= 1405) & (rs > 55) & (bs >= rs - 6))
    ) & (~(garter_band & (rd < 130)))
    bad |= skin_zone & dilate_mask(shade_extra, 3) & (~(garter_band & (rd < 130)))

    valid_d = skin_zone & (~bad) & (rd >= 120) & ((rd - gd) >= 14) & ((rd - bd) >= 10) & (~garter_band)
    valid_s = skin_zone & (~bad) & (rs >= 85) & ((rs - bs) >= 8) & (~garter_band)

    fixed_d = inpaint_bad_region(desk_arr, bad, valid_d)
    fixed_s = inpaint_bad_region(shade_arr, bad, valid_s)

    out_dir.mkdir(parents=True, exist_ok=True)
    d_out = out_dir / "Neeko_Lower_Desktop_2K.png"
    s_out = out_dir / "Neeko_Lower_Shade_2K.png"
    Image.fromarray(fixed_d, "RGBA").save(d_out, optimize=True)
    Image.fromarray(fixed_s, "RGBA").save(s_out, optimize=True)
    print(f"Repaired {int(bad.sum())} pixels -> {d_out.name}, {s_out.name}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input PNG-based VRM/GLB path (read-only)")
    parser.add_argument("--out-dir", required=True, type=Path, help="Output directory for cleaned PNG textures")
    args = parser.parse_args()
    repair_leg_textures(args.input.resolve(), args.out_dir.resolve())


if __name__ == "__main__":
    main()
