# PLAN.md — AnalogLab Film Color Science, Reference Match & Fujifilm X-T6 Architecture

## 1. Root-Cause Diagnosis of Legacy `index.html` (20,861 Lines / 1.11 MB)

### 1.1 Analog Film Color Bugs
1. **First-Derivative ($C^1$) Kink at 18% Middle Grey (`lin = 0.18`, `sRGB = 117.2`)**:
   - `applyAsymmetricSensitometricHD` forced a slope jump from `~0.98` below `0.18` to `2.35` above `0.18`, and `applyKodak2383PrintEmulsion` multiplied a second kink at `0.18`.
   - Human skin has `R > 0.18` and `G, B < 0.18` in shadow/midtones, causing `R` to surge (`1.41x` brick-red shadow skin on Portra 400, `1.85x` on Vision3) and lit skin (`G > 0.18`) to skew `+17.4°` toward turmeric yellow.
2. **Hand-Guessed Offsets Polluting Neutral Greys**:
   - `STOCK_PARAM_ATLAS_FLOAT32` injected positive `midAB` / `hiAB` warm offsets onto neutral greys (`[119,119,119] -> [132,128,122]` on Portra 400).
3. **`u_colorDensity` Hard Clamp (`clamp(density - neutralD, -1.45, 1.45)`)**:
   - Moving `colorDensity` from `100` to `101+` truncated blue optical density at `e^-1.45 = 0.235`, causing pure yellow `[231, 199, 31]` to jump to muddy `[225, 200, 99]`.
4. **10-Bit `RGB10_A2` `128^3` Runtime LUT Rebaking & Broken `.CUBE` Export**:
   - Five regex shader string-mungers rebaked `2,097,152` texels in 10-bit `RGB10_A2` on parameter changes, crushing shadow precision and stalling frame times, while `.CUBE` export dumped an ungraded raw LUT (`26/255` mismatch vs canvas).

### 1.2 Reference Image Color Transfer ("Ref ảnh") Bugs
1. **State Clobbering on Reference Load**:
   - Loading a reference image invoked `synthesizeRecipeFromReferenceFilm()`, secretly overwriting film stock, camera body (`Leica Q3`), lens, color wheels, and scanner settings with a hardcoded `AI_DRIVE_ARCHIVE_PROFILES` entry.
2. **Crippled 2D Transfer & Hard `0.054` Chroma Clamp**:
   - Only a 2x2 `(a, b)` matrix was used instead of 3x3 `(L, a, b)` Monge-Kantorovich transport; `deconfMeanAB` discarded `48%` of reference chromaticity; `mix(baseAB, ..., 0.84)` discarded `84%` of covariance transport; and `0.054 * safeTanh(dChroma / 0.054)` hard-capped chroma transfer at `0.054` OKLab units, making accurate matching impossible.

### 1.3 Codebase Bloat & Performance Bottlenecks
- `20,861` lines (`1,112,432` bytes) containing 3 duplicate recipe dumps (`1,518` lines), `60 KB` fake `AI_DRIVE_ARCHIVE_PROFILES`, 5 regex shader string-mungers (`650` lines), duplicate CPU/GPU 61-band LUT bakers (`901` lines), 2 separate scope systems (`1,444` lines), 3 PNG/Zlib codecs, and `1,020` lines of `.v43` monkey-patch wrappers.

---

## 2. Clean Modular Target Architecture (>55% Code Reduction, >100x–1000x Faster)

### 2.1 File & Asset Topology
- `src/color-science/refMatcher.js`:
  - Exact `sRGB <-> Linear RGB <-> OKLab / OKLCh` & ISO **CIEDE2000 (`ΔE00`)** validator.
  - **3x3 Monge-Kantorovich Linear Optimal Transport** in `(L, a, b)` + **24-Direction Sliced Optimal Transport (SWD)** + **K-Means ($K=6$) Dominant Palette Weighting** + **Fritsch-Carlson 3-Zone Monotone Luminance Anchoring**.
  - Compiles a smooth `33x33x33` OKLab transfer lattice asynchronously in a Web Worker (`< 12 ms`), evaluated at 120fps on GPU via Tetrahedral `sampler3D` with real-time sliders for `Chroma/Palette Match Strength` (default `0.90`), `Luminance Match Strength` (default `0.55`), `Protect Skin Tones` Hue/Chroma Guard, and Björn Ottosson **Analytic OKLab Gamut Compression**.
- `src/color-science/fujiSimulation.js`:
  - Authentic Fujifilm X-Processor 6 simulation engine featuring **FORTE CHROME** (modeled on Fujichrome Fortia SP) + 3 signature X-T6 recipes (**Fortia Chrome**, **Everyday Forte**, **Fortia Nights**), plus **Classic Neg**, **Classic Chrome**, **Reala Ace**, **Nostalgic Neg**, **Eterna**, **Astia**, **Provia**, **Velvia**, and **Acros** (Std / +Ye / +R / +G).
  - Exact mathematical models for **Color Chrome Effect** & **Color Chrome FX Blue** (local OKLCh luminance compression on high-chroma / sky-blue manifolds), **WB Shift R/B (`-9..+9`)**, **DR100/200/400**, **Highlight/Shadow Tone**, and **Grain Weak/Strong Small/Large**.
- `luts/` & `manifest.json`:
  - Calibrated `33x33x33` lossless PNG LUT atlas (`luts/master_atlas_33.png` + individual `luts/<slug>.png`) compiled from open-source manufacturer spectral models (`spektrafilm` CC BY-SA 4.0, `JanLohse/spectral_film_lut` MIT, `RawTherapee HaldCLUT` CC BY-SA 4.0) with `flim`-style linear diffuse-white & 18%-grey anchoring.
- `src/color-science/webglEngine.js`:
  - Strict Linear RGB WebGL2 pipeline with **Custom Tetrahedral `sampler3D` Interpolation** (`texelFetch` Kuhn simplex), **LMS Bradford Chromatic Adaptation**, **Multi-Radius Linear Red-Orange Halation**, **Smooth $C^\infty$ Filmic Toe/Shoulder**, **OKLCh Color Chrome FX**, **Luminance-Mapped Filmgrainer**, and 1:1 GPU `.CUBE` export.
- `index.html`:
  - Streamlined (< 7,000 lines, 100% English) darkroom studio UI with dedicated *Analog Film Stocks* & *Fujifilm Recipes (Forte Chrome)* browser, 3-pane *Before / After / Reference* Split-Screen Comparator, Mini Vectorscope & RGB Parade Ref overlay, and full editing/export workflow.
