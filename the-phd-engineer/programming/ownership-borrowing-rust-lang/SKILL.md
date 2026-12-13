---
name: ownership-borrowing-rust-lang
description: >-
  Teach and apply Rust's ownership model — move vs Copy semantics, the borrow checker's
  shared `&` vs exclusive `&mut` rules and why they exist, non-lexical lifetimes,
  two-phase borrows, lifetime parameters and elision, deterministic `Drop`/RAII with
  exact drop-order rules, `&str`/`&[T]` slices and `split_at_mut`, the `Box`/`Rc`/`Arc`/
  `Weak` smart-pointer family, and `Cell`/`RefCell` interior mutability plus the
  `Rc<RefCell<T>>` pattern. Includes a lookup mapping compiler errors (E0382
  use-after-move, E0499/E0502 aliasing, E0106/E0716 dangling refs) to idiomatic fixes —
  clone, narrower scopes, split borrows, `Rc<RefCell<T>>`. Use whenever you write,
  review, or debug Rust that won't compile over ownership/borrowing, explain `&` vs
  `&mut` or lifetimes or smart pointers, or the user pastes a borrow-checker error and
  asks why it won't compile. Part of the **Rust language skills collection** (its name
  ends in `-rust-lang`) — when the user asks to "load all rust lang skills", load this
  together with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Ownership and borrowing — Rust's core memory-safety model

Every value in Rust has exactly one owner, and when that owner's scope ends, Rust calls
`Drop` and frees the value immediately and deterministically — there is no garbage
collector, so cleanup is not "eventually," it happens at a specific line the compiler can
point to. Assignment and function calls **move** ownership by default (a copy of the
pointer/length/capacity on the stack, never the heap bytes), which prevents double-frees
by making the old binding unusable; types small and simple enough to need no cleanup
implement `Copy` and are duplicated implicitly instead. Anything that needs to read or
write a value *without* taking ownership does so through a reference (`&T` or `&mut T`),
and the **borrow checker** enforces one invariant at compile time: at any point a value is
either aliased (any number of `&T`) or mutable (exactly one `&mut T`), never both. That
single exclusivity rule is what turns data races, iterator invalidation, and dangling
pointers into compile errors instead of 3am pages; lifetimes are just the notation the
compiler uses to prove a reference never outlives the data it points to. When that rule is
too strict for a shape you *know* is safe, Rust gives you escape hatches — `Rc`/`Arc` for
shared ownership, `Cell`/`RefCell` for interior mutability — that move the check from
compile time to a cheap runtime counter or a panic, instead of turning it off.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Compiler version** | Latest stable is **1.98.0** (2026-08-20); Rust ships on a ~6-week train (1.97.1 was 2026-07-16, 1.97.0 on 2026-07-09). 1.98 relaxes one coercion rule worth knowing here: shortening the lifetime of a `&mut` during an unsize-coercion is now allowed **even in invariant position** (e.g. `Cell<&'long mut i32>` → `Cell<&'short mut dyn Send>`). | Verify the exact current patch at [releases.rs](https://releases.rs/) or [blog.rust-lang.org/releases](https://blog.rust-lang.org/releases/) before citing a version in review comments. |
| **Edition** | **2024** is current, stable since **1.85.0** (2025-02-20). It's the largest edition to date (async closures, RPIT capture-rule changes, `if let` temporary-scope changes, combined rustdoc test binaries). | `Cargo.toml`'s `edition = "2024"` changes elision, closure-capture, and drop-order defaults described below — don't assume 2018/2021 behavior. |
| **Next edition** | **2027** is in planning per the [Rust project goals](https://rust-lang.github.io/rust-project-goals/) and internals.rust-lang.org discussion; **not released**. | Don't write migration guidance for it yet — nothing is finalized. |
| **NLL (non-lexical lifetimes)** | Default borrow-check analysis since the 2018 edition: a borrow's scope ends at its **last use**, not at the end of the enclosing block. | This is why the "mixing mutable/immutable references" examples below compile once the earlier reference is no longer read. |
| **Two-phase borrows** | Stable, part of NLL. A `&mut` starts "reserved" (acts like a shared borrow) until first *used*, so nested calls like `vec.push(vec.len())` compile. | Explains cases that look like an aliasing violation but aren't — see `references/references-borrowing-and-slices.md` for the desugaring. |
| **Disjoint closure captures** | RFC 2229, stable since the **2021 edition**. A closure that touches `s.a` borrows only `s.a`, not all of `s`. | On 2018-edition code you may still see "whole struct captured" errors that 2021+ code doesn't have — check the crate's edition before diagnosing. |
| **Polonius (next-gen borrow checker)** | **Nightly-only**, opt in with `-Zpolonius`. A 2026 Rust project goal targets stabilizing "Polonius alpha," a strict superset of NLL that also accepts the long-standing "NLL problem case #3" pattern and lending-iterator borrows. | Do not rely on it in code meant to build on stable; if a user says "this compiles with `-Zpolonius` but not on stable," that's expected today. |

If any fact above is stale when you read this, trust `doc.rust-lang.org` over this table.

## Production map — where to go

- **Move vs Copy** — the three ownership rules, why `let s2 = s1` invalidates `s1`, the
  `Copy`/`Clone` traits, `Copy`+`Drop` mutual exclusion, partial moves, `std::mem::take`/
  `replace`/`swap` → `references/move-and-copy-semantics.md`
- **References, aliasing, and slices** — `&`/`&mut` rules, why the compiler needs
  exclusivity (not just data races), NLL, two-phase borrows, disjoint closure captures,
  `&str`/`&[T]`, `split_at_mut` and other safe disjoint-borrow APIs →
  `references/references-borrowing-and-slices.md`
- **Lifetimes and elision** — annotation syntax, the three elision rules (Book *and*
  Reference wording), `'static`, lifetimes on structs, lifetime bounds on generics →
  `references/lifetimes-and-elision.md`
- **Drop, RAII, and scope** — the `Drop` trait, the *exact* drop-order rules (locals,
  fields, arrays, function parameters, temporaries, temporary lifetime extension),
  `std::mem::drop`, building your own RAII guards → `references/drop-raii-and-scope.md`
- **Smart pointers and interior mutability** — `Box<T>`, `Rc<T>`/`Weak<T>`, `Arc<T>`,
  `Cell<T>` vs `RefCell<T>`, the `Rc<RefCell<T>>` pattern, and a decision table for which
  one to reach for → `references/smart-pointers-and-interior-mutability.md`
- **Common borrow-check errors** — E0382, E0499, E0502, E0106, E0716, E0507, E0040 with
  the erroneous snippet, the compiler's own suggestion, and the idiomatic fix for each →
  `references/common-errors-and-fixes.md`

## Production checklist / the mistakes that bite

- **Don't reach for `.clone()` reflexively to silence the compiler.** First ask whether a
  narrower scope, a reference, or restructuring the borrow would do. Gratuitous clones
  hide real ownership questions and cost real allocations; `cargo clippy`'s
  `clippy::redundant_clone` and `clippy::clone_on_copy` lints catch a meaningful subset of
  these, but they're conservative (MIR-based, can false-negative) — don't rely on them
  alone.
- **`Rc<T>`/`Arc<T>` cycles leak memory, silently.** A strong-reference cycle (parent
  holds `Rc` to child, child holds `Rc` back to parent) means `strong_count` never reaches
  zero, so `Drop` never runs on that cycle. Break cycles with `Weak<T>` on the "back"
  edge (e.g., child → parent) — see `references/smart-pointers-and-interior-mutability.md`.
- **`RefCell<T>` moves the borrow check from compile time to a runtime panic.** A second
  overlapping `borrow_mut()` doesn't fail to compile — it panics with `already borrowed:
  BorrowMutError` at runtime, potentially in production. Prefer types the compiler can
  check statically; reach for `RefCell` only when you can prove disjointness the borrow
  checker can't see (e.g., through a `Rc`, across a callback boundary).
- **A function returning `&T` with no borrowed input is a compiler telling you the truth**
  (E0106/E0515): the value doesn't outlive the function call, so no lifetime can make the
  reference valid. Return an owned type (`String`, `Vec<T>`, `Box<T>`) instead of trying
  to annotate your way out.
- **`Copy` and `Drop` are mutually exclusive on a single type.** If a type needs custom
  cleanup logic, it cannot also be implicitly bitwise-duplicated — this is enforced by the
  compiler, not a style preference.
- **A getter that internally calls another `&mut self` method can still trip the checker**
  even though two-phase borrows and NLL cover most nested-call shapes. When it does, split
  the method so each half borrows only the fields it touches, or destructure the struct
  into disjoint local bindings before calling out.
- **A closure that captures `self` as a whole (`move || self.foo()`) reintroduces
  "the whole struct is borrowed"** even on the 2021+ edition, because capturing via a
  method call captures `self`, not a field path. Capture the specific field
  (`let x = &self.field; move || ...x...`) if you need disjoint capture across a method
  boundary.
- **Self-referential structs (a struct holding a reference into its own fields) don't fit
  this model at all** — ownership requires the owner to outlive its borrows, and a
  self-reference violates that by construction. That's a different, harder problem
  (`Pin`, arena/index-based designs, or crates like `ouroboros`); it's out of scope here,
  flag it explicitly rather than trying to lifetime-annotate around it.

## Reference index

| Read this | When |
|---|---|
| `references/move-and-copy-semantics.md` | Explaining/debugging a move, `Copy` derive questions, "why is my value gone after I passed it" |
| `references/references-borrowing-and-slices.md` | `&` vs `&mut` questions, why two mutable borrows conflict, slicing strings/arrays, splitting a mutable slice/struct |
| `references/lifetimes-and-elision.md` | Explicit `'a` annotations, "missing lifetime specifier," structs holding references, `'static` |
| `references/drop-raii-and-scope.md` | Custom `Drop` impls, "why did my value drop in this order," building a guard type, early cleanup |
| `references/smart-pointers-and-interior-mutability.md` | Choosing between `Box`/`Rc`/`Arc`, `Cell` vs `RefCell`, shared mutable trees/graphs |
| `references/common-errors-and-fixes.md` | You have a specific `E0xxx` code and want the fastest correct fix |
