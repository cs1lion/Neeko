import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { verifyCodingProject } from './coding-project.js';

export const MIN_VERIFIER_TOKEN_LENGTH = 16;

function verifierTokenDigest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function isAuthorizedRequest(req: http.IncomingMessage, expectedDigest: Buffer): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = header.slice('Bearer '.length).trim();
  if (provided.length === 0) return false;
  return timingSafeEqual(verifierTokenDigest(provided), expectedDigest);
}

const request = z.object({
  jobId: z.string().regex(/^job_\d+_[a-f0-9]{8}$/),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/),
}).strict();
export const commandsSchema = z.array(z.array(z.string().min(1)).min(1)).min(1).max(10);
const result = z.object({
  ...request.shape,
  patch: z.string().min(1).max(2_800_000).transform(value => Buffer.from(value, 'base64')),
  changedFiles: z.array(z.string().min(1)).min(1),
  checks: z.array(z.object({command: z.array(z.string()).min(1), exitCode: z.literal(0), output: z.string()})).min(1),
});

export interface VerificationRequestOptions {
  /** Total busy-wait budget in ms for HTTP 409 `verifier_busy` retries (default 10 min). */
  readonly busyRetryTimeoutMs?: number;
  /** Initial backoff delay in ms on first `409 verifier_busy` (default 250 ms). */
  readonly busyRetryInitialDelayMs?: number;
  /** Maximum backoff delay cap in ms between retries (default 2500 ms). */
  readonly busyRetryMaxDelayMs?: number;
  /** Optional observer invoked before sleeping on each `409 verifier_busy` retry. */
  readonly onBusyRetry?: (info: {
    readonly attempt: number;
    readonly delayMs: number;
    readonly elapsedMs: number;
  }) => void;
}

const DEFAULT_BUSY_RETRY_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_BUSY_RETRY_INITIAL_DELAY_MS = 250;
const DEFAULT_BUSY_RETRY_MAX_DELAY_MS = 2_500;

function nonNegativeFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isVerifierBusyResponse(status: number, bodyText: string): boolean {
  return status === 409 && bodyText.includes('verifier_busy');
}

export async function requestVerification(
  url: string,
  jobId: string,
  baseSha: string,
  signal: AbortSignal,
  token: string,
  options: VerificationRequestOptions = {},
) {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (trimmedToken.length < MIN_VERIFIER_TOKEN_LENGTH) {
    throw new Error('verifier_token_required');
  }
  const busyRetryTimeoutMs = nonNegativeFinite(
    options.busyRetryTimeoutMs,
    DEFAULT_BUSY_RETRY_TIMEOUT_MS,
  );
  const initialDelayMs = nonNegativeFinite(
    options.busyRetryInitialDelayMs,
    DEFAULT_BUSY_RETRY_INITIAL_DELAY_MS,
  );
  const maxDelayMs = Math.max(
    initialDelayMs,
    nonNegativeFinite(options.busyRetryMaxDelayMs, DEFAULT_BUSY_RETRY_MAX_DELAY_MS),
  );
  const payload = JSON.stringify({ jobId, baseSha });
  const startedAt = Date.now();
  const deadline = startedAt + busyRetryTimeoutMs;

  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal,
      headers: {'content-type': 'application/json', authorization: `Bearer ${trimmedToken}`},
      body: payload,
    });
    if (response.ok) {
      const verified = result.parse(await response.json());
      if (verified.jobId !== jobId || verified.baseSha !== baseSha) {
        throw new Error('verification_mismatch');
      }
      return verified;
    }

    const bodyText = (await response.text()).slice(0, 1000);
    if (!isVerifierBusyResponse(response.status, bodyText)) {
      throw new Error(`verification_failed: ${bodyText}`);
    }

    signal.throwIfAborted();
    const now = Date.now();
    const remainingMs = deadline - now;
    if (remainingMs <= 0) {
      throw new Error(`verification_failed: ${bodyText}`);
    }

    const baseDelayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.min(attempt, 30));
    const jitteredDelayMs = Math.min(
      maxDelayMs,
      Math.round(baseDelayMs * (0.75 + Math.random() * 0.5)),
    );
    const delayMs = Math.min(remainingMs, jitteredDelayMs);
    options.onBusyRetry?.({
      attempt: attempt + 1,
      delayMs,
      elapsedMs: Math.max(0, now - startedAt),
    });
    await sleepWithAbort(delayMs, signal);
  }
}

// Dedicated internal network. The agent cannot supply a command, repository or destination.
// Callers must authenticate with the shared `NEEKO_CODING_VERIFIER_TOKEN` bearer secret (D-03).
export function createVerifier(options: {
  repoRoot: string;
  workspaceRoot: string;
  commands: string[][];
  token: string;
}) {
  const commands = commandsSchema.parse(options.commands);
  const token = typeof options.token === 'string' ? options.token.trim() : '';
  if (token.length < MIN_VERIFIER_TOKEN_LENGTH) {
    throw new Error(
      `coding-verifier requires a token of at least ${MIN_VERIFIER_TOKEN_LENGTH} characters (NEEKO_CODING_VERIFIER_TOKEN)`,
    );
  }
  const expectedDigest = verifierTokenDigest(token);
  const active = new Set<string>();
  return http.createServer(async (req, res) => {
    if (!isAuthorizedRequest(req, expectedDigest)) {
      res.writeHead(401, {'content-type': 'text/plain'}).end('unauthorized');
      return;
    }
    if (req.url === '/health' && req.method === 'GET') { res.end('ok'); return; }
    if (req.url !== '/verify' || req.method !== 'POST') { res.writeHead(404).end(); return; }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let input: z.infer<typeof request>;
    try {
      let body = '';
      for await (const chunk of req) {
        body += String(chunk);
        if (body.length > 512) throw new Error('oversized_request');
      }
      input = request.parse(JSON.parse(body));
    } catch { res.writeHead(400).end('invalid_request'); return; }
    if (active.has(input.jobId) || active.size >= 2) { res.writeHead(409).end('verifier_busy'); return; }
    active.add(input.jobId);
    try {
      const verified = await verifyCodingProject({
        repoRoot: options.repoRoot, workspaceDir: path.join(options.workspaceRoot, 'projects', input.jobId),
        baseSha: input.baseSha, commands,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]),
      });
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
        ...input, ...verified, patch: verified.patch.toString('base64'),
      }));
    } catch (e) {
      res.writeHead(422).end(e instanceof Error ? e.message.slice(0, 1000) : 'verification_failed');
    } finally { active.delete(input.jobId); }
  });
}
