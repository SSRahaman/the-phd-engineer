#!/usr/bin/env node
/**
 * Runs after `npm install`: refreshes the bundled skill families when this machine has newer
 * copies, then prints how to connect the machine. It never prompts (see the RULE below).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/*
  Refresh the mirrored skill families (devops, programming, databases) on install.

  >>> WHY on install: the package SHIPS a copy of those families so the expertise is
  there on a machine that has never seen them. But on a machine that DOES have them,
  the local copies are auto-refreshed monthly and are therefore the fresher truth —
  re-syncing at install time means an upgrade also picks up whatever the monthly
  refresh has learned, instead of pinning whatever was current when the package was
  published. Silent and best-effort by design: no local skills folder (the common
  case for a new user) simply leaves the shipped bundle in place, and a sync failure
  must never fail an install.

  >>> WHY one line when the sync REFUSES (exit 2): it refuses a whole run, and changes nothing,
  when a copy would land on a skill written in this package (a name collision). Staying silent
  would leave the bundle quietly out of date with no hint of which skill to rename.
*/
if (existsSync(path.join(homedir(), ".claude", "skills"))) {
  const sync = spawnSync(process.execPath, [path.join(here, "..", "scripts", "sync-skills.mjs")], { encoding: "utf8" });
  if (sync.status === 0) {
    const line = (sync.stdout || "").trim().split("\n").pop();
    if (line) console.log(`  ${line}`);
  } else if (sync.status === 2) {
    const why = String(sync.stderr || "").split("\n").map((l) => l.replace(/[^\x20-\x7e]/g, "?").trim()).find(Boolean);
    console.log(`  skill families not refreshed, the shipped copies stay${why ? `: ${why.slice(0, 300)}` : ""}`);
  }
}

/*
  >>> RULE: an install never prompts and never signs anything in. Connecting a machine is three
  explicit commands the person runs when they are ready — an `npm install` in CI, in a Docker
  build or with --ignore-scripts must behave exactly the same as one at a terminal.

  >>> RESTRICTION: this package is private and NOT on the npm registry. Never print an
  `npx <name> …` or `npm install -g <name>` line: it would fetch nothing — or somebody else's
  package of that name. The fallback for "not on PATH" is the path of this very install.
*/
console.log(`
  the-phd-engineer installed. Connect this machine to your dashboard:

    phd login --url https://<your dashboard>     sign in (approve in a browser)
    phd setup                                    install the skill, the hooks and the MCP server into Claude Code
    phd link                                     in each project folder

  Check with: phd doctor
  (phd not on PATH? run the file directly: node "${path.join(here, "cli.mjs")}" …)
`);
