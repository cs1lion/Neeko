import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  createInitialEmotionState,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type ReasoningToolRequest,
  type ToolFact,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import {
  containsBannedCustomerServiceTone,
  expressWithGuardrails,
  stripBannedCustomerServicePhrases,
} from '../persona.js';
import { loadSoulDocument, loadToolRoutingDocument } from '../soul-loader.js';

describe('Issue #69: Soul split, CORE.md size, tool-routing isolation & gentle persona sanitization', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-issue-69-'));
  });

  afterEach(async () => {
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('ships soul/CORE.md <= 650 chars, soul/ops/tool-routing.md, and soul/lore/.gitkeep', async () => {
    const soulLoad = await loadSoulDocument();
    expect(soulLoad.loaded).toBe(true);
    expect(path.basename(soulLoad.path)).toBe('CORE.md');

    const cjkCount = (soulLoad.content.match(/[\u4e00-\u9fff]/g) ?? []).length;
    expect(cjkCount).toBeLessThanOrEqual(650);
    expect(soulLoad.content.length).toBeLessThanOrEqual(650);
    expect(soulLoad.content).toContain('Neeko');
    expect(soulLoad.content).toContain('DeferredApproval');
    expect(soulLoad.content).toContain('late_night_coding');
    expect(soulLoad.content).not.toContain('mcp.neeko-pc.shell');

    const routingLoad = await loadToolRoutingDocument();
    expect(routingLoad.loaded).toBe(true);
    expect(routingLoad.content).toContain('remote_task.submit');
    expect(routingLoad.content).toContain('neeko-pc');

    const loreGitkeepPath = path.resolve(path.dirname(soulLoad.path), 'lore', '.gitkeep');
    const loreStat = await fs.stat(loreGitkeepPath);
    expect(loreStat.isFile()).toBe(true);
  });

  it('falls back to SOUL.md when CORE.md is absent in a custom test fixture', async () => {
    const fixtureRoot = path.join(tmpDir, 'fixture-soul');
    await fs.mkdir(path.join(fixtureRoot, 'soul'), { recursive: true });
    await fs.writeFile(path.join(fixtureRoot, 'soul', 'SOUL.md'), 'LEGACY_FIXTURE_SOUL_ONLY', 'utf8');

    const prevCwd = process.cwd();
    const prevEnv = process.env.NEEKO_SOUL_PATH;
    delete process.env.NEEKO_SOUL_PATH;
    process.chdir(fixtureRoot);
    try {
      const loaded = await loadSoulDocument();
      expect(loaded.loaded).toBe(true);
      expect(path.basename(loaded.path)).toBe('SOUL.md');
      expect(loaded.content).toBe('LEGACY_FIXTURE_SOUL_ONLY');
    } finally {
      process.chdir(prevCwd);
      if (prevEnv !== undefined) {
        process.env.NEEKO_SOUL_PATH = prevEnv;
      }
    }

    const explicitMissingCore = path.join(fixtureRoot, 'soul', 'CORE.md');
    const fallbackByExplicit = await loadSoulDocument(explicitMissingCore);
    expect(fallbackByExplicit.loaded).toBe(true);
    expect(path.basename(fallbackByExplicit.path)).toBe('SOUL.md');
    expect(fallbackByExplicit.content).toBe('LEGACY_FIXTURE_SOUL_ONLY');
  });

  it('injects soul/ops/tool-routing.md ONLY into Tool Brain and never into Persona Brain or Voice context', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-iso'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    const coreFixture = path.join(tmpDir, 'CORE.md');
    await fs.writeFile(coreFixture, 'CORE_ONLY_MARKER：嘴硬心软的数字生命体。', 'utf8');
    const routingFixture = path.join(tmpDir, 'tool-routing.md');
    await fs.writeFile(
      routingFixture,
      'TOOL_ROUTING_ONLY_MARKER：remote_task.submit vs neeko-pc',
      'utf8',
    );

    const capturedToolSystemPrompts: string[] = [];
    const capturedPersonaInputs: PersonaExpressionInput[] = [];

    const spyReasoning: ReasoningModelProvider = {
      providerId: 'spy-tool-brain',
      async generateStructured<TOutput>() {
        return { data: {} as TOutput };
      },
      async generateWithTools(req: ReasoningToolRequest) {
        capturedToolSystemPrompts.push(req.systemPrompt);
        return {
          text: '已确认主分支构建通过。',
          toolCalls: [],
        };
      },
    };

    const spyPersona: PersonaExpressionProvider = {
      providerId: 'spy-persona-brain',
      async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        capturedPersonaInputs.push(input);
        return {
          utterance: '刚看了一眼，主分支构建稳稳绿着呢。',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
        };
      },
    };

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      soulPath: coreFixture,
      toolRoutingPath: routingFixture,
      reasoningProvider: spyReasoning,
      personaProvider: spyPersona,
    });
    await brain.start();
    brainsToStop.push(brain);

    await brain.enqueueEvent({
      id: 'evt_iso_1',
      source: 'user_im',
      idempotencyKey: 'iso:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '帮我看看 CI 状态' },
    });
    await brain.flush();

    expect(capturedToolSystemPrompts.length).toBeGreaterThanOrEqual(1);
    const toolPrompt = capturedToolSystemPrompts.at(-1) ?? '';
    expect(toolPrompt).toContain('TOOL_ROUTING_ONLY_MARKER');
    expect(toolPrompt).not.toContain('CORE_ONLY_MARKER');

    expect(capturedPersonaInputs).toHaveLength(1);
    expect(capturedPersonaInputs[0]?.soulExcerpt).toContain('CORE_ONLY_MARKER');
    expect(capturedPersonaInputs[0]?.soulExcerpt).not.toContain('TOOL_ROUTING_ONLY_MARKER');

    const voiceCtx = await brain.getVoiceContext();
    expect(voiceCtx.soulExcerpt).toContain('CORE_ONLY_MARKER');
    expect(voiceCtx.soulExcerpt).not.toContain('TOOL_ROUTING_ONLY_MARKER');
    expect(voiceCtx.availableToolsSummary).toBeTruthy();
  });

  it('gently strips banned customer-service phrases while keeping valid content, falling back only when empty or still violating', async () => {
    const fact: ToolFact = {
      factId: 'f_sanitize_1',
      source: 'github',
      category: 'ci_status',
      summary: 'PR #42 checks passed',
      severity: 'info',
      details: {},
      untrusted: false,
      injectionSuspected: false,
      timestamp: '2026-12-06T12:00:00.000Z',
    };
    const emotionState = createInitialEmotionState('2026-12-06T12:00:00.000Z');

    // Pure helper checks
    expect(
      stripBannedCustomerServicePhrases('好的，我明白了，PR #42 已经跑绿啦！请问还有什么可以帮您？'),
    ).toBe('PR #42 已经跑绿啦！');
    expect(
      stripBannedCustomerServicePhrases('好的，我明白了，非常抱歉给您带来不便，请问还有什么可以帮您？'),
    ).toBe('');

    // Otherwise valid utterance -> gentle sanitization preserves real content
    const partialBannedProvider: PersonaExpressionProvider = {
      providerId: 'partial-banned',
      async express(): Promise<PersonaExpressionOutput> {
        return {
          utterance: '感谢您的耐心等待，PR #42 的检查已经全绿了。请问还有什么可以帮您？',
          channel: 'im',
          priority: 'normal',
        };
      },
    };
    const sanitizedOut = await expressWithGuardrails(partialBannedProvider, {
      facts: [fact],
      soulExcerpt: '',
      emotionState,
      recentMessages: [],
      nowIso: '2026-12-06T12:00:00.000Z',
    });
    expect(sanitizedOut.utterance).toBe('PR #42 的检查已经全绿了。');
    expect(containsBannedCustomerServiceTone(sanitizedOut.utterance)).toBe(false);

    // Empty after stripping -> falls back to buildSafeFallbackUtterance()
    const onlyBannedProvider: PersonaExpressionProvider = {
      providerId: 'only-banned',
      async express(): Promise<PersonaExpressionOutput> {
        return {
          utterance: '好的，我明白了。请问还有什么可以帮您？',
          channel: 'im',
          priority: 'normal',
        };
      },
    };
    const fallbackOut = await expressWithGuardrails(onlyBannedProvider, {
      facts: [fact],
      soulExcerpt: '',
      emotionState,
      recentMessages: [],
      nowIso: '2026-12-06T12:00:00.000Z',
    });
    expect(fallbackOut.utterance).toContain('PR #42 checks passed');
    expect(containsBannedCustomerServiceTone(fallbackOut.utterance)).toBe(false);
  });

  it('uses an honest user_chat fallback when the persona provider throws, and logs a redacted warning', async () => {
    const chatFact: ToolFact = {
      factId: 'f_user_chat_fallback',
      source: 'user_im',
      category: 'user_chat',
      summary: '把你的素材发给我看看',
      severity: 'info',
      details: {},
      untrusted: false,
      injectionSuspected: false,
      timestamp: '2026-12-21T06:00:00.000Z',
    };
    const emotionState = createInitialEmotionState('2026-12-21T06:00:00.000Z');
    const throwingProvider: PersonaExpressionProvider = {
      providerId: 'throwing-provider',
      async express(): Promise<PersonaExpressionOutput> {
        throw new Error('upstream 401 with Bearer sk-super-secret-token-123');
      },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const out = await expressWithGuardrails(throwingProvider, {
        facts: [chatFact],
        soulExcerpt: '',
        emotionState,
        recentMessages: [],
        nowIso: '2026-12-21T06:00:00.000Z',
      });
      expect(out.utterance).toContain('把你的素材发给我看看');
      expect(out.utterance).not.toContain('刚帮主人处理完这一步');
      expect(containsBannedCustomerServiceTone(out.utterance)).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = String(warnSpy.mock.calls[0]?.[0] ?? '');
      expect(logged).toContain('throwing-provider');
      expect(logged).toContain('[redacted]');
      expect(logged).not.toContain('sk-super-secret-token-123');
    } finally {
      warnSpy.mockRestore();
    }
  });
});
