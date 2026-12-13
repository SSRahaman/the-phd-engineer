# Lifetimes and elision

## Contents
- What a lifetime actually is (and isn't)
- Annotation syntax
- The motivating example: `longest`
- The three elision rules (Book wording + Reference wording)
- The `'_` placeholder
- `'static`
- Structs that hold references
- Lifetime bounds on generics (brief)
- Common lifetime errors and fixes
- Pitfall table

## What a lifetime actually is (and isn't)

A lifetime is not a runtime concept — it does not exist as data, it costs nothing at
runtime, and it is erased entirely by the time you have a compiled binary. A lifetime is a
**compile-time name for a region of code** that the borrow checker uses to prove a
reference doesn't outlive the value it points to. Per *The Book*: "the main aim of
lifetimes is to prevent dangling references." Every reference has a lifetime, always —
most of the time you never write it, because the compiler can work it out (that's
elision, covered below); you only write one explicitly when the relationship between
several references' lifetimes is ambiguous from the signature alone.

The **borrow checker** is the component that does this proof: it "compares scopes to
determine whether all borrows are valid," per *The Book*'s framing — if a reference `r`
is annotated (explicitly or by inference) with lifetime `'a`, and the data it points to
only lives for a shorter `'b`, the program is rejected because `'b` is shorter than `'a`:
the subject of the reference doesn't live as long as the reference claims it does.

## Annotation syntax

Lifetime parameter names start with `'` and are conventionally short and lowercase —
`'a` is the default first choice, the same way generic type parameters default to `T`.
The annotation sits between the `&` and the type:

```rust
&i32        // a reference, lifetime elided/inferred
&'a i32     // a reference with an explicit lifetime
&'a mut i32 // a mutable reference with an explicit lifetime
```

A lifetime annotation on its own changes nothing about how long anything lives — it's a
constraint you're asserting must hold, which the compiler then checks (or rejects) at
every call site, not an instruction that extends or shortens anything.

## The motivating example: `longest`

```rust
fn longest(x: &str, y: &str) -> &str {
    if x.len() > y.len() { x } else { y }
}
```

This does not compile — "missing lifetime specifier" — because the return value might be
borrowed from `x` or from `y`, and the signature doesn't say which, so the compiler has no
way to know how long the returned reference is allowed to live relative to the caller's
other borrows. The fix:

```rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() > y.len() { x } else { y }
}
```

Read this as: "for **some** lifetime `'a`, both `x` and `y` live at least as long as `'a`,
and the value this function returns also lives at least as long as `'a`." Concretely, this
makes the compiler treat the returned reference's usable lifetime as **the shorter of `x`
and `y`'s lifetimes** — not because the function body does anything special, but because
that's the only claim the signature can make that's true regardless of which branch
actually executes.

```rust
fn main() {
    let string1 = String::from("long string is long");
    {
        let string2 = String::from("xyz");
        let result = longest(string1.as_str(), string2.as_str());
        println!("The longest string is {result}");
    } // string2, and therefore `result`, must not be used past this point
}
```

If you then tried to use `result` after `string2` goes out of scope, that's a compile
error — correctly, because `result` might have borrowed from `string2`, and the signature
promised the return value lives no longer than the shorter of the two inputs.

## The three elision rules

Explicit lifetimes are the exception, not the norm — Rust infers them via three
deterministic rules so that ordinary code doesn't need `'a` scattered everywhere. Both
*The Book* and *The Reference* state these; the Reference's wording is the more precise
of the two and is what's quoted here.

**Rule 1 — every elided input reference gets its own lifetime parameter.**

> "Each elided lifetime in the parameters becomes a distinct lifetime parameter."

```rust
fn foo(x: &i32)             // desugars to: fn foo<'a>(x: &'a i32)
fn foo(x: &i32, y: &i32)    // desugars to: fn foo<'a, 'b>(x: &'a i32, y: &'b i32)
```

**Rule 2 — if there's exactly one input lifetime, it's assigned to every elided output.**

> "If there is exactly one lifetime used in the parameters (elided or not), that lifetime
> is assigned to all elided output lifetimes."

```rust
fn foo(x: &i32) -> &i32     // desugars to: fn foo<'a>(x: &'a i32) -> &'a i32
```

This rule alone is why `first_word(s: &str) -> &str` (see
`references-borrowing-and-slices.md`) needs no explicit annotation: one input reference,
so the output borrows from it.

**Rule 3 — for methods, `&self`/`&mut self`'s lifetime wins, even with multiple inputs.**

> "If the receiver has type `&Self` or `&mut Self`, then the lifetime of that reference to
> `Self` is assigned to all elided output lifetime parameters."

```rust
struct Container {
    item: String,
}

impl Container {
    // Elided — two input references (&mut self, extra), but rule 3 picks &mut self:
    fn get_mut(&mut self, extra: &str) -> &mut String {
        println!("extra context: {extra}");
        &mut self.item
    }

    // What the elided form above actually desugars to — &mut self's lifetime,
    // not extra's, even though both are input references:
    fn get_mut_expanded<'a>(&'a mut self, extra: &str) -> &'a mut String {
        println!("extra context: {extra}");
        &mut self.item
    }
}
```

*The Book* frames rule 3 as ergonomics — "fewer symbols are necessary" — but it's also
usually *correct* in the sense that the majority of getter-shaped methods really do want
to return something borrowed from `self`, not from an incidental argument.

**When elision can't resolve it, it's an error, not a silent guess.** Two input references
with no `self` and no annotation is exactly the `longest` case above — illegal to elide,
because rule 1 gives you two independent lifetime parameters and neither rule 2 nor 3
applies to pick one for the output. The Reference states this plainly: "it is an error to
elide lifetime parameters that cannot be inferred," and gives the same two illegal shapes:

```rust
fn get_str() -> &str;               // ILLEGAL — no input lifetime to borrow from at all
fn frob(s: &str, t: &str) -> &str;  // ILLEGAL — two input lifetimes, ambiguous which one
```

## The `'_` placeholder

`'_` asks the compiler to infer a lifetime the same way full elision would, but marks
*where* a reference/lifetime exists without silently eliding it — useful when a type has a
lifetime parameter you don't want to name, but do want visible:

```rust
struct Parser<'a> { input: &'a str }

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Parser<'_> { // equivalent to Parser<'a>, but signals
        Parser { input }                    // "this type borrows something" at a glance
    }
}
```

The Reference recommends `'_` over full elision specifically in paths/type positions —
`fn foo(&self) -> Ref<'_, T>` communicates the borrow relationship better than
`fn foo(&self) -> Ref<T>` would if a lifetime were somehow fully invisible there. rustc's
own `elided_lifetimes_in_paths` lint (allow-by-default; it's a compiler lint, not a
Clippy one) nudges toward this style if you turn it on.

## `'static`

`'static` means "can live for the entire remainder of the program" — it is not a claim
about *global* data specifically, it's the lifetime that says "there is no upper bound
shorter than the whole program run." Every string literal is `&'static str`, because
literal text is baked directly into the compiled binary's read-only data section, which is
resident for the program's whole life:

```rust
let s: &'static str = "I have a static lifetime.";
```

`'static` also shows up as a trait bound (`T: 'static`), which is a different (related)
claim: "`T` contains no borrowed data with a shorter lifetime than `'static`" — i.e., `T`
is either fully owned or only borrows `'static` things. This bound is common on trait
objects (`Box<dyn Error + 'static>`, `Box<dyn Fn() + 'static>`) and anywhere a value might
need to be held indefinitely (e.g., spawned onto another thread, stored in a long-lived
registry) — the compiler needs a guarantee the value won't reference something that could
disappear first. `'static` is not, itself, a performance or memory cost — it doesn't keep
anything alive by being written; it's a constraint the compiler checks, same as any other
lifetime.

## Structs that hold references

A struct can hold a reference instead of an owned value, but every reference field needs a
lifetime parameter on the struct itself:

```rust
struct ImportantExcerpt<'a> {
    part: &'a str,
}

fn main() {
    let novel = String::from("Call me Ishmael. Some years ago...");
    let first_sentence = novel.split('.').next().unwrap();
    let i = ImportantExcerpt { part: first_sentence };
    // `i` cannot outlive `novel` — the compiler enforces this at every use of `i`.
}
```

Read `ImportantExcerpt<'a>` as "an instance of `ImportantExcerpt` cannot outlive the
reference stored in `part`." This is exactly analogous to declaring a generic type
parameter — the lifetime parameter is just a type-level fact the struct carries around,
checked at every construction and every use.

This is also where beginners most often hit a wall that *isn't* solvable by adding more
lifetime annotations: a struct that wants to hold a reference **into its own other
field** (a "self-referential struct"). Ownership requires the owner (here, the struct) to
outlive anything it lends out, but a self-reference means the struct would need to outlive
itself — no lifetime annotation expresses that, because it isn't true. That's a
fundamentally different problem from "I forgot an annotation," addressed with `Pin`,
index/arena-based designs, or crates built for it (`ouroboros`, `self_cell`) — not with
more `'a`s. Flag it as such rather than guessing at annotations that "should" work.

## Lifetime bounds on generics (brief)

Generic type parameters can carry lifetime bounds the same way they carry trait bounds —
`T: 'a` means "no reference inside `T` is shorter-lived than `'a`" (this comes up
constantly once a generic type is stored behind a reference or inside a struct with its
own lifetime parameter):

```rust
struct Wrapper<'a, T: 'a> {
    inner: &'a T,
}
```

As of modern Rust, this specific pattern (`T: 'a` implied by `&'a T`) is usually inferred
for you by the compiler's implied-bounds analysis and doesn't need to be written out by
hand in ordinary struct definitions — you're more likely to need an explicit `T: 'a` (or
`T: 'static`) bound on a generic function or trait where the relationship isn't implied by
a field.

## Common lifetime errors and fixes

**"Missing lifetime specifier" on a function returning a reference (E0106).** Covered in
full in `references-borrowing-and-slices.md`'s dangling-reference section — usually means
either add an explicit `'a` tying output to input, or the function shouldn't be returning a
borrow at all (return an owned type).

**"Cannot return reference to local variable" / "temporary value dropped while
borrowed" (E0515 / E0716).** Not a missing-annotation problem — no lifetime can rescue a
reference to something that's genuinely destroyed before the reference is used. See
`common-errors-and-fixes.md` for worked examples; the fix is almost always to extend the
value's own scope (bind it to a named local first) rather than adjust lifetime syntax.

**"Borrowed data escapes outside function" on a closure or trait object parameter.**
Usually means a `&T` argument is being stored somewhere that could outlive the call (a
struct field, a `'static`-bound container) — either the argument needs a lifetime tied to
that storage, or the design needs an owned value (`T` or `Box<T>`) instead of a borrow at
that boundary.

## Pitfall table

| Situation | What it means | Fix |
|---|---|---|
| Function takes 2+ `&` params, returns `&`, no annotation | Elision can't pick which input the output borrows from | Add `<'a>` and annotate every param/return that should share a lifetime |
| Struct field is a reference, no lifetime on the struct | Illegal — Rust won't infer struct-level lifetimes | Add `<'a>` to the struct and every reference field |
| A `'static` bound rejected on a type containing a borrow | `T: 'static` genuinely requires no non-`'static` borrows inside `T` | Own the data instead of borrowing it, or narrow the bound to a real, named lifetime |
| "Cannot infer an appropriate lifetime" on a closure/trait object | The compiler can't unify multiple call sites' lifetimes for a `dyn Trait` or `impl Trait` | Pin the lifetime explicitly (`Box<dyn Fn() + '_>`), or restructure to avoid needing one shared lifetime across call sites |
| Wanting a struct to hold `&self`'s own data | Self-reference — not expressible with lifetime params | `Pin`, indices into an arena, or `ouroboros`/`self_cell` — different tool, not a missing annotation |
