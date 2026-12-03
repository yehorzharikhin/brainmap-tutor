import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * 8C: a standalone page of the newest visual kinds, drawn by the app's own
 * components and styles, for the owner to try before a batch is final
 * (`pnpm --filter @brain/app exec vite build --config vite.demo.config.ts --outDir <dir>`).
 */
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { rollupOptions: { input: resolve(import.meta.dirname, 'demo/visuals.html') }, sourcemap: false, chunkSizeWarningLimit: 2000 },
});
