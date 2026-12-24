import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  type ActionPlugin,
  type BrainDeltaEvent,
  type PersonaExpressionOutput,
  type ReasoningModelProvider,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { buildPersonaPromptMessages } from '../openai-compatible-provider.js';
import { StubPersonaProvider } from '../persona.js';
import { WorkspaceNotesActionPlugin } from '../tools/workspace-plugin.js';

describe('IM channel locking, autoResumeAfterApproval & workspace auto-approve', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await removeTreeRobust(tempDirs.pop()!);
    }
  });

  it('restricts direct user_im persona prompt channel options strictly to "im"', () => {
    const prompt = buildPersonaPromptMessages({
      facts: [
        {
          factId: 'f_1',
          source: 'user_im',
          category: 'user_message',
          summary: '主人发来消息',
          severity: 'info',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-21T03:00:00.000Z',
        },
      ],
      soulExcerpt: 'Neeko soul',
      emotionState: createInitialEmotionState('2026-12-21T03:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-21T03:00:00.000Z',
    });
    expect(prompt.systemPrompt).toContain('channel ("im")');
    expect(prompt.systemPrompt).not.toContain('call_invite');
  });

  it('forces user_im outbox replies to channel "im" even when persona provider returns "call_invite"', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-im-lock-'));
    tempDirs.push(dir);
    const clock = createFixedClock('2026-12-21T03:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(dir, 'brain.sqlite'), clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'memory'), clock });
    await memoryStore.init();
    brainStore.setAmbientState(createIdleAmbientState(clock.nowIso()));
    await memoryStore.saveMoodState(createInitialEmotionState(clock.nowIso()));

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      workerId: 'test-im-lock',
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
      personaProvider: {
        providerId: 'stub-call-invite',
        express: async (): Promise<PersonaExpressionOutput> => ({
          utterance: '收到啦，这就去看。',
          channel: 'call_invite',
          priority: 'normal',
          suggestedMoment: null,
        }),
      },
    });
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evs) => {
      deltas.push(...evs);
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    try {
      await brain.enqueueEvent({
        id: 'evt_im_test_1',
        source: 'user_im',
        idempotencyKey: 'im:test:1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { channel: 'feishu', text: '看看可灵页面' },
      });
      await brain.flush();
      const outEv = deltas.find((d) => d.kind === 'outbox.message');
      expect(outEv?.kind).toBe('outbox.message');
      if (outEv?.kind === 'outbox.message') {
        expect(outEv.message.channel).toBe('im');
      }
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });

  it('enqueues idempotent auto-resume event only when autoResumeAfterApproval is enabled and execution succeeds', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-resume-'));
    tempDirs.push(dir);
    const clock = createFixedClock('2026-12-21T03:00:00.000Z');

    const runScenario = async (autoResumeAfterApproval: boolean, decision: 'approved' | 'rejected') => {
      const subDir = path.join(dir, `${String(autoResumeAfterApproval)}-${decision}`);
      await fs.mkdir(subDir, { recursive: true });
      const brainStore = new SqliteBrainStore({ dbPath: path.join(subDir, 'brain.sqlite'), clock });
      brainStore.init();
      const preStartLease = acquireTestLease(brainStore);
      const memoryStore = new FileMemoryStore({ rootDir: path.join(subDir, 'memory'), clock });
      await memoryStore.init();
      brainStore.setAmbientState(createIdleAmbientState(clock.nowIso()));
      await memoryStore.saveMoodState(createInitialEmotionState(clock.nowIso()));

      const executedActions: string[] = [];
      const customPlugin: ActionPlugin = {
        pluginId: 'test-plugin',
        name: 'Test Plugin',
        description: 'Test plugin',
        actions: [
          {
            name: 'mock.step',
            description: 'Needs approval',
            inputSchema: { type: 'object', properties: {} },
            requiresApproval: true,
          },
        ],
        execute: async (inv) => {
          executedActions.push(inv.actionName);
          return { success: true, data: { summary: 'step one done' } };
        },
      };

      const toolProvider: ReasoningModelProvider = {
        providerId: 'stub-tools',
        generateStructured: async () => {
          throw new Error('unused');
        },
        generateWithTools: async (): Promise<ReasoningToolResponse> => ({
          text: 'done',
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
      };

      const brain = new GovernedBrain({
        leaseTtlMs: TEST_LEASE_TTL_MS,
        brainStore,
        memoryStore,
        clock,
        workerId: `test-resume-${decision}`,
        actionRegistry: customPlugin,
        reasoningProvider: toolProvider,
        autoResumeAfterApproval,
        soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
        toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
      });
      const enqueuedIds: string[] = [];
      const origEnqueue = brain.enqueueEvent.bind(brain);
      vi.spyOn(brain, 'enqueueEvent').mockImplementation(async (ev, opts) => {
        enqueuedIds.push(ev.id);
        return origEnqueue(ev, opts);
      });
      brainStore.releaseLease(preStartLease);
      await brain.start();
      try {
        brainStore.createApproval({
          id: 'appr_resume_1',
          actionType: 'mock.step',
          target: 'mock.step',
          summary: 'execute step one',
          riskLevel: 'medium',
          status: 'pending',
          requestedAt: clock.nowIso(),
          actionInvocation: { actionName: 'mock.step', arguments: {} },
          taskProgressId: null,
          sourceEventId: 'evt_orig',
        });

        await brain.enqueueEvent({
          id: 'evt_appr_decision_1',
          source: 'approval_decision',
          idempotencyKey: `appr:1:${decision}`,
          timestamp: clock.nowIso(),
          trustLevel: 'trusted',
          payload: { approvalId: 'appr_resume_1', decision },
        });
        await brain.flush();
        return { executedActions, hasResume: enqueuedIds.includes('evt_resume_appr_resume_1') };
      } finally {
        await brain.stop();
        brainStore.close();
      }
    };

    const enabledApproved = await runScenario(true, 'approved');
    expect(enabledApproved.executedActions).toEqual(['mock.step']);
    expect(enabledApproved.hasResume).toBe(true);

    const enabledRejected = await runScenario(true, 'rejected');
    expect(enabledRejected.executedActions).toEqual([]);
    expect(enabledRejected.hasResume).toBe(false);

    const disabledApproved = await runScenario(false, 'approved');
    expect(disabledApproved.executedActions).toEqual(['mock.step']);
    expect(disabledApproved.hasResume).toBe(false);
  });

  it('defaults workspace.write_note to requiresApproval=true and allows opt-in autoApproveWrite=true', () => {
    const defaultPlugin = new WorkspaceNotesActionPlugin({ workspaceDir: os.tmpdir() });
    const defaultWrite = defaultPlugin.actions.find((a) => a.name === 'workspace.write_note');
    expect(defaultWrite?.requiresApproval).toBe(true);

    const autoPlugin = new WorkspaceNotesActionPlugin({
      workspaceDir: os.tmpdir(),
      autoApproveWrite: true,
    });
    const autoWrite = autoPlugin.actions.find((a) => a.name === 'workspace.write_note');
    expect(autoWrite?.requiresApproval).toBe(false);
  });

  it('includes exact pendingApproval.id in persona prompt and truncates long raw fallback summaries', async () => {
    const prompt = buildPersonaPromptMessages({
      facts: [],
      soulExcerpt: 'Neeko soul',
      emotionState: createInitialEmotionState('2026-12-21T03:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-21T03:00:00.000Z',
      pendingApproval: {
        id: 'appr_exact_12345',
        actionType: 'mcp.simular-main.browser_click',
        target: 'kling.ai',
        summary: 'click generate',
        riskLevel: 'medium',
        status: 'pending',
        requestedAt: '2026-12-21T03:00:00.000Z',
      },
    });
    expect(prompt.systemPrompt).toContain('NEVER invent or modify an ID');
    const userPayload = prompt.messages.at(-1)?.content ?? '';
    expect(userPayload).toContain('appr_exact_12345');

    const stub = new StubPersonaProvider();
    const out = await stub.express({
      facts: [
        {
          factId: 'f_raw',
          source: 'mcp_host',
          category: 'mcp.browser_snapshot',
          summary: `Page: Kling AI\n${' - clickable "Button" [ref=e1]\n'.repeat(20)}`,
          severity: 'info',
          details: {},
          untrusted: true,
          injectionSuspected: false,
          timestamp: '2026-12-21T03:00:00.000Z',
        },
      ],
      soulExcerpt: 'Neeko soul',
      emotionState: createInitialEmotionState('2026-12-21T03:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-21T03:00:00.000Z',
    });
    expect(out.utterance).not.toContain('\n');
    expect(out.utterance.length).toBeLessThan(160);
  });
});
