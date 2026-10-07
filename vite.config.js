import { defineConfig } from 'vite';

export default defineConfig({
  // Three.js (≈600 kB) is split into its own chunk, loaded only when the 3D tab opens.
  build: { chunkSizeWarningLimit: 700 },
});
