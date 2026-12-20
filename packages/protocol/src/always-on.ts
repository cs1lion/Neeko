import { z } from 'zod';
import { EmotionMomentTypeSchema } from './emotion.js';
import { TraceparentSchema } from './traceparent.js';

export const InboxEventSourceSchema = z.enum([
  'user_im',
  'voice_call_summary',
  'github',
  'email',
  'website',
  'timer',
  'system',
  'approval_decision',
  'call_response',
  'room_interaction',
  'mcp_host',
]);
export type InboxEventSource = z.infer<typeof InboxEventSourceSchema>;

export const TrustLevelSchema = z.enum(['trusted', 'untrusted']);
export type TrustLevel = z.infer<typeof TrustLevelSchema>;

export const InboxEventSchema = z.object({
  id: z.string().min(1),
  source: InboxEventSourceSchema,
  idempotencyKey: z.string().min(1),
  timestamp: z.string().datetime(),
  trustLevel: TrustLevelSchema,
  payload: z.record(z.string(), z.unknown()),
  /** W3C trace context propagating the originating turn across processes. */
  traceparent: TraceparentSchema.optional(),
});
export type InboxEvent = z.infer<typeof InboxEventSchema>;

export const TimerStatusSchema = z.enum(['pending', 'fired', 'cancelled']);
export type TimerStatus = z.infer<typeof TimerStatusSchema>;

const BaseTimerFields = {
  id: z.string().min(1),
  label: z.string().min(1),
  status: TimerStatusSchema,
  createdAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()).default({}),
};

export const FollowUpTimerSchema = z.object({
  ...BaseTimerFields,
  kind: z.literal('follow_up'),
  fireAt: z.string().datetime(),
});
export type FollowUpTimer = z.infer<typeof FollowUpTimerSchema>;

export const ScheduleTimerSchema = z.object({
  ...BaseTimerFields,
  kind: z.literal('schedule'),
  cron: z.string().min(5),
  timezone: z.string().min(1).default('UTC'),
  nextFireAt: z.string().datetime().optional(),
});
export type ScheduleTimer = z.infer<typeof ScheduleTimerSchema>;

export const TimerSchema = z.discriminatedUnion('kind', [
  FollowUpTimerSchema,
  ScheduleTimerSchema,
]);
export type Timer = z.infer<typeof TimerSchema>;

export const OutboxChannelSchema = z.enum(['im', 'call_invite', 'silent_log']);
export type OutboxChannel = z.infer<typeof OutboxChannelSchema>;

export const OutboxPrioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
export type OutboxPriority = z.infer<typeof OutboxPrioritySchema>;

export const OutboxMessageSchema = z.object({
  id: z.string().min(1),
  channel: OutboxChannelSchema,
  priority: OutboxPrioritySchema,
  content: z.string().min(1),
  suggestedMoment: EmotionMomentTypeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type OutboxMessage = z.infer<typeof OutboxMessageSchema>;

export const ApprovalRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);
export type ApprovalRiskLevel = z.infer<typeof ApprovalRiskLevelSchema>;

export const ApprovalDecisionSchema = z.enum(['approved', 'rejected']);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalStatusSchema = z.enum([
  'pending',
  'executing',
  'executed',
  'rejected',
  'expired',
  'failed',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ALLOWED_TAKEOVER_ORIGIN = 'https://box.simular.ai' as const;

/**
 * Strict allowlist for Live View 2FA / QR login takeover URLs (Slice M-3).
 * Permits ONLY `https://box.simular.ai/...` with default port, no embedded
 * credentials, no backslashes, and no whitespace/control characters.
 */
export function isAllowedTakeoverUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2_048) return false;
  if (raw !== raw.trim() || /[\s\\\x00-\x1f\x7f]/.test(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.hostname.toLowerCase() !== 'box.simular.ai') return false;
  if (parsed.port !== '') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return parsed.origin === ALLOWED_TAKEOVER_ORIGIN;
}

export const TakeoverUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine(isAllowedTakeoverUrl, {
    message:
      'takeoverUrl must be an https://box.simular.ai/... URL with no embedded credentials or custom port',
  });

export const DeferredApprovalSchema = z.object({
  id: z.string().min(1),
  actionType: z.string().min(1),
  target: z.string().min(1),
  summary: z.string().min(1),
  riskLevel: ApprovalRiskLevelSchema,
  status: ApprovalStatusSchema,
  requestedAt: z.string().datetime(),
  expiresAt: z.string().datetime().optional(),
  resolvedAt: z.string().datetime().optional(),
  executionSummary: z.string().optional(),
  executionError: z.string().optional(),
  takeoverUrl: TakeoverUrlSchema.optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});
export type DeferredApproval = z.infer<typeof DeferredApprovalSchema>;

export const ToolFactSeveritySchema = z.enum(['info', 'warning', 'critical']);
export type ToolFactSeverity = z.infer<typeof ToolFactSeveritySchema>;

export const ToolFactSchema = z.object({
  factId: z.string().min(1),
  source: InboxEventSourceSchema,
  category: z.string().min(1),
  summary: z.string().min(1),
  severity: ToolFactSeveritySchema,
  details: z.record(z.string(), z.unknown()).default({}),
  untrusted: z.boolean(),
  injectionSuspected: z.boolean().default(false),
  timestamp: z.string().datetime(),
});
export type ToolFact = z.infer<typeof ToolFactSchema>;

export const CallOutcomeSchema = z.enum(['accepted', 'declined', 'missed']);
export type CallOutcome = z.infer<typeof CallOutcomeSchema>;

export const ActiveCallInviteSchema = z.object({
  callId: z.string().min(1),
  reason: z.string().min(1),
  content: z.string().min(1),
  priority: OutboxPrioritySchema,
  suggestedMoment: EmotionMomentTypeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type ActiveCallInvite = z.infer<typeof ActiveCallInviteSchema>;

export const MemorySummarySchema = z.object({
  diaryCount: z.number().int().nonnegative(),
  noteCount: z.number().int().nonnegative(),
  pendingApprovalCount: z.number().int().nonnegative(),
  lastDreamingDate: z.string().nullable(),
  lastDigestedAt: z.string().datetime().nullable(),
  dailyTokenUsage: z.number().int().nonnegative().optional(),
  dailyTokenBudget: z.number().int().positive().optional(),
});
export type MemorySummary = z.infer<typeof MemorySummarySchema>;

export const SimulationScenarioSchema = z.enum([
  'important_email',
  'github_ci_failed',
  'late_night_commit',
  'nightly_dreaming',
  'proactive_call',
  'prompt_injection',
]);
export type SimulationScenario = z.infer<typeof SimulationScenarioSchema>;

export const SimulateEventRequestSchema = z.object({
  scenario: SimulationScenarioSchema,
  bypassCooldown: z.boolean().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});
export type SimulateEventRequest = z.infer<typeof SimulateEventRequestSchema>;

// =============================================================================
// Step 4 Contracts — Cloud Wake, Health Probe, Email Proxy, Auth & Patrol
// =============================================================================

export const BrainWakeStateSchema = z.enum([
  'awake',
  'waking',
  'paused',
  'cooldown',
  'unreachable',
]);
export type BrainWakeState = z.infer<typeof BrainWakeStateSchema>;

export const BrainWakeStatusSchema = z.object({
  state: BrainWakeStateSchema,
  cooldownUntil: z.string().datetime().optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  message: z.string().optional(),
});
export type BrainWakeStatus = z.infer<typeof BrainWakeStatusSchema>;

export const BrainEnvReadySchema = z
  .object({
    llmKeyPresent: z.boolean(),
    githubTokenPresent: z.boolean(),
    soulLoaded: z.boolean(),
  })
  .strict();
export type BrainEnvReady = z.infer<typeof BrainEnvReadySchema>;

export const MemoryModelRouteSummarySchema = z
  .object({
    role: z.enum(['mind', 'dreaming']),
    mode: z.enum(['inherit', 'stub', 'override', 'custom']),
    providerId: z.string().min(1),
    model: z.string().nullable(),
    reason: z.string().min(1),
    hasApiKey: z.boolean(),
    timeoutMs: z.number().int().positive().nullable(),
    disableThinking: z.union([z.literal('auto'), z.boolean()]).optional(),
  })
  .strict();
export type MemoryModelRouteSummary = z.infer<typeof MemoryModelRouteSummarySchema>;

export const BrainHealthStatusSchema = z.object({
  ok: z.boolean(),
  service: z.literal('neeko-brain'),
  dataDirWritable: z.boolean(),
  providerId: z.string().min(1),
  dailyTokenUsage: z.number().int().nonnegative(),
  dailyTokenBudget: z.number().int().positive(),
  budgetExhausted: z.boolean(),
  envReady: BrainEnvReadySchema,
  memoryModelRoutes: z
    .object({
      mind: MemoryModelRouteSummarySchema,
      dreaming: MemoryModelRouteSummarySchema,
    })
    .optional(),
});
export type BrainHealthStatus = z.infer<typeof BrainHealthStatusSchema>;

export const EmailMessageSummarySchema = z.object({
  uid: z.number().int().nonnegative(),
  messageId: z.string().min(1),
  from: z.string().min(1),
  to: z.array(z.string().min(1)).default([]),
  subject: z.string(),
  date: z.string().datetime(),
  snippet: z.string().max(500),
  unread: z.boolean(),
  isVip: z.boolean(),
});
export type EmailMessageSummary = z.infer<typeof EmailMessageSummarySchema>;

export const EmailMessageDetailSchema = EmailMessageSummarySchema.extend({
  textBody: z.string().max(8192),
});
export type EmailMessageDetail = z.infer<typeof EmailMessageDetailSchema>;

export const EmailProxyListRequestSchema = z.object({
  limit: z.number().int().min(1).max(30).default(10),
  unreadOnly: z.boolean().default(false),
  query: z.string().max(200).optional(),
});
export type EmailProxyListRequest = z.infer<typeof EmailProxyListRequestSchema>;

export const EmailProxyListResponseSchema = z.object({
  messages: z.array(EmailMessageSummarySchema),
});
export type EmailProxyListResponse = z.infer<typeof EmailProxyListResponseSchema>;

export const EmailProxyReadRequestSchema = z.object({
  uid: z.number().int().nonnegative(),
});
export type EmailProxyReadRequest = z.infer<typeof EmailProxyReadRequestSchema>;

export const EmailProxyReadResponseSchema = z.object({
  message: EmailMessageDetailSchema.nullable(),
});
export type EmailProxyReadResponse = z.infer<typeof EmailProxyReadResponseSchema>;

export const EmailProxySendRequestSchema = z
  .object({
    approvalId: z.string().min(1),
    to: z.array(z.string().email()).min(1).max(3),
    subject: z.string().min(1).max(300),
    body: z.string().min(1).max(16_384),
    inReplyTo: z.string().min(1).optional(),
  })
  .strict();
export type EmailProxySendRequest = z.infer<typeof EmailProxySendRequestSchema>;

export const EmailProxySendResponseSchema = z.object({
  sent: z.boolean(),
  messageId: z.string().min(1),
});
export type EmailProxySendResponse = z.infer<typeof EmailProxySendResponseSchema>;

export const OwnerLoginRequestSchema = z.object({
  token: z.string().min(1),
});
export type OwnerLoginRequest = z.infer<typeof OwnerLoginRequestSchema>;

export const AuthStatusSchema = z.object({
  authenticated: z.boolean(),
  authRequired: z.boolean(),
  debugRoutesEnabled: z.boolean(),
  voiceEnabled: z.boolean().optional(),
});
export type AuthStatus = z.infer<typeof AuthStatusSchema>;

export const UserImPayloadSchema = z.object({
  channelId: z.string().min(1),
  externalUserId: z.string().min(1),
  externalMessageId: z.string().min(1),
  text: z.string().min(1),
  command: z.string().min(1).optional(),
});
export type UserImPayload = z.infer<typeof UserImPayloadSchema>;

export const GatewayPatrolScopeSchema = z.enum(['github', 'email', 'website']);
export type GatewayPatrolScope = z.infer<typeof GatewayPatrolScopeSchema>;

export const GatewayPatrolPayloadSchema = z.object({
  kind: z.literal('gateway_patrol'),
  scopes: z.array(GatewayPatrolScopeSchema).min(1),
});
export type GatewayPatrolPayload = z.infer<typeof GatewayPatrolPayloadSchema>;
