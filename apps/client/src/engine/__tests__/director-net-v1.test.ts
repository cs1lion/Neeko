import { describe, expect, it } from 'vitest';
import { predictDirectorV1, type DirectorV1Result } from '../director-net-v1.js';

describe('director-net-v1 (distilled neural multi-beat performance director)', () => {
  it('loads the weights snapshot and emits a 3-beat plan with sub-20ms CPU latency', () => {
    const res = predictDirectorV1({
      line: '耶！这次绿灯终于全部通过啦！',
      mood: [0.94, 0.9, 0.08, 0.05],
      seated: false,
      workOutfit: true,
      speakerState: [0, 1, 0, 0],
    });

    expect(res.modelId).toBe('neeko-director-v1');
    expect(res.planId).toBeTruthy();
    expect(res.planConfidence).toBeGreaterThanOrEqual(0);
    expect(res.planConfidence).toBeLessThanOrEqual(1);
    expect(res.constraintSafe).toBe(true);
    expect(res.beats).toHaveLength(3);
    expect(res.beats[0].phase).toBe('anticipation');
    expect(res.beats[0].atMs).toBeLessThan(0);
    expect(res.beats[1].phase).toBe('main');
    expect(res.beats[2].phase).toBe('tail');
    expect(res.beats[2].atMs).toBeGreaterThan(1000);
    expect(res.latencyMs).toBeLessThan(20);
  });

  it('strictly masks stand_only and workOutfitOnly slots across seated & off-duty states', () => {
    for (let i = 0; i < 20; i += 1) {
      const seatedRes = predictDirectorV1({
        line: '太棒啦！CI 一把全绿，根本难不倒我们！',
        mood: [0.95, 0.9, 0.05, 0.05],
        seated: true,
        workOutfit: false,
        speakerState: [0, 1, 0, 0],
        temperature: 0.9,
      });
      expect(seatedRes.constraintSafe).toBe(true);
      expect(seatedRes.beats[1].motionSlot).not.toBe('cheer_jump');
      expect(seatedRes.beats[1].motionSlot).not.toBe('walk');
      expect(seatedRes.beats[1].motionSlot).not.toBe('adjust_glasses');
      expect(seatedRes.beats[2].motionSlot).not.toBe('cheer_jump');
      expect(seatedRes.beats[2].motionSlot).not.toBe('adjust_glasses');
    }

    const workRes = predictDirectorV1({
      line: '让我推一下眼镜，仔细核对这段 diff。',
      mood: [0.6, 0.5, 0.05, 0.1],
      seated: true,
      workOutfit: false,
      speakerState: [0, 1, 0, 0],
    });
    expect(workRes.constraintSafe).toBe(true);
    expect(workRes.beats[1].motionSlot).not.toBe('adjust_glasses');
  });

  it('handles an unseen-template-group line and a novel phrase without crashing', () => {
    // Held-out test group phrase (never seen during training).
    const heldOut: DirectorV1Result = predictDirectorV1({
      line: '别太逼自己啦，卡住的时候我陪你喘口气。',
      mood: [0.22, 0.28, 0.2, 0.45],
      seated: false,
      workOutfit: true,
      speakerState: [0, 1, 0, 1],
    });
    expect(heldOut.planId).toBeTruthy();
    expect(heldOut.beats[1].gaze).toMatch(/^(camera|point|wander|avoid)$/);
    expect(heldOut.beats[1].ear).toBeTruthy();

    // Out-of-dataset novel phrasing: interface compatibility guard.
    const novel = predictDirectorV1({
      line: '周末一起去看海边的日落好不好呀。',
      mood: [0.7, 0.5, 0.3, 0.1],
      seated: false,
      workOutfit: true,
      speakerState: [0, 1, 0, 0],
    });
    expect(novel.beats).toHaveLength(3);
    expect(novel.constraintSafe).toBe(true);
  });
});
