/**
 * AnalogLab Mastering Exporter Suite (v3.0 Reference Mastering)
 * - True 16-Bit Big-Endian PNG Encoder with sRGB / Display-P3 chromaticity chunks
 * - True 16-Bit Uncompressed Chunky RGB .TIFF Master Encoder
 * - Standard 8-Bit PNG / High-Quality JPEG / WebP (+ optional 90s Quartz Date Stamp)
 * - 1:1 GPU .CUBE 3D LUT (33^3 & 65^3) + HaldCLUT Level 8 (512x512 PNG)
 * - 35mm Proofing Contact Sheet & Authentic 35mm Half-Frame Diptych Builder
 * - Zero-Dependency Pure-JS .ZIP Roll Archiver
 */

import { getPngColorSpaceChunkPayloads, drawQuartzDateStamp } from './metadataExif.js';
import { encodeTiff16Bit } from './tiff16Codec.js';

export { encodeTiff16Bit };

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export async function deflateZlib(rawBytes) {
  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    writer.write(rawBytes);
    writer.close();
    const chunks = [];
    const reader = cs.readable.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }
  const maxBlock = 65535;
  const numBlocks = Math.max(1, Math.ceil(rawBytes.length / maxBlock));
  const out = new Uint8Array(2 + rawBytes.length + numBlocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let s1 = 1, s2 = 0;
  for (let i = 0; i < rawBytes.length; i++) {
    s1 = (s1 + rawBytes[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  let src = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = Math.min(maxBlock, rawBytes.length - src);
    const isFinal = (b === numBlocks - 1) ? 1 : 0;
    out[pos++] = isFinal;
    out[pos++] = len & 0xFF;
    out[pos++] = (len >>> 8) & 0xFF;
    const nlen = (~len) & 0xFFFF;
    out[pos++] = nlen & 0xFF;
    out[pos++] = (nlen >>> 8) & 0xFF;
    out.set(rawBytes.subarray(src, src + len), pos);
    pos += len;
    src += len;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  out[pos++] = (adler >>> 24) & 0xFF;
  out[pos++] = (adler >>> 16) & 0xFF;
  out[pos++] = (adler >>> 8) & 0xFF;
  out[pos++] = adler & 0xFF;
  return out;
}

function makePngChunk(tagStr, dataBytes) {
  const len = dataBytes.length;
  const buf = new Uint8Array(12 + len);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) buf[4 + i] = tagStr.charCodeAt(i);
  buf.set(dataBytes, 8);
  const crcVal = crc32(buf.subarray(4, 8 + len));
  dv.setUint32(8 + len, crcVal, false);
  return buf;
}

/**
 * Encodes Float32Array RGBA [0..1] pixels into a True 16-Bit Big-Endian RGB PNG (Uint8Array)
 * with embedded sRGB or Display-P3 PNG color-space chunks!
 */
export async function encodePng16Bit(floatRgba, width, height, colorSpace = 'srgb') {
  const rowBytes = width * 6;
  const raw = new Uint8Array(height * (1 + rowBytes));
  let src = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + rowBytes);
    raw[rowOff] = 0;
    let dst = rowOff + 1;
    for (let x = 0; x < width; x++) {
      const r16 = Math.round(Math.min(1, Math.max(0, floatRgba[src])) * 65535);
      const g16 = Math.round(Math.min(1, Math.max(0, floatRgba[src + 1])) * 65535);
      const b16 = Math.round(Math.min(1, Math.max(0, floatRgba[src + 2])) * 65535);
      src += 4;
      raw[dst++] = (r16 >>> 8) & 0xFF; raw[dst++] = r16 & 0xFF;
      raw[dst++] = (g16 >>> 8) & 0xFF; raw[dst++] = g16 & 0xFF;
      raw[dst++] = (b16 >>> 8) & 0xFF; raw[dst++] = b16 & 0xFF;
    }
  }

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 16; // bitDepth = 16
  ihdr[9] = 2;  // colorType = 2 (Truecolor RGB)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const csChunks = getPngColorSpaceChunkPayloads(colorSpace).map((c) => makePngChunk(c.tag, c.data));
  const idat = await deflateZlib(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', idat);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const parts = [sig, cIhdr, ...csChunks, cIdat, cIend];
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) { out.set(part, off); off += part.length; }
  return out;
}

/**
 * Converts Linear/Encoded Float32 RGBA [0..1] pixels to 8-bit Uint8ClampedArray with
 * Triangular Probability Density Function (TPDF) dithering to prevent 8-bit sky/shadow banding!
 */
export function quantizeFloatToUint8Tpdf(floatRgba, width, height) {
  const out = new Uint8ClampedArray(width * height * 4);
  let seed = 0x9E3779B9;
  const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const n = width * height * 4;
  for (let i = 0; i < n; i += 4) {
    const d1 = (rnd() + rnd() - 1.0) / 255.0;
    const d2 = (rnd() + rnd() - 1.0) / 255.0;
    const d3 = (rnd() + rnd() - 1.0) / 255.0;
    out[i]     = Math.round(Math.min(1, Math.max(0, floatRgba[i]     + d1)) * 255);
    out[i + 1] = Math.round(Math.min(1, Math.max(0, floatRgba[i + 1] + d2)) * 255);
    out[i + 2] = Math.round(Math.min(1, Math.max(0, floatRgba[i + 2] + d3)) * 255);
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Center-crops Float32Array or Uint8Array RGBA buffers to exact gateAspect (matching presentPass.glsl.js).
 */
export function applyExportCropBuffer(pixels, width, height, gateAspect = 0) {
  if (!gateAspect || gateAspect <= 0.01) {
    return { pixels, width, height };
  }
  const imgAspect = width / Math.max(1, height);
  let cropW = width;
  let cropH = height;
  if (imgAspect > gateAspect) {
    cropW = Math.max(2, Math.round(height * gateAspect));
  } else {
    cropH = Math.max(2, Math.round(width / gateAspect));
  }
  if (cropW >= width && cropH >= height) return { pixels, width, height };

  const x0 = Math.floor((width - cropW) / 2);
  const y0 = Math.floor((height - cropH) / 2);
  const out = pixels instanceof Float32Array
    ? new Float32Array(cropW * cropH * 4)
    : new Uint8Array(cropW * cropH * 4);
  const srcRow = width * 4;
  const dstRow = cropW * 4;
  for (let y = 0; y < cropH; y++) {
    const off = (y0 + y) * srcRow + x0 * 4;
    out.set(pixels.subarray(off, off + dstRow), y * dstRow);
  }
  return { pixels: out, width: cropW, height: cropH };
}

function getBorderGeometry(innerW, innerH, borderStyle) {
  if (!borderStyle || borderStyle <= 0) return null;
  let mx = 0.045, my = 0.045, bottomExtra = 0.0, bgRgb = [0.04, 0.04, 0.045];
  if (borderStyle === 1) { mx = 0.042; my = 0.115; bgRgb = [0.032, 0.029, 0.027]; }
  else if (borderStyle === 2) { mx = 0.016; my = 0.016; bgRgb = [0.02, 0.02, 0.022]; }
  else if (borderStyle === 3) { mx = 0.052; my = 0.052; bgRgb = [0.024, 0.024, 0.026]; }
  else if (borderStyle === 4) { mx = 0.062; my = 0.062; bottomExtra = 0.145; bgRgb = [0.955, 0.948, 0.930]; }

  const outW = Math.max(innerW + 8, Math.round(innerW / Math.max(0.2, 1 - 2 * mx)));
  const outH = Math.max(innerH + 8, Math.round(innerH / Math.max(0.2, 1 - 2 * my - bottomExtra)));
  const padX = Math.round((outW - innerW) / 2);
  const padTop = Math.round(outH * my);
  return { outW, outH, padX, padTop, innerW, innerH, mx, my, bgRgb, borderStyle };
}

function renderBorderOverlayCanvas(geom, stockTitle = 'ANALOGLAB FILM', frameNum = '24A') {
  const { outW, outH, padX, padTop, innerW, innerH, bgRgb, borderStyle, my } = geom;
  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d');
  ctx.fillStyle = `rgb(${Math.round(bgRgb[0] * 255)}, ${Math.round(bgRgb[1] * 255)}, ${Math.round(bgRgb[2] * 255)})`;
  ctx.fillRect(0, 0, outW, outH);

  // Inner transparent hole where exact 16-bit/8-bit pixels will sit cleanly
  ctx.clearRect(padX, padTop, innerW, innerH);

  if (borderStyle === 1) {
    // 35mm Sprocket Perforations + Dynamic Stock Edge Markings
    ctx.fillStyle = '#181a1f';
    const holeH = Math.max(10, Math.round(outH * my * 0.44));
    const bandTopY = Math.max(4, Math.round(outH * my * 0.24));
    const bandBotY = outH - bandTopY - holeH;
    const cellW = outW / 8;
    const holeW = cellW * 0.50;
    const radius = Math.max(2, Math.round(holeH * 0.16));
    for (let s = 0; s < 8; s++) {
      const hx = s * cellW + cellW * 0.25;
      ctx.beginPath();
      ctx.roundRect(hx, bandTopY, holeW, holeH, radius);
      ctx.roundRect(hx, bandBotY, holeW, holeH, radius);
      ctx.fill();
    }
    const fSize = Math.max(11, Math.round(outH * my * 0.22));
    ctx.fillStyle = 'rgba(232, 146, 38, 0.88)';
    ctx.font = `700 ${fSize}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textBaseline = 'middle';
    const edgeTextY = padTop - Math.max(8, Math.round(outH * my * 0.14));
    ctx.fillText(String(stockTitle || 'ANALOGLAB 400').toUpperCase().slice(0, 32), padX + 4, edgeTextY);
    const botTextY = padTop + innerH + Math.max(10, Math.round(outH * my * 0.16));
    ctx.fillText(`${frameNum}  ->`, padX + innerW * 0.46, botTextY);
  } else if (borderStyle === 3) {
    // 120 Hasselblad V-Notch along left gate edge
    ctx.fillStyle = `rgb(${Math.round(bgRgb[0] * 255)}, ${Math.round(bgRgb[1] * 255)}, ${Math.round(bgRgb[2] * 255)})`;
    const ny = padTop + innerH * 0.5;
    const nw = Math.max(4, Math.round(innerW * 0.012));
    const nh = Math.max(8, Math.round(innerH * 0.022));
    ctx.beginPath();
    ctx.moveTo(padX - 1, ny - nh);
    ctx.lineTo(padX + nw, ny);
    ctx.lineTo(padX - 1, ny + nh);
    ctx.closePath();
    ctx.fill();
  }
  return c;
}

/**
 * Composites 16-bit or 8-bit Film Rebate Borders directly around cropped pixels WITHOUT quantizing interior 16-bit RGB!
 */
export function composeBorderOnExportBuffer(pixels, width, height, borderStyle = 0, stockTitle = '', frameLabel = '24A') {
  const geom = getBorderGeometry(width, height, borderStyle);
  if (!geom || typeof document === 'undefined') {
    return { pixels, width, height };
  }
  const { outW, outH, padX, padTop } = geom;
  const overlay = renderBorderOverlayCanvas(geom, stockTitle, frameLabel);
  const ovData = overlay.getContext('2d').getImageData(0, 0, outW, outH).data;

  const isFloat = pixels instanceof Float32Array;
  const out = isFloat ? new Float32Array(outW * outH * 4) : new Uint8Array(outW * outH * 4);
  const inv255 = 1.0 / 255.0;

  // Fill background overlay first
  if (isFloat) {
    for (let i = 0; i < outW * outH * 4; i += 4) {
      out[i] = ovData[i] * inv255;
      out[i + 1] = ovData[i + 1] * inv255;
      out[i + 2] = ovData[i + 2] * inv255;
      out[i + 3] = 1.0;
    }
  } else {
    out.set(ovData);
  }

  // Copy exact interior rendered pixels, blending only border alpha (e.g. Hasselblad V-notch)
  for (let y = 0; y < height; y++) {
    const oy = padTop + y;
    const srcBase = y * width * 4;
    const dstBase = (oy * outW + padX) * 4;
    for (let x = 0; x < width; x++) {
      const s = srcBase + x * 4;
      const d = dstBase + x * 4;
      const oa = ovData[d + 3] * inv255;
      if (oa <= 0.002) {
        out[d] = pixels[s];
        out[d + 1] = pixels[s + 1];
        out[d + 2] = pixels[s + 2];
        out[d + 3] = isFloat ? 1.0 : 255;
      } else if (isFloat) {
        out[d] = pixels[s] * (1 - oa) + ovData[d] * inv255 * oa;
        out[d + 1] = pixels[s + 1] * (1 - oa) + ovData[d + 1] * inv255 * oa;
        out[d + 2] = pixels[s + 2] * (1 - oa) + ovData[d + 2] * inv255 * oa;
        out[d + 3] = 1.0;
      } else {
        out[d] = Math.round(pixels[s] * (1 - oa) + ovData[d] * oa);
        out[d + 1] = Math.round(pixels[s + 1] * (1 - oa) + ovData[d + 1] * oa);
        out[d + 2] = Math.round(pixels[s + 2] * (1 - oa) + ovData[d + 2] * oa);
        out[d + 3] = 255;
      }
    }
  }
  return { pixels: out, width: outW, height: outH };
}

/**
 * Converts 8-bit RGBA pixels to Blob (JPEG / PNG / WebP) with optional 90s Quartz Date Stamp.
 */
export async function encodeCanvasBlob(rgbaUint8, width, height, mime = 'image/jpeg', quality = 0.95, dateStampText = null) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const imgData = new ImageData(new Uint8ClampedArray(rgbaUint8.buffer, rgbaUint8.byteOffset, rgbaUint8.byteLength), width, height);
  ctx.putImageData(imgData, 0, 0);
  if (dateStampText) {
    drawQuartzDateStamp(ctx, width, height, dateStampText);
  }
  return new Promise((resolve) => c.toBlob(resolve, mime, quality));
}

export function buildContactSheetCanvas(frames, rollTitle = 'ANALOGLAB STUDIO PRO 3.0 · 35MM PROOF') {
  const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(frames.length))));
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const cellW = 460;
  const cellH = 340;
  const pad = 42;
  const headerH = 72;

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW + pad * 2;
  canvas.height = rows * cellH + pad * 2 + headerH;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#e5e7eb';
  ctx.font = '600 18px ui-monospace, SFMono-Regular, monospace';
  ctx.fillText(rollTitle.toUpperCase(), pad, 44);
  ctx.fillStyle = '#9ca3af';
  ctx.font = '12px ui-monospace, SFMono-Regular, monospace';
  ctx.fillText(`${frames.length} FRAMES · ${new Date().toISOString().slice(0, 10)}`, canvas.width - pad - 220, 44);

  frames.forEach((frame, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * cellW + 12;
    const y = headerH + pad / 2 + row * cellH + 12;
    const w = cellW - 24;
    const h = cellH - 50;

    ctx.fillStyle = '#141518';
    ctx.fillRect(x - 6, y - 16, w + 12, h + 32);
    ctx.fillStyle = '#08090b';
    for (let s = 0; s < 6; s++) {
      const sx = x + 12 + s * ((w - 24) / 6);
      ctx.fillRect(sx, y - 12, 16, 7);
      ctx.fillRect(sx, y + h + 5, 16, 7);
    }
    ctx.fillStyle = '#d97706';
    ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(`${String(idx + 1).padStart(2, '0')}A  ${frame.label || ''}`.slice(0, 38), x, y + h + 28);

    const img = frame.canvas;
    const scale = Math.min(w / img.width, h / img.height);
    const dw = img.width * scale, dh = img.height * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  });

  return canvas;
}

/**
 * Builds an authentic 35mm Half-Frame Diptych (2 x 18x24mm vertical gates side-by-side inside a 36x24mm rebate).
 */
export function buildHalfFrameDiptychCanvas(canvasA, canvasB, stockTitle = 'KODAK SAFETY FILM 5063') {
  const outW = 2400;
  const outH = 1680;
  const borderTop = 140;
  const borderSide = 96;
  const centerBar = 54;
  const gateW = Math.floor((outW - borderSide * 2 - centerBar) / 2);
  const gateH = outH - borderTop * 2;

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d');

  // Authentic matte black 35mm film base rebate
  ctx.fillStyle = '#0a0a0c';
  ctx.fillRect(0, 0, outW, outH);

  // 8 KS-1870 35mm sprocket perforations top & bottom
  ctx.fillStyle = '#18191d';
  const spW = 104, spH = 68;
  for (let i = 0; i < 8; i++) {
    const sx = borderSide + 36 + i * ((outW - borderSide * 2 - 72 - spW) / 7);
    ctx.beginPath();
    ctx.roundRect(sx, 32, spW, spH, 12);
    ctx.roundRect(sx, outH - 32 - spH, spW, spH, 12);
    ctx.fill();
  }

  // Draw cover-fitted Half-Frame Left (14) & Right (14A)
  const drawCover = (src, gx, gy, gw, gh) => {
    if (!src) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(gx, gy, gw, gh);
    ctx.clip();
    const scale = Math.max(gw / src.width, gh / src.height);
    const dw = src.width * scale, dh = src.height * scale;
    ctx.drawImage(src, gx + (gw - dw) / 2, gy + (gh - dh) / 2, dw, dh);
    ctx.restore();
  };

  drawCover(canvasA, borderSide, borderTop, gateW, gateH);
  drawCover(canvasB || canvasA, borderSide + gateW + centerBar, borderTop, gateW, gateH);

  // Amber edge markings
  ctx.fillStyle = 'rgba(232, 146, 38, 0.86)';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, monospace';
  ctx.fillText(stockTitle.toUpperCase(), borderSide + 8, 122);
  ctx.fillText('14', borderSide + gateW * 0.48, outH - 108);
  ctx.fillText('14A', borderSide + gateW + centerBar + gateW * 0.46, outH - 108);

  return c;
}

export function buildZipArchive(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0, true);
    ldv.setUint16(8, 0, true);
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(20 - 2, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + data.length;
  }

  let cdSize = 0;
  for (const c of centralParts) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const zip = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { zip.set(p, pos); pos += p.length; }
  for (const p of centralParts) { zip.set(p, pos); pos += p.length; }
  zip.set(eocd, pos);
  return zip;
}

export function triggerDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
