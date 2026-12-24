/**
 * Structural type shim + lazy loader for Playwright (Phase 5, issue #43).
 *
 * `playwright-core` is the declared dependency of `apps/mcp-host`: the browser
 * domain always drives a REMOTE Chromium over CDP, so the ~300MB browser bundle
 * is never needed here. `playwright` (full package) is still accepted as a
 * fallback for developer machines that installed it locally.
 *
 * The shim only types the surface the runner actually touches.
 */

export interface RouteLike {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

export interface PageLike {
  setDefaultTimeout(ms: number): void;
  goto(url: string, opts?: { waitUntil?: 'load' | 'domcontentloaded' }): Promise<unknown>;
  url(): string;
  evaluate(expression: string): Promise<unknown>;
  screenshot(opts: { path: string }): Promise<void>;
  $(selector: string): Promise<unknown>;
  fill(selector: string, text: string): Promise<void>;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  close(): Promise<void>;
}

export interface WebSocketRouteLike {
  url(): string;
  connectToServer(): unknown;
  close(options?: { code?: number; reason?: string }): Promise<void>;
}

export interface BrowserContextLike {
  newPage(): Promise<PageLike>;
  /** Registers an interception handler; used for per-request SSRF enforcement. */
  route(url: string, handler: (route: RouteLike) => void): Promise<void>;
  /** Registers a WebSocket interception handler (Playwright >= 1.48). */
  routeWebSocket(
    url: string | RegExp | ((url: URL) => boolean),
    handler: (ws: WebSocketRouteLike) => Promise<void> | void,
  ): Promise<void>;
  close(): Promise<void>;
}

export interface BrowserLike {
  contexts(): BrowserContextLike[];
  newContext(): Promise<BrowserContextLike>;
  close(): Promise<void>;
}

export interface ChromiumLike {
  /** Persistent-context topology returns a BrowserContext, NOT a Browser. */
  launchPersistentContext(
    profileDir: string,
    options: { headless?: boolean; [key: string]: unknown },
  ): Promise<BrowserContextLike>;
  connectOverCDP(endpointUrl: string): Promise<BrowserLike>;
}

/**
 * Import the package dynamically (string indirection keeps typechecking
 * possible without it installed). Throws a caller-friendly error when absent.
 */
export async function loadChromium(): Promise<ChromiumLike> {
  const errors: string[] = [];
  for (const specifier of ['playwright-core', 'playwright']) {
    try {
      const mod = (await import(specifier)) as { chromium?: ChromiumLike };
      if (mod.chromium) return mod.chromium;
      errors.push(`${specifier}: no chromium export`);
    } catch (err) {
      errors.push(`${specifier}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(
    `browser domain requires playwright-core in apps/mcp-host (pnpm --filter @neeko/mcp-host add playwright-core). Tried: ${errors.join(' | ')}`,
  );
}
