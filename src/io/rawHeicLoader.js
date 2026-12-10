/**
 * AnalogLab Camera RAW (.DNG, .RAF, .ARW, .NEF, .CR2, .ORF) & HEIC/HEIF Loader
 * - Decodes uncompressed/Deflate 16-bit Linear DNGs directly into 16-bit Float32Array
 * - Extracts full-resolution camera-embedded preview JPEGs from compressed RAW containers
 *   (including Fujifilm .RAF "FUJIFILMCCD-RAW" binary header & TIFF-based Sony/Nikon/Canon RAWs)
 * - Decodes HEIC/HEIF via browser ImageDecoder / createImageBitmap when supported by host OS
 */

import { tryDecodeTiffOrDng } from './tiff16Codec.js';

const RAW_EXTENSIONS = ['.dng', '.raf', '.arw', '.nef', '.cr2', '.orf', '.rw2', '.pef'];

export function isCameraRawFilename(name = '') {
  const lower = name.toLowerCase();
  return RAW_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function isTiffanyFilename(name = '') {
  const lower = name.toLowerCase();
  return lower.endsWith('.tif') || lower.endsWith('.tiff');
}

/**
 * Extracts embedded JPEG byte slice from Fujifilm .RAF ("FUJIFILMCCD-RAW ") files.
 * Offset 0x54 (big-endian uint32) stores JPEG byte offset; 0x58 stores JPEG byte length.
 */
function tryExtractFujiRafJpeg(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 128) return null;
  let magic = '';
  for (let i = 0; i < 15; i++) magic += String.fromCharCode(bytes[i]);
  if (magic !== 'FUJIFILMCCD-RAW') return null;

  const dv = new DataView(arrayBuffer);
  const jpgOff = dv.getUint32(0x54, false);
  const jpgLen = dv.getUint32(0x58, false);
  if (jpgOff > 0 && jpgLen > 1024 && jpgOff + jpgLen <= bytes.length) {
    if (bytes[jpgOff] === 0xFF && bytes[jpgOff + 1] === 0xD8) {
      return bytes.subarray(jpgOff, jpgOff + jpgLen);
    }
  }
  return null;
}

/**
 * Builds thumbnail URL + 256px RGBA8 sample buffer from a Float32Array [0..1] image.
 */
export function buildPreviewFromFloatRgba(floatRgba, width, height, isLinear = false) {
  let thumbUrl = '';
  let sampleRgba = null;
  let sampleW = width;
  let sampleH = height;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    const scale = Math.min(1, 256 / Math.max(width, height));
    c.width = Math.max(2, Math.round(width * scale));
    c.height = Math.max(2, Math.round(height * scale));
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(c.width, c.height);
    const linToSrgbByte = (v) => {
      const cl = Math.min(1, Math.max(0, v));
      const s = isLinear
        ? (cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055)
        : cl;
      return Math.round(s * 255);
    };
    for (let ty = 0; ty < c.height; ty++) {
      const sy = Math.min(height - 1, Math.floor(ty / scale));
      for (let tx = 0; tx < c.width; tx++) {
        const sx = Math.min(width - 1, Math.floor(tx / scale));
        const so = (sy * width + sx) * 4;
        const to = (ty * c.width + tx) * 4;
        img.data[to] = linToSrgbByte(floatRgba[so]);
        img.data[to + 1] = linToSrgbByte(floatRgba[so + 1]);
        img.data[to + 2] = linToSrgbByte(floatRgba[so + 2]);
        img.data[to + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    thumbUrl = c.toDataURL('image/jpeg', 0.82);
    sampleRgba = img.data;
    sampleW = c.width;
    sampleH = c.height;
  }
  return { thumbUrl, sampleRgba, sampleW, sampleH };
}

/**
 * Decodes TIFF (.tif/.tiff) or Camera RAW (.dng/.raf/.arw/.nef/.cr2) ArrayBuffer.
 */
export async function decodeTiffOrRawBuffer(arrayBuffer, fileName) {
  const lower = (fileName || '').toLowerCase();

  // 1. Fujifilm .RAF container
  if (lower.endsWith('.raf')) {
    const rafJpg = tryExtractFujiRafJpeg(arrayBuffer);
    if (rafJpg) return { kind: 'jpeg_blob', blob: new Blob([rafJpg], { type: 'image/jpeg' }) };
  }

  // 2. TIFF / DNG / Sony ARW / Nikon NEF / Canon CR2
  const decoded = await tryDecodeTiffOrDng(arrayBuffer);
  if (!decoded) return null;

  if (decoded.kind === 'raster') {
    const prev = buildPreviewFromFloatRgba(decoded.floatRgba, decoded.width, decoded.height, decoded.isLinear);
    return {
      kind: 'float_raster',
      is16Bit: decoded.is16Bit,
      isLinear: decoded.isLinear,
      floatRgba: decoded.floatRgba,
      width: decoded.width,
      height: decoded.height,
      ...prev
    };
  }

  if (decoded.kind === 'embedded_jpeg') {
    return {
      kind: 'jpeg_blob',
      blob: new Blob([decoded.jpegBytes], { type: 'image/jpeg' })
    };
  }
  return null;
}

/**
 * Attempts WebCodecs ImageDecoder or createImageBitmap for HEIC/HEIF files.
 */
export async function tryDecodeHeicToCanvas(file) {
  if (typeof ImageDecoder !== 'undefined') {
    try {
      const supported = await ImageDecoder.isTypeSupported('image/heic');
      if (supported) {
        const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: 'image/heic' });
        const { image } = await dec.decode();
        const c = document.createElement('canvas');
        c.width = image.displayWidth;
        c.height = image.displayHeight;
        c.getContext('2d').drawImage(image, 0, 0);
        image.close();
        return c;
      }
    } catch (_) {}
  }
  if (typeof createImageBitmap !== 'undefined') {
    try {
      const bmp = await createImageBitmap(file);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      return c;
    } catch (_) {}
  }
  return null;
}
