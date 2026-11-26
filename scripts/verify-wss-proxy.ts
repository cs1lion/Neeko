import { pathToFileURL } from 'node:url';
import {
  createProxyAwareWebSocket,
  createProxyDispatcher,
  extractWebSocketErrorMessage,
  hasProxyEnv,
  redactAuthHeaders,
  sanitizeDiagnosticError,
  type ProxyWebSocketFactory,
} from '../apps/gateway/src/voice/ws-proxy.js';

export interface ProbeWssOptions {
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly env?: Record<string, string | undefined>;
  readonly timeoutMs?: number;
  readonly createSocket?: ProxyWebSocketFactory;
}

export interface ProbeWssResult {
  readonly ok: boolean;
  readonly url: string;
  readonly proxyActive: boolean;
  readonly elapsedMs: number;
  readonly closeCode?: number;
  readonly error?: string;
}

/**
 * Minimal InstaBox `wss://` proxy probe. Connects to a target WSS endpoint using
 * `undici.WebSocket` + `EnvHttpProxyAgent`, closes immediately after handshake,
 * and ensures all credential headers/values are strictly redacted from output.
 */
export async function probeWssProxy(options: ProbeWssOptions): Promise<ProbeWssResult> {
  const env = options.env ?? process.env;
  const proxyActive = hasProxyEnv(env);
  const timeoutMs = options.timeoutMs ?? 8_000;
  const startedAt = Date.now();
  const factory: ProxyWebSocketFactory =
    options.createSocket ?? ((url, init) => createProxyAwareWebSocket(url, init));

  return new Promise<ProbeWssResult>((resolve) => {
    let settled = false;
    const finish = (res: ProbeWssResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const dispatcher = createProxyDispatcher(env);
    const socket = factory(options.url, {
      headers: options.headers,
      env,
      dispatcher,
    });

    const timer = setTimeout(() => {
      finish({
        ok: false,
        url: options.url,
        proxyActive,
        elapsedMs: Date.now() - startedAt,
        error: `Timed out after ${timeoutMs}ms waiting for WSS handshake`,
      });
      try {
        socket.close(1000, 'probe-timeout');
      } catch {
        // ignore
      }
    }, timeoutMs);

    socket.addEventListener('open', () => {
      finish({
        ok: true,
        url: options.url,
        proxyActive,
        elapsedMs: Date.now() - startedAt,
      });
      try {
        socket.close(1000, 'probe-ok');
      } catch {
        // ignore
      }
    });

    socket.addEventListener('error', (ev) => {
      const rawMessage = extractWebSocketErrorMessage(ev, 'WebSocket handshake error');
      finish({
        ok: false,
        url: options.url,
        proxyActive,
        elapsedMs: Date.now() - startedAt,
        error: sanitizeDiagnosticError(rawMessage),
      });
    });

    socket.addEventListener('close', (ev) => {
      const code = typeof (ev as { code?: unknown })?.code === 'number' ? (ev as { code: number }).code : undefined;
      if (!settled) {
        finish({
          ok: false,
          url: options.url,
          proxyActive,
          elapsedMs: Date.now() - startedAt,
          closeCode: code,
          error: `Closed before open (code=${code ?? 'unknown'})`,
        });
      }
    });
  });
}

export function parseCliArgs(argv: readonly string[]): {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
} {
  let url =
    process.env.NEEKO_PROBE_WSS_URL?.trim() ||
    process.env.NEEKO_TTS_WS_URL?.trim() ||
    process.env.NEEKO_ASR_WS_URL?.trim() ||
    'wss://api.minimaxi.com/ws/v1/t2a_v2';
  const headers: Record<string, string> = {};
  let timeoutMs = 8_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--url' && argv[i + 1]) {
      url = argv[++i]!;
    } else if (arg === '--token-env' && argv[i + 1]) {
      const envName = argv[++i]!;
      const tokenVal = process.env[envName]?.trim();
      if (tokenVal) {
        headers.Authorization = tokenVal.startsWith('Bearer ') ? tokenVal : `Bearer ${tokenVal}`;
      }
    } else if (arg === '--header' && argv[i + 1]) {
      const raw = argv[++i]!;
      const colon = raw.indexOf(':');
      if (colon > 0) {
        headers[raw.slice(0, colon).trim()] = raw.slice(colon + 1).trim();
      }
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) timeoutMs = n;
    }
  }

  return { url, headers, timeoutMs };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  console.log(
    JSON.stringify({
      probe: 'wss-proxy-start',
      url: args.url,
      proxyActive: hasProxyEnv(process.env),
      headers: redactAuthHeaders(args.headers),
    }),
  );
  const res = await probeWssProxy(args);
  console.log(JSON.stringify(res));
  if (!res.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
