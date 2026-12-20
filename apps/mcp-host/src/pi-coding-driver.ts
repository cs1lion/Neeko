import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { writeDelivery } from './coding-artifacts.js';
import { startCodingMeter } from './coding-meter.js';
import { prepareCodingProject } from './coding-project.js';
import { startCodingResearch } from './coding-research.js';
import { requestVerification } from './coding-verifier.js';
import {
  openDriverIndexDb,
  type DurableSessionDriver,
  type DurableSessionSnapshot,
} from './durable-driver.js';
import { runPiCoding } from './pi-coding-client.js';

export interface PiCodingConfig {
  readonly repoRoot: string;
  readonly stateDir: string;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly verifierUrl: string;
  readonly pricing: { readonly input: number; readonly output: number };
  readonly maxTokens: number;
  readonly budgetUsd: number;
  /** Optional isolated read-only research intermediary endpoint and shared bearer. */
  readonly research?: { readonly url: string; readonly token: string };
}

type Snapshot = DurableSessionSnapshot & { readonly baseSha?: string };
type Active = {
  readonly controller: AbortController;
  steer?: (text: string) => Promise<boolean>;
  done?: Promise<void>;
};

const CODING_JOB_ID_RE = /^job_\d+_[a-f0-9]{8}$/;

/** Route ordinary `coding` jobs to isolated `pi --mode rpc` after submit. Never replay lost processes. */
export function withPiCoding(
  pi: DurableSessionDriver,
  workspace: string,
  config: PiCodingConfig,
): DurableSessionDriver {
  if (
    ![config.budgetUsd, config.pricing.input, config.pricing.output].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    !Number.isSafeInteger(config.maxTokens) ||
    config.maxTokens <= 0
  ) {
    throw new Error('pi_coding requires positive budget, maxTokens, and explicit input/output pricing');
  }
  mkdirSync(config.stateDir, { recursive: true });
  const db = openDriverIndexDb(path.join(config.stateDir, 'coding.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS coding (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)');
  const read = db.prepare('SELECT snapshot FROM coding WHERE id = ?');
  const write = db.prepare('INSERT OR REPLACE INTO coding VALUES (?, ?)');
  const active = new Map<string, Active>();
  let recovered = false;

  function get(id: string): Snapshot | null {
    const row = read.get(id);
    return row ? (JSON.parse(String(row.snapshot)) as Snapshot) : null;
  }

  function save(s: Snapshot): Snapshot {
    const updatedAt = new Date().toISOString();
    const next: Snapshot = { ...s, updatedAt, endedAt: s.status === 'running' ? null : updatedAt };
    write.run(s.sessionId, JSON.stringify(next));
    return next;
  }

  function fail(s: Snapshot, reason: string): Snapshot {
    return save({
      ...s,
      status: reason === 'cancelled_by_owner' ? 'cancelled' : 'failed',
      error: reason,
      tail: reason,
      summary: reason,
      exitCode: 1,
      artifactRefs: [],
    });
  }

  function recoverInterrupted(): void {
    if (recovered) return;
    recovered = true;
    const rows = db
      .prepare("SELECT snapshot FROM coding WHERE json_extract(snapshot, '$.status') = 'running'")
      .all();
    for (const row of rows) {
      const snap = JSON.parse(String(row.snapshot)) as Snapshot;
      if (!active.has(snap.sessionId)) {
        fail(snap, 'pi_coding_interrupted');
      }
    }
  }

  async function run(
    job: Active,
    initial: Snapshot,
    prompt: string,
    budget: number,
    timeoutMs: number,
  ): Promise<void> {
    const { sessionId: jobId, workspaceDir } = initial;
    const { controller } = job;
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort('coding_timeout'), timeoutMs);
    let snapshot = initial;
    const update = (patch: Partial<Snapshot>): void => {
      snapshot = save({ ...snapshot, ...patch });
    };
    const sources: Array<{ url: string; title: string }> = [];
    let meter: Awaited<ReturnType<typeof startCodingMeter>> | undefined;
    let research: Awaited<ReturnType<typeof startCodingResearch>> | undefined;
    try {
      const { baseSha } = await prepareCodingProject({ repoRoot: config.repoRoot, workspaceDir, signal });
      update({ baseSha, summary: 'Pi coding 正在编辑独立副本' });
      meter = await startCodingMeter({
        baseUrl: config.baseUrl,
        modelId: config.modelId,
        maxTokens: config.maxTokens,
        pricing: config.pricing,
        budgetUsdMicros: Math.floor(budget * 1e6),
        signal,
        onUsage: (usage) => update({ usage }),
        onFailure: (reason) => controller.abort(reason),
      });
      if (config.research) {
        research = await startCodingResearch({
          ...config.research,
          signal,
          onSource: (source) => { sources.push(source); },
        });
      }
      const summary = await runPiCoding({
        cwd: workspaceDir,
        stateDir: path.join(config.stateDir, 'pi-coding', jobId),
        baseUrl: meter.baseUrl,
        modelId: config.modelId,
        ...(research ? { researchUrl: research.url } : {}),
        prompt,
        signal,
        onReady: (steer) => { job.steer = steer; },
        onProgress: (tail) => update({ tail }),
      });
      delete job.steer;
      await Promise.all([meter.close(), research?.close()]);
      signal.throwIfAborted();
      if (!snapshot.usage.inputTokens) throw new Error('meter_missing_usage');
      update({ summary: '正在独立复验补丁', tail: '正在独立复验补丁' });
      const { patch, changedFiles, checks } = await requestVerification(
        config.verifierUrl,
        jobId,
        baseSha,
        signal,
      );
      if (checks.length === 0 || checks.some((check) => check.exitCode !== 0)) {
        throw new Error('verification_failed');
      }
      signal.throwIfAborted();
      const artifactRefs = await writeDelivery(workspace, jobId, patch, {
        jobId,
        baseSha,
        changedFiles,
        checks,
        usage: snapshot.usage,
        sources,
        patchSha256: createHash('sha256').update(patch).digest('hex'),
      });
      signal.throwIfAborted();
      update({ status: 'exited', exitCode: 0, artifactRefs, summary: summary.slice(-500), tail: summary });
    } catch (error) {
      fail(
        snapshot,
        signal.aborted
          ? String(signal.reason)
          : error instanceof Error
            ? error.message.slice(0, 1_000)
            : 'coding_failed',
      );
    } finally {
      clearTimeout(timer);
      await Promise.all([meter?.close().catch(() => undefined), research?.close().catch(() => undefined)]);
      active.delete(jobId);
    }
  }

  return {
    async init(): Promise<void> {
      recoverInterrupted();
      await pi.init?.();
    },
    getActiveSessionCount: () => active.size + (pi.getActiveSessionCount?.() ?? 0),
    async getSession(id) {
      recoverInterrupted();
      return get(id) ?? pi.getSession(id);
    },
    async startSession(req) {
      recoverInterrupted();
      const id = req.sessionId;
      const existing = get(id) ?? (await pi.getSession(id)) ?? get(id);
      if (existing) return existing;
      if (req.role !== 'coding') return pi.startSession(req);
      if (!CODING_JOB_ID_RE.test(id)) throw new Error('invalid_coding_job_id');
      const now = new Date().toISOString();
      const snapshot = save({
        sessionId: id,
        role: 'coding',
        status: 'running',
        workspaceMode: 'dir',
        workspaceDir: path.join(workspace, 'projects', id),
        worktreeBranch: null,
        startedAt: now,
        updatedAt: now,
        endedAt: null,
        pendingApproval: null,
        exitCode: null,
        usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 },
        summary: '正在准备独立副本',
        artifactRefs: [],
        tail: '',
      });
      const job: Active = { controller: new AbortController() };
      active.set(id, job);
      job.done = run(
        job,
        snapshot,
        req.prompt,
        Math.min(config.budgetUsd, req.budgetUsd ?? Infinity),
        req.timeoutMs ?? 1_800_000,
      );
      return snapshot;
    },
    async sendMessage(id, text, mode) {
      if (!get(id)) return pi.sendMessage(id, text, mode);
      return (await active.get(id)?.steer?.(text)) ?? false;
    },
    async deliverApprovalSignal(id, approval, decision, reason) {
      return get(id) ? false : pi.deliverApprovalSignal(id, approval, decision, reason);
    },
    async cancelSession(id) {
      if (!get(id)) return pi.cancelSession(id);
      const job = active.get(id);
      job?.controller.abort('cancelled_by_owner');
      await job?.done;
      return get(id);
    },
    async close(): Promise<void> {
      for (const job of active.values()) job.controller.abort('pi_coding_interrupted');
      await Promise.all([...active.values()].map((job) => job.done));
      db.close();
      await pi.close();
    },
  };
}