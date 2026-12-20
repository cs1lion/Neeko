import type {
  ModelCapability,
  ModelPoolConfig,
  PoolCredentialConfig,
  PoolProfileEntry,
} from './types.js';

export const GOOGLE_GENERATIVE_BASE_URL = 'https://generativelanguage.googleapis.com';
export const GOOGLE_OPENAI_COMPAT_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai';
export const AGNES_OPENAI_COMPAT_BASE_URL = 'https://apihub.agnes-ai.com/v1';
export const AGNES_FREE_MODELS = ['agnes-3.0-flash'] as const;
export const OPENROUTER_OPENAI_COMPAT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_FREE_MODELS = [
  'openrouter/free',
  'z-ai/glm-5.3:free',
  'google/gemma-4-31b-it:free',
] as const;

/**
 * Canonical newest → oldest Google Gemini model priority catalog (Handoff §4).
 * Non-interchangeable capabilities (transcription, robotics, embedding, live,
 * decision, aqa) are strictly separated from `text.reason`.
 */
export const GOOGLE_TEXT_REASON_MODELS = [
  'gemini-4-helium',
  'gemini-helium',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-4-hydrogen',
  'gemma-4-31b-it',
  'gemma-4-26b-a4b-it',
] as const;

export const GOOGLE_AUDIO_TRANSCRIBE_MODELS = [
  'gemini-3.5-transcribe',
  'gemini-transcribe-1',
] as const;

export const GOOGLE_TTS_MODELS = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
] as const;

export const GOOGLE_EMBEDDING_MODELS = [
  'gemini-embedding-2',
  'gemini-embedding-2-preview',
  'gemini-embedding-001',
] as const;

export const GOOGLE_LIVE_VOICE_MODELS = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.8-live-extended-thinking',
  'gemini-3.1-flash-live-preview',
  'gemini-live-1',
  'gemini-2.5-flash-native-audio-latest',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
] as const;

export const GOOGLE_LIVE_TRANSLATE_MODELS = [
  'gemini-4-live-translate',
  'gemini-3.5-live-translate-preview',
] as const;

export const GOOGLE_LIVE_TRANSCRIBE_MODELS = [
  'gemini-3.5-transcribe-live',
  'gemini-transcribe-live-1',
] as const;

export const GOOGLE_DECISION_MODELS = ['gemini-decision-2', 'gemini-decision-1'] as const;

export const GOOGLE_AQA_MODELS = ['aqa'] as const;

export const GOOGLE_ROBOTICS_MODELS = [
  'gemini-robotics-er-2-streaming-preview',
  'gemini-robotics-er-2-preview',
] as const;

const GOOGLE_KEY_ENV_CANDIDATES: readonly { id: string; envName: string }[] = [
  { id: 'google-a', envName: 'NEEKO_GOOGLE_KEY_A' },
  { id: 'google-b', envName: 'NEEKO_GOOGLE_KEY_B' },
  { id: 'google-default', envName: 'GEMINI_API_KEY' },
  { id: 'google-alt', envName: 'GOOGLE_API_KEY' },
];

export function hasGooglePoolKeysInEnv(env: Record<string, string | undefined>): boolean {
  return GOOGLE_KEY_ENV_CANDIDATES.some(({ envName }) => (env[envName]?.trim() ?? '').length > 0);
}

export function hasOptionalPoolKeysInEnv(env: Record<string, string | undefined>): boolean {
  return (
    (env.NEEKO_AGNES_API_KEY?.trim() ?? '').length > 0 ||
    (env.NEEKO_OPENROUTER_API_KEY?.trim() ?? '').length > 0
  );
}

/**
 * Builds a complete, secret-free `ModelPoolConfig` purely by inspecting which
 * environment variable names are populated (so adding a key to InstaBox Org
 * Secrets automatically activates its lanes with zero extra config files).
 */
export function buildModelPoolConfigFromEnv(
  env: Record<string, string | undefined>,
): ModelPoolConfig {
  const credentials: Record<string, PoolCredentialConfig> = {};
  const googleCredIds: string[] = [];

  for (const candidate of GOOGLE_KEY_ENV_CANDIDATES) {
    if ((env[candidate.envName]?.trim() ?? '').length > 0) {
      credentials[candidate.id] = {
        id: candidate.id,
        provider: 'google',
        apiKeyEnv: candidate.envName,
        baseUrl: GOOGLE_OPENAI_COMPAT_BASE_URL,
      };
      googleCredIds.push(candidate.id);
    }
  }

  const agnesKey = env.NEEKO_AGNES_API_KEY?.trim() ?? '';
  const hasAgnes = agnesKey.length > 0;
  if (hasAgnes) {
    credentials['agnes-free'] = {
      id: 'agnes-free',
      provider: 'openai-compatible',
      apiKeyEnv: 'NEEKO_AGNES_API_KEY',
      baseUrl: env.NEEKO_AGNES_BASE_URL?.trim() || AGNES_OPENAI_COMPAT_BASE_URL,
    };
  }

  const openRouterKey = env.NEEKO_OPENROUTER_API_KEY?.trim() ?? '';
  const hasOpenRouter = openRouterKey.length > 0;
  if (hasOpenRouter) {
    credentials['openrouter-free'] = {
      id: 'openrouter-free',
      provider: 'openai-compatible',
      apiKeyEnv: 'NEEKO_OPENROUTER_API_KEY',
      baseUrl: env.NEEKO_OPENROUTER_BASE_URL?.trim() || OPENROUTER_OPENAI_COMPAT_BASE_URL,
    };
  }

  const primaryKey = env.NEEKO_LLM_API_KEY?.trim() ?? '';
  const primaryBaseUrl = env.NEEKO_LLM_BASE_URL?.trim() ?? '';
  const primaryModel = env.NEEKO_LLM_MODEL?.trim() ?? '';
  const hasPrimary = primaryKey.length > 0 && primaryBaseUrl.length > 0 && primaryModel.length > 0;
  if (hasPrimary) {
    credentials['primary-llm'] = {
      id: 'primary-llm',
      provider: 'openai-compatible',
      apiKeyEnv: 'NEEKO_LLM_API_KEY',
      baseUrl: primaryBaseUrl,
    };
  }

  const personaKey =
    env.NEEKO_PERSONA_API_KEY?.trim() || env.NEEKO_LLM_PERSONA_API_KEY?.trim() || '';
  const personaBaseUrl =
    env.NEEKO_PERSONA_BASE_URL?.trim() ||
    env.NEEKO_LLM_PERSONA_BASE_URL?.trim() ||
    primaryBaseUrl;
  const personaModel =
    env.NEEKO_PERSONA_MODEL?.trim() || env.NEEKO_LLM_PERSONA_MODEL?.trim() || primaryModel;
  const personaKeyEnv = env.NEEKO_PERSONA_API_KEY?.trim()
    ? 'NEEKO_PERSONA_API_KEY'
    : 'NEEKO_LLM_PERSONA_API_KEY';
  const hasSeparatePersona =
    personaKey.length > 0 && personaBaseUrl.length > 0 && personaModel.length > 0;
  if (hasSeparatePersona) {
    credentials['persona-llm'] = {
      id: 'persona-llm',
      provider: 'openai-compatible',
      apiKeyEnv: personaKeyEnv,
      baseUrl: personaBaseUrl,
    };
  }

  const visionKey = env.NEEKO_VOICE_VISION_API_KEY?.trim() ?? '';
  const visionBaseUrl = env.NEEKO_VOICE_VISION_BASE_URL?.trim() ?? '';
  const visionModel = env.NEEKO_VOICE_VISION_MODEL?.trim() ?? '';
  const hasVision = visionKey.length > 0 && visionBaseUrl.length > 0 && visionModel.length > 0;
  if (hasVision) {
    credentials['vision-llm'] = {
      id: 'vision-llm',
      provider: 'openai-compatible',
      apiKeyEnv: 'NEEKO_VOICE_VISION_API_KEY',
      baseUrl: visionBaseUrl,
    };
  }

  const profiles: Partial<Record<ModelCapability, PoolProfileEntry[]>> = {};

  const textReasonEntries: PoolProfileEntry[] = [];
  if (googleCredIds.length > 0) {
    for (const model of GOOGLE_TEXT_REASON_MODELS) {
      const isGemma = model.startsWith('gemma-');
      textReasonEntries.push({
        model,
        transport: 'google-openai-compat',
        credentials: googleCredIds,
        baseUrl: GOOGLE_OPENAI_COMPAT_BASE_URL,
        supportsTools: !isGemma,
        supportsJson: true,
        supportsVision: !isGemma,
        crossModelCompatible: true,
        jsonMode: 'auto',
      });
    }
  }

  if (hasAgnes) {
    for (const model of AGNES_FREE_MODELS) {
      textReasonEntries.push({
        model,
        transport: 'openai-compat',
        credentials: ['agnes-free'],
        baseUrl: env.NEEKO_AGNES_BASE_URL?.trim() || AGNES_OPENAI_COMPAT_BASE_URL,
        supportsTools: true,
        supportsJson: true,
        supportsVision: false,
        crossModelCompatible: true,
        jsonMode: 'auto',
      });
    }
  }

  if (hasOpenRouter) {
    for (const model of OPENROUTER_FREE_MODELS) {
      textReasonEntries.push({
        model,
        transport: 'openai-compat',
        credentials: ['openrouter-free'],
        baseUrl: env.NEEKO_OPENROUTER_BASE_URL?.trim() || OPENROUTER_OPENAI_COMPAT_BASE_URL,
        supportsTools: model !== 'google/gemma-4-31b-it:free',
        supportsJson: true,
        supportsVision: false,
        crossModelCompatible: true,
        jsonMode: 'auto',
      });
    }
  }

  if (hasPrimary) {
    textReasonEntries.push({
      model: primaryModel,
      transport: 'openai-compat',
      credentials: ['primary-llm'],
      baseUrl: primaryBaseUrl,
      supportsTools: true,
      supportsJson: true,
      supportsVision: false,
      crossModelCompatible: true,
      jsonMode:
        env.NEEKO_LLM_JSON_MODE === 'json_object' || env.NEEKO_LLM_JSON_MODE === 'prompt_only'
          ? env.NEEKO_LLM_JSON_MODE
          : 'auto',
    });
  }

  if (textReasonEntries.length > 0) {
    profiles['text.reason'] = textReasonEntries;
  }

  if (googleCredIds.length > 0) {
    profiles['audio.transcribe'] = GOOGLE_AUDIO_TRANSCRIBE_MODELS.map((model) => ({
      model,
      transport: 'google-openai-compat',
      credentials: googleCredIds,
      baseUrl: GOOGLE_OPENAI_COMPAT_BASE_URL,
    }));

    profiles.tts = GOOGLE_TTS_MODELS.map((model) => ({
      model,
      transport: 'google-tts',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles.embedding = GOOGLE_EMBEDDING_MODELS.map((model) => ({
      model,
      transport: 'google-embedding',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
      crossModelCompatible: false,
    }));

    profiles['live.voice'] = GOOGLE_LIVE_VOICE_MODELS.map((model) => ({
      model,
      transport: 'google-live',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles['live.translate'] = GOOGLE_LIVE_TRANSLATE_MODELS.map((model) => ({
      model,
      transport: 'google-live',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles['live.transcribe'] = GOOGLE_LIVE_TRANSCRIBE_MODELS.map((model) => ({
      model,
      transport: 'google-live',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles.decision = GOOGLE_DECISION_MODELS.map((model) => ({
      model,
      transport: 'google-decisions',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles.aqa = GOOGLE_AQA_MODELS.map((model) => ({
      model,
      transport: 'google-aqa',
      credentials: googleCredIds,
      baseUrl: GOOGLE_GENERATIVE_BASE_URL,
    }));

    profiles.robotics = GOOGLE_ROBOTICS_MODELS.map((model) => ({
      model,
      transport: 'google-openai-compat',
      credentials: googleCredIds,
      baseUrl: GOOGLE_OPENAI_COMPAT_BASE_URL,
    }));
  }

  const visionEntries: PoolProfileEntry[] = [];
  if (hasVision) {
    visionEntries.push({
      model: visionModel,
      transport: 'openai-compat',
      credentials: ['vision-llm'],
      baseUrl: visionBaseUrl,
      supportsVision: true,
      supportsJson: true,
      crossModelCompatible: true,
      disableThinking: env.NEEKO_VOICE_VISION_DISABLE_THINKING === 'true' ? true : 'auto',
    });
  }
  if (googleCredIds.length > 0) {
    for (const model of ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-flash-lite']) {
      visionEntries.push({
        model,
        transport: 'google-openai-compat',
        credentials: googleCredIds,
        baseUrl: GOOGLE_OPENAI_COMPAT_BASE_URL,
        supportsVision: true,
        supportsJson: true,
        crossModelCompatible: true,
      });
    }
  }
  if (visionEntries.length > 0) {
    profiles.vision = visionEntries;
  }

  return { credentials, profiles };
}
