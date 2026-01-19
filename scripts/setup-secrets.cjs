/* eslint-disable no-console */
/**
 * scripts/setup-secrets.cjs
 *
 * Optional helper to set up Cloudflare secrets for a smooth first deploy.
 *
 * - pg-mcp: MCP_API_KEY (full access)
 * - llm-app: MCP_API_KEY (used to call pg-mcp)
 * - llm-app: OPENAI_API_KEY (NOT generated here; you must set it yourself)
 *
 * Source of truth is Cloudflare (`wrangler secret list`).
 * We also write the generated value to `docs/config.txt` (gitignored in this repo)
 * so the user can keep it somewhere safe.
 *
 * Usage:
 *   npm run setup:secrets
 *   npm run setup:secrets -- --force   (rotate)
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const NODE = process.execPath;
const WRANGLER_JS = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const CONFIG_TXT = path.join(ROOT, 'docs', 'config.txt');
const USER_CONFIG_DIR = path.join(ROOT, 'config');
const USER_CONFIG_JSON = path.join(USER_CONFIG_DIR, 'user-config.json');
const POSTMAN_ENV_JSON = path.join(ROOT, 'postman', 'environment.json');

const PG_CONFIG = path.join(ROOT, 'workers', 'pg-mcp', 'wrangler.toml');
const APP_CONFIG = path.join(ROOT, 'workers', 'llm-app', 'wrangler.toml');
const APP_PKG = path.join(ROOT, 'workers', 'llm-app', 'package.json');
const APP_WORKSPACE_FALLBACK = 'llm-app';

function runWranglerCapture(args, opts = {}) {
  // IMPORTANT: do not rely on PATH/.bin shims here (they may be non-executable on some filesystems).
  // Always run the repo-pinned Wrangler via Node.
  const res = spawnSync(NODE, [WRANGLER_JS, ...args], { encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  return res;
}

function runWranglerWithStdin(args, stdin, opts = {}) {
  const res = spawnSync(NODE, [WRANGLER_JS, ...args], { input: stdin, stdio: ['pipe', 'inherit', 'inherit'], ...opts });
  if (res.error) throw res.error;
  return res;
}

/**
 * Parse TOML file (simple key-value parser for our specific needs)
 */
function parseToml(content) {
  const result = {};
  const lines = content.split('\n');
  let currentSection = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('[')) {
      currentSection = trimmed.slice(1, -1);
      if (!result[currentSection]) result[currentSection] = {};
      continue;
    }

    if (trimmed.includes('=')) {
      const [key, ...valueParts] = trimmed.split('=');
      const value = valueParts.join('=').trim().replace(/^["']|["']$/g, '');
      if (currentSection) {
        result[currentSection][key.trim()] = value;
      }
    }
  }

  return result;
}

/**
 * Update TOML variable value (simple regex replacement)
 */
function updateTomlVar(content, varName, varValue) {
  // Match VARNAME = "value" or VARNAME = 'value'
  const regex = new RegExp(`(${varName}\\s*=\\s*)["']?[^"'\\n]*["']?`, 'i');
  return content.replace(regex, `$1"${varValue}"`);
}

function parseArgs() {
  const args = process.argv.slice(2);
  return {
    force: args.includes('--force'),
  };
}

function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}

function runJson(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}):\n${res.stderr || res.stdout}`);
  }
  const txt = (res.stdout || '').trim();
  return txt ? JSON.parse(txt) : null;
}

function runText(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}):\n${res.stderr || res.stdout}`);
  }
  return (res.stdout || '').trim();
}

function runWithStdin(cmd, args, stdin, opts = {}) {
  const res = spawnSync(cmd, args, { input: stdin, stdio: ['pipe', 'inherit', 'inherit'], ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status})`);
  }
}

function isLoggedIn() {
  const res = runWranglerCapture(['whoami'], {
    cwd: ROOT,
    stdio: 'pipe',
    encoding: 'utf8',
  });
  return res.status === 0;
}

function getLlmAppWorkspaceName() {
  try {
    if (fs.existsSync(APP_PKG)) {
      const pkg = JSON.parse(fs.readFileSync(APP_PKG, 'utf8'));
      if (pkg?.name) return String(pkg.name);
    }
  } catch {
    // ignore
  }
  return APP_WORKSPACE_FALLBACK;
}

function listSecrets(workspace, configPath) {
  // Wrangler output format has changed over time. Prefer explicit JSON output,
  // with fallbacks for older/newer flags.
  const baseArgs = ['secret', 'list', '--config', configPath];

  const attempts = [
    [...baseArgs, '--format', 'json'],
    [...baseArgs, '--json'],
  ];

  for (const args of attempts) {
    try {
      const res = runWranglerCapture(args, { cwd: ROOT, stdio: 'pipe' });
      if (res.status !== 0) throw new Error(res.stderr || res.stdout);
      const txt = (res.stdout || '').trim();
      const parsed = txt ? JSON.parse(txt) : null;
      return parsed || [];
    } catch {
      // try next
    }
  }

  // Final fallback: parse text output (best-effort).
  const res = runWranglerCapture(baseArgs, { cwd: ROOT, stdio: 'pipe' });
  if (res.status !== 0) return [];
  const txt = (res.stdout || '').trim();
  if (!txt) return [];
  return txt
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function secretExists(list, name) {
  if (!Array.isArray(list)) return false;
  for (const item of list) {
    if (typeof item === 'string' && item === name) return true;
    if (item && typeof item === 'object') {
      // wrangler commonly returns: [{ name: "MCP_API_KEY", ... }]
      if (item.name === name) return true;
    }
  }
  return false;
}

function generateApiKey() {
  // 32 bytes -> base64url, good entropy, copy/paste friendly
  return crypto.randomBytes(32).toString('base64url');
}

function writeConfigTxt(key, value) {
  // docs/config.txt is gitignored in this repo (.gitignore has docs/config.txt)
  const line = `${key}: ${value}\n`;
  const header = '\n\nCloudflare Secrets (DO NOT COMMIT):\n';
  const existing = fs.existsSync(CONFIG_TXT) ? fs.readFileSync(CONFIG_TXT, 'utf8') : '';
  const hasHeader = existing.includes('Cloudflare Secrets');
  const next = existing + (hasHeader ? '' : header) + line;
  fs.writeFileSync(CONFIG_TXT, next, 'utf8');
}

function readDocsConfigValue(key) {
  if (!fs.existsSync(CONFIG_TXT)) return null;
  const txt = fs.readFileSync(CONFIG_TXT, 'utf8');
  const lines = txt.split('\n');
  const matches = [];
  for (const line of lines) {
    const m = line.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`));
    if (m) matches.push(m[1]);
  }
  return matches.length ? matches[matches.length - 1] : null;
}

function readStoredApiKey() {
  // Best-effort: we cannot read secrets back from Cloudflare.
  // If secrets already exist, we use the last locally-stored value (docs/config.txt).
  return readDocsConfigValue('MCP_API_KEY');
}

function readDefaultUrls() {
  const pg = readDocsConfigValue('PG_MCP_URL');
  const app = readDocsConfigValue('LLM_APP_URL');
  return {
    pg_mcp_url: pg || null,
    llm_app_url: app || null,
  };
}

function updatePostmanEnvironment(apiKey, urls = {}) {
  if (!apiKey) return;
  if (!fs.existsSync(POSTMAN_ENV_JSON)) return;

  const before = fs.readFileSync(POSTMAN_ENV_JSON, 'utf8');
  const env = JSON.parse(before);
  if (!Array.isArray(env.values)) env.values = [];

  let changed = false;
  const setVar = (key, value, type = 'default') => {
    const idx = env.values.findIndex(v => v && v.key === key);
    const entry = { key, value, type, enabled: true };
    if (idx >= 0) {
      const prev = env.values[idx] || {};
      if (prev.value !== value || prev.type !== type || prev.enabled !== true) changed = true;
      env.values[idx] = { ...prev, ...entry };
    } else {
      changed = true;
      env.values.push(entry);
    }
  };

  setVar('mcp_api_key', apiKey, 'secret');
  if (urls.pg_mcp_url) setVar('pg_mcp_url', urls.pg_mcp_url, 'default');
  if (urls.llm_app_url) setVar('llm_app_url', urls.llm_app_url, 'default');

  if (!changed) return;
  fs.writeFileSync(POSTMAN_ENV_JSON, JSON.stringify(env, null, 2) + '\n', 'utf8');
}

function writeUserConfig(apiKey, urls = {}) {
  if (!apiKey) return;
  if (!fs.existsSync(USER_CONFIG_DIR)) fs.mkdirSync(USER_CONFIG_DIR, { recursive: true });

  const payload = {
    pg_mcp_url: urls.pg_mcp_url || null,
    llm_app_url: urls.llm_app_url || null,
    mcp_api_key: apiKey,
  };

  const next = JSON.stringify(payload, null, 2) + '\n';
  const prev = fs.existsSync(USER_CONFIG_JSON) ? fs.readFileSync(USER_CONFIG_JSON, 'utf8') : null;
  if (prev === next) return;
  fs.writeFileSync(USER_CONFIG_JSON, next, 'utf8');
}

function main() {
  const args = parseArgs();

  if (!fs.existsSync(PG_CONFIG) || !fs.existsSync(APP_CONFIG)) {
    fail('Missing wrangler.toml for one of the workers.');
  }

  // Check if setup is required (by reading wrangler.toml)
  const pgContent = fs.readFileSync(PG_CONFIG, 'utf8');
  const pgToml = parseToml(pgContent);
  const setupRequired = args.force || 
    (pgToml.vars?.SETUP_SECRETS_REQUIRED === 'true') ||
    !pgToml.vars?.SETUP_SECRETS_REQUIRED; // Default to true if not set

  if (!setupRequired) {
    console.log('✅ Secrets already configured (SETUP_SECRETS_REQUIRED = false).');
    const apiKey = readStoredApiKey();
    const urls = readDefaultUrls();
    updatePostmanEnvironment(apiKey, urls);
    writeUserConfig(apiKey, urls);
    return;
  }

  if (!isLoggedIn()) {
    console.log('⚠️  Not logged into Cloudflare (wrangler whoami failed).');
    console.log('To complete secret setup, run: node ./node_modules/wrangler/bin/wrangler.js login');
    console.log('Then run: npm run setup:secrets');
    return;
  }

  const pgSecrets = listSecrets('pg-mcp', PG_CONFIG);
  const llmWorkspace = getLlmAppWorkspaceName();
  const appSecrets = listSecrets(llmWorkspace, APP_CONFIG);

  const pgHas = secretExists(pgSecrets, 'MCP_API_KEY');
  const appHas = secretExists(appSecrets, 'MCP_API_KEY');
  const appHasOpenAI = secretExists(appSecrets, 'OPENAI_API_KEY');

  const urls = readDefaultUrls();

  if (!args.force && pgHas && appHas) {
    console.log('ℹ️  Secrets already exist on Cloudflare. Skipping upload.');
    const apiKey = readStoredApiKey();
    updatePostmanEnvironment(apiKey, urls);
    writeUserConfig(apiKey, urls);

    if (!appHasOpenAI) {
      console.log('');
      console.log('⚠️  Missing llm-app OPENAI_API_KEY secret (required for chat).');
      console.log(`Set it with: node ./node_modules/wrangler/bin/wrangler.js secret put OPENAI_API_KEY --config ${APP_CONFIG}`);
    }
  } else {
    const apiKey = generateApiKey();
    console.log('📝 Generating MCP_API_KEY and uploading to Cloudflare as Worker secrets...');

    // pg-mcp
    {
      const res = runWranglerWithStdin(['secret', 'put', 'MCP_API_KEY', '--config', PG_CONFIG], apiKey + '\n', { cwd: ROOT });
      if (res.status !== 0) throw new Error('Failed to set pg-mcp MCP_API_KEY secret');
    }

    // llm-app
    {
      const res = runWranglerWithStdin(['secret', 'put', 'MCP_API_KEY', '--config', APP_CONFIG], apiKey + '\n', { cwd: ROOT });
      if (res.status !== 0) throw new Error(`Failed to set ${llmWorkspace} MCP_API_KEY secret`);
    }

    writeConfigTxt('MCP_API_KEY', apiKey);
    console.log('✅ New secrets generated and uploaded to Cloudflare.');

    updatePostmanEnvironment(apiKey, urls);
    writeUserConfig(apiKey, urls);

    if (!appHasOpenAI) {
      console.log('');
      console.log('⚠️  llm-app OPENAI_API_KEY is not set yet (required for chat).');
      console.log(`Set it with: node ./node_modules/wrangler/bin/wrangler.js secret put OPENAI_API_KEY --config ${APP_CONFIG}`);
    }
  }

  // Update wrangler.toml to mark setup as complete
  const updatedPgContent = updateTomlVar(pgContent, 'SETUP_SECRETS_REQUIRED', 'false');
  fs.writeFileSync(PG_CONFIG, updatedPgContent, 'utf8');

  console.log('✅ Setup complete! SETUP_SECRETS_REQUIRED set to false in pg-mcp/wrangler.toml');
}

main();


