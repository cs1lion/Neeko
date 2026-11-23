import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { loadRepoEnvFile } from '../env-file.js';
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
