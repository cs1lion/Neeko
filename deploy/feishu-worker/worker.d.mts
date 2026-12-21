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

export function createFeishuEdgeHandler(deps?: FeishuEdgeDeps): FeishuEdgeFetchHandler;

declare const worker: {
  readonly fetch: FeishuEdgeFetchHandler;
};
export default worker;
