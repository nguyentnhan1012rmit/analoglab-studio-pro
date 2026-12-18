import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 3: Master 16-Bit Photochemical, Lab Scanner/Push-Pull, X-Processor 6 & OKLab Reference Pass
 * Strictly follows AGENTS.md Law 1:
 *   Linear RGB (Pre-Pass)
 *   -> Resolution-Independent Tri-Pack Gelatin MTF & Image-Carrying Cellular Crystal Micro-Jitter
 *   -> 5-Mip Inverse-Power Linear Halation / Bloom / Black Pro-Mist Scatter
 *   -> 16-Bit Film 3D LUT / Fujifilm 3D LUT (WebGL2 RGBA16F sampler3D Kuhn Tetrahedral Interpolation)
 *   -> Post-Film OKLab Reference Match 3D LUT (sampler3D Tetrahedral + Lum/Chroma + Skin Guard)
 *   -> Lab Scanner / Print Paper D-min & Push/Pull Chemistry + Smooth C^inf Filmic S-Curve
 *   -> Chemical DIR Clarity (Eberhard Mid-Band Acutance) + Color Chrome FX & FX Blue
 *   -> 8-Band OKLCh Mixer, 2D 3-Way Wheels, Lab Y/M/C/D Printer Lights, Subtractive Density, 16-Bit Curve
 *   -> Physical Gate Millimeter Cellular 3-Layer Dye-Cloud Grain
 *   -> Perceptual OKLab Gamut Compression -> Encode to sRGB Output
 */
export const FS_GRADE_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_linearTex;
uniform sampler2D u_mip1Tex;          // 1/2 res pyramid (.rgb = scatter, .a = OKLab L)
uniform sampler2D u_mip2Tex;          // 1/4 res pyramid
uniform sampler2D u_mip3Tex;          // 1/8 res pyramid
uniform sampler2D u_mip4Tex;          // 1/16 res pyramid
uniform sampler2D u_mip5Tex;          // 1/32 res pyramid
uniform sampler3D u_filmLut3D;        // 16-bit RGBA16F 33^3 Film Stock / Fuji Sim / Custom .CUBE
uniform sampler3D u_refLut3D;         // 32-bit float 33^3 OKLab Ref Transfer LUT (Lm, am, bm, skinW)
uniform sampler2D u_toneCurveTex;     // 256x1 RGBA float spline LUT (master, R, G, B)
uniform sampler2D u_origSourceTex;    // Raw decoded source for Master Look Intensity & Global Skin Guard

uniform vec4  u_uvRegion;             // (u0, v0, uSpan, vSpan) for seamless 8K tiled export
uniform vec2  u_resolution;
uniform vec2  u_imageAspectVec;
uniform float u_rotateRad;
uniform float u_rotateZoom;
uniform int   u_origSourceIsLinear;
uniform int   u_outputGamut;          // 0 = sRGB, 1 = Display-P3
uniform int   u_bypass;
uniform int   u_isCubeBake;
uniform float u_masterIntensity;      // 0.0 .. 1.50 (1.0 = full grade)
uniform float u_hkBrilliance;         // 0.0 .. 1.00 Helmholtz-Kohlrausch reversal vibrancy
uniform float u_skinProtect;          // 0.0 .. 1.00 Global skin hue guard
uniform int   u_grainModel;           // 0 = Cellular Dye-Cloud, 1 = Stochastic Silver Halide Crystal

// Physical Film Gate & 5-Mip Optics
uniform vec2  u_virtualGrainDomain;   // Physical film gate cells (e.g. 2400x1600 for 35mm, invariant to FBO px!)
uniform float u_grainNyquistGain;     // Anti-aliasing variance factor when zoomed out
uniform float u_gateScaleVs35;        // Optical scale vs 35mm (Super 8 > 1, Medium/Large Format < 1)
uniform float u_scatterActive;        // 1.0 when halation, bloom, or pro-mist active
uniform float u_mtfSoftness;          // 0.0 .. 1.0 tri-pack gelatin optical PSF
uniform float u_dirClarity;           // -1.0 .. +1.0 Eberhard mid-band chemical micro-contrast

// Film 3D LUT
uniform int   u_filmEnabled;
uniform float u_filmLutDim;
uniform float u_filmStrength;
uniform int   u_filmIsBW;

// Lab Scanner, Print Media & Push/Pull Chemistry (Phase 1)
uniform vec3  u_labCurveParams;       // (gammaMult, toeFloor, shoulderCeil)
uniform vec3  u_paperDminRgb;         // Paper D-min highlight tint in Linear RGB
uniform vec4  u_labZoneTintsAB;       // (shA, shB, hiA, hiB) OKLab split-zone dye veil
uniform float u_labChromaScale;       // Scanner saturation factor (0.0 for B&W Ilford MG)

// Reference Image Optimal Transport ("Ref Match" — AGENTS.md Law 3)
uniform int   u_refEnabled;
uniform float u_refLumStrength;       // default 0.55
uniform float u_refChromaStrength;    // default 0.90
uniform float u_refProtectSkin;       // 0.0 or 1.0

// Filmic S-Curve & Fujifilm Tone / Color Chrome FX
uniform float u_contrast;
uniform float u_hiTone;
uniform float u_shTone;
uniform float u_colorChrome;
uniform float u_fxBlue;
uniform float u_colorDensity;
uniform float u_vibrance;
uniform float u_saturation;

// Lab Scanner Operator Y/M/C/D Printer Lights (-5 .. +5)
uniform vec4  u_labPrinterYMCD;

// 2D 3-Way Log Color Wheels (a, b, L)
uniform vec3  u_wheelLift;
uniform vec3  u_wheelGamma;
uniform vec3  u_wheelGain;

// 8-Band OKLCh Mixer & Spline Curve
uniform int   u_hslEnabled;
uniform float u_hslHue[8];
uniform float u_hslSat[8];
uniform float u_hslLum[8];
uniform int   u_curveEnabled;

// Physical Cellular 3-Layer Film Grain & Vignette
uniform float u_grainAmt;
uniform float u_grainSize;
uniform float u_grainRough;
uniform float u_grainSeed;
uniform float u_vignette;

// High-precision stateless PCG-style hash22 & cellular halide noise
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Stochastic Cellular Halide Crystal / Blue-Noise-Like Bandpass Dye Cloud
float cellularDyeCloud(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);

  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  float low = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);

  // High-frequency Poisson-like crystal center distance modulation (bandpass blue-noise spectrum!)
  vec2 jitter = hash22(i + vec2(19.7, 47.3));
  float dist = length(f - jitter);
  float crystal = 1.0 - smoothstep(0.0, 0.85, dist);

  float fine = hash12(floor(p * 1.93) + vec2(11.3, 7.9));
  return ((low * 0.42 + crystal * 0.36 + fine * 0.22) - 0.485) * 2.55;
}

// Crisp High-Acutance Stochastic Poisson Silver Halide Crystal Grain (B&W / Kodachrome / Push)
float stochasticSilverGrain(vec2 p) {
  vec2 i = floor(p * 1.35);
  vec2 f = fract(p * 1.35);
  float acc = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 cell = i + vec2(float(dx), float(dy));
      vec2 rnd = hash22(cell + vec2(7.13, 23.41));
      vec2 d = (vec2(float(dx), float(dy)) + rnd) - f;
      float r2 = dot(d, d);
      float w = exp(-r2 * 4.8) * (rnd.x - 0.48);
      acc += w;
    }
  }
  return clamp(acc * 2.35, -1.35, 1.35);
}

float evalOklabSkinWeight(vec3 lab) {
  float C = length(lab.yz);
  float hDeg = mod(degrees(atan(lab.z, lab.y)) + 360.0, 360.0);
  return hueWindowDeg(hDeg, 46.0, 28.0)
    * smoothstep(0.012, 0.032, C) * (1.0 - smoothstep(0.14, 0.20, C))
    * smoothstep(0.16, 0.30, lab.x) * (1.0 - smoothstep(0.84, 0.96, lab.x));
}

vec3 sampleOrigSourceLinear(vec2 globalUv) {
  vec2 sUv = globalUv;
  if (abs(u_rotateRad) > 1e-5) {
    vec2 centered = (globalUv - 0.5) * u_imageAspectVec;
    float c = cos(-u_rotateRad), s = sin(-u_rotateRad);
    vec2 rot = mat2(c, -s, s, c) * (centered / max(1.0, u_rotateZoom));
    sUv = clamp(rot / u_imageAspectVec + 0.5, 0.0, 1.0);
  }
  vec3 raw = texture(u_origSourceTex, sUv).rgb;
  return (u_origSourceIsLinear == 1) ? max(raw, vec3(0.0)) : srgbToLinear(raw);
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

  float dh = mod(hm - h0 + PI, TWO_PI) - PI;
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
  vec2 globalUv = u_uvRegion.xy + v_uv * u_uvRegion.zw;

  // Image-carrying grain micro-jitter: subtly breaks up razor-sharp digital CMOS edges into halide cells
  vec2 sampleUv = v_uv;
  float pitchScale = mix(1.45, 0.42, clamp(u_grainSize, 0.0, 1.0));
  vec2 gateCoord = globalUv * u_virtualGrainDomain * pitchScale + vec2(u_grainSeed * 13.7, u_grainSeed * 29.3);

  if (u_isCubeBake == 0 && u_grainAmt > 0.02) {
    vec2 cellJit = (hash22(floor(gateCoord)) - 0.5) * (u_grainAmt * 0.75);
    sampleUv = clamp(v_uv + (cellJit / max(u_virtualGrainDomain, vec2(200.0))) / max(u_uvRegion.zw, vec2(0.01)), 0.0, 1.0);
  }

  vec4 preTexel = texture(u_linearTex, sampleUv);
  vec3 lin = preTexel.rgb;
  float localMaskSoftness = preTexel.a;

  if (u_bypass == 1) {
    fragColor = vec4(encodeOutputColor(lin, u_outputGamut), 1.0);
    return;
  }

  // 1. Resolution-Independent Tri-Pack Gelatin Optical MTF (+ Local Mask Softness)
  float effSoftness = clamp(u_mtfSoftness + localMaskSoftness * 0.85, 0.0, 1.0);
  if (u_isCubeBake == 0 && effSoftness > 0.005) {
    // Step size locked to physical gate millimeters rather than FBO pixel resolution!
    vec2 gateStep = (vec2(1.15) * u_gateScaleVs35 / max(u_virtualGrainDomain, vec2(400.0))) / max(u_uvRegion.zw, vec2(0.01));
    vec3 n1 = texture(u_linearTex, clamp(sampleUv + vec2(gateStep.x, 0.0), 0.0, 1.0)).rgb;
    vec3 n2 = texture(u_linearTex, clamp(sampleUv - vec2(gateStep.x, 0.0), 0.0, 1.0)).rgb;
    vec3 n3 = texture(u_linearTex, clamp(sampleUv + vec2(0.0, gateStep.y), 0.0, 1.0)).rgb;
    vec3 n4 = texture(u_linearTex, clamp(sampleUv - vec2(0.0, gateStep.y), 0.0, 1.0)).rgb;
    vec3 soft = 0.25 * (n1 + n2 + n3 + n4);
    vec3 mtfMix = vec3(0.46, 0.32, 0.20) * effSoftness;
    lin = mix(lin, soft, mtfMix);
  }

  // 2. 5-Mip Heavy-Tailed Inverse-Power Linear Halation, Bloom & Black Pro-Mist Scatter
  if (u_isCubeBake == 0 && u_scatterActive > 0.5) {
    vec3 s1 = texture(u_mip1Tex, v_uv).rgb;
    vec3 s2 = texture(u_mip2Tex, v_uv).rgb;
    vec3 s3 = texture(u_mip3Tex, v_uv).rgb;
    vec3 s4 = texture(u_mip4Tex, v_uv).rgb;
    vec3 s5 = texture(u_mip5Tex, v_uv).rgb;
    // Synthesize I(r) ~ (1 + r^2/r0^2)^-1.5 power-law optical scatter profile
    lin += (s1 * 0.32 + s2 * 0.26 + s3 * 0.19 + s4 * 0.14 + s5 * 0.09);
  }

  // 3. Soft HDR highlight shoulder compression above 1.0 into [0, 1] before 16-bit 3D LUT
  float maxLin = max(lin.r, max(lin.g, lin.b));
  if (maxLin > 1.0) {
    float knee = 0.92;
    float compressed = knee + (1.0 - knee) * tanh((maxLin - knee) / max(0.08, 1.0 - knee));
    lin *= (compressed / maxLin);
  }
  lin = clamp(lin, 0.0, 1.0);

  // 4. 16-Bit Film 3D LUT (WebGL2 RGBA16F sampler3D with Custom Kuhn Tetrahedral Interpolation)
  if (u_filmEnabled == 1 && u_filmStrength > 0.001) {
    vec3 lutCoord = linearToSrgb(lin);
    vec3 lutSrgb = sampleLut3DTetrahedral(u_filmLut3D, lutCoord, u_filmLutDim).rgb;
    vec3 lutLin = srgbToLinear(lutSrgb);
    lin = mix(lin, lutLin, u_filmStrength);
  }

  // 5. Post-Film OKLab Reference Optimal Transport 3D LUT (Lum / Chroma / Skin Guard)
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

  // 6. Lab Scanner Operator Y / M / C / Density Printer Lights + Paper D-min Tint
  if (dot(abs(u_labPrinterYMCD), vec4(1.0)) > 1e-4) {
    vec3 printerExp = vec3(
      -u_labPrinterYMCD.z * 0.045 + u_labPrinterYMCD.w * 0.08,
      -u_labPrinterYMCD.y * 0.045 + u_labPrinterYMCD.w * 0.08,
      -u_labPrinterYMCD.x * 0.045 + u_labPrinterYMCD.w * 0.08
    );
    lin = clamp(lin * exp2(printerExp), 0.0, 1.25);
  }
  // Apply Print Paper D-min ivory base smoothly onto upper highlights in Authentic Lab mode
  float yPreLab = luma709(lin);
  lin *= mix(vec3(1.0), u_paperDminRgb, smoothstep(0.35, 0.95, yPreLab));

  // 7. Perceptual OKLab Grading: Push/Pull + Lab Scanner S-Curve + DIR Clarity + Color Chrome FX
  vec3 lab = linearSrgbToOklab(min(lin, vec3(1.0)));

  // 7a. Combined Smooth C^infinity Filmic S-Curve (Contrast + Lab Scanner + Push/Pull + Fuji H/S Tone)
  float totalGamma = u_labCurveParams.x * (1.0 + u_contrast * 0.48 + (u_hiTone + u_shTone) * 0.045);
  if (abs(totalGamma - 1.0) > 1e-4 || u_labCurveParams.y > 1e-4 || u_labCurveParams.z < 0.9999 ||
      abs(u_hiTone) > 1e-4 || abs(u_shTone) > 1e-4) {
    float cExp = clamp(totalGamma, 0.52, 1.85);
    lab.x = evalFilmicSCurve(lab.x, cExp, u_labCurveParams.y, u_labCurveParams.z);
    if (abs(u_hiTone) > 1e-4) {
      float wH = smoothstep(0.48, 0.96, lab.x) * (1.0 - smoothstep(0.95, 1.0, lab.x));
      lab.x = clamp(lab.x + u_hiTone * 0.022 * wH, 0.0, 1.0);
    }
    if (abs(u_shTone) > 1e-4) {
      float wS = (1.0 - smoothstep(0.05, 0.52, lab.x)) * smoothstep(0.0, 0.08, lab.x);
      lab.x = clamp(lab.x - u_shTone * 0.024 * wS, 0.0, 1.0);
    }
  }

  // 7b. Authentic Lab Scan Split-Zone Dye Veil & Push Base-Fog Crossover
  if (dot(abs(u_labZoneTintsAB), vec4(1.0)) > 1e-5) {
    float wLabSh = pow(1.0 - smoothstep(0.05, 0.55, lab.x), 1.3);
    float wLabHi = pow(smoothstep(0.45, 0.96, lab.x), 1.3);
    lab.yz += u_labZoneTintsAB.xy * wLabSh + u_labZoneTintsAB.zw * wLabHi;
  }
  lab.yz *= u_labChromaScale;

  // 7c. Chemical DIR Clarity / Eberhard Adjacency Micro-Contrast (mid-band 2-8 lp/mm from 5-mip pyramid!)
  if (u_isCubeBake == 0 && abs(u_dirClarity) > 0.005) {
    float lBroad = 0.55 * texture(u_mip2Tex, v_uv).a + 0.45 * texture(u_mip3Tex, v_uv).a;
    float detail = lab.x - lBroad;
    // Soft tanh halo suppression prevents artificial digital ringing on extreme edges
    float haloGuarded = 0.14 * tanh(detail / 0.14);
    float midMask = smoothstep(0.04, 0.24, lab.x) * (1.0 - 0.55 * smoothstep(0.82, 0.99, lab.x));
    lab.x = clamp(lab.x + haloGuarded * u_dirClarity * 0.85 * midMask, 0.0, 1.0);
  }

  // 7d. Color Chrome FX & Color Chrome FX Blue
  lab = applyColorChromeFX(lab, u_colorChrome, u_fxBlue);

  // 7e. Subtractive Color Density (smooth Beer-Lambert + Helmholtz-Kohlrausch deepening)
  if (abs(u_colorDensity - 1.0) > 1e-4) {
    float dDelta = u_colorDensity - 1.0;
    float C = length(lab.yz);
    lab.yz *= exp(dDelta * 0.72);
    float hkMask = smoothstep(0.03, 0.18, C) * smoothstep(0.08, 0.35, lab.x);
    lab.x = clamp(lab.x - dDelta * 0.065 * hkMask, 0.0, 1.0);
  }

  // 7e-bis. Slide HK Brilliance (Helmholtz-Kohlrausch perceptual chroma brilliance lift, zero neutral tint)
  if (u_hkBrilliance > 0.001) {
    float C = length(lab.yz);
    float cMask = smoothstep(0.025, 0.14, C) * (1.0 - smoothstep(0.88, 0.99, lab.x));
    lab.yz *= (1.0 + 0.38 * u_hkBrilliance * cMask);
    lab.x = clamp(lab.x + 0.028 * u_hkBrilliance * cMask * (1.0 - lab.x), 0.0, 1.0);
  }

  // 7f. Vibrance & Global Saturation
  if (abs(u_vibrance) > 1e-4 || abs(u_saturation) > 1e-4) {
    float C = length(lab.yz);
    float hDeg = mod(degrees(atan(lab.z, lab.y)) + 360.0, 360.0);
    float skinShield = 1.0 - 0.55 * hueWindowDeg(hDeg, 46.0, 26.0);
    float vibGain = 1.0 + u_vibrance * 0.45 * (1.0 - smoothstep(0.06, 0.22, C)) * skinShield;
    float satGain = max(0.0, 1.0 + u_saturation * 0.75);
    lab.yz *= (vibGain * satGain);
  }

  // 7g. 8-Band OKLCh Color Mixer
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

  // 7h. Full 2D 3-Way Log Color Wheels (Lift / Gamma / Gain in OKLab a, b, L)
  if (dot(abs(u_wheelLift), vec3(1.0)) + dot(abs(u_wheelGamma), vec3(1.0)) + dot(abs(u_wheelGain), vec3(1.0)) > 1e-4) {
    float wL = pow(1.0 - smoothstep(0.02, 0.56, lab.x), 1.4);
    float wG = sin(clamp(lab.x, 0.0, 1.0) * PI);
    float wH = pow(smoothstep(0.42, 0.96, lab.x), 1.4);
    lab.yz += u_wheelLift.xy * 0.055 * wL + u_wheelGamma.xy * 0.055 * wG + u_wheelGain.xy * 0.055 * wH;
    lab.x = clamp(lab.x + u_wheelLift.z * 0.12 * wL + u_wheelGamma.z * 0.12 * wG + u_wheelGain.z * 0.12 * wH, 0.0, 1.0);
  }

  // 7h-bis. Global Skin-Tone Hue Guard & Master Look Intensity (0..150%) in OKLab
  bool needOrig = (u_skinProtect > 0.001) || (abs(u_masterIntensity - 1.0) > 1e-3);
  if (needOrig) {
    vec3 origLin = sampleOrigSourceLinear(globalUv);
    vec3 origLab = linearSrgbToOklab(min(origLin, vec3(1.0)));
    if (u_skinProtect > 0.001) {
      float skW = evalOklabSkinWeight(origLab);
      lab = applySkinHueGuard(origLab, lab, skW, u_skinProtect);
    }
    if (abs(u_masterIntensity - 1.0) > 1e-3) {
      lab = mix(origLab, lab, clamp(u_masterIntensity, 0.0, 1.5));
      lab.x = clamp(lab.x, 0.0, 1.0);
    }
  }

  lin = gamutCompressOklabToTargetLinear(lab, u_outputGamut);

  // 7i. 16-Bit Monotone Cubic Spline Tone Curve
  if (u_curveEnabled == 1) {
    vec3 s = linearToSrgb(clamp(lin, 0.0, 1.0));
    float rM = texture(u_toneCurveTex, vec2(s.r, 0.5)).r;
    float gM = texture(u_toneCurveTex, vec2(s.g, 0.5)).r;
    float bM = texture(u_toneCurveTex, vec2(s.b, 0.5)).r;
    float rC = texture(u_toneCurveTex, vec2(rM, 0.5)).g;
    float gC = texture(u_toneCurveTex, vec2(gM, 0.5)).b;
    float bC = texture(u_toneCurveTex, vec2(bM, 0.5)).a;
    lin = srgbToLinear(clamp(vec3(rC, gC, bC), 0.0, 1.0));
  }

  // 8. Optical Lens Vignette (cos^4 falloff in global frame coordinates for seamless 8K tiling!)
  if (u_isCubeBake == 0 && u_vignette > 0.001) {
    vec2 d = (globalUv - 0.5) * vec2(u_virtualGrainDomain.x / max(1.0, u_virtualGrainDomain.y), 1.0);
    float r2 = dot(d, d);
    lin *= pow(1.0 / (1.0 + r2 * u_vignette * 1.15), 2.0);
  }

  // 9. Resolution-Independent Physical Gate Millimeter Cellular or Stochastic Silver Halide Film Grain
  if (u_isCubeBake == 0 && u_grainAmt > 0.002) {
    float gMid = (u_grainModel == 1) ? stochasticSilverGrain(gateCoord) : cellularDyeCloud(gateCoord);
    float gTop = (u_grainModel == 1)
      ? stochasticSilverGrain(gateCoord * 1.27 + vec2(41.2, 19.8))
      : cellularDyeCloud(gateCoord * 1.19 + vec2(41.2, 19.8));
    float gBot = (u_grainModel == 1)
      ? stochasticSilverGrain(gateCoord * 0.83 + vec2(73.5, 57.1))
      : cellularDyeCloud(gateCoord * 0.81 + vec2(73.5, 57.1));

    float y = luma709(max(lin, vec3(0.0)));
    float yP = pow(clamp(y, 0.0, 1.0), 1.0 / 2.2);
    float env = smoothstep(0.02, 0.22, yP) * (1.0 - 0.72 * smoothstep(0.68, 0.99, yP));
    float amp = u_grainAmt * 0.058 * (0.72 + 0.58 * u_grainRough) * env * u_grainNyquistGain;

    if (u_filmIsBW == 1 || u_labChromaScale == 0.0 || u_grainModel == 1) {
      float mono = gMid * 0.65 + gTop * 0.35;
      float mult = (u_grainModel == 1 && u_filmIsBW == 0) ? 1.45 : 1.8;
      lin = clamp(lin * (1.0 + mono * amp * mult), 0.0, 1.0);
    } else {
      float lumaNoise = gMid * 0.72 + gTop * 0.14 + gBot * 0.14;
      vec3 dyeNoise = vec3(
        mix(lumaNoise, gBot, 0.30),
        mix(lumaNoise, gMid, 0.30),
        mix(lumaNoise, gTop, 0.30)
      );
      lin = clamp(lin * (1.0 + dyeNoise * amp * 1.68), 0.0, 1.0);
    }
  }

  // 10. Final Exact Output Encoding (IEC sRGB or True D65 Display-P3)
  fragColor = vec4(encodeOutputColor(lin, u_outputGamut), 1.0);
}
`;
