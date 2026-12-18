/**
 * AnalogLab Studio UI — Interactive Viewport Eyedroppers & Exact Image UV Mapper
 * - [W] White Balance Neutral Eyedropper: Solves exact LMS Bradford (temp, tint) from any neutral patch
 * - [N] DSLR Film Negative Rebate Picker: Samples Linear RGB C-41 orange mask base directly from film border
 */

import { srgbToLinear, linearSrgbToOklab, computeBradfordCatMatrixColMajor } from '../color-science/colorMath.js';

function getBorderMargins(borderStyle) {
  if (!borderStyle || borderStyle <= 0) return { mx: 0, my: 0, bottomExtra: 0 };
  if (borderStyle === 1) return { mx: 0.042, my: 0.115, bottomExtra: 0 };
  if (borderStyle === 2) return { mx: 0.016, my: 0.016, bottomExtra: 0 };
  if (borderStyle === 3) return { mx: 0.052, my: 0.052, bottomExtra: 0 };
  if (borderStyle === 4) return { mx: 0.062, my: 0.062, bottomExtra: 0.145 };
  return { mx: 0.045, my: 0.045, bottomExtra: 0 };
}

/**
 * Maps client pointer coordinates on #glCanvas to exact [0..1] image UV (top-left = 0,0; bottom-right = 1,1),
 * inverting PresentPass aspect-fit, 3-pane (2 vs 3 cols), borderStyle inner margins, gateAspect crop, pan, and zoom!
 */
export function clientXYToImageUv(canvas, engine, state, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  let vx = (clientX - rect.left) / Math.max(1, rect.width);
  let vy = 1.0 - (clientY - rect.top) / Math.max(1, rect.height); // GL bottom-up

  let paneSizeW = rect.width;
  let paneSizeH = rect.height;
  if (state.viewMode === 'compare3') {
    const cols = engine.hasRefTex ? 3.0 : 2.0;
    const gap = 0.010 * cols;
    // Column 1 (middle/right depending on cols) is graded
    const localX = vx * cols - 1.0;
    vx = (localX - gap) / (1.0 - 2.0 * gap);
    vy = (vy - 0.04) / 0.92;
    paneSizeW = rect.width / cols * (1.0 - 2.0 * gap);
    paneSizeH = rect.height * 0.92;
  } else {
    vx = (vx - 0.03) / 0.94;
    vy = (vy - 0.03) / 0.94;
    paneSizeW = rect.width * 0.94;
    paneSizeH = rect.height * 0.94;
  }

  const paneAspect = paneSizeW / Math.max(1, paneSizeH);
  const rawAspect = engine.imageW / Math.max(1, engine.imageH);
  const effAspect = (!state.moduleBypass?.crop && state.gateAspect > 0.01) ? state.gateAspect : rawAspect;

  const scaleX = paneAspect > effAspect ? (paneAspect / effAspect) : 1.0;
  const scaleY = paneAspect > effAspect ? 1.0 : (effAspect / paneAspect);

  let uvX = (vx - 0.5) * scaleX / Math.max(0.1, engine.zoom) - engine.panX + 0.5;
  let uvY = (vy - 0.5) * scaleY / Math.max(0.1, engine.zoom) - engine.panY + 0.5;

  // Unwrap borderStyle margin if active
  const borderStyle = state.moduleBypass?.crop ? 0 : (state.borderStyle || 0);
  if (borderStyle > 0) {
    const { mx, my, bottomExtra } = getBorderMargins(borderStyle);
    const minX = mx, minY = my + bottomExtra;
    const spanX = Math.max(0.001, 1.0 - 2 * mx);
    const spanY = Math.max(0.001, 1.0 - 2 * my - bottomExtra);
    uvX = (uvX - minX) / spanX;
    uvY = (uvY - minY) / spanY;
  }

  // Unwrap gateAspect center crop
  if (!state.moduleBypass?.crop && state.gateAspect > 0.01) {
    if (rawAspect > state.gateAspect) {
      uvX = (uvX - 0.5) * (state.gateAspect / rawAspect) + 0.5;
    } else {
      uvY = (uvY - 0.5) * (rawAspect / state.gateAspect) + 0.5;
    }
  }

  const vTopDown = 1.0 - uvY;
  return {
    u: uvX,
    v: vTopDown,
    inside: uvX >= 0 && uvX <= 1 && vTopDown >= 0 && vTopDown <= 1
  };
}

/**
 * Converts image UV [0..1] (top-down) back to #glCanvas overlay pixel coordinates (x, y).
 */
export function imageUvToOverlayXY(overlayCanvas, engine, state, u, vTopDown) {
  const w = overlayCanvas.width;
  const h = overlayCanvas.height;
  let uvX = u;
  let uvY = 1.0 - vTopDown;

  const rawAspect = engine.imageW / Math.max(1, engine.imageH);
  const effAspect = (!state.moduleBypass?.crop && state.gateAspect > 0.01) ? state.gateAspect : rawAspect;
  if (!state.moduleBypass?.crop && state.gateAspect > 0.01) {
    if (rawAspect > state.gateAspect) {
      uvX = (uvX - 0.5) / (state.gateAspect / rawAspect) + 0.5;
    } else {
      uvY = (uvY - 0.5) / (rawAspect / state.gateAspect) + 0.5;
    }
  }

  const borderStyle = state.moduleBypass?.crop ? 0 : (state.borderStyle || 0);
  if (borderStyle > 0) {
    const { mx, my, bottomExtra } = getBorderMargins(borderStyle);
    const minX = mx, minY = my + bottomExtra;
    const spanX = Math.max(0.001, 1.0 - 2 * mx);
    const spanY = Math.max(0.001, 1.0 - 2 * my - bottomExtra);
    uvX = minX + uvX * spanX;
    uvY = minY + uvY * spanY;
  }

  let paneSizeW = w * 0.94;
  let paneSizeH = h * 0.94;
  const cols = engine.hasRefTex ? 3.0 : 2.0;
  const gap = 0.010 * cols;
  if (state.viewMode === 'compare3') {
    paneSizeW = w / cols * (1.0 - 2.0 * gap);
    paneSizeH = h * 0.92;
  }
  const paneAspect = paneSizeW / Math.max(1, paneSizeH);
  const scaleX = paneAspect > effAspect ? (paneAspect / effAspect) : 1.0;
  const scaleY = paneAspect > effAspect ? 1.0 : (effAspect / paneAspect);

  const px = ((uvX - 0.5 + engine.panX) * engine.zoom) / scaleX + 0.5;
  const py = ((uvY - 0.5 + engine.panY) * engine.zoom) / scaleY + 0.5;

  let vx, vy;
  if (state.viewMode === 'compare3') {
    const localX = gap + px * (1.0 - 2.0 * gap);
    vx = (1.0 + localX) / cols;
    vy = 0.04 + py * 0.92;
  } else {
    vx = 0.03 + px * 0.94;
    vy = 0.03 + py * 0.94;
  }

  return [vx * w, (1.0 - vy) * h];
}

/**
 * Samples a 5x5 averaged ungraded Linear RGB triplet from the active frame at top-down UV (u, v).
 */
export function sampleSourceLinearRgb(frame, u, v) {
  if (!frame) return null;
  const cu = Math.min(0.999, Math.max(0.0, u));
  const cv = Math.min(0.999, Math.max(0.0, v));

  if (frame.is16Bit && frame.floatRgba) {
    const cx = Math.floor(cu * frame.width);
    const cy = Math.floor(cv * frame.height);
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const y = Math.min(frame.height - 1, Math.max(0, cy + dy));
      for (let dx = -2; dx <= 2; dx++) {
        const x = Math.min(frame.width - 1, Math.max(0, cx + dx));
        const o = (y * frame.width + x) * 4;
        const fr = frame.floatRgba[o], fg = frame.floatRgba[o + 1], fb = frame.floatRgba[o + 2];
        r += frame.isLinear ? fr : srgbToLinear(fr);
        g += frame.isLinear ? fg : srgbToLinear(fg);
        b += frame.isLinear ? fb : srgbToLinear(fb);
        n++;
      }
    }
    return [r / n, g / n, b / n];
  }

  if (frame.sampleRgba) {
    const cx = Math.floor(cu * frame.sampleW);
    const cy = Math.floor(cv * frame.sampleH);
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const y = Math.min(frame.sampleH - 1, Math.max(0, cy + dy));
      for (let dx = -1; dx <= 1; dx++) {
        const x = Math.min(frame.sampleW - 1, Math.max(0, cx + dx));
        const o = (y * frame.sampleW + x) * 4;
        r += srgbToLinear(frame.sampleRgba[o] / 255);
        g += srgbToLinear(frame.sampleRgba[o + 1] / 255);
        b += srgbToLinear(frame.sampleRgba[o + 2] / 255);
        n++;
      }
    }
    return [r / n, g / n, b / n];
  }
  return null;
}

/**
 * Solves exact LMS Bradford (temp, tint) in [-100..+100] that neutralizes Linear RGB -> OKLab (a=0, b=0).
 */
export function solveBradfordNeutralTempTint(linRgb, state) {
  let [rL, gL, bL] = linRgb;
  if (state.negInvert) {
    const base = state.negBaseRgb || [0.78, 0.44, 0.24];
    rL = Math.pow(Math.max(0, 1.0 - Math.min(1, rL / Math.max(0.02, base[0]))), 1.45);
    gL = Math.pow(Math.max(0, 1.0 - Math.min(1, gL / Math.max(0.02, base[1]))), 1.45);
    bL = Math.pow(Math.max(0, 1.0 - Math.min(1, bL / Math.max(0.02, base[2]))), 1.45);
  }
  const fujiR = state.filmMode === 'fuji' ? state.fujiWbShiftR : 0;
  const fujiB = state.filmMode === 'fuji' ? state.fujiWbShiftB : 0;

  const costAt = (temp, tint) => {
    const m = computeBradfordCatMatrixColMajor(temp, tint, fujiR, fujiB);
    // Column-major mat3 * vec3
    const nr = m[0] * rL + m[3] * gL + m[6] * bL;
    const ng = m[1] * rL + m[4] * gL + m[7] * bL;
    const nb = m[2] * rL + m[5] * gL + m[8] * bL;
    const [, a, b] = linearSrgbToOklab(Math.max(1e-5, nr), Math.max(1e-5, ng), Math.max(1e-5, nb));
    return a * a + b * b;
  };

  let bestT = 0, bestM = 0, bestCost = costAt(0, 0);
  for (let t = -90; t <= 90; t += 15) {
    for (let m = -90; m <= 90; m += 15) {
      const c = costAt(t, m);
      if (c < bestCost) { bestCost = c; bestT = t; bestM = m; }
    }
  }
  for (const step of [5, 1]) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const [dt, dm] of [[step, 0], [-step, 0], [0, step], [0, -step], [step, step], [-step, -step]]) {
        const nt = Math.max(-100, Math.min(100, bestT + dt));
        const nm = Math.max(-100, Math.min(100, bestM + dm));
        const c = costAt(nt, nm);
        if (c + 1e-9 < bestCost) {
          bestCost = c; bestT = nt; bestM = nm;
          improved = true;
        }
      }
    }
  }
  return { temp: Math.round(bestT), tint: Math.round(bestM) };
}

export function handleEyedropperClick(app, clientX, clientY) {
  const tool = app.store.state.activeTool;
  if (tool !== 'wb_picker' && tool !== 'neg_picker') return false;

  const hit = clientXYToImageUv(app.engine.canvas, app.engine, app.store.state, clientX, clientY);
  if (!hit.inside) {
    app.showToast('Click inside the photograph frame to sample.');
    return true;
  }
  const curFrame = app.rollFrames[app.activeFrameIdx];
  const lin = sampleSourceLinearRgb(curFrame, hit.u, hit.v);
  if (!lin) return true;

  if (tool === 'wb_picker') {
    const { temp, tint } = solveBradfordNeutralTempTint(lin, app.store.state);
    app.store.patch({ temp, tint, activeTool: 'none' }, 'WB Neutral Eyedropper');
    app.showToast(`WB Neutralized · Temp ${temp >= 0 ? '+' : ''}${temp}, Tint ${tint >= 0 ? '+' : ''}${tint}`);
  } else if (tool === 'neg_picker') {
    const base = lin.map((v) => Math.round(Math.min(0.98, Math.max(0.03, v)) * 1000) / 1000);
    app.store.patch({ negInvert: true, negBaseRgb: base, activeTool: 'none' }, 'Sample Film Rebate Base');
    app.showToast(`Negative Orange Base Set · Linear [${base.join(', ')}]`);
  }
  return true;
}
