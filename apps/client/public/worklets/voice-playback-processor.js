/**
 * AudioWorkletProcessor playing 24kHz Int16 PCM upsampled to native `sampleRate`
 * through a fixed ring buffer, applying a 150ms fade-in envelope on new turns
 * to help iOS hardware AEC converge, and reporting actual consumed `playedMs`.
 */
class VoicePlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sourceRate = 24000;
    this.capacity = Math.max(4096, Math.round(sampleRate * 45));
    this.ring = new Float32Array(this.capacity);
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
    this.activeTurnId = 0;
    this.activeEpoch = 0;
    this.consumedSamples = 0;
    this.wasPlaying = false;
    this.fadeInSamples = Math.round(sampleRate * 0.15);
    this.samplesSinceReport = 0;
    this.reportIntervalSamples = Math.round(sampleRate * 0.04);

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'clear') {
        this.clearBuffer(msg.turnId ?? 0, msg.epoch);
        return;
      }
      if (msg.type === 'enqueue' && msg.pcm24Buffer) {
        const turnId = msg.turnId ?? 0;
        const epochChanged = typeof msg.epoch === 'number' && msg.epoch !== this.activeEpoch;
        if (turnId !== this.activeTurnId || epochChanged) {
          this.clearBuffer(turnId, msg.epoch);
        }
        this.enqueueInt16(new Int16Array(msg.pcm24Buffer));
      }
    };
  }

  clearBuffer(newTurnId, newEpoch) {
    this.activeTurnId = newTurnId;
    if (typeof newEpoch === 'number') {
      this.activeEpoch = newEpoch;
    }
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
    this.consumedSamples = 0;
    this.samplesSinceReport = 0;
    this.wasPlaying = false;
  }

  enqueueInt16(pcm24) {
    if (pcm24.length === 0) return;
    const ratio = this.sourceRate / sampleRate;
    const outLen = Math.max(1, Math.round(pcm24.length / ratio));
    for (let i = 0; i < outLen; i += 1) {
      const srcPos = i * ratio;
      const idx0 = Math.min(Math.floor(srcPos), pcm24.length - 1);
      const idx1 = Math.min(idx0 + 1, pcm24.length - 1);
      const frac = srcPos - idx0;
      const s0 = pcm24[idx0] / 32768;
      const s1 = pcm24[idx1] / 32768;
      const val = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));

      if (this.count === this.capacity) {
        this.readPos = (this.readPos + 1) % this.capacity;
        this.count -= 1;
      }
      this.ring[this.writePos] = val;
      this.writePos = (this.writePos + 1) % this.capacity;
      this.count += 1;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;

    const toRead = Math.min(out.length, this.count);
    for (let i = 0; i < toRead; i += 1) {
      let sample = this.ring[this.readPos];
      this.readPos = (this.readPos + 1) % this.capacity;
      if (this.fadeInSamples > 0 && this.consumedSamples < this.fadeInSamples) {
        sample *= this.consumedSamples / this.fadeInSamples;
      }
      out[i] = sample;
      this.consumedSamples += 1;
    }
    this.count -= toRead;
    if (toRead < out.length) {
      out.fill(0, toRead);
    }

    this.samplesSinceReport += out.length;
    const isPlaying = toRead > 0 || this.count > 0;
    if (isPlaying) {
      this.wasPlaying = true;
    }
    if (this.wasPlaying && !isPlaying) {
      this.wasPlaying = false;
      this.samplesSinceReport = 0;
      const playedMs = Math.round((this.consumedSamples / sampleRate) * 1000);
      this.port.postMessage({
        type: 'progress',
        turnId: this.activeTurnId,
        epoch: this.activeEpoch,
        playedMs,
        playing: false,
      });
    } else if (this.samplesSinceReport >= this.reportIntervalSamples) {
      this.samplesSinceReport = 0;
      if (isPlaying) {
        const playedMs = Math.round((this.consumedSamples / sampleRate) * 1000);
        this.port.postMessage({
          type: 'progress',
          turnId: this.activeTurnId,
          epoch: this.activeEpoch,
          playedMs,
          playing: true,
        });
      }
    }

    return true;
  }
}

registerProcessor('voice-playback-processor', VoicePlaybackProcessor);
