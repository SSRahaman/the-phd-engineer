# Common borrow-check errors and idiomatic fixes

A fast-lookup reference: paste the error code, jump to the fix. Every example is the
official erroneous pattern (from the Book and/or the rustc error index) plus every
idiomatic fix worth trying, roughly in the order to reach for them. For the *why* behind
each rule, see the conceptual reference files listed in `SKILL.md`'s production map.

## Contents
- E0382 — use of moved value
- E0499 — cannot borrow as mutable more than once at a time
- E0502 — cannot borrow as mutable because also borrowed as immutable
- E0106 — missing lifetime specifier
- E0716 — temporary value dropped while borrowed
- E0515 — cannot return reference to local variable/temporary value
- E0507 — cannot move out of borrowed/indexed content
- E0040 — explicit use of destructor method
- E0204 / E0184 — `Copy` conflicts
- General diagnostic strategy

## E0382 — use of moved value

**Trigger:** using a binding after its value has moved.

```rust
struct MyStruct { s: u32 }

let mut x = MyStruct { s: 5u32 };
let y = x;      // x moves into y
x.s = 6;        // error[E0382]: assign to part of moved value: `x`
println!("{}", x.s);
```

**Fixes, in order of preference:**

```rust
// 1. Borrow instead of moving, if the second use only needs to read.
fn calculate_length(s: &String) -> usize { s.len() }
let s1 = String::from("hello");
let len = calculate_length(&s1);
println!("{s1} is {len} long"); // s1 still valid

// 2. Clone before the move, if both bindings genuinely need independent, owned copies.
let mut s1 = String::from("many");
let s2 = s1.clone();
s1.remove(0);
println!("{s1} {s2}");

// 3. Derive Copy, if the type is a small value type (see move-and-copy-semantics.md
//    for when this is and isn't appropriate).
#[derive(Copy, Clone)]
struct Point { x: i32, y: i32 }
let mut p1 = Point { x: -1, y: 2 };
let p2 = p1; // copies, doesn't move
p1.x = 1;

// 4. Rc<RefCell<T>>, if you genuinely need multiple owners that can all mutate.
use std::cell::RefCell;
use std::rc::Rc;
struct MyStruct2 { s: u32 }
let x = Rc::new(RefCell::new(MyStruct2 { s: 5 }));
let y = Rc::clone(&x);
x.borrow_mut().s = 6;
println!("{}", y.borrow().s); // 6 — shared
```

## E0499 — cannot borrow as mutable more than once at a time

**Trigger:** two live `&mut` borrows of the same place.

```rust
let mut i = 0;
let x = &mut i;
let a = &mut i; // error[E0499]: cannot borrow `i` as mutable more than once at a time
println!("{x}");
```

**Fixes:**

```rust
// 1. End the first borrow's last use before creating the second (NLL — see
//    references-borrowing-and-slices.md). Often just a matter of reordering.
let mut i = 0;
let x = &mut i;
println!("{x}"); // x's last use
let a = &mut i;   // fine now
println!("{a}");

// 2. If both borrows are conceptually reads, use & instead of &mut — any number
//    of & can coexist.
let i = 0;
let a = &i;
let b = &i;
println!("{a} {b}");

// 3. If they need to be genuinely simultaneous and target disjoint data, split the
//    borrow — split_at_mut for slices, a method returning a tuple of &mut fields
//    for structs (see references-borrowing-and-slices.md).
let mut arr = [1, 2, 3, 4];
let (left, right) = arr.split_at_mut(2);
left[0] += 10;
right[0] += 100;
```

## E0502 — cannot borrow as mutable because also borrowed as immutable

**Trigger:** a `&mut` borrow while a `&` borrow of the same place is still live (or vice
versa).

```rust
fn bar(x: &mut i32) {}
fn foo(a: &mut i32) {
    let y = &a;
    bar(a); // error[E0502]: cannot borrow `*a` as mutable because it is also borrowed as immutable
    println!("{y}");
}
```

**Fixes:**

```rust
// 1. Reorder so the mutable use happens before the immutable borrow starts (or after
//    the immutable borrow's last use, if it needs to come first).
fn bar(x: &mut i32) {}
fn foo(a: &mut i32) {
    bar(a);
    let y = &a; // fine — no outstanding mutable borrow anymore
    println!("{y}");
}

// 2. Clone/copy the value you need to read, so the read doesn't hold a live borrow
//    across the mutation.
let mut s = String::from("hello");
let snapshot = s.clone();
s.push_str(", world");
println!("{snapshot} -> {s}");

// 3. Shrink the read's scope with an explicit block if reordering isn't natural.
let mut s = String::from("hello");
{
    let r1 = &s;
    println!("{r1}");
} // r1 ends here
let r2 = &mut s;
r2.push('!');
```

## E0106 — missing lifetime specifier

**Trigger:** a function/type signature returns (or stores) a reference with no way to
infer what it's borrowed from.

```rust
fn dangle() -> &String {
    let s = String::from("hello");
    &s // s is dropped at the end of this function — the reference would dangle
}
```

**Fixes:**

```rust
// 1. Most common: don't return a borrow at all — return the owned value.
fn no_dangle() -> String {
    let s = String::from("hello");
    s
}

// 2. If the reference genuinely should be tied to an input, add an explicit lifetime.
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() > y.len() { x } else { y }
}
```

See `lifetimes-and-elision.md` for the three elision rules that determine when Rust can
infer the lifetime for you and when (like here) it can't.

## E0716 — temporary value dropped while borrowed

**Trigger:** taking a reference into a temporary that's dropped at the end of the current
statement, then trying to use the reference past that point.

```rust
fn foo() -> i32 { 22 }
fn bar(x: &i32) -> &i32 { x }

let p = bar(&foo()); // `&foo()` creates a temporary that's dropped at statement end
let q = *p;           // error[E0716]: temporary value dropped while borrowed
```

**Fix:** bind the temporary to a named local first — a named `let` binding lives to the
end of its enclosing block, not just to the end of one statement:

```rust
fn foo() -> i32 { 22 }
fn bar(x: &i32) -> &i32 { x }

let value = foo();   // lives to the end of the enclosing block
let p = bar(&value);
let q = *p;           // fine
```

See `drop-raii-and-scope.md`'s "temporary scopes and temporary lifetime extension" section
for exactly which `let` patterns extend a temporary's life automatically and which don't.

## E0515 — cannot return reference to local variable/temporary value

**Trigger:** the *return type* itself is the problem, not just a missing annotation — the
value being referenced provably cannot outlive the function call, so no lifetime
annotation can fix it.

```rust
fn make_ref() -> &'static str {
    let s = String::from("hello");
    &s // error[E0515]: cannot return reference to local variable `s`
}
```

**Fix:** return owned data, or restructure so the caller supplies the storage:

```rust
fn make_owned() -> String {
    String::from("hello")
}

// Or: take a &mut buffer the caller owns, and write into it, instead of returning
// a reference at all.
fn fill(buf: &mut String) {
    buf.push_str("hello");
}
```

The distinguishing tell versus E0106: E0106 says "I can't figure out the lifetime you
mean" (fixable by annotating); E0515 says "the lifetime you'd need doesn't exist" (only
fixable by not returning a reference, or by having the caller own the storage).

## E0507 — cannot move out of borrowed/indexed content

**Trigger:** trying to move a non-`Copy` value out from behind a `&T`, or out of a
container via indexing (which also goes through a `&T` internally).

```rust
struct Pair { left: String, right: String }
fn oops(pair: &Pair) -> String {
    pair.left // error[E0507]: cannot move out of `pair.left` which is behind a shared reference
}

let v = vec![String::from("a"), String::from("b")];
let first = v[0]; // error[E0507]: cannot move out of index of `Vec<String>`
```

**Fixes:** see `move-and-copy-semantics.md`'s "moving out of collections" section for the
full ranked list — in short: borrow instead of moving (`&pair.left`, `&v[0]`), clone
(`pair.left.clone()`, `v[0].clone()`), or use an API designed to hand back ownership
(`Vec::remove`, `Vec::swap_remove`, `std::mem::take(&mut v[0])`, `v.into_iter()`).

## E0040 — explicit use of destructor method

**Trigger:** calling `.drop()` directly.

```rust
struct Noisy;
impl Drop for Noisy {
    fn drop(&mut self) { println!("dropped"); }
}
let n = Noisy;
n.drop(); // error[E0040]: explicit use of destructor method
```

**Fix:** call the free function `drop(n)` (`std::mem::drop`) instead — it takes ownership
and lets the value's scope end immediately, triggering the real destructor exactly once.
See `drop-raii-and-scope.md`.

## E0204 / E0184 — `Copy` conflicts

**Trigger:** deriving/implementing `Copy` on a type that contains a non-`Copy` field
(E0204), or on a type that also implements `Drop` (E0184/E0204 depending on the exact
shape) — the two are mutually exclusive because `Drop` means "I manage a resource beyond
my own bytes," and `Copy` means "duplicating my bytes needs no special handling."

```rust
#[derive(Clone, Copy)] // error: the trait `Copy` may not be implemented for this type
struct Bad(String);     // because `String` isn't Copy

struct Noisy(String);
impl Drop for Noisy {
    fn drop(&mut self) {}
}
#[derive(Clone, Copy)] // error: Copy and Drop are mutually exclusive
struct AlsoBad(Noisy);
```

**Fix:** don't derive `Copy` — derive `Clone` only, and make the extra `.clone()` calls
explicit at call sites. `Copy` is for small, fully-value-type data; anything owning a
heap allocation or needing custom cleanup isn't a candidate.

## General diagnostic strategy

When you hit a borrow-check error you don't immediately recognize:

1. **Read the compiler's own suggestion first.** Modern rustc diagnostics (all the
   examples above are the compiler's actual output, not paraphrased) usually name the
   exact conflicting borrows and often propose the fix directly.
2. **Ask: is this a move problem or a borrow problem?** E0382/E0507-family errors are
   about ownership (something got moved or can't be moved); E0499/E0502/E0716-family
   errors are about references (something's aliased when it shouldn't be, or doesn't live
   long enough).
3. **Ask: would a narrower scope fix this for free?** NLL and two-phase borrows (see
   `references-borrowing-and-slices.md`) cover most "obviously fine" cases already — if the
   compiler still objects, the borrows usually really do overlap more than intuition
   suggests (e.g., they extend to a later use you forgot about).
4. **Reach for `.clone()` last, not first.** It always compiles, which is exactly why it's
   tempting — but a clone that papers over a real ownership question just moves the bug
   from "won't compile" to "silently drifted state," which is strictly worse. Prefer:
   reference > narrower scope > split borrow > `Clone` > `Rc`/`Rc<RefCell<T>>`.
5. **If nothing above fits, the shape might be self-referential** (a struct wanting to
   hold a reference into its own field) — that's not a borrow-checker bug to work around
   with more annotations, it's a fundamentally different problem. Say so explicitly; see
   `lifetimes-and-elision.md`'s note on `Pin`/arena designs.
