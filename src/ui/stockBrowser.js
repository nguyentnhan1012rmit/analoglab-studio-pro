/**
 * AnalogLab Studio UI — 51-Stock Analog Browser, Lab Chemistry & Fujifilm X-T6 Lists
 * - Dual Calibration Mode ('neutral' vs 'authentic' minilab paper/shadow chemistry)
 * - Scanner / Print Paper Profile Selector + Push/Pull (-2..+3 EV) Chemistry
 * - Optional Non-Blocking Live GPU 46x30 Photo Mini-Thumbnails across all stocks!
 */

import FujiSimulationEngine from '../color-science/fujiSimulation.js';
import { getRecommendedScannerForStock } from '../color-science/labPhysics.js';
import { createDefaultState } from '../state/store.js';
import { escapeHtml } from './domSafe.js';

export class StockBrowserController {
  constructor(engine, store, getActiveFrame, onRequestRender) {
    this.engine = engine;
    this.store = store;
    this.getActiveFrame = getActiveFrame;
    this.onRequestRender = onRequestRender;

    this.manifest = null;
    this.activeCat = 'all';
    this.liveThumbsEnabled = false;
    this.thumbCache = new Map();
    this._thumbQueue = [];
    this._thumbRaf = 0;
    this._lastRenderSignature = '';

    this._bindControls();
  }

  setManifest(manifest) {
    this.manifest = manifest;
    const allPill = document.querySelector('#stockCatPills [data-cat="all"]');
    if (allPill && manifest?.stocks) {
      allPill.textContent = `All (${manifest.stocks.length})`;
    }
    const search = document.getElementById('stockSearchInput');
    if (search && manifest?.stocks) {
      search.placeholder = `Filter ${manifest.stocks.length} calibrated 16-bit stocks (Portra, Vision3, Velvia, HP5...)`;
    }
    this._lastRenderSignature = '';
    this.renderAnalogList();
  }

  invalidateThumbnails() {
    if (this._thumbRaf) {
      cancelAnimationFrame(this._thumbRaf);
      this._thumbRaf = 0;
    }
    this._thumbQueue = [];
    this._lastRenderSignature = '';
    this.renderAnalogList();
    this.renderFujiLists();
  }

  _bindControls() {
    const $ = (id) => document.getElementById(id);

    $('stockSearchInput')?.addEventListener('input', () => {
      this._lastRenderSignature = '';
      this.renderAnalogList();
    });

    $('stockCatPills')?.querySelectorAll('.cat-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $('stockCatPills').querySelectorAll('.cat-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeCat = pill.dataset.cat;
        this._lastRenderSignature = '';
        this.renderAnalogList();
      });
    });

    $('chkAutoPairPhysics')?.addEventListener('change', (e) => {
      this.store.patch({ autoPairStockPhysics: e.target.checked });
    });

    $('chkLiveStockThumbs')?.addEventListener('change', (e) => {
      this.liveThumbsEnabled = e.target.checked;
      this._lastRenderSignature = '';
      this.renderAnalogList();
      this.renderFujiLists();
    });

    // Dual Lab Calibration Mode: Strict Neutral vs Authentic Lab Scan
    $('segCalibMode')?.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.calib;
        const patch = { calibMode: mode };
        if (this.store.state.autoPairStockPhysics) {
          if (mode === 'authentic' && this.store.state.filmMode === 'analog' && this.manifest) {
            const st = this.manifest.stocks[this.store.state.analogStockIndex];
            patch.scannerProfile = getRecommendedScannerForStock(st);
          } else if (mode === 'neutral') {
            patch.scannerProfile = 'bypass';
          }
        }
        this.store.patch(patch, `Calibration: ${mode}`);
      });
    });

    $('scannerProfileSelect')?.addEventListener('change', (e) => {
      this.store.patch({ scannerProfile: e.target.value }, `Scanner: ${e.target.value}`);
    });

    const pp = $('rng_pushPullEv');
    if (pp) {
      pp.addEventListener('input', () => {
        this.store.patch({ pushPullEv: Number(pp.value) });
      });
      pp.addEventListener('change', () => this.store.pushHistory('Push/Pull Development'));
      pp.addEventListener('dblclick', () => this.store.patch({ pushPullEv: 0 }, 'Reset Push/Pull'));
    }
  }

  syncControls(state) {
    const $ = (id) => document.getElementById(id);
    if ($('chkAutoPairPhysics')) $('chkAutoPairPhysics').checked = state.autoPairStockPhysics;
    if ($('scannerProfileSelect')) $('scannerProfileSelect').value = state.scannerProfile || 'bypass';
    if ($('rng_pushPullEv')) $('rng_pushPullEv').value = state.pushPullEv || 0;
    if ($('val_pushPullEv')) {
      const v = Number(state.pushPullEv || 0);
      $('val_pushPullEv').textContent = `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`;
    }
    $('segCalibMode')?.querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.calib === (state.calibMode || 'neutral'));
    });

    this._updateActiveHighlight(state);
  }

  _updateActiveHighlight(state) {
    document.querySelectorAll('#analogStockList .stock-row').forEach((row) => {
      const idx = Number(row.dataset.stockIdx);
      row.classList.toggle('active', Boolean(state.filmEnabled && state.filmMode === 'analog' && state.analogStockIndex === idx));
    });
    document.querySelectorAll('#fujiRecipeList .stock-row').forEach((row) => {
      row.classList.toggle('active', Boolean(state.filmEnabled && state.filmMode === 'fuji' && state.fujiRecipeId === row.dataset.recId));
    });
    document.querySelectorAll('#fujiSimList .stock-row').forEach((row) => {
      row.classList.toggle('active', Boolean(state.filmEnabled && state.filmMode === 'fuji' && !state.fujiRecipeId && state.fujiSimId === row.dataset.simId));
    });
  }

  renderAnalogList() {
    const list = document.getElementById('analogStockList');
    if (!list || !this.manifest) return;
    const q = (document.getElementById('stockSearchInput')?.value || '').trim().toLowerCase();
    const frameId = this.getActiveFrame()?.id || 'init';
    const sig = `${frameId}_${this.activeCat}_${q}_${this.liveThumbsEnabled ? 1 : 0}_${this.manifest.stocks.length}`;
    if (this._lastRenderSignature === sig) {
      this._updateActiveHighlight(this.store.state);
      return;
    }
    this._lastRenderSignature = sig;

    list.innerHTML = '';
    const st = this.store.state;

    for (const stock of this.manifest.stocks) {
      if (this.activeCat !== 'all' && stock.category !== this.activeCat) continue;
      if (q && !`${stock.name} ${stock.brand} ${stock.process} ${stock.description}`.toLowerCase().includes(q)) continue;

      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.stockIdx = String(stock.index);
      const active = st.filmEnabled && st.filmMode === 'analog' && st.analogStockIndex === stock.index;
      row.className = 'stock-row' + (active ? ' active' : '');

      const cacheKey = `${frameId}_analog_${stock.index}`;
      const thumbHtml = this.liveThumbsEnabled
        ? `<img class="stock-mini-thumb" data-tkey="${cacheKey}" src="${this.thumbCache.get(cacheKey) || ''}" alt="" />`
        : '';

      row.innerHTML = `
        ${thumbHtml}
        <div class="stock-row-left">
          <span class="stock-name">${escapeHtml(stock.name)}</span>
          <span class="stock-meta">${escapeHtml(stock.brand)} · ISO ${escapeHtml(stock.iso)} · ${escapeHtml(stock.grain.type)}</span>
        </div>
        <span class="stock-badge">${escapeHtml(stock.process)}</span>
      `;
      row.title = stock.description;
      row.addEventListener('click', () => this.store.selectAnalogStock(stock));
      list.appendChild(row);

      if (this.liveThumbsEnabled && !this.thumbCache.has(cacheKey)) {
        this._enqueueThumbJob(cacheKey, {
          ...createDefaultState(),
          isPureIdentity: false,
          filmMode: 'analog',
          filmEnabled: true,
          analogStockIndex: stock.index,
          filmStrength: 100
        });
      }
    }
  }

  renderFujiLists() {
    const recList = document.getElementById('fujiRecipeList');
    const simList = document.getElementById('fujiSimList');
    if (!recList || !simList) return;
    const st = this.store.state;
    const frameId = this.getActiveFrame()?.id || 'init';

    recList.innerHTML = '';
    for (const rec of FujiSimulationEngine.FUJI_RECIPES) {
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.recId = rec.id;
      const active = st.filmEnabled && st.filmMode === 'fuji' && st.fujiRecipeId === rec.id;
      row.className = 'stock-row' + (active ? ' active' : '');

      const cacheKey = `${frameId}_fujirec_${rec.id}`;
      const thumbHtml = this.liveThumbsEnabled
        ? `<img class="stock-mini-thumb" data-tkey="${cacheKey}" src="${this.thumbCache.get(cacheKey) || ''}" alt="" />`
        : '';

      row.innerHTML = `
        ${thumbHtml}
        <div class="stock-row-left">
          <span class="stock-name">${escapeHtml(rec.name)}</span>
          <span class="stock-meta">${escapeHtml(rec.desc)}</span>
        </div>
        <span class="stock-badge ${rec.featured ? 'featured' : ''}">${escapeHtml(rec.tag.split('·')[0].trim())}</span>
      `;
      row.addEventListener('click', () => this.store.selectFujiRecipe(rec));
      recList.appendChild(row);

      if (this.liveThumbsEnabled && !this.thumbCache.has(cacheKey)) {
        const p = rec.params;
        this._enqueueThumbJob(cacheKey, {
          ...createDefaultState(),
          isPureIdentity: false,
          filmMode: 'fuji',
          filmEnabled: true,
          fujiSimId: rec.sim,
          filmStrength: 100,
          fujiDr: p.dr,
          fujiWbShiftR: p.wbShiftR,
          fujiWbShiftB: p.wbShiftB,
          fujiHiTone: p.hiTone,
          fujiShTone: p.shTone,
          fujiColor: p.color,
          colorChrome: p.colorChrome,
          fxBlue: p.fxBlue
        });
      }
    }

    simList.innerHTML = '';
    for (const sim of Object.values(FujiSimulationEngine.FUJI_SIMULATIONS)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.simId = sim.id;
      const active = st.filmEnabled && st.filmMode === 'fuji' && !st.fujiRecipeId && st.fujiSimId === sim.id;
      row.className = 'stock-row' + (active ? ' active' : '');

      const cacheKey = `${frameId}_fujisim_${sim.id}`;
      const thumbHtml = this.liveThumbsEnabled
        ? `<img class="stock-mini-thumb" data-tkey="${cacheKey}" src="${this.thumbCache.get(cacheKey) || ''}" alt="" />`
        : '';

      row.innerHTML = `
        ${thumbHtml}
        <div class="stock-row-left">
          <span class="stock-name">${escapeHtml(sim.name)}</span>
          <span class="stock-meta">${escapeHtml(sim.inspiredBy)}</span>
        </div>
        <span class="stock-badge ${sim.id === 'forte_chrome' ? 'featured' : ''}">${escapeHtml(sim.badge)}</span>
      `;
      row.addEventListener('click', () => this.store.selectFujiSimulation(sim.id));
      simList.appendChild(row);

      if (this.liveThumbsEnabled && !this.thumbCache.has(cacheKey)) {
        this._enqueueThumbJob(cacheKey, {
          ...createDefaultState(),
          isPureIdentity: false,
          filmMode: 'fuji',
          filmEnabled: true,
          fujiSimId: sim.id,
          filmStrength: 100
        });
      }
    }
  }

  _enqueueThumbJob(cacheKey, previewState) {
    this._thumbQueue.push({ cacheKey, previewState });
    if (!this._thumbRaf) {
      this._thumbRaf = requestAnimationFrame(() => this._drainThumbBatch());
    }
  }

  _drainThumbBatch() {
    this._thumbRaf = 0;
    if (!this.liveThumbsEnabled || !this._thumbQueue.length) {
      this._thumbQueue = [];
      return;
    }
    const batch = this._thumbQueue.splice(0, 6);
    for (const job of batch) {
      const url = this.engine.renderLiveMiniThumbnailDataUrl(job.previewState, 46, 30);
      this.thumbCache.set(job.cacheKey, url);
      const imgEl = document.querySelector(`img[data-tkey="${job.cacheKey}"]`);
      if (imgEl) imgEl.src = url;
    }
    this.onRequestRender?.();
    if (this._thumbQueue.length > 0) {
      this._thumbRaf = requestAnimationFrame(() => this._drainThumbBatch());
    }
  }
}
