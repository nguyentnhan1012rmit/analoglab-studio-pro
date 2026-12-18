# AnalogLab Studio Pro 4.0 — 16-Bit Linear Photochemical Darkroom & Reference Mastering

A zero-backend **WebGL2 16-bit Linear Photochemical Film Engine**, **Fujifilm X-Processor 6** simulator, and **Post-LUT OKLab Optimal Transport Reference Match** studio with **Dual UI Mode (`Simple` & `Pro Studio`)**.

## Documentation (`/docs`)

- [Implementation Plan](file:///Users/nguyentnhan1012/Downloads/Analoglab/docs/IMPLEMENTATION_PLAN.md) — v46 modular architecture sync, Dual UI Mode, bug fixes & roadmap
- [Architecture](file:///Users/nguyentnhan1012/Downloads/Analoglab/docs/ARCHITECTURE.md) — 16-bit Linear WebGL2 pipeline, OKLab Optimal Transport, Display-P3 & SourceVault
- [Security & Maintenance](file:///Users/nguyentnhan1012/Downloads/Analoglab/docs/SECURITY_AND_MAINTENANCE.md) — CSP, XSS hardening, codec bounds checks & QA workflow
- [Deployment Guide](file:///Users/nguyentnhan1012/Downloads/Analoglab/docs/DEPLOYMENT.md) — Cloudflare Pages (recommended), Vercel & post-deploy verification

## Color Pipeline (`AGENTS.md` Law 1)

`sRGB / RAW Input -> Decode Linear RGB -> Exposure, LMS Bradford WB, 4 GPU Masks, Pre-Flash, Portrait Fill, Xenon Flash & Wratten Filter -> 5-Mip Linear Optical Pyramid (Halation / Bloom / Pro-Mist / DIR Clarity) -> 16-bit RGBA16F Film 3D LUT (Kuhn Tetrahedral sampler3D) -> Post-Film OKLab Reference Optimal Transport LUT -> Lab Scanner / Paper / Push-Pull -> Filmic S-Curve & Chemistry -> Master Intensity -> OKLab Gamut Compression (sRGB / Display-P3) -> Gate-Normalized Grain -> Transfer Encode`

## Dual UI Modes (`Shift + Tab`)

- **Simple Mode:** Beginner-friendly studio with curated *Popular Film Looks*, live *Film Ribbon*, one-slider *Reference Photo Match*, friendly lighting/skin/flash/grain/frame sliders, Before/After split wipe, and 1-click Save Photo.
- **Pro Studio Mode:** Full 3-column darkroom with GPU Waveform/Parade/Vectorscope/H&D scopes, active module indicator dots, per-module Eye Bypass & Reset, Vernier `Shift`-fine sliders, 16-bit Spline Curves, 8-band OKLCh Mixer, 2D 3-Way Wheels, Frontier Y/M/C/D keys, 4 GPU masks, and Visual Export Studio (`Cmd/Ctrl + E`).
- Both modes share the exact same reactive `StudioStore` and WebGL2 engine with zero state loss when switching.

## Quick Start

```bash
npm install
npm run dev          # http://127.0.0.1:8765/index.html
npm test             # Unit tests, codecs, security sanitizer & Pure English / Zero-Emoji check
npm run qa:color     # Headless ColorChecker24 + skin-tone DeltaE00 gate
npm run luts:compile # Rebuild 51 LUTs + 16-bit atlas + manifest.json
npm run build        # Lean production bundle in dist/ with strict CSP & SW precache
```

Live hardware WebGL2 colorimetric audit: open `http://127.0.0.1:8765/index.html?qa=1`.

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Shift + Tab` | Toggle Simple / Pro Studio Mode |
| `Cmd/Ctrl + K` | Command Palette |
| `Cmd/Ctrl + E` | Visual Export Studio Modal |
| `Cmd/Ctrl + Z` / `Shift+Z` | Per-Frame Undo / Redo |
| `Cmd/Ctrl + Shift + C` / `V` | Copy / Paste Grade Across Roll |
| `\` (hold) | Momentary Original Bypass |
| `D` / `Y` / `R` | Loupe / Split-Wipe / 3-Pane Reference |
| `B` | Cycle Matte Backdrop |
| `F` / `J` | False Color Zone Map / Clipping Zebra |
| `W` / `N` | WB Eyedropper / Film Rebate Picker |
| `Z` (hold) | 1:1 Optical Loupe |
