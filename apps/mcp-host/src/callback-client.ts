import crypto from 'node:crypto';
import { RemoteTaskEventSchema, type Clock, type RemoteTaskEvent, systemClock } from '@neeko/protocol';

/**
 * HMAC-SHA256 + timestamp signed callback push (Phase 4, issue #40).
 *
 * Byte-for-byte compatible with the Phase 3 Gateway verifier
 * (`apps/gateway/src/webhook-verify.ts::verifyMcpHostSignature`):
 *   signature = "sha256=" + HMAC_SHA256(secret, `${timestamp}.${rawBody}`)
 *   headers   = x-neeko-mcp-timestamp / x-neeko-mcp-signature
 *
 * Retry policy: exponential backoff on network errors and 5xx (never on 4xx);
 * total exhaustion is *logged only* — a lost callback is recovered by the
 * Brain's `reconcileActiveTasks()` polling fallback, so it must never crash a job.
 */

export interface CallbackClientOptions {
  readonly secret: string;
  readonly clock?: Clock;
  readonly maxAttempts?: number;
  readonly backoffBaseMs?: number;
  readonly backoffFactors?: readonly number[];
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onLog?: (line: string) => void;
  /** Injectable sleep so tests never actually wait out backoff windows. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface CallbackDeliveryResult {
  readonly delivered: boolean;
  readonly attempts: number;
  readonly status: number | null;
  readonly error?: string;
}

const DEFAULT_BACKOFF_MS = [500, 1_500, 3_000] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CallbackClient {
  private readonly clock: Clock;
  private readonly maxAttempts: number;
  private readonly backoffMs: readonly number[];
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly onLog: (line: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: CallbackClientOptions) {
    this.clock = options.clock ?? systemClock;
    // maxAttempts counts the *initial* try; backoff list length also bounds it.
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_BACKOFF_MS.length + 1);
    this.backoffMs = options.backoffFactors ?? DEFAULT_BACKOFF_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.onLog = options.onLog ?? (() => undefined);
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * Sign and POST one `RemoteTaskEvent`. Returns a delivery summary instead of
   * throwing so job pipelines can never be killed by an unreachable Brain.
   */
  public async send(
    callbackUrl: string,
    event: RemoteTaskEvent,
  ): Promise<CallbackDeliveryResult> {
    let parsed: RemoteTaskEvent;
    try {
      parsed = RemoteTaskEventSchema.parse(event);
    } catch (err) {
      // Local contract violation: nothing to retry, and it must not crash the job.
      const message = err instanceof Error ? err.message : String(err);
      this.onLog(`[callback] rejected invalid RemoteTaskEvent locally: ${message}`);
      return { delivered: false, attempts: 0, status: null, error: `invalid_event: ${message}` };
    }

    const rawBody = JSON.stringify(parsed);

    let lastStatus: number | null = null;
    let lastError: string | undefined;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        // Re-sign with a fresh timestamp on every attempt: a retry arriving
        // after the clock-skew window must not resend a stale timestamp
        // (AUD-27). The rawBody is unchanged between attempts.
        const timestamp = String(this.clock.nowMs());
        const signature = `sha256=${crypto
          .createHmac('sha256', this.options.secret)
          .update(`${timestamp}.${rawBody}`, 'utf8')
          .digest('hex')}`;
        const res = await this.fetchFn(callbackUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-neeko-mcp-timestamp': timestamp,
            'x-neeko-mcp-signature': signature,
          },
          body: rawBody,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        lastStatus = res.status;
        if (res.ok) {
          return { delivered: true, attempts: attempt, status: res.status };
        }
        const text = await res.text().catch(() => '');
        lastError = `HTTP ${res.status} ${text.slice(0, 160)}`.trim();
        // 4xx = the Brain rejected the payload (bad signature/schema/replay):
        // retrying can't help, and hammering looks like an attack.
        if (res.status >= 400 && res.status < 500) {
          this.onLog(
            `[callback] ${parsed.kind} for ${parsed.jobId} rejected (${lastError}); not retrying`,
          );
          return { delivered: false, attempts: attempt, status: res.status, error: lastError };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }

      if (attempt < this.maxAttempts) {
        const waitMs = this.backoffMs[Math.min(attempt - 1, this.backoffMs.length - 1)] ?? 3_000;
        await this.sleep(waitMs);
      }
    }

    // Exhausted: reconcileActiveTasks() polling will catch the state up later.
    this.onLog(
      `[callback] delivery failed after ${this.maxAttempts} attempts for ${parsed.kind}/${parsed.jobId}: ${lastError ?? 'unknown'} (relying on Brain status polling)`,
    );
    return { delivered: false, attempts: this.maxAttempts, status: lastStatus, error: lastError };
  }
}
