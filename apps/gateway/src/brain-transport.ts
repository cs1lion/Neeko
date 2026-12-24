import {
  context,
  SpanKind,
  SpanStatusCode,
  type Tracer,
} from '@opentelemetry/api';
import {
  ATTR,
  SPAN_NAMES,
  createSpanLinkFromTraceparent,
  extractContextFromTraceparent,
  injectTraceparent,
} from '@neeko/telemetry';
import {
  DeskBriefResponseSchema,
  FastRecallResponseSchema,
  LlmModelSelectionStateSchema,
  SessionSnapshotSchema,
  VoiceContextSnapshotSchema,
  type BrainWakeController,
  type DeskBriefResponse,
  type EmotionMomentType,
  type FastRecallRequest,
  type FastRecallResponse,
  type InboxEvent,
  type LlmModelSelectionState,
  type SessionSnapshot,
  type SimulateEventRequest,
  type VoiceContextSnapshot,
} from '@neeko/protocol';
import { LocalWakeController } from './wake-controller.js';
import {
  SelfAwarenessViewResponseSchema,
  type SelfAwarenessViewResponse,
} from './self-awareness-proxy.js';

export interface MediaArtifactStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly contentType: string;
  readonly contentLength?: number;
}

/** Default hard ceiling for streamed media artifacts (100 MiB), enforced on actual bytes read. */
export const MEDIA_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Typed Brain-side HTTP failure. Carries the real upstream status code and a
 * sanitized message parsed from the Brain's `{ error }` body (no internal
 * paths, URLs, or tokens are forwarded).
 */
export class BrainHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BrainHttpError';
    this.status = status;
  }
}

/**
 * Wrap an upstream media body with a byte-counting enforcing stream. The
 * declared `content-length` header is only an upfront hint: the actual
 * accumulated bytes are counted per chunk, and once they exceed the limit the
 * underlying reader is cancelled and the stream errors out — covering both
 * missing and lying `content-length` headers.
 */
export function enforceMediaArtifactByteLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let totalBytes = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let next: Awaited<ReturnType<typeof reader.read>>;
      try {
        next = await reader.read();
      } catch (readErr) {
        await reader.cancel().catch(() => undefined);
        controller.error(readErr instanceof Error ? readErr : new Error(String(readErr)));
        return;
      }
      if (next.done) {
        controller.close();
        return;
      }
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        controller.error(
          new Error(`Media artifact exceeds maxBytes (${maxBytes} bytes)`),
        );
        return;
      }
      controller.enqueue(next.value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

export interface BrainTransport {
  healthCheck(): Promise<boolean>;
  getSnapshot(): Promise<SessionSnapshot>;
  downloadArtifact?(jobId: string, file: string): Promise<Buffer | null>;
  openMediaArtifactStream?(jobId: string, file: string): Promise<MediaArtifactStreamResult | null>;
  getDeskBrief?(): Promise<DeskBriefResponse>;
  getSelfAwareness?(): Promise<SelfAwarenessViewResponse>;
  getModels?(): Promise<LlmModelSelectionState>;
  setPreferredModel?(model: string | null): Promise<LlmModelSelectionState>;
  getVoiceContext?(): Promise<VoiceContextSnapshot>;
  fastRecall?(input: FastRecallRequest, options?: { readonly signal?: AbortSignal }): Promise<FastRecallResponse>;
  enqueueEvent(event: InboxEvent): Promise<{ inserted: boolean }>;
  cancelEvent?(eventId: string): Promise<{ cancelledPending: boolean; abortedInFlight: boolean }>;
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
  /**
   * T2 owner control-plane credential. Sent ONLY by explicit control-plane
   * mutation methods (setPreferredModel/simulate/debugEmotion/debugDreaming);
   * never attached by requestJson globally, never on inbox/cancel/fastRecall/GET.
   */
  readonly ownerToken?: string;
  readonly wakeController?: BrainWakeController;
  readonly tracer?: Tracer;
  /**
   * Override the streamed media artifact byte ceiling (unit tests only).
   * Must be a positive safe integer; otherwise the default is used.
   */
  readonly mediaMaxBytes?: number;
}

export class HttpBrainTransport implements BrainTransport {
  private readonly brainBaseUrl: string | (() => string);
  private readonly internalToken: string;
  private readonly ownerToken: string | null;
  private readonly wakeController: BrainWakeController;
  private readonly tracer?: Tracer;
  private readonly mediaMaxBytes: number;

  constructor(options: HttpBrainTransportOptions) {
    this.brainBaseUrl = options.brainBaseUrl;
    this.internalToken = options.internalToken;
    this.ownerToken =
      typeof options.ownerToken === 'string' && options.ownerToken.length > 0
        ? options.ownerToken
        : null;
    this.wakeController = options.wakeController ?? new LocalWakeController();
    this.tracer = options.tracer;
    this.mediaMaxBytes =
      options.mediaMaxBytes !== undefined &&
      Number.isSafeInteger(options.mediaMaxBytes) &&
      options.mediaMaxBytes > 0
        ? options.mediaMaxBytes
        : MEDIA_ARTIFACT_MAX_BYTES;
  }

  private getBaseUrl(): string {
    const raw =
      typeof this.brainBaseUrl === 'function' ? this.brainBaseUrl() : this.brainBaseUrl;
    return raw.replace(/\/$/, '');
  }

  private async ensureAwakeWithSignal(signal?: AbortSignal | null): Promise<void> {
    if (!signal) {
      await this.wakeController.ensureAwake();
      return;
    }
    if (signal.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error('Aborted before Brain wake completed');
    }
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error('Aborted while awaiting Brain wake'),
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const wakePromise = this.wakeController.ensureAwake();
    // Prevent unhandled rejections if the caller aborts before ensureAwake settles.
    wakePromise.catch(() => undefined);
    try {
      await Promise.race([wakePromise, abortPromise]);
    } finally {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  private async requestJson(
    path: string,
    init: RequestInit = {},
    options: { readonly ownerCredential?: boolean } = {},
  ): Promise<unknown> {
    await this.ensureAwakeWithSignal(init.signal);
    const res = await fetch(`${this.getBaseUrl()}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': this.internalToken,
        ...(options.ownerCredential === true && this.ownerToken !== null
          ? { 'x-neeko-owner-token': this.ownerToken }
          : {}),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let safeMessage = '';
      try {
        const parsed: unknown = text.trim().length > 0 ? JSON.parse(text) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const candidate = (parsed as Record<string, unknown>).error;
          if (typeof candidate === 'string') {
            safeMessage = candidate.trim();
          }
        }
      } catch {
        // Non-JSON Brain body: fall back to a generic sanitized message.
      }
      if (safeMessage.length === 0) {
        safeMessage = `Brain request failed (HTTP ${res.status})`;
      }
      throw new BrainHttpError(res.status, safeMessage);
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

  public async downloadArtifact(jobId: string, file: string): Promise<Buffer | null> {
    if (!/^job_\d+_[a-f0-9]{8}$/.test(jobId) || (file !== 'changes.patch' && file !== 'verification.json')) {
      return null;
    }
    const maxBytes = 2 * 1024 * 1024;
    const signal = AbortSignal.timeout(30_000);
    await this.ensureAwakeWithSignal(signal);
    const response = await fetch(
      `${this.getBaseUrl()}/internal/artifacts/${encodeURIComponent(jobId)}/${encodeURIComponent(file)}`,
      {
        signal,
        redirect: 'error',
        headers: { 'x-neeko-internal-token': this.internalToken },
      },
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const headerLength = response.headers.get('content-length');
    const declaredSize = headerLength !== null && headerLength.trim() !== '' ? Number(headerLength) : null;
    if (declaredSize !== null && (!Number.isSafeInteger(declaredSize) || declaredSize < 1 || declaredSize > maxBytes)) {
      await response.body.cancel();
      return null;
    }
    const limit = declaredSize ?? maxBytes;
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const chunk = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
        total += chunk.length;
        if (total > limit) {
          await reader.cancel();
          return null;
        }
        chunks.push(chunk);
      }
    } catch {
      await reader.cancel().catch(() => undefined);
      return null;
    } finally {
      reader.releaseLock();
    }
    if (total < 1 || (declaredSize !== null && total !== declaredSize)) {
      return null;
    }
    return Buffer.concat(chunks, total);
  }

  public async openMediaArtifactStream(
    jobId: string,
    file: string,
  ): Promise<MediaArtifactStreamResult | null> {
    if (
      !/^job_\d+_[a-f0-9]{8}$/.test(jobId) ||
      !/^[a-zA-Z0-9._-]+\.(?:mp4|webm|png|jpg|jpeg|webp)$/.test(file) ||
      file.includes('..')
    ) {
      return null;
    }
    const maxBytes = this.mediaMaxBytes;
    await this.ensureAwakeWithSignal(AbortSignal.timeout(30_000));
    const response = await fetch(
      `${this.getBaseUrl()}/internal/artifacts/media/${encodeURIComponent(jobId)}/${encodeURIComponent(file)}`,
      {
        signal: AbortSignal.timeout(60_000),
        redirect: 'error',
        headers: { 'x-neeko-internal-token': this.internalToken },
      },
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const headerLength = response.headers.get('content-length');
    const declaredSize =
      headerLength !== null && headerLength.trim() !== '' ? Number(headerLength) : null;
    if (
      declaredSize !== null &&
      (!Number.isSafeInteger(declaredSize) || declaredSize < 1 || declaredSize > maxBytes)
    ) {
      await response.body.cancel();
      return null;
    }
    return {
      stream: this.wrapMediaArtifactStream(response.body, maxBytes),
      contentType: response.headers.get('content-type') || 'application/octet-stream',
      ...(declaredSize !== null ? { contentLength: declaredSize } : {}),
    };
  }

  private wrapMediaArtifactStream(
    body: ReadableStream<Uint8Array>,
    maxBytes: number,
  ): ReadableStream<Uint8Array> {
    return enforceMediaArtifactByteLimit(body, maxBytes);
  }

  public async getSnapshot(): Promise<SessionSnapshot> {
    const data = await this.requestJson('/internal/snapshot', { method: 'GET' });
    return SessionSnapshotSchema.parse(data);
  }

  public async getDeskBrief(): Promise<DeskBriefResponse> {
    const data = await this.requestJson('/internal/desk-brief', { method: 'GET' });
    return DeskBriefResponseSchema.parse(data);
  }

  public async getSelfAwareness(): Promise<SelfAwarenessViewResponse> {
    const data = await this.requestJson('/internal/self-awareness', { method: 'GET' });
    return SelfAwarenessViewResponseSchema.parse(data);
  }

  public async getModels(): Promise<LlmModelSelectionState> {
    const data = await this.requestJson('/internal/models', { method: 'GET' });
    return LlmModelSelectionStateSchema.parse(data);
  }

  public async setPreferredModel(model: string | null): Promise<LlmModelSelectionState> {
    const data = await this.requestJson(
      '/internal/models',
      {
        method: 'POST',
        body: JSON.stringify({ model }),
      },
      { ownerCredential: true },
    );
    return LlmModelSelectionStateSchema.parse(data);
  }

  public async getVoiceContext(): Promise<VoiceContextSnapshot> {
    const data = await this.requestJson('/internal/voice/context', { method: 'GET' });
    return VoiceContextSnapshotSchema.parse(data);
  }

  public async fastRecall(
    input: FastRecallRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<FastRecallResponse> {
    const data = await this.requestJson('/internal/mind/fast-recall', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    return FastRecallResponseSchema.parse(data);
  }

  public async enqueueEvent(event: InboxEvent): Promise<{ inserted: boolean }> {
    if (!this.tracer) {
      return this.postInboxEvent(event);
    }

    const isMcpCallback = event.source === 'mcp_host';
    const isVoice =
      event.source === 'voice_call_summary' ||
      event.payload.channelId === 'voice' ||
      event.payload.channelId === 'voice_fallback';
    const isClient =
      event.source === 'approval_decision' ||
      event.source === 'call_response' ||
      event.source === 'room_interaction';
    const isSystem = event.source === 'timer' || event.source === 'system';
    const spanName = isMcpCallback
      ? SPAN_NAMES.MCP_CALLBACK
      : isVoice
        ? SPAN_NAMES.VOICE_TURN
        : isClient
          ? SPAN_NAMES.CLIENT_TURN
          : isSystem
            ? SPAN_NAMES.SYSTEM_TURN
            : SPAN_NAMES.IM_TURN;
    const parentContext = isMcpCallback
      ? context.active()
      : event.traceparent
        ? extractContextFromTraceparent(event.traceparent)
        : context.active();

    return this.tracer.startActiveSpan(
      spanName,
      {
        kind: SpanKind.SERVER,
        ...(isMcpCallback ? { root: true } : {}),
        attributes: {
          [ATTR.NEEKO_CHANNEL]: isVoice ? 'voice' : isSystem ? 'system' : 'im',
          'neeko.inbox.source': event.source,
          'neeko.inbox.event_id': event.id,
        },
      },
      parentContext,
      async (span) => {
        if (isMcpCallback) {
          const payload = event.payload as Record<string, unknown>;
          if (typeof payload.jobId === 'string') {
            span.setAttribute(ATTR.NEEKO_REMOTE_TASK_ID, payload.jobId);
          }
          const link = createSpanLinkFromTraceparent(event.traceparent, {
            ...(typeof payload.jobId === 'string'
              ? { 'neeko.remote_task_id': payload.jobId }
              : {}),
          });
          if (link) {
            span.addLink(link);
          }
        }

        try {
          const traceparent = injectTraceparent();
          const forwarded: InboxEvent = traceparent
            ? { ...event, traceparent }
            : event;
          const result = await this.postInboxEvent(forwarded);
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (err) {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  private async postInboxEvent(event: InboxEvent): Promise<{ inserted: boolean }> {
    const data = (await this.requestJson('/internal/inbox', {
      method: 'POST',
      body: JSON.stringify(event),
    })) as { inserted: boolean };
    return { inserted: Boolean(data.inserted) };
  }

  public async cancelEvent(
    eventId: string,
  ): Promise<{ cancelledPending: boolean; abortedInFlight: boolean }> {
    const data = (await this.requestJson(
      `/internal/inbox/${encodeURIComponent(eventId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    )) as { cancelledPending?: boolean; abortedInFlight?: boolean };
    return {
      cancelledPending: Boolean(data.cancelledPending),
      abortedInFlight: Boolean(data.abortedInFlight),
    };
  }

  public async simulate(req: SimulateEventRequest): Promise<{ eventId: string; inserted: boolean }> {
    const data = (await this.requestJson(
      '/internal/simulate',
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      { ownerCredential: true },
    )) as { eventId: string; inserted: boolean };
    return data;
  }

  public async debugEmotion(payload: {
    action: 'trigger_moment' | 'fast_forward_decay' | 'reset';
    momentType?: EmotionMomentType;
  }): Promise<unknown> {
    return this.requestJson(
      '/internal/debug/emotion',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { ownerCredential: true },
    );
  }

  public async debugDreaming(): Promise<unknown> {
    return this.requestJson(
      '/internal/debug/dreaming',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
      { ownerCredential: true },
    );
  }
}
