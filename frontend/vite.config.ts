import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const SW_VERSION_PLACEHOLDER = '__WEBDESK_SW_CACHE_VERSION__';
const SW_CORE_ASSETS_PLACEHOLDER = '/*__WEBDESK_SW_CORE_ASSETS__*/ []';

function readPackageVersion(): string {
  try {
    const pkgRaw = fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // ignore read errors
  }
  return '0.0.0';
}

function extractCoreEntryAssetsFromHtml(html: string): string[] {
  const assets = new Set<string>();
  const attrRe =
    /<(?:script\b[^>]*\bsrc|link\b[^>]*\brel=["'](?:stylesheet|modulepreload)["'][^>]*\bhref|link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["'](?:stylesheet|modulepreload)["'])=["']([^"']+)["']/gi;

  // Simpler, attribute-order-independent scan across <script> and <link> tags
  void attrRe;
  const tagRe = /<(script|link)\b[^>]*>/gi;
  for (const match of html.matchAll(tagRe)) {
    const tag = match[0];
    const tagName = match[1].toLowerCase();
    if (tagName === 'script') {
      const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i);
      const src = srcMatch?.[1]?.trim();
      if (src && (src.startsWith('/assets/') || src.startsWith('./assets/'))) {
        assets.add(src.startsWith('./') ? src.slice(1) : src);
      }
    } else if (tagName === 'link') {
      const relMatch = tag.match(/\brel=["']([^"']+)["']/i);
      const rel = relMatch?.[1]?.toLowerCase() ?? '';
      if (rel === 'stylesheet' || rel === 'modulepreload') {
        const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
        const href = hrefMatch?.[1]?.trim();
        if (href && (href.startsWith('/assets/') || href.startsWith('./assets/'))) {
          assets.add(href.startsWith('./') ? href.slice(1) : href);
        }
      }
    }
  }

  return Array.from(assets).sort();
}

const APP_VERSION = readPackageVersion();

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
      const distDir = path.resolve(__dirname, outDir);
      const swDistPath = path.resolve(distDir, 'sw.js');
      if (!fs.existsSync(swDistPath)) return;
      let source = fs.readFileSync(swDistPath, 'utf8');
      const buildStamp = bundleFingerprint || Date.now().toString(36);
      if (source.includes(SW_VERSION_PLACEHOLDER)) {
        source = source.replaceAll(SW_VERSION_PLACEHOLDER, `webdesk-pwa-${buildStamp}`);
      }
      const indexHtmlPath = path.resolve(distDir, 'index.html');
      const coreAssets = fs.existsSync(indexHtmlPath)
        ? extractCoreEntryAssetsFromHtml(fs.readFileSync(indexHtmlPath, 'utf8'))
        : [];
      if (source.includes(SW_CORE_ASSETS_PLACEHOLDER)) {
        source = source.replace(SW_CORE_ASSETS_PLACEHOLDER, JSON.stringify(coreAssets));
      }
      fs.writeFileSync(swDistPath, source, 'utf8');
    },
  };
}

function adminMpaDevRewritePlugin(): Plugin {
  return {
    name: 'webdesk-admin-mpa-dev-rewrite',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const rawUrl = req.url ?? '';
        const [pathname, search = ''] = rawUrl.split('?', 2);
        const isAdminRoute =
          pathname === '/admin' ||
          pathname === '/admin/' ||
          (pathname.startsWith('/admin/') && !/\.[a-z0-9]+$/i.test(pathname));
        if (isAdminRoute) {
          req.url = search ? `/admin.html?${search}` : '/admin.html';
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), adminMpaDevRewritePlugin(), injectSwCacheVersionPlugin()],
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(false),
    __WEBDESK_APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@presets': path.resolve(__dirname, '../docs'),
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        admin: path.resolve(__dirname, 'admin.html'),
      },
      output: {
        experimentalMinChunkSize: 8192,
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');

          if (normalized.endsWith('/docs/presets.json')) {
            return 'presets-data';
          }

          if (
            normalized.includes('/packages/shared/src/') ||
            normalized.includes('/frontend/src/api/') ||
            normalized.includes('/frontend/src/i18n/') ||
            normalized.includes('/frontend/src/utils/toastBus.ts') ||
            normalized.includes('/frontend/src/utils/themeTokens.ts') ||
            normalized.includes('/frontend/src/utils/urlSafety.ts') ||
            normalized.includes('/frontend/src/hooks/useCopyToClipboard.ts') ||
            normalized.includes('/frontend/src/components/desktop/ToastContainer.tsx') ||
            normalized.includes('/frontend/src/components/error-boundary/ModalErrorBoundary.tsx') ||
            normalized.includes('/frontend/src/components/modals/modalStack.ts') ||
            normalized.includes('/frontend/src/components/modals/useFocusTrap.ts') ||
            normalized.includes('/frontend/src/components/modals/auth/authValidation.ts')
          ) {
            return 'shared-core';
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
            if (normalized.includes('/node_modules/lucide-react/')) {
              return 'vendor-icons';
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
