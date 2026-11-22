import { describe, expect, it } from 'vitest';
import {
  ActiveCallInviteSchema,
  ApprovalDecisionSchema,
  ApprovalStatusSchema,
  BrainEventPushBatchSchema,
  CallOutcomeSchema,
  ClientToServerMessageSchema,
  createFixedClock,
  createIdleAmbientState,
  DeferredApprovalSchema,
  MemorySummarySchema,
  PersonaExpressionOutputSchema,
  PROTOCOL_VERSION,
  RoomAmbientStateSchema,
  ServerToClientMessageSchema,
  SimulateEventRequestSchema,
  ToolFactSchema,
} from '../index.js';

describe('Step 3 Protocol Contracts', () => {
  it('splits ApprovalDecision from 6-state ApprovalStatus and supports execution metadata', () => {
    expect(ApprovalDecisionSchema.parse('approved')).toBe('approved');
    expect(ApprovalDecisionSchema.parse('rejected')).toBe('rejected');
    expect(() => ApprovalDecisionSchema.parse('executing')).toThrow();

    for (const status of [
      'pending',
      'executing',
      'executed',
      'rejected',
      'expired',
      'failed',
    ] as const) {
      expect(ApprovalStatusSchema.parse(status)).toBe(status);
    }

    const executed = DeferredApprovalSchema.parse({
      id: 'appr_exec_1',
      actionType: 'github.merge_pr',
      target: 'cs1lion/Neeko#42',
      summary: 'Merge PR #42',
      riskLevel: 'high',
      status: 'executed',
      requestedAt: '2026-11-22T10:00:00.000Z',
      resolvedAt: '2026-11-22T10:01:00.000Z',
      executionSummary: 'PR #42 merged cleanly.',
    });
    expect(executed.status).toBe('executed');
    expect(executed.executionSummary).toBe('PR #42 merged cleanly.');

    const failed = DeferredApprovalSchema.parse({
      id: 'appr_fail_1',
      actionType: 'email.send',
      target: 'boss@example.com',
      summary: 'Send update',
      riskLevel: 'medium',
      status: 'failed',
      requestedAt: '2026-11-22T10:00:00.000Z',
      resolvedAt: '2026-11-22T10:02:00.000Z',
      executionError: 'interrupted_during_execution',
    });
    expect(failed.executionError).toBe('interrupted_during_execution');
  });

  it('validates RoomAmbientState and createIdleAmbientState independently of AvatarCommand', () => {
    const idle = createIdleAmbientState('2026-11-22T12:00:00.000Z');
    expect(idle.monitorMode).toBe('idle');
    expect(idle.pulse).toBe('steady');

    const alert = RoomAmbientStateSchema.parse({
      monitorMode: 'ci_alert',
      accentHex: '#ff4d6d',
      pulse: 'alert_blink',
      label: 'CI Failed on main',
      updatedAt: '2026-11-22T12:05:00.000Z',
    });
    expect(alert.monitorMode).toBe('ci_alert');

    expect(() =>
      RoomAmbientStateSchema.parse({
        monitorMode: 'ci_alert',
        accentHex: 'red',
        pulse: 'alert_blink',
        label: 'Bad hex',
        updatedAt: '2026-11-22T12:05:00.000Z',
      }),
    ).toThrow();
  });

  it('validates ToolFact, PersonaExpressionOutput, ActiveCallInvite, and SimulateEventRequest', () => {
    const fact = ToolFactSchema.parse({
      factId: 'fact_1',
      source: 'github',
      category: 'ci_status',
      summary: 'Workflow build failed on commit abc123',
      severity: 'critical',
      details: { runId: 99 },
      untrusted: true,
      injectionSuspected: false,
      timestamp: '2026-11-22T12:00:00.000Z',
    });
    expect(fact.untrusted).toBe(true);

    const personaOut = PersonaExpressionOutputSchema.parse({
      utterance: '笨蛋，CI 又红了，快来看看。',
      channel: 'im',
      priority: 'high',
      suggestedMoment: null,
    });
    expect(personaOut.channel).toBe('im');

    const invite = ActiveCallInviteSchema.parse({
      callId: 'call_1',
      reason: 'late_night_coding',
      content: '凌晨两点还不睡，接我电话！',
      priority: 'urgent',
      suggestedMoment: 'late_night_coding',
      createdAt: '2026-11-22T18:00:00.000Z',
      expiresAt: '2026-11-22T18:00:30.000Z',
    });
    expect(invite.callId).toBe('call_1');
    expect(CallOutcomeSchema.parse('missed')).toBe('missed');

    const sim = SimulateEventRequestSchema.parse({
      scenario: 'proactive_call',
      bypassCooldown: true,
    });
    expect(sim.bypassCooldown).toBe(true);
  });

  it('validates versioned bidirectional WS envelopes and BrainEventPushBatch', () => {
    const summary = MemorySummarySchema.parse({
      diaryCount: 2,
      noteCount: 5,
      pendingApprovalCount: 1,
      lastDreamingDate: '2026-11-22',
      lastDigestedAt: '2026-11-22T04:00:00.000Z',
    });
    expect(summary.noteCount).toBe(5);

    const serverMsg = ServerToClientMessageSchema.parse({
      type: 'ambient.updated',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-uuid-1',
      seq: 1,
      timestamp: '2026-11-22T12:00:00.000Z',
      ambientState: createIdleAmbientState('2026-11-22T12:00:00.000Z'),
    });
    expect(serverMsg.seq).toBe(1);

    const clientMsg = ClientToServerMessageSchema.parse({
      type: 'approval.decide',
      protocolVersion: PROTOCOL_VERSION,
      approvalId: 'appr_1',
      decision: 'approved',
      clientRequestId: 'req_1',
    });
    expect(clientMsg.type).toBe('approval.decide');

    expect(() =>
      ClientToServerMessageSchema.parse({
        type: 'call.response',
        protocolVersion: PROTOCOL_VERSION,
        callId: 'call_1',
        outcome: 'missed', // Clients can only send accepted or declined
      }),
    ).toThrow();

    const batch = BrainEventPushBatchSchema.parse({
      events: [
        {
          kind: 'call.resolved',
          callId: 'call_1',
          outcome: 'missed',
          timestamp: '2026-11-22T18:00:30.000Z',
        },
      ],
    });
    expect(batch.events).toHaveLength(1);
  });

  it('provides a deterministic fixed Clock helper', () => {
    const clock = createFixedClock('2026-11-22T02:00:00.000Z');
    expect(clock.nowIso()).toBe('2026-11-22T02:00:00.000Z');
    clock.advanceMs(30_000);
    expect(clock.nowIso()).toBe('2026-11-22T02:00:30.000Z');
  });
});
