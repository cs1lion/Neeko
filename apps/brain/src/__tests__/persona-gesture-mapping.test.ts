import { createInitialEmotionState, type PersonaExpressionInput, type ToolFact } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { StubPersonaProvider } from '../persona.js';

const BASE_TIME = '2026-12-21T10:00:00.000Z';

function makeFact(category: string, overrides: Partial<ToolFact> = {}): ToolFact {
  return {
    factId: `fact-${category}`,
    source: 'user_im',
    category,
    summary: 'summary',
    severity: 'info',
    details: {},
    untrusted: false,
    injectionSuspected: false,
    timestamp: BASE_TIME,
    ...overrides,
  };
}

function makeInput(facts: readonly ToolFact[]): PersonaExpressionInput {
  return {
    facts,
    soulExcerpt: 'CORE',
    emotionState: createInitialEmotionState(BASE_TIME),
    recentMessages: [],
    nowIso: BASE_TIME,
  };
}

describe('persona fact -> gesture mapping', () => {
  it('keeps nod for acknowledgement/confirmation facts and shake_head for injection suspicion', async () => {
    const provider = new StubPersonaProvider();

    const nodFacts = ['user_chat', 'approval_proposed', 'dreaming_completed'] as const;
    for (const category of nodFacts) {
      const out = await provider.express(makeInput([makeFact(category)]));
      expect(out.avatarCommand?.gesture).toBe('nod');
    }

    const injection = await provider.express(
      makeInput([makeFact('user_chat', { injectionSuspected: true })]),
    );
    expect(injection.avatarCommand?.gesture).toBe('shake_head');
  });

  it('keeps cheer for the approval-executed delivery fact and falls back to idle for a neutral mood', async () => {
    const provider = new StubPersonaProvider();

    const executed = await provider.express(makeInput([makeFact('approval_executed')]));
    expect(executed.avatarCommand?.gesture).toBe('cheer');

    const neutral = await provider.express(makeInput([]));
    expect(neutral.avatarCommand?.gesture).toBe('idle');
  });
});
