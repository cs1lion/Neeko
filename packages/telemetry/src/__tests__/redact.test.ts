import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_PAYLOAD_BYTES,
  hashContent,
  redactSpanAttributes,
  redactString,
  redactValue,
  serializeAndTruncate,
  shouldCaptureContent,
} from '../redact.js';

describe('Telemetry redaction, hashing, and truncation', () => {
  it('masks sensitive keys, Bearer strings, and preserves shared non-circular references', () => {
    const shared = { id: 'item-1', token: 'secret-token' };
    const cyclic: Record<string, unknown> = {
      apiKey: 'sk-live-123',
      accessToken: 'access-token-value',
      refreshToken: 'refresh-token-value',
      clientSecret: 'client-secret-value',
      secretAccessKey: 'aws-secret-value',
      bearerToken: 'bearer-value',
      openaiApiKey: 'openai-key-value',
      first: shared,
      second: shared,
      note: 'using Bearer eyJhbGciOi.payload.sig for request',
      skNote: 'key sk-live-1234567890 leaked',
      ghpNote: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked',
      miscNotes:
        'github_pat_abcdefgh12345678 xoxb-1234567890-abcdef AKIAABCDEFGHIJKLMNOP eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890',
      usage: { input_tokens: 12, output_tokens: 4, max_tokens: 1024 },
      nested: {
        authorization: 'Bearer abc',
        password: 'hunter2',
        safe: 'keep-me',
      },
      audio: Buffer.from([1, 2, 3, 4]),
    };
    cyclic.self = cyclic;

    const result = redactValue(cyclic) as Record<string, unknown>;
    expect(result.apiKey).toBe('[REDACTED]');
    expect(result.accessToken).toBe('[REDACTED]');
    expect(result.refreshToken).toBe('[REDACTED]');
    expect(result.clientSecret).toBe('[REDACTED]');
    expect(result.secretAccessKey).toBe('[REDACTED]');
    expect(result.bearerToken).toBe('[REDACTED]');
    expect(result.openaiApiKey).toBe('[REDACTED]');
    expect(result.note).toBe('using Bearer [REDACTED] for request');
    expect(result.skNote).toBe('key [REDACTED] leaked');
    expect(result.ghpNote).toBe('token [REDACTED] leaked');
    expect(result.miscNotes).toBe(
      '[REDACTED] [REDACTED] [REDACTED] [REDACTED]',
    );
    expect(result.usage).toEqual({
      input_tokens: 12,
      output_tokens: 4,
      max_tokens: 1024,
    });
    // Shared non-circular object must appear in both places, NOT as [Circular]
    expect(result.first).toEqual({ id: 'item-1', token: '[REDACTED]' });
    expect(result.second).toEqual({ id: 'item-1', token: '[REDACTED]' });
    expect((result.nested as Record<string, unknown>).authorization).toBe(
      '[REDACTED]',
    );
    expect((result.nested as Record<string, unknown>).password).toBe(
      '[REDACTED]',
    );
    expect((result.nested as Record<string, unknown>).safe).toBe('keep-me');
    expect(result.audio).toBe('[Binary 4 bytes]');
    expect(result.self).toBe('[Circular]');
  });

  it('truncates payloads exceeding 4KB cleanly and reports exact original_bytes', () => {
    const largeText = '你'.repeat(2000); // 6000 UTF-8 bytes
    const result = serializeAndTruncate(largeText, DEFAULT_MAX_PAYLOAD_BYTES);

    expect(result.truncated).toBe(true);
    expect(result.originalBytes).toBe(6000);
    expect(result.serialized.endsWith('...[TRUNCATED]')).toBe(true);
    expect(result.serialized.includes('\uFFFD')).toBe(false);
  });

  it('keeps small payloads intact without truncation', () => {
    const result = serializeAndTruncate({ query: 'hello', secret: 'xyz' });
    expect(result.truncated).toBe(false);
    expect(result.serialized).toBe('{"query":"hello","secret":"[REDACTED]"}');
    expect(result.originalBytes).toBe(
      Buffer.byteLength(result.serialized, 'utf8'),
    );
  });

  it('hashes prompt/soul content deterministically to 12 hex chars', () => {
    const h1 = hashContent('CORE SOUL v1');
    const h2 = hashContent('CORE SOUL v1');
    const h3 = hashContent('CORE SOUL v2');

    expect(h1).toMatch(/^[0-9a-f]{12}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('gates raw content capture behind NEEKO_TRACE_CAPTURE_CONTENT', () => {
    expect(shouldCaptureContent({})).toBe(false);
    expect(shouldCaptureContent({ NEEKO_TRACE_CAPTURE_CONTENT: '0' })).toBe(
      false,
    );
    expect(shouldCaptureContent({ NEEKO_TRACE_CAPTURE_CONTENT: '1' })).toBe(
      true,
    );
    expect(shouldCaptureContent({ NEEKO_TRACE_CAPTURE_CONTENT: 'true' })).toBe(
      true,
    );
  });

  it('redacts Daytona, InstaBox, Model-Gateway, Google Key A/B, callback HMAC JSON, and takeoverUrl/OAuth secrets', () => {
    const objResult = redactValue({
      NEEKO_MODEL_PROXY_TOKEN: 'proxy-secret-value-1',
      NEEKO_MCP_CALLBACK_SECRETS_JSON: '{"worker-a":"hmac-secret-a","worker-b":"hmac-secret-b"}',
      NEEKO_GOOGLE_KEY_A: 'AIzaSyDummyGoogleKeyA12345678901234',
      NEEKO_GOOGLE_KEY_B: 'raw-unprefixed-google-key-b',
      'x-neeko-model-proxy-token': 'header-proxy-secret-2',
      'x-goog-api-key': 'header-google-key-3',
      takeoverUrl:
        'https://box.simular.ai/live/box-9?token=sim_takeover_secret_1&oauth_code=code_99&view=interactive',
      oauthCallback:
        'https://box.simular.ai/oauth/cb?code=oauth_cb_code_77&access_token=ya29.a0ARrdaM8_oauth_access_1234567&refresh_token=1//0gRefreshSecretToken123456789012#id_token=jwt_frag_88&state=ok',
      tokensNote:
        'dtn_live_1234567890abcdef ibp_priv_port_abcdef12 ibk_org_key_abcdef12 Basic dXNlcjpzZWNyZXQ=',
      envDump:
        'NEEKO_MODEL_PROXY_TOKEN=env_proxy_99 NEEKO_GOOGLE_KEY_A=key_a_val NEEKO_GOOGLE_KEY_B="key b val" ' +
        'NEEKO_MCP_CALLBACK_SECRETS_JSON={"worker-a":"sec-a","worker-b":"sec-b"} ' +
        'x-neeko-model-proxy-token: hdr_proxy_88',
      truncatedJson: '{"NEEKO_GOOGLE_KEY_A":"trunc_key_a_val","NEEKO_MODEL_PROXY_TOKEN":"trunc_proxy_val"...',
      safe: {
        hostId: 'worker-a',
        boxType: 'instabox',
        input_tokens: 512,
        output_tokens: 128,
      },
    }) as Record<string, unknown>;

    expect(objResult.NEEKO_MODEL_PROXY_TOKEN).toBe('[REDACTED]');
    expect(objResult.NEEKO_MCP_CALLBACK_SECRETS_JSON).toBe('[REDACTED]');
    expect(objResult.NEEKO_GOOGLE_KEY_A).toBe('[REDACTED]');
    expect(objResult.NEEKO_GOOGLE_KEY_B).toBe('[REDACTED]');
    expect(objResult['x-neeko-model-proxy-token']).toBe('[REDACTED]');
    expect(objResult['x-goog-api-key']).toBe('[REDACTED]');
    expect(objResult.takeoverUrl).toBe(
      'https://box.simular.ai/live/box-9?token=[REDACTED]&oauth_code=[REDACTED]&view=interactive',
    );
    expect(objResult.oauthCallback).toBe(
      'https://box.simular.ai/oauth/cb?code=[REDACTED]&access_token=[REDACTED]&refresh_token=[REDACTED]#id_token=[REDACTED]&state=ok',
    );
    expect(objResult.tokensNote).toBe('[REDACTED] [REDACTED] [REDACTED] Basic [REDACTED]');
    expect(objResult.envDump).toBe(
      'NEEKO_MODEL_PROXY_TOKEN=[REDACTED] NEEKO_GOOGLE_KEY_A=[REDACTED] NEEKO_GOOGLE_KEY_B=[REDACTED] ' +
        'NEEKO_MCP_CALLBACK_SECRETS_JSON=[REDACTED] x-neeko-model-proxy-token: [REDACTED]',
    );
    expect(objResult.truncatedJson).toBe(
      '{"NEEKO_GOOGLE_KEY_A":"[REDACTED]","NEEKO_MODEL_PROXY_TOKEN":"[REDACTED]"...',
    );
    expect(objResult.safe).toEqual({
      hostId: 'worker-a',
      boxType: 'instabox',
      input_tokens: 512,
      output_tokens: 128,
    });

    // Span-level top keys must also be masked by key pattern while preserving token metrics.
    const spanAttrs = redactSpanAttributes({
      'x-neeko-model-proxy-token': 'raw-span-proxy-token',
      'neeko.env.NEEKO_GOOGLE_KEY_A': 'raw-span-google-key',
      'neeko.env.NEEKO_MCP_CALLBACK_SECRETS_JSON': '{"worker-a":"hmac-a"}',
      'gen_ai.usage.input_tokens': 42,
      'neeko.host_id': 'worker-a',
      'neeko.quota.lane_id': 'text.reason::gemini-3.8-flash::google-a',
    });
    expect(spanAttrs['x-neeko-model-proxy-token']).toBe('[REDACTED]');
    expect(spanAttrs['neeko.env.NEEKO_GOOGLE_KEY_A']).toBe('[REDACTED]');
    expect(spanAttrs['neeko.env.NEEKO_MCP_CALLBACK_SECRETS_JSON']).toBe('[REDACTED]');
    expect(spanAttrs['gen_ai.usage.input_tokens']).toBe(42);
    expect(spanAttrs['neeko.host_id']).toBe('worker-a');
    expect(spanAttrs['neeko.quota.lane_id']).toBe('text.reason::gemini-3.8-flash::google-a');

    // Redaction must stay strictly idempotent on repeated calls.
    const once = redactString(String(objResult.envDump));
    expect(once).toBe(objResult.envDump);
    expect(redactString(String(objResult.takeoverUrl))).toBe(objResult.takeoverUrl);
  });
});
