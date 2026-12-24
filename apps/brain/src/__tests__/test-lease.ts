/**
 * Test-only lease fixture.
 *
 * Production Brain workers acquire worker_lease in BrainCore.start(). Unit tests
 * that exercise BrainStore/remote-task writes directly must take an explicit
 * test-scoped lease rather than relying on a production bypass switch.
 */
export const TEST_LEASE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

type TestLeaseStore = {
  acquireLease(ownerPid: string, ttlMs: number): string | null;
  claimActiveRemoteTaskLeases?(ttlMs?: number): number;
};

export function acquireTestLease(store: TestLeaseStore, ownerPid = 'test-worker'): string {
  const leaseId = store.acquireLease(ownerPid, TEST_LEASE_TTL_MS);
  if (!leaseId) {
    throw new Error('Unable to acquire test worker lease');
  }
  store.claimActiveRemoteTaskLeases?.(TEST_LEASE_TTL_MS);
  return leaseId;
}