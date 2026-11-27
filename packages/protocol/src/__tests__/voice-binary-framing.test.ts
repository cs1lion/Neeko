import { describe, expect, it } from 'vitest';
import {
  decodeVoiceAudioDownFrame,
  decodeVoiceAudioUpFrame,
  decodeVoiceBinaryFrame,
  decodeVoiceVisionUpFrame,
  encodeVoiceAudioDownFrame,
  encodeVoiceAudioUpFrame,
  encodeVoiceVisionUpFrame,
  MAX_VOICE_VISION_BYTES,
  VOICE_BINARY_FRAME_TYPES,
  VOICE_CLOSE_CODE_REPLACED,
} from '../index.js';

describe('Voice Binary Framing & Constants', () => {
  it('defines close code 4009 for replaced voice session', () => {
    expect(VOICE_CLOSE_CODE_REPLACED).toBe(4009);
  });

  it('encodes and decodes 0x01 uplink audio frames in Big-Endian', () => {
    const pcm = new Uint8Array([0x10, 0x20, 0x30, 0x40]);
    const frame = encodeVoiceAudioUpFrame(7, pcm);

    // Hand-checked Big-Endian header: [0x01][uint32 BE turnId=7]
    expect(Array.from(frame.subarray(0, 5))).toEqual([0x01, 0x00, 0x00, 0x00, 0x07]);

    const decoded = decodeVoiceAudioUpFrame(frame);
    expect(decoded).toEqual({
      frameType: VOICE_BINARY_FRAME_TYPES.audioUp,
      turnId: 7,
      pcmBytes: pcm,
    });
  });

  it('encodes and decodes 0x02 uplink vision frames and enforces 120KB cap', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const timestampMs = 1_764_000_000_123;
    const frame = encodeVoiceVisionUpFrame(3, timestampMs, jpeg);

    // [0x02][turnId=3 BE][uint64 timestampMs BE] = 1 + 4 + 8 = 13 bytes header
    expect(frame.byteLength).toBe(13 + 4);
    expect(frame[0]).toBe(0x02);

    const decoded = decodeVoiceVisionUpFrame(frame);
    expect(decoded.turnId).toBe(3);
    expect(decoded.timestampMs).toBe(timestampMs);
    expect(Array.from(decoded.jpegBytes)).toEqual([0xff, 0xd8, 0xff, 0xd9]);

    const tooLarge = new Uint8Array(MAX_VOICE_VISION_BYTES + 1);
    expect(() => encodeVoiceVisionUpFrame(3, timestampMs, tooLarge)).toThrow();
  });

  it('encodes and decodes 0x11 downlink audio frames in Big-Endian', () => {
    const pcm24 = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
    const frame = encodeVoiceAudioDownFrame(2, 9, pcm24);

    // [0x11][turnId=2 BE][seq=9 BE]
    expect(Array.from(frame.subarray(0, 9))).toEqual([
      0x11, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x09,
    ]);

    const decoded = decodeVoiceAudioDownFrame(frame);
    expect(decoded).toEqual({
      frameType: VOICE_BINARY_FRAME_TYPES.audioDown,
      turnId: 2,
      seq: 9,
      pcmBytes: pcm24,
    });

    const dispatched = decodeVoiceBinaryFrame(frame);
    expect(dispatched.frameType).toBe(0x11);
  });

  it('rejects truncated or unknown-type binary frames', () => {
    expect(() => decodeVoiceAudioUpFrame(new Uint8Array([0x01, 0x00, 0x00]))).toThrow(/Truncated/i);
    expect(() => decodeVoiceAudioUpFrame(new Uint8Array([0x11, 0, 0, 0, 1]))).toThrow(
      /Unexpected voice binary frame type/i,
    );
    expect(() => decodeVoiceVisionUpFrame(new Uint8Array([0x02, 0, 0, 0, 1, 0, 0]))).toThrow(
      /Truncated/i,
    );
    expect(() => decodeVoiceAudioDownFrame(new Uint8Array([0x11, 0, 0, 0, 1, 0]))).toThrow(
      /Truncated/i,
    );
    expect(() => decodeVoiceBinaryFrame(new Uint8Array([0x99, 0, 0, 0, 1]))).toThrow(
      /Unknown voice binary frame type/i,
    );
  });
});
