import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// BASE_PATH lets the same build target either a root-served host (Cloudflare
// Pages, Netlify) or a GitHub Pages project site served from /<repo>/.
// The Pages workflow sets BASE_PATH=/Pitched/; everything else defaults to root.
const base = process.env.BASE_PATH ?? '/'

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    // Bind all interfaces so a phone on the same network can reach `npm run dev`.
    // Note: plain http:// over a LAN/Tailscale IP is NOT a secure context, so
    // getUserMedia will be refused there. See README — deploy over HTTPS instead.
    host: true,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
