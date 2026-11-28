/**
 * Structural type shim + lazy loader for the OPTIONAL `playwright` peer
 * dependency (Phase 5, issue #43).
 *
 * `playwright` is intentionally NOT in apps/mcp-host dependencies: coding-only
 * deployments and CI must not download a browser. The browser-runtime image
 * installs it, and PlaywrightBrowserRunner loads it lazily through this shim,
 * typing only the surface the runner actually touches.
 */

export interface PageLike {
  setDefaultTimeout(ms: number): void;
  goto(url: string, opts?: { waitUntil?: 'load' | 'domcontentloaded' }): Promise<void>;
  url(): string;
  evaluate(expression: string): Promise<unknown>;
  screenshot(opts: { path: string }): Promise<void>;
  $(selector: string): Promise<unknown>;
  fill(selector: string, text: string): Promise<void>;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  close(): Promise<void>;
}

export interface BrowserContextLike {
  newPage(): Promise<PageLike>;
}

export interface BrowserLike {
  contexts(): BrowserContextLike[];
  newContext(): Promise<BrowserContextLike>;
  close(): Promise<void>;
}

export interface ChromiumLike {
  launchPersistentContext(
    profileDir: string,
    options: { headless?: boolean; [key: string]: unknown },
  ): Promise<BrowserLike>;
  connectOverCDP(endpointUrl: string): Promise<BrowserLike>;
}

/**
 * Import the optional package dynamically (string indirection keeps
 * typechecking possible without it installed). Throws a caller-friendly error
 * when absent.
 */
export async function loadChromium(): Promise<ChromiumLike> {
  const specifier = 'playwright';
  let mod: unknown;
  try {
    mod = await import(specifier);
  } catch {
    throw new Error(
      'browser domain requires the optional `playwright` package (present in the browser-runtime image; for local runs: pnpm --filter @neeko/mcp-host add -D playwright && npx playwright install chromium)',
    );
  }
  const chromium = (mod as { chromium?: ChromiumLike }).chromium;
  if (!chromium) {
    throw new Error('playwright module loaded but exports no chromium');
  }
  return chromium;
}
