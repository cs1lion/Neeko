import { SpanKind, SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api';
import { ATTR, SPAN_NAMES } from '@neeko/telemetry';
import {
  FastDecisionOutputSchema,
  type FastDecisionInput,
  type FastDecisionOutput,
  type FastDecisionProvider,
  type FastReaction,
} from '@neeko/protocol';
import { recordChatUsage } from './fast-voice-llm.js';

export const DEFAULT_FAST_DECISION_TIMEOUT_MS = 220;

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
  readonly tracer?: Tracer;
}

export type FastDecisionProviderFactory = (
  ctx: FastDecisionProviderFactoryContext,
) => FastDecisionProvider;

export interface FastDecisionEnvConfigOptions {
  readonly fetchFn?: typeof fetch;
  readonly onLog?: (line: string) => void;
  readonly tracer?: Tracer;
  /**
   * Pluggable factory registry keyed by lowercase `NEEKO_FAST_DECISION_PROVIDER`
   * (e.g. `gemini-decision`, `openai-decisions`) so future typed decision models
   * drop in cleanly without modifying coordinator logic.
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
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 10 ? rawTimeout : DEFAULT_FAST_DECISION_TIMEOUT_MS;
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
        tracer: options.tracer,
      });
    }
  }

  if (providerKind === 'gemini-decision' || providerKind === 'openai-decisions') {
    options.onLog?.(
      `NEEKO_FAST_DECISION_PROVIDER=${providerKind} has no registered adapter yet; using deterministic fallback.`,
    );
    return fallback;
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
