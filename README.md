# AnalogLab Studio Pro 2.0

A high-precision, zero-backend **WebGL2 Linear Photochemical Film Engine**, **Fujifilm X-Processor 6 (Forte Chrome)** simulator, and **OKLab Optimal Transport Reference Color Transfer ("Ref Match")** studio built for color-critical photography workflows.

## Architecture & Color Science Standards

Strictly follows every law in [AGENTS.md](./AGENTS.md):

1. **Strict Linear RGB Floating-Point Pipeline (`RGBA16F`)**:
   `sRGB Input -> Decode to Linear RGB -> Exposure & WB (LMS Bradford CAT) -> Halation (Linear Red-Layer Scatter) -> Film 3D LUT (WebGL2 sampler3D Tetrahedral) -> OKLab Ref Match 3D LUT -> Smooth C-infinity Filmic S-Curve -> Color Chrome FX / FX Blue -> Luminance-Mapped 3-Layer Film Grain -> Perceptual Gamut Compression -> Encode to sRGB Output`
2. **37 Calibrated Open-Source Analog Film 3D LUTs** (`luts/master_atlas_33.png` + `manifest.json`):
   - Compiled via `tools/compile_and_verify_luts.py` from `spektrafilm` (CC BY-SA 4.0), `JanLohse/spectral_film_lut` (MIT), `RawTherapee` (CC BY-SA 4.0), and `flim` white/black normalization (MIT).
   - Evaluated on GPU using native WebGL2 `sampler3D` with custom **Kuhn 6-Simplex Tetrahedral Interpolation** (`texelFetch`).
3. **Fujifilm X-Processor 6 Simulation Engine** (`src/color-science/fujiSimulation.js`):
   - Features **Forte Chrome** + 3 signature X-T6 recipes (**Fortia Chrome**, **Everyday Forte**, **Fortia Nights**) + 9 classic simulations (`Classic Neg`, `Classic Chrome`, `Reala Ace`, `Nostalgic Neg`, `Eterna`, `Astia`, `Provia`, `Velvia`, `Acros`), uploaded as `RGBA32F` `33×33×33` `sampler3D`.
   - Authentic OKLCh **Color Chrome Effect** & **Color Chrome FX Blue**, LMS Bradford **WB Shift R/B (`-9..+9`)**, **DR100/200/400**, **H-Tone / S-Tone**, and **Grain Matrix**.
4. **OKLab Optimal Transport Reference Match** (`src/color-science/refMatcher.js`):
   - Non-destructive (never overwrites film stock or camera state).
   - **3×3 Monge-Kantorovich Linear Optimal Transport** in `(L, a, b)` + **24-Direction Sliced Optimal Transport (SWD)** + **K-Means (`K=6`) Dominant Palette Weighting** + **Fritsch-Carlson 3-Zone Monotone Luminance Anchoring** + **Skin-Tone Hue Guard** + **Björn Ottosson Analytic Gamut Compression**.
   - Compiled asynchronously in a Web Worker into a `33×33×33` OKLab `sampler3D` with live sliders for `Luminance Match` (default `55%`), `Chroma/Palette Match` (default `90%`), `Protect Skin Tones`, K-Means swatches, and 6-zone live **CIEDE2000 (`ΔE00`)** telemetry.
5. **Mastering I/O & Darkroom Ergonomics**:
   - True **16-bit PNG binary ingest** (`RGBA16F`) & **True 16-bit Big-Endian PNG master export** (ISO/IEC 15948 compliant).
   - **1:1 GPU-Baked `.CUBE` 3D LUT** export matching live canvas output `< 1/255`.
   - `.XMP` Lightroom Preset import, `.CUBE` LUT import, Multi-Photo Filmstrip, 35mm Contact Sheet, `.ZIP` Roll Export, 120Hz Zero-Readback GPU Scopes (`Histogram / Parade / Vectorscope / H&D`), and `Cmd/Ctrl + K` Command Palette.

## Quick Start

```bash
# 1. Install dev dependencies (Vite)
npm install

# 2. Start local studio server on http://127.0.0.1:8765/index.html
npm run dev

# 3. Run automated color science, LUT colorimetry & codec tests
npm test

# 4. Recompile all 37 calibrated 3D LUTs & manifest.json
npm run luts:compile

# 5. Build production bundle (Cloudflare Pages ready in dist/)
npm run build
```

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Cmd/Ctrl + K` | Spotlight Command Palette (search stocks, recipes, exports) |
| `Cmd/Ctrl + Z` / `Shift+Z` | Undo / Redo |
| `\` (hold) | Momentary Original Bypass |
| `D` / `Y` / `R` | Loupe / Split-Wipe / 3-Pane Before-After-Reference |
| `Z` (hold) | 1:1 Optical Loupe Magnifier |
| `J` | Toggle Clipping Zebra Overlay |
| `Tab` | Distraction-Free Cinema Mode |

## Project Structure

```text
├── index.html                  # Clean industrial darkroom studio shell
├── manifest.json               # 37 calibrated film stocks + telemetry metadata
├── luts/                       # 33^3 lossless PNG LUT strips + master_atlas_33.png
├── src/
│   ├── main.js                 # Application controller & QA verification bridge
│   ├── color-science/          # colorMath.js, refMatcher.js, fujiSimulation.js
│   ├── engine/                 # webglEngine.js, scopesGpu.js, shaders/*.glsl.js
│   ├── io/                     # imageLoader.js, exporter.js, presetIo.js, referenceChart.js
│   ├── state/                  # store.js (reactive state, undo/redo, spline baker)
│   ├── styles/                 # darkroom.css (ISO 12646 neutral UI)
│   └── ui/                     # curveEditor.js, cmdPalette.js, icons.js
├── tests/                      # Automated Node 22 unit & CIEDE2000 colorimetry gates
└── tools/                      # compile_and_verify_luts.py & upstream manifest
```
