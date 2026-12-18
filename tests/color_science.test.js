import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import AnalogRefMatcher from '../src/color-science/refMatcher.js';
import FujiSimulationEngine from '../src/color-science/fujiSimulation.js';
import {
  srgbToLinear,
  linearToSrgb,
  linearSrgbToOklab,
  linearSrgbToLinearP3,
  linearP3ToLinearSrgb,
  computeBradfordCatMatrixColMajor,
  COLORCHECKER_24_SRGB
} from '../src/color-science/colorMath.js';
import { computeLabChemistryUniforms, getRecommendedScannerForStock } from '../src/color-science/labPhysics.js';
import { computePhysicalGateUniforms } from '../src/color-science/gateFormats.js';
import {
  applyLut3DToRgbaBuffer,
  recommendClosestStocksForReference,
  solveEditableSlidersFromRefLut,
  exportStateToLightroomXmp
} from '../src/color-science/stockRecommender.js';
import { solveBradfordNeutralTempTint } from '../src/ui/eyedropper.js';
import { parseLightroomXmp } from '../src/io/presetIo.js';
import { createDefaultState } from '../src/state/store.js';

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

test('IEC sRGB <-> Linear round-trip, LMS Bradford CAT & WB Neutral Eyedropper solver', () => {
  for (let i = 0; i <= 255; i++) {
    const u = i / 255;
    const rt = linearToSrgb(srgbToLinear(u));
    assert.ok(Math.abs(rt - u) < 1e-6, `sRGB round-trip drift at ${i}: ${rt}`);
  }
  const id = computeBradfordCatMatrixColMajor(0, 0, 0, 0);
  assert.deepEqual(Array.from(id), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const warm = computeBradfordCatMatrixColMajor(40, 0, 0, 0);
  assert.ok(warm[0] > warm[8], 'Warm Bradford CAT should boost Red relative to Blue');

  // WB Eyedropper solver: neutralize a warm tungsten cast back to OKLab (a~0, b~0)
  const warmCastLin = [0.34, 0.25, 0.16];
  const { temp, tint } = solveBradfordNeutralTempTint(warmCastLin, createDefaultState());
  assert.ok(temp < 0, `Expected negative cooling Temp to neutralize warm cast, got ${temp}`);
  const m = computeBradfordCatMatrixColMajor(temp, tint, 0, 0);
  const nr = m[0] * warmCastLin[0] + m[3] * warmCastLin[1] + m[6] * warmCastLin[2];
  const ng = m[1] * warmCastLin[0] + m[4] * warmCastLin[1] + m[7] * warmCastLin[2];
  const nb = m[2] * warmCastLin[0] + m[5] * warmCastLin[1] + m[8] * warmCastLin[2];
  const [, a, b] = linearSrgbToOklab(nr, ng, nb);
  assert.ok(Math.hypot(a, b) < 0.008, `WB Eyedropper residual chroma too high: ${Math.hypot(a, b)}`);
});

test('Lab Scanner Chemistry, Push/Pull Development & Physical Gate Millimeter WYSIWYG Invariance', () => {
  const neutralChem = computeLabChemistryUniforms({ calibMode: 'neutral', scannerProfile: 'bypass', pushPullEv: 0 });
  assert.equal(neutralChem.gammaMult, 1.0);
  assert.deepEqual(neutralChem.dMinRgb, [1.0, 1.0, 1.0]);

  const frontierPush = computeLabChemistryUniforms({ calibMode: 'authentic', scannerProfile: 'frontier', pushPullEv: 2.0 });
  assert.ok(frontierPush.gammaMult > 1.25, 'Push +2 EV on Frontier SP-3000 must increase gamma contrast');
  assert.ok(frontierPush.dMinRgb[0] > frontierPush.dMinRgb[2], 'Crystal Archive paper D-min must have warm ivory highlight');
  assert.ok(frontierPush.grainAmpMult > 1.35, 'Push +2 EV must amplify silver halide grain clumping');

  assert.equal(getRecommendedScannerForStock({ category: 'bw', process: 'B&W' }), 'ilford_mg');
  assert.equal(getRecommendedScannerForStock({ category: 'cine', process: 'ECN-2' }), 'kodak2383');
  assert.equal(getRecommendedScannerForStock({ category: 'kodak', brand: 'Kodak', process: 'C-41' }), 'noritsu');

  // WYSIWYG Physical Gate invariance across 1200px preview and 8192px 8K master export
  const gate1K = computePhysicalGateUniforms('full35', 6000, 4000, 1200, 800);
  const gate8K = computePhysicalGateUniforms('full35', 6000, 4000, 8192, 5461);
  assert.ok(Math.abs(gate1K.virtualDomain[0] - gate8K.virtualDomain[0]) < 1e-6, 'Virtual grain mm domain must be 100% invariant across 1K and 8K!');

  const super8 = computePhysicalGateUniforms('cine8', 6000, 4000, 1200, 800);
  const mf67 = computePhysicalGateUniforms('mf67', 6000, 4000, 1200, 800);
  assert.ok(super8.gateScaleVs35 > 5.8, `Super 8 grain/PSF magnification should exceed 5.8x, got ${super8.gateScaleVs35}`);
  assert.ok(mf67.gateScaleVs35 < 0.52, `120 6x7 grain/PSF magnification should be finer than 0.52x, got ${mf67.gateScaleVs35}`);
});

test('OKLab Reference Match v3: Post-LUT Chaining, Top-3 Stock Recommender, Slider Solver & .XMP Export', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'manifest.json'), 'utf-8'));
  const W = 96, H = 96;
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
      if (y < 32) {
        if (x < 48) { r = Math.round(70 + 80 * v); g = Math.round(130 + 60 * v); b = Math.round(215 - 30 * v); }
        else { r = Math.round(65 + 50 * u); g = Math.round(135 + 40 * v); b = Math.round(55 + 30 * v); }
      } else if (y < 66) {
        r = Math.round(125 + 88 * u); g = Math.round(86 + 78 * u); b = Math.round(70 + 70 * u);
      } else {
        const pIdx = Math.min(23, Math.floor(u * 24));
        [r, g, b] = COLORCHECKER_24_SRGB[pIdx].rgb;
      }
      srcRgba[idx] = r; srcRgba[idx + 1] = g; srcRgba[idx + 2] = b; srcRgba[idx + 3] = 255;
      const [pr, pg, pb] = fakePortraTransform(r, g, b);
      refPortraRgba[idx] = pr; refPortraRgba[idx + 1] = pg; refPortraRgba[idx + 2] = pb; refPortraRgba[idx + 3] = 255;

      const nr = Math.round(12 + 45 * Math.pow(u, 2.2) + (x > 75 && y < 24 ? 150 : 0));
      const ng = Math.round(24 + 65 * Math.pow(v, 1.8));
      const nb = Math.round(48 + 115 * Math.pow(1 - v * 0.5, 1.4));
      refNightRgba[idx] = Math.min(255, nr); refNightRgba[idx + 1] = Math.min(255, ng); refNightRgba[idx + 2] = Math.min(255, nb); refNightRgba[idx + 3] = 255;
    }
  }

  const cs = AnalogRefMatcher.extractOklabCloud(srcRgba, W, H, 3072);
  const crPortra = AnalogRefMatcher.extractOklabCloud(refPortraRgba, W, H, 3072);

  // Top-3 Auto-Stock Recommender check
  const top3 = recommendClosestStocksForReference(cs, crPortra, manifest.stocks, 3);
  assert.equal(top3.length, 3, 'Expected Top-3 stock recommendations');
  assert.ok(top3[0].deltaE00 <= top3[2].deltaE00, 'Recommendations must be sorted by ascending DeltaE00');

  // Post-LUT chaining helper check (Fuji Classic Chrome 3D LUT applied before Ref Match)
  const fujiVol = FujiSimulationEngine.buildFujiSimLut3DFloat('classic_chrome', 33);
  const postLutSrc = applyLut3DToRgbaBuffer(srcRgba, W, H, fujiVol, 33, 1.0);
  const csPost = AnalogRefMatcher.extractOklabCloud(postLutSrc, W, H, 3072);
  const lutChained = AnalogRefMatcher.buildRefOklabLut3D(csPost, crPortra, 33);

  let sumDe = 0, cnt = 0;
  for (let i = 0; i < W * H; i += 3) {
    const o = i * 4;
    const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
      lutChained, postLutSrc[o] / 255, postLutSrc[o + 1] / 255, postLutSrc[o + 2] / 255, 0.55, 0.90, 1.0
    );
    sumDe += AnalogRefMatcher.deltaE2000Srgb01(out[0], out[1], out[2], refPortraRgba[o] / 255, refPortraRgba[o + 1] / 255, refPortraRgba[o + 2] / 255);
    cnt++;
  }
  assert.ok(sumDe / cnt < 2.5, `Post-LUT Chained Ref Match mean dE00 too high: ${(sumDe / cnt).toFixed(3)}`);

  // Cross-scene Skin Hue Guard < 9 deg
  const crNight = AnalogRefMatcher.extractOklabCloud(refNightRgba, W, H, 3072);
  const lutNight = AnalogRefMatcher.buildRefOklabLut3D(cs, crNight, 33);
  let maxHueShift = 0;
  for (let x = 6; x < W - 6; x++) {
    const o = (48 * W + x) * 4;
    const rIn = srcRgba[o] / 255, gIn = srcRgba[o + 1] / 255, bIn = srcRgba[o + 2] / 255;
    const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(lutNight, rIn, gIn, bIn, 0.55, 0.90, 1.0);
    const [, a0, b0] = AnalogRefMatcher.linearSrgbToOklab(srgbToLinear(rIn), srgbToLinear(gIn), srgbToLinear(bIn));
    const [, a1, b1] = AnalogRefMatcher.linearSrgbToOklab(srgbToLinear(out[0]), srgbToLinear(out[1]), srgbToLinear(out[2]));
    let dh = Math.abs(Math.atan2(b1, a1) - Math.atan2(b0, a0)) * (180 / Math.PI);
    if (dh > 180) dh = 360 - dh;
    maxHueShift = Math.max(maxHueShift, dh);
  }
  assert.ok(maxHueShift < 9.0, `Skin hue shift exceeded guard: ${maxHueShift.toFixed(2)} deg`);

  // Parametric Slider Solver & Lightroom .XMP Exporter round-trip
  const solvedSliders = solveEditableSlidersFromRefLut(lutNight, 0.55, 0.90, true);
  assert.equal(solvedSliders.hslEnabled, true);
  assert.equal(solvedSliders.hslHue.length, 8);
  const xmpXml = exportStateToLightroomXmp({ ...createDefaultState(), ...solvedSliders }, 'Night Cinema Match');
  const reparsed = parseLightroomXmp(xmpXml);
  assert.equal(reparsed.name, 'Night Cinema Match');
  assert.equal(reparsed.patch.contrast, solvedSliders.contrast);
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

test('Display-P3 D65 Neutral Preservation & B&W Developer Chemistry', () => {
  for (const v of [0.0, 0.18, 0.5, 1.0]) {
    const [pr, pg, pb] = linearSrgbToLinearP3(v, v, v);
    assert.ok(Math.abs(pr - v) < 1e-6 && Math.abs(pg - v) < 1e-6 && Math.abs(pb - v) < 1e-6, `D65 neutral failed P3 identity at ${v}`);
    const [sr, sg, sb] = linearP3ToLinearSrgb(pr, pg, pb);
    assert.ok(Math.abs(sr - v) < 1e-6 && Math.abs(sg - v) < 1e-6 && Math.abs(sb - v) < 1e-6, `P3 round-trip failed at ${v}`);
  }
  const [sr, sg, sb] = linearP3ToLinearSrgb(...linearSrgbToLinearP3(0.82, 0.34, 0.19));
  assert.ok(Math.abs(sr - 0.82) < 1e-6 && Math.abs(sg - 0.34) < 1e-6 && Math.abs(sb - 0.19) < 1e-6);

  const devNone = computeLabChemistryUniforms({ calibMode: 'neutral', scannerProfile: 'bypass', pushPullEv: 0, bwDeveloper: 'none' });
  assert.equal(devNone.devClarityBoost, 0);
  const devRodinal = computeLabChemistryUniforms({ calibMode: 'neutral', scannerProfile: 'bypass', pushPullEv: 0, bwDeveloper: 'rodinal' });
  assert.ok(devRodinal.devClarityBoost > 0.1 && devRodinal.grainAmpMult > 1.1, 'Rodinal must boost Eberhard acutance & crisp grain');
});
