/**
 * Lock files with a stale timeout — how two `phd` processes (a hook's detached worker and a
 * manual `phd sync`, or two Claude Code windows stopping at once) avoid doing the same upload.
 *
 * >>> WHY a file and not a pid check alone: `open(…, "wx")` is the one create-if-absent that is
 * atomic on every filesystem this runs on. The holder writes its pid and refreshes the file's
 * mtime while it works (`touch`); a lock nobody has touched for `staleMs` belonged to a process
 * that died (kill -9, a laptop lid closed mid-upload) and may be taken over.
 *
 * >>> RULE: a lock here is an OPTIMISATION, never the thing correctness rests on. The server's
 * offset check (`409 { expectedOffset }`) is what makes a transcript upload safe to repeat; state
 * writes are atomic renames. So every caller must still behave if it gets the lock "wrongly".
 */
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function holderGone(file) {
  try {
    const h = JSON.parse(readFileSync(file, "utf8"));
    // A pid only means something on the machine that wrote it (a config dir can be on a shared home).
    if (h.host !== hostname() || !Number.isInteger(h.pid)) return false;
    try { process.kill(h.pid, 0); return false; } catch (e) { return e.code === "ESRCH"; }
  } catch { return false; }
}

/** Is somebody holding this lock now? Takes nothing. */
export function lockHeld(file, { staleMs = 60_000 } = {}) {
  try { return Date.now() - statSync(file).mtimeMs <= staleMs && !holderGone(file); } catch { return false; }
}

/** Take the lock now or return null. The returned handle has `release()` and `touch()`. */
export function tryLock(file, { staleMs = 60_000 } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o600);
      writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }));
      closeSync(fd);
      let held = true;
      return {
        touch() { if (held) { try { const now = new Date(); utimesSync(file, now, now); } catch { /* lock was stolen; the offset check covers it */ } } },
        release() { if (held) { held = false; try { unlinkSync(file); } catch { /* already gone */ } } },
      };
    } catch (e) {
      if (e.code !== "EEXIST") return null;
      if (lockHeld(file, { staleMs })) return null;
      try { unlinkSync(file); } catch { /* someone else cleared it first */ }
    }
  }
  return null;
}

/** Wait up to `waitMs` for the lock. Null when it stayed busy. */
export async function waitLock(file, { staleMs = 60_000, waitMs = 0, pollMs = 150 } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    const lock = tryLock(file, { staleMs });
    if (lock) return lock;
    if (Date.now() + pollMs > until) return null;
    await sleep(pollMs);
  }
}

/** Same, without awaiting — for the short critical section around state.json. */
export function waitLockSync(file, { staleMs = 10_000, waitMs = 1_500, pollMs = 15 } = {}) {
  const until = Date.now() + waitMs;
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const lock = tryLock(file, { staleMs });
    if (lock || Date.now() >= until) return lock;
    Atomics.wait(cell, 0, 0, pollMs);
  }
}
