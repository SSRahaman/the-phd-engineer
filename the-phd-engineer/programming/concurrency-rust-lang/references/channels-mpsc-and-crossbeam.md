# Message passing: `std::sync::mpsc` and `crossbeam-channel`

Contents: [std::sync::mpsc basics](#stdsyncmpsc-basics) ·
[Fan-in: multiple producers](#fan-in-multiple-producers) ·
[Rendezvous with sync_channel(0)](#rendezvous-with-sync_channel0) ·
[Multiple consumers need a Mutex](#multiple-consumers-need-a-mutex) ·
[crossbeam-channel: true MPMC and select!](#crossbeam-channel-true-mpmc-and-select) ·
[CachePadded for hot atomics](#cachepadded-for-hot-atomics) ·
[Choosing between them](#choosing-between-them) ·
[Pitfalls](#pitfalls)

## `std::sync::mpsc` basics

Two constructors, both returning a `(Sender, Receiver)` pair:

- **`channel::<T>()`** — unbounded, asynchronous: `send()` never blocks (it just pushes
  onto an internal queue), so an unbounded producer can grow memory without limit if the
  consumer falls behind.
- **`sync_channel::<T>(bound)`** — bounded: `send()` blocks once `bound` messages are
  queued and unreceived. `bound == 0` creates a **rendezvous** channel — `send()` blocks
  until a `recv()` is *already waiting*, a true synchronous handoff with no buffering at
  all.

`Sender<T>` and `SyncSender<T>` are `Clone` — that's the "multi-producer" in mpsc, each
clone is an independent handle to the same underlying queue. `Receiver<T>` is **not**
`Clone` — only one consumer.

The `Send`/`Sync` shape is worth knowing precisely, because it explains every pattern
below: `Sender<T>` and `Receiver<T>` are `Send` but **not** `Sync`; `SyncSender<T>` is
both `Send` and `Sync`. Multi-producer works by *cloning* a handle per thread, not by
sharing one handle — which is also why a bare `Receiver<T>` can't just be wrapped in
`Arc<Receiver<T>>` and read from several threads (see
[Multiple consumers need a Mutex](#multiple-consumers-need-a-mutex)).

As of **Rust 1.67.0** (Jan 2023), `std::sync::mpsc`'s internals were rewritten as a thin
wrapper around a vendored, crossbeam-channel-derived algorithm (the private
`sync::mpmc` module) — the public API didn't change, but older blog posts describing
mpsc as slow or bug-prone predate this rewrite.

## Fan-in: multiple producers

```rust
use std::sync::mpsc;
use std::thread;

fn main() {
    let (tx, rx) = mpsc::channel::<u32>();

    let mut producers = Vec::new();
    for id in 0u32..4 {
        let tx = tx.clone(); // each thread gets its own handle to the same queue
        producers.push(thread::spawn(move || {
            for i in 0u32..5 {
                tx.send(id * 100 + i).unwrap();
            }
            // this thread's `tx` clone drops here, when the closure returns
        }));
    }
    drop(tx); // drop our own original sender too — see Pitfalls

    // `rx.iter()` blocks between messages and stops once every Sender clone
    // (all four workers' plus main's own, just dropped above) has gone away.
    let mut received: Vec<u32> = rx.iter().collect();
    received.sort();
    println!("{received:?}"); // [0, 1, 2, 3, 4, 100, 101, ... 303, 304]

    for p in producers {
        p.join().unwrap();
    }
}
```

## Rendezvous with `sync_channel(0)`

```rust
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

fn main() {
    let (tx, rx) = mpsc::sync_channel::<&'static str>(0);

    thread::spawn(move || {
        println!("producer: sending");
        tx.send("ping").unwrap(); // blocks until a receiver is ready for it
        println!("producer: handoff complete");
    });

    thread::sleep(Duration::from_millis(50)); // let the producer block on send() first
    println!("consumer: receiving");
    let msg = rx.recv().unwrap();
    println!("consumer: got {msg}");
}
```

A bound-0 channel is a useful synchronization primitive on its own: it guarantees the
sender knows the exact moment the receiver took the value, unlike an unbounded or
buffered channel where `send()` returning tells you nothing about consumption.

## Multiple consumers need a Mutex

`mpsc` is *single*-consumer by design — there's no `Clone` for `Receiver<T>`, and (as
noted above) `Receiver<T>` isn't `Sync` either, so several threads can't even share a
`&Receiver<T>`. The standard workaround, used in the Rust Book's own multithreaded
web-server project, is `Arc<Mutex<Receiver<T>>>`:

```rust
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

fn main() {
    let (tx, rx) = mpsc::channel::<u32>();
    let rx = Arc::new(Mutex::new(rx));

    let mut workers = Vec::new();
    for worker_id in 0..3 {
        let rx = Arc::clone(&rx);
        workers.push(thread::spawn(move || loop {
            // Lock only long enough to pull one job — the block expression
            // ends (and drops the guard) right after `recv()` returns, so
            // the actual work below happens without holding the lock.
            let job = { rx.lock().unwrap().recv() };
            match job {
                Ok(n) => println!("worker {worker_id} got {n}"),
                Err(_) => break, // sender side disconnected, no more jobs
            }
        }));
    }

    for n in 0..10 {
        tx.send(n).unwrap();
    }
    drop(tx);

    for w in workers {
        w.join().unwrap();
    }
}
```

This works, but every worker still serializes on the single mutex around `recv()` — for
genuine multi-consumer parallelism without that shared lock, reach for
`crossbeam-channel` instead, which supports real MPMC natively.

## crossbeam-channel: true MPMC and `select!`

`crossbeam-channel` (0.5.x) is the ecosystem-standard channel when you need any of:
`Sender`/`Receiver` that are both genuinely `Clone` *and* safely shareable (real
multi-producer, multi-consumer, no wrapper `Mutex` needed), multiplexing several
channels/timers with `select!`, or a `try_send`/`try_recv` surface with slightly
different ergonomics than std's.

```rust
use crossbeam_channel::{bounded, select, tick};
use std::thread;
use std::time::Duration;

fn main() {
    let (data_tx, data_rx) = bounded::<u32>(16);
    let (shutdown_tx, shutdown_rx) = bounded::<()>(0);
    let heartbeat = tick(Duration::from_millis(500)); // Receiver<Instant>, fires periodically

    thread::spawn(move || {
        for n in 0..5 {
            data_tx.send(n).unwrap();
        }
        thread::sleep(Duration::from_secs(2));
        shutdown_tx.send(()).unwrap();
    });

    loop {
        select! {
            recv(data_rx) -> msg => match msg {
                Ok(n) => println!("data: {n}"),
                Err(_) => println!("data channel closed"),
            },
            recv(shutdown_rx) -> _ => {
                println!("shutdown received, exiting");
                break;
            },
            recv(heartbeat) -> _ => {
                println!("heartbeat");
            },
        }
    }
}
```

`select!` picks whichever operation is ready; if several are ready simultaneously it
chooses among them at random (unbiased selection — use `select_biased!` if you need
deterministic priority instead). A `default` or `default(Duration)` arm makes the whole
`select!` non-blocking or timeout-bounded instead of waiting forever.

`crossbeam-utils` (bundled with the `crossbeam` umbrella crate, or usable standalone)
also provides `Backoff` for spin-then-yield-then-park retry loops around lock-free
structures, and — historically — `crossbeam_utils::thread::scope` for borrowing stack
data across threads. Since **`std::thread::scope` stabilized in Rust 1.63.0**, the
std version covers the common case; reach for crossbeam's version only if you
specifically need its slightly different API surface. See
`references/scoped-threads-and-rayon.md`.

## `CachePadded` for hot atomics

A channel or lock-free queue commonly tracks a head and tail index as separate atomics.
If both land in the same CPU cache line, every update from one thread invalidates the
other thread's cached copy — **false sharing** — even though the two threads never touch
the same logical field. `crossbeam_utils::CachePadded<T>` pads a value out to a cache
line boundary to prevent this:

```rust
use crossbeam_utils::CachePadded;
use std::sync::atomic::AtomicUsize;

struct RingBuffer<T> {
    head: CachePadded<AtomicUsize>, // written by the consumer
    tail: CachePadded<AtomicUsize>, // written by the producer
    buffer: Box<[std::mem::MaybeUninit<T>]>,
}
```

This matters specifically for hot, contended atomics accessed by different threads
(head/tail counters, per-thread stats) — see `references/atomics-and-memory-ordering.md`
for the atomics themselves.

## Choosing between them

| Need | Reach for |
|---|---|
| Simple fan-in, one consumer, no extra dependency | `std::sync::mpsc::channel` |
| Backpressure / bounded queue | `std::sync::mpsc::sync_channel(n)` |
| Real MPMC (many senders *and* many receivers, no wrapper Mutex) | `crossbeam_channel::bounded`/`unbounded` |
| Waiting on several channels/timers at once | `crossbeam_channel::select!` |
| A one-shot synchronous handoff | `sync_channel(0)` (rendezvous) or a oneshot-style crate |

## Pitfalls

- **Forgetting to drop every `Sender`/`SyncSender` clone.** `rx.iter()`/`recv()` only
  sees "disconnected" once *every* clone (including one you might have kept around "just
  in case," like the original `tx` in the fan-in example) has been dropped. A stray
  un-dropped sender is a classic "why does my program hang at the end" bug — nothing
  will ever send again, but the receiver has no way to know that.
- **Using an unbounded channel on a pipeline where the consumer can fall behind.**
  `channel()`/`crossbeam_channel::unbounded()` apply no backpressure at all; a slow
  consumer in front of a fast producer becomes unbounded memory growth, not a slowdown.
  Default to a bounded channel and size it deliberately.
- **Trying to share a `Receiver<T>` (or a plain `Sender<T>`) via `Arc` alone.** Neither
  is `Sync`, so `Arc<Receiver<T>>` (with no `Mutex`) won't even compile for the "call
  `.recv()` from several threads" use case — you need the `Mutex` wrapper (std) or a
  channel type designed for it (`crossbeam-channel`).
