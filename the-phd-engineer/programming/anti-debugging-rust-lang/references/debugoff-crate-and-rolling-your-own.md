# The `debugoff` crate, and rolling your own

Contents: [What it is](#what-it-is) · [Full public API](#full-public-api) ·
[How the loop mechanism works](#how-the-loop-mechanism-works) · [Cargo features and
licensing](#cargo-features-and-licensing) · [Real usage example](#real-usage-example) ·
[The staleness problem](#the-staleness-problem) · [Rolling your own](#rolling-your-own) ·
[Pitfalls](#pitfalls)

## What it is

[`debugoff`](https://docs.rs/debugoff) (crates.io, GitHub `0xor0ne/debugoff`) is a
small, Linux-only anti-debugging and anti-analysis crate built entirely around the
`PTRACE_TRACEME` self-trace trick from
`references/linux-ptrace-traceme-and-proc-status.md`, packaged as a one-line call with
two production-hardening features layered on top: direct syscall invocation (defeats
`LD_PRELOAD` hooking of libc's `ptrace` symbol) and randomized, unrolled, multi-call
loops (defeats simple "patch the one `ptrace` call site" static patching).

Current published version: **0.2.2**, latest release **2022-12-26**.

## Full public API

The crate exports exactly two public functions, both `-> ()` and both **terminate the
process** if they detect tracing rather than returning a `bool` for you to branch on:

- **`debugoff::ptraceme_or_die()`** — calls `ptrace(PTRACE_TRACEME, ...)` once and
  exits if it's denied. The simple case.
- **`debugoff::multi_ptraceme_or_die()`** — the hardened version described below.

## How the loop mechanism works

Rather than one `ptrace` call, `multi_ptraceme_or_die()` issues the syscall repeatedly
inside nested, unrolled loops whose iteration counts are randomized *per compilation*
(not per run — this changes the shape of the generated binary each time you build it,
which is a static-analysis countermeasure, not a runtime one). Each call must return
the value ptrace is documented to return in that position of the sequence (`0` for the
first, `-1` thereafter, since you're already traced by yourself after the first
succeeds), and the calls' results feed into an accumulated "offset" value that must
match an expected total by the end of the chain. Deviating anywhere in that chain — a
debugger interfering with one call, or an attacker patching a single instance out —
throws off the accumulated value and triggers termination. Combined with per-compilation
randomization, there's no single fixed byte offset an attacker's script can reliably
patch across builds.

The syscalls themselves are issued directly (bypassing libc's `ptrace` symbol), for the
same `LD_PRELOAD`-resistance reason described in the Linux reference.

## Cargo features and licensing

```toml
[dependencies]
# Default: MIT-licensed, no syscall obfuscation.
debugoff = "0.2"

# With code obfuscation via the `goldberg` crate — relicenses to GPL-3.0.
debugoff = { version = "0.2", features = ["obfuscate"] }

# Adds experimental syscall obfuscation, x86_64-only, still GPL-3.0 via
# `obfuscate`.
debugoff = { version = "0.2", features = ["obfuscate", "syscallobf"] }
```

This is a real, easy-to-miss licensing trap: the default feature set is **MIT**, but
enabling `obfuscate` pulls in the `goldberg` obfuscation crate and the whole dependency
**relicenses to GPL-3.0** for that build. For a proprietary one-time-purchase
commercial binary, GPL-3.0 is very likely incompatible with what you're trying to ship
— check with counsel before enabling `obfuscate`/`syscallobf` in anything you intend to
distribute as closed-source. `syscallobf` is additionally explicitly experimental and
`x86_64`-only.

## Real usage example

From the crate's own README — note the `#[cfg(not(debug_assertions))]` gate, which is
exactly the "don't trip your own `cargo run`" pattern called out in the top-level
`SKILL.md` checklist:

```rust
#[cfg(target_os = "linux")]
#[cfg(not(debug_assertions))]
use debugoff;
use std::time::SystemTime;

fn main() {
    #[cfg(target_os = "linux")]
    #[cfg(not(debug_assertions))]
    debugoff::multi_ptraceme_or_die();

    println!(
        "Time: {}",
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    );

    #[cfg(target_os = "linux")]
    #[cfg(not(debug_assertions))]
    debugoff::multi_ptraceme_or_die();

    println!("Example complete!");
}
```

Calling it more than once in the same program (as shown) is intentional and matches
the periodic-recheck advice elsewhere in this skill — a single call at startup only
proves "not debugged at that instant."

## The staleness problem

`debugoff` last published **2022-12-26** — nearly four years before this write-up.
That doesn't mean it's broken: `ptrace`'s ABI and semantics haven't changed, so the
crate almost certainly still functions exactly as documented. But it does mean:

- **Single maintainer, no recent audit signal.** ~43.5k cumulative downloads is a
  real usage signal, but not the same as active maintenance or recent third-party
  review.
- **You'd be trusting an unmaintained dependency with tamper-detection** in a
  commercial binary — precisely the kind of code where a supply-chain compromise (a
  malicious update, or a typosquat if the name ever lapses) would be worst to have
  silently trusted.
- **It's Linux-only** — you need your own implementation for macOS and Windows
  regardless (see the other per-OS references), so depending on `debugoff` only saves
  you the Linux third of the work.

Given all three, treat `debugoff` as a **reference implementation to read, not
necessarily a dependency to ship** — the crate's source is small (a few hundred lines)
and worth reading end to end before you decide either way.

## Rolling your own

A from-scratch equivalent, combining the primitives from
`references/linux-ptrace-traceme-and-proc-status.md` into the same "call repeatedly,
not just once" shape `debugoff` uses, but vendored so you control the code:

```rust
use nix::errno::Errno;
use nix::sys::ptrace;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

#[cfg(target_os = "linux")]
pub fn spawn_linux_debug_watch() -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    let flag_clone = Arc::clone(&flag);

    thread::spawn(move || loop {
        // Re-arm-style re-check: a fresh traceme() call after the first one
        // succeeded will now correctly report EPERM (you're tracing
        // yourself), so a *change* to a non-EPERM result would itself be
        // suspicious — but the simple, robust signal is still TracerPid.
        let denied = matches!(ptrace::traceme(), Err(Errno::EPERM));
        let tracer_pid = std::fs::read_to_string("/proc/self/status")
            .ok()
            .and_then(|s| {
                s.lines()
                    .find_map(|l| l.strip_prefix("TracerPid:"))
                    .and_then(|v| v.trim().parse::<i32>().ok())
            })
            .unwrap_or(-1);

        if tracer_pid > 0 {
            flag_clone.store(true, Ordering::Relaxed);
        }
        let _ = denied; // logged/telemetered, not alarmed on alone — see the
                         // seccomp/EPERM ambiguity note in the Linux reference

        let jitter_ms = 300 + (std::process::id() % 500) as u64;
        thread::sleep(Duration::from_millis(jitter_ms));
    });

    flag
}
```

This intentionally does **not** call `std::process::exit()` from inside the watcher —
per the top-level checklist, feed the resulting flag into
`references/key-folding-decryption-pattern.md` instead of branching on it directly.

## Pitfalls

- **Don't `cargo add debugoff` into a build without reading it first.** It's small
  enough to read in full in a few minutes — do that before trusting it with
  tamper-detection in something you sell.
- **The `obfuscate` feature's GPL-3.0 relicensing is not a hypothetical concern** for
  proprietary software — verify your license compliance stance explicitly, in writing,
  before enabling it.
- **Pin an exact version** (`debugoff = "=0.2.2"`) rather than a loose range for any
  unmaintained dependency like this — there's no maintainer actively shipping fixes for
  you to float forward onto.
- **If you vendor the pattern instead**, keep the periodic/jittered recheck from
  `references/linux-ptrace-traceme-and-proc-status.md` — a single startup call, whether
  from `debugoff` or hand-rolled, is the weakest form of this check.
