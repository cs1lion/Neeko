#!/usr/bin/env node
/**
 * Neeko asset-level audit for the anime material & lighting lab.
 *
 * Pure Node ESM, zero npm dependencies (uses only node:fs, node:path, node:zlib,
 * node:crypto, node:url). Parses the VRM/GLB directly and decodes PNG textures
 * with a small built-in zlib PNG reader. Read-only for all source assets.
 *
 * Usage (from anywhere; defaults are resolved from this script's location):
 *   node apps/rendering-lab/experiments/anime-material-lab/scripts/asset-audit.mjs
 *   node .../asset-audit.mjs --vrm <neeko.vrm> --spec-mask <png>
 *        --textures-dir <cache/neeko_textures> --cache-dir <cache/asset-audit>
 *        --out <docs/rendering/evidence/anime_material_lab/asset_audit.json>
 *        [--hair-map-stats <cache/asset-audit/hair_maps_stats.json>]
 *
 * Outputs:
 *   - evidence JSON (default: docs/rendering/evidence/anime_material_lab/asset_audit.json)
 *   - intermediate cache: hair_uv_triangles.json, hair_uv_occupancy_512.png
 * and, if present, merges the map statistics produced by build-hair-maps.py.
 *
 * Fact-grading convention: measured numbers emitted here are [已核验]/[实测]
 * asset facts; topology-derived interpretations are labelled in ASSET_FACTS.md.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const LAB_DIR = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(LAB_DIR, '../../../..');

const DEFAULTS = {
  vrm: path.join(REPO_ROOT, 'apps/client/public/models/neeko.vrm'),
  specMask: path.join(REPO_ROOT, 'apps/client/public/models/neeko_hair_spec_mask.png'),
  texturesDir: path.join(LAB_DIR, '.cache/neeko_textures'),
  cacheDir: path.join(LAB_DIR, '.cache/asset-audit'),
  out: path.join(REPO_ROOT, 'docs/rendering/evidence/anime_material_lab/asset_audit.json'),
  hairMapStats: path.join(LAB_DIR, '.cache/asset-audit/hair_maps_stats.json'),
};

// Material / primitive roles that this audit focuses on. Anything not listed is
// still audited at primitive level; roles simply add a stable human label.
const FOCUS_ROLES = new Map([
  ['1:0', { role: 'hair_main', category: 'hair', node: 'Hair', mesh: 'head_00039.001' }],
  ['3:0', { role: 'hair_spring', category: 'hair', node: 'Spring_01_hair', mesh: 'head_00001.001' }],
  ['1:1', { role: 'accessory_crystal_clip', category: 'accessory', node: 'Hair', mesh: 'head_00039.001' }],
  ['0:3', { role: 'accessory_metal_upper', category: 'accessory', node: 'Body', mesh: 'body_00001.001' }],
  ['0:7', { role: 'accessory_metal_lower', category: 'accessory', node: 'Body', mesh: 'body_00001.001' }],
  ['6:0', { role: 'ribbon_upper', category: 'ribbon', node: 'Spring_04_ribbons', mesh: 'body_00142.001' }],
  ['6:1', { role: 'ribbon_lower', category: 'ribbon', node: 'Spring_04_ribbons', mesh: 'body_00142.001' }],
]);

const UV_SIZE = 512;
const WELD_ROUND_TOL = 1e-4; // 0.1 mm, reported alongside exact-position welding

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  const map = {
    '--vrm': 'vrm',
    '--spec-mask': 'specMask',
    '--textures-dir': 'texturesDir',
    '--cache-dir': 'cacheDir',
    '--out': 'out',
    '--hair-map-stats': 'hairMapStats',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log('Usage: node asset-audit.mjs [--vrm file] [--spec-mask png] [--textures-dir dir] [--cache-dir dir] [--out json] [--hair-map-stats json]');
      process.exit(0);
    }
    if (!(a in map)) throw new Error(`Unknown option: ${a}`);
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
    opts[map[a]] = path.resolve(argv[++i]);
  }
  return opts;
}

function portable(absPath) {
  const rel = path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
  return rel.startsWith('..') ? absPath.split(path.sep).join('/') : rel;
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error('Not a GLB/VRM file');
  const version = buf.readUInt32LE(4);
  const declaredLength = buf.readUInt32LE(8);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + len > buf.length) throw new Error('Truncated GLB chunk');
    const data = buf.subarray(start, start + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = data;
    offset = start + len;
  }
  if (!json || !bin) throw new Error('GLB missing JSON or BIN chunk');
  return { buf, version, declaredLength, json, bin };
}

class GlbReader {
  constructor(g, bin) {
    this.g = g;
    this.bin = bin;
    this.dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    this.compSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
    this.numComp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  }
  float32(accessorIndex) {
    const a = this.g.accessors[accessorIndex];
    if (!a) throw new Error(`Missing accessor ${accessorIndex}`);
    const n = this.numComp[a.type];
    const bv = this.g.bufferViews[a.bufferView];
    const start = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = bv.byteStride ?? n * 4;
    const out = new Float32Array(a.count * n);
    if (stride === n * 4) {
      for (let i = 0; i < out.length; i++) out[i] = this.dv.getFloat32(start + i * 4, true);
    } else {
      for (let i = 0; i < a.count; i++) {
        for (let c = 0; c < n; c++) out[i * n + c] = this.dv.getFloat32(start + i * stride + c * 4, true);
      }
    }
    return out;
  }
  uint32(accessorIndex) {
    const a = this.g.accessors[accessorIndex];
    if (!a) throw new Error(`Missing accessor ${accessorIndex}`);
    const bv = this.g.bufferViews[a.bufferView];
    const start = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const size = this.compSize[a.componentType];
    const stride = bv.byteStride ?? size;
    const out = new Uint32Array(a.count);
    for (let i = 0; i < a.count; i++) {
      const p = start + i * stride;
      if (a.componentType === 5123) out[i] = this.dv.getUint16(p, true);
      else if (a.componentType === 5125) out[i] = this.dv.getUint32(p, true);
      else if (a.componentType === 5121) out[i] = this.dv.getUint8(p);
      else throw new Error(`Unsupported index componentType ${a.componentType}`);
    }
    return out;
  }
}

class UnionFind {
  constructor(n) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x) {
    const p = this.parent;
    while (p[x] !== x) {
      p[x] = p[p[x]];
      x = p[x];
    }
    return x;
  }
  union(a, b) {
    a = this.find(a);
    b = this.find(b);
    if (a !== b) this.parent[b] = a;
  }
}

const round = (x, digits = 4) => {
  if (x === null || x === undefined || !Number.isFinite(x)) return x;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function stats(values) {
  if (!values.length) return { count: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const sorted = Float64Array.from(values).sort();
  return {
    count: values.length,
    mean: round(mean),
    std: round(Math.sqrt(variance)),
    min: round(sorted[0]),
    p05: round(quantile(sorted, 0.05)),
    p25: round(quantile(sorted, 0.25)),
    p50: round(quantile(sorted, 0.5)),
    p75: round(quantile(sorted, 0.75)),
    p90: round(quantile(sorted, 0.9)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1]),
  };
}

function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (!n) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

// ---------- minimal PNG decode / encode (8-bit, non-interlaced) ----------
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('Not a PNG');
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idats = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`Unsupported PNG (bitDepth=${bitDepth}, interlace=${interlace})`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG colorType ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const rowBytes = width * channels;
  if (raw.length < (rowBytes + 1) * height) throw new Error('Truncated PNG scanlines');
  const out = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= channels ? out[dst + x - channels] : 0;
      const b = y > 0 ? out[dst - rowBytes + x] : 0;
      const c = x >= channels && y > 0 ? out[dst - rowBytes + x - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`Unsupported PNG filter ${filter}`);
      out[dst + x] = (raw[src + x] + pred) & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePngRgb(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sampleRgbBilinear(img, u, vDown, out) {
  // vDown: 0 = PNG top row, 1 = PNG bottom row (glTF UV convention: v=0 is top).
  const { width: W, height: H, channels: ch, data } = img;
  const fx = Math.min(Math.max(u * W - 0.5, 0), W - 1);
  const fy = Math.min(Math.max(vDown * H - 0.5, 0), H - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1);
  const tx = fx - x0, ty = fy - y0;
  const idx = (x, y) => (y * W + x) * ch;
  const i00 = idx(x0, y0), i10 = idx(x1, y0), i01 = idx(x0, y1), i11 = idx(x1, y1);
  for (let c = 0; c < 3; c++) {
    const cc = ch === 1 ? 0 : c;
    const a = data[i00 + cc] * (1 - tx) + data[i10 + cc] * tx;
    const b = data[i01 + cc] * (1 - tx) + data[i11 + cc] * tx;
    out[c] = (a * (1 - ty) + b * ty) / 255;
  }
  return out;
}

// ---------- UV rasterization ----------
function uvBounds(uv) {
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (let i = 0; i < uv.length; i += 2) {
    const u = uv[i], v = uv[i + 1];
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  return { minU: round(minU, 6), minV: round(minV, 6), maxU: round(maxU, 6), maxV: round(maxV, 6) };
}

/**
 * Rasterize the UV-space triangles into the top-left-origin grid (pixel x=u*S, y=v*S).
 * Returns per-texel overdraw counts. Sampling of PNG rows with vDown=v matches
 * the glTF UV origin (upper-left); the flipped alternative is tested separately.
 */
function rasterizeUv(uv, indices, size = UV_SIZE) {
  const counts = new Uint16Array(size * size);
  let totalUvArea = 0;
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    const u0 = uv[i0 * 2], v0 = uv[i0 * 2 + 1];
    const u1 = uv[i1 * 2], v1 = uv[i1 * 2 + 1];
    const u2 = uv[i2 * 2], v2 = uv[i2 * 2 + 1];
    const signed = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    totalUvArea += Math.abs(signed) * 0.5;
    if (Math.abs(signed) < 1e-14) continue;
    const x0 = u0 * size, y0 = v0 * size;
    const x1 = u1 * size, y1 = v1 * size;
    const x2 = u2 * size, y2 = v2 * size;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2) + 0.5));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2) + 0.5));
    const sign = signed > 0 ? 1 : -1;
    const eps = 1e-7;
    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const e0 = ((x1 - x0) * (cy - y0) - (y1 - y0) * (cx - x0)) * sign;
        const e1 = ((x2 - x1) * (cy - y1) - (y2 - y1) * (cx - x1)) * sign;
        const e2 = ((x0 - x2) * (cy - y2) - (y0 - y2) * (cx - x2)) * sign;
        if (e0 >= -eps && e1 >= -eps && e2 >= -eps) counts[py * size + px]++;
      }
    }
  }
  return { counts, size, totalUvArea };
}

function occupancySummary(raster) {
  const { counts, size, totalUvArea } = raster;
  let occupied = 0, overdraw = 0, maxOverdraw = 0;
  for (let i = 0; i < counts.length; i++) {
    const c = counts[i];
    if (c > 0) { occupied++; overdraw += c; if (c > maxOverdraw) maxOverdraw = c; }
  }
  return {
    gridSize: size,
    occupiedTexels: occupied,
    totalTexels: size * size,
    occupancyPct: round((occupied / (size * size)) * 100, 3),
    uvAreaSum: round(totalUvArea, 4),
    uvAreaPct: round(totalUvArea * 100, 3),
    averageOverdrawOnOccupied: occupied ? round(overdraw / occupied, 3) : 0,
    maxOverdraw,
  };
}

function colorMetrics(rgbSamples, extra = {}) {
  // rgbSamples: flat [r,g,b,...] in sRGB 0..1
  const n = rgbSamples.length / 3;
  const luma = new Float64Array(n);
  let sr = 0, sg = 0, sb = 0, satSum = 0, blueDom = 0, darkBlue = 0, bright = 0, colorful = 0;
  for (let i = 0; i < n; i++) {
    const r = rgbSamples[i * 3], g = rgbSamples[i * 3 + 1], b = rgbSamples[i * 3 + 2];
    sr += r; sg += g; sb += b;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = l;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const chroma = mx - mn;
    satSum += mx > 1e-6 ? chroma / mx : 0;
    if (chroma > 0.12) colorful++;
    if (l > 0.35) bright++;
    if (b > r * 1.18 && b >= g * 0.95) blueDom++;
    if (l < 0.35 && b > r * 1.15 && b > g * 0.95) darkBlue++;
  }
  if (!n) return { count: 0 };
  const sorted = Float64Array.from(luma).sort();
  let mean = 0;
  for (let i = 0; i < n; i++) mean += luma[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) variance += (luma[i] - mean) ** 2;
  variance /= n;
  return {
    count: n,
    meanRgb: [round((sr / n) * 255, 2), round((sg / n) * 255, 2), round((sb / n) * 255, 2)],
    meanLuminance: round(mean, 4),
    stdLuminance: round(Math.sqrt(variance), 4),
    luminanceQuantiles: {
      p05: round(quantile(sorted, 0.05), 4),
      p25: round(quantile(sorted, 0.25), 4),
      p50: round(quantile(sorted, 0.5), 4),
      p75: round(quantile(sorted, 0.75), 4),
      p95: round(quantile(sorted, 0.95), 4),
      p99: round(quantile(sorted, 0.99), 4),
    },
    meanSaturationHsv: round(satSum / n, 4),
    blueDominantPct: round((blueDom / n) * 100, 2),
    darkBluePct: round((darkBlue / n) * 100, 2),
    brightLumaGt035Pct: round((bright / n) * 100, 2),
    colorfulChromaGt012Pct: round((colorful / n) * 100, 2),
    luminanceNote: 'sRGB-encoded Rec.709 luma = 0.2126R + 0.7152G + 0.0722B on 0..1 channels',
    ...extra,
  };
}

function maskMetrics(values, extra = {}) {
  if (!values.length) return { count: 0 };
  let mean = 0, gt05 = 0, gt07 = 0, gt085 = 0, gt09 = 0;
  for (const v of values) {
    mean += v;
    if (v > 0.5) gt05++;
    if (v > 0.7) gt07++;
    if (v > 0.85) gt085++;
    if (v > 0.9) gt09++;
  }
  mean /= values.length;
  let varSum = 0;
  for (const v of values) varSum += (v - mean) ** 2;
  const sorted = Float64Array.from(values).sort();
  const n = values.length;
  return {
    count: n,
    mean: round(mean, 4),
    std: round(Math.sqrt(varSum / n), 4),
    min: round(sorted[0], 4),
    p25: round(quantile(sorted, 0.25), 4),
    p50: round(quantile(sorted, 0.5), 4),
    p75: round(quantile(sorted, 0.75), 4),
    p90: round(quantile(sorted, 0.9), 4),
    p95: round(quantile(sorted, 0.95), 4),
    p99: round(quantile(sorted, 0.99), 4),
    max: round(sorted[n - 1], 4),
    brightPct: {
      gt05: round((gt05 / n) * 100, 2),
      gt07: round((gt07 / n) * 100, 2),
      gt085: round((gt085 / n) * 100, 2),
      gt09: round((gt09 / n) * 100, 2),
    },
    ...extra,
  };
}

// ---------- topology / geometry ----------
function pcaExtentsMm(verts, wpos) {
  const n = verts.size;
  if (!n) return { extentsMm: [0, 0, 0], bboxMm: [0, 0, 0], centerM: [0, 0, 0] };
  let cx = 0, cy = 0, cz = 0;
  for (const v of verts) {
    cx += wpos[v * 3]; cy += wpos[v * 3 + 1]; cz += wpos[v * 3 + 2];
  }
  cx /= n; cy /= n; cz /= n;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of verts) {
    const x = wpos[v * 3], y = wpos[v * 3 + 1], z = wpos[v * 3 + 2];
    const dx = x - cx, dy = y - cy, dz = z - cz;
    C[0][0] += dx * dx; C[0][1] += dx * dy; C[0][2] += dx * dz;
    C[1][1] += dy * dy; C[1][2] += dy * dz; C[2][2] += dz * dz;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) C[j][i] = C[i][j];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] /= n;
  // Jacobi eigen decomposition of symmetric 3x3 matrix.
  const A = C.map((r) => r.slice());
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 40; it++) {
    let p = 0, q = 1, max = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > max) { p = 0; q = 2; max = Math.abs(A[0][2]); }
    if (Math.abs(A[1][2]) > max) { p = 1; q = 2; max = Math.abs(A[1][2]); }
    if (max < 1e-16) break;
    const phi = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]);
    const c = Math.cos(phi), s = Math.sin(phi);
    for (let k = 0; k < 3; k++) {
      const akp = A[k][p], akq = A[k][q];
      A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq;
    }
    for (let k = 0; k < 3; k++) {
      const apk = A[p][k], aqk = A[q][k];
      A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = V[k][p], vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
    }
  }
  const eig = [A[0][0], A[1][1], A[2][2]].sort((a, b) => b - a).map((x) => Math.sqrt(Math.max(0, x)) * 2 * 1000); // 2-sigma in mm
  return {
    extentsMm: eig.map((x) => round(x, 2)),
    bboxMm: [round((maxX - minX) * 1000, 1), round((maxY - minY) * 1000, 1), round((maxZ - minZ) * 1000, 1)],
    centerM: [round(cx, 3), round(cy, 3), round(cz, 3)],
  };
}

function sizeStats(comps) {
  if (!comps.length) return null;
  const tris = comps.map((c) => c.tris).sort((a, b) => a - b);
  const sum = tris.reduce((a, b) => a + b, 0);
  return {
    min: tris[0],
    p25: round(quantile(tris, 0.25), 2),
    median: round(quantile(tris, 0.5), 2),
    p75: round(quantile(tris, 0.75), 2),
    max: tris[tris.length - 1],
    mean: round(sum / tris.length, 2),
    totalTrianglesInComponents: sum,
  };
}

function histogramSizes(comps) {
  const buckets = [
    { label: '1', min: 1, max: 1 },
    { label: '2-9', min: 2, max: 9 },
    { label: '10-49', min: 10, max: 49 },
    { label: '50-199', min: 50, max: 199 },
    { label: '200-999', min: 200, max: 999 },
    { label: '1000+', min: 1000, max: Infinity },
  ];
  const out = {};
  for (const b of buckets) out[b.label] = comps.filter((c) => c.tris >= b.min && c.tris <= b.max).length;
  return out;
}

function analyzeTopology(ids, nIds, tris, wpos, computePca) {
  // ids: per-vertex id map; tris: Uint32Array of original vertex indices
  const T = Math.floor(tris.length / 3);
  const uf = new UnionFind(nIds);
  const edges = new Map(); // key = lo*nIds+hi -> face count
  let collapsedTris = 0;
  for (let t = 0; t < T; t++) {
    const a = ids[tris[t * 3]], b = ids[tris[t * 3 + 1]], c = ids[tris[t * 3 + 2]];
    if (a === 1e9 || b === 1e9 || c === 1e9) continue;
    if (a === b || b === c || a === c) { collapsedTris++; continue; }
    uf.union(a, b); uf.union(b, c);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const lo = u < v ? u : v, hi = u < v ? v : u;
      const key = lo * nIds + hi;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const comps = new Map();
  for (let t = 0; t < T; t++) {
    const a = ids[tris[t * 3]], b = ids[tris[t * 3 + 1]], c = ids[tris[t * 3 + 2]];
    if (a === 1e9 || b === 1e9 || c === 1e9 || a === b || b === c || a === c) continue;
    const root = uf.find(a);
    let comp = comps.get(root);
    if (!comp) { comp = { tris: 0, verts: new Set(), boundaryEdges: 0, nonManifoldEdges: 0 }; comps.set(root, comp); }
    comp.tris++;
    comp.verts.add(a); comp.verts.add(b); comp.verts.add(c);
  }
  let edgeCount = 0, boundaryEdges = 0, manifoldEdges = 0, nonManifoldEdges = 0;
  for (const [key, count] of edges) {
    edgeCount++;
    if (count === 1) boundaryEdges++;
    else if (count === 2) manifoldEdges++;
    else nonManifoldEdges++;
    const lo = Math.floor(key / nIds);
    const root = uf.find(lo);
    const comp = comps.get(root);
    if (comp) {
      if (count === 1) comp.boundaryEdges++;
      else if (count > 2) comp.nonManifoldEdges++;
    }
  }
  let closedComps = 0, openComps = 0, closedTris = 0;
  const compSummary = [];
  for (const comp of comps.values()) {
    const closed = comp.boundaryEdges === 0 && comp.nonManifoldEdges === 0;
    if (closed) { closedComps++; closedTris += comp.tris; } else openComps++;
    compSummary.push({ ...comp, closed });
  }
  compSummary.sort((a, b) => b.tris - a.tris);
  const top = compSummary.slice(0, 10).map((c) => {
    const item = {
      tris: c.tris,
      verts: c.verts.size,
      boundaryEdges: c.boundaryEdges,
      nonManifoldEdges: c.nonManifoldEdges,
      closed: c.closed,
    };
    if (computePca) Object.assign(item, pcaExtentsMm(c.verts, wpos));
    return item;
  });
  return {
    edges: edgeCount,
    boundaryEdges,
    manifoldEdges,
    nonManifoldEdges,
    boundaryEdgePct: edgeCount ? round((boundaryEdges / edgeCount) * 100, 2) : 0,
    nonManifoldEdgePct: edgeCount ? round((nonManifoldEdges / edgeCount) * 100, 2) : 0,
    collapsedTriangles: collapsedTris,
    components: {
      total: comps.size,
      closed: closedComps,
      open: openComps,
      closedTriangles: closedTris,
      closedTrianglePct: T ? round((closedTris / T) * 100, 2) : 0,
      sizeDistribution: histogramSizes(compSummary),
      triangleCountStats: sizeStats(compSummary),
      topByTriangles: top,
    },
  };
}

function analyzePrimitive(ctx, meshIndex, primIndex) {
  const { g, reader, readerBuf } = ctx;
  const mesh = g.meshes[meshIndex];
  const prim = mesh.primitives[primIndex];
  const attrs = prim.attributes ?? {};
  const pos = reader.float32(attrs.POSITION);
  const uv = reader.float32(attrs.TEXCOORD_0);
  const V = pos.length / 3;
  let indices;
  if (prim.indices !== undefined) indices = reader.uint32(prim.indices);
  else {
    indices = new Uint32Array(V);
    for (let i = 0; i < V; i++) indices[i] = i;
  }
  const indexCount = indices.length;
  const T = Math.floor(indexCount / 3);
  const roleInfo = FOCUS_ROLES.get(`${meshIndex}:${primIndex}`) ?? null;
  const material = prim.material !== undefined ? g.materials[prim.material] : null;
  const meshNodes = g.nodes.map((n, i) => ({ ...n, i })).filter((n) => n.mesh === meshIndex).map((n) => n.name ?? `node_${n.i}`);

  // Bounds from actual decoded POSITION (accessor min/max also cross-checked).
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < V; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const posBounds = {
    min: [round(minX, 5), round(minY, 5), round(minZ, 5)],
    max: [round(maxX, 5), round(maxY, 5), round(maxZ, 5)],
    sizeMm: [round((maxX - minX) * 1000, 1), round((maxY - minY) * 1000, 1), round((maxZ - minZ) * 1000, 1)],
  };
  const accessorMin = g.accessors[attrs.POSITION]?.min;
  const accessorMax = g.accessors[attrs.POSITION]?.max;
  if (accessorMin && accessorMax) {
    let diff = 0;
    for (const [arr, ref] of [[posBounds.min, accessorMin], [posBounds.max, accessorMax]]) {
      for (let c = 0; c < 3; c++) diff = Math.max(diff, Math.abs(arr[c] - ref[c]));
    }
    posBounds.matchesAccessorMinMax = diff < 2e-5;
  }

  // UV bounds, UV area and degenerate triangles.
  let totalArea = 0, zeroArea = 0, tinyArea = 0, repeatedIndexTris = 0, outOfRange = 0;
  const areas = [];
  for (let t = 0; t < T; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    if (i0 >= V || i1 >= V || i2 >= V) { outOfRange++; continue; }
    if (i0 === i1 || i1 === i2 || i0 === i2) repeatedIndexTris++;
    const ax = pos[i1 * 3] - pos[i0 * 3], ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1], az = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const bx = pos[i2 * 3] - pos[i0 * 3], by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1], bz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const area = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
    totalArea += area;
    areas.push(area);
    if (area <= 1e-12) zeroArea++;
    if (area < 1e-10) tinyArea++;
  }
  areas.sort((a, b) => a - b);

  // Duplicate triangles in index space.
  const triKeySet = new Set();
  let dupIndexed = 0;
  for (let t = 0; t < T; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const k = [a, b, c].sort((x, y) => x - y).join(',');
    if (triKeySet.has(k)) dupIndexed++; else triKeySet.add(k);
  }

  // Exact-position welding (duplicated seam vertices share identical float32 positions).
  const weldMap = new Map();
  const weldId = new Uint32Array(V);
  const wposList = [];
  for (let i = 0; i < V; i++) {
    const k = `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
    let w = weldMap.get(k);
    if (w === undefined) {
      w = wposList.length / 3;
      weldMap.set(k, w);
      wposList.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    }
    weldId[i] = w;
  }
  const wpos = Float32Array.from(wposList);
  const W = wpos.length / 3;
  // Rounded weld count (0.1 mm grid) for reference.
  const roundKeys = new Set();
  for (let i = 0; i < V; i++) {
    roundKeys.add(`${Math.round(pos[i * 3] / WELD_ROUND_TOL)},${Math.round(pos[i * 3 + 1] / WELD_ROUND_TOL)},${Math.round(pos[i * 3 + 2] / WELD_ROUND_TOL)}`);
  }
  // Duplicate triangles after welding: identical welded vertex sets = coincident faces.
  const weldedTriSet = new Set();
  let dupWelded = 0;
  for (let t = 0; t < T; t++) {
    const a = weldId[indices[t * 3]], b = weldId[indices[t * 3 + 1]], c = weldId[indices[t * 3 + 2]];
    const k = [a, b, c].sort((x, y) => x - y).join(',');
    if (weldedTriSet.has(k)) dupWelded++; else weldedTriSet.add(k);
  }

  const identity = new Uint32Array(V);
  for (let i = 0; i < V; i++) identity[i] = i;
  const indexedTopology = analyzeTopology(identity, V, indices, pos, false);
  const weldedTopology = analyzeTopology(weldId, W, indices, wpos, true);

  const morphTargets = (prim.targets ?? []).length;
  const attrNames = Object.keys(attrs);
  return {
    meshIndex,
    primitiveIndex: primIndex,
    meshName: mesh.name ?? `mesh_${meshIndex}`,
    nodeNames: meshNodes,
    role: roleInfo?.role ?? null,
    category: roleInfo?.category ?? null,
    materialIndex: prim.material ?? null,
    materialName: material?.name ?? null,
    mode: prim.mode ?? 4,
    vertices: V,
    triangles: T,
    indexCount,
    morphTargets,
    attributes: attrNames,
    attributeFlags: {
      hasTangent: 'TANGENT' in attrs,
      hasColor0: 'COLOR_0' in attrs,
      hasTexcoord0: 'TEXCOORD_0' in attrs,
      hasTexcoord1: 'TEXCOORD_1' in attrs,
      hasJoints0: 'JOINTS_0' in attrs,
      hasWeights0: 'WEIGHTS_0' in attrs,
      hasNormal: 'NORMAL' in attrs,
    },
    positionBounds: posBounds,
    uvBounds: uvBounds(uv),
    degenerate: {
      repeatedIndexTriangles: repeatedIndexTris,
      zeroAreaTriangles_le1e12m2: zeroArea,
      tinyAreaTriangles_lt1e10m2: tinyArea,
      outOfRangeTriangles: outOfRange,
      duplicateTrianglesIndexed: dupIndexed,
      collapsedTrianglesAfterWeld: weldedTopology.collapsedTriangles,
      duplicateTrianglesAfterWeld: dupWelded,
      surfaceAreaM2: round(totalArea, 5),
      triangleAreaStatsM2: {
        min: round(areas[0] ?? 0, 10),
        median: round(quantile(areas, 0.5) ?? 0, 8),
        mean: round(totalArea / Math.max(1, areas.length), 8),
        max: round(areas[areas.length - 1] ?? 0, 8),
      },
      meanEdgeScaleNote: 'area unit m^2; zeroArea threshold 1e-12 m^2 (1 mm^2 = 1e-6 m^2)',
    },
    welding: {
      originalVertices: V,
      exactUniquePositions: W,
      duplicateVerticesAfterExactWeld: V - W,
      roundedUniquePositions_0p1mm: roundKeys.size,
      method: 'exact float32 (x,y,z) equality; UV/normal seams duplicate positions and are merged for the welded topology view',
    },
    topology: {
      indexed: indexedTopology,
      positionWelded: weldedTopology,
    },
    // Keep raw geometry arrays transiently for downstream focus analyses; stripped before JSON output.
    _raw: { pos, uv, indices, weldId, wpos, V, W },
  };
}

// ---------- main audit ----------
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { buf, version, declaredLength, json: g, bin } = readGlb(opts.vrm);
  const reader = new GlbReader(g, bin);
  fs.mkdirSync(opts.cacheDir, { recursive: true });

  const meshNodeNames = new Map();
  for (const [ni, n] of (g.nodes ?? []).entries()) {
    if (n.mesh === undefined) continue;
    if (!meshNodeNames.has(n.mesh)) meshNodeNames.set(n.mesh, []);
    meshNodeNames.get(n.mesh).push(n.name ?? `node_${ni}`);
  }

  // Materials (raw glTF + VRM MToon summary; mirror the lightweight logic of scripts/audit-vrm.mjs).
  const materials = (g.materials ?? []).map((m, i) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const mtoon = m.extensions?.VRMC_materials_mtoon ?? null;
    const imageName = (texInfo) => {
      if (!texInfo) return null;
      const tex = g.textures?.[texInfo.index];
      const src = tex?.source ?? tex?.extensions?.KHR_texture_basisu?.source;
      return src !== undefined ? g.images?.[src]?.name ?? `image_${src}` : null;
    };
    return {
      index: i,
      name: m.name ?? `material_${i}`,
      alphaMode: m.alphaMode ?? 'OPAQUE',
      alphaCutoff: m.alphaCutoff ?? null,
      doubleSided: !!m.doubleSided,
      mtoon: !!mtoon,
      outlineWidthMode: mtoon?.outlineWidthMode ?? 'none',
      textures: {
        baseColor: imageName(pbr.baseColorTexture),
        normal: imageName(m.normalTexture),
        shadeMultiply: imageName(mtoon?.shadeMultiplyTexture),
        matcap: imageName(mtoon?.matcapTexture),
      },
      rawTextures: {
        baseColorIndex: pbr.baseColorTexture?.index ?? null,
        normalIndex: m.normalTexture?.index ?? null,
        shadeMultiplyIndex: mtoon?.shadeMultiplyTexture?.index ?? null,
      },
    };
  });

  // Analyze every primitive.
  const allPrims = [];
  for (let mi = 0; mi < g.meshes.length; mi++) {
    const mesh = g.meshes[mi];
    for (let pi = 0; pi < mesh.primitives.length; pi++) {
      allPrims.push(analyzePrimitive({ g, reader, readerBuf: bin }, mi, pi));
    }
  }
  const findRole = (role) => allPrims.find((p) => p.role === role);

  // Global attribute usage from the raw glTF.
  const attributeUsage = {};
  let globalTris = 0, globalVerts = 0, globalPrims = 0;
  for (const mesh of g.meshes) {
    for (const prim of mesh.primitives) {
      globalPrims++;
      for (const k of Object.keys(prim.attributes ?? {})) attributeUsage[k] = (attributeUsage[k] ?? 0) + 1;
      const v = g.accessors[prim.attributes.POSITION]?.count ?? 0;
      const t = prim.indices !== undefined ? Math.floor((g.accessors[prim.indices]?.count ?? 0) / 3) : Math.floor(v / 3);
      globalVerts += v; globalTris += t;
    }
  }

  // Material -> primitive mapping and shared-texture groups.
  const materialUsage = materials.map((m) => {
    const uses = allPrims.filter((p) => p.materialIndex === m.index).map((p) => ({
      meshIndex: p.meshIndex,
      meshName: p.meshName,
      nodeNames: p.nodeNames,
      primitiveIndex: p.primitiveIndex,
      role: p.role,
      triangles: p.triangles,
      vertices: p.vertices,
      morphTargets: p.morphTargets,
    }));
    return { ...m, totalTriangles: uses.reduce((s, u) => s + u.triangles, 0), usages: uses };
  });
  const sharedTextureGroups = new Map();
  for (const m of materialUsage) {
    const sig = JSON.stringify(m.textures);
    if (!sharedTextureGroups.has(sig)) sharedTextureGroups.set(sig, { textures: m.textures, materials: [], totalTriangles: 0 });
    const grp = sharedTextureGroups.get(sig);
    grp.materials.push(m.name);
    grp.totalTriangles += m.totalTriangles;
  }
  const allSameAlpha = materialUsage.every((m) => m.alphaMode === 'OPAQUE');
  const allDoubleSided = materialUsage.every((m) => m.doubleSided);
  const materialSummary = {
    totalMaterials: materials.length,
    mtoonMaterials: materials.filter((m) => m.mtoon).length,
    alphaModes: materials.reduce((acc, m) => { acc[m.alphaMode] = (acc[m.alphaMode] ?? 0) + 1; return acc; }, {}),
    doubleSidedCount: materials.filter((m) => m.doubleSided).length,
    outlineEnabledCount: materials.filter((m) => m.outlineWidthMode && m.outlineWidthMode !== 'none').length,
    allOpaque: allSameAlpha,
    allDoubleSided,
    sharedTextureGroups: [...sharedTextureGroups.values()],
    mapping: materialUsage.map((m) => ({
      index: m.index,
      name: m.name,
      alphaMode: m.alphaMode,
      doubleSided: m.doubleSided,
      mtoon: m.mtoon,
      outlineWidthMode: m.outlineWidthMode,
      textures: m.textures,
      totalTriangles: m.totalTriangles,
      usages: m.usages,
    })),
  };

  // Find texture cache files by embedded image name suffix.
  let textureFiles = [];
  try { textureFiles = fs.readdirSync(opts.texturesDir); } catch { /* optional cache */ }
  const findTextureFile = (imageName) => {
    if (!imageName) return null;
    const hit = textureFiles.find((f) => f === `${imageName}.png` || f.endsWith(`_${imageName}.png`));
    return hit ? path.join(opts.texturesDir, hit) : null;
  };
  const loadPngCached = (() => {
    const cache = new Map();
    return (p) => {
      if (!p) return null;
      if (!cache.has(p)) cache.set(p, decodePng(fs.readFileSync(p)));
      return cache.get(p);
    };
  })();

  // -------------------- Hair/accessory UV texture audit --------------------
  const hairMain = findRole('hair_main');
  const hairSpring = findRole('hair_spring');
  const crystalClip = findRole('accessory_crystal_clip');
  const hairPrims = [hairMain, hairSpring].filter(Boolean);
  const hairMat = hairPrims[0]?.materialIndex !== undefined ? materials[hairPrims[0].materialIndex] : null;
  const basePngPath = findTextureFile(hairMat?.textures?.baseColor);
  const baseImg = basePngPath ? loadPngCached(basePngPath) : null;
  const specImg = fs.existsSync(opts.specMask) ? loadPngCached(opts.specMask) : null;
  const shadeImg = (() => { const p = findTextureFile(hairMat?.textures?.shadeMultiply); return p ? loadPngCached(p) : null; })();
  const normalImg = (() => { const p = findTextureFile(hairMat?.textures?.normal); return p ? loadPngCached(p) : null; })();
  if (!baseImg) throw new Error(`Hair base PNG not found in ${opts.texturesDir} for ${hairMat?.textures?.baseColor}`);
  if (!specImg) throw new Error(`Spec mask PNG not found: ${opts.specMask}`);

  // Combined hair UV raster (main + spring hair, excluding crystal clip).
  const hairRaster = { counts: new Uint16Array(UV_SIZE * UV_SIZE), size: UV_SIZE, totalUvArea: 0 };
  const hairTrianglesUV = [];
  for (const prim of hairPrims) {
    const { uv, indices } = prim._raw;
    const r = rasterizeUv(uv, indices, UV_SIZE);
    for (let i = 0; i < hairRaster.counts.length; i++) hairRaster.counts[i] += r.counts[i];
    hairRaster.totalUvArea += r.totalUvArea;
    for (let i = 0; i < indices.length; i++) {
      hairTrianglesUV.push(round(uv[indices[i] * 2], 6), round(uv[indices[i] * 2 + 1], 6));
    }
  }
  const hairOcc = occupancySummary(hairRaster);
  const clipRaw = crystalClip?._raw;
  const clipRaster = clipRaw ? rasterizeUv(clipRaw.uv, clipRaw.indices, UV_SIZE) : null;
  const clipOcc = clipRaster ? occupancySummary(clipRaster) : null;
  // Combined material occupancy = hair + clip.
  const combinedRaster = { counts: hairRaster.counts.slice(), size: UV_SIZE, totalUvArea: hairRaster.totalUvArea };
  if (clipRaster) {
    for (let i = 0; i < combinedRaster.counts.length; i++) combinedRaster.counts[i] += clipRaster.counts[i];
    combinedRaster.totalUvArea += clipRaster.totalUvArea;
  }
  const combinedOcc = occupancySummary(combinedRaster);

  // Orientation check: glTF says UV (0,0) is upper-left => PNG row = v*H, i.e. vDown = v.
  // Test A ("gltf_v_down": vDown = v) and B ("flipped_v_up": vDown = 1-v).
  const sampleOccupancy = (img, raster, flipped) => {
    const { counts, size } = raster;
    const rgb = [];
    const tmp = [0, 0, 0];
    for (let i = 0; i < counts.length; i++) {
      if (!counts[i]) continue;
      const x = i % size, y = Math.floor(i / size);
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      sampleRgbBilinear(img, u, flipped ? 1 - v : v, tmp);
      rgb.push(tmp[0], tmp[1], tmp[2]);
    }
    return colorMetrics(rgb);
  };
  const orientationTest = {
    hypothesisA: { id: 'gltf_v_down', sampling: 'image row = v * height (glTF UV origin upper-left, three flipY=false)' },
    hypothesisB: { id: 'flipped_v_up', sampling: 'image row = (1 - v) * height (OpenGL-style flipped Y)' },
    hairBase: {
      A: sampleOccupancy(baseImg, hairRaster, false),
      B: sampleOccupancy(baseImg, hairRaster, true),
    },
    crystalClipBase: clipRaster ? {
      A: sampleOccupancy(baseImg, clipRaster, false),
      B: sampleOccupancy(baseImg, clipRaster, true),
    } : null,
  };
  // Pick the orientation whose crystal-clip UV islands land on the bright, colorful painted clip
  // regions (the clip is the only colorful non-hair island painted into the hair atlas).
  let selectedFlipped = false;
  let orientationRationale = 'default glTF convention; no clip data';
  if (orientationTest.crystalClipBase) {
    const a = orientationTest.crystalClipBase.A;
    const b = orientationTest.crystalClipBase.B;
    const score = (m) => m.meanLuminance + 0.25 * m.colorfulChromaGt012Pct / 100 + 0.25 * m.meanSaturationHsv;
    if (score(b) > score(a) + 0.02) {
      selectedFlipped = true;
      orientationRationale = `flipped_v_up scored higher on crystal-clip atlas region (score ${round(score(b), 4)} vs ${round(score(a), 4)})`;
    } else if (score(a) > score(b) + 0.02) {
      selectedFlipped = false;
      orientationRationale = `gltf_v_down scored higher on crystal-clip atlas region (score ${round(score(a), 4)} vs ${round(score(b), 4)}); matches glTF upper-left UV origin`;
    } else {
      orientationRationale = `both orientations similar on sampled clip/hair regions (score ${round(score(a), 4)} vs ${round(score(b), 4)}); default glTF upper-left convention kept`;
    }
  }

  // Detailed hair texel statistics for base + spec mask (+ shade / normal optionally).
  const hairOccupied = [];
  for (let i = 0; i < hairRaster.counts.length; i++) if (hairRaster.counts[i] > 0) hairOccupied.push(i);
  const baseLuma = new Float64Array(hairOccupied.length);
  const specLuma = new Float64Array(hairOccupied.length);
  const baseRgbSamples = [];
  const specRgbSamples = [];
  const specMaskValues = [];
  const specChannelDiffs = [];
  const baseAtBrightSpec = [];
  const baseAtDarkSpec = [];
  const shadeLuma = [];
  const normalXYMag = [];
  const normalBValues = [];
  const shadeAtBrightSpec = [];
  const shadeAtDarkSpec = [];
  const specTmp = [0, 0, 0], tmpRgb = [0, 0, 0];
  let clipBaseRgb = null;
  const clipRgbSamples = [];
  if (clipRaster) {
    for (let i = 0; i < clipRaster.counts.length; i++) {
      if (!clipRaster.counts[i]) continue;
      const x = i % UV_SIZE, y = Math.floor(i / UV_SIZE);
      const u = (x + 0.5) / UV_SIZE, v = (y + 0.5) / UV_SIZE;
      sampleRgbBilinear(baseImg, u, selectedFlipped ? 1 - v : v, tmpRgb);
      clipRgbSamples.push(tmpRgb[0], tmpRgb[1], tmpRgb[2]);
    }
    clipBaseRgb = colorMetrics(clipRgbSamples);
  }
  for (let k = 0; k < hairOccupied.length; k++) {
    const idx = hairOccupied[k];
    const x = idx % UV_SIZE, y = Math.floor(idx / UV_SIZE);
    const u = (x + 0.5) / UV_SIZE, v = (y + 0.5) / UV_SIZE;
    const vDown = selectedFlipped ? 1 - v : v;
    sampleRgbBilinear(baseImg, u, vDown, tmpRgb);
    const r = tmpRgb[0], gg = tmpRgb[1], bb = tmpRgb[2];
    baseRgbSamples.push(r, gg, bb);
    baseLuma[k] = 0.2126 * r + 0.7152 * gg + 0.0722 * bb;
    sampleRgbBilinear(specImg, u, vDown, specTmp);
    const sr = specTmp[0], sg = specTmp[1], sb = specTmp[2];
    specRgbSamples.push(sr, sg, sb);
    specMaskValues.push(sr);
    specChannelDiffs.push(Math.max(Math.abs(sr - sg), Math.abs(sg - sb), Math.abs(sr - sb)));
    const sl = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
    specLuma[k] = sl;
    if (sl > 0.7) baseAtBrightSpec.push(baseLuma[k]);
    if (sl < 0.3) baseAtDarkSpec.push(baseLuma[k]);
    if (shadeImg) {
      sampleRgbBilinear(shadeImg, u, vDown, tmpRgb);
      const shl = 0.2126 * tmpRgb[0] + 0.7152 * tmpRgb[1] + 0.0722 * tmpRgb[2];
      shadeLuma.push(shl);
      if (sl > 0.7) shadeAtBrightSpec.push(shl);
      if (sl < 0.3) shadeAtDarkSpec.push(shl);
    }
    if (normalImg) {
      sampleRgbBilinear(normalImg, u, vDown, tmpRgb);
      normalXYMag.push(Math.hypot(tmpRgb[0] * 2 - 1, tmpRgb[1] * 2 - 1));
      normalBValues.push(tmpRgb[2]);
    }
  }
  const baseMetrics = colorMetrics(baseRgbSamples);
  const specMetrics = colorMetrics(specRgbSamples);
  const specMaskStats = maskMetrics(specMaskValues, {
    pctAbove_0_50: round((specMaskValues.filter((v) => v > 0.5).length / specMaskValues.length) * 100, 2),
    pctAbove_0_70: round((specMaskValues.filter((v) => v > 0.7).length / specMaskValues.length) * 100, 2),
    pctAbove_0_85: round((specMaskValues.filter((v) => v > 0.85).length / specMaskValues.length) * 100, 2),
    meanChannelSpread: round(specChannelDiffs.reduce((a, b) => a + b, 0) / Math.max(1, specChannelDiffs.length), 5),
    channelNote: 'value = R channel luma equivalent (mask is near-grayscale, channel spread near 0)',
  });
  const shadeCorrelation = shadeLuma.length ? round(pearson(specLuma, Float64Array.from(shadeLuma)), 4) : null;
  const baseShadeCorrelation = shadeLuma.length ? round(pearson(baseLuma, Float64Array.from(shadeLuma)), 4) : null;
  const correlationBaseSpec = round(pearson(baseLuma, specLuma), 4);
  const hairTexelDetailed = {
    selectedOrientation: selectedFlipped ? 'flipped_v_up' : 'gltf_v_down',
    orientationRationale,
    orientationTest,
    occupancy: {
      hairMainAndSpring: hairOcc,
      crystalClipOnly: clipOcc,
      hairMaterialHairPlusClip: combinedOcc,
      rasterization: `pixel centers sampled on a ${UV_SIZE}x${UV_SIZE} UV grid; a triangle covers a texel when the texel center is inside the UV triangle`,
    },
    baseTexture: {
      file: portable(basePngPath),
      dimensions: [baseImg.width, baseImg.height],
      ...baseMetrics,
    },
    specMaskTexture: {
      file: portable(opts.specMask),
      dimensions: [specImg.width, specImg.height],
      ...specMetrics,
      ...specMaskStats,
      correlationWithBaseLuminance: {
        pearsonR: correlationBaseSpec,
        n: hairOccupied.length,
      },
      correlations: {
        specLuma_vs_baseLuma: correlationBaseSpec,
        specLuma_vs_shadeLuma: shadeCorrelation,
        baseLuma_vs_shadeLuma: baseShadeCorrelation,
        n: hairOccupied.length,
        note: 'Pearson r over the same hair UV texel set; base = hair Desktop albedo, shade = hair Shade multiply texture, spec = neeko_hair_spec_mask grayscale R channel (sRGB-encoded luma).',
      },
      baseLuminanceAtMaskLevels: {
        specGt07: stats(baseAtBrightSpec),
        specLt03: stats(baseAtDarkSpec),
        interpretationNote: 'Alignment is quantified, not assumed: if bright mask texels overlapped painted strand highlights, spec-vs-base / spec-vs-shade correlations would be high; these values are reported as measured.',
      },
      shadeLuminanceAtMaskLevels: shadeLuma.length ? {
        specGt07: stats(shadeAtBrightSpec),
        specLt03: stats(shadeAtDarkSpec),
      } : null,
    },
    optionalHairTextures: {
      shadeLuma: shadeLuma.length ? stats(shadeLuma) : null,
      normalMapSlopeXYMagnitude: normalXYMag.length ? stats(normalXYMag) : null,
      normalBChannel: normalBValues.length ? stats(normalBValues) : null,
    },
    crystalClipBaseRegion: clipBaseRgb ? {
      occupancy: clipOcc,
      ...clipBaseRgb,
      interpretationNote: 'UV islands of Neeko_Crystal_Clip sampled on the shared hair base atlas; higher brightness/chroma than hair islands indicates the colorful gem/star clip paint region',
    } : null,
    limitationNote: 'Texel counts treat each 512-grid texel inside a hair UV island equally (not area-weighted in 3D); overlap/overdraw is reported separately.',
  };

  // Per-focus-primitive texture color summary (selected orientation) for accessory classification evidence.
  for (const role of ['accessory_metal_upper', 'accessory_metal_lower', 'ribbon_upper', 'ribbon_lower', 'accessory_crystal_clip']) {
    const prim = findRole(role);
    if (!prim) continue;
    const m = materials[prim.materialIndex];
    const p = findTextureFile(m?.textures?.baseColor);
    if (!p) continue;
    const img = loadPngCached(p);
    const r = rasterizeUv(prim._raw.uv, prim._raw.indices, UV_SIZE);
    const cm = sampleOccupancy(img, r, selectedFlipped);
    prim.textureColorSummary = {
      baseTextureFile: portable(p),
      orientation: selectedFlipped ? 'flipped_v_up' : 'gltf_v_down',
      occupancy: occupancySummary(r),
      ...cm,
    };
  }

  // Save intermediate UV triangle data for build-hair-maps.py.
  const crystalClipTrianglesUV = [];
  if (clipRaw) {
    for (let i = 0; i < clipRaw.indices.length; i++) {
      crystalClipTrianglesUV.push(round(clipRaw.uv[clipRaw.indices[i] * 2], 6), round(clipRaw.uv[clipRaw.indices[i] * 2 + 1], 6));
    }
  }
  fs.writeFileSync(path.join(opts.cacheDir, 'hair_uv_triangles.json'), JSON.stringify({
    gridSize: UV_SIZE,
    orientation: selectedFlipped ? 'flipped_v_up' : 'gltf_v_down',
    note: 'UV triangles (u,v pairs) from glTF TEXCOORD_0; pixel grid x=u*S, y=v*S (glTF v-down). hairTrianglesUV = hair_main + hair_spring only; crystalClipTrianglesUV = Neeko_Crystal_Clip (excluded from hair maps).',
    hairTrianglesUV,
    crystalClipTrianglesUV,
    source: { mesh1: 'Hair (Neeko_Hair_00_HAIR)', mesh3: 'Spring_01_hair (Neeko_Hair_00_HAIR)' },
  }));

  // Save occupancy debug PNGs: R = crystal clip, G = hair, B = hair (hair-only cyan, clip-only red, overlap pale).
  const writeOccupancyDebug = (size, name) => {
    let hr = hairRaster, cr = clipRaster;
    if (size !== UV_SIZE) {
      hr = { counts: new Uint16Array(size * size), size, totalUvArea: 0 };
      for (const prim of hairPrims) {
        const r = rasterizeUv(prim._raw.uv, prim._raw.indices, size);
        for (let i = 0; i < hr.counts.length; i++) hr.counts[i] += r.counts[i];
        hr.totalUvArea += r.totalUvArea;
      }
      if (clipRaw) cr = rasterizeUv(clipRaw.uv, clipRaw.indices, size);
    }
    const rgb = Buffer.alloc(size * size * 3);
    for (let i = 0; i < size * size; i++) {
      const h = hr.counts[i] > 0;
      const c = cr ? cr.counts[i] > 0 : false;
      rgb[i * 3] = c ? 255 : 0;
      rgb[i * 3 + 1] = h ? 220 : 0;
      rgb[i * 3 + 2] = h ? 255 : 0;
    }
    fs.writeFileSync(path.join(opts.cacheDir, name), encodePngRgb(size, size, rgb));
  };
  writeOccupancyDebug(UV_SIZE, 'hair_uv_occupancy_512.png');
  // 1024 center-sampled hair-only occupancy mask is used by build-hair-maps.py to keep
  // the sidecar maps inside actual hair UV islands (crystal-clip islands excluded).
  writeOccupancyDebug(1024, 'hair_uv_occupancy_1024.png');

  // Build focus sections with raw arrays stripped.
  const slim = (p) => {
    if (!p) return null;
    const { _raw, ...rest } = p;
    return rest;
  };
  const hairReport = hairPrims.map(slim);
  const hairTotals = {
    primitives: hairPrims.length,
    triangles: hairPrims.reduce((s, p) => s + p.triangles, 0),
    vertices: hairPrims.reduce((s, p) => s + p.vertices, 0),
    exactWeldedUniquePositions: hairPrims.reduce((s, p) => s + p.welding.exactUniquePositions, 0),
    surfaceAreaM2: round(hairPrims.reduce((s, p) => s + p.degenerate.surfaceAreaM2, 0), 5),
    indexedComponents: hairPrims.reduce((s, p) => s + p.topology.indexed.components.total, 0),
    weldedComponents: hairPrims.reduce((s, p) => s + p.topology.positionWelded.components.total, 0),
    weldedClosedComponents: hairPrims.reduce((s, p) => s + p.topology.positionWelded.components.closed, 0),
    weldedOpenComponents: hairPrims.reduce((s, p) => s + p.topology.positionWelded.components.open, 0),
    weldedClosedTriangles: hairPrims.reduce((s, p) => s + p.topology.positionWelded.components.closedTriangles, 0),
    weldedClosedTrianglePct: round(hairPrims.reduce((s, p) => s + p.topology.positionWelded.components.closedTriangles, 0) / hairPrims.reduce((s, p) => s + p.triangles, 0) * 100, 2),
    weldedBoundaryEdges: hairPrims.reduce((s, p) => s + p.topology.positionWelded.boundaryEdges, 0),
    weldedNonManifoldEdges: hairPrims.reduce((s, p) => s + p.topology.positionWelded.nonManifoldEdges, 0),
    allMaterialsOpaque: hairPrims.every((p) => {
      const m = materials[p.materialIndex];
      return m && m.alphaMode === 'OPAQUE';
    }),
    allMaterialsDoubleSided: hairPrims.every((p) => materials[p.materialIndex]?.doubleSided),
    hasTangent: hairPrims.some((p) => p.attributeFlags.hasTangent),
    hasTexcoord1: hairPrims.some((p) => p.attributeFlags.hasTexcoord1),
    hasColor0: hairPrims.some((p) => p.attributeFlags.hasColor0),
    morphTargets: hairPrims.reduce((s, p) => s + p.morphTargets, 0),
  };

  const accessoryRoles = ['accessory_crystal_clip', 'accessory_metal_upper', 'accessory_metal_lower', 'ribbon_upper', 'ribbon_lower'];
  const accessories = accessoryRoles.map((r) => slim(findRole(r))).filter(Boolean);
  const ribbons = accessories.filter((p) => p.category === 'ribbon');
  const ribbonTotals = {
    meshIndex: ribbons[0]?.meshIndex ?? null,
    meshName: ribbons[0]?.meshName ?? null,
    nodeNames: ribbons[0]?.nodeNames ?? [],
    primitives: ribbons.length,
    triangles: ribbons.reduce((s, p) => s + p.triangles, 0),
    vertices: ribbons.reduce((s, p) => s + p.vertices, 0),
    breakdown: ribbons.map((p) => ({ role: p.role, materialName: p.materialName, triangles: p.triangles, vertices: p.vertices })),
    note: 'Spring_04_ribbons shares Neeko_Cloth_Dark_Upper / Neeko_Cloth_Dark_Lower materials + Upper/Lower atlases with the main outfit; it is a separate mesh/node, not a unique material.',
  };
  const metalTotals = {
    upperTriangles: findRole('accessory_metal_upper')?.triangles ?? 0,
    lowerTriangles: findRole('accessory_metal_lower')?.triangles ?? 0,
    totalTriangles: (findRole('accessory_metal_upper')?.triangles ?? 0) + (findRole('accessory_metal_lower')?.triangles ?? 0),
  };

  const runtimeImplications = [
    {
      id: 'all_materials_opaque_double_sided',
      factGrade: 'asset',
      statement: `All ${materials.length} materials are OPAQUE and ${materials.filter((m) => m.doubleSided).length}/${materials.length} are doubleSided; there is no MASK/BLEND hair, so no alpha-cutout bang/hair cards and no hair transparency sorting are required.`,
    },
    {
      id: 'hair_is_multi_primitive_shared_atlas',
      factGrade: 'asset',
      statement: 'Hair geometry is split across two skinned primitives/nodes (Hair mesh 1 prim 0: 8,510 tris; Spring_01_hair mesh 3 prim 0: 24,893 tris) that share one material (Neeko_Hair_00_HAIR) and one texture set. A third primitive (Neeko_Crystal_Clip, 1,592 tris) uses the same hair base/normal/shade atlas under its own material name; any hair-albedo/mask edit also affects the crystal clip region unless UV-masked.',
    },
    {
      id: 'no_tangent_or_extra_vertex_channels',
      factGrade: 'asset',
      statement: `TANGENT attributes: ${attributeUsage.TANGENT ?? 0}/23 primitives; TEXCOORD_1: ${attributeUsage.TEXCOORD_1 ?? 0}/23; COLOR_0: ${attributeUsage.COLOR_0 ?? 0}/23. Hair primitives have only POSITION/NORMAL/TEXCOORD_0/JOINTS_0/WEIGHTS_0 (no vertex tangent), so any strand-anisotropic highlight either approximates the tangent/flow or must derive it from UV/texture sidecar maps.`,
    },
    {
      id: 'hair_uv_full_atlas_shared',
      factGrade: 'measured',
      statement: `Hair UV islands occupy ${hairOcc.occupancyPct}% of the ${UV_SIZE}x${UV_SIZE} grid (UV area sum ${hairOcc.uvAreaSum}); with the crystal clip added, occupancy is ${combinedOcc.occupancyPct}% (UV area sum ${combinedOcc.uvAreaSum}). UV coordinates span nearly the full 0..1 atlas and wrapS/T are REPEAT (sampler 0), so sidecar masks should be authored in the same top-left/glTF UV orientation as the base texture.`,
    },
    {
      id: 'topology_cannot_prove_rendering_alone',
      factGrade: 'inference',
      statement: 'Index/position topology proves the hair is not an alpha-card system: geometry consists of many welded 3D locks with closed components and substantial non-zero principal thickness, and the material has no cutout. It cannot by itself prove whether backfaces are ever visible; doubleSided=true makes the hair robust to open shell boundaries either way.',
    },
  ];

  // Topology interpretation kept separate from raw measurements so fact grades stay clear.
  const metalUpper = findRole('accessory_metal_upper');
  const metalLower = findRole('accessory_metal_lower');
  const hairTopologyInterpretation = {
    factGrades: { geometryCounts: '已核验/资产', interpretation: '推断', openQuestions: '待确认' },
    summary: 'Hair is skinned 3D lock/strand geometry sharing one OPAQUE MToon material; it is not an alpha-cutout/bang card system. Index topology alone shows solid/strand-like welded shells plus open boundaries and non-manifold junctions; doubleSided=true makes open boundaries safe for rendering.',
    measuredFacts: [
      `Index graph (seam splits counted): Hair 278 components (174 single-triangle), 4,228 boundary edges, 0 non-manifold; Spring_01_hair 686 components (374 single-triangle), 11,947 boundary edges, 0 non-manifold.`,
      `Exact-position welded: Hair 4,378 unique positions / 17 components (3 closed, 14 open; 283 boundary edges = 2.2% of 12,856; 85 non-manifold edges); Spring_01_hair 12,711 unique positions / 39 components (8 closed, 31 open; 664 boundary edges = 1.77% of 37,565; 180 non-manifold edges).`,
      `Closed components hold 522 tris (Hair: 192+168+162) and 1,300 tris (Spring_01_hair: 218+214+202+152+150+148+108+108), 1,822 / 33,403 tris = 5.45% of hair triangles.`,
      `Largest welded components have non-flat 2-sigma PCA extents: Hair top-3 = 100.7×65.3×32.2 mm, 133.9×86.7×27.2 mm, 134.2×86.1×27.0 mm; Spring_01_hair largest = 349.5×190.9×99.8 mm (15,565 tris), plus mirrored 148×64×22 mm locks.`,
      `Zero repeated-index triangles, zero zero-area triangles in Hair (1 zero-area triangle in Spring_01_hair), zero duplicate triangles after weld, zero out-of-range indices.`,
      `Hair primitives carry only POSITION/NORMAL/TEXCOORD_0/JOINTS_0/WEIGHTS_0; no TANGENT, TEXCOORD_1, COLOR_0; 0 morph targets; 0.13019 m^2 + 0.84986 m^2 surface area.`,
    ],
    cannotConcludeFromIndexData: [
      'Whether backfaces are actually visible from normal viewer angles (all three hair-atlas primitives are doubleSided, so both sides are rendered).',
      'The exact authoring technique (tube/strand sculpt vs extruded or decimated ribbons); topology is compatible with 3D strand locks but contains open shells and non-manifold junctions.',
      'Whether the open boundaries / non-manifold edges are intentional strand roots/junctions or artifacts of automatic mesh processing.',
    ],
    renderingImplication: 'Do not treat hair as an alpha-card shader problem: opaque MToon, no cutout/transparency; silhouette richness comes from 33,403 tris of geometry. For strand highlights, vertex TANGENT is absent; use a UV-space flow sidecar or a procedural/world approximation. DoubleSided=true is required for current open-shell robustness.',
  };

  const accessoryClassification = [
    {
      category: 'metal',
      presentOnNeeko: true,
      status: 'present',
      assetIds: [
        'mesh[0] body_00001.001 prim[3] material Neeko_Metal_Upper / node Body',
        'mesh[0] body_00001.001 prim[7] material Neeko_Metal_Lower / node Body',
      ],
      primitives: [
        { role: 'accessory_metal_upper', material: 'Neeko_Metal_Upper', triangles: metalUpper?.triangles, vertices: metalUpper?.vertices, weldedComponents: metalUpper?.topology.positionWelded.components.total, closedComponents: metalUpper?.topology.positionWelded.components.closed, boundaryEdges: metalUpper?.topology.positionWelded.boundaryEdges, boundsMm: metalUpper?.positionBounds.sizeMm, boundsMin: metalUpper?.positionBounds.min, boundsMax: metalUpper?.positionBounds.max },
        { role: 'accessory_metal_lower', material: 'Neeko_Metal_Lower', triangles: metalLower?.triangles, vertices: metalLower?.vertices, weldedComponents: metalLower?.topology.positionWelded.components.total, closedComponents: metalLower?.topology.positionWelded.components.closed, boundaryEdges: metalLower?.topology.positionWelded.boundaryEdges, boundsMm: metalLower?.positionBounds.sizeMm, boundsMin: metalLower?.positionBounds.min, boundsMax: metalLower?.positionBounds.max },
      ],
      triangles: metalTotals.totalTriangles,
      evidence: [
        'Asset material names explicitly Neeko_Metal_Upper / Neeko_Metal_Lower [资产]',
        'Metal_Lower: 72.0×59.9×28.8 mm cluster at front waist x 0.006..0.078, y 1.009..1.069, z 0.177..0.206 m; 5 welded shells (2 closed), consistent with belt buckle/hardware [已核验]+[推断]; rendered front_full waist crop shows buckle and dangling charm [实测视觉]',
        'Metal_Upper: 2 open shells, 110.4×531×222.6 mm overall extent on negative-X side (character right); largest shell 31.2×11.1×34.7 mm near y=1.37 m (shoulder/upper-arm), smaller 16.7×21.2×16.7 mm near y=0.853 m (hip/front); consistent with buckles/sliders on the right-side sleeve/hanging harness straps seen in rendered arm crop [已核验]+[推断]',
        'Both use shared upper/lower base+normal+shade atlases, OPAQUE doubleSided MToon; no PBR metallic/roughness factor (metal look is painted+MToon) [已核验]',
      ],
      notes: 'Metal-class geometry is present; exact alloy/physical hard-surface identity is not encoded in glTF. Metal appearance is stylized MToon shading over painted atlases, not a metallic PBR material.',
      confidence: 'high for category (asset/material names + geometry); medium for exact object identity [推断]',
    },
    {
      category: 'crystal-gem',
      presentOnNeeko: true,
      status: 'present (opaque MToon gem-style accent)',
      assetIds: ['mesh[1] head_00039.001 prim[1] material Neeko_Crystal_Clip / node Hair'],
      primitives: [
        { role: 'accessory_crystal_clip', material: 'Neeko_Crystal_Clip', triangles: crystalClip?.triangles, vertices: crystalClip?.vertices, weldedComponents: crystalClip?.topology.positionWelded.components.total, closedComponents: crystalClip?.topology.positionWelded.components.closed, openComponents: crystalClip?.topology.positionWelded.components.open, boundaryEdges: crystalClip?.topology.positionWelded.boundaryEdges, nonManifoldEdges: crystalClip?.topology.positionWelded.nonManifoldEdges, boundsMm: crystalClip?.positionBounds.sizeMm, boundsMin: crystalClip?.positionBounds.min, boundsMax: crystalClip?.positionBounds.max },
      ],
      triangles: crystalClip?.triangles ?? 0,
      evidence: [
        'Material name Neeko_Crystal_Clip; node parent Hair; 1,592 tris / 1,033 verts; 70.8×79.2×82.3 mm at x negative temple region y 1.503..1.582 m [资产/已核验]',
        '3 welded components (2 closed: 556 tris, 308 tris; 1 open: 728 tris, 4 boundary + 2 non-manifold edges); largest extents 41.4×40.1×4.7 mm and 79.5×16.4×4.7 mm, consistent with a layered star ornament/clasp assembly [已核验]+[推断]',
        'Shares hair base/normal/shade atlas with Neeko_Hair_00_HAIR; textureColorSummary over its UV texels: occupancy 0.487% of 512 grid, mean luma 0.3193, 42.01% luma>0.35, 55.02% chroma>0.12 vs hair islands mean luma 0.1218 / 3.43% >0.35; lands on bright colorful painted clip regions (also used to select glTF V orientation) [已核验]',
        'Rendered evidence qa_g3/face_closeup.png and front_full crop show a four-point star hair clip with iridescent blue/green/pink facets and a ring/loop on character right temple [实测视觉]',
        'Material is OPAQUE doubleSided MToon with no transmission/IOR/refraction or dedicated glass shader; it is not a physically glass/crystal material [源码/资产]',
      ],
      notes: 'Crystal/gem-style accent is present as painted opaque MToon geometry. Whether the fictional material is crystal, gem, enamel or resin is not decidable from the asset; the material name says Crystal. No transmission/refraction behavior exists to preserve.',
      confidence: 'high for asset presence; medium for fictional material identity [推断]',
    },
    {
      category: 'plastic-resin',
      presentOnNeeko: false,
      status: 'no distinct plastic/resin asset or material',
      assetIds: [],
      triangles: 0,
      evidence: [
        'No material, mesh, node, or texture name contains plastic/resin/acrylic/lacquer [资产]',
        'All 18 materials are OPAQUE doubleSided MToon (12 with outline); none carries a resin-specific treatment. The only colorful ornament (Crystal_Clip) is named Crystal and shares the hair atlas [资产/已核验]',
      ],
      notes: 'Absent as a separately authored material class. A resin-like gloss cannot be ruled out as an intended look for opaque painted ornaments, but there is no distinct plastic/resin asset to tune. [推断]',
      confidence: 'high for no dedicated asset; N/A for fictional look intent [待确认]',
    },
    {
      category: 'fabric-ribbon',
      presentOnNeeko: true,
      status: 'present (separate mesh, shared Cloth_Dark materials)',
      assetIds: ['mesh[6] body_00142.001 node Spring_04_ribbons (2 primitives sharing Neeko_Cloth_Dark_Upper / Neeko_Cloth_Dark_Lower)'],
      primitives: [
        { role: 'ribbon_upper', material: 'Neeko_Cloth_Dark_Upper', triangles: ribbons.find((p) => p.role === 'ribbon_upper')?.triangles, vertices: ribbons.find((p) => p.role === 'ribbon_upper')?.vertices, weldedComponents: ribbons.find((p) => p.role === 'ribbon_upper')?.topology.positionWelded.components.total, closedComponents: ribbons.find((p) => p.role === 'ribbon_upper')?.topology.positionWelded.components.closed, boundaryEdges: ribbons.find((p) => p.role === 'ribbon_upper')?.topology.positionWelded.boundaryEdges, boundsMm: ribbons.find((p) => p.role === 'ribbon_upper')?.positionBounds.sizeMm, boundsMin: ribbons.find((p) => p.role === 'ribbon_upper')?.positionBounds.min, boundsMax: ribbons.find((p) => p.role === 'ribbon_upper')?.positionBounds.max },
        { role: 'ribbon_lower', material: 'Neeko_Cloth_Dark_Lower', triangles: ribbons.find((p) => p.role === 'ribbon_lower')?.triangles, vertices: ribbons.find((p) => p.role === 'ribbon_lower')?.vertices, weldedComponents: ribbons.find((p) => p.role === 'ribbon_lower')?.topology.positionWelded.components.total, closedComponents: ribbons.find((p) => p.role === 'ribbon_lower')?.topology.positionWelded.components.closed, boundaryEdges: ribbons.find((p) => p.role === 'ribbon_lower')?.topology.positionWelded.boundaryEdges, boundsMm: ribbons.find((p) => p.role === 'ribbon_lower')?.positionBounds.sizeMm, boundsMin: ribbons.find((p) => p.role === 'ribbon_lower')?.positionBounds.min, boundsMax: ribbons.find((p) => p.role === 'ribbon_lower')?.positionBounds.max },
      ],
      triangles: ribbonTotals.triangles,
      evidence: [
        'Separate mesh[6] body_00142.001 under node Spring_04_ribbons; 2 primitives 426 + 154 = 580 tris (324 + 122 = 446 verts) [已核验] — task-specified 426+154 confirmation holds',
        'Primitive 0 uses Neeko_Cloth_Dark_Upper (426 tris, 324 verts, 5 welded comps incl 2 closed, 12 boundary edges, 0 non-manifold); bounds 1,178.4×392.8×144.1 mm spanning x ±0.58 m across shoulders/arms at y 0.911..1.304 m [已核验]',
        'Primitive 1 uses Neeko_Cloth_Dark_Lower (154 tris, 122 verts, 2 welded comps incl 1 closed, 4 boundary edges, 0 non-manifold); bounds 467.9×480.8×144.1 mm spanning y 0.537..1.018 m (long hanging tails at sides/back) [已核验]',
        'Materials/texture sets are shared with the main outfit (no unique ribbon material or atlas); the node name Spring_04_ribbons is the only semantic label [资产]',
        'Rendered front_full/left_45 show dark hanging strap ends/ribbons near the arms and waist [实测视觉]',
      ],
      notes: 'Fabric/ribbon geometry is present and independently rigged/skinned (spring bone named Spring_04_ribbons), but visually and materially it is dark cloth sharing outfit atlases. Fiber type (silk/satin/synthetic) is not encoded; fabric origin is inferred from naming, thin-shell topology and visual appearance. [推断]',
      confidence: 'high for mesh/tri counts/material sharing; medium for physical fiber identity [推断]',
    },
    {
      category: 'pearl-ceramic',
      presentOnNeeko: false,
      status: 'absent (no dedicated asset/material)',
      assetIds: [],
      triangles: 0,
      evidence: [
        'No material, mesh, node or embedded image name contains pearl/ceramic/porcelain; no dedicated pearl/ceramic texture slot among the 12 embedded PNGs [资产]',
        'All 18 materials are MToon over 4 base atlases (Upper/Lower/Hair/Head); small bright dots/studs in renders are baked into shared atlases or part of Metal_* geometry [已核验/推断]',
      ],
      notes: 'Absent at asset level. Tiny painted specular dots could resemble pearls/studs in renders, but there is no separate pearl/ceramic material or geometry to control. [推断]',
      confidence: 'high for no dedicated asset; N/A for painted dots [已核验/推断]',
    },
  ];

  // Full report.
  const report = {
    schemaVersion: 1,
    generatedBy: 'apps/rendering-lab/experiments/anime-material-lab/scripts/asset-audit.mjs',
    factGradeConvention: 'Numbers emitted by this script are asset-audit measurements ([已核验]/[实测]/[资产]); interpretations in ASSET_FACTS.md carry explicit [推断]/[待确认] labels.',
    source: {
      vrm: portable(opts.vrm),
      vrmSizeBytes: buf.length,
      vrmSha256: crypto.createHash('sha256').update(buf).digest('hex'),
      glbVersion: version,
      declaredLength,
      generator: g.asset?.generator ?? null,
      gltfVersion: g.asset?.version ?? null,
      extensionsUsed: g.extensionsUsed ?? [],
      specMask: portable(opts.specMask),
      texturesDir: portable(opts.texturesDir),
      cacheDir: portable(opts.cacheDir),
    },
    counts: {
      meshes: g.meshes.length,
      primitives: globalPrims,
      nodes: g.nodes.length,
      materials: materials.length,
      images: g.images?.length ?? 0,
      textures: g.textures?.length ?? 0,
      totalTriangles: globalTris,
      totalVertices: globalVerts,
    },
    attributeUsage,
    materialSummary,
    focus: {
      hair: { totals: hairTotals, primitives: hairReport, topologyInterpretation: hairTopologyInterpretation },
      accessories,
      accessoryClassification,
      summaries: {
        ribbonTotals,
        metalTotals,
        crystalClipTriangles: crystalClip?.triangles ?? 0,
        hairAndClipPrimitivesSharingHairAtlas: 3,
      },
    },
    hairTextureAudit: hairTexelDetailed,
    runtimeImplications,
    allPrimitives: allPrims.map((p) => {
      const s = slim(p);
      return s;
    }),
  };

  // Merge map statistics produced by build-hair-maps.py when available.
  if (opts.hairMapStats && fs.existsSync(opts.hairMapStats)) {
    report.hairMaps = JSON.parse(fs.readFileSync(opts.hairMapStats, 'utf8'));
    report.hairMaps.sourceFile = portable(opts.hairMapStats);
  } else {
    report.hairMaps = null;
    report.hairMapsNote = 'hair map stats not found; run build-hair-maps.py (or pass --hair-map-stats), then rerun asset-audit.mjs to merge';
  }

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n');

  // Console summary.
  console.log(`Asset audit written: ${portable(opts.out)}`);
  console.log(`VRM: ${portable(opts.vrm)} (${buf.length} bytes), ${globalTris} tris, ${materials.length} materials (OPAQUE=${allSameAlpha}, doubleSided=${allDoubleSided})`);
  for (const p of allPrims.filter((x) => x.category || x.role)) {
    const t = p.topology.positionWelded.components;
    console.log(`  [${p.role ?? '-'}] ${p.meshName} prim ${p.primitiveIndex} "${p.materialName}": tris=${p.triangles} verts=${p.vertices} uvOcc(later) built: indexedComps=${p.topology.indexed.components.total} weldedComps=${t.total} closed/open=${t.closed}/${t.open} boundaryEdges=${p.topology.positionWelded.boundaryEdges} nonManifold=${p.topology.positionWelded.nonManifoldEdges}`);
  }
  console.log(`  Hair UV occupancy (512): ${hairOcc.occupancyPct}% (uvAreaSum ${hairOcc.uvAreaSum}); +clip: ${combinedOcc.occupancyPct}%`);
  console.log(`  Orientation selected: ${hairTexelDetailed.selectedOrientation} (${orientationRationale})`);
  console.log(`  Hair base luma mean=${baseMetrics.meanLuminance} blueDom=${baseMetrics.blueDominantPct}% darkBlue=${baseMetrics.darkBluePct}%`);
  console.log(`  Spec mask luma mean=${specMaskStats.mean} >0.5=${specMaskStats.pctAbove_0_50}% >0.7=${specMaskStats.pctAbove_0_70}% >0.85=${specMaskStats.pctAbove_0_85}%; corr(base,spec)=${correlationBaseSpec}; corr(shade,spec)=${shadeCorrelation}; corr(base,shade)=${baseShadeCorrelation}`);
  console.log(`  hairMaps merged: ${report.hairMaps ? 'yes' : 'no (run build-hair-maps.py then rerun)'}`);
}

main();
