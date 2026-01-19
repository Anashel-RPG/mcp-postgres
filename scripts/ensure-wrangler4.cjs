#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Guardrail: ensure we only run Wrangler 4.x.
 *
 * Why:
 * - npm workspaces can leave stale workspace node_modules around (e.g. workers/<name>/node_modules).
 * - npm scripts prepend <workspace>/node_modules/.bin to PATH, which can accidentally
 *   select an older Wrangler (e.g. 3.x) even if the repo root pins Wrangler 4.x.
 *
 * This script:
 * - Verifies the repo-root resolved wrangler/package.json major is 4.
 * - Verifies each workspace (workers/llm-app, workers/pg-mcp) resolves Wrangler major 4.
 * - Warns if it detects a vendored Wrangler inside a workspace node_modules with non-4 major.
 *
 * Intended usage: run as a pre* script before dev/deploy.
 */

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const ROOT = path.resolve(__dirname, '..');

function majorFromVersion(v) {
  const m = String(v || '').trim().match(/^(\d+)\./);
  return m ? Number(m[1]) : null;
}

function resolveWranglerVersion(fromDir) {
  const req = createRequire(path.join(fromDir, 'package.json'));
  const pkgPath = req.resolve('wrangler/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return { version: pkg.version, major: majorFromVersion(pkg.version), pkgPath };
}

function checkDirNodeModulesWrangler(workspaceDir) {
  // Best-effort: detect a *vendored* wrangler under workspace/node_modules (can override PATH).
  // This is intentionally a file-system check rather than `require.resolve` so it catches stale installs.
  const pkgPath = path.join(workspaceDir, 'node_modules', 'wrangler', 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return { version: pkg.version, major: majorFromVersion(pkg.version), pkgPath };
  } catch {
    return { version: '(unreadable)', major: null, pkgPath };
  }
}

function fail(msg) {
  console.error(`\nWRANGLER VERSION GUARD FAILED\n${msg}\n`);
  process.exit(1);
}

function main() {
  const targets = [
    { name: 'root', dir: ROOT },
    { name: 'workers/llm-app', dir: path.join(ROOT, 'workers', 'llm-app') },
    { name: 'workers/pg-mcp', dir: path.join(ROOT, 'workers', 'pg-mcp') },
  ];

  const results = [];
  for (const t of targets) {
    try {
      const r = resolveWranglerVersion(t.dir);
      results.push({ ...t, ...r });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      fail(
        `Could not resolve Wrangler from ${t.name} (${t.dir}).\n` +
        `Error: ${msg}\n\n` +
        `Fix:\n` +
        `- From repo root: rm -rf node_modules workers/*/node_modules && npm install\n`
      );
    }
  }

  const bad = results.filter(r => r.major !== 4);
  if (bad.length) {
    const lines = bad.map(r =>
      `- ${r.name}: resolved ${r.version} (${r.pkgPath})`
    ).join('\n');
    fail(
      `Wrangler must be 4.x everywhere, but we resolved:\n${lines}\n\n` +
      `Fix (recommended):\n` +
      `- From repo root: rm -rf node_modules workers/*/node_modules && npm install\n` +
      `- Or ensure all workspaces depend on wrangler@^4 and run: npm dedupe\n`
    );
  }

  // Warn about stale vendored wrangler copies inside workspace node_modules.
  const warnings = [];
  for (const t of targets.filter(x => x.name !== 'root')) {
    const vendored = checkDirNodeModulesWrangler(t.dir);
    if (vendored && vendored.major !== 4) {
      warnings.push(
        `- ${t.name}: found vendored ${vendored.version} at ${vendored.pkgPath}`
      );
    }
  }
  if (warnings.length) {
    console.warn(
      `\nWRANGLER VERSION WARNING\n` +
      `A non-4.x Wrangler exists inside a workspace node_modules and may override PATH:\n` +
      `${warnings.join('\n')}\n\n` +
      `Fix:\n` +
      `- rm -rf workers/*/node_modules/wrangler workers/*/node_modules/.bin/wrangler*\n`
    );
  }
}

main();


