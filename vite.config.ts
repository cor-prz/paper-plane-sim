import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the built site also works from a sub-folder (e.g. GitHub Pages).
  base: './',
  build: {
    // three.js alone is ~600 kB minified; that is expected for a 3D app.
    chunkSizeWarningLimit: 1000,
  },
});
