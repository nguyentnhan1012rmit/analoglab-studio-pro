import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Copies static runtime assets (luts/, manifest.json, _headers, sw.js, manifest.webmanifest)
 * into dist/ while keeping them directly addressable from repo root for zero-build serving.
 */
function copyAnalogLabAssets() {
  const copyRecursive = (src, dest) => {
    if (!fs.existsSync(src)) return;
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      for (const entry of fs.readdirSync(src)) {
        copyRecursive(path.join(src, entry), path.join(dest, entry));
      }
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
  };

  return {
    name: 'copy-analoglab-assets',
    closeBundle() {
      const root = process.cwd();
      const outDir = path.join(root, 'dist');
      copyRecursive(path.join(root, 'luts'), path.join(outDir, 'luts'));
      for (const file of ['manifest.json', '_headers', 'manifest.webmanifest', 'sw.js']) {
        copyRecursive(path.join(root, file), path.join(outDir, file));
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
  plugins: [copyAnalogLabAssets()]
});
