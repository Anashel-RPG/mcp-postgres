/* eslint-disable no-console */
/**
 * scripts/doctor.cjs
 *
 * Environment diagnosis for first-time setup.
 *
 * Goals:
 * - Detect OS/arch
 * - Verify minimum requirements (especially Node version for wrangler)
 * - Identify what's missing and whether we can install it automatically
 * - Explain what `npm run setup` WILL do vs WILL NOT do
 *
 * Usage:
 *   npm run doctor
 *   npm run doctor -- --json
 *   npm run doctor -- --install         (best-effort install of supported missing tools)
 *   npm run setup                       (setup runs doctor first; pass -- --skip-doctor to bypass)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Wrangler 4.54.0 (repo pinned) declares: engines.node >= 20.0.0
// If node_modules exists we will read the actual value as source of truth.
const FALLBACK_MIN_NODE_MAJOR = 20;

function parseArgs() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  return {
    json: has('--json'),
    install: has('--install'),
    silent: has('--silent'),
    // internal modes (currently informational only)
    mode: (args.find((a) => a.startsWith('--mode=')) || '').split('=')[1] || null,
  };
}

function platformLabel() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'mac';
  return 'linux';
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    error: res.error || null,
  };
}

function which(cmd) {
  if (process.platform === 'win32') {
    const r = runCapture('where', [cmd]);
    if (!r.ok) return null;
    const first = (r.stdout || '').split(/\r?\n/).find(Boolean);
    return first || null;
  }
  // POSIX: use sh for portability
  const r = runCapture('sh', ['-lc', `command -v ${cmd}`]);
  return r.ok && r.stdout ? r.stdout.split('\n')[0].trim() : null;
}

function readMinNodeMajorFromWranglerIfAvailable() {
  try {
    const p = path.join(ROOT, 'node_modules', 'wrangler', 'package.json');
    if (!fs.existsSync(p)) return null;
    const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
    const spec = pkg?.engines?.node;
    if (!spec || typeof spec !== 'string') return null;
    // Typical: ">=20.0.0"
    const m = spec.match(/>=\s*(\d+)\./);
    if (!m) return null;
    return Number(m[1]);
  } catch {
    return null;
  }
}

function nodeMajor() {
  const m = String(process.versions.node || '').match(/^(\d+)\./);
  return m ? Number(m[1]) : null;
}

function existsAny(globLikeDir, predicate) {
  if (!fs.existsSync(globLikeDir)) return false;
  const items = fs.readdirSync(globLikeDir);
  return items.some(predicate);
}

function hasCsvDataset() {
  const dir = path.join(ROOT, 'sql', 'dataset');
  return existsAny(dir, (f) => String(f).toLowerCase().endsWith('.csv'));
}

function hasSqlEnv() {
  return fs.existsSync(path.join(ROOT, 'sql', 'setup', '.env'));
}

function readSqlEnvDatabaseUrlSet() {
  const envPath = path.join(ROOT, 'sql', 'setup', '.env');
  if (!fs.existsSync(envPath)) return false;
  const txt = fs.readFileSync(envPath, 'utf8');
  const m = txt.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/m);
  if (!m) return false;
  const v = String(m[1] || '').trim();
  return Boolean(v && v !== '""' && v !== "''");
}

function detectPackageManagers() {
  const p = platformLabel();
  if (p === 'windows') {
    return {
      winget: which('winget') != null,
      choco: which('choco') != null,
      scoop: which('scoop') != null,
    };
  }
  if (p === 'mac') {
    return { brew: which('brew') != null };
  }
  // linux
  return {
    apt: which('apt-get') != null,
    dnf: which('dnf') != null,
    pacman: which('pacman') != null,
  };
}

function installCommandsFor(tool) {
  const p = platformLabel();
  const mgr = detectPackageManagers();

  if (p === 'windows' && mgr.winget) {
    const base = ['install', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'];
    if (tool === 'git') return ['winget', [...base, '--id', 'Git.Git', '-e']];
    if (tool === 'node') return ['winget', [...base, '--id', 'OpenJS.NodeJS.LTS', '-e']];
  }

  if (p === 'mac' && mgr.brew) {
    if (tool === 'git') return ['brew', ['install', 'git']];
    if (tool === 'node') return ['brew', ['install', 'node']];
  }

  // Linux installs are distro-specific and Node versions via apt/dnf may be outdated.
  // We still provide best-effort commands when a manager exists.
  if (p === 'linux' && mgr.apt) {
    if (tool === 'git') return ['sh', ['-lc', 'sudo apt-get update && sudo apt-get install -y git']];
    if (tool === 'node')
      return ['sh', ['-lc', 'echo "Install Node >=20 via fnm/nvm or your distro packages if recent enough." && exit 1']];
  }
  if (p === 'linux' && mgr.dnf) {
    if (tool === 'git') return ['sh', ['-lc', 'sudo dnf install -y git']];
    if (tool === 'node')
      return ['sh', ['-lc', 'echo "Install Node >=20 via fnm/nvm or your distro packages if recent enough." && exit 1']];
  }
  if (p === 'linux' && mgr.pacman) {
    if (tool === 'git') return ['sh', ['-lc', 'sudo pacman -Sy --noconfirm git']];
    if (tool === 'node')
      return ['sh', ['-lc', 'echo "Install Node >=20 via fnm/nvm or your distro packages if recent enough." && exit 1']];
  }

  return null;
}

function tryInstallMissing(missing) {
  const results = [];
  for (const tool of missing) {
    const cmd = installCommandsFor(tool);
    if (!cmd) {
      results.push({ tool, attempted: false, ok: false, detail: 'No supported installer detected for this OS/tool.' });
      continue;
    }
    const [bin, args] = cmd;
    const res = spawnSync(bin, args, { cwd: ROOT, stdio: 'inherit', windowsVerbatimArguments: true });
    results.push({ tool, attempted: true, ok: res.status === 0 && !res.error, detail: res.error ? String(res.error) : null });
  }
  return results;
}

function summarizeSetupBehavior() {
  return {
    will_install: [
      'Runs npm install (root workspaces) if node_modules/ is missing',
      'Ensures wrangler is runnable in each worker workspace (after npm install)',
      'Generates and uploads Cloudflare Worker secrets (requires wrangler login)',
      'Creates sql/setup/.env from template if missing (but you must fill DATABASE_URL)',
      'Imports demo schema/data into your Postgres database if DATABASE_URL is configured and CSV is present',
    ],
    will_not_install: [
      'Node.js / npm (must exist before you can run npm scripts)',
      'Git (needed to clone, but not installed by setup)',
      'A Postgres database (you must provision one: Supabase/Neon/RDS/local, etc.)',
      'Cloudflare account access (you must have an account and login via wrangler)',
      'The SPARCS CSV dataset (you must download it into sql/dataset/)',
    ],
  };
}

function main() {
  const args = parseArgs();

  const env = {
    platform: platformLabel(),
    node: process.version,
    arch: process.arch,
    os_release: os.release(),
  };

  const minNodeMajor = readMinNodeMajorFromWranglerIfAvailable() || FALLBACK_MIN_NODE_MAJOR;
  const currentMajor = nodeMajor();

  const tools = {
    node: { ok: currentMajor != null && currentMajor >= minNodeMajor, found: process.execPath, required: true },
    npm: { ok: Boolean(process.env.npm_execpath || which(process.platform === 'win32' ? 'npm.cmd' : 'npm')), required: true },
    git: { ok: Boolean(which('git')), required: false },
    // wrangler is installed by npm install (devDependency). We can only check it if node_modules exists.
    wrangler: { ok: fs.existsSync(path.join(ROOT, 'node_modules', 'wrangler')), required: false },
  };

  const packageManagers = detectPackageManagers();

  const project = {
    has_node_modules: fs.existsSync(path.join(ROOT, 'node_modules')),
    has_sql_env: hasSqlEnv(),
    has_database_url: readSqlEnvDatabaseUrlSet(),
    has_csv_dataset: hasCsvDataset(),
  };

  const missingAutoInstallable = [];
  if (!tools.git.ok && installCommandsFor('git')) missingAutoInstallable.push('git');
  if (!tools.npm.ok && installCommandsFor('node')) missingAutoInstallable.push('node'); // npm bundled with node installs
  if (!tools.node.ok && installCommandsFor('node')) missingAutoInstallable.push('node');

  const manual = [];
  if (!tools.node.ok) {
    manual.push(`Install Node.js >= ${minNodeMajor} (required by wrangler). Current: ${process.version}`);
  }
  if (!tools.npm.ok) {
    manual.push('Install npm (normally included with Node.js)');
  }
  if (!tools.git.ok) {
    manual.push('Install Git (recommended for cloning/updating the repo)');
  }
  manual.push('Provision a PostgreSQL database and set DATABASE_URL in sql/setup/.env');
  manual.push('Download the SPARCS CSV into sql/dataset/ (or run DB setup with --schema-only)');
  manual.push('Login to Cloudflare via wrangler (node ./node_modules/wrangler/bin/wrangler.js login) before secrets/deploy');
  manual.push('Set llm-app OpenAI key: run `node ./node_modules/wrangler/bin/wrangler.js secret put OPENAI_API_KEY --config workers/llm-app/wrangler.toml` (required for chat).');

  const setupBehavior = summarizeSetupBehavior();

  const report = {
    env,
    requirements: {
      min_node_major: minNodeMajor,
    },
    tools,
    package_managers: packageManagers,
    project,
    installable_by_script: missingAutoInstallable,
    requires_manual_steps: manual,
    setup_behavior: setupBehavior,
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (!args.silent) {
    console.log('=== MCP Postgres: System Doctor ===');
    console.log(`OS: ${env.platform} (${process.platform})  arch: ${env.arch}  release: ${env.os_release}`);
    console.log(`Node: ${env.node}  (required: >= ${minNodeMajor}.x)`);
    console.log('');

    const statusLine = (name, ok, extra = '') => {
      const s = ok ? '✅' : '❌';
      console.log(`${s} ${name}${extra ? ` — ${extra}` : ''}`);
    };

    statusLine('Node.js', tools.node.ok, tools.node.ok ? tools.node.found : `need >= ${minNodeMajor}.x`);
    statusLine('npm', tools.npm.ok, tools.npm.ok ? (process.env.npm_execpath ? 'via npm run' : 'found on PATH') : 'missing');
    statusLine('Git (recommended)', tools.git.ok, tools.git.ok ? which('git') : 'missing');
    statusLine('wrangler (installed by npm install)', tools.wrangler.ok, tools.wrangler.ok ? 'local node_modules' : 'not installed yet');

    console.log('');
    console.log('Project readiness:');
    statusLine('node_modules/', project.has_node_modules, project.has_node_modules ? 'present' : 'missing (setup will run npm install)');
    statusLine('sql/setup/.env', project.has_sql_env, project.has_sql_env ? 'present' : 'missing (DB setup will create template then stop)');
    statusLine('DATABASE_URL set', project.has_database_url, project.has_database_url ? 'ok' : 'edit sql/setup/.env');
    statusLine('CSV dataset in sql/dataset/', project.has_csv_dataset, project.has_csv_dataset ? 'ok' : 'download required (or use --schema-only)');

    console.log('');
    console.log('Package managers detected (for auto-install):');
    console.log(JSON.stringify(packageManagers, null, 2));

    if (missingAutoInstallable.length) {
      console.log('');
      console.log('Auto-installable missing tools (run with --install):');
      for (const t of missingAutoInstallable) console.log(`- ${t}`);
    }

    console.log('');
    console.log('What `npm run setup` will do:');
    for (const x of setupBehavior.will_install) console.log(`- ${x}`);
    console.log('');
    console.log('What `npm run setup` will NOT do (you must do these):');
    for (const x of setupBehavior.will_not_install) console.log(`- ${x}`);

    console.log('');
    console.log('Next steps:');
    if (!tools.node.ok || !tools.npm.ok) {
      console.log('- Fix Node/npm first (you cannot run npm scripts without them).');
    } else if (!project.has_node_modules) {
      console.log('- Run: npm install');
      console.log('- Then: npm run setup');
    } else {
      console.log('- Run: npm run setup');
    }
  }

  if (!tools.node.ok) {
    process.exit(1);
  }

  if (args.install) {
    const missing = [];
    if (!tools.git.ok) missing.push('git');
    if (!tools.node.ok) missing.push('node');

    if (missing.length === 0) return;
    const res = tryInstallMissing(missing);
    const failed = res.filter((r) => r.attempted && !r.ok);
    if (failed.length) {
      process.exit(2);
    }
  }
}

main();



