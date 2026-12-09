/**
 * AnalogLab Color Science Core — Perceptual Reference Image Color Transfer ("Ref Match")
 * Strictly conforms to AGENTS.md Law 1 & Law 3:
 *  - sRGB -> Linear RGB -> OKLab perceptual color space (FORBIDS RGB mean/std or RGB hist eq)
 *  - 3x3 Monge-Kantorovich Linear Optimal Transport in OKLab (L, a, b)
 *  - 24-Direction Sliced Optimal Transport (SWD) non-linear distribution refinement
 *  - K-Means (K=6) Dominant Palette Weighting with smooth RBF interpolation
 *  - 3-Zone Luminance Anchoring (Shadows / Midtones / Highlights) via Fritsch-Carlson Hermite
 *  - Human Skin-Tone Hue/Chroma Manifold Guard & Analytic Björn Ottosson sRGB Gamut Compression
 *  - Exact ISO/CIE 11664-6 CIEDE2000 (DeltaE00) validation
 */
function initAnalogRefMatcher(root) {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Exact IEC 61966-2-1 sRGB <-> Linear RGB <-> OKLab / OKLCh & CIELAB
  // ---------------------------------------------------------------------------
  const SRGB8_TO_LIN = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const u = i / 255.0;
    SRGB8_TO_LIN[i] = u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
  }

  function srgbToLinear(u) {
    if (u <= 0.0) return 0.0;
    return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
  }

  function linearToSrgb(x) {
    if (x <= 0.0) return 0.0;
    if (x >= 1.0) return 1.0;
    return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1.0 / 2.4) - 0.055;
  }

  function linearSrgbToOklab(r, g, b, out, off) {
    const rr = r > 0 ? r : 0;
    const gg = g > 0 ? g : 0;
    const bb = b > 0 ? b : 0;
    const l = Math.cbrt(0.4122214708 * rr + 0.5363325363 * gg + 0.0514459929 * bb);
    const m = Math.cbrt(0.2119034982 * rr + 0.6806995451 * gg + 0.1073969566 * bb);
    const s = Math.cbrt(0.0883024619 * rr + 0.2817188376 * gg + 0.6299787005 * bb);
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const ob = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    if (out) {
      const k = off || 0;
      out[k] = L; out[k + 1] = a; out[k + 2] = ob;
      return out;
    }
    return [L, a, ob];
  }

  function oklabToLinearSrgb(L, a, b, out, off) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
    if (out) {
      const k = off || 0;
      out[k] = r; out[k + 1] = g; out[k + 2] = bl;
      return out;
    }
    return [r, g, bl];
  }

  // Constant-hue, constant-lightness perceptual gamut compression in OKLab -> Linear sRGB [0,1]^3
  const _tmpRgb = new Float32Array(3);
  function gamutCompressOklabToLinearSrgb(L, a, b, out, off) {
    const k = off || 0;
    if (L <= 0.0001) {
      if (out) { out[k] = 0; out[k + 1] = 0; out[k + 2] = 0; return out; }
      return [0, 0, 0];
    }
    if (L >= 0.9999) {
      if (out) { out[k] = 1; out[k + 1] = 1; out[k + 2] = 1; return out; }
      return [1, 1, 1];
    }
    const Lc = L < 0 ? 0 : (L > 1 ? 1 : L);
    const C = Math.hypot(a, b);
    if (C < 1e-6) {
      oklabToLinearSrgb(Lc, 0, 0, _tmpRgb, 0);
      const r0 = Math.min(1, Math.max(0, _tmpRgb[0]));
      const g0 = Math.min(1, Math.max(0, _tmpRgb[1]));
      const b0 = Math.min(1, Math.max(0, _tmpRgb[2]));
      if (out) { out[k] = r0; out[k + 1] = g0; out[k + 2] = b0; return out; }
      return [r0, g0, b0];
    }

    const ua = a / C, ub = b / C;
    // Find exact gamut boundary chroma Cmax(Lc, hue) via 10-step bisection on [0, 0.40]
    let lo = 0.0, hi = Math.max(C * 1.15, 0.36);
    for (let it = 0; it < 10; it++) {
      const mid = 0.5 * (lo + hi);
      oklabToLinearSrgb(Lc, mid * ua, mid * ub, _tmpRgb, 0);
      if (_tmpRgb[0] >= -1e-6 && _tmpRgb[1] >= -1e-6 && _tmpRgb[2] >= -1e-6 &&
          _tmpRgb[0] <= 1.000001 && _tmpRgb[1] <= 1.000001 && _tmpRgb[2] <= 1.000001) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const cMax = Math.max(1e-5, lo);
    const knee = 0.88 * cMax;
    let cOut = C;
    if (C > knee) {
      const span = Math.max(1e-5, cMax - knee);
      cOut = knee + span * (1.0 - Math.exp(-(C - knee) / span));
    }
    oklabToLinearSrgb(Lc, cOut * ua, cOut * ub, _tmpRgb, 0);
    const r = Math.min(1, Math.max(0, _tmpRgb[0]));
    const g = Math.min(1, Math.max(0, _tmpRgb[1]));
    const bl = Math.min(1, Math.max(0, _tmpRgb[2]));
    if (out) { out[k] = r; out[k + 1] = g; out[k + 2] = bl; return out; }
    return [r, g, bl];
  }

  // ---------------------------------------------------------------------------
  // 2. ISO/CIE 11664-6 CIEDE2000 (DeltaE00) Exact Colorimetric Distance
  // ---------------------------------------------------------------------------
  function srgb01ToCieLabD65(r, g, b) {
    const rl = srgbToLinear(r), gl = srgbToLinear(g), bl = srgbToLinear(b);
    // sRGB D65 -> XYZ D65 (normalized Y_n = 1.0)
    const X = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
    const Y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl);
    const Z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
    const eps = 216.0 / 24389.0, kappa = 24389.0 / 27.0;
    const fx = X > eps ? Math.cbrt(X) : (kappa * X + 16.0) / 116.0;
    const fy = Y > eps ? Math.cbrt(Y) : (kappa * Y + 16.0) / 116.0;
    const fz = Z > eps ? Math.cbrt(Z) : (kappa * Z + 16.0) / 116.0;
    return [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)];
  }

  function ciede2000FromLab(L1, a1, b1, L2, a2, b2) {
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const Cbar = 0.5 * (C1 + C2);
    const Cbar7 = Math.pow(Cbar, 7);
    const G = 0.5 * (1.0 - Math.sqrt(Cbar7 / (Cbar7 + 6103515625.0))); // 25^7
    const a1p = (1.0 + G) * a1, a2p = (1.0 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);

    const RAD2DEG = 180.0 / Math.PI, DEG2RAD = Math.PI / 180.0;
    let h1p = (C1p < 1e-7) ? 0.0 : Math.atan2(b1, a1p) * RAD2DEG;
    if (h1p < 0.0) h1p += 360.0;
    let h2p = (C2p < 1e-7) ? 0.0 : Math.atan2(b2, a2p) * RAD2DEG;
    if (h2p < 0.0) h2p += 360.0;

    const dLp = L2 - L1;
    const dCp = C2p - C1p;
    let dhp = 0.0;
    if (C1p * C2p >= 1e-10) {
      const diff = h2p - h1p;
      if (Math.abs(diff) <= 180.0) dhp = diff;
      else if (diff > 180.0) dhp = diff - 360.0;
      else dhp = diff + 360.0;
    }
    const dHp = 2.0 * Math.sqrt(C1p * C2p) * Math.sin(0.5 * dhp * DEG2RAD);

    const Lbarp = 0.5 * (L1 + L2);
    const Cbarp = 0.5 * (C1p + C2p);
    let hbarp = h1p + h2p;
    if (C1p * C2p >= 1e-10) {
      if (Math.abs(h1p - h2p) <= 180.0) hbarp = 0.5 * (h1p + h2p);
      else if (h1p + h2p < 360.0) hbarp = 0.5 * (h1p + h2p + 360.0);
      else hbarp = 0.5 * (h1p + h2p - 360.0);
    }

    const T = 1.0
      - 0.17 * Math.cos((hbarp - 30.0) * DEG2RAD)
      + 0.24 * Math.cos((2.0 * hbarp) * DEG2RAD)
      + 0.32 * Math.cos((3.0 * hbarp + 6.0) * DEG2RAD)
      - 0.20 * Math.cos((4.0 * hbarp - 63.0) * DEG2RAD);

    const dTheta = 30.0 * Math.exp(-Math.pow((hbarp - 275.0) / 25.0, 2));
    const Cbarp7 = Math.pow(Cbarp, 7);
    const RC = 2.0 * Math.sqrt(Cbarp7 / (Cbarp7 + 6103515625.0));
    const Lm50_2 = (Lbarp - 50.0) * (Lbarp - 50.0);
    const SL = 1.0 + (0.015 * Lm50_2) / Math.sqrt(20.0 + Lm50_2);
    const SC = 1.0 + 0.045 * Cbarp;
    const SH = 1.0 + 0.015 * Cbarp * T;
    const RT = -Math.sin(2.0 * dTheta * DEG2RAD) * RC;

    const lTerm = dLp / SL, cTerm = dCp / SC, hTerm = dHp / SH;
    return Math.sqrt(Math.max(0.0, lTerm * lTerm + cTerm * cTerm + hTerm * hTerm + RT * cTerm * hTerm));
  }

  function deltaE2000Srgb8(rgb1, rgb2) {
    const lab1 = srgb01ToCieLabD65(rgb1[0] / 255.0, rgb1[1] / 255.0, rgb1[2] / 255.0);
    const lab2 = srgb01ToCieLabD65(rgb2[0] / 255.0, rgb2[1] / 255.0, rgb2[2] / 255.0);
    return ciede2000FromLab(lab1[0], lab1[1], lab1[2], lab2[0], lab2[1], lab2[2]);
  }

  function deltaE2000Srgb01(r1, g1, b1, r2, g2, b2) {
    const lab1 = srgb01ToCieLabD65(r1, g1, b1);
    const lab2 = srgb01ToCieLabD65(r2, g2, b2);
    return ciede2000FromLab(lab1[0], lab1[1], lab1[2], lab2[0], lab2[1], lab2[2]);
  }

  // Standard X-Rite ColorChecker 24 sRGB D65 Reference Patches + Portrait Skin Set
  const COLORCHECKER_24_SRGB = [
    [115, 82, 68],   [194, 150, 130], [98, 122, 157],  [87, 108, 67],
    [133, 128, 177], [103, 189, 170], [214, 126, 44],  [80, 91, 166],
    [193, 90, 99],   [94, 60, 108],   [157, 188, 64],  [224, 163, 46],
    [56, 61, 150],   [70, 148, 73],   [175, 54, 60],   [231, 199, 31],
    [187, 86, 149],  [8, 133, 161],   [243, 243, 242], [200, 200, 200],
    [160, 160, 160], [122, 122, 121], [85, 85, 85],    [52, 52, 52]
  ];

  // ---------------------------------------------------------------------------
  // 3. Symmetric 3x3 Matrix Algebra & Monge-Kantorovich Optimal Transport
  // ---------------------------------------------------------------------------
  function mat3Mul(A, B) {
    const C = new Float64Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
      }
    }
    return C;
  }

  // Jacobi symmetric 3x3 eigendecomposition: S = V * diag(d) * V^T
  function symEigen3x3(S) {
    const A = Float64Array.from(S);
    const V = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    for (let sweep = 0; sweep < 16; sweep++) {
      // Find largest off-diagonal
      let p = 0, q = 1;
      let maxOff = Math.abs(A[1]);
      if (Math.abs(A[2]) > maxOff) { maxOff = Math.abs(A[2]); p = 0; q = 2; }
      if (Math.abs(A[5]) > maxOff) { maxOff = Math.abs(A[5]); p = 1; q = 2; }
      if (maxOff < 1e-14) break;

      const app = A[p * 3 + p], aqq = A[q * 3 + q], apq = A[p * 3 + q];
      const tau = (aqq - app) / (2.0 * apq);
      const t = tau >= 0 ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau)) : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
      const c = 1.0 / Math.sqrt(1.0 + t * t);
      const s = t * c;

      A[p * 3 + p] = app - t * apq;
      A[q * 3 + q] = aqq + t * apq;
      A[p * 3 + q] = 0.0;
      A[q * 3 + p] = 0.0;

      const r = 3 - p - q;
      const arp = A[r * 3 + p], arq = A[r * 3 + q];
      A[r * 3 + p] = A[p * 3 + r] = c * arp - s * arq;
      A[r * 3 + q] = A[q * 3 + r] = s * arp + c * arq;

      for (let i = 0; i < 3; i++) {
        const vip = V[i * 3 + p], viq = V[i * 3 + q];
        V[i * 3 + p] = c * vip - s * viq;
        V[i * 3 + q] = s * vip + c * viq;
      }
    }
    return { values: [A[0], A[4], A[8]], vectors: V };
  }

  function symFunc3x3(S, fn) {
    const { values, vectors: V } = symEigen3x3(S);
    const d0 = fn(values[0]), d1 = fn(values[1]), d2 = fn(values[2]);
    const out = new Float64Array(9);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        out[i * 3 + j] = V[i * 3] * d0 * V[j * 3]
                       + V[i * 3 + 1] * d1 * V[j * 3 + 1]
                       + V[i * 3 + 2] * d2 * V[j * 3 + 2];
      }
    }
    return out;
  }

  function computeMongeKantorovich3x3(covSrc, covRef) {
    const eps = 2.5e-5;
    const Cs = Float64Array.from(covSrc);
    const Cr = Float64Array.from(covRef);
    Cs[0] += eps; Cs[4] += eps; Cs[8] += eps;
    Cr[0] += eps; Cr[4] += eps; Cr[8] += eps;

    const CsHalf = symFunc3x3(Cs, v => Math.sqrt(Math.max(eps, v)));
    const CsInvHalf = symFunc3x3(Cs, v => 1.0 / Math.sqrt(Math.max(eps, v)));
    const inner = mat3Mul(mat3Mul(CsHalf, Cr), CsHalf);
    const innerHalf = symFunc3x3(inner, v => Math.sqrt(Math.max(1e-10, v)));
    const Traw = mat3Mul(mat3Mul(CsInvHalf, innerHalf), CsInvHalf);

    // Symmetric PSD eigenvalue safeguard: prevent extreme noise amplification on low-variance scenes
    return symFunc3x3(Traw, v => Math.min(2.35, Math.max(0.35, v)));
  }

  // ---------------------------------------------------------------------------
  // 4. Stratified OKLab Point Cloud Extraction (from RGBA Uint8 or Float32)
  // ---------------------------------------------------------------------------
  function extractOklabCloud(rgba, width, height, maxSamples) {
    const targetN = maxSamples || 4096;
    const isFloat = (rgba instanceof Float32Array);
    // Crop outer 3% frame margin so white/black scan borders don't skew quantiles
    const x0 = Math.floor(width * 0.03), x1 = Math.max(x0 + 1, Math.ceil(width * 0.97));
    const y0 = Math.floor(height * 0.03), y1 = Math.max(y0 + 1, Math.ceil(height * 0.97));
    const wSpan = x1 - x0, hSpan = y1 - y0;
    const step = Math.max(1, Math.floor(Math.sqrt((wSpan * hSpan) / targetN)));

    const nx = Math.max(1, Math.ceil(wSpan / step));
    const ny = Math.max(1, Math.ceil(hSpan / step));
    const cloud = new Float32Array(nx * ny * 3);
    let n = 0;

    let mL = 0, ma = 0, mb = 0;
    const zSum = { shad: [0, 0, 0, 0], mid: [0, 0, 0, 0], hi: [0, 0, 0, 0], skin: [0, 0, 0, 0] };

    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const idx = (y * width + x) * 4;
        if (idx + 2 >= rgba.length) continue;
        let rl, gl, bl;
        if (isFloat) {
          rl = srgbToLinear(rgba[idx]);
          gl = srgbToLinear(rgba[idx + 1]);
          bl = srgbToLinear(rgba[idx + 2]);
        } else {
          rl = SRGB8_TO_LIN[rgba[idx] & 255];
          gl = SRGB8_TO_LIN[rgba[idx + 1] & 255];
          bl = SRGB8_TO_LIN[rgba[idx + 2] & 255];
        }
        const o = n * 3;
        linearSrgbToOklab(rl, gl, bl, cloud, o);
        const L = cloud[o], a = cloud[o + 1], b = cloud[o + 2];
        mL += L; ma += a; mb += b;
        n++;

        if (L < 0.35) { zSum.shad[0] += L; zSum.shad[1] += a; zSum.shad[2] += b; zSum.shad[3]++; }
        else if (L < 0.70) { zSum.mid[0] += L; zSum.mid[1] += a; zSum.mid[2] += b; zSum.mid[3]++; }
        else { zSum.hi[0] += L; zSum.hi[1] += a; zSum.hi[2] += b; zSum.hi[3]++; }

        const C = Math.hypot(a, b);
        const hDeg = Math.atan2(b, a) * (180.0 / Math.PI);
        if (L > 0.24 && L < 0.88 && C > 0.015 && C < 0.16 && hDeg >= 20.0 && hDeg <= 72.0) {
          zSum.skin[0] += L; zSum.skin[1] += a; zSum.skin[2] += b; zSum.skin[3]++;
        }
      }
    }

    const pts = cloud.subarray(0, n * 3);
    const invN = 1.0 / Math.max(1, n);
    const mean = new Float64Array([mL * invN, ma * invN, mb * invN]);
    const cov = new Float64Array(9);
    const lVals = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const d0 = pts[o] - mean[0], d1 = pts[o + 1] - mean[1], d2 = pts[o + 2] - mean[2];
      lVals[i] = pts[o];
      cov[0] += d0 * d0; cov[1] += d0 * d1; cov[2] += d0 * d2;
      cov[4] += d1 * d1; cov[5] += d1 * d2;
      cov[8] += d2 * d2;
    }
    cov[3] = cov[1]; cov[6] = cov[2]; cov[7] = cov[5];
    for (let k = 0; k < 9; k++) cov[k] *= invN;

    const lSorted = Float32Array.from(lVals).sort();
    const qAt = (p) => n > 0 ? lSorted[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))] : p;
    const quantiles = [qAt(0.02), qAt(0.15), qAt(0.35), qAt(0.50), qAt(0.70), qAt(0.85), qAt(0.98)];

    const zones = {};
    for (const k of ['shad', 'mid', 'hi', 'skin']) {
      const s = zSum[k];
      zones[k] = s[3] > 0 ? [s[0] / s[3], s[1] / s[3], s[2] / s[3], s[3]] : [0, 0, 0, 0];
    }

    return { points: pts, count: n, mean, cov, quantiles, zones };
  }

  // ---------------------------------------------------------------------------
  // 5. K-Means++ Dominant Palette Clustering in OKLab (K = 6)
  // ---------------------------------------------------------------------------
  function computeDominantPaletteKMeans(points, count, K) {
    const kClusters = Math.min(K || 6, Math.max(1, count));
    const centroids = new Float32Array(kClusters * 3);
    const weights = new Float32Array(kClusters);
    if (count === 0) return { centroids, weights, k: 0 };

    // Deterministic K-Means++ seeding
    const firstIdx = Math.floor(count * 0.5) * 3;
    centroids[0] = points[firstIdx]; centroids[1] = points[firstIdx + 1]; centroids[2] = points[firstIdx + 2];
    const minDist2 = new Float32Array(count);
    minDist2.fill(1e9);

    for (let c = 1; c < kClusters; c++) {
      const prevO = (c - 1) * 3;
      const cx = centroids[prevO], cy = centroids[prevO + 1], cz = centroids[prevO + 2];
      let bestI = 0, bestD = -1;
      for (let i = 0; i < count; i++) {
        const o = i * 3;
        const dx = points[o] - cx, dy = points[o + 1] - cy, dz = points[o + 2] - cz;
        const d2 = dx * dx * 0.35 + dy * dy + dz * dz; // Prioritize chromatic diversity
        if (d2 < minDist2[i]) minDist2[i] = d2;
        if (minDist2[i] > bestD) { bestD = minDist2[i]; bestI = i; }
      }
      centroids[c * 3] = points[bestI * 3];
      centroids[c * 3 + 1] = points[bestI * 3 + 1];
      centroids[c * 3 + 2] = points[bestI * 3 + 2];
    }

    const sums = new Float64Array(kClusters * 3);
    const counts = new Int32Array(kClusters);
    for (let it = 0; it < 10; it++) {
      sums.fill(0); counts.fill(0);
      for (let i = 0; i < count; i++) {
        const o = i * 3;
        const px = points[o], py = points[o + 1], pz = points[o + 2];
        let bestC = 0, bestD = 1e9;
        for (let c = 0; c < kClusters; c++) {
          const co = c * 3;
          const dx = px - centroids[co], dy = py - centroids[co + 1], dz = pz - centroids[co + 2];
          const d2 = dx * dx * 0.5 + dy * dy + dz * dz;
          if (d2 < bestD) { bestD = d2; bestC = c; }
        }
        counts[bestC]++;
        sums[bestC * 3] += px;
        sums[bestC * 3 + 1] += py;
        sums[bestC * 3 + 2] += pz;
      }
      for (let c = 0; c < kClusters; c++) {
        if (counts[c] > 0) {
          const inv = 1.0 / counts[c];
          centroids[c * 3] = sums[c * 3] * inv;
          centroids[c * 3 + 1] = sums[c * 3 + 1] * inv;
          centroids[c * 3 + 2] = sums[c * 3 + 2] * inv;
        }
      }
    }
    for (let c = 0; c < kClusters; c++) weights[c] = counts[c] / Math.max(1, count);
    return { centroids, weights, k: kClusters };
  }

  // ---------------------------------------------------------------------------
  // 6. 24-Direction Fibonacci-Sphere Sliced Optimal Transport + 3-Zone Hermite
  // ---------------------------------------------------------------------------
  const SWD_DIRS_COUNT = 24;
  const SWD_QUANTILES = 65;
  const SWD_DIRS = (function () {
    const dirs = new Float32Array(SWD_DIRS_COUNT * 3);
    // First 3 directions: exact OKLab canonical axes (L, a, b)
    dirs[0] = 1; dirs[1] = 0; dirs[2] = 0;
    dirs[3] = 0; dirs[4] = 1; dirs[5] = 0;
    dirs[6] = 0; dirs[7] = 0; dirs[8] = 1;
    const phi = Math.PI * (3.0 - Math.sqrt(5.0));
    for (let i = 3; i < SWD_DIRS_COUNT; i++) {
      const k = i - 3, n = SWD_DIRS_COUNT - 3;
      const y = 1.0 - (k / Math.max(1, n - 1)) * 2.0;
      const r = Math.sqrt(Math.max(0.0, 1.0 - y * y));
      const th = phi * k;
      dirs[i * 3] = Math.cos(th) * r;
      dirs[i * 3 + 1] = y;
      dirs[i * 3 + 2] = Math.sin(th) * r;
    }
    return dirs;
  })();

  function computeProjectedQuantiles(pts, count, ux, uy, uz, outQ) {
    const proj = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      proj[i] = pts[o] * ux + pts[o + 1] * uy + pts[o + 2] * uz;
    }
    proj.sort();
    for (let q = 0; q < SWD_QUANTILES; q++) {
      const pos = (q / (SWD_QUANTILES - 1)) * Math.max(0, count - 1);
      const i0 = Math.floor(pos), i1 = Math.min(count - 1, i0 + 1);
      const f = pos - i0;
      outQ[q] = count > 0 ? proj[i0] * (1.0 - f) + proj[i1] * f : 0.0;
    }
  }

  function interpPiecewiseQuantile(val, qSrc, qRef) {
    const last = SWD_QUANTILES - 1;
    if (val <= qSrc[0]) {
      const span = Math.max(1e-4, qSrc[4] - qSrc[0]);
      const slope = Math.min(1.5, Math.max(0.35, (qRef[4] - qRef[0]) / span));
      return qRef[0] + (val - qSrc[0]) * slope;
    }
    if (val >= qSrc[last]) {
      const span = Math.max(1e-4, qSrc[last] - qSrc[last - 4]);
      const slope = Math.min(1.5, Math.max(0.35, (qRef[last] - qRef[last - 4]) / span));
      return qRef[last] + (val - qSrc[last]) * slope;
    }
    // Binary search on monotone qSrc[0..64]
    let lo = 0, hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (qSrc[mid] <= val) lo = mid; else hi = mid;
    }
    const denom = qSrc[hi] - qSrc[lo];
    const t = denom > 1e-7 ? (val - qSrc[lo]) / denom : 0.5;
    return qRef[lo] + t * (qRef[hi] - qRef[lo]);
  }

  // Fritsch-Carlson Monotone Cubic Hermite 3-Zone Luminance Curve (Shadows / Midtones / Highlights)
  function buildThreeZoneLuminanceCurve(srcQ, refQ) {
    // srcQ & refQ: [P02, P15, P35, P50, P70, P85, P98]
    const xs = new Float64Array(9);
    const ys = new Float64Array(9);
    xs[0] = 0.0;
    ys[0] = Math.min(0.18, Math.max(0.0, refQ[0] - Math.max(0.0, srcQ[0]) * 0.65));
    for (let i = 0; i < 7; i++) {
      xs[i + 1] = Math.max(xs[i] + 0.015, Math.min(0.985 - (6 - i) * 0.012, srcQ[i]));
      // Clamp extreme cross-scene L jumps gently while leaving film-grade curves untouched
      const maxJump = 0.28;
      const targetY = Math.min(xs[i + 1] + maxJump, Math.max(xs[i + 1] - maxJump, refQ[i]));
      ys[i + 1] = Math.max(ys[i] + 0.005, targetY);
    }
    xs[8] = 1.0;
    ys[8] = Math.max(ys[7] + 0.008, Math.min(1.0, Math.max(0.84, refQ[6] + (1.0 - srcQ[6]) * 0.78)));

    // Compute secants & Fritsch-Carlson monotone tangents with bounded slope [0.35, 1.85]
    const h = new Float64Array(8);
    const d = new Float64Array(8);
    for (let i = 0; i < 8; i++) {
      h[i] = Math.max(1e-4, xs[i + 1] - xs[i]);
      d[i] = Math.min(1.85, Math.max(0.32, (ys[i + 1] - ys[i]) / h[i]));
    }
    const m = new Float64Array(9);
    m[0] = d[0];
    m[8] = d[7];
    for (let i = 1; i < 8; i++) {
      m[i] = (d[i - 1] * d[i] <= 0) ? 0.0 : (2.0 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
    }
    return function evalZoneL(L) {
      const x = Math.min(1.0, Math.max(0.0, L));
      let seg = 0;
      while (seg < 7 && x > xs[seg + 1]) seg++;
      const t = Math.min(1.0, Math.max(0.0, (x - xs[seg]) / h[seg]));
      const t2 = t * t, t3 = t2 * t;
      const val = (2 * t3 - 3 * t2 + 1) * ys[seg]
                + (t3 - 2 * t2 + t) * h[seg] * m[seg]
                + (-2 * t3 + 3 * t2) * ys[seg + 1]
                + (t3 - t2) * h[seg] * m[seg + 1];
      return Math.min(1.0, Math.max(0.0, val));
    };
  }

  // ---------------------------------------------------------------------------
  // 7. Compile 33x33x33 OKLab Reference Transfer Lattice (RGBA32F / RGBA16F)
  //    Stores (L_matched, a_matched, b_matched, skinWeight) at each sRGB lattice node!
  // ---------------------------------------------------------------------------
  function buildRefOklabLut3D(srcCloud, refCloud, lutSize) {
    const N = lutSize || 33;
    const total = N * N * N;

    // 1. 3x3 Monge-Kantorovich Optimal Transport Matrix in (L, a, b)
    const Tmk = computeMongeKantorovich3x3(srcCloud.cov, refCloud.cov);
    const ms0 = srcCloud.mean[0], ms1 = srcCloud.mean[1], ms2 = srcCloud.mean[2];
    const mr0 = refCloud.mean[0], mr1 = refCloud.mean[1], mr2 = refCloud.mean[2];

    // Transform source cloud by MK first so SWD refines non-Gaussian residuals
    const sCount = srcCloud.count;
    const sWork = new Float32Array(sCount * 3);
    for (let i = 0; i < sCount; i++) {
      const o = i * 3;
      const d0 = srcCloud.points[o] - ms0;
      const d1 = srcCloud.points[o + 1] - ms1;
      const d2 = srcCloud.points[o + 2] - ms2;
      sWork[o]     = mr0 + Tmk[0] * d0 + Tmk[1] * d1 + Tmk[2] * d2;
      sWork[o + 1] = mr1 + Tmk[3] * d0 + Tmk[4] * d1 + Tmk[5] * d2;
      sWork[o + 2] = mr2 + Tmk[6] * d0 + Tmk[7] * d1 + Tmk[8] * d2;
    }

    // Initialize 33^3 lattice with MK transform
    const lat = new Float32Array(total * 3);
    const latOrig = new Float32Array(total * 3);
    const invNm1 = 1.0 / (N - 1);
    let ptr = 0;
    for (let bz = 0; bz < N; bz++) {
      const bLin = srgbToLinear(bz * invNm1);
      for (let gy = 0; gy < N; gy++) {
        const gLin = srgbToLinear(gy * invNm1);
        for (let rx = 0; rx < N; rx++) {
          const rLin = srgbToLinear(rx * invNm1);
          linearSrgbToOklab(rLin, gLin, bLin, latOrig, ptr);
          const d0 = latOrig[ptr] - ms0;
          const d1 = latOrig[ptr + 1] - ms1;
          const d2 = latOrig[ptr + 2] - ms2;
          lat[ptr]     = mr0 + Tmk[0] * d0 + Tmk[1] * d1 + Tmk[2] * d2;
          lat[ptr + 1] = mr1 + Tmk[3] * d0 + Tmk[4] * d1 + Tmk[5] * d2;
          lat[ptr + 2] = mr2 + Tmk[6] * d0 + Tmk[7] * d1 + Tmk[8] * d2;
          ptr += 3;
        }
      }
    }

    // 2. Precompute Reference 24-direction quantiles once
    const qRefAll = new Float32Array(SWD_DIRS_COUNT * SWD_QUANTILES);
    const qSrcTmp = new Float32Array(SWD_QUANTILES);
    for (let d = 0; d < SWD_DIRS_COUNT; d++) {
      computeProjectedQuantiles(
        refCloud.points, refCloud.count,
        SWD_DIRS[d * 3], SWD_DIRS[d * 3 + 1], SWD_DIRS[d * 3 + 2],
        qRefAll.subarray(d * SWD_QUANTILES, (d + 1) * SWD_QUANTILES)
      );
    }

    // Run 2 damped Sliced Optimal Transport iterations using O(1) uniform 128-bin LUTs per direction
    const sDelta = new Float32Array(sCount * 3);
    const lDelta = new Float32Array(total * 3);
    const dirLut = new Float32Array(129);
    for (let iter = 0; iter < 2; iter++) {
      sDelta.fill(0);
      lDelta.fill(0);
      const gain = (iter === 0 ? 0.62 : 0.48) * (3.0 / SWD_DIRS_COUNT);
      for (let d = 0; d < SWD_DIRS_COUNT; d++) {
        const ux = SWD_DIRS[d * 3], uy = SWD_DIRS[d * 3 + 1], uz = SWD_DIRS[d * 3 + 2];
        const qRef = qRefAll.subarray(d * SWD_QUANTILES, (d + 1) * SWD_QUANTILES);
        computeProjectedQuantiles(sWork, sCount, ux, uy, uz, qSrcTmp);

        const pMin = qSrcTmp[0] - 0.35;
        const pMax = qSrcTmp[SWD_QUANTILES - 1] + 0.35;
        const stepP = (pMax - pMin) / 128.0;
        const invStepP = 1.0 / Math.max(1e-6, stepP);
        for (let b = 0; b <= 128; b++) {
          const pv = pMin + b * stepP;
          dirLut[b] = (interpPiecewiseQuantile(pv, qSrcTmp, qRef) - pv) * gain;
        }

        for (let i = 0; i < sCount; i++) {
          const o = i * 3;
          const p = sWork[o] * ux + sWork[o + 1] * uy + sWork[o + 2] * uz;
          const bf = Math.min(127.999, Math.max(0.0, (p - pMin) * invStepP));
          const bi = bf | 0;
          const shift = dirLut[bi] + (bf - bi) * (dirLut[bi + 1] - dirLut[bi]);
          sDelta[o] += shift * ux;
          sDelta[o + 1] += shift * uy;
          sDelta[o + 2] += shift * uz;
        }
        for (let j = 0; j < total; j++) {
          const o = j * 3;
          const p = lat[o] * ux + lat[o + 1] * uy + lat[o + 2] * uz;
          const bf = Math.min(127.999, Math.max(0.0, (p - pMin) * invStepP));
          const bi = bf | 0;
          const shift = dirLut[bi] + (bf - bi) * (dirLut[bi + 1] - dirLut[bi]);
          lDelta[o] += shift * ux;
          lDelta[o + 1] += shift * uy;
          lDelta[o + 2] += shift * uz;
        }
      }
      for (let k = 0; k < sWork.length; k++) sWork[k] += sDelta[k];
      for (let k = 0; k < lat.length; k++) lat[k] += lDelta[k];
    }

    // 3. K-Means (K=6) Dominant Palette Refinement in Chromaticity (a, b)
    const palSrc = computeDominantPaletteKMeans(sWork, sCount, 6);
    const palRef = computeDominantPaletteKMeans(refCloud.points, refCloud.count, 6);
    const palShiftA = new Float32Array(palSrc.k);
    const palShiftB = new Float32Array(palSrc.k);
    for (let cs = 0; cs < palSrc.k; cs++) {
      const sL = palSrc.centroids[cs * 3], sa = palSrc.centroids[cs * 3 + 1], sb = palSrc.centroids[cs * 3 + 2];
      let bestCr = 0, bestScore = 1e9;
      for (let cr = 0; cr < palRef.k; cr++) {
        if (palRef.weights[cr] < 0.02) continue;
        const dL = sL - palRef.centroids[cr * 3];
        const da = sa - palRef.centroids[cr * 3 + 1];
        const db = sb - palRef.centroids[cr * 3 + 2];
        const dist = Math.sqrt(dL * dL * 0.4 + da * da + db * db) / (0.6 + palRef.weights[cr]);
        if (dist < bestScore) { bestScore = dist; bestCr = cr; }
      }
      let da = (palRef.centroids[bestCr * 3 + 1] - sa) * 0.22 * Math.min(1.0, palSrc.weights[cs] * 5.0);
      let db = (palRef.centroids[bestCr * 3 + 2] - sb) * 0.22 * Math.min(1.0, palSrc.weights[cs] * 5.0);
      const mag = Math.hypot(da, db);
      if (mag > 0.032) { da *= 0.032 / mag; db *= 0.032 / mag; }
      palShiftA[cs] = da;
      palShiftB[cs] = db;
    }

    // 4. 3-Zone Monotone Luminance Anchoring + Smooth Lattice Assembly
    const evalZoneL = buildThreeZoneLuminanceCurve(srcCloud.quantiles, refCloud.quantiles);
    // Measure dynamic range divergence between source and reference to blend SWD-L and 3-Zone-L
    const drDivergence = Math.min(1.0, Math.abs(srcCloud.mean[0] - refCloud.mean[0]) * 2.2);

    const outRgba = new Float32Array(total * 4);
    const invTwoSigma2 = 1.0 / (2.0 * 0.16 * 0.16);

    for (let j = 0; j < total; j++) {
      const o3 = j * 3, o4 = j * 4;
      const L0 = latOrig[o3], a0 = latOrig[o3 + 1], b0 = latOrig[o3 + 2];
      let Lm = lat[o3], am = lat[o3 + 1], bm = lat[o3 + 2];

      // Add smooth RBF K-Means palette pull
      let rbfA = 0.0, rbfB = 0.0, wSum = 1e-5;
      for (let cs = 0; cs < palSrc.k; cs++) {
        const dL = Lm - palSrc.centroids[cs * 3];
        const da = am - palSrc.centroids[cs * 3 + 1];
        const db = bm - palSrc.centroids[cs * 3 + 2];
        const w = Math.exp(-(dL * dL * 0.5 + da * da + db * db) * invTwoSigma2);
        rbfA += w * palShiftA[cs];
        rbfB += w * palShiftB[cs];
        wSum += w;
      }
      am += rbfA / Math.max(1.0, wSum);
      bm += rbfB / Math.max(1.0, wSum);

      // Anchor 3-Zone Luminance (prevents cross-scene shadow crush / highlight clipping)
      const Lzone = evalZoneL(L0);
      Lm = Lm * (1.0 - 0.55 * drDivergence) + Lzone * (0.55 * drDivergence);
      Lm = Math.min(1.0, Math.max(0.0, Lm));

      // Compute smooth 4D Human Skin Manifold weight [0..1] for GPU Skin-Tone Hue Guard
      const C0 = Math.hypot(a0, b0);
      const hRad = Math.atan2(b0, a0);
      const hDeg = hRad * (180.0 / Math.PI);
      let skinW = 0.0;
      if (C0 > 0.010 && L0 > 0.16 && L0 < 0.94 && hDeg > 10.0 && hDeg < 82.0) {
        const wHue = Math.exp(-Math.pow((hDeg - 44.0) / 22.0, 2));
        const wChr = Math.min(1.0, Math.max(0.0, (C0 - 0.010) / 0.018)) * Math.min(1.0, Math.max(0.0, (0.19 - C0) / 0.055));
        const wLum = Math.min(1.0, Math.max(0.0, (L0 - 0.16) / 0.10)) * Math.min(1.0, Math.max(0.0, (0.94 - L0) / 0.10));
        // Saturate core skin manifold cleanly to 1.0 so full skin protection locks hue tightly
        const rawW = wHue * wChr * wLum;
        skinW = Math.min(1.0, rawW * 1.45);
      }

      outRgba[o4]     = Lm;
      outRgba[o4 + 1] = am;
      outRgba[o4 + 2] = bm;
      outRgba[o4 + 3] = skinW;
    }

    return {
      lutSize: N,
      oklabLutData: outRgba,
      mkMatrix: Array.from(Tmk),
      srcMean: Array.from(srcCloud.mean),
      refMean: Array.from(refCloud.mean),
      srcQuantiles: srcCloud.quantiles,
      refQuantiles: refCloud.quantiles,
      srcZones: srcCloud.zones,
      refZones: refCloud.zones,
      paletteCentroids: Array.from(palRef.centroids),
      paletteWeights: Array.from(palRef.weights)
    };
  }

  // ---------------------------------------------------------------------------
  // 8. CPU Tetrahedral Evaluator (100% Parity with WebGL2 Shader for QA & LUTs)
  // ---------------------------------------------------------------------------
  function applySkinHueGuardOklab(L0, a0, b0, Lm, am, bm, skinW, protectAmt) {
    const rawP = Math.min(1.0, Math.max(0.0, skinW * protectAmt));
    if (rawP <= 1e-4) return [Lm, am, bm];
    // Smoothstep saturation so core skin pixels get 100% angular guard against extreme cross-scene casts
    const t = Math.min(1.0, Math.max(0.0, (rawP - 0.10) / 0.65));
    const p = t * t * (3.0 - 2.0 * t);

    const C0 = Math.hypot(a0, b0);
    const Cm = Math.hypot(am, bm);
    const h0 = Math.atan2(b0, a0);
    const hm = Cm > 1e-5 ? Math.atan2(bm, am) : h0;

    let dh = hm - h0;
    while (dh > Math.PI) dh -= 2.0 * Math.PI;
    while (dh < -Math.PI) dh += 2.0 * Math.PI;

    // Max hue shift smoothly narrows from pi (unprotected) down to +-7.5 deg (0.131 rad) on skin
    const maxRad = Math.PI * (1.0 - p) + 0.131 * p;
    const hFinal = h0 + Math.max(-maxRad, Math.min(maxRad, dh));

    // Constrain skin chroma scaling to [0.78x, 1.14x] of original skin chroma
    const cGuarded = Math.min(C0 * 1.14 + 0.008, Math.max(C0 * 0.78, Cm));
    const cFinal = Cm * (1.0 - p) + cGuarded * p;

    // Protect skin lightness from extreme night-scene crushing
    const lGuarded = Math.min(L0 + 0.10, Math.max(L0 - 0.11, Lm));
    const lFinal = Lm * (1.0 - p * 0.75) + lGuarded * (p * 0.75);

    return [lFinal, cFinal * Math.cos(hFinal), cFinal * Math.sin(hFinal)];
  }

  function evaluateRefLutTetrahedralSrgb01(lutObj, rSrgb, gSrgb, bSrgb, lumStrength, chromaStrength, protectSkin) {
    const N = lutObj.lutSize;
    const data = lutObj.oklabLutData;
    const x = Math.min(1, Math.max(0, rSrgb)) * (N - 1);
    const y = Math.min(1, Math.max(0, gSrgb)) * (N - 1);
    const z = Math.min(1, Math.max(0, bSrgb)) * (N - 1);

    const x0 = Math.min(N - 1, Math.floor(x)), x1 = Math.min(N - 1, x0 + 1);
    const y0 = Math.min(N - 1, Math.floor(y)), y1 = Math.min(N - 1, y0 + 1);
    const z0 = Math.min(N - 1, Math.floor(z)), z1 = Math.min(N - 1, z0 + 1);
    const fx = x - x0, fy = y - y0, fz = z - z0;

    const idx = (ix, iy, iz) => ((iz * N + iy) * N + ix) * 4;
    const c000 = idx(x0, y0, z0), c111 = idx(x1, y1, z1);
    let ca, cb, w0, wa, wb, w1;

    if (fx >= fy) {
      if (fy >= fz)      { ca = idx(x1, y0, z0); cb = idx(x1, y1, z0); w0 = 1 - fx; wa = fx - fy; wb = fy - fz; w1 = fz; }
      else if (fx >= fz) { ca = idx(x1, y0, z0); cb = idx(x1, y0, z1); w0 = 1 - fx; wa = fx - fz; wb = fz - fy; w1 = fy; }
      else               { ca = idx(x0, y0, z1); cb = idx(x1, y0, z1); w0 = 1 - fz; wa = fz - fx; wb = fx - fy; w1 = fy; }
    } else {
      if (fx >= fz)      { ca = idx(x0, y1, z0); cb = idx(x1, y1, z0); w0 = 1 - fy; wa = fy - fx; wb = fx - fz; w1 = fz; }
      else if (fy >= fz) { ca = idx(x0, y1, z0); cb = idx(x0, y1, z1); w0 = 1 - fy; wa = fy - fz; wb = fz - fx; w1 = fx; }
      else               { ca = idx(x0, y0, z1); cb = idx(x0, y1, z1); w0 = 1 - fz; wa = fz - fy; wb = fy - fx; w1 = fx; }
    }

    const Lm = w0 * data[c000]     + wa * data[ca]     + wb * data[cb]     + w1 * data[c111];
    const am = w0 * data[c000 + 1] + wa * data[ca + 1] + wb * data[cb + 1] + w1 * data[c111 + 1];
    const bm = w0 * data[c000 + 2] + wa * data[ca + 2] + wb * data[cb + 2] + w1 * data[c111 + 2];
    const sw = w0 * data[c000 + 3] + wa * data[ca + 3] + wb * data[cb + 3] + w1 * data[c111 + 3];

    const [L0, a0, b0] = linearSrgbToOklab(srgbToLinear(rSrgb), srgbToLinear(gSrgb), srgbToLinear(bSrgb));
    let Lout = L0 + (Lm - L0) * lumStrength;
    let aout = a0 + (am - a0) * chromaStrength;
    let bout = b0 + (bm - b0) * chromaStrength;

    if (protectSkin > 0) {
      [Lout, aout, bout] = applySkinHueGuardOklab(L0, a0, b0, Lout, aout, bout, sw, protectSkin);
    }

    const lin = gamutCompressOklabToLinearSrgb(Lout, aout, bout);
    return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
  }

  // ---------------------------------------------------------------------------
  // 8b. Live 6-Zone CIEDE2000 Telemetry (Overall / Shadows / Mid / Hi / Skin / Foliage / Sky)
  // ---------------------------------------------------------------------------
  function computeZoneDeltaE00(gradedRgba, refRgba, gw, gh, rw, rh) {
    const cg = extractOklabCloud(gradedRgba, gw, gh, 2048);
    const cr = extractOklabCloud(refRgba, rw || gw, rh || gh, 2048);

    function oklabMeanToDeltaE(m1, m2) {
      const lin1 = gamutCompressOklabToLinearSrgb(m1[0], m1[1], m1[2]);
      const lin2 = gamutCompressOklabToLinearSrgb(m2[0], m2[1], m2[2]);
      return deltaE2000Srgb01(
        linearToSrgb(lin1[0]), linearToSrgb(lin1[1]), linearToSrgb(lin1[2]),
        linearToSrgb(lin2[0]), linearToSrgb(lin2[1]), linearToSrgb(lin2[2])
      );
    }

    function zoneMeanByHue(cloud, hCenter, hHalf) {
      let sL = 0, sa = 0, sb = 0, cnt = 0;
      for (let i = 0; i < cloud.count; i++) {
        const o = i * 3;
        const L = cloud.points[o], a = cloud.points[o + 1], b = cloud.points[o + 2];
        const C = Math.hypot(a, b);
        if (C < 0.025) continue;
        const hDeg = ((Math.atan2(b, a) * 180.0 / Math.PI) + 360.0) % 360.0;
        let dh = Math.abs(hDeg - hCenter);
        if (dh > 180.0) dh = 360.0 - dh;
        if (dh <= hHalf) { sL += L; sa += a; sb += b; cnt++; }
      }
      return cnt > 0 ? [sL / cnt, sa / cnt, sb / cnt, cnt] : null;
    }

    const overall = oklabMeanToDeltaE(cg.mean, cr.mean);
    const shadows = (cg.zones.shad[3] > 0 && cr.zones.shad[3] > 0) ? oklabMeanToDeltaE(cg.zones.shad, cr.zones.shad) : null;
    const midtones = (cg.zones.mid[3] > 0 && cr.zones.mid[3] > 0) ? oklabMeanToDeltaE(cg.zones.mid, cr.zones.mid) : null;
    const highlights = (cg.zones.hi[3] > 0 && cr.zones.hi[3] > 0) ? oklabMeanToDeltaE(cg.zones.hi, cr.zones.hi) : null;
    const skin = (cg.zones.skin[3] > 0 && cr.zones.skin[3] > 0) ? oklabMeanToDeltaE(cg.zones.skin, cr.zones.skin) : null;

    const gFol = zoneMeanByHue(cg, 140, 38), rFol = zoneMeanByHue(cr, 140, 38);
    const foliage = (gFol && rFol) ? oklabMeanToDeltaE(gFol, rFol) : null;
    const gSky = zoneMeanByHue(cg, 245, 42), rSky = zoneMeanByHue(cr, 245, 42);
    const sky = (gSky && rSky) ? oklabMeanToDeltaE(gSky, rSky) : null;

    return { overall, shadows, midtones, highlights, skin, foliage, sky };
  }

  // ---------------------------------------------------------------------------
  // 9. Non-Blocking Web Worker Dispatcher (with Automatic Main-Thread Fallback)
  // ---------------------------------------------------------------------------
  let _worker = null;
  let _reqSeq = 0;
  const _pending = new Map();

  function _ensureWorker() {
    if (_worker) return _worker;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return null;
    try {
      const selfSource = '(' + String(initAnalogRefMatcher) + ')(self);\n' +
        'self.onmessage = function(e) {\n' +
        '  const { id, srcRgba, sw, sh, refRgba, rw, rh, lutSize } = e.data;\n' +
        '  try {\n' +
        '    const cs = self.AnalogRefMatcher.extractOklabCloud(srcRgba, sw, sh, 4096);\n' +
        '    const cr = self.AnalogRefMatcher.extractOklabCloud(refRgba, rw, rh, 4096);\n' +
        '    const res = self.AnalogRefMatcher.buildRefOklabLut3D(cs, cr, lutSize || 33);\n' +
        '    self.postMessage({ id, ok: true, res }, [res.oklabLutData.buffer]);\n' +
        '  } catch (err) { self.postMessage({ id, ok: false, error: String(err) }); }\n' +
        '};';
      const blob = new Blob([selfSource], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      _worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      _worker.onmessage = function (ev) {
        const { id, ok, res, error } = ev.data;
        const p = _pending.get(id);
        if (!p) return;
        _pending.delete(id);
        if (ok) p.resolve(res); else p.reject(new Error(error));
      };
      return _worker;
    } catch (_) {
      return null;
    }
  }

  function computeRefMatchLutAsync(srcRgba, sw, sh, refRgba, rw, rh, lutSize) {
    const w = _ensureWorker();
    if (!w) {
      const cs = extractOklabCloud(srcRgba, sw, sh, 4096);
      const cr = extractOklabCloud(refRgba, rw, rh, 4096);
      return Promise.resolve(buildRefOklabLut3D(cs, cr, lutSize || 33));
    }
    return new Promise((resolve, reject) => {
      const id = ++_reqSeq;
      _pending.set(id, { resolve, reject });
      const sCopy = (srcRgba instanceof Float32Array) ? new Float32Array(srcRgba) : new Uint8Array(srcRgba);
      const rCopy = (refRgba instanceof Float32Array) ? new Float32Array(refRgba) : new Uint8Array(refRgba);
      w.postMessage(
        { id, srcRgba: sCopy, sw, sh, refRgba: rCopy, rw, rh, lutSize: lutSize || 33 },
        [sCopy.buffer, rCopy.buffer]
      );
    });
  }

  const API = {
    srgbToLinear,
    linearToSrgb,
    linearSrgbToOklab,
    oklabToLinearSrgb,
    gamutCompressOklabToLinearSrgb,
    srgb01ToCieLabD65,
    ciede2000FromLab,
    deltaE2000Srgb8,
    deltaE2000Srgb01,
    COLORCHECKER_24_SRGB,
    computeMongeKantorovich3x3,
    extractOklabCloud,
    computeDominantPaletteKMeans,
    buildRefOklabLut3D,
    evaluateRefLutTetrahedralSrgb01,
    computeZoneDeltaE00,
    computeRefMatchLutAsync
  };

  root.AnalogRefMatcher = API;
  return API;
}

const AnalogRefMatcher = initAnalogRefMatcher(typeof globalThis !== 'undefined' ? globalThis : self);
export { AnalogRefMatcher };
export default AnalogRefMatcher;
