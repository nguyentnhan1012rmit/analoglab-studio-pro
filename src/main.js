/**
 * AnalogLab Studio Pro 3.0 — Modular Application Controller
 * Orchestrates 16-Bit RGBA16F WebGL2 Photochemical Engine, 51 Calibrated 16-Bit Film LUTs,
 * Lab Scanner/Paper/Push-Pull Chemistry, Physical Gate Millimeter Optics, Fujifilm X-T6,
 * Post-LUT OKLab Optimal Transport Ref Match v3, 4 Real-Time Local Masks, 2D Color Wheels,
 * Interactive Eyedroppers, Hardware GPU Point-Cloud Scopes, IndexedDB Session Persistence,
 * and Automated Quantitative GPU Colorimetric QA (window.__ANALOGLAB_QA__).
 */

import FujiSimulationEngine from './color-science/fujiSimulation.js';
import { linearSrgbToOklab, srgbToLinear } from './color-science/colorMath.js';
import { WebGLFilmEngine } from './engine/webglEngine.js';
import { StudioStore, bakeAllToneCurvesRgba } from './state/store.js';
import { saveStudioSession, loadStudioSession } from './state/projectDb.js';
import { createStartupReferenceCanvas } from './io/referenceChart.js';
import { loadImageFile, extractSampleRgba, tryDecodePng16Bit } from './io/imageLoader.js';
import { formatExifSummary } from './io/metadataExif.js';
import { triggerDownloadBlob } from './io/exporter.js';
import { parseCubeFile, parseLightroomXmp } from './io/presetIo.js';
import { ToneCurveEditor } from './ui/curveEditor.js';
import { CommandPalette } from './ui/cmdPalette.js';
import { ColorWheels2DController } from './ui/colorWheels2D.js';
import { LocalMaskController } from './ui/maskOverlay.js';
import { handleEyedropperClick } from './ui/eyedropper.js';
import { StockBrowserController } from './ui/stockBrowser.js';
import { RefPanelController } from './ui/refPanel.js';
import { runMasteringExport } from './ui/exportController.js';
import { attachQaBridge } from './qa/gpuAudit.js';

const $ = (id) => document.getElementById(id);

class AnalogLabApp {
  constructor() {
    this.store = new StudioStore();
    this.engine = new WebGLFilmEngine($('glCanvas'), $('scopeCanvas'));
    this.manifest = null;
    this.rollFrames = [];
    this.activeFrameIdx = 0;
    this.activeHslBand = 0;
    this.renderPending = false;
    this.toastTimer = null;
    this.idbSaveTimer = null;
    this.isDraggingSplit = false;
    this.isPanning = false;
    this.panLast = [0, 0];

    this.curveEditor = new ToneCurveEditor($('curveCanvas'), this.store, () => {
      this._syncCurveToGpu();
      this.scheduleRender();
    });
    this.wheels2D = new ColorWheels2DController($('colorWheelsCanvas'), $('fujiWbPadCanvas'), this.store);
    this.maskCtrl = new LocalMaskController($('maskOverlayCanvas'), this.engine, this.store, (m) => this.showToast(m));
    this.stockBrowser = new StockBrowserController(
      this.engine, this.store, () => this.rollFrames[this.activeFrameIdx], () => this.scheduleRender()
    );
    this.refPanel = new RefPanelController(
      this.engine, this.store, () => this.rollFrames[this.activeFrameIdx], () => this.manifest, (m) => this.showToast(m)
    );
    this.cmdPalette = new CommandPalette($('cmdBackdrop'), $('cmdInput'), $('cmdResults'), () => this._buildCommandList());
  }

  async init() {
    this._setupStartupScene();
    this._bindUI();
    this.stockBrowser.renderFujiLists();
    this._renderUserPresets();

    await this._load16BitMasterAtlas();
    await this._restoreSessionFromIndexedDb();

    this.store.subscribe((snap) => {
      this._syncControlsFromState(snap);
      this.refPanel.onStateChanged(snap);
      if (this.rollFrames[this.activeFrameIdx]) {
        this.rollFrames[this.activeFrameIdx].state = JSON.parse(JSON.stringify(this.store.state));
      }
      this._scheduleIndexedDbAutoSave();
      this.scheduleRender();
    });

    this._syncControlsFromState(this.store.getState());
    this.scheduleRender();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    attachQaBridge(this);

    if (new URLSearchParams(location.search).get('qa') === '1') {
      this.openGpuQaAuditModal();
    }
  }

  async _load16BitMasterAtlas() {
    try {
      const manifestRes = await fetch('./manifest.json').then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading manifest.json`);
        return r.json();
      });
      this.manifest = manifestRes;

      const atlas16Path = manifestRes.lutFormat?.masterAtlas16Bit || 'luts/master_atlas_33_16bit.png';
      let loaded16 = false;
      try {
        const buf = await fetch(`./${atlas16Path}`).then((r) => (r.ok ? r.arrayBuffer() : null));
        if (buf) {
          const png16 = await tryDecodePng16Bit(buf, { skipPreview: true });
          if (png16) {
            this.engine.loadFilmAtlas16Bit(manifestRes, png16.floatRgba, png16.width, png16.height);
            loaded16 = true;
          }
        }
      } catch (_) {}

      if (!loaded16) {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.crossOrigin = 'anonymous';
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Failed to load fallback 8-bit LUT atlas'));
          el.src = './luts/master_atlas_33.png';
        });
        this.engine.loadFilmAtlas(manifestRes, img);
      }

      this.stockBrowser.setManifest(manifestRes);
      this._updatePipelineBadge();
    } catch (err) {
      this.showToast(`Warning: Could not load 3D LUT atlas (${err.message})`);
    }
  }

  async _restoreSessionFromIndexedDb() {
    if (new URLSearchParams(location.search).get('qa') === '1') return;
    const saved = await loadStudioSession();
    if (saved?.activeState) {
      this.store.applyPresetState(saved.activeState, 'Restored Session');
      this._syncCurveToGpu();
    }
  }

  _scheduleIndexedDbAutoSave() {
    clearTimeout(this.idbSaveTimer);
    this.idbSaveTimer = setTimeout(() => {
      saveStudioSession({ activeState: this.store.state });
    }, 650);
  }

  async openGpuQaAuditModal() {
    $('qaBackdrop').classList.add('open');
    $('qaModalTitle').textContent = 'WebGL2 GPU Colorimetric QA Audit v3.0 (Running...)';
    $('qaAuditOutput').textContent = 'Executing real-GPU 16-bit LUT, Lab Chemistry, Gate Optics, 65^3 CUBE, TIFF16 & Post-LUT Ref Match audit...';
    try {
      const report = await window.__ANALOGLAB_QA__.runFullGpuAudit();
      $('qaModalTitle').textContent = report.passed
        ? 'WebGL2 GPU Colorimetric QA Audit v3.0 — ALL 10 GATES PASSED'
        : 'WebGL2 GPU Colorimetric QA Audit v3.0 — CHECK FAILED';
      $('qaAuditOutput').textContent = JSON.stringify(report, null, 2);
    } catch (err) {
      $('qaModalTitle').textContent = 'WebGL2 GPU Colorimetric QA Audit — ERROR';
      $('qaAuditOutput').textContent = String(err?.stack || err);
    }
  }

  _setupStartupScene() {
    const chartCanvas = createStartupReferenceCanvas(1440, 960);
    const sampled = extractSampleRgba(chartCanvas, 256);
    this.rollFrames = [{
      id: 'startup_chart',
      name: 'Reference Calibration Scene',
      exif: null,
      is16Bit: false,
      isLinear: false,
      element: chartCanvas,
      width: chartCanvas.width,
      height: chartCanvas.height,
      thumbUrl: sampled.thumbUrl,
      sampleRgba: sampled.rgba,
      sampleW: sampled.width,
      sampleH: sampled.height,
      state: JSON.parse(JSON.stringify(this.store.state))
    }];
    this.activeFrameIdx = 0;
    this.engine.uploadSourceImage(chartCanvas);
    this._renderFilmstrip();
  }

  _updatePipelineBadge() {
    const count = this.manifest ? this.manifest.stocks.length : 0;
    const lutStr = this.engine.is16BitLutLoaded ? '16-BIT LUT' : '8-BIT LUT';
    $('pipelineBadge').textContent = `16F · LINEAR · ${lutStr} (${count})`;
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
      this.maskCtrl.drawOverlay(snap);
      if (this.engine.scopes?.mode === 'hd') {
        this.engine.updateNeutralRampForHD(snap);
        this.engine.scopes.draw2DScopes();
      }
      if (this.engine.scopes?.hasLatestPixels) {
        this.curveEditor.setHistogramBackdrop(this.engine.scopes.histL);
      }
    });
  }

  _syncCurveToGpu() {
    this.engine.updateToneCurveLut(bakeAllToneCurvesRgba(this.store.state.curvePoints));
  }

  _bindUI() {
    document.querySelectorAll('.dock-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.dock-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        $(`pane-${btn.dataset.ltab}`)?.classList.add('active');
      });
    });

    document.querySelectorAll('[data-collapse]').forEach((head) => {
      head.addEventListener('click', () => head.parentElement.classList.toggle('collapsed'));
    });

    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => this.store.patch({ viewMode: btn.dataset.view }));
    });

    // Snapshot A/B Split-Wipe comparison
    $('btnSnapCapture').addEventListener('click', () => {
      this.engine.render(this.store.getState());
      if (this.engine.captureSnapshotFromGraded()) {
        $('btnSnapCompare').disabled = false;
        this.store.patch({ snapshotLabel: 'Snapshot A', compareSnapshot: true, viewMode: 'split' });
        this.showToast('Captured Snapshot A · Drag split bar to compare Snapshot A vs Live Grade');
      }
    });
    $('btnSnapCompare').addEventListener('click', () => {
      if (!this.engine.hasSnapshot) return;
      const next = !this.store.state.compareSnapshot;
      this.store.patch({ compareSnapshot: next, viewMode: next ? 'split' : this.store.state.viewMode });
    });

    $('btnCmdK').addEventListener('click', () => this.cmdPalette.open());
    $('btnCloseQa').addEventListener('click', () => $('qaBackdrop').classList.remove('open'));
    $('qaBackdrop').addEventListener('click', (e) => { if (e.target === $('qaBackdrop')) $('qaBackdrop').classList.remove('open'); });
    $('btnMobileStocks').addEventListener('click', () => { $('rightDock').classList.remove('mobile-open'); $('leftDock').classList.toggle('mobile-open'); });
    $('btnMobileGrade').addEventListener('click', () => { $('leftDock').classList.remove('mobile-open'); $('rightDock').classList.toggle('mobile-open'); });

    $('btnUndo').addEventListener('click', () => { this.store.undo(); this._syncCurveToGpu(); });
    $('btnRedo').addEventListener('click', () => { this.store.redo(); this._syncCurveToGpu(); });
    $('btnReset').addEventListener('click', () => {
      this.store.reset(true);
      this._syncCurveToGpu();
      this.curveEditor.draw();
      this.showToast('Reset to Pure Original Identity (0.0 delta)');
    });

    const openPhotoPicker = () => $('photoFileInput').click();
    $('btnImportPhoto').addEventListener('click', openPhotoPicker);
    $('btnAddRollFrames').addEventListener('click', openPhotoPicker);
    $('photoFileInput').addEventListener('change', (e) => {
      if (e.target.files?.length) this._handlePhotoFiles(Array.from(e.target.files));
      e.target.value = '';
    });

    const vp = $('viewportWrap');
    vp.addEventListener('dragover', (e) => e.preventDefault());
    vp.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) this._handlePhotoFiles(Array.from(e.dataTransfer.files));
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
      } catch (err) { this.showToast(`XMP Error: ${err.message}`); }
      e.target.value = '';
    });

    $('btnImportCube').addEventListener('click', () => $('cubeFileInput').click());
    $('cubeFileInput').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const { title, size, floatRgba } = parseCubeFile(await f.text());
        this.engine.activateCustomCubeLut(size, floatRgba, title);
        this.store.patch({ filmMode: 'custom', filmEnabled: true, customCubeName: title, filmStrength: 100 }, `LUT: ${title}`);
        this.showToast(`Loaded ${size}^3 .CUBE LUT: ${title}`);
      } catch (err) { this.showToast(`CUBE Error: ${err.message}`); }
      e.target.value = '';
    });

    $('btnSavePreset').addEventListener('click', () => {
      const name = prompt('Enter a name for this Studio Recipe:');
      if (name) { this.store.saveUserPreset(name); this._renderUserPresets(); this.showToast(`Saved recipe "${name}"`); }
    });
    $('btnExportJsonRecipe').addEventListener('click', () => {
      const payload = JSON.stringify({ engine: 'AnalogLab Studio Pro 3.0', state: this.store.state }, null, 2);
      triggerDownloadBlob(new Blob([payload], { type: 'application/json' }), 'analoglab-recipe-v3.json');
      this.showToast('Exported JSON recipe');
    });

    // Hardware Scopes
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
      if (this.engine.scopes) { this.engine.scopes.showRefOverlay = e.target.checked; this.engine.scopes.draw2DScopes(); }
    });

    const bindSeg = (id, key) => {
      $(id).querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => this.store.patch({ [key]: Number(b.dataset.val) }, `${key} ${b.dataset.val}`)));
    };
    bindSeg('segColorChrome', 'colorChrome');
    bindSeg('segFxBlue', 'fxBlue');
    bindSeg('segFujiDr', 'fujiDr');

    this._sliderDefs = [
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
      ['rng_dirClarity', 'dirClarity', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_colorDensity', 'colorDensity', 100, (v) => `${v}%`],
      ['rng_vibrance', 'vibrance', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_saturation', 'saturation', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_halAmp', 'halAmp', 0, (v) => `${v}%`],
      ['rng_halThreshold', 'halThreshold', 0.76, (v) => Number(v).toFixed(2)],
      ['rng_halRadius', 'halRadius', 1.0, (v) => Number(v).toFixed(2)],
      ['rng_halHue', 'halHue', 22, (v) => `${v}`],
      ['rng_bloomAmp', 'bloomAmp', 0, (v) => `${v}%`],
      ['rng_proMist', 'proMist', 0, (v) => `${v}%`],
      ['rng_mtfSoftness', 'mtfSoftness', 0, (v) => `${v}%`],
      ['rng_vignette', 'vignette', 0, (v) => `${v}%`],
      ['rng_grainAmt', 'grainAmt', 0, (v) => `${v}%`],
      ['rng_grainSize', 'grainSize', 26, (v) => `${v}`],
      ['rng_grainRough', 'grainRough', 35, (v) => `${v}`],
      ['rng_rotateDeg', 'rotateDeg', 0, (v) => `${Number(v).toFixed(1)} deg`]
    ];
    for (const [elId, key, defVal] of this._sliderDefs) {
      const el = $(elId);
      if (!el) continue;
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

    $('chkNegInvert').addEventListener('change', (e) => this.store.patch({ negInvert: e.target.checked }, 'Toggle Negative Inverter'));
    $('chkHalEnabled').addEventListener('change', (e) => this.store.patch({ halEnabled: e.target.checked }, 'Toggle Halation'));
    $('chkBloomEnabled').addEventListener('change', (e) => this.store.patch({ bloomEnabled: e.target.checked }, 'Toggle Bloom'));
    $('chkGrainEnabled').addEventListener('change', (e) => this.store.patch({ grainEnabled: e.target.checked }, 'Toggle Grain'));
    $('chkDateStamp').addEventListener('change', (e) => this.store.patch({ dateStampEnabled: e.target.checked }));

    // Tone Curve & OKLCh Mixer
    $('curveChSeg').querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('curveChSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.store.patch({ curveChannel: btn.dataset.ch });
        this.curveEditor.draw();
      });
    });
    $('btnResetCurve').addEventListener('click', () => {
      this.store.patch({ curveEnabled: false, curvePoints: { master: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }, 'Reset Curve');
      this._syncCurveToGpu();
      this.curveEditor.draw();
    });

    $('hslBandPills').querySelectorAll('.cat-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $('hslBandPills').querySelectorAll('.cat-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeHslBand = Number(pill.dataset.band);
        this._syncHslSliders();
      });
    });
    for (const [elId, arrKey] of [['rng_hslHue', 'hslHue'], ['rng_hslSat', 'hslSat'], ['rng_hslLum', 'hslLum']]) {
      $(elId).addEventListener('input', () => {
        const arr = [...this.store.state[arrKey]];
        arr[this.activeHslBand] = Number($(elId).value) / 100;
        this.store.patch({ hslEnabled: true, [arrKey]: arr });
      });
    }
    $('btnResetHsl').addEventListener('click', () => {
      this.store.patch({ hslEnabled: false, hslHue: new Array(8).fill(0), hslSat: new Array(8).fill(0), hslLum: new Array(8).fill(0) }, 'Reset OKLCh');
    });

    // 3-Way Wheel Luma sliders & Lab YMCD
    for (const [id, key] of [['rng_liftL', 'wheelLift'], ['rng_gammaL', 'wheelGamma'], ['rng_gainL', 'wheelGain']]) {
      $(id).addEventListener('input', (e) => {
        const w = [...this.store.state[key]];
        w[2] = Number(e.target.value) / 100;
        this.store.patch({ [key]: w });
      });
      $(id).addEventListener('dblclick', () => {
        const w = [...this.store.state[key]]; w[2] = 0; this.store.patch({ [key]: w });
      });
    }
    $('btnResetWheels').addEventListener('click', () => {
      this.store.patch({ wheelLift: [0, 0, 0], wheelGamma: [0, 0, 0], wheelGain: [0, 0, 0] }, 'Reset Color Wheels');
    });

    document.querySelectorAll('[data-ymcd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.ymcd;
        const next = Math.max(-5, Math.min(5, Math.round(((this.store.state[key] || 0) + Number(btn.dataset.delta)) * 10) / 10));
        this.store.patch({ [key]: next }, `Printer ${key} ${next}`);
      });
    });
    $('btnResetYmcd').addEventListener('click', () => this.store.patch({ labY: 0, labM: 0, labC: 0, labD: 0 }, 'Reset Printer Lights'));

    // Selects & Viewport Tools
    $('gateFormatSelect').addEventListener('change', (e) => this.store.patch({ gateFormatId: e.target.value }, 'Physical Gate Format'));
    $('gateAspectSelect').addEventListener('change', (e) => this.store.patch({ gateAspect: Number(e.target.value) }, 'Gate Crop'));
    $('borderStyleSelect').addEventListener('change', (e) => this.store.patch({ borderStyle: Number(e.target.value) }, 'Rebate Border'));
    $('matteSelect').addEventListener('change', (e) => this.store.patch({ mattePreset: e.target.value }));
    $('colorSpaceSelect').addEventListener('change', (e) => this.store.patch({ colorSpace: e.target.value }));

    $('btnPeekOriginal').addEventListener('pointerdown', () => this.store.patch({ peekOriginal: true }));
    const endPeek = () => { if (this.store.state.peekOriginal) this.store.patch({ peekOriginal: false }); };
    $('btnPeekOriginal').addEventListener('pointerup', endPeek);
    $('btnPeekOriginal').addEventListener('pointerleave', endPeek);

    $('btnFalseColor').addEventListener('click', () => this.store.patch({ falseColorEnabled: !this.store.state.falseColorEnabled }));
    $('btnZebra').addEventListener('click', () => this.store.patch({ zebraEnabled: !this.store.state.zebraEnabled }));
    $('btnWbPicker').addEventListener('click', () => {
      const next = this.store.state.activeTool === 'wb_picker' ? 'none' : 'wb_picker';
      this.store.patch({ activeTool: next });
      if (next === 'wb_picker') this.showToast('WB Eyedropper Active · Click any neutral grey/white area');
    });
    $('btnNegPicker').addEventListener('click', () => {
      const next = this.store.state.activeTool === 'neg_picker' ? 'none' : 'neg_picker';
      this.store.patch({ activeTool: next });
      if (next === 'neg_picker') this.showToast('Film Rebate Picker Active · Click unexposed orange film border');
    });
    $('btnZoomFit').addEventListener('click', () => { this.engine.zoom = 1.0; this.engine.panX = 0; this.engine.panY = 0; this.scheduleRender(); });
    $('btnZoom100').addEventListener('click', () => { this.engine.zoom = 2.0; this.scheduleRender(); });
    $('btnSyncAllRoll').addEventListener('click', () => {
      const snap = JSON.parse(JSON.stringify(this.store.state));
      for (const f of this.rollFrames) f.state = JSON.parse(JSON.stringify(snap));
      this.showToast(`Synced current look to all ${this.rollFrames.length} frames`);
    });
    $('btnExport').addEventListener('click', () => {
      runMasteringExport(this, $('exportFormatSelect').value).catch((err) => this.showToast(`Export failed: ${err.message}`));
    });

    this._bindViewportPointer();
    this._bindDockSplitters();
    this._bindKeyboardShortcuts();
    window.addEventListener('resize', () => this.scheduleRender());
  }

  _bindViewportPointer() {
    const canvas = $('glCanvas');
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.engine.zoom = Math.max(0.5, Math.min(8.0, this.engine.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
      this.scheduleRender();
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      if (handleEyedropperClick(this, e.clientX, e.clientY)) return;
      if (this.maskCtrl.onPointerDown(e.clientX, e.clientY)) {
        canvas.setPointerCapture(e.pointerId);
        return;
      }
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
      if (this.maskCtrl.onPointerMove(e.clientX, e.clientY)) return;
      const rect = canvas.getBoundingClientRect();
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const ny = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));

      if (this.isDraggingSplit) { this.store.patch({ splitPos: Math.min(0.96, Math.max(0.04, nx)) }); return; }
      if (this.isPanning) {
        const dx = (e.clientX - this.panLast[0]) / (rect.width * this.engine.zoom);
        const dy = -(e.clientY - this.panLast[1]) / (rect.height * this.engine.zoom);
        this.panLast = [e.clientX, e.clientY];
        this.engine.panX = Math.max(-0.5, Math.min(0.5, this.engine.panX + dx));
        this.engine.panY = Math.max(-0.5, Math.min(0.5, this.engine.panY + dy));
        this.scheduleRender();
        return;
      }
      const rgb = this.engine.scopes?.samplePixelAtUv(nx, ny);
      if (rgb) {
        const rL = srgbToLinear(rgb[0] / 255), gL = srgbToLinear(rgb[1] / 255), bL = srgbToLinear(rgb[2] / 255);
        const yLin = 0.2126 * rL + 0.7152 * gL + 0.0722 * bL;
        const density = (-Math.log10(Math.max(1e-4, yLin))).toFixed(2);
        const zone = Math.min(10, Math.max(0, Math.round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 25.5)));
        const [L, a, b] = linearSrgbToOklab(rL, gL, bL);
        $('telemetryReadout').textContent =
          `RGB [${rgb[0]}, ${rgb[1]}, ${rgb[2]}] · OKLab (${L.toFixed(2)}, ${a.toFixed(3)}, ${b.toFixed(3)}) · D=${density} · Zone ${zone === 10 ? 'X' : zone} · ${this.engine.lastRenderMs.toFixed(1)}ms`;
      }
    });

    const stopPtr = () => { this.maskCtrl.onPointerUp(); this.isDraggingSplit = false; this.isPanning = false; };
    canvas.addEventListener('pointerup', stopPtr);
    canvas.addEventListener('pointercancel', stopPtr);
  }

  _bindDockSplitters() {
    const bind = (el, cssVar, isLeft, minW, maxW) => {
      let active = false;
      el.addEventListener('pointerdown', (e) => { active = true; el.classList.add('dragging'); el.setPointerCapture(e.pointerId); });
      el.addEventListener('pointermove', (e) => {
        if (!active) return;
        const w = isLeft ? e.clientX : (window.innerWidth - e.clientX);
        document.documentElement.style.setProperty(cssVar, `${Math.max(minW, Math.min(maxW, w))}px`);
        this.scheduleRender();
      });
      el.addEventListener('pointerup', () => { active = false; el.classList.remove('dragging'); });
      el.addEventListener('dblclick', () => { document.documentElement.style.setProperty(cssVar, isLeft ? '296px' : '328px'); this.scheduleRender(); });
    };
    bind($('splitterLeft'), '--left-w', true, 240, 420);
    bind($('splitterRight'), '--right-w', false, 280, 460);
  }

  _bindKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.cmdPalette.open(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !isInput) {
        e.preventDefault();
        if (e.shiftKey) this.store.redo(); else this.store.undo();
        this._syncCurveToGpu();
        return;
      }
      if (isInput) return;
      const k = e.key.toLowerCase();
      if (e.key === '\\') { e.preventDefault(); if (!this.store.state.peekOriginal) this.store.patch({ peekOriginal: true }); }
      else if (k === 'd') this.store.patch({ viewMode: 'loupe' });
      else if (k === 'y') this.store.patch({ viewMode: this.store.state.viewMode === 'split' ? 'loupe' : 'split' });
      else if (k === 'r') this.store.patch({ viewMode: this.store.state.viewMode === 'compare3' ? 'loupe' : 'compare3' });
      else if (k === 'j') this.store.patch({ zebraEnabled: !this.store.state.zebraEnabled });
      else if (k === 'f') this.store.patch({ falseColorEnabled: !this.store.state.falseColorEnabled });
      else if (k === 'w') $('btnWbPicker').click();
      else if (k === 'n') $('btnNegPicker').click();
      else if (k === 'z' && !e.repeat) { this.engine.zoom = 2.0; this.scheduleRender(); }
      else if (e.key === 'Tab') { e.preventDefault(); $('workspaceRoot').classList.toggle('cinema-mode'); this.scheduleRender(); }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === '\\' && this.store.state.peekOriginal) this.store.patch({ peekOriginal: false });
      else if (e.key.toLowerCase() === 'z') { this.engine.zoom = 1.0; this.engine.panX = 0; this.engine.panY = 0; this.scheduleRender(); }
    });
  }

  _renderUserPresets() {
    const list = $('userPresetList');
    if (!this.store.userPresets.length) {
      list.innerHTML = '<span style="font-size:11px; color:var(--text-muted);">No saved recipes yet. Click + Save Recipe to store current look.</span>';
      return;
    }
    list.innerHTML = '';
    for (const p of this.store.userPresets) {
      const row = document.createElement('div');
      row.className = 'stock-row';
      row.innerHTML = `<div class="stock-row-left"><span class="stock-name">${p.name}</span><span class="stock-meta">${p.savedAt.slice(0, 10)}</span></div><button type="button" data-del="${p.id}" style="padding:2px 6px; font-size:10px;">Del</button>`;
      row.addEventListener('click', (e) => {
        if (e.target.dataset.del) { this.store.deleteUserPreset(p.id); this._renderUserPresets(); return; }
        this.store.applyPresetState(p.state, p.name);
        this._syncCurveToGpu();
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
      el.addEventListener('click', () => this.activateRollFrame(idx));
      list.appendChild(el);
    });
  }

  activateRollFrame(idx) {
    if (idx < 0 || idx >= this.rollFrames.length) return;
    this.activeFrameIdx = idx;
    const f = this.rollFrames[idx];
    if (f.is16Bit && f.floatRgba) this.engine.uploadSourceFloat16Bit(f.floatRgba, f.width, f.height, Boolean(f.isLinear));
    else this.engine.uploadSourceImage(f.element);

    const exifStr = formatExifSummary(f.exif);
    const exifEl = $('exifBadge');
    if (exifStr) { exifEl.textContent = exifStr; exifEl.style.display = 'inline-block'; }
    else { exifEl.style.display = 'none'; }

    this.store.state = JSON.parse(JSON.stringify(f.state));
    this._syncCurveToGpu();
    this.store._emit();
    this._renderFilmstrip();
    this.stockBrowser.invalidateThumbnails();
    if (this.refPanel.refSourceData) this.refPanel.recomputeRefLutAsync();
  }

  async _handlePhotoFiles(files) {
    let added = 0;
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xmp')) {
        const { name, patch } = parseLightroomXmp(await file.text());
        this.store.patch(patch, `XMP: ${name}`);
        this.showToast(`Applied XMP: ${name}`);
        continue;
      }
      if (lower.endsWith('.cube')) {
        const { title, size, floatRgba } = parseCubeFile(await file.text());
        this.engine.activateCustomCubeLut(size, floatRgba, title);
        this.store.patch({ filmMode: 'custom', filmEnabled: true, customCubeName: title, filmStrength: 100 }, `LUT: ${title}`);
        this.showToast(`Loaded .CUBE LUT: ${title}`);
        continue;
      }
      try {
        const loaded = await loadImageFile(file);
        const frame = { id: `frm_${Date.now()}_${added}`, ...loaded, state: JSON.parse(JSON.stringify(this.store.state)) };
        if (this.rollFrames.length === 1 && this.rollFrames[0].id === 'startup_chart') {
          this.rollFrames = [frame]; this.activeFrameIdx = 0;
        } else {
          this.rollFrames.push(frame); this.activeFrameIdx = this.rollFrames.length - 1;
        }
        added++;
      } catch (err) { this.showToast(err.message); }
    }
    if (added > 0) {
      this.activateRollFrame(this.activeFrameIdx);
      const cur = this.rollFrames[this.activeFrameIdx];
      this.showToast(`Loaded ${cur.name} (${cur.width}x${cur.height}${cur.is16Bit ? ' · True 16-bit' : ''})`);
    }
  }

  _syncControlsFromState(snap) {
    if (!snap.filmEnabled || snap.filmMode === 'none') {
      $('activeStockTitle').textContent = 'Pure Original Identity';
      $('activeStockBadge').textContent = snap.isPureIdentity ? 'BYPASS' : 'GRADED';
      $('activeStockSub').textContent = snap.refEnabled ? `POST-LUT OKLAB REF (${snap.refName || 'REF'})` : 'LINEAR RGB · 16-BIT 33^3 TETRAHEDRAL READY';
    } else if (snap.filmMode === 'analog' && this.manifest?.stocks[snap.analogStockIndex]) {
      const st = this.manifest.stocks[snap.analogStockIndex];
      $('activeStockTitle').textContent = st.name;
      $('activeStockBadge').textContent = st.process;
      $('activeStockSub').textContent = `ISO ${st.iso} · ${snap.calibMode === 'authentic' ? snap.scannerProfile.toUpperCase() : 'STRICT NEUTRAL'} · 16-BIT`;
    } else if (snap.filmMode === 'fuji') {
      const sim = FujiSimulationEngine.FUJI_SIMULATIONS[snap.fujiSimId];
      const rec = FujiSimulationEngine.FUJI_RECIPES.find((r) => r.id === snap.fujiRecipeId);
      $('activeStockTitle').textContent = rec ? rec.name : (sim ? sim.name : 'Fujifilm X-T6');
      $('activeStockBadge').textContent = 'X-PROC 6';
      $('activeStockSub').textContent = `${sim?.name.toUpperCase() || ''} · DR${snap.fujiDr} · WB R${snap.fujiWbShiftR >= 0 ? '+' : ''}${snap.fujiWbShiftR}/B${snap.fujiWbShiftB >= 0 ? '+' : ''}${snap.fujiWbShiftB}`;
    } else if (snap.filmMode === 'custom') {
      $('activeStockTitle').textContent = snap.customCubeName || 'Custom .CUBE LUT';
      $('activeStockBadge').textContent = `${this.engine.filmLutDim}^3 CUBE`;
      $('activeStockSub').textContent = 'USER IMPORTED 3D LUT · 16F TETRAHEDRAL GPU';
    }

    $('btnUndo').disabled = !this.store.canUndo();
    $('btnRedo').disabled = !this.store.canRedo();
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === snap.viewMode));
    $('btnZebra').classList.toggle('active', snap.zebraEnabled);
    $('btnFalseColor').classList.toggle('active', snap.falseColorEnabled);
    $('btnWbPicker').classList.toggle('active', snap.activeTool === 'wb_picker');
    $('btnNegPicker').classList.toggle('active', snap.activeTool === 'neg_picker');
    $('btnPeekOriginal').classList.toggle('active', snap.peekOriginal);
    $('btnSnapCompare').classList.toggle('active', Boolean(snap.compareSnapshot && this.engine.hasSnapshot));

    $('paneLabels').classList.toggle('visible', snap.viewMode === 'compare3');
    $('paneBadgeLeft').textContent = (snap.compareSnapshot && this.engine.hasSnapshot) ? 'SNAPSHOT A' : 'BEFORE (ORIGINAL)';
    $('paneBadgeRef').style.display = this.engine.hasRefTex ? 'inline-block' : 'none';

    for (const [elId, key, , fmt] of this._sliderDefs) {
      if ($(elId)) $(elId).value = snap[key];
      if ($(`val_${key}`)) $(`val_${key}`).textContent = fmt(snap[key]);
    }

    $('chkRefEnabled').checked = snap.refEnabled;
    $('chkRefProtectSkin').checked = snap.refProtectSkin;
    $('rng_refLumStrength').value = Math.round(snap.refLumStrength * 100);
    $('val_refLumStrength').textContent = `${Math.round(snap.refLumStrength * 100)}%`;
    $('rng_refChromaStrength').value = Math.round(snap.refChromaStrength * 100);
    $('val_refChromaStrength').textContent = `${Math.round(snap.refChromaStrength * 100)}%`;

    $('chkNegInvert').checked = snap.negInvert;
    $('chkHalEnabled').checked = snap.halEnabled;
    $('chkBloomEnabled').checked = snap.bloomEnabled;
    $('chkGrainEnabled').checked = snap.grainEnabled;
    $('chkDateStamp').checked = Boolean(snap.dateStampEnabled);

    const syncSeg = (id, val) => $(id).querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.val) === val));
    syncSeg('segColorChrome', snap.colorChrome);
    syncSeg('segFxBlue', snap.fxBlue);
    syncSeg('segFujiDr', snap.fujiDr);

    const fmtPt = (v) => `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}`;
    $('val_labY').textContent = fmtPt(snap.labY);
    $('val_labM').textContent = fmtPt(snap.labM);
    $('val_labC').textContent = fmtPt(snap.labC);
    $('val_labD').textContent = fmtPt(snap.labD);

    $('rng_liftL').value = Math.round(snap.wheelLift[2] * 100); $('val_liftL').textContent = Math.round(snap.wheelLift[2] * 100);
    $('rng_gammaL').value = Math.round(snap.wheelGamma[2] * 100); $('val_gammaL').textContent = Math.round(snap.wheelGamma[2] * 100);
    $('rng_gainL').value = Math.round(snap.wheelGain[2] * 100); $('val_gainL').textContent = Math.round(snap.wheelGain[2] * 100);

    $('gateFormatSelect').value = snap.gateFormatId || 'full35';
    $('gateAspectSelect').value = String(snap.gateAspect);
    $('borderStyleSelect').value = String(snap.borderStyle);
    $('matteSelect').value = snap.mattePreset;
    $('colorSpaceSelect').value = snap.colorSpace || 'srgb';

    this._syncHslSliders();
    this.wheels2D.draw(snap);
    this.maskCtrl.syncPanel(snap);
    this.stockBrowser.syncControls(snap);
  }

  _syncHslSliders() {
    const b = this.activeHslBand;
    const [h, s, l] = [this.store.state.hslHue[b], this.store.state.hslSat[b], this.store.state.hslLum[b]].map((v) => Math.round(v * 100));
    $('rng_hslHue').value = h; $('val_hslHue').textContent = h;
    $('rng_hslSat').value = s; $('val_hslSat').textContent = s;
    $('rng_hslLum').value = l; $('val_hslLum').textContent = l;
  }

  _buildCommandList() {
    const cmds = [];
    for (const st of (this.manifest?.stocks || [])) {
      cmds.push({ title: st.name, group: `Analog ${st.process}`, keywords: `${st.brand} ${st.category} ${st.iso}`, run: () => this.store.selectAnalogStock(st) });
    }
    for (const rec of FujiSimulationEngine.FUJI_RECIPES) {
      cmds.push({ title: rec.name, group: 'Fuji X-T6 Recipe', keywords: `${rec.sim} ${rec.tag}`, run: () => this.store.selectFujiRecipe(rec) });
    }
    cmds.push(
      { title: 'View: Single Master Loupe [D]', group: 'View', run: () => this.store.patch({ viewMode: 'loupe' }) },
      { title: 'View: Split-Wipe Before / After [Y]', group: 'View', run: () => this.store.patch({ viewMode: 'split' }) },
      { title: 'View: 3-Pane Before / After / Reference [R]', group: 'View', run: () => this.store.patch({ viewMode: 'compare3' }) },
      { title: 'Diagnostics: Toggle Ansel Adams Zone False Color [F]', group: 'View', run: () => this.store.patch({ falseColorEnabled: !this.store.state.falseColorEnabled }) },
      { title: 'Mask: Add Radial Dodge/Burn Mask', group: 'Masks', run: () => this.store.addLocalMask('radial') },
      { title: 'Mask: Add Linear Graduated ND', group: 'Masks', run: () => this.store.addLocalMask('linear') },
      { title: 'Export: 16-bit Uncompressed RGB .TIFF Master', group: 'Export', run: () => runMasteringExport(this, 'tiff16') },
      { title: 'Export: 1:1 GPU 65^3 Master .CUBE LUT', group: 'Export', run: () => runMasteringExport(this, 'cube65') },
      { title: 'Export: HaldCLUT Level 8 (64^3 PNG)', group: 'Export', run: () => runMasteringExport(this, 'hald8') },
      { title: 'Export: Adobe Lightroom Preset (.XMP)', group: 'Export', run: () => runMasteringExport(this, 'xmp') },
      { title: 'Diagnostics: Run WebGL2 GPU Colorimetric QA Audit v3.0', group: 'QA', keywords: 'deltaE test audit verify', run: () => this.openGpuQaAuditModal() }
    );
    return cmds;
  }
}

new AnalogLabApp().init();
