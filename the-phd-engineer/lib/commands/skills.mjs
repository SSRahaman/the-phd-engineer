/**
 * `phd skills …` — the dashboard's skills library on this machine.
 *
 *   phd skills [list]                         the library, and what is installed here
 *   phd skills install <name>… | --all        [--project] [--lite | --full] [--force]
 *   phd skills update [<name>…] [--check]     every installed skill → its published version
 *   phd skills remove <name>…                 [--project] [--force]
 *   phd skills status                         what is behind, what you changed locally
 *   phd skills sync                           download the marked global skills now
 *   phd skills sync <name>…                   [--check] [--note "…"] [--add] [--delete]  one skill, the same here and in the library
 *   phd skills auto [on | off]                the update a Claude Code session start runs by itself
 *   phd skills push <folder>                  [--name n] [--note "…"] [--check] [--keep | --delete] [--add]  send a skill folder to the library
 *   phd skills fetch <name> [<path>…]         [--project] [--force]  a large file a lite install left in the cloud
 *   phd skills which [--json]                 the stack this folder is built on, and the guides to read (no dashboard needed)
 *
 * Thin: flags in, lib/skillsLibrary.mjs does the work, words out. Every name, label and
 * description printed here came from the dashboard and goes through `printable()`.
 *
 * >>> RULE: a skill that cannot be touched (your own folder, your own edits, a link in the way) is
 * SKIPPED with the reason, the others still run, and the exit code is 1 — a script can tell, and
 * nothing of the person's is ever replaced to make a command "succeed".
 */
import { parseArgs } from "../args.mjs";
import { loadConfig, saveConfig } from "../config.mjs";
import { ApiError } from "../api.mjs";
import { existsSync, statSync } from "node:fs";
import { ago, b, bad, bytes, dim, Fail, ok, printable, say, terminalJson, warn } from "../log.mjs";
import { claudeDir, installedSkillDir, PACKAGE_ROOT } from "../paths.mjs";
import { detectProjectStacks, detectRoot, knownLinks } from "../project.mjs";
import { skillPaths } from "../stacks.mjs";
import { loadRegistry } from "../stacksRegistry.mjs";
import { autoUpdate, applySkill, everyInstall, fetchFiles, fetchLibrary, installedIn, localState, Refused, removalNow, removeSkill, reportInstalls, skillsRoot, SkillsBusy, sweepStaging, withSkillsLock } from "../skillsLibrary.mjs";
import { checkSkillName, manifestDigest, skillPathKey } from "../skillPaths.mjs";
import { asKeys, rememberSent, rememberTrying } from "../skillsNote.mjs";
import { againstPublished, flagText, MOVED, PushRefused, pushName, pushSkill, readFolder, skillMdProblems } from "../skillsPush.mjs";
import { syncSkill } from "../skillsSync.mjs";
import { isNeverRead } from "../codemap/engine/secrets.mjs";
import { liveLine, plural, skillProgress } from "../progress.mjs";
import { backgroundSync, startReceiver } from "../receiver.mjs";
import { readState, updateState } from "../state.mjs";
import path from "node:path";
import { ask, interactive, signedIn, withDevice } from "./context.mjs";

const SCOPE_WORD = { user: "for you", project: "in this project" };
const USAGE = "phd skills list | install <name>… | update [<name>…] | remove <name>… | status | sync [<name>…] | auto [on|off] | push <folder> | fetch <name> [<path>…] | which [--json]";

/** The skills folders this command works in: `{ user, project }` (project: null when this folder has none). */
async function rootsFor(ctx, { create = null } = {}) {
  const projectRoot = await detectRoot(ctx.cwd);
  let project = null;
  try { project = skillsRoot("project", { projectRoot, create: create === "project" }); }
  catch (e) { if (create === "project") throw new Fail(printable(e.message)); }
  return { user: skillsRoot("user", { env: ctx.env, create: create === "user" }), project, projectRoot };
}

/** Tell the dashboard what is installed now. Never fails the command: the install already happened. */
async function report(ctx, cfg, api, projectRoot) {
  try {
    const fresh = await withDevice(ctx, cfg, api);
    const projectRoots = [projectRoot, ...knownLinks(readState(ctx.env), fresh, ctx.env).map((l) => l.root)];
    return await reportInstalls(api, { deviceId: fresh.deviceId, installed: everyInstall({ env: ctx.env, projectRoots }) });
  } catch { return null; }
}

function names(args, what) {
  const list = [...new Set(args._.slice(1))];
  for (const n of list) {
    const c = checkSkillName(n);
    if (!c.ok) throw new Fail(`${JSON.stringify(printable(n).slice(0, 80))} is not a skill name. ${c.message}`, { fix: "phd skills list" });
  }
  if (!list.length && what) throw new Fail(`name the skill to ${what}`, { fix: `phd skills list\n       phd skills ${what} <name>` });
  return list;
}

/** The first few of a list of files, and how many more there are. */
const some = (paths) => `${paths.slice(0, 8).map((p) => printable(p)).join(", ")}${paths.length > 8 ? ` and ${paths.length - 8} more` : ""}`;

/** One line per result; → how many were skipped. */
function printResults(results, { check = false } = {}) {
  let skipped = 0;
  for (const r of results) {
    const name = b(printable(r.name));
    const where = r.scope ? dim(`  (${SCOPE_WORD[r.scope]})`) : "";
    const size = r.written ? `${plural(r.written, "file")}, ${bytes(r.bytes ?? 0)}` : "";
    const extra = [size, r.renamed ? `${plural(r.renamed, "file")} renamed` : "", r.removed ? `${plural(r.removed, "file")} removed` : "", r.cloud ? `${plural(r.cloud, "large file")} left in the cloud` : ""].filter(Boolean).join(" · ");
    if (r.outcome === "installed") say(`  ${check ? warn("○") : ok("✓")} ${name}  ${check ? "would be installed" : "installed"} ${dim(printable(r.to ?? ""))}${where}${extra ? dim(`  ${extra}`) : ""}`);
    else if (r.outcome === "updated") say(`  ${check ? warn("○") : ok("✓")} ${name}  ${dim(printable(r.from ?? ""))} → ${printable(r.to ?? "")}${check ? dim("  (not applied: --check)") : ""}${where}${extra ? dim(`  ${extra}`) : ""}`);
    else if (r.outcome === "current") say(`  ${ok("✓")} ${name}  up to date ${dim(printable(r.to ?? ""))}${where}`);
    else if (r.outcome === "absent") say(`  ${dim("·")} ${name}  is not installed${where}`);
    else if (r.outcome === "removed") {
      say(`  ${ok("✓")} ${name}  removed${where}${!r.kept?.length && !r.folderGone ? dim("  (the folder stays: it holds files of your own)") : ""}`);
      if (r.kept?.length) say(`      kept, because you changed ${r.kept.length === 1 ? "it" : "them"}: ${some(r.kept)}`);
    } else if (r.outcome === "gone" && r.from) { skipped++; say(`  ${warn("!")} ${name}  is not in the library any more${where}${dim("  (your copy stays where it is)")}`); }
    else if (r.outcome === "gone") {
      // >>> WHY not "any more" when nothing was installed here: an install asks only for PUBLISHED
      // versions, and the dashboard answers "no such skill" for one that waits for the owner, so a
      // reader cannot learn it exists. "Any more" told the person who had just pushed it that it was
      // deleted (found on 20 Dec 2026 by pushing real skills, then installing one not yet published).
      skipped++;
      say(`  ${warn("!")} ${name}  is not a published skill in the library${where}`);
      say(dim("      A skill sent to the library is installed once the owner publishes it. phd skills list shows what is published."));
    }
    else {
      skipped++;
      say(`  ${bad("✗")} ${name}  skipped${where}: ${printable(r.why ?? "")}`);
      if (r.paths?.length) say(`      ${some(r.paths)}`);
      if (r.way) say(dim(`      ${r.way}.`));
      if (r.force) say(`      ${dim("to replace them with the library's files: add --force")}`);
    }
  }
  return skipped;
}

async function locked(ctx, fn) {
  try { return await withSkillsLock(ctx.env, fn); }
  catch (e) { throw e instanceof SkillsBusy ? new Fail(e.message, { fix: "try again in a moment" }) : e; }
}

/**
 * Skills the person removed here by hand. The update a session start runs never installs one of
 * these again ("install on every computer" is the library owner's wish, not an order to this
 * machine); installing it by hand takes the no back. Only commands typed by hand write this.
 */
function decline(ctx, cfg, { add = [], drop = [] }) {
  const next = [...new Set([...cfg.skillsDeclined.filter((n) => !drop.includes(n)), ...add])].slice(-200);
  if (next.length === cfg.skillsDeclined.length && next.every((n) => cfg.skillsDeclined.includes(n))) return;
  saveConfig({ skillsDeclined: next.length ? next : null }, ctx.env);
}

async function list(ctx) {
  const { api } = signedIn(ctx);
  const [{ skills }, roots] = [await fetchLibrary(api), await rootsFor(ctx)];
  const here = new Map();
  for (const scope of ["user", "project"]) for (const s of installedIn(roots[scope])) here.set(`${s.name}.${scope}`, s.marker);
  if (!skills.length) return say(`\n  The library holds no published skill yet. Add one on the dashboard's Skills page.\n`);
  say("");
  for (const s of skills) {
    const marks = ["user", "project"].map((scope) => {
      const m = here.get(`${s.name}.${scope}`);
      if (!m) return null;
      return m.digest === s.published.digest ? ok(`installed ${SCOPE_WORD[scope]}`) : warn(`installed ${SCOPE_WORD[scope]}, behind (${printable(m.label)})`);
    }).filter(Boolean);
    if (s.autoInstall) marks.push("auto-sync");
    say(`  ${b(printable(s.name))}  ${dim(`${printable(s.published.label ?? "")} · ${bytes(Number(s.bytes) || 0)}`)}${marks.length ? `  ${marks.join(" · ")}` : ""}`);
    const d = printable(s.description ?? "").replace(/\s+/g, " ").trim();
    if (d) say(dim(`      ${d.slice(0, 110)}${d.length > 110 ? "…" : ""}`));
  }
  say(`\n  ${dim("install one:")} phd skills install <name>     ${dim("everything behind:")} phd skills update\n`);
}

async function install(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["all", "project", "lite", "full", "force"] });
  if (args.lite && args.full) throw new Fail("choose --lite or --full, not both");
  const { cfg, api } = signedIn(ctx);
  let wanted = names(args, args.all ? null : "install");
  if (args.all) wanted = (await fetchLibrary(api)).skills.map((s) => s.name);
  if (!wanted.length) return say("  The library holds no published skill yet.");
  const scope = args.project ? "project" : "user";
  const roots = await rootsFor(ctx, { create: scope });
  const mode = args.lite ? "lite" : args.full ? "full" : null;
  const results = await locked(ctx, async (lock) => {
    sweepStaging(roots[scope]);
    const out = [];
    for (const name of wanted) { out.push({ ...(await applySkill({ api, root: roots[scope], name, mode, force: !!args.force })), scope }); lock.touch(); }
    return out;
  });
  say("");
  const skipped = printResults(results);
  if (scope === "user") decline(ctx, cfg, { drop: results.filter((r) => ["installed", "updated", "current"].includes(r.outcome)).map((r) => r.name) });
  await report(ctx, cfg, api, roots.projectRoot);
  if (results.some((r) => r.outcome === "installed" || r.outcome === "updated")) say(`\n  ${dim("Claude Code picks a new skill up in its next session.")}`);
  say("");
  if (skipped) process.exitCode = 1;
}

async function update(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["check", "project", "lite", "full", "force"] });
  if (args.lite && args.full) throw new Fail("choose --lite or --full, not both");
  const { cfg, api } = signedIn(ctx);
  const only = names(args, null);
  const roots = await rootsFor(ctx);
  const scopes = args.project ? ["project"] : ["user", "project"];
  const mode = args.lite ? "lite" : args.full ? "full" : null;
  const todo = [];
  for (const scope of scopes) for (const s of installedIn(roots[scope])) if (!only.length || only.includes(s.name)) todo.push({ scope, name: s.name });
  const unknown = only.filter((n) => !todo.some((t) => t.name === n));
  if (!todo.length && !unknown.length) return say(`\n  No skill from the library is installed here yet.  ${dim("phd skills list")}\n`);
  const run = async (lock) => {
    const out = [];
    for (const t of todo) { out.push({ ...(await applySkill({ api, env: ctx.env, root: roots[t.scope], name: t.name, mode, force: !!args.force, check: !!args.check, install: false })), scope: t.scope }); lock?.touch(); }
    return out;
  };
  const results = args.check ? await run(null) : await locked(ctx, (lock) => { for (const scope of scopes) sweepStaging(roots[scope]); return run(lock); });
  for (const n of unknown) results.push({ name: n, outcome: "absent" });
  say("");
  const skipped = printResults(results, { check: !!args.check });
  if (!args.check) await report(ctx, cfg, api, roots.projectRoot);
  const behind = results.filter((r) => r.pending).length;
  if (args.check && behind) say(`\n  ${plural(behind, "skill")} behind.  ${dim("apply:")} phd skills update`);
  say("");
  if (skipped || (args.check && behind)) process.exitCode = 1;
}

async function remove(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["project", "force"] });
  const wanted = names(args, "remove");
  const { cfg, api } = signedIn(ctx);
  const scope = args.project ? "project" : "user";
  const roots = await rootsFor(ctx);
  const results = await locked(ctx, async () => wanted.map((name) => (roots[scope] ? { ...removeSkill({ root: roots[scope], name, force: !!args.force }), scope } : { name, outcome: "absent", scope })));
  say("");
  const skipped = printResults(results);
  if (scope === "user") decline(ctx, cfg, { add: results.filter((r) => r.outcome === "removed").map((r) => r.name) });
  await report(ctx, cfg, api, roots.projectRoot);
  say("");
  if (skipped) process.exitCode = 1;
}

/** What the update at session start is set to here, and what its last run did. */
function autoLines(ctx, cfg) {
  const often = backgroundSync(ctx.env) ? "when a session starts, and every five minutes by background sync" : "when a session starts";
  const out = [`  ${dim("at session start:")} ${cfg.skillsAuto ? `${ok("on")} ${dim(`— only marked global skills update, ${often}`)}` : `${warn("off")} ${dim("— nothing is updated by itself on this machine  (phd skills auto on)")}`}`];
  const run = readState(ctx.env).skillsRun;
  if (run && typeof run === "object") {
    const list = (a) => (Array.isArray(a) ? a.filter((n) => typeof n === "string").slice(0, 12).map((n) => printable(n)).join(", ") : "");
    const did = [list(run.updated) && `updated ${list(run.updated)}`, list(run.installed) && `installed ${list(run.installed)}`].filter(Boolean).join(" · ");
    out.push(`  ${dim("last run by itself:")} ${ago(run.at)}${did ? ` — ${did}` : ""}`);
    for (const k of Array.isArray(run.skipped) ? run.skipped.slice(0, 12) : []) if (k && typeof k.name === "string") out.push(`      ${warn("left alone:")} ${printable(k.name)} ${dim(`— ${printable(String(k.why ?? ""))}`)}`);
    if (typeof run.error === "string" && run.error) out.push(`      ${bad("stopped:")} ${printable(run.error)}`);
  }
  if (cfg.skillsDeclined.length) out.push(`  ${dim(`not installed by itself here, because you removed ${cfg.skillsDeclined.length === 1 ? "it" : "them"}:`)} ${cfg.skillsDeclined.slice(0, 12).map((n) => printable(n)).join(", ")}`);
  return out;
}

/** Sync selected skills on demand or from the signed-in receiver, without uploading files. */
export async function syncSelected(ctx, { background = false } = {}) {
  const { cfg, api } = signedIn(ctx);
  if (background && (!cfg.skillsAuto || !cfg.deviceId || cfg.sources.token !== "config")) return;
  const device = background ? cfg : await withDevice(ctx, cfg, api);
  const result = await locked(ctx, async () => {
    const fresh = loadConfig({ env: ctx.env, cwd: ctx.cwd });
    if (device.token !== fresh.token || device.url !== fresh.url || (background && !fresh.skillsAuto)) return;
    const projectRoots = knownLinks(readState(ctx.env), fresh, ctx.env).map(l => l.root);
    let run;
    try {
      run = await autoUpdate({ api, env: ctx.env, deviceId: fresh.deviceId, projectRoots, declined: fresh.skillsDeclined });
    } catch (e) {
      run = { updated: [], installed: [], skipped: [], error: String(e?.message ?? e).slice(0, 200) };
    }
    updateState(s => { s.skillsRun = { ...run, at: new Date().toISOString(), skipped: run.skipped.slice(0, 50) }; }, ctx.env);
    return run;
  });
  if (background || !result) return;
  say(`Marked global skills · ${result.installed.length} installed · ${result.updated.length} updated · ${result.skipped.length} skipped`);
  for (const skip of result.skipped) say(`  ${printable(skip.name)} — ${printable(skip.why)}`);
  if (result.error) throw new Fail(printable(result.error));
  if (result.skipped.length) process.exitCode = 1;
}

/**
 * `phd skills sync <name>…`: one skill, the same here and in the library, whichever side is newer.
 * lib/skillsSync.mjs decides and does it; this asks the one question a person can be asked, and says
 * what happened.
 *
 * >>> RULE: only with a NAME does this send anything. `phd skills sync` alone downloads the marked
 * skills, and the receiver runs that by itself: it must never put a file of this computer online.
 */
async function syncNamed(given, args, ctx) {
  const wanted = [...new Set(given.map((g) => skillNamed(g, ctx)))];
  const note = shortNote(args), check = !!args.check;
  const { cfg, api } = signedIn(ctx);
  const roots = await rootsFor(ctx, { create: check ? null : "user" });
  const root = roots.user ?? path.join(claudeDir(ctx.env), "skills");
  const line = skillProgress();
  const once = async (name, add) => {
    const go = () => syncSkill({ api, env: ctx.env, root, name, note, check, add, remove: !!args.delete, onProgress: (e) => line.show({ ...e, name }) });
    try { return await (check ? go() : locked(ctx, () => { sweepStaging(root); return go(); })); } finally { line.clear(); }
  };
  const results = [];
  say("");
  for (const name of wanted) {
    let r = await once(name, !!args.add);
    // >>> the question is asked with the lock given back: a person may take their time. Their yes covers the files it
    // named, not one that appeared while it was open (#card1559)
    if (r.outcome === "added" && !check && interactive() && await sendToo(r)) r = await once(name, asKeys(r.own));
    printSynced(r, path.join(root, name));
    results.push(r);
  }
  const settled = (r) => ["same", "installed", "updated", "restored", "sent", "waiting"].includes(r.outcome);
  if (!check) {
    decline(ctx, cfg, { drop: results.filter(settled).map((r) => r.name) });
    await report(ctx, cfg, api, roots.projectRoot);
    if (results.some((r) => ["installed", "updated", "restored"].includes(r.outcome))) say(`\n  ${dim("Claude Code picks up a new or changed skill in its next session.")}`);
  }
  say("");
  if (results.some((r) => r.pending || !settled(r))) process.exitCode = 1;
}

/** The skill a person means: its name, or the path of its folder in `~/.claude/skills`. */
function skillNamed(given, ctx) {
  let name = given;
  if (/[\\/]/.test(given)) {
    const folder = path.resolve(ctx.cwd, given), skillsDir = path.join(claudeDir(ctx.env), "skills");
    if (![skillsDir, skillsRoot("user", { env: ctx.env })].includes(path.dirname(folder))) {
      throw new Fail(`${printable(folder)} is not a skill in ${printable(skillsDir)}, where Claude Code looks for your own skills`, { fix: "phd skills push <folder>     (send a folder from anywhere to the library)" });
    }
    name = path.basename(folder);
  }
  const c = checkSkillName(name);
  if (!c.ok) throw new Fail(`${JSON.stringify(printable(name).slice(0, 80))} is not a skill name. ${c.message}`, { fix: "phd skills list" });
  return c.name;
}

async function sendToo(r) {
  printYours(r, `  ${b(printable(r.name))}  `);
  return /^y(es)?$/i.test(await ask(`  Send ${r.own.length === 1 ? "it" : "them"} too? [y/N] `, { stopped: `${printable(r.name)} was not changed` }));      // skills named before it can be done already
}

/**
 * The files that need a word before they go, in the stop and in the question alike. >>> RULE: a yes for one at the place of a
 * file in the cloud replaces the skill's own. That is said before the yes, never only after it (#card1561).
 */
function printYours(r, start) {
  const cloud = r.ownAtCloud, own = r.own.filter((p) => !cloud.includes(p));
  say(`${start}${plural(r.own.length, "file")} here ${r.own.length === 1 ? "is" : "are"} ${cloud.length ? "your own, not the skill's" : "not part of the skill in the library"}`);
  if (own.length) say(`      not part of it: ${some(own)}`);
  const keys = r.own.filter(isNeverRead);
  if (keys.length) say(`      ${warn("!")} a key or password may be in: ${some(keys)}`);
  if (cloud.length) say(`      the skill has another file of that name, which this small install left in the cloud, and yours would take its place: ${some(cloud)}`);
}

/**
 * What every answer names, whatever else it says: the person's own files that stay here, the files of a waiting version
 * that are not here, and a version from here that waits and is not what this folder holds. >>> RULE: what is named here
 * is what a later `--add` sends (`rememberTold`), so no file of theirs is left out of these lines.
 */
function printStays(r) {
  const it = (n) => (n === 1 ? "it" : "them"), cloud = r.ownAtCloud ?? [], own = (r.own ?? []).filter((p) => !cloud.includes(p));
  if (own.length) say(dim(`      only here, not part of the skill: ${some(own)}\n      send ${it(own.length)} too: phd skills sync ${r.name} --add`));
  if (cloud.length) say(dim(`      your own ${cloud.length === 1 ? "file" : "files"}, not sent: ${some(cloud)}. The skill has another file of that name, which this small install left in the cloud.\n      see the skill's: move yours away, then phd skills fetch ${r.name} <path>     send yours in its place: phd skills sync ${r.name} --add`));
  if (r.gone?.length) say(dim(`      not here, and still in the version that waits: ${some(r.gone)}\n      take ${it(r.gone.length)} out of the skill: phd skills sync ${r.name} --delete`));
  if (r.stillWaits) say(`      ${warn("!")} ${printable(r.stillWaits.label)}, sent from here before, still waits for the owner, and it is different: ${some(r.stillWaits.paths)}\n        ${dim(`if it should not be published, the owner presses Reject on the dashboard's Skills page`)}`);
}

/** Somebody else's versions that wait beside this folder's own. */
function printAlsoWaiting(r) {
  if (!r.alsoWaiting?.length) return;
  const one = r.alsoWaiting.length === 1;
  say(`      ${warn("!")} ${r.alsoWaiting.map((v) => printable(v)).join(", ")}, sent from somewhere else, ${one ? "waits" : "wait"} for the owner too. This one does not hold ${one ? "its" : "their"} changes: look at both before one is published.`);
}

/** One result of `phd skills sync <name>`, in words. A stop names the files of each side and both ways on. */
function printSynced(r, folder) {
  const name = b(printable(r.name)), to = printable(r.to ?? ""), label = printable(r.label ?? "");
  const push = `phd skills push ${/\s/.test(folder) ? JSON.stringify(folder) : folder}`;
  const list = (what, paths) => { if (paths?.length) say(`      ${what}${some(paths)}`); };
  const back = () => list(r.pending ? "would put back, missing here: " : "put back, missing here: ", r.restored);
  switch (r.outcome) {
    case "installed": case "updated":
      printResults([r], { check: !!r.pending });
      back();
      if (r.again) say(`      ${warn("!")} nothing was sent: this run brought the library's version. Run it again to send yours.`);
      return printStays(r);
    case "same":
      say(`  ${ok("✓")} ${name}  the same here and in the library ${dim(to)}`);
      return printStays(r);
    case "restored":
      say(`  ${r.pending ? warn("○") : ok("✓")} ${name}  ${dim(to)}  ${r.pending ? "would put back" : "put back"} ${plural(r.paths.length, "missing file")}: ${some(r.paths)}`);
      say(dim(`      to take ${r.paths.length === 1 ? "it" : "them"} out of the skill instead: delete ${r.paths.length === 1 ? "it" : "them"} again, then phd skills sync ${r.name} --delete`));
      return printStays(r);
    case "waiting":
      say(`  ${warn("○")} ${name}  sent already ${dim(label)}. It waits for the owner, who publishes it on the dashboard's ${b("Skills")} page.`);
      printAlsoWaiting(r);
      return printStays(r);
    case "sent": {
      const what = r.isNew ? `${plural(r.files, "file")}, ${bytes(r.bytes)}` : [r.changed.length && `${r.changed.length} changed`, r.added.length && `${r.added.length} added`, r.removed.length && `${r.removed.length} removed`].filter(Boolean).join(", ");
      say(`  ${r.pending ? warn("○") : ok("✓")} ${name}  ${r.pending ? `would be sent as a ${r.isNew ? "new skill" : "new version"}` : `sent ${label}`}  ${dim(what)}${r.pending ? dim("  (nothing was sent: --check)") : dim(`  ${movedText(r)}`)}`);
      // The first upload takes the whole folder, so its files are named: a private one among them is seen, with --check before it goes.
      if (r.isNew) list("files: ", r.added);
      else { list("changed: ", r.changed); list("added: ", r.added); list("removed: ", r.removed); }
      list("in place of the skill's own file, which was in the cloud: ", r.replaced);
      if (r.undone) list(`no longer as in ${printable(r.undone.label)}: `, r.undone.paths);
      back();
      if (r.leftOut.length) say(dim(`      left out: ${some(r.leftOut.map((s) => `${s.path} (${s.why})`))}`));
      printStays(r);
      printAlsoWaiting(r);
      if (r.pending) return;
      if (r.published) return say(dim("      Published: other computers get it at their next update."));
      say(`  ${warn("○")} It is an update request now. The owner opens ${b("Skills")} on the dashboard and publishes it there.`);
      if (r.flags.length) say(dim(`      it will point out: ${flagText(r.flags)}`));
      return say(dim("      Until then only this computer has the change."));
    }
    case "added":
      printYours(r, `  ${bad("✗")} ${name}  nothing was sent: `);
      return say(`      ${dim(`send ${r.own.length === 1 ? "it" : "them"} too:`)} phd skills sync ${r.name} --add${r.leaving.length ? " --delete" : ""}     ${dim(`or move ${r.own.length === 1 ? "it" : "them"} out of the folder and run this again`)}`);
    case "both":
      say(`  ${bad("✗")} ${name}  changed here AND in the library since ${printable(r.from)}, so nothing was touched`);
      list("changed here: ", r.here.changed); list("missing here: ", r.here.missing); list("only here: ", r.here.added);
      list(`changed in ${to}: `, r.there.changed); list(`new in ${to}: `, r.there.added); list(`renamed in ${to}: `, r.there.renamed); list(`gone in ${to}: `, r.there.missing);
      return printWays(r, push, `phd skills update ${r.name} --force     ${dim("(replaces what you changed: copy the folder first)")}`);
    case "unknown":
      say(`  ${bad("✗")} ${name}  differs from the library's ${to}, and phd cannot tell which one is newer, so nothing was touched`);
      list("different: ", r.changed); list("only here: ", r.added); list("only in the library: ", r.missing);
      return printWays(r, push, `move the folder somewhere else, then phd skills install ${r.name}`);
    case "unused":
      say(`  ${warn("!")} ${name}  the library has exactly these files as ${label}, and the owner did not choose them${r.to ? `. ${to} is in use` : ""}.`);
      say(dim(`      They can still publish ${label} on the Skills page.`));
      return printStays(r);
    case "gone":
      say(`  ${warn("!")} ${name}  is not in the library any more. Your copy ${dim(`(${printable(r.from)})`)} stays where it is.`);
      // >>> WHY not "send it again": the dashboard keeps the name of a deleted skill for 30 days and refuses it until then
      say(`      ${dim("bring it back:")} within 30 days the owner opens ${b("Skills")} on the dashboard, then Deleted, and presses Restore. Then run this again.`);
      return say(`      ${dim("after that:")}    ${push}     ${dim("(sends your copy as a new skill)")}`);
    case "nowhere":
      say(`  ${bad("✗")} ${name}  is neither in ${printable(path.dirname(folder))} nor published in the library`);
      return say(dim("      A skill that waits for the owner can be installed once it is published. phd skills list shows what is."));
    default:
      say(`  ${bad("✗")} ${name}  ${printable(r.why ?? "")}`);
      for (const reason of (r.reasons ?? []).slice(0, 8)) say(`      - ${printable(reason).replace(/\s+/g, " ").slice(0, 300)}`);
      list("", r.paths);
      list("put back before that, missing here: ", r.restored);
      if (r.way) say(dim(`      ${r.way}.`));
  }
}

/** Both ways on, after a stop that touched nothing. */
function printWays(r, push, theirs) {
  say(`      ${dim("keep yours:")}         ${push}     ${dim(`(the whole folder, also files only here, becomes a new version; ${printable(r.to)} stays in its history)`)}`);
  say(`      ${dim("take the library's:")} ${theirs}`);
}

async function auto(argv, ctx) {
  const args = parseArgs(argv, {});
  const want = args._[1];
  if (want !== undefined && want !== "on" && want !== "off") throw new Fail(`phd skills auto takes on or off, not ${JSON.stringify(printable(String(want)).slice(0, 40))}`, { fix: "phd skills auto off" });
  if (want) saveConfig({ skillsAuto: want === "off" ? false : null }, ctx.env);
  if (want === "on") {
    const cfg = loadConfig({ env: ctx.env, cwd: ctx.cwd });
    startReceiver(ctx.env, cfg);         // it had ended if skills were all it could look for
  }
  say("");
  for (const line of autoLines(ctx, loadConfig({ env: ctx.env, cwd: ctx.cwd }))) say(line);
  if (want === "off") say(dim("\n  Update by hand whenever you like: phd skills update"));
  say("");
}

async function status(ctx) {
  const { cfg, api } = signedIn(ctx);
  const roots = await rootsFor(ctx);
  const installed = ["user", "project"].flatMap((scope) => installedIn(roots[scope]).map((s) => ({ ...s, scope })));
  const tail = () => { for (const line of autoLines(ctx, cfg)) say(line); say(""); };
  if (!installed.length) { say(`\n  No skill from the library is installed here yet.  ${dim("phd skills list")}\n`); return tail(); }
  const { skills } = await fetchLibrary(api);
  const lib = new Map(skills.map((s) => [s.name, s]));
  let behind = 0;
  say("");
  for (const s of installed) {
    const now = lib.get(s.name);
    const { changed, missing } = localState(s.dir, s.marker);
    const state = !now ? warn("not in the library any more") : now.published.digest === s.marker.digest ? ok("up to date") : warn(`behind: ${printable(s.marker.label)} → ${printable(now.published.label ?? "")}`);
    if (now && now.published.digest !== s.marker.digest) behind++;
    say(`  ${b(printable(s.name))}  ${state}  ${dim(`${SCOPE_WORD[s.scope]}${s.marker.lite ? " · lite" : ""} · ${plural(Object.keys(s.marker.files).length, "file")}`)}`);
    if (changed.length) say(`      ${warn("changed by you:")} ${some(changed)}`);
    const removal = missing.length ? await removalNow(api, ctx.env, s.dir, s.marker) : null, left = asKeys(removal?.dropped);
    const lost = missing.filter((p) => !left.has(skillPathKey(p))), out = removal?.waits ? missing.filter((p) => left.has(skillPathKey(p))) : [];
    if (lost.length) say(dim(`      missing here (the next update puts ${lost.length === 1 ? "it" : "them"} back): ${some(lost)}`));
    // --force replaces what was changed here too, so it is no advice beside an edit
    if (out.length) say(dim(`      taken out of the skill here, and not decided yet: ${some(out)}${changed.length ? "" : `\n      have ${out.length === 1 ? "it" : "them"} back: phd skills update ${s.name} --force`}`));
  }
  say(behind ? `\n  ${plural(behind, "skill")} behind.  ${dim("update:")} phd skills update\n` : "");
  tail();
}

/**
 * `phd skills fetch <name> [<path>…]` — a lite install leaves large files in the cloud; this brings
 * the named ones here and they STAY across updates. With no path: which files are in the cloud.
 */
async function fetchCmd(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["project", "force"] });
  const [, name, ...paths] = args._;
  if (!name) throw new Fail("name the skill", { fix: "phd skills fetch <name>            which of its files are in the cloud\n       phd skills fetch <name> <path>     bring one here" });
  const c = checkSkillName(name);
  if (!c.ok) throw new Fail(`${JSON.stringify(printable(name).slice(0, 80))} is not a skill name. ${c.message}`, { fix: "phd skills list" });
  const { api } = signedIn(ctx);
  const scope = args.project ? "project" : "user";
  const roots = await rootsFor(ctx);
  const r = roots[scope] ? await locked(ctx, () => { sweepStaging(roots[scope]); return fetchFiles({ api, root: roots[scope], name, paths, force: !!args.force }); }) : { name, outcome: "absent" };
  const title = b(printable(name));
  say("");
  if (r.outcome === "absent") { say(`  ${dim("·")} ${title}  is not installed ${SCOPE_WORD[scope]}  ${dim(scope === "user" ? "(in this repository: add --project)" : "(for you: leave --project out)")}\n`); process.exitCode = 1; return; }
  if (r.outcome === "gone") { say(`  ${warn("!")} ${title}  is not in the library any more ${dim("(your copy stays where it is)")}\n`); process.exitCode = 1; return; }
  if (r.outcome === "skipped") { say(`  ${bad("✗")} ${title}  ${printable(r.why ?? "")}${r.way ? dim(`\n      ${r.way}.`) : ""}\n`); process.exitCode = 1; return; }
  if (r.outcome === "listed") {
    if (!r.cloud.length) return say(`  ${ok("✓")} ${title}  ${dim(printable(r.label))}  every file is on this machine\n`);
    say(`  ${title}  ${dim(printable(r.label))}  ${plural(r.cloud.length, "file")} left in the cloud ${dim(`(${bytes(r.cloud.reduce((n, f) => n + f.size, 0))})`)}`);
    for (const f of r.cloud.slice(0, 40)) say(`      ${printable(f.path)}  ${dim(bytes(f.size))}`);
    if (r.cloud.length > 40) say(dim(`      and ${r.cloud.length - 40} more`));
    return say(dim(`\n  bring one here: phd skills fetch ${printable(name)} <path>      all of them: phd skills install ${printable(name)} --full\n`));
  }
  let skipped = 0;
  for (const f of r.files) {
    if (f.outcome === "fetched") say(`  ${ok("✓")} ${title}  ${printable(f.path)}  ${dim(bytes(f.size))}`);
    else if (f.outcome === "here") say(`  ${ok("✓")} ${title}  ${printable(f.path)}  ${dim("already here")}`);
    else { skipped++; say(`  ${bad("✗")} ${title}  ${printable(f.path)}  ${printable(f.why ?? "")}`); }
  }
  if (r.files.some((f) => f.outcome !== "skipped")) say(dim("\n  It stays on this machine: an update keeps it current."));
  say("");
  if (skipped) process.exitCode = 1;
}

/**
 * A refusal with its reasons, one per line (at most 8 of 300 characters). Reasons may be the
 * dashboard's text, so each goes through `printable`: no escape reaches the terminal.
 */
function withReasons(head, reasons) {
  const list = reasons.filter((x) => typeof x === "string" && x.trim());
  const shown = list.slice(0, 8).map((x) => `\n         - ${printable(x).replace(/\s+/g, " ").slice(0, 300)}`).join("");
  return `${printable(head).slice(0, 400)}${shown}${list.length > 8 ? `\n         and ${list.length - 8} more` : ""}`;
}

/** `--note`: what a version says about itself. */
function shortNote(args) {
  const note = typeof args.note === "string" ? args.note.trim() : "";
  if (note.length > 200 || /[\r\n]/.test(note)) throw new Fail("--note is one short line, 200 characters at most");
  return note;
}

/** How much of a version had to travel. */
const movedText = (r) => (r.sent ? `${plural(r.sent, "file")} sent (${bytes(r.sentBytes)})${r.reused ? `, ${r.reused} already in the library` : ""}` : "no file had to be sent: the library already holds every one");

/** What a refused push says, with the paths it is about (at most 12 printed) and what to do. */
function refusal(e) {
  if (!(e instanceof PushRefused) && !(e instanceof Refused)) return e;
  const shown = e.paths.slice(0, 12).map((p) => `\n         ${printable(p).slice(0, 200)}`).join("");
  return new Fail(`${e.message}${shown}${e.paths.length > 12 ? `\n         and ${e.paths.length - 12} more` : ""}${e.way ? `\n         ${e.way}.` : ""}`);
}

/**
 * `phd skills push <folder>` — a folder on this machine becomes a version in the library.
 * >>> Only the files the library does not hold yet are sent (it knows files by their SHA-256), so a
 * second push of a large skill with one changed file sends that one file.
 * >>> A version sent with a token WAITS for a person's look on the dashboard; this says so.
 */
async function push(argv, ctx) {
  const args = parseArgs(argv, { string: ["name", "note"], boolean: ["check", "keep", "delete", "add"] });
  const folder = args._[1];
  if (args.keep && args.delete) throw new Fail("choose --keep or --delete, not both");
  if (!folder || args._.length > 2) throw new Fail("name ONE folder to send — the folder that holds SKILL.md", { fix: "phd skills push ./my-skill" });
  const note = shortNote(args);
  let read, name;
  try {
    read = readFolder(path.resolve(ctx.cwd, folder));
    name = pushName({ given: typeof args.name === "string" ? args.name : null, skillMd: read.skillMd, root: read.root });
  } catch (e) { throw refusal(e); }

  say(`\n  ${b(printable(name))}  ${dim(`${plural(read.files.length, "file")}, ${bytes(read.bytes)}  ·  ${printable(read.root)}`)}`);
  if (read.skipped.length) {
    say(dim(`  left out (${read.skipped.length}):`));
    for (const s of read.skipped.slice(0, 10)) say(dim(`      ${printable(s.path).slice(0, 160)}  — ${s.why}`));
    if (read.skipped.length > 10) say(dim(`      and ${read.skipped.length - 10} more`));
  }
  // the dashboard reads SKILL.md only after every file arrived: what it would refuse stops here, first
  const problems = skillMdProblems({ name, skillMd: read.skillMd, size: read.files.find((f) => f.path === "SKILL.md")?.size ?? 0 });
  if (problems.length) throw new Fail(withReasons(`SKILL.md would not be accepted, so nothing was sent. The reasons say what to change.`, problems));
  const keys = args.add ? [] : read.files.map((f) => f.path).filter(isNeverRead);
  if (args.check) {
    if (keys.length) say(`  ${warn("!")} a key or password may be in: ${some(keys)}\n      ${dim("a new or changed one goes only with --add")}`);
    return say(`\n  ${warn("○")} Nothing was sent ${dim("(--check)")}. Without it, these files become a new version of ${b(printable(name))}.\n`);
  }

  const { api } = signedIn(ctx);
  // a line of progress for a person at a terminal; a script's output stays as it is
  const line = skillProgress();
  let r, against;
  try {
    against = await againstPublished({ api, name, root: read.root, files: read.files, keep: !!args.keep, remove: !!args.delete, add: !!args.add });
    const files = [...read.files, ...against.kept];
    rememberTrying(ctx.env, read.root, { library: api.url, name }, { digest: manifestDigest(name, files), brought: against.brought, dropped: against.dropped });
    r = await pushSkill({ api, name, note, files, onProgress: (p) => line.show({ step: "send", ...p }) });
  } catch (e) {
    line.clear();
    if (e instanceof ApiError && e.code === "sha_mismatch") throw refusal(new PushRefused(MOVED.why, [], MOVED.way));
    // the dashboard's own words for a refusal (SKILL.md breaks a rule, the library is full, …)
    // >>> WHY the reasons are printed too: a refused SKILL.md answers "The reasons say what to
    // change." and puts every reason in `reasons`. Printing only the first sentence left the person
    // with no reason at all (found on 20 Dec 2026, pushing 18 skills whose descriptions were too long).
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && ![401, 403].includes(e.status) && typeof e.body?.error === "string") {
      throw new Fail(withReasons(e.body.error, Array.isArray(e.body.reasons) ? e.body.reasons : []));
    }
    throw refusal(e);
  }
  line.clear();
  rememberSent(ctx.env, read.root, { library: api.url, name, digest: r.digest, label: r.label, seq: r.seq, brought: against.brought, dropped: against.dropped });
  if (against.kept.length) say(`  ${plural(against.kept.length, "large file")} stay${against.kept.length === 1 ? "s" : ""} in the skill, though not in this folder: ${some(against.kept.map((f) => f.path))}`);
  if (against.dropped.length) say(`  ${warn("!")} not in this folder, so this version is without: ${some(against.dropped)}`);

  const label = r.label ? ` ${printable(r.label)}` : "";
  const moved = movedText(r);
  if (r.unchanged) {
    say(`\n  ${ok("✓")} The library already holds exactly this folder${label ? ` as${label}` : ""}. Nothing was sent.`);
    say(r.state === "pending" ? `  ${warn("○")} It still waits for the owner, who publishes it on the dashboard's ${b("Skills")} page.\n` : r.state === "unused" ? dim("      The owner chose another version since. They can publish this one on the Skills page.\n") : "");
  } else if (r.state === "published") say(`\n  ${ok("✓")} Published${label}  ${dim(moved)}\n  ${dim("Claude loads it from now on; computers that installed it update at their next session start.")}\n`);
  else {
    say(`\n  ${ok("✓")} Sent${label}  ${dim(moved)}`);
    // It is an update request: only the workspace's owner publishes, whoever's token sent it.
    say(`  ${warn("○")} It is an update request now. The owner opens ${b("Skills")} on the dashboard and publishes it there.`);
    if (r.flags.length) say(dim(`      it will point out: ${flagText(r.flags)}`));
    say(dim("      Until then nothing changes for Claude or for any computer.\n"));
  }
}

// ---------------------------------------------------------------- which stack, which guides

/**
 * Where the PhD Engineer skill's own folders are read from: the copy `phd setup` installed when
 * there is one (that is the copy Claude Code reads), and this package otherwise.
 */
function skillHome(env) {
  const installed = installedSkillDir(env);
  try { if (existsSync(path.join(installed, "SKILL.md")) && statSync(path.join(installed, "SKILL.md")).isFile()) return installed; } catch { /* not installed */ }
  return PACKAGE_ROOT;
}

/**
 * `phd skills which [--json]` — what is this folder built on, and which guides should be read
 * before writing code in it?
 *
 * >>> WHY it needs no dashboard and no sign-in: it is the answer Claude needs in a folder that is
 * not linked to anything. It reads the folder (lib/stacks.mjs, at most two levels down) and the
 * package's own stack table, and sends nothing anywhere.
 * >>> RULE: every string that came from the project (a dependency name, a version, a file path)
 * is printed through `printable()`, and `--json` goes through `terminalJson()`. A cloned repository
 * chooses those strings; it must not get to move the cursor or hide text in this terminal.
 *
 * → the result it printed (the tests read it).
 */
async function which(argv, ctx) {
  const args = parseArgs(argv.slice(1), { boolean: ["json"] });
  if (args._.length) throw new Fail("phd skills which reads the folder you are in; it takes no name.", { fix: "phd skills which [--json]" });
  const root = await detectRoot(ctx.cwd);
  const found = await detectProjectStacks(root);
  const registry = loadRegistry();
  const home = skillHome(ctx.env);
  const paths = skillPaths(found.skills, home, { env: ctx.env, registry });
  const guides = found.skills.map((name) => {
    const family = Object.hasOwn(registry.skills, name) ? registry.skills[name].family : null;
    return { name, family, builtin: family === "builtin", path: paths.get(name) ?? null };
  });
  const result = {
    root,
    framework: found.framework,
    stacks: found.stacks,
    skills: guides,
    unsupported: found.unsupported,
    cautions: found.cautions,
    skillFolder: home,
    scanned: found.scanned,
  };
  if (args.json) { say(terminalJson(result)); return result; }

  say(`\n  ${b(printable(root))}`);
  if (!found.stacks.length) {
    say(`  ${dim(`No stack recognised here (${plural(found.scanned.read, "file")} read). Nothing was sent anywhere.`)}\n`);
    return result;
  }
  const row = registry.stacks.find((x) => x.id === found.framework);
  say(`  Built on:  ${b(row ? row.label : found.framework)} ${dim(`(${found.framework})`)}`);
  say(`  Detected:  ${found.stacks.map((s) => `${printable(s.label)}${s.evidence.length ? dim(` (${printable(s.evidence[0])})`) : ""}`).join(" · ")}`);

  const ready = guides.filter((g) => g.path !== null || g.builtin);
  const missing = guides.filter((g) => g.path === null && !g.builtin);
  const width = Math.max(0, ...guides.map((g) => g.name.length)) + 2;
  if (ready.length) {
    say(`\n  ${b("Read before writing code here:")}`);
    for (const g of ready) say(`    ${g.name.padEnd(width)}${g.builtin ? dim(`built into Claude Code: /${g.name}`) : printable(g.path)}`);
  }
  if (missing.length) {
    say(`\n  ${warn("No guide file yet")} ${dim("(named for this stack and not written, or not in this copy: check versions against the official docs yourself)")}`);
    say(`    ${missing.map((g) => g.name).join(", ")}`);
  }
  if (found.unsupported.length) {
    say(`\n  ${b("No guide of its own:")}`);
    for (const u of found.unsupported) say(`    ${printable(u.label)}${u.nearest.length ? dim(`  nearest: ${u.nearest.join(", ")}`) : ""}`);
  }
  for (const c of found.cautions) say(`\n  ${warn("Caution:")} ${printable(c)}`);
  say("");
  return result;
}

export async function skills(argv, ctx) {
  const sub = argv[0] ?? "list";
  switch (sub) {
    case "list": case "ls": parseArgs(argv.slice(1), {}); return list(ctx);
    case "install": case "download": case "add": return install(argv, ctx);
    case "update": case "upgrade": return update(argv, ctx);
    case "remove": case "rm": case "uninstall": return remove(argv, ctx);
    case "status": parseArgs(argv.slice(1), {}); return status(ctx);
    case "sync": {
      const args = parseArgs(argv.slice(1), { string: ["note"], boolean: ["check", "add", "delete"] });
      if (args._.length) return syncNamed(args._, args, ctx);
      if (Object.keys(args).length > 1) throw new Fail("name the skill these options are for", { fix: "phd skills sync <name> [--check] [--note \"…\"] [--add] [--delete]\n       phd skills sync                (download the skills marked for auto-sync)" });
      return syncSelected(ctx);
    }
    case "auto": return auto(argv, ctx);
    case "push": case "upload": case "publish": return push(argv, ctx);
    case "fetch": case "get": return fetchCmd(argv, ctx);
    case "which": return which(argv, ctx);
    default: throw new Fail(`unknown: phd skills ${printable(sub).slice(0, 40)}`, { fix: USAGE });
  }
}
