# The threat model: cold boot, core dumps, swap, and what zeroize/secrecy don't cover

`zeroize` and `secrecy` solve two specific problems: making a deliberate
overwrite survive the optimizer, and making accidental exposure through
`Debug`/`Display`/logging harder to write by mistake. Neither touches the
operating system's memory management at all — both are explicit about this.
This reference is about the layer underneath: what an attacker with deeper
access can still get, and the (limited, OS-specific, `unsafe`) tools that
address it. Treat this as scoping, not a checklist to blindly implement —
most desktop/CLI apps handling a license key or API token do **not** need
the full OS-level treatment below; know it exists so you can make that call
deliberately instead of by accident.

## The attacks this layer is about

**Cold boot attacks.** DRAM doesn't lose its contents the instant power is
cut — data decays over seconds to minutes, faster at room temperature,
dramatically slower if the chip is cooled (liquid nitrogen or even canned
air can extend it well past a minute). An attacker with brief physical
access to a running or just-suspended machine can cut power, physically pull
the RAM, and read it in another machine, or reboot into a minimal OS off a
USB stick before RAM decays — recovering encryption keys, session tokens, or
anything else that was resident in memory, including bytes that were
`zeroize`d moments before the *specific* action that triggered the cut, if
the timing worked out. This is the original, academically-documented
motivation for full-disk-encryption key handling practices (the "Lest We
Remember" line of research); it applies to any long-lived secret held in
RAM, not just disk-encryption keys.

**Core dumps.** When a process crashes (`SIGSEGV`, `SIGABRT`, an unhandled
signal) or when a debugger explicitly requests one, the OS can write the
*entire* process address space to a file on disk — every secret that was
live in memory at that instant, in the clear, sitting in a file that
outlives the process and is often world-readable-by-default or swept up by
automated crash-reporting tools. A secret that `zeroize` faithfully wipes on
normal `Drop` is not protected from a core dump that captures memory *while
the secret is still live*, mid-computation.

**Swap / the page file.** If the OS decides a page is a good eviction
candidate, it can write it to disk (swap on Linux/macOS, the page file on
Windows) — completely independent of anything your process does. That
on-disk copy persists until overwritten, survives the process exiting, and
on some configurations survives a reboot. `zeroize` operates on the *virtual*
address as the process sees it; it has no way to know or control whether the
physical page it's overwriting is the same one the OS already wrote to a
swap device, or whether a stale copy is sitting in a hibernation image.

## What `zeroize`/`secrecy` explicitly say about this (verified from their own docs)

- `zeroize`: "There is still potential for microarchitectural attacks (à la
  Spectre/Meltdown)... clearing registers is a difficult problem... [we do
  not defend] against RAM scraping or attackers with swap access."
- `secrecy`: favors a `no_std`-friendly, `#![forbid(unsafe_code)]`
  implementation and explicitly does not implement `mlock(2)`-style
  protection — doing so would require `unsafe` FFI, which is outside the
  crate's stated design constraints.

Both are being honest, not lazy: `mlock`, core-dump suppression, and
swap-avoidance are OS-specific, privilege-sensitive, `unsafe`-necessary
operations that don't belong in a portable, `no_std`-capable hygiene crate.
If you need them, they're a deliberate, separate layer you opt into.

## The OS-level layer, if you need it

Everything in this section was verified either by compiling against the
crate directly on this machine (macOS/aarch64) or by checking the exact
function signature on `docs.rs` for `libc 0.2.186`. Linux-only APIs are
marked as such — they compile on Linux (`#[cfg(target_os = "linux")]`) but
were not locally execution-tested on this macOS dev machine, only
signature-verified.

### Locking pages against swap: `mlock`/`munlock`

Two options, same underlying syscall:

**Raw `libc` FFI** (verified: compiles and runs successfully on macOS,
`mlock`/`munlock` both returned `0` for a locked/unlocked heap page):

```rust
use std::ffi::c_void;

let mut buf = vec![0u8; 4096];
let ptr = buf.as_mut_ptr() as *mut c_void;
let ret = unsafe { libc::mlock(ptr, buf.len()) }; // 0 == success
// ... use buf ...
unsafe { libc::munlock(ptr, buf.len()) };
```

(`libc::mlock`/`libc::munlock` signatures verified against `docs.rs/libc/0.2.186`:
`unsafe extern "C" fn mlock(addr: *const c_void, len: size_t) -> c_int`.)

**`memsec` crate** (0.7.0, a pure-Rust reimplementation of `libsodium`'s
`utils.c`; verified by compiling and running on macOS):

```toml
[dependencies]
memsec = "0.7"
```

```rust
let mut buf = [0u8; 32];
unsafe {
    let locked: bool = memsec::mlock(buf.as_mut_ptr(), buf.len());
    // ... use buf ...
    memsec::memzero(buf.as_mut_ptr(), buf.len()); // its own volatile-safe zeroing
    let unlocked: bool = memsec::munlock(buf.as_mut_ptr(), buf.len());
}
```

(Verified: `memsec::mlock`/`memsec::munlock` return `bool`; `memsec::memzero`
returns `()` and reliably zeroed a test buffer.) `memsec` additionally
exposes `malloc`/`free`/`mprotect`/`memcmp` for a fuller "guarded heap
allocation" pattern modeled on libsodium's `sodium_malloc`, if you want
locked, guard-paged allocations rather than locking an ordinary `Vec`'s
backing memory after the fact.

**Real limits of `mlock`, either way:** it only prevents *future* swapping of
the pages you lock — if the page was already written to swap before you
called `mlock`, that copy is still on disk. Locked memory is typically
subject to a small per-process quota (`RLIMIT_MEMLOCK` on Linux, often a few
KB–MB by default for unprivileged processes) — locking anything beyond that
quota fails, and code should check the return value rather than assume
success. And `mlock` says nothing about core dumps: locked pages are
included in a core dump by default just like any other page, which is why
core-dump suppression is a separate control, not a side effect of locking.

### Excluding a region from core dumps: Linux `madvise(MADV_DONTDUMP)`

```rust
#[cfg(target_os = "linux")]
unsafe {
    libc::madvise(ptr, len, libc::MADV_DONTDUMP);
}
```

(Signatures verified against `docs.rs/libc/0.2.186`: `madvise(addr: *mut
c_void, len: size_t, advice: c_int) -> c_int`; `MADV_DONTDUMP: c_int = 16`,
Linux-only.) This is advisory and per-mapping — it tells the kernel "if you
ever write a core dump, skip this region," without affecting swap behavior
at all. Pair it with `mlock`, don't substitute it for `mlock`.

### Disabling core dumps for the whole process

Two Linux-specific mechanisms, verified from `libc 0.2.186`:

```rust
#[cfg(target_os = "linux")]
unsafe {
    libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
}
```

(`prctl(option: c_int, ...) -> c_int` is variadic; `PR_SET_DUMPABLE: c_int =
4`.) And the portable-enough POSIX hammer, `setrlimit(RLIMIT_CORE, 0)` —
verified by compiling and running on macOS:

```rust
let no_core = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
let ret = unsafe { libc::setrlimit(libc::RLIMIT_CORE, &no_core) }; // 0 == success
```

(`libc::setrlimit(resource: __rlimit_resource_t, rlim: *const rlimit) ->
c_int`; `libc::RLIMIT_CORE` and the `libc::rlimit` struct with `rlim_cur`/
`rlim_max` fields are all POSIX and available on both Linux and macOS,
confirmed by the successful compile+run above.) A `rlimit`-crate wrapper
(`rlimit 0.11.0`, providing a safe `setrlimit(resource, soft, hard)` function
and a `Resource` enum) exists if you'd rather avoid the raw FFI — **verify
the exact `Resource::CORE` variant name against that crate's current docs
before depending on it**; this skill confirmed the crate and its general
`setrlimit`/`Resource` shape but did not independently confirm that specific
variant's spelling.

### Anti-debugging is a different skill

Suppressing core dumps stops a *crash* from writing memory to disk. It does
**not** stop a live debugger from attaching and reading process memory
directly — that's a distinct problem (detecting/repelling `ptrace`/`lldb`
attachment) covered by the separate `anti-debugging-rust-lang` skill, not
this one. Don't conflate the two controls when threat-modeling.

## Defense-in-depth summary

| Layer | Tool | Protects against |
|---|---|---|
| Deliberate overwrite survives the optimizer | `zeroize` (`Zeroize`, `ZeroizeOnDrop`, `Zeroizing<T>`) | Bytes lingering in freed heap/stack after your code is done with them |
| Accidental exposure through ordinary code paths | `secrecy` (`SecretBox`, `ExposeSecret`) | Logging, `Debug`, serialization leaking a secret by accident |
| Timing side channels during comparison | `subtle` (`ConstantTimeEq`, `Choice`) | An attacker inferring a secret byte-by-byte from response timing |
| Swap / page file | `mlock`/`memsec` | The OS pager writing a live secret's page to disk |
| Core dumps | `MADV_DONTDUMP` / `PR_SET_DUMPABLE` / `RLIMIT_CORE=0` | A crash or debugger-triggered dump capturing memory to a file |
| Cold boot | Minimize secret lifetime; combine with the above | Physical RAM extraction shortly after power-off (mitigated, not eliminated, by shortening how long the secret is resident and locking/wiping promptly) |
| Compiled-in secrets (not a runtime-memory problem at all) | String/constant obfuscation (`obfstr`), binary hardening | `strings your-binary` revealing a hardcoded key/endpoint — see the `binary-hardening-antitamper-rust-lang` skill |
| The signing/issuing side of a license system | Ed25519 signatures | Forged or tampered license payloads — see the `offline-licensing-ed25519-rust-lang` skill; this skill covers what happens to the *decrypted* secret data after that verification succeeds |

None of these layers substitutes for another — `mlock` without `zeroize`
still leaves the secret in RAM until process exit (just not on disk);
`zeroize` without `mlock` can still lose a copy to swap while the secret was
live; both without `subtle` still leak a comparison's timing. Pick the
layers your actual threat model calls for — a locally-run CLI reading a
license key from a config file has a very different exposure than a
long-running server process handling many users' secrets — and be explicit
about which ones you're deliberately not implementing, rather than treating
"we called `.zeroize()`" as a blanket statement about memory safety it was
never designed to make.

## Next

- The end-to-end worked example tying `zeroize` + `secrecy` + `subtle`
  together → `references/worked-example-license-secret-handling.md`
