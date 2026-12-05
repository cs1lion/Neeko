import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SpanStatusCode } from '@opentelemetry/api';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import { Resource } from '@opentelemetry/resources';
import {
  SimpleSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTR, SPAN_NAMES } from '../constants.js';
import { RedactingSpanProcessor } from '../init.js';
import { JsonlSpanExporter, type JsonlSpanRecord } from '../jsonl-exporter.js';

/** Stands in for the OTLP sink: captures exactly what the exporter would send. */
class CapturingOtlpLikeExporter implements SpanExporter {
  public readonly spans: ReadableSpan[] = [];

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    this.spans.push(...spans);
    resultCallback({ code: ExportResultCode.SUCCESS });
  }

  async shutdown(): Promise<void> {}
  async forceFlush(): Promise<void> {}
}

const SECRETS = {
  apiKey: 'sk-proj-abcdef1234567890',
  email: 'owner@example.com',
  phone: '13800138000',
  idCard: '11010519900307887X',
  bankCard: '4111111111111111',
  unionPayCard: '6222021234567894',
};
const SNOWFLAKE_ID = '1858829401928374650';
const KNOWN_IIN_NON_LUHN = '6222021234567890';
const UNKNOWN_IIN_VALID_LUHN = '7100000000000004';
const UNIX_MS_TIMESTAMP = '1733356800000';

describe('RedactingSpanProcessor — single redaction gate for JSONL + OTLP (#77)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scrubs attributes, status.message, events and links on both sinks without touching long ids', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-redact-'));
    tempDirs.push(traceDir);

    const jsonl = new JsonlSpanExporter({ traceDir, dateProvider: () => '2026-12-03' });
    const otlpLike = new CapturingOtlpLikeExporter();
    const provider = new NodeTracerProvider({
      resource: new Resource({ [ATTR_SERVICE_NAME]: 'neeko-brain' }),
      spanProcessors: [
        new RedactingSpanProcessor(new SimpleSpanProcessor(jsonl)),
        new RedactingSpanProcessor(new SimpleSpanProcessor(otlpLike)),
      ],
    });

    const tracer = provider.getTracer('redaction-test');
    const span = tracer.startSpan(SPAN_NAMES.GEN_AI_CHAT, {
      attributes: {
        'neeko.test.api_key': SECRETS.apiKey,
        'neeko.test.email': SECRETS.email,
        'neeko.test.phone': SECRETS.phone,
        'neeko.test.id_card': SECRETS.idCard,
        'neeko.test.bank_card': SECRETS.bankCard,
        'neeko.test.unionpay_card': SECRETS.unionPayCard,
        'neeko.test.snowflake_id': SNOWFLAKE_ID,
        'neeko.test.known_iin_non_luhn': KNOWN_IIN_NON_LUHN,
        'neeko.test.unknown_iin_luhn': UNKNOWN_IIN_VALID_LUHN,
        'neeko.test.unix_ms': UNIX_MS_TIMESTAMP,
        [ATTR.NEEKO_TOOL_ARGS]: JSON.stringify({ token: 'secret-token', note: SECRETS.email }),
        [ATTR.NEEKO_TOOL_RESULT]: JSON.stringify({
          contact: SECRETS.email,
          card: SECRETS.unionPayCard,
          ok: true,
        }),
      },
      links: [
        {
          context: {
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            spanId: '00f067aa0ba902b7',
            traceFlags: 1,
            isRemote: true,
          },
          attributes: { 'neeko.link.email': SECRETS.email },
        },
      ],
    });
    span.setStatus({ code: SpanStatusCode.ERROR, message: `failed for ${SECRETS.email}` });
    span.recordException(new Error(`boom for ${SECRETS.phone}`));
    span.addEvent('neeko.approval.proposed', { 'neeko.approval.target': SECRETS.email });
    span.end();

    await provider.forceFlush();
    await jsonl.forceFlush();
    await provider.shutdown();

    // --- JSONL sink -----------------------------------------------------------
    const rawJsonl = readFileSync(path.join(traceDir, '2026-12-03-neeko-brain.jsonl'), 'utf8');
    const lines = rawJsonl.trim().split('\n');
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '') as JsonlSpanRecord;

    for (const secret of Object.values(SECRETS)) {
      expect(rawJsonl).not.toContain(secret);
    }
    expect(record.attributes['neeko.test.api_key']).toBe('[REDACTED]');
    expect(record.attributes['neeko.test.email']).toBe('[REDACTED_EMAIL]');
    expect(record.attributes['neeko.test.phone']).toBe('[REDACTED_PHONE]');
    expect(record.attributes['neeko.test.id_card']).toBe('[REDACTED_ID_CARD]');
    expect(record.attributes['neeko.test.bank_card']).toBe('[REDACTED_BANK_CARD]');
    expect(record.attributes['neeko.test.unionpay_card']).toBe('[REDACTED_BANK_CARD]');
    expect(record.attributes['neeko.test.snowflake_id']).toBe(SNOWFLAKE_ID);
    expect(record.attributes['neeko.test.known_iin_non_luhn']).toBe(KNOWN_IIN_NON_LUHN);
    expect(record.attributes['neeko.test.unknown_iin_luhn']).toBe(UNKNOWN_IIN_VALID_LUHN);
    expect(record.attributes['neeko.test.unix_ms']).toBe(UNIX_MS_TIMESTAMP);
    expect(String(record.attributes[ATTR.NEEKO_TOOL_ARGS])).toContain('[REDACTED]');
    expect(String(record.attributes[ATTR.NEEKO_TOOL_ARGS])).not.toContain(SECRETS.email);
    expect(String(record.attributes[ATTR.NEEKO_TOOL_RESULT])).toContain('[REDACTED_EMAIL]');
    expect(String(record.attributes[ATTR.NEEKO_TOOL_RESULT])).toContain('[REDACTED_BANK_CARD]');
    expect(record.status.message).toBe('failed for [REDACTED_EMAIL]');
    expect(record.links[0]?.attributes?.['neeko.link.email']).toBe('[REDACTED_EMAIL]');
    expect(record.events.map((e) => e.name)).toEqual(['exception', 'neeko.approval.proposed']);
    expect(String(record.events[0]?.attributes['exception.message'])).toContain('[REDACTED_PHONE]');
    expect(String(record.events[0]?.attributes['exception.stacktrace'])).toContain('Error:');
    expect(String(record.events[0]?.attributes['exception.stacktrace'])).toContain(
      'redacting-span-processor.test.ts',
    );
    expect(String(record.events[0]?.attributes['exception.stacktrace'])).not.toContain(
      SECRETS.phone,
    );
    expect(record.events[1]?.attributes['neeko.approval.target']).toBe('[REDACTED_EMAIL]');

    // --- OTLP sink (mock) ----------------------------------------------------
    expect(otlpLike.spans).toHaveLength(1);
    const exported = otlpLike.spans[0];
    const serialized = JSON.stringify({
      attributes: exported?.attributes,
      status: exported?.status,
      events: exported?.events,
      links: exported?.links,
    });
    for (const secret of Object.values(SECRETS)) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('[REDACTED_EMAIL]');
    expect(serialized).toContain('[REDACTED_BANK_CARD]');
    expect(exported?.attributes['neeko.test.snowflake_id']).toBe(SNOWFLAKE_ID);
    expect(exported?.attributes['neeko.test.known_iin_non_luhn']).toBe(KNOWN_IIN_NON_LUHN);
    expect(exported?.attributes['neeko.test.unknown_iin_luhn']).toBe(UNKNOWN_IIN_VALID_LUHN);
    expect(exported?.attributes['neeko.test.unix_ms']).toBe(UNIX_MS_TIMESTAMP);
    expect(exported?.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
