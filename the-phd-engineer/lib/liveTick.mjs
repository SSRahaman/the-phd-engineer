/**
 * "Is it time to upload this session again?" — the one question a PostToolUse hook asks.
 *
 * >>> WHY: Stop fires once, at the END of a turn. A turn that runs tools for half an hour put
 * nothing on the dashboard until it was over, so a session watched from another computer was not
 * live. PostToolUse fires after EVERY tool call: far too often to upload each time, and often
 * enough that the check itself has to cost almost nothing. So the answer is one small file per
 * session whose modification time means "an upload was last started then", and this module loads
 * nothing but node:fs, node:path and ./paths.mjs — bin/cli.mjs asks it BEFORE it loads
 * lib/hooks.mjs (and everything that imports), and leaves at once when the answer is no.
 *
 * >>> RULE: from this hook, at most one upload per session every LIVE_GAP_MS. Stop, PreCompact and
 * SessionEnd are not throttled by it and do not move the stamp — they always upload.
 *
 * >>> RESTRICTION (a throttle, not a lock): two PostToolUse hooks that run at the same instant
 * (Claude Code runs tool calls in parallel) can both find the stamp old and both start a worker.
 * That is harmless, and left so on purpose: the upload itself is guarded — one process per
 * session (the lock in lib/sessions.mjs; the second one leaves "busy"), and the server takes a
 * piece only at the offset it expects. An atomic claim would cost a lock file on every tool call.
 *
 * >>> RESTRICTION (the session id becomes a file name): it is checked against the same pattern
 * the upload uses (SESSION_ID in lib/sessions.mjs — test/liveTick.test.mjs holds the two equal),
 * and prefixed: `nul.aaaaaaaa` is a device on Windows, `s-nul.aaaaaaaa` is a file.
 *
 * >>> RESTRICTION (never write THROUGH a link): the stamp is created with "wx" and its time is
 * set with lutimes, and it is read with lstat. A stamp that somebody replaced with a symbolic link
 * is therefore dated itself — the file it points at is neither emptied nor touched.
 */
import { closeSync, lstatSync, lutimesSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { configDir } from "./paths.mjs";

/** Seconds matter here: short enough to read as "live", long enough that a burst of tool calls is one upload. */
export const LIVE_GAP_MS = 20_000;
export const LIVE_SESSION_ID = /^[A-Za-z0-9._-]{8,120}$/;
const KEEP_MS = 24 * 60 * 60_000;      // a stamp nobody touched for a day belongs to a session that is over
const SWEEP_MAX = 500;                 // the sweep runs inside a hook: it looks at a bounded number of names

export const liveDir = (env = process.env) => path.join(configDir(env), "live");
const stampFile = (env, sessionId) => path.join(liveDir(env), `s-${sessionId}`);
const valid = (sessionId) => typeof sessionId === "string" && LIVE_SESSION_ID.test(sessionId);

/**
 * May this session be uploaded now? Reads one file's time; changes nothing.
 * A stamp from the future (the clock was set back) counts as old — otherwise the hook would stay
 * silent until the clock caught up with it.
 */
export function liveDue(env, sessionId, now = Date.now()) {
  if (!valid(sessionId)) return false;          // no session id: there is nothing to upload
  let at;
  try { at = lstatSync(stampFile(env, sessionId)).mtimeMs; } catch { return true; }
  return now - at >= LIVE_GAP_MS || at - now > LIVE_GAP_MS;
}

/**
 * Take the slot: true when the caller should start an upload now. The stamp is written BEFORE the
 * work, so a slow or failing upload cannot turn every tool call into another attempt.
 * A config folder that cannot be written means no stamp, and so no live upload at all — never an
 * upload on every tool call. Stop still uploads the turn.
 */
export function liveClaim(env, sessionId, now = Date.now()) {
  if (!liveDue(env, sessionId, now)) return false;
  try {
    mkdirSync(liveDir(env), { recursive: true });
    const file = stampFile(env, sessionId);
    try { closeSync(openSync(file, "wx")); } catch (e) { if (e?.code !== "EEXIST") throw e; }
    lutimesSync(file, now / 1000, now / 1000);
    sweep(env, now);
    return true;
  } catch { return false; }
}

/** SessionEnd: the session is over, so is its stamp. A resumed session starts with an upload. */
export function liveForget(env, sessionId) {
  if (!valid(sessionId)) return;
  try { rmSync(stampFile(env, sessionId), { force: true }); } catch { /* nothing to forget */ }
}

/** Remove the stamps of sessions that ended without a SessionEnd (a crash, a closed laptop). Only `s-…` files, only in the live folder. */
function sweep(env, now) {
  try {
    const dir = liveDir(env);
    let seen = 0;
    for (const name of readdirSync(dir)) {
      if (++seen > SWEEP_MAX) break;
      if (!name.startsWith("s-")) continue;
      const file = path.join(dir, name);
      try { if (now - lstatSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true }); } catch { /* gone already */ }
    }
  } catch { /* the folder is not there yet */ }
}
