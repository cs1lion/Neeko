import { SpanKind, SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api';
import { ATTR, injectTraceparentFromSpan, SPAN_NAMES } from '@neeko/telemetry';
import {
  FastDecisionMemoryHintDomainSchema,
  FastDecisionOutputSchema,
  type FastDecisionInput,
  type FastDecisionMemoryHintDomain,
  type FastDecisionOutput,
  type FastDecisionProvider,
  type FastReaction,
} from '@neeko/protocol';
import type { VoiceDecisionVendor } from './budget-tracker.js';
import { recordChatUsage } from './fast-voice-llm.js';

export const DEFAULT_FAST_DECISION_TIMEOUT_MS = 220;
export const DEFAULT_HOSTED_DECISION_TIMEOUT_MS = 260;
export const DEFAULT_GEMINI_DECISION_URL =
  'https://generativelanguage.googleapis.com/v1beta/decisions';
export const DEFAULT_GEMINI_DECISION_MODEL = 'gemini-decision-1';
export const DEFAULT_OPENAI_DECISIONS_URL = 'https://api.openai.com/v1/decisions';
export const DEFAULT_OPENAI_DECISIONS_MODEL = 'gpt-6-luna';

export interface FastDecisionUsageEvent {
  readonly vendor: VoiceDecisionVendor;
  readonly inputTokens: number;
  readonly cachedInputTokens?: number;
}

/**
 * Wraps raw signed 16-bit little-endian PCM bytes in a standard 44-byte RIFF/WAV
 * container so hosted audio-capable decision APIs receive an explicit `audio/wav` payload.
 */
export function wrapPcm16LeAsWav(
  pcm16Le: Uint8Array,
  sampleRateHz = 16_000,
  channels = 1,
): Uint8Array {
  const safeRate = Math.max(8_000, Math.round(sampleRateHz));
  const safeChannels = Math.max(1, Math.min(2, Math.round(channels)));
  const bitsPerSample = 16;
  const blockAlign = (safeChannels * bitsPerSample) >>> 3;
  const byteRate = safeRate * blockAlign;
  const dataSize = pcm16Le.byteLength;

  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer, wav.byteOffset, 44);

  // "RIFF"
  wav[0] = 0x52;
  wav[1] = 0x49;
  wav[2] = 0x46;
  wav[3] = 0x46;
  view.setUint32(4, 36 + dataSize, true);
  // "WAVE"
  wav[8] = 0x57;
  wav[9] = 0x41;
  wav[10] = 0x56;
  wav[11] = 0x45;
  // "fmt "
  wav[12] = 0x66;
  wav[13] = 0x6d;
  wav[14] = 0x74;
  wav[15] = 0x20;
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, safeChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  // "data"
  wav[36] = 0x64;
  wav[37] = 0x61;
  wav[38] = 0x74;
  wav[39] = 0x61;
  view.setUint32(40, dataSize, true);
  wav.set(pcm16Le, 44);
  return wav;
}

/**
 * Lightweight `gen_ai.chat` span for the sub-220ms decision calls (#77).
 * Parent comes from the active OTel context so `neeko.voice.turn` can adopt it.
 */
async function withDecisionSpan<T>(
  tracer: Tracer,
  attributes: Record<string, string | number | boolean>,
  run: (span: Span) => Promise<T>,
): Promise<T> {
  const span = tracer.startSpan(SPAN_NAMES.GEN_AI_CHAT, {
    kind: SpanKind.CLIENT,
    attributes,
  });
  try {
    return await run(span);
  } finally {
    try {
      span.end();
    } catch {
      // Telemetry must never break the decision path.
    }
  }
}

function recordDecisionFailure(span: Span, err: unknown): void {
  try {
    span.recordException(err instanceof Error ? err : new Error(String(err)));
    span.setStatus({ code: SpanStatusCode.ERROR });
  } catch {
    // non-fatal
  }
}

const PUNCTUATION_STRIP_RE = /[\s。！？!?，,、；;：:~…．.·'"“”‘’（）()]+/g;

const EXPLICIT_BARGE_IN_RE =
  /^(?:等等|等一下|等下|等会|等一会|停|停下|停一下|暂停|打住|闭嘴|别说了|先别说|算了|不对|不是|错了|换一个|换个|重新说|重来|打断|等会儿|wait|stop|holdon|cancel|nevermind)/i;

const INLINE_BARGE_IN_RE =
  /(?:等等|等一下|停一下|别说了|先别说|打住|不对|不是这样|换一个|重新说|闭嘴)/;

const BACKCHANNEL_RE =
  /^(?:嗯+|嗯哼|嗯嗯|哦+|噢+|啊+|呀|对|对对|对对对|对呀|对的|是的|没错|是吗|真的吗|原来如此|哈哈+|嘿嘿+|呵呵+|好|好呀|好的|好嘞|行|可以|继续|继续说|接着说|你继续|说下去|然后呢|我在听|听着呢|收到|了解|明白|懂了|ok|okay|yeah|yep|yes|right|mhm|uhhuh|uh-huh|aha|cool|nice|gotcha|sure)+$/i;

const LAUGH_RE = /(?:哈哈|嘿嘿|呵呵|lol|haha)/i;

function stripForClassifier(text: string): string {
  return text.trim().replace(PUNCTUATION_STRIP_RE, '');
}

/**
 * Zero-latency deterministic local classifier for full-duplex turn-taking.
 * Distinguishes backchannels ("嗯嗯/对/哈哈/继续") from explicit barge-ins
 * ("等等/停/不对/换一个") and short acoustic noise in < 1ms without network I/O.
 */
export class DeterministicFastDecisionFallback implements FastDecisionProvider {
  public readonly providerId = 'deterministic-fallback';

  public async decide(input: FastDecisionInput): Promise<FastDecisionOutput> {
    const raw = input.transcript.trim();
    const compact = stripForClassifier(raw);

    if (compact.length === 0) {
      return {
        turnAction: 'ignore_noise',
        escalateToSlowBrain: false,
        confidence: 0.96,
        latencyMs: 0,
        source: 'fallback',
      };
    }

    const isExplicitBargeIn =
      EXPLICIT_BARGE_IN_RE.test(compact) || INLINE_BARGE_IN_RE.test(compact);

    if (isExplicitBargeIn) {
      const reaction: FastReaction = input.assistantBusy
        ? { foleyCategory: 'interrupted_oh', immediateMood: 'surprised', gazeShift: 'camera' }
        : { immediateMood: 'neutral', gazeShift: 'camera' };
      return {
        turnAction: input.assistantBusy || input.isFinal ? 'interrupt_and_reply' : 'yield_and_listen',
        fastReaction: reaction,
        escalateToSlowBrain: input.assistantBusy || input.isFinal,
        confidence: 0.92,
        latencyMs: 0,
        source: 'fallback',
      };
    }

    if (BACKCHANNEL_RE.test(compact)) {
      const immediateMood = LAUGH_RE.test(compact) ? 'happy' : 'relaxed';
      if (input.assistantBusy) {
        return {
          turnAction: 'backchannel_only',
          fastReaction: {
            immediateMood,
            gazeShift: 'camera',
          },
          escalateToSlowBrain: false,
          confidence: 0.9,
          latencyMs: 0,
          source: 'fallback',
        };
      }
      // Idle state: short final acks still get a light conversational reply unless partial
      return {
        turnAction: input.isFinal ? 'interrupt_and_reply' : 'yield_and_listen',
        fastReaction: {
          immediateMood,
          gazeShift: 'camera',
        },
        escalateToSlowBrain: input.isFinal,
        confidence: 0.82,
        latencyMs: 0,
        source: 'fallback',
      };
    }

    // Single-character non-backchannel fragment during assistant playback is treated as noise
    if (input.assistantBusy && compact.length <= 1) {
      return {
        turnAction: 'ignore_noise',
        escalateToSlowBrain: false,
        confidence: 0.85,
        latencyMs: 0,
        source: 'fallback',
      };
    }

    if (input.assistantBusy) {
      if (input.isFinal || compact.length >= 6) {
        return {
          turnAction: 'interrupt_and_reply',
          fastReaction: {
            foleyCategory: 'interrupted_oh',
            immediateMood: 'surprised',
            gazeShift: 'camera',
          },
          escalateToSlowBrain: true,
          confidence: 0.84,
          latencyMs: 0,
          source: 'fallback',
        };
      }
      return {
        turnAction: 'yield_and_listen',
        fastReaction: {
          gazeShift: 'camera',
        },
        escalateToSlowBrain: false,
        confidence: 0.72,
        latencyMs: 0,
        source: 'fallback',
      };
    }

    return {
      turnAction: input.isFinal ? 'interrupt_and_reply' : 'yield_and_listen',
      fastReaction: {
        gazeShift: 'camera',
      },
      escalateToSlowBrain: input.isFinal,
      confidence: input.isFinal ? 0.88 : 0.75,
      latencyMs: 0,
      source: 'fallback',
    };
  }
}

export type HttpFastDecisionMode = 'jev' | 'openai_compat';
export type HttpFastDecisionJsonMode = 'auto' | 'json_object' | 'prompt_only';

export interface HttpFastDecisionProviderOptions {
  /** Jev calibrated JSON decision API URL or OpenAI-compatible chat/completions URL. */
  readonly endpointUrl: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly mode?: HttpFastDecisionMode;
  /** Controls `response_format: { type: 'json_object' }` for `openai_compat` endpoints (default `'auto'`). */
  readonly jsonMode?: HttpFastDecisionJsonMode;
  readonly headers?: Readonly<Record<string, string>>;
  /** Strict timeout budget in ms (defaults to 220ms). */
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly fallback?: FastDecisionProvider;
  readonly nowMs?: () => number;
  readonly onLog?: (line: string) => void;
  /** Optional OTel tracer for the `gen_ai.chat` dark-zone span (#77). */
  readonly tracer?: Tracer;
}

function isUnsupportedJsonObjectError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('response_format') ||
    lower.includes('json_object') ||
    lower.includes('not supported') ||
    lower.includes('unsupported')
  );
}

function resolveMode(endpointUrl: string, explicit?: HttpFastDecisionMode): HttpFastDecisionMode {
  if (explicit) return explicit;
  return /\/chat\/completions\/?$/i.test(endpointUrl) ? 'openai_compat' : 'jev';
}

function parseDecisionPayload(raw: unknown, mode: HttpFastDecisionMode): unknown {
  if (mode === 'openai_compat' && raw && typeof raw === 'object') {
    const choices = (raw as { choices?: Array<{ message?: { content?: string } }> }).choices;
    const content = choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      const trimmed = content.trim();
      const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
      return JSON.parse(jsonMatch ? jsonMatch[0] : trimmed);
    }
  }
  return raw;
}

const OPENAI_SYSTEM_PROMPT =
  'You are a sub-200ms full-duplex voice turn classifier. Classify the user transcript into JSON matching: ' +
  '{"turnAction":"yield_and_listen"|"backchannel_only"|"interrupt_and_reply"|"ignore_noise","fastReaction":{"immediateMood"?:string,"gazeShift"?:string,"foleyCategory"?:string,"fillerCategory"?:string},"escalateToSlowBrain":boolean,"confidence":number}. ' +
  'Backchannels like "嗯嗯/对/哈哈/继续" during assistant speech must be "backchannel_only". Explicit barge-ins like "等等/停/不对/换一个" must be "interrupt_and_reply". Respond with JSON only.';

/**
 * Pluggable Jev-class / OpenAI-compatible fast decision HTTP adapter using Node 22
 * native `fetch` + `AbortSignal.timeout(220)` with zero-stall fallback.
 */
export class HttpFastDecisionProvider implements FastDecisionProvider {
  public readonly providerId = 'http-fast-decision';
  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly mode: HttpFastDecisionMode;
  private readonly jsonMode: HttpFastDecisionJsonMode;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly fallback: FastDecisionProvider;
  private readonly nowMs: () => number;
  private readonly onLog?: (line: string) => void;
  private readonly tracer: Tracer;
  private supportsJsonObject = true;

  constructor(options: HttpFastDecisionProviderOptions) {
    this.endpointUrl = options.endpointUrl;
    this.apiKey = options.apiKey;
    this.model = options.model ?? 'gpt-4o-mini';
    this.mode = resolveMode(options.endpointUrl, options.mode);
    this.jsonMode = options.jsonMode ?? 'auto';
    this.headers = options.headers ?? {};
    this.timeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_FAST_DECISION_TIMEOUT_MS);
    this.fetchFn = options.fetchFn ?? fetch;
    this.fallback = options.fallback ?? new DeterministicFastDecisionFallback();
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.onLog = options.onLog;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/gateway');
  }

  public async decide(
    input: FastDecisionInput,
    externalSignal?: AbortSignal,
  ): Promise<FastDecisionOutput> {
    return withDecisionSpan(
      this.tracer,
      {
        [ATTR.GEN_AI_SYSTEM]: this.providerId,
        [ATTR.GEN_AI_REQUEST_MODEL]: this.model,
        'neeko.fast_decision.mode': this.mode,
      },
      (span) => this.decideWithSpan(input, externalSignal, span),
    );
  }

  private async decideWithSpan(
    input: FastDecisionInput,
    externalSignal: AbortSignal | undefined,
    span: Span,
  ): Promise<FastDecisionOutput> {
    const startedAt = this.nowMs();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...this.headers,
      };
      if (this.apiKey && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const buildBody = (includeResponseFormat: boolean) => {
        if (this.mode !== 'openai_compat') {
          return input;
        }
        return {
          model: this.model,
          temperature: 0,
          max_tokens: 140,
          ...(includeResponseFormat ? { response_format: { type: 'json_object' } } : {}),
          messages: [
            { role: 'system', content: OPENAI_SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(input) },
          ],
        };
      };

      const useJsonFormat =
        this.mode === 'openai_compat' &&
        (this.jsonMode === 'json_object' || (this.jsonMode === 'auto' && this.supportsJsonObject));

      let res = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(useJsonFormat)),
        signal,
      });

      if (!res.ok && useJsonFormat && this.jsonMode === 'auto' && (res.status === 400 || res.status === 422)) {
        const errText = await res.text().catch(() => '');
        if (isUnsupportedJsonObjectError(res.status, errText)) {
          this.supportsJsonObject = false;
          this.onLog?.(
            `openai_compat endpoint rejected response_format (${res.status}); downgrading to prompt_only JSON mode.`,
          );
          res = await this.fetchFn(this.endpointUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(buildBody(false)),
            signal,
          });
        } else {
          this.onLog?.(`http decision failed status=${res.status}; falling back.`);
          return await this.runFallback(input, startedAt);
        }
      }

      if (!res.ok) {
        this.onLog?.(`http decision failed status=${res.status}; falling back.`);
        return await this.runFallback(input, startedAt);
      }

      const rawJson = (await res.json()) as unknown;
      try {
        recordChatUsage(span, (rawJson as { usage?: never } | null)?.usage);
      } catch {
        // token attribution is best-effort
      }
      const candidate = parseDecisionPayload(rawJson, this.mode);
      const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));

      const normalized =
        candidate && typeof candidate === 'object'
          ? {
              ...(candidate as Record<string, unknown>),
              latencyMs: elapsedMs,
              source: 'remote' as const,
            }
          : candidate;

      const parsed = FastDecisionOutputSchema.safeParse(normalized);
      if (!parsed.success) {
        this.onLog?.('http decision payload failed schema validation; falling back.');
        return await this.runFallback(input, startedAt);
      }
      return parsed.data;
    } catch (err) {
      recordDecisionFailure(span, err);
      this.onLog?.(
        `http decision error (${err instanceof Error ? err.name : 'unknown'}); falling back.`,
      );
      return await this.runFallback(input, startedAt);
    }
  }

  private async runFallback(
    input: FastDecisionInput,
    startedAt: number,
  ): Promise<FastDecisionOutput> {
    const fb = await this.fallback.decide(input);
    const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
    return {
      ...fb,
      latencyMs: elapsedMs,
      source: 'fallback',
    };
  }
}

export interface QwenAudioJevProviderOptions {
  /** URL of a Qwen-Audio-3.1-Jev(-Tiny) FastAPI / HTTP decision bridge. */
  readonly endpointUrl: string;
  readonly apiKey?: string;
  readonly variant?: 'qwen-audio-3.1-jev-tiny' | 'qwen-audio-3.1-jev';
  readonly headers?: Readonly<Record<string, string>>;
  /** Strict timeout budget in ms (defaults to 220ms). */
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly fallback?: FastDecisionProvider;
  readonly nowMs?: () => number;
  readonly onLog?: (line: string) => void;
  /** Optional OTel tracer for the `gen_ai.chat` dark-zone span (#77). */
  readonly tracer?: Tracer;
}

interface QwenAudioJevRawPayload {
  readonly turnAction?: string;
  readonly choice?: string;
  readonly confidence?: number;
  readonly probabilities?: Readonly<Record<string, number>>;
  readonly noulSpeechPresent?: number;
  readonly fatigueScore?: number;
  readonly immediateMood?: string;
  readonly fastReaction?: FastReaction;
  readonly escalateToSlowBrain?: boolean;
}

const JEV_CHOICE_TO_ACTION: Readonly<Record<string, FastDecisionOutput['turnAction']>> = {
  backchannel: 'backchannel_only',
  backchannel_only: 'backchannel_only',
  barge_in: 'interrupt_and_reply',
  interrupt: 'interrupt_and_reply',
  interrupt_and_reply: 'interrupt_and_reply',
  noise: 'ignore_noise',
  ignore_noise: 'ignore_noise',
  yield: 'yield_and_listen',
  yield_and_listen: 'yield_and_listen',
};

/**
 * Adapter for `FunAudioLLM/Qwen-Audio-3.1-Jev` & `Qwen-Audio-3.1-Jev-Tiny`:
 * forwards rolling 16kHz mono PCM slices + transcript context under a strict
 * `220ms` deadline and maps `CHOICE`/`NOUL`/`SCORE` readouts into `FastDecisionOutput`.
 */
export class QwenAudioJevProvider implements FastDecisionProvider {
  public readonly providerId = 'qwen-audio-jev';
  public readonly acceptsAudioWindow = true;

  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly variant: 'qwen-audio-3.1-jev-tiny' | 'qwen-audio-3.1-jev';
  private readonly headers: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly fallback: FastDecisionProvider;
  private readonly nowMs: () => number;
  private readonly onLog?: (line: string) => void;
  private readonly tracer: Tracer;

  constructor(options: QwenAudioJevProviderOptions) {
    this.endpointUrl = options.endpointUrl;
    this.apiKey = options.apiKey;
    this.variant = options.variant ?? 'qwen-audio-3.1-jev-tiny';
    this.headers = options.headers ?? {};
    this.timeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_FAST_DECISION_TIMEOUT_MS);
    this.fetchFn = options.fetchFn ?? fetch;
    this.fallback = options.fallback ?? new DeterministicFastDecisionFallback();
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.onLog = options.onLog;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/gateway');
  }

  public async decide(
    input: FastDecisionInput,
    externalSignal?: AbortSignal,
  ): Promise<FastDecisionOutput> {
    return withDecisionSpan(
      this.tracer,
      {
        [ATTR.GEN_AI_SYSTEM]: this.providerId,
        [ATTR.GEN_AI_REQUEST_MODEL]: this.variant,
        'neeko.fast_decision.mode': 'jev',
      },
      (span) => this.decideWithSpan(input, externalSignal, span),
    );
  }

  private async decideWithSpan(
    input: FastDecisionInput,
    externalSignal: AbortSignal | undefined,
    span: Span,
  ): Promise<FastDecisionOutput> {
    const startedAt = this.nowMs();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...this.headers,
      };
      if (this.apiKey && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const res = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          variant: this.variant,
          audio_base64: input.audioClip16kPcmBase64 ?? null,
          sample_rate_hz: input.audioSampleRateHz ?? 16_000,
          transcript: input.transcript,
          is_final: input.isFinal,
          assistant_busy: input.assistantBusy,
          played_ms: input.playedMs,
          recent_history: input.recentHistory ?? [],
        }),
        signal,
      });
      if (!res.ok) {
        this.onLog?.(`jev decision failed status=${res.status}; falling back.`);
        return await this.runFallback(input, startedAt);
      }

      const raw = (await res.json()) as QwenAudioJevRawPayload;
      const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));

      const directCheck = FastDecisionOutputSchema.safeParse({
        ...raw,
        latencyMs: elapsedMs,
        source: 'remote',
      });
      if (directCheck.success) {
        return directCheck.data;
      }

      const mappedAction = this.mapJevAction(raw, input);
      if (!mappedAction) {
        this.onLog?.('jev decision payload missing recognized choice/action; falling back.');
        return await this.runFallback(input, startedAt);
      }

      const choiceProb =
        raw.choice && raw.probabilities && typeof raw.probabilities[raw.choice] === 'number'
          ? raw.probabilities[raw.choice]!
          : undefined;
      const confidence = Math.max(
        0,
        Math.min(1, raw.confidence ?? choiceProb ?? 0.85),
      );

      const fastReaction = this.buildReaction(raw, mappedAction);
      const parsed = FastDecisionOutputSchema.safeParse({
        turnAction: mappedAction,
        ...(fastReaction ? { fastReaction } : {}),
        escalateToSlowBrain:
          raw.escalateToSlowBrain ??
          (mappedAction === 'interrupt_and_reply' ||
            (!input.assistantBusy && input.isFinal && mappedAction !== 'ignore_noise')),
        confidence,
        latencyMs: elapsedMs,
        source: 'remote',
      });
      if (!parsed.success) {
        this.onLog?.('jev decision output failed schema validation; falling back.');
        return await this.runFallback(input, startedAt);
      }
      return parsed.data;
    } catch (err) {
      recordDecisionFailure(span, err);
      this.onLog?.(
        `jev decision error (${err instanceof Error ? err.name : 'unknown'}); falling back.`,
      );
      return await this.runFallback(input, startedAt);
    }
  }

  private mapJevAction(
    raw: QwenAudioJevRawPayload,
    input: FastDecisionInput,
  ): FastDecisionOutput['turnAction'] | null {
    if (typeof raw.noulSpeechPresent === 'number' && raw.noulSpeechPresent < 0.25) {
      return 'ignore_noise';
    }
    const key = (raw.turnAction ?? raw.choice ?? '').trim().toLowerCase();
    if (Object.hasOwn(JEV_CHOICE_TO_ACTION, key)) {
      const mapped = JEV_CHOICE_TO_ACTION[key]!;
      if (!input.assistantBusy && mapped === 'backchannel_only' && input.isFinal) {
        return 'interrupt_and_reply';
      }
      return mapped;
    }
    return null;
  }

  private buildReaction(
    raw: QwenAudioJevRawPayload,
    action: FastDecisionOutput['turnAction'],
  ): FastReaction | undefined {
    if (raw.fastReaction) return raw.fastReaction;
    const mood =
      raw.immediateMood ??
      (typeof raw.fatigueScore === 'number' && raw.fatigueScore >= 3.5
        ? 'sad'
        : action === 'backchannel_only'
          ? 'relaxed'
          : action === 'interrupt_and_reply'
            ? 'surprised'
            : undefined);
    const foleyCategory =
      typeof raw.fatigueScore === 'number' && raw.fatigueScore >= 3.5
        ? 'backchannel_empathy'
        : action === 'interrupt_and_reply'
          ? 'interrupted_oh'
          : undefined;

    if (!mood && !foleyCategory) return undefined;
    return {
      ...(mood ? { immediateMood: mood } : {}),
      ...(foleyCategory ? { foleyCategory } : {}),
      gazeShift: 'camera',
    };
  }

  private async runFallback(
    input: FastDecisionInput,
    startedAt: number,
  ): Promise<FastDecisionOutput> {
    const fb = await this.fallback.decide(input);
    const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
    return {
      ...fb,
      latencyMs: elapsedMs,
      source: 'fallback',
    };
  }
}

export interface TypedDecisionProviderBaseOptions {
  readonly endpointUrl?: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Strict timeout budget in ms (defaults to 260ms for hosted decision APIs). */
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly fallback?: FastDecisionProvider;
  readonly nowMs?: () => number;
  readonly onLog?: (line: string) => void;
  readonly onUsage?: (usage: FastDecisionUsageEvent) => void;
  readonly tracer?: Tracer;
}

export type GeminiDecisionProviderOptions = TypedDecisionProviderBaseOptions;
export type OpenAiDecisionsProviderOptions = TypedDecisionProviderBaseOptions;

function buildTypedDecisionContextText(input: FastDecisionInput): string {
  const historyLines = (input.recentHistory ?? [])
    .slice(-3)
    .map((h) => `${h.role === 'user' ? 'U' : 'A'}: ${h.text.slice(0, 120)}`);
  const parts = [
    `assistant_busy=${input.assistantBusy} is_final=${input.isFinal} played_ms=${Math.round(input.playedMs)}`,
    ...(input.vadProfile ? [`vad_profile=${input.vadProfile}`] : []),
    ...(input.assistantTextSoFar
      ? [`assistant_saying=${input.assistantTextSoFar.slice(0, 160)}`]
      : []),
    ...(historyLines.length > 0 ? [`recent:\n${historyLines.join('\n')}`] : []),
    `user_transcript=${input.transcript}`,
  ];
  return parts.join('\n');
}

interface RawTypedDecisionItem {
  readonly id?: string;
  readonly choice?: string;
  readonly value?: unknown;
  readonly probability?: number;
  readonly score?: number;
  readonly confidence?: number;
  readonly probabilities?: Readonly<Record<string, number>>;
}

function indexTypedDecisionResults(raw: unknown): Map<string, RawTypedDecisionItem> {
  const map = new Map<string, RawTypedDecisionItem>();
  if (!raw || typeof raw !== 'object') return map;
  const obj = raw as Record<string, unknown>;
  const container = obj.results ?? obj.decisions ?? obj.outputs;

  if (Array.isArray(container)) {
    for (const item of container) {
      if (item && typeof item === 'object') {
        const rec = item as RawTypedDecisionItem;
        if (typeof rec.id === 'string' && rec.id.length > 0) {
          map.set(rec.id, rec);
        }
      }
    }
    return map;
  }

  if (container && typeof container === 'object') {
    for (const [key, val] of Object.entries(container as Record<string, unknown>)) {
      if (val && typeof val === 'object') {
        map.set(key, { id: key, ...(val as RawTypedDecisionItem) });
      } else {
        map.set(key, { id: key, value: val });
      }
    }
  }
  return map;
}

function readChoiceValue(item: RawTypedDecisionItem | undefined): {
  readonly value: string | null;
  readonly prob?: number;
} {
  if (!item) return { value: null };
  const rawChoice =
    typeof item.choice === 'string'
      ? item.choice
      : typeof item.value === 'string'
        ? item.value
        : null;
  if (rawChoice) {
    const probFromMap =
      item.probabilities && typeof item.probabilities[rawChoice] === 'number'
        ? item.probabilities[rawChoice]
        : undefined;
    const prob =
      typeof item.probability === 'number'
        ? item.probability
        : typeof item.confidence === 'number'
          ? item.confidence
          : probFromMap;
    return { value: rawChoice.trim().toLowerCase(), prob };
  }
  if (item.probabilities && typeof item.probabilities === 'object') {
    let bestKey: string | null = null;
    let bestProb = -1;
    for (const [k, v] of Object.entries(item.probabilities)) {
      if (typeof v === 'number' && v > bestProb) {
        bestProb = v;
        bestKey = k;
      }
    }
    if (bestKey) {
      return { value: bestKey.trim().toLowerCase(), prob: bestProb };
    }
  }
  return { value: null };
}

function readProbabilityValue(item: RawTypedDecisionItem | undefined): number | undefined {
  if (!item) return undefined;
  const candidate =
    typeof item.probability === 'number'
      ? item.probability
      : typeof item.score === 'number'
        ? item.score
        : typeof item.value === 'number'
          ? item.value
          : typeof item.value === 'boolean'
            ? item.value
              ? 1
              : 0
            : undefined;
  if (candidate === undefined || !Number.isFinite(candidate)) return undefined;
  return Math.max(0, Math.min(1, candidate));
}

function readScoreValue(item: RawTypedDecisionItem | undefined): number | undefined {
  if (!item) return undefined;
  const candidate =
    typeof item.score === 'number'
      ? item.score
      : typeof item.value === 'number'
        ? item.value
        : undefined;
  if (candidate === undefined || !Number.isFinite(candidate)) return undefined;
  return candidate;
}

function extractTypedDecisionUsage(raw: unknown): {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
} {
  if (!raw || typeof raw !== 'object') {
    return { inputTokens: 0, cachedInputTokens: 0 };
  }
  const obj = raw as {
    usage?: {
      input_tokens?: number;
      prompt_tokens?: number;
      input_tokens_details?: { cached_tokens?: number };
      prompt_tokens_details?: { cached_tokens?: number };
      cached_tokens?: number;
    };
    usageMetadata?: {
      promptTokenCount?: number;
      cachedContentTokenCount?: number;
    };
  };
  const inputTokens = Number(
    obj.usage?.input_tokens ??
      obj.usage?.prompt_tokens ??
      obj.usageMetadata?.promptTokenCount ??
      0,
  );
  const cachedInputTokens = Number(
    obj.usage?.input_tokens_details?.cached_tokens ??
      obj.usage?.prompt_tokens_details?.cached_tokens ??
      obj.usage?.cached_tokens ??
      obj.usageMetadata?.cachedContentTokenCount ??
      0,
  );
  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens > 0 ? Math.round(inputTokens) : 0,
    cachedInputTokens:
      Number.isFinite(cachedInputTokens) && cachedInputTokens > 0
        ? Math.round(cachedInputTokens)
        : 0,
  };
}

function mapTypedDecisionPayloadToOutput(
  raw: unknown,
  input: FastDecisionInput,
  elapsedMs: number,
): FastDecisionOutput | null {
  if (raw && typeof raw === 'object') {
    const direct = FastDecisionOutputSchema.safeParse({
      ...(raw as Record<string, unknown>),
      latencyMs: elapsedMs,
      source: 'remote',
    });
    if (direct.success) {
      return direct.data;
    }
  }

  const results = indexTypedDecisionResults(raw);
  if (results.size === 0) return null;

  const turnChoice = readChoiceValue(results.get('turn_action'));
  if (!turnChoice.value || !Object.hasOwn(JEV_CHOICE_TO_ACTION, turnChoice.value)) {
    return null;
  }
  let turnAction = JEV_CHOICE_TO_ACTION[turnChoice.value]!;
  if (!input.assistantBusy && turnAction === 'backchannel_only' && input.isFinal) {
    turnAction = 'interrupt_and_reply';
  }

  const needSlowBrainProb = readProbabilityValue(results.get('need_slow_brain'));
  const addressedToAgentProb = readProbabilityValue(results.get('addressed_to_agent'));
  const intentCompleteProb = readProbabilityValue(results.get('intent_complete'));
  const fatigueScore = readScoreValue(results.get('user_fatigue'));

  const memChoice = readChoiceValue(results.get('memory_domain'));
  const parsedMemDomain = memChoice.value
    ? FastDecisionMemoryHintDomainSchema.safeParse(memChoice.value)
    : null;
  const memoryHintDomain: FastDecisionMemoryHintDomain | undefined =
    parsedMemDomain?.success ? parsedMemDomain.data : undefined;

  const confidence = Math.max(0, Math.min(1, turnChoice.prob ?? 0.85));
  const escalateToSlowBrain =
    needSlowBrainProb !== undefined
      ? needSlowBrainProb >= 0.55
      : turnAction === 'interrupt_and_reply' ||
        (!input.assistantBusy && input.isFinal && turnAction !== 'ignore_noise');

  let fastReaction: FastReaction | undefined;
  if (fatigueScore !== undefined && fatigueScore >= 3.5) {
    fastReaction = {
      immediateMood: 'sad',
      foleyCategory: 'backchannel_empathy',
      gazeShift: 'camera',
    };
  } else if (turnAction === 'backchannel_only') {
    fastReaction = { immediateMood: 'relaxed', gazeShift: 'camera' };
  } else if (turnAction === 'interrupt_and_reply') {
    fastReaction = {
      immediateMood: 'surprised',
      foleyCategory: 'interrupted_oh',
      gazeShift: 'camera',
    };
  }

  const parsed = FastDecisionOutputSchema.safeParse({
    turnAction,
    ...(fastReaction ? { fastReaction } : {}),
    escalateToSlowBrain,
    confidence,
    latencyMs: elapsedMs,
    source: 'remote',
    ...(addressedToAgentProb !== undefined ? { addressedToAgentProb } : {}),
    ...(intentCompleteProb !== undefined ? { intentCompleteProb } : {}),
    ...(memoryHintDomain ? { memoryHintDomain } : {}),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Native-fetch adapter for Google Gemini Decisions API (`gemini-decision-1`).
 * Supports parallel single-forward-pass typed decisions over text + 16kHz WAV audio slices
 * with zero AI vendor SDK imports, strict timeout fusing, and 0ms deterministic fallback.
 */
export class GeminiDecisionProvider implements FastDecisionProvider {
  public readonly providerId = 'gemini-decision';
  public readonly acceptsAudioWindow = true;

  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly fallback: FastDecisionProvider;
  private readonly nowMs: () => number;
  private readonly onLog?: (line: string) => void;
  private readonly onUsage?: (usage: FastDecisionUsageEvent) => void;
  private readonly tracer: Tracer;

  constructor(options: GeminiDecisionProviderOptions = {}) {
    this.endpointUrl = options.endpointUrl?.trim() || DEFAULT_GEMINI_DECISION_URL;
    this.apiKey = options.apiKey;
    this.model = options.model?.trim() || DEFAULT_GEMINI_DECISION_MODEL;
    this.headers = options.headers ?? {};
    this.timeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_HOSTED_DECISION_TIMEOUT_MS);
    this.fetchFn = options.fetchFn ?? fetch;
    this.fallback = options.fallback ?? new DeterministicFastDecisionFallback();
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.onLog = options.onLog;
    this.onUsage = options.onUsage;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/gateway');
  }

  public async decide(
    input: FastDecisionInput,
    externalSignal?: AbortSignal,
  ): Promise<FastDecisionOutput> {
    return withDecisionSpan(
      this.tracer,
      {
        [ATTR.GEN_AI_SYSTEM]: this.providerId,
        [ATTR.GEN_AI_REQUEST_MODEL]: this.model,
        'neeko.fast_decision.mode': 'gemini_decision',
      },
      (span) => this.decideWithSpan(input, externalSignal, span),
    );
  }

  private async decideWithSpan(
    input: FastDecisionInput,
    externalSignal: AbortSignal | undefined,
    span: Span,
  ): Promise<FastDecisionOutput> {
    const startedAt = this.nowMs();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...this.headers,
      };
      const traceparent = injectTraceparentFromSpan(span);
      if (traceparent && !headers.traceparent) {
        headers.traceparent = traceparent;
      }
      if (this.apiKey) {
        const isGoogleNative = /generativelanguage\.googleapis\.com/i.test(this.endpointUrl);
        if (isGoogleNative) {
          if (!headers['x-goog-api-key'] && !headers['X-Goog-Api-Key']) {
            headers['x-goog-api-key'] = this.apiKey;
          }
        } else if (!headers.Authorization && !headers.authorization) {
          headers.Authorization = `Bearer ${this.apiKey}`;
        }
      }

      const inputParts: Array<Record<string, unknown>> = [
        { type: 'text', text: buildTypedDecisionContextText(input) },
      ];
      if (input.audioClip16kPcmBase64) {
        const pcmBytes = Buffer.from(input.audioClip16kPcmBase64, 'base64');
        if (pcmBytes.byteLength > 0) {
          const wavBytes = wrapPcm16LeAsWav(pcmBytes, input.audioSampleRateHz ?? 16_000, 1);
          inputParts.push({
            type: 'audio',
            mime_type: 'audio/wav',
            data: Buffer.from(wavBytes).toString('base64'),
          });
        }
      }

      const res = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.model,
          input: inputParts,
          decisions: [
            {
              id: 'turn_action',
              type: 'choice',
              prompt:
                'Classify user turn intent during voice call (backchannel_only, interrupt_and_reply, yield_and_listen, ignore_noise).',
              choices: [
                'backchannel_only',
                'interrupt_and_reply',
                'yield_and_listen',
                'ignore_noise',
              ],
            },
            {
              id: 'need_slow_brain',
              type: 'noul',
              prompt:
                'Does the user request require background tools, memory lookup, or multi-step reasoning?',
            },
            {
              id: 'addressed_to_agent',
              type: 'noul',
              prompt: 'Is the speaker directly addressing the assistant Neeko?',
            },
            {
              id: 'intent_complete',
              type: 'noul',
              prompt: 'Has the speaker completed their full thought or request?',
            },
            {
              id: 'user_fatigue',
              type: 'score',
              prompt: 'Estimate speaker fatigue/low-energy score from 0 (energetic) to 4 (exhausted).',
              min: 0,
              max: 4,
            },
            {
              id: 'memory_domain',
              type: 'choice',
              prompt: 'Select the most relevant memory domain.',
              choices: ['none', 'companion', 'work', 'open_loop'],
            },
          ],
        }),
        signal,
      });

      if (!res.ok) {
        this.onLog?.(`gemini-decision failed status=${res.status}; falling back.`);
        return await this.runFallback(input, startedAt);
      }

      const quotaLaneId = res.headers.get('x-neeko-lane-id')?.trim();
      const quotaAttemptRaw = res.headers.get('x-neeko-attempt')?.trim();
      if (quotaLaneId) {
        span.setAttribute('neeko.quota.lane_id', quotaLaneId);
      }
      if (quotaAttemptRaw) {
        const parsedAttempt = Number.parseInt(quotaAttemptRaw, 10);
        if (Number.isFinite(parsedAttempt) && parsedAttempt > 0) {
          span.setAttribute('neeko.quota.attempt', parsedAttempt);
        }
      }

      const raw = (await res.json()) as unknown;
      const usage = extractTypedDecisionUsage(raw);
      if (usage.inputTokens > 0) {
        try {
          recordChatUsage(span, {
            prompt_tokens: usage.inputTokens,
            completion_tokens: 0,
            ...(usage.cachedInputTokens > 0
              ? { prompt_tokens_details: { cached_tokens: usage.cachedInputTokens } }
              : {}),
          });
        } catch {
          // best-effort telemetry
        }
        try {
          this.onUsage?.({
            vendor: 'gemini-decision',
            inputTokens: usage.inputTokens,
            ...(usage.cachedInputTokens > 0
              ? { cachedInputTokens: usage.cachedInputTokens }
              : {}),
          });
        } catch {
          // best-effort budget tracking
        }
      }

      const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
      const mapped = mapTypedDecisionPayloadToOutput(raw, input, elapsedMs);
      if (!mapped) {
        this.onLog?.('gemini-decision payload failed schema mapping; falling back.');
        return await this.runFallback(input, startedAt);
      }
      return mapped;
    } catch (err) {
      recordDecisionFailure(span, err);
      this.onLog?.(
        `gemini-decision error (${err instanceof Error ? err.name : 'unknown'}); falling back.`,
      );
      return await this.runFallback(input, startedAt);
    }
  }

  private async runFallback(
    input: FastDecisionInput,
    startedAt: number,
  ): Promise<FastDecisionOutput> {
    const fb = await this.fallback.decide(input);
    const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
    return {
      ...fb,
      latencyMs: elapsedMs,
      source: 'fallback',
    };
  }
}

/**
 * Native-fetch adapter for OpenAI Decisions API (`gpt-6-luna`).
 * Strictly text/JSON only (`acceptsAudioWindow = false`), parallel single-forward-pass
 * `choice`/`predicate`/`score` evaluation with zero AI SDK dependencies.
 */
export class OpenAiDecisionsProvider implements FastDecisionProvider {
  public readonly providerId = 'openai-decisions';
  public readonly acceptsAudioWindow = false;

  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly fallback: FastDecisionProvider;
  private readonly nowMs: () => number;
  private readonly onLog?: (line: string) => void;
  private readonly onUsage?: (usage: FastDecisionUsageEvent) => void;
  private readonly tracer: Tracer;

  constructor(options: OpenAiDecisionsProviderOptions = {}) {
    this.endpointUrl = options.endpointUrl?.trim() || DEFAULT_OPENAI_DECISIONS_URL;
    this.apiKey = options.apiKey;
    this.model = options.model?.trim() || DEFAULT_OPENAI_DECISIONS_MODEL;
    this.headers = options.headers ?? {};
    this.timeoutMs = Math.max(10, options.timeoutMs ?? DEFAULT_HOSTED_DECISION_TIMEOUT_MS);
    this.fetchFn = options.fetchFn ?? fetch;
    this.fallback = options.fallback ?? new DeterministicFastDecisionFallback();
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.onLog = options.onLog;
    this.onUsage = options.onUsage;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/gateway');
  }

  public async decide(
    input: FastDecisionInput,
    externalSignal?: AbortSignal,
  ): Promise<FastDecisionOutput> {
    return withDecisionSpan(
      this.tracer,
      {
        [ATTR.GEN_AI_SYSTEM]: this.providerId,
        [ATTR.GEN_AI_REQUEST_MODEL]: this.model,
        'neeko.fast_decision.mode': 'openai_decisions',
      },
      (span) => this.decideWithSpan(input, externalSignal, span),
    );
  }

  private async decideWithSpan(
    input: FastDecisionInput,
    externalSignal: AbortSignal | undefined,
    span: Span,
  ): Promise<FastDecisionOutput> {
    const startedAt = this.nowMs();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...this.headers,
      };
      if (this.apiKey && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const res = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.model,
          input: buildTypedDecisionContextText(input),
          decisions: [
            {
              id: 'turn_action',
              type: 'choice',
              question:
                'Classify user turn intent during voice call (backchannel_only, interrupt_and_reply, yield_and_listen, ignore_noise).',
              choices: [
                'backchannel_only',
                'interrupt_and_reply',
                'yield_and_listen',
                'ignore_noise',
              ],
            },
            {
              id: 'need_slow_brain',
              type: 'predicate',
              question:
                'Does the user request require background tools, memory lookup, or multi-step reasoning?',
            },
            {
              id: 'addressed_to_agent',
              type: 'predicate',
              question: 'Is the speaker directly addressing the assistant Neeko?',
            },
            {
              id: 'intent_complete',
              type: 'predicate',
              question: 'Has the speaker completed their full thought or request?',
            },
            {
              id: 'user_fatigue',
              type: 'score',
              question: 'Estimate speaker fatigue/low-energy score from 0 (energetic) to 4 (exhausted).',
              min: 0,
              max: 4,
            },
            {
              id: 'memory_domain',
              type: 'choice',
              question: 'Select the most relevant memory domain.',
              choices: ['none', 'companion', 'work', 'open_loop'],
            },
          ],
        }),
        signal,
      });

      if (!res.ok) {
        this.onLog?.(`openai-decisions failed status=${res.status}; falling back.`);
        return await this.runFallback(input, startedAt);
      }

      const raw = (await res.json()) as unknown;
      const usage = extractTypedDecisionUsage(raw);
      if (usage.inputTokens > 0) {
        try {
          recordChatUsage(span, {
            prompt_tokens: usage.inputTokens,
            completion_tokens: 0,
            ...(usage.cachedInputTokens > 0
              ? { prompt_tokens_details: { cached_tokens: usage.cachedInputTokens } }
              : {}),
          });
        } catch {
          // best-effort telemetry
        }
        try {
          this.onUsage?.({
            vendor: 'openai-decisions',
            inputTokens: usage.inputTokens,
            ...(usage.cachedInputTokens > 0
              ? { cachedInputTokens: usage.cachedInputTokens }
              : {}),
          });
        } catch {
          // best-effort budget tracking
        }
      }

      const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
      const mapped = mapTypedDecisionPayloadToOutput(raw, input, elapsedMs);
      if (!mapped) {
        this.onLog?.('openai-decisions payload failed schema mapping; falling back.');
        return await this.runFallback(input, startedAt);
      }
      return mapped;
    } catch (err) {
      recordDecisionFailure(span, err);
      this.onLog?.(
        `openai-decisions error (${err instanceof Error ? err.name : 'unknown'}); falling back.`,
      );
      return await this.runFallback(input, startedAt);
    }
  }

  private async runFallback(
    input: FastDecisionInput,
    startedAt: number,
  ): Promise<FastDecisionOutput> {
    const fb = await this.fallback.decide(input);
    const elapsedMs = Math.max(0, Math.round(this.nowMs() - startedAt));
    return {
      ...fb,
      latencyMs: elapsedMs,
      source: 'fallback',
    };
  }
}

export interface FastDecisionProviderFactoryContext {
  readonly providerKind: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly endpointUrl: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly timeoutMs: number;
  readonly fetchFn?: typeof fetch;
  readonly fallback: FastDecisionProvider;
  readonly onLog?: (line: string) => void;
  readonly onUsage?: (usage: FastDecisionUsageEvent) => void;
  readonly tracer?: Tracer;
}

export type FastDecisionProviderFactory = (
  ctx: FastDecisionProviderFactoryContext,
) => FastDecisionProvider;

export interface FastDecisionEnvConfigOptions {
  readonly fetchFn?: typeof fetch;
  readonly onLog?: (line: string) => void;
  readonly onUsage?: (usage: FastDecisionUsageEvent) => void;
  readonly tracer?: Tracer;
  /**
   * Pluggable factory registry keyed by lowercase `NEEKO_FAST_DECISION_PROVIDER`
   * (e.g. `gemini-decision`, `openai-decisions`) so custom typed decision models
   * can override or extend built-in adapters without modifying coordinator logic.
   */
  readonly customProviders?: Readonly<Record<string, FastDecisionProviderFactory>>;
}

/**
 * Resolves the production `FastDecisionProvider` from Gateway env vars,
 * defaulting safely to `DeterministicFastDecisionFallback` when unset.
 */
export function createFastDecisionProviderFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: FastDecisionEnvConfigOptions = {},
): FastDecisionProvider {
  const providerKind = (env.NEEKO_FAST_DECISION_PROVIDER ?? 'auto').trim().toLowerCase();
  const endpointUrl =
    env.NEEKO_FAST_DECISION_URL?.trim() || env.NEEKO_JEV_ENDPOINT_URL?.trim() || '';
  const fallback = new DeterministicFastDecisionFallback();

  const rawTimeout = Number(env.NEEKO_FAST_DECISION_TIMEOUT_MS);
  const defaultTimeout =
    providerKind === 'gemini-decision' || providerKind === 'openai-decisions'
      ? DEFAULT_HOSTED_DECISION_TIMEOUT_MS
      : DEFAULT_FAST_DECISION_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 10 ? rawTimeout : defaultTimeout;
  const apiKey = env.NEEKO_FAST_DECISION_API_KEY?.trim() || undefined;
  const model = env.NEEKO_FAST_DECISION_MODEL?.trim() || undefined;

  if (
    providerKind !== 'fallback' &&
    options.customProviders &&
    Object.hasOwn(options.customProviders, providerKind)
  ) {
    const customFactory = options.customProviders[providerKind];
    if (customFactory) {
      return customFactory({
        providerKind,
        env,
        endpointUrl,
        apiKey,
        model,
        timeoutMs,
        fetchFn: options.fetchFn,
        fallback,
        onLog: options.onLog,
        onUsage: options.onUsage,
        tracer: options.tracer,
      });
    }
  }

  const modelGatewayUrl = env.NEEKO_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, '') ?? '';
  if (
    providerKind !== 'fallback' &&
    modelGatewayUrl.length > 0 &&
    !endpointUrl &&
    (providerKind === 'gemini-decision' || providerKind === 'auto')
  ) {
    const decisionUrl = modelGatewayUrl.endsWith('/internal/decision')
      ? modelGatewayUrl
      : `${modelGatewayUrl}/internal/decision`;
    const gatewayTimeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout >= 10
        ? rawTimeout
        : DEFAULT_FAST_DECISION_TIMEOUT_MS;
    const nodeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
    const internalToken =
      env.NEEKO_INTERNAL_TOKEN?.trim() ||
      (nodeEnv === 'production' ? undefined : 'neeko-local-dev-internal-token');
    return new GeminiDecisionProvider({
      endpointUrl: decisionUrl,
      apiKey: internalToken,
      model: model || 'gemini-decision-2',
      headers: { 'x-neeko-deadline-ms': String(gatewayTimeoutMs) },
      timeoutMs: gatewayTimeoutMs,
      fetchFn: options.fetchFn,
      fallback,
      onLog: options.onLog,
      onUsage: options.onUsage,
      tracer: options.tracer,
    });
  }

  if (providerKind === 'gemini-decision') {
    if (!apiKey && !endpointUrl) {
      options.onLog?.(
        'NEEKO_FAST_DECISION_PROVIDER=gemini-decision set without NEEKO_FAST_DECISION_API_KEY or NEEKO_FAST_DECISION_URL; using deterministic fallback.',
      );
      return fallback;
    }
    return new GeminiDecisionProvider({
      endpointUrl: endpointUrl || DEFAULT_GEMINI_DECISION_URL,
      apiKey,
      model,
      timeoutMs,
      fetchFn: options.fetchFn,
      fallback,
      onLog: options.onLog,
      onUsage: options.onUsage,
      tracer: options.tracer,
    });
  }

  if (providerKind === 'openai-decisions') {
    if (!apiKey && !endpointUrl) {
      options.onLog?.(
        'NEEKO_FAST_DECISION_PROVIDER=openai-decisions set without NEEKO_FAST_DECISION_API_KEY or NEEKO_FAST_DECISION_URL; using deterministic fallback.',
      );
      return fallback;
    }
    return new OpenAiDecisionsProvider({
      endpointUrl: endpointUrl || DEFAULT_OPENAI_DECISIONS_URL,
      apiKey,
      model,
      timeoutMs,
      fetchFn: options.fetchFn,
      fallback,
      onLog: options.onLog,
      onUsage: options.onUsage,
      tracer: options.tracer,
    });
  }

  if (providerKind === 'fallback' || !endpointUrl) {
    if (
      (providerKind === 'qwen-audio-jev' || providerKind === 'jev' || providerKind === 'http') &&
      !endpointUrl
    ) {
      options.onLog?.(
        `NEEKO_FAST_DECISION_PROVIDER=${providerKind} set without NEEKO_FAST_DECISION_URL; using deterministic fallback.`,
      );
    }
    return fallback;
  }

  if (providerKind === 'qwen-audio-jev' || providerKind === 'jev') {
    const rawVariant = env.NEEKO_JEV_VARIANT?.trim() || model;
    const variant =
      rawVariant === 'qwen-audio-3.1-jev' ? 'qwen-audio-3.1-jev' : 'qwen-audio-3.1-jev-tiny';
    return new QwenAudioJevProvider({
      endpointUrl,
      apiKey,
      variant,
      timeoutMs,
      fetchFn: options.fetchFn,
      fallback,
      onLog: options.onLog,
      tracer: options.tracer,
    });
  }

  const rawMode = env.NEEKO_FAST_DECISION_MODE?.trim().toLowerCase();
  const mode: HttpFastDecisionMode | undefined =
    rawMode === 'jev' || rawMode === 'openai_compat' ? rawMode : undefined;
  const rawJsonMode = env.NEEKO_FAST_DECISION_JSON_MODE?.trim().toLowerCase();
  const jsonMode: HttpFastDecisionJsonMode =
    rawJsonMode === 'json_object' || rawJsonMode === 'prompt_only' ? rawJsonMode : 'auto';

  return new HttpFastDecisionProvider({
    endpointUrl,
    apiKey,
    model,
    mode,
    jsonMode,
    timeoutMs,
    fetchFn: options.fetchFn,
    fallback,
    onLog: options.onLog,
    tracer: options.tracer,
  });
}
