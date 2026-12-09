/**
 * Procedural Photorealistic Multi-Zone Startup Reference Scene (1440 x 960)
 * Combines:
 *  - Backlit Landscape Foliage & Golden-Hour Sky Gradient (tests Fuji 4th-layer greens & FX Blue)
 *  - 3D-Shaded Human Portrait Skin Sphere & Fitzpatrick Cheek/Forehead Ramp (tests skin manifold)
 *  - Night Tungsten & Neon Point-Light Vignette (tests linear Red-Orange Halation & shadow grain)
 *  - 11-Zone Ansel Adams Sensitometric Step Wedge (Z0..ZX)
 *  - Calibrated X-Rite 24-Patch ColorChecker24 (exact D65 sRGB values for live GPU audit)
 */

import { COLORCHECKER_24_SRGB } from '../color-science/colorMath.js';

export function createStartupReferenceCanvas(width = 1440, height = 960) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // Matte neutral background
  ctx.fillStyle = '#18191c';
  ctx.fillRect(0, 0, width, height);

  const topH = Math.round(height * 0.56);
  const colW = Math.round(width / 3);

  // --- PANEL 1 (Left): Sky & Backlit Foliage Landscape ---
  const skyGrad = ctx.createLinearGradient(0, 0, 0, topH * 0.58);
  skyGrad.addColorStop(0.0, '#1e4ea8');
  skyGrad.addColorStop(0.55, '#5a8fd6');
  skyGrad.addColorStop(0.85, '#c8d9e8');
  skyGrad.addColorStop(1.0, '#f5e1b8');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, colW, topH);

  // Sun halo in golden-hour horizon
  const sunGrad = ctx.createRadialGradient(colW * 0.55, topH * 0.50, 4, colW * 0.55, topH * 0.50, colW * 0.42);
  sunGrad.addColorStop(0.0, 'rgba(255, 250, 232, 0.96)');
  sunGrad.addColorStop(0.28, 'rgba(255, 224, 156, 0.48)');
  sunGrad.addColorStop(1.0, 'rgba(255, 210, 120, 0.0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 0, colW, topH);

  // Rolling foliage hills with chlorophyll variation
  const hillGrad = ctx.createLinearGradient(0, topH * 0.48, 0, topH);
  hillGrad.addColorStop(0.0, '#5a7d34');
  hillGrad.addColorStop(0.45, '#3b5d24');
  hillGrad.addColorStop(1.0, '#1e3514');
  ctx.fillStyle = hillGrad;
  ctx.beginPath();
  ctx.moveTo(0, topH);
  ctx.lineTo(0, topH * 0.58);
  ctx.bezierCurveTo(colW * 0.25, topH * 0.46, colW * 0.55, topH * 0.54, colW, topH * 0.48);
  ctx.lineTo(colW, topH);
  ctx.closePath();
  ctx.fill();

  // Organic dappled foliage clusters
  for (let i = 0; i < 65; i++) {
    const px = ((i * 73) % 100) / 100 * colW;
    const py = topH * (0.54 + ((i * 37) % 44) / 100);
    const r = 16 + (i % 5) * 9;
    const g = ctx.createRadialGradient(px, py, 2, px, py, r);
    const warm = i % 3 === 0;
    g.addColorStop(0, warm ? 'rgba(136,162,58,0.45)' : 'rgba(54,104,48,0.45)');
    g.addColorStop(1, 'rgba(30,55,20,0.0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  }

  // --- PANEL 2 (Center): 3D-Shaded Portrait Skin Studio Manifold ---
  const bgStudio = ctx.createLinearGradient(colW, 0, colW * 2, topH);
  bgStudio.addColorStop(0.0, '#6a686b');
  bgStudio.addColorStop(1.0, '#36373c');
  ctx.fillStyle = bgStudio;
  ctx.fillRect(colW, 0, colW, topH);

  // Shoulders silhouette
  const cx = colW * 1.5;
  const shGrad = ctx.createRadialGradient(cx, topH * 0.90, 20, cx, topH * 0.98, colW * 0.42);
  shGrad.addColorStop(0.0, '#3f3e42');
  shGrad.addColorStop(1.0, '#141417');
  ctx.fillStyle = shGrad;
  ctx.beginPath();
  ctx.ellipse(cx, topH * 0.96, colW * 0.34, topH * 0.22, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Neck cylinder
  const neckGrad = ctx.createLinearGradient(cx - 45, 0, cx + 45, 0);
  neckGrad.addColorStop(0.0, '#8d5b47');
  neckGrad.addColorStop(0.42, '#cfa088');
  neckGrad.addColorStop(0.75, '#b67d64');
  neckGrad.addColorStop(1.0, '#6d4435');
  ctx.fillStyle = neckGrad;
  ctx.fillRect(cx - 42, topH * 0.60, 84, topH * 0.24);

  // Primary Portrait Skin Head Sphere (smooth Fitzpatrick II-IV sunlit -> shadow transition)
  const headY = topH * 0.43;
  const headR = topH * 0.26;
  const headGrad = ctx.createRadialGradient(
    cx - headR * 0.30, headY - headR * 0.32, headR * 0.06,
    cx, headY, headR * 1.08
  );
  headGrad.addColorStop(0.0, '#fce7d9');
  headGrad.addColorStop(0.24, '#e5b8a0');
  headGrad.addColorStop(0.55, '#c29682'); // Exact Light Skin ColorChecker anchor
  headGrad.addColorStop(0.80, '#a8745f'); // Exact Shadow Skin anchor
  headGrad.addColorStop(1.0, '#5c3b2e');
  ctx.fillStyle = headGrad;
  ctx.beginPath();
  ctx.ellipse(cx, headY, headR * 0.86, headR, 0, 0, Math.PI * 2);
  ctx.fill();

  // Secondary Deeper Skin Tone Sphere (Fitzpatrick IV-V)
  const s2x = cx + headR * 0.92;
  const s2y = topH * 0.68;
  const s2r = headR * 0.46;
  const deepSkin = ctx.createRadialGradient(s2x - s2r * 0.28, s2y - s2r * 0.30, 3, s2x, s2y, s2r);
  deepSkin.addColorStop(0.0, '#e0ac8c');
  deepSkin.addColorStop(0.45, '#9d684d');
  deepSkin.addColorStop(0.82, '#735244'); // Exact Dark Skin ColorChecker anchor
  deepSkin.addColorStop(1.0, '#36231c');
  ctx.fillStyle = deepSkin;
  ctx.beginPath();
  ctx.arc(s2x, s2y, s2r, 0, Math.PI * 2);
  ctx.fill();

  // --- PANEL 3 (Right): Night Tungsten & Neon Halation Test Scene ---
  const nightX = colW * 2;
  const nightGrad = ctx.createLinearGradient(nightX, 0, width, topH);
  nightGrad.addColorStop(0.0, '#070a14');
  nightGrad.addColorStop(0.6, '#0d1424');
  nightGrad.addColorStop(1.0, '#13161f');
  ctx.fillStyle = nightGrad;
  ctx.fillRect(nightX, 0, width - nightX, topH);

  // Dark urban building blocks
  ctx.fillStyle = '#0e1420';
  ctx.fillRect(nightX + colW * 0.14, topH * 0.24, colW * 0.28, topH * 0.76);
  ctx.fillStyle = '#121928';
  ctx.fillRect(nightX + colW * 0.48, topH * 0.16, colW * 0.36, topH * 0.84);

  // Specular high-contrast point lights (triggers CineStill / Halation visibly!)
  const lights = [
    { x: nightX + colW * 0.20, y: topH * 0.24, r: 22, core: '#fffdf6', glow: 'rgba(255,220,160,0.45)' },
    { x: nightX + colW * 0.80, y: topH * 0.22, r: 20, core: '#ffffff', glow: 'rgba(220,235,255,0.42)' },
    { x: nightX + colW * 0.56, y: topH * 0.34, r: 14, core: '#ecfeff', glow: 'rgba(56,189,248,0.60)' },
    { x: nightX + colW * 0.36, y: topH * 0.52, r: 12, core: '#fff1f2', glow: 'rgba(244,63,94,0.65)' }
  ];
  for (const l of lights) {
    const lg = ctx.createRadialGradient(l.x, l.y, 1, l.x, l.y, l.r * 2.8);
    lg.addColorStop(0.0, l.core);
    lg.addColorStop(0.32, l.core);
    lg.addColorStop(0.55, l.glow);
    lg.addColorStop(1.0, 'rgba(0,0,0,0)');
    ctx.fillStyle = lg;
    ctx.beginPath(); ctx.arc(l.x, l.y, l.r * 2.8, 0, Math.PI * 2); ctx.fill();
  }

  // Warm tungsten shop window
  const winX = nightX + colW * 0.64, winY = topH * 0.48, winS = colW * 0.24;
  const winGrad = ctx.createLinearGradient(winX, winY, winX, winY + winS);
  winGrad.addColorStop(0, '#fff7dd');
  winGrad.addColorStop(0.5, '#f5b04d');
  winGrad.addColorStop(1, '#c96f24');
  ctx.fillStyle = winGrad;
  ctx.fillRect(winX, winY, winS, winS);

  // --- LOWER CALIBRATION DECK: 11-Zone Step Wedge + 24-Patch ColorChecker ---
  const padX = Math.round(width * 0.05);
  const deckW = width - padX * 2;
  const wedgeY = topH + 18;
  const wedgeH = 44;

  // 11-Zone Step Wedge (Z0..ZX)
  const stepW = deckW / 11;
  for (let z = 0; z < 11; z++) {
    const v = Math.round((z / 10) * 255);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(padX + z * stepW, wedgeY, stepW - 2, wedgeH);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`Z${z === 10 ? 'X' : z}`, padX + (z + 0.5) * stepW, wedgeY + wedgeH + 14);
  }

  // 24-Patch ColorChecker24 (4 rows x 6 cols)
  const ccY = wedgeY + wedgeH + 26;
  const ccH = height - ccY - 22;
  const ccW = Math.round(deckW * 0.84);
  const ccX = Math.round((width - ccW) / 2);
  const cellW = ccW / 6;
  const cellH = ccH / 4;
  const gap = 8;

  for (let i = 0; i < 24; i++) {
    const col = i % 6;
    const row = Math.floor(i / 6);
    const [r, g, b] = COLORCHECKER_24_SRGB[i].rgb;
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(ccX + col * cellW + gap / 2, ccY + row * cellH + gap / 2, cellW - gap, cellH - gap);
  }

  return canvas;
}
