export const SPAN_NAMES = {
  CLIENT_TURN: 'neeko.client.turn',
  IM_TURN: 'neeko.im.turn',
  SYSTEM_TURN: 'neeko.system.turn',
  VOICE_TURN: 'neeko.voice.turn',
  GEN_AI_CHAT: 'gen_ai.chat',
  GEN_AI_TOOL_CALL: 'gen_ai.tool.call',
  MEMORY_RETRIEVE: 'neeko.memory.retrieve',
  MEMORY_CONSOLIDATE: 'neeko.memory.consolidate',
  JEV_ROUTE: 'neeko.jev.route',
  EMBODIMENT_ACT: 'neeko.embodiment.act',
  MCP_EXECUTE: 'neeko.mcp.execute',
  MCP_CALLBACK: 'neeko.mcp.callback',
} as const;

export const ATTR = {
  // OpenTelemetry GenAI semantic conventions
  GEN_AI_SYSTEM: 'gen_ai.system',
  GEN_AI_REQUEST_MODEL: 'gen_ai.request.model',
  GEN_AI_USAGE_INPUT_TOKENS: 'gen_ai.usage.input_tokens',
  GEN_AI_USAGE_OUTPUT_TOKENS: 'gen_ai.usage.output_tokens',
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS: 'gen_ai.usage.cache_read_input_tokens',
  GEN_AI_TOOL_NAME: 'gen_ai.tool.name',

  // Neeko domain attributes
  NEEKO_CHANNEL: 'neeko.channel',
  NEEKO_TURN_ID: 'neeko.turn_id',
  NEEKO_SESSION_ID: 'neeko.session_id',
  NEEKO_CHARACTER_ID: 'neeko.character_id',
  NEEKO_PROMPT_HASH: 'neeko.prompt_hash',
  NEEKO_SOUL_HASH: 'neeko.soul_hash',
  NEEKO_PROMPT_CONTENT: 'neeko.prompt.content',
  NEEKO_COMPLETION_CONTENT: 'neeko.completion.content',
  NEEKO_TOOL_ARGS: 'neeko.tool.args',
  NEEKO_TOOL_ARGS_ORIGINAL_BYTES: 'neeko.tool.args_original_bytes',
  NEEKO_TOOL_RESULT: 'neeko.tool.result',
  NEEKO_TOOL_RESULT_ORIGINAL_BYTES: 'neeko.tool.result_original_bytes',
  NEEKO_TOOL_IS_EXTERNAL: 'neeko.tool.is_external',
  NEEKO_REMOTE_TASK_ID: 'neeko.remote_task_id',

  // Multi-box routing & central model-gateway attributes (Slice M-1.5)
  NEEKO_HOST_ID: 'neeko.host_id',
  NEEKO_BOX_TYPE: 'neeko.box_type',
  NEEKO_WAKE_MS: 'neeko.wake_ms',
  NEEKO_QUOTA_LANE_ID: 'neeko.quota.lane_id',
  NEEKO_QUOTA_ATTEMPT: 'neeko.quota.attempt',
  NEEKO_QUOTA_STATE: 'neeko.quota.state',
  NEEKO_QUOTA_COOLDOWN_COUNT: 'neeko.quota.cooldown_count',
  NEEKO_QUOTA_EXHAUSTED: 'neeko.quota.exhausted',
  NEEKO_ROUTE_FALLBACK_COUNT: 'neeko.route_fallback_count',
  NEEKO_CODING_EXECUTOR: 'neeko.coding.executor',
} as const;

export const ENV_KEYS = {
  TRACE_DIR: 'NEEKO_TRACE_DIR',
  DATA_DIR: 'NEEKO_DATA_DIR',
  CAPTURE_CONTENT: 'NEEKO_TRACE_CAPTURE_CONTENT',
  OTLP_ENDPOINT: 'OTEL_EXPORTER_OTLP_ENDPOINT',
} as const;
