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
