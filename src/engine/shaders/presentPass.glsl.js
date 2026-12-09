import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 4: Direct Zero-Copy WebGL2 Viewport Presentation Pass
 * Convention: ALL textures use UNPACK_FLIP_Y_WEBGL = true (v=0 bottom, v=1 top).
 * Modes:
 *  0 = Loupe (Final Master)
 *  1 = Split-Wipe (Before / After with interactive divider)
 *  2 = 3-Pane Comparator (Before | After | Reference)
 *  3 = Momentary Original Bypass
 */
export const FS_PRESENT_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_gradedTex;
uniform sampler2D u_originalTex;
uniform sampler2D u_refTex;

uniform int   u_sourceIsLinear;
uniform int   u_viewMode;        // 0 = Master, 1 = Split-Wipe, 2 = 3-Pane Before/After/Ref, 3 = Original
uniform int   u_hasRefTex;
uniform float u_splitPos;        // 0.0 .. 1.0
uniform int   u_zebraEnabled;
uniform int   u_borderStyle;     // 0=None, 1=35mm Sprocket, 2=Frontier Thin Rim, 3=120 V-Notch, 4=Polaroid
uniform vec2  u_canvasSize;
uniform vec2  u_imageSize;
uniform vec2  u_refSize;
uniform float u_gateAspect;      // 0.0 = Original, >0 = target W/H aspect ratio
uniform float u_zoom;
uniform vec2  u_pan;             // normalized pan offset (x right, y up)
uniform vec3  u_matteColor;      // ISO 12646 surround matte color

vec3 sampleOriginalSrgb(vec2 uv) {
  vec3 c = texture(u_originalTex, uv).rgb;
  return (u_sourceIsLinear == 1) ? linearToSrgb(c) : c;
}

vec3 applyZebra(vec3 col, vec2 fragCoord) {
  float stripe = step(0.5, fract((fragCoord.x + fragCoord.y) / 10.0));
  bool hiClip = (col.r >= 0.996 || col.g >= 0.996 || col.b >= 0.996);
  bool loClip = (col.r <= 0.004 && col.g <= 0.004 && col.b <= 0.004);
  if (hiClip) return mix(col, vec3(1.0, 0.22, 0.18), 0.65 * stripe);
  if (loClip) return mix(col, vec3(0.18, 0.55, 1.0), 0.65 * stripe);
  return col;
}

// Compute effective gate aspect & UV crop inside source image
vec2 applyGateCrop(vec2 uv, out float outAspect) {
  float imgAspect = u_imageSize.x / max(1.0, u_imageSize.y);
  if (u_gateAspect <= 0.01) {
    outAspect = imgAspect;
    return uv;
  }
  outAspect = u_gateAspect;
  if (imgAspect > u_gateAspect) {
    float keepW = u_gateAspect / imgAspect;
    return vec2((uv.x - 0.5) * keepW + 0.5, uv.y);
  } else {
    float keepH = imgAspect / u_gateAspect;
    return vec2(uv.x, (uv.y - 0.5) * keepH + 0.5);
  }
}

vec4 sampleWithBorder(bool useOrig, vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(u_matteColor, 0.0);
  }

  float dummyAspect;
  if (u_borderStyle == 0) {
    vec2 cuv = applyGateCrop(uv, dummyAspect);
    vec3 col = useOrig ? sampleOriginalSrgb(cuv) : texture(u_gradedTex, cuv).rgb;
    return vec4(col, 1.0);
  }

  // Procedural darkroom rebate borders (v=0 is bottom, v=1 is top)
  vec2 margin = vec2(0.045, 0.045);
  vec3 frameCol = vec3(0.04, 0.04, 0.045);
  float bottomExtra = 0.0;
  if (u_borderStyle == 1) { margin = vec2(0.042, 0.115); frameCol = vec3(0.032, 0.029, 0.027); }
  else if (u_borderStyle == 2) { margin = vec2(0.016, 0.016); frameCol = vec3(0.02, 0.02, 0.022); }
  else if (u_borderStyle == 3) { margin = vec2(0.052, 0.052); frameCol = vec3(0.024, 0.024, 0.026); }
  else if (u_borderStyle == 4) { margin = vec2(0.062, 0.062); bottomExtra = 0.145; frameCol = vec3(0.955, 0.948, 0.930); }

  vec2 innerMin = vec2(margin.x, margin.y + bottomExtra);
  vec2 innerMax = vec2(1.0 - margin.x, 1.0 - margin.y);
  vec2 imgUv = (uv - innerMin) / max(vec2(0.001), innerMax - innerMin);

  if (imgUv.x >= 0.0 && imgUv.x <= 1.0 && imgUv.y >= 0.0 && imgUv.y <= 1.0) {
    vec2 cuv = applyGateCrop(imgUv, dummyAspect);
    vec3 col = useOrig ? sampleOriginalSrgb(cuv) : texture(u_gradedTex, cuv).rgb;
    // Subtle Hasselblad 120 V-notch on left film gate edge
    if (u_borderStyle == 3 && imgUv.x < 0.014 && abs(imgUv.y - 0.5) < 0.020) {
      float notch = step(imgUv.x, 0.012 - abs(imgUv.y - 0.5) * 0.55);
      col = mix(col, frameCol, notch);
    }
    return vec4(col, 1.0);
  }

  // 35mm film sprocket holes along top and bottom borders
  if (u_borderStyle == 1 && (uv.y < margin.y * 0.88 || uv.y > 1.0 - margin.y * 0.88)) {
    float cellX = fract(uv.x * 8.0);
    float bandY = (uv.y < 0.5) ? (uv.y / margin.y) : ((1.0 - uv.y) / margin.y);
    if (cellX > 0.24 && cellX < 0.76 && bandY > 0.22 && bandY < 0.72) {
      return vec4(u_matteColor * 0.75, 1.0);
    }
  }
  return vec4(frameCol, 1.0);
}

vec2 fitUvInRect(vec2 localUv, vec2 rectSize, float targetAspect) {
  float rectAspect = rectSize.x / max(1.0, rectSize.y);
  vec2 scale = (rectAspect > targetAspect)
    ? vec2(rectAspect / targetAspect, 1.0)
    : vec2(1.0, targetAspect / rectAspect);
  return (localUv - 0.5) * scale / max(0.1, u_zoom) - u_pan + 0.5;
}

void main() {
  vec2 padUv = (v_uv - 0.03) / 0.94;
  vec2 padSize = u_canvasSize * 0.94;
  float effAspect = (u_gateAspect > 0.01) ? u_gateAspect : (u_imageSize.x / max(1.0, u_imageSize.y));

  // Mode 2: 3-Pane Comparator (Before | After | Reference)
  if (u_viewMode == 2) {
    float cols = (u_hasRefTex == 1) ? 3.0 : 2.0;
    float colIdx = floor(v_uv.x * cols);
    float localX = fract(v_uv.x * cols);
    float gap = 0.010 * cols;
    if (localX < gap || localX > 1.0 - gap || v_uv.y < 0.04 || v_uv.y > 0.96) {
      fragColor = vec4(u_matteColor, 1.0);
      return;
    }
    vec2 paneSize = vec2(u_canvasSize.x / cols * (1.0 - 2.0 * gap), u_canvasSize.y * 0.92);
    vec2 paneUv = vec2((localX - gap) / (1.0 - 2.0 * gap), (v_uv.y - 0.04) / 0.92);

    if (colIdx > 1.5 && u_hasRefTex == 1) {
      float refAspect = u_refSize.x / max(1.0, u_refSize.y);
      vec2 rUv = fitUvInRect(paneUv, paneSize, refAspect);
      if (rUv.x < 0.0 || rUv.x > 1.0 || rUv.y < 0.0 || rUv.y > 1.0) {
        fragColor = vec4(u_matteColor, 1.0);
        return;
      }
      fragColor = vec4(texture(u_refTex, rUv).rgb, 1.0);
      return;
    }

    vec2 fitted = fitUvInRect(paneUv, paneSize, effAspect);
    vec4 res = sampleWithBorder(colIdx < 0.5, fitted);
    vec3 col = res.rgb;
    if (res.a > 0.5 && u_zebraEnabled == 1) col = applyZebra(col, gl_FragCoord.xy);
    fragColor = vec4(col, 1.0);
    return;
  }

  // Modes 0 (Master), 1 (Split-Wipe), 3 (Original Bypass)
  vec2 fitted = fitUvInRect(padUv, padSize, effAspect);
  vec4 res;
  if (u_viewMode == 3) {
    res = sampleWithBorder(true, fitted);
  } else if (u_viewMode == 1) {
    bool leftSide = (fitted.x < u_splitPos);
    res = sampleWithBorder(leftSide, fitted);
    float distPx = abs(fitted.x - u_splitPos) * u_canvasSize.x;
    if (res.a > 0.5 && distPx < 1.1) {
      res.rgb = vec3(0.95);
    }
  } else {
    res = sampleWithBorder(false, fitted);
  }

  vec3 finalCol = res.rgb;
  if (res.a > 0.5 && u_zebraEnabled == 1) {
    finalCol = applyZebra(finalCol, gl_FragCoord.xy);
  }
  fragColor = vec4(finalCol, 1.0);
}
`;
