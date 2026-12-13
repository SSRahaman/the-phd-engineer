# Blanket impls and `#[derive(...)]`

Source of truth: [The Book ch10.2 — "Using Trait Bounds to Conditionally Implement
Methods"](https://doc.rust-lang.org/book/ch10-02-traits.html),
[Reference: `derive`](https://doc.rust-lang.org/reference/attributes/derive.html),
[Reference: Procedural Macros](https://doc.rust-lang.org/reference/procedural-macros.html).
Compiling examples verified against `rustc 1.97.1` (stable, edition 2024).

## Blanket implementations

A **blanket impl** implements a trait for every type that satisfies some bound, in one
`impl` block, instead of one `impl` per concrete type. The standard library's own
`ToString` is the textbook example — every `Display` type gets `.to_string()` for free
via `impl<T: Display> ToString for T`. You can do the same with your own trait:

```rust
use std::fmt::Display;

trait Greet {
    fn greet(&self) -> String;
}

// Blanket impl: every type that implements `Display` gets `Greet` for
// free. Legal because `Greet` (the trait being implemented) is LOCAL --
// rule 1 of the orphan rule -- even though `T` is completely uncovered.
impl<T: Display> Greet for T {
    fn greet(&self) -> String {
        format!("Hello, {self}!")
    }
}

fn main() {
    println!("{}", 42.greet());
    println!("{}", "world".greet());
}
```

```text
Hello, 42!
Hello, world!
```

### Why this is legal under the orphan rule, and what it costs you

A blanket impl's `Self` type is a bare, uncovered generic parameter (`T`), which normally
runs straight into the coherence rules covered in `references/orphan-rule-and-coherence.md`.
It compiles here only because **the trait being implemented (`Greet`) is local** — orphan
rule branch 1 — regardless of how uncovered `T` is. Flip it around and try `impl<T:
Display> SomeForeignTrait for T` and you're back to `E0210`.

That legality has a real, permanent cost once you publish the crate: **a blanket impl is a
promise no downstream crate can ever override.** If your crate publishes `impl<T: Display>
Greet for T`, a downstream crate cannot write `impl Greet for TheirType` — even if
`TheirType` doesn't implement `Display` — the moment they *also* try to make `TheirType:
Display` elsewhere, both impls apply to the same type and you get `E0119` ("conflicting
implementations of trait `Greet`"):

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

`E0119` isn't an orphan-rule violation (both impls are perfectly local) — it's the
**other half of coherence**: the compiler must be able to prove no two `impl` blocks in
the whole dependency graph could ever apply to the same concrete type. Publish blanket
impls deliberately; they close a door for everyone downstream.

## `#[derive(...)]`

`derive` generates trait implementations mechanically from a struct/enum/union's shape,
for exactly **nine built-in traits** — nothing else is a compiler built-in:

`Clone`, `Copy`, `Debug`, `Default`, `Eq`, `Hash`, `Ord`, `PartialEq`, `PartialOrd`.

```rust
#[derive(Debug, Clone, PartialEq, Default)]
struct Config {
    name: String,
    retries: u32,
    verbose: bool,
}

fn main() {
    let a = Config { name: "svc".into(), retries: 3, verbose: true };
    let b = a.clone();
    let default = Config::default();

    println!("{a:?}");
    println!("a == b: {}", a == b);
    println!("default: {default:?}");
}
```

```text
Config { name: "svc", retries: 3, verbose: true }
a == b: true
default: Config { name: "", retries: 0, verbose: false }
```

Mechanically, `derive` adds the bound to every generic parameter, not to the struct as a
whole — `#[derive(Clone)] struct Pair<T> { a: T, b: T }` expands to `impl<T: Clone> Clone
for Pair<T>`, which means `Pair<T>` is only actually `Clone` for `T: Clone`. This is
usually right and occasionally too strict. `Rc<T>::clone` only bumps a refcount — it never
actually clones the `T` inside — but `derive` can't see that, so it still demands `T:
Clone`:

```rust
use std::rc::Rc;

struct NotClonable;

#[derive(Clone)]
struct Cache<T> {
    data: Rc<T>,
}

fn main() {
    let c = Cache { data: Rc::new(NotClonable) };
    let _c2 = c.clone(); // does this need NotClonable: Clone?
}
```

```text
error[E0599]: the method `clone` exists for struct `Cache<NotClonable>`, but its trait bounds were not satisfied
  --> src/main.rs:12:17
   |
 3 | struct NotClonable;
   | ------------------ doesn't satisfy `NotClonable: Clone`
...
 6 | struct Cache<T> {
   | --------------- method `clone` not found for this struct because it doesn't satisfy `Cache<NotClonable>: Clone`
...
12 |     let _c2 = c.clone(); // does this need NotClonable: Clone?
   |                 ^^^^^ method cannot be called on `Cache<NotClonable>` due to unsatisfied trait bounds
   |
note: trait bound `NotClonable: Clone` was not satisfied
  --> src/main.rs:6:14
   |
 5 | #[derive(Clone)]
   |          ----- in this derive macro expansion
 6 | struct Cache<T> {
   |              ^ type parameter would need to implement `Clone`
   = help: consider manually implementing the trait to avoid undesired bounds
help: consider annotating `NotClonable` with `#[derive(Clone)]`
   |
 3 + #[derive(Clone)]
 4 | struct NotClonable;
   |
```

(rustc's last suggestion — deriving `Clone` on `NotClonable` — would sidestep this specific
example, which is exactly why the example uses a type that intentionally doesn't have it;
the point is the *other* suggestion, `consider manually implementing the trait`.)

rustc's own `help:` names the fix. Hand-writing the impl drops the unnecessary bound
entirely:

```rust
use std::rc::Rc;

struct Cache<T> {
    data: Rc<T>,
}

// Rc::clone only bumps a refcount, so cloning Cache<T> never actually
// requires T: Clone -- the derive macro's "T: Clone for every generic
// parameter" rule was stricter than necessary.
impl<T> Clone for Cache<T> {
    fn clone(&self) -> Self {
        Cache { data: Rc::clone(&self.data) }
    }
}
```

The same over-constraint shows up with `PhantomData<T>` fields and other cases where a
field's own `Clone`/`Debug`/etc. impl doesn't actually require `T` to implement it. When
the derived bound doesn't match your type's real requirements, hand-write the `impl`
instead of fighting the derive.

`derive` can be applied to **structs, enums, and unions only**, can be repeated
(`#[derive(Debug)] #[derive(Clone)]` is the same as `#[derive(Debug, Clone)]`), and every
generated impl is tagged `#[automatically_derived]` (visible in expanded output / some
lint messages).

## Custom derive: `derive` is a proc-macro mechanism, not just nine special cases

Crates like `serde` (`#[derive(Serialize, Deserialize)]`) or `thiserror`
(`#[derive(Error)]`) are not special-cased by the compiler — `derive` itself is an
extension point. A crate exposes a custom derive by marking a crate `proc-macro = true`
and exporting a function tagged `#[proc_macro_derive(...)]`:

```toml
# Cargo.toml
[lib]
proc-macro = true
```

```rust
// src/lib.rs
extern crate proc_macro;
use proc_macro::TokenStream;

#[proc_macro_derive(AnswerFn)]
pub fn derive_answer_fn(_item: TokenStream) -> TokenStream {
    "fn answer() -> u32 { 42 }".parse().unwrap()
}
```

— quoted directly from the [Reference's own minimal
example](https://doc.rust-lang.org/reference/procedural-macros.html); it isn't
independently re-verified here because it requires a two-crate `proc-macro = true` setup
that a single-file compile can't exercise. The function must be `pub`, use the Rust ABI,
live at crate root, and take/return `proc_macro::TokenStream`; it cannot be `async` or
`unsafe`. To also recognize helper attributes on fields (`#[serde(rename = "...")]`
being the canonical example), add `attributes(...)`:

```rust
#[proc_macro_derive(WithHelperAttr, attributes(helper))]
pub fn derive_with_helper_attr(_item: TokenStream) -> TokenStream {
    TokenStream::new()
}
```

Real-world custom derives almost never hand-build `TokenStream`s from strings the way the
minimal example does — the standard toolchain is [`syn`](https://docs.rs/syn) to parse the
input `TokenStream` into a typed AST and [`quote`](https://docs.rs/quote) to generate the
output tokens from a `quote! { ... }` template. That combination (`syn` + `quote` +
`proc-macro`) is the de facto standard for every derive macro in the ecosystem; if you're
about to hand-write one, reach for it rather than string-building tokens.

## See also

- `references/orphan-rule-and-coherence.md` — the full orphan-rule algorithm that decides
  whether a blanket impl (or any impl) is even legal to write
- `references/trait-basics.md` — defining the trait a blanket impl or derive targets
