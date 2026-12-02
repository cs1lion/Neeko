import { z } from 'zod';
import { ToolFactSchema } from './always-on.js';
import { StructuredDirectiveChannelsSchema } from './choreography.js';
import { EmotionStateSchema } from './emotion.js';

/**
 * WebSocket close code sent to a prior owner voice connection when a new
 * connection smoothly takes over the single active voice session lock.
 * Clients MUST NOT auto-reconnect when closed with this code.
 */
export const VOICE_CLOSE_CODE_REPLACED = 4009 as const;

export const MAX_VOICE_VISION_BYTES = 120 * 1024;
export const VOICE_AUDIO_UP_SAMPLE_RATE_HZ = 16_000 as const;
export const VOICE_AUDIO_DOWN_SAMPLE_RATE_HZ = 24_000 as const;

export const VOICE_BINARY_FRAME_TYPES = {
  audioUp: 0x01,
  visionUp: 0x02,
  audioDown: 0x11,
} as const;

export const VoiceVadProfileSchema = z.enum(['headset', 'speaker']);
export type VoiceVadProfile = z.infer<typeof VoiceVadProfileSchema>;

export const VoiceInputModeSchema = z.enum(['vad', 'ptt']);
export type VoiceInputMode = z.infer<typeof VoiceInputModeSchema>;

export const VoiceBodyPostureSchema = z.enum(['stand', 'sit']);
export type VoiceBodyPosture = z.infer<typeof VoiceBodyPostureSchema>;

export const VoiceBodyOutfitSchema = z.enum(['work', 'off_duty']);
export type VoiceBodyOutfit = z.infer<typeof VoiceBodyOutfitSchema>;

export const VoiceBodyStateSchema = z.object({
  posture: VoiceBodyPostureSchema,
  outfit: VoiceBodyOutfitSchema,
  lastInteractionSec: z.number().nonnegative(),
});
export type VoiceBodyState = z.infer<typeof VoiceBodyStateSchema>;

export const VoiceDirectivePayloadSchema = z
  .object({
    mood: z.string().min(1).optional(),
    vfx: z.string().min(1).optional(),
    eye: z.string().min(1).optional(),
    motion: z.string().min(1).optional(),
    combo: z.string().min(1).optional(),
    outfit: VoiceBodyOutfitSchema.optional(),
    gaze: z.string().min(1).optional(),
    blush: z.boolean().optional(),
    quietListen: z.boolean().optional(),
  })
  .merge(StructuredDirectiveChannelsSchema);
export type VoiceDirectivePayload = z.infer<typeof VoiceDirectivePayloadSchema>;
export const StructuredVoiceDirectivePayloadSchema = VoiceDirectivePayloadSchema;
export type StructuredVoiceDirectivePayload = VoiceDirectivePayload;

export const VoiceClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('voice.hello'),
    protocolVersion: z.literal(1),
    clientSampleRateHz: z.number().int().min(8_000).max(192_000),
    vadProfile: VoiceVadProfileSchema.default('headset'),
    mode: VoiceInputModeSchema.default('vad'),
    callId: z.string().min(1).optional(),
    inviteReason: z.string().min(1).max(600).optional(),
    bodyState: VoiceBodyStateSchema.optional(),
  }),
  z.object({
    type: z.literal('voice.body_state'),
    turnId: z.number().int().nonnegative(),
    bodyState: VoiceBodyStateSchema,
  }),
  z.object({
    type: z.literal('voice.utterance.start'),
    turnId: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('voice.utterance.end'),
    turnId: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('voice.barge_in'),
    interruptedTurnId: z.number().int().nonnegative(),
    playedMs: z.number().int().nonnegative(),
    playedCharHint: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('voice.playback.progress'),
    turnId: z.number().int().positive(),
    playedMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('voice.mode.update'),
    vadProfile: VoiceVadProfileSchema.optional(),
    muted: z.boolean().optional(),
    mode: VoiceInputModeSchema.optional(),
  }),
  z.object({
    type: z.literal('voice.ping'),
    clientTimeMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('voice.bye'),
    reason: z.literal('user_hangup'),
  }),
]);
export type VoiceClientMessage = z.infer<typeof VoiceClientMessageSchema>;

export const FillerRouteReasonSchema = z.enum([
  'emitted',
  'skip_greeting',
  'skip_negative',
  'skip_short',
  'skip_no_manifest',
  'skip_cooldown',
]);
export type FillerRouteReason = z.infer<typeof FillerRouteReasonSchema>;

export const VoiceServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('voice.ready'),
    sessionId: z.string().min(1),
    activeTurnId: z.number().int().nonnegative(),
    ttsSampleRateHz: z.literal(VOICE_AUDIO_DOWN_SAMPLE_RATE_HZ),
    budgetRemainingCny: z.number().nonnegative(),
    vadProfile: VoiceVadProfileSchema,
    contextStatus: z.enum(['loaded', 'degraded']),
  }),
  z.object({
    type: z.literal('voice.asr.transcript'),
    turnId: z.number().int().positive(),
    text: z.string(),
    isFinal: z.boolean(),
  }),
  z.object({
    type: z.literal('voice.assistant.text_delta'),
    turnId: z.number().int().positive(),
    seq: z.number().int().nonnegative(),
    textDelta: z.string(),
    emotionHint: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('voice.assistant.filler'),
    turnId: z.number().int().positive(),
    fillerId: z.string().min(1),
    text: z.string().min(1),
    directive: VoiceDirectivePayloadSchema,
    audioUrl: z.string().min(1),
    fillerRouteReason: FillerRouteReasonSchema.optional(),
  }),
  z.object({
    type: z.literal('voice.assistant.directive'),
    turnId: z.number().int().positive(),
    /**
     * Optional TTS sentence segment index (0-based) for timeline-aligned emotion
     * triggering. When present the client queues the cue until the segment's audio
     * actually starts playing; absent directives apply immediately (backward compat).
     */
    segmentId: z.number().int().nonnegative().optional(),
    source: z.enum(['filler', 'llm']),
    priority: z.union([z.literal(1), z.literal(2)]),
    directive: VoiceDirectivePayloadSchema,
    guardFlags: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal('voice.assistant.segment_boundary'),
    turnId: z.number().int().positive(),
    segmentId: z.number().int().nonnegative(),
    /**
     * Guaranteed-lower-bound byte offset into the turn's TTS PCM stream: total TTS
     * bytes the gateway had already emitted when this sentence's text was pushed.
     * Sentence audio starts at or after this byte (vendors synthesize sequentially).
     */
    startByte: z.number().int().nonnegative(),
    /**
     * Text-share estimate of the sentence start on the TTS-relative timeline (chars
     * / estimated chars-per-second). The client combines it with the byte lower
     * bound to pick a never-early, bounded-late trigger point.
     */
    estStartMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('voice.assistant.turn_end'),
    turnId: z.number().int().positive(),
    fullPlayedText: z.string(),
    truncated: z.boolean(),
    fillerRouteReason: FillerRouteReasonSchema.optional(),
  }),
  z.object({
    type: z.literal('voice.turn_aborted'),
    turnId: z.number().int().nonnegative(),
    reason: z.enum(['barge_in', 'budget_limit', 'upstream_error', 'replaced']),
  }),
  z.object({
    type: z.literal('voice.tool.queued'),
    turnId: z.number().int().nonnegative(),
    toolName: z.string().min(1),
    label: z.string().min(1),
  }),
  z.object({
    type: z.literal('voice.error'),
    code: z.string().min(1),
    message: z.string().min(1),
    recoverable: z.boolean(),
  }),
  z.object({
    type: z.literal('voice.pong'),
    clientTimeMs: z.number().int().nonnegative().optional(),
  }),
]);
export type VoiceServerMessage = z.infer<typeof VoiceServerMessageSchema>;

export interface VoiceAudioUpFrame {
  readonly frameType: typeof VOICE_BINARY_FRAME_TYPES.audioUp;
  readonly turnId: number;
  readonly pcmBytes: Uint8Array;
}

export interface VoiceVisionUpFrame {
  readonly frameType: typeof VOICE_BINARY_FRAME_TYPES.visionUp;
  readonly turnId: number;
  readonly timestampMs: number;
  readonly jpegBytes: Uint8Array;
}

export interface VoiceAudioDownFrame {
  readonly frameType: typeof VOICE_BINARY_FRAME_TYPES.audioDown;
  readonly turnId: number;
  readonly seq: number;
  readonly pcmBytes: Uint8Array;
}

export type DecodedVoiceBinaryFrame =
  | VoiceAudioUpFrame
  | VoiceVisionUpFrame
  | VoiceAudioDownFrame;

function assertUint32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError(`Invalid uint32 ${label}: ${value}`);
  }
  return value;
}

/**
 * Pack uplink PCM16 audio frame: `[0x01][turnId: uint32 BE][pcm16LeBytes...]`.
 */
export function encodeVoiceAudioUpFrame(turnId: number, pcmBytes: Uint8Array): Uint8Array {
  const safeTurnId = assertUint32(turnId, 'turnId');
  const out = new Uint8Array(5 + pcmBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = VOICE_BINARY_FRAME_TYPES.audioUp;
  view.setUint32(1, safeTurnId, false);
  out.set(pcmBytes, 5);
  return out;
}

export function decodeVoiceAudioUpFrame(frame: Uint8Array): VoiceAudioUpFrame {
  if (frame.byteLength < 5) {
    throw new Error(`Truncated 0x01 audio uplink frame (${frame.byteLength} bytes)`);
  }
  if (frame[0] !== VOICE_BINARY_FRAME_TYPES.audioUp) {
    throw new Error(`Unexpected voice binary frame type 0x${frame[0]!.toString(16)}, expected 0x01`);
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    frameType: VOICE_BINARY_FRAME_TYPES.audioUp,
    turnId: view.getUint32(1, false),
    pcmBytes: frame.subarray(5),
  };
}

/**
 * Pack uplink JPEG vision frame: `[0x02][turnId: uint32 BE][timestampMs: uint64 BE][jpegBytes...]`.
 */
export function encodeVoiceVisionUpFrame(
  turnId: number,
  timestampMs: number,
  jpegBytes: Uint8Array,
): Uint8Array {
  const safeTurnId = assertUint32(turnId, 'turnId');
  if (!Number.isInteger(timestampMs) || timestampMs < 0) {
    throw new RangeError(`Invalid timestampMs: ${timestampMs}`);
  }
  if (jpegBytes.byteLength > MAX_VOICE_VISION_BYTES) {
    throw new RangeError(
      `Vision JPEG payload exceeds ${MAX_VOICE_VISION_BYTES} bytes (${jpegBytes.byteLength})`,
    );
  }
  const out = new Uint8Array(13 + jpegBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = VOICE_BINARY_FRAME_TYPES.visionUp;
  view.setUint32(1, safeTurnId, false);
  view.setBigUint64(5, BigInt(timestampMs), false);
  out.set(jpegBytes, 13);
  return out;
}

export function decodeVoiceVisionUpFrame(frame: Uint8Array): VoiceVisionUpFrame {
  if (frame.byteLength < 13) {
    throw new Error(`Truncated 0x02 vision uplink frame (${frame.byteLength} bytes)`);
  }
  if (frame[0] !== VOICE_BINARY_FRAME_TYPES.visionUp) {
    throw new Error(`Unexpected voice binary frame type 0x${frame[0]!.toString(16)}, expected 0x02`);
  }
  const jpegBytes = frame.subarray(13);
  if (jpegBytes.byteLength > MAX_VOICE_VISION_BYTES) {
    throw new RangeError(
      `Vision JPEG payload exceeds ${MAX_VOICE_VISION_BYTES} bytes (${jpegBytes.byteLength})`,
    );
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    frameType: VOICE_BINARY_FRAME_TYPES.visionUp,
    turnId: view.getUint32(1, false),
    timestampMs: Number(view.getBigUint64(5, false)),
    jpegBytes,
  };
}

/**
 * Pack downlink PCM24 audio frame: `[0x11][turnId: uint32 BE][seq: uint32 BE][pcm24LeBytes...]`.
 */
export function encodeVoiceAudioDownFrame(
  turnId: number,
  seq: number,
  pcmBytes: Uint8Array,
): Uint8Array {
  const safeTurnId = assertUint32(turnId, 'turnId');
  const safeSeq = assertUint32(seq, 'seq');
  const out = new Uint8Array(9 + pcmBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = VOICE_BINARY_FRAME_TYPES.audioDown;
  view.setUint32(1, safeTurnId, false);
  view.setUint32(5, safeSeq, false);
  out.set(pcmBytes, 9);
  return out;
}

export function decodeVoiceAudioDownFrame(frame: Uint8Array): VoiceAudioDownFrame {
  if (frame.byteLength < 9) {
    throw new Error(`Truncated 0x11 audio downlink frame (${frame.byteLength} bytes)`);
  }
  if (frame[0] !== VOICE_BINARY_FRAME_TYPES.audioDown) {
    throw new Error(`Unexpected voice binary frame type 0x${frame[0]!.toString(16)}, expected 0x11`);
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    frameType: VOICE_BINARY_FRAME_TYPES.audioDown,
    turnId: view.getUint32(1, false),
    seq: view.getUint32(5, false),
    pcmBytes: frame.subarray(9),
  };
}

export function decodeVoiceBinaryFrame(frame: Uint8Array): DecodedVoiceBinaryFrame {
  if (frame.byteLength < 1) {
    throw new Error('Truncated empty voice binary frame');
  }
  switch (frame[0]) {
    case VOICE_BINARY_FRAME_TYPES.audioUp:
      return decodeVoiceAudioUpFrame(frame);
    case VOICE_BINARY_FRAME_TYPES.visionUp:
      return decodeVoiceVisionUpFrame(frame);
    case VOICE_BINARY_FRAME_TYPES.audioDown:
      return decodeVoiceAudioDownFrame(frame);
    default:
      throw new Error(`Unknown voice binary frame type 0x${frame[0]!.toString(16)}`);
  }
}

// =============================================================================
// Brain <-> Gateway Voice Context & Call Summary Contracts
// =============================================================================

export const VoiceToolDescriptorSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  requiresApproval: z.boolean(),
});
export type VoiceToolDescriptor = z.infer<typeof VoiceToolDescriptorSchema>;

export const VoiceContextSnapshotSchema = z.object({
  soulExcerpt: z.string().min(1),
  emotionState: EmotionStateSchema,
  recentDiarySummary: z.string(),
  recentTurnHighlights: z.array(z.string()),
  pendingApprovalsSummary: z.array(z.string()),
  availableTools: z.array(VoiceToolDescriptorSchema),
});
export type VoiceContextSnapshot = z.infer<typeof VoiceContextSnapshotSchema>;

export const VoiceCallTodoSchema = z.object({
  label: z.string().min(1).max(200),
  fireAtIso: z.string().datetime().optional(),
});
export type VoiceCallTodo = z.infer<typeof VoiceCallTodoSchema>;

export const VoiceCallSummaryEndReasonSchema = z.enum([
  'user_hangup',
  'ws_disconnect',
  'idle_timeout',
  'budget_exceeded',
  'replaced',
]);
export type VoiceCallSummaryEndReason = z.infer<typeof VoiceCallSummaryEndReasonSchema>;

export const VoiceCallSummaryPayloadSchema = z.object({
  callSessionId: z.string().min(1),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  endReason: VoiceCallSummaryEndReasonSchema,
  durationSec: z.number().int().nonnegative(),
  validTurnCount: z.number().int().nonnegative(),
  transcriptHighlights: z.array(z.string()),
  summaryText: z.string().min(1),
  todos: z.array(VoiceCallTodoSchema).default([]),
  visionObserved: z.boolean().default(false),
});
export type VoiceCallSummaryPayload = z.infer<typeof VoiceCallSummaryPayloadSchema>;

export const VoiceTaskCompletedDeltaSchema = z.object({
  kind: z.literal('voice.task_completed'),
  voiceSessionId: z.string().min(1),
  taskId: z.string().min(1),
  fact: ToolFactSchema,
  suggestedUtterance: z.string().min(1).optional(),
  timestamp: z.string().datetime(),
});
export type VoiceTaskCompletedDelta = z.infer<typeof VoiceTaskCompletedDeltaSchema>;

// =============================================================================
// Modular ASR & TTS Sub-Provider Abstractions (used by Gateway pipeline)
// =============================================================================

export interface AsrStreamSession {
  readonly turnId: number;
  pushPcm(pcm16Le: Uint8Array): Promise<void>;
  finishUtterance(): Promise<string>;
  abort(): Promise<void>;
  onPartial(handler: (text: string) => void): () => void;
  onFinal(handler: (text: string) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
}

export interface AsrStreamProvider {
  readonly providerId: string;
  warmUp?(): Promise<void>;
  startUtterance(turnId: number): Promise<AsrStreamSession>;
  closeIdle?(): Promise<void>;
}

export interface TtsVoiceConfig {
  readonly voiceId: string;
  readonly model?: string;
  readonly sampleRateHz?: 16_000 | 24_000;
  readonly speed?: number;
}

export interface TtsStreamSession {
  readonly turnId: number;
  pushTextDelta(text: string): Promise<void>;
  finishText(): Promise<void>;
  abort(): Promise<void>;
  onPcmChunk(handler: (pcmLe: Uint8Array, seq: number) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
}

export interface TtsStreamProvider {
  readonly providerId: string;
  connect(turnId: number, config: TtsVoiceConfig): Promise<TtsStreamSession>;
}
