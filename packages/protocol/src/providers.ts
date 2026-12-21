import { z } from 'zod';
import {
  OutboxChannelSchema,
  OutboxPrioritySchema,
  type BrainWakeStatus,
  type DeferredApproval,
  type InboxEvent,
  type OutboxChannel,
  type OutboxMessage,
  type ToolFact,
} from './always-on.js';
import { AvatarCommandSchema } from './avatar.js';
import { AffectDeltaSchema } from './emotion-engine.js';
import { EmotionMomentTypeSchema, type EmotionState } from './emotion.js';
import type { MindPersonaGuidance } from './memory-v2.js';

// =============================================================================
// 0. Clock — Deterministic injectable time abstraction
// =============================================================================

export interface Clock {
  now(): Date;
  nowMs(): number;
  nowIso(): string;
}

export const systemClock: Clock = {
  now: () => new Date(),
  nowMs: () => Date.now(),
  nowIso: () => new Date().toISOString(),
};

export interface FixedClock extends Clock {
  setNow(isoOrMs: string | number): void;
  advanceMs(deltaMs: number): void;
}

export function createFixedClock(initialIso: string): FixedClock {
  let currentMs = Date.parse(initialIso);
  if (Number.isNaN(currentMs)) {
    throw new Error(`Invalid ISO timestamp for FixedClock: ${initialIso}`);
  }
  return {
    now: () => new Date(currentMs),
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    setNow(isoOrMs: string | number) {
      const next = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
      if (Number.isNaN(next)) {
        throw new Error(`Invalid timestamp for FixedClock: ${String(isoOrMs)}`);
      }
      currentMs = next;
    },
    advanceMs(deltaMs: number) {
      currentMs += deltaMs;
    },
  };
}

// =============================================================================
// 1. ReasoningModelProvider — Background structured reasoning & tool execution
// =============================================================================

export interface ReasoningMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly ReasoningToolCall[];
}

export interface ReasoningToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface ReasoningToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  /**
   * Opaque provider-specific metadata that must be echoed back verbatim on the next turn
   * (e.g. Gemini's `extra_content.google.thought_signature` on function calls; dropping it
   * makes the follow-up tool turn fail with HTTP 400 "missing a thought_signature").
   */
  readonly extraContent?: Readonly<Record<string, unknown>>;
}

export interface ReasoningStructuredRequest<TOutput> {
  readonly systemPrompt: string;
  readonly messages: readonly ReasoningMessage[];
  readonly outputSchema: z.ZodType<TOutput, z.ZodTypeDef, unknown>;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

export interface ReasoningUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Prompt-cache hit tokens when the provider reports them. */
  readonly cachedInputTokens?: number;
}

export interface ReasoningStructuredResponse<TOutput> {
  readonly data: TOutput;
  readonly usage?: ReasoningUsage;
}

export interface ReasoningToolRequest {
  readonly systemPrompt: string;
  readonly messages: readonly ReasoningMessage[];
  readonly tools: readonly ReasoningToolDefinition[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

export interface ReasoningToolResponse {
  readonly text: string | null;
  readonly toolCalls: readonly ReasoningToolCall[];
  readonly usage?: ReasoningUsage;
}

/**
 * Provider-agnostic interface for background thinking, structured JSON output,
 * and tool-calling orchestration. Implemented by vendor adapters outside protocol.
 */
export interface ReasoningModelProvider {
  readonly providerId: string;
  /** Optional active model identifier surfaced on OTel `gen_ai.chat` spans and usage accounting. */
  readonly modelId?: string;
  generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>>;
  generateWithTools(request: ReasoningToolRequest): Promise<ReasoningToolResponse>;
}

// =============================================================================
// 2. RealtimeSessionProvider — Full-duplex audio/vision + barge-in + tools
// =============================================================================

export interface RealtimeAudioChunk {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly sampleRateHz: number;
  readonly timestampMs: number;
}

export interface RealtimeVisionFrame {
  readonly data: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly timestampMs: number;
}

export interface RealtimeToolCallEvent {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface RealtimeSessionConfig {
  readonly sessionId: string;
  readonly systemInstructions: string;
  readonly voiceId?: string;
  readonly tools?: readonly ReasoningToolDefinition[];
}

export interface RealtimeSessionHandle {
  readonly sessionId: string;
  sendAudioChunk(chunk: RealtimeAudioChunk): Promise<void>;
  sendVisionFrame(frame: RealtimeVisionFrame): Promise<void>;
  sendTextInput(text: string): Promise<void>;
  /** Trigger user barge-in: immediately halt model audio generation. */
  interrupt(): Promise<void>;
  submitToolResult(callId: string, result: Record<string, unknown>): Promise<void>;
  onAudioOutput(handler: (chunk: RealtimeAudioChunk) => void): () => void;
  onTranscript(handler: (event: { role: 'user' | 'assistant'; text: string; isFinal: boolean }) => void): () => void;
  onBargeIn(handler: () => void): () => void;
  onToolCall(handler: (event: RealtimeToolCallEvent) => Promise<void> | void): () => void;
  disconnect(): Promise<void>;
}

/**
 * Provider-agnostic interface for live bidirectional voice/video sessions.
 */
export interface RealtimeSessionProvider {
  readonly providerId: string;
  connect(config: RealtimeSessionConfig): Promise<RealtimeSessionHandle>;
}

// =============================================================================
// 3. ChannelAdapter — Unified IM & Push/Call Notification abstraction
// =============================================================================

export interface ChannelDeliveryResult {
  readonly delivered: boolean;
  readonly externalMessageId?: string;
  readonly error?: string;
}

/**
 * Unified channel contract for Telegram, Bark, APNs / CallKit deep-links, etc.
 */
export interface ChannelAdapter {
  readonly channelId: string;
  readonly supportedChannels: readonly OutboxChannel[];
  send(message: OutboxMessage): Promise<ChannelDeliveryResult>;
  sendApprovalCard?(approval: DeferredApproval): Promise<ChannelDeliveryResult>;
  updateApprovalCard?(approval: DeferredApproval): Promise<ChannelDeliveryResult>;
  onInbound?(handler: (event: InboxEvent) => Promise<void> | void): () => void;
}

// =============================================================================
// 4. ActionPlugin — Neuro-style extensible games / apps / external capabilities
// =============================================================================

export interface ActionDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** If true, Brain MUST create a DeferredApproval before executing. */
  readonly requiresApproval: boolean;
}

export interface ActionInvocation {
  readonly actionName: string;
  readonly arguments: Record<string, unknown>;
  readonly approvalId?: string;
}

export interface ActionExecutionResult {
  readonly success: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: string;
}

/**
 * Extensible plugin contract for external games, Android containers, desktop
 * tools, or third-party integrations.
 */
export interface ActionPlugin {
  readonly pluginId: string;
  readonly name: string;
  readonly description: string;
  readonly actions: readonly ActionDescriptor[];
  execute(invocation: ActionInvocation): Promise<ActionExecutionResult>;
}

// =============================================================================
// 5. PersonaExpressionProvider — ADR-005 foreground persona expression
// =============================================================================

export const PersonaExpressionOutputSchema = z.object({
  utterance: z.string().min(1).max(600),
  avatarCommand: AvatarCommandSchema.optional(),
  channel: OutboxChannelSchema,
  priority: OutboxPrioritySchema,
  suggestedMoment: EmotionMomentTypeSchema.nullable().optional(),
  /** Optional secondary semantic affect appraisal; hard-clamped by Brain. */
  affectDelta: AffectDeltaSchema.optional(),
  /**
   * Optional minimal SAIBA performance cue (mood/gaze/gesture/foley/fit) for the
   * IM Stage B -> client 5-channel orchestration + Foley path. Kept loose at the
   * persona boundary so one malformed token never discards the whole utterance;
   * GovernedBrain sanitizes it through the shared guard before use.
   */
  performanceCue: z.unknown().optional(),
});
export type PersonaExpressionOutput = z.infer<typeof PersonaExpressionOutputSchema>;

export interface PersonaExpressionInput {
  readonly facts: readonly ToolFact[];
  readonly soulExcerpt: string;
  readonly emotionState: EmotionState;
  readonly recentMessages: readonly string[];
  readonly pendingApproval?: DeferredApproval | null;
  readonly nowIso: string;
  readonly signal?: AbortSignal;
  readonly mindGuidance?: MindPersonaGuidance;
}

/**
 * Provider-agnostic foreground persona layer (ADR-005).
 * Translates calm, structured ToolFacts into Neeko's voice and 3D avatar cues.
 */
export interface PersonaExpressionProvider {
  readonly providerId: string;
  express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput>;
}

// =============================================================================
// 6. BrainWakeController — Edge-to-InstaBox wake hook
// =============================================================================

export class BrainCooldownError extends Error {
  public readonly status = 409 as const;
  public readonly cooldownUntil?: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    options: { readonly cooldownUntil?: string; readonly retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'BrainCooldownError';
    this.cooldownUntil = options.cooldownUntil;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export interface BrainWakeController {
  readonly controllerId: string;
  ensureAwake(): Promise<void>;
  getStatus?(): Promise<BrainWakeStatus>;
}
