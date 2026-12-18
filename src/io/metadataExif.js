/**
 * AnalogLab Metadata, EXIF Reader, Wide-Gamut Display-P3 PNG Chunks & 90s Quartz Date Stamp
 * - Pure-JS JPEG APP1 & TIFF/DNG EXIF parser (Camera Make/Model, Lens, ISO, Aperture, Shutter, Focal, Date)
 * - PNG sRGB & Display-P3 (SMPTE EG 432-1) cHRM / gAMA chunk builder
 * - Authentic 1990s Compact Film Camera Amber LED Quartz Date Stamp renderer
 */

function readAscii(bytes, start, count) {
  let s = '';
  const end = Math.min(bytes.length, start + count);
  for (let i = start; i < end; i++) {
    if (bytes[i] === 0) break;
    if (bytes[i] >= 32 && bytes[i] <= 126) s += String.fromCharCode(bytes[i]);
  }
  return s.trim();
}

function parseTiffExifBlock(dv, bytes, tiffBase) {
  if (tiffBase + 8 > bytes.length) return null;
  const order = (bytes[tiffBase] << 8) | bytes[tiffBase + 1];
  const le = order === 0x4949;
  if (!le && order !== 0x4D4D) return null;
  if (dv.getUint16(tiffBase + 2, le) !== 42) return null;

  const ifd0Off = dv.getUint32(tiffBase + 4, le);
  const out = {};

  const readRational = (valOff, signed = false) => {
    if (valOff + 8 > bytes.length) return null;
    const num = signed ? dv.getInt32(valOff, le) : dv.getUint32(valOff, le);
    const den = signed ? dv.getInt32(valOff + 4, le) : dv.getUint32(valOff + 4, le);
    return den !== 0 ? num / den : null;
  };

  const scanIfd = (relOff) => {
    const abs = tiffBase + relOff;
    if (abs + 2 > bytes.length) return 0;
    const count = dv.getUint16(abs, le);
    if (count > 256) return 0;
    let exifSubOff = 0;

    for (let i = 0; i < count; i++) {
      const eOff = abs + 2 + i * 12;
      if (eOff + 12 > bytes.length) break;
      const tag = dv.getUint16(eOff, le);
      const type = dv.getUint16(eOff + 2, le);
      const num = dv.getUint32(eOff + 4, le);
      const typeSize = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][type] || 1;
      const totalBytes = num * typeSize;
      const valPos = totalBytes <= 4 ? (eOff + 8) : (tiffBase + dv.getUint32(eOff + 8, le));
      if (valPos < 0 || valPos >= bytes.length) continue;

      if (tag === 0x010F) out.make = readAscii(bytes, valPos, num);
      else if (tag === 0x0110) out.model = readAscii(bytes, valPos, num);
      else if (tag === 0x0112) out.orientation = type === 3 ? dv.getUint16(valPos, le) : dv.getUint32(valPos, le);
      else if (tag === 0x0132 && !out.dateTimeOriginal) out.dateTime = readAscii(bytes, valPos, num);
      else if (tag === 0x8769) exifSubOff = dv.getUint32(eOff + 8, le);
      else if (tag === 0x829A) out.exposureTime = readRational(valPos);
      else if (tag === 0x829D) out.fNumber = readRational(valPos);
      else if (tag === 0x8827) out.iso = type === 3 ? dv.getUint16(valPos, le) : dv.getUint32(valPos, le);
      else if (tag === 0x9003) out.dateTimeOriginal = readAscii(bytes, valPos, num);
      else if (tag === 0x920A) out.focalLength = readRational(valPos);
      else if (tag === 0xA434) out.lensModel = readAscii(bytes, valPos, num);
    }
    return exifSubOff;
  };

  const exifPtr = scanIfd(ifd0Off);
  if (exifPtr > 0) scanIfd(exifPtr);
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Extracts camera EXIF metadata from JPEG, TIFF, DNG, or Fujifilm .RAF binary ArrayBuffers.
 */
export function parseExifFromBuffer(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 16) return null;
  const bytes = new Uint8Array(arrayBuffer);
  const dv = new DataView(arrayBuffer);

  // 1. Direct TIFF / DNG header ('II' or 'MM')
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42) ||
      (bytes[0] === 0x4D && bytes[1] === 0x4D && bytes[3] === 42)) {
    return parseTiffExifBlock(dv, bytes, 0);
  }

  // 2. Fujifilm .RAF container ("FUJIFILMCCD-RAW ") -> embedded JPEG at 0x54 / 0x58
  if (bytes.length >= 128 && readAscii(bytes, 0, 15) === 'FUJIFILMCCD-RAW') {
    const jpgOff = dv.getUint32(0x54, false);
    const jpgLen = dv.getUint32(0x58, false);
    if (jpgOff > 0 && jpgLen > 1024 && jpgOff + jpgLen <= bytes.length) {
      return parseExifFromBuffer(arrayBuffer.slice(jpgOff, jpgOff + jpgLen));
    }
  }

  // 3. JPEG SOI (0xFFD8) -> scan APP1 (0xFFE1) "Exif\0\0"
  if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
    let pos = 2;
    while (pos + 4 < bytes.length && bytes[pos] === 0xFF) {
      const marker = bytes[pos + 1];
      if (marker === 0xDA || marker === 0xD9) break; // SOS or EOI
      const segLen = dv.getUint16(pos + 2, false);
      if (segLen < 2 || pos + 2 + segLen > bytes.length) break;
      if (marker === 0xE1 && pos + 10 < bytes.length && readAscii(bytes, pos + 4, 4) === 'Exif') {
        return parseTiffExifBlock(dv, bytes, pos + 10);
      }
      pos += 2 + segLen;
    }
  }
  return null;
}

/**
 * Extracts raw APP1 (Exif) and APP2 (ICC_PROFILE) JPEG segments for export preservation,
 * normalizing EXIF Orientation tag (0x0112) to 1 so viewers do not double-rotate already upright pixels.
 */
export function extractJpegSegments(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 16) return null;
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  const dv = new DataView(arrayBuffer);
  const segs = [];
  let pos = 2;
  while (pos + 4 < bytes.length && bytes[pos] === 0xFF && segs.length < 32) {
    const marker = bytes[pos + 1];
    if (marker === 0xDA || marker === 0xD9) break;
    const segLen = dv.getUint16(pos + 2, false);
    if (segLen < 2 || pos + 2 + segLen > bytes.length) break;
    if (marker === 0xE1 && readAscii(bytes, pos + 4, 4) === 'Exif') {
      const copy = bytes.slice(pos, pos + 2 + segLen);
      normalizeApp1Orientation(copy);
      segs.push(copy);
    } else if (marker === 0xE2 && readAscii(bytes, pos + 4, 11) === 'ICC_PROFILE') {
      segs.push(bytes.slice(pos, pos + 2 + segLen));
    }
    pos += 2 + segLen;
  }
  return segs.length > 0 ? segs : null;
}

function normalizeApp1Orientation(seg) {
  if (seg.length < 20) return;
  const tiffBase = 10;
  const le = seg[tiffBase] === 0x49 && seg[tiffBase + 1] === 0x49;
  const be = seg[tiffBase] === 0x4D && seg[tiffBase + 1] === 0x4D;
  if (!le && !be) return;
  const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  const ifdAbs = tiffBase + dv.getUint32(tiffBase + 4, le);
  if (ifdAbs + 2 > seg.length) return;
  const count = dv.getUint16(ifdAbs, le);
  for (let i = 0; i < Math.min(count, 256); i++) {
    const eOff = ifdAbs + 2 + i * 12;
    if (eOff + 12 > seg.length) break;
    if (dv.getUint16(eOff, le) === 0x0112 && dv.getUint16(eOff + 2, le) === 3) {
      dv.setUint16(eOff + 8, 1, le);
      break;
    }
  }
}

export async function injectJpegSegments(blob, segments) {
  if (!blob || !segments || segments.length === 0) return blob;
  const orig = new Uint8Array(await blob.arrayBuffer());
  if (orig.length < 4 || orig[0] !== 0xFF || orig[1] !== 0xD8) return blob;
  let extraBytes = 0;
  for (const s of segments) extraBytes += s.length;
  const out = new Uint8Array(orig.length + extraBytes);
  out[0] = 0xFF;
  out[1] = 0xD8;
  let pos = 2;
  for (const s of segments) {
    out.set(s, pos);
    pos += s.length;
  }
  out.set(orig.subarray(2), pos);
  return new Blob([out], { type: 'image/jpeg' });
}

export function formatShutterSpeed(sec) {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return null;
  if (sec >= 1) return `${Number(sec.toFixed(1))}s`;
  return `1/${Math.max(1, Math.round(1 / sec))}s`;
}

export function formatExifSummary(exif) {
  if (!exif) return '';
  const parts = [];
  const cam = [exif.make, exif.model].filter(Boolean).join(' ').replace(/\b(\w+)\s+\1\b/i, '$1').trim();
  if (cam) parts.push(cam);
  if (exif.focalLength) parts.push(`${Math.round(exif.focalLength)}mm`);
  if (exif.fNumber) parts.push(`f/${Number(exif.fNumber.toFixed(1))}`);
  const sh = formatShutterSpeed(exif.exposureTime);
  if (sh) parts.push(sh);
  if (exif.iso) parts.push(`ISO ${exif.iso}`);
  return parts.join(' · ');
}

export function formatQuartzDate(exif = null) {
  const raw = exif?.dateTimeOriginal || exif?.dateTime;
  if (raw && /^\d{4}[:\-]\d{2}[:\-]\d{2}/.test(raw)) {
    const yy = raw.slice(2, 4);
    const mm = raw.slice(5, 7);
    const dd = raw.slice(8, 10);
    return `'${yy} ${mm} ${dd}`;
  }
  const now = new Date();
  const yy = String(now.getFullYear()).slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `'${yy} ${mm} ${dd}`;
}

/**
 * Returns standard PNG chromaticity & transfer metadata chunk payloads for 'srgb' or 'display-p3'.
 * Coordinates follow PNG spec (CIE x, y multiplied by 100,000).
 */
export function getPngColorSpaceChunkPayloads(colorSpace = 'srgb') {
  const gAMA = new Uint8Array(4);
  new DataView(gAMA.buffer).setUint32(0, 45455, false); // 1 / 2.2

  const cHRM = new Uint8Array(32);
  const cdv = new DataView(cHRM.buffer);
  if (colorSpace === 'display-p3') {
    // SMPTE EG 432-1 Display-P3 D65 primaries
    const coords = [31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000];
    coords.forEach((v, i) => cdv.setUint32(i * 4, v, false));
    return [{ tag: 'gAMA', data: gAMA }, { tag: 'cHRM', data: cHRM }];
  }
  // IEC 61966-2-1 sRGB (Perceptual intent 0 + Rec.709 D65 primaries)
  const sRGB = new Uint8Array([0]);
  const coords = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
  coords.forEach((v, i) => cdv.setUint32(i * 4, v, false));
  return [{ tag: 'sRGB', data: sRGB }, { tag: 'gAMA', data: gAMA }, { tag: 'cHRM', data: cHRM }];
}

/**
 * Draws an authentic 1990s Point-and-Shoot Amber Quartz Date Stamp onto a 2D Canvas context.
 */
export function drawQuartzDateStamp(ctx, width, height, dateStr) {
  const text = dateStr || formatQuartzDate();
  const fontSize = Math.max(13, Math.round(Math.min(width, height) * 0.026));
  const marginX = Math.round(width * 0.048);
  const marginY = Math.round(height * 0.052);

  ctx.save();
  ctx.font = `700 ${fontSize}px "Courier New", ui-monospace, monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';

  // Outer red-orange film emulsion halation glow
  ctx.shadowColor = 'rgba(255, 58, 12, 0.85)';
  ctx.shadowBlur = Math.max(4, fontSize * 0.42);
  ctx.fillStyle = 'rgba(255, 118, 26, 0.92)';
  ctx.fillText(text, width - marginX, height - marginY);

  // Inner bright LED amber core
  ctx.shadowBlur = Math.max(1.5, fontSize * 0.14);
  ctx.fillStyle = '#ffb347';
  ctx.fillText(text, width - marginX, height - marginY);
  ctx.restore();
}
