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

function drawFourPointStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI / 4) * i - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * 512x512 Astral Glass Lab cosmic indigo wallpaper with subtly lit constellations & starfield.
 */
export function createCreamWallpaperTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#11132a');
  grad.addColorStop(0.5, '#191b38');
  grad.addColorStop(1, '#14152e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Broad window spill baked into the wall only, independent of avatar lighting.
  const spill = ctx.createLinearGradient(80, 0, 352, 430);
  spill.addColorStop(0, 'rgba(160, 146, 206, 0)');
  spill.addColorStop(.34, 'rgba(160, 146, 206, .14)');
  spill.addColorStop(.68, 'rgba(160, 146, 206, 0)');
  ctx.fillStyle = spill;
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = 'rgba(10, 11, 28, .045)';
  for (let y = 0; y < 512; y += 3) ctx.fillRect(0, y, 512, 1);

  // Faint vertical architectural panel seams (64px cadence)
  for (let x = 0; x < 512; x += 64) {
    ctx.fillStyle = 'rgba(8, 10, 24, 0.42)';
    ctx.fillRect(x, 0, 2, 512);
    ctx.fillStyle = 'rgba(144, 146, 196, 0.14)';
    ctx.fillRect(x + 2, 0, 1, 512);
  }

  // Subtly lit astral constellations across wall panels
  const constellations: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [[54, 110], [92, 82], [142, 98], [176, 68], [142, 98], [156, 148]],
    [[268, 76], [312, 114], [364, 92], [414, 136], [462, 104]],
    [[42, 310], [88, 282], [128, 326], [88, 358], [42, 310]],
    [[284, 286], [336, 260], [386, 294], [438, 268], [386, 294], [404, 344]],
  ];

  for (let c = 0; c < constellations.length; c++) {
    const poly = constellations[c]!;
    ctx.strokeStyle =
      c % 2 === 0 ? 'rgba(66, 133, 244, 0.24)' : 'rgba(155, 114, 203, 0.24)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < poly.length; i++) {
      const pt = poly[i]!;
      if (i === 0) ctx.moveTo(pt[0], pt[1]);
      else ctx.lineTo(pt[0], pt[1]);
    }
    ctx.stroke();

    for (let i = 0; i < poly.length; i++) {
      const pt = poly[i]!;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(180, 215, 255, 0.58)' : 'rgba(244, 114, 182, 0.5)';
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], i === 0 ? 2.4 : 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Deterministic faint star dust & matte grain
  let seed = 0x51a7;
  for (let i = 0; i < 160; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed % 512;
    const y = (seed >>> 9) % 512;
    const rad = ((seed >>> 20) % 3 === 0) ? 1.5 : 0.9;
    const alpha = 0.14 + ((seed >>> 16) % 10) * 0.035;
    ctx.fillStyle = i % 3 === 0 ? `rgba(244,114,182,${alpha})` : `rgba(170,210,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  return createBoostedTexture(canvas, 2, 1, THREE.ClampToEdgeWrapping);
}

/**
 * 512x512 dark cosmic indigo-slate herringbone floor with subtle astral violet inlay.
 */
export function createWarmWoodFloorTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#15162b';
  ctx.fillRect(0, 0, 512, 512);

  const colW = 64;
  const rowH = 32;
  let seed = 0x9b31;

  for (let row = -1; row < 17; row++) {
    for (let col = 0; col < 8; col++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const tone = ((seed % 15) - 7) * 1.0;
      const isRight = col % 2 === 0;
      const baseR = isRight ? 30 : 26;
      const baseG = isRight ? 31 : 27;
      const baseB = isRight ? 54 : 49;
      const r = Math.max(14, Math.round(baseR + tone));
      const g = Math.max(14, Math.round(baseG + tone));
      const b = Math.max(26, Math.round(baseB + tone * 1.3));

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

      ctx.strokeStyle = 'rgba(10, 10, 22, 0.68)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(140, 155, 225, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 6, y0 + rowH * 0.45);
      ctx.lineTo(x0 + colW - 6, y0 + dy + rowH * 0.45);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = 'rgba(66, 133, 244, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(1, 1, 510, 510);

  return createBoostedTexture(canvas, 4, 4, THREE.RepeatWrapping);
}

/**
 * 1024x1024 high-crisp circular Astral Star-Compass x Cat-Paw Rug
 * matching `room_astral_rug_and_door_atlas.png`.
 */
export function createPlushRugTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(1024, 1024);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const cx = 512;
  const cy = 512;

  ctx.clearRect(0, 0, 1024, 1024);

  // Outer cosmic rug disc
  const bgGrad = ctx.createRadialGradient(cx, cy, 48, cx, cy, 496);
  bgGrad.addColorStop(0, '#231c46');
  bgGrad.addColorStop(0.55, '#181536');
  bgGrad.addColorStop(0.92, '#111026');
  bgGrad.addColorStop(1, '#0c0b1c');
  ctx.fillStyle = bgGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, 494, 0, Math.PI * 2);
  ctx.fill();

  // Subtle radial fabric rings
  ctx.strokeStyle = 'rgba(155, 114, 203, 0.14)';
  ctx.lineWidth = 2;
  for (const r of [140, 220, 310, 415]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Glowing outer Gemini aurora ring (#4285F4 -> #9B72CB -> #F472B6)
  const ringGrad = ctx.createLinearGradient(40, 512, 984, 512);
  ringGrad.addColorStop(0, '#4285f4');
  ringGrad.addColorStop(0.5, '#9b72cb');
  ringGrad.addColorStop(1, '#f472b6');

  ctx.save();
  ctx.shadowColor = '#9b72cb';
  ctx.shadowBlur = 22;
  ctx.strokeStyle = ringGrad;
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(cx, cy, 482, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Inner concentric compass rings
  ctx.strokeStyle = 'rgba(155, 114, 203, 0.42)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, 344, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(124, 196, 250, 0.34)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 240, 0, Math.PI * 2);
  ctx.stroke();

  // 4 corner Cat-Paw Medallions + Constellation links
  const pawAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  const pawR = 398;
  for (let i = 0; i < pawAngles.length; i++) {
    const a = pawAngles[i]!;
    const px = cx + Math.cos(a) * pawR;
    const py = cy + Math.sin(a) * pawR;

    // Constellation arc line flanking each paw
    const aPrev = a - 0.38;
    const aNext = a + 0.38;
    ctx.strokeStyle = 'rgba(168, 188, 255, 0.42)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(aPrev) * 428, cy + Math.sin(aPrev) * 428);
    ctx.lineTo(px, py);
    ctx.lineTo(cx + Math.cos(aNext) * 428, cy + Math.sin(aNext) * 428);
    ctx.stroke();

    for (const dotA of [aPrev, a - 0.19, a + 0.19, aNext]) {
      ctx.fillStyle = '#e2e8ff';
      ctx.beginPath();
      ctx.arc(cx + Math.cos(dotA) * 420, cy + Math.sin(dotA) * 420, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Cat paw print upright relative to rug center
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(a + Math.PI / 2);

    ctx.fillStyle = '#f472b6';
    ctx.beginPath();
    ctx.ellipse(0, 8, 22, 16, 0, 0, Math.PI * 2);
    ctx.fill();

    const toes: ReadonlyArray<readonly [number, number, number]> = [
      [-21, -12, 0.3],
      [-7, -21, 0.1],
      [7, -21, -0.1],
      [21, -12, -0.3],
    ];
    ctx.fillStyle = '#9b72cb';
    for (const [tx, ty, trot] of toes) {
      ctx.beginPath();
      ctx.ellipse(tx, ty, 6.5, 9.5, trot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Secondary 4 diagonal compass spikes
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = 'rgba(124, 114, 232, 0.72)';
  drawFourPointStarPath(ctx, 0, 0, 225, 52);
  ctx.fill();
  ctx.restore();

  // Main faceted 4-point Gemini Star-Compass
  const outer = 328;
  const inner = 78;
  const starGrad = ctx.createLinearGradient(cx - outer, cy - outer, cx + outer, cy + outer);
  starGrad.addColorStop(0, '#7cc4fa');
  starGrad.addColorStop(0.5, '#c4b5fd');
  starGrad.addColorStop(1, '#f472b6');

  ctx.save();
  ctx.shadowColor = '#9b72cb';
  ctx.shadowBlur = 24;
  ctx.fillStyle = starGrad;
  drawFourPointStarPath(ctx, cx, cy, outer, inner);
  ctx.fill();
  ctx.restore();

  // Facet ridge highlight lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outer);
  ctx.lineTo(cx, cy + outer);
  ctx.moveTo(cx - outer, cy);
  ctx.lineTo(cx + outer, cy);
  ctx.stroke();

  // Bright core 4-point Gemini spark
  ctx.fillStyle = '#eef6ff';
  drawFourPointStarPath(ctx, cx, cy, 86, 22);
  ctx.fill();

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
 * 512x512 Aurora Borealis + Cyber-City Skyline texture layered over dynamic sky + stars.
 */
export function createCitySkylineTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.clearRect(0, 0, 512, 512);

  // Diagonal Gemini Aurora Borealis ribbons across upper bay/skylight view
  const auroraGrad = ctx.createLinearGradient(40, 30, 440, 330);
  auroraGrad.addColorStop(0, 'rgba(66, 133, 244, 0.42)');
  auroraGrad.addColorStop(0.45, 'rgba(155, 114, 203, 0.48)');
  auroraGrad.addColorStop(0.85, 'rgba(244, 114, 182, 0.34)');
  auroraGrad.addColorStop(1, 'rgba(244, 114, 182, 0)');
  ctx.save();
  ctx.fillStyle = auroraGrad;
  ctx.beginPath();
  ctx.moveTo(0, 160);
  ctx.bezierCurveTo(130, 80, 260, 220, 512, 60);
  ctx.lineTo(512, 260);
  ctx.bezierCurveTo(300, 320, 170, 210, 0, 320);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Horizon atmospheric glow
  const horizonGrad = ctx.createLinearGradient(0, 240, 0, 512);
  horizonGrad.addColorStop(0, 'rgba(28, 24, 60, 0)');
  horizonGrad.addColorStop(0.5, 'rgba(92, 72, 165, 0.45)');
  horizonGrad.addColorStop(1, 'rgba(18, 20, 42, 0.94)');
  ctx.fillStyle = horizonGrad;
  ctx.fillRect(0, 240, 512, 272);

  let seed = 0x4c1d;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed % 1000) / 1000;
  };

  const farBuildings = [
    { x: 0, w: 58, h: 195 },
    { x: 54, w: 66, h: 245 },
    { x: 116, w: 54, h: 180 },
    { x: 164, w: 82, h: 280 },
    { x: 240, w: 62, h: 220 },
    { x: 298, w: 78, h: 265 },
    { x: 372, w: 68, h: 210 },
    { x: 436, w: 76, h: 248 },
  ];

  for (const b of farBuildings) {
    const topY = 512 - b.h;
    ctx.fillStyle = '#151835';
    ctx.fillRect(b.x, topY, b.w, b.h);
    ctx.fillStyle = nextRand() > 0.5 ? 'rgba(66, 133, 244, 0.42)' : 'rgba(244, 114, 182, 0.36)';
    ctx.fillRect(b.x + 2, topY, b.w - 4, 2);

    for (let wy = topY + 12; wy < 470; wy += 10) {
      for (let wx = b.x + 6; wx < b.x + b.w - 8; wx += 8) {
        if (nextRand() > 0.58) {
          ctx.fillStyle =
            nextRand() > 0.72
              ? 'rgba(124, 196, 250, 0.44)'
              : nextRand() > 0.45
                ? 'rgba(244, 114, 182, 0.36)'
                : 'rgba(196, 181, 253, 0.28)';
          ctx.fillRect(wx, wy, 4, 5);
        }
      }
    }
  }

  const nearBuildings = [
    { x: 14, w: 72, h: 162, spire: true },
    { x: 102, w: 86, h: 205, spire: false },
    { x: 210, w: 78, h: 170, spire: true },
    { x: 312, w: 94, h: 212, spire: false },
    { x: 422, w: 80, h: 175, spire: true },
  ];

  for (const b of nearBuildings) {
    const topY = 512 - b.h;
    ctx.fillStyle = '#0d1024';
    ctx.fillRect(b.x, topY, b.w, b.h);
    ctx.strokeStyle = 'rgba(124, 196, 250, 0.26)';
    ctx.lineWidth = 1;
    ctx.strokeRect(b.x + 0.5, topY + 0.5, b.w - 1, b.h);

    if (b.spire) {
      const sx = b.x + b.w * 0.5;
      ctx.fillStyle = '#1d2448';
      ctx.fillRect(sx - 2, topY - 26, 4, 26);
      ctx.fillStyle = '#f472b6';
      ctx.fillRect(sx - 2, topY - 29, 4, 4);
    }

    for (let wy = topY + 14; wy < 498; wy += 12) {
      for (let wx = b.x + 8; wx < b.x + b.w - 10; wx += 10) {
        const roll = nextRand();
        if (roll > 0.48) {
          ctx.fillStyle =
            roll > 0.84
              ? '#7cc4fa'
              : roll > 0.66
                ? '#f472b6'
                : 'rgba(220, 200, 255, 0.72)';
          ctx.fillRect(wx, wy, 5, 6);
        }
      }
    }
  }

  return createBoostedTexture(canvas);
}

/**
 * 512x1024 Frosted glass sliding door panel with etched Gemini star (left) or cat face (right)
 * matching `room_astral_rug_and_door_atlas.png`.
 */
export function createFrostedDoorPanelTexture(motif: 'star' | 'cat'): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 1024);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Frosted semi-translucent indigo glass base
  const glassGrad = ctx.createLinearGradient(0, 0, 512, 1024);
  glassGrad.addColorStop(0, 'rgba(74, 92, 146, 0.78)');
  glassGrad.addColorStop(0.5, 'rgba(62, 76, 124, 0.74)');
  glassGrad.addColorStop(1, 'rgba(84, 96, 152, 0.78)');
  ctx.fillStyle = glassGrad;
  ctx.fillRect(0, 0, 512, 1024);

  // Diagonal frosted glass sheen bands
  ctx.fillStyle = 'rgba(210, 228, 255, 0.08)';
  ctx.beginPath();
  ctx.moveTo(40, 0);
  ctx.lineTo(190, 0);
  ctx.lineTo(420, 1024);
  ctx.lineTo(270, 1024);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(210, 228, 255, 0.05)';
  ctx.beginPath();
  ctx.moveTo(230, 0);
  ctx.lineTo(285, 0);
  ctx.lineTo(490, 1024);
  ctx.lineTo(435, 1024);
  ctx.closePath();
  ctx.fill();

  // Perimeter frost edge trim
  ctx.strokeStyle = 'rgba(155, 185, 255, 0.72)';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 1004);

  const cx = 256;
  const cy = 540;

  ctx.save();
  ctx.shadowColor = motif === 'star' ? '#7cc4fa' : '#f472b6';
  ctx.shadowBlur = 24;

  if (motif === 'star') {
    const starGrad = ctx.createLinearGradient(cx - 110, cy - 120, cx + 110, cy + 120);
    starGrad.addColorStop(0, '#bfe0ff');
    starGrad.addColorStop(0.5, '#e8dbff');
    starGrad.addColorStop(1, '#ffd6ec');
    ctx.fillStyle = starGrad;
    drawFourPointStarPath(ctx, cx, cy, 128, 34);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    drawFourPointStarPath(ctx, cx, cy, 46, 12);
    ctx.fill();
  } else {
    // Etched Cat-Face outline matching door atlas
    ctx.strokeStyle = '#f5e8ff';
    ctx.lineWidth = 14;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(cx - 108, cy - 16);
    ctx.lineTo(cx - 96, cy - 102);
    ctx.lineTo(cx - 34, cy - 58);
    ctx.quadraticCurveTo(cx, cy - 66, cx + 34, cy - 58);
    ctx.lineTo(cx + 96, cy - 102);
    ctx.lineTo(cx + 108, cy - 16);
    ctx.lineTo(cx + 102, cy + 52);
    ctx.lineTo(cx, cy + 92);
    ctx.lineTo(cx - 102, cy + 52);
    ctx.closePath();
    ctx.stroke();

    // Happy ^ ^ eyes
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx - 46, cy - 2, 22, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 46, cy - 2, 22, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();

    // :3 cat mouth
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(cx - 16, cy + 32, 16, 0.1 * Math.PI, 0.95 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 16, cy + 32, 16, 0.05 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();

  return createBoostedTexture(canvas);
}

/**
 * 512x112 `NEEKO // GEMINI LOFT` neon capsule sign matching `room_astral_rug_and_door_atlas.png`.
 */
export function createGeminiDoorSignTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 112);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#0c0f22';
  ctx.fillRect(0, 0, 512, 112);

  const grad = ctx.createLinearGradient(12, 0, 500, 0);
  grad.addColorStop(0, '#4285f4');
  grad.addColorStop(0.5, '#9b72cb');
  grad.addColorStop(1, '#f472b6');

  ctx.save();
  ctx.shadowColor = '#9b72cb';
  ctx.shadowBlur = 14;
  ctx.strokeStyle = grad;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(10, 10, 492, 92, 18);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(244, 114, 182, 0.65)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(18, 18, 476, 76, 12);
  ctx.stroke();

  ctx.fillStyle = '#eef5ff';
  ctx.shadowColor = '#7cc4fa';
  ctx.shadowBlur = 12;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 34px monospace';
  ctx.fillText('NEEKO // GEMINI LOFT', 256, 58);
  ctx.restore();

  return createBoostedTexture(canvas);
}

/**
 * 256x256 Floating Gemini `✦` Holo Card Texture.
 */
export function createGeminiStarHoloTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const bg = ctx.createLinearGradient(0, 0, 256, 256);
  bg.addColorStop(0, 'rgba(18, 28, 62, 0.88)');
  bg.addColorStop(1, 'rgba(38, 26, 74, 0.88)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#6ba8ff';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 240, 240);

  // Subtle scanlines
  ctx.fillStyle = 'rgba(124, 196, 250, 0.08)';
  for (let y = 0; y < 256; y += 6) ctx.fillRect(0, y, 256, 1);

  ctx.save();
  ctx.shadowColor = '#6ba8ff';
  ctx.shadowBlur = 18;
  ctx.strokeStyle = '#d8ebff';
  ctx.lineWidth = 6;
  drawFourPointStarPath(ctx, 128, 128, 76, 20);
  ctx.stroke();
  ctx.fillStyle = 'rgba(155, 114, 203, 0.36)';
  ctx.fill();
  ctx.restore();

  return createBoostedTexture(canvas);
}

/**
 * 256x256 Floating Heterochromia Pixel-Cat Holo Widget Texture (pink left eye + amber-gold right eye).
 */
export function createPixelCatHoloTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const bg = ctx.createLinearGradient(0, 0, 256, 256);
  bg.addColorStop(0, 'rgba(18, 24, 56, 0.9)');
  bg.addColorStop(1, 'rgba(44, 22, 68, 0.9)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#9b72cb';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 240, 240);

  // Pixel cat head outline (16x16 grid scaled to 12px cells centered)
  const cell = 11;
  const ox = 40;
  const oy = 38;
  const px = (gx: number, gy: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(ox + gx * cell, oy + gy * cell, w * cell, h * cell);
  };

  // Glowing cyan/violet pixel cat silhouette
  px(2, 1, 2, 3, '#7cc4fa'); // left ear
  px(12, 1, 2, 3, '#7cc4fa'); // right ear
  px(4, 3, 8, 1, '#7cc4fa'); // top brow
  px(1, 4, 1, 8, '#7cc4fa'); // left cheek
  px(14, 4, 1, 8, '#7cc4fa'); // right cheek
  px(2, 12, 12, 1, '#9b72cb'); // chin
  px(2, 4, 12, 8, 'rgba(66, 133, 244, 0.2)'); // inner fill

  // Heterochromia eyes: viewer-left magenta-pink, viewer-right amber-gold!
  px(4, 6, 2, 2, '#f472b6');
  px(10, 6, 2, 2, '#fbbf24');
  // Eye sparkles
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ox + 4 * cell, oy + 6 * cell, 5, 5);
  ctx.fillRect(ox + 10 * cell, oy + 6 * cell, 5, 5);

  // Cute pixel :3 mouth
  px(7, 9, 2, 1, '#f9a8d4');
  px(6, 10, 1, 1, '#f9a8d4');
  px(9, 10, 1, 1, '#f9a8d4');

  // Holo scanlines + telemetry tag
  ctx.fillStyle = 'rgba(124, 196, 250, 0.08)';
  for (let y = 0; y < 256; y += 6) ctx.fillRect(0, y, 256, 1);

  ctx.fillStyle = '#a8ecff';
  ctx.font = 'bold 13px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('NEURAL-CAT // ONLINE', 128, 224);

  return createBoostedTexture(canvas);
}

/**
 * 256x256 Pink or Pastel-Blue Velvet Cat-Face Sofa Pillow Texture.
 */
export function createCatFacePillowTexture(variant: 'pink' | 'blue'): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  const isPink = variant === 'pink';
  const grad = ctx.createRadialGradient(128, 120, 20, 128, 128, 160);
  grad.addColorStop(0, isPink ? '#fbb6d8' : '#b8dcff');
  grad.addColorStop(1, isPink ? '#e276ab' : '#7ea8e8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Cheek blush
  ctx.fillStyle = isPink ? 'rgba(255, 110, 160, 0.35)' : 'rgba(244, 114, 182, 0.28)';
  ctx.beginPath();
  ctx.ellipse(66, 148, 20, 11, 0, 0, Math.PI * 2);
  ctx.ellipse(190, 148, 20, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Eyes & :3 mouth
  ctx.strokeStyle = '#241a3d';
  ctx.lineWidth = 8;
  ctx.lineCap = 'round';
  if (isPink) {
    // Happy ^ ^ eyes
    ctx.beginPath();
    ctx.arc(82, 122, 16, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(174, 122, 16, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
  } else {
    // Cute dot eyes
    ctx.fillStyle = '#241a3d';
    ctx.beginPath();
    ctx.arc(82, 118, 9, 0, Math.PI * 2);
    ctx.arc(174, 118, 9, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(116, 148, 11, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(140, 148, 11, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();

  // Whiskers
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(36, 26, 61, 0.55)';
  ctx.beginPath();
  ctx.moveTo(32, 126); ctx.lineTo(54, 132);
  ctx.moveTo(30, 146); ctx.lineTo(54, 146);
  ctx.moveTo(224, 126); ctx.lineTo(202, 132);
  ctx.moveTo(226, 146); ctx.lineTo(202, 146);
  ctx.stroke();

  return createBoostedTexture(canvas);
}

/**
 * 256x256 Cat Climbing Tower Cubby Texture with cat-head entrance silhouette.
 */
export function createCatTowerCubbyTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#332856';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle plush border
  ctx.strokeStyle = '#584688';
  ctx.lineWidth = 10;
  ctx.strokeRect(6, 6, 244, 244);

  // Dark cat-head entrance cutout
  ctx.fillStyle = '#110d20';
  ctx.beginPath();
  ctx.moveTo(64, 224);
  ctx.lineTo(64, 128);
  ctx.lineTo(74, 62);
  ctx.lineTo(108, 100);
  ctx.quadraticCurveTo(128, 96, 148, 100);
  ctx.lineTo(182, 62);
  ctx.lineTo(192, 128);
  ctx.lineTo(192, 224);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#9b72cb';
  ctx.lineWidth = 4;
  ctx.stroke();

  return createBoostedTexture(canvas);
}

/**
 * 256x96 Sleek Floating Soundbar Aurora Visualizer Strip Texture.
 */
export function createSoundbarVisualizerTexture(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 96);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.clearRect(0, 0, 256, 96);

  const heights = [
    0.25, 0.42, 0.68, 0.54, 0.88, 0.72, 0.95, 0.62, 0.82, 0.9, 0.56, 0.78, 0.66, 0.44, 0.6, 0.35,
  ];
  const grad = ctx.createLinearGradient(12, 0, 244, 0);
  grad.addColorStop(0, '#4285f4');
  grad.addColorStop(0.5, '#9b72cb');
  grad.addColorStop(1, '#f472b6');

  ctx.fillStyle = grad;
  for (let i = 0; i < heights.length; i++) {
    const bh = Math.round(heights[i]! * 72);
    ctx.fillRect(14 + i * 14, 88 - bh, 8, bh);
  }

  return createBoostedTexture(canvas);
}

/**
 * 256x384 vertical syntax-highlighted IDE code & telemetry monitor texture.
 */
export function createCodeMonitorCanvas(): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 384);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#090d1e';
  ctx.fillRect(0, 0, 256, 384);

  ctx.fillStyle = '#141a38';
  ctx.fillRect(0, 0, 256, 26);
  ctx.fillStyle = '#9b72cb';
  ctx.fillRect(0, 25, 256, 2);
  ctx.fillStyle = '#bfe0ff';
  ctx.font = 'bold 11px monospace';
  ctx.fillText('neeko-astral.ts  ✦  LIVE', 12, 17);

  ctx.fillStyle = '#0e1429';
  ctx.fillRect(0, 27, 26, 286);

  const lines: ReadonlyArray<{ text: string; color: string }> = [
    { text: 'import { Loft } from "@neeko";', color: '#7cc4fa' },
    { text: 'const mood = bridge.frame;', color: '#d6ccff' },
    { text: 'export function tick(dt) {', color: '#f472b6' },
    { text: '  if (dt > 0.05) dt = 0.05;', color: '#fbbf24' },
    { text: '  gaze.trackCamera(dt);', color: '#7cc4fa' },
    { text: '  bloom.guardPass(1.35);', color: '#9b72cb' },
    { text: '  aurora.pulse(beatPhase);', color: '#f472b6' },
    { text: '  soul.whisper("おかえり");', color: '#f9a8d4' },
    { text: '  return renderOk(dt);', color: '#7cc4fa' },
    { text: '}', color: '#d6ccff' },
    { text: '// Telemetry Guardrail', color: '#6272a4' },
    { text: 'const BUDGET = { dc: 90 };', color: '#7cc4fa' },
    { text: 'assertZeroAllocInUseFrame();', color: '#fbbf24' },
  ];

  ctx.font = '10.5px monospace';
  lines.forEach((line, idx) => {
    const y = 48 + idx * 20;
    ctx.fillStyle = '#475580';
    ctx.fillText(String(idx + 1).padStart(2, '0'), 6, y);
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, 34, y);
  });

  ctx.fillStyle = '#111834';
  ctx.fillRect(10, 316, 236, 56);
  ctx.strokeStyle = 'rgba(155, 114, 203, 0.5)';
  ctx.strokeRect(10.5, 316.5, 235, 55);

  ctx.fillStyle = '#7cc4fa';
  ctx.font = 'bold 10px monospace';
  ctx.fillText('GEMINI LINK · 60Hz LOCKED', 20, 334);

  const bars = [0.42, 0.68, 0.54, 0.85, 0.62, 0.78, 0.48, 0.91, 0.7, 0.56, 0.82, 0.64];
  bars.forEach((v, i) => {
    const bh = Math.round(v * 20);
    ctx.fillStyle = i % 3 === 0 ? '#f472b6' : i % 3 === 1 ? '#9b72cb' : '#4285f4';
    ctx.fillRect(20 + i * 18, 364 - bh, 11, bh);
  });

  return createBoostedTexture(canvas);
}

/**
 * Generates crisp dark-backed neon text signage for wall emblems & switches.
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

  ctx.fillStyle = '#0c0f22';
  ctx.fillRect(0, 0, width, height);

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

      ctx.fillStyle = '#0b1024';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = 'rgba(155, 114, 203, 0.08)';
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

      ctx.fillStyle = '#141c3c';
      ctx.fillRect(10, 10, width - 20, Math.round(height * 0.11));
      ctx.fillStyle = accentCss;
      ctx.fillRect(10, 10, width - 20, 4);

      ctx.fillStyle = '#9fd8ff';
      ctx.font = `bold ${Math.round(height * 0.052)}px monospace`;
      ctx.fillText('NEEKO-OS // ASTRAL HUD', 20, Math.round(height * 0.095));

      const kaomoji =
        ambient.monitorMode === 'ci_alert'
          ? '( >_< )!!'
          : ambient.monitorMode === 'approval_pending'
            ? '( ·_· )?'
            : ambient.monitorMode === 'dreaming'
              ? '(∪｡∪)｡zzZ'
              : '( ◕‿◕ )✦';

      ctx.save();
      ctx.shadowColor = accentCss;
      ctx.shadowBlur = 10;
      ctx.fillStyle = '#f2f7ff';
      ctx.font = `bold ${Math.round(height * 0.165)}px system-ui, sans-serif`;
      ctx.fillText(kaomoji, 22, Math.round(height * 0.39));
      ctx.restore();

      ctx.fillStyle = '#d8b4fe';
      ctx.font = `600 ${Math.round(height * 0.08)}px system-ui, sans-serif`;
      ctx.fillText(ambient.label.slice(0, 22), 22, Math.round(height * 0.56));

      if (ambient.activeTool) {
        const boxY = Math.round(height * 0.65);
        const boxH = Math.round(height * 0.24);
        ctx.fillStyle = 'rgba(20, 30, 64, 0.9)';
        ctx.fillRect(18, boxY, width - 36, boxH);
        ctx.strokeStyle = accentCss;
        ctx.lineWidth = 2;
        ctx.strokeRect(18, boxY, width - 36, boxH);

        ctx.fillStyle = '#7cc4fa';
        ctx.font = `bold ${Math.round(height * 0.068)}px monospace`;
        ctx.fillText(`> ${ambient.activeTool.label.slice(0, 24)}`, 28, Math.round(height * 0.77));

        ctx.fillStyle = '#f472b6';
        ctx.font = `500 ${Math.round(height * 0.052)}px monospace`;
        ctx.fillText(
          `[${ambient.activeTool.toolName.toUpperCase()}] ${ambient.activeTool.status}`,
          28,
          Math.round(height * 0.855),
        );
      } else {
        ctx.fillStyle = 'rgba(155, 196, 255, 0.82)';
        ctx.font = `500 ${Math.round(height * 0.064)}px monospace`;
        ctx.fillText('SYS: NOMINAL · CLICK TO INSPECT', 22, Math.round(height * 0.82));
      }

      ctx.fillStyle = 'rgba(6, 10, 22, 0.22)';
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

      const grad = ctx.createLinearGradient(0, 0, 384, 256);
      grad.addColorStop(0, '#0f142a');
      grad.addColorStop(1, '#1b173c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 384, 256);

      ctx.fillStyle = 'rgba(155, 114, 203, 0.05)';
      for (let y = 0; y < 256; y += 6) {
        ctx.fillRect(0, y, 384, 1);
      }

      ctx.strokeStyle = '#9b72cb';
      ctx.lineWidth = 3;
      const bLen = 22;
      ctx.beginPath();
      ctx.moveTo(12, 12 + bLen); ctx.lineTo(12, 12); ctx.lineTo(12 + bLen, 12);
      ctx.moveTo(372 - bLen, 12); ctx.lineTo(372, 12); ctx.lineTo(372, 12 + bLen);
      ctx.moveTo(12, 244 - bLen); ctx.lineTo(12, 244); ctx.lineTo(12 + bLen, 244);
      ctx.moveTo(372 - bLen, 244); ctx.lineTo(372, 244); ctx.lineTo(372, 244 - bLen);
      ctx.stroke();

      ctx.fillStyle = '#7cc4fa';
      ctx.font = 'bold 19px monospace';
      ctx.fillText(`ASTRAL-LOG // ${dateLabel}`, 26, 46);

      ctx.fillStyle = '#f472b6';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(`心情: ${moodLabel}`, 26, 108);

      ctx.fillStyle = '#b8dcff';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.fillText(`窗外: ${weatherLabel}`, 26, 156);

      ctx.fillStyle = pendingApprovalCount > 0 ? '#ff4d79' : '#c4b5fd';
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
 * Dynamic door-side holo visualizer slot (`#4285F4 -> #9B72CB -> #F472B6` aurora synthwave).
 */
export function createProjectionCanvasSlot(): ProjectionCanvasController {
  const pair = makeCanvas(256, 144);
  if (!pair) {
    return {
      texture: null,
      dominantRgb: [0.48, 0.56, 0.94],
      step() {},
      dispose() {},
    };
  }
  const [canvas, ctx] = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const dominantRgb: [number, number, number] = [0.48, 0.56, 0.94];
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

      const skyGrad = ctx.createLinearGradient(0, 0, 0, 144);
      skyGrad.addColorStop(0, '#0d0924');
      skyGrad.addColorStop(0.58, cinemaPreviewActive ? '#2d1659' : '#1b143e');
      skyGrad.addColorStop(1, '#100c26');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, 256, 144);

      const sunGrad = ctx.createLinearGradient(0, 26, 0, 88);
      sunGrad.addColorStop(0, cinemaPreviewActive ? '#f472b6' : '#9b72cb');
      sunGrad.addColorStop(1, '#4285f4');
      ctx.fillStyle = sunGrad;
      ctx.beginPath();
      ctx.arc(128, 66, cinemaPreviewActive ? 34 : 28, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#150f32';
      for (let sy = 56; sy < 94; sy += 7) {
        ctx.fillRect(90, sy, 76, 2.5);
      }

      ctx.fillStyle = '#0e0b22';
      ctx.fillRect(0, 86, 256, 58);
      ctx.strokeStyle = cinemaPreviewActive ? 'rgba(124, 196, 250, 0.68)' : 'rgba(155, 114, 203, 0.42)';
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

      const barCount = 16;
      for (let i = 0; i < barCount; i++) {
        const hNorm =
          0.25 +
          0.75 *
            (0.5 + 0.5 * Math.sin(phaseSec * (cinemaPreviewActive ? 4.2 : 1.6) + i * 0.72));
        const bh = Math.round(hNorm * (cinemaPreviewActive ? 34 : 18));
        ctx.fillStyle = i % 3 === 0 ? '#f472b6' : i % 3 === 1 ? '#9b72cb' : '#4285f4';
        ctx.fillRect(20 + i * 14, 86 - bh, 8, bh);
      }

      ctx.fillStyle = 'rgba(232, 248, 255, 0.92)';
      ctx.font = 'bold 10.5px monospace';
      ctx.fillText(
        cinemaPreviewActive ? 'ASTRAL HOLO · WATCH PARTY LIVE' : 'GEMINI HOLO · STANDBY',
        14,
        134,
      );

      dominantRgb[0] = cinemaPreviewActive ? 0.56 + wave * 0.38 : 0.36 + wave * 0.25;
      dominantRgb[1] = cinemaPreviewActive ? 0.44 + wave2 * 0.32 : 0.5 + wave2 * 0.22;
      dominantRgb[2] = cinemaPreviewActive ? 0.88 + (1 - wave) * 0.12 : 0.86 + wave * 0.14;
      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
}
