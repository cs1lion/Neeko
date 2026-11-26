import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFillerAudioUrl } from './lib/filler-audio-url.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(REPO_ROOT, 'apps', 'client', 'public', 'audio', 'fillers');
const MANIFEST_PATH = path.join(OUTPUT_DIR, 'manifest.json');

const SAMPLE_RATE_HZ = 24_000;
const INTER_REQUEST_DELAY_MS = 650;
const RETRY_BASE_DELAYS_MS = [1_200, 2_500, 4_000];
const TARGET_RMS = 32_768 * Math.pow(10, -18 / 20); // ~-18 dBFS
const DEFAULT_FISH_SPEED = 1.15;
const MIN_FISH_SPEED = 0.5;
const MAX_FISH_SPEED = 2.0;

/** Keep in sync with `apps/gateway/src/voice/tts-fish.ts#resolveFishSpeechSpeed`. */
function resolveFishSpeechSpeed(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_FISH_SPEED;
  const value = Number.parseFloat(String(raw).trim());
  if (!Number.isFinite(value)) return DEFAULT_FISH_SPEED;
  return Math.min(MAX_FISH_SPEED, Math.max(MIN_FISH_SPEED, value));
}

const FILLER_SPECS = [
  // curious (5)
  { id: 'curious_01', category: 'curious', text: '诶？让我想想哦……', mood: 'neutral', vfx: 'vfx_question', outfitFilter: null },
  { id: 'curious_02', category: 'curious', text: '唔，这个问题嘛……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_03', category: 'curious', text: '等我捋一下思路哦……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_04', category: 'curious', text: '嗯哼，我看看啊……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'curious_05', category: 'curious', text: '稍等一下下哦……', mood: 'neutral', vfx: null, outfitFilter: null },
  // playful (5)
  { id: 'playful_01', category: 'playful', text: '诶——你这么说的话……', mood: 'smirk', vfx: null, outfitFilter: null },
  { id: 'playful_02', category: 'playful', text: '嘿嘿，这题我知道一点点……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'playful_03', category: 'playful', text: '哎呀，你又考我啦……', mood: 'pout', vfx: 'vfx_question', outfitFilter: null },
  { id: 'playful_04', category: 'playful', text: '唔，让实习生认真想想……', mood: 'neutral', vfx: null, outfitFilter: 'work' },
  { id: 'playful_05', category: 'playful', text: '哦？听起来挺有意思的……', mood: 'happy', vfx: null, outfitFilter: null },
  // confirm (5)
  { id: 'confirm_01', category: 'confirm', text: '好嘞，我马上看看……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_02', category: 'confirm', text: '收到！等我一秒……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_03', category: 'confirm', text: '没问题，让我想想怎么弄……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'confirm_04', category: 'confirm', text: '嗯嗯，交给我来看看……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_05', category: 'confirm', text: '好的哦，马上就来……', mood: 'happy', vfx: null, outfitFilter: null },
  // off_duty_chill (5)
  { id: 'chill_01', category: 'off_duty_chill', text: '嗯……我想想啊……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_02', category: 'off_duty_chill', text: '哈啊，等我缓一秒……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_03', category: 'off_duty_chill', text: '哦对，说到这个……', mood: 'happy', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_04', category: 'off_duty_chill', text: '唔，我觉得嘛……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_05', category: 'off_duty_chill', text: '让我想想怎么跟你说……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
];

function loadEnvIntoProcess() {
  const envPath = path.join(REPO_ROOT, '.env');
  if (!fsSync.existsSync(envPath)) return;
  for (const line of fsSync.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Trim leading/trailing digital silence, normalize RMS loudness (~-18 dBFS),
 * apply anti-clipping limiter, and smooth 15ms fade-in / 40ms fade-out.
 */
function processPcm24Le(rawBuf) {
  const evenLen = rawBuf.byteLength - (rawBuf.byteLength % 2);
  if (evenLen <= 0) {
    throw new Error('Empty PCM buffer returned from TTS');
  }

  const samples = new Int16Array(
    rawBuf.buffer,
    rawBuf.byteOffset,
    evenLen / 2,
  );

  const silenceThreshold = 260;
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) >= silenceThreshold) {
      if (first === -1) first = i;
      last = i;
    }
  }

  const startIdx = first === -1 ? 0 : Math.max(0, first - Math.round(SAMPLE_RATE_HZ * 0.02));
  const endIdx =
    last === -1 ? samples.length : Math.min(samples.length, last + Math.round(SAMPLE_RATE_HZ * 0.04));

  const trimmed = samples.subarray(startIdx, Math.max(startIdx + 1, endIdx));
  let sumSq = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    sumSq += trimmed[i] * trimmed[i];
  }
  const rms = Math.sqrt(sumSq / trimmed.length);
  const gain = rms > 60 ? Math.min(2.4, Math.max(0.45, TARGET_RMS / rms)) : 1.0;

  const out = new Int16Array(trimmed.length);
  const fadeInSamples = Math.min(trimmed.length, Math.round(SAMPLE_RATE_HZ * 0.015));
  const fadeOutSamples = Math.min(trimmed.length, Math.round(SAMPLE_RATE_HZ * 0.04));

  for (let i = 0; i < trimmed.length; i += 1) {
    let val = trimmed[i] * gain;
    if (i < fadeInSamples) {
      val *= i / Math.max(1, fadeInSamples);
    }
    const tailRemaining = trimmed.length - 1 - i;
    if (tailRemaining < fadeOutSamples) {
      val *= tailRemaining / Math.max(1, fadeOutSamples);
    }
    if (val > 31_800) val = 31_800;
    if (val < -31_800) val = -31_800;
    out[i] = Math.round(val);
  }

  return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}

async function synthesizeFishHttp(text, { apiKey, voiceId, model, httpUrl, speed }) {
  for (let attempt = 0; attempt <= RETRY_BASE_DELAYS_MS.length; attempt += 1) {
    const res = await fetch(httpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        model,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text,
        reference_id: voiceId,
        format: 'pcm',
        sample_rate: SAMPLE_RATE_HZ,
        chunk_length: 200,
        latency: 'balanced',
        prosody: { speed, volume: 0 },
      }),
    });

    if (res.status === 429 && attempt < RETRY_BASE_DELAYS_MS.length) {
      const jitter = Math.floor(Math.random() * 400);
      const waitMs = RETRY_BASE_DELAYS_MS[attempt] + jitter;
      console.warn(`[bake-fillers] HTTP 429 rate-limited, backing off ${waitMs}ms (attempt ${attempt + 1}/3)`);
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Fish HTTP ${res.status}: ${errBody.slice(0, 160)}`);
    }

    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }
  throw new Error('Exhausted Fish HTTP 429 retries');
}

async function main() {
  const force = process.argv.includes('--force');
  loadEnvIntoProcess();

  const apiKey = process.env.NEEKO_TTS_API_KEY?.trim() || '';
  const voiceId = process.env.NEEKO_TTS_VOICE_ID?.trim() || '';
  const model = process.env.NEEKO_FISH_MODEL?.trim() || 's2.1-pro-free';
  const httpUrl = process.env.NEEKO_FISH_HTTP_URL?.trim() || 'https://api.fish.audio/v1/tts';
  const speed = resolveFishSpeechSpeed(process.env.NEEKO_FISH_SPEED?.trim());

  if (!apiKey || !voiceId) {
    throw new Error('Missing NEEKO_TTS_API_KEY or NEEKO_TTS_VOICE_ID in environment / .env');
  }
  console.log(`[bake-fillers] model=${model} speed=${speed} sampleRate=${SAMPLE_RATE_HZ} force=${force}`);

  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const manifest = [];
  let synthesizedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < FILLER_SPECS.length; i += 1) {
    const spec = FILLER_SPECS[i];
    const pcmPath = path.join(OUTPUT_DIR, `${spec.id}.pcm`);
    const exists = fsSync.existsSync(pcmPath);

    let pcmBuf;
    if (exists && !force) {
      pcmBuf = await fs.readFile(pcmPath);
      if (pcmBuf.byteLength > 0) {
        skippedCount += 1;
        const durationMs = Math.round((pcmBuf.byteLength / (SAMPLE_RATE_HZ * 2)) * 1000);
        console.log(`[skip] ${spec.id}.pcm (${pcmBuf.byteLength} bytes, ${durationMs}ms)`);
        manifest.push({
          id: spec.id,
          category: spec.category,
          text: spec.text,
          durationMs,
          mood: spec.mood,
          vfx: spec.vfx,
          outfitFilter: spec.outfitFilter,
          audioUrl: buildFillerAudioUrl(spec.id, pcmBuf),
          byteLength: pcmBuf.byteLength,
        });
        continue;
      }
    }

    const rawBuf = await synthesizeFishHttp(spec.text, { apiKey, voiceId, model, httpUrl, speed });
    pcmBuf = processPcm24Le(rawBuf);
    await fs.writeFile(pcmPath, pcmBuf);
    synthesizedCount += 1;

    const durationMs = Math.round((pcmBuf.byteLength / (SAMPLE_RATE_HZ * 2)) * 1000);
    if (pcmBuf.byteLength === 0 || durationMs < 400) {
      throw new Error(`Empty or implausibly short filler ${spec.id} (${pcmBuf.byteLength} bytes, ${durationMs}ms)`);
    }
    console.log(
      `[baked] ${spec.id}.pcm (${synthesizedCount}/${FILLER_SPECS.length}) -> ${pcmBuf.byteLength} bytes (${durationMs}ms)`,
    );

    manifest.push({
      id: spec.id,
      category: spec.category,
      text: spec.text,
      durationMs,
      mood: spec.mood,
      vfx: spec.vfx,
      outfitFilter: spec.outfitFilter,
      audioUrl: buildFillerAudioUrl(spec.id, pcmBuf),
      byteLength: pcmBuf.byteLength,
    });

    if (i < FILLER_SPECS.length - 1) {
      await sleep(INTER_REQUEST_DELAY_MS);
    }
  }

  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const totalBytes = manifest.reduce((acc, m) => acc + m.byteLength, 0);
  const durations = manifest.map((m) => m.durationMs);
  console.log(
    `[done] ${manifest.length} fillers ready (baked=${synthesizedCount}, skipped=${skippedCount}, totalBytes=${totalBytes}, minMs=${Math.min(...durations)}, maxMs=${Math.max(...durations)})`,
  );
}

main().catch((err) => {
  console.error('[bake-fillers] failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
