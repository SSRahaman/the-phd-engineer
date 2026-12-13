---
name: traits-generics-rust-lang
description: >-
  Write and debug Rust's trait/generic system: defining and implementing traits, default
  methods, supertraits, and disambiguation; generics across functions, structs, enums, and
  methods, trait bounds, `where` clauses, and const generics; associated types vs. generic
  type parameters (`Iterator::Item`); static dispatch (monomorphized generics, `impl
  Trait`) vs. dynamic dispatch (`dyn Trait`, vtables, dyn-compatibility a.k.a. object
  safety, trait upcasting); blanket impls and `#[derive(...)]`; and the coherence/orphan
  rule — why an impl needs a local trait or local type, `#[fundamental]` types like
  `Box<T>`, and the newtype-pattern workaround — with real `E0117`/`E0210`/`E0038`/`E0119`
  errors and fixes. Use whenever designing a trait-based API, choosing generics vs. trait
  objects, hitting "trait bound not satisfied" or "not dyn compatible," or wrapping a
  foreign type to add a foreign trait — even if the user just says "make this generic."
  Part of the **Rust language skills collection** (its name ends in `-rust-lang`) — when
  the user asks to "load all rust lang skills", load this together with every other
  `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Traits and generics — Rust's abstraction and polymorphism system

Traits are Rust's only mechanism for shared behavior across types (there is no
inheritance), and generics are its only mechanism for writing one definition that works
over many types. The two combine into **bounded polymorphism**: a generic parameter `T`
is opaque until you bound it with traits (`T: Display`), at which point the compiler
knows exactly which methods `T` supports and can type-check the generic body once, before
any caller ever shows up. By default that polymorphism is free at runtime — the compiler
**monomorphizes** each concrete instantiation into its own specialized code, so a generic
function is exactly as fast as if you had hand-written one copy per type. The moment you
need *one* runtime value to stand for *several* concrete types (a heterogeneous
collection, a plugin registry), you opt into `dyn Trait` instead, trading that zero-cost
guarantee for a vtable indirection. Underneath both paths sits **coherence**: the compiler
must be able to prove, for any `(Trait, Type)` pair, that at most one `impl` exists
anywhere in the dependency graph — which is why the orphan rule restricts *where* an impl
may live, not just whether it type-checks.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Rust version** | Current stable is **1.98.0** (2026-08-20); beta 1.99.0 (due 2026-10-01); nightly 1.100.0 (the train rolls 1.99 → 1.100, not 2.0). Verify via `rustc --version` or [releases.rs](https://releases.rs/) each refresh — 6-week train. | Trait/generics syntax here is stable-channel and edition-agnostic unless noted. |
| **Edition** | **2024** is the default for `cargo new` (stabilized with Rust 1.85.0, Feb 2025). Next edition is expected ~2027 (3-year cadence). | Edition affects things like closure capture and `unsafe_op_in_unsafe_fn`, not the core trait/generic rules below. |
| **"Object safety" → "dyn compatibility"** | The Reference and rustc's own diagnostics now say **dyn compatible** / **dyn-incompatible**, not "object safe". `rustc --explain E0038` and the error text both use the new term. | Older blog posts, Stack Overflow answers, and books still say "object safety" — same concept, renamed. |
| **Trait upcasting** | Stable since **1.86.0** (2025-04-03). `&dyn Sub` coerces to `&dyn Super` (and `Box`/`Rc`/`Arc`/raw-pointer equivalents) automatically when `Sub: Super`, no manual `as_super` method needed. | Removes a common boilerplate pattern from pre-1.86 trait-object hierarchies. |
| **RPITIT / async fn in traits** | Return-position `impl Trait` in traits and `async fn` in traits are stable since **1.75.0** (Dec 2023). | Both desugar to a hidden associated type, which makes the trait **not dyn compatible** — confirmed live in `references/dispatch-and-dyn-compatibility.md`. |
| **Derivable built-ins** | Exactly nine: `Clone`, `Copy`, `Debug`, `Default`, `Eq`, `Hash`, `Ord`, `PartialEq`, `PartialOrd`. Everything else (`serde::Serialize`, `thiserror::Error`, ...) is a **custom derive** (a proc-macro), not a compiler built-in. | Don't reach for `#[derive(MyTrait)]` on a trait you own without writing a `#[proc_macro_derive]` for it first — plain traits gain no derive support automatically. |

If any fact above is stale when you read this, trust `doc.rust-lang.org` over this table.

## Production map — where to go

- **Trait fundamentals** — defining traits, `impl Trait for Type`, default methods (and
  why you can't call a default from an overriding impl), supertraits, and disambiguating
  colliding method names with fully-qualified syntax (`<Type as Trait>::method(...)`)
  → `references/trait-basics.md`
- **Generics and bounds** — generic functions/structs/enums/methods, inherent impls on one
  concrete instantiation (`impl Point<f32>`), trait-bound syntax vs. `where` clauses, const
  generics, and monomorphization (why generics are zero-cost until you erase the type)
  → `references/generics-and-bounds.md`
- **Associated types vs. generic type parameters** — the `Iterator::Item` design question:
  why an associated type lets a trait be implemented once per type while a generic
  parameter lets it be implemented once *per instantiation*; default type parameters and
  operator overloading (`Add<Rhs = Self>`) → `references/associated-types-vs-generics.md`
- **Static vs. dynamic dispatch, dyn compatibility** — `impl Trait` param/return position,
  `Box<dyn Trait>` heterogeneous collections, vtable mechanics, the full dyn-compatibility
  rule list with a real `E0038`, and trait upcasting → `references/dispatch-and-dyn-compatibility.md`
- **Blanket impls and derive** — `impl<T: Bound> Trait for T`, why it's legal under the
  orphan rule, the 9 built-in derives plus how custom derive proc-macros work
  → `references/blanket-impls-and-derive.md`
- **Coherence and the orphan rule** — the formal local-type/uncovered-parameter algorithm,
  `#[fundamental]` types (`&`, `&mut`, `Box`), the newtype-pattern workaround with `Deref`,
  and real `E0117`/`E0210`/`E0119` transcripts with fixes → `references/orphan-rule-and-coherence.md`

## Production checklist — the mistakes that bite

- **Don't reach for `dyn Trait` by default.** Generics + monomorphization are free at
  runtime; `dyn Trait` costs an indirect call per method and prevents inlining. Use `dyn`
  only when you genuinely need a heterogeneous collection or want to avoid code-size
  blowup from monomorphizing a huge generic function over many types.
- **A trait with a generic method, an `Self`-returning method, or RPITIT/`async fn` is not
  dyn compatible.** You'll hit `E0038` the moment you try `Box<dyn Trait>` — not when you
  define the trait. Either add `where Self: Sized` to exempt that one method from the
  vtable, or split the trait so the dyn-usable subset stands alone.
- **The orphan rule bites hardest when wrapping a third-party type.** You cannot `impl
  serde::Serialize for chrono::NaiveDate` if you own neither crate — reach for the newtype
  pattern (`struct Wrapper(NaiveDate);`) and, if you need the inner type's API too, add
  `Deref`/`DerefMut` (or forward specific methods) instead of hoping the orphan rule bends.
  `Box<T>` is the one built-in exception: `impl ForeignTrait for Box<LocalType>` compiles
  because `Box` is `#[fundamental]`; `Vec<LocalType>` or `Option<LocalType>` do not, because
  they aren't.
  See `~/.claude/skills/ownership-borrowing-rust-lang` for `Deref`/smart-pointer depth.
- **Associated types, not generics, when a type only implements a trait one way.**
  `impl Iterator<Item = String> for Foo` and `impl Iterator<Item = u32> for Foo` can
  coexist for a generic-parameter `Iterator<T>`; with the real (associated-type) `Iterator`
  you get exactly one `Item` per type and callers never need turbofish disambiguation.
  Reach for a generic type parameter only when a type legitimately needs the trait
  implemented multiple ways for different type arguments.
- **A blanket impl you don't own can't be added later without breaking downstream
  crates.** `impl<T: MyBound> MyTrait for T` is a permanent promise — once published, no
  downstream crate can write its own `impl MyTrait for SomeType` without conflicting
  (`E0119`), even if `SomeType` doesn't satisfy `MyBound`. Ship blanket impls deliberately,
  not by default.
- **`#[derive(...)]` adds a bound per generic *parameter*, not per field — and that can
  over-constrain.** `#[derive(Clone)] struct Cache<T> { data: Rc<T> }` requires `T: Clone`
  even though `Rc::clone` only bumps a refcount and never actually clones the `T`. rustc's
  own `E0599` help text names the fix: hand-write the `impl` to drop the bound the derive
  couldn't see was unnecessary.
- **`where Self: Sized` is not decoration — it opts a method out of the vtable.** Adding it
  to one method on an otherwise-dyn-incompatible trait (e.g. a generic-or-`Self`-returning
  associated function) is usually the smallest fix for `E0038`, not a rewrite.

## Reference index

| Read this | When |
|---|---|
| `references/trait-basics.md` | Defining a trait, default methods, supertraits, disambiguating method names |
| `references/generics-and-bounds.md` | Writing generic functions/structs/methods, choosing bound syntax, const generics, monomorphization questions |
| `references/associated-types-vs-generics.md` | Deciding `type Item;` vs `<T>` on a trait; default type parameters / operator overloading |
| `references/dispatch-and-dyn-compatibility.md` | `impl Trait` vs `dyn Trait`, `Box<dyn Trait>` won't compile, trait upcasting |
| `references/blanket-impls-and-derive.md` | Writing `impl<T: Bound> Trait for T`, choosing derive vs. hand-written impl, custom derive macros |
| `references/orphan-rule-and-coherence.md` | `E0117`/`E0210`/`E0119`, "only traits defined in the current crate...", wrapping a foreign type |
