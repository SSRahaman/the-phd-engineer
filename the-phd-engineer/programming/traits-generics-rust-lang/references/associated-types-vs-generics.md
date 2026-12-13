# Associated types vs. generic type parameters

Source of truth: [The Book ch20.2 "Advanced Traits" — Associated Types](https://doc.rust-lang.org/book/ch20-02-advanced-traits.html),
[Reference: Associated Items](https://doc.rust-lang.org/reference/items/associated-items.html).
Examples verified against `rustc 1.97.1` (stable, edition 2024).

## The question this answers

A trait needs to talk about "some type the implementor picks" in its method signatures.
Rust gives you two ways to say that, and picking the wrong one is a real API-design
mistake, not just a style choice:

```rust
// Option A: associated type -- ONE placeholder type per implementation.
trait ContainerAssoc {
    type Item;
    fn get(&self, i: usize) -> Option<&Self::Item>;
}

// Option B: generic type parameter -- the trait itself is parameterized.
trait ContainerGeneric<Item> {
    fn get(&self, i: usize) -> Option<&Item>;
}
```

Both compile. They mean different things.

## Associated types: exactly one implementation per type

`std::iter::Iterator` is the standard example, and it uses an associated type on purpose:

```rust
pub trait Iterator {
    type Item;
    fn next(&mut self) -> Option<Self::Item>;
}
```

```rust
struct Counter {
    count: u32,
}

impl Counter {
    fn new() -> Counter {
        Counter { count: 0 }
    }
}

impl Iterator for Counter {
    type Item = u32;

    fn next(&mut self) -> Option<Self::Item> {
        if self.count < 5 {
            self.count += 1;
            Some(self.count)
        } else {
            None
        }
    }
}

struct Grid {
    cells: Vec<i32>,
}

impl ContainerAssoc for Grid {
    type Item = i32;
    fn get(&self, i: usize) -> Option<&i32> {
        self.cells.get(i)
    }
}

trait ContainerAssoc {
    type Item;
    fn get(&self, i: usize) -> Option<&Self::Item>;
}

fn main() {
    let sum: u32 = Counter::new()
        .zip(Counter::new().skip(1))
        .map(|(a, b)| a * b)
        .filter(|x| x % 3 == 0)
        .sum();
    println!("sum = {sum}");

    let grid = Grid { cells: vec![1, 2, 3] };
    println!("grid.get(1) = {:?}", grid.get(1));
}
```

`impl Iterator for Counter` may only ever specify `type Item = ...` **once**. That single
fact is what makes `Counter::next()` callable with no type annotation anywhere, and it's
why every combinator in `std::iter` (`.map`, `.zip`, `.filter`, `.sum`) can name `Item`
via `Self::Item` without a turbofish in sight.

## Why not a generic parameter instead?

If `Iterator` had been declared `trait Iterator<T> { fn next(&mut self) -> Option<T>; }`,
a single type could implement it **more than once** with different `T`s — e.g. both
`Iterator<String> for Counter` and `Iterator<u32> for Counter` could coexist. That
flexibility sounds nice until you have to *call* `next()`: the compiler can no longer
infer which `Item` you mean from `Counter` alone, so every call site now needs a
disambiguating type annotation. Associated types trade that flexibility for ergonomics:
one implementation, one meaningfully-named type, zero annotations at call sites.

**Decision rule:** reach for an associated type when a type has exactly one natural
"whatever" for the trait (an iterator has one element type; a container has one element
type). Reach for a generic type *parameter* on the trait when a type legitimately needs
the trait implemented multiple ways for different type arguments — `From<T>` is the
standard-library example: a single type can meaningfully implement `From<u8>`,
`From<String>`, and `From<MyOtherType>` all at once, and callers always know which one
they want from the argument they pass in.

## Default type parameters and operator overloading

A generic type parameter *on a trait* can have a default, using the same `= Type` syntax
as a struct field default would if Rust had those. `std::ops::Add` is declared:

```rust
trait Add<Rhs = Self> {
    type Output;
    fn add(self, rhs: Rhs) -> Self::Output;
}
```

`Rhs = Self` means `impl Add for Point` is shorthand for `impl Add<Point> for Point` — the
common case (adding two values of the same type) needs no extra annotation:

```rust
use std::ops::Add;

#[derive(Debug, Copy, Clone, PartialEq)]
struct Point {
    x: i32,
    y: i32,
}

impl Add for Point {
    type Output = Point;
    fn add(self, other: Point) -> Point {
        Point { x: self.x + other.x, y: self.y + other.y }
    }
}

// Overriding the default: Millimeters + Meters (two DIFFERENT types).
struct Millimeters(u32);
struct Meters(u32);

impl Add<Meters> for Millimeters {
    type Output = Millimeters;
    fn add(self, other: Meters) -> Millimeters {
        Millimeters(self.0 + other.0 * 1000)
    }
}

fn main() {
    assert_eq!(
        Point { x: 1, y: 0 } + Point { x: 2, y: 3 },
        Point { x: 3, y: 3 }
    );
    let total = Millimeters(500) + Meters(1);
    println!("{} mm", total.0);
}
```

Default type parameters exist for exactly two reasons, both worth remembering when you
design your own traits:

1. **Extending a trait without breaking existing callers.** Adding a defaulted parameter
   to a trait that previously had none is source-compatible — every existing `impl Trait
   for X` still type-checks under the implied default.
2. **Letting the common case skip an annotation** while still allowing the uncommon case
   (`Millimeters + Meters`) to opt in explicitly by naming the parameter.

Note the interaction with associated types: `Add` has *both* a defaulted generic
parameter (`Rhs`, "what can be added") and an associated type (`Output`, "the one result
type of adding *this* `Rhs` to `Self`"). That combination — generic parameter for "which
of several inputs," associated type for "the single output that follows from it" — is a
common and reusable pattern, not unique to `Add`.

## See also

- `references/trait-basics.md` — supertraits and default *methods* (not defaults on type
  parameters)
- `references/generics-and-bounds.md` — generic parameters on functions/structs, `where`
- `references/dispatch-and-dyn-compatibility.md` — a trait with generics on its *methods*
  (as opposed to on the trait itself) is not dyn compatible; associated types have their
  own, different dyn-compatibility rule (no associated type may itself be generic)
