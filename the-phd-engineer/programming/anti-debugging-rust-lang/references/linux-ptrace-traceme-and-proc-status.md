# Linux: self-`ptrace` and `/proc/self/status`

Contents: [The single-tracer invariant](#the-single-tracer-invariant) ·
[`PTRACE_TRACEME` via `nix`](#ptrace_traceme-via-nix) ·
[`PTRACE_TRACEME` via a raw syscall](#ptrace_traceme-via-a-raw-syscall-no-libc-symbol-to-hook) ·
[Reading `TracerPid`](#reading-tracerpid-from-procselfstatus) ·
[Periodic polling](#periodic-polling-a-single-startup-check-isnt-enough) ·
[The seccomp/EPERM ambiguity](#the-seccompepierm-ambiguity) ·
[A stronger pattern: watchdog child](#a-stronger-pattern-a-watchdog-child) ·
[Pitfalls](#pitfalls)

## The single-tracer invariant

Linux's `ptrace(2)` enforces a hard rule: **a process can have at most one tracer at a
time.** `PTRACE_TRACEME` asks the kernel "let my parent trace me." If nothing is tracing
you yet, this succeeds (`0`). If a debugger already attached to you before this call ran
— `gdb -p <pid>`, or `gdb ./binary` launching you under its control — the kernel refuses
with `EPERM`, because the tracer slot is already taken. That's the entire trick: call it
yourself, first, and a genuine debugger's presence turns your own harmless self-trace
request into a hard failure you can observe. This is documented behavior, not a quirk —
the Linux `ptrace(2)` man page's `EPERM` section explicitly calls out "the process may
already be being traced" as a cause.

This is also exactly what MITRE ATT&CK catalogs under **T1622 Debugger Evasion** and
what the `debugoff` crate automates (see
`references/debugoff-crate-and-rolling-your-own.md`) — the primitive here is the same
one, written by hand so you understand (and can extend) what it's doing.

## `PTRACE_TRACEME` via `nix`

```toml
[dependencies]
nix = { version = "0.31", features = ["ptrace"] }
```

```rust
use nix::errno::Errno;
use nix::sys::ptrace;

/// `true` if the self-trace was denied (strong signal of a debugger — but
/// see "The seccomp/EPERM ambiguity" below before treating this alone as
/// proof), `false` if it succeeded cleanly.
#[cfg(target_os = "linux")]
fn traceme_denied() -> bool {
    match ptrace::traceme() {
        Ok(()) => false,
        Err(Errno::EPERM) => true,
        Err(_) => false, // an unexpected errno isn't evidence either way
    }
}
```

`nix::sys::ptrace::traceme()` is a thin, safe wrapper — like the rest of `nix`, it calls
through to libc's `ptrace` symbol under the hood. That matters for the next section.

## `PTRACE_TRACEME` via a raw syscall (no libc symbol to hook)

A classic bypass for a naive anti-debug check is `LD_PRELOAD`ing a shared object that
exports its own `ptrace()` symbol, which the dynamic linker resolves *before* libc's —
every call your binary makes to `ptrace()` (via `nix` or plain `libc::ptrace`) silently
goes through the attacker's stub instead, which just returns success. `debugoff`'s
README describes exactly this as its reason for issuing the syscall directly rather
than calling through libc. You can do the same with nothing but `libc`'s raw `syscall()`
entry point:

```rust
/// Issues `ptrace(PTRACE_TRACEME, 0, 0, 0)` as a direct syscall, bypassing
/// libc's `ptrace` symbol entirely — an LD_PRELOAD shim that overrides
/// `ptrace()` has nothing to intercept, because this never calls it.
#[cfg(target_os = "linux")]
fn traceme_raw_syscall_denied() -> bool {
    let ret = unsafe { libc::syscall(libc::SYS_ptrace, libc::PTRACE_TRACEME, 0, 0, 0) };
    ret != 0
}
```

`libc::syscall` is the variadic raw syscall entry point (`pub unsafe extern "C" fn
syscall(num: c_long, ...) -> c_long`); `libc::SYS_ptrace` and `libc::PTRACE_TRACEME`
(`0`) are both plain constants the `libc` crate already exports on Linux — no
hand-rolled numbers required. This is strictly more resistant than the `nix` version,
at the cost of losing `nix`'s safe error type (you're back to a raw `c_long` return and
`errno` inspection via `*libc::__errno_location()` if you need the specific code).

## Reading `TracerPid` from `/proc/self/status`

No crate needed — this is one of the few checks here that's just `std`:

```rust
use std::fs;

/// The numeric TracerPid from /proc/self/status. `0` means untraced; `-1`
/// means the read itself failed (treat as inconclusive, not "safe").
#[cfg(target_os = "linux")]
fn tracer_pid() -> i32 {
    let status = match fs::read_to_string("/proc/self/status") {
        Ok(s) => s,
        Err(_) => return -1,
    };
    status
        .lines()
        .find_map(|line| line.strip_prefix("TracerPid:"))
        .and_then(|rest| rest.trim().parse::<i32>().ok())
        .unwrap_or(-1)
}

#[cfg(target_os = "linux")]
fn is_traced_via_proc_status() -> bool {
    tracer_pid() > 0
}
```

`/proc/self/status` is a text pseudo-file the kernel regenerates on every read, so this
has no caching problem — it always reflects the current tracer state, unlike
`PTRACE_TRACEME`, which only tells you about the instant it ran.

## Periodic polling: a single startup check isn't enough

A check that runs once in `main()` only catches a debugger that was already attached
*before* that line executed. Nothing stops an attacker from launching your binary
normally and attaching a few hundred milliseconds later, once your one-shot check has
already passed. `/proc/self/status` is cheap enough (a few hundred bytes, no
allocation-heavy parsing) to poll on a background thread instead:

```rust
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

#[cfg(target_os = "linux")]
fn spawn_tracer_watch(flag: Arc<AtomicBool>) {
    thread::spawn(move || loop {
        if is_traced_via_proc_status() {
            flag.store(true, Ordering::Relaxed);
        }
        // Jitter the interval. A fixed period (e.g. exactly every 500ms) is
        // trivial for an attacker's script to schedule around — attach right
        // after a check runs, detach right before the next one fires.
        let jitter_ms = 350 + (std::process::id() % 400) as u64;
        thread::sleep(Duration::from_millis(jitter_ms));
    });
}
```

Feed `flag` into `debug_taint()` in `references/key-folding-decryption-pattern.md`
rather than reading it directly at the point you need a key — that's what makes the
jitter and the background thread actually pay off instead of just moving the single
patchable branch to a different line number.

## The seccomp/EPERM ambiguity

`ptrace(PTRACE_TRACEME, ...)` returns `EPERM` for two *completely different* reasons,
and the syscall's return value alone can't tell you which:

1. A real debugger is already attached (the case you want to detect).
2. A seccomp filter (Docker's default profile, most container runtimes) or a Yama LSM
   policy denies the `ptrace` syscall outright, regardless of whether anyone is tracing
   you. Docker's default seccomp profile blocks `ptrace` entirely unless the container
   has `CAP_SYS_PTRACE` — and the syscall being blocked is a fixed property of the
   sandbox, not evidence of a debugger.

The fix is the same tool you already have for periodic polling: cross-check
`TracerPid`. A real tracer shows up there; a seccomp/Yama denial doesn't.

```rust
/// Resolves the ambiguity: only report "debugged" when TracerPid actually
/// confirms a tracer. A bare ptrace() EPERM with TracerPid == 0 is logged as
/// inconclusive (almost certainly a sandbox policy) rather than alarmed on.
#[cfg(target_os = "linux")]
fn is_actually_debugged() -> bool {
    if tracer_pid() > 0 {
        return true;
    }
    if traceme_denied() {
        // EPERM with no TracerPid: seccomp or Yama, not a live debugger.
        // Worth logging for support/telemetry, not worth failing closed on.
    }
    false
}
```

## A stronger pattern: a watchdog child

Commercial protectors sometimes go further than self-`TRACEME`: `fork()` a child, and
have the **child** issue `PTRACE_ATTACH` (or the modern `PTRACE_SEIZE`) on the
**parent**, rather than the parent probing its own tracer slot. This claims the
parent's single tracer slot for a process you trust, instead of merely testing whether
it's free — any external debugger attempting to attach afterward gets `EPERM`
immediately, and the child can watch the parent's own `TracerPid` to confirm it's still
itself. `nix::unistd::fork` plus `nix::sys::ptrace::attach`/`cont` gets you there, but
`fork()` in an already-multi-threaded process is its own hazard (only
async-signal-safe calls are sound between `fork()` and `exec`/`_exit` in the child) —
see the `concurrency-rust-lang` skill before reaching for this. Treat it as the
higher-robustness, higher-complexity option once a background-thread poll isn't enough.

## Pitfalls

- **`PTRACE_TRACEME` changes your tracer relationship going forward**, not just at the
  instant it runs — you're now "traced by your real parent" for the process's
  lifetime. Test under your actual deployment supervisor (systemd unit, container
  init, etc.); unusual `SIGCHLD`/wait-status handling from a supervisor that wasn't
  expecting to trace you is a real, if uncommon, failure mode.
- **A single check at the top of `main()` only proves "not debugged yet."** Combine
  with the periodic poll above for any check whose value should hold for the process's
  whole lifetime, not just its first instruction.
- **`/proc` might not be mounted or might be restricted** (some hardened containers,
  some sandboxes). Treat a failed read as inconclusive — return a value that doesn't
  fail-closed into refusing to run — not as either a pass or a fail.
- **Yama's `ptrace_scope` (`/proc/sys/kernel/yama/ptrace_scope`) restricts *external*
  attach, not your own self-trace.** It's why `gdb -p <arbitrary pid>` often needs root
  on a modern distro; it doesn't change anything about the checks in this file, but it's
  useful context for why an attacker with root or `CAP_SYS_PTRACE` can always route
  around this category of check entirely.
