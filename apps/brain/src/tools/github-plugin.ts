import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

export interface GitHubActionPluginOptions {
  readonly token: string;
  readonly allowedRepos: readonly string[];
  readonly apiBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

const GITHUB_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'github.list_repos',
    description: 'List recently updated GitHub repositories for the authenticated account.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', minimum: 1, maximum: 30 } },
    },
    requiresApproval: false,
  },
  {
    name: 'github.list_commits',
    description: 'List recent commits on a GitHub repository.',
    inputSchema: {
      type: 'object',
      required: ['repo'],
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 20 },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'github.list_issues_prs',
    description: 'List open issues and pull requests in a GitHub repository.',
    inputSchema: {
      type: 'object',
      required: ['repo'],
      properties: {
        repo: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 30 },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'github.read_issue_pr',
    description: 'Read a single GitHub issue or pull request with recent comments.',
    inputSchema: {
      type: 'object',
      required: ['repo', 'issueNumber'],
      properties: {
        repo: { type: 'string' },
        issueNumber: { type: 'number' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'github.inspect_ci',
    description: 'Inspect latest GitHub Actions workflow runs and failing job summaries.',
    inputSchema: {
      type: 'object',
      required: ['repo'],
      properties: {
        repo: { type: 'string' },
        branch: { type: 'string' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'github.create_issue',
    description: 'Create a GitHub issue in an allowlisted repository (requires DeferredApproval).',
    inputSchema: {
      type: 'object',
      required: ['repo', 'title', 'body'],
      properties: {
        repo: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' } },
      },
    },
    requiresApproval: true,
  },
  {
    name: 'github.comment_issue_pr',
    description: 'Post a comment on a GitHub issue or pull request in an allowlisted repository (requires DeferredApproval).',
    inputSchema: {
      type: 'object',
      required: ['repo', 'issueNumber', 'body'],
      properties: {
        repo: { type: 'string' },
        issueNumber: { type: 'number' },
        body: { type: 'string' },
      },
    },
    requiresApproval: true,
  },
];

function normalizeRepoSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

function validateRepoName(raw: unknown): string {
  const repo = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error(`Invalid GitHub repo format: ${repo}`);
  }
  return repo;
}

export class GitHubActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-github-plugin';
  public readonly name = 'GitHub Read/Write (Approval-Gated)';
  public readonly description =
    'Read GitHub repos/CI/issues and create allowlisted issues/comments via DeferredApproval. No PR merge or code writes.';
  public readonly actions = GITHUB_ACTIONS;

  private readonly token: string;
  private readonly allowedRepoMap: ReadonlyMap<string, string>;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: GitHubActionPluginOptions) {
    this.token = options.token;
    const map = new Map<string, string>();
    for (const repo of options.allowedRepos) {
      const trimmed = repo.trim();
      if (trimmed.length > 0) {
        map.set(normalizeRepoSlug(trimmed), trimmed);
      }
    }
    this.allowedRepoMap = map;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 12_000;
  }

  private resolveAllowlistedRepo(rawRepo: unknown): string {
    const repo = validateRepoName(rawRepo);
    const canonical = this.allowedRepoMap.get(normalizeRepoSlug(repo));
    if (!canonical) {
      throw new Error(`Repository ${repo} is not in NEEKO_GITHUB_ALLOWED_REPOS allowlist`);
    }
    return canonical;
  }

  private async ghRequest<T>(endpoint: string, init: RequestInit = {}): Promise<T> {
    if (!this.token) {
      throw new Error('NEEKO_GITHUB_TOKEN is not configured');
    }
    const res = await this.fetchFn(`${this.apiBaseUrl}${endpoint}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.token}`,
        'user-agent': 'Neeko-Brain/0.1',
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub API HTTP ${res.status}: ${text.slice(0, 240)}`);
    }
    return (await res.json()) as T;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const descriptor = this.actions.find((a) => a.name === invocation.actionName);
    if (!descriptor) {
      return { success: false, error: `Unknown GitHub action: ${invocation.actionName}` };
    }
    if (descriptor.requiresApproval && !invocation.approvalId) {
      return { success: false, error: `Action ${invocation.actionName} requires DeferredApproval` };
    }

    try {
      switch (invocation.actionName) {
        case 'github.list_repos': {
          const limit = Math.min(30, Math.max(1, Number(invocation.arguments.limit ?? 10)));
          const repos = await this.ghRequest<
            Array<{ full_name: string; private: boolean; open_issues_count: number; updated_at?: string }>
          >(`/user/repos?sort=updated&per_page=${limit}`);
          return {
            success: true,
            data: {
              count: repos.length,
              repos: repos.map((r) => ({
                fullName: r.full_name,
                private: r.private,
                openIssues: r.open_issues_count,
              })),
              summary: `获取到 ${repos.length} 个最近更新的 GitHub 仓库`,
            },
          };
        }

        case 'github.list_commits': {
          const repo = validateRepoName(
            invocation.arguments.repo ?? [...this.allowedRepoMap.values()][0],
          );
          const limit = Math.min(20, Math.max(1, Number(invocation.arguments.limit ?? 5)));
          const branch =
            typeof invocation.arguments.branch === 'string' && invocation.arguments.branch.trim()
              ? `&sha=${encodeURIComponent(invocation.arguments.branch.trim())}`
              : '';
          const commits = await this.ghRequest<
            Array<{ sha: string; commit: { message: string; author?: { name?: string; date?: string } } }>
          >(`/repos/${repo}/commits?per_page=${limit}${branch}`);
          return {
            success: true,
            data: {
              repo,
              count: commits.length,
              commits: commits.map((c) => ({
                sha: c.sha.slice(0, 7),
                message: c.commit.message.split('\n')[0]?.slice(0, 120) ?? '',
                author: c.commit.author?.name ?? '',
                date: c.commit.author?.date ?? '',
              })),
              summary: `${repo} 最近 ${commits.length} 条提交已读取`,
            },
          };
        }

        case 'github.list_issues_prs': {
          const repo = validateRepoName(
            invocation.arguments.repo ?? [...this.allowedRepoMap.values()][0],
          );
          const limit = Math.min(30, Math.max(1, Number(invocation.arguments.limit ?? 10)));
          const items = await this.ghRequest<
            Array<{ number: number; title: string; state: string; pull_request?: unknown; user?: { login?: string } }>
          >(`/repos/${repo}/issues?state=open&per_page=${limit}`);
          return {
            success: true,
            data: {
              repo,
              count: items.length,
              items: items.map((i) => ({
                number: i.number,
                kind: i.pull_request ? 'pr' : 'issue',
                title: i.title.slice(0, 140),
                author: i.user?.login ?? '',
              })),
              summary: `${repo} 当前有 ${items.length} 个开放 Issue/PR`,
            },
          };
        }

        case 'github.read_issue_pr': {
          const repo = validateRepoName(
            invocation.arguments.repo ?? [...this.allowedRepoMap.values()][0],
          );
          const issueNumber = Number(invocation.arguments.issueNumber);
          if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
            return { success: false, error: 'Invalid issueNumber' };
          }
          const item = await this.ghRequest<{
            number: number;
            title: string;
            state: string;
            body?: string | null;
            user?: { login?: string };
          }>(`/repos/${repo}/issues/${issueNumber}`);
          const comments = await this.ghRequest<
            Array<{ user?: { login?: string }; body?: string | null; created_at?: string }>
          >(`/repos/${repo}/issues/${issueNumber}/comments?per_page=5`);
          return {
            success: true,
            data: {
              repo,
              number: item.number,
              title: item.title,
              state: item.state,
              author: item.user?.login ?? '',
              body: (item.body ?? '').slice(0, 3000),
              recentComments: comments.map((c) => ({
                author: c.user?.login ?? '',
                body: (c.body ?? '').slice(0, 800),
                createdAt: c.created_at ?? '',
              })),
              summary: `已读取 ${repo}#${item.number}（${item.title.slice(0, 60)}）`,
            },
          };
        }

        case 'github.inspect_ci': {
          const repo = validateRepoName(
            invocation.arguments.repo ?? [...this.allowedRepoMap.values()][0],
          );
          const branchParam =
            typeof invocation.arguments.branch === 'string' && invocation.arguments.branch.trim()
              ? `&branch=${encodeURIComponent(invocation.arguments.branch.trim())}`
              : '';
          const runsRes = await this.ghRequest<{
            workflow_runs: Array<{
              id: number;
              name: string;
              conclusion: string | null;
              head_branch: string;
              html_url: string;
            }>;
          }>(`/repos/${repo}/actions/runs?per_page=5${branchParam}`);
          const runs = runsRes.workflow_runs ?? [];
          const latest = runs[0];
          const failingRuns = runs.filter((r) => r.conclusion === 'failure');
          let failingJobs: Array<{ name: string; failedSteps: string[] }> = [];

          if (failingRuns[0]) {
            const jobsRes = await this.ghRequest<{
              jobs: Array<{
                name: string;
                conclusion: string | null;
                steps?: Array<{ name: string; conclusion: string | null }>;
              }>;
            }>(`/repos/${repo}/actions/runs/${failingRuns[0].id}/jobs?per_page=20`);
            failingJobs = (jobsRes.jobs ?? [])
              .filter((j) => j.conclusion === 'failure')
              .map((j) => ({
                name: j.name,
                failedSteps: (j.steps ?? [])
                  .filter((s) => s.conclusion === 'failure')
                  .map((s) => s.name),
              }));
          }

          return {
            success: true,
            data: {
              repo,
              hasFailure: failingRuns.length > 0,
              latestStatus: latest?.conclusion ?? 'none',
              latestBranch: latest?.head_branch ?? '',
              latestRunId: latest?.id ?? null,
              failingJobs,
              summary:
                failingRuns.length > 0
                  ? `${repo} CI failure: ${failingRuns[0]!.name} on ${failingRuns[0]!.head_branch}`
                  : `${repo} CI checks healthy (latest=${latest?.conclusion ?? 'none'})`,
            },
          };
        }

        case 'github.create_issue': {
          const repo = this.resolveAllowlistedRepo(invocation.arguments.repo);
          const title = String(invocation.arguments.title ?? '').trim();
          const body = String(invocation.arguments.body ?? '').trim();
          if (!title || !body) {
            return { success: false, error: 'Issue title and body are required' };
          }
          const labels = Array.isArray(invocation.arguments.labels)
            ? invocation.arguments.labels.map((l) => String(l))
            : undefined;
          const created = await this.ghRequest<{ number: number; html_url: string }>(
            `/repos/${repo}/issues`,
            {
              method: 'POST',
              body: JSON.stringify({ title, body, ...(labels ? { labels } : {}) }),
            },
          );
          return {
            success: true,
            data: {
              repo,
              issueNumber: created.number,
              url: created.html_url,
              summary: `已在 ${repo} 创建 Issue #${created.number}`,
            },
          };
        }

        case 'github.comment_issue_pr': {
          const repo = this.resolveAllowlistedRepo(invocation.arguments.repo);
          const issueNumber = Number(invocation.arguments.issueNumber);
          const body = String(invocation.arguments.body ?? '').trim();
          if (!Number.isInteger(issueNumber) || issueNumber <= 0 || !body) {
            return { success: false, error: 'Valid issueNumber and body are required' };
          }
          const posted = await this.ghRequest<{ id: number; html_url: string }>(
            `/repos/${repo}/issues/${issueNumber}/comments`,
            {
              method: 'POST',
              body: JSON.stringify({ body }),
            },
          );
          return {
            success: true,
            data: {
              repo,
              issueNumber,
              commentId: posted.id,
              url: posted.html_url,
              summary: `已在 ${repo}#${issueNumber} 发表评论`,
            },
          };
        }

        default:
          return { success: false, error: `Unhandled GitHub action: ${invocation.actionName}` };
      }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
