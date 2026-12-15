import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: '../client/public',
  resolve: {
    dedupe: ['three', '@react-three/fiber', '@pixiv/three-vrm'],
  },
  server: {
    host: true,
    port: 5178,
    strictPort: false,
  },
  preview: {
    host: true,
    port: 5178,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@pixiv/three-vrm')) return 'vrm';
          if (
            id.includes('three/build') ||
            id.includes('three\\build') ||
            id.includes('three/examples') ||
            id.includes('three\\examples')
          ) {
            return 'three';
          }
          if (id.includes('@react-three/fiber')) return 'r3f';
          return undefined;
        },
      },
    },
  },
});
