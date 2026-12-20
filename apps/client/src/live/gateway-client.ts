import {
  AuthStatusSchema,
  DeskBriefResponseSchema,
  LlmModelSelectionStateSchema,
  type AuthStatus,
  type DeskBriefResponse,
  type EmotionMomentType,
  type LlmModelSelectionState,
  type SimulateEventRequest,
} from '@neeko/protocol';
import type { SocketLike } from './connection-machine.js';
import {
  parseSelfAwarenessView,
  type SelfAwarenessView,
} from './self-awareness-types.js';

export type {
  IdeaNote,
  IdeaOrigin,
  IdeaStatus,
  IntrospectionContext,
  IntrospectionMoment,
  MoodResidue,
  ProactiveGateReason,
  ProactiveGateResult,
  ProactiveGateStatus,
  ProfileHistoryEntry,
  ProfileHistorySource,
  SelfAwarenessView,
  SelfProfile,
  SelfProfileAxis,
  SelfProfileEntry,
  SelfProfileEntrySource,
} from './self-awareness-types.js';
export {
  SELF_PROFILE_AXES,
  groupProfileEntriesByAxis,
  parseSelfAwarenessView,
} from './self-awareness-types.js';

export function buildRelativeWsUrl(path = '/ws'): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${path}`;
}

export function createBrowserSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  const adapter: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data: string) {
      ws.send(data);
    },
    close() {
      ws.close();
    },
  };

  ws.addEventListener('open', () => adapter.onopen?.());
  ws.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') {
      adapter.onmessage?.({ data: ev.data });
    }
  });
  ws.addEventListener('close', (ev) => adapter.onclose?.({ code: ev.code, reason: ev.reason }));
  ws.addEventListener('error', () => adapter.onerror?.());

  return adapter;
}

export async function fetchAuthStatus(
  fetchImpl: typeof fetch = fetch,
): Promise<AuthStatus | null> {
  try {
    const res = await fetchImpl('/api/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!res.ok) {
      return null;
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      return null;
    }
    const json = (await res.json()) as unknown;
    const parsed = AuthStatusSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function postOwnerLogin(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { readonly ok: true; readonly status: AuthStatus }
  | { readonly ok: false; readonly rateLimited: boolean; readonly error: string }
> {
  const res = await fetchImpl('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-neeko-client': '1',
    },
    body: JSON.stringify({ token }),
  });

  if (res.status === 429) {
    return {
      ok: false,
      rateLimited: true,
      error: '口令错误次数过多，请 15 分钟后再试',
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      rateLimited: false,
      error: '口令无效，请核对 NEEKO_OWNER_TOKEN',
    };
  }

  const raw = (await res.json()) as unknown;
  const parsed = AuthStatusSchema.safeParse(raw);
  return {
    ok: true,
    status: parsed.success
      ? parsed.data
      : { authenticated: true, authRequired: true, debugRoutesEnabled: false },
  };
}

export async function postOwnerLogout(fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'x-neeko-client': '1',
    },
  });
}

export async function postSimulateEvent(req: SimulateEventRequest): Promise<void> {
  const res = await fetch('/api/events/simulate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-neeko-client': '1',
    },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(`Simulate API failed (${res.status})`);
  }
}

export async function postDebugEmotion(payload: {
  action: 'trigger_moment' | 'fast_forward_decay' | 'reset';
  momentType?: EmotionMomentType;
}): Promise<void> {
  const res = await fetch('/api/debug/emotion', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-neeko-client': '1',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Emotion debug API failed (${res.status})`);
  }
}

export async function fetchDeskBrief(
  fetchImpl: typeof fetch = fetch,
): Promise<DeskBriefResponse | null> {
  try {
    const res = await fetchImpl('/api/room/desk-brief', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return null;
    const json = (await res.json()) as unknown;
    const parsed = DeskBriefResponseSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function fetchSelfAwareness(
  fetchImpl: typeof fetch = fetch,
): Promise<SelfAwarenessView | null> {
  try {
    const res = await fetchImpl('/api/room/self-awareness', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return null;
    const json = (await res.json()) as unknown;
    return parseSelfAwarenessView(json);
  } catch {
    return null;
  }
}

export async function fetchLlmModels(
  fetchImpl: typeof fetch = fetch,
): Promise<LlmModelSelectionState | null> {
  try {
    const res = await fetchImpl('/api/models', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return null;
    const json = (await res.json()) as unknown;
    const parsed = LlmModelSelectionStateSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function selectLlmModel(
  model: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmModelSelectionState> {
  const res = await fetchImpl('/api/models', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-neeko-client': '1',
    },
    body: JSON.stringify({ model }),
  });
  if (!res.ok) {
    throw new Error(`Model selection API failed (${res.status})`);
  }
  const json = (await res.json()) as unknown;
  return LlmModelSelectionStateSchema.parse(json);
}
