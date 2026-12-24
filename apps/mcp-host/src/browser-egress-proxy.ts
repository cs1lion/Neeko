import http from 'node:http';
import net from 'node:net';
import {
  assertBrowserUrlSafe,
  effectiveBrowserUrlPort,
  resolveBrowserUrlPinned,
  type BrowserDnsLookupAllFn,
  type BrowserPinnedTarget,
} from './browser-policy.js';

/**
 * Browser egress proxy (T5 step 2, owner-approved Plan A).
 *
 * Chromium in `browser-runtime` (and local persistent-context runs) routes its
 * HTTP/HTTPS/WebSocket egress through this proxy. Every connection is checked
 * with the same `browser-policy.ts` rules, DNS is resolved exactly once, and
 * the upstream socket is dialed to the validated IP literal so a DNS rebinding
 * between check and connect cannot redirect traffic to an internal address.
 *
 * Node standard library only — no third-party proxy dependencies.
 */

export const DEFAULT_BROWSER_EGRESS_PORTS: ReadonlySet<number> = new Set([80, 443]);

/** Internal/service hosts that the browser egress proxy must never forward to. */
const BLOCKED_BROWSER_EGRESS_HOSTS: ReadonlySet<string> = new Set([
  'mcp-host',
  'browser-runtime',
  'coding-sandbox',
  'browser-egress-proxy',
]);

const DEFAULT_LISTEN_HOST = '127.0.0.1';
const DEFAULT_LISTEN_PORT = 4199;
const CONNECT_TIMEOUT_MS = 15_000;

export interface BrowserEgressDialTarget {
  readonly host: string;
  readonly address: string;
  readonly family: 4 | 6;
  readonly port: number;
}

export interface BrowserEgressProxyOptions {
  readonly listenHost?: string;
  readonly listenPort?: number;
  /** Defaults to `{80, 443}`; tests may inject a stub port explicitly. */
  readonly allowedPorts?: ReadonlySet<number>;
  readonly allowedDomains?: ReadonlySet<string>;
  readonly lookupAll?: BrowserDnsLookupAllFn;
  /** Test seam: defaults to `net.connect({ host: address, port, family })`. */
  readonly dial?: (target: BrowserEgressDialTarget) => net.Socket;
}

export interface BrowserEgressProxyServer {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export interface BrowserEgressProxyEnvConfig {
  readonly listenHost: string;
  readonly listenPort: number;
  readonly allowedDomains?: ReadonlySet<string>;
}

class BrowserEgressProxyError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'BrowserEgressProxyError';
  }
}

function normalizeProxyHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function parseAbsoluteTarget(rawUrl: string, allowedProtocols: readonly string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BrowserEgressProxyError(400, 'Proxy request target must be an absolute URL');
  }
  if (parsed.username || parsed.password) {
    throw new BrowserEgressProxyError(403, 'Proxy target must not embed credentials');
  }
  if (!allowedProtocols.includes(parsed.protocol)) {
    if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
      throw new BrowserEgressProxyError(
        400,
        `Proxy target scheme ${parsed.protocol} must use CONNECT`,
      );
    }
    throw new BrowserEgressProxyError(
      400,
      `Proxy target scheme is not allowed: ${parsed.protocol}`,
    );
  }
  if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  return parsed;
}

function parseConnectTarget(authority: string): URL {
  const trimmed = authority.trim();
  if (!trimmed || /[\s/?#@]/.test(trimmed)) {
    throw new BrowserEgressProxyError(400, 'Invalid CONNECT target');
  }
  let parsed: URL;
  try {
    parsed = new URL(`https://${trimmed}/`);
  } catch {
    throw new BrowserEgressProxyError(400, 'Invalid CONNECT target');
  }
  if (
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new BrowserEgressProxyError(400, 'Invalid CONNECT target');
  }
  return parsed;
}

function sendHttpError(res: http.ServerResponse, status: number, message: string): void {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    connection: 'close',
  });
  res.end(message);
}

function writeSocketHttpError(socket: net.Socket, status: number, message: string): void {
  if (socket.destroyed) return;
  const reason =
    status === 400 ? 'Bad Request' : status === 403 ? 'Forbidden' : status === 502 ? 'Bad Gateway' : 'Error';
  const body = `${message}\n`;
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function waitForSocketConnect(
  socket: net.Socket,
  onConnected: () => void,
  onError: (err: Error) => void,
): void {
  let settled = false;
  const cleanup = (): void => {
    socket.off('connect', connected);
    socket.off('error', errored);
  };
  const connected = (): void => {
    if (settled) return;
    settled = true;
    cleanup();
    onConnected();
  };
  const errored = (err: Error): void => {
    if (settled) return;
    settled = true;
    cleanup();
    onError(err);
  };
  if (socket.destroyed) {
    errored(new Error('upstream socket was destroyed before connect'));
    return;
  }
  if (socket.connecting) {
    socket.once('connect', connected);
    socket.once('error', errored);
  } else {
    connected();
  }
}

function defaultDial(target: BrowserEgressDialTarget): net.Socket {
  return net.connect({ host: target.address, port: target.port, family: target.family });
}

type PinnedCreateConnection = (
  options: unknown,
  callback?: (err: Error | null, socket: net.Socket) => void,
) => net.Socket;

function forwardHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  target: BrowserPinnedTarget,
  dialTarget: (target: BrowserPinnedTarget) => net.Socket,
  onError: (err: Error) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const agent = new http.Agent({ keepAlive: false });
    (agent as unknown as { createConnection: PinnedCreateConnection }).createConnection = () =>
      dialTarget(target);

    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = name.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'proxy-connection' ||
        lower === 'proxy-authorization' ||
        lower === 'connection' ||
        lower === 'keep-alive' ||
        lower === 'upgrade' ||
        lower === 'te' ||
        lower === 'trailer' ||
        lower === 'transfer-encoding'
      ) {
        continue;
      }
      headers[lower] = value;
    }
    headers.host = target.url.host;
    headers.connection = 'close';

    let settled = false;
    const finish = (after?: () => void): void => {
      if (settled) return;
      settled = true;
      agent.destroy();
      after?.();
      resolve();
    };

    let upstreamReq: http.ClientRequest;
    try {
      upstreamReq = http.request(
        {
          host: target.address,
          family: target.family,
          port: target.port,
          method: req.method,
          path: `${target.url.pathname}${target.url.search}`,
          headers,
          agent,
          setHost: false,
        },
        (upstreamRes) => {
          if (res.destroyed) {
            upstreamRes.resume();
            finish();
            return;
          }
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.on('error', () => {
            res.destroy();
            finish();
          });
          upstreamRes.on('end', () => finish());
          upstreamRes.pipe(res);
        },
      );
    } catch (err) {
      finish(() => onError(err instanceof Error ? err : new Error(String(err))));
      return;
    }

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        finish(() => onError(err));
      } else {
        res.destroy();
        finish();
      }
    });
    res.on('close', () => {
      if (!res.writableEnded) upstreamReq.destroy();
      finish();
    });
    req.on('aborted', () => upstreamReq.destroy());
    req.pipe(upstreamReq);
  });
}

export async function startBrowserEgressProxy(
  options: BrowserEgressProxyOptions = {},
): Promise<BrowserEgressProxyServer> {
  const allowedPorts = options.allowedPorts ?? DEFAULT_BROWSER_EGRESS_PORTS;
  const allowedDomains = options.allowedDomains;
  const lookupAll = options.lookupAll;
  const dialFn = options.dial ?? defaultDial;

  const openSockets = new Set<net.Socket>();
  const trackSocket = (socket: net.Socket): void => {
    openSockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => openSockets.delete(socket));
  };

  const resolveTarget = async (url: URL): Promise<BrowserPinnedTarget> => {
    const host = normalizeProxyHost(url.hostname);
    if (BLOCKED_BROWSER_EGRESS_HOSTS.has(host)) {
      throw new BrowserEgressProxyError(
        403,
        `Browser egress proxy blocked internal service host: ${host}`,
      );
    }
    try {
      assertBrowserUrlSafe(
        url.toString(),
        allowedDomains ? { allowedDomains } : {},
      );
    } catch (err) {
      throw new BrowserEgressProxyError(
        403,
        err instanceof Error ? err.message : String(err),
      );
    }
    let port: number;
    try {
      port = effectiveBrowserUrlPort(url);
    } catch (err) {
      throw new BrowserEgressProxyError(
        400,
        err instanceof Error ? err.message : String(err),
      );
    }
    if (!allowedPorts.has(port)) {
      throw new BrowserEgressProxyError(403, `Browser egress proxy blocked port: ${port}`);
    }
    try {
      return await resolveBrowserUrlPinned(url.toString(), {
        ...(allowedDomains ? { allowedDomains } : {}),
        ...(lookupAll ? { lookupAll } : {}),
      });
    } catch (err) {
      throw new BrowserEgressProxyError(
        403,
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  const dialTarget = (target: BrowserPinnedTarget): net.Socket => {
    const socket = dialFn({
      host: target.host,
      address: target.address,
      family: target.family,
      port: target.port,
    });
    trackSocket(socket);
    return socket;
  };

  const handleHttpRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    try {
      const rawUrl = req.url ?? '';
      if (rawUrl === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(req.method === 'HEAD' ? undefined : 'ok');
        return;
      }
      const targetUrl = parseAbsoluteTarget(rawUrl, ['http:']);
      const target = await resolveTarget(targetUrl);
      await forwardHttpRequest(req, res, target, dialTarget, (err) => {
        sendHttpError(res, 502, `Upstream request failed: ${err.message}`);
      });
    } catch (err) {
      const proxyErr =
        err instanceof BrowserEgressProxyError
          ? err
          : new BrowserEgressProxyError(502, err instanceof Error ? err.message : String(err));
      sendHttpError(res, proxyErr.statusCode, proxyErr.message);
    }
  };

  const handleConnect = async (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> => {
    clientSocket.on('error', () => undefined);
    let upstreamSocket: net.Socket | null = null;
    try {
      const targetUrl = parseConnectTarget(req.url ?? '');
      const target = await resolveTarget(targetUrl);
      const upstream = dialTarget(target);
      upstreamSocket = upstream;
      const timeout = setTimeout(() => {
        upstream.destroy(new Error('connect timeout'));
      }, CONNECT_TIMEOUT_MS);
      waitForSocketConnect(
        upstream,
        () => {
          clearTimeout(timeout);
          if (clientSocket.destroyed) {
            upstream.destroy();
            return;
          }
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length > 0) upstream.write(head);
          upstream.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => upstream.destroy());
          upstream.on('close', () => {
            if (!clientSocket.destroyed) clientSocket.destroy();
          });
          clientSocket.on('close', () => {
            if (!upstream.destroyed) upstream.destroy();
          });
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        },
        (err) => {
          clearTimeout(timeout);
          writeSocketHttpError(clientSocket, 502, `Upstream CONNECT failed: ${err.message}`);
          upstream.destroy();
        },
      );
    } catch (err) {
      const proxyErr =
        err instanceof BrowserEgressProxyError
          ? err
          : new BrowserEgressProxyError(502, err instanceof Error ? err.message : String(err));
      writeSocketHttpError(clientSocket, proxyErr.statusCode, proxyErr.message);
      upstreamSocket?.destroy();
    }
  };

  const handleUpgrade = async (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> => {
    clientSocket.on('error', () => undefined);
    let upstreamSocket: net.Socket | null = null;
    try {
      const targetUrl = parseAbsoluteTarget(req.url ?? '', ['http:', 'ws:']);
      const target = await resolveTarget(targetUrl);
      const upstream = dialTarget(target);
      upstreamSocket = upstream;
      const timeout = setTimeout(() => {
        upstream.destroy(new Error('connect timeout'));
      }, CONNECT_TIMEOUT_MS);
      waitForSocketConnect(
        upstream,
        () => {
          clearTimeout(timeout);
          if (clientSocket.destroyed) {
            upstream.destroy();
            return;
          }
          const lines = [
            `${req.method ?? 'GET'} ${target.url.pathname}${target.url.search} HTTP/1.1`,
          ];
          for (let i = 0; i < req.rawHeaders.length; i += 2) {
            const name = req.rawHeaders[i];
            const value = req.rawHeaders[i + 1];
            if (name === undefined || value === undefined) continue;
            const lower = name.toLowerCase();
            if (
              lower === 'host' ||
              lower === 'proxy-connection' ||
              lower === 'proxy-authorization'
            ) {
              continue;
            }
            lines.push(`${name}: ${value}`);
          }
          lines.push(`Host: ${target.url.host}`);
          upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
          if (head.length > 0) upstream.write(head);
          upstream.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => upstream.destroy());
          upstream.on('close', () => {
            if (!clientSocket.destroyed) clientSocket.destroy();
          });
          clientSocket.on('close', () => {
            if (!upstream.destroyed) upstream.destroy();
          });
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        },
        (err) => {
          clearTimeout(timeout);
          writeSocketHttpError(clientSocket, 502, `Upstream WebSocket failed: ${err.message}`);
          upstream.destroy();
        },
      );
    } catch (err) {
      const proxyErr =
        err instanceof BrowserEgressProxyError
          ? err
          : new BrowserEgressProxyError(502, err instanceof Error ? err.message : String(err));
      writeSocketHttpError(clientSocket, proxyErr.statusCode, proxyErr.message);
      upstreamSocket?.destroy();
    }
  };

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res);
  });
  server.on('connection', (socket) => {
    trackSocket(socket);
  });
  server.on('connect', (req, clientSocket, head) => {
    const socket = clientSocket as net.Socket;
    trackSocket(socket);
    void handleConnect(req, socket, head);
  });
  server.on('upgrade', (req, clientSocket, head) => {
    const socket = clientSocket as net.Socket;
    trackSocket(socket);
    void handleUpgrade(req, socket, head);
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    }
  });

  const listenHost = options.listenHost ?? DEFAULT_LISTEN_HOST;
  const listenPort = options.listenPort ?? 0;
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(listenPort, listenHost, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Browser egress proxy did not bind a TCP port');
  }
  const host = address.address;
  const port = address.port;
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const socket of openSockets) socket.destroy();
    openSockets.clear();
    await new Promise<void>((resolve) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 1_000);
      timer.unref();
      server.close(finish);
      server.closeAllConnections();
    });
  };

  return { host, port, url, close };
}

export function parseBrowserEgressProxyEnv(
  env: NodeJS.ProcessEnv = process.env,
): BrowserEgressProxyEnvConfig {
  const rawHost = env.NEEKO_BROWSER_EGRESS_PROXY_HOST?.trim();
  const listenHost = rawHost && rawHost.length > 0 ? rawHost : DEFAULT_LISTEN_HOST;
  const rawPort = env.NEEKO_BROWSER_EGRESS_PROXY_PORT?.trim();
  let listenPort = DEFAULT_LISTEN_PORT;
  if (rawPort && rawPort.length > 0) {
    const parsed = Number(rawPort);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`Invalid NEEKO_BROWSER_EGRESS_PROXY_PORT: ${rawPort}`);
    }
    listenPort = parsed;
  }
  const rawDomains = env.NEEKO_BROWSER_ALLOWED_DOMAINS?.trim();
  const domains = rawDomains
    ? rawDomains
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : [];
  return {
    listenHost,
    listenPort,
    ...(domains.length > 0 ? { allowedDomains: new Set(domains) } : {}),
  };
}

export async function startBrowserEgressProxyCli(
  env: NodeJS.ProcessEnv = process.env,
): Promise<BrowserEgressProxyServer> {
  const config = parseBrowserEgressProxyEnv(env);
  const proxy = await startBrowserEgressProxy({
    listenHost: config.listenHost,
    listenPort: config.listenPort,
    ...(config.allowedDomains ? { allowedDomains: config.allowedDomains } : {}),
  });
  console.log(`[browser-egress-proxy] listening on ${proxy.url}`);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[browser-egress-proxy] received ${signal}, closing...`);
    void proxy.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  return proxy;
}