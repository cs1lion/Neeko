import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

interface CodingMeterOptions {
  baseUrl: string;
  modelId: string;
  budgetUsdMicros: number;
  maxTokens: number;
  /** USD per million tokens, numerically equal to micro-USD per token. */
  pricing: { input: number; output: number };
  signal: AbortSignal;
  onUsage: (usage: { inputTokens: number; outputTokens: number; costUsdMicros: number }) => void;
  onFailure: (reason: string) => void;
}

const REQUEST_BYTES = 2 * 1024 * 1024;
const RESPONSE_BYTES = 8 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 180_000;
const MAX_BIND_ATTEMPTS = 32;
// WHATWG Fetch bad ports: hosts with lowered dynamic ranges (e.g. Windows 1024+)
// can hand listen(0) a port that fetch()/undici refuses with "bad port".
const BLOCKED_FETCH_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6697, 10080,
]);

class MeterError extends Error {}

function check(condition: unknown, code = 'meter_invalid_response'): asserts condition {
  if (!condition) throw new MeterError(code);
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function readBounded(source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>, limit: number): Promise<string> {
  const bytes = Buffer.allocUnsafe(limit);
  let offset = 0;
  const iterable = source instanceof ReadableStream ? (async function* () {
    const reader = source.getReader();
    try { for (;;) { const next = await reader.read(); if (next.done) break; yield next.value; } }
    finally { reader.releaseLock(); }
  })() : source;
  for await (const chunk of iterable) {
    check(offset + chunk.length <= limit, 'meter_limit');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
}

function prepareRequest(raw: string, model: string, cap: number) {
  const body: unknown = JSON.parse(raw);
  check(object(body), 'meter_invalid_request');
  check(body.model === model, 'meter_model_mismatch');
  check(Array.isArray(body.messages) && body.messages.length
    && body.messages.every((message: unknown) => object(message) && typeof message.role === 'string')
    && (body.stream === undefined || typeof body.stream === 'boolean')
    && (body.n === undefined || body.n === 1), 'meter_invalid_request');
  let limit = cap;
  for (const requested of [body.max_tokens, body.max_completion_tokens]) {
    if (requested === undefined) continue;
    check(positive(requested), 'meter_invalid_request');
    limit = Math.min(limit, requested);
  }
  // Only forward chat parameters. In particular, never copy provider overrides,
  // extra headers, credentials, alternate models or arbitrary sampling counts.
  const stream = body.stream === true;
  const payload: Record<string, unknown> = { model, messages: body.messages, stream };
  payload[body.max_completion_tokens === undefined ? 'max_tokens' : 'max_completion_tokens'] = limit;
  if (stream) payload.stream_options = { include_usage: true };
  for (const key of ['tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'stop',
    'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'reasoning_effort']) {
    if (body[key] !== undefined) payload[key] = body[key];
  }
  return { stream, limit, body: JSON.stringify(payload) };
}

// Require an actual SSE event boundary, including after [DONE]. A partial last
// frame or an error appended to an otherwise complete stream cannot be released.
function* events(text: string): Generator<string> {
  const normalized = text.replace(/\r\n?/g, '\n');
  let start = 0;
  let data: string | undefined;
  while (start < normalized.length) {
    const end = normalized.indexOf('\n', start);
    check(end >= 0, 'meter_truncated');
    const line = normalized.slice(start, end);
    start = end + 1;
    if (line === '') {
      if (data !== undefined) yield data;
      data = undefined;
    } else if (!line.startsWith(':') && line !== 'event: message') {
      check(line.startsWith('data:'));
      const value = line.slice(5).replace(/^ /, '');
      data = data === undefined ? value : `${data}\n${value}`;
    }
  }
  check(data === undefined, 'meter_truncated');
}

// Function arguments can span multiple interleaved deltas. Validate them only
// after reassembly so a partial tool call never reaches the coding agent.
function appendTools(calls: { id: string; name: string; args: string }[], parts: unknown, stream: boolean) {
  check(Array.isArray(parts));
  for (const [position, part] of parts.entries()) {
    check(object(part) && object(part.function) && (part.type == null || part.type === 'function'));
    const index = stream ? part.index : position;
    check((index === 0 || positive(index)) && index <= calls.length);
    const { name, arguments: args } = part.function;
    if (index === calls.length) {
      check(typeof part.id === 'string' && part.id && typeof name === 'string' && name);
      calls.push({ id: part.id, name, args: '' });
    }
    const call = calls[index]!;
    check(
      (part.id == null || part.id === '' || part.id === call.id) &&
        (name == null || name === '' || name === call.name),
    );
    if (args != null) {
      check(typeof args === 'string');
      call.args += args;
    }
  }
}

function parseCompletion(text: string, stream: boolean) {
  let done = !stream;
  let finished = false;
  let truncated = false;
  let content = false;
  const tools: { id: string; name: string; args: string }[] = [];
  let usage: { inputTokens: number; outputTokens: number } | undefined;
  for (const frame of stream ? events(text) : [text]) {
    check(!stream || !done);
    if (stream && frame === '[DONE]') {
      done = true;
      continue;
    }
    const chunk: unknown = JSON.parse(frame);
    check(object(chunk) && !('error' in chunk) && Array.isArray(chunk.choices));
    if (chunk.choices.length === 0) {
      check(stream && finished && chunk.usage != null);
    } else {
      const choice: unknown = chunk.choices[0];
      check(!finished && chunk.choices.length === 1 && object(choice)
        && (choice.index === undefined || choice.index === 0));
      const message = stream ? choice.delta : choice.message;
      check(object(message) && (message.role == null || message.role === 'assistant'));
      if (message.content != null) {
        check(typeof message.content === 'string');
        content ||= message.content.length > 0;
      }
      if (message.tool_calls != null) appendTools(tools, message.tool_calls, stream);
      if (choice.finish_reason != null) {
        finished = true;
        truncated = choice.finish_reason === 'length';
        check(truncated || (choice.finish_reason === 'stop' && (content || tools.length))
          || (choice.finish_reason === 'tool_calls' && tools.length));
      }
    }
    if (chunk.usage != null) {
      const u = chunk.usage;
      check(!usage && finished && object(u) && positive(u.prompt_tokens)
        && (positive(u.completion_tokens) || u.completion_tokens === 0));
      const total = u.prompt_tokens + u.completion_tokens;
      check(Number.isSafeInteger(total) && (u.total_tokens === undefined || u.total_tokens === total));
      usage = { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens };
    }
  }
  check(finished, 'meter_truncated');
  check(usage, 'meter_missing_usage');
  if (!truncated && done) {
    for (const call of tools) check(object(JSON.parse(call.args)));
  }
  return { ...usage, truncated: truncated || !done };
}

/** Per-task loopback proxy. Billing is known only after a turn, so the last
 * upstream request can exceed the remaining budget. Never release that result
 * or dispatch a subsequent request once the threshold is reached. */
export async function startCodingMeter(options: CodingMeterOptions): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const { modelId, budgetUsdMicros, maxTokens, signal, onUsage, onFailure } = options;
  const { input, output } = options.pricing;
  signal.throwIfAborted();
  const endpoint = new URL(options.baseUrl);
  check(['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password
    && !endpoint.search && !endpoint.hash && modelId.trim() && positive(maxTokens)
    && Number.isSafeInteger(budgetUsdMicros) && budgetUsdMicros >= 0
    && Number.isFinite(input) && input > 0 && Number.isFinite(output) && output > 0, 'meter_invalid_config');
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/chat/completions`;

  const stop = new AbortController();
  let failure: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsdMicros = 0;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (stop.signal.aborted || res.destroyed) return;
    let fallback = 'meter_invalid_request';
    try {
      check(!failure, failure);
      check(costUsdMicros < budgetUsdMicros, 'budget_exceeded');
      check(Number(req.headers['content-length'] ?? 0) <= REQUEST_BYTES, 'meter_limit');
      const raw = await readBounded(req.iterator({ destroyOnReturn: false }), REQUEST_BYTES);
      const request = prepareRequest(raw, modelId, maxTokens);
      if (stop.signal.aborted || res.destroyed) return;
      fallback = 'meter_upstream_error';
      const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([stop.signal, timeout]),
        headers: { 'content-type': 'application/json', authorization: 'Bearer neeko-local' },
        body: request.body,
      });
      const mime = request.stream ? 'text/event-stream' : 'application/json';
      if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== mime) {
        await response.body?.cancel();
        throw new MeterError(response.status === 200 ? 'meter_invalid_response' : fallback);
      }
      check(response.body, 'meter_truncated');
      fallback = 'meter_invalid_response';
      const text = await readBounded(response.body, RESPONSE_BYTES);
      const usage = parseCompletion(text, request.stream);
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
      costUsdMicros = Math.max(1, Math.round(inputTokens * input + outputTokens * output));
      check([inputTokens, outputTokens, costUsdMicros].every(Number.isSafeInteger));
      onUsage({ inputTokens, outputTokens, costUsdMicros });
      check(costUsdMicros < budgetUsdMicros, 'budget_exceeded');
      check(!usage.truncated, 'meter_truncated');
      check(usage.outputTokens <= request.limit, 'meter_limit');
      res.writeHead(200, { 'content-type': `${mime}; charset=utf-8` }).end(text);
    } catch (error) {
      if (stop.signal.aborted) return;
      const reason = error instanceof MeterError ? error.message
        : error instanceof Error && error.name === 'TimeoutError' ? 'meter_timeout' : fallback;
      const first = !failure;
      failure ??= reason;
      res.writeHead(failure === 'budget_exceeded' ? 402 : 400, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { code: failure, message: failure } }));
      if (first) onFailure(failure);
    }
  }

  // Coding agent subprocesses can issue background requests. Serialize before reading any body
  // so concurrent requests cannot race past the previous turn's accounting.
  let queue = Promise.resolve();
  let pending = 0;
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    if (pending >= 8) {
      res.writeHead(429).end();
      return;
    }
    pending++;
    queue = queue.then(() => handle(req, res)).catch(() => { res.destroy(); }).finally(() => { pending--; });
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  let port = 0;
  for (let attempt = 0; attempt < MAX_BIND_ATTEMPTS; attempt += 1) {
    if (signal.aborted) break;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    check(address && typeof address !== 'string', 'meter_listen_failed');
    if (!BLOCKED_FETCH_PORTS.has(address.port)) {
      port = address.port;
      break;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (!signal.aborted) check(port > 0, 'meter_listen_failed');
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    closing ??= new Promise<void>((resolve) => {
      signal.removeEventListener('abort', close);
      stop.abort();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  }
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) {
    await close();
    signal.throwIfAborted();
  }
  return { baseUrl: `http://127.0.0.1:${port}/v1`, close };
}
