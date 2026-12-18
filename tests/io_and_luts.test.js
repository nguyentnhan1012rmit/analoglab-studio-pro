import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  encodePng16Bit,
  encodeTiff16Bit,
  applyExportCropBuffer,
  buildZipArchive,
  crc32
} from '../src/io/exporter.js';
import { tryDecodePng16Bit } from '../src/io/imageLoader.js';
import { tryDecodeTiffOrDng, encodeTiff16BitCompressed } from '../src/io/tiff16Codec.js';
import { parseExifFromBuffer, formatExifSummary, formatQuartzDate } from '../src/io/metadataExif.js';
import { parseCubeFile, parseLightroomXmp, parseStudioJsonRecipe } from '../src/io/presetIo.js';
import { buildLightroomRgbTableXmp, decodeLightroomRgbTable } from '../src/io/xmpRgbTable.js';
import { StudioStore, createDefaultState, checkIsPureIdentity, bakeAllToneCurvesRgba } from '../src/state/store.js';

const ROOT = process.cwd();

test('51 Calibrated 16-Bit Open-Source LUTs & master_atlas_33_16bit.png pass colorimetry & monotonicity gates', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.schemaVersion, '3.0.0');
  assert.equal(manifest.stocks.length, 51, 'Expected 51 calibrated open-source stocks in v3.0');
  assert.ok(fs.existsSync(path.join(ROOT, manifest.lutFormat.masterAtlas)), 'master_atlas_33.png must exist');
  assert.ok(fs.existsSync(path.join(ROOT, manifest.lutFormat.masterAtlas16Bit)), 'master_atlas_33_16bit.png must exist');

  // Verify True 16-Bit Master Atlas binary PNG decodes into full 16-bit Float32 precision!
  const atlas16Buf = fs.readFileSync(path.join(ROOT, manifest.lutFormat.masterAtlas16Bit));
  const decodedAtlas16 = await tryDecodePng16Bit(
    atlas16Buf.buffer.slice(atlas16Buf.byteOffset, atlas16Buf.byteOffset + atlas16Buf.byteLength),
    { skipPreview: true }
  );
  assert.ok(decodedAtlas16 && decodedAtlas16.is16Bit, 'master_atlas_33_16bit.png must decode as True 16-bit PNG');
  assert.equal(decodedAtlas16.width, 1089);
  assert.equal(decodedAtlas16.height, 51 * 33);

  for (const st of manifest.stocks) {
    assert.ok(fs.existsSync(path.join(ROOT, st.lutPath)), `Missing LUT PNG: ${st.lutPath}`);
    assert.ok(st.oklabSignature && st.oklabSignature.mid, `Missing 3-Zone OKLab signature in ${st.slug}`);
    const t = st.telemetry;
    assert.equal(t.monotonic, true, `Non-monotonic LUT detected in ${st.slug}`);
    assert.ok(t.max16BitSecondDiff <= 0.001, `16-bit second-difference kink in ${st.slug}: ${t.max16BitSecondDiff}`);
    assert.ok(t.midGreySlopeRatio >= 0.70 && t.midGreySlopeRatio <= 1.35, `C1 kink at 18% grey in ${st.slug}: ratio=${t.midGreySlopeRatio}`);
    if (!st.experimentalFalseColor) {
      assert.ok(Math.abs(t.midGrey119[0] - t.midGrey119[2]) <= 2.5, `18% grey cast in ${st.slug}: ${t.midGrey119}`);
    }

    if (['kodak_portra_400', 'kodak_portra_160', 'kodak_portra_800', 'kodak_portra_400nc', 'fuji_pro_400h', 'fuji_astia_100f'].includes(st.slug)) {
      assert.ok(t.skinChromaRatio >= 0.85 && t.skinChromaRatio <= 1.05, `${st.slug} portrait skin chroma out of range: ${t.skinChromaRatio}`);
      assert.ok(t.skinHueGradientDriftDeg <= 5.5, `${st.slug} portrait skin hue drift too high: ${t.skinHueGradientDriftDeg}`);
    }
  }
});

test('True 16-Bit Display-P3 PNG & 16-Bit Uncompressed RGB TIFF encode/decode round-trip', async () => {
  const w = 8, h = 4;
  const src = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    src[i * 4] = (i * 19 + 411) / 65535;
    src[i * 4 + 1] = 0.5 + (i / 65535) * 37;
    src[i * 4 + 2] = 0.88 - (i / 65535) * 29;
    src[i * 4 + 3] = 1.0;
  }

  // 1. 16-bit Display-P3 PNG
  const pngBytes = await encodePng16Bit(src, w, h, 'display-p3');
  assert.equal(pngBytes[24], 16, 'IHDR bitDepth must be 16');
  assert.equal(pngBytes[25], 2, 'IHDR colorType must be 2 (RGB)');
  const headerAscii = new TextDecoder('latin1').decode(pngBytes.subarray(0, 120));
  assert.ok(headerAscii.includes('cHRM') && headerAscii.includes('gAMA'), 'Display-P3 PNG must include cHRM and gAMA chunks');

  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  assert.equal(dv.getUint32(29, false), crc32(pngBytes.subarray(12, 29)), 'PNG IHDR CRC32 mismatch');

  const decodedPng = await tryDecodePng16Bit(
    pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    { skipPreview: true }
  );
  assert.ok(decodedPng);
  assert.ok(Math.abs(decodedPng.floatRgba[4] - src[4]) < 1e-6, 'Sub-8-bit PNG16 value lost in round-trip');

  // 2. 16-bit Uncompressed Chunky RGB TIFF
  const tiffBytes = encodeTiff16Bit(src, w, h);
  assert.equal(tiffBytes[0], 0x49); // 'I'
  assert.equal(tiffBytes[1], 0x49); // 'I'
  const decodedTiff = await tryDecodeTiffOrDng(
    tiffBytes.buffer.slice(tiffBytes.byteOffset, tiffBytes.byteOffset + tiffBytes.byteLength)
  );
  assert.ok(decodedTiff && decodedTiff.kind === 'raster' && decodedTiff.is16Bit);
  assert.equal(decodedTiff.width, w);
  assert.equal(decodedTiff.height, h);
  for (let i = 0; i < w * h; i++) {
    assert.ok(Math.abs(decodedTiff.floatRgba[i * 4] - src[i * 4]) < 1 / 65535, `Sub-8-bit TIFF16 mismatch at pixel ${i}`);
    assert.ok(Math.abs(decodedTiff.floatRgba[i * 4 + 1] - src[i * 4 + 1]) < 1 / 65535);
    assert.ok(Math.abs(decodedTiff.floatRgba[i * 4 + 2] - src[i * 4 + 2]) < 1 / 65535);
  }
});

test('EXIF Camera Metadata Parser & 90s Quartz Date Formatter', () => {
  // Build minimal valid JPEG APP1 Exif block (Little-Endian TIFF with Make="LEICA", Model="M6", ISO=400, Date="1998:12:10 14:22:00")
  const buf = new ArrayBuffer(180);
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  b[0] = 0xFF; b[1] = 0xD8; // SOI
  b[2] = 0xFF; b[3] = 0xE1; // APP1
  dv.setUint16(4, 160, false);
  'Exif\0\0'.split('').forEach((c, i) => { b[6 + i] = c.charCodeAt(0); });
  const tBase = 12;
  b[tBase] = 0x49; b[tBase + 1] = 0x49;
  dv.setUint16(tBase + 2, 42, true);
  dv.setUint32(tBase + 4, 8, true);

  // IFD0 at tBase+8: 4 entries (Make, Model, ISO, DateTimeOriginal)
  const ifd = tBase + 8;
  dv.setUint16(ifd, 4, true);
  const writeEntry = (idx, tag, type, count, valOrOff) => {
    const p = ifd + 2 + idx * 12;
    dv.setUint16(p, tag, true);
    dv.setUint16(p + 2, type, true);
    dv.setUint32(p + 4, count, true);
    if (type === 3 && count === 1) dv.setUint16(p + 8, valOrOff, true);
    else dv.setUint32(p + 8, valOrOff, true);
  };
  const writeStr = (relOff, str) => {
    for (let i = 0; i < str.length; i++) b[tBase + relOff + i] = str.charCodeAt(i);
  };
  writeStr(70, 'LEICA\0');
  writeStr(80, 'M6 TTL\0');
  writeStr(92, '1998:12:10 14:22:00\0');
  writeEntry(0, 0x010F, 2, 6, 70);
  writeEntry(1, 0x0110, 2, 7, 80);
  writeEntry(2, 0x8827, 3, 1, 400);
  writeEntry(3, 0x9003, 2, 20, 92);

  const exif = parseExifFromBuffer(buf);
  assert.ok(exif);
  assert.equal(exif.make, 'LEICA');
  assert.equal(exif.model, 'M6 TTL');
  assert.equal(exif.iso, 400);
  assert.equal(formatExifSummary(exif), 'LEICA M6 TTL · ISO 400');
  assert.equal(formatQuartzDate(exif), "'98 12 10");

  // Fujifilm .RAF binary wrapper around the same embedded JPEG EXIF at offset 0x54 / 0x58
  const raf = new Uint8Array(1200 + buf.byteLength);
  'FUJIFILMCCD-RAW 0201'.split('').forEach((c, i) => { raf[i] = c.charCodeAt(0); });
  const rafDv = new DataView(raf.buffer);
  const jpgOff = 128;
  rafDv.setUint32(0x54, jpgOff, false);
  rafDv.setUint32(0x58, 1040, false);
  raf.set(b, jpgOff);
  const rafExif = parseExifFromBuffer(raf.buffer);
  assert.equal(rafExif?.model, 'M6 TTL');
});

test('Compressed 16-bit Deflate TIFF, JSON Sanitizer, 32^3 Lightroom RGBTable .XMP & Store Isolation', async () => {
  // 1. Compressed 16-bit Deflate+Predictor=2 TIFF round-trip + Aspect Gate Crop Float32 preservation
  const w = 12, h = 6;
  const src16 = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    src16[i * 4] = (i * 511 + 17) / 65535;
    src16[i * 4 + 1] = 0.42;
    src16[i * 4 + 2] = 0.77;
    src16[i * 4 + 3] = 1.0;
  }
  const compTiff = await encodeTiff16BitCompressed(src16, w, h);
  const decComp = await tryDecodeTiffOrDng(compTiff.buffer.slice(compTiff.byteOffset, compTiff.byteOffset + compTiff.byteLength));
  assert.ok(decComp && decComp.is16Bit && decComp.width === w && decComp.height === h);
  assert.ok(Math.abs(decComp.floatRgba[4] - src16[4]) <= 1 / 65535, 'Compressed TIFF16 precision drifted');

  const cropped = applyExportCropBuffer(src16, w, h, 1.0);
  assert.equal(cropped.width, 6);
  assert.equal(cropped.height, 6);
  assert.equal(cropped.pixels instanceof Float32Array, true);

  // 2. Prototype-pollution-safe JSON recipe parser
  const maliciousJson = '{"name":"Safe<script>alert(1)</script>","__proto__":{"polluted":true},"state":{"exposure":1.25,"unknownKey":99,"masks":[{"type":"radial","geom":[0.5,0.5,0.3,0.3],"exposure":0.5}]}}';
  const parsedJson = parseStudioJsonRecipe(maliciousJson);
  assert.equal(({}).polluted, undefined, 'Prototype pollution must be blocked');
  assert.equal(parsedJson.state.exposure, 1.25);
  assert.equal(parsedJson.state.masks.length, 1);

  // 3. Adobe Lightroom 32^3 crs:RGBTable Creative Profile .XMP encode/decode round-trip
  const N = 32;
  const lut32 = new Float32Array(N * N * N * 4);
  for (let bz = 0; bz < N; bz++) {
    for (let gy = 0; gy < N; gy++) {
      for (let rx = 0; rx < N; rx++) {
        const o = (bz * N * N + gy * N + rx) * 4;
        lut32[o] = Math.min(1, (rx / (N - 1)) * 0.94 + 0.02);
        lut32[o + 1] = gy / (N - 1);
        lut32[o + 2] = Math.min(1, (bz / (N - 1)) * 0.88 + 0.03);
        lut32[o + 3] = 1.0;
      }
    }
  }
  const xmpXml = await buildLightroomRgbTableXmp({ profileName: 'Portra Test Profile', lut32Float: lut32, dim: 32 });
  const tidMatch = xmpXml.match(/crs:RGBTable="([A-F0-9]{32})"/);
  assert.ok(tidMatch, 'XMP must embed 32-char uppercase MD5 crs:RGBTable');
  const tableAttrMatch = xmpXml.match(new RegExp(`crs:Table_${tidMatch[1]}="([^"]+)"`));
  assert.ok(tableAttrMatch, 'XMP must embed crs:Table_<ID>');
  const decodedTable = await decodeLightroomRgbTable(tableAttrMatch[1]);
  assert.equal(decodedTable.tid, tidMatch[1]);
  assert.equal(decodedTable.size, 32);
  const sampleIdx = (15 * 32 * 32 + 15 * 32 + 15) * 4;
  assert.ok(Math.abs(decodedTable.lutRgba[sampleIdx] - lut32[sampleIdx]) < 2 / 65535);

  // 4. StudioStore v4.0 fields Pure-Identity & Per-Frame Undo Isolation
  const store = new StudioStore();
  assert.equal(checkIsPureIdentity(store.state), true);
  store.patch({ wrattenFilter: 'red25' }, 'Red 25');
  assert.equal(store.getState().isPureIdentity, false);
  store.patch({ masterIntensity: 0 });
  assert.equal(store.getState().isPureIdentity, true);

  const frameA = store.exportHistoryBundle();
  store.initFreshHistory(createDefaultState(), 'Frame B');
  assert.equal(store.canUndo(), false, 'Fresh frame must isolate Undo stack');
  store.restoreHistoryBundle(frameA);
  assert.equal(store.state.wrattenFilter, 'red25');
  assert.equal(store.canUndo(), true);
});

test('.CUBE parser, .XMP parser, .ZIP archiver & v3.0 Pure-Identity Store with Masks/Lab Chemistry', () => {
  const cubeText = ['TITLE "Test Identity"', 'LUT_3D_SIZE 2', '0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'].join('\n');
  const parsedCube = parseCubeFile(cubeText);
  assert.equal(parsedCube.size, 2);

  const xmp = `<x:xmpmeta><rdf:RDF><rdf:Description crs:Exposure2012="+0.65" crs:Contrast2012="18" crs:SaturationAdjustmentRed="-12" crs:GrainAmount="25"><crs:Name><rdf:Alt><rdf:li>Editorial Warm</rdf:li></rdf:Alt></crs:Name></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const parsedXmp = parseLightroomXmp(xmp);
  assert.equal(parsedXmp.patch.exposure, 0.65);

  const zip = buildZipArchive([{ name: 'hello.txt', data: new TextEncoder().encode('AnalogLab Studio Pro 3.0') }]);
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);

  const store = new StudioStore();
  assert.equal(store.getState().isPureIdentity, true);

  store.patch({ pushPullEv: 1.0 });
  assert.equal(store.getState().isPureIdentity, false);
  store.reset();
  assert.equal(store.getState().isPureIdentity, true);

  store.addLocalMask('radial');
  // Mask with 0 adjustments is still pure identity until graded
  assert.equal(store.getState().isPureIdentity, true);
  store.updateActiveMask({ exposure: -0.75 });
  assert.equal(store.getState().isPureIdentity, false);
  store.deleteMask(0);
  assert.equal(store.getState().isPureIdentity, true);

  const def = createDefaultState();
  const curveRgba = bakeAllToneCurvesRgba(def.curvePoints);
  assert.ok(Math.abs(curveRgba[128 * 4] - 128 / 255) < 1e-5);
});

test('100% Pure Studio English & Zero Emoji Policy across index.html and ALL src/**/*.js modules', () => {
  const collectJs = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...collectJs(full));
      else if (ent.name.endsWith('.js') || ent.name.endsWith('.css')) out.push(full);
    }
    return out;
  };
  const filesToScan = [path.join(ROOT, 'index.html'), ...collectJs(path.join(ROOT, 'src'))];
  const viRegex = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

  assert.ok(filesToScan.length >= 20, `Expected >= 20 modular files scanned, got ${filesToScan.length}`);
  for (const f of filesToScan) {
    const content = fs.readFileSync(f, 'utf-8');
    const vi = content.match(viRegex) || [];
    const em = content.match(emojiRegex) || [];
    assert.equal(vi.length, 0, `Found Vietnamese diacritics in ${path.relative(ROOT, f)}: ${vi.slice(0, 5)}`);
    assert.equal(em.length, 0, `Found Unicode emoji in ${path.relative(ROOT, f)}: ${em.slice(0, 5)}`);
  }
});
