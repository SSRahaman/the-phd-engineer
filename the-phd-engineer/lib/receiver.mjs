/**
 * Background sync: one process on this computer that asks the dashboard for changes once a minute, also
 * while nobody works. What it does is `watch` in commands/docs.mjs. Here is who switches it on, and how
 * it starts and ends.
 *
 * >>> RULE: only a person switches it on, with `phd context start`. Before 0.3.6 it ran wherever nobody
 * had switched it off: signing in, linking a folder and each session started it, and every linked computer
 * then read its whole projects once a minute, day and night (#card1407). So no note means off, and no
 * other code may write "on".
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { readJsonFile, writeJsonFile } from "./config.mjs";
import { lockHeld, tryLock } from "./lock.mjs";
import { CLI_PATH, configDir, lockDir } from "./paths.mjs";
import { readState } from "./state.mjs";

const note = (env) => path.join(configDir(env), "docs-watch.json");
/** Held while the process runs, so there is one for the whole computer. */
export const receiverLock = (env) => path.join(lockDir(env), "docs-watch");
export const RECEIVER_STALE_MS = 180_000;

/** What a person chose: true, false, or null when nobody ever said. */
function choice(env) {
  const on = readJsonFile(note(env))?.enabled;
  return typeof on === "boolean" ? on : null;
}
export const chooseBackgroundSync = (env, on) => writeJsonFile(note(env), { enabled: on }, 0o600);

export const backgroundSync = (env) => choice(env) === true;

/** Does its process run now? After the computer restarted it does not, until the next session starts it. */
export const receiverRuns = (env) => lockHeld(receiverLock(env), { staleMs: RECEIVER_STALE_MS });

/**
 * Start the process where a person switched background sync on. One that runs already stays the only one.
 * `manual`: the person is asking for it right now, so a token from the environment will do. → is it on?
 */
export function startReceiver(env, cfg, manual = false) {
  if (!backgroundSync(env) || (!manual && cfg.sources.token !== "config")) return false;
  // No credentials on the command line. A single receiver handles all verified links.
  const child = spawn(process.execPath, [CLI_PATH, "docs", "watch"], {
    detached: true, stdio: "ignore", cwd: configDir(env), env, windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
  return true;
}

/**
 * For an update from a release before 0.3.6: switch background sync off where it had come on by itself.
 * → was it switched off now? Then the person is told, with `SWITCHED_OFF`. It happens once.
 *
 * Only `phd context start` and `phd context stop` ever wrote the note, in every release. So a computer with
 * a note keeps what the person chose, and one without a note had it on without anybody asking.
 * >>> WHY "off" is written although no note means the same: a receiver of the old release still runs in
 * memory, and it ends only at a written "off". It looks every 5 seconds.
 * >>> RULE: a note that cannot be written, as on a full disk, stops nothing: a session would start without its
 * brief. The next start tries again.
 */
export function endUnaskedSync(env, cfg) {
  if (choice(env) !== null || cfg.sources.token !== "config") return false;
  const last = readState(env).registered;            // an older release told Devices nothing about background sync
  if (!receiverRuns(env) && !(last && last.backgroundSync === undefined)) return false;
  let lock;                                          // of several sessions that start in the same moment, one says it
  try {
    lock = tryLock(`${receiverLock(env)}-off`);
    if (!lock || choice(env) !== null) return false;
    chooseBackgroundSync(env, false);
    return true;
  } catch { return false; }
  finally { lock?.release(); }
}
export const SWITCHED_OFF = [
  "Background sync is off from now on, because nobody had switched it on here. Rules and pages still arrive while you work in Claude Code.",
  "To have this computer look for them every minute too: phd context start",
];
