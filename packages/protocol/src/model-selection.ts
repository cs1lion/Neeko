import { z } from 'zod';

/**
 * Aggregated health of a single logical AI model across its configured lanes.
 * Deliberately excludes credential IDs, API key env names, and raw usage ledgers.
 */
export const LlmModelHealthSchema = z.enum(['healthy', 'cooldown', 'exhausted', 'disabled']);
export type LlmModelHealth = z.infer<typeof LlmModelHealthSchema>;

export const LlmModelSummarySchema = z.object({
  id: z.string().min(1).max(128),
  provider: z.string().min(1).max(64),
  status: LlmModelHealthSchema,
  available: z.boolean(),
  priority: z.number().int().nonnegative(),
});
export type LlmModelSummary = z.infer<typeof LlmModelSummarySchema>;

export const LlmModelSelectionStateSchema = z.object({
  /** True when multi-model quota pool routing is active in Brain. */
  poolEnabled: z.boolean(),
  /** Owner's persisted preference (`null` = automatic newest-to-oldest selection). */
  selectedModel: z.string().min(1).max(128).nullable(),
  /** Effective highest-priority healthy model that will serve the next request. */
  activeModel: z.string().min(1).max(128).nullable(),
  /** True when `selectedModel` is unavailable and Brain is falling back to another model. */
  fallbackActive: z.boolean(),
  models: z.array(LlmModelSummarySchema),
});
export type LlmModelSelectionState = z.infer<typeof LlmModelSelectionStateSchema>;

export const SetLlmModelRequestSchema = z.object({
  /** Model id to prefer, or `null` to restore automatic pool selection. */
  model: z.string().trim().min(1).max(128).nullable(),
});
export type SetLlmModelRequest = z.infer<typeof SetLlmModelRequestSchema>;
