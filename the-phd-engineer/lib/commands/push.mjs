import { requireGit } from "./context.mjs";
/**
 * `phd index [--app <frappe app>]` · `phd git [--fetch]` · `phd sync [--all] [--session <id>]`
 * — compute on this machine, send to the dashboard (lib/push.mjs, lib/sessions.mjs).
 */
import { REMINDER } from "../documentation.mjs";
import { explain } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { reportClaudeFiles } from "../claudeFiles.mjs";
import { b, bad, bytes, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { sendMarks } from "../marks.mjs";
import { activeLink, knownLinks, rememberLink } from "../project.mjs";
import { liveLine, plural } from "../progress.mjs";
import { pushGit, pushIndex } from "../push.mjs";
import { sessionById, syncSession, transcriptsForRoot, waitingSessions } from "../sessions.mjs";
import { readState } from "../state.mjs";
import { linked, signedIn, withDevice } from "./context.mjs";

export async function index(argv, ctx) {
  const args = parseArgs(argv, { string: ["app"] });
  const { cfg: cfg0, api } = signedIn(ctx);
  const l = linked(ctx, cfg0);
  await requireGit(l.root);
  const cfg = await withDevice(ctx, cfg0, api);
  const line = liveLine();
  const r = await pushIndex({ api, cfg, env: ctx.env, root: l.root, projectId: l.project, app: args.app ?? null, onPhase: (p) => line.show(`  ${p}…`) });
  line.clear();
  const i = r.index;
  say(`  ${ok("✓")} indexed ${b(r.target)}`);
  say(`    ${plural(i.fileCount, "file")} · ${bytes(i.sizeBytes)} · ${i.techStack.map((t) => t.name).slice(0, 8).join(", ") || "no tech detected"}`);
  say(`    ${plural(i.features.length, "feature")} · ${plural(i.libraries.length, "library", "libraries")} · ${plural(i.depGraph.edges.length, "dependency edge")} from ${plural(i.depGraph.sourceFiles, "source file")}`);
  if (r.rust) say(`    Rust: ${r.rust.crates.length} crate${r.rust.crates.length === 1 ? "" : "s"}${r.rust.toolchain ? ` · toolchain ${r.rust.toolchain}` : ""}${r.rust.edition ? ` · edition ${r.rust.edition}` : ""} · ${plural(r.rust.dependencies.length, "dependency", "dependencies")}`);
  if (r.frappe) say(`    Frappe bench: ${plural(r.frappe.apps.length, "app")} (${r.frappe.apps.filter((a) => a.core).length} core, read-only) · ${plural(r.frappe.sites.length, "site")}${r.app ? ` · indexed app: ${r.app}` : ""}`);
  for (const line of r.leftOut) say(warn(`    ${line}`));
  for (const a of r.apis) {
    if (a.failed) { say(warn(`    ${a.app}: what it offers was not sent (${printable(a.failed)})${a.refused ? "" : ". The next answer of Claude in this folder sends it, or run phd index again"}`)); continue; }
    if (a.kept) { say(warn(`    ${a.app}: the dashboard keeps the list from ${printable(a.from ?? "another computer")}, which has something that is missing here. Get the newest code (git pull) or commit your change, then run phd index again`)); continue; }
    say(`    ${a.app} offers ${plural(a.functions, "function")} and ${plural(a.docTypes, "DocType")}${a.left.functions + a.left.docTypes ? warn(`, and ${a.left.functions + a.left.docTypes} more that the list has no room for`) : ""}`);
  }
  if (r.frappe && !i.fileCount && !r.linked.length) say(warn(r.apart.length ? "    Each app of your own in this bench has a project of its own, so the index of the bench is empty" : "    This bench has no app of your own yet, so the index is empty. Make your first app with bench new-app, then run phd index again"));
  say(dim(`    sent: ${r.sent.map((s) => `PUT …/${s}`).join(", ")}`));
}

export async function git(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["fetch"] });
  // after `phd git acount demo-work` the report was sent, and it looked as if the account had been set. What was typed can be a key
  if (args._.length) throw new Fail("phd git takes no word but account", { fix: "phd git account     shows which account Git uses in this folder" });
  const { cfg: cfg0, api } = signedIn(ctx);
  const l = linked(ctx, cfg0);
  await requireGit(l.root);
  const cfg = await withDevice(ctx, cfg0, api);
  const r = await pushGit({ api, cfg, env: ctx.env, root: l.root, projectId: l.project, fetch: !!args.fetch });
  if (args.fetch) say(REMINDER);
  for (const g of r.repos) {
    const name = g.app ? `${g.app}: ` : "";
    if (!g.isRepo) { say(`  ${warn("–")} ${name}${g.root} is not a git repository`); continue; }
    if (g.elsewhere) { say(`  ${dim("–")} ${name}is linked to another dashboard. Its commits and changed files stay there`); continue; }
    // a branch or upstream name comes from the repository: it cannot hold a control character, but it can hold a bidi one
    const where = g.detached ? `detached at ${g.lastCommit?.short ?? "?"}` : `${b(printable(g.branch))}${g.upstream ? dim(` → ${printable(g.upstream)}`) : dim(" (no upstream)")}`;
    say(`  ${ok("✓")} ${name}${where}  ↑${g.ahead} ↓${g.behind}  ${g.changedCount ? warn(`${g.changedCount} changed`) : "clean"}${g.lastCommit ? dim(`  ${g.lastCommit.short} ${g.lastCommit.subject.slice(0, 60)}`) : ""}`);
    if (g.fetchError) say(`    ${bad(g.fetchError)}`);
  }
  for (const line of r.leftOut) say(warn(`    ${line}`));
  if (r.kept) return say(warn(`    ${printable(r.kept)}`));
  say(dim(`    ${args.fetch ? "fetched, then " : "local state only (no fetch — pass --fetch to refresh ↓), "}sent ${r.repos.length} repo${r.repos.length === 1 ? "" : "s"} to the dashboard`));
}

export async function sync(argv, ctx) {
  const args = parseArgs(argv, { string: ["session"], boolean: ["all", "no-files"] });
  const { env } = ctx;
  const { cfg: cfg0, api } = signedIn(ctx);
  const cfg = await withDevice(ctx, cfg0, api);

  // which transcripts: one session · this folder's project · every linked project on this machine,
  // and with the last two what waits from any other folder: sessions that ended without a connection
  let jobs = [];
  const here = activeLink(ctx.cwd, cfg, env).link;
  if (args.session) {
    const t = sessionById(env, cfg, args.session, here?.root);
    if (!t) throw new Fail(`no transcript for session ${args.session} on this machine`);
    if (t.root) await requireGit(t.root);
    jobs = [t.projectId === here?.project ? t : { ...t, elsewhere: t.cwd }];
  } else {
    if (here) rememberLink(env, { root: here.root, projectId: here.project, url: cfg.url });
    const links = args.all ? knownLinks(readState(env), cfg, env) : here ? [{ root: here.root, projectId: here.project }] : [];
    const waiting = waitingSessions(readState(env), cfg, { env });
    if (!links.length && !waiting.length) linked(ctx, cfg);       // `phd status` names this command in every folder
    for (const l of links) await requireGit(l.root);
    // each file once: a hook up to 0.3.7 noted a folder a second time, with the "é" of Claude Code (`asOnDisk`)
    for (const l of links) for (const t of transcriptsForRoot(env, l.root)) if (!jobs.some((j) => j.file === t.file)) jobs.push({ ...t, projectId: l.projectId });
    jobs.sort((a, b2) => a.mtimeMs - b2.mtimeMs);
    // last: when one of them does not get through, this folder's own have gone already
    for (const w of waiting) if (!jobs.some((t) => t.sessionId === w.sessionId)) jobs.push({ ...w, elsewhere: w.cwd });
  }

  let sent = 0, problems = 0;
  for (const t of jobs) {
    const ask = !!args.session || !!readState(env).sessions[t.sessionId]?.diverged;
    const r = await syncSession({ api, env, deviceId: cfg.deviceId, sessionId: t.sessionId, file: t.file, cwd: t.cwd, projectId: t.projectId, lockWaitMs: 10_000, retryBlocked: true, ask });
    sent += r.sent;
    const id = t.sessionId.slice(0, 8);
    if (r.behind) say(`  ${ok("✓")} ${id}  went on at another computer, and every line of this file is there  ${dim(`phd pull ${t.sessionId}  brings the rest`)}`);
    else if (r.status === "ok") { if (r.sent || args.session) say(`  ${ok("✓")} ${id}  ${r.sent ? `+${bytes(r.sent)} in ${r.chunks} chunk${r.chunks === 1 ? "" : "s"}` : "up to date"}  ${dim(`${bytes(r.offset)} total${r.turnCount != null ? ` · ${plural(r.turnCount, "turn")}` : ""}${t.elsewhere ? ` · from ${printable(t.elsewhere)}` : ""}`)}`); }
    else {
      problems++;
      say(`  ${r.status === "busy" ? warn("…") : bad("✗")} ${id}  ${r.status}: ${r.reason ?? ""}`);
      if (r.status === "diverged") {
        // only a person signed in at the dashboard can delete a session, so phd says where instead of trying (#card1575)
        const ways = [
          `      to keep this computer's:  open ${cfg.url}/sessions/${t.sessionId} → More options → Delete session, then  phd sync --session ${t.sessionId}`,
          `      to keep the dashboard's:  phd pull ${t.sessionId} --force  (yours stays beside it as a .bak file)`,
        ];
        // the way that keeps the longer copy comes first: some people take the first line without reading on (#card1717)
        for (const way of r.longerThere ? ways.reverse() : ways) say(dim(way));
      }
    }
  }
  try { await sendMarks({ api, env, ids: jobs.map((t) => t.sessionId) }); }
  catch (e) { say(warn(`  A name or a star was not sent: ${printable(explain(e))}`)); }
  say(`  ${jobs.length} session${jobs.length === 1 ? "" : "s"} checked · ${bytes(sent)} uploaded${problems ? ` · ${problems} not synced` : ""}`);

  if (!args.noFiles) {
    const f = await reportClaudeFiles({ api, env, deviceId: cfg.deviceId, links: knownLinks(readState(env), cfg, env) });
    say(dim(`  .claude files reported: ${f.memory} memory file${f.memory === 1 ? "" : "s"} (with content), ${f.skills} skill${f.skills === 1 ? "" : "s"} (name + description only)`));
    for (const line of f.leftOut) say(warn(`    ${line}`));
  }
  if (problems) process.exitCode = 1;
}
