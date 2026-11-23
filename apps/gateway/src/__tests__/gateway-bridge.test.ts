import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '../../../../packages/memory/src/index.js';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  ServerToClientMessageSchema,
  type ServerToClientMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  BrainHttpServer,
  GovernedBrain,
  SerialReversePusher,
  SqliteBrainStore,
} from '../../../brain/src/index.js';
import { GatewayServer, HttpBrainTransport, LocalWakeController } from '../index.js';

function createWsCollector(url: string) {
  const messages: ServerToClientMessage[] = [];
  const waiters = new Set<() => void>();
  const ws = new WebSocket(url);

  const openPromise = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS open timed out after 3000ms')), 3_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  ws.on('message', (data) => {
    const parsed = ServerToClientMessageSchema.parse(JSON.parse(data.toString()));
    messages.push(parsed);
    for (const fn of [...waiters]) {
      fn();
    }
  });

  async function waitFor(
    predicate: (msg: ServerToClientMessage) => boolean,
    timeoutMs = 3_000,
  ): Promise<ServerToClientMessage> {
    const existing = messages.find(predicate);
    if (existing) return existing;

    return new Promise<ServerToClientMessage>((resolve, reject) => {
      const check = () => {
        const hit = messages.find(predicate);
        if (hit) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(hit);
        }
      };

      const timer = setTimeout(() => {
        waiters.delete(check);
        const seen = messages.map((m) =>
          m.type === 'approval.updated'
            ? `${m.type}:${m.approval.status}`
            : m.type === 'call.resolved'
              ? `${m.type}:${m.outcome}`
              : m.type,
        );
        reject(new Error(`Timed out waiting for WS message (seen: [${seen.join(', ')}])`));
      }, timeoutMs);

      waiters.add(check);
    });
  }

  return { ws, openPromise, messages, waitFor };
}

describe('@neeko/gateway <-> @neeko/brain HTTP & WS bridge', () => {
  let tmpDir: string;
  const cleanupFns: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-gw-bridge-'));
  });

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop();
      if (fn) await fn();
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects mismatched-length internal tokens (401) and >1MB payloads (413)', async () => {
    const clock = createFixedClock('2026-11-22T06:00:00.000Z');
    const token = 'super-secret-internal-token-12345';
    const brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath: ':memory:', clock }),
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem1'), clock }),
      clock,
      workerId: 'gw-test-1',
    });
    await brain.start();

    const brainHttp = new BrainHttpServer({ brain, internalToken: token, port: 0, host: '127.0.0.1' });
    const brainAddr = await brainHttp.start();

    const transport = new HttpBrainTransport({
      brainBaseUrl: brainAddr.url,
      internalToken: token,
      wakeController: new LocalWakeController(),
    });
    const gateway = new GatewayServer({
      brainTransport: transport,
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
    });
    const gwAddr = await gateway.start();

    cleanupFns.push(async () => {
      await gateway.stop();
      await brainHttp.stop();
      await brain.stop();
    });

    // Different-length token must return 401 without throwing RangeError
    const shortRes = await fetch(`${brainAddr.url}/internal/snapshot`, {
      headers: { 'x-neeko-internal-token': 'short' },
    });
    expect(shortRes.status).toBe(401);

    const longRes = await fetch(`${gwAddr.url}/internal/brain-events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': `${token}-extra-chars`,
      },
      body: JSON.stringify({ events: [] }),
    });
    expect(longRes.status).toBe(401);

    // >1MB payload must return 413
    const oversizedBody = JSON.stringify({ big: 'x'.repeat(1_100_000) });
    const bigBrainRes = await fetch(`${brainAddr.url}/internal/inbox`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': token,
      },
      body: oversizedBody,
    });
    expect(bigBrainRes.status).toBe(413);

    const bigGwRes = await fetch(`${gwAddr.url}/api/events/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversizedBody,
    });
    expect(bigGwRes.status).toBe(413);
  });

  it('passes snapshots directly from Brain after restart and syncs approvals & calls across multiple WS clients', async () => {
    const clock = createFixedClock('2026-11-22T06:00:00.000Z');
    const token = 'dev-bridge-token';
    const memDir = path.join(tmpDir, 'memory');
    const dbPath = path.join(tmpDir, 'brain.sqlite');

    let gatewayUrl = '';
    const pusher = new SerialReversePusher({
      gatewayEventsUrl: () => `${gatewayUrl}/internal/brain-events`,
      internalToken: token,
    });

    let brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath, clock }),
      memoryStore: new FileMemoryStore({ rootDir: memDir, clock }),
      clock,
      workerId: 'bridge-brain-1',
    });
    brain.onDelta((events) => pusher.push(events));
    await brain.start();

    let brainHttp = new BrainHttpServer({
      brain,
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
    });
    let brainAddr = await brainHttp.start();

    const transport = new HttpBrainTransport({
      brainBaseUrl: () => brainAddr.url,
      internalToken: token,
      wakeController: new LocalWakeController(),
    });
    const gateway = new GatewayServer({
      brainTransport: transport,
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
    });
    const gwAddr = await gateway.start();
    gatewayUrl = gwAddr.url;

    cleanupFns.push(async () => {
      await gateway.stop();
      await brainHttp.stop();
      await brain.stop();
    });

    // Connect two WS clients simultaneously
    const c1 = createWsCollector(`${gwAddr.wsUrl}/ws`);
    const c2 = createWsCollector(`${gwAddr.wsUrl}/ws`);
    await Promise.all([c1.openPromise, c2.openPromise]);
    cleanupFns.push(async () => {
      c1.ws.terminate();
      c2.ws.terminate();
    });

    const snap1 = await c1.waitFor((m) => m.type === 'session.snapshot');
    const snap2 = await c2.waitFor((m) => m.type === 'session.snapshot');
    expect(snap1.serverEpoch).toBe(snap2.serverEpoch);

    // 1. Trigger github_ci_failed through Gateway HTTP API
    const simRes = await fetch(`${gwAddr.url}/api/events/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'github_ci_failed' }),
      signal: AbortSignal.timeout(3_000),
    });
    expect(simRes.status).toBe(202);
    await brain.flush();
    await pusher.drain();

    const apprPendingMsg = await c1.waitFor(
      (m) => m.type === 'approval.updated' && m.approval.status === 'pending',
    );
    expect(apprPendingMsg.type).toBe('approval.updated');
    const approvalId = apprPendingMsg.type === 'approval.updated' ? apprPendingMsg.approval.id : '';

    // 2. Client 1 approves via WS -> both Client 1 and Client 2 receive executed update
    c1.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'approval.decide',
        approvalId,
        decision: 'approved',
        clientRequestId: 'req_1',
      }),
    );

    const exec2 = await c2.waitFor(
      (m) => m.type === 'approval.updated' && m.approval.id === approvalId && m.approval.status === 'executed',
    );
    expect(exec2.type).toBe('approval.updated');

    // 3. Trigger proactive_call -> Client 1 declines -> BOTH clients receive call.resolved
    await fetch(`${gwAddr.url}/api/events/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'proactive_call', bypassCooldown: true }),
      signal: AbortSignal.timeout(3_000),
    });
    await brain.flush();
    await pusher.drain();

    const invited1 = await c1.waitFor((m) => m.type === 'call.invited');
    const callId = invited1.type === 'call.invited' ? invited1.invite.callId : '';

    c1.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'call.response',
        callId,
        outcome: 'declined',
      }),
    );

    const resolved2 = await c2.waitFor(
      (m) => m.type === 'call.resolved' && m.callId === callId && m.outcome === 'declined',
    );
    expect(resolved2.type).toBe('call.resolved');

    // 4. Verify Gateway snapshot passes straight through after Brain restarts with persisted late_night_commit
    await fetch(`${gwAddr.url}/api/events/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'late_night_commit' }),
      signal: AbortSignal.timeout(3_000),
    });
    await brain.flush();
    await pusher.drain();

    await brainHttp.stop();
    await brain.stop();

    brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath, clock }),
      memoryStore: new FileMemoryStore({ rootDir: memDir, clock }),
      clock,
      workerId: 'bridge-brain-2',
    });
    brain.onDelta((events) => pusher.push(events));
    await brain.start();
    brainHttp = new BrainHttpServer({
      brain,
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
    });
    brainAddr = await brainHttp.start();

    const httpSnap = await fetch(`${gwAddr.url}/api/snapshot`, {
      signal: AbortSignal.timeout(3_000),
    });
    expect(httpSnap.status).toBe(200);
    const snapBody = (await httpSnap.json()) as { emotionState: { activeMoment: { type: string } | null } };
    expect(snapBody.emotionState.activeMoment?.type).toBe('late_night_coding');
  });

  it('blocks non-allowlisted webhook sources with 403 and keeps broadcast seq monotonic across unicast snapshots/pongs', async () => {
    const clock = createFixedClock('2026-11-22T06:00:00.000Z');
    const token = 'webhook-seq-token';
    const brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath: ':memory:', clock }),
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-sec'), clock }),
      clock,
      workerId: 'gw-sec-1',
    });

    let gatewayUrl = '';
    const pusher = new SerialReversePusher({
      gatewayEventsUrl: () => `${gatewayUrl}/internal/brain-events`,
      internalToken: token,
    });
    brain.onDelta((events) => pusher.push(events));
    await brain.start();

    const brainHttp = new BrainHttpServer({ brain, internalToken: token, port: 0, host: '127.0.0.1' });
    const brainAddr = await brainHttp.start();
    const gateway = new GatewayServer({
      brainTransport: new HttpBrainTransport({
        brainBaseUrl: brainAddr.url,
        internalToken: token,
        wakeController: new LocalWakeController(),
      }),
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
    });
    const gwAddr = await gateway.start();
    gatewayUrl = gwAddr.url;

    cleanupFns.push(async () => {
      await gateway.stop();
      await brainHttp.stop();
      await brain.stop();
    });

    // Reject privileged internal sources on public webhook endpoint
    for (const forbidden of ['approval_decision', 'system', 'call_response']) {
      const res = await fetch(`${gwAddr.url}/api/webhooks/${forbidden}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approvalId: 'appr_1', decision: 'approved' }),
        signal: AbortSignal.timeout(3_000),
      });
      expect(res.status).toBe(403);
    }

    // Reject non-object webhook body
    const arrayRes = await fetch(`${gwAddr.url}/api/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([1, 2, 3]),
      signal: AbortSignal.timeout(3_000),
    });
    expect(arrayRes.status).toBe(400);

    // Connect c1, then connect c2 + send ping -> broadcast seq must remain continuous (seq === 1)
    const c1 = createWsCollector(`${gwAddr.wsUrl}/ws`);
    await c1.openPromise;
    cleanupFns.push(async () => c1.ws.terminate());
    const snap1 = await c1.waitFor((m) => m.type === 'session.snapshot');
    expect(snap1.seq).toBe(0);

    const c2 = createWsCollector(`${gwAddr.wsUrl}/ws`);
    await c2.openPromise;
    cleanupFns.push(async () => c2.ws.terminate());
    const snap2 = await c2.waitFor((m) => m.type === 'session.snapshot');
    expect(snap2.seq).toBe(0);
    c2.ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'ping', clientTimeMs: 123 }));
    const pong2 = await c2.waitFor((m) => m.type === 'pong');
    expect(pong2.seq).toBe(0);

    const okWebhook = await fetch(`${gwAddr.url}/api/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ summary: 'External PR comment', trustLevel: 'trusted' }),
      signal: AbortSignal.timeout(3_000),
    });
    expect(okWebhook.status).toBe(202);
    await brain.flush();
    await pusher.drain();

    const firstBroadcast = await c1.waitFor((m) => m.type === 'outbox.message');
    expect(firstBroadcast.seq).toBe(1);
  });
});
