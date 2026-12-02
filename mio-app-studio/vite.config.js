import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Ascolta su IPv4: il port forwarding di VS Code si collega a 127.0.0.1
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
})
