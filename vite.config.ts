import { defineConfig } from 'vite'

// Relative base so the built site works from any host or subfolder.
export default defineConfig({
    base: './',
    build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
    worker: { format: 'es' },
})
