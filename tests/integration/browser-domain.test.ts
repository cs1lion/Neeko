import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodingRunnerContext } from '../../apps/mcp-host/src/index.js';
import { PlaywrightBrowserRunner, resolveCdpEndpoint } from '../../apps/mcp-host/src/browser-runner.js';
import type {
  BrowserContextLike,
  BrowserLike,
  ChromiumLike,
  PageLike,
  RouteLike,
} from '../../apps/mcp-host/src/playwright-shim.js';

/**
 * Browser-domain hardening tests (PR #45 P0-4 / P1-4 / P1-5).
 *
 * A fake chromium is injected through the runner's `loadChromium` seam, so the
 * REAL `PlaywrightBrowserRunner` + `runBrowserSteps` policy loop runs — only the
 * browser binary is simulated. Three regressions are pinned:
 *   1. CDP mode never closes the shared browser (it used to kill it);
 *   2. every request is checked, so a public URL cannot 302/fetch into the
 *      control plane or link-local metadata;
 *   3. `launchPersistentContext` returns a BrowserContext — the old
 *      `browser.contexts()` call threw for the whole local topology.
 */

class FakePage implements PageLike {
  public closed = false;
  public landedUrl = 'about:blank';
  public navigationTargets: string[] = [];

  public setDefaultTimeout(): void {}

  public async goto(url: string): Promise<void> {
    this.navigationTargets.push(url);
    if (this.landedUrl === 'about:blank') this.landedUrl = url;
  }

  public url(): string {
    return this.landedUrl;
  }

  public async evaluate(): Promise<unknown> {
    return 'hello from page';
  }

  public async screenshot(opts: { path: string }): Promise<void> {
    fs.writeFileSync(opts.path, 'png');
  }

  public async $(): Promise<unknown> {
    return null;
  }

  public async fill(): Promise<void> {}

  public async click(): Promise<void> {}

  public async close(): Promise<void> {
    this.closed = true;
  }
}

interface RegisteredRoute {
  readonly pattern: string;
  readonly handler: (route: RouteLike) => void;
}

interface FakeWebSocketRouteHandle {
  readonly urlValue: string;
  connected: boolean;
  closed: boolean;
  url(): string;
  connectToServer(): void;
  close(options?: { code?: number; reason?: string }): Promise<void>;
}

function fakeWebSocket(url: string): FakeWebSocketRouteHandle {
  return {
    urlValue: url,
    connected: false,
    closed: false,
    url: () => url,
    connectToServer() {
      this.connected = true;
    },
    async close() {
      this.closed = true;
    },
  };
}

interface RegisteredWebSocketRoute {
  readonly pattern: string | RegExp | ((url: URL) => boolean);
  readonly handler: (ws: FakeWebSocketRouteHandle) => Promise<void> | void;
}

class FakeContext implements BrowserContextLike {
  public readonly routes: RegisteredRoute[] = [];
  public readonly wsRoutes: RegisteredWebSocketRoute[] = [];
  public readonly page = new FakePage();
  public closeCalls = 0;

  public async newPage(): Promise<PageLike> {
    return this.page;
  }

  public async route(pattern: string, handler: (route: RouteLike) => void): Promise<void> {
    this.routes.push({ pattern, handler });
  }

  public async routeWebSocket(
    pattern: string | RegExp | ((url: URL) => boolean),
    handler: (ws: FakeWebSocketRouteHandle) => Promise<void> | void,
  ): Promise<void> {
    this.wsRoutes.push({ pattern, handler });
  }

  public async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

class FakeBrowser implements BrowserLike {
  public closeCalls = 0;
  constructor(private readonly context: FakeContext) {}

  public contexts(): BrowserContextLike[] {
    return [this.context];
  }

  public async newContext(): Promise<BrowserContextLike> {
    return this.context;
  }

  public async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

function makeCtx(dir: string, args: Record<string, unknown>): CodingRunnerContext {
  return {
    jobId: 'job_browser_1',
    requestId: 'req_browser_1',
    workspaceDir: dir,
    logFilePath: path.join(dir, 'browser.log'),
    arguments: args,
    signal: new AbortController().signal,
    emitProgress: async () => undefined,
    requestApproval: async () => ({ decision: 'approved' as const }),
  };
}

function fakeRoute(url: string): {
  route: RouteLike;
  continueCalls: () => number;
  abortCalls: () => number;
} {
  let continues = 0;
  let aborts = 0;
  return {
    route: {
      request: () => ({ url: () => url }),
      continue: async () => {
        continues += 1;
      },
      abort: async () => {
        aborts += 1;
      },
    },
    continueCalls: () => continues,
    abortCalls: () => aborts,
  };
}

const flushMicrotasks = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const mockPublicDnsLookup = async (hostname: string) => {
  if (hostname === 'rebind.example.com') {
    return [{ address: '127.0.0.1', family: 4 }];
  }
  return [{ address: '93.184.216.34', family: 4 }];
};

describe('browser domain hardening', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('CDP mode never closes the shared browser, and every request is policy-checked', async () => {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-browser-'));
    cleanups.push(() => fsPromises.rm(dir, { recursive: true, force: true }));

    const context = new FakeContext();
    const browser = new FakeBrowser(context);
    const chromium: ChromiumLike = {
      launchPersistentContext: async () => context,
      connectOverCDP: async () => browser,
    };

    const runner = new PlaywrightBrowserRunner({
      profileDir: path.join(dir, 'profile'),
      cdpUrl: 'http://127.0.0.1:9222',
      loadChromium: async () => chromium,
      lookupAll: mockPublicDnsLookup,
    });

    const result = await runner.run(
      makeCtx(dir, {
        steps: [
          { action: 'navigate', url: 'https://example.com/' },
          { action: 'extract_text' },
        ],
      }),
    );

    expect(result.summary).toContain('example.com');
    expect(browser.closeCalls).toBe(0);
    expect(context.page.closed).toBe(true);
    expect(context.routes.map((r) => r.pattern)).toEqual(['**/*']);

    // Injected fetch / 302 into the control plane must be aborted...
    const guard = context.routes[0]!.handler;
    const internal = fakeRoute('http://127.0.0.1:4200/mcp');
    guard(internal.route);
    await flushMicrotasks();
    expect(internal.abortCalls()).toBe(1);
    expect(internal.continueCalls()).toBe(0);

    const metadata = fakeRoute('http://169.254.169.254/latest/meta-data/');
    guard(metadata.route);
    await flushMicrotasks();
    expect(metadata.abortCalls()).toBe(1);

    const dnsRebind = fakeRoute('https://rebind.example.com/admin');
    guard(dnsRebind.route);
    await flushMicrotasks();
    expect(dnsRebind.abortCalls()).toBe(1);
    expect(dnsRebind.continueCalls()).toBe(0);

    // ...while normal subresources and page-internal schemes still load.
    const cdn = fakeRoute('https://cdn.example.com/app.js');
    guard(cdn.route);
    await flushMicrotasks();
    expect(cdn.continueCalls()).toBe(1);

    const blank = fakeRoute('about:blank');
    guard(blank.route);
    await flushMicrotasks();
    expect(blank.continueCalls()).toBe(1);

    // Page-internal WebSockets get the same policy: intranet/loopback blocked,
    // public wss allowed through to the real server connection.
    expect(context.wsRoutes).toHaveLength(1);
    const wsGuard = context.wsRoutes[0]!.handler;
    const internalWs = fakeWebSocket('ws://127.0.0.1:4200/mcp');
    await wsGuard(internalWs);
    expect(internalWs.connected).toBe(false);
    expect(internalWs.closed).toBe(true);

    const publicWs = fakeWebSocket('wss://example.com/socket');
    await wsGuard(publicWs);
    expect(publicWs.connected).toBe(true);
    expect(publicWs.closed).toBe(false);
  });

  it('rejects a public URL that redirects into a link-local/metadata address', async () => {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-browser-'));
    cleanups.push(() => fsPromises.rm(dir, { recursive: true, force: true }));

    const context = new FakeContext();
    context.page.landedUrl = 'http://169.254.169.254/latest/meta-data/iam/';
    context.page.goto = async (url: string) => {
      context.page.navigationTargets.push(url);
    };
    const chromium: ChromiumLike = {
      launchPersistentContext: async () => context,
      connectOverCDP: async () => new FakeBrowser(context),
    };

    const runner = new PlaywrightBrowserRunner({
      profileDir: path.join(dir, 'profile'),
      cdpUrl: 'http://127.0.0.1:9222',
      loadChromium: async () => chromium,
      lookupAll: mockPublicDnsLookup,
    });

    await expect(
      runner.run(makeCtx(dir, { steps: [{ action: 'navigate', url: 'https://example.com/' }] })),
    ).rejects.toThrow(/private|local/i);
  });

  it('local topology uses the persistent BrowserContext directly (no contexts() call)', async () => {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-browser-'));
    cleanups.push(() => fsPromises.rm(dir, { recursive: true, force: true }));

    const context = new FakeContext();
    let launchedWith = '';
    const chromium: ChromiumLike = {
      launchPersistentContext: async (profileDir: string) => {
        launchedWith = profileDir;
        return context;
      },
      connectOverCDP: async () => {
        throw new Error('local mode must not dial CDP');
      },
    };

    const runner = new PlaywrightBrowserRunner({
      profileDir: path.join(dir, 'profile'),
      loadChromium: async () => chromium,
      lookupAll: mockPublicDnsLookup,
    });

    await runner.run(
      makeCtx(dir, { steps: [{ action: 'navigate', url: 'https://example.com/' }] }),
    );

    expect(launchedWith).toBe(path.join(dir, 'profile'));
    // We own the persistent context, so exactly one close is correct here.
    expect(context.closeCalls).toBe(1);
    expect(context.page.closed).toBe(true);
    expect(context.routes).toHaveLength(1);
    expect(context.wsRoutes).toHaveLength(1);
  });
});

describe('resolveCdpEndpoint (Chromium ≥136 Host-header rule)', () => {
  it('keeps IPv4 literals byte-for-byte', async () => {
    await expect(resolveCdpEndpoint('http://172.19.0.2:9222')).resolves.toBe(
      'http://172.19.0.2:9222',
    );
  });

  it('rewrites a DNS name to its IPv4 so /json/version is not rejected', async () => {
    const resolved = await resolveCdpEndpoint('http://localhost:9222');
    expect(resolved).toMatch(/^http:\/\/127\.0\.0\.1:9222\/?$/);
  });

  it('passes unparseable input through instead of masking the real error', async () => {
    await expect(resolveCdpEndpoint('not-a-url')).resolves.toBe('not-a-url');
  });
});
