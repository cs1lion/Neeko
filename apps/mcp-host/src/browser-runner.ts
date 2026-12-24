import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import {
  BrowserTaskInputSchema,
  type BrowserStep,
  type BrowserTaskInput,
  type RemoteTaskArtifactRef,
} from '@neeko/protocol';
import {
  assertBrowserSelectorSafe,
  assertBrowserUrlSafe,
  assertBrowserUrlSafeWithDns,
  assertBrowserWebSocketUrlSafeWithDns,
  buildBrowserApprovalPreview,
  classifyBrowserAction,
  type BrowserDnsLookupAllFn,
} from './browser-policy.js';
import {
  startBrowserEgressProxy,
  type BrowserEgressDialTarget,
  type BrowserEgressProxyServer,
} from './browser-egress-proxy.js';
import type { CodingRunnerAdapter, CodingRunnerContext, CodingRunnerResult } from './coding-runner.js';
import {
  loadChromium,
  type BrowserContextLike,
  type BrowserLike,
  type ChromiumLike,
  type PageLike,
} from './playwright-shim.js';

/**
 * Browser execution domain runners (Phase 5, issue #43).
 *
 * Both adapters share ONE policy-guarded step loop (`runBrowserSteps`) so CI
 * exercises exactly the host-side governance path — URL hard-block, tier
 * classification, approval-before-mutate, screenshot/log artifacts — without
 * needing a Chromium binary.
 */

// Backwards-compatible host imports; @neeko/protocol owns the single schema.
export {
  BrowserStepActionSchema,
  BrowserStepSchema,
  BrowserTaskInputSchema,
  BROWSER_STEP_ACTIONS,
} from '@neeko/protocol';
export type { BrowserStep, BrowserTaskInput } from '@neeko/protocol';

/** Max chars of extracted page text returned to the Brain (full text: log file). */
const INLINE_TEXT_CHARS = 500;

export interface BrowserPagePort {
  goto(url: string): Promise<void>;
  currentUrl(): string;
  extractText(selector?: string): Promise<string>;
  screenshot(label: string): Promise<RemoteTaskArtifactRef>;
  scroll(): Promise<void>;
  mutate(step: BrowserStep): Promise<string>;
  close(): Promise<void>;
}

export interface BrowserRunnerHooks {
  openPage(ctx: CodingRunnerContext): Promise<BrowserPagePort>;
}

/**
 * Policy-guarded step loop shared by every browser adapter.
 * Throws on Tier-2 requests, on blocked URLs, and on owner rejection — the
 * mutating action is then provably never executed.
 */
export async function runBrowserSteps(
  input: BrowserTaskInput,
  ctx: CodingRunnerContext,
  hooks: BrowserRunnerHooks,
  guardOptions: {
    allowedDomains?: ReadonlySet<string>;
    lookupAll?: BrowserDnsLookupAllFn;
  } = {},
): Promise<CodingRunnerResult> {
  const artifactRefs: RemoteTaskArtifactRef[] = [];
  const logLines: string[] = [];
  let page: BrowserPagePort | null = null;

  const appendLog = (line: string): void => {
    logLines.push(line);
    try {
      fs.appendFileSync(ctx.logFilePath, `${line}\n`, 'utf8');
    } catch {
      // Log file problems must never be the reason a job dies.
    }
  };

  try {
    for (let index = 0; index < input.steps.length; index += 1) {
      if (ctx.signal.aborted) {
        throw new Error('browser_job_aborted');
      }
      const step = input.steps[index]!;
      const tier = classifyBrowserAction(step.action);

      // Tier 2 / unknown actions never reach the browser and never ask for
      // approval (asking would legitimize a forbidden capability).
      if (tier === 'blocked') {
        throw new Error(`browser action blocked by policy: ${step.action}`);
      }

      // AUD-23: reject high-risk credential-reading / account-security selectors
      // before the page is opened or approval is requested.
      if (step.selector !== undefined) {
        if (
          tier === 'read_only' &&
          (step.action === 'extract_text' ||
            step.action === 'read_feed' ||
            step.action === 'snapshot')
        ) {
          assertBrowserSelectorSafe(step.selector, 'extract');
        } else if (tier === 'requires_approval') {
          assertBrowserSelectorSafe(step.selector, 'mutate');
        }
      }

      // The URL guard applies to every step carrying a URL, read or write.
      if (step.url !== undefined) {
        const resolvedAllowedDomains =
          guardOptions.allowedDomains ??
          (input.allowedDomains && input.allowedDomains.length > 0
            ? new Set(input.allowedDomains)
            : undefined);
        if (guardOptions.lookupAll) {
          await assertBrowserUrlSafeWithDns(step.url, {
            allowedDomains: resolvedAllowedDomains,
            lookupAll: guardOptions.lookupAll,
          });
        } else {
          assertBrowserUrlSafe(step.url, {
            allowedDomains: resolvedAllowedDomains,
          });
        }
      }

      if (!page) {
        page = await hooks.openPage(ctx);
      }
      if (ctx.signal.aborted) {
        throw new Error('browser_job_aborted');
      }

      if (tier === 'requires_approval') {
        const preview = buildBrowserApprovalPreview({
          action: step.action,
          currentUrl: safeCurrentUrl(page),
          ...(step.targetLabel !== undefined ? { targetLabel: step.targetLabel } : {}),
          ...(step.text !== undefined ? { text: step.text } : {}),
        });
        const decision = await ctx.requestApproval({
          actionType: preview.actionType,
          target: preview.target,
          summary: preview.summary,
          riskLevel: preview.riskLevel,
          payload: preview.payload,
        });
        if (decision.decision !== 'approved') {
          appendLog(`step[${index}] ${step.action} rejected by owner — NOT executed`);
          throw new Error('approval_rejected');
        }
        appendLog(`step[${index}] ${step.action} approved, executing`);
        const outcome = await page.mutate(step);
        appendLog(`step[${index}] result: ${outcome}`);
        artifactRefs.push(await page.screenshot(`${index}_${step.action}`));
        continue;
      }

      // Tier 0 -------------------------------------------------------------
      switch (step.action) {
        case 'navigate': {
          if (step.url === undefined) throw new Error('navigate step requires url');
          await page.goto(step.url);
          appendLog(`step[${index}] navigated to ${step.url}`);
          break;
        }
        case 'extract_text':
        case 'read_feed':
        case 'snapshot': {
          const text = await page.extractText(step.selector);
          appendLog(`step[${index}] ${step.action}:\n${text}`);
          break;
        }
        case 'scroll': {
          await page.scroll();
          appendLog(`step[${index}] scrolled`);
          break;
        }
        case 'screenshot': {
          artifactRefs.push(await page.screenshot(step.targetLabel ?? `step_${index}`));
          appendLog(`step[${index}] screenshot captured`);
          break;
        }
      }

      void ctx
        .emitProgress(`browser 步骤 ${index + 1}/${input.steps.length}：${step.action}`)
        .catch(() => undefined);
    }

    const summary =
      logLines.length > 0 ? logLines.slice(-4).join('\n').slice(0, INLINE_TEXT_CHARS) : 'browser task completed';
    return { summary, artifactRefs: dedupeArtifacts(artifactRefs).slice(0, 12) };
  } finally {
    await page?.close().catch(() => undefined);
  }
}

function safeCurrentUrl(page: BrowserPagePort): string | null {
  try {
    return page.currentUrl();
  } catch {
    return null;
  }
}

function dedupeArtifacts(refs: readonly RemoteTaskArtifactRef[]): RemoteTaskArtifactRef[] {
  const seen = new Set<string>();
  const out: RemoteTaskArtifactRef[] = [];
  for (const ref of refs) {
    if (seen.has(ref.uri)) continue;
    seen.add(ref.uri);
    out.push(ref);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Mock browser runner — programmable page port, full policy coverage in CI
// -----------------------------------------------------------------------------

export interface MockBrowserCall {
  readonly kind: 'goto' | 'extract' | 'screenshot' | 'scroll' | 'mutate';
  readonly action: string;
  readonly detail: string;
}

export class MockBrowserRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'mock-browser-runner';
  public readonly calls: MockBrowserCall[] = [];

  constructor(
    private readonly options: {
      pageText?: (step: BrowserStep) => string;
      allowedDomains?: ReadonlySet<string>;
    } = {},
  ) {}

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    const input = BrowserTaskInputSchema.parse(ctx.arguments);
    return runBrowserSteps(input, ctx, { openPage: async () => this.openPort(ctx) }, {
      allowedDomains: this.options.allowedDomains,
    });
  }

  private openPort(ctx: CodingRunnerContext): BrowserPagePort {
    let url = 'about:blank';
    return {
      goto: async (target) => {
        url = target;
        this.calls.push({ kind: 'goto', action: 'navigate', detail: target });
      },
      currentUrl: () => url,
      extractText: async (selector) => {
        this.calls.push({ kind: 'extract', action: 'extract_text', detail: selector ?? 'body' });
        return this.options.pageText?.({ action: 'extract_text', ...(selector !== undefined ? { selector } : {}) }) ?? 'feed content (mock)';
      },
      screenshot: async (label) => {
        this.calls.push({ kind: 'screenshot', action: 'screenshot', detail: label });
        return {
          kind: 'screenshot',
          label,
          uri: `file:///${path.posix.join('mock-shots', `${label.replace(/[^\w-]+/g, '_')}.png`)}`,
        };
      },
      scroll: async () => {
        this.calls.push({ kind: 'scroll', action: 'scroll', detail: url });
      },
      mutate: async (step) => {
        this.calls.push({
          kind: 'mutate',
          action: step.action,
          detail: step.text ?? step.targetLabel ?? url,
        });
        return `${step.action} published (mock)`;
      },
      close: async () => undefined,
    };
    void ctx;
  }

  public get mutateCount(): number {
    return this.calls.filter((c) => c.kind === 'mutate').length;
  }
}

// -----------------------------------------------------------------------------
// Playwright MCP launch-arg guard — fail-closed `--no-webmcp` enforcement
// -----------------------------------------------------------------------------

export const DEFAULT_PLAYWRIGHT_MCP_ARGS = ['--no-webmcp'] as const;

export interface PlaywrightMcpLaunchOptions {
  readonly cdpEndpoint?: string;
  readonly userDataDir?: string;
  readonly headless?: boolean;
  readonly noWebMcp?: boolean;
  readonly extraArgs?: readonly string[];
}

export function buildPlaywrightMcpLaunchArgs(
  options?: PlaywrightMcpLaunchOptions,
): string[] {
  if (options?.noWebMcp === false) {
    throw new Error('webmcp_must_remain_disabled');
  }
  const args: string[] = [...DEFAULT_PLAYWRIGHT_MCP_ARGS];
  if (options?.cdpEndpoint) {
    args.push('--cdp-endpoint', options.cdpEndpoint);
  }
  if (options?.userDataDir) {
    args.push('--user-data-dir', options.userDataDir);
  }
  if (options?.headless === true) {
    args.push('--headless');
  }
  if (options?.extraArgs) {
    for (const arg of options.extraArgs) {
      if (arg !== '--no-webmcp') {
        args.push(arg);
      }
    }
  }
  return args;
}

// -----------------------------------------------------------------------------
// Playwright runner — optional dependency, lazily imported so deployments and
// CI without Chromium never load it. Two topologies:
//   local:  launchPersistentContext(profileDir)        (single-box dev)
//   remote: connectOverCDP(cdpUrl) to a persistent
//           headless Chromium in the browser-runtime container (compose split)
// -----------------------------------------------------------------------------

export interface PlaywrightBrowserRunnerOptions {
  readonly profileDir: string;
  readonly headless?: boolean;
  readonly allowedDomains?: ReadonlySet<string>;
  /** CDP http endpoint (e.g. http://browser-runtime:9222) for the remote topology. */
  readonly cdpUrl?: string;
  readonly timeoutMs?: number;
  /** Enforce `--no-webmcp` isolation (default `true`; setting `false` fails closed). */
  readonly noWebMcp?: boolean;
  /** Test seam: defaults to the lazy `playwright-core` loader. */
  readonly loadChromium?: () => Promise<ChromiumLike>;
  /** Test seam: defaults to `dns.lookup(host, { all: true })` for browser DNS SSRF checks. */
  readonly lookupAll?: BrowserDnsLookupAllFn;
  /** Test seam for the local-topology egress proxy (container topology uses browser-runtime flags). */
  readonly egressProxy?: {
    readonly allowedPorts?: ReadonlySet<number>;
    readonly dial?: (target: BrowserEgressDialTarget) => net.Socket;
  };
}

export class PlaywrightBrowserRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'playwright-browser-runner';
  /** Contexts whose request guard is already installed (route handlers are global per context). */
  private readonly guardedContexts = new WeakSet<BrowserContextLike>();

  constructor(private readonly options: PlaywrightBrowserRunnerOptions) {
    if (
      options.noWebMcp === false ||
      process.env.NEEKO_BROWSER_NO_WEBMCP === 'false'
    ) {
      throw new Error('webmcp_must_remain_disabled');
    }
  }

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    const input = BrowserTaskInputSchema.parse(ctx.arguments);
    const chromium = await (this.options.loadChromium ?? loadChromium)();

    const timeoutMs = this.options.timeoutMs ?? 45_000;
    // CDP topology: we connect to a browser owned by browser-runtime and must
    // NEVER close it (that would kill the shared, logged-in Chromium and every
    // concurrent job with it). Persistent-context topology: we own the context.
    const session: {
      browser: BrowserLike | null;
      context: BrowserContextLike | null;
      ownsBrowser: boolean;
    } = { browser: null, context: null, ownsBrowser: false };
    let activePage: PageLike | null = null;
    const localProxyRef: { current: BrowserEgressProxyServer | null } = { current: null };
    const closeLocalProxy = async (): Promise<void> => {
      const proxy = localProxyRef.current;
      if (!proxy) return;
      localProxyRef.current = null;
      await proxy.close().catch(() => undefined);
    };

    const hooks: BrowserRunnerHooks = {
      openPage: async () => {
        if (!session.context) {
          if (this.options.cdpUrl) {
            session.browser = await chromium.connectOverCDP(
              await resolveCdpEndpoint(this.options.cdpUrl),
            );
            // Reuse the default persistent context so social logins survive.
            session.context =
              session.browser.contexts()[0] ?? (await session.browser.newContext());
            session.ownsBrowser = false;
          } else {
            fs.mkdirSync(this.options.profileDir, { recursive: true });
            const localProxy = await startBrowserEgressProxy({
              ...(this.options.allowedDomains
                ? { allowedDomains: this.options.allowedDomains }
                : {}),
              ...(this.options.lookupAll ? { lookupAll: this.options.lookupAll } : {}),
              ...(this.options.egressProxy?.allowedPorts
                ? { allowedPorts: this.options.egressProxy.allowedPorts }
                : {}),
              ...(this.options.egressProxy?.dial
                ? { dial: this.options.egressProxy.dial }
                : {}),
            });
            localProxyRef.current = localProxy;
            // NOTE: launchPersistentContext resolves to a BrowserContext — it has
            // no `contexts()`; the old code threw "contexts is not a function".
            session.context = await chromium.launchPersistentContext(this.options.profileDir, {
              headless: this.options.headless ?? true,
              proxy: { server: localProxy.url, bypass: '<-loopback>' },
            });
            session.ownsBrowser = true;
          }
          await this.ensureRequestGuard(session.context);
        }
        const context = session.context;
        const page = await context.newPage();
        activePage = page;
        page.setDefaultTimeout(timeoutMs);
        return {
          goto: async (target) => {
            await assertBrowserUrlSafeWithDns(target, {
              allowedDomains: this.options.allowedDomains,
              lookupAll: this.options.lookupAll,
            });
            await page.goto(target, { waitUntil: 'domcontentloaded' });
            // Redirect re-check: the guard intercepts every hop, but a final
            // explicit assertion keeps cached/service-worker navigations honest.
            const landed = page.url();
            if (landed.startsWith('http://') || landed.startsWith('https://')) {
              await assertBrowserUrlSafeWithDns(landed, {
                allowedDomains: this.options.allowedDomains,
                lookupAll: this.options.lookupAll,
              });
            }
          },
          currentUrl: () => page.url(),
          // String-expression evaluate keeps this file free of DOM lib types.
          extractText: async (selector) => {
            if (selector !== undefined) assertBrowserSelectorSafe(selector, 'extract');
            const expr = selector
              ? `document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`
              : 'document.body.innerText';
            return String(await page.evaluate(expr));
          },
          screenshot: async (label) => {
            const dir = ctx.logFilePath.replace(/\.log$/, '');
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, `shot_${sanitizeLabel(label)}.png`);
            await page.screenshot({ path: file });
            return { kind: 'screenshot', label, uri: `file://${file.replace(/\\/g, '/')}` };
          },
          scroll: async () => {
            await page.evaluate('window.scrollBy(0, Math.floor(window.innerHeight * 0.8))');
          },
          mutate: async (step) => {
            // Host-side page-script contract (platform userscripts injected by
            // the browser-runtime image mark the composer/submit elements):
            if (step.text && (await page.$('[data-neeko-composer]'))) {
              await page.fill('[data-neeko-composer]', step.text);
            }
            const submitSelector = step.selector ?? '[data-neeko-submit]';
            assertBrowserSelectorSafe(submitSelector, 'mutate');
            await page.click(submitSelector, { timeout: 15_000 });
            return `${step.action} submitted via ${submitSelector}`;
          },
          close: async () => page.close().catch(() => undefined),
        };
      },
    };

    const abortClose = (): void => {
      void activePage?.close().catch(() => undefined);
    };
    ctx.signal.addEventListener('abort', abortClose, { once: true });
    try {
      return await runBrowserSteps(input, ctx, hooks, {
        allowedDomains: this.options.allowedDomains,
        lookupAll: this.options.lookupAll ?? ((hostname) => dns.lookup(hostname, { all: true })),
      });
    } finally {
      ctx.signal.removeEventListener('abort', abortClose);
      activePage = null;
      if (session.ownsBrowser) {
        await session.context?.close().catch(() => undefined);
      }
      await closeLocalProxy();
    }
  }

  /**
   * Per-request SSRF enforcement. `runBrowserSteps` only validates the URLs it is
   * given; a public page can still 302 into `http://127.0.0.1:4200`, or `fetch()`
   * an intranet address from injected JS. Intercepting every request closes that
   * hole without blocking page-internal `about:`/`data:`/`blob:` URLs.
   */
  private async ensureRequestGuard(context: BrowserContextLike): Promise<void> {
    if (this.guardedContexts.has(context)) return;
    if (typeof context.routeWebSocket !== 'function') {
      throw new Error('browser_websocket_guard_unavailable');
    }

    const allowedDomains = this.options.allowedDomains;
    const lookupAll = this.options.lookupAll;
    await context.route('**/*', (route) => {
      const target = route.request().url();
      let protocol = '';
      try {
        protocol = new URL(target).protocol;
      } catch {
        // unparseable → block below
      }
      if (protocol === 'about:' || protocol === 'data:' || protocol === 'blob:') {
        void route.continue().catch(() => undefined);
        return;
      }
      void (async () => {
        try {
          await assertBrowserUrlSafeWithDns(target, { allowedDomains, lookupAll });
          await route.continue().catch(() => undefined);
        } catch {
          await route.abort('blockedbyclient').catch(() => undefined);
        }
      })();
    });

    // Page-internal WebSockets bypass `route('**/*')`; apply the exact same
    // address rules here. Playwright only connects to the server when the
    // handler calls `connectToServer()`, so a rejected socket is closed instead.
    await context.routeWebSocket(/.*/, async (ws) => {
      try {
        await assertBrowserWebSocketUrlSafeWithDns(ws.url(), { allowedDomains, lookupAll });
        ws.connectToServer();
      } catch {
        await ws.close({ code: 1008, reason: 'blocked_by_policy' }).catch(() => undefined);
      }
    });

    this.guardedContexts.add(context);
  }
}

function sanitizeLabel(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
}

/**
 * Rewrite a CDP endpoint hostname to its IPv4 literal before connecting.
 *
 * Chromium ≥136 answers `GET /json/version` with 400 `Host header is specified
 * and is not an IP address or localhost` when the request carries a DNS name,
 * so `http://browser-runtime:9222` fails even though the socket is reachable.
 * Resolving first also makes the returned `webSocketDebuggerUrl` point at the
 * same IP the caller can route to. IP literals pass through untouched.
 */
export async function resolveCdpEndpoint(rawUrl: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (url.hostname === '' || net.isIP(url.hostname) !== 0) {
    return rawUrl;
  }
  const { address } = await dns.lookup(url.hostname, { family: 4 });
  url.hostname = address;
  return url.toString();
}
