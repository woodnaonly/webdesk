import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build as viteBuild, defineConfig, type Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRELOAD_ENTRY = path.resolve(__dirname, 'src/preload/main.ts');
const PRELOAD_CORE = path.resolve(__dirname, 'src/preload/core.ts');

/**
 * Compiles `src/preload/main.ts` into a standalone zero-dependency synchronous IIFE at
 * `dist/preload.js` so `<script src="./preload.js"></script>` in `newtab.html` executes
 * synchronously in `<head>` under strict MV3 `script-src 'self'` while importing storage keys
 * and URL normalization directly from `@webdesk/shared`.
 */
function buildPreloadIifePlugin(): Plugin {
  return {
    name: 'webdesk-build-preload-iife',
    buildStart() {
      this.addWatchFile(PRELOAD_ENTRY);
      this.addWatchFile(PRELOAD_CORE);
    },
    async closeBundle() {
      await viteBuild({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: {
          __WEBDESK_IS_EXTENSION__: JSON.stringify(true),
        },
        build: {
          outDir: path.resolve(__dirname, 'dist'),
          emptyOutDir: false,
          sourcemap: false,
          target: 'es2022',
          minify: 'esbuild',
          lib: {
            entry: PRELOAD_ENTRY,
            name: '__WebDeskPreloadBundle',
            formats: ['iife'],
            fileName: () => 'preload.js',
          },
          rollupOptions: {
            output: {
              inlineDynamicImports: true,
            },
          },
        },
      });
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: 'public',
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(true),
  },
  plugins: [react(), tailwindcss(), buildPreloadIifePlugin()],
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
          chunkInfo.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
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
            if (normalized.includes('/node_modules/lucide-react/')) {
              return 'vendor-icons';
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
});
