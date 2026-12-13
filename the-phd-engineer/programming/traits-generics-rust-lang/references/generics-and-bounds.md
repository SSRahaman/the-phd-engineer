# Generics and bounds — functions, structs, methods, `where`, const generics, monomorphization

Source of truth: [The Book ch10.1 "Generic Data Types"](https://doc.rust-lang.org/book/ch10-01-syntax.html),
[ch10.2 "Traits: Defining Shared Behavior"](https://doc.rust-lang.org/book/ch10-02-traits.html)
(trait-bound syntax), [Reference: Generic parameters](https://doc.rust-lang.org/reference/items/generics.html).
Examples verified against `rustc 1.97.1` (stable, edition 2024).

## Generics in functions, structs, and methods

A generic parameter is declared in `<>` right after the item name, using short
UpperCamelCase names by convention (`T` for "type" is the default choice):

```rust
fn largest<T: PartialOrd + Copy>(list: &[T]) -> T {
    let mut largest = list[0];
    for &item in list {
        if item > largest {
            largest = item;
        }
    }
    largest
}

fn main() {
    let numbers = vec![34, 50, 25, 100, 65];
    println!("largest i32 = {}", largest(&numbers));

    let chars = vec!['y', 'm', 'a', 'q'];
    println!("largest char = {}", largest(&chars));
}
```

`T` needs `PartialOrd` to support `>` and `Copy` to move elements out of the slice by
value — without those bounds this simply doesn't compile; generics in Rust are **not**
duck-typed the way C++ templates are, the compiler checks the *unspecialized* body against
only what the bounds promise.

Structs, enums, and their methods take generics the same way:

```rust
struct Point<T> {
    x: T,
    y: T,
}

impl<T> Point<T> {
    fn x(&self) -> &T {
        &self.x
    }
}

// A method available ONLY on Point<f32> -- an inherent impl on one concrete
// instantiation, not on every Point<T>.
impl Point<f32> {
    fn distance_from_origin(&self) -> f32 {
        (self.x.powi(2) + self.y.powi(2)).sqrt()
    }
}

// Struct with two independent type parameters.
struct PointXY<X1, Y1> {
    x: X1,
    y: Y1,
}

impl<X1, Y1> PointXY<X1, Y1> {
    // The method introduces its OWN generics (X2, Y2), separate from the
    // struct's (X1, Y1).
    fn mixup<X2, Y2>(self, other: PointXY<X2, Y2>) -> PointXY<X1, Y2> {
        PointXY { x: self.x, y: other.y }
    }
}

fn main() {
    let p = Point { x: 3.0, y: 4.0 };
    println!("p.x() = {}, distance = {}", p.x(), p.distance_from_origin());

    let p1 = PointXY { x: 5, y: 10.4 };
    let p2 = PointXY { x: "Hello", y: 'c' };
    let p3 = p1.mixup(p2);
    println!("p3.x = {}, p3.y = {}", p3.x, p3.y); // p3.x = 5, p3.y = c
}
```

The generic parameter list on `impl<T> Point<T>` must be declared **after** `impl` —
that's what tells the compiler `T` is a placeholder and not, say, a real type alias named
`T` already in scope. `Point<T>` with a single `T` forces both fields to the same
concrete type; use `Point<X1, Y1>` (two independent parameters) the moment fields may
legitimately differ, as in `PointXY` above.

## Trait bounds: `impl Trait` sugar vs. explicit `<T: Trait>`

Taking "any type that implements a trait" as a parameter has two equivalent spellings.
(`Summary` here is the same minimal trait from `references/trait-basics.md` — repeated
inline so this block stands alone.)

```rust
trait Summary {
    fn summarize(&self) -> String;
}

// Sugar -- reads best for a single, simple bound.
pub fn notify(item: &impl Summary) {
    println!("Breaking news! {}", item.summarize());
}

// Desugared -- identical meaning, but names the type parameter.
pub fn notify_explicit<T: Summary>(item: &T) {
    println!("Breaking news! {}", item.summarize());
}
```

They are not always interchangeable: `impl Trait` params are each an independent,
unnameable type, so two `&impl Summary` parameters may be *different* concrete types.
`fn f<T: Summary>(a: &T, b: &T)` forces `a` and `b` to be the **same** concrete type. Reach
for explicit generics the moment you need that correlation, or need to name `T` to use it
elsewhere in the signature (e.g. a return type, or a second bound that relates `T` to
another parameter).

Multiple bounds stack with `+`, on both spellings:

```rust
use std::fmt::Display;

trait Summary {
    fn summarize(&self) -> String;
}

pub fn notify(item: &(impl Summary + Display)) { /* ... */ }
pub fn notify_explicit<T: Summary + Display>(item: &T) { /* ... */ }
```

## `where` clauses

Once a signature has more than one or two bounds, move them into a trailing `where` clause
— purely readability, identical semantics:

```rust
use std::fmt::{Debug, Display};

// Cramped:
fn some_function<T: Display + Clone, U: Clone + Debug>(t: &T, u: &U) -> i32 { 0 }

// Same signature, `where` form:
fn summarize_pair<T, U>(t: &T, u: &U) -> String
where
    T: Display + Clone,
    U: Debug + Clone,
{
    format!("{t} / {u:?}")
}

fn main() {
    println!("{}", summarize_pair(&42, &"hi"));
}
```

`where` is also the *only* syntax for bounds that aren't "a single generic parameter
implements a trait" — bounding an associated type (`T::Item: Copy`), a higher-ranked
lifetime bound (`for<'a> T: Trait<'a>`), or a bound on a concrete, non-parameter type
(`String: PartialEq<T>`) all require `where`.

## Const generics

A generic parameter can be a compile-time constant value, not just a type — `const N:
usize` and friends. Only integers, `char`, and `bool` are allowed as const-parameter
types.

```rust
fn sum_array<const N: usize>(arr: [i32; N]) -> i32 {
    arr.iter().sum()
}

struct Buffer<const N: usize> {
    data: [u8; N],
}

impl<const N: usize> Buffer<N> {
    fn new() -> Self {
        Buffer { data: [0; N] }
    }
    fn len(&self) -> usize {
        N
    }
    fn get(&self, i: usize) -> u8 {
        self.data[i]
    }
}

fn main() {
    let total = sum_array([1, 2, 3, 4, 5]); // N inferred as 5
    println!("sum = {total}");

    let buf: Buffer<16> = Buffer::new();
    println!("buffer len = {}, buf[0] = {}", buf.len(), buf.get(0));
}
```

Practical rules that differ from type/lifetime parameters:

- An **unused** const parameter is fine (`struct Foo<const N: usize>;` compiles); an
  unused type or lifetime parameter is a hard error on a struct.
- A const parameter used inside an array-repeat expression or array type must stand alone
  — `[u8; N + 1]` is rejected; wrap it in a block, `[u8; { N + 1 }]`, to force it to
  evaluate as a const expression.
- Const arguments at a call site must be a literal (`f::<5>()`), a single-segment path
  (`f::<SOME_CONST>()`), a block expression (`f::<{ 1 + 2 }>()`), or `_` to let inference
  fill it in.
- The compiler does **not** attempt exhaustiveness checking across const values — e.g.
  implementing a trait for both `Foo<true>` and `Foo<false>` does not make the compiler
  treat every `Foo<B>` for generic `B` as covered.

## Monomorphization: why generics are free

Generics cost nothing at runtime because the compiler doesn't compile "generic code" at
all — it compiles one fully concrete version per instantiation, a process called
**monomorphization**. The canonical illustration from The Book: this ordinary-looking
code —

```rust
let integer = Some(5);
let float = Some(5.0);
```

— is compiled roughly as if you had hand-written two non-generic enums and used each
directly:

```rust
enum Option_i32 {
    Some(i32),
    None,
}
enum Option_f64 {
    Some(f64),
    None,
}

fn main() {
    let integer = Option_i32::Some(5);
    let float = Option_f64::Some(5.0);
}
```

Every call site of `largest::<T>` above with a *new* concrete `T` causes the compiler to
stamp out a fresh, fully specialized `largest` for that `T`, with every method call
resolved and often inlined at compile time — there is no vtable, no runtime type check,
no indirection. The trade is compile time and binary size: a generic function used with
twenty different types produces roughly twenty copies of its machine code. If you want to
*see* this for a specific function, the standard way is `cargo asm` or pasting the
function into [Compiler Explorer](https://godbolt.org/) with `--crate-type=lib -O` and
diffing the emitted symbols per instantiation — that's an empirical exercise for your own
code, not something this skill can assert generically.

## See also

- `references/associated-types-vs-generics.md` — when a generic parameter on a *trait*
  (rather than a function) is the wrong tool
- `references/dispatch-and-dyn-compatibility.md` — the `dyn Trait` alternative when you
  can't monomorphize (heterogeneous collections)
- `references/orphan-rule-and-coherence.md` — `#[fundamental]` and coverage rules that
  specifically involve generic parameters in `impl` headers
