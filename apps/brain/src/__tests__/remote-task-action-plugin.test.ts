import {
  BrowserStepSchema,
  BrowserTaskInputSchema,
} from '@neeko/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteBrainStore } from '../brain-store.js';
import type {
  RemoteTaskCoordinator,
  SubmitRemoteTaskParams,
} from '../remote-task-coordinator.js';
import { RemoteTaskActionPlugin } from '../tools/remote-task-plugin.js';

const readOnlySteps = [
  { action: 'navigate', url: 'https://example.com/home' },
  { action: 'snapshot' },
  { action: 'extract_text', selector: 'main' },
  { action: 'screenshot', targetLabel: 'home' },
];

describe('RemoteTaskActionPlugin remote_task.submit', () => {
  let submitTask: ReturnType<typeof vi.fn>;
  let plugin: RemoteTaskActionPlugin;

  beforeEach(() => {
    submitTask = vi.fn(async (params: SubmitRemoteTaskParams) => ({
      jobId: 'job_test',
      requestId: params.requestId ?? 'req_test',
      status: 'queued' as const,
      summary: '',
      created: true,
    }));
    const coordinator = { submitTask } as unknown as RemoteTaskCoordinator;
    const brainStore = {} as unknown as SqliteBrainStore;
    plugin = new RemoteTaskActionPlugin({ coordinator, brainStore });
  });

  async function submit(arguments_: Record<string, unknown>) {
    return plugin.execute({ actionName: 'remote_task.submit', arguments: arguments_ });
  }

  function firstSubmitParams(): SubmitRemoteTaskParams {
    const params = submitTask.mock.calls[0]?.[0] as SubmitRemoteTaskParams | undefined;
    if (!params) throw new Error('expected coordinator.submitTask to be called once');
    return params;
  }

  it('accepts browser steps without prompt and forwards them with allowedDomains unchanged', async () => {
    const result = await submit({
      domain: 'browser',
      steps: readOnlySteps,
      allowed_domains: ['example.com'],
    });

    expect(result).toMatchObject({ success: true });
    expect(submitTask).toHaveBeenCalledTimes(1);
    expect(firstSubmitParams()).toMatchObject({
      domain: 'browser',
      toolName: 'browser.run_task',
      arguments: {
        steps: readOnlySteps,
        allowedDomains: ['example.com'],
      },
    });
    expect(firstSubmitParams().arguments).toEqual(
      BrowserTaskInputSchema.parse({
        steps: readOnlySteps,
        allowedDomains: ['example.com'],
      }),
    );
  });

  it('forwards steps but never forwards prompt when browser input also contains prompt', async () => {
    const result = await submit({
      domain: 'browser',
      prompt: 'This natural-language prompt must not become browser steps.',
      steps: [{ action: 'snapshot' }],
    });

    expect(result).toMatchObject({ success: true });
    expect(submitTask).toHaveBeenCalledTimes(1);
    expect(firstSubmitParams().arguments).toEqual({
      steps: [{ action: 'snapshot' }],
    });
  });

  const invalidBrowserCases: Array<{
    name: string;
    args: Record<string, unknown>;
    error: RegExp;
  }> = [
    {
      name: 'rejects missing steps before coordinator dispatch',
      args: {
        domain: 'browser',
        prompt: 'Open example.com and take a snapshot.',
      },
      error: /steps/i,
    },
    {
      name: 'rejects empty steps before coordinator dispatch',
      args: { domain: 'browser', prompt: 'unused', steps: [] },
      error: /steps/i,
    },
    {
      name: 'rejects more than 40 steps before coordinator dispatch',
      args: {
        domain: 'browser',
        prompt: 'unused',
        steps: Array.from({ length: 41 }, () => ({ action: 'snapshot' })),
      },
      error: /steps/i,
    },
    {
      name: 'rejects an unknown action before coordinator dispatch',
      args: {
        domain: 'browser',
        prompt: 'unused',
        steps: [{ action: 'click_wherever' }],
      },
      error: /action/i,
    },
  ];

  it.each(invalidBrowserCases)('$name', async ({ args, error }) => {
    const result = await submit(args);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(error);
    expect(submitTask).not.toHaveBeenCalled();
  });

  it('rejects model-supplied self_dev: request ids before coordinator dispatch', async () => {
    const result = await submit({
      domain: 'browser',
      request_id: 'self_dev:model-controlled',
      steps: [{ action: 'snapshot' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/self_dev:/);
    expect(submitTask).not.toHaveBeenCalled();
  });

  it.each(['coding', 'general', 'media'] as const)(
    'keeps %s prompt-only submission compatible',
    async (domain) => {
      const result = await submit({
        domain,
        prompt: '  Investigate the failing remote task and report back.  ',
        steps: [{ action: 'snapshot' }],
      });

      expect(result).toMatchObject({ success: true });
      expect(submitTask).toHaveBeenCalledTimes(1);
      expect(firstSubmitParams()).toMatchObject({
        domain,
        toolName: `${domain}.run_task`,
        arguments: { prompt: 'Investigate the failing remote task and report back.' },
      });
      expect(Object.keys(firstSubmitParams().arguments ?? {})).toEqual(['prompt']);
    },
  );

  it.each(['coding', 'general', 'media'] as const)(
    'rejects missing or blank %s prompt without dispatching',
    async (domain) => {
      const missing = await submit({ domain });
      const blank = await submit({ domain, prompt: '   ' });

      expect(missing).toMatchObject({ success: false, error: /prompt/i });
      expect(blank).toMatchObject({ success: false, error: /prompt/i });
      expect(submitTask).not.toHaveBeenCalled();
    },
  );

  it('accepts media domain and defaults to the media.run_task tool with a prompt', async () => {
    const result = await submit({
      domain: 'media',
      prompt: '  Render a short looping idle animation for the avatar.  ',
    });

    expect(result).toMatchObject({ success: true });
    expect(submitTask).toHaveBeenCalledTimes(1);
    expect(firstSubmitParams()).toMatchObject({
      domain: 'media',
      toolName: 'media.run_task',
      arguments: { prompt: 'Render a short looping idle animation for the avatar.' },
    });
    expect(Object.keys(firstSubmitParams().arguments ?? {})).toEqual(['prompt']);
  });

  it('honours an explicit tool_name override for the media domain', async () => {
    const result = await submit({
      domain: 'media',
      prompt: 'Produce a b-roll clip for the loft scene.',
      tool_name: 'media.video_produce',
    });

    expect(result).toMatchObject({ success: true });
    expect(submitTask).toHaveBeenCalledTimes(1);
    expect(firstSubmitParams()).toMatchObject({
      domain: 'media',
      toolName: 'media.video_produce',
    });
  });

  it('rejects an unknown domain and lists media in the accepted list', async () => {
    const result = await submit({ domain: 'workflow', prompt: 'unused' });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/coding\|browser\|general\|media/);
    expect(submitTask).not.toHaveBeenCalled();
  });

  it('derives the model-facing browser action enum from the shared step schema', () => {
    const submitAction = plugin.actions.find((action) => action.name === 'remote_task.submit');
    expect(submitAction).toBeDefined();
    const jsonSchema = submitAction!.inputSchema as {
      required?: string[];
      properties: {
        steps: {
          items: { properties: { action: { enum: string[] } } };
        };
      };
    };

    expect(jsonSchema.required ?? []).not.toContain('prompt');
    expect(jsonSchema.properties.steps.items.properties.action.enum).toEqual(
      BrowserStepSchema.shape.action.options,
    );
  });

  it('forwards optional hostId as preferredHostId without changing single-façade contract', async () => {
    const result = await submit({
      domain: 'coding',
      prompt: 'Run targeted checks on worker-b',
      hostId: 'worker-b',
    });

    expect(result).toMatchObject({ success: true });
    expect(submitTask).toHaveBeenCalledTimes(1);
    expect(firstSubmitParams()).toMatchObject({
      domain: 'coding',
      preferredHostId: 'worker-b',
      arguments: { prompt: 'Run targeted checks on worker-b' },
    });

    const submitAction = plugin.actions.find((action) => action.name === 'remote_task.submit');
    const properties = (submitAction?.inputSchema as { properties?: Record<string, unknown> })
      ?.properties;
    expect(properties?.['hostId']).toBeDefined();
  });
});
