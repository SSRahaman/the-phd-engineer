/**
 * `state.json` — machine-local bookkeeping: how far each transcript has been uploaded and which ones
 * still wait to be sent, when each project last had its git snapshot / index pushed, what `phd setup` installed.
 *
 * >>> RULE: everything in here is a CACHE of something that can be recomputed or re-asked.
 * Deleting state.json must never lose data: transcript offsets are re-learned from the server
 * (`409 { expectedOffset }`), stamps just let the next run happen a little early, and a session that
 * waited to be sent is still on this computer for `phd sync`. That is why a
 * lost lock or a last-writer-wins race here is acceptable, and why nothing secret is stored.
 */
import { lockDir, stateFile } from "./paths.mjs";
import { readJsonFile, writeJsonFile } from "./config.mjs";
import { waitLockSync } from "./lock.mjs";
import path from "node:path";

const MAX_SESSIONS = 2000;

function shape(s) {
  const o = s && typeof s === "object" && !Array.isArray(s) ? s : {};
  o.version = 1;
  for (const k of ["sessions", "projects"]) if (!o[k] || typeof o[k] !== "object" || Array.isArray(o[k])) o[k] = {};
  return o;
}

export function readState(env = process.env) {
  return shape(readJsonFile(stateFile(env)));
}

/**
 * Read–modify–write under a short lock. `fn` mutates the state and may return a value, which is
 * passed back. If the lock cannot be had in time the update still happens (see the RULE above).
 */
export function updateState(fn, env = process.env) {
  const lock = waitLockSync(path.join(lockDir(env), "state.lock"));
  try {
    const state = readState(env);
    const result = fn(state);
    const ids = Object.keys(state.sessions);
    if (ids.length > MAX_SESSIONS) {
      // Oldest uploads first: a session nobody has touched in months is re-learned from the server if it ever resumes.
      const last = (id) => String(state.sessions[id].waits?.since ?? state.sessions[id].syncedAt ?? "");
      ids.sort((a, b) => last(a).localeCompare(last(b)));
      for (const id of ids.slice(0, ids.length - MAX_SESSIONS)) delete state.sessions[id];
    }
    writeJsonFile(stateFile(env), state, 0o600);
    return result;
  } finally {
    lock?.release();
  }
}

export const projectState = (state, projectId) => (state.projects[projectId] ??= {});

/**
 * The folders in the linked folder `root` that a person saw in `phd link --all` and left without a project. No session calls one of them
 * new until that command runs again (`newServices` in lib/services.mjs, #card1715). What comes after this run is news at once, so the day
 * of the last word (`newAt`) begins again. A run that changes nothing writes nothing.
 *
 * `leftOut`: the way to each of them → null, or the time at which somebody took it out (`noteTakenOut`). `connected`: the projects that the
 * run left connected with each other. One that is not any more was taken out in the dashboard (#card1716).
 */
export function noteLeftOut(env, root, rels, connected) {
  const now = readState(env), link = now.links?.[root];
  if (!link) return;
  const leftOut = Object.fromEntries(rels.map((rel) => [rel, link.leftOut?.[rel] ?? null]));
  if (JSON.stringify([link.leftOut, link.connected]) === JSON.stringify([leftOut, connected]) && !now.projects[link.projectId]?.newAt) return;
  updateState((s) => {
    if (!s.links?.[root]) return;
    Object.assign(s.links[root], { leftOut, connected });
    if (link.projectId) delete projectState(s, link.projectId).newAt;
  }, env);
}

/** A person took the folder `rel` out of the product in `root` (`phd unlink`). `phd link --all` leaves it out from now on, until its number is typed there. */
export function noteTakenOut(env, root, rel, projectId) {
  updateState((s) => {
    const link = (s.links ??= {})[root] ??= {};
    link.leftOut = { ...link.leftOut, [rel]: new Date().toISOString() };
    link.connected = link.connected?.filter((id) => id !== projectId);      // linked again later, it is connected again
    // the note that it has a link of its own goes too: another branch can still have the file, and it would count (`findLink` in lib/project.mjs)
    const known = s.projects[link.projectId];
    if (known?.apart) known.apart = known.apart.filter((at) => at !== rel.normalize("NFC"));
  }, env);
}

/**
 * "At most once every `gapMs`" for a per-project job, decided atomically: two hooks finishing in
 * the same second both ask, exactly one gets `true`. The stamp is written BEFORE the work runs,
 * so a job that keeps failing is also retried at most once per gap.
 */
export function claimSlot(projectId, key, gapMs, env = process.env) {
  return updateState((s) => {
    const p = projectState(s, projectId);
    const last = Date.parse(p[key] ?? "");
    if (!Number.isNaN(last) && Date.now() - last < gapMs) return false;
    p[key] = new Date().toISOString();
    return true;
  }, env);
}
