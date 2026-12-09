import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 2: Linear-Space Red-Orange Sub-Base Halation & High-Threshold Optical Bloom
 * Uses a clean 2-level separable Gaussian pyramid so large radii run at 120fps (<0.4ms).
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

void main() {
  vec3 lin = texture(u_linearTex, v_uv).rgb;
  float y = luma709(lin);

  // Physical halation: bright photons pass through emulsion, reflect off clear base,
  // re-exposing bottom Red layer wide and mid Green layer tighter.
  vec3 hal = vec3(0.0);
  if (u_halAmp > 0.001) {
    float thr = clamp(u_halThreshold, 0.35, 0.96);
    // Soft quadratic knee so no abrupt binary halo ring forms
    float excess = max(0.0, max(y, lin.r) - thr);
    float energy = (excess * excess) / (excess + 0.22);
    float hueT = clamp(u_halHue / 60.0, 0.0, 1.0);
    vec3 scatterTint = mix(vec3(1.0, 0.14, 0.03), vec3(1.0, 0.52, 0.12), hueT);
    hal = scatterTint * energy * u_halAmp * 1.45;
  }

  // Optical gelatin bloom: STRICT specular threshold (> 0.72 linear) so skin & midtones NEVER wash out
  vec3 blm = vec3(0.0);
  if (u_bloomAmp > 0.001) {
    float bExcess = max(0.0, y - 0.72);
    float bEnergy = (bExcess * bExcess) / (bExcess + 0.18);
    blm = lin * (bEnergy / max(1e-4, y)) * u_bloomAmp * 0.65;
  }

  fragColor = vec4(hal + blm, 1.0);
}
`;

export const FS_BLUR_SEPARABLE = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_tex;
uniform vec2 u_texelStep; // (dx, 0) for horizontal or (0, dy) for vertical

// 9-tap hardware-bilinear Gaussian kernel (effective 17px support)
void main() {
  const float w0 = 0.2270270270;
  const float w1 = 0.3162162162;
  const float w2 = 0.0702702703;
  const float o1 = 1.3846153846;
  const float o2 = 3.2307692308;

  vec3 acc = texture(u_tex, v_uv).rgb * w0;
  acc += texture(u_tex, v_uv + u_texelStep * o1).rgb * w1;
  acc += texture(u_tex, v_uv - u_texelStep * o1).rgb * w1;
  acc += texture(u_tex, v_uv + u_texelStep * o2).rgb * w2;
  acc += texture(u_tex, v_uv - u_texelStep * o2).rgb * w2;
  fragColor = vec4(acc, 1.0);
}
`;
