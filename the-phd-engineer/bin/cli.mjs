#!/usr/bin/env node
/**
 * the-phd-engineer CLI — `setup` connects the skill to your dashboard.
 *
 * >>> RULE: BOTH the skill and a reachable dashboard are mandatory. `setup`
 * refuses to finish unless it can reach the dashboard's /api/health with the URL
 * + key you give it — so a half-connected install can't silently fail later.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CFG_DIR = path.join(homedir(), ".the-phd-engineer");
const CFG_FILE = path.join(CFG_DIR, "config.json");
const MCP_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp", "dashboard.mjs");

const b = (s) => `\x1b[1m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const ok = (s) => `\x1b[32m${s}\x1b[0m`;
const warn = (s) => `\x1b[33m${s}\x1b[0m`;

async function setup() {
  console.log(b("\n  The PhD Engineer — connect your dashboard\n"));
  console.log(dim("  You need the-phd-engineer-project-dashboard running (locally or hosted)."));
  console.log(dim("  Open it, go to the API keys page, create a key, and paste it below.\n"));

  const rl = createInterface({ input: stdin, output: stdout });
  const existing = readExisting();
  const url = (await rl.question(`  Dashboard URL ${dim(existing.dashboardUrl ? `[${existing.dashboardUrl}]` : "(e.g. http://127.0.0.1:4319)")}: `)).trim() || existing.dashboardUrl || "";
  const apiToken = (await rl.question(`  API key ${dim(existing.apiToken ? "[keep existing]" : "(phd_…)")}: `)).trim() || existing.apiToken || "";
  rl.close();

  if (!url) fatal("Dashboard URL is required.");
  if (!apiToken) fatal("An API key is required — create one on the dashboard's API keys page.");

  process.stdout.write("\n  Checking the dashboard is reachable… ");
  const base = url.replace(/\/+$/, "");
  try {
    const res = await fetch(base + "/api/health", { headers: { authorization: `Bearer ${apiToken}` } });
    if (!res.ok) fatal(`dashboard responded ${res.status}. Is the URL right and the dashboard running?`);
    const info = await res.json().catch(() => ({}));
    console.log(ok("reachable ✓") + dim(`  (db: ${info?.db?.backend ?? "?"}, objects: ${info?.objects?.backend ?? "?"})`));
  } catch (e) {
    fatal(`could not reach ${base}/api/health — ${e.message}\n  Start the dashboard first, then re-run: ${b("npx the-phd-engineer setup")}`);
  }

  mkdirSync(CFG_DIR, { recursive: true });
  writeFileSync(CFG_FILE, JSON.stringify({ dashboardUrl: base, apiToken }, null, 2), { mode: 0o600 });
  console.log(ok(`\n  Saved ${CFG_FILE}`) + dim("  (chmod 600 — your key stays local)\n"));

  console.log(b("  Last step — register the MCP server with Claude Code:\n"));
  console.log(`    ${b(`claude mcp add the-phd-engineer -- node ${MCP_PATH}`)}`);
  console.log(dim("    add  --env PHD_MCP_WRITE=1  if you want Claude to WRITE to the dashboard — boards, tasks, docs (not just read).\n"));
  console.log(dim("  Then Claude has tools: phd_health, phd_project_context, phd_get_board, phd_add_card, …\n"));
}

function readExisting() {
  if (existsSync(CFG_FILE)) { try { return JSON.parse(readFileSync(CFG_FILE, "utf8")); } catch { /* ignore */ } }
  return {};
}
function fatal(msg) { console.error("\n  " + warn("✗ " + msg) + "\n"); process.exit(1); }

const cmd = process.argv[2];
if (cmd === "setup" || !cmd) setup();
else { console.log("Usage: the-phd-engineer setup"); process.exit(cmd === "help" ? 0 : 1); }
