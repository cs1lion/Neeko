import { describe, expect, it } from 'vitest';
import {
  AuthStatusSchema,
  BrainCooldownError,
  BrainEnvReadySchema,
  BrainHealthStatusSchema,
  BrainWakeStateSchema,
  BrainWakeStatusSchema,
  EmailMessageDetailSchema,
  EmailMessageSummarySchema,
  EmailProxyListRequestSchema,
  EmailProxyReadRequestSchema,
  EmailProxySendRequestSchema,
  GatewayPatrolPayloadSchema,
  MemorySummarySchema,
  OwnerLoginRequestSchema,
  UserImPayloadSchema,
  type BrainWakeController,
  type ChannelAdapter,
} from '../index.js';

describe('Step 4 Protocol Contracts', () => {
  it('validates BrainWakeState, BrainWakeStatus, and BrainCooldownError', () => {
    for (const state of ['awake', 'waking', 'paused', 'cooldown', 'unreachable'] as const) {
      expect(BrainWakeStateSchema.parse(state)).toBe(state);
    }

    const status = BrainWakeStatusSchema.parse({
      state: 'cooldown',
      cooldownUntil: '2026-11-23T12:20:00.000Z',
      retryAfterSeconds: 900,
      message: 'Machine in max-run cooldown',
    });
    expect(status.state).toBe('cooldown');
    expect(status.retryAfterSeconds).toBe(900);

    const err = new BrainCooldownError('Cooling down', {
      cooldownUntil: '2026-11-23T12:20:00.000Z',
      retryAfterSeconds: 900,
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('BrainCooldownError');
    expect(err.status).toBe(409);
    expect(err.cooldownUntil).toBe('2026-11-23T12:20:00.000Z');
    expect(err.retryAfterSeconds).toBe(900);
  });

  it('validates boolean-only BrainEnvReady, BrainHealthStatus, and extended MemorySummary', () => {
    const envReady = BrainEnvReadySchema.parse({
      llmKeyPresent: true,
      githubTokenPresent: true,
      soulLoaded: true,
    });
    expect(envReady.llmKeyPresent).toBe(true);

    expect(() =>
      BrainEnvReadySchema.parse({
        llmKeyPresent: 'ibsec_should_not_leak',
        githubTokenPresent: true,
        soulLoaded: true,
      }),
    ).toThrow();

    expect(() =>
      BrainEnvReadySchema.parse({
        llmKeyPresent: true,
        githubTokenPresent: true,
        soulLoaded: true,
        rawSecret: 'nope',
      }),
    ).toThrow();

    const health = BrainHealthStatusSchema.parse({
      ok: true,
      service: 'neeko-brain',
      dataDirWritable: true,
      providerId: 'openai-compatible',
      dailyTokenUsage: 1200,
      dailyTokenBudget: 200_000,
      budgetExhausted: false,
      envReady,
    });
    expect(health.service).toBe('neeko-brain');
    expect(health.dailyTokenBudget).toBe(200_000);

    const summary = MemorySummarySchema.parse({
      diaryCount: 3,
      noteCount: 4,
      pendingApprovalCount: 1,
      lastDreamingDate: '2026-11-23',
      lastDigestedAt: '2026-11-23T04:00:00.000Z',
      dailyTokenUsage: 1200,
      dailyTokenBudget: 200_000,
    });
    expect(summary.dailyTokenUsage).toBe(1200);
  });

  it('validates Gateway email proxy schemas and enforces approvalId, 1..3 recipients, and no attachments', () => {
    const summary = EmailMessageSummarySchema.parse({
      uid: 101,
      messageId: '<msg-101@example.com>',
      from: 'vip@example.com',
      to: ['owner@example.com'],
      subject: 'Release check',
      date: '2026-11-23T10:00:00.000Z',
      snippet: 'Please review the release notes.',
      unread: true,
      isVip: true,
    });
    expect(summary.isVip).toBe(true);

    const detail = EmailMessageDetailSchema.parse({
      ...summary,
      textBody: 'Full plain text email body',
    });
    expect(detail.textBody).toContain('plain text');

    expect(() =>
      EmailMessageDetailSchema.parse({
        ...summary,
        textBody: 'x'.repeat(8193),
      }),
    ).toThrow();

    expect(EmailProxyListRequestSchema.parse({ limit: 10, unreadOnly: true }).limit).toBe(10);
    expect(EmailProxyReadRequestSchema.parse({ uid: 101 }).uid).toBe(101);

    const validSend = EmailProxySendRequestSchema.parse({
      approvalId: 'appr_email_1',
      to: ['a@example.com', 'b@example.com'],
      subject: 'Re: Release check',
      body: 'Approved and scheduled.',
      inReplyTo: '<msg-101@example.com>',
    });
    expect(validSend.to).toHaveLength(2);

    // Reject missing approvalId
    expect(() =>
      EmailProxySendRequestSchema.parse({
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'Test',
      }),
    ).toThrow();

    // Reject > 3 recipients
    expect(() =>
      EmailProxySendRequestSchema.parse({
        approvalId: 'appr_email_2',
        to: ['1@example.com', '2@example.com', '3@example.com', '4@example.com'],
        subject: 'Hi',
        body: 'Test',
      }),
    ).toThrow();

    // Reject attachments field via strict()
    expect(() =>
      EmailProxySendRequestSchema.parse({
        approvalId: 'appr_email_3',
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'Test',
        attachments: [{ filename: 'secret.txt' }],
      }),
    ).toThrow();
  });

  it('validates AuthStatus, OwnerLoginRequest, UserImPayload, GatewayPatrolPayload, and adapter slots', () => {
    expect(OwnerLoginRequestSchema.parse({ token: 'secret-passphrase' }).token).toBe(
      'secret-passphrase',
    );
    expect(
      AuthStatusSchema.parse({
        authenticated: false,
        authRequired: true,
        debugRoutesEnabled: false,
      }).authRequired,
    ).toBe(true);

    const im = UserImPayloadSchema.parse({
      channelId: 'feishu',
      externalUserId: 'ou_123',
      externalMessageId: 'om_456',
      text: '/status',
      command: '/status',
    });
    expect(im.channelId).toBe('feishu');

    const patrol = GatewayPatrolPayloadSchema.parse({
      kind: 'gateway_patrol',
      scopes: ['github', 'email', 'website'],
    });
    expect(patrol.scopes).toHaveLength(3);

    // Type-level verification that optional ChannelAdapter.updateApprovalCard & BrainWakeController.getStatus exist
    const dummyChannel: Pick<ChannelAdapter, 'channelId' | 'updateApprovalCard'> = {
      channelId: 'feishu',
      async updateApprovalCard() {
        return { delivered: true };
      },
    };
    const dummyWake: BrainWakeController = {
      controllerId: 'instabox',
      async ensureAwake() {},
      async getStatus() {
        return { state: 'awake' };
      },
    };
    expect(dummyChannel.channelId).toBe('feishu');
    expect(dummyWake.controllerId).toBe('instabox');
  });
});
