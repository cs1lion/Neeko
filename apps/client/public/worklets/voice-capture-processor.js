/**
 * AudioWorkletProcessor capturing native-rate microphone Float32 blocks,
 * downsampling via linear interpolation to 16kHz Int16 PCM, and posting
 * 20ms (320-sample) chunks + RMS energy to the main thread with zero steady-state GC.
 */
class VoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 320; // 20ms @ 16kHz
    this.chunkBuf = new Int16Array(this.chunkSamples);
    this.chunkOffset = 0;
    this.srcCursor = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) {
      return true;
    }

    let sumSq = 0;
    for (let i = 0; i < input.length; i += 1) {
      const s = input[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / input.length);
    const ratio = sampleRate / this.targetRate;

    while (this.srcCursor < input.length) {
      const idx0 = Math.floor(this.srcCursor);
      const idx1 = Math.min(idx0 + 1, input.length - 1);
      const frac = this.srcCursor - idx0;
      const interp = Math.max(-1, Math.min(1, input[idx0] + (input[idx1] - input[idx0]) * frac));
      this.chunkBuf[this.chunkOffset++] =
        interp < 0 ? Math.round(interp * 32768) : Math.round(interp * 32767);

      if (this.chunkOffset >= this.chunkSamples) {
        const copy = new Int16Array(this.chunkBuf);
        this.port.postMessage(
          {
            type: 'chunk',
            rms,
            durationMs: 20,
            pcm16Buffer: copy.buffer,
          },
          [copy.buffer],
        );
        this.chunkOffset = 0;
      }

      this.srcCursor += ratio;
    }

    this.srcCursor -= input.length;
    return true;
  }
}

registerProcessor('voice-capture-processor', VoiceCaptureProcessor);
