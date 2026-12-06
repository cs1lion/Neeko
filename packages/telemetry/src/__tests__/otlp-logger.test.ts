import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRateLimitedOtlpErrorLogger, initTelemetry } from '../init.js';

describe('createRateLimitedOtlpErrorLogger', () => {
  it('logs once per interval and reports suppressed failures', () => {
    let clock = 1_000;
    const warnings: string[] = [];
    const log = createRateLimitedOtlpErrorLogger('OTLP export failed', {
      intervalMs: 60_000,
      now: () => clock,
      warn: (message) => warnings.push(message),
    });

    log(new Error('connect ECONNREFUSED'));
    clock += 1_000;
    log(new Error('connect ECONNREFUSED'));
    expect(warnings).toHaveLength(1);

    clock += 60_000;
    log(new Error('connect ECONNREFUSED'));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('ECONNREFUSED');
    expect(warnings[1]).toContain('1 similar errors suppressed');
  });

  it('exports spans via OTLP/HTTP application/x-protobuf for Arize Phoenix compatibility', async () => {
    const requests: Array<{ url: string; contentType: string; bytes: number }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        requests.push({
          url: req.url ?? '',
          contentType: String(req.headers['content-type'] ?? ''),
          bytes: Buffer.concat(chunks).byteLength,
        });
        res.statusCode = 200;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-otlp-proto-'));
    try {
      const tel = initTelemetry({
        serviceName: 'neeko-test',
        traceDir,
        otlpEndpoint: `http://127.0.0.1:${addr.port}/v1/traces`,
        registerGlobal: false,
      });
      const span = tel.tracer.startSpan('neeko.test.otlp_proto');
      span.end();
      await tel.forceFlush();
      await tel.shutdown();

      expect(requests.length).toBeGreaterThanOrEqual(1);
      expect(requests[0]?.url).toBe('/v1/traces');
      expect(requests[0]?.contentType).toBe('application/x-protobuf');
      expect(requests[0]?.bytes).toBeGreaterThan(0);
    } finally {
      server.close();
      rmSync(traceDir, { recursive: true, force: true });
    }
  });
});
