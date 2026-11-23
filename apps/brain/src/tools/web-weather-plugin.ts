import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';
import { ssrfSafeFetch, type LookupAllFn } from './ssrf-guard.js';

export interface WebWeatherActionPluginOptions {
  readonly watchUrls?: readonly string[];
  readonly cityName?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly timezone?: string;
  readonly lookupAll?: LookupAllFn;
  readonly fetchFn?: typeof fetch;
}

const WEB_WEATHER_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'web.check_sites',
    description: 'Check HTTP status, latency, and title of configured personal websites.',
    inputSchema: {
      type: 'object',
      properties: {
        urls: { type: 'array', items: { type: 'string' } },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'web.fetch_summary',
    description: 'Fetch a public web page safely (SSRF-guarded) and return a cleaned plain-text summary.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'env.get_weather_time',
    description: 'Fetch current local time and live weather from keyless Open-Meteo API.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    requiresApproval: false,
  },
];

function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1] ? m[1].replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class WebWeatherActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-web-weather-plugin';
  public readonly name = 'Web Uptime, Safe Fetch & Weather';
  public readonly description = 'SSRF-safe site uptime checks, webpage summaries, and Open-Meteo weather/time.';
  public readonly actions = WEB_WEATHER_ACTIONS;

  private readonly watchUrls: readonly string[];
  private readonly cityName: string;
  private readonly latitude: number;
  private readonly longitude: number;
  private readonly timezone: string;
  private readonly lookupAll?: LookupAllFn;
  private readonly fetchFn: typeof fetch;

  constructor(options: WebWeatherActionPluginOptions = {}) {
    this.watchUrls = options.watchUrls ?? [];
    this.cityName = options.cityName ?? 'Shanghai';
    this.latitude = options.latitude ?? 31.2304;
    this.longitude = options.longitude ?? 121.4737;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.lookupAll = options.lookupAll;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    try {
      switch (invocation.actionName) {
        case 'web.check_sites': {
          const requested = Array.isArray(invocation.arguments.urls)
            ? invocation.arguments.urls.map((u) => String(u).trim()).filter(Boolean)
            : [...this.watchUrls];

          if (requested.length === 0) {
            return {
              success: true,
              data: { count: 0, downCount: 0, sites: [], summary: '未配置监控站点（NEEKO_WATCH_URLS）。' },
            };
          }

          const results: Array<{
            url: string;
            ok: boolean;
            status: number | null;
            elapsedMs: number;
            title: string;
            error?: string;
          }> = [];

          for (const url of requested.slice(0, 10)) {
            const started = Date.now();
            try {
              const res = await ssrfSafeFetch(url, {
                lookupAll: this.lookupAll,
                fetchFn: this.fetchFn,
                timeoutMs: 10_000,
              });
              const ok = res.status >= 200 && res.status < 400;
              results.push({
                url,
                ok,
                status: res.status,
                elapsedMs: res.elapsedMs,
                title: extractTitle(res.bodyText),
              });
            } catch (err) {
              results.push({
                url,
                ok: false,
                status: null,
                elapsedMs: Date.now() - started,
                title: '',
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          const down = results.filter((r) => !r.ok);
          return {
            success: true,
            data: {
              count: results.length,
              downCount: down.length,
              sites: results,
              summary:
                down.length > 0
                  ? `站点异常告警：${down.map((d) => `${d.url} (${d.status ?? d.error ?? 'error'})`).join(', ')}`
                  : `全部 ${results.length} 个监控站点正常在线`,
            },
          };
        }

        case 'web.fetch_summary': {
          const url = typeof invocation.arguments.url === 'string' ? invocation.arguments.url.trim() : '';
          if (!url) {
            return { success: false, error: 'Missing required url argument' };
          }
          const res = await ssrfSafeFetch(url, {
            lookupAll: this.lookupAll,
            fetchFn: this.fetchFn,
            maxRedirects: 3,
            maxBodyBytes: 512 * 1024,
            timeoutMs: 10_000,
          });
          const title = extractTitle(res.bodyText);
          const excerpt = stripHtmlToPlainText(res.bodyText).slice(0, 3500);
          return {
            success: true,
            data: {
              finalUrl: res.finalUrl,
              status: res.status,
              title,
              excerpt,
              summary: `已抓取网页「${title || res.finalUrl}」（HTTP ${res.status}）`,
            },
          };
        }

        case 'env.get_weather_time': {
          const localTime = new Intl.DateTimeFormat('zh-CN', {
            timeZone: this.timezone,
            dateStyle: 'full',
            timeStyle: 'short',
            hour12: false,
          }).format(new Date());

          const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
            String(this.latitude),
          )}&longitude=${encodeURIComponent(
            String(this.longitude),
          )}&current=temperature_2m,weather_code,wind_speed_10m&timezone=${encodeURIComponent(
            this.timezone,
          )}`;

          const res = await this.fetchFn(weatherUrl, {
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) {
            return { success: false, error: `Open-Meteo HTTP ${res.status}` };
          }
          const json = (await res.json()) as {
            current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number };
          };
          const temp = json.current?.temperature_2m ?? null;
          const code = json.current?.weather_code ?? null;
          const wind = json.current?.wind_speed_10m ?? null;

          return {
            success: true,
            data: {
              city: this.cityName,
              timezone: this.timezone,
              localTime,
              temperatureC: temp,
              weatherCode: code,
              windSpeedKmh: wind,
              summary: `${this.cityName} 当前时间 ${localTime}，气温 ${temp ?? '?'}°C，风速 ${wind ?? '?'} km/h`,
            },
          };
        }

        default:
          return { success: false, error: `Unknown web/weather action: ${invocation.actionName}` };
      }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
