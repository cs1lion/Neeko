import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  createInitialEmotionState,
  evaluateEmotionMoment,
  MENTAL_SLOT_CATALOG,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildVoiceSystemPrompt } from '../../../gateway/src/voice/fast-voice-llm.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import {
  buildImHotContext,
  buildVoiceCompactMemoryContext,
  detectRecencyCorrection,
  estimateTokens,
} from '../memory-context.js';
import { acquireTestLease } from './test-lease.js';

describe('Wave 2.2 (#67): MentalStateSnapshot, Recency Override & IM/Voice context split', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-wave2-67-'));
  });

  afterEach(async () => {
    for (const b of brainsToStop.splice(0)) {
      await b.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('preserves full CORE/SOUL + user_rules + activeMoment in getVoiceContext with <=450 tok voice memory', async () => {
    const clock = createFixedClock('2026-12-06T23:30:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-voice'), clock });
    await memoryStore.init();

    // Write a >1300-char SOUL.md so old `.slice(0, 1200)` would have truncated user_rules.md completely
    const longSoulPath = path.join(tmpDir, 'SOUL.md');
    const longSoul = `# Neeko Core\n${'Neeko lives in the Cyber-Cream Loft. '.repeat(45)}\nCORE_END_MARKER`;
    await fs.writeFile(longSoulPath, longSoul, 'utf8');

    const customRules = '# User Rules\n1. RULE_MARKER_NEVER_BYPASS_APPROVAL\n2. Stay playful.';
    await memoryStore.updateUserRules(customRules, 'trusted');

    const excited = evaluateEmotionMoment(createInitialEmotionState(clock.nowIso()), {
      kind: 'late_night_coding',
      localHour: 23,
      codingDurationMinutes: 110,
      nowIso: clock.nowIso(),
    });
    await memoryStore.saveMoodState(excited, 'evt_late_night');

    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);
    for (const entry of MENTAL_SLOT_CATALOG.slice(0, 12)) {
      brainStore.upsertMentalStateSlot({
        slotKey: entry.slotKey,
        summaryText: `详细记忆条目 ${entry.slotKey}：主人最近在集中推进 Wave 2 架构演化并约定周末一起写日记。`,
        provenanceEpisodeIds: ['ep_seed_1'],
      });
    }

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      soulPath: longSoulPath,
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    const ctx = await brain.getVoiceContext();
    expect(ctx.soulExcerpt).toContain('CORE_END_MARKER');
    expect(ctx.soulExcerpt).toContain('RULE_MARKER_NEVER_BYPASS_APPROVAL');
    expect(ctx.userRulesExcerpt).toContain('RULE_MARKER_NEVER_BYPASS_APPROVAL');
    expect(ctx.activeMomentSummary).toContain('late_night_coding');
    expect(ctx.voiceMemoryTokensEst).toBeLessThanOrEqual(450);
    expect(estimateTokens(ctx.voiceMemoryContext ?? '')).toBeLessThanOrEqual(450);

    const systemPrompt = buildVoiceSystemPrompt(ctx);
    expect(systemPrompt).toContain('RULE_MARKER_NEVER_BYPASS_APPROVAL');
    expect(systemPrompt).toContain('late_night_coding');
    expect(systemPrompt).toContain('记忆要点（精简语音视图）');
  });

  it('deduplicates IM recentMessages and avoids duplicate recordPastMessage writes', async () => {
    const clock = createFixedClock('2026-12-06T15:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-dedup'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    const seenRecentMessages: string[][] = [];
    const spyPersona: PersonaExpressionProvider = {
      providerId: 'spy-persona',
      async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        seenRecentMessages.push([...input.recentMessages]);
        return {
          utterance: `收到第 ${seenRecentMessages.length} 条消息，明白啦！`,
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
        };
      },
    };

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      personaProvider: spyPersona,
    });
    await brain.start();
    brainsToStop.push(brain);

    await brain.enqueueEvent({
      id: 'evt_im_1',
      source: 'user_im',
      idempotencyKey: 'im:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '第一句你好' },
    });
    await brain.flush();

    clock.advanceMs(5_000);
    await brain.enqueueEvent({
      id: 'evt_im_2',
      source: 'user_im',
      idempotencyKey: 'im:2',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '第二句接着聊' },
    });
    await brain.flush();

    // Second turn's recentMessages must contain first assistant reply ONLY ONCE (no recentTurns + recentPast duplicate)
    const secondHistory = seenRecentMessages[1] ?? [];
    const firstReplyMatches = secondHistory.filter((line) => line.includes('收到第 1 条消息'));
    expect(firstReplyMatches).toHaveLength(1);

    // past_messages.json must contain exactly 2 entries (1 per outbound message, never double-written)
    const past = await memoryStore.listPastMessages();
    expect(past).toHaveLength(2);
  });

  it('keeps IM hot context prefix byte-stable and supports Recency Override + hypothesis confidence decay', () => {
    const clock = createFixedClock('2026-12-06T16:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);

    const slot = brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '假说：主人晚上常喝黑咖啡',
      epistemicKind: 'hypothesis',
      confidence: 0.78,
      provenanceEpisodeIds: ['ep_1'],
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '约定有空提醒练习写作',
      epistemicKind: 'observation',
      confidence: 0.95,
      provenanceEpisodeIds: ['ep_2'],
    });

    const prefix1 = buildImHotContext({ slots: brainStore.listMentalStateSlots('neeko') });
    const prefix2 = buildImHotContext({ slots: brainStore.listMentalStateSlots('neeko') });
    expect(prefix1).toBe(prefix2);
    expect(prefix1).toContain('already_injected');
    expect(prefix1).toContain('transient MoodVector decoupled');

    const correction = detectRecencyCorrection([
      { role: 'user', content: '其实我最近晚上改喝热乌龙茶了，不喝黑咖啡' },
    ]);
    expect(correction).toContain('改喝热乌龙茶');

    // Negative / boundary cases: "是不是" / "不用谢" MUST NOT false-trigger Recency Override
    expect(
      detectRecencyCorrection([
        { role: 'user', content: '你是不是在忙？' },
        { role: 'user', content: '是不是搞错了什么，不用谢哦' },
      ]),
    ).toBeNull();
    expect(
      detectRecencyCorrection([{ role: 'user', content: '不是黑咖啡，而是热乌龙茶' }]),
    ).toContain('热乌龙茶');

    const decayed = brainStore.decayHypothesisConfidenceBySlot(slot.id, 0.2);
    expect(decayed?.confidence).toBeLessThanOrEqual(0.2);

    const compact = buildVoiceCompactMemoryContext({
      slots: brainStore.listMentalStateSlots('neeko'),
      emotionState: createInitialEmotionState(clock.nowIso()),
      recentDiarySummary: '今天一切正常',
      recentTurns: ['主人: 晚点提醒我写东西'],
    });
    expect(compact.tokensEst).toBeLessThanOrEqual(450);
    brainStore.close();
  });

  it('upgrades a v4 SQLite database to v6 in place without losing existing rows', async () => {
    const dbPath = path.join(tmpDir, 'legacy-v4.sqlite');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE worker_lease (id INTEGER PRIMARY KEY CHECK (id = 1), lease_id TEXT NOT NULL, owner_pid TEXT NOT NULL, acquired_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE inbox_events (id TEXT PRIMARY KEY, source TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, timestamp TEXT NOT NULL, trust_level TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, lease_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, available_at TEXT NOT NULL, created_at TEXT NOT NULL, processed_at TEXT, traceparent TEXT);
      CREATE TABLE timers (id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, fire_at TEXT, cron TEXT, timezone TEXT NOT NULL DEFAULT 'UTC', next_fire_at TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE deferred_approvals (id TEXT PRIMARY KEY, action_type TEXT NOT NULL, target TEXT NOT NULL, summary TEXT NOT NULL, risk_level TEXT NOT NULL, status TEXT NOT NULL, action_invocation_json TEXT NOT NULL, task_progress_id TEXT, source_event_id TEXT, requested_at TEXT NOT NULL, expires_at TEXT, resolved_at TEXT, execution_summary TEXT, execution_error TEXT, payload_json TEXT);
      CREATE TABLE outbox_messages (id TEXT PRIMARY KEY, channel TEXT NOT NULL, priority TEXT NOT NULL, content TEXT NOT NULL, suggested_moment TEXT, metadata_json TEXT, status TEXT NOT NULL, dedup_key TEXT, created_at TEXT NOT NULL, dispatched_at TEXT);
      CREATE TABLE system_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE conversation_turns (id TEXT PRIMARY KEY, role TEXT NOT NULL, channel TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE remote_tasks (job_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, host_id TEXT NOT NULL, tool_name TEXT NOT NULL, domain TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', artifact_refs_json TEXT NOT NULL DEFAULT '[]', approval_id TEXT, error_message TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT, traceparent TEXT);
      PRAGMA user_version = 4;
      INSERT INTO inbox_events (id, source, idempotency_key, timestamp, trust_level, payload_json, status, attempts, available_at, created_at)
      VALUES ('evt_v4_keep', 'user_im', 'idem_v4', '2026-12-01T00:00:00.000Z', 'trusted', '{"text":"keep"}', 'completed', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    `);
    raw.close();

    const store = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-06T00:00:00.000Z'),
    });
    store.init();
    acquireTestLease(store);
    expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(6);
    expect(store.getEventStatus('evt_v4_keep')).toBe('completed');

    const slot = store.upsertMentalStateSlot({
      slotKey: 'relationship.stage',
      summaryText: '熟稔且默契的云端搭档',
      provenanceEpisodeIds: ['ep_legacy'],
    });
    expect(slot.id).toBe(1);
    expect(store.getMentalStateSlotById(1)?.slotKey).toBe('relationship.stage');
    store.close();
  });
});
