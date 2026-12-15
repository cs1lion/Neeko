#!/usr/bin/env python3
"""
G4-A Asset Upgrade Script (Blender 5.3 --background, read-only on source .blend).

Reads `D:\\Neeko-project\\assets\\redesign\\devil_catgirl_polish\\neeko_desktop_cel.blend`
WITHOUT saving back to it, applies targeted topology/rigging/material upgrades while
preserving all 38 Head Shape Keys and sphericalized face normals 100%, bakes a raw
Head UV FaceShadowMask + Forehead BangShadow projection buffer, and exports a clean
VRM 1.0 file ready for MatID defacet, doubleSided cleanup, KTX2 slimming, and MatCap attach.
"""
import argparse
import sys
import uuid
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np


def shift_mesh_vertices_world(obj, vert_indices, delta_world: Vector) -> int:
    if not vert_indices:
        return 0
    inv_rot_scale = obj.matrix_world.inverted().to_3x3()
    delta_local = inv_rot_scale @ delta_world
    mesh = obj.data
    for vi in vert_indices:
        mesh.vertices[vi].co += delta_local
    mesh.update()
    return len(vert_indices)


def shift_armature_bones_world(rig, bone_names, delta_world: Vector) -> int:
    inv_rot_scale = rig.matrix_world.inverted().to_3x3()
    delta_local = inv_rot_scale @ delta_world
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    moved = 0
    try:
        eb = rig.data.edit_bones
        for name in bone_names:
            b = eb.get(name)
            if b is not None:
                b.head += delta_local
                b.tail += delta_local
                moved += 1
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    return moved


def vertices_in_vg_prefixes(obj, prefixes) -> set:
    vg_indices = {
        vg.index for vg in obj.vertex_groups if any(vg.name.startswith(p) for p in prefixes)
    }
    res = set()
    for v in obj.data.vertices:
        for g in v.groups:
            if g.group in vg_indices and g.weight > 0.01:
                res.add(v.index)
                break
    return res


def connected_components_verts(mesh) -> list:
    adj = [set() for _ in mesh.vertices]
    for e in mesh.edges:
        adj[e.vertices[0]].add(e.vertices[1])
        adj[e.vertices[1]].add(e.vertices[0])
    visited = [False] * len(mesh.vertices)
    comps = []
    for i in range(len(mesh.vertices)):
        if visited[i]:
            continue
        stack = [i]
        visited[i] = True
        verts = []
        while stack:
            v = stack.pop()
            verts.append(v)
            for nb in adj[v]:
                if not visited[nb]:
                    visited[nb] = True
                    stack.append(nb)
        comps.append(verts)
    return comps


def copy_mtoon1_basics(src_mat, dst_mat) -> None:
    src_ext = getattr(src_mat, 'vrm_addon_extension', None)
    dst_ext = getattr(dst_mat, 'vrm_addon_extension', None)
    if not (src_ext and dst_ext):
        return
    sm = getattr(src_ext, 'mtoon1', None)
    dm = getattr(dst_ext, 'mtoon1', None)
    if not (sm and dm):
        return
    try:
        dm.enabled = sm.enabled
        dm.alpha_mode = sm.alpha_mode
        dm.double_sided = sm.double_sided
        dm.alpha_cutoff = sm.alpha_cutoff
        dm.pbr_metallic_roughness.base_color_factor = tuple(sm.pbr_metallic_roughness.base_color_factor)
        if sm.pbr_metallic_roughness.base_color_texture.index.source:
            dm.pbr_metallic_roughness.base_color_texture.index.source = (
                sm.pbr_metallic_roughness.base_color_texture.index.source
            )
    except Exception as exc:
        print(f'[g4_upgrade] warning copying mtoon1 basics: {exc}')


def fix_cuff_ribbons_and_tail(rig) -> None:
    rib = bpy.data.objects.get('Spring_04_ribbons')
    if rib:
        mw_r = rib.matrix_world
        rib_comps = connected_components_verts(rib.data)
        cuff_r_seed = vertices_in_vg_prefixes(rib, ('Ribbon_Cuff_R',))
        cuff_r_island = set()
        for comp in rib_comps:
            if (set(comp) & cuff_r_seed) and min((mw_r @ rib.data.vertices[vi].co).x for vi in comp) < -0.45:
                cuff_r_island.update(comp)
        dr = Vector((0.008, 0.032, 0.068))
        vc_r = shift_mesh_vertices_world(rib, cuff_r_island, dr)
        bc_r = shift_armature_bones_world(
            rig, ('Ribbon_Cuff_R_1', 'Ribbon_Cuff_R_2', 'Ribbon_Cuff_R_2_CharakitEnd'), dr
        )

        wrist_l_seed = vertices_in_vg_prefixes(rib, ('Ribbon_Wrist_L',))
        wrist_l_island = set()
        for comp in rib_comps:
            if (set(comp) & wrist_l_seed) and max((mw_r @ rib.data.vertices[vi].co).x for vi in comp) > 0.45:
                wrist_l_island.update(comp)
        dl = Vector((0.0, 0.0, 0.072))
        vc_l = shift_mesh_vertices_world(rib, wrist_l_island, dl)
        bc_l = shift_armature_bones_world(
            rig,
            ('Ribbon_Wrist_L_1', 'Ribbon_Wrist_L_2', 'Ribbon_Wrist_L_3', 'Ribbon_Wrist_L_3_CharakitEnd'),
            dl,
        )
        print(f'[g4_upgrade] cuff_r shifted verts={vc_r} bones={bc_r}; wrist_l shifted verts={vc_l} bones={bc_l}')

    tail_obj = bpy.data.objects.get('Spring_03_tail')
    if tail_obj:
        # Lower tail root cleanly below the coat back hem (z=0.833) while preserving full tail silhouette
        dt = Vector((0.0, 0.025, -0.105))
        vc_t = shift_mesh_vertices_world(tail_obj, range(len(tail_obj.data.vertices)), dt)
        bc_t = shift_armature_bones_world(
            rig, ('Tail_1', 'Tail_2', 'Tail_3', 'Tail_4', 'Tail_4_CharakitEnd'), dt
        )
        print(f'[g4_upgrade] tail shifted verts={vc_t} bones={bc_t} by {tuple(dt)}')


def upgrade_spring_colliders(rig) -> None:
    ext = getattr(rig.data, 'vrm_addon_extension', None)
    sb1 = getattr(ext, 'spring_bone1', None) if ext else None
    if sb1 is None:
        print('[g4_upgrade] warning: spring_bone1 not found on rig')
        return

    # Find or create HoodieGuard sphere collider on upperChest to keep back hair outside jacket hood
    existing_cg = {cg.vrm_name: cg for cg in sb1.collider_groups}
    hoodie_cg = existing_cg.get('HoodieGuard')
    if hoodie_cg is None:
        col = sb1.colliders.add()
        col.uuid = uuid.uuid4().hex
        col.node.bone_name = 'upperChest'
        col.shape_type = 'Sphere'
        col.shape.sphere.offset = (-0.003, 0.04, -0.105)
        col.shape.sphere.radius = 0.165
        hoodie_cg = sb1.collider_groups.add()
        hoodie_cg.uuid = uuid.uuid4().hex
        hoodie_cg.vrm_name = 'HoodieGuard'
        ref = hoodie_cg.colliders.add()
        ref.collider_uuid = col.uuid
        existing_cg['HoodieGuard'] = hoodie_cg
        print(f'[g4_upgrade] added HoodieGuard collider uuid={hoodie_cg.uuid}')

    back_skirt_uuids = [
        existing_cg[k].uuid
        for k in ('TorsoGuard', 'Skirt/legs', 'Skirt/wall/skirt_b', 'Skirt/wall/skirt_bl', 'Skirt/wall/skirt_br')
        if k in existing_cg
    ]

    for s in sb1.springs:
        lname = s.vrm_name.lower()
        if lname.startswith('hair_back_'):
            bound = {ref.collider_group_uuid for ref in s.collider_groups}
            if hoodie_cg.uuid not in bound:
                ref = s.collider_groups.add()
                ref.collider_group_uuid = hoodie_cg.uuid
                print(f'[g4_upgrade] bound HoodieGuard to spring={s.vrm_name}')
        elif lname == 'tail':
            while len(s.collider_groups) > 0:
                s.collider_groups.remove(0)
            for u in back_skirt_uuids:
                ref = s.collider_groups.add()
                ref.collider_group_uuid = u
            print(f'[g4_upgrade] bound {len(back_skirt_uuids)} back/torso collider groups to tail')


def split_eye_iris_and_cornea(rig) -> None:
    head = bpy.data.objects.get('Head')
    if head is None:
        raise RuntimeError('Head mesh missing')
    hm = head.data
    face_mat = bpy.data.materials.get('Neeko_Face_00_SKIN')
    if face_mat is None:
        raise RuntimeError('Neeko_Face_00_SKIN material missing')

    iris_mat = bpy.data.materials.get('Neeko_Eye_Iris')
    if iris_mat is None:
        iris_mat = face_mat.copy()
        iris_mat.name = 'Neeko_Eye_Iris'
        iris_mat.use_backface_culling = True
        copy_mtoon1_basics(face_mat, iris_mat)
        try:
            iris_m1 = iris_mat.vrm_addon_extension.mtoon1
            iris_m1.double_sided = False
            iris_m1.extensions.vrmc_materials_mtoon.outline_width_mode = 'none'
            iris_m1.extensions.vrmc_materials_mtoon.outline_width_factor = 0.0
        except Exception:
            pass

    if iris_mat.name not in [m.name for m in hm.materials if m]:
        hm.materials.append(iris_mat)
    iris_mat_idx = [i for i, m in enumerate(hm.materials) if m and m.name == iris_mat.name][0]

    # Identify exact v=86 eye.R / eye.L iris islands without touching vertices or Shape Keys
    vg_by_idx = {vg.index: vg.name for vg in head.vertex_groups}
    comps = connected_components_verts(hm)
    eye_iris_vsets = []
    for verts in comps:
        if len(verts) == 86:
            vgs = {vg_by_idx[g.group] for v in verts for g in hm.vertices[v].groups if g.weight > 0.5}
            if vgs & {'eye.R', 'eye.L'}:
                eye_iris_vsets.append((set(verts), 'eye.R' if 'eye.R' in vgs else 'eye.L'))

    if len(eye_iris_vsets) != 2:
        raise RuntimeError(f'Expected 2 iris islands (v=86), found {len(eye_iris_vsets)}')

    right_set = eye_iris_vsets[0][0] if eye_iris_vsets[0][1] == 'eye.R' else eye_iris_vsets[1][0]
    left_set = eye_iris_vsets[1][0] if eye_iris_vsets[0][1] == 'eye.R' else eye_iris_vsets[0][0]
    all_iris_verts = right_set | left_set
    reassigned = 0
    iris_polys_info = []
    for p in hm.polygons:
        if all(vi in all_iris_verts for vi in p.vertices):
            p.material_index = iris_mat_idx
            reassigned += 1
            side = 'eye.R' if p.vertices[0] in right_set else 'eye.L'
            iris_polys_info.append((p.index, side))
    hm.update()
    print(f'[g4_upgrade] assigned Neeko_Eye_Iris in-place on {reassigned} polys (shape_keys preserved={len(hm.shape_keys.key_blocks)})')

    # Create skinned Eye_Cornea dome (+0.00055m in world -Y) parented to rig
    existing_cornea = bpy.data.objects.get('Eye_Cornea')
    if existing_cornea:
        bpy.data.objects.remove(existing_cornea, do_unlink=True)

    cornea_mat = bpy.data.materials.get('Neeko_Eye_Cornea')
    if cornea_mat is None:
        cornea_mat = face_mat.copy()
        cornea_mat.name = 'Neeko_Eye_Cornea'
        cornea_mat.use_backface_culling = True
        cornea_mat.blend_method = 'BLEND'
        try:
            m1 = cornea_mat.vrm_addon_extension.mtoon1
            m1.enabled = True
            m1.alpha_mode = 'BLEND'
            m1.double_sided = False
            m1.pbr_metallic_roughness.base_color_factor = (1.0, 1.0, 1.0, 0.04)
            m1.pbr_metallic_roughness.base_color_texture.index.source = None
            m1.extensions.vrmc_materials_mtoon.transparent_with_z_write = False
            m1.extensions.vrmc_materials_mtoon.shade_color_factor = (1.0, 1.0, 1.0)
            m1.extensions.vrmc_materials_mtoon.shade_multiply_texture.index.source = None
            m1.extensions.vrmc_materials_mtoon.parametric_rim_color_factor = (0.0, 0.0, 0.0)
            m1.extensions.vrmc_materials_mtoon.outline_width_mode = 'none'
            m1.extensions.vrmc_materials_mtoon.outline_width_factor = 0.0
        except Exception as exc:
            print(f'[g4_upgrade] warning configuring Neeko_Eye_Cornea mtoon1: {exc}')

    bm = bmesh.new()
    uv_src = hm.uv_layers.active.data
    uv_lay = bm.loops.layers.uv.new('UVMap')
    v_map = {}
    mw_h = head.matrix_world
    fwd_offset_world = Vector((0.0, -0.00055, 0.0))

    for poly_idx, side in iris_polys_info:
        p = hm.polygons[poly_idx]
        face_verts = []
        for vi in p.vertices:
            if vi not in v_map:
                wpos = (mw_h @ hm.vertices[vi].co) + fwd_offset_world
                bv = bm.verts.new(wpos)
                v_map[vi] = (bv, side)
            face_verts.append(v_map[vi][0])
        try:
            bf = bm.faces.new(face_verts)
            for loop, li in zip(bf.loops, p.loop_indices):
                loop[uv_lay].uv = uv_src[li].uv
        except ValueError:
            pass

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()
    cornea_vg_assignments = [(bv.index, side) for bv, side in v_map.values()]
    cornea_mesh = bpy.data.meshes.new('Eye_Cornea_Mesh')
    bm.to_mesh(cornea_mesh)
    bm.free()
    cornea_mesh.materials.append(cornea_mat)

    cornea_obj = bpy.data.objects.new('Eye_Cornea', cornea_mesh)
    for col in head.users_collection:
        col.objects.link(cornea_obj)
    cornea_obj.parent = rig
    cornea_obj.matrix_parent_inverse = rig.matrix_world.inverted()
    arm_mod = cornea_obj.modifiers.new(name='Armature', type='ARMATURE')
    arm_mod.object = rig

    vg_l = cornea_obj.vertex_groups.new(name='eye.L')
    vg_r = cornea_obj.vertex_groups.new(name='eye.R')
    for v_idx, side in cornea_vg_assignments:
        if side == 'eye.L':
            vg_l.add([v_idx], 1.0, 'REPLACE')
        else:
            vg_r.add([v_idx], 1.0, 'REPLACE')

    print(f'[g4_upgrade] created Eye_Cornea object verts={len(cornea_mesh.vertices)} polys={len(cornea_mesh.polygons)}')


def split_hair_bangs() -> None:
    hair = bpy.data.objects.get('Hair')
    if hair is None:
        raise RuntimeError('Hair mesh missing')
    hm = hair.data
    hair_mat = bpy.data.materials.get('Neeko_Hair_00_HAIR')
    if hair_mat is None:
        raise RuntimeError('Neeko_Hair_00_HAIR missing')

    bang_mat = bpy.data.materials.get('Neeko_Hair_Bangs')
    if bang_mat is None:
        bang_mat = hair_mat.copy()
        bang_mat.name = 'Neeko_Hair_Bangs'
        copy_mtoon1_basics(hair_mat, bang_mat)

    if bang_mat.name not in [m.name for m in hm.materials if m]:
        hm.materials.append(bang_mat)
    bang_idx = [i for i, m in enumerate(hm.materials) if m and m.name == bang_mat.name][0]

    mw = hair.matrix_world
    reassigned = 0
    for p in hm.polygons:
        if hm.materials[p.material_index] and hm.materials[p.material_index].name == 'Neeko_Hair_00_HAIR':
            wc = mw @ p.center
            if wc.y < -0.125 and wc.z > 1.430 and abs(wc.x) < 0.115:
                p.material_index = bang_idx
                reassigned += 1
    hm.update()
    print(f'[g4_upgrade] assigned Neeko_Hair_Bangs in-place on {reassigned}/{len(hm.polygons)} hair polys')


def _smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(1e-6, edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def bake_raw_face_shadow_mask(out_npy: Path) -> None:
    """
    Rasterizes Head's Neeko_Face_00_SKIN UV triangles onto 512x512 float32 [H, W, 3]:
      ch0 (R): ShadowProtection [0..1] (high around eye sockets/nose/lip to keep clean)
      ch1 (G): ForeheadBangShadow [0..1] (raycast bangs occlusion + smooth hairline band)
      ch2 (B): Coverage mask [0 or 1] for UV dilation
    Stored in PNG row orientation (py=0 is TOP of PNG, corresponding to glTF uv.v = 0).
    """
    head = bpy.data.objects['Head']
    hair = bpy.data.objects['Hair']
    hm = head.data
    mw_h = head.matrix_world
    uv_layer = hm.uv_layers.active.data

    # Build Hair BVH in world space for BangShadow occlusion raycast
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bm_hair = bmesh.new()
    bm_hair.from_mesh(hair.data)
    bm_hair.transform(hair.matrix_world)
    hair_bvh = BVHTree.FromBMesh(bm_hair)

    # Precompute per-vertex world pos, shadow protection (R), and bang ray occlusion (G)
    vert_w = [mw_h @ v.co for v in hm.vertices]
    ray_dirs = [
        Vector((0.0, -0.34, 0.94)).normalized(),
        Vector((-0.14, -0.32, 0.937)).normalized(),
        Vector((0.14, -0.32, 0.937)).normalized(),
    ]

    vert_r = np.zeros(len(hm.vertices), dtype=np.float32)
    vert_g = np.zeros(len(hm.vertices), dtype=np.float32)
    for idx, w in enumerate(vert_w):
        # Eye socket & nose/lip shadow protection (only front face)
        r_val = 0.0
        if w.y < -0.115:
            # Eye sockets
            if 1.458 <= w.z <= 1.500 and 0.015 <= abs(w.x) <= 0.068:
                dx = (abs(w.x) - 0.041) / 0.026
                dz = (w.z - 1.480) / 0.020
                d2 = dx * dx + dz * dz
                r_val = max(r_val, float(np.exp(-d2 * 1.4)) * 0.80)
            # Nose bridge & mouth corner crease protection
            if 1.425 <= w.z <= 1.472 and abs(w.x) < 0.026:
                dx = abs(w.x) / 0.024
                dz = (w.z - 1.448) / 0.024
                d2 = dx * dx + dz * dz
                r_val = max(r_val, float(np.exp(-d2 * 1.6)) * 0.55)
        vert_r[idx] = r_val

        # Forehead bang occlusion raycast
        g_val = 0.0
        if w.y < -0.105 and w.z > 1.485 and abs(w.x) < 0.095:
            hits = 0
            for rd in ray_dirs:
                origin = w + rd * 0.002
                loc, _norm, _fidx, dist = hair_bvh.ray_cast(origin, rd, 0.25)
                if loc is not None and dist < 0.22:
                    hits += 1
            occ = hits / len(ray_dirs)
            # Blend subtle geometric hairline falloff so forehead crown has soft cast even between strands
            band = float(np.clip((w.z - 1.490) / 0.060, 0.0, 1.0))
            g_val = max(occ * 0.90, band * 0.55)
            # Taper smoothly above mid-brow
            brow_fade = float(np.clip((w.z - 1.484) / 0.024, 0.0, 1.0))
            g_val *= brow_fade
        vert_g[idx] = g_val

    bm_hair.free()

    W = H = 512
    buf = np.zeros((H, W, 3), dtype=np.float32)

    # Triangulate polygons assigned to Neeko_Face_00_SKIN and rasterize UV barycentrically
    for p in hm.polygons:
        m = hm.materials[p.material_index] if p.material_index < len(hm.materials) else None
        if not m or m.name != 'Neeko_Face_00_SKIN':
            continue
        vids = list(p.vertices)
        lids = list(p.loop_indices)
        if len(vids) < 3:
            continue
        for t in range(1, len(vids) - 1):
            i0, i1, i2 = vids[0], vids[t], vids[t + 1]
            uv0 = uv_layer[lids[0]].uv
            uv1 = uv_layer[lids[t]].uv
            uv2 = uv_layer[lids[t + 1]].uv

            # PNG pixel space: x = u * W, y = (1 - v) * H
            p0 = np.array([uv0.x * (W - 1), (1.0 - uv0.y) * (H - 1)], dtype=np.float32)
            p1 = np.array([uv1.x * (W - 1), (1.0 - uv1.y) * (H - 1)], dtype=np.float32)
            p2 = np.array([uv2.x * (W - 1), (1.0 - uv2.y) * (H - 1)], dtype=np.float32)

            minx = max(0, int(np.floor(min(p0[0], p1[0], p2[0]))))
            maxx = min(W - 1, int(np.ceil(max(p0[0], p1[0], p2[0]))))
            miny = max(0, int(np.floor(min(p0[1], p1[1], p2[1]))))
            maxy = min(H - 1, int(np.ceil(max(p0[1], p1[1], p2[1]))))
            if maxx < minx or maxy < miny:
                continue

            denom = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1])
            if abs(denom) < 1e-8:
                continue

            xs = np.arange(minx, maxx + 1, dtype=np.float32) + 0.5
            ys = np.arange(miny, maxy + 1, dtype=np.float32) + 0.5
            gx, gy = np.meshgrid(xs, ys)

            w0 = ((p1[1] - p2[1]) * (gx - p2[0]) + (p2[0] - p1[0]) * (gy - p2[1])) / denom
            w1 = ((p2[1] - p0[1]) * (gx - p2[0]) + (p0[0] - p2[0]) * (gy - p2[1])) / denom
            w2 = 1.0 - w0 - w1
            inside = (w0 >= -1e-3) & (w1 >= -1e-3) & (w2 >= -1e-3)
            if not np.any(inside):
                continue

            val_r = w0 * vert_r[i0] + w1 * vert_r[i1] + w2 * vert_r[i2]
            val_g = w0 * vert_g[i0] + w1 * vert_g[i1] + w2 * vert_g[i2]
            sub = buf[miny : maxy + 1, minx : maxx + 1]
            sub[inside, 0] = val_r[inside]
            sub[inside, 1] = val_g[inside]
            sub[inside, 2] = 1.0

    out_npy.parent.mkdir(parents=True, exist_ok=True)
    np.save(str(out_npy), buf)
    print(f'[g4_upgrade] baked raw face shadow mask {buf.shape} covered_px={int(np.sum(buf[..., 2] > 0.5))} -> {out_npy}')


def main() -> int:
    argv = sys.argv[sys.argv.index('--') + 1 :] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--vrm-out', required=True)
    ap.add_argument('--mask-npy-out', required=True)
    args = ap.parse_args(argv)

    rig = bpy.data.objects.get('CharaKit_Weights_2fbfeb71_Rig')
    if rig is None:
        raise RuntimeError('CharaKit_Weights_2fbfeb71_Rig armature missing')

    fix_cuff_ribbons_and_tail(rig)
    upgrade_spring_colliders(rig)
    split_eye_iris_and_cornea(rig)
    split_hair_bangs()
    bpy.context.view_layer.update()

    bake_raw_face_shadow_mask(Path(args.mask_npy_out))

    vrm_out = Path(args.vrm_out)
    vrm_out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.vrm(
        filepath=str(vrm_out),
        check_existing=False,
        export_invisibles=False,
        export_only_selections=False,
        armature_object_name=rig.name,
        ignore_warning=True,
    )
    print(f'[g4_upgrade] exported VRM -> {vrm_out} ({vrm_out.stat().st_size} B)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
