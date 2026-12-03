import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 5321, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
})
