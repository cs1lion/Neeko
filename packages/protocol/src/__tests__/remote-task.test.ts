import { describe, expect, it } from 'vitest';
import {
  ExecutionGitReceiptSchema,
  InboxEventSourceSchema,
  RemoteTaskControlAckSchema,
  RemoteTaskEventSchema,
  RemoteTaskSchema,
  RemoteTaskStatusOutputSchema,
  RemoteTaskSubmitInputSchema,
  canTransitionRemoteTaskStatus,
  isTerminalRemoteTaskStatus,
  remoteTaskEventKindToStatus,
} from '../index.js';

describe('remote-task protocol', () => {
  it('accepts mcp_host as an InboxEventSource', () => {
    expect(InboxEventSourceSchema.parse('mcp_host')).toBe('mcp_host');
  });

  it('validates RemoteTask with defaults', () => {
    const task = RemoteTaskSchema.parse({
      jobId: 'job_001',
      requestId: 'req_001',
      hostId: 'neeko-pc-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    });

    expect(task.summary).toBe('');
    expect(task.artifactRefs).toEqual([]);
  });

  it('enforces state transitions and blocks terminal rollback', () => {
    expect(canTransitionRemoteTaskStatus('queued', 'running')).toBe(true);
    expect(canTransitionRemoteTaskStatus('running', 'waiting_approval')).toBe(true);
    expect(canTransitionRemoteTaskStatus('waiting_approval', 'running')).toBe(true);
    expect(canTransitionRemoteTaskStatus('running', 'completed')).toBe(true);

    // 乱序回调不得覆盖终态
    expect(isTerminalRemoteTaskStatus('completed')).toBe(true);
    expect(canTransitionRemoteTaskStatus('completed', 'running')).toBe(false);
    expect(canTransitionRemoteTaskStatus('completed', 'failed')).toBe(false);
    expect(canTransitionRemoteTaskStatus('failed', 'running')).toBe(false);
    expect(canTransitionRemoteTaskStatus('cancelled', 'completed')).toBe(false);
  });

  it('parses discriminated RemoteTaskEvent and maps event kind to status', () => {
    const evt = RemoteTaskEventSchema.parse({
      eventId: 'evt_1',
      jobId: 'job_001',
      requestId: 'req_001',
      hostId: 'neeko-pc-1',
      timestamp: '2026-11-28T00:01:00.000Z',
      kind: 'need_approval',
      actionType: 'browser.post_reply',
      target: 'x.com/@neeko',
      summary: '准备发布回复',
      riskLevel: 'high',
    });

    expect(evt.kind).toBe('need_approval');
    expect(remoteTaskEventKindToStatus(evt.kind)).toBe('waiting_approval');
  });

  it('round-trips every RemoteTaskEvent kind and maps each to its status', () => {
    const base = {
      eventId: 'evt_x',
      jobId: 'job_001',
      requestId: 'req_001',
      hostId: 'neeko-pc-1',
      timestamp: '2026-11-28T00:02:00.000Z',
    };

    const cases: Array<Record<string, unknown>> = [
      { ...base, kind: 'progress', summary: 'running tests' },
      { ...base, kind: 'completed', summary: 'PR created' },
      { ...base, kind: 'failed', errorMessage: 'sandbox OOM' },
      { ...base, kind: 'cancelled', reason: 'owner cancelled' },
    ];

    const expected = ['running', 'completed', 'failed', 'cancelled'];
    cases.forEach((payload, index) => {
      const evt = RemoteTaskEventSchema.parse(payload);
      expect(remoteTaskEventKindToStatus(evt.kind)).toBe(expected[index]);
    });
  });

  it('rejects RemoteTaskEvent payloads missing required discriminant fields', () => {
    expect(() =>
      RemoteTaskEventSchema.parse({
        eventId: 'evt_bad',
        jobId: 'job_001',
        requestId: 'req_001',
        hostId: 'neeko-pc-1',
        timestamp: '2026-11-28T00:03:00.000Z',
        kind: 'completed',
      }),
    ).toThrow();
  });

  it('applies defaults to submit input and validates control acks', () => {
    const submit = RemoteTaskSubmitInputSchema.parse({
      requestId: 'req_002',
      toolName: 'coding.run_task',
      domain: 'general',
    });
    expect(submit.arguments).toEqual({});

    const ack = RemoteTaskControlAckSchema.parse({
      jobId: 'job_002',
      accepted: true,
      status: 'queued',
    });
    expect(ack.accepted).toBe(true);
  });

  it('validates ExecutionGitReceipt and attaches it optionally to completed events, status, and RemoteTask', () => {
    const validReceipt = {
      jobId: 'job_b4a_1',
      requestId: 'self_dev:evo_1',
      workspaceDir: '/workspace/wt-job_b4a_1',
      branchName: 'neeko-evo/job_b4a_1',
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      worktreeClean: true,
      dirtyPaths: [],
      changedPaths: ['docs/README.md', 'docs/中文 笔记.md'],
      symlinkPaths: [],
      collectedAt: '2026-12-18T16:00:00.000Z',
    };

    const parsedReceipt = ExecutionGitReceiptSchema.parse(validReceipt);
    expect(parsedReceipt.changedPaths).toEqual(['docs/README.md', 'docs/中文 笔记.md']);

    // Rejects non-40-char or non-hex SHAs
    expect(() =>
      ExecutionGitReceiptSchema.parse({ ...validReceipt, baseCommit: 'shortsha' }),
    ).toThrow();
    expect(() =>
      ExecutionGitReceiptSchema.parse({ ...validReceipt, headCommit: 'g'.repeat(40) }),
    ).toThrow();

    // Completed event & status output accept gitReceipt and remain backward compatible without it
    const completedWithReceipt = RemoteTaskEventSchema.parse({
      eventId: 'evt_b4a_1',
      jobId: 'job_b4a_1',
      requestId: 'self_dev:evo_1',
      hostId: 'neeko-pc-1',
      timestamp: '2026-12-18T16:00:01.000Z',
      kind: 'completed',
      summary: 'done',
      gitReceipt: validReceipt,
    });
    expect(completedWithReceipt.kind).toBe('completed');
    if (completedWithReceipt.kind === 'completed') {
      expect(completedWithReceipt.gitReceipt?.headCommit).toBe('b'.repeat(40));
    }

    const statusWithReceipt = RemoteTaskStatusOutputSchema.parse({
      jobId: 'job_b4a_1',
      status: 'completed',
      summary: 'done',
      workspaceDir: '/workspace/wt-job_b4a_1',
      worktreeBranch: 'neeko-evo/job_b4a_1',
      gitReceipt: validReceipt,
      updatedAt: '2026-12-18T16:00:01.000Z',
    });
    expect(statusWithReceipt.gitReceipt?.worktreeClean).toBe(true);

    const legacyStatus = RemoteTaskStatusOutputSchema.parse({
      jobId: 'job_legacy',
      status: 'completed',
      summary: 'done',
      updatedAt: '2026-12-18T16:00:01.000Z',
    });
    expect(legacyStatus.gitReceipt).toBeUndefined();

    const taskWithReceipt = RemoteTaskSchema.parse({
      jobId: 'job_b4a_1',
      requestId: 'self_dev:evo_1',
      hostId: 'neeko-pc-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'completed',
      gitReceipt: validReceipt,
      createdAt: '2026-12-18T15:55:00.000Z',
      updatedAt: '2026-12-18T16:00:01.000Z',
    });
    expect(taskWithReceipt.gitReceipt?.baseCommit).toBe('a'.repeat(40));
  });
});
