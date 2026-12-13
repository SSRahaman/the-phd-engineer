# Diagnostics, Profiling, and Extensibility

## Diagnostics and Profiling
- For runtime analysis, the `node:inspector` natively exposes the V8 Inspector Protocol.
- Use `inspector.Session` to programmatically trigger CPU and Heap Profilers in production code. 
- Serialize dense telemetry to a `.cpuprofile` file for visual analysis via Flame Graphs in Chrome DevTools to locate synchronous bottlenecks blocking the event loop.

## Security Implications of the V8 Debugger
- Binding the inspector port (default 9229) to a public IP (`0.0.0.0`) provides an unauthenticated Remote Code Execution (RCE) vector to any network-adjacent attacker.
- Even when bound to `127.0.0.1`, DNS rebinding attacks are possible. Node.js strictly validates the `Host` header to prevent this.
- **Best Practice:** To debug remote production environments safely, strictly tunnel the debugger connection securely over SSH.

## C++ Addons and Node-API
- Use Node-API (formerly N-API) for native C++ extensions. It provides an Application Binary Interface (ABI) guarantee, ensuring native code compiled for one Node.js version operates seamlessly on future runtime updates without recompilation.
- To prevent memory leaks/segmentation faults across multiple execution contexts (like `worker_threads`), C++ addons must be meticulously constructed as "context-aware".
- Completely eliminate global static data structures. 
- Register cleanup hooks (`node::AddEnvironmentCleanupHook()`) during initialization to immediately execute memory deallocation upon thread termination.
