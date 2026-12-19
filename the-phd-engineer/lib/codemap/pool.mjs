/**
 * The extraction worker pool (§3.1): one child process, fed one file at a time, watched and
 * recycled. What a worker cannot finish goes back to the caller as a failure, and the builder
 * extracts that file in-process with the regex tier — so a crash, a hang or memory growth in a
 * worker never loses a file and never stalls a refresh.
 *
 * - Spawned with `child_process.fork(worker.mjs, [], { execArgv: [], serialization: "json" })`;
 *   `--liftoff-only` only when `PHD_MAP_LIFTOFF=1` (§3.1, the V8 Zone out-of-memory workaround).
 * - Watchdog: 10 s per file; on timeout the worker is killed and replaced on the next file.
 * - A crash (exit, error, a reply that is not one) fails the file in flight; the next file gets a
 *   new worker.
 * - Recycled after 2,000 files or when the worker reports an RSS above 600 MB (WASM memory never
 *   shrinks).
 * >>> RULE: the pool never retries a file in a worker: a file that hung or crashed one worker
 * would only do it again.
 */
import { fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "worker.mjs");
export const DEFAULTS = Object.freeze({ fileTimeoutMs: 10_000, recycleFiles: 2_000, recycleRssBytes: 600 * 1024 * 1024 });

/**
 * @param {{ workerPath?: string, fileTimeoutMs?: number, recycleFiles?: number, recycleRssBytes?: number, env?: NodeJS.ProcessEnv }} [o]
 * @returns {{ run: (job: object) => Promise<object>, close: () => void, stats: { spawned: number, recycled: number, crashed: number, timedOut: number, files: number } }}
 */
export function createPool({ workerPath = WORKER, fileTimeoutMs = DEFAULTS.fileTimeoutMs, recycleFiles = DEFAULTS.recycleFiles, recycleRssBytes = DEFAULTS.recycleRssBytes, env = process.env } = {}) {
  const stats = { spawned: 0, recycled: 0, crashed: 0, timedOut: 0, files: 0 };
  let child = null;
  let done = 0;
  let nextId = 1;
  let pending = null;            // { id, resolve, timer }
  let chain = Promise.resolve(); // one file at a time

  const spawn = () => {
    const execArgv = env.PHD_MAP_LIFTOFF === "1" ? ["--liftoff-only"] : [];
    const c = fork(workerPath, [], { execArgv, serialization: "json", stdio: ["ignore", "ignore", "ignore", "ipc"], env: { ...env } });
    stats.spawned++;
    done = 0;
    const fail = (error) => {
      if (child === c) child = null;
      // only the file this worker was working on fails; a recycled worker exiting fails nothing
      if (pending && pending.child === c) { const p = pending; pending = null; clearTimeout(p.timer); stats.crashed++; p.resolve({ ok: false, error }); }
    };
    c.on("message", (msg) => {
      if (!pending || pending.child !== c || !msg || msg.id !== pending.id) return;
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      p.resolve(msg);
    });
    c.on("exit", () => fail("the worker exited"));
    c.on("error", () => fail("the worker failed"));
    return c;
  };
  const kill = (c) => { try { c.kill("SIGKILL"); } catch { /* gone */ } };

  const runOne = (job) => new Promise((resolve) => {
    if (!child) child = spawn();
    const id = nextId++;
    const c = child;
    pending = {
      id, resolve, child: c,
      timer: setTimeout(() => {
        if (!pending || pending.id !== id) return;
        pending = null;
        stats.timedOut++;
        if (child === c) child = null;
        kill(c);
        resolve({ ok: false, error: "timeout" });
      }, fileTimeoutMs),
    };
    try { c.send({ id, job }); } catch { const p = pending; pending = null; clearTimeout(p.timer); if (child === c) child = null; kill(c); stats.crashed++; resolve({ ok: false, error: "the worker cannot be reached" }); }
  }).then((reply) => {
    stats.files++;
    done++;
    if (child && (done >= recycleFiles || (typeof reply.rss === "number" && reply.rss > recycleRssBytes))) {
      const old = child;
      child = null;
      stats.recycled++;
      try { old.send({ type: "exit" }); } catch { kill(old); }
      setTimeout(() => kill(old), 2000).unref();
    }
    return reply;
  });

  return {
    stats,
    run(job) { const p = chain.then(() => runOne(job)); chain = p.catch(() => {}); return p; },
    close() { if (child) { const c = child; child = null; try { c.send({ type: "exit" }); } catch { /* gone */ } setTimeout(() => kill(c), 2000).unref(); } },
  };
}
