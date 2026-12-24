import { acquireTestLease } from './test-lease.js';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { RemoteTaskCoordinator } from '../remote-task-coordinator.js';
import {
  GitHubPullRequestPort,
  McpSelfDevExecutionPort,
  type SelfDevControlPlanePort,
} from '../self-evo-adapters.js';

const NOW = '2026-12-14T00:00:00.000Z';

class FakeControlPlane implements SelfDevControlPlanePort {
  public readonly calls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  private readonly statuses: Array<Record<string, unknown>>;

  constructor(
    private readonly submitResponse: Record<string, unknown>,
    statuses: Array<Record<string, unknown>>,
  ) {
    this.statuses = [...statuses];
  }

  public async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string; structured?: Record<string, unknown> }> {
    this.calls.push({ toolName, args });
    if (toolName === 'tasks.submit') {
      return { isError: false, text: JSON.stringify(this.submitResponse) };
    }
    if (toolName === 'tasks.status') {
      const next = this.statuses.shift() ?? this.statuses[this.statuses.length - 1] ?? {};
      return { isError: false, text: JSON.stringify(next) };
    }
    return { isError: true, text: `unexpected control tool ${toolName}` };
  }
}

function submitResponse(jobId = 'job_1', runId = 'run_1'): Record<string, unknown> {
  return {
    jobId,
    requestId: `self_dev:${runId}`,
    status: 'queued',
    acceptedAt: NOW,
  };
}

function statusResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    jobId: 'job_1',
    status: 'running',
    summary: 'Editing files',
    artifactRefs: [],
    updatedAt: NOW,
    ...overrides,
  };
}

const stores: SqliteBrainStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function makeCoordinator(control: SelfDevControlPlanePort): RemoteTaskCoordinator {
  const store = new SqliteBrainStore({ dbPath: ':memory:' });
  store.init();
  acquireTestLease(store);
  stores.push(store);
  return new RemoteTaskCoordinator({
    brainStore: store,
    mcpPlugin: control,
    hostId: 'neeko-pc',
  });
}

function selfDevRequest(runId = 'run_1') {
  return {
    runId,
    branchName: `neeko-evo/${runId}`,
    mode: 'self_dev' as const,
    workspaceMode: 'git_worktree' as const,
    targetPaths: [] as string[],
    summary: 'x',
    budgetUsdMicros: 1_000_000,
  };
}

describe('McpSelfDevExecutionPort', () => {
  it('submits a real self_dev git_worktree job and returns host worktree + branch metadata', async () => {
    const control = new FakeControlPlane(submitResponse(), [
      statusResponse({
        workspaceDir: '/workspace/wt-job_1',
        worktreeBranch: 'neeko-evo/job_1',
      }),
    ]);
    const port = new McpSelfDevExecutionPort({
      controlPlane: control,
      coordinator: makeCoordinator(control),
    });

    const result = await port.startSelfDev({
      runId: 'run_1',
      branchName: 'neeko-evo/run_1',
      mode: 'self_dev',
      workspaceMode: 'git_worktree',
      targetPaths: ['apps/brain/src/self-evo-orchestrator.ts'],
      summary: 'Tighten the diff gate',
      budgetUsdMicros: 2_500_000,
    });

    expect(result).toEqual({
      jobId: 'job_1',
      worktreePath: '/workspace/wt-job_1',
      branchName: 'neeko-evo/job_1',
    });

    const submit = control.calls[0];
    expect(submit?.toolName).toBe('tasks.submit');
    expect(submit?.args).toMatchObject({
      requestId: 'self_dev:run_1',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {
        role: 'self_dev',
        workspaceMode: 'git_worktree',
        budgetUsd: 2.5,
        targetPaths: ['apps/brain/src/self-evo-orchestrator.ts'],
      },
    });
    expect(String((submit?.args['arguments'] as Record<string, unknown>)['prompt'])).toContain(
      'Tighten the diff gate',
    );
    expect(control.calls[1]?.toolName).toBe('tasks.status');
    expect(control.calls[1]?.args).toEqual({ jobId: 'job_1' });
  });

  it('fails closed when the host never exposes a worktree isolation receipt', async () => {
    let t = 0;
    const control = new FakeControlPlane(submitResponse(), [statusResponse()]);
    const port = new McpSelfDevExecutionPort({
      controlPlane: control,
      coordinator: makeCoordinator(control),
      startTimeoutMs: 1_000,
      now: () => (t += 1_000),
      sleep: async () => undefined,
    });

    await expect(
      port.startSelfDev({
        runId: 'run_1',
        branchName: 'neeko-evo/run_1',
        mode: 'self_dev',
        workspaceMode: 'git_worktree',
        targetPaths: [],
        summary: 'x',
        budgetUsdMicros: 1_000_000,
      }),
    ).rejects.toThrow('self_dev_worktree_timeout');
  });

  it('surfaces a failed self_dev job without inventing a worktree path', async () => {
    const control = new FakeControlPlane(submitResponse(), [
      statusResponse({ status: 'failed', errorMessage: 'model_error' }),
    ]);
    const port = new McpSelfDevExecutionPort({
      controlPlane: control,
      coordinator: makeCoordinator(control),
    });

    await expect(
      port.startSelfDev({
        runId: 'run_1',
        branchName: 'neeko-evo/run_1',
        mode: 'self_dev',
        workspaceMode: 'git_worktree',
        targetPaths: [],
        summary: 'x',
        budgetUsdMicros: 1_000_000,
      }),
    ).rejects.toThrow('self_dev_failed: model_error');
  });

  it('rejects an invalid status response instead of returning an unverified worktree', async () => {
    const control = new FakeControlPlane(submitResponse(), [
      statusResponse({ status: 'not_a_real_status', workspaceDir: '/workspace/unverified' }),
    ]);
    const port = new McpSelfDevExecutionPort({
      controlPlane: control,
      coordinator: makeCoordinator(control),
    });

    await expect(port.startSelfDev(selfDevRequest())).rejects.toThrow(
      'self_dev_status_invalid',
    );
  });
});

interface CapturedRequest {
  readonly url: string;
  readonly init: NonNullable<Parameters<typeof fetch>[1]>;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeFetch(
  handler: (url: string) => Response,
): { fetchImpl: typeof fetch; calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const fetchImpl = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function openPrRequest(overrides: Partial<Parameters<GitHubPullRequestPort['openPullRequest']>[0]> = {}) {
  return {
    runId: 'run_1',
    branchName: 'neeko-evo/job_1',
    baseBranch: 'main' as const,
    title: 'self-evo: tighten diff gate',
    body: '## Summary\n- bounded change',
    tier: 'L2' as const,
    changedPaths: ['apps/brain/src/self-evo-orchestrator.ts'],
    ...overrides,
  };
}

describe('GitHubPullRequestPort', () => {
  it('opens a real PR with auth headers and the self-evo branch', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(201, {
        number: 42,
        html_url: 'https://github.com/cs1lion/Neeko/pull/42',
        state: 'open',
      }),
    );
    const port = new GitHubPullRequestPort({
      repo: 'cs1lion/Neeko',
      token: 'test-token',
      fetchImpl,
      apiBaseUrl: 'https://api.github.test',
    });

    const result = await port.openPullRequest(openPrRequest());

    expect(result).toEqual({
      prNumber: 42,
      prUrl: 'https://github.com/cs1lion/Neeko/pull/42',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.github.test/repos/cs1lion/Neeko/pulls');
    expect(calls[0]?.init.method).toBe('POST');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer test-token');
    expect(headers['x-github-api-version']).toBe('2022-11-28');
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      head: 'neeko-evo/job_1',
      base: 'main',
      draft: false,
      title: 'self-evo: tighten diff gate',
    });
  });

  it('is idempotent: reuses the existing open PR on GitHub 422 already-exists', async () => {
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.includes('/pulls?')) {
        return jsonResponse(200, [
          { number: 7, html_url: 'https://github.com/cs1lion/Neeko/pull/7' },
        ]);
      }
      return jsonResponse(422, { message: 'A pull request already exists for cs1lion:neeko-evo/job_1.' });
    });
    const port = new GitHubPullRequestPort({
      repo: 'cs1lion/Neeko',
      token: 'test-token',
      fetchImpl,
      apiBaseUrl: 'https://api.github.test',
    });

    const result = await port.openPullRequest(openPrRequest());

    expect(result.prNumber).toBe(7);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toContain('state=open');
    expect(calls[1]?.url).toContain('head=cs1lion%3Aneeko-evo%2Fjob_1');
  });

  it('marks L3 PRs as draft', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(201, {
        number: 9,
        html_url: 'https://github.com/cs1lion/Neeko/pull/9',
      }),
    );
    const port = new GitHubPullRequestPort({
      repo: 'cs1lion/Neeko',
      token: 'test-token',
      fetchImpl,
      apiBaseUrl: 'https://api.github.test',
    });

    await port.openPullRequest(openPrRequest({ tier: 'L3' }));

    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body['draft']).toBe(true);
  });

  it('refuses main and non-self-evo branches before any network call', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(500, {}));
    const port = new GitHubPullRequestPort({
      repo: 'cs1lion/Neeko',
      token: 'test-token',
      fetchImpl,
      apiBaseUrl: 'https://api.github.test',
    });

    await expect(port.openPullRequest(openPrRequest({ branchName: 'main' }))).rejects.toThrow(
      'pr_branch_not_self_evo',
    );
    await expect(
      port.openPullRequest(openPrRequest({ branchName: 'feature/manual' })),
    ).rejects.toThrow('pr_branch_not_self_evo');
    expect(calls).toHaveLength(0);
  });

  it('redacts the token from surfaced API errors', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(403, { message: 'Resource not accessible' }));
    const port = new GitHubPullRequestPort({
      repo: 'cs1lion/Neeko',
      token: 'super-secret-token',
      fetchImpl,
      apiBaseUrl: 'https://api.github.test',
    });

    await expect(port.openPullRequest(openPrRequest())).rejects.toThrow(
      'github_pr_failed: HTTP 403 Resource not accessible',
    );
    await expect(port.openPullRequest(openPrRequest())).rejects.not.toThrow('super-secret-token');
  });
});