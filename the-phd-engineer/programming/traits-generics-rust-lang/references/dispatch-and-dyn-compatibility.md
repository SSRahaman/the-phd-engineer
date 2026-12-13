# Static vs. dynamic dispatch, and dyn compatibility

Source of truth: [The Book ch18.2 "Using Trait Objects"](https://doc.rust-lang.org/book/ch18-02-trait-objects.html),
[Reference: Traits — dyn compatibility](https://doc.rust-lang.org/reference/items/traits.html#dyn-compatibility).
Every error transcript below is the real, unedited output of `rustc 1.97.1` (stable,
edition 2024) via the Rust Playground — not paraphrased.

## Table of contents

- [Static dispatch: generics and `impl Trait`](#static-dispatch-generics-and-impl-trait)
- [Dynamic dispatch: `dyn Trait`](#dynamic-dispatch-dyn-trait)
- [`impl Trait` in return position can only be one concrete type](#impl-trait-in-return-position-can-only-be-one-concrete-type)
- [The dyn-compatibility rules, in full](#the-dyn-compatibility-rules-in-full)
- [A real `E0038`: what dyn-incompatible actually looks like](#a-real-e0038-what-dyn-incompatible-actually-looks-like)
- [RPITIT / `async fn` in traits are not dyn compatible](#rpitit-async-fn-in-traits-are-not-dyn-compatible)
- [Trait upcasting (stable since 1.86)](#trait-upcasting-stable-since-186)

## Static dispatch: generics and `impl Trait`

Covered in depth in `references/generics-and-bounds.md`: a generic parameter or an `impl
Trait` parameter/return is resolved to one concrete type **per call site**, at compile
time, via monomorphization. No indirection, no runtime cost, but every value flowing
through that codepath must be knowable as a single concrete type.

## Dynamic dispatch: `dyn Trait`

`dyn Trait` erases the concrete type behind a **fat pointer**: a data pointer plus a
pointer to a vtable (a per-type table of function pointers, one per trait method). The
method call reads the vtable at runtime to find which function to jump to — that lookup,
and the loss of inlining across it, is the entire cost of dynamic dispatch.

```rust
trait Draw {
    fn draw(&self) -> String;
}

struct Button { label: String }
struct SelectBox { options: Vec<String> }

impl Draw for Button {
    fn draw(&self) -> String { format!("[Button: {}]", self.label) }
}
impl Draw for SelectBox {
    fn draw(&self) -> String { format!("[SelectBox: {:?}]", self.options) }
}

// --- Static dispatch: one concrete T per instantiation, monomorphized ---
// Compiles to a SEPARATE, fully-specialized `render` for every T actually
// used (render::<Button>, render::<SelectBox>), each with the call to
// `draw` inlined -- no vtable, no indirection.
fn render<T: Draw>(item: &T) -> String {
    item.draw()
}

// --- Dynamic dispatch: ONE `render_dyn`, resolved through a vtable ---
// A `&dyn Draw` is a fat pointer: (data pointer, vtable pointer). The
// vtable is looked up at runtime to find which `draw` to call.
fn render_dyn(item: &dyn Draw) -> String {
    item.draw()
}

struct Screen {
    // Heterogeneous collection: impossible with a generic `Vec<T: Draw>`,
    // which can only hold ONE concrete T. `Vec<Box<dyn Draw>>` can mix types.
    components: Vec<Box<dyn Draw>>,
}

impl Screen {
    fn run(&self) {
        for component in self.components.iter() {
            println!("{}", component.draw());
        }
    }
}

fn main() {
    let button = Button { label: String::from("OK") };
    let select = SelectBox { options: vec!["a".into(), "b".into()] };

    println!("{}", render(&button));     // static dispatch, T = Button
    println!("{}", render(&select));     // static dispatch, T = SelectBox
    println!("{}", render_dyn(&button)); // dynamic dispatch, one codepath

    let screen = Screen {
        components: vec![
            Box::new(Button { label: String::from("Cancel") }),
            Box::new(SelectBox { options: vec!["x".into()] }),
        ],
    };
    screen.run();
}
```

The `Screen` struct is the actual reason `dyn Trait` exists: a plain generic `Vec<T:
Draw>` can only ever hold one concrete `T`, so a UI toolkit that needs `Button` and
`SelectBox` side by side in one `Vec` has no monomorphized answer — `Vec<Box<dyn Draw>>`
is the only way to store genuinely different concrete types behind one collection.

## `impl Trait` in return position can only be one concrete type

A function returning `impl Trait` promises callers "some one fixed type that implements
`Trait`", decided once by the function body — not "whichever type I feel like returning
this call." Branching to two different concrete types is a compile error, and the
compiler's own suggested fix is instructive:

```rust
fn make_iter(even: bool) -> impl Iterator<Item = i32> {
    if even {
        (0..10).filter(|x| x % 2 == 0)
    } else {
        0..10 // ERROR: different concrete type than the filter() branch
    }
}
```

```text
error[E0308]: `if` and `else` have incompatible types
 --> src/main.rs:5:9
  |
2 | /     if even {
3 | |         (0..10).filter(|x| x % 2 == 0)
  | |         ------------------------------ expected because of this
4 | |     } else {
5 | |         0..10  // ERROR: different concrete type than the filter() branch
  | |         ^^^^^^ expected `Filter<Range<{integer}>, {closure@...}>`, found `Range<{integer}>`
6 | |     }
  | |_____- `if` and `else` have incompatible types
  |
help: you could change the return type to be a boxed trait object
  |
1 - fn make_iter(even: bool) -> impl Iterator<Item = i32> {
1 + fn make_iter(even: bool) -> Box<dyn Iterator<Item = i32>> {
  |
help: if you change the return type to expect trait objects, box the returned expressions
  |
3 ~         Box::new((0..10).filter(|x| x % 2 == 0))
4 |     } else {
5 ~         Box::new(0..10) // ERROR: different concrete type than the filter() branch
  |
```

That's the general rule in one error: **static dispatch (`impl Trait`) needs one concrete
type; the moment a function might return genuinely different types depending on runtime
control flow, that's a `Box<dyn Trait>` problem, not an `impl Trait` problem.**

## The dyn-compatibility rules, in full

"Object safety" is the old name; the Reference and rustc's own diagnostics now say **dyn
compatible** / **not dyn compatible**. A trait is dyn compatible only if *all* of the
following hold:

1. **All of its supertraits are also dyn compatible.**
2. **`Sized` is not a supertrait** — i.e. the trait does not require `Self: Sized`.
3. **No associated constants.**
4. **No associated types with their own generic parameters.**
5. **Every associated function is either dispatchable or explicitly opted out.**
   - **Dispatchable** methods must: have no type parameters (lifetime parameters are
     fine); not use `Self` anywhere except as the receiver's type; have a receiver of
     exactly `&self`, `&mut self`, `Box<Self>`, `Rc<Self>`, `Arc<Self>`, or `Pin<P>`
     wrapping one of those; not be `async fn`; not return `impl Trait` in return position;
     and not carry a `where Self: Sized` bound.
   - Anything that fails those requirements (a `Self`-returning method, a generic method,
     an associated function with no receiver at all) must be **explicitly excluded** from
     the vtable with a `where Self: Sized` bound — which only types that are `Sized` (i.e.
     never a bare `dyn Trait`, which is unsized) can ever call.
6. **`AsyncFn`, `AsyncFnMut`, and `AsyncFnOnce` are never dyn compatible**, full stop.

```rust
use std::rc::Rc;
use std::sync::Arc;
use std::pin::Pin;

// Every method here IS dispatchable -- this trait is dyn compatible.
trait TraitMethods {
    fn by_ref(&self) {}
    fn by_ref_mut(&mut self) {}
    fn by_box(self: Box<Self>) {}
    fn by_rc(self: Rc<Self>) {}
    fn by_arc(self: Arc<Self>) {}
    fn by_pin(self: Pin<&Self>) {}
    fn with_lifetime<'a>(&'a self) {}       // lifetime params are fine
    fn nested_pin(self: Pin<Arc<Self>>) {}
}
```

## A real `E0038`: what dyn-incompatible actually looks like

```rust
// This trait is NOT dyn compatible: `new` has no receiver, and `clone_it`
// returns `Self`, which has an unknown size once the concrete type is erased.
trait Factory {
    fn new() -> Self;
    fn clone_it(&self) -> Self;
}

struct Widget;
impl Factory for Widget {
    fn new() -> Self { Widget }
    fn clone_it(&self) -> Self { Widget }
}

fn main() {
    let items: Vec<Box<dyn Factory>> = Vec::new();
    println!("{}", items.len());
}
```

```text
error[E0038]: the trait `Factory` is not dyn compatible
  --> src/main.rs:15:28
   |
15 |     let items: Vec<Box<dyn Factory>> = Vec::new();
   |                            ^^^^^^^ `Factory` is not dyn compatible
   |
note: for a trait to be dyn compatible it needs to allow building a vtable
      for more information, visit <https://doc.rust-lang.org/reference/items/traits.html#dyn-compatibility>
  --> src/main.rs:4:8
   |
 3 | trait Factory {
   |       ------- this trait is not dyn compatible...
 4 |     fn new() -> Self;
   |        ^^^ ...because associated function `new` has no `self` parameter
 5 |     fn clone_it(&self) -> Self;
   |                           ^^^^ ...because method `clone_it` references the `Self` type in its return type
   = help: consider moving `clone_it` to another trait
   = help: only type `Widget` implements `Factory`; consider using it directly instead.
help: consider turning `new` into a method by giving it a `&self` argument
   |
 4 |     fn new(&self) -> Self;
   |            +++++
help: alternatively, consider constraining `new` so it does not apply to trait objects
   |
 4 |     fn new() -> Self where Self: Sized;
   |                      +++++++++++++++++
```

Notice the error fires **at the `Box<dyn Factory>` use site**, not at the trait
definition — you can define and even fully implement a dyn-incompatible trait with zero
complaints; the incompatibility only surfaces the moment something tries to build a
trait object from it. The compiler's own suggested fix — add `where Self: Sized` to the
offending associated function — is usually the right one when that method genuinely needs
to return `Self` or take no receiver, and you're fine losing it from the vtable.

## RPITIT / `async fn` in traits are not dyn compatible

Return-position `impl Trait` in traits (RPITIT) and `async fn` in traits (which desugars
to RPITIT returning a `Future`) have been stable since **Rust 1.75** (Dec 2023). Both are
convenient for static-dispatch call sites and both make the trait dyn-incompatible, for
the same structural reason as rule 5 above: an opaque return type has no single knowable
size once `Self` is erased.

```rust
trait Repository {
    // Return-position impl Trait in a trait: desugars to a hidden
    // associated type, which makes the trait NOT dyn compatible.
    fn all(&self) -> impl Iterator<Item = i32>;
}

struct InMemory(Vec<i32>);
impl Repository for InMemory {
    fn all(&self) -> impl Iterator<Item = i32> {
        self.0.clone().into_iter()
    }
}

fn main() {
    let repo = InMemory(vec![1, 2, 3]);
    let items: Box<dyn Repository> = Box::new(repo); // ERROR
    let _ = items;
}
```

```text
error[E0038]: the trait `Repository` is not dyn compatible
  --> src/main.rs:17:24
   |
17 |     let items: Box<dyn Repository> = Box::new(repo); // ERROR
   |                        ^^^^^^^^^^ `Repository` is not dyn compatible
   |
note: for a trait to be dyn compatible it needs to allow building a vtable
  --> src/main.rs:5:22
   |
 1 | trait Repository {
   |       ---------- this trait is not dyn compatible...
 5 |     fn all(&self) -> impl Iterator<Item = i32>;
   |                      ^^^^^^^^^^^^^^^^^^^^^^^^^ ...because method `all` references an `impl Trait` type in its return type
   = help: consider moving `all` to another trait
   = help: only type `InMemory` implements `Repository`; consider using it directly instead.
```

If you need both an ergonomic `async fn`/RPITIT trait **and** dyn dispatch (a plugin
registry of async handlers, for example), the standard answers are: box the future
manually (`fn all(&self) -> Pin<Box<dyn Iterator<Item = i32>>>`), or reach for the
[`async-trait`](https://docs.rs/async-trait) crate, which does the same boxing via a
macro. Both cost an allocation per call that the native `async fn` avoids — that's the
actual tradeoff, not a missing language feature.

## Trait upcasting (stable since 1.86)

Stable since **Rust 1.86.0** (2025-04-03): a `&dyn Sub` coerces directly to `&dyn Super`
(and the same for `Box`, `Rc`, `Arc`, and raw pointers) whenever `Sub: Super`, with no
hand-written `as_super(&self) -> &dyn Super` boilerplate.

```rust
trait Super {
    fn super_method(&self) -> &'static str { "super" }
}

trait Sub: Super {
    fn sub_method(&self) -> &'static str { "sub" }
}

struct Thing;
impl Super for Thing {}
impl Sub for Thing {}

fn take_super(s: &dyn Super) -> &'static str {
    s.super_method()
}

fn main() {
    let thing = Thing;
    let sub_obj: &dyn Sub = &thing;
    // Upcast &dyn Sub -> &dyn Super directly (no helper method needed).
    let super_obj: &dyn Super = sub_obj;
    println!("{}", super_obj.super_method());
    println!("{}", take_super(sub_obj)); // implicit upcast at the call site
    println!("{}", sub_obj.sub_method());
}
```

This is especially useful combined with `dyn Any::downcast_ref` — you can upcast a `dyn
Trait` object to `dyn Any` to attempt a downcast without the trait itself needing an
`as_any(&self) -> &dyn Any` method, a pattern that was mandatory before 1.86.

## See also

- `references/generics-and-bounds.md` — monomorphization, the mechanism static dispatch
  relies on
- `references/trait-basics.md` — supertraits (rule 1 above: all supertraits must also be
  dyn compatible)
- `references/orphan-rule-and-coherence.md` — coherence is a *compile-time*, whole-program
  concern; dyn compatibility is a *per-trait* concern about whether a vtable can exist —
  don't conflate the two even though both gate what `impl`/`dyn` combinations compile
