// Aliyun Function Compute (FC) 3.0 adapter for the Neeko Feishu edge gatekeeper.
//
// Why this exists: FC on-demand instances freeze CPU immediately after a synchronous
// HTTP response is returned, so the Cloudflare Worker pattern (respond 200, then keep
// retrying in `waitUntil` for ~24s) would lose the OnIt receipt / wake-retry work.
//
// Plan A used here:
//   1. Sync ingress: verify Feishu token / signature / AES payload, answer
//      `url_verification`, add the `OnIt` reaction (bounded wait), then hand the raw
//      bytes + Feishu headers to an ASYNC invocation of this same function through the
//      HTTP trigger (`X-Fc-Invocation-Type: Async`), and return HTTP 200 to Feishu.
//   2. Async background task (its own invocation + full CPU budget): re-verify and run
//      the shared 24s wake-retry forwarding (`forwardEventWithWakeRetry`), or poll
//      `/api/health` after a cold-start card callback (`wakeUpstreamInBackground`).
//
// The shared verification / reaction / retry logic lives in `./worker.mjs` so the
// Cloudflare Worker and this FC entry never drift apart.

import {
  buildForwardHeaders,
  createFeishuEdgeRuntime,
  decodeAndVerify,
  extractEventId,
  extractInboundTextMeta,
  isRetryableStatus,
  normalizeOrigin,
  parseJsonRecord,
  parsePositiveInt,
  DEFAULT_CARD_TIMEOUT_MS,
  DEFAULT_MAX_SEEN_EVENTS,
  DEFAULT_SEEN_TTL_MS,
  MAX_BODY_BYTES,
} from './worker.mjs';

const TASK_HEADER = 'x-neeko-fc-task';
const TASK_AUTH_HEADER = 'x-neeko-fc-task-auth';
const TASK_FORWARD = 'forward';
const TASK_WAKE_UPSTREAM = 'wake-upstream';

// Feishu waits 3s for a webhook response; keep the sync reaction well inside that.
const ACK_REACTION_DEADLINE_MS = 1_200;
const SELF_INVOKE_TIMEOUT_MS = 1_500;
const FORWARD_HEADER_NAMES = [
  'content-type',
  'x-lark-signature',
  'x-lark-request-timestamp',
  'x-lark-request-nonce',
  'x-request-id',
];
const WAKE_TOAST = {
  toast: { type: 'info', content: '正在唤醒 Neeko 大脑，请 5 秒后再点一次' },
};

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function fcJson(statusCode, bodyObj) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(bodyObj),
  };
}

function parseEvent(event) {
  // FC Node.js 20 runtime hands the HTTP event to the handler as a Buffer;
  // older runtimes pass a JSON string; local tests pass a plain object.
  let raw = event;
  if (raw instanceof ArrayBuffer) {
    raw = Buffer.from(raw).toString('utf8');
  } else if (ArrayBuffer.isView(raw)) {
    raw = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return raw && typeof raw === 'object' ? raw : null;
}

function toHeaders(rawHeaders) {
  const headers = new Headers();
  if (!rawHeaders || typeof rawHeaders !== 'object') return headers;
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof value === 'string') headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.map(String).join(','));
  }
  return headers;
}

function eventBodyToBytes(ev) {
  const body = typeof ev.body === 'string' ? ev.body : '';
  if (ev.isBase64Encoded === true) {
    return new Uint8Array(Buffer.from(body, 'base64'));
  }
  return TEXT_ENCODER.encode(body);
}

function bytesToHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function computeTaskAuth(verificationToken) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    TEXT_ENCODER.encode(`neeko-fc-task:${verificationToken}`),
  );
  return bytesToHex(digest);
}

function safeEqualString(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function resolveSelfOrigin(ev, env) {
  const override = normalizeOrigin(env.FC_SELF_ORIGIN);
  if (override) return override;
  const domainName = ev?.requestContext?.domainName;
  if (typeof domainName === 'string' && domainName.length > 0) {
    return `https://${domainName}`;
  }
  return null;
}

// Wait for `promise` but never longer than `deadlineMs` (real timer, not the
// injectable retry `sleep`, so tests with a virtual clock stay deterministic).
async function awaitWithDeadline(promise, deadlineMs) {
  let timer = null;
  try {
    await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, deadlineMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createFeishuFcHandler(deps = {}) {
  const runtime = createFeishuEdgeRuntime(deps);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = runtime.log;
  const env = deps.env ?? process.env;

  // Fire an async invocation of this same function through its public HTTP trigger.
  // FC answers 202 immediately and persists the request; the handler receives the
  // same HTTP-trigger event shape and runs with a full CPU budget.
  async function triggerAsyncSelfInvoke(options) {
    const { selfOrigin, path, rawBytes, incomingHeaders, task, taskAuth } = options;
    const headers = new Headers();
    for (const name of FORWARD_HEADER_NAMES) {
      const value = incomingHeaders.get(name);
      if (value) headers.set(name, value);
    }
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json; charset=utf-8');
    }
    headers.set(TASK_HEADER, task);
    headers.set(TASK_AUTH_HEADER, taskAuth);
    headers.set('X-Fc-Invocation-Type', 'Async');

    const res = await fetchImpl(`${selfOrigin}${path}`, {
      method: 'POST',
      headers,
      body: rawBytes,
      signal: AbortSignal.timeout(SELF_INVOKE_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    if (res.status !== 202) {
      log(`fc async self-invoke unexpected status=${res.status} task=${task}`);
      return false;
    }
    return true;
  }

  async function runForwardTask(rawBytes, headers, route, verificationToken, encryptKey) {
    const upstreamOrigin = normalizeOrigin(env.NEEKO_UPSTREAM_ORIGIN);
    if (!upstreamOrigin || !verificationToken) {
      log('fc forward task skipped: missing NEEKO_UPSTREAM_ORIGIN or FEISHU_VERIFICATION_TOKEN');
      return;
    }
    let rawText;
    try {
      rawText = TEXT_DECODER.decode(rawBytes);
    } catch {
      log('fc forward task rejected: invalid UTF-8 payload');
      return;
    }
    const outer = parseJsonRecord(rawText);
    if (!outer) {
      log('fc forward task rejected: invalid JSON payload');
      return;
    }
    const decoded = await decodeAndVerify(
      rawBytes,
      outer,
      headers,
      route,
      verificationToken,
      encryptKey,
      runtime.nowMs(),
    );
    if (!decoded) {
      log('fc forward task rejected: signature/token verification failed');
      return;
    }
    if (decoded.type === 'url_verification') return;
    await runtime.forwardEventWithWakeRetry(rawBytes, headers, upstreamOrigin, env);
  }

  return async function handler(event) {
    const ev = parseEvent(event);
    if (!ev || typeof ev !== 'object' || !ev.requestContext || !ev.requestContext.http) {
      log(
        `invalid FC event: eventType=${typeof event} isBuffer=${Buffer.isBuffer(event)} keys=${
          ev ? Object.keys(ev).slice(0, 10).join(',') : 'null'
        }`,
      );
      return fcJson(400, { error: 'Invalid FC event' });
    }

    const method = String(ev.requestContext.http.method ?? '').toUpperCase();
    const path = typeof ev.rawPath === 'string' && ev.rawPath ? ev.rawPath : String(ev.requestContext.http.path ?? '/');
    const headers = toHeaders(ev.headers);
    const rawBytes = eventBodyToBytes(ev);

    const verificationToken = nonEmptyString(env.FEISHU_VERIFICATION_TOKEN);
    const encryptKey = nonEmptyString(env.FEISHU_ENCRYPT_KEY);

    // ---------- Async background task path ----------
    const task = headers.get(TASK_HEADER);
    if (task) {
      const expectedAuth = verificationToken ? await computeTaskAuth(verificationToken) : '';
      if (!expectedAuth || !safeEqualString(headers.get(TASK_AUTH_HEADER) ?? '', expectedAuth)) {
        log('fc background task rejected: bad task auth');
        return fcJson(200, { ok: true });
      }
      try {
        if (task === TASK_FORWARD && path === '/api/feishu/events') {
          await runForwardTask(rawBytes, headers, 'events', verificationToken, encryptKey);
        } else if (task === TASK_WAKE_UPSTREAM) {
          const upstreamOrigin = normalizeOrigin(env.NEEKO_UPSTREAM_ORIGIN);
          if (upstreamOrigin) await runtime.wakeUpstreamInBackground(upstreamOrigin, env);
        }
      } catch (err) {
        log(`fc background task error: ${err instanceof Error ? err.message : String(err)}`);
      }
      return fcJson(200, { ok: true });
    }

    // ---------- Sync ingress path ----------
    if (path === '/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        return fcJson(405, { error: 'Method Not Allowed' });
      }
      return fcJson(200, { ok: true, service: 'neeko-feishu-edge' });
    }

    const route =
      path === '/api/feishu/events' ? 'events' : path === '/api/feishu/cards' ? 'cards' : null;
    if (!route) return fcJson(404, { error: 'Not Found' });
    if (method !== 'POST') return fcJson(405, { error: 'Method Not Allowed' });

    const upstreamOrigin = normalizeOrigin(env.NEEKO_UPSTREAM_ORIGIN);
    if (!upstreamOrigin || !verificationToken) {
      return fcJson(500, { error: 'Edge worker misconfigured' });
    }
    if (rawBytes.byteLength > MAX_BODY_BYTES) {
      return fcJson(413, { error: 'Payload Too Large' });
    }

    let rawText;
    try {
      rawText = TEXT_DECODER.decode(rawBytes);
    } catch {
      return fcJson(400, { error: 'Invalid UTF-8 payload' });
    }
    const outer = parseJsonRecord(rawText);
    if (!outer) return fcJson(400, { error: 'Invalid JSON payload' });

    const decoded = await decodeAndVerify(
      rawBytes,
      outer,
      headers,
      route,
      verificationToken,
      encryptKey,
      runtime.nowMs(),
    );
    if (!decoded) return fcJson(401, { error: 'Unauthorized Feishu request' });

    if (decoded.type === 'url_verification') {
      if (typeof decoded.challenge !== 'string' || decoded.challenge.length === 0) {
        return fcJson(400, { error: 'Missing challenge' });
      }
      return fcJson(200, { challenge: decoded.challenge });
    }

    const taskAuth = await computeTaskAuth(verificationToken);
    const selfOrigin = resolveSelfOrigin(ev, env);

    if (route === 'events') {
      const meta = extractInboundTextMeta(decoded);
      const eventId = extractEventId(decoded) ?? (meta ? `msg_${meta.messageId}` : undefined);
      if (eventId && runtime.isDuplicate(eventId, DEFAULT_SEEN_TTL_MS, DEFAULT_MAX_SEEN_EVENTS)) {
        return fcJson(200, { ok: true, duplicate: true });
      }

      const allowedOpenId = nonEmptyString(env.FEISHU_ALLOWED_OPEN_ID);
      if (meta && (!allowedOpenId || meta.senderOpenId === allowedOpenId)) {
        try {
          await awaitWithDeadline(
            runtime.addAckReaction(meta.messageId, env).catch((err) => {
              log(`onit reaction failed: ${err instanceof Error ? err.message : String(err)}`);
            }),
            ACK_REACTION_DEADLINE_MS,
          );
        } catch (err) {
          log(`onit reaction wait error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      let asyncStarted = false;
      if (selfOrigin) {
        try {
          asyncStarted = await triggerAsyncSelfInvoke({
            selfOrigin,
            path,
            rawBytes,
            incomingHeaders: headers,
            task: TASK_FORWARD,
            taskAuth,
          });
        } catch (err) {
          log(`fc async self-invoke failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!asyncStarted) {
        // Degraded fallback: keep this invocation alive for the retry loop. Feishu may
        // time out and retry; the in-memory dedupe above absorbs the repeat.
        log('fc async self-invoke unavailable; forwarding synchronously');
        await runtime.forwardEventWithWakeRetry(rawBytes, headers, upstreamOrigin, env);
      }
      return fcJson(200, { ok: true });
    }

    // ---------- Card callback: fast pass-through with waking toast on cold start ----------
    const cardTimeoutMs = parsePositiveInt(
      env.CARD_FORWARD_TIMEOUT_MS,
      DEFAULT_CARD_TIMEOUT_MS,
      300,
      10_000,
    );
    try {
      const upstreamRes = await fetchImpl(`${upstreamOrigin}/api/feishu/cards`, {
        method: 'POST',
        headers: buildForwardHeaders(headers),
        body: rawBytes,
        signal: AbortSignal.timeout(cardTimeoutMs),
      });
      if (!isRetryableStatus(upstreamRes.status)) {
        const bodyText = await upstreamRes.text();
        return {
          statusCode: upstreamRes.status,
          headers: {
            'content-type':
              upstreamRes.headers.get('content-type') ?? 'application/json; charset=utf-8',
          },
          body: bodyText,
        };
      }
      await upstreamRes.body?.cancel().catch(() => {});
      log(`card forward got retryable status=${upstreamRes.status}; waking upstream`);
    } catch (err) {
      log(
        `card forward failed: ${err instanceof Error ? err.message : String(err)}; waking upstream`,
      );
    }

    if (selfOrigin) {
      try {
        await triggerAsyncSelfInvoke({
          selfOrigin,
          path,
          rawBytes: new Uint8Array(0),
          incomingHeaders: new Headers(),
          task: TASK_WAKE_UPSTREAM,
          taskAuth,
        });
      } catch (err) {
        log(`fc async wake task failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      log('fc async self-invoke unavailable; skip background wake polling');
    }
    return fcJson(200, WAKE_TOAST);
  };
}

let defaultHandlerPromise = null;

export async function handler(event, context) {
  if (!defaultHandlerPromise) {
    defaultHandlerPromise = Promise.resolve(createFeishuFcHandler());
  }
  const h = await defaultHandlerPromise;
  return h(event, context);
}

export default { handler };