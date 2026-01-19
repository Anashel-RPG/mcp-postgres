import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cwd = resolve(__dirname, '..');

const isWin = process.platform === 'win32';
const NODE = process.execPath;
const NPM_CLI = process.env.npm_execpath; // available when launched via `npm run`

function spawnNpmRun(scriptName) {
  if (NPM_CLI) {
    return spawn(NODE, [NPM_CLI, 'run', scriptName], { cwd, stdio: 'inherit' });
  }
  // Fallback if someone runs `node scripts/dev.mjs` directly
  const npmCmd = isWin ? 'npm.cmd' : 'npm';
  return spawn(npmCmd, ['run', scriptName], { cwd, stdio: 'inherit' });
}

const wrangler = spawnNpmRun('dev:backend');
const vite = spawnNpmRun('dev:frontend');

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  try { wrangler.kill('SIGINT'); } catch {}
  try { vite.kill('SIGINT'); } catch {}
  // Give children a moment to exit cleanly (especially on Windows)
  setTimeout(() => process.exit(code), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

wrangler.on('exit', (code) => shutdown(code ?? 0));
vite.on('exit', (code) => shutdown(code ?? 0));
wrangler.on('error', () => shutdown(1));
vite.on('error', () => shutdown(1));


