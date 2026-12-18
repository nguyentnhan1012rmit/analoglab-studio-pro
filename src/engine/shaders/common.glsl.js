/**
 * Shared GLSL ES 3.00 Color Science Library
 * - Exact IEC 61966-2-1 sRGB <-> Linear RGB
 * - OKLab / OKLCh perceptual color space
 * - Analytic Perceptual Gamut Compression (Bjorn Ottosson / constant-hue bisection)
 * - Kuhn 6-Simplex Custom Tetrahedral Interpolation on WebGL2 sampler3D
 * - Smooth C^infinity Filmic S-Curve (zero 0.18 kink)
 */

export const VS_FULLSCREEN = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const GLSL_COLOR_SCIENCE = `
precision highp float;
precision highp sampler3D;

const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;

float srgbToLinear1(float u) {
  u = max(0.0, u);
  return (u <= 0.04045) ? (u / 12.92) : pow((u + 0.055) / 1.055, 2.4);
}

vec3 srgbToLinear(vec3 c) {
  return vec3(srgbToLinear1(c.r), srgbToLinear1(c.g), srgbToLinear1(c.b));
}

float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return (x <= 0.0031308) ? (12.92 * x) : (1.055 * pow(x, 1.0 / 2.4) - 0.055);
}

vec3 linearToSrgb(vec3 c) {
  return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b));
}

float luma709(vec3 lin) {
  return dot(lin, vec3(0.2126729, 0.7151522, 0.0721750));
}

float cbrtSafe(float x) {
  return sign(x) * pow(abs(x), 1.0 / 3.0);
}

vec3 linearSrgbToOklab(vec3 c) {
  vec3 cc = max(c, vec3(0.0));
  float l = cbrtSafe(0.4122214708 * cc.r + 0.5363325363 * cc.g + 0.0514459929 * cc.b);
  float m = cbrtSafe(0.2119034982 * cc.r + 0.6806995451 * cc.g + 0.1073969566 * cc.b);
  float s = cbrtSafe(0.0883024619 * cc.r + 0.2817188376 * cc.g + 0.6299787005 * cc.b);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  );
}

vec3 oklabToLinearSrgbRaw(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

// Constant-hue, constant-lightness perceptual gamut compression in OKLab -> Linear sRGB [0,1]^3
vec3 gamutCompressOklabToLinear(vec3 lab) {
  float L = clamp(lab.x, 0.0, 1.0);
  if (L <= 0.0001) return vec3(0.0);
  if (L >= 0.9999) return vec3(1.0);

  vec3 raw = oklabToLinearSrgbRaw(vec3(L, lab.yz));
  if (raw.r >= 0.0 && raw.g >= 0.0 && raw.b >= 0.0 &&
      raw.r <= 1.0 && raw.g <= 1.0 && raw.b <= 1.0) {
    return raw;
  }

  float C = length(lab.yz);
  if (C < 1e-6) {
    return clamp(oklabToLinearSrgbRaw(vec3(L, 0.0, 0.0)), 0.0, 1.0);
  }
  vec2 u = lab.yz / C;
  float lo = 0.0;
  float hi = max(C * 1.15, 0.36);
  for (int i = 0; i < 9; i++) {
    float mid = 0.5 * (lo + hi);
    vec3 t = oklabToLinearSrgbRaw(vec3(L, u * mid));
    if (t.r >= -1e-5 && t.g >= -1e-5 && t.b >= -1e-5 &&
        t.r <= 1.00001 && t.g <= 1.00001 && t.b <= 1.00001) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  float cMax = max(1e-5, lo);
  float knee = 0.88 * cMax;
  float cOut = C;
  if (C > knee) {
    float span = max(1e-5, cMax - knee);
    cOut = knee + span * (1.0 - exp(-(C - knee) / span));
  }
  return clamp(oklabToLinearSrgbRaw(vec3(L, u * cOut)), 0.0, 1.0);
}

// Exact D65 Linear sRGB <-> Linear Display-P3 matrices (row sums = 1.00000000 for exact R=G=B neutral preservation)
vec3 linearSrgbToLinearP3(vec3 c) {
  return vec3(
    dot(c, vec3(0.82246197, 0.17753803, 0.00000000)),
    dot(c, vec3(0.03319420, 0.96680580, 0.00000000)),
    dot(c, vec3(0.01708263, 0.07239744, 0.91051993))
  );
}

// Constant-hue, constant-lightness perceptual gamut compression in OKLab -> Display-P3 Wide Gamut (encoded in sRGB primaries prior to P3 matrix)
vec3 gamutCompressOklabToTargetLinear(vec3 lab, int outputGamut) {
  if (outputGamut == 0) {
    return gamutCompressOklabToLinear(lab);
  }
  float L = clamp(lab.x, 0.0, 1.0);
  if (L <= 0.0001) return vec3(0.0);
  if (L >= 0.9999) return vec3(1.0);

  vec3 rawP3 = linearSrgbToLinearP3(oklabToLinearSrgbRaw(vec3(L, lab.yz)));
  if (rawP3.r >= 0.0 && rawP3.g >= 0.0 && rawP3.b >= 0.0 &&
      rawP3.r <= 1.0 && rawP3.g <= 1.0 && rawP3.b <= 1.0) {
    return oklabToLinearSrgbRaw(vec3(L, lab.yz));
  }

  float C = length(lab.yz);
  if (C < 1e-6) {
    return oklabToLinearSrgbRaw(vec3(L, 0.0, 0.0));
  }
  vec2 u = lab.yz / C;
  float lo = 0.0;
  float hi = max(C * 1.15, 0.44);
  for (int i = 0; i < 9; i++) {
    float mid = 0.5 * (lo + hi);
    vec3 t = linearSrgbToLinearP3(oklabToLinearSrgbRaw(vec3(L, u * mid)));
    if (t.r >= -1e-5 && t.g >= -1e-5 && t.b >= -1e-5 &&
        t.r <= 1.00001 && t.g <= 1.00001 && t.b <= 1.00001) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  float cMax = max(1e-5, lo);
  float knee = 0.88 * cMax;
  float cOut = C;
  if (C > knee) {
    float span = max(1e-5, cMax - knee);
    cOut = knee + span * (1.0 - exp(-(C - knee) / span));
  }
  return oklabToLinearSrgbRaw(vec3(L, u * cOut));
}

vec3 encodeOutputColor(vec3 linSrgb, int outputGamut) {
  if (outputGamut == 1) {
    return linearToSrgb(clamp(linearSrgbToLinearP3(max(linSrgb, vec3(0.0))), 0.0, 1.0));
  }
  return linearToSrgb(clamp(linSrgb, 0.0, 1.0));
}

// WebGL2 Custom Tetrahedral Interpolation (Kuhn 6-Simplex) on native sampler3D
vec4 sampleLut3DTetrahedral(sampler3D tex, vec3 coord01, float dim) {
  vec3 c = clamp(coord01, 0.0, 1.0) * (dim - 1.0);
  ivec3 i0 = min(ivec3(floor(c)), ivec3(int(dim) - 1));
  ivec3 i1 = min(i0 + ivec3(1), ivec3(int(dim) - 1));
  vec3 f = c - vec3(i0);

  vec4 c000 = texelFetch(tex, i0, 0);
  vec4 c111 = texelFetch(tex, i1, 0);
  vec4 ca, cb;
  float w0, wa, wb, w1;

  if (f.x >= f.y) {
    if (f.y >= f.z) {
      ca = texelFetch(tex, ivec3(i1.x, i0.y, i0.z), 0);
      cb = texelFetch(tex, ivec3(i1.x, i1.y, i0.z), 0);
      w0 = 1.0 - f.x; wa = f.x - f.y; wb = f.y - f.z; w1 = f.z;
    } else if (f.x >= f.z) {
      ca = texelFetch(tex, ivec3(i1.x, i0.y, i0.z), 0);
      cb = texelFetch(tex, ivec3(i1.x, i0.y, i1.z), 0);
      w0 = 1.0 - f.x; wa = f.x - f.z; wb = f.z - f.y; w1 = f.y;
    } else {
      ca = texelFetch(tex, ivec3(i0.x, i0.y, i1.z), 0);
      cb = texelFetch(tex, ivec3(i1.x, i0.y, i1.z), 0);
      w0 = 1.0 - f.z; wa = f.z - f.x; wb = f.x - f.y; w1 = f.y;
    }
  } else {
    if (f.x >= f.z) {
      ca = texelFetch(tex, ivec3(i0.x, i1.y, i0.z), 0);
      cb = texelFetch(tex, ivec3(i1.x, i1.y, i0.z), 0);
      w0 = 1.0 - f.y; wa = f.y - f.x; wb = f.x - f.z; w1 = f.z;
    } else if (f.y >= f.z) {
      ca = texelFetch(tex, ivec3(i0.x, i1.y, i0.z), 0);
      cb = texelFetch(tex, ivec3(i0.x, i1.y, i1.z), 0);
      w0 = 1.0 - f.y; wa = f.y - f.z; wb = f.z - f.x; w1 = f.x;
    } else {
      ca = texelFetch(tex, ivec3(i0.x, i0.y, i1.z), 0);
      cb = texelFetch(tex, ivec3(i0.x, i1.y, i1.z), 0);
      w0 = 1.0 - f.z; wa = f.z - f.y; wb = f.y - f.x; w1 = f.x;
    }
  }
  return c000 * w0 + ca * wa + cb * wb + c111 * w1;
}

// Smooth C^infinity Filmic Odds-Power S-Curve with exact 18% middle-grey fixed point
float evalFilmicSCurve(float L, float contrast, float toeFloor, float shoulderCeil) {
  if (L <= 0.0) return toeFloor;
  if (L >= 1.0) return shoulderCeil;
  float p = 0.5688; // OKLab L of 18% grey
  float span = max(1e-4, shoulderCeil - toeFloor);
  float q = clamp((p - toeFloor) / span, 0.02, 0.98);
  float a = q * pow(max(1e-6, L / p), contrast);
  float b = (1.0 - q) * pow(max(1e-6, (1.0 - L) / (1.0 - p)), contrast);
  return toeFloor + span * (a / max(1e-12, a + b));
}

float hueWindowDeg(float hDeg, float centerDeg, float halfWidthDeg) {
  float d = abs(mod(hDeg - centerDeg + 540.0, 360.0) - 180.0);
  if (d >= halfWidthDeg) return 0.0;
  float c = cos((d / halfWidthDeg) * (0.5 * PI));
  return c * c;
}
`;
