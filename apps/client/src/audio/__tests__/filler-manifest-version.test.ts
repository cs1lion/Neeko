import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';

const manifestPath = path.resolve(process.cwd(), 'apps/client/public/audio/fillers/manifest.json');
const scriptPath = path.resolve(process.cwd(), 'scripts/bake-voice-fillers.mjs');

interface ManifestEntry {
  id: string;
  durationMs: number;
  audioUrl: string;
  byteLength: number;
}

function hash8(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

describe('Baked filler manifest — content-hash cache busting & Fish speed prosody', () => {
  it('ships all 20 fillers with `?v=<8-char content hash>` URLs (bypasses max-age=604800)', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestEntry[];
    expect(manifest).toHaveLength(20);

    for (const entry of manifest) {
      expect(entry.audioUrl).toMatch(/^\/audio\/fillers\/[a-z0-9_]+\.pcm\?v=[0-9a-f]{8}$/);
      expect(entry.durationMs).toBeGreaterThanOrEqual(400);
      expect(entry.durationMs).toBeLessThan(6_000);

      const pcmPath = path.resolve(
        process.cwd(),
        'apps/client/public',
        entry.audioUrl.replace(/^\//, '').split('?')[0]!,
      );
      const bytes = fs.readFileSync(pcmPath);
      expect(entry.byteLength).toBe(bytes.byteLength);
      expect(entry.audioUrl.split('?v=')[1]).toBe(hash8(bytes));
    }
  });

  it('bake script forwards NEEKO_FISH_SPEED through prosody.speed with volume 0', () => {
    const source = fs.readFileSync(scriptPath, 'utf8');
    expect(source).toMatch(/NEEKO_FISH_SPEED/);
    expect(source).toMatch(/prosody:\s*\{\s*speed,\s*volume:\s*0\s*\}/);
    expect(source).toMatch(/latency:\s*'balanced'/);
    expect(source).toMatch(/buildFillerAudioUrl/);
  });
});
