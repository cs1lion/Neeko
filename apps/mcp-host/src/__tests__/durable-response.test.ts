import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { defineExtension, defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';
import { describe, expect, it, vi } from 'vitest';
import { PiDurableSessionDriver } from '../durable-driver.js';

const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 };
const billed = { inputTokens: 100, outputTokens: 50, costUsdMicros: 45 };
const answer = { finish_reason: 'stop', message: { content: 'done' } };
const call = (args: string, id = 'call_1') => ({
  id, type: 'function', function: { name: 'echo', arguments: args },
});
const tool = call('{"text":"ok"}');
const toolChoice = { finish_reason: 'tool_calls', message: { content: null, tool_calls: [tool] } };

async function run(
  responses: unknown[],
  options: { budgetUsd?: number; maxTokens?: string; status?: number } = {},
) {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'neeko-response-'));
  const requests: unknown[] = [];
  let executions = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => { body += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      // Unexpected replay gets a valid answer, so the test fails promptly.
      const response = responses[requests.length - 1] ?? { choices: [answer], usage };
      res.writeHead(options.status ?? 200, { 'content-type': 'application/json' });
      res.end(typeof response === 'string' ? response : JSON.stringify(response));
    });
  });
  let driver: PiDurableSessionDriver | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback bind failed');
    vi.stubEnv('NEEKO_CODING_MODEL_BASE_URL', `http://127.0.0.1:${address.port}/v1`);
    vi.stubEnv('NEEKO_CODING_MODEL_ID', 'gpt-4o-mini');
    vi.stubEnv('NEEKO_CODING_MAX_TOKENS', options.maxTokens);
    const echo = defineTool({
      name: 'echo', description: 'Count calls', parameters: obj({ text: str() }),
      execute: async ({ text }) => {
        executions++;
        return { output: [{ type: 'text', text }] };
      },
    });
    driver = new PiDurableSessionDriver({
      workspaceRoot,
      enableCodingTools: false,
      extraExtensions: [defineExtension({ name: 'test-echo', tools: [echo as unknown as ToolRegistration] })],
    });
    const sessionId = 'response_test';
    await driver.startSession({ sessionId, prompt: 'exercise response', budgetUsd: options.budgetUsd });
    const snapshot = await vi.waitFor(async () => {
      const current = await driver!.getSession(sessionId);
      expect(['failed', 'exited', 'cancelled']).toContain(current?.status);
      return current!;
    }, { interval: 10, timeout: 3_000 });
    return { snapshot, requests, executions };
  } finally {
    await driver?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.unstubAllEnvs();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

describe('pi-durable non-streaming completions over loopback HTTP', () => {
  it.each([
    ['truncated text', { ...answer, finish_reason: 'length' }, 'model_response_truncated'],
    ['truncated tools', { ...toolChoice, finish_reason: 'length' }, 'model_response_truncated'],
    ['filtered', { ...answer, finish_reason: 'content_filter' }, 'model_content_filtered'],
    ['unknown reason', { ...answer, finish_reason: 'error' }, 'model_invalid_finish_reason'],
    ['blank', { finish_reason: 'stop', message: { content: '  ' } }, 'model_empty_response'],
    ['bad content', { finish_reason: 'stop', message: { content: {} } }, 'model_invalid_message'],
    ['missing calls', { ...answer, finish_reason: 'tool_calls' }, 'model_invalid_tool_calls'],
    ['calls after stop', { ...toolChoice, finish_reason: 'stop' }, 'model_invalid_tool_calls'],
    ['missing message', { finish_reason: 'stop' }, 'model_invalid_message'],
  ])('rejects %s, retaining usage exactly once', async (_, choice, error) => {
    const { snapshot, requests, executions } = await run([{ choices: [choice], usage }]);
    expect(snapshot).toMatchObject({ status: 'failed', exitCode: 1, error, usage: billed });
    expect(requests).toHaveLength(1);
    expect(executions).toBe(0);
  });

  it.each(['{', '[]', 'null', '42', '{}'])('validates the whole tool batch before running %s', async (args) => {
    const choice = { ...toolChoice, message: { tool_calls: [tool, call(args, 'call_2')] } };
    const { snapshot, requests, executions } = await run([{ choices: [choice], usage }]);
    expect(snapshot).toMatchObject({ status: 'failed', error: 'model_invalid_tool_arguments', usage: billed });
    expect(requests).toHaveLength(1);
    expect(executions).toBe(0);
  });

  it.each([
    undefined, null, {}, { prompt_tokens: 4 }, { ...usage, total_tokens: 149 },
    { ...usage, prompt_tokens: '100' }, { ...usage, completion_tokens: -1 },
    { ...usage, completion_tokens: 0.5 }, { prompt_tokens: 0, completion_tokens: 0 },
  ])('blocks budgeted tools with unusable usage %j', async (reported) => {
    const { snapshot, requests, executions } = await run(
      [{ choices: [toolChoice], usage: reported }], { budgetUsd: 1 },
    );
    expect(snapshot.status).toBe('failed');
    expect(snapshot.error).toBe(reported == null ? 'model_missing_usage' : 'model_invalid_usage');
    expect(requests).toHaveLength(1);
    expect(executions).toBe(0);
  });

  it('preserves earlier charges if final usage is missing, and applies the configured limit each turn', async () => {
    const { snapshot, requests, executions } = await run([
      { choices: [toolChoice], usage },
      { choices: [answer] },
    ], { budgetUsd: 1, maxTokens: '768' });
    expect(snapshot).toMatchObject({ status: 'failed', error: 'model_missing_usage', usage: billed });
    expect(requests).toMatchObject([{ max_tokens: 768 }, { max_tokens: 768 }]);
    expect(executions).toBe(1);
  });

  it.each([undefined, '0', '-1', '3.5', '10wrong'])('uses 4096 for %s and accepts unbudgeted text without usage', async (maxTokens) => {
    const { snapshot, requests } = await run([{ choices: [answer] }], { maxTokens });
    expect(snapshot).toMatchObject({ status: 'exited', exitCode: 0, summary: 'done' });
    expect(requests).toMatchObject([{ stream: false, max_tokens: 4096 }]);
  });

  it.each([['invalid JSON', 200], ['service unavailable', 503]] as const)('does not replay %s', async (body, status) => {
    const { snapshot, requests } = await run([body], { status });
    expect(snapshot.status).toBe('failed');
    expect(requests).toHaveLength(1);
  });

  it('retains usage included with a non-2xx provider response', async () => {
    const { snapshot, requests, executions } = await run(
      [{ error: 'upstream_failed', usage }], { status: 502, budgetUsd: 1 },
    );
    expect(snapshot).toMatchObject({ status: 'failed', error: 'model_error', usage: billed });
    expect(requests).toHaveLength(1);
    expect(executions).toBe(0);
  });

  it('echoes Gemini extra_content on tool calls in the next request', async () => {
    const extra = { google: { thought_signature: 'sig-abc123' } };
    const signedTool = { ...tool, extra_content: extra };
    const signedChoice = {
      ...toolChoice,
      message: { content: null, tool_calls: [signedTool] },
    };
    const { snapshot, requests, executions } = await run([
      { choices: [signedChoice], usage },
      { choices: [answer], usage },
    ]);
    expect(snapshot).toMatchObject({ status: 'exited', exitCode: 0, summary: 'done' });
    expect(executions).toBe(1);
    expect(requests).toHaveLength(2);
    const second = requests[1] as {
      messages: Array<{ role: string; tool_calls?: Array<Record<string, unknown>> }>;
    };
    const assistant = second.messages.find((m) => m.role === 'assistant');
    expect(assistant?.tool_calls?.[0]?.extra_content).toEqual(extra);
  });
});
