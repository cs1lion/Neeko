import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { StreamableHttpMcpClient } from '../tools/mcp-client.js';
import type { LookupRecord } from '../tools/ssrf-guard.js';

/**
 * T1 / AUD-01 negative tests: MCP outbound connections must use the exact DNS
 * address that was validated (no second resolution / TOCTOU rebinding), for
 * JSON, SSE streaming and redirect paths, while operator allowlisted internal
 * hosts stay usable and TLS certificate verification stays enabled.
 */

// Self-signed test certificate for localhost / 127.0.0.1 (test fixture only).
const SELF_SIGNED_TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCxDHmhvw6HHrZg
IlFdJmzBZpFGl0sYHcknNKJmYZXjCGkTThR7cdb+6UBAHIflFmrGEuH8cNp6PAXJ
x4XQ6cDCwZ2MglI76y49TMCGMWeGyiA9lLx4+FFuKjmDYsfWtJvRwluuvU7DuF26
LFXjv33HCwq3CtrUVTjiusWR8c1XFm5rnZyCeTkiv3V+bXRTyiR+ibQLb6YNqVUr
fQeCHTAgiLaaZSG5er6YMLesWPTJwjZcX93eA1N/EAxiyIyFxRLaSHCEaLYdW5VX
ul+pSOJoD1TUkaI2ny5lrK0QF6xq0/Y1VOi0FDI8zir7qlOvgrMb6xb1RuGmpwIK
9ADZmJFVAgMBAAECggEAOLeA3X5phoKhtPE5dGhDTb9wSZdc8JhWIK+dWMPpMsY2
dv8704HX+Gg7c25QYGSKhvJ0n5x9eMvypL28kfzYCevhbyouctB3yx5jzHlWK1lj
86ZKrEwMNgjjzMGfuBm6kvs6yKMPcOaGbAYY67Ej91gDsjiRepTkeMmRUhwOhld5
/7MRpQR/84E34zo52xC25FSsTd5l9wunYTgyfj/RkPvb1Xr1NmueF2XmVw01b5XQ
M2+YE0CYLUqrOcqy7tliobJpTaLJtPV+MwWQ7WtkJmjR8YR5xSZ7vuw9iKBMAHB7
+Wp5oxRPRlR6sHlfQKNznhJiwoL4v8JbK4u+NOOZjwKBgQDkls0nxe1/QIHnXPwp
eh5fF+iO6xfgqEWD5EIcpqQE8z0LGV6WnNj9yUg+CvLJ3qEwZIZAHim27KlSSmwR
VNN9qyHOMLHfTe/GzegSgrpC0crebLymojBC9zPq9LcEgEF7Ku4T9M5ue6xF5Gbl
1C4j6ni9mchvOGUOip+5iU+NrwKBgQDGR36zCGzdQ30u3kW3oF9AEARc/0oZEEhh
9SpygBcUNNtIeZ7VefbaRkc0cCX0uFn9GB+EK0GDxXbShpGNKgBpFbPDfLO+a33W
3EDpKBbyoNiGpLjXoy89TpwdQylWeM4wH7qhowCMkG2DgWiWKa2hiDqetDyUZ9Ft
yWUN0aA2OwKBgQC1AMwWcF2s47F5OGHbnf0qo03czT8s/1F8LGRFN5as7MYrYb1K
WYxg+N8hcZ3qR0Uvgonjf37cf+1bYd7MonSND9NG57wQ7C+vJiBbd/RxMJoJIeUH
tWmtvPz5USkSgVRYaRf36WMEjR1OgpsP5cFbYzCUQY86slci+pWbXqUFtQKBgGh6
Ycuqw9pvZnYczzWr/qS+C96I8p10U/+x9NTyo7aVB3sQAt7P7oAjif+anJVv0pMn
c+vr8xChKzRRjj6JBEBbHCcE/Z13/I4L7vQsmLLuiEmiYHfX19uBIYfVzOFwtIzt
GyVyw6ZNsDccKGT/vysfomvf4w/8CIHGHkaCz93jAoGBAJ/YWg6yFYKijPRN7B26
AjX4dN641vr8to9J7L5MU85jPcfI2dwAGXvl7McWP4WEOXWobw3GgRZGb98mA+jr
37s4ZwVHVk5BDYOguMamw50TD2zGqDcyR696nFjTezCubd0HHfZEWrJzPbULZLq/
nDFk0E3S7MZ0jObiAWvmZc5I
-----END PRIVATE KEY-----
`;

const SELF_SIGNED_TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIC1DCCAbygAwIBAgIUYHh7Da/YplAoA2MgvhaXyg/2G/wwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyNDAyMjAxMFoXDTM2MTIy
MTAyMjAxMFowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAsQx5ob8Ohx62YCJRXSZswWaRRpdLGB3JJzSiZmGV4whp
E04Ue3HW/ulAQByH5RZqxhLh/HDaejwFyceF0OnAwsGdjIJSO+suPUzAhjFnhsog
PZS8ePhRbio5g2LH1rSb0cJbrr1Ow7hduixV4799xwsKtwra1FU44rrFkfHNVxZu
a52cgnk5Ir91fm10U8okfom0C2+mDalVK30Hgh0wIIi2mmUhuXq+mDC3rFj0ycI2
XF/d3gNTfxAMYsiMhcUS2khwhGi2HVuVV7pfqUjiaA9U1JGiNp8uZaytEBesatP2
NVTotBQyPM4q+6pTr4KzG+sW9UbhpqcCCvQA2ZiRVQIDAQABox4wHDAaBgNVHREE
EzARgglsb2NhbGhvc3SHBH8AAAEwDQYJKoZIhvcNAQELBQADggEBAFddQBCql/Z+
us4LvGQYy5mn8fdjJmrgJcuvC+//Z2gZ+ER4eSCwqUZWeWSyJIy725vmslOG+bUJ
inhcGKd2tTsn4Lm+OsxuDLcIg0Lhin5mqplO9ZKuflI5lRcJCoaquAmFtrbrdwMF
n6q8ZSIOTwaa/DKFImUG4OjIQr0bXC/cAnh70MFG0a0EBuCyukh70x9lyAJqbMnC
xBU93vuj9YKy/nlytSrn88j0BSLO9rKXvtwhW5X3M6JWCiYKQPALVcdKGtmSSr/8
4RkkQT43SkNNwrd6bLtwExK2mLkFuraNe7gjXmB2T6WQTA9A8wWnvk3sSWGYQ2Hg
zfc7+xB7WzU=
-----END CERTIFICATE-----
`;

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

interface RawMcpServerOptions {
  readonly sseResponses?: boolean;
  readonly sseGet?: boolean;
  readonly redirectTo?: string;
  readonly tls?: { readonly key: string; readonly cert: string };
}

interface RawMcpServer {
  readonly port: number;
  readonly requests: RecordedRequest[];
  readonly sseHits: () => number;
  close(): Promise<void>;
}

interface JsonRpcRequestShape {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: { readonly protocolVersion?: unknown };
}

/**
 * Minimal stateless MCP Streamable HTTP server. Supports JSON responses,
 * streamed text/event-stream responses, a long-lived GET SSE stream, redirects
 * and HTTPS with the self-signed fixture above.
 */
async function startRawMcpServer(options: RawMcpServerOptions = {}): Promise<RawMcpServer> {
  const requests: RecordedRequest[] = [];
  let sseHits = 0;

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (req.method === 'GET') {
      if (!options.sseGet) {
        res.writeHead(405, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      sseHits += 1;
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    requests.push({ method: req.method ?? '', url: req.url ?? '', body: bodyText });

    if (options.redirectTo) {
      res.writeHead(307, { location: options.redirectTo });
      res.end();
      return;
    }

    let msg: JsonRpcRequestShape;
    try {
      msg = JSON.parse(bodyText) as JsonRpcRequestShape;
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }

    // Notifications (e.g. notifications/initialized) have no id -> 202 Accepted.
    if (typeof msg.method !== 'string' || msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }

    let result: unknown;
    if (msg.method === 'initialize') {
      result = {
        protocolVersion:
          typeof msg.params?.protocolVersion === 'string'
            ? msg.params.protocolVersion
            : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'raw-mcp', version: '1.0.0' },
      };
    } else if (msg.method === 'tools/list') {
      result = {
        tools: [
          {
            name: 'ping',
            description: 'ping tool',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      };
    } else if (msg.method === 'tools/call') {
      result = { content: [{ type: 'text', text: 'pong' }] };
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method not found' },
        }),
      );
      return;
    }

    const payload = { jsonrpc: '2.0', id: msg.id, result };
    if (options.sseResponses) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      const event = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
      const cut = Math.floor(event.length / 2);
      res.write(event.slice(0, cut));
      setTimeout(() => {
        res.write(event.slice(cut));
        res.end();
      }, 10);
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  const server = options.tls
    ? https.createServer({ key: options.tls.key, cert: options.tls.cert }, handler)
    : http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as net.AddressInfo;

  return {
    port: address.port,
    requests,
    sseHits: () => sseHits,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timed out');
}

const openServers: RawMcpServer[] = [];
const openClients: StreamableHttpMcpClient[] = [];

afterEach(async () => {
  while (openClients.length > 0) {
    await openClients.pop()?.close();
  }
  while (openServers.length > 0) {
    await openServers.pop()?.close();
  }
});

describe('T1 / AUD-01 — MCP outbound DNS pinning', () => {
  it('rejects a JSON MCP request when the first lookup is public and a second lookup would be private', async () => {
    const server = await startRawMcpServer();
    openServers.push(server);

    let lookups = 0;
    const lookupAll = async (): Promise<readonly LookupRecord[]> => {
      lookups += 1;
      if (lookups === 1) {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      return [{ address: '127.0.0.1', family: 4 }];
    };

    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://localhost:${server.port}/mcp`,
      guardOptions: { lookupAll },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    await expect(client.listTools()).rejects.toThrow(/SSRF|private\/non-public/i);
    expect(server.requests).toHaveLength(0);
  });

  it('rejects an SSE stream connection when DNS would rebind to a private address after validation', async () => {
    const server = await startRawMcpServer({ sseResponses: true, sseGet: true });
    openServers.push(server);

    let lookups = 0;
    const lookupAll = async (): Promise<readonly LookupRecord[]> => {
      lookups += 1;
      if (lookups === 1) {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      return [{ address: '127.0.0.1', family: 4 }];
    };

    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://localhost:${server.port}/mcp`,
      guardOptions: { lookupAll },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    await expect(client.listTools()).rejects.toThrow(/SSRF|private\/non-public/i);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.requests).toHaveLength(0);
    expect(server.sseHits()).toBe(0);
  });

  it('keeps operator-allowlisted internal hostnames usable through the pinned lookup, including the SSE GET stream', async () => {
    const server = await startRawMcpServer({ sseGet: true });
    openServers.push(server);

    const allowedHost = 'neeko-mcp-box.invalid';
    let lookupCalls = 0;
    const lookupAll = async (): Promise<readonly LookupRecord[]> => {
      lookupCalls += 1;
      return [{ address: '127.0.0.1', family: 4 }];
    };

    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://${allowedHost}:${server.port}/mcp`,
      guardOptions: { allowedHosts: new Set([allowedHost]), lookupAll },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['ping']);

    const result = await client.callTool('ping', {});
    expect(result.content[0]?.text).toBe('pong');

    await waitFor(() => server.sseHits() > 0, 1_500);
    expect(server.sseHits()).toBeGreaterThanOrEqual(1);
    expect(lookupCalls).toBeGreaterThanOrEqual(1);
  });

  it('streams text/event-stream POST responses through the pinned connection for allowlisted literal IPs', async () => {
    const server = await startRawMcpServer({ sseResponses: true, sseGet: false });
    openServers.push(server);

    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://127.0.0.1:${server.port}/mcp`,
      guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['ping']);
    const result = await client.callTool('ping', {});
    expect(result.content[0]?.text).toBe('pong');
    expect(server.requests.length).toBeGreaterThanOrEqual(3);
  });

  it('rejects an allowlisted MCP origin redirecting to a non-allowlisted internal target', async () => {
    const target = await startRawMcpServer();
    openServers.push(target);
    const origin = await startRawMcpServer({
      redirectTo: `http://localhost:${target.port}/mcp`,
    });
    openServers.push(origin);

    const originHost = 'redirect-origin.invalid';
    const lookupAll = async (): Promise<readonly LookupRecord[]> => [
      { address: '127.0.0.1', family: 4 },
    ];

    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://${originHost}:${origin.port}/mcp`,
      guardOptions: { allowedHosts: new Set([originHost]), lookupAll },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    await expect(client.listTools()).rejects.toThrow(/redirect|SSRF|private/i);
    expect(origin.requests.length).toBeGreaterThanOrEqual(1);
    expect(target.requests).toHaveLength(0);
  });

  it('keeps TLS certificate verification enabled for pinned HTTPS connections', async () => {
    const server = await startRawMcpServer({
      tls: { key: SELF_SIGNED_TEST_KEY, cert: SELF_SIGNED_TEST_CERT },
    });
    openServers.push(server);

    const client = new StreamableHttpMcpClient({
      endpointUrl: `https://127.0.0.1:${server.port}/mcp`,
      guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
      requestTimeoutMs: 3_000,
      maxRetries: 0,
    });
    openClients.push(client);

    await expect(client.listTools()).rejects.toThrow(/self[- ]signed|certificate|TLS|CERT/i);
    expect(server.requests).toHaveLength(0);
  });
});