# Counterexample CE-05 — Crash-Restart Hot-State Checkpoint Drift (`hot_state.sqlite` vs. `mood_state.json`)

- **Linked Invariant**: `INV-07`
- **Discovered On**: `main@a2605da` (`packages/memory/src/memory-store.ts`)
- **Severity**: **Medium** (persistent divergence between SQLite WAL authority and human-readable JSON snapshots even after a subsequent graceful shutdown)
- **Status**: **FIXED & REGRESSION-LOCKED**

## 1. Trigger Sequence & Minimal Reproduction
1. Process 1 initializes `FileMemoryStore`, writes `valence = 0.42` via `saveMoodState(updated, 'evt_crash_1')` (persisted to `hot_state.sqlite` WAL, `moodStateDirty = true`), and exits ungracefully (`close({ exportSnapshots: false })`, simulating SIGKILL/crash). `mood_state.json` on disk remains at initial `0.25`.
2. Process 2 starts (`init()`), reads `valence = 0.42` from `hot_state.sqlite` WAL, receives no new mood writes, and performs a **graceful** shutdown (`close({ exportSnapshots: true })`).
3. **Pre-fix observation on `a2605da`**:
   - Reading `mood_state.json` after Process 2's graceful shutdown still yielded **`0.25`** instead of `0.42` (`AssertionError: expected 0.25 to be close to 0.42`).

## 2. Root Cause
In `FileMemoryStore.init()`, booting from existing `hot_state.sqlite` WAL rows (`walPast !== null` / `walMood !== null`) populated in-memory caches while leaving `this.pastMessagesDirty = false` and `this.moodStateDirty = false`. Consequently, `exportHotStateSnapshots(false)` during graceful `close()` skipped exporting, leaving stale pre-crash JSON snapshots on disk indefinitely until a new write occurred.

## 3. Root-Cause Fix
In `packages/memory/src/memory-store.ts` (`init()`), mark `this.pastMessagesDirty = true` when booting from `walPast !== null` and `this.moodStateDirty = true` when booting from `walMood !== null`. Zero hot-path latency impact (`chaos p99 = 7.98ms <= 50ms`), and the next Dreaming checkpoint or graceful `close()` reconciles the JSON snapshot with SQLite WAL.

## 4. Verification
- Live Vitest regression: `tests/regression/system-invariants.test.ts` (`INV-07` — PASS).
- Full `packages/memory/src/__tests__/memory.test.ts` (11/11 PASS) & `verify:all` chaos/memory pillars (PASS).
