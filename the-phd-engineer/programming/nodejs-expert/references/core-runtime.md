# Core Runtime Mechanisms and Modules

## The Event Loop & Timers
- Node.js operates on a single-threaded event loop. Blocking operations are delegated to the OS kernel or a background thread pool (libuv).
- Use `node:events` (EventEmitter) for observer-pattern interactions.
- Avoid legacy timer callbacks. Favor the modern `timers/promises` API (`await setTimeout(1000)`).
- Use `process.nextTick()` to fire immediately after the current operation, preempting the remainder of the event loop. Use `queueMicrotask()` for standard microtasks resolving slightly later.

## Process Lifecycle
- Rely on `node:process` for graceful deployments.
- **Fatal Errors:** On `uncaughtException` or `unhandledRejection`, log the telemetry and immediately call `process.exit()`. Continuing execution leaves the state unstable. 
- Avoid the deprecated `node:domain` module. Use standard process managers for fault tolerance.

## File System Interactions
- Use `node:path` and `node:fs`. 
- Be acutely aware of platform differences: `path.posix` vs `path.win32`. Using standard POSIX `path.basename()` on a Windows path yields dangerous logical errors.
- Always use `path.normalize()` before executing read/write operations with user input.

## Module Resolution (ESM vs CJS)
- Adopt **ECMAScript Modules (ESM)** natively.
- Use explicit extensions in relative imports (e.g., `import './startup/index.js'`). Directory indexes are not automatically resolved in ESM.
- ESM supports Top-Level Await, ideal for database initialization during the module loading phase.

## Universal Resource Locators (URL)
- Use the standard WHATWG URL API. Fully deprecate the legacy `url.parse()`.
- Utilize `URLPattern` for API routing.
- Use `URLSearchParams` to safely build/read queries (prevents HTTP parameter pollution).
