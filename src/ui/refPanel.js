/**
 * AnalogLab Studio UI — Next-Gen Reference Match v3 Controller (Phase 3)
 * - Post-Film-LUT Chaining: Evaluates active 16-bit Film/Fuji 3D LUT on source cloud BEFORE
 *   OKLab Monge-Kantorovich + 24-Dir SWD Optimal Transport so Film + Ref compose harmoniously!
 * - Auto-Stock Recommender: Suggests Top-3 closest Film Stocks via 3-Zone CIEDE2000
 * - Live Post-GPU PBO 6-Zone CIEDE2000 Telemetry
 * - Parametric Slider Solver ("Extract to Sliders") & Adobe Lightroom .XMP Exporter
 */

import AnalogRefMatcher from '../color-science/refMatcher.js';
import {
  applyLut3DToRgbaBuffer,
  recommendClosestStocksForReference,
  solveEditableSlidersFromRefLut,
  exportStateToLightroomXmp
} from '../color-science/stockRecommender.js';
import { loadImageFile } from '../io/imageLoader.js';
import { triggerDownloadBlob } from '../io/exporter.js';
import { escapeHtml } from './domSafe.js';

export class RefPanelController {
  constructor(engine, store, getActiveFrame, getManifest, onToast) {
    this.engine = engine;
    this.store = store;
    this.getActiveFrame = getActiveFrame;
    this.getManifest = getManifest;
    this.onToast = onToast;

    this.refSourceData = null; // { name, rgba, width, height, element, thumbUrl }
    this.activeRefLutObj = null;
    this._lastChainedFilmSig = '';
    this._rechainTimer = null;
    this._lastPboDeTime = 0;

    this._bindControls();
    this._attachPostGpuTelemetry();
  }

  _bindControls() {
    const $ = (id) => document.getElementById(id);
    const refDz = $('refDropzone');
    if (refDz) {
      refDz.addEventListener('click', () => $('refFileInput')?.click());
      refDz.addEventListener('dragover', (e) => { e.preventDefault(); refDz.classList.add('dragover'); });
      refDz.addEventListener('dragleave', () => refDz.classList.remove('dragover'));
      refDz.addEventListener('drop', (e) => {
        e.preventDefault();
        refDz.classList.remove('dragover');
        if (e.dataTransfer?.files?.[0]) this.loadReferenceFile(e.dataTransfer.files[0]);
      });
    }

    $('refFileInput')?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) this.loadReferenceFile(e.target.files[0]);
      e.target.value = '';
    });

    $('btnOpen3PaneRef')?.addEventListener('click', () => this.store.patch({ viewMode: 'compare3' }));
    $('btnClearRef')?.addEventListener('click', () => this.clearReference());

    const bindRefSlider = (elId, key, defPct) => {
      const el = $(elId);
      if (!el) return;
      el.addEventListener('input', () => {
        this.store.patch({ [key]: Number(el.value) / 100 });
        this.refreshPreviewDeltaE();
      });
      el.addEventListener('change', () => this.store.pushHistory(`Adjust ${key}`));
      el.addEventListener('dblclick', () => {
        this.store.patch({ [key]: defPct / 100 }, `Reset ${key}`);
        this.refreshPreviewDeltaE();
      });
    };
    bindRefSlider('rng_refLumStrength', 'refLumStrength', 55);
    bindRefSlider('rng_refChromaStrength', 'refChromaStrength', 90);

    $('chkRefEnabled')?.addEventListener('change', (e) => {
      this.store.patch({ refEnabled: e.target.checked }, 'Toggle Ref Match');
      this.refreshPreviewDeltaE();
    });
    $('chkRefProtectSkin')?.addEventListener('change', (e) => {
      this.store.patch({ refProtectSkin: e.target.checked }, 'Toggle Skin Hue Guard');
      this.refreshPreviewDeltaE();
    });

    $('btnSolveRefSliders')?.addEventListener('click', () => this.extractGradeToSliders());
    $('btnExportRefXmp')?.addEventListener('click', () => this.exportCurrentGradeXmp());
  }

  _attachPostGpuTelemetry() {
    if (!this.engine.scopes) return;
    this.engine.scopes.onPixelsUpdated = (glPixels, sw, sh) => {
      if (!this.refSourceData) return;
      const now = performance.now();
      if (now - this._lastPboDeTime < 220) return;
      this._lastPboDeTime = now;

      // Flip WebGL bottom-up PBO scope pixels into top-down image orientation for true post-GPU 6-Zone CIEDE2000!
      const topDown = new Uint8Array(sw * sh * 4);
      const row = sw * 4;
      for (let y = 0; y < sh; y++) {
        topDown.set(glPixels.subarray((sh - 1 - y) * row, (sh - y) * row), y * row);
      }
      const de = AnalogRefMatcher.computeZoneDeltaE00(
        topDown, this.refSourceData.rgba, sw, sh, this.refSourceData.width, this.refSourceData.height
      );
      this._renderDeltaECells(de);
    };
  }

  _filmChainSignature(state) {
    if (!state.filmEnabled || state.filmMode === 'none' || state.filmStrength <= 0) return 'none';
    return `${state.filmMode}_${state.analogStockIndex}_${state.fujiSimId}_${state.customCubeName}_${Math.round(state.filmStrength)}`;
  }

  onStateChanged(state) {
    if (!this.refSourceData) return;
    const sig = this._filmChainSignature(state);
    if (sig !== this._lastChainedFilmSig) {
      clearTimeout(this._rechainTimer);
      this._rechainTimer = setTimeout(() => {
        this.recomputeRefLutAsync();
      }, 110);
    }
  }

  async loadReferenceFile(file) {
    try {
      const loaded = await loadImageFile(file);
      const el = loaded.element || (() => {
        const img = new Image();
        img.src = loaded.thumbUrl;
        return img;
      })();
      this.refSourceData = {
        name: loaded.name,
        rgba: loaded.sampleRgba,
        width: loaded.sampleW,
        height: loaded.sampleH,
        element: el,
        thumbUrl: loaded.thumbUrl
      };
      this.engine.uploadReferenceImage(el, loaded.sampleRgba, loaded.sampleW, loaded.sampleH);

      const thumb = document.getElementById('refThumbPreview');
      const lbl = document.getElementById('refDropLabel');
      if (thumb) { thumb.src = loaded.thumbUrl; thumb.style.display = 'block'; }
      if (lbl) lbl.textContent = `Reference: ${loaded.name}`;

      await this.recomputeRefLutAsync();
      // Strictly NON-CLOBBERING: Never overwrite active film stock or WB!
      this.store.patch({ refEnabled: true, refName: loaded.name }, `Ref Match: ${loaded.name}`);
      this.onToast?.(`OKLab Reference Transfer compiled (${loaded.name})`);
    } catch (err) {
      this.onToast?.(`Reference Load Error: ${err.message}`);
    }
  }

  clearReference() {
    this.refSourceData = null;
    this.activeRefLutObj = null;
    this._lastChainedFilmSig = '';
    this.engine.clearReference();

    const $ = (id) => document.getElementById(id);
    if ($('refThumbPreview')) $('refThumbPreview').style.display = 'none';
    if ($('refDropLabel')) $('refDropLabel').textContent = 'Drop or click to load Reference Photo';
    if ($('refPaletteStrip')) $('refPaletteStrip').innerHTML = '';
    if ($('refRecommendList')) $('refRecommendList').innerHTML = '';
    if ($('val_refDeOverall')) $('val_refDeOverall').textContent = '--';
    for (const k of ['shadows', 'midtones', 'highlights', 'skin', 'foliage', 'sky']) {
      if ($(`de_${k}`)) { $(`de_${k}`).textContent = '--'; $(`de_${k}`).className = 'de-val'; }
    }

    this.store.patch({
      refEnabled: false,
      refName: null,
      refPalette: [],
      refDeltaE: null,
      refRecommendations: []
    }, 'Clear Reference');
    this.onToast?.('Reference image cleared');
  }

  async recomputeRefLutAsync() {
    const curFrame = this.getActiveFrame();
    if (!curFrame || !this.refSourceData) return;

    const st = this.store.state;
    this._lastChainedFilmSig = this._filmChainSignature(st);

    // 1. Compute Top-3 Auto-Stock Recommendations against ungraded source cloud
    const manifest = this.getManifest();
    if (manifest?.stocks) {
      const rawSrcCloud = AnalogRefMatcher.extractOklabCloud(curFrame.sampleRgba, curFrame.sampleW, curFrame.sampleH, 2048);
      const rawRefCloud = AnalogRefMatcher.extractOklabCloud(this.refSourceData.rgba, this.refSourceData.width, this.refSourceData.height, 2048);
      const recs = recommendClosestStocksForReference(rawSrcCloud, rawRefCloud, manifest.stocks, 3);
      this.store.state.refRecommendations = recs;
      this._renderRecommendations(recs, manifest.stocks);
    }

    // 2. Post-LUT Chaining: Pre-transform source buffer through active Film/Fuji 3D LUT when enabled!
    let effectiveSrcRgba = curFrame.sampleRgba;
    const activeLut = this.engine.getActiveFilmLutVolume(st);
    if (activeLut) {
      effectiveSrcRgba = applyLut3DToRgbaBuffer(
        curFrame.sampleRgba, curFrame.sampleW, curFrame.sampleH,
        activeLut.data, activeLut.dim, st.filmStrength / 100
      );
    }

    const res = await AnalogRefMatcher.computeRefMatchLutAsync(
      effectiveSrcRgba, curFrame.sampleW, curFrame.sampleH,
      this.refSourceData.rgba, this.refSourceData.width, this.refSourceData.height,
      33
    );
    this.engine.uploadReferenceLut(res.oklabLutData, res.lutSize);
    this.activeRefLutObj = res;
    this._lastEffectiveSrc = effectiveSrcRgba;

    // 3. Extract K=6 dominant palette swatches
    const swatches = [];
    for (let k = 0; k < 6; k++) {
      const L = res.paletteCentroids[k * 3];
      const a = res.paletteCentroids[k * 3 + 1];
      const b = res.paletteCentroids[k * 3 + 2];
      const lin = AnalogRefMatcher.gamutCompressOklabToLinearSrgb(L, a, b);
      swatches.push({
        r: Math.round(AnalogRefMatcher.linearToSrgb(lin[0]) * 255),
        g: Math.round(AnalogRefMatcher.linearToSrgb(lin[1]) * 255),
        b: Math.round(AnalogRefMatcher.linearToSrgb(lin[2]) * 255),
        w: res.paletteWeights[k] || 0
      });
    }
    swatches.sort((x, y) => y.w - x.w);
    this.store.patch({ refPalette: swatches });
    this._renderPalette(swatches);
    this.refreshPreviewDeltaE();
  }

  _renderPalette(swatches) {
    const strip = document.getElementById('refPaletteStrip');
    if (!strip) return;
    strip.innerHTML = '';
    for (const s of swatches) {
      const d = document.createElement('div');
      d.className = 'palette-swatch';
      d.style.background = `rgb(${s.r},${s.g},${s.b})`;
      d.title = `RGB(${s.r}, ${s.g}, ${s.b}) · ${(s.w * 100).toFixed(0)}%`;
      strip.appendChild(d);
    }
  }

  _renderRecommendations(recs, stocks) {
    const box = document.getElementById('refRecommendList');
    if (!box) return;
    box.innerHTML = '';
    for (const r of recs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stock-row';
      btn.innerHTML = `
        <div class="stock-row-left">
          <span class="stock-name">${escapeHtml(r.name)}</span>
          <span class="stock-meta">${escapeHtml(r.matchPct)}% Base Affinity · dE00 ${escapeHtml(r.deltaE00)}</span>
        </div>
        <span class="stock-badge featured">${escapeHtml(r.badge)}</span>
      `;
      btn.addEventListener('click', () => {
        const stockObj = stocks[r.stockIndex];
        if (stockObj) {
          this.store.selectAnalogStock(stockObj);
          this.onToast?.(`Paired ${stockObj.name} + Post-LUT Reference Transfer`);
        }
      });
      box.appendChild(btn);
    }
  }

  refreshPreviewDeltaE() {
    if (!this.refSourceData || !this.activeRefLutObj) return;
    const curFrame = this.getActiveFrame();
    if (!curFrame) return;

    const st = this.store.state;
    const src = this._lastEffectiveSrc || curFrame.sampleRgba;
    const w = curFrame.sampleW, h = curFrame.sampleH;
    const simOut = new Uint8Array(src.length);
    const lumS = st.refEnabled ? st.refLumStrength : 0;
    const chrS = st.refEnabled ? st.refChromaStrength : 0;
    const prot = st.refProtectSkin ? 1.0 : 0.0;

    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (lumS > 0 || chrS > 0) {
        const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
          this.activeRefLutObj, src[o] / 255, src[o + 1] / 255, src[o + 2] / 255, lumS, chrS, prot
        );
        simOut[o] = Math.round(out[0] * 255);
        simOut[o + 1] = Math.round(out[1] * 255);
        simOut[o + 2] = Math.round(out[2] * 255);
        simOut[o + 3] = 255;
      } else {
        simOut[o] = src[o]; simOut[o + 1] = src[o + 1]; simOut[o + 2] = src[o + 2]; simOut[o + 3] = 255;
      }
    }

    const de = AnalogRefMatcher.computeZoneDeltaE00(
      simOut, this.refSourceData.rgba, w, h, this.refSourceData.width, this.refSourceData.height
    );
    this._renderDeltaECells(de);
  }

  _renderDeltaECells(de) {
    const $ = (id) => document.getElementById(id);
    const fmtCell = (elId, val) => {
      const el = $(elId);
      if (!el) return;
      if (val == null || !Number.isFinite(val)) { el.textContent = '--'; el.className = 'de-val'; return; }
      el.textContent = val.toFixed(2);
      el.className = 'de-val ' + (val <= 3.0 ? 'good' : (val <= 7.0 ? 'mid' : 'high'));
    };
    if ($('val_refDeOverall') && Number.isFinite(de.overall)) {
      $('val_refDeOverall').textContent = de.overall.toFixed(2);
    }
    fmtCell('de_shadows', de.shadows);
    fmtCell('de_midtones', de.midtones);
    fmtCell('de_highlights', de.highlights);
    fmtCell('de_skin', de.skin);
    fmtCell('de_foliage', de.foliage);
    fmtCell('de_sky', de.sky);
  }

  extractGradeToSliders() {
    if (!this.activeRefLutObj) {
      this.onToast?.('Load a Reference Photograph first to extract sliders.');
      return;
    }
    const st = this.store.state;
    const solved = solveEditableSlidersFromRefLut(
      this.activeRefLutObj, st.refLumStrength, st.refChromaStrength, st.refProtectSkin
    );
    this.store.patch({ ...solved, refEnabled: false }, 'Extract Ref Grade to Sliders');
    this.onToast?.('Extracted Reference look into editable WB, Tone, Wheels & OKLCh sliders!');
  }

  exportCurrentGradeXmp() {
    let exportState = { ...this.store.state };
    if (exportState.refEnabled && this.activeRefLutObj) {
      const solved = solveEditableSlidersFromRefLut(
        this.activeRefLutObj, exportState.refLumStrength, exportState.refChromaStrength, exportState.refProtectSkin
      );
      exportState = { ...exportState, ...solved };
    }
    const base = (exportState.refName || this.getActiveFrame()?.name || 'AnalogLab_Grade').replace(/\.[^.]+$/, '');
    const xml = exportStateToLightroomXmp(exportState, `AnalogLab · ${base}`);
    triggerDownloadBlob(new Blob([xml], { type: 'application/rdf+xml' }), `${base}_analoglab.xmp`);
    this.onToast?.(`Exported Lightroom / Camera Raw preset (${base}_analoglab.xmp)`);
  }
}
