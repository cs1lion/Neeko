import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GovernedBrain } from '../governed-brain.js';
import { BrainHttpServer } from '../http-server.js';
import type { SelfEvoOrchestrator } from '../self-evo-orchestrator.js';

const TOKEN = 'self-evo-http-test-token-0123456789';

function makeSelfEvo() {
  return {
    listRuns: vi.fn(() => []),
    detectAndPropose: vi.fn(() => ({
      accepted: true,
      run: { runId: 'evo_1', state: 'PROPOSED' },
    })),
    getRun: vi.fn(() => ({ runId: 'evo_1', state: 'PROPOSED' })),
    startDevRun: vi.fn(async () => ({ runId: 'evo_1', state: 'DEV_RUNNING' })),
    openPullRequest: vi.fn(async () => ({ runId: 'evo_1', state: 'PR_OPEN' })),
    abortRun: vi.fn(() => ({ runId: 'evo_1', state: 'ABORTED' })),
  } as unknown as SelfEvoOrchestrator;
}

describe('BrainHttpServer self-evo owner control plane', () => {
  let server: BrainHttpServer;
  let baseUrl = '';

  beforeAll(async () => {
    server = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken: TOKEN,
      host: '127.0.0.1',
      port: 0,
      selfEvo: makeSelfEvo(),
    });
    const addr = await server.start();
    baseUrl = addr.url;
  });

  afterAll(async () => {
    await server.stop();
  });

  function post(path: string, body: unknown): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'x-neeko-internal-token': TOKEN,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  it('lists runs behind the internal token', async () => {
    const unauthorized = await fetch(`${baseUrl}/internal/self-evo/runs`);
    expect(unauthorized.status).toBe(401);

    const res = await fetch(`${baseUrl}/internal/self-evo/runs`, {
      headers: { 'x-neeko-internal-token': TOKEN },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runs: [] });
  });

  it('accepts propose/start/open-pr/abort bodies', async () => {
    const propose = await post('/internal/self-evo/propose', {
      trigger: {
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: false,
        summary: 'owner asks for bounded improvement',
      },
      title: 'Tighten gate',
      summary: 'Bounded change',
      targetPaths: ['apps/brain/src/self-evo-orchestrator.ts'],
    });
    expect(propose.status).toBe(202);

    const start = await post('/internal/self-evo/runs/evo_1/start', {});
    expect(start.status).toBe(202);

    const openPr = await post('/internal/self-evo/runs/evo_1/open-pr', {
      changedPaths: ['apps/brain/src/self-evo-orchestrator.ts'],
      deterministicVerifyPassed: true,
      worktreeIsolated: true,
      targetBranch: 'neeko-evo/evo_1',
      costUsdMicros: 100,
    });
    expect(openPr.status).toBe(201);

    const abort = await post('/internal/self-evo/runs/evo_1/abort', {
      reason: 'owner_aborted',
    });
    expect(abort.status).toBe(200);
  });

  it('fails closed with 503 when live ports are not wired', async () => {
    const unwired = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken: TOKEN,
      host: '127.0.0.1',
      port: 0,
    });
    const addr = await unwired.start();
    try {
      const res = await fetch(`${addr.url}/internal/self-evo/runs`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'self_evo_not_wired' });
    } finally {
      await unwired.stop();
    }
  });
});