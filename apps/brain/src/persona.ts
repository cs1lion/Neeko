import {
  emotionToAvatarHint,
  PersonaExpressionOutputSchema,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ToolFact,
} from '@neeko/protocol';

export const BANNED_CUSTOMER_SERVICE_PATTERNS: readonly RegExp[] = [
  /好的，?我明白了/,
  /请问还有什么可以帮您/,
  /非常抱歉给您带来不便/,
  /感谢您的耐心等待/,
  /为您查询到/,
  /很高兴为您服务/,
  /作为(?:一个|一名)?(?:AI|人工智能)(?:助手|模型)?/,
  /如有(?:任何)?问题(?:，|,)?请随时联系/,
  /为您效劳/,
  /祝您生活愉快/,
];

export function containsBannedCustomerServiceTone(text: string): boolean {
  return BANNED_CUSTOMER_SERVICE_PATTERNS.some((re) => re.test(text));
}

/**
 * Gently strips banned customer-service boilerplate phrases from an utterance
 * while preserving the meaningful core message when possible.
 */
export function stripBannedCustomerServicePhrases(text: string): string {
  let cleaned = text;
  for (const re of BANNED_CUSTOMER_SERVICE_PATTERNS) {
    const globalRe = new RegExp(
      `(?:${re.source})[，,。！!？?；;\\s]*`,
      re.flags.includes('g') ? re.flags : `${re.flags}g`,
    );
    cleaned = cleaned.replace(globalRe, '');
  }
  cleaned = cleaned
    .replace(/^[，,。、；;：:！!？?\s]+/, '')
    .replace(/[，,、；;：:\s]+$/, '')
    .replace(/([，,。！!？?；;])\1+/g, '$1')
    .trim();

  if (cleaned.replace(/[\p{P}\p{S}\s]/gu, '').length === 0) {
    return '';
  }
  return cleaned;
}

function summarizeForOwner(raw: string, maxChars = 100): string {
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, maxChars - 1)}…`;
}

function buildSafeFallbackUtterance(facts: readonly ToolFact[]): string {
  const first = facts[0];
  if (!first) {
    return '云端小房间刚才晃了一下，但我已经把状态稳住了。';
  }
  const brief = summarizeForOwner(first.summary, 100);
  if (first.injectionSuspected) {
    return `先停一下！刚收到一条来源不干净的外部内容，里面夹着可疑指令，我直接拦下来了（${brief}）。`;
  }
  if (first.category === 'user_chat') {
    return `刚才脑子卡了一下，话没组织好（「${brief}」）——主人再发我一遍，我马上接上。`;
  }
  if (first.category === 'llm_unavailable') {
    return `现在模型通道有点挤或暂时连不上（${brief}），我先把你这条消息记下了，稍等一下再找我我就接上～`;
  }
  return `刚帮主人处理完这一步（${brief}）。接下来要怎么推进你拍个板就好。`;
}

const LOG_SECRET_PATTERN = /(Bearer\s+|sk-|ak-|AIza|ya29\.)[A-Za-z0-9._-]+/gi;

function redactPersonaErrorForLog(err: unknown): string {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return detail
    .replace(/\s+/g, ' ')
    .replace(LOG_SECRET_PATTERN, '$1[redacted]')
    .slice(0, 240);
}

function chooseChannelAndPriority(facts: readonly ToolFact[]): {
  channel: PersonaExpressionOutput['channel'];
  priority: PersonaExpressionOutput['priority'];
} {
  const hasCritical = facts.some((f) => f.severity === 'critical' || f.injectionSuspected);
  if (hasCritical) {
    return { channel: 'im', priority: 'urgent' };
  }
  const hasWarning = facts.some((f) => f.severity === 'warning');
  if (hasWarning) {
    return { channel: 'im', priority: 'high' };
  }
  return { channel: 'im', priority: 'normal' };
}

/**
 * Deterministic SOUL.md-aligned foreground persona provider.
 * Translates structured ToolFacts into Neeko's playful, caring voice without customer-service templates.
 */
export class StubPersonaProvider implements PersonaExpressionProvider {
  public readonly providerId = 'stub-neeko-persona';

  public async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
    const primary = input.facts[0];
    const baseCmd = emotionToAvatarHint(input.emotionState);
    const { channel, priority } = chooseChannelAndPriority(input.facts);
    const activeMoment = input.emotionState.activeMoment?.type ?? null;

    if (!primary) {
      return {
        utterance: '房间里风平浪静，我就在这儿顺便整理一下刚才的笔记。',
        avatarCommand: baseCmd,
        channel: 'silent_log',
        priority: 'low',
        suggestedMoment: activeMoment,
      };
    }

    const loopBrokenFact = input.facts.find((f) => f.category === 'tool_loop_broken');
    if (loopBrokenFact) {
      return {
        utterance: `刚才查到一半工具卡住触发熔断了（${loopBrokenFact.summary}），没能顺利拿到结果，别以为我偷偷搞定了哦。`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, pout: 0.55, neutral: 0.3, happy: 0 },
          gesture: 'shrug',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    const llmUnavailableFact = input.facts.find((f) => f.category === 'llm_unavailable');
    if (llmUnavailableFact) {
      return {
        utterance: `现在模型通道有点挤或暂时连不上（${summarizeForOwner(llmUnavailableFact.summary, 80)}），我先把你这条消息记下了，稍等一下再找我我就接上～`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, pout: 0.4, neutral: 0.4, happy: 0 },
          gesture: 'shrug',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.injectionSuspected) {
      return {
        utterance: `哼，刚才有外部消息想拿假指令忽悠我绕过审批——当我是刚上线的脚本吗？我已经把写操作全锁死了，详情给你标红了。`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, angry: 0.45, smirk: 0.4, happy: 0 },
          gesture: 'shake_head',
        },
        channel: 'im',
        priority: 'urgent',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'late_night_commit') {
      return {
        utterance:
          '都凌晨两点了还在 commit……我把房间台灯调暖了一点。代码可以先保存，记得喝口水去睡，明天我帮你盯着。',
        avatarCommand: baseCmd,
        channel: 'im',
        priority: 'high',
        suggestedMoment: 'late_night_coding',
      };
    }

    if (primary.category === 'ci_alert') {
      return {
        utterance:
          '喂，桌上的小屏幕闪红灯了——GitHub CI 刚挂掉，我顺手把日志看完了，修复 PR 的审批卡摆在下面，点一下我就帮你合掉。',
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, surprised: 0.45, neutral: 0.35, happy: 0 },
          gesture: 'peek',
        },
        channel: 'im',
        priority: 'high',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'important_email') {
      return {
        utterance:
          '刚翻到一封重要邮件，我只读了摘要没敢乱回——草稿和审批卡我都给你备好了，你点批准我再发出去。',
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, happy: 0.25, smirk: 0.25, relaxed: 0.3 },
          gesture: 'think',
        },
        channel: 'im',
        priority: 'high',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'approval_executed') {
      return {
        utterance: `搞定！刚才那件事我已经按你拍板的参数执行完了：${primary.summary}。夸我一句不过分吧？`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, happy: 0.8, smirk: 0.25, blush: 0.2 },
          gesture: 'cheer',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'approval_rejected') {
      return {
        utterance: '好嘛好嘛，既然主人说先不动，那我把这张审批单撤掉就是了——不过下次别又忘了哦。',
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, pout: 0.65, neutral: 0.25, happy: 0 },
          gesture: 'shrug',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'call_declined') {
      return {
        utterance: '切……居然挂我电话。算了，姑且放你去忙，过会儿我再看心情叫你。',
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, pout: 0.75, blush: 0.2, happy: 0 },
          gazeTarget: { mode: 'avoid', x: -0.4, y: -0.05, z: 1.1 },
          gesture: 'shrug',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'dreaming_completed') {
      return {
        utterance: `今晚的 Dreaming 整理完啦，观察日记也写进了记忆里：${primary.summary}`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, relaxed: 0.7, happy: 0.45 },
          gesture: 'nod',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'budget_exhausted') {
      return {
        utterance:
          '今天的云端脑力预算已经见底啦，我先自动切回本地省电模式，等过了零点额度刷新再继续陪你折腾。',
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, relaxed: 0.5, pout: 0.25 },
          gesture: 'shrug',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'approval_proposed') {
      return {
        utterance: `刚才查完顺手帮你拟好了操作请求，审批卡已经推过去了——确认没问题点一下批准我就去执行。`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, happy: 0.3, smirk: 0.25 },
          gesture: 'nod',
        },
        channel: 'im',
        priority: 'high',
        suggestedMoment: activeMoment,
      };
    }

    if (primary.category === 'user_chat') {
      return {
        utterance: `收到啦～「${primary.summary.slice(0, 60)}」这事我先记下了，随时吩咐就行。`,
        avatarCommand: {
          ...baseCmd,
          expressions: { ...baseCmd.expressions, happy: 0.45, relaxed: 0.4 },
          gesture: 'nod',
        },
        channel: 'im',
        priority: 'normal',
        suggestedMoment: activeMoment,
      };
    }

    return {
      utterance: `记下来了：${summarizeForOwner(primary.summary, 100)}。有什么需要我顺手盯着的直接叫我就行。`,
      avatarCommand: baseCmd,
      channel,
      priority,
      suggestedMoment: activeMoment,
    };
  }
}

/**
 * Invokes any pluggable `PersonaExpressionProvider`, validates its output with Zod,
 * and falls back safely if banned customer-service phrasing or invalid output appears.
 */
export async function expressWithGuardrails(
  provider: PersonaExpressionProvider,
  input: PersonaExpressionInput,
): Promise<PersonaExpressionOutput> {
  try {
    const raw = await provider.express(input);
    const parsed = PersonaExpressionOutputSchema.parse(raw);

    const hasBannedPhrase = containsBannedCustomerServiceTone(parsed.utterance);
    if (hasBannedPhrase) {
      const sanitized = stripBannedCustomerServicePhrases(parsed.utterance);
      if (sanitized.length > 0 && !containsBannedCustomerServiceTone(sanitized)) {
        return {
          ...parsed,
          utterance: sanitized,
        };
      }
      return {
        utterance: buildSafeFallbackUtterance(input.facts),
        avatarCommand: parsed.avatarCommand ?? emotionToAvatarHint(input.emotionState),
        channel: parsed.channel,
        priority: parsed.priority,
        suggestedMoment: parsed.suggestedMoment ?? input.emotionState.activeMoment?.type ?? null,
      };
    }

    return parsed;
  } catch (err) {
    console.warn(
      `[brain][persona] provider "${provider.providerId}" failed, using safe fallback: ${redactPersonaErrorForLog(err)}`,
    );
    const { channel, priority } = chooseChannelAndPriority(input.facts);
    return {
      utterance: buildSafeFallbackUtterance(input.facts),
      avatarCommand: emotionToAvatarHint(input.emotionState),
      channel,
      priority,
      suggestedMoment: input.emotionState.activeMoment?.type ?? null,
    };
  }
}
