import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: false,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    testTimeout: 25000,
    coverage: {
      provider: 'v8',
      thresholds: { lines: 80, statements: 80 },
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/test/**', 'src/**/*.test.{js,jsx}'],
      reporter: ['text-summary', 'html', 'json-summary'],
    },
    setupFiles: './src/test/setup.js',
  },
})
