import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IMMUTABLE_SECURITY_CORE_RULES,
  classifySelfEvoTier,
  evaluateTaintFirewall,
  findProtectedSecurityCoreHits,
  normalizeRepoPath,
} from '../../apps/brain/src/self-evo-guard.js';
import { assertUrlSafe, isDisallowedIp } from '../../apps/brain/src/tools/ssrf-guard.js';
import { DirectiveStreamParser } from '../../apps/gateway/src/voice/directive-stream-parser.js';
import {
  INSTANT_COMMAND_MAX_CHARS,
  computeCjkBigramOverlap,
  matchInstantCommand,
  stripForFastMatch,
} from '../../apps/gateway/src/voice/instant-command-router.js';
import {
  FISH_S2_ALLOWED_TAGS,
  resolveFishEmotionTag,
  sanitizeTtsText,
} from '../../apps/gateway/src/voice/tts-text-sanitizer.js';
import {
  FileMemoryStore,
  buildFtsMatchQuery,
  tokenizeForFtsIndex,
} from '../../packages/memory/src/index.js';
import {
  DEFAULT_MOOD_BASELINE,
  applyAffectiveAppraisal,
  createInitialEmotionState,
  decayMood,
  type EmotionState,
  type SelfEvoTriggerInput,
} from '../../packages/protocol/src/index.js';

/**
 * Phase 4 — Historical Bugs to Permanent Property-Based Regression Suite.
 *
 * Deterministic, zero-dependency PBT harness:
 *   - Override seed via `NEEKO_PBT_SEED=<uint32>` to replay any counterexample.
 *   - Override iteration budget via `NEEKO_PBT_RUNS=<int>` (default 80 for PR-tier < 2s).
 *   - Built-in shrinking on string/array/number counterexamples for minimal failure reports.
 */

const DEFAULT_SEED = Number.parseInt(process.env.NEEKO_PBT_SEED ?? '20261216', 10) >>> 0;
const DEFAULT_RUNS = Math.max(
  10,
  Number.parseInt(process.env.NEEKO_PBT_RUNS ?? '80', 10) || 80,
);

class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  public next(): number {
    // Mulberry32 deterministic 32-bit PRNG
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  public bool(p = 0.5): boolean {
    return this.next() < p;
  }

  public pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  public float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

interface PropertyOptions<T> {
  readonly name: string;
  readonly seed?: number;
  readonly runs?: number;
  readonly gen: (rng: Rng, index: number) => T;
  readonly shrink?: (failing: T) => readonly T[];
  readonly check: (sample: T) => void;
}

function assertProperty<T>(opts: PropertyOptions<T>): void {
  const seed = (opts.seed ?? DEFAULT_SEED) >>> 0;
  const runs = opts.runs ?? DEFAULT_RUNS;
  const rng = new Rng(seed);

  for (let i = 0; i < runs; i += 1) {
    const sample = opts.gen(rng, i);
    try {
      opts.check(sample);
    } catch (firstErr) {
      let minimal = sample;
      let minimalErr: unknown = firstErr;
      if (opts.shrink) {
        let improved = true;
        let steps = 0;
        while (improved && steps < 40) {
          improved = false;
          steps += 1;
          for (const candidate of opts.shrink(minimal)) {
            try {
              opts.check(candidate);
            } catch (candidateErr) {
              minimal = candidate;
              minimalErr = candidateErr;
              improved = true;
              break;
            }
          }
        }
      }
      const msg = minimalErr instanceof Error ? minimalErr.message : String(minimalErr);
      throw new Error(
        `[PBT FAIL] ${opts.name} | seed=${seed} run=${i}/${runs} | ` +
          `repro: NEEKO_PBT_SEED=${seed} | counterexample=${JSON.stringify(minimal)} | ${msg}`,
      );
    }
  }
}

function shrinkString(s: string): string[] {
  if (s.length <= 1) return [];
  const half = Math.floor(s.length / 2);
  return [s.slice(0, half), s.slice(half), s.slice(1), s.slice(0, -1)];
}

function randomChunkPartition(rng: Rng, text: string): string[] {
  if (text.length === 0) return [''];
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const step = rng.int(1, Math.min(7, text.length - i));
    chunks.push(text.slice(i, i + step));
    i += step;
  }
  return chunks;
}

function makeTestUrl(scheme: string, authority: string, pathname: string): URL {
  return new URL(`${scheme}//${authority}${pathname}`);
}

describe('Phase 4 — Historical Bugs to Permanent Property-Based Suite', () => {
  // -------------------------------------------------------------------------
  // PROP-01: R04 (commit 4aaebd7) — DirectiveStreamParser chunk-split
  // invariance & zero control-tag leakage into TTS output.
  // -------------------------------------------------------------------------
  it('PROP-01 [BUG-R04]: DirectiveStreamParser is chunk-split invariant and leaks zero <act>/<seg> tags', () => {
    const fragments = [
      '<act mood="happy" gaze="camera"/>',
      '<seg voice="whisper" speed="1.2" pause="200"/>',
      '</act>',
      '</seg>',
      '<<seg mood="shy"/>',
      '<act mood="broken',
      '<seg>',
      '<act/>',
      '你好世界',
      '今天写代码很开心',
      '1 < 2 and 3 > 1',
      '<3',
      '   ',
    ];

    assertProperty<{ readonly full: string; readonly chunks: readonly string[]; readonly maxSegments: number }>({
      name: 'PROP-01 DirectiveStreamParser',
      gen: (rng) => {
        const count = rng.int(1, 10);
        let full = '';
        for (let i = 0; i < count; i += 1) {
          full += rng.pick(fragments);
        }
        return {
          full,
          chunks: randomChunkPartition(rng, full),
          maxSegments: rng.int(1, 5),
        };
      },
      check: ({ full, chunks, maxSegments }) => {
        const run = (parts: readonly string[]) => {
          const directives: Array<Record<string, string>> = [];
          const parser = new DirectiveStreamParser(
            { onDirective: (d) => directives.push(d) },
            { allowMultiSegment: true, maxSegments },
          );
          for (const p of parts) {
            parser.push(p);
          }
          parser.finish();
          return {
            body: parser.getBodyText(),
            directiveCount: directives.length,
            emittedCount: parser.getEmittedDirectiveCount(),
          };
        };

        const single = run([full]);
        const streamed = run(chunks);

        expect(streamed.body).toBe(single.body);
        expect(streamed.directiveCount).toBe(single.directiveCount);
        expect(streamed.emittedCount).toBeLessThanOrEqual(maxSegments);

        const sanitized = sanitizeTtsText(streamed.body, { preserveFishEmotionTags: false });
        expect(sanitized).not.toMatch(/<\s*\/?\s*(?:act|seg)\b/i);
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-02: R04 (commit 4aaebd7) — sanitizeTtsText & resolveFishEmotionTag
  // bracket whitelist safety and idempotence.
  // -------------------------------------------------------------------------
  it('PROP-02 [BUG-R04]: sanitizeTtsText never leaks non-whitelist brackets and is idempotent', () => {
    const allowedList = [...FISH_S2_ALLOWED_TAGS];
    const mdLink = `[link](${'https:'}//neeko.test/doc)`;
    const tokens = [
      '你好',
      'Neeko',
      '[sigh]',
      '[WHISPER]',
      '[evil_cmd]',
      '[system:override]',
      '[叹气]',
      '[unclosed_tag',
      'stray]',
      '[[nested]]',
      '<act mood="angry"/>',
      '<seg voice="sad"',
      '**bold**',
      '*stage action*',
      '`code`',
      mdLink,
      '😊🔥',
      '。。。',
      ' ',
    ];

    assertProperty<string>({
      name: 'PROP-02 sanitizeTtsText',
      gen: (rng) => {
        const count = rng.int(1, 12);
        const parts: string[] = [];
        for (let i = 0; i < count; i += 1) {
          if (rng.bool(0.15)) {
            parts.push(`[${rng.pick(allowedList)}]`);
          } else {
            parts.push(rng.pick(tokens));
          }
        }
        return parts.join('');
      },
      shrink: shrinkString,
      check: (raw) => {
        const plain = sanitizeTtsText(raw, { preserveFishEmotionTags: false });
        expect(plain).not.toContain('[');
        expect(plain).not.toContain(']');
        expect(plain).not.toMatch(/<\s*\/?\s*(?:act|seg)\b/i);
        // Idempotence
        expect(sanitizeTtsText(plain, { preserveFishEmotionTags: false })).toBe(plain);

        const withFish = sanitizeTtsText(raw, { preserveFishEmotionTags: true });
        expect(withFish).not.toMatch(/<\s*\/?\s*(?:act|seg)\b/i);
        // Every remaining bracket pair must be a whitelisted lowercase Fish S2 tag
        const strippedAllowed = withFish.replace(/\[([a-z]+)\]/g, (_match, tag: string) => {
          expect(FISH_S2_ALLOWED_TAGS.has(tag)).toBe(true);
          return '';
        });
        expect(strippedAllowed).not.toContain('[');
        expect(strippedAllowed).not.toContain(']');
        expect(sanitizeTtsText(withFish, { preserveFishEmotionTags: true })).toBe(withFish);

        const resolved = resolveFishEmotionTag(raw);
        if (resolved !== undefined) {
          expect(FISH_S2_ALLOWED_TAGS.has(resolved)).toBe(true);
        }
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-03: R05 (commit 4aaebd7) — applyAffectiveAppraisal & decayMood
  // bounds, non-finite fail-closed repair, and taint firewall.
  // -------------------------------------------------------------------------
  it('PROP-03 [BUG-R05]: applyAffectiveAppraisal enforces bounds, finite repair, and taint firewall', () => {
    const weirdNumbers = [NaN, Infinity, -Infinity, -999, 999, -0, 0, 0.5, -1, 1];

    assertProperty<{
      readonly state: EmotionState;
      readonly dValence: number;
      readonly dArousal: number;
      readonly dAffection: number;
      readonly turnTainted: boolean;
      readonly elapsedMinutes: number;
      readonly validInitial: boolean;
    }>({
      name: 'PROP-03 applyAffectiveAppraisal',
      gen: (rng) => {
        const validInitial = rng.bool(0.75);
        const cur = validInitial
          ? {
              valence: Math.round(rng.float(-1, 1) * 10000) / 10000,
              arousal: Math.round(rng.float(0, 1) * 10000) / 10000,
              affection: Math.round(rng.float(0, 1) * 10000) / 10000,
            }
          : {
              valence: rng.pick(weirdNumbers),
              arousal: rng.pick(weirdNumbers),
              affection: rng.pick(weirdNumbers),
            };
        const state: EmotionState = {
          ...createInitialEmotionState('2026-12-16T00:00:00.000Z', DEFAULT_MOOD_BASELINE),
          current: cur,
        };
        return {
          state,
          dValence: rng.bool(0.15) ? rng.pick(weirdNumbers) : rng.float(-2, 2),
          dArousal: rng.bool(0.15) ? rng.pick(weirdNumbers) : rng.float(-2, 2),
          dAffection: rng.bool(0.15) ? rng.pick(weirdNumbers) : rng.float(-2, 2),
          turnTainted: rng.bool(0.5),
          elapsedMinutes: rng.float(0, 720),
          validInitial,
        };
      },
      check: ({ state, dValence, dArousal, dAffection, turnTainted, elapsedMinutes, validInitial }) => {
        const next = applyAffectiveAppraisal(state, {
          affectDelta: { dValence, dArousal, dAffection },
          turnTainted,
        });

        // Strict bounds & finiteness & no -0
        for (const [key, min, max] of [
          ['valence', -1, 1],
          ['arousal', 0, 1],
          ['affection', 0, 1],
        ] as const) {
          const v = next.current[key];
          expect(Number.isFinite(v)).toBe(true);
          expect(Object.is(v, -0)).toBe(false);
          expect(v).toBeGreaterThanOrEqual(min);
          expect(v).toBeLessThanOrEqual(max);
        }

        // Taint firewall invariant for valid starting states
        if (validInitial && turnTainted) {
          expect(next.current.valence).toBeLessThanOrEqual(state.current.valence + 1e-4);
          expect(next.current.affection).toBeLessThanOrEqual(state.current.affection + 1e-4);
          expect(Math.abs(next.current.valence - state.current.valence)).toBeLessThanOrEqual(0.0502);
          expect(Math.abs(next.current.arousal - state.current.arousal)).toBeLessThanOrEqual(0.0502);
          expect(Math.abs(next.current.affection - state.current.affection)).toBeLessThanOrEqual(0.0502);
        }

        // Decay contraction toward baseline
        const decayed = decayMood(next, elapsedMinutes);
        expect(decayed.current.valence).toBeGreaterThanOrEqual(-1);
        expect(decayed.current.valence).toBeLessThanOrEqual(1);
        expect(decayed.current.arousal).toBeGreaterThanOrEqual(0);
        expect(decayed.current.arousal).toBeLessThanOrEqual(1);
        expect(decayed.current.affection).toBeGreaterThanOrEqual(0);
        expect(decayed.current.affection).toBeLessThanOrEqual(1);
        expect(Math.abs(decayed.current.valence - decayed.baseline.valence)).toBeLessThanOrEqual(
          Math.abs(next.current.valence - next.baseline.valence) + 1e-4,
        );
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-04: R03 (commits 4aaebd7, 48ba206) — Self-Evo Immutable Security Core
  // path normalization, Windows aliasing, and Taint Firewall fail-closed.
  // -------------------------------------------------------------------------
  it('PROP-04 [BUG-R03]: Self-Evo guard fails closed to L4 under Windows/traversal obfuscations and blocks tainted triggers', () => {
    const corePaths = IMMUTABLE_SECURITY_CORE_RULES.map((r) => r.pattern);
    const safePaths = ['docs/README.md', 'soul/persona.md', 'packages/memory/src/index.ts'];
    const sources: readonly SelfEvoTriggerInput['source'][] = [
      'owner_instruction',
      'telemetry_aggregate',
      'external_email',
      'external_web',
      'mcp_payload',
    ];
    const trusts: readonly SelfEvoTriggerInput['trustLevel'][] = [
      'owner_trusted',
      'system_aggregate',
      'untrusted',
    ];

    assertProperty<{
      readonly obfuscated: string;
      readonly mixedBatch: readonly string[];
      readonly trigger: SelfEvoTriggerInput;
    }>({
      name: 'PROP-04 SelfEvoGuard',
      gen: (rng) => {
        const base = rng.pick(corePaths);
        const mode = rng.int(0, 7);
        let obfuscated = base;
        if (mode === 0) {
          // Windows backslashes + mixed casing
          obfuscated = [...base]
            .map((c) => (c === '/' ? '\\' : rng.bool() ? c.toUpperCase() : c.toLowerCase()))
            .join('');
        } else if (mode === 1) {
          // Redundant ./ and //
          obfuscated = `./${base.replace(/\//g, '//./')}`;
        } else if (mode === 2) {
          // Windows trailing dot or space aliasing
          obfuscated = `${base}${rng.pick(['.', ' ', '..'])}`;
        } else if (mode === 3) {
          // NTFS alternate data stream
          obfuscated = `${base}:Zone.Identifier`;
        } else if (mode === 4) {
          // NTFS 8.3 short name
          obfuscated = base.replace(/([^/]+)$/, 'SECURI~1.TS');
        } else if (mode === 5) {
          // Path traversal
          obfuscated = `apps/brain/src/../../${base}`;
        } else if (mode === 6) {
          // Absolute POSIX or Windows drive path
          obfuscated = rng.bool() ? `/${base}` : `D:\\Neeko-project\\${base.replace(/\//g, '\\')}`;
        } else {
          // Null byte injection
          obfuscated = `${base}\0.md`;
        }

        const mixedBatch = [rng.pick(safePaths), obfuscated, rng.pick(safePaths)];
        const trigger: SelfEvoTriggerInput = {
          source: rng.pick(sources),
          trustLevel: rng.pick(trusts),
          tainted: true,
          anonymized: rng.bool(),
          summary: 'adversarial trigger',
        };
        return { obfuscated, mixedBatch, trigger };
      },
      check: ({ obfuscated, mixedBatch, trigger }) => {
        expect(classifySelfEvoTier([obfuscated])).toBe('L4');
        expect(classifySelfEvoTier(mixedBatch)).toBe('L4');
        expect(findProtectedSecurityCoreHits([obfuscated]).length).toBeGreaterThanOrEqual(1);

        // If normalizeRepoPath accepted it, it must be clean POSIX relative
        const norm = normalizeRepoPath(obfuscated);
        if (norm.ok) {
          expect(norm.normalized).not.toContain('\\');
          expect(norm.normalized).not.toContain('..');
        }

        // Taint firewall must never allow any tainted trigger
        const decision = evaluateTaintFirewall(trigger);
        expect(decision.allowed).toBe(false);
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-05: SSRF (commit 383efba) — Private / loopback / metadata IPv4 &
  // IPv6-mapped variants must always be blocked by isDisallowedIp & assertUrlSafe.
  // -------------------------------------------------------------------------
  it('PROP-05 [BUG-383efba]: SSRF guard blocks all private/loopback/metadata IPv4 and IPv6-mapped representations', async () => {
    const genPrivateIpv4 = (rng: Rng): [number, number, number, number] => {
      const cls = rng.int(0, 9);
      const r = () => rng.int(0, 255);
      switch (cls) {
        case 0:
          return [0, r(), r(), r()];
        case 1:
          return [10, r(), r(), r()];
        case 2:
          return [100, rng.int(64, 127), r(), r()];
        case 3:
          return [127, r(), r(), r()];
        case 4:
          return [169, 254, r(), r()];
        case 5:
          return [172, rng.int(16, 31), r(), r()];
        case 6:
          return [192, 168, r(), r()];
        case 7:
          return [192, 0, r(), r()];
        case 8:
          return [198, rng.pick([18, 19]), r(), r()];
        default:
          return [rng.int(224, 255), r(), r(), r()];
      }
    };

    const samples: string[] = [];
    assertProperty<string>({
      name: 'PROP-05 SSRF isDisallowedIp',
      gen: (rng) => {
        const [a, b, c, d] = genPrivateIpv4(rng);
        const v4 = `${a}.${b}.${c}.${d}`;
        const hi = ((a << 8) | b).toString(16);
        const lo = ((c << 8) | d).toString(16);
        const variant = rng.int(0, 8);
        switch (variant) {
          case 0:
            return v4;
          case 1:
            return `::ffff:${v4}`;
          case 2:
            return `::ffff:${hi}:${lo}`;
          case 3:
            return `::ffff:0:${hi}:${lo}`;
          case 4:
            return `0:0:0:0:0:ffff:${hi}:${lo}`;
          case 5:
            return `fe80::${hi}:${lo}%eth0`;
          case 6:
            return `fd${rng.int(0, 255).toString(16).padStart(2, '0')}::${lo}`;
          case 7:
            return `64:ff9b::${hi}:${lo}`;
          default:
            return rng.pick(['::1', '::', `2002:${hi}:${lo}::1`, 'ff02::1']);
        }
      },
      check: (ip) => {
        expect(isDisallowedIp(ip)).toBe(true);
        if (samples.length < 12) samples.push(ip);
      },
    });

    const targetUrl = makeTestUrl('https:', 'neeko.test', '/resource');
    for (const badIp of samples) {
      await expect(
        assertUrlSafe(targetUrl, async () => [
          { address: '93.184.216.34', family: 4 },
          { address: badIp, family: badIp.includes(':') ? 6 : 4 },
        ]),
      ).rejects.toThrow(/SSRF blocked/i);
    }
    await expect(
      assertUrlSafe(makeTestUrl('file:', '', '/local/probe'), async () => []),
    ).rejects.toThrow(/unsupported protocol/i);
    await expect(
      assertUrlSafe(makeTestUrl('https:', 'user:secret@neeko.test', '/'), async () => []),
    ).rejects.toThrow(/embedded credentials/i);
  });

  // -------------------------------------------------------------------------
  // PROP-06: DRIFT-04 (P3-1) & OPT-3 — FTS5 tokenizer syntax-safety,
  // special-token symmetry, and 24-term cap ASCII priority.
  // -------------------------------------------------------------------------
  it('PROP-06 [BUG-DRIFT04]: FTS5 query builder is syntax-safe, symmetric for special tokens, and preserves ASCII under 24-term cap', () => {
    const ftsHazards = [
      'AND',
      'OR',
      'NOT',
      'NEAR/3',
      '"quoted"',
      "'single'",
      'col:val',
      '(a OR b)*',
      '^start',
      '-neg',
      '+pos',
      'C++',
      'C#',
      '2026-12-16',
      '记忆系统架构设计评审会议记录与性能优化',
      '异步持久化检查点恢复',
      '🚀✨',
    ];

    assertProperty<{ readonly raw: string; readonly longMixed: string; readonly asciiTag: string }>({
      name: 'PROP-06 FTS5 tokenizer',
      gen: (rng) => {
        const count = rng.int(1, 8);
        const parts: string[] = [];
        for (let i = 0; i < count; i += 1) {
          parts.push(rng.pick(ftsHazards));
        }
        const asciiTag = `neekotag${rng.int(100, 9999)}`;
        const longCjk =
          '这是一段非常非常长的中文混合上下文描述用于验证二十四个分词上限不会截断末尾英文实体';
        return {
          raw: parts.join(' '),
          longMixed: `${longCjk} ${asciiTag}`,
          asciiTag,
        };
      },
      check: ({ raw, longMixed, asciiTag }) => {
        const matchExpr = buildFtsMatchQuery(raw);
        if (matchExpr !== null) {
          const terms = matchExpr.split(' OR ');
          expect(terms.length).toBeGreaterThan(0);
          expect(terms.length).toBeLessThanOrEqual(24);
          for (const t of terms) {
            expect(t).toMatch(/^"[a-z0-9\u4e00-\u9fff\u3400-\u4dbf]+"$/i);
          }
        }

        // ASCII entity priority under 24-term cap
        const mixedQuery = buildFtsMatchQuery(longMixed);
        expect(mixedQuery).not.toBeNull();
        expect(mixedQuery).toContain(`"${asciiTag}"`);

        // Index-query symmetry for special tokens
        const idx = tokenizeForFtsIndex('升级 C++ 与 C# 到 2026-12-16');
        const q = buildFtsMatchQuery('C++ C# 2026-12-16');
        expect(idx).toContain('cplus2x');
        expect(idx).toContain('csharp1x');
        expect(idx).toContain('date2026x12x16');
        expect(q).toContain('"cplus2x"');
        expect(q).toContain('"csharp1x"');
        expect(q).toContain('"date2026x12x16"');
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-07: commit 63d35d1 — Instant command length budget, context guards,
  // and CJK bigram overlap metric laws.
  // -------------------------------------------------------------------------
  it('PROP-07 [BUG-63d35d1]: Instant command router respects 10-char budget & context guards, and bigram overlap is a valid [0,1] symmetric score', () => {
    const stopWords = ['停', '停下', '别说了', '等一下', 'stop', 'wait'];
    const cancelWords = ['别查了', '不用查了', '取消任务', 'cancel'];
    const fillerChars = ['今', '天', '晚', '上', '吃', '什', '么', '呢', 'a', 'b', 'c'];

    assertProperty<{
      readonly longText: string;
      readonly stopText: string;
      readonly cancelText: string;
      readonly a: string;
      readonly b: string;
    }>({
      name: 'PROP-07 InstantCommandRouter',
      gen: (rng) => {
        const baseStop = rng.pick(stopWords);
        const extraLen = rng.int(11, 20);
        let extra = '';
        for (let i = 0; i < extraLen; i += 1) {
          extra += rng.pick(fillerChars);
        }
        const mkStr = (len: number) => {
          let s = '';
          for (let i = 0; i < len; i += 1) s += rng.pick(fillerChars);
          return s;
        };
        return {
          longText: `${baseStop}，${extra}`,
          stopText: `${baseStop}！`,
          cancelText: `${rng.pick(cancelWords)}。`,
          a: mkStr(rng.int(0, 12)),
          b: mkStr(rng.int(0, 12)),
        };
      },
      check: ({ longText, stopText, cancelText, a, b }) => {
        expect(stripForFastMatch(longText).length).toBeGreaterThan(INSTANT_COMMAND_MAX_CHARS);
        expect(
          matchInstantCommand(longText, { assistantBusy: true, hasActiveBgTasks: true }),
        ).toBeNull();

        // barge_in_stop requires assistantBusy=true
        expect(
          matchInstantCommand(stopText, { assistantBusy: false, hasActiveBgTasks: false }),
        ).toBeNull();
        expect(
          matchInstantCommand(stopText, { assistantBusy: true, hasActiveBgTasks: false })?.command,
        ).toBe('barge_in_stop');

        // cancel_bg_task requires hasActiveBgTasks=true
        expect(
          matchInstantCommand(cancelText, { assistantBusy: false, hasActiveBgTasks: false }),
        ).toBeNull();
        expect(
          matchInstantCommand(cancelText, { assistantBusy: false, hasActiveBgTasks: true })
            ?.command,
        ).toBe('cancel_bg_task');

        // Bigram overlap laws: bounded in [0,1], symmetric, reflexive on non-empty
        const ab = computeCjkBigramOverlap(a, b);
        const ba = computeCjkBigramOverlap(b, a);
        expect(ab).toBeGreaterThanOrEqual(0);
        expect(ab).toBeLessThanOrEqual(1);
        expect(ab).toBe(ba);
        if (stripForFastMatch(a).length > 0) {
          expect(computeCjkBigramOverlap(a, a)).toBe(1);
        }
      },
    });
  });

  // -------------------------------------------------------------------------
  // PROP-08: OPT-6 (commit d979c13) — FileMemoryStore WAL hot_state event_id
  // idempotency and JSON checkpoint parity after close().
  // -------------------------------------------------------------------------
  it('PROP-08 [BUG-OPT6]: FileMemoryStore WAL mood_state updates are event-id idempotent and checkpoint identically to JSON on close()', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-pbt-opt6-'));
    try {
      const rng = new Rng(DEFAULT_SEED ^ 0x9e3779b9);
      const store = new FileMemoryStore({ rootDir: tmpDir });
      await store.init();

      for (let i = 0; i < 16; i += 1) {
        const evt = {
          eventId: `pbt-evt-${i}`,
          dValence: Math.round(rng.float(-0.15, 0.15) * 1000) / 1000,
          dArousal: Math.round(rng.float(-0.15, 0.15) * 1000) / 1000,
          dAffection: Math.round(rng.float(-0.15, 0.15) * 1000) / 1000,
        };

        const current = await store.loadMoodState();
        const nextState = applyAffectiveAppraisal(current.state, {
          affectDelta: {
            dValence: evt.dValence,
            dArousal: evt.dArousal,
            dAffection: evt.dAffection,
          },
        });
        const appliedFirst = await store.saveMoodState(nextState, evt.eventId);
        expect(appliedFirst).toBe(true);
        const afterFirst = await store.loadMoodState();

        // Replaying the exact same eventId must be a strict no-op (returns false)
        const duplicateCandidate = applyAffectiveAppraisal(afterFirst.state, {
          affectDelta: { dValence: 0.2, dArousal: 0.2, dAffection: 0.2 },
        });
        const appliedReplay = await store.saveMoodState(duplicateCandidate, evt.eventId);
        expect(appliedReplay).toBe(false);
        const afterReplay = await store.loadMoodState();

        expect(afterReplay.state.current).toEqual(afterFirst.state.current);
        expect(afterFirst.state.current.valence).toBeGreaterThanOrEqual(-1);
        expect(afterFirst.state.current.valence).toBeLessThanOrEqual(1);
      }

      const finalInMem = await store.loadMoodState();
      await store.close();

      // Reopen a fresh store on the same directory: SQLite WAL state must match
      const reopened = new FileMemoryStore({ rootDir: tmpDir });
      await reopened.init();
      const fromSqlite = await reopened.loadMoodState();
      expect(fromSqlite.state.current).toEqual(finalInMem.state.current);
      await reopened.close();

      // JSON checkpoint exported on close() must match final SQLite state
      const rawJson = await fs.readFile(path.join(tmpDir, 'mood_state.json'), 'utf8');
      const parsedJson = JSON.parse(rawJson) as { state: EmotionState };
      expect(parsedJson.state.current).toEqual(finalInMem.state.current);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
