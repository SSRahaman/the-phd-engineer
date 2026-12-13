# Coherence and the orphan rule

Source of truth: [Reference: Implementations — Trait Implementation
Coherence](https://doc.rust-lang.org/reference/items/implementations.html#trait-implementation-coherence),
[RFC 2451 "Re-rebalancing coherence"](https://rust-lang.github.io/rfcs/2451-re-rebalancing-coherence.html)
(the current formal rule), [RFC 1023 "Rebalancing coherence"](https://github.com/rust-lang/rfcs/blob/master/text/1023-rebalancing-coherence.md)
(original design rationale), [`E0117`](https://doc.rust-lang.org/error_codes/E0117.html),
[`E0210`](https://doc.rust-lang.org/error_codes/E0210.html). Every error transcript below
is the real, unedited output of `rustc 1.97.1` (stable, edition 2024) via the Rust
Playground.

## Table of contents

- [Why coherence exists](#why-coherence-exists)
- [The formal orphan rule](#the-formal-orphan-rule)
- [`E0117`: neither the trait nor the type is local](#e0117-neither-the-trait-nor-the-type-is-local)
- [`E0210`: an uncovered type parameter](#e0210-an-uncovered-type-parameter)
- [`#[fundamental]` types: `Box<T>` is special, `Vec<T>` is not](#fundamental-types-boxt-is-special-vect-is-not)
- [`E0119`: overlap is the other half of coherence](#e0119-overlap-is-the-other-half-of-coherence)
- [The newtype pattern: the actual workaround](#the-newtype-pattern-the-actual-workaround)
- [Decision guide](#decision-guide)

## Why coherence exists

Rust guarantees that for any `(Trait, Type)` pair, **at most one `impl` exists anywhere in
the entire dependency graph** — your crate, and every crate you depend on, transitively.
That guarantee is what lets `x.method()` resolve unambiguously with no import-order or
link-order sensitivity, the way C++ ODR violations or Python MRO conflicts sometimes don't.
It also has a security-relevant consequence worth naming directly: **no dependency can
silently inject a conflicting implementation for a type it doesn't own.** If arbitrary
crates could `impl SomeTrait for SomeoneElsesType` freely, adding or upgrading an unrelated
dependency could silently change the behavior of a trait method your code already calls,
with no compile error to flag it — or simply fail to compile the moment two dependencies
disagree. Coherence turns that entire failure class into an immediate, local compile
error at the crate that tried to add the second impl, not a runtime surprise three
dependencies away.

Coherence is checked two ways, and this file covers both:

- **The orphan rule** — restricts *where* (which crate) an `impl` is allowed to live.
- **Overlap checking** — within the impls that pass the orphan rule, no two may ever apply
  to the same concrete type (`E0119`, covered briefly here and in full in
  `references/blanket-impls-and-derive.md` alongside blanket impls, where it bites hardest).

## The formal orphan rule

Quoting [RFC 2451](https://rust-lang.github.io/rfcs/2451-re-rebalancing-coherence.html)
and the [current Reference](https://doc.rust-lang.org/reference/items/implementations.html#trait-implementation-coherence)
verbatim — this is the exact algorithm `rustc` implements today:

> Given `impl<P1..=Pn> Trait<T1..=Tn> for T0`, an impl is valid only if at least one of the
> following is true:
> - `Trait` is a local trait
> - All of:
>   - At least one of the types `T0..=Tn` must be a local type. Let `Ti` be the first such
>     type.
>   - No uncovered type parameters `P1..=Pn` may appear in `T0..Ti` (excluding `Ti`).

In plain terms: **either you own the trait, or you own (the first-appearing of) the
type(s) it's implemented for, with no "loose" generic parameter appearing before that
type.** "Local" means "defined in the crate currently being compiled" — not "in scope,"
not "re-exported," literally defined there.

## `E0117`: neither the trait nor the type is local

The simplest and most common violation: both the trait and the type come from somewhere
else.

```rust
// `std::error::Error` is foreign (defined in std) and `u32` is foreign
// (also std). Neither is local to THIS crate -> orphan rule violation.
impl std::error::Error for u32 {}
```

```text
error[E0117]: only traits defined in the current crate can be implemented for primitive types
 --> src/main.rs:3:1
  |
3 | impl std::error::Error for u32 {}
  | ^^^^^^^^^^^^^^^^^^^^^^^^^^^---
  |                            |
  |                            `u32` is not defined in the current crate
  |
  = note: impl doesn't have any local type before any uncovered type parameters
  = note: for more information see https://doc.rust-lang.org/reference/items/implementations.html#orphan-rules
  = note: define and implement a trait or new type instead
```

Two independent fixes, matching the rule's two branches — make the **type** local, or
make the **trait** local:

```rust
pub struct Foo; // local type

// OK: the TYPE is local, even though `Drop` is foreign.
impl Drop for Foo {
    fn drop(&mut self) {
        println!("dropping Foo");
    }
}

// OK: `Bar` is a LOCAL trait, so it can be implemented for the foreign
// type `u32`.
trait Bar {
    fn get(&self) -> usize;
}

impl Bar for u32 {
    fn get(&self) -> usize { *self as usize }
}

fn main() {
    let _f = Foo;
    println!("{}", 7u32.get());
}
```

`Drop` specifically carries one *extra* restriction beyond the plain orphan rule — it may
only be implemented for a local struct/enum/union, full stop, even in cases the general
orphan rule would otherwise allow. Trying `impl Drop for u32` even in a crate that somehow
made `u32`-like semantics local produces a second, `Drop`-specific error (`E0120`)
alongside `E0117` — not something you need to memorize, just don't be surprised if `Drop`
errors look slightly different from every other trait's.

## `E0210`: an uncovered type parameter

`E0117` fires when *no* type in the impl is local. `E0210` fires in the closely-related
case where the `Self` type **is** a type parameter — necessarily uncovered, since a bare
generic parameter isn't "defined" anywhere:

```rust
use std::fmt;

// `fmt::Debug` is a real foreign (std-defined), non-auto trait -- a clean
// stand-in for "some foreign trait."
//
// ERROR (E0210): T0 = T is a bare, uncovered type parameter -- nothing in
// this impl is local.
impl<T> fmt::Debug for T {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "<opaque>")
    }
}
```

```text
error[E0210]: type parameter `T` must be used as the type parameter for some local type (e.g., `MyStruct<T>`)
 --> src/main.rs:9:6
  |
9 | impl<T> fmt::Debug for T {
  |      ^ type parameter `T` must be used as the type parameter for some local type
  |
  = note: implementing a foreign trait is only possible if at least one of the types for which it is implemented is local
  = note: only traits defined in the current crate can be implemented for a type parameter
```

The fix is exactly what the message suggests: wrap `T` in a local generic type so the
impl's `Self` is that local wrapper, not the bare parameter:

```rust
use std::fmt::Debug as ForeignTrait;

// OK: wrap T in a local generic type. `MyType<T>` is local no matter what
// T is instantiated with, so T0 = MyType<T> satisfies the orphan rule.
struct MyType<T>(T);

impl<T: std::fmt::Debug> ForeignTrait for MyType<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "MyType({:?})", self.0)
    }
}
```

**The general N-parameter version of this rule**, precisely, for when a foreign trait
takes multiple type parameters (`ForeignTrait<T1, ..., Tn> for T0`): scan `T0, T1, ..., Tn`
in order for the *first* local type, call it `Ti`. The impl is legal only if no uncovered
parameter appears anywhere in `T0..Ti` (i.e., before `Ti`). Concretely — and this ordering
detail is the entire content of `E0210`'s more advanced cases — for a hypothetical foreign
`ForeignTrait2<A, B>`, `impl<T> ForeignTrait2<T, MyType<T>> for MyType2` is **rejected**
(the uncovered `T` appears before the first local type, `MyType<T>`), while `impl<T>
ForeignTrait2<MyType<T>, T> for MyType2` is **accepted** (the local type `MyType2` comes
first, so nothing before it needs to be covered). Argument *order* in a multi-parameter
foreign trait can be the difference between a compile error and not.

## `#[fundamental]` types: `Box<T>` is special, `Vec<T>` is not

A handful of standard-library types are marked `#[fundamental]`: **`&T`, `&mut T`, and
`Box<T>`**. Per RFC 2451: *"any time a type `T` is considered local, `&T`, `&mut T`, and
`Box<T>` are also considered local."* Ordinary generic containers (`Vec<T>`, `Option<T>`,
`Rc<T>`, ...) do **not** get this treatment — wrapping a local type in `Vec` does not make
`Vec<LocalType>` local, because `Vec` isn't fundamental. This is a real, sharp edge:

```rust
struct LocalType;

// ERROR: `Display` is foreign, and `Vec<T>` is foreign and NOT fundamental
// -- Vec does not propagate the locality of its type parameter, so
// `Vec<LocalType>` does not count as local even though LocalType is local.
impl std::fmt::Display for Vec<LocalType> {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "n={}", self.len())
    }
}
```

```text
error[E0117]: only traits defined in the current crate can be implemented for types defined outside of the crate
 --> src/main.rs:6:1
  |
6 | impl std::fmt::Display for Vec<LocalType> {
  | ^^^^^^^^^^^^^^^^^^^^^^^^^^^--------------
  |                            |
  |                            `Vec` is not defined in the current crate
  |
  = note: impl doesn't have any local type before any uncovered type parameters
  = note: for more information see https://doc.rust-lang.org/reference/items/implementations.html#orphan-rules
  = note: define and implement a trait or new type instead
```

Swap `Vec<LocalType>` for `Box<LocalType>` and the identical shape of impl compiles clean,
purely because `Box` is fundamental:

```rust
struct LocalType(i32);

// OK: `Box<T>` is #[fundamental]. Any time T is local, Box<T> is ALSO
// considered local -- so `Box<LocalType>` counts as a local type here,
// even though `Display` is foreign and `Box` itself is defined in alloc/std.
impl std::fmt::Display for Box<LocalType> {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "LocalType({})", self.0)
    }
}

fn main() {
    let b = Box::new(LocalType(42));
    println!("{b}"); // LocalType(42)
}
```

Don't generalize this to other smart pointers: `Rc<LocalType>` and `Arc<LocalType>` are
**not** fundamental, so `impl ForeignTrait for Rc<LocalType>` hits the same `E0117` the
`Vec` example did. `Box` is the one ergonomic exception the language grants, not a general
"any wrapper of a local type is local" rule.

## `E0119`: overlap is the other half of coherence

Passing the orphan rule doesn't mean two impls can coexist — the compiler separately
proves no two impls could ever apply to the same concrete type. This shows up most often
with blanket impls, so the full treatment (including why it's the real cost of publishing
a blanket impl) lives in `references/blanket-impls-and-derive.md`. Minimal shape:

```rust
trait Greet {}

impl<T: std::fmt::Display> Greet for T {}
impl<T: std::fmt::Debug> Greet for T {} // overlaps: many types impl both
```

```text
error[E0119]: conflicting implementations of trait `Greet`
 --> src/main.rs:4:1
  |
3 | impl<T: std::fmt::Display> Greet for T {}
  | ---------------------------------- first implementation here
4 | impl<T: std::fmt::Debug> Greet for T {} // overlaps: many types impl both
  | ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ conflicting implementation
```

## The newtype pattern: the actual workaround

When you hit `E0117`/`E0210` for a real reason — you want to implement a foreign trait
(`serde::Serialize`, `Display`, a trait from any crate you don't own) for a foreign type
(`chrono::NaiveDate`, `Vec<String>`, anything from a crate you don't own) — the newtype
pattern is the standard, zero-cost answer: wrap the foreign type in a local tuple struct,
and implement the foreign trait on the wrapper instead.

```rust
use std::fmt;
use std::ops::Deref;

// The newtype pattern: a local tuple struct wrapping a foreign type so a
// foreign trait can be implemented on it. Zero runtime cost -- `Wrapper`
// is erased at compile time.
struct Wrapper(Vec<String>);

impl fmt::Display for Wrapper {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "[{}]", self.0.join(", "))
    }
}

// Drawback: `Wrapper` does NOT inherit `Vec<String>`'s methods (`len`,
// `push`, iteration, ...) automatically. `Deref` recovers ergonomic
// access without re-exposing construction/orphan-rule concerns.
impl Deref for Wrapper {
    type Target = Vec<String>;
    fn deref(&self) -> &Vec<String> {
        &self.0
    }
}

fn main() {
    let w = Wrapper(vec![String::from("hello"), String::from("world")]);
    println!("w = {w}");
    // Via Deref coercion, Vec/slice methods "just work" on `&w`:
    println!("len = {}, first = {:?}", w.len(), w.first());
}
```

```text
w = [hello, world]
len = 2, first = Some("hello")
```

Costs and caveats worth stating plainly, not glossing over:

- **No added runtime cost.** No boxing, no vtable, no extra allocation — the wrapping is
  purely a compile-time type distinction. Default (`repr(Rust)`) layout for a single-field
  tuple struct isn't formally *guaranteed* identical to the field's own layout; reach for
  `#[repr(transparent)]` on the newtype if you specifically need that ABI guarantee (e.g.
  passing it across an FFI boundary in place of the inner type).
- **`Deref`/`DerefMut` give you *method call* ergonomics, not trait ergonomics.** `w.len()`
  works via deref coercion, but `Wrapper` still does not itself implement any trait
  `Vec<String>` implements (`IntoIterator`, `Extend`, ...) unless you add those impls too.
  Don't reach for `Deref` to fake inheritance across unrelated types — it's meant for
  smart-pointer-shaped wrappers, and clippy's `deref_into_dyn_supertrait`-style lints exist
  precisely because people over-apply it.
- **This is the workaround for the orphan rule, not a loophole in it.** The wrapper type
  really is a different type from `Vec<String>` — code expecting `Vec<String>` doesn't
  automatically accept a `Wrapper`, and you'll need `From`/`Into` or explicit `.0` access
  at the boundary.

## Decision guide

When an `impl` won't compile because of coherence, work through this in order:

1. **Do you own the trait?** If you wrote `trait Foo`, you can `impl Foo for
   AnythingAtAll`, including types you don't own and even bare generic parameters
   (blanket impls). No further action needed — this is orphan-rule branch 1.
2. **Do you own the type?** If you `struct`/`enum`'d it yourself, you can implement any
   trait (yours or foreign) on it directly. This is the overwhelmingly common, unremarkable
   case and needs no workaround.
3. **You own neither.** This is the real orphan-rule case. Reach for the **newtype
   pattern** — wrap the foreign type in a local tuple struct and implement the foreign
   trait on the wrapper. Add `Deref`/`DerefMut` only if you also want the wrapped type's
   own methods to be callable through it.
4. **The type is already wrapped in `Box`.** You get the fundamental-type exception for
   free — `impl ForeignTrait for Box<LocalType>` works without a newtype, because `Box`
   propagates locality. This does not extend to `Vec`, `Rc`, `Arc`, `Option`, or any other
   non-fundamental generic container.
5. **The impl you want would overlap with one that already exists** (yours or a
   dependency's blanket impl). This isn't fixable with a wrapper — it's `E0119`, and the
   real fix is either narrowing one of the two bounds so they can't both apply to the same
   type, or accepting that the trait can only be satisfied one way for that type.

## See also

- `references/blanket-impls-and-derive.md` — full treatment of why blanket impls are the
  most common source of `E0119` in practice
- `references/trait-basics.md` — where the `impl Trait for Type` syntax itself is
  introduced
- `references/dispatch-and-dyn-compatibility.md` — a *different* per-trait compile-time
  gate (dyn compatibility) that's easy to conflate with coherence but is checked for a
  completely different reason (vtable buildability, not global uniqueness)
