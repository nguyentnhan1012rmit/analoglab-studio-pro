import { GLSL_COLOR_SCIENCE } from './common.glsl.js';

/**
 * Stage 4: Direct Zero-Copy WebGL2 Viewport Presentation Pass
 * Supports:
 *  - Mode 0: Loupe (Final Master)
 *  - Mode 1: Split-Wipe (Original OR Frozen Snapshot A vs Active Look B!)
 *  - Mode 2: 3-Pane Comparator (Before | After | Reference)
 *  - Mode 3: Momentary Original Bypass
 *  - Ansel Adams Zone / IRE False Color Exposure Map ([F])
 *  - Clipping Zebra overlay ([J])
 *  - 90s Quartz Date Stamp & Procedural Film Rebate Borders
 */
export const FS_PRESENT_PASS = `#version 300 es
${GLSL_COLOR_SCIENCE}

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_gradedTex;
uniform sampler2D u_originalTex;
uniform sampler2D u_refTex;
uniform sampler2D u_snapshotTex;

uniform int   u_sourceIsLinear;
uniform int   u_outputGamut;     // 0 = sRGB, 1 = Display-P3
uniform int   u_viewMode;
uniform int   u_hasRefTex;
uniform int   u_useSnapshotLeft; // 1 = Split-Wipe compares Snapshot A (left) vs Active B (right)!
uniform float u_splitPos;
uniform int   u_zebraEnabled;
uniform int   u_falseColorEnabled;
uniform int   u_borderStyle;
uniform vec2  u_canvasSize;
uniform vec2  u_imageSize;
uniform vec2  u_refSize;
uniform float u_gateAspect;
uniform float u_zoom;
uniform vec2  u_pan;
uniform vec3  u_matteColor;

vec3 sampleLeftSourceSrgb(vec2 uv) {
  if (u_useSnapshotLeft == 1) {
    return texture(u_snapshotTex, uv).rgb;
  }
  vec3 c = texture(u_originalTex, uv).rgb;
  vec3 lin = (u_sourceIsLinear == 1) ? max(c, vec3(0.0)) : srgbToLinear(c);
  return encodeOutputColor(lin, u_outputGamut);
}

vec3 applyFalseColorZoneMap(vec3 srgb) {
  // Rec.709 IRE / Ansel Adams 11-Zone false color palette:
  // Purple/Blue = Underexposed Z0-ZII | Grey = Midtones ZIV-ZV | Green/Pink = Skin Key ZVI (58-72 IRE) | Yellow/Red = Clipping ZIX-ZX
  float ire = dot(srgb, vec3(0.2126, 0.7152, 0.0722)) * 100.0;
  if (ire < 3.5)  return vec3(0.45, 0.12, 0.75); // Deep black crush
  if (ire < 15.0) return vec3(0.15, 0.35, 0.88); // Shadow toe Z I-II
  if (ire < 38.0) return mix(vec3(0.20, 0.55, 0.72), vec3(0.36, 0.36, 0.38), (ire - 15.0) / 23.0);
  if (ire < 48.0) return vec3(0.22, 0.72, 0.34); // Middle Grey 18% (~46 IRE = Emerald Green!)
  if (ire < 58.0) return vec3(0.54, 0.54, 0.56);
  if (ire < 72.0) return vec3(0.92, 0.58, 0.68); // Caucasian/Light Skin Highlight Key (Zone VI Pink!)
  if (ire < 86.0) return vec3(0.75, 0.75, 0.72);
  if (ire < 97.5) return vec3(0.95, 0.82, 0.18); // Near shoulder warning (Yellow)
  return vec3(0.96, 0.18, 0.16);                 // Blown specular (Red)
}

vec3 applyZebra(vec3 col, vec2 fragCoord) {
  float stripe = step(0.5, fract((fragCoord.x + fragCoord.y) / 10.0));
  bool hiClip = (col.r >= 0.996 || col.g >= 0.996 || col.b >= 0.996);
  bool loClip = (col.r <= 0.004 && col.g <= 0.004 && col.b <= 0.004);
  if (hiClip) return mix(col, vec3(1.0, 0.22, 0.18), 0.65 * stripe);
  if (loClip) return mix(col, vec3(0.18, 0.55, 1.0), 0.65 * stripe);
  return col;
}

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

vec4 sampleWithBorder(bool useLeft, vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(u_matteColor, 0.0);
  }

  float dummyAspect;
  if (u_borderStyle == 0) {
    vec2 cuv = applyGateCrop(uv, dummyAspect);
    vec3 col = useLeft ? sampleLeftSourceSrgb(cuv) : texture(u_gradedTex, cuv).rgb;
    return vec4(col, 1.0);
  }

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
    vec3 col = useLeft ? sampleLeftSourceSrgb(cuv) : texture(u_gradedTex, cuv).rgb;
    if (u_borderStyle == 3 && imgUv.x < 0.014 && abs(imgUv.y - 0.5) < 0.020) {
      float notch = step(imgUv.x, 0.012 - abs(imgUv.y - 0.5) * 0.55);
      col = mix(col, frameCol, notch);
    }
    return vec4(col, 1.0);
  }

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
      vec3 refSrgb = texture(u_refTex, rUv).rgb;
      if (u_outputGamut == 1) {
        refSrgb = encodeOutputColor(srgbToLinear(refSrgb), 1);
      }
      fragColor = vec4(refSrgb, 1.0);
      return;
    }

    vec2 fitted = fitUvInRect(paneUv, paneSize, effAspect);
    vec4 res = sampleWithBorder(colIdx < 0.5, fitted);
    vec3 col = res.rgb;
    if (res.a > 0.5 && u_falseColorEnabled == 1) col = applyFalseColorZoneMap(col);
    if (res.a > 0.5 && u_zebraEnabled == 1) col = applyZebra(col, gl_FragCoord.xy);
    fragColor = vec4(col, 1.0);
    return;
  }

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
  if (res.a > 0.5 && u_falseColorEnabled == 1) {
    finalCol = applyFalseColorZoneMap(finalCol);
  }
  if (res.a > 0.5 && u_zebraEnabled == 1) {
    finalCol = applyZebra(finalCol, gl_FragCoord.xy);
  }
  fragColor = vec4(finalCol, 1.0);
}
`;
