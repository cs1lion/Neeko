import { z } from 'zod';
import {
  ActiveCallInviteSchema,
  ApprovalDecisionSchema,
  CallOutcomeSchema,
  DeferredApprovalSchema,
  MemorySummarySchema,
  OutboxMessageSchema,
} from './always-on.js';
import { AvatarCommandSchema, RoomAmbientStateSchema } from './avatar.js';
import { TraceparentSchema } from './traceparent.js';
import { EmotionStateSchema } from './emotion.js';
import { RoomInteractionPayloadSchema, RoomWeatherStateSchema } from './room.js';
import { VoiceTaskCompletedDeltaSchema } from './voice.js';
import { AgentSessionRecordSchema, ProjectionEventSchema } from './agent-session.js';
import { PerformanceCueSchema } from './performance.js';
import {
  PreVerbalSomaticPrimingSchema,
  SomaticBiasProfileSchema,
} from './memory-v2.js';

export const PROTOCOL_VERSION = 1 as const;

export const SessionSnapshotSchema = z.object({
  emotionState: EmotionStateSchema,
  avatarCommand: AvatarCommandSchema,
  ambientState: RoomAmbientStateSchema,
  weatherState: RoomWeatherStateSchema.nullable().optional(),
  pendingApprovals: z.array(DeferredApprovalSchema),
  activeCallInvite: ActiveCallInviteSchema.nullable(),
  recentOutbox: z.array(OutboxMessageSchema),
  memorySummary: MemorySummarySchema,
  activeAgentSessions: z.array(AgentSessionRecordSchema).optional(),
  somaticPriming: PreVerbalSomaticPrimingSchema.optional(),
  somaticBias: SomaticBiasProfileSchema.optional(),
});
export type SessionSnapshot = z.infer<typeof SessionSnapshotSchema>;

const BaseServerEnvelopeFields = {
  protocolVersion: z.literal(PROTOCOL_VERSION),
  serverEpoch: z.string().min(1),
  seq: z.number().int().nonnegative(),
  timestamp: z.string().datetime(),
};

export const ServerToClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('session.snapshot'),
    snapshot: SessionSnapshotSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('emotion.updated'),
    emotionState: EmotionStateSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('avatar.command'),
    avatarCommand: AvatarCommandSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('ambient.updated'),
    ambientState: RoomAmbientStateSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('outbox.message'),
    message: OutboxMessageSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('approval.updated'),
    approval: DeferredApprovalSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('call.invited'),
    invite: ActiveCallInviteSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('call.resolved'),
    callId: z.string().min(1),
    outcome: CallOutcomeSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('memory.updated'),
    memorySummary: MemorySummarySchema,
    somaticPriming: PreVerbalSomaticPrimingSchema.optional(),
    somaticBias: SomaticBiasProfileSchema.optional(),
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('self_awareness.updated'),
    profileRevision: z.number().int().nonnegative(),
    generatedAt: z.string().datetime(),
    ideaCount: z.number().int().nonnegative(),
    gateAllowed: z.boolean(),
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('weather.updated'),
    weatherState: RoomWeatherStateSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('session.projected'),
    projection: ProjectionEventSchema,
  }),
  z.object({
    ...BaseServerEnvelopeFields,
    type: z.literal('pong'),
    clientTimeMs: z.number().int().nonnegative().optional(),
  }),
]);
export type ServerToClientMessage = z.infer<typeof ServerToClientMessageSchema>;

export const ClientToServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('approval.decide'),
    approvalId: z.string().min(1),
    decision: ApprovalDecisionSchema,
    clientRequestId: z.string().min(1),
    traceparent: TraceparentSchema.optional(),
  }),
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('call.response'),
    callId: z.string().min(1),
    outcome: z.enum(['accepted', 'declined']),
    voiceTakeover: z.boolean().optional(),
    traceparent: TraceparentSchema.optional(),
  }),
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('room.interaction'),
    interaction: RoomInteractionPayloadSchema,
    traceparent: TraceparentSchema.optional(),
  }),
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('room.chat'),
    text: z.string().trim().min(1).max(2000),
    clientMessageId: z.string().min(1).max(128),
    traceparent: TraceparentSchema.optional(),
  }),
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('snapshot.request'),
  }),
  z.object({
    protocolVersion: z.literal(PROTOCOL_VERSION),
    type: z.literal('ping'),
    clientTimeMs: z.number().int().nonnegative().optional(),
  }),
]);
export type ClientToServerMessage = z.infer<typeof ClientToServerMessageSchema>;

export const SessionMilestoneKindSchema = z.enum([
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
  'budget_exceeded',
]);
export type SessionMilestoneKind = z.infer<typeof SessionMilestoneKindSchema>;

/**
 * High-signal remote-session milestone already personalized by Deferred Stage B
 * (`expressWithGuardrails`). Gateway queues `utterance` for the active voice
 * call's idle gap, or relays `fallbackText` to IM when no call is active.
 */
export const SessionMilestoneDeltaSchema = z.object({
  kind: z.literal('session.milestone'),
  milestoneKind: SessionMilestoneKindSchema,
  sessionId: z.string().min(1),
  jobId: z.string().min(1).nullable().optional(),
  approvalId: z.string().min(1).nullable().optional(),
  summary: z.string(),
  utterance: z.string().min(1),
  fallbackText: z.string().min(1),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  performanceCue: PerformanceCueSchema.optional(),
  untrusted: z.boolean().default(true),
  idempotencyKey: z.string().min(1),
  traceparent: TraceparentSchema.optional(),
  timestamp: z.string().datetime(),
});
export type SessionMilestoneDelta = z.infer<typeof SessionMilestoneDeltaSchema>;

export const BrainDeltaEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('emotion.updated'),
    emotionState: EmotionStateSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('avatar.command'),
    avatarCommand: AvatarCommandSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('ambient.updated'),
    ambientState: RoomAmbientStateSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('outbox.message'),
    message: OutboxMessageSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('approval.updated'),
    approval: DeferredApprovalSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('call.invited'),
    invite: ActiveCallInviteSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('call.resolved'),
    callId: z.string().min(1),
    outcome: CallOutcomeSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('memory.updated'),
    memorySummary: MemorySummarySchema,
    somaticPriming: PreVerbalSomaticPrimingSchema.optional(),
    somaticBias: SomaticBiasProfileSchema.optional(),
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('self_awareness.updated'),
    profileRevision: z.number().int().nonnegative(),
    generatedAt: z.string().datetime(),
    ideaCount: z.number().int().nonnegative(),
    gateAllowed: z.boolean(),
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('weather.updated'),
    weatherState: RoomWeatherStateSchema,
    timestamp: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('session.projected'),
    projection: ProjectionEventSchema,
    timestamp: z.string().datetime(),
  }),
  SessionMilestoneDeltaSchema,
  VoiceTaskCompletedDeltaSchema,
]);
export type BrainDeltaEvent = z.infer<typeof BrainDeltaEventSchema>;

export const BrainEventPushBatchSchema = z.object({
  events: z.array(BrainDeltaEventSchema),
});
export type BrainEventPushBatch = z.infer<typeof BrainEventPushBatchSchema>;
