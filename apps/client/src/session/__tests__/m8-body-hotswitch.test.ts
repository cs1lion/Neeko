import {
  clampSomaticBiasProfile,
  createInitialEmotionState,
  emotionToAvatarHint,
  type AvatarCommand,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import type {
  ExpressionId,
  GestureId,
  LipSyncSample,
  Live2DBodyTarget,
  RigParameters,
} from '@neeko/live2d';
import { describe, expect, it, vi } from 'vitest';
import { DefaultTurnInterruptBus } from '../../audio/turn-interrupt-bus.js';
import { createSceneBridge } from '../../scene/scene-bridge.js';
import {
  DEFAULT_CLIENT_PREFERENCES,
  loadClientPreferences,
  saveClientPreferences,
} from '../../storage/preferences.js';
import type { BodyLipSyncSample } from '../body-realizer.js';
import {
  BodyHotSwapController,
  mapAvatarCommandToLive2D,
  syncLive2DLipSyncFromBridge,
} from '../body-hotswap.js';
import { createBodyRealizerSessionPort } from '../scene-bridge-port.js';
import { VrmBodyRealizer } from '../vrm-body-realizer.js';

class FakeLive2DTarget implements Live2DBodyTarget {
  public readonly expressions: ExpressionId[] = [];
  public readonly gestures: GestureId[] = [];
  public readonly params = new Map<string, unknown>();
  public readonly lipSamples: LipSyncSample[] = [];
  public readonly biases: SomaticBiasProfile[] = [];
  public lipStopCount = 0;
  public interruptCount = 0;

  public setExpression(expr: ExpressionId): void {
    this.expressions.push(expr);
  }

  public triggerGesture(gesture: GestureId): void {
    this.gestures.push(gesture);
  }

  public setParamOverride<K extends keyof RigParameters>(
    key: K,
    value: RigParameters[K] | undefined,
  ): void {
    this.params.set(key, value);
  }

  public pushLipSync(sample: LipSyncSample): void {
    this.lipSamples.push(sample);
  }

  public interruptTurn(): number {
    this.interruptCount += 1;
    return this.interruptCount;
  }

  public setSomaticBias(bias: SomaticBiasProfile): void {
    this.biases.push(bias);
  }

  public readonly lipSync = {
    stop: () => {
      this.lipStopCount += 1;
    },
  };
}

const BODY: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

function createMockMicScratch() {
  return {
    amplitude: 0,
    viseme: 'aa',
    weights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
  };
}

describe('M8.5 3D<->2D hot-swap controller, lip-sync bridge priority, 19-dim mapping & preferences', () => {
  it('hot-swaps vrm3d -> live2d -> vrm3d without tearing down port, rebinds TurnInterruptBus, replays somaticBias, clears lip-sync, and falls back on detach', () => {
    const emotion = createInitialEmotionState('2026-12-15T14:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);
    const vrmInterruptSpy = vi.fn();
    const vrmRealizer = new VrmBodyRealizer({
      bridge,
      getBodyState: () => BODY,
      markActivity: vrmInterruptSpy,
    });

    const vrmClearBurstSpy = vi.spyOn(vrmRealizer, 'clearMomentLipSyncBurst');
    const vrmApplyLipSpy = vi.spyOn(vrmRealizer, 'applyLipSync');
    const vrmApplyBiasSpy = vi.spyOn(vrmRealizer, 'applySomaticBias');

    const port = createBodyRealizerSessionPort(vrmRealizer);
    const bus = new DefaultTurnInterruptBus(1);
    const detachBus = port.attachTurnBus(bus);

    const modeEvents: Array<{ mode: string; activeKind: string }> = [];
    const controller = new BodyHotSwapController({
      vrmRealizer,
      port,
      initialMode: 'vrm3d',
      getBodyState: () => BODY,
      onModeChanged: (mode, activeKind) => modeEvents.push({ mode, activeKind }),
    });

    const rawBias: SomaticBiasProfile = {
      gazeDwellBias: 0.3,
      closenessBias: -0.15,
      blushSensitivity: 0.45,
      smileBaseline: 0.25,
      gestureTempoBias: 0.1,
      voiceSoftnessBias: 0.2,
    };
    port.applySomaticBias?.(rawBias);
    expect(vrmApplyBiasSpy).toHaveBeenCalledTimes(1);

    const target = new FakeLive2DTarget();
    const live2dRealizer = controller.attachLive2DTarget(target);
    expect(live2dRealizer).not.toBeNull();

    const swapTo2d = controller.setMode('live2d');
    expect(swapTo2d).toEqual({ desiredMode: 'live2d', activeKind: 'live2d', live2dReady: true });
    expect(port.getBodyRealizer?.()).toBe(live2dRealizer);
    expect(vrmClearBurstSpy).toHaveBeenCalledTimes(1);
    expect(vrmApplyLipSpy).toHaveBeenCalledWith(null);
    expect(target.biases.at(-1)).toEqual(clampSomaticBiasProfile(rawBias));

    const vrmInterruptsBefore2d = vrmInterruptSpy.mock.calls.length;
    bus.abortCurrentTurn('barge_in');
    expect(target.interruptCount).toBe(1);
    expect(vrmInterruptSpy.mock.calls.length).toBe(vrmInterruptsBefore2d);

    port.triggerMomentLipSyncBurst?.(1.0);
    expect(live2dRealizer!.isMomentLipSyncBurstActive()).toBe(true);
    const live2dClearSpy = vi.spyOn(live2dRealizer!, 'clearMomentLipSyncBurst');
    const live2dLipSpy = vi.spyOn(live2dRealizer!, 'applyLipSync');

    const swapTo3d = controller.setMode('vrm3d');
    expect(swapTo3d).toEqual({ desiredMode: 'vrm3d', activeKind: 'vrm3d', live2dReady: true });
    expect(port.getBodyRealizer?.()).toBe(vrmRealizer);
    expect(live2dClearSpy).toHaveBeenCalledTimes(1);
    expect(live2dLipSpy).toHaveBeenCalledWith(null);
    expect(live2dRealizer!.isMomentLipSyncBurstActive()).toBe(false);
    expect(vrmApplyBiasSpy).toHaveBeenCalledTimes(2);

    bus.abortCurrentTurn('barge_in');
    expect(vrmInterruptSpy.mock.calls.length).toBe(vrmInterruptsBefore2d + 1);
    expect(target.interruptCount).toBe(1);

    controller.setMode('live2d');
    expect(port.getBodyRealizer?.()).toBe(live2dRealizer);
    const disposeSpy = vi.spyOn(live2dRealizer!, 'dispose');

    expect(controller.attachLive2DTarget(null)).toBeNull();
    expect(port.getBodyRealizer?.()).toBe(vrmRealizer);
    expect(controller.getStatus()).toEqual({
      desiredMode: 'live2d',
      activeKind: 'vrm3d',
      live2dReady: false,
    });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(modeEvents.length).toBeGreaterThanOrEqual(3);

    controller.dispose();
    detachBus();
    bus.dispose();
  });

  it('enforces syncLive2DLipSyncFromBridge priority: voiceController > micAnalyzer > manualViseme > simulatedSpeechActive > null', () => {
    const received: Array<BodyLipSyncSample | null> = [];
    const realizer = {
      applyLipSync: (sample: BodyLipSyncSample | null) => {
        received.push(sample);
      },
    };

    let voiceActive = true;
    let micActive = true;

    const bridge = {
      voiceController: {
        isPlaybackLipSyncActive: () => voiceActive,
        samplePlaybackLipSyncInto: (out: ReturnType<typeof createMockMicScratch>) => {
          out.amplitude = 0.84;
          out.viseme = 'oh';
          out.weights = { aa: 0.1, ih: 0.05, ou: 0.15, ee: 0.05, oh: 0.65 };
          return out;
        },
      },
      micAnalyzer: {
        isActive: () => micActive,
        sampleInto: (out: ReturnType<typeof createMockMicScratch>) => {
          out.amplitude = 0.62;
          out.viseme = 'ee';
          out.weights = { aa: 0.05, ih: 0.1, ou: 0.05, ee: 0.75, oh: 0.05 };
          return out;
        },
      },
      micSampleScratch: createMockMicScratch(),
      inputs: {
        manualViseme: 'ou' as 'aa' | 'ih' | 'ou' | 'ee' | 'oh' | null,
        simulatedSpeechActive: true,
      },
    };

    syncLive2DLipSyncFromBridge(bridge as never, realizer, 1000);
    expect(received.at(-1)).toEqual({
      active: true,
      amplitude: 0.84,
      viseme: 'oh',
      weights: { aa: 0.1, ih: 0.05, ou: 0.15, ee: 0.05, oh: 0.65 },
    });

    voiceActive = false;
    syncLive2DLipSyncFromBridge(bridge as never, realizer, 1000);
    expect(received.at(-1)).toEqual({
      active: true,
      amplitude: 0.62,
      viseme: 'ee',
      weights: { aa: 0.05, ih: 0.1, ou: 0.05, ee: 0.75, oh: 0.05 },
    });

    micActive = false;
    syncLive2DLipSyncFromBridge(bridge as never, realizer, 1000);
    expect(received.at(-1)).toEqual({
      active: true,
      amplitude: 0.72,
      viseme: 'ou',
      weights: { aa: 0, ih: 0, ou: 1, ee: 0, oh: 0 },
    });

    bridge.inputs.manualViseme = null;
    syncLive2DLipSyncFromBridge(bridge as never, realizer, 1000);
    const sim = received.at(-1);
    expect(sim).not.toBeNull();
    expect(sim?.active).toBe(true);
    expect(sim?.amplitude).toBeGreaterThanOrEqual(0.15);
    expect(sim?.amplitude).toBeLessThanOrEqual(0.82);
    expect(['aa', 'ee', 'oh', 'ih', 'ou']).toContain(sim?.viseme);

    bridge.inputs.simulatedSpeechActive = false;
    syncLive2DLipSyncFromBridge(bridge as never, realizer, 1000);
    expect(received.at(-1)).toBeNull();
  });

  it('maps 12 base + 7 custom channels (PascalCase & snake_case), forceBlushPout floor, and eyeVfx via mapAvatarCommandToLive2D', () => {
    const pascalCommand = {
      expressions: {
        happy: 0.6, angry: 0.1, sad: 0.05, relaxed: 0.2, surprised: 0.3, neutral: 0.1,
        blink: 0.15, winkLeft: 0.8, winkRight: 0.25, blush: 0.4, pout: 0.35, smirk: 0.5,
        custom: {
          CatSmile: 0.88, WinkTongue: 0.72, TongueOut: 0.66,
          EyeDilate: 0.91, EyeShrink: 0.12, EyeSquint: 0.44, EyeCross: 1.5,
        },
      },
    } as unknown as AvatarCommand;

    const mappedPascal = mapAvatarCommandToLive2D(pascalCommand, { eye: 'star_eyes', head: null, forceBlushPout: true });
    expect(mappedPascal.eyeVfx).toBe('star_eyes');
    expect(mappedPascal.weights.happy).toBe(0.6);
    expect(mappedPascal.weights.angry).toBe(0.1);
    expect(mappedPascal.weights.sad).toBe(0.05);
    expect(mappedPascal.weights.relaxed).toBe(0.2);
    expect(mappedPascal.weights.surprised).toBe(0.3);
    expect(mappedPascal.weights.neutral).toBe(0.1);
    expect(mappedPascal.weights.blink).toBe(0.15);
    expect(mappedPascal.weights.blinkLeft).toBe(0.8);
    expect(mappedPascal.weights.blinkRight).toBe(0.25);
    expect(mappedPascal.weights.smirk).toBe(0.5);
    expect(mappedPascal.weights.CatSmile).toBe(0.88);
    expect(mappedPascal.weights.WinkTongue).toBe(0.72);
    expect(mappedPascal.weights.TongueOut).toBe(0.66);
    expect(mappedPascal.weights.EyeDilate).toBe(0.91);
    expect(mappedPascal.weights.EyeShrink).toBe(0.12);
    expect(mappedPascal.weights.EyeSquint).toBe(0.44);
    expect(mappedPascal.weights.EyeCross).toBe(1);
    expect(mappedPascal.weights.pout).toBeGreaterThanOrEqual(0.95);
    expect(mappedPascal.weights.blush).toBeGreaterThanOrEqual(0.92);

    const snakeCommand = {
      expressions: {
        happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0, neutral: 1,
        custom: {
          cat_smile: 0.77, wink_tongue: 0.55, tongue_out: 0.45,
          eye_dilate: 0.33, eye_shrink: 0.22, eye_squint: 0.61, eye_cross: -0.4,
        },
      },
    } as unknown as AvatarCommand;

    const mappedSnake = mapAvatarCommandToLive2D(snakeCommand);
    expect(mappedSnake.eyeVfx).toBe('none');
    expect(mappedSnake.weights.CatSmile).toBe(0.77);
    expect(mappedSnake.weights.WinkTongue).toBe(0.55);
    expect(mappedSnake.weights.TongueOut).toBe(0.45);
    expect(mappedSnake.weights.EyeDilate).toBe(0.33);
    expect(mappedSnake.weights.EyeShrink).toBe(0.22);
    expect(mappedSnake.weights.EyeSquint).toBe(0.61);
    expect(mappedSnake.weights.EyeCross).toBe(0);
  });

  it('persists bodyMode (live2d | vrm3d) and falls back to vrm3d on invalid values', () => {
    const originalWindow = globalThis.window;
    const store = new Map<string, string>();

    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => { store.set(k, v); },
          },
        },
      });

      saveClientPreferences({ ...DEFAULT_CLIENT_PREFERENCES, bodyMode: 'live2d' });
      expect(loadClientPreferences().bodyMode).toBe('live2d');

      saveClientPreferences({ ...DEFAULT_CLIENT_PREFERENCES, bodyMode: 'vrm3d' });
      expect(loadClientPreferences().bodyMode).toBe('vrm3d');

      const key = Array.from(store.keys())[0]!;
      store.set(key, JSON.stringify({ ...DEFAULT_CLIENT_PREFERENCES, bodyMode: 'invalid' }));
      expect(loadClientPreferences().bodyMode).toBe('vrm3d');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });
});
