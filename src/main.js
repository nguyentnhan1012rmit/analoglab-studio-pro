/**
 * AnalogLab Studio Pro 2.0 — Main Application Controller
 * Wires WebGL2 Linear Engine, 37 Calibrated 3D LUTs, Fujifilm X-Processor 6 (Forte Chrome),
 * OKLab Optimal Transport Reference Match Worker, Multi-Photo Filmstrip, Mastering Exporters,
 * and Automated Quantitative QA Hook (window.__ANALOGLAB_QA__).
 */

import AnalogRefMatcher from './color-science/refMatcher.js';
import FujiSimulationEngine from './color-science/fujiSimulation.js';
import { COLORCHECKER_24_SRGB, PORTRAIT_SKIN_PATCHES_SRGB, linearSrgbToOklab, srgbToLinear } from './color-science/colorMath.js';
import { WebGLFilmEngine } from './engine/webglEngine.js';
import { StudioStore, bakeAllToneCurvesRgba } from './state/store.js';
import { createStartupReferenceCanvas } from './io/referenceChart.js';
import { loadImageFile, extractSampleRgba } from './io/imageLoader.js';
import { encodePng16Bit, encodeCanvasBlob, buildContactSheetCanvas, buildZipArchive, triggerDownloadBlob } from './io/exporter.js';
import { parseCubeFile, parseLightroomXmp } from './io/presetIo.js';
import { ToneCurveEditor } from './ui/curveEditor.js';
import { CommandPalette } from './ui/cmdPalette.js';

const $ = (id) => document.getElementById(id);

class AnalogLabApp {
  constructor() {
    this.store = new StudioStore();
    this.engine = new WebGLFilmEngine($('glCanvas'), $('scopeCanvas'));
    this.manifest = null;
    this.rollFrames = []; // [{ id, name, is16Bit, element, floatRgba, width, height, thumbUrl, sampleRgba, sampleW, sampleH, state }]
    this.activeFrameIdx = 0;
    this.refSourceData = null; // { rgba, width, height, element, name }
    this.activeStockCat = 'all';
    this.activeHslBand = 0;
    this.renderPending = false;
    this.toastTimer = null;
    this.isDraggingSplit = false;
    this.isPanning = false;
    this.panLast = [0, 0];

    this.curveEditor = new ToneCurveEditor($('curveCanvas'), this.store, () => {
      this._syncCurveToGpu();
      this.scheduleRender();
    });

    this.cmdPalette = new CommandPalette(
      $('cmdBackdrop'),
      $('cmdInput'),
      $('cmdResults'),
      () => this._buildCommandList()
    );
  }

  async init() {
    this._setupStartupScene();
    this._bindUI();
    this._renderFujiLists();
    this._renderUserPresets();

    // Load manifest.json + master_atlas_33.png in parallel
    try {
      const [manifestRes, atlasImg] = await Promise.all([
        fetch('./manifest.json').then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status} loading manifest.json`);
          return r.json();
        }),
        new Promise((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Failed to load luts/master_atlas_33.png'));
          img.src = './luts/master_atlas_33.png';
        })
      ]);
      this.manifest = manifestRes;
      this.engine.loadFilmAtlas(manifestRes, atlasImg);
      this._renderAnalogStockList();
      this._updatePipelineBadge();
    } catch (err) {
      console.error('LUT Atlas Load Error:', err);
      this.showToast(`Warning: Could not load 3D LUT atlas (${err.message})`);
    }

    // Subscribe UI & renderer to reactive state store
    this.store.subscribe((snap) => {
      this._syncControlsFromState(snap);
      if (this.rollFrames[this.activeFrameIdx]) {
        this.rollFrames[this.activeFrameIdx].state = JSON.parse(JSON.stringify(this.store.state));
      }
      this.scheduleRender();
    });

    this._syncControlsFromState(this.store.getState());
    this.scheduleRender();
    this._registerServiceWorker();
    this._exposeQaBridge();

    // Auto-launch quantitative GPU QA modal when ?qa=1 is passed
    if (new URLSearchParams(location.search).get('qa') === '1') {
      this.openGpuQaAuditModal();
    }
  }

  async openGpuQaAuditModal() {
    $('qaBackdrop').classList.add('open');
    $('qaModalTitle').textContent = 'WebGL2 GPU Colorimetric QA Audit (Running...)';
    $('qaAuditOutput').textContent = 'Executing real-GPU WebGL2 ColorChecker24, Portrait Skin, .CUBE parity & Ref Match audit...';
    try {
      const report = await window.__ANALOGLAB_QA__.runFullGpuAudit();
      $('qaModalTitle').textContent = report.passed
        ? 'WebGL2 GPU Colorimetric QA Audit — ALL GATES PASSED'
        : 'WebGL2 GPU Colorimetric QA Audit — CHECK FAILED';
      $('qaAuditOutput').textContent = JSON.stringify(report, null, 2);
    } catch (err) {
      $('qaModalTitle').textContent = 'WebGL2 GPU Colorimetric QA Audit — ERROR';
      $('qaAuditOutput').textContent = String(err && err.stack ? err.stack : err);
    }
  }

  _setupStartupScene() {
    const chartCanvas = createStartupReferenceCanvas(1440, 960);
    const sampled = extractSampleRgba(chartCanvas, 256);
    const frame = {
      id: 'startup_chart',
      name: 'Reference Calibration Scene',
      is16Bit: false,
      element: chartCanvas,
      width: chartCanvas.width,
      height: chartCanvas.height,
      thumbUrl: sampled.thumbUrl,
      sampleRgba: sampled.rgba,
      sampleW: sampled.width,
      sampleH: sampled.height,
      state: JSON.parse(JSON.stringify(this.store.state))
    };
    this.rollFrames = [frame];
    this.activeFrameIdx = 0;
    this.engine.uploadSourceImage(chartCanvas);
    this._renderFilmstrip();
  }

  _updatePipelineBadge() {
    const stockCount = this.manifest ? this.manifest.stocks.length : 0;
    const bitStr = this.engine.useFloatFbo ? '16F' : '8B';
    $('pipelineBadge').textContent = `${bitStr} · LINEAR · sampler3D (${stockCount} LUTs)`;
  }

  showToast(msg) {
    const el = $('toastEl');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  scheduleRender() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      const snap = this.store.getState();
      this.engine.render(snap);
      if (this.engine.scopes && this.engine.scopes.mode === 'hd') {
        this.engine.updateNeutralRampForHD(snap);
        this.engine.scopes.draw2DScopes();
      }
      if (this.engine.scopes && this.engine.scopes.hasLatestPixels) {
        this.curveEditor.setHistogramBackdrop(this.engine.scopes.histL);
      }
    });
  }

  _syncCurveToGpu() {
    const rgba = bakeAllToneCurvesRgba(this.store.state.curvePoints);
    this.engine.updateToneCurveLut(rgba);
  }

  // ---------------------------------------------------------------------------
  // UI Event Wiring
  // ---------------------------------------------------------------------------
  _bindUI() {
    // Left dock tabs
    document.querySelectorAll('.dock-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.dock-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        const pane = $(`pane-${btn.dataset.ltab}`);
        if (pane) pane.classList.add('active');
      });
    });

    // Collapsible accordion modules
    document.querySelectorAll('[data-collapse]').forEach((head) => {
      head.addEventListener('click', () => head.parentElement.classList.toggle('collapsed'));
    });

    // Topbar view mode switcher
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => this.store.patch({ viewMode: btn.dataset.view }));
    });

    $('btnCmdK').addEventListener('click', () => this.cmdPalette.open());
    $('btnCloseQa').addEventListener('click', () => $('qaBackdrop').classList.remove('open'));
    $('qaBackdrop').addEventListener('click', (e) => {
      if (e.target === $('qaBackdrop')) $('qaBackdrop').classList.remove('open');
    });
    $('btnMobileStocks').addEventListener('click', () => {
      $('rightDock').classList.remove('mobile-open');
      $('leftDock').classList.toggle('mobile-open');
    });
    $('btnMobileGrade').addEventListener('click', () => {
      $('leftDock').classList.remove('mobile-open');
      $('rightDock').classList.toggle('mobile-open');
    });
    $('btnUndo').addEventListener('click', () => this.store.undo());
    $('btnRedo').addEventListener('click', () => this.store.redo());
    $('btnReset').addEventListener('click', () => {
      this.store.reset(true);
      this._syncCurveToGpu();
      this.curveEditor.draw();
      this.showToast('Reset to Pure Original Identity (0.0 delta)');
    });

    // File imports
    const openPhotoPicker = () => $('photoFileInput').click();
    $('btnImportPhoto').addEventListener('click', openPhotoPicker);
    $('btnAddRollFrames').addEventListener('click', openPhotoPicker);
    $('photoFileInput').addEventListener('change', (e) => {
      if (e.target.files?.length) this._handlePhotoFiles(Array.from(e.target.files));
      e.target.value = '';
    });

    // Viewport drag-and-drop photo ingest
    const vp = $('viewportWrap');
    vp.addEventListener('dragover', (e) => { e.preventDefault(); });
    vp.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) this._handlePhotoFiles(Array.from(e.dataTransfer.files));
    });

    // Reference Match photo dropzone & controls
    const refDz = $('refDropzone');
    refDz.addEventListener('click', () => $('refFileInput').click());
    refDz.addEventListener('dragover', (e) => { e.preventDefault(); refDz.classList.add('dragover'); });
    refDz.addEventListener('dragleave', () => refDz.classList.remove('dragover'));
    refDz.addEventListener('drop', (e) => {
      e.preventDefault();
      refDz.classList.remove('dragover');
      if (e.dataTransfer?.files?.[0]) this._handleReferenceFile(e.dataTransfer.files[0]);
    });
    $('refFileInput').addEventListener('change', (e) => {
      if (e.target.files?.[0]) this._handleReferenceFile(e.target.files[0]);
      e.target.value = '';
    });

    $('btnOpen3PaneRef').addEventListener('click', () => this.store.patch({ viewMode: 'compare3' }));
    $('btnClearRef').addEventListener('click', () => {
      this.refSourceData = null;
      this.engine.clearReference();
      $('refThumbPreview').style.display = 'none';
      $('refDropLabel').textContent = 'Drop or click to load Reference Photo';
      $('refPaletteStrip').innerHTML = '';
      this.store.patch({ refEnabled: false, refName: null, refPalette: [], refDeltaE: null }, 'Clear Reference');
      this.showToast('Reference image cleared');
    });

    // Presets, .XMP & .CUBE import
    $('btnImportXmp').addEventListener('click', () => $('xmpFileInput').click());
    $('xmpFileInput').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const { name, patch } = parseLightroomXmp(await f.text());
        this.store.patch(patch, `XMP: ${name}`);
        this.showToast(`Imported Lightroom XMP: ${name}`);
      } catch (err) {
        this.showToast(`XMP Error: ${err.message}`);
      }
      e.target.value = '';
    });

    $('btnImportCube').addEventListener('click', () => $('cubeFileInput').click());
    $('cubeFileInput').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const { title, size, floatRgba } = parseCubeFile(await f.text());
        this.engine.activateCustomCubeLut(size, floatRgba, title);
        this.store.patch({
          filmMode: 'custom',
          filmEnabled: true,
          customCubeName: title,
          filmStrength: 100
        }, `LUT: ${title}`);
        this.showToast(`Loaded ${size}^3 .CUBE LUT: ${title}`);
      } catch (err) {
        this.showToast(`CUBE Error: ${err.message}`);
      }
      e.target.value = '';
    });

    $('btnSavePreset').addEventListener('click', () => {
      const name = prompt('Enter a name for this Studio Recipe:');
      if (name) {
        this.store.saveUserPreset(name);
        this._renderUserPresets();
        this.showToast(`Saved recipe "${name}"`);
      }
    });

    $('btnExportJsonRecipe').addEventListener('click', () => {
      const payload = JSON.stringify({ engine: 'AnalogLab Studio Pro 2.0', state: this.store.state }, null, 2);
      triggerDownloadBlob(new Blob([payload], { type: 'application/json' }), 'analoglab-recipe.json');
      this.showToast('Exported JSON recipe');
    });

    // Analog stock search & category pills
    $('stockSearchInput').addEventListener('input', () => this._renderAnalogStockList());
    $('stockCatPills').querySelectorAll('.cat-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $('stockCatPills').querySelectorAll('.cat-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeStockCat = pill.dataset.cat;
        this._renderAnalogStockList();
      });
    });

    $('chkAutoPairPhysics').addEventListener('change', (e) => {
      this.store.patch({ autoPairStockPhysics: e.target.checked });
    });

    // Scope mode selector & Ref overlay toggle
    $('scopeModeSeg').querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('scopeModeSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (this.engine.scopes) {
          this.engine.scopes.setMode(btn.dataset.scope);
          if (btn.dataset.scope === 'hd') {
            this.engine.updateNeutralRampForHD(this.store.getState());
            this.engine.scopes.draw2DScopes();
          }
        }
      });
    });

    $('chkScopeRefOverlay').addEventListener('change', (e) => {
      if (this.engine.scopes) {
        this.engine.scopes.showRefOverlay = e.target.checked;
        this.engine.scopes.draw2DScopes();
      }
    });

    // Segmented Fujifilm X-Processor 6 controls
    const bindSeg = (containerId, key) => {
      $(containerId).querySelectorAll('.seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.store.patch({ [key]: Number(btn.dataset.val) }, `${key} ${btn.dataset.val}`);
        });
      });
    };
    bindSeg('segColorChrome', 'colorChrome');
    bindSeg('segFxBlue', 'fxBlue');
    bindSeg('segFujiDr', 'fujiDr');

    // Range sliders wiring (with double-click to reset to default!)
    const sliderDefs = [
      ['rng_filmStrength', 'filmStrength', 100, (v) => `${v}%`],
      ['rng_fujiWbShiftR', 'fujiWbShiftR', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_fujiWbShiftB', 'fujiWbShiftB', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_fujiHiTone', 'fujiHiTone', 0, (v) => Number(v).toFixed(1)],
      ['rng_fujiShTone', 'fujiShTone', 0, (v) => Number(v).toFixed(1)],
      ['rng_fujiColor', 'fujiColor', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_temp', 'temp', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_tint', 'tint', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_exposure', 'exposure', 0, (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}`],
      ['rng_contrast', 'contrast', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_highlights', 'highlights', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_shadows', 'shadows', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_whites', 'whites', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_blacks', 'blacks', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_hiReconstruct', 'hiReconstruct', 0, (v) => `${v}%`],
      ['rng_colorDensity', 'colorDensity', 100, (v) => `${v}%`],
      ['rng_vibrance', 'vibrance', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_saturation', 'saturation', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_halAmp', 'halAmp', 0, (v) => `${v}%`],
      ['rng_halThreshold', 'halThreshold', 0.76, (v) => Number(v).toFixed(2)],
      ['rng_halRadius', 'halRadius', 1.0, (v) => Number(v).toFixed(2)],
      ['rng_halHue', 'halHue', 22, (v) => `${v}`],
      ['rng_bloomAmp', 'bloomAmp', 0, (v) => `${v}%`],
      ['rng_mtfSoftness', 'mtfSoftness', 0, (v) => `${v}%`],
      ['rng_vignette', 'vignette', 0, (v) => `${v}%`],
      ['rng_grainAmt', 'grainAmt', 0, (v) => `${v}%`],
      ['rng_grainSize', 'grainSize', 26, (v) => `${v}`],
      ['rng_grainRough', 'grainRough', 35, (v) => `${v}`]
    ];
    this._sliderDefs = sliderDefs;
    for (const [elId, key, defVal] of sliderDefs) {
      const el = $(elId);
      el.addEventListener('input', () => {
        const val = Number(el.value);
        const patch = { [key]: val };
        if (key === 'halAmp' && val > 0 && !this.store.state.halEnabled) patch.halEnabled = true;
        if (key === 'bloomAmp' && val > 0 && !this.store.state.bloomEnabled) patch.bloomEnabled = true;
        if (key === 'grainAmt' && val > 0 && !this.store.state.grainEnabled) patch.grainEnabled = true;
        this.store.patch(patch);
      });
      el.addEventListener('change', () => this.store.pushHistory(`Adjust ${key}`));
      el.addEventListener('dblclick', () => this.store.patch({ [key]: defVal }, `Reset ${key}`));
    }

    // Ref Match sliders (stored 0..1 in state, shown 0..100%)
    const bindRefSlider = (elId, key, defPct) => {
      const el = $(elId);
      el.addEventListener('input', () => {
        this.store.patch({ [key]: Number(el.value) / 100 });
        this._refreshRefDeltaETelemetry();
      });
      el.addEventListener('change', () => this.store.pushHistory(`Adjust ${key}`));
      el.addEventListener('dblclick', () => {
        this.store.patch({ [key]: defPct / 100 }, `Reset ${key}`);
        this._refreshRefDeltaETelemetry();
      });
    };
    bindRefSlider('rng_refLumStrength', 'refLumStrength', 55);
    bindRefSlider('rng_refChromaStrength', 'refChromaStrength', 90);

    $('chkRefEnabled').addEventListener('change', (e) => {
      this.store.patch({ refEnabled: e.target.checked }, 'Toggle Ref Match');
      this._refreshRefDeltaETelemetry();
    });
    $('chkRefProtectSkin').addEventListener('change', (e) => {
      this.store.patch({ refProtectSkin: e.target.checked }, 'Toggle Skin Hue Guard');
      this._refreshRefDeltaETelemetry();
    });

    // Checkboxes
    $('chkNegInvert').addEventListener('change', (e) => this.store.patch({ negInvert: e.target.checked }, 'Toggle Negative Inverter'));
    $('chkHalEnabled').addEventListener('change', (e) => this.store.patch({ halEnabled: e.target.checked }, 'Toggle Halation'));
    $('chkBloomEnabled').addEventListener('change', (e) => this.store.patch({ bloomEnabled: e.target.checked }, 'Toggle Bloom'));
    $('chkGrainEnabled').addEventListener('change', (e) => this.store.patch({ grainEnabled: e.target.checked }, 'Toggle Grain'));

    // Curve channel tabs & reset
    $('curveChSeg').querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('curveChSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.store.patch({ curveChannel: btn.dataset.ch });
        this.curveEditor.draw();
      });
    });
    $('btnResetCurve').addEventListener('click', () => {
      this.store.patch({
        curveEnabled: false,
        curvePoints: { master: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] }
      }, 'Reset Tone Curve');
      this._syncCurveToGpu();
      this.curveEditor.draw();
    });

    // 8-Band OKLCh Mixer
    $('hslBandPills').querySelectorAll('.cat-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $('hslBandPills').querySelectorAll('.cat-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeHslBand = Number(pill.dataset.band);
        this._syncHslSliders();
      });
    });
    const bindHsl = (elId, arrKey) => {
      $(elId).addEventListener('input', () => {
        const arr = [...this.store.state[arrKey]];
        arr[this.activeHslBand] = Number($(elId).value) / 100;
        this.store.patch({ hslEnabled: true, [arrKey]: arr });
      });
    };
    bindHsl('rng_hslHue', 'hslHue');
    bindHsl('rng_hslSat', 'hslSat');
    bindHsl('rng_hslLum', 'hslLum');
    $('btnResetHsl').addEventListener('click', () => {
      this.store.patch({
        hslEnabled: false,
        hslHue: [0, 0, 0, 0, 0, 0, 0, 0],
        hslSat: [0, 0, 0, 0, 0, 0, 0, 0],
        hslLum: [0, 0, 0, 0, 0, 0, 0, 0]
      }, 'Reset OKLCh Mixer');
    });

    // Lab Y/M/C/D stepper keys
    document.querySelectorAll('[data-ymcd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.ymcd;
        const delta = Number(btn.dataset.delta);
        const cur = this.store.state[key] || 0;
        const next = Math.max(-5, Math.min(5, Math.round((cur + delta) * 10) / 10));
        this.store.patch({ [key]: next }, `Printer ${key} ${next}`);
      });
    });
    $('btnResetYmcd').addEventListener('click', () => {
      this.store.patch({ labY: 0, labM: 0, labC: 0, labD: 0 }, 'Reset Printer Lights');
    });

    // 3-Way split wheels sliders
    $('rng_liftB').addEventListener('input', (e) => {
      const w = [...this.store.state.wheelLift];
      w[1] = Number(e.target.value) / 100;
      this.store.patch({ wheelLift: w });
    });
    $('rng_gammaA').addEventListener('input', (e) => {
      const w = [...this.store.state.wheelGamma];
      w[0] = Number(e.target.value) / 100;
      this.store.patch({ wheelGamma: w });
    });
    $('rng_gainB').addEventListener('input', (e) => {
      const w = [...this.store.state.wheelGain];
      w[1] = Number(e.target.value) / 100;
      this.store.patch({ wheelGain: w });
    });

    // Film gate & border & matte surround
    $('gateAspectSelect').addEventListener('change', (e) => this.store.patch({ gateAspect: Number(e.target.value) }, 'Gate Crop'));
    $('borderStyleSelect').addEventListener('change', (e) => this.store.patch({ borderStyle: Number(e.target.value) }, 'Rebate Border'));
    $('matteSelect').addEventListener('change', (e) => this.store.patch({ mattePreset: e.target.value }));

    // Viewport toolbar
    $('btnPeekOriginal').addEventListener('pointerdown', () => this.store.patch({ peekOriginal: true }));
    const endPeek = () => { if (this.store.state.peekOriginal) this.store.patch({ peekOriginal: false }); };
    $('btnPeekOriginal').addEventListener('pointerup', endPeek);
    $('btnPeekOriginal').addEventListener('pointerleave', endPeek);

    $('btnZebra').addEventListener('click', () => this.store.patch({ zebraEnabled: !this.store.state.zebraEnabled }));
    $('btnZoomFit').addEventListener('click', () => { this.engine.zoom = 1.0; this.engine.panX = 0; this.engine.panY = 0; this.scheduleRender(); });
    $('btnZoom100').addEventListener('click', () => { this.engine.zoom = 2.0; this.scheduleRender(); });
    $('btnSyncAllRoll').addEventListener('click', () => {
      const snap = JSON.parse(JSON.stringify(this.store.state));
      for (const f of this.rollFrames) f.state = JSON.parse(JSON.stringify(snap));
      this.showToast(`Synced current look to all ${this.rollFrames.length} frames`);
    });

    // Export button
    $('btnExport').addEventListener('click', () => this._handleExport());

    // Viewport canvas interactions (split drag, pan, zoom, zero-readback cursor Densitometer)
    this._bindViewportPointer();
    this._bindDockSplitters();
    this._bindKeyboardShortcuts();

    window.addEventListener('resize', () => this.scheduleRender());
  }

  _bindViewportPointer() {
    const canvas = $('glCanvas');
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      this.engine.zoom = Math.max(0.5, Math.min(8.0, this.engine.zoom * factor));
      this.scheduleRender();
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      if (this.store.state.viewMode === 'split' && Math.abs(nx - this.store.state.splitPos) < 0.08) {
        this.isDraggingSplit = true;
      } else if (this.engine.zoom > 1.01) {
        this.isPanning = true;
        this.panLast = [e.clientX, e.clientY];
      }
      canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const ny = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));

      if (this.isDraggingSplit) {
        this.store.patch({ splitPos: Math.min(0.96, Math.max(0.04, nx)) });
        return;
      }
      if (this.isPanning) {
        const dx = (e.clientX - this.panLast[0]) / (rect.width * this.engine.zoom);
        const dy = -(e.clientY - this.panLast[1]) / (rect.height * this.engine.zoom);
        this.panLast = [e.clientX, e.clientY];
        this.engine.panX = Math.max(-0.5, Math.min(0.5, this.engine.panX + dx));
        this.engine.panY = Math.max(-0.5, Math.min(0.5, this.engine.panY + dy));
        this.scheduleRender();
        return;
      }

      // Zero-readback Densitometer readout from async PBO scope buffer
      if (this.engine.scopes) {
        const rgb = this.engine.scopes.samplePixelAtUv(nx, ny);
        if (rgb) {
          const rL = srgbToLinear(rgb[0] / 255), gL = srgbToLinear(rgb[1] / 255), bL = srgbToLinear(rgb[2] / 255);
          const yLin = 0.2126 * rL + 0.7152 * gL + 0.0722 * bL;
          const density = (-Math.log10(Math.max(1e-4, yLin))).toFixed(2);
          const zone = Math.min(10, Math.max(0, Math.round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 25.5)));
          const [L, a, b] = linearSrgbToOklab(rL, gL, bL);
          const ms = this.engine.lastRenderMs.toFixed(1);
          $('telemetryReadout').textContent =
            `RGB [${rgb[0]}, ${rgb[1]}, ${rgb[2]}] · OKLab (${L.toFixed(2)}, ${a.toFixed(3)}, ${b.toFixed(3)}) · D=${density} · Zone ${zone === 10 ? 'X' : zone} · ${ms}ms`;
        }
      }
    });

    const stopPtr = () => { this.isDraggingSplit = false; this.isPanning = false; };
    canvas.addEventListener('pointerup', stopPtr);
    canvas.addEventListener('pointercancel', stopPtr);
  }

  _bindDockSplitters() {
    const bindSplit = (el, cssVar, isLeft, minW, maxW) => {
      let active = false;
      el.addEventListener('pointerdown', (e) => {
        active = true;
        el.classList.add('dragging');
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', (e) => {
        if (!active) return;
        const w = isLeft ? e.clientX : (window.innerWidth - e.clientX);
        document.documentElement.style.setProperty(cssVar, `${Math.max(minW, Math.min(maxW, w))}px`);
        this.scheduleRender();
      });
      const stop = () => { active = false; el.classList.remove('dragging'); };
      el.addEventListener('pointerup', stop);
      el.addEventListener('dblclick', () => {
        document.documentElement.style.setProperty(cssVar, isLeft ? '296px' : '328px');
        this.scheduleRender();
      });
    };
    bindSplit($('splitterLeft'), '--left-w', true, 240, 420);
    bindSplit($('splitterRight'), '--right-w', false, 280, 460);
  }

  _bindKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.cmdPalette.open();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (isInput) return;
        e.preventDefault();
        if (e.shiftKey) this.store.redo(); else this.store.undo();
        return;
      }
      if (isInput) return;

      if (e.key === '\\') {
        e.preventDefault();
        if (!this.store.state.peekOriginal) this.store.patch({ peekOriginal: true });
      } else if (e.key.toLowerCase() === 'd') {
        this.store.patch({ viewMode: 'loupe' });
      } else if (e.key.toLowerCase() === 'y') {
        this.store.patch({ viewMode: this.store.state.viewMode === 'split' ? 'loupe' : 'split' });
      } else if (e.key.toLowerCase() === 'r') {
        this.store.patch({ viewMode: this.store.state.viewMode === 'compare3' ? 'loupe' : 'compare3' });
      } else if (e.key.toLowerCase() === 'j') {
        this.store.patch({ zebraEnabled: !this.store.state.zebraEnabled });
      } else if (e.key.toLowerCase() === 'z' && !e.repeat) {
        this.engine.zoom = 2.0;
        this.scheduleRender();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        $('workspaceRoot').classList.toggle('cinema-mode');
        this.scheduleRender();
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key === '\\' && this.store.state.peekOriginal) {
        this.store.patch({ peekOriginal: false });
      } else if (e.key.toLowerCase() === 'z') {
        this.engine.zoom = 1.0;
        this.engine.panX = 0;
        this.engine.panY = 0;
        this.scheduleRender();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Stock, Fujifilm, Preset & Filmstrip Renderers
  // ---------------------------------------------------------------------------
  _renderAnalogStockList() {
    const list = $('analogStockList');
    if (!this.manifest) return;
    const q = $('stockSearchInput').value.trim().toLowerCase();
    const cat = this.activeStockCat;
    const st = this.store.state;

    list.innerHTML = '';
    for (const stock of this.manifest.stocks) {
      if (cat !== 'all' && stock.category !== cat) continue;
      if (q && !`${stock.name} ${stock.brand} ${stock.process} ${stock.description}`.toLowerCase().includes(q)) continue;

      const row = document.createElement('button');
      row.type = 'button';
      const active = st.filmEnabled && st.filmMode === 'analog' && st.analogStockIndex === stock.index;
      row.className = 'stock-row' + (active ? ' active' : '');
      row.innerHTML = `
        <div class="stock-row-left">
          <span class="stock-name">${stock.name}</span>
          <span class="stock-meta">${stock.brand} · ISO ${stock.iso} · ${stock.grain.type}</span>
        </div>
        <span class="stock-badge">${stock.process}</span>
      `;
      row.title = stock.description;
      row.addEventListener('click', () => this.store.selectAnalogStock(stock));
      list.appendChild(row);
    }
  }

  _renderFujiLists() {
    const recList = $('fujiRecipeList');
    const simList = $('fujiSimList');
    const st = this.store.state;

    recList.innerHTML = '';
    for (const rec of FujiSimulationEngine.FUJI_RECIPES) {
      const row = document.createElement('button');
      row.type = 'button';
      const active = st.filmEnabled && st.filmMode === 'fuji' && st.fujiRecipeId === rec.id;
      row.className = 'stock-row' + (active ? ' active' : '');
      row.innerHTML = `
        <div class="stock-row-left">
          <span class="stock-name">${rec.name}</span>
          <span class="stock-meta">${rec.desc}</span>
        </div>
        <span class="stock-badge ${rec.featured ? 'featured' : ''}">${rec.tag.split('·')[0].trim()}</span>
      `;
      row.addEventListener('click', () => this.store.selectFujiRecipe(rec));
      recList.appendChild(row);
    }

    simList.innerHTML = '';
    for (const sim of Object.values(FujiSimulationEngine.FUJI_SIMULATIONS)) {
      const row = document.createElement('button');
      row.type = 'button';
      const active = st.filmEnabled && st.filmMode === 'fuji' && !st.fujiRecipeId && st.fujiSimId === sim.id;
      row.className = 'stock-row' + (active ? ' active' : '');
      row.innerHTML = `
        <div class="stock-row-left">
          <span class="stock-name">${sim.name}</span>
          <span class="stock-meta">${sim.inspiredBy}</span>
        </div>
        <span class="stock-badge ${sim.id === 'forte_chrome' ? 'featured' : ''}">${sim.badge}</span>
      `;
      row.addEventListener('click', () => this.store.selectFujiSimulation(sim.id));
      simList.appendChild(row);
    }
  }

  _renderUserPresets() {
    const list = $('userPresetList');
    const presets = this.store.userPresets;
    if (!presets.length) {
      list.innerHTML = '<span style="font-size:11px; color:var(--text-muted);">No saved recipes yet. Click + Save Recipe to store current look.</span>';
      return;
    }
    list.innerHTML = '';
    for (const p of presets) {
      const row = document.createElement('div');
      row.className = 'stock-row';
      row.innerHTML = `
        <div class="stock-row-left">
          <span class="stock-name">${p.name}</span>
          <span class="stock-meta">${p.savedAt.slice(0, 10)}</span>
        </div>
        <button type="button" data-del="${p.id}" style="padding:2px 6px; font-size:10px;">Del</button>
      `;
      row.addEventListener('click', (e) => {
        if (e.target.dataset.del) {
          this.store.deleteUserPreset(p.id);
          this._renderUserPresets();
          return;
        }
        this.store.applyPresetState(p.state, p.name);
        this.showToast(`Applied recipe "${p.name}"`);
      });
      list.appendChild(row);
    }
  }

  _renderFilmstrip() {
    const list = $('filmstripList');
    list.innerHTML = '';
    this.rollFrames.forEach((frame, idx) => {
      const el = document.createElement('div');
      el.className = 'film-thumb' + (idx === this.activeFrameIdx ? ' active' : '');
      el.title = `${frame.name} (${frame.width}x${frame.height}${frame.is16Bit ? ' · 16-bit' : ''})`;
      el.innerHTML = `<img src="${frame.thumbUrl}" alt="${frame.name}" /><span class="film-thumb-idx">${String(idx + 1).padStart(2, '0')}A</span>`;
      el.addEventListener('click', () => this._activateRollFrame(idx));
      list.appendChild(el);
    });
  }

  _activateRollFrame(idx) {
    if (idx < 0 || idx >= this.rollFrames.length) return;
    this.activeFrameIdx = idx;
    const f = this.rollFrames[idx];
    if (f.is16Bit && f.floatRgba) {
      this.engine.uploadSourceFloat16Bit(f.floatRgba, f.width, f.height, false);
    } else {
      this.engine.uploadSourceImage(f.element);
    }
    this.store.state = JSON.parse(JSON.stringify(f.state));
    this.store._emit();
    this._renderFilmstrip();
    if (this.refSourceData) this._recomputeRefLutAsync();
  }

  // ---------------------------------------------------------------------------
  // Photo & Reference Image Loading (Non-Destructive OKLab Transfer!)
  // ---------------------------------------------------------------------------
  async _handlePhotoFiles(files) {
    let added = 0;
    for (const file of files) {
      if (file.name.toLowerCase().endsWith('.xmp')) {
        const { name, patch } = parseLightroomXmp(await file.text());
        this.store.patch(patch, `XMP: ${name}`);
        this.showToast(`Applied XMP: ${name}`);
        continue;
      }
      if (file.name.toLowerCase().endsWith('.cube')) {
        const { title, size, floatRgba } = parseCubeFile(await file.text());
        this.engine.activateCustomCubeLut(size, floatRgba, title);
        this.store.patch({ filmMode: 'custom', filmEnabled: true, customCubeName: title, filmStrength: 100 }, `LUT: ${title}`);
        this.showToast(`Loaded .CUBE LUT: ${title}`);
        continue;
      }
      try {
        const loaded = await loadImageFile(file);
        const frame = {
          id: `frm_${Date.now()}_${added}`,
          ...loaded,
          state: JSON.parse(JSON.stringify(this.store.state))
        };
        // Replace startup chart when first real photo is dropped
        if (this.rollFrames.length === 1 && this.rollFrames[0].id === 'startup_chart') {
          this.rollFrames = [frame];
          this.activeFrameIdx = 0;
        } else {
          this.rollFrames.push(frame);
          this.activeFrameIdx = this.rollFrames.length - 1;
        }
        added++;
      } catch (err) {
        this.showToast(err.message);
      }
    }
    if (added > 0) {
      this._activateRollFrame(this.activeFrameIdx);
      const cur = this.rollFrames[this.activeFrameIdx];
      this.showToast(`Loaded ${cur.name} (${cur.width}x${cur.height}${cur.is16Bit ? ' · True 16-bit PNG' : ''})`);
    }
  }

  async _handleReferenceFile(file) {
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
        element: el
      };
      this.engine.uploadReferenceImage(el, loaded.sampleRgba, loaded.sampleW, loaded.sampleH);
      $('refThumbPreview').src = loaded.thumbUrl;
      $('refThumbPreview').style.display = 'block';
      $('refDropLabel').textContent = `Reference: ${loaded.name}`;

      // Strictly NON-CLOBBERING: Only enable Ref Match, NEVER overwrite film stock, camera, or WB!
      await this._recomputeRefLutAsync();
      this.store.patch({ refEnabled: true, refName: loaded.name }, `Ref Match: ${loaded.name}`);
      this.showToast(`OKLab Reference Transfer compiled (${loaded.name})`);
    } catch (err) {
      this.showToast(`Reference Load Error: ${err.message}`);
    }
  }

  async _recomputeRefLutAsync() {
    const curFrame = this.rollFrames[this.activeFrameIdx];
    if (!curFrame || !this.refSourceData) return;
    const t0 = performance.now();
    const res = await AnalogRefMatcher.computeRefMatchLutAsync(
      curFrame.sampleRgba, curFrame.sampleW, curFrame.sampleH,
      this.refSourceData.rgba, this.refSourceData.width, this.refSourceData.height,
      33
    );
    this.engine.uploadReferenceLut(res.oklabLutData, res.lutSize);
    this._activeRefLutObj = res;

    // Extract K=6 dominant palette RGB swatches for UI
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
    this._renderRefPalette(swatches);
    this._refreshRefDeltaETelemetry();
    console.info(`[RefMatcher] Compiled 33^3 OKLab Optimal Transport LUT in ${(performance.now() - t0).toFixed(1)} ms`);
  }

  _renderRefPalette(swatches) {
    const strip = $('refPaletteStrip');
    strip.innerHTML = '';
    for (const s of swatches) {
      const d = document.createElement('div');
      d.className = 'palette-swatch';
      d.style.background = `rgb(${s.r},${s.g},${s.b})`;
      d.title = `RGB(${s.r}, ${s.g}, ${s.b}) · ${(s.w * 100).toFixed(0)}%`;
      strip.appendChild(d);
    }
  }

  _refreshRefDeltaETelemetry() {
    if (!this.refSourceData || !this._activeRefLutObj) return;
    const curFrame = this.rollFrames[this.activeFrameIdx];
    if (!curFrame) return;

    const st = this.store.state;
    const w = curFrame.sampleW, h = curFrame.sampleH;
    const src = curFrame.sampleRgba;
    const simOut = new Uint8Array(src.length);
    const lumS = st.refEnabled ? st.refLumStrength : 0;
    const chrS = st.refEnabled ? st.refChromaStrength : 0;
    const prot = st.refProtectSkin ? 1.0 : 0.0;

    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (lumS > 0 || chrS > 0) {
        const out = AnalogRefMatcher.evaluateRefLutTetrahedralSrgb01(
          this._activeRefLutObj, src[o] / 255, src[o + 1] / 255, src[o + 2] / 255, lumS, chrS, prot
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

    const fmtCell = (elId, val) => {
      const el = $(elId);
      if (val == null || !Number.isFinite(val)) { el.textContent = '--'; el.className = 'de-val'; return; }
      el.textContent = val.toFixed(2);
      el.className = 'de-val ' + (val <= 3.0 ? 'good' : (val <= 7.0 ? 'mid' : 'high'));
    };
    $('val_refDeOverall').textContent = de.overall.toFixed(2);
    fmtCell('de_shadows', de.shadows);
    fmtCell('de_midtones', de.midtones);
    fmtCell('de_highlights', de.highlights);
    fmtCell('de_skin', de.skin);
    fmtCell('de_foliage', de.foliage);
    fmtCell('de_sky', de.sky);
  }

  // ---------------------------------------------------------------------------
  // State -> UI Synchronization
  // ---------------------------------------------------------------------------
  _syncControlsFromState(snap) {
    // Active stock banner
    if (!snap.filmEnabled || snap.filmMode === 'none') {
      $('activeStockTitle').textContent = 'Pure Original Identity';
      $('activeStockBadge').textContent = snap.isPureIdentity ? 'BYPASS' : 'GRADED';
      $('activeStockSub').textContent = snap.refEnabled ? `OKLAB REF MATCH ACTIVE (${snap.refName || 'REF'})` : 'LINEAR RGB · 33^3 TETRAHEDRAL LUT READY';
    } else if (snap.filmMode === 'analog' && this.manifest?.stocks[snap.analogStockIndex]) {
      const st = this.manifest.stocks[snap.analogStockIndex];
      $('activeStockTitle').textContent = st.name;
      $('activeStockBadge').textContent = st.process;
      $('activeStockSub').textContent = `ISO ${st.iso} · ${st.grain.type.toUpperCase()} · 33^3 TETRAHEDRAL`;
    } else if (snap.filmMode === 'fuji') {
      const sim = FujiSimulationEngine.FUJI_SIMULATIONS[snap.fujiSimId];
      const rec = FujiSimulationEngine.FUJI_RECIPES.find((r) => r.id === snap.fujiRecipeId);
      $('activeStockTitle').textContent = rec ? rec.name : (sim ? sim.name : 'Fujifilm X-T6');
      $('activeStockBadge').textContent = 'X-PROC 6';
      $('activeStockSub').textContent = `${sim?.name.toUpperCase() || ''} · DR${snap.fujiDr} · WB R${snap.fujiWbShiftR >= 0 ? '+' : ''}${snap.fujiWbShiftR}/B${snap.fujiWbShiftB >= 0 ? '+' : ''}${snap.fujiWbShiftB}`;
    } else if (snap.filmMode === 'custom') {
      $('activeStockTitle').textContent = snap.customCubeName || 'Custom .CUBE LUT';
      $('activeStockBadge').textContent = `${this.engine.filmLutDim}^3 CUBE`;
      $('activeStockSub').textContent = 'USER IMPORTED 3D LUT · TETRAHEDRAL GPU';
    }

    // Topbar buttons
    $('btnUndo').disabled = !this.store.canUndo();
    $('btnRedo').disabled = !this.store.canRedo();
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === snap.viewMode));
    $('btnZebra').classList.toggle('active', snap.zebraEnabled);
    $('btnPeekOriginal').classList.toggle('active', snap.peekOriginal);

    // 3-Pane labels visibility
    const showLabels = snap.viewMode === 'compare3';
    $('paneLabels').classList.toggle('visible', showLabels);
    $('paneBadgeRef').style.display = this.engine.hasRefTex ? 'inline-block' : 'none';

    // Sliders
    for (const [elId, key, , fmt] of this._sliderDefs) {
      const el = $(elId);
      if (el) el.value = snap[key];
      const valEl = $(`val_${key}`);
      if (valEl) valEl.textContent = fmt(snap[key]);
    }

    // Ref sliders & toggles
    $('chkRefEnabled').checked = snap.refEnabled;
    $('chkRefProtectSkin').checked = snap.refProtectSkin;
    $('rng_refLumStrength').value = Math.round(snap.refLumStrength * 100);
    $('val_refLumStrength').textContent = `${Math.round(snap.refLumStrength * 100)}%`;
    $('rng_refChromaStrength').value = Math.round(snap.refChromaStrength * 100);
    $('val_refChromaStrength').textContent = `${Math.round(snap.refChromaStrength * 100)}%`;

    // Checkboxes
    $('chkAutoPairPhysics').checked = snap.autoPairStockPhysics;
    $('chkNegInvert').checked = snap.negInvert;
    $('chkHalEnabled').checked = snap.halEnabled;
    $('chkBloomEnabled').checked = snap.bloomEnabled;
    $('chkGrainEnabled').checked = snap.grainEnabled;

    // Fuji segmented pills
    const syncSeg = (id, val) => {
      $(id).querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.val) === val));
    };
    syncSeg('segColorChrome', snap.colorChrome);
    syncSeg('segFxBlue', snap.fxBlue);
    syncSeg('segFujiDr', snap.fujiDr);

    // Lab printer keys
    const fmtPt = (v) => `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}`;
    $('val_labY').textContent = fmtPt(snap.labY);
    $('val_labM').textContent = fmtPt(snap.labM);
    $('val_labC').textContent = fmtPt(snap.labC);
    $('val_labD').textContent = fmtPt(snap.labD);

    // Wheels
    $('rng_liftB').value = Math.round(snap.wheelLift[1] * 100);
    $('val_liftB').textContent = Math.round(snap.wheelLift[1] * 100);
    $('rng_gammaA').value = Math.round(snap.wheelGamma[0] * 100);
    $('val_gammaA').textContent = Math.round(snap.wheelGamma[0] * 100);
    $('rng_gainB').value = Math.round(snap.wheelGain[1] * 100);
    $('val_gainB').textContent = Math.round(snap.wheelGain[1] * 100);

    // Selects
    $('gateAspectSelect').value = String(snap.gateAspect);
    $('borderStyleSelect').value = String(snap.borderStyle);
    $('matteSelect').value = snap.mattePreset;

    this._syncHslSliders();
    this._renderAnalogStockList();
    this._renderFujiLists();
  }

  _syncHslSliders() {
    const b = this.activeHslBand;
    const h = Math.round(this.store.state.hslHue[b] * 100);
    const s = Math.round(this.store.state.hslSat[b] * 100);
    const l = Math.round(this.store.state.hslLum[b] * 100);
    $('rng_hslHue').value = h; $('val_hslHue').textContent = h;
    $('rng_hslSat').value = s; $('val_hslSat').textContent = s;
    $('rng_hslLum').value = l; $('val_hslLum').textContent = l;
  }

  // ---------------------------------------------------------------------------
  // Mastering Exporters
  // ---------------------------------------------------------------------------
  async _handleExport() {
    const fmt = $('exportFormatSelect').value;
    const snap = this.store.getState();
    const baseName = (this.rollFrames[this.activeFrameIdx]?.name || 'analoglab').replace(/\.[^.]+$/, '');

    try {
      if (fmt === 'png16') {
        this.showToast('Rendering True 16-bit Big-Endian PNG Master...');
        const { pixels, width, height } = this.engine.renderFullResolution(snap, true);
        const pngBytes = await encodePng16Bit(pixels, width, height);
        triggerDownloadBlob(new Blob([pngBytes], { type: 'image/png' }), `${baseName}_16bit_master.png`);
        this.showToast(`Exported 16-bit PNG (${width}x${height}, ${(pngBytes.length / 1024 / 1024).toFixed(2)} MB)`);
      } else if (fmt === 'jpeg' || fmt === 'png8') {
        const { pixels, width, height } = this.engine.renderFullResolution(snap, false);
        const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
        const ext = fmt === 'jpeg' ? 'jpg' : 'png';
        const blob = await encodeCanvasBlob(pixels, width, height, mime, 0.95);
        triggerDownloadBlob(blob, `${baseName}_analoglab.${ext}`);
        this.showToast(`Exported ${ext.toUpperCase()} (${width}x${height})`);
      } else if (fmt === 'cube33') {
        const cubeText = this.engine.bakeActiveCubeLut(snap, 33);
        triggerDownloadBlob(new Blob([cubeText], { type: 'text/plain' }), `${baseName}_analoglab_33.cube`);
        this.showToast('Exported 1:1 GPU-Baked 33^3 .CUBE 3D LUT');
      } else if (fmt === 'contact') {
        this.showToast('Building 35mm Proofing Contact Sheet...');
        const renderedFrames = [];
        const savedIdx = this.activeFrameIdx;
        for (let i = 0; i < this.rollFrames.length; i++) {
          const f = this.rollFrames[i];
          if (f.is16Bit && f.floatRgba) this.engine.uploadSourceFloat16Bit(f.floatRgba, f.width, f.height, false);
          else this.engine.uploadSourceImage(f.element);
          const { pixels, width, height } = this.engine.renderFullResolution({ ...f.state, isPureIdentity: false }, false);
          const c = document.createElement('canvas');
          c.width = width; c.height = height;
          c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), width, height), 0, 0);
          renderedFrames.push({ canvas: c, label: f.name });
        }
        this._activateRollFrame(savedIdx);
        const sheet = buildContactSheetCanvas(renderedFrames);
        const blob = await new Promise((res) => sheet.toBlob(res, 'image/jpeg', 0.94));
        triggerDownloadBlob(blob, `analoglab_contact_sheet.jpg`);
        this.showToast('Exported 35mm Contact Sheet');
      } else if (fmt === 'zip') {
        this.showToast(`Archiving ${this.rollFrames.length} roll frames into .ZIP...`);
        const entries = [];
        const savedIdx = this.activeFrameIdx;
        for (let i = 0; i < this.rollFrames.length; i++) {
          const f = this.rollFrames[i];
          if (f.is16Bit && f.floatRgba) this.engine.uploadSourceFloat16Bit(f.floatRgba, f.width, f.height, false);
          else this.engine.uploadSourceImage(f.element);
          const { pixels, width, height } = this.engine.renderFullResolution({ ...f.state, isPureIdentity: false }, false);
          const blob = await encodeCanvasBlob(pixels, width, height, 'image/jpeg', 0.94);
          entries.push({
            name: `${String(i + 1).padStart(2, '0')}_${f.name.replace(/\.[^.]+$/, '')}.jpg`,
            data: new Uint8Array(await blob.arrayBuffer())
          });
        }
        this._activateRollFrame(savedIdx);
        const zipBytes = buildZipArchive(entries);
        triggerDownloadBlob(new Blob([zipBytes], { type: 'application/zip' }), 'analoglab_roll_export.zip');
        this.showToast(`Exported ${entries.length}-frame .ZIP roll`);
      }
    } catch (err) {
      console.error('Export error:', err);
      this.showToast(`Export failed: ${err.message}`);
    }
  }

  _buildCommandList() {
    const cmds = [];
    if (this.manifest) {
      for (const st of this.manifest.stocks) {
        cmds.push({
          title: st.name,
          group: `Analog ${st.process}`,
          keywords: `${st.brand} ${st.category} ${st.iso}`,
          run: () => this.store.selectAnalogStock(st)
        });
      }
    }
    for (const rec of FujiSimulationEngine.FUJI_RECIPES) {
      cmds.push({
        title: rec.name,
        group: `Fuji X-T6 Recipe`,
        keywords: `${rec.sim} ${rec.tag}`,
        run: () => this.store.selectFujiRecipe(rec)
      });
    }
    for (const sim of Object.values(FujiSimulationEngine.FUJI_SIMULATIONS)) {
      cmds.push({
        title: `Fuji ${sim.name}`,
        group: `Fuji Simulation`,
        keywords: sim.inspiredBy,
        run: () => this.store.selectFujiSimulation(sim.id)
      });
    }
    cmds.push(
      { title: 'View: Single Master Loupe [D]', group: 'View', run: () => this.store.patch({ viewMode: 'loupe' }) },
      { title: 'View: Split-Wipe Before / After [Y]', group: 'View', run: () => this.store.patch({ viewMode: 'split' }) },
      { title: 'View: 3-Pane Before / After / Reference [R]', group: 'View', run: () => this.store.patch({ viewMode: 'compare3' }) },
      { title: 'Reset All Adjustments to Pure Identity', group: 'Action', run: () => this.store.reset(true) },
      { title: 'Export: 16-bit PNG Master', group: 'Export', run: () => { $('exportFormatSelect').value = 'png16'; this._handleExport(); } },
      { title: 'Export: 1:1 GPU .CUBE 3D LUT', group: 'Export', run: () => { $('exportFormatSelect').value = 'cube33'; this._handleExport(); } },
      { title: 'Diagnostics: Run WebGL2 GPU Colorimetric QA Audit', group: 'QA', keywords: 'deltaE test audit verify', run: () => this.openGpuQaAuditModal() }
    );
    return cmds;
  }

  _registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------
  // Automated Quantitative GPU QA Bridge (AGENTS.md Law 4)
  // ---------------------------------------------------------------------------
  _exposeQaBridge() {
    const app = this;
    window.__ANALOGLAB_QA__ = {
      app,
      engine: app.engine,
      store: app.store,
      RefMatcher: AnalogRefMatcher,
      FujiSim: FujiSimulationEngine,

      /**
       * Runs full automated GPU colorimetric verification across ColorChecker24 + Portrait Skin,
       * Identity Reset, Color Density smoothness (99 -> 100 -> 101), .CUBE 1:1 parity,
       * 16-bit PNG binary header, and OKLab Ref Match!
       */
      async runFullGpuAudit() {
        const results = { passed: true, checks: {} };
        const saved = JSON.parse(JSON.stringify(app.store.state));

        // 1. Pure Identity Reset check
        app.store.reset(false);
        const testPatches = [
          ...COLORCHECKER_24_SRGB.map((p) => p.rgb),
          ...PORTRAIT_SKIN_PATCHES_SRGB.map((p) => p.rgb),
          [119, 119, 119], [179, 179, 179]
        ];
        const idOut = app.engine.evaluateSrgbPatchesOnGpu(testPatches, app.store.getState());
        let maxIdDelta = 0;
        for (let i = 0; i < testPatches.length; i++) {
          for (let c = 0; c < 3; c++) {
            maxIdDelta = Math.max(maxIdDelta, Math.abs(idOut[i][c] - testPatches[i][c]));
          }
        }
        results.checks.identityReset = { maxRgbDelta: Number(maxIdDelta.toFixed(2)), pass: maxIdDelta <= 1.0 };

        // 2. Kodak Portra 400 GPU Audit (Neutral 18% grey, Skin chroma & hue continuity, Yellow Color Density 100->101)
        const portra = app.manifest.stocks.find((s) => s.slug === 'kodak_portra_400');
        app.store.selectAnalogStock(portra);
        const pOut = app.engine.evaluateSrgbPatchesOnGpu(
          [[119, 119, 119], [179, 179, 179], [168, 116, 95], [194, 150, 130], [231, 199, 31]],
          app.store.getState()
        );
        const g119 = pOut[0], g179 = pOut[1], skSh = pOut[2], skLit = pOut[3], yel100 = pOut[4];
        const neutralErr = Math.max(Math.abs(g119[0] - g119[1]), Math.abs(g119[0] - g119[2]));

        // Color density continuity 100 -> 101 (old clamp 1.45 bug jumped B by +101!)
        app.store.patch({ colorDensity: 101 });
        const yel101 = app.engine.evaluateSrgbPatchesOnGpu([[231, 199, 31]], app.store.getState())[0];
        const densityJump = Math.max(
          Math.abs(yel101[0] - yel100[0]),
          Math.abs(yel101[1] - yel100[1]),
          Math.abs(yel101[2] - yel100[2])
        );
        app.store.patch({ colorDensity: 100 });

        const [, ash, bsh] = linearSrgbToOklab(srgbToLinear(skSh[0] / 255), srgbToLinear(skSh[1] / 255), srgbToLinear(skSh[2] / 255));
        const [, ali, bli] = linearSrgbToOklab(srgbToLinear(skLit[0] / 255), srgbToLinear(skLit[1] / 255), srgbToLinear(skLit[2] / 255));
        const [, ain, bin] = linearSrgbToOklab(srgbToLinear(168 / 255), srgbToLinear(116 / 255), srgbToLinear(95 / 255));
        const skinChromaRatio = Math.hypot(ash, bsh) / Math.hypot(ain, bin);
        let skinDrift = Math.abs((Math.atan2(bli, ali) - Math.atan2(bsh, ash)) * 180 / Math.PI);
        if (skinDrift > 180) skinDrift = 360 - skinDrift;

        results.checks.portra400Gpu = {
          g119, g179, skSh, skLit, yel100, yel101,
          neutralErr: Number(neutralErr.toFixed(2)),
          densityJump100to101: Number(densityJump.toFixed(2)),
          skinChromaRatio: Number(skinChromaRatio.toFixed(3)),
          skinDriftDeg: Number(skinDrift.toFixed(2)),
          pass: neutralErr <= 2.0 && densityJump <= 3.0 && skinChromaRatio <= 1.08 && skinDrift <= 5.5
        };

        // 3. 1:1 GPU .CUBE Export Parity vs Live GPU Shader
        const liveOut = [g119, skSh, skLit, yel100, app.engine.evaluateSrgbPatchesOnGpu([[98, 122, 157]], app.store.getState())[0]];
        const cubeStr = app.engine.bakeActiveCubeLut(app.store.getState(), 33);
        const parsed = parseCubeFile(cubeStr);
        app.engine.activateCustomCubeLut(parsed.size, parsed.floatRgba, 'qa_parity');
        const parityState = { ...app.store.getState(), filmMode: 'custom', filmEnabled: true, filmStrength: 100 };
        const cubeOut = app.engine.evaluateSrgbPatchesOnGpu(
          [[119, 119, 119], [168, 116, 95], [194, 150, 130], [231, 199, 31], [98, 122, 157]],
          parityState
        );
        let maxCubeErr = 0;
        for (let i = 0; i < cubeOut.length; i++) {
          for (let c = 0; c < 3; c++) maxCubeErr = Math.max(maxCubeErr, Math.abs(cubeOut[i][c] - liveOut[i][c]));
        }
        results.checks.cubeParity = { maxRgbDiff: Number(maxCubeErr.toFixed(2)), pass: maxCubeErr <= 1.5 };

        // 3b. End-to-End OKLab Reference Match on GPU (non-clobbering + DeltaE00 < 2.0)
        const curF = app.rollFrames[app.activeFrameIdx];
        const refRes = await AnalogRefMatcher.computeRefMatchLutAsync(
          curF.sampleRgba, curF.sampleW, curF.sampleH,
          curF.sampleRgba, curF.sampleW, curF.sampleH,
          33
        );
        app.engine.uploadReferenceLut(refRes.oklabLutData, 33);
        const stockBeforeRef = app.store.state.analogStockIndex;
        app.store.patch({ filmEnabled: false, filmMode: 'none', refEnabled: true, refLumStrength: 0.55, refChromaStrength: 0.90, refProtectSkin: true });
        const refGpuOut = app.engine.evaluateSrgbPatchesOnGpu(
          COLORCHECKER_24_SRGB.map((p) => p.rgb),
          app.store.getState()
        );
        let refDeSum = 0;
        for (let i = 0; i < COLORCHECKER_24_SRGB.length; i++) {
          refDeSum += AnalogRefMatcher.deltaE2000Srgb8(refGpuOut[i], COLORCHECKER_24_SRGB[i].rgb);
        }
        const refSelfMeanDe = refDeSum / COLORCHECKER_24_SRGB.length;
        results.checks.refMatchGpu = {
          selfMeanDeltaE00: Number(refSelfMeanDe.toFixed(3)),
          stockPreserved: app.store.state.analogStockIndex === stockBeforeRef,
          pass: refSelfMeanDe < 2.0 && app.store.state.analogStockIndex === stockBeforeRef
        };
        app.engine.clearReference();

        // 4. Fujifilm X-T6 Forte Chrome GPU Audit (Neutral grey + Sky Blue Color Chrome FX deepening)
        const fortiaRec = FujiSimulationEngine.FUJI_RECIPES[0];
        app.store.selectFujiRecipe(fortiaRec);
        const fOut = app.engine.evaluateSrgbPatchesOnGpu([[119, 119, 119], [98, 122, 157]], app.store.getState());
        results.checks.fujiForteChrome = {
          g119: fOut[0],
          skyBlueOut: fOut[1],
          pass: fOut[1][2] > fOut[1][0] && Math.abs(fOut[0][0] - fOut[0][1]) <= 12
        };

        // 5. True 16-bit PNG binary header verification
        const sample16 = new Float32Array(4 * 4 * 4).fill(0.5);
        const png16 = await encodePng16Bit(sample16, 4, 4);
        const bitDepth = png16[24];
        const colorType = png16[25];
        results.checks.png16Binary = { bytes: png16.length, bitDepth, colorType, pass: bitDepth === 16 && colorType === 2 };

        // 6. Pure Studio English & Zero Emoji DOM Audit
        const bodyText = document.body.innerText || '';
        const viMatches = bodyText.match(/[\u00C0-\u00FF\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9]/g) || [];
        const emojiMatches = bodyText.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
        results.checks.pureEnglishUi = {
          viCount: viMatches.length,
          emojiCount: emojiMatches.length,
          pass: viMatches.length === 0 && emojiMatches.length === 0
        };

        for (const k of Object.keys(results.checks)) {
          if (!results.checks[k].pass) results.passed = false;
        }

        // Restore saved state
        app.store.state = saved;
        app.store._emit();
        return results;
      }
    };
  }
}

const app = new AnalogLabApp();
app.init();
