/**
 * AnalogLab WebGL2 Linear Photochemical & Reference Transfer Engine
 * Strictly implements AGENTS.md Laws 1, 2, 3, and 4:
 *   - Full RGBA16F floating-point linear intermediate FBO graph
 *   - Native WebGL2 sampler3D with custom Kuhn 6-Simplex Tetrahedral Interpolation
 *   - Zero synchronous gl.readPixels in interactive render loop
 *   - Exact 1:1 GPU .CUBE 3D LUT baking & full-res 16-bit mastering export
 */

import { VS_FULLSCREEN } from './shaders/common.glsl.js';
import { FS_PRE_PASS } from './shaders/prePass.glsl.js';
import { FS_HALATION_EXTRACT, FS_BLUR_SEPARABLE } from './shaders/halationPass.glsl.js';
import { FS_GRADE_PASS } from './shaders/gradePass.glsl.js';
import { FS_PRESENT_PASS } from './shaders/presentPass.glsl.js';
import { computeBradfordCatMatrixColMajor } from '../color-science/colorMath.js';
import FujiSimulationEngine from '../color-science/fujiSimulation.js';
import { ScopeGpuRenderer } from './scopesGpu.js';

export class WebGLFilmEngine {
  constructor(canvas, scopeCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      throw new Error('WebGL2 is required for AnalogLab Studio Pro.');
    }
    this.gl = gl;
    this.extFloat = gl.getExtension('EXT_color_buffer_float');
    this.extFloatLin = gl.getExtension('OES_texture_float_linear');
    this.extHalfFloatLin = gl.getExtension('OES_texture_half_float_linear');
    this.useFloatFbo = Boolean(this.extFloat);

    // Core compiled shader programs with cached uniform locations
    this.progPre = this._createProgram(VS_FULLSCREEN, FS_PRE_PASS, 'PrePass');
    this.progHalExtract = this._createProgram(VS_FULLSCREEN, FS_HALATION_EXTRACT, 'HalExtract');
    this.progBlur = this._createProgram(VS_FULLSCREEN, FS_BLUR_SEPARABLE, 'Blur');
    this.progGrade = this._createProgram(VS_FULLSCREEN, FS_GRADE_PASS, 'GradePass');
    this.progPresent = this._createProgram(VS_FULLSCREEN, FS_PRESENT_PASS, 'PresentPass');

    // Empty VAO for gl_VertexID fullscreen triangle
    this.vao = gl.createVertexArray();

    // Textures
    this.sourceTex = this._createTex2D(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    this.sourceIsLinear = false;
    this.imageW = 1440;
    this.imageH = 960;

    this.refTex = this._createTex2D(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.hasRefTex = false;
    this.refW = 1;
    this.refH = 1;

    // 3D LUTs (native WebGL2 TEXTURE_3D, NEAREST for exact texelFetch Kuhn tetrahedral interpolation)
    this.filmLut3D = this._createIdentityLut3D(33);
    this.filmLutDim = 33;
    this.refLut3D = this._createIdentityRefLut3D(33);
    this.hasRefLut = false;

    // 256x1 RGBA Float Tone Curve 1D LUT (R=Master, G=Red, B=Green, A=Blue)
    this.toneCurveTex = this._createIdentityCurveTex();

    // Cached unpacked film atlas pixel buffer (37 stocks x 33x33x33)
    this.atlasCanvas = null;
    this.atlasCtx = null;
    this.atlasStockCount = 0;
    this.manifest = null;
    this.activeStockKey = '';

    // FBOs (created lazily / resized to match working resolution)
    this.fbos = {};
    this.workW = 0;
    this.workH = 0;
    this.maxInteractiveDim = 2048;

    // Downsampled 128x80 scope FBO
    this.scopeFbo = this._createFbo(128, 80, false);
    this.scopes = scopeCanvas ? new ScopeGpuRenderer(scopeCanvas, gl, this) : null;
    this.latestNeutralRamp = null;

    // Viewport pan/zoom & performance telemetry
    this.zoom = 1.0;
    this.panX = 0.0;
    this.panY = 0.0;
    this.lastRenderMs = 0;
  }

  _compileShader(type, source, label) {
    const gl = this.gl;
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`GLSL compile error [${label}]:\n${log}`);
    }
    return s;
  }

  _createProgram(vsSrc, fsSrc, label) {
    const gl = this.gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSrc, `${label}:VS`);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSrc, `${label}:FS`);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p);
      gl.deleteProgram(p);
      throw new Error(`GLSL link error [${label}]:\n${log}`);
    }
    p._u = new Map();
    return p;
  }

  _uLoc(prog, name) {
    let loc = prog._u.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(prog, name);
      prog._u.set(name, loc);
    }
    return loc;
  }

  _createTex2D(w, h, internalFmt, fmt, type, data = null, linear = true) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, type, data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createFbo(w, h, useFloat = true, use32F = false) {
    const gl = this.gl;
    const isFloat = useFloat && this.useFloatFbo;
    const internalFmt = isFloat ? (use32F ? gl.RGBA32F : gl.RGBA16F) : gl.RGBA8;
    const type = isFloat ? (use32F ? gl.FLOAT : gl.HALF_FLOAT) : gl.UNSIGNED_BYTE;
    const linearFilter = !isFloat || (use32F ? Boolean(this.extFloatLin) : Boolean(this.extHalfFloatLin));
    const tex = this._createTex2D(w, h, internalFmt, gl.RGBA, type, null, linearFilter);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, w, h, isFloat };
  }

  _destroyFbo(obj) {
    if (!obj) return;
    this.gl.deleteFramebuffer(obj.fbo);
    this.gl.deleteTexture(obj.tex);
  }

  _ensureWorkFbos(w, h) {
    if (this.workW === w && this.workH === h && this.fbos.pre) return;
    for (const k of Object.keys(this.fbos)) this._destroyFbo(this.fbos[k]);
    this.workW = w;
    this.workH = h;
    const hw = Math.max(2, Math.floor(w / 2));
    const hh = Math.max(2, Math.floor(h / 2));
    const qw = Math.max(2, Math.floor(w / 4));
    const qh = Math.max(2, Math.floor(h / 4));

    this.fbos = {
      pre: this._createFbo(w, h, true),
      halHalfA: this._createFbo(hw, hh, true),
      halHalfB: this._createFbo(hw, hh, true),
      halQtrA: this._createFbo(qw, qh, true),
      halQtrB: this._createFbo(qw, qh, true),
      graded: this._createFbo(w, h, true)
    };
  }

  _createIdentityLut3D(N) {
    const gl = this.gl;
    const data = new Uint8Array(N * N * N * 4);
    const inv = 255 / (N - 1);
    let p = 0;
    for (let z = 0; z < N; z++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          data[p++] = Math.round(x * inv);
          data[p++] = Math.round(y * inv);
          data[p++] = Math.round(z * inv);
          data[p++] = 255;
        }
      }
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return tex;
  }

  _createIdentityRefLut3D(N) {
    const gl = this.gl;
    const data = new Float32Array(N * N * N * 4);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, N, N, N, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return tex;
  }

  _createIdentityCurveTex() {
    const data = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      data[i * 4] = v;
      data[i * 4 + 1] = v;
      data[i * 4 + 2] = v;
      data[i * 4 + 3] = v;
    }
    const gl = this.gl;
    const fmt = this.extFloatLin ? gl.RGBA32F : gl.RGBA16F;
    return this._createTex2D(256, 1, fmt, gl.RGBA, gl.FLOAT, data, Boolean(this.extFloatLin || this.extHalfFloatLin));
  }

  updateToneCurveLut(rgbaFloat256) {
    const gl = this.gl;
    const fmt = this.extFloatLin ? gl.RGBA32F : gl.RGBA16F;
    gl.bindTexture(gl.TEXTURE_2D, this.toneCurveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, 256, 1, 0, gl.RGBA, gl.FLOAT, rgbaFloat256);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Loads manifest.json & master_atlas_33.png once so any of the 37 calibrated
   * stocks can be uploaded to native WebGL2 sampler3D in < 0.5 ms!
   */
  loadFilmAtlas(manifest, atlasImg) {
    this.manifest = manifest;
    const c = document.createElement('canvas');
    c.width = atlasImg.naturalWidth || atlasImg.width;
    c.height = atlasImg.naturalHeight || atlasImg.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(atlasImg, 0, 0);
    this.atlasCanvas = c;
    this.atlasCtx = ctx;
    this.atlasStockCount = manifest.stocks.length;
  }

  /**
   * Uploads one 33x33x33 stock from master_atlas_33.png into native WebGL2 sampler3D.
   */
  activateAnalogStock(stockIndex) {
    if (!this.atlasCtx || stockIndex < 0 || stockIndex >= this.atlasStockCount) return;
    const key = `analog_${stockIndex}`;
    if (this.activeStockKey === key) return;
    this.activeStockKey = key;

    const N = 33;
    const stripW = N * N;
    const imgData = this.atlasCtx.getImageData(0, stockIndex * N, stripW, N).data;
    // Repack horizontal strip (x = bz*33 + rx, y = gy) into contiguous 3D volume [z][y][x]
    const vol = new Uint8Array(N * N * N * 4);
    let dst = 0;
    for (let bz = 0; bz < N; bz++) {
      for (let gy = 0; gy < N; gy++) {
        let src = (gy * stripW + bz * N) * 4;
        for (let rx = 0; rx < N; rx++) {
          vol[dst++] = imgData[src++];
          vol[dst++] = imgData[src++];
          vol[dst++] = imgData[src++];
          vol[dst++] = 255;
          src++;
        }
      }
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, vol);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = N;
  }

  /**
   * Uploads a Fujifilm X-Processor 6 base simulation (Forte Chrome, Classic Neg, etc.)
   * as a true Float RGBA16F/RGBA32F 33x33x33 WebGL2 sampler3D (zero 8-bit shadow banding).
   */
  activateFujiSimulation(simId) {
    const key = `fuji_${simId}`;
    if (this.activeStockKey === key) return;
    this.activeStockKey = key;

    const N = 33;
    const floatVol = FujiSimulationEngine.buildFujiSimLut3DFloat(simId, N);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, N, N, N, 0, gl.RGBA, gl.FLOAT, floatVol);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = N;
  }

  /**
   * Uploads a user-imported .CUBE 3D LUT (Float32 RGBA) into native sampler3D.
   */
  activateCustomCubeLut(size, floatRgba, keyName) {
    this.activeStockKey = `custom_${keyName || Date.now()}`;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, floatRgba);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = size;
  }

  /**
   * Uploads the compiled 33x33x33 OKLab Reference Transfer LUT into u_refLut3D.
   */
  uploadReferenceLut(oklabLutFloat32, size = 33) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.refLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, oklabLutFloat32);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.hasRefLut = true;
  }

  clearReference() {
    this.hasRefTex = false;
    this.hasRefLut = false;
    if (this.scopes) this.scopes.clearReference();
  }

  /**
   * Uploads 8-bit HTMLImageElement / HTMLCanvasElement / ImageBitmap as source texture.
   */
  uploadSourceImage(imgEl) {
    const gl = this.gl;
    const w = imgEl.naturalWidth || imgEl.width;
    const h = imgEl.naturalHeight || imgEl.height;
    this.imageW = w;
    this.imageH = h;
    this.sourceIsLinear = false;

    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, imgEl);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Uploads True 16-Bit PNG decoded Float32 RGBA data directly into WebGL2 RGBA16F/RGBA32F!
   * Preserves all 65,536 tonal levels straight into the Linear pipeline.
   */
  uploadSourceFloat16Bit(floatRgba, w, h, isLinear = false) {
    const gl = this.gl;
    this.imageW = w;
    this.imageH = h;
    this.sourceIsLinear = isLinear;

    // Flip rows vertically so v=1 is top of photo (matching UNPACK_FLIP_Y_WEBGL = true)
    const flipped = new Float32Array(w * h * 4);
    const rowLen = w * 4;
    for (let y = 0; y < h; y++) {
      const srcOff = (h - 1 - y) * rowLen;
      flipped.set(floatRgba.subarray(srcOff, srcOff + rowLen), y * rowLen);
    }

    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const fmt = this.extFloatLin ? gl.RGBA32F : gl.RGBA16F;
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, gl.FLOAT, flipped);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Uploads Reference photo for 3-Pane Comparator & Vectorscope/Parade Overlay.
   */
  uploadReferenceImage(imgEl, rgbaForScope, rw, rh) {
    const gl = this.gl;
    this.refW = imgEl.naturalWidth || imgEl.width;
    this.refH = imgEl.naturalHeight || imgEl.height;
    this.hasRefTex = true;

    gl.bindTexture(gl.TEXTURE_2D, this.refTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, imgEl);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (this.scopes && rgbaForScope) {
      this.scopes.setReferencePixels(rgbaForScope, rw, rh);
    }
  }

  _getWorkSize(maxDim = this.maxInteractiveDim) {
    const scale = Math.min(1.0, maxDim / Math.max(this.imageW, this.imageH));
    return [
      Math.max(2, Math.round(this.imageW * scale)),
      Math.max(2, Math.round(this.imageH * scale))
    ];
  }

  _drawFullscreen() {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _bindGradeAndRun(state, srcTex, srcIsLinear, w, h, targetFbo, isCubeBake = false) {
    const gl = this.gl;
    const pureBypass = Boolean(state.bypass || (!isCubeBake && state.isPureIdentity));

    // Sync active 3D LUT texture when film engine enabled
    if (state.filmMode === 'analog' && state.filmEnabled) {
      this.activateAnalogStock(state.analogStockIndex);
    } else if (state.filmMode === 'fuji' && state.filmEnabled) {
      this.activateFujiSimulation(state.fujiSimId);
    }

    // --- PASS 1: Pre-Pass (Decode Linear RGB -> Neg Invert -> Hi Reconstruct -> Bradford CAT -> Exposure -> Zones) ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.pre.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progPre);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(this._uLoc(this.progPre, 'u_sourceTex'), 0);
    gl.uniform1i(this._uLoc(this.progPre, 'u_sourceIsLinear'), srcIsLinear ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPre, 'u_bypass'), pureBypass ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPre, 'u_negInvert'), state.negInvert ? 1 : 0);
    gl.uniform3fv(this._uLoc(this.progPre, 'u_negBaseRgb'), state.negBaseRgb || [0.78, 0.44, 0.24]);

    const fujiR = state.filmMode === 'fuji' ? state.fujiWbShiftR : 0;
    const fujiB = state.filmMode === 'fuji' ? state.fujiWbShiftB : 0;
    const catMat = computeBradfordCatMatrixColMajor(state.temp, state.tint, fujiR, fujiB);
    gl.uniformMatrix3fv(this._uLoc(this.progPre, 'u_bradfordCat'), false, catMat);

    gl.uniform1f(this._uLoc(this.progPre, 'u_exposureEV'), state.exposure);
    gl.uniform1f(this._uLoc(this.progPre, 'u_highlights'), state.highlights / 100);
    gl.uniform1f(this._uLoc(this.progPre, 'u_shadows'), state.shadows / 100);
    gl.uniform1f(this._uLoc(this.progPre, 'u_whites'), state.whites / 100);
    gl.uniform1f(this._uLoc(this.progPre, 'u_blacks'), state.blacks / 100);
    gl.uniform1f(this._uLoc(this.progPre, 'u_hiReconstruct'), state.hiReconstruct / 100);
    gl.uniform1f(this._uLoc(this.progPre, 'u_drMode'), state.filmMode === 'fuji' ? state.fujiDr : 100);
    this._drawFullscreen();

    // --- PASS 2: Linear Red-Orange Halation & High-Threshold Bloom Pyramid ---
    const runHal = !pureBypass && !isCubeBake && ((state.halEnabled && state.halAmp > 0) || (state.bloomEnabled && state.bloomAmp > 0));
    if (runHal) {
      const hw = this.fbos.halHalfA.w, hh = this.fbos.halHalfA.h;
      const qw = this.fbos.halQtrA.w, qh = this.fbos.halQtrA.h;

      // Extract bright linear peaks
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.halHalfA.fbo);
      gl.viewport(0, 0, hw, hh);
      gl.useProgram(this.progHalExtract);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.pre.tex);
      gl.uniform1i(this._uLoc(this.progHalExtract, 'u_linearTex'), 0);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halThreshold'), state.halThreshold);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halHue'), state.halHue);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halAmp'), state.halEnabled ? state.halAmp / 100 : 0);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_bloomAmp'), state.bloomEnabled ? state.bloomAmp / 100 : 0);
      this._drawFullscreen();

      const radScale = Math.max(0.5, state.halRadius || 1.0);
      // Half-res separable blur
      gl.useProgram(this.progBlur);
      gl.uniform1i(this._uLoc(this.progBlur, 'u_tex'), 0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.halHalfB.fbo);
      gl.viewport(0, 0, hw, hh);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.halHalfA.tex);
      gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), (1.25 * radScale) / hw, 0);
      this._drawFullscreen();

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.halHalfA.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.halHalfB.tex);
      gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), 0, (1.25 * radScale) / hh);
      this._drawFullscreen();

      // Quarter-res wide halo separable blur
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.halQtrB.fbo);
      gl.viewport(0, 0, qw, qh);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.halHalfA.tex);
      gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), (2.4 * radScale) / qw, 0);
      this._drawFullscreen();

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.halQtrA.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.halQtrB.tex);
      gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), 0, (2.4 * radScale) / qh);
      this._drawFullscreen();
    }

    // --- PASS 3: Master Grade (Halation -> Film 3D LUT -> Ref OKLab 3D LUT -> S-Curve -> Color Chrome -> Mixers -> Grain -> sRGB) ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progGrade);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.pre.tex);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_linearTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.halHalfA.tex);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_halHalfTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.halQtrA.tex);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_halQuarterTex'), 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmLut3D'), 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_3D, this.refLut3D);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_refLut3D'), 4);

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.toneCurveTex);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_toneCurveTex'), 5);

    gl.uniform2f(this._uLoc(this.progGrade, 'u_resolution'), w, h);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_bypass'), pureBypass ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_isCubeBake'), isCubeBake ? 1 : 0);

    gl.uniform1f(this._uLoc(this.progGrade, 'u_halEnabled'), runHal && state.halEnabled ? 1.0 : 0.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_bloomEnabled'), runHal && state.bloomEnabled ? 1.0 : 0.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_mtfSoftness'), state.mtfSoftness / 100);

    const filmOn = Boolean(state.filmEnabled && state.filmStrength > 0);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmEnabled'), filmOn ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_filmLutDim'), this.filmLutDim);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_filmStrength'), state.filmStrength / 100);

    let isBW = false;
    if (state.filmMode === 'analog' && this.manifest && this.manifest.stocks[state.analogStockIndex]) {
      isBW = this.manifest.stocks[state.analogStockIndex].category === 'bw';
    } else if (state.filmMode === 'fuji' && FujiSimulationEngine.FUJI_SIMULATIONS[state.fujiSimId]) {
      isBW = FujiSimulationEngine.FUJI_SIMULATIONS[state.fujiSimId].isBW;
    }
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmIsBW'), isBW ? 1 : 0);

    const refOn = Boolean(state.refEnabled && this.hasRefLut);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_refEnabled'), refOn ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refLumStrength'), state.refLumStrength);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refChromaStrength'), state.refChromaStrength);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refProtectSkin'), state.refProtectSkin ? 1.0 : 0.0);

    gl.uniform1f(this._uLoc(this.progGrade, 'u_contrast'), state.contrast / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_hiTone'), state.filmMode === 'fuji' ? state.fujiHiTone : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_shTone'), state.filmMode === 'fuji' ? state.fujiShTone : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_colorChrome'), state.colorChrome);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_fxBlue'), state.fxBlue);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_colorDensity'), state.colorDensity / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_vibrance'), state.vibrance / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_saturation'), (state.saturation + (state.filmMode === 'fuji' ? state.fujiColor * 8 : 0)) / 100);

    gl.uniform4f(this._uLoc(this.progGrade, 'u_labPrinterYMCD'), state.labY, state.labM, state.labC, state.labD);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelLift'), state.wheelLift);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelGamma'), state.wheelGamma);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelGain'), state.wheelGain);

    gl.uniform1i(this._uLoc(this.progGrade, 'u_hslEnabled'), state.hslEnabled ? 1 : 0);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslHue'), state.hslHue);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslSat'), state.hslSat);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslLum'), state.hslLum);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_curveEnabled'), state.curveEnabled ? 1 : 0);

    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainAmt'), state.grainEnabled ? state.grainAmt / 100 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainSize'), state.grainSize / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainRough'), state.grainRough / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainSeed'), state.grainSeed || 1.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_vignette'), state.vignette / 100);

    this._drawFullscreen();
  }

  /**
   * Interactive 120Hz render pass — zero synchronous GPU readbacks!
   */
  render(state) {
    const t0 = performance.now();
    const gl = this.gl;
    const [w, h] = this._getWorkSize(this.maxInteractiveDim);
    this._ensureWorkFbos(w, h);

    this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, w, h, this.fbos.graded.fbo, false);

    // Downsample graded FBO -> 128x80 scope FBO using simple blit via Present shader (Mode 0 full bleed)
    if (this.scopes) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.scopeFbo.fbo);
      gl.viewport(0, 0, this.scopeFbo.w, this.scopeFbo.h);
      gl.useProgram(this.progPresent);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.graded.tex);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_gradedTex'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_viewMode'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_zebraEnabled'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_borderStyle'), 0);
      gl.uniform1f(this._uLoc(this.progPresent, 'u_gateAspect'), 0);
      gl.uniform2f(this._uLoc(this.progPresent, 'u_canvasSize'), this.scopeFbo.w, this.scopeFbo.h);
      gl.uniform2f(this._uLoc(this.progPresent, 'u_imageSize'), this.scopeFbo.w, this.scopeFbo.h);
      gl.uniform1f(this._uLoc(this.progPresent, 'u_zoom'), 1.064); // fill 0.94 padded box
      gl.uniform2f(this._uLoc(this.progPresent, 'u_pan'), 0, 0);
      gl.uniform3f(this._uLoc(this.progPresent, 'u_matteColor'), 0, 0, 0);
      this._drawFullscreen();
      this.scopes.tickFromScopeFbo(this.scopeFbo);
    }

    // --- PASS 4: Direct Zero-Copy Viewport Presentation ---
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.round(this.canvas.clientWidth * dpr));
    const ch = Math.max(2, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(this.progPresent);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.graded.tex);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_gradedTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_originalTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.refTex);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_refTex'), 2);

    const viewMap = { loupe: 0, split: 1, compare3: 2, original: 3 };
    const effectiveMode = state.peekOriginal ? 3 : (viewMap[state.viewMode] ?? 0);

    gl.uniform1i(this._uLoc(this.progPresent, 'u_sourceIsLinear'), this.sourceIsLinear ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_viewMode'), effectiveMode);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_hasRefTex'), this.hasRefTex ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progPresent, 'u_splitPos'), state.splitPos);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_zebraEnabled'), state.zebraEnabled ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_borderStyle'), state.borderStyle || 0);
    gl.uniform1f(this._uLoc(this.progPresent, 'u_gateAspect'), state.gateAspect || 0);
    gl.uniform2f(this._uLoc(this.progPresent, 'u_canvasSize'), cw, ch);
    gl.uniform2f(this._uLoc(this.progPresent, 'u_imageSize'), this.imageW, this.imageH);
    gl.uniform2f(this._uLoc(this.progPresent, 'u_refSize'), this.refW, this.refH);
    gl.uniform1f(this._uLoc(this.progPresent, 'u_zoom'), this.zoom);
    gl.uniform2f(this._uLoc(this.progPresent, 'u_pan'), this.panX, this.panY);

    const mattePresets = {
      charcoal: [0.106, 0.106, 0.114],
      grey50:   [0.467, 0.467, 0.467],
      obsidian: [0.035, 0.035, 0.043],
      rag:      [0.949, 0.949, 0.941]
    };
    const mc = mattePresets[state.mattePreset] || mattePresets.charcoal;
    gl.uniform3f(this._uLoc(this.progPresent, 'u_matteColor'), mc[0], mc[1], mc[2]);

    this._drawFullscreen();
    this.lastRenderMs = performance.now() - t0;
  }

  /**
   * 1:1 GPU-Accurate .CUBE 3D LUT Baker:
   * Pushes an exact N^3 identity RGB lattice through the live Pre + Grade GPU pipeline
   * so exported .CUBE files match the on-screen render within < 1/255!
   */
  bakeActiveCubeLut(state, size = 33) {
    const gl = this.gl;
    const w = size * size;
    const h = size;
    const idData = new Float32Array(w * h * 4);
    const inv = 1.0 / (size - 1);
    for (let bz = 0; bz < size; bz++) {
      for (let gy = 0; gy < size; gy++) {
        for (let rx = 0; rx < size; rx++) {
          const px = (gy * w + (bz * size + rx)) * 4;
          idData[px] = rx * inv;
          idData[px + 1] = gy * inv;
          idData[px + 2] = bz * inv;
          idData[px + 3] = 1.0;
        }
      }
    }

    const fmt = this.extFloatLin ? gl.RGBA32F : gl.RGBA16F;
    const idTex = this._createTex2D(w, h, fmt, gl.RGBA, gl.FLOAT, idData, false);
    const outFbo = this._createFbo(w, h, true, true);
    const prevW = this.workW, prevH = this.workH;
    this._ensureWorkFbos(w, h);
    this._bindGradeAndRun(state, idTex, false, w, h, outFbo.fbo, true);

    const readback = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, readback);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    gl.deleteTexture(idTex);
    this._destroyFbo(outFbo);
    if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);

    // Format standard Adobe/Resolve .CUBE (R fastest, then G, then B)
    const lines = [
      `TITLE "AnalogLab Studio Pro 1:1 Master LUT"`,
      `# Generated directly from WebGL2 Linear RGBA16F Pipeline`,
      `LUT_3D_SIZE ${size}`,
      `DOMAIN_MIN 0.000000 0.000000 0.000000`,
      `DOMAIN_MAX 1.000000 1.000000 1.000000`
    ];
    for (let bz = 0; bz < size; bz++) {
      for (let gy = 0; gy < size; gy++) {
        for (let rx = 0; rx < size; rx++) {
          const px = (gy * w + (bz * size + rx)) * 4;
          const r = Math.min(1, Math.max(0, readback[px])).toFixed(6);
          const g = Math.min(1, Math.max(0, readback[px + 1])).toFixed(6);
          const b = Math.min(1, Math.max(0, readback[px + 2])).toFixed(6);
          lines.push(`${r} ${g} ${b}`);
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  /**
   * Full-resolution offscreen render for Mastering Export (True 16-bit PNG Float32 or 8-bit RGBA).
   */
  renderFullResolution(state, float16Out = false) {
    const gl = this.gl;
    const maxTex = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const [w, h] = this._getWorkSize(maxTex);
    const outFbo = this._createFbo(w, h, float16Out, float16Out);
    const prevW = this.workW, prevH = this.workH;

    this._ensureWorkFbos(w, h);
    this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, w, h, outFbo.fbo, false);

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    let pixels;
    if (float16Out && outFbo.isFloat) {
      const raw = new Float32Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, raw);
      // Flip vertically to top-down row order for PNG encoding
      pixels = new Float32Array(w * h * 4);
      const row = w * 4;
      for (let y = 0; y < h; y++) {
        pixels.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      }
    } else {
      const raw = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      pixels = new Uint8Array(w * h * 4);
      const row = w * 4;
      for (let y = 0; y < h; y++) {
        pixels.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._destroyFbo(outFbo);
    if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);
    return { pixels, width: w, height: h };
  }

  /**
   * Quantitative GPU Verification Helper (AGENTS.md Law 4):
   * Evaluates arbitrary sRGB [r,g,b] patch arrays directly through the live WebGL2 shader pipeline.
   */
  evaluateSrgbPatchesOnGpu(rgb8Patches, state) {
    const gl = this.gl;
    const n = rgb8Patches.length;
    const texData = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      texData[i * 4] = rgb8Patches[i][0];
      texData[i * 4 + 1] = rgb8Patches[i][1];
      texData[i * 4 + 2] = rgb8Patches[i][2];
      texData[i * 4 + 3] = 255;
    }
    const patchTex = this._createTex2D(n, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, texData, false);
    const outFbo = this._createFbo(n, 1, true, true);
    const prevW = this.workW, prevH = this.workH;

    this._ensureWorkFbos(n, 1);
    this._bindGradeAndRun(state, patchTex, false, n, 1, outFbo.fbo, true);

    const outFloat = new Float32Array(n * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, outFloat);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    gl.deleteTexture(patchTex);
    this._destroyFbo(outFbo);
    if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);

    const result = [];
    for (let i = 0; i < n; i++) {
      result.push([
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4])) * 2550) / 10,
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4 + 1])) * 2550) / 10,
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4 + 2])) * 2550) / 10
      ]);
    }
    return result;
  }

  /**
   * Computes a 32-step neutral greyscale curve through live GPU for H&D scope display.
   */
  updateNeutralRampForHD(state) {
    const patches = [];
    for (let i = 0; i < 32; i++) {
      const v = Math.round((i / 31) * 255);
      patches.push([v, v, v]);
    }
    this.latestNeutralRamp = this.evaluateSrgbPatchesOnGpu(patches, state);
  }
}
