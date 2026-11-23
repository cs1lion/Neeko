import {
  BrainCooldownError,
  systemClock,
  type BrainWakeController,
  type BrainWakeStatus,
  type Clock,
} from '@neeko/protocol';

/**
 * Default Step 3 wake controller for local development.
 */
export class LocalWakeController implements BrainWakeController {
  public readonly controllerId = 'local-noop-wake';

  public async ensureAwake(): Promise<void> {
    // Local Brain process is already reachable directly; no VM wake needed.
  }

  public async getStatus(): Promise<BrainWakeStatus> {
    return { state: 'awake' };
  }
}

export interface InstaBoxWakeControllerOptions {
  readonly machineId: string;
  readonly apiKey: string;
  readonly brainBaseUrl: string;
  readonly internalToken?: string;
  readonly apiBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly clock?: Clock;
  readonly activeWindowMs?: number;
  readonly wakeTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export class InstaBoxWakeController implements BrainWakeController {
  public readonly controllerId = 'instabox-wake';

  private readonly machineId: string;
  private readonly apiKey: string;
  private readonly brainBaseUrl: string;
  private readonly internalToken?: string;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly clock: Clock;
  private readonly activeWindowMs: number;
  private readonly wakeTimeoutMs: number;
  private readonly pollIntervalMs: number;

  private lastAwakeAtMs = -Infinity;
  private cooldownUntilMs = -Infinity;
  private inFlightWake: Promise<void> | null = null;

  constructor(options: InstaBoxWakeControllerOptions) {
    this.machineId = options.machineId;
    this.apiKey = options.apiKey;
    this.brainBaseUrl = options.brainBaseUrl.replace(/\/+$/, '');
    this.internalToken = options.internalToken;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.instabox.sh').replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
    this.clock = options.clock ?? systemClock;
    this.activeWindowMs = options.activeWindowMs ?? 15_000;
    this.wakeTimeoutMs = options.wakeTimeoutMs ?? 20_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 300;
  }

  public async getStatus(): Promise<BrainWakeStatus> {
    const now = this.clock.nowMs();
    if (now < this.cooldownUntilMs) {
      return {
        state: 'cooldown',
        cooldownUntil: new Date(this.cooldownUntilMs).toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownUntilMs - now) / 1000)),
      };
    }
    if (now - this.lastAwakeAtMs < this.activeWindowMs) {
      return { state: 'awake' };
    }
    const reachable = await this.probeBrainHealth();
    if (reachable) {
      this.lastAwakeAtMs = this.clock.nowMs();
      return { state: 'awake' };
    }
    return { state: 'paused' };
  }

  public async ensureAwake(): Promise<void> {
    const now = this.clock.nowMs();
    if (now < this.cooldownUntilMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((this.cooldownUntilMs - now) / 1000));
      throw new BrainCooldownError('InstaBox is in max-run cooldown', {
        cooldownUntil: new Date(this.cooldownUntilMs).toISOString(),
        retryAfterSeconds,
      });
    }

    if (now - this.lastAwakeAtMs < this.activeWindowMs) {
      return;
    }

    if (this.inFlightWake) {
      return this.inFlightWake;
    }

    this.inFlightWake = this.performWake().finally(() => {
      this.inFlightWake = null;
    });
    return this.inFlightWake;
  }

  private async probeBrainHealth(): Promise<boolean> {
    try {
      const res = await this.fetchFn(`${this.brainBaseUrl}/internal/health`, {
        method: 'GET',
        headers: this.internalToken
          ? { 'x-neeko-internal-token': this.internalToken }
          : undefined,
        signal: AbortSignal.timeout(4_000),
      });
      return res.ok || res.status === 401;
    } catch {
      return false;
    }
  }

  private async performWake(): Promise<void> {
    if (await this.probeBrainHealth()) {
      this.lastAwakeAtMs = this.clock.nowMs();
      return;
    }

    const wakeRes = await this.fetchFn(
      `${this.apiBaseUrl}/v1/machines/${encodeURIComponent(this.machineId)}/wake`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(8_000),
      },
    );

    if (wakeRes.status === 409) {
      let retrySec = 600;
      let cooldownUntilIso: string | undefined;
      const retryHeader = wakeRes.headers.get('retry-after');
      if (retryHeader && Number.isFinite(Number(retryHeader))) {
        retrySec = Math.max(1, Number(retryHeader));
      }
      try {
        const errBody = (await wakeRes.json()) as {
          error?: { retryAfterSeconds?: number; cooldownUntil?: string };
          retryAfterSeconds?: number;
          cooldownUntil?: string;
        };
        const bodyRetry = errBody.error?.retryAfterSeconds ?? errBody.retryAfterSeconds;
        if (typeof bodyRetry === 'number' && bodyRetry > 0) {
          retrySec = bodyRetry;
        }
        const bodyUntil = errBody.error?.cooldownUntil ?? errBody.cooldownUntil;
        if (typeof bodyUntil === 'string' && !Number.isNaN(Date.parse(bodyUntil))) {
          cooldownUntilIso = bodyUntil;
        }
      } catch {
        // Ignore parse error on 409 payload
      }

      this.cooldownUntilMs = cooldownUntilIso
        ? Date.parse(cooldownUntilIso)
        : this.clock.nowMs() + retrySec * 1000;

      throw new BrainCooldownError('InstaBox is in max-run cooldown', {
        cooldownUntil: new Date(this.cooldownUntilMs).toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownUntilMs - this.clock.nowMs()) / 1000)),
      });
    }

    if (!wakeRes.ok) {
      const text = await wakeRes.text().catch(() => '');
      throw new Error(`InstaBox wake API HTTP ${wakeRes.status}: ${text.slice(0, 200)}`);
    }

    const deadlineMs = Date.now() + this.wakeTimeoutMs;
    while (Date.now() < deadlineMs) {
      if (await this.probeBrainHealth()) {
        this.lastAwakeAtMs = this.clock.nowMs();
        return;
      }
      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }

    throw new Error(`Timed out waiting for InstaBox machine ${this.machineId} to become ready`);
  }
}
