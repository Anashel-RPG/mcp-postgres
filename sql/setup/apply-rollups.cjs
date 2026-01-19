/* eslint-disable no-console */
/**
 * sql/setup/apply-rollups.cjs
 *
 * Apply demo rollups WITHOUT re-importing data.
 *
 * Usage:
 *   npm run setup:db:rollups
 *
 * Reads DATABASE_URL from sql/setup/.env (same as data-import.cjs).
 * Runs: sql/03_demo_rollups.sql
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function timestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function log(msg) {
  console.log(`[${timestamp()}] ${msg}`);
}

function error(msg) {
  console.error(`[${timestamp()}] ERROR: ${msg}`);
  process.exit(1);
}

function repoRoot() {
  return path.resolve(__dirname, '..', '..');
}

function ensureDependencies(rootDir) {
  const required = ['dotenv', 'pg'];
  const missing = [];
  for (const name of required) {
    try {
      require(name);
    } catch {
      missing.push(name);
    }
  }
  if (missing.length === 0) return;

  log(`Installing missing dependencies: ${missing.join(', ')}`);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['install', '--no-audit', '--no-fund'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    error('Failed to install dependencies. Run: npm install');
  }
}

function loadEnv(rootDir) {
  const envPath = path.join(rootDir, 'sql', 'setup', '.env');
  const templatePath = path.join(rootDir, 'sql', 'setup', 'env.template');

  if (!fs.existsSync(envPath)) {
    const template = fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, 'utf8')
      : 'DATABASE_URL=\n';
    fs.writeFileSync(envPath, template, 'utf8');
    log(`Created ${envPath} from template`);
    log('Edit this file with your database connection, then re-run: npm run setup:db:rollups');
    process.exit(1);
  }

  require('dotenv').config({ path: envPath });
  return envPath;
}

function getConnectionConfig() {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) error('DATABASE_URL not set in sql/setup/.env');

  const match = url.match(/^postgres(?:ql)?:\/\/([^:]+):([^@]+)@([^:\/]+):?(\d+)?\/(.+?)(\?.*)?$/);
  if (!match) {
    error('DATABASE_URL format should be: postgres://user:password@host:5432/database');
  }

  const [, user, password, host, port, database] = match;
  const params = new URLSearchParams(match[6] || '');
  const sslMode = params.get('sslmode') || '';
  const needsSsl = ['require', 'verify-ca', 'verify-full'].includes(sslMode) || params.get('ssl') === 'true';

  return {
    host,
    port: parseInt(port || '5432', 10),
    database,
    user,
    password,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  };
}

async function main() {
  const rootDir = repoRoot();
  ensureDependencies(rootDir);

  const envPath = loadEnv(rootDir);
  log(`Using config: ${envPath}`);

  const config = getConnectionConfig();
  log(`Database: ${config.host}:${config.port}/${config.database}`);

  const rollupPath = path.join(rootDir, 'sql', '03_demo_rollups.sql');
  if (!fs.existsSync(rollupPath)) {
    error(`Rollup SQL not found: ${rollupPath}`);
  }

  const sql = fs.readFileSync(rollupPath, 'utf8');

  const { Client } = require('pg');
  const client = new Client(config);

  try {
    log('Connecting to database...');
    await client.connect();

    const version = await client.query('SHOW server_version');
    log(`Connected (PostgreSQL ${version.rows[0].server_version})`);

    log('Applying rollups (materialized views)...');
    const start = Date.now();
    await client.query('SET statement_timeout TO 0');
    await client.query(sql);
    const elapsed = Date.now() - start;
    log(`✓ Rollups applied in ${elapsed.toLocaleString()} ms`);

    const mv = await client.query(`
      SELECT
        table_schema,
        table_name
      FROM information_schema.tables
      WHERE table_schema = 'demo' AND table_name LIKE 'mv_%'
      ORDER BY table_name
    `);
    log(`✓ demo.mv_* present: ${mv.rows.length}`);
    for (const r of mv.rows) log(`  - ${r.table_schema}.${r.table_name}`);
  } catch (e) {
    error(e instanceof Error ? e.message : String(e));
  } finally {
    try { await client.end(); } catch {}
  }
}

main();


