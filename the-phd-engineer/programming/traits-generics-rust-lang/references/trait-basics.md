# Trait basics — defining, implementing, default methods, supertraits, disambiguation

Source of truth: [The Book ch10.2 "Traits: Defining Shared Behavior"](https://doc.rust-lang.org/book/ch10-02-traits.html),
[ch20.2 "Advanced Traits"](https://doc.rust-lang.org/book/ch20-02-advanced-traits.html),
[Reference: Traits](https://doc.rust-lang.org/reference/items/traits.html). All examples
on this page are verified against `rustc 1.97.1` (stable, edition 2024).

## Defining and implementing a trait

A trait is a named set of method signatures — Rust's equivalent of an interface, with two
differences that matter in practice: methods can ship a **default body**, and a type can
implement any number of traits with no "one base class" restriction.

```rust
pub trait Summary {
    fn summarize(&self) -> String;
}
```

`impl TraitName for TypeName` provides the method bodies:

```rust
pub struct NewsArticle {
    pub headline: String,
    pub author: String,
    pub location: String,
}

impl Summary for NewsArticle {
    fn summarize(&self) -> String {
        format!("{}, by {} ({})", self.headline, self.author, self.location)
    }
}
```

One hard restriction governs *where* that `impl` block is allowed to live at all: the
**orphan rule** — either the trait or the type must be local to the crate doing the
`impl`. `references/orphan-rule-and-coherence.md` covers this in full; it's the single
most-hit compile error in this whole subject area (`E0117`), so don't skip it.

## Default methods

A trait method can provide a body in the trait definition itself. Implementors either use
it as-is or override it:

```rust
trait Summary {
    fn summarize_author(&self) -> String;

    // Default method: calls another (required) trait method.
    fn summarize(&self) -> String {
        format!("(Read more from {}...)", self.summarize_author())
    }
}

struct Tweet {
    username: String,
    content: String,
}

impl Summary for Tweet {
    fn summarize_author(&self) -> String {
        format!("@{}", self.username)
    }
    // summarize() not overridden -> uses the default.
}

struct Article {
    headline: String,
    author: String,
}

impl Summary for Article {
    fn summarize_author(&self) -> String {
        self.author.clone()
    }
    // Override the default entirely.
    fn summarize(&self) -> String {
        format!("{}, by {}", self.headline, self.author)
    }
}

fn main() {
    let tweet = Tweet {
        username: String::from("rustlang"),
        content: String::from("edition 2024 is out"),
    };
    let article = Article {
        headline: String::from("Rust 1.97 released"),
        author: String::from("The Rust Team"),
    };
    println!("{}: {}", tweet.summarize(), tweet.content);
    println!("{}", article.summarize());
}
```

```text
(Read more from @rustlang...): edition 2024 is out
Rust 1.97 released, by The Rust Team
```

Two things trip people up, both worth internalizing up front:

- **Default methods can call other (required) methods of the same trait**, even ones with
  no default (`summarize_author` above has no body — `Tweet` and `Article` must supply
  one). This is the standard way to build a trait where implementors write one small
  method and the trait derives everything else from it.
- **You cannot call a default implementation from an overriding implementation of the same
  method.** There is no `super.summarize()` equivalent. If you need to reuse the default
  body's logic, factor it into a separate method (often on a supertrait, or as a free
  function) that both the default and the override call.

## Supertraits

A trait can require that implementors *also* implement another trait — a **supertrait**.
Syntax mirrors a generic trait bound, but on `Self`:

```rust
use std::fmt;

// `OutlinePrint` requires `Display` -- `Display` is a supertrait.
trait OutlinePrint: fmt::Display {
    fn outline_print(&self) {
        let output = self.to_string(); // available because Self: Display
        let len = output.len();
        println!("{}", "*".repeat(len + 4));
        println!("*{}*", " ".repeat(len + 2));
        println!("* {output} *");
        println!("*{}*", " ".repeat(len + 2));
        println!("{}", "*".repeat(len + 4));
    }
}

struct Point {
    x: i32,
    y: i32,
}

impl OutlinePrint for Point {}

impl fmt::Display for Point {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "({}, {})", self.x, self.y)
    }
}

fn main() {
    let p = Point { x: 1, y: 3 };
    p.outline_print();
}
```

```text
**********
*        *
* (1, 3) *
*        *
**********
```

If you implement `OutlinePrint` for a type that does **not** implement `Display`, you get
a real, specific error at the `impl` site, not inside the method body:

```text
error[E0277]: `Point` doesn't implement `std::fmt::Display`
  --> src/main.rs:20:23
   |
20 | impl OutlinePrint for Point {}
   |                       ^^^^^ the trait `std::fmt::Display` is not implemented for `Point`
```

Two coherence-adjacent rules about supertraits, straight from the Reference:

- It is an error for a trait to be its own supertrait (including transitively).
- **All supertraits of a `dyn`-compatible trait must themselves be dyn compatible.** A
  perfectly reasonable trait can become un-`Box<dyn ...>`-able purely because you added a
  supertrait that isn't dyn compatible — see `references/dispatch-and-dyn-compatibility.md`.

Anywhere a generic or trait object is bounded by a subtrait, it automatically has access
to the supertrait's associated items — you don't need a second `T: Display` bound if
`T: OutlinePrint` already implies it.

## Disambiguating colliding method names

Rust lets a type implement two traits that both define a method with the same name — and
lets the type have its own inherent method of that name too. Nothing conflicts at
definition time; disambiguation only matters at the *call site*.

```rust
trait Pilot {
    fn fly(&self) -> String;
}

trait Wizard {
    fn fly(&self) -> String;
}

struct Human;

impl Pilot for Human {
    fn fly(&self) -> String {
        String::from("This is your captain speaking.")
    }
}

impl Wizard for Human {
    fn fly(&self) -> String {
        String::from("Up!")
    }
}

impl Human {
    fn fly(&self) -> String {
        String::from("*waving arms furiously*")
    }
}

trait Animal {
    fn baby_name() -> String;
}

struct Dog;

impl Dog {
    fn baby_name() -> String {
        String::from("Spot")
    }
}

impl Animal for Dog {
    fn baby_name() -> String {
        String::from("puppy")
    }
}

fn main() {
    let person = Human;
    // Methods (have `self`): disambiguate with `Trait::method(&receiver)`.
    println!("{}", Pilot::fly(&person));
    println!("{}", Wizard::fly(&person));
    println!("{}", person.fly()); // inherent method wins by default

    // Associated functions (no `self`): inherent fn shadows the trait fn,
    // so `Dog::baby_name()` alone reaches the inherent one, not Animal's.
    println!("A baby dog is called a {}", Dog::baby_name());
    // Fully qualified syntax reaches the trait's version instead:
    println!("A baby dog is called a {}", <Dog as Animal>::baby_name());
}
```

```text
This is your captain speaking.
Up!
*waving arms furiously*
A baby dog is called a Spot
A baby dog is called a puppy
```

Rules of thumb:

- When the call has a receiver (`.fly()`/`Trait::fly(&x)`), Rust can usually infer which
  impl you mean from the receiver's type, and plain `x.fly()` always prefers the **inherent
  method** over any trait method of the same name.
- When there's no receiver (associated functions like `Dog::baby_name()`), Rust has
  nothing to disambiguate on, so it silently resolves to the inherent function if one
  exists. To force the trait's version, use **fully qualified syntax**:
  `<Type as Trait>::function(args...)`. This is the general form; drop the `<Type as
  Trait>::` down to `Trait::` when there's no ambiguity about the type, and drop to bare
  `x.method()` when there's no ambiguity about the trait.

## See also

- `references/generics-and-bounds.md` — using a trait as a bound instead of implementing it
- `references/associated-types-vs-generics.md` — traits with a `type` member, not just `fn`
- `references/dispatch-and-dyn-compatibility.md` — turning a trait into a `dyn Trait` object
- `references/orphan-rule-and-coherence.md` — where you're allowed to write the `impl` at all
