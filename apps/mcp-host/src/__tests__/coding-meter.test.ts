import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { startCodingMeter } from '../coding-meter.js';

const model = 'gpt-4o-mini';
const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
const answer = {
  model: `${model}-2024-07-18`,
  choices: [{ index: 0, message: { role: 'assistant', content: '你好' }, finish_reason: 'stop' }],
  usage,
};
const event = (data: unknown) => `data: ${JSON.stringify(data)}\r\n\r\n`;
const delta = event({ choices: [{ index: 0, delta: { content: '你好' }, finish_reason: null }], usage: null });
const finish = event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const bill = event({ choices: [], usage });
const done = 'data: [DONE]\r\n\r\n';
const stream = `: keepalive\r\n\r\n${delta}${finish}${bill}${done}`;

interface Call {
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function fixture(respond: (res: ServerResponse, call: Call) => void, budgetUsdMicros = 100) {
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    let text = '';
    req.setEncoding('utf8');
    for await (const chunk of req) text += chunk;
    const call = { path: req.url, headers: req.headers, body: JSON.parse(text) };
    calls.push(call);
    respond(res, call);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('unexpected test address');
  const controller = new AbortController();
  const onUsage = vi.fn();
  const onFailure = vi.fn();
  const meter = await startCodingMeter({
    baseUrl: `http://127.0.0.1:${address.port}/provider/v1/`, modelId: model,
    maxTokens: 128, budgetUsdMicros, pricing: { input: 0.25, output: 1 },
    signal: controller.signal, onUsage, onFailure,
  });
  onTestFinished(async () => {
    await meter.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  const post = (extra: Record<string, unknown> = {}) => fetch(`${meter.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer client-secret',
      cookie: 'private=1', 'x-api-key': 'client-key' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'test' }], ...extra }),
  });
  return { meter, controller, calls, onFailure, onUsage, post };
}

function json(res: ServerResponse, data: unknown = answer) {
  res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'secret=1' }).end(JSON.stringify(data));
}

function sse(res: ServerResponse, text: string) {
  const bytes = Buffer.from(text);
  const cut = bytes.indexOf('你') + 1;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.write(bytes.subarray(0, cut));
  setImmediate(() => res.end(bytes.subarray(cut)));
}

describe('startCodingMeter', () => {
  it('pins upstream and model, isolates headers, bounds output and accumulates JSON + SSE usage', async () => {
    const { meter, post, calls, onUsage, onFailure } = await fixture((res, call) => {
      if (call.body.stream) sse(res, stream);
      else json(res);
    });
    expect(meter.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect((await fetch(`${meter.baseUrl}/models`)).status).toBe(404);
    const first = await post({ max_tokens: 500, api_key: 'client-key', extra_headers: { auth: 'client-key' },
      stream_options: { include_usage: false }, models: ['other'] });
    expect(first.status).toBe(200);
    expect(first.headers.get('set-cookie')).toBeNull();
    expect(await first.json()).toEqual(answer);
    expect(calls[0]?.path).toBe('/provider/v1/chat/completions');
    expect(calls[0]?.headers.authorization).toBe('Bearer neeko-local');
    expect(calls[0]?.headers.cookie).toBeUndefined();
    expect(calls[0]?.headers['x-api-key']).toBeUndefined();
    expect(calls[0]?.body).toEqual({ model, stream: false, max_tokens: 128,
      messages: [{ role: 'user', content: 'test' }] });
    const tools = [{ type: 'function', function: { name: 'read' } }];
    const second = await post({ stream: true, max_completion_tokens: 12, max_tokens: 30, tools,
      stream_options: { include_usage: false } });
    expect(second.headers.get('content-type')).toContain('text/event-stream');
    expect(await second.text()).toBe(stream);
    expect(calls[1]?.body).toMatchObject({ stream: true, stream_options: { include_usage: true },
      max_completion_tokens: 12, tools });
    expect(calls[1]?.body.max_tokens).toBeUndefined();
    expect(onUsage.mock.calls).toEqual([
      [{ inputTokens: 10, outputTokens: 5, costUsdMicros: 8 }],
      [{ inputTokens: 20, outputTokens: 10, costUsdMicros: 15 }],
    ]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it.each([true, false])('verifies fragmented tool arguments before releasing a tool call (complete=%s)', async (complete) => {
    const tool = { index: 0, id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":' } };
    const tail = { index: 0, function: { arguments: complete ? '"src"}' : '"src"' } };
    const text = event({ choices: [{ delta: { tool_calls: [tool] }, finish_reason: null }] })
      + event({ choices: [{ delta: { tool_calls: [tail] }, finish_reason: 'tool_calls' }], usage }) + done;
    const { post, onUsage, onFailure } = await fixture((res) => sse(res, text));
    const response = await post({ stream: true });
    expect(response.ok).toBe(complete);
    if (complete) {
      expect(await response.text()).toBe(text);
      expect(onUsage).toHaveBeenCalledOnce();
    } else {
      expect(onFailure).toHaveBeenCalledExactlyOnceWith('meter_invalid_response');
    }
  });

  it.each([15, 14])('serializes concurrent turns, bills and blocks the turn reaching %i micros', async (budget) => {
    const { post, calls, onUsage, onFailure } = await fixture((res) => setTimeout(() => json(res), 20), budget);
    const responses = await Promise.all([post(), post(), post()]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 402, 402]);
    expect(calls).toHaveLength(2);
    expect(onUsage).toHaveBeenLastCalledWith({ inputTokens: 20, outputTokens: 10, costUsdMicros: 15 });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('budget_exceeded');
    expect((await post()).status).toBe(402);
    expect(calls).toHaveLength(2);
  });

  it('rejects a zero budget before any upstream request', async () => {
    const { post, calls, onFailure } = await fixture((res) => json(res), 0);
    expect((await post()).status).toBe(402);
    expect(calls).toHaveLength(0);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('budget_exceeded');
  });

  it.each([
    [{ model: 'other' }, 'meter_model_mismatch'],
    [{ n: 2 }, 'meter_invalid_request'],
    [{ max_tokens: -1 }, 'meter_invalid_request'],
    [{ messages: [{ content: 'x'.repeat(2 * 1024 * 1024) }] }, 'meter_limit'],
  ] as const)('refuses invalid requests before forwarding (#%#)', async (extra, reason) => {
    const { post, calls, onFailure } = await fixture((res) => json(res));
    expect((await post(extra)).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it.each([
    [delta + finish + bill, 'meter_truncated'],
    [delta + finish + bill + 'data: [DONE]\n', 'meter_truncated'],
    [delta + done, 'meter_truncated'],
    [delta + finish + done, 'meter_missing_usage'],
    [delta + finish + bill + bill + done, 'meter_invalid_response'],
    [delta + 'data: {oops}\n\n' + finish + bill + done, 'meter_invalid_response'],
    [stream + delta, 'meter_invalid_response'],
    [event({ error: 'private upstream detail' }) + stream, 'meter_invalid_response'],
    [delta + finish + event({ choices: [], usage: { prompt_tokens: -1, completion_tokens: 2 } }) + done,
      'meter_invalid_response'],
    [delta + finish.replace('stop', 'length') + bill + done, 'meter_truncated'],
  ])('withholds bad SSE and latches the first failure (#%#)', async (text, reason) => {
    const { post, calls, onFailure } = await fixture((res) => sse(res, text));
    const response = await post({ stream: true });
    expect(response.ok).toBe(false);
    expect(await response.json()).toEqual({ error: { code: reason, message: reason } });
    expect((await post()).ok).toBe(false);
    expect(calls).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it.each([
    [{ choices: answer.choices }, 'meter_missing_usage'],
    [{ ...answer, usage: { ...usage, total_tokens: 14 } }, 'meter_invalid_response'],
    [{ ...answer, usage: { prompt_tokens: 10, completion_tokens: 1.5 } }, 'meter_invalid_response'],
    [{ ...answer, choices: [] }, 'meter_invalid_response'],
    [{ ...answer, choices: [{ ...answer.choices[0], finish_reason: 'length' }] }, 'meter_truncated'],
    [{ ...answer, usage: { prompt_tokens: 10, completion_tokens: 129 } }, 'meter_limit'],
  ] as const)('withholds bad JSON completions (#%#)', async (data, reason) => {
    const { post, onFailure } = await fixture((res) => json(res, data), 1_000);
    expect((await post()).ok).toBe(false);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('refuses to follow redirects or expose upstream diagnostics', async () => {
    const { post, calls, onFailure } = await fixture((res) => {
      res.writeHead(307, { location: '/other' }).end('private upstream detail');
    });
    const response = await post();
    expect(response.ok).toBe(false);
    expect(await response.text()).not.toContain('private');
    expect(calls).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('meter_upstream_error');
  });

  it('never releases a valid-looking completion if the HTTP transfer was interrupted', async () => {
    const { post, onFailure } = await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(stream, () => res.destroy());
    });
    const response = await post({ stream: true });
    expect(response.ok).toBe(false);
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('bounds the decoded upstream body', async () => {
    const { post, onFailure } = await fixture((res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(' '.repeat(8 * 1024 * 1024 + 1));
    });
    expect((await post()).ok).toBe(false);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('meter_limit');
  });

  it('aborts in-flight I/O and closes idempotently without reporting an upstream failure', async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const { post, meter, controller, onFailure } = await fixture((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(delta);
      started();
    });
    const pending = post({ stream: true });
    await ready;
    controller.abort();
    await expect(pending).rejects.toThrow();
    await Promise.all([meter.close(), meter.close()]);
    await expect(post()).rejects.toThrow();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('accepts OpenAI-compatible empty-string tool_calls fields and null delta role on continuation', async () => {
    const firstChunk = {
      index: 0,
      id: 'c1',
      type: 'function',
      function: { name: 'read', arguments: '{"path":' },
    };
    const contChunk = {
      index: 0,
      id: '',
      function: { name: '', arguments: '"src"}' },
    };
    const text =
      event({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [firstChunk] }, finish_reason: null }] }) +
      event({ choices: [{ index: 0, delta: { role: null, tool_calls: [contChunk] }, finish_reason: 'tool_calls' }], usage }) +
      done;
    const { post, onUsage, onFailure } = await fixture((res) => sse(res, text));
    const response = await post({ stream: true });
    expect(response.ok).toBe(true);
    expect(await response.text()).toBe(text);
    expect(onUsage).toHaveBeenCalledOnce();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it.each([
    [{ index: 0, id: 'c2', function: { name: '', arguments: '"src"}' } }, { role: null }],
    [{ index: 0, id: '', function: { name: 'write', arguments: '"src"}' } }, { role: null }],
    [{ index: 0, id: '', function: { name: '', arguments: '"src"}' } }, { role: 'tool' }],
  ])('rejects mismatched continuation tool_calls id/name or non-assistant role (#%#)', async (cont, rolePatch) => {
    const firstChunk = {
      index: 0,
      id: 'c1',
      type: 'function',
      function: { name: 'read', arguments: '{"path":' },
    };
    const text =
      event({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [firstChunk] }, finish_reason: null }] }) +
      event({ choices: [{ index: 0, delta: { ...rolePatch, tool_calls: [cont] }, finish_reason: 'tool_calls' }], usage }) +
      done;
    const { post, onFailure } = await fixture((res) => sse(res, text));
    const response = await post({ stream: true });
    expect(response.ok).toBe(false);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('meter_invalid_response');
  });
});
