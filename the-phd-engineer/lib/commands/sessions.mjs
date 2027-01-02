/**
 * `phd sessions [<words>] [--starred] [--here] [--all] [--cloud]`   the Claude Code conversations of this computer, and in a terminal a number opens one
 * `phd sessions open [<name or id>] [--fork] [--here] [-- <for claude>]`
 * `phd sessions name <name or id> "<new name>"` · `star` · `unstar` · `send <name or id>`
 *
 * What is on the disk: lib/localSessions.mjs. Names and stars: lib/marks.mjs. From another computer: lib/pull.mjs.
 *
 * >>> RULE: without a sign-in and without a connection the list, a name, a star and `open` work as well. Only `--cloud`, `send` and a conversation that is not
 * on this computer need the dashboard.
 *
 * >>> RULE: phd never writes into a conversation that Claude Code made. The name reaches Claude Code through its own `--name`, when it is opened here.
 *
 * >>> RULE: a conversation is opened in the folder in which it began. `claude --resume <id>` finds it from any folder, but then Claude works in that
 * folder, and the conversation goes to that project from there on (#card1797). So another folder is taken only when a person says `--here`.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { explain } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { clientFor } from "../client.mjs";
import { loadConfig } from "../config.mjs";
import { findOnPath } from "../install.mjs";
import { localSessions } from "../localSessions.mjs";
import { ago, b, bytes, dim, err, Fail, ok, printable, say, spoken, warn } from "../log.mjs";
import { asName, learnGiven, learnMarks, markOf, readMarks, sendMarks, setMark } from "../marks.mjs";
import { home } from "../paths.mjs";
import { liveLine, plural } from "../progress.mjs";
import { activeLink, knownLinks, one } from "../project.mjs";
import { localTranscriptPath, MOST, ownership, pullSession, signedInUserId } from "../pull.mjs";
import { SESSION_ID } from "../sessions.mjs";
import { readState } from "../state.mjs";
import { ask, interactive, signedIn } from "./context.mjs";
import { sync } from "./push.mjs";

const SHOWN = 20;
/** The dashboard can be asleep, and waking up takes it some seconds. Nobody waits longer for what is only a help. */
const PATIENCE_MS = 8_000;
const ASK_AT_ONCE = 200;      // ids in one question, as many as the dashboard takes (src/app/api/claude/sessions/route.ts)

const called = (s) => printable(s.name || s.title || "(untitled session)");
const inside = (dir, root) => one(dir) === one(root) || one(dir).startsWith(one(root) + path.sep);
/** A folder as a person writes it: `~/Sites/my-website`. Only to read: a command gets the whole path. */
const shortly = (env, dir) => printable(dir === home(env) ? "~" : inside(dir, home(env)) ? "~" + dir.slice(home(env).length) : dir);
const isFolder = (dir) => { try { return statSync(dir).isDirectory(); } catch { return false; } };

export async function sessions(argv, ctx) {
  const cut = argv.indexOf("--"), forClaude = cut < 0 ? [] : argv.slice(cut + 1), own = cut < 0 ? argv : argv.slice(0, cut);
  const verb = Object.hasOwn(VERBS, own[0] ?? "") ? own[0] : "list";
  const args = parseArgs(verb === own[0] ? own.slice(1) : own, { boolean: verb === "list" ? ["starred", "here", "all", "cloud"] : verb === "open" ? ["fork", "here"] : [] });
  if (forClaude.length && verb !== "open") throw new Fail("What stands behind -- is for Claude, and only phd sessions open starts it", { fix: 'phd sessions open "<name or id>" -- -p "<question>"' });
  return VERBS[verb](args, ctx, forClaude);
}
const VERBS = { list, open, name: rename, star: (args, ctx) => star(args, ctx, true), unstar: (args, ctx) => star(args, ctx, false), send };

/* ── what is here ────────────────────────────────────────────────────────────────────── */

/** The conversations of this computer with the name and the star that a person gave each. */
function onThisComputer(env) {
  const found = localSessions(env), marks = learnGiven(env, found);
  return found.map((s) => withMark(s, marks));
}
/** A single question of a script (`claude -p`) is no conversation that a person looks for, unless somebody gave it a name or a star. Claude Code's own list does the same. */
const forPeople = (s) => !s.script || !!(s.name || s.given || s.starred);
const withMark = (s, marks) => { const { name, starred } = markOf(marks, s.id); return { ...s, name, starred }; };

/** The dashboard, or null when nobody is signed in. */
function dashboard(env) {
  const cfg = loadConfig({ env });
  return cfg.url && cfg.token ? { cfg, api: clientFor(cfg, env) } : null;
}

/**
 * What the dashboard says about those of `list` that it has: names, stars, and how far its copy goes. → `{ rows, trouble }`, never an error.
 * >>> WHY by their ids: a list of everything is a read of everything, and what is paid for is each read.
 */
async function fromDashboard(at, env, list) {
  const state = readState(env), ids = list.filter((s) => state.sessions[s.id]?.offset > 0).map((s) => s.id).slice(0, ASK_AT_ONCE);
  if (!at || !ids.length) return { rows: new Map(), trouble: null };
  const line = liveLine();
  line.show("  Asking the dashboard…");
  try {
    const r = await at.api.get("/api/claude/sessions", { query: { ids: ids.join(","), limit: ASK_AT_ONCE }, timeoutMs: PATIENCE_MS });
    const rows = (Array.isArray(r?.sessions) ? r.sessions : []).filter((s) => ids.includes(s?.id));
    learnMarks(env, rows);
    await sendMarks({ api: at.api, env, ids: rows.map((s) => s.id), timeoutMs: PATIENCE_MS });
    return { rows: new Map(rows.map((s) => [s.id, s])), trouble: null };
  } catch (e) { return { rows: new Map(), trouble: explain(e) }; } finally { line.clear(); }
}

/**
 * The one that a person means: its id, the beginning of the id, its name, or a part of the name. → `[]`, one, or several.
 * A whole name goes before a part of one: "Contact" is found beside "Contact button".
 */
function meant(list, words) {
  const w = one(words).trim().toLowerCase(), names = (s) => [s.name, s.given, s.title].filter(Boolean).map((n) => one(n).toLowerCase());
  for (const fits of [(s) => s.id === w, (s) => /^[0-9a-f-]{4,}$/.test(w) && s.id.startsWith(w), (s) => names(s).includes(w), (s) => names(s).some((n) => n.includes(w))]) {
    const hits = list.filter(fits);
    if (hits.length) return hits;
  }
  return [];
}
/** Exactly one, or a Fail that names them. Null: there is none. */
function theOne(list, words) {
  const hits = meant(list, words);
  if (hits.length < 2) return hits[0] ?? null;
  throw new Fail(`"${printable(words)}" fits ${hits.length} conversations:\n${hits.slice(0, 10).map((s) => `      ${s.id}  ${called(s).slice(0, 60)}`).join("\n")}`, { fix: "use the whole id of the one you mean" });
}
/** For a name, a star and sending: the words of a person, and the one of this computer. */
function here(args, ctx, how) {
  const [words] = args._;
  if (!words?.trim()) throw new Fail("Which conversation?", { fix: how });
  const found = theOne(onThisComputer(ctx.env), words);
  if (!found) throw new Fail(`No conversation on this computer fits "${printable(words)}"`, { fix: "phd sessions     (all of them, with their ids)" });
  return found;
}

/* ── the list ────────────────────────────────────────────────────────────────────────── */

/** Is it in the dashboard? In the words of Sessions: a conversation is saved. "" when nobody is signed in. */
function savedLine(s, { at, state, row, linkAt }) {
  if (!at) return "";
  const known = state.sessions[s.id];
  if (known?.diverged) return warn("not the same as in the dashboard: phd sync --session says what to do");
  if (known?.blocked) return warn("not saved: phd status says why");
  if (row?.byteCount > s.size) return warn(`went on at ${printable(row.deviceName ?? "another computer")}`);
  if (known?.offset >= s.size) return "saved";
  if (known?.offset > 0) return `saved but for the last ${bytes(s.size - known.offset)}`;
  return s.folder && linkAt(s.folder) ? "not saved yet" : "not saved: its folder has no project";
}

function show(list, { env, at, rows, from = 1 }) {
  const state = readState(env), links = new Map();
  const linkAt = (dir) => { if (!links.has(dir)) links.set(dir, !!activeLink(dir, at.cfg, env).link); return links.get(dir); };
  list.forEach((s, i) => {
    const facts = [s.folder ? shortly(env, s.folder) : "its folder is not known", s.device, s.folder && !s.device && !isFolder(s.folder) ? warn("not there any more") : "", ago(new Date(s.mtimeMs).toISOString()), bytes(s.size), s.state ?? savedLine(s, { at, state, row: rows?.get(s.id), linkAt })];
    say(`  ${String(from + i).padStart(3)}  ${s.starred ? warn("★ ") : ""}${b(called(s).slice(0, 70))}${s.open ? `  ${ok("open now")}` : ""}`);
    say(dim(`       ${facts.filter(Boolean).join(" · ")}`));
    say(`       ${printable(s.id)}`);
  });
}

async function list(args, ctx) {
  const { env, cwd } = ctx, at = args.cloud ? signedIn(ctx) : dashboard(env);
  let words = args._.join(" "), all, rows, trouble = null, hidden = 0;
  if (args.cloud) all = await inTheCloud({ at, env });
  else {
    const there = onThisComputer(env).filter((s) => !args.here || (s.folder && inside(s.folder, cwd)));
    all = there.filter((s) => args.all || forPeople(s));
    hidden = there.length - all.length;
    ({ rows, trouble } = await fromDashboard(at, env, all));
    const marks = readMarks(env);
    all = all.map((s) => withMark(s, marks));
  }
  if (args.starred) all = all.filter((s) => s.starred);
  // those a person marked come first: that is what the star is for
  all.sort((x, y) => Number(y.starred) - Number(x.starred) || y.mtimeMs - x.mtimeMs);
  for (;;) {
    const w = one(words).trim().toLowerCase();
    const fits = w ? all.filter((s) => [s.name, s.given, s.title, s.folder, s.device, s.id].some((v) => v && one(v).toLowerCase().includes(w))) : all;
    const shown = args.all ? fits : fits.slice(0, SHOWN);
    say("");
    if (shown.length) {
      say(`  Claude conversations ${args.cloud ? "in the dashboard, from all your computers" : args.here ? "of this folder" : "on this computer"}${w ? ` with "${printable(words)}"` : ""}\n`);
      show(shown, { env, at, rows });
    } else if (w) say(`  No conversation fits "${printable(words)}".`);
    else if (args.starred) say("  No conversation has a star yet. To give one a star: phd sessions star <name or id>");
    else say(args.cloud ? "  The dashboard has no conversation of yours yet. On the computer that has it: phd sessions send <name or id>" : `  There is no Claude conversation ${args.here ? "of this folder" : "on this computer"} yet.`);
    if (!shown.length && hidden) say(dim(`  ${hidden === 1 ? "One of claude -p is not shown" : `${hidden} of claude -p are not shown`}. To see ${hidden === 1 ? "it" : "them"}: phd sessions --all`));
    if (fits.length > shown.length) say(dim(`\n  … ${fits.length - shown.length} older not shown. A word finds them, and --all shows all`));
    if (trouble) say(warn(`\n  Names and stars can be older than in the dashboard: ${trouble}`));
    if (!interactive()) { if (shown.length) say(dim("\n  to open one: phd sessions open <name or id>")); return say(""); }
    say("");
    const answer = await ask(shown.length ? "  A number to open, a word to search, or Return to leave: " : "  A word to search, or Return to leave: ", { stopped: "Nothing was opened" });
    if (!answer) return;
    const chosen = /^\d{1,3}$/.test(answer) ? shown[Number(answer) - 1] : null;
    if (chosen) return args.cloud && !chosen.file ? bring(chosen, {}, ctx, [], at) : start(await newest(chosen, ctx, at), {}, ctx, []);
    words = answer;
    trouble = null;
  }
}

/** One question with `claude -p`: nobody sits in front of a window. */
const headless = (forClaude) => forClaude.includes("-p") || forClaude.includes("--print");
/** >>> RULE: then the output is the answer of Claude and nothing else, because a script reads it. What phd has to say goes beside it. */
const teller = (forClaude) => (headless(forClaude) ? err : say);

/* ── open ────────────────────────────────────────────────────────────────────────────── */

async function open(args, ctx, forClaude) {
  const { env } = ctx, words = args._.join(" "), all = onThisComputer(env), at = dashboard(env);
  if (!words.trim()) {
    const latest = all.find((s) => forPeople(s) && !s.open);
    if (!latest) throw new Fail("There is no Claude conversation on this computer that could be opened", { fix: "phd sessions --cloud     (those of your other computers)" });
    return start(await newest(latest, ctx, at, teller(forClaude)), args, ctx, forClaude);
  }
  const found = theOne(all, words);
  if (found) return start(await newest(found, ctx, at, teller(forClaude)), args, ctx, forClaude);
  if (!at) throw new Fail(`No conversation on this computer fits "${printable(words)}"`, { fix: "phd sessions     (all of them, with their ids)\n       phd login        (then those of your other computers are found too)" });
  const there = theOne(await inTheCloud({ at, env, words }), words);
  if (!there) throw new Fail(`No conversation fits "${printable(words)}", on this computer or in the dashboard`, { fix: "phd sessions     (all of this computer, with their ids)\n       phd sessions --cloud     (those of your other computers)" });
  return bring(there, args, ctx, forClaude, at);
}

/**
 * The conversation as it stands now: when it went on at another computer, its newer lines come first.
 * >>> RULE: this is a help and never stands in the way. Without an answer, or when both copies went on, the one of this computer is opened.
 */
async function newest(s, { env }, at, tell = say) {
  const known = readState(env).sessions[s.id];
  if (!at || !(known?.offset > 0) || s.open || !s.folder || localTranscriptPath(env, s.folder, s.id) !== s.file) return s;
  const { rows, trouble } = await fromDashboard(at, env, [s]), row = rows.get(s.id);
  if (trouble) tell(dim(`  This is how it stood on this computer. ${trouble}`));
  else if (row?.byteCount > s.size) {
    try {
      const r = await pullSession({ api: at.api, env, cwd: s.folder, id: s.id, projectId: known.projectId ?? null });
      if (r.outcome === "updated") tell(`  ${ok("✓")} It went on at ${printable(row.deviceName ?? "another computer")}, and the newest part is here now  ${dim(`(+${bytes(r.bytes - r.localBytes)})`)}`);
    } catch (e) { tell(warn(`  It went on at ${printable(row.deviceName ?? "another computer")}, and that part is not here: ${printable(explain(e))}`)); }
  }
  return withMark(s, readMarks(env));
}

/** The command for a person to copy, when phd cannot start Claude itself. */
const typed = (folder, args) => `cd ${spoken(folder)} && claude ${args.map((a) => spoken(a)).join(" ")}`;

async function start(s, { fork, here: inThisFolder }, { env, cwd }, forClaude) {
  if (s.open && !fork) throw new Fail(`"${called(s)}" is open in another window of this computer. Two windows do not see what the other one does`, { fix: `go on in that window, or open a copy: phd sessions open ${s.id.slice(0, 8)} --fork` });
  const folder = inThisFolder ? cwd : s.folder;
  if (!folder || !isFolder(folder)) {
    throw new Fail(folder ? `The folder of this conversation is not there any more: ${printable(folder)}` : "This conversation does not say in which folder it began", {
      fix: `go to the folder in which Claude should work now, then: phd sessions open ${s.id.slice(0, 8)} --here\n       From then on it belongs to that folder, and to its project`,
    });
  }
  // >>> RULE: the name is one word with its option. It can come from the dashboard, where somebody else may have written it, and one that begins
  // with `--` must never be an option of Claude. No signs that steer a terminal either, because Claude shows it in the window.
  const name = printable(s.name ?? "");
  const args = ["--resume", s.id, ...(fork ? ["--fork-session"] : name && name !== s.given ? [`--name=${name}`] : []), ...forClaude];
  const claude = findOnPath("claude", env);
  // >>> RESTRICTION: never through a shell, because a name can hold anything. On Windows a `.cmd` needs one, so there the person gets the command.
  const startable = claude && !/\.(cmd|bat)$/i.test(claude) && (headless(forClaude) || interactive());
  if (!startable) return say(`\n  ${claude ? "To continue it, run this in a terminal" : "The claude command was not found here. Where it is, run this"}:\n\n      ${typed(folder, args)}\n`);
  if (!headless(forClaude)) say(`  Opening ${b(called(s))} in ${shortly(env, folder)}`);
  // Ctrl+C is for Claude, which asks before it ends. phd waits for it.
  const wait = () => {};
  for (const signal of ["SIGINT", "SIGQUIT"]) process.on(signal, wait);
  process.exitCode = await new Promise((done, fail) => {
    const child = spawn(claude, args, { cwd: folder, env, stdio: "inherit" });
    child.once("error", (e) => fail(new Fail(`Claude did not start (${e.code ?? e.message})`, { fix: typed(folder, args) })));
    child.once("close", (code) => done(code ?? 1));
  });
}

/* ── from another computer ───────────────────────────────────────────────────────────── */

/** The signed-in person's conversations in the dashboard, as rows of the list. `words`: look for these, also among the older ones. */
async function inTheCloud({ at, env, words = "" }) {
  const line = liveLine();
  line.show("  Asking the dashboard…");
  let rows, myId;
  try {
    const asId = /^[0-9a-f-]{4,}$/i.test(words.trim());      // a dashboard from before this command finds no id by `q`
    [rows, myId] = await Promise.all([
      at.api.get("/api/claude/sessions", { query: asId ? { limit: MOST } : { q: words.trim(), limit: words.trim() ? MOST : 100 } }).then((r) => (Array.isArray(r?.sessions) ? r.sessions : [])),
      signedInUserId(at.api),
    ]);
  } finally { line.clear(); }
  learnMarks(env, rows);
  const mine = new Map(onThisComputer(env).map((s) => [s.id, s])), marks = readMarks(env);
  return rows.filter((r) => SESSION_ID.test(r?.id) && ownership(r, myId) !== "theirs").map((r) => withMark({
    id: r.id, title: r.title, given: null, folder: r.cwd, size: r.byteCount ?? 0, mtimeMs: Date.parse(r.lastActivityAt) || 0, projectId: r.projectId ?? null,
    device: printable(r.deviceName ?? "unknown device"), file: mine.get(r.id)?.file, open: mine.get(r.id)?.open ?? false, state: mine.has(r.id) ? ok("on this computer too") : "",
    ...(mine.has(r.id) && { ...mine.get(r.id), device: printable(r.deviceName ?? "unknown device"), state: ok("on this computer too") }),
  }, marks));
}

/**
 * Bring a conversation of another computer into the folder that is linked to its project here, and open it.
 * >>> RULE (#card1797): into no other folder. What is said there goes to the project of that folder, and takes the whole conversation along.
 */
async function bring(s, args, ctx, forClaude, { cfg, api }) {
  const { env, cwd } = ctx, { project } = await api.get(`/api/claude/sessions/${encodeURIComponent(s.id)}`, { query: { turns: 1 } });
  const roots = knownLinks(readState(env), cfg, env).filter((l) => l.projectId === project?.id && existsSync(l.root)).map((l) => l.root), at = activeLink(cwd, cfg, env).link;
  if (at && at.project === project?.id) roots.unshift(at.root);
  if (!project && !args.here) throw new Fail(`"${called(s)}" belongs to no project, so phd does not know where to open it`, { fix: `go to the folder in which Claude should work, then: phd sessions open ${s.id.slice(0, 8)} --here` });
  if (project && !roots.length) throw new Fail(`"${called(s)}" belongs to ${printable(project.name)} #${project.ref}, and no folder on this computer is linked to that project`, { fix: "bring the files of the project here, for example with git clone. Then in that folder: phd link" });
  const root = project ? roots[0] : cwd, line = liveLine();
  line.show(`  Bringing the conversation from the dashboard (${bytes(s.size)})…`);
  let r;
  try { r = await pullSession({ api, env, cwd: root, id: s.id, projectId: project?.id ?? null }); } finally { line.clear(); }
  const tell = teller(forClaude);
  tell(`  ${ok("✓")} ${r.outcome === "written" ? "Brought here" : "It is here already"}: ${b(called(s))}  ${dim(`from ${s.device}, ${bytes(r.bytes)}`)}`);
  tell(dim("    Only the conversation. The files of the project come with Git, and the folders that Claude names in it are those of the other computer."));
  return start({ ...s, folder: root, given: null }, { fork: args.fork }, ctx, forClaude);
}

/* ── a name, a star, sending ─────────────────────────────────────────────────────────── */

/** After a change: send it now when the dashboard has the conversation. → the words for a person. */
async function passOn(env, id) {
  const at = dashboard(env);
  if (!at) return "";
  if (!(readState(env).sessions[id]?.offset > 0)) return "The dashboard gets it together with the conversation";
  try { await sendMarks({ api: at.api, env, ids: [id], timeoutMs: PATIENCE_MS }); } catch (e) { return `The dashboard gets it later: ${printable(explain(e))}`; }
  return readMarks(env)[id]?.send ? "The dashboard gets it together with the conversation" : "The dashboard shows it too";
}

async function rename(args, ctx) {
  const how = 'phd sessions name "<name or id>" "<new name>"', s = here(args, ctx, how);
  if (args._.length > 2) throw new Fail("The new name has several words, so it needs quotes", { fix: how });
  if (args._.length < 2 && !interactive()) throw new Fail("Which name should it get?", { fix: how });
  const name = asName(args._[1] ?? await ask(`  New name for "${called(s)}" (Return takes the name away): `));
  setMark(ctx.env, s.id, { name }, s.given);
  const where = await passOn(ctx.env, s.id);
  say(`  ${ok("✓")} ${name ? `${s.id.slice(0, 8)} is called ${b(printable(name))} now` : `The name is gone. It shows as ${b(called({ ...s, name: null }))}`}`);
  if (where) say(dim(`    ${where}`));
}

async function star(args, ctx, starred) {
  const s = here(args, ctx, `phd sessions ${starred ? "star" : "unstar"} "<name or id>"`);
  setMark(ctx.env, s.id, { starred }, s.given);
  const where = await passOn(ctx.env, s.id);
  say(`  ${starred ? warn("★") : ok("✓")} ${b(called(s))} ${starred ? "has a star now" : "has no star any more"}`);
  if (where) say(dim(`    ${where}`));
}

async function send(args, ctx) {
  const { cfg, api } = signedIn(ctx), s = here(args, ctx, 'phd sessions send "<name or id>"');
  say(`  Sending ${b(called(s))}  ${dim(`from ${s.folder ? shortly(ctx.env, s.folder) : "an unknown folder"}`)}`);
  await sync(["--session", s.id, "--no-files"], ctx);
  if (process.exitCode) return;
  say(`  ${ok("✓")} It is in the dashboard:  ${cfg.url}/sessions/${s.id}`);
  say(dim(`    On your other computer: phd sessions open ${s.id.slice(0, 8)}`));
}
