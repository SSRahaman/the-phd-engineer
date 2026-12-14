/**
 * `phd hook <Event>` — what Claude Code runs at SessionStart, UserPromptSubmit, PreCompact, Stop
 * and SessionEnd. This is how the SOP reaches the model without the model having to remember it,
 * and how a session's transcript reaches the dashboard without anyone running a command.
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
 *          PreCompact / Stop / SessionEnd: NOTHING. PreCompact's stdout would be read as extra
 *          compaction instructions; the other two ignore it.
 *   exit   always 0. (Exit 2 would block the prompt / the stop / the compaction.)
 *
 * >>> RESTRICTION: the token never enters the worker's argv or payload — the worker loads the
 * config file itself.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { ApiError, createApi } from "./api.mjs";
import { reportClaudeFiles } from "./claudeFiles.mjs";
import { loadConfig } from "./config.mjs";
import { isRegistered, registerDevice } from "./device.mjs";
import { debug, debugOn, logTo } from "./log.mjs";
import { claudeProjectsDir, debugLogFile } from "./paths.mjs";
import { activeLink, benchScope, knownLinks, rememberLink } from "./project.mjs";
import { pushGit } from "./push.mjs";
import { encodeCwd, SESSION_ID, syncSession } from "./sessions.mjs";
import { applySop } from "./sop.mjs";
import { claimSlot, readState, updateState } from "./state.mjs";

export const BUDGET_MS = 4000;
const CONTEXT_CAP = 9900;          // Claude Code cuts additionalContext at 10,000 characters
const DIGEST_CAP = 900;
const GIT_GAP_MS = 60_000;         // Stop fires after every turn; one git snapshot a minute is plenty
const FILES_GAP_MS = 10 * 60_000;
const WORKER_CAP_MS = 5 * 60_000;

/** SessionStart `source` → the briefing's `event`. `clear` starts over; anything unknown is a start. */
const START_EVENT = { startup: "start", resume: "resume", compact: "compact", clear: "start", fork: "resume" };

export function budgetMs(env = process.env) {
  const n = Number(env.PHD_HOOK_BUDGET_MS);
  return Number.isFinite(n) && n >= 200 && n <= 30_000 ? n : BUDGET_MS;
}

const clamp = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s);
const context = (event, text) => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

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
export async function handleHook(eventArg, input, { env = process.env, started = Date.now() } = {}) {
  const event = typeof input?.hook_event_name === "string" ? input.hook_event_name : eventArg;
  const cwd = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const cfg = loadConfig({ env, cwd });
  if (!cfg.url || !cfg.token) { debug("not signed in — nothing to do"); return ""; }

  // The project folder Claude Code was started in wins over wherever the shell has since cd'ed to.
  let found = { link: null, reason: "not-linked" };
  for (const dir of [...new Set([env.CLAUDE_PROJECT_DIR, cwd].filter(Boolean))]) {
    found = activeLink(dir, cfg);
    if (found.link) break;
  }
  if (!found.link) { debug(`not linked (${found.reason}) — nothing to do`); return ""; }
  const { root, project: projectId } = found.link;
  const sessionId = typeof input?.session_id === "string" && SESSION_ID.test(input.session_id) ? input.session_id : null;
  const deadline = started + budgetMs(env) - 400;      // leave time to print and exit
  const api = createApi({ url: cfg.url, token: cfg.token, deadline });
  const job = { root, projectId, sessionId, cwd, transcript: sessionId ? transcriptOf(input, env) : null };

  if (event === "SessionStart") {
    const { app } = await benchScope(root, cwd);
    const state = readState(env);
    // housekeeping that must not cost the hook anything: make sure the dashboard knows this device and this checkout
    if (!isRegistered(state, cfg) || state.links?.[root]?.projectId !== projectId || !state.links[root].posted) detach({ ...job, kind: "start" }, env);
    const brief = await api.get("/api/agent/briefing", { query: { project: projectId, app, session: sessionId, event: START_EVENT[input?.source] ?? "start" } });
    applySop(root, projectId, brief, env);
    const text = typeof brief?.text === "string" ? brief.text.trim() : "";
    return text ? context("SessionStart", clamp(text, CONTEXT_CAP)) : "";
  }

  if (event === "UserPromptSubmit") {
    const prompt = typeof input?.prompt === "string" ? input.prompt.slice(0, 8000) : "";
    const r = await api.post("/api/agent/prompt", { projectId, sessionId: sessionId ?? undefined, prompt, deviceId: cfg.deviceId || undefined });
    const digest = typeof r?.digest === "string" ? r.digest.trim() : "";
    return digest ? context("UserPromptSubmit", clamp(digest, DIGEST_CAP)) : "";
  }

  if (!sessionId) return "";

  if (event === "PreCompact") {
    // Get the transcript up BEFORE it is compacted — inline while there is time, the worker for the rest.
    let done = false;
    try {
      const r = await syncSession({ api, env, deviceId: cfg.deviceId, sessionId, file: job.transcript, cwd, projectId });
      done = r.status === "ok";
    } catch (e) { debug("inline sync:", e?.message); }
    if (!done) detach({ ...job, kind: "compact" }, env);
    return "";
  }
  if (event === "Stop") { detach({ ...job, kind: "stop" }, env); return ""; }
  if (event === "SessionEnd") { detach({ ...job, kind: "end" }, env); return ""; }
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
  const hardStop = setTimeout(() => process.exit(0), WORKER_CAP_MS);
  hardStop.unref();
  const log = (...a) => { if (debugOn(env)) logTo(debugLogFile(env), "[worker]", ...a); };
  let job;
  try { job = JSON.parse(env.PHD_HOOK_PAYLOAD || ""); } catch { return; }
  const done = { kind: job.kind, projectId: job.projectId, at: new Date().toISOString(), ok: true, did: [] };
  try {
    let cfg = loadConfig({ env, cwd: job.root });
    if (!cfg.url || !cfg.token) return;
    const api = createApi({ url: cfg.url, token: cfg.token, timeoutMs: 30_000 });

    const register = async () => { await registerDevice(api, env); cfg = loadConfig({ env, cwd: job.root }); done.did.push("device"); };
    if (!isRegistered(readState(env), cfg)) await register();

    const link = readState(env).links?.[job.root];
    if (link?.projectId !== job.projectId || !link.posted) {
      // a clone on a second machine: `.phd.json` came with the repo, the dashboard has not heard of this path yet
      await api.post("/api/agent/link", { deviceId: cfg.deviceId, projectId: job.projectId, path: job.root });
      rememberLink(env, { root: job.root, projectId: job.projectId, url: cfg.url });
      updateState((s) => { if (s.links?.[job.root]) s.links[job.root].posted = true; }, env);
      done.did.push("link");
    }

    if (job.kind !== "start" && job.sessionId && job.transcript) {
      if (job.kind === "stop") await sleep(400);       // the last line of the turn may still be on its way to disk
      const upload = () => syncSession({ api, env, deviceId: cfg.deviceId, sessionId: job.sessionId, file: job.transcript, cwd: job.cwd, projectId: job.projectId, event: job.kind === "end" ? "end" : null, lockWaitMs: 20_000 });
      let r;
      try { r = await upload(); }
      catch (e) {
        if (!(e instanceof ApiError && e.status === 404 && /unknown device/i.test(e.body?.error ?? ""))) throw e;
        await register();                               // a token from PHD_TOKEN on a machine that never ran `phd login`
        r = await upload();
      }
      done.did.push(`sync:${r.status}:${r.sent}`);
      log("sync", job.sessionId, r.status, r.sent, r.reason ?? "");
    }

    if ((job.kind === "stop" || job.kind === "end") && claimSlot(job.projectId, "gitAt", GIT_GAP_MS, env)) {
      const g = await pushGit({ api, cfg, env, root: job.root, projectId: job.projectId });
      done.did.push(`git:${g.repos.length}`);
    }
    if (job.kind !== "start" && claimSlot("_device", "filesAt", FILES_GAP_MS, env)) {
      const f = await reportClaudeFiles({ api, env, deviceId: cfg.deviceId, links: knownLinks(readState(env), cfg) });
      done.did.push(`files:${f.saved}`);
    }
  } catch (e) {
    done.ok = false;
    done.error = String(e?.message ?? e).slice(0, 300);
    log("failed:", done.error);
  } finally {
    try { updateState((s) => { s.lastWorker = done; }, env); } catch { /* nothing left to tell */ }
    clearTimeout(hardStop);
  }
}

/** Read all of stdin, but never wait on a terminal or a pipe nobody closes. */
export function readStdin(maxMs = 1000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    const finish = () => { clearTimeout(timer); resolve(data); };
    const timer = setTimeout(finish, maxMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => { data += d; });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}
