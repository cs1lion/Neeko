# Counterexample CE-04 — Webhook Verifiers Fail-Open on Empty / Whitespace Secret

- **Linked Invariant**: `INV-05`
- **Discovered On**: `main@a2605da` (`apps/gateway/src/webhook-verify.ts`)
- **Severity**: **High** (authentication bypass if an operator or deployment leaves a webhook secret empty/whitespace)
- **Status**: **FIXED & REGRESSION-LOCKED**

## 1. Trigger Sequence & Minimal Reproduction
1. Compute `forgedGh = 'sha256=' + HMAC_SHA256('', body)` (and similarly for `verifyMcpHostSignature` with empty key `''`, or whitespace `'   '` for `verifyEmailWebhookSecret`).
2. Call `verifyGitHubSignature256(body, forgedGh, '')`.
3. **Pre-fix observation on `a2605da`**:
   - Returned `true` (authentication accepted using empty HMAC key `''`).

## 2. Root Cause
Unlike `apps/mcp-host/src/auth.ts` (`verifyHostBearer`), which explicitly trims and rejects empty secrets fail-closed, `verifyGitHubSignature256`, `verifyEmailWebhookSecret`, and `verifyMcpHostSignature` passed `secret` directly to `crypto.createHmac('sha256', secret)` or `sha256(secret)` without checking `!secret || secret.trim().length === 0`.

## 3. Root-Cause Fix
Added `if (!secret || secret.trim().length === 0) return false;` at the entry of all three verification functions in `apps/gateway/src/webhook-verify.ts`.

## 4. Verification
- Live Vitest regression: `tests/regression/system-invariants.test.ts` (`INV-05 (CE-04)` — tests `''`, `'   '`, `'\t\n'` across all 3 webhook verifiers + `verifyHostBearer`, all fail closed).
- Existing suite `apps/gateway/src/__tests__/mcp-callback.test.ts` (9/9 PASS).
