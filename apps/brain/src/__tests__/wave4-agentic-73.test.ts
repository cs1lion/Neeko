import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type BrainDeltaEvent,
  type ReasoningModelProvider,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BuiltinActionRegistry, resolveExcludedBuiltinStubNames } from '../actions.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { BrainHttpServer } from '../http-server.js';
import { CompositeActionRegistry } from '../tools/composite-registry.js';
import { EmailProxyActionPlugin } from '../tools/email-proxy-plugin.js';
import { GitHubActionPlugin } from '../tools/github-plugin.js';
import { WebWeatherActionPlugin } from '../tools/web-weather-plugin.js';

describe('Wave 4.2 (#73): stub/real tool deduplication & Brain task cancellation', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];
  const serversToStop: BrainHttpServer[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-wave4-73-'));
  });

  afterEach(async () => {
    for (const srv of serversToStop.splice(0)) {
      await srv.stop();
    }
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('excludes overlapping built-in stub tools when real domain plugins are active without touching real tools', () => {
    const excluded = resolveExcludedBuiltinStubNames({
      githubEnabled: true,
      emailEnabled: true,
      webWeatherEnabled: true,
    });

    const registry = new CompositeActionRegistry([
      new GitHubActionPlugin({ token: 'ghp_test_token', allowedRepos: [] }),
      new EmailProxyActionPlugin({
        gatewayBaseUrl: 'http://127.0.0.1:4100',
        internalToken: 'internal-secret-token',
      }),
      new WebWeatherActionPlugin({}),
      new BuiltinActionRegistry({ excludeActionNames: excluded }),
    ]);

    const names = registry.actions.map((a) => a.name);
    // Built-in stubs must not appear
    expect(names).not.toContain('github.read_pr');
    expect(names).not.toContain('github.merge_pr');
    expect(names).not.toContain('email.read_summary');
    expect(names).not.toContain('website.update_page');

    // Real plugin tools and real memory tools must stay registered and unique
    expect(names).toContain('github.inspect_ci');
    expect(names).toContain('github.read_issue_pr');
    expect(names).toContain('email.list_recent');
    expect(names).toContain('email.send');
    expect(names).toContain('web.fetch_summary');
    expect(names).toContain('memory.search_notes');
    expect(names).toContain('memory.read_note');
    expect(new Set(names).size).toBe(names.length);

    // Offline default BuiltinActionRegistry without exclusions still exposes all 8 offline actions
    const standalone = new BuiltinActionRegistry();
    expect(standalone.actions.map((a) => a.name)).toContain('github.read_pr');
    expect(standalone.actions.map((a) => a.name)).toContain('email.read_summary');
  });

  it('cancels both pending and in-flight events via POST /internal/inbox/:id/cancel and aborts AbortSignal with zero deltas', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-cancel'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    let reasoningCalls = 0;
    let inFlightSignalAborted = false;
    let markStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const slowReasoning: ReasoningModelProvider = {
      providerId: 'slow-cancel-reasoning',
      async generateStructured<TOutput>() {
        return { data: {} as TOutput };
      },
      async generateWithTools(req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        reasoningCalls += 1;
        markStarted();
        await new Promise<void>((_resolve, reject) => {
          if (req.signal?.aborted) {
            inFlightSignalAborted = true;
            reject(new Error('Aborted immediately'));
            return;
          }
          req.signal?.addEventListener('abort', () => {
            inFlightSignalAborted = true;
            reject(new Error('Aborted by cancel endpoint'));
          });
        });
        return { text: 'unreachable', toolCalls: [] };
      },
    };

    const deltas: BrainDeltaEvent[] = [];
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: slowReasoning,
    });
    brain.onDelta((batch) => {
      deltas.push(...batch);
    });
    await brain.start();
    brainsToStop.push(brain);

    const server = new BrainHttpServer({
      brain,
      internalToken: 'internal-secret-token',
      port: 0,
    });
    const addr = await server.start();
    serversToStop.push(server);

    // 1. Pending event cancelled before flush never invokes reasoningProvider
    await brain.enqueueEvent(
      {
        id: 'evt_pending_cancel',
        source: 'user_im',
        idempotencyKey: 'cancel:pending',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: {
          text: '帮我查一下最近的 PR 状态',
          channelId: 'voice',
          callScoped: true,
          voiceSessionId: 'vs_cancel_1',
        },
      },
      { scheduleFlush: false },
    );

    const pendingRes = await fetch(`${addr.url}/internal/inbox/evt_pending_cancel/cancel`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': 'internal-secret-token',
      },
      body: '{}',
    });
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { cancelledPending: boolean };
    expect(pendingJson.cancelledPending).toBe(true);
    await brain.flush();
    expect(reasoningCalls).toBe(0);
    expect(deltas).toHaveLength(0);

    // 2. In-flight event cancelled mid-LLM aborts via AbortSignal and emits zero deltas
    await brain.enqueueEvent(
      {
        id: 'evt_inflight_cancel',
        source: 'user_im',
        idempotencyKey: 'cancel:inflight',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: {
          text: '帮我查一下 CI 运行日志',
          channelId: 'voice',
          callScoped: true,
          voiceSessionId: 'vs_cancel_1',
        },
      },
      { scheduleFlush: false },
    );

    const flushP = brain.flush();
    await startedPromise;

    const inflightRes = await fetch(`${addr.url}/internal/inbox/evt_inflight_cancel/cancel`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': 'internal-secret-token',
      },
      body: '{}',
    });
    expect(inflightRes.status).toBe(200);
    const inflightJson = (await inflightRes.json()) as { abortedInFlight: boolean };
    expect(inflightJson.abortedInFlight).toBe(true);

    await flushP;
    expect(inFlightSignalAborted).toBe(true);
    expect(deltas).toHaveLength(0);
  });
});
