import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { recorderAssets } from './recorder-assets.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), recorderAssets()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/health' : 'http://127.0.0.1:8080',
      '/ready' : 'http://127.0.0.1:8080',
      '/api' :'http://127.0.0.1:8080',
    },
  },
})


