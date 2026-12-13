# Dead-store elimination, and what `zeroize` actually does about it

All Rust/version facts below were re-verified 2026-07-19 by compiling against
the live crates from crates.io: `zeroize 1.9.0` on `rustc 1.97.1`.

## The bug you can't see in your own source

```rust
fn handle_password(raw: &str) {
    let mut buf = raw.as_bytes().to_vec();
    // ... use buf for something ...
    buf.iter_mut().for_each(|b| *b = 0); // <- looks like it clears the secret
}
```

This looks correct and it is correct *semantically* — every element of `buf`
really does get assigned `0`. The problem is that "correct semantically" and
"survives the optimizer" are different claims. `buf` is a local `Vec<u8>`
that goes out of scope on the very next line with nothing reading it
afterward. LLVM's dead-store-elimination (DSE) pass is specifically designed
to find writes with no subsequent read and delete them — that's exactly what
an ordinary, non-secret buffer full of scratch data looks like from the
optimizer's point of view. In `--release` builds, the entire zeroing loop can
be removed and the function can compile down to *nothing but the drop of
`buf`*, plaintext bytes and all, still sitting in the freed heap block.

This isn't a theoretical concern specific to Rust — every systems language
has the same problem (it's why C standardized `memset_s` and Windows exposes
`SecureZeroMemory` as primitives distinct from `memset`), and it isn't
limited to hostile inputs: an ordinary, well-intentioned optimizing compiler
does this by default because *it cannot tell your zeroing write apart from
dead code*. Nothing in the type of `buf: Vec<u8>` says "this write matters
even though nothing reads it."

A concrete, independently-reproduced example: a security engineer at
CipherStash built a `SafeArray` type with a hand-written `Drop` that zeroed a
`[u8; N]` field by iterating and assigning zero. Compiled to ARM64 in
release mode, the zeroing loop for the `u8`-element version **vanished
entirely** from the generated assembly, while the equivalent `u32`-element
version happened to survive (an accident of how that particular loop got
vectorized, not a guarantee). Switching the write to `core::ptr::write_volatile`
made the zeroing show up reliably in the disassembly as an explicit
store-zero instruction (`strb wzr, [x0]` on ARM64) that survived every
optimization level. That's the empirical version of the guarantee `zeroize`'s
own docs state directly: the crate exists so that "the zeroing operation
can't be 'optimized away' by the compiler, as ensured by LLVM's volatile
semantics." (Source: [CipherStash, "Verifying Rust Zeroize with
Assembly"](https://cipherstash.com/blog/verifying-rust-zeroize-with-assembly-including-portable-simd).)

## The fix has two parts, not one

It's tempting to think "just mark the write `volatile` and you're done." You
need both a volatile write *and* an optimizer barrier, for two different
reasons:

1. **`core::ptr::write_volatile`** tells LLVM this specific memory operation
   has an observable side effect (think memory-mapped I/O) and therefore
   cannot be elided or merged with adjacent writes. This defeats dead-store
   elimination on *that write itself*.
2. **An optimization barrier / fence** (`core::sync::atomic::compiler_fence`
   historically; `zeroize` 1.9.0 ships its own internal `optimization_barrier`
   function, replacing the older `atomic_fence` helper of the same purpose)
   stops the compiler from reordering *other* memory operations across the
   volatile write. Without it, the compiler is still free to hoist a
   subsequent deallocation or reuse of the same memory earlier relative to
   the zeroing, which can shrink or defeat the practical guarantee even
   though the individual volatile write itself was preserved.

`zeroize`'s internal implementation (from `zeroize/src/lib.rs`, RustCrypto/utils,
verified against the published source) does exactly this, pairing the two on
every primitive `Zeroize` impl:

```rust
// Internal to the zeroize crate -- shown so you understand the primitive,
// not something you call directly in application code.
#[inline(always)]
fn volatile_write<T: Copy + Sized>(dst: &mut T, src: T) {
    unsafe { ptr::write_volatile(dst, src) }
}

// Used inside e.g. the Zeroize impl for `DefaultIsZeroes` types:
fn zeroize(&mut self) {
    volatile_write(self, Z::default());
    optimization_barrier(self);
}
```

You will not normally write this yourself — this is exactly what the
`Zeroize` trait and its impls (and the derive macro in
`references/zeroize-derive-and-patterns.md`) give you for free. It's shown
here so "why do I need a whole crate for this" has a concrete answer: because
getting *just* the volatile write right still isn't sufficient, and getting
both primitives right, consistently, across every field of every secret type
in a codebase, is exactly the kind of repetitive-but-easy-to-get-subtly-wrong
work a crate should own.

## The trait surface (verified against `zeroize` 1.9.0)

```rust
/// Trait for securely erasing values from memory.
pub trait Zeroize {
    /// Zero out this object from memory using Rust intrinsics which ensure the
    /// zeroization operation is not "optimized away" by the compiler.
    fn zeroize(&mut self);
}

/// Marker trait signifying that this type will `Zeroize::zeroize` itself on `Drop`.
pub trait ZeroizeOnDrop {}
```

Note that `ZeroizeOnDrop` is a bare marker trait with **no method of its
own** — it carries no zeroing logic itself. When you write it by hand (rather
than deriving it — see the next reference), *you* still have to provide the
`Drop` impl that actually calls `zeroize()`:

```rust
use zeroize::{Zeroize, ZeroizeOnDrop};

struct RawKey([u8; 32]);

impl Zeroize for RawKey {
    fn zeroize(&mut self) {
        self.0.zeroize(); // [u8; 32] has a built-in Zeroize impl
    }
}

impl Drop for RawKey {
    fn drop(&mut self) {
        self.zeroize();
    }
}

impl ZeroizeOnDrop for RawKey {} // pure marker -- asserts "yes, Drop really does zeroize"
```

This compiles and behaves correctly (verified), but it's exactly the
boilerplate `#[derive(Zeroize, ZeroizeOnDrop)]` eliminates — see
`references/zeroize-derive-and-patterns.md` for the derive-macro version of
the same struct.

## `Zeroizing<Z>` — the wrapper for values you don't want to name a struct for

For a one-off secret (a password read from stdin, a decrypted buffer that
doesn't need its own named type), wrapping in `Zeroizing<Z>` is less
ceremony than defining a struct:

```rust
use zeroize::Zeroizing;

let mut password = Zeroizing::new(String::from("correct horse battery staple"));
password.push('!'); // Deref/DerefMut to the inner String -- use it normally
println!("password len while alive: {}", password.len());
drop(password); // the String's buffer is zeroized right here
```

(Verified: compiles and runs; `Zeroizing<Z>` implements `Deref`/`DerefMut` so
the wrapped value is used exactly like the type it wraps.) As of 1.9.0,
`Zeroizing<Z: Zeroize + ?Sized>` is `#[repr(transparent)]` and supports
unsized `Z` (e.g. `Zeroizing<[u8]>` behind a reference), which it did not
before. Its `Drop` impl is one line:

```rust
impl<Z> Drop for Zeroizing<Z>
where
    Z: Zeroize + ?Sized,
{
    fn drop(&mut self) {
        self.0.zeroize();
    }
}
```

## Feature flags (verified from `zeroize`'s published `Cargo.toml`, v1.9.0)

```toml
[dependencies]
zeroize = { version = "1.9", features = ["derive"] }
```

| Feature | Default | Effect |
|---|---|---|
| `alloc` | **on** | `Zeroize` impls for `Vec<Z>`, `String`, `Box<Z>`, etc. |
| `std` | off (implies `alloc`) | Std-only impls beyond what `alloc` covers. |
| `derive` | off | Pulls in the separate `zeroize_derive` v1.5 proc-macro crate and re-exports `#[derive(Zeroize)]`/`#[derive(ZeroizeOnDrop)]`. **The Cargo feature is named `derive`, not `zeroize_derive`** — a common typo when adding the dependency. |
| `aarch64` | off | **Vestigial no-op as of 1.9.0** — AArch64 SIMD support is unconditionally enabled now; this feature flag no longer does anything but is kept for backward-compat `Cargo.toml`s. |
| `simd` | off | **Vestigial no-op as of 1.9.0** — AVX-512 support is always enabled now, same story as `aarch64`. |

The crate is `#![no_std]` at its core (`alloc` is the only thing pulling in
allocation-dependent impls), so it's usable from embedded/bare-metal targets
that never see an OS-level `mlock` or swap file in the first place — see
`references/threat-model-cold-boot-coredumps-and-limits.md` for where that
matters and where it doesn't.

## What this primitive does NOT guarantee (verified from the crate's own docs)

These are explicitly disclaimed by `zeroize` itself, not just "things nobody
got around to" — internalize them before treating "we call `.zeroize()`" as
"this data cannot leak":

- **Microarchitectural side channels.** "There is still potential for
  microarchitectural attacks (à la Spectre/Meltdown) to leak 'zeroized'
  secrets through covert channels." Zeroizing memory doesn't retroactively
  fix a value that was already read into a covert channel before the wipe.
- **CPU registers.** Values copied into registers during normal use are not
  addressed by this crate at all — "clearing registers is a difficult
  problem that can't easily be solved by something like a crate." A compiler
  can spill a register to the stack in a location `zeroize` never sees.
- **RAM scraping and swap.** The crate deliberately does not attempt to
  defend against "RAM scraping or attackers with swap access" — that's a
  separate, OS-level, `unsafe`-necessary layer. See
  `references/threat-model-cold-boot-coredumps-and-limits.md`.
- **Copies made before you ever called `.zeroize()`.** If a `Vec`/`String`
  reallocated while growing (e.g. repeated `push`/`+=`), each old backing
  allocation was already dropped — unzeroized — before the *current* buffer
  even existed. Zeroizing the final buffer cannot reach back and scrub
  allocations that are already gone. Pre-size with `with_capacity` and build
  the secret in as few writes as possible; see
  `references/zeroize-derive-and-patterns.md` for the empirically-verified
  behavior of `Vec<u8>::zeroize()` itself.

## Next

- Using `Zeroize`/`ZeroizeOnDrop` on your own structs via the derive macros,
  field-skip attributes, and the collection-reallocation trap →
  `references/zeroize-derive-and-patterns.md`
- Pairing this with a type that also stops the secret leaking through
  `Debug`/logs → `references/secrecy-secret-types.md`
