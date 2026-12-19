import { createServer, type Server } from 'node:http';

export type FixtureMode = 'write_proof' | 'no_edit' | 'overspend';

export function fixtureModel(mode: FixtureMode = 'write_proof'): Server {
  return createServer(async (req, res) => {
    const body: string[] = [];
    for await (const chunk of req) body.push(String(chunk));
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(body.join('')) as {
      messages?: Array<{ role: string; content?: string }>;
    };
    const toolResults = request.messages?.filter((m) => m.role === 'tool') ?? [];
    const shouldWrite = mode === 'write_proof' && toolResults.length === 0;
    const promptTokens = mode === 'overspend' ? 1_000_000 : 100;
    const completionTokens = mode === 'overspend' ? 500_000 : 40;
    const delta = shouldWrite
      ? {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: 'loopback-write',
            type: 'function',
            function: {
              name: 'write',
              arguments: JSON.stringify({ path: 'proof.txt', content: 'zero-cost' }),
            },
          }],
        }
      : { role: 'assistant', content: 'Completed the local edit.' };
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: shouldWrite ? 'tool_calls' : 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}