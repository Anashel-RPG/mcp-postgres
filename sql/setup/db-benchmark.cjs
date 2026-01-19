/* eslint-disable no-console */
/**
 * sql/setup/db-benchmark.cjs
 *
 * Database capacity + concurrency benchmark for MCP Postgres demo.
 *
 * What it does:
 * - Reads sql/setup/.env (DATABASE_URL)
 * - Prints basic capacity / configuration knobs (max_connections, db size, etc.)
 * - Runs a benchmark at various concurrency levels and reports latency/RPS/errors
 *
 * Usage:
 *   node sql/setup/db-benchmark.cjs --help
 *   npm run bench:db
 *
 * Examples:
 *   node sql/setup/db-benchmark.cjs --query pivot --concurrency 1,2,5 --duration 20
 *   node sql/setup/db-benchmark.cjs --query pivot --concurrency 1 --explain
 *   node sql/setup/db-benchmark.cjs --query simple --concurrency 10 --duration 30
 *
 * Notes:
 * - This is NOT a replacement for production load testing tooling.
 * - For real “200 users”, you will likely want connection pooling (PgBouncer) and/or caching/materialization.
 */

const fs = require('fs');
const path = require('path');

// ============================================================================
// Logging / helpers
// ============================================================================

function timestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function log(msg) {
  console.log(`[${timestamp()}] ${msg}`);
}

function warn(msg) {
  console.warn(`[${timestamp()}] WARN: ${msg}`);
}

function error(msg) {
  console.error(`[${timestamp()}] ERROR: ${msg}`);
  process.exit(1);
}

function repoRoot() {
  return path.resolve(__dirname, '..', '..');
}

function clampNumber(n, min, max) {
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

function parseDurationSeconds(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function parseIntList(v) {
  if (!v) return [];
  const parts = String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isFinite(n) || n <= 0) continue;
    out.push(Math.trunc(n));
  }
  return out;
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  const idx = (p / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  const w = idx - lo;
  return sortedAsc[lo] * (1 - w) + sortedAsc[hi] * w;
}

function formatMs(n) {
  if (n == null) return '-';
  if (n < 1) return `${n.toFixed(2)}ms`;
  if (n < 1000) return `${n.toFixed(1)}ms`;
  return `${(n / 1000).toFixed(2)}s`;
}

function formatRps(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 10) return `${n.toFixed(2)}/s`;
  return `${n.toFixed(1)}/s`;
}

function padRight(s, w) {
  const str = String(s);
  if (str.length >= w) return str;
  return str + ' '.repeat(w - str.length);
}

function padLeft(s, w) {
  const str = String(s);
  if (str.length >= w) return str;
  return ' '.repeat(w - str.length) + str;
}

function printResultsTable(results) {
  const headers = ['c', 'ok', 'err', 'rps', 'p50', 'p95', 'p99', 'avg'];
  const rows = results.map((r) => ([
    r.concurrency,
    r.okCount,
    r.errCount,
    formatRps(r.rps),
    formatMs(r.latency.p50Ms),
    formatMs(r.latency.p95Ms),
    formatMs(r.latency.p99Ms),
    formatMs(r.latency.avgMs),
  ]));

  const all = [headers, ...rows];
  const widths = headers.map((_, i) => Math.max(...all.map((row) => String(row[i]).length)));

  const line = (row) =>
    row
      .map((cell, i) => (i <= 2 ? padLeft(cell, widths[i]) : padRight(cell, widths[i])))
      .join('  ');

  console.log(line(headers));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(r));
}

// ============================================================================
// Environment
// ============================================================================

function loadEnv(rootDir) {
  const envPath = path.join(rootDir, 'sql', 'setup', '.env');
  const templatePath = path.join(rootDir, 'sql', 'setup', 'env.template');

  if (!fs.existsSync(envPath)) {
    const template = fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, 'utf8')
      : 'DATABASE_URL=\n';
    fs.writeFileSync(envPath, template, 'utf8');
    log(`Created ${envPath} from template`);
    log('Edit this file with your database connection, then re-run the benchmark.');
    process.exit(1);
  }

  // dotenv is a root devDependency
  require('dotenv').config({ path: envPath });
  return envPath;
}

function getDatabaseUrl() {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) error('DATABASE_URL not set in sql/setup/.env');
  return url;
}

function redactDatabaseUrl(url) {
  // Best-effort redaction: postgres://user:pass@host:port/db?...
  try {
    const u = new URL(url);
    const redacted = new URL(url);
    if (redacted.password) redacted.password = '***';
    return redacted.toString();
  } catch {
    return url.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@');
  }
}

// ============================================================================
// Queries / scenarios
// ============================================================================

function getScenario(name) {
  const n = String(name || 'pivot').toLowerCase();

  if (n === 'pivot') {
    return {
      name: 'pivot_top_diagnoses',
      description: 'GROUP BY ccsr_diagnosis_description + ORDER BY COUNT desc (your pivot-style query)',
      // Mirrors the shape you shared from the MCP pivot response.
      sql: `
        SELECT
          ccsr_diagnosis_description,
          COUNT(discharge_id)::bigint AS discharges
        FROM demo.discharges
        GROUP BY ccsr_diagnosis_description
        ORDER BY discharges DESC
        LIMIT $1::int
        OFFSET $2::int
      `,
      defaultParams: { limit: 8, offset: 0 },
      params: (opts) => [Math.trunc(opts.limit), Math.trunc(opts.offset)],
    };
  }

  if (n === 'simple') {
    return {
      name: 'simple_select_year',
      description: 'Simple indexed filter (discharge_year) + small LIMIT (control query)',
      sql: `
        SELECT discharge_id
        FROM demo.discharges
        WHERE discharge_year = $1::int
        ORDER BY discharge_id
        LIMIT $2::int
      `,
      defaultParams: { year: 2021, limit: 200, offset: 0 },
      params: (opts) => [Math.trunc(opts.year), Math.trunc(opts.limit)],
    };
  }

  error(`Unknown --query "${name}". Use: pivot | simple`);
  return null;
}

// ============================================================================
// Introspection
// ============================================================================

async function safeShow(client, name) {
  try {
    const r = await client.query(`SHOW ${name}`);
    return String(r.rows?.[0]?.[name] || r.rows?.[0]?.[Object.keys(r.rows?.[0] || {})[0]] || '').trim();
  } catch {
    return null;
  }
}

async function safeQueryOne(client, sql) {
  try {
    const r = await client.query(sql);
    return r.rows?.[0] || null;
  } catch {
    return null;
  }
}

async function printDbInfo(client) {
  log('🔎 Database info (best-effort):');

  const version = await safeQueryOne(client, 'SELECT version() AS version');
  if (version?.version) log(`- version: ${version.version}`);

  const who = await safeQueryOne(
    client,
    `
      SELECT
        current_database() AS db,
        current_user AS user,
        inet_server_addr()::text AS server_addr,
        inet_server_port() AS server_port
    `,
  );
  if (who) {
    const addr = who.server_addr || '?';
    const port = who.server_port || '?';
    log(`- db/user: ${who.db || '?'} / ${who.user || '?'}`);
    log(`- server: ${addr}:${port}`);
  }

  const dbSize = await safeQueryOne(
    client,
    `SELECT pg_database_size(current_database()) AS bytes, pg_size_pretty(pg_database_size(current_database())) AS pretty`,
  );
  if (dbSize?.pretty) log(`- database_size: ${dbSize.pretty}`);

  const tableSize = await safeQueryOne(
    client,
    `
      SELECT
        pg_total_relation_size('demo.discharges'::regclass) AS bytes,
        pg_size_pretty(pg_total_relation_size('demo.discharges'::regclass)) AS pretty
    `,
  );
  if (tableSize?.pretty) log(`- demo.discharges_size: ${tableSize.pretty}`);

  const maxConnections = await safeShow(client, 'max_connections');
  if (maxConnections) log(`- max_connections: ${maxConnections}`);

  const sharedBuffers = await safeShow(client, 'shared_buffers');
  if (sharedBuffers) log(`- shared_buffers: ${sharedBuffers}`);

  const workMem = await safeShow(client, 'work_mem');
  if (workMem) log(`- work_mem: ${workMem}`);

  const effectiveCacheSize = await safeShow(client, 'effective_cache_size');
  if (effectiveCacheSize) log(`- effective_cache_size: ${effectiveCacheSize}`);

  const parallelGather = await safeShow(client, 'max_parallel_workers_per_gather');
  if (parallelGather) log(`- max_parallel_workers_per_gather: ${parallelGather}`);

  const statementTimeout = await safeShow(client, 'statement_timeout');
  if (statementTimeout) log(`- statement_timeout: ${statementTimeout}`);

  const activity = await safeQueryOne(
    client,
    `
      SELECT
        COUNT(*) FILTER (WHERE state = 'active')::int AS active,
        COUNT(*) FILTER (WHERE state = 'idle')::int AS idle,
        COUNT(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_in_tx,
        COUNT(*)::int AS total
      FROM pg_stat_activity
      WHERE datname = current_database()
    `,
  );
  if (activity) {
    log(`- connections (this db): total=${activity.total} active=${activity.active} idle=${activity.idle} idle_in_tx=${activity.idle_in_tx}`);
  }
}

// ============================================================================
// Benchmark core
// ============================================================================

function nowMs() {
  const [s, ns] = process.hrtime();
  return s * 1000 + ns / 1e6;
}

function createReservoirSampler(maxSamples) {
  const cap = Math.max(0, Math.trunc(maxSamples || 0));
  const samples = [];
  let seen = 0;

  function add(x) {
    seen += 1;
    if (cap === 0) return;
    if (samples.length < cap) {
      samples.push(x);
      return;
    }
    // Algorithm R
    const j = Math.floor(Math.random() * seen);
    if (j < cap) samples[j] = x;
  }

  function snapshotSorted() {
    const arr = samples.slice().sort((a, b) => a - b);
    return arr;
  }

  return { add, snapshotSorted, get seen() { return seen; }, get size() { return samples.length; } };
}

async function runLevel({ url, concurrency, durationSec, warmupSec, scenario, opts, statementTimeoutMs, sampleSize }) {
  const { Pool } = require('pg');

  // One client per worker keeps the test honest and avoids a single connection serializing work.
  const pool = new Pool({
    connectionString: url,
    max: concurrency,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 30_000,
    application_name: `db-benchmark(c=${concurrency})`,
  });

  const latencySampler = createReservoirSampler(sampleSize);
  let okCount = 0;
  let errCount = 0;
  let totalLatencyMs = 0;
  let minMs = Infinity;
  let maxMs = 0;
  const errorsByCode = new Map();
  const acquireSampler = createReservoirSampler(Math.min(5000, Math.max(500, Math.trunc(sampleSize / 4) || 0)));

  const start = nowMs();
  const warmupUntil = start + warmupSec * 1000;
  const until = warmupUntil + durationSec * 1000;

  async function worker(workerId) {
    const tAcquire0 = nowMs();
    const client = await pool.connect();
    const acquireMs = nowMs() - tAcquire0;
    acquireSampler.add(acquireMs);

    try {
      // Best-effort safety valve
      if (statementTimeoutMs != null) {
        await client.query(`SET statement_timeout TO '${Math.trunc(statementTimeoutMs)}ms'`);
      }

      // A tiny warmup query to ensure connection is ready
      await client.query('SELECT 1');

      while (true) {
        const t0 = nowMs();
        if (t0 >= until) break;

        try {
          const q0 = nowMs();
          await client.query(scenario.sql, scenario.params(opts));
          const qMs = nowMs() - q0;

          // Ignore warmup period in stats
          if (q0 >= warmupUntil) {
            okCount += 1;
            totalLatencyMs += qMs;
            latencySampler.add(qMs);
            if (qMs < minMs) minMs = qMs;
            if (qMs > maxMs) maxMs = qMs;
          }
        } catch (e) {
          if (t0 >= warmupUntil) {
            errCount += 1;
            const code = e && (e.code || e.sqlState || e.name) ? String(e.code || e.sqlState || e.name) : 'unknown';
            errorsByCode.set(code, (errorsByCode.get(code) || 0) + 1);
          }
        }
      }
    } finally {
      client.release();
    }
  }

  try {
    const workers = [];
    for (let i = 0; i < concurrency; i += 1) workers.push(worker(i));
    await Promise.all(workers);
  } finally {
    await pool.end();
  }

  const elapsedMs = (nowMs() - warmupUntil);
  const elapsedSec = Math.max(0.001, elapsedMs / 1000);
  const rps = okCount / elapsedSec;
  const avgMs = okCount ? totalLatencyMs / okCount : null;

  const latSorted = latencySampler.snapshotSorted();
  const acqSorted = acquireSampler.snapshotSorted();

  return {
    concurrency,
    durationSec,
    warmupSec,
    okCount,
    errCount,
    rps,
    latency: {
      samples: latencySampler.size,
      approx: okCount > latencySampler.size,
      minMs: Number.isFinite(minMs) ? minMs : null,
      maxMs: maxMs || null,
      avgMs,
      p50Ms: percentile(latSorted, 50),
      p95Ms: percentile(latSorted, 95),
      p99Ms: percentile(latSorted, 99),
    },
    acquire: {
      samples: acquireSampler.size,
      approx: acquireSampler.seen > acquireSampler.size,
      p50Ms: percentile(acqSorted, 50),
      p95Ms: percentile(acqSorted, 95),
      p99Ms: percentile(acqSorted, 99),
    },
    errorsByCode: Object.fromEntries([...errorsByCode.entries()].sort((a, b) => b[1] - a[1])),
  };
}

async function explainOnce({ url, scenario, opts }) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: url, application_name: 'db-benchmark(explain)' });
  await client.connect();
  try {
    log('🧠 EXPLAIN ANALYZE (this runs the query once):');
    const res = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT TEXT) ${scenario.sql}`,
      scenario.params(opts),
    );
    const lines = (res.rows || []).map((r) => r['QUERY PLAN']).filter(Boolean);
    for (const line of lines) console.log(line);
  } finally {
    await client.end();
  }
}

// ============================================================================
// CLI
// ============================================================================

function parseArgs() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const get = (name, fallback = null) => {
    const i = args.indexOf(name);
    if (i < 0) return fallback;
    return args[i + 1] != null ? args[i + 1] : fallback;
  };

  if (has('--help') || has('-h')) {
    console.log(`
DB Concurrency Benchmark (MCP Postgres demo)

Usage:
  node sql/setup/db-benchmark.cjs [options]

Options:
  --query <pivot|simple>         Scenario to run (default: pivot)
  --concurrency <list>           Comma list, e.g. "1,2,5,10" (default: 1,2)
  --duration <seconds>           Measured duration per level (default: 20)
  --warmup <seconds>             Warmup per level, not counted (default: 3)
  --statement-timeout-ms <ms>    Server-side statement_timeout per connection (default: 0 = disabled)
  --limit <n>                    pivot: LIMIT (default: 8); simple: LIMIT (default: 200)
  --offset <n>                   pivot: OFFSET (default: 0)
  --year <yyyy>                  simple: year filter (default: 2021)
  --explain                      Run EXPLAIN ANALYZE once for the chosen scenario, then exit
  --json                         Print machine-readable JSON (useful for plotting)

Examples:
  node sql/setup/db-benchmark.cjs --query pivot --concurrency 1,2 --duration 20
  node sql/setup/db-benchmark.cjs --query pivot --concurrency 10 --duration 30 --statement-timeout-ms 60000
  node sql/setup/db-benchmark.cjs --query pivot --concurrency 1 --explain
`);
    process.exit(0);
  }

  const query = String(get('--query', 'pivot'));
  const concRaw = get('--concurrency', '1,2');
  const durationSec = parseDurationSeconds(get('--duration', '20'), 20);
  const warmupSec = parseDurationSeconds(get('--warmup', '3'), 3);
  const statementTimeoutMsRaw = Number(get('--statement-timeout-ms', '0'));
  const statementTimeoutMs = Number.isFinite(statementTimeoutMsRaw) && statementTimeoutMsRaw > 0 ? Math.trunc(statementTimeoutMsRaw) : null;
  const json = has('--json');
  const explain = has('--explain');

  const concList = parseIntList(concRaw);
  if (!concList.length) error('No valid --concurrency values provided (example: --concurrency 1,2,5)');

  const scenario = getScenario(query);
  const defaults = scenario.defaultParams || {};

  const limit = clampNumber(Number(get('--limit', defaults.limit)), 1, 10_000) ?? defaults.limit;
  const offset = clampNumber(Number(get('--offset', defaults.offset)), 0, 10_000_000) ?? defaults.offset;
  const year = clampNumber(Number(get('--year', defaults.year)), 1900, 2100) ?? defaults.year;

  return {
    query,
    concList,
    durationSec,
    warmupSec,
    statementTimeoutMs,
    json,
    explain,
    scenario,
    opts: { limit, offset, year },
  };
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const rootDir = repoRoot();
  const args = parseArgs();

  const envPath = loadEnv(rootDir);
  const url = getDatabaseUrl();

  log(`Using config: ${envPath}`);
  log(`DATABASE_URL: ${redactDatabaseUrl(url)}`);
  log('');

  const { Client } = require('pg');
  const client = new Client({ connectionString: url, application_name: 'db-benchmark(introspect)' });

  try {
    log('Connecting...');
    await client.connect();
    log('Connected.');
    log('');

    await printDbInfo(client);

    // Basic “is the table present?” guardrail.
    const reg = await safeQueryOne(client, `SELECT to_regclass('demo.discharges') AS reg`);
    if (!reg?.reg) {
      warn('demo.discharges not found. Run: npm run setup:db');
    }

    if (args.explain) {
      log('');
      await explainOnce({ url, scenario: args.scenario, opts: args.opts });
      return;
    }

    log('');
    log(`🧪 Scenario: ${args.scenario.name}`);
    log(`- ${args.scenario.description}`);
    log(`- concurrency levels: ${args.concList.join(', ')}`);
    log(`- warmup: ${args.warmupSec}s, measure: ${args.durationSec}s`);
    if (args.statementTimeoutMs != null) log(`- statement_timeout: ${args.statementTimeoutMs}ms`);
    log('');

    const results = [];
    for (const c of args.concList) {
      log(`Running concurrency=${c}...`);
      // Keep sample size bounded so large tests don't blow memory.
      const sampleSize = Math.min(20000, Math.max(2000, c * 400));

      const r = await runLevel({
        url,
        concurrency: c,
        durationSec: args.durationSec,
        warmupSec: args.warmupSec,
        scenario: args.scenario,
        opts: args.opts,
        statementTimeoutMs: args.statementTimeoutMs,
        sampleSize,
      });
      results.push(r);

      log(
        `  ok=${r.okCount} err=${r.errCount} ` +
        `rps=${formatRps(r.rps)} ` +
        `p50=${formatMs(r.latency.p50Ms)} p95=${formatMs(r.latency.p95Ms)} p99=${formatMs(r.latency.p99Ms)} ` +
        `avg=${formatMs(r.latency.avgMs)}`
      );

      if (r.errCount > 0) {
        const top = Object.entries(r.errorsByCode).slice(0, 3).map(([k, v]) => `${k}:${v}`).join(', ');
        warn(`  errors_by_code (top): ${top || 'n/a'}`);
      }

      if (r.acquire && r.acquire.p95Ms != null && r.acquire.p95Ms > 250) {
        warn(`  connection acquire p95=${formatMs(r.acquire.p95Ms)} (pool/DB may be saturated)`);
      }
    }

    log('');
    if (args.json) {
      process.stdout.write(JSON.stringify({
        at: new Date().toISOString(),
        scenario: { name: args.scenario.name, description: args.scenario.description },
        options: { ...args.opts, durationSec: args.durationSec, warmupSec: args.warmupSec, statementTimeoutMs: args.statementTimeoutMs },
        results,
      }, null, 2) + '\n');
      return;
    }

    log('📋 Summary table:');
    printResultsTable(results);
    log('');

    const hasErrors = results.some((r) => r.errCount > 0);
    const worstP95 = Math.max(...results.map((r) => (r.latency.p95Ms == null ? 0 : r.latency.p95Ms)));
    const slow = worstP95 >= 10_000;

    log('🧭 Interpretation (rules of thumb):');
    log('- If p95 grows sharply as concurrency increases, you are saturating CPU/IO and queues form.');
    log('- If you see many errors/timeouts, you are beyond safe capacity for this workload.');
    log('- If “connection acquire p95” spikes, you are bottlenecked by max_connections / pool / server-side limits.');

    if (slow) {
      log('- This pivot query is heavy (full-table aggregate). To serve many users, consider caching/materializing results.');
    }
    if (hasErrors) {
      warn('Errors occurred during the benchmark. Consider increasing --statement-timeout-ms or lowering concurrency, then investigate server limits.');
    }

    log('');
    log('✅ Benchmark complete.');
    log('Next: try a step-up series, e.g. --concurrency 1,2,5,10,20 to see the “knee” where latency explodes.');
  } catch (e) {
    error(e && e.message ? e.message : String(e));
  } finally {
    try { await client.end(); } catch { /* ignore */ }
  }
}

main();


