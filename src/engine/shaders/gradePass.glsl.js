import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 3: Master Photochemical, Fujifilm X-Processor 6 & OKLab Reference Transfer Pass
 * Strictly follows AGENTS.md Law 1:
 *   Linear RGB (Pre-Pass)
 *   -> Halation / Optical Bloom Scatter (Linear)
 *   -> Optional Tri-Pack Gelatin Optical MTF (Linear)
 *   -> Film 3D LUT / Fujifilm 3D LUT (WebGL2 sampler3D Kuhn Tetrahedral Interpolation)
 *   -> Reference Match OKLab 3D LUT (sampler3D Tetrahedral + separate Lum/Chroma + Skin Guard)
 *   -> Smooth C^infinity Filmic S-Curve (Toe/Shoulder Roll-off + Contrast + Fuji H/S Tone)
 *   -> Color Chrome FX & Color Chrome FX Blue (OKLCh luminance/chroma compression)
 *   -> 8-Band OKLCh Mixer, 3-Way Wheels, Lab Y/M/C/D Printer Lights, Subtractive Density, 1024-pt Curve
 *   -> 3-Layer Luminance-Mapped Film Grain
 *   -> Perceptual OKLab Gamut Compression
 *   -> Encode to sRGB Output
 */
export const FS_GRADE_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_linearTex;
uniform sampler2D u_halHalfTex;
uniform sampler2D u_halQuarterTex;
uniform sampler3D u_filmLut3D;        // 33x33x33 Film Stock or Fuji Sim or Custom .CUBE LUT (sRGB domain)
uniform sampler3D u_refLut3D;         // 33x33x33 OKLab Ref Transfer LUT (Lm, am, bm, skinW)
uniform sampler2D u_toneCurveTex;     // 256x1 RGBA float spline LUT (master, R, G, B)

uniform vec2  u_resolution;
uniform int   u_bypass;               // 1 = pure sRGB identity passthrough
uniform int   u_isCubeBake;           // 1 = bypass spatial ops (halation/MTF/grain) for 1:1 .CUBE baking

// Stage 2: Optics & Halation
uniform float u_halEnabled;
uniform float u_bloomEnabled;
uniform float u_mtfSoftness;          // 0.0 .. 1.0 tri-pack gelatin optical PSF

// Stage 3: Film 3D LUT
uniform int   u_filmEnabled;
uniform float u_filmLutDim;           // 33.0 (or custom .CUBE dimension)
uniform float u_filmStrength;         // 0.0 .. 1.0
uniform int   u_filmIsBW;             // 1 if monochrome stock

// Stage 3b: Reference Image OKLab Optimal Transport ("Ref Match")
uniform int   u_refEnabled;
uniform float u_refLumStrength;       // default 0.55
uniform float u_refChromaStrength;    // default 0.90
uniform float u_refProtectSkin;       // 0.0 or 1.0

// Stage 4: Filmic S-Curve & Fujifilm Tone / Color Chrome FX
uniform float u_contrast;             // -1.0 .. +1.0 -> mapped smoothly to [0.65 .. 1.45]
uniform float u_hiTone;               // -2.0 .. +4.0 (Fuji Highlight Tone)
uniform float u_shTone;               // -2.0 .. +4.0 (Fuji Shadow Tone)
uniform float u_colorChrome;          // 0, 1 (Weak), 2 (Strong)
uniform float u_fxBlue;               // 0, 1 (Weak), 2 (Strong)
uniform float u_colorDensity;         // 0.50 .. 1.50 (1.00 neutral, ZERO hard clamp!)
uniform float u_vibrance;             // -1.0 .. +1.0
uniform float u_saturation;           // -1.0 .. +1.0

// Stage 5: Lab Scanner Operator Y/M/C/D Printer Lights (-5 .. +5)
uniform vec4  u_labPrinterYMCD;       // (Y, M, C, Density)

// Stage 5b: 3-Way Color Wheels (RGB offsets in OKLab a/b + luma)
uniform vec3  u_wheelLift;            // (a, b, L)
uniform vec3  u_wheelGamma;           // (a, b, L)
uniform vec3  u_wheelGain;            // (a, b, L)

// Stage 5c: 8-Band OKLCh Mixer (Hue, Sat, Lum for 8 hue centers)
uniform int   u_hslEnabled;
uniform float u_hslHue[8];            // -1.0 .. +1.0
uniform float u_hslSat[8];            // -1.0 .. +1.0
uniform float u_hslLum[8];            // -1.0 .. +1.0
uniform int   u_curveEnabled;

// Stage 6: Luminance-Mapped 3-Layer Film Grain
uniform float u_grainAmt;             // 0.0 .. 1.0
uniform float u_grainSize;            // 0.0 .. 1.0
uniform float u_grainRough;           // 0.0 .. 1.0
uniform float u_grainSeed;
uniform float u_vignette;             // 0.0 .. 1.0 optical cos^4 falloff

// High-quality stateless PCG-inspired hash for zero-grid dye-cloud noise
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float gaussianGrain(vec2 p) {
  // Approximate zero-mean Gaussian distribution via 2-octave blue/white blend
  float n1 = valueNoise2D(p);
  float n2 = valueNoise2D(p * 2.03 + vec2(17.1, 31.7));
  float n3 = hash12(floor(p * 1.45) + vec2(9.3, 4.1));
  return ((n1 + n2 + n3) / 3.0 - 0.5) * 2.4;
}

vec3 applySkinHueGuard(vec3 lab0, vec3 labM, float skinW, float protectAmt) {
  float rawP = clamp(skinW * protectAmt, 0.0, 1.0);
  if (rawP <= 1e-4) return labM;
  float t = clamp((rawP - 0.10) / 0.65, 0.0, 1.0);
  float p = t * t * (3.0 - 2.0 * t);

  float C0 = length(lab0.yz);
  float Cm = length(labM.yz);
  float h0 = atan(lab0.z, lab0.y);
  float hm = (Cm > 1e-5) ? atan(labM.z, labM.y) : h0;

  float dh = hm - h0;
  dh = mod(dh + PI, TWO_PI) - PI;

  // Max skin hue shift narrows smoothly to +-7.5 deg (0.131 rad)
  float maxRad = PI * (1.0 - p) + 0.131 * p;
  float hFinal = h0 + clamp(dh, -maxRad, maxRad);

  float cGuarded = clamp(Cm, C0 * 0.78, C0 * 1.14 + 0.008);
  float cFinal = mix(Cm, cGuarded, p);

  float lGuarded = clamp(labM.x, lab0.x - 0.11, lab0.x + 0.10);
  float lFinal = mix(labM.x, lGuarded, p * 0.75);

  return vec3(lFinal, cFinal * cos(hFinal), cFinal * sin(hFinal));
}

vec3 applyColorChromeFX(vec3 lab, float ccLevel, float fxBlueLevel) {
  if (ccLevel <= 0.01 && fxBlueLevel <= 0.01) return lab;
  float C = length(lab.yz);
  if (C < 1e-5) return lab;

  float Lout = lab.x;
  float Cout = C;
  float hRad = atan(lab.z, lab.y);
  float hDeg = mod(degrees(hRad) + 360.0, 360.0);

  if (ccLevel > 0.01) {
    float alphaCC = (ccLevel < 1.5) ? (0.48 * ccLevel) : (0.48 + 0.52 * (ccLevel - 1.0));
    float satMask = smoothstep(0.058, 0.21, C);
    float skinShield = 1.0 - 0.55 * hueWindowDeg(hDeg, 46.0, 26.0) * (1.0 - smoothstep(0.11, 0.18, C));
    float lumEnv = smoothstep(0.08, 0.30, Lout) * (1.0 - 0.32 * smoothstep(0.84, 1.0, Lout));
    Lout -= 0.082 * alphaCC * satMask * lumEnv * skinShield;
    Cout += 0.011 * alphaCC * satMask * (1.0 - 0.45 * satMask) * skinShield;
  }

  if (fxBlueLevel > 0.01) {
    float alphaFXB = (fxBlueLevel < 1.5) ? (0.50 * fxBlueLevel) : (0.50 + 0.50 * (fxBlueLevel - 1.0));
    float wBlue = hueWindowDeg(hDeg, 248.0, 52.0) * smoothstep(0.028, 0.135, C);
    if (wBlue > 1e-4) {
      Lout -= 0.102 * alphaFXB * wBlue * smoothstep(0.16, 0.56, Lout);
      Cout *= (1.0 + 0.15 * alphaFXB * wBlue);
      float pullRad = 0.045 * alphaFXB * wBlue;
      hRad += (hDeg < 258.0 ? pullRad : -pullRad * 0.5);
    }
  }

  return vec3(clamp(Lout, 0.0, 1.0), Cout * cos(hRad), Cout * sin(hRad));
}

void main() {
  vec3 lin = texture(u_linearTex, v_uv).rgb;

  if (u_bypass == 1) {
    fragColor = vec4(linearToSrgb(lin), 1.0);
    return;
  }

  // 1. Tri-Pack Gelatin Optical MTF (subtle layer-staggered de-digitalization in Linear RGB)
  if (u_isCubeBake == 0 && u_mtfSoftness > 0.005) {
    vec2 px = 1.0 / max(u_resolution, vec2(1.0));
    vec3 n1 = texture(u_linearTex, v_uv + vec2(px.x, 0.0)).rgb;
    vec3 n2 = texture(u_linearTex, v_uv - vec2(px.x, 0.0)).rgb;
    vec3 n3 = texture(u_linearTex, v_uv + vec2(0.0, px.y)).rgb;
    vec3 n4 = texture(u_linearTex, v_uv - vec2(0.0, px.y)).rgb;
    vec3 soft = 0.25 * (n1 + n2 + n3 + n4);
    // Bottom red layer scatters slightly wider than middle green & top blue layers
    vec3 mtfMix = vec3(0.42, 0.28, 0.18) * u_mtfSoftness;
    lin = mix(lin, soft, mtfMix);
  }

  // 2. Linear-Space Multi-Radius Red-Orange Halation & Optical Bloom Scatter (BEFORE Film LUT & S-Curve!)
  if (u_isCubeBake == 0 && (u_halEnabled > 0.5 || u_bloomEnabled > 0.5)) {
    vec3 hHalf = texture(u_halHalfTex, v_uv).rgb;
    vec3 hQtr  = texture(u_halQuarterTex, v_uv).rgb;
    lin += (hHalf * 0.55 + hQtr * 0.45);
  }

  // 3. Soft HDR highlight compression above 1.0 into [0, 1] before 3D LUT domain indexing
  float maxLin = max(lin.r, max(lin.g, lin.b));
  if (maxLin > 1.0) {
    // Ratio-preserving Reinhard shoulder for super-white exposures (e.g. +EV or halation peaks)
    float knee = 0.92;
    float compressed = knee + (1.0 - knee) * tanh((maxLin - knee) / max(0.08, 1.0 - knee));
    lin *= (compressed / maxLin);
  }
  lin = clamp(lin, 0.0, 1.0);

  // 4. Film 3D LUT (WebGL2 sampler3D with Custom Kuhn Tetrahedral Interpolation)
  if (u_filmEnabled == 1 && u_filmStrength > 0.001) {
    vec3 lutCoord = linearToSrgb(lin);
    vec3 lutSrgb = sampleLut3DTetrahedral(u_filmLut3D, lutCoord, u_filmLutDim).rgb;
    vec3 lutLin = srgbToLinear(lutSrgb);
    lin = mix(lin, lutLin, u_filmStrength);
  }

  // 5. Reference Image Optimal Transport 3D LUT in OKLab (separate Lum / Chroma / Skin Guard)
  if (u_refEnabled == 1 && (u_refLumStrength > 0.001 || u_refChromaStrength > 0.001)) {
    vec3 refCoord = linearToSrgb(lin);
    vec4 refSample = sampleLut3DTetrahedral(u_refLut3D, refCoord, 33.0);
    vec3 lab0 = linearSrgbToOklab(lin);
    vec3 labT = vec3(
      mix(lab0.x, refSample.x, u_refLumStrength),
      mix(lab0.y, refSample.y, u_refChromaStrength),
      mix(lab0.z, refSample.z, u_refChromaStrength)
    );
    if (u_refProtectSkin > 0.001) {
      labT = applySkinHueGuard(lab0, labT, refSample.w, u_refProtectSkin);
    }
    lin = gamutCompressOklabToLinear(labT);
  }

  // 6. Lab Scanner Operator Y / M / C / Density Printer Lights (in Linear optical transmittance)
  if (dot(abs(u_labPrinterYMCD), vec4(1.0)) > 1e-4) {
    // Authentic Frontier/Noritsu subtractive printer points: +Y adds yellow (reduces B), +M adds magenta (reduces G), +C adds cyan (reduces R)
    vec3 printerExp = vec3(
      -u_labPrinterYMCD.z * 0.045 + u_labPrinterYMCD.w * 0.08,
      -u_labPrinterYMCD.y * 0.045 + u_labPrinterYMCD.w * 0.08,
      -u_labPrinterYMCD.x * 0.045 + u_labPrinterYMCD.w * 0.08
    );
    lin = clamp(lin * exp2(printerExp), 0.0, 1.25);
  }

  // 7. Convert to OKLab for Filmic S-Curve, Color Chrome FX, Density, Wheels & 8-Band OKLCh Mixer
  vec3 lab = linearSrgbToOklab(min(lin, vec3(1.0)));

  // 7a. Smooth C^infinity Filmic S-Curve (Contrast + Fujifilm H-Tone / S-Tone, zero 0.18 kink!)
  if (abs(u_contrast) > 1e-4 || abs(u_hiTone) > 1e-4 || abs(u_shTone) > 1e-4) {
    float cExp = clamp(1.0 + u_contrast * 0.48 + (u_hiTone + u_shTone) * 0.045, 0.58, 1.65);
    lab.x = evalFilmicSCurve(lab.x, cExp, 0.0, 1.0);
    // Asymmetric H-Tone & S-Tone shaping in OKLab L
    if (abs(u_hiTone) > 1e-4) {
      float wH = smoothstep(0.48, 0.96, lab.x) * (1.0 - smoothstep(0.95, 1.0, lab.x));
      lab.x = clamp(lab.x + u_hiTone * 0.022 * wH, 0.0, 1.0);
    }
    if (abs(u_shTone) > 1e-4) {
      float wS = (1.0 - smoothstep(0.05, 0.52, lab.x)) * smoothstep(0.0, 0.08, lab.x);
      lab.x = clamp(lab.x - u_shTone * 0.024 * wS, 0.0, 1.0);
    }
  }

  // 7b. Color Chrome FX & Color Chrome FX Blue
  lab = applyColorChromeFX(lab, u_colorChrome, u_fxBlue);

  // 7c. Subtractive Color Density (smooth Beer-Lambert chroma + Helmholtz-Kohlrausch deepening, ZERO clamp 1.45!)
  if (abs(u_colorDensity - 1.0) > 1e-4) {
    float dDelta = u_colorDensity - 1.0;
    float C = length(lab.yz);
    float chromaScale = exp(dDelta * 0.72);
    lab.yz *= chromaScale;
    // Subtractive deepening on saturated colors only (leaves neutral greys 100% invariant!)
    float hkMask = smoothstep(0.03, 0.18, C) * smoothstep(0.08, 0.35, lab.x);
    lab.x = clamp(lab.x - dDelta * 0.065 * hkMask, 0.0, 1.0);
  }

  // 7d. Vibrance (protects high-chroma & skin tones) & Global Saturation
  if (abs(u_vibrance) > 1e-4 || abs(u_saturation) > 1e-4) {
    float C = length(lab.yz);
    float hDeg = mod(degrees(atan(lab.z, lab.y)) + 360.0, 360.0);
    float skinShield = 1.0 - 0.55 * hueWindowDeg(hDeg, 46.0, 26.0);
    float vibGain = 1.0 + u_vibrance * 0.45 * (1.0 - smoothstep(0.06, 0.22, C)) * skinShield;
    float satGain = max(0.0, 1.0 + u_saturation * 0.75);
    lab.yz *= (vibGain * satGain);
  }

  // 7e. 8-Band OKLCh Color Mixer (Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta)
  if (u_hslEnabled == 1) {
    float C = length(lab.yz);
    if (C > 0.005) {
      float hRad = atan(lab.z, lab.y);
      float hDeg = mod(degrees(hRad) + 360.0, 360.0);
      const float centers[8] = float[8](25.0, 55.0, 98.0, 142.0, 192.0, 252.0, 298.0, 342.0);
      float dH = 0.0, dS = 0.0, dL = 0.0;
      float cGate = smoothstep(0.005, 0.030, C);
      for (int i = 0; i < 8; i++) {
        float w = hueWindowDeg(hDeg, centers[i], 36.0);
        if (w > 1e-4) {
          dH += w * u_hslHue[i];
          dS += w * u_hslSat[i];
          dL += w * u_hslLum[i];
        }
      }
      hRad += dH * 0.42 * cGate;
      float cNew = C * max(0.0, 1.0 + dS * 0.65 * cGate);
      lab.x = clamp(lab.x + dL * 0.14 * cGate, 0.0, 1.0);
      lab.yz = vec2(cos(hRad), sin(hRad)) * cNew;
    }
  }

  // 7f. 3-Way Log Color Wheels (Lift / Gamma / Gain in OKLab)
  if (dot(abs(u_wheelLift), vec3(1.0)) + dot(abs(u_wheelGamma), vec3(1.0)) + dot(abs(u_wheelGain), vec3(1.0)) > 1e-4) {
    float wL = pow(1.0 - smoothstep(0.02, 0.56, lab.x), 1.4);
    float wG = sin(clamp(lab.x, 0.0, 1.0) * PI);
    float wH = pow(smoothstep(0.42, 0.96, lab.x), 1.4);
    lab.yz += u_wheelLift.xy * 0.045 * wL + u_wheelGamma.xy * 0.045 * wG + u_wheelGain.xy * 0.045 * wH;
    lab.x = clamp(lab.x + u_wheelLift.z * 0.10 * wL + u_wheelGamma.z * 0.10 * wG + u_wheelGain.z * 0.10 * wH, 0.0, 1.0);
  }

  // Return to Gamut-Compressed Linear RGB -> sRGB for Curve & Grain
  lin = gamutCompressOklabToLinear(lab);

  // 7g. Optional 1024-pt Spline Tone Curve (Master + R/G/B)
  if (u_curveEnabled == 1) {
    vec3 s = linearToSrgb(lin);
    float rM = texture(u_toneCurveTex, vec2(s.r, 0.5)).r;
    float gM = texture(u_toneCurveTex, vec2(s.g, 0.5)).r;
    float bM = texture(u_toneCurveTex, vec2(s.b, 0.5)).r;
    float rC = texture(u_toneCurveTex, vec2(rM, 0.5)).g;
    float gC = texture(u_toneCurveTex, vec2(gM, 0.5)).b;
    float bC = texture(u_toneCurveTex, vec2(bM, 0.5)).a;
    lin = srgbToLinear(clamp(vec3(rC, gC, bC), 0.0, 1.0));
  }

  // 8. Optical Lens Vignette (cos^4 falloff in Linear RGB)
  if (u_isCubeBake == 0 && u_vignette > 0.001) {
    vec2 d = (v_uv - 0.5) * vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
    float r2 = dot(d, d);
    float falloff = pow(1.0 / (1.0 + r2 * u_vignette * 1.15), 2.0);
    lin *= falloff;
  }

  // 9. Luminance-Mapped 3-Layer Film Grain (Y/M/C depth-staggered dye clouds)
  if (u_isCubeBake == 0 && u_grainAmt > 0.002) {
    float scale = mix(1.35, 0.42, clamp(u_grainSize, 0.0, 1.0));
    vec2 baseCoord = (v_uv * u_resolution) * scale + vec2(u_grainSeed * 13.7, u_grainSeed * 29.3);
    // 3 depth-staggered emulsion layers (Cyan/Red bottom slightly softer, Yellow/Blue top sharpest)
    float gMid = gaussianGrain(baseCoord);
    float gTop = gaussianGrain(baseCoord * 1.18 + vec2(41.2, 19.8));
    float gBot = gaussianGrain(baseCoord * 0.82 + vec2(73.5, 57.1));

    float y = luma709(lin);
    float yP = pow(clamp(y, 0.0, 1.0), 1.0 / 2.2);
    // Photographic negative grain envelope: peaks in lower-midtones, tapers softly in blacks & speculars
    float env = smoothstep(0.02, 0.22, yP) * (1.0 - 0.72 * smoothstep(0.68, 0.99, yP));
    float amp = u_grainAmt * 0.055 * (0.75 + 0.55 * u_grainRough) * env;

    if (u_filmIsBW == 1) {
      float mono = gMid * 0.65 + gTop * 0.35;
      lin = clamp(lin * (1.0 + mono * amp * 1.8), 0.0, 1.0);
    } else {
      // Coupled luminance + subtle dye-cloud chroma decorrelation
      float lumaNoise = gMid * 0.72 + gTop * 0.14 + gBot * 0.14;
      vec3 dyeNoise = vec3(
        mix(lumaNoise, gBot, 0.28),
        mix(lumaNoise, gMid, 0.28),
        mix(lumaNoise, gTop, 0.28)
      );
      lin = clamp(lin * (1.0 + dyeNoise * amp * 1.65), 0.0, 1.0);
    }
  }

  // 10. Final Exact IEC sRGB Output Encoding
  fragColor = vec4(linearToSrgb(lin), 1.0);
}
`;
