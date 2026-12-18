/**
 * AnalogLab Color Science — Core Colorimetric Math & Standards
 * Exact IEC 61966-2-1 sRGB <-> Linear RGB, LMS Bradford CAT (Kelvin + Tint + Fuji Shift),
 * OKLab / OKLCh, ISO/CIE 11664-6 CIEDE2000, ColorChecker24 & 18 Fitzpatrick Skin Patches.
 */

export const SRGB8_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const u = i / 255.0;
  SRGB8_TO_LIN[i] = u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

export function srgbToLinear(u) {
  if (u <= 0.0) return 0.0;
  return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(x) {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1.0 / 2.4) - 0.055;
}

export function linearSrgbToOklab(r, g, b) {
  const rr = r > 0 ? r : 0;
  const gg = g > 0 ? g : 0;
  const bb = b > 0 ? b : 0;
  const l = Math.cbrt(0.4122214708 * rr + 0.5363325363 * gg + 0.0514459929 * bb);
  const m = Math.cbrt(0.2119034982 * rr + 0.6806995451 * gg + 0.1073969566 * bb);
  const s = Math.cbrt(0.0883024619 * rr + 0.2817188376 * gg + 0.6299787005 * bb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}

export function oklabToLinearSrgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ];
}

// Exact D65 Linear sRGB <-> Linear Display-P3 matrices (row sums = 1.0, exact R=G=B neutral identity)
export function linearSrgbToLinearP3(r, g, b) {
  return [
    0.82246197 * r + 0.17753803 * g,
    0.03319420 * r + 0.96680580 * g,
    0.01708263 * r + 0.07239744 * g + 0.91051993 * b
  ];
}

export function linearP3ToLinearSrgb(r, g, b) {
  return [
    1.22494018 * r - 0.22494018 * g,
    -0.04205695 * r + 1.04205695 * g,
    -0.01963755 * r - 0.07863604 * g + 1.09827359 * b
  ];
}

/**
 * Computes exact CIE Planckian/Daylight chromaticity (x, y) for correlated color temperature (K)
 * and Duv green-magenta tint shift, then returns a 3x3 Linear-sRGB Bradford CAT matrix.
 * Reference white is D65 (6504K) or stock native white.
 */
function kelvinToXyz(kelvin, tintDuv = 0) {
  const T = Math.min(25000, Math.max(1800, kelvin));
  let x;
  if (T <= 4000) {
    x = -0.2661239e9 / (T * T * T) - 0.2343589e6 / (T * T) + 0.8776956e3 / T + 0.179910;
  } else {
    x = -3.0258469e9 / (T * T * T) + 2.1070379e6 / (T * T) + 0.2226347e3 / T + 0.240390;
  }
  let y;
  if (T <= 2222) {
    y = -1.1063814 * x * x * x - 1.34811020 * x * x + 2.18555832 * x - 0.20219683;
  } else if (T <= 4000) {
    y = -0.9549476 * x * x * x - 1.37418593 * x * x + 2.09137015 * x - 0.16748867;
  } else {
    y = 3.0817580 * x * x * x - 5.87338670 * x * x + 3.75112997 * x - 0.37001483;
  }
  // Apply subtle Green(-)/Magenta(+) orthogonal tint shift in chromaticity
  y = Math.min(0.55, Math.max(0.18, y - tintDuv * 0.00042));
  const X = x / y;
  const Y = 1.0;
  const Z = (1.0 - x - y) / y;
  return [X, Y, Z];
}

// Bradford M_BFD (XYZ -> LMS) and its inverse
const M_BFD = [
  0.8951,  0.2664, -0.1614,
 -0.7502,  1.7135,  0.0367,
  0.0389, -0.0685,  1.0296
];
const M_BFD_INV = [
  0.9869929, -0.1470543,  0.1599627,
  0.4323053,  0.5183603,  0.0492912,
 -0.0085287,  0.0400428,  0.9684867
];
// sRGB Linear <-> XYZ D65
const M_RGB_TO_XYZ = [
  0.4124564, 0.3575761, 0.1804375,
  0.2126729, 0.7151522, 0.0721750,
  0.0193339, 0.1191920, 0.9503041
];
const M_XYZ_TO_RGB = [
  3.2404542, -1.5371385, -0.4985314,
 -0.9692660,  1.8760108,  0.0415560,
  0.0556434, -0.2040259,  1.0572252
];

function mat3MulArr(A, B) {
  const C = new Float32Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
    }
  }
  return C;
}

function mat3Vec(M, v) {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2]
  ];
}

/**
 * Returns column-major Float32Array(9) for WebGL uniformMatrix3fv (transpose=false).
 * tempShift: -100..+100 (warm positive, cool negative)
 * tintShift: -100..+100 (magenta positive, green negative)
 * fujiShiftR / fujiShiftB: -9..+9 Fujifilm WB Shift grid steps
 */
export function computeBradfordCatMatrixColMajor(tempShift = 0, tintShift = 0, fujiShiftR = 0, fujiShiftB = 0) {
  const effTemp = tempShift + fujiShiftR * 3.8 - fujiShiftB * 3.2;
  const effTint = tintShift + fujiShiftR * 1.4 + fujiShiftB * 1.9;
  if (Math.abs(effTemp) < 1e-4 && Math.abs(effTint) < 1e-4) {
    return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  // Source illuminant shifts in mireds so warm (+) adapts cool->warm smoothly
  const baseMired = 1e6 / 6504.0;
  const srcMired = Math.min(480, Math.max(65, baseMired - effTemp * 1.25));
  const srcKelvin = 1e6 / srcMired;
  const srcXyz = kelvinToXyz(srcKelvin, -effTint * 0.55);
  const dstXyz = [0.95047, 1.0, 1.08883]; // D65

  const srcLms = mat3Vec(M_BFD, srcXyz);
  const dstLms = mat3Vec(M_BFD, dstXyz);
  const scale = [
    dstLms[0] / Math.max(1e-5, srcLms[0]), 0, 0,
    0, dstLms[1] / Math.max(1e-5, srcLms[1]), 0,
    0, 0, dstLms[2] / Math.max(1e-5, srcLms[2])
  ];

  // M_cat_xyz = M_BFD_INV * diag(dst/src) * M_BFD
  const catXyz = mat3MulArr(M_BFD_INV, mat3MulArr(scale, M_BFD));
  // M_cat_rgb (row-major) = M_XYZ_TO_RGB * catXyz * M_RGB_TO_XYZ
  const rowMajor = mat3MulArr(M_XYZ_TO_RGB, mat3MulArr(catXyz, M_RGB_TO_XYZ));

  // Transpose to column-major for GLSL mat3
  return new Float32Array([
    rowMajor[0], rowMajor[3], rowMajor[6],
    rowMajor[1], rowMajor[4], rowMajor[7],
    rowMajor[2], rowMajor[5], rowMajor[8]
  ]);
}

// Standard X-Rite ColorChecker 24 sRGB D65 Patches
export const COLORCHECKER_24_SRGB = [
  { name: 'Dark Skin',      rgb: [115, 82, 68] },
  { name: 'Light Skin',     rgb: [194, 150, 130] },
  { name: 'Blue Sky',       rgb: [98, 122, 157] },
  { name: 'Foliage',        rgb: [87, 108, 67] },
  { name: 'Blue Flower',    rgb: [133, 128, 177] },
  { name: 'Bluish Green',   rgb: [103, 189, 170] },
  { name: 'Orange',         rgb: [214, 126, 44] },
  { name: 'Purplish Blue',  rgb: [80, 91, 166] },
  { name: 'Moderate Red',   rgb: [193, 90, 99] },
  { name: 'Purple',         rgb: [94, 60, 108] },
  { name: 'Yellow Green',   rgb: [157, 188, 64] },
  { name: 'Orange Yellow',  rgb: [224, 163, 46] },
  { name: 'Blue',           rgb: [56, 61, 150] },
  { name: 'Green',          rgb: [70, 148, 73] },
  { name: 'Red',            rgb: [175, 54, 60] },
  { name: 'Yellow',         rgb: [231, 199, 31] },
  { name: 'Magenta',        rgb: [187, 86, 149] },
  { name: 'Cyan',           rgb: [8, 133, 161] },
  { name: 'White 9.5',      rgb: [243, 243, 242] },
  { name: 'Neutral 8',      rgb: [200, 200, 200] },
  { name: 'Neutral 6.5',    rgb: [160, 160, 160] },
  { name: 'Neutral 5',      rgb: [122, 122, 121] },
  { name: 'Neutral 3.5',    rgb: [85, 85, 85] },
  { name: 'Black 2',        rgb: [52, 52, 52] }
];

// Portrait Skin-Tone Calibration Patches (Fitzpatrick I-VI, shadow & lit)
export const PORTRAIT_SKIN_PATCHES_SRGB = [
  { name: 'Fitzpatrick I Lit',      rgb: [232, 196, 178] },
  { name: 'Fitzpatrick II Lit',     rgb: [216, 174, 152] },
  { name: 'Fitzpatrick III Lit',    rgb: [194, 150, 130] },
  { name: 'Fitzpatrick III Shadow', rgb: [168, 116, 95] },
  { name: 'Fitzpatrick IV Lit',     rgb: [172, 125, 98] },
  { name: 'Fitzpatrick V Shadow',   rgb: [132, 88, 68] },
  { name: 'Fitzpatrick VI Shadow',  rgb: [94, 62, 50] }
];
