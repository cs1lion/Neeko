import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig, type PluginOption } from 'vite';

export default defineConfig(({ mode }) => {
  const enableHttps = mode === 'https';
  const plugins: PluginOption[] = [react(), tailwindcss()];

  if (enableHttps) {
    plugins.push(basicSsl());
  }

  const gatewayTarget = process.env.VITE_GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:4100';

  return {
    plugins,
    resolve: {
      dedupe: ['three', '@react-three/fiber', '@pixiv/three-vrm'],
    },
    server: {
      host: true,
      port: 5173,
      strictPort: false,
      proxy: {
        '/api': {
          target: gatewayTarget,
          changeOrigin: true,
        },
        '/ws': {
          target: gatewayTarget,
          ws: true,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: true,
      port: 4173,
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('@pixiv/three-vrm')) return 'vrm';
            if (id.includes('three/build') || id.includes('three\\build') || id.includes('three/examples') || id.includes('three\\examples')) {
              return 'three';
            }
            if (id.includes('@react-three/fiber')) return 'r3f';
            return undefined;
          },
        },
      },
    },
  };
});
