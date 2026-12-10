/**
 * Headless CLI Quantitative ColorChecker24, Portrait Skin & Post-LUT Ref Match Verification Gate (AGENTS.md Law 4)
 */
import fs from 'node:fs';
import path from 'node:path';
import AnalogRefMatcher from '../src/color-science/refMatcher.js';
import { COLORCHECKER_24_SRGB, PORTRAIT_SKIN_PATCHES_SRGB } from '../src/color-science/colorMath.js';
import { tryDecodePng16Bit } from '../src/io/imageLoader.js';
import { applyLut3DToRgbaBuffer } from '../src/color-science/stockRecommender.js';

const ROOT = process.cwd();
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
const atlasBuf = fs.readFileSync(path.join(ROOT, manifest.lutFormat.masterAtlas16Bit));
const atlas16 = await tryDecodePng16Bit(
  atlasBuf.buffer.slice(atlasBuf.byteOffset, atlasBuf.byteOffset + atlasBuf.byteLength),
  { skipPreview: true }
);

if (!atlas16 || !atlas16.is16Bit) {
  console.error('FAIL: Could not decode 16-bit Master LUT Atlas');
  process.exit(1);
}

const N = 33, stripW = N * N;
const portraIdx = manifest.stocks.find((s) => s.slug === 'kodak_portra_400').index;
const portraVol = new Float32Array(N * N * N * 4);
let dst = 0;
for (let bz = 0; bz < N; bz++) {
  for (let gy = 0; gy < N; gy++) {
    let src = ((portraIdx * N + gy) * stripW + bz * N) * 4;
    for (let rx = 0; rx < N; rx++) {
      portraVol[dst++] = atlas16.floatRgba[src++];
      portraVol[dst++] = atlas16.floatRgba[src++];
      portraVol[dst++] = atlas16.floatRgba[src++];
      portraVol[dst++] = 1.0;
      src++;
    }
  }
}

const patches = [...COLORCHECKER_24_SRGB, ...PORTRAIT_SKIN_PATCHES_SRGB];
const W = patches.length, H = 16;
const srcBuf = new Uint8Array(W * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    srcBuf[o] = patches[x].rgb[0];
    srcBuf[o + 1] = patches[x].rgb[1];
    srcBuf[o + 2] = patches[x].rgb[2];
    srcBuf[o + 3] = 255;
  }
}

const portraBuf = applyLut3DToRgbaBuffer(srcBuf, W, H, portraVol, 33, 1.0);
const cs = AnalogRefMatcher.extractOklabCloud(srcBuf, W, H, 512);
const cr = AnalogRefMatcher.extractOklabCloud(portraBuf, W, H, 512);
const idLut = AnalogRefMatcher.buildRefOklabLut3D(cs, cs, 33);
const refLut = AnalogRefMatcher.buildRefOklabLut3D(cs, cr, 33);

let sumIdDe = 0, sumPortraDe = 0;
for (let x = 0; x < W; x++) {
  const inRgb = patches[x].rgb;
  const idMatched = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
    idLut, inRgb[0] / 255, inRgb[1] / 255, inRgb[2] / 255, 0.55, 0.90, 1.0
  );
  sumIdDe += AnalogRefMatcher.deltaE2000Srgb01(
    idMatched[0], idMatched[1], idMatched[2],
    inRgb[0] / 255, inRgb[1] / 255, inRgb[2] / 255
  );

  const targetRgb = [portraBuf[x * 4], portraBuf[x * 4 + 1], portraBuf[x * 4 + 2]];
  const matched = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
    refLut, inRgb[0] / 255, inRgb[1] / 255, inRgb[2] / 255, 1.0, 1.0, 0.0
  );
  sumPortraDe += AnalogRefMatcher.deltaE2000Srgb01(
    matched[0], matched[1], matched[2],
    targetRgb[0] / 255, targetRgb[1] / 255, targetRgb[2] / 255
  );
}

const idMeanDe = sumIdDe / W;
const portraMeanDe = sumPortraDe / W;
const passed = idMeanDe < 0.8 && portraMeanDe < 4.0 && manifest.stocks.every((s) => s.telemetry.monotonic);

console.log(JSON.stringify({
  schemaVersion: manifest.schemaVersion,
  stocksVerified: manifest.stocks.length,
  atlas16Bit: `${atlas16.width}x${atlas16.height}`,
  patchesTested: W,
  identityTransferMeanDeltaE00: Number(idMeanDe.toFixed(3)),
  portraOptimalTransportMeanDeltaE00: Number(portraMeanDe.toFixed(3)),
  passed
}, null, 2));

if (!passed) process.exit(1);
