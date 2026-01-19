/* eslint-disable no-console */
/**
 * scripts/deploy-all.cjs
 *
 * Deploy pg-mcp first, then auto-wire llm-app's MCP_SERVER_URL to the deployed pg-mcp URL,
 * then deploy llm-app.
 *
 * This keeps the UX simple:
 *   npm run deploy:all
 *
 * Notes:
 * - We intentionally do NOT try to be too clever (no service binding), just set MCP_SERVER_URL.
 * - If we can't detect a URL from Wrangler output, we fail with a clear message.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LLM_APP_WRANGLER = path.join(ROOT, 'workers', 'llm-app', 'wrangler.toml');
const LLM_APP_PKG = path.join(ROOT, 'workers', 'llm-app', 'package.json');
const CONFIG_TXT = path.join(ROOT, 'docs', 'config.txt');
const USER_CONFIG_JSON = path.join(ROOT, 'config', 'user-config.json');
const POSTMAN_UPDATER = path.join(ROOT, 'scripts', 'update-postman-urls.cjs');

function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}

function runAndCapture(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    // On Windows, npm needs to be run with shell: true for spawn to find it
    const isWindows = process.platform === 'win32';
    const spawnOpts = { 
      ...opts, 
      stdio: ['inherit', 'pipe', 'pipe'],
      ...(isWindows && { shell: true })
    };
    
    const child = spawn(cmd, args, spawnOpts);
    let out = '';
    let err = '';

    child.stdout.on('data', (d) => {
      const s = d.toString();
      out += s;
      process.stdout.write(s);
    });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      err += s;
      process.stderr.write(s);
    });

    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

function extractWorkersDevUrl(text) {
  const m = text.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/gi);
  if (!m || m.length === 0) return null;
  // Prefer pg-mcp if multiple URLs appear
  const pg = m.find(u => u.startsWith('https://pg-mcp.'));
  return pg || m[m.length - 1];
}

function readLlmWorkspaceName() {
  try {
    if (fs.existsSync(LLM_APP_PKG)) {
      const pkg = JSON.parse(fs.readFileSync(LLM_APP_PKG, 'utf8'));
      if (pkg?.name) return String(pkg.name);
    }
  } catch {
    // ignore
  }
  return 'llm-app';
}

function setMcpServerUrlInWranglerToml({ toml, url }) {
  if (!toml.includes('MCP_SERVER_URL')) {
    fail('workers/llm-app/wrangler.toml is missing MCP_SERVER_URL in [vars].');
  }
  return toml.replace(/MCP_SERVER_URL\s*=\s*"[^"]*"/, `MCP_SERVER_URL = "${url}"`);
}

function appendToConfigTxt(url) {
  // docs/config.txt is already gitignored in this repo.
  const line = `PG_MCP_URL: ${url}\n`;
  try {
    const existing = fs.existsSync(CONFIG_TXT) ? fs.readFileSync(CONFIG_TXT, 'utf8') : '';
    if (existing.includes(line.trim())) return;
    const header = existing.includes('Cloudflare Workers')
      ? ''
      : '\n\nCloudflare Workers:\n';
    fs.appendFileSync(CONFIG_TXT, header + line, 'utf8');
  } catch {
    // Non-fatal; don't block deploy
  }
}

function appendAppUrlToConfigTxt(url) {
  const line = `LLM_APP_URL: ${url}\n`;
  try {
    const existing = fs.existsSync(CONFIG_TXT) ? fs.readFileSync(CONFIG_TXT, 'utf8') : '';
    if (existing.includes(line.trim())) return;
    const header = existing.includes('Cloudflare Workers')
      ? ''
      : '\n\nCloudflare Workers:\n';
    fs.appendFileSync(CONFIG_TXT, header + line, 'utf8');
  } catch {
    // Non-fatal; don't block deploy
  }
}

function updateUserConfigJson({ llmAppUrl, pgMcpUrl }) {
  try {
    if (!fs.existsSync(USER_CONFIG_JSON)) {
      // Create if missing
      fs.writeFileSync(USER_CONFIG_JSON, JSON.stringify({
        pg_mcp_url: pgMcpUrl,
        llm_app_url: llmAppUrl,
        mcp_api_key: ''
      }, null, 2) + '\n', 'utf8');
      console.log(`Created ${path.relative(ROOT, USER_CONFIG_JSON)}`);
      return;
    }

    const existing = JSON.parse(fs.readFileSync(USER_CONFIG_JSON, 'utf8'));
    let changed = false;

    if (existing.pg_mcp_url !== pgMcpUrl) {
      existing.pg_mcp_url = pgMcpUrl;
      changed = true;
    }
    if (existing.llm_app_url !== llmAppUrl) {
      existing.llm_app_url = llmAppUrl;
      changed = true;
    }

    if (changed) {
      fs.writeFileSync(USER_CONFIG_JSON, JSON.stringify(existing, null, 2) + '\n', 'utf8');
      console.log(`Updated ${path.relative(ROOT, USER_CONFIG_JSON)} with new URLs`);
    }
  } catch (e) {
    console.warn(`Warning: Could not update ${USER_CONFIG_JSON}: ${e.message}`);
  }
}

async function updatePostmanEnv({ llmAppUrl, pgMcpUrl }) {
  if (!fs.existsSync(POSTMAN_UPDATER)) return;
  console.log('\n=== Updating Postman environment ===\n');
  try {
    // Simple inline update instead of spawning a subprocess
    const ENV_FILE = path.join(ROOT, 'postman', 'environment.json');
    let env = JSON.parse(fs.readFileSync(ENV_FILE, 'utf8'));
    let updated = false;

    for (const value of env.values) {
      if (value.key === 'llm_app_url' && llmAppUrl && value.value !== llmAppUrl) {
        value.value = llmAppUrl;
        updated = true;
        console.log(`Updated llm_app_url: ${llmAppUrl}`);
      }
      if (value.key === 'pg_mcp_url' && pgMcpUrl && value.value !== pgMcpUrl) {
        value.value = pgMcpUrl;
        updated = true;
        console.log(`Updated pg_mcp_url: ${pgMcpUrl}`);
      }
    }

    if (updated) {
      env._postman_exported_at = new Date().toISOString();
      fs.writeFileSync(ENV_FILE, JSON.stringify(env, null, 2) + '\n');
      console.log('Postman environment updated successfully!');
    } else {
      console.log('No URL changes detected; Postman environment not rewritten.');
    }
  } catch (e) {
    console.warn(`Warning: Postman environment update failed (deploy is still successful): ${e.message}`);
  }
}

async function main() {
  if (!fs.existsSync(LLM_APP_WRANGLER)) {
    fail(`Missing: ${LLM_APP_WRANGLER}`);
  }

  console.log('\n=== Deploying pg-mcp ===\n');
  const pg = await runAndCapture('npm', ['run', 'deploy', '--workspace=pg-mcp'], { cwd: ROOT });
  if (pg.code !== 0) process.exit(pg.code);

  const pgUrl = extractWorkersDevUrl(pg.out + '\n' + pg.err);
  if (!pgUrl) {
    fail('Could not detect pg-mcp URL from deploy output. Expected a *.workers.dev URL.');
  }
  console.log(`\nDetected pg-mcp URL: ${pgUrl}\n`);

  // Update llm-app wrangler.toml
  const before = fs.readFileSync(LLM_APP_WRANGLER, 'utf8');
  const after = setMcpServerUrlInWranglerToml({ toml: before, url: pgUrl });
  if (after !== before) {
    fs.writeFileSync(LLM_APP_WRANGLER, after, 'utf8');
    console.log(`Updated llm-app MCP_SERVER_URL in ${path.relative(ROOT, LLM_APP_WRANGLER)}`);
  } else {
    console.log('llm-app MCP_SERVER_URL already set — no update needed.');
  }

  appendToConfigTxt(pgUrl);

  const llmWorkspace = readLlmWorkspaceName();
  console.log('\n=== Deploying llm-app ===\n');
  const app = await runAndCapture('npm', ['run', 'deploy', `--workspace=${llmWorkspace}`], { cwd: ROOT });
  if ((app.code ?? 0) !== 0) process.exit(app.code ?? 1);

  const appUrl = extractWorkersDevUrl(app.out + '\n' + app.err);
  if (appUrl) {
    appendAppUrlToConfigTxt(appUrl);
    updateUserConfigJson({ llmAppUrl: appUrl, pgMcpUrl: pgUrl });
    await updatePostmanEnv({ llmAppUrl: appUrl, pgMcpUrl: pgUrl });
  } else {
    console.warn('Warning: Could not detect llm-app URL from deploy output; skipping Postman and config update.');
  }

  process.exit(0);
}

main().catch((e) => fail(e?.message || String(e)));


