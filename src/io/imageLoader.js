/**
 * AnalogLab Multi-Format Pro Image Loader (v3.0)
 * Supports:
 *  - True 16-bit Big-Endian PNG binary decoder (preserves 65,536 tonal levels into RGBA16F!)
 *  - True 16-bit & 8-bit TIFF (.tif/.tiff) & Linear DNG decoder (Uncompressed / Deflate / PackBits)
 *  - Camera RAW embedded preview extractor (.DNG, .RAF, .ARW, .NEF, .CR2, .ORF, .RW2)
 *  - EXIF Camera/Lens/Exposure/Date metadata extraction
 *  - Standard JPEG, PNG 8-bit, WebP, AVIF, and native/WebCodecs HEIC/HEIF
 */

import { parseExifFromBuffer, extractJpegSegments } from './metadataExif.js';
import { isCameraRawFilename, isTiffanyFilename, decodeTiffOrRawBuffer, tryDecodeHeicToCanvas } from './rawHeicLoader.js';

const MAX_FILE_BYTES = 262_144_000; // 250 MB safety bound
const MAX_IMAGE_DIM = 16384;

async function inflateZlib(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for 16-bit PNG decoding.');
  }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  writer.write(compressedBytes);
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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Inspects a binary ArrayBuffer: if it is a 16-bit PNG (RGB, RGBA, or Gray, non-interlaced),
 * decodes all 16-bit channels into Float32Array [0..1] without 8-bit canvas quantization!
 */
export async function tryDecodePng16Bit(arrayBuffer, opts = {}) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 33) return null;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return null;

  const dv = new DataView(arrayBuffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idatChunks = [];

  while (offset + 8 <= bytes.length) {
    const len = dv.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const dataStart = offset + 8;
    if (type === 'IHDR') {
      width = dv.getUint32(dataStart, false);
      height = dv.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
      if (bitDepth !== 16 || interlace !== 0 || (colorType !== 2 && colorType !== 6 && colorType !== 0)) {
        return null;
      }
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataStart + len + 4;
  }

  if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    throw new Error(`Image dimensions (${width}x${height}) exceed 16,384px safety limit.`);
  }
  if (!width || !height || idatChunks.length === 0) return null;

  let totalIdat = 0;
  for (const c of idatChunks) totalIdat += c.length;
  const combined = new Uint8Array(totalIdat);
  let pos = 0;
  for (const c of idatChunks) { combined.set(c, pos); pos += c.length; }

  const raw = await inflateZlib(combined);
  const channels = colorType === 6 ? 4 : (colorType === 2 ? 3 : 1);
  const bpp = channels * 2;
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[dstRow - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[dstRow - stride + x - bpp] : 0;
      let outB;
      if (filter === 0) outB = val;
      else if (filter === 1) outB = (val + a) & 0xFF;
      else if (filter === 2) outB = (val + b) & 0xFF;
      else if (filter === 3) outB = (val + ((a + b) >> 1)) & 0xFF;
      else outB = (val + paethPredictor(a, b, c)) & 0xFF;
      recon[dstRow + x] = outB;
    }
  }

  const floatRgba = new Float32Array(width * height * 4);
  const inv16 = 1.0 / 65535.0;
  let si = 0;
  let di = 0;
  for (let i = 0; i < width * height; i++) {
    if (channels === 3) {
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = 1.0;
    } else if (channels === 4) {
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
    } else {
      const g = ((recon[si] << 8) | recon[si + 1]) * inv16; si += 2;
      floatRgba[di++] = g; floatRgba[di++] = g; floatRgba[di++] = g; floatRgba[di++] = 1.0;
    }
  }

  let thumbUrl = '';
  let sampleRgba = null;
  let sampleW = width;
  let sampleH = height;
  if (!opts.skipPreview && typeof document !== 'undefined') {
    const thumbCanvas = document.createElement('canvas');
    const scale = Math.min(1, 256 / Math.max(width, height));
    thumbCanvas.width = Math.max(1, Math.round(width * scale));
    thumbCanvas.height = Math.max(1, Math.round(height * scale));
    const tctx = thumbCanvas.getContext('2d');
    const tImg = tctx.createImageData(thumbCanvas.width, thumbCanvas.height);
    for (let ty = 0; ty < thumbCanvas.height; ty++) {
      const sy = Math.min(height - 1, Math.floor(ty / scale));
      for (let tx = 0; tx < thumbCanvas.width; tx++) {
        const sx = Math.min(width - 1, Math.floor(tx / scale));
        const so = (sy * width + sx) * 4;
        const to = (ty * thumbCanvas.width + tx) * 4;
        tImg.data[to] = Math.round(floatRgba[so] * 255);
        tImg.data[to + 1] = Math.round(floatRgba[so + 1] * 255);
        tImg.data[to + 2] = Math.round(floatRgba[so + 2] * 255);
        tImg.data[to + 3] = 255;
      }
    }
    tctx.putImageData(tImg, 0, 0);
    thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.82);
    sampleRgba = tImg.data;
    sampleW = thumbCanvas.width;
    sampleH = thumbCanvas.height;
  }

  return {
    is16Bit: true,
    isLinear: false,
    floatRgba,
    width,
    height,
    thumbUrl,
    sampleRgba,
    sampleW,
    sampleH
  };
}

export function extractSampleRgba(imgEl, maxDim = 256) {
  const w0 = imgEl.naturalWidth || imgEl.width;
  const h0 = imgEl.naturalHeight || imgEl.height;
  const scale = Math.min(1, maxDim / Math.max(w0, h0));
  const w = Math.max(2, Math.round(w0 * scale));
  const h = Math.max(2, Math.round(h0 * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(imgEl, 0, 0, w, h);
  return {
    rgba: ctx.getImageData(0, 0, w, h).data,
    width: w,
    height: h,
    thumbUrl: c.toDataURL('image/jpeg', 0.80)
  };
}

async function decodeBlobViaBrowserImage(blobOrFile, labelName, exif = null) {
  const objUrl = URL.createObjectURL(blobOrFile);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Unable to decode image file "${labelName}".`));
      el.src = objUrl;
    });
    const sampled = extractSampleRgba(img, 256);
    return {
      name: labelName,
      exif,
      is16Bit: false,
      isLinear: false,
      element: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      thumbUrl: sampled.thumbUrl,
      sampleRgba: sampled.rgba,
      sampleW: sampled.width,
      sampleH: sampled.height
    };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export async function loadImageFile(file) {
  const name = file.name || 'Untitled';
  if (typeof file.size === 'number' && file.size > MAX_FILE_BYTES) {
    throw new Error(`File "${name}" exceeds 250 MB limit.`);
  }
  const lower = name.toLowerCase();
  const buf = await file.arrayBuffer();
  const exif = parseExifFromBuffer(buf);
  const jpegSegments = extractJpegSegments(buf);

  // 1. Intercept True 16-bit PNG before 8-bit browser canvas quantization
  if (lower.endsWith('.png') || file.type === 'image/png') {
    try {
      const png16 = await tryDecodePng16Bit(buf);
      if (png16) return { name, exif, jpegSegments, file, ...png16 };
    } catch (_) {}
  }

  // 2. Intercept 16-bit/8-bit TIFF & Camera RAW (.DNG, .RAF, .ARW, .NEF, .CR2, .ORF, .RW2)
  if (isTiffanyFilename(lower) || isCameraRawFilename(lower)) {
    try {
      const rawRes = await decodeTiffOrRawBuffer(buf, name);
      if (rawRes?.kind === 'float_raster') {
        return { name, exif, jpegSegments, file, ...rawRes };
      }
      if (rawRes?.kind === 'jpeg_blob') {
        const res = await decodeBlobViaBrowserImage(rawRes.blob, name, exif);
        return { ...res, jpegSegments, file };
      }
    } catch (_) {}
  }

  // 3. HEIC / HEIF WebCodecs or native browser path
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) {
    const heicCanvas = await tryDecodeHeicToCanvas(file);
    if (heicCanvas) {
      const sampled = extractSampleRgba(heicCanvas, 256);
      return {
        name,
        exif,
        jpegSegments,
        file,
        is16Bit: false,
        isLinear: false,
        element: heicCanvas,
        width: heicCanvas.width,
        height: heicCanvas.height,
        thumbUrl: sampled.thumbUrl,
        sampleRgba: sampled.rgba,
        sampleW: sampled.width,
        sampleH: sampled.height
      };
    }
  }

  // 4. Standard browser decode (JPEG, 8-bit PNG, WebP, AVIF, Safari HEIC/TIFF)
  const decoded = await decodeBlobViaBrowserImage(file, name, exif);
  return { ...decoded, jpegSegments, file };
}

/**
 * SourceVault LRU-2 Native Buffer Eviction:
 * Keeps bulky Float32Array 16-bit/RAW rasters resident only for active & most recent frame
 * while preserving `frame.file` so evicted frames transparently re-decode when re-selected/exported.
 */
export function enforceSourceVaultLru(frames, keepIndices, maxResident = 2) {
  let residentCount = 0;
  for (let i = 0; i < frames.length; i++) {
    if (frames[i]?.floatRgba) residentCount++;
  }
  if (residentCount <= maxResident) return;
  const keepSet = new Set(keepIndices);
  for (let i = 0; i < frames.length && residentCount > maxResident; i++) {
    const f = frames[i];
    if (f && f.floatRgba && f.file && !keepSet.has(i)) {
      f.floatRgba = null;
      residentCount--;
    }
  }
}

export async function ensureFrameSourceLoaded(frame) {
  if (!frame || frame.element || frame.floatRgba) return frame;
  if (!frame.file) return frame;
  const reloaded = await loadImageFile(frame.file);
  frame.floatRgba = reloaded.floatRgba || null;
  frame.element = reloaded.element || null;
  frame.width = reloaded.width || frame.width;
  frame.height = reloaded.height || frame.height;
  frame.is16Bit = reloaded.is16Bit;
  frame.isLinear = reloaded.isLinear;
  return frame;
}
