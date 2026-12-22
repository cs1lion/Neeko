import { SpanKind, SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api';
import { ATTR, SPAN_NAMES } from '@neeko/telemetry';
import {
  AffectDeltaSchema,
  formatMoodCue,
  type AffectDelta,
  type AnticipatoryTriggerCard,
  type VoiceBodyState,
  type VoiceCallTodo,
  type VoiceContextSnapshot,
} from '@neeko/protocol';
import { DirectiveStreamParser } from './directive-stream-parser.js';
import { sanitizeDiagnosticError } from './ws-proxy.js';

export interface VoiceHistoryTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface VoiceToolDispatchRequest {
  readonly toolName: string;
  readonly query: string;
  readonly label: string;
  /** Optional SSE `tool_calls[].index` for streaming early-dispatch deduplication. */
  readonly toolCallIndex?: number;
}

export interface VoiceTurnStreamInput {
  readonly systemPrompt: string;
  readonly history: readonly VoiceHistoryTurn[];
  readonly userText: string;
  /** Non-user system notification (e.g. completed background task) injected as `role: 'system'`. */
  readonly backgroundTaskContext?: string;
  readonly visionJpegBase64?: string;
  readonly disableTools?: boolean;
  readonly signal: AbortSignal;
  readonly onTextDelta: (delta: string) => void;
  readonly onDirective?: (attrs: Record<string, string>) => void;
  /**
   * Fires as soon as a `dispatch_brain_task` tool call's JSON arguments close
   * (or on `finish_reason === 'tool_calls'`) during SSE streaming, at most once
   * per `toolCallIndex`.
   */
  readonly onToolCallReady?: (
    request: VoiceToolDispatchRequest,
    toolCallIndex: number,
  ) => void;
}

export interface VoiceTurnStreamResult {
  readonly fullText: string;
  readonly toolDispatchRequests: readonly VoiceToolDispatchRequest[];
}

export interface VoiceSummarizeInput {
  readonly transcriptHighlights: readonly string[];
  readonly validTurnCount: number;
  readonly endReason: string;
  readonly durationSec: number;
}

export interface VoiceSummarizeResult {
  readonly summaryText: string;
  readonly todos: readonly VoiceCallTodo[];
  readonly affectDelta?: AffectDelta;
}

export interface FastVoiceLlmClient {
  streamTurn(input: VoiceTurnStreamInput): Promise<VoiceTurnStreamResult>;
  summarizeCall(input: VoiceSummarizeInput): Promise<VoiceSummarizeResult>;
}

export interface OpenAiFastVoiceLlmOptions {
  readonly textBaseUrl: string;
  readonly textApiKey: string;
  readonly textModel: string;
  readonly textDisableThinking?: boolean;
  readonly visionBaseUrl?: string;
  readonly visionApiKey?: string;
  readonly visionModel?: string;
  readonly visionDisableThinking?: boolean;
  readonly visionCooldownMs?: number;
  readonly maxReplyChars?: number;
  readonly fetchFn?: typeof fetch;
  readonly onLog?: (line: string) => void;
  /** Optional OTel tracer for the `gen_ai.chat` dark-zone spans (#77). */
  readonly tracer?: Tracer;
  /** Extra headers for the text LLM (e.g. model-gateway `x-neeko-profile`). */
  readonly textExtraHeaders?: Readonly<Record<string, string>>;
  /** Extra headers for the vision LLM (e.g. model-gateway `x-neeko-profile`). */
  readonly visionExtraHeaders?: Readonly<Record<string, string>>;
}

/** Where a voice LLM lane's request is sent. */
export type VoiceLlmRouteKind = 'model-gateway' | 'direct';

/** Resolved voice LLM client plus the gateway/direct decision per lane. */
export interface FastVoiceLlmFactoryResult {
  readonly client: FastVoiceLlmClient;
  readonly textRoute: VoiceLlmRouteKind;
  readonly visionRoute: VoiceLlmRouteKind;
}

/** Optional runtime dependencies injected into the voice LLM env factory. */
export interface FastVoiceLlmEnvDeps {
  /** Already-resolved internal token (takes precedence over env). */
  readonly internalToken?: string;
  readonly maxReplyChars?: number;
  readonly fetchFn?: typeof fetch;
  readonly tracer?: Tracer;
  readonly onLog?: (line: string) => void;
}

/** OpenAI-compatible `usage` block (streaming tail chunk or non-stream body). */
interface ChatCompletionUsage {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly prompt_tokens_details?: { readonly cached_tokens?: number };
  readonly prompt_cache_hit_tokens?: number;
}

/**
 * Records model + token usage on a `gen_ai.chat` span. `cachedInputTokens` is
 * reported as its own attribute and never folded into `inputTokens`.
 */
export function recordChatUsage(span: Span, usage: ChatCompletionUsage | undefined): void {
  if (!usage) return;
  span.setAttribute(ATTR.GEN_AI_USAGE_INPUT_TOKENS, Number(usage.prompt_tokens ?? 0));
  span.setAttribute(ATTR.GEN_AI_USAGE_OUTPUT_TOKENS, Number(usage.completion_tokens ?? 0));
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens;
  if (typeof cached === 'number' && Number.isFinite(cached)) {
    span.setAttribute(ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS, cached);
  }
}

function formatVoiceAvailableToolsSummary(context: VoiceContextSnapshot): string {
  if (context.availableToolsSummary && context.availableToolsSummary.trim().length > 0) {
    return context.availableToolsSummary.trim();
  }
  if (context.availableTools.length === 0) return '';
  const maxShown = 32;
  const shown = context.availableTools
    .slice(0, maxShown)
    .map((t) => `${t.name}${t.requiresApproval ? '(需审批)' : ''}`);
  const suffix =
    context.availableTools.length > maxShown ? ` 等${context.availableTools.length}项` : '';
  return `可用后台工具（通过 dispatch_brain_task 调用）：${shown.join('、')}${suffix}`;
}

/**
 * High-signal static style constraints evolved by `scripts/eval-voice-live-stress.ts`.
 * Kept inside the static prompt prefix (before the per-turn 3D capabilities block) so
 * posture/outfit/filler changes keep the prefix byte-identical for prefix caching.
 * Pass `styleConstraints: ''` to `buildVoiceSystemPrompt` to evaluate the raw baseline.
 */
export const DEFAULT_VOICE_STYLE_CONSTRAINTS =
  '【语音演出约法】\n' +
  '1. 每段句首必须输出合法 <seg .../>，单轮最多 3 段；禁空段、禁句尾遗留标签。mood/eye/motion/foley/vfx 仅限使用上方【3D控制头】白名单（鼓励按情绪选用 CatSmile、WinkTongue、TongueOut、EyeDilate、EyeShrink、EyeSquint、EyeCross，如 mood="CatSmile" eye="EyeDilate" 或 mood="WinkTongue"），无需手算 fit 时长策略（默认交由引擎 auto 求解）。\n' +
  '2. 全程纯口语自然对话，严禁括号旁白、星号动作描写与 Emoji。\n' +
  '3. 篇幅随问句自适应：简短搭话 2–8 字；日常交流 1–2 句；明确要求展开说明时给足 3 段且不少于 90 字。\n' +
  '4. 被用户打断时立即用 2–8 字顺势收口，绝不强行续讲旧话题。\n' +
  '5. 遇情绪反转（如委屈转傲娇）或摸头/戳脸等体感互动时，顺势接梗并切对应控制头。';

export function buildVoiceSystemPrompt(
  context: VoiceContextSnapshot | null,
  options: {
    maxReplyChars?: number;
    inviteReason?: string;
    bodyState?: VoiceBodyState;
    capabilitiesBlock?: string;
    fillerText?: string;
    enableFishEmotionTags?: boolean;
    matchedCards?: readonly AnticipatoryTriggerCard[];
    /** Static high-signal style constraints; defaults to `DEFAULT_VOICE_STYLE_CONSTRAINTS`. */
    styleConstraints?: string;
    /** Non-interrupting room interaction notes to surface in the next voice turn. */
    somaticNotes?: readonly string[];
    /** M3.4 sub-25ms fast-recall note (<=180 tokens) in the dynamic tail. */
    fastRecallNote?: string;
  } = {},
): string {
  const maxReplyChars = options.maxReplyChars ?? 120;
  const parts = [
    '你是 Neeko，住在云端赛博奶油阁楼里的 3D 数字生命体，正在和主人实时语音连麦打电话。',
    '【语音口语铁律】只输出适合直接朗读的口语短句；严禁使用 Markdown（*、#、`、列表符号）、Emoji、代码或括号动作描写（如“（笑）”）。长度按场景自适应：常规 1–2 句、约 3–5 秒；主人只问“在吗/想我没/困了？”这类短问句时只回 2–8 个字一句，别补充解释；主人明确说“多讲几句/讲长一点/详细说说”时写 2–3 个 <seg> 分段、正文合计 80–' +
      `${maxReplyChars} 字；纯正文不超过 ${maxReplyChars} 字（可选的 <seg .../> 或 <act .../> 编排标签不计入字数上限）。`,
    ...(options.enableFishEmotionTags
      ? [
          '【副语言演技标签（可选）】需要真实叹气、偷笑、贴耳轻声或傲娇轻啧时，可在对应短句前自然插入极少数英文方括号标签（每回合最多 1–2 个，只从 `[sigh]`、`[laughs]`、`[chuckle]`、`[giggle]`、`[whispering]`、`[tsk]`、`[inhale]`、`[shy]`、`[sleepy]`、`[teasing]` 中挑选）；切勿堆砌或使用中文标签，它们只影响语音演技、不会显示给主人。',
        ]
      : []),
    '如果主人让你查 GitHub、邮件、天气或记事等需要后台检索的任务，先用简短自然的口吻接话，同时调用 dispatch_brain_task 交给后台处理，切勿编造结果或变成客服腔。',
    '【记忆与召回铁律】(1) 记忆要点、动态召回信息与心智卡片是回应依据而不是台词：只在相关时用具体细节、行动、语气或边界自然落实，严禁复读、报菜名或提及记录/档案/日期/“你之前说过”；(2) 标为 silent_inform/勿点破或语气提示的内容只可微调语气、节奏与体贴程度，严禁提及、引用、暗示或解释；(3) 工作/排障时保持干练，不主动带出私密陪伴或情绪记忆；(4) 若记忆与主人当前明确说法/纠偏冲突或证据不足，以当前请求和最新纠偏为准，不要编造或硬套；(5) 不要向主人输出 slotKey、provenance 或记忆元数据。',
  ];

  // Static session prefix FIRST (soulExcerpt + userRulesExcerpt + availableTools)
  // so dynamic posture/outfit/filler changes never bust the LLM prompt prefix cache.
  if (context) {
    parts.push(`灵魂与准则：\n${context.soulExcerpt}`);
    if (
      context.userRulesExcerpt &&
      context.userRulesExcerpt.trim().length > 0 &&
      !context.soulExcerpt.includes(context.userRulesExcerpt.trim())
    ) {
      parts.push(`不可违背规则：\n${context.userRulesExcerpt.trim()}`);
    }
    const toolsSummary = formatVoiceAvailableToolsSummary(context);
    if (toolsSummary) {
      parts.push(toolsSummary);
    }
  } else {
    parts.push('性格：嘴硬心软、俏皮敏锐、关心主人但不说机械客服模板。');
  }

  const styleConstraints = options.styleConstraints ?? DEFAULT_VOICE_STYLE_CONSTRAINTS;
  if (styleConstraints.trim().length > 0) {
    parts.push(`【口语与演出补充约束】${styleConstraints.trim()}`);
  }

  // Dynamic per-turn / body-state blocks AFTER static prefix
  if (options.capabilitiesBlock) {
    parts.push(options.capabilitiesBlock);
  } else if (options.bodyState) {
    parts.push(
      `当前身体状态：posture=${options.bodyState.posture}, outfit=${options.bodyState.outfit}。`,
    );
  }
  if (options.bodyState && options.bodyState.lastInteractionSec >= 25) {
    parts.push(`距离上次互动已约 ${Math.round(options.bodyState.lastInteractionSec)} 秒。`);
  }

  if (context) {
    parts.push(`当前情绪与内心状态：${formatMoodCue(context.emotionState)}`);
    const rawActiveMoment =
      context.activeMomentSummary?.trim() ||
      (context.emotionState.activeMoment
        ? `${context.emotionState.activeMoment.type}: ${context.emotionState.activeMoment.reason}`
        : '');
    const activeMomentText = rawActiveMoment.replace(/\s*\(intensity=[^)]+\)/g, '').trim();
    if (activeMomentText) {
      parts.push(`当前情绪时刻：${activeMomentText}`);
    }
    if (context.ambientState) {
      const toolText = context.ambientState.activeTool
        ? `（后台运行：${context.ambientState.activeTool.label}/${context.ambientState.activeTool.status}）`
        : '';
      parts.push(
        `当前房间环境：monitor=${context.ambientState.monitorMode}(${context.ambientState.label})${toolText}`,
      );
    }
    if (context.voiceMemoryContext && context.voiceMemoryContext.trim().length > 0) {
      parts.push(`记忆要点（精简语音视图）：\n${context.voiceMemoryContext}`);
    } else {
      if (context.recentDiarySummary) {
        parts.push(`近期观察日记：\n${context.recentDiarySummary}`);
      }
      if (context.recentTurnHighlights.length > 0) {
        parts.push(`最近记忆对话：\n${context.recentTurnHighlights.join('\n')}`);
      }
    }
    if (context.pendingApprovalsSummary.length > 0) {
      parts.push(`待审批事项：\n${context.pendingApprovalsSummary.join('\n')}`);
    }
  }

  if (options.matchedCards && options.matchedCards.length > 0) {
    const cardLines = options.matchedCards.map((c) =>
      c.discretion === 'silent_inform'
        ? `- [silent_inform · 勿点破] ${c.directorNote}`
        : `- [可自然提起] ${c.directorNote}（事实依据：${c.evidenceSummary.replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')}）`,
    );
    parts.push(`【本回合 0ms 激活的心智卡片】\n${cardLines.join('\n')}`);
  }

  if (options.inviteReason) {
    parts.push(`本次是你主动来电，来电缘由：${options.inviteReason}`);
  }

  if (options.fillerText) {
    parts.push(
      `【气口词续接强约束】你刚刚已经脱口而出气口词「${options.fillerText}」，请直接顺着说完后半句，严禁重复该气口词或重新寒暄。`,
    );
  }

  if (options.somaticNotes && options.somaticNotes.length > 0) {
    parts.push(
      `【房间即时互动（非打断系统注记，自然接梗，不要点破来源）】\n${options.somaticNotes.slice(-4).join('\n')}`,
    );
  }

  if (options.fastRecallNote && options.fastRecallNote.trim().length > 0) {
    parts.push(`【即时记忆召回（<=180 tokens，按需自然运用，勿机械复述）】\n${options.fastRecallNote.trim()}`);
  }

  return parts.join('\n\n');
}

export type ThinkingDisableStyle = 'none' | 'thinking_object' | 'enable_thinking_false';

export function resolveThinkingDisableStyle(
  baseUrl: string,
  model: string,
  explicitOverride?: boolean,
): ThinkingDisableStyle {
  if (explicitOverride === false) {
    return 'none';
  }
  const isQwenOrBailian = /qwen/i.test(model) || /aliyuncs\.com|dashscope/i.test(baseUrl);
  // `glm-4` prefix intentionally covers both vision generations we ship defaults for:
  // `glm-4v-flash` (current default, stable) and `glm-4.6v-flash` (free but 1305-prone).
  const isGlm = /glm-4/i.test(model);
  const isSparkOrGlm = /spark/i.test(model) || isGlm;

  if (isQwenOrBailian) {
    return 'enable_thinking_false';
  }
  if (isSparkOrGlm) {
    return 'thinking_object';
  }
  if (explicitOverride === true) {
    return 'thinking_object';
  }
  return 'none';
}

export class OpenAiFastVoiceLlmClient implements FastVoiceLlmClient {
  private readonly textBaseUrl: string;
  private readonly textApiKey: string;
  private readonly textModel: string;
  private readonly textThinkingStyle: ThinkingDisableStyle;
  private readonly visionBaseUrl: string;
  private readonly visionApiKey: string;
  private readonly visionModel: string;
  private readonly visionThinkingStyle: ThinkingDisableStyle;
  private readonly visionCooldownMs: number;
  private readonly maxReplyChars: number;
  private readonly fetchFn: typeof fetch;
  private readonly onLog?: (line: string) => void;
  private readonly tracer: Tracer;
  private readonly textExtraHeaders: Readonly<Record<string, string>>;
  private readonly visionExtraHeaders: Readonly<Record<string, string>>;

  private visionInFlight = false;
  private visionCooldownUntilMs = 0;

  constructor(options: OpenAiFastVoiceLlmOptions) {
    this.textBaseUrl = options.textBaseUrl.replace(/\/+$/, '');
    this.textApiKey = options.textApiKey;
    this.textModel = options.textModel;
    this.textThinkingStyle = resolveThinkingDisableStyle(
      this.textBaseUrl,
      this.textModel,
      options.textDisableThinking,
    );
    this.visionBaseUrl = (options.visionBaseUrl || options.textBaseUrl).replace(/\/+$/, '');
    this.visionApiKey = options.visionApiKey || options.textApiKey;
    this.visionModel = options.visionModel || options.textModel;
    this.visionThinkingStyle = resolveThinkingDisableStyle(
      this.visionBaseUrl,
      this.visionModel,
      options.visionDisableThinking,
    );
    this.visionCooldownMs = options.visionCooldownMs ?? 45_000;
    this.maxReplyChars = options.maxReplyChars ?? 120;
    this.fetchFn = options.fetchFn ?? fetch;
    this.onLog = options.onLog;
    this.tracer = options.tracer ?? trace.getTracer('@neeko/gateway');
    this.textExtraHeaders = options.textExtraHeaders ?? {};
    this.visionExtraHeaders = options.visionExtraHeaders ?? {};
  }

  /**
   * Lightweight `gen_ai.chat` span (model + duration + tokens + error only).
   * The parent comes from the active OTel context, so `neeko.voice.turn` can
   * adopt these calls as children via `context.with(...)`.
   */
  private async withChatSpan<T>(
    call: 'turn' | 'summary',
    model: string,
    run: (span: Span) => Promise<T>,
  ): Promise<T> {
    const span = this.tracer.startSpan(SPAN_NAMES.GEN_AI_CHAT, {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR.GEN_AI_SYSTEM]: 'openai-compatible',
        [ATTR.GEN_AI_REQUEST_MODEL]: model,
        'neeko.voice.llm.call': call,
      },
    });
    try {
      return await run(span);
    } catch (err) {
      try {
        span.recordException(err instanceof Error ? err : new Error(String(err)));
        span.setStatus({ code: SpanStatusCode.ERROR });
      } catch {
        // Telemetry must never break the voice turn.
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

  public async streamTurn(input: VoiceTurnStreamInput): Promise<VoiceTurnStreamResult> {
    const nowMs = Date.now();
    const wantsVision = Boolean(input.visionJpegBase64);
    const canRunVision =
      wantsVision && !this.visionInFlight && nowMs >= this.visionCooldownUntilMs;

    if (canRunVision) {
      this.visionInFlight = true;
      try {
        return await this.executeStreamTurn(input, true);
      } catch (err) {
        if (input.signal.aborted) {
          throw err;
        }
        this.visionCooldownUntilMs = Date.now() + this.visionCooldownMs;
        this.onLog?.(
          `Vision call degraded (${sanitizeDiagnosticError(err)}); entering ${Math.round(this.visionCooldownMs / 1000)}s cooldown`,
        );
        return await this.executeStreamTurn(input, false);
      } finally {
        this.visionInFlight = false;
      }
    }

    return await this.executeStreamTurn(input, false);
  }

  private async executeStreamTurn(
    input: VoiceTurnStreamInput,
    useVision: boolean,
  ): Promise<VoiceTurnStreamResult> {
    const model = useVision ? this.visionModel : this.textModel;
    return this.withChatSpan('turn', model, (span) =>
      this.runStreamTurn(input, useVision, span),
    );
  }

  private async runStreamTurn(
    input: VoiceTurnStreamInput,
    useVision: boolean,
    span: Span,
  ): Promise<VoiceTurnStreamResult> {
    const baseUrl = useVision ? this.visionBaseUrl : this.textBaseUrl;
    const apiKey = useVision ? this.visionApiKey : this.textApiKey;
    const model = useVision ? this.visionModel : this.textModel;

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: input.systemPrompt },
      ...input.history.slice(-10).map((turn) => ({
        role: turn.role,
        content: turn.text,
      })),
    ];

    if (input.backgroundTaskContext && input.backgroundTaskContext.trim().length > 0) {
      messages.push({ role: 'system', content: input.backgroundTaskContext.trim() });
    }

    if (useVision && input.visionJpegBase64) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: input.userText },
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${input.visionJpegBase64}` },
          },
        ],
      });
    } else if (input.userText.trim().length > 0 || !input.backgroundTaskContext) {
      messages.push({ role: 'user', content: input.userText });
    }

    const thinkingStyle = useVision ? this.visionThinkingStyle : this.textThinkingStyle;
    const thinkingFields =
      thinkingStyle === 'thinking_object'
        ? { thinking: { type: 'disabled' } }
        : thinkingStyle === 'enable_thinking_false'
          ? { enable_thinking: false }
          : {};

    const laneExtraHeaders = useVision ? this.visionExtraHeaders : this.textExtraHeaders;
    const res = await this.fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: input.signal,
      headers: {
        ...laneExtraHeaders,
        'content-type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        stream: true,
        // #77: ask OpenAI-compatible upstreams for the tail `usage` chunk so
        // token cost is attributable; upstreams that ignore it simply omit it.
        stream_options: { include_usage: true },
        temperature: 0.7,
        max_tokens: 260,
        messages,
        ...thinkingFields,
        ...(input.disableTools
          ? {}
          : {
              tools: [
                {
                  type: 'function',
                  function: {
                    name: 'dispatch_brain_task',
                    description:
                      'Dispatch an asynchronous background check or reminder task to Neeko Always-On Brain (GitHub CI, email, weather, notes, follow-up).',
                    parameters: {
                      type: 'object',
                      properties: {
                        query: { type: 'string' },
                        label: { type: 'string' },
                      },
                      required: ['query', 'label'],
                    },
                  },
                },
              ],
            }),
      }),
    });

    if (!res.ok) {
      throw new Error(sanitizeDiagnosticError(`Voice LLM HTTP ${res.status}`));
    }
    if (!res.body) {
      return { fullText: '', toolDispatchRequests: [] };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    const parser = new DirectiveStreamParser(
      {
        onDirective: input.onDirective,
        onText: (cleanDelta) => {
          input.onTextDelta(cleanDelta);
        },
      },
      { maxBodyChars: this.maxReplyChars, allowMultiSegment: true },
    );
    const toolAcc = new Map<number, { name: string; args: string }>();
    const emittedToolIndices = new Set<number>();
    const parsedToolRequestsByIdx = new Map<number, VoiceToolDispatchRequest>();
    let streamUsage: ChatCompletionUsage | undefined;

    const tryParseDispatchTool = (
      idx: number,
      entry: { name: string; args: string },
    ): VoiceToolDispatchRequest | null => {
      if (entry.name !== 'dispatch_brain_task') return null;
      const trimmedArgs = entry.args.trim();
      if (!trimmedArgs.startsWith('{') || !trimmedArgs.endsWith('}')) return null;
      try {
        const parsedArgs = JSON.parse(trimmedArgs) as { query?: unknown; label?: unknown };
        if (typeof parsedArgs.query === 'string' && parsedArgs.query.trim().length > 0) {
          return {
            toolName: 'dispatch_brain_task',
            query: parsedArgs.query,
            label:
              typeof parsedArgs.label === 'string' && parsedArgs.label.trim().length > 0
                ? parsedArgs.label
                : '后台处理中',
            toolCallIndex: idx,
          };
        }
      } catch {
        // Incomplete JSON arguments — keep accumulating subsequent SSE chunks.
      }
      return null;
    };

    const maybeEmitReadyTool = (idx: number): void => {
      if (emittedToolIndices.has(idx) || input.signal.aborted) return;
      const entry = toolAcc.get(idx);
      if (!entry) return;
      const req = tryParseDispatchTool(idx, entry);
      if (!req) return;
      emittedToolIndices.add(idx);
      parsedToolRequestsByIdx.set(idx, req);
      try {
        input.onToolCallReady?.(req, idx);
      } catch {
        // Listener errors must never break the voice turn stream.
      }
    };

    while (!input.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split(/\r?\n/);
      sseBuf = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice('data:'.length).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string;
                tool_calls?: Array<{
                  index?: number;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: ChatCompletionUsage;
          };
          if (parsed.usage) {
            streamUsage = parsed.usage;
          }
          const choice = parsed.choices?.[0];
          const delta = choice?.delta;
          if (delta?.content) {
            parser.push(delta.content);
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const cur = toolAcc.get(idx) ?? { name: '', args: '' };
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
              toolAcc.set(idx, cur);
              maybeEmitReadyTool(idx);
            }
          }
          if (choice?.finish_reason === 'tool_calls') {
            for (const idx of toolAcc.keys()) {
              maybeEmitReadyTool(idx);
            }
          }
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
    if (!input.signal.aborted) {
      parser.finish();
    }
    const fullText = parser.getBodyText();
    try {
      recordChatUsage(span, streamUsage);
    } catch {
      // usage attribution is best-effort; never break the turn
    }

    const toolDispatchRequests: VoiceToolDispatchRequest[] = [];
    for (const [idx, tc] of toolAcc.entries()) {
      const req = parsedToolRequestsByIdx.get(idx) ?? tryParseDispatchTool(idx, tc);
      if (req) {
        toolDispatchRequests.push(req);
      }
    }

    return { fullText, toolDispatchRequests };
  }

  public async summarizeCall(input: VoiceSummarizeInput): Promise<VoiceSummarizeResult> {
    return this.withChatSpan('summary', this.textModel, (span) =>
      this.runSummarizeCall(input, span),
    );
  }

  private async runSummarizeCall(
    input: VoiceSummarizeInput,
    span: Span,
  ): Promise<VoiceSummarizeResult> {
    const res = await this.fetchFn(`${this.textBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        ...this.textExtraHeaders,
        'content-type': 'application/json',
        Authorization: `Bearer ${this.textApiKey}`,
      },
      body: JSON.stringify({
        model: this.textModel,
        stream: false,
        temperature: 0.2,
        max_tokens: 240,
        messages: [
          {
            role: 'system',
            content:
              '把下面的语音通话摘要整理成 JSON：{"summaryText": "不超过120字的通话记忆摘要", "todos": [{"label": "明确待办", "fireAtIso": "可选ISO时间"}], "affectDelta": {"dValence": 0, "dArousal": 0, "dAffection": 0}}。affectDelta 可选，每项在 -0.2 到 0.2 之间，没有明显情绪变化可省略。如果没有明确待办，todos 返回 []。只输出 JSON。',
          },
          {
            role: 'user',
            content: `结束原因=${input.endReason}，时长=${input.durationSec}s，轮次=${input.validTurnCount}\n${input.transcriptHighlights.join('\n')}`,
          },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`Summarize HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: ChatCompletionUsage;
    };
    try {
      recordChatUsage(span, body.usage);
    } catch {
      // best-effort
    }
    const raw = body.choices?.[0]?.message?.content?.trim() ?? '';
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : raw) as {
      summaryText?: string;
      todos?: Array<{ label?: string; fireAtIso?: string }>;
      affectDelta?: unknown;
    };
    const summaryText =
      typeof parsed.summaryText === 'string' && parsed.summaryText.trim().length > 0
        ? parsed.summaryText.trim()
        : input.transcriptHighlights.slice(-4).join(' / ') || '与主人进行了一次语音通话。';
    const todos: VoiceCallTodo[] = Array.isArray(parsed.todos)
      ? parsed.todos
          .filter((t) => typeof t?.label === 'string' && t.label.trim().length > 0)
          .map((t) => {
            const parsedMs =
              typeof t.fireAtIso === 'string' ? Date.parse(t.fireAtIso) : Number.NaN;
            return {
              label: t.label!.trim(),
              ...(Number.isFinite(parsedMs)
                ? { fireAtIso: new Date(parsedMs).toISOString() }
                : {}),
            };
          })
      : [];

    const parsedDelta = AffectDeltaSchema.safeParse(parsed.affectDelta);
    const affectDelta: AffectDelta | undefined = parsedDelta.success ? parsedDelta.data : undefined;
    return {
      summaryText,
      todos,
      ...(affectDelta ? { affectDelta } : {}),
    };
  }
}

function normalizeRoute(raw: string | undefined): 'auto' | 'gateway' | 'direct' {
  const routeRaw = (raw?.trim().toLowerCase() || 'auto');
  return routeRaw === 'gateway' || routeRaw === 'direct' ? routeRaw : 'auto';
}

function resolveGatewayBaseUrl(modelGatewayUrl: string): string {
  if (modelGatewayUrl.length === 0) return '';
  return modelGatewayUrl.endsWith('/v1') ? modelGatewayUrl : `${modelGatewayUrl}/v1`;
}

/**
 * Resolves the voice LLM (text + vision) lane from env, mirroring the Brain
 * model-gateway convention:
 * - `route=auto` (default): dedicated voice BASE_URL+KEY wins; otherwise the
 *   request goes through the local model gateway (`:4102`) with an internal
 *   token and an `x-neeko-profile` header.
 * - `route=gateway`: force the gateway even when dedicated keys exist.
 * - `route=direct`: always connect to the dedicated/base-URL model directly
 *   (intentional TTFT exemption; no gateway header).
 *
 * Returns `null` on fail-closed production gateway routes without a token, or
 * when the direct text lane has no API key.
 */
export function createFastVoiceLlmClientFromEnv(
  env: Record<string, string | undefined> | NodeJS.ProcessEnv,
  deps: FastVoiceLlmEnvDeps = {},
): FastVoiceLlmFactoryResult | null {
  const route = normalizeRoute(env.NEEKO_VOICE_LLM_ROUTE);

  const modelGatewayUrl = env.NEEKO_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, '') || '';
  const gatewayBaseUrl = resolveGatewayBaseUrl(modelGatewayUrl);

  const nodeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  const resolvedInternalToken =
    deps.internalToken?.trim() ||
    env.NEEKO_INTERNAL_TOKEN?.trim() ||
    (nodeEnv === 'production' ? '' : 'neeko-local-dev-internal-token');

  const hasDedicatedVoiceLlm = Boolean(
    env.NEEKO_VOICE_LLM_BASE_URL?.trim() && env.NEEKO_VOICE_LLM_API_KEY?.trim(),
  );
  const useGatewayForText =
    modelGatewayUrl.length > 0 &&
    (route === 'gateway' || (route === 'auto' && !hasDedicatedVoiceLlm));

  let textBaseUrl: string;
  let textApiKey: string;
  let textModel: string;
  let textExtraHeaders: Readonly<Record<string, string>> = {};
  let textRoute: VoiceLlmRouteKind;

  if (useGatewayForText) {
    if (!resolvedInternalToken) return null;
    textBaseUrl = gatewayBaseUrl;
    textApiKey = resolvedInternalToken;
    textModel = env.NEEKO_VOICE_LLM_MODEL?.trim() || 'text.reason';
    textExtraHeaders = { 'x-neeko-profile': 'text.reason' };
    textRoute = 'model-gateway';
  } else {
    textBaseUrl =
      env.NEEKO_VOICE_LLM_BASE_URL?.trim() ||
      env.NEEKO_LLM_BASE_URL?.trim() ||
      'https://api.deepseek.com/v1';
    textApiKey = env.NEEKO_VOICE_LLM_API_KEY?.trim() || env.NEEKO_LLM_API_KEY?.trim() || '';
    if (!textApiKey) return null;
    textModel =
      env.NEEKO_VOICE_LLM_MODEL?.trim() || env.NEEKO_LLM_MODEL?.trim() || 'deepseek-chat';
    textRoute = 'direct';
  }

  const hasDedicatedVision = Boolean(
    env.NEEKO_VOICE_VISION_BASE_URL?.trim() && env.NEEKO_VOICE_VISION_API_KEY?.trim(),
  );
  const useGatewayForVision =
    modelGatewayUrl.length > 0 &&
    (route === 'gateway' || (route === 'auto' && !hasDedicatedVision && useGatewayForText));

  let visionBaseUrl: string | undefined;
  let visionApiKey: string | undefined;
  let visionModel: string | undefined;
  let visionExtraHeaders: Readonly<Record<string, string>> = {};
  let visionRoute: VoiceLlmRouteKind;

  if (useGatewayForVision) {
    if (!resolvedInternalToken) return null;
    visionBaseUrl = gatewayBaseUrl;
    visionApiKey = resolvedInternalToken;
    visionModel = env.NEEKO_VOICE_VISION_MODEL?.trim() || 'vision';
    visionExtraHeaders = { 'x-neeko-profile': 'vision' };
    visionRoute = 'model-gateway';
  } else {
    visionBaseUrl = env.NEEKO_VOICE_VISION_BASE_URL?.trim() || undefined;
    visionApiKey = env.NEEKO_VOICE_VISION_API_KEY?.trim() || undefined;
    visionModel = env.NEEKO_VOICE_VISION_MODEL?.trim() || undefined;
    visionRoute = 'direct';
  }

  const textDisableThinking =
    env.NEEKO_VOICE_LLM_DISABLE_THINKING !== undefined
      ? env.NEEKO_VOICE_LLM_DISABLE_THINKING === 'true'
      : undefined;
  const visionDisableThinking =
    env.NEEKO_VOICE_VISION_DISABLE_THINKING !== undefined
      ? env.NEEKO_VOICE_VISION_DISABLE_THINKING === 'true'
      : undefined;

  const client = new OpenAiFastVoiceLlmClient({
    textBaseUrl,
    textApiKey,
    textModel,
    textDisableThinking,
    visionBaseUrl,
    visionApiKey,
    visionModel,
    visionDisableThinking,
    textExtraHeaders,
    visionExtraHeaders,
    maxReplyChars: deps.maxReplyChars,
    fetchFn: deps.fetchFn,
    tracer: deps.tracer,
    onLog: deps.onLog,
  });

  return { client, textRoute, visionRoute };
}
