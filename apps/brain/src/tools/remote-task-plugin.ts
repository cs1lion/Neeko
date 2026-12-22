import {
  BrowserStepSchema,
  BrowserTaskInputSchema,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
  type RemoteTask,
} from '@neeko/protocol';
import { injectTraceparent } from '@neeko/telemetry';
import type { SqliteBrainStore } from '../brain-store.js';
import type { RemoteTaskCoordinator } from '../remote-task-coordinator.js';

/**
 * Model-facing façade over `RemoteTaskCoordinator` (Phase 3/4/5 hardening).
 *
 * Why this exists: the raw `tasks.*` control plane lives inside
 * `McpActionPlugin`, which is a transport adapter — exposing it directly let the
 * Reasoning Loop submit work with no local `remote_tasks` row (so callbacks were
 * dropped) and even self-approve (`tasks.approve`). This plugin is the ONLY
 * model-facing surface for remote work, and it never exposes an approval verb.
 *
 * Approval policy:
 * - `submit` / `steer` dispatch or redirect autonomous remote execution and MUST
 *   pause for owner DeferredApproval (destructive external-action boundary).
 * - `status` is read-only orchestration.
 * - `cancel` requires owner approval so the model can never silently kill the
 *   owner's long-running job.
 */

export type RemoteTaskActionStore = Pick<SqliteBrainStore, 'getRemoteTask'>;

export interface RemoteTaskActionPluginOptions {
  readonly coordinator: RemoteTaskCoordinator;
  readonly brainStore: RemoteTaskActionStore;
}

type RemoteTaskFaçadeDomain = 'coding' | 'browser' | 'general' | 'media';

const DEFAULT_TOOL_BY_DOMAIN: Record<RemoteTaskFaçadeDomain, string> = {
  coding: 'coding.run_task',
  browser: 'browser.run_task',
  general: 'general.run_task',
  media: 'media.run_task',
};

const browserActionJsonSchema = BrowserStepSchema.shape.action;
const submitInputSchema = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description:
        'Required non-empty brief for coding/general/media. Must be omitted for browser; browser never converts prompt text into steps.',
    },
    domain: {
      type: 'string',
      enum: ['coding', 'browser', 'general', 'media'],
      description: 'browser requires structured steps; coding/general/media require prompt.',
    },
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: 40,
      description:
        'Required for browser, ignored for coding/general/media. Execute verbatim in order; no natural-language planning is performed. The protocol-owned action enum defines every supported operation. Mutating actions still require owner approval; blocked actions never reach the browser.',
      items: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: browserActionJsonSchema.options,
            description:
              'Protocol-owned browser action name. URL-bearing actions use url; extraction/mutation can use selector; mutation uses text/targetLabel as applicable; screenshots use targetLabel. Unknown actions fail shared-schema validation.',
          },
          url: { type: 'string', description: 'Absolute http(s) URL for navigate or URL-bearing actions.' },
          selector: { type: 'string', description: 'Optional CSS selector for extraction or mutation.' },
          text: { type: 'string', description: 'Optional text for extraction or approved mutation.' },
          targetLabel: { type: 'string', description: 'Optional human-readable target or screenshot label.' },
        },
        required: ['action'],
      },
    },
    allowed_domains: {
      type: 'array',
      maxItems: 50,
      items: { type: 'string', minLength: 1 },
      description: 'Optional browser-only domain allowlist forwarded as allowedDomains; SSRF checks remain enforced.',
    },
    tool_name: { type: 'string', description: 'Optional remote tool label (defaults per domain).' },
    request_id: {
      type: 'string',
      description: 'Optional idempotency key; reuse it when retrying the exact same submission.',
    },
    hostId: {
      type: 'string',
      description: 'Optional target remote hostId to pin execution to (disables automatic failover).',
    },
    ttl_ms: { type: 'integer', description: 'Optional hard deadline for the remote job.' },
  },
  required: [] as string[],
} satisfies Record<string, unknown>;

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseDomain(value: unknown): RemoteTaskFaçadeDomain {
  if (value === undefined || value === null || value === '') return 'coding';
  if (value === 'coding' || value === 'browser' || value === 'general' || value === 'media') {
    return value;
  }
  throw new Error(`domain must be one of coding|browser|general|media (got ${String(value)})`);
}

function taskView(task: RemoteTask): Record<string, unknown> {
  return {
    jobId: task.jobId,
    requestId: task.requestId,
    hostId: task.hostId,
    domain: task.domain,
    toolName: task.toolName,
    status: task.status,
    summary: task.summary,
    artifactRefs: task.artifactRefs,
    errorMessage: task.errorMessage ?? null,
    updatedAt: task.updatedAt,
    expiresAt: task.expiresAt ?? null,
  };
}

export class RemoteTaskActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-remote-task';
  public readonly name = 'Neeko Remote Task';
  public readonly description =
    'Dispatches and supervises long-running work on the remote MCP host (coding agent / browser / media domain).';

  private readonly coordinator: RemoteTaskCoordinator;
  private readonly brainStore: RemoteTaskActionStore;

  constructor(options: RemoteTaskActionPluginOptions) {
    this.coordinator = options.coordinator;
    this.brainStore = options.brainStore;
  }

  public readonly actions: readonly ActionDescriptor[] = [
    {
      name: 'remote_task.submit',
      description:
        'Dispatch a long-horizon task to the remote execution host and return immediately with a jobId. ' +
        'Progress/completion/approval arrive asynchronously as callbacks. Use for coding work, social-browser steps, or media production, never for quick chat answers.',
      inputSchema: submitInputSchema,
      requiresApproval: true,
    },
    {
      name: 'remote_task.status',
      description: 'Read the locally persisted state of a previously submitted remote task.',
      inputSchema: {
        type: 'object',
        properties: { job_id: { type: 'string' } },
        required: ['job_id'],
      },
      requiresApproval: false,
    },
    {
      name: 'remote_task.cancel',
      description:
        'Cancel a remote task and its process tree. Requires owner approval — never call it for a task the owner is waiting on without a clear instruction.',
      inputSchema: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['job_id'],
      },
      requiresApproval: true,
    },
    {
      name: 'remote_task.steer',
      description: 'Send a course-correction instruction to a running remote task.',
      inputSchema: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          instruction: { type: 'string' },
        },
        required: ['job_id', 'instruction'],
      },
      requiresApproval: true,
    },
  ];

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    try {
      switch (invocation.actionName) {
        case 'remote_task.submit':
          return await this.submit(invocation.arguments);
        case 'remote_task.status':
          return this.status(invocation.arguments);
        case 'remote_task.cancel':
          return await this.cancel(invocation.arguments);
        case 'remote_task.steer':
          return await this.steer(invocation.arguments);
        default:
          return { success: false, error: `Unknown remote task action: ${invocation.actionName}` };
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async submit(args: Record<string, unknown>): Promise<ActionExecutionResult> {
    const domain = parseDomain(args['domain']);
    const remoteArguments =
      domain === 'browser'
        ? BrowserTaskInputSchema.parse({
            steps: args['steps'],
            ...(args['allowed_domains'] !== undefined
              ? { allowedDomains: args['allowed_domains'] }
              : {}),
          })
        : { prompt: asString(args['prompt'], 'prompt') };
    const toolName = optionalString(args['tool_name']) ?? DEFAULT_TOOL_BY_DOMAIN[domain];
    const requestId = optionalString(args['request_id']);
    if (requestId?.startsWith('self_dev:')) {
      throw new Error('request_id prefix "self_dev:" is reserved for internal Self-Dev runs');
    }
    const preferredHostId = optionalString(args['hostId'] ?? args['host_id']);
    const rawTtl = args['ttl_ms'];
    const ttlMs =
      typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : undefined;

    const traceparent = injectTraceparent();
    const result = await this.coordinator.submitTask({
      toolName,
      domain,
      arguments: remoteArguments,
      ...(preferredHostId ? { preferredHostId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(ttlMs ? { ttlMs } : {}),
      ...(traceparent ? { traceparent } : {}),
    });

    return {
      success: true,
      data: {
        jobId: result.jobId,
        requestId: result.requestId,
        ...(result.hostId ? { hostId: result.hostId } : {}),
        status: result.status,
        created: result.created,
        note: '任务已受理，进度与结果会异步汇报。',
      },
    };
  }

  private status(args: Record<string, unknown>): ActionExecutionResult {
    const jobId = asString(args['job_id'], 'job_id');
    const task = this.brainStore.getRemoteTask(jobId);
    if (!task) {
      return { success: false, error: `Unknown remote task: ${jobId}` };
    }
    return { success: true, data: taskView(task) };
  }

  private async cancel(args: Record<string, unknown>): Promise<ActionExecutionResult> {
    const jobId = asString(args['job_id'], 'job_id');
    const reason = optionalString(args['reason']);
    const result = await this.coordinator.cancelTask(jobId, reason);
    return {
      success: result.cancelled,
      data: {
        cancelled: result.cancelled,
        task: result.task ? taskView(result.task) : null,
      },
      ...(result.cancelled ? {} : { error: '远端未接受取消（可能已终态），以回调为准' }),
    };
  }

  private async steer(args: Record<string, unknown>): Promise<ActionExecutionResult> {
    const jobId = asString(args['job_id'], 'job_id');
    const instruction = asString(args['instruction'], 'instruction');
    const result = await this.coordinator.steerTask(jobId, instruction);
    return {
      success: result.steered,
      data: {
        steered: result.steered,
        task: result.task ? taskView(result.task) : null,
      },
      ...(result.steered ? {} : { error: '远端未接受纠偏（runner 不支持或任务已终态）' }),
    };
  }
}
