#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * scripts/fix-wrangler.cjs
 *
 * Single entrypoint to ensure Wrangler is usable system-wide and within this repo,
 * without forcing version checks on every npm script.
 *
 * What it does:
 * - Verifies GLOBAL `wrangler` is on PATH and is 4.x (never 3.x).
 * - Verifies repo-local `node_modules/wrangler` is 4.x.
 * - Fixes executable bit on `node_modules/.bin/wrangler` if it exists but isn't executable.
 *
 * What it will NOT do automatically:
 * - Delete any files/directories (node_modules, etc.)
 * - Log you into Cloudflare
 *
 * Usage:
 *   npm run fix:wrangler
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const NODE = process.execPath;

function majorFromVersionText(txt) {
  const m = String(txt || '').match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? Number(m[1]) : null;
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', ...opts });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    error: res.error || null,
  };
}

function fail(msg) {
  console.error(`\nWRANGLER FIX FAILED\n${msg}\n`);
  process.exit(1);
}

function info(msg) {
  console.log(msg);
}

function checkGlobalWrangler() {
  const r = runCapture('wrangler', ['--version']);
  if (!r.ok) {
    fail(
      `Global \`wrangler\` is not available on PATH.\n\n` +
        `Fix:\n` +
        `- Install Wrangler 4 globally: npm install -g wrangler@4\n` +
        `- Then verify: wrangler --version\n`
    );
  }

  const major = majorFromVersionText(r.stdout || r.stderr);
  if (major == null) {
    fail(`Could not parse global Wrangler version from:\n${r.stdout || r.stderr}`);
  }
  if (major < 4) {
    fail(
      `Global Wrangler must be 4.x (NEVER 3.x). Found: ${r.stdout || r.stderr}\n\n` +
        `Fix:\n` +
        `- Upgrade globally: npm install -g wrangler@4\n` +
        `- Verify: wrangler --version\n`
    );
  }

  info(`✅ Global wrangler OK: ${r.stdout || r.stderr}`);
}

function checkLocalWrangler() {
  const pkgPath = path.join(ROOT, 'node_modules', 'wrangler', 'package.json');
  if (!fs.existsSync(pkgPath)) {
    fail(
      `Repo-local Wrangler is missing at ${pkgPath}\n\n` +
        `Fix:\n` +
        `- From repo root: npm install\n`
    );
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const major = majorFromVersionText(pkg.version);
  if (major !== 4) {
    fail(
      `Repo-local Wrangler must be 4.x. Found: ${pkg.version}\n\n` +
        `Fix:\n` +
        `- From repo root: npm install --save-dev wrangler@4\n`
    );
  }
  info(`✅ Repo-local wrangler OK: ${pkg.version}`);
}

function fixWranglerBinPermissions() {
  // On some setups (notably certain filesystem/zip-extract scenarios), the .bin shim can lose exec bit.
  const bin = path.join(ROOT, 'node_modules', '.bin', 'wrangler');
  if (!fs.existsSync(bin)) {
    info('ℹ️  node_modules/.bin/wrangler does not exist (ok).');
    return;
  }

  try {
    fs.accessSync(bin, fs.constants.X_OK);
    info('✅ node_modules/.bin/wrangler is executable.');
    return;
  } catch {
    // try to chmod
  }

  try {
    const st = fs.statSync(bin);
    // Add execute bits for user/group/other (keep existing perms)
    const nextMode = st.mode | 0o111;
    fs.chmodSync(bin, nextMode);
    fs.accessSync(bin, fs.constants.X_OK);
    info('✅ Fixed executable permissions on node_modules/.bin/wrangler.');
  } catch (e) {
    fail(
      `Found node_modules/.bin/wrangler but could not make it executable.\n` +
        `Path: ${bin}\n` +
        `Error: ${e instanceof Error ? e.message : String(e)}\n\n` +
        `Fix (manual):\n` +
        `- chmod +x "${bin}"\n`
    );
  }
}

function main() {
  info('=== Fix Wrangler ===');
  checkGlobalWrangler();
  checkLocalWrangler();
  fixWranglerBinPermissions();

  // Bonus: ensure the pinned local wrangler can run too (without relying on .bin shims).
  const wranglerJs = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (fs.existsSync(wranglerJs)) {
    const r = runCapture(NODE, [wranglerJs, '--version']);
    if (r.ok) info(`✅ Local wrangler runnable via node: ${r.stdout || r.stderr}`);
    else fail(`Local wrangler exists but is not runnable via node.\n${r.stderr || r.stdout}`);
  }

  info('\n✅ Wrangler looks good.\n');
}

main();

