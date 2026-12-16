import { MAX_VOICE_VISION_BYTES } from '@neeko/protocol';

/** iPhone-friendly frame budget: long edge <= 512px, JPEG q=0.72 (hard cap 120KB). */
export const VISION_CAPTURE_MAX_EDGE_PX = 512;
export const VISION_CAPTURE_JPEG_QUALITY = 0.72;
export const VISION_CAPTURE_TARGET_BYTES = 48 * 1024;
/** Fallback quality ladder applied only when the frame still exceeds the budget. */
export const VISION_CAPTURE_QUALITY_LADDER = [0.72, 0.6, 0.5] as const;

export type VisionCaptureFailureReason =
  | 'video_not_ready'
  | 'canvas_unavailable'
  | 'encode_failed'
  | 'payload_too_large';
// TODO(fast-brain-v2/slice-1): add `'unchanged_skipped'` failure/skip reason and
// `VisionFrameChangeGate` (reusable 96x60 grayscale buffer, MAD threshold 1.5,
// 9_000ms static heartbeat, unconditional manual bypass) before 512px JPEG encode.
// See `docs/FAST_BRAIN_V2_PLAN.md#1-slice-1`.

export interface VisionCaptureResult {
  readonly jpegBytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly timestampMs: number;
  readonly quality: number;
}

export type VisionCaptureOutcome =
  | { readonly ok: true; readonly result: VisionCaptureResult }
  | { readonly ok: false; readonly reason: VisionCaptureFailureReason; readonly bytes?: number };

export function computeVisionScaledSize(
  srcW: number,
  srcH: number,
  maxEdgePx: number = VISION_CAPTURE_MAX_EDGE_PX,
): { width: number; height: number } {
  const scale = Math.min(1, maxEdgePx / Math.max(1, srcW, srcH));
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

export function describeVisionFailure(reason: VisionCaptureFailureReason): string {
  switch (reason) {
    case 'video_not_ready':
      return '镜头尚未就绪，请等 1 秒再点';
    case 'canvas_unavailable':
      return '无法创建画布';
    case 'encode_failed':
      return '画面编码失败';
    case 'payload_too_large':
      return '画面压缩后仍超过 120KB';
    default:
      return '未知错误';
  }
}

export function isCameraConstraintFailure(err: unknown): boolean {
  const name = err instanceof Error ? err.name : '';
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

export function describeCameraError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'video_not_ready') {
    return '摄像头启动超时（画面未就绪），请重试';
  }
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '摄像头权限被拒绝：请在 iOS「设置 > Safari > 相机」允许后重试';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return '未找到可用摄像头';
    case 'NotReadableError':
    case 'TrackStartError':
      return '摄像头被其他 App 占用或系统限制，请关闭其他相机 App 后重试';
    case 'OverconstrainedError':
      return '摄像头不支持请求的分辨率/朝向';
    default:
      return `摄像头启动失败：${message}`;
  }
}

/**
 * iOS Safari needs a DOM-attached, `playsInline` + `muted` + `autoplay` video
 * before it decodes frames. Wait for `loadedmetadata` AND `videoWidth > 0`.
 */
export async function waitForVideoReady(
  video: HTMLVideoElement,
  timeoutMs = 4_000,
  pollMs = 120,
): Promise<boolean> {
  if (video.videoWidth > 0 && video.readyState >= 2) return true;

  const deadline = Date.now() + timeoutMs;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('loadedmetadata', finish);
      video.removeEventListener('canplay', finish);
      resolve();
    };
    video.addEventListener('loadedmetadata', finish, { once: true });
    video.addEventListener('canplay', finish, { once: true });
    setTimeout(finish, Math.max(0, deadline - Date.now()));
  });

  while (Date.now() < deadline) {
    if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2;
}

export async function captureVisionFrameDetailed(
  video: HTMLVideoElement,
  options: {
    maxEdgePx?: number;
    targetBytes?: number;
    quality?: number;
  } = {},
): Promise<VisionCaptureOutcome> {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return { ok: false, reason: 'video_not_ready' };
  }

  const maxEdgePx = options.maxEdgePx ?? VISION_CAPTURE_MAX_EDGE_PX;
  const targetBytes = options.targetBytes ?? VISION_CAPTURE_TARGET_BYTES;

  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  const { width, height } = computeVisionScaledSize(srcW, srcH, maxEdgePx);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false, reason: 'canvas_unavailable' };
  ctx.drawImage(video, 0, 0, width, height);

  const encodeAtQuality = (quality: number) =>
    new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    });

  let blob: Blob | null = null;
  let usedQuality = VISION_CAPTURE_JPEG_QUALITY;
  for (const quality of VISION_CAPTURE_QUALITY_LADDER) {
    usedQuality = quality;
    blob = await encodeAtQuality(quality);
    if (!blob) return { ok: false, reason: 'encode_failed' };
    if (blob.size <= targetBytes) break;
  }
  if (!blob) return { ok: false, reason: 'encode_failed' };
  if (blob.size > MAX_VOICE_VISION_BYTES) {
    return { ok: false, reason: 'payload_too_large', bytes: blob.size };
  }

  const buf = await blob.arrayBuffer();
  return {
    ok: true,
    result: {
      jpegBytes: new Uint8Array(buf),
      width,
      height,
      timestampMs: Date.now(),
      quality: usedQuality,
    },
  };
}

/** Backward-compatible wrapper: null on any capture failure. */
export async function captureVisionFrame(
  video: HTMLVideoElement,
  options: { maxEdgePx?: number; targetBytes?: number } = {},
): Promise<VisionCaptureResult | null> {
  const outcome = await captureVisionFrameDetailed(video, options);
  return outcome.ok ? outcome.result : null;
}
