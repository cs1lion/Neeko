import type { RoomAmbientState } from '@neeko/protocol';
import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return [canvas, ctx];
}

/**
 * 256x256 matte cyber-cream micro-grain wallpaper texture (generated once at boot).
 */
export function createCreamWallpaperTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#f5ece4');
  grad.addColorStop(0.65, '#efe3da');
  grad.addColorStop(1, '#e4d6ee');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle tactile matte paper grain (deterministic LCG)
  let seed = 0x51a7;
  for (let i = 0; i < 1800; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed % 256;
    const y = (seed >>> 8) % 256;
    const alpha = ((seed >>> 16) % 10) * 0.004;
    ctx.fillStyle = i % 2 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(88,68,122,${alpha})`;
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 low-saturation warm honey-oak floor plank texture (generated once at boot).
 */
export function createWarmWoodFloorTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#d3b59d';
  ctx.fillRect(0, 0, 512, 512);

  const plankH = 64;
  let seed = 0x9b31;
  for (let row = 0; row < 8; row++) {
    const y = row * plankH;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const toneShift = ((seed % 14) - 7) * 1.1;
    const r = Math.round(211 + toneShift);
    const g = Math.round(181 + toneShift * 0.9);
    const b = Math.round(157 + toneShift * 0.75);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y + 1, 512, plankH - 2);

    // Soft wood grain streaks
    ctx.fillStyle = 'rgba(138, 102, 82, 0.07)';
    for (let s = 0; s < 10; s++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const gy = y + 6 + (seed % (plankH - 12));
      ctx.fillRect(0, gy, 512, 1.5);
    }

    // Lavender-tinted plank seam (never pure black)
    ctx.fillStyle = 'rgba(90, 72, 118, 0.16)';
    ctx.fillRect(0, y, 512, 2);
    const jointX = ((row * 173 + 80) % 440) + 32;
    ctx.fillRect(jointX, y, 2, plankH);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.needsUpdate = true;
  return tex;
}

/**
 * 256x256 plush cream-lavender woven rug texture.
 */
export function createPlushRugTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createRadialGradient(128, 128, 16, 128, 128, 126);
  grad.addColorStop(0, '#f5effb');
  grad.addColorStop(0.74, '#e9def6');
  grad.addColorStop(0.92, '#d8c5ef');
  grad.addColorStop(1, '#c8b2e5');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(128, 128, 106, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 128x128 soft lavender (#3A2E5C) contact shadow texture (zero black shadows).
 */
export function createLavenderContactShadowTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(128, 128);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(58, 46, 92, 0.56)');
  grad.addColorStop(0.55, 'rgba(58, 46, 92, 0.24)');
  grad.addColorStop(1, 'rgba(58, 46, 92, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export interface RetroMonitorCanvasController {
  readonly texture: THREE.CanvasTexture | null;
  update(ambient: RoomAmbientState, accentCss: string): void;
  dispose(): void;
}

export function createRetroMonitorCanvas(highRes: boolean): RetroMonitorCanvasController {
  const width = highRes ? 512 : 384;
  const height = highRes ? 320 : 240;
  const pair = makeCanvas(width, height);
  if (!pair) {
    return {
      texture: null,
      update() {},
      dispose() {},
    };
  }
  const [canvas, ctx] = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  let lastSig = '';

  return {
    texture,
    update(ambient: RoomAmbientState, accentCss: string) {
      const toolKey = ambient.activeTool
        ? `${ambient.activeTool.toolName}:${ambient.activeTool.status}:${ambient.activeTool.label}`
        : '';
      const sig = `${ambient.monitorMode}|${ambient.label}|${accentCss}|${toolKey}`;
      if (sig === lastSig) return;
      lastSig = sig;

      ctx.fillStyle = '#251e3d';
      ctx.fillRect(0, 0, width, height);

      // Header pill bar
      ctx.fillStyle = accentCss;
      ctx.fillRect(14, 14, width - 28, 6);

      const kaomoji =
        ambient.monitorMode === 'ci_alert'
          ? '( >_< )!!'
          : ambient.monitorMode === 'approval_pending'
            ? '( ·_· )?'
            : ambient.monitorMode === 'dreaming'
              ? '(∪｡∪)｡zzZ'
              : '( ◕‿◕ )✿';

      ctx.fillStyle = '#fff5e8';
      ctx.font = `bold ${Math.round(height * 0.17)}px system-ui, sans-serif`;
      ctx.fillText(kaomoji, 22, Math.round(height * 0.36));

      ctx.fillStyle = '#dcd0f5';
      ctx.font = `600 ${Math.round(height * 0.085)}px system-ui, sans-serif`;
      ctx.fillText(ambient.label.slice(0, 20), 22, Math.round(height * 0.56));

      if (ambient.activeTool) {
        ctx.fillStyle = 'rgba(255, 245, 232, 0.14)';
        ctx.fillRect(18, Math.round(height * 0.66), width - 36, Math.round(height * 0.22));
        ctx.fillStyle = '#a8f0ff';
        ctx.font = `500 ${Math.round(height * 0.072)}px monospace`;
        ctx.fillText(`> ${ambient.activeTool.label.slice(0, 22)}`, 26, Math.round(height * 0.8));
      } else {
        ctx.fillStyle = 'rgba(220, 208, 245, 0.55)';
        ctx.font = `500 ${Math.round(height * 0.068)}px monospace`;
        ctx.fillText('NEEKO-OS · CLICK TO INSPECT', 22, Math.round(height * 0.82));
      }

      // Subtle CRT scanlines
      ctx.fillStyle = 'rgba(18, 12, 34, 0.18)';
      for (let y = 0; y < height; y += 4) {
        ctx.fillRect(0, y, width, 1);
      }

      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}

export interface MoodWhiteboardController {
  readonly texture: THREE.CanvasTexture | null;
  update(dateLabel: string, moodLabel: string, weatherLabel: string, pendingApprovalCount?: number): void;
  dispose(): void;
}

export function createMoodWhiteboardCanvas(): MoodWhiteboardController {
  const pair = makeCanvas(384, 256);
  if (!pair) {
    return { texture: null, update() {}, dispose() {} };
  }
  const [canvas, ctx] = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  let lastSig = '';

  return {
    texture,
    update(dateLabel: string, moodLabel: string, weatherLabel: string, pendingApprovalCount = 0) {
      const sig = `${dateLabel}|${moodLabel}|${weatherLabel}|${pendingApprovalCount}`;
      if (sig === lastSig) return;
      lastSig = sig;

      ctx.fillStyle = '#fff9f2';
      ctx.fillRect(0, 0, 384, 256);

      ctx.strokeStyle = '#d8c5ef';
      ctx.lineWidth = 8;
      ctx.strokeRect(8, 8, 368, 240);

      ctx.fillStyle = '#5f4b8b';
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.fillText(`NEEKO LOFT · ${dateLabel}`, 24, 48);

      ctx.fillStyle = '#ff80ba';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(`心情: ${moodLabel}`, 24, 108);

      ctx.fillStyle = '#7d69a8';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.fillText(`窗外: ${weatherLabel}`, 24, 156);

      ctx.fillStyle = pendingApprovalCount > 0 ? '#e11d48' : '#9f8ec4';
      ctx.font = pendingApprovalCount > 0 ? 'bold 17px system-ui, sans-serif' : '500 16px system-ui, sans-serif';
      ctx.fillText(
        pendingApprovalCount > 0 ? `⚠ 待审批事项: ${pendingApprovalCount} 项` : '“才没有在等你回家呢…”',
        24,
        212,
      );

      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}

export interface ProjectionCanvasController {
  readonly texture: THREE.CanvasTexture | null;
  readonly dominantRgb: [number, number, number];
  step(phaseSec: number, cinemaPreviewActive?: boolean): void;
  dispose(): void;
}

/**
 * Dynamic projection wall CanvasTexture slot (abstraction ready for future VideoTexture).
 * Computes approximate dominant color without GPU readback for Screen Bounce Light.
 */
export function createProjectionCanvasSlot(): ProjectionCanvasController {
  const pair = makeCanvas(256, 144);
  if (!pair) {
    return {
      texture: null,
      dominantRgb: [0.58, 0.72, 0.96],
      step() {},
      dispose() {},
    };
  }
  const [canvas, ctx] = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const dominantRgb: [number, number, number] = [0.58, 0.72, 0.96];
  let lastDrawSig = '';

  return {
    texture,
    dominantRgb,
    step(phaseSec: number, cinemaPreviewActive = false) {
      // Redraw at ~4Hz during cinema preview, ~2Hz when idle
      const rate = cinemaPreviewActive ? 4 : 2;
      const bucket = Math.floor(phaseSec * rate);
      const sig = `${cinemaPreviewActive ? '1' : '0'}:${bucket}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      const speed = cinemaPreviewActive ? 1.15 : 0.45;
      const wave = 0.5 + 0.5 * Math.sin(phaseSec * speed);
      const wave2 = 0.5 + 0.5 * Math.cos(phaseSec * speed * 0.7);
      const r = cinemaPreviewActive ? Math.round(115 + wave * 135) : Math.round(135 + wave * 95);
      const g = cinemaPreviewActive ? Math.round(125 + wave2 * 115) : Math.round(130 + (1 - wave) * 65);
      const b = cinemaPreviewActive ? Math.round(190 + (1 - wave) * 62) : Math.round(215 + wave * 35);

      const grad = ctx.createLinearGradient(0, 0, 256, 144);
      grad.addColorStop(0, `rgb(${r},${g},${b})`);
      grad.addColorStop(1, cinemaPreviewActive ? `rgb(${Math.round(g * 0.75)},88,198)` : '#3a2e5c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 256, 144);

      ctx.fillStyle = cinemaPreviewActive ? 'rgba(255, 245, 232, 0.34)' : 'rgba(255, 245, 232, 0.18)';
      ctx.beginPath();
      ctx.arc(54 + wave * 145, 58 + wave2 * 24, cinemaPreviewActive ? 44 : 34, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 245, 232, 0.86)';
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText(
        cinemaPreviewActive ? 'LOFT CINEMA · WATCH PARTY PREVIEW' : 'LOFT CINEMA · STANDBY',
        16,
        126,
      );

      dominantRgb[0] = r / 255;
      dominantRgb[1] = g / 255;
      dominantRgb[2] = b / 255;
      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}
