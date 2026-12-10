/**
 * AnalogLab Pure-JS 16-Bit TIFF Master Encoder & 16-Bit TIFF / DNG Reader
 * - encodeTiff16Bit: Writes standard Baseline Little-Endian 16-bit Uncompressed Chunky RGB TIFF
 *   (65,536 tonal steps per channel, opens natively in Photoshop, Lightroom, Capture One, macOS Preview)
 * - tryDecodeTiffOrDng: Decodes 16-bit & 8-bit Uncompressed / Deflate / PackBits TIFFs into Float32Array
 *   and locates full-resolution embedded previews inside TIFF-based Camera RAWs (.DNG/.NEF/.ARW/.CR2)
 */

async function inflateDeflateBytes(compressed) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for Deflate TIFF.');
  }
  // TIFF compression=8 uses zlib wrapper (0x78), compression=32946 may use raw or zlib
  const format = (compressed[0] === 0x78) ? 'deflate' : 'deflate-raw';
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(compressed);
  writer.close();
  const chunks = [];
  const reader = ds.readable.getReader();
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

function decodePackBits(src, expectedLen) {
  const out = new Uint8Array(expectedLen);
  let sp = 0, dp = 0;
  while (sp < src.length && dp < expectedLen) {
    let n = src[sp++];
    if (n > 127) n -= 256;
    if (n >= 0) {
      const count = n + 1;
      for (let i = 0; i < count && sp < src.length && dp < expectedLen; i++) out[dp++] = src[sp++];
    } else if (n !== -128) {
      const count = 1 - n;
      const val = src[sp++];
      for (let i = 0; i < count && dp < expectedLen; i++) out[dp++] = val;
    }
  }
  return out;
}

/**
 * Encodes Float32Array RGBA [0..1] pixels into a True 16-Bit Little-Endian Uncompressed RGB .TIFF!
 */
export function encodeTiff16Bit(floatRgba, width, height, software = 'AnalogLab Studio Pro 3.0') {
  const pixelBytes = width * height * 6; // 3 x uint16
  const swStr = `${software}\0`;
  const swPadded = swStr.length + (swStr.length % 2);

  // Layout:
  // [0..7]     8-byte TIFF Header ('II', 42, IFD offset = 8)
  // [8..169]   IFD: 2-byte count (13 tags) + 13 * 12 bytes (156) + 4-byte nextIFD(0) = 162 bytes -> ends at 170
  // [170..175] BitsPerSample [16, 16, 16] (6 bytes)
  // [176..183] XResolution 300/1 (8 bytes)
  // [184..191] YResolution 300/1 (8 bytes)
  // [192..192+swPadded] Software ASCII
  // [pixelStart..] 16-bit RGB chunky strip data
  const numTags = 13;
  const ifdSize = 2 + numTags * 12 + 4;
  const bpsOff = 8 + ifdSize;
  const xResOff = bpsOff + 6;
  const yResOff = xResOff + 8;
  const swOff = yResOff + 8;
  const pixelOff = swOff + swPadded;

  const buf = new ArrayBuffer(pixelOff + pixelBytes);
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);

  // Header: Little-Endian 'II', magic 42, first IFD at byte 8
  bytes[0] = 0x49; bytes[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  dv.setUint16(8, numTags, true);
  let tPos = 10;
  const writeTag = (tag, type, count, valOrOff) => {
    dv.setUint16(tPos, tag, true);
    dv.setUint16(tPos + 2, type, true);
    dv.setUint32(tPos + 4, count, true);
    if (type === 3 && count === 1) {
      dv.setUint16(tPos + 8, valOrOff, true);
      dv.setUint16(tPos + 10, 0, true);
    } else {
      dv.setUint32(tPos + 8, valOrOff, true);
    }
    tPos += 12;
  };

  // Tags MUST be sorted in ascending numerical order per TIFF 6.0 spec!
  writeTag(256, 4, 1, width);               // ImageWidth
  writeTag(257, 4, 1, height);              // ImageLength
  writeTag(258, 3, 3, bpsOff);              // BitsPerSample -> [16, 16, 16]
  writeTag(259, 3, 1, 1);                   // Compression = 1 (None)
  writeTag(262, 3, 1, 2);                   // PhotometricInterpretation = 2 (RGB)
  writeTag(273, 4, 1, pixelOff);            // StripOffsets
  writeTag(277, 3, 1, 3);                   // SamplesPerPixel = 3
  writeTag(278, 4, 1, height);              // RowsPerStrip = height
  writeTag(279, 4, 1, pixelBytes);          // StripByteCounts
  writeTag(282, 5, 1, xResOff);             // XResolution
  writeTag(283, 5, 1, yResOff);             // YResolution
  writeTag(284, 3, 1, 1);                   // PlanarConfiguration = 1 (Chunky)
  writeTag(305, 2, swStr.length, swOff);    // Software
  dv.setUint32(tPos, 0, true);              // Next IFD = 0

  // Extra values
  dv.setUint16(bpsOff, 16, true);
  dv.setUint16(bpsOff + 2, 16, true);
  dv.setUint16(bpsOff + 4, 16, true);
  dv.setUint32(xResOff, 300, true); dv.setUint32(xResOff + 4, 1, true);
  dv.setUint32(yResOff, 300, true); dv.setUint32(yResOff + 4, 1, true);
  for (let i = 0; i < swStr.length; i++) bytes[swOff + i] = swStr.charCodeAt(i);

  // 16-bit RGB pixel payload
  let p = pixelOff;
  const totalPx = width * height;
  for (let i = 0; i < totalPx; i++) {
    const o = i * 4;
    const r16 = Math.round(Math.min(1, Math.max(0, floatRgba[o])) * 65535);
    const g16 = Math.round(Math.min(1, Math.max(0, floatRgba[o + 1])) * 65535);
    const b16 = Math.round(Math.min(1, Math.max(0, floatRgba[o + 2])) * 65535);
    dv.setUint16(p, r16, true);
    dv.setUint16(p + 2, g16, true);
    dv.setUint16(p + 4, b16, true);
    p += 6;
  }

  return bytes;
}

/**
 * Parses a TIFF / DNG ArrayBuffer and decodes either:
 *  - Full 16-bit/8-bit RGB or Grayscale raster into Float32Array [0..1], OR
 *  - Largest embedded JPEG preview inside a DNG/NEF/ARW/CR2 RAW container.
 */
export async function tryDecodeTiffOrDng(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 16) return null;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  const be = bytes[0] === 0x4D && bytes[1] === 0x4D;
  if (!le && !be) return null;

  const dv = new DataView(arrayBuffer);
  if (dv.getUint16(2, le) !== 42) return null;

  const ifds = [];
  const visited = new Set();
  const readValArray = (type, count, valOff) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      if (type === 3) out.push(dv.getUint16(valOff + i * 2, le));
      else if (type === 4) out.push(dv.getUint32(valOff + i * 4, le));
      else out.push(bytes[valOff + i]);
    }
    return out;
  };

  const collectIfd = (off) => {
    if (!off || off + 2 > bytes.length || visited.has(off)) return;
    visited.add(off);
    const count = dv.getUint16(off, le);
    if (count > 512) return;
    const info = {
      width: 0, height: 0, bps: [8], compression: 1, photometric: 2,
      samplesPerPixel: 1, rowsPerStrip: 0, stripOffsets: [], stripByteCounts: [],
      planar: 1, predictor: 1, jpegOffset: 0, jpegLength: 0, subIfds: []
    };

    for (let i = 0; i < count; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > bytes.length) break;
      const tag = dv.getUint16(e, le);
      const type = dv.getUint16(e + 2, le);
      const num = dv.getUint32(e + 4, le);
      const tSize = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][type] || 1;
      const total = num * tSize;
      const vPos = total <= 4 ? (e + 8) : dv.getUint32(e + 8, le);
      if (vPos < 0 || vPos + Math.min(total, 4) > bytes.length) continue;
      const firstInt = () => (type === 3 ? dv.getUint16(vPos, le) : dv.getUint32(vPos, le));

      if (tag === 256) info.width = firstInt();
      else if (tag === 257) info.height = firstInt();
      else if (tag === 258) info.bps = readValArray(type, num, vPos);
      else if (tag === 259) info.compression = firstInt();
      else if (tag === 262) info.photometric = firstInt();
      else if (tag === 273) info.stripOffsets = readValArray(type, num, vPos);
      else if (tag === 277) info.samplesPerPixel = firstInt();
      else if (tag === 278) info.rowsPerStrip = firstInt();
      else if (tag === 279) info.stripByteCounts = readValArray(type, num, vPos);
      else if (tag === 284) info.planar = firstInt();
      else if (tag === 317) info.predictor = firstInt();
      else if (tag === 330) info.subIfds = readValArray(type, num, vPos);
      else if (tag === 513) info.jpegOffset = firstInt();
      else if (tag === 514) info.jpegLength = firstInt();
    }
    ifds.push(info);
    for (const sub of info.subIfds) collectIfd(sub);
    const nextPos = off + 2 + count * 12;
    if (nextPos + 4 <= bytes.length) {
      const nextIfd = dv.getUint32(nextPos, le);
      if (nextIfd) collectIfd(nextIfd);
    }
  };

  collectIfd(dv.getUint32(4, le));

  // 1. Prefer highest-resolution decodable RGB/Grayscale/LinearRaw raster IFD (Uncompressed/Deflate/PackBits)
  const rasterCandidates = ifds.filter((d) =>
    d.width > 0 && d.height > 0 && d.planar === 1 &&
    [1, 8, 32946, 32773].includes(d.compression) &&
    [1, 2, 34892].includes(d.photometric) &&
    (d.bps[0] === 16 || d.bps[0] === 8) &&
    d.stripOffsets.length > 0
  ).sort((a, b) => (b.width * b.height) - (a.width * a.height));

  if (rasterCandidates.length > 0) {
    const img = rasterCandidates[0];
    const bitDepth = img.bps[0];
    const spp = img.samplesPerPixel || (img.photometric === 2 ? 3 : 1);
    const bytesPerSample = bitDepth >> 3;
    const rowBytes = img.width * spp * bytesPerSample;
    const rps = img.rowsPerStrip || img.height;
    const rawRaster = new Uint8Array(img.height * rowBytes);

    let dstRow = 0;
    for (let s = 0; s < img.stripOffsets.length && dstRow < img.height; s++) {
      const sOff = img.stripOffsets[s];
      const sLen = img.stripByteCounts[s] || (rawRaster.length - dstRow * rowBytes);
      const rowsInStrip = Math.min(rps, img.height - dstRow);
      const expectedBytes = rowsInStrip * rowBytes;
      const slice = bytes.subarray(sOff, Math.min(bytes.length, sOff + sLen));

      let stripData;
      if (img.compression === 1) stripData = slice;
      else if (img.compression === 32773) stripData = decodePackBits(slice, expectedBytes);
      else stripData = await inflateDeflateBytes(slice);

      // Undo TIFF Horizontal Differencing Predictor (Predictor === 2)
      if (img.predictor === 2) {
        const copy = new Uint8Array(stripData);
        const stride = spp * bytesPerSample;
        for (let r = 0; r < rowsInStrip; r++) {
          const rBase = r * rowBytes;
          if (bitDepth === 8) {
            for (let x = stride; x < rowBytes; x++) copy[rBase + x] = (copy[rBase + x] + copy[rBase + x - stride]) & 0xFF;
          } else {
            const rView = new DataView(copy.buffer, copy.byteOffset + rBase, rowBytes);
            for (let x = spp; x < img.width * spp; x++) {
              const prev = rView.getUint16((x - spp) * 2, le);
              const cur = rView.getUint16(x * 2, le);
              rView.setUint16(x * 2, (prev + cur) & 0xFFFF, le);
            }
          }
        }
        stripData = copy;
      }

      rawRaster.set(stripData.subarray(0, Math.min(stripData.length, expectedBytes)), dstRow * rowBytes);
      dstRow += rowsInStrip;
    }

    const floatRgba = new Float32Array(img.width * img.height * 4);
    const rdv = new DataView(rawRaster.buffer, rawRaster.byteOffset, rawRaster.byteLength);
    const inv = bitDepth === 16 ? (1 / 65535) : (1 / 255);
    const readSample = bitDepth === 16
      ? (byteIdx) => rdv.getUint16(byteIdx, le) * inv
      : (byteIdx) => rawRaster[byteIdx] * inv;

    const totalPx = img.width * img.height;
    const pxStride = spp * bytesPerSample;
    for (let i = 0; i < totalPx; i++) {
      const sb = i * pxStride;
      const o = i * 4;
      if (spp >= 3) {
        floatRgba[o] = readSample(sb);
        floatRgba[o + 1] = readSample(sb + bytesPerSample);
        floatRgba[o + 2] = readSample(sb + bytesPerSample * 2);
        floatRgba[o + 3] = spp >= 4 ? readSample(sb + bytesPerSample * 3) : 1.0;
      } else {
        const g = readSample(sb);
        floatRgba[o] = g; floatRgba[o + 1] = g; floatRgba[o + 2] = g; floatRgba[o + 3] = 1.0;
      }
    }

    return {
      kind: 'raster',
      is16Bit: bitDepth === 16,
      isLinear: img.photometric === 34892,
      width: img.width,
      height: img.height,
      floatRgba
    };
  }

  // 2. Check for embedded full-res JPEG preview inside DNG / NEF / ARW / CR2 RAW container
  let bestJpeg = null;
  for (const d of ifds) {
    if (d.jpegOffset > 0 && d.jpegLength > 1024 && d.jpegOffset + d.jpegLength <= bytes.length) {
      if (bytes[d.jpegOffset] === 0xFF && bytes[d.jpegOffset + 1] === 0xD8) {
        if (!bestJpeg || d.jpegLength > bestJpeg.length) {
          bestJpeg = bytes.subarray(d.jpegOffset, d.jpegOffset + d.jpegLength);
        }
      }
    } else if ((d.compression === 6 || d.compression === 7) && d.stripOffsets.length === 1) {
      const off = d.stripOffsets[0], len = d.stripByteCounts[0] || 0;
      if (len > 1024 && off + len <= bytes.length && bytes[off] === 0xFF && bytes[off + 1] === 0xD8) {
        if (!bestJpeg || len > bestJpeg.length) bestJpeg = bytes.subarray(off, off + len);
      }
    }
  }
  if (bestJpeg) {
    return { kind: 'embedded_jpeg', jpegBytes: bestJpeg };
  }

  return null;
}
