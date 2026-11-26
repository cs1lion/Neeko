import {
  DeskBriefResponseSchema,
  SessionSnapshotSchema,
  VoiceContextSnapshotSchema,
  type BrainWakeController,
  type DeskBriefResponse,
  type EmotionMomentType,
  type InboxEvent,
  type SessionSnapshot,
  type SimulateEventRequest,
  type VoiceContextSnapshot,
} from '@neeko/protocol';
import { LocalWakeController } from './wake-controller.js';

export interface BrainTransport {
  healthCheck(): Promise<boolean>;
  getSnapshot(): Promise<SessionSnapshot>;
  getDeskBrief?(): Promise<DeskBriefResponse>;
  getVoiceContext?(): Promise<VoiceContextSnapshot>;
  enqueueEvent(event: InboxEvent): Promise<{ inserted: boolean }>;
  simulate(req: SimulateEventRequest): Promise<{ eventId: string; inserted: boolean }>;
  debugEmotion(payload: {
    action: 'trigger_moment' | 'fast_forward_decay' | 'reset';
    momentType?: EmotionMomentType;
  }): Promise<unknown>;
  debugDreaming(): Promise<unknown>;
}

export interface HttpBrainTransportOptions {
  readonly brainBaseUrl: string | (() => string);
  readonly internalToken: string;
  readonly wakeController?: BrainWakeController;
}

export class HttpBrainTransport implements BrainTransport {
  private readonly brainBaseUrl: string | (() => string);
  private readonly internalToken: string;
  private readonly wakeController: BrainWakeController;

  constructor(options: HttpBrainTransportOptions) {
    this.brainBaseUrl = options.brainBaseUrl;
    this.internalToken = options.internalToken;
    this.wakeController = options.wakeController ?? new LocalWakeController();
  }

  private getBaseUrl(): string {
    const raw =
      typeof this.brainBaseUrl === 'function' ? this.brainBaseUrl() : this.brainBaseUrl;
    return raw.replace(/\/$/, '');
  }

  private async requestJson(path: string, init: RequestInit = {}): Promise<unknown> {
    await this.wakeController.ensureAwake();
    const res = await fetch(`${this.getBaseUrl()}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': this.internalToken,
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Brain internal HTTP ${res.status} on ${path}: ${text}`);
    }
    return res.json() as Promise<unknown>;
  }

  public async healthCheck(): Promise<boolean> {
    try {
      await this.requestJson('/internal/health', { method: 'GET' });
      return true;
    } catch {
      return false;
    }
  }

  public async getSnapshot(): Promise<SessionSnapshot> {
    const data = await this.requestJson('/internal/snapshot', { method: 'GET' });
    return SessionSnapshotSchema.parse(data);
  }

  public async getDeskBrief(): Promise<DeskBriefResponse> {
    const data = await this.requestJson('/internal/desk-brief', { method: 'GET' });
    return DeskBriefResponseSchema.parse(data);
  }

  public async getVoiceContext(): Promise<VoiceContextSnapshot> {
    const data = await this.requestJson('/internal/voice/context', { method: 'GET' });
    return VoiceContextSnapshotSchema.parse(data);
  }

  public async enqueueEvent(event: InboxEvent): Promise<{ inserted: boolean }> {
    const data = (await this.requestJson('/internal/inbox', {
      method: 'POST',
      body: JSON.stringify(event),
    })) as { inserted: boolean };
    return { inserted: Boolean(data.inserted) };
  }

  public async simulate(req: SimulateEventRequest): Promise<{ eventId: string; inserted: boolean }> {
    const data = (await this.requestJson('/internal/simulate', {
      method: 'POST',
      body: JSON.stringify(req),
    })) as { eventId: string; inserted: boolean };
    return data;
  }

  public async debugEmotion(payload: {
    action: 'trigger_moment' | 'fast_forward_decay' | 'reset';
    momentType?: EmotionMomentType;
  }): Promise<unknown> {
    return this.requestJson('/internal/debug/emotion', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public async debugDreaming(): Promise<unknown> {
    return this.requestJson('/internal/debug/dreaming', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }
}
