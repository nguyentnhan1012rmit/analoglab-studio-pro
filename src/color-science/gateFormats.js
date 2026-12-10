/**
 * AnalogLab Color Science — Physical Film Gate Formats (Millimeters)
 * Guarantees 100% WYSIWYG resolution independence for Film Grain, Halation PSF,
 * and Tri-Pack Emulsion Optical MTF between interactive preview and 4K/8K tiled export.
 */

export const FILM_GATE_FORMATS = {
  full35: {
    id: 'full35',
    name: '35mm Full-Frame (36 x 24 mm)',
    shortName: '35MM',
    widthMM: 36.0,
    heightMM: 24.0,
    defaultAspect: 0 // Keep photo aspect unless gate crop explicitly chosen
  },
  half35: {
    id: 'half35',
    name: '35mm Half-Frame (18 x 24 mm)',
    shortName: 'HALF-FRAME',
    widthMM: 18.0,
    heightMM: 24.0,
    defaultAspect: 0.75
  },
  cine8: {
    id: 'cine8',
    name: 'Super 8mm Cine (5.79 x 4.01 mm)',
    shortName: 'SUPER 8',
    widthMM: 5.79,
    heightMM: 4.01,
    defaultAspect: 1.44
  },
  xpan: {
    id: 'xpan',
    name: 'Hasselblad XPan (65 x 24 mm)',
    shortName: 'XPAN 65:24',
    widthMM: 65.0,
    heightMM: 24.0,
    defaultAspect: 65 / 24
  },
  mf645: {
    id: 'mf645',
    name: '120 Medium Format 645 (56 x 41.5 mm)',
    shortName: '120 645',
    widthMM: 56.0,
    heightMM: 41.5,
    defaultAspect: 56 / 41.5
  },
  mf67: {
    id: 'mf67',
    name: '120 Medium Format 6x7 (70 x 56 mm)',
    shortName: '120 6x7',
    widthMM: 70.0,
    heightMM: 56.0,
    defaultAspect: 1.25
  },
  lf45: {
    id: 'lf45',
    name: '4x5 Large Format Sheet (127 x 102 mm)',
    shortName: '4x5 SHEET',
    widthMM: 127.0,
    heightMM: 102.0,
    defaultAspect: 1.25
  }
};

// Reference 35mm diagonal in mm: sqrt(36^2 + 24^2) = 43.2666 mm
const DIAG_35MM = Math.hypot(36.0, 24.0);
// Virtual halide sampling density: 2400 virtual grain cells along a 35mm long edge (~66.7 cells/mm)
const CELLS_PER_MM_BASE = 2400.0 / 36.0;

/**
 * Computes resolution-independent physical gate uniforms for a target image/FBO size.
 * Regardless of whether fboW is 1200px (preview) or 8192px (master export),
 * u_virtualGrainDomain stays locked to physical film millimeters!
 */
export function computePhysicalGateUniforms(formatId, imageW, imageH, fboW, fboH) {
  const fmt = FILM_GATE_FORMATS[formatId] || FILM_GATE_FORMATS.full35;
  const diagMM = Math.hypot(fmt.widthMM, fmt.heightMM);
  // Relative optical magnification vs 35mm (Super 8 = 6.18x larger grain/halation; 6x7 = 0.48x finer; 4x5 = 0.27x finer)
  const gateScaleVs35 = DIAG_35MM / diagMM;

  const imgAspect = Math.max(0.2, imageW / Math.max(1, imageH));
  // Fit image aspect cleanly to physical gate diagonal
  const effHeightMM = diagMM / Math.sqrt(imgAspect * imgAspect + 1.0);
  const effWidthMM = effHeightMM * imgAspect;

  const virtualCellsX = effWidthMM * CELLS_PER_MM_BASE;
  const virtualCellsY = effHeightMM * CELLS_PER_MM_BASE;

  // Nyquist anti-aliasing energy preservation when FBO resolution is coarser than virtual crystal grid:
  // Variance of box-averaged white/blue noise scales inversely with sqrt(oversampling ratio), clamped softly
  const fboDiag = Math.hypot(fboW, fboH);
  const virtDiag = Math.hypot(virtualCellsX, virtualCellsY);
  const nyquistClamp = Math.min(1.0, Math.max(0.55, Math.pow(fboDiag / Math.max(1.0, virtDiag), 0.35)));

  return {
    gateScaleVs35,
    virtualDomain: [virtualCellsX, virtualCellsY],
    nyquistGain: nyquistClamp,
    // Normalized halation PSF radius as fraction of frame diagonal (100% invariant across 1K..8K FBOs!)
    psfRadiusScale: gateScaleVs35
  };
}
