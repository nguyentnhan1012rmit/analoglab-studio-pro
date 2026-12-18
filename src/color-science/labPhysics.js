/**
 * AnalogLab Color Science — Photochemical Lab Scanner, Print Media & Push/Pull Chemistry
 * Models:
 *  1. Dual Calibration Mode:
 *     - 'neutral'   : Strict Neutral Reference (locks R=G=B greyscale axis for color-chart fidelity)
 *     - 'authentic' : Authentic Minilab / Darkroom Scan (D-min paper ivory, D-max shadow veil & split-zone dye casts)
 *  2. Scanner & Print Paper Profiles:
 *     - 'bypass'    : Direct Transparency / Flat Linear Scan
 *     - 'frontier'  : Fujifilm Frontier SP-3000 + Crystal Archive DPII
 *     - 'noritsu'   : Noritsu Koki HS-1800 + Kodak Endura Premier
 *     - 'flextight' : Hasselblad Flextight X5 Virtual Drum CCD
 *     - 'kodak2383' : ARRISCAN + Kodak Vision 2383 Cinema Print Film
 *     - 'ilford_mg' : Darkroom Enlarger + Ilford Multigrade Fiber Silver Paper
 *  3. Push / Pull Development Chemistry (-2.0 .. +3.0 EV stops):
 *     - Modulates Status-M gamma slope, shadow D-min chemical fog crossover, highlight shoulder, and halide grain clump.
 */

export const LAB_SCANNERS = {
  bypass: {
    id: 'bypass',
    name: 'Direct Linear Scan (Bypass Paper)',
    shortName: 'DIRECT',
    contrastDelta: 0.0,
    toeFloor: 0.0,
    shoulderCeil: 1.0,
    dMinRgb: [1.0, 1.0, 1.0],
    shadowTintOklab: [0.0, 0.0],
    hiTintOklab: [0.0, 0.0],
    chromaScale: 1.0
  },
  frontier: {
    id: 'frontier',
    name: 'Fujifilm Frontier SP-3000 · Crystal Archive',
    shortName: 'FRONTIER SP-3000',
    contrastDelta: 0.08,
    toeFloor: 0.014,
    shoulderCeil: 0.976,
    dMinRgb: [0.988, 0.982, 0.966],
    shadowTintOklab: [-0.0045, -0.0035], // Subtle cool pine-cyan shadow grounding
    hiTintOklab: [0.0018, 0.0065],       // Creamy warm paper-ivory shoulder
    chromaScale: 1.04
  },
  noritsu: {
    id: 'noritsu',
    name: 'Noritsu Koki HS-1800 · Kodak Endura',
    shortName: 'NORITSU HS-1800',
    contrastDelta: 0.03,
    toeFloor: 0.020,
    shoulderCeil: 0.982,
    dMinRgb: [0.992, 0.985, 0.970],
    shadowTintOklab: [0.0015, 0.0030],   // Open warm-neutral shadow latitude
    hiTintOklab: [0.0022, 0.0080],       // Soft pastel honey-ivory highlight
    chromaScale: 1.01
  },
  flextight: {
    id: 'flextight',
    name: 'Hasselblad Flextight X5 · Virtual Drum',
    shortName: 'FLEXTIGHT X5',
    contrastDelta: 0.04,
    toeFloor: 0.006,
    shoulderCeil: 0.994,
    dMinRgb: [0.996, 0.996, 0.994],
    shadowTintOklab: [0.0, 0.0],
    hiTintOklab: [0.0, 0.0015],
    chromaScale: 1.02
  },
  kodak2383: {
    id: 'kodak2383',
    name: 'ARRISCAN · Kodak Vision 2383 Print',
    shortName: 'KODAK 2383 PRINT',
    contrastDelta: 0.14,
    toeFloor: 0.008,
    shoulderCeil: 0.972,
    dMinRgb: [0.985, 0.976, 0.948],
    shadowTintOklab: [-0.0075, -0.0095], // Signature cinema teal-sapphire D-max toe
    hiTintOklab: [0.0030, 0.0125],       // Theatrical tungsten-amber print highlight
    chromaScale: 1.05
  },
  ilford_mg: {
    id: 'ilford_mg',
    name: 'Darkroom Enlarger · Ilford Multigrade Fiber',
    shortName: 'ILFORD MG FIBER',
    contrastDelta: 0.10,
    toeFloor: 0.010,
    shoulderCeil: 0.984,
    dMinRgb: [0.988, 0.986, 0.978],
    shadowTintOklab: [-0.0008, -0.0022], // Subtle selenium cool silver-black
    hiTintOklab: [0.0006, 0.0038],       // Warm baryta fiber paper base
    chromaScale: 0.0
  }
};

/**
 * Recommends the physically authentic default scanner/paper pairing for a film stock.
 */
export const BW_DEVELOPERS = {
  none:    { id: 'none',    gammaMult: 1.00, toeShift: 0.000, grainAmp: 1.00, grainSizeOff: 0.0,  clarityBoost: 0.00 },
  d76:     { id: 'd76',     gammaMult: 1.03, toeShift: 0.004, grainAmp: 0.90, grainSizeOff: -4.0, clarityBoost: 0.04 },
  hc110:   { id: 'hc110',   gammaMult: 1.13, toeShift: -0.003, grainAmp: 1.06, grainSizeOff: 2.0, clarityBoost: 0.08 },
  rodinal: { id: 'rodinal', gammaMult: 1.08, toeShift: 0.001, grainAmp: 1.20, grainSizeOff: 6.0,  clarityBoost: 0.18 }
};

export function getRecommendedScannerForStock(stock) {
  if (!stock) return 'bypass';
  if (stock.category === 'bw') return 'ilford_mg';
  if (stock.process === 'ECN-2') return 'kodak2383';
  if (stock.category === 'slide' || stock.process === 'E-6' || stock.process === 'K-14') return 'flextight';
  if (stock.brand === 'Fujifilm') return 'frontier';
  if (stock.brand === 'Kodak') return 'noritsu';
  return 'frontier';
}

/**
 * Computes physical Push/Pull development, B&W Developer & Lab Scanner shader parameters.
 * pushPullEv: -2.0 (Pull 2 stops: softer contrast, finer grain, open shadows)
 *          to +3.0 (Push 3 stops: steeper gamma, warm-magenta/cyan base fog crossover, coarser grain clump)
 */
export function computeLabChemistryUniforms(state) {
  const bypassChem = Boolean(state.moduleBypass?.chemistry);
  const calibAuthentic = !bypassChem && state.calibMode === 'authentic';
  const prof = LAB_SCANNERS[state.scannerProfile] || LAB_SCANNERS.bypass;
  const dev = bypassChem ? BW_DEVELOPERS.none : (BW_DEVELOPERS[state.bwDeveloper] || BW_DEVELOPERS.none);
  const pp = bypassChem ? 0.0 : Math.max(-2.0, Math.min(3.0, Number(state.pushPullEv) || 0.0));

  // Push development increases H&D gamma slope (~13% per stop); Pull lowers gamma (~11% per stop)
  const pushGammaMult = pp >= 0 ? (1.0 + pp * 0.13) : (1.0 + pp * 0.10);
  // Push lifts chemical base fog D-min slightly & introduces subtle green/magenta-blue shadow crossover
  const pushFogLift = pp > 0 ? pp * 0.010 : 0.0;
  const pushFogAB = pp > 0 ? [pp * 0.0028, -pp * 0.0036] : [0.0, 0.0];

  // Grain amplification from prolonged developer immersion (Push) or fine-grain solvent effect (Pull)
  const grainAmpMult = (pp >= 0 ? (1.0 + pp * 0.22) : Math.max(0.65, 1.0 + pp * 0.14)) * dev.grainAmp;
  const grainSizeOffset = pp * 4.5 + dev.grainSizeOff;

  const activeAuthenticity = calibAuthentic ? 1.0 : 0.0;

  return {
    gammaMult: pushGammaMult * dev.gammaMult * (1.0 + prof.contrastDelta * (calibAuthentic ? 1.0 : 0.45)),
    toeFloor: Math.max(0, prof.toeFloor * activeAuthenticity + pushFogLift + dev.toeShift),
    shoulderCeil: 1.0 - (1.0 - prof.shoulderCeil) * activeAuthenticity,
    dMinRgb: calibAuthentic ? prof.dMinRgb : [1.0, 1.0, 1.0],
    shadowTintAB: [
      prof.shadowTintOklab[0] * activeAuthenticity + pushFogAB[0],
      prof.shadowTintOklab[1] * activeAuthenticity + pushFogAB[1]
    ],
    hiTintAB: [
      prof.hiTintOklab[0] * activeAuthenticity,
      prof.hiTintOklab[1] * activeAuthenticity
    ],
    chromaScale: prof.chromaScale === 0 ? 0.0 : (1.0 + (prof.chromaScale - 1.0) * activeAuthenticity),
    grainAmpMult,
    grainSizeOffset,
    devClarityBoost: dev.clarityBoost
  };
}
