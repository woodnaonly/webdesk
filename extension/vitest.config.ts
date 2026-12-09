import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  define: {
    __WEBDESK_IS_EXTENSION__: JSON.stringify(true),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '../frontend/src'),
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
