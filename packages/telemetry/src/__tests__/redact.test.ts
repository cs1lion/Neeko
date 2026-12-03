import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_PAYLOAD_BYTES,
  hashContent,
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
});
