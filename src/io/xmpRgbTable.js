/**
 * AnalogLab Adobe Lightroom / Camera Raw Exact 3D LUT Creative Profile (.XMP)
 * Pure-JS implementation matching Adobe dng_rgb_table specification:
 *  - MD5 UUID & Table hash over uncompressed binary LUT table
 *  - Identity nop delta-encoded 32^3 uint16 lattice + 28-byte colorimetric footer
 *  - Zlib compression + little-endian 4-byte size prefix + Adobe Base85 encoding
 */

import { deflateZlib } from './exporter.js';

const ADOBE_B85 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#';
const ADOBE_B85_REV = new Int16Array(128).fill(-1);
for (let i = 0; i < ADOBE_B85.length; i++) ADOBE_B85_REV[ADOBE_B85.charCodeAt(i)] = i;

const MD5_K = new Uint32Array(64);
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
}

export function md5Upper(bytesInput) {
  const src = typeof bytesInput === 'string' ? new TextEncoder().encode(bytesInput) : bytesInput;
  const origLenBits = src.length * 8;
  const padLen = ((56 - ((src.length + 1) % 64)) + 64) % 64;
  const msg = new Uint8Array(src.length + 1 + padLen + 8);
  msg.set(src, 0);
  msg[src.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(msg.length - 8, origLenBits >>> 0, true);
  dv.setUint32(msg.length - 4, Math.floor(origLenBits / 4294967296) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xEFCDAB89;
  let c0 = 0x98BADCFE;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < msg.length; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | ((~B) & D); g = i; }
      else if (i < 32) { F = (D & B) | ((~D) & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | (~D)); g = (7 * i) % 16; }
      F = (F + A + MD5_K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      const s = MD5_S[i];
      B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true);
  odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true);
  odv.setUint32(12, d0, true);
  return Array.from(out).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function adobeB85Encode(bytes) {
  let out = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 4) {
    const rem = Math.min(4, n - i);
    let val = 0;
    for (let j = 0; j < rem; j++) {
      val += bytes[i + j] * (256 ** j);
    }
    for (let k = 0; k < rem + 1; k++) {
      out += ADOBE_B85[val % 85];
      val = Math.floor(val / 85);
    }
  }
  return out;
}

export function adobeB85Decode(str) {
  const clean = String(str || '').replace(/\s+/g, '');
  const out = [];
  for (let i = 0; i < clean.length; i += 5) {
    const rem = Math.min(5, clean.length - i);
    if (rem < 2) break;
    let val = 0;
    for (let k = 0; k < rem; k++) {
      const code = clean.charCodeAt(i + k);
      const digit = code < 128 ? ADOBE_B85_REV[code] : -1;
      if (digit < 0) throw new Error('Invalid Adobe Base85 character.');
      val += digit * (85 ** k);
    }
    const numBytes = rem - 1;
    for (let j = 0; j < numBytes; j++) {
      out.push((val >>> (j * 8)) & 0xFF);
    }
  }
  return new Uint8Array(out);
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isMonochromeLutRgba(lutFloat) {
  let worst = 0;
  for (let i = 0; i < lutFloat.length; i += 16) {
    const mx = Math.max(lutFloat[i], lutFloat[i + 1], lutFloat[i + 2]);
    const mn = Math.min(lutFloat[i], lutFloat[i + 1], lutFloat[i + 2]);
    if (mx - mn > worst) worst = mx - mn;
  }
  return worst < 0.02;
}

async function inflateZlibBytes(zBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable to decode RGBTable.');
  }
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(zBytes);
  w.close();
  const chunks = [];
  const r = ds.readable.getReader();
  while (true) {
    const { done, value } = await r.read();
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

/**
 * Encodes a N^3 Float32 RGBA LUT (bz slowest, gy middle, rx fastest)
 * into Adobe Camera Raw / Lightroom dng_rgb_table binary + MD5 Table ID + Base85 string.
 */
export async function encodeLightroomRgbTable(lutRgbaFloat, N = 32) {
  const nop = new Uint16Array(N);
  for (let i = 0; i < N; i++) nop[i] = Math.floor((i * 0xFFFF + (N >> 1)) / (N - 1));

  const tableLen = 16 + N * N * N * 3 * 2 + 28;
  const table = new Uint8Array(tableLen);
  const dv = new DataView(table.buffer);
  dv.setUint32(0, 1, true);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, 3, true);
  dv.setUint32(12, N, true);

  let pos = 16;
  for (let r = 0; r < N; r++) {
    for (let g = 0; g < N; g++) {
      for (let b = 0; b < N; b++) {
        const k = ((b * N + g) * N + r) * 4;
        const axes = [r, g, b];
        for (let ch = 0; ch < 3; ch++) {
          const v = Math.min(1, Math.max(0, lutRgbaFloat[k + ch] || 0));
          const actual = Math.round(v * 65535);
          const delta = (actual - nop[axes[ch]]) & 0xFFFF;
          dv.setUint16(pos, delta, true);
          pos += 2;
        }
      }
    }
  }
  dv.setUint32(pos, 0, true);       // PRIMARIES_SRGB
  dv.setUint32(pos + 4, 1, true);   // GAMMA_SRGB
  dv.setUint32(pos + 8, 0, true);   // GAMUT_CLIP
  dv.setFloat64(pos + 12, 0.0, true); // minAmount
  dv.setFloat64(pos + 20, 2.0, true); // maxAmount

  const tid = md5Upper(table);
  const z = await deflateZlib(table);
  const payload = new Uint8Array(4 + z.length);
  new DataView(payload.buffer).setUint32(0, table.length, true);
  payload.set(z, 4);
  return { tid, encoded: adobeB85Encode(payload), tableLen: table.length };
}

/**
 * Decodes an Adobe Base85 crs:Table_<ID> string back into a Float32 RGBA N^3 LUT for verification.
 */
export async function decodeLightroomRgbTable(encoded) {
  const raw = adobeB85Decode(encoded);
  const expectedSize = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
  const table = await inflateZlibBytes(raw.subarray(4));
  if (table.length !== expectedSize) {
    throw new Error(`RGBTable inflate size mismatch: expected ${expectedSize}, got ${table.length}`);
  }
  const dv = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const N = dv.getUint32(12, true);
  const nop = new Uint16Array(N);
  for (let i = 0; i < N; i++) nop[i] = Math.floor((i * 0xFFFF + (N >> 1)) / (N - 1));

  const lutRgba = new Float32Array(N * N * N * 4);
  let pos = 16;
  for (let r = 0; r < N; r++) {
    for (let g = 0; g < N; g++) {
      for (let b = 0; b < N; b++) {
        const k = ((b * N + g) * N + r) * 4;
        const axes = [r, g, b];
        for (let ch = 0; ch < 3; ch++) {
          const delta = dv.getUint16(pos, true);
          pos += 2;
          lutRgba[k + ch] = ((delta + nop[axes[ch]]) & 0xFFFF) / 65535.0;
        }
        lutRgba[k + 3] = 1.0;
      }
    }
  }
  return { size: N, lutRgba, tid: md5Upper(table) };
}

/**
 * Compiles a 32x32x32 Float32 RGBA LUT into an Adobe Lightroom / Camera Raw Look Profile (.XMP).
 */
export async function buildLightroomRgbTableXmp({
  profileName = 'AnalogLab Creative Profile',
  groupName = 'AnalogLab Studio Pro',
  lut32Float,
  dim = 32
}) {
  const { tid, encoded } = await encodeLightroomRgbTable(lut32Float, dim);
  const uuid = md5Upper(`AnalogLab4|${profileName}|${tid}`);
  const mono = isMonochromeLutRgba(lut32Float) ? 'True' : 'False';

  return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0-c000 1.000000, 0000/00/00-00:00:00">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    crs:PresetType="Look"
    crs:Cluster=""
    crs:UUID="${uuid}"
    crs:SupportsAmount="True"
    crs:SupportsColor="True"
    crs:SupportsMonochrome="${mono}"
    crs:SupportsHighDynamicRange="True"
    crs:SupportsNormalDynamicRange="True"
    crs:SupportsSceneReferred="True"
    crs:SupportsOutputReferred="True"
    crs:CameraModelRestriction=""
    crs:Copyright="AnalogLab Studio Pro 4.0"
    crs:Version="15.0"
    crs:ProcessVersion="11.0"
    crs:ConvertToGrayscale="False"
    crs:RGBTable="${tid}"
    crs:Table_${tid}="${encoded}"
    crs:HasSettings="True">
   <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(profileName)}</rdf:li></rdf:Alt></crs:Name>
   <crs:Group><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(groupName)}</rdf:li></rdf:Alt></crs:Group>
   <crs:Description><rdf:Alt><rdf:li xml:lang="x-default">AnalogLab 4.0 Exact Creative Profile</rdf:li></rdf:Alt></crs:Description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}
