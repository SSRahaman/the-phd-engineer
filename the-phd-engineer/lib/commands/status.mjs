/**
 * `phd status` — who am I, which project is this folder, when did things last sync.
 * `phd doctor` — check every link in the chain and print the exact fix for each broken one.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { agentVersion, createApi, explain, GONE, isPaused } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { clientFor } from "../client.mjs";
import { describeToken, findLegacyKeyFile, loadConfig, readConfigFile, shownUrl } from "../config.mjs";
import { computerName, isRegistered } from "../device.mjs";
import { askHere } from "../gitAccount.mjs";
import { findOnPath, installedSkill, mcpRegistered, olderVersion, versionOfCli } from "../install.mjs";
import { ago, b, bad, dim, ok, printable, say, warn } from "../log.mjs";
import { configFile } from "../paths.mjs";
import { activeLink, branchOf, LINK_FILE, onlyOnBranch, placeOf } from "../project.mjs";
import { backgroundSync, receiverRuns } from "../receiver.mjs";
import { masterFolder } from "../services.mjs";
import { transcriptsForRoot, waitingSessions } from "../sessions.mjs";
import { hooksStatus, HOOK_EVENTS } from "../settings.mjs";
import { importState, SOP_REL } from "../sop.mjs";
import { readState } from "../state.mjs";
import { laterServices, linkNew, openPoints } from "../upkeep.mjs";

/** Who the dashboard says this token belongs to — its text, made safe to print. */
const whoIs = (me) => printable(me?.user?.name || me?.user?.email || me?.name || "this token");

/** On a branch from before the link (`onlyOnBranch`): why it works without the file. */
const byBranch = (link) => `    link        from ${branchOf(link)}. This branch has no ${LINK_FILE}, and it needs none`;
/** The command that links this folder. A bench is one project with all its apps, and only `--all` takes them along. */
const linkCommand = (cwd, env) => masterFolder(cwd, env).then((m) => (m.bench ? "phd link --all" : "phd link"), () => "phd link");

/** A stored token that was not used because the URL for this run is another dashboard's (lib/config.mjs). */
function unpairedTokenNote(env, cfg) {
  const file = readConfigFile(env);
  if (cfg.token || typeof file.token !== "string" || !file.token || cfg.sources.url === "config") return "";
  return `\n              (config.json holds a sign-in for ${shownUrl(file.url)}, which is not ${cfg.url || "the dashboard named for this run"}; it is only sent there. Set PHD_TOKEN as well, or run phd login)`;
}

/** Does this computer ask for changes while nobody works? `odd`: what was chosen and what runs differ. */
function backgroundWords(env, cfg) {
  const on = backgroundSync(env), runs = receiverRuns(env);
  if (on && runs) return { text: "sync is on", more: "this computer looks for changes every minute, also while nobody works. To switch it off: phd context stop" };
  // a session starts it only with the stored sign-in (`startReceiver`), never with a token from the environment
  if (on) return { text: "sync is on, but it is not running", more: cfg.sources.token === "config" ? "it starts again with the next Claude session in a linked folder, or with phd context start" : "phd context start starts it again", odd: true };
  if (runs) return { text: "sync is off, but a phd still looks for changes every minute", more: "it is phd docs watch in a terminal, or an older version that switched it on by itself. To end the older one: phd setup --update", odd: true };
  return { text: "sync is off", more: "rules and pages arrive while you work in Claude Code. To look for them every minute too: phd context start" };
}

export async function status(argv, { env, cwd }) {
  parseArgs(argv, {});
  const cfg = loadConfig({ env, cwd });
  const state = readState(env);
  say(`\n  ${b("phd")} ${agentVersion()}`);
  say(`  dashboard   ${cfg.url || dim("not set")}${cfg.sources.url && cfg.sources.url !== "config" ? dim(`  (${cfg.sources.url})`) : ""}`);
  if (!cfg.url || !cfg.token) {
    const legacy = findLegacyKeyFile(cwd);
    say(`  signed in   ${bad("no")}  → ${b(`phd login${cfg.url ? "" : " --url https://<your dashboard>"}`)}${legacy ? dim(`\n              (${legacy} is not used any more: a file in a folder never chooses the dashboard or signs this machine in)`) : ""}${dim(unpairedTokenNote(env, cfg))}\n`);
    return;
  }
  let me = null, problem = null;
  try { me = await clientFor(cfg, env, { timeoutMs: 8000 }).get("/api/auth/me"); } catch (e) { problem = explain(e); }
  say(`  signed in   ${me ? `${ok("yes")} — ${whoIs(me)}${me.user?.email && me.user?.name ? dim(` <${printable(me.user.email)}>`) : ""}` : bad(problem)}  ${dim(`(${describeToken(cfg.token)}${cfg.sources.token !== "config" ? `, ${cfg.sources.token}` : ""}${me ? `; ${printable((me.scopes ?? []).join(" + "))}` : ""})`)}`);
  say(`  device      ${computerName(env, cfg)}  ${dim(cfg.deviceId || "not registered yet")}`);
  const background = backgroundWords(env, cfg);
  say(`  background  ${background.text}  ${dim(`(${background.more})`)}`);

  const { link, reason, found } = activeLink(cwd, cfg, env);
  if (!link) {
    const elsewhere = reason === "other-dashboard" ? warn(`linked to another dashboard (${shownUrl(found.url)})`) : null;
    if (onlyOnBranch(found)) say(`  this folder ${elsewhere ?? dim("linked by another branch, and Git did not say in time to which project")}\n${byBranch(found)}\n`);
    else say(`  this folder ${elsewhere ?? dim("not linked")}  → ${b(found ? "phd link" : await linkCommand(cwd, env))}\n`);
  } else {
    const p = state.projects[link.project] ?? {};
    say(`  this folder ${b(printable(p.name ?? link.project))}${p.ref ? dim(` #${printable(p.ref)}`) : ""}  ${dim(link.root)}`);
    if (onlyOnBranch(link)) say(byBranch(link));
    const asked = await askHere({ api: me && clientFor(cfg, env, { timeoutMs: 8000 }), env, cwd, link });
    if (asked.gone) say(`    ${bad(GONE.what)}\n      ${GONE.way}`);      // a link that leads nowhere looks right from here
    say(`    index       ${ago(p.indexedAt)}`);
    say(`    git state   ${ago(p.gitPushedAt)}`);
    if (asked.uses) say(`    account     ${warn(`Git uses ${asked.uses} in this folder, and the project uses ${asked.chosen}`)}  → ${b(`phd git account ${asked.chosen}`)}`);
    const open = await openPoints(link.root, link.project, cfg, env);
    if (open) say(`    bench       ${warn(open.what)}  → ${b("phd link --all")}`);
    const later = await laterServices({ root: link.root, cwd, cfg, env });
    if (later) say(`    new         ${warn(later.here ?? later.what)}  → ${b(`phd link --all in ${printable(later.root)}`)}`);
    const mine = transcriptsForRoot(env, link.root);
    const synced = mine.filter((t) => state.sessions[t.sessionId]?.offset >= t.size).length;
    const lastSync = mine.map((t) => state.sessions[t.sessionId]?.syncedAt).filter(Boolean).sort().pop();
    say(`    sessions    ${mine.length} on this machine, ${synced} fully uploaded${lastSync ? ` · last upload ${ago(lastSync)}` : ""}`);
    for (const t of mine) { const s = state.sessions[t.sessionId]; if (s?.blocked || s?.diverged) say(warn(`      ${t.sessionId.slice(0, 8)} ${s.blocked ? `blocked: ${printable(s.blocked.reason)}` : "diverged from the dashboard's copy — phd sync --session " + t.sessionId + "  says what you can do"}`)); }
    // a 403 (refused) is lifted by signing in again; a 400/413 waits for `phd sync` by hand
    const held = mine.map((t) => state.sessions[t.sessionId]?.blocked).filter(Boolean);
    const refused = held.some((x) => x.refused), other = held.some((x) => !x.refused);
    if (held.length) say(dim(`      (the hooks leave ${refused && other ? "these alone — the ones the dashboard refused until this machine signs in again, the others until you run phd sync" : refused ? "these alone until this machine signs in again" : "these alone until you run phd sync"}; ${b("phd sync")} tries them once more now)`));
  }
  // sessions refused anywhere else on this machine (another project folder, or one no longer linked)
  const here = new Set(link ? transcriptsForRoot(env, link.root).map((t) => t.sessionId) : []);
  const elsewhere = Object.entries(state.sessions).filter(([id, s]) => s?.blocked && !here.has(id));
  if (elsewhere.length) {
    say(`  elsewhere   ${warn(`${elsewhere.length} session${elsewhere.length === 1 ? "" : "s"} not uploaded`)}`);
    for (const [id, s] of elsewhere.slice(0, 10)) say(warn(`      ${id.slice(0, 8)} ${printable(s.blocked.reason)}`));
    if (elsewhere.length > 10) say(dim(`      … and ${elsewhere.length - 10} more`));
  }
  const waiting = waitingSessions(state, cfg, { env }).length;
  if (waiting) say(`  waiting     ${waiting === 1 ? "1 session is" : `${waiting} sessions are`} not sent yet  ${dim(`(${waiting === 1 ? "it goes" : "they go"} with the next Claude session, or now: phd sync)`)}`);
  const w = state.lastWorker;
  if (w) say(`  last hook   ${w.kind} ${ago(w.at)} — ${w.ok ? ok("ok") : bad(printable(w.error ?? "failed"))}${w.did?.length ? dim(`  (${w.did.join(", ")})`) : ""}`);
  say("");
}

export async function doctor(argv, { env, cwd }) {
  parseArgs(argv, {});
  const cfg = loadConfig({ env, cwd });
  let failures = 0, signedIn = false;
  const line = (good, what, fix) => { if (!good) failures++; say(`  ${good ? ok("✓") : bad("✗")} ${what}${!good && fix ? `\n      fix: ${b(fix)}` : ""}`); };
  const note = (what) => say(`  ${warn("!")} ${what}`);
  say("");

  const major = Number(process.versions.node.split(".")[0]);
  line(major >= 18, `Node ${process.versions.node}${major >= 18 ? "" : " — phd needs Node 18 or newer"}`, "install Node 18+ (https://nodejs.org) and run phd again");
  line(spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0, "git is installed", "install git — `phd git` and the Stop hook's snapshot need it");

  line(!!cfg.url, cfg.url ? `dashboard URL: ${cfg.url}` : "no dashboard URL configured", "phd login --url https://<your dashboard>");
  if (cfg.url) {
    let reach = null;
    try { const r = await createApi({ url: cfg.url, timeoutMs: 8000 }).request("GET", "/api/health", { raw: true, auth: false }); reach = r.status; } catch (e) { reach = explain(e); }
    line(typeof reach === "number", typeof reach === "number" ? `the dashboard answers (HTTP ${reach})` : `the dashboard is not reachable: ${reach}`, `check the URL and your network; to change it: phd login --url <url>`);
    if (!cfg.token) line(false, `this machine is not signed in${unpairedTokenNote(env, cfg)}`, `phd login --url ${cfg.url}`);
    else if (typeof reach === "number") {
      let me = null, why = null;
      try { me = await clientFor(cfg, env, { timeoutMs: 8000 }).get("/api/auth/me"); } catch (e) { why = e; }
      if (isPaused(why)) line(false, explain(why), `choose Resume device on ${cfg.url}/devices`);      // the token is good, and no command helps
      else {
        line(!!me, me ? `the token is valid (${describeToken(cfg.token)}; ${printable(me.user?.email || me.name)}; ${printable((me.scopes ?? []).join(" + "))})` : `the token was not accepted: ${explain(why)}`, "phd login");
        signedIn = !!me;
        if (me && !(me.scopes ?? []).includes("write")) note("the token is read-only — hooks cannot log prompts or upload sessions. Sign in again: phd login");
        line(isRegistered(readState(env), cfg, env), `device registered: ${computerName(env, cfg)}`, "phd login     (or any of: phd link / phd sync — they register the device)");
      }
    }
  }
  if (cfg.token) {
    const { text, more, odd } = backgroundWords(env, cfg);
    (odd ? note : (what) => line(true, what))(`background ${text}: ${more}`);
  }
  const legacyKey = cfg.token ? null : findLegacyKeyFile(cwd);
  if (legacyKey) note(`${legacyKey} is ignored: a key file in a folder never chooses the dashboard or signs this machine in — use phd login`);
  if (existsSync(configFile(env)) && process.platform !== "win32") {
    const { statSync } = await import("node:fs");
    const mode = statSync(configFile(env)).mode & 0o777;
    line((mode & 0o077) === 0, `${configFile(env)} is private (mode ${mode.toString(8)})`, `chmod 600 ${configFile(env)}`);
  }

  const h = hooksStatus(env), now = agentVersion();
  if (!h.valid) line(false, `${h.file} ${h.why ?? "is not valid JSON"}`, "fix the file, then: phd setup");
  else {
    line(h.missing.length === 0, h.missing.length ? `hooks missing in ${h.file}: ${h.missing.join(", ")}` : `hooks installed: ${HOOK_EVENTS.join(", ")}`, "phd setup");
    if (h.installed.length) {
      const runs = h.cliExists ? versionOfCli(h.cli) : null;
      if (!h.cliExists) line(false, `the hooks call a script that no longer exists: ${h.cli}`, "phd setup");
      else if (olderVersion(runs, now)) line(false, `the hooks call ${h.cli}, which is ${runs ?? "an older copy"}. phd is ${now}`, "phd setup --update");
      else line(true, `the hooks call ${h.cli}`);
    }
  }

  // the hooks run from this copy, and an npm update alone does not touch it
  const skill = installedSkill(env);
  if (!skill) note("the PhD Engineer skill is not in Claude Code's skills folder on this computer. To add it: phd setup");
  else if (olderVersion(skill.version, now)) line(false, `the skill in ${skill.dest} is ${skill.version ?? "an older copy"}, phd is ${now}`, skill.link ? `update the folder it links to: ${skill.link}` : "phd setup --update");
  else if (olderVersion(now, skill.version)) note(`this phd is ${now}, older than the skill in ${skill.dest} (${skill.version}). Run the download command on the dashboard's Connect page`);
  else line(true, `skill ${skill.version} installed in ${skill.dest}`);

  const mcp = mcpRegistered(env);
  const projectMcp = existsSync(path.join(cwd, ".mcp.json"));
  if (mcp) line(true, `MCP server "phd" registered with Claude Code (${mcp.type}${mcp.url ? ` → ${mcp.url}` : ""})`);
  else if (!findOnPath("claude", env)) note("MCP: the `claude` command is not on PATH, so the registration cannot be checked. After installing Claude Code: phd setup");
  else line(false, `MCP server "phd" is not registered at user scope${projectMcp ? " (this folder has a .mcp.json — a project-scoped server may cover it)" : ""}`, "phd setup     (in a normal terminal, not inside a Claude Code session)");
  if (mcp?.url && cfg.url && !mcp.url.startsWith(cfg.url)) note(`the registered MCP server points at ${mcp.url}, not at ${cfg.url} — run: phd setup`);

  const { link, reason, found } = activeLink(cwd, cfg, env), how = link || found ? "phd link" : await linkCommand(cwd, env);
  if (link) {
    const name = printable(readState(env).projects[link.project]?.name ?? link.project);
    const asked = await askHere({ api: signedIn && clientFor(cfg, env, { timeoutMs: 8000 }), env, cwd, link });
    if (asked.gone) line(false, `${GONE.what}: ${name} (${link.root}). Nothing that is done here reaches it`, GONE.way);
    else line(true, `this folder is linked to project ${name} (${link.root})${onlyOnBranch(link) ? `, by ${branchOf(link)}` : ""}`);
    // In a second working copy the branch brings the file or it does not, and `phd link` there would make that copy the folder of the project (#card1717)
    const rules = existsSync(path.join(link.root, SOP_REL));
    if (rules || !onlyOnBranch(link) && await placeOf({ cfg, env, root: link.root, projectId: link.project }) === link.root) line(rules, `${SOP_REL} is ${rules ? "present" : "missing"}`, "phd link     (rewrites it from the dashboard)");
    // a memory file phd may not change: say what it is, and stop saying it once the line is there
    const imp = importState(link.root);
    if (asked.uses) note(`Git uses the account ${asked.uses} in this folder, and the project uses ${asked.chosen}. To use ${asked.chosen} here: phd git account ${asked.chosen}`);
    const open = await openPoints(link.root, link.project, cfg, env);
    if (open) line(false, open.what, "phd link --all     (it changes nothing before you say yes)");
    const later = await laterServices({ root: link.root, cwd, cfg, env });
    if (later) note(`${later.here ?? later.what}. ${linkNew(later)}`);      // no fault: a folder may stay without a project
    if (!imp.writable && !imp.present) note(`${path.relative(link.root, imp.file)} ${imp.why}, so phd does not ${imp.readable ? "change" : "read or change"} it. To keep the SOP in Claude's context, ${imp.readable ? `add this line to it by hand: ${imp.importLine}` : `make it a plain file (or a link to a .md file the repository tracks) holding this line: ${imp.importLine}`}`);
  } else note(reason === "other-dashboard" ? `this folder is linked to another dashboard (${shownUrl(found.url)}); hooks do nothing here` : `this folder is not linked to a project — hooks do nothing here. To link it: ${how}`);

  // The guides tell people to look for "All good." as the sign that they are finished, so it also needs a linked folder (#card1662).
  const ready = link ? ok("All good.") : `${ok("This computer is ready.")} This folder is not linked to a project of this dashboard. In the folder of your project: ${b(how)}`;
  say(failures ? `\n  ${bad(`${failures} problem${failures === 1 ? "" : "s"}`)} — run the fixes above, then phd doctor again.\n` : `\n  ${ready}\n`);
  if (failures) process.exitCode = 1;
}
