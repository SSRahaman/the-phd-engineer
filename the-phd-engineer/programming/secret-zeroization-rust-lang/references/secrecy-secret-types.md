# `secrecy`'s secret-holding types — `SecretBox`, redacted `Debug`, and no `Display`

Verified against `secrecy 0.10.3` (confirmed newest release — the full
crates.io version list has nothing past it), compiled and run on `rustc
1.97.1`. `secrecy` depends on `zeroize` internally (`^1.6`, satisfied by
1.9.0) and re-exports it as `secrecy::zeroize`, so most projects only need to
name `secrecy` directly and reach for `zeroize` only when writing their own
`Zeroize` impls.

## What `zeroize` alone doesn't solve

`zeroize` guarantees a secret's bytes get overwritten when the value is
dropped. It says nothing about what happens *while the value is alive* — a
`String` holding a password is still a completely ordinary `String`: it
prints in full under `{:?}`, it's whatever a `#[derive(Debug)]` parent struct
shows in its own `Debug` output, it serializes in the clear, and a
`tracing::info!(?config)` call happily puts it in your logs. `secrecy` closes
that gap with a wrapper type that makes reading the value require an
explicit, grep-able function call, and that structurally cannot participate
in `Display`/logging by accident.

## Core type: `SecretBox<S>`

```rust
pub struct SecretBox<S: Zeroize + ?Sized> { /* private: Box<S> */ }
```

(Verified from the published source, `secrecy/src/boxed.rs`.) It's a real
newtype wrapping `Box<S>`, not a type alias — this is a deliberate,
**breaking** change from the pre-0.10 `Secret<T>` (see the migration table
below). Two convenience aliases cover the common cases:

```rust
pub type SecretString = SecretBox<str>;
pub type SecretSlice<S> = SecretBox<[S]>;
```

### Construction (all four verified by compiling and running)

```rust
use secrecy::{ExposeSecret, SecretBox, SecretString};

// 1. From an already-boxed value.
let api_key: SecretBox<[u8; 16]> = SecretBox::new(Box::new([0x11; 16]));

// 2. Build via a closure that returns the value -- avoids a bare,
//    unwrapped local holding the plaintext even momentarily.
let generated: SecretBox<[u8; 32]> = SecretBox::init_with(|| [0x7A; 32]);

// 3. Build in place via &mut -- useful for "fill this buffer" patterns.
let via_mut: SecretBox<[u8; 16]> = SecretBox::init_with_mut(|buf: &mut [u8; 16]| {
    for (i, b) in buf.iter_mut().enumerate() {
        *b = i as u8;
    }
});

// 4. Fallible construction.
let fallible: Result<SecretBox<[u8; 4]>, String> =
    SecretBox::try_init_with(|| Ok::<[u8; 4], String>([1, 2, 3, 4]));

// SecretString specifically, from an owned String:
let password: SecretString = SecretString::from("correct horse battery staple".to_string());
```

Signatures (verified against `docs.rs/secrecy/0.10.3`):

```rust
impl<S: Zeroize> SecretBox<S> {
    pub fn new(boxed_secret: Box<S>) -> Self;
}
impl<S: Zeroize + Clone> SecretBox<S> {
    pub fn init_with(ctr: impl FnOnce() -> S) -> Self;
    pub fn try_init_with<E>(ctr: impl FnOnce() -> Result<S, E>) -> Result<Self, E>;
}
impl<S: Zeroize + Default> SecretBox<S> {
    pub fn init_with_mut(ctr: impl FnOnce(&mut S)) -> Self;
}
```

Prefer `init_with`/`init_with_mut` over `new(Box::new(...))` when the value
is even slightly expensive to construct or copy: `new` requires you to
already have a fully-formed, unwrapped value to hand it, which is one more
place a plaintext copy briefly exists as a bare local before being boxed.

## Reading the secret: `ExposeSecret` / `ExposeSecretMut`

```rust
pub trait ExposeSecret<S: ?Sized> {
    fn expose_secret(&self) -> &S;
}
pub trait ExposeSecretMut<S: ?Sized> {
    fn expose_secret_mut(&mut self) -> &mut S;
}
```

(Verified verbatim from `secrecy/src/lib.rs`.) This is the entire access
control model: there is no other way to read a `SecretBox`'s contents. That
makes every read a single, `grep -rn expose_secret`-able call site — the
crate's own stated design goal is to "make secret access explicit and
easy-to-audit."

```rust
use secrecy::{ExposeSecret, ExposeSecretMut};

println!("first 8 chars: {}", &password.expose_secret()[..8]);

// In-place mutation without ever materializing a bare, unwrapped copy:
seat_token.expose_secret_mut()[0] ^= 0xFF;
```

**The type only protects you as far as the last `expose_secret()` call.**
Once you have the `&S`, it's an ordinary reference — nothing stops you from
`.clone()`ing it into an untracked `String`, or handing it straight to
`format!`/a log macro. The wrapper prevents *accidental* exposure (a
`#[derive(Debug)]`, a stray `println!("{:?}", cfg)` on a parent struct); it
cannot prevent a call site that explicitly exposes the secret and then
mishandles it. Keep exposed lifetimes as short as possible and never bind
the exposed reference to something that outlives the immediate use.

## Debug is redacted, Display does not exist

Verified verbatim from `secrecy/src/boxed.rs`'s `Debug` impl:

```rust
write!(f, "SecretBox<{}>([REDACTED])", any::type_name::<S>())
```

Running it confirms the exact output:

```text
Debug format: SecretBox<str>([REDACTED])
api_key debug: SecretBox<[u8; 16]>([REDACTED])
```

So `SecretBox<S>` **does** implement `Debug` — that's deliberate, so a parent
struct can still derive `Debug` and include a `SecretBox` field without a
compile error — but the impl is hard-coded to redact, regardless of `S`.
There is **no `Display` impl at all** (confirmed: absent from the trait-impl
list on both the struct's docs page and its source), which is a stronger
guarantee than a redacted `Display` would be: code that tries to
`println!("{}", secret)` or `secret.to_string()` fails to compile rather than
silently printing `[REDACTED]` — the leak is caught at compile time, not
hidden behind a redaction that a future refactor could route around.

## `CloneableSecret` — narrower than it looks

```rust
pub trait CloneableSecret: Clone + Zeroize {}
```

This marker trait gates whether `SecretBox<S>: Clone` at all. It's
implemented for the plain integer primitive types (verified: `SecretBox<u8>`
implements `Clone`). **It is not implemented for arrays or slices of those
types, even though the element type qualifies** — verified directly by the
compiler:

```text
error[E0599]: the method `clone` exists for struct `SecretBox<[u8; 4]>`, but its trait bounds were not satisfied
  = note: the following trait bounds were not satisfied:
          `[u8; 4]: CloneableSecret`
```

So `SecretBox<[u8; 4]>: Clone` **does not compile** — only `SecretBox<u8>`
(and similar bare-scalar instantiations) do. `SecretString`/`SecretBox<str>`
has its own separate `Clone` impl (added in 0.10.1, additive) and does work:

```rust
let s1: SecretString = SecretString::from("hello".to_string());
let s2 = s1.clone(); // compiles -- SecretString has its own Clone impl
```

If you need `Clone` on a `SecretBox<[u8; N]>` or `SecretBox<Vec<u8>>`, wrap
the array/`Vec` in your own newtype and implement `CloneableSecret` for it
yourself — or, better, ask whether the secret needs to be cloned at all.
Every clone is another unzeroized-until-its-own-drop copy; the default
(refuse to compile) is usually the correct behavior, not an obstacle to work
around.

## Serialization: opt-in only

The `serde` feature enables `Deserialize`/`DeserializeOwned` for owned secret
values generally. `Serialize`, going the other direction, is **not**
implemented for an arbitrary `SecretBox<S>` — it requires the inner type `S`
to separately implement the `SerializableSecret` marker trait, which nothing
implements by default. This is deliberate: deserializing a secret *into* the
type from a trusted config/env source is a normal, common need; serializing
one back *out* almost always means it's about to be written to a log, a
response body, or a file, so the crate makes that the one you have to opt
into by hand, type by type.

## `secrecy` explicitly does not touch OS-level memory protection

From the crate's own design notes (verified): it favors a "simple,
`no_std`-friendly, safe (`forbid(unsafe_code)`)" implementation and does
**not** attempt `mlock(2)`-style anti-swap protection. `#![forbid(unsafe_code)]`
means the crate cannot call `mlock` even if it wanted to — that would require
`unsafe` FFI. If your threat model needs pages that never hit swap, that's a
separate layer entirely — see
`references/threat-model-cold-boot-coredumps-and-limits.md`.

## Migrating from `secrecy` 0.8/0.9 (verified from the crate's CHANGELOG)

0.10.0 (2024-09-17) was a breaking redesign, not an incremental release. If
you're touching code written against an older `secrecy`, expect all of the
following:

| Old (≤0.9) | New (0.10+) | Notes |
|---|---|---|
| `Secret<T>` | `SecretBox<T>` | `Secret<T>` was **removed entirely** — there is no deprecated shim, it's a straight rename-and-rewrap. |
| `SecretString`/`SecretVec` as their own structs | Type aliases: `SecretString = SecretBox<str>`, `SecretSlice<S> = SecretBox<[S]>` | Mechanically similar usage, but anything matching on the concrete old struct type needs updating. |
| `bytes` crate integration | **Removed, no replacement** | If you relied on `Secret<Bytes>`-style integration, you're rolling your own now. |
| `DebugSecret` trait | **Removed, no replacement** | Custom `Debug` redaction logic previously plugged in via this trait needs to move to a newtype with its own `Debug` impl. |
| "heapless" stack-only `no_std` secrets | **No longer supported** | 0.10+'s `alloc` feature became a hard dependency; there's no allocation-free mode anymore. |
| MSRV 1.56 (0.8.0) | MSRV **1.60** (0.10.0) | Minor bump, unlikely to matter on any current toolchain. |

0.10.1–0.10.3 were additive only (new `Clone` impls, `From<&str>` for
`SecretString`, `Deserialize` for `SecretString`) — nothing in that range
breaks 0.10.0 code.

## Next

- Comparing the bytes you just exposed (a signature, a MAC, a license
  checksum) without leaking timing → `references/constant-time-subtle.md`
- Everything wired together in one realistic flow →
  `references/worked-example-license-secret-handling.md`
