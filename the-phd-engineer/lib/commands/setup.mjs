/**
 * `phd setup [--remove] [--stdio] [--no-mcp] [--no-skill] [--no-design] [--refresh-families]`
 * Install (or update) the skill, the bundled design skills, the hooks and the MCP registration for
 * Claude Code on this machine. `--remove` takes out exactly what setup put in — and nothing of the user's.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "../args.mjs";
import { loadConfig } from "../config.mjs";
import { installBundledSkills, installSkill, manualMcpSteps, registerMcp, unregisterMcp } from "../install.mjs";
import { b, bad, dim, err, Fail, ok, printable, say, warn } from "../log.mjs";
import { CLI_PATH, PACKAGE_ROOT } from "../paths.mjs";
import { HOOK_EVENTS, installHooks, uninstallHooks } from "../settings.mjs";

import { repoRoot } from "../git.mjs";
import { setupDocs } from "../documentation.mjs";
import { startReceiver } from "./docs.mjs";
export async function setup(argv, { env, cwd }) {
  const args = parseArgs(argv, { boolean: ["remove", "stdio", "no-mcp", "no-skill", "no-design", "refresh-families"] });
  const cfg = loadConfig({ env, cwd });

  if (args.remove) {
    try {
      const h = uninstallHooks(env);
      if (h.why) say(`  ${ok("✓")} hooks: nothing to remove — ${h.file} ${h.why} ${dim("(the file it named is gone, so it holds no hooks)")}`);
      else say(`  ${ok("✓")} hooks: removed ${h.removed} entr${h.removed === 1 ? "y" : "ies"} from ${h.file} ${dim("(your other hooks were not touched)")}`);
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      err(`  ${bad("✗")} hooks: not removed — ${e.message}${e.fix ? `\n      fix: ${e.fix.replace(/phd setup$/, "phd setup --remove")}` : ""}`);
      process.exitCode = 1;
    }
    if (!args.noMcp) say(unregisterMcp({ env }) ? `  ${ok("✓")} MCP server "phd" unregistered` : dim(`  MCP: nothing registered by phd at user scope (or \`claude\` is not on PATH) — check with: claude mcp list`));
    say(dim(`  Left in place: the skill folder, the design skills it installed (each marked with a .phd-bundled file), ${"`.phd.json`"} / .phd/SOP.md in your repos, and your sign-in (phd logout).`));
    return;
  }

  const projectRoot = await repoRoot(cwd);
  if (projectRoot) say("  Documentation folders ready in " + setupDocs(projectRoot));
  if (cfg.token) startReceiver(env,cfg);
  // 1. the skill
  let cli = CLI_PATH;
  if (args.refreshFamilies) {
    // re-bundle the companion skill families from ~/.claude/skills before copying (what postinstall does)
    // >>> WHY the reason is printed: the sync refuses a whole run (exit 2) when a copy would land on a
    // skill written in this package. "could not refresh" alone left the owner guessing which name to rename.
    const r = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, "scripts", "sync-skills.mjs")], { encoding: "utf8" });
    if (r.status === 0) say(`  ${ok("✓")} companion skill families refreshed`);
    else if (r.status === 1) say(dim("  companion skill families: this machine has no ~/.claude/skills folder, so the copies shipped in the package stay"));
    else {
      say(warn("  ! the companion skill families were not refreshed (continuing):"));
      for (const line of String(r.stderr || "").split("\n").map((l) => printable(l).trim()).filter(Boolean).slice(0, 8)) say(warn(`      ${line.slice(0, 400)}`));
    }
  }
  if (!args.noSkill) {
    const s = installSkill(env);
    cli = path.join(s.dest, "bin", "cli.mjs");
    say(`  ${ok("✓")} skill: ${s.inPlace ? `already running from ${s.dest}` : `${s.copied} file${s.copied === 1 ? "" : "s"} copied to ${s.dest}`}`);
    if (s.removed.length) say(dim(`  removed the old copy of ${s.removed.join(", ")}: this package now holds its own guide for it`));
  }
  // 1b. the bundled design skills (UI/UX Pro Max), each as a skill of its own
  if (!args.noSkill && !args.noDesign) {
    const d = installBundledSkills(env);
    const by = (a) => d.filter((x) => x.action === a).map((x) => x.name);
    const done = [...by("installed"), ...by("refreshed")];
    if (done.length) say(`  ${ok("✓")} design skills: ${done.join(", ")}`);
    if (by("kept-yours").length) say(dim(`  design skills already installed by you, left as they are: ${by("kept-yours").join(", ")}`));
    if (by("missing").length) say(warn(`  ! design skills missing from this package: ${by("missing").join(", ")} (run scripts/vendor-design-skills.mjs)`));
  }

  // 2. the hooks — they call the INSTALLED copy, a path that does not move.
  // >>> A settings file phd will not change (a link out of the home folder, say) stops only this
  // step: the MCP server is still registered, and the exit code says something needs a hand.
  try {
    const h = installHooks(env, { cli });
    say(`  ${ok("✓")} hooks: ${HOOK_EVENTS.join(", ")} ${h.changed ? "installed in" : "already current in"} ${h.file}`);
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    err(`  ${bad("✗")} hooks: not installed — ${e.message}${e.fix ? `\n      fix: ${e.fix}` : ""}`);
    process.exitCode = 1;
  }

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
