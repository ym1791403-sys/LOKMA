import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },

      // Writes the PWA icons as real PNG files. The icon artwork is kept as
      // base64 text under pwa-icons/ because this repo is updated through
      // text-only pushes; decoding at build time keeps dist/icons/*.png valid.
      {
        name: 'pwa-icons-from-base64',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const srcDir = path.resolve(import.meta.dirname, 'pwa-icons');
          const outDir = path.resolve(import.meta.dirname, 'dist/icons');
          if (!fs.existsSync(srcDir)) {
            return;
          }
          fs.mkdirSync(outDir, {recursive: true});
          for (const file of fs.readdirSync(srcDir)) {
            if (!file.endsWith('.png.b64')) {
              continue;
            }
            const b64 = fs.readFileSync(path.join(srcDir, file), 'utf8').replace(/\s+/g, '');
            fs.writeFileSync(path.join(outDir, file.replace(/\.b64$/, '')), Buffer.from(b64, 'base64'));
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // Allow AI Studio preview proxy hosts (*.run.app) in middleware mode
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
