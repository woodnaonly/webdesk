import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  base: './',
  publicDir: 'public',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '../frontend/src'),
      '@presets': path.resolve(__dirname, '../docs'),
    },
    dedupe: ['react', 'react-dom', 'zustand'],
  },
  server: {
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    modulePreload: {
      polyfill: false,
    },
    rollupOptions: {
      input: {
        newtab: path.resolve(__dirname, 'newtab.html'),
        popup: path.resolve(__dirname, 'popup.html'),
        options: path.resolve(__dirname, 'options.html'),
        background: path.resolve(__dirname, 'src/background/service-worker.ts'),
      },
      output: {
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === 'background'
            ? 'background.js'
            : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');

          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            if (normalized.includes('/node_modules/@dnd-kit/')) {
              return 'vendor-dnd';
            }
            if (/\/node_modules\/(qrcode|dijkstrajs|encode-utf8|pngjs)\//.test(normalized)) {
              return 'vendor-qrcode';
            }
            if (normalized.includes('/node_modules/zustand/')) {
              return 'vendor-zustand';
            }
            return undefined;
          }

          if (
            normalized.endsWith('/docs/presets.json') ||
            normalized.includes('/frontend/src/data/defaultPresets')
          ) {
            return 'desktop-presets';
          }

          if (
            normalized.includes('/frontend/src/utils/extensionBridge') ||
            normalized.includes('/frontend/src/utils/layout') ||
            normalized.includes('/frontend/src/utils/urlSafety') ||
            normalized.includes('/frontend/src/api/client') ||
            normalized.includes('/frontend/src/data/constants')
          ) {
            return 'ext-shared';
          }

          return undefined;
        },
      },
    },
  },
});
