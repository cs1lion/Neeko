import {
  REMOTE_TASK_JOB_NOT_FOUND,
  RemoteTaskStatusOutputSchema,
  type RemoteTaskStatusOutput,
} from '@neeko/protocol';
import { parseControlPayload } from './http-utils.js';
import type { RemoteTaskCoordinator } from './remote-task-coordinator.js';
import type {
  SelfEvoExecutionPort,
  SelfEvoOpenPrRequest,
  SelfEvoOpenPrResult,
  SelfEvoPrPort,
  SelfEvoStartDevRequest,
  SelfEvoStartDevResult,
} from './self-evo-orchestrator.js';

/**
 * Live ports for `SelfEvoOrchestrator`.
 *
 * - `McpSelfDevExecutionPort` submits a `coding.run_task` job with
 *   `role: 'self_dev'` + `workspaceMode: 'git_worktree'` to the real
 *   SimulatorBox control plane, then reads the host-created worktree/branch
 *   from `tasks.status` (fail-closed when the isolation receipt is missing).
 * - `GitHubPullRequestPort` opens the PR-only result through GitHub REST,
 *   idempotently, without ever putting the token into logs or errors.
 */

export interface SelfDevControlPlanePort {
  invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
    options?: { readonly timeoutMs?: number; readonly traceparent?: string },
  ): Promise<{
    readonly isError: boolean;
    readonly text: string;
    readonly structured?: Record<string, unknown>;
  }>;
}

export interface McpSelfDevExecutionPortOptions {
  readonly controlPlane: SelfDevControlPlanePort;
  /** Same coordinator used by remote_task.*, callbacks and reconciliation. */
  readonly coordinator: Pick<RemoteTaskCoordinator, 'submitTask' | 'cancelTask'>;
  /** Task TTL for the remote self_dev job (default 24h). */
  readonly ttlMs?: number;
  /** How long to wait for the sandbox to create the git worktree (default 60s). */
  readonly startTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly onLog?: (line: string) => void;
}

const DEFAULT_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_START_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 500;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}


function buildSelfDevPrompt(req: SelfEvoStartDevRequest): string {
  const allowed =
    req.targetPaths.length > 0
      ? req.targetPaths.map((p) => `- ${p}`).join('\n')
      : '- (no explicit target paths; keep the diff minimal)';

  return [
    `You are the Self-Evo self_dev runner for run ${req.runId}.`,
    '',
    'Objective:',
    req.summary,
    '',
    'Allowed paths (the PR diff gate rejects anything else):',
    allowed,
    '',
    'Hard rules:',
    '- Work only inside the provided git worktree; never touch main.',
    '- Commit your changes on the self-evo branch created for this job.',
    '- Never merge, never push to main, never open or merge a pull request.',
    '- Run the relevant typecheck/tests before you finish.',
    '- End with a concise summary that lists every changed path.',
  ].join('\n');
}

export class McpSelfDevExecutionPort implements SelfEvoExecutionPort {
  private readonly controlPlane: SelfDevControlPlanePort;
  private readonly coordinator: Pick<RemoteTaskCoordinator, 'submitTask' | 'cancelTask'>;
  private readonly ttlMs: number;
  private readonly startTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly onLog?: (line: string) => void;

  constructor(options: McpSelfDevExecutionPortOptions) {
    this.controlPlane = options.controlPlane;
    this.coordinator = options.coordinator;
    this.ttlMs = Math.max(60_000, Math.floor(options.ttlMs ?? DEFAULT_TTL_MS));
    this.startTimeoutMs = Math.max(
      1_000,
      Math.floor(options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS),
    );
    this.pollIntervalMs = Math.max(50, Math.floor(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS));
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
    this.onLog = options.onLog;
  }

  public async startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult> {
    if (req.mode !== 'self_dev' || req.workspaceMode !== 'git_worktree') {
      throw new Error('self_dev_requires_git_worktree');
    }

    let submitted: { jobId: string };
    try {
      submitted = await this.coordinator.submitTask({
        requestId: `self_dev:${req.runId}`,
        toolName: 'coding.run_task',
        domain: 'coding',
        ttlMs: this.ttlMs,
        arguments: {
          prompt: buildSelfDevPrompt(req),
          role: 'self_dev',
          workspaceMode: 'git_worktree',
          ...(req.verificationProfile ? { verificationProfile: req.verificationProfile } : {}),
          budgetUsd: req.budgetUsdMicros / 1_000_000,
          targetPaths: [...req.targetPaths],
        },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`self_dev_submit_failed: ${message.slice(0, 300)}`);
    }
    const deadline = this.now() + this.startTimeoutMs;

    let lastStatus: RemoteTaskStatusOutput | null = null;

    try {
      for (;;) {
        const statusExec = await this.controlPlane.invokeControlTool('tasks.status', {
          jobId: submitted.jobId,
        });
        if (statusExec.isError) {
          throw new Error(`self_dev_status_failed: ${statusExec.text.slice(0, 300)}`);
        }

        const raw = parseControlPayload(statusExec);
        const parsed = RemoteTaskStatusOutputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`self_dev_status_invalid: ${parsed.error.message.slice(0, 300)}`);
        }

        lastStatus = parsed.data;
        if (lastStatus.errorMessage === REMOTE_TASK_JOB_NOT_FOUND) {
          throw new Error('self_dev_job_not_found');
        }
        if (lastStatus.status === 'failed' || lastStatus.status === 'cancelled') {
          throw new Error(
            `self_dev_${lastStatus.status}: ${lastStatus.errorMessage ?? lastStatus.summary ?? ''}`.slice(
              0,
              400,
            ),
          );
        }

        if (lastStatus.workspaceDir && lastStatus.workspaceDir.trim().length > 0) {
          break;
        }
        if (lastStatus.status === 'completed') {
          throw new Error('missing_worktree_isolation');
        }
        if (this.now() >= deadline) {
          throw new Error('self_dev_worktree_timeout');
        }
        await this.sleep(this.pollIntervalMs);
      }

      const worktreePath = lastStatus.workspaceDir?.trim() ?? '';
      if (worktreePath.length === 0) {
        throw new Error('missing_worktree_isolation');
      }
      this.onLog?.(
        `self_dev job=${submitted.jobId} worktree=${worktreePath} branch=${
          lastStatus.worktreeBranch ?? 'unknown'
        }`,
      );

      return {
        jobId: submitted.jobId,
        worktreePath,
        ...(lastStatus.worktreeBranch ? { branchName: lastStatus.worktreeBranch } : {}),
      };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.cancelFailedStartup(submitted.jobId, reason);
      throw err;
    }
  }

  private async cancelFailedStartup(jobId: string, reason: string): Promise<void> {
    try {
      const result = await this.coordinator.cancelTask(
        jobId,
        `self_dev_startup_failed:${reason}`.slice(0, 300),
      );
      if (!result.cancelled) {
        this.onLog?.(
          `self_dev startup cleanup did not settle job=${jobId}; reconciliation will retry`,
        );
      }
    } catch (err: unknown) {
      // Preserve the original startup error. An unconfirmed cancel leaves the
      // task active so callbacks/reconcile/TTL can still converge it.
      this.onLog?.(
        `self_dev startup cleanup failed for job=${jobId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

export interface GitHubPullRequestPortOptions {
  /** `owner/name`, e.g. `cs1lion/Neeko`. */
  readonly repo: string;
  readonly token: string;
  /** Must match the PR request's base branch (default `main`). */
  readonly baseBranch?: string;
  /** GitHub REST base, or an agentgateway `/github` route inside SimulatorBox. */
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  /** Only branches with this prefix may open a self-evo PR (default `neeko-evo/`). */
  readonly branchPrefix?: string;
  readonly draftForTiers?: readonly string[];
  readonly onLog?: (line: string) => void;
}

const DEFAULT_GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_BRANCH_PREFIX = 'neeko-evo/';
const DEFAULT_TIMEOUT_MS = 20_000;

function assertRepoSlug(repo: string): { owner: string; name: string } {
  const parts = repo.split('/');
  if (
    parts.length !== 2 ||
    !parts[0] ||
    !parts[1] ||
    !/^[A-Za-z0-9_.-]+$/.test(parts[0]) ||
    !/^[A-Za-z0-9_.-]+$/.test(parts[1])
  ) {
    throw new Error('github_repo_invalid');
  }
  return { owner: parts[0], name: parts[1] };
}

function sanitizeGithubMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

export class GitHubPullRequestPort implements SelfEvoPrPort {
  private readonly repo: string;
  private readonly owner: string;
  private readonly token: string;
  private readonly baseBranch: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly branchPrefix: string;
  private readonly draftForTiers: ReadonlySet<string>;
  private readonly onLog?: (line: string) => void;

  constructor(options: GitHubPullRequestPortOptions) {
    const slug = assertRepoSlug(options.repo.trim());
    this.repo = `${slug.owner}/${slug.name}`;
    this.owner = slug.owner;
    this.token = options.token.trim();
    if (this.token.length === 0) {
      throw new Error('github_token_missing');
    }
    this.baseBranch = options.baseBranch?.trim() || 'main';
    this.apiBaseUrl = (options.apiBaseUrl?.trim() || DEFAULT_GITHUB_API_BASE).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = Math.max(1_000, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.branchPrefix = options.branchPrefix ?? DEFAULT_BRANCH_PREFIX;
    this.draftForTiers = new Set(options.draftForTiers ?? ['L3']);
    this.onLog = options.onLog;
  }

  public async openPullRequest(req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult> {
    const branchName = req.branchName.trim();
    if (!branchName.startsWith(this.branchPrefix)) {
      throw new Error('pr_branch_not_self_evo');
    }
    if (branchName === this.baseBranch || branchName === 'main') {
      throw new Error('pr_only_target_branch_required');
    }
    if (req.baseBranch !== this.baseBranch) {
      throw new Error(`pr_base_branch_mismatch: expected ${this.baseBranch}`);
    }
    if (req.title.trim().length === 0 || req.title.length > 256) {
      throw new Error('pr_title_invalid');
    }
    if (req.body.length > 60_000) {
      throw new Error('pr_body_too_large');
    }

    const payload = {
      title: req.title.trim(),
      head: branchName,
      base: this.baseBranch,
      body: req.body,
      draft: this.draftForTiers.has(req.tier),
    };

    const response = await this.request(`/repos/${this.repo}/pulls`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (response.status === 201 || response.status === 200) {
      const data = (await response.json()) as Record<string, unknown>;
      return this.parsePr(data);
    }

    const rawError = await response.text();
    let errorText = sanitizeGithubMessage(rawError).replaceAll(this.token, '[redacted]');
    try {
      const errorJson = JSON.parse(rawError) as Record<string, unknown>;
      if (typeof errorJson['message'] === 'string') {
        errorText = sanitizeGithubMessage(errorJson['message']).replaceAll(
          this.token,
          '[redacted]',
        );
      }
    } catch {
      // Keep the sanitized raw body when GitHub returns non-JSON.
    }
    if (response.status === 422 && /already exists/i.test(errorText)) {
      const existing = await this.findOpenPullRequest(branchName);
      if (existing) {
        this.onLog?.(`[self-evo] reusing existing PR #${existing.prNumber} for ${branchName}`);
        return existing;
      }
    }

    throw new Error(`github_pr_failed: HTTP ${response.status} ${errorText}`.trim());
  }

  private async findOpenPullRequest(branchName: string): Promise<SelfEvoOpenPrResult | null> {
    const query = new URLSearchParams({
      state: 'open',
      head: `${this.owner}:${branchName}`,
    });
    const response = await this.request(`/repos/${this.repo}/pulls?${query.toString()}`, {
      method: 'GET',
    });
    if (!response.ok) {
      return null;
    }
    const list = (await response.json()) as unknown;
    if (!Array.isArray(list) || list.length === 0) {
      return null;
    }
    return this.parsePr(list[0] as Record<string, unknown>);
  }

  private parsePr(data: Record<string, unknown>): SelfEvoOpenPrResult {
    const prNumber = data['number'];
    const prUrl = data['html_url'];
    if (
      typeof prNumber !== 'number' ||
      !Number.isSafeInteger(prNumber) ||
      prNumber <= 0 ||
      typeof prUrl !== 'string' ||
      !/^https?:\/\//.test(prUrl)
    ) {
      throw new Error('github_pr_response_invalid');
    }
    return { prNumber, prUrl };
  }

  private async request(
    pathname: string,
    init: { readonly method: 'GET' | 'POST'; readonly body?: string },
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    try {
      return await this.fetchImpl(`${this.apiBaseUrl}${pathname}`, {
        method: init.method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          'user-agent': 'neeko-self-evo/1.0',
          'x-github-api-version': '2022-11-28',
        },
        body: init.body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}