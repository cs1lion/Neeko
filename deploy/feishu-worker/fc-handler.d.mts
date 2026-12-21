import type { FeishuEdgeDeps, FeishuEdgeEnv } from './worker.mjs';

export type FeishuFcEnv = FeishuEdgeEnv & {
  /** Optional override for the function's own public origin (defaults to the request's fcapp.run domain). */
  readonly FC_SELF_ORIGIN?: string;
  readonly [key: string]: string | undefined;
};

export interface FeishuFcDeps extends FeishuEdgeDeps {
  /** Environment map passed to the handler. Defaults to `process.env` on FC. */
  readonly env?: FeishuFcEnv;
}

export interface FeishuFcResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export type FeishuFcHandler = (event: unknown, context?: unknown) => Promise<FeishuFcResponse>;

export declare function createFeishuFcHandler(deps?: FeishuFcDeps): FeishuFcHandler;
export declare function handler(event: unknown, context?: unknown): Promise<FeishuFcResponse>;

declare const fcHandler: {
  readonly handler: FeishuFcHandler;
};
export default fcHandler;