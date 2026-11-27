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

function createBoostedTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  wrapT: THREE.Wrapping = THREE.ClampToEdgeWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = repeatX > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrapT;
  if (repeatX !== 1 || repeatY !== 1) {
    tex.repeat.set(repeatX, repeatY);
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 dark indigo-slate cyber acoustic panel wallpaper with subtle hex/circuit micro-lines.
 * Generated once at boot.
 */
export function createCreamWallpaperTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#16182c');
  grad.addColorStop(0.55, '#1e2139');
  grad.addColorStop(1, '#191b30');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Vertical cyber acoustic slat grooves (32px cadence, seamless horizontally)
  for (let x = 0; x < 512; x += 32) {
    ctx.fillStyle = 'rgba(10, 12, 24, 0.55)';
    ctx.fillRect(x, 0, 3, 512);
    ctx.fillStyle = 'rgba(72, 82, 130, 0.16)';
    ctx.fillRect(x + 3, 0, 2, 512);
  }

  // Horizontal architectural panel seam
  ctx.fillStyle = 'rgba(12, 14, 28, 0.5)';
  ctx.fillRect(0, 254, 512, 4);
  ctx.fillStyle = 'rgba(92, 225, 230, 0.14)';
  ctx.fillRect(0, 258, 512, 1);

  // Subtle hex / circuit micro-lines (cyan & soft violet)
  ctx.strokeStyle = 'rgba(92, 225, 230, 0.12)';
  ctx.lineWidth = 1.25;
  const traces: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [[0, 96], [64, 96], [88, 120], [160, 120], [184, 96], [256, 96]],
    [[256, 96], [320, 96], [344, 72], [432, 72], [456, 96], [512, 96]],
    [[0, 368], [96, 368], [120, 392], [224, 392], [248, 368], [352, 368], [376, 392], [512, 392]],
  ];
  for (const poly of traces) {
    ctx.beginPath();
    for (let i = 0; i < poly.length; i++) {
      const pt = poly[i]!;
      if (i === 0) ctx.moveTo(pt[0], pt[1]);
      else ctx.lineTo(pt[0], pt[1]);
    }
    ctx.stroke();
    for (let i = 1; i < poly.length - 1; i++) {
      const pt = poly[i]!;
      ctx.fillStyle = 'rgba(92, 225, 230, 0.24)';
      ctx.fillRect(pt[0] - 2, pt[1] - 2, 4, 4);
    }
  }

  // Subtle hex lattice cells
  ctx.strokeStyle = 'rgba(162, 136, 255, 0.08)';
  ctx.lineWidth = 1;
  const hexR = 20;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const cx = col * 96 + (row % 2) * 48 + 24;
      const cy = row * 128 + 188;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = (Math.PI / 3) * k + Math.PI / 6;
        const px = cx + Math.cos(ang) * hexR;
        const py = cy + Math.sin(ang) * hexR;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  // Deterministic subtle tactile matte grain
  let seed = 0x51a7;
  for (let i = 0; i < 2400; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed % 512;
    const y = (seed >>> 9) % 512;
    const alpha = ((seed >>> 18) % 8) * 0.004;
    ctx.fillStyle = i % 2 === 0 ? `rgba(180,205,255,${alpha})` : `rgba(8,10,20,${alpha * 1.4})`;
    ctx.fillRect(x, y, 2, 2);
  }

  return createBoostedTexture(canvas, 3, 1, THREE.ClampToEdgeWrapping);
}

/**
 * 512x512 dark satin indigo-walnut/slate herringbone parquet floor with subtle cyan inlay.
 * Tiles seamlessly across the loft floor.
 */
export function createWarmWoodFloorTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#181829';
  ctx.fillRect(0, 0, 512, 512);

  // Seamless chevron/herringbone parquet modules (8 columns x 16 rows = 512x512)
  const colW = 64;
  const rowH = 32;
  let seed = 0x9b31;

  for (let row = -1; row < 17; row++) {
    for (let col = 0; col < 8; col++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const tone = ((seed % 15) - 7) * 1.1;
      const isRight = col % 2 === 0;
      const baseR = isRight ? 34 : 30;
      const baseG = isRight ? 35 : 31;
      const baseB = isRight ? 56 : 51;
      const r = Math.max(16, Math.round(baseR + tone));
      const g = Math.max(16, Math.round(baseG + tone));
      const b = Math.max(28, Math.round(baseB + tone * 1.3));

      const x0 = col * colW;
      const y0 = row * rowH;
      const dy = isRight ? -rowH * 0.5 : rowH * 0.5;

      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + colW, y0 + dy);
      ctx.lineTo(x0 + colW, y0 + dy + rowH);
      ctx.lineTo(x0, y0 + rowH);
      ctx.closePath();
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();

      // Satin bevel seam
      ctx.strokeStyle = 'rgba(11, 11, 22, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Subtle wood grain highlight inside plank
      ctx.strokeStyle = 'rgba(130, 145, 200, 0.05)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 6, y0 + rowH * 0.45);
      ctx.lineTo(x0 + colW - 6, y0 + dy + rowH * 0.45);
      ctx.stroke();
    }
  }

  // Subtle geometric cyan/violet inlay grid along major 256px tile modules
  ctx.strokeStyle = 'rgba(92, 225, 230, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(1, 1, 510, 510);
  ctx.beginPath();
  ctx.moveTo(256, 0);
  ctx.lineTo(256, 512);
  ctx.moveTo(0, 256);
  ctx.lineTo(512, 256);
  ctx.stroke();

  return createBoostedTexture(canvas, 4, 4, THREE.RepeatWrapping);
}

/**
 * 512x512 cyber octagonal/rounded glowing-edge stage rug texture.
 */
export function createPlushRugTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const cx = 256;
  const cy = 256;

  // Deep velvety indigo-plum base
  const grad = ctx.createRadialGradient(cx, cy, 24, cx, cy, 252);
  grad.addColorStop(0, '#272248');
  grad.addColorStop(0.68, '#1e1b38');
  grad.addColorStop(0.92, '#17142b');
  grad.addColorStop(1, '#121022');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle woven concentric rings
  ctx.strokeStyle = 'rgba(168, 148, 240, 0.09)';
  ctx.lineWidth = 1.5;
  for (const r of [76, 128, 176]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Glowing electric-cyan octagonal cyber trim
  const drawOctagon = (radius: number) => {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI / 4) * i + Math.PI / 8;
      const x = cx + Math.cos(a) * radius;
      const y = cy + Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.shadowColor = '#5ce1e6';
  ctx.shadowBlur = 14;
  ctx.strokeStyle = '#5ce1e6';
  ctx.lineWidth = 5;
  drawOctagon(226);
  ctx.stroke();
  ctx.restore();

  // Inner coral-magenta segmented accent ring
  ctx.strokeStyle = 'rgba(255, 117, 143, 0.65)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([28, 14]);
  drawOctagon(208);
  ctx.stroke();
  ctx.setLineDash([]);

  // Center stage reticle ticks
  ctx.strokeStyle = 'rgba(92, 225, 230, 0.25)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI / 4) * i;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 145, cy + Math.sin(a) * 145);
    ctx.lineTo(cx + Math.cos(a) * 190, cy + Math.sin(a) * 190);
    ctx.stroke();
  }

  return createBoostedTexture(canvas);
}

/**
 * 128x128 soft lavender (#3A2E5C) contact shadow texture (zero black shadows).
 */
export function createLavenderContactShadowTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(128, 128);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(58, 46, 92, 0.62)');
  grad.addColorStop(0.55, 'rgba(58, 46, 92, 0.26)');
  grad.addColorStop(1, 'rgba(58, 46, 92, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 transparent-sky Cyber-City Skyline texture layered over dynamic sky + stars.
 */
export function createCitySkylineTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.clearRect(0, 0, 512, 512);

  // Subtle horizon atmospheric neon glow
  const horizonGrad = ctx.createLinearGradient(0, 240, 0, 512);
  horizonGrad.addColorStop(0, 'rgba(28, 24, 60, 0)');
  horizonGrad.addColorStop(0.5, 'rgba(72, 56, 130, 0.42)');
  horizonGrad.addColorStop(1, 'rgba(18, 20, 42, 0.92)');
  ctx.fillStyle = horizonGrad;
  ctx.fillRect(0, 240, 512, 272);

  let seed = 0x4c1d;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed % 1000) / 1000;
  };

  // Far skyline layer
  const farBuildings = [
    { x: 0, w: 58, h: 210 },
    { x: 54, w: 66, h: 265 },
    { x: 116, w: 54, h: 195 },
    { x: 164, w: 82, h: 310 },
    { x: 240, w: 62, h: 245 },
    { x: 298, w: 78, h: 290 },
    { x: 372, w: 68, h: 230 },
    { x: 436, w: 76, h: 270 },
  ];

  for (const b of farBuildings) {
    const topY = 512 - b.h;
    ctx.fillStyle = '#151833';
    ctx.fillRect(b.x, topY, b.w, b.h);
    // Faint neon crown trim
    ctx.fillStyle = nextRand() > 0.5 ? 'rgba(92, 225, 230, 0.32)' : 'rgba(255, 117, 143, 0.28)';
    ctx.fillRect(b.x + 2, topY, b.w - 4, 2);

    // Distant dim window grid
    for (let wy = topY + 12; wy < 470; wy += 10) {
      for (let wx = b.x + 6; wx < b.x + b.w - 8; wx += 8) {
        if (nextRand() > 0.58) {
          ctx.fillStyle =
            nextRand() > 0.72
              ? 'rgba(110, 235, 255, 0.36)'
              : nextRand() > 0.45
                ? 'rgba(255, 200, 140, 0.28)'
                : 'rgba(200, 160, 255, 0.22)';
          ctx.fillRect(wx, wy, 4, 5);
        }
      }
    }
  }

  // Near cyber megastructures with spires & holographic signs
  const nearBuildings = [
    { x: 14, w: 72, h: 175, spire: true },
    { x: 102, w: 86, h: 225, spire: false },
    { x: 210, w: 78, h: 185, spire: true },
    { x: 312, w: 94, h: 235, spire: false },
    { x: 422, w: 80, h: 190, spire: true },
  ];

  for (const b of nearBuildings) {
    const topY = 512 - b.h;
    ctx.fillStyle = '#0d1024';
    ctx.fillRect(b.x, topY, b.w, b.h);
    ctx.strokeStyle = 'rgba(92, 225, 230, 0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(b.x + 0.5, topY + 0.5, b.w - 1, b.h);

    if (b.spire) {
      const sx = b.x + b.w * 0.5;
      ctx.fillStyle = '#1d2448';
      ctx.fillRect(sx - 2, topY - 28, 4, 28);
      ctx.fillStyle = '#ff6b9d';
      ctx.fillRect(sx - 2, topY - 31, 4, 4);
    }

    // Crisp near windows
    for (let wy = topY + 14; wy < 498; wy += 12) {
      for (let wx = b.x + 8; wx < b.x + b.w - 10; wx += 10) {
        const roll = nextRand();
        if (roll > 0.48) {
          ctx.fillStyle =
            roll > 0.85
              ? '#6cf0ff'
              : roll > 0.68
                ? '#ff94c2'
                : 'rgba(255, 222, 165, 0.72)';
          ctx.fillRect(wx, wy, 5, 6);
        }
      }
    }
  }

  // Glowing monorail track & light streak across lower skyline
  ctx.fillStyle = 'rgba(18, 22, 46, 0.95)';
  ctx.fillRect(0, 444, 512, 8);
  ctx.fillStyle = 'rgba(92, 225, 230, 0.65)';
  ctx.fillRect(0, 444, 512, 2);
  ctx.fillStyle = '#6cf0ff';
  ctx.fillRect(148, 440, 44, 4);
  ctx.fillStyle = '#ff758f';
  ctx.fillRect(360, 440, 34, 4);

  return createBoostedTexture(canvas);
}

/**
 * 256x384 vertical syntax-highlighted IDE code & telemetry monitor texture.
 */
export function createCodeMonitorCanvas(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 384);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#090d1b';
  ctx.fillRect(0, 0, 256, 384);

  // IDE header bar
  ctx.fillStyle = '#131a33';
  ctx.fillRect(0, 0, 256, 26);
  ctx.fillStyle = '#5ce1e6';
  ctx.fillRect(0, 25, 256, 2);
  ctx.fillStyle = '#a6f0ff';
  ctx.font = 'bold 11px monospace';
  ctx.fillText('neeko-core.ts  ●  LIVE', 12, 17);

  // Gutter
  ctx.fillStyle = '#0e1429';
  ctx.fillRect(0, 27, 26, 286);

  const lines: ReadonlyArray<{ text: string; color: string }> = [
    { text: 'import { Loft } from "@neeko";', color: '#8be9fd' },
    { text: 'const mood = bridge.frame;', color: '#d6ccff' },
    { text: 'export function tick(dt) {', color: '#ff79c6' },
    { text: '  if (dt > 0.05) dt = 0.05;', color: '#f1fa8c' },
    { text: '  gaze.trackCamera(dt);', color: '#50fa7b' },
    { text: '  bloom.guardPass(0.92);', color: '#8be9fd' },
    { text: '  neon.pulse(beatPhase);', color: '#ff79c6' },
    { text: '  soul.whisper("おかえり");', color: '#ffb86c' },
    { text: '  return renderOk(dt);', color: '#50fa7b' },
    { text: '}', color: '#d6ccff' },
    { text: '// Telemetry Guardrail', color: '#6272a4' },
    { text: 'const BUDGET = { dc: 90 };', color: '#8be9fd' },
    { text: 'assertZeroAllocInUseFrame();', color: '#f1fa8c' },
  ];

  ctx.font = '10.5px monospace';
  lines.forEach((line, idx) => {
    const y = 48 + idx * 20;
    ctx.fillStyle = '#475580';
    ctx.fillText(String(idx + 1).padStart(2, '0'), 6, y);
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, 34, y);
  });

  // Bottom GPU / Telemetry panel
  ctx.fillStyle = '#111830';
  ctx.fillRect(10, 316, 236, 56);
  ctx.strokeStyle = 'rgba(92, 225, 230, 0.4)';
  ctx.strokeRect(10.5, 316.5, 235, 55);

  ctx.fillStyle = '#5ce1e6';
  ctx.font = 'bold 10px monospace';
  ctx.fillText('NEURAL LINK · 60Hz LOCKED', 20, 334);

  const bars = [0.42, 0.68, 0.54, 0.85, 0.62, 0.78, 0.48, 0.91, 0.7, 0.56, 0.82, 0.64];
  bars.forEach((v, i) => {
    const bh = Math.round(v * 20);
    ctx.fillStyle = i % 3 === 0 ? '#ff758f' : '#5ce1e6';
    ctx.fillRect(20 + i * 18, 364 - bh, 11, bh);
  });

  return createBoostedTexture(canvas);
}

/**
 * Generates crisp dark-backed neon text signage for wall emblems & door signs.
 */
export function createNeonSignTexture(
  primaryText: string,
  secondaryText: string | null,
  primaryHex: string,
  secondaryHex: string,
  width = 512,
  height = 128,
): THREE.CanvasTexture | null {
  const pair = makeCanvas(width, height);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#0c0f20';
  ctx.fillRect(0, 0, width, height);

  // Subtle corner frame
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 3;
  ctx.strokeRect(6, 6, width - 12, height - 12);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = primaryHex;
  ctx.shadowBlur = 16;
  ctx.fillStyle = primaryHex;
  ctx.font = `bold ${Math.round(height * (secondaryText ? 0.36 : 0.48))}px monospace`;
  ctx.fillText(primaryText, width / 2, secondaryText ? height * 0.42 : height * 0.52);

  if (secondaryText) {
    ctx.shadowColor = secondaryHex;
    ctx.shadowBlur = 10;
    ctx.fillStyle = secondaryHex;
    ctx.font = `bold ${Math.round(height * 0.18)}px monospace`;
    ctx.fillText(secondaryText, width / 2, height * 0.76);
  }
  ctx.restore();

  return createBoostedTexture(canvas);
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

      // Dark Cyber-OS HUD canvas
      ctx.fillStyle = '#0b1021';
      ctx.fillRect(0, 0, width, height);

      // Subtle holographic grid
      ctx.strokeStyle = 'rgba(92, 225, 230, 0.06)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < width; gx += 32) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 0; gy < height; gy += 32) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      // Header HUD bar
      ctx.fillStyle = '#131c38';
      ctx.fillRect(10, 10, width - 20, Math.round(height * 0.11));
      ctx.fillStyle = accentCss;
      ctx.fillRect(10, 10, width - 20, 4);

      ctx.fillStyle = '#7de8ff';
      ctx.font = `bold ${Math.round(height * 0.052)}px monospace`;
      ctx.fillText('NEEKO-OS v2.4 // HUD', 20, Math.round(height * 0.095));

      const kaomoji =
        ambient.monitorMode === 'ci_alert'
          ? '( >_< )!!'
          : ambient.monitorMode === 'approval_pending'
            ? '( ·_· )?'
            : ambient.monitorMode === 'dreaming'
              ? '(∪｡∪)｡zzZ'
              : '( ◕‿◕ )✿';

      ctx.save();
      ctx.shadowColor = accentCss;
      ctx.shadowBlur = 10;
      ctx.fillStyle = '#f2f7ff';
      ctx.font = `bold ${Math.round(height * 0.165)}px system-ui, sans-serif`;
      ctx.fillText(kaomoji, 22, Math.round(height * 0.39));
      ctx.restore();

      ctx.fillStyle = '#9fe8ff';
      ctx.font = `600 ${Math.round(height * 0.08)}px system-ui, sans-serif`;
      ctx.fillText(ambient.label.slice(0, 22), 22, Math.round(height * 0.56));

      if (ambient.activeTool) {
        const boxY = Math.round(height * 0.65);
        const boxH = Math.round(height * 0.24);
        ctx.fillStyle = 'rgba(20, 34, 64, 0.88)';
        ctx.fillRect(18, boxY, width - 36, boxH);
        ctx.strokeStyle = accentCss;
        ctx.lineWidth = 2;
        ctx.strokeRect(18, boxY, width - 36, boxH);

        ctx.fillStyle = '#6cf0ff';
        ctx.font = `bold ${Math.round(height * 0.068)}px monospace`;
        ctx.fillText(`> ${ambient.activeTool.label.slice(0, 24)}`, 28, Math.round(height * 0.77));

        ctx.fillStyle = '#ff85b3';
        ctx.font = `500 ${Math.round(height * 0.052)}px monospace`;
        ctx.fillText(
          `[${ambient.activeTool.toolName.toUpperCase()}] ${ambient.activeTool.status}`,
          28,
          Math.round(height * 0.855),
        );
      } else {
        ctx.fillStyle = 'rgba(92, 225, 230, 0.78)';
        ctx.font = `500 ${Math.round(height * 0.064)}px monospace`;
        ctx.fillText('SYS: NOMINAL · CLICK TO INSPECT', 22, Math.round(height * 0.82));
      }

      // Crisp OLED/CRT scanlines
      ctx.fillStyle = 'rgba(6, 10, 22, 0.24)';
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

/**
 * Dark-glass Holo Mood Board HUD texture.
 */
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

      // Dark translucent-feel holo glass backing
      const grad = ctx.createLinearGradient(0, 0, 384, 256);
      grad.addColorStop(0, '#0f1428');
      grad.addColorStop(1, '#191836');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 384, 256);

      // Subtle holographic scanlines
      ctx.fillStyle = 'rgba(92, 225, 230, 0.04)';
      for (let y = 0; y < 256; y += 6) {
        ctx.fillRect(0, y, 384, 1);
      }

      // Glowing HUD corner brackets
      ctx.strokeStyle = '#5ce1e6';
      ctx.lineWidth = 3;
      const bLen = 22;
      ctx.beginPath();
      ctx.moveTo(12, 12 + bLen); ctx.lineTo(12, 12); ctx.lineTo(12 + bLen, 12);
      ctx.moveTo(372 - bLen, 12); ctx.lineTo(372, 12); ctx.lineTo(372, 12 + bLen);
      ctx.moveTo(12, 244 - bLen); ctx.lineTo(12, 244); ctx.lineTo(12 + bLen, 244);
      ctx.moveTo(372 - bLen, 244); ctx.lineTo(372, 244); ctx.lineTo(372, 244 - bLen);
      ctx.stroke();

      ctx.fillStyle = '#6cf0ff';
      ctx.font = 'bold 19px monospace';
      ctx.fillText(`HOLO-BOARD // ${dateLabel}`, 26, 46);

      ctx.fillStyle = '#ff7eb6';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(`心情: ${moodLabel}`, 26, 108);

      ctx.fillStyle = '#a8ecff';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.fillText(`窗外: ${weatherLabel}`, 26, 156);

      ctx.fillStyle = pendingApprovalCount > 0 ? '#ff4d79' : '#b7a8e8';
      ctx.font = pendingApprovalCount > 0 ? 'bold 17px system-ui, sans-serif' : '500 16px system-ui, sans-serif';
      ctx.fillText(
        pendingApprovalCount > 0 ? `⚠ 待审批事项: ${pendingApprovalCount} 项` : '“才没有在等你回家呢…”',
        26,
        214,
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
 * Dynamic projection wall cyber-neon synthwave visualizer slot.
 * Computes approximate dominant color without GPU readback for Screen Bounce Light.
 */
export function createProjectionCanvasSlot(): ProjectionCanvasController {
  const pair = makeCanvas(256, 144);
  if (!pair) {
    return {
      texture: null,
      dominantRgb: [0.36, 0.88, 0.92],
      step() {},
      dispose() {},
    };
  }
  const [canvas, ctx] = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const dominantRgb: [number, number, number] = [0.36, 0.88, 0.92];
  let lastDrawSig = '';

  return {
    texture,
    dominantRgb,
    step(phaseSec: number, cinemaPreviewActive = false) {
      const rate = cinemaPreviewActive ? 4 : 2;
      const bucket = Math.floor(phaseSec * rate);
      const sig = `${cinemaPreviewActive ? '1' : '0'}:${bucket}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      const speed = cinemaPreviewActive ? 1.8 : 0.7;
      const wave = 0.5 + 0.5 * Math.sin(phaseSec * speed);
      const wave2 = 0.5 + 0.5 * Math.cos(phaseSec * speed * 0.75);

      // Synthwave deep cosmic sky
      const skyGrad = ctx.createLinearGradient(0, 0, 0, 144);
      skyGrad.addColorStop(0, '#0d0920');
      skyGrad.addColorStop(0.58, cinemaPreviewActive ? '#2c1554' : '#1b143b');
      skyGrad.addColorStop(1, '#100c24');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, 256, 144);

      // Synthwave glowing horizon sun
      const sunGrad = ctx.createLinearGradient(0, 26, 0, 88);
      sunGrad.addColorStop(0, cinemaPreviewActive ? '#ff6ba8' : '#7b61ff');
      sunGrad.addColorStop(1, '#5ce1e6');
      ctx.fillStyle = sunGrad;
      ctx.beginPath();
      ctx.arc(128, 66, cinemaPreviewActive ? 34 : 28, 0, Math.PI * 2);
      ctx.fill();

      // Horizontal sun scan-cuts
      ctx.fillStyle = '#150f30';
      for (let sy = 56; sy < 94; sy += 7) {
        ctx.fillRect(90, sy, 76, 2.5);
      }

      // Perspective cyber-grid floor (bottom half)
      ctx.fillStyle = '#0e0b20';
      ctx.fillRect(0, 86, 256, 58);
      ctx.strokeStyle = cinemaPreviewActive ? 'rgba(92, 225, 230, 0.65)' : 'rgba(92, 225, 230, 0.38)';
      ctx.lineWidth = 1;
      for (let i = -5; i <= 5; i++) {
        ctx.beginPath();
        ctx.moveTo(128 + i * 12, 86);
        ctx.lineTo(128 + i * 38, 144);
        ctx.stroke();
      }
      const scroll = (phaseSec * (cinemaPreviewActive ? 1.4 : 0.45)) % 1;
      for (let row = 0; row < 5; row++) {
        const t = (row + scroll) / 5;
        const gy = 86 + t * t * 58;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(256, gy);
        ctx.stroke();
      }

      // Spectrum visualizer bars
      const barCount = 16;
      for (let i = 0; i < barCount; i++) {
        const hNorm =
          0.25 +
          0.75 *
            (0.5 + 0.5 * Math.sin(phaseSec * (cinemaPreviewActive ? 4.2 : 1.6) + i * 0.72));
        const bh = Math.round(hNorm * (cinemaPreviewActive ? 34 : 18));
        ctx.fillStyle = i % 2 === 0 ? '#5ce1e6' : '#ff758f';
        ctx.fillRect(20 + i * 14, 86 - bh, 8, bh);
      }

      ctx.fillStyle = 'rgba(232, 248, 255, 0.92)';
      ctx.font = 'bold 10.5px monospace';
      ctx.fillText(
        cinemaPreviewActive ? 'SYNTH CINEMA · WATCH PARTY LIVE' : 'NEEKO CINEMA · STANDBY',
        14,
        134,
      );

      // Compute bounce light dominant color (cyan/magenta synthwave balance)
      dominantRgb[0] = (cinemaPreviewActive ? 0.52 + wave * 0.42 : 0.32 + wave * 0.25);
      dominantRgb[1] = (cinemaPreviewActive ? 0.48 + wave2 * 0.35 : 0.56 + wave2 * 0.22);
      dominantRgb[2] = (cinemaPreviewActive ? 0.85 + (1 - wave) * 0.14 : 0.82 + wave * 0.15);
      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}
