import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

const DEFAULT_TINYFISH_SEARCH_URL = 'https://api.search.tinyfish.ai/';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESULTS = 6;
const MAX_RESULTS_CAP = 10;
const MAX_QUERY_CHARS = 300;
const MAX_TITLE_CHARS = 200;
const MAX_SNIPPET_CHARS = 400;
const MAX_DOMAINS = 10;
const MAX_RECENCY_MINUTES = 5_256_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

export type WebSearchDomainType = 'web' | 'news' | 'research_paper';

export interface WebSearchQuery {
  readonly query: string;
  readonly maxResults?: number;
  readonly recencyMinutes?: number;
  readonly language?: string;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
  readonly domainType?: WebSearchDomainType;
}

export interface WebSearchResultItem {
  readonly position: number;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly siteName: string;
  readonly date?: string;
}

export interface WebSearchResponse {
  readonly provider: string;
  readonly query: string;
  readonly results: readonly WebSearchResultItem[];
}

export interface WebSearchProvider {
  readonly providerId: string;
  search(query: WebSearchQuery): Promise<WebSearchResponse>;
}

export interface TinyFishSearchProviderOptions {
  readonly apiKey: string;
  readonly endpointUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

function redactSecret(message: string, secret: string): string {
  if (!secret) return message;
  return message.split(secret).join('[REDACTED]');
}

function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeDomainList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().toLowerCase();
    if (!cleaned || /[\s/\\,?&#]/.test(cleaned)) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
    }
    if (out.length >= MAX_DOMAINS) break;
  }
  return out.length > 0 ? out : undefined;
}

function parseDomainType(raw: unknown): WebSearchDomainType | undefined {
  if (raw === 'web' || raw === 'news' || raw === 'research_paper') return raw;
  return undefined;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers.get('content-length');
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new Error(`Search response exceeds ${maxBytes} byte limit`);
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`Search response exceeds ${maxBytes} byte limit`);
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Search response exceeds ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * Free TinyFish Search REST adapter (`GET https://api.search.tinyfish.ai/`).
 * Never calls paid deep-research or browser-automation endpoints.
 */
export class TinyFishSearchProvider implements WebSearchProvider {
  public readonly providerId = 'tinyfish';

  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: TinyFishSearchProviderOptions) {
    const trimmedKey = options.apiKey.trim();
    if (!trimmedKey) {
      throw new Error('TinyFishSearchProvider requires a non-empty apiKey');
    }
    this.apiKey = trimmedKey;
    this.endpointUrl = (options.endpointUrl ?? DEFAULT_TINYFISH_SEARCH_URL).trim();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public async search(query: WebSearchQuery): Promise<WebSearchResponse> {
    const url = new URL(this.endpointUrl);
    url.searchParams.set('query', query.query);
    if (query.recencyMinutes !== undefined) {
      url.searchParams.set('recency_minutes', String(query.recencyMinutes));
    }
    if (query.language) {
      url.searchParams.set('language', query.language);
    }
    if (query.includeDomains && query.includeDomains.length > 0) {
      url.searchParams.set('include_domains', query.includeDomains.join(','));
    }
    if (query.excludeDomains && query.excludeDomains.length > 0) {
      url.searchParams.set('exclude_domains', query.excludeDomains.join(','));
    }
    if (query.domainType) {
      url.searchParams.set('domain_type', query.domainType);
    }

    let res: Response;
    try {
      res = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          'X-API-Key': this.apiKey,
          Accept: 'application/json',
          'User-Agent': 'Neeko-Brain/0.1',
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`TinyFish search request failed: ${redactSecret(msg, this.apiKey)}`);
    }

    if (!res.ok) {
      const detail = await readBoundedText(res, 4 * 1024).catch(() => '');
      const cleanDetail = detail
        ? ` (${redactSecret(detail.replace(/\s+/g, ' ').trim().slice(0, 180), this.apiKey)})`
        : '';
      if (res.status === 429) {
        if (detail.includes('free_allowance_exhausted')) {
          throw new Error(
            'TinyFish search HTTP 429: Hobby daily free allowance exhausted (resets at 00:00 UTC). Do not retry this turn.',
          );
        }
        throw new Error(
          `TinyFish search HTTP 429: per-minute rate limit reached (Hobby: 30 req/min). Wait before retrying.${cleanDetail}`,
        );
      }
      if (res.status === 402) {
        throw new Error(
          `TinyFish search HTTP 402: wallet credits required (verify account is on Hobby plan, not Builder).${cleanDetail}`,
        );
      }
      throw new Error(`TinyFish search HTTP ${res.status}${cleanDetail}`);
    }

    const rawText = await readBoundedText(res, MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('TinyFish search returned invalid JSON');
    }

    const rawResults =
      parsed !== null &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { results?: unknown }).results)
        ? (parsed as { results: unknown[] }).results
        : [];

    const maxResults = Math.min(
      Math.max(1, Math.trunc(query.maxResults ?? DEFAULT_MAX_RESULTS)),
      MAX_RESULTS_CAP,
    );

    const results: WebSearchResultItem[] = [];
    for (let i = 0; i < rawResults.length && results.length < maxResults; i += 1) {
      const item = rawResults[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const safeUrl = sanitizeHttpUrl(rec.url);
      if (!safeUrl) continue;

      const title =
        typeof rec.title === 'string'
          ? rec.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS)
          : safeUrl;
      const snippet =
        typeof rec.snippet === 'string'
          ? rec.snippet.replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_CHARS)
          : '';
      const siteName =
        typeof rec.site_name === 'string'
          ? rec.site_name.trim().slice(0, 80)
          : new URL(safeUrl).hostname;
      const position =
        typeof rec.position === 'number' && Number.isFinite(rec.position)
          ? Math.trunc(rec.position)
          : results.length + 1;
      const date = typeof rec.date === 'string' && rec.date.trim() ? rec.date.trim().slice(0, 40) : undefined;

      results.push({
        position,
        title: title || safeUrl,
        url: safeUrl,
        snippet,
        siteName,
        ...(date ? { date } : {}),
      });
    }

    return {
      provider: this.providerId,
      query: query.query,
      results,
    };
  }
}

export interface WebSearchActionPluginOptions {
  readonly provider: WebSearchProvider;
}

const WEB_SEARCH_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'web.search',
    description:
      'Free read-only web search for current facts, news, releases, docs, or unfamiliar topics. ' +
      'Returns concise ranked results (title, url, snippet, date). Pair with web.fetch_summary to read a specific URL. ' +
      'For deep multi-source research or login-gated browsing, escalate to remote_task.submit on neeko-pc.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Concise search query (max 300 chars).' },
        max_results: { type: 'integer', description: '1-10 results (default 6).' },
        recency_minutes: {
          type: 'integer',
          description: 'Optional recency filter in minutes (e.g. 1440 for last 24h).',
        },
        language: { type: 'string', description: 'Optional language code (e.g. "zh", "en").' },
        domain_type: {
          type: 'string',
          enum: ['web', 'news', 'research_paper'],
          description: 'Optional search vertical.',
        },
        include_domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional domain allowlist (max 10).',
        },
        exclude_domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional domain denylist (max 10).',
        },
      },
    },
    requiresApproval: false,
  },
];

/**
 * Provider-agnostic `web.search` ActionPlugin for `apps/brain`.
 * Results are always treated as untrusted external data by `GovernedBrain`
 * (since the action name starts with `web.`).
 */
export class WebSearchActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-web-search-plugin';
  public readonly name = 'Web Search';
  public readonly description = 'Read-only provider-agnostic web search (default: free TinyFish Search).';
  public readonly actions = WEB_SEARCH_ACTIONS;

  private readonly provider: WebSearchProvider;

  constructor(options: WebSearchActionPluginOptions) {
    this.provider = options.provider;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    if (invocation.actionName !== 'web.search') {
      return { success: false, error: `Unknown web search action: ${invocation.actionName}` };
    }

    const rawQuery = typeof invocation.arguments.query === 'string' ? invocation.arguments.query.trim() : '';
    if (!rawQuery) {
      return { success: false, error: 'Missing required query argument' };
    }
    const query = rawQuery.slice(0, MAX_QUERY_CHARS);

    const rawMax = invocation.arguments.max_results;
    const maxResults =
      typeof rawMax === 'number' && Number.isFinite(rawMax)
        ? Math.min(Math.max(1, Math.trunc(rawMax)), MAX_RESULTS_CAP)
        : DEFAULT_MAX_RESULTS;

    const rawRecency = invocation.arguments.recency_minutes;
    const recencyMinutes =
      typeof rawRecency === 'number' && Number.isFinite(rawRecency) && rawRecency >= 1
        ? Math.min(Math.trunc(rawRecency), MAX_RECENCY_MINUTES)
        : undefined;

    const language =
      typeof invocation.arguments.language === 'string' && invocation.arguments.language.trim()
        ? invocation.arguments.language.trim().slice(0, 16)
        : undefined;

    const includeDomains = normalizeDomainList(invocation.arguments.include_domains);
    const excludeDomains = normalizeDomainList(invocation.arguments.exclude_domains);
    const domainType = parseDomainType(invocation.arguments.domain_type);

    try {
      const response = await this.provider.search({
        query,
        maxResults,
        ...(recencyMinutes !== undefined ? { recencyMinutes } : {}),
        ...(language ? { language } : {}),
        ...(includeDomains ? { includeDomains } : {}),
        ...(excludeDomains ? { excludeDomains } : {}),
        ...(domainType ? { domainType } : {}),
      });

      const summary =
        response.results.length > 0
          ? `已搜索「${query}」，返回 ${response.results.length} 条结果（来源：${response.provider}）`
          : `已搜索「${query}」，未找到匹配结果（来源：${response.provider}）`;

      return {
        success: true,
        data: {
          provider: response.provider,
          query: response.query,
          count: response.results.length,
          results: response.results,
          summary,
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
