import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { ProxyWebSocketFactory } from '../../apps/gateway/src/voice/ws-proxy.js';
import { probeWssProxy, parseCliArgs } from '../verify-wss-proxy.js';

class FakeProbeSocket extends EventEmitter {
  public close(): void {
    this.emit('close', { code: 1000, reason: '' });
  }
  public addEventListener(event: string, listener: (ev: unknown) => void): void {
    this.on(event, listener);
  }
}

describe('scripts/verify-wss-proxy', () => {
  it('parses --header "Key: Value" flags while keeping --token-env auth redaction intact', () => {
    const previous = process.env.NEEKO_PROBE_TEST_TOKEN;
    process.env.NEEKO_PROBE_TEST_TOKEN = 'probe-placeholder-token';
    try {
      const parsed = parseCliArgs([
        '--url',
        'wss://api.fish.audio/v1/tts/live',
        '--token-env',
        'NEEKO_PROBE_TEST_TOKEN',
        '--header',
        'model: s2.1-pro-free',
        '--header',
        'x-trace: abc:def',
        '--timeout-ms',
        '5000',
      ]);

      expect(parsed.url).toBe('wss://api.fish.audio/v1/tts/live');
      expect(parsed.headers.model).toBe('s2.1-pro-free');
      expect(parsed.headers['x-trace']).toBe('abc:def');
      expect(parsed.headers.Authorization).toBe('Bearer probe-placeholder-token');
      expect(parsed.timeoutMs).toBe(5000);
    } finally {
      if (previous === undefined) delete process.env.NEEKO_PROBE_TEST_TOKEN;
      else process.env.NEEKO_PROBE_TEST_TOKEN = previous;
    }
  });

  it('connects through proxy when HTTPS_PROXY is configured and redacts auth headers in output', async () => {
    let capturedHeaders: Record<string, string> | undefined;
    let capturedHasDispatcher = false;

    const result = await probeWssProxy({
      url: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      headers: { Authorization: 'Bearer ibsec_super_secret_placeholder' },
      env: { HTTPS_PROXY: 'http://127.0.0.1:8080' },
      timeoutMs: 1000,
      createSocket: (_url, init) => {
        capturedHeaders = init.headers;
        capturedHasDispatcher = Boolean(init.dispatcher);
        const sock = new FakeProbeSocket();
        setTimeout(() => sock.emit('open', {}), 10);
        return sock as unknown as ReturnType<ProxyWebSocketFactory>;
      },
    });

    expect(result.ok).toBe(true);
    expect(result.proxyActive).toBe(true);
    expect(capturedHasDispatcher).toBe(true);
    expect(capturedHeaders?.Authorization).toBe('Bearer ibsec_super_secret_placeholder');
    expect(JSON.stringify(result)).not.toContain('ibsec_super_secret_placeholder');
  });

  it('sanitizes failure error messages containing leaked bearer secrets', async () => {
    const result = await probeWssProxy({
      url: 'wss://api.minimaxi.com/ws/v1/t2a_v2',
      headers: { Authorization: 'Bearer sk-leaked-token-999' },
      env: {},
      timeoutMs: 1000,
      createSocket: () => {
        const sock = new FakeProbeSocket();
        setTimeout(
          () =>
            sock.emit('error', {
              message: '401 Unauthorized for Bearer sk-leaked-token-999',
            }),
          10,
        );
        return sock as unknown as ReturnType<ProxyWebSocketFactory>;
      },
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain('sk-leaked-token-999');
    expect(result.error).toContain('[REDACTED]');
  });
});
