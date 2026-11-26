import crypto from 'node:crypto';

/** Stable 8-char content hash used to bust the 7-day `max-age=604800` PCM cache. */
export function fillerContentHash8(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 8);
}

export function buildFillerAudioUrl(fillerId, buffer) {
  return `/audio/fillers/${fillerId}.pcm?v=${fillerContentHash8(buffer)}`;
}
