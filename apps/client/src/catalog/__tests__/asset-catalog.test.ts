import type { VRMAnimation } from '@pixiv/three-vrm-animation';
import { describe, expect, it } from 'vitest';
import {
  buildDynamicMotionSlotOptions,
  buildDynamicStageDanceOptions,
  deriveShortCode,
  parseLive2DSetManifest,
  parseVrmManifest,
  RENDERING_PROFILE_CATALOG,
} from '../asset-catalog.js';

const FAKE_ANIM = {} as VRMAnimation;

describe('Dynamic Asset Catalog', () => {
  it('parses VRM manifest dynamically, deduplicates ids, computes sizeMb, and appends sample model', () => {
    const parsed = parseVrmManifest({
      default: 'summer-v4',
      models: [
        {
          id: 'v3',
          label: 'Neeko v3',
          shortLabel: 'Neeko v3（默认）',
          url: '/models/neeko_v3.vrm',
          sizeMb: 23.4,
        },
        {
          id: 'summer-v4',
          label: 'Neeko Summer v4',
          url: '/models/neeko_summer_v4.vrm',
          bytes: 15 * 1024 * 1024,
        },
        {
          id: 'summer-v4',
          label: 'Duplicate Should Be Ignored',
          url: '/models/dup.vrm',
        },
      ],
    });

    expect(parsed.defaultId).toBe('summer-v4');
    expect(parsed.entries.map((e) => e.id)).toEqual(['v3', 'summer-v4', 'sample']);
    expect(parsed.entries[1]?.sizeMb).toBe(15);
    expect(parsed.entries[1]?.filename).toBe('neeko_summer_v4.vrm');
  });

  it('falls back cleanly to bundled VRM and Live2D catalogs when manifest payload is invalid', () => {
    const vrm = parseVrmManifest(null);
    expect(vrm.defaultId).toBe('v3');
    expect(vrm.entries.some((e) => e.id === 'v3')).toBe(true);
    expect(vrm.entries.some((e) => e.id === 'g7')).toBe(true);
    expect(vrm.entries.some((e) => e.id === 'sample')).toBe(true);

    const live2d = parseLive2DSetManifest('invalid');
    expect(live2d.defaultId).toBe('v3');
    expect(live2d.sets.map((s) => s.id)).toEqual(['v3', 'classic-v2']);
  });

  it('discovers newly added Live2D character sets from sets.json with crisp short codes', () => {
    const parsed = parseLive2DSetManifest({
      default: 'maid-v4',
      sets: [
        { id: 'v3', label: 'Neeko v3', assetBaseUrl: '/neeko-assets/v3', character: 'Neeko v3' },
        {
          id: 'maid-v4',
          label: '女仆装 v4',
          assetBaseUrl: '/neeko-assets/maid-v4',
          character: 'Neeko Maid',
        },
      ],
    });

    expect(parsed.defaultId).toBe('maid-v4');
    expect(parsed.sets).toHaveLength(2);
    expect(parsed.sets[1]?.shortCode).toBe('v4');
    expect(deriveShortCode('classic-v2', '经典 v2')).toBe('v2');
  });

  it('discovers both manifest stage dances and user-dropped custom VRMA animations dynamically', () => {
    const lib = {
      animations: new Map<string, VRMAnimation>([
        ['idle', FAKE_ANIM],
        ['cat_ear_pose', FAKE_ANIM],
        ['dance_gokuraku', FAKE_ANIM],
        ['dance_bad_apple', FAKE_ANIM],
        ['my_custom_spin', FAKE_ANIM],
      ]),
      loopByKey: new Map<string, boolean>(),
    };

    const dances = buildDynamicStageDanceOptions(lib, ['dance_gokuraku']);
    expect(dances).toEqual([
      { id: 'dance_gokuraku', label: '极乐净土', isCustom: false },
      { id: 'dance_bad_apple', label: 'bad apple', isCustom: false },
      { id: 'my_custom_spin', label: 'my custom spin', isCustom: true },
    ]);

    const motions = buildDynamicMotionSlotOptions(lib);
    expect(motions.some((m) => m.id === 'cat_ear_pose' && m.label === '猫耳招牌' && m.loaded)).toBe(
      true,
    );
    expect(RENDERING_PROFILE_CATALOG.length).toBeGreaterThanOrEqual(5);
  });
});
