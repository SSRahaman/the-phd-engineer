/**
 * `phd skills …` — the dashboard's skills library on this machine.
 *
 *   phd skills [list]                         the library, and what is installed here
 *   phd skills install <name>… | --all        [--project] [--lite | --full] [--force]
 *   phd skills update [<name>…] [--check]     every installed skill → its published version
 *   phd skills remove <name>…                 [--project] [--force]
 *   phd skills status                         what is behind, what you changed locally
 *
 * Thin: flags in, lib/skillsLibrary.mjs does the work, words out. Every name, label and
 * description printed here came from the dashboard and goes through `printable()`.
 *
 * >>> RULE: a skill that cannot be touched (your own folder, your own edits, a link in the way) is
 * SKIPPED with the reason, the others still run, and the exit code is 1 — a script can tell, and
 * nothing of the person's is ever replaced to make a command "succeed".
 */
import { parseArgs } from "../args.mjs";
import { b, bad, bytes, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { lockDir } from "../paths.mjs";
import { detectRoot, knownLinks } from "../project.mjs";
import { applySkill, everyInstall, fetchLibrary, installedIn, localState, removeSkill, reportInstalls, skillsRoot, sweepStaging } from "../skillsLibrary.mjs";
import { checkSkillName } from "../skillPaths.mjs";
import { readState } from "../state.mjs";
import { waitLock } from "../lock.mjs";
import path from "node:path";
import { signedIn, withDevice } from "./context.mjs";

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const SCOPE_WORD = { user: "for you", project: "in this project" };
const USAGE = "phd skills list | install <name>… | update [<name>…] | remove <name>… | status";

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
    const projectRoots = [projectRoot, ...knownLinks(readState(ctx.env), fresh).map((l) => l.root)];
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

/** One line per result; → how many were skipped. */
function printResults(results, { check = false } = {}) {
  let skipped = 0;
  for (const r of results) {
    const name = b(printable(r.name));
    const where = r.scope ? dim(`  (${SCOPE_WORD[r.scope]})`) : "";
    const size = r.written ? `${plural(r.written, "file")}, ${bytes(r.bytes ?? 0)}` : "";
    const extra = [size, r.removed ? `${plural(r.removed, "file")} removed` : "", r.cloud ? `${plural(r.cloud, "large file")} left in the cloud` : ""].filter(Boolean).join(" · ");
    if (r.outcome === "installed") say(`  ${check ? warn("○") : ok("✓")} ${name}  ${check ? "would be installed" : "installed"} ${dim(printable(r.to ?? ""))}${where}${extra ? dim(`  ${extra}`) : ""}`);
    else if (r.outcome === "updated") say(`  ${check ? warn("○") : ok("✓")} ${name}  ${dim(printable(r.from ?? ""))} → ${printable(r.to ?? "")}${check ? dim("  (not applied: --check)") : ""}${where}${extra ? dim(`  ${extra}`) : ""}`);
    else if (r.outcome === "current") say(`  ${ok("✓")} ${name}  up to date ${dim(printable(r.to ?? ""))}${where}`);
    else if (r.outcome === "absent") say(`  ${dim("·")} ${name}  is not installed${where}`);
    else if (r.outcome === "removed") {
      say(`  ${ok("✓")} ${name}  removed${where}${!r.kept?.length && !r.folderGone ? dim("  (the folder stays: it holds files of your own)") : ""}`);
      if (r.kept?.length) say(`      kept, because you changed ${r.kept.length === 1 ? "it" : "them"}: ${r.kept.slice(0, 8).map((p) => printable(p)).join(", ")}${r.kept.length > 8 ? ` and ${r.kept.length - 8} more` : ""}`);
    } else if (r.outcome === "gone") { skipped++; say(`  ${warn("!")} ${name}  is not in the library any more${where}${r.from ? dim("  (your copy stays where it is)") : ""}`); }
    else {
      skipped++;
      say(`  ${bad("✗")} ${name}  skipped${where}: ${printable(r.why ?? "")}`);
      if (r.paths?.length) say(`      ${r.paths.slice(0, 8).map((p) => printable(p)).join(", ")}${r.paths.length > 8 ? ` and ${r.paths.length - 8} more` : ""}\n      ${dim("to replace them with the library's files: add --force")}`);
    }
  }
  return skipped;
}

async function locked(ctx, fn) {
  // an update started by a session hook and one typed by hand must not write the same folder at once
  const lock = await waitLock(path.join(lockDir(ctx.env), "skills.lock"), { staleMs: 15 * 60_000, waitMs: 30_000 });
  if (!lock) throw new Fail("another phd is installing or updating skills right now", { fix: "try again in a moment" });
  try { return await fn(lock); } finally { lock.release(); }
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
    for (const t of todo) { out.push({ ...(await applySkill({ api, root: roots[t.scope], name: t.name, mode, force: !!args.force, check: !!args.check, install: false })), scope: t.scope }); lock?.touch(); }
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
  await report(ctx, cfg, api, roots.projectRoot);
  say("");
  if (skipped) process.exitCode = 1;
}

async function status(ctx) {
  const { api } = signedIn(ctx);
  const roots = await rootsFor(ctx);
  const installed = ["user", "project"].flatMap((scope) => installedIn(roots[scope]).map((s) => ({ ...s, scope })));
  if (!installed.length) return say(`\n  No skill from the library is installed here yet.  ${dim("phd skills list")}\n`);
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
    if (changed.length) say(`      ${warn("changed by you:")} ${changed.slice(0, 8).map((p) => printable(p)).join(", ")}${changed.length > 8 ? ` and ${changed.length - 8} more` : ""}`);
    if (missing.length) say(dim(`      missing here (the next update puts ${missing.length === 1 ? "it" : "them"} back): ${missing.slice(0, 8).map((p) => printable(p)).join(", ")}`));
  }
  say(behind ? `\n  ${plural(behind, "skill")} behind.  ${dim("update:")} phd skills update\n` : "");
}

export async function skills(argv, ctx) {
  const sub = argv[0] ?? "list";
  switch (sub) {
    case "list": case "ls": parseArgs(argv.slice(1), {}); return list(ctx);
    case "install": case "add": return install(argv, ctx);
    case "update": case "upgrade": return update(argv, ctx);
    case "remove": case "rm": case "uninstall": return remove(argv, ctx);
    case "status": parseArgs(argv.slice(1), {}); return status(ctx);
    default: throw new Fail(`unknown: phd skills ${printable(sub).slice(0, 40)}`, { fix: USAGE });
  }
}
