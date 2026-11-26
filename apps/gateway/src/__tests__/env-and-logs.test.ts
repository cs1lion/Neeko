import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { loadRepoEnvFile } from '../env-file.js';
import { parsePositiveNumberEnv } from '../env-parse.js';
import { DEFAULT_FISH_SPEED, resolveFishSpeechSpeed } from '../voice/tts-fish.js';
import {
  FeishuChannelAdapter,
  type FeishuInboundTextMessage,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';

const OWNER = 'ou_owner_test';
const TEST_KEYS = ['NEEKO_ENV_TEST_FOO', 'NEEKO_ENV_TEST_QUOTED', 'NEEKO_ENV_TEST_SINGLE', 'NEEKO_ENV_TEST_EXISTING'];

describe('repo .env loader', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-env-'));
    for (const key of TEST_KEYS) delete process.env[key];
    process.env.NEEKO_ENV_TEST_EXISTING = 'from-process';
  });

  afterEach(async () => {
    for (const key of TEST_KEYS) delete process.env[key];
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('applies missing keys, preserves existing ones, and never requires quotes', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.env'),
      [
        '# comment line',
        'NEEKO_ENV_TEST_FOO=bar',
        'NEEKO_ENV_TEST_QUOTED="a b"',
        "NEEKO_ENV_TEST_SINGLE='x y'",
        'NEEKO_ENV_TEST_EXISTING=from-file',
        'not a valid line',
        '1NEEKO_ENV_TEST_BAD=no',
        '',
      ].join('\r\n'),
      'utf8',
    );

    const result = loadRepoEnvFile(tmpDir);
    expect(result.found).toBe(true);
    expect(result.appliedKeys).toBe(3);
    expect(process.env.NEEKO_ENV_TEST_FOO).toBe('bar');
    expect(process.env.NEEKO_ENV_TEST_QUOTED).toBe('a b');
    expect(process.env.NEEKO_ENV_TEST_SINGLE).toBe('x y');
    expect(process.env.NEEKO_ENV_TEST_EXISTING).toBe('from-process');
  });

  it('reports a missing .env without touching the environment', async () => {
    const result = loadRepoEnvFile(tmpDir);
    expect(result.found).toBe(false);
    expect(result.appliedKeys).toBe(0);
    expect(process.env.NEEKO_ENV_TEST_FOO).toBeUndefined();
  });
});

function createStubBrainTransport(): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('not implemented');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_stub', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ ok: true }),
  };
}

describe('Feishu adapter flow logs', () => {
  it('logs dropped strangers and owner messages delivered to brain', async () => {
    let onText: ((msg: FeishuInboundTextMessage) => Promise<void>) | null = null;
    const transport: FeishuTransport = {
      sendText: async () => ({ messageId: 'om_stub' }),
      sendInteractiveCard: async () => ({ messageId: 'om_card' }),
      patchInteractiveCard: async () => {},
      start: async (handlers) => {
        onText = handlers.onTextMessage;
      },
      stop: async () => {},
    };
    const lines: string[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: OWNER,
      transport,
      brainTransport: createStubBrainTransport(),
      onLog: (line) => lines.push(line),
    });
    await adapter.start();
    expect(lines.join('\n')).toContain('websocket long-connection ready');

    await onText!({
      messageId: 'om_stranger',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_stranger',
      text: 'hi',
    });
    expect(lines.join('\n')).toContain('inbound dropped: unauthorized open_id=ou_stranger');

    await onText!({
      messageId: 'om_owner',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: OWNER,
      text: 'hello neeko',
    });
    expect(lines.join('\n')).toContain('owner inbound accepted');
    expect(lines.join('\n')).toContain('owner message delivered to brain');
  });
});

describe('parsePositiveNumberEnv & Fish speed env safety', () => {
  it('falls back safely on undefined, blank, non-numeric, non-finite, or non-positive values', () => {
    for (const raw of [undefined, '', '   ', '\t\n', 'abc', '12abc', '0', '-5', '-0.1', 'Infinity', '-Infinity', 'NaN']) {
      expect(parsePositiveNumberEnv(raw, 120)).toBe(120);
      expect(parsePositiveNumberEnv(raw, 50, 0.01)).toBe(50);
    }
  });

  it('parses valid positive numbers and clamps to optional min', () => {
    expect(parsePositiveNumberEnv('120', 50)).toBe(120);
    expect(parsePositiveNumberEnv(' 42.5 ', 10)).toBe(42.5);
    expect(parsePositiveNumberEnv('0.2', 50, 1)).toBe(1);
    expect(parsePositiveNumberEnv('0', 50, 1)).toBe(50);
  });

  it('keeps NEEKO_FISH_SPEED safe for invalid/non-positive inputs while preserving valid range clamping', () => {
    for (const raw of [undefined, '', '   ', 'abc', '0', '-5', 'Infinity', 'NaN']) {
      expect(resolveFishSpeechSpeed(parsePositiveNumberEnv(raw, DEFAULT_FISH_SPEED))).toBe(
        DEFAULT_FISH_SPEED,
      );
    }
    expect(resolveFishSpeechSpeed(parsePositiveNumberEnv('0.3', DEFAULT_FISH_SPEED))).toBe(0.5);
    expect(resolveFishSpeechSpeed(parsePositiveNumberEnv('3', DEFAULT_FISH_SPEED))).toBe(2.0);
    expect(resolveFishSpeechSpeed(parsePositiveNumberEnv('1.4', DEFAULT_FISH_SPEED))).toBe(1.4);
  });
});
