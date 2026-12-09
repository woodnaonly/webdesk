import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const SW_VERSION_PLACEHOLDER = '__WEBDESK_SW_CACHE_VERSION__';

function injectSwCacheVersionPlugin(): Plugin {
  let outDir = 'dist';
  let bundleFingerprint = '';

  return {
    name: 'webdesk-sw-cache-version',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir || 'dist';
    },
    generateBundle(_options, bundle) {
      const hash = crypto.createHash('sha256');
      for (const fileName of Object.keys(bundle).sort()) {
        hash.update(fileName);
      }
      bundleFingerprint = hash.digest('hex').slice(0, 12);
    },
    closeBundle() {
      const swDistPath = path.resolve(__dirname, outDir, 'sw.js');
      if (!fs.existsSync(swDistPath)) return;
      const source = fs.readFileSync(swDistPath, 'utf8');
      if (!source.includes(SW_VERSION_PLACEHOLDER)) return;
      const buildStamp = bundleFingerprint || Date.now().toString(36);
      const versioned = source.replaceAll(SW_VERSION_PLACEHOLDER, `webdesk-pwa-${buildStamp}`);
      fs.writeFileSync(swDistPath, versioned, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), injectSwCacheVersionPlugin()],
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(false),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@presets': path.resolve(__dirname, '../docs'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');

          if (normalized.endsWith('/docs/presets.json')) {
            return 'presets-data';
          }

          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            if (normalized.includes('/node_modules/zustand/')) {
              return 'vendor-zustand';
            }
            if (normalized.includes('/node_modules/@dnd-kit/')) {
              return 'vendor-dnd';
            }
            if (/\/node_modules\/(qrcode|dijkstrajs|encode-utf8|pngjs)\//.test(normalized)) {
              return 'vendor-qrcode';
            }
          }

          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
});
