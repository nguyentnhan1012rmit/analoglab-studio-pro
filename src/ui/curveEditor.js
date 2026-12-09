/**
 * Interactive 16-Bit Monotone Cubic Spline Tone Curve Editor
 * Renders live normalized luminance histogram subtly behind the spline.
 */

import { bakeCurveChannel } from '../state/store.js';

export class ToneCurveEditor {
  constructor(canvas, store, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.onChange = onChange;
    this.draggingIdx = -1;
    this.histogramBins = null;

    this._bindEvents();
    this.draw();
  }

  setHistogramBackdrop(bins) {
    this.histogramBins = bins;
    this.draw();
  }

  _getChannelPoints() {
    const s = this.store.state;
    return s.curvePoints[s.curveChannel] || s.curvePoints.master;
  }

  _eventToNorm(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
    return [x, y];
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      const [nx, ny] = this._eventToNorm(e);
      const pts = this._getChannelPoints();
      let hit = -1;
      for (let i = 0; i < pts.length; i++) {
        if (Math.hypot(pts[i][0] - nx, pts[i][1] - ny) < 0.065) {
          hit = i;
          break;
        }
      }
      if (hit === -1) {
        pts.push([nx, ny]);
        pts.sort((a, b) => a[0] - b[0]);
        hit = pts.findIndex((p) => p[0] === nx && p[1] === ny);
      }
      this.draggingIdx = hit;
      this.canvas.setPointerCapture(e.pointerId);
      this.store.patch({ curveEnabled: true });
      this.onChange();
      this.draw();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (this.draggingIdx < 0) return;
      const [nx, ny] = this._eventToNorm(e);
      const pts = this._getChannelPoints();
      if (this.draggingIdx === 0) {
        pts[0] = [0, ny];
      } else if (this.draggingIdx === pts.length - 1) {
        pts[pts.length - 1] = [1, ny];
      } else {
        const minX = pts[this.draggingIdx - 1][0] + 0.02;
        const maxX = pts[this.draggingIdx + 1][0] - 0.02;
        pts[this.draggingIdx] = [Math.min(maxX, Math.max(minX, nx)), ny];
      }
      this.onChange();
      this.draw();
    });

    const endDrag = () => {
      if (this.draggingIdx >= 0) {
        this.draggingIdx = -1;
        this.store.pushHistory('Tone Curve Adjust');
      }
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    this.canvas.addEventListener('dblclick', (e) => {
      const [nx, ny] = this._eventToNorm(e);
      const pts = this._getChannelPoints();
      for (let i = 1; i < pts.length - 1; i++) {
        if (Math.hypot(pts[i][0] - nx, pts[i][1] - ny) < 0.07) {
          pts.splice(i, 1);
          this.onChange();
          this.store.pushHistory('Remove Curve Node');
          this.draw();
          return;
        }
      }
    });
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const s = this.store.state;
    const ch = s.curveChannel;
    const pts = this._getChannelPoints();

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, w, h);

    // Subtle live luminance histogram backdrop (opacity 0.16)
    if (this.histogramBins) {
      let maxV = 1;
      for (let i = 2; i < 254; i++) if (this.histogramBins[i] > maxV) maxV = this.histogramBins[i];
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * w;
        const y = h - Math.min(1, Math.sqrt(this.histogramBins[i] / maxV)) * (h * 0.86);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = 'rgba(229, 231, 235, 0.13)';
      ctx.fill();
    }

    // 4x4 grid + diagonal identity line
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const x = Math.round((w * i) / 4) + 0.5;
      const y = Math.round((h * i) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
    ctx.setLineDash([]);

    // Active monotone cubic spline
    const baked = bakeCurveChannel(pts);
    const colors = { master: '#f3f4f6', r: '#f87171', g: '#4ade80', b: '#60a5fa' };
    ctx.strokeStyle = colors[ch] || '#f3f4f6';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const y = (1 - baked[i]) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Control handles
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i][0] * w;
      const py = (1 - pts[i][1]) * h;
      ctx.beginPath();
      ctx.arc(px, py, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#111215';
      ctx.fill();
      ctx.strokeStyle = colors[ch] || '#f59e0b';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
}
