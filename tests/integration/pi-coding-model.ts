import { createServer, type Server } from 'node:http';

export type FixtureMode = 'write_proof' | 'write_proof_with_research' | 'no_edit' | 'overspend';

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
      tools?: Array<{ function?: { name?: string } }>;
    };
    const toolNames = (request.tools ?? []).map((t) => t.function?.name ?? '');
    const toolResults = request.messages?.filter((m) => m.role === 'tool') ?? [];
    const withResearch = mode === 'write_proof_with_research';
    if (withResearch) {
      const hasResearch = toolNames.includes('mcp__neeko__research');
      const hasForbidden = toolNames.some((n) => n === 'bash' || n === 'codemode' || n === 'tool_search');
      if (!hasResearch || hasForbidden) {
        res.writeHead(422, { 'content-type': 'application/json' }).end(
          JSON.stringify({ error: 'unexpected_tool_list', toolNames }),
        );
        return;
      }
    }

    const doLookup = withResearch && toolResults.length === 0;
    const doWrite =
      (mode === 'write_proof' && toolResults.length === 0) ||
      (withResearch && toolResults.length === 1);

    if (doWrite && withResearch && !JSON.stringify(toolResults[0]).includes('research-proof')) {
      res.writeHead(422, { 'content-type': 'application/json' }).end(
        JSON.stringify({ error: 'missing_research_proof' }),
      );
      return;
    }

    const promptTokens = mode === 'overspend' ? 1_000_000 : 100;
    const completionTokens = mode === 'overspend' ? 500_000 : 40;
    const toolCall = doLookup
      ? {
          id: 'loopback-research',
          name: 'mcp__neeko__research',
          args: { kind: 'private', query: 'fixture' },
        }
      : doWrite
        ? {
            id: 'loopback-write',
            name: 'write',
            args: { path: 'proof.txt', content: 'zero-cost' },
          }
        : null;
    const delta = toolCall
      ? {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: toolCall.id,
            type: 'function',
            function: {
              name: toolCall.name,
              arguments: JSON.stringify(toolCall.args),
            },
          }],
        }
      : { role: 'assistant', content: 'Completed the local edit.' };
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: toolCall ? 'tool_calls' : 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fake', choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}
