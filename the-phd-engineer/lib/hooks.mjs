/**
 * `phd hook <Event>` — what Claude Code runs at SessionStart, UserPromptSubmit, PostToolUse,
 * PreCompact, Stop and SessionEnd. This is how the SOP reaches the model without the model having
 * to remember it, and how a session's transcript reaches the dashboard without anyone running a
 * command.
 *
 * >>> RULE: A HOOK MUST NEVER BLOCK OR BREAK CLAUDE CODE.
 *   · total budget ~4 s (`BUDGET_MS`), enforced by a hard timer in bin/cli.mjs as well as by the
 *     deadline every request here carries;
 *   · every failure is swallowed: exit code 0, nothing on stderr unless PHD_DEBUG=1;
 *   · a folder that is not linked to a project of THIS dashboard is a silent no-op;
 *   · anything slow (uploading a transcript, running git) happens in a DETACHED worker process
 *     that outlives the hook — the hook itself only decides and returns.
 *
 * Hook I/O (verified against Claude Code 2.1.x — the docs at code.claude.com/docs/en/hooks and
 * the strings in the installed binary; see README.md → "What each hook does"):
 *   stdin  JSON: { session_id, transcript_path, cwd, hook_event_name, … } + per event:
 *          SessionStart { source: startup|resume|clear|compact|… } · UserPromptSubmit { prompt }
 *   stdout SessionStart / UserPromptSubmit: one JSON object
 *            { "hookSpecificOutput": { "hookEventName": "<Event>", "additionalContext": "<text>" } }
 *          (capped by Claude Code at 10,000 characters — clamped here to stay under it).
 *          Both may add "systemMessage": "<one line>", which is shown to the person.
 *          PreCompact / Stop / SessionEnd / PostToolUse: NOTHING. PreCompact's stdout would be
 *          read as extra compaction instructions; PostToolUse's JSON could block the tool result or
 *          add context; the other two ignore it.
 *   exit   always 0. (Exit 2 would block the prompt / the stop / the compaction, and after a tool
 *          call it would show stderr to the model.)
 *
 * >>> WHY PostToolUse (the upload DURING a turn): Stop fires when Claude has finished answering.
 * A long turn — an hour of tool calls — therefore reached the dashboard only when it was over.
 * PostToolUse starts the same detached upload while the turn runs, at most once every
 * LIVE_GAP_MS per session (lib/liveTick.mjs). It runs after every tool call, so most runs never
 * get here: bin/cli.mjs asks liveTick first and leaves without loading this module. The slot is
 * taken HERE, before the sign-in and link checks — a machine that is not signed in, or a folder
 * that is not linked, then pays for those checks once per gap as well, not on every tool call.
 * The settings entry is a plain command hook. Claude Code documents an `async` flag that would
 * run it in the background; it is not used, because how an older Claude Code treats a key it
 * does not know was not tested, and the entry has to work on every version the other five do.
 *
 * >>> RESTRICTION: the token never enters the worker's argv or payload — the worker loads the
 * config file itself.
 *
 * Where background sync is off, a SessionStart also starts a worker that looks for changed pages, once:
 * nothing else does before Claude's first answer is done. The workers of a SessionStart also send the sessions
 * that ended without a connection.
 *
 * Each SessionStart has one worker, and it sends what the dashboard does not know yet about this folder or bench, as the one after
 * an answer does (lib/upkeep.mjs). What only the person can put right about a bench is said to that person here, once a day.
 *
 * In a second working copy (`git worktree`) a session has its brief with the rules, its skills, and its conversation is stored. What it
 * changes in the files waits for the merge (`placeOf` in lib/project.mjs, #card1674), and phd changes none there: `.phd/SOP.md` comes with
 * the branch.
 *
 * Library skills (`phd skills …`) are kept current from here too: SessionStart tells the dashboard
 * what this machine has installed — alongside the brief, never ahead of it — and has the worker look
 * at them only when something is behind. The worker does the downloading; see `autoUpdate` in
 * lib/skillsLibrary.mjs for what an unattended update may and may not touch. `phd skills auto off`
 * turns all of it off for a machine. The skills code is imported only on these two paths: a
 * UserPromptSubmit, which runs at every prompt, never loads it.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { ApiError, explain, GONE, hopeless, isGone, isPaused } from "./api.mjs";
import { askedIn, NOTHING_ASKED } from "./asked.mjs";
import { reportClaudeFiles } from "./claudeFiles.mjs";
import { clientFor } from "./client.mjs";
import { ensureDeviceIdentity, loadConfig } from "./config.mjs";
import { isRegistered, registerDevice } from "./device.mjs";
import { accountNote, accountsDue, askAccounts, fewAtATime } from "./gitAccount.mjs";
import { debug, debugOn, logTo, printable, wholeLetters } from "./log.mjs";
import { waitLock } from "./lock.mjs";
import { memoryNote, missingMemory } from "./benchMemory.mjs";
import { asOnDisk, claudeProjectsDir, debugLogFile, lockDir } from "./paths.mjs";
import { activeLink, benchScope, forgetLink, knownLinks, placeOf, rememberLink } from "./project.mjs";
import { pushAppApis, pushGit } from "./push.mjs";
import { encodeCwd, expectUpload, goesOn, hadOwnProject, SESSION_ID, syncSession, WAITING_AT_ONCE, waitingSessions } from "./sessions.mjs";
import { liveClaim, liveForget } from "./liveTick.mjs";
import { applySop, otherSop, SOP_REL } from "./sop.mjs";
import { sendMarks } from "./marks.mjs";
import { holds, wholeHome } from "./services.mjs";
import { claimSlot, readState, updateState } from "./state.mjs";
import { laterServices, linkNew, lookedAfter, openPoints, upkeep } from "./upkeep.mjs";

export { readStdin } from "./stdin.mjs";

export const BUDGET_MS = 4000;
const CONTEXT_CAP = 9900;          // Claude Code cuts additionalContext at 10,000 characters
const DIGEST_CAP = 900;
const GIT_GAP_MS = 60_000;         // Stop fires after every turn; one git snapshot a minute is plenty
const FILES_GAP_MS = 10 * 60_000;
const OPEN_GAP_MS = 24 * 3600_000;
const WORKER_CAP_MS = 5 * 60_000;
const SKILLS_CAP_MS = 30 * 60_000; // a worker that downloads skills: large files over a slow line
const SKILLS_GRACE_MS = 800;       // how long a finished brief waits for the skills answer before it is printed anyway
const UNKNOWN_DEVICE = (e) => e instanceof ApiError && e.status === 404 && /unknown device/i.test(e.body?.error ?? "");

/** SessionStart `source` → the briefing's `event`. `clear` starts over; anything unknown is a start. */
const START_EVENT = { startup: "start", resume: "resume", compact: "compact", clear: "start", fork: "resume" };

export function budgetMs(env = process.env) {
  const n = Number(env.PHD_HOOK_BUDGET_MS);
  return Number.isFinite(n) && n >= 200 && n <= 30_000 ? n : BUDGET_MS;
}

const clamp = (s, max) => (s.length > max ? wholeLetters(s, max - 1).trimEnd() + "…" : s);
/** The brief with the notes about this disk behind it. The brief gives way to them, never the other way round. */
const withNotes = (text, notes) => (notes ? `${clamp(text, CONTEXT_CAP - notes.length - 2)}\n\n${notes}` : clamp(text, CONTEXT_CAP));
/** What a hook prints: `text` for Claude, `line` for the person. */
const context = (event, text, line = "") => (text || line) && JSON.stringify({
  ...(line && { systemMessage: line }), ...(text && { hookSpecificOutput: { hookEventName: event, additionalContext: text } }),
});

/** Start the detached worker. It gets a description of the job — never a credential. */
function detach(payload, env) {
  try {
    const child = spawn(process.execPath, [process.argv[1], "hook", "--worker"], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: { ...env, PHD_HOOK_PAYLOAD: JSON.stringify(payload) },
    });
    child.on("error", () => {});
    child.unref();
  } catch (e) { debug("could not start the worker:", e?.message); }
}

/**
 * Is a library skill on this machine behind, or one waiting to be installed? Also the moment the
 * dashboard learns what is installed here. NEVER rejects: it runs beside the brief, un-awaited.
 */
async function skillsBehind(api, cfg, env, root, links) {
  try {
    const { everyInstall, reportInstalls } = await import("./skillsLibrary.mjs");
    const projectRoots = [root, ...links.map((l) => l.root)];
    const r = await reportInstalls(api, { deviceId: cfg.deviceId, installed: everyInstall({ env, projectRoots }) });
    const declined = new Set(cfg.skillsDeclined);
    return [...r.updates, ...r.autoInstall].some(s => s.autoSync === true && !declined.has(s.name));
  } catch (e) {
    debug("skills:", e?.message);
    return UNKNOWN_DEVICE(e);          // the worker registers this machine, then asks again
  }
}

/** `promise`'s value if it comes within `ms`, else false. The timer never outlives the answer. */
const within = (promise, ms) => new Promise((resolve) => {
  if (!(ms > 0)) return resolve(false);
  const t = setTimeout(() => resolve(false), ms);
  promise.then((v) => { clearTimeout(t); resolve(v); });
});

const NOTICE = /^\s*(?:\[SYSTEM NOTIFICATION - NOT USER INPUT\]\n(?:.+\n)+\n)?<task-notification>/;
/** The dashboard logs this many characters of a question (`LOGGED` in its agent/prompt/route.ts), and gets a little more of it. */
const LOGGED = 2000, SENT = 8000;
/**
 * What the person asked, for the project's log (lib/asked.mjs). "" for a notice of Claude Code itself: it sends those
 * ("a background task ended") as prompts too.
 */
const question = (prompt) => (NOTICE.test(prompt) || !prompt.trim() ? "" : wholeLetters(askedIn(prompt, LOGGED) || NOTHING_ASKED, SENT));

/**
 * For Claude, at the start in a second working copy of the folder that stands for the project (`placeOf`). "" in one of an app: the pages
 * of a bench are in the bench. NEVER rejects: it runs beside the brief, un-awaited.
 */
async function worktreeNote(cwd, placed) {
  try {
    const [own, place] = await Promise.all([ownFolder(cwd), placed]);
    return own && sameFolder(own, place) ? `This folder is a second working copy (git worktree) of ${printable(place)}: pages written here reach the dashboard after the merge.` : "";
  } catch (e) { debug("worktree:", e?.message); return ""; }
}

/**
 * For the person: this conversation is not saved, because Claude was started in `began`, and a hook runs with the shell in the linked `root`.
 *
 * >>> WHY (#card1797): up to 0.3.8 it was saved in the project of `root`. Without a word it would be missing in Sessions. It is said in that
 * linked folder only, so Claude Code stays quiet where nothing has to do with a project.
 */
function notSaved(began, reason, root, env) {
  const said = "PhD Engineer: this conversation is not saved in the dashboard, because Claude was started in", wide = wholeHome(began, env);
  if (wide) return `${said} ${wide}. Start it in the folder of a project, and it is saved.`;
  if (!existsSync(began)) return `${said} ${printable(began)}, which is not there any more.`;
  if (reason === "other-dashboard") return `${said} ${printable(began)}, which belongs to another dashboard.`;
  return `${said} ${printable(began)}, which has no project. To give that folder one, run phd link${holds(began, root) ? " --all in it. It shows what it would do first" : " in it"}.`;
}

/** The transcript of this session: the path Claude Code gave, else where it would be. */
function transcriptOf(input, env) {
  const given = typeof input.transcript_path === "string" ? input.transcript_path : "";
  if (given && existsSync(given)) return given;
  const guess = path.join(claudeProjectsDir(env), encodeCwd(input.cwd || ""), `${input.session_id}.jsonl`);
  return existsSync(guess) ? guess : given || guess;
}

/**
 * Handle one hook event.
 * @param {string} eventArg   the event named on the command line (the settings entry's)
 * @param {object} input      the JSON Claude Code wrote to stdin
 * @returns {Promise<string>} what to print on stdout ("" = nothing)
 */
import { LOST_AFTER, passing, REMINDER, syncDocs } from "./documentation.mjs";
import { offlineBrief } from "./offlineBrief.mjs";
import { backgroundSync, endUnaskedSync, startReceiver, SWITCHED_OFF } from "./receiver.mjs";
import { holdsRepository, ownFolder, repoRoot, remoteOf } from "./git.mjs";
import { sameFolder } from "./masterRepo.mjs";
export async function handleHook(eventArg, input, { env = process.env, started = Date.now() } = {}) {
  const event = typeof input?.hook_event_name === "string" ? input.hook_event_name : eventArg;
  // After a tool call: nothing at all unless this session's slot is free — and it is taken first.
  const fetchReminder = event === "PostToolUse" && (/fetch|^WebSearch$/i.test(input?.tool_name || "") || /\bgit\s+fetch\b/.test(input?.tool_input?.command || "") || (input?.tool_name?.endsWith("phd_git_sync") && input?.tool_input?.fetch));
  const live = event === "PostToolUse" && liveClaim(env,input?.session_id);
  if (event === "PostToolUse" && !live && !fetchReminder) return "";
  const given = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd(), cwd = asOnDisk(given);
  const cfg = loadConfig({ env, cwd });
  if (!cfg.url || !cfg.token) { debug("not signed in — nothing to do"); return ""; }

  // The project folder Claude Code was started in wins over wherever the shell has since cd'ed to.
  const linkAt = (dir) => { const at = activeLink(dir, cfg, env); return at.link && hadOwnProject(readState(env), { cwd: dir, sessionId: input?.session_id }, at.link) ? { link: null, reason: "gone" } : at; };
  const began = asOnDisk(env.CLAUDE_PROJECT_DIR || given), first = linkAt(began);
  const found = first.link || began === cwd ? first : linkAt(cwd);
  if (!found.link) { debug(`not linked (${found.reason}) — nothing to do`); return ""; }
  const { root, project: projectId } = found.link;
  // >>> RULE: a folder with a repository in it is not asked about in Git. Git can need longer than the whole hook has, as on a disk in the
  // network, and then Claude began without the rules (#card1715). Nothing before the request may wait for Git.
  if (!holdsRepository(root) && !await repoRoot(root)) return event === "SessionStart" ? context(event,"PhD Engineer requires Git. Open the linked Git checkout.") : "";
  const sessionId = typeof input?.session_id === "string" && SESSION_ID.test(input.session_id) ? input.session_id : null;
  const deadline = started + budgetMs(env) - 400;      // leave time to print and exit
  const api = clientFor(cfg, env, { deadline });
  // >>> RULE (#card1797): a conversation belongs to the folder in which Claude was started, as in `phd sync`. When that one is not linked to this
  // dashboard, it stays on this computer. The shell can stand in a linked folder later, and all of it went up there, with what was said before.
  // The rules of that folder still reach Claude, and what a person types there is a request to that project.
  const job = { root, projectId, sessionId, cwd: given, transcript: sessionId && first.link ? transcriptOf(input, env) : null };
  /** The line about it, once a day. The day is taken when it is said, and a full disk costs this line, never the brief. */
  const unsaved = () => {
    try { return sessionId && !first.link && claimSlot(projectId, "unsavedAt", OPEN_GAP_MS, env) ? notSaved(began, first.reason, root, env) : ""; }
    catch (e) { debug("note:", e?.message); return ""; }
  };

  if (fetchReminder && (!live || !sessionId)) return context(event,REMINDER);
  if (event === "SessionStart") {
    // An update can come without `phd setup`, as the plugin's does. Asked before the worker starts: it tells
    // Devices about this release, and then nothing here shows that an older one was in use.
    const line = endUnaskedSync(env, cfg) ? SWITCHED_OFF.join(" ") : "";
    startReceiver(env, cfg);                              // only where a person switched background sync on
    const { app, bench } = await benchScope(root, cwd, env);
    const inTime = (promise) => within(Promise.resolve(promise).catch((e) => debug("note:", e?.message)), deadline - Date.now());
    // >>> RULE: the brief is asked for before anything that waits for Git, and what Git says gets the time that is left. Git can be slow, and
    // waiting for it once cost the whole brief (#card1612). Without its answer the worker looks for the place itself.
    const asked = api.get("/api/agent/briefing", { query: { project: projectId, app, session: sessionId, event: START_EVENT[input?.source] ?? "start" } });
    asked.catch(() => {});      // looked at below
    const state = readState(env), placed = placeOf({ cfg, env, root, projectId }), inWorktree = worktreeNote(cwd, placed), known = await inTime(placed), place = known || root;
    // housekeeping that must not cost the hook anything: make sure the dashboard knows this device and this checkout
    const unknown = !isRegistered(state, cfg, env) || state.links?.[place]?.projectId !== projectId || !state.links[place].posted;
    if (unknown) detach({ ...job, kind: "start" }, env);      // that worker looks at the skills as well, once the device exists
    try { goesOn(env, state, sessionId); } catch (e) { debug("goes on:", e?.message); }      // a full disk must not cost the brief
    // Pages changed elsewhere are here before Claude edits one, and not only after its first answer.
    const look = !unknown && (!backgroundSync(env) || waitingSessions(state, cfg, { env, except: sessionId, most: 1 }).length > 0);
    // Once for all below: it reads a file in every linked folder. >>> WHY Git only about the ones in this product: with an old branch in each of its
    // services, every session on this computer waited for them, also in a folder that has nothing to do with it (#card1798).
    const product = (dir) => { const up = activeLink(path.dirname(dir), cfg, env).link; return up && up.root !== dir ? product(up.root) : dir; }, top = product(root);
    const links = knownLinks(state, cfg, env, (dir) => holds(top, dir));
    // >>> The skills question travels WITH the brief request, not before it: the brief is what the
    // model is waiting for. A slow or failing answer costs at most SKILLS_GRACE_MS, then it is dropped
    // (the next session start asks again).
    const skills = !unknown && cfg.skillsAuto ? skillsBehind(api, cfg, env, root, links) : null;
    let brief;
    try { brief = await asked; }
    catch (e) {
      debug("brief:", e?.message);
      if (look && passing(e) && !e.neverLeft) detach({ ...job, kind: "docs" }, env);      // it may only be waking up, and a worker can wait
      const copy = passing(e) ? offlineBrief({ cfg, projectId, root: place, here: root, env, app }) : null;
      const why = isPaused(e) ? `PhD Engineer: ${explain(e)}` : copy?.line;
      return context(event, copy?.text ? withNotes(copy.text, await inTime(inWorktree)) : "", [line, unsaved(), why].filter(Boolean).join(" "));
    }
    // >>> RULE: never in a second working copy, and not while nobody knows whether this is one. A branch that brings a `.phd/SOP.md` of its own
    // stops the merge at the one that phd wrote in the repository's own folder (#card1717).
    if (known === root) applySop(root, projectId, brief, env);
    // before a push nobody is asked (lib/gitAccount.mjs), so a worker brings the chosen accounts now
    const accounts = unknown ? [] : accountsDue(state, { root, projectId, links, project: brief?.project, app });
    if (skills && (await within(skills, Math.min(SKILLS_GRACE_MS, deadline - Date.now())))) detach({ ...job, kind: "skills", accounts }, env);
    else if (!unknown) detach({ ...job, kind: look ? "docs" : "accounts", accounts }, env);
    // Beside the notes, not after them. Each bench in the folder of a product has a day of its own, and a slow one does not hide the others.
    const open = lookedAfter({ cfg, env, root, projectId, links }).then((folders) => Promise.all(folders.map((f) => inTime((async () => claimSlot(f.projectId, "openAt", OPEN_GAP_MS, env) && openPoints(f.root, f.projectId, cfg, env))()))));
    // >>> RULE: this look begins when the brief is here. Much of it stops the whole hook until the disk answers, and beside the request a disk in
    // the network cost the brief (#card1715). It never rejects.
    const later = laterServices({ root, cwd, cfg, env, links, quiet: (id) => Date.now() - Date.parse(state.projects[id]?.newAt) < OPEN_GAP_MS });
    const forPerson = async () => {
      const [o, l] = await Promise.all([open, later].map(inTime));
      // the day is taken when it is said: a folder that comes at noon is named at the next start
      // >>> RULE: where the day cannot be written down, as on a full disk, this line is lost and never the brief.
      const says = l && await (async () => claimSlot(l.projectId, "newAt", OPEN_GAP_MS, env))().catch((e) => debug("note:", e?.message));
      return [line, unsaved(), ...(o || []).filter(Boolean).map((p) => `PhD Engineer: ${p.what}. Run phd link --all in ${printable(p.bench)}. It says what to do.`), says && `PhD Engineer: ${l.what}. ${linkNew(l)}.`].filter(Boolean).join(" ");
    };
    const text = typeof brief?.text === "string" ? brief.text.trim() : "";
    if (!text) return context(event, "", await forPerson());
    // >>> The notes are about THIS disk, so the dashboard cannot send them.
    // The one about memory points at the rule in the brief, so without that rule (an older dashboard, a project not marked Frappe) it is not sent.
    // >>> The first one waits for nothing, so it is not among those that get the time that is left: a slow Git has used that up.
    const older = otherSop(root, brief) && `The steps above count: ${SOP_REL} in this folder is not up to date. phd_list_sop has them in full.`;
    const notes = [older, ...await Promise.all([
      inWorktree,
      accountNote({ api, env, root: app ? bench : root, app, projectId, project: brief.project }),
      text.includes("Memory on this bench") && missingMemory(root, app ?? brief.project?.frappeApp ?? null).then(memoryNote),
      later.then((l) => l?.note),
    ].map(inTime))].filter(Boolean).join("\n\n");
    return context(event, withNotes(text, notes), await forPerson());
  }

  if (event === "UserPromptSubmit") {
    const prompt = typeof input?.prompt === "string" ? question(input.prompt) : "";
    const { bench, app, folder } = await benchScope(root, cwd, env), own = readState(env).projects[projectId]?.frappeApp;
    // The app whose memory the digest names (#card1658). null: the project app, in the bench folder and where the project is that one app.
    // Outside a bench it is left out: a clone there can be of any app.
    const inApp = bench ? app ?? (folder === own ? null : folder) : undefined;
    const r = await api.post("/api/agent/prompt", { projectId, sessionId: sessionId ?? undefined, prompt, deviceId: cfg.deviceId || undefined, app: inApp });
    const digest = typeof r?.digest === "string" ? r.digest.trim() : "";
    return context("UserPromptSubmit", clamp(digest, DIGEST_CAP), unsaved());
  }

  if (!sessionId) return "";

  if (event === "PreCompact") {
    if (!job.transcript) return "";
    // Get the transcript up BEFORE it is compacted — inline while there is time, the worker for the rest.
    let done = false;
    try {
      const r = await syncSession({ api, env, deviceId: cfg.deviceId, sessionId, file: job.transcript, cwd: given, projectId });
      done = r.status === "ok";
    } catch (e) { debug("inline sync:", e?.message); }
    if (!done) detach({ ...job, kind: "compact" }, env);
    return "";
  }
  if (event === "PostToolUse") { if (job.transcript) detach({ ...job, kind: "live" }, env); return fetchReminder ? context(event,REMINDER) : ""; }
  if (event === "Stop") { detach({ ...job, kind: "stop" }, env); return ""; }
  if (event === "SessionEnd") { liveForget(env, sessionId); detach({ ...job, kind: "end" }, env); return ""; }
  return "";
}

/* ── the detached worker ─────────────────────────────────────────────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * `phd hook --worker` — the slow half of a hook, in its own process. Nobody reads its output; what
 * it did is recorded in state.json (`lastWorker`, shown by `phd status`) and, with PHD_DEBUG=1,
 * in `<config dir>/hook.log`.
 */
export async function runWorker(env = process.env) {
  const log = (...a) => { if (debugOn(env)) logTo(debugLogFile(env), "[worker]", ...a); };
  let job;
  try { job = JSON.parse(env.PHD_HOOK_PAYLOAD || ""); } catch { return; }
  const forSkills = job?.kind === "start" || job?.kind === "skills", atStart = forSkills || job?.kind === "docs" || job?.kind === "accounts";
  const hardStop = setTimeout(() => process.exit(0), forSkills ? SKILLS_CAP_MS : WORKER_CAP_MS);
  hardStop.unref();
  const done = { kind: job.kind, projectId: job.projectId, at: new Date().toISOString(), ok: true, did: [] };
  const failed = (e) => { done.ok = false; done.error = (isGone(e) ? GONE.what : String(e?.message ?? e)).slice(0, 300); log("failed:", done.error); };
  try {
    if (!await repoRoot(job.root)) return;
    let cfg = loadConfig({ env, cwd: job.root });
    if (!cfg.url || !cfg.token) return;
    if (activeLink(job.root, cfg, env).link?.project !== job.projectId) return;      // unlinked since the hook began (#card1716): nothing of it comes back
    const api = clientFor(cfg, env, { timeoutMs: 30_000 });
    const uploads = !atStart && job.sessionId && job.transcript;
    // >>> RULE: the note names this computer as the later look for it will: with an id also before the first sign-in
    // here (PHD_TOKEN), and with the new one when registering gives it another.
    const note = () => { cfg = loadConfig({ env, cwd: job.root }); if (uploads) expectUpload(env, cfg, { ...job, file: job.transcript, ended: job.kind === "end" }); };
    ensureDeviceIdentity(env);
    note();

    const register = async () => { await registerDevice(api, env); note(); done.did.push("device"); };
    if (!isRegistered(readState(env), cfg, env)) await register();

    // >>> RULE (#card1674): from a second working copy the conversation goes up, and nothing of its files: no folder for Devices, no page, no
    // state of Git, no list of what an app offers. The first answer in the repository's own folder sends them after the merge.
    const place = await placeOf({ cfg, env, root: job.root, projectId: job.projectId }), speaks = place === job.root;
    const link = readState(env).links?.[place];
    if (link?.projectId !== job.projectId || !link.posted) {
      // a clone on a second machine: `.phd.json` came with the repo, the dashboard has not heard of this path yet
      await api.post("/api/agent/link", { deviceId: cfg.deviceId, projectId: job.projectId, path: place, remoteUrl: await remoteOf(place) });
      rememberLink(env, { root: place, projectId: job.projectId, url: cfg.url });
      updateState((s) => { if (s.links?.[place]) s.links[place].posted = true; }, env);
      done.did.push("link");
      // The table of the services takes the place of a folder from its state of Git. After a rename it showed the old name until Claude answered
      // here, and phd link --all found nothing left to do (#card1715).
      if (speaks && atStart) {
        try { done.did.push(`git:${(await pushGit({ api, cfg, env, root: place, projectId: job.projectId })).repos.length}`); }
        catch (e) { log("git", e.message); }
      }
    }
    if (!speaks && readState(env).links?.[job.root]) forgetLink(env, job.root);      // up to 0.3.7 a session made it one of the folders of the project

    const accounts = job.kind === "start" ? accountsDue(readState(env), { root: job.root, projectId: job.projectId, links: knownLinks(readState(env), cfg, env) }) : job.accounts ?? [];
    try { await fewAtATime(accounts, (projectId) => askAccounts({ api, env, projectId })); if (accounts.length) done.did.push(`accounts:${accounts.length}`); }
    catch (e) { log("accounts", e.message); }
    const lookAfter = async () => {
      for (const folder of await lookedAfter({ cfg, env, root: job.root, projectId: job.projectId })) {
        try { const { sent } = await upkeep({ api, cfg, env, ...folder }); if (sent) done.did.push(sent); }
        catch (e) { log("upkeep", folder.root, e.message); if (hopeless(e)) return; }
      }
    };
    if (job.kind === "accounts") return await lookAfter();

    if (uploads) {
      if (job.kind === "stop" || job.kind === "live") await sleep(400);       // the last line (of the turn, of the tool result) may still be on its way to disk
      // >>> WHY a "live" upload does not wait for the lock: another process is uploading this session
      // right now, so what is on disk is on its way already — and a Stop that follows must find the
      // lock free, not held by a queue of mid-turn uploads. Stop and SessionEnd do wait: they are the
      // last chance for the end of a turn.
      const upload = () => syncSession({ api, env, deviceId: cfg.deviceId, sessionId: job.sessionId, file: job.transcript, cwd: job.cwd, projectId: job.projectId, event: job.kind === "end" ? "end" : null, lockWaitMs: job.kind === "live" ? 0 : 20_000 });
      let r;
      try { r = await upload(); }
      catch (e) {
        if (!(e instanceof ApiError && e.status === 404 && /unknown device/i.test(e.body?.error ?? ""))) throw e;
        await register();                               // a token from PHD_TOKEN on a machine that never ran `phd login`
        r = await upload();
      }
      done.did.push(`sync:${r.status}:${r.sent}`);
      // a name or a star that was given before the dashboard had this conversation. Without one there is no request
      if (r.status === "ok") await sendMarks({ api, env, ids: [job.sessionId] }).catch((e) => log("marks", e.message));
      log("sync", job.sessionId, r.status, r.sent, r.reason ?? "");
    }

    const withGit = speaks && (job.kind === "stop" || job.kind === "end") && claimSlot(job.projectId, "gitAt", GIT_GAP_MS, env);
    if (withGit) {
      const g = await pushGit({ api, cfg, env, root: job.root, projectId: job.projectId });
      done.did.push(`git:${g.repos.length}`);
    }
    if (withGit || (speaks && job.kind === "end")) {
      // What a Frappe app offers, for the projects that build on it (#card1670). An app that nobody touched costs one look at the
      // times of its files, and no request.
      // >>> WHY the end of a session does not wait for the minute: a function that the last quick answer took away would be told
      // to the phone app only when somebody works in this folder again.
      for (const folder of await lookedAfter({ cfg, env, root: job.root, projectId: job.projectId })) {      // from the folder of a product, the bench in it too
        try {
          // The table names the branch and the changed files of each app, and nobody opens a session in that bench (#card1715).
          const apps = folder.root !== job.root && claimSlot(folder.projectId, "gitAt", GIT_GAP_MS, env) && await pushGit({ api, cfg, env, ...folder, changedOnly: true });
          if (apps && !apps.same) done.did.push(`git:${apps.repos.length}`);
        } catch (e) { log("git", folder.root, e.message); }
        try {
          const lists = await pushAppApis({ api, cfg, env, ...folder, changedOnly: true });
          for (const a of lists) if (a.failed) log("app-api", a.failed); else done.did.push(`api:${a.app}`);
        } catch (e) { log("app-api", folder.root, e.message); }
      }
    }
    if (atStart || job.kind === "stop" || job.kind === "end") {
      try {
        // Nor does a page come down there: it would be a change that nobody made, and Git brings it with the branch
        if (speaks) await syncDocs({api,cfg,env,root:job.root,projectId:job.projectId,mode:job.kind==="stop"?"sync":"receive",auto:true});
        if (job.kind === "start") startReceiver(env,cfg);      // the first link here: one started before it had nothing to look at
      } catch (e) { log("docs",e.message); }
    }
    let silent = 0;
    if (atStart) for (const w of waitingSessions(readState(env), cfg, { env, except: job.sessionId, most: WAITING_AT_ONCE })) {
      try {
        const r = await syncSession({ api, env, deviceId: cfg.deviceId, ...w });
        done.did.push(`sync:${r.status}:${r.sent}`);
        silent = 0;
      } catch (e) {
        if (e.neverLeft || e.status === 401 || isPaused(e)) throw e;         // the others would fail the same way
        // One that is too large for this line is the first again next time. It holds up neither the others nor the skills.
        failed(e);
        if (e.status === 0 && ++silent === LOST_AFTER) break;
      }
    }
    if (atStart) await lookAfter();      // after the pages: a code index can take minutes
    if (forSkills && cfg.skillsAuto) {
      // one skills job at a time on a machine: a `phd skills update` typed by hand holds the same lock
      const lock = await waitLock(path.join(lockDir(env), "skills.lock"), { staleMs: 15 * 60_000, waitMs: 5_000 });
      if (lock) {
        const beat = setInterval(() => lock.touch(), 60_000);     // one large file can take longer than the lock's stale time
        try {
          const { autoUpdate } = await import("./skillsLibrary.mjs");
          const run = () => autoUpdate({ api, env, deviceId: cfg.deviceId, projectRoots: [job.root, ...knownLinks(readState(env), cfg, env).map((l) => l.root)], declined: cfg.skillsDeclined });
          let r;
          try { r = await run(); }
          catch (e) { if (!UNKNOWN_DEVICE(e)) throw e; await register(); r = await run(); }
          const changed = r.updated.length + r.installed.length;
          if (changed || r.skipped.length || r.error) {
            // what an unattended run did to files on this machine must be visible afterwards: `phd skills status`
            updateState((s) => { s.skillsRun = { at: new Date().toISOString(), updated: r.updated, installed: r.installed, skipped: r.skipped.slice(0, 50), error: r.error }; }, env);
            done.did.push(`skills:${changed}${r.skipped.length ? `:skipped ${r.skipped.length}` : ""}`);
          }
          log("skills", `updated ${r.updated.length}`, `installed ${r.installed.length}`, `skipped ${r.skipped.length}`, r.error ?? "");
          if (r.error) throw new Error(`skills: ${r.error}`);
        } finally { clearInterval(beat); lock.release(); }
      } else log("skills: another phd is installing or updating right now");
    }

    if (!atStart && claimSlot("_device", "filesAt", FILES_GAP_MS, env)) {
      const f = await reportClaudeFiles({ api, env, deviceId: cfg.deviceId, links: knownLinks(readState(env), cfg, env) });
      done.did.push(`files:${f.saved}`);
    }
    if (withGit) await lookAfter();
  } catch (e) { failed(e); } finally {
    try { updateState((s) => { s.lastWorker = done; }, env); } catch { /* nothing left to tell */ }
    clearTimeout(hardStop);
  }
}
