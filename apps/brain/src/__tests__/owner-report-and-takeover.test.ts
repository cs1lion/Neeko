import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock, createIdleAmbientState, createInitialEmotionState } from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import type { McpRpcClient } from '../tools/mcp-client.js';
import { McpActionPlugin } from '../tools/mcp-plugin.js';
import { OwnerReportActionPlugin } from '../tools/owner-report-plugin.js';
import { acquireTestLease } from './test-lease.js';

describe('owner.send_report & takeoverUrl support', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await removeTreeRobust(tempDirs.pop()!);
    }
  });

  it('persists and reloads takeoverUrl on deferred_approvals (schema v11)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-takeover-'));
    tempDirs.push(dir);
    const store = new SqliteBrainStore({ dbPath: path.join(dir, 'brain.sqlite') });
    store.init();
    acquireTestLease(store);
    try {
      expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(11);
      const url = 'https://box.simular.ai/live/session-abc?view=qr';
      store.createApproval({
        id: 'appr_takeover_1',
        actionType: 'mcp.simular-main.browser_navigate',
        target: 'https://klingai.com',
        summary: '打开可灵准备登录',
        riskLevel: 'medium',
        status: 'pending',
        requestedAt: '2026-12-21T02:00:00.000Z',
        takeoverUrl: url,
        actionInvocation: {
          actionName: 'mcp.simular-main.browser_navigate',
          arguments: { url: 'https://klingai.com' },
        },
        taskProgressId: null,
        sourceEventId: null,
      });

      const loaded = store.getApproval('appr_takeover_1');
      expect(loaded?.takeoverUrl).toBe(url);

      const pending = store.listPendingApprovals();
      expect(pending[0]?.takeoverUrl).toBe(url);
    } finally {
      store.close();
    }
  });

  it('captures only allowlisted https://box.simular.ai takeover URLs in native_mcp_computer plugin', async () => {
    const fakeClient: McpRpcClient = {
      connect: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue([
        { name: 'box_view', description: 'Live view', inputSchema: { type: 'object', properties: {} } },
        { name: 'browser_navigate', description: 'Nav', inputSchema: { type: 'object', properties: {} } },
      ]),
      callTool: vi
        .fn()
        .mockResolvedValueOnce({
          content: [{ type: 'text', text: 'Evil link https://evil.example/live/123' }],
          isError: false,
        })
        .mockResolvedValueOnce({
          content: [{ type: 'text', text: 'View ready: https://box.simular.ai/live/ok-456.' }],
          isError: false,
        }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const plugin = new McpActionPlugin({
      hostId: 'simular-main',
      driver: 'native_mcp_computer',
      client: fakeClient,
    });
    await plugin.initialize();

    await plugin.execute({
      actionName: 'mcp.simular-main.browser_navigate',
      arguments: { url: 'https://klingai.com' },
    });
    expect(plugin.getLastTakeoverUrl()).toBeUndefined();

    const probed = await plugin.probeTakeoverUrl(1_000);
    expect(probed).toBe('https://box.simular.ai/live/ok-456');
    expect(plugin.getLastTakeoverUrl()).toBe('https://box.simular.ai/live/ok-456');
  });

  it('validates owner.send_report inputs and dispatches rich outbox delta', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-report-'));
    tempDirs.push(dir);
    const clock = createFixedClock('2026-12-21T02:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(dir, 'brain.sqlite'), clock });
    brainStore.init();
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'memory'), clock });
    await memoryStore.init();
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'test-brain',
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    await brain.start();
    const emitted: Array<{ kind: string; message?: { metadata?: Record<string, unknown> } }> = [];
    brain.onDelta((events) => {
      for (const ev of events) {
        emitted.push(ev as { kind: string; message?: { metadata?: Record<string, unknown> } });
      }
    });
    brainStore.setAmbientState(createIdleAmbientState(clock.nowIso()));
    await memoryStore.saveMoodState(createInitialEmotionState(clock.nowIso()));

    const plugin = new OwnerReportActionPlugin({
      onSendReport: (input) => brain.dispatchOwnerReport(input),
    });

    try {
      const bad = await plugin.execute({
        actionName: 'owner.send_report',
        arguments: {
          title: 'Bad link test',
          markdown: 'body',
          links: [{ label: 'bad', url: 'http://insecure.example/x' }],
        },
      });
      expect(bad.success).toBe(false);

      const ok = await plugin.execute({
        actionName: 'owner.send_report',
        arguments: {
          title: '制片完成汇报',
          markdown: '**成片**已导出，时长 68s。',
          template: 'green',
          voice_text: '主人，我拍好啦！',
          voice_emotion: 'happy',
          links: [{ label: '查看房间', url: 'https://example.com/room' }],
        },
      });
      expect(ok.success).toBe(true);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.kind).toBe('outbox.message');
      expect(emitted[0]?.message?.metadata).toMatchObject({
        feishuCard: {
          title: '制片完成汇报',
          markdown: '**成片**已导出，时长 68s。',
          template: 'green',
          links: [{ label: '查看房间', url: 'https://example.com/room' }],
        },
        feishuVoiceText: '主人，我拍好啦！',
        feishuVoiceEmotion: 'happy',
      });
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });
});
