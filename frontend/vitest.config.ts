import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const frontendPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'),
) as { version?: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(false),
    __WEBDESK_APP_VERSION__: JSON.stringify(frontendPkg.version ?? '1.0.0'),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@presets': path.resolve(__dirname, '../docs'),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/dom/**/*.test.{ts,tsx}'],
    setupFiles: ['./tests/dom/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
});
