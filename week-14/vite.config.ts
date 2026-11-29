import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  envPrefix: 'VITE_APPCYCLING_',
  plugins: [react(), tailwindcss(), nodePolyfills({
    include: ['buffer', 'process'],
    globals: { Buffer: true, global: true, process: true },
  })],
});
