/**
 * Async loader for the Viseme Causal V3 (R10/B2) weight payload.
 *
 * The model is an opt-in alternative profile: it ships under `public/` and is
 * fetched lazily after first paint. On any failure (network error, timeout,
 * malformed payload, schema mismatch) the controller leaves the adapter
 * detached and the existing MFCC spectral path keeps serving lip-sync.
 *
 * This module never imports the model statically, so the default runtime path
 * carries no V3 dependency.
 */

import { parseVisemeCausalV3Weights, type VisemeCausalV3Weights } from './viseme-causal-runtime.js';

/** Default asset path served from `apps/client/public/`. */
export const DEFAULT_CAUSAL_V3_WEIGHTS_URL = '/viseme-causal-v3.json';

/**
 * Feature switch default. `false` keeps the released MFCC spectral path active;
 * the V3 causal model is an opt-in profile only.
 */
export const DEFAULT_CAUSAL_V3_ENABLED = false;

/** Default fetch timeout before treating the load as failed and falling back. */
export const DEFAULT_CAUSAL_V3_TIMEOUT_MS = 6_000;

export interface LoadCausalV3Options {
  readonly url?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  /** Inject a pre-parsed payload (tests only); bypasses fetch. */
  readonly payload?: unknown;
}

/**
 * Fetch, parse and validate the V3 weight payload. Rejects with an explicit
 * error on any contract or network failure; callers catch and fall back.
 */
export async function loadVisemeCausalV3Weights(
  options: LoadCausalV3Options = {},
): Promise<VisemeCausalV3Weights> {
  if (options.payload !== undefined) {
    return parseVisemeCausalV3Weights(options.payload);
  }
  const url = options.url ?? DEFAULT_CAUSAL_V3_WEIGHTS_URL;
  const fetchFn = options.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') {
    throw new Error('Causal V3 loader: no fetch implementation available');
  }
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_CAUSAL_V3_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Causal V3 weights HTTP ${response.status}`);
    }
    const json: unknown = await response.json();
    return parseVisemeCausalV3Weights(json);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
