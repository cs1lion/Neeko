import { describe, expect, it } from 'vitest';
import { MAX_VOICE_VISION_BYTES, encodeVoiceVisionUpFrame } from '@neeko/protocol';
import {
  VISION_CAPTURE_JPEG_QUALITY,
  VISION_CAPTURE_MAX_EDGE_PX,
  VISION_CAPTURE_TARGET_BYTES,
  computeVisionScaledSize,
  describeCameraError,
  describeVisionFailure,
  isCameraConstraintFailure,
} from '../vision-capture.js';

function domError(name: string, message = ''): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe('Vision capture — payload limits & iPhone-facing error messaging', () => {
  it('keeps the long edge at 512px and encodes q=0.72 under the 120KB WS cap', () => {
    expect(VISION_CAPTURE_MAX_EDGE_PX).toBe(512);
    expect(VISION_CAPTURE_JPEG_QUALITY).toBeCloseTo(0.72, 5);
    expect(VISION_CAPTURE_TARGET_BYTES).toBeLessThan(MAX_VOICE_VISION_BYTES);

    expect(computeVisionScaledSize(4032, 3024)).toEqual({ width: 512, height: 384 });
    expect(computeVisionScaledSize(1080, 1920)).toEqual({ width: 288, height: 512 });
    expect(computeVisionScaledSize(640, 480)).toEqual({ width: 512, height: 384 });
    expect(computeVisionScaledSize(320, 240)).toEqual({ width: 320, height: 240 });
    expect(computeVisionScaledSize(4032, 3024, 768)).toEqual({ width: 768, height: 576 });
  });

  it('rejects frames above the protocol limit at encode time', () => {
    expect(() =>
      encodeVoiceVisionUpFrame(1, 1, new Uint8Array(MAX_VOICE_VISION_BYTES + 1)),
    ).toThrow(/exceeds/i);
    expect(() =>
      encodeVoiceVisionUpFrame(1, 1, new Uint8Array(MAX_VOICE_VISION_BYTES)),
    ).not.toThrow();
  });

  it('maps camera failures to actionable Chinese hints instead of silent drops', () => {
    expect(describeCameraError(domError('NotAllowedError'))).toMatch(/设置 > Safari > 相机/);
    expect(describeCameraError(domError('NotFoundError'))).toBe('未找到可用摄像头');
    expect(describeCameraError(new Error('video_not_ready'))).toMatch(/启动超时/);
    expect(isCameraConstraintFailure(domError('OverconstrainedError'))).toBe(true);
    expect(isCameraConstraintFailure(domError('NotAllowedError'))).toBe(false);
  });

  it('maps capture failures to explicit UI messages', () => {
    expect(describeVisionFailure('video_not_ready')).toMatch(/尚未就绪/);
    expect(describeVisionFailure('payload_too_large')).toMatch(/120KB/);
    expect(describeVisionFailure('encode_failed')).toMatch(/编码失败/);
  });
});
