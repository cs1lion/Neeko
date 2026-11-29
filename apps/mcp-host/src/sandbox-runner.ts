import type { RemoteTaskArtifactRef } from '@neeko/protocol';
import {
  extractPrompt,
  tailLines,
  type CodingRunnerAdapter,
  type CodingRunnerContext,
  type CodingRunnerResult,
} from './coding-runner.js';

/**
 * `RemoteSandboxCodingRunner` — control-plane side of the coding domain split.
 *
 * The CLI is NOT spawned here. This runner posts the job to the `coding-sandbox`
 * worker over `coding_net` and polls it for progress; the only credentials it
 * carries are the sandbox worker token (never the MCP host auth token or the
 * callback HMAC secret). Local, Docker-less debugging falls back to
 * `SubprocessCliCodingRunner` when `NEEKO_MCP_SANDBOX_URL` is unset.
 */

export interface RemoteSandboxCodingRunnerOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly progressIntervalMs?: number;
  /** Injectable for tests / local hosts. */
  readonly fetchImpl?: typeof fetch;
}

interface SandboxSnapshot {
  jobId: string;
  status: 'running' | 'exited' | 'failed' | 'cancelled';
  exitCode: number | null;
  tail: string;
  startedAt: string;
  endedAt: string | null;
}

const MAX_POLL_FAILURES = 3;

export class RemoteSandboxCodingRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'remote-sandbox-coding-runner';
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly progressIntervalMs: number;

  constructor(options: RemoteSandboxCodingRunnerOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_500;
    this.progressIntervalMs = options.progressIntervalMs ?? 5_000;
  }

  private async request(pathname: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}${pathname}`, {
        ...init,
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    const prompt = extractPrompt(ctx.arguments);

    const created = await this.request('/jobs', {
      method: 'POST',
      body: JSON.stringify({ jobId: ctx.jobId, prompt }),
    });
    if (!created.ok) {
      const detail = await created.text().catch(() => '');
      throw new Error(`sandbox rejected job ${ctx.jobId} (HTTP ${created.status}): ${detail.slice(0, 300)}`);
    }

    let cancelRequested = false;
    const onAbort = (): void => {
      cancelRequested = true;
      void this.request(`/jobs/${encodeURIComponent(ctx.jobId)}/cancel`, { method: 'POST' }).catch(
        () => undefined,
      );
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });

    let lastProgressAtMs = 0;
    let lastTail = '';
    let pollFailures = 0;

    try {
      for (;;) {
        if (ctx.signal.aborted || cancelRequested) {
          throw new Error('cancelled_by_owner');
        }
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));

        let response: Response;
        try {
          response = await this.request(`/jobs/${encodeURIComponent(ctx.jobId)}`);
        } catch (err) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(
              `sandbox worker unreachable for job ${ctx.jobId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          continue;
        }
        if (response.status === 404) {
          throw new Error(`sandbox lost job ${ctx.jobId} (worker restarted)`);
        }
        if (!response.ok) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(`sandbox status failed for job ${ctx.jobId} (HTTP ${response.status})`);
          }
          continue;
        }
        pollFailures = 0;
        const snapshot = (await response.json()) as SandboxSnapshot;

        if (snapshot.status === 'running' && snapshot.tail !== lastTail) {
          lastTail = snapshot.tail;
          const now = Date.now();
          if (now - lastProgressAtMs >= this.progressIntervalMs) {
            lastProgressAtMs = now;
            const line = tailLines(snapshot.tail, 2);
            if (line.length > 0) {
              void ctx.emitProgress(`沙箱运行中… ${line}`).catch(() => undefined);
            }
          }
          continue;
        }

        if (snapshot.status === 'cancelled') {
          throw new Error('cancelled_by_owner');
        }

        const tail = tailLines(snapshot.tail, 12);
        if (snapshot.status === 'failed' || (snapshot.exitCode !== null && snapshot.exitCode !== 0)) {
          throw new Error(
            `coding CLI exited with code ${snapshot.exitCode ?? 'null'}: ${tail.slice(0, 400)}`,
          );
        }
        if (snapshot.status === 'exited') {
          return {
            summary: tail.length > 0 ? tail.slice(0, 500) : `sandbox job ${ctx.jobId} finished`,
            artifactRefs: [] as readonly RemoteTaskArtifactRef[],
          };
        }
      }
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  }

  /** The sandbox worker has no interactive stdin channel; steering is a no-op. */
  async steer(): Promise<boolean> {
    return false;
  }
}
