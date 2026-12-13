# Atomics and memory `Ordering`

Contents: [Atomic types and the lock-free guarantee](#atomic-types-and-the-lock-free-guarantee) ·
[Core operations](#core-operations) ·
[The five Orderings, precisely](#the-five-orderings-precisely) ·
[Practical guidance](#practical-guidance) ·
[Worked example: the flag+payload handoff](#worked-example-the-flagpayload-handoff) ·
[CAS loops: compare_exchange vs _weak](#cas-loops-compare_exchange-vs-_weak) ·
[Busy-waiting with spin_loop()](#busy-waiting-with-spin_loop) ·
[Pitfalls](#pitfalls)

## Atomic types and the lock-free guarantee

`std::sync::atomic` (re-exported from `core::sync::atomic`, so it's available in
`no_std` too) provides `AtomicBool`, `AtomicI8`/`I16`/`I32`/`I64`/`Isize`,
`AtomicU8`/`U16`/`U32`/`U64`/`Usize`, and `AtomicPtr<T>`. Every atomic type is `Send +
Sync` unconditionally — that's the entire point of the type. Where available, they're
guaranteed lock-free (no hidden global mutex backing them), and:

- 32-bit platforms like classic **PowerPC** and **MIPS** lack `AtomicU64`/`AtomicI64`.
- Legacy ARM (**ARMv4T**, **ARMv5TE**) has very limited native support; Linux targets
  fall back to kernel-assisted atomics.
- **ARMv6-M and ARMv8-M baseline** support only `load`/`store` — no compare-and-swap at
  all. Full CAS needs **ARMv7-M or ARMv8-M mainline**.

Use `#[cfg(target_has_atomic = "64")]` (and `"8"`/`"16"`/`"32"`/`"ptr"`) to gate code
portably instead of assuming a width is available. On targets that genuinely lack an
atomic your code needs (e.g. AVR, some RISC-V configurations without the `A` extension),
see `references/bare-metal-lock-free-no-std.md` for the `portable-atomic` crate.

## Core operations

- `load(order)` / `store(val, order)` — read / write.
- `swap(val, order)` — write, return the previous value.
- `compare_exchange(current, new, success, failure)` / `compare_exchange_weak(...)` —
  the compare-and-swap primitive everything else is built from.
- `fetch_add`/`fetch_sub`/`fetch_and`/`fetch_or`/`fetch_xor`/`fetch_max`/`fetch_min` —
  atomic read-modify-write, returning the *previous* value.

## The five `Ordering`s, precisely

Rust's `Ordering` mirrors C++20's memory model. Each one answers "what can the compiler
and CPU reorder around this operation, and what does another thread get to assume about
it":

- **`Relaxed`** — guarantees only that the operation itself is atomic (no torn
  reads/writes, no lost updates). Makes *no* promise about the order other threads
  observe it relative to any other memory access, by this thread or any other. Correct
  for values nothing else's visibility depends on — pure counters, stats.
- **`Release`** (stores only) — everything this thread wrote *before* the store becomes
  visible to any thread that later does an `Acquire` (or stronger) load of the same
  value. It's the "publish" half of a handoff.
- **`Acquire`** (loads only) — if the value loaded was written by a `Release` (or
  stronger) store, everything *that* thread wrote before its store becomes visible to
  everything this thread does after the load. It's the "receive" half.
- **`AcqRel`** (read-modify-write ops only, e.g. `fetch_add`, `compare_exchange`) —
  `Acquire` for the read half, `Release` for the write half, in one operation.
- **`SeqCst`** — everything `AcqRel` gives you, *plus* every thread in the program
  agrees on one single global order for all `SeqCst` operations on all atomics. It's the
  strongest, simplest-to-reason-about ordering, and usually the slowest (particularly on
  ARM/POWER, where it costs real fence instructions `Acquire`/`Release` don't need — on
  x86 the practical cost is often small, since ordinary stores are already close to
  `Release` and loads to `Acquire` in hardware).

`Release` and `Acquire` only do anything paired together on the *same* atomic — a
`Release` store nobody `Acquire`-loads publishes nothing to anyone.

## Practical guidance

- **Default to `SeqCst` until you've measured a bottleneck** and can articulate exactly
  which weaker ordering is sound and why. Getting this wrong doesn't usually crash your
  program in testing — it's a data race that happens to not manifest on your CPU, your
  compiler version, or under your test's timing, and then does in production. This is
  precisely the class of bug where "it works when I run it" proves nothing.
- **`Relaxed` is sound only when nothing else's visibility is gated by the value.** A
  pure counter (`fetch_add(1, Relaxed)`, final `load(Relaxed)` after joining every
  thread) is fine — the join itself is what establishes the happens-before edge, not the
  ordering on the add.
- **The classic real pattern is Release/Acquire as a "flag + payload" handoff**: write
  the payload with an ordinary (non-atomic) store, then publish with
  `flag.store(true, Release)`; the reader does `if flag.load(Acquire) { /* read payload */
  }`. The *flag's* ordering is what makes the *payload* write visible — the payload
  itself doesn't need to be atomic at all. See the worked example below.

## Worked example: the flag+payload handoff

```rust
use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

struct Shared {
    ready: AtomicBool,
    payload: UnsafeCell<u64>,
}

// SAFETY: `payload` is written exactly once, by the producer thread, strictly
// before `ready` is set with a `Release` store. The consumer only reads
// `payload` after observing `ready == true` via an `Acquire` load. That
// Release/Acquire pair creates a happens-before edge from the write to the
// read, so there is no data race — a single-writer-then-single-reader
// handoff, even though `UnsafeCell` itself has no built-in synchronization.
unsafe impl Sync for Shared {}

fn main() {
    let shared = Arc::new(Shared {
        ready: AtomicBool::new(false),
        payload: UnsafeCell::new(0),
    });

    let producer = Arc::clone(&shared);
    thread::spawn(move || {
        unsafe {
            *producer.payload.get() = 42; // plain write — no ordering on its own
        }
        producer.ready.store(true, Ordering::Release); // publishes the write above
    });

    loop {
        if shared.ready.load(Ordering::Acquire) {
            // This Acquire load observed the Release store, so we're
            // guaranteed to see the payload write that happened-before it.
            let value = unsafe { *shared.payload.get() };
            println!("got payload: {value}");
            break;
        }
        thread::sleep(Duration::from_micros(50));
    }
}
```

If both operations used `Ordering::Relaxed` instead, the *atomicity* of the flag itself
would still hold, but the guarantee this example depends on — that seeing `ready == true`
means the payload write is visible too — would be gone. The compiler and CPU would be
free to reorder the plain write to `payload` relative to the flag store (or the flag
load relative to the payload read), so the reader could observe `ready == true` and still
read a stale or torn `payload`. This is exactly the kind of bug that can pass every test
on x86 (which has strong store ordering in hardware) and fail on ARM, or fail only after
a future compiler version gets more aggressive about reordering — it's undefined
behavior by the language's rules regardless of whether a given run happens to "work."

## CAS loops: `compare_exchange` vs `_weak`

```rust
use std::sync::atomic::{AtomicUsize, Ordering};

/// Atomically sets `a` to `candidate` if `candidate` is larger than the
/// current value, and returns the resulting (possibly unchanged) value.
fn fetch_max(a: &AtomicUsize, candidate: usize) -> usize {
    let mut current = a.load(Ordering::Relaxed);
    loop {
        if candidate <= current {
            return current;
        }
        // `compare_exchange_weak` may fail spuriously (report failure even
        // though `current` still matched) on LL/SC architectures like ARM
        // and RISC-V. That's fine — and faster than `compare_exchange` —
        // specifically because we're already in a retry loop.
        match a.compare_exchange_weak(current, candidate, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return candidate,
            Err(actual) => current = actual, // someone else won the race — retry
        }
    }
}
```

Use `compare_exchange` (not `_weak`) for a single, one-shot attempt where spurious
failure would be wrong — anywhere you're not already looping. Use `compare_exchange_weak`
inside a retry loop like the one above, where an occasional unnecessary retry costs
nothing but a spurious failure would cost real correctness in a non-looping caller.

## Busy-waiting with `spin_loop()`

```rust
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::{hint, thread};

fn main() {
    let ready = Arc::new(AtomicBool::new(false));

    let worker = Arc::clone(&ready);
    thread::spawn(move || {
        // ... setup work ...
        worker.store(true, Ordering::Release);
    });

    let mut spins = 0u32;
    while !ready.load(Ordering::Acquire) {
        hint::spin_loop(); // hints the CPU (compiles to `PAUSE` on x86); does
                            // nothing on platforms without such a hint
        spins += 1;
        if spins > 10_000 {
            // Bound the spin: fall back to yielding the timeslice (or a real
            // blocking primitive — a condvar, `thread::park`) instead of
            // burning a core forever if the wait turns out to be long.
            thread::yield_now();
        }
    }
    println!("ready after {spins} spins");
}
```

`spin_loop()` (stable since 1.49.0) doesn't put the thread to sleep or involve the OS
scheduler at all — unlike `thread::yield_now()`, it just hints the CPU core that it's in
a busy-wait, which lets some processors save power or free up a hyperthread slot for a
few cycles. It's only appropriate for *short* expected waits; an unbounded spin loop with
no fallback is a real production hazard (priority inversion, wasted cores) — always cap
the iteration count or the wall-clock time before falling back to something that
actually yields the thread.

## Pitfalls

- **Treating `Relaxed` as "no synchronization needed."** It gives you atomicity, not
  visibility ordering. If some *other* piece of data's correctness depends on the order
  in which this atomic's changes become visible, `Relaxed` is the wrong choice — reach
  for `Acquire`/`Release` (or `SeqCst` if you're not sure).
- **Mixing orderings inconsistently on the same atomic across the codebase.** If one
  thread does `Release` stores and another does `Relaxed` loads on the same flag, you get
  none of the ordering guarantee — both sides of a `Release`/`Acquire` pair have to
  actually use `Acquire`/`Release` (or stronger) for the edge to exist.
- **False sharing between independent hot atomics.** Two unrelated `AtomicUsize`
  counters that happen to land in the same CPU cache line will contend even though no
  logical data is shared — see `crossbeam_utils::CachePadded` in
  `references/channels-mpsc-and-crossbeam.md`.
- **Assuming a passing test proves an ordering choice is correct.** Weak-ordering bugs
  are famously timing- and architecture-dependent; a `Relaxed` where `Acquire`/`Release`
  was needed can pass thousands of local test runs on x86 and still be wrong. When in
  doubt, use `SeqCst` and revisit with real measurements later, or work through the
  reasoning against [Mara Bos's *Rust Atomics and
  Locks*](https://marabos.nl/atomics/) (free online; ch. 2 covers the atomic operations
  themselves, ch. 3 covers memory ordering in depth) before relaxing an ordering in
  shipped code.
