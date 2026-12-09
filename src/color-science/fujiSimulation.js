/**
 * AnalogLab Color Science Core — Fujifilm X-Processor 6 Film Simulation Engine
 * Implements:
 *  - FORTE CHROME (X-T6 / Fujichrome Fortia SP) + 3 Signature Recipes:
 *      1. Fortia Chrome (Master Slide)
 *      2. Everyday Forte (Tamed DR200 Daily Nature)
 *      3. Fortia Nights (3200K Tungsten Neon & Cobalt Night)
 *  - Full Fujifilm Base Simulations:
 *      Forte Chrome, Classic Neg, Classic Chrome, Reala Ace, Nostalgic Neg,
 *      Eterna, Astia, Provia, Velvia, Acros
 *  - Color Chrome Effect & Color Chrome FX Blue (local OKLCh luminance compression)
 *  - Bradford WB Shift (R: -9..+9, B: -9..+9), DR100/200/400, H-Tone/S-Tone, Grain Matrix
 */
function initFujiSimulation(root) {
  'use strict';

  function srgbToLinear(u) {
    if (u <= 0.0) return 0.0;
    return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
  }

  function linearToSrgb(x) {
    if (x <= 0.0) return 0.0;
    if (x >= 1.0) return 1.0;
    return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1.0 / 2.4) - 0.055;
  }

  function smoothstep(e0, e1, x) {
    const t = Math.min(1.0, Math.max(0.0, (x - e0) / Math.max(1e-6, e1 - e0)));
    return t * t * (3.0 - 2.0 * t);
  }

  function linearSrgbToOklab(r, g, b) {
    const rr = Math.max(0, r), gg = Math.max(0, g), bb = Math.max(0, b);
    const l = Math.cbrt(0.4122214708 * rr + 0.5363325363 * gg + 0.0514459929 * bb);
    const m = Math.cbrt(0.2119034982 * rr + 0.6806995451 * gg + 0.1073969566 * bb);
    const s = Math.cbrt(0.0883024619 * rr + 0.2817188376 * gg + 0.6299787005 * bb);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  function oklabToLinearSrgbRaw(L, a, b) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return [
      +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ];
  }

  function gamutCompressOklabToLinear(L, a, b) {
    if (L <= 0.0001) return [0, 0, 0];
    if (L >= 0.9999) return [1, 1, 1];
    const Lc = Math.min(1, Math.max(0, L));
    const C = Math.hypot(a, b);
    if (C < 1e-6) {
      const n = oklabToLinearSrgbRaw(Lc, 0, 0);
      return [Math.min(1, Math.max(0, n[0])), Math.min(1, Math.max(0, n[1])), Math.min(1, Math.max(0, n[2]))];
    }
    const ua = a / C, ub = b / C;
    let lo = 0.0, hi = Math.max(C * 1.15, 0.36);
    for (let it = 0; it < 10; it++) {
      const mid = 0.5 * (lo + hi);
      const t = oklabToLinearSrgbRaw(Lc, mid * ua, mid * ub);
      if (t[0] >= -1e-6 && t[1] >= -1e-6 && t[2] >= -1e-6 && t[0] <= 1.000001 && t[1] <= 1.000001 && t[2] <= 1.000001) lo = mid;
      else hi = mid;
    }
    const cMax = Math.max(1e-5, lo);
    const knee = 0.88 * cMax;
    const cOut = C > knee ? knee + Math.max(1e-5, cMax - knee) * (1.0 - Math.exp(-(C - knee) / Math.max(1e-5, cMax - knee))) : C;
    const rgb = oklabToLinearSrgbRaw(Lc, cOut * ua, cOut * ub);
    return [Math.min(1, Math.max(0, rgb[0])), Math.min(1, Math.max(0, rgb[1])), Math.min(1, Math.max(0, rgb[2]))];
  }

  function angleDiffDeg(hDeg, centerDeg) {
    let d = hDeg - centerDeg;
    while (d > 180.0) d -= 360.0;
    while (d < -180.0) d += 360.0;
    return d;
  }

  function hueWindow(hDeg, centerDeg, halfWidthDeg) {
    const d = Math.abs(angleDiffDeg(hDeg, centerDeg));
    if (d >= halfWidthDeg) return 0.0;
    const c = Math.cos((d / halfWidthDeg) * (0.5 * Math.PI));
    return c * c;
  }

  // ---------------------------------------------------------------------------
  // 1. Fujifilm Base Film Simulations Metadata
  // ---------------------------------------------------------------------------
  const FUJI_SIMULATIONS = {
    forte_chrome: {
      id: 'forte_chrome',
      name: 'Forte Chrome',
      badge: 'X-T6 NEW',
      inspiredBy: 'Fujichrome Fortia SP 50',
      category: 'Slide Reversal',
      desc: 'X-T6 flagship ultra-vivid reversal science: deep S-curve shadow density, floral Magenta-Red push, and rich Deep Cobalt skies.',
      isBW: false,
      contrast: 1.24, toe: 0.012, shoulder: 0.992, chromaMult: 1.24
    },
    classic_neg: {
      id: 'classic_neg',
      name: 'Classic Neg',
      badge: 'SUPERIA',
      inspiredBy: 'Fujicolor Superia 100/400',
      category: 'Color Negative',
      desc: 'Crisp street contrast with luminance-dependent color split: cool viridian-cyan shadows paired with copper-amber mid-highlights.',
      isBW: false,
      contrast: 1.16, toe: 0.018, shoulder: 0.985, chromaMult: 0.98
    },
    classic_chrome: {
      id: 'classic_chrome',
      name: 'Classic Chrome',
      badge: 'EDITORIAL',
      inspiredBy: '20th-Century Documentary Magazine',
      category: 'Editorial Slide',
      desc: 'Restrained saturation in reds and oranges, grounded shadow density, and cool cyan-slate sky separation.',
      isBW: false,
      contrast: 1.14, toe: 0.016, shoulder: 0.982, chromaMult: 0.86
    },
    reala_ace: {
      id: 'reala_ace',
      name: 'Reala Ace',
      badge: 'X-PROC 5/6',
      inspiredBy: 'Fujicolor Superia Reala 100',
      category: 'True-to-Life Negative',
      desc: 'Neutral 4th-cyan-layer fidelity with natural porcelain-peach skin tones and crisp shadow definition.',
      isBW: false,
      contrast: 1.07, toe: 0.015, shoulder: 0.990, chromaMult: 1.02
    },
    nostalgic_neg: {
      id: 'nostalgic_neg',
      name: 'Nostalgic Neg',
      badge: 'AMBER 70s',
      inspiredBy: '1970s American New Color',
      category: 'Color Negative',
      desc: 'Warm golden-amber highlights, open shadow gradation, and rich emerald-chestnut shadow depth.',
      isBW: false,
      contrast: 1.03, toe: 0.022, shoulder: 0.984, chromaMult: 1.05
    },
    eterna: {
      id: 'eterna',
      name: 'Eterna Cinema',
      badge: 'CINE',
      inspiredBy: 'Fujifilm Eterna 500T Motion Picture',
      category: 'Motion Picture',
      desc: 'Wide 12-stop logarithmic highlight latitude, understated cinema saturation, and soft slate-cyan shadows.',
      isBW: false,
      contrast: 0.88, toe: 0.028, shoulder: 0.968, chromaMult: 0.80
    },
    astia: {
      id: 'astia',
      name: 'Astia / Soft',
      badge: 'PORTRAIT',
      inspiredBy: 'Fujichrome Astia 100F',
      category: 'Portrait Slide',
      desc: 'Silky coral-peach skin gradation, refined midtone vividness, and gentle studio highlight roll-off.',
      isBW: false,
      contrast: 1.02, toe: 0.016, shoulder: 0.990, chromaMult: 1.06
    },
    provia: {
      id: 'provia',
      name: 'Provia / Standard',
      badge: 'STD',
      inspiredBy: 'Fujichrome Provia 100F',
      category: 'Standard Slide',
      desc: 'Reference Fujifilm standard color reproduction with balanced contrast and pure cerulean skies.',
      isBW: false,
      contrast: 1.06, toe: 0.012, shoulder: 0.994, chromaMult: 1.05
    },
    velvia: {
      id: 'velvia',
      name: 'Velvia / Vivid',
      badge: 'VIVID',
      inspiredBy: 'Fujichrome Velvia 50',
      category: 'Landscape Slide',
      desc: 'High-gamma landscape transparency with lush emerald foliage, golden sunlight, and deep D-max blacks.',
      isBW: false,
      contrast: 1.20, toe: 0.010, shoulder: 0.992, chromaMult: 1.22
    },
    acros: {
      id: 'acros',
      name: 'Acros Monochrome',
      badge: 'B&W',
      inspiredBy: 'Fujifilm Neopan 100 Acros II',
      category: 'Monochrome',
      desc: 'Ortho-panchromatic Super Fine-Sigma monochrome with sculpted highlight gradation and deep silver blacks.',
      isBW: true,
      contrast: 1.12, toe: 0.012, shoulder: 0.992, chromaMult: 0.0
    }
  };

  // ---------------------------------------------------------------------------
  // 2. Curated Fujifilm X-Trans VI & Signature Recipes (Highlighting Forte Chrome)
  // ---------------------------------------------------------------------------
  const FUJI_RECIPES = [
    {
      id: 'fortia_chrome',
      name: 'Fortia Chrome',
      sim: 'forte_chrome',
      featured: true,
      tag: 'FORTE CHROME · MASTER',
      desc: 'Pure X-T6 Forte Chrome master slide: deep reversal S-curve, floral Magenta-Red pop, and Deep Cobalt sky.',
      params: { dr: 100, grain: 'weak_small', colorChrome: 2, fxBlue: 1, wbKelvin: 5500, wbShiftR: 1, wbShiftB: 1, hiTone: 0.5, shTone: 1.0, color: 2 }
    },
    {
      id: 'everyday_forte',
      name: 'Everyday Forte',
      sim: 'forte_chrome',
      featured: true,
      tag: 'FORTE CHROME · DAILY',
      desc: 'Fuji X Weekly X-T6 recipe: tames Forte Chrome with DR200 and -0.5 H/S tone for versatile nature & travel.',
      params: { dr: 200, grain: 'weak_small', colorChrome: 1, fxBlue: 0, wbKelvin: 5500, wbShiftR: -1, wbShiftB: 0, hiTone: -0.5, shTone: -0.5, color: 1 }
    },
    {
      id: 'fortia_nights',
      name: 'Fortia Nights',
      sim: 'forte_chrome',
      featured: true,
      tag: 'FORTE CHROME · NIGHT',
      desc: 'Fuji X Weekly X-T6 night recipe: 3200K Tungsten WB (R-3, B+2) + Strong Color Chrome & FX Blue for electric neon.',
      params: { dr: 200, grain: 'weak_large', colorChrome: 2, fxBlue: 2, wbKelvin: 3200, wbShiftR: -3, wbShiftB: 2, hiTone: -1.0, shTone: 0.5, color: 2 }
    },
    {
      id: 'classic_cuban_neg',
      name: 'Classic Cuban Neg',
      sim: 'classic_neg',
      featured: false,
      tag: 'CLASSIC NEG',
      desc: 'Warm sunlit street documentary look with cyan-emerald shadow depth and copper-gold highlights.',
      params: { dr: 400, grain: 'strong_large', colorChrome: 2, fxBlue: 2, wbKelvin: 5500, wbShiftR: 4, wbShiftB: -5, hiTone: -1.5, shTone: 1.0, color: 3 }
    },
    {
      id: 'kodachrome_classic_chrome',
      name: 'Kodachrome 64 Editorial',
      sim: 'classic_chrome',
      featured: false,
      tag: 'CLASSIC CHROME',
      desc: 'Archival National Geographic editorial tone with grounded shadow toe and warm golden midtones.',
      params: { dr: 200, grain: 'weak_small', colorChrome: 2, fxBlue: 1, wbKelvin: 5500, wbShiftR: 2, wbShiftB: -3, hiTone: 0.0, shTone: 0.5, color: 1 }
    },
    {
      id: 'reala_ace_daylight',
      name: 'Reala Ace True Daylight',
      sim: 'reala_ace',
      featured: false,
      tag: 'REALA ACE',
      desc: 'Clean X-Processor 6 portrait & landscape recipe with faithful skin tones and 4th-layer emerald separation.',
      params: { dr: 200, grain: 'weak_small', colorChrome: 1, fxBlue: 1, wbKelvin: 5500, wbShiftR: 1, wbShiftB: -1, hiTone: -0.5, shTone: 0.0, color: 1 }
    },
    {
      id: 'american_new_color_70s',
      name: '1970s Summer Amber',
      sim: 'nostalgic_neg',
      featured: false,
      tag: 'NOSTALGIC NEG',
      desc: 'Stephen Shore / William Eggleston golden-hour warmth with soft highlights and lush shadow detail.',
      params: { dr: 400, grain: 'weak_large', colorChrome: 2, fxBlue: 1, wbKelvin: 5500, wbShiftR: 3, wbShiftB: -4, hiTone: -1.5, shTone: -0.5, color: 2 }
    },
    {
      id: 'eterna_anamorphic',
      name: 'Eterna Cinema Scope',
      sim: 'eterna',
      featured: false,
      tag: 'ETERNA',
      desc: 'Wide-latitude cinema grade with cool slate-teal shadows and gentle highlight roll-off.',
      params: { dr: 400, grain: 'weak_small', colorChrome: 1, fxBlue: 1, wbKelvin: 5200, wbShiftR: -2, wbShiftB: 2, hiTone: -2.0, shTone: -1.0, color: 0 }
    },
    {
      id: 'astia_portrait_silk',
      name: 'Astia Portrait Silk',
      sim: 'astia',
      featured: false,
      tag: 'ASTIA',
      desc: 'Luminous bridal & editorial portrait recipe protecting delicate peach-rose skin gradations.',
      params: { dr: 200, grain: 'off', colorChrome: 1, fxBlue: 0, wbKelvin: 5500, wbShiftR: 1, wbShiftB: 0, hiTone: -1.0, shTone: -0.5, color: 0 }
    },
    {
      id: 'acros_tokyo_silver',
      name: 'Acros +R Street Silver',
      sim: 'acros',
      featured: false,
      tag: 'ACROS B&W',
      desc: 'High-microcontrast Neopan Acros II monochrome with dramatic darkened skies and crisp silver grain.',
      params: { dr: 200, grain: 'strong_small', colorChrome: 0, fxBlue: 0, wbKelvin: 5500, wbShiftR: 0, wbShiftB: 0, hiTone: 1.0, shTone: 2.0, color: 0 }
    }
  ];

  const FUJI_GRAIN_PRESETS = {
    off:          { grainAmt: 0,  grainSize: 22, grainRough: 35, label: 'Off' },
    weak_small:   { grainAmt: 16, grainSize: 20, grainRough: 38, label: 'Weak · Small' },
    weak_large:   { grainAmt: 18, grainSize: 44, grainRough: 46, label: 'Weak · Large' },
    strong_small: { grainAmt: 34, grainSize: 22, grainRough: 48, label: 'Strong · Small' },
    strong_large: { grainAmt: 38, grainSize: 48, grainRough: 56, label: 'Strong · Large' }
  };

  // ---------------------------------------------------------------------------
  // 3. Exact Mathematical Operators: Color Chrome FX, FX Blue, H/S Tone & Sim LUTs
  // ---------------------------------------------------------------------------
  function applyColorChromeOKLab(L, a, b, ccLevel, fxBlueLevel) {
    if (ccLevel <= 0 && fxBlueLevel <= 0) return [L, a, b];
    const C = Math.hypot(a, b);
    if (C < 1e-5) return [L, a, b];

    let Lout = L;
    let Cout = C;
    let hRad = Math.atan2(b, a);
    const hDeg = hRad * (180.0 / Math.PI);
    const hDegPos = hDeg < 0 ? hDeg + 360.0 : hDeg;

    // 1. Color Chrome Effect: compress L locally on high-saturation pixels (protects neutral & pale skin)
    if (ccLevel > 0) {
      const alphaCC = ccLevel === 1 ? 0.48 : 1.0;
      const satMask = smoothstep(0.058, 0.21, C);
      // Reduce effect on human skin hue (~44 deg) so skin stays luminous
      const skinShield = 1.0 - 0.55 * hueWindow(hDegPos, 46.0, 26.0) * (1.0 - smoothstep(0.11, 0.18, C));
      const lumEnv = smoothstep(0.08, 0.30, Lout) * (1.0 - 0.32 * smoothstep(0.84, 1.0, Lout));
      Lout -= 0.082 * alphaCC * satMask * lumEnv * skinShield;
      Cout += 0.011 * alphaCC * satMask * (1.0 - 0.45 * satMask) * skinShield;
    }

    // 2. Color Chrome FX Blue: Polarizer-like cobalt depth on sky/cyan-blue hues (~248 deg OKLCh)
    if (fxBlueLevel > 0) {
      const alphaFXB = fxBlueLevel === 1 ? 0.50 : 1.0;
      const wBlue = hueWindow(hDegPos, 248.0, 52.0) * smoothstep(0.028, 0.135, C);
      if (wBlue > 1e-4) {
        Lout -= 0.102 * alphaFXB * wBlue * smoothstep(0.16, 0.56, Lout);
        Cout *= (1.0 + 0.15 * alphaFXB * wBlue);
        // Subtle pull toward deep cobalt (~258 deg)
        const pullRad = 0.045 * alphaFXB * wBlue;
        hRad += (hDegPos < 258.0 ? pullRad : -pullRad * 0.5);
      }
    }

    Lout = Math.min(1.0, Math.max(0.0, Lout));
    return [Lout, Cout * Math.cos(hRad), Cout * Math.sin(hRad)];
  }

  // Analytic C^infinity Filmic Odds-Power S-Curve with EXACT fixed point y(pivot) == pivot
  // Zero piecewise split, zero C1 kink, exact y(0) = toeFloor, y(1) = shoulderCeil.
  function evalFujiBaseCurveL(L, contrast, toeFloor, shoulderCeil) {
    if (L <= 0.0) return toeFloor;
    if (L >= 1.0) return shoulderCeil;
    const p = 0.5688; // Exact OKLab L of 18% middle grey (lin = 0.184, sRGB = 119)
    const span = Math.max(1e-4, shoulderCeil - toeFloor);
    const q = Math.min(0.98, Math.max(0.02, (p - toeFloor) / span));
    const a = q * Math.pow(L / p, contrast);
    const b = (1.0 - q) * Math.pow((1.0 - L) / (1.0 - p), contrast);
    return toeFloor + span * (a / Math.max(1e-12, a + b));
  }

  function evaluateFujiBaseSimulationLinear(simId, rLin, gLin, bLin) {
    const spec = FUJI_SIMULATIONS[simId] || FUJI_SIMULATIONS.provia;

    if (spec.isBW) {
      // Neopan Acros II ortho-panchromatic silver response (deep sky blue filter, luminous green)
      const yLin = Math.max(0.0, 0.255 * rLin + 0.675 * gLin + 0.070 * bLin);
      const [L0] = linearSrgbToOklab(yLin, yLin, yLin);
      const L1 = evalFujiBaseCurveL(L0, spec.contrast, spec.toe, spec.shoulder);
      return gamutCompressOklabToLinear(L1, -0.0004, -0.0008);
    }

    const [L0, a0, b0] = linearSrgbToOklab(rLin, gLin, bLin);
    let L = evalFujiBaseCurveL(L0, spec.contrast, spec.toe, spec.shoulder);
    const C0 = Math.hypot(a0, b0);

    // Strictly preserve neutral grey axis (C0 == 0 => C == 0, a == 0, b == 0)!
    if (C0 < 1e-6) {
      return gamutCompressOklabToLinear(L, 0.0, 0.0);
    }

    let C = C0 * spec.chromaMult;
    let hRad = Math.atan2(b0, a0);
    const hDeg = (hRad * 180.0 / Math.PI + 360.0) % 360.0;
    const chromaGate = smoothstep(0.006, 0.038, C0);

    if (simId === 'forte_chrome') {
      // FORTE CHROME (Fujichrome Fortia SP):
      // 1) Floral / Sunset Magenta-Red push (excludes moderate portrait skin at ~46 deg)
      const wRedFloral = (hueWindow(hDeg, 18.0, 28.0) + hueWindow(hDeg, 342.0, 32.0)) * smoothstep(0.048, 0.12, C0);
      const wSunset = hueWindow(hDeg, 52.0, 22.0) * smoothstep(0.095, 0.16, C0);
      const wCobalt = hueWindow(hDeg, 250.0, 48.0);
      const wEmerald = hueWindow(hDeg, 142.0, 42.0);
      const wSkin = hueWindow(hDeg, 46.0, 22.0) * (1.0 - smoothstep(0.09, 0.14, C0));

      // Push florals/reds toward Fortia magenta-crimson (-6.5 deg) & deepen richness
      hRad -= (0.113 * wRedFloral + 0.055 * wSunset) * chromaGate;
      // Push cyan-blues toward Deep Cobalt (+5 deg) & darken sky transparency density
      hRad += 0.088 * wCobalt * chromaGate;
      // Push yellow-greens toward pure emerald (+4 deg)
      hRad += 0.070 * wEmerald * chromaGate;

      C *= (1.0 + 0.14 * wRedFloral + 0.16 * wCobalt + 0.08 * wEmerald - 0.14 * wSkin);
      L -= (0.042 * wCobalt + 0.028 * wRedFloral) * smoothstep(0.18, 0.72, L);
    } else if (simId === 'classic_neg') {
      // Classic Neg: viridian-cyan shadows, warm copper-amber mid-highlights, muted skin
      const wRed = hueWindow(hDeg, 28.0, 34.0);
      const wGreen = hueWindow(hDeg, 140.0, 45.0);
      const wSky = hueWindow(hDeg, 240.0, 45.0);
      hRad += (0.065 * wRed + 0.105 * wGreen - 0.060 * wSky) * chromaGate;
      C *= (1.0 - 0.08 * wGreen + 0.06 * wRed);
      const aSplit = (-0.0085 * (1.0 - L) + 0.0055 * L) * chromaGate;
      const bSplit = (-0.0055 * (1.0 - L) + 0.0075 * L) * chromaGate;
      return gamutCompressOklabToLinear(L, C * Math.cos(hRad) + aSplit, C * Math.sin(hRad) + bSplit);
    } else if (simId === 'classic_chrome') {
      const wWarm = hueWindow(hDeg, 35.0, 42.0);
      const wSky = hueWindow(hDeg, 245.0, 48.0);
      const wGreen = hueWindow(hDeg, 138.0, 44.0);
      hRad += (0.050 * wWarm - 0.085 * wSky + 0.075 * wGreen) * chromaGate;
      C *= (1.0 - 0.14 * wWarm - 0.12 * wGreen + 0.04 * wSky);
      L -= 0.025 * wSky * smoothstep(0.25, 0.80, L);
    } else if (simId === 'reala_ace') {
      const wGreen = hueWindow(hDeg, 138.0, 42.0);
      const wSkin = hueWindow(hDeg, 46.0, 24.0);
      hRad += 0.065 * wGreen * chromaGate;
      C *= (1.0 - 0.05 * wSkin + 0.04 * wGreen);
    } else if (simId === 'nostalgic_neg') {
      const hiW = smoothstep(0.42, 0.88, L) * chromaGate;
      const shW = (1.0 - smoothstep(0.12, 0.48, L)) * chromaGate;
      const aOut = C * Math.cos(hRad) + 0.0055 * hiW - 0.0045 * shW;
      const bOut = C * Math.sin(hRad) + 0.0155 * hiW + 0.0040 * shW;
      return gamutCompressOklabToLinear(L, aOut, bOut);
    } else if (simId === 'eterna') {
      const shW = (1.0 - smoothstep(0.10, 0.52, L)) * chromaGate;
      const aOut = C * Math.cos(hRad) - 0.0055 * shW;
      const bOut = C * Math.sin(hRad) - 0.0050 * shW;
      return gamutCompressOklabToLinear(L, aOut, bOut);
    } else if (simId === 'astia') {
      const wSkin = hueWindow(hDeg, 46.0, 26.0);
      C *= (1.0 - 0.08 * wSkin);
      L += 0.014 * wSkin * smoothstep(0.35, 0.78, L);
    } else if (simId === 'velvia') {
      const wGreen = hueWindow(hDeg, 138.0, 45.0);
      const wSky = hueWindow(hDeg, 248.0, 48.0);
      const wSkin = hueWindow(hDeg, 46.0, 22.0);
      C *= (1.0 + 0.12 * wGreen + 0.10 * wSky - 0.10 * wSkin);
      L -= 0.032 * wSky * smoothstep(0.20, 0.75, L);
    }

    return gamutCompressOklabToLinear(L, C * Math.cos(hRad), C * Math.sin(hRad));
  }

  // Build 33x33x33 RGBA8 sRGB-in -> sRGB-out 3D LUT for compatibility
  const _lutCache = new Map();
  const _lutFloatCache = new Map();

  function buildFujiSimLut3D(simId, N) {
    const size = N || 33;
    const key = simId + '_' + size;
    if (_lutCache.has(key)) return _lutCache.get(key);

    const data = new Uint8Array(size * size * size * 4);
    const inv = 1.0 / (size - 1);
    let p = 0;
    for (let bz = 0; bz < size; bz++) {
      const bl = srgbToLinear(bz * inv);
      for (let gy = 0; gy < size; gy++) {
        const gl = srgbToLinear(gy * inv);
        for (let rx = 0; rx < size; rx++) {
          const rl = srgbToLinear(rx * inv);
          const outLin = evaluateFujiBaseSimulationLinear(simId, rl, gl, bl);
          data[p]     = Math.round(linearToSrgb(outLin[0]) * 255.0);
          data[p + 1] = Math.round(linearToSrgb(outLin[1]) * 255.0);
          data[p + 2] = Math.round(linearToSrgb(outLin[2]) * 255.0);
          data[p + 3] = 255;
          p += 4;
        }
      }
    }
    _lutCache.set(key, data);
    return data;
  }

  // Build 33x33x33 RGBA32F sRGB-in -> Linear-RGB-out 3D LUT for WebGL2 RGBA16F sampler3D
  // Zero 8-bit shadow quantization!
  function buildFujiSimLut3DFloat(simId, N) {
    const size = N || 33;
    const key = simId + '_f32_' + size;
    if (_lutFloatCache.has(key)) return _lutFloatCache.get(key);

    const data = new Float32Array(size * size * size * 4);
    const inv = 1.0 / (size - 1);
    let p = 0;
    for (let bz = 0; bz < size; bz++) {
      const bl = srgbToLinear(bz * inv);
      for (let gy = 0; gy < size; gy++) {
        const gl = srgbToLinear(gy * inv);
        for (let rx = 0; rx < size; rx++) {
          const rl = srgbToLinear(rx * inv);
          const outLin = evaluateFujiBaseSimulationLinear(simId, rl, gl, bl);
          data[p]     = linearToSrgb(outLin[0]);
          data[p + 1] = linearToSrgb(outLin[1]);
          data[p + 2] = linearToSrgb(outLin[2]);
          data[p + 3] = 1.0;
          p += 4;
        }
      }
    }
    _lutFloatCache.set(key, data);
    return data;
  }

  const API = {
    FUJI_SIMULATIONS,
    FUJI_RECIPES,
    FUJI_GRAIN_PRESETS,
    applyColorChromeOKLab,
    evalFujiBaseCurveL,
    evaluateFujiBaseSimulationLinear,
    buildFujiSimLut3D,
    buildFujiSimLut3DFloat
  };
  root.FujiSimulationEngine = API;
  return API;
}

const FujiSimulationEngine = initFujiSimulation(typeof globalThis !== 'undefined' ? globalThis : self);
export { FujiSimulationEngine };
export default FujiSimulationEngine;
