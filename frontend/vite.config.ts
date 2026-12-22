import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Parallel test servers must not rewrite one another's optimized dependencies.
  cacheDir:
    process.env.TORCHBEARER_TEST_SECONDARY === '1'
      ? 'node_modules/.vite-secondary'
      : undefined,
  server: {
    host: '127.0.0.1',
    port: Number(process.env.TORCHBEARER_FRONTEND_PORT ?? '5173'),
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${process.env.TORCHBEARER_BACKEND_PORT ?? '8000'}`,
    },
  },
})
