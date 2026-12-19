import { describe, expect, it } from 'vitest';
import {
  ExecutionGitReceiptSchema,
  ExecutionVerificationReceiptSchema,
  InboxEventSourceSchema,
  REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE,
  RemoteTaskControlAckSchema,
  RemoteTaskEventSchema,
  RemoteTaskSchema,
  RemoteTaskStatusOutputSchema,
  RemoteTaskSubmitInputSchema,
  RemoteTaskUsageSchema,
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

  it('validates ExecutionVerificationReceipt and attaches it optionally to completed events, status, and RemoteTask', () => {
    expect(REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE.L1).toEqual(['ci_hygiene']);
    expect(REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE.L2).toEqual([
      'ci_hygiene',
      'typecheck',
      'lint_arch',
      'eval_unit',
    ]);
    expect(REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE.L3).toEqual([
      'ci_hygiene',
      'typecheck',
      'lint_arch',
      'eval_unit',
      'verify_closure',
    ]);

    const validVerify = {
      jobId: 'job_b4b_1',
      requestId: 'self_dev:evo_1',
      workspaceDir: '/workspace/wt-job_b4b_1',
      branchName: 'neeko-evo/job_b4b_1',
      headCommit: 'b'.repeat(40),
      profile: 'L1' as const,
      commands: [
        {
          id: 'ci_hygiene' as const,
          command: 'node scripts/ci/check-hygiene.mjs',
          passed: true,
          exitCode: 0,
          timedOut: false,
          startedAt: '2026-12-19T00:00:00.000Z',
          endedAt: '2026-12-19T00:00:01.000Z',
          durationMs: 1_000,
          outputTail: 'hygiene ok',
        },
      ],
      passedCount: 1,
      totalCount: 1,
      passed: true,
      postVerifyHeadCommit: 'b'.repeat(40),
      postVerifyWorktreeClean: true,
      collectedAt: '2026-12-19T00:00:01.000Z',
    };

    const parsed = ExecutionVerificationReceiptSchema.parse(validVerify);
    expect(parsed.commands[0]?.id).toBe('ci_hygiene');

    // Rejects unknown command ID or bad SHA or empty commands
    expect(() =>
      ExecutionVerificationReceiptSchema.parse({
        ...validVerify,
        headCommit: 'bad-sha',
      }),
    ).toThrow();
    expect(() =>
      ExecutionVerificationReceiptSchema.parse({
        ...validVerify,
        commands: [],
      }),
    ).toThrow();
    expect(() =>
      ExecutionVerificationReceiptSchema.parse({
        ...validVerify,
        commands: [{ ...validVerify.commands[0], id: 'arbitrary_shell' }],
      }),
    ).toThrow();

    const completedWithVerify = RemoteTaskEventSchema.parse({
      eventId: 'evt_b4b_1',
      jobId: 'job_b4b_1',
      requestId: 'self_dev:evo_1',
      hostId: 'neeko-pc-1',
      timestamp: '2026-12-19T00:00:02.000Z',
      kind: 'completed',
      summary: 'verified',
      verificationReceipt: validVerify,
    });
    if (completedWithVerify.kind === 'completed') {
      expect(completedWithVerify.verificationReceipt?.passed).toBe(true);
    }

    const statusWithVerify = RemoteTaskStatusOutputSchema.parse({
      jobId: 'job_b4b_1',
      status: 'completed',
      summary: 'verified',
      verificationReceipt: validVerify,
      updatedAt: '2026-12-19T00:00:02.000Z',
    });
    expect(statusWithVerify.verificationReceipt?.profile).toBe('L1');

    const taskWithVerify = RemoteTaskSchema.parse({
      jobId: 'job_b4b_1',
      requestId: 'self_dev:evo_1',
      hostId: 'neeko-pc-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'completed',
      verificationReceipt: validVerify,
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:02.000Z',
    });
    expect(taskWithVerify.verificationReceipt?.postVerifyWorktreeClean).toBe(true);
  });

  it('validates RemoteTaskUsage across task, events, status, and control ack alongside B4a/B4b receipts', () => {
    const usage = RemoteTaskUsageSchema.parse({
      costUsdMicros: 320,
      inputTokens: 1_200,
      outputTokens: 450,
    });
    expect(usage).toEqual({ costUsdMicros: 320, inputTokens: 1_200, outputTokens: 450 });
    expect(() =>
      RemoteTaskUsageSchema.parse({ costUsdMicros: -1, inputTokens: 0, outputTokens: 0 }),
    ).toThrow();

    const progress = RemoteTaskEventSchema.parse({
      eventId: 'evt_u1',
      jobId: 'job_u1',
      requestId: 'req_u1',
      hostId: 'neeko-pc',
      timestamp: '2026-12-19T00:00:00.000Z',
      kind: 'progress',
      summary: 'step 1',
      ...usage,
    });
    expect(progress).toMatchObject(usage);

    const cancelled = RemoteTaskEventSchema.parse({
      eventId: 'evt_u2',
      jobId: 'job_u1',
      requestId: 'req_u1',
      hostId: 'neeko-pc',
      timestamp: '2026-12-19T00:00:01.000Z',
      kind: 'cancelled',
      reason: 'owner cancelled',
      artifactRefs: [{ kind: 'log', label: 'log', uri: 'file:///tmp/log.txt' }],
      ...usage,
    });
    if (cancelled.kind === 'cancelled') {
      expect(cancelled.artifactRefs).toHaveLength(1);
      expect(cancelled.costUsdMicros).toBe(320);
    }

    const ack = RemoteTaskControlAckSchema.parse({
      jobId: 'job_u1',
      accepted: true,
      status: 'cancelled',
      ...usage,
    });
    expect(ack).toMatchObject(usage);

    const status = RemoteTaskStatusOutputSchema.parse({
      jobId: 'job_u1',
      status: 'running',
      summary: 'running',
      ...usage,
      updatedAt: '2026-12-19T00:00:02.000Z',
    });
    expect(status).toMatchObject(usage);
  });
});
