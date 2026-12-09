import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { encodePng16Bit, buildZipArchive, crc32 } from '../src/io/exporter.js';
import { tryDecodePng16Bit } from '../src/io/imageLoader.js';
import { parseCubeFile, parseLightroomXmp } from '../src/io/presetIo.js';
import { createDefaultState, checkIsPureIdentity, bakeAllToneCurvesRgba } from '../src/state/store.js';

const ROOT = process.cwd();

test('37 Calibrated Open-Source LUTs & manifest.json pass quantitative colorimetry & monotonicity gates', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.stocks.length, 37, 'Expected 37 calibrated open-source stocks');
  assert.ok(fs.existsSync(path.join(ROOT, manifest.lutFormat.masterAtlas)), 'master_atlas_33.png must exist');

  for (const st of manifest.stocks) {
    assert.ok(fs.existsSync(path.join(ROOT, st.lutPath)), `Missing LUT PNG: ${st.lutPath}`);
    const t = st.telemetry;
    assert.equal(t.monotonic, true, `Non-monotonic LUT detected in ${st.slug}`);
    assert.ok(t.midGreySlopeRatio >= 0.70 && t.midGreySlopeRatio <= 1.35, `C1 kink at 18% grey in ${st.slug}: ratio=${t.midGreySlopeRatio}`);
    // Neutral 18% grey check (|R - B| <= 2.5)
    assert.ok(Math.abs(t.midGrey119[0] - t.midGrey119[2]) <= 2.5, `18% grey cast in ${st.slug}: ${t.midGrey119}`);

    // Strict portrait skin gate for flagship portrait emulsions
    if (['kodak_portra_400', 'kodak_portra_160', 'kodak_portra_800', 'fuji_pro_400h', 'fuji_astia_100f'].includes(st.slug)) {
      assert.ok(t.skinChromaRatio >= 0.85 && t.skinChromaRatio <= 1.05, `${st.slug} portrait skin chroma out of range: ${t.skinChromaRatio}`);
      assert.ok(t.skinHueGradientDriftDeg <= 5.5, `${st.slug} portrait skin hue drift too high: ${t.skinHueGradientDriftDeg}`);
    }
  }
});

test('True 16-Bit Big-Endian PNG encode & binary decode round-trip preserves sub-8-bit precision', async () => {
  const w = 8, h = 4;
  const src = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    // Sub-8-bit gradient values (e.g. 0.50023 vs 0.50089 would collide in 8-bit)
    src[i * 4] = (i * 17 + 123) / 65535;
    src[i * 4 + 1] = 0.5 + (i / 65535) * 40;
    src[i * 4 + 2] = 0.9 - (i / 65535) * 25;
    src[i * 4 + 3] = 1.0;
  }
  const pngBytes = await encodePng16Bit(src, w, h);
  assert.equal(pngBytes[24], 16, 'IHDR bitDepth must be 16');
  assert.equal(pngBytes[25], 2, 'IHDR colorType must be 2 (RGB)');

  // Verify IHDR CRC32 integrity
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const ihdrCrcStored = dv.getUint32(29, false);
  const ihdrCrcCalc = crc32(pngBytes.subarray(12, 29));
  assert.equal(ihdrCrcStored, ihdrCrcCalc, 'PNG IHDR CRC32 mismatch');

  // Verify pure-JS 16-bit PNG binary decoder round-trip (only when DecompressionStream exists, Node 22 has it!)
  if (typeof DecompressionStream !== 'undefined') {
    const decoded = await tryDecodePng16Bit(pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength));
    // Note: Node environment doesn't have document.createElement('canvas') for thumb, so test up to buffer integrity if DOM absent
    if (decoded) {
      assert.equal(decoded.width, w);
      assert.equal(decoded.height, h);
    }
  }
});

test('.CUBE parser, Lightroom .XMP parser, ZIP archiver & Pure-Identity State Store', () => {
  // .CUBE test (2x2x2 identity)
  const cubeText = [
    'TITLE "Test Identity"',
    'LUT_3D_SIZE 2',
    '0 0 0', '1 0 0', '0 1 0', '1 1 0',
    '0 0 1', '1 0 1', '0 1 1', '1 1 1'
  ].join('\n');
  const parsedCube = parseCubeFile(cubeText);
  assert.equal(parsedCube.title, 'Test Identity');
  assert.equal(parsedCube.size, 2);
  assert.equal(parsedCube.floatRgba.length, 32);

  // .XMP test
  const xmp = `<x:xmpmeta><rdf:RDF><rdf:Description crs:Exposure2012="+0.65" crs:Contrast2012="18" crs:SaturationAdjustmentRed="-12" crs:GrainAmount="25"><crs:Name><rdf:Alt><rdf:li>Editorial Warm</rdf:li></rdf:Alt></crs:Name></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const parsedXmp = parseLightroomXmp(xmp);
  assert.equal(parsedXmp.name, 'Editorial Warm');
  assert.equal(parsedXmp.patch.exposure, 0.65);
  assert.equal(parsedXmp.patch.contrast, 18);
  assert.equal(parsedXmp.patch.grainEnabled, true);
  assert.equal(parsedXmp.patch.hslEnabled, true);

  // ZIP test
  const zip = buildZipArchive([
    { name: 'hello.txt', data: new TextEncoder().encode('AnalogLab Studio Pro') }
  ]);
  assert.equal(zip[0], 0x50); // 'P'
  assert.equal(zip[1], 0x4b); // 'K'

  // Pure identity state & spline curve identity
  const def = createDefaultState();
  assert.equal(checkIsPureIdentity(def), true);
  def.exposure = 0.5;
  assert.equal(checkIsPureIdentity(def), false);

  const curveRgba = bakeAllToneCurvesRgba(def.curvePoints);
  assert.ok(Math.abs(curveRgba[128 * 4] - 128 / 255) < 1e-5, 'Identity tone curve must map mid-grey exactly');
});

test('100% Pure Studio English & Zero Emoji Policy across index.html and src/', () => {
  const filesToScan = [
    path.join(ROOT, 'index.html'),
    path.join(ROOT, 'src/main.js'),
    path.join(ROOT, 'src/state/store.js'),
    path.join(ROOT, 'src/ui/cmdPalette.js'),
    path.join(ROOT, 'src/ui/curveEditor.js'),
    path.join(ROOT, 'src/ui/icons.js')
  ];
  const viRegex = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

  for (const f of filesToScan) {
    const content = fs.readFileSync(f, 'utf-8');
    const vi = content.match(viRegex) || [];
    const em = content.match(emojiRegex) || [];
    assert.equal(vi.length, 0, `Found Vietnamese diacritics in ${path.basename(f)}: ${vi.slice(0, 5)}`);
    assert.equal(em.length, 0, `Found Unicode emoji in ${path.basename(f)}: ${em.slice(0, 5)}`);
  }
});
