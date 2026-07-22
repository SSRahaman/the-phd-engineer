#!/usr/bin/env node
/**
 * Runs after `npm install`. If we're in a real terminal, launch the interactive
 * setup so the user connects a dashboard immediately (the "give your dashboard
 * URL" prompt). In a non-interactive context (CI, --ignore-scripts), just print
 * how to finish — never hang a headless install waiting for input.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.mjs");

if (process.stdout.isTTY && process.stdin.isTTY && !process.env.CI) {
  spawnSync(process.execPath, [cli, "setup"], { stdio: "inherit" });
} else {
  console.log("\n  the-phd-engineer installed. Finish connecting your dashboard with:\n    npx the-phd-engineer setup\n");
}
