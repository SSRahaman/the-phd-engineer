---
name: nodejs
description: >-
  Deep, production-grade Node.js expertise — the server-side JavaScript runtime
  (V8 + libuv). Covers the event loop and async model (EventEmitter, timers,
  process.nextTick vs microtasks, graceful shutdown), modules (CommonJS vs ESM,
  resolution, package.json exports, top-level await), concurrency & multi-core
  scaling (child_process spawn/exec/execFile/fork, cluster, worker_threads,
  SharedArrayBuffer), networking (http server hardening, Agent pooling, fetch/
  Undici, TLS/OpenSSL security levels, SNI/ALPN), crypto (timingSafeEqual, key
  derivation), production security (Permission Model, why node:vm is NOT a
  sandbox, prototype pollution, npm supply-chain defenses, inspector-port
  risks), diagnostics (built-in test runner, V8 profiling, flame graphs), and
  native Node-API addons. Use this whenever a task involves Node.js — writing
  or reviewing server-side JS/TS, an npm project, package.json, a Node runtime
  question (versions/LTS, flags, ESM errors, event-loop blocking), scaling or
  securing a Node service, child processes/workers, or debugging crashes,
  leaks, and performance — even if the user just says "Node" or the code is
  simply a .js/.mjs/.cjs file that runs outside a browser. For Next.js-specific
  questions defer to the `nextjs` skill; for React UI use `react`.
---

# Node.js — production runtime skill

Node.js runs JavaScript on the server: **one main thread** executing your JS on
V8, with **libuv** delegating I/O to the kernel and a background thread pool.
Everything in this skill follows from that model — throughput comes from never
blocking the loop, and scale comes from adding processes/threads deliberately.

## Current release snapshot (verified 2026-07-14 — refresh monthly)

| Line | Latest | Status | Notes |
|---|---|---|---|
| **26** | 26.5.0 | **Current** (LTS from 2026-10-28, EOL 2029-04) | Temporal API on by default; V8 14.6 (`Map.getOrInsert`, `Iterator.concat`); Undici 8 fetch; `writeHeader()`/legacy `_stream_*` removed; `module.register()` runtime-deprecated; `NODE_MODULE_VERSION` 147 → rebuild native addons |
| **24** | 24.18.x | **Active LTS** (EOL 2028-04) | Default production choice. Since 24.5: OpenSSL 3.2+, **security level 1 → 2** (small/legacy keys now throw `ERR_SSL_EE_KEY_TOO_SMALL`) |
| **22** | 22.23.x | Maintenance LTS (EOL 2027-04) | Fine to keep, plan upgrades |
| 25 / 23 / 21 / ≤20 | — | **EOL** | Node 20 died 2026-04-30; 18 and below long dead — flag these in any review |

From **Node 27** the cycle becomes **annual** and every major goes to LTS (the
odd/even split ends with 26). When advising on versions, verify against the
live sources in [references/versions-and-updates.md](references/versions-and-updates.md)
— that file also contains the **monthly update protocol** for this skill.

## The mental model (get these right and most bugs disappear)

1. **The event loop is the product.** Anything synchronous and slow (crypto,
   big JSON, regex backtracking, `fs.*Sync` after startup) freezes EVERY
   request. Measure with the profiler before guessing; move CPU work to
   `worker_threads`.
2. **Async ordering is layered:** `process.nextTick()` → microtasks (promises,
   `queueMicrotask`) → timers → I/O callbacks → `setImmediate`. Prefer
   `timers/promises` (`await setTimeout(1000)`) over callback timers; reserve
   `nextTick` for API-contract reasons, not general scheduling.
3. **Crash on unknown state.** After `uncaughtException`/`unhandledRejection`
   escapes to the loop, log and `process.exit(1)`; let the supervisor (PM2,
   systemd, Kubernetes) restart. Never keep serving from an undefined state.
   `node:domain` is dead — don't resurrect it.
4. **ESM is the direction.** `"type": "module"` or `.mjs`; explicit file
   extensions in relative imports; no magic `index.js`; top-level `await`
   available. CJS interop rules in
   [references/modules-and-packages.md](references/modules-and-packages.md).
5. **Processes vs threads is a real choice.** `cluster`/`fork` = isolation +
   port sharing (memory-heavy); `worker_threads` = shared memory + cheap data
   transfer for CPU-bound JS. `exec` buffers (1 MB default!) and goes through
   a shell (injection risk); `spawn`/`execFile` stream and skip the shell.
6. **A Node server never faces the internet naked.** Reverse proxy in front;
   `headersTimeout`/`requestTimeout`/`keepAliveTimeout` tuned; Agent socket
   caps set; error handlers on sockets. Details in
   [references/http-networking-and-tls.md](references/http-networking-and-tls.md).
7. **Nothing in-process is a sandbox.** Not `node:vm`, not the Permission
   Model (it's a seat belt for *trusted-but-vulnerable* code). Untrusted code
   needs OS-level isolation (containers/gVisor/Wasm).
8. **Compare secrets with `crypto.timingSafeEqual`,** never `===`; derive keys
   with scrypt/pbkdf2; assume every dependency install is an attack surface
   (`npm ci`, lockfiles, `--ignore-scripts`, release cooldowns).

## Workflow

- **Writing/reviewing server code** → start with
  [references/event-loop-and-runtime.md](references/event-loop-and-runtime.md)
  (loop, events, timers, process lifecycle, path/URL gotchas).
- **Import/require errors, packaging, dual CJS/ESM** →
  [references/modules-and-packages.md](references/modules-and-packages.md).
- **CPU-bound work, multi-core, subprocesses** →
  [references/concurrency-and-scaling.md](references/concurrency-and-scaling.md).
- **HTTP servers/clients, TLS, crypto** →
  [references/http-networking-and-tls.md](references/http-networking-and-tls.md).
- **Hardening, permissions, supply chain, sandboxing questions** →
  [references/security.md](references/security.md).
- **Slow app, leaks, tests, native addons** →
  [references/diagnostics-testing-and-native.md](references/diagnostics-testing-and-native.md).
- **"Which version?", upgrade advice, or refreshing this skill** →
  [references/versions-and-updates.md](references/versions-and-updates.md).

Pair with the `nextjs`/`react` skills for framework questions and the
`mariadb-best-practices`/`postgresql`/`mongodb` skills for the database side of
a Node service.
