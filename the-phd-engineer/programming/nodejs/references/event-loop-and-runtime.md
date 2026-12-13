# Event loop, events, timers, process lifecycle, path & URL

## The loop and libuv

One main thread runs your JS on V8; **libuv** hands blocking work (fs, DNS,
crypto, zlib) to the kernel or its thread pool (default 4 threads —
`UV_THREADPOOL_SIZE` raises it, max 1024). The loop pulls completed events off
queues and runs their callbacks. Consequences:

- A synchronous 200 ms computation delays *every* concurrent request by 200 ms.
- `fs.readFileSync`/`execSync`/heavy `JSON.parse` are fine at **startup**,
  poison after it.
- Regex with catastrophic backtracking on user input = self-inflicted DoS
  (ReDoS). Validate input length first; prefer linear-time parsing.

## Async ordering (the interview question that matters in production)

Per tick: run current operation → drain **`process.nextTick` queue** → drain
**microtasks** (resolved promises, `queueMicrotask`) → proceed through loop
phases: **timers** (`setTimeout`/`setInterval`) → pending callbacks → poll
(I/O) → **check** (`setImmediate`) → close callbacks.

- `process.nextTick` preempts everything — recursive use starves I/O. Use it
  only to make an API contract consistently async ("emit after return").
- `setImmediate` = "after I/O of this turn, before next turn's timers" —
  correct for breaking up long work.
- **Prefer `timers/promises`**:
  ```js
  import { setTimeout as sleep, setInterval as every } from "node:timers/promises";
  await sleep(1000);
  for await (const _ of every(5000)) { /* periodic work, cancellable via AbortSignal */ }
  ```
  Both accept `{ signal }` for AbortController cancellation.

## EventEmitter (`node:events`)

The Observer pattern that most core APIs (sockets, streams, servers) build on.

- Listeners for an event run **synchronously, in registration order**; return
  values are ignored.
- ALWAYS attach an `error` listener to emitters that can fail (sockets,
  streams): an unhandled `'error'` event **throws** and takes the process down.
- `events.once(emitter, "event", { signal })` gives a promise for a single
  occurrence; `events.on(emitter, "event")` gives an async iterator.
- Memory-leak warning at >10 listeners is a *smell detector* — fix the leak
  (usually re-registering per request) instead of `setMaxListeners(0)`.
- `EventEmitterAsyncResource` integrates with `async_hooks`/ALS so tracing
  context survives emission across async boundaries. For request-scoped
  context, use `AsyncLocalStorage` — not globals.

## Process lifecycle (`node:process`)

- **`uncaughtException` / `unhandledRejection` policy:** log telemetry, flush,
  `process.exit(1)`. Continuing after either leaves the runtime in an
  undefined state (leaks, corrupted in-flight state). The supervisor (PM2,
  systemd, Kubernetes) restarts. `process.setUncaughtExceptionCaptureCallback`
  exists but doesn't change the "exit after" rule.
- **`node:domain` is dead** — deprecated, leaks uncollectable garbage; never
  suggest it.
- **Graceful shutdown pattern:** on `SIGTERM`/`SIGINT`: stop accepting
  (`server.close()`), let in-flight requests finish with a deadline
  (`setTimeout(forceExit, 10_000).unref()`), close DB pools, then exit. Note
  `unref()` — a timer that shouldn't keep the loop alive.
- `process.exitCode = 1` + natural exit beats `process.exit(1)` when streams
  may still be flushing (exit truncates stdout on some platforms).
- `beforeExit` fires when the loop drains (not on explicit `exit`); `exit`
  handlers must be synchronous.

## Path (`node:path`) — cross-platform correctness = security

- The default `path` methods follow the **host** OS. Handling a *Windows* path
  on POSIX with `path.basename()` is wrong — POSIX treats `\` as a filename
  character, not a separator. Use `path.win32.*` / `path.posix.*` explicitly
  for paths that originate from the other platform or from clients.
- **Sanitize user-supplied paths** before fs ops: `path.normalize()` resolves
  `..`/`.`, then verify the result still starts with the intended root
  (`path.resolve(root, input)` + `resolved.startsWith(root + path.sep)`), or
  you have a traversal vulnerability.
- `path.parse()` ⇄ `path.format()` round-trip with priority rules
  (`dir`+`base` win over `root`/`name`/`ext`).
- `extname` returns `""` when the last segment has no dot; basename suffix
  stripping is case-sensitive even on Windows.

## URL (`node:url`) — WHATWG only

- Use the global `URL` class; legacy `url.parse()` is deprecated and has known
  hostname-spoofing parsing differences — never use it on untrusted input.
- `URLSearchParams` for query strings (iterable, handles encoding, kills
  hand-rolled parameter-pollution bugs). `URLPattern` matches whole URLs with
  pattern syntax — good enough to build a router without a framework.
- File ⇄ URL interop: `url.fileURLToPath(import.meta.url)` (the ESM
  `__filename` replacement), `url.pathToFileURL()` for dynamic `import()` of
  absolute paths (required on Windows).
- IDN is punycoded automatically; compare origins, not raw strings.

## Official docs
- Event loop guide: https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick
- Events: https://nodejs.org/api/events.html
- Timers: https://nodejs.org/api/timers.html
- Process: https://nodejs.org/api/process.html
- Path: https://nodejs.org/api/path.html
- URL: https://nodejs.org/api/url.html
- Async hooks / ALS: https://nodejs.org/api/async_context.html
- Domain (deprecated — do not use): https://nodejs.org/api/domain.html
