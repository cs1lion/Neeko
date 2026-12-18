"""Build the two room avatars from the original releases and matched local art sources.

Run with Python -I, NumPy, OpenCV and Pillow. See docs/ASSET_GUIDE.md.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import math
from pathlib import Path
import subprocess
import sys
import tempfile

import cv2
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from g7_build_anime_assets import extract_named_image, get_accessor, read_glb_chunks
from g8_fix_mesh_and_textures import write_glb

ROOT = Path(__file__).resolve().parents[2]
V3 = 'neeko_v3.vrm'
G7 = 'neeko_g4_v2.vrm'
# The masks and jaw landmarks below belong to these exact rigs and UV layouts.
SOURCES = {
    V3: '88a5b528a1f443f1638cd32340b5eee24932635c7f7dfe57f72ac4ddc86dd03e',
    G7: '22d908ac4aff6532694737aa4e64adda1ce82af9a7d4a735b5b7b80beade347d',
    'neeko_g4_v2_png.vrm': 'f11ffc181889dcccf117e994ac4cc4f0cc378a593f82b90d7675055d67b095fc',
}


def source(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != SOURCES[path.name]:
        raise ValueError(f'Unexpected source revision: {path}')
    return read_glb_chunks(path)


def islands(triangles, weld=None):
    # Connect UV seams only for skinning, never for texture masks.
    ids = np.arange(int(triangles.max()) + 1)
    if weld is not None:
        _, ids = np.unique(np.rint(weld * 1e5), axis=0, return_inverse=True)
        ids = ids.ravel()
    faces = ids[triangles]
    labels = np.arange(len(ids))
    while True:
        prev = labels.copy()
        np.minimum.at(labels, faces, labels[faces].min(axis=1)[:, None])
        labels = labels[labels]
        if np.array_equal(prev, labels):
            return labels[ids]


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def rig_ears(doc, buf, prim, ear_vertices, v3):
    """Two head children with ear-local axes compatible with CatEarEngine."""
    skin = doc['skins'][0]
    head = doc['extensions']['VRMC_vrm']['humanoid']['humanBones']['head']['node']
    head_joint = skin['joints'].index(head)
    acc = doc['accessors'][skin['inverseBindMatrices']]
    view = doc['bufferViews'][acc['bufferView']]
    ibm = np.frombuffer(buf, '<f', count=16 * acc['count'], offset=view['byteOffset']).reshape(-1, 4, 4)
    head_inv = ibm[head_joint].T.astype(float)
    pos, joints, weights = (get_accessor(doc, buf, prim['attributes'][k])
                            for k in ('POSITION', 'JOINTS_0', 'WEIGHTS_0'))
    angle = math.atan2(head_inv[2, 1], head_inv[1, 1])
    c, s = math.cos(angle), math.sin(angle)
    matrices = [ibm]
    for sign, name in ((1, 'LeftCatEar_Base'), (-1, 'RightCatEar_Base')):
        pivot = [sign * .093, 1.625, .038, 1] if v3 else [sign * .088, 1.568, .080, 1]
        local = np.eye(4)
        local[:3, 3] = (head_inv @ pivot)[:3]
        local[1:3, 1:3] = [[c, -s], [s, c]]
        node = len(doc['nodes'])
        doc['nodes'].append(dict(name=name, translation=local[:3, 3].tolist(),
                                 rotation=[math.sin(angle / 2), 0, 0, math.cos(angle / 2)]))
        doc['nodes'][head]['children'].append(node)
        matrices.append((np.linalg.inv(local) @ head_inv).T[None].astype('<f'))
        side = ear_vertices & (pos[:, 0] * sign > 0)
        if side.sum() < 500 or not np.all(weights[side, 0] == 1) or not np.all(joints[side, 0] == head_joint):
            raise ValueError(f'Unexpected bind for {name}')
        falloff = smooth((pos[side, 1] - pivot[1] + .36 * (abs(pos[side, 0]) - .088)) / .065)
        joints[side, 1] = len(skin['joints'])
        weights[side, 0] = 1 - falloff
        weights[side, 1] = falloff
        skin['joints'].append(node)
    acc['count'] = len(skin['joints'])
    return {acc['bufferView']: np.concatenate(matrices).tobytes()}


def tint_uv(rgb, faces, uv, selected, tone, detail):
    """Rasterize only complete triangles of an island and feather its texel gutter."""
    mask = np.zeros(rgb.shape[:2], np.uint8)
    points = np.rint(uv * len(rgb) - .5).astype(np.int32)
    for tri in faces[selected[faces].all(axis=1)]:
        cv2.fillConvexPoly(mask, points[tri], 255)
    alpha = cv2.GaussianBlur(cv2.dilate(mask, np.ones((5, 5), np.uint8)), (5, 5), .85)
    hit = alpha > 0
    pixels = rgb[hit].astype(np.float32)
    color = tone + (pixels.mean(axis=1, keepdims=True) - 165) * detail
    rgb[hit] = np.clip(pixels + (color - pixels) * (alpha[hit, None] / 255), 0, 255)


def paint_v3_face(image, uv, faces, mouth, iris, pos):
    rgb = np.array(image)
    for label, color, detail in [('cavity', [94, 32, 55], .045), ('lower', [189, 70, 91], .16),
                                 ('upper', [252, 217, 203], .24), ('tongue', [243, 114, 130], .30)]:
        tint_uv(rgb, faces, uv, mouth[label], color, detail)
    # Bake a soft contact shadow toward the back and sides of the tongue.
    # Interpolate in model space so the two atlas halves agree across seams.
    tongue = mouth['tongue']
    painted = np.zeros(rgb.shape[:2], np.uint8)
    for tri in faces[tongue[faces].all(axis=1)]:
        points = uv[tri] * len(rgb) - .5
        lo = np.maximum(0, np.floor(points.min(0)).astype(int))
        hi = np.minimum(len(rgb), np.ceil(points.max(0)).astype(int) + 1)
        yy, xx = np.mgrid[lo[1]:hi[1], lo[0]:hi[0]]
        matrix = np.column_stack((points, np.ones(3)))
        if abs(np.linalg.det(matrix)) < .01:
            continue
        bary = np.stack((xx, yy, np.ones_like(xx)), axis=-1) @ np.linalg.inv(matrix)
        hit = bary.min(axis=2) >= -.001
        x, _, z = (bary[hit] @ pos[tri]).T
        light = smooth((z - .109) / .023) * (1 - .42 * smooth(abs(x) / .016))
        rgb[yy[hit], xx[hit]] = [144, 47, 72] + light[:, None] * [108, 85, 74]
        painted[yy[hit], xx[hit]] = 1
    # Extend the gradient across the atlas gutter before generating mipmaps.
    for _ in range(4):
        edge = cv2.dilate(painted, None) - painted
        rows, cols = np.nonzero(edge)
        iy = np.clip(rows[:, None] + np.repeat([-1, 0, 1], 3), 0, len(rgb) - 1)
        ix = np.clip(cols[:, None] + np.tile([-1, 0, 1], 3), 0, len(rgb) - 1)
        w = painted[iy, ix, None]
        rgb[rows, cols] = (rgb[iy, ix] * w).sum(1) / w.sum(1)
        painted += edge
    # Keep the mismatched blue and rose irises. Open up midtone chroma without clipping the catchlights.
    mask = np.zeros(rgb.shape[:2], np.uint8)
    for tri in faces[iris[faces].all(axis=1)]:
        cv2.fillConvexPoly(mask, np.rint(uv[tri] * len(rgb) - .5).astype(np.int32), 1)
    eye = mask > 0
    pixels = rgb[eye].astype(np.float32)
    rgb[eye] = np.clip(pixels + .15 * (pixels - pixels.mean(1, keepdims=True)) + .09 * (pixels - 155), 0, 255)
    return Image.fromarray(rgb)


def v3_face(doc, buf, mesh, prim, pos, faces):
    uv = get_accessor(doc, buf, prim['attributes']['TEXCOORD_0'])
    groups = islands(faces)
    mouth = {
        'cavity': np.isin(groups, [8559, 8560, 8657, 8660, 4775, 4776]),
        'upper': np.isin(groups, [7801, 7802, 7875, 7878, 7886, 7888]),
        'lower': np.isin(groups, [2500, 2501]),
        'tongue': np.isin(groups, [6591, 6592, 6596, 6685, 6688]),
    }
    names = mesh['extras']['targetNames']
    # The exported mouth bag is double-sided. Its static front wall occludes
    # the animated lips except for a small trapezoid at the centre.
    wall = np.isin(groups, [8559, 8560, 8657, 8660])
    x, y, z = pos[wall].T
    # Recess the centre behind the dental arch but wrap the side walls
    # forward behind both cheeks so oblique views cannot see through them.
    side = smooth((abs(x) - .005) / .010)
    pos[wall, 0] *= 1 + .56 * smooth((abs(x) - .010) / .012)
    pos[wall, 1] += .42 * (y - 1.460)
    cap = .142 - .23 * abs(pos[wall, 0]) - .4 * abs(y - 1.458)
    pos[wall, 2] = np.minimum(cap, z + .019 * side) - np.maximum(z - .102, 0) * (1 - side)
    teeth = mouth['upper']
    arch = smooth((abs(pos[teeth, 0]) - .003) / .014)
    pos[teeth, 1] += .0044 * arch
    # Keep the original tongue depth. Pushing its tip forward in the bind
    # pose pierces the chin under happy + aa, even if either shape is clean.
    for key, lift, tongue_follow in [('aa', .003, .69), ('ih', -.0006, .95), ('ou', .0027, .85),
                                     ('ee', .0012, .77), ('oh', .0035, .72),
                                     ('happy_mouth', .002, .77), ('surprised_mouth', .0028, .78)]:
        d = get_accessor(doc, buf, prim['targets'][names.index('EA_' + key)]['POSITION'])
        jaw = d[5215].copy()
        d[mouth['lower']] = [0, jaw[1] * 1.08, min(-.006, jaw[2] * 1.2)]
        d[mouth['upper']] = [0, lift, -.0015]
        d[mouth['tongue']] = [0, jaw[1] * tongue_follow, .001]
    joints = get_accessor(doc, buf, prim['attributes']['JOINTS_0'])
    weights = get_accessor(doc, buf, prim['attributes']['WEIGHTS_0'])
    iris = (np.isin(joints, [39, 40]) & (weights > .5)).any(1)
    if iris.sum() != 414:
        raise ValueError('Eye vertex map changed')
    return lambda image: paint_v3_face(image, uv, faces, mouth, iris, pos)


def paint_g7_eyes(image):
    rgb = np.array(image.convert('RGB'))
    # Both iris UV islands are upright. The feathered ring stays inside their limbus.
    for cx, cy, light in [(1501, 735.5, [90, 204, 255]), (119.5, 772.25, [255, 193, 85])]:
        x, y = int(cx) - 66, int(cy) - 75
        crop = rgb[y:y+150, x:x+132]
        yy, xx = np.mgrid[y:y+150, x:x+132]
        dx, dy = (xx - cx) / 64.5, (yy - cy) / 73
        r, a = np.hypot(dx, dy), np.arctan2(dy, dx)
        fibers = .55 + .25 * np.sin(47*a + 3*r) + .20 * np.sin(31*a - 6*r)
        caustic = np.exp(-((r-.63)/.16)**2) * np.clip(dy + .2, 0, 1)
        ring = np.exp(-((r-.26)/.047)**2)
        mask = (.45 * caustic * fibers + .17 * ring) * (1-smooth((r-.71)/.14))
        mask *= 1-smooth((crop.min(2).astype(float)-175)/60)
        crop[:] = np.clip(crop + (light - crop.astype(float)) * mask[..., None], 0, 255)
    return Image.fromarray(rgb)


def separate_g7_brows(doc, buf, mesh):
    # The source duplicates a corrective displacement in the eye and brow keys.
    # Keep it on the eye and remove only exact copies from the matching brow.
    for prim in mesh['primitives']:
        for eye, brow in zip(range(3, 8), range(22, 27)):
            a, b = [get_accessor(doc, buf, prim['targets'][i]['POSITION']) for i in (eye, brow)]
            b[(a == b).all(1)] = 0
            if prim['material'] in (13, 14, 17):
                b[:] = 0


def tune_materials(doc, v3):
    # Linear-space base, shadow and grazing colors. The cream and navy palettes
    # need different shadow floors under the same warm key and cool fill.
    cream = [
        ('Neeko_V3_Cloth_Bodice', [.99,.965,.95], [.77,.635,.73], [.075,.058,.09], .69,.67),
        ('Neeko_V3_Cloth_Skirt', [.974,.97,1], [.65,.615,.805], [.068,.071,.14], .72,.62),
        ('Neeko_V3_Face_Skin', [1,.985,.968], [.91,.69,.674], [.046,.024,.03], .62,.74),
        ('Neeko_V3_Hair', [1,.986,1], [.655,.606,.807], [.15,.126,.213], .735,.61),
    ]
    for i, mat in enumerate(doc['materials']):
        pbr = mat['pbrMetallicRoughness']
        toon = mat['extensions']['VRMC_materials_mtoon']
        if v3:
            name, base, shade, rim, toony, gi = cream[i]
            mat['name'] = name
            mat['emissiveFactor'] = [0, 0, 0]
            pbr['baseColorFactor'] = base + [1]
            toon.update(shadeColorFactor=shade, giEqualizationFactor=gi, shadingToonyFactor=toony,
                        shadingShiftFactor=-.075 if i == 3 else -.04, parametricRimColorFactor=rim,
                        parametricRimLiftFactor=.018, parametricRimFresnelPowerFactor=4.5,
                        rimLightingMixFactor=.65)
        elif mat['name'] in ('Neeko_Hair_00_HAIR', 'Neeko_Hair_Bangs'):
            toon.update(shadeColorFactor=[.52,.57,.86], giEqualizationFactor=.69,
                        parametricRimColorFactor=[.043,.054,.134], parametricRimLiftFactor=.015,
                        parametricRimFresnelPowerFactor=4.1, rimLightingMixFactor=.65)
        elif mat['name'] == 'Neeko_Eye_Iris':
            toon.update(shadeColorFactor=[.99,.955,.99], shadingToonyFactor=.53,
                        parametricRimColorFactor=[.063,.055,.105])
        elif mat['name'] == 'Mat_Teeth':
            pbr['baseColorFactor'] = [.92,.815,.81,1]
            toon['shadeColorFactor'] = [.71,.51,.58]
        elif mat['name'] == 'Mat_MouthInner':
            pbr['baseColorFactor'] = [.115,.013,.031,1]
            toon['shadeColorFactor'] = [.058,.006,.015]
        elif mat['name'] == 'Mat_LipRim':
            pbr['baseColorFactor'] = [.47,.151,.172,1]
            toon['shadeColorFactor'] = [.34,.092,.114]
        elif mat['name'] == 'Neeko_Face_00_SKIN':
            toon.update(shadeColorFactor=[.975,.757,.74], shadingToonyFactor=.68)


def repaint(doc, buf, v3, textures, face_paint, master):
    replacements = {}
    for i, image in enumerate(doc['images']):
        name = image['name']
        if v3:
            raw = Image.open(textures / (name + '_4096x4096.png')).convert('RGB')
            check = extract_named_image(doc, buf, name).convert('RGB')
            if raw.resize((256, 256)).tobytes() != check.resize((256, 256)).tobytes():
                raise ValueError(f'Unmatched source texture {name}')
            if name == 'head_basecolor':
                raw = face_paint(raw)
            size = 3072 if name == 'head_basecolor' else 2048
            raw = raw.resize((size, size), Image.Resampling.LANCZOS)
            raw = ImageEnhance.Color(raw).enhance(1.09 if name == 'hair_basecolor' else 1.04)
            raw = raw.filter(ImageFilter.UnsharpMask(radius=1.1, percent=42, threshold=4))
        elif name in ('Neeko_Head_Desktop_2K', 'Neeko_Head_Shade_2K'):
            raw = paint_g7_eyes(extract_named_image(*master, name))
            tex = doc['textures'][i]
            if tex['extensions'].pop('KHR_texture_basisu')['source'] != i:
                raise ValueError('G7 head texture binding changed')
            if not tex['extensions']:
                del tex['extensions']
            tex['source'] = i
        else:
            continue
        encoded = io.BytesIO()
        raw.save(encoded, format='PNG')
        replacements[image['bufferView']] = encoded.getvalue()
        image['mimeType'] = 'image/png'
    if v3:
        doc['samplers'][0]['minFilter'] = 9987
    return replacements


def pack(doc, buf, mesh, replacements):
    # Use glTF sparse accessors for localized deformations. No quantization of facial data.
    views = doc['bufferViews']
    for prim in mesh['primitives']:
        for target in prim['targets']:
            i = target['POSITION']
            values = get_accessor(doc, buf, i)
            acc = doc['accessors'][i]
            acc.update(min=values.min(axis=0).tolist(), max=values.max(axis=0).tolist())
            ids = np.flatnonzero(np.any(values != 0, axis=1)).astype('<u2')
            if not len(ids) or len(ids) * 14 + 300 >= values.nbytes:
                continue
            original = acc.pop('bufferView')
            acc.pop('byteOffset', None)
            views[original] = {'buffer': 0}
            replacements[original] = values[ids].tobytes()
            acc['sparse'] = dict(count=len(ids), indices=dict(bufferView=len(views), componentType=5123),
                                 values=dict(bufferView=original))
            replacements[len(views)] = ids.tobytes()
            views.append({'buffer': 0})
    out = bytearray()
    for i, view in enumerate(views):
        if i in replacements:
            payload = replacements[i]
        else:
            start = view.get('byteOffset', 0)
            payload = buf[start:start + view['byteLength']]
        out.extend(bytes(-len(out) % 4))
        view.update(byteOffset=len(out), byteLength=len(payload))
        out.extend(payload)
    doc['buffers'][0]['byteLength'] = len(out)
    return out


def build(args, filename):
    v3 = filename == V3
    doc, raw = source(args.source / filename)
    buf = bytearray(raw)
    vrm = doc['extensions']['VRMC_vrm']
    node = vrm['expressions']['preset']['aa']['morphTargetBinds'][0]['node']
    mesh = doc['meshes'][doc['nodes'][node]['mesh']]
    prim = next(p for p in mesh['primitives'] if p['material'] == (2 if v3 else 19))
    pos = get_accessor(doc, buf, prim['attributes']['POSITION'])
    faces = get_accessor(doc, buf, prim['indices']).reshape(-1, 3)
    if v3:
        paint = v3_face(doc, buf, mesh, prim, pos, faces)
        labels = islands(faces, pos)
        # Detached outer shell, ear fluff, pinna and jewelry above the brow.
        ears = np.isin(labels, np.unique(labels[pos[:, 1] > 1.705])) | np.isin(labels, [943, 8835])
        master = None
    else:
        paint = None
        master = source(args.classic)
        ears = np.ones(len(pos), dtype=bool)
        separate_g7_brows(doc, buf, mesh)
    replacements = rig_ears(doc, buf, prim, ears, v3)
    replacements.update(repaint(doc, buf, v3, args.textures, paint, master))
    tune_materials(doc, v3)
    for group in vrm['expressions'].values():
        for name, expr in group.items():
            if name.startswith(('blink', 'wink', 'tease_wink', 'dozing')):
                continue
            for key in ('overrideBlink', 'overrideLookAt', 'overrideMouth'):
                if expr.get(key) == 'block':
                    expr[key] = 'blend'
    result = pack(doc, buf, mesh, replacements)
    with tempfile.TemporaryDirectory() as tmp:
        intermediate = Path(tmp) / filename
        write_glb(intermediate, doc, result)
        target = args.output / filename
        subprocess.run(['node', str(ROOT / 'scripts/slim-neeko-vrm.mjs'), '--input', str(intermediate),
                        '--output', str(target), '--no-install'], check=True)
        print(filename, target.stat().st_size, hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--textures', required=True, type=Path)
    parser.add_argument('--classic', type=Path, default=ROOT / 'assets/derived/neeko_g7_v1/neeko_g4_v2_png.vrm')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--set', choices=('v3', 'g7', 'all'), default='all')
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error('Use a separate output directory to protect the original releases')
    args.output.mkdir(parents=True, exist_ok=True)
    for key, filename in [('v3', V3), ('g7', G7)]:
        if args.set in ('all', key):
            build(args, filename)
