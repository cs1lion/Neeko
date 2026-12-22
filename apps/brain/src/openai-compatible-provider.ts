import { SpanKind, SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import { StubReasoningProvider } from '@neeko/memory';
import { ATTR, injectTraceparent, SPAN_NAMES } from '@neeko/telemetry';
import {
  formatMoodCue,
  PersonaExpressionOutputSchema,
  type EmotionState,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ReasoningMessage,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolCall,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
  type ReasoningUsage,
  type LlmModelSelectionState,
  type ToolFact,
} from '@neeko/protocol';
import { stripBannedCustomerServicePhrases, StubPersonaProvider } from './persona.js';
import {
  buildModelPoolConfigFromEnv,
  hasGooglePoolKeysInEnv,
  hasOptionalPoolKeysInEnv,
  ModelPool,
  SqliteModelPoolStore,
  type ModelCapability,
  type ModelPoolSnapshot,
} from '@neeko/model-pool';
import {
  MEMORY_MODEL_ROLES,
  resolveMemoryModelRoutes,
  type BaseReasoningEndpoint,
  type MemoryModelRole,
  type MemoryModelRouteInfo,
  type MemoryProviderFactory,
} from './memory-model-routing.js';
import {
  aggregateLlmModelSelection,
  PooledReasoningModelProvider,
} from './pooled-provider.js';

export type LlmJsonMode = 'auto' | 'json_object' | 'prompt_only';
export type ThinkingDisableStyle = 'none' | 'thinking_object' | 'enable_thinking_false';

export function resolveThinkingDisableStyle(
  baseUrl: string,
  model: string,
  disableThinking?: boolean | 'auto',
): ThinkingDisableStyle {
  if (disableThinking === undefined || disableThinking === false) {
    return 'none';
  }
  const isQwenOrBailian = /qwen/i.test(model) || /aliyuncs\.com|dashscope/i.test(baseUrl);
  const isSparkOrGlm = /spark|glm-4/i.test(model);
  if (isQwenOrBailian) {
    return 'enable_thinking_false';
  }
  if (isSparkOrGlm) {
    return 'thinking_object';
  }
  if (disableThinking === true) {
    return 'thinking_object';
  }
  return 'none';
}

export interface OpenAICompatibleProviderOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly providerId?: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly personaBaseUrl?: string;
  readonly personaApiKey?: string;
  readonly personaModel?: string;
  readonly jsonMode?: LlmJsonMode;
  readonly disableThinking?: boolean | 'auto';
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  /** Optional OTel tracer for the Stage B `gen_ai.chat` span (#77). */
  readonly tracer?: Tracer;
}

interface ChatCompletionApiResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly role?: string;
      readonly content?: string | null;
      readonly tool_calls?: ReadonlyArray<{
        readonly id?: string;
        readonly type?: string;
        readonly function?: {
          readonly name?: string;
          readonly arguments?: string;
        };
        /** Gemini OpenAI-compat puts the thought_signature here; must be echoed on the next turn. */
        readonly extra_content?: unknown;
      }>;
    };
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly prompt_tokens_details?: {
      readonly cached_tokens?: number;
    };
    readonly prompt_cache_hit_tokens?: number;
  };
  readonly error?: {
    readonly message?: string;
  };
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, '');
}

function readReasoningUsage(
  usage: ChatCompletionApiResponse['usage'],
): ReasoningUsage {
  const cached =
    usage?.prompt_tokens_details?.cached_tokens ??
    usage?.prompt_cache_hit_tokens;
  return {
    inputTokens: Number(usage?.prompt_tokens ?? 0),
    outputTokens: Number(usage?.completion_tokens ?? 0),
    ...(typeof cached === 'number' && Number.isFinite(cached)
      ? { cachedInputTokens: cached }
      : {}),
  };
}

/**
 * Extracts the first balanced JSON object from raw LLM text, tolerating
 * Markdown code fences and leading/trailing prose.
 */
export function extractJsonObjectText(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? (fenceMatch[1] ?? '').trim() : trimmed;

  const start = candidate.indexOf('{');
  if (start === -1) {
    throw new Error('No JSON object found in model output');
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < candidate.length; i += 1) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return candidate.slice(start, i + 1);
      }
    }
  }

  throw new Error('Unterminated JSON object in model output');
}

function toOpenAiMessages(
  systemPrompt: string,
  messages: readonly ReasoningMessage[],
): Array<Record<string, unknown>> {
  const mapped: Array<Record<string, unknown>> = [
    { role: 'system', content: systemPrompt },
  ];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      mapped.push({
        role: 'tool',
        content: msg.content,
        tool_call_id: msg.toolCallId ?? 'tool_call',
      });
    } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      mapped.push({
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
          ...(tc.extraContent ? { extra_content: tc.extraContent } : {}),
        })),
      });
    } else {
      mapped.push({
        role: msg.role,
        content: msg.content,
      });
    }
  }
  return mapped;
}

function isUnsupportedJsonObjectError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('response_format') ||
    lower.includes('json_object') ||
    lower.includes('not supported')
  );
}

const EXTRA_PROSE_FILLER_RE =
  /(?:如果您?(?:还有|需要|有)?(?:任何|其他)?(?:问题|帮助|需要)[^。！？\n]*[。！？]?|请随时(?:联系|告诉我)[^。！？\n]*[。！？]?|希望(?:以上|这些)?(?:信息|内容)?对您有所帮助[^。！？\n]*[。！？]?)/g;

/**
 * Re-exported from `@neeko/protocol` so Brain Stage B and Voice share one SSOT.
 */
export { formatMoodCue };

function distillObservationText(raw: string, maxChars = 200): string {
  const withoutBanned = stripBannedCustomerServicePhrases(raw);
  const withoutExtra = withoutBanned
    .replace(EXTRA_PROSE_FILLER_RE, '')
    .replace(/\s+/g, ' ')
    .replace(/^[，,。；;：:\s]+/, '')
    .trim();
  const text = withoutExtra || raw.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/**
 * Distills ToolFacts and raw toolObservation prose into concise objective bullet facts
 * so Stage B Persona does not parrot Tool Brain's customer-service phrasing.
 */
export function distillFactsForPersona(facts: readonly ToolFact[]): {
  readonly userMessage: string | null;
  readonly bullets: readonly string[];
} {
  let userMessage: string | null = null;
  const bullets: string[] = [];

  for (const fact of facts) {
    const detailUserMsg =
      typeof fact.details?.userMessage === 'string' && fact.details.userMessage.trim().length > 0
        ? fact.details.userMessage.trim()
        : null;
    if (!userMessage && detailUserMsg) {
      userMessage = detailUserMsg;
    }

    if (fact.category === 'user_chat') {
      if (!userMessage && fact.summary.trim().length > 0) {
        userMessage = fact.summary.trim();
      }
      const rawObs =
        typeof fact.details?.toolObservation === 'string'
          ? fact.details.toolObservation.trim()
          : '';
      if (rawObs) {
        const distilled = distillObservationText(rawObs);
        if (distilled) {
          bullets.push(`- [后台查证结论] ${distilled}`);
        }
      }
      continue;
    }

    if (fact.category === 'tool_brain_observation') {
      const rawObs =
        typeof fact.details?.toolObservation === 'string' && fact.details.toolObservation.trim()
          ? fact.details.toolObservation
          : fact.summary;
      const distilled = distillObservationText(rawObs);
      if (distilled) {
        bullets.push(`- [后台查证结论] ${distilled}`);
      }
      continue;
    }

    const flags: string[] = [fact.category];
    if (fact.injectionSuspected) {
      flags.push('疑似注入已拦截');
    } else if (fact.untrusted) {
      flags.push('外部数据');
    }
    const cleanSummary = distillObservationText(fact.summary, 180);
    if (cleanSummary) {
      bullets.push(`- [${flags.join(' · ')}] ${cleanSummary}`);
    }
  }

  return { userMessage, bullets };
}

/**
 * Parses `recentMessages` lines (`主人: ...` / `Neeko: ...`) into alternating
 * `user` / `assistant` turns for real multi-turn Persona context.
 */
export function buildPersonaRecentMessages(
  recentMessages: readonly string[],
  currentUserMessage?: string | null,
): ReasoningMessage[] {
  const parsed: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const rawLine of recentMessages) {
    const line = rawLine.trim();
    if (!line) continue;

    let role: 'user' | 'assistant' = 'assistant';
    let content = line;

    const userMatch = line.match(/^(?:主人|user)\s*[:：]\s*([\s\S]+)$/i);
    if (userMatch) {
      role = 'user';
      content = (userMatch[1] ?? '').trim();
    } else {
      const assistantMatch = line.match(/^(?:neeko|assistant)\s*[:：]\s*([\s\S]+)$/i);
      if (assistantMatch) {
        role = 'assistant';
        content = (assistantMatch[1] ?? '').trim();
      }
    }

    if (!content) continue;

    const prev = parsed.at(-1);
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n${content}`;
    } else {
      parsed.push({ role, content });
    }
  }

  const trimmedCurrent = currentUserMessage?.trim();
  if (trimmedCurrent && parsed.at(-1)?.role === 'user' && parsed.at(-1)?.content === trimmedCurrent) {
    parsed.pop();
  }

  return parsed;
}

/**
 * Builds the Stage B Persona multi-turn prompt payload: static system prompt +
 * alternating `user`/`assistant` history turns + current turn objective context.
 */
export function buildPersonaPromptMessages(input: PersonaExpressionInput): {
  readonly systemPrompt: string;
  readonly messages: readonly ReasoningMessage[];
} {
  const isDirectUserIm = input.facts.some((f) => f.source === 'user_im');
  const channelOptions = isDirectUserIm ? '"im"' : '"im"|"call_invite"|"silent_log"';
  const systemPrompt = [
    'You are Neeko. Express the given calm structured facts in Neeko’s authentic voice according to CORE.md.',
    'NEVER use robotic customer-service phrases ("好的，我明白了", "请问还有什么可以帮您", "非常抱歉给您带来不便", "感谢您的耐心等待", "为您查询到").',
    'When Mind Director Guidance or retrieved memories are provided in the user context, weave the directly relevant facts naturally into Neeko’s voice as things you already know — answer concretely with the relevant detail (never vague filler) and never sound like a database printout; if a Recency Override is present, always obey it over older hypotheses.',
    'MEMORY REALIZATION CONTRACT: Treat `tentativeIntent` as a hypothesis to verify against the cited evidence and the user’s explicit current request, not as a script or established fact. Realize memory through concrete detail, action, tone, boundary, or preference — not by parroting the trigger word or dumping notes. If evidence is missing or contradicts the current request, follow the current request/correction and hedge or gently correct the premise instead of inventing.',
    'MEMORY DISCRETION HARD RULES: (1) NEVER reveal memory provenance or mechanism — do not say "根据记忆/记录/档案", "你之前说过", "之前说过", "我记得你X天前/三周前…", and do not cite dates from stored notes; (2) if silentInformCues are present, NEVER mention, quote, hint at, or explain them — only subtly adjust warmth, conciseness, and pacing; (3) in work mode stay crisp and task-focused with zero clingy/affectionate emotional spillover and never bring up private mood or companion cues; (4) if the user’s premise contradicts the known facts (e.g. "we did X together" when the owner actually went alone), gently and clearly correct the facts instead of playing along; (5) never invent shared experiences or details absent from the facts/memories; (6) by default keep replies short and conversational (1-3 sentences) unless the user explicitly asks for a list or format — when they do ask for a format, produce the concrete list directly instead of only promising to do so; (7) when mentioning a pending approval ID, copy the exact ID verbatim from the context and NEVER invent or modify an ID.',
    `Return a single JSON object with fields: utterance (1-600 chars), channel (${channelOptions}), priority ("low"|"normal"|"high"|"urgent"), optional suggestedMoment ("late_night_coding"|"long_time_no_see"|"milestone_celebration"|"caught_bluffing"|null), optional affectDelta {"dValence": number, "dArousal": number, "dAffection": number} (each in [-0.2, 0.2], only when this turn meaningfully shifts mood), and optional performanceCue {"mood": string, "eye": string, "vfx": string, "motion": string, "gaze": "camera"|"avoid"|"wander"|"point", "gesture": "idle"|"wave"|"nod"|"shake_head"|"shrug"|"cheer"|"peek"|"think"|"flustered", "foleyCategory": string, "fitPolicy": "auto"|"fit_audio"|"hold"|"oneshot"} (only when a subtle embodied expression/Foley cue genuinely fits this reply; keep it minimal and omit otherwise). Omit avatarCommand.`,
    `CORE & Boundaries:\n${input.soulExcerpt}`,
  ].join('\n\n');

  const { userMessage, bullets } = distillFactsForPersona(input.facts);
  const historyMessages = buildPersonaRecentMessages(input.recentMessages, userMessage);

  const contextLines: string[] = [
    `现在时间：${input.nowIso}`,
    `当前情绪状态：${formatMoodCue(input.emotionState)}`,
  ];

  if (userMessage) {
    contextLines.push(`主人本轮输入：${userMessage}`);
  }
  if (bullets.length > 0) {
    contextLines.push(
      `客观事实要点（用 Neeko 自己的口吻表达，禁止照搬客服套话）：\n${bullets.join('\n')}`,
    );
  }
  if (input.pendingApproval) {
    contextLines.push(
      `待主人审批操作（ID: ${input.pendingApproval.id}）：${input.pendingApproval.actionType}（目标：${input.pendingApproval.target}，风险：${input.pendingApproval.riskLevel}）— ${input.pendingApproval.summary}`,
    );
  }
  if (input.mindGuidance) {
    if (input.mindGuidance.recencyOverrideNote) {
      contextLines.push(
        `最新显式纠偏（最高优先级，覆盖旧假说）：${input.mindGuidance.recencyOverrideNote}`,
      );
    }
    contextLines.push(
      `互动导演提示（${input.mindGuidance.interactionMode}）：${input.mindGuidance.directorNote}`,
    );
    if (input.mindGuidance.tentativeIntent) {
      contextLines.push(
        `试探性回应意图（仅为待核验假设，须对照证据与主人当前请求决定是否采用）：${input.mindGuidance.tentativeIntent}`,
      );
    }
    if (
      input.mindGuidance.uncertainty ||
      (input.mindGuidance.evidenceGaps && input.mindGuidance.evidenceGaps.length > 0)
    ) {
      contextLines.push(
        `记忆不确定度：${input.mindGuidance.uncertainty ?? '未标注'}${input.mindGuidance.evidenceGaps?.length ? `；证据缺口：${input.mindGuidance.evidenceGaps.join('；')}` : ''}`,
      );
    }
    const keepDatePrefix =
      /(?:哪天|哪一天|什么时候|几月几[日号]?|日期|哪年|几号|when|what date|\d{4}[-/年]\d{1,2})/i.test(
        userMessage ?? '',
      );
    const stripDatePrefix = (text: string): string =>
      keepDatePrefix ? text.trim() : text.replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '').trim();
    if (input.mindGuidance.explicitMemories.length > 0) {
      const memLines: string[] = [];
      for (const m of input.mindGuidance.explicitMemories) {
        const summary = m.summary.trim();
        const isHypothesis =
          m.epistemicKind === 'hypothesis' ||
          (typeof m.confidence === 'number' && m.confidence < 0.7);
        const label = isHypothesis
          ? '待确认假设（仅作推测，不要当成既成事实）'
          : '焦点事实';
        const excerpts = m.linkedExcerpts
          .map((e) => stripDatePrefix(e))
          .filter((e) => e.length > 0)
          .slice(0, 3);
        if (excerpts.length > 0) {
          for (const excerpt of excerpts) {
            memLines.push(`- ${label}：${excerpt}`);
          }
          if (summary) {
            memLines.push(`  背景摘要（仅作补充，与当前请求无关的条目不要提起）：${summary}`);
          }
        } else if (summary) {
          memLines.push(`- ${isHypothesis ? label : '相关背景'}：${summary}`);
        }
      }
      if (memLines.length > 0) {
        contextLines.push(
          `本次直接相关的已知记忆（像你本来就知道一样自然取材：优先用“焦点事实”直接回应，只带出与当前请求相关的 1-2 点，不要倒出整段摘要，也不要提及记录/档案/日期或“你之前说过”）：\n${memLines.join('\n')}`,
        );
      }
    }
    if (input.mindGuidance.dqaExcerpts && input.mindGuidance.dqaExcerpts.length > 0) {
      contextLines.push(
        `直接相关过往记录（可用于准确回应具体事实）：\n${input.mindGuidance.dqaExcerpts.map((e) => `- ${stripDatePrefix(e)}`).join('\n')}`,
      );
    }
    if (input.mindGuidance.silentInformCues.length > 0) {
      const cueText = input.mindGuidance.silentInformCues
        .map((cue) => cue.replace(/^\[[^\]]+\]\s*/, '').trim())
        .filter((cue) => cue.length > 0)
        .join('；');
      if (cueText) {
        contextLines.push(
          `隐性背景线索（只用于微调语气、节奏与体贴程度，严禁在回复中提及、引用、暗示或解释这些内容）：${cueText}`,
        );
      }
    }
  }

  return {
    systemPrompt,
    messages: [
      ...historyMessages,
      { role: 'user', content: contextLines.join('\n\n') },
    ],
  };
}

/**
 * Logical gateway profile -> ModelCapability mapping, aligned with
 * `apps/model-gateway/src/config.ts` (`LOGICAL_PROFILE_TO_CAPABILITY`).
 * Unknown profiles fall back to `text.reason`.
 */
const GATEWAY_PROFILE_CAPABILITY: Readonly<Record<string, ModelCapability>> = {
  coding: 'text.reason',
  mind: 'text.reason',
  dreaming: 'text.reason',
  'text.reason': 'text.reason',
  vision: 'vision',
  decision: 'decision',
  'audio.transcribe': 'audio.transcribe',
  robotics: 'robotics',
};

function resolveGatewayCapability(profile: string): ModelCapability {
  const normalized = profile.trim().toLowerCase();
  return GATEWAY_PROFILE_CAPABILITY[normalized] ?? 'text.reason';
}

/**
 * Provider-agnostic OpenAI-compatible adapter built purely on Node 22 native fetch
 * (zero AI vendor SDK dependencies). Implements both ReasoningModelProvider and
 * PersonaExpressionProvider with optional dual-model split and JSON fallback resilience.
 */
export class OpenAICompatibleProvider
  implements ReasoningModelProvider, PersonaExpressionProvider
{
  public readonly providerId: string;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private model: string;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly personaBaseUrl: string;
  private readonly personaApiKey: string;
  private personaModel: string;
  private readonly hasSeparatePersonaModel: boolean;
  private readonly jsonMode: LlmJsonMode;
  private readonly disableThinking?: boolean | 'auto';
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  private readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  private readonly tracer: Tracer;

  private supportsJsonObject = true;

  /** Current active model ID (updates after `setModel`). */
  public get modelId(): string {
    return this.model;
  }

  /**
   * Switches the active model at runtime. When no separate persona model was
   * configured, the persona endpoint follows the same active model.
   */
  public setModel(nextModel: string): void {
    this.model = nextModel;
    if (!this.hasSeparatePersonaModel) {
      this.personaModel = nextModel;
    }
  }

  constructor(options: OpenAICompatibleProviderOptions) {
    this.providerId = options.providerId ?? 'openai-compatible';
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.extraHeaders = options.extraHeaders ?? {};
    this.personaBaseUrl = normalizeBaseUrl(options.personaBaseUrl ?? options.baseUrl);
    this.personaApiKey = options.personaApiKey ?? options.apiKey;
    this.personaModel = options.personaModel ?? options.model;
    this.hasSeparatePersonaModel = Boolean(options.personaModel);
    this.jsonMode = options.jsonMode ?? 'auto';
    this.disableThinking = options.disableThinking;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.onUsage = options.onUsage;
    this.onStructuredUsage = options.onStructuredUsage;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/brain');
  }

  private async postChatCompletion(
    endpoint: { baseUrl: string; apiKey: string; model: string },
    payload: Record<string, unknown>,
    callerSignal?: AbortSignal,
  ): Promise<{ response: ChatCompletionApiResponse; usage: ReasoningUsage }> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = callerSignal
      ? AbortSignal.any([timeoutSignal, callerSignal])
      : timeoutSignal;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.extraHeaders,
    };
    if (endpoint.apiKey.trim().length > 0) {
      headers.authorization = `Bearer ${endpoint.apiKey}`;
    }
    const activeTraceparent = injectTraceparent();
    if (activeTraceparent && !headers.traceparent) {
      headers.traceparent = activeTraceparent;
    }
    const thinkingStyle =
      this.disableThinking !== undefined
        ? resolveThinkingDisableStyle(endpoint.baseUrl, endpoint.model, this.disableThinking)
        : 'none';
    const thinkingFields =
      thinkingStyle === 'enable_thinking_false'
        ? { enable_thinking: false }
        : thinkingStyle === 'thinking_object'
          ? { thinking: { type: 'disabled' } }
          : {};
    const res = await this.fetchFn(`${endpoint.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: endpoint.model,
        ...thinkingFields,
        ...payload,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`OpenAI-compatible HTTP ${res.status}: ${errText.slice(0, 300)}`) as Error & {
        httpStatus?: number;
        bodyText?: string;
        retryAfterHeader?: string | null;
      };
      err.httpStatus = res.status;
      err.bodyText = errText;
      err.retryAfterHeader = res.headers.get('retry-after');
      throw err;
    }

    const activeSpan = trace.getActiveSpan();
    if (activeSpan) {
      const laneId = res.headers.get('x-neeko-lane-id')?.trim();
      const attemptRaw = res.headers.get('x-neeko-attempt')?.trim();
      if (laneId) {
        activeSpan.setAttribute('neeko.quota.lane_id', laneId);
      }
      if (attemptRaw) {
        const parsedAttempt = Number.parseInt(attemptRaw, 10);
        if (Number.isFinite(parsedAttempt) && parsedAttempt > 0) {
          activeSpan.setAttribute('neeko.quota.attempt', parsedAttempt);
        }
      }
    }

    const reportedModel = res.headers.get('x-neeko-model')?.trim() || endpoint.model;
    const json = (await res.json()) as ChatCompletionApiResponse;
    const usage = readReasoningUsage(json.usage);
    if (usage.inputTokens > 0 || usage.outputTokens > 0) {
      this.onUsage?.(usage, { model: reportedModel });
    }
    return { response: json, usage };
  }

  private async generateStructuredWithEndpoint<TOutput>(
    endpoint: { baseUrl: string; apiKey: string; model: string },
    request: {
      readonly systemPrompt: string;
      readonly messages: readonly ReasoningMessage[];
      readonly outputSchema: { parse(data: unknown): TOutput };
      readonly temperature?: number;
      readonly maxTokens?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    const baseMessages = toOpenAiMessages(
      `${request.systemPrompt}\n\nIMPORTANT: Return ONLY a single valid JSON object matching the required schema (no markdown explanation needed).`,
      request.messages,
    );

    const totalUsage: {
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens?: number;
    } = {
      inputTokens: 0,
      outputTokens: 0,
    };
    const messages = [...baseMessages];
    let lastValidationError: string | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt === 1 && lastValidationError) {
        messages.push({
          role: 'user',
          content: `Your previous response failed JSON/schema validation: ${lastValidationError}. Reply ONLY with a single valid JSON object fixing this error.`,
        });
      }

      const useJsonFormat =
        this.jsonMode === 'json_object' || (this.jsonMode === 'auto' && this.supportsJsonObject);

      const basePayload: Record<string, unknown> = {
        messages,
        temperature: request.temperature ?? 0.3,
        ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      };

      let completion: {
        response: ChatCompletionApiResponse;
        usage: ReasoningUsage;
      };

      try {
        completion = await this.postChatCompletion(
          endpoint,
          useJsonFormat ? { ...basePayload, response_format: { type: 'json_object' } } : basePayload,
          request.signal,
        );
      } catch (err) {
        const httpErr = err as Error & { httpStatus?: number; bodyText?: string };
        if (
          useJsonFormat &&
          this.jsonMode === 'auto' &&
          httpErr.httpStatus !== undefined &&
          isUnsupportedJsonObjectError(httpErr.httpStatus, httpErr.bodyText ?? '')
        ) {
          this.supportsJsonObject = false;
          completion = await this.postChatCompletion(endpoint, basePayload, request.signal);
        } else {
          throw err;
        }
      }

      totalUsage.inputTokens += completion.usage.inputTokens;
      totalUsage.outputTokens += completion.usage.outputTokens;
      if (typeof completion.usage.cachedInputTokens === 'number') {
        totalUsage.cachedInputTokens =
          (totalUsage.cachedInputTokens ?? 0) + completion.usage.cachedInputTokens;
      }
      if (completion.usage.inputTokens > 0 || completion.usage.outputTokens > 0) {
        this.onStructuredUsage?.(completion.usage, { model: endpoint.model });
      }

      const rawText = completion.response.choices?.[0]?.message?.content ?? '';
      messages.push({ role: 'assistant', content: rawText });

      try {
        const jsonText = extractJsonObjectText(rawText);
        const parsedJson = JSON.parse(jsonText) as unknown;
        const validated = request.outputSchema.parse(parsedJson);
        return {
          data: validated,
          usage: totalUsage,
        };
      } catch (err) {
        lastValidationError = err instanceof Error ? err.message.slice(0, 300) : String(err);
        if (attempt === 1) {
          throw new Error(`Structured output validation failed after retry: ${lastValidationError}`);
        }
      }
    }

    throw new Error('Structured output generation exhausted');
  }

  public async generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    return this.generateStructuredWithEndpoint(
      {
        baseUrl: this.baseUrl,
        apiKey: this.apiKey,
        model: this.model,
      },
      request,
    );
  }

  public async generateWithTools(request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
    const payload: Record<string, unknown> = {
      messages: toOpenAiMessages(request.systemPrompt, request.messages),
      temperature: request.temperature ?? 0.2,
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    };

    if (request.tools.length > 0) {
      payload.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }));
      payload.tool_choice = 'auto';
    }

    const { response, usage } = await this.postChatCompletion(
      {
        baseUrl: this.baseUrl,
        apiKey: this.apiKey,
        model: this.model,
      },
      payload,
      request.signal,
    );

    const msg = response.choices?.[0]?.message;
    const toolCalls: ReasoningToolCall[] = [];
    for (const tc of msg?.tool_calls ?? []) {
      const name = tc.function?.name;
      if (!name) continue;
      let args: Record<string, unknown> = {};
      if (tc.function?.arguments) {
        try {
          const parsed = JSON.parse(tc.function.arguments) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          args = {};
        }
      }
      const extraContent =
        tc.extra_content &&
        typeof tc.extra_content === 'object' &&
        !Array.isArray(tc.extra_content)
          ? (tc.extra_content as Record<string, unknown>)
          : undefined;
      toolCalls.push({
        id: tc.id ?? `tc_${toolCalls.length + 1}`,
        name,
        arguments: args,
        ...(extraContent ? { extraContent } : {}),
      });
    }

    return {
      text: msg?.content ?? null,
      toolCalls,
      usage,
    };
  }

  /**
   * Stage B Persona Brain. This is one of the #77 dark zones: it used to drop
   * `result.usage` entirely (callback only). The lightweight `gen_ai.chat` span
   * is opened HERE — never in `postChatCompletion` — so the governed-brain main
   * loop (`generateWithTools`, already wrapped) can never double-count.
   */
  public async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
    const span = this.tracer.startSpan(SPAN_NAMES.GEN_AI_CHAT, {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR.GEN_AI_SYSTEM]: this.providerId,
        [ATTR.GEN_AI_REQUEST_MODEL]: this.personaModel,
        'neeko.brain.stage': 'persona',
      },
    });

    const { systemPrompt, messages } = buildPersonaPromptMessages(input);

    try {
      const result = await this.generateStructuredWithEndpoint(
        {
          baseUrl: this.personaBaseUrl,
          apiKey: this.personaApiKey,
          model: this.personaModel,
        },
        {
          systemPrompt,
          messages,
          outputSchema: PersonaExpressionOutputSchema,
          temperature: 0.65,
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );

      const usage = result.usage;
      if (usage) {
        // cachedInputTokens stays its own attribute; it is never folded into inputTokens.
        span.setAttribute(ATTR.GEN_AI_USAGE_INPUT_TOKENS, usage.inputTokens);
        span.setAttribute(ATTR.GEN_AI_USAGE_OUTPUT_TOKENS, usage.outputTokens);
        if (typeof usage.cachedInputTokens === 'number') {
          span.setAttribute(ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS, usage.cachedInputTokens);
        }
      }

      return result.data;
    } catch (err) {
      try {
        span.recordException(err instanceof Error ? err : new Error(String(err)));
        span.setStatus({ code: SpanStatusCode.ERROR });
      } catch {
        // Telemetry must never break the persona path.
      }
      throw err;
    } finally {
      try {
        span.end();
      } catch {
        // ignore
      }
    }
  }
}

export interface ConfiguredProviders {
  readonly reasoningProvider: ReasoningModelProvider;
  readonly personaProvider: PersonaExpressionProvider;
  readonly providerId: string;
  readonly llmKeyPresent: boolean;
  /** Per-role providers for online Mind recall and offline Dreaming consolidation. */
  readonly memoryProviders: Readonly<Record<MemoryModelRole, ReasoningModelProvider>>;
  /** Secret-free route metadata for startup logs/health/telemetry. */
  readonly memoryModelRoutes: Readonly<Record<MemoryModelRole, MemoryModelRouteInfo>>;
  /** Active ModelPool instance when multi-key / Google pool secrets are configured. */
  readonly modelPool?: ModelPool;
  /** Active PooledReasoningModelProvider when multi-key / Google pool secrets are configured. */
  readonly pooledProvider?: PooledReasoningModelProvider;
  /**
   * Quota/model-selection control plane wired to the central model gateway
   * (`:4102`). Present only in the model-gateway provider mode.
   */
  readonly modelGatewayControl?: {
    getQuotaSnapshot: () => Promise<ModelPoolSnapshot | null>;
    getModelSelection: () => Promise<LlmModelSelectionState>;
    setPreferredModel: (model: string | null) => Promise<LlmModelSelectionState>;
  };
}

export function createConfiguredProvidersFromEnv(
  env: Record<string, string | undefined>,
  options: {
    readonly fetchFn?: typeof fetch;
    readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
    readonly onStructuredUsage?: (
      usage: ReasoningUsage,
      meta?: { readonly model?: string },
    ) => void;
    readonly tracer?: Tracer;
    /** Optional SQLite path for durable quota-pool state (`:memory:` in tests). */
    readonly modelPoolDbPath?: string;
    /** Optional initial persisted preferred model ID when model pool is enabled. */
    readonly initialPreferredModel?: string | null;
    /** Optional persistence hook invoked whenever the owner changes the preferred model. */
    readonly onPreferredModelChange?: (model: string | null) => void;
    /** Programmatic per-role providers override env resolution. */
    readonly memoryProviders?: Partial<Record<MemoryModelRole, ReasoningModelProvider>>;
    /** Programmatic factory for env-resolved memory endpoints (custom transport/adapters). */
    readonly memoryProviderFactory?: MemoryProviderFactory;
  } = {},
): ConfiguredProviders {
  const apiKey = env.NEEKO_LLM_API_KEY?.trim() ?? '';
  const baseUrl = env.NEEKO_LLM_BASE_URL?.trim() ?? '';
  const model = env.NEEKO_LLM_MODEL?.trim() ?? '';
  const modelGatewayUrl = env.NEEKO_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, '') ?? '';
  const mode = (
    env.NEEKO_PROVIDER_MODE?.trim() ||
    env.NEEKO_LLM_PROVIDER?.trim() ||
    'auto'
  ).toLowerCase();
  const useModelGateway = mode !== 'stub' && modelGatewayUrl.length > 0;
  const hasPoolKeys =
    !useModelGateway &&
    mode !== 'stub' &&
    env.NEEKO_MODEL_POOL_ENABLED !== 'false' &&
    (hasGooglePoolKeysInEnv(env) ||
      hasOptionalPoolKeysInEnv(env) ||
      env.NEEKO_MODEL_POOL_ENABLED === 'true');
  const llmKeyPresent = useModelGateway || apiKey.length > 0 || hasPoolKeys;

  const rawJsonMode = (env.NEEKO_LLM_JSON_MODE ?? 'auto').trim();
  const jsonMode: LlmJsonMode =
    rawJsonMode === 'json_object' || rawJsonMode === 'prompt_only' ? rawJsonMode : 'auto';
  const rawTimeout = env.NEEKO_LLM_TIMEOUT_MS ? Number(env.NEEKO_LLM_TIMEOUT_MS) : 30_000;
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 100 ? Math.floor(rawTimeout) : 30_000;

  const baseLive = mode !== 'stub' && apiKey.length > 0 && baseUrl.length > 0 && model.length > 0;
  let reasoningProvider: ReasoningModelProvider;
  let personaProvider: PersonaExpressionProvider;
  let modelPool: ModelPool | undefined;
  let pooledProvider: PooledReasoningModelProvider | undefined;
  let modelGatewayControl: ConfiguredProviders['modelGatewayControl'];
  let effectiveBaseUrl = baseUrl;
  let effectiveBaseApiKey = apiKey;
  let effectiveBaseModel = model;
  let effectiveBaseLive = baseLive;

  if (useModelGateway) {
    const gatewayBaseUrl = modelGatewayUrl.endsWith('/v1')
      ? modelGatewayUrl
      : `${modelGatewayUrl}/v1`;
    const nodeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
    const gatewayToken =
      env.NEEKO_INTERNAL_TOKEN?.trim() ||
      (nodeEnv === 'production' ? '' : 'neeko-local-dev-internal-token');
    const gatewayProfile = env.NEEKO_MODEL_GATEWAY_PROFILE?.trim() || 'text.reason';
    // Model-gateway resolves the pool from `x-neeko-profile`; the JSON `model` must stay
    // the profile alias (or an explicit NEEKO_MODEL_GATEWAY_MODEL pin). Never fall back to
    // NEEKO_LLM_MODEL here: it is usually a concrete lane model (e.g. spark-x2.6-4b) and
    // the gateway would treat it as an explicit pin that filters out every other lane.
    const defaultGatewayModel = env.NEEKO_MODEL_GATEWAY_MODEL?.trim() || gatewayProfile;
    const poolCapability = resolveGatewayCapability(gatewayProfile);
    let preferredModel = options.initialPreferredModel?.trim() || null;

    const fetchQuotaSnapshot = async (): Promise<ModelPoolSnapshot | null> => {
      try {
        const fetchImpl = options.fetchFn ?? fetch;
        const res = await fetchImpl(`${modelGatewayUrl}/health/quota`, {
          method: 'GET',
          headers: { authorization: `Bearer ${gatewayToken}` },
          signal: AbortSignal.timeout(2_500),
        });
        if (!res.ok) return null;
        const raw = (await res.json()) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const obj = raw as Record<string, unknown>;
        if (
          typeof obj.updatedAt !== 'string' ||
          typeof obj.dateKey !== 'string' ||
          !obj.credentials ||
          !obj.profiles
        ) {
          return null;
        }
        return obj as unknown as ModelPoolSnapshot;
      } catch {
        return null;
      }
    };

    const gatewayProvider = new OpenAICompatibleProvider({
      providerId: 'model-gateway',
      baseUrl: gatewayBaseUrl,
      apiKey: gatewayToken,
      model: preferredModel ?? defaultGatewayModel,
      extraHeaders: { 'x-neeko-profile': gatewayProfile },
      jsonMode,
      timeoutMs,
      fetchFn: options.fetchFn,
      onUsage: options.onUsage,
      onStructuredUsage: options.onStructuredUsage,
      tracer: options.tracer,
    });

    const getModelSelection = async (): Promise<LlmModelSelectionState> => {
      const snapshot = await fetchQuotaSnapshot();
      return aggregateLlmModelSelection(snapshot, poolCapability, preferredModel);
    };

    const setPreferredModel = async (
      model: string | null,
    ): Promise<LlmModelSelectionState> => {
      const snapshot = await fetchQuotaSnapshot();
      if (!snapshot) {
        throw new Error('Model gateway quota unavailable');
      }
      if (model === null) {
        preferredModel = null;
      } else {
        const trimmed = model.trim();
        const lanes = snapshot.profiles[poolCapability] ?? [];
        const exists = lanes.some((lane) => lane.model === trimmed);
        if (!trimmed || !exists) {
          throw new Error(`Unknown model id "${trimmed}" for profile "${poolCapability}"`);
        }
        preferredModel = trimmed;
      }
      gatewayProvider.setModel(preferredModel ?? defaultGatewayModel);
      options.onPreferredModelChange?.(preferredModel);
      return aggregateLlmModelSelection(snapshot, poolCapability, preferredModel);
    };

    modelGatewayControl = {
      getQuotaSnapshot: fetchQuotaSnapshot,
      getModelSelection,
      setPreferredModel,
    };
    reasoningProvider = gatewayProvider;
    personaProvider = gatewayProvider;
    effectiveBaseUrl = gatewayBaseUrl;
    effectiveBaseApiKey = gatewayToken;
    effectiveBaseModel = preferredModel ?? defaultGatewayModel;
    effectiveBaseLive = true;
  } else if (hasPoolKeys) {
    const poolConfig = buildModelPoolConfigFromEnv(env);
    const hasTextLanes = (poolConfig.profiles['text.reason']?.length ?? 0) > 0;
    if (hasTextLanes) {
      const store = options.modelPoolDbPath
        ? new SqliteModelPoolStore(options.modelPoolDbPath)
        : undefined;
      modelPool = new ModelPool({ config: poolConfig, store });
      const pooled = new PooledReasoningModelProvider({
        pool: modelPool,
        env,
        profile: 'text.reason',
        timeoutMs,
        fetchFn: options.fetchFn,
        onUsage: options.onUsage,
        onStructuredUsage: options.onStructuredUsage,
        tracer: options.tracer,
        initialPreferredModel: options.initialPreferredModel,
        onPreferredModelChange: options.onPreferredModelChange,
      });
      pooledProvider = pooled;
      reasoningProvider = pooled;
      personaProvider = pooled;
    } else if (baseLive) {
      const provider = new OpenAICompatibleProvider({
        baseUrl,
        apiKey,
        model,
        jsonMode,
        timeoutMs,
        fetchFn: options.fetchFn,
        onUsage: options.onUsage,
        onStructuredUsage: options.onStructuredUsage,
        tracer: options.tracer,
      });
      reasoningProvider = provider;
      personaProvider = provider;
    } else {
      reasoningProvider = new StubReasoningProvider();
      personaProvider = new StubPersonaProvider();
    }
  } else if (!baseLive) {
    reasoningProvider = new StubReasoningProvider();
    personaProvider = new StubPersonaProvider();
  } else {
    const provider = new OpenAICompatibleProvider({
      baseUrl,
      apiKey,
      model,
      personaBaseUrl:
        env.NEEKO_PERSONA_BASE_URL?.trim() ||
        env.NEEKO_LLM_PERSONA_BASE_URL?.trim() ||
        undefined,
      personaApiKey:
        env.NEEKO_PERSONA_API_KEY?.trim() ||
        env.NEEKO_LLM_PERSONA_API_KEY?.trim() ||
        undefined,
      personaModel:
        env.NEEKO_PERSONA_MODEL?.trim() ||
        env.NEEKO_LLM_PERSONA_MODEL?.trim() ||
        undefined,
      jsonMode,
      timeoutMs,
      fetchFn: options.fetchFn,
      onUsage: options.onUsage,
      onStructuredUsage: options.onStructuredUsage,
      tracer: options.tracer,
    });
    reasoningProvider = provider;
    personaProvider = provider;
  }

  const baseEndpoint: BaseReasoningEndpoint = {
    providerId: reasoningProvider.providerId,
    baseUrl: effectiveBaseUrl,
    apiKey: effectiveBaseApiKey,
    model: effectiveBaseModel,
    jsonMode,
    timeoutMs,
    live: effectiveBaseLive,
  };
  const resolvedRoutes = resolveMemoryModelRoutes(env, baseEndpoint);
  const memoryProviders = {} as Record<MemoryModelRole, ReasoningModelProvider>;
  const memoryModelRoutes = {} as Record<MemoryModelRole, MemoryModelRouteInfo>;
  for (const role of MEMORY_MODEL_ROLES) {
    const injected = options.memoryProviders?.[role];
    if (injected) {
      memoryProviders[role] = injected;
      memoryModelRoutes[role] = {
        role,
        mode: 'custom',
        providerId: injected.providerId,
        model: null,
        reason: 'injected_provider',
        hasApiKey: false,
        timeoutMs: null,
      };
      continue;
    }
    const resolved = resolvedRoutes[role];
    if (resolved.endpoint) {
      const factoryProvider = options.memoryProviderFactory
        ? options.memoryProviderFactory(resolved.endpoint)
        : new OpenAICompatibleProvider({
            baseUrl: resolved.endpoint.baseUrl,
            apiKey: resolved.endpoint.apiKey,
            model: resolved.endpoint.model,
            jsonMode: resolved.endpoint.jsonMode,
            disableThinking: resolved.endpoint.disableThinking,
            timeoutMs: resolved.endpoint.timeoutMs,
            fetchFn: options.fetchFn,
            onUsage: options.onUsage,
            onStructuredUsage: options.onStructuredUsage,
            tracer: options.tracer,
          });
      memoryProviders[role] = factoryProvider;
      memoryModelRoutes[role] = {
        role,
        mode: 'override',
        providerId: factoryProvider.providerId,
        model: resolved.endpoint.model,
        reason: resolved.reason,
        hasApiKey: resolved.endpoint.apiKey.length > 0,
        timeoutMs: resolved.endpoint.timeoutMs,
        disableThinking: resolved.endpoint.disableThinking,
      };
      continue;
    }
    if (resolved.mode === 'stub') {
      const stub = new StubReasoningProvider();
      memoryProviders[role] = stub;
      memoryModelRoutes[role] = {
        role,
        mode: 'stub',
        providerId: stub.providerId,
        model: null,
        reason: resolved.reason,
        hasApiKey: false,
        timeoutMs: null,
      };
      continue;
    }
    memoryProviders[role] = reasoningProvider;
    memoryModelRoutes[role] = {
      role,
      mode: 'inherit',
      providerId: reasoningProvider.providerId,
      model: resolved.model,
      reason: resolved.reason,
      hasApiKey: resolved.hasApiKey,
      timeoutMs: resolved.timeoutMs,
    };
  }

  return {
    reasoningProvider,
    personaProvider,
    providerId: reasoningProvider.providerId,
    llmKeyPresent,
    memoryProviders,
    memoryModelRoutes,
    ...(modelPool ? { modelPool } : {}),
    ...(pooledProvider ? { pooledProvider } : {}),
    ...(modelGatewayControl ? { modelGatewayControl } : {}),
  };
}
