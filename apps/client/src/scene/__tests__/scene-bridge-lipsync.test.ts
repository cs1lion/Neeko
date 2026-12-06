import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { createSceneBridge, syncVoiceLipSyncInputs } from '../scene-bridge.js';
import type { VoiceSessionController } from '../../audio/voice-session-controller.js';
import type { LipSyncSampleMutable } from '../../audio/audio-lipsync.js';

describe('SceneBridge 5-vowel MFCC lipsync weight propagation (#70)', () => {
  it('initializes micSampleScratch.weights and propagates continuous 5-vowel weights into AvatarRuntime.frame.visemes', () => {
    const emotion = createInitialEmotionState('2026-12-06T00:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);

    expect(bridge.micSampleScratch.weights).toEqual({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
    expect(bridge.inputs.micWeights).toEqual({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });

    bridge.voiceController = {
      isPlaybackLipSyncActive: () => true,
      samplePlaybackLipSyncInto: (out: LipSyncSampleMutable) => {
        out.amplitude = 0.8;
        out.viseme = 'aa';
        if (out.weights) {
          out.weights.aa = 0.48;
          out.weights.ih = 0.04;
          out.weights.ou = 0.02;
          out.weights.ee = 0.12;
          out.weights.oh = 0.24;
        }
      },
    } as unknown as VoiceSessionController;

    syncVoiceLipSyncInputs(bridge);
    expect(bridge.inputs.micActive).toBe(true);
    expect(bridge.inputs.micWeights).toEqual({
      aa: 0.48,
      ih: 0.04,
      ou: 0.02,
      ee: 0.12,
      oh: 0.24,
    });

    for (let i = 0; i < 20; i += 1) {
      bridge.runtime.step(1 / 60, bridge.inputs);
    }

    expect(bridge.runtime.frame.activeLipSyncSource).toBe('mic');
    expect(bridge.runtime.frame.visemes.aa).toBeGreaterThan(0.35);
    expect(bridge.runtime.frame.visemes.oh).toBeGreaterThan(0.15);
    expect(bridge.runtime.frame.visemes.ee).toBeGreaterThan(0.05);

    // When playback stops, weights reset cleanly to 0
    bridge.voiceController = {
      isPlaybackLipSyncActive: () => false,
      samplePlaybackLipSyncInto: () => {},
    } as unknown as VoiceSessionController;
    syncVoiceLipSyncInputs(bridge);
    expect(bridge.inputs.micActive).toBe(false);
    expect(bridge.inputs.micWeights).toEqual({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  });
});
