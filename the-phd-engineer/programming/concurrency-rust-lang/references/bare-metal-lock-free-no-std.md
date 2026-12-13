# Bare metal: MMIO, `no_std`, and lock-free shared memory

Contents: [What no_std still gives you](#what-no_std-still-gives-you) ·
[Volatile MMIO access](#volatile-mmio-access) ·
[The interrupt-shared-state pattern](#the-interrupt-shared-state-pattern) ·
[portable-atomic for targets without native atomics](#portable-atomic-for-targets-without-native-atomics) ·
[Lock-free SPSC queues](#lock-free-spsc-queues) ·
[RTIC and Embassy, briefly](#rtic-and-embassy-briefly) ·
[Pitfalls](#pitfalls)

## What `no_std` still gives you

`#![no_std]` links `core` (and optionally `alloc`) instead of `std` — no OS, so no
`std::thread`, no `Mutex`/`RwLock`/`mpsc` (all of which need OS thread/synchronization
primitives). What survives, because it's defined in `core` and re-exported by `std`
rather than the other way around:

- `core::sync::atomic` — the exact same `AtomicBool`/`AtomicU32`/etc. and `Ordering`
  covered in `references/atomics-and-memory-ordering.md`. `std::sync::atomic` is
  literally a re-export of this.
- `core::cell::{Cell, UnsafeCell}` — interior mutability without a thread scheduler
  underneath it. (`RefCell` is available too, but its runtime borrow check is rarely
  what you want in an interrupt handler — see Pitfalls.)

Everything else — mutual exclusion between "main code" and an interrupt handler,
lock-free queues, cross-core primitives — is built from those two building blocks plus
a small set of well-established crates.

## Volatile MMIO access

A memory-mapped hardware register isn't ordinary memory: reading it can have a side
effect (clearing a status flag), and its value can change between two reads with no
write from your code at all (a new ADC sample, an incoming UART byte). The optimizer
doesn't know any of that — an ordinary `*ptr` read/write can be reordered, coalesced
with an adjacent one, or elided entirely as "redundant" by LLVM, silently breaking
hardware interaction. The fix is `core::ptr::read_volatile`/`write_volatile`, which the
compiler is required to actually execute, in order, exactly as many times as your code
says:

```rust
#![no_std]

use core::ptr::{read_volatile, write_volatile};

/// A hand-rolled MMIO register wrapper, to show what `read_volatile`/
/// `write_volatile` actually do. In real firmware, prefer a vendor
/// peripheral-access crate (PAC) or a wrapper crate like `vcell` over
/// hand-rolled pointer arithmetic like this.
struct StatusRegister {
    addr: *mut u32,
}

impl StatusRegister {
    /// # Safety
    /// `addr` must be a valid, correctly aligned MMIO address for the whole
    /// lifetime of the returned value, and every access to it must go
    /// through this same discipline (no other code may read/write the same
    /// address without equivalent synchronization).
    const unsafe fn new(addr: *mut u32) -> Self {
        StatusRegister { addr }
    }

    fn read(&self) -> u32 {
        // SAFETY: `addr` is valid per the constructor's contract. A plain
        // `*self.addr` here would let the optimizer treat two reads with no
        // intervening write as redundant and drop the second one — wrong
        // for a register whose value changes out from under the CPU.
        unsafe { read_volatile(self.addr) }
    }

    fn write(&self, value: u32) {
        // SAFETY: same contract as `read`. `write_volatile` guarantees the
        // store actually happens and isn't merged with an adjacent write or
        // dropped as dead by the optimizer.
        unsafe { write_volatile(self.addr, value) }
    }
}
```

**Volatile is not the same guarantee as atomic.** `read_volatile`/`write_volatile` stop
the *compiler* from reordering/eliding the access; they say nothing about multiple
threads/cores racing on the same address, and they provide no memory-ordering guarantee
for surrounding accesses at all. For hardware registers touched only from one execution
context, volatile alone is correct. For state shared between "main code" and an
interrupt handler (which can preempt at any point), you additionally need the pattern
below.

## The interrupt-shared-state pattern

An interrupt handler and your main loop are, from a data-race perspective, exactly like
two threads — except the "other thread" can start running at almost any instruction
boundary. The universal, portable answer is the
[`critical-section`](https://docs.rs/critical-section/) crate: it defines a `with()`
function that runs a closure with interrupts (or the equivalent preemption source)
disabled, handing the closure a `CriticalSection` token, plus a `Mutex<T>` type whose
`borrow()` requires that token to access the data:

```rust
#![no_std]

use core::cell::Cell;
use critical_section::Mutex;

static COUNTER: Mutex<Cell<u32>> = Mutex::new(Cell::new(0));

// Called from ordinary ("thread mode") code.
fn bump_from_main() {
    critical_section::with(|cs| {
        let cell = COUNTER.borrow(cs);
        cell.set(cell.get() + 1);
    });
}

// Called from an interrupt handler. Vector-table wiring to actually route a
// hardware interrupt here is chip/HAL-specific and out of scope for this
// skill — see your target's HAL/PAC docs (or RTIC/Embassy, below).
fn bump_from_interrupt() {
    critical_section::with(|cs| {
        let cell = COUNTER.borrow(cs);
        cell.set(cell.get() + 1);
    });
}
```

`critical_section::Mutex<T>` looks like `std::sync::Mutex<T>` but is a different type
with different guarantees worth knowing explicitly: it never blocks (there's no OS
scheduler to block on — "locking" just means "disable preemption"), and it has no
poisoning (a panic inside `with()` on a target with no unwinding usually aborts anyway).
Its portability comes from being pluggable: a target-support crate (`cortex-m`, a RISC-V
HAL, an RTOS binding, or a multicore-aware HAL) supplies the actual
disable/restore-preemption implementation, so the same `critical_section::Mutex<T>`
code works unmodified across architectures. This has effectively superseded the older,
Cortex-M-specific `cortex_m::interrupt::Mutex` + `interrupt::free(...)` pattern you'll
still see in older embedded Rust code and the Embedded Rust Book's concurrency chapter
— same shape, narrower portability.

## `portable-atomic` for targets without native atomics

Some targets have no native atomics at all for a given width (RISC-V built without the
`A` extension, MSP430, AVR), or none with compare-and-swap. The
[`portable-atomic`](https://github.com/taiki-e/portable-atomic) crate provides the same
`AtomicU32`/`AtomicU64`/etc. API as `core::sync::atomic`, backed by a real hardware
instruction where one exists and falling back where it doesn't — via a `critical-section`
feature (CAS implemented as a tiny critical section) or an `unsafe-assume-single-core`
feature (disables interrupts directly; only sound if the target genuinely never runs
your code on more than one core):

```rust
#![no_std]

// On a target with no native 64-bit atomic (or no CAS at all), this is a
// drop-in replacement for `core::sync::atomic::AtomicU64` — same API,
// backed by a fallback where the hardware has none.
use portable_atomic::{AtomicU64, Ordering};

static EVENT_COUNT: AtomicU64 = AtomicU64::new(0);

fn on_event() {
    EVENT_COUNT.fetch_add(1, Ordering::Relaxed);
}
```

Native 128-bit atomics (for algorithms that want a wider CAS) are available on
`x86_64`/`AArch64`/`riscv64` since Rust 1.59, on `Arm64EC`/`s390x` since Rust 1.84, and
on `powerpc64` only on nightly as of this writing — `portable-atomic` fills in the
128-bit gap on everything else too.

## Lock-free SPSC queues

For the extremely common "interrupt handler produces events, main loop consumes them"
shape, a fixed-capacity, allocation-free, lock-free single-producer/single-consumer
queue is usually a better fit than a `critical_section::Mutex`-guarded `Cell` per event
— it lets the producer and consumer proceed without either blocking or disabling
interrupts on every single item:

| Crate | Shape | Best for |
|---|---|---|
| `heapless::spsc::Queue<T, N>` | Fixed `N`-slot ring buffer (`N - 1` usable elements), `no_std`, no `alloc` needed | The default choice for ISR-to-main-loop event queues |
| `bbqueue` | BipBuffer-based byte queue, designed for DMA-friendly contiguous writes | Streaming byte data (UART/USB) in and out of a DMA buffer |
| `rtrb` | Wait-free SPSC ring buffer, needs `alloc` but not `std` | Real-time audio/similar deadlines where even a critical section's worst-case latency is unacceptable |

```rust
#![no_std]

use heapless::spsc::Queue;

// `N` slots hold `N - 1` usable elements; heapless recommends a power of 2
// for `N` for the best-optimized index arithmetic.
static mut EVENT_QUEUE: Queue<u8, 8> = Queue::new();

// Edition 2024 makes forming a reference to a `static mut` a deny-by-default
// lint (`static_mut_refs`), because two references obtained this way could
// alias without synchronization — exactly what `split()` prevents from here
// on, by handing out a Producer and a Consumer that partition access.
#[allow(static_mut_refs)]
fn setup() {
    // SAFETY: called exactly once, before interrupts are enabled and before
    // any other code touches EVENT_QUEUE. From here on, only the returned
    // `producer`/`consumer` touch the queue — never `EVENT_QUEUE` directly.
    let (mut producer, mut consumer) = unsafe { EVENT_QUEUE.split() };

    let _ = producer.enqueue(1u8); // move `producer` into the ISR's state
    let _ = consumer.dequeue();    // move `consumer` into the main loop's state
}
```

## RTIC and Embassy, briefly

Both are real, current embedded Rust frameworks that build structured concurrency on
top of the primitives above, for teams that outgrow hand-rolled critical sections:
**RTIC** (Real-Time Interrupt-driven Concurrency) gives you priority-based, statically
analyzed task scheduling with data-race freedom checked at compile time; **Embassy**
gives you an async executor built for `no_std`, so `async`/`.await` becomes the
concurrency model instead of interrupt handlers and manual critical sections. Both are
substantial topics of their own and out of scope here — reach for one of them once
hand-written critical sections and queues stop scaling with your interrupt count.

## Pitfalls

- **Reaching for a spinlock on a genuinely single-core microcontroller.** A spinlock
  only makes sense when a *different core* might actually be holding it — on a
  single-core part, a critical section (disable interrupts) already gives you mutual
  exclusion more cheaply, since there's no other execution context to spin against.
- **Holding a critical section too long.** Every `critical_section::with(...)` call
  (and the older `interrupt::free(...)`) delays every interrupt for its duration —
  that's your interrupt latency budget. Keep the closure to the minimum needed to
  read/write the shared value; copy data out and do slow processing after leaving the
  critical section, not inside it.
- **Assuming a critical section is enough on a multi-core part.** On multi-core
  microcontrollers (RP2040, multi-core ESP32 variants, etc.), disabling interrupts only
  affects the *current* core — the other core can still be executing and touching the
  same memory. You need a target-support crate that gives `critical-section` a real
  cross-core implementation (a hardware spinlock, typically) rather than assuming the
  default single-core behavior is enough; this is precisely why `critical-section` is
  designed to be pluggable per target instead of hard-coding "disable interrupts."
- **Using `RefCell` instead of `Cell`/atomics inside a critical section for `Copy`
  data.** `RefCell`'s runtime borrow check can panic, and a panic inside an interrupt
  handler on a target with no unwind support is usually an abort — prefer `Cell<T>` (or
  an atomic) for anything `Copy`, and reserve `RefCell` for genuinely non-`Copy` shared
  state where you've reasoned about the panic path.
- **Forgetting `read_volatile`/`write_volatile` (or an equivalent safe wrapper like
  `vcell`) on MMIO access.** A plain dereference on an MMIO pointer compiles and often
  *works* in a debug build, then silently breaks (a "redundant" read gets optimized
  away) the moment you build in release mode — a classic "works until you turn on
  optimizations" bare-metal bug.
