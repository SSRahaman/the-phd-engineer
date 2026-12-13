---
name: secret-zeroization-rust-lang
description: >-
  Give Rust code proper secret hygiene for passwords, API keys, license data,
  and session tokens: why naive zeroing (`buf = [0u8; N]`) gets deleted by
  LLVM dead-store elimination, `zeroize`'s `Zeroize`/`ZeroizeOnDrop` derives
  and `Zeroizing<T>` (`core::ptr::write_volatile` plus an optimization-barrier
  fence), `secrecy`'s `SecretBox`/`SecretString`/`ExposeSecret` (covers the
  0.8→0.10 `Secret<T>`→`SecretBox<T>` redesign, redacted `Debug`, no
  `Display`), constant-time comparison via `subtle`'s `ConstantTimeEq`/
  `Choice` to kill timing leaks on MACs and license signatures, and the
  cold-boot-attack/core-dump/swap threat model with its real limits (`mlock`,
  prior allocator copies). Use this whenever Rust code stores, compares,
  drops, logs, or serializes a secret, when reviewing a diff for accidental
  secret leakage, or when the user asks to "zero this out," "keep this out of
  logs," or "compare in constant time" — even without naming a crate. Part of
  the **Rust language skills collection** (its name ends in `-rust-lang`) —
  when the user asks to "load all rust lang skills", load this together with
  every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Secret zeroization in Rust — memory wiping, redacted secret types, and constant-time comparison

A `String` or `[u8; 32]` holding a decrypted license key or session token is,
to the Rust compiler, just bytes — nothing about the type says "this must be
destroyed, not merely dropped." The default `Drop` for integers, arrays, and
most primitives does nothing, and the allocator doesn't zero freed blocks
either, so the secret sits in RAM — on the heap, in a stack frame, in a
swapped page, in a core dump — until something else happens to overwrite it.
Writing zeros "by hand" doesn't fix this: if nothing observably reads the
buffer afterward, LLVM is entitled to treat the write as dead code and delete
it, so `buf.iter_mut().for_each(|b| *b = 0)` right before `buf` goes out of
scope can vanish entirely in `--release`. Everything below follows from two
separate, composable questions: (1) how do you force a write the optimizer
*cannot* delete (`zeroize`), and (2) how do you stop humans and logging code
from ever reading the secret in the clear in the first place (`secrecy`) —
plus a third, unrelated but equally load-bearing concern: comparing secrets
(signatures, tokens, hashes) with `==` leaks their bytes one at a time through
branch timing, which `subtle` fixes.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Rust stable** | **1.98.0** (2026-08-20), superseding 1.97.1 (2026-07-16); edition 2024 is `cargo new`'s default since 1.85.0 | This collection assumes a recent stable toolchain; verify against [releases.rs](https://releases.rs) each refresh. No 1.98 change affects the dead-store-elimination story below — `zeroize`'s volatile-write + compiler-fence guarantee is a library property, not a compiler-version one. |
| **`zeroize`** | **1.9.0** (2026-06-12), MSRV **1.85**, edition 2024 | Confirmed by compiling against it directly. The 1.9.0 release *bumped MSRV from 1.60 to 1.85* and renamed the internal `atomic_fence` helper to `optimization_barrier` — no public-API break, but pin `zeroize = "1.9"` only if your toolchain is ≥1.85; otherwise pin `"=1.8.2"`. |
| **`zeroize` derive feature** | Cargo feature is literally named **`derive`**, not `zeroize_derive` | `zeroize = { version = "1.9", features = ["derive"] }`. The feature pulls in the separate `zeroize_derive` v1.5 proc-macro crate and re-exports its macros. |
| **`secrecy`** | **0.10.3** (2024-10-09) | Verified as the newest release (checked the full version list — no 0.11/1.x exists). **0.10.0 was a breaking redesign** from 0.8: `Secret<T>` was removed entirely in favor of `SecretBox<T>`; `SecretString`/`SecretSlice` became type aliases (`SecretBox<str>` / `SecretBox<[S]>`); the `bytes`-crate integration and the `DebugSecret` trait were removed with **no replacement**; MSRV → 1.60. 0.10.1–0.10.3 were additive only. If you find code written against `secrecy::Secret<T>`, it targets ≤0.9 and needs a rewrite, not a patch. |
| **`subtle`** | **2.6.1** (2024-06-24) | Stable for two years — confirmed no 2.7/3.x exists. Since 2.2, the optimization barrier no longer needs a nightly compiler. |
| **`mlock`/swap protection** | Neither `zeroize` nor `secrecy` do this | `secrecy`'s own docs state it deliberately avoids `mlock(2)` and stays `no_std`-friendly + `forbid(unsafe_code)`. Locking pages against swap is a separate, `unsafe`, OS-specific layer — see `references/threat-model-cold-boot-coredumps-and-limits.md`. |

If any fact above is stale when you read this, trust `cargo add <crate>`'s
resolved version and `docs.rs` over this table.

## The three separate problems, and which crate solves which

| Problem | Symptom if ignored | Fix |
|---|---|---|
| A secret's bytes outlive their owner in RAM | Cold-boot attack, core dump, swap file, or a later heap reuse exposes the plaintext | `zeroize`: force a write the compiler can't delete, on `Drop` |
| A secret leaks through an *ordinary* code path | `#[derive(Debug)]` on a parent struct, a `tracing::info!(?config)`, a panic message, or `Serialize` puts the plaintext in your logs/telemetry/crash reports | `secrecy`: a wrapper type that refuses `Display`, redacts `Debug`, and requires an explicit `expose_secret()` call to read the value |
| Comparing two secrets leaks *which byte differs* | `==`/`memcmp` short-circuits on the first mismatching byte; an attacker who can measure response time can recover a MAC, password hash, or license signature one byte at a time | `subtle`: `ConstantTimeEq`/`ConditionallySelectable` compare and branch in fixed time |

These compose: a realistic "hold a decrypted license, check it in, drop it"
flow uses all three at once — see
`references/worked-example-license-secret-handling.md` for the full,
compiled-and-run example.

## Production map — where to go

- **Why the naive approach fails, and what `zeroize` does about it at the
  primitive level** — LLVM dead-store elimination (with real ARM64 assembly
  evidence), `core::ptr::write_volatile`, the optimization-barrier fence, the
  `Zeroize`/`ZeroizeOnDrop` traits, and `Zeroizing<T>` →
  `references/dead-store-elimination-and-manual-zeroing.md`
- **`zeroize`'s derive macros in practice** — `#[derive(Zeroize,
  ZeroizeOnDrop)]`, `#[zeroize(skip)]`, `#[zeroize(bound = "...")]`, the
  deprecated `#[zeroize(drop)]`, feature flags, and the `Vec`/`String`
  reallocation trap → `references/zeroize-derive-and-patterns.md`
- **`secrecy`'s secret-holding types** — `SecretBox<S>`, `SecretString`,
  `SecretSlice<S>`, `ExposeSecret`/`ExposeSecretMut`, `CloneableSecret`,
  `SerializableSecret`, the redacted `Debug` impl, and the 0.8→0.10 migration
  → `references/secrecy-secret-types.md`
- **Constant-time comparison with `subtle`** — why `==` on a MAC/signature is
  a timing oracle, `Choice`, `ConstantTimeEq`/`ConstantTimeGreater`/
  `ConstantTimeLess`, `ConditionallySelectable`, `CtOption<T>` →
  `references/constant-time-subtle.md`
- **The threat model and its real limits** — cold-boot attacks, core dumps,
  swap, `mlock`/`madvise`/`RLIMIT_CORE`, and everything zeroize/secrecy
  explicitly do **not** protect against → `references/threat-model-cold-boot-coredumps-and-limits.md`
- **A full worked example** — a compiled-and-run "decrypt a license, hold its
  secrets, check in, wipe on drop" flow combining all three crates →
  `references/worked-example-license-secret-handling.md`

## Production checklist / the mistakes that bite

- **Zeroizing a `Vec<u8>`/`String` only wipes the *current* live buffer.**
  Every prior reallocation during `push`/`format!`/`+=` copied the old bytes
  into a fresh heap block *without* zeroing the block it left behind.
  `Vec<u8>::zeroize()` does clear and truncate the current buffer (verified:
  it zeroizes every element, then sets `len` to 0) — but it cannot reach back
  and scrub allocations that already got dropped by an earlier grow. Build
  the secret in one shot with `Vec::with_capacity`/pre-sized buffers instead
  of growing it incrementally.
- **`#[derive(Zeroize)]` alone gives you a `.zeroize()` method nobody calls
  automatically.** It's inert unless something invokes it explicitly on
  *every* exit path, including early returns and panics. Either also derive
  `ZeroizeOnDrop`, or wrap the value in `Zeroizing<T>`.
- **Every `expose_secret()` call site is a place an untracked, unzeroized
  copy can escape.** Binding the result to a `let` and passing it to
  `format!`, a `String`, or a clone creates a plain value the type system no
  longer protects. Keep the exposed lifetime as short as possible; don't
  store the result.
- **`secrecy` redacts `Debug`, it does not redact your own `format!`.** If
  you call `expose_secret()` and then interpolate *that* into a log line,
  you've defeated the entire point of the wrapper — the leak is in your code,
  not the crate's.
- **`==`/`PartialEq` on a MAC, signature, password hash, or license checksum
  is a timing oracle.** Use `subtle::ConstantTimeEq::ct_eq` end to end — a
  constant-time compare that then branches on the result with a non-constant
  `if` reintroduces exactly the leak you were avoiding; use
  `ConditionallySelectable` for the branch too if the *result* of the
  comparison is itself sensitive.
- **A compiled-in symmetric key or API secret is not protected by any of
  this.** `zeroize`/`secrecy` protect *runtime* memory; a secret baked into
  the binary via `include_str!`/a literal survives forever in `.rodata` and
  shows up in `strings your-binary`. That's a binary-hardening problem (string
  obfuscation, e.g. `obfstr`) — see the `binary-hardening-antitamper-rust-lang`
  skill, not this one.
- **None of this stops swap, hibernation files, or a full memory dump.**
  `zeroize` and `secrecy` both explicitly disclaim `mlock`/anti-swap
  protection. If your threat model includes an attacker who can read swap or
  force a core dump, you need the OS-level mitigations in
  `references/threat-model-cold-boot-coredumps-and-limits.md` *in addition
  to*, not instead of, zeroization.

## Reference index

| Read this | When |
|---|---|
| `references/dead-store-elimination-and-manual-zeroing.md` | Understanding *why* zeroing needs a special crate at all; the volatile-write + barrier mechanism |
| `references/zeroize-derive-and-patterns.md` | Adding zeroization to your own structs; auditing `#[zeroize(...)]` attribute usage |
| `references/secrecy-secret-types.md` | Choosing/using `SecretBox`/`SecretString`; migrating old `Secret<T>` code off 0.8/0.9 |
| `references/constant-time-subtle.md` | Comparing a MAC, signature, token, or password hash; reviewing code for timing leaks |
| `references/threat-model-cold-boot-coredumps-and-limits.md` | Scoping what "secure" actually means here; deciding whether you also need `mlock`/core-dump controls |
| `references/worked-example-license-secret-handling.md` | Wiring all three crates together end to end in one realistic flow |
