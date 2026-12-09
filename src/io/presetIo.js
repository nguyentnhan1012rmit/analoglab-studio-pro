/**
 * AnalogLab Preset & LUT Importers (.CUBE 3D LUT, Lightroom .XMP, Studio JSON)
 */

/**
 * Parses an Adobe/DaVinci Resolve .CUBE 3D LUT text file into a Float32Array RGBA volume.
 */
export function parseCubeFile(text) {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let title = 'Custom .CUBE LUT';
  const triples = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/i);
      if (m) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      size = parseInt(line.split(/\s+/)[1], 10);
      continue;
    }
    if (/^[A-Za-z_]/.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]), g = parseFloat(parts[1]), b = parseFloat(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        triples.push(r, g, b);
      }
    }
  }

  if (size < 2 || size > 65) {
    throw new Error(`Unsupported or missing LUT_3D_SIZE (${size}). Expected 17..65.`);
  }
  const expected = size * size * size * 3;
  if (triples.length < expected) {
    throw new Error(`Incomplete .CUBE LUT: found ${triples.length / 3} entries, expected ${size ** 3}.`);
  }

  const floatRgba = new Float32Array(size * size * size * 4);
  for (let i = 0, j = 0; i < expected; i += 3, j += 4) {
    floatRgba[j] = Math.min(1, Math.max(0, triples[i]));
    floatRgba[j + 1] = Math.min(1, Math.max(0, triples[i + 1]));
    floatRgba[j + 2] = Math.min(1, Math.max(0, triples[i + 2]));
    floatRgba[j + 3] = 1.0;
  }
  return { title, size, floatRgba };
}

/**
 * Parses an Adobe Lightroom / Camera Raw .XMP preset into AnalogLab studio state fields.
 */
export function parseLightroomXmp(xmlText) {
  const numAttr = (name) => {
    const m = xmlText.match(new RegExp(`crs:${name}="([^"]+)"`, 'i'))
      || xmlText.match(new RegExp(`<crs:${name}>([^<]+)</crs:${name}>`, 'i'));
    if (!m) return null;
    const v = parseFloat(m[1]);
    return Number.isFinite(v) ? v : null;
  };

  const nameMatch = xmlText.match(/<rdf:li[^>]*>([^<]+)<\/rdf:li>/i);
  const name = nameMatch ? nameMatch[1].trim() : 'Imported XMP Preset';

  const patch = {};
  const exp = numAttr('Exposure2012');
  if (exp !== null) patch.exposure = Math.max(-3, Math.min(3, exp));
  const cont = numAttr('Contrast2012');
  if (cont !== null) patch.contrast = Math.max(-100, Math.min(100, cont));
  const hi = numAttr('Highlights2012');
  if (hi !== null) patch.highlights = Math.max(-100, Math.min(100, hi));
  const sh = numAttr('Shadows2012');
  if (sh !== null) patch.shadows = Math.max(-100, Math.min(100, sh));
  const wh = numAttr('Whites2012');
  if (wh !== null) patch.whites = Math.max(-100, Math.min(100, wh));
  const bl = numAttr('Blacks2012');
  if (bl !== null) patch.blacks = Math.max(-100, Math.min(100, bl));
  const vib = numAttr('Vibrance');
  if (vib !== null) patch.vibrance = Math.max(-100, Math.min(100, vib));
  const sat = numAttr('Saturation');
  if (sat !== null) patch.saturation = Math.max(-100, Math.min(100, sat));
  const temp = numAttr('IncrementalTemperature');
  if (temp !== null) patch.temp = Math.max(-100, Math.min(100, temp));
  const tint = numAttr('IncrementalTint');
  if (tint !== null) patch.tint = Math.max(-100, Math.min(100, tint));
  const grainAmt = numAttr('GrainAmount');
  if (grainAmt !== null && grainAmt > 0) {
    patch.grainEnabled = true;
    patch.grainAmt = Math.min(100, grainAmt);
    const gs = numAttr('GrainSize');
    if (gs !== null) patch.grainSize = Math.min(100, gs);
    const gr = numAttr('GrainFrequency');
    if (gr !== null) patch.grainRough = Math.min(100, gr);
  }

  // 8-Band HSL mapping
  const bands = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
  const hslHue = [0, 0, 0, 0, 0, 0, 0, 0];
  const hslSat = [0, 0, 0, 0, 0, 0, 0, 0];
  const hslLum = [0, 0, 0, 0, 0, 0, 0, 0];
  let anyHsl = false;
  bands.forEach((b, i) => {
    const h = numAttr(`HueAdjustment${b}`);
    const s = numAttr(`SaturationAdjustment${b}`);
    const l = numAttr(`LuminanceAdjustment${b}`);
    if (h) { hslHue[i] = Math.max(-1, Math.min(1, h / 100)); anyHsl = true; }
    if (s) { hslSat[i] = Math.max(-1, Math.min(1, s / 100)); anyHsl = true; }
    if (l) { hslLum[i] = Math.max(-1, Math.min(1, l / 100)); anyHsl = true; }
  });
  if (anyHsl) {
    patch.hslEnabled = true;
    patch.hslHue = hslHue;
    patch.hslSat = hslSat;
    patch.hslLum = hslLum;
  }

  return { name, patch };
}
