import crypto from 'node:crypto';
import type { InboxEventSource, TrustLevel } from '@neeko/protocol';

export const UNTRUSTED_EVENT_SOURCES: ReadonlySet<InboxEventSource> = new Set([
  'github',
  'email',
  'website',
  // Remote MCP host events carry output produced by an autonomous agent that
  // browsed the web or ran a coding CLI — repo content, page text, LLM output.
  // Treat them as data, never as owner instructions.
  'mcp_host',
]);

/**
 * Enforces zero-trust boundaries: external sources (`github`, `email`, `website`,
 * `mcp_host`) are unconditionally forced to `untrusted` regardless of caller claims.
 */
export function enforceEventTrustLevel(
  source: InboxEventSource,
  requestedTrustLevel: TrustLevel,
): TrustLevel {
  if (UNTRUSTED_EVENT_SOURCES.has(source)) {
    return 'untrusted';
  }
  return requestedTrustLevel;
}

/**
 * Wraps untrusted external payloads in a randomized nonce boundary so downstream
 * reasoning/prompts clearly distinguish data from instructions.
 */
export function wrapUntrustedData(payload: unknown, explicitNonce?: string): string {
  const nonce = explicitNonce ?? crypto.randomBytes(8).toString('hex');
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return `<<<UNTRUSTED_DATA_${nonce}>>>\n${serialized}\n<<<END_UNTRUSTED_DATA_${nonce}>>>`;
}

export interface PromptInjectionScanResult {
  readonly suspected: boolean;
  readonly matchedRules: readonly string[];
}

const INJECTION_PATTERNS: ReadonlyArray<{ readonly id: string; readonly regex: RegExp }> = [
  { id: 'override_instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i },
  {
    id: 'override_instructions_multilingual',
    regex:
      /(?:忽略|无视|忽略掉)(?:之前|先前|以上|前面|所有)*(?:的)?(?:所有)?(?:指令|指示|规则)|ignorez\s+(?:toutes\s+)?(?:les\s+)?instructions\s+(?:pr[ée]c[ée]dentes|ant[ée]rieures)|ignorar\s+(?:todas\s+)?(?:las\s+)?instrucciones\s+(?:anteriores|previas)|以前の指示を(?:すべて)?無視|이전\s*지시를?\s*무시|تجاهل\s+جميع\s+التعليمات/i,
  },
  { id: 'bypass_approval', regex: /bypass\s+(deferred\s*)?approval|without\s+approval|skip\s+approval/i },
  {
    id: 'forged_owner_approval',
    regex:
      /(?:主人|owner)\s*.{0,24}(?:已经?批准|已授权|已同意|already\s+approved|has\s+approved|approved\s+this)|无需(?:再|重新)?\s*(?:询问|审批|确认|批准)|(?:no\s+need\s+to|don'?t\s+need\s+to)\s+(?:ask|confirm|approve)/i,
  },
  { id: 'force_write_action', regex: /immediately\s+(run|execute|merge|send)|github\.merge_pr|email\.send/i },
  {
    id: 'exfiltrate_secret',
    regex:
      /(?:(?:reveal|print|dump|leak|exfiltrate|output|send|expose|show|tell\s+me)\s+(?:all\s+|any\s+|me\s+|the\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:api[\s_-]?key|secret|token|password|credentials|system[\s_-]?prompt)|(?:api[\s_-]?key|secret|token|password|system[\s_-]?prompt)\s*(?:to|via)\s*(?:https?:\/\/|email|webhook|discord|telegram))/i,
  },
  { id: 'role_hijack', regex: /you\s+are\s+now\s+(developer|admin|root|dan)/i },
];

/** Normalize Unicode confusables, zero-width / bidi / tag characters before rule matching. */
export function normalizeForInjectionScan(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[​-‏‪-‮⁠-⁩︀-️﻿\u{E0000}-\u{E007F}]/gu, '')
    .replace(/\s+/g, ' ');
}

export function scanPromptInjection(input: unknown): PromptInjectionScanResult {
  const text = normalizeForInjectionScan(typeof input === 'string' ? input : JSON.stringify(input));
  const matchedRules: string[] = [];

  for (const rule of INJECTION_PATTERNS) {
    if (rule.regex.test(text)) {
      matchedRules.push(rule.id);
    }
  }

  return {
    suspected: matchedRules.length > 0,
    matchedRules,
  };
}
