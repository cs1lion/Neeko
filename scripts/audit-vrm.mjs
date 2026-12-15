#!/usr/bin/env node
/**
 * Read-only VRM / GLB structure auditor (G1 asset provenance + editability evidence).
 *
 * Usage:
 *   node scripts/audit-vrm.mjs <file.vrm> [<file2.vrm> ...] [--json <out.json>]
 *        [--extract <dir>] [--compare <dir> ...]
 *
 * Never writes to the input files. Parses GLB JSON+BIN chunks directly (no external deps).
 * Handles VRM 1.0 (VRMC_vrm / VRMVC_materials_mtoon) and VRM 0.x (VRM / VRM_materials).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseArgs(argv) {
  const files = [];
  const compareDirs = [];
  let jsonOut = null;
  let extractDir = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      for (const rest of argv.slice(i + 1)) files.push(path.resolve(rest));
      break;
    }
    if (!a.startsWith('--')) {
      files.push(path.resolve(a));
      continue;
    }
    const eq = a.indexOf('=');
    const flag = eq >= 0 ? a.slice(0, eq) : a;
    let value = eq >= 0 ? a.slice(eq + 1) : undefined;
    const takeValue = () => {
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`Missing value for ${flag}`);
        }
        value = next;
        i++;
      }
      if (value === '') throw new Error(`Empty value for ${flag}`);
      return value;
    };
    if (flag === '--json') jsonOut = path.resolve(takeValue());
    else if (flag === '--extract') extractDir = path.resolve(takeValue());
    else if (flag === '--compare') compareDirs.push(path.resolve(takeValue()));
    else throw new Error(`Unknown option: ${flag}`);
  }
  return { files, jsonOut, extractDir, compareDirs };
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20) throw new Error('File too small to be GLB');
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLength = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC) throw new Error(`Invalid GLB magic 0x${magic.toString(16)}`);
  let offset = 12;
  let json = null;
  let jsonChunkBytes = 0;
  let bin = null;
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + chunkLen > buf.length) throw new Error('Truncated GLB chunk');
    const data = buf.subarray(start, start + chunkLen);
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(data.toString('utf8'));
      jsonChunkBytes = chunkLen;
    } else if (chunkType === CHUNK_BIN) bin = data;
    offset = start + chunkLen;
  }
  if (!json) throw new Error('Missing JSON chunk');
  return { buf, version, declaredLength, json, jsonChunkBytes, bin };
}

function imageInfo(bytes, mimeType) {
  if (!bytes || bytes.length === 0) return { format: 'empty' };
  // PNG (signature + IHDR width/height at bytes 16..23 requires at least 24 bytes)
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (bytes.length < 24) return { format: 'png', width: null, height: null };
    return { format: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG: walk markers, skipping fill bytes and standalone (length-less) markers.
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 1 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      while (i + 1 < bytes.length && bytes[i + 1] === 0xff) i++;
      if (i + 1 >= bytes.length) break;
      const marker = bytes[i + 1];
      // Standalone markers: SOI/EOI/TEM/RST0..7 have no length field.
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (i + 4 > bytes.length) break;
      const segLen = bytes.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (i + 9 > bytes.length) break;
        return { format: 'jpeg', height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      if (segLen < 2) break;
      i += 2 + segLen;
    }
    return { format: 'jpeg', width: null, height: null };
  }
  // KTX2 (identifier 12 bytes + header fields; width/height/vkFormat require >= 28 bytes)
  if (bytes.length >= 4 && bytes[0] === 0xab && bytes[1] === 0x4b && bytes[2] === 0x54 && bytes[3] === 0x58) {
    if (bytes.length < 28) return { format: 'ktx2', width: null, height: null };
    const info = {
      format: 'ktx2',
      width: bytes.readUInt32LE(20),
      height: bytes.readUInt32LE(24),
      vkFormat: bytes.readUInt32LE(12),
    };
    if (bytes.length >= 48) {
      info.levelCount = bytes.readUInt32LE(40);
      info.supercompressionScheme = bytes.readUInt32LE(44);
    }
    return info;
  }
  // WebP (RIFF....WEBP)
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return {
        format: 'webp',
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
      };
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return {
        format: 'webp',
        width: bytes.readUInt16LE(26) & 0x3fff,
        height: bytes.readUInt16LE(28) & 0x3fff,
      };
    }
    return { format: 'webp', width: null, height: null };
  }
  return { format: mimeType || 'unknown' };
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** Relative to the current working directory so JSON evidence never embeds machine-local absolute paths. */
function toPortablePath(filePath) {
  const rel = path.relative(process.cwd(), filePath).split(path.sep).join('/');
  return rel || path.basename(filePath);
}

// VRM 1.0 / 0.x required humanoid bones (15).
const REQUIRED_HUMANOID_BONES = [
  'hips', 'spine', 'head',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
];

function hashDir(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        walk(p);
      } else if (/\.(png|jpe?g|ktx2|webp)$/i.test(ent.name)) {
        try {
          const b = fs.readFileSync(p);
          const h = sha256(b);
          if (!map.has(h)) map.set(h, []);
          map.get(h).push(p);
        } catch {
          /* ignore unreadable */
        }
      }
    }
  };
  walk(dir);
  return map;
}

function vrmaMaterialInfo(ext, mat) {
  const mtoon = ext?.VRMC_materials_mtoon;
  const vrm0 = ext?.VRM;
  const out = {};
  if (mtoon) {
    out.specVersion = mtoon.specVersion;
    out.transparentWithZWrite = !!mtoon.transparentWithZWrite;
    out.renderQueueOffset = mtoon.renderQueueOffsetNumber ?? 0;
    out.shadeColorFactor = mtoon.shadeColorFactor;
    out.shadeMultiplyTexture = mtoon.shadeMultiplyTexture?.index ?? null;
    out.shadingShiftFactor = mtoon.shadingShiftFactor ?? 0;
    out.shadingShiftTexture = mtoon.shadingShiftTexture
      ? { index: mtoon.shadingShiftTexture.index, scale: mtoon.shadingShiftTexture.scale ?? 1 }
      : null;
    out.shadingToonyFactor = mtoon.shadingToonyFactor ?? 0.9;
    out.giEqualizationFactor = mtoon.giEqualizationFactor ?? 0.9;
    out.matcapFactor = mtoon.matcapFactor;
    out.matcapTexture = mtoon.matcapTexture?.index ?? null;
    out.rimColorFactor = mtoon.parametricRimColorFactor;
    out.rimFresnelPower = mtoon.parametricRimFresnelPowerFactor;
    out.rimLift = mtoon.parametricRimLiftFactor;
    out.rimLightingMixFactor = mtoon.rimLightingMixFactor;
    out.outlineWidthMode = mtoon.outlineWidthMode ?? 'none';
    out.outlineWidthFactor = mtoon.outlineWidthFactor ?? 0;
    out.outlineColorFactor = mtoon.outlineColorFactor;
    out.outlineLightingMixFactor = mtoon.outlineLightingMixFactor;
    out.uvAnimationMaskPresent = !!mtoon.uvAnimationMaskTexture;
  }
  if (vrm0) {
    out.vrm0Shader = vrm0.shader;
    out.vrm0RenderQueue = vrm0.renderQueue;
    out.vrm0FloatProperties = vrm0.floatProperties;
    out.vrm0VectorProperties = vrm0.vectorProperties;
    out.vrm0TextureProperties = vrm0.textureProperties;
    out.vrm0KeywordMap = vrm0.keywordMap;
  }
  return out;
}

function auditOne(filePath, ctx) {
  const { buf, version, declaredLength, json, jsonChunkBytes, bin } = readGlb(filePath);
  const g = json;
  const accessors = g.accessors ?? [];
  const bufferViews = g.bufferViews ?? [];
  const images = g.images ?? [];
  const textures = g.textures ?? [];
  const materials = g.materials ?? [];
  const meshes = g.meshes ?? [];
  const nodes = g.nodes ?? [];
  const skins = g.skins ?? [];
  const extUsed = g.extensionsUsed ?? [];
  const extReq = g.extensionsRequired ?? [];

  const vrm1 = g.extensions?.VRMC_vrm;
  const vrm0 = g.extensions?.VRM;
  const specVersion = vrm1 ? `VRM 1.0 (VRMC_vrm ${vrm1.specVersion ?? '?'})` : vrm0 ? `VRM 0.x (${vrm0.exporterVersion ?? '?'})` : 'not VRM';

  // ---- images / textures ----
  const imageReports = [];
  let embeddedImageBytes = 0;
  // Upper-bound estimate: raw RGBA8 + full mip chain (4 bytes / texel * 4/3).
  // It intentionally ignores JPEG/KTX2 compression; see totals.vramEstimateModel.
  let estimatedVramBytes = 0;
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    let bytes = null;
    let source = 'uri';
    if (img.bufferView !== undefined) {
      const bv = bufferViews[img.bufferView];
      bytes = bin ? bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength) : null;
      source = 'embedded';
    } else if (img.uri && img.uri.startsWith('data:')) {
      const b64 = img.uri.slice(img.uri.indexOf(',') + 1);
      bytes = Buffer.from(b64, 'base64');
      source = 'data-uri';
    } else if (img.uri) {
      source = 'external';
    }
    const info = imageInfo(bytes, img.mimeType);
    const format = source === 'external' ? 'external' : info.format;
    const w = info.width ?? 0;
    const h = info.height ?? 0;
    const vram = w && h ? Math.round(w * h * 4 * (4 / 3)) : 0;
    const byteLength = bytes?.length ?? 0;
    embeddedImageBytes += byteLength;
    estimatedVramBytes += vram;
    const hash = bytes ? sha256(bytes) : null;
    let matches = [];
    if (hash && ctx?.hashMap) matches = (ctx.hashMap.get(hash) ?? []).map(toPortablePath);
    const report = {
      index: i,
      name: img.name ?? `image_${i}`,
      source,
      uri: source === 'external' ? img.uri ?? null : null,
      mimeType: img.mimeType ?? null,
      format,
      width: info.width ?? null,
      height: info.height ?? null,
      vkFormat: info.vkFormat ?? null,
      supercompressionScheme: info.supercompressionScheme ?? null,
      byteLength,
      bitsPerTexel: w && h ? Number(((byteLength * 8) / (w * h)).toFixed(2)) : null,
      estimatedVramBytes: vram,
      sha256: hash,
      matchesLocalFiles: matches,
    };
    imageReports.push(report);
    if (ctx?.extractDir && bytes) {
      fs.mkdirSync(ctx.extractDir, { recursive: true });
      const ext = format === 'png' ? 'png' : format === 'jpeg' ? 'jpg' : format === 'ktx2' ? 'ktx2' : format === 'webp' ? 'webp' : 'bin';
      const safeName = `${String(i).padStart(2, '0')}_${(img.name ?? 'image').replace(/[^\w.-]+/g, '_')}.${ext}`;
      fs.writeFileSync(path.join(ctx.extractDir, safeName), bytes);
    }
  }

  const textureReports = textures.map((t, i) => {
    // KHR_texture_basisu moves the image reference into the texture extension.
    const sourceIdx = t.source ?? t.extensions?.KHR_texture_basisu?.source ?? null;
    return {
      index: i,
      name: t.name ?? `texture_${i}`,
      sourceImage: sourceIdx,
      basisu: t.extensions?.KHR_texture_basisu !== undefined,
      sampler: t.sampler ?? null,
      imageName: sourceIdx !== null ? imageReports[sourceIdx]?.name ?? null : null,
    };
  });

  // ---- materials ----
  const materialReports = materials.map((m, i) => {
    const mtoon = vrmaMaterialInfo(m.extensions, m);
    const textureSlots = {};
    const pbr = m.pbrMetallicRoughness ?? {};
    if (pbr.baseColorTexture) textureSlots.baseColor = pbr.baseColorTexture.index;
    if (pbr.metallicRoughnessTexture) textureSlots.metallicRoughness = pbr.metallicRoughnessTexture.index;
    if (m.normalTexture) textureSlots.normal = m.normalTexture.index;
    if (m.occlusionTexture) textureSlots.occlusion = m.occlusionTexture.index;
    if (m.emissiveTexture) textureSlots.emissive = m.emissiveTexture.index;
    const tn = (idx) => (idx === null || idx === undefined ? null : textureReports[idx]?.imageName ?? `texture#${idx}`);
    const namedSlots = {};
    for (const [k, v] of Object.entries(textureSlots)) namedSlots[k] = tn(v);
    const mtoonNamed = {};
    for (const key of ['shadeMultiplyTexture', 'matcapTexture']) {
      if (mtoon[key] !== null && mtoon[key] !== undefined) mtoonNamed[key] = tn(mtoon[key]);
    }
    if (mtoon.shadingShiftTexture) mtoonNamed.shadingShiftTexture = tn(mtoon.shadingShiftTexture.index);
    return {
      index: i,
      name: m.name ?? `material_${i}`,
      alphaMode: m.alphaMode ?? 'OPAQUE',
      alphaCutoff: m.alphaCutoff ?? null,
      doubleSided: !!m.doubleSided,
      pbrMetallicRoughness: {
        baseColorFactor: pbr.baseColorFactor ?? null,
        metallicFactor: pbr.metallicFactor ?? 1,
        roughnessFactor: pbr.roughnessFactor ?? 1,
      },
      emissiveFactor: m.emissiveFactor ?? [0, 0, 0],
      textureSlots: namedSlots,
      mtoonSlots: mtoonNamed,
      mtoon,
    };
  });

  // ---- meshes / primitives / morph targets ----
  const attributeUsage = {};
  const meshReports = [];
  let totalTriangles = 0;
  let totalVertices = 0;
  let morphTargetTotal = 0;
  let primitiveCount = 0;
  const morphTargetNameSet = new Set();
  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi];
    let meshTris = 0;
    let meshVerts = 0;
    let meshMorphs = 0;
    const primReports = [];
    for (const prim of mesh.primitives ?? []) {
      primitiveCount++;
      const attrs = prim.attributes ?? {};
      for (const key of Object.keys(attrs)) attributeUsage[key] = (attributeUsage[key] ?? 0) + 1;
      const pos = accessors[attrs.POSITION];
      const verts = pos?.count ?? 0;
      let tris = 0;
      if (prim.indices !== undefined) tris = Math.floor((accessors[prim.indices]?.count ?? 0) / 3);
      else tris = Math.floor(verts / 3);
      meshTris += tris;
      meshVerts += verts;
      const targets = prim.targets ?? [];
      meshMorphs = Math.max(meshMorphs, targets.length);
      morphTargetTotal += targets.length;
      primReports.push({
        mode: prim.mode ?? 4,
        material: prim.material !== undefined ? materialReports[prim.material]?.name : null,
        attributes: Object.keys(attrs),
        vertices: verts,
        triangles: tris,
        morphTargets: targets.length,
        bounds: pos ? { min: pos.min, max: pos.max } : null,
      });
    }
    totalTriangles += meshTris;
    totalVertices += meshVerts;
    const targetNames = mesh.extras?.targetNames ?? [];
    for (const name of targetNames) morphTargetNameSet.add(name);
    meshReports.push({
      index: mi,
      name: mesh.name ?? `mesh_${mi}`,
      primitives: primReports,
      vertices: meshVerts,
      triangles: meshTris,
      morphTargets: meshMorphs,
      targetNamesCount: targetNames.length,
      targetNamesSample: targetNames.slice(0, 12),
    });
  }

  // ---- nodes using meshes ----
  const meshNodes = nodes
    .map((n, i) => ({ i, name: n.name ?? `node_${i}`, mesh: n.mesh, skin: n.skin }))
    .filter((n) => n.mesh !== undefined);

  // ---- skins / humanoid / expressions / spring ----
  let humanBones = {};
  if (vrm1?.humanoid?.humanBones) {
    for (const [k, v] of Object.entries(vrm1.humanoid.humanBones)) {
      if (v && typeof v.node === 'number') humanBones[k] = nodes[v.node]?.name ?? `node#${v.node}`;
    }
  } else if (vrm0?.humanoid?.humanBones) {
    for (const hb of vrm0.humanoid.humanBones) humanBones[hb.bone] = nodes[hb.node]?.name ?? `node#${hb.node}`;
  }

  let expressions = { presets: [], custom: [] };
  if (vrm1?.expressions) {
    expressions.presets = Object.keys(vrm1.expressions.preset ?? {});
    expressions.custom = Object.keys(vrm1.expressions.custom ?? {});
  } else if (vrm0?.blendShapeMaster?.blendShapeGroups) {
    for (const group of vrm0.blendShapeMaster.blendShapeGroups) {
      if (group.presetName && group.presetName !== 'unknown') expressions.presets.push(group.presetName);
      else expressions.custom.push(group.name);
    }
  }

  const morphTargetNames = Array.from(morphTargetNameSet);
  const missingHumanBones = REQUIRED_HUMANOID_BONES.filter((bone) => !(bone in humanBones));

  let spring = null;
  const springBone1 = g.extensions?.VRMC_springBone;
  if (springBone1) {
    const springs = springBone1.springs ?? [];
    spring = {
      springs: springs.length,
      joints: springs.reduce((s, sp) => s + (sp.joints?.length ?? 0), 0),
      colliders: (springBone1.colliders ?? []).length,
      colliderGroups: (springBone1.colliderGroups ?? []).length,
    };
  } else if (vrm0?.secondaryAnimation) {
    const groups = vrm0.secondaryAnimation.boneGroups ?? [];
    const colliderGroups = vrm0.secondaryAnimation.colliderGroups ?? [];
    spring = {
      springs: groups.length,
      joints: groups.reduce((s, sp) => s + (sp.bones?.length ?? 0), 0),
      colliders: colliderGroups.reduce((s, cg) => s + (cg.colliders?.length ?? 0), 0),
      colliderGroups: colliderGroups.length,
    };
  }

  const rawAuthors = vrm0?.meta?.author;
  const vrm0Authors = rawAuthors === undefined ? [] : Array.isArray(rawAuthors) ? rawAuthors : [rawAuthors];
  const vrm1Meta = vrm1?.meta;
  const meta = vrm1Meta
    ? {
        name: vrm1Meta.name,
        version: vrm1Meta.version,
        authors: vrm1Meta.authors,
        copyrightInformation: vrm1Meta.copyrightInformation,
        contactInformation: vrm1Meta.contactInformation,
        reference: vrm1Meta.reference,
        licenseUrl: vrm1Meta.licenseUrl,
        thumbnailImage: vrm1Meta.thumbnailImage ?? null,
        avatarPermission: vrm1Meta.avatarPermission ?? null,
        // Normalized alias matching the VRM 0.x field name; raw VRM 1.0 uses avatarPermission.
        allowedUserName: vrm1Meta.avatarPermission,
        allowExcessivelyViolentUsage: vrm1Meta.allowExcessivelyViolentUsage ?? null,
        allowExcessivelySexualUsage: vrm1Meta.allowExcessivelySexualUsage ?? null,
        commercialUsage: vrm1Meta.commercialUsage,
        allowRedistribution: vrm1Meta.allowRedistribution ?? null,
        modification: vrm1Meta.modification,
        allowPoliticalOrReligiousUsage: vrm1Meta.allowPoliticalOrReligiousUsage ?? null,
        allowAntisocialOrHateUsage: vrm1Meta.allowAntisocialOrHateUsage ?? null,
        creditNotation: vrm1Meta.creditNotation ?? null,
      }
    : vrm0?.meta
      ? {
          title: vrm0.meta.title,
          version: vrm0.meta.version,
          authors: vrm0Authors,
          contactInformation: vrm0.meta.contactInformation,
          reference: vrm0.meta.reference,
          thumbnailImage: vrm0.meta.texture ?? null,
          allowedUserName: vrm0.meta.allowedUserName,
          commercialUssageName: vrm0.meta.commercialUssageName,
          violentUssageName: vrm0.meta.violentUssageName,
          sexualUssageName: vrm0.meta.sexualUssageName,
          licenseName: vrm0.meta.licenseName,
          otherLicenseUrl: vrm0.meta.otherLicenseUrl,
        }
      : null;

  const vrm0LookAt = vrm0?.firstPerson
    ? {
        type: vrm0.firstPerson.lookAtTypeName ?? 'unknown',
        source: 'VRM0.firstPerson',
        rangeMapHorizontalInner: vrm0.firstPerson.lookAtHorizontalInner
          ? { inputMaxValue: vrm0.firstPerson.lookAtHorizontalInner.xRange, outputScale: vrm0.firstPerson.lookAtHorizontalInner.yRange }
          : null,
        rangeMapHorizontalOuter: vrm0.firstPerson.lookAtHorizontalOuter
          ? { inputMaxValue: vrm0.firstPerson.lookAtHorizontalOuter.xRange, outputScale: vrm0.firstPerson.lookAtHorizontalOuter.yRange }
          : null,
        rangeMapVerticalDown: vrm0.firstPerson.lookAtVerticalDown
          ? { inputMaxValue: vrm0.firstPerson.lookAtVerticalDown.xRange, outputScale: vrm0.firstPerson.lookAtVerticalDown.yRange }
          : null,
        rangeMapVerticalUp: vrm0.firstPerson.lookAtVerticalUp
          ? { inputMaxValue: vrm0.firstPerson.lookAtVerticalUp.xRange, outputScale: vrm0.firstPerson.lookAtVerticalUp.yRange }
          : null,
      }
    : null;

  const materialSummary = {
    total: materials.length,
    mtoon: materialReports.filter((m) => m.mtoon?.specVersion || m.mtoon?.vrm0Shader).length,
    withOutline: materialReports.filter((m) => m.mtoon?.outlineWidthMode && m.mtoon.outlineWidthMode !== 'none').length,
    doubleSided: materialReports.filter((m) => m.doubleSided).length,
    alphaModes: materialReports.reduce((acc, m) => {
      acc[m.alphaMode] = (acc[m.alphaMode] ?? 0) + 1;
      return acc;
    }, {}),
  };

  return {
    file: toPortablePath(filePath),
    fileName: path.basename(filePath),
    fileSizeBytes: buf.length,
    fileSizeMB: Number((buf.length / (1024 * 1024)).toFixed(2)),
    fileSizeMiB: Number((buf.length / (1024 * 1024)).toFixed(2)),
    sha256: sha256(buf),
    glb: { version, declaredLength, jsonChunkBytes, binChunkBytes: bin?.length ?? 0, trailingBytes: buf.length - declaredLength },
    asset: g.asset ?? null,
    specVersion,
    extensionsUsed: extUsed,
    extensionsRequired: extReq,
    counts: {
      scenes: (g.scenes ?? []).length,
      nodes: nodes.length,
      meshes: meshes.length,
      primitives: primitiveCount,
      meshNodes: meshNodes.length,
      skins: skins.length,
      joints: skins.reduce((s, sk) => s + (sk.joints?.length ?? 0), 0),
      materials: materials.length,
      textures: textures.length,
      images: images.length,
      samplers: (g.samplers ?? []).length,
      animations: (g.animations ?? []).length,
      accessors: accessors.length,
      bufferViews: bufferViews.length,
      humanBones: Object.keys(humanBones).length,
    },
    totals: {
      triangles: totalTriangles,
      vertices: totalVertices,
      morphTargetsAcrossPrimitives: morphTargetTotal,
      uniqueMorphTargetNames: morphTargetNames.length,
      morphTargetNames,
      embeddedImageBytes,
      estimatedVramBytes,
      estimatedVramMB: Number((estimatedVramBytes / (1024 * 1024)).toFixed(2)),
      vramEstimateModel: 'raw RGBA8 + full mip chain upper bound (4 B/texel * 4/3, ignores JPEG/KTX2 compression)',
    },
    attributeUsage,
    materialSummary,
    meta,
    vrm: {
      humanBones,
      missingHumanBones,
      expressionsCount: { presets: expressions.presets.length, custom: expressions.custom.length, total: expressions.presets.length + expressions.custom.length },
      expressions,
      spring,
      firstPerson: vrm1?.firstPerson ?? vrm0?.firstPerson ?? null,
      lookAt: vrm1?.lookAt
        ? {
            type: vrm1.lookAt.type,
            rangeMapHorizontalInner: vrm1.lookAt.rangeMapHorizontalInner,
            rangeMapHorizontalOuter: vrm1.lookAt.rangeMapHorizontalOuter,
            rangeMapVerticalDown: vrm1.lookAt.rangeMapVerticalDown,
            rangeMapVerticalUp: vrm1.lookAt.rangeMapVerticalUp,
          }
        : vrm0LookAt,
    },
    samplers: g.samplers ?? [],
    images: imageReports,
    textures: textureReports,
    materials: materialReports,
    meshes: meshReports,
    meshNodes,
    nodes: nodes.map((n, i) => ({ i, name: n.name ?? `node_${i}`, mesh: n.mesh, skin: n.skin, children: n.children?.length ?? 0 })),
  };
}

function printSummary(r) {
  const lines = [];
  lines.push(`\n================ ${r.fileName} ================`);
  lines.push(`path: ${r.file}`);
  lines.push(`size: ${r.fileSizeBytes} bytes (${r.fileSizeMiB} MiB)  sha256: ${r.sha256.slice(0, 16)}…`);
  lines.push(`spec: ${r.specVersion}  generator: ${r.asset?.generator ?? '?'}  glTF: ${r.asset?.version ?? '?'}`);
  lines.push(`extensionsUsed: ${r.extensionsUsed.join(', ') || '(none)'}`);
  lines.push(`extensionsRequired: ${r.extensionsRequired.join(', ') || '(none)'}`);
  lines.push(`meta: ${JSON.stringify(r.meta)}`);
  lines.push(`counts: ${JSON.stringify(r.counts)}`);
  lines.push(`totals: ${JSON.stringify(r.totals)}`);
  lines.push(`attributes: ${JSON.stringify(r.attributeUsage)}`);
  lines.push(`materials: ${JSON.stringify(r.materialSummary)}`);
  lines.push(`expressions: presets=${r.vrm.expressions.presets.length} custom=${r.vrm.expressions.custom.length}`);
  lines.push(`spring: ${JSON.stringify(r.vrm.spring)}`);
  lines.push('--- images ---');
  for (const im of r.images) {
    const match = im.matchesLocalFiles.length ? ` MATCH=${im.matchesLocalFiles.map((p) => path.basename(p)).join('|')}` : '';
    lines.push(`  [${String(im.index).padStart(2)}] ${im.name} ${im.format} ${im.width ?? '?'}x${im.height ?? '?'} ${im.byteLength}B (${im.bitsPerTexel ?? '?'} bpp)${match}`);
  }
  lines.push('--- meshes ---');
  for (const m of r.meshes) {
    const mats = m.primitives.map((p) => p.material).join(', ');
    lines.push(`  [${String(m.index).padStart(2)}] ${m.name}: verts=${m.vertices} tris=${m.triangles} prims=${m.primitives.length} morphTargets=${m.morphTargets} attrs=${[...new Set(m.primitives.flatMap((p) => p.attributes))].join('/')} mats=[${mats}]`);
  }
  lines.push('--- materials ---');
  for (const m of r.materials) {
    const mt = m.mtoon;
    const rimOn = Array.isArray(mt.rimColorFactor)
      ? mt.rimColorFactor.some((v) => typeof v === 'number' && v > 0)
      : false;
    lines.push(
      `  [${String(m.index).padStart(2)}] ${m.name} | ${m.alphaMode}${m.alphaCutoff !== null ? '(' + m.alphaCutoff + ')' : ''} ${m.doubleSided ? '2S' : '1S'} | outline=${mt.outlineWidthMode ?? '-'}:${mt.outlineWidthFactor ?? '-'} | shift=${mt.shadingShiftFactor ?? '-'} toony=${mt.shadingToonyFactor ?? '-'} gi=${mt.giEqualizationFactor ?? '-'} | rim=${rimOn ? 'y' : 'n'} matcap=${mt.matcapTexture !== undefined && mt.matcapTexture !== null ? 'y' : 'n'} | tex=${JSON.stringify(m.textureSlots)}${Object.keys(m.mtoonSlots).length ? ' mtoonTex=' + JSON.stringify(m.mtoonSlots) : ''}`,
    );
  }
  return lines.join('\n');
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`Argument error: ${err instanceof Error ? err.message : String(err)}`);
  console.log('Usage: node scripts/audit-vrm.mjs <file.vrm> [...] [--json out.json] [--extract dir] [--compare dir]');
  process.exit(1);
}
if (!opts.files.length) {
  console.log('Usage: node scripts/audit-vrm.mjs <file.vrm> [...] [--json out.json] [--extract dir] [--compare dir]');
  process.exit(1);
}
const hashMap = new Map();
for (const dir of opts.compareDirs) {
  for (const [h, files] of hashDir(dir)) {
    const merged = new Set([...(hashMap.get(h) ?? []), ...files]);
    hashMap.set(h, Array.from(merged));
  }
}
const results = [];
for (let fi = 0; fi < opts.files.length; fi++) {
  const file = opts.files[fi];
  try {
    // Scope extracted images per input when several VRMs share one --extract dir.
    const extractDir =
      opts.extractDir && opts.files.length > 1
        ? path.join(opts.extractDir, `${String(fi).padStart(2, '0')}_${path.basename(file).replace(/[^\w.-]+/g, '_')}`)
        : opts.extractDir;
    const r = auditOne(file, { hashMap, extractDir });
    results.push(r);
    console.log(printSummary(r));
  } catch (err) {
    console.error(`AUDIT FAILED: ${file}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
if (opts.jsonOut) {
  fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true });
  fs.writeFileSync(opts.jsonOut, JSON.stringify(results, null, 2));
  console.log(`\nJSON written: ${opts.jsonOut}`);
}
