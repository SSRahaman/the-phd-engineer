---
name: nodejs-expert
description: >-
  Comprehensive architectural, security, and implementation best practices for building 
  production-grade applications with Node.js. Use this whenever you are writing Node.js code, 
  making architectural decisions regarding concurrency (cluster vs worker_threads), 
  handling file system paths, configuring HTTP/TLS servers, debugging performance issues, 
  or implementing advanced security controls (Permission Model, Policies). Trigger even 
  when the user just asks to "build a node backend," "optimize my server," or "debug a crash."
---

# Node.js best practices for production architecture

Use this when designing, debugging, or building network applications and APIs with Node.js. The goal is a setup that is **highly performant**, **secure by default**, and **scalable** — fully leveraging the modern asynchronous event-driven architecture of Node.js.

## The core rules that matter most

1. **Never block the Event Loop.** Delegate CPU-heavy workloads to `worker_threads` and stick exclusively to asynchronous I/O APIs.
2. **Embrace ECMAScript Modules (ESM).** Use `import`/`export` and avoid legacy CommonJS `require()`. Leverage Top-Level Await for cleaner initialization.
3. **Use the `node:timers/promises` API** instead of deeply nested callbacks for scheduling execution.
4. **Assume `path` logic is OS-specific.** Always use robust functions like `path.normalize()` and specific POSIX/Win32 path logic if crossing boundaries.
5. **Fail fast on unhandled exceptions.** Log and `process.exit()` immediately on `uncaughtException` to prevent memory leaks and state corruption.
6. **Limit socket and HTTP resources.** Configure timeouts (`headersTimeout`, `keepAliveTimeout`) and agent pooling limits to prevent DoS via resource exhaustion.
7. **Never trust `node:vm` as a security sandbox.** Real sandboxing requires OS-level isolation (e.g., Docker, WebAssembly).
8. **Adopt the new Permission Model** (`--permission`) to enforce the principle of least privilege, dropping rights immediately after startup when possible.

## Workflow: architecting a Node.js system

1. **Determine Concurrency Model** — Is the app I/O bound or CPU bound? Choose between basic child processes, the `cluster` module (for scaling web servers across CPU cores), or `worker_threads` (for in-memory CPU heavy tasks). See [references/concurrency-scaling.md](references/concurrency-scaling.md).
2. **Setup Core Event Architecture** — Use the `node:events` module. Handle promise rejections and timeouts using modern APIs. See [references/core-runtime.md](references/core-runtime.md).
3. **Secure the Network Layer** — Setup HTTP server configurations, reverse proxies, and strictly manage Cryptography/TLS boundaries. See [references/networking-http.md](references/networking-http.md).
4. **Harden the Application** — Enable Node.js Policies, use the Permission Model, avoid prototype pollution, and strictly manage the software supply chain. See [references/security-paradigms.md](references/security-paradigms.md).
5. **Profile and Monitor** — Use the V8 Inspector Protocol safely via SSH tunnels to generate `.cpuprofile` flame graphs to locate bottlenecks. See [references/diagnostics-extensibility.md](references/diagnostics-extensibility.md).

## Reference files

Read the one that matches the task; don't load them all up front.

- **[references/core-runtime.md](references/core-runtime.md)** — Event loop mechanics, async timers, ESM modules, file paths, URL standard.
- **[references/concurrency-scaling.md](references/concurrency-scaling.md)** — Child processes (`spawn` vs `exec`), the `cluster` module, `worker_threads`.
- **[references/networking-http.md](references/networking-http.md)** — HTTP Server config, resource exhaustion mitigation, TLS/OpenSSL updates, Cryptography.
- **[references/security-paradigms.md](references/security-paradigms.md)** — Permission Model, Policy Manifests, `vm` sandbox pitfalls, mitigating application-layer attacks (prototype pollution).
- **[references/diagnostics-extensibility.md](references/diagnostics-extensibility.md)** — V8 Profiler, debugger security, context-aware C++ Node-API Addons.
