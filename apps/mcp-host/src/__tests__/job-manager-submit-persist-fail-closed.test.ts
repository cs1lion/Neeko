import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodingRunnerAdapter, CodingRunnerContext, CodingRunnerResult } from '../coding-runner.js';
import { JobManager } from '../job-manager.js';

class CountingRunner implements CodingRunnerAdapter {
  public readonly runnerId = 't07-counting-runner';
  public started = 0;

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    this.started += 1;
    void ctx;
    return { summary: 'done', artifactRefs: [] };
  }

  async steer(): Promise<boolean> {
    return false;
  }
}

describe('T7 JobManager.submit persistSnapshot fail-closed', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t07-host-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects submit, rolls back jobs/index/queue, and does not start a runner when jobs.json cannot persist', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const runner = new CountingRunner();
    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('simulated disk failure'), { code: 'EIO' });
    });
    try {
      const manager = new JobManager({
        hostId: 'neeko-pc',
        runner,
        clock,
        stateDir: tmpDir,
        maxConcurrentJobs: 2,
      });

      expect(() =>
        manager.submit({
          requestId: 'req-persist-fail',
          toolName: 'coding.run_task',
          domain: 'coding',
          arguments: {},
        }),
      ).toThrow();
      expect(runner.started).toBe(0);

      // After storage recovers, the same requestId must not be poisoned by a
      // half-inserted in-memory job/index/queue entry.
      renameSpy.mockRestore();
      const accepted = manager.submit({
        requestId: 'req-persist-fail',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
      });
      expect(accepted.created).toBe(true);
      expect(accepted.requestId).toBe('req-persist-fail');
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(runner.started).toBe(1);
      manager.abortAll();
    } finally {
      renameSpy.mockRestore();
    }
  });
});