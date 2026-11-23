import type { BrainWakeController } from '@neeko/protocol';

/**
 * Default Step 3 wake controller for local development.
 * Future InstaBox deployments swap this with an InstaBox public-port/exec wake adapter.
 */
export class LocalWakeController implements BrainWakeController {
  public readonly controllerId = 'local-noop-wake';

  public async ensureAwake(): Promise<void> {
    // Local Brain process is already reachable directly; no VM wake needed.
  }
}
