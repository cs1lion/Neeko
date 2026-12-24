import { describe, expect, it } from 'vitest';
import {
  assertBrowserUrlSafe,
  assertBrowserWebSocketUrlSafe,
  assertBrowserWebSocketUrlSafeWithDns,
  type BrowserDnsLookupRecord,
} from '../browser-policy.js';

describe('assertBrowserWebSocketUrlSafe (same address rules as HTTP navigation)', () => {
  it('accepts public ws/wss URLs and returns the original scheme', () => {
    expect(assertBrowserWebSocketUrlSafe('wss://x.com/stream').protocol).toBe('wss:');
    expect(assertBrowserWebSocketUrlSafe('ws://example.com/socket').hostname).toBe('example.com');
  });

  it('rejects non-ws/wss schemes and embedded credentials', () => {
    expect(() => assertBrowserWebSocketUrlSafe('http://x.com/ws')).toThrow(/scheme/i);
    expect(() => assertBrowserWebSocketUrlSafe('https://x.com/ws')).toThrow(/scheme/i);
    expect(() => assertBrowserWebSocketUrlSafe('file:///etc/passwd')).toThrow(/scheme/i);
    expect(() => assertBrowserWebSocketUrlSafe('wss://user:pass@x.com/ws')).toThrow(/credentials/i);
    expect(() => assertBrowserWebSocketUrlSafe('not a url')).toThrow(/parseable/i);
  });

  it('rejects loopback, RFC1918, CGNAT, link-local, metadata and IPv6-local hosts', () => {
    expect(() => assertBrowserWebSocketUrlSafe('ws://127.0.0.1:4200/mcp')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://localhost:4200/mcp')).toThrow(/local host/i);
    expect(() => assertBrowserWebSocketUrlSafe('ws://10.1.2.3/ws')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://172.16.0.9/ws')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://192.168.1.1/ws')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://100.64.0.1/ws')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('wss://169.254.169.254/latest/meta-data')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://[::1]:4200/ws')).toThrow(
      /private\/non-public IPv6/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('ws://[fd00::1234]/ws')).toThrow(
      /private\/non-public IPv6/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('wss://metadata.google.internal/ws')).toThrow(
      /local host/i,
    );
  });

  it('rejects account-security paths and enforces the optional domain allowlist', () => {
    expect(() => assertBrowserWebSocketUrlSafe('wss://x.com/settings/password')).toThrow(
      /account-security path/i,
    );
    expect(() => assertBrowserWebSocketUrlSafe('wss://x.com/logout')).toThrow(
      /account-security path/i,
    );

    const allowedDomains = new Set(['x.com', 'bilibili.com']);
    expect(
      assertBrowserWebSocketUrlSafe('wss://api.x.com/socket', { allowedDomains }).hostname,
    ).toBe('api.x.com');
    expect(() =>
      assertBrowserWebSocketUrlSafe('wss://evil-x.com/socket', { allowedDomains }),
    ).toThrow(/not in NEEKO_BROWSER_ALLOWED_DOMAINS/i);
    expect(() =>
      assertBrowserWebSocketUrlSafe('wss://x.com.evil.net/socket', { allowedDomains }),
    ).toThrow(/not in NEEKO_BROWSER_ALLOWED_DOMAINS/i);
  });
});

describe('assertBrowserWebSocketUrlSafeWithDns', () => {
  const publicLookup = async (): Promise<readonly BrowserDnsLookupRecord[]> => [
    { address: '93.184.216.34', family: 4 },
  ];

  it('accepts a wss host that resolves only to public addresses', async () => {
    const url = await assertBrowserWebSocketUrlSafeWithDns('wss://x.com/socket', {
      lookupAll: publicLookup,
    });
    expect(url.protocol).toBe('wss:');
  });

  it('rejects a host resolving to loopback/RFC1918/link-local (including mixed answers)', async () => {
    for (const address of ['127.0.0.1', '10.0.0.7', '172.16.5.4', '169.254.169.254', '::1']) {
      await expect(
        assertBrowserWebSocketUrlSafeWithDns('wss://rebind.example/socket', {
          lookupAll: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
        }),
      ).rejects.toThrow(/private\/non-public IP/i);
    }
    await expect(
      assertBrowserWebSocketUrlSafeWithDns('wss://rebind.example/socket', {
        lookupAll: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.7', family: 4 },
        ],
      }),
    ).rejects.toThrow(/private\/non-public IP/i);
  });

  it('rejects empty DNS answers and IP literals without calling the resolver', async () => {
    await expect(
      assertBrowserWebSocketUrlSafeWithDns('wss://empty.example/socket', {
        lookupAll: async () => [],
      }),
    ).rejects.toThrow(/no addresses/i);

    let called = false;
    await expect(
      assertBrowserWebSocketUrlSafeWithDns('ws://127.0.0.1:4200/mcp', {
        lookupAll: async () => {
          called = true;
          return [{ address: '93.184.216.34', family: 4 }];
        },
      }),
    ).rejects.toThrow(/private\/non-public IP/i);
    expect(called).toBe(false);
  });

  it('does not alter the HTTP guard behaviour', () => {
    expect(assertBrowserUrlSafe('https://x.com/neeko').hostname).toBe('x.com');
    expect(() => assertBrowserUrlSafe('ws://x.com/socket')).toThrow(/scheme/i);
  });
});