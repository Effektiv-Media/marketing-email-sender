import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // In dev, forward /api/* to the local Express server (server/dev.js).
    // In production on Vercel, /api/* is served by serverless functions.
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
})
