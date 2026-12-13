# Constant-time comparison with `subtle`

Verified against `subtle 2.6.1` (confirmed current — 29 published versions
total, nothing past 2.6.1; 2.6.0 was yanked), compiled and run on `rustc
1.97.1`. `subtle` is `#![no_std]`, zero required dependencies, from the
`dalek-cryptography` project (the same group behind `curve25519-dalek` and
`ed25519-dalek`).

## The bug: `==` on a secret leaks *where* it differs

```rust
if computed_mac == presented_mac { /* accept */ }
```

`PartialEq` for `[u8; N]`/`&[u8]` compares element by element and returns as
soon as it finds a mismatch — that's the whole point of `==`, it's supposed
to be fast. For two arbitrary byte strings that's the right behavior. For a
**secret-dependent** comparison — a MAC, an HMAC/signature, a password hash,
a license checksum — that early exit means the *time the comparison takes*
depends on *how many leading bytes matched*. An attacker who can measure
response latency precisely enough (locally, or sometimes even over a
network) can recover the correct value one byte at a time: try all 256
values for byte 0, keep whichever took measurably longer (meaning it matched
and the comparison moved on to byte 1), then repeat for byte 1, and so on.
This is a real, exploited class of vulnerability (timing attacks against MAC
verification and password comparison have concrete CVE history across many
languages, not a Rust-specific concern) — it just happens to be very easy to
introduce by accident because `==` is the obvious, idiomatic thing to write.

`subtle` exists to make the *constant-time* version just as easy to write as
the leaky one.

## `Choice` — a `bool` that refuses to be branched on carelessly

```rust
#[derive(Copy, Clone, Debug)]
pub struct Choice(u8); // internally always exactly 0 or 1
```

(Verified from `subtle`'s published source.) `Choice` implements `From<u8>`,
has `unwrap_u8(&self) -> u8`, and — crucially — implements the bitwise
operators (`BitAnd`, `BitOr`, `BitXor`, `Not`, plus their `*Assign` variants)
so you can **combine multiple constant-time comparisons without introducing
a branch**:

```rust
use subtle::{Choice, ConstantTimeEq};

let a_eq = 5u8.ct_eq(&5u8);
let b_eq = 10u8.ct_eq(&10u8);
let both = a_eq & b_eq; // Choice, still no branch taken
println!("both true: {}", bool::from(both)); // -> true (verified)
```

Converting a `Choice` back to `bool` — via `bool::from(choice)`, both used
in every example in this file and verified to compile — is exactly the point
where you leave constant-time land and re-enter ordinary branching `if`.
That's fine and unavoidable at the very end (something has to eventually
decide "accept or reject"), but do it **once**, as late as possible, after
every sub-comparison has already been folded together with `&`/`|` — not
once per byte or once per sub-check.

## The core traits (verified signatures, from `subtle`'s published source)

```rust
pub trait ConstantTimeEq {
    fn ct_eq(&self, other: &Self) -> Choice;
    fn ct_ne(&self, other: &Self) -> Choice { !self.ct_eq(other) } // default impl
}

pub trait ConstantTimeGreater {
    fn ct_gt(&self, other: &Self) -> Choice;
}

pub trait ConstantTimeLess: ConstantTimeEq + ConstantTimeGreater {
    fn ct_lt(&self, other: &Self) -> Choice {
        !self.ct_gt(other) & !self.ct_eq(other) // default impl, built from the other two
    }
}
```

`ConstantTimeEq` is implemented for the integer primitives and for byte
slices/arrays — verified directly by compiling a fixed-size-array comparison
with no extra ceremony:

```rust
use subtle::ConstantTimeEq;

let mac_a: [u8; 32] = [0x11; 32];
let mac_b: [u8; 32] = [0x11; 32];
let mac_c: [u8; 32] = [0x22; 32];

let eq_ab = mac_a.ct_eq(&mac_b); // Choice
let eq_ac = mac_a.ct_eq(&mac_c);
println!("{} {}", bool::from(eq_ab), bool::from(eq_ac)); // -> "true false" (verified)
```

## `ConditionallySelectable` — branchless selection and swap

```rust
pub trait ConditionallySelectable: Copy {
    fn conditional_select(a: &Self, b: &Self, choice: Choice) -> Self;

    fn conditional_assign(&mut self, other: &Self, choice: Choice) {
        *self = Self::conditional_select(self, other, choice); // default impl
    }

    fn conditional_swap(a: &mut Self, b: &mut Self, choice: Choice) {
        /* default impl, built from conditional_select */
    }
}
```

All three verified working on `u8`/`u32`:

```rust
use subtle::{Choice, ConditionallySelectable};

let mut x = 1u32;
let y = 2u32;
x.conditional_assign(&y, Choice::from(1));
// verified: x == 2

let mut p = 100u32;
let mut q = 200u32;
u32::conditional_swap(&mut p, &mut q, Choice::from(1));
// verified: p == 200, q == 100
```

Use this instead of `if choice.into() { self = other } else { }` whenever
*which branch was taken* is itself part of what you're protecting — e.g.
selecting between two candidate decryption results, or swapping operands in
a comparison-based algorithm operating on secret data. An ordinary `if` on a
`bool` derived from a `Choice` is a normal conditional branch at the machine
level and can be timed or, on some hardware, speculated past — bypassing all
the work `ct_eq` did to avoid exactly that.

## `CtOption<T>` — an `Option<T>` that doesn't leak "which"

```rust
#[derive(Clone, Copy, Debug)]
pub struct CtOption<T> {
    value: T,
    is_some: Choice,
}
```

The key difference from `Option<T>`: a `CtOption` *always* holds a `T` (even
in the "none" case — typically some placeholder/zero value), and whether
it's "some" or "none" is tracked as a `Choice`, not matched on directly.
Verified construction and the accessor methods actually available:

```rust
use subtle::{Choice, CtOption};

let maybe: CtOption<u32> = CtOption::new(42u32, Choice::from(1));
let missing: CtOption<u32> = CtOption::new(0u32, Choice::from(0));

bool::from(maybe.is_some());      // true
bool::from(missing.is_some());    // false
maybe.unwrap_or(0);               // 42
missing.unwrap_or(99);            // 99
```

Use `CtOption` as the return type for a function like "verify this MAC and
return the payload if it matched" — the caller is forced to go through
`unwrap_or`/`is_some()` rather than an early-returning `match`/`if let
Some(...)`, which keeps the accept/reject decision out of ordinary branching
control flow until the caller explicitly collapses it.

## `BlackBox<T>` — a public optimization barrier for values (verified; note one correction)

```rust
use subtle::BlackBox;

let bb = BlackBox::new(42u32);
let v: u32 = bb.get();
```

(Verified: `BlackBox::new` and `.get()` compile and run.) This is the
`subtle`-side analog of the volatile-write barrier discussed in
`references/dead-store-elimination-and-manual-zeroing.md`, but aimed at a
different failure mode: preventing LLVM from reasoning about a
secret-dependent value well enough to turn what you wrote as branchless,
constant-time code back into a branch during optimization (the compiler is,
in principle, allowed to prove `conditional_select`'s output and recreate an
equivalent `if` if it can see through everything involved).

**Correction to a commonly-repeated claim:** `subtle` also has an internal,
lowercase `black_box` free function (`fn black_box<T: Copy>(input: T) -> T`)
used by the crate's own default trait-method implementations — but that
function is **private** (verified directly: referencing `subtle::black_box`
fails to compile with `error[E0603]: function `black_box` is private`). Some
secondary sources describe it as public API; it is not, as of 2.6.1. If you
need an optimization barrier for your own value, use the public `BlackBox<T>`
wrapper shown above, not a `black_box(...)` call.

## Debug-mode invariant checks don't leak in release

`subtle`'s implementation contains `debug_assert!`-gated invariant checks
that themselves branch on secret-dependent values — this looks like a
contradiction of everything above, but it isn't: `debug_assert!` compiles to
nothing in release builds (the same way it always does in Rust), so these
checks exist purely to catch misuse (e.g. an internal invariant broken by a
bug) during development and testing, and are absent from the release binary
your comparisons actually leak timing from — meaning they don't undermine
the constant-time guarantee in production.

## Nightly is not required (since 2.2)

Versions of `subtle` before 2.2 needed a nightly-only feature to get a real
optimization barrier; every version from 2.2 onward — including the current
2.6.1 — works on stable. If you find setup instructions mentioning a nightly
toolchain requirement for `subtle`, they're describing a version older than
2.2 and are stale.

## Where to actually apply this

Constant-time comparison matters for:

- Verifying a MAC/HMAC or AEAD authentication tag before trusting decrypted
  output.
- Comparing a stored password hash against a candidate (though for password
  hashing specifically, reach for a purpose-built KDF crate like `argon2`
  that already does this internally — don't hand-roll password verification
  around `ct_eq` on a raw hash unless you're also handling the KDF yourself).
- Verifying a license checksum, activation code, or any locally-stored
  "secret-ish" value where a timing side channel could help an attacker
  brute-force it byte by byte.

It does **not** apply to comparing two values where neither side is secret
(comparing two public IDs, two filenames) — `subtle` adds real overhead and
conceptual weight for zero benefit there. Reach for it specifically at the
boundary where a secret or a value derived from a secret meets an
attacker-controlled or attacker-observable comparison.

## Next

- Everything (zeroize + secrecy + subtle) combined in one realistic,
  compiled-and-run flow → `references/worked-example-license-secret-handling.md`
