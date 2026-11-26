import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultFillerManifestCandidates,
  FillerRouter,
  loadFillerManifest,
  type VoiceFillerEntry,
} from '../voice/filler-router.js';
import { VoiceServerMessageSchema, type VoiceBodyState } from '@neeko/protocol';

const bodyState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

const entries: VoiceFillerEntry[] = [
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞，我马上看看……',
    durationMs: 900,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm?v=abcd1234',
    byteLength: 43_200,
  },
];

const originalDistDir = process.env.NEEKO_CLIENT_DIST_DIR;

afterEach(() => {
  if (originalDistDir === undefined) {
    delete process.env.NEEKO_CLIENT_DIST_DIR;
  } else {
    process.env.NEEKO_CLIENT_DIST_DIR = originalDistDir;
  }
});

describe('FillerRouter — cloud dist manifest resolution & route reasons', () => {
  it('prefers NEEKO_CLIENT_DIST_DIR and still includes dist + public candidates', () => {
    const cwd = path.resolve('/opt/neeko/apps/gateway');
    const distDir = path.resolve('/opt/neeko/apps/client/dist');
    const candidates = defaultFillerManifestCandidates({ NEEKO_CLIENT_DIST_DIR: distDir }, cwd);
    expect(candidates[0]).toBe(path.join(distDir, 'audio/fillers/manifest.json'));
    expect(candidates).toContain(
      path.resolve(cwd, 'apps/client/dist/audio/fillers/manifest.json'),
    );
    expect(candidates).toContain(
      path.resolve(cwd, '../client/dist/audio/fillers/manifest.json'),
    );
    expect(candidates).toContain(
      path.resolve(cwd, '../client/public/audio/fillers/manifest.json'),
    );
    expect(new Set(candidates).size).toBe(candidates.length);
  });

  it('loads manifest from NEEKO_CLIENT_DIST_DIR when only dist/ exists (all-in-one cloud layout)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-fillers-'));
    fs.mkdirSync(path.join(dir, 'audio/fillers'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'audio/fillers/manifest.json'),
      JSON.stringify(entries),
      'utf8',
    );
    process.env.NEEKO_CLIENT_DIST_DIR = dir;
    expect(loadFillerManifest()).toHaveLength(1);
  });

  it('labels every skip branch with an explicit fillerRouteReason', () => {
    const router = new FillerRouter({ entries });
    expect(router.route('我今天好难受，压力好大', bodyState).reason).toBe('skip_negative');
    expect(router.route('你好呀', bodyState).reason).toBe('skip_greeting');
    expect(router.route('停', bodyState).reason).toBe('skip_short');

    const emptyRouter = new FillerRouter({ entries: [] });
    expect(emptyRouter.route('帮我看看这个 PR', bodyState).reason).toBe('skip_no_manifest');

    const emitted = router.route('帮我看看这个 PR', bodyState);
    expect(emitted.reason).toBe('emitted');
    expect(emitted.path).toBe('B');
  });

  it('skips one beat once every eligible filler is cooling down, then restarts rotation', () => {
    const router = new FillerRouter({ entries, cooldownTurns: 1 });
    expect(router.route('帮我看看这个 PR', bodyState).reason).toBe('emitted');
    expect(router.route('帮我看看这个 PR', bodyState).reason).toBe('skip_cooldown');
    expect(router.route('帮我看看这个 PR', bodyState).reason).toBe('emitted');
  });

  it('keeps fillerRouteReason optional/backward compatible in the server protocol', () => {
    const legacy = {
      type: 'voice.assistant.filler',
      turnId: 3,
      fillerId: 'confirm_01',
      text: '好嘞',
      directive: { mood: 'happy' },
      audioUrl: '/audio/fillers/confirm_01.pcm',
    };
    expect(VoiceServerMessageSchema.safeParse(legacy).success).toBe(true);
    expect(
      VoiceServerMessageSchema.safeParse({ ...legacy, fillerRouteReason: 'emitted' }).success,
    ).toBe(true);
    expect(
      VoiceServerMessageSchema.safeParse({ ...legacy, fillerRouteReason: 'skip_magic' }).success,
    ).toBe(false);
  });
});
