/**
 * AnalogLab Studio UI — Interactive 2D Circular 3-Way Color Wheels (Lift / Gamma / Gain)
 * & Fujifilm X-Processor 6 2D (-9..+9) White Balance Shift XY Matrix Pad
 */

import { oklabToLinearSrgb, linearToSrgb } from '../color-science/colorMath.js';

export class ColorWheels2DController {
  constructor(wheelsCanvas, fujiPadCanvas, store) {
    this.wheelsCanvas = wheelsCanvas;
    this.wCtx = wheelsCanvas ? wheelsCanvas.getContext('2d') : null;
    this.fujiCanvas = fujiPadCanvas;
    this.fCtx = fujiPadCanvas ? fujiPadCanvas.getContext('2d') : null;
    this.store = store;

    this.activeWheelKey = null;
    this.isDraggingFuji = false;
    this._wheelBgCache = null;

    if (this.wheelsCanvas) this._bindWheelsEvents();
    if (this.fujiCanvas) this._bindFujiPadEvents();
  }

  _wheelCenters() {
    const w = this.wheelsCanvas.width;
    const h = this.wheelsCanvas.height;
    const r = Math.min(w / 6 - 7, h * 0.40);
    const cy = h * 0.47;
    return [
      { key: 'wheelLift', label: 'LIFT', cx: w * 0.167, cy, r },
      { key: 'wheelGamma', label: 'GAMMA', cx: w * 0.500, cy, r },
      { key: 'wheelGain', label: 'GAIN', cx: w * 0.833, cy, r }
    ];
  }

  _ensureWheelBackdrop() {
    const w = this.wheelsCanvas.width;
    const h = this.wheelsCanvas.height;
    if (this._wheelBgCache && this._wheelBgCache.width === w && this._wheelBgCache.height === h) {
      return this._wheelBgCache;
    }
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    const img = ctx.createImageData(w, h);
    const centers = this._wheelCenters();

    for (const c of centers) {
      const x0 = Math.max(0, Math.floor(c.cx - c.r - 2));
      const x1 = Math.min(w - 1, Math.ceil(c.cx + c.r + 2));
      const y0 = Math.max(0, Math.floor(c.cy - c.r - 2));
      const y1 = Math.min(h - 1, Math.ceil(c.cy + c.r + 2));

      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const dx = (px - c.cx) / c.r;
          const dy = -(py - c.cy) / c.r; // +Y up = +b (warm yellow), +X right = +a (magenta-red)
          const dist = Math.hypot(dx, dy);
          if (dist > 1.0) continue;

          // Subtle darkroom OKLab hue wheel tint (stronger near perimeter ring)
          const ringBoost = 0.35 + 0.65 * Math.pow(dist, 1.35);
          const a = dx * 0.12 * ringBoost;
          const b = dy * 0.12 * ringBoost;
          const lin = oklabToLinearSrgb(0.32, a, b);
          const o = (py * w + px) * 4;
          img.data[o] = Math.round(linearToSrgb(Math.max(0, lin[0])) * 255);
          img.data[o + 1] = Math.round(linearToSrgb(Math.max(0, lin[1])) * 255);
          img.data[o + 2] = Math.round(linearToSrgb(Math.max(0, lin[2])) * 255);
          img.data[o + 3] = dist > 0.96 ? Math.round((1.0 - dist) * 25 * 255) : 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    this._wheelBgCache = off;
    return off;
  }

  _bindWheelsEvents() {
    const c = this.wheelsCanvas;
    const updateFromEvent = (e) => {
      if (!this.activeWheelKey) return;
      const rect = c.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * c.width;
      const py = ((e.clientY - rect.top) / rect.height) * c.height;
      const spec = this._wheelCenters().find((w) => w.key === this.activeWheelKey);
      if (!spec) return;

      let nx = (px - spec.cx) / spec.r;
      let ny = -(py - spec.cy) / spec.r;
      const mag = Math.hypot(nx, ny);
      if (mag > 1.0) { nx /= mag; ny /= mag; }

      const cur = [...(this.store.state[this.activeWheelKey] || [0, 0, 0])];
      cur[0] = Math.round(nx * 100) / 100;
      cur[1] = Math.round(ny * 100) / 100;
      this.store.patch({ [this.activeWheelKey]: cur });
    };

    c.addEventListener('pointerdown', (e) => {
      const rect = c.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * c.width;
      const py = ((e.clientY - rect.top) / rect.height) * c.height;
      for (const spec of this._wheelCenters()) {
        if (Math.hypot(px - spec.cx, py - spec.cy) <= spec.r + 8) {
          this.activeWheelKey = spec.key;
          c.setPointerCapture(e.pointerId);
          updateFromEvent(e);
          break;
        }
      }
    });

    c.addEventListener('pointermove', (e) => {
      if (this.activeWheelKey) updateFromEvent(e);
    });

    const stop = () => {
      if (this.activeWheelKey) {
        this.store.pushHistory(`Adjust ${this.activeWheelKey}`);
        this.activeWheelKey = null;
      }
    };
    c.addEventListener('pointerup', stop);
    c.addEventListener('pointercancel', stop);

    c.addEventListener('dblclick', (e) => {
      const rect = c.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * c.width;
      const py = ((e.clientY - rect.top) / rect.height) * c.height;
      for (const spec of this._wheelCenters()) {
        if (Math.hypot(px - spec.cx, py - spec.cy) <= spec.r + 8) {
          const luma = this.store.state[spec.key]?.[2] || 0;
          this.store.patch({ [spec.key]: [0, 0, luma] }, `Reset ${spec.label} Wheel`);
          break;
        }
      }
    });
  }

  _bindFujiPadEvents() {
    const c = this.fujiCanvas;
    const updatePad = (e) => {
      const rect = c.getBoundingClientRect();
      const pad = 16;
      const nx = ((e.clientX - rect.left) / rect.width * c.width - pad) / (c.width - pad * 2);
      const ny = ((e.clientY - rect.top) / rect.height * c.height - pad) / (c.height - pad * 2);
      const r = Math.max(-9, Math.min(9, Math.round((nx * 2 - 1) * 9)));
      const b = Math.max(-9, Math.min(9, Math.round((1 - ny * 2) * 9)));
      this.store.patch({ fujiWbShiftR: r, fujiWbShiftB: b });
    };

    c.addEventListener('pointerdown', (e) => {
      this.isDraggingFuji = true;
      c.setPointerCapture(e.pointerId);
      updatePad(e);
    });
    c.addEventListener('pointermove', (e) => {
      if (this.isDraggingFuji) updatePad(e);
    });
    const stop = () => {
      if (this.isDraggingFuji) {
        this.isDraggingFuji = false;
        this.store.pushHistory('Fuji WB Shift Pad');
      }
    };
    c.addEventListener('pointerup', stop);
    c.addEventListener('pointercancel', stop);
    c.addEventListener('dblclick', () => {
      this.store.patch({ fujiWbShiftR: 0, fujiWbShiftB: 0 }, 'Reset Fuji WB Shift');
    });
  }

  draw(state) {
    this._draw3WayWheels(state);
    this._drawFujiPad(state);
  }

  _draw3WayWheels(state) {
    if (!this.wCtx) return;
    const ctx = this.wCtx;
    const w = this.wheelsCanvas.width;
    const h = this.wheelsCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, w, h);

    ctx.drawImage(this._ensureWheelBackdrop(), 0, 0);

    for (const spec of this._wheelCenters()) {
      // Rim & crosshairs
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(spec.cx, spec.cy, spec.r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.moveTo(spec.cx - spec.r, spec.cy); ctx.lineTo(spec.cx + spec.r, spec.cy);
      ctx.moveTo(spec.cx, spec.cy - spec.r); ctx.lineTo(spec.cx, spec.cy + spec.r);
      ctx.stroke();

      // Label
      ctx.fillStyle = '#9ca3af';
      ctx.font = '600 9px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(spec.label, spec.cx, h - 5);

      // Active vector & puck
      const vec = state[spec.key] || [0, 0, 0];
      const px = spec.cx + vec[0] * spec.r;
      const py = spec.cy - vec[1] * spec.r;

      if (Math.hypot(vec[0], vec[1]) > 0.01) {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(spec.cx, spec.cy);
        ctx.lineTo(px, py);
        ctx.stroke();
      }

      ctx.fillStyle = '#111215';
      ctx.strokeStyle = Math.hypot(vec[0], vec[1]) > 0.01 ? '#f59e0b' : '#e5e7eb';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(px, py, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  _drawFujiPad(state) {
    if (!this.fCtx) return;
    const ctx = this.fCtx;
    const w = this.fujiCanvas.width;
    const h = this.fujiCanvas.height;
    const pad = 16;
    const gw = w - pad * 2;
    const gh = h - pad * 2;

    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, w, h);

    // Subtle Fuji quadrant tint cues (Top=+B Blue, Bottom=-B Amber/Yellow, Right=+R Red, Left=-R Cyan)
    const gradH = ctx.createLinearGradient(pad, 0, w - pad, 0);
    gradH.addColorStop(0, 'rgba(34, 211, 238, 0.08)');
    gradH.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    gradH.addColorStop(1, 'rgba(248, 113, 113, 0.10)');
    ctx.fillStyle = gradH;
    ctx.fillRect(pad, pad, gw, gh);

    const gradV = ctx.createLinearGradient(0, pad, 0, h - pad);
    gradV.addColorStop(0, 'rgba(96, 165, 250, 0.10)');
    gradV.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    gradV.addColorStop(1, 'rgba(251, 191, 36, 0.10)');
    ctx.fillStyle = gradV;
    ctx.fillRect(pad, pad, gw, gh);

    // 19x19 integer matrix dots (-9..+9)
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    for (let iy = -9; iy <= 9; iy += 3) {
      for (let ix = -9; ix <= 9; ix += 3) {
        const x = pad + ((ix + 9) / 18) * gw;
        const y = pad + ((9 - iy) / 18) * gh;
        ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    }

    // Center axes & border
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad + 0.5, pad + 0.5, gw - 1, gh - 1);
    ctx.beginPath();
    ctx.moveTo(pad, h / 2); ctx.lineTo(w - pad, h / 2);
    ctx.moveTo(w / 2, pad); ctx.lineTo(w / 2, h - pad);
    ctx.stroke();

    // Axis labels (C - R, B - Y)
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#60a5fa'; ctx.fillText('+B', w / 2, 11);
    ctx.fillStyle = '#fbbf24'; ctx.fillText('-B', w / 2, h - 4);
    ctx.fillStyle = '#22d3ee'; ctx.fillText('-R', 7, h / 2 + 3);
    ctx.fillStyle = '#f87171'; ctx.fillText('+R', w - 8, h / 2 + 3);

    // Active puck
    const sr = Math.max(-9, Math.min(9, state.fujiWbShiftR || 0));
    const sb = Math.max(-9, Math.min(9, state.fujiWbShiftB || 0));
    const px = pad + ((sr + 9) / 18) * gw;
    const py = pad + ((9 - sb) / 18) * gh;

    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#0e1013';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(px, py, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}
