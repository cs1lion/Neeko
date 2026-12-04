import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type VoiceBodyState,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveConnectionMachine, type SocketLike } from '../../live/connection-machine.js';
import { VoiceWsClient, type BinarySocketLike } from '../../live/voice-ws-client.js';
import { createSceneBridge, syncVoiceLipSyncInputs } from '../../scene/scene-bridge.js';
import { VoiceSessionController } from '../voice-session-controller.js';

const SAMPLE_MANIFEST = [
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞，我马上看看……',
    durationMs: 1902,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm',
    byteLength: 4800,
  },
];

function makePcm(value = 1000, samples = 240): Uint8Array {
  const arr = new Int16Array(samples);
  arr.fill(value);
  return new Uint8Array(arr.buffer);
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();

  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatch(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn({ type });
    }
  }

  public listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
}

function createFakeStream(): { stream: MediaStream; tracks: FakeTrack[] } {
  const track: FakeTrack = { stop: vi.fn() };
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, tracks: [track] };
}

function setupBrowserGlobals(options: {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  wakeLockRequest?: () => Promise<WakeLockSentinel>;
  audioContextResume?: () => Promise<void>;
  initialAudioState?: AudioContextState;
  videoReadyWidth?: number;
}) {
  const winTarget = new FakeEventTarget();
  const docTarget = new FakeEventTarget();
  const createdVideos: Array<{
    srcObject: unknown;
    playsInline: boolean;
    muted: boolean;
    autoplay: boolean;
    videoWidth: number;
    videoHeight: number;
    readyState: number;
    style: { cssText: string };
    setAttribute: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
  }> = [];

  const createdContexts: Array<{
    sampleRate: number;
    state: AudioContextState;
    destination: object;
    audioWorklet: { addModule: ReturnType<typeof vi.fn> };
    resume: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    createAnalyser: () => AnalyserNode;
    createMediaStreamSource: () => MediaStreamAudioSourceNode;
  }> = [];

  const createdWorkletNodes: Array<{
    name: string;
    port: {
      onmessage: ((ev: { data: unknown }) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
    };
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  class FakeAudioContext {
    public sampleRate = 48_000;
    public state: AudioContextState = options.initialAudioState ?? 'running';
    public destination = {};
    public audioWorklet = {
      addModule: vi.fn(async () => {}),
    };
    public resume = vi.fn(async () => {
      if (options.audioContextResume) {
        await options.audioContextResume();
      }
      this.state = 'running';
    });
    public close = vi.fn(async () => {
      this.state = 'closed';
    });

    constructor() {
      createdContexts.push(this);
    }

    public createAnalyser(): AnalyserNode {
      return {
        fftSize: 256,
        smoothingTimeConstant: 0.65,
        frequencyBinCount: 128,
        connect: vi.fn(),
        disconnect: vi.fn(),
        getByteFrequencyData: vi.fn(),
      } as unknown as AnalyserNode;
    }

    public createMediaStreamSource(): MediaStreamAudioSourceNode {
      return {
        connect: vi.fn(),
        disconnect: vi.fn(),
      } as unknown as MediaStreamAudioSourceNode;
    }
  }

  class FakeAudioWorkletNode {
    public port = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      postMessage: vi.fn(),
    };
    public connect = vi.fn();
    public disconnect = vi.fn();

    constructor(_ctx: unknown, public readonly name: string) {
      createdWorkletNodes.push(this);
    }
  }

  const fakeDocument = {
    visibilityState: 'visible' as DocumentVisibilityState,
    hidden: false,
    body: {
      appendChild: vi.fn(),
    },
    addEventListener: (type: string, fn: (ev?: unknown) => void) => docTarget.addEventListener(type, fn),
    removeEventListener: (type: string, fn: (ev?: unknown) => void) =>
      docTarget.removeEventListener(type, fn),
    createElement: (tag: string) => {
      if (tag === 'video') {
        const videoTarget = new FakeEventTarget();
        const video = {
          srcObject: null as unknown,
          playsInline: false,
          muted: false,
          autoplay: false,
          videoWidth: options.videoReadyWidth ?? 640,
          videoHeight: options.videoReadyWidth === 0 ? 0 : 480,
          readyState: options.videoReadyWidth === 0 ? 0 : 4,
          style: { cssText: '' },
          setAttribute: vi.fn(),
          play: vi.fn(async () => {}),
          remove: vi.fn(),
          addEventListener: (type: string, fn: () => void) => videoTarget.addEventListener(type, fn),
          removeEventListener: (type: string, fn: () => void) =>
            videoTarget.removeEventListener(type, fn),
        };
        createdVideos.push(video);
        return video;
      }
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: vi.fn() }),
          toBlob: (cb: (b: Blob | null) => void) =>
            cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })),
        };
      }
      return {};
    },
  };

  const fakeWindow = {
    isSecureContext: true,
    AudioContext: FakeAudioContext,
    addEventListener: (type: string, fn: (ev?: unknown) => void) => winTarget.addEventListener(type, fn),
    removeEventListener: (type: string, fn: (ev?: unknown) => void) =>
      winTarget.removeEventListener(type, fn),
  };

  const fakeNavigator: Record<string, unknown> = {
    mediaDevices: {
      getUserMedia: vi.fn(options.getUserMedia),
    },
  };
  if (options.wakeLockRequest) {
    fakeNavigator.wakeLock = { request: vi.fn(options.wakeLockRequest) };
  }

  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('navigator', fakeNavigator);
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);

  return {
    winTarget,
    docTarget,
    fakeDocument,
    createdVideos,
    createdContexts,
    createdWorkletNodes,
  };
}

describe('VoiceSessionController — Lifecycle, Races, Barge-In, Epoch & Turn Control', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('aborts startCall mid-getUserMedia and mid-requestWakeLock when stopCall runs, stopping tracks and never opening WS', async () => {
    const gumGate = deferred<MediaStream>();
    const wakeGate = deferred<WakeLockSentinel>();
    const fakeMic1 = createFakeStream();
    const fakeMic2 = createFakeStream();
    const wakeRelease = vi.fn(async () => {});
    let gumCount = 0;

    const env = setupBrowserGlobals({
      getUserMedia: () => {
        gumCount += 1;
        return gumCount === 1 ? gumGate.promise : Promise.resolve(fakeMic2.stream);
      },
      wakeLockRequest: () => wakeGate.promise,
    });

    const sockets: BinarySocketLike[] = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      createVoiceSocket: () => {
        const sock: BinarySocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: vi.fn(),
          close: vi.fn(),
        };
        sockets.push(sock);
        return sock;
      },
    });

    const p1 = controller.startCall();
    controller.stopCall({ skipBye: true });
    gumGate.resolve(fakeMic1.stream);
    const r1 = await p1;
    expect(r1.ok).toBe(false);
    expect(fakeMic1.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(0);
    expect(env.docTarget.listenerCount('visibilitychange')).toBe(0);
    expect(env.winTarget.listenerCount('pagehide')).toBe(0);

    const p2 = controller.startCall();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    controller.stopCall({ skipBye: true });
    wakeGate.resolve({ release: wakeRelease } as unknown as WakeLockSentinel);
    const r2 = await p2;
    expect(r2.ok).toBe(false);
    expect(fakeMic2.tracks[0]!.stop).toHaveBeenCalled();
    expect(wakeRelease).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(0);
    expect(env.docTarget.listenerCount('visibilitychange')).toBe(0);
    controller.dispose();
  });

  it('guards toggleCamera against double-tap/stopCamera races, clears preview/hint on stopCamera, and blocks stale snapVisionFrame', async () => {
    const camGate = deferred<MediaStream>();
    const camStream = createFakeStream();

    const env = setupBrowserGlobals({
      getUserMedia: () => camGate.promise,
    });

    const sentFrames: unknown[] = [];
    const controller = new VoiceSessionController({ wsUrl: 'wss://neeko.example.com/ws/voice' });
    const internal = controller as unknown as {
      wsClient: {
        isConnected: () => boolean;
        sendVisionUp: (...args: unknown[]) => void;
        disconnect: () => void;
      } | null;
      updateState: (p: { visionPreviewUrl?: string | null; visionHint?: string | null }) => void;
    };
    internal.wsClient = {
      isConnected: () => true,
      sendVisionUp: (...args: unknown[]) => sentFrames.push(args),
      disconnect: vi.fn(),
    };

    const t1 = controller.toggleCamera(true);
    const t2 = controller.toggleCamera(true);
    expect((navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);

    controller.stopCall({ skipBye: true });
    camGate.resolve(camStream.stream);
    await Promise.all([t1, t2]);

    expect(camStream.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(controller.getState().cameraActive).toBe(false);
    expect(controller.getState().visionPreviewUrl).toBeNull();
    expect(controller.getState().visionHint).toBeNull();
    expect(env.createdVideos).toHaveLength(0);

    const camStream2 = createFakeStream();
    internal.wsClient = {
      isConnected: () => true,
      sendVisionUp: (...args: unknown[]) => sentFrames.push(args),
      disconnect: vi.fn(),
    };
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      camStream2.stream,
    );
    await controller.toggleCamera(true);
    expect(controller.getState().cameraActive).toBe(true);
    await vi.waitFor(() => expect(sentFrames).toHaveLength(1));
    expect(controller.getState().visionPreviewUrl).toMatch(/^data:image\/jpeg;base64,/);

    await controller.toggleCamera(false);
    expect(camStream2.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(env.createdVideos[0]!.remove).toHaveBeenCalled();
    expect(controller.getState().cameraActive).toBe(false);
    expect(controller.getState().visionPreviewUrl).toBeNull();
    expect(controller.getState().visionHint).toBeNull();

    const camStream3 = createFakeStream();
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      camStream3.stream,
    );
    await controller.toggleCamera(true);
    await vi.waitFor(() => expect(sentFrames).toHaveLength(2));
    const countBefore = sentFrames.length;
    const origCreateElement = env.fakeDocument.createElement;
    const blobGate = deferred<Blob | null>();
    env.fakeDocument.createElement = (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: vi.fn() }),
          toBlob: (cb: (b: Blob | null) => void) => {
            void blobGate.promise.then(cb);
          },
        };
      }
      return origCreateElement(tag);
    };
    const snapPromise = controller.snapVisionFrame({ manual: true });
    await controller.toggleCamera(false);
    blobGate.resolve(new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' }));
    expect(await snapPromise).toBe(false);
    expect(sentFrames).toHaveLength(countBefore);
    controller.dispose();
  });

  it('releases mic, camera, WakeLock, and WS on visibilitychange(hidden) and pagehide, and resumes suspended AudioContext on visible', async () => {
    const micStream = createFakeStream();
    const camStream = createFakeStream();
    const wakeRelease = vi.fn(async () => {});
    const sockets: BinarySocketLike[] = [];

    let callIdx = 0;
    const env = setupBrowserGlobals({
      getUserMedia: async () => {
        callIdx += 1;
        return callIdx === 1 ? micStream.stream : camStream.stream;
      },
      wakeLockRequest: async () => ({ release: wakeRelease }) as unknown as WakeLockSentinel,
    });

    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      createVoiceSocket: () => {
        const sock: BinarySocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: vi.fn(),
          close: vi.fn(),
        };
        sockets.push(sock);
        return sock;
      },
    });

    const startPromise = controller.startCall();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({
      data: JSON.stringify({
        type: 'voice.ready',
        sessionId: 'vs_bg',
        activeTurnId: 0,
        ttsSampleRateHz: 24_000,
        budgetRemainingCny: 40,
        vadProfile: 'headset',
        contextStatus: 'loaded',
      }),
    });
    await startPromise;
    await controller.toggleCamera(true);

    env.createdContexts[0]!.state = 'suspended';
    env.fakeDocument.visibilityState = 'visible';
    env.fakeDocument.hidden = false;
    env.docTarget.dispatch('visibilitychange');
    await Promise.resolve();
    expect(env.createdContexts[0]!.resume).toHaveBeenCalled();

    env.fakeDocument.visibilityState = 'hidden';
    env.fakeDocument.hidden = true;
    env.docTarget.dispatch('visibilitychange');

    expect(micStream.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(camStream.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(wakeRelease).toHaveBeenCalledTimes(2);
    expect(sockets[0]!.close).toHaveBeenCalledWith(1000, 'user_hangup');
    expect(controller.getState().status).toBe('idle');
    expect(controller.getState().cameraActive).toBe(false);

    const mic2 = createFakeStream();
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      mic2.stream,
    );
    const p2 = controller.startCall();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.onopen?.();
    sockets[1]!.onmessage?.({
      data: JSON.stringify({
        type: 'voice.ready',
        sessionId: 'vs_ph',
        activeTurnId: 0,
        ttsSampleRateHz: 24_000,
        budgetRemainingCny: 40,
        vadProfile: 'headset',
        contextStatus: 'loaded',
      }),
    });
    await p2;

    env.winTarget.dispatch('pagehide');
    expect(mic2.tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(sockets[1]!.close).toHaveBeenCalledWith(1000, 'user_hangup');
    expect(controller.getState().status).toBe('idle');
    controller.dispose();
  });

  it('prevents double-increment on rapid consecutive barge-ins + late voice.turn_aborted so subsequent turns are never muted', async () => {
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      fetchFn: (async () =>
        new Response(makePcm(1000, 200).slice().buffer, { status: 200 })) as typeof fetch,
    });
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleDownlinkAudio: (turnId: number, pcm: Uint8Array) => void;
      playbackNode: { port: { postMessage: (msg: unknown) => void } } | null;
      wsClient: {
        isConnected: () => boolean;
        sendControl: (m: VoiceClientMessage) => void;
        disconnect: () => void;
      } | null;
    };
    const sent: VoiceClientMessage[] = [];
    internal.playbackNode = { port: { postMessage: vi.fn() } };
    internal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => sent.push(m),
      disconnect: vi.fn(),
    };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_bi',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 50,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '第一句',
    });
    internal.handleDownlinkAudio(1, makePcm(1200, 240));
    expect(controller.turnBus.getCurrentTurnId()).toBe(1);

    // Two rapid local barge-ins seal turn 1 WITHOUT guessing past the gateway.
    controller.triggerBargeIn();
    controller.triggerBargeIn();
    expect(controller.turnBus.getCurrentTurnId()).toBe(1);
    expect(controller.turnBus.getAbortedUpToTurnId()).toBe(1);

    // Gateway echo of the same barge-in is idempotently ignored (turn 1 already sealed).
    internal.handleServerMessage({ type: 'voice.turn_aborted', turnId: 1, reason: 'barge_in' });
    expect(controller.turnBus.getCurrentTurnId()).toBe(1);

    // The gateway's next legitimate turn (2) must NOT be fenced away — this is the
    // regression the old `assistantTurnId += 1` guessing caused.
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 2,
      seq: 0,
      textDelta: '第二轮正常回复',
    });
    expect(controller.getState().status).toBe('speaking');
    expect(controller.getState().lastCaption).toBe('Neeko: 第二轮正常回复');

    // Late duplicate from the sealed turn 1 is still dropped.
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 1,
      textDelta: '迟到包',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 第二轮正常回复');

    // Server aborts the live turn 5 → adopt the authoritative turn 6.
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 5,
      seq: 0,
      textDelta: '第五轮',
    });
    internal.handleServerMessage({ type: 'voice.turn_aborted', turnId: 5, reason: 'budget_limit' });
    expect(controller.turnBus.getCurrentTurnId()).toBe(6);
    expect(controller.getState().status).toBe('listening');
    controller.dispose();
  });

  it('isolates reconnect playbackEpoch against stale worklet progress and sends fresh helloPayload via VoiceWsClient', async () => {
    vi.useFakeTimers();
    const sockets: BinarySocketLike[] = [];
    const sentPayloads: string[] = [];

    let currentProfile: 'headset' | 'speaker' = 'headset';
    let currentBody: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 1 };

    const wsClient = new VoiceWsClient({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      getHelloPayload: () => ({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: currentProfile,
        mode: 'vad',
        bodyState: currentBody,
      }),
      createSocket: () => {
        const sock: BinarySocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: (d) => {
            if (typeof d === 'string') sentPayloads.push(d);
          },
          close: vi.fn(),
        };
        sockets.push(sock);
        return sock;
      },
    });

    wsClient.connect();
    sockets[0]!.onopen?.();
    expect(JSON.parse(sentPayloads[0]!)).toMatchObject({
      type: 'voice.hello',
      vadProfile: 'headset',
      bodyState: { posture: 'stand', outfit: 'work' },
    });

    currentProfile = 'speaker';
    currentBody = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 5 };
    sockets[0]!.onclose?.({ code: 1006, reason: 'network_drop' });
    vi.advanceTimersByTime(1_500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.onopen?.();
    expect(JSON.parse(sentPayloads[1]!)).toMatchObject({
      type: 'voice.hello',
      vadProfile: 'speaker',
      bodyState: { posture: 'sit', outfit: 'off_duty' },
    });
    wsClient.disconnect(true);
    vi.useRealTimers();

    const workletPath = path.resolve(
      __dirname,
      '../../../public/worklets/voice-playback-processor.js',
    );
    const code = await fs.readFile(workletPath, 'utf8');
    let registeredClass: {
      new (): {
        port: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
        process(inputs: unknown[], outputs: Float32Array[][]): boolean;
      };
    } | null = null;
    const workletPosted: Array<{ type: string; turnId: number; epoch: number; playing: boolean }> = [];
    class FakeAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: (msg: unknown) => {
          workletPosted.push(msg as { type: string; turnId: number; epoch: number; playing: boolean });
        },
      };
    }
    const ctx = vm.createContext({
      sampleRate: 48_000,
      AudioWorkletProcessor: FakeAudioWorkletProcessor,
      registerProcessor: (_n: string, cls: typeof registeredClass) => {
        registeredClass = cls;
      },
      Float32Array,
      Int16Array,
      Math,
    });
    vm.runInContext(code, ctx);
    const proc = new registeredClass!();
    proc.port.onmessage?.({
      data: { type: 'enqueue', turnId: 5, epoch: 1, pcm24Buffer: makePcm(4000, 12_000).slice().buffer },
    });
    const out = new Float32Array(128);
    for (let i = 0; i < 100; i += 1) proc.process([], [[out]]);
    expect(workletPosted.some((m) => m.turnId === 5 && m.epoch === 1)).toBe(true);

    const postedToWorklet: Array<{ type?: string; turnId?: number; epoch?: number }> = [];
    const controller = new VoiceSessionController({ wsUrl: 'wss://neeko.example.com/ws/voice' });
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleWorkletPlaybackProgress: (
        turnId: number,
        playedMs: number,
        playing: boolean,
        epoch?: number,
      ) => void;
      assistantTurnId: number;
      playbackEpoch: number;
      playbackNode: { port: { postMessage: (msg: unknown) => void } } | null;
    };
    internal.playbackNode = {
      port: { postMessage: (msg) => postedToWorklet.push(msg as { type?: string; turnId?: number; epoch?: number }) },
    };
    controller.turnBus.advanceTurn(5);
    internal.playbackEpoch = 1;

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_reconn',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 42,
      vadProfile: 'speaker',
      contextStatus: 'loaded',
    });
    expect(internal.playbackEpoch).toBe(2);
    expect(controller.turnBus.getCurrentTurnId()).toBe(0);
    expect(postedToWorklet.some((m) => m.type === 'clear' && m.turnId === 0)).toBe(true);

    internal.handleWorkletPlaybackProgress(5, 800, true, 1);
    expect(controller.turnBus.getCurrentTurnId()).toBe(0);

    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '重连后第一句',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 重连后第一句');
    controller.dispose();
  });

  it('recovers from speaking -> listening on recoverable Fish 402 voice.error, preserves text caption, and releases 60fps lock', () => {
    const emotion = createInitialEmotionState('2026-11-26T08:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);
    const runtime = bridge.runtime;
    const toasts: string[] = [];

    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onErrorToast: (m) => toasts.push(m),
      onDirective: (ev) => runtime.choreography.applyDirective(ev),
      onWaitingTtsChange: (w) => runtime.choreography.setWaitingForTts(w),
      onBargeInChoreography: (t) => runtime.choreography.onBargeIn(t),
    });

    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
    };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_402',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 30,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    internal.handleServerMessage({
      type: 'voice.assistant.filler',
      turnId: 1,
      fillerId: 'confirm_01',
      text: '好嘞，',
      directive: { mood: 'happy', motion: 'nod_once' },
      audioUrl: '/audio/fillers/confirm_01.pcm',
    });
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '已经帮你查到结果啦',
    });

    runtime.step(1 / 60, bridge.inputs);
    expect(runtime.frame.wantsHighFps).toBe(true);
    expect(controller.getState().status).toBe('speaking');

    internal.handleServerMessage({
      type: 'voice.error',
      code: 'TTS_STREAM_ERROR',
      message: 'Fish TTS WS HTTP 402 payment required',
      recoverable: true,
    });

    expect(toasts.at(-1)).toBe('语音合成额度已用尽或暂不可用，已保留文字回复');
    expect(controller.getState().status).toBe('listening');
    expect(controller.getState().waitingForTts).toBe(false);
    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，已经帮你查到结果啦');
    runtime.step(1 / 60, bridge.inputs);
    expect(runtime.frame.choreography.waitingForTts).toBe(false);
    expect(runtime.frame.choreography.motionSlot).toBeNull();

    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 2,
      seq: 0,
      textDelta: '下一轮也正常',
    });
    expect(controller.getState().status).toBe('speaking');
    expect(controller.getState().lastCaption).toBe('Neeko: 下一轮也正常');
    controller.dispose();
  });

  it('isolates lastCaption across turns without ASR/filler, clears lastCaption & port.onmessage on stopCall, and disposes stitcher on dispose()', () => {
    const controller = new VoiceSessionController({ wsUrl: 'wss://neeko.example.com/ws/voice' });
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      captureNode: { port: { onmessage: ((ev: unknown) => void) | null }; disconnect: () => void } | null;
      playbackNode: { port: { onmessage: ((ev: unknown) => void) | null; postMessage: (d: unknown) => void }; disconnect: () => void } | null;
    };

    const capturePort = { onmessage: vi.fn() as ((ev: unknown) => void) | null };
    const playbackPort = {
      onmessage: vi.fn() as ((ev: unknown) => void) | null,
      postMessage: vi.fn(),
    };
    internal.captureNode = { port: capturePort, disconnect: vi.fn() };
    internal.playbackNode = { port: playbackPort, disconnect: vi.fn() };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_cap',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 40,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '第一轮回复',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 第一轮回复');

    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 2,
      seq: 0,
      textDelta: '后台任务完成啦',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 后台任务完成啦');

    controller.stopCall({ skipBye: true });
    expect(controller.getState().lastCaption).toBeNull();
    expect(capturePort.onmessage).toBeNull();
    expect(playbackPort.onmessage).toBeNull();

    controller.dispose();
    expect(controller.stitcher.getWarmupProgress().state).toBe('disabled');
  });

  it('keeps speaking until playback drains after turn_end, resets assistantTurnId on voice.ready, and exits thinking on empty ASR', () => {
    const controller = new VoiceSessionController({ wsUrl: 'wss://neeko.example.com/ws/voice' });
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleWorkletPlaybackProgress: (turnId: number, playedMs: number, playing: boolean) => void;
    };

    controller.turnBus.advanceTurn(5);
    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_new',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 40,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });
    expect(controller.turnBus.getCurrentTurnId()).toBe(0);

    internal.handleWorkletPlaybackProgress(1, 200, true);
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '还在播音中',
    });
    internal.handleServerMessage({
      type: 'voice.assistant.turn_end',
      turnId: 1,
      fullPlayedText: '还在播音中',
      truncated: false,
    });
    expect(controller.getState().status).toBe('speaking');

    internal.handleWorkletPlaybackProgress(1, 900, false);
    expect(controller.getState().status).toBe('listening');

    (controller as unknown as { updateState: (p: { status: 'thinking' }) => void }).updateState({
      status: 'thinking',
    });
    internal.handleServerMessage({
      type: 'voice.asr.transcript',
      turnId: 2,
      text: '',
      isFinal: true,
    });
    expect(controller.getState().status).toBe('listening');
  });

  it('stitches filler + text_delta in one bubble, tracks telemetry, and syncs bodyState', async () => {
    let bodyState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 4 };
    const sentControls: VoiceClientMessage[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(makePcm(1200, 400).slice().buffer, { status: 200 });
    }) as typeof fetch;

    const postedWorklet: unknown[] = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      fetchFn: fakeFetch,
      getBodyState: () => bodyState,
    });

    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleDownlinkAudio: (turnId: number, pcm: Uint8Array) => void;
      playbackNode: { port: { postMessage: (msg: unknown) => void } } | null;
      wsClient: { isConnected: () => boolean; sendControl: (m: VoiceClientMessage) => void } | null;
    };

    internal.playbackNode = {
      port: { postMessage: (msg) => postedWorklet.push(msg) },
    };
    internal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => sentControls.push(m),
    };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_1',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 48,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    bodyState = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 2 };
    controller.updateBodyState({ posture: 'sit', outfit: 'off_duty' });
    expect(sentControls.some((m) => m.type === 'voice.body_state' && m.bodyState.posture === 'sit')).toBe(
      true,
    );

    internal.handleServerMessage({
      type: 'voice.asr.transcript',
      turnId: 1,
      text: '帮我看看这个报错',
      isFinal: true,
    });
    internal.handleServerMessage({
      type: 'voice.assistant.filler',
      turnId: 1,
      fillerId: 'confirm_01',
      text: '好嘞，我马上看看……',
      directive: { mood: 'happy' },
      audioUrl: '/audio/fillers/confirm_01.pcm',
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……');
    expect(controller.getState().telemetry.fillerTriggered).toBe(true);
    expect(controller.getState().telemetry.fillerId).toBe('confirm_01');

    internal.handleServerMessage({
      type: 'voice.assistant.directive',
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { mood: 'smirk', blush: true },
      guardFlags: ['sit_posture_mutex'],
    });
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '这里少了个分号呀！',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……这里少了个分号呀！');
    expect(controller.getState().telemetry.guardFlags).toEqual(['sit_posture_mutex']);

    internal.handleDownlinkAudio(1, makePcm(3000, 480));
    expect(controller.getState().telemetry.ttsFirstPacketMs).not.toBeNull();

    internal.handleServerMessage({
      type: 'voice.assistant.turn_end',
      turnId: 1,
      fullPlayedText: '这里少了个分号呀！',
      truncated: false,
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……这里少了个分号呀！');

    controller.triggerBargeIn();
    expect(controller.getState().status).toBe('listening');
    expect(postedWorklet.some((m) => (m as { type?: string }).type === 'clear')).toBe(true);
    expect(sentControls.some((m) => m.type === 'voice.barge_in')).toBe(true);
    controller.stitcher.dispose();
  });

  it('syncVoiceLipSyncInputs feeds active voice playback into AvatarRuntime, falls back cleanly on unavailable mic, and forwards voiceTakeover', async () => {
    const emotion = createInitialEmotionState('2026-11-25T12:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);

    bridge.voiceController = {
      isPlaybackLipSyncActive: () => true,
      samplePlaybackLipSyncInto: (out: { amplitude: number; viseme: string }) => {
        out.amplitude = 0.78;
        out.viseme = 'oh';
      },
    } as unknown as VoiceSessionController;
    syncVoiceLipSyncInputs(bridge);

    expect(bridge.inputs.micActive).toBe(true);
    expect(bridge.inputs.micAmplitude).toBeCloseTo(0.78, 2);
    expect(bridge.inputs.micViseme).toBe('oh');

    bridge.runtime.step(1 / 60, bridge.inputs);
    expect(bridge.runtime.frame.activeLipSyncSource).toBe('mic');
    expect(bridge.runtime.frame.visemes.oh).toBeGreaterThan(0);

    // Fallback when mic/context is unavailable
    const toasts: string[] = [];
    const fallbackCtrl = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onErrorToast: (msg) => toasts.push(msg),
    });
    const result = await fallbackCtrl.startCall({ callId: 'call_1', inviteReason: 'CI 告警' });
    expect(result.ok).toBe(false);
    expect(fallbackCtrl.getState().status).toBe('error');
    expect(toasts).toHaveLength(1);

    // LiveConnectionMachine.sendCallResponse forwards voiceTakeover flag
    const sent: string[] = [];
    const sock: SocketLike = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (d) => sent.push(d),
      close: vi.fn(),
    };
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://127.0.0.1:4100/ws',
      createSocket: () => sock,
    });
    machine.start();
    sock.onopen?.();
    sock.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 1,
        serverEpoch: 'ep_1',
        seq: 1,
        timestamp: '2026-11-25T12:00:00.000Z',
        type: 'session.snapshot',
        snapshot: {
          emotionState: emotion,
          avatarCommand: emotionToAvatarHint(emotion),
          ambientState: {
            monitorMode: 'idle',
            accentHex: '#6366f1',
            pulse: 'steady',
            label: '待机',
            updatedAt: '2026-11-25T12:00:00.000Z',
          },
          pendingApprovals: [],
          activeCallInvite: null,
          recentOutbox: [],
          memorySummary: {
            diaryCount: 0,
            noteCount: 0,
            pendingApprovalCount: 0,
            lastDreamingDate: null,
            lastDigestedAt: null,
          },
        },
      }),
    });

    expect(machine.sendCallResponse('call_99', 'accepted', { voiceTakeover: true })).toBe(true);
    const parsed = JSON.parse(sent.at(-1)!) as { voiceTakeover?: boolean; callId: string };
    expect(parsed.callId).toBe('call_99');
    expect(parsed.voiceTakeover).toBe(true);
  });

  it('forwards optional vadHangoverMs to AdaptiveVadEngine', () => {
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      vadHangoverMs: 200,
    });
    const internal = controller as unknown as {
      vad: {
        step: (rms: number, frameMs: number, ctx: { assistantPlaying: boolean }) => string | null;
        isSpeaking: () => boolean;
      };
    };
    for (let i = 0; i < 10; i += 1) {
      internal.vad.step(0.04, 20, { assistantPlaying: false });
    }
    expect(internal.vad.isSpeaking()).toBe(true);
    for (let i = 0; i < 9; i += 1) {
      expect(internal.vad.step(0.001, 20, { assistantPlaying: false })).toBeNull();
    }
    expect(internal.vad.step(0.001, 20, { assistantPlaying: false })).toBe('speech_end');
    expect(internal.vad.isSpeaking()).toBe(false);
    controller.dispose();
  });
});
