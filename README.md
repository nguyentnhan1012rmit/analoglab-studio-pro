# AnalogLab Studio Pro 3.0 — Reference Mastering

A zero-backend **WebGL2 16-bit Linear Photochemical Film Engine**, **Fujifilm X-Processor 6** simulator, and **Post-LUT OKLab Optimal Transport Reference Match** studio for color-critical photography.

## Color Pipeline (AGENTS.md Law 1)

`sRGB Input -> Linear RGB -> Exposure & WB (LMS Bradford CAT) + Local Masks + Straighten -> 5-Level Optical Pyramid (Halation / Bloom / Black Pro-Mist / DIR Clarity, Linear) -> 16-bit Film 3D LUT (sampler3D, Tetrahedral) -> Post-Film OKLab Ref Match LUT -> Lab Scanner / Paper / Push-Pull -> Filmic S-Curve -> Color Chrome FX -> Physical-mm Cellular Grain -> Encode sRGB / Display-P3`

## What's in 3.0

| Area | Features |
| :--- | :--- |
| **16-bit Color Science** | 51 calibrated open-source stocks compiled to True 16-bit PNG atlas (`luts/master_atlas_33_16bit.png`) uploaded as `RGBA16F` `sampler3D`; 8-bit fallback atlas. |
| **Lab Chemistry** | Dual calibration (`Strict Neutral` / `Authentic Lab`), scanner/paper profiles (Frontier SP-3000, Noritsu HS-1800, Flextight X5, Kodak 2383, Ilford MG Fiber), Push/Pull `-2..+3 EV`. |
| **Physical Gate Optics** | Super 8 / Half-Frame / 35mm / XPan / 645 / 6x7 / 4x5 in millimeters: grain and halation PSF stay identical from 1K preview to 8K tiled export (2048px tiles, 128px halo overlap). |
| **Ref Match v3** | Film LUT evaluated on the source cloud *before* OKLab 3x3 Monge-Kantorovich + 24-dir SWD; Top-3 stock recommender; live post-GPU 6-zone CIEDE2000; "Extract to Sliders" solver; Lightroom `.XMP` export. |
| **Studio UI** | 4 real-time GPU local masks (Radial / Graduated / Luma / Skin) with viewport drag handles; 2D Lift/Gamma/Gain wheels; Fuji 2D WB shift pad; WB `[W]` and film-rebate `[N]` eyedroppers; live GPU stock thumbnails; Snapshot A/B wipe; horizon straighten. |
| **Scopes** | WebGL2 `gl.POINTS` additive phosphor Waveform / Parade / OKLab Vectorscope, Histogram, H&D curve, False Color zones `[F]`. |
| **Pro I/O** | 16-bit PNG (sRGB / Display-P3 chunks), 16-bit TIFF read/write, DNG/TIFF raster + RAW embedded-preview extraction (DNG/RAF/ARW/NEF/CR2), HEIC via WebCodecs, EXIF parsing, 90s Quartz date stamp, `33^3` / `65^3` `.CUBE`, HaldCLUT Level 8, Half-Frame Diptych, Contact Sheet, `.ZIP` roll, IndexedDB session auto-save. |

## Quick Start

```bash
npm install
npm run dev          # http://127.0.0.1:8765/index.html
npm test             # Node unit + colorimetry tests
npm run qa:color     # Headless ColorChecker24 + skin-tone DeltaE00 gate
npm run luts:compile # Rebuild 51 LUTs + 16-bit atlas + manifest.json
npm run build        # Production bundle in dist/
```

Live GPU audit (10 gates, real WebGL2 hardware): open `http://127.0.0.1:8765/index.html?qa=1`.

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Cmd/Ctrl + K` | Command Palette |
| `Cmd/Ctrl + Z` / `Shift+Z` | Undo / Redo |
| `\` (hold) | Momentary Original Bypass |
| `D` / `Y` / `R` | Loupe / Split-Wipe / 3-Pane Reference |
| `F` | False Color Zone Map |
| `W` / `N` | WB Eyedropper / Film Rebate Picker |
| `J` | Clipping Zebra |
| `Z` (hold) | 1:1 Loupe |
| `Tab` | Cinema Mode |

## Project Structure

```text
├── index.html                 # Studio shell
├── manifest.json              # 51 stocks, telemetry, OKLab signatures (schema 3.0.0)
├── luts/                      # 16-bit + 8-bit master atlases and per-stock strips
├── src/
│   ├── main.js                # App controller (wires modules)
│   ├── color-science/         # colorMath, refMatcher, fujiSimulation, labPhysics, gateFormats, stockRecommender
│   ├── engine/                # webglEngine, scopesGpu, shaders/*.glsl.js
│   ├── io/                    # imageLoader, tiff16Codec, rawHeicLoader, metadataExif, exporter, presetIo
│   ├── state/                 # store (state, undo/redo, masks), projectDb (IndexedDB)
│   ├── ui/                    # colorWheels2D, maskOverlay, eyedropper, stockBrowser, refPanel, exportController, curveEditor, cmdPalette
│   ├── qa/                    # gpuAudit (window.__ANALOGLAB_QA__)
│   └── styles/                # darkroom.css
├── tests/                     # node:test suites + colorimetry_gate.mjs
└── tools/                     # compile_and_verify_luts.py
```
