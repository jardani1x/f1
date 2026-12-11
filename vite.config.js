import { defineConfig } from 'vite';

// base './' so the build works from any static host or sub-folder; host true for LAN testing on phones.
export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: { target: 'es2020', chunkSizeWarningLimit: 1500 },
});
