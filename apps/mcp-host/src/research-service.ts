import { lookup } from 'node:dns/promises';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { verifyHostBearer } from './auth.js';

const DEFAULT_DOCS = [
  'developer.mozilla.org', 'nodejs.org', 'www.typescriptlang.org', 'react.dev',
  'docs.python.org', 'docs.github.com', 'docs.docker.com', 'vite.dev', 'pnpm.io',
];
const MAX_BYTES = 512 * 1024;
const input = z.object({
  kind: z.enum(['docs', 'github', 'search', 'private']),
  query: z.string().min(1).max(512),
}).strict();
const aliases = z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.union([
  z.string().regex(/^[a-zA-Z0-9_-]{1,80}\.(?:md|txt)$/),
  z.object({
    url: z.string().max(1024),
    tokenFile: z.string().regex(/^[a-zA-Z0-9_-]{1,80}(?:\.txt)?$/),
  }).strict(),
]));

export interface ResearchOptions {
  token: string;
  docHosts?: readonly string[];
  searxngUrl?: string;
  privateDocs?: z.infer<typeof aliases>;
  privateDir?: string;
  secretDir?: string;
  // In-process test seams only. Neither DNS nor transport is selectable over HTTP.
  resolve?: (host: string) => Promise<readonly { address: string }[]>;
  get?: (options: https.RequestOptions, receive: (res: http.IncomingMessage) => void) => http.ClientRequest;
  timeoutMs?: number;
}

const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [ip, bits] = cidr.split('/') as [string, string];
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
function isPublic(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, 'ipv4');
  // Global unicast only. Excludes mapped IPv4, NAT64, local and scoped addresses.
  return isIP(ip) === 6 && /^[23][\da-f]{3}:/i.test(ip) && !ip.includes('%') && !blocked.check(ip, 'ipv6');
}

class Denied extends Error {}
function publicUrl(raw: string): URL {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.includes('.') || isIP(url.hostname) || /\.(?:local|localhost|internal|lan)$/i.test(url.hostname)) {
    throw new Denied();
  }
  return url;
}

async function readBounded(res: http.IncomingMessage, limit: number) {
  if (Number(res.headers['content-length']) > limit) throw new Error();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of res.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// One deadline covers DNS, TLS and the complete body. Never follow a Location,
// forward caller headers, use a proxy or let the socket resolve the host again.
async function download(url: URL, options: ResearchOptions, accept: string, token?: string): Promise<string> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 8_000);
  const records = await Promise.race([
    options.resolve?.(url.hostname) ?? lookup(url.hostname, { all: true }),
    new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error()), { once: true })),
  ]);
  if (!records.length || !records.every(r => isPublic(r.address))) throw new Denied();
  const pinned = records.find(r => isIP(r.address) === 4) ?? records[0]!;
  return new Promise<string>((resolve, reject) => {
    const get = options.get ?? https.get;
    get({
      hostname: pinned.address, servername: url.hostname, path: url.pathname + url.search,
      agent: false, signal, headers: {
        host: url.hostname, accept, 'user-agent': 'Neeko-Research/1',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    }, res => {
      if (res.statusCode !== 200 || (res.headers['content-encoding'] ?? 'identity') !== 'identity') {
        res.destroy();
        reject(new Error());
        return;
      }
      void readBounded(res, MAX_BYTES).then(resolve, reject).finally(() => res.destroy());
    }).on('error', reject);
  });
}

function source(url: string, title: string, excerpt: string) {
  const clean = (s: string) => s.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return { url, title: clean(title).slice(0, 160), excerpt: clean(excerpt).slice(0, 2000), trust: 'untrusted' as const };
}

async function mountedText(dir: string, name: string, limit = MAX_BYTES) {
  const path = join(dir, name);
  if (!(await lstat(path)).isFile()) throw new Denied();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Denied();
    const buffer = Buffer.alloc(Math.min(8192, stat.size));
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== buffer.length) throw new Denied();
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

// Only short topic keywords may leave the service. No code punctuation, paths,
// long opaque identifiers, credentials, addresses, operators or multiple lines.
function checkKeywords(query: string) {
  const keyword = /^[\p{Script=Han}a-zA-Z0-9]+(?:[.-][\p{Script=Han}a-zA-Z0-9]+)*$/u;
  const sensitive = /secret|password|passwd|bearer|token|cookie|credential|authorization|apikey|privatekey|AKIA|密码|密钥|令牌|凭据|[a-f\d]{12}|\d{6}/i;
  if (query.length > 96 || query.split(/ +/).some(word => word.length > 24 || !keyword.test(word)) ||
      sensitive.test(query.replace(/[ .-]/g, '')) || /sk-|gh[pousr]-|\d+\.\d+\.\d+\.\d+/i.test(query) ||
      /\b(?:const|let|var|function|import|return|class|export|def)\b/i.test(query)) {
    throw new Denied();
  }
}

async function research({ kind, query }: z.infer<typeof input>, options: ResearchOptions) {
  if (kind === 'search') {
    if (!options.searxngUrl) throw new Denied();
    checkKeywords(query);
    const endpoint = publicUrl(options.searxngUrl);
    endpoint.searchParams.set('format', 'json');
    endpoint.searchParams.set('q', query);
    const data = JSON.parse(await download(endpoint, options, 'application/json'));
    if (!Array.isArray(data?.results)) throw new Error();
    const result = z.object({ url: z.string().max(1024), title: z.string(), content: z.string().optional() });
    const sources = [];
    for (const row of data.results.slice(0, 32)) {
      const parsed = result.safeParse(row);
      if (!parsed.success) continue;
      const { url, title, content } = parsed.data;
      try {
        // Return citations only. Never fetch any URL supplied by search results.
        sources.push(source(publicUrl(url).href, title, content ?? ''));
      } catch { continue; }
      if (sources.length === 5) break;
    }
    return sources;
  }

  let target = query;
  let token: string | undefined;
  if (kind === 'private') {
    const docs = options.privateDocs;
    if (!docs || !Object.hasOwn(docs, query)) throw new Denied();
    const entry = docs[query]!;
    if (typeof entry === 'string') {
      const text = await mountedText(options.privateDir ?? '/run/neeko-research', entry);
      return [source(`private:${query}`, query, text)];
    }
    target = entry.url;
    token = (await mountedText(options.secretDir ?? '/run/secrets', entry.tokenFile, 4096)).trim();
    if (!/^[\w.\-~+/]+=*$/.test(token)) throw new Denied();
  }
  const url = publicUrl(target);
  if (url.search || /[\s\\]/.test(target)) throw new Denied();
  const cite = (title: string, text: string) => {
    if (!token) return [source(url.href, title, text)];
    if (text.includes(token)) throw new Denied();
    return [source(`private:${query}`, query, text)];
  };
  if (kind === 'github' || (kind === 'private' && url.hostname === 'github.com')) {
    const path = /^\/([a-zA-Z0-9-]{1,39}\/[\w.-]{1,100})(?:\/(issues|pull)\/([1-9]\d{0,9}))?\/?$/.exec(url.pathname);
    if (url.hostname !== 'github.com' || !path) throw new Denied();
    const [, repo, section, id] = path;
    const suffix = section ? `${section === 'pull' ? 'pulls' : 'issues'}/${id}` : 'readme';
    const api = new URL(`https://api.github.com/repos/${repo}/${suffix}`);
    const accept = section ? 'application/vnd.github+json' : 'application/vnd.github.raw+json';
    const body = await download(api, options, accept, token);
    if (!section) return cite(`${repo} README`, body);
    const issue = z.object({ title: z.string(), body: z.string().nullable() }).parse(JSON.parse(body));
    return cite(issue.title, issue.body ?? '');
  }

  if (kind === 'docs' && !(options.docHosts ?? DEFAULT_DOCS).includes(url.hostname)) throw new Denied();
  const html = await download(url, options, 'text/html, text/plain, text/markdown', token);
  const title = /<title\b[^<>]*>([^<]*)</i.exec(html)?.[1] ?? url.hostname;
  // Strip markup for plain-text excerpts. The result remains untrusted.
  let hidden = '';
  const text = html.replace(/<[^<>]*>|[^<]+|</g, part => {
    if (!part.startsWith('<')) return hidden ? '' : part;
    if (!hidden) hidden = /^<(script|style|nav|head)\b/i.exec(part)?.[1]?.toLowerCase() ?? '';
    else if (part.toLowerCase() === `</${hidden}>`) hidden = '';
    return ' ';
  }).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  return cite(title, text);
}

export function createResearchServer(config: ResearchOptions): http.Server {
  if (!config.token.trim()) throw new Error('Research token is required');
  const options = { ...config, privateDocs: aliases.optional().parse(config.privateDocs) };
  const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    function send(status: number, body: unknown = { error: 'research unavailable' }) {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
      res.end(JSON.stringify(body));
    }
    if (!verifyHostBearer(req.headers.authorization, { authToken: options.token })) return send(401);
    if (req.method !== 'POST' || req.url !== '/research') return send(404);
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return send(415);
    let payload;
    try {
      payload = input.parse(JSON.parse(await readBounded(req, 4096)));
    } catch { return send(400); }
    try {
      send(200, { sources: await research(payload, options) });
    } catch (error) { send(error instanceof Denied ? 400 : 502); }
  });
  server.maxConnections = 16;
  return server;
}
