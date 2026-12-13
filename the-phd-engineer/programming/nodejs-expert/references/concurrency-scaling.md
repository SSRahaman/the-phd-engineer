# Concurrency, Parallelism, and Multi-Core Architectures

## Child Process
- `node:child_process` bridges Node.js with native system binaries and shell scripts.
- **`spawn()`**: Stream-based, optimal for infinite streams or large file processing. Extremely low memory overhead.
- **`exec()`**: Buffer-based. Truncates output if it exceeds `maxBuffer` (1MB). Highly susceptible to shell injection attacks.
- **`execFile()`**: Buffer-based, but safe as it executes the binary directly, bypassing the shell. Use this over `exec()` for known binaries.
- **`fork()`**: Spawns an entirely new Node.js V8 isolate for IPC messaging, carrying high memory overhead.

## The Cluster Module
- `node:cluster` allows a primary process to fork child workers that share the same server port bindings.
- Under the hood, it uses round-robin scheduling (on POSIX) to distribute TCP socket handles across the worker pool.
- Standard production practice is to abstract `cluster` using robust process managers like PM2 for zero-downtime reloads and automated recovery.

## Worker Threads
- `node:worker_threads` enables true multi-threading within a *single* Node.js runtime instance.
- **Use Case:** Ideal for heavily CPU-bound operations (e.g., cryptography, deep mathematical computations) that would otherwise block the main event loop.
- Threads share raw memory segments via `SharedArrayBuffer` and communicate efficiently via `MessagePort`, avoiding the serialization latency of JSON across IPC pipes.
