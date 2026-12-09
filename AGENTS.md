# AGENTS.md — Film Color Science & Reference Matching Standards

## 1. Non-Negotiable Color Pipeline Laws
1. **NEVER apply film math directly in gamma-encoded sRGB.** Every shader/worker pipeline MUST follow:
   `sRGB Input -> Decode to Linear RGB -> Exposure & WB (LMS Bradford CAT) -> Halation (Red-layer scatter in Linear) -> Film 3D LUT / Subtractive Dye Matrix -> Filmic S-Curve (Toe/Shoulder Roll-off) -> Color Chrome FX -> Luminance-mapped Film Grain -> Encode to sRGB Output`.
2. **3D LUT Standard:** Use WebGL2 `sampler3D` with hardware **Trilinear** or custom **Tetrahedral Interpolation** (minimum 33x33x33 `.cube` or HaldCLUT level 8+). Never use 1D curves alone to fake analog stocks like Portra 400.
3. **Reference Image Color Transfer ("Ref ảnh"):**
   - Strictly FORBIDDEN: RGB channel mean/std matching or independent RGB histogram equalization.
   - REQUIRED: Convert Source and Reference images to **OKLab** perceptual color space. Perform **Monge-Kantorovich Linear Color Transfer** (3x3 covariance matrix matching in `(L, a, b)`) combined with **Sliced Optimal Transport (SWD)**, **K-Means Dominant Palette Weighting**, **3-Zone Luminance Anchoring** (Shadows/Midtones/Highlights), **Skin-Tone Hue Guard**, and **Perceptual Gamut Compression** so skin tones never clip or posterize. Allow separate sliders for `Luminance Match Strength` (default `0.55`) and `Chroma/Palette Match Strength` (default `0.90`), plus `Protect Skin Tones` toggle.
4. **Quantitative Verification:** Every film stock and Ref match test must pass automated Delta-E (`ΔE00`) validation on standard ColorChecker24 + Portrait Skin-Tone patches via headless script and browser inspection at `http://127.0.0.1:8765/index.html`.
