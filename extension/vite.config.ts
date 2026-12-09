import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, build as viteBuild } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRELOAD_ENTRY = path.resolve(__dirname, 'src/preload/main.ts');
const PRELOAD_CORE = path.resolve(__dirname, 'src/preload/core.ts');
const BACKGROUND_ENTRY = path.resolve(__dirname, 'src/background/service-worker.ts');
const BACKGROUND_DIR = path.resolve(__dirname, 'src/background');
const EXTENSION_SHARED_DIR = path.resolve(__dirname, 'src/shared');
const SHARED_SRC_DIR = path.resolve(__dirname, '../packages/shared/src');

const extensionPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'),
) as { version?: string };
const EXTENSION_APP_VERSION =
  typeof extensionPkg.version === 'string' && extensionPkg.version.trim()
    ? extensionPkg.version.trim()
    : '1.0.0';

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * Compiles standalone extension runtime entrypoints into `dist/` after the main UI build:
 * 1. `src/preload/main.ts` -> standalone zero-dependency synchronous IIFE `dist/preload.js`
 *    (strictly compliant with MV3 `script-src 'self'`).
 * 2. `src/background/service-worker.ts` -> standalone tree-shaken ESM `dist/background.js`
 *    with zero external chunk imports so MV3 Service Worker cold wakeups parse a single minimal
 *    zero-DOM file instead of loading shared UI/constants chunks.
 */
function buildStandaloneRuntimeEntriesPlugin(): Plugin {
  return {
    name: 'webdesk-build-standalone-runtime-entries',
    buildStart() {
      this.addWatchFile(PRELOAD_ENTRY);
      this.addWatchFile(PRELOAD_CORE);
      for (const bgFile of collectTsFiles(BACKGROUND_DIR)) {
        this.addWatchFile(bgFile);
      }
      for (const extSharedFile of collectTsFiles(EXTENSION_SHARED_DIR)) {
        this.addWatchFile(extSharedFile);
      }
      for (const sharedFile of collectTsFiles(SHARED_SRC_DIR)) {
        this.addWatchFile(sharedFile);
      }
    },
    async closeBundle(error?: Error) {
      if (error) return;
      const sharedDefine = {
        __WEBDESK_IS_EXTENSION__: JSON.stringify(true),
        __WEBDESK_APP_VERSION__: JSON.stringify(EXTENSION_APP_VERSION),
      };

      await Promise.all([
        viteBuild({
          configFile: false,
          logLevel: 'warn',
          publicDir: false,
          define: sharedDefine,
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
        }),
        viteBuild({
          configFile: false,
          logLevel: 'warn',
          publicDir: false,
          define: sharedDefine,
          build: {
            outDir: path.resolve(__dirname, 'dist'),
            emptyOutDir: false,
            sourcemap: false,
            target: 'es2022',
            minify: 'esbuild',
            rollupOptions: {
              input: BACKGROUND_ENTRY,
              output: {
                format: 'es',
                entryFileNames: 'background.js',
                inlineDynamicImports: true,
              },
            },
          },
        }),
      ]);
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: 'public',
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(true),
    __WEBDESK_APP_VERSION__: JSON.stringify(EXTENSION_APP_VERSION),
  },
  plugins: [react(), tailwindcss(), buildStandaloneRuntimeEntriesPlugin()],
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
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        experimentalMinChunkSize: 4096,
        manualChunks(id, { getModuleInfo }) {
          const normalized = id.replace(/\\/g, '/');

          if (normalized.endsWith('/docs/presets.json')) {
            return 'presets-data';
          }

          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            if (normalized.includes('/node_modules/lucide-react/')) {
              // Group icons imported by Popup or Options (plus shared createLucideIcon core)
              // into a single small `ext-ui-icons` chunk so popup.html & options.html never
              // emit 14-20 tiny icon preloads OR pull in unrelated New Tab / modal icons.
              const info = getModuleInfo(id);
              const importers = info?.importers ?? [];
              const usedByPopupOrOptions = importers.some((imp) =>
                /\/extension\/src\/(?:popup|options)\//.test(imp.replace(/\\/g, '/')),
              );
              if (
                usedByPopupOrOptions ||
                /\/node_modules\/lucide-react\/dist\/esm\/(?:createLucideIcon|defaultAttributes|shared\/)/.test(
                  normalized,
                )
              ) {
                return 'ext-ui-icons';
              }
              return undefined;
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

          // Consolidate Popup / Options shared runtime, theme, i18n & zero-DOM helpers into one chunk.
          if (
            /\/extension\/src\/shared\/(extensionRuntime|i18n|themeSync|popupHealthCache|authInspect|tabFocus|urlUtils)\.ts$/.test(
              normalized,
            ) ||
            /\/packages\/shared\/src\/(?:serverProbe|jwt|urlSecurity|palette|pendingQueue|chrome\/.+)\.ts$/.test(
              normalized,
            )
          ) {
            return 'ext-ui-shared';
          }

          return undefined;
        },
      },
    },
  },
});
