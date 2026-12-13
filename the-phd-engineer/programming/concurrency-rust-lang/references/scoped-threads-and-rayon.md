# Scoped threads, `rayon` data parallelism, and threads vs. async

Contents: [std::thread::scope: borrowing across threads](#stdthreadscope-borrowing-across-threads) ·
[Collecting results with ScopedJoinHandle](#collecting-results-with-scopedjoinhandle) ·
[crossbeam's scope, briefly](#crossbeams-scope-briefly) ·
[rayon: the mental model](#rayon-the-mental-model) ·
[rayon::join](#rayonjoin) ·
[rayon::par_iter](#rayonpar_iter) ·
[rayon::scope](#rayonscope) ·
[Sizing the pool](#sizing-the-pool) ·
[Threads vs. async](#threads-vs-async) ·
[Pitfalls](#pitfalls)

## `std::thread::scope`: borrowing across threads

`thread::spawn` needs `'static` because nothing guarantees the spawned thread finishes
before the caller's stack frame goes away. `std::thread::scope` (stable since **1.63.0**)
closes that gap from the other direction — it adds a *runtime* guarantee (every thread
spawned inside the scope is joined before `scope()` returns) so the *type system* can
relax `'static` down to `'scope`, the scope's own lifetime:

```rust
pub fn scope<'env, F, T>(f: F) -> T
where
    F: for<'scope> FnOnce(&'scope Scope<'scope, 'env>) -> T;

// Contrast the bound on the closure you spawn inside it:
impl<'scope, 'env> Scope<'scope, 'env> {
    pub fn spawn<F, T>(&'scope self, f: F) -> ScopedJoinHandle<'scope, T>
    where
        F: FnOnce() -> T + Send + 'scope,
        T: Send + 'scope;
}
```

`F`/`T` only need to outlive the scope, not the whole program — so a scoped thread can
borrow directly from the parent's local variables, no `Arc`, no `clone()`, no `unsafe`:

```rust
use std::thread;

fn main() {
    let mut data = vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

    thread::scope(|s| {
        for chunk in data.chunks_mut(3) {
            // `chunk: &mut [i32]` borrows part of `data` — sound because
            // `chunks_mut` hands out *disjoint* sub-slices, so no two
            // spawned threads ever touch the same element.
            s.spawn(move || {
                for x in chunk.iter_mut() {
                    *x *= 2;
                }
            });
        }
    }); // every spawned thread is joined here, before `scope()` returns

    println!("{data:?}"); // [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]
}
```

If a scoped thread panics, `scope()` itself panics (after still joining every other
thread spawned in it) — panics are not silently swallowed the way a detached
`thread::spawn` handle you never `.join()` would swallow one.

## Collecting results with `ScopedJoinHandle`

The implicit join at the end of `scope()` doesn't hand you return values — for that,
keep the handles `Scope::spawn` returns and join them yourself, from inside the scope:

```rust
use std::thread;

fn main() {
    let numbers = vec![10, 20, 30, 40];

    let sums: Vec<i32> = thread::scope(|s| {
        let handles: Vec<_> = numbers
            .chunks(2)
            .map(|chunk| s.spawn(move || chunk.iter().sum::<i32>()))
            .collect();

        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    println!("{sums:?}"); // [30, 70]
}
```

## crossbeam's scope, briefly

Before `std::thread::scope` stabilized, `crossbeam_utils::thread::scope` (or the
`crossbeam::scope` re-export) was the standard way to do this — it predates std's
version by years and has a very similar shape. For the common case of "borrow local
data, spawn some threads, join them," std now covers it with no extra dependency;
reach for crossbeam's version only if you need something its slightly different API
offers that std's doesn't (check current docs — this corner moves slowly, since std
absorbed the main use case).

## `rayon`: the mental model

`rayon` (1.12.x) gives you a **global, work-stealing thread pool** sized to your core
count by default, plus APIs to submit work to it. You don't create or manage OS threads
yourself — you describe *what can run in parallel*, and rayon's scheduler decides
whether it actually does, based on idle cores. This makes rayon composable: nested
parallel calls don't multiply your thread count, they just contend for the same pool.

## `rayon::join`

The core primitive everything else is built on — potentially runs two closures in
parallel (falls back to sequential if no core is free), stack-allocated, near-zero
overhead when it doesn't actually parallelize:

```rust
fn fib(n: u64) -> u64 {
    if n < 2 {
        return n;
    }
    let (a, b) = rayon::join(|| fib(n - 1), || fib(n - 2));
    a + b
}

fn main() {
    println!("{}", fib(30));
}
```

## `rayon::par_iter`

Turns a sequential iterator chain parallel by changing `.iter()` and friends to
`.par_iter()`/`.par_iter_mut()`/`.into_par_iter()` (all brought in via
`rayon::prelude::*`):

```rust
use rayon::prelude::*;

fn main() {
    let numbers: Vec<u64> = (1..=1_000_000).collect();

    let sum: u64 = numbers.par_iter().sum();
    let doubled: Vec<u64> = numbers.par_iter().map(|&n| n * 2).collect();

    println!("sum = {sum}, first few doubled = {:?}", &doubled[..5]);
}
```

Results match the sequential version as long as your closures are pure with respect to
ordering — if they have side effects (sending over a channel, writing to a shared
`Vec` under a lock), those side effects can happen in a different order than the
sequential version would produce, even though the *final collected result* is still
correct.

## `rayon::scope`

Syntactically similar to `std::thread::scope`, but semantically different in three
ways worth knowing before you reach for it:

```rust
pub fn scope<'scope, OP, R>(op: OP) -> R
where
    OP: FnOnce(&Scope<'scope>) -> R + Send,
    R: Send;
```

1. **Spawned work runs on rayon's thread pool, not new OS threads** — `s.spawn(...)`
   inside `rayon::scope` submits a task to the pool; it does not create a `std::thread`.
2. **`scope()` blocks the calling thread** until every task spawned into it completes —
   same externally-observable behavior as `thread::scope`, different mechanism
   underneath.
3. **Tasks spawned via `scope()` are heap-allocated**, unlike `join()`'s pure stack
   allocation — for tight recursive splitting (like `fib` above), prefer `join`; reach
   for `scope` when you have a known, moderate number of heterogeneous tasks to fan out.

```rust
fn fib(n: u64) -> u64 {
    if n < 2 { n } else { fib(n - 1) + fib(n - 2) }
}

fn main() {
    let mut results = vec![0u64; 4];

    rayon::scope(|s| {
        for (i, slot) in results.iter_mut().enumerate() {
            s.spawn(move |_| {
                *slot = fib(20 + i as u64);
            });
        }
    }); // blocks here until every task above has written its slot

    println!("{results:?}");
}
```

Note the closure rayon's `Scope::spawn` takes an argument (conventionally `_`, a
`&Scope<'scope>` for spawning further nested tasks from inside) — this is different from
`std::thread::Scope::spawn`'s zero-argument closure. Easy to mix up if you're switching
between the two in the same file.

## Sizing the pool

```rust
use std::thread;

fn configure_global_pool() {
    let threads = thread::available_parallelism().map(|n| n.get()).unwrap_or(4);

    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|i| format!("rayon-worker-{i}"))
        .build_global()
        .expect("global pool already initialized — call this exactly once, early");
}
```

`ThreadPoolBuilder::build_global()` can only succeed once per process — call it (if at
all) once, early, typically at the top of `main`. Left unconfigured, rayon sizes itself
from the `RAYON_NUM_THREADS` env var, falling back to the number of logical CPUs. See
`references/send-sync-and-threads.md`'s neighbor fact: `available_parallelism()` isn't
cached and can misjudge container CPU quotas — compute it once, not per task, and allow
an env override in production if you need to tune it without a rebuild.

## Threads vs. async

Threads (and `rayon` on top of them) give you **parallelism** — genuine simultaneous
execution across cores, at the cost of a relatively heavy OS thread. Async gives you
**concurrency** — many cheap tasks time-sliced onto a small pool of threads by a runtime
like Tokio, which is the right tool for I/O-bound work with lots of mostly-idle
connections, and the *only* way to get concurrency at all on targets with no OS threads
(WASM, some embedded async executors). The Book's **ch17.6, "Futures, Tasks, and
Threads,"** is the canonical treatment of this tradeoff and how to combine them; async
itself is out of scope for this skill.

The two aren't in tension so much as complementary: a common production shape is an
async service that offloads genuinely CPU-bound work (image processing, compression,
big serialization jobs) onto a `rayon` pool or `tokio::task::spawn_blocking`, rather
than doing it inline on an async task and stalling that executor thread for everyone
else scheduled on it. One concrete mechanism connects the two directly: `MutexGuard`
isn't `Send` on platforms that require a lock to be released on the thread that
acquired it, so a future holding a std `MutexGuard` across an `.await` is itself not
`Send` and won't spawn on a multi-threaded runtime — the same compiler rule that makes
threaded code sound is also what's stopping you there. See
`references/send-sync-and-threads.md` for the `Send`/`Sync` fundamentals underneath both.

## Pitfalls

- **Expecting `rayon::scope`'s `spawn` to be fire-and-forget.** It isn't — the
  *enclosing* `scope()` call blocks until every task inside it finishes, same as
  `std::thread::scope`. If you want genuinely detached background work, that's what
  spawning onto the pool without a scope (or a plain `thread::spawn`) is for.
- **Calling rayon (or any CPU-heavy loop) directly inside an async task on a shared
  multi-threaded runtime.** It blocks that executor thread for every other task
  scheduled on it. Move the work to `tokio::task::spawn_blocking` (or hand it to
  `rayon` from outside the async call graph and `.await` a channel/oneshot for the
  result) instead of calling it inline.
- **Mixing up the two `Scope::spawn` closure signatures.** `std::thread::Scope::spawn`
  takes `FnOnce() -> T`; `rayon::Scope::spawn` takes `FnOnce(&Scope<'scope>)`. Easy to
  get a confusing type error copy-pasting between the two.
- **Calling `ThreadPoolBuilder::build_global()` more than once**, or after rayon has
  already lazily initialized its default global pool (the first parallel operation you
  run initializes it if you haven't already) — it returns an error on the second call,
  it doesn't reconfigure anything.
- **Using `rayon::scope` for tight recursive splitting** (like a naive Fibonacci or a
  divide-and-conquer sort) where `join`'s stack allocation would do — `scope`'s
  heap-allocated tasks cost more per call, which adds up fast at deep recursion depths.
