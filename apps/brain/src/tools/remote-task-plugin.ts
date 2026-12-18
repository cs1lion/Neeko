import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
  RemoteTask,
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

const DEFAULT_TOOL_BY_DOMAIN: Record<RemoteTask['domain'], string> = {
  coding: 'coding.run_task',
  browser: 'browser.run_task',
  general: 'general.run_task',
};

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseDomain(value: unknown): RemoteTask['domain'] {
  if (value === undefined || value === null || value === '') return 'coding';
  if (value === 'coding' || value === 'browser' || value === 'general') return value;
  throw new Error(`domain must be one of coding|browser|general (got ${String(value)})`);
}

function taskView(task: RemoteTask): Record<string, unknown> {
  return {
    jobId: task.jobId,
    requestId: task.requestId,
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
    'Dispatches and supervises long-running work on the remote MCP host (coding agent / browser domain).';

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
        'Progress/completion/approval arrive asynchronously as callbacks. Use for coding work or social-browser steps, never for quick chat answers.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Self-contained brief for the remote agent.' },
          domain: { type: 'string', enum: ['coding', 'browser', 'general'] },
          tool_name: { type: 'string', description: 'Optional remote tool label (defaults per domain).' },
          request_id: {
            type: 'string',
            description: 'Optional idempotency key; reuse it when retrying the exact same submission.',
          },
          ttl_ms: { type: 'integer', description: 'Optional hard deadline for the remote job.' },
        },
        required: ['prompt'],
      },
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
    const prompt = asString(args['prompt'], 'prompt');
    const domain = parseDomain(args['domain']);
    const toolName = optionalString(args['tool_name']) ?? DEFAULT_TOOL_BY_DOMAIN[domain];
    const requestId = optionalString(args['request_id']);
    const rawTtl = args['ttl_ms'];
    const ttlMs =
      typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : undefined;

    const traceparent = injectTraceparent();
    const result = await this.coordinator.submitTask({
      toolName,
      domain,
      arguments: { prompt },
      ...(requestId ? { requestId } : {}),
      ...(ttlMs ? { ttlMs } : {}),
      ...(traceparent ? { traceparent } : {}),
    });

    return {
      success: true,
      data: {
        jobId: result.jobId,
        requestId: result.requestId,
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
