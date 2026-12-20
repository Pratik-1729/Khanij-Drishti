import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import cesium from 'vite-plugin-cesium';

// `npm run dev` proxies /api to the FastAPI container on localhost:8000.
export default defineConfig({
  plugins: [react(), cesium()],
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    port: 5173,
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:8000', rewrite: (p) => p.replace(/^\/api/, '') } },
  },
});
