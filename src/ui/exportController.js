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
  buildContactSheetCanvas,
  buildHalfFrameDiptychCanvas,
  buildZipArchive,
  triggerDownloadBlob
} from '../io/exporter.js';
import { formatQuartzDate, drawQuartzDateStamp } from '../io/metadataExif.js';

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

function renderFrameToCanvas(app, frame) {
  if (frame.is16Bit && frame.floatRgba) {
    app.engine.uploadSourceFloat16Bit(frame.floatRgba, frame.width, frame.height, Boolean(frame.isLinear));
  } else {
    app.engine.uploadSourceImage(frame.element);
  }
  const { pixels, width, height } = app.engine.renderFullResolution({ ...frame.state, isPureIdentity: false }, false, 3200);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), width, height), 0, 0);
  if (frame.state?.dateStampEnabled) {
    drawQuartzDateStamp(ctx, width, height, formatQuartzDate(frame.exif));
  }
  return c;
}

export async function runMasteringExport(app, fmt) {
  const snap = app.store.getState();
  const activeFrame = app.rollFrames[app.activeFrameIdx];
  const baseName = (activeFrame?.name || 'analoglab').replace(/\.[^.]+$/, '');
  const dateText = snap.dateStampEnabled ? formatQuartzDate(activeFrame?.exif) : null;

  if (fmt === 'png16') {
    app.showToast('Rendering True 16-bit Big-Endian PNG Master...');
    const { pixels, width, height } = app.engine.renderFullResolution(snap, true);
    if (dateText) compositeDateStampOnFloat(pixels, width, height, dateText);
    const pngBytes = await encodePng16Bit(pixels, width, height, snap.colorSpace);
    triggerDownloadBlob(new Blob([pngBytes], { type: 'image/png' }), `${baseName}_16bit_master.png`);
    app.showToast(`Exported 16-bit PNG (${width}x${height} · ${snap.colorSpace.toUpperCase()})`);
    return;
  }

  if (fmt === 'tiff16') {
    app.showToast('Rendering True 16-bit Uncompressed RGB .TIFF Master...');
    const { pixels, width, height } = app.engine.renderFullResolution(snap, true);
    if (dateText) compositeDateStampOnFloat(pixels, width, height, dateText);
    const tiffBytes = encodeTiff16Bit(pixels, width, height);
    triggerDownloadBlob(new Blob([tiffBytes], { type: 'image/tiff' }), `${baseName}_16bit_master.tiff`);
    app.showToast(`Exported 16-bit TIFF (${width}x${height}, ${(tiffBytes.length / 1048576).toFixed(1)} MB)`);
    return;
  }

  if (fmt === 'jpeg' || fmt === 'png8') {
    const { pixels, width, height } = app.engine.renderFullResolution(snap, false);
    const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
    const ext = fmt === 'jpeg' ? 'jpg' : 'png';
    const blob = await encodeCanvasBlob(pixels, width, height, mime, 0.95, dateText);
    triggerDownloadBlob(blob, `${baseName}_analoglab.${ext}`);
    app.showToast(`Exported ${ext.toUpperCase()} (${width}x${height})`);
    return;
  }

  if (fmt === 'cube33' || fmt === 'cube65') {
    const dim = fmt === 'cube65' ? 65 : 33;
    app.showToast(`Baking 1:1 GPU ${dim}^3 .CUBE 3D LUT...`);
    const cubeText = app.engine.bakeActiveCubeLut(snap, dim);
    triggerDownloadBlob(new Blob([cubeText], { type: 'text/plain' }), `${baseName}_analoglab_${dim}.cube`);
    app.showToast(`Exported 1:1 GPU-Baked ${dim}^3 .CUBE 3D LUT`);
    return;
  }

  if (fmt === 'hald8') {
    app.showToast('Baking 1:1 GPU HaldCLUT Level 8 (64^3 PNG)...');
    const { pixels, width, height } = app.engine.bakeActiveHaldClutPixels(snap, 8);
    const blob = await encodeCanvasBlob(pixels, width, height, 'image/png', 1.0);
    triggerDownloadBlob(blob, `${baseName}_haldclut_level8.png`);
    app.showToast('Exported HaldCLUT Level 8 (512x512 PNG)');
    return;
  }

  if (fmt === 'xmp') {
    app.refPanel.exportCurrentGradeXmp();
    return;
  }

  if (fmt === 'diptych') {
    app.showToast('Composing 35mm Half-Frame Diptych...');
    const savedIdx = app.activeFrameIdx;
    const frameA = app.rollFrames[savedIdx];
    const frameB = app.rollFrames[(savedIdx + 1) % app.rollFrames.length];
    const cA = renderFrameToCanvas(app, frameA);
    const cB = frameB === frameA ? cA : renderFrameToCanvas(app, frameB);
    app.activateRollFrame(savedIdx);

    const stockTitle = (snap.filmMode === 'analog' && app.manifest?.stocks[snap.analogStockIndex])
      ? app.manifest.stocks[snap.analogStockIndex].name
      : 'ANALOGLAB SAFETY FILM';
    const diptych = buildHalfFrameDiptychCanvas(cA, cB, stockTitle);
    const blob = await new Promise((res) => diptych.toBlob(res, 'image/jpeg', 0.95));
    triggerDownloadBlob(blob, `${baseName}_half_frame_diptych.jpg`);
    app.showToast('Exported 35mm Half-Frame Diptych');
    return;
  }

  if (fmt === 'contact') {
    app.showToast('Building 35mm Proofing Contact Sheet...');
    const rendered = [];
    const savedIdx = app.activeFrameIdx;
    for (const f of app.rollFrames) {
      rendered.push({ canvas: renderFrameToCanvas(app, f), label: f.name });
    }
    app.activateRollFrame(savedIdx);
    const sheet = buildContactSheetCanvas(rendered);
    const blob = await new Promise((res) => sheet.toBlob(res, 'image/jpeg', 0.94));
    triggerDownloadBlob(blob, 'analoglab_contact_sheet.jpg');
    app.showToast('Exported 35mm Contact Sheet');
    return;
  }

  if (fmt === 'zip') {
    app.showToast(`Archiving ${app.rollFrames.length} roll frames into .ZIP...`);
    const entries = [];
    const savedIdx = app.activeFrameIdx;
    for (let i = 0; i < app.rollFrames.length; i++) {
      const f = app.rollFrames[i];
      if (f.is16Bit && f.floatRgba) app.engine.uploadSourceFloat16Bit(f.floatRgba, f.width, f.height, Boolean(f.isLinear));
      else app.engine.uploadSourceImage(f.element);
      const { pixels, width, height } = app.engine.renderFullResolution({ ...f.state, isPureIdentity: false }, false);
      const stamp = f.state?.dateStampEnabled ? formatQuartzDate(f.exif) : null;
      const blob = await encodeCanvasBlob(pixels, width, height, 'image/jpeg', 0.94, stamp);
      entries.push({
        name: `${String(i + 1).padStart(2, '0')}_${f.name.replace(/\.[^.]+$/, '')}.jpg`,
        data: new Uint8Array(await blob.arrayBuffer())
      });
    }
    app.activateRollFrame(savedIdx);
    const zipBytes = buildZipArchive(entries);
    triggerDownloadBlob(new Blob([zipBytes], { type: 'application/zip' }), 'analoglab_roll_export.zip');
    app.showToast(`Exported ${entries.length}-frame .ZIP roll`);
  }
}
