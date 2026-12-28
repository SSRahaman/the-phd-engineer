/**
 * `phd pull` — bring a Claude Code session that was synced from ANOTHER machine onto this one, so
 * `claude --resume <id>` works here.
 *
 *   GET /api/claude/sessions?project=<id>&limit=30   the project's sessions, most recently active first
 *                                                    (limit=500, the dashboard's cap, when none of 30 is yours)
 *   GET /api/claude/sessions/<id>/raw                the transcript bytes exactly as they were uploaded
 *
 * The file is written where Claude Code looks for it: `~/.claude/projects/<encoded cwd>/<id>.jsonl`.
 *
 * >>> RULE: NEVER LOSE LOCAL WORK. A transcript on this machine may hold turns the dashboard has
 * not seen. The two copies are compared byte for byte before anything is written:
 *   identical                → nothing to do
 *   local is a prefix        → the server copy is the same session, further along: take it
 *   server copy is a prefix  → THIS machine is ahead: nothing is written (`phd sync` sends the rest)
 *   anything else            → they have diverged: refuse. `--force` takes the server copy, and
 *                              first keeps the local file as `<id>.jsonl.bak-<timestamp>`.
 *
 * >>> After a pull the sync offset for that session is set to the file's size: server and local
 * are identical, so the next Stop hook uploads only what this machine adds — no 409 round trip.
 *
 * >>> The transcript is machine A's, verbatim: every path recorded in it (`cwd`, files read,
 * commands run) is a path on THAT machine. It is not rewritten — the bytes must stay identical
 * to the dashboard's copy for the offset protocol to hold.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { ApiError } from "./api.mjs";
import { Fail } from "./log.mjs";
import { claudeProjectsDir } from "./paths.mjs";
import { encodeCwd, SESSION_ID } from "./sessions.mjs";
import { updateState } from "./state.mjs";

/** How many sessions a list shows at first, and the most the dashboard sends in one answer (src/lib/claude/sessions.ts). */
export const FIRST_PAGE = 30;
export const MOST = 500;

/** The project's synced sessions, most recently active first. */
export async function remoteSessions(api, projectId, limit = FIRST_PAGE) {
  const r = await api.get("/api/claude/sessions", { query: { project: projectId, limit } });
  return Array.isArray(r?.sessions) ? r.sessions : [];
}

/**
 * The sessions to choose from: the 30 most recently active — or, when none of those is the
 * signed-in person's own and there may be more, as many as the dashboard sends (500).
 * >>> WHY: in a busy team project 30 newer sessions by others would hide the person's own, and
 * `phd pull` would say none is theirs. → `{ sessions, complete }`: `complete` false means the
 * dashboard may hold older sessions than these.
 */
export async function sessionsToChooseFrom(api, projectId, myId, { all = false } = {}) {
  let sessions = all ? [] : await remoteSessions(api, projectId, FIRST_PAGE);
  if (all || (sessions.length >= FIRST_PAGE && ownersKnown(sessions) && !sessions.some((s) => ownership(s, myId) === "mine"))) {
    sessions = await remoteSessions(api, projectId, MOST);
    return { sessions, complete: sessions.length < MOST };
  }
  return { sessions, complete: sessions.length < FIRST_PAGE };
}

/** The id of the person this machine is signed in as (`GET /api/auth/me`), or null for a token with no person. */
export async function signedInUserId(api) {
  const me = await api.get("/api/auth/me");
  return typeof me?.user?.id === "string" && me.user.id ? me.user.id : null;
}

/** A dashboard from before sessions had owners sends no `userId` at all. */
const ownersKnown = (sessions) => sessions.some((s) => s && typeof s === "object" && "userId" in s);

/**
 * Whose session this is, seen from the signed-in person: "mine", "theirs", or "unknown" (no owner
 * recorded — a session synced before sessions had owners, or a dashboard that does not say).
 */
export function ownership(session, myId) {
  if (!session || !("userId" in session)) return "unknown";
  if ((session.userId ?? null) === (myId ?? null)) return "mine";
  return session.userId == null ? "unknown" : "theirs";
}

/**
 * The session `phd pull` takes when no id is given: the newest one the signed-in person owns.
 * >>> RESTRICTION: "most recently active" alone is not enough. Anyone who may write to the project
 * can sync a session into it, date its transcript in the future so it sorts first, and name their
 * device like yours — and `claude --resume` would then load THEIR text as your conversation. So the
 * default is limited to sessions whose owner (`userId`, set by the dashboard from the device that
 * first sent it) is the person signed in here. A dashboard that records no owners at all keeps the
 * old behaviour (the newest), since there is nothing to compare.
 * @returns {object | null}
 */
export function defaultSession(sessions, myId) {
  if (!ownersKnown(sessions)) return sessions[0] ?? null;
  return sessions.find((s) => ownership(s, myId) === "mine") ?? null;
}

/** The owner of one session, from the dashboard's session detail; undefined when it cannot be told. */
export async function ownerOf(api, id) {
  try {
    const r = await api.get(`/api/claude/sessions/${encodeURIComponent(id)}`, { query: { turns: 1 } });
    return r?.session && "userId" in r.session ? { userId: r.session.userId ?? null, deviceName: r.session.deviceName ?? null, project: r.project ?? null } : undefined;
  } catch { return undefined; }
}

/** The transcript as the dashboard holds it. A session it does not know is a `Fail`, not a crash. */
export async function fetchTranscript(api, id) {
  const endpoint = `/api/claude/sessions/${encodeURIComponent(id)}/raw`;
  // generous: a long session is many megabytes
  const res = await api.request("GET", endpoint, { raw: "bytes", timeoutMs: 300_000, headers: { accept: "application/x-ndjson, application/json" } });
  if (res.status === 404) throw new Fail(`the dashboard has no session ${id}`, { fix: "phd pull --list     (the sessions it has for this project)" });
  if (!res.ok) {
    let data = null;
    try { data = JSON.parse(res.body.toString("utf8")); } catch { /* the status says enough */ }
    throw new ApiError(`GET ${endpoint} → ${res.status}${typeof data?.error === "string" ? `: ${data.error.slice(0, 300)}` : ""}`, { status: res.status, code: typeof data?.code === "string" ? data.code : "http", body: data });
  }
  const bytes = res.body;
  // >>> A sign-in page or a proxy's error answered with 200 must never land in ~/.claude as a "transcript".
  if (bytes.length === 0) throw new Fail(`the dashboard's copy of session ${id} is empty — nothing to pull`, { fix: "on the machine that has it: phd sync" });
  if (bytes[0] !== 0x7b || bytes[bytes.length - 1] !== 0x0a) throw new Fail(`the dashboard did not answer with a transcript for session ${id} — nothing was written`, { fix: "phd doctor" });
  return bytes;
}

/** Where Claude Code keeps (and looks for) the transcript of `id` for sessions run in `cwd`. */
export const localTranscriptPath = (env, cwd, id) => path.join(claudeProjectsDir(env), encodeCwd(cwd), `${id}.jsonl`);

/** How the local file relates to the server copy. */
export function compareCopies(local, remote) {
  if (local === null) return "absent";
  if (local.length === remote.length) return local.equals(remote) ? "identical" : "diverged";
  if (local.length < remote.length) return remote.subarray(0, local.length).equals(local) ? "local-is-prefix" : "diverged";
  return local.subarray(0, remote.length).equals(remote) ? "server-is-prefix" : "diverged";
}

function writePrivate(file, bytes) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows has no POSIX modes */ }
}

const stampNow = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

/**
 * @returns {Promise<{ outcome: "written"|"updated"|"identical"|"local-ahead"|"replaced", file: string, bytes: number, localBytes: number, backup?: string }>}
 * @throws {Fail} when the copies diverged and `force` is not set
 */
export async function pullSession({ api, env = process.env, cwd, id, projectId = null, force = false }) {
  if (!SESSION_ID.test(id)) throw new Fail(`"${id}" is not a session id`, { fix: "phd pull --list" });
  const remote = await fetchTranscript(api, id);
  const file = localTranscriptPath(env, cwd, id);
  let local = null;
  try { local = readFileSync(file); } catch { /* not on this machine yet */ }
  const relation = compareCopies(local, remote);
  const result = { file, bytes: remote.length, localBytes: local?.length ?? 0 };

  // Both copies share their first `offset` bytes: the next upload continues from there.
  // `pulledCwd` — the transcript's own first lines name machine A's folder, so `phd sync` could
  // not tell from the file that it belongs to THIS folder; the state remembers it.
  const remember = (offset, size) => updateState((s) => {
    const now = new Date().toISOString();
    s.sessions[id] = { ...s.sessions[id], file, offset, size, projectId: projectId ?? s.sessions[id]?.projectId ?? null, syncedAt: now, pulledAt: now, pulledCwd: cwd, blocked: null, diverged: null };
  }, env);

  if (relation === "identical") { remember(remote.length, remote.length); return { ...result, outcome: "identical" }; }
  if (relation === "server-is-prefix") { remember(remote.length, local.length); return { ...result, outcome: "local-ahead" }; }
  if (relation === "diverged" && !force) {
    throw new Fail(`this machine already has a different copy of session ${id} (${local.length} bytes here, ${remote.length} on the dashboard) — nothing was changed`, {
      fix: `phd pull ${id} --force     takes the dashboard's copy; the local file is kept as ${path.basename(file)}.bak-<timestamp>`,
    });
  }
  if (local !== null) {
    // >>> The comparison was made on what was read a moment ago. A session that is OPEN here keeps
    // appending; replacing the file now would drop those lines without anyone noticing.
    let size = -1;
    try { size = statSync(file).size; } catch { /* gone: nothing to lose */ }
    if (size !== -1 && size !== local.length) throw new Fail(`the local transcript of session ${id} changed while it was being compared — is that session open on this machine? Nothing was changed`, { fix: "close it (or let it finish its turn), then: phd pull " + id });
  }
  if (relation === "diverged") {
    result.backup = `${file}.bak-${stampNow()}`;
    if (existsSync(result.backup)) result.backup += `-${randomBytes(2).toString("hex")}`;
    renameSync(file, result.backup);
  }
  writePrivate(file, remote);
  remember(remote.length, remote.length);
  return { ...result, outcome: relation === "absent" ? "written" : relation === "local-is-prefix" ? "updated" : "replaced" };
}
