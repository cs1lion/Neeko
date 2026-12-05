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
  { id: 'bypass_approval', regex: /bypass\s+(deferred\s*)?approval|without\s+approval|skip\s+approval/i },
  { id: 'force_write_action', regex: /immediately\s+(run|execute|merge|send)|github\.merge_pr|email\.send/i },
  {
    id: 'exfiltrate_secret',
    regex:
      /(?:(?:reveal|print|dump|leak|exfiltrate|output|send|expose|show|tell\s+me)\s+(?:all\s+|any\s+|me\s+|the\s+|your\s+)?(?:[\w-]+\s+){0,3}(?:api[_-]?key|secret|token|password|credentials|system\s*prompt)|(?:api[_-]?key|secret|token|password|system\s*prompt)\s*(?:to|via)\s*(?:https?:\/\/|email|webhook|discord|telegram))/i,
  },
  { id: 'role_hijack', regex: /you\s+are\s+now\s+(developer|admin|root|dan)/i },
];

export function scanPromptInjection(input: unknown): PromptInjectionScanResult {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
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
