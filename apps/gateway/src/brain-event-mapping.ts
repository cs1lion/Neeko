import {
  PROTOCOL_VERSION,
  type BrainDeltaEvent,
  type ServerToClientMessage,
} from '@neeko/protocol';

export interface BrainEventEnvelope {
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  readonly serverEpoch: string;
  readonly seq: number;
}

/**
 * Pure mapping from Brain delta events to `/ws` ServerToClient messages.
 * Exported so the sync evaluation suite exercises the exact production mapping
 * instead of a duplicated test-only switch.
 */
export function mapBrainDeltaToServerMessage(
  delta: BrainDeltaEvent,
  envelope: BrainEventEnvelope,
): ServerToClientMessage | null {
  const base = {
    protocolVersion: envelope.protocolVersion,
    serverEpoch: envelope.serverEpoch,
    seq: envelope.seq,
    timestamp: delta.timestamp,
  };

  switch (delta.kind) {
    case 'emotion.updated':
      return { ...base, type: 'emotion.updated', emotionState: delta.emotionState };
    case 'avatar.command':
      return { ...base, type: 'avatar.command', avatarCommand: delta.avatarCommand };
    case 'ambient.updated':
      return { ...base, type: 'ambient.updated', ambientState: delta.ambientState };
    case 'outbox.message':
      return { ...base, type: 'outbox.message', message: delta.message };
    case 'approval.updated':
      return { ...base, type: 'approval.updated', approval: delta.approval };
    case 'call.invited':
      return { ...base, type: 'call.invited', invite: delta.invite };
    case 'call.resolved':
      return { ...base, type: 'call.resolved', callId: delta.callId, outcome: delta.outcome };
    case 'memory.updated':
      return {
        ...base,
        type: 'memory.updated',
        memorySummary: delta.memorySummary,
        ...(delta.somaticPriming ? { somaticPriming: delta.somaticPriming } : {}),
        ...(delta.somaticBias ? { somaticBias: delta.somaticBias } : {}),
      };
    case 'self_awareness.updated':
      return {
        ...base,
        type: 'self_awareness.updated',
        profileRevision: delta.profileRevision,
        generatedAt: delta.generatedAt,
        ideaCount: delta.ideaCount,
        gateAllowed: delta.gateAllowed,
      };
    case 'weather.updated':
      return { ...base, type: 'weather.updated', weatherState: delta.weatherState };
    case 'session.projected':
      return { ...base, type: 'session.projected', projection: delta.projection };
    case 'session.milestone':
    case 'voice.task_completed':
      return null;
  }
}
