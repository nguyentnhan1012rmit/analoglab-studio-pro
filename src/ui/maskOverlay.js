/**
 * AnalogLab Studio UI — Real-Time Local Darkroom Masks Manager & Viewport Overlay
 * Supports up to 4 simultaneous real-time GPU Dodge/Burn masks:
 *  - Radial Vignette / Dodge / Burn (draggable center + rx/ry handles)
 *  - Linear Graduated ND Filter (draggable start -> end gradient handles)
 *  - Luminance Zone Range Mask (Center + Width)
 *  - Portrait Skin-Tone Range Mask (automatic OKLab human skin isolator)
 */

import { clientXYToImageUv, imageUvToOverlayXY } from './eyedropper.js';
import { escapeHtml } from './domSafe.js';

export class LocalMaskController {
  constructor(overlayCanvas, engine, store, onToast) {
    this.overlay = overlayCanvas;
    this.ctx = overlayCanvas ? overlayCanvas.getContext('2d') : null;
    this.engine = engine;
    this.store = store;
    this.onToast = onToast;
    this.dragHandle = null; // 'center' | 'rx' | 'ry' | 'p0' | 'p1'

    this._bindPanelControls();
  }

  _bindPanelControls() {
    const $ = (id) => document.getElementById(id);
    const addType = (btnId, type) => {
      const btn = $(btnId);
      if (!btn) return;
      btn.addEventListener('click', () => {
        if (this.store.state.masks.length >= 4) {
          this.onToast?.('Maximum 4 simultaneous GPU local masks supported.');
          return;
        }
        const m = this.store.addLocalMask(type);
        if (m) this.onToast?.(`Added ${m.name}`);
      });
    };
    addType('btnAddMaskRadial', 'radial');
    addType('btnAddMaskLinear', 'linear');
    addType('btnAddMaskLuma', 'luma');
    addType('btnAddMaskSkin', 'skin');

    const chkGuides = $('chkShowMaskGuides');
    if (chkGuides) {
      chkGuides.addEventListener('change', (e) => {
        this.store.patch({ showMaskGuides: e.target.checked });
      });
    }

    const chkInvert = $('chkMaskInvert');
    if (chkInvert) {
      chkInvert.addEventListener('change', (e) => {
        this.store.updateActiveMask({ invert: e.target.checked }, 'Invert Local Mask');
      });
    }

    const sliders = [
      ['rng_maskExposure', 'exposure', 0, (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)} EV`],
      ['rng_maskTemp', 'temp', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_maskTint', 'tint', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_maskContrast', 'contrast', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_maskSaturation', 'saturation', 0, (v) => `${v > 0 ? '+' : ''}${v}`],
      ['rng_maskSoftness', 'softness', 0, (v) => `${v}%`],
      ['rng_maskFeather', 'feather', 0.45, (v) => `${Math.round(v * 100)}%`],
      ['rng_maskRangeCenter', 'rangeCenter', 0.65, (v) => Number(v).toFixed(2)],
      ['rng_maskRangeWidth', 'rangeWidth', 0.25, (v) => Number(v).toFixed(2)]
    ];
    this._maskSliders = sliders;

    for (const [id, key, defVal] of sliders) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('input', () => {
        this.store.updateActiveMask({ [key]: Number(el.value) });
      });
      el.addEventListener('change', () => {
        this.store.pushHistory(`Mask ${key}`);
      });
      el.addEventListener('dblclick', () => {
        this.store.updateActiveMask({ [key]: defVal }, `Reset Mask ${key}`);
      });
    }
  }

  syncPanel(state) {
    const $ = (id) => document.getElementById(id);
    const list = $('maskListContainer');
    const editor = $('maskEditorBody');
    const lumaBox = $('maskLumaRangeBox');
    if (!list || !editor) return;

    if ($('chkShowMaskGuides')) $('chkShowMaskGuides').checked = Boolean(state.showMaskGuides);

    list.innerHTML = '';
    if (!state.masks.length) {
      list.innerHTML = '<span style="font-size:10.5px; color:var(--text-muted);">No local masks. Add Radial, Grad ND, Luma, or Skin mask above.</span>';
      editor.style.display = 'none';
      return;
    }

    state.masks.forEach((m, idx) => {
      const row = document.createElement('div');
      row.className = 'stock-row' + (idx === state.activeMaskIdx ? ' active' : '');
      row.innerHTML = `
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:0;">
          <input type="checkbox" data-mchk="${idx}" ${m.enabled ? 'checked' : ''} />
          <span class="stock-name">${escapeHtml(m.name)}</span>
        </label>
        <span class="stock-badge">${escapeHtml(m.type.toUpperCase())}</span>
        <button type="button" data-mdel="${idx}" style="padding:1px 5px;font-size:10px;" title="Delete Mask">x</button>
      `;
      row.addEventListener('click', (e) => {
        if (e.target.dataset.mchk !== undefined) {
          const masks = state.masks.map((item, i) => (i === idx ? { ...item, enabled: e.target.checked } : item));
          this.store.patch({ masks }, 'Toggle Mask');
          return;
        }
        if (e.target.dataset.mdel !== undefined) {
          this.store.deleteMask(idx);
          return;
        }
        this.store.patch({ activeMaskIdx: idx });
      });
      list.appendChild(row);
    });

    const active = state.masks[state.activeMaskIdx];
    if (!active) {
      editor.style.display = 'none';
      return;
    }
    editor.style.display = 'flex';
    if ($('chkMaskInvert')) $('chkMaskInvert').checked = Boolean(active.invert);
    if (lumaBox) lumaBox.style.display = active.type === 'luma' ? 'grid' : 'none';

    for (const [id, key, , fmt] of this._maskSliders) {
      const el = $(id);
      if (el) el.value = active[key] ?? 0;
      const valEl = $(`val_mask_${key}`);
      if (valEl) valEl.textContent = fmt(active[key] ?? 0);
    }
  }

  /**
   * Intercepts pointerdown on #glCanvas when user grabs an active Radial or Linear mask handle.
   */
  onPointerDown(clientX, clientY) {
    const st = this.store.state;
    if (!st.showMaskGuides || st.activeMaskIdx < 0 || !st.masks[st.activeMaskIdx] || !this.overlay) return false;
    const m = st.masks[st.activeMaskIdx];
    if (!m.enabled || (m.type !== 'radial' && m.type !== 'linear')) return false;

    const rect = this.overlay.getBoundingClientRect();
    const dpr = this.overlay.width / Math.max(1, rect.width);
    const mx = (clientX - rect.left) * dpr;
    const my = (clientY - rect.top) * dpr;
    const hitR = 13 * dpr;

    const handles = this._getHandleOverlayCoords(m, st);
    for (const h of handles) {
      if (Math.hypot(mx - h.x, my - h.y) <= hitR) {
        this.dragHandle = h.id;
        return true;
      }
    }
    return false;
  }

  onPointerMove(clientX, clientY) {
    if (!this.dragHandle) return false;
    const st = this.store.state;
    const m = st.masks[st.activeMaskIdx];
    if (!m) { this.dragHandle = null; return false; }

    const uv = clientXYToImageUv(this.engine.canvas, this.engine, st, clientX, clientY);
    const u = Math.min(1.15, Math.max(-0.15, uv.u));
    const vGl = Math.min(1.15, Math.max(-0.15, 1.0 - uv.v)); // PrePass uses bottom-up v_uv!

    const g = [...(m.geom || [0.5, 0.5, 0.34, 0.34])];
    if (m.type === 'radial') {
      if (this.dragHandle === 'center') { g[0] = u; g[1] = vGl; }
      else if (this.dragHandle === 'rx') { g[2] = Math.max(0.04, Math.abs(u - g[0])); }
      else if (this.dragHandle === 'ry') { g[3] = Math.max(0.04, Math.abs(vGl - g[1])); }
    } else if (m.type === 'linear') {
      if (this.dragHandle === 'p0') { g[0] = u; g[1] = vGl; }
      else if (this.dragHandle === 'p1') { g[2] = u; g[3] = vGl; }
    }
    this.store.updateActiveMask({ geom: g });
    return true;
  }

  onPointerUp() {
    if (!this.dragHandle) return false;
    this.dragHandle = null;
    this.store.pushHistory('Move Mask Guide');
    return true;
  }

  _getHandleOverlayCoords(mask, state) {
    const g = mask.geom || [0.5, 0.5, 0.34, 0.34];
    const toXY = (uGl, vGl) => imageUvToOverlayXY(this.overlay, this.engine, state, uGl, 1.0 - vGl);

    if (mask.type === 'radial') {
      const [cx, cy] = toXY(g[0], g[1]);
      const [rxX, rxY] = toXY(g[0] + g[2], g[1]);
      const [ryX, ryY] = toXY(g[0], g[1] + g[3]);
      return [
        { id: 'center', x: cx, y: cy },
        { id: 'rx', x: rxX, y: rxY },
        { id: 'ry', x: ryX, y: ryY }
      ];
    }
    if (mask.type === 'linear') {
      const [x0, y0] = toXY(g[0], g[1]);
      const [x1, y1] = toXY(g[2], g[3]);
      return [
        { id: 'p0', x: x0, y: y0 },
        { id: 'p1', x: x1, y: y1 }
      ];
    }
    return [];
  }

  drawOverlay(state) {
    if (!this.overlay || !this.ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.round(this.overlay.clientWidth * dpr));
    const ch = Math.max(2, Math.round(this.overlay.clientHeight * dpr));
    if (this.overlay.width !== cw || this.overlay.height !== ch) {
      this.overlay.width = cw;
      this.overlay.height = ch;
    }
    const ctx = this.ctx;
    ctx.clearRect(0, 0, cw, ch);

    if (!state.showMaskGuides || state.activeMaskIdx < 0 || state.peekOriginal) return;
    const m = state.masks[state.activeMaskIdx];
    if (!m || !m.enabled || (m.type !== 'radial' && m.type !== 'linear')) return;

    const handles = this._getHandleOverlayCoords(m, state);
    ctx.save();
    if (m.type === 'radial' && handles.length === 3) {
      const [c, hx, hy] = handles;
      const rx = Math.max(4, Math.abs(hx.x - c.x));
      const ry = Math.max(4, Math.abs(hy.y - c.y));

      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1.4 * dpr;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Inner feather core ellipse
      const inner = Math.max(0.1, 1.0 - (m.feather ?? 0.45));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, rx * inner, ry * inner, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (m.type === 'linear' && handles.length === 2) {
      const [p0, p1] = handles;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.88)';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();

      // Perpendicular boundary lines
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = (-dy / len) * 90 * dpr, ny = (dx / len) * 90 * dpr;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      for (const pt of [p0, p1]) {
        ctx.beginPath();
        ctx.moveTo(pt.x - nx, pt.y - ny);
        ctx.lineTo(pt.x + nx, pt.y + ny);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    for (const h of handles) {
      ctx.fillStyle = h.id === 'center' || h.id === 'p0' ? '#f59e0b' : '#ffffff';
      ctx.strokeStyle = '#0e1013';
      ctx.lineWidth = 1.6 * dpr;
      ctx.beginPath();
      ctx.arc(h.x, h.y, 5.2 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
