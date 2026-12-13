# Smart pointers and interior mutability

## Contents
- Decision table: which type do I reach for
- `Box<T>`: single ownership, heap-allocated
- `Rc<T>`: shared ownership, single-threaded
- `Weak<T>`: breaking `Rc` cycles
- `Arc<T>`: shared ownership, thread-safe
- `Cell<T>`: interior mutability with no runtime check
- `RefCell<T>`: interior mutability with a runtime check
- The `Rc<RefCell<T>>` pattern
- Pitfall table

## Decision table: which type do I reach for

| You need... | Reach for | Why |
|---|---|---|
| One owner, heap-allocated, known size at the type level | `Box<T>` | Cheapest indirection; needed for recursive types and unsized/trait-object values |
| Multiple owners, single-threaded, read-mostly | `Rc<T>` | Non-atomic refcount — cheap, but not `Send` |
| Multiple owners, across threads | `Arc<T>` | Atomic refcount — safe to share, costs more than `Rc` |
| A back-reference in a shared owning graph (parent↔child) | `Weak<T>` (paired with `Rc`/`Arc`) | Doesn't count toward ownership — prevents cycles from leaking |
| Mutate a `Copy` value through a shared reference, single-threaded | `Cell<T>` | Zero runtime check, but only moves values in/out whole — no `&mut T` to the inside |
| Mutate a non-`Copy` value through a shared reference, single-threaded | `RefCell<T>` | Runtime-checked borrows, panics on violation instead of a compile error |
| Shared, mutable, single-threaded (a graph/tree with backpointers, an observer list, mock objects in tests) | `Rc<RefCell<T>>` | Combines shared ownership with interior mutability |
| Any of the above, but across threads | `Arc<Mutex<T>>` / `Arc<RwLock<T>>` | Out of scope here — see the concurrency skill in this collection |

## `Box<T>`: single ownership, heap-allocated

`Box<T>` puts a value on the heap and gives you a single, owning, `T`-sized-on-the-stack
handle to it. Per *The Book*, boxes earn their keep in three situations: (1) a type whose
size can't be known at compile time, used somewhere that needs a known size; (2) a large
value you want to move without copying its bytes; (3) you only care that a value
implements some trait, not its concrete type (trait objects).

**Recursive types are the canonical (1).** This does not compile:

```rust
enum List {
    Cons(i32, List),
    Nil,
}
```

```
error[E0072]: recursive type `List` has infinite size
 --> src/main.rs:1:1
  |
1 | enum List {
  | ^^^^^^^^^
2 |     Cons(i32, List),
  |               ---- recursive without indirection
  |
help: insert some indirection (e.g., a `Box`, `Rc`, or `&`) to break the cycle
```

A `List` that directly contains a `List` would need infinite space to represent — the
compiler can't compute `size_of::<List>()`. A `Box<List>` is just a pointer, always one
word, regardless of what it points to, so the recursion becomes representable:

```rust
enum List {
    Cons(i32, Box<List>),
    Nil,
}

use List::{Cons, Nil};
let list = Cons(1, Box::new(Cons(2, Box::new(Cons(3, Box::new(Nil))))));
```

`Box<T>` implements `Deref` (so you can use a `Box<T>` mostly like a `T` — method calls
auto-deref through it) and `Drop` (the heap allocation is freed when the `Box` itself goes
out of scope) — it is the simplest smart pointer specifically because it adds *only*
heap-indirection semantics on top of ordinary single-ownership move rules; nothing about
`Box<T>`'s ownership rules differ from an owned `T`.

## `Rc<T>`: shared ownership, single-threaded

`Box<T>` enforces single ownership just like any other owned value — you cannot have two
`Box`es pointing at the same allocation with both able to drop it. Some shapes genuinely
need multiple simultaneous owners (a graph where several nodes reference a shared value; a
tree the caller wants to read from multiple places). Trying this with `Box`/plain
ownership fails at the *first* attempt to use the value a second time:

```rust
enum List { Cons(i32, Box<List>), Nil }
use List::{Cons, Nil};

let a = Cons(5, Box::new(Cons(10, Box::new(Nil))));
let b = Cons(3, Box::new(a));
let c = Cons(4, Box::new(a)); // error[E0382]: use of moved value: `a` — already moved into `b`
```

`Rc<T>` ("reference counted") replaces single ownership with a shared, counted ownership:
the value is dropped only when the **last** `Rc` pointing at it is dropped.

```rust
use std::rc::Rc;
enum List { Cons(i32, Rc<List>), Nil }
use List::{Cons, Nil};

let a = Rc::new(Cons(5, Rc::new(Cons(10, Rc::new(Nil)))));
let b = Cons(3, Rc::clone(&a));
let c = Cons(4, Rc::clone(&a)); // fine — a is shared, not moved
```

**`Rc::clone(&a)`, not `a.clone()`, is the convention** — both compile to the identical
call, but `Rc::clone(&a)` only ever increments the reference count (`O(1)`, no deep copy),
so spelling it as the associated function makes that cheapness visually obvious at every
call site, distinct from a `.clone()` you'd have to check the type of to know the cost of.

```rust
use std::rc::Rc;

let a = Rc::new(5);
println!("count = {}", Rc::strong_count(&a)); // 1
let b = Rc::clone(&a);
println!("count = {}", Rc::strong_count(&a)); // 2
{
    let c = Rc::clone(&a);
    println!("count = {}", Rc::strong_count(&a)); // 3
} // c drops here
println!("count = {}", Rc::strong_count(&a)); // back to 2
```

The count decrements automatically via `Rc<T>`'s own `Drop` implementation — you never
manage it by hand. **`Rc<T>` only gives out `&T`, never `&mut T`** — with multiple owners,
allowing any one of them to mutate through the shared pointer would be exactly the
`&`/`&mut` aliasing violation the borrow checker exists to prevent, just laundered through
a reference count instead of a lexical scope. If you need to mutate data that's also
shared via `Rc`, you need interior mutability (`RefCell<T>`, below) *inside* the `Rc`, not
instead of it. **`Rc<T>` is single-threaded only** — it is not `Send`, and using it across
threads is a compile error, not a runtime hazard; the compiler catches it. For the
multi-threaded equivalent, see `Arc<T>` below.

## `Weak<T>`: breaking `Rc` cycles

`Rc<T>`'s count-reaches-zero-then-drop rule has a sharp edge: if two `Rc`s form a cycle (A
strongly owns B, B strongly owns A), neither count ever reaches zero, even after every
external reference is gone — a permanent memory leak, invisible to the borrow checker
because it's a runtime property, not a compile-time one.

`Weak<T>` is a non-owning reference to an `Rc`-managed allocation: it does **not** count
toward the strong count, so it cannot keep the value alive by itself, and it cannot itself
create a cycle that leaks. Get one with `Rc::downgrade(&rc)`; get the value back (if it's
still alive) with `.upgrade()`, which returns `Option<Rc<T>>` — `None` if every strong
owner has already dropped the value:

```rust
use std::rc::{Rc, Weak};

let five = Rc::new(5);
let weak_five: Weak<i32> = Rc::downgrade(&five);

assert!(weak_five.upgrade().is_some()); // still alive — five is still an owner

drop(five);
assert!(weak_five.upgrade().is_none()); // gone — nothing left to upgrade to
```

The standard shape for a tree/graph with backpointers: **strong `Rc` pointers down** (parent
→ child, "owns"), **`Weak` pointers up** (child → parent, "refers to but doesn't own") —
this way, dropping the root drops everything beneath it, and no cycle of strong pointers
ever forms.

## `Arc<T>`: shared ownership, thread-safe

`Arc<T>` ("atomically reference counted") is `Rc<T>`'s multi-threaded sibling: identical
shared-ownership API, but the reference count is updated with atomic operations instead of
plain integer increments, which is what makes cloning and dropping an `Arc` safe to do
concurrently from multiple threads.

```rust
use std::sync::Arc;
use std::thread;

let five = Arc::new(5);
for _ in 0..10 {
    let five = Arc::clone(&five);
    thread::spawn(move || {
        println!("{five:?}");
    });
}
```

`Arc<T>` implements `Send`/`Sync` when `T: Send + Sync` — but sharing the *pointer* safely
across threads says nothing about whether mutating the *data* is safe: "`Arc<T>` makes it
thread safe to have multiple ownership of the same data, but it doesn't add thread safety
to its data." Wrapping a `RefCell<T>` in an `Arc` does not make it safe to mutate from
multiple threads — `RefCell<T>`'s borrow tracking is plain (non-atomic) integers, exactly
as unsound under concurrent access as the data it protects would be with no protection at
all. The thread-safe interior-mutability types (`Mutex<T>`, `RwLock<T>`) are covered in
this collection's concurrency skill, not here — the rule to internalize at the ownership
layer is simply: **`Rc` pairs with `RefCell`/`Cell`; `Arc` pairs with `Mutex`/`RwLock`, never
`RefCell`/`Cell`.** Use `Rc<T>` (not `Arc<T>`) whenever you're not actually sharing across
threads — the atomic operations `Arc` needs are real, measurable overhead you don't want
to pay for nothing.

## `Cell<T>`: interior mutability with no runtime check

**Interior mutability** is the pattern of mutating data through a shared (`&T`) reference
— normally forbidden by the exclusivity rule, made safe here by moving the check
somewhere other than "the compiler statically verifies no other `&`/`&mut` exists."
`Cell<T>` is the cheapest form: it never hands out a reference to its contents at all, so
there's nothing to alias — every access is a full value in or out.

```rust
use std::cell::Cell;

struct SomeStruct {
    regular_field: u8,
    special_field: Cell<u8>,
}

let my_struct = SomeStruct { regular_field: 0, special_field: Cell::new(1) };
my_struct.special_field.set(100);              // mutation through &my_struct, not &mut
assert_eq!(my_struct.special_field.get(), 100);
```

Key methods: `get(&self) -> T` (requires `T: Copy` — it can only return a *copy* of the
value, since it never gives out `&T`), `set(&self, val: T)`, `replace(&self, val: T) -> T`,
`take(&self) -> T` (requires `T: Default`, leaves `T::default()` behind), `into_inner(self)
-> T` (consumes the `Cell`). Because `Cell<T>` never issues borrows into `T`, it can never
panic and has zero runtime tracking cost — but it also means you can't get `&T`/`&mut T`
to the *inside* of the value; you can only replace the whole thing. That makes it a poor
fit for anything beyond small `Copy` types (counters, flags, small IDs) — it's genuinely
free, but genuinely limited.

## `RefCell<T>`: interior mutability with a runtime check

`RefCell<T>` gives you real `&T`/`&mut T` borrows into non-`Copy` data through a shared
`&RefCell<T>`, by tracking outstanding borrows **at runtime** instead of compile time —
same exclusivity rule (either any number of shared borrows, or exactly one exclusive
borrow), just enforced with a counter and a panic instead of a compiler error:

```rust
use std::cell::RefCell;

let value = RefCell::new(vec![1, 2, 3]);
{
    let mut v = value.borrow_mut(); // RefMut<Vec<i32>> — behaves like &mut Vec<i32>
    v.push(4);
} // the mutable borrow is released here
println!("{:?}", value.borrow()); // Ref<Vec<i32>> — behaves like &Vec<i32>
```

`borrow()` returns `Ref<T>`, `borrow_mut()` returns `RefMut<T>` — both `Deref` (and
`RefMut` also `DerefMut`) to behave like ordinary references, and both decrement
`RefCell`'s internal borrow counter when they're dropped. Violating the rule at runtime
doesn't return a `Result` you're expected to check — it **panics**:

```rust
use std::cell::RefCell;

let value = RefCell::new(5);
let _one = value.borrow_mut();
let _two = value.borrow_mut(); // panics: "RefCell already borrowed"
```

(A conflicting `borrow()` against an outstanding `borrow_mut()` panics with the mirror
message, "RefCell already mutably borrowed" — verified against 1.97.1; treat the exact
wording as subject to change across versions and match on the panic occurring, not the
string, in any code that needs to react to it.)

This is the standard example use case — a trait method takes `&self` (by the trait's own
contract) but the implementation genuinely needs to mutate some bookkeeping state, e.g. a
test mock recording calls:

```rust
use std::cell::RefCell;

pub trait Messenger {
    fn send(&self, msg: &str);
}

struct MockMessenger {
    sent_messages: RefCell<Vec<String>>,
}

impl Messenger for MockMessenger {
    fn send(&self, message: &str) {
        self.sent_messages.borrow_mut().push(String::from(message)); // mutate via &self
    }
}
```

`RefCell<T>` requires `T` to have a single owner (it doesn't add sharing by itself — that's
`Rc`'s job); it is, like `Rc<T>`, single-threaded only (not `Sync`).

## The `Rc<RefCell<T>>` pattern

Combine the two and you get what neither provides alone: **multiple owners** that can
**all mutate** the shared value, checked at runtime.

```rust
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Debug)]
enum List {
    Cons(Rc<RefCell<i32>>, Rc<List>),
    Nil,
}
use List::{Cons, Nil};

let value = Rc::new(RefCell::new(5));

let a = Rc::new(Cons(Rc::clone(&value), Rc::new(Nil)));
let b = Cons(Rc::new(RefCell::new(3)), Rc::clone(&a));
let c = Cons(Rc::new(RefCell::new(4)), Rc::clone(&a));

*value.borrow_mut() += 10;

println!("a after = {a:?}"); // Cons(RefCell { value: 15 }, Nil)
println!("b after = {b:?}"); // Cons(RefCell { value: 3 }, Cons(RefCell { value: 15 }, Nil))
println!("c after = {c:?}"); // Cons(RefCell { value: 4 }, Cons(RefCell { value: 15 }, Nil))
```

`a`, `b`, and `c` all observe the update through `value`, because they all share the same
`Rc<RefCell<i32>>` allocation — this is the idiomatic Rust answer to "I need a value that
several owners can both read and write," the same shape a garbage-collected language gives
you by default and Rust makes you opt into explicitly. It's the standard base for
observer lists, shared caches, parent/child trees with mutable node data, and GUI widget
trees in immediate-mode-adjacent designs — anywhere the ownership graph genuinely isn't a
tree with one owner per node. It is also, per the RFC-2229-era community discussion, the
type most often reached for when the borrow checker's "contagious borrowing" (borrowing a
child indirectly borrows every ancestor) makes an otherwise-sound design hard to express
with plain references — reach for it deliberately, though, not as a reflex the first time
the checker pushes back; a narrower scope or a restructured API is often simpler and
compile-time checked.

## Pitfall table

| Situation | What happens | Fix |
|---|---|---|
| Two `Rc`s forming an ownership cycle | Neither's count ever reaches 0 — permanent leak, no compiler warning | Make one direction `Weak<T>` (typically child→parent) |
| `Rc<T>` used across `thread::spawn` | Compile error — `Rc<T>` isn't `Send` | Use `Arc<T>` |
| `Arc<RefCell<T>>` mutated from multiple threads | Compiles, but is unsound / a data race waiting to happen — `RefCell`'s counter isn't atomic | Use `Arc<Mutex<T>>` or `Arc<RwLock<T>>` instead |
| Overlapping `borrow_mut()` calls (e.g., recursive function, or one held across a call that borrows again) | Runtime panic: `RefCell already borrowed` | Shrink the borrow's scope (drop the guard before recursing/calling out), or restructure so only one borrow is live at a time |
| Reaching for `Rc<RefCell<T>>` on the first sign of a borrow-checker complaint | Works, but often papers over a design that a narrower scope or split-borrow method would fix at compile time | Try `references-borrowing-and-slices.md`'s split-borrow techniques first; use `Rc<RefCell<T>>` when the sharing is real, not just inconvenient |
| Calling `.get()` on a `Cell<T>` where `T` isn't `Copy` | Won't compile — `get` requires `T: Copy` | Use `RefCell<T>` instead, or `Cell::take`/`replace` if you can accept swapping in a placeholder |
