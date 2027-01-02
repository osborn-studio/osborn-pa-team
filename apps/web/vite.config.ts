import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  build: { target: ['chrome87', 'safari15.4'] },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/auth': 'http://localhost:3000',
      '/cli': 'http://localhost:3000',
    },
  },
  test: { environment: 'jsdom' },
})
