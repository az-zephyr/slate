import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    allowedHosts: ['.trycloudflare.com'],
    proxy: { '/v1': { target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3100' } },
  },
  preview: {
    allowedHosts: ['.trycloudflare.com'],
    proxy: { '/v1': { target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3100' } },
  },
});
