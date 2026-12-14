/**
 * `phd setup [--remove] [--stdio] [--no-mcp] [--no-skill] [--refresh-families]`
 * Install (or update) the skill, the hooks and the MCP registration for Claude Code on this
 * machine. `--remove` takes out exactly what setup put in — and nothing of the user's.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "../args.mjs";
import { loadConfig } from "../config.mjs";
import { installSkill, manualMcpSteps, registerMcp, unregisterMcp } from "../install.mjs";
import { b, dim, ok, say, warn } from "../log.mjs";
import { CLI_PATH, PACKAGE_ROOT } from "../paths.mjs";
import { HOOK_EVENTS, installHooks, uninstallHooks } from "../settings.mjs";

export async function setup(argv, { env, cwd }) {
  const args = parseArgs(argv, { boolean: ["remove", "stdio", "no-mcp", "no-skill", "refresh-families"] });
  const cfg = loadConfig({ env, cwd });

  if (args.remove) {
    const h = uninstallHooks(env);
    say(`  ${ok("✓")} hooks: removed ${h.removed} entr${h.removed === 1 ? "y" : "ies"} from ${h.file} ${dim("(your other hooks were not touched)")}`);
    if (!args.noMcp) say(unregisterMcp({ env }) ? `  ${ok("✓")} MCP server "phd" unregistered` : dim(`  MCP: nothing registered by phd at user scope (or \`claude\` is not on PATH) — check with: claude mcp list`));
    say(dim(`  Left in place: the skill folder, ${"`.phd.json`"} / .phd/SOP.md in your repos, and your sign-in (phd logout).`));
    return;
  }

  // 1. the skill
  let cli = CLI_PATH;
  if (args.refreshFamilies) {
    // re-bundle the companion skill families from ~/.claude/skills before copying (what postinstall does)
    const r = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, "scripts", "sync-skills.mjs")], { encoding: "utf8" });
    say(r.status === 0 ? `  ${ok("✓")} companion skill families refreshed` : warn("  ! could not refresh the companion skill families (continuing)"));
  }
  if (!args.noSkill) {
    const s = installSkill(env);
    cli = path.join(s.dest, "bin", "cli.mjs");
    say(`  ${ok("✓")} skill: ${s.inPlace ? `already running from ${s.dest}` : `${s.copied} file${s.copied === 1 ? "" : "s"} copied to ${s.dest}`}`);
  }

  // 2. the hooks — they call the INSTALLED copy, a path that does not move
  const h = installHooks(env, { cli });
  say(`  ${ok("✓")} hooks: ${HOOK_EVENTS.join(", ")} ${h.changed ? "installed in" : "already current in"} ${h.file}`);

  // 3. the MCP server
  if (!args.noMcp) {
    const mode = args.stdio ? "stdio" : "http";
    if (mode === "http" && !(cfg.url && cfg.token)) {
      say(warn(`  ! MCP: not signed in yet — run ${b("phd login")}, then ${b("phd setup")} again (or use ${b("phd setup --stdio")}, which needs no token in Claude Code's config)`));
    } else {
      const r = registerMcp({ env, cfg, cli, stdio: args.stdio });
      if (r.ok) say(`  ${ok("✓")} MCP: server "phd" registered with Claude Code (${r.how === "http" ? `${cfg.url}/api/mcp` : "stdio proxy: phd mcp"})`);
      else { say(warn(`  ! MCP: not registered — ${r.reason}. Do it by hand:`)); for (const l of manualMcpSteps({ cfg, cli })) say(`      ${l}`); }
    }
  }
  say(`\n  ${cfg.token ? "" : `${b("phd login")}  then  `}${b("phd link")} in each project folder. Check everything with ${b("phd doctor")}.\n`);
}
