/* eslint-disable no-console */
/**
 * scripts/setup.cjs
 *
 * Full repo setup:
 * - Ensures root dependencies are installed (workspaces)
 * - Verifies Wrangler is runnable in each worker workspace
 * - Sets up Cloudflare secrets (if logged in; otherwise prints next steps)
 * - Sets up demo DB (skips if demo.discharges already exists unless --force)
 *
 * Usage:
 *   npm run setup
 *   npm run setup -- --force         (force secrets + force DB re-import)
 *   npm run setup -- --skip-secrets
 *   npm run setup -- --skip-db
 *   npm run setup -- --full          (passed through to DB import)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const NODE = process.execPath;
const NPM_CLI = process.env.npm_execpath; // set when invoked via `npm run ...`
const WRANGLER_JS = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function log(msg) {
  console.log(msg);
}

function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (res.error) throw res.error;
  return res.status;
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', ...opts });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function runNpm(args) {
  // Prefer running npm via its JS entrypoint so we don't depend on PATH/npm.cmd.
  if (NPM_CLI) {
    return run(NODE, [NPM_CLI, ...args]);
  }

  // Fallback (e.g. if someone runs `node scripts/setup.cjs` directly)
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return run(comspec, ['/d', '/s', '/c', 'npm', ...args], { windowsVerbatimArguments: true });
  }
  return run('npm', args);
}

function runNpmCapture(args) {
  if (NPM_CLI) {
    return runCapture(NODE, [NPM_CLI, ...args]);
  }
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return runCapture(comspec, ['/d', '/s', '/c', 'npm', ...args], { windowsVerbatimArguments: true });
  }
  return runCapture('npm', args);
}

function parseArgs() {
  const args = process.argv.slice(2);
  const takeFlag = (name) => args.includes(name);
  const strip = new Set(['--force', '--skip-secrets', '--skip-db', '--skip-doctor']);

  return {
    force: takeFlag('--force'),
    skipSecrets: takeFlag('--skip-secrets'),
    skipDb: takeFlag('--skip-db'),
    skipDoctor: takeFlag('--skip-doctor'),
    // forward everything except our own flags
    forwardToDb: args.filter((a) => !strip.has(a)),
    forwardToSecrets: args.filter((a) => a === '--force'),
  };
}

function runDoctor() {
  log('');
  log('🩺 Running system diagnosis (doctor)...');
  const status = run('node', ['scripts/doctor.cjs', '--mode=setup']);
  if (status !== 0) fail('System diagnosis failed. Fix the issues above (or re-run with --skip-doctor to bypass).');
}

function ensureRootInstall() {
  const nodeModules = path.join(ROOT, 'node_modules');
  if (fs.existsSync(nodeModules)) return;

  log('📦 Installing dependencies (root workspaces)...');
  const status = runNpm(['install', '--no-audit', '--no-fund']);
  if (status !== 0) fail('npm install failed');
}

function checkWrangler(workspace) {
  // IMPORTANT: do not rely on PATH/.bin shims here (they may be non-executable on some filesystems).
  // Always run the repo-pinned Wrangler via Node.
  const res = runCapture(NODE, [WRANGLER_JS, '--version'], { cwd: ROOT });
  if (res.status !== 0) return { ok: false, version: null, detail: (res.stderr || res.stdout).trim() };
  const version = (res.stdout || '').trim();
  return { ok: true, version, detail: null };
}

function discoverWorkerWorkspaces() {
  const workersDir = path.join(ROOT, 'workers');
  if (!fs.existsSync(workersDir)) return [];

  const entries = fs.readdirSync(workersDir, { withFileTypes: true });
  const names = [];

  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const pkgPath = path.join(workersDir, ent.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      names.push(String(pkg.name || ent.name));
    } catch {
      names.push(ent.name);
    }
  }

  // stable order helps predictable output
  return names.sort();
}

function ensureWranglerV4() {
  const workspaces = discoverWorkerWorkspaces();
  if (workspaces.length === 0) {
    fail('No worker workspaces found under workers/*. Expected at least pg-mcp and llm-app.');
  }
  for (const ws of workspaces) {
    const { ok, version, detail } = checkWrangler(ws);
    if (!ok) {
      fail(
        `Wrangler is not runnable in workspace "${ws}".\n` +
        `Run "npm install" then re-run "npm run setup".\n` +
        (detail ? `Details: ${detail}\n` : '')
      );
    }

    // Best-effort major check (wrangler prints e.g. "wrangler 4.54.0")
    const m = String(version).match(/(\d+)\.(\d+)\.(\d+)/);
    if (m && Number(m[1]) < 4) {
      fail(`Wrangler v4+ required. Workspace "${ws}" reports: ${version}`);
    }
    log(`✅ Wrangler ok (${ws}): ${version}`);
  }
}

function setupSecrets({ force }) {
  log('');
  log('🔐 Setting up Cloudflare secrets...');
  const args = force ? ['scripts/setup-secrets.cjs', '--force'] : ['scripts/setup-secrets.cjs'];
  const status = run('node', args);
  if (status !== 0) fail('Secret setup failed');
}

function setupDb({ force, forwardArgs }) {
  log('');
  log('🗄️  Setting up demo database...');

  // Default behavior for "full setup": do NOT prompt, do NOT destroy existing data.
  // Only re-import when --force is supplied.
  const dbArgs = ['sql/setup/data-import.cjs'];
  if (force) dbArgs.push('--force');
  else dbArgs.push('--skip-if-exists');
  dbArgs.push(...forwardArgs);

  const status = run('node', dbArgs);
  if (status !== 0) fail('Database setup failed');
}

function main() {
  const args = parseArgs();

  log('=== MCP Postgres: Full Setup ===');

  if (!args.skipDoctor) {
    runDoctor();
  } else {
    log('⏭️  Skipping system diagnosis (--skip-doctor).');
  }

  ensureRootInstall();
  ensureWranglerV4();

  if (!args.skipSecrets) {
    setupSecrets({ force: args.force });
  } else {
    log('⏭️  Skipping secrets (--skip-secrets).');
  }

  if (!args.skipDb) {
    setupDb({ force: args.force, forwardArgs: args.forwardToDb });
  } else {
    log('⏭️  Skipping database import (--skip-db).');
  }

  log('');
  log('✅ Setup finished.');
}

main();


