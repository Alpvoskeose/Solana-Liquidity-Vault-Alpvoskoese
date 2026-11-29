import { createRequire } from 'node:module';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const resolve = createRequire(import.meta.url).resolve;
export default defineConfig({
  envPrefix: 'VITE_APPCYCLING_',
  define: { global: 'globalThis' },
  resolve: {
    alias: [
      { find: /^(node:)?buffer$/, replacement: resolve('buffer/') },
      { find: /^(node:)?process$/, replacement: resolve('process/browser') },
    ],
  },
  plugins: [react(), tailwindcss()],
});
