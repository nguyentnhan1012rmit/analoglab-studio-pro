/**
 * True WebGL2 Hardware Point-Cloud Scopes (48,000 gl.POINTS Additive Phosphor Accumulation)
 * + Non-Blocking Async PBO + fenceSync Cursor Densitometer & Post-GPU Ref Telemetry
 *
 * Modes:
 *  - 'histogram' : Smooth RGB + Luma Waveform/Histogram distribution
 *  - 'parade'    : 48,000-pt Hardware GPU RGB Parade (+ Gold Reference Overlay)
 *  - 'vector'    : 16,000-pt Hardware GPU OKLab Polar Vectorscope (+ Skin I-Line & Ref Overlay)
 *  - 'waveform'  : 48,000-pt Broadcast IRE Luma/RGB Waveform
 *  - 'hd'        : Live 32-step GPU H&D Characteristic Tone Response Curve
 */

const VS_POINT_CLOUD = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform ivec2 u_grid;     // 160 x 100 = 16,000 pixels
uniform int   u_mode;     // 0 = Parade, 1 = Vectorscope, 2 = Waveform
uniform int   u_passCh;   // 0 = R, 1 = G, 2 = B, 3 = Ref Overlay
uniform vec3  u_tint;

out vec3 v_col;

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
  int id = gl_VertexID;
  int gx = id % u_grid.x;
  int gy = id / u_grid.x;
  vec2 uv = (vec2(float(gx), float(gy)) + 0.5) / vec2(u_grid);
  vec3 rgb = texelFetch(u_tex, ivec2(gx, gy), 0).rgb;

  gl_PointSize = 1.35;

  if (u_mode == 0) {
    // RGB Parade: 3 side-by-side columns
    int ch = u_passCh % 3;
    float colBase = float(ch) / 3.0;
    float x = colBase + (uv.x * 0.94 + 0.03) / 3.0;
    float y = (ch == 0) ? rgb.r : ((ch == 1) ? rgb.g : rgb.b);
    gl_Position = vec4(x * 2.0 - 1.0, y * 1.88 - 0.94, 0.0, 1.0);
    v_col = u_tint;
  } else if (u_mode == 1) {
    // OKLab Polar Vectorscope (aspect-corrected circle)
    vec3 lab = srgbToOklab(rgb);
    vec2 p = clamp(lab.yz / 0.26, -0.96, 0.96);
    // Scope canvas is ~310x116 (aspect ~2.67), scale X by 1/2.67 * 0.92 so circle is round!
    gl_Position = vec4(p.x * 0.35, p.y * 0.90, 0.0, 1.0);
    v_col = (u_passCh == 3) ? u_tint : max(rgb, vec3(0.24));
  } else {
    // Broadcast RGB Overlaid Waveform
    int ch = u_passCh % 3;
    float x = uv.x * 0.96 + 0.02;
    float y = (ch == 0) ? rgb.r : ((ch == 1) ? rgb.g : rgb.b);
    gl_Position = vec4(x * 2.0 - 1.0, y * 1.88 - 0.94, 0.0, 1.0);
    v_col = u_tint;
  }
}
`;

const FS_POINT_CLOUD = `#version 300 es
precision highp float;
in vec3 v_col;
uniform float u_energy;
out vec4 fragColor;
void main() {
  fragColor = vec4(v_col * u_energy, 1.0);
}
`;

const VS_QUAD = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FS_PHOSPHOR_DISPLAY = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_accumTex;
uniform int u_mode;
out vec4 fragColor;

void main() {
  vec3 energy = texture(u_accumTex, v_uv).rgb;
  // Logarithmic phosphor compression (DaVinci Resolve style crisp trace glow)
  vec3 mapped = 1.0 - exp(-energy * 1.45);
  vec3 bg = vec3(0.051, 0.055, 0.067);

  // Graticule lines
  float gLine = 0.0;
  if (u_mode == 0 || u_mode == 2) {
    // Horizontal IRE 25 / 50 / 75% guides
    for (int i = 1; i <= 3; i++) {
      float gy = 0.03 + 0.94 * (float(i) * 0.25);
      if (abs(v_uv.y - gy) < 0.0045) gLine = 0.07;
    }
    if (u_mode == 0) {
      if (abs(v_uv.x - 0.3333) < 0.002 || abs(v_uv.x - 0.6667) < 0.002) gLine = 0.11;
    }
  } else if (u_mode == 1) {
    // Polar Vectorscope graticule rings + Skin I-line (~46 deg OKLab)
    vec2 p = vec2((v_uv.x - 0.5) * 2.0 / 0.35, (v_uv.y - 0.5) * 2.0 / 0.90);
    float r = length(p);
    if (abs(r - 0.33) < 0.014 || abs(r - 0.66) < 0.014 || abs(r - 0.96) < 0.014) gLine = 0.09;
    if ((abs(p.x) < 0.012 || abs(p.y) < 0.012) && r < 0.96) gLine = max(gLine, 0.07);
    // Skin-tone I-line at 46 deg in quadrant I
    vec2 skinDir = vec2(cos(radians(46.0)), sin(radians(46.0)));
    float proj = dot(p, skinDir);
    float perp = abs(p.x * skinDir.y - p.y * skinDir.x);
    if (proj > 0.0 && proj < 0.96 && perp < 0.015) {
      bg = mix(bg, vec3(0.95, 0.72, 0.18), 0.38);
    }
  }

  fragColor = vec4(clamp(bg + vec3(gLine) + mapped, 0.0, 1.0), 1.0);
}
`;

export class ScopeGpuRenderer {
  constructor(canvas, mainGl, mainEngine) {
    this.canvas = canvas;
    this.mainGl = mainGl;
    this.mainEngine = mainEngine;
    this.mode = 'histogram'; // 'histogram' | 'waveform' | 'parade' | 'vector' | 'hd'
    this.showRefOverlay = true;
    this.onPixelsUpdated = null;

    // 160x100 = 16,000 sample grid (48,000 RGB point-cloud vertices!)
    this.scopeW = 160;
    this.scopeH = 100;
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
    this.refDownsampled = null;

    this.histR = new Uint32Array(256);
    this.histG = new Uint32Array(256);
    this.histB = new Uint32Array(256);
    this.histL = new Uint32Array(256);
    this.lastDrawMs = 0;

    // Create overlay 2D canvas for crisp vector Histogram & H&D spline curves,
    // while using dedicated WebGL2 hardware point-cloud context on this.canvas for Parade/Waveform/Vectorscope!
    this._initHardwarePointCloudGl();
  }

  _initHardwarePointCloudGl() {
    this.overlay2d = document.createElement('canvas');
    this.overlay2d.width = this.canvas.width;
    this.overlay2d.height = this.canvas.height;
    this.overlay2d.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;border-radius:4px;';
    if (this.canvas.parentElement) {
      this.canvas.parentElement.style.position = 'relative';
      this.canvas.parentElement.appendChild(this.overlay2d);
    }
    this.ctx2d = this.overlay2d.getContext('2d');

    const sgl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
    this.sgl = sgl;
    if (!sgl) return;

    sgl.getExtension('EXT_color_buffer_float');
    this.progCloud = this._compileProg(sgl, VS_POINT_CLOUD, FS_POINT_CLOUD);
    this.progDisp = this._compileProg(sgl, VS_QUAD, FS_PHOSPHOR_DISPLAY);
    this.vao = sgl.createVertexArray();

    this.sampleTex = this._makeSampleTex(sgl, this.scopeW, this.scopeH);
    this.refSampleTex = this._makeSampleTex(sgl, this.scopeW, this.scopeH);
    this._allocAccumFbo();
  }

  _compileProg(gl, vsSrc, fsSrc) {
    const comp = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const p = gl.createProgram();
    const vs = comp(gl.VERTEX_SHADER, vsSrc);
    const fs = comp(gl.FRAGMENT_SHADER, fsSrc);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return p;
  }

  _makeSampleTex(gl, w, h) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  }

  _allocAccumFbo() {
    const gl = this.sgl;
    if (!gl) return;
    const w = this.canvas.width, h = this.canvas.height;
    if (this.accumTex) gl.deleteTexture(this.accumTex);
    if (this.accumFbo) gl.deleteFramebuffer(this.accumFbo);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const extF = gl.getExtension('EXT_color_buffer_float');
    gl.texImage2D(gl.TEXTURE_2D, 0, extF ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, extF ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.accumTex = tex;
    this.accumFbo = fbo;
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

      if (this.sgl) {
        this.sgl.bindTexture(this.sgl.TEXTURE_2D, this.sampleTex);
        this.sgl.texSubImage2D(this.sgl.TEXTURE_2D, 0, 0, 0, this.scopeW, this.scopeH, this.sgl.RGBA, this.sgl.UNSIGNED_BYTE, this.latestPixels);
      }

      this._updateHistogramBins();
      this.draw2DScopes();
      if (typeof this.onPixelsUpdated === 'function') this.onPixelsUpdated(this.latestPixels, this.scopeW, this.scopeH);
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
    // Resample Reference into exact 160x100 texture for hardware GPU point-cloud overlay!
    const resampled = new Uint8Array(this.scopeW * this.scopeH * 4);
    for (let y = 0; y < this.scopeH; y++) {
      // Flip Y so bottom=0 matches scope FBO
      const sy = Math.min(h - 1, Math.floor(((this.scopeH - 1 - y) / this.scopeH) * h));
      for (let x = 0; x < this.scopeW; x++) {
        const sx = Math.min(w - 1, Math.floor((x / this.scopeW) * w));
        const so = (sy * w + sx) * 4;
        const dst = (y * this.scopeW + x) * 4;
        resampled[dst] = rgba[so];
        resampled[dst + 1] = rgba[so + 1];
        resampled[dst + 2] = rgba[so + 2];
        resampled[dst + 3] = 255;
      }
    }
    this.refDownsampled = resampled;
    if (this.sgl) {
      this.sgl.bindTexture(this.sgl.TEXTURE_2D, this.refSampleTex);
      this.sgl.texSubImage2D(this.sgl.TEXTURE_2D, 0, 0, 0, this.scopeW, this.scopeH, this.sgl.RGBA, this.sgl.UNSIGNED_BYTE, resampled);
    }
    if (this.hasLatestPixels) this.draw2DScopes();
  }

  clearReference() {
    this.refPixels = null;
    this.refDownsampled = null;
    if (this.hasLatestPixels) this.draw2DScopes();
  }

  tickFromScopeFbo(scopeFbo) {
    const gl = this.mainGl;
    if (!this._tryConsumeSync()) {
      this._scheduleSyncPoll();
      return;
    }

    const now = performance.now();
    if (now - this.lastDrawMs < 24 && this.hasLatestPixels) return;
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
      this.histL[Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b))]++;
    }
  }

  draw2DScopes() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx2d.clearRect(0, 0, w, h);

    // Modes rendered via True WebGL2 48,000-Vertex Hardware Point-Cloud Scattering!
    if (this.sgl && (this.mode === 'parade' || this.mode === 'vector' || this.mode === 'waveform')) {
      this.overlay2d.style.display = 'none';
      this._renderHardwarePointCloud();
      return;
    }

    // Vector spline modes (Histogram & H&D Curve) rendered crisply on overlay2d
    this.overlay2d.style.display = 'block';
    const ctx = this.ctx2d;
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = Math.round((h * i) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    if (this.mode === 'histogram') this._drawHistogram(ctx, w, h);
    else if (this.mode === 'hd') this._drawHDCurve(ctx, w, h);
  }

  _renderHardwarePointCloud() {
    const gl = this.sgl;
    const w = this.canvas.width, h = this.canvas.height;
    const count = this.scopeW * this.scopeH;
    const modeInt = this.mode === 'parade' ? 0 : (this.mode === 'vector' ? 1 : 2);

    // Pass 1: Accumulate additive float energy into RGBA16F FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.accumFbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.progCloud);
    gl.bindVertexArray(this.vao);
    gl.uniform2i(gl.getUniformLocation(this.progCloud, 'u_grid'), this.scopeW, this.scopeH);
    gl.uniform1i(gl.getUniformLocation(this.progCloud, 'u_mode'), modeInt);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(gl.getUniformLocation(this.progCloud, 'u_tex'), 0);

    const locCh = gl.getUniformLocation(this.progCloud, 'u_passCh');
    const locTint = gl.getUniformLocation(this.progCloud, 'u_tint');
    const locEnergy = gl.getUniformLocation(this.progCloud, 'u_energy');

    // Optional Gold Reference Point-Cloud Overlay
    if (this.showRefOverlay && this.refDownsampled) {
      gl.bindTexture(gl.TEXTURE_2D, this.refSampleTex);
      gl.uniform1f(locEnergy, 0.022);
      if (modeInt === 1) {
        gl.uniform1i(locCh, 3);
        gl.uniform3f(locTint, 1.0, 0.75, 0.15);
        gl.drawArrays(gl.POINTS, 0, count);
      } else {
        for (let c = 0; c < 3; c++) {
          gl.uniform1i(locCh, c);
          gl.uniform3f(locTint, 0.98, 0.74, 0.16);
          gl.drawArrays(gl.POINTS, 0, count);
        }
      }
    }

    // Active Graded Frame Point-Cloud (48,000 points for Parade/Waveform; 16,000 for Vectorscope)
    gl.bindTexture(gl.TEXTURE_2D, this.sampleTex);
    if (modeInt === 1) {
      gl.uniform1f(locEnergy, 0.045);
      gl.uniform1i(locCh, 0);
      gl.uniform3f(locTint, 1.0, 1.0, 1.0);
      gl.drawArrays(gl.POINTS, 0, count);
    } else {
      gl.uniform1f(locEnergy, modeInt === 0 ? 0.055 : 0.032);
      const colors = [[0.96, 0.28, 0.24], [0.24, 0.92, 0.44], [0.28, 0.58, 1.0]];
      for (let c = 0; c < 3; c++) {
        gl.uniform1i(locCh, c);
        gl.uniform3fv(locTint, colors[c]);
        gl.drawArrays(gl.POINTS, 0, count);
      }
    }

    gl.disable(gl.BLEND);

    // Pass 2: Log-Phosphor Tone-Map + Graticules to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progDisp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.accumTex);
    gl.uniform1i(gl.getUniformLocation(this.progDisp, 'u_accumTex'), 0);
    gl.uniform1i(gl.getUniformLocation(this.progDisp, 'u_mode'), modeInt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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

  _drawHDCurve(ctx, w, h) {
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(8, h - 8); ctx.lineTo(w - 8, 8); ctx.stroke();
    ctx.setLineDash([]);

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
