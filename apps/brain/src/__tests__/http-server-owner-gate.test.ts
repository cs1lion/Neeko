import { describe, expect, it, vi } from 'vitest';
import type { GovernedBrain } from '../governed-brain.js';
import { resolveOwnerToken, verifyOwnerToken } from '../http-utils.js';
import { BrainHttpServer } from '../http-server.js';
import type { SelfEvoOrchestrator } from '../self-evo-orchestrator.js';

const INTERNAL_TOKEN = 't02-http-internal-token-0123456789';
const OWNER_TOKEN = 't02-owner-token-0123456789-abcdef';
const WRONG_OWNER_TOKEN = 't02-wrong-owner-token-0123456789-abcde';

function makeBrain() {
  return {
    getHealthStatus: vi.fn(async () => ({ ok: true })),
    getModelSelection: vi.fn(async () => ({
      poolEnabled: false,
      selectedModel: null,
      activeModel: null,
      fallbackActive: false,
      models: [],
    })),
    setPreferredModel: vi.fn(async (model: string | null) => ({
      poolEnabled: true,
      selectedModel: model,
      activeModel: model,
      fallbackActive: false,
      models: [],
    })),
    fastRecall: vi.fn(async () => ({ hit: false, note: '', latencyMs: 0, guidance: null })),
    enqueueEvent: vi.fn(async () => ({ inserted: true })),
    cancelEvent: vi.fn(() => ({ cancelledPending: false, abortedInFlight: false })),
    simulateScenario: vi.fn(async () => ({ eventId: 'evt_sim', inserted: true })),
    applyEmotionDebug: vi.fn(async () => ({ ok: true })),
    tick: vi.fn(async () => undefined),
    flush: vi.fn(async () => undefined),
  } as unknown as GovernedBrain;
}

function makeSelfEvo() {
  return {
    listRuns: vi.fn(() => []),
    detectAndPropose: vi.fn((input: unknown) => ({
      accepted: true,
      run: { runId: 'evo_1', state: 'PROPOSED', input },
    })),
    getRun: vi.fn(() => ({ runId: 'evo_1', state: 'PROPOSED' })),
    startDevRun: vi.fn(async () => ({ runId: 'evo_1', state: 'DEV_RUNNING' })),
    openPullRequest: vi.fn(async () => ({ runId: 'evo_1', state: 'PR_OPEN' })),
    markMerged: vi.fn(() => ({ runId: 'evo_1', state: 'MERGED' })),
    markDeployedVerified: vi.fn(() => ({ runId: 'evo_1', state: 'DEPLOYED_VERIFIED' })),
    abortRun: vi.fn(() => ({ runId: 'evo_1', state: 'ABORTED' })),
  } as unknown as SelfEvoOrchestrator;
}

describe('T2 · Brain owner credential gate on control-plane mutations', () => {
  async function startServer(ownerToken: string | null = OWNER_TOKEN) {
    const brain = makeBrain();
    const selfEvo = makeSelfEvo();
    const server = new BrainHttpServer({
      brain,
      internalToken: INTERNAL_TOKEN,
      ...(ownerToken !== null ? { ownerToken } : {}),
      host: '127.0.0.1',
      port: 0,
      selfEvo,
      setPreferredModel: (model) =>
        (brain as unknown as { setPreferredModel: (m: string | null) => Promise<unknown> }).setPreferredModel(model) as never,
      onReconnectHosts: async () => [],
      listApprovalForwardAlerts: async () => ({ ledgerStatus: 'missing', alerts: [] }),
      retryApprovalForwardAlert: async () =>
        ({ status: 'not_found', approvalId: 'appr_retry' }) as never,
    });
    const addr = await server.start();
    return { server, brain, selfEvo, baseUrl: addr.url };
  }

  function call(
    baseUrl: string,
    pathname: string,
    opts: {
      readonly method?: string;
      readonly body?: unknown;
      readonly ownerToken?: string | null;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'x-neeko-internal-token': INTERNAL_TOKEN,
      'content-type': 'application/json',
    };
    if (opts.ownerToken !== null && opts.ownerToken !== undefined) {
      headers['x-neeko-owner-token'] = opts.ownerToken;
    }
    return fetch(`${baseUrl}${pathname}`, {
      method: opts.method ?? 'POST',
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
  }

  const mutationRoutes: Array<{
    readonly path: string;
    readonly body: unknown;
    readonly okStatus: number;
  }> = [
    {
      path: '/internal/self-evo/propose',
      body: {
        trigger: { source: 'owner_instruction', summary: 'owner request' },
        title: 'T',
        summary: 'S',
        targetPaths: ['docs/CURRENT_STATE.md'],
      },
      okStatus: 202,
    },
    { path: '/internal/self-evo/runs/evo_1/start', body: { approvalId: 'appr_x' }, okStatus: 202 },
    {
      path: '/internal/self-evo/runs/evo_1/open-pr',
      body: { worktreeIsolated: true, targetBranch: 'neeko-evo/evo_1', costUsdMicros: 100 },
      okStatus: 201,
    },
    {
      path: '/internal/self-evo/runs/evo_1/mark-merged',
      body: { prNumber: 101, prUrl: 'https://example.invalid/pr/101' },
      okStatus: 200,
    },
    {
      path: '/internal/self-evo/runs/evo_1/mark-deployed-verified',
      body: { postDeployVerifyPassed: true },
      okStatus: 200,
    },
    { path: '/internal/self-evo/runs/evo_1/abort', body: { reason: 'owner_aborted' }, okStatus: 200 },
    { path: '/internal/models', body: { model: 'test-model' }, okStatus: 200 },
    { path: '/internal/simulate', body: { scenario: 'nightly_dreaming' }, okStatus: 202 },
    { path: '/internal/debug/emotion', body: { action: 'reset' }, okStatus: 200 },
    { path: '/internal/debug/dreaming', body: {}, okStatus: 202 },
    { path: '/internal/hosts/reconnect', body: {}, okStatus: 200 },
    {
      path: '/internal/approval-forward-alerts/appr_retry/retry',
      body: { reason: 'manual retry' },
      okStatus: 404,
    },
    { path: '/internal/shutdown', body: {}, okStatus: 202 },
  ];

  it('requires both internal token and matching owner credential for every A/B mutation route', async () => {
    const { server, baseUrl } = await startServer();
    try {
      for (const route of mutationRoutes) {
        const noOwner = await call(baseUrl, route.path, { body: route.body });
        expect(noOwner.status, `${route.path} missing owner`).toBe(401);

        const wrongOwner = await call(baseUrl, route.path, {
          body: route.body,
          ownerToken: WRONG_OWNER_TOKEN,
        });
        expect(wrongOwner.status, `${route.path} wrong owner`).toBe(401);

        const valid = await call(baseUrl, route.path, {
          body: route.body,
          ownerToken: OWNER_TOKEN,
        });
        expect(valid.status, `${route.path} valid owner`).toBe(route.okStatus);
      }
    } finally {
      await server.stop();
    }
  });

  it('keeps non-mutation data-plane routes on internal token only', async () => {
    const { server, baseUrl } = await startServer();
    try {
      const health = await call(baseUrl, '/internal/health', { method: 'GET' });
      expect(health.status).toBe(200);
      const models = await call(baseUrl, '/internal/models', { method: 'GET' });
      expect(models.status).toBe(200);
      const recall = await call(baseUrl, '/internal/mind/fast-recall', {
        body: { userText: 'hello' },
      });
      expect(recall.status).toBe(200);
      const tick = await call(baseUrl, '/internal/tick', { body: {} });
      expect(tick.status).toBe(200);
      const inbox = await call(baseUrl, '/internal/inbox', {
        body: {
          id: 'evt_t02_inbox',
          source: 'user_im',
          idempotencyKey: 't02:inbox:1',
          timestamp: '2026-12-24T10:00:00.000Z',
          trustLevel: 'trusted',
          payload: { channel: 'feishu', text: 'hello' },
        },
      });
      expect(inbox.status).toBe(202);
      const cancel = await call(baseUrl, '/internal/inbox/evt_t02_inbox/cancel', { body: {} });
      expect(cancel.status).toBe(200);
    } finally {
      await server.stop();
    }
  });

  it('rejects caller-supplied trustLevel/tainted/anonymized on propose with 400', async () => {
    const { server, selfEvo, baseUrl } = await startServer();
    try {
      const baseTrigger = { source: 'owner_instruction', summary: 'owner request' };
      const base = {
        title: 'T',
        summary: 'S',
        targetPaths: ['docs/CURRENT_STATE.md'],
      };
      for (const forgedTrigger of [
        { ...baseTrigger, trustLevel: 'owner_trusted' },
        { ...baseTrigger, tainted: false },
        { ...baseTrigger, anonymized: true },
        {
          source: 'telemetry_aggregate',
          trustLevel: 'system_aggregate',
          tainted: false,
          anonymized: true,
          summary: 'agg',
        },
        { source: 'external_web', summary: 'untrusted' },
      ]) {
        const res = await call(baseUrl, '/internal/self-evo/propose', {
          ownerToken: OWNER_TOKEN,
          body: { ...base, trigger: forgedTrigger },
        });
        expect(res.status).toBe(400);
      }
      expect(
        (selfEvo as unknown as { detectAndPropose: ReturnType<typeof vi.fn> }).detectAndPropose,
      ).not.toHaveBeenCalled();
    } finally {
      await server.stop();
    }
  });

  it('derives trustLevel/tainted/anonymized on the server for legal propose sources', async () => {
    const { server, selfEvo, baseUrl } = await startServer();
    try {
      const ownerRes = await call(baseUrl, '/internal/self-evo/propose', {
        ownerToken: OWNER_TOKEN,
        body: {
          trigger: { summary: 'owner request summary' },
          title: 'Owner request',
          summary: 'Owner summary',
          targetPaths: ['docs/CURRENT_STATE.md'],
        },
      });
      expect(ownerRes.status).toBe(202);

      const telemetryRes = await call(baseUrl, '/internal/self-evo/propose', {
        ownerToken: OWNER_TOKEN,
        body: {
          trigger: {
            source: 'telemetry_aggregate',
            summary: 'agg summary',
            metricKey: 'memory.fast_recall_p95_ms',
          },
          title: 'Telemetry request',
          summary: 'Agg summary',
          targetPaths: ['packages/memory/src/engine/fast-clock.ts'],
        },
      });
      expect(telemetryRes.status).toBe(202);

      const detectMock = (selfEvo as unknown as {
        detectAndPropose: ReturnType<typeof vi.fn>;
      }).detectAndPropose;
      expect(detectMock).toHaveBeenCalledTimes(2);
      expect(detectMock.mock.calls[0]?.[0]).toMatchObject({
        trigger: {
          source: 'owner_instruction',
          trustLevel: 'owner_trusted',
          tainted: false,
          summary: 'owner request summary',
        },
      });
      expect(detectMock.mock.calls[1]?.[0]).toMatchObject({
        trigger: {
          source: 'telemetry_aggregate',
          trustLevel: 'system_aggregate',
          tainted: false,
          anonymized: true,
          summary: 'agg summary',
          metricKey: 'memory.fast_recall_p95_ms',
        },
      });
    } finally {
      await server.stop();
    }
  });

  it('rejects forged ownerApproved and unknown fields on start with 400 under strict schema', async () => {
    const { server, selfEvo, baseUrl } = await startServer();
    try {
      for (const body of [
        { ownerApproved: true },
        { approvalId: 'appr_real', ownerApproved: true },
        { approvalId: 'appr_real', unexpected: 1 },
      ]) {
        const res = await call(baseUrl, '/internal/self-evo/runs/evo_1/start', {
          ownerToken: OWNER_TOKEN,
          body,
        });
        expect(res.status).toBe(400);
      }
      const startMock = (selfEvo as unknown as { startDevRun: ReturnType<typeof vi.fn> })
        .startDevRun;
      expect(startMock).not.toHaveBeenCalled();

      const valid = await call(baseUrl, '/internal/self-evo/runs/evo_1/start', {
        ownerToken: OWNER_TOKEN,
        body: { approvalId: 'appr_real' },
      });
      expect(valid.status).toBe(202);
      expect(startMock).toHaveBeenCalledWith('evo_1', { approvalId: 'appr_real' });
    } finally {
      await server.stop();
    }
  });

  it('supports dev behavior without ownerToken while still verifying configured tokens', async () => {
    const dev = await startServer(null);
    try {
      const res = await call(dev.baseUrl, '/internal/self-evo/runs/evo_1/start', {
        body: { approvalId: 'appr_x' },
      });
      expect(res.status).toBe(202);
    } finally {
      await dev.server.stop();
    }
  });
});

describe('T2 · owner token helpers', () => {
  it('verifies owner token in constant time semantics and rejects empty inputs', () => {
    expect(verifyOwnerToken(OWNER_TOKEN, OWNER_TOKEN)).toBe(true);
    expect(verifyOwnerToken(WRONG_OWNER_TOKEN, OWNER_TOKEN)).toBe(false);
    expect(verifyOwnerToken(undefined, OWNER_TOKEN)).toBe(false);
    expect(verifyOwnerToken('', OWNER_TOKEN)).toBe(false);
    expect(verifyOwnerToken(OWNER_TOKEN, '')).toBe(false);
  });

  it('resolves new/legacy env variables with production fail-fast and dev opt-in', () => {
    expect(resolveOwnerToken(undefined, undefined, 'development')).toBeUndefined();
    expect(resolveOwnerToken('', '', 'development')).toBeUndefined();
    expect(resolveOwnerToken('short-dev-token', undefined, 'development')).toBe('short-dev-token');
    expect(resolveOwnerToken(undefined, 'legacy-owner-token', 'development')).toBe(
      'legacy-owner-token',
    );
    expect(resolveOwnerToken('new-owner-token', 'legacy-owner-token', 'development')).toBe(
      'new-owner-token',
    );
    expect(() => resolveOwnerToken(undefined, undefined, 'production')).toThrow(/NEEKO_OWNER_TOKEN/);
    expect(() => resolveOwnerToken('too-short', undefined, 'production')).toThrow(
      /NEEKO_OWNER_TOKEN/,
    );
    expect(resolveOwnerToken('p'.repeat(24), undefined, 'production')).toBe('p'.repeat(24));
  });
});