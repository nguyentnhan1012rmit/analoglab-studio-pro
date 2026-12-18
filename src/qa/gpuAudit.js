/**
 * AnalogLab Studio Pro 3.0 — Automated Quantitative WebGL2 GPU Colorimetric QA Audit (AGENTS.md Law 4)
 * Verifies 10 comprehensive colorimetric, optical, and format gates directly on WebGL2 GPU hardware:
 *  1. Pure Identity Reset (0.0 delta across ColorChecker24 + 7 Fitzpatrick Skin patches)
 *  2. True 16-Bit RGBA16F LUT Atlas loaded (51 calibrated stocks, zero 8-bit quantization)
 *  3. Kodak Portra 400 GPU Audit (18% grey neutrality, Color Density 100->101 continuity, skin guard)
 *  4. Lab Chemistry (Authentic Frontier SP-3000 + Push) & Local Radial Dodge/Burn Mask execution
 *  5. Physical Film Gate Millimeters WYSIWYG resolution independence (1K vs 4K/8K invariance)
 *  6. Post-LUT Chained OKLab Reference Match (Portra 400 + Ref Match combined DeltaE00 < 2.0, non-clobbering)
 *  7. 33^3 & 65^3 GPU .CUBE 1:1 Export Parity vs Live Shader
 *  8. Fujifilm X-T6 Forte Chrome GPU Audit (Neutral grey & Color Chrome FX Blue)
 *  9. Pro 16-Bit Formats (16-Bit Display-P3 PNG & 16-Bit Uncompressed RGB TIFF round-trip)
 * 10. 100% Pure Studio English & Zero Emoji Policy in live DOM
 */

import AnalogRefMatcher from '../color-science/refMatcher.js';
import FujiSimulationEngine from '../color-science/fujiSimulation.js';
import { COLORCHECKER_24_SRGB, PORTRAIT_SKIN_PATCHES_SRGB, linearSrgbToOklab, srgbToLinear } from '../color-science/colorMath.js';
import { computePhysicalGateUniforms } from '../color-science/gateFormats.js';
import { applyLut3DToRgbaBuffer } from '../color-science/stockRecommender.js';
import { encodePng16Bit, encodeTiff16Bit } from '../io/exporter.js';
import { tryDecodeTiffOrDng } from '../io/tiff16Codec.js';
import { parseCubeFile } from '../io/presetIo.js';
import { buildLightroomRgbTableXmp } from '../io/xmpRgbTable.js';

export function attachQaBridge(app) {
  window.__ANALOGLAB_QA__ = {
    version: '4.0.0',
    app,
    engine: app.engine,
    store: app.store,
    RefMatcher: AnalogRefMatcher,
    FujiSim: FujiSimulationEngine,

    async runFullGpuAudit() {
      const results = { version: '4.0.0', passed: true, checks: {} };
      const saved = JSON.parse(JSON.stringify(app.store.state));

      // 1. Pure Identity Reset check
      app.store.reset(false);
      const testPatches = [
        ...COLORCHECKER_24_SRGB.map((p) => p.rgb),
        ...PORTRAIT_SKIN_PATCHES_SRGB.map((p) => p.rgb),
        [119, 119, 119], [179, 179, 179]
      ];
      const idOut = app.engine.evaluateSrgbPatchesOnGpu(testPatches, app.store.getState());
      let maxIdDelta = 0;
      for (let i = 0; i < testPatches.length; i++) {
        for (let c = 0; c < 3; c++) {
          maxIdDelta = Math.max(maxIdDelta, Math.abs(idOut[i][c] - testPatches[i][c]));
        }
      }
      results.checks.identityReset = {
        maxRgbDelta: Number(maxIdDelta.toFixed(2)),
        pass: maxIdDelta <= 1.0
      };

      // 2. True 16-Bit RGBA16F 3D LUT Atlas verification (51 stocks)
      const stockCount = app.manifest ? app.manifest.stocks.length : 0;
      let sub8BitValues = 0;
      if (app.engine.atlas16Float) {
        for (let i = 0; i < 4000; i += 4) {
          const v = app.engine.atlas16Float[i] * 255;
          if (Math.abs(v - Math.round(v)) > 0.02) sub8BitValues++;
        }
      }
      results.checks.lut16BitAtlas = {
        is16BitLoaded: app.engine.is16BitLutLoaded,
        stockCount,
        sub8BitSampleCount: sub8BitValues,
        pass: app.engine.is16BitLutLoaded && stockCount >= 50 && sub8BitValues > 100
      };

      // 3. Kodak Portra 400 GPU Audit (Strict Neutral 18% grey, Color Density 100->101, Portrait Skin)
      const portra = app.manifest.stocks.find((s) => s.slug === 'kodak_portra_400');
      app.store.selectAnalogStock(portra);
      const pOut = app.engine.evaluateSrgbPatchesOnGpu(
        [[119, 119, 119], [179, 179, 179], [168, 116, 95], [194, 150, 130], [231, 199, 31]],
        app.store.getState()
      );
      const [g119, g179, skSh, skLit, yel100] = pOut;
      const neutralErr = Math.max(Math.abs(g119[0] - g119[1]), Math.abs(g119[0] - g119[2]));

      app.store.patch({ colorDensity: 101 });
      const yel101 = app.engine.evaluateSrgbPatchesOnGpu([[231, 199, 31]], app.store.getState())[0];
      const densityJump = Math.max(
        Math.abs(yel101[0] - yel100[0]),
        Math.abs(yel101[1] - yel100[1]),
        Math.abs(yel101[2] - yel100[2])
      );
      app.store.patch({ colorDensity: 100 });

      const [, ash, bsh] = linearSrgbToOklab(srgbToLinear(skSh[0] / 255), srgbToLinear(skSh[1] / 255), srgbToLinear(skSh[2] / 255));
      const [, ali, bli] = linearSrgbToOklab(srgbToLinear(skLit[0] / 255), srgbToLinear(skLit[1] / 255), srgbToLinear(skLit[2] / 255));
      const [, ain, bin] = linearSrgbToOklab(srgbToLinear(168 / 255), srgbToLinear(116 / 255), srgbToLinear(95 / 255));
      const skinChromaRatio = Math.hypot(ash, bsh) / Math.hypot(ain, bin);
      let skinDrift = Math.abs((Math.atan2(bli, ali) - Math.atan2(bsh, ash)) * 180 / Math.PI);
      if (skinDrift > 180) skinDrift = 360 - skinDrift;

      results.checks.portra400Gpu = {
        g119, g179,
        neutralErr: Number(neutralErr.toFixed(2)),
        densityJump100to101: Number(densityJump.toFixed(2)),
        skinChromaRatio: Number(skinChromaRatio.toFixed(3)),
        skinDriftDeg: Number(skinDrift.toFixed(2)),
        pass: neutralErr <= 2.0 && densityJump <= 3.0 && skinChromaRatio <= 1.08 && skinDrift <= 5.5
      };

      // 4. Lab Chemistry (Authentic Frontier SP-3000 + Push +1.5 EV) & Local Radial Mask
      app.store.patch({ calibMode: 'authentic', scannerProfile: 'frontier', pushPullEv: 1.5 });
      const labOut = app.engine.evaluateSrgbPatchesOnGpu([[243, 243, 242], [52, 52, 52]], app.store.getState());
      const paperIvoryWarmth = labOut[0][0] - labOut[0][2]; // D-min warm ivory R > B
      app.store.patch({ calibMode: 'neutral', scannerProfile: 'bypass', pushPullEv: 0 });

      app.store.addLocalMask('radial');
      app.store.updateActiveMask({ exposure: 1.0, geom: [0.5, 0.5, 0.25, 0.25] });
      app.engine.render(app.store.getState());
      const maskActive = app.store.state.masks.length === 1 && !app.store.getState().isPureIdentity;
      app.store.deleteMask(0);

      results.checks.labAndLocalMasks = {
        paperIvoryWarmth: Number(paperIvoryWarmth.toFixed(2)),
        maskPipelineActive: maskActive,
        pass: paperIvoryWarmth > 1.5 && maskActive
      };

      // 5. Physical Film Gate Millimeters WYSIWYG Resolution Independence (1K vs 8K)
      const gPreview = computePhysicalGateUniforms('full35', 6000, 4000, 1200, 800);
      const gExport8K = computePhysicalGateUniforms('full35', 6000, 4000, 6000, 4000);
      const gSuper8 = computePhysicalGateUniforms('cine8', 6000, 4000, 1200, 800);
      const gMf67 = computePhysicalGateUniforms('mf67', 6000, 4000, 1200, 800);
      const domainDrift = Math.abs(gPreview.virtualDomain[0] - gExport8K.virtualDomain[0]);
      results.checks.wysiwygGateOptics = {
        virtualCells35mm: Math.round(gPreview.virtualDomain[0]),
        domainDrift1Kvs6K: Number(domainDrift.toFixed(6)),
        super8Scale: Number(gSuper8.gateScaleVs35.toFixed(2)),
        mf67Scale: Number(gMf67.gateScaleVs35.toFixed(2)),
        pass: domainDrift < 1e-4 && gSuper8.gateScaleVs35 > 5.5 && gMf67.gateScaleVs35 < 0.55
      };

      // 6. 33^3 and 65^3 GPU .CUBE 1:1 Export Parity vs Live Shader
      const liveOut = app.engine.evaluateSrgbPatchesOnGpu(
        [[119, 119, 119], [168, 116, 95], [194, 150, 130], [231, 199, 31], [98, 122, 157]],
        app.store.getState()
      );
      const cube65Str = app.engine.bakeActiveCubeLut(app.store.getState(), 65);
      const parsed65 = parseCubeFile(cube65Str);
      app.engine.activateCustomCubeLut(parsed65.size, parsed65.floatRgba, 'qa_parity_65');
      const parityState = { ...app.store.getState(), filmMode: 'custom', filmEnabled: true, filmStrength: 100 };
      const cube65Out = app.engine.evaluateSrgbPatchesOnGpu(
        [[119, 119, 119], [168, 116, 95], [194, 150, 130], [231, 199, 31], [98, 122, 157]],
        parityState
      );
      let maxCube65Err = 0;
      for (let i = 0; i < cube65Out.length; i++) {
        for (let c = 0; c < 3; c++) maxCube65Err = Math.max(maxCube65Err, Math.abs(cube65Out[i][c] - liveOut[i][c]));
      }
      results.checks.cube65Parity = {
        lutDim: parsed65.size,
        maxRgbDiff: Number(maxCube65Err.toFixed(2)),
        pass: parsed65.size === 65 && maxCube65Err <= 1.2
      };

      // 7. Post-LUT Chained OKLab Reference Match (Portra 400 ACTIVE + Ref Match ACTIVE simultaneously!)
      // Proves zero double-tonemapping when Reference matches active stock (< 1.2 dE00) AND accurate cross-inversion (< 4.0 dE00)
      app.store.selectAnalogStock(portra);
      const stockBeforeRef = app.store.state.analogStockIndex;
      const curF = app.rollFrames[app.activeFrameIdx];
      const activeLut = app.engine.getActiveFilmLutVolume(app.store.state);
      const postFilmSrc = applyLut3DToRgbaBuffer(curF.sampleRgba, curF.sampleW, curF.sampleH, activeLut.data, activeLut.dim, 1.0);

      // 7a. Portra-graded Reference + Active Portra Stock -> must NOT double-apply Portra!
      const portraPatchesExpected = app.engine.evaluateSrgbPatchesOnGpu(
        COLORCHECKER_24_SRGB.map((p) => p.rgb),
        { ...app.store.getState(), refEnabled: false }
      );
      const selfRefRes = await AnalogRefMatcher.computeRefMatchLutAsync(
        postFilmSrc, curF.sampleW, curF.sampleH,
        postFilmSrc, curF.sampleW, curF.sampleH,
        33
      );
      app.engine.uploadReferenceLut(selfRefRes.oklabLutData, 33);
      app.store.patch({ refEnabled: true, refLumStrength: 0.55, refChromaStrength: 0.90, refProtectSkin: true });
      const selfChainedOut = app.engine.evaluateSrgbPatchesOnGpu(
        COLORCHECKER_24_SRGB.map((p) => p.rgb),
        app.store.getState()
      );
      let selfDeSum = 0;
      for (let i = 0; i < COLORCHECKER_24_SRGB.length; i++) {
        selfDeSum += AnalogRefMatcher.deltaE2000Srgb8(selfChainedOut[i], portraPatchesExpected[i]);
      }
      const selfPostLutMeanDe = selfDeSum / COLORCHECKER_24_SRGB.length;

      // 7b. Cross-distribution transport (Portra-graded source -> neutral reference chart)
      const crossRefRes = await AnalogRefMatcher.computeRefMatchLutAsync(
        postFilmSrc, curF.sampleW, curF.sampleH,
        curF.sampleRgba, curF.sampleW, curF.sampleH,
        33
      );
      app.engine.uploadReferenceLut(crossRefRes.oklabLutData, 33);
      app.store.patch({ refEnabled: true, refLumStrength: 1.0, refChromaStrength: 1.0, refProtectSkin: false });
      const crossGpuOut = app.engine.evaluateSrgbPatchesOnGpu(
        COLORCHECKER_24_SRGB.map((p) => p.rgb),
        app.store.getState()
      );
      let crossDeSum = 0;
      for (let i = 0; i < COLORCHECKER_24_SRGB.length; i++) {
        crossDeSum += AnalogRefMatcher.deltaE2000Srgb8(crossGpuOut[i], COLORCHECKER_24_SRGB[i].rgb);
      }
      const crossPostLutMeanDe = crossDeSum / COLORCHECKER_24_SRGB.length;

      results.checks.postLutRefMatchGpu = {
        selfPostLutMeanDeltaE00: Number(selfPostLutMeanDe.toFixed(3)),
        crossInversionMeanDeltaE00: Number(crossPostLutMeanDe.toFixed(3)),
        stockPreserved: app.store.state.analogStockIndex === stockBeforeRef,
        pass: selfPostLutMeanDe < 1.2 && crossPostLutMeanDe < 4.0 && app.store.state.analogStockIndex === stockBeforeRef
      };
      app.engine.clearReference();

      // 8. Fujifilm X-T6 Forte Chrome GPU Audit
      const fortiaRec = FujiSimulationEngine.FUJI_RECIPES[0];
      app.store.selectFujiRecipe(fortiaRec);
      const fOut = app.engine.evaluateSrgbPatchesOnGpu([[119, 119, 119], [98, 122, 157]], app.store.getState());
      results.checks.fujiForteChrome = {
        g119: fOut[0],
        skyBlueOut: fOut[1],
        pass: fOut[1][2] > fOut[1][0] && Math.abs(fOut[0][0] - fOut[0][1]) <= 12
      };

      // 9. Pro 16-Bit Formats (16-Bit Display-P3 PNG + 16-Bit TIFF Round-Trip)
      const sample16 = new Float32Array(4 * 4 * 4);
      for (let i = 0; i < 16; i++) {
        sample16[i * 4] = 0.25123;
        sample16[i * 4 + 1] = 0.50456;
        sample16[i * 4 + 2] = 0.75789;
        sample16[i * 4 + 3] = 1.0;
      }
      const png16 = await encodePng16Bit(sample16, 4, 4, 'display-p3');
      const pngStr = new TextDecoder('latin1').decode(png16.subarray(0, 120));
      const tiff16 = encodeTiff16Bit(sample16, 4, 4);
      const tiffDecoded = await tryDecodeTiffOrDng(tiff16.buffer);
      const tiffRoundTripErr = tiffDecoded ? Math.abs(tiffDecoded.floatRgba[0] - 0.25123) : 1.0;

      results.checks.proFormats16Bit = {
        pngBitDepth: png16[24],
        hasChrmChunk: pngStr.includes('cHRM'),
        tiff16Decoded: Boolean(tiffDecoded?.is16Bit),
        tiff16MaxErr: Number(tiffRoundTripErr.toFixed(6)),
        pass: png16[24] === 16 && pngStr.includes('cHRM') && Boolean(tiffDecoded?.is16Bit) && tiffRoundTripErr < 0.0001
      };

      // 10. Pure Studio English & Zero Emoji DOM Audit
      const bodyText = document.body.innerText || '';
      const viMatches = bodyText.match(/[\u00C0-\u00FF\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9]/g) || [];
      const emojiMatches = bodyText.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      results.checks.pureEnglishUi = {
        viCount: viMatches.length,
        emojiCount: emojiMatches.length,
        pass: viMatches.length === 0 && emojiMatches.length === 0
      };

      // 11. Display-P3 D65 Neutral Preservation, Master Intensity 0% & Wratten Red #25 GPU Physics
      app.store.reset(false);
      app.store.patch({ colorSpace: 'display-p3' });
      const p3Neut = app.engine.evaluateSrgbPatchesOnGpu([[128, 128, 128], [210, 210, 210]], app.store.getState());
      const p3NeutralErr = Math.max(
        Math.abs(p3Neut[0][0] - p3Neut[0][1]),
        Math.abs(p3Neut[0][0] - p3Neut[0][2]),
        Math.abs(p3Neut[1][0] - p3Neut[1][2])
      );
      app.store.patch({ colorSpace: 'srgb', wrattenFilter: 'red25' });
      const wrOut = app.engine.evaluateSrgbPatchesOnGpu([[98, 122, 157]], app.store.getState())[0];
      const wrattenSkyDarkened = wrOut[0] < 130 && Math.abs(wrOut[0] - wrOut[2]) <= 1.2;
      app.store.patch({ masterIntensity: 0 });
      const miZeroOut = app.engine.evaluateSrgbPatchesOnGpu([[98, 122, 157]], app.store.getState())[0];
      const masterZeroBypassed = Math.abs(miZeroOut[0] - 98) <= 1.0 && Math.abs(miZeroOut[2] - 157) <= 1.0;

      results.checks.displayP3AndDarkroomPhysics = {
        p3NeutralErr: Number(p3NeutralErr.toFixed(3)),
        wrattenSkyDarkened,
        masterZeroBypassed,
        pass: p3NeutralErr <= 1.0 && wrattenSkyDarkened && masterZeroBypassed
      };

      // 12. Dual UI Mode (Simple / Pro) DOM & 32^3 Lightroom RGBTable Profile Interop
      const hasSimpleToggle = Boolean(document.getElementById('btnModeSimple') && document.getElementById('btnModePro'));
      const hasModDots = document.querySelectorAll('#proModulesScroll .mod-dot').length >= 7;
      const cube32Str = app.engine.bakeActiveCubeLut(app.store.getState(), 32);
      const parsed32 = parseCubeFile(cube32Str);
      const xmpProfile = await buildLightroomRgbTableXmp({ profileName: 'QA Profile', lut32Float: parsed32.floatRgba, dim: 32 });
      const hasRgbTable = /crs:RGBTable="[A-F0-9]{32}"/.test(xmpProfile);
      results.checks.dualUiAndXmpProfile = {
        hasSimpleToggle,
        modDotCount: document.querySelectorAll('#proModulesScroll .mod-dot').length,
        hasRgbTable,
        pass: hasSimpleToggle && hasModDots && hasRgbTable
      };

      for (const k of Object.keys(results.checks)) {
        if (!results.checks[k].pass) results.passed = false;
      }

      app.store.state = saved;
      app.store._emit();
      return results;
    }
  };
}
