/**
 * AnalogLab Reactive Studio State Store (v3.0 Reference Mastering)
 * - Single source of truth for 16-bit film stocks, Lab Scanner/Paper/Push-Pull chemistry,
 *   Physical Film Gate mm optics, Fujifilm X-T6, Post-LUT Ref Match, Local Masks & Curves
 * - Guaranteed Pure Identity check (Reset -> 0.0 delta vs original)
 * - Undo/Redo history stack + LocalStorage preset persistence
 * - Non-clobbering Reference Match isolation (loading Ref NEVER overwrites film stock!)
 */

import FujiSimulationEngine from '../color-science/fujiSimulation.js';
import { getRecommendedScannerForStock } from '../color-science/labPhysics.js';

export function createDefaultMask(type = 'radial', idx = 1) {
  const names = {
    radial: `Radial Dodge/Burn ${idx}`,
    linear: `Graduated ND ${idx}`,
    luma: `Luminance Range ${idx}`,
    skin: `Portrait Skin Mask ${idx}`
  };
  const defaultGeom = type === 'linear'
    ? [0.5, 0.18, 0.5, 0.62]
    : [0.5, 0.5, 0.34, 0.34];
  return {
    id: `msk_${Date.now()}_${idx}`,
    name: names[type] || `Mask ${idx}`,
    type,
    enabled: true,
    geom: defaultGeom,
    feather: 0.45,
    invert: false,
    exposure: 0,
    temp: 0,
    tint: 0,
    contrast: 0,
    saturation: 0,
    softness: 0,
    rangeCenter: 0.65,
    rangeWidth: 0.25
  };
}

export function createDefaultState() {
  return {
    // Film & Simulation Mode: 'none' | 'analog' | 'fuji' | 'custom'
    filmMode: 'none',
    filmEnabled: false,
    analogStockIndex: 0,
    fujiSimId: 'forte_chrome',
    fujiRecipeId: null,
    customCubeName: null,
    filmStrength: 100,
    autoPairStockPhysics: true,

    // Phase 1: Lab Calibration, Scanner/Paper Profiles & Push/Pull Chemistry
    calibMode: 'neutral',       // 'neutral' | 'authentic'
    scannerProfile: 'bypass',   // 'bypass' | 'frontier' | 'noritsu' | 'flextight' | 'kodak2383' | 'ilford_mg'
    pushPullEv: 0,              // -2.0 .. +3.0 EV stops

    // Phase 2: Physical Film Gate Millimeters & Multi-Scale Optics
    gateFormatId: 'full35',     // 'full35' | 'half35' | 'cine8' | 'xpan' | 'mf645' | 'mf67' | 'lf45'
    proMist: 0,                 // 0 .. 100 (Black Pro-Mist Diffusion)
    dirClarity: 0,              // -100 .. +100 (Chemical DIR Eberhard Micro-Contrast)
    rotateDeg: 0,               // -45 .. +45 (Horizon Straightening)
    dateStampEnabled: false,    // 90s Quartz LED Date Stamp on Export
    colorSpace: 'srgb',         // 'srgb' | 'display-p3'

    // Fujifilm X-Processor 6 Controls
    fujiDr: 100,                // 100 | 200 | 400
    fujiWbShiftR: 0,            // -9 .. +9
    fujiWbShiftB: 0,            // -9 .. +9
    fujiHiTone: 0,              // -2 .. +4
    fujiShTone: 0,              // -2 .. +4
    fujiColor: 0,               // -4 .. +4
    colorChrome: 0,             // 0=Off, 1=Weak, 2=Strong
    fxBlue: 0,                  // 0=Off, 1=Weak, 2=Strong

    // Phase 3: Reference Image Optimal Transport ("Ref Match" — AGENTS.md Law 3)
    refEnabled: false,
    refLumStrength: 0.55,
    refChromaStrength: 0.90,
    refProtectSkin: true,
    refName: null,
    refPalette: [],             // K=6 dominant swatches [{r,g,b,w}]
    refDeltaE: null,            // Live post-GPU 6-zone CIEDE2000 object
    refRecommendations: [],     // Top-3 Auto-Stock matches [{stockIndex, name, badge, deltaE00, matchPct}]

    // Basic WB (Bradford CAT) & Zone Tone
    temp: 0,                    // -100 .. +100
    tint: 0,                    // -100 .. +100
    exposure: 0,                // -3.0 .. +3.0 EV
    contrast: 0,                // -100 .. +100
    highlights: 0,              // -100 .. +100
    shadows: 0,                 // -100 .. +100
    whites: 0,                  // -100 .. +100
    blacks: 0,                  // -100 .. +100
    hiReconstruct: 0,           // 0 .. 100
    colorDensity: 100,          // 50 .. 150 (100 = neutral)
    vibrance: 0,                // -100 .. +100
    saturation: 0,              // -100 .. +100

    // DSLR Film Negative Inverter
    negInvert: false,
    negBaseRgb: [0.78, 0.44, 0.24],

    // Optics: Halation, Bloom, Tri-Pack MTF, Vignette & Grain
    halEnabled: false,
    halAmp: 0,                  // 0 .. 100
    halThreshold: 0.76,         // 0.45 .. 0.95
    halRadius: 1.0,             // 0.5 .. 2.0
    halHue: 22,                 // 0 .. 60
    bloomEnabled: false,
    bloomAmp: 0,                // 0 .. 100
    mtfSoftness: 0,             // 0 .. 100
    vignette: 0,                // 0 .. 100
    grainEnabled: false,
    grainAmt: 0,                // 0 .. 100
    grainSize: 26,              // 0 .. 100
    grainRough: 35,             // 0 .. 100
    grainSeed: 1,

    // Lab Scanner Operator Y / M / C / D Printer Lights (-5 .. +5)
    labY: 0,
    labM: 0,
    labC: 0,
    labD: 0,

    // 3-Way Log Color Wheels ([a, b, L])
    wheelLift: [0, 0, 0],
    wheelGamma: [0, 0, 0],
    wheelGain: [0, 0, 0],

    // 8-Band OKLCh Color Mixer
    hslEnabled: false,
    hslHue: [0, 0, 0, 0, 0, 0, 0, 0],
    hslSat: [0, 0, 0, 0, 0, 0, 0, 0],
    hslLum: [0, 0, 0, 0, 0, 0, 0, 0],

    // 1024-pt Spline Tone Curve Control Points
    curveEnabled: false,
    curveChannel: 'master',
    curvePoints: {
      master: [[0, 0], [1, 1]],
      r: [[0, 0], [1, 1]],
      g: [[0, 0], [1, 1]],
      b: [[0, 0], [1, 1]]
    },

    // Phase 4: Local Darkroom Masks (up to 4 simultaneous real-time GPU masks)
    masks: [],
    activeMaskIdx: -1,
    showMaskGuides: true,

    // Presentation, Diagnostics, Snapshots & Interactive Eyedroppers
    viewMode: 'loupe',          // 'loupe' | 'split' | 'compare3'
    splitPos: 0.5,
    peekOriginal: false,
    bypass: false,
    zebraEnabled: false,
    falseColorEnabled: false,
    compareSnapshot: false,
    snapshotLabel: null,
    activeTool: 'none',         // 'none' | 'wb_picker' | 'neg_picker'
    gateAspect: 0,
    borderStyle: 0,
    mattePreset: 'charcoal',

    // v46 Master Modular Extensions (Dual UI Mode, Master Intensity, Darkroom Chemistry & Portrait Finish)
    masterIntensity: 100,       // 0 .. 150% overall look blend/extrapolation
    wrattenFilter: 'none',      // 'none' | 'yellow8' | 'orange16' | 'red25' | 'green58' | 'blue47'
    bwDeveloper: 'none',        // 'none' | 'd76' | 'hc110' | 'rodinal'
    preFlash: 0,                // 0 .. 100 (Enlarger Zone I/II shadow veil flash)
    hkBrilliance: 0,            // 0 .. 100 (Helmholtz-Kohlrausch reversal slide vibrancy)
    grainModel: 'cellular',     // 'cellular' | 'silver'
    skinProtect: 0,             // 0 .. 100 (Global skin hue guard & gentle portrait polish)
    portraitFill: 0,            // 0 .. 100 (3D portrait center fill light in Linear RGB)
    xenonFlash: 0,              // 0 .. 100 (Point-and-shoot inverse-square Xenon flash)
    flashWarmth: 0,             // -50 .. +50
    moduleBypass: {}            // Per-module temporary eye bypass flags
  };
}

export function checkIsPureIdentity(s) {
  if ((s.masterIntensity ?? 100) <= 0.001) return true;
  if (s.filmEnabled && s.filmStrength > 0) return false;
  if (s.refEnabled && (s.refLumStrength > 0 || s.refChromaStrength > 0)) return false;
  if (s.negInvert || s.curveEnabled || s.hslEnabled) return false;
  if (s.halEnabled && s.halAmp > 0) return false;
  if (s.bloomEnabled && s.bloomAmp > 0) return false;
  if (s.grainEnabled && s.grainAmt > 0) return false;
  if (s.colorChrome > 0 || s.fxBlue > 0 || s.fujiDr > 100) return false;
  if (Math.abs(s.colorDensity - 100) > 1e-4) return false;
  if (s.calibMode === 'authentic' || (s.scannerProfile && s.scannerProfile !== 'bypass')) return false;
  if (s.wrattenFilter && s.wrattenFilter !== 'none') return false;
  if (s.bwDeveloper && s.bwDeveloper !== 'none') return false;

  const zeroScalars = [
    s.temp, s.tint, s.exposure, s.contrast, s.highlights, s.shadows,
    s.whites, s.blacks, s.hiReconstruct, s.vibrance, s.saturation,
    s.mtfSoftness, s.vignette, s.labY, s.labM, s.labC, s.labD,
    s.fujiWbShiftR, s.fujiWbShiftB, s.fujiHiTone, s.fujiShTone, s.fujiColor,
    s.pushPullEv || 0, s.proMist || 0, s.dirClarity || 0, s.rotateDeg || 0,
    s.preFlash || 0, s.hkBrilliance || 0, s.skinProtect || 0,
    s.portraitFill || 0, s.xenonFlash || 0
  ];
  for (const v of zeroScalars) {
    if (Math.abs(v) > 1e-4) return false;
  }
  for (const arr of [s.wheelLift, s.wheelGamma, s.wheelGain]) {
    if (Math.abs(arr[0]) + Math.abs(arr[1]) + Math.abs(arr[2]) > 1e-4) return false;
  }
  if (Array.isArray(s.masks)) {
    for (const m of s.masks) {
      if (m && m.enabled) {
        const mag = Math.abs(m.exposure || 0) + Math.abs(m.temp || 0) + Math.abs(m.tint || 0) +
          Math.abs(m.contrast || 0) + Math.abs(m.saturation || 0) + Math.abs(m.softness || 0);
        if (mag > 1e-4) return false;
      }
    }
  }
  return true;
}

export function bakeCurveChannel(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const out = new Float32Array(256);
  if (n < 2) {
    for (let i = 0; i < 256; i++) out[i] = i / 255;
    return out;
  }
  const h = new Float64Array(n - 1);
  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-5, pts[i + 1][0] - pts[i][0]);
    d[i] = (pts[i + 1][1] - pts[i][1]) / h[i];
  }
  const m = new Float64Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = (d[i - 1] * d[i] <= 0) ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  }
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= pts[0][0]) { out[i] = Math.min(1, Math.max(0, pts[0][1])); continue; }
    if (x >= pts[n - 1][0]) { out[i] = Math.min(1, Math.max(0, pts[n - 1][1])); continue; }
    let seg = 0;
    while (seg < n - 2 && x > pts[seg + 1][0]) seg++;
    const t = (x - pts[seg][0]) / h[seg];
    const t2 = t * t, t3 = t2 * t;
    const val = (2 * t3 - 3 * t2 + 1) * pts[seg][1]
      + (t3 - 2 * t2 + t) * h[seg] * m[seg]
      + (-2 * t3 + 3 * t2) * pts[seg + 1][1]
      + (t3 - t2) * h[seg] * m[seg + 1];
    out[i] = Math.min(1, Math.max(0, val));
  }
  return out;
}

export function bakeAllToneCurvesRgba(curvePoints) {
  const cm = bakeCurveChannel(curvePoints.master);
  const cr = bakeCurveChannel(curvePoints.r);
  const cg = bakeCurveChannel(curvePoints.g);
  const cb = bakeCurveChannel(curvePoints.b);
  const rgba = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    rgba[i * 4] = cm[i];
    rgba[i * 4 + 1] = cr[i];
    rgba[i * 4 + 2] = cg[i];
    rgba[i * 4 + 3] = cb[i];
  }
  return rgba;
}

const STORAGE_KEY_PRESETS = 'analoglab_studio_v3_presets';
const STORAGE_KEY_UI_MODE = 'analoglab_ui_mode';

export const MODULE_DEFAULT_FIELDS = {
  basic: ['temp', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'hiReconstruct', 'dirClarity', 'colorDensity', 'vibrance', 'saturation', 'negInvert', 'negBaseRgb'],
  optics: ['gateFormatId', 'halEnabled', 'halAmp', 'halThreshold', 'halRadius', 'halHue', 'bloomEnabled', 'bloomAmp', 'proMist', 'mtfSoftness', 'vignette', 'grainEnabled', 'grainAmt', 'grainSize', 'grainRough', 'grainModel'],
  chemistry: ['wrattenFilter', 'bwDeveloper', 'preFlash', 'hkBrilliance', 'skinProtect', 'portraitFill', 'xenonFlash', 'flashWarmth'],
  masks: ['masks', 'activeMaskIdx'],
  wheels: ['wheelLift', 'wheelGamma', 'wheelGain', 'labY', 'labM', 'labC', 'labD'],
  curve: ['curveEnabled', 'curvePoints'],
  hsl: ['hslEnabled', 'hslHue', 'hslSat', 'hslLum'],
  crop: ['rotateDeg', 'gateAspect', 'borderStyle', 'dateStampEnabled']
};

export function isModuleModified(state, modKey) {
  const def = createDefaultState();
  const keys = MODULE_DEFAULT_FIELDS[modKey];
  if (!keys) return false;
  for (const k of keys) {
    if (JSON.stringify(state[k]) !== JSON.stringify(def[k])) return true;
  }
  return false;
}

export class StudioStore {
  constructor() {
    this.state = createDefaultState();
    this.uiMode = this._loadUiMode();
    this.listeners = new Set();
    this.history = [];
    this.historyIndex = -1;
    this.userPresets = this._loadUserPresets();
    this.gradeClipboard = null;
    this.pushHistory('Initial Original');
  }

  _loadUiMode() {
    try {
      if (typeof localStorage === 'undefined') return 'pro';
      const saved = localStorage.getItem(STORAGE_KEY_UI_MODE);
      return saved === 'simple' ? 'simple' : 'pro';
    } catch (_) {
      return 'pro';
    }
  }

  setUiMode(mode) {
    const clean = mode === 'simple' ? 'simple' : 'pro';
    if (this.uiMode === clean) return;
    this.uiMode = clean;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY_UI_MODE, clean);
    } catch (_) {}
    this._emit();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState() {
    return {
      ...this.state,
      uiMode: this.uiMode,
      isPureIdentity: checkIsPureIdentity(this.state)
    };
  }

  patch(partial, recordHistoryLabel = null) {
    Object.assign(this.state, partial);
    if (recordHistoryLabel) this.pushHistory(recordHistoryLabel);
    this._emit();
  }

  toggleModuleBypass(modKey) {
    const next = { ...(this.state.moduleBypass || {}) };
    next[modKey] = !next[modKey];
    this.patch({ moduleBypass: next });
  }

  resetModule(modKey) {
    const keys = MODULE_DEFAULT_FIELDS[modKey];
    if (!keys) return;
    const def = createDefaultState();
    const partial = {};
    for (const k of keys) partial[k] = def[k];
    if (this.state.moduleBypass?.[modKey]) {
      partial.moduleBypass = { ...this.state.moduleBypass, [modKey]: false };
    }
    this.patch(partial, `Reset ${modKey}`);
  }

  reset(keepRefImage = false) {
    const prevRef = keepRefImage
      ? {
          refName: this.state.refName,
          refPalette: this.state.refPalette,
          refDeltaE: this.state.refDeltaE,
          refRecommendations: this.state.refRecommendations
        }
      : {};
    const prevView = {
      viewMode: this.state.viewMode,
      mattePreset: this.state.mattePreset,
      colorSpace: this.state.colorSpace
    };
    this.state = { ...createDefaultState(), ...prevRef, ...prevView };
    this.pushHistory('Reset to Pure Original');
    this._emit();
  }

  selectAnalogStock(stockObj) {
    const next = {
      filmMode: 'analog',
      filmEnabled: true,
      analogStockIndex: stockObj.index,
      fujiRecipeId: null,
      filmStrength: 100,
      fujiDr: 100,
      fujiWbShiftR: 0,
      fujiWbShiftB: 0,
      fujiHiTone: 0,
      fujiShTone: 0,
      fujiColor: 0,
      colorChrome: 0,
      fxBlue: 0
    };
    if (this.state.autoPairStockPhysics) {
      if (stockObj.grain) {
        next.grainEnabled = true;
        next.grainAmt = stockObj.grain.amount;
        next.grainSize = stockObj.grain.size;
        next.grainRough = stockObj.grain.roughness;
      }
      if (stockObj.halation) {
        next.halEnabled = Boolean(stockObj.halation.enabled);
        next.halAmp = stockObj.halation.enabled ? stockObj.halation.amplitude : 0;
        next.halThreshold = stockObj.halation.threshold;
        next.halRadius = stockObj.halation.radius;
        next.halHue = stockObj.halation.hue;
      }
      if (this.state.calibMode === 'authentic') {
        next.scannerProfile = getRecommendedScannerForStock(stockObj);
      }
    }
    this.patch(next, `Stock: ${stockObj.name}`);
  }

  selectFujiSimulation(simId) {
    const spec = FujiSimulationEngine.FUJI_SIMULATIONS[simId];
    if (!spec) return;
    this.patch({
      filmMode: 'fuji',
      filmEnabled: true,
      fujiSimId: simId,
      fujiRecipeId: null,
      filmStrength: 100,
      halEnabled: false,
      halAmp: 0
    }, `Fuji Sim: ${spec.name}`);
  }

  selectFujiRecipe(recipe) {
    const p = recipe.params;
    const grainCfg = FujiSimulationEngine.FUJI_GRAIN_PRESETS[p.grain] || FujiSimulationEngine.FUJI_GRAIN_PRESETS.off;
    this.patch({
      filmMode: 'fuji',
      filmEnabled: true,
      fujiSimId: recipe.sim,
      fujiRecipeId: recipe.id,
      filmStrength: 100,
      fujiDr: p.dr,
      fujiWbShiftR: p.wbShiftR,
      fujiWbShiftB: p.wbShiftB,
      fujiHiTone: p.hiTone,
      fujiShTone: p.shTone,
      fujiColor: p.color,
      colorChrome: p.colorChrome,
      fxBlue: p.fxBlue,
      grainEnabled: grainCfg.grainAmt > 0,
      grainAmt: grainCfg.grainAmt,
      grainSize: grainCfg.grainSize,
      grainRough: grainCfg.grainRough,
      halEnabled: false,
      halAmp: 0
    }, `Fuji Recipe: ${recipe.name}`);
  }

  addLocalMask(type = 'radial') {
    if (this.state.masks.length >= 4) return null;
    const m = createDefaultMask(type, this.state.masks.length + 1);
    const masks = [...this.state.masks, m];
    this.patch({ masks, activeMaskIdx: masks.length - 1, showMaskGuides: true }, `Add ${m.name}`);
    return m;
  }

  updateActiveMask(partial, historyLabel = null) {
    const idx = this.state.activeMaskIdx;
    if (idx < 0 || idx >= this.state.masks.length) return;
    const masks = this.state.masks.map((m, i) => (i === idx ? { ...m, ...partial } : m));
    this.patch({ masks }, historyLabel);
  }

  deleteMask(idx) {
    if (idx < 0 || idx >= this.state.masks.length) return;
    const masks = this.state.masks.filter((_, i) => i !== idx);
    const activeMaskIdx = masks.length === 0 ? -1 : Math.min(idx, masks.length - 1);
    this.patch({ masks, activeMaskIdx }, 'Delete Local Mask');
  }

  pushHistory(label) {
    const snap = JSON.parse(JSON.stringify(this.state));
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push({ label, state: snap, ts: Date.now() });
    if (this.history.length > 50) this.history.shift();
    this.historyIndex = this.history.length - 1;
  }

  initFreshHistory(initialState, label = 'Frame Loaded') {
    this.state = { ...createDefaultState(), ...JSON.parse(JSON.stringify(initialState || {})) };
    this.history = [{ label, state: JSON.parse(JSON.stringify(this.state)), ts: Date.now() }];
    this.historyIndex = 0;
    this._emit();
  }

  exportHistoryBundle() {
    return {
      state: JSON.parse(JSON.stringify(this.state)),
      history: JSON.parse(JSON.stringify(this.history)),
      historyIndex: this.historyIndex
    };
  }

  restoreHistoryBundle(bundle) {
    if (!bundle || !bundle.state) return;
    this.state = { ...createDefaultState(), ...JSON.parse(JSON.stringify(bundle.state)) };
    if (Array.isArray(bundle.history) && bundle.history.length > 0) {
      this.history = JSON.parse(JSON.stringify(bundle.history));
      this.historyIndex = Math.max(0, Math.min(this.history.length - 1, bundle.historyIndex ?? (this.history.length - 1)));
    } else {
      this.history = [{ label: 'Restored', state: JSON.parse(JSON.stringify(this.state)), ts: Date.now() }];
      this.historyIndex = 0;
    }
    this._emit();
  }

  copyGradeClipboard() {
    const clone = JSON.parse(JSON.stringify(this.state));
    delete clone.refName;
    delete clone.refPalette;
    delete clone.refDeltaE;
    delete clone.refRecommendations;
    delete clone.viewMode;
    delete clone.splitPos;
    delete clone.compareSnapshot;
    delete clone.snapshotLabel;
    delete clone.activeTool;
    this.gradeClipboard = clone;
    return clone;
  }

  pasteGradeClipboard() {
    if (!this.gradeClipboard) return false;
    this.applyPresetState(this.gradeClipboard, 'Paste Grade');
    return true;
  }

  canUndo() { return this.historyIndex > 0; }
  canRedo() { return this.historyIndex < this.history.length - 1; }

  undo() {
    if (!this.canUndo()) return false;
    this.historyIndex--;
    this.state = JSON.parse(JSON.stringify(this.history[this.historyIndex].state));
    this._emit();
    return true;
  }

  redo() {
    if (!this.canRedo()) return false;
    this.historyIndex++;
    this.state = JSON.parse(JSON.stringify(this.history[this.historyIndex].state));
    this._emit();
    return true;
  }

  saveUserPreset(name) {
    const clean = String(name || '').trim().slice(0, 80);
    if (!clean) return null;
    const preset = {
      id: `usr_${Date.now()}`,
      name: clean,
      savedAt: new Date().toISOString(),
      state: JSON.parse(JSON.stringify(this.state))
    };
    this.userPresets.unshift(preset);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY_PRESETS, JSON.stringify(this.userPresets));
    } catch (_) {}
    this._emit();
    return preset;
  }

  deleteUserPreset(id) {
    this.userPresets = this.userPresets.filter((p) => p.id !== id);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY_PRESETS, JSON.stringify(this.userPresets));
    } catch (_) {}
    this._emit();
  }

  applyPresetState(presetState, label = 'Preset') {
    const merged = { ...createDefaultState(), ...JSON.parse(JSON.stringify(presetState)) };
    merged.refName = this.state.refName;
    merged.refPalette = this.state.refPalette;
    merged.refRecommendations = this.state.refRecommendations;
    merged.viewMode = this.state.viewMode;
    this.state = merged;
    this.pushHistory(`Preset: ${label}`);
    this._emit();
  }

  _loadUserPresets() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(STORAGE_KEY_PRESETS) || localStorage.getItem('analoglab_studio_v2_presets');
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  _emit() {
    const snapshot = this.getState();
    for (const fn of this.listeners) fn(snapshot);
  }
}
