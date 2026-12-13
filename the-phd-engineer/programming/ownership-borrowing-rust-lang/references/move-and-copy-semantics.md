# Move and Copy semantics

## Contents
- The three ownership rules
- Why moves exist: stack vs heap in one pass
- What a move actually does (and doesn't do)
- The `Copy` trait: which types get implicit duplication
- `Copy` and `Drop` are mutually exclusive
- `Clone`: explicit, possibly-expensive duplication
- Ownership through function calls and returns
- Partial moves
- Moving out of collections: the idiomatic fixes
- Production guidance: deriving `Copy`/`Clone`
- Pitfall table

## The three ownership rules

Straight from *The Book* (ch. 4.1), and worth internalizing verbatim because everything
else in this skill is a consequence of these three sentences:

1. Each value in Rust has an owner.
2. There can only be one owner at a time.
3. When the owner goes out of scope, the value is dropped.

Rule 2 is the one that surprises people coming from Python/JS/Java, where `x = y` always
means "now two names refer to the same object" (or, for value types, "now two independent
copies exist"). Rust's answer depends on the type: for most types, `x = y` **moves** — `y`
becomes unusable and `x` is now the sole owner. For a small set of simple types, `x = y`
**copies** — both remain usable, because duplicating them is as cheap as duplicating an
`i32`.

## Why moves exist: stack vs heap in one pass

`String` is the canonical motivating example because it owns a heap allocation:

```rust
let s = String::from("hello");
```

`String` itself (the value that lives wherever `s` is stored) is a small, fixed-size
struct: a pointer to the heap buffer, a length, and a capacity. The actual text bytes live
separately, on the heap, sized at runtime. This split is *why* Rust needs a rule at all —
for a `u32`, "copy the value" and "copy the pointer to the value" are the same 4 bytes
either way, so there's nothing to decide. For `String`, they're very different operations.

## What a move actually does (and doesn't do)

```rust
let s1 = String::from("hello");
let s2 = s1;
```

`let s2 = s1;` copies the *stack part* — pointer, length, capacity — from `s1`'s slot into
`s2`'s slot. It does **not** copy the heap buffer. If Rust allowed both `s1` and `s2` to
remain valid after this, you'd have two owners of the same heap allocation, and when each
went out of scope, `Drop` would free it twice — a **double free**, one of the classic
memory-safety bugs this model exists to eliminate at compile time.

Rust's actual fix: **after `let s2 = s1;`, `s1` is no longer valid.** The compiler tracks
this and rejects any later use of `s1`:

```rust
let s1 = String::from("hello");
let s2 = s1;
println!("{s1}, world!"); // error[E0382]: borrow of moved value: `s1`
```

This is why it's called a *move* rather than a shallow copy: a shallow copy in, say, C++
leaves both pointers alive and lets you (or a bug) double-free later. Rust's move
invalidates the source, so there is only ever one live owner, and the compiler enforces
that statically — no runtime cost, no possibility of forgetting.

The same rule applies identically to function calls (see below) and to values moved into
a struct, an enum variant, a `Vec::push`, or a channel `send` — "assignment" in the
ownership sense covers all of these, not just `let`.

## The `Copy` trait: which types get implicit duplication

Types that are simple, fixed-size, and stack-only can opt in to `Copy`. When a type
implements `Copy`, `let y = x;` duplicates the bits instead of moving, and `x` stays
valid:

```rust
let x = 5;
let y = x;
println!("x = {x}, y = {y}"); // fine — i32 is Copy
```

Std types that implement `Copy`:

- All integer types (`u8`..`u128`, `i8`..`i128`, `usize`, `isize`)
- `bool`
- All floating-point types (`f32`, `f64`)
- `char`
- Tuples, **if and only if** every element is also `Copy` — `(i32, i32)` is `Copy`,
  `(i32, String)` is not
- Shared references `&T` (copying a reference just copies the pointer — this is always
  safe and is why you can pass `&T` around freely without move errors)
- Fixed-size arrays `[T; N]` if `T: Copy`

`String`, `Vec<T>`, `Box<T>`, and anything else that owns a heap allocation or another
non-`Copy` resource is deliberately **not** `Copy` — implicit duplication of a heap
allocation would silently turn an O(1) assignment into an O(n) copy, which Rust considers
too surprising to happen invisibly. (That's what `.clone()` is for — see below — it makes
the cost visible at the call site.)

You derive `Copy` (it also requires `Clone`, since `Copy: Clone`):

```rust
#[derive(Debug, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

let p1 = Point { x: 1, y: 2 };
let p2 = p1;               // copies, doesn't move
println!("{p1:?} {p2:?}"); // both still valid
```

`Copy` is a marker trait — per the standard library docs, "the behavior of `Copy` is not
overloadable; it is always a simple bit-wise copy." You cannot customize what "copying" a
`Copy` type does; if you need custom logic on duplication, that's what `Clone::clone` is
for.

## `Copy` and `Drop` are mutually exclusive

The compiler will not let you derive or implement `Copy` on a type that implements `Drop`
(or that contains a field whose type implements `Drop`):

```rust
struct Noisy(String);

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("dropping {}", self.0);
    }
}

#[derive(Clone, Copy)] // error[E0204]: the trait `Copy` cannot be implemented
struct Bad(Noisy);      // because `Noisy` doesn't implement `Copy`
```

The reasoning is structural, not arbitrary: `Drop` means "I manage some resource beyond my
own `size_of::<Self>` bytes and must run cleanup exactly once." `Copy` means "duplicating
me is just copying bytes, no special handling needed." A type can't coherently claim both
— if it could, a bitwise copy would produce two values that both think they own (and will
both try to clean up) the same resource, right back to the double-free problem moves exist
to prevent.

## `Clone`: explicit, possibly-expensive duplication

For types that aren't `Copy` but do support duplication, implement or derive `Clone` and
call `.clone()` explicitly:

```rust
let mut s1 = String::from("many");
let s2 = s1.clone(); // deep copy: new heap allocation, same bytes
s1.push_str(" more");
println!("{s1} / {s2}"); // "many more / many" — independent now
```

The point of requiring `.clone()` to be spelled out is visibility: every deep copy in the
codebase is a place you typed the word `clone`, so a profiler-driven "why is this
allocating" hunt can `grep` for the answer. `cargo clippy`'s `clippy::redundant_clone` lint
flags clones of a value that is about to be dropped without further use (it's MIR-based
and conservative, so it won't catch everything); `clippy::clone_on_copy` flags calling
`.clone()` on a type that's already `Copy` — on those types `.clone()` and copying via
dereference (`*x`) do the same thing, but `.clone()` reads as if it might be expensive
when it isn't.

One asymmetric-naming note that trips people up when they meet `Rc<T>`/`Arc<T>` (see
`smart-pointers-and-interior-mutability.md`): calling `Rc::clone(&a)` is idiomatic and
*cheap* — it increments a reference count, not a deep copy — but `a.clone()` on an `Rc`
does exactly the same thing under the hood. The community convention is to spell it
`Rc::clone(&a)` specifically so a reader scanning for "expensive clones" can mentally
skip the `Rc::clone`/`Arc::clone` spelling.

## Ownership through function calls and returns

Passing a value to a function moves or copies it exactly like a `let` binding does:

```rust
fn main() {
    let s = String::from("hello");
    takes_ownership(s);              // s moves into the function — s is invalid after this
    let x = 5;
    makes_copy(x);                   // i32 is Copy — x is still usable after this
    println!("{x}");                 // fine
}

fn takes_ownership(some_string: String) {
    println!("{some_string}");
} // some_string goes out of scope, Drop runs, heap memory freed

fn makes_copy(some_integer: i32) {
    println!("{some_integer}");
} // nothing special happens — no heap resource to free
```

Returning a value moves ownership out to the caller:

```rust
fn gives_ownership() -> String {
    let some_string = String::from("yours");
    some_string // moved out, not dropped
}

fn takes_and_gives_back(a_string: String) -> String {
    a_string // moved in as a parameter, moved back out as the return value
}
```

The pattern of "pass ownership in, get it handed back" is exactly what motivates
references in the next reference file — writing a function that needs to *use* a value
without permanently taking it is painful if the only tool is move-in/move-out on every
call.

## Partial moves

You can move a single field out of an owned struct or enum; the rest of the value remains
usable, but the value **as a whole** cannot be used again (the compiler now considers it
"partially moved"):

```rust
struct Pair {
    left: String,
    right: String,
}

fn split(pair: Pair) {
    let left = pair.left;        // moves `left` out of `pair`
    println!("{}", pair.right);  // fine — `right` was never touched
    // let whole = pair;         // error[E0382]: use of partially moved value: `pair`
}
```

Destructuring does the same thing field-by-field, and interacts with `Copy` per-field:

```rust
struct Owner {
    name: String, // not Copy — moves
    age: u32,     // Copy — copies
}

fn consume(owner: Owner) -> String {
    let Owner { name, age } = owner; // `name` moves out, `age` copies out
    println!("age was {age}");       // fine, age was copied, not moved
    name
}
```

Partial moves only work when you own the value outright. You cannot move a field out from
behind a shared reference:

```rust
fn oops(pair: &Pair) -> String {
    pair.left // error[E0507]: cannot move out of `pair.left` which is behind a shared reference
}
```

because doing so would leave the caller holding a reference to a struct with a
"hole" in it — undefined behavior in every other systems language, a compile error here.
Fix by cloning (`pair.left.clone()`), or by changing the signature to return `&str`
(`&pair.left`) if the caller only needs to read it.

## Moving out of collections: the idiomatic fixes

Indexing a `Vec<T>` for a non-`Copy` `T` cannot move the element out — `v[0]` desugars
through `Index::index`, which returns `&T`, and you already know you can't move out of a
`&T`:

```rust
let v = vec![String::from("a"), String::from("b")];
let first = v[0]; // error[E0507]: cannot move out of index of `Vec<String>`
```

Idiomatic fixes, in the order you should reach for them:

```rust
let v = vec![String::from("a"), String::from("b")];

// 1. You only need to read it — borrow, don't move.
let first: &String = &v[0];

// 2. You need an owned copy and the Vec stays intact — clone.
let first: String = v[0].clone();

// 3. You want the element AND you're fine with the Vec shrinking, order preserved
//    (O(n), shifts everything after index down).
let mut v = v;
let first: String = v.remove(0);

// 4. Same, but you don't care about order and want O(1) (swaps with the last element).
let first: String = v.swap_remove(0);

// 5. You want to leave *something* valid behind at that slot without shrinking the Vec
//    and without a full clone — swap in the type's Default (String::default() == "").
let first: String = std::mem::take(&mut v[0]);

// 6. You're consuming the whole Vec anyway — iterate by value. (Do this last: it
//    moves `v` itself, so nothing below it can reference `v` afterward.)
let first: String = v.into_iter().next().unwrap();
```

`std::mem::take<T: Default>(dest: &mut T) -> T` replaces `*dest` with `T::default()` and
returns the old value — it's a move that leaves a valid placeholder behind, so it satisfies
the borrow checker without needing `Clone`. `std::mem::replace<T>(dest: &mut T, src: T) ->
T` is the general form with no `Default` bound — you supply the placeholder.
`std::mem::swap<T>(a: &mut T, b: &mut T)` swaps two locations in place. All three are the
standard toolkit for "I need to move a value out of a place I only have `&mut` access to,
and leave that place in a valid state" — reach for them before reaching for `.clone()`.

## Production guidance: deriving `Copy`/`Clone`

- **Derive `Copy` for small, plain-data, stack-only types**: coordinates, IDs backed by an
  integer, enums with no data, small fixed-size structs of other `Copy` types. If a type
  is "morally a value" (its identity doesn't matter, only its bits), `Copy` makes it behave
  the way users expect.
- **Don't derive `Copy` just because the compiler complains about a move.** That
  complaint is frequently correct — it's telling you two places in your code both think
  they own the value. Reach for a reference first, `Clone` second, and `Copy` only when
  the type really is a small value type. Adding `Copy` to a type is a breaking API change
  in one direction only (removing it later breaks downstream code that relied on implicit
  copies), so treat it as a deliberate design decision, not an escape hatch.
- **Always derive `Clone` even on `Copy` types** (`#[derive(Clone, Copy)]`) — `Copy: Clone`
  is a hard compiler requirement, and generic code bounded on `T: Clone` (much more common
  than `T: Copy`) will accept your type either way.
- **Growable/heap-owning types are never good `Copy` candidates** — `String`, `Vec<T>`,
  `HashMap<K, V>`, anything with a `Box` or `Rc` inside. Duplicating them is `O(n)` or
  involves reference-count bookkeeping; `Copy`'s contract ("implicit, always cheap, never
  overloadable") would be violated in spirit even where it's technically achievable.

## Pitfall table

| Situation | What happens | Fix |
|---|---|---|
| `let y = x;` then use `x` again, `x: String` | E0382 — `x` moved into `y` | Borrow (`&x`) instead of moving, or `x.clone()` before the move if both are needed |
| `v[i]` on `Vec<NonCopyType>` to get an owned value | E0507 — can't move out of an index | `v[i].clone()`, `v.remove(i)`, `v.swap_remove(i)`, or `std::mem::take(&mut v[i])` |
| Moving one field out of an owned struct, then using the whole struct | E0382 — "partially moved value" | Use only the remaining fields, or restructure so you don't need the whole value later |
| `#[derive(Copy)]` on a type containing a `String`/`Vec`/`Box` field | E0204 — `Copy` requires every field to be `Copy` | Don't derive `Copy`; derive `Clone` only |
| `#[derive(Copy)]` on a type that also `impl Drop` | E0184 / E0204 — `Copy` and `Drop` are mutually exclusive | Pick one: keep `Drop` and drop `Copy`, or remove the custom `Drop` |
| Passing a large `Copy` struct by value in a hot loop | Compiles fine, but silently copies every call | Pass `&T` if the callee only reads it — `Copy` legality doesn't mean "copying is free" |
