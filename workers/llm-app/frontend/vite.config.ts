import type { UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import fs from 'fs';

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
  const envUrl = String(process.env.VITE_LLM_APP_URL || process.env.LLM_APP_URL || '').trim();
  if (envUrl) return envUrl;
  const cfg = readUserConfig();
  const cfgUrl = typeof cfg?.llm_app_url === 'string' ? cfg.llm_app_url.trim() : '';
  if (cfgUrl) return cfgUrl;
  // Fallback: update this to your deployed worker URL for dev proxy
  return 'https://llm-app.YOUR-SUBDOMAIN.workers.dev';
}

const config: UserConfig = {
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
        configure: (proxy: any) => {
          proxy.on('proxyRes', (proxyRes: any) => {
            const sc = proxyRes.headers['set-cookie'];
            if (!sc) return;
            const arr = Array.isArray(sc) ? sc : [String(sc)];
            proxyRes.headers['set-cookie'] = arr.map((cookie: string) => {
              let c = cookie;
              c = c.replace(/;\s*secure/ig, '');
              c = c.replace(/;\s*samesite=none/ig, '; SameSite=Lax');
              return c;
            });
          });
        },
      },
    },
  },
};

export default config;
