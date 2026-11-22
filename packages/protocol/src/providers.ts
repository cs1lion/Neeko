import type { z } from 'zod';
import type {
  DeferredApproval,
  InboxEvent,
  OutboxChannel,
  OutboxMessage,
} from './always-on.js';

// =============================================================================
// 1. ReasoningModelProvider — Background structured reasoning & tool execution
// =============================================================================

export interface ReasoningMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly toolCallId?: string;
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
}

export interface ReasoningStructuredRequest<TOutput> {
  readonly systemPrompt: string;
  readonly messages: readonly ReasoningMessage[];
  readonly outputSchema: z.ZodType<TOutput>;
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface ReasoningStructuredResponse<TOutput> {
  readonly data: TOutput;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

export interface ReasoningToolRequest {
  readonly systemPrompt: string;
  readonly messages: readonly ReasoningMessage[];
  readonly tools: readonly ReasoningToolDefinition[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface ReasoningToolResponse {
  readonly text: string | null;
  readonly toolCalls: readonly ReasoningToolCall[];
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

/**
 * Provider-agnostic interface for background thinking, structured JSON output,
 * and tool-calling orchestration. Implemented by vendor adapters outside protocol.
 */
export interface ReasoningModelProvider {
  readonly providerId: string;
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
