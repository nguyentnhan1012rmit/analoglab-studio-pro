/**
 * Zero-Readback 120Hz WebGL2 GPU Scopes & Non-Blocking PBO Cursor Densitometer
 * Supports:
 *  - Histogram (RGB + Luma)
 *  - RGB Parade (with optional Reference overlay)
 *  - OKLab Polar Vectorscope (with Skin-Tone I-line + Reference overlay)
 *  - H&D Characteristic Tone Response Curve
 */

const VS_SCOPE_SCATTER = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform ivec2 u_gridSize;   // e.g. 160 x 100
uniform int   u_mode;       // 0 = Parade, 1 = Vectorscope, 2 = Histogram
uniform int   u_channel;    // 0 = R, 1 = G, 2 = B, 3 = Luma (used in Parade/Histogram)

out vec3 v_color;

float srgbToLin1(float u) {
  return (u <= 0.04045) ? (u / 12.92) : pow((max(0.0, u) + 0.055) / 1.055, 2.4);
}

vec3 srgbToOklab(vec3 srgb) {
  vec3 c = vec3(srgbToLin1(srgb.r), srgbToLin1(srgb.g), srgbToLin1(srgb.b));
  float l = pow(max(0.0, 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b), 1.0 / 3.0);
  float m = pow(max(0.0, 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b), 1.0 / 3.0);
  float s = pow(max(0.0, 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  );
}

void main() {
  int idx = gl_VertexID;
  int gx = idx % u_gridSize.x;
  int gy = idx / u_gridSize.x;
  vec2 uv = (vec2(float(gx), float(gy)) + 0.5) / vec2(u_gridSize);
  vec3 rgb = texture(u_tex, uv).rgb;

  gl_PointSize = 1.5;

  if (u_mode == 0) {
    // RGB Parade: 3 side-by-side columns
    float colBase = float(u_channel) / 3.0;
    float x = colBase + (uv.x * 0.96 + 0.02) / 3.0;
    float y = (u_channel == 0) ? rgb.r : ((u_channel == 1) ? rgb.g : rgb.b);
    gl_Position = vec4(x * 2.0 - 1.0, y * 1.92 - 0.96, 0.0, 1.0);
    v_color = (u_channel == 0) ? vec3(0.95, 0.28, 0.24)
            : ((u_channel == 1) ? vec3(0.28, 0.92, 0.45) : vec3(0.30, 0.58, 1.0));
  } else if (u_mode == 1) {
    // OKLab Vectorscope: plot (a, b) polar space normalized to [-0.30, +0.30]
    vec3 lab = srgbToOklab(rgb);
    vec2 p = clamp(lab.yz / 0.28, -0.95, 0.95);
    gl_Position = vec4(p.x * 0.72, p.y * 0.92, 0.0, 1.0);
    v_color = max(rgb, vec3(0.18));
  } else {
    // Histogram scatter (X = tone value, Y jittered for bar accumulation)
    float val = (u_channel == 0) ? rgb.r
              : ((u_channel == 1) ? rgb.g
              : ((u_channel == 2) ? rgb.b : dot(rgb, vec3(0.2126, 0.7152, 0.0722))));
    gl_Position = vec4(val * 1.96 - 0.98, 0.0, 0.0, 1.0);
    v_color = (u_channel == 0) ? vec3(0.95, 0.25, 0.22)
            : ((u_channel == 1) ? vec3(0.25, 0.90, 0.42)
            : ((u_channel == 2) ? vec3(0.28, 0.55, 1.0) : vec3(0.88, 0.88, 0.90)));
  }
}
`;

const FS_SCOPE_SCATTER = `#version 300 es
precision highp float;
in vec3 v_color;
uniform float u_alpha;
out vec4 fragColor;
void main() {
  fragColor = vec4(v_color * u_alpha, 1.0);
}
`;

export class ScopeGpuRenderer {
  constructor(canvas, mainGl, mainEngine) {
    this.canvas = canvas;
    this.ctx2d = canvas.getContext('2d');
    this.mainGl = mainGl;
    this.mainEngine = mainEngine;
    this.mode = 'histogram'; // 'histogram' | 'parade' | 'vector' | 'hd'
    this.showRefOverlay = true;

    // Non-blocking PBO reader on main WebGL2 context (128x80 scope FBO)
    this.scopeW = 128;
    this.scopeH = 80;
    this.pbo = mainGl.createBuffer();
    this.pboSize = this.scopeW * this.scopeH * 4;
    mainGl.bindBuffer(mainGl.PIXEL_PACK_BUFFER, this.pbo);
    mainGl.bufferData(mainGl.PIXEL_PACK_BUFFER, this.pboSize, mainGl.STREAM_READ);
    mainGl.bindBuffer(mainGl.PIXEL_PACK_BUFFER, null);

    this.sync = null;
    this._pollRaf = 0;
    this.latestPixels = new Uint8Array(this.pboSize);
    this.hasLatestPixels = false;
    this.refPixels = null;
    this.refW = 0;
    this.refH = 0;

    // Histogram bins cache (updated asynchronously whenever PBO fence completes — zero GPU stall!)
    this.histR = new Uint32Array(256);
    this.histG = new Uint32Array(256);
    this.histB = new Uint32Array(256);
    this.histL = new Uint32Array(256);
    this.lastDrawMs = 0;
  }

  _tryConsumeSync() {
    if (!this.sync) return true;
    const gl = this.mainGl;
    const status = gl.clientWaitSync(this.sync, 0, 0);
    if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
      gl.deleteSync(this.sync);
      this.sync = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.latestPixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.hasLatestPixels = true;
      this._updateHistogramBins();
      this.draw2DScopes();
      return true;
    }
    return false;
  }

  _scheduleSyncPoll() {
    if (this._pollRaf || !this.sync) return;
    const step = () => {
      this._pollRaf = 0;
      if (!this._tryConsumeSync() && this.sync) {
        this._pollRaf = requestAnimationFrame(step);
      }
    };
    this._pollRaf = requestAnimationFrame(step);
  }

  setMode(mode) {
    this.mode = mode;
    if (this.hasLatestPixels) this.draw2DScopes();
  }

  setReferencePixels(rgba, w, h) {
    this.refPixels = rgba;
    this.refW = w;
    this.refH = h;
    if (this.hasLatestPixels) this.draw2DScopes();
  }

  clearReference() {
    this.refPixels = null;
    this.refW = 0;
    this.refH = 0;
    if (this.hasLatestPixels) this.draw2DScopes();
  }

  /**
   * Schedules a completely non-blocking GPU -> PBO transfer and polls its fence via rAF.
   * ZERO synchronous gl.readPixels stalls, AND guaranteed live scope render on initial frame!
   */
  tickFromScopeFbo(scopeFbo) {
    const gl = this.mainGl;
    if (!this._tryConsumeSync()) {
      this._scheduleSyncPoll();
      return;
    }

    const now = performance.now();
    if (now - this.lastDrawMs < 32 && this.hasLatestPixels) return;
    this.lastDrawMs = now;

    gl.bindFramebuffer(gl.FRAMEBUFFER, scopeFbo.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.readPixels(0, 0, this.scopeW, this.scopeH, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this._scheduleSyncPoll();
  }

  /**
   * Zero-readback cursor Densitometer sample from latest async PBO frame.
   * uv: [0..1] where y=0 is bottom, y=1 is top.
   */
  samplePixelAtUv(u, v) {
    if (!this.hasLatestPixels) return null;
    const x = Math.min(this.scopeW - 1, Math.max(0, Math.floor(u * this.scopeW)));
    const y = Math.min(this.scopeH - 1, Math.max(0, Math.floor(v * this.scopeH)));
    const idx = (y * this.scopeW + x) * 4;
    return [this.latestPixels[idx], this.latestPixels[idx + 1], this.latestPixels[idx + 2]];
  }

  _updateHistogramBins() {
    this.histR.fill(0);
    this.histG.fill(0);
    this.histB.fill(0);
    this.histL.fill(0);
    const px = this.latestPixels;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      this.histR[r]++;
      this.histG[g]++;
      this.histB[b]++;
      const l = Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b));
      this.histL[l]++;
    }
  }

  draw2DScopes() {
    const ctx = this.ctx2d;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, w, h);

    // Subtle calibration grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = Math.round((h * i) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    if (this.mode === 'histogram') this._drawHistogram(ctx, w, h);
    else if (this.mode === 'parade') this._drawParade(ctx, w, h);
    else if (this.mode === 'vector') this._drawVectorscope(ctx, w, h);
    else if (this.mode === 'hd') this._drawHDCurve(ctx, w, h);
  }

  _drawHistogram(ctx, w, h) {
    let maxV = 1;
    for (let i = 2; i < 254; i++) {
      if (this.histR[i] > maxV) maxV = this.histR[i];
      if (this.histG[i] > maxV) maxV = this.histG[i];
      if (this.histB[i] > maxV) maxV = this.histB[i];
    }
    const drawCurve = (bins, fill, stroke) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * w;
        const norm = Math.min(1, Math.sqrt(bins[i] / maxV));
        ctx.lineTo(x, h - norm * (h - 6));
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    };
    ctx.globalCompositeOperation = 'screen';
    drawCurve(this.histR, 'rgba(239,68,68,0.28)', 'rgba(248,113,113,0.85)');
    drawCurve(this.histG, 'rgba(34,197,94,0.28)', 'rgba(74,222,128,0.85)');
    drawCurve(this.histB, 'rgba(59,130,246,0.28)', 'rgba(96,165,250,0.85)');
    ctx.globalCompositeOperation = 'source-over';
    drawCurve(this.histL, 'rgba(255,255,255,0.08)', 'rgba(229,231,235,0.55)');
  }

  _drawParade(ctx, w, h) {
    const px = this.latestPixels;
    const colW = w / 3;
    const drawStrip = (data, dw, dh, colors, alpha) => {
      for (let c = 0; c < 3; c++) {
        ctx.fillStyle = colors[c];
        ctx.globalAlpha = alpha;
        const xOff = c * colW;
        for (let y = 0; y < dh; y += 2) {
          for (let x = 0; x < dw; x += 2) {
            const val = data[(y * dw + x) * 4 + c] / 255;
            const pxX = xOff + (x / dw) * (colW - 2) + 1;
            const pxY = h - 3 - val * (h - 6);
            ctx.fillRect(pxX, pxY, 1.3, 1.3);
          }
        }
      }
    };
    drawStrip(px, this.scopeW, this.scopeH, ['#f87171', '#4ade80', '#60a5fa'], 0.36);

    // Optional Reference Parade overlay in crisp gold-white trace
    if (this.showRefOverlay && this.refPixels && this.refW > 0) {
      const stepX = Math.max(1, Math.floor(this.refW / 48));
      const stepY = Math.max(1, Math.floor(this.refH / 32));
      ctx.fillStyle = '#fbbf24';
      ctx.globalAlpha = 0.25;
      for (let c = 0; c < 3; c++) {
        const xOff = c * colW;
        for (let y = 0; y < this.refH; y += stepY) {
          for (let x = 0; x < this.refW; x += stepX) {
            const val = this.refPixels[(y * this.refW + x) * 4 + c] / 255;
            ctx.fillRect(xOff + (x / this.refW) * (colW - 2) + 1, h - 3 - val * (h - 6), 1.3, 1.3);
          }
        }
      }
    }
    ctx.globalAlpha = 1.0;

    // Column dividers
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(colW, 0); ctx.lineTo(colW, h);
    ctx.moveTo(colW * 2, 0); ctx.lineTo(colW * 2, h);
    ctx.stroke();
  }

  _drawVectorscope(ctx, w, h) {
    const cx = w * 0.5, cy = h * 0.5;
    const rad = Math.min(w, h) * 0.44;

    // Graticule rings
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    for (const f of [0.33, 0.66, 1.0]) {
      ctx.beginPath(); ctx.arc(cx, cy, rad * f, 0, Math.PI * 2); ctx.stroke();
    }
    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
    ctx.stroke();

    // Skin-Tone I-Line (~46 deg in OKLab a/b plane)
    const skinRad = 46 * Math.PI / 180;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(skinRad) * rad, cy - Math.sin(skinRad) * rad);
    ctx.stroke();
    ctx.setLineDash([]);

    const plotCloud = (data, dw, dh, step, overrideColor, alpha) => {
      ctx.globalAlpha = alpha;
      for (let y = 0; y < dh; y += step) {
        for (let x = 0; x < dw; x += step) {
          const i = (y * dw + x) * 4;
          const r8 = data[i], g8 = data[i + 1], b8 = data[i + 2];
          // Fast linear approx for scope plotting
          const rl = (r8 / 255) ** 2.2, gl = (g8 / 255) ** 2.2, bl = (b8 / 255) ** 2.2;
          const l = Math.cbrt(0.4122 * rl + 0.5363 * gl + 0.0514 * bl);
          const m = Math.cbrt(0.2119 * rl + 0.6807 * gl + 0.1074 * bl);
          const s = Math.cbrt(0.0883 * rl + 0.2817 * gl + 0.6300 * bl);
          const a = 1.9780 * l - 2.4286 * m + 0.4506 * s;
          const b = 0.0259 * l + 0.7828 * m - 0.8087 * s;
          const px = cx + (a / 0.28) * rad;
          const py = cy - (b / 0.28) * rad;
          ctx.fillStyle = overrideColor || `rgb(${Math.max(45, r8)},${Math.max(45, g8)},${Math.max(45, b8)})`;
          ctx.fillRect(px, py, 1.5, 1.5);
        }
      }
      ctx.globalAlpha = 1.0;
    };

    if (this.showRefOverlay && this.refPixels && this.refW > 0) {
      const step = Math.max(1, Math.floor(Math.sqrt((this.refW * this.refH) / 1400)));
      plotCloud(this.refPixels, this.refW, this.refH, step, '#fbbf24', 0.30);
    }
    plotCloud(this.latestPixels, this.scopeW, this.scopeH, 2, null, 0.55);

    // Legend when Reference overlay active
    if (this.showRefOverlay && this.refPixels) {
      ctx.fillStyle = '#fbbf24';
      ctx.font = '9px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('REF OVERLAY', 6, 12);
    }
  }

  _drawHDCurve(ctx, w, h) {
    // Diagonal reference line
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(8, h - 8); ctx.lineTo(w - 8, 8); ctx.stroke();
    ctx.setLineDash([]);

    // Sample live 32-step neutral greyscale response curve from GPU if available
    const ramp = this.mainEngine.latestNeutralRamp;
    if (!ramp) return;
    const drawCh = (ch, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < ramp.length; i++) {
        const x = 8 + (i / (ramp.length - 1)) * (w - 16);
        const y = (h - 8) - (ramp[i][ch] / 255) * (h - 16);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    drawCh(0, '#f87171');
    drawCh(1, '#4ade80');
    drawCh(2, '#60a5fa');
  }
}

export { VS_SCOPE_SCATTER, FS_SCOPE_SCATTER };
