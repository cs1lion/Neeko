export interface FeishuEdgeEnv {
  readonly NEEKO_UPSTREAM_ORIGIN?: string;
  readonly FEISHU_VERIFICATION_TOKEN?: string;
  readonly FEISHU_ENCRYPT_KEY?: string;
  readonly FEISHU_APP_ID?: string;
  readonly FEISHU_APP_SECRET?: string;
  readonly FEISHU_ALLOWED_OPEN_ID?: string;
  readonly FEISHU_DOMAIN?: string;
  readonly FEISHU_ACK_EMOJI?: string;
  readonly INSTABOX_API_KEY?: string;
  readonly INSTABOX_MACHINE_ID?: string;
  readonly INSTABOX_API_BASE_URL?: string;
  readonly UPSTREAM_RETRY_BUDGET_MS?: string;
  readonly CARD_FORWARD_TIMEOUT_MS?: string;
}

export interface FeishuEdgeExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface FeishuEdgeDeps {
  readonly fetchImpl?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly nowMs?: () => number;
  readonly log?: (line: string) => void;
}

export type FeishuEdgeFetchHandler = (
  request: Request,
  env?: FeishuEdgeEnv,
  ctx?: FeishuEdgeExecutionContext,
) => Promise<Response>;

export interface FeishuEdgeRuntime {
  readonly fetchImpl: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  readonly log: (line: string) => void;
  isDuplicate(eventId: string, ttlMs: number, maxEntries: number): boolean;
  getTenantAccessToken(env: FeishuEdgeEnv, forceRefresh?: boolean): Promise<string | null>;
  addAckReaction(messageId: string, env: FeishuEdgeEnv): Promise<void>;
  triggerInstaboxWake(env: FeishuEdgeEnv): Promise<void>;
  forwardEventWithWakeRetry(
    rawBytes: Uint8Array,
    headers: Headers,
    upstreamOrigin: string,
    env: FeishuEdgeEnv,
  ): Promise<void>;
  wakeUpstreamInBackground(upstreamOrigin: string, env: FeishuEdgeEnv): Promise<void>;
}

export declare const MAX_BODY_BYTES: number;
export declare const DEFAULT_CARD_TIMEOUT_MS: number;
export declare const DEFAULT_SEEN_TTL_MS: number;
export declare const DEFAULT_MAX_SEEN_EVENTS: number;

export declare function parsePositiveInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number;
export declare function normalizeOrigin(raw: unknown): string | null;
export declare function parseJsonRecord(raw: string): Record<string, unknown> | null;
export declare function extractEventId(body: Record<string, unknown>): string | undefined;
export declare function extractInboundTextMeta(
  body: Record<string, unknown>,
): { messageId: string; senderOpenId: string } | null;
export declare function decodeAndVerify(
  rawBytes: Uint8Array,
  outer: Record<string, unknown>,
  headers: Headers,
  route: 'events' | 'cards',
  verificationToken: string,
  encryptKey: string | undefined,
  currentTimeMs: number,
): Promise<Record<string, unknown> | null>;
export declare function buildForwardHeaders(headers: Headers): Headers;
export declare function isRetryableStatus(status: number): boolean;

export declare function createFeishuEdgeRuntime(deps?: FeishuEdgeDeps): FeishuEdgeRuntime;
export declare function createFeishuEdgeHandler(deps?: FeishuEdgeDeps): FeishuEdgeFetchHandler;

declare const worker: {
  readonly fetch: FeishuEdgeFetchHandler;
};
export default worker;