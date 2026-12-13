# Diagnostics, the built-in test runner, profiling, native addons

## Built-in test runner (`node:test`) — default choice for new projects

```js
import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";

test("adds", () => assert.equal(add(2, 2), 4));
test("mocks fetch", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  …
});
```

- Run: `node --test` (discovers `*.test.js`, `test/` dirs), `--test-watch`,
  concurrency built in.
- Coverage: `node --test --experimental-test-coverage` (with
  `--test-coverage-lines=90` thresholds).
- Mocking (`t.mock.method/fn/timers`), snapshots, `before/after` hooks — most
  Jest use-cases without the dependency tree. Recommend it before reaching for
  Jest/Mocha unless the project already standardized.

## Finding what blocks the loop

1. **CPU profile:** `node --cpu-prof app.js` (writes `.cpuprofile`) or at
   runtime via `node:inspector`:
   ```js
   import { Session } from "node:inspector/promises";
   const s = new Session(); s.connect();
   await s.post("Profiler.enable"); await s.post("Profiler.start");
   …workload…
   const { profile } = await s.post("Profiler.stop");
   ```
   Load the profile in Chrome DevTools → flame graph; wide frames at the top
   of stacks = synchronous hot spots.
2. **Event-loop delay:** `perf_hooks.monitorEventLoopDelay()` histogram; p99
   over ~50 ms under load means something synchronous is hiding.
3. **Heap/leaks:** `node --heap-prof`, `v8.writeHeapSnapshot()`, compare two
   snapshots in DevTools ("Objects allocated between…"). Usual suspects:
   module-level caches without eviction, listeners re-registered per request,
   closures pinned by timers that were never `clearTimeout`ed/`unref`ed.
4. **Async context loss / hanging promises:** `--trace-exit`,
   `--unhandled-rejections=strict` in CI, `why-is-node-running`-style triage =
   `process.getActiveResourcesInfo()`.
5. `NODE_OPTIONS="--max-old-space-size=4096"` raises the heap cap — a fix only
   when the working set is legitimately big, not for leaks.

## Observability primitives

- `perf_hooks` (marks/measures, `PerformanceObserver`, GC entries),
  `diagnostics_channel` (zero-cost pub/sub the http/undici internals publish
  on — how APMs hook in), `AsyncLocalStorage` for request-id propagation into
  logs.
- Structured logs to stdout (pino-style), one JSON object per line; let the
  platform ship them. Never `console.log` per-request objects in hot paths
  without sampling.

## Native addons (Node-API)

- **Node-API (N-API)** is the ABI-stable way to write C/C++ addons: compiled
  once, runs across Node majors — no rebuild per V8 change. (Raw V8/NAN addons
  must rebuild every major: Node 26 bumped `NODE_MODULE_VERSION` to 147.)
- Addons loaded from `worker_threads` or multiple contexts must be
  **context-aware**: no global statics; per-instance heap allocation; register
  `node::AddEnvironmentCleanupHook` (or napi equivalents) so each environment
  teardown frees its memory — otherwise leaks and segfaults on worker exit.
- Before writing C++: try WebAssembly (portable, sandboxed) or a worker pool;
  addons complicate distribution (prebuilds per platform).

## Official docs
- Test runner: https://nodejs.org/api/test.html
- Inspector: https://nodejs.org/api/inspector.html
- Profiling guide: https://nodejs.org/en/learn/getting-started/profiling
- Debugging guide: https://nodejs.org/en/learn/getting-started/debugging
- perf_hooks: https://nodejs.org/api/perf_hooks.html
- diagnostics_channel: https://nodejs.org/api/diagnostics_channel.html
- Node-API: https://nodejs.org/api/n-api.html
- C++ addons: https://nodejs.org/api/addons.html
