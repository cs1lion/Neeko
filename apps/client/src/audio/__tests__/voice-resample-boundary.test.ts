import { describe, expect, it } from 'vitest';
import { PlaybackQueuePlayer } from '../audio-dsp.js';

function consumeAll(player: PlaybackQueuePlayer, blockSize: number): number {
  const block = new Float32Array(blockSize);
  let total = 0;
  for (let i = 0; i < 1_000; i += 1) {
    const read = player.readOutputBlock(block);
    if (read <= 0) break;
    total += read;
  }
  return total;
}

describe('24kHz downlink → native AudioContext resampling boundaries (44.1k / 48k)', () => {
  it.each([
    [48_000, 48_000],
    [44_100, 44_100],
  ])('upsamples 1000ms @24kHz to %i samples at %iHz with playedMs≈1000', (rate) => {
    const player = new PlaybackQueuePlayer({
      sourceSampleRateHz: 24_000,
      outputSampleRateHz: rate,
      fadeInMs: 150,
      capacitySeconds: 2,
    });
    const pcm = new Int16Array(24_000); // exactly 1000ms of 24kHz audio
    pcm.fill(12_000);
    player.enqueuePcm16(1, pcm);

    const consumed = consumeAll(player, Math.max(64, Math.round(rate / 100)));
    expect(Math.abs(consumed - rate)).toBeLessThanOrEqual(1);
    expect(Math.abs(player.getPlayedMs() - 1_000)).toBeLessThanOrEqual(1);
  });
});
