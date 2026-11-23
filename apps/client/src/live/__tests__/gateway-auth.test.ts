import { describe, expect, it, vi } from 'vitest';
import { extractCallIdFromSearch, resolveInitialAuthGate } from '../auth-state.js';
import {
  fetchAuthStatus,
  postDebugEmotion,
  postOwnerLogin,
  postSimulateEvent,
} from '../gateway-client.js';

describe('Step 4 T5A — Client Auth Gate, CSRF header & ?callId= deep-link', () => {
  it('attaches X-Neeko-Client: 1 and credentials: same-origin on Gateway API writes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, authenticated: true, authRequired: true, debugRoutesEnabled: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      await postSimulateEvent({ scenario: 'proactive_call', bypassCooldown: true });
      await postDebugEmotion({ action: 'reset' });
      const loginRes = await postOwnerLogin('super-secret-owner-token-24chars');

      expect(loginRes.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      for (const [, init] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
        expect(init.credentials).toBe('same-origin');
        const headers = init.headers as Record<string, string>;
        expect(headers['x-neeko-client']).toBe('1');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('silently returns null when /api/auth/me is unreachable so Step 2 offline mode stays intact', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    const status = await fetchAuthStatus(fetchMock as unknown as typeof fetch);
    expect(status).toBeNull();
    expect(resolveInitialAuthGate(null)).toEqual({
      gateLocked: false,
      authRequired: false,
    });
    expect(
      resolveInitialAuthGate({
        authenticated: false,
        authRequired: true,
        debugRoutesEnabled: false,
      }),
    ).toEqual({
      gateLocked: true,
      authRequired: true,
    });
    expect(
      resolveInitialAuthGate({
        authenticated: true,
        authRequired: true,
        debugRoutesEnabled: false,
      }),
    ).toEqual({
      gateLocked: false,
      authRequired: true,
    });
  });

  it('extracts callId cleanly from URL search without requiring secrets in URL', () => {
    expect(extractCallIdFromSearch('?callId=call_abc_123')).toBe('call_abc_123');
    expect(extractCallIdFromSearch('?foo=bar')).toBeNull();
    expect(extractCallIdFromSearch('')).toBeNull();
  });
});
