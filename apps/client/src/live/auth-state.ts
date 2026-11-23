import type { AuthStatus } from '@neeko/protocol';

export interface AuthGateState {
  readonly gateLocked: boolean;
  readonly authRequired: boolean;
}

export function resolveInitialAuthGate(status: AuthStatus | null): AuthGateState {
  if (!status || !status.authRequired) {
    return {
      gateLocked: false,
      authRequired: false,
    };
  }
  return {
    gateLocked: !status.authenticated,
    authRequired: true,
  };
}

export function extractCallIdFromSearch(search: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const val = params.get('callId')?.trim();
  return val && val.length > 0 ? val : null;
}
