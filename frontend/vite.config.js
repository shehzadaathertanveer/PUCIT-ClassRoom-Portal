import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [tailwindcss(), react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react-router') || id.includes('react-dom') || /[/\\]react[/\\]/.test(id)) {
              return 'react-vendor';
            }
            if (id.includes('@heroicons/react')) {
              return 'icons';
            }
            if (id.includes('axios')) {
              return 'http';
            }
          }
        },
      },
    },
  },
})
