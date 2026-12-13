# `Send`, `Sync`, and spawning OS threads

Contents: [The two traits that make concurrency safe](#the-two-traits-that-make-concurrency-safe) ·
[Which common types are Send/Sync](#which-common-types-are-sendsync-and-why) ·
[`thread::spawn` and why `'static`](#threadspawn-and-why-static) ·
[`move` closures](#move-closures) ·
[Joining and panics](#joining-and-panics) ·
[`thread::Builder`](#threadbuilder-names-stack-size-and-recoverable-spawn) ·
[Manually implementing `Send`/`Sync`](#manually-implementing-sendsync-rare) ·
[Pitfalls](#pitfalls)

## The two traits that make concurrency safe

Rust has exactly two marker traits for concurrency, both declared `unsafe auto trait` in
`std::marker`:

```rust
pub unsafe auto trait Send {}
pub unsafe auto trait Sync {}
```

- **`Send`** — a value of this type can be *moved* to another thread. Ownership
  transfers; the original thread can no longer touch it.
- **`Sync`** — a *reference* to this type (`&T`) can be shared with another thread.
  Formally: `T: Sync` if and only if `&T: Send`.

They're **auto traits**: the compiler derives them structurally. A struct is `Send` if
every field is `Send`; it's `Sync` if every field is `Sync`. You never write
`impl Send for MyStruct {}` for an ordinary struct — it just falls out of what the
struct contains. They're **unsafe** traits because a manual `impl` is a promise to the
compiler that you have personally verified thread safety by some means it can't check
(see [Manually implementing Send/Sync](#manually-implementing-sendsync-rare)).

This is genuinely the entire foundation. `Mutex<T>`, `Arc<T>`, channels, and `rayon` are
not compiler-privileged — they're regular library types whose `Send`/`Sync`
implementations are carefully chosen (and documented) so that using them correctly is
the only way to get code past the borrow checker at all. If you see a compiler error
mentioning `Send` or `Sync`, the compiler isn't complaining about a library detail; it
found a real way your code could data-race and refused to build it.

## Which common types are Send/Sync, and why

| Type | `Send` | `Sync` | Why |
|---|---|---|---|
| `i32`, `bool`, `[T; N]` (T: Send) | yes | yes | No shared mutable state at all. |
| `String`, `Vec<T>` (T: Send) | yes | yes | Owns its heap buffer exclusively; no aliasing. |
| `Rc<T>` | **no** | **no** | Reference count is a plain (non-atomic) integer. Two threads cloning the same `Rc` can race on the count — see the Book's ch16.4 example. |
| `Arc<T>` | yes, if `T: Send + Sync` | yes, if `T: Send + Sync` | Reference count is atomic, so cloning across threads is race-free. Still needs `T: Sync` because multiple threads can dereference the same `Arc` concurrently. |
| `Cell<T>`, `RefCell<T>` | yes, if `T: Send` | **no** | Interior mutability through `&self` with zero synchronization (`Cell`) or a non-atomic runtime borrow flag (`RefCell`). Fine on one thread, unsound if shared. |
| `Mutex<T>`, `RwLock<T>` | yes, if `T: Send` | yes, if `T: Send` (`Mutex`) / `T: Send + Sync` (`RwLock`) | See `references/arc-mutex-rwlock-poisoning.md` for exactly why the bounds differ between the two. |
| `*const T`, `*mut T` | **no** | **no** | Raw pointers carry no ownership or aliasing information the compiler can check, so they opt out by default. (You can still send an address as a `usize`.) |
| `MutexGuard<'_, T>` | **no** (except when `T` itself opts back in) | yes, if `T: Sync` | On platforms using POSIX threads, a mutex must be unlocked by the same OS thread that locked it, so the guard can't be handed to another thread. This is *why* holding a guard across `.await` breaks `Send` futures — see `references/scoped-threads-and-rayon.md`. |

## `thread::spawn` and why `'static`

```rust
pub fn spawn<F, T>(f: F) -> JoinHandle<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
```

Two bounds, one reason each:

- **`Send`** — the closure `F` and its return value `T` both cross a thread boundary
  (into the new thread, and back out through `join()`), so both must be safe to move.
- **`'static`** — `thread::spawn` returns immediately; the spawned thread's lifetime is
  independent of the caller's stack frame. Nothing stops the caller from returning (and
  dropping its local variables) while the spawned thread is still running, so the
  closure cannot borrow anything with a shorter lifetime. `'static` means "owned, or a
  reference to something that lives for the whole program" — not "lives forever."

If you need to borrow local data instead of moving/cloning it, that's exactly what
`std::thread::scope` is for — it trades the unbounded `'static` requirement for a
runtime guarantee that the thread finishes before the borrow ends. See
`references/scoped-threads-and-rayon.md`.

## `move` closures

```rust
use std::thread;

fn main() {
    let numbers: Vec<i32> = (1..=1000).collect();

    // Without `move`, the closure would try to borrow `numbers`, and the borrow
    // can't be proven to outlive `main`'s stack frame — this is a compile error:
    // "closure may outlive the current function, but it borrows `numbers`...".
    let handle = thread::spawn(move || {
        let total: i64 = numbers.iter().map(|&n| n as i64).sum();
        total
    });

    let total = handle.join().expect("worker thread panicked");
    println!("total = {total}");
}
```

`move` forces the closure to take ownership of everything it captures instead of
borrowing it, which is what lets the closure satisfy `'static`. The common follow-up
mistake is reaching for `move` on a value you still need in the caller: once moved, it's
gone from the outer scope. The idiomatic fix when you need a value both inside and
outside the thread is to clone what you can afford to clone before the `move`:

```rust
use std::sync::Arc;
use std::thread;

fn main() {
    let config = Arc::new(String::from("prod"));

    // Re-bind a clone with the *same name* before the closure, so `move` only
    // takes the clone — the original `config` is still usable after this.
    let handle = {
        let config = Arc::clone(&config);
        thread::spawn(move || {
            println!("worker sees config = {config}");
        })
    };

    println!("main still has config = {config}");
    handle.join().unwrap();
}
```

`Arc::clone(&config)` increments an atomic refcount (cheap, `O(1)`) rather than deep
copying the `String`; both the clone and the original point at the same heap
allocation, freed once the last `Arc` drops.

## Joining and panics

```rust
pub fn join(self) -> Result<T, Box<dyn Any + Send + 'static>>
```

`JoinHandle<T>::join()` blocks the calling thread until the spawned thread finishes.
`std::thread::Result<T>` is a type alias for that `Result`. If the spawned thread
panicked, `join()` returns `Err` wrapping whatever value was passed to `panic!` —
usually a `&'static str` or a `String` — type-erased behind `Any` because `panic!`
accepts any `Send` payload. `Box<dyn Any + Send>` does implement `Debug` (just not a very
informative one), so `.unwrap()`/`.expect(...)` on a join result is idiomatic and is
exactly what the Rust Book uses in ch16.1:

```rust
use std::thread;

fn main() {
    let handle = thread::spawn(|| {
        panic!("worker exploded");
    });

    match handle.join() {
        Ok(()) => println!("worker finished normally"),
        Err(payload) => {
            let msg = payload
                .downcast_ref::<&str>()
                .copied()
                .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
                .unwrap_or("<non-string panic payload>");
            eprintln!("worker panicked: {msg}");
        }
    }
}
```

A panic in a spawned thread does **not** crash the process or unwind into the thread
that called `join()` — it's converted into this `Err`. It's your responsibility to
notice and handle it; a detached thread (see below) that panics silently is a real,
easy-to-miss failure mode in long-running services.

## `thread::Builder`: names, stack size, and recoverable spawn

`thread::spawn` panics if the OS fails to create the thread (e.g., you're out of
threads/memory). `thread::Builder` gives you a recoverable path plus a thread name
(shown in panic messages and by OS tools) and a custom stack size:

```rust
use std::thread;

fn main() -> std::io::Result<()> {
    let handle = thread::Builder::new()
        .name("report-worker".into())
        .stack_size(4 * 1024 * 1024) // 4 MiB, up from the platform default
        .spawn(|| {
            // heavy, deeply recursive, or large-stack-frame work here
        })?;

    handle.join().expect("report-worker panicked");
    Ok(())
}
```

## Manually implementing `Send`/`Sync` (rare)

You almost never need this — reach for it only when wrapping something that's `!Send`/
`!Sync` purely because it contains a raw pointer, and you can prove by construction
(e.g., exclusive ownership, or your own internal synchronization) that sharing it is
actually sound:

```rust
use std::marker::PhantomData;

/// A handle to a resource that is only ever touched through FFI calls that are
/// documented as thread-safe by the vendor. The raw pointer alone makes this
/// struct `!Send`/`!Sync` by default; we assert that the vendor's synchronization
/// makes both actually safe.
struct FfiHandle {
    ptr: *mut std::ffi::c_void,
    _marker: PhantomData<()>,
}

// SAFETY: the vendor SDK's documentation guarantees `vendor_call` is safe to invoke
// concurrently from multiple threads on the same handle; no thread-confined state
// is kept on the Rust side.
unsafe impl Send for FfiHandle {}
unsafe impl Sync for FfiHandle {}
```

Every `unsafe impl Send`/`Sync` should carry a `// SAFETY:` comment that a reviewer can
actually check independently — this is exactly the kind of code where "it compiled" and
"it's correct" are unrelated facts.

## Pitfalls

- **Forgetting `move` and expecting a borrow to work.** The fix is almost always `move`
  plus, if you still need the value afterward, cloning (or wrapping in `Arc`) before the
  closure — never fight the compiler by adding lifetime annotations to `thread::spawn`
  itself; there's no annotation that makes a non-`'static` borrow satisfy it.
- **Putting an `Rc<T>` (or anything containing one) in a spawned closure.** This is a
  compile error, not a runtime race, precisely because `Rc<T>` is `!Send`. The fix is
  `Arc<T>`, not `unsafe impl Send`.
- **Dropping a `JoinHandle` without joining it.** This does not stop or "leak" the
  thread — it **detaches** it (comparable to `pthread_detach`). The thread keeps running
  to completion independently, and if it panics, nothing observes that panic. Detaching
  is sometimes intentional (fire-and-forget background work) but is easy to do by
  accident, e.g. by not binding the result of `thread::spawn(..)` at all.
- **Assuming `'static` means "lives forever."** It means "no borrowed data with a
  lifetime shorter than the whole program" — an owned `String` or `Vec<T>` is `'static`
  even though it's created and dropped at runtime like anything else.
