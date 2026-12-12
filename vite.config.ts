import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import legacy from '@vitejs/plugin-legacy';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api/sgpc': {
          target: 'https://sgpc.net',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/sgpc/, ''),
          secure: false,
        },
        '/api/hs': {
          target: 'https://hs.sgpc.net',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/hs/, ''),
        },
      },
    },
    plugins: [
      react(),
      // Older phones ship outdated Android System WebView builds; without this the
      // modern-only bundle fails to parse and the app shows a blank screen.
      legacy({ targets: ['chrome >= 61', 'android >= 6'], modernPolyfills: true }),
    ],
    define: {
      'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      }
    }
  };
});
