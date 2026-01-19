/* eslint-disable no-console */
/**
 * sql/setup/data-import.cjs
 *
 * Simple demo data import:
 * 1. Creates demo schema and discharges table
 * 2. Loads CSV with type conversion
 * 3. Creates indexes
 *
 * Usage:
 *   npm run setup
 *   npm run setup -- --help
 *   npm run setup -- --schema-only
 *   npm run setup -- --csv /path/to/file.csv
 *   npm run setup -- --max-rows 250000
 *   npm run setup -- --sample 0.10
 *   npm run setup -- --index-mode minimal
 *   npm run setup -- --full
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// ============================================================================
// Helpers
// ============================================================================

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

// ============================================================================
// Dependency check
// ============================================================================

function ensureDependencies(rootDir) {
  const required = ['dotenv', 'pg', 'pg-copy-streams', 'prompts'];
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

// ============================================================================
// Environment
// ============================================================================

function loadEnv(rootDir) {
  const envPath = path.join(rootDir, 'sql', 'setup', '.env');
  const templatePath = path.join(rootDir, 'sql', 'setup', 'env.template');

  // Create .env from template if missing
  if (!fs.existsSync(envPath)) {
    const template = fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, 'utf8')
      : 'DATABASE_URL=\n';
    fs.writeFileSync(envPath, template, 'utf8');
    log(`Created ${envPath} from template`);
    log('Edit this file with your database connection, then re-run: npm run setup');
    process.exit(1);
  }

  require('dotenv').config({ path: envPath });
  return envPath;
}

function getConnectionConfig() {
  const url = (process.env.DATABASE_URL || '').trim();

  if (!url) {
    error('DATABASE_URL not set in sql/setup/.env');
  }

  // Parse postgres:// URL
  const match = url.match(/^postgres(?:ql)?:\/\/([^:]+):([^@]+)@([^:\/]+):?(\d+)?\/(.+?)(\?.*)?$/);
  if (!match) {
    error('DATABASE_URL format should be: postgres://user:password@host:5432/database');
  }

  const [, user, password, host, port, database] = match;
  const params = new URLSearchParams(match[6] || '');
  const sslMode = params.get('sslmode') || '';
  const needsSsl = ['require', 'verify-ca', 'verify-full'].includes(sslMode) ||
    params.get('ssl') === 'true';

  return {
    host,
    port: parseInt(port || '5432', 10),
    database,
    user,
    password,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  };
}

// ============================================================================
// CSV detection
// ============================================================================

// Used for planning/logging and sampling defaults. (SPARCS 2021 export)
const DEFAULT_ESTIMATED_TOTAL_ROWS = 2135260;

function findCsvFile(rootDir, explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    if (!fs.existsSync(resolved)) {
      error(`CSV file not found: ${resolved}`);
    }
    return resolved;
  }

  const datasetDir = path.join(rootDir, 'sql', 'dataset');
  if (!fs.existsSync(datasetDir)) {
    return null;
  }

  const csvFiles = fs.readdirSync(datasetDir).filter(f => f.toLowerCase().endsWith('.csv'));
  if (csvFiles.length === 0) {
    return null;
  }

  // Prefer SPARCS file if multiple CSVs
  const sparcs = csvFiles.find(f => f.toLowerCase().includes('sparcs'));
  return path.join(datasetDir, sparcs || csvFiles[0]);
}

// ============================================================================
// CLI parsing
// ============================================================================

function parseArgs() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
MCP Postgres Demo Data Import

Usage:
  npm run setup              Import demo data
  npm run setup -- --help    Show this help
  npm run setup -- --schema-only   Create schema without loading data
  npm run setup -- --csv <path>    Use specific CSV file
  npm run setup -- --force         Re-import even if demo.discharges already exists
  npm run setup -- --skip-if-exists  Skip without prompting if demo.discharges already exists
  npm run setup -- --max-rows <n>  Import an approximately-representative sample (same schema, fewer rows)
  npm run setup -- --sample <0..1> Import a deterministic fraction of the dataset (e.g. 0.10 for ~10%)
  npm run setup -- --index-mode <full|minimal|none>  Control index creation (default: full)
  npm run setup -- --full          Import the full dataset (may exceed Supabase Free limits)

Steps:
  1. Creates demo.discharges table
  2. Loads CSV data (~2.1M rows)
  3. Creates indexes

Requirements:
  - Configure sql/setup/.env with DATABASE_URL
  - Place SPARCS CSV in sql/dataset/
`);
    process.exit(0);
  }

  const csvIdx = args.indexOf('--csv');
  const maxRowsIdx = args.indexOf('--max-rows');
  const sampleIdx = args.indexOf('--sample');
  const indexModeIdx = args.indexOf('--index-mode');

  const indexModeRaw = indexModeIdx >= 0 ? String(args[indexModeIdx + 1] || '') : '';
  const indexMode = (indexModeRaw || 'full').toLowerCase();

  return {
    schemaOnly: args.includes('--schema-only'),
    force: args.includes('--force'),
    skipIfExists: args.includes('--skip-if-exists'),
    csvPath: csvIdx >= 0 ? args[csvIdx + 1] : null,
    maxRows: maxRowsIdx >= 0 ? Number(args[maxRowsIdx + 1]) : null,
    sample: sampleIdx >= 0 ? Number(args[sampleIdx + 1]) : null,
    indexMode,
    full: args.includes('--full'),
    indexModeExplicit: indexModeIdx >= 0,
  };
}

// ============================================================================
// Database operations
// ============================================================================

async function detectExistingDemoDischarges(client) {
  const existsRes = await client.query(`SELECT to_regclass('demo.discharges') AS reg`);
  const exists = Boolean(existsRes.rows?.[0]?.reg);
  if (!exists) return { exists: false, estimateRows: 0 };

  // Fast row estimate (may be slightly stale; good enough for "is it populated?")
  let estimateRows = 0;
  try {
    const estRes = await client.query(
      `SELECT COALESCE(reltuples::bigint, 0) AS estimate FROM pg_class WHERE oid = 'demo.discharges'::regclass`,
    );
    estimateRows = Number(estRes.rows?.[0]?.estimate || 0);
  } catch {
    // ignore; we'll fall back to "exists" only
  }

  return { exists: true, estimateRows };
}

async function tryExactRowCount(client) {
  // COUNT(*) can be expensive on huge tables; keep it best-effort.
  // For this demo dataset, it's usually fine (e.g., 250k rows) and gives a precise number.
  try {
    // Temporarily cap count time to avoid hanging on very large datasets.
    await client.query(`SET statement_timeout TO '5s'`);
    const res = await client.query(`SELECT COUNT(*)::bigint AS count FROM demo.discharges`);
    await client.query('SET statement_timeout TO 0');
    return Number(res.rows?.[0]?.count || 0);
  } catch {
    try {
      await client.query('SET statement_timeout TO 0');
    } catch {
      // ignore
    }
    return null;
  }
}

function plannedImportTargetRows(args) {
  if (args.schemaOnly) return null;
  if (args.full) return DEFAULT_ESTIMATED_TOTAL_ROWS;
  if (Number.isFinite(args.maxRows) && args.maxRows > 0) return Math.trunc(args.maxRows);
  if (Number.isFinite(args.sample) && args.sample >= 0 && args.sample <= 1) {
    return Math.trunc(args.sample * DEFAULT_ESTIMATED_TOTAL_ROWS);
  }
  return null;
}

async function shouldProceedWhenDataExists({ args, existing }) {
  if (args.force) return true;
  if (args.skipIfExists) return false;

  // If there's an existing table (likely with data), default to "skip" to avoid destructive re-import.
  const isInteractive = Boolean(process.stdout.isTTY && process.stdin.isTTY);
  if (!isInteractive) return false;

  const prompts = require('prompts');
  const actionLabel = args.schemaOnly ? 'recreate the schema (this drops demo.discharges)' : 're-import demo data (this drops demo.discharges and reloads CSV)';
  const message = existing.estimateRows > 0
    ? `demo.discharges already exists (estimated ~${existing.estimateRows.toLocaleString()} rows). Do you want to ${actionLabel}?`
    : `demo.discharges already exists. Do you want to ${actionLabel}?`;

  const resp = await prompts({
    type: 'confirm',
    name: 'proceed',
    message,
    initial: false,
  });

  return Boolean(resp.proceed);
}

async function createSchema(client, rootDir) {
  log('Creating demo schema...');

  const schemaPath = path.join(rootDir, 'sql', '01_demo_schema.sql');
  if (!fs.existsSync(schemaPath)) {
    error(`Schema file not found: ${schemaPath}`);
  }

  const sql = fs.readFileSync(schemaPath, 'utf8');
  await client.query(sql);

  log('Schema created: demo.discharges');
}

function clampNumber(n, min, max) {
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

function computeEffectiveSample({ sampleArg, maxRowsArg, totalRows }) {
  const sample = clampNumber(sampleArg, 0, 1);
  const maxRows = clampNumber(maxRowsArg, 0, Number.MAX_SAFE_INTEGER);

  if (maxRows && totalRows && totalRows > 0) {
    const derived = maxRows / totalRows;
    return clampNumber(sample == null ? derived : Math.min(sample, derived), 0, 1);
  }

  return sample == null ? 1 : sample;
}

async function loadCsv(client, csvPath, options = {}) {
  const { from: copyFrom } = require('pg-copy-streams');
  const { pipeline } = require('stream/promises');
  const { Transform } = require('stream');
  const crypto = require('crypto');

  log(`Loading CSV: ${csvPath}`);

  const stat = fs.statSync(csvPath);
  const totalBytes = stat.size;
  let loaded = 0;
  let lastLog = Date.now();

  // Column mapping (CSV order)
  const columns = [
    'hospital_service_area',
    'hospital_county',
    'operating_certificate_number',
    'permanent_facility_id',
    'facility_name',
    'age_group',
    'zip_code_3_digits',
    'gender',
    'race',
    'ethnicity',
    'length_of_stay_days',
    'type_of_admission',
    'patient_disposition',
    'discharge_year',
    'ccsr_diagnosis_code',
    'ccsr_diagnosis_description',
    'ccsr_procedure_code',
    'ccsr_procedure_description',
    'apr_drg_code',
    'apr_drg_description',
    'apr_mdc_code',
    'apr_mdc_description',
    'apr_severity_of_illness_code',
    'apr_severity_of_illness_description',
    'apr_risk_of_mortality',
    'apr_medical_surgical_description',
    'payment_typology_1',
    'payment_typology_2',
    'payment_typology_3',
    'birth_weight_g',
    'emergency_department_indicator',
    'total_charges',
    'total_costs',
  ];

  // We need to transform the CSV on-the-fly to handle:
  // - Currency strings ($1,234.56 → 1234.56)
  // - Empty strings → NULL
  // This is done via a staging table approach

  // First, create a temporary text table for raw import
  await client.query(`
    CREATE TEMP TABLE raw_import (
      hospital_service_area text,
      hospital_county text,
      operating_certificate_number text,
      permanent_facility_id text,
      facility_name text,
      age_group text,
      zip_code_3_digits text,
      gender text,
      race text,
      ethnicity text,
      length_of_stay text,
      type_of_admission text,
      patient_disposition text,
      discharge_year text,
      ccsr_diagnosis_code text,
      ccsr_diagnosis_description text,
      ccsr_procedure_code text,
      ccsr_procedure_description text,
      apr_drg_code text,
      apr_drg_description text,
      apr_mdc_code text,
      apr_mdc_description text,
      apr_severity_of_illness_code text,
      apr_severity_of_illness_description text,
      apr_risk_of_mortality text,
      apr_medical_surgical_description text,
      payment_typology_1 text,
      payment_typology_2 text,
      payment_typology_3 text,
      birth_weight text,
      emergency_department_indicator text,
      total_charges text,
      total_costs text
    )
  `);

  // Copy CSV into temp table
  const copySql = `COPY raw_import FROM STDIN WITH (FORMAT csv, HEADER true, QUOTE '"')`;
  const copyStream = client.query(copyFrom(copySql));
  const fileStream = fs.createReadStream(csvPath, { highWaterMark: 1024 * 1024 });

  // If sampling/capping is requested, filter rows BEFORE they hit Postgres.
  // This is important for size-capped databases (e.g., Supabase Free) so we don't temporarily load 2.1M rows.
  //
  // Implementation note:
  // - We treat the file as "one CSV row per line". This is true for the SPARCS export.
  // - If you use a different CSV that embeds newlines inside quoted fields, this simple sampler may misbehave.
  const sampleArg = clampNumber(options.sample, 0, 1);
  const maxRowsArg = clampNumber(options.maxRows, 0, Number.MAX_SAFE_INTEGER);
  const preSample = sampleArg != null
    ? sampleArg
    : (maxRowsArg ? clampNumber(maxRowsArg / DEFAULT_ESTIMATED_TOTAL_ROWS, 0, 1) : 1);

  const sampleThreshold = Math.floor(preSample * 4294967296); // 2^32
  let headerPassed = false;
  let keptRows = 0;

  const sampler = new Transform({
    transform(chunk, _enc, cb) {
      try {
        const s = chunk.toString('utf8');
        this._buf = (this._buf || '') + s;
        const lines = this._buf.split('\n');
        this._buf = lines.pop() || '';

        for (let line of lines) {
          // Handle Windows newlines
          if (line.endsWith('\r')) line = line.slice(0, -1);

          if (!headerPassed) {
            headerPassed = true;
            this.push(line + '\n');
            continue;
          }

          if (maxRowsArg && keptRows >= maxRowsArg) {
            continue;
          }

          if (preSample >= 1) {
            keptRows += 1;
            this.push(line + '\n');
            continue;
          }

          // Deterministic-ish selection: hash the raw CSV line
          const digest = crypto.createHash('sha1').update(line).digest();
          const h = digest.readUInt32BE(0); // 0..2^32-1
          if (h < sampleThreshold) {
            keptRows += 1;
            this.push(line + '\n');
          }
        }

        cb();
      } catch (e) {
        cb(e);
      }
    },
    final(cb) {
      try {
        const buf = String(this._buf || '');
        if (buf.length > 0) {
          let line = buf;
          if (line.endsWith('\r')) line = line.slice(0, -1);

          if (!headerPassed) {
            headerPassed = true;
            this.push(line + '\n');
          } else if (!maxRowsArg || keptRows < maxRowsArg) {
            if (preSample >= 1) {
              keptRows += 1;
              this.push(line + '\n');
            } else {
              const digest = crypto.createHash('sha1').update(line).digest();
              const h = digest.readUInt32BE(0);
              if (h < sampleThreshold) {
                keptRows += 1;
                this.push(line + '\n');
              }
            }
          }
        }
        cb();
      } catch (e) {
        cb(e);
      }
    },
  });

  fileStream.on('data', (chunk) => {
    loaded += chunk.length;
    const now = Date.now();
    if (now - lastLog > 3000) {
      const pct = ((loaded / totalBytes) * 100).toFixed(1);
      const mb = (loaded / 1024 / 1024).toFixed(0);
      log(`  Progress: ${pct}% (${mb} MB)`);
      lastLog = now;
    }
  });

  if (preSample < 1 || maxRowsArg) {
    const pct = (preSample * 100).toFixed(2).replace(/\.?0+$/, '');
    log(`  ↳ Pre-sampling CSV stream: target ~${pct}% of rows${maxRowsArg ? ` (cap: ${Math.trunc(maxRowsArg).toLocaleString()} rows)` : ''}`);
    await pipeline(fileStream, sampler, copyStream);
  } else {
    await pipeline(fileStream, copyStream);
  }
  log('  CSV loaded into temp table');

  // Check how many rows were loaded into temp table
  const tempCountResult = await client.query('SELECT COUNT(*) as count FROM raw_import');
  const tempRowCount = parseInt(tempCountResult.rows[0].count, 10);
  log(`  ✓ CSV rows in temp table: ${tempRowCount.toLocaleString()}`);

  // Now insert into demo.discharges with type conversion
  log('  Converting types and inserting into demo.discharges...');

  const wantsLimit = Number.isFinite(options.maxRows) && options.maxRows > 0 && options.maxRows < tempRowCount;
  const limitSql = wantsLimit ? 'LIMIT $1::int' : '';

  // When capping rows, use a deterministic order so results are stable.
  // We sort only the (already smaller) temp table, not the full 2.1M-row CSV.
  const samplingKeyExpr = `
    COALESCE(operating_certificate_number,'') || '|' ||
    COALESCE(permanent_facility_id,'') || '|' ||
    COALESCE(facility_name,'') || '|' ||
    COALESCE(ccsr_diagnosis_code,'') || '|' ||
    COALESCE(apr_drg_code,'') || '|' ||
    COALESCE(type_of_admission,'') || '|' ||
    COALESCE(gender,'') || '|' ||
    COALESCE(race,'') || '|' ||
    COALESCE(ethnicity,'') || '|' ||
    COALESCE(zip_code_3_digits,'') || '|' ||
    COALESCE(total_charges,'') || '|' ||
    COALESCE(total_costs,'')
  `;

  const orderBySql = wantsLimit ? `ORDER BY abs(hashtext(${samplingKeyExpr}))` : '';
  const params = wantsLimit ? [Math.trunc(options.maxRows)] : [];

  await client.query(`
    INSERT INTO demo.discharges (
      hospital_service_area,
      hospital_county,
      operating_certificate_number,
      permanent_facility_id,
      facility_name,
      age_group,
      zip_code_3_digits,
      gender,
      race,
      ethnicity,
      length_of_stay_days,
      type_of_admission,
      patient_disposition,
      discharge_year,
      ccsr_diagnosis_code,
      ccsr_diagnosis_description,
      ccsr_procedure_code,
      ccsr_procedure_description,
      apr_drg_code,
      apr_drg_description,
      apr_mdc_code,
      apr_mdc_description,
      apr_severity_of_illness_code,
      apr_severity_of_illness_description,
      apr_risk_of_mortality,
      apr_medical_surgical_description,
      payment_typology_1,
      payment_typology_2,
      payment_typology_3,
      birth_weight_g,
      emergency_department_indicator,
      total_charges,
      total_costs
    )
    SELECT
      NULLIF(TRIM(hospital_service_area), ''),
      NULLIF(TRIM(hospital_county), ''),
      NULLIF(TRIM(operating_certificate_number), ''),
      NULLIF(TRIM(permanent_facility_id), ''),
      NULLIF(TRIM(facility_name), ''),
      NULLIF(TRIM(age_group), ''),
      NULLIF(TRIM(zip_code_3_digits), ''),
      NULLIF(TRIM(gender), ''),
      NULLIF(TRIM(race), ''),
      NULLIF(TRIM(ethnicity), ''),
      NULLIF(REGEXP_REPLACE(length_of_stay, '[^0-9]', '', 'g'), '')::int,
      NULLIF(TRIM(type_of_admission), ''),
      NULLIF(TRIM(patient_disposition), ''),
      NULLIF(REGEXP_REPLACE(discharge_year, '[^0-9]', '', 'g'), '')::int,
      NULLIF(TRIM(ccsr_diagnosis_code), ''),
      NULLIF(TRIM(ccsr_diagnosis_description), ''),
      NULLIF(TRIM(ccsr_procedure_code), ''),
      NULLIF(TRIM(ccsr_procedure_description), ''),
      NULLIF(TRIM(apr_drg_code), ''),
      NULLIF(TRIM(apr_drg_description), ''),
      NULLIF(TRIM(apr_mdc_code), ''),
      NULLIF(TRIM(apr_mdc_description), ''),
      NULLIF(REGEXP_REPLACE(apr_severity_of_illness_code, '[^0-9]', '', 'g'), '')::int,
      NULLIF(TRIM(apr_severity_of_illness_description), ''),
      NULLIF(TRIM(apr_risk_of_mortality), ''),
      NULLIF(TRIM(apr_medical_surgical_description), ''),
      NULLIF(TRIM(payment_typology_1), ''),
      NULLIF(TRIM(payment_typology_2), ''),
      NULLIF(TRIM(payment_typology_3), ''),
      NULLIF(REGEXP_REPLACE(birth_weight, '[^0-9]', '', 'g'), '')::int,
      NULLIF(TRIM(emergency_department_indicator), ''),
      NULLIF(REGEXP_REPLACE(total_charges, '[$,\\s]', '', 'g'), '')::numeric(16,2),
      NULLIF(REGEXP_REPLACE(total_costs, '[$,\\s]', '', 'g'), '')::numeric(16,2)
    FROM raw_import
    ${orderBySql}
    ${limitSql}
  `, params);

  // Check how many rows were actually inserted
  const insertedResult = await client.query('SELECT COUNT(*) as count FROM demo.discharges');
  const insertedCount = parseInt(insertedResult.rows[0].count, 10);
  log(`  ✓ Rows converted & inserted: ${insertedCount.toLocaleString()}`);

  // Clean up temp table
  await client.query('DROP TABLE raw_import');

  log('  Data loaded successfully');
}

async function createIndexes(client, rootDir, indexMode = 'full') {
  const mode = String(indexMode || 'full').toLowerCase();
  if (mode === 'none') {
    log('Skipping index creation (--index-mode none)');
    return;
  }

  log('Creating indexes (this may take a minute)...');

  if (mode === 'minimal') {
    await client.query(`
      BEGIN;
      CREATE INDEX IF NOT EXISTS idx_discharges_year ON demo.discharges (discharge_year);
      CREATE INDEX IF NOT EXISTS idx_discharges_diagnosis ON demo.discharges (ccsr_diagnosis_code);
      CREATE INDEX IF NOT EXISTS idx_discharges_facility ON demo.discharges (facility_name);
      ANALYZE demo.discharges;
      COMMIT;
    `);
  } else {
    const indexPath = path.join(rootDir, 'sql', '02_demo_indexes.sql');
    if (!fs.existsSync(indexPath)) {
      error(`Index file not found: ${indexPath}`);
    }

    const sql = fs.readFileSync(indexPath, 'utf8');
    await client.query(sql);
  }

  // Count how many indexes were created
  const indexResult = await client.query(`
    SELECT COUNT(*) as count 
    FROM pg_indexes 
    WHERE schemaname = 'demo'
  `);
  const indexCount = parseInt(indexResult.rows[0].count, 10);
  log(`✓ Indexes created: ${indexCount}`);
}

async function createRollups(client, rootDir) {
  const rollupPath = path.join(rootDir, 'sql', '03_demo_rollups.sql');
  if (!fs.existsSync(rollupPath)) {
    log('Rollup SQL not found (skipping): sql/03_demo_rollups.sql');
    return;
  }

  log('Creating rollup materialized views (this may take ~10-30s on full dataset)...');
  const sql = fs.readFileSync(rollupPath, 'utf8');
  await client.query(sql);

  // Count rollup objects for a quick sanity check
  const res = await client.query(`
    SELECT COUNT(*)::int AS count
    FROM information_schema.tables
    WHERE table_schema = 'demo'
      AND table_name LIKE 'mv_%'
  `);
  log(`✓ Rollups ready (demo.mv_* count: ${Number(res.rows?.[0]?.count || 0)})`);
}

async function getRowCount(client) {
  const result = await client.query('SELECT COUNT(*) as count FROM demo.discharges');
  return parseInt(result.rows[0].count, 10);
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const rootDir = repoRoot();
  const args = parseArgs();

  if (args.sample != null && (!Number.isFinite(args.sample) || args.sample < 0 || args.sample > 1)) {
    error('--sample must be a number between 0 and 1 (example: --sample 0.10)');
  }
  if (args.maxRows != null && (!Number.isFinite(args.maxRows) || args.maxRows <= 0)) {
    error('--max-rows must be a positive number (example: --max-rows 250000)');
  }
  if (!['full', 'minimal', 'none'].includes(args.indexMode)) {
    error('--index-mode must be one of: full, minimal, none');
  }
  if (args.full && (args.sample != null || args.maxRows != null)) {
    error('Do not combine --full with --sample/--max-rows. Choose one mode.');
  }

  // 1. Ensure dependencies
  ensureDependencies(rootDir);

  // 2. Load environment
  const envPath = loadEnv(rootDir);
  log(`Using config: ${envPath}`);

  // Upfront warning about duration
  log('');
  log('⏱️  Import duration: 5-15 minutes (depending on database location and network speed)');
  log('   The script will show detailed progress and statistics. Please be patient!');
  log('');

  // 3. Get connection config
  const config = getConnectionConfig();
  log(`Database: ${config.host}:${config.port}/${config.database}`);

  // 4. Find CSV (unless schema-only)
  const csvPath = args.schemaOnly ? null : findCsvFile(rootDir, args.csvPath);
  if (!args.schemaOnly && !csvPath) {
    log('No CSV file found in sql/dataset/');
    log('Download from: https://health.data.ny.gov/Health/Hospital-Inpatient-Discharges-SPARCS-De-Identified/tg3i-cinn');
    log('Or run with --schema-only to just create the table');
    process.exit(1);
  }

  // Safe defaults: if the CSV is large and the user didn't explicitly choose a mode,
  // default to a size-friendly sample so new users (especially Supabase Free) don't
  // accidentally exceed quotas on first run.
  let csvBytes = 0;
  if (csvPath) {
    try {
      csvBytes = fs.statSync(csvPath).size;
    } catch {
      // ignore
    }
  }
  const LARGE_CSV_BYTES = 200 * 1024 * 1024; // 200MB
  const isLargeCsv = Boolean(csvPath && csvBytes > LARGE_CSV_BYTES);

  const userChoseSampling = args.sample != null || args.maxRows != null;
  if (csvPath && isLargeCsv && !args.full && !userChoseSampling) {
    args.maxRows = 250000;
    if (!args.indexModeExplicit) args.indexMode = 'minimal';
  }

  // 5. Connect
  const { Client } = require('pg');
  const client = new Client(config);

  try {
    log('Connecting to database...');
    await client.connect();

    const version = await client.query('SHOW server_version');
    log(`Connected (PostgreSQL ${version.rows[0].server_version})`);

    // Increase timeout for large imports
    await client.query('SET statement_timeout TO 0');

    // Transparent plan banner
    if (csvPath) {
      const mb = csvBytes ? (csvBytes / 1024 / 1024).toFixed(0) : '?';
      log('');
      log('🧾 Import plan:');
      log(`   - CSV: ${csvPath} (${mb} MB)`);

      if (args.full) {
        log('   - Mode: FULL import (all rows)');
        log('   - Indexes: full');
        log('   ⚠️  Warning: FULL import may exceed Supabase Free (0.5GB) database quota.');
      } else if (args.sample != null) {
        log(`   - Mode: SAMPLE import (~${(args.sample * 100).toFixed(2).replace(/\.?0+$/, '')}% of rows, deterministic)`);
        log(`   - Indexes: ${args.indexMode}`);
      } else if (args.maxRows != null) {
        log(`   - Mode: CAPPED import (up to ${Math.trunc(args.maxRows).toLocaleString()} rows, deterministic)`);
        log(`   - Indexes: ${args.indexMode}`);
      } else {
        // Shouldn't happen, but keep it explicit.
        log('   - Mode: FULL import (default)');
        log(`   - Indexes: ${args.indexMode}`);
      }

      if (isLargeCsv && !args.full && !userChoseSampling) {
        log('   ✅ Safe default applied for large CSV to avoid quota overruns on first run.');
      }
      log('');
    }

    // If demo data already exists, skip by default (or ask interactively).
    const existing = await detectExistingDemoDischarges(client);
    if (existing.exists) {
      const exact = await tryExactRowCount(client);
      const planned = plannedImportTargetRows(args);
      const detectedRows = Number.isFinite(exact) ? exact : existing.estimateRows;
      const hasPlanned = Number.isFinite(planned) && planned > 0;
      const hasDetected = Number.isFinite(detectedRows) && detectedRows >= 0;

      const proceed = await shouldProceedWhenDataExists({ args, existing });
      if (!proceed) {
        log('');
        if (Number.isFinite(exact)) {
          log(`✅ Detected existing demo schema/data — skipping import. (demo.discharges rows: ${exact.toLocaleString()})`);
        } else if (existing.estimateRows > 0) {
          log(`✅ Detected existing demo schema/data — skipping import. (estimated rows: ~${existing.estimateRows.toLocaleString()})`);
        } else {
          log('✅ Detected existing demo schema/data — skipping import.');
        }

        if (hasDetected && hasPlanned) {
          const diff = detectedRows - planned;
          const sign = diff === 0 ? '' : (diff > 0 ? '+' : '');
          log(`   - Existing vs planned import: ${detectedRows.toLocaleString()} vs ${planned.toLocaleString()} rows (diff: ${sign}${diff.toLocaleString()})`);
        } else if (hasPlanned) {
          log(`   - Planned import size (current args): ~${planned.toLocaleString()} rows`);
        }
        log('');
        log('If you want to apply rollups WITHOUT re-importing, run: npm run setup:db:rollups');
        log('');
        return;
      }
      log('Proceeding with re-import (existing demo.discharges will be dropped).');
    }

    // 6. Create schema
    await createSchema(client, rootDir);

    // 7. Load data (unless schema-only)
    if (csvPath) {
      await loadCsv(client, csvPath, { sample: args.sample, maxRows: args.maxRows });
      await createIndexes(client, rootDir, args.indexMode);
      if (String(args.indexMode || 'full').toLowerCase() !== 'none') {
        await createRollups(client, rootDir);
      } else {
        log('Skipping rollups because --index-mode none was selected');
      }

      const count = await getRowCount(client);
      log('');
      log('📊 Import Summary:');
      log(`   ✓ Total rows in demo.discharges: ${count.toLocaleString()}`);
      log('');
      log('✅ Database setup complete!');
      log('');
      log('📚 Next steps: See docs/getting-started.md for instructions to:');
      log('   1. Create a Cloudflare Hyperdrive connection to your database');
      log('   2. Configure the MCP worker settings');
      log('   3. Deploy to Cloudflare Workers');
      log('');
      log('Happy analyzing! 🚀');
    } else {
      log('Schema created (no data loaded - use --csv to load data)');
    }

  } catch (err) {
    error(err.message);
  } finally {
    await client.end();
  }
}

main();
