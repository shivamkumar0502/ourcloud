import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The home page explains our nine storage nodes. With STORAGE=r2 that would not be true, so it says something else.
// Taken from the environment, or from gateway/.env beside us.
const gatewayEnv = new URL('../gateway/.env', import.meta.url);
const storage = process.env.STORAGE ?? (existsSync(gatewayEnv) ? parseEnv(readFileSync(gatewayEnv, 'utf8')).STORAGE : undefined) ?? 'nodes';

const GATEWAY = 'http://localhost:3000';

export default defineConfig({
  define: { __OWN_NODES__: JSON.stringify(storage.trim().toLowerCase() !== 'r2') },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    fs: { allow: ['.', '../shared'] },      // plans.json is shared with the Gateway
    // The browser calls /api/accounts/login → Vite forwards it to http://localhost:3000/accounts/login
    // Same origin for the browser, so no CORS problems.
    proxy: {
      '/api': {
        target: GATEWAY,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});