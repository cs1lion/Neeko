export const BRAIN_APP_VERSION = '0.1.0' as const;

export {
  installSqliteWarningFilter,
  openDatabaseSync,
  type NodeSqlite,
} from '@neeko/memory';
export * from './cron.js';
export * from './brain-store.js';
export * from './split-brain-store.js';
export * from './persona.js';
export * from './brain-core.js';
export * from './security.js';
export * from './actions.js';
export * from './outbox.js';
export * from './turn-stats.js';
export * from './host-registry.js';
export * from './remote-task-coordinator.js';
export * from './projection-bus.js';
export * from './projection-subscribers.js';
export * from './session-monitor.js';
export * from './governed-brain.js';
export * from './http-utils.js';
export * from './reverse-pusher.js';
export * from './http-server.js';
export * from './soul-loader.js';
export * from './openai-compatible-provider.js';
export * from './pooled-provider.js';
export * from './memory-model-routing.js';
export * from './memory-context.js';
export {
  MAX_LINKED_EVIDENCE,
  PRIVATE_COMPANION_SLOTS,
  detectInteractionMode,
  extractSimpleCjkBigrams,
  slotExplicitlyReferencedInText,
  enforceContextualMembrane,
  formatEpisodeSnippet,
  shouldForceFtsForMixedEntityQuery,
  queryFastClock,
  queryFastMindEngine,
  type FastMindQueryOptions,
  type FastMindQueryResult,
} from '@neeko/memory';
export * from './mind-reasoner.js';
export {
  SPECULATIVE_WORKING_SELF_STATE_KEY,
  compileSpeculativeWorkingSelf,
  computeSomaticBiasProfile,
  renderWorkingSelfPrefix,
  type SpeculativeWorkingSelfBundle,
} from '@neeko/memory';
export * from './dreaming-v2.js';
export * from './tools/composite-registry.js';
export * from './tools/github-plugin.js';
export * from './tools/email-proxy-plugin.js';
export * from './tools/ssrf-guard.js';
export * from './tools/web-weather-plugin.js';
export * from './tools/web-search-plugin.js';
export * from './tools/workspace-plugin.js';
export * from './tools/owner-report-plugin.js';
export * from './self-evo-guard.js';
export * from './self-evo-orchestrator.js';
export * from './self-evo-adapters.js';
