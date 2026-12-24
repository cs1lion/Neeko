import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_BROWSER_EGRESS_PORTS,
  parseBrowserEgressProxyEnv,
  startBrowserEgressProxy,
  type BrowserEgressDialTarget,
  type BrowserEgressProxyServer,
} from '../browser-egress-proxy.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');
const DEPLOY_DIR = path.join(REPO_ROOT, 'deploy/mcp-host');
const PUBLIC_IP = '93.184.216.34';

interface StubHttpResult {
  server: http.Server;
  port: number;
  requests: Array<{ url: string; host: string; headers: http.IncomingHttpHeaders; body: string }>;
}

function listenServer<T extends net.Server>(server: T, host = '127.0.0.1'): Promise<T> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(0, host, () => {
      server.off('error', onError);
      resolve(server);
    });
  });
}

function serverPort(server: net.Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server has no TCP address');
  return address.port;
}

async function startStubHttp(): Promise<StubHttpResult> {
  const requests: StubHttpResult['requests'] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({
        url: req.url ?? '',
        host: String(req.headers.host ?? ''),
        headers: req.headers,
        body,
      });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`stub:${req.method}:${req.headers.host ?? ''}:${req.url ?? ''}:${body}`);
    });
  });
  await listenServer(server);
  return { server, port: serverPort(server), requests };
}

async function startStubEcho(): Promise<{ server: net.Server; port: number }> {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => socket.write(chunk));
    socket.on('error', () => undefined);
  });
  await listenServer(server);
  return { server, port: serverPort(server) };
}

function connectRaw(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.off('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

function readProxyHeaders(
  socket: net.Socket,
  timeoutMs = 4_000,
): Promise<{ head: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout reading proxy response: ${buffer.toString('utf8')}`));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end >= 0) {
        cleanup();
        resolve({
          head: buffer.subarray(0, end + 4).toString('utf8'),
          rest: buffer.subarray(end + 4),
        });
      }
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}

async function sendRawAndReadHeaders(
  proxyPort: number,
  payload: string,
): Promise<{ socket: net.Socket; head: string; rest: Buffer }> {
  const socket = await connectRaw(proxyPort);
  const headersPromise = readProxyHeaders(socket);
  socket.write(payload);
  const { head, rest } = await headersPromise;
  return { socket, head, rest };
}

function readSocketContaining(
  socket: net.Socket,
  expected: string,
  initial: Buffer = Buffer.alloc(0),
  timeoutMs = 4_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = initial;
    if (buffer.toString('utf8').includes(expected)) {
      resolve(buffer.toString('utf8'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${expected}; got ${buffer.toString('utf8')}`));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const text = buffer.toString('utf8');
      if (text.includes(expected)) {
        cleanup();
        resolve(text);
      }
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}

function requestViaProxy(
  proxyPort: number,
  targetUrl: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const normalized = targetUrl.startsWith('ws://')
      ? `http://${targetUrl.slice('ws://'.length)}`
      : targetUrl;
    const target = targetUrl.startsWith('/')
      ? new URL(`http://proxy.local${targetUrl}`)
      : new URL(normalized);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        path: targetUrl,
        method: options.method ?? 'GET',
        headers: { host: target.host, ...options.headers },
        agent: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.setTimeout(4_000, () => req.destroy(new Error('proxy request timeout')));
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function connectStatus(
  proxyPort: number,
  authority: string,
): Promise<{ statusLine: string; status: number; socket: net.Socket }> {
  return sendRawAndReadHeaders(
    proxyPort,
    `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`,
  ).then(({ socket, head, rest }) => {
    const statusLine = head.split('\r\n')[0] ?? '';
    const match = /^HTTP\/1\.1 (\d{3})/.exec(statusLine);
    void rest;
    return { statusLine, status: match ? Number(match[1]) : 0, socket };
  });
}

function extractServiceBlock(compose: string, name: string): string {
  const servicesIdx = compose.indexOf('\nservices:');
  const networksIdx = compose.indexOf('\nnetworks:');
  if (servicesIdx < 0 || networksIdx < 0) throw new Error('compose services/networks block missing');
  const servicesBlock = compose.slice(servicesIdx, networksIdx);
  const marker = `\n  ${name}:`;
  const start = servicesBlock.indexOf(marker);
  if (start < 0) throw new Error(`compose service ${name} missing`);
  const rest = servicesBlock.slice(start + marker.length);
  const next = rest.search(/\n  [a-z0-9-]+:/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('browser egress proxy (T5 step 2: fixed IP / DNS pinning)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const sockets: net.Socket[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function trackProxy(proxy: BrowserEgressProxyServer): BrowserEgressProxyServer {
    cleanups.push(() => proxy.close());
    return proxy;
  }

  function trackServer(server: net.Server): void {
    const connections = new Set<net.Socket>();
    server.on('connection', (socket) => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          for (const socket of connections) socket.destroy();
          connections.clear();
          if ('closeAllConnections' in server) {
            (server as http.Server).closeAllConnections();
          }
          let finished = false;
          const finish = (): void => {
            if (finished) return;
            finished = true;
            resolve();
          };
          server.close(finish);
          setTimeout(finish, 1_000).unref();
        }),
    );
  }

  function trackSocket(socket: net.Socket): net.Socket {
    sockets.push(socket);
    return socket;
  }

  it('defaults to loopback ephemeral listen and only allows ports 80/443 by default', async () => {
    const proxy = trackProxy(await startBrowserEgressProxy());
    expect(proxy.host).toBe('127.0.0.1');
    expect(proxy.port).toBeGreaterThan(0);
    expect(proxy.url).toBe(`http://127.0.0.1:${proxy.port}`);
    expect([...DEFAULT_BROWSER_EGRESS_PORTS].sort((a, b) => a - b)).toEqual([80, 443]);
  });

  it('forwards plain HTTP to the single pinned IP and rejects a later rebinding answer', async () => {
    const stub = await startStubHttp();
    trackServer(stub.server);
    const lookups: string[] = [];
    const dialTargets: BrowserEgressDialTarget[] = [];
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        allowedPorts: new Set([stub.port]),
        lookupAll: async (hostname) => {
          lookups.push(hostname);
          return lookups.length === 1
            ? [{ address: PUBLIC_IP, family: 4 }]
            : [{ address: '10.0.0.7', family: 4 }];
        },
        dial: (target) => {
          dialTargets.push(target);
          return net.connect({ host: '127.0.0.1', port: stub.port });
        },
      }),
    );

    const ok = await requestViaProxy(
      proxy.port,
      `http://rebind.example:${stub.port}/hello?x=1`,
      { method: 'POST', body: 'payload' },
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toBe(`stub:POST:rebind.example:${stub.port}:/hello?x=1:payload`);
    expect(lookups).toEqual(['rebind.example']);
    expect(dialTargets).toEqual([
      { host: 'rebind.example', address: PUBLIC_IP, family: 4, port: stub.port },
    ]);
    expect(stub.requests[0]?.host).toBe(`rebind.example:${stub.port}`);
    expect(stub.requests[0]?.url).toBe('/hello?x=1');

    // A later connection where DNS rebinding returns an RFC1918 answer is rejected.
    const rebound = await requestViaProxy(proxy.port, `http://rebind.example:${stub.port}/second`);
    expect(rebound.status).toBe(403);
    expect(lookups).toEqual(['rebind.example', 'rebind.example']);
    expect(dialTargets).toHaveLength(1);
    expect(stub.requests).toHaveLength(1);
  });

  it('rejects private/loopback/CGNAT/link-local/IPv6-local DNS answers before dialing', async () => {
    const stub = await startStubHttp();
    trackServer(stub.server);
    const answers: Record<string, string> = {
      'loopback.example': '127.0.0.1',
      'rfc1918.example': '10.0.0.9',
      'cgnat.example': '100.64.0.9',
      'metadata.example': '169.254.169.254',
      'ula.example': 'fd00::1234',
      'linklocal6.example': 'fe80::1',
    };
    let dialCalls = 0;
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        allowedPorts: new Set([stub.port]),
        lookupAll: async (hostname) => {
          const address = answers[hostname] ?? PUBLIC_IP;
          return [{ address, family: address.includes(':') ? 6 : 4 }];
        },
        dial: () => {
          dialCalls += 1;
          throw new Error('dial must not be called for private DNS answers');
        },
      }),
    );

    for (const hostname of Object.keys(answers)) {
      const res = await requestViaProxy(proxy.port, `http://${hostname}:${stub.port}/x`);
      expect(res.status, hostname).toBe(403);
    }
    expect(dialCalls).toBe(0);
    expect(stub.requests).toHaveLength(0);
  });

  it('CONNECT tunnels raw bytes to the pinned IP with a single DNS lookup', async () => {
    const stub = await startStubEcho();
    trackServer(stub.server);
    const lookups: string[] = [];
    const dialTargets: BrowserEgressDialTarget[] = [];
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        lookupAll: async (hostname) => {
          lookups.push(hostname);
          return [{ address: PUBLIC_IP, family: 4 }];
        },
        dial: (target) => {
          dialTargets.push(target);
          return net.connect({ host: '127.0.0.1', port: stub.port });
        },
      }),
    );

    const { socket, head } = await sendRawAndReadHeaders(
      proxy.port,
      `CONNECT tunnel.example:443 HTTP/1.1\r\nHost: tunnel.example:443\r\n\r\n`,
    );
    trackSocket(socket);
    expect(head.split('\r\n')[0]).toBe('HTTP/1.1 200 Connection Established');

    const echoed = readSocketContaining(socket, 'ping-1');
    socket.write('ping-1');
    expect(await echoed).toContain('ping-1');

    expect(lookups).toEqual(['tunnel.example']);
    expect(dialTargets).toEqual([
      { host: 'tunnel.example', address: PUBLIC_IP, family: 4, port: 443 },
    ]);
  });

  it('denies non-80/443 CONNECT and plain-HTTP ports before DNS or dial', async () => {
    const stub = await startStubHttp();
    trackServer(stub.server);
    let lookups = 0;
    let dialCalls = 0;
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        lookupAll: async () => {
          lookups += 1;
          return [{ address: PUBLIC_IP, family: 4 }];
        },
        dial: () => {
          dialCalls += 1;
          return net.connect({ host: '127.0.0.1', port: stub.port });
        },
      }),
    );

    const connect8443 = await connectStatus(proxy.port, 'public.example:8443');
    trackSocket(connect8443.socket);
    expect(connect8443.status).toBe(403);

    const http8080 = await requestViaProxy(proxy.port, 'http://public.example:8080/x');
    expect(http8080.status).toBe(403);

    expect(lookups).toBe(0);
    expect(dialCalls).toBe(0);

    // Default ports 80 and 443 stay allowed (dial is mapped to the local stub).
    const connect443 = await connectStatus(proxy.port, 'public.example:443');
    trackSocket(connect443.socket);
    expect(connect443.status).toBe(200);

    const http80 = await requestViaProxy(proxy.port, 'http://public.example/ok');
    expect(http80.status).toBe(200);
    expect(dialCalls).toBe(2);
  });

  it('blocks internal service names and private/metadata IPv4+IPv6 literals without DNS or dial', async () => {
    let lookups = 0;
    let dialCalls = 0;
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        lookupAll: async () => {
          lookups += 1;
          return [{ address: PUBLIC_IP, family: 4 }];
        },
        dial: () => {
          dialCalls += 1;
          throw new Error('dial must not be called for blocked targets');
        },
      }),
    );

    const blockedAuthorities = [
      'mcp-host:4200',
      'mcp-host:80',
      'browser-runtime:9222',
      'browser-runtime:443',
      'coding-sandbox:80',
      'localhost:443',
      'metadata.google.internal:443',
      '127.0.0.1:443',
      '10.0.0.1:443',
      '172.16.0.1:443',
      '192.168.1.1:443',
      '100.64.0.1:443',
      '169.254.169.254:443',
      '[::1]:443',
      '[fd00::1]:443',
      '[fe80::1]:443',
      '[::ffff:127.0.0.1]:443',
    ];
    const statuses: Record<string, number> = {};
    for (const authority of blockedAuthorities) {
      const result = await connectStatus(proxy.port, authority);
      trackSocket(result.socket);
      statuses[authority] = result.status;
    }
    expect(statuses).toEqual(
      Object.fromEntries(blockedAuthorities.map((authority) => [authority, 403])),
    );
    expect(lookups).toBe(0);
    expect(dialCalls).toBe(0);
  });

  it('handles IPv4 and IPv6 literals without DNS and dials the literal address', async () => {
    const stub = await startStubHttp();
    trackServer(stub.server);
    let lookups = 0;
    const dialTargets: BrowserEgressDialTarget[] = [];
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        lookupAll: async () => {
          lookups += 1;
          return [{ address: PUBLIC_IP, family: 4 }];
        },
        dial: (target) => {
          dialTargets.push(target);
          return net.connect({ host: '127.0.0.1', port: stub.port });
        },
      }),
    );

    const v4 = await requestViaProxy(proxy.port, 'http://93.184.216.34/ipv4');
    expect(v4.status).toBe(200);
    expect(v4.body).toContain('stub:GET:93.184.216.34:/ipv4:');

    const v6 = await requestViaProxy(proxy.port, 'http://[2606:4700:4700::1111]/ipv6');
    expect(v6.status).toBe(200);
    expect(v6.body).toContain('stub:GET:[2606:4700:4700::1111]:/ipv6:');

    const v6Connect = await connectStatus(proxy.port, '[2606:4700:4700::1111]:443');
    trackSocket(v6Connect.socket);
    expect(v6Connect.status).toBe(200);

    expect(lookups).toBe(0);
    expect(dialTargets).toEqual([
      { host: '93.184.216.34', address: '93.184.216.34', family: 4, port: 80 },
      { host: '2606:4700:4700::1111', address: '2606:4700:4700::1111', family: 6, port: 80 },
      { host: '2606:4700:4700::1111', address: '2606:4700:4700::1111', family: 6, port: 443 },
    ]);
  });

  it('forwards plaintext WebSocket Upgrade through the pinned IP and tunnels frames', async () => {
    const upgrades: Array<{ url: string; host: string; upgrade: string | undefined }> = [];
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket) => {
      upgrades.push({
        url: req.url ?? '',
        host: String(req.headers.host ?? ''),
        upgrade: req.headers.upgrade,
      });
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Accept: test-accept\r\n\r\n',
      );
      socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])));
      socket.on('error', () => undefined);
    });
    await listenServer(server);
    trackServer(server);
    const stubPort = serverPort(server);

    const lookups: string[] = [];
    const dialTargets: BrowserEgressDialTarget[] = [];
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        allowedPorts: new Set([stubPort]),
        lookupAll: async (hostname) => {
          lookups.push(hostname);
          return [{ address: PUBLIC_IP, family: 4 }];
        },
        dial: (target) => {
          dialTargets.push(target);
          return net.connect({ host: '127.0.0.1', port: stubPort });
        },
      }),
    );

    const { socket, head } = await sendRawAndReadHeaders(
      proxy.port,
      `GET ws://ws.example:${stubPort}/socket HTTP/1.1\r\n` +
        `Host: ws.example:${stubPort}\r\n` +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n',
    );
    trackSocket(socket);
    expect(head.split('\r\n')[0]).toBe('HTTP/1.1 101 Switching Protocols');

    const echoed = readSocketContaining(socket, 'echo:hello');
    socket.write('hello');
    expect(await echoed).toContain('echo:hello');

    expect(upgrades).toEqual([{ url: '/socket', host: `ws.example:${stubPort}`, upgrade: 'websocket' }]);
    expect(lookups).toEqual(['ws.example']);
    expect(dialTargets).toEqual([
      { host: 'ws.example', address: PUBLIC_IP, family: 4, port: stubPort },
    ]);
  });

  it('serves /health and rejects non-absolute or malformed proxy requests', async () => {
    let lookups = 0;
    const proxy = trackProxy(
      await startBrowserEgressProxy({
        lookupAll: async () => {
          lookups += 1;
          return [{ address: PUBLIC_IP, family: 4 }];
        },
      }),
    );
    const health = await requestViaProxy(proxy.port, '/health');
    expect(health.status).toBe(200);
    expect(health.body).toBe('ok');

    const relative = await requestViaProxy(proxy.port, '/not-absolute');
    expect(relative.status).toBe(400);

    const malformed = await connectStatus(proxy.port, 'bad host:443');
    trackSocket(malformed.socket);
    expect(malformed.status).toBe(400);
    expect(lookups).toBe(0);
  });

  it('parses proxy env with safe defaults and rejects invalid ports', () => {
    const defaults = parseBrowserEgressProxyEnv({});
    expect(defaults.listenHost).toBe('127.0.0.1');
    expect(defaults.listenPort).toBe(4199);
    expect(defaults.allowedDomains).toBeUndefined();

    const configured = parseBrowserEgressProxyEnv({
      NEEKO_BROWSER_EGRESS_PROXY_HOST: '0.0.0.0',
      NEEKO_BROWSER_EGRESS_PROXY_PORT: '4199',
      NEEKO_BROWSER_ALLOWED_DOMAINS: 'x.com, bilibili.com',
    });
    expect(configured.listenHost).toBe('0.0.0.0');
    expect(configured.listenPort).toBe(4199);
    expect([...configured.allowedDomains ?? []]).toEqual(['x.com', 'bilibili.com']);

    for (const port of ['0', '70000', 'abc', '']) {
      if (!port) continue;
      expect(() => parseBrowserEgressProxyEnv({ NEEKO_BROWSER_EGRESS_PROXY_PORT: port })).toThrow(
        /port/i,
      );
    }
  });
});

function runBrowserLauncherArgs(
  argv: string[],
  env: Record<string, string> = {},
): { executable: string; args: string[] } {
  const source = fs.readFileSync(path.join(DEPLOY_DIR, 'browser-launch.mjs'), 'utf8');
  // Execute the real launcher source with its imports/side effects stubbed so
  // the argument construction is tested without a Chromium binary.
  const transformed = source
    .replace(/^#!.*\r?\n/, '')
    .replace(/^import .*;\r?\n/gm, '')
    .replaceAll('import.meta.url', JSON.stringify('file:///deploy/mcp-host/browser-launch.mjs'));

  let executable = '';
  let launchArgs: string[] = [];
  const fakeChild = { kill: () => undefined, on: () => undefined };
  const fakeProcess = {
    argv: ['node', '/opt/neeko/browser-launch.mjs', ...argv],
    env: {
      PLAYWRIGHT_BROWSERS_PATH: '/fake',
      ...env,
    },
    on: () => undefined,
    exit: () => undefined,
  };
  const fakeFs = {
    existsSync: (candidate: string) => candidate === '/fake/chromium',
    readdirSync: () => [],
  };
  type FakeRequire = (specifier: string) => unknown;
  const fakeCreateRequire = (_url: string): FakeRequire => (specifier: string) => {
    if (specifier === 'playwright' || specifier === 'playwright-core') {
      return { chromium: { executablePath: () => '/fake/chromium' } };
    }
    throw new Error(`unexpected require: ${specifier}`);
  };
  const fakeConsole = { log: () => undefined };
  const run = new Function(
    'spawn',
    'fs',
    'createRequire',
    'path',
    'process',
    'console',
    transformed,
  ) as (
    spawn: (file: string, args: string[], options: unknown) => typeof fakeChild,
    fs: typeof fakeFs,
    createRequire: (url: string) => FakeRequire,
    pathModule: typeof path,
    process: typeof fakeProcess,
    console: typeof fakeConsole,
  ) => void;

  run(
    (file, args) => {
      executable = file;
      launchArgs = [...args];
      return fakeChild;
    },
    fakeFs,
    fakeCreateRequire,
    path,
    fakeProcess,
    fakeConsole,
  );
  return { executable, args: launchArgs };
}

describe('browser egress proxy deployment wiring', () => {
  it('launches container Chromium with --proxy-server and --proxy-bypass-list=<-loopback>', () => {
    const launcher = fs.readFileSync(path.join(DEPLOY_DIR, 'browser-launch.mjs'), 'utf8');
    expect(launcher).toContain('NEEKO_BROWSER_EGRESS_PROXY_URL');
    expect(launcher).toContain('--proxy-server=');
    expect(launcher).toContain('--proxy-bypass-list=<-loopback>');
  });

  it('inserts proxy switches before about:blank and strips pre-existing proxy flags', () => {
    const runtime = runBrowserLauncherArgs(
      [
        '--headless=new',
        '--no-sandbox',
        '--proxy-server=direct://',
        '--no-proxy-server',
        '--proxy-bypass-list=*',
        'about:blank',
        '--proxy-server',
        'http://stale-proxy:9',
        '--proxy-bypass-list',
        '<-stale>',
      ],
      {
        PROFILE_DIR: '/data/browser-profile',
        NEEKO_BROWSER_EGRESS_PROXY_URL: 'http://browser-egress-proxy:4199',
      },
    );
    expect(runtime.executable).toBe('/fake/chromium');
    const aboutIndex = runtime.args.indexOf('about:blank');
    const proxyServerIndex = runtime.args.indexOf(
      '--proxy-server=http://browser-egress-proxy:4199',
    );
    const bypassIndex = runtime.args.indexOf('--proxy-bypass-list=<-loopback>');
    expect(aboutIndex).toBeGreaterThanOrEqual(0);
    expect(proxyServerIndex).toBeGreaterThanOrEqual(0);
    expect(bypassIndex).toBeGreaterThanOrEqual(0);
    expect(proxyServerIndex).toBeLessThan(aboutIndex);
    expect(bypassIndex).toBeLessThan(aboutIndex);
    expect(runtime.args.indexOf('--user-data-dir=/data/browser-profile')).toBeLessThan(aboutIndex);

    expect(
      runtime.args.filter((arg) => arg === '--proxy-server' || arg.startsWith('--proxy-server=')),
    ).toEqual(['--proxy-server=http://browser-egress-proxy:4199']);
    expect(
      runtime.args.filter(
        (arg) => arg === '--proxy-bypass-list' || arg.startsWith('--proxy-bypass-list='),
      ),
    ).toEqual(['--proxy-bypass-list=<-loopback>']);
    expect(runtime.args).not.toContain('--no-proxy-server');
    expect(runtime.args).not.toContain('direct://');
    expect(runtime.args).not.toContain('http://stale-proxy:9');
    expect(runtime.args).not.toContain('<-stale>');
    expect(runtime.args).not.toContain('*');
  });

  it('appends proxy switches when no positional argument exists', () => {
    const runtime = runBrowserLauncherArgs(['--headless=new']);
    expect(runtime.args).toEqual([
      '--headless=new',
      '--proxy-server=http://browser-egress-proxy:4199',
      '--proxy-bypass-list=<-loopback>',
    ]);
  });

  it('runs a browser_net-only egress proxy sidecar with no published ports or control-plane secrets', () => {
    const compose = fs.readFileSync(path.join(DEPLOY_DIR, 'docker-compose.yml'), 'utf8');
    const proxyBlock = extractServiceBlock(compose, 'browser-egress-proxy');
    expect(proxyBlock).toContain('--browser-egress-proxy');
    expect(proxyBlock).toContain('NEEKO_BROWSER_EGRESS_PROXY_HOST: 0.0.0.0');
    expect(proxyBlock).toContain('NEEKO_BROWSER_EGRESS_PROXY_PORT: "4199"');
    expect(proxyBlock).not.toMatch(/^\s+ports:/m);
    expect(proxyBlock).not.toContain('NEEKO_MCP_HOST_AUTH_TOKEN');
    expect(proxyBlock).not.toContain('NEEKO_MCP_CALLBACK_SECRET');
    expect(proxyBlock).toContain('- browser_net');
    expect(proxyBlock).not.toContain('- coding_net');
    expect(proxyBlock).not.toContain('- control_net');

    const runtimeBlock = extractServiceBlock(compose, 'browser-runtime');
    expect(runtimeBlock).toContain('NEEKO_BROWSER_EGRESS_PROXY_URL');
    expect(runtimeBlock).toContain('browser-egress-proxy');
    expect(runtimeBlock).not.toMatch(/^\s+ports:/m);

    const loginBlock = extractServiceBlock(compose, 'browser-login');
    expect(loginBlock).toContain('NEEKO_BROWSER_EGRESS_PROXY_URL');
    expect(loginBlock).toContain('browser-egress-proxy');

    const envExample = fs.readFileSync(path.join(DEPLOY_DIR, '.env.example'), 'utf8');
    expect(envExample).toContain('NEEKO_BROWSER_EGRESS_PROXY_URL=http://browser-egress-proxy:4199');
  });

  it('wires the --browser-egress-proxy CLI mode in main.ts', () => {
    const main = fs.readFileSync(path.join(THIS_DIR, '../main.ts'), 'utf8');
    expect(main).toContain('--browser-egress-proxy');
    expect(main).toContain('startBrowserEgressProxyCli');
  });
});