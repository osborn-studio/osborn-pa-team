import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const target = ['chrome87', 'safari15.4']

export default defineConfig({
  plugins: [react()],
  // Desktop Safari alone lets the minifier drop -webkit-text-size-adjust.
  build: { target, cssTarget: [...target, 'ios15'] },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/auth': 'http://localhost:3000',
      '/cli': 'http://localhost:3000',
    },
  },
  test: { environment: 'jsdom' },
})
