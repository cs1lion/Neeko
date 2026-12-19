import http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { verifyCodingProject } from './coding-project.js';

const request = z.object({
  jobId: z.string().regex(/^job_\d+_[a-f0-9]{8}$/),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/),
}).strict();
export const commandsSchema = z.array(z.array(z.string().min(1)).min(1)).min(1).max(10);
const result = z.object({
  ...request.shape,
  patch: z.string().min(1).max(2_800_000).transform(value => Buffer.from(value, 'base64')),
  changedFiles: z.array(z.string().min(1)).min(1),
  checks: z.array(z.object({command: z.array(z.string()).min(1), exitCode: z.literal(0), output: z.string()})).min(1),
});

export async function requestVerification(url: string, jobId: string, baseSha: string, signal: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal, headers: {'content-type': 'application/json'},
    body: JSON.stringify({ jobId, baseSha }),
  });
  if (!response.ok) throw new Error(`verification_failed: ${(await response.text()).slice(0, 1000)}`);
  const verified = result.parse(await response.json());
  if (verified.jobId !== jobId || verified.baseSha !== baseSha) throw new Error('verification_mismatch');
  return verified;
}

// Dedicated internal network. The agent cannot supply a command, repository or destination.
export function createVerifier(options: {repoRoot: string; workspaceRoot: string; commands: string[][]}) {
  const commands = commandsSchema.parse(options.commands);
  const active = new Set<string>();
  return http.createServer(async (req, res) => {
    if (req.url === '/health' && req.method === 'GET') { res.end('ok'); return; }
    if (req.url !== '/verify' || req.method !== 'POST') { res.writeHead(404).end(); return; }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let input: z.infer<typeof request>;
    try {
      let body = '';
      for await (const chunk of req) {
        body += String(chunk);
        if (body.length > 512) throw new Error('oversized_request');
      }
      input = request.parse(JSON.parse(body));
    } catch { res.writeHead(400).end('invalid_request'); return; }
    if (active.has(input.jobId) || active.size >= 2) { res.writeHead(409).end('verifier_busy'); return; }
    active.add(input.jobId);
    try {
      const verified = await verifyCodingProject({
        repoRoot: options.repoRoot, workspaceDir: path.join(options.workspaceRoot, 'projects', input.jobId),
        baseSha: input.baseSha, commands,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]),
      });
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
        ...input, ...verified, patch: verified.patch.toString('base64'),
      }));
    } catch (e) {
      res.writeHead(422).end(e instanceof Error ? e.message.slice(0, 1000) : 'verification_failed');
    } finally { active.delete(input.jobId); }
  });
}
