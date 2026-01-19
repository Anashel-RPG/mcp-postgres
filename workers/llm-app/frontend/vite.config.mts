import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import fs from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function readUserConfig(): { llm_app_url?: string } | null {
  try {
    const repoRoot = resolve(__dirname, '..', '..', '..');
    const p = resolve(repoRoot, 'config', 'user-config.json');
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    const json = JSON.parse(raw);
    if (!json || typeof json !== 'object') return null;
    return json;
  } catch {
    return null;
  }
}

function resolveRemoteApiTarget(): string {
  // Allow per-user override without committing anything:
  // - VITE_LLM_APP_URL=https://your-worker.workers.dev
  // - LLM_APP_URL=https://your-worker.workers.dev
  const envUrl = (process.env.VITE_LLM_APP_URL || process.env.LLM_APP_URL || '').trim();
  if (envUrl) return envUrl;
  const cfg = readUserConfig();
  const cfgUrl = typeof cfg?.llm_app_url === 'string' ? cfg.llm_app_url.trim() : '';
  if (cfgUrl) return cfgUrl;
  // Fallback: update this to your deployed worker URL for dev proxy
  return 'https://llm-app.YOUR-SUBDOMAIN.workers.dev';
}

export default defineConfig({
  plugins: [react()],
  root: resolve(__dirname),
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: resolveRemoteApiTarget(),
        changeOrigin: true,
        secure: true,
        configure: (proxy) => {
          // Dev UX: when proxying from http://localhost to https://<worker>,
          // the Worker may set `Secure; SameSite=None` cookies. Browsers drop those over HTTP.
          // Rewrite Set-Cookie to work on localhost.
          proxy.on('proxyRes', (proxyRes) => {
            const sc = proxyRes.headers['set-cookie'];
            if (!sc) return;
            const arr = Array.isArray(sc) ? sc : [String(sc)];
            proxyRes.headers['set-cookie'] = arr.map((cookie) => {
              let c = cookie;
              c = c.replace(/;\s*secure/ig, '');
              // SameSite=None requires Secure; switch to Lax for localhost.
              c = c.replace(/;\s*samesite=none/ig, '; SameSite=Lax');
              return c;
            });
          });
        },
      },
    },
  },
});


