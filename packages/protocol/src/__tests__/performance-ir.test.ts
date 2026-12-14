import { describe, expect, it } from 'vitest';
import {
  PerformanceCueSchema,
  PerformanceScoreSchema,
  avatarCommandToPerformanceCue,
  buildVoicePerformanceScore,
  createInitialEmotionState,
  emotionToAvatarHint,
  guardPerformanceCue,
  performanceCueToVoiceDirective,
  somaticPrimingToPerformanceCue,
  stageBPerformanceCueToPerformanceCue,
  voiceDirectiveToPerformanceCue,
  type VoiceDirectivePayload,
} from '../index.js';

describe('M4.3 unified SAIBA PerformanceScore IR', () => {
  it('round-trips every voice directive field through PerformanceCue', () => {
    const directive: VoiceDirectivePayload = {
      mood: 'happy',
      vfx: 'vfx_bulb',
      eye: 'EyeDilate',
      motion: 'wave',
      combo: 'eureka_flash',
      outfit: 'work',
      gaze: 'camera',
      blush: true,
      quietListen: false,
      foleyCategory: 'emotion_giggle',
      fitPolicy: 'fit_audio',
      anticipationMs: 120,
      upper: 'nod',
      leftArm: 'stretch',
      rightArm: 'wave',
      lower: 'idle',
      ear: 'happy_flick',
      beat: 'subtle',
    };

    const cue = voiceDirectiveToPerformanceCue(directive, {
      cueId: 'score:seg:1',
      source: 'voice_seg',
      turnId: 3,
      segmentId: 1,
      priority: 2,
      atMs: 1_200,
    });
    expect(cue).toMatchObject({
      ...directive,
      cueId: 'score:seg:1',
      source: 'voice_seg',
      turnId: 3,
      segmentId: 1,
      priority: 2,
      atMs: 1_200,
    });
    expect(performanceCueToVoiceDirective(cue)).toEqual(directive);
    expect(PerformanceCueSchema.parse(cue)).toEqual(cue);
  });

  it('guards IM Stage B minimal performanceCue with alias normalization and unknown-token drops', () => {
    const guarded = guardPerformanceCue(
      {
        mood: 'cheerful',
        gaze: 'avoid',
        gesture: 'wave',
        foley: 'emotion_giggle',
        fit: 'fit_audio',
        anticipation: '120',
        blush: 'true',
        ignoredField: 'should be dropped',
      },
      { source: 'im_stage_b' },
    );
    expect(guarded.cue).not.toBeNull();
    expect(guarded.cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      gaze: 'avoid',
      gesture: 'wave',
      foleyCategory: 'emotion_giggle',
      fitPolicy: 'fit_audio',
      anticipationMs: 120,
      blush: true,
    });
    expect(guarded.cue).not.toHaveProperty('ignoredField');

    const dropped = guardPerformanceCue(
      { mood: 'mystery_token', gaze: 'away', foleyCategory: 'evil_sound' },
      { source: 'im_stage_b' },
    );
    expect(dropped.cue).toBeNull();
    expect(dropped.guardFlags).toEqual(
      expect.arrayContaining([
        'unknown_mood_dropped',
        'unknown_gaze_dropped',
        'unknown_foley_dropped',
      ]),
    );

    const partiallyValid = guardPerformanceCue(
      {
        mood: 'happy',
        gaze: 'wander',
        motion: 'moonwalk',
        foleyCategory: 'not_real',
        fitPolicy: 'hold',
      },
      { source: 'im_stage_b' },
    );
    expect(partiallyValid.cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      gaze: 'wander',
      fitPolicy: 'hold',
    });
    expect(partiallyValid.cue).not.toHaveProperty('motion');
    expect(partiallyValid.cue).not.toHaveProperty('foleyCategory');
    expect(partiallyValid.guardFlags).toEqual(
      expect.arrayContaining(['unknown_motion_dropped', 'unknown_foley_dropped']),
    );
  });

  it('wraps Stage B cue, somatic priming and proactive AvatarCommand into one IR', () => {
    const stageB = stageBPerformanceCueToPerformanceCue(
      {
        mood: 'happy',
        gaze: 'camera',
        gesture: 'nod',
        foleyCategory: 'sigh_warm',
        fitPolicy: 'hold',
      },
      { cueId: 'im:1', turnId: 2, segmentId: 0 },
    );
    expect(stageB).toMatchObject({
      source: 'im_stage_b',
      cueId: 'im:1',
      turnId: 2,
      segmentId: 0,
      mood: 'happy',
      gaze: 'camera',
      gesture: 'nod',
      foleyCategory: 'sigh_warm',
      fitPolicy: 'hold',
    });

    const priming = somaticPrimingToPerformanceCue({
      emotionalResidue: '夜里被摸头后有点害羞',
      topOpenLoop: '提醒练习',
      openingPostureHint: 'pout_avoid',
      openingExpressionHint: 'pout_blush',
      foleyCueHint: 'soft_tsk',
      generatedAt: '2026-12-14T12:00:00.000Z',
    });
    expect(priming).toMatchObject({
      source: 'somatic_priming',
      mood: 'pout_blush',
      gaze: 'avoid',
      ear: 'airplane',
      blush: true,
      foleyCategory: 'sigh_pout',
    });

    const emotion = createInitialEmotionState('2026-12-14T12:00:00.000Z');
    const command = emotionToAvatarHint(emotion, Date.parse('2026-12-14T12:00:00.000Z'));
    const proactive = avatarCommandToPerformanceCue(
      {
        ...command,
        expressions: { ...command.expressions, happy: 0.8, blush: 0.5, pout: 0, smirk: 0 },
        gazeTarget: { mode: 'point', x: 0.2, y: 0.1, z: 1 },
        gesture: 'wave',
      },
      { cueId: 'call:1', turnId: 4 },
    );
    expect(proactive).toMatchObject({
      source: 'proactive_call',
      cueId: 'call:1',
      turnId: 4,
      mood: 'happy',
      blush: true,
      gaze: 'point',
      gesture: 'wave',
    });
  });

  it('builds a backward-compatible PerformanceScore with cues, segment timings, audio and somatic context', () => {
    const score = buildVoicePerformanceScore(
      [
        {
          directive: { mood: 'happy', motion: 'wave', fitPolicy: 'fit_audio' },
          segmentId: 0,
          timing: {
            estStartMs: 0,
            estDurationMs: 1_200,
            actualStartMs: 32,
            actualDurationMs: 1_180,
          },
        },
        {
          directive: { mood: 'relaxed', gaze: 'camera', fitPolicy: 'oneshot' },
          segmentId: 1,
          timing: { estStartMs: 1_200, estDurationMs: 900 },
        },
      ],
      {
        scoreId: 'turn:1',
        source: 'voice_seg',
        spokenText: '好啦，我这就来。',
        voiceEmotion: 'warm',
        speechSpeed: 1.05,
        prePauseMs: 120,
        foleyCue: 'emotion_giggle',
        somaticPriming: {
          emotionalResidue: '清晨心情不错',
          topOpenLoop: null,
          openingPostureHint: 'warm_lean',
          openingExpressionHint: 'happy_bright',
          generatedAt: '2026-12-14T12:00:00.000Z',
        },
        somaticBias: {
          gazeDwellBias: 0.1,
          closenessBias: 0.2,
          blushSensitivity: 0,
          smileBaseline: 0.3,
          gestureTempoBias: 0,
          voiceSoftnessBias: 0.25,
        },
      },
    );

    const parsed = PerformanceScoreSchema.parse(score);
    expect(parsed.cues).toHaveLength(2);
    expect(parsed.cues[0]).toMatchObject({
      source: 'voice_seg',
      segmentId: 0,
      mood: 'happy',
      motion: 'wave',
      fitPolicy: 'fit_audio',
    });
    expect(parsed.segmentTimings).toEqual([
      {
        segmentId: 0,
        startByte: 0,
        estStartMs: 0,
        estDurationMs: 1_200,
        actualStartMs: 32,
        actualDurationMs: 1_180,
      },
      {
        segmentId: 1,
        startByte: 0,
        estStartMs: 1_200,
        estDurationMs: 900,
      },
    ]);
    expect(parsed.audio).toEqual({
      spokenText: '好啦，我这就来。',
      voiceEmotion: 'warm',
      speechSpeed: 1.05,
      prePauseMs: 120,
      foleyCue: 'emotion_giggle',
    });
    expect(parsed.somaticBias?.smileBaseline).toBe(0.3);
    expect(parsed.somaticPriming?.openingPostureHint).toBe('warm_lean');
  });
});
