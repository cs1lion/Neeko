import type http from 'node:http';
import {
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import {
  classifyProviderError,
  QuotaExhaustedError,
  type LaneSnapshot,
  type ModelCapability,
  type ModelLane,
  type ModelPool,
  type ModelPoolLease,
  type PoolClock,
} from '@neeko/model-pool';
import { extractContextFromTraceparent } from '@neeko/telemetry';
import type { ModelGatewayAuth } from './auth.js';
import { resolveChatProfile, type ModelGatewayConfig } from './config.js';

export const ATTR_QUOTA_LANE_ID = 'neeko.quota.lane_id';
export const ATTR_QUOTA_ATTEMPT = 'neeko.quota.attempt';
export const ATTR_QUOTA_PROFILE = 'neeko.quota.profile';

export class PayloadTooLargeError extends Error {
  public readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} byte limit`);
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export class InvalidJsonBodyError extends Error {
  constructor(message = 'Invalid JSON request body') {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  const targetMs = Date.now() + ms;
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const schedule = (delayMs: number) => {
      timer = setTimeout(() => {
        const remaining = targetMs - Date.now();
        if (remaining > 0) {
          schedule(remaining);
          return;
        }
        cleanup();
        resolve();
      }, delayMs);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    schedule(ms);
  });
}

export function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
    ...extraHeaders,
  });
  res.end(payload);
}

export async function readJsonObjectBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const contentLengthRaw = req.headers['content-length'];
  if (typeof contentLengthRaw === 'string') {
    const declared = Number.parseInt(contentLengthRaw, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    throw new InvalidJsonBodyError('Request body must be a non-empty JSON object');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidJsonBodyError('Malformed JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidJsonBodyError('Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function readSingleHeader(headers: http.IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return undefined;
}

function requestHasVisionContent(body: Record<string, unknown>): boolean {
  if (!Array.isArray(body.messages)) return false;
  for (const msg of body.messages) {
    if (!msg || typeof msg !== 'object') continue;
    const content = (msg as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const type = (part as Record<string, unknown>).type;
      if (type === 'image_url' || type === 'input_image' || type === 'image') {
        return true;
      }
    }
  }
  return false;
}

function buildUpstreamChatUrl(lane: ModelLane): string {
  const base = lane.baseUrl.replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) return base;
  return `${base}/chat/completions`;
}

function buildUpstreamDecisionUrl(lane: ModelLane): string {
  const base = lane.baseUrl.replace(/\/+$/, '');
  if (base.endsWith('/decisions')) return base;
  return `${base}/v1beta/decisions`;
}

/**
 * Constructs a clean allowlisted upstream header set. Inbound `authorization`,
 * `x-api-key`, `x-goog-api-key`, and internal/proxy tokens are NEVER forwarded.
 */
function buildUpstreamHeaders(
  lane: ModelLane,
  apiKey: string,
  options: { readonly acceptStream?: boolean; readonly isDecision?: boolean } = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: options.acceptStream ? 'text/event-stream' : 'application/json',
  };
  if (options.isDecision && lane.provider === 'google') {
    headers['x-goog-api-key'] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function extractChatUsage(raw: unknown): {
  readonly inputTokens: number;
  readonly outputTokens: number;
} {
  if (!raw || typeof raw !== 'object') return { inputTokens: 0, outputTokens: 0 };
  const usage = (raw as { usage?: Record<string, unknown> }).usage;
  if (!usage || typeof usage !== 'object') return { inputTokens: 0, outputTokens: 0 };
  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens > 0 ? Math.round(inputTokens) : 0,
    outputTokens: Number.isFinite(outputTokens) && outputTokens > 0 ? Math.round(outputTokens) : 0,
  };
}

function extractDecisionUsage(raw: unknown): { readonly inputTokens: number } {
  if (!raw || typeof raw !== 'object') return { inputTokens: 0 };
  const obj = raw as {
    usage?: { input_tokens?: number; prompt_tokens?: number };
    usageMetadata?: { promptTokenCount?: number };
  };
  const inputTokens = Number(
    obj.usage?.input_tokens ?? obj.usage?.prompt_tokens ?? obj.usageMetadata?.promptTokenCount ?? 0,
  );
  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens > 0 ? Math.round(inputTokens) : 0,
  };
}

function extractErrorMessage(bodyText: string, fallback: string): string {
  if (!bodyText.trim()) return fallback;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim().slice(0, 400);
    }
    if (
      parsed.error &&
      typeof parsed.error === 'object' &&
      typeof parsed.error.message === 'string' &&
      parsed.error.message.trim()
    ) {
      return parsed.error.message.trim().slice(0, 400);
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim().slice(0, 400);
    }
  } catch {
    // non-JSON upstream error body
  }
  return bodyText.trim().slice(0, 400);
}

async function readBoundedText(res: Response, maxChars = 65_536): Promise<string> {
  try {
    const text = await res.text();
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } catch {
    return '';
  }
}

function createTimedAbortSignal(
  timeoutMs: number,
  parentSignal: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void; readonly didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (parentSignal.aborted) {
    onParentAbort();
    return { signal: controller.signal, cleanup: () => {}, didTimeout: () => false };
  }

  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, Math.max(1, timeoutMs));

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseSseUsageFromBuffer(
  sseTail: string,
  acc: { inputTokens: number; outputTokens: number },
): string {
  const lines = sseTail.split(/\r?\n/);
  const remainder = lines.pop() ?? '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const parsed: unknown = JSON.parse(data);
      const u = extractChatUsage(parsed);
      if (u.inputTokens > 0) acc.inputTokens = u.inputTokens;
      if (u.outputTokens > 0) acc.outputTokens = u.outputTokens;
    } catch {
      // ignore partial/non-JSON SSE frames
    }
  }
  return remainder;
}

function selectActiveLane(lanes: readonly LaneSnapshot[]): {
  readonly laneId: string;
  readonly model: string;
  readonly credentialId: string;
  readonly provider: string;
  readonly state: string;
} | null {
  const active = lanes.find((lane) => lane.state === 'ready' || lane.state === 'half_open');
  if (!active) return null;
  return {
    laneId: active.laneId,
    model: active.model,
    credentialId: active.credentialId,
    provider: active.provider,
    state: active.state,
  };
}

function setAttemptSpanAttributes(
  span: Span,
  lane: ModelLane,
  attempt: number,
  logicalProfile: string,
): void {
  try {
    span.setAttribute(ATTR_QUOTA_LANE_ID, lane.laneId);
    span.setAttribute(ATTR_QUOTA_ATTEMPT, attempt);
    span.setAttribute(ATTR_QUOTA_PROFILE, logicalProfile);
    span.setAttribute('gen_ai.request.model', lane.model);
  } catch {
    // Telemetry must never break model proxying.
  }
}

export interface ProxyHandlerDeps {
  readonly config: ModelGatewayConfig;
  readonly pool: ModelPool;
  readonly auth: ModelGatewayAuth;
  readonly redact: (text: string) => string;
  readonly fetchFn: typeof fetch;
  readonly clock: PoolClock;
  readonly sleepFn: SleepFn;
  readonly tracer?: Tracer;
  readonly onLog?: (line: string) => void;
}

export class ModelGatewayProxyHandlers {
  private readonly config: ModelGatewayConfig;
  private readonly pool: ModelPool;
  private readonly auth: ModelGatewayAuth;
  private readonly redact: (text: string) => string;
  private readonly fetchFn: typeof fetch;
  private readonly clock: PoolClock;
  private readonly sleepFn: SleepFn;
  private readonly tracer: Tracer;
  private readonly onLog?: (line: string) => void;

  constructor(deps: ProxyHandlerDeps) {
    this.config = deps.config;
    this.pool = deps.pool;
    this.auth = deps.auth;
    this.redact = deps.redact;
    this.fetchFn = deps.fetchFn;
    this.clock = deps.clock;
    this.sleepFn = deps.sleepFn;
    this.tracer = deps.tracer ?? trace.getTracer('@neeko/model-gateway');
    this.onLog = deps.onLog;
  }

  private log(message: string): void {
    this.onLog?.(this.redact(message));
  }

  private resolveApiKey(lane: ModelLane): string {
    return this.config.env[lane.apiKeyEnv]?.trim() ?? '';
  }

  private runWithInboundSpan<T>(
    req: http.IncomingMessage,
    spanName: string,
    attributes: Record<string, string | number | boolean>,
    fn: (span: Span) => Promise<T>,
  ): Promise<T> {
    const traceparent = readSingleHeader(req.headers, 'traceparent');
    const parentCtx = traceparent
      ? extractContextFromTraceparent(traceparent, otelContext.active())
      : otelContext.active();

    return otelContext.with(parentCtx, async () => {
      const span = this.tracer.startSpan(spanName, {
        kind: SpanKind.SERVER,
        attributes,
      });
      try {
        return await fn(span);
      } catch (err) {
        try {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
        } catch {
          // non-fatal
        }
        throw err;
      } finally {
        try {
          span.end();
        } catch {
          // non-fatal
        }
      }
    });
  }

  public handleHealthQuota(req: http.IncomingMessage, res: http.ServerResponse): void {
    const authDecision = this.auth.authorizeInternalRoute(req.headers);
    if (!authDecision.allowed) {
      sendJson(res, authDecision.status, {
        error: {
          code: authDecision.code ?? 'forbidden',
          message: authDecision.message ?? 'Access denied',
        },
      });
      return;
    }

    const snapshot = this.pool.getSnapshot();
    const activeLaneByProfile: Record<
      string,
      ReturnType<typeof selectActiveLane>
    > = {};
    for (const [profile, lanes] of Object.entries(snapshot.profiles)) {
      activeLaneByProfile[profile] = selectActiveLane(lanes);
    }

    sendJson(res, 200, {
      ok: true,
      updatedAt: snapshot.updatedAt,
      dateKey: snapshot.dateKey,
      activeLaneByProfile,
      credentials: snapshot.credentials,
      profiles: snapshot.profiles,
    });
  }

  public async handleChatCompletions(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    // Reject unauthenticated callers immediately before buffering request body.
    const preAuth = this.auth.authenticate(req.headers);
    if (!preAuth.authenticated || !preAuth.role) {
      sendJson(res, 401, {
        error: {
          code: 'unauthorized',
          message: 'Missing or invalid authentication token',
        },
      });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonObjectBody(req, this.config.maxBodyBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, {
          error: {
            code: 'payload_too_large',
            message: err.message,
          },
        });
        return;
      }
      if (err instanceof InvalidJsonBodyError) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_json',
            message: err.message,
          },
        });
        return;
      }
      throw err;
    }

    const profileHeader = readSingleHeader(req.headers, 'x-neeko-profile');
    const requestedModel = typeof body.model === 'string' ? body.model.trim() : undefined;
    const resolved = resolveChatProfile(profileHeader, requestedModel);

    const routeAuth = this.auth.authorizeV1Route(req.headers, resolved.logicalProfile);
    if (!routeAuth.allowed) {
      sendJson(res, routeAuth.status, {
        error: {
          code: routeAuth.code ?? 'forbidden',
          message: routeAuth.message ?? 'Forbidden',
        },
      });
      return;
    }

    if (!resolved.poolCapability || resolved.poolCapability === 'decision') {
      sendJson(res, 400, {
        error: {
          code: 'invalid_profile',
          message: `Profile "${resolved.logicalProfile}" is not supported on /v1/chat/completions`,
        },
      });
      return;
    }

    const poolCapability: ModelCapability = resolved.poolCapability;
    const isStream = body.stream === true;
    const requireTools = Array.isArray(body.tools) && body.tools.length > 0;
    const requireJson =
      body.response_format !== null &&
      body.response_format !== undefined &&
      typeof body.response_format === 'object';
    const requireVision = poolCapability === 'vision' || requestHasVisionContent(body);
    const strictModel = readSingleHeader(req.headers, 'x-neeko-strict-model') === 'true';

    // Only apply explicit modelFilter if the caller named a real model in this profile.
    const concreteRequestedModel =
      !resolved.isModelAlias &&
      requestedModel &&
      this.pool.getLanes(poolCapability).some((l) => l.model === requestedModel)
        ? requestedModel
        : null;

    const requestAbort = new AbortController();
    const onResClose = () => {
      if (!res.writableEnded) {
        requestAbort.abort(new DOMException('Client disconnected', 'AbortError'));
      }
    };
    res.once('close', onResClose);

    try {
      await this.runWithInboundSpan(
        req,
        'neeko.model_gateway.chat',
        {
          [ATTR_QUOTA_PROFILE]: resolved.logicalProfile,
          'neeko.model_gateway.stream': isStream,
          'neeko.model_gateway.auth_role': routeAuth.role ?? 'unknown',
        },
        async (span) => {
          const excludeLaneIds = new Set<string>();
          const retriedTransient = new Set<string>();
          let preferredModelFilter: string | null = concreteRequestedModel;
          let rpmWaitedMs = 0;
          let preAcquiredLease: ModelPoolLease | null = null;
          let lastErrorMessage = 'No healthy model lane available';
          let lastNextRecoveryMs: number | null = null;
          const deadlineAtMs = this.clock.nowMs() + this.config.chatTotalDeadlineMs;

          for (let attempt = 1; attempt <= this.config.chatMaxAttempts; attempt += 1) {
            if (requestAbort.signal.aborted) {
              return;
            }
            const remainingMs = deadlineAtMs - this.clock.nowMs();
            if (remainingMs <= 0) {
              lastErrorMessage = 'Model gateway request deadline exceeded';
              break;
            }

            let lease: ModelPoolLease;
            if (preAcquiredLease) {
              lease = preAcquiredLease;
              preAcquiredLease = null;
            } else {
              try {
                lease = this.pool.acquire({
                  profile: poolCapability,
                  requireTools,
                  requireJson,
                  requireVision,
                  ...(preferredModelFilter ? { modelFilter: preferredModelFilter } : {}),
                  excludeLaneIds,
                });
              } catch (err) {
                if (
                  err instanceof QuotaExhaustedError &&
                  preferredModelFilter &&
                  !strictModel
                ) {
                  preferredModelFilter = null;
                  attempt -= 1;
                  continue;
                }
                if (err instanceof QuotaExhaustedError) {
                  lastNextRecoveryMs = err.nextRecoveryAtMs;
                  lastErrorMessage = err.message;
                  const waitNeeded =
                    err.nextRecoveryAtMs !== null
                      ? Math.max(0, err.nextRecoveryAtMs - this.clock.nowMs())
                      : null;
                  const remainingWaitBudget = Math.min(
                    this.config.rpmWaitBudgetMs - rpmWaitedMs,
                    remainingMs,
                  );
                  if (
                    waitNeeded !== null &&
                    waitNeeded > 0 &&
                    waitNeeded <= remainingWaitBudget &&
                    attempt < this.config.chatMaxAttempts
                  ) {
                    rpmWaitedMs += waitNeeded;
                    try {
                      await this.sleepFn(waitNeeded, requestAbort.signal);
                      excludeLaneIds.clear();
                      continue;
                    } catch {
                      return;
                    }
                  }
                }
                break;
              }
            }

            const lane = lease.lane;
            setAttemptSpanAttributes(span, lane, attempt, resolved.logicalProfile);

            const apiKey = this.resolveApiKey(lane);
            if (!apiKey) {
              lease.release({
                ok: false,
                error: {
                  errorClass: 'credential_invalid',
                  reason: `missing_env_${lane.apiKeyEnv}`,
                },
              });
              excludeLaneIds.add(lane.laneId);
              continue;
            }

            const upstreamPayload: Record<string, unknown> = {
              ...body,
              model: lane.model,
            };
            const upstreamUrl = buildUpstreamChatUrl(lane);
            const upstreamHeaders = buildUpstreamHeaders(lane, apiKey, {
              acceptStream: isStream,
            });
            const attemptTimeoutMs = Math.max(
              1,
              Math.min(this.config.chatTimeoutMs, deadlineAtMs - this.clock.nowMs()),
            );
            const timed = createTimedAbortSignal(attemptTimeoutMs, requestAbort.signal);

            let leaseReleased = false;
            const releaseOnce: ModelPoolLease['release'] = (outcome) => {
              if (leaseReleased) return;
              leaseReleased = true;
              lease.release(outcome);
            };

            let firstChunkSent = false;
            try {
              const upstreamRes = await this.fetchFn(upstreamUrl, {
                method: 'POST',
                headers: upstreamHeaders,
                body: JSON.stringify(upstreamPayload),
                signal: timed.signal,
              });

              if (!upstreamRes.ok) {
                const errBody = await readBoundedText(upstreamRes);
                const retryAfterHeader = upstreamRes.headers.get('retry-after');
                const classified = classifyProviderError(
                  {
                    httpStatus: upstreamRes.status,
                    bodyText: errBody,
                    retryAfterHeader,
                  },
                  this.clock.nowMs(),
                );
                releaseOnce({ ok: false, error: classified });

                const safeErrText = this.redact(
                  extractErrorMessage(errBody, `Upstream HTTP ${upstreamRes.status}`),
                );
                lastErrorMessage = safeErrText;
                this.log(
                  `[model-gateway] chat attempt=${attempt} lane=${lane.laneId} status=${upstreamRes.status} class=${classified.errorClass}`,
                );

                // 400 / safety / schema errors NEVER fail over.
                if (classified.errorClass === 'bad_request') {
                  span.setStatus({ code: SpanStatusCode.ERROR });
                  sendJson(res, upstreamRes.status >= 400 && upstreamRes.status < 500 ? upstreamRes.status : 400, {
                    error: {
                      code: classified.reason,
                      message: safeErrText,
                      type: 'invalid_request_error',
                    },
                  });
                  return;
                }

                // Transient RPM 429: prefer same-model sibling key first; if none is
                // ready, apply a brief bounded wait to preserve prompt-cache affinity.
                if (classified.errorClass === 'rate_limited') {
                  const siblingExclude = new Set(excludeLaneIds);
                  siblingExclude.add(lane.laneId);
                  try {
                    preAcquiredLease = this.pool.acquire({
                      profile: poolCapability,
                      requireTools,
                      requireJson,
                      requireVision,
                      modelFilter: lane.model,
                      excludeLaneIds: siblingExclude,
                    });
                    excludeLaneIds.add(lane.laneId);
                    continue;
                  } catch {
                    // No same-model sibling key is immediately available.
                  }

                  const retryMs = classified.retryAfterMs;
                  const remainingWaitBudget = Math.min(
                    this.config.rpmWaitBudgetMs - rpmWaitedMs,
                    remainingMs,
                  );
                  if (
                    retryMs !== undefined &&
                    retryMs > 0 &&
                    retryMs <= remainingWaitBudget &&
                    attempt < this.config.chatMaxAttempts
                  ) {
                    rpmWaitedMs += retryMs;
                    await this.sleepFn(retryMs, requestAbort.signal);
                    continue;
                  }

                  excludeLaneIds.add(lane.laneId);
                  continue;
                }

                if (
                  classified.errorClass === 'transient' &&
                  !retriedTransient.has(lane.laneId)
                ) {
                  retriedTransient.add(lane.laneId);
                  continue;
                }

                excludeLaneIds.add(lane.laneId);
                continue;
              }

              // 2xx NON-STREAMING JSON response
              if (!isStream) {
                const responseText = await upstreamRes.text();
                let parsedJson: unknown = null;
                try {
                  parsedJson = JSON.parse(responseText);
                } catch {
                  // Non-JSON 200 payload is still forwarded verbatim.
                }
                const usage = extractChatUsage(parsedJson);
                releaseOnce({
                  ok: true,
                  usage: {
                    requests: 1,
                    inputTokens: usage.inputTokens,
                    outputTokens: usage.outputTokens,
                  },
                });
                const contentType =
                  upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8';
                res.writeHead(upstreamRes.status, {
                  'content-type': contentType,
                  'content-length': Buffer.byteLength(responseText, 'utf8'),
                  'x-neeko-lane-id': lane.laneId,
                  'x-neeko-model': lane.model,
                  'x-neeko-attempt': String(attempt),
                });
                res.end(responseText);
                return;
              }

              // 2xx SSE STREAMING response — NEVER retry once the first chunk is sent.
              const bodyStream = upstreamRes.body;
              if (!bodyStream) {
                releaseOnce({ ok: true, usage: { requests: 1 } });
                res.writeHead(200, {
                  'content-type':
                    upstreamRes.headers.get('content-type') || 'text/event-stream; charset=utf-8',
                  'cache-control': 'no-cache',
                  'x-neeko-lane-id': lane.laneId,
                  'x-neeko-model': lane.model,
                  'x-neeko-attempt': String(attempt),
                });
                res.end();
                return;
              }

              const reader = bodyStream.getReader();
              const decoder = new TextDecoder();
              const sseUsage = { inputTokens: 0, outputTokens: 0 };
              let sseTail = '';

              try {
                let first = await reader.read();
                while (!first.done && first.value.byteLength === 0) {
                  first = await reader.read();
                }
                if (first.done) {
                  releaseOnce({ ok: true, usage: { requests: 1 } });
                  res.writeHead(200, {
                    'content-type':
                      upstreamRes.headers.get('content-type') ||
                      'text/event-stream; charset=utf-8',
                    'cache-control': 'no-cache',
                    'x-neeko-lane-id': lane.laneId,
                    'x-neeko-model': lane.model,
                    'x-neeko-attempt': String(attempt),
                  });
                  res.end();
                  return;
                }

                // Commit response headers and write the first chunk. Past this
                // boundary, retry/failover is strictly forbidden.
                res.writeHead(200, {
                  'content-type':
                    upstreamRes.headers.get('content-type') || 'text/event-stream; charset=utf-8',
                  'cache-control': 'no-cache',
                  connection: 'keep-alive',
                  'x-neeko-lane-id': lane.laneId,
                  'x-neeko-model': lane.model,
                  'x-neeko-attempt': String(attempt),
                });
                firstChunkSent = true;
                if (first.value.byteLength > 0) {
                  sseTail = parseSseUsageFromBuffer(
                    sseTail + decoder.decode(first.value, { stream: true }),
                    sseUsage,
                  );
                  res.write(first.value);
                }

                while (true) {
                  const next = await reader.read();
                  if (next.done) break;
                  if (next.value.byteLength > 0) {
                    sseTail = parseSseUsageFromBuffer(
                      sseTail + decoder.decode(next.value, { stream: true }),
                      sseUsage,
                    );
                    if (!res.writableEnded) {
                      res.write(next.value);
                    }
                  }
                }
                sseTail += decoder.decode();
                if (sseTail.trim()) {
                  parseSseUsageFromBuffer(`${sseTail}\n`, sseUsage);
                }
                releaseOnce({
                  ok: true,
                  usage: {
                    requests: 1,
                    inputTokens: sseUsage.inputTokens,
                    outputTokens: sseUsage.outputTokens,
                  },
                });
                if (!res.writableEnded) {
                  res.end();
                }
                return;
              } finally {
                try {
                  reader.releaseLock();
                } catch {
                  // ignore
                }
              }
            } catch (err) {
              if (requestAbort.signal.aborted) {
                // Client disconnected — release in-flight slot without punishing lane.
                releaseOnce({
                  ok: false,
                  error: { errorClass: 'bad_request', reason: 'client_aborted' },
                });
                if (!res.writableEnded) {
                  res.end();
                }
                return;
              }

              const errMsg = this.redact(err instanceof Error ? err.message : String(err));
              const classified = classifyProviderError(
                {
                  message: timed.didTimeout() ? `timeout: ${errMsg}` : errMsg,
                },
                this.clock.nowMs(),
              );
              releaseOnce({
                ok: false,
                error:
                  classified.errorClass === 'bad_request'
                    ? { errorClass: 'transient', reason: 'upstream_stream_error' }
                    : classified,
              });
              lastErrorMessage = errMsg;
              this.log(
                `[model-gateway] chat attempt=${attempt} lane=${lane.laneId} error=${errMsg} firstChunkSent=${firstChunkSent}`,
              );

              if (firstChunkSent) {
                // First chunk already delivered to client: NEVER retry or switch lanes.
                span.setStatus({ code: SpanStatusCode.ERROR });
                if (!res.writableEnded) {
                  res.end();
                }
                return;
              }

              if (!retriedTransient.has(lane.laneId)) {
                retriedTransient.add(lane.laneId);
                continue;
              }
              excludeLaneIds.add(lane.laneId);
            } finally {
              timed.cleanup();
              if (!leaseReleased) {
                releaseOnce({
                  ok: false,
                  error: { errorClass: 'bad_request', reason: 'unreleased_cleanup' },
                });
              }
            }
          }

          if (preAcquiredLease) {
            preAcquiredLease.release({
              ok: false,
              error: { errorClass: 'bad_request', reason: 'unused_preacquire' },
            });
          }

          span.setAttribute('neeko.model_gateway.all_lanes_unavailable', true);
          span.setStatus({ code: SpanStatusCode.ERROR });
          console.warn(
            `[model-gateway] all lanes unavailable (profile=${resolved.logicalProfile}, excluded=${excludeLaneIds.size}): ${this.redact(lastErrorMessage).slice(0, 200)}`,
          );
          const retryAfterHeaders: Record<string, string> = {};
          if (lastNextRecoveryMs !== null) {
            const deltaSec = Math.max(
              1,
              Math.ceil((lastNextRecoveryMs - this.clock.nowMs()) / 1000),
            );
            retryAfterHeaders['retry-after'] = String(deltaSec);
          }
          sendJson(
            res,
            503,
            {
              error: {
                code: 'quota_exhausted',
                message: this.redact(lastErrorMessage),
                ...(lastNextRecoveryMs !== null
                  ? { nextRecoveryAt: new Date(lastNextRecoveryMs).toISOString() }
                  : {}),
              },
            },
            retryAfterHeaders,
          );
        },
      );
    } finally {
      res.off('close', onResClose);
    }
  }

  public async handleInternalDecision(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const authDecision = this.auth.authorizeInternalRoute(req.headers);
    if (!authDecision.allowed) {
      sendJson(res, authDecision.status, {
        error: {
          code: authDecision.code ?? 'forbidden',
          message: authDecision.message ?? 'Access denied',
        },
      });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonObjectBody(req, this.config.maxBodyBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, {
          error: {
            code: 'payload_too_large',
            message: err.message,
          },
        });
        return;
      }
      if (err instanceof InvalidJsonBodyError) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_json',
            message: err.message,
          },
        });
        return;
      }
      throw err;
    }

    const headerDeadlineRaw = readSingleHeader(req.headers, 'x-neeko-deadline-ms');
    const parsedHeaderDeadline = headerDeadlineRaw ? Number.parseInt(headerDeadlineRaw, 10) : NaN;
    const deadlineMs =
      Number.isFinite(parsedHeaderDeadline) && parsedHeaderDeadline >= 10
        ? Math.min(this.config.decisionDeadlineMs, parsedHeaderDeadline)
        : this.config.decisionDeadlineMs;
    const deadlineAtMs = this.clock.nowMs() + deadlineMs;

    const requestAbort = new AbortController();
    const onResClose = () => {
      if (!res.writableEnded) {
        requestAbort.abort(new DOMException('Client disconnected', 'AbortError'));
      }
    };
    res.once('close', onResClose);

    try {
      await this.runWithInboundSpan(
        req,
        'neeko.model_gateway.decision',
        {
          [ATTR_QUOTA_PROFILE]: 'decision',
          'neeko.model_gateway.deadline_ms': deadlineMs,
        },
        async (span) => {
          const excludeLaneIds = new Set<string>();
          let lastStatus: 503 | 504 = 503;
          let lastCode = 'quota_exhausted';
          let lastErrorMessage = 'No healthy decision lane available';

          for (let attempt = 1; attempt <= this.config.decisionMaxAttempts; attempt += 1) {
            if (requestAbort.signal.aborted) return;

            const remainingMs = deadlineAtMs - this.clock.nowMs();
            if (remainingMs <= 0) {
              lastStatus = 504;
              lastCode = 'decision_deadline_exceeded';
              lastErrorMessage = `Decision deadline (${deadlineMs}ms) exceeded`;
              break;
            }

            let lease: ModelPoolLease;
            try {
              lease = this.pool.acquire({
                profile: 'decision',
                excludeLaneIds,
              });
            } catch (err) {
              if (err instanceof QuotaExhaustedError) {
                lastErrorMessage = err.message;
              }
              break;
            }

            const lane = lease.lane;
            setAttemptSpanAttributes(span, lane, attempt, 'decision');

            const apiKey = this.resolveApiKey(lane);
            if (!apiKey) {
              lease.release({
                ok: false,
                error: {
                  errorClass: 'credential_invalid',
                  reason: `missing_env_${lane.apiKeyEnv}`,
                },
              });
              excludeLaneIds.add(lane.laneId);
              continue;
            }

            const upstreamUrl = buildUpstreamDecisionUrl(lane);
            const upstreamHeaders = buildUpstreamHeaders(lane, apiKey, {
              isDecision: true,
            });
            const upstreamPayload: Record<string, unknown> = {
              ...body,
              model: lane.model,
            };
            const timed = createTimedAbortSignal(remainingMs, requestAbort.signal);

            let leaseReleased = false;
            const releaseOnce: ModelPoolLease['release'] = (outcome) => {
              if (leaseReleased) return;
              leaseReleased = true;
              lease.release(outcome);
            };

            try {
              const upstreamRes = await this.fetchFn(upstreamUrl, {
                method: 'POST',
                headers: upstreamHeaders,
                body: JSON.stringify(upstreamPayload),
                signal: timed.signal,
              });

              if (!upstreamRes.ok) {
                const errBody = await readBoundedText(upstreamRes);
                const retryAfterHeader = upstreamRes.headers.get('retry-after');
                const classified = classifyProviderError(
                  {
                    httpStatus: upstreamRes.status,
                    bodyText: errBody,
                    retryAfterHeader,
                  },
                  this.clock.nowMs(),
                );
                releaseOnce({ ok: false, error: classified });

                const safeErrText = this.redact(
                  extractErrorMessage(errBody, `Upstream HTTP ${upstreamRes.status}`),
                );
                lastErrorMessage = safeErrText;
                this.log(
                  `[model-gateway] decision attempt=${attempt} lane=${lane.laneId} status=${upstreamRes.status} class=${classified.errorClass}`,
                );

                if (classified.errorClass === 'bad_request') {
                  span.setStatus({ code: SpanStatusCode.ERROR });
                  sendJson(
                    res,
                    upstreamRes.status >= 400 && upstreamRes.status < 500
                      ? upstreamRes.status
                      : 400,
                    {
                      error: {
                        code: classified.reason,
                        message: safeErrText,
                      },
                    },
                  );
                  return;
                }

                excludeLaneIds.add(lane.laneId);
                if (this.clock.nowMs() >= deadlineAtMs) {
                  lastStatus = 504;
                  lastCode = 'decision_deadline_exceeded';
                  break;
                }
                continue;
              }

              const responseText = await upstreamRes.text();
              let parsedJson: unknown = null;
              try {
                parsedJson = JSON.parse(responseText);
              } catch {
                // pass through verbatim
              }
              const usage = extractDecisionUsage(parsedJson);
              releaseOnce({
                ok: true,
                usage: {
                  requests: 1,
                  inputTokens: usage.inputTokens,
                  outputTokens: 0,
                },
              });
              res.writeHead(upstreamRes.status, {
                'content-type':
                  upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(responseText, 'utf8'),
                'x-neeko-lane-id': lane.laneId,
                'x-neeko-model': lane.model,
                'x-neeko-attempt': String(attempt),
              });
              res.end(responseText);
              return;
            } catch (err) {
              if (requestAbort.signal.aborted) {
                releaseOnce({
                  ok: false,
                  error: { errorClass: 'bad_request', reason: 'client_aborted' },
                });
                if (!res.writableEnded) res.end();
                return;
              }

              const isTimeout = timed.didTimeout() || this.clock.nowMs() >= deadlineAtMs;
              const errMsg = this.redact(err instanceof Error ? err.message : String(err));
              releaseOnce({
                ok: false,
                error: {
                  errorClass: 'transient',
                  reason: isTimeout ? 'decision_timeout' : 'decision_upstream_error',
                },
              });
              lastErrorMessage = isTimeout
                ? `Decision deadline (${deadlineMs}ms) exceeded`
                : errMsg;
              this.log(
                `[model-gateway] decision attempt=${attempt} lane=${lane.laneId} error=${errMsg} timeout=${isTimeout}`,
              );

              if (isTimeout) {
                lastStatus = 504;
                lastCode = 'decision_deadline_exceeded';
                break;
              }
              excludeLaneIds.add(lane.laneId);
            } finally {
              timed.cleanup();
              if (!leaseReleased) {
                releaseOnce({
                  ok: false,
                  error: { errorClass: 'bad_request', reason: 'unreleased_cleanup' },
                });
              }
            }
          }

          span.setStatus({ code: SpanStatusCode.ERROR });
          sendJson(res, lastStatus, {
            error: {
              code: lastCode,
              message: this.redact(lastErrorMessage),
            },
          });
        },
      );
    } finally {
      res.off('close', onResClose);
    }
  }
}
