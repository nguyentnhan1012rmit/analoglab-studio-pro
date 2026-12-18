/**
 * Spotlight-style Cmd/Ctrl+K Command Palette
 * Fuzzy searches all 37 Analog Stocks, 10 Fuji X-T6 Simulations, 10 Recipes, View Modes & Exports.
 */

import { escapeHtml } from './domSafe.js';

export class CommandPalette {
  constructor(backdropEl, inputEl, resultsEl, getCommands) {
    this.backdrop = backdropEl;
    this.input = inputEl;
    this.results = resultsEl;
    this.getCommands = getCommands;
    this.filtered = [];
    this.selectedIdx = 0;

    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    this.input.addEventListener('input', () => {
      this.selectedIdx = 0;
      this.render();
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.close(); return; }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.selectedIdx = Math.min(this.filtered.length - 1, this.selectedIdx + 1);
        this.render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.selectedIdx = Math.max(0, this.selectedIdx - 1);
        this.render();
      } else if (e.key === 'Enter' && this.filtered[this.selectedIdx]) {
        e.preventDefault();
        const cmd = this.filtered[this.selectedIdx];
        this.close();
        cmd.run();
      }
    });
  }

  open() {
    this.backdrop.classList.add('open');
    this.input.value = '';
    this.selectedIdx = 0;
    this.render();
    setTimeout(() => this.input.focus(), 10);
  }

  close() {
    this.backdrop.classList.remove('open');
  }

  render() {
    const q = this.input.value.trim().toLowerCase();
    const all = this.getCommands();
    this.filtered = q
      ? all.filter((c) => `${c.title} ${c.group} ${c.keywords || ''}`.toLowerCase().includes(q)).slice(0, 30)
      : all.slice(0, 24);

    this.results.innerHTML = '';
    this.filtered.forEach((cmd, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-item' + (idx === this.selectedIdx ? ' selected' : '');
      btn.innerHTML = `<span>${escapeHtml(cmd.title)}</span><span class="cmd-group">${escapeHtml(cmd.group)}</span>`;
      btn.addEventListener('click', () => {
        this.close();
        cmd.run();
      });
      this.results.appendChild(btn);
    });
  }
}
