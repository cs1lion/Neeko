// Thin zero-dependency Cloudflare Worker gatekeeper for Neeko's Feishu Webhook.
// 1. Verifies Feishu token / X-Lark-Signature / optional AES-256-CBC payload at the edge.
// 2. Returns HTTP 200 within <300ms to prevent Feishu's 3s timeout & 15s retry backoff.
// 3. Immediately reacts to the owner's p2p text message (default: `OnIt`) as a receipt indicator.
// 4. Forwards exact raw bytes & signature headers to the InstaBox Gateway with short wake retries
//    (and optional InstaBox `/wake` trigger) so `apps/gateway/src/feishu-webhook.ts` needs zero changes.

export const MAX_BODY_BYTES = 256 * 1024;
const SIGNATURE_WINDOW_MS = 5 * 60_000;
const DEFAULT_RETRY_BUDGET_MS = 24_000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 4_000;
export const DEFAULT_CARD_TIMEOUT_MS = 2_200;
const DEFAULT_WAKE_TIMEOUT_MS = 4_000;
const DEFAULT_ACK_EMOJI = 'OnIt';
export const DEFAULT_SEEN_TTL_MS = 10 * 60_000;
export const DEFAULT_MAX_SEEN_EVENTS = 500;
const RETRY_BACKOFF_MS = [1_000, 1_500, 2_000, 2_000, 2_500, 2_500];
const DEFAULT_INSTABOX_API_BASE = 'https://api.instabox.sh';

const GO_TIME_HEADER_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\s*([+-])(\d{2})(\d{2})/;

const FORWARD_HEADER_NAMES = [
  'content-type',
  'x-lark-signature',
  'x-lark-request-timestamp',
  'x-lark-request-nonce',
  'x-request-id',
];

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function parsePositiveInt(raw, fallback, min, max) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeOrigin(raw) {
  const trimmed = nonEmptyString(raw);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return null;
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]');
    if (parsed.protocol !== 'https:' && !isLocalHttp) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function feishuApiBase(domain) {
  return nonEmptyString(domain)?.toLowerCase() === 'lark'
    ? 'https://open.larksuite.com'
    : 'https://open.feishu.cn';
}

function concatBytes(parts) {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function timingSafeBytesEqual(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < left.byteLength; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}

async function safeEqual(left, right) {
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(left)),
    crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(right)),
  ]);
  return timingSafeBytesEqual(new Uint8Array(leftHash), new Uint8Array(rightHash));
}

function normalizeSignature(raw) {
  if (!raw) return null;
  const normalized = raw.trim().replace(/^sha(?:1|256)=/i, '').toLowerCase();
  return /^[0-9a-f]+$/.test(normalized) ? normalized : null;
}

function hexToBytes(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.byteLength; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function decodeBase64(raw) {
  try {
    const binary = atob(raw.trim());
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function parseSignatureTimestampMs(raw) {
  const value = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    if (numeric >= 1e17) return numeric / 1e6; // nanoseconds
    if (numeric >= 1e14) return numeric / 1e3; // microseconds
    if (numeric >= 1e12) return numeric; // milliseconds
    return numeric * 1000; // seconds
  }

  const match = GO_TIME_HEADER_RE.exec(value);
  if (!match) return null;
  const fraction = (match[7] ?? '').padEnd(3, '0').slice(0, 3);
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${fraction}${match[8]}${match[9]}:${match[10]}`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

async function verifySignature(rawBytes, headers, algorithm, key, currentTimeMs) {
  const signature = headers.get('x-lark-signature');
  const timestamp = headers.get('x-lark-request-timestamp');
  const nonce = headers.get('x-lark-request-nonce');
  if (!signature || !timestamp || !nonce || !key) return false;

  const normalized = normalizeSignature(signature);
  if (!normalized) return false;
  const receivedBytes = hexToBytes(normalized);
  if (!receivedBytes) return false;

  const parsedTimestampMs = parseSignatureTimestampMs(timestamp);
  if (parsedTimestampMs === null) return false;
  if (Math.abs(currentTimeMs - parsedTimestampMs) > SIGNATURE_WINDOW_MS) {
    return false;
  }

  const payload = concatBytes([
    TEXT_ENCODER.encode(timestamp),
    TEXT_ENCODER.encode(nonce),
    TEXT_ENCODER.encode(key),
    rawBytes,
  ]);
  const expectedBuf = await crypto.subtle.digest(algorithm, payload);
  return timingSafeBytesEqual(receivedBytes, new Uint8Array(expectedBuf));
}

async function verifyCardSignature(rawBytes, headers, outer, verificationToken, encryptKey, currentTimeMs) {
  const normalized = normalizeSignature(headers.get('x-lark-signature'));
  if (!normalized) return false;

  const isEncrypted = typeof outer.encrypt === 'string' && outer.encrypt.length > 0;
  if (isEncrypted) {
    if (normalized.length !== 64 || !encryptKey) return false;
    return verifySignature(rawBytes, headers, 'SHA-256', encryptKey, currentTimeMs);
  }
  if (normalized.length === 40 && verificationToken) {
    return verifySignature(rawBytes, headers, 'SHA-1', verificationToken, currentTimeMs);
  }
  if (normalized.length === 64 && encryptKey) {
    return verifySignature(rawBytes, headers, 'SHA-256', encryptKey, currentTimeMs);
  }
  return false;
}

async function decryptFeishuPayload(encryptedBase64, encryptKey) {
  const packed = decodeBase64(encryptedBase64);
  if (!packed || packed.byteLength < 32 || packed.byteLength % 16 !== 0) {
    return null;
  }
  const iv = packed.subarray(0, 16);
  const ciphertext = packed.subarray(16);
  try {
    const keyDigest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(encryptKey));
    const cryptoKey = await crypto.subtle.importKey('raw', keyDigest, { name: 'AES-CBC' }, false, [
      'decrypt',
    ]);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, ciphertext);
    return TEXT_DECODER.decode(plainBuf);
  } catch {
    return null;
  }
}

export function parseJsonRecord(raw) {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function extractToken(body) {
  const header = asRecord(body.header);
  if (typeof header?.token === 'string' && header.token.length > 0) return header.token;
  if (typeof body.token === 'string' && body.token.length > 0) return body.token;
  return '';
}

export function extractEventId(body) {
  const header = asRecord(body.header);
  const event = asRecord(body.event);
  for (const candidate of [header?.event_id, body.event_id, event?.event_id]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return undefined;
}

function extractTextContent(rawContent) {
  try {
    const rec = asRecord(JSON.parse(rawContent));
    if (rec && typeof rec.text === 'string') return rec.text;
  } catch {
    // Fallback to raw content when not JSON-wrapped.
  }
  return rawContent;
}

export function extractInboundTextMeta(body) {
  const event = asRecord(body.event) ?? body;
  const message = asRecord(event.message);
  const sender = asRecord(event.sender);
  if (!message) return null;

  const messageType = typeof message.message_type === 'string' ? message.message_type : undefined;
  if (messageType && messageType !== 'text') return null;

  const chatType = typeof message.chat_type === 'string' ? message.chat_type : undefined;
  if (chatType !== 'p2p') return null;

  const messageId = nonEmptyString(message.message_id);
  const senderOpenId =
    nonEmptyString(asRecord(sender?.sender_id)?.open_id) ??
    nonEmptyString(sender?.open_id) ??
    nonEmptyString(body.open_id);
  const rawContent = typeof message.content === 'string' ? message.content : '';
  const text = extractTextContent(rawContent).trim();

  if (!messageId || !senderOpenId || !text) return null;
  return { messageId, senderOpenId };
}

export async function decodeAndVerify(rawBytes, outer, headers, route, verificationToken, encryptKey, currentTimeMs) {
  const encryptedPayload =
    typeof outer.encrypt === 'string' && outer.encrypt.length > 0 ? outer.encrypt : null;
  const isEncrypted = encryptedPayload !== null;
  const signature = headers.get('x-lark-signature');
  const isUrlVerification =
    outer.type === 'url_verification' && typeof outer.challenge === 'string';

  let cardSignatureVerified = false;
  const allowEncryptedChallengeProbe = isEncrypted && !signature && Boolean(encryptKey);
  if (route === 'cards' && !isUrlVerification && !allowEncryptedChallengeProbe) {
    if (!signature) return null;
    const ok = await verifyCardSignature(
      rawBytes,
      headers,
      outer,
      verificationToken,
      encryptKey,
      currentTimeMs,
    );
    if (!ok) return null;
    cardSignatureVerified = true;
  }

  let body = outer;
  if (encryptKey) {
    if (!isEncrypted) {
      if (!isUrlVerification && !(route === 'cards' && cardSignatureVerified)) {
        return null;
      }
    } else {
      const hasSignatureHeader = Boolean(signature);
      if (hasSignatureHeader && !cardSignatureVerified) {
        const ok = await verifySignature(rawBytes, headers, 'SHA-256', encryptKey, currentTimeMs);
        if (!ok) return null;
      }
      const decrypted = await decryptFeishuPayload(encryptedPayload, encryptKey);
      if (!decrypted) return null;
      const parsed = parseJsonRecord(decrypted);
      if (!parsed) return null;
      body = parsed;
      if (body.type !== 'url_verification' && !hasSignatureHeader) {
        return null;
      }
    }
  } else if (typeof outer.encrypt === 'string') {
    return null;
  }

  const token = extractToken(body);
  if (!token || !(await safeEqual(token, verificationToken))) {
    return null;
  }
  return body;
}

export function buildForwardHeaders(headers) {
  const out = new Headers();
  for (const name of FORWARD_HEADER_NAMES) {
    const value = headers.get(name);
    if (value) out.set(name, value);
  }
  if (!out.has('content-type')) {
    out.set('content-type', 'application/json; charset=utf-8');
  }
  return out;
}

export function isRetryableStatus(status) {
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}

async function readBoundedBytes(request, maxBytes) {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { tooLarge: true };
    }
  }
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { tooLarge: true };
  }
  return { tooLarge: false, bytes: new Uint8Array(buffer) };
}

export function createFeishuEdgeRuntime(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const log = deps.log ?? ((line) => console.log(`[feishu-edge] ${line}`));

  const seenEvents = new Map();
  let tokenCache = null;

  function isDuplicate(eventId, ttlMs, maxEntries) {
    const current = nowMs();
    for (const [id, seenAt] of seenEvents) {
      if (current - seenAt <= ttlMs) break;
      seenEvents.delete(id);
    }
    if (seenEvents.has(eventId)) return true;
    seenEvents.set(eventId, current);
    while (seenEvents.size > maxEntries) {
      const oldest = seenEvents.keys().next().value;
      if (oldest === undefined) break;
      seenEvents.delete(oldest);
    }
    return false;
  }

  async function getTenantAccessToken(env, forceRefresh) {
    const appId = nonEmptyString(env.FEISHU_APP_ID);
    const appSecret = nonEmptyString(env.FEISHU_APP_SECRET);
    if (!appId || !appSecret) return null;

    const base = feishuApiBase(env.FEISHU_DOMAIN);
    const cacheKey = `${base}|${appId}`;
    const current = nowMs();
    if (
      !forceRefresh &&
      tokenCache &&
      tokenCache.cacheKey === cacheKey &&
      current < tokenCache.expiresAtMs
    ) {
      return tokenCache.token;
    }

    const res = await fetchImpl(`${base}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(DEFAULT_WAKE_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`tenant_access_token HTTP ${res.status}`);
    }
    const data = asRecord(await res.json());
    if (!data || data.code !== 0 || typeof data.tenant_access_token !== 'string') {
      throw new Error(`tenant_access_token failed code=${String(data?.code ?? 'unknown')}`);
    }
    const expireSec = typeof data.expire === 'number' && data.expire > 180 ? data.expire : 3600;
    tokenCache = {
      cacheKey,
      token: data.tenant_access_token,
      expiresAtMs: current + Math.max(60, expireSec - 120) * 1000,
    };
    return tokenCache.token;
  }

  async function addAckReaction(messageId, env) {
    const appId = nonEmptyString(env.FEISHU_APP_ID);
    const appSecret = nonEmptyString(env.FEISHU_APP_SECRET);
    if (!appId || !appSecret) return;

    const emojiType = (env.FEISHU_ACK_EMOJI ?? DEFAULT_ACK_EMOJI).trim();
    if (!emojiType || emojiType.toLowerCase() === 'none') return;

    const base = feishuApiBase(env.FEISHU_DOMAIN);
    const reactionUrl = `${base}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const token = await getTenantAccessToken(env, attempt === 1);
        if (!token) return;
        const res = await fetchImpl(reactionUrl, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify({ reaction_type: { emoji_type: emojiType } }),
          signal: AbortSignal.timeout(DEFAULT_WAKE_TIMEOUT_MS),
        });
        let code = 0;
        try {
          const payload = asRecord(await res.json());
          if (typeof payload?.code === 'number') code = payload.code;
        } catch {
          // Non-JSON error body handled by HTTP status.
        }
        const tokenExpired = res.status === 401 || code === 99991663 || code === 99991664;
        if (tokenExpired && attempt === 0) {
          continue;
        }
        if (!res.ok || code !== 0) {
          log(`reaction failed (messageId=${messageId}, status=${res.status}, code=${code})`);
        }
        return;
      } catch (err) {
        if (attempt === 1) {
          log(`reaction error (messageId=${messageId}): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  async function triggerInstaboxWake(env) {
    const apiKey = nonEmptyString(env.INSTABOX_API_KEY);
    const machineId = nonEmptyString(env.INSTABOX_MACHINE_ID);
    if (!apiKey || !machineId) return;

    const apiBase = normalizeOrigin(env.INSTABOX_API_BASE_URL) ?? DEFAULT_INSTABOX_API_BASE;
    try {
      const res = await fetchImpl(
        `${apiBase}/v1/machines/${encodeURIComponent(machineId)}/wake`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          signal: AbortSignal.timeout(DEFAULT_WAKE_TIMEOUT_MS),
        },
      );
      if (!res.ok && res.status !== 409) {
        log(`instabox wake HTTP ${res.status}`);
      }
      await res.body?.cancel().catch(() => {});
    } catch (err) {
      log(`instabox wake error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function forwardEventWithWakeRetry(rawBytes, headers, upstreamOrigin, env) {
    const budgetMs = parsePositiveInt(
      env.UPSTREAM_RETRY_BUDGET_MS,
      DEFAULT_RETRY_BUDGET_MS,
      1_000,
      60_000,
    );
    const forwardHeaders = buildForwardHeaders(headers);
    const targetUrl = `${upstreamOrigin}/api/feishu/events`;
    const startedAt = nowMs();
    let wakePromise = null;
    let attempt = 0;

    try {
      while (true) {
        const elapsed = nowMs() - startedAt;
        const remaining = budgetMs - elapsed;
        if (attempt > 0 && remaining <= 0) {
          log(`event forward exhausted retry budget (${budgetMs}ms)`);
          return;
        }

        const attemptTimeoutMs = Math.max(
          500,
          Math.min(DEFAULT_ATTEMPT_TIMEOUT_MS, attempt === 0 ? DEFAULT_ATTEMPT_TIMEOUT_MS : remaining),
        );
        let retryable = false;
        try {
          const res = await fetchImpl(targetUrl, {
            method: 'POST',
            headers: forwardHeaders,
            body: rawBytes,
            signal: AbortSignal.timeout(attemptTimeoutMs),
          });
          await res.body?.cancel().catch(() => {});
          if (!isRetryableStatus(res.status)) {
            if (!res.ok) {
              log(`event forward upstream rejected status=${res.status}`);
            }
            return;
          }
          retryable = true;
          log(`event forward attempt=${attempt + 1} got retryable status=${res.status}`);
        } catch (err) {
          retryable = true;
          log(
            `event forward attempt=${attempt + 1} network error: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        if (!retryable) return;
        if (!wakePromise) {
          wakePromise = triggerInstaboxWake(env);
        }

        const afterElapsed = nowMs() - startedAt;
        const leftMs = budgetMs - afterElapsed;
        if (leftMs <= 0) {
          log(`event forward exhausted retry budget (${budgetMs}ms)`);
          return;
        }
        const delayIdx = Math.min(attempt, RETRY_BACKOFF_MS.length - 1);
        const delayMs = Math.min(RETRY_BACKOFF_MS[delayIdx], leftMs);
        attempt += 1;
        await sleep(delayMs);
      }
    } finally {
      if (wakePromise) {
        await wakePromise;
      }
    }
  }

  async function wakeUpstreamInBackground(upstreamOrigin, env) {
    const budgetMs = parsePositiveInt(
      env.UPSTREAM_RETRY_BUDGET_MS,
      DEFAULT_RETRY_BUDGET_MS,
      1_000,
      60_000,
    );
    const startedAt = nowMs();
    const wakePromise = triggerInstaboxWake(env);

    try {
      for (let attempt = 0; nowMs() - startedAt < budgetMs; attempt += 1) {
        const remaining = budgetMs - (nowMs() - startedAt);
        if (remaining <= 0) return;
        try {
          const res = await fetchImpl(`${upstreamOrigin}/api/health`, {
            method: 'GET',
            signal: AbortSignal.timeout(Math.max(500, Math.min(DEFAULT_ATTEMPT_TIMEOUT_MS, remaining))),
          });
          await res.body?.cancel().catch(() => {});
          if (res.ok) return;
        } catch {
          // Continue polling until budget expires.
        }
        const delayIdx = Math.min(attempt, RETRY_BACKOFF_MS.length - 1);
        const leftMs = budgetMs - (nowMs() - startedAt);
        if (leftMs <= 0) return;
        await sleep(Math.min(RETRY_BACKOFF_MS[delayIdx], leftMs));
      }
    } finally {
      await wakePromise;
    }
  }

  return {
    fetchImpl,
    sleep,
    nowMs,
    log,
    isDuplicate,
    getTenantAccessToken,
    addAckReaction,
    triggerInstaboxWake,
    forwardEventWithWakeRetry,
    wakeUpstreamInBackground,
  };
}

function scheduleBackground(promise, ctx, log) {
  const safe = promise.catch((err) => {
    log(`background task error: ${err instanceof Error ? err.message : String(err)}`);
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safe);
  }
}

export function createFeishuEdgeHandler(deps = {}) {
  const runtime = createFeishuEdgeRuntime(deps);
  const {
    fetchImpl,
    nowMs,
    log,
    isDuplicate,
    addAckReaction,
    forwardEventWithWakeRetry,
    wakeUpstreamInBackground,
  } = runtime;

  return async function fetchHandler(request, env = {}, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse(405, { error: 'Method Not Allowed' });
      }
      return jsonResponse(200, { ok: true, service: 'neeko-feishu-edge' });
    }

    const route =
      url.pathname === '/api/feishu/events'
        ? 'events'
        : url.pathname === '/api/feishu/cards'
          ? 'cards'
          : null;
    if (!route) {
      return jsonResponse(404, { error: 'Not Found' });
    }
    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Method Not Allowed' });
    }

    const upstreamOrigin = normalizeOrigin(env.NEEKO_UPSTREAM_ORIGIN);
    const verificationToken = nonEmptyString(env.FEISHU_VERIFICATION_TOKEN);
    const encryptKey = nonEmptyString(env.FEISHU_ENCRYPT_KEY);
    if (!upstreamOrigin || !verificationToken) {
      return jsonResponse(500, { error: 'Edge worker misconfigured' });
    }

    const bounded = await readBoundedBytes(request, MAX_BODY_BYTES);
    if (bounded.tooLarge) {
      return jsonResponse(413, { error: 'Payload Too Large' });
    }
    const rawBytes = bounded.bytes;

    let rawText;
    try {
      rawText = TEXT_DECODER.decode(rawBytes);
    } catch {
      return jsonResponse(400, { error: 'Invalid UTF-8 payload' });
    }
    const outer = parseJsonRecord(rawText);
    if (!outer) {
      return jsonResponse(400, { error: 'Invalid JSON payload' });
    }

    const current = nowMs();
    const decoded = await decodeAndVerify(
      rawBytes,
      outer,
      request.headers,
      route,
      verificationToken,
      encryptKey,
      current,
    );
    if (!decoded) {
      return jsonResponse(401, { error: 'Unauthorized Feishu request' });
    }

    if (decoded.type === 'url_verification') {
      if (typeof decoded.challenge !== 'string' || decoded.challenge.length === 0) {
        return jsonResponse(400, { error: 'Missing challenge' });
      }
      return jsonResponse(200, { challenge: decoded.challenge });
    }

    if (route === 'events') {
      const meta = extractInboundTextMeta(decoded);
      const eventId = extractEventId(decoded) ?? (meta ? `msg_${meta.messageId}` : undefined);
      if (eventId && isDuplicate(eventId, DEFAULT_SEEN_TTL_MS, DEFAULT_MAX_SEEN_EVENTS)) {
        return jsonResponse(200, { ok: true, duplicate: true });
      }

      const allowedOpenId = nonEmptyString(env.FEISHU_ALLOWED_OPEN_ID);
      const tasks = [forwardEventWithWakeRetry(rawBytes, request.headers, upstreamOrigin, env)];
      if (meta && (!allowedOpenId || meta.senderOpenId === allowedOpenId)) {
        tasks.unshift(addAckReaction(meta.messageId, env));
      }
      scheduleBackground(Promise.allSettled(tasks), ctx, log);
      return jsonResponse(200, { ok: true });
    }

    // Card callback: fast pass-through with friendly waking toast on cold start.
    const cardTimeoutMs = parsePositiveInt(
      env.CARD_FORWARD_TIMEOUT_MS,
      DEFAULT_CARD_TIMEOUT_MS,
      300,
      10_000,
    );
    try {
      const upstreamRes = await fetchImpl(`${upstreamOrigin}/api/feishu/cards`, {
        method: 'POST',
        headers: buildForwardHeaders(request.headers),
        body: rawBytes,
        signal: AbortSignal.timeout(cardTimeoutMs),
      });
      if (!isRetryableStatus(upstreamRes.status)) {
        const bodyText = await upstreamRes.text();
        return new Response(bodyText, {
          status: upstreamRes.status,
          headers: {
            'content-type':
              upstreamRes.headers.get('content-type') ?? 'application/json; charset=utf-8',
          },
        });
      }
      await upstreamRes.body?.cancel().catch(() => {});
      log(`card forward got retryable status=${upstreamRes.status}; waking upstream`);
    } catch (err) {
      log(
        `card forward failed: ${err instanceof Error ? err.message : String(err)}; waking upstream`,
      );
    }

    scheduleBackground(wakeUpstreamInBackground(upstreamOrigin, env), ctx, log);
    return jsonResponse(200, {
      toast: {
        type: 'info',
        content: '正在唤醒 Neeko 大脑，请 5 秒后再点一次',
      },
    });
  };
}

export default {
  fetch: createFeishuEdgeHandler(),
};
