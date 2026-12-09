import { defineConfig } from 'vite';
import type { ProxyOptions } from 'vite';

import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/v2': { target: (globalThis as { env?: Record<string, string | undefined> }).env?.VITE_API_URL ?? 'http://localhost:8787', changeOrigin: true, ws: true } as ProxyOptions
    }
  },
  build: { outDir: 'dist' }
});
