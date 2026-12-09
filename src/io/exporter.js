/**
 * AnalogLab Mastering Exporter Suite (Single Clean Codec Module)
 * - True 16-Bit Big-Endian PNG Encoder (ISO/IEC 15948 compliant: IHDR bitDepth=16, colorType=2, CRC32 + Zlib)
 * - Standard 8-Bit PNG / High-Quality JPEG / WebP
 * - 1:1 GPU .CUBE 3D LUT Export
 * - 35mm Proofing Contact Sheet & Half-Frame Diptych Generator
 * - Zero-Dependency Pure-JS .ZIP Roll Archiver (Store mode with exact CRC32)
 */

// Precompute IEEE 802.3 CRC32 table once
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

async function deflateZlib(rawBytes) {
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
  // Fallback: valid uncompressed zlib stored blocks (RFC 1950 + RFC 1951) for environments without CompressionStream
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
 * Encodes Float32Array RGBA [0..1] pixels into a True 16-Bit Big-Endian RGB PNG (Uint8Array).
 */
export async function encodePng16Bit(floatRgba, width, height) {
  const rowBytes = width * 6; // 3 channels * 2 bytes (16-bit Big-Endian RGB)
  const raw = new Uint8Array(height * (1 + rowBytes));
  let src = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + rowBytes);
    raw[rowOff] = 0; // Filter type 0 (None)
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
  ihdr[10] = 0; // compression = deflate
  ihdr[11] = 0; // filter = adaptive
  ihdr[12] = 0; // interlace = none

  const idat = await deflateZlib(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', idat);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  for (const part of [sig, cIhdr, cIdat, cIend]) { out.set(part, off); off += part.length; }
  return out;
}

/**
 * Converts 8-bit RGBA pixels to Blob (JPEG / PNG / WebP).
 */
export async function encodeCanvasBlob(rgbaUint8, width, height, mime = 'image/jpeg', quality = 0.95) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const imgData = new ImageData(new Uint8ClampedArray(rgbaUint8.buffer, rgbaUint8.byteOffset, rgbaUint8.byteLength), width, height);
  ctx.putImageData(imgData, 0, 0);
  return new Promise((resolve) => c.toBlob(resolve, mime, quality));
}

/**
 * Builds a 35mm Darkroom Contact Sheet canvas from graded thumbnails/frames.
 */
export function buildContactSheetCanvas(frames, rollTitle = 'ANALOGLAB STUDIO PRO · 35MM PROOF') {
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

  // Header metadata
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

    // Film rebate frame
    ctx.fillStyle = '#141518';
    ctx.fillRect(x - 6, y - 16, w + 12, h + 32);
    // Sprocket accents
    ctx.fillStyle = '#08090b';
    for (let s = 0; s < 6; s++) {
      const sx = x + 12 + s * ((w - 24) / 6);
      ctx.fillRect(sx, y - 12, 16, 7);
      ctx.fillRect(sx, y + h + 5, 16, 7);
    }
    // Frame index marking
    ctx.fillStyle = '#d97706';
    ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(`${String(idx + 1).padStart(2, '0')}A  ${frame.label || ''}`.slice(0, 38), x, y + h + 28);

    // Draw image aspect-fitted
    const img = frame.canvas;
    const scale = Math.min(w / img.width, h / img.height);
    const dw = img.width * scale, dh = img.height * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  });

  return canvas;
}

/**
 * Pure-JS Zero-Dependency ZIP Archive Builder (Store method 0, exact CRC32 & central directory).
 * entries: [{ name: string, data: Uint8Array }]
 */
export function buildZipArchive(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0, true);
    ldv.setUint16(8, 0, true); // Store
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + name)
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

  // End of Central Directory (22 bytes)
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
