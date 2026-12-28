/**
 * `phd setup [--update] [--remove] [--stdio] [--no-mcp] [--no-skill] [--no-design] [--refresh-families]`
 * Install (or update) the skill, the bundled design skills, the hooks and the MCP registration for
 * Claude Code on this machine. `--remove` takes out exactly what setup put in — and nothing of the user's.
 * `--update` is the last step of the install command on Connect (see `update` below).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { agentVersion, explain, hopeless } from "../api.mjs";
import { clientFor } from "../client.mjs";
import { parseArgs } from "../args.mjs";
import { loadConfig } from "../config.mjs";
import { registerDevice } from "../device.mjs";
import { installBundledSkills, installedSkill, installSkill, manualMcpSteps, olderVersion, registerMcp, unregisterMcp, versionOfCli } from "../install.mjs";
import { b, bad, dim, err, Fail, ok, printable, say, shownWidth, warn } from "../log.mjs";
import { CLI_PATH, PACKAGE_ROOT } from "../paths.mjs";
import { liveLine } from "../progress.mjs";
import { findLink, knownLinks, onlyOnBranch } from "../project.mjs";
import { linkedBench } from "../services.mjs";
import { HOOK_EVENTS, hooksStatus, installHooks, uninstallHooks } from "../settings.mjs";

import { LOST_AFTER, passing, setupDocs } from "../documentation.mjs";
import { endUnaskedSync, startReceiver, SWITCHED_OFF } from "../receiver.mjs";
import { readState } from "../state.mjs";
import { linkNew, newIn, openPoints, upkeep } from "../upkeep.mjs";

/**
 * Write the hooks, and say what happened.
 * >>> A settings file phd will not change (a link out of the home folder, say) stops only this
 * step: the caller goes on, and the exit code says something needs a hand. → were they written?
 */
function putHooks(env, cli) {
  try {
    const h = installHooks(env, { cli });
    say(`  ${ok("✓")} hooks: ${HOOK_EVENTS.join(", ")} ${h.changed ? "installed in" : "already current in"} ${h.file}`);
    return true;
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    err(`  ${bad("✗")} hooks: not installed — ${e.message}${e.fix ? `\n      fix: ${e.fix}` : ""}`);
    process.exitCode = 1;
    return false;
  }
}

/**
 * `phd setup --update`: bring what setup put on this computer to the version of this `phd`.
 *
 * >>> WHY: npm replaces the `phd` command only. The hooks run from the copy in `~/.claude/skills`,
 * so without this step an updated computer kept the old hooks, skill and rules, and Devices went on
 * offering the update (seen 22 Dec 2026: `phd` 0.3.2 beside a 0.3.1 skill).
 *
 * >>> RESTRICTION: it runs on every install and update from Connect, so it changes nothing the
 * person did not already have. It adds no skill, hook or MCP registration, and leaves sign-in,
 * linked projects and a person's choice about background sync as they are. What it sends of a linked
 * folder is what `phd index` there sent before (lib/upkeep.mjs). A computer that was never set up is
 * only told what to run next.
 */
async function update(env, cfg) {
  const now = agentVersion();
  const skill = installedSkill(env);
  const hooks = hooksStatus(env);
  if (endUnaskedSync(env, cfg)) say(warn(`  ! ${SWITCHED_OFF.join("\n    ")}`));
  if (!skill && !hooks.installed.length) {
    say(`  phd ${now} is installed. To use it in Claude Code on this computer: ${cfg.token ? "" : `${b(`phd login --url ${cfg.url || "https://<your dashboard>"}`)}, then `}${b("phd setup")}`);
    if (!hooks.valid) say(warn(`  ! ${hooks.file} ${hooks.why}. Repair it before phd setup`));
    return;
  }
  if (skill && olderVersion(now, skill.version)) {
    // its hooks belong to the newer release too: this phd does not know what that one added
    say(warn(`  ! skill: the copy in ${skill.dest} is ${skill.version}, newer than this phd (${now}). It and its hooks were left as they are`));
    return;
  }

  let current = false;   // does Claude Code on this computer now run this version?
  if (skill?.link && skill.link !== PACKAGE_ROOT) {
    current = !olderVersion(skill.version, now);
    if (current) say(`  ${ok("✓")} skill: ${now}, already current in ${skill.link}`);
    else say(warn(`  ! skill: ${skill.dest} is a link to ${skill.link}, so it was left as it is. Update that folder yourself`));
  } else if (skill) {
    // a copy made by Connect's "only the skill" command stays only the skill
    const { links } = installSkill(env, { plugin: skill.plugin });
    const design = installBundledSkills(env, { onlyPresent: true }).filter((x) => x.action === "refreshed").length;
    current = true;
    say(`  ${ok("✓")} skill: ${skill.version === now ? `${now}, already current` : `${skill.version ?? "an older copy"} → ${now}`} in ${skill.dest}${design ? dim(`  (and ${design} design skill${design === 1 ? "" : "s"})`) : ""}`);
    if (links.length) say(warn(`  ! left as they are, because they are links: ${links.join(", ")}`));
  }

  if (hooks.valid && !hooks.installed.length) say(dim("  The hooks are not installed on this computer. To add them: phd setup"));
  else {
    // The hooks keep calling the copy they call now (`--no-skill` points them at the npm install),
    // unless that copy is an older one. An older linked skill is the owner's to update, hooks included.
    const keep = hooks.cliExists && (!olderVersion(versionOfCli(hooks.cli), now) || (skill?.link && !current));
    const written = putHooks(env, keep ? hooks.cli : skill ? path.join(skill.dest, "bin", "cli.mjs") : CLI_PATH);
    current = skill ? current : written;
  }

  let answers = !!cfg.token;
  if (current && cfg.token) {
    try { await registerDevice(clientFor(cfg, env, { timeoutMs: 8000 }), env); say(`  ${ok("✓")} Devices shows ${now} for this computer`); }
    catch (e) { answers = !hopeless(e); say(warn(`  ! Devices was not told about ${now}: ${explain(e)}`)); }
  }
  if (answers) await linkedFolders(env, cfg);
  if (current) say(`  Restart Claude Code to use ${now}.`);
}

/** What the dashboard has of each linked folder is brought up to date: a newer phd can read more of one than the last (#card1668). One line for each. */
async function linkedFolders(env, cfg) {
  const links = [];
  // an app with the `.phd.json` of its bench in it is no folder of its own: the bench has the line
  for (const l of knownLinks(readState(env), cfg, env)) if ((await linkedBench(l.root, cfg, env))?.project !== l.projectId) links.push(l);
  if (!links.length) return;
  const api = clientFor(cfg, env), line = liveLine(), open = [], later = [];
  const nameOf = (l) => printable(path.basename(l.root)), wide = Math.max(...links.map((l) => shownWidth(nameOf(l))));
  say("  Your linked folders");
  let silent = 0;
  for (const l of links) {
    // each of them would wait for its whole time, and the command on Connect ends with this one
    if (silent >= LOST_AFTER) { say(warn("  ! The others were not looked at: the dashboard does not answer. Run phd setup --update again later")); break; }
    const { root, projectId } = l, p = readState(env).projects[projectId] ?? {};
    let mark = ok("✓"), text;
    line.show(`  ${nameOf(l)}: looking…`);
    try {
      const r = await upkeep({ api, cfg, env, root, projectId, byHand: true, onPhase: (step) => line.show(`  ${nameOf(l)}: ${step}…`) });
      if (r.other || r.shown || r.never || r.away || r.busy) mark = "-";
      text = r.sent === "index" ? `its ${r.bench ? "apps and its " : ""}code index ${r.bench ? "were" : "was"} sent` : r.sent ? "its apps were sent"
        : r.other ? `the dashboard shows ${printable(r.other)} for this project`
          : r.shown ? `the dashboard shows it as it is on ${printable(r.shown)}. phd index in that folder sends this one`
          : r.never ? "it has no code index in the dashboard yet. phd index in that folder sends one"
            : r.away ? "its apps are not there at the moment" : r.busy ? "another phd is sending it at this moment" : "nothing has changed";
      silent = 0;
    } catch (e) {
      if (hopeless(e)) { line.clear(); say(warn(`  ! The others were not looked at: ${explain(e)}`)); break; }
      silent = passing(e) ? silent + 1 : 0;
      mark = warn("○"); text = `not sent: ${e?.status === 404 ? "its project is not in this dashboard. It can be in the Bin there" : explain(e)}`;
    }
    line.clear();
    say(`  ${mark} ${nameOf(l)}${" ".repeat(wide - shownWidth(nameOf(l)))}   ${printable(p.name ?? projectId)}${p.ref ? ` #${printable(p.ref)}` : ""} · ${text}`);
    const o = await openPoints(root, projectId, cfg, env), n = await newIn({ root, projectId, cfg, env });
    if (o) open.push(o);
    if (n) later.push(n);
  }
  for (const o of open) say(warn(`  ! ${printable(path.basename(o.bench))}: ${o.what}.\n    Run phd link --all in ${printable(o.bench)}. It says what to do, and changes nothing before you say yes`));
  for (const l of later) say(warn(`  ! ${l.what}.\n    ${linkNew(l)}`));
}

export async function setup(argv, { env, cwd }) {
  const args = parseArgs(argv, { boolean: ["update", "remove", "stdio", "no-mcp", "no-skill", "no-design", "refresh-families"] });
  const cfg = loadConfig({ env, cwd });
  if (args.update && args.remove) throw new Fail("--update and --remove cannot be used together", { fix: "phd help" });
  if (args.update) return update(env, cfg);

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

  // Only where a project is linked. The command runs in any folder, and left an empty "phd documentation" in whatever repository Terminal was in
  const link = findLink(cwd, env);
  if (link && !onlyOnBranch(link)) say("  Documentation folders ready in " + setupDocs(link.root));
  if (endUnaskedSync(env, cfg)) say(warn(`  ! ${SWITCHED_OFF.join("\n    ")}`));
  startReceiver(env, cfg);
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
    if (s.links.length) say(warn(`  ! left as they are, because they are links: ${s.links.join(", ")}`));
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

  // 2. the hooks — they call the INSTALLED copy, a path that does not move
  putHooks(env, cli);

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
