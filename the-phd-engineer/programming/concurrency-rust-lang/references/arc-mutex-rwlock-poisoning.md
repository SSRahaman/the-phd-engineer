# `Arc<Mutex<T>>` / `RwLock<T>`: shared state, poisoning, and deadlocks

Contents: [The happy path](#the-happy-path-a-shared-counter) ·
[Why the Send/Sync bounds differ](#why-mutex-arc-and-rwlock-need-different-bounds) ·
[Poisoning mechanics](#poisoning-mechanics) ·
[Recovering from a poisoned lock](#recovering-from-a-poisoned-lock) ·
[`RwLock` specifics](#rwlock-specifics) ·
[Real deadlock patterns and fixes](#real-deadlock-patterns-and-fixes) ·
[`parking_lot` as an alternative](#parking_lot-as-an-alternative)

## The happy path: a shared counter

```rust
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let counter = Arc::new(Mutex::new(0_i64));
    let mut handles = Vec::new();

    for _ in 0..10 {
        let counter = Arc::clone(&counter);
        handles.push(thread::spawn(move || {
            for _ in 0..1000 {
                // `lock()` blocks until available, returns a RAII guard that
                // unlocks on drop. The critical section is just the increment.
                let mut n = counter.lock().unwrap();
                *n += 1;
            } // guard dropped here, lock released
        }));
    }

    for handle in handles {
        handle.join().unwrap();
    }

    println!("counter = {}", *counter.lock().unwrap()); // 10_000
}
```

`Arc<Mutex<T>>` is the default shape for "N threads need to read and write the same
value": `Arc` provides shared ownership so the value outlives any single thread, and
`Mutex` provides the exclusive access that makes mutation through a shared `&T` sound.

## Why Mutex, Arc, and RwLock need different bounds

This trips people up because the intuitive guess is "they all need `T: Send + Sync`,"
but only two of the three actually do:

| Type | Bound for `Sync` | Why |
|---|---|---|
| `Mutex<T>` | `T: Send` | Only **one** thread ever touches the inner `T` at a time — whichever thread currently holds the guard. `T` itself never needs to be provably shareable, because it's never actually shared concurrently. It still needs `T: Send` because the thread that locks and the thread that unlocks (drops the guard) can differ, i.e. `T` can effectively move between threads across a lock/unlock cycle. |
| `Arc<T>` | `T: Send + Sync` | `Arc` hands out plain `&T` to every thread that clones it, all *at the same time*, with no exclusivity at all. If `T` isn't `Sync`, two threads could get simultaneous unsynchronized access to it — exactly what `Arc<RefCell<T>>` would let you do if this bound didn't exist, and `RefCell`'s borrow counter isn't atomic. |
| `RwLock<T>` | `T: Send + Sync` | Same reasoning as `Arc`: multiple readers can hold `&T` at once, so `T` must be `Sync`. (Only one writer at a time needs exclusivity, but readers don't get it.) |

In other words: **`Mutex` earns its `Sync` impl by taking exclusivity away from you**;
`Arc`/`RwLock` earn theirs by requiring the inner type to already be safe to share.

## Poisoning mechanics

A `Mutex`/`RwLock` becomes **poisoned** when a thread panics while holding the guard.
The rationale straight from std: the panic may have happened mid-update, so the data
might be left in a state that violates whatever invariant your code normally maintains.
Rather than let the next thread silently operate on possibly-broken data, every
subsequent `lock()` returns `Err` until someone explicitly acknowledges the poisoning.

```rust
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let shared = Arc::new(Mutex::new(0_i64));

    let worker = Arc::clone(&shared);
    let _ = thread::spawn(move || {
        let mut guard = worker.lock().unwrap();
        *guard += 1;
        panic!("simulated bug mid-update"); // poisons the mutex on unwind
    })
    .join(); // must join before checking — poisoning happens on the other thread

    assert!(shared.is_poisoned());
    // From here, every `.lock().unwrap()` on `shared` panics too, until
    // someone recovers it — see below.
}
```

Two important caveats, both straight from the std docs:

- **Poisoning is only advisory.** `PoisonError<Guard>` has an `into_inner()` method that
  hands you the guard anyway, so poisoning can never make data permanently
  inaccessible — it's a flag you have to actively check, not a lock-out.
- **Panic detection isn't airtight.** Panics inside a `Drop` impl, across
  `catch_unwind` boundaries, or originating from a foreign (non-Rust) exception can skip
  poisoning. Don't rely on poisoning for soundness in `unsafe` code — treat it as a
  diagnostic signal for ordinary safe code, not a proof.

## Recovering from a poisoned lock

Three legitimate responses, in order of how often you actually want each one:

1. **Fail fast (`.unwrap()`).** For most services, a poisoned lock means a real bug
   already caused a panic; letting every subsequent caller panic too (and the process
   restart under a supervisor) is often the *correct* behavior, not a bug to work around.
2. **Recover in place with `clear_poison()`** (stable since 1.77.0), after you've
   inspected or repaired the data:

   ```rust
   use std::sync::{Arc, Mutex};

   fn recover(shared: &Arc<Mutex<i64>>) {
       let mut guard = shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
       // Inspect/repair `*guard` here if the invariant could actually be broken.
       // For a plain counter that panicked *after* completing its update, the
       // value is fine as-is.
       *guard += 1;
       shared.clear_poison();
       drop(guard);
       assert!(!shared.is_poisoned());
   }
   ```

3. **Rebuild via `into_inner()`** when recovery means discarding the old value
   entirely (e.g., replacing a corrupted cache): `Mutex::into_inner(self) -> LockResult<T>`
   consumes the mutex and gives you `T` (or `PoisonError<T>`) directly — useful when you
   can just construct a fresh `Mutex::new(..)` rather than patch the existing one.

## `RwLock` specifics

`RwLock<T>` only poisons when a **writer** panics while holding the exclusive lock — a
panic inside a reader does not poison it, since readers can't have mutated shared state
through a shared `&T` (barring interior mutability, which would need its own `Sync`
story). `read()`/`write()` return `LockResult<Guard>` exactly like `Mutex`, with the same
`is_poisoned()`/`clear_poison()` pair (both stable since 1.77.0).

The other `RwLock`-specific gotcha is **writer starvation**: std is explicit that "the
priority policy of the lock is dependent on the underlying operating system's
implementation" — there's no portable guarantee that a waiting writer ever gets in ahead
of a steady stream of new readers. If your workload has many short reads and occasional
writes, benchmark `RwLock` against a plain `Mutex` for your actual access pattern before
assuming the reader/writer split is a win; on some platforms and workloads it isn't.

## Real deadlock patterns and fixes

### 1. Lock-order inversion (the #1 real-world cause)

```rust
use std::sync::{Arc, Mutex};
use std::thread;

struct Account {
    id: u32,
    balance: Mutex<i64>,
}

// DEADLOCK-PRONE: locks whichever account is passed as `from` first, then
// `to` — the order depends on the caller, not on a fixed rule.
fn transfer_unsafe(from: &Account, to: &Account, amount: i64) {
    let mut from_balance = from.balance.lock().unwrap();
    let mut to_balance = to.balance.lock().unwrap();
    *from_balance -= amount;
    *to_balance += amount;
}

fn main() {
    let a = Arc::new(Account { id: 1, balance: Mutex::new(100) });
    let b = Arc::new(Account { id: 2, balance: Mutex::new(100) });

    let (a1, b1) = (Arc::clone(&a), Arc::clone(&b));
    let t1 = thread::spawn(move || transfer_unsafe(&a1, &b1, 10)); // locks a, then b

    let (a2, b2) = (Arc::clone(&a), Arc::clone(&b));
    let t2 = thread::spawn(move || transfer_unsafe(&b2, &a2, 20)); // locks b, then a

    t1.join().unwrap();
    t2.join().unwrap();
}
```

This does **not** deadlock every run — it deadlocks only when the timing lines up so
that `t1` holds `a`'s lock while waiting for `b`, at the same moment `t2` holds `b`'s
lock while waiting for `a`. That non-determinism is exactly what makes lock-order bugs
dangerous: they pass every test run in CI and then hang in production under real load.

**Fix: always acquire multiple locks in one fixed, global order**, independent of
logical direction — here, by account `id`:

```rust
use std::sync::MutexGuard;

/// Locks both accounts in a fixed id-based order so any two threads
/// transferring between the same pair always agree on which lock comes first.
fn lock_pair<'a>(a: &'a Account, b: &'a Account) -> (MutexGuard<'a, i64>, MutexGuard<'a, i64>) {
    if a.id < b.id {
        let a_guard = a.balance.lock().unwrap();
        let b_guard = b.balance.lock().unwrap();
        (a_guard, b_guard)
    } else {
        let b_guard = b.balance.lock().unwrap();
        let a_guard = a.balance.lock().unwrap();
        (a_guard, b_guard) // still returned as (a, b), just acquired b-first
    }
}

fn transfer_safe(a: &Account, b: &Account, amount_a_to_b: i64) {
    let (mut a_balance, mut b_balance) = lock_pair(a, b);
    *a_balance -= amount_a_to_b;
    *b_balance += amount_a_to_b;
}
```

With every caller routed through `lock_pair`, the lower `id` is always locked first,
regardless of which account is logically the source — the cycle that caused the
deadlock is now structurally impossible.

### 2. Self-deadlock (std's `Mutex` is not reentrant)

```rust
use std::sync::Mutex;

struct Counter {
    value: Mutex<i64>,
}

impl Counter {
    fn add(&self, n: i64) {
        let mut value = self.value.lock().unwrap();
        *value += n;
        self.log_current_unsafe(); // BUG: locks `self.value` again, below
    }

    // Called while `add` already holds the lock. std::sync::Mutex is NOT
    // reentrant, so this doesn't error or panic — it blocks forever.
    fn log_current_unsafe(&self) {
        let value = self.value.lock().unwrap();
        println!("current value: {value}");
    }
}
```

Unlike `java.util.concurrent` locks or Python's `RLock`, Rust's std `Mutex` has no
concept of "the thread that already holds this lock may re-enter." **Fix:** never call a
method that re-locks the same mutex while already holding its guard — pass the already-
unlocked data instead:

```rust
impl Counter {
    fn add(&self, n: i64) {
        let mut value = self.value.lock().unwrap();
        *value += n;
        log_current(&value); // pass the data, don't re-lock
    }
}

fn log_current(value: &i64) {
    println!("current value: {value}");
}
```

### 3. The `let _ = lock()` footgun

```rust
use std::sync::Mutex;

fn main() {
    let data = Mutex::new(0);

    // BUG: `_` is a non-binding wildcard pattern, so the temporary MutexGuard
    // has nothing holding it alive past the end of THIS statement — it drops
    // (unlocks) immediately, not at the end of the enclosing scope.
    let _ = data.lock().unwrap();
    // `data` is already unlocked here, even though it looks like it's held.

    // FIX: any real identifier — even an underscore-prefixed one — is a
    // normal binding and keeps the guard (and the lock) alive for the rest
    // of the scope.
    let _guard = data.lock().unwrap();
    // `data` is genuinely locked here, until `_guard` goes out of scope.
}
```

This is a real, shipped-to-production class of bug: code that *looks* like it holds a
lock across a following block, but the critical section is actually empty because the
guard was bound to `_` instead of a name.

### 4. `RwLock` upgrade deadlock

```rust
use std::sync::RwLock;

fn main() {
    let data = RwLock::new(vec![1, 2, 3]);

    // BUG: still holding a read guard on this thread when we ask for the
    // write lock on the SAME RwLock. std::sync::RwLock has no upgrade path,
    // so this blocks forever — waiting on a writer slot that our own read
    // guard is blocking. (Running this `main` hangs — that's the point.)
    let read_guard = data.read().unwrap();
    println!("len = {}", read_guard.len());
    let mut write_guard = data.write().unwrap(); // deadlocks here
    write_guard.push(4);
}
```

**Fix:** drop the read guard before requesting the write lock —

```rust
use std::sync::RwLock;

fn main() {
    let data = RwLock::new(vec![1, 2, 3]);

    let len = {
        let read_guard = data.read().unwrap();
        read_guard.len()
    }; // read_guard dropped here

    println!("len = {len}");
    let mut write_guard = data.write().unwrap(); // no read guard held, fine
    write_guard.push(4);
}
```

— or, if you genuinely need an atomic "check under read, maybe promote to write"
without a gap where another writer could sneak in, std's `RwLock` doesn't support that;
`parking_lot::RwLock::upgradable_read()` does (see below), returning a guard whose
`.upgrade()` atomically promotes to exclusive access.

## `parking_lot` as an alternative

[`parking_lot`](https://docs.rs/parking_lot/) (0.12.x as of this writing) is the
standard ecosystem alternative when you don't want poisoning semantics at all: its
`Mutex`/`RwLock` are smaller, generally faster, implement "eventual fairness" to bound
starvation, and — the key API difference — `lock()`/`read()`/`write()` return the guard
**directly**, not a `Result`, because a panic while holding the lock does not poison it;
the lock is simply released normally. It also adds `RwLock::upgradable_read()` with an
`.upgrade()`/`.try_upgrade()` on the returned `RwLockUpgradableReadGuard`, which is the
real fix for pattern 4 above when you need it. Swapping to it is usually a drop-in
`use` change plus removing your `.unwrap()`-on-`Result` calls — verify the exact current
API on docs.rs before migrating, since the no-`Result` return type means the compiler
won't catch every call site for you.
