---
name: concurrency-rust-lang
description: >-
  Write fearless concurrent Rust: the `Send`/`Sync` marker traits let the compiler prove
  thread safety at compile time. Covers `thread::spawn` (`'static` + `Send` bounds,
  `move` closures, `JoinHandle`, `thread::Builder`), sharing state via
  `Arc<Mutex<T>>`/`RwLock<T>` (lock poisoning, `clear_poison`, deadlock patterns and
  fixes), message passing (`mpsc`, `crossbeam-channel`, `select!`, bounded/rendezvous
  channels), atomics and memory `Ordering`
  (Relaxed/Acquire/Release/AcqRel/SeqCst, CAS loops), borrowing stack data across threads
  with `std::thread::scope`, data parallelism with `rayon`
  (`par_iter`/`join`/`scope`/`ThreadPoolBuilder`), a threads-vs-async guide, and the
  bare-metal/`no_std` angle — volatile MMIO, `critical-section`, `portable-atomic`, and
  lock-free SPSC queues for interrupt-shared state. Use this whenever you write, review,
  or debug multi-threaded, parallel, lock-free, or interrupt-shared Rust code — a
  `Send`/`Sync` compiler error, a deadlock, a poisoned-mutex panic, or choosing between
  mutex, channel, atomic, and rayon — even if the user just says "make this run in
  parallel."
  Part of the **Rust language skills collection** (its name ends in
  `-rust-lang`) — when the user asks to "load all rust lang skills", load this together
  with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Fearless concurrency — threads, Send/Sync, locks, channels, atomics, and lock-free Rust

Rust's concurrency story is the ownership model extended across thread boundaries: two
unsafe auto traits, `Send` (a value can move to another thread) and `Sync` (a reference
can be shared with another thread — formally `T: Sync` iff `&T: Send`), let the compiler
derive thread safety for every type structurally and turn unsafe sharing into a compile
error instead of a runtime race. Everything else here — `Mutex`, `RwLock`, `Arc`,
channels, atomics, `rayon` — is ordinary library code built on top of those two traits,
not special compiler magic: if a type is `Send`/`Sync` the standard primitives just work,
and if it isn't, no amount of `unsafe` in your own code makes sharing it actually sound.
`thread::spawn` requires `F: Send + 'static` and `T: Send + 'static` because the new
thread might outlive its caller and nothing can prove a borrow stays valid that long;
`std::thread::scope` relaxes `'static` to `'scope` by adding a *runtime* guarantee —
every scoped thread is joined before `scope()` returns — so borrowing the parent's stack
becomes provably safe again. Shared mutable state defaults to a blunt but honest failure
mode: a `Mutex`/`RwLock` **poisons** itself when a thread panics while holding the lock,
because the data's invariants might be broken and every other thread deserves to know
rather than silently continue on corrupt state. Below the OS-thread layer the same rules
keep working: atomics and their memory `Ordering` are what make lock-free code and
shared, memory-mapped hardware registers sound, even in `no_std` with no threads at all.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Compiler version** | Latest stable is **1.98.0** (2026-08-20); beta 1.99.0, nightly 1.100.0. Rust ships on a ~6-week train (the prior stable, 1.97.1 on 2026-07-16, patched an LLVM miscompilation). | Verify the exact current patch at [releases.rs](https://releases.rs/) or [blog.rust-lang.org/releases](https://blog.rust-lang.org/releases/) before citing a version. 1.98 stabilized `Atomic<T>::from_mut`, `get_mut_slice`, and `from_mut_slice` — safe `&mut T` ↔ `&mut Atomic<T>` reinterpretation when you have exclusive access; see `references/atomics-and-memory-ordering.md`. |
| **Edition** | **2024**, stable since **1.85.0** (2025-02-20). | The concurrency APIs in this skill are `std`-level and edition-independent, but 2024 tightened `static mut` reference ergonomics — relevant to `references/bare-metal-lock-free-no-std.md`. |
| **`std::thread::scope`** | Stable since **1.63.0** (Aug 2022). | You no longer need `crossbeam::thread::scope` just to borrow stack data across threads — std covers the common case. |
| **`Mutex`/`RwLock::clear_poison()`** | Stable since **1.77.0** (Mar 2024). | Poisoned locks are recoverable in place now, not only via `into_inner()` + rebuild. |
| **`std::sync::mpsc` internals** | Rewritten in **1.67.0** (Jan 2023) as a thin wrapper around a vendored, crossbeam-channel-derived algorithm (`sync::mpmc`). Public API unchanged. | Old "mpsc is slow/buggy" writeups predate this rewrite and are stale. |
| **The Rust Book's structure** | Concurrency is **ch16** (16.1 threads, 16.2 message passing, 16.3 shared state, 16.4 `Send`/`Sync`). Async got its own **ch17** (17.1–17.6) in current book editions, with **17.6 "Futures, Tasks, and Threads"** as the canonical threads-vs-async writeup. | Don't cite the old standalone "async book" as the primary async reference — it's been folded into the main Book. |
| **rayon / crossbeam** | rayon **1.12.x**; crossbeam-channel **0.5.16** / crossbeam-utils **0.8.22** (both 2026-07-06). | These move fast — check the crate's `Cargo.toml`/crates.io page for the exact current version and MSRV before pinning in CI. |

If any fact above is stale when you read this, trust `doc.rust-lang.org` (or crates.io
for rayon/crossbeam versions) over this table.

## Production map — where to go

- **`Send`/`Sync` and spawning OS threads** — the marker traits, why `Rc<T>` and
  `MutexGuard<T>` aren't `Send`, `thread::spawn`'s `'static + Send` bounds, `move`
  closures, `JoinHandle<T>`/panic propagation, `thread::Builder` for names and stack
  size → `references/send-sync-and-threads.md`
- **Shared state: `Arc<Mutex<T>>`/`RwLock<T>` and poisoning** — why `Mutex<T>` only
  needs `T: Send` while `Arc<T>`/`RwLock<T>` need `T: Send + Sync`, poisoning mechanics
  and recovery, `parking_lot` as the non-poisoning alternative, real deadlock patterns
  (lock-order inversion, self-deadlock, the `let _ = lock()` footgun, RwLock writer
  starvation) with fixes → `references/arc-mutex-rwlock-poisoning.md`
- **Message passing: `mpsc` and `crossbeam-channel`** — unbounded vs bounded vs
  rendezvous channels, multi-producer/single-consumer vs true MPMC, `select!`,
  worker-pool patterns, backpressure → `references/channels-mpsc-and-crossbeam.md`
- **Atomics and memory `Ordering`** — the atomic types, all five orderings explained
  precisely, CAS loops (`compare_exchange` vs `_weak`), the flag+payload
  Release/Acquire handoff pattern, `spin_loop()` → `references/atomics-and-memory-ordering.md`
- **Scoped threads, `rayon`, and threads vs async** — `std::thread::scope`'s `'scope`
  vs `'static` trick, `rayon::join`/`scope`/`par_iter`/`ThreadPoolBuilder`, sizing a
  pool with `available_parallelism()`, and a brief decision guide for threads/rayon
  (parallelism) vs async (concurrency) → `references/scoped-threads-and-rayon.md`
- **Bare-metal, lock-free, and `no_std`** — volatile MMIO, the `critical-section`
  crate's portable `Mutex<T>`, `portable-atomic` for targets without native atomics,
  lock-free SPSC queues (`heapless`, `bbqueue`, `rtrb`) for interrupt-to-main-loop
  handoff, and multi-core critical-section pitfalls →
  `references/bare-metal-lock-free-no-std.md`

## Threads vs. async, briefly

Threads (and `rayon` on top of them) give you **parallelism**: real, simultaneous
execution across CPU cores, at the cost of a relatively heavy OS thread (typically a
megabyte-plus stack, kernel scheduling). Async gives you **concurrency**: many cheap
tasks time-sliced onto a small pool of threads by a runtime like Tokio, which wins big
for I/O-bound workloads with thousands of mostly-idle connections, and is also how you
get concurrency at all on targets with no native threads (WASM, some embedded
executors). Reach for threads/rayon when the work is CPU-bound and you want it spread
across cores; reach for async when the work is I/O-bound and you want to hold many
concurrent operations cheaply. Real programs frequently need both — offload CPU-bound
work from an async task with something like `tokio::task::spawn_blocking` (or run it on
a `rayon` pool) rather than blocking an async executor thread. One concrete mechanism
ties the two together: `std::sync::MutexGuard` isn't `Send` on platforms that require a
lock to be released on the thread that acquired it (POSIX), so a future that holds a
std `MutexGuard` across an `.await` point is itself not `Send` and won't spawn on a
multi-threaded runtime — the compiler is telling you the same thing it tells you about
threads, for the same reason. See `references/scoped-threads-and-rayon.md` for more, and
the Book's ch17.6 ("Futures, Tasks, and Threads") for the full async treatment, which is
out of scope for this skill.

## Production checklist / the mistakes that bite

- **Don't hold a lock guard across `.await`.** Drop it (or copy out what you need)
  before awaiting. This is also *why* it often fails to compile at all — see above.
- **`let _ = mutex.lock().unwrap();` does not hold the lock.** The naming matters: `_`
  drops the temporary immediately at the end of the statement; `let _guard = ...` (any
  real, if underscore-prefixed, binding) holds it for the rest of the scope. This exact
  bug — accidentally releasing a lock instantly — has shipped in production more than
  once.
- **`std::sync::Mutex` is not reentrant.** Locking it twice on the same thread (directly,
  or via a helper method that locks again while you already hold the guard) deadlocks
  forever; it does not error or panic.
- **Lock-order inversion is the #1 real-world deadlock.** If thread A locks `x` then `y`
  while thread B locks `y` then `x`, they can deadlock. Fix by always acquiring multiple
  locks in one consistent global order everywhere in the codebase, or by restructuring so
  nested locking never happens.
- **Poisoning is a signal, not proof of corruption, and it isn't airtight** — panics
  inside a `Drop` impl, across `catch_unwind`, or from a foreign (non-Rust) exception can
  skip it. Decide deliberately: `.unwrap()` to fail fast (fine for most services, since a
  poisoned lock usually means a bug that should crash and restart), recover with
  `clear_poison()` after validating the data, or adopt `parking_lot::Mutex` if you don't
  want poisoning semantics at all.
- **`RwLock` writer starvation is real and OS-dependent.** A busy read path can starve a
  waiting writer indefinitely on some platforms — std makes no fairness guarantee.
  Benchmark before assuming `RwLock` beats `Mutex` for your actual read/write ratio.
- **An unbounded channel in front of a slower consumer is a memory leak with extra
  steps.** Default to `sync_channel(n)` / `crossbeam_channel::bounded(n)` so `send()`
  applies real backpressure; reach for unbounded only when you've reasoned about worst-case
  queue depth.
- **`Ordering::Relaxed` is not "no rules for free."** It only guarantees the one
  operation is atomic — it says nothing about the visibility of any *other* memory you
  wrote. Gating access to other data needs a Release/Acquire edge (or `SeqCst`) at the
  handoff point.
- **`available_parallelism()` isn't cached and can be wrong under containers/cgroups.**
  Call it once at startup, allow an env-var override for production tuning, don't call it
  per-task.
- **A critical section only excludes the current core.** On multi-core microcontrollers
  (RP2040, multicore ESP32, etc.), `critical_section::with`/`interrupt::free` alone does
  not protect against the *other* core — you need a target-support crate that supplies a
  real cross-core primitive (hardware spinlock or atomics), not just "disable interrupts."

## Reference index

| Read this | When |
|---|---|
| `references/send-sync-and-threads.md` | A `Send`/`Sync` compiler error, spawning threads, `JoinHandle`/panics, `move` closures |
| `references/arc-mutex-rwlock-poisoning.md` | Sharing state, a poisoned-lock panic, a suspected deadlock, choosing `Mutex` vs `RwLock` |
| `references/channels-mpsc-and-crossbeam.md` | Message passing, worker pools, `mpsc` vs `crossbeam-channel`, `select!`, backpressure |
| `references/atomics-and-memory-ordering.md` | Lock-free counters/flags, choosing an `Ordering`, CAS loops, false sharing |
| `references/scoped-threads-and-rayon.md` | Borrowing across threads without `Arc`, data parallelism, `rayon`, threads-vs-async |
| `references/bare-metal-lock-free-no-std.md` | `no_std`, MMIO/volatile access, interrupt-shared state, embedded lock-free queues |
