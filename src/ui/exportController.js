/**
 * AnalogLab Studio UI — Mastering Export Controller (Phase 5)
 * Handles 8K-Tiled 16-bit PNG (sRGB/Display-P3), 16-bit Uncompressed RGB TIFF,
 * 8-bit JPEG/PNG (+ 90s Quartz Date Stamp), 33^3 & 65^3 .CUBE LUTs,
 * HaldCLUT Level 8 (64^3 PNG), Lightroom .XMP, 35mm Half-Frame Diptych,
 * 35mm Contact Sheet, and Multi-Frame .ZIP Roll Archiver.
 */

import {
  encodePng16Bit,
  encodeTiff16Bit,
  encodeCanvasBlob,
  quantizeFloatToUint8Tpdf,
  applyExportCropBuffer,
  composeBorderOnExportBuffer,
  buildContactSheetCanvas,
  buildHalfFrameDiptychCanvas,
  buildZipArchive,
  triggerDownloadBlob
} from '../io/exporter.js';
import { encodeTiff16BitCompressed } from '../io/tiff16Codec.js';
import { ensureFrameSourceLoaded } from '../io/imageLoader.js';
import { formatQuartzDate, drawQuartzDateStamp, injectJpegSegments } from '../io/metadataExif.js';
import { buildLightroomRgbTableXmp } from '../io/xmpRgbTable.js';

function getActiveStockEdgeLabel(app, state) {
  if (state.filmMode === 'analog' && app.manifest?.stocks?.[state.analogStockIndex]) {
    return app.manifest.stocks[state.analogStockIndex].name;
  }
  if (state.filmMode === 'fuji') {
    return `FUJIFILM ${String(state.fujiSimId || 'CHROME').replace(/_/g, ' ')}`;
  }
  if (state.filmMode === 'custom' && state.customCubeName) {
    return state.customCubeName;
  }
  return 'ANALOGLAB STUDIO PRO';
}

function compositeDateStampOnFloat(floatPixels, width, height, dateText) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  drawQuartzDateStamp(ctx, width, height, dateText);
  const stamp = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const a = stamp[o + 3] / 255;
    if (a > 0.002) {
      floatPixels[o] = floatPixels[o] * (1 - a) + (stamp[o] / 255) * a;
      floatPixels[o + 1] = floatPixels[o + 1] * (1 - a) + (stamp[o + 1] / 255) * a;
      floatPixels[o + 2] = floatPixels[o + 2] * (1 - a) + (stamp[o + 2] / 255) * a;
    }
  }
}

function compositeDateStampOnUint8(rgba, width, height, dateText) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  drawQuartzDateStamp(ctx, width, height, dateText);
  const stamp = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const a = stamp[o + 3] / 255;
    if (a > 0.002) {
      rgba[o] = Math.round(rgba[o] * (1 - a) + stamp[o] * a);
      rgba[o + 1] = Math.round(rgba[o + 1] * (1 - a) + stamp[o + 1] * a);
      rgba[o + 2] = Math.round(rgba[o + 2] * (1 - a) + stamp[o + 2] * a);
    }
  }
}

async function renderFrameWithGeometry(app, frame, float16Out, maxTargetDim = 8192, allowDisplayP3 = false) {
  await ensureFrameSourceLoaded(frame);
  if (frame.is16Bit && frame.floatRgba) {
    app.engine.uploadSourceFloat16Bit(frame.floatRgba, frame.width, frame.height, Boolean(frame.isLinear));
  } else if (frame.element) {
    app.engine.uploadSourceImage(frame.element);
  }
  const st = frame.state || app.store.getState();
  const exportState = {
    ...st,
    colorSpace: allowDisplayP3 ? (st.colorSpace || 'srgb') : 'srgb',
    isPureIdentity: st.isPureIdentity ?? false
  };
  const bypassCrop = Boolean(st.moduleBypass?.crop);
  let res = app.engine.renderFullResolution(exportState, float16Out, maxTargetDim);

  // Apply WYSIWYG Aspect Gate Crop
  if (!bypassCrop && st.gateAspect > 0.01) {
    res = applyExportCropBuffer(res.pixels, res.width, res.height, st.gateAspect);
  }

  // Apply 90s Quartz Date Stamp inside exposure gate (before outer rebate border!)
  if (st.dateStampEnabled) {
    const dateText = formatQuartzDate(frame.exif);
    if (res.pixels instanceof Float32Array) compositeDateStampOnFloat(res.pixels, res.width, res.height, dateText);
    else compositeDateStampOnUint8(res.pixels, res.width, res.height, dateText);
  }

  // Apply Film Rebate Border in 16-bit/8-bit directly matching viewport
  if (!bypassCrop && st.borderStyle > 0) {
    res = composeBorderOnExportBuffer(
      res.pixels,
      res.width,
      res.height,
      st.borderStyle,
      getActiveStockEdgeLabel(app, st),
      `${String((app.rollFrames.indexOf(frame) >= 0 ? app.rollFrames.indexOf(frame) : 0) + 1).padStart(2, '0')}A`
    );
  }
  return res;
}

async function renderFrameToCanvas(app, frame) {
  const res = await renderFrameWithGeometry(app, frame, false, 3200);
  const c = document.createElement('canvas');
  c.width = res.width;
  c.height = res.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(res.pixels.buffer, res.pixels.byteOffset, res.pixels.byteLength), res.width, res.height), 0, 0);
  return c;
}

export async function runMasteringExport(app, fmt, opts = {}) {
  const { signal = null, onProgress = null } = opts;
  const checkAbort = () => {
    if (signal?.aborted) throw new Error('Export cancelled.');
  };
  const snap = app.store.getState();
  const activeFrame = app.rollFrames[app.activeFrameIdx];
  const baseName = (activeFrame?.name || 'analoglab').replace(/\.[^.]+$/, '');
  const activeDummyFrame = { ...activeFrame, state: snap };

  if (fmt === 'png16') {
    onProgress?.(0.15, 'Rendering 16-bit Float Pipeline...');
    app.showToast('Rendering True 16-bit Big-Endian PNG Master...');
    const { pixels, width, height } = await renderFrameWithGeometry(app, activeDummyFrame, true, 8192, true);
    checkAbort();
    onProgress?.(0.65, 'Deflate-compressing 16-bit PNG...');
    const pngBytes = await encodePng16Bit(pixels, width, height, snap.colorSpace);
    triggerDownloadBlob(new Blob([pngBytes], { type: 'image/png' }), `${baseName}_16bit_master.png`);
    onProgress?.(1.0, 'Done');
    app.showToast(`Exported 16-bit PNG (${width}x${height} · ${snap.colorSpace.toUpperCase()})`);
    return;
  }

  if (fmt === 'tiff16' || fmt === 'tiff16_zip') {
    const useZip = fmt === 'tiff16_zip';
    onProgress?.(0.15, 'Rendering 16-bit Float Pipeline...');
    app.showToast(useZip ? 'Rendering Lossless Deflate 16-bit .TIFF...' : 'Rendering True 16-bit Uncompressed RGB .TIFF Master...');
    const { pixels, width, height } = await renderFrameWithGeometry(app, activeDummyFrame, true);
    checkAbort();
    onProgress?.(0.7, 'Encoding 16-bit TIFF container...');
    const tiffBytes = useZip
      ? await encodeTiff16BitCompressed(pixels, width, height)
      : encodeTiff16Bit(pixels, width, height);
    triggerDownloadBlob(new Blob([tiffBytes], { type: 'image/tiff' }), `${baseName}_16bit_master.tiff`);
    onProgress?.(1.0, 'Done');
    app.showToast(`Exported 16-bit TIFF (${width}x${height}, ${(tiffBytes.length / 1048576).toFixed(1)} MB)`);
    return;
  }

  if (fmt === 'jpeg' || fmt === 'png8') {
    onProgress?.(0.2, 'Rendering 16-bit Master & TPDF Dithering...');
    const floatRes = await renderFrameWithGeometry(app, activeDummyFrame, true);
    checkAbort();
    const u8 = floatRes.pixels instanceof Float32Array
      ? quantizeFloatToUint8Tpdf(floatRes.pixels, floatRes.width, floatRes.height)
      : floatRes.pixels;
    const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
    const ext = fmt === 'jpeg' ? 'jpg' : 'png';
    onProgress?.(0.75, `Encoding ${ext.toUpperCase()}...`);
    let blob = await encodeCanvasBlob(u8, floatRes.width, floatRes.height, mime, 0.95, null);
    if (fmt === 'jpeg' && activeFrame?.jpegSegments) {
      blob = await injectJpegSegments(blob, activeFrame.jpegSegments);
    }
    triggerDownloadBlob(blob, `${baseName}_analoglab.${ext}`);
    onProgress?.(1.0, 'Done');
    app.showToast(`Exported ${ext.toUpperCase()} (${floatRes.width}x${floatRes.height})`);
    return;
  }

  if (fmt === 'cube33' || fmt === 'cube65') {
    const dim = fmt === 'cube65' ? 65 : 33;
    onProgress?.(0.3, `Baking ${dim}^3 GPU LUT...`);
    app.showToast(`Baking 1:1 GPU ${dim}^3 .CUBE 3D LUT...`);
    const cubeText = app.engine.bakeActiveCubeLut(snap, dim);
    triggerDownloadBlob(new Blob([cubeText], { type: 'text/plain' }), `${baseName}_analoglab_${dim}.cube`);
    onProgress?.(1.0, 'Done');
    app.showToast(`Exported 1:1 GPU-Baked ${dim}^3 .CUBE 3D LUT`);
    return;
  }

  if (fmt === 'hald8') {
    onProgress?.(0.3, 'Baking HaldCLUT Level 8...');
    app.showToast('Baking 1:1 GPU HaldCLUT Level 8 (64^3 PNG)...');
    const { pixels, width, height } = app.engine.bakeActiveHaldClutPixels(snap, 8);
    const blob = await encodeCanvasBlob(pixels, width, height, 'image/png', 1.0);
    triggerDownloadBlob(blob, `${baseName}_haldclut_level8.png`);
    onProgress?.(1.0, 'Done');
    app.showToast('Exported HaldCLUT Level 8 (512x512 PNG)');
    return;
  }

  if (fmt === 'xmp_profile') {
    onProgress?.(0.25, 'Baking 32^3 Lightroom RGBTable Profile...');
    app.showToast('Baking 1:1 Lightroom Creative Profile (.XMP RGBTable)...');
    const cubeText = app.engine.bakeActiveCubeLut(snap, 32);
    const lines = cubeText.split('\n').filter((l) => /^[0-9.\-+\s]+$/.test(l.trim()) && l.trim().split(/\s+/).length === 3);
    const lut32 = new Float32Array(32 * 32 * 32 * 4);
    for (let i = 0; i < Math.min(lines.length, 32768); i++) {
      const [r, g, b] = lines[i].trim().split(/\s+/).map(Number);
      lut32[i * 4] = r; lut32[i * 4 + 1] = g; lut32[i * 4 + 2] = b; lut32[i * 4 + 3] = 1.0;
    }
    const xmp = await buildLightroomRgbTableXmp({
      profileName: `${getActiveStockEdgeLabel(app, snap)} (AnalogLab)`,
      lut32Float: lut32,
      dim: 32
    });
    triggerDownloadBlob(new Blob([xmp], { type: 'application/rdf+xml' }), `${baseName}_analoglab_profile.xmp`);
    onProgress?.(1.0, 'Done');
    app.showToast('Exported 32^3 Lightroom Creative Profile (.XMP)');
    return;
  }

  if (fmt === 'xmp') {
    app.refPanel.exportCurrentGradeXmp();
    onProgress?.(1.0, 'Done');
    return;
  }

  if (fmt === 'diptych') {
    onProgress?.(0.2, 'Rendering diptych frames...');
    app.showToast('Composing 35mm Half-Frame Diptych...');
    const savedIdx = app.activeFrameIdx;
    const frameA = app.rollFrames[savedIdx];
    const frameB = app.rollFrames[(savedIdx + 1) % app.rollFrames.length];
    const cA = await renderFrameToCanvas(app, frameA);
    checkAbort();
    const cB = frameB === frameA ? cA : await renderFrameToCanvas(app, frameB);
    await app.activateRollFrame(savedIdx);

    const stockTitle = getActiveStockEdgeLabel(app, snap);
    const diptych = buildHalfFrameDiptychCanvas(cA, cB, stockTitle);
    const blob = await new Promise((res) => diptych.toBlob(res, 'image/jpeg', 0.95));
    triggerDownloadBlob(blob, `${baseName}_half_frame_diptych.jpg`);
    onProgress?.(1.0, 'Done');
    app.showToast('Exported 35mm Half-Frame Diptych');
    return;
  }

  if (fmt === 'contact') {
    app.showToast('Building 35mm Proofing Contact Sheet...');
    const rendered = [];
    const savedIdx = app.activeFrameIdx;
    for (let i = 0; i < app.rollFrames.length; i++) {
      checkAbort();
      onProgress?.((i + 1) / app.rollFrames.length * 0.85, `Rendering frame ${i + 1}/${app.rollFrames.length}...`);
      const f = app.rollFrames[i];
      rendered.push({ canvas: await renderFrameToCanvas(app, f), label: f.name });
    }
    await app.activateRollFrame(savedIdx);
    const sheet = buildContactSheetCanvas(rendered);
    const blob = await new Promise((res) => sheet.toBlob(res, 'image/jpeg', 0.94));
    triggerDownloadBlob(blob, 'analoglab_contact_sheet.jpg');
    onProgress?.(1.0, 'Done');
    app.showToast('Exported 35mm Contact Sheet');
    return;
  }

  if (fmt === 'zip') {
    app.showToast(`Archiving ${app.rollFrames.length} roll frames into .ZIP...`);
    const entries = [];
    const savedIdx = app.activeFrameIdx;
    for (let i = 0; i < app.rollFrames.length; i++) {
      checkAbort();
      const f = app.rollFrames[i];
      onProgress?.((i + 1) / app.rollFrames.length * 0.9, `Exporting frame ${i + 1}/${app.rollFrames.length}...`);
      const res = await renderFrameWithGeometry(app, f, true);
      const u8 = res.pixels instanceof Float32Array
        ? quantizeFloatToUint8Tpdf(res.pixels, res.width, res.height)
        : res.pixels;
      let blob = await encodeCanvasBlob(u8, res.width, res.height, 'image/jpeg', 0.94, null);
      if (f.jpegSegments) blob = await injectJpegSegments(blob, f.jpegSegments);
      entries.push({
        name: `${String(i + 1).padStart(2, '0')}_${f.name.replace(/\.[^.]+$/, '')}.jpg`,
        data: new Uint8Array(await blob.arrayBuffer())
      });
    }
    await app.activateRollFrame(savedIdx);
    const zipBytes = buildZipArchive(entries);
    triggerDownloadBlob(new Blob([zipBytes], { type: 'application/zip' }), 'analoglab_roll_export.zip');
    onProgress?.(1.0, 'Done');
    app.showToast(`Exported ${entries.length}-frame .ZIP roll`);
  }
}
