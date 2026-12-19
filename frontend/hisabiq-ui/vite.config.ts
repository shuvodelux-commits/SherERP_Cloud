import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Relative assets preserve the existing portable UI preview and GitHub Pages build.
// Only explicit connected development proxies API requests (/api/v1/* and /api/v2/parties*)
// to the local Cloudflare Worker dev server (wrangler dev, default http://127.0.0.1:8787).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const connected = env.VITE_HISABIQ_INTEGRATION_MODE === 'connected'
  const apiTarget = env.HISABIQ_API_TARGET || 'http://127.0.0.1:8787'
  return {
    base: './',
    plugins: [react()],
    optimizeDeps: {
      exclude: ['@sqlite.org/sqlite-wasm'],
    },
    worker: {
      format: 'es',
    },
    server: connected
      ? {
          proxy: {
            '/api': {
              target: apiTarget,
              changeOrigin: false,
            },
          },
        }
      : undefined,
  }
})
