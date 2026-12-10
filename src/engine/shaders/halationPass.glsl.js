import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 2: 5-Level Multi-Scale Optical Pyramid in Linear RGB (RGBA16F)
 * Simultaneously powers:
 *  1. Heavy-tailed Inverse-Power Physical Halation I(r) ~ (1 + r^2/r0^2)^-1.5
 *  2. Specular Optical Bloom (> 0.72 Linear) & Black Pro-Mist Diffusion Filter
 *  3. Mid-Band Chemical DIR Clarity / Eberhard Adjacency Micro-Contrast (stored in .a = perceptual luma!)
 */

export const FS_HALATION_EXTRACT = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_linearTex;
uniform float u_halThreshold;   // 0.45 .. 0.95 (default 0.76, CineStill 0.56)
uniform float u_halHue;         // 0 .. 60 deg (red -> amber)
uniform float u_halAmp;         // 0.0 .. 1.0
uniform float u_bloomAmp;       // 0.0 .. 1.0
uniform float u_proMistAmp;     // 0.0 .. 1.0 (Black Pro-Mist / Glimmerglass halation-diffusion)

void main() {
  vec3 lin = texture(u_linearTex, v_uv).rgb;
  float y = luma709(lin);

  // 1. Sub-Base Red-Orange Backscatter Halation
  vec3 scatter = vec3(0.0);
  if (u_halAmp > 0.001) {
    float thr = clamp(u_halThreshold, 0.35, 0.96);
    float excess = max(0.0, max(y, lin.r) - thr);
    float energy = (excess * excess) / (excess + 0.20);
    float hueT = clamp(u_halHue / 60.0, 0.0, 1.0);
    vec3 scatterTint = mix(vec3(1.0, 0.13, 0.025), vec3(1.0, 0.50, 0.11), hueT);
    scatter += scatterTint * energy * u_halAmp * 1.55;
  }

  // 2. Specular Optical Gelatin Bloom (strict > 0.72 linear threshold so midtones stay crisp)
  if (u_bloomAmp > 0.001) {
    float bExcess = max(0.0, y - 0.72);
    float bEnergy = (bExcess * bExcess) / (bExcess + 0.18);
    scatter += lin * (bEnergy / max(1e-4, y)) * u_bloomAmp * 0.70;
  }

  // 3. Cinema Black Pro-Mist Filter (soft highlight mist starting gently at y > 0.42 while preserving deep blacks)
  if (u_proMistAmp > 0.001) {
    float mExcess = max(0.0, y - 0.38);
    float mEnergy = (mExcess * mExcess) / (mExcess + 0.42);
    vec3 warmMist = mix(lin, vec3(y) * vec3(1.03, 1.00, 0.96), 0.35);
    scatter += warmMist * (mEnergy / max(1e-4, y)) * u_proMistAmp * 0.42;
  }

  // Alpha channel carries perceptual luma (OKLab L approx) for DIR Clarity / Eberhard edge acutance!
  float lPercep = linearSrgbToOklab(min(lin, vec3(1.5))).x;
  fragColor = vec4(scatter, lPercep);
}
`;

export const FS_BLUR_SEPARABLE = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_tex;
uniform vec2 u_texelStep; // (dx, 0) or (0, dy), scaled by physical gate mm factor

// 9-tap hardware-bilinear Gaussian kernel (17px effective footprint, filters RGBA simultaneously)
void main() {
  const float w0 = 0.2270270270;
  const float w1 = 0.3162162162;
  const float w2 = 0.0702702703;
  const float o1 = 1.3846153846;
  const float o2 = 3.2307692308;

  vec4 acc = texture(u_tex, v_uv) * w0;
  acc += texture(u_tex, v_uv + u_texelStep * o1) * w1;
  acc += texture(u_tex, v_uv - u_texelStep * o1) * w1;
  acc += texture(u_tex, v_uv + u_texelStep * o2) * w2;
  acc += texture(u_tex, v_uv - u_texelStep * o2) * w2;
  fragColor = acc;
}
`;
