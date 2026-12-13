# References, borrowing, aliasing, and slices

## Contents
- What a reference is, precisely
- The exclusivity rule (and the rule people forget)
- Why exclusivity exists beyond "no data races"
- Mutable references: the restriction and why it's scoped, not lexical
- Two-phase borrows: the case that looks illegal but isn't
- Dangling references: how the compiler actually catches them
- Disjoint closure captures (2021 edition+)
- Slices: `&str` and `&[T]`
- Splitting a mutable slice/struct safely
- Pitfall table

## What a reference is, precisely

A reference is "like a pointer in that it's an address we can follow to access data stored
at that address that is owned by some other variable," per *The Book* — but unlike a raw
pointer, a Rust reference is **guaranteed to point to a valid value of a particular type
for the life of that reference.** That guarantee is the entire value proposition; it's
what the borrow checker exists to prove at compile time, for free, with no runtime tag or
null check.

**Borrowing** is the act of creating a reference. The metaphor is literal: you don't own
the value, and you're expected to give it back (i.e., the reference's scope ends) without
having permanently altered who owns it.

```rust
fn main() {
    let s1 = String::from("hello");
    let len = calculate_length(&s1);       // borrow, don't move
    println!("The length of '{s1}' is {len}."); // s1 still valid here
}

fn calculate_length(s: &String) -> usize {
    s.len()
} // s goes out of scope, but it doesn't own the String, so nothing is dropped
```

The `&` operator creates the reference; because it doesn't own the value, the value isn't
dropped when the reference goes out of scope — only the pointer itself disappears.

## The exclusivity rule

Two rules, and the second is stated so plainly it's easy to underweight:

1. At any given time, you can have **either** one mutable reference **or** any number of
   immutable references.
2. References must always be valid (no dangling).

Rule 1 is not "no two `&mut` at once" — it's "not both `&mut` and `&` at once, and not
two `&mut` at once." Any number of `&T` can coexist because none of them can write, so
none can observe another reader's in-progress mutation — there's nothing to race on. The
instant a `&mut T` exists, every other reference (read or write) to that location must be
gone.

```rust
let mut s = String::from("hello");
let r1 = &mut s;
let r2 = &mut s;               // error[E0499]: cannot borrow `s` as mutable more than once
println!("{r1}, {r2}");
```

```
error[E0499]: cannot borrow `s` as mutable more than once at a time
 --> src/main.rs:5:14
  |
4 |     let r1 = &mut s;
  |              ------ first mutable borrow occurs here
5 |     let r2 = &mut s;
  |              ^^^^^^ second mutable borrow occurs here
6 |
7 |     println!("{r1}, {r2}");
  |                -- first borrow later used here
```

## Why exclusivity exists beyond "no data races"

The data-race framing is the one everyone hears first, and it's correct as far as it goes
— per *The Book*, a data race needs (1) two-plus pointers accessing the same data
simultaneously, (2) at least one writing, (3) no synchronization, and Rust's compile-time
rejection of concurrent `&mut` aliasing removes condition (1)/(2) from ever coexisting.
But the rule earns its keep even in **single-threaded** code, for two further reasons
worth knowing when you're explaining *why* the checker is this strict:

**1. It prevents iterator/reference invalidation**, not just races. The Rustonomicon's
classic example:

```rust
let mut data = vec![1, 2, 3];
let x = &data[0];
data.push(4);        // error[E0502]: cannot borrow `data` as mutable because it is
                      // also borrowed as immutable — even though this is single-threaded
println!("{x}");     // x could now point at freed memory if this were allowed to compile
```

A naive "scope-based" check would accept this — `x` is still in scope when it's printed.
The bug is subtler: `Vec::push` can trigger a reallocation that moves the backing buffer,
which would leave `x` dangling even though its *lexical* scope looks fine. The borrow
checker rejects `data.push(4)` here because `x`, a live `&data[0]`, is still an
outstanding shared borrow of `data`, and `push` needs `&mut data`. This is the same
exclusivity rule, just applied to "reading while a container might reallocate" rather than
"reading while another thread writes."

**2. It licenses compiler optimizations that would be unsound in most other languages.**
Per the Rustonomicon: because the compiler *knows* a `&mut T` cannot be aliased for the
duration of its lifetime, and a `&T` cannot coexist with any `&mut T` to the same data, the
optimizer can keep values in registers instead of re-reading memory, eliminate redundant
reads/writes, and reorder memory accesses — transformations that are only sound if nothing
else could be observing or mutating that memory in between. "The key thing to remember
about alias analysis is that writes are the primary hazard for optimizations" — it's
specifically the possibility of an unseen write that blocks these optimizations in C/C++,
and Rust's exclusivity rule rules that possibility out statically.

## Mutable references: the restriction and why it's scoped, not lexical

Mixing a mutable and an immutable reference is the same violation from the other
direction:

```rust
let mut s = String::from("hello");
let r1 = &s;
let r2 = &s;
let r3 = &mut s; // error[E0502]: cannot borrow `s` as mutable because it is also borrowed as immutable
println!("{r1}, {r2}, and {r3}");
```

```
error[E0502]: cannot borrow `s` as mutable because it is also borrowed as immutable
 --> src/main.rs:6:14
  |
4 |     let r1 = &s;
  |              -- immutable borrow occurs here
5 |     let r2 = &s;
  |              -- immutable borrow occurs here
6 |     let r3 = &mut s;
  |              ^^^^^^ mutable borrow occurs here
7 |
8 |     println!("{r1}, {r2}, and {r3}");
  |                -- immutable borrow later used here
```

But this compiles fine:

```rust
let mut s = String::from("hello");
let r1 = &s;
let r2 = &s;
println!("{r1} and {r2}"); // r1, r2's last use is right here
let r3 = &mut s;           // fine — r1 and r2 are no longer "live"
println!("{r3}");
```

This is **non-lexical lifetimes (NLL)**, the default borrow-check model since the 2018
edition: a reference's scope runs from where it's created to its **last use**, not to the
closing brace of its enclosing block. The compiler does real liveness analysis, not naive
bracket-matching — that's why moving the `println!` earlier is enough to make `r3` legal
without wrapping `r1`/`r2` in an explicit `{ }` block (which was the pre-NLL workaround,
and still works if you prefer the visual scoping):

```rust
let mut s = String::from("hello");
{
    let r1 = &mut s;
    // use r1
} // r1's scope ends here
let r2 = &mut s; // fine — r1 is gone
```

## Two-phase borrows: the case that looks illegal but isn't

```rust
let mut vec = Vec::new();
vec.push(vec.len()); // this compiles — but why isn't `vec` borrowed twice?
```

`vec.push(...)` desugars to a call that needs `&mut vec` for the receiver, and
`vec.len()` needs `&vec` as an argument evaluated before the call happens — naively, that's
an overlapping `&mut` and `&` on the same value. **Two-phase borrows** are what make this
legal: a `&mut` borrow starts in a "reserved" state (which behaves like a shared borrow —
other reads are still allowed) and only becomes an active exclusive borrow at the point it
is first *used* (mutated through). The desugaring is roughly:

```text
tmp0 = &mut vec;        // reservation starts — acts like a shared borrow for now
tmp1 = &vec;            // fine: only a reservation is outstanding, not an active &mut
tmp2 = Vec::len(tmp1);
Vec::push(tmp0, tmp2);  // tmp0 is *activated* here — this is its first real use
```

You don't write or think about this desugaring day to day, but it's worth knowing it
exists: it's the mechanism that lets "the receiver of a `&mut self` method reads itself
via another argument" patterns Just Work, and it's specifically why `vec.push(vec.len())`
is not a hand-wavy exception to the exclusivity rule — it's the same rule, with a
reservation phase before activation.

## Dangling references: how the compiler actually catches them

```rust
fn dangle() -> &String {
    let s = String::from("hello");
    &s
} // s is dropped here — the returned reference would point to freed memory
```

```
error[E0106]: missing lifetime specifier
 --> src/main.rs:5:16
  |
5 | fn dangle() -> &String {
  |                ^ expected named lifetime parameter
  |
  = help: this function's return type contains a borrowed value, but there is no value for it to be borrowed from
help: consider using the `'static` lifetime, but this is uncommon unless you're returning a borrowed value from a `const` or a `static`
  |
5 | fn dangle() -> &'static String {
  |                 +++++++
help: instead, you are more likely to want to return an owned value
  |
5 - fn dangle() -> &String {
5 + fn dangle() -> String {
  |
```

Current rustc (1.97.1) appends both of those `help:` suggestions automatically — the
second one is usually the one you want; the `'static` suggestion is rarely correct for a
value that's freshly allocated inside the function, it's just the only annotation that
would make the signature *type-check* at all. The compiler isn't just pattern-matching
"returning `&local`" — it's enforcing that every
reference type in a signature has a lifetime tying it to *something* the caller supplied,
and here there's nothing to tie it to (`s` is created and destroyed entirely inside
`dangle`). The fix is almost always to stop trying to return a borrow and return the owned
value instead:

```rust
fn no_dangle() -> String {
    let s = String::from("hello");
    s // ownership moves out — nothing is deallocated
}
```

See `lifetimes-and-elision.md` for the cases where the right fix genuinely is adding an
explicit lifetime parameter rather than switching to an owned return type.

## Disjoint closure captures (2021 edition+)

Before RFC 2229 (stable since the **2021 edition**), a closure that touched any field of a
struct captured the **whole struct**, which made this fail even though the two closures
touch different fields:

```rust
struct Point { x: i32, y: i32 }
let mut p = Point { x: 0, y: 0 };

let mut set_x = || p.x += 1;
let mut set_y = || p.y += 1; // pre-2021: error — p already mutably borrowed by set_x
set_x();
set_y();
```

On the 2021+ edition this compiles: closures capture the **minimal path** they actually
use (`p.x`, `p.y`) rather than the parent binding, "consistent with the rest of the
language because Rust normally allows simultaneous borrowing of disjoint fields." This
matters when diagnosing "this compiles for me but not for my coworker" — check
`edition` in `Cargo.toml` before assuming a borrow error is a bug in the user's
understanding rather than a 2015/2018-edition limitation.

The disjoint-capture rule captures a **field path**, not "whatever that method call
touches" — a closure calling `self.some_method()` still captures all of `self`, because
the compiler can't see inside the method to know it only needs one field. If you need
disjoint capture *across* a method boundary, capture the field itself first:

```rust
struct Renderer {
    buffer: Vec<u8>,
    frame_count: u32,
}

impl Renderer {
    fn render_frame(&mut self) {
        self.frame_count += 1;
    }

    fn spawn_bad(&mut self) {
        // Captures all of `self` (the call site doesn't know render_frame only
        // touches frame_count) — no better than pre-2021 here.
        let mut f = move || self.render_frame();
        f();
    }

    fn spawn_good(&mut self) {
        // Captures only `self.buffer` — `frame_count` remains free to borrow
        // elsewhere in the same scope.
        let buffer = &mut self.buffer;
        let mut f = move || buffer.clear();
        f();
    }
}
```

## Slices: `&str` and `&[T]`

A slice is, in the words of *The Book*, "a kind of reference, so it does not have
ownership" — it lets you reference a contiguous run of elements inside a collection
without borrowing (or owning) the whole thing.

```rust
let s = String::from("hello world");
let hello = &s[0..5];
let world = &s[6..11];
```

`[starting_index..ending_index]` is half-open: `ending_index` is one past the last
included byte. The usual shorthands apply: `&s[..2]` (from 0), `&s[3..]` (to the end),
`&s[..]` (the whole thing). **String slice ranges must land on UTF-8 character
boundaries** — slicing into the middle of a multibyte character panics at runtime, so
range math on anything that isn't guaranteed ASCII needs `char_indices()` or
`is_char_boundary()`, not raw byte offsets.

`&str` — "string slice" — is the type of a borrowed run of UTF-8 text; `String` owns and
can grow its buffer, `&str` borrows a view into one (either into a `String`'s heap buffer,
or into the binary's read-only data for a string literal, whose type is `&'static str`).

The canonical example for *why* slices matter, not just what they are (*The Book* 4.3):

```rust
// Returns a byte offset — a naked usize with no connection to `s`.
fn first_word(s: &String) -> usize {
    let bytes = s.as_bytes();
    for (i, &item) in bytes.iter().enumerate() {
        if item == b' ' {
            return i;
        }
    }
    s.len()
}

fn main() {
    let mut s = String::from("hello world");
    let word = first_word(&s); // word == 5
    s.clear();                 // s is now ""
    // `word` is still 5, but that index is meaningless now — a silent logic bug,
    // not a compile error, because a `usize` carries no borrow-check relationship to `s`.
}
```

Returning `&str` instead ties the return value's validity to `s` directly, so the same
mistake becomes a compile error instead of a silent bug:

```rust
fn first_word(s: &str) -> &str {
    let bytes = s.as_bytes();
    for (i, &item) in bytes.iter().enumerate() {
        if item == b' ' {
            return &s[0..i];
        }
    }
    &s[..]
}

fn main() {
    let mut s = String::from("hello world");
    let word = first_word(&s);
    s.clear();                        // error[E0502] — word still borrows s immutably,
    println!("first word: {word}");   // and clear() needs &mut s
}
```

Note the signature takes `&str`, not `&String` — this is the idiomatic parameter type
because a `&str` parameter accepts both a `&String` (via deref coercion) and a `&str`
directly (including substring slices and literals), making the function strictly more
general with no loss of functionality. Prefer `&str`/`&[T]` over `&String`/`&Vec<T>` in
function signatures for this reason; the `clippy::ptr_arg` lint flags the narrower form.

Non-string slices work identically, over any contiguous sequence:

```rust
let a = [1, 2, 3, 4, 5];
let slice = &a[1..3];
assert_eq!(slice, &[2, 3]); // type is &[i32]
```

## Splitting a mutable slice/struct safely

The exclusivity rule is about **overlapping** access, not about "only one `&mut` may exist
in the process" — the standard library has safe APIs specifically for getting multiple
*disjoint* `&mut` borrows out of one value, and reaching for these is the idiomatic answer
to "I need two mutable views into different parts of the same collection/struct."

`[T]::split_at_mut` is the canonical example — it hands back two non-overlapping `&mut
[T]` from one `&mut [T]`:

```rust
trait SplitAtMutSignature<T> {
    // The actual std signature, inherent on [T] rather than a trait — shown here
    // as a trait method purely so the signature alone is valid, standalone Rust.
    fn split_at_mut(&mut self, mid: usize) -> (&mut [T], &mut [T]);
}
```

```rust
let mut v = vec![1, 2, 3, 4, 5, 6];
let (left, right) = v.split_at_mut(3);
left[0] = 100;
right[0] = 200;
assert_eq!(v, [100, 2, 3, 200, 5, 6]);
```

This is provably safe — the two returned slices cannot overlap because `mid` splits the
one input range in half — but the borrow checker itself can't see that from the function
signature alone (it sees two `&mut [T]` derived "from" the same receiver), so the standard
library implements the boundary with a small amount of internal `unsafe` and exposes a
100% safe signature. That's the general pattern for "split borrows" as a fix: when you
*know* two pieces of a value are disjoint but a single method call's signature can't prove
it, either use (or write) a method that hands back the split pieces at once, or restructure
the access so the borrow checker sees the disjointness directly.

The same idea applies to your own structs, with no `unsafe` needed at all — borrowing two
different fields through two different `&mut` paths is always fine, the checker only
objects when it can't tell the paths are different:

```rust
struct Engine { rpm: u32 }
struct Chassis { speed_kph: u32 }
struct Car { engine: Engine, chassis: Chassis }

impl Car {
    // Splitting the borrow *inside* the method, one field at a time, is fine —
    // the compiler tracks field-level disjointness within a single function body.
    fn tick(&mut self) {
        self.engine.rpm += 100;
        self.chassis.speed_kph = self.engine.rpm / 100;
    }

    // To hand two disjoint &mut fields to the *caller*, return them as a tuple —
    // this is the struct equivalent of split_at_mut.
    fn engine_and_chassis_mut(&mut self) -> (&mut Engine, &mut Chassis) {
        (&mut self.engine, &mut self.chassis)
    }
}
```

What does *not* work is calling two separate `&mut self` methods "at once" (e.g., inside
one expression) — `self.a_mut_method(self.b_mut_method())` — because from the caller's
side, two `&mut self` calls on the same receiver are indistinguishable from two
overlapping borrows even if the methods internally touch different fields. Split the call
into two statements, or expose a method (like `engine_and_chassis_mut` above) that returns
both disjoint pieces from a single borrow.

## Pitfall table

| Situation | What happens | Fix |
|---|---|---|
| Two `&mut` to the same value alive at once | E0499 | Narrow one reference's scope (end its last use earlier), or restructure into sequential mutations |
| A `&mut` while a `&` to the same value is still live | E0502 | Move the mutable use after the last read, or clone the read value out first |
| Returning `&T` from a function with nothing to borrow from | E0106 | Return an owned type, or add an explicit lifetime parameter tying the output to an input (see `lifetimes-and-elision.md`) |
| Calling `container.push(x)` where `x` reads from `container` | Often fine — two-phase borrows cover it | If it *doesn't* compile, compute the value into a local first: `let x = container.len(); container.push(x);` |
| Closure on the 2018/2015 edition borrowing "too much" of a struct | Whole-struct borrow, blocks sibling-field access | Upgrade to the 2021+ edition, or manually pre-borrow the specific field before the closure |
| Two `&mut self` method calls in one expression | Won't compile even if methods touch disjoint fields | Split into two statements, or add a method returning both `&mut` pieces at once (`split_at_mut`-style) |
| Slicing a `String` mid-multibyte-character | Panics at runtime ("byte index is not a char boundary") | Slice by `char_indices()`, or use `.get(range)` which returns `Option<&str>` instead of panicking |
