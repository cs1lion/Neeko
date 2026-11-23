import type { BrainDeltaEvent, BrainEventPushBatch } from '@neeko/protocol';

export interface SerialReversePusherOptions {
  readonly gatewayEventsUrl: string | (() => string);
  readonly internalToken: string;
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  /** Optional human-readable log sink (never receives the internal token or payloads). */
  readonly onLog?: (line: string) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serialized FIFO push queue from Brain -> Gateway (`POST /internal/brain-events`).
 * Zero idle heartbeat traffic (compatible with InstaBox 30-min auto-pause).
 */
export class SerialReversePusher {
  private readonly gatewayEventsUrl: string | (() => string);
  private readonly internalToken: string;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly onLog?: (line: string) => void;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: SerialReversePusherOptions) {
    this.gatewayEventsUrl = options.gatewayEventsUrl;
    this.internalToken = options.internalToken;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 120;
    this.onLog = options.onLog;
  }

  public push(events: readonly BrainDeltaEvent[]): Promise<void> {
    if (events.length === 0) return this.chain;
    const batch: BrainEventPushBatch = { events: [...events] };

    this.chain = this.chain
      .then(() => this.sendWithRetry(batch))
      .catch(() => {
        // Keep queue alive if Gateway is temporarily offline; clients resync via /internal/snapshot
      });
    return this.chain;
  }

  public async drain(): Promise<void> {
    await this.chain;
  }

  private async sendWithRetry(batch: BrainEventPushBatch): Promise<void> {
    const url =
      typeof this.gatewayEventsUrl === 'function'
        ? this.gatewayEventsUrl()
        : this.gatewayEventsUrl;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-neeko-internal-token': this.internalToken,
          },
          body: JSON.stringify(batch),
        });
        if (res.ok) return;
        if (res.status >= 400 && res.status < 500) {
          this.onLog?.(
            `delta push rejected by gateway (status=${res.status}, events=${batch.events.length}); not retrying`,
          );
          return;
        }
        this.onLog?.(
          `delta push failed (status=${res.status}, events=${batch.events.length}, attempt=${attempt + 1}/${this.maxRetries})`,
        );
      } catch (err) {
        this.onLog?.(
          `delta push error: ${err instanceof Error ? err.message : String(err)} ` +
            `(attempt=${attempt + 1}/${this.maxRetries})`,
        );
      }

      if (attempt < this.maxRetries - 1) {
        await sleep(this.baseDelayMs * Math.pow(2, attempt));
      }
    }
    this.onLog?.(`delta push dropped after ${this.maxRetries} attempts (events=${batch.events.length})`);
  }
}
