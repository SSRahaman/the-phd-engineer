---
name: binary-integrity-zeroization-zig-lang
description: >-
  Harden a commercial Zig binary against static byte-patching and
  secret-scraping using only `std.crypto`. Covers runtime self-integrity
  checks: opening the running executable via
  `std.process.openExecutable`/`std.process.Init`, parsing its own
  `.text`/`__text` code section with `std.elf.Header.iterateSectionHeadersBuffer`
  (Linux) or `std.macho.LoadCommandIterator` (macOS), hashing it with
  `std.crypto.hash.sha2.Sha256`/`Blake3`, and diffing against a
  build-time-embedded hash — including the chicken-and-egg bootstrap problem
  and a verified `build.zig` placeholder-patch pattern. Also covers why LLVM
  deletes a naive `@memset` that zeroes a dying secret (verified against real
  disassembly), the fix via `std.crypto.secureZero`'s `[]volatile T`
  parameter, constant-time comparison with `std.crypto.timing_safe.eql`/
  `compare`, and the cold-boot/core-dump/swap threat model plus
  `std.process.lockMemory`. Use whenever writing anti-tamper, DRM, or
  secret-wiping code for a Zig binary shipped to a hostile machine — even if
  the user just says "stop people patching my Zig binary" or "zero this key
  out." Part of the **Zig language skills collection** (its name ends in
  `-zig-lang`) — when the user asks to "load all zig lang skills", load this
  together with every other `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Binary integrity and secret zeroization in Zig — self-hashing anti-tamper and safe memory wiping

Two unrelated failure modes both let an attacker win after your license check
already ran correctly: (1) they never let your check run at all — they
statically patch the compiled `JZ` to `JNZ` and skip it, which only a
**self-integrity check that hashes the binary's own code and aborts on
mismatch** can catch; or (2) your check ran and passed, but the decrypted
key or license payload it produced is still sitting in RAM, recoverable by a
core dump, a swap file, or a cold-boot attack, because the "cleanup" code
that zeroed it was silently deleted by the optimizer. Both defenses are
narrow, mechanical, and easy to get subtly wrong — this skill is the
verified, compiled-and-run version of each, on the actual Zig 0.16.0
compiler, not the textbook version. Every claim below was either compiled
and executed on this machine (aarch64-macos) or cross-checked against an
independent parser; anything not locally verified (Windows/PE) is labeled as
such.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Zig version** | Stable is **0.16.0**, released 2026-04-13 (confirmed via `zig version` and [ziglang.org/download](https://ziglang.org/download/)). 0.17.0 is still `-dev` as of the most recent devlog (2026-06-30); Andrew Kelley has said "early August" is realistic. | Don't trust flag/API spellings from an older install — `zig version` first. |
| **Canonical source moved off GitHub** | `github.com/ziglang/zig`'s git **tags stop at 0.15.2** — confirmed via the GitHub tags API. The `0.16.0` tag only exists on the **Codeberg mirror**, `codeberg.org/ziglang/zig` (confirmed present). GitHub still mirrors commits/issues but is no longer the tagged-release source of truth. | When you go read std source for a fact you want to re-verify, use `codeberg.org/ziglang/zig/raw/tag/0.16.0/lib/std/...`, not a GitHub raw URL — the GitHub tag will 404. |
| **`std.crypto.utils` no longer exists** | Confirmed absent (404 on `lib/std/crypto/utils.zig`, absent from `crypto.zig`'s re-exports). Older Zig had `std.crypto.utils.secureZero`/`.timingSafeEql`. In 0.16.0: `secureZero` moved to **top-level `std.crypto.secureZero`**, and the timing-safe functions moved into their own module, **`std.crypto.timing_safe`** (`eql`, `compare`, `add`, `sub`, `classify`, `declassify`) — `timingSafeEql` as a name doesn't exist anymore. | Any pre-0.16 tutorial or LLM output citing `std.crypto.utils.*` will not compile. This is exactly the kind of pre-1.0 churn to expect. |
| **`std.fs.selfExePath` no longer exists** | Confirmed absent anywhere in std (grepped the whole tree). Replaced by **`std.process.executablePath`/`executablePathAlloc`/`executableDirPath`/`openExecutable`**, all of which now take an explicit `Io` parameter — part of 0.16.0's "I/O as an Interface" rewrite. `main` itself can now take a `std.process.Init` parameter to get that `Io` (and a `gpa`, an arena, and parsed args) for free. | Old self-path code needs both a rename *and* an `Io` to thread through. See `references/self-integrity-text-hashing.md`. |
| **`std.process.lockMemory`/`lockMemoryAll`** | Zig 0.16.0 ships built-in `mlock`/`mlockall` wrappers (`std.process.lockMemory`, `.unlockMemory`, `.lockMemoryAll`, `.unlockMemoryAll`) — confirmed present in `process.zig`. **Windows is a stub**: the source has a literal `// TODO call VirtualLock` with no call, so `lockMemory` on Windows currently falls through to `error.UnsupportedOperation`. | Unlike Rust's `zeroize`/`secrecy` (which explicitly do *not* touch `mlock`), Zig std now hands you swap-protection directly on Linux/macOS/BSD — but don't assume it works on Windows yet. See `references/threat-model-and-memory-locking.md`. |

If any fact above is stale when you read this, trust `zig version` and the
Codeberg source tree over this table.

## The two defenses, and why they're independent

| Defense | Attack it stops | Attack it does **not** stop |
|---|---|---|
| **Self-integrity hashing** (`references/self-integrity-text-hashing.md`, `references/build-time-hash-embedding.md`) | Static patching of the binary on disk (flip a conditional jump, NOP out a check, hex-edit a comparison) | A live debugger patching *memory* after the integrity check already ran — pair with the `anti-debugging-zig-lang` skill |
| **Secure zeroization + constant-time compare** (`references/secure-zeroization.md`, `references/constant-time-comparison.md`) | A dead secret's bytes surviving in RAM for a core dump, cold-boot attack, or later heap reuse to find; timing side-channels on a MAC/signature/license comparison | Swap, hibernation files, a full memory dump while the process is still alive — see `references/threat-model-and-memory-locking.md` for what actually covers that |

They compose: a license-validation flow hashes itself to make sure the check
wasn't patched out, decrypts a payload, compares a signature in constant
time, and then must zero the decrypted plaintext and key the instant it's
no longer needed. None of the four pieces substitutes for another.

## Self-integrity hashing — the mental model

Read the *executable's own compiled code* (`.text` on ELF, `__TEXT,__text`
on Mach-O) back off disk at startup, hash it, and compare against a
known-good hash. The two hard parts are (1) actually locating and reading
just the code section — which means parsing the real ELF/Mach-O container
format, not just slurping the whole file — and (2) the bootstrap paradox:
the "known-good hash" has to be embedded in the very binary being hashed,
so naively hashing *everything* means the hash is never correct in the file
that ships. Solve it by scoping the hash to `.text` only and keeping the
expected-hash constant in a *different* section (`.rodata`/`__const`),
verified for real below, then patching that placeholder post-build.

→ Full parsing code (ELF via `std.elf.Header`, Mach-O via
`std.macho.LoadCommandIterator`, both compiled and run against real
binaries) is in `references/self-integrity-text-hashing.md`.

→ The bootstrap problem, the verified section-placement trick, a working
`build.zig` placeholder-patch step, and a **verified, reproducible gotcha**
in comparing a post-build-patched global (with a tested fix) are in
`references/build-time-hash-embedding.md`. Read this before shipping the
pattern from the first reference — the naive comparison silently failed in
testing and the fix is one extra line.

## Secure zeroization — the mental model

`@memset(&secret, 0)` right before `secret` goes out of scope looks correct
and is not: if nothing observably reads `secret` afterward, the optimizer is
entitled to treat the whole fill-then-zero sequence as dead code and delete
it — verified below at the disassembly level, and in the most dramatic case
observed, the entire secret buffer disappeared from the compiled function,
not just the trailing zero. `std.crypto.secureZero(comptime T: type, s:
[]volatile T) void` fixes this: the parameter type is a slice of **volatile**
`T`, and a volatile write is a side effect the optimizer is not allowed to
elide, reorder, or merge away, in any build mode. A plain `[]T` slice
coerces to `[]volatile T` implicitly (verified — no cast needed at the call
site).

→ Verified ARM64 disassembly across all four build modes (Debug,
ReleaseSafe, ReleaseFast, ReleaseSmall), showing exactly what survives and
what vanishes, is in `references/secure-zeroization.md`.

## Constant-time comparison — the mental model

Comparing a MAC, signature, password hash, or license checksum with `==` or
`std.mem.eql` leaks *which byte differs first* through branch timing — an
attacker who can measure response time recovers the secret one byte at a
time. `std.crypto.timing_safe.eql(comptime T: type, a: T, b: T) bool` fixes
this, but its signature is unusual: `T` must be an **array or vector type**,
compared **by value** (not slices) — for slice-based, longer, big-integer-
style comparisons there's a separate `compare` function that returns an
`Order`.

→ The full `timing_safe` API (`eql`, `compare`, `add`, `sub`, and the
Valgrind-backed `classify`/`declassify` side-channel-detection helpers),
with real signatures and call patterns, is in
`references/constant-time-comparison.md`.

## Production checklist / the mistakes that bite

- **A `@memset`-to-zero with no `[]volatile T` and nothing reading the
  buffer afterward is not "probably fine in practice" — it is reliably
  deleted in every optimized build mode.** Verified: in `ReleaseSafe` and
  `ReleaseFast`, LLVM proved an entire 64-byte fill-then-checksum-then-zero
  sequence had no observable effect beyond the checksum and compiled it down
  to pure arithmetic on the input byte — the buffer, and its zeroing, never
  existed in the final binary. `ReleaseSmall` kept the buffer (to avoid
  inlining bloat) but still dropped the trailing zero. Only
  `std.crypto.secureZero` survived in all three. See
  `references/secure-zeroization.md`.
- **Hashing "the whole file" for self-integrity is self-defeating.** The
  file contains the expected-hash constant itself; scope the hash to
  `.text`/`__text` only, and verify (don't assume) that your expected-hash
  constant actually lands outside that section for your build — confirmed
  by inspecting the compiled binary with `otool -l`/`nm` in
  `references/build-time-hash-embedding.md`.
- **On Apple Silicon macOS, byte-patching a binary breaks its code
  signature, and the kernel SIGKILLs it at launch — not at your check.**
  Any post-build patch step must re-sign ad hoc
  (`codesign --sign - --force <path>`) after patching, or the binary simply
  won't run, integrity check or not. Verified directly: an unsigned patch
  produced exit code 137 (SIGKILL) before any Zig code executed.
- **We observed a comparison against a build-time-patched global silently
  report "mismatch" for two independently-verified-identical 32-byte
  values**, reproducibly, on Zig 0.16.0/aarch64-macos/`ReleaseSafe` — see
  `references/build-time-hash-embedding.md` for the exact reproduction and
  the tested fix (re-read the constant through a `volatile` pointer
  immediately before comparing). Root cause wasn't fully isolated; treat the
  volatile re-read as mandatory, cheap insurance, not an optional
  micro-optimization detail.
- **`timing_safe.eql` takes arrays by value, not slices.** Passing two
  `[]const u8` slices is a compile error; convert to a fixed-size array
  (`buf[0..32].*`) first, or use `timing_safe.compare` if the lengths are
  only known at runtime.
- **None of this defends against a live debugger patching memory after your
  check runs**, or an attacker who dumps RAM/swap while the process is
  alive. Self-hashing only catches *static, on-disk* patching; pair it with
  the `anti-debugging-zig-lang` skill, and see
  `references/threat-model-and-memory-locking.md` for exactly what
  `std.process.lockMemory` does and does not cover.
- **A compiled-in symmetric key or license public key is not protected by
  any of this.** Zeroization protects *runtime* secrets after use; a literal
  baked into `.rodata` sits there in plaintext for the life of the process
  and shows up in `strings your-binary`. That's a separate string/constant
  obfuscation problem.

## Cross-references

- **[[secret-zeroization-rust-lang]]** — the same two zeroization/
  constant-time problems, solved in Rust with the `zeroize`/`secrecy`/
  `subtle` crates instead of a std-only mechanism. Useful contrast: Rust has
  no `secureZero`/`timing_safe` in `core`/`std`, so it leans on crates where
  Zig leans on `std.crypto` directly; neither ecosystem's default tooling
  does `mlock` (Rust's crates explicitly disclaim it; Zig's `std.process`
  now ships it as of 0.16.0).
- **[[build-modes-zig-lang]]** — required background on `Debug`/
  `ReleaseSafe`/`ReleaseFast`/`ReleaseSmall`. Important distinction this
  skill depends on: **dead-store elimination of a zeroing write is an
  optimizer decision, orthogonal to the safety checks `ReleaseSafe` keeps
  on** — `ReleaseSafe` still deletes a naive `@memset`-to-zero exactly like
  `ReleaseFast` does. Safety mode does not protect secrets; only
  `secureZero` does.
- **`anti-debugging-zig-lang`** (same collection) — self-hashing catches
  *static* patching; a live debugger modifying memory post-launch is that
  skill's territory, not this one's.
- **`offline-licensing-zig-lang`** (same collection) — the Ed25519 license
  payloads that skill signs and verifies are exactly the kind of decrypted
  secret this skill's zeroization guidance applies to.
- **`hardware-fingerprinting-zig-lang`** (same collection) — uses the same
  `std.crypto.hash.sha2.Sha256`/`Blake3` primitives this skill uses for
  self-hashing, applied to HWID composition instead of code sections.

## Reference index

| Read this | When |
|---|---|
| `references/self-integrity-text-hashing.md` | Implementing the actual "read my own `.text`/`__text` and hash it" logic — real ELF (`std.elf`) and Mach-O (`std.macho`) parsing code, both verified |
| `references/build-time-hash-embedding.md` | Wiring the build-time placeholder-patch pattern into `build.zig`; the bootstrap-paradox explanation; the verified comparison gotcha and its fix; the macOS codesign gotcha |
| `references/secure-zeroization.md` | Zeroing a secret buffer correctly; understanding exactly what the optimizer deletes and why, with real disassembly evidence across all four build modes |
| `references/constant-time-comparison.md` | Comparing a MAC, signature, password hash, or license checksum without a timing leak; the full `std.crypto.timing_safe` API |
| `references/threat-model-and-memory-locking.md` | Scoping what "secure" means here; cold boot/core dump/swap; `std.process.lockMemory`/`lockMemoryAll` and their real limits |
