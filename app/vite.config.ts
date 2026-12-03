import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import scenesReady from './scenes-ready.mjs';

const api = `http://127.0.0.1:${process.env.BRAIN_API_PORT ?? 4747}`;

// In development the app runs on its own port and proxies the API to the server.
export default defineConfig({
  plugins: [react(), scenesReady()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': api,
      '/ws': { target: api, ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
});
