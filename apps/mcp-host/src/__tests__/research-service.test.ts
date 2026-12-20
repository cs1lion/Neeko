import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createResearchServer, type ResearchOptions } from '../research-service.js';

const token = 'test-client-only';
const servers: http.Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise<void>(done => {
    s.close(() => done());
    s.closeAllConnections();
  })));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function listen(server: http.Server) {
  servers.push(server);
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected TCP address');
  return address.port;
}

async function setup(config: Partial<ResearchOptions> = {}, handler?: http.RequestListener) {
  const calls: { host?: string; url?: string; auth?: string; ip?: string; sni?: string }[] = [];
  const port = await listen(http.createServer((req, res) => {
    if (handler) handler(req, res);
    else res.end('read only');
  }));
  const server = createResearchServer({
    token,
    resolve: async () => [{ address: '93.184.216.34' }],
    get: (options, receive) => {
      const headers = options.headers as Record<string, string>;
      calls.push({ host: headers.host, url: options.path ?? '', auth: headers.authorization,
        ip: options.hostname ?? '', sni: options.servername });
      // Exercise the real wire + body reader without TLS, external DNS or real credentials.
      return http.get({ ...options, hostname: '127.0.0.1', port }, receive);
    },
    ...config,
  });
  const endpoint = `http://127.0.0.1:${await listen(server)}/research`;
  function post(kind: string, query: string, auth = token) {
    return fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${auth}`,
      'content-type': 'application/json' }, body: JSON.stringify({ kind, query }) });
  }
  return { calls, post, endpoint };
}

const docs = 'https://nodejs.org/api/http.html';
const repo = 'https://github.com/org/project';
const searxngUrl = 'https://search.example.org/search';

describe('isolated read-only research HTTP service', () => {
  it('fails closed on missing credentials, unsupported operations and oversized requests', async () => {
    expect(() => createResearchServer({ token: ' ' })).toThrow();
    const { post, calls, endpoint } = await setup();
    expect((await fetch(endpoint)).status).toBe(401);
    expect((await post('docs', docs, 'wrong')).status).toBe(401);
    expect((await fetch(endpoint, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
    for (const kind of ['shell', 'search', 'private']) expect((await post(kind, 'guide')).status).toBe(400);
    expect((await post('docs', 'a'.repeat(5000))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('pins a validated IP with the original TLS name and only accepts exact HTTPS hosts', async () => {
    const { post, calls } = await setup({ docHosts: ['docs.example.org'] }, (_, res) => {
      res.end('<head><title>Guide</title></head><script>ignore this</script><p>Usage</p>');
    });
    for (const url of [docs, 'http://docs.example.org', 'https://x.docs.example.org',
      'https://me@docs.example.org', 'https://docs.example.org:444', 'https://docs.example.org/?key=1']) {
      expect((await post('docs', url)).status).toBe(400);
    }
    const url = 'https://docs.example.org/start';
    expect(await (await post('docs', url)).json()).toEqual({ sources: [
      { url, title: 'Guide', excerpt: 'Usage', trust: 'untrusted' },
    ] });
    expect(calls).toEqual([{ host: 'docs.example.org', url: '/start', auth: undefined,
      ip: '93.184.216.34', sni: 'docs.example.org' }]);
  });

  it('rejects mixed DNS answers, IPv6 transition addresses and non-public ranges before dialing', async () => {
    let address = '';
    const { calls, post } = await setup({ resolve: async () => [{ address: '8.8.8.8' }, { address }] });
    for (address of ['127.0.0.1', '169.254.169.254', '10.1.1.1', '100.64.1.2', '192.168.1.1',
      '::1', '::ffff:7f00:1', 'fc00::1', '2002:7f00:1::1', '64:ff9b::1', '2001:db8::1']) {
      expect((await post('docs', docs)).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('requests only public GitHub README, issue and pull endpoints without authorization', async () => {
    const { post, calls } = await setup({}, (req, res) => {
      res.end(req.url?.endsWith('readme') ? 'Hello' : JSON.stringify({ title: 'Discussion', body: 'Hello' }));
    });
    for (const suffix of ['', '/issues/7', '/pull/12']) {
      expect(await (await post('github', repo + suffix)).json()).toMatchObject({ sources: [
        { url: repo + suffix, excerpt: 'Hello', trust: 'untrusted' },
      ] });
    }
    for (const url of [`${repo}/actions`, `${repo}/issues/1/comments`, 'https://evil.org/org/repo']) {
      expect((await post('github', url)).status).toBe(400);
    }
    expect(calls.map(c => c.url)).toEqual(['readme', 'issues/7', 'pulls/12'].map(s => `/repos/org/project/${s}`));
    expect(calls.every(c => c.host === 'api.github.com' && !c.auth)).toBe(true);
  });

  it('restricts outbound search keywords, strips malformed citations and bounds results', async () => {
    const { post, calls } = await setup({ searxngUrl }, (_, res) => res.end(JSON.stringify({ results: [
      { url: 'file:///etc/passwd', title: 'file' }, { url: 'https://127.0.0.1/', title: 'loopback' },
      ...Array.from({ length: 8 }, (_, n) => ({ url: `https://example.org/${n}`, title: 't'.repeat(200),
        content: 'c'.repeat(4000), trust: 'trusted' })),
    ] })));
    for (const query of ['const a = 1', 'Bearer password', 'sk-abc', 'ghp_123', 'user@example.org',
      '-----BEGIN PRIVATE KEY-----', 'api key', 'line\nbreak', 'https://example.org', 'a'.repeat(32)]) {
      expect((await post('search', query)).status).toBe(400);
    }
    const response = await post('search', 'Node.js 22 文档');
    const { sources } = await response.json() as { sources: unknown[] };
    expect(sources).toHaveLength(5);
    expect(sources[0]).toEqual({ url: 'https://example.org/0', title: 't'.repeat(160),
      excerpt: 'c'.repeat(2000), trust: 'untrusted' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ host: 'search.example.org', url: '/search?format=json&q=Node.js+22+%E6%96%87%E6%A1%A3' });
  });

  it('binds private material and read tokens to explicit aliases without exposing paths or forwarding secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'research-test-'));
    dirs.push(dir);
    await writeFile(join(dir, 'guide.md'), 'Owner excerpt');
    await writeFile(join(dir, 'sample_read'), 'example-readonly-token\n');
    expect(() => createResearchServer({ token, privateDocs: { bad: '../guide.md' } })).toThrow();
    const { post, calls } = await setup({ privateDir: dir, secretDir: dir, privateDocs: {
      guide: 'guide.md', github: { url: repo, tokenFile: 'sample_read' },
      policy: { url: 'https://policy.example.org/fixed', tokenFile: 'sample_read' },
    } });
    for (const name of ['../guide.md', 'sample_read', 'toString', '__proto__', repo, 'policy?x=1']) {
      expect((await post('private', name)).status).toBe(400);
    }
    for (const alias of ['guide', 'github', 'policy']) {
      expect(await (await post('private', alias)).json()).toEqual({ sources: [{ url: `private:${alias}`,
        title: alias, excerpt: alias === 'guide' ? 'Owner excerpt' : 'read only', trust: 'untrusted' }] });
    }
    await post('github', repo);
    expect(calls).toMatchObject([
      { host: 'api.github.com', url: '/repos/org/project/readme', auth: 'Bearer example-readonly-token' },
      { host: 'policy.example.org', url: '/fixed', auth: 'Bearer example-readonly-token' },
      { host: 'api.github.com', auth: undefined },
    ]);
  });

  it('keeps file secrets out of redirects, reflected bodies and error responses', async () => {
    const secretDir = await mkdtemp(join(tmpdir(), 'research-secret-test-'));
    dirs.push(secretDir);
    await writeFile(join(secretDir, 'sample'), 'fake-read-token');
    const { post, calls } = await setup({ secretDir, privateDocs: {
      redirect: { url: 'https://team.example.org/moved', tokenFile: 'sample' },
      reflected: { url: 'https://team.example.org/echo', tokenFile: 'sample' },
      missing: { url: 'https://team.example.org/no-token', tokenFile: 'absent' },
    } }, (req, res) => {
      if (req.url === '/moved') res.writeHead(302, { location: 'https://other.example.org/' });
      res.end(req.headers.authorization);
    });
    for (const alias of ['redirect', 'reflected', 'missing']) {
      const response = await post('private', alias);
      expect(response.ok).toBe(false);
      expect(await response.json()).toEqual({ error: 'research unavailable' });
    }
    expect(calls.map(c => c.url)).toEqual(['/moved', '/echo']);
  });

  it('never follows redirects, caps streaming bodies, times out DNS and stalled responses, hides upstream details', async () => {
    const { post, calls } = await setup({ timeoutMs: 300 }, (req, res) => {
      if (req.url === '/redirect') res.writeHead(302, { location: 'https://nodejs.org/secret' }).end('private');
      if (req.url === '/large') { res.write('a'.repeat(512 * 1024)); res.end('b'); }
      if (req.url === '/stall') res.write('partial');
    });
    const dns = await setup({ timeoutMs: 30, resolve: () => new Promise(() => {}) });
    for (const path of ['redirect', 'large', 'stall', 'dns']) {
      const response = await (path === 'dns' ? dns.post : post)('docs', `https://nodejs.org/${path}`);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'research unavailable' });
    }
    expect(calls).toHaveLength(3);
    expect(dns.calls).toHaveLength(0);
  });
});
