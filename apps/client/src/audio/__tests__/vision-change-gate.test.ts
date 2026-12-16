import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VISION_CHANGE_GATE_HEARTBEAT_MS,
  VISION_CHANGE_GATE_HEIGHT,
  VISION_CHANGE_GATE_MAD_THRESHOLD,
  VISION_CHANGE_GATE_WIDTH,
  VisionFrameChangeGate,
  captureVisionFrameDetailed,
  computeGrayscaleMad,
  describeVisionFailure,
  rgbaToGrayscaleInto,
} from '../vision-capture.js';
import { VoiceSessionController } from '../voice-session-controller.js';
import { AdaptiveVadEngine, MIN_ADAPTIVE_VAD_HANGOVER_MS } from '../voice-vad.js';

function makeSolidLuma(value: number, width = VISION_CHANGE_GATE_WIDTH, height = VISION_CHANGE_GATE_HEIGHT): Uint8Array {
  const buf = new Uint8Array(width * height);
  buf.fill(value);
  return buf;
}

function makeSolidRgba(r: number, g: number, b: number, width = VISION_CHANGE_GATE_WIDTH, height = VISION_CHANGE_GATE_HEIGHT): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

describe('Fast Brain v2 Slice 1 — VisionFrameChangeGate', () => {
  const origDocument = globalThis.document;

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', {
      value: origDocument,
      configurable: true,
      writable: true,
    });
  });

  it('computes BT.601 grayscale conversion and MAD accurately', () => {
    const rgba = makeSolidRgba(100, 100, 100, 4, 4);
    const lumaA = new Uint8Array(16);
    rgbaToGrayscaleInto(rgba, lumaA);
    expect(lumaA[0]).toBe(100);

    const lumaB = new Uint8Array(16).fill(102);
    expect(computeGrayscaleMad(lumaA, lumaB)).toBe(2);
    expect(computeGrayscaleMad(lumaA, lumaA)).toBe(0);
  });

  it('reduces static 3s periodic captures by >= 70% over 30s while honoring 9s heartbeat', () => {
    const gate = new VisionFrameChangeGate();
    expect(gate.width).toBe(96);
    expect(gate.height).toBe(60);
    expect(gate.madThreshold).toBe(VISION_CHANGE_GATE_MAD_THRESHOLD);
    expect(gate.heartbeatMs).toBe(VISION_CHANGE_GATE_HEARTBEAT_MS);

    const staticFrame = makeSolidLuma(120);
    const first = gate.evaluateGrayscale(staticFrame, { manual: false, nowMs: 0 });
    expect(first).toMatchObject({ allow: true, reason: 'first_frame' });

    // 10 periodic 3s captures over 30s (3s, 6s, ..., 30s)
    let allowedPeriodic = 0;
    const allowedTimes: number[] = [];
    for (let t = 3_000; t <= 30_000; t += 3_000) {
      const res = gate.evaluateGrayscale(staticFrame, { manual: false, nowMs: t });
      if (res.allow) {
        allowedPeriodic += 1;
        allowedTimes.push(t);
        expect(res.reason).toBe('heartbeat');
      } else {
        expect(res.reason).toBe('unchanged');
      }
    }

    // Only 9s, 18s, 27s pass -> 3 of 10 periodic frames (70% reduction)
    expect(allowedPeriodic).toBe(3);
    expect(allowedTimes).toEqual([9_000, 18_000, 27_000]);
    const reductionRatio = (10 - allowedPeriodic) / 10;
    expect(reductionRatio).toBeGreaterThanOrEqual(0.7);
  });

  it('passes immediately when MAD >= 1.5, bypasses 100% on manual capture, and resets cleanly', () => {
    const gate = new VisionFrameChangeGate();
    const base = makeSolidLuma(80);
    const tinyNoise = makeSolidLuma(81); // MAD = 1.0 < 1.5
    const changed = makeSolidLuma(82); // MAD = 2.0 >= 1.5

    expect(gate.evaluateGrayscale(base, { manual: false, nowMs: 0 }).allow).toBe(true);
    expect(gate.evaluateGrayscale(tinyNoise, { manual: false, nowMs: 3_000 })).toMatchObject({
      allow: false,
      reason: 'unchanged',
      mad: 1,
    });

    // Manual snap always bypasses even on identical pixels
    const manual1 = gate.evaluateGrayscale(base, { manual: true, nowMs: 4_000 });
    expect(manual1).toMatchObject({ allow: true, reason: 'manual', mad: 0 });
    const manual2 = gate.evaluateGrayscale(base, { manual: true, nowMs: 4_500 });
    expect(manual2).toMatchObject({ allow: true, reason: 'manual', mad: 0 });

    // Significant frame change passes immediately
    const moved = gate.evaluateGrayscale(changed, { manual: false, nowMs: 5_000 });
    expect(moved).toMatchObject({ allow: true, reason: 'changed', mad: 2 });

    // After reset(), next automatic frame becomes a fresh baseline
    gate.reset();
    expect(gate.evaluateGrayscale(changed, { manual: false, nowMs: 6_000 })).toMatchObject({
      allow: true,
      reason: 'first_frame',
    });
  });

  it('skips 512px JPEG encoding before toBlob when changeGate returns unchanged_skipped', async () => {
    let currentLuma = 90;
    const toBlobSpy = vi.fn((cb: (b: Blob | null) => void) => {
      cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }));
    });

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: (tag: string) => {
          if (tag !== 'canvas') return {};
          const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage: vi.fn(),
              getImageData: (_x: number, _y: number, w: number, h: number) => ({
                data: makeSolidRgba(currentLuma, currentLuma, currentLuma, w, h),
              }),
            }),
            toBlob: toBlobSpy,
          };
          return canvas;
        },
      },
    });

    const fakeVideo = {
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
    } as unknown as HTMLVideoElement;

    const gate = new VisionFrameChangeGate();
    const first = await captureVisionFrameDetailed(fakeVideo, {
      manual: false,
      changeGate: gate,
      nowMs: 1_000,
    });
    expect(first.ok).toBe(true);
    expect(toBlobSpy).toHaveBeenCalledTimes(1);

    // Identical static frame at +3s is skipped before JPEG toBlob runs
    const skipped = await captureVisionFrameDetailed(fakeVideo, {
      manual: false,
      changeGate: gate,
      nowMs: 4_000,
    });
    expect(skipped).toEqual({ ok: false, reason: 'unchanged_skipped' });
    expect(describeVisionFailure('unchanged_skipped')).toContain('跳过');
    expect(toBlobSpy).toHaveBeenCalledTimes(1);

    // Manual capture on the same static frame bypasses gate and encodes
    const manual = await captureVisionFrameDetailed(fakeVideo, {
      manual: true,
      changeGate: gate,
      nowMs: 4_500,
    });
    expect(manual.ok).toBe(true);
    expect(toBlobSpy).toHaveBeenCalledTimes(2);

    // Frame change passes automatically
    currentLuma = 120;
    const changed = await captureVisionFrameDetailed(fakeVideo, {
      manual: false,
      changeGate: gate,
      nowMs: 5_000,
    });
    expect(changed.ok).toBe(true);
    expect(toBlobSpy).toHaveBeenCalledTimes(3);
  });

  it('VoiceSessionController silently skips unchanged automatic frames without toast or hint error', async () => {
    let now = 10_000;
    const toasts: string[] = [];
    const sentFrames: unknown[] = [];

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: (tag: string) => {
          if (tag !== 'canvas') return {};
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage: vi.fn(),
              getImageData: (_x: number, _y: number, w: number, h: number) => ({
                data: makeSolidRgba(110, 110, 110, w, h),
              }),
            }),
            toBlob: (cb: (b: Blob | null) => void) => {
              cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }));
            },
          };
        },
      },
    });

    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      nowMs: () => now,
      onErrorToast: (msg) => toasts.push(msg),
    });

    const internal = controller as unknown as {
      wsClient: {
        isConnected: () => boolean;
        sendVisionUp: (...args: unknown[]) => void;
        disconnect: (skipBye?: boolean) => void;
      } | null;
      videoElement: HTMLVideoElement | null;
      updateState: (patch: { cameraActive?: boolean; visionHint?: string | null }) => void;
    };
    internal.wsClient = {
      isConnected: () => true,
      sendVisionUp: (...args: unknown[]) => sentFrames.push(args),
      disconnect: vi.fn(),
    };
    internal.videoElement = {
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      srcObject: null,
      remove: vi.fn(),
    } as unknown as HTMLVideoElement;
    internal.updateState({ cameraActive: true, visionHint: '镜头已开启' });

    // First auto frame passes
    expect(await controller.snapVisionFrame({ manual: false })).toBe(true);
    expect(sentFrames).toHaveLength(1);
    const hintAfterFirst = controller.getState().visionHint;

    // 3s later, identical frame is silently skipped
    now += 3_000;
    expect(await controller.snapVisionFrame({ manual: false })).toBe(false);
    expect(sentFrames).toHaveLength(1);
    expect(toasts).toHaveLength(0);
    expect(controller.getState().visionHint).toBe(hintAfterFirst);

    // Manual snap bypasses immediately
    now += 500;
    expect(await controller.snapVisionFrame({ manual: true })).toBe(true);
    expect(sentFrames).toHaveLength(2);
    expect(toasts).toHaveLength(0);

    controller.dispose();
  });
});

describe('Fast Brain v2 P1 — Adaptive VAD Endpoint Narrowing', () => {
  it('AdaptiveVadEngine narrows hangover for the active utterance only and resets to 550ms on speech_end', () => {
    const vad = new AdaptiveVadEngine({ profile: 'headset', hangoverMs: 550, adaptiveNoiseFloor: false });
    expect(vad.getEffectiveHangoverMs()).toBe(550);

    // Trigger speech_start (180ms of active speech)
    let ev = null;
    for (let i = 0; i < 9; i += 1) {
      ev = vad.step(0.08, 20, { assistantPlaying: false });
    }
    expect(ev).toBe('speech_start');
    expect(vad.isSpeaking()).toBe(true);

    // Clamp below floor -> 180ms, above base -> 550ms, normal -> 280ms
    vad.setTurnHangoverOverride(50);
    expect(vad.getEffectiveHangoverMs()).toBe(MIN_ADAPTIVE_VAD_HANGOVER_MS);
    vad.setTurnHangoverOverride(900);
    expect(vad.getEffectiveHangoverMs()).toBe(550);
    vad.setTurnHangoverOverride(280);
    expect(vad.getEffectiveHangoverMs()).toBe(280);

    // 260ms of silence should not end yet; 280ms ends immediately
    for (let i = 0; i < 13; i += 1) {
      expect(vad.step(0.001, 20, { assistantPlaying: false })).toBeNull();
    }
    expect(vad.step(0.001, 20, { assistantPlaying: false })).toBe('speech_end');
    expect(vad.isSpeaking()).toBe(false);

    // Override auto-clears back to 550ms so the next utterance is never cut early
    expect(vad.getEffectiveHangoverMs()).toBe(550);
  });

  it('VoiceSessionController applies voice.vad.endpoint_hint only for the active speaking inputTurnId', () => {
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      vadHangoverMs: 550,
    });
    const internal = controller as unknown as {
      vad: AdaptiveVadEngine;
      inputTurnId: number;
      handleServerMessage: (msg: Record<string, unknown>) => void;
    };

    // Start speech on inputTurnId = 3
    internal.inputTurnId = 3;
    for (let i = 0; i < 9; i += 1) {
      internal.vad.step(0.08, 20, { assistantPlaying: false });
    }
    expect(internal.vad.isSpeaking()).toBe(true);

    // Stale turnId hint is ignored
    internal.handleServerMessage({
      type: 'voice.vad.endpoint_hint',
      turnId: 2,
      suggestedHangoverMs: 280,
      intentCompleteProb: 0.92,
    });
    expect(internal.vad.getEffectiveHangoverMs()).toBe(550);

    // Matching active turnId narrows hangover to 280ms
    internal.handleServerMessage({
      type: 'voice.vad.endpoint_hint',
      turnId: 3,
      suggestedHangoverMs: 280,
      intentCompleteProb: 0.92,
    });
    expect(internal.vad.getEffectiveHangoverMs()).toBe(280);

    controller.dispose();
  });

  it('VoiceSessionController executes voice.instant_command (mute without thinking lock, body/outfit forwarding) and keeps listening on handledByInstantCommand', () => {
    const forwarded: Array<Record<string, unknown>> = [];
    const sentControls: Array<Record<string, unknown>> = [];
    const notices: string[] = [];

    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onInstantCommand: (ev) => forwarded.push({ ...ev }),
      onNotice: (msg) => notices.push(msg),
    });

    const internal = controller as unknown as {
      vad: AdaptiveVadEngine;
      inputTurnId: number;
      wsClient: {
        isConnected: () => boolean;
        sendControl: (m: Record<string, unknown>) => void;
        disconnect: () => void;
      } | null;
      handleServerMessage: (msg: Record<string, unknown>) => void;
      updateState: (patch: { status?: 'listening' | 'thinking' }) => void;
    };

    internal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => sentControls.push(m),
      disconnect: vi.fn(),
    };
    internal.updateState({ status: 'listening' });
    internal.inputTurnId = 4;
    for (let i = 0; i < 9; i += 1) {
      internal.vad.step(0.08, 20, { assistantPlaying: false });
    }
    expect(internal.vad.isSpeaking()).toBe(true);

    // 1. toggle_mute mutes cleanly without emitting utterance.end or locking in thinking
    internal.handleServerMessage({
      type: 'voice.instant_command',
      turnId: 4,
      command: 'toggle_mute',
      muted: true,
    });
    expect(controller.getState().muted).toBe(true);
    expect(controller.getState().status).toBe('listening');
    expect(sentControls.some((m) => m.type === 'voice.utterance.end')).toBe(false);
    expect(sentControls.some((m) => m.type === 'voice.mode.update' && m.muted === true)).toBe(true);
    expect(notices.some((n) => n.includes('静音'))).toBe(true);

    // 2. switch_body_mode & switch_outfit forward to onInstantCommand
    internal.handleServerMessage({
      type: 'voice.instant_command',
      turnId: 5,
      command: 'switch_body_mode',
      bodyMode: 'live2d',
    });
    internal.handleServerMessage({
      type: 'voice.instant_command',
      turnId: 6,
      command: 'switch_outfit',
      outfit: 'off_duty',
    });
    expect(forwarded).toEqual([
      { turnId: 5, command: 'switch_body_mode', bodyMode: 'live2d' },
      { turnId: 6, command: 'switch_outfit', outfit: 'off_duty' },
    ]);

    // 3. handledByInstantCommand final transcript stays in listening (never enters thinking)
    internal.handleServerMessage({
      type: 'voice.asr.transcript',
      turnId: 6,
      text: '换睡衣',
      isFinal: true,
      handledByInstantCommand: true,
    });
    expect(controller.getState().status).toBe('listening');
    expect(controller.getState().lastCaption).toBe('你: 换睡衣');

    controller.dispose();
  });
});
