import type {
  EmotionMomentType,
  SimulateEventRequest,
} from '@neeko/protocol';
import type { SocketLike } from './connection-machine.js';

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
  ws.addEventListener('close', () => adapter.onclose?.());
  ws.addEventListener('error', () => adapter.onerror?.());

  return adapter;
}

export async function postSimulateEvent(req: SimulateEventRequest): Promise<void> {
  const res = await fetch('/api/events/simulate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Emotion debug API failed (${res.status})`);
  }
}
