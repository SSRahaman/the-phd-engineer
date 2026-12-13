# Concurrency & multi-core scaling: child_process, cluster, worker_threads

## Decision table

| Need | Use |
|---|---|
| Run an external binary / shell tool | `child_process` (`spawn`/`execFile`) |
| Use all CPU cores for an HTTP server | `cluster` (usually via PM2) or N containers behind a proxy |
| CPU-heavy JS (hashing, image/math work) without blocking requests | `worker_threads` |
| A separate Node program with message passing | `fork()` |

## `node:child_process`

| API | Behaviour | Watch out |
|---|---|---|
| `spawn(cmd, args)` | Streams stdio; no shell | The default; low memory; handles unbounded output |
| `exec(cmdString)` | Buffers all output; **runs a shell** | `maxBuffer` default **1 MB** — exceeding it kills the child and truncates; string interpolation = **shell injection** |
| `execFile(file, args)` | Buffers; **no shell** | The safe buffered choice; same `maxBuffer` cap |
| `fork(modulePath)` | New Node process + IPC channel (`.send()`/`'message'`) | Full V8 instance per child — memory-expensive |

Rules:
- **Never interpolate user input into `exec()`**. Use `execFile`/`spawn` with
  an args array. If you truly need shell features (pipes, globs), validate
  against an allowlist first.
- Long-running/large output → `spawn` and consume the streams; set
  `{ signal }` (AbortController) and `timeout` options.
- Pass secrets via `env` (like `MYSQL_PWD`), never on argv — argv is visible
  in `ps` to every local user.
- Always handle the `'error'` event (binary not found) AND check exit codes;
  `'close'` (stdio drained) vs `'exit'` (process died) differ.
- `stdio: "inherit"` for pass-through CLIs; `detached: true` + `child.unref()`
  for daemons that outlive the parent.

## `node:cluster`

Forks the primary into N workers **sharing the same listening port**. On POSIX
the primary accepts connections and round-robins socket handles to workers
(with anti-overload heuristics); on Windows handles are passed differently.

- Workers are full processes (fork() + IPC) — isolation is great, RAM cost is
  real (a V8 heap each).
- Production reality: use **PM2** (`pm2 start app.js -i max`) or container
  replicas instead of hand-rolled cluster code — you get restarts on crash,
  zero-downtime reload, and log management for free. A worker that hits
  `uncaughtException` should die and be replaced by the supervisor.
- In-process state (sessions, caches) breaks under cluster — externalize to
  Redis/DB or use sticky sessions.

## `node:worker_threads`

True threads inside one process: each worker gets its own V8 isolate and event
loop, but they share the process and can share memory.

```js
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
if (isMainThread) {
  const w = new Worker(new URL(import.meta.url), { workerData: buf });
  w.on("message", (result) => …);
  w.on("error", …); w.on("exit", (code) => …);
} else {
  parentPort.postMessage(heavyCompute(workerData));
}
```

- Communication: `postMessage` (structured clone), **transfer** ownership of
  `ArrayBuffer`s (zero-copy) via the transfer list, or share memory with
  `SharedArrayBuffer` + `Atomics` for lock-style coordination.
- `MessageChannel`/`MessagePort` wire arbitrary worker↔worker topologies.
- Ideal for CPU-bound JS: crypto, compression, image processing, parsing
  megabytes of JSON. NOT for I/O concurrency — async already covers that, and
  threads add overhead for nothing.
- Pool workers (e.g. `piscina` or a small hand-rolled pool sized ≈ CPU cores);
  spawning a worker per request wastes ~MBs and milliseconds each time.
- Native addons loaded in workers must be **context-aware** (see
  diagnostics-testing-and-native.md) or they'll crash/leak.

## Official docs
- Child processes: https://nodejs.org/api/child_process.html
- Cluster: https://nodejs.org/api/cluster.html
- Worker threads: https://nodejs.org/api/worker_threads.html
