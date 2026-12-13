# `zeroize`'s derive macros in practice

Every example in this file was compiled and run against `zeroize = { version
= "1.9", features = ["derive"] }` (resolves to `zeroize 1.9.0` +
`zeroize_derive 1.5.0`) on `rustc 1.97.1`, edition 2024. Output shown is real
program output, not illustrative.

## The two derives, and why they're separate

```toml
[dependencies]
zeroize = { version = "1.9", features = ["derive"] }
```

| Derive | Generates | You still have to... |
|---|---|---|
| `#[derive(Zeroize)]` | A `.zeroize(&mut self)` method that calls `.zeroize()` on every field, in declaration order | **Call it yourself**, on every exit path — it does nothing automatically |
| `#[derive(ZeroizeOnDrop)]` | A `Drop` impl that zeroizes every field automatically when the value goes out of scope | Nothing — this is the "fire and forget" option |
| Both together | A manual `.zeroize()` method **and** automatic on-`Drop` zeroization | Nothing — use this when you sometimes want to wipe early *and* want the safety net |

The critical, easy-to-miss point: **`#[derive(Zeroize)]` alone is inert.** A
struct that derives only `Zeroize` and is never explicitly `.zeroize()`d
behaves exactly like a struct with no zeroization at all — the derive gives
you the *capability*, not the *guarantee*. If your goal is "this secret is
wiped no matter how the function exits" (normal return, early `return`, `?`,
or an unwinding panic), you need `ZeroizeOnDrop` — deriving it, or wrapping
in `Zeroizing<T>` (see `references/dead-store-elimination-and-manual-zeroing.md`).

## The full attribute set (verified against `zeroize_derive` 1.5.0's own docs)

| Attribute | Where | Effect |
|---|---|---|
| `#[zeroize(skip)]` | Field | Excludes this field from `.zeroize()`/the auto-generated `Drop` — for fields that aren't secret (timestamps, flags, non-sensitive IDs) and may not even implement `Zeroize`. |
| `#[zeroize(bound = "T: MyTrait")]` | Item (struct/enum) | Overrides the trait bounds the derive would otherwise infer for a generic type parameter. Needed when the default inferred bound (roughly "every generic param must itself be `Zeroize`") is wrong for your type. |
| `#[zeroize(drop)]` | Item | **Legacy.** Docs mark this as superseded by deriving `ZeroizeOnDrop` directly. It still compiles without a compiler-level deprecation warning as of `zeroize_derive` 1.5.0 (verified) — but write new code with a separate `ZeroizeOnDrop` derive instead; don't rely on an attribute the crate's own docs call out as replaced. |

### Basic struct: skip a non-secret field

```rust
use zeroize::{Zeroize, ZeroizeOnDrop};

#[derive(Zeroize, ZeroizeOnDrop)]
struct SessionKey {
    key_bytes: [u8; 32],
    nonce: Vec<u8>,
    #[zeroize(skip)]
    created_at_unix: u64,
}

let mut sk = SessionKey {
    key_bytes: [0x99; 32],
    nonce: vec![1, 2, 3, 4],
    created_at_unix: 1_753_000_000,
};
sk.zeroize();
```

Verified output after the manual `.zeroize()` call:

```text
key_bytes all zero: true
nonce after zeroize: [] (len=0)
created_at_unix (should survive, skip): 1753000000
```

Two things worth internalizing from that real output:

1. `#[zeroize(skip)]` works exactly as documented — `created_at_unix`
   survives untouched.
2. **`Vec<u8>::zeroize()` doesn't just zero the bytes in place — it also
   truncates the `Vec` to length 0.** The backing allocation's bytes are
   overwritten (via the same volatile-write-plus-barrier mechanism as
   everything else) and then the `Vec`'s length is reset, so a
   post-zeroize `nonce.len()` reads `0`, not `4`. Don't assume you can
   zeroize-then-still-read-the-original-length; if you need the length for
   something afterward, capture it *before* calling `.zeroize()`.

And separately — dropping a `SessionKey` value with no explicit call needed:

```rust
{
    let _sk2 = SessionKey {
        key_bytes: [0xAB; 32],
        nonce: vec![9, 9, 9],
        created_at_unix: 0,
    };
} // <- Drop runs here (ZeroizeOnDrop), zeroizing key_bytes + nonce automatically
```

### Generic structs: `#[zeroize(bound = "...")]`

```rust
use zeroize::Zeroize;

#[derive(Zeroize)]
#[zeroize(bound = "T: Zeroize")]
struct Wrapper<T> {
    inner: T,
}

let mut w = Wrapper { inner: [7u8; 4] };
w.zeroize();
// verified output: Wrapper<[u8;4]> zeroized: [0, 0, 0, 0]
```

Without the explicit `bound`, the derive infers bounds from the struct's
fields, which is usually right but occasionally too strict (or, for more
exotic generic shapes, not expressible automatically) — the attribute is
your escape hatch, not something you need by default.

### `ZeroizeOnDrop` composes across nested secret types for free

If a struct's fields are themselves types that already implement
`ZeroizeOnDrop` — for example `secrecy::SecretString` or
`secrecy::SecretBox<T>` (see `references/secrecy-secret-types.md`) — deriving
`ZeroizeOnDrop` on the *outer* struct works without also deriving the inner
`Zeroize` trait or importing it:

```rust
use secrecy::{SecretBox, SecretString};
use zeroize::ZeroizeOnDrop;

#[derive(ZeroizeOnDrop)]
struct DecryptedLicense {
    api_key: SecretString,
    seat_token: SecretBox<[u8; 32]>,
    #[zeroize(skip)]
    expires_unix: u64,
}
```

(Verified: compiles cleanly with only `use zeroize::ZeroizeOnDrop` in scope —
no `use zeroize::Zeroize` needed for this to work, since `ZeroizeOnDrop`'s
derive drives each field's own zeroization internally without requiring the
`Zeroize` trait itself to be nameable at the call site.) Full working version
of this example, exercised end to end, is in
`references/worked-example-license-secret-handling.md`.

### Destructors run on early return and panics — but not on every exit path

A derived (or hand-written) `Drop` runs whenever a value's scope ends through
*normal Rust control flow*: falling off the end of a block, an early
`return`, the `?` operator, or an unwinding `panic!`. This was verified
directly:

```rust
fn early_return_demo(fail: bool) -> Result<(), String> {
    #[derive(ZeroizeOnDrop)]
    struct Guarded([u8; 4]);
    let _g = Guarded([1, 2, 3, 4]);
    if fail {
        return Err("bailing out early".to_string());
    }
    Ok(())
}
```

Both `early_return_demo(false)` and `early_return_demo(true)` run to
completion and `_g` is dropped (and zeroized) on both paths — this is why
`ZeroizeOnDrop` is strictly stronger than "remember to call `.zeroize()`
before every `return`," not just more convenient.

The exceptions, which matter for a secret-handling audit:

- **`std::process::exit()`** terminates the process immediately and
  explicitly does **not** run destructors — any live `ZeroizeOnDrop` value on
  the stack at that point is never wiped. If your program can call
  `std::process::exit` (or `libc::_exit`) with secrets still live, that's a
  real gap; prefer returning from `main` or an orderly `panic`/unwind.
  Bypass caveat mentioned explicitly for accuracy — this is standard
  documented `std::process::exit` behavior, not `zeroize`-specific.
- **`panic = "abort"`** (common in release profiles for binary-size and
  anti-tamper reasons — see the `binary-hardening-antitamper-rust-lang`
  skill) means a panic terminates the process without unwinding, so
  destructors on the panicking thread's stack do not run either.
- **A hard kill (`SIGKILL`/OOM-kill) or power loss** bypasses userspace
  entirely — no destructor runs, ever. This is exactly the cold-boot/
  core-dump territory covered in
  `references/threat-model-cold-boot-coredumps-and-limits.md`.

## Collections: what has a built-in `Zeroize` impl and what doesn't

Verified by compilation: `[u8; N]` (fixed-size arrays), `Vec<Z>`, and
`String` all implement `Zeroize` out of the box (with the `alloc` feature,
which is on by default). **`std::collections::HashMap`/`BTreeMap` do not** —
there is no blanket `Zeroize` impl for the map types in the base crate, so a
struct with a `HashMap<String, SecretString>` field cannot simply derive
`Zeroize`/`ZeroizeOnDrop` and expect the map's contents to be wiped; you'd
need to `#[zeroize(skip)]` it and handle it manually (e.g. `.values_mut()`
plus a manual `Zeroize` call per value, or restructure to avoid holding
secrets in a map at all — prefer a `Vec<(K, SecretBox<V>)>` or similar if you
need drop-time wiping without hand-rolling a `Drop` impl for the container).

## Cargo.toml reference

```toml
[package]
name = "secret-hygiene-demo"
version = "0.1.0"
edition = "2024"
rust-version = "1.85"   # zeroize 1.9.0's own MSRV

[dependencies]
zeroize = { version = "1.9", features = ["derive"] }
```

If your toolchain is older than 1.85, pin `zeroize = "=1.8.2"` instead (MSRV
1.60) — the public `Zeroize`/`ZeroizeOnDrop`/derive surface documented here
is unchanged between 1.8.x and 1.9.0; only the MSRV, the internal
`atomic_fence`→`optimization_barrier` rename, and a couple of vestigial
feature flags (`aarch64`, `simd`) moved.

## Next

- Combining derived zeroization with `secrecy`'s redacted, `expose_secret()`-gated
  types → `references/secrecy-secret-types.md`
- The full checklist of what this does and doesn't protect against →
  `references/threat-model-cold-boot-coredumps-and-limits.md`
