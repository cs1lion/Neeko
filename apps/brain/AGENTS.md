# apps/brain/AGENTS.md — Always-On Brain, SQLite & Bridge Lessons

Scope: Reusable runtime & testing gotchas for `@neeko/brain` and `@neeko/gateway` bridges (Node 22 `node:sqlite`, lease concurrency, HTTP/WS lifecycle). For global monorepo rules and green gates, see root `AGENTS.md`.

## Reusable Engineering Lessons

1. **Deterministic FIFO Tie-Breaking & Brain-Clock Scheduling**: Always pair SQLite time-ordered queue/log queries with `rowid` tie-breakers (`ORDER BY created_at ASC, rowid ASC`) so same-millisecond or `FixedClock` events preserve exact insertion order. Default internal scheduling columns (`available_at`) to Brain's own `Clock` rather than external sender `timestamp`s, preventing clock skew between Gateway/webhooks and Brain from stranding events in the future.

2. **Non-Poisoning Fenced Serialization & Atomic Approval CAS**: Serialize `flush()`, `tick()`, and debug mood mutations through a non-poisoning promise chain (`next.then(() => undefined, () => undefined)`), gate `tick()` on `renewLease()`, and keep `emitDeltas()` outside the event-completion `try/catch` so listener errors never wedge `stop()` or re-trigger retries. Enforce SQL CAS (`WHERE status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`) on both approve and reject, wrap external `execute()` calls in `try/catch` finalizing to `failed`, and mark leftover `executing` approvals as `failed (interrupted_during_execution)` on startup without replaying.

3. **Keep-Alive / Windows Teardown & Snapshot WS Waiters**: Pair `http.Server.close()` with `closeIdleConnections()` + `closeAllConnections()` and `ws.terminate()` across `wss.clients` so pooled `fetch()` keep-alive sockets exit tests immediately; on Windows `tsx` supervisors, trigger Brain's graceful lease release over authenticated HTTP before tree-killing lingering PIDs (`taskkill /T /F`). In async WS test collectors, iterate a snapshot (`[...waiters]`) instead of `while (waiters.length > 0)` when non-matching callbacks re-register themselves.
