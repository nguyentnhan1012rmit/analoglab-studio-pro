/**
 * AnalogLab Safe DOM & Clean Vector Icon Helpers
 * Eliminates DOM XSS from untrusted filenames/presets/EXIF and obeys Zero-Emoji UI policy.
 */

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const SVG_EYE_OPEN = '<svg class="icon-xs" viewBox="0 0 24 24"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.8"/></svg>';
export const SVG_EYE_OFF = '<svg class="icon-xs" viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 10.6a2.8 2.8 0 0 0 3.8 3.8"/><path d="M9.9 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-4.1 4.9"/><path d="M6.6 6.6C4 8.3 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1"/></svg>';
export const SVG_RESET_XS = '<svg class="icon-xs" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>';
export const SVG_CLOSE_XS = '<svg class="icon-xs" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';
