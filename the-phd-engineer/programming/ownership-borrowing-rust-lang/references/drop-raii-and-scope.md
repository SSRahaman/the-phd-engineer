# Drop, RAII, and scope

## Contents
- Deterministic cleanup: why Rust needs no GC
- The `Drop` trait
- Exact drop-order rules (this is where "obviously" gets you in trouble)
- Temporary scopes and temporary lifetime extension
- Why you can't call `.drop()` — and what to call instead
- Building your own RAII guard
- `Drop` and panics/unwinding
- Pitfall table

## Deterministic cleanup: why Rust needs no GC

When a `String`'s owner goes out of scope, "Rust calls a special function for us. This
function is called `drop`, and it's where the author of `String` can put the code to
return the memory. Rust calls `drop` automatically at the closing curly bracket." That one
mechanism — the compiler statically knows, at every point in the program, exactly which
scope owns a value, and inserts a call to clean it up the instant that scope ends — is the
entire reason Rust doesn't need a garbage collector, and it's also why Rust cleanup is not
probabilistic or delayed the way GC finalizers are. This pattern (tie a resource's
lifetime to a stack-allocated owner's scope, clean up in the destructor) is **RAII**
("Resource Acquisition Is Initialization"), a term borrowed from C++ — Rust's ownership
model makes RAII the *only* way anything gets cleaned up, not an opt-in convention.

## The `Drop` trait

Implement `Drop` to run custom logic — release a lock, flush a buffer, delete a temp file,
log a shutdown — exactly once, exactly when the value's owner's scope ends:

```rust
struct CustomSmartPointer {
    data: String,
}

impl Drop for CustomSmartPointer {
    fn drop(&mut self) {
        println!("Dropping CustomSmartPointer with data `{}`!", self.data);
    }
}

fn main() {
    let c = CustomSmartPointer { data: String::from("my stuff") };
    let d = CustomSmartPointer { data: String::from("other stuff") };
    println!("CustomSmartPointers created");
}
```

Output:

```
CustomSmartPointers created
Dropping CustomSmartPointer with data `other stuff`!
Dropping CustomSmartPointer with data `my stuff`!
```

`d` — declared **second** — drops **first**. That's the headline rule (below), and it's
also the whole reason `Drop::drop` takes `&mut self`, not `self` by value: Rust itself
calls `drop`, exactly once, automatically, at the right point in the deallocation
sequence — user code never gets to take ownership of a value specifically to destroy it.

## Exact drop-order rules

*The Book*'s "reverse declaration order" is correct as a rule of thumb, but the Reference
specifies several more precise rules that matter once you're past toy examples — nesting
structs, tuples, arrays, and function parameters all have their own sub-rules, and getting
this wrong is a real source of production bugs (a guard dropped too early, a lock released
before the data it protects is done being written).

The examples below all reuse one small helper — a tuple struct that prints its label when
dropped, so the drop order is visible instead of implied:

```rust
struct Noisy(&'static str);

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("dropping {}", self.0);
    }
}
```

**Local variables in a scope drop in reverse order of declaration:**

```rust
fn main() {
    let declared_first = Noisy("outer, dropped last");
    {
        let declared_in_block = Noisy("inner, dropped when block ends");
    }
    let declared_last = Noisy("outer, dropped first");
    // drop order at end of main: declared_last, declared_first
    // (declared_in_block already dropped when its block closed)
}
```

**Struct/tuple/enum fields drop in declaration order** (not reverse) — this is the
sub-rule people get backwards, because it's the opposite direction from the "variables in
a scope" rule above:

> "The fields of a struct are dropped in declaration order. The fields of the active enum
> variant are dropped in declaration order. The fields of a tuple are dropped in order."

```rust
struct Two(Noisy, Noisy);

fn main() {
    let pair = Two(Noisy("field 0"), Noisy("field 1"));
    // drops: field 0 first, then field 1 — DECLARATION order, not reverse
}
```

If the outer type itself implements `Drop`, its `drop` method runs **first**, then its
fields are dropped recursively in declaration order — the full definition of "the
destructor of a type `T`" per the Reference is: (1) if `T: Drop`, call `<T as
Drop>::drop`; (2) recursively run the destructor of every field, in the orders above.

**Arrays and owned slices drop first element to last:**

```rust
fn main() {
    let arr = [Noisy("0"), Noisy("1"), Noisy("2")];
    // drops 0, then 1, then 2
}
```

**Function parameters drop last, after every local binding in the body, in reverse
parameter order** — and patterns within a single parameter drop in the order the pattern
binds them:

```rust
fn f((x, _): (Noisy, Noisy), (_, y): (Noisy, Noisy)) {}

fn main() {
    f((Noisy("0"), Noisy("1")), (Noisy("2"), Noisy("3")));
    // drop order: 3, 2, 0, 1
    // — y (from param 2) first, then param 2's un-named piece, then x (from param 1),
    //   then param 1's un-named piece. Parameters as a whole are in the function's
    //   scope for its entire body, so they always outlive every local.
}
```

Don't try to memorize that exact interleaving — the operational takeaway is: **never
structure production cleanup logic (lock release order, file-handle close order) to depend
on the fine-grained order of destructuring-pattern bindings inside a parameter list.** Bind
explicitly to named locals in the order you need, and rely only on the two rules that are
easy to hold in your head: reverse-declaration for plain locals, declaration-order for
struct/tuple/array fields.

## Temporary scopes and temporary lifetime extension

A **temporary** — the result of an expression with no `let` binding of its own, like the
`String::from("x")` in `foo(&String::from("x"))` — is dropped at the end of its
**temporary scope**, which the Reference defines as the smallest enclosing one of: the
whole function, a statement, an `if`/`while`/`loop` body, the `else` block, a `match` arm's
guard-and-body, or (as of the 2024 edition) the tail expression of a block. In practice,
for a bare statement, that means: **the temporary is dropped at the end of that
statement** — i.e., usually immediately, which is exactly what makes `bar(&foo())`-shaped
code trip E0716 (see `common-errors-and-fixes.md`).

**Temporary lifetime extension** is the specific, narrow exception: when a `let`
statement's pattern binds by reference (`let x = &expr;`, `let ref x = expr;`) and the
initializer is an "extending expression" (the borrow itself, or the operand of a cast/
struct/tuple/array literal, etc.), the temporary's scope is extended to match the
enclosing block instead of ending at the statement:

```rust
fn main() {
    let x = &mut 0;
    // Ordinarily the temporary `0` would be dropped at the end of this statement.
    // Because the pattern is `x = &mut <temporary>`, the temporary's life is extended
    // to the end of the enclosing block instead.
    println!("{x}");
}
```

```rust
fn temp() -> i32 { 0 }

fn main() {
    let x = &temp();                          // extending — borrow of a call result: fine
    println!("{x}");

    let x = core::convert::identity(&temp());  // NOT extending — the borrow is buried inside
    println!("{x}");                           // a function-call argument, not the direct
                                                 // initializer — this is an E0716-shaped error
}
```

The rule of thumb: extension only reaches through a *direct* borrow/literal wrapping the
temporary in the `let` initializer. The moment the temporary passes through a function
call (even an identity function), extension stops applying, and you're back to "dropped at
the end of the statement." When in doubt, bind the temporary to its own named `let`
first — that's always unambiguous and always extends correctly, because a named local's
scope rule (reverse-declaration-order, ending at the enclosing block) is simple.

The 2024 edition changed two temporary-scope details worth knowing if you're comparing
behavior across editions: `if let` temporaries are now dropped **before** the `else`
block runs (previously they lived through it), and temporaries inside a block's **tail
expression** are now dropped immediately after that expression evaluates, rather than
lingering to the end of the enclosing statement.

## Why you can't call `.drop()` — and what to call instead

```rust
let c = CustomSmartPointer { data: String::from("some data") };
c.drop(); // error[E0040]: explicit use of destructor method
```

```
error[E0040]: explicit use of destructor method
  --> src/main.rs:16:7
   |
16 |     c.drop();
   |       ^^^^ explicit destructor calls not allowed
   |
help: consider using `drop` function
   |
16 -     c.drop();
16 +     drop(c);
   |
```

Rust still runs `Drop::drop` automatically when `c`'s scope ends — if manual `.drop()`
calls were allowed, that automatic call would run *again* on the same value, a double
free/double-cleanup by construction. The library-level answer is `std::mem::drop`, a
free function (not a method) that just takes ownership of its argument and does nothing
else with it — the argument gets moved in, and *its* scope (the function body of `drop`)
ends immediately, triggering the real destructor exactly once, right there, instead of at
the end of the enclosing scope:

```rust
fn main() {
    let c = CustomSmartPointer { data: String::from("some data") };
    println!("CustomSmartPointer created");
    drop(c); // force cleanup now — e.g., release a lock before more code in this scope runs
    println!("CustomSmartPointer dropped before the end of main");
}
```

This is the standard idiom for "I need this resource released before its lexical scope
naturally ends" — a `MutexGuard` you want to release before a slow operation later in the
same function, a file handle you want flushed and closed before opening another one, a
lock you must drop before recursing.

## Building your own RAII guard

The pattern behind `std::sync::MutexGuard`, `Vec::drain`, and countless crate-level
"scope guard" utilities is: return a small `Drop`-implementing struct from a setup
function, and put the teardown logic in its `drop`. Callers get automatic, panic-safe
cleanup with no `try`/`finally` syntax, because it's just ownership + `Drop`:

```rust
struct LoggingGuard {
    name: &'static str,
}

impl Drop for LoggingGuard {
    fn drop(&mut self) {
        println!("[{}] scope exited", self.name);
    }
}

fn enter(name: &'static str) -> LoggingGuard {
    println!("[{name}] scope entered");
    LoggingGuard { name }
}

fn do_work() {
    let _guard = enter("do_work"); // bound to `_guard` so it lives to the end of do_work,
                                     // not `_` which would drop it immediately (see below)
    println!("working...");
    // "[do_work] scope exited" prints here, even if an early `return` or `?` fires above,
    // because Drop runs during unwinding too (see next section).
}
```

**`let _guard = ...` vs `let _ = ...` is a common footgun**: `_guard` is a real binding
that lives to the end of its scope like any other variable, so the guard drops at the
*right* time. `let _ = enter(...)` binds to the wildcard pattern, which drops the value
**immediately** (the RAII guard's whole purpose — living until the end of the block — is
defeated). If you don't need the guard's value but do need it alive, name it (even with a
leading underscore to silence "unused variable") — never use bare `_`.

## `Drop` and panics/unwinding

By default, a panic **unwinds** the stack (unless the crate is built with
`panic = "abort"` in its profile), and unwinding runs every live value's destructor on the
way up, exactly as if each enclosing scope had returned normally — this is precisely why
RAII guards are also the idiomatic way to guarantee cleanup runs even when a function
panics partway through, with no explicit error-path bookkeeping. Two things worth flagging
explicitly rather than assuming:

- If a **second** panic occurs *while unwinding from a first panic* (e.g., inside a
  `Drop::drop` implementation that itself panics), the process aborts immediately — Rust
  does not attempt to unwind through a double panic. Keep `Drop` implementations
  panic-free; treat a panicking destructor as a bug.
- With `panic = "abort"` configured, no unwinding happens at all on panic, and destructors
  for still-live values are **not** guaranteed to run — don't rely on `Drop`-based cleanup
  (e.g., "this temp file always gets deleted") being reachable in an abort-on-panic build
  without separately verifying that build configuration.

## Pitfall table

| Situation | What happens | Fix |
|---|---|---|
| Assuming struct fields drop in reverse order like locals do | They drop in **declaration** order — the opposite convention | Don't rely on field drop order for correctness; if order matters, make it explicit (e.g., an `Option<T>` you `.take()` and drop manually in the right sequence) |
| `c.drop()` | E0040 — explicit destructor calls forbidden | `drop(c)` (the free function, `std::mem::drop`) |
| `let _ = make_guard();` | Guard drops immediately — RAII cleanup fires at the wrong time (right away) | `let _guard = make_guard();` — name it, even with a leading underscore |
| `let p = bar(&foo());` where `bar` returns a reference into its argument | E0716 — the temporary from `foo()` drops at the end of the statement, before `p` is used | Bind the temporary first: `let v = foo(); let p = bar(&v);` |
| Panicking inside `Drop::drop` | Aborts the process immediately if already unwinding from another panic | Keep destructors infallible; log-and-swallow errors rather than panicking/unwrapping inside `drop` |
| Relying on `Drop` running under `panic = "abort"` | Not guaranteed — abort skips unwinding and destructor calls | Verify the panic strategy in `Cargo.toml`/profile before depending on cleanup-on-panic |
