/**
 * AnalogLab Simple Mode Controller (Beginner-Friendly Guided Studio)
 * Shares the exact same StudioStore and 16-bit Linear WebGL2 GPU Engine as Pro Studio Mode
 * so switching Simple <-> Pro (Shift+Tab) preserves 100% of active grades seamlessly.
 */

import FujiSimulationEngine from '../color-science/fujiSimulation.js';
import { escapeHtml } from './domSafe.js';
import { runMasteringExport } from './exportController.js';

const POPULAR_LOOKS = [
  { label: 'Portra 400',     sub: 'Warm Skin',     kind: 'analog', slug: 'kodak_portra_400', accent: '#e09f67' },
  { label: 'Gold 200',       sub: 'Sunny Golden',  kind: 'analog', slug: 'kodak_gold_200',   accent: '#eab308' },
  { label: 'CineStill 800T', sub: 'Neon Night',    kind: 'analog', slug: 'cinestill_800t',   accent: '#38bdf8' },
  { label: 'Classic Cuban',  sub: 'X-T6 Vintage',  kind: 'fuji',   id:   'classic_cuban_neg',accent: '#d97706' },
  { label: 'Forte Chrome',   sub: 'Rich Slide',    kind: 'fuji',   id:   'forte_chrome',     accent: '#f43f5e' },
  { label: 'Velvia 50',      sub: 'Vivid Landscape',kind: 'analog', slug: 'fuji_velvia_50',   accent: '#10b981' },
  { label: 'Ilford HP5',     sub: 'Classic B&W',   kind: 'analog', slug: 'ilford_hp5_plus_400', accent: '#9ca3af' },
  { label: 'Polaroid 600',   sub: 'Instant Fade',  kind: 'analog', slug: 'polaroid_600',     accent: '#a78bfa' }
];

export class SimpleModeController {
  constructor(app) {
    this.app = app;
    this.store = app.store;
    this._sliderBindings = [
      ['srng_masterIntensity', 'masterIntensity', 100, (v) => `${Math.round(v)}%`],
      ['srng_filmStrength',    'filmStrength',    100, (v) => `${Math.round(v)}%`],
      ['srng_exposure',        'exposure',          0, (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}`],
      ['srng_contrast',        'contrast',          0, (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`],
      ['srng_highlights',      'highlights',        0, (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`],
      ['srng_shadows',         'shadows',           0, (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`],
      ['srng_temp',            'temp',              0, (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`],
      ['srng_vibrance',        'vibrance',          0, (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`],
      ['srng_skinProtect',     'skinProtect',       0, (v) => `${Math.round(v)}%`],
      ['srng_portraitFill',    'portraitFill',      0, (v) => `${Math.round(v)}%`],
      ['srng_xenonFlash',      'xenonFlash',        0, (v) => `${Math.round(v)}%`],
      ['srng_grainAmt',        'grainAmt',          0, (v) => `${Math.round(v)}%`],
      ['srng_halAmp',          'halAmp',            0, (v) => `${Math.round(v)}%`],
      ['srng_proMist',         'proMist',           0, (v) => `${Math.round(v)}%`]
    ];
    this._bindControls();
  }

  _bindControls() {
    const $ = (id) => document.getElementById(id);

    for (const [elId, key, defVal] of this._sliderBindings) {
      const el = $(elId);
      if (!el) continue;
      el.addEventListener('input', () => {
        const val = Number(el.value);
        const patch = { [key]: val };
        if (key === 'halAmp' && val > 0 && !this.store.state.halEnabled) patch.halEnabled = true;
        if (key === 'grainAmt' && val > 0 && !this.store.state.grainEnabled) patch.grainEnabled = true;
        this.store.patch(patch);
      });
      el.addEventListener('change', () => this.store.pushHistory(`Adjust ${key}`));
      el.addEventListener('dblclick', () => this.store.patch({ [key]: defVal }, `Reset ${key}`));
    }

    // Simple One-Slider Reference Match (scales Lum 0.55 & Chroma 0.90 proportionally!)
    const simpleRef = $('srng_refMatchCombined');
    if (simpleRef) {
      simpleRef.addEventListener('input', () => {
        const ratio = Number(simpleRef.value) / 100;
        this.store.patch({
          refLumStrength: Math.round(ratio * 55) / 100,
          refChromaStrength: Math.round(ratio * 90) / 100
        });
        this.app.refPanel?.refreshPreviewDeltaE();
      });
      simpleRef.addEventListener('change', () => this.store.pushHistory('Simple Ref Match Strength'));
      simpleRef.addEventListener('dblclick', () => {
        this.store.patch({ refLumStrength: 0.55, refChromaStrength: 0.90 }, 'Reset Ref Match');
        this.app.refPanel?.refreshPreviewDeltaE();
      });
    }

    $('schk_dateStamp')?.addEventListener('change', (e) => {
      this.store.patch({ dateStampEnabled: e.target.checked }, 'Toggle Date Stamp');
    });

    $('sAspectPills')?.querySelectorAll('[data-saspect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.store.patch({ gateAspect: Number(btn.dataset.saspect) }, 'Aspect Crop');
      });
    });

    $('sBorderPills')?.querySelectorAll('[data-sborder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.store.patch({ borderStyle: Number(btn.dataset.sborder) }, 'Film Frame');
      });
    });

    $('btnSimpleSaveJpg')?.addEventListener('click', () => {
      runMasteringExport(this.app, 'jpeg').catch((err) => this.app.showToast(`Save failed: ${err.message}`));
    });
    $('btnSimpleSavePng')?.addEventListener('click', () => {
      runMasteringExport(this.app, 'png8').catch((err) => this.app.showToast(`Save failed: ${err.message}`));
    });
    $('btnSimpleMoreFormats')?.addEventListener('click', () => {
      this.app.openExportStudioModal();
    });
    $('btnSimpleClearLook')?.addEventListener('click', () => {
      this.store.patch({ filmMode: 'none', filmEnabled: false, fujiRecipeId: null }, 'Clear Film Look');
    });
  }

  renderPopularLooks(manifest) {
    const grid = document.getElementById('simplePopularGrid');
    if (!grid) return;
    grid.innerHTML = '';

    for (const item of POPULAR_LOOKS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'popular-look-card';
      btn.dataset.kind = item.kind;
      btn.dataset.key = item.slug || item.id;
      btn.innerHTML = `
        <span class="popular-dot" style="background:${escapeHtml(item.accent)};"></span>
        <span class="popular-title">${escapeHtml(item.label)}</span>
        <span class="popular-sub">${escapeHtml(item.sub)}</span>
      `;
      btn.addEventListener('click', () => {
        if (item.kind === 'analog') {
          const stock = manifest?.stocks?.find((s) => s.slug === item.slug);
          if (stock) this.store.selectAnalogStock(stock);
        } else {
          const rec = FujiSimulationEngine.FUJI_RECIPES.find((r) => r.id === item.id);
          if (rec) this.store.selectFujiRecipe(rec);
          else this.store.selectFujiSimulation(item.id);
        }
      });
      grid.appendChild(btn);
    }
    this.syncControls(this.store.getState());
  }

  syncControls(snap) {
    const $ = (id) => document.getElementById(id);
    for (const [elId, key, , fmt] of this._sliderBindings) {
      const el = $(elId);
      if (el) el.value = snap[key] ?? 0;
      const valEl = $(`sval_${key}`);
      if (valEl) valEl.textContent = fmt(snap[key] ?? 0);
    }

    const combinedPct = Math.round(((snap.refChromaStrength || 0) / 0.90) * 100);
    if ($('srng_refMatchCombined')) $('srng_refMatchCombined').value = Math.min(120, Math.max(0, combinedPct));
    if ($('sval_refMatchCombined')) $('sval_refMatchCombined').textContent = `${Math.min(120, Math.max(0, combinedPct))}%`;
    if ($('schk_dateStamp')) $('schk_dateStamp').checked = Boolean(snap.dateStampEnabled);

    $('sAspectPills')?.querySelectorAll('[data-saspect]').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.saspect) - (snap.gateAspect || 0)) < 0.01);
    });
    $('sBorderPills')?.querySelectorAll('[data-sborder]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.sborder) === (snap.borderStyle || 0));
    });

    const grid = $('simplePopularGrid');
    if (grid) {
      const activeStockSlug = (snap.filmEnabled && snap.filmMode === 'analog' && this.app.manifest?.stocks?.[snap.analogStockIndex])
        ? this.app.manifest.stocks[snap.analogStockIndex].slug
        : null;
      const activeFujiKey = (snap.filmEnabled && snap.filmMode === 'fuji')
        ? (snap.fujiRecipeId || snap.fujiSimId)
        : null;
      grid.querySelectorAll('.popular-look-card').forEach((card) => {
        const match = (card.dataset.kind === 'analog' && card.dataset.key === activeStockSlug) ||
                      (card.dataset.kind === 'fuji' && card.dataset.key === activeFujiKey);
        card.classList.toggle('active', Boolean(match));
      });
    }
  }
}
