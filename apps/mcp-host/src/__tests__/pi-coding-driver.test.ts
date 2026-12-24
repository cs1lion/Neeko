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
    verifierToken: 'verifier-test-token-0123456789abcdef',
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
      verifierUrl: 'http://127.0.0.1/verify', verifierToken: 'verifier-test-token-0123456789abcdef', pricing: { input: 0, output: 2 }, maxTokens: 512, budgetUsd: 1,
    })).toThrow(/positive/i);
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', verifierToken: 'verifier-test-token-0123456789abcdef', pricing: { input: 1, output: 2 }, maxTokens: 0, budgetUsd: 1,
    })).toThrow(/positive/i);
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', verifierToken: 'verifier-test-token-0123456789abcdef', pricing: { input: 1, output: 2 }, maxTokens: 512, budgetUsd: -1,
    })).toThrow(/positive/i);
  } finally {
    void inner.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
it('rejects a PiCoding config without a verifier token (T9 / D-03)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-coding-token-'));
  const inner = new PiDurableSessionDriver({ workspaceRoot: root, dbPath: path.join(root, 'pi.sqlite') });
  try {
    expect(() => withPiCoding(inner, root, {
      stateDir: root, repoRoot: root, modelId: 'fake', baseUrl: 'http://127.0.0.1',
      verifierUrl: 'http://127.0.0.1/verify', verifierToken: '',
      pricing: { input: 1, output: 2 }, maxTokens: 512, budgetUsd: 1,
    })).toThrow(/verifier token/i);
  } finally {
    void inner.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('fails closed when research config is invalid while passing role=research through to pi-durable', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'pi-coding-research-cfg-'));
  const repoRoot = path.join(root, 'repo');
  const workspaceRoot = path.join(root, 'workspace');
  mkdirSync(repoRoot, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repoRoot });
  writeFileSync(path.join(repoRoot, 'README.md'), 'base\n');
  execFileSync('git', ['add', '.'], { cwd: repoRoot });
  execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '-qm', 'base'], { cwd: repoRoot });

  const innerStart = vi.fn(async (req: { sessionId: string; role?: string }) => ({
    sessionId: req.sessionId,
    role: (req.role ?? 'research') as 'research',
    status: 'exited' as const,
    workspaceMode: 'dir' as const,
    workspaceDir: workspaceRoot,
    worktreeBranch: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    pendingApproval: null,
    exitCode: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 },
    summary: 'ok',
    artifactRefs: [],
    tail: '',
  }));
  const fakeInner: DurableSessionDriver = {
    init: vi.fn(async () => undefined),
    getActiveSessionCount: () => 0,
    startSession: innerStart,
    getSession: vi.fn(async () => null),
    sendMessage: vi.fn(async () => true),
    deliverApprovalSignal: vi.fn(async () => true),
    cancelSession: vi.fn(async () => null),
    close: vi.fn(async () => undefined),
  };
  const loopbackBase = ['http:', '', '127.0.0.1:1'].join('/');
  const researchLoopback = ['http:', '', '127.0.0.1:8787', 'research'].join('/');
  const driver = withPiCoding(fakeInner, workspaceRoot, {
    stateDir: root,
    repoRoot,
    modelId: 'fake',
    baseUrl: `${loopbackBase}/v1`,
    verifierUrl: `${loopbackBase}/verify`,
    verifierToken: 'verifier-test-token-0123456789abcdef',
    pricing: { input: 1, output: 2 },
    maxTokens: 512,
    budgetUsd: 1,
    research: { url: researchLoopback, token: '   ' },
  });
  try {
    await driver.init?.();
    await driver.startSession({ role: 'research', sessionId: 'job_8_aaaabbbb', prompt: 'passthrough' });
    expect(innerStart).toHaveBeenCalledTimes(1);

    await driver.startSession({ role: 'coding', sessionId: 'job_9_aaaabbbb', prompt: 'edit' });
    await vi.waitFor(async () => {
      const snap = await driver.getSession('job_9_aaaabbbb');
      expect(snap?.status).toBe('failed');
      expect(snap?.error).toContain('invalid_research_config');
      expect(snap?.artifactRefs).toEqual([]);
    }, { timeout: 10_000 });
  } finally {
    await driver.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});