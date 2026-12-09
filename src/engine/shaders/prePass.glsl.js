import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 1: Linear Input Decode, Optional Negative Inversion, LMS Bradford CAT WB,
 * Exposure EV, Highlight Reconstruction, and Scene-Referred Zone Tone Shaping.
 * Output: Unclamped Linear RGB in RGBA16F FBO.
 */
export const FS_PRE_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_sourceTex;
uniform int   u_sourceIsLinear;     // 0 = sRGB texture (decode EOTF), 1 = already Linear float
uniform int   u_bypass;             // 1 = pure identity passthrough
uniform int   u_negInvert;          // 1 = DSLR film negative inverter
uniform vec3  u_negBaseRgb;         // sampled orange mask color in linear RGB
uniform mat3  u_bradfordCat;        // LMS Bradford Chromatic Adaptation matrix
uniform float u_exposureEV;         // -4.0 .. +4.0 EV
uniform float u_highlights;         // -1.0 .. +1.0
uniform float u_shadows;            // -1.0 .. +1.0
uniform float u_whites;             // -1.0 .. +1.0
uniform float u_blacks;             // -1.0 .. +1.0
uniform float u_hiReconstruct;      // 0.0 .. 1.0 clipped channel recovery
uniform float u_drMode;             // 100, 200, 400 (Fujifilm Dynamic Range highlight roll-off)

void main() {
  vec4 texel = texture(u_sourceTex, v_uv);
  vec3 lin = (u_sourceIsLinear == 1) ? max(texel.rgb, vec3(0.0)) : srgbToLinear(texel.rgb);

  if (u_bypass == 1) {
    fragColor = vec4(lin, 1.0);
    return;
  }

  // 1. Optional DSLR Negative Film Inverter (orange-mask Beer-Lambert transmittance inversion)
  if (u_negInvert == 1) {
    vec3 base = max(u_negBaseRgb, vec3(0.05));
    vec3 normT = clamp(lin / base, vec3(0.0015), vec3(1.2));
    // Invert optical density: D = -log10(T), map to positive linear scene light
    vec3 d = -log(normT) / log(10.0);
    lin = pow(vec3(10.0), clamp((d - 0.12) * 1.48 - 1.65, vec3(-4.0), vec3(1.5)));
  }

  // 2. Highlight Reconstruction (smooth ratio-preserving inpainting on 1-2 clipped channels)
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

    // Smooth non-overlapping zone envelopes
    float wShad = pow(1.0 - smoothstep(0.04, 0.54, yPercep), 1.35);
    float wHi   = pow(smoothstep(0.42, 0.94, yPercep), 1.35);
    float wBlk  = pow(1.0 - smoothstep(0.0, 0.28, yPercep), 1.8);
    float wWht  = pow(smoothstep(0.68, 1.0, yPercep), 1.6);

    float evDelta = u_shadows * 1.15 * wShad
                  + u_highlights * 0.95 * wHi
                  + u_whites * 0.65 * wWht;
    lin *= exp2(evDelta);

    // Blacks adjusts deep toe lift/grounding gently
    if (abs(u_blacks) > 1e-4) {
      lin = max(vec3(0.0), lin + vec3(u_blacks * 0.032 * wBlk));
    }
  }

  fragColor = vec4(max(lin, vec3(0.0)), 1.0);
}
`;
