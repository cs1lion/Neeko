import { NEEKO_BASELINE_PROFILE, type RenderingProfile } from '@neeko/rendering-core';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  appendLightingPreset,
  appendProfileSlot,
  createSavedLightingPreset,
  createSavedProfileSlot,
  MAX_SAVED_ITEMS,
  parseLightingPresetList,
  parseProfileSlotList,
  serializeLightingPresetList,
  serializeProfileSlotList,
} from '../lab-presets.js';
import { collectLabTextureRows } from '../texture-inspector.js';

describe('lab saved lighting presets', () => {
  it('round-trips lighting presets and deep-clones lighting state', () => {
    const preset = createSavedLightingPreset('夜景轮廓', NEEKO_BASELINE_PROFILE.lighting, true, {
      id: 'light_1',
      savedAt: '2026-12-14T00:00:00.000Z',
    });
    expect(preset.name).toBe('夜景轮廓');
    const raw = serializeLightingPresetList([preset]);
    const parsed = parseLightingPresetList(raw);
    expect(parsed).toEqual([preset]);
    // Mutating the source profile does not mutate the saved snapshot.
    const mutable = JSON.parse(JSON.stringify(NEEKO_BASELINE_PROFILE.lighting)) as {
      keyLight: { azimuthDeg: number };
    };
    const snapshot = createSavedLightingPreset('x', mutable as RenderingProfile['lighting'], false, {
      id: 'light_2',
    });
    mutable.keyLight.azimuthDeg = 123;
    expect(snapshot.lighting.keyLight.azimuthDeg).toBe(36);
  });

  it('drops malformed persisted entries and enforces the max slot count', () => {
    expect(parseLightingPresetList(null)).toEqual([]);
    expect(parseLightingPresetList('not json')).toEqual([]);
    expect(parseLightingPresetList('{"a":1}')).toEqual([]);
    const good = createSavedLightingPreset('ok', NEEKO_BASELINE_PROFILE.lighting, true, { id: 'ok' });
    const mixed = JSON.stringify([
      good,
      { id: 'bad', name: 'x', savedAt: '' },
      { id: 'bad2', name: 'x', savedAt: '', lighting: { keyLight: {} } },
    ]);
    expect(parseLightingPresetList(mixed).map((p) => p.id)).toEqual(['ok']);

    let list = [] as ReturnType<typeof parseLightingPresetList>;
    for (let i = 0; i < MAX_SAVED_ITEMS + 3; i++) {
      list = appendLightingPreset(
        list,
        createSavedLightingPreset(`p${i}`, NEEKO_BASELINE_PROFILE.lighting, true, { id: `p${i}` }),
      );
    }
    expect(list).toHaveLength(MAX_SAVED_ITEMS);
    expect(list[0]!.id).toBe('p3');
    expect(list[list.length - 1]!.id).toBe(`p${MAX_SAVED_ITEMS + 2}`);
    // Upsert replaces same id instead of duplicating.
    const replaced = appendLightingPreset(list, createSavedLightingPreset('new', NEEKO_BASELINE_PROFILE.lighting, false, { id: 'p5' }));
    expect(replaced.filter((p) => p.id === 'p5')).toHaveLength(1);
    expect(replaced.find((p) => p.id === 'p5')!.name).toBe('new');
  });
});

describe('lab saved profile slots', () => {
  it('validates profiles through the v1.0 schema and round-trips slots', () => {
    const custom: RenderingProfile = {
      ...NEEKO_BASELINE_PROFILE,
      name: 'custom-warm',
      lighting: {
        ...NEEKO_BASELINE_PROFILE.lighting,
        keyLight: { ...NEEKO_BASELINE_PROFILE.lighting.keyLight, azimuthDeg: -60 },
      },
    };
    const slot = createSavedProfileSlot(custom, { id: 'slot_1', name: '暖光侧逆', savedAt: '2026-12-14T00:00:00.000Z' });
    const parsed = parseProfileSlotList(serializeProfileSlotList([slot]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.name).toBe('暖光侧逆');
    expect(parsed[0]!.profile.lighting.keyLight.azimuthDeg).toBe(-60);

    const mixed = JSON.stringify([
      slot,
      { id: 'broken', name: 'bad', profile: { version: '9.9', name: 'nope' } },
      { id: '', name: 'no-id', profile: custom },
    ]);
    expect(parseProfileSlotList(mixed).map((s) => s.id)).toEqual(['slot_1']);

    const replaced = appendProfileSlot(parsed, { ...slot, name: 'renamed' });
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.name).toBe('renamed');
  });
});

describe('texture inspector collection', () => {
  it('dedupes textures by identity, records slots/material counts/colorspace and sidecars', () => {
    const shared = new THREE.Texture({ width: 2048, height: 2048 } as unknown as HTMLImageElement);
    shared.name = 'Upper_Desktop_2K';
    shared.colorSpace = THREE.SRGBColorSpace;
    shared.flipY = false;
    const normal = new THREE.Texture({ width: 1024, height: 1024 } as unknown as HTMLImageElement);
    normal.name = 'Upper_Normal_1K';
    normal.colorSpace = THREE.NoColorSpace;
    const sidecar = new THREE.Texture({ width: 64, height: 64 } as unknown as HTMLImageElement);
    sidecar.name = 'neeko_face_sdf';

    const matA = Object.assign(new THREE.MeshBasicMaterial(), {
      name: 'MatA',
      map: shared,
      normalMap: normal,
    });
    const matB = Object.assign(new THREE.MeshBasicMaterial(), {
      name: 'MatB',
      map: shared,
      shadeMultiplyTexture: shared,
    });
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), matA));
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), matB));

    const rows = collectLabTextureRows(scene, { faceSdfTexture: sidecar });
    expect(rows.map((r) => r.name)).toEqual(['Upper_Desktop_2K', 'Upper_Normal_1K', 'neeko_face_sdf']);

    const desktop = rows[0]!;
    expect(desktop.source).toBe('embedded');
    expect(desktop.width).toBe(2048);
    expect(desktop.height).toBe(2048);
    expect(desktop.colorSpace).toBe('sRGB');
    expect(desktop.flipY).toBe(false);
    expect(desktop.slots).toEqual(['map', 'shadeMultiplyTexture']);
    expect(desktop.materialCount).toBe(2);
    expect(desktop.thumbnailDataUrl).toBeNull(); // no DOM in Node test environment

    const normalRow = rows.find((r) => r.name === 'Upper_Normal_1K')!;
    expect(normalRow.colorSpace).toBe('Linear');
    expect(normalRow.slots).toEqual(['normalMap']);
    expect(normalRow.materialCount).toBe(1);

    const sidecarRow = rows.find((r) => r.name === 'neeko_face_sdf')!;
    expect(sidecarRow.source).toBe('sidecar');
    expect(sidecarRow.slots).toEqual(['sidecar:faceSdf']);
    expect(sidecarRow.colorSpace).toBe('Linear');
  });
});
