/**
 * Claude Code transcripts → the dashboard, incrementally.
 *
 * Claude Code appends one JSON line per event to `~/.claude/projects/<encoded cwd>/<session>.jsonl`.
 * `syncSession()` uploads what the dashboard does not have yet:
 *
 *   POST /api/claude/sync { deviceId, sessionId, cwd, projectId?, gitBranch?, model?, offset, chunk, event? }
 *     · `offset` — BYTE offset of `chunk` in the file · `chunk` — WHOLE lines, ≤ 4 MiB of UTF-8
 *       (one single line may be up to 24 MiB when it is sent alone)
 *     → 200 { byteCount, turnCount, projectId, added }
 *     → 409 { expectedOffset, busy? }   "the stored copy ends somewhere else — continue from there"
 *
 * >>> WHY it is safe to run twice, half-way, or from two processes at once: the SERVER'S offset
 * check is the correctness guarantee. A piece that does not start where the stored copy ends is
 * refused, and the refusal says where to continue. The offset kept in state.json is only a cache
 * of that answer (delete it and the first request re-learns it), and the per-session lock file is
 * only there to avoid uploading the same megabytes twice for nothing.
 *
 * >>> RULE: only COMPLETE lines are ever sent. The last line of a live transcript may be half
 * written; it is left for the next run. Every offset the agent continues from is checked to sit
 * on a line boundary of the local file — if the server expects an offset that is not one (or is
 * past the end of the file), the two copies have diverged and the upload STOPS instead of
 * appending bytes that would corrupt the stored transcript.
 *
 * >>> RULE (409): `busy: true`, or an `expectedOffset` equal to the offset just sent, means
 * another upload of that very piece is in flight. Stop and leave it to the next run. Never loop.
 *
 * >>> RESTRICTION: a transcript is whatever the model read — file contents, command output. It is
 * uploaded as bytes; nothing in it is interpreted here beyond finding line ends and two metadata
 * fields (`gitBranch`, `model`).
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { ApiError, isPaused } from "./api.mjs";
import { sameDashboard, shownUrl } from "./config.mjs";
import { waitLock } from "./lock.mjs";
import { Fail, printable } from "./log.mjs";
import { asOnDisk, claudeProjectsDir, lockDir } from "./paths.mjs";
import { activeLink, findLink, foldersApart, knownLinks, one, sameLink } from "./project.mjs";
import { readState, updateState } from "./state.mjs";

/** A chunk of SEVERAL lines may be at most 4 MiB (4,194,304 bytes of UTF-8); stay clearly under it. */
export const MAX_CHUNK_BYTES = 4_000_000;
/**
 * One line longer than a chunk (a pasted screenshot is base64 INSIDE one JSON line) cannot be
 * split — half a line is not JSON. The server takes such a line when it is sent ALONE: exactly
 * one line (one trailing "\n", none before), up to 24 MiB — the same number as here. A chunk of
 * several lines over 4 MiB is still refused ("must be sent alone"), so `nextChunk` never mixes
 * a long line with its neighbours.
 *
 * >>> RULE: a session is "blocked" only for a line the server really refuses: one over this
 * limit (never offered), one whose JSON request would pass `MAX_BODY_BYTES` (never offered), or
 * one the server answered 400/413 for. The offset is remembered, so a hook does not push the
 * same megabytes again on every turn; `phd sync` by hand offers it once more.
 *
 * >>> RULE (403): the dashboard refuses the SESSION, not a line — it was started on another
 * person's device, or this sign-in belongs to another machine or may not write. Sending it again
 * on every Stop hook changes nothing, so it is remembered as blocked (`refused`, with the server's
 * own sentence) and the hooks leave it alone until this machine signs in again (`phd login`
 * re-registers the device, which is newer than the refusal) or `phd sync` offers it by hand.
 * `phd status` lists it with the reason.
 */
export const MAX_LINE_BYTES = 24 * 1024 * 1024;
/** The whole JSON request may be at most 32,000,000 bytes — a line full of quotes grows when escaped. */
export const MAX_BODY_BYTES = 32_000_000;
export const SESSION_ID = /^[A-Za-z0-9._-]{8,120}$/;
const MAX_CONFLICTS = 3;

const dashes = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-");
/** How Claude Code names a project folder: every character that is not a letter or digit becomes `-`. An "é" is one sign for it, also where the Finder stored two (#card1717). */
export const encodeCwd = (cwd) => dashes(String(cwd).normalize("NFC"));
/** Its name there, and the one that `phd pull` up to 0.3.7 made from the spelling of the disk. A folder without such a letter has one name. */
const bothNames = (dir) => [...new Set([encodeCwd(dir), dashes(asOnDisk(dir))])];
/** A session can lie under both names. Claude Code goes on with the copy that lies where it looks. The other one stays behind, and would count as diverged. */
const inPlace = (t) => t.dir === encodeCwd(t.cwd);

const jsonString = (raw) => { try { return JSON.parse(`"${raw}"`); } catch { return null; } };

/**
 * `cwd` (and the branch) a transcript was recorded in — from its first lines, without parsing megabytes.
 * >>> RULE (#card1797): it reads on until a folder is named. In a line it stands behind the text of the message, and a first question with a
 * picture in it is longer than the first piece. `shop/api` without a link then counted for the linked `shop-api`, because Claude Code has one
 * name for both, and the conversation was sent.
 */
export function transcriptHead(file) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return { cwd: null, gitBranch: null }; }
  try {
    for (let size = 262_144; ; size *= 4) {
      const buf = Buffer.alloc(size), n = readSync(fd, buf, 0, size, 0), text = buf.toString("utf8", 0, n);
      const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(text);
      if (!cwd && n === size && size <= MAX_LINE_BYTES) continue;
      const branch = /"gitBranch":"((?:[^"\\]|\\.)*)"/.exec(text);
      return { cwd: cwd ? jsonString(cwd[1]) : null, gitBranch: branch ? jsonString(branch[1]) || null : null };
    }
  } finally { closeSync(fd); }
}

/** The newest `gitBranch` / `model` mentioned in a chunk (top-level keys only: nested text has its quotes escaped). */
export function chunkMeta(chunk) {
  const tail = chunk.length > 300_000 ? chunk.slice(-300_000) : chunk;
  const last = (re) => { let m, v = null; while ((m = re.exec(tail))) v = m[1]; return v; };
  const branch = last(/"gitBranch":"((?:[^"\\]|\\.){1,200})"/g);
  const model = last(/"model":"([A-Za-z0-9._:@/\-[\]]{1,80})"/g);
  return { gitBranch: branch ? jsonString(branch) || undefined : undefined, model: model || undefined };
}

/** Every transcript on this machine: `[{ sessionId, file, dir, size, mtimeMs }]`. Sub-agent transcripts (in sub-folders) are not sessions. */
export function listTranscripts(env = process.env, { dirs = null } = {}) {
  const base = claudeProjectsDir(env);
  let names = dirs;
  if (!names) { try { names = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } }
  const out = [];
  for (const dir of names) {
    let files;
    try { files = readdirSync(path.join(base, dir), { withFileTypes: true }); } catch { continue; }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const sessionId = f.name.slice(0, -6);
      if (!SESSION_ID.test(sessionId)) continue;
      const file = path.join(base, dir, f.name);
      try { const s = statSync(file); out.push({ sessionId, file, dir, size: s.size, mtimeMs: s.mtimeMs }); } catch { /* vanished */ }
    }
  }
  return out;
}

const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);

/**
 * A folder that is gone counts for the linked one around it (`link`), as a worktree does after the merge. Had it a project of its own? What this
 * computer remembers says so: where the session went before, the link of the folder, and what the last code index of `link` left out for that reason.
 *
 * >>> RULE (#card1797): then its sessions are not those of the folder around it. After a service was renamed or moved away, `phd sync` there and
 * each hook of a session that still ran took them for the product, also those of a client's folder that was linked to another dashboard.
 */
export function hadOwnProject(state, { cwd, sessionId }, link) {
  // a worktree that Claude Code made there is a copy of that very folder, also when its link names another project by now
  if (existsSync(cwd) || within(one(cwd), one(path.join(link.root, ".claude", "worktrees")))) return false;
  const sent = state.sessions[sessionId]?.projectId, known = state.projects[link.project];
  const was = (dir) => one(dir) !== one(link.root) && within(one(dir), one(link.root)) && within(one(cwd), one(dir));
  return (!!sent && sent !== link.project)
    || Object.entries(state.links ?? {}).some(([dir, l]) => l.projectId && (l.projectId !== link.project || (link.url && !sameDashboard(l.url, link.url))) && was(dir))
    || (known?.told?.root === link.root && foldersApart(known).some(was));
}

/**
 * Transcripts of sessions that ran in `root` or a folder inside it.
 * >>> The folder name is a LOSSY encoding (`/a/b-c` and `/a/b/c` collide), so it only narrows the
 * search; each transcript's own recorded `cwd` decides.
 * >>> EXCEPT a transcript brought here by `phd pull`: its first lines record the OTHER machine's
 * folder. The state remembers which local folder it was pulled into (`pulledCwd`), and that wins.
 *
 * >>> RULE: the nearest `.phd.json` above that folder names the project, here as in the hooks. A service in a master folder,
 * or an app with a project of its own, keeps its sessions. One that belongs to another dashboard is never sent to this one.
 */
export function transcriptsForRoot(env, root) {
  const names = bothNames(root);
  let dirs;
  try { dirs = readdirSync(claudeProjectsDir(env), { withFileTypes: true }).filter((d) => d.isDirectory() && names.some((n) => d.name === n || d.name.startsWith(n + "-"))).map((d) => d.name); } catch { return []; }
  const state = readState(env), mine = findLink(root, env), links = new Map();
  const linkAt = (cwd) => { if (!links.has(cwd)) links.set(cwd, findLink(cwd, env)); return links.get(cwd); };      // hundreds of sessions can be from one folder
  const itsOwn = (t) => { const l = linkAt(t.cwd); return sameLink(l, mine) && !(l && hadOwnProject(state, t, l)); };
  const found = listTranscripts(env, { dirs }).map((t) => ({ ...t, cwd: pulledCwd(state.sessions, t) ?? transcriptHead(t.file).cwd })).filter((t) => (t.cwd ? within(one(t.cwd), one(root)) && itsOwn(t) : names.includes(t.dir))).map((t) => ({ ...t, cwd: t.cwd ?? root }));
  if (names.length === 1) return found;
  return found.filter((t) => inPlace(t) || !found.some((o) => o.sessionId === t.sessionId && inPlace(o)));
}

const pulledCwd = (sessions, t) => (sessions[t.sessionId]?.pulledCwd && sessions[t.sessionId].file === t.file ? sessions[t.sessionId].pulledCwd : null);

/** Find one session's transcript anywhere on the machine. `root`: a file that names no folder counts for this one when it lies under its name, as in `transcriptsForRoot`. */
export function findTranscript(env, sessionId, root = null) {
  if (!SESSION_ID.test(sessionId)) return null;
  const known = readState(env).sessions, names = root ? bothNames(root) : [];
  const found = listTranscripts(env).filter((t) => t.sessionId === sessionId).map((t) => ({ ...t, cwd: pulledCwd(known, t) ?? transcriptHead(t.file).cwd ?? (names.includes(t.dir) ? root : null) }));
  // the first one, but not when it is the copy under the other name of a folder
  return found.find((t) => inPlace(t) && bothNames(t.cwd).includes(found[0].dir)) ?? found[0] ?? null;
}

/**
 * One session by its id, with the project it goes to. Null: it is not on this computer. `root`: the linked folder in which somebody asks.
 *
 * >>> RULE (#card1797): the folder it ran in decides, as for every other session, never the one in which somebody asks. What was done in a folder
 * that is not linked to this dashboard stays on this computer. By its id it was sent, and stood under the project that was open just then.
 * When that folder is gone, as a worktree is after the merge, it goes where a hook noted it for, or where this computer sent it before, if that
 * project is still linked here. `phd sync` tells a person to delete a diverged one on its page and to send it again: a refusal then came too late.
 */
export function sessionById(env, cfg, sessionId, root = null) {
  const state = readState(env), t = findTranscript(env, sessionId, root), noted = waitingSessions(state, cfg, { env }).find((w) => w.sessionId === sessionId);
  if (!t || noted) return t && { ...t, ...noted };
  if (!t.cwd) throw new Fail("This session does not say in which folder it ran, so phd cannot tell its project, and nothing was sent. Ask for it in the folder of its project.");
  const { link, found } = activeLink(t.cwd, cfg, env), ran = `This session ran in ${printable(t.cwd)}. That folder is`;
  if (link && !hadOwnProject(state, t, link)) return { ...t, root: link.root, projectId: link.project };
  const gone = !found && !existsSync(t.cwd), asked = root && activeLink(root, cfg, env).link;
  const before = gone && [...(asked ? [{ root: asked.root, projectId: asked.project }] : []), ...knownLinks(state, cfg, env)].find((l) => l.projectId === state.sessions[sessionId]?.projectId);
  if (before) return { ...t, ...before };
  if (gone) throw new Fail(`${ran} not there any more, so phd cannot tell its project, and nothing was sent. If you moved it, move it back and try again.`);
  throw new Fail(`${ran} ${found?.url ? `linked to another dashboard (${shownUrl(found.url)})` : "not linked to a project of this dashboard"}, so nothing was sent. If it belongs here, run phd link in that folder first.`);
}

const onLineBoundary = (fd, pos) => {
  if (pos === 0) return true;
  const b = Buffer.alloc(1);
  return readSync(fd, b, 0, 1, pos - 1) === 1 && b[0] === 0x0a;
};

/**
 * The next piece to send from `offset`: as many WHOLE lines as fit in a chunk.
 * @returns {{ bytes: number, chunk?: string, oversize?: boolean, blocked?: string }}
 *   bytes 0 = nothing complete to send yet (end of file, or the last line is still being written)
 */
export function nextChunk(fd, offset, limit = MAX_CHUNK_BYTES, lineLimit = MAX_LINE_BYTES) {
  let buf = Buffer.alloc(limit);
  let n = readSync(fd, buf, 0, limit, offset);
  if (n === 0) return { bytes: 0 };
  let end = buf.lastIndexOf(0x0a, n - 1);
  let oversize = false;
  if (end < 0) {
    if (n < limit) return { bytes: 0 };                       // a torn last line — next run
    // one line longer than a chunk: find where it ends
    const parts = [buf.subarray(0, n)];
    let total = n;
    const step = Buffer.alloc(1_048_576);
    const tooLong = () => ({ bytes: 0, blocked: `one transcript line is larger than ${(lineLimit / 1048576).toFixed(lineLimit % 1048576 ? 1 : 0)} MiB — more than the dashboard accepts for a single line` });
    for (;;) {
      if (total > lineLimit) return tooLong();
      const got = readSync(fd, step, 0, step.length, offset + total);
      if (got === 0) return { bytes: 0 };                      // still being written
      const nl = step.indexOf(0x0a);
      if (nl >= 0 && nl < got) { parts.push(Buffer.from(step.subarray(0, nl + 1))); total += nl + 1; break; }
      parts.push(Buffer.from(step.subarray(0, got))); total += got;
    }
    if (total > lineLimit) return tooLong();                   // the newline was inside the last megabyte read
    buf = Buffer.concat(parts, total); n = total; end = total - 1; oversize = true;
  }
  const bytes = end + 1;
  const chunk = buf.toString("utf8", 0, bytes);
  // Invalid UTF-8 decodes to U+FFFD, which re-encodes to a different length: the server would count
  // other bytes than the file has, and every later offset would be wrong.
  if (Buffer.byteLength(chunk, "utf8") !== bytes) return { bytes: 0, blocked: "the transcript is not valid UTF-8 at this point" };
  return { bytes, chunk, oversize };
}

/* ── sessions that wait to be sent ───────────────────────────────────────────────────── */

/** In one run. After weeks without a connection a session start must not send for an hour: the next one goes on. */
export const WAITING_AT_ONCE = 20;

/**
 * Note that this session has something to send, and whether it has ended. `syncSession` takes the note away.
 *
 * >>> RULE: before the first request, never after one failed. No hook runs any more for a session that has
 * ended, and the connection, this process or the computer may be gone a moment later (#card1410).
 */
export function expectUpload(env, cfg, { sessionId, file, cwd, root, projectId, ended = false }) {
  updateState((s) => {
    const known = s.sessions[sessionId];
    const waits = { root, cwd, projectId, url: cfg.url, deviceId: cfg.deviceId, ended: ended || !!known?.waits?.ended, since: new Date().toISOString() };
    s.sessions[sessionId] = { ...known, file, waits };
  }, env);
}

/** The session runs again (`claude --resume`): what waits is still sent, but it has not ended. */
export function goesOn(env, state, sessionId) {
  if (state.sessions[sessionId]?.waits?.ended) updateState((s) => { const w = s.sessions[sessionId]?.waits; if (w) w.ended = false; }, env);
}

/**
 * The sessions of this computer that wait to be sent, newest first, at most `most`. `except`: the one that is running.
 *
 * >>> RESTRICTION: only what a hook noted, never an old transcript that is merely there: it can be from before the
 * folder was linked. And only to the dashboard and the sign-in it was noted for, while its folder is linked to that project.
 */
export function waitingSessions(state, cfg, { env, except = null, most = Infinity } = {}) {
  const linked = (w) => !existsSync(w.root) || activeLink(w.root, cfg, env).link?.project === w.projectId;
  const noted = Object.entries(state.sessions).filter(([id, s]) => s.waits && id !== except).sort(([, a], [, b]) => b.waits.since.localeCompare(a.waits.since));
  const out = [];
  for (const [sessionId, { file, waits: w }] of noted) {
    if (out.length === most) break;
    if (w.deviceId === cfg.deviceId && sameDashboard(w.url, cfg.url) && linked(w)) out.push({ sessionId, file, cwd: w.cwd, projectId: w.projectId });
  }
  return out;
}

/**
 * Upload what is new in one transcript, and the end of a session that ended without a connection.
 *
 * @param {object} o
 * @param {object} o.api            from createApi (give it a deadline for a hook)
 * @param {string} o.deviceId
 * @param {string} o.sessionId
 * @param {string} o.file           the transcript
 * @param {string|null} [o.cwd]     the folder the session ran in
 * @param {string|null} [o.projectId]
 * @param {"end"|null} [o.event]    "end" marks the session ended (sent with an empty chunk once everything is up)
 * @param {number} [o.lockWaitMs]   how long to wait for another process uploading the same session
 * @param {boolean} [o.retryBlocked] offer a previously refused oversized line again
 * @param {boolean} [o.ask]         ask also when this file has nothing new: a person may have deleted the dashboard's copy
 * @param {(p: { sent: number, offset: number, size: number }) => void} [o.onProgress]
 * @returns {Promise<{ status: "ok"|"busy"|"blocked"|"diverged"|"missing"|"partial"|"skipped", sent: number, chunks: number, offset: number, size: number, turnCount?: number, projectId?: string|null, reason?: string, behind?: boolean, longerThere?: boolean }>}
 *   `behind`: the session went on at another computer, and every line of this file is there. `longerThere`: diverged, and the dashboard has more than this file.
 */
export async function syncSession({ api, env = process.env, deviceId, sessionId, file, cwd = null, projectId = null, event = null, lockWaitMs = 0, retryBlocked = false, ask = false, onProgress, chunkBytes = MAX_CHUNK_BYTES, lineBytes = MAX_LINE_BYTES }) {
  const result = { status: "ok", sent: 0, chunks: 0, offset: 0, size: 0 };
  if (!SESSION_ID.test(sessionId)) return { ...result, status: "skipped", reason: "not a session id the dashboard accepts" };

  const lock = await waitLock(path.join(lockDir(env), `session-${sessionId}.lock`), { staleMs: 60_000, waitMs: lockWaitMs });
  if (!lock) return { ...result, status: "busy", reason: "another phd process is uploading this session" };

  let fd = null;
  const remember = (patch) => updateState((s) => { s.sessions[sessionId] = { ...s.sessions[sessionId], file, ...patch }; }, env);
  const state = readState(env);
  const known = state.sessions[sessionId] ?? {};
  event ??= known.waits?.ended ? "end" : null;
  // Nothing waits any more: it was sent, or sending it again changes nothing. A note written since is another hook's.
  const over = (answer) => {
    if (known.waits) updateState((s) => { const e = s.sessions[sessionId]; if (e?.waits?.since === known.waits.since) delete e.waits; }, env);
    return answer;
  };
  try {
    try { fd = openSync(file, "r"); } catch { return over({ ...result, status: "missing", reason: "the transcript file is gone" }); }
    // refused by the dashboard (403): not again until this machine has signed in since, or by hand
    if (known.blocked?.refused && !retryBlocked && !((state.registered?.at ?? "") > (known.blocked.since ?? ""))) {
      return over({ ...result, status: "blocked", reason: known.blocked.reason, offset: known.offset ?? 0 });
    }
    let size = fstatSync(fd).size;
    let offset = Number.isInteger(known.offset) && known.offset >= 0 && known.offset <= size && onLineBoundary(fd, known.offset) ? known.offset : 0;
    let conflicts = 0, endSent = false, asked = !ask;
    result.size = size; result.offset = offset;
    result.projectId = known.projectId ?? projectId;
    result.turnCount = known.turnCount;

    for (;;) {
      const piece = nextChunk(fd, offset, chunkBytes, lineBytes);
      if (piece.blocked) { remember({ offset, blocked: { at: offset, reason: piece.blocked } }); return over({ ...result, status: "blocked", reason: piece.blocked }); }
      // the same bytes from the same offset were refused before (400/413): not again on every turn
      if (known.blocked && !known.blocked.refused && known.blocked.at === offset && !retryBlocked) return over({ ...result, status: "blocked", reason: known.blocked.reason });
      const last = piece.bytes === 0;
      if (last && asked && (!event || endSent)) break;

      const chunk = last ? "" : piece.chunk;
      const body = { deviceId, sessionId, cwd: cwd ?? undefined, projectId: projectId ?? undefined, ...(last ? {} : chunkMeta(chunk)), offset, chunk, ...(last ? { event } : {}) };
      // Escaped inside the JSON body a long line can pass the request cap; the server would answer 413.
      if (piece.oversize && Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
        const reason = `one ${(piece.bytes / 1048576).toFixed(1)} MB transcript line makes a request over the dashboard's 32 MB limit`;
        remember({ offset, blocked: { at: offset, reason } });
        return over({ ...result, status: "blocked", reason });
      }
      let res;
      try {
        // the dashboard compares the offset, so a piece it has already is not stored twice
        res = await api.post("/api/claude/sync", body, { timeoutMs: piece.oversize ? 240_000 : 90_000, repeat: true });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if (e.status === 409) {
          const expected = e.body?.expectedOffset;
          // Someone else is storing this very piece right now. It will be there on the next run.
          if (e.body?.busy === true || expected === offset) return { ...result, status: "busy", reason: "the dashboard is storing this piece from another upload" };
          size = fstatSync(fd).size;
          if (last && size === offset && expected > size) {
            // Its end is not this computer's to say either.
            remember({ diverged: null });
            return over({ ...result, behind: true });
          }
          if (!Number.isInteger(expected) || expected < 0 || expected > size || !onLineBoundary(fd, expected)) {
            const reason = `the dashboard's copy (${expected} bytes) does not line up with this file (${size} bytes)`;
            remember({ diverged: { expected, size, at: new Date().toISOString() } });
            return over({ ...result, status: "diverged", reason, longerThere: expected > size });
          }
          if (++conflicts > MAX_CONFLICTS) return { ...result, status: "busy", reason: "the dashboard kept moving the offset — another upload is running" };
          offset = expected; result.offset = offset;
          remember({ offset, diverged: null });
          continue;
        }
        if (e.status === 400 || e.status === 413) {
          const reason = piece.oversize ? `the dashboard refused one ${(piece.bytes / 1048576).toFixed(1)} MB transcript line (${printable(e.body?.error ?? `HTTP ${e.status}`).slice(0, 300)})` : e.message;
          remember({ offset, blocked: { at: offset, reason } });
          return over({ ...result, status: "blocked", reason });
        }
        if (e.status === 403 && !isPaused(e)) {
          const reason = printable(typeof e.body?.error === "string" ? e.body.error : "").slice(0, 300) || e.message;
          remember({ offset, blocked: { at: offset, reason, refused: true, since: new Date().toISOString() } });
          return over({ ...result, status: "blocked", reason });
        }
        if (e.code === "timeout" && result.sent > 0) return { ...result, status: "partial", reason: e.message };
        throw e;
      }
      lock.touch();
      asked = true;
      if (last) { endSent = !!event; result.projectId = res?.projectId ?? result.projectId; result.turnCount = res?.turnCount ?? result.turnCount; remember({ ...(event ? { endedAt: new Date().toISOString() } : {}), projectId: result.projectId ?? null, diverged: null }); continue; }
      offset += piece.bytes;
      result.sent += piece.bytes; result.chunks++; result.offset = offset;
      result.projectId = res?.projectId ?? result.projectId; result.turnCount = res?.turnCount ?? result.turnCount;
      size = Math.max(size, fstatSync(fd).size); result.size = size;
      remember({ offset, size, projectId: result.projectId ?? null, turnCount: result.turnCount, syncedAt: new Date().toISOString(), blocked: null, diverged: null });
      onProgress?.({ sent: result.sent, offset, size });
    }
    if (result.sent === 0 && known.offset !== offset) remember({ offset });
    return over(result);
  } finally {
    if (fd !== null) closeSync(fd);
    lock.release();
  }
}
