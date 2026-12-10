/**
 * AnalogLab Color Science — Post-LUT Reference Chaining, Auto-Stock Recommender & Parametric .XMP Solver
 * Implements Phase 3 upgrades in strict accordance with AGENTS.md Law 3:
 *  1. Evaluates active Film/Fuji 3D LUT on source cloud BEFORE Optimal Transport so Film + Ref compose accurately.
 *  2. Ranks all 50+ Analog Film Stocks & 10 Fujifilm X-T6 Recipes against a Reference image via 3-Zone CIEDE2000.
 *  3. Solves editable studio sliders (Bradford Temp/Tint, Exposure, Contrast, Zones, 3-Way Wheels, 8-Band OKLCh)
 *     from an active Reference Match and exports standard Adobe Lightroom / Camera Raw .XMP presets.
 */

import AnalogRefMatcher from './refMatcher.js';
import FujiSimulationEngine from './fujiSimulation.js';
import { srgbToLinear, linearToSrgb, linearSrgbToOklab } from './colorMath.js';

/**
 * Evaluates a 3D LUT volume (Float32 RGBA [z][y][x] in sRGB [0..1] domain) via Kuhn 6-Simplex Tetrahedral
 * interpolation on an RGBA8 image buffer, producing the exact post-Film RGBA8 buffer for Ref Match chaining.
 */
export function applyLut3DToRgbaBuffer(srcRgba, width, height, lutFloatRgba, dim, strength01 = 1.0) {
  if (!lutFloatRgba || strength01 <= 0.001) return new Uint8Array(srcRgba);
  const out = new Uint8Array(srcRgba.length);
  const N = dim || 33;
  const nm1 = N - 1;
  const idx = (ix, iy, iz) => ((iz * N + iy) * N + ix) * 4;

  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const r0 = srcRgba[o] / 255;
    const g0 = srcRgba[o + 1] / 255;
    const b0 = srcRgba[o + 2] / 255;

    const x = r0 * nm1, y = g0 * nm1, z = b0 * nm1;
    const x0 = Math.min(nm1, x | 0), x1 = Math.min(nm1, x0 + 1);
    const y0 = Math.min(nm1, y | 0), y1 = Math.min(nm1, y0 + 1);
    const z0 = Math.min(nm1, z | 0), z1 = Math.min(nm1, z0 + 1);
    const fx = x - x0, fy = y - y0, fz = z - z0;

    const c000 = idx(x0, y0, z0), c111 = idx(x1, y1, z1);
    let ca, cb, w0, wa, wb, w1;
    if (fx >= fy) {
      if (fy >= fz)      { ca = idx(x1, y0, z0); cb = idx(x1, y1, z0); w0 = 1 - fx; wa = fx - fy; wb = fy - fz; w1 = fz; }
      else if (fx >= fz) { ca = idx(x1, y0, z0); cb = idx(x1, y0, z1); w0 = 1 - fx; wa = fx - fz; wb = fz - fy; w1 = fy; }
      else               { ca = idx(x0, y0, z1); cb = idx(x1, y0, z1); w0 = 1 - fz; wa = fz - fx; wb = fx - fy; w1 = fy; }
    } else {
      if (fx >= fz)      { ca = idx(x0, y1, z0); cb = idx(x1, y1, z0); w0 = 1 - fy; wa = fy - fx; wb = fx - fz; w1 = fz; }
      else if (fy >= fz) { ca = idx(x0, y1, z0); cb = idx(x0, y1, z1); w0 = 1 - fy; wa = fy - fz; wb = fz - fx; w1 = fx; }
      else               { ca = idx(x0, y0, z1); cb = idx(x0, y1, z1); w0 = 1 - fz; wa = fz - fy; wb = fy - fx; w1 = fx; }
    }

    let rs = w0 * lutFloatRgba[c000]     + wa * lutFloatRgba[ca]     + wb * lutFloatRgba[cb]     + w1 * lutFloatRgba[c111];
    let gs = w0 * lutFloatRgba[c000 + 1] + wa * lutFloatRgba[ca + 1] + wb * lutFloatRgba[cb + 1] + w1 * lutFloatRgba[c111 + 1];
    let bs = w0 * lutFloatRgba[c000 + 2] + wa * lutFloatRgba[ca + 2] + wb * lutFloatRgba[cb + 2] + w1 * lutFloatRgba[c111 + 2];

    if (strength01 < 0.999) {
      // Blend in Linear RGB (AGENTS.md Law 1!)
      const rl = srgbToLinear(r0) * (1 - strength01) + srgbToLinear(rs) * strength01;
      const gl = srgbToLinear(g0) * (1 - strength01) + srgbToLinear(gs) * strength01;
      const bl = srgbToLinear(b0) * (1 - strength01) + srgbToLinear(bs) * strength01;
      rs = linearToSrgb(rl);
      gs = linearToSrgb(gl);
      bs = linearToSrgb(bl);
    }

    out[o] = Math.round(Math.min(1, Math.max(0, rs)) * 255);
    out[o + 1] = Math.round(Math.min(1, Math.max(0, gs)) * 255);
    out[o + 2] = Math.round(Math.min(1, Math.max(0, bs)) * 255);
    out[o + 3] = 255;
  }
  return out;
}

function oklabTripletToDeltaE00(lab1, lab2) {
  const lin1 = AnalogRefMatcher.gamutCompressOklabToLinearSrgb(lab1[0], lab1[1], lab1[2]);
  const lin2 = AnalogRefMatcher.gamutCompressOklabToLinearSrgb(lab2[0], lab2[1], lab2[2]);
  return AnalogRefMatcher.deltaE2000Srgb01(
    linearToSrgb(lin1[0]), linearToSrgb(lin1[1]), linearToSrgb(lin1[2]),
    linearToSrgb(lin2[0]), linearToSrgb(lin2[1]), linearToSrgb(lin2[2])
  );
}

// Precompute neutral lattice baseline 3-zone OKLab signature once
const NEUTRAL_SIG = (() => {
  const z = { shad: [0, 0, 0, 0], mid: [0, 0, 0, 0], hi: [0, 0, 0, 0] };
  for (let bz = 0; bz < 33; bz += 2) {
    const bl = srgbToLinear(bz / 32);
    for (let gy = 0; gy < 33; gy += 2) {
      const gl = srgbToLinear(gy / 32);
      for (let rx = 0; rx < 33; rx += 2) {
        const rl = srgbToLinear(rx / 32);
        const [L, a, b] = linearSrgbToOklab(rl, gl, bl);
        const k = L < 0.38 ? 'shad' : (L < 0.72 ? 'mid' : 'hi');
        z[k][0] += L; z[k][1] += a; z[k][2] += b; z[k][3]++;
      }
    }
  }
  return {
    shad: [z.shad[0] / z.shad[3], z.shad[1] / z.shad[3], z.shad[2] / z.shad[3]],
    mid:  [z.mid[0] / z.mid[3],   z.mid[1] / z.mid[3],   z.mid[2] / z.mid[3]],
    hi:   [z.hi[0] / z.hi[3],     z.hi[1] / z.hi[3],     z.hi[2] / z.hi[3]]
  };
})();

/**
 * Ranks all 50+ Analog Film Stocks & Fujifilm X-T6 Recipes by perceptual 3-Zone CIEDE2000
 * proximity between (Source + Stock Delta) and the Reference Photograph!
 */
export function recommendClosestStocksForReference(srcCloud, refCloud, manifestStocks, topK = 3) {
  if (!srcCloud || !refCloud || !manifestStocks) return [];

  // Check if Reference is near-monochrome (mean chroma < 0.012)
  const refChroma = Math.hypot(refCloud.mean[1], refCloud.mean[2]) +
    0.5 * (Math.hypot(refCloud.zones.mid[1], refCloud.zones.mid[2]) + Math.hypot(refCloud.zones.hi[1], refCloud.zones.hi[2]));
  const refIsBW = refChroma < 0.014;

  const candidates = [];

  for (const st of manifestStocks) {
    if (st.experimentalFalseColor) continue;
    const isBW = st.category === 'bw';
    if (refIsBW !== isBW) continue;
    const sig = st.oklabSignature;
    if (!sig) continue;

    // Predict how this stock shifts the source photo's 3-zone OKLab centroids
    let score = 0;
    let wTotal = 0;
    for (const [zk, weight] of [['shad', 0.28], ['mid', 0.44], ['hi', 0.28]]) {
      const sz = srcCloud.zones[zk];
      const rz = refCloud.zones[zk];
      if (!sz || !rz || sz[3] === 0 || rz[3] === 0) continue;
      const dL = sig[zk][0] - NEUTRAL_SIG[zk][0];
      const da = sig[zk][1] - NEUTRAL_SIG[zk][1];
      const db = sig[zk][2] - NEUTRAL_SIG[zk][2];
      const pred = isBW
        ? [Math.min(1, Math.max(0, sz[0] + dL)), 0, 0]
        : [Math.min(1, Math.max(0, sz[0] + dL)), sz[1] + da, sz[2] + db];
      score += oklabTripletToDeltaE00(pred, rz) * weight;
      wTotal += weight;
    }
    const meanDe = wTotal > 0 ? score / wTotal : 99;
    candidates.push({
      type: 'analog',
      stockIndex: st.index,
      slug: st.slug,
      name: st.name,
      badge: st.process,
      deltaE00: Number(meanDe.toFixed(2)),
      matchPct: Math.max(40, Math.min(99, Math.round(100 - meanDe * 3.2)))
    });
  }

  candidates.sort((a, b) => a.deltaE00 - b.deltaE00);
  return candidates.slice(0, topK);
}

/**
 * Solves editable parametric Studio Sliders (WB, Exposure, Contrast, Zones, 3-Way Wheels & 8-Band OKLCh)
 * from a compiled 33^3 OKLab Reference LUT so users can tweak by hand or export to Lightroom .XMP!
 */
export function solveEditableSlidersFromRefLut(refLutObj, lumStrength = 0.55, chromaStrength = 0.90, protectSkin = true) {
  const evalPt = (r8, g8, b8) => {
    const s = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
      refLutObj, r8 / 255, g8 / 255, b8 / 255, lumStrength, chromaStrength, protectSkin ? 1.0 : 0.0
    );
    return linearSrgbToOklab(srgbToLinear(s[0]), srgbToLinear(s[1]), srgbToLinear(s[2]));
  };
  const origLab = (r8, g8, b8) => linearSrgbToOklab(srgbToLinear(r8 / 255), srgbToLinear(g8 / 255), srgbToLinear(b8 / 255));

  // 1. Mid-grey (119) exposure & global WB shift
  const g0 = origLab(119, 119, 119), g1 = evalPt(119, 119, 119);
  const sh0 = origLab(52, 52, 52),   sh1 = evalPt(52, 52, 52);
  const hi0 = origLab(200, 200, 200), hi1 = evalPt(200, 200, 200);
  const bk0 = origLab(24, 24, 24),   bk1 = evalPt(24, 24, 24);
  const wh0 = origLab(240, 240, 240), wh1 = evalPt(240, 240, 240);

  // Convert mid-grey L shift into EV stops
  const yMid0 = 0.184;
  const yMid1 = Math.max(0.03, Math.min(0.75, AnalogRefMatcher.gamutCompressOklabToLinearSrgb(g1[0], 0, 0)[1]));
  const exposure = Math.max(-2.2, Math.min(2.2, Math.round(Math.log2(yMid1 / yMid0) * 20) / 20));

  // Global WB Temp (OKLab +b warm/-b cool) & Tint (OKLab +a magenta/-a green)
  const meanA = 0.5 * g1[1] + 0.25 * sh1[1] + 0.25 * hi1[1];
  const meanB = 0.5 * g1[2] + 0.25 * sh1[2] + 0.25 * hi1[2];
  const temp = Math.max(-85, Math.min(85, Math.round(meanB * 920)));
  const tint = Math.max(-85, Math.min(85, Math.round(meanA * 850)));

  // Slope -> Contrast & Zones (after removing global exposure shift)
  const expLShift = g1[0] - g0[0];
  const slopeRatio = ((hi1[0] - sh1[0]) / Math.max(0.05, hi0[0] - sh0[0]));
  const contrast = Math.max(-75, Math.min(75, Math.round((slopeRatio - 1.0) * 115)));
  const shadows = Math.max(-80, Math.min(80, Math.round(((sh1[0] - sh0[0]) - expLShift * 0.75) * 220)));
  const highlights = Math.max(-80, Math.min(80, Math.round(((hi1[0] - hi0[0]) - expLShift * 0.75) * 220)));
  const blacks = Math.max(-65, Math.min(65, Math.round(((bk1[0] - bk0[0]) - (sh1[0] - sh0[0]) * 0.7) * 240)));
  const whites = Math.max(-65, Math.min(65, Math.round(((wh1[0] - wh0[0]) - (hi1[0] - hi0[0]) * 0.7) * 240)));

  // Residual split-toning in 3-Way Color Wheels (subtracting global WB meanA/meanB)
  const clampW = (v) => Math.max(-1, Math.min(1, Math.round(v * 100) / 100));
  const wheelLift = [clampW((sh1[1] - meanA) * 16), clampW((sh1[2] - meanB) * 16), 0];
  const wheelGamma = [clampW((g1[1] - meanA) * 14), clampW((g1[2] - meanB) * 14), 0];
  const wheelGain = [clampW((hi1[1] - meanA) * 16), clampW((hi1[2] - meanB) * 16), 0];

  // 8-Band OKLCh Hue / Sat / Lum adjustments on 8 reference saturated primaries
  const bandProbes = [
    [195, 58, 62],   // 0 Red (~25 deg)
    [214, 126, 44],  // 1 Orange (~55 deg)
    [231, 199, 31],  // 2 Yellow (~98 deg)
    [70, 148, 73],   // 3 Green (~142 deg)
    [64, 178, 168],  // 4 Aqua (~192 deg)
    [56, 85, 175],   // 5 Blue (~252 deg)
    [118, 74, 162],  // 6 Purple (~298 deg)
    [187, 86, 149]   // 7 Magenta (~342 deg)
  ];
  const hslHue = new Array(8).fill(0);
  const hslSat = new Array(8).fill(0);
  const hslLum = new Array(8).fill(0);

  let satRatios = 0;
  for (let i = 0; i < 8; i++) {
    const [r, g, b] = bandProbes[i];
    const l0 = origLab(r, g, b);
    const l1 = evalPt(r, g, b);
    // Remove neutral tint contribution
    const a1 = l1[1] - meanA * 0.65;
    const b1 = l1[2] - meanB * 0.65;
    const c0 = Math.hypot(l0[1], l0[2]);
    const c1 = Math.hypot(a1, b1);
    let dh = Math.atan2(b1, a1) - Math.atan2(l0[2], l0[1]);
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;

    satRatios += c1 / Math.max(0.01, c0);
    hslHue[i] = clampW(dh / 0.45);
    hslSat[i] = clampW(((c1 / Math.max(0.01, c0)) - 1.0) * 0.9);
    hslLum[i] = clampW(((l1[0] - l0[0]) - expLShift * 0.8) * 3.2);
  }
  const avgSatRatio = satRatios / 8;
  const saturation = Math.max(-60, Math.min(60, Math.round((avgSatRatio - 1.0) * 65)));

  return {
    temp,
    tint,
    exposure,
    contrast,
    highlights,
    shadows,
    whites,
    blacks,
    saturation,
    wheelLift,
    wheelGamma,
    wheelGain,
    hslEnabled: true,
    hslHue,
    hslSat,
    hslLum
  };
}

/**
 * Generates an Adobe Lightroom Classic / Camera Raw compatible .XMP Preset XML string
 * from the active AnalogLab Studio state.
 */
export function exportStateToLightroomXmp(state, presetName = 'AnalogLab Studio Grade') {
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const fmtSigned = (v, dec = 0) => {
    const n = Number(v) || 0;
    const s = dec > 0 ? n.toFixed(dec) : String(Math.round(n));
    return n > 0 ? `+${s}` : s;
  };
  const bands = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
  const hslAttrs = bands.map((b, i) => [
    `   crs:HueAdjustment${b}="${Math.round((state.hslHue?.[i] || 0) * 100)}"`,
    `   crs:SaturationAdjustment${b}="${Math.round((state.hslSat?.[i] || 0) * 100)}"`,
    `   crs:LuminanceAdjustment${b}="${Math.round((state.hslLum?.[i] || 0) * 100)}"`
  ].join('\n')).join('\n');

  // Map OKLab wheelLift/wheelGain (a, b) to Lightroom Split Toning Hue (0..360) & Sat (0..100)
  const wheelToLrHueSat = (w) => {
    const mag = Math.hypot(w?.[0] || 0, w?.[1] || 0);
    if (mag < 0.01) return { hue: 0, sat: 0 };
    const deg = Math.round(((Math.atan2(w[1], w[0]) * 180 / Math.PI) + 360) % 360);
    return { hue: deg, sat: Math.min(100, Math.round(mag * 45)) };
  };
  const splitSh = wheelToLrHueSat(state.wheelLift);
  const splitHi = wheelToLrHueSat(state.wheelGain);

  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="AnalogLab Studio Pro 3.0">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   crs:PresetType="Normal"
   crs:Version="16.0"
   crs:ProcessVersion="11.0"
   crs:WhiteBalance="Custom"
   crs:IncrementalTemperature="${Math.round(state.temp || 0)}"
   crs:IncrementalTint="${Math.round(state.tint || 0)}"
   crs:Exposure2012="${fmtSigned(state.exposure || 0, 2)}"
   crs:Contrast2012="${fmtSigned(state.contrast || 0)}"
   crs:Highlights2012="${fmtSigned(state.highlights || 0)}"
   crs:Shadows2012="${fmtSigned(state.shadows || 0)}"
   crs:Whites2012="${fmtSigned(state.whites || 0)}"
   crs:Blacks2012="${fmtSigned(state.blacks || 0)}"
   crs:Clarity2012="${fmtSigned(state.dirClarity || 0)}"
   crs:Vibrance="${fmtSigned(state.vibrance || 0)}"
   crs:Saturation="${fmtSigned(state.saturation || 0)}"
   crs:SplitToningShadowHue="${splitSh.hue}"
   crs:SplitToningShadowSaturation="${splitSh.sat}"
   crs:SplitToningHighlightHue="${splitHi.hue}"
   crs:SplitToningHighlightSaturation="${splitHi.sat}"
   crs:GrainAmount="${state.grainEnabled ? Math.round(state.grainAmt || 0) : 0}"
   crs:GrainSize="${Math.round(state.grainSize || 25)}"
   crs:GrainFrequency="${Math.round(state.grainRough || 35)}"
   crs:PostCropVignetteAmount="${-Math.round(state.vignette || 0)}"
${hslAttrs}
   crs:HasSettings="True">
   <crs:Name>
    <rdf:Alt>
     <rdf:li xml:lang="x-default">${esc(presetName)}</rdf:li>
    </rdf:Alt>
   </crs:Name>
   <crs:Group>
    <rdf:Alt>
     <rdf:li xml:lang="x-default">AnalogLab Studio Pro</rdf:li>
    </rdf:Alt>
   </crs:Group>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}
