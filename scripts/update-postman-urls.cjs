#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * scripts/update-postman-urls.cjs
 *
 * Canonical Postman environment updater (kept under /scripts).
 * Updates `postman/environment.json` with the deployed worker URLs.
 *
 * Usage:
 *   node scripts/update-postman-urls.cjs [llm-app-url] [pg-mcp-url]
 *
 * Examples:
 *   node scripts/update-postman-urls.cjs https://llm-app.xxx.workers.dev https://pg-mcp.xxx.workers.dev
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, 'postman', 'environment.json');

async function readStdin() {
  const lines = [];
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  for await (const line of rl) {
    lines.push(line);
  }

  return lines.join('\n');
}

function extractUrls(output) {
  const urls = { llmApp: null, pgMcp: null };

  // Extract all workers.dev URLs from output and pick:
  // - pgMcp: the one starting with https://pg-mcp.
  // - llmApp: the "other" one (works even if you rename the worker).
  const all = (output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/gi) || [])
    .map(u => u.trim());

  urls.pgMcp = all.find(u => u.startsWith('https://pg-mcp.')) || null;
  urls.llmApp = all.find(u => !u.startsWith('https://pg-mcp.')) || null;

  return urls;
}

function updateEnvironment(llmAppUrl, pgMcpUrl) {
  let env;
  try {
    env = JSON.parse(fs.readFileSync(ENV_FILE, 'utf8'));
  } catch (e) {
    console.error('Error reading environment file:', e.message);
    process.exit(1);
  }

  let updated = false;

  for (const value of env.values) {
    if (value.key === 'llm_app_url' && llmAppUrl) {
      if (value.value !== llmAppUrl) {
        value.value = llmAppUrl;
        updated = true;
        console.log(`Updated llm_app_url: ${llmAppUrl}`);
      }
    }
    if (value.key === 'pg_mcp_url' && pgMcpUrl) {
      if (value.value !== pgMcpUrl) {
        value.value = pgMcpUrl;
        updated = true;
        console.log(`Updated pg_mcp_url: ${pgMcpUrl}`);
      }
    }
  }

  if (updated) {
    env._postman_exported_at = new Date().toISOString();
    fs.writeFileSync(ENV_FILE, JSON.stringify(env, null, 2) + '\n');
    console.log('\nPostman environment updated successfully!');
    console.log(`File: ${ENV_FILE}`);
  } else {
    console.log('No URL changes detected; Postman environment not rewritten.');
  }
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length >= 2) {
    updateEnvironment(args[0], args[1]);
    return;
  }

  if (args.length === 1) {
    updateEnvironment(args[0], null);
    return;
  }

  const stdin = await readStdin();
  if (!stdin.trim()) {
    console.log('MCP Postgres - Postman URL Updater');
    console.log('');
    console.log('Usage:');
    console.log('  node scripts/update-postman-urls.cjs <llm-app-url> <pg-mcp-url>');
    return;
  }

  const urls = extractUrls(stdin);
  if (!urls.llmApp && !urls.pgMcp) {
    console.log('No worker URLs found in input.');
    process.exit(0);
  }

  updateEnvironment(urls.llmApp, urls.pgMcp);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
