#!/usr/bin/env node
/**
 * Runs after `npm install`. If we're in a real terminal, launch the interactive
 * setup so the user connects a dashboard immediately (the "give your dashboard
 * URL" prompt). In a non-interactive context (CI, --ignore-scripts), just print
 * how to finish — never hang a headless install waiting for input.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "cli.mjs");

/*
  Refresh the bundled DevOps + Frappe skill families on install.

  >>> WHY on install: the package SHIPS a copy of those families so the expertise is
  there on a machine that has never seen them. But on a machine that DOES have them,
  the local copies are auto-refreshed monthly and are therefore the fresher truth —
  re-syncing at install time means an upgrade also picks up whatever the monthly
  refresh has learned, instead of pinning whatever was current when the package was
  published. Silent and best-effort by design: no local skills folder (the common
  case for a new user) simply leaves the shipped bundle in place, and a sync failure
  must never fail an install.
*/
if (existsSync(path.join(homedir(), ".claude", "skills"))) {
  const sync = spawnSync(process.execPath, [path.join(here, "..", "scripts", "sync-skills.mjs")], { encoding: "utf8" });
  if (sync.status === 0) {
    const line = (sync.stdout || "").trim().split("\n").pop();
    if (line) console.log(`  ${line}`);
  }
}

if (process.stdout.isTTY && process.stdin.isTTY && !process.env.CI) {
  spawnSync(process.execPath, [cli, "setup"], { stdio: "inherit" });
} else {
  console.log("\n  the-phd-engineer installed. Finish connecting your dashboard with:\n    npx the-phd-engineer setup\n");
}
