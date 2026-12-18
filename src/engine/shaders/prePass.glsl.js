import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 1: Linear Input Decode, Horizon Straighten, DSLR Negative Inversion,
 * LMS Bradford CAT WB, Global Exposure/Zones, and 4 Real-Time Local Dodge/Burn Masks.
 * Output: RGBA16F Linear RGB (.rgb) + Combined Local Optical Softness / Mask Preview (.a).
 */
export const FS_PRE_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_sourceTex;
uniform vec4  u_uvRegion;           // (u0, v0, uSpan, vSpan) for seamless 8K tiled rendering (default 0,0,1,1)
uniform vec2  u_imageAspectVec;     // (aspect, 1.0)
uniform float u_rotateRad;          // -0.785 .. +0.785 (-45..+45 deg horizon straighten)
uniform float u_rotateZoom;         // inscribed auto-zoom factor >= 1.0

uniform int   u_sourceIsLinear;     // 0 = sRGB texture (decode EOTF), 1 = already Linear float (RAW/16-bit)
uniform int   u_bypass;             // 1 = pure identity passthrough
uniform int   u_isCubeBake;         // 1 = LUT/patch bake (skip spatial vignetting/flash falloff)
uniform int   u_negInvert;          // 1 = DSLR film negative inverter
uniform vec3  u_negBaseRgb;         // calibrated orange mask color in linear RGB
uniform mat3  u_bradfordCat;        // LMS Bradford Chromatic Adaptation matrix
uniform float u_exposureEV;         // -4.0 .. +4.0 EV
uniform float u_highlights;         // -1.0 .. +1.0
uniform float u_shadows;            // -1.0 .. +1.0
uniform float u_whites;             // -1.0 .. +1.0
uniform float u_blacks;             // -1.0 .. +1.0
uniform float u_hiReconstruct;      // 0.0 .. 1.0 clipped channel recovery
uniform float u_drMode;             // 100, 200, 400 (Fujifilm Dynamic Range highlight roll-off)

// v46 Master Darkroom Pre-Exposure Optics & B&W Optical Wratten Filters (in Linear RGB!)
uniform int   u_wrattenMode;        // 0=None, 1=Yellow#8, 2=Orange#16, 3=Red#25, 4=Green#58, 5=Blue#47
uniform float u_preFlash;           // 0.0 .. 1.0 enlarger shadow veil flash
uniform float u_portraitFill;       // 0.0 .. 1.0 3D soft portrait fill light
uniform float u_xenonFlash;         // 0.0 .. 1.0 point-and-shoot inverse-square Xenon flash
uniform float u_flashWarmth;        // -0.5 .. +0.5 Xenon flash warmth balance

// Up to 4 Real-Time Local Darkroom Masks (Radial, Linear Graduated ND, Luminance/Skin Range)
uniform int   u_maskCount;
uniform ivec4 u_maskTypes;          // 0=Off, 1=Radial, 2=LinearGrad, 3=LumaRange, 4=SkinRange
uniform vec4  u_maskGeom[4];        // Radial: (cx, cy, rx, ry) | Linear: (x0, y0, dx, dy)
uniform vec2  u_maskFeatherInv[4];  // (feather 0.05..1.0, invert 0|1)
uniform vec4  u_maskGrade1[4];      // (exposureEV, tempShift, tintShift, contrast)
uniform vec4  u_maskGrade2[4];      // (saturation, softness, rangeCenter, rangeWidth)

float evalLocalMaskWeight(int idx, vec2 globalUv, vec3 lin) {
  int mType = (idx == 0) ? u_maskTypes.x : ((idx == 1) ? u_maskTypes.y : ((idx == 2) ? u_maskTypes.z : u_maskTypes.w));
  if (mType == 0) return 0.0;

  vec4 g = u_maskGeom[idx];
  float feather = max(0.02, u_maskFeatherInv[idx].x);
  float inv = u_maskFeatherInv[idx].y;
  float w = 0.0;

  if (mType == 1) {
    // Radial Spotlight / Vignette Ellipse
    vec2 d = (globalUv - g.xy) / max(vec2(0.02), g.zw);
    float r = length(d);
    w = 1.0 - smoothstep(max(0.0, 1.0 - feather), 1.0 + feather * 0.35, r);
  } else if (mType == 2) {
    // Linear Graduated ND Filter from (x0, y0) to (x1, y1)
    vec2 dir = g.zw - g.xy;
    float len2 = max(1e-4, dot(dir, dir));
    float t = dot(globalUv - g.xy, dir) / len2;
    w = 1.0 - smoothstep(-feather * 0.5, 1.0 + feather * 0.5, t);
  } else if (mType == 3) {
    // Luminance Zone Range Mask
    vec3 lab = linearSrgbToOklab(lin);
    float center = u_maskGrade2[idx].z;
    float halfW = max(0.04, u_maskGrade2[idx].w);
    float dist = abs(lab.x - center);
    w = 1.0 - smoothstep(halfW * (1.0 - feather * 0.5), halfW * (1.0 + feather), dist);
  } else if (mType == 4) {
    // Human Portrait Skin Manifold Mask
    vec3 lab = linearSrgbToOklab(lin);
    float C = length(lab.yz);
    float hDeg = mod(degrees(atan(lab.z, lab.y)) + 360.0, 360.0);
    w = hueWindowDeg(hDeg, 46.0, 28.0)
      * smoothstep(0.012, 0.032, C) * (1.0 - smoothstep(0.14, 0.20, C))
      * smoothstep(0.16, 0.30, lab.x) * (1.0 - smoothstep(0.84, 0.96, lab.x));
  }

  return (inv > 0.5) ? (1.0 - w) : w;
}

void main() {
  vec2 globalUv = u_uvRegion.xy + v_uv * u_uvRegion.zw;

  // Optional Free-Angle Horizon Straightening around frame center
  vec2 sampleUv = globalUv;
  if (abs(u_rotateRad) > 1e-5) {
    vec2 centered = (globalUv - 0.5) * u_imageAspectVec;
    float c = cos(-u_rotateRad), s = sin(-u_rotateRad);
    vec2 rot = mat2(c, -s, s, c) * (centered / max(1.0, u_rotateZoom));
    sampleUv = clamp(rot / u_imageAspectVec + 0.5, 0.0, 1.0);
  }

  vec4 texel = texture(u_sourceTex, sampleUv);
  vec3 lin = (u_sourceIsLinear == 1) ? max(texel.rgb, vec3(0.0)) : srgbToLinear(texel.rgb);

  if (u_bypass == 1) {
    fragColor = vec4(lin, 0.0);
    return;
  }

  // 1. DSLR Negative Film Inverter (calibrated orange-mask Beer-Lambert transmittance inversion)
  if (u_negInvert == 1) {
    vec3 base = max(u_negBaseRgb, vec3(0.04));
    vec3 normT = clamp(lin / base, vec3(0.0012), vec3(1.25));
    vec3 d = -log(normT) / log(10.0);
    lin = pow(vec3(10.0), clamp((d - 0.12) * 1.48 - 1.65, vec3(-4.0), vec3(1.5)));
  }

  // 2. Highlight Reconstruction (smooth ratio-preserving inpainting on clipped digital channels)
  if (u_hiReconstruct > 0.001) {
    float maxC = max(lin.r, max(lin.g, lin.b));
    float minC = min(lin.r, min(lin.g, lin.b));
    float midC = lin.r + lin.g + lin.b - maxC - minC;
    if (maxC > 0.92 && minC < 0.96) {
      float clipW = smoothstep(0.92, 0.999, maxC) * u_hiReconstruct;
      float estL = mix(maxC, midC * 1.15 + 0.08, 0.55);
      vec3 recovered = mix(lin, vec3(estL), clipW * 0.65);
      lin = mix(lin, max(lin, recovered), clipW);
    }
  }

  // 3. LMS Bradford Chromatic Adaptation (White Balance Temp + Tint + Fuji WB Shift)
  lin = max(u_bradfordCat * lin, vec3(0.0));

  // 4. Photographic Exposure EV (exact stops in Linear RGB)
  if (abs(u_exposureEV) > 1e-4) {
    lin *= exp2(u_exposureEV);
  }

  // 4b. Enlarger Sub-Threshold Pre-Flash (opens deep shadow Zone I/II toe in Linear RGB)
  if (u_preFlash > 0.001) {
    float veil = u_preFlash * 0.038;
    lin = lin + veil * (1.0 - smoothstep(0.0, 0.42, luma709(lin)));
  }

  // 4c. 3D Portrait Center Fill & Point-and-Shoot Xenon Flash (spatial inverse-square falloff in Linear RGB)
  if (u_isCubeBake == 0 && (u_portraitFill > 0.001 || u_xenonFlash > 0.001)) {
    vec2 aspectDelta = (globalUv - vec2(0.5, 0.48)) * u_imageAspectVec;
    float r2 = dot(aspectDelta, aspectDelta);
    if (u_portraitFill > 0.001) {
      float wFill = exp(-r2 * 2.6) * u_portraitFill;
      vec3 fillTint = vec3(1.03, 1.00, 0.96);
      float yLin = luma709(lin);
      float shMask = 1.0 - smoothstep(0.18, 0.78, yLin);
      lin *= mix(vec3(1.0), fillTint * (1.0 + 0.58 * shMask), wFill);
    }
    if (u_xenonFlash > 0.001) {
      float falloff = 1.0 / (1.0 + r2 * 4.2);
      vec3 strobeCol = vec3(1.0 + max(0.0, u_flashWarmth) * 0.24, 1.0, 1.04 - u_flashWarmth * 0.24);
      lin *= mix(vec3(1.0), strobeCol * (1.0 + 1.35 * falloff), u_xenonFlash);
    }
  }

  // 4d. Wratten B&W Optical Glass Lens Filters (pure linear spectral channel luminance weighting!)
  if (u_wrattenMode > 0) {
    vec3 wCoef = vec3(0.21267, 0.71515, 0.07218);
    if (u_wrattenMode == 1) wCoef = vec3(0.32, 0.65, 0.03);       // #8 Yellow (deepens blue skies moderately, smooths skin)
    else if (u_wrattenMode == 2) wCoef = vec3(0.46, 0.52, 0.02);  // #16 Orange (dramatic sky separation, warm portraits)
    else if (u_wrattenMode == 3) wCoef = vec3(0.76, 0.22, 0.02);  // #25 Red (stormy dark skies, chalk foliage)
    else if (u_wrattenMode == 4) wCoef = vec3(0.12, 0.78, 0.10);  // #58 Green (lush foliage separation, darker lips)
    else if (u_wrattenMode == 5) wCoef = vec3(0.08, 0.24, 0.68);  // #47 Blue (orthochromatic weathered skin texture)
    float bwY = dot(lin, wCoef);
    lin = vec3(bwY);
  }

  // 5. Fujifilm DR200 / DR400 highlight headroom protection
  if (u_drMode > 150.0) {
    float drStrength = (u_drMode > 300.0) ? 0.42 : 0.22;
    float y = luma709(lin);
    if (y > 0.36) {
      float excess = y - 0.36;
      float yComp = 0.36 + excess / (1.0 + excess * drStrength * 1.6);
      lin *= (yComp / max(1e-5, y));
    }
  }

  // 6. Scene-referred Luminance-Preserving Highlights / Shadows / Whites / Blacks
  if (abs(u_highlights) > 1e-4 || abs(u_shadows) > 1e-4 ||
      abs(u_whites) > 1e-4 || abs(u_blacks) > 1e-4) {
    float y = luma709(lin);
    float yPercep = pow(max(0.0, y), 1.0 / 2.4);

    float wShad = pow(1.0 - smoothstep(0.04, 0.54, yPercep), 1.35);
    float wHi   = pow(smoothstep(0.42, 0.94, yPercep), 1.35);
    float wBlk  = pow(1.0 - smoothstep(0.0, 0.28, yPercep), 1.8);
    float wWht  = pow(smoothstep(0.68, 1.0, yPercep), 1.6);

    float evDelta = u_shadows * 1.15 * wShad
                  + u_highlights * 0.95 * wHi
                  + u_whites * 0.65 * wWht;
    lin *= exp2(evDelta);

    if (abs(u_blacks) > 1e-4) {
      lin = max(vec3(0.0), lin + vec3(u_blacks * 0.032 * wBlk));
    }
  }

  // 7. Local Darkroom Dodge & Burn Masks in Linear RGB / OKLab
  float localSoftness = 0.0;
  if (u_maskCount > 0) {
    for (int i = 0; i < 4; i++) {
      if (i >= u_maskCount) break;
      float mw = evalLocalMaskWeight(i, globalUv, lin);
      if (mw <= 1e-4) continue;
      vec4 g1 = u_maskGrade1[i];
      vec4 g2 = u_maskGrade2[i];

      // Local Exposure Dodge/Burn in Linear stops
      if (abs(g1.x) > 1e-4) {
        lin *= exp2(g1.x * mw);
      }
      // Local Temp / Tint / Contrast / Saturation in OKLab
      if (abs(g1.y) + abs(g1.z) + abs(g1.w) + abs(g2.x) > 1e-4) {
        vec3 lab = linearSrgbToOklab(lin);
        lab.z += g1.y * 0.045 * mw; // Temp warm/cool
        lab.y += g1.z * 0.045 * mw; // Tint green/magenta
        if (abs(g1.w) > 1e-4) {
          float cLoc = clamp(1.0 + g1.w * 0.45 * mw, 0.6, 1.6);
          lab.x = evalFilmicSCurve(clamp(lab.x, 0.0, 1.0), cLoc, 0.0, 1.0);
        }
        if (abs(g2.x) > 1e-4) {
          lab.yz *= max(0.0, 1.0 + g2.x * 0.75 * mw);
        }
        lin = max(vec3(0.0), oklabToLinearSrgbRaw(lab));
      }
      localSoftness = clamp(localSoftness + g2.y * mw, 0.0, 1.0);
    }
  }

  fragColor = vec4(max(lin, vec3(0.0)), localSoftness);
}
`;
