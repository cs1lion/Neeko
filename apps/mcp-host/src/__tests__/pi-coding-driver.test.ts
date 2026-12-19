import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { openDriverIndexDb, PiDurableSessionDriver, type DurableSessionDriver } from '../durable-driver.js';
import { withPiCoding } from '../pi-coding-driver.js';

it('keeps cancellation terminal, marks lost coding sessions interrupted idempotently, and passes non-coding roles through', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-coding-driver-'));
  const config = {
    stateDir: root,
    repoRoot: path.join(root, 'missing'),
    modelId: 'fake',
    baseUrl: 'http://127.0.0.1',
    verifierUrl: 'http://127.0.0.1/verify',
    pricing: { input: 1, output: 2 },
    maxTokens: 512,
    budgetUsd: 1,
  };
  const workspaceRoot = path.join(root, 'workspace');
  const start = (inner?: DurableSessionDriver) =>
    withPiCoding(
      inner ?? new PiDurableSessionDriver({ workspaceRoot, dbPath: path.join(root, 'pi.sqlite') }),
      workspaceRoot,
      config,
    );

  const req = { role: 'coding' as const, sessionId: 'job_1_aaaabbbb', prompt: 'edit' };
  let driver = start();
  try {
    await driver.init?.();
    const running = await driver.startSession(req);
    expect(await driver.cancelSession(req.sessionId)).toMatchObject({ status: 'cancelled', artifactRefs: [] });

    const lost = { ...running, sessionId: 'job_2_aaaabbbb', baseSha: 'a'.repeat(40) };
    await driver.close();
    const db = openDriverIndexDb(path.join(root, 'coding.sqlite'));
    db.prepare('INSERT INTO coding VALUES (?, ?)').run(lost.sessionId, JSON.stringify(lost));
    db.close();

    driver = start();
    await driver.init?.();
    await driver.init?.(); // idempotent
    expect(await driver.startSession(req)).toMatchObject({ status: 'cancelled' });
    expect(await driver.startSession({ ...req, sessionId: lost.sessionId })).toMatchObject({
      status: 'failed',
      error: 'pi_coding_interrupted',
      baseSha: lost.baseSha,
      artifactRefs: [],
    });
    expect(driver.getActiveSessionCount?.()).toBe(0);
    await driver.close();

    const innerStart = vi.fn(async (r: { sessionId: string; role?: string }) => ({
      ...running,
      sessionId: r.sessionId,
      role: (r.role ?? 'self_dev') as 'self_dev',
    }));
    const fakeInner: DurableSessionDriver = {
      init: vi.fn(async () => undefined),
      getActiveSessionCount: () => 1,
      startSession: innerStart,
      getSession: vi.fn(async () => null),
      sendMessage: vi.fn(async () => true),
      deliverApprovalSignal: vi.fn(async () => true),
      cancelSession: vi.fn(async () => null),
      close: vi.fn(async () => undefined),
    };
    driver = start(fakeInner);
    await driver.init?.();
    await driver.startSession({ role: 'self_dev', sessionId: 'job_3_cccdddee', prompt: 'self evo' });
    await driver.startSession({ role: 'research', sessionId: 'job_4_cccdddee', prompt: 'research' });
    expect(innerStart).toHaveBeenCalledTimes(2);
    expect(driver.getActiveSessionCount?.()).toBe(1);
    expect(await driver.deliverApprovalSignal('job_3_cccdddee', 'app_1', 'approved')).toBe(true);
    expect(await driver.deliverApprovalSignal(req.sessionId, 'app_1', 'approved')).toBe(false);
  } finally {
    await driver.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('rejects non-positive budget, pricing, or maxTokens', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-coding-cfg-'));
  const inner = new PiDurableSessionDriver({ workspaceRoot: root, dbPath: path.join(root, 'pi.sqlite') });
  try {
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', pricing: { input: 0, output: 2 }, maxTokens: 512, budgetUsd: 1,
    })).toThrow(/positive/i);
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', pricing: { input: 1, output: 2 }, maxTokens: 0, budgetUsd: 1,
    })).toThrow(/positive/i);
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', pricing: { input: 1, output: 2 }, maxTokens: 512, budgetUsd: -1,
    })).toThrow(/positive/i);
  } finally {
    void inner.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});