import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the same build works at a domain's root and in a subfolder
  // (GitHub Pages serves project sites at /<repo>/).
  base: './',
  // Three.js (≈600 kB) is split into its own chunk, loaded only when the 3D tab opens.
  build: { chunkSizeWarningLimit: 700 },
});
