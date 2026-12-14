import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { GovernedBrain } from '../governed-brain.js';
import { SqliteBrainStore } from '../brain-store.js';

class CuePersonaProvider implements PersonaExpressionProvider {
  public readonly providerId = 'cue-test-persona';
  public calls = 0;

  constructor(private readonly cue: Record<string, unknown>) {}

  public async express(_input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
    this.calls += 1;
    return {
      utterance: '好啦，这就来～',
      channel: 'im',
      priority: 'normal',
      performanceCue: this.cue,
    } as PersonaExpressionOutput;
  }
}

describe('M4.3 IM Stage B performanceCue guard + outbox metadata wiring', () => {
  const dirs: string[] = [];
  const brains: GovernedBrain[] = [];

  afterEach(async () => {
    for (const brain of brains.splice(0)) await brain.stop().catch(() => undefined);
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  async function setup(provider: CuePersonaProvider) {
    const clock = createFixedClock('2026-12-14T15:00:00.000Z');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-perf-cue-'));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'memory'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'perf-cue-wiring',
      personaProvider: provider,
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    await brain.start();
    brains.push(brain);
    return { brain, brainStore, clock };
  }

  it('normalizes a valid IM performanceCue and exposes it on dispatched outbox metadata', async () => {
    const provider = new CuePersonaProvider({
      mood: 'cheerful',
      gaze: 'avoid',
      gesture: 'wave',
      foleyCategory: 'emotion_giggle',
      fitPolicy: 'fit_audio',
      anticipationMs: 120,
    });
    const { brain, brainStore, clock } = await setup(provider);

    await brain.enqueueEvent({
      id: 'evt_perf_cue_valid',
      source: 'user_im',
      idempotencyKey: 'perf-cue:valid:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '跟我打个招呼吧', channelId: 'im_test' },
    });
    await brain.flush();

    expect(provider.calls).toBe(1);
    const outbox = brainStore.listRecentOutbox(5);
    expect(outbox).toHaveLength(1);
    const cue = outbox[0]?.metadata?.performanceCue as Record<string, unknown>;
    expect(cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      gaze: 'avoid',
      gesture: 'wave',
      foleyCategory: 'emotion_giggle',
      fitPolicy: 'fit_audio',
      anticipationMs: 120,
    });
  });

  it('drops unknown tokens from untrusted LLM performanceCue before it reaches outbox metadata', async () => {
    const provider = new CuePersonaProvider({
      mood: 'happy',
      gaze: 'away',
      gesture: 'shrug',
      foleyCategory: 'evil_sound',
      fitPolicy: 'hold',
    });
    const { brain, brainStore, clock } = await setup(provider);

    await brain.enqueueEvent({
      id: 'evt_perf_cue_sanitized',
      source: 'user_im',
      idempotencyKey: 'perf-cue:sanitized:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '嗯？怎么啦', channelId: 'im_test' },
    });
    await brain.flush();

    const outbox = brainStore.listRecentOutbox(5);
    expect(outbox).toHaveLength(1);
    const cue = outbox[0]?.metadata?.performanceCue as Record<string, unknown>;
    expect(cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      gesture: 'shrug',
      fitPolicy: 'hold',
    });
    expect(cue).not.toHaveProperty('gaze');
    expect(cue).not.toHaveProperty('foleyCategory');
  });

  it('keeps the utterance when the Stage B cue has a malformed gesture token and drops only that token', async () => {
    const provider = new CuePersonaProvider({
      mood: 'happy',
      gesture: 'moonwalk_not_in_enum',
      foleyCategory: 'emotion_giggle',
    });
    const { brain, brainStore, clock } = await setup(provider);

    await brain.enqueueEvent({
      id: 'evt_perf_cue_malformed_gesture',
      source: 'user_im',
      idempotencyKey: 'perf-cue:malformed:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '跳个舞？', channelId: 'im_test' },
    });
    await brain.flush();

    const outbox = brainStore.listRecentOutbox(5);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.content).toBe('好啦，这就来～');
    const cue = outbox[0]?.metadata?.performanceCue as Record<string, unknown>;
    expect(cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      foleyCategory: 'emotion_giggle',
    });
    expect(cue).not.toHaveProperty('gesture');
  });
});
