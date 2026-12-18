import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const PRODUCTION_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none';";

/**
 * Injects strict Content-Security-Policy on production builds without impeding dev HMR.
 */
function injectBuildCspPlugin() {
  return {
    name: 'inject-build-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n  <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`
      );
    }
  };
}

/**
 * Copies lean runtime assets (only master 16-bit & 8-bit LUT atlases, icon, manifest, _headers, sw.js)
 * into dist/ and injects built bundle filenames into dist/sw.js for full offline PWA support.
 */
function copyAnalogLabAssets() {
  const copyFileSafe = (src, dest) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  };

  return {
    name: 'copy-analoglab-assets',
    closeBundle() {
      const root = process.cwd();
      const outDir = path.join(root, 'dist');

      // Copy only master LUT atlases (skip 51 redundant per-stock strips to keep dist/ lean)
      copyFileSafe(path.join(root, 'luts', 'master_atlas_33_16bit.png'), path.join(outDir, 'luts', 'master_atlas_33_16bit.png'));
      copyFileSafe(path.join(root, 'luts', 'master_atlas_33.png'), path.join(outDir, 'luts', 'master_atlas_33.png'));
      copyFileSafe(path.join(root, 'assets', 'icon.svg'), path.join(outDir, 'assets', 'icon.svg'));

      for (const file of ['manifest.json', '_headers', 'manifest.webmanifest']) {
        copyFileSafe(path.join(root, file), path.join(outDir, file));
      }

      // Inject hashed JS/CSS bundle paths into dist/sw.js precache list
      const assetsDir = path.join(outDir, 'assets');
      const builtAssets = fs.existsSync(assetsDir)
        ? fs.readdirSync(assetsDir)
            .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
            .map((f) => `,\n  './assets/${f}'`)
            .join('')
        : '';
      const swSrc = path.join(root, 'sw.js');
      if (fs.existsSync(swSrc)) {
        const swText = fs.readFileSync(swSrc, 'utf-8').replace('/*__BUILD_ASSETS__*/', builtAssets);
        fs.writeFileSync(path.join(outDir, 'sw.js'), swText);
      }
    }
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  server: {
    host: '127.0.0.1',
    port: 8765,
    strictPort: true
  },
  preview: {
    host: '127.0.0.1',
    port: 8765,
    strictPort: true
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022'
  },
  plugins: [injectBuildCspPlugin(), copyAnalogLabAssets()]
});
