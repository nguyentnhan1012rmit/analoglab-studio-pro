/**
 * AnalogLab Studio Pro 3.0 — WebGL2 16-Bit RGBA16F Linear Photochemical & Tiled 8K Engine
 * Upgrades over v2.0:
 *  - True 16-Bit RGBA16F/RGBA32F 3D LUTs decoded from master_atlas_33_16bit.png (zero 8-bit quantization!)
 *  - 5-Level Multi-Mip Optical Pyramid (Inverse-Power Halation + Black Pro-Mist + DIR Eberhard Clarity)
 *  - Physical Film Gate Millimeters (100% WYSIWYG grain & optics across 1K preview and 8K export)
 *  - 4 Real-Time Local Dodge/Burn Masks + Horizon Straightening
 *  - Tiled Offscreen Mastering Export up to 8192px (67 MP) with 128px seamless halo overlap
 *  - 33^3 / 65^3 GPU .CUBE Baker + HaldCLUT Level 8 (512x512) Baker + Live GPU Stock Thumbnails
 *  - Snapshot A/B Split-Wipe Texture & Display-P3 Wide-Gamut Support
 */

import { VS_FULLSCREEN } from './shaders/common.glsl.js';
import { FS_PRE_PASS } from './shaders/prePass.glsl.js';
import { FS_HALATION_EXTRACT, FS_BLUR_SEPARABLE } from './shaders/halationPass.glsl.js';
import { FS_GRADE_PASS } from './shaders/gradePass.glsl.js';
import { FS_PRESENT_PASS } from './shaders/presentPass.glsl.js';
import { computeBradfordCatMatrixColMajor } from '../color-science/colorMath.js';
import { computeLabChemistryUniforms } from '../color-science/labPhysics.js';
import { computePhysicalGateUniforms } from '../color-science/gateFormats.js';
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
      throw new Error('WebGL2 is required for AnalogLab Studio Pro 3.0.');
    }
    this.gl = gl;
    this.extFloat = gl.getExtension('EXT_color_buffer_float');
    this.extFloatLin = gl.getExtension('OES_texture_float_linear');
    this.extHalfFloatLin = gl.getExtension('OES_texture_half_float_linear');
    this.useFloatFbo = Boolean(this.extFloat);
    this.supportsDisplayP3 = 'drawingBufferColorSpace' in gl;

    this.progPre = this._createProgram(VS_FULLSCREEN, FS_PRE_PASS, 'PrePass');
    this.progHalExtract = this._createProgram(VS_FULLSCREEN, FS_HALATION_EXTRACT, 'HalExtract');
    this.progBlur = this._createProgram(VS_FULLSCREEN, FS_BLUR_SEPARABLE, 'Blur');
    this.progGrade = this._createProgram(VS_FULLSCREEN, FS_GRADE_PASS, 'GradePass');
    this.progPresent = this._createProgram(VS_FULLSCREEN, FS_PRESENT_PASS, 'PresentPass');

    this.vao = gl.createVertexArray();

    // Source, Reference & Snapshot A textures
    this.sourceTex = this._createTex2D(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    this.sourceIsLinear = false;
    this.imageW = 1440;
    this.imageH = 960;

    this.refTex = this._createTex2D(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.hasRefTex = false;
    this.refW = 1;
    this.refH = 1;

    this.snapshotTex = this._createTex2D(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.hasSnapshot = false;

    // Native WebGL2 16-bit/32-bit Float TEXTURE_3D LUTs (NEAREST for Kuhn 6-Simplex Tetrahedral texelFetch)
    this.filmLut3D = this._createIdentityFloatLut3D(33);
    this.filmLutDim = 33;
    this.activeFilmLutFloat = null;
    this.customLutFloat = null;

    this.refLut3D = this._createIdentityFloatLut3D(33);
    this.hasRefLut = false;

    this.toneCurveTex = this._createIdentityCurveTex();

    // 16-bit Master Atlas Float/Uint16 storage (51 stocks x 33^3)
    this.atlas16Float = null;
    this.atlas16Width = 0;
    this.atlas16Height = 0;
    this.atlasCanvas = null;
    this.atlasCtx = null;
    this.atlasStockCount = 0;
    this.manifest = null;
    this.activeStockKey = '';
    this.is16BitLutLoaded = false;

    this.fbos = {};
    this.auxPreFbo = null;
    this.workW = 0;
    this.workH = 0;
    this.maxInteractiveDim = 2048;

    this.scopeFbo = this._createFbo(160, 100, false);
    this.scopes = scopeCanvas ? new ScopeGpuRenderer(scopeCanvas, gl, this) : null;
    this.latestNeutralRamp = null;

    this.zoom = 1.0;
    this.panX = 0.0;
    this.panY = 0.0;
    this.lastRenderMs = 0;
  }

  setDisplayColorSpace(space = 'srgb') {
    if (this.supportsDisplayP3) {
      try {
        this.gl.drawingBufferColorSpace = (space === 'display-p3') ? 'display-p3' : 'srgb';
      } catch (_) {}
    }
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

  setInteractiveResolutionCap(px = 2048) {
    const clean = Math.max(800, Math.min(4096, Number(px) || 2048));
    this.maxInteractiveDim = clean;
  }

  _ensureAuxPreFbo(w, h) {
    if (this.auxPreFbo && this.auxPreFbo.w === w && this.auxPreFbo.h === h) {
      return this.auxPreFbo;
    }
    if (this.auxPreFbo) this._destroyFbo(this.auxPreFbo);
    this.auxPreFbo = this._createFbo(w, h, true);
    return this.auxPreFbo;
  }

  _ensureWorkFbos(w, h) {
    if (this.workW === w && this.workH === h && this.fbos.pre) return;
    for (const k of Object.keys(this.fbos)) this._destroyFbo(this.fbos[k]);
    this.workW = w;
    this.workH = h;

    const dims = [1, 2, 3, 4, 5].map((lv) => [
      Math.max(2, Math.floor(w >> lv)),
      Math.max(2, Math.floor(h >> lv))
    ]);

    this.fbos = {
      pre: this._createFbo(w, h, true),
      graded: this._createFbo(w, h, true),
      mip1A: this._createFbo(dims[0][0], dims[0][1], true),
      mip1B: this._createFbo(dims[0][0], dims[0][1], true),
      mip2A: this._createFbo(dims[1][0], dims[1][1], true),
      mip2B: this._createFbo(dims[1][0], dims[1][1], true),
      mip3A: this._createFbo(dims[2][0], dims[2][1], true),
      mip3B: this._createFbo(dims[2][0], dims[2][1], true),
      mip4A: this._createFbo(dims[3][0], dims[3][1], true),
      mip4B: this._createFbo(dims[3][0], dims[3][1], true),
      mip5A: this._createFbo(dims[4][0], dims[4][1], true),
      mip5B: this._createFbo(dims[4][0], dims[4][1], true)
    };
  }

  _createIdentityFloatLut3D(N) {
    const gl = this.gl;
    const data = new Float32Array(N * N * N * 4);
    const inv = 1.0 / (N - 1);
    let p = 0;
    for (let z = 0; z < N; z++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          data[p++] = x * inv;
          data[p++] = y * inv;
          data[p++] = z * inv;
          data[p++] = 1.0;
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
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, N, N, N, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_3D, null);
    return tex;
  }

  _createIdentityCurveTex() {
    const data = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = v;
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
   * Loads True 16-Bit decoded Float32 RGBA atlas (primary) or 8-Bit fallback Image.
   */
  loadFilmAtlas16Bit(manifest, floatRgba, width, height) {
    this.manifest = manifest;
    this.atlas16Float = floatRgba;
    this.atlas16Width = width;
    this.atlas16Height = height;
    this.atlasStockCount = manifest.stocks.length;
    this.is16BitLutLoaded = true;
    this.activeStockKey = '';
  }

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
    this.activeStockKey = '';
  }

  /**
   * Extracts a 33^3 Float32Array RGBA volume for any analog stock (16-bit precision when loaded!).
   */
  extractAnalogStockFloat32(stockIndex) {
    const N = 33;
    const stripW = N * N;
    const vol = new Float32Array(N * N * N * 4);

    if (this.atlas16Float) {
      let dst = 0;
      const yBase = stockIndex * N;
      for (let bz = 0; bz < N; bz++) {
        for (let gy = 0; gy < N; gy++) {
          let src = ((yBase + gy) * stripW + bz * N) * 4;
          for (let rx = 0; rx < N; rx++) {
            vol[dst++] = this.atlas16Float[src++];
            vol[dst++] = this.atlas16Float[src++];
            vol[dst++] = this.atlas16Float[src++];
            vol[dst++] = 1.0;
            src++;
          }
        }
      }
      return vol;
    }

    if (this.atlasCtx) {
      const imgData = this.atlasCtx.getImageData(0, stockIndex * N, stripW, N).data;
      const inv255 = 1.0 / 255.0;
      let dst = 0;
      for (let bz = 0; bz < N; bz++) {
        for (let gy = 0; gy < N; gy++) {
          let src = (gy * stripW + bz * N) * 4;
          for (let rx = 0; rx < N; rx++) {
            vol[dst++] = imgData[src++] * inv255;
            vol[dst++] = imgData[src++] * inv255;
            vol[dst++] = imgData[src++] * inv255;
            vol[dst++] = 1.0;
            src++;
          }
        }
      }
    }
    return vol;
  }

  /**
   * Returns the active 3D LUT Float32Array volume for Post-Film Reference Match chaining (Phase 3).
   */
  getActiveFilmLutVolume(state) {
    if (!state.filmEnabled || state.filmStrength <= 0 || state.filmMode === 'none') return null;
    if (state.filmMode === 'analog') {
      return { data: this.extractAnalogStockFloat32(state.analogStockIndex), dim: 33 };
    }
    if (state.filmMode === 'fuji') {
      return { data: FujiSimulationEngine.buildFujiSimLut3DFloat(state.fujiSimId, 33), dim: 33 };
    }
    if (state.filmMode === 'custom' && this.customLutFloat) {
      return { data: this.customLutFloat, dim: this.filmLutDim };
    }
    return null;
  }

  activateAnalogStock(stockIndex) {
    if (stockIndex < 0 || stockIndex >= this.atlasStockCount) return;
    const key = `analog16_${stockIndex}_${this.is16BitLutLoaded ? 1 : 0}`;
    if (this.activeStockKey === key) return;
    this.activeStockKey = key;

    const N = 33;
    const vol = this.extractAnalogStockFloat32(stockIndex);
    this.activeFilmLutFloat = vol;

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    // True 16-Bit RGBA16F GPU 3D LUT!
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, N, N, N, 0, gl.RGBA, gl.FLOAT, vol);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = N;
  }

  activateFujiSimulation(simId) {
    const key = `fuji_${simId}`;
    if (this.activeStockKey === key) return;
    this.activeStockKey = key;

    const N = 33;
    const floatVol = FujiSimulationEngine.buildFujiSimLut3DFloat(simId, N);
    this.activeFilmLutFloat = floatVol;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, N, N, N, 0, gl.RGBA, gl.FLOAT, floatVol);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = N;
  }

  activateCustomCubeLut(size, floatRgba, keyName) {
    this.activeStockKey = `custom_${keyName || Date.now()}`;
    this.customLutFloat = floatRgba;
    this.activeFilmLutFloat = floatRgba;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, size, size, size, 0, gl.RGBA, gl.FLOAT, floatRgba);
    gl.bindTexture(gl.TEXTURE_3D, null);
    this.filmLutDim = size;
  }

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
   * Freezes current graded FBO into Snapshot A texture for live A/B Split-Wipe comparison!
   */
  captureSnapshotFromGraded() {
    if (!this.fbos.graded) return false;
    const gl = this.gl;
    const w = this.fbos.graded.w, h = this.fbos.graded.h;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbos.graded.fbo);
    gl.bindTexture(gl.TEXTURE_2D, this.snapshotTex);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 0, 0, w, h, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    this.hasSnapshot = true;
    return true;
  }

  clearSnapshot() {
    this.hasSnapshot = false;
  }

  uploadSourceImage(imgEl) {
    const gl = this.gl;
    const w = imgEl.naturalWidth || imgEl.width;
    const h = imgEl.naturalHeight || imgEl.height;
    this.imageW = w;
    this.imageH = h;
    this.sourceIsLinear = false;
    this.hasSnapshot = false;

    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, imgEl);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  uploadSourceFloat16Bit(floatRgba, w, h, isLinear = false) {
    const gl = this.gl;
    this.imageW = w;
    this.imageH = h;
    this.sourceIsLinear = isLinear;
    this.hasSnapshot = false;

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

  _computeStraightenZoom(rotRad, aspect) {
    const a = Math.abs(rotRad);
    if (a < 1e-5) return 1.0;
    const c = Math.cos(a), s = Math.sin(a);
    const z1 = c + s * aspect;
    const z2 = c + s / Math.max(0.1, aspect);
    return Math.max(z1, z2);
  }

  _bindGradeAndRun(state, srcTex, srcIsLinear, w, h, targetFbo, isCubeBake = false, uvRegion = [0, 0, 1, 1], fullImageW = null, fullImageH = null) {
    const gl = this.gl;
    const pureBypass = Boolean(state.bypass || (!isCubeBake && state.isPureIdentity));
    const globalW = fullImageW || w;
    const globalH = fullImageH || h;
    const mb = state.moduleBypass || {};

    if (state.filmMode === 'analog' && state.filmEnabled) {
      this.activateAnalogStock(state.analogStockIndex);
    } else if (state.filmMode === 'fuji' && state.filmEnabled) {
      this.activateFujiSimulation(state.fujiSimId);
    }

    const labChem = computeLabChemistryUniforms(state);
    const gatePhys = computePhysicalGateUniforms(state.gateFormatId || 'full35', this.imageW, this.imageH, globalW, globalH);

    // Use dedicated auxPreFbo for LUT bakes, H&D patches & live ribbon thumbnails so the 12 full-res FBOs never thrash!
    const preTarget = isCubeBake ? this._ensureAuxPreFbo(w, h) : this.fbos.pre;

    // --- PASS 1: Pre-Pass + Local Masks + Straighten + Linear Flash/Wratten Optics ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, preTarget.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progPre);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(this._uLoc(this.progPre, 'u_sourceTex'), 0);
    gl.uniform4fv(this._uLoc(this.progPre, 'u_uvRegion'), uvRegion);

    const imgAspect = this.imageW / Math.max(1, this.imageH);
    const rotRad = (!isCubeBake && !mb.crop && state.rotateDeg) ? (state.rotateDeg * Math.PI / 180) : 0.0;
    const rotZoom = this._computeStraightenZoom(rotRad, imgAspect);
    gl.uniform2f(this._uLoc(this.progPre, 'u_imageAspectVec'), imgAspect, 1.0);
    gl.uniform1f(this._uLoc(this.progPre, 'u_rotateRad'), rotRad);
    gl.uniform1f(this._uLoc(this.progPre, 'u_rotateZoom'), rotZoom);

    gl.uniform1i(this._uLoc(this.progPre, 'u_sourceIsLinear'), srcIsLinear ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPre, 'u_bypass'), pureBypass ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPre, 'u_isCubeBake'), isCubeBake ? 1 : 0);

    const basicOff = Boolean(mb.basic);
    gl.uniform1i(this._uLoc(this.progPre, 'u_negInvert'), (!basicOff && state.negInvert) ? 1 : 0);
    gl.uniform3fv(this._uLoc(this.progPre, 'u_negBaseRgb'), state.negBaseRgb || [0.78, 0.44, 0.24]);

    const fujiR = state.filmMode === 'fuji' ? state.fujiWbShiftR : 0;
    const fujiB = state.filmMode === 'fuji' ? state.fujiWbShiftB : 0;
    const catMat = computeBradfordCatMatrixColMajor(basicOff ? 0 : state.temp, basicOff ? 0 : state.tint, fujiR, fujiB);
    gl.uniformMatrix3fv(this._uLoc(this.progPre, 'u_bradfordCat'), false, catMat);

    gl.uniform1f(this._uLoc(this.progPre, 'u_exposureEV'), basicOff ? 0 : state.exposure);
    gl.uniform1f(this._uLoc(this.progPre, 'u_highlights'), basicOff ? 0 : (state.highlights / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_shadows'), basicOff ? 0 : (state.shadows / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_whites'), basicOff ? 0 : (state.whites / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_blacks'), basicOff ? 0 : (state.blacks / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_hiReconstruct'), basicOff ? 0 : (state.hiReconstruct / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_drMode'), state.filmMode === 'fuji' ? state.fujiDr : 100);

    const chemOff = Boolean(mb.chemistry);
    const wrattenMap = { none: 0, yellow8: 1, orange16: 2, red25: 3, green58: 4, blue47: 5 };
    gl.uniform1i(this._uLoc(this.progPre, 'u_wrattenMode'), chemOff ? 0 : (wrattenMap[state.wrattenFilter] || 0));
    gl.uniform1f(this._uLoc(this.progPre, 'u_preFlash'), chemOff ? 0 : ((state.preFlash || 0) / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_portraitFill'), chemOff ? 0 : ((state.portraitFill || 0) / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_xenonFlash'), chemOff ? 0 : ((state.xenonFlash || 0) / 100));
    gl.uniform1f(this._uLoc(this.progPre, 'u_flashWarmth'), chemOff ? 0 : ((state.flashWarmth || 0) / 100));

    // Upload up to 4 active Local Darkroom Masks
    const activeMasks = (!isCubeBake && !mb.masks && Array.isArray(state.masks))
      ? state.masks.filter((m) => m && m.enabled).slice(0, 4)
      : [];
    gl.uniform1i(this._uLoc(this.progPre, 'u_maskCount'), activeMasks.length);
    if (activeMasks.length > 0) {
      const mTypes = [0, 0, 0, 0];
      const geomFlat = new Float32Array(16);
      const feathFlat = new Float32Array(8);
      const gr1Flat = new Float32Array(16);
      const gr2Flat = new Float32Array(16);
      const typeMap = { radial: 1, linear: 2, luma: 3, skin: 4 };
      activeMasks.forEach((m, i) => {
        mTypes[i] = typeMap[m.type] || 1;
        geomFlat.set(m.geom || [0.5, 0.5, 0.32, 0.32], i * 4);
        feathFlat[i * 2] = m.feather ?? 0.45;
        feathFlat[i * 2 + 1] = m.invert ? 1.0 : 0.0;
        gr1Flat.set([m.exposure || 0, (m.temp || 0) / 100, (m.tint || 0) / 100, (m.contrast || 0) / 100], i * 4);
        gr2Flat.set([(m.saturation || 0) / 100, (m.softness || 0) / 100, m.rangeCenter ?? 0.65, m.rangeWidth ?? 0.25], i * 4);
      });
      gl.uniform4iv(this._uLoc(this.progPre, 'u_maskTypes'), mTypes);
      gl.uniform4fv(this._uLoc(this.progPre, 'u_maskGeom'), geomFlat);
      gl.uniform2fv(this._uLoc(this.progPre, 'u_maskFeatherInv'), feathFlat);
      gl.uniform4fv(this._uLoc(this.progPre, 'u_maskGrade1'), gr1Flat);
      gl.uniform4fv(this._uLoc(this.progPre, 'u_maskGrade2'), gr2Flat);
    }
    this._drawFullscreen();

    // --- PASS 2: 5-Level Multi-Mip Optical Pyramid (Halation + Bloom + Pro-Mist + DIR Clarity) ---
    const opticsOff = Boolean(mb.optics);
    const effDirClarity = (basicOff ? 0 : (state.dirClarity || 0)) + (labChem.devClarityBoost || 0) * 100;
    const scatterOn = !pureBypass && !isCubeBake && !opticsOff && (
      (state.halEnabled && state.halAmp > 0) ||
      (state.bloomEnabled && state.bloomAmp > 0) ||
      ((state.proMist || 0) > 0)
    );
    const clarityOn = !pureBypass && !isCubeBake && Math.abs(effDirClarity) > 0.5;

    if (scatterOn || clarityOn) {
      const m1A = this.fbos.mip1A;
      gl.bindFramebuffer(gl.FRAMEBUFFER, m1A.fbo);
      gl.viewport(0, 0, m1A.w, m1A.h);
      gl.useProgram(this.progHalExtract);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, preTarget.tex);
      gl.uniform1i(this._uLoc(this.progHalExtract, 'u_linearTex'), 0);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halThreshold'), state.halThreshold);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halHue'), state.halHue);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_halAmp'), (!opticsOff && state.halEnabled) ? state.halAmp / 100 : 0);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_bloomAmp'), (!opticsOff && state.bloomEnabled) ? state.bloomAmp / 100 : 0);
      gl.uniform1f(this._uLoc(this.progHalExtract, 'u_proMistAmp'), opticsOff ? 0 : ((state.proMist || 0) / 100));
      this._drawFullscreen();

      const resFactor = Math.hypot(globalW, globalH) / 1600.0;
      const radScale = Math.max(0.4, (state.halRadius || 1.0) * gatePhys.psfRadiusScale * resFactor);

      gl.useProgram(this.progBlur);
      gl.uniform1i(this._uLoc(this.progBlur, 'u_tex'), 0);

      const blurLevel = (srcTexIn, fboB, fboA, stepMult) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fboB.fbo);
        gl.viewport(0, 0, fboB.w, fboB.h);
        gl.bindTexture(gl.TEXTURE_2D, srcTexIn);
        gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), stepMult / fboB.w, 0);
        this._drawFullscreen();

        gl.bindFramebuffer(gl.FRAMEBUFFER, fboA.fbo);
        gl.bindTexture(gl.TEXTURE_2D, fboB.tex);
        gl.uniform2f(this._uLoc(this.progBlur, 'u_texelStep'), 0, stepMult / fboA.h);
        this._drawFullscreen();
      };

      blurLevel(this.fbos.mip1A.tex, this.fbos.mip1B, this.fbos.mip1A, 1.0 * radScale);
      blurLevel(this.fbos.mip1A.tex, this.fbos.mip2B, this.fbos.mip2A, 1.35 * radScale);
      blurLevel(this.fbos.mip2A.tex, this.fbos.mip3B, this.fbos.mip3A, 1.65 * radScale);
      if (scatterOn) {
        blurLevel(this.fbos.mip3A.tex, this.fbos.mip4B, this.fbos.mip4A, 1.9 * radScale);
        blurLevel(this.fbos.mip4A.tex, this.fbos.mip5B, this.fbos.mip5A, 2.2 * radScale);
      }
    }

    // --- PASS 3: Master 16-Bit Grade Pass ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.progGrade);

    const safeMipTex = (fboObj) => (fboObj ? fboObj.tex : preTarget.tex);
    const bind2D = (unit, tex, name) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(this._uLoc(this.progGrade, name), unit);
    };
    bind2D(0, preTarget.tex, 'u_linearTex');
    bind2D(1, safeMipTex(isCubeBake ? null : this.fbos.mip1A), 'u_mip1Tex');
    bind2D(2, safeMipTex(isCubeBake ? null : this.fbos.mip2A), 'u_mip2Tex');
    bind2D(3, safeMipTex(isCubeBake ? null : this.fbos.mip3A), 'u_mip3Tex');
    bind2D(4, safeMipTex(isCubeBake ? null : this.fbos.mip4A), 'u_mip4Tex');
    bind2D(5, safeMipTex(isCubeBake ? null : this.fbos.mip5A), 'u_mip5Tex');
    bind2D(6, this.toneCurveTex, 'u_toneCurveTex');

    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_3D, this.filmLut3D);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmLut3D'), 7);

    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_3D, this.refLut3D);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_refLut3D'), 8);

    bind2D(9, srcTex, 'u_origSourceTex');

    const outputGamut = (!isCubeBake && state.colorSpace === 'display-p3') ? 1 : 0;
    gl.uniform4fv(this._uLoc(this.progGrade, 'u_uvRegion'), uvRegion);
    gl.uniform2f(this._uLoc(this.progGrade, 'u_resolution'), w, h);
    gl.uniform2f(this._uLoc(this.progGrade, 'u_imageAspectVec'), imgAspect, 1.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_rotateRad'), rotRad);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_rotateZoom'), rotZoom);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_origSourceIsLinear'), srcIsLinear ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_outputGamut'), outputGamut);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_bypass'), pureBypass ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_isCubeBake'), isCubeBake ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_masterIntensity'), (state.masterIntensity ?? 100) / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_hkBrilliance'), chemOff ? 0 : ((state.hkBrilliance || 0) / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_skinProtect'), chemOff ? 0 : ((state.skinProtect || 0) / 100));
    gl.uniform1i(this._uLoc(this.progGrade, 'u_grainModel'), state.grainModel === 'silver' ? 1 : 0);

    gl.uniform2fv(this._uLoc(this.progGrade, 'u_virtualGrainDomain'), gatePhys.virtualDomain);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainNyquistGain'), gatePhys.nyquistGain);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_gateScaleVs35'), gatePhys.gateScaleVs35);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_scatterActive'), scatterOn ? 1.0 : 0.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_mtfSoftness'), opticsOff ? 0 : (state.mtfSoftness / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_dirClarity'), effDirClarity / 100);

    const filmOn = Boolean(state.filmEnabled && state.filmStrength > 0);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmEnabled'), filmOn ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_filmLutDim'), this.filmLutDim);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_filmStrength'), state.filmStrength / 100);

    let isBW = false;
    if (state.filmMode === 'analog' && this.manifest?.stocks[state.analogStockIndex]) {
      isBW = this.manifest.stocks[state.analogStockIndex].category === 'bw';
    } else if (state.filmMode === 'fuji' && FujiSimulationEngine.FUJI_SIMULATIONS[state.fujiSimId]) {
      isBW = FujiSimulationEngine.FUJI_SIMULATIONS[state.fujiSimId].isBW;
    }
    gl.uniform1i(this._uLoc(this.progGrade, 'u_filmIsBW'), isBW ? 1 : 0);

    // Lab Scanner, Print Media & Push/Pull Chemistry
    gl.uniform3f(this._uLoc(this.progGrade, 'u_labCurveParams'), labChem.gammaMult, labChem.toeFloor, labChem.shoulderCeil);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_paperDminRgb'), labChem.dMinRgb);
    gl.uniform4f(
      this._uLoc(this.progGrade, 'u_labZoneTintsAB'),
      labChem.shadowTintAB[0], labChem.shadowTintAB[1],
      labChem.hiTintAB[0], labChem.hiTintAB[1]
    );
    gl.uniform1f(this._uLoc(this.progGrade, 'u_labChromaScale'), labChem.chromaScale);

    const refOn = Boolean(state.refEnabled && this.hasRefLut);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_refEnabled'), refOn ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refLumStrength'), state.refLumStrength);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refChromaStrength'), state.refChromaStrength);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_refProtectSkin'), state.refProtectSkin ? 1.0 : 0.0);

    gl.uniform1f(this._uLoc(this.progGrade, 'u_contrast'), basicOff ? 0 : (state.contrast / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_hiTone'), state.filmMode === 'fuji' ? state.fujiHiTone : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_shTone'), state.filmMode === 'fuji' ? state.fujiShTone : 0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_colorChrome'), state.colorChrome);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_fxBlue'), state.fxBlue);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_colorDensity'), basicOff ? 1.0 : (state.colorDensity / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_vibrance'), basicOff ? 0 : (state.vibrance / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_saturation'), ((basicOff ? 0 : state.saturation) + (state.filmMode === 'fuji' ? state.fujiColor * 8 : 0)) / 100);

    const wheelsOff = Boolean(mb.wheels);
    gl.uniform4f(this._uLoc(this.progGrade, 'u_labPrinterYMCD'),
      wheelsOff ? 0 : state.labY, wheelsOff ? 0 : state.labM,
      wheelsOff ? 0 : state.labC, wheelsOff ? 0 : state.labD);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelLift'), wheelsOff ? [0, 0, 0] : state.wheelLift);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelGamma'), wheelsOff ? [0, 0, 0] : state.wheelGamma);
    gl.uniform3fv(this._uLoc(this.progGrade, 'u_wheelGain'), wheelsOff ? [0, 0, 0] : state.wheelGain);

    const hslOff = Boolean(mb.hsl);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_hslEnabled'), (!hslOff && state.hslEnabled) ? 1 : 0);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslHue'), state.hslHue);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslSat'), state.hslSat);
    gl.uniform1fv(this._uLoc(this.progGrade, 'u_hslLum'), state.hslLum);
    gl.uniform1i(this._uLoc(this.progGrade, 'u_curveEnabled'), (!mb.curve && state.curveEnabled) ? 1 : 0);

    const effGrainAmt = (!opticsOff && state.grainEnabled) ? Math.min(1.0, (state.grainAmt / 100) * labChem.grainAmpMult) : 0;
    const effGrainSize = Math.min(1.0, Math.max(0.02, (state.grainSize + labChem.grainSizeOffset) / 100));
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainAmt'), effGrainAmt);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainSize'), effGrainSize);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainRough'), state.grainRough / 100);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_grainSeed'), state.grainSeed || 1.0);
    gl.uniform1f(this._uLoc(this.progGrade, 'u_vignette'), opticsOff ? 0 : (state.vignette / 100));

    this._drawFullscreen();
  }

  render(state) {
    const t0 = performance.now();
    const gl = this.gl;
    this.setDisplayColorSpace(state.colorSpace || 'srgb');

    const [w, h] = this._getWorkSize(this.maxInteractiveDim);
    this._ensureWorkFbos(w, h);

    this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, w, h, this.fbos.graded.fbo, false);

    // Downsample graded FBO -> 160x100 scope FBO for hardware GPU point-cloud scopes & PBO telemetry
    if (this.scopes) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.scopeFbo.fbo);
      gl.viewport(0, 0, this.scopeFbo.w, this.scopeFbo.h);
      gl.useProgram(this.progPresent);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos.graded.tex);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_gradedTex'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_outputGamut'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_viewMode'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_zebraEnabled'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_falseColorEnabled'), 0);
      gl.uniform1i(this._uLoc(this.progPresent, 'u_borderStyle'), 0);
      gl.uniform1f(this._uLoc(this.progPresent, 'u_gateAspect'), 0);
      gl.uniform2f(this._uLoc(this.progPresent, 'u_canvasSize'), this.scopeFbo.w, this.scopeFbo.h);
      gl.uniform2f(this._uLoc(this.progPresent, 'u_imageSize'), this.scopeFbo.w, this.scopeFbo.h);
      gl.uniform1f(this._uLoc(this.progPresent, 'u_zoom'), 1.064);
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

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.snapshotTex);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_snapshotTex'), 3);

    const viewMap = { loupe: 0, split: 1, compare3: 2, original: 3 };
    const effectiveMode = state.peekOriginal ? 3 : (viewMap[state.viewMode] ?? 0);

    const mb = state.moduleBypass || {};
    const cropOff = Boolean(mb.crop);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_sourceIsLinear'), this.sourceIsLinear ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_outputGamut'), (state.colorSpace === 'display-p3') ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_viewMode'), effectiveMode);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_hasRefTex'), this.hasRefTex ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_useSnapshotLeft'), (this.hasSnapshot && state.compareSnapshot) ? 1 : 0);
    gl.uniform1f(this._uLoc(this.progPresent, 'u_splitPos'), state.splitPos);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_zebraEnabled'), state.zebraEnabled ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_falseColorEnabled'), state.falseColorEnabled ? 1 : 0);
    gl.uniform1i(this._uLoc(this.progPresent, 'u_borderStyle'), cropOff ? 0 : (state.borderStyle || 0));
    gl.uniform1f(this._uLoc(this.progPresent, 'u_gateAspect'), cropOff ? 0 : (state.gateAspect || 0));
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
   * 1:1 GPU-Accurate .CUBE 3D LUT Baker (supports both 33^3 and 65^3 Mastering LUTs!).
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
    this._bindGradeAndRun(state, idTex, false, w, h, outFbo.fbo, true);

    const readback = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, readback);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    gl.deleteTexture(idTex);
    this._destroyFbo(outFbo);

    const lines = [
      `TITLE "AnalogLab Studio Pro 3.0 Master (${size}^3)"`,
      `# Generated directly from WebGL2 16-Bit RGBA16F Linear Pipeline`,
      `LUT_3D_SIZE ${size}`,
      `DOMAIN_MIN 0.000000 0.000000 0.000000`,
      `DOMAIN_MAX 1.000000 1.000000 1.000000`
    ];
    for (let bz = 0; bz < size; bz++) {
      for (let gy = 0; gy < size; gy++) {
        for (let rx = 0; rx < size; rx++) {
          const px = (gy * w + (bz * size + rx)) * 4;
          lines.push(
            `${Math.min(1, Math.max(0, readback[px])).toFixed(6)} ` +
            `${Math.min(1, Math.max(0, readback[px + 1])).toFixed(6)} ` +
            `${Math.min(1, Math.max(0, readback[px + 2])).toFixed(6)}`
          );
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  /**
   * 1:1 GPU-Baked HaldCLUT Level 8 (512x512 PNG = 64^3 3D LUT) for RawTherapee / Darktable / Capture One!
   */
  bakeActiveHaldClutPixels(state, level = 8) {
    const gl = this.gl;
    const cubeSize = level * level;     // 64
    const imgDim = level * level * level; // 512
    const idData = new Float32Array(imgDim * imgDim * 4);
    const inv = 1.0 / (cubeSize - 1);

    for (let i = 0; i < imgDim * imgDim; i++) {
      const rx = i % cubeSize;
      const gy = Math.floor(i / cubeSize) % cubeSize;
      const bz = Math.floor(i / (cubeSize * cubeSize));
      const o = i * 4;
      idData[o] = rx * inv;
      idData[o + 1] = gy * inv;
      idData[o + 2] = bz * inv;
      idData[o + 3] = 1.0;
    }

    const fmt = this.extFloatLin ? gl.RGBA32F : gl.RGBA16F;
    const idTex = this._createTex2D(imgDim, imgDim, fmt, gl.RGBA, gl.FLOAT, idData, false);
    const outFbo = this._createFbo(imgDim, imgDim, false, false);
    this._bindGradeAndRun(state, idTex, false, imgDim, imgDim, outFbo.fbo, true);

    const outRgba = new Uint8Array(imgDim * imgDim * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, imgDim, imgDim, gl.RGBA, gl.UNSIGNED_BYTE, outRgba);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    gl.deleteTexture(idTex);
    this._destroyFbo(outFbo);
    return { pixels: outRgba, width: imgDim, height: imgDim };
  }

  /**
   * Renders a native-resolution 1:1 proof patch around (centerUvX, centerUvY) for cursor loupe inspection [Z].
   */
  renderNativeProofPatchDataUrl(state, centerUvX = 0.5, centerUvY = 0.5, patchPx = 220) {
    const gl = this.gl;
    const [fullW, fullH] = this._getWorkSize(Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE)));
    const prevW = this.workW, prevH = this.workH;
    const uw = Math.min(1, patchPx / Math.max(1, fullW));
    const vh = Math.min(1, patchPx / Math.max(1, fullH));
    const u0 = Math.max(0, Math.min(1 - uw, centerUvX - uw * 0.5));
    const v0 = Math.max(0, Math.min(1 - vh, (1 - centerUvY) - vh * 0.5));

    const outW = Math.max(64, Math.min(patchPx, fullW));
    const outH = Math.max(64, Math.min(patchPx, fullH));
    const outFbo = this._createFbo(outW, outH, false, false);
    this._ensureWorkFbos(outW, outH);
    this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, outW, outH, outFbo.fbo, false, [u0, v0, uw, vh], fullW, fullH);

    const raw = new Uint8Array(outW * outH * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, outW, outH, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._destroyFbo(outFbo);
    if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);

    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    const imgData = ctx.createImageData(outW, outH);
    const row = outW * 4;
    for (let y = 0; y < outH; y++) imgData.data.set(raw.subarray((outH - 1 - y) * row, (outH - y) * row), y * row);
    ctx.putImageData(imgData, 0, 0);
    return { url: c.toDataURL('image/png'), fullW, fullH };
  }

  /**
   * Tiled 8K Full-Resolution Offscreen Mastering Renderer (supports up to 8192px / 67 MP!).
   * Uses 2048px tiles with 128px halo padding so Halation, Bloom, Pro-Mist, DIR Clarity & Grain
   * stitch seamlessly with ZERO tile boundaries and safe GPU VRAM usage!
   */
  renderFullResolution(state, float16Out = false, maxTargetDim = 8192) {
    const gl = this.gl;
    const maxGpuTex = Math.min(maxTargetDim, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const [fullW, fullH] = this._getWorkSize(maxGpuTex);
    const prevW = this.workW, prevH = this.workH;
    const prevKey = this.activeStockKey;

    const TILE = 2048;
    const PAD = 128;

    // Fast single-pass path when image fits within one 2560px tile
    if (fullW <= 2560 && fullH <= 2560) {
      const outFbo = this._createFbo(fullW, fullH, float16Out, float16Out);
      this._ensureWorkFbos(fullW, fullH);
      this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, fullW, fullH, outFbo.fbo, false, [0, 0, 1, 1], fullW, fullH);

      gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
      let pixels;
      if (float16Out && outFbo.isFloat) {
        const raw = new Float32Array(fullW * fullH * 4);
        gl.readPixels(0, 0, fullW, fullH, gl.RGBA, gl.FLOAT, raw);
        pixels = new Float32Array(fullW * fullH * 4);
        const row = fullW * 4;
        for (let y = 0; y < fullH; y++) pixels.set(raw.subarray((fullH - 1 - y) * row, (fullH - y) * row), y * row);
      } else {
        const raw = new Uint8Array(fullW * fullH * 4);
        gl.readPixels(0, 0, fullW, fullH, gl.RGBA, gl.UNSIGNED_BYTE, raw);
        pixels = new Uint8Array(fullW * fullH * 4);
        const row = fullW * 4;
        for (let y = 0; y < fullH; y++) pixels.set(raw.subarray((fullH - 1 - y) * row, (fullH - y) * row), y * row);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this._destroyFbo(outFbo);
      this.activeStockKey = prevKey;
      if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);
      return { pixels, width: fullW, height: fullH };
    }

    // Multi-tile 4K/8K stitching path with 128px optical halo overlap!
    const useFloat = Boolean(float16Out && this.useFloatFbo);
    const finalPixels = useFloat ? new Float32Array(fullW * fullH * 4) : new Uint8Array(fullW * fullH * 4);

    for (let ty0 = 0; ty0 < fullH; ty0 += TILE) {
      const coreH = Math.min(TILE, fullH - ty0);
      const padBottom = Math.min(PAD, ty0);
      const padTop = Math.min(PAD, fullH - (ty0 + coreH));
      const subY0 = ty0 - padBottom;
      const subH = coreH + padBottom + padTop;

      for (let tx0 = 0; tx0 < fullW; tx0 += TILE) {
        const coreW = Math.min(TILE, fullW - tx0);
        const padLeft = Math.min(PAD, tx0);
        const padRight = Math.min(PAD, fullW - (tx0 + coreW));
        const subX0 = tx0 - padLeft;
        const subW = coreW + padLeft + padRight;

        const uvRegion = [subX0 / fullW, subY0 / fullH, subW / fullW, subH / fullH];
        const tileFbo = this._createFbo(subW, subH, useFloat, useFloat);
        this._ensureWorkFbos(subW, subH);
        this._bindGradeAndRun(state, this.sourceTex, this.sourceIsLinear, subW, subH, tileFbo.fbo, false, uvRegion, fullW, fullH);

        gl.bindFramebuffer(gl.FRAMEBUFFER, tileFbo.fbo);
        const rawTile = useFloat ? new Float32Array(subW * subH * 4) : new Uint8Array(subW * subH * 4);
        gl.readPixels(0, 0, subW, subH, gl.RGBA, useFloat ? gl.FLOAT : gl.UNSIGNED_BYTE, rawTile);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this._destroyFbo(tileFbo);

        // Copy inner core region (flipping WebGL bottom-up rows into PNG top-down rows)
        for (let cy = 0; cy < coreH; cy++) {
          const glY = ty0 + cy;
          const topDownY = fullH - 1 - glY;
          const tileRow = padBottom + cy;
          const srcStart = (tileRow * subW + padLeft) * 4;
          const dstStart = (topDownY * fullW + tx0) * 4;
          finalPixels.set(rawTile.subarray(srcStart, srcStart + coreW * 4), dstStart);
        }
      }
    }

    if (prevW > 0 && prevH > 0) this._ensureWorkFbos(prevW, prevH);
    return { pixels: finalPixels, width: fullW, height: fullH };
  }

  /**
   * Renders fast live GPU mini-thumbnails (44x30) for the active photograph across all stocks/sims!
   */
  renderLiveMiniThumbnailDataUrl(previewState, w = 48, h = 32) {
    const gl = this.gl;
    const outFbo = this._createFbo(w, h, false, false);
    this._bindGradeAndRun(previewState, this.sourceTex, this.sourceIsLinear, w, h, outFbo.fbo, true);

    const raw = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._destroyFbo(outFbo);

    if (!this._thumbCanvas || this._thumbCanvas.width !== w || this._thumbCanvas.height !== h) {
      this._thumbCanvas = document.createElement('canvas');
      this._thumbCanvas.width = w;
      this._thumbCanvas.height = h;
      this._thumbCtx = this._thumbCanvas.getContext('2d');
    }
    const imgData = this._thumbCtx.createImageData(w, h);
    const row = w * 4;
    for (let y = 0; y < h; y++) {
      imgData.data.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    }
    this._thumbCtx.putImageData(imgData, 0, 0);
    return this._thumbCanvas.toDataURL('image/jpeg', 0.80);
  }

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

    this._bindGradeAndRun(state, patchTex, false, n, 1, outFbo.fbo, true);

    const outFloat = new Float32Array(n * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, outFloat);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    gl.deleteTexture(patchTex);
    this._destroyFbo(outFbo);

    const result = [];
    for (let i = 0; i < n; i++) {
      result.push([
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4])) * 25500) / 100,
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4 + 1])) * 25500) / 100,
        Math.round(Math.min(1, Math.max(0, outFloat[i * 4 + 2])) * 25500) / 100
      ]);
    }
    return result;
  }

  updateNeutralRampForHD(state) {
    const patches = [];
    for (let i = 0; i < 32; i++) {
      const v = Math.round((i / 31) * 255);
      patches.push([v, v, v]);
    }
    this.latestNeutralRamp = this.evaluateSrgbPatchesOnGpu(patches, state);
  }
}
