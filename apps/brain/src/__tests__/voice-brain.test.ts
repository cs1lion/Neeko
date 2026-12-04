import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import {
  createFixedClock,
  type BrainDeltaEvent,
  type OutboxMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BrainHttpServer } from '../http-server.js';
import { GovernedBrain } from '../governed-brain.js';
import { SqliteBrainStore } from '../brain-store.js';

describe('Task 3 — Brain Voice Context, voice_call_summary & callScoped reflow', () => {
  let tmpDir: string;
  let brain: GovernedBrain | null = null;
  let httpServer: BrainHttpServer | null = null;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-brain-'));
  });

  afterEach(async () => {
    if (httpServer) {
      await httpServer.stop();
      httpServer = null;
    }
    if (brain) {
      await brain.stop();
      brain = null;
    }
    await removeTreeRobust(tmpDir);
  });

  it('exposes GET /internal/voice/context with soul, emotion, recent turns, and tools', async () => {
    const clock = createFixedClock('2026-11-25T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    await memoryStore.writeOrAppendDiary({
      dateStr: '2026-11-25',
      title: 'Step 5A 开工',
      watermarkAt: '2026-11-25T11:30:00.000Z',
      digestedCount: 1,
      moodSummary: '元气',
      sectionBody: '今天在调语音连麦的协议。',
    });

    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brain = new GovernedBrain({ brainStore, memoryStore, clock });
    await brain.start();

    brainStore.appendConversationTurn({
      id: 'turn_1',
      role: 'user',
      channel: 'feishu',
      content: '晚上记得测试 wss 代理',
      createdAt: '2026-11-25T11:30:00.000Z',
    });

    httpServer = new BrainHttpServer({
      brain,
      internalToken: 'internal-voice-token',
      port: 0,
    });
    const started = await httpServer.start();

    const unauth = await fetch(`${started.url}/internal/voice/context`);
    expect(unauth.status).toBe(401);

    const res = await fetch(`${started.url}/internal/voice/context`, {
      headers: { 'x-neeko-internal-token': 'internal-voice-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      soulExcerpt: string;
      recentDiarySummary: string;
      recentTurnHighlights: string[];
      availableTools: Array<{ name: string }>;
    };
    expect(body.soulExcerpt.length).toBeGreaterThan(0);
    expect(body.recentDiarySummary).toContain('Step 5A');
    expect(body.recentTurnHighlights.some((h) => h.includes('wss 代理'))).toBe(true);
    expect(body.availableTools.length).toBeGreaterThan(0);
  });

  it('persists voice_call_summary to conversation_turns & past_messages without IM spam and schedules todos idempotently', async () => {
    const clock = createFixedClock('2026-11-25T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brain = new GovernedBrain({ brainStore, memoryStore, clock });

    const emitted: BrainDeltaEvent[] = [];
    brain.onDelta((batch) => {
      emitted.push(...batch);
    });
    await brain.start();

    const payload = {
      callSessionId: 'vs_001',
      startedAt: '2026-11-25T11:50:00.000Z',
      endedAt: '2026-11-25T11:55:00.000Z',
      endReason: 'ws_disconnect',
      durationSec: 300,
      validTurnCount: 3,
      transcriptHighlights: ['主人: 今晚上线 Step 5A', 'Neeko: 收到，半小时后我提醒你测真机'],
      summaryText: '语音通话聊了 Step 5A 上线安排，主人要半小时后测真机。',
      todos: [{ label: '提醒主人测 iOS 真机', fireAtIso: '2026-11-25T12:30:00.000Z' }],
      visionObserved: false,
    };

    const first = await brain.enqueueEvent(
      {
        id: 'evt_vs_1',
        source: 'voice_call_summary',
        idempotencyKey: 'voice_summary:vs_001',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload,
      },
      { scheduleFlush: false },
    );
    expect(first.inserted).toBe(true);

    // Duplicate callSessionId should be deduplicated cleanly
    const second = await brain.enqueueEvent(
      {
        id: 'evt_vs_2',
        source: 'voice_call_summary',
        idempotencyKey: 'voice_summary:vs_001',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload,
      },
      { scheduleFlush: false },
    );
    expect(second.inserted).toBe(false);

    await brain.flush();

    // Should NOT spam IM outbox
    const imOutbox = emitted.filter(
      (d) => d.kind === 'outbox.message' && (d.message as OutboxMessage).channel === 'im',
    );
    expect(imOutbox).toHaveLength(0);

    // Immediate Feishu continuity: conversation_turns & past_messages updated
    const turns = brainStore.listRecentConversationTurns(5);
    expect(turns.some((t) => t.channel === 'voice' && t.content.includes('测真机'))).toBe(true);
    const past = await memoryStore.listPastMessages();
    expect(past.some((m) => m.id === 'voice_summary_vs_001')).toBe(true);

    // Todo scheduled as FollowUpTimer (alongside AlwaysOnBrain's seeded nightly_dreaming schedule)
    const followUps = brainStore.listTimers().filter((t) => t.kind === 'follow_up');
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.label).toBe('提醒主人测 iOS 真机');
  });

  it('emits voice.task_completed without IM push for callScoped tasks and suppresses static IM receipt on voiceTakeover call accept', async () => {
    const clock = createFixedClock('2026-11-25T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brain = new GovernedBrain({ brainStore, memoryStore, clock });

    const emitted: BrainDeltaEvent[] = [];
    brain.onDelta((batch) => {
      emitted.push(...batch);
    });
    await brain.start();

    // 1) callScoped task emits voice.task_completed (with traceparent passthrough) and suppresses IM outbox
    const sampleTraceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await brain.enqueueEvent(
      {
        id: 'evt_call_task_1',
        source: 'user_im',
        idempotencyKey: 'voice_task:vs_99:t1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        traceparent: sampleTraceparent,
        payload: {
          text: '帮我查一下上海天气',
          channelId: 'voice',
          callScoped: true,
          voiceSessionId: 'vs_99',
        },
      },
      { scheduleFlush: false },
    );
    await brain.flush();

    const completed = emitted.find((d) => d.kind === 'voice.task_completed');
    expect(completed).toBeDefined();
    if (completed && completed.kind === 'voice.task_completed') {
      expect(completed.voiceSessionId).toBe('vs_99');
      expect(completed.suggestedUtterance).toBeTruthy();
      expect(completed.traceparent).toBe(sampleTraceparent);
    }
    expect(emitted.some((d) => d.kind === 'outbox.message')).toBe(false);

    // 2) Proactive call accepted with voiceTakeover omits legacy static "接通啦" IM outbox
    emitted.length = 0;
    brainStore.setActiveCallInvite({
      callId: 'call_takeover_1',
      reason: 'CI挂了',
      content: '喂，CI 挂了快来看看！',
      priority: 'urgent',
      createdAt: '2026-11-25T11:59:00.000Z',
      expiresAt: '2026-11-25T12:05:00.000Z',
    });

    await brain.enqueueEvent(
      {
        id: 'evt_call_resp_1',
        source: 'call_response',
        idempotencyKey: 'call_resp:call_takeover_1:accepted',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: {
          callId: 'call_takeover_1',
          outcome: 'accepted',
          voiceTakeover: true,
        },
      },
      { scheduleFlush: false },
    );
    await brain.flush();

    expect(emitted.some((d) => d.kind === 'call.resolved')).toBe(true);
    expect(emitted.some((d) => d.kind === 'outbox.message')).toBe(false);
  });
});
