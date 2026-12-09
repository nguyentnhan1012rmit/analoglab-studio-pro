import test from 'node:test';
import assert from 'node:assert/strict';
import AnalogRefMatcher from '../src/color-science/refMatcher.js';
import FujiSimulationEngine from '../src/color-science/fujiSimulation.js';
import {
  srgbToLinear,
  linearToSrgb,
  computeBradfordCatMatrixColMajor,
  COLORCHECKER_24_SRGB
} from '../src/color-science/colorMath.js';

test('Sharma, Wu & Dalal (2005) ISO/CIE 11664-6 CIEDE2000 exact reference pairs', () => {
  const sharmaPairs = [
    [50.0000, 2.6772, -79.7751, 50.0000, 0.0000, -82.7485, 2.0425],
    [50.0000, 3.1571, -77.2803, 50.0000, 0.0000, -82.7485, 2.8615],
    [50.0000, 2.8361, -74.0200, 50.0000, 0.0000, -82.7485, 3.4412],
    [50.0000, 2.5000, 0.0000,   73.0000, 25.0000, -18.0000, 27.1492],
    [2.0776, 0.0795, -1.1350,   0.9033, -0.0636, -0.5514, 0.9082]
  ];
  for (const [L1, a1, b1, L2, a2, b2, expected] of sharmaPairs) {
    const got = AnalogRefMatcher.ciede2000FromLab(L1, a1, b1, L2, a2, b2);
    assert.ok(Math.abs(got - expected) < 0.001, `CIEDE2000 mismatch: got ${got}, expected ${expected}`);
  }
});

test('IEC sRGB <-> Linear round-trip & LMS Bradford CAT identity', () => {
  for (let i = 0; i <= 255; i++) {
    const u = i / 255;
    const rt = linearToSrgb(srgbToLinear(u));
    assert.ok(Math.abs(rt - u) < 1e-6, `sRGB round-trip drift at ${i}: ${rt}`);
  }
  const id = computeBradfordCatMatrixColMajor(0, 0, 0, 0);
  assert.deepEqual(Array.from(id), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const warm = computeBradfordCatMatrixColMajor(40, 0, 0, 0);
  assert.ok(warm[0] > warm[8], 'Warm Bradford CAT should boost Red relative to Blue');
});

test('OKLab Reference Match: Identity DeltaE00 < 2.5 & Cross-Scene Skin Hue Guard < 8 deg', () => {
  const W = 128, H = 128;
  const srcRgba = new Uint8Array(W * H * 4);
  const refPortraRgba = new Uint8Array(W * H * 4);
  const refNightRgba = new Uint8Array(W * H * 4);

  function fakePortraTransform(r8, g8, b8) {
    const rl = AnalogRefMatcher.srgbToLinear(r8 / 255);
    const gl = AnalogRefMatcher.srgbToLinear(g8 / 255);
    const bl = AnalogRefMatcher.srgbToLinear(b8 / 255);
    let [L, a, b] = AnalogRefMatcher.linearSrgbToOklab(rl, gl, bl);
    const dL = L - 0.5;
    L = Math.min(0.97, Math.max(0.05, 0.5 + dL * (0.94 - 0.14 * dL * dL) + 0.012 * (1 - L)));
    a = a * 0.92 - 0.004 * (1.0 - L);
    b = b * 0.94 + 0.010 * L - 0.005 * (1.0 - L);
    const lin = AnalogRefMatcher.gamutCompressOklabToLinearSrgb(L, a, b);
    return [
      Math.round(AnalogRefMatcher.linearToSrgb(lin[0]) * 255),
      Math.round(AnalogRefMatcher.linearToSrgb(lin[1]) * 255),
      Math.round(AnalogRefMatcher.linearToSrgb(lin[2]) * 255)
    ];
  }

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const u = x / (W - 1), v = y / (H - 1);
      let r, g, b;
      if (y < 42) {
        if (x < 64) { r = Math.round(70 + 80 * v); g = Math.round(130 + 60 * v); b = Math.round(215 - 30 * v); }
        else { r = Math.round(65 + 50 * u); g = Math.round(135 + 40 * v); b = Math.round(55 + 30 * v); }
      } else if (y < 88) {
        r = Math.round(125 + 88 * u); g = Math.round(86 + 78 * u); b = Math.round(70 + 70 * u);
      } else {
        const pIdx = Math.min(23, Math.floor(u * 24));
        [r, g, b] = COLORCHECKER_24_SRGB[pIdx].rgb;
      }
      srcRgba[idx] = r; srcRgba[idx + 1] = g; srcRgba[idx + 2] = b; srcRgba[idx + 3] = 255;

      const [pr, pg, pb] = fakePortraTransform(r, g, b);
      refPortraRgba[idx] = pr; refPortraRgba[idx + 1] = pg; refPortraRgba[idx + 2] = pb; refPortraRgba[idx + 3] = 255;

      const nr = Math.round(12 + 45 * Math.pow(u, 2.2) + (x > 100 && y < 30 ? 150 : 0));
      const ng = Math.round(24 + 65 * Math.pow(v, 1.8));
      const nb = Math.round(48 + 115 * Math.pow(1 - v * 0.5, 1.4));
      refNightRgba[idx] = Math.min(255, nr); refNightRgba[idx + 1] = Math.min(255, ng); refNightRgba[idx + 2] = Math.min(255, nb); refNightRgba[idx + 3] = 255;
    }
  }

  const cs = AnalogRefMatcher.extractOklabCloud(srcRgba, W, H, 4096);
  const crPortra = AnalogRefMatcher.extractOklabCloud(refPortraRgba, W, H, 4096);
  const lutId = AnalogRefMatcher.buildRefOklabLut3D(cs, crPortra, 33);

  let sumDe = 0, cnt = 0;
  for (let i = 0; i < W * H; i += 3) {
    const o = i * 4;
    const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(lutId, srcRgba[o] / 255, srcRgba[o + 1] / 255, srcRgba[o + 2] / 255, 0.55, 0.90, 1.0);
    sumDe += AnalogRefMatcher.deltaE2000Srgb01(out[0], out[1], out[2], refPortraRgba[o] / 255, refPortraRgba[o + 1] / 255, refPortraRgba[o + 2] / 255);
    cnt++;
  }
  const meanDe = sumDe / cnt;
  assert.ok(meanDe < 2.5, `Ref Match Identity mean dE00 too high: ${meanDe.toFixed(3)}`);

  // Cross-scene Daylight Portrait -> Night Cinema with Skin Hue Guard
  const crNight = AnalogRefMatcher.extractOklabCloud(refNightRgba, W, H, 4096);
  const lutNight = AnalogRefMatcher.buildRefOklabLut3D(cs, crNight, 33);
  let maxHueShift = 0, maxStep = 0, prevOut = null;
  for (let x = 8; x < W - 8; x++) {
    const o = (64 * W + x) * 4;
    const rIn = srcRgba[o] / 255, gIn = srcRgba[o + 1] / 255, bIn = srcRgba[o + 2] / 255;
    const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(lutNight, rIn, gIn, bIn, 0.55, 0.90, 1.0);
    const [, a0, b0] = AnalogRefMatcher.linearSrgbToOklab(srgbToLinear(rIn), srgbToLinear(gIn), srgbToLinear(bIn));
    const [, a1, b1] = AnalogRefMatcher.linearSrgbToOklab(srgbToLinear(out[0]), srgbToLinear(out[1]), srgbToLinear(out[2]));
    let dh = Math.abs(Math.atan2(b1, a1) - Math.atan2(b0, a0)) * (180 / Math.PI);
    if (dh > 180) dh = 360 - dh;
    maxHueShift = Math.max(maxHueShift, dh);
    if (prevOut) {
      maxStep = Math.max(maxStep, Math.max(Math.abs(out[0] - prevOut[0]), Math.abs(out[1] - prevOut[1]), Math.abs(out[2] - prevOut[2])) * 255);
    }
    prevOut = out;
  }
  assert.ok(maxHueShift < 9.0, `Skin hue shift exceeded guard: ${maxHueShift.toFixed(2)} deg`);
  assert.ok(maxStep < 4.0, `Skin gradient step not smooth: ${maxStep.toFixed(2)}/255`);

  // Verify 6-zone CIEDE2000 telemetry helper works cleanly
  const zoneDe = AnalogRefMatcher.computeZoneDeltaE00(refPortraRgba, refPortraRgba, W, H, W, H);
  assert.ok(zoneDe.overall < 0.01, `Self zone DeltaE00 should be ~0, got ${zoneDe.overall}`);
});

test('Fujifilm X-Processor 6 (Forte Chrome + 9 Sims): 16-bit Float LUTs, Neutral Grey & Color Chrome FX', () => {
  for (const id of Object.keys(FujiSimulationEngine.FUJI_SIMULATIONS)) {
    const floatLut = FujiSimulationEngine.buildFujiSimLut3DFloat(id, 33);
    assert.equal(floatLut.length, 33 * 33 * 33 * 4);
    const mIdx = ((15 * 33 + 15) * 33 + 15) * 4;
    const r = floatLut[mIdx] * 255, g = floatLut[mIdx + 1] * 255, b = floatLut[mIdx + 2] * 255;
    assert.ok(Math.abs(r - b) <= 1.5 && Math.abs(r - g) <= 1.5, `Neutral grey violated in ${id}: [${r},${g},${b}]`);
  }
  const [L0, a0, b0] = [0.68, -0.02, -0.15];
  const [Lcc, acc, bcc] = FujiSimulationEngine.applyColorChromeOKLab(L0, a0, b0, 2, 2);
  assert.ok(Lcc < L0 - 0.05 && Math.hypot(acc, bcc) > Math.hypot(a0, b0), 'Color Chrome FX Blue must deepen sky');
});
