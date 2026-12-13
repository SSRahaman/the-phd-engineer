# A real dependency-skew failure — and its one-line fix

Every command and error message on this page is copied verbatim from an actual
`cargo build` run against Cargo/rustc **1.97.1** (2026-07-19), in a two-crate workspace
built specifically to reproduce this failure. Nothing here is reconstructed from memory
or paraphrased from documentation — this is what the compiler really says.

## Table of contents

1. [The setup: two crates, two majors of the same dependency](#the-setup-two-crates-two-majors-of-the-same-dependency)
2. [The failure, verbatim](#the-failure-verbatim)
3. [Reading the error](#reading-the-error)
4. [Diagnosing it with `cargo tree -d`](#diagnosing-it-with-cargo-tree--d)
5. [The fix](#the-fix)
6. [Verified clean afterward](#verified-clean-afterward)
7. [Why this class of bug is dangerous](#why-this-class-of-bug-is-dangerous)
8. [Catching it before it ships](#catching-it-before-it-ships)

## The setup: two crates, two majors of the same dependency

A two-member workspace: `cardstock-core` (a library with a generic shuffle function)
and `cardstock-cli` (a binary that calls it). `rand` shipped a semver-major bump from
**0.8.7 to 0.9.5** that renamed `Rng::gen_range` to `Rng::random_range` and
`rand::thread_rng()` to `rand::rng()` — a real, current break (`gen` became a reserved
keyword in edition 2024, so `rand` 0.9 had to rename every method starting with `gen`).
`cardstock-core` was written against 0.8 and never updated; `cardstock-cli` had `rand`
added independently — by a different contributor, or `cargo add rand` grabbing whatever
is newest today — landing on 0.9. Neither `Cargo.toml` uses `[workspace.dependencies]`
yet:

```toml
# Cargo.toml (workspace root)
[workspace]
resolver = "3"
members = ["cardstock-core", "cardstock-cli"]
```

```toml
# cardstock-core/Cargo.toml
[package]
name = "cardstock-core"
version = "0.3.0"
edition = "2024"

[dependencies]
rand = "0.8"
```

```rust
// cardstock-core/src/lib.rs
use rand::Rng;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Card {
    pub rank: u8,
    pub suit: u8,
}

pub struct Deck(Vec<Card>);

impl Deck {
    pub fn new() -> Self {
        let cards = (0..4)
            .flat_map(|suit| (1..=13).map(move |rank| Card { rank, suit }))
            .collect();
        Deck(cards)
    }

    /// Fisher-Yates shuffle, generic over any RNG the caller already has.
    pub fn shuffle<R: Rng + ?Sized>(&mut self, rng: &mut R) {
        let n = self.0.len();
        for i in (1..n).rev() {
            let j = rng.gen_range(0..=i); // rand 0.8 API
            self.0.swap(i, j);
        }
    }
}
```

```toml
# cardstock-cli/Cargo.toml
[package]
name = "cardstock-cli"
version = "0.3.0"
edition = "2024"

[dependencies]
cardstock-core = { path = "../cardstock-core" }
rand = "0.9"
```

```rust
// cardstock-cli/src/main.rs
use cardstock_core::Deck;

fn main() {
    let mut deck = Deck::new();
    let mut rng = rand::rng(); // rand 0.9 API
    deck.shuffle(&mut rng);
    println!("shuffled");
}
```

Nothing here looks wrong in isolation. `cardstock-core` compiles alone. `cardstock-cli`
compiles alone if you stub out the `shuffle` call. The bug only exists at the seam.

## The failure, verbatim

```text
$ cargo build
    Updating crates.io index
     Locking 21 packages to latest Rust 1.97.1 compatible versions
      Adding rand v0.8.7 (available: v0.10.2)
      Adding rand v0.9.5 (available: v0.10.2)
 Downloading crates ...
  [...]
   Compiling rand v0.9.5
   Compiling rand v0.8.7
   Compiling cardstock-core v0.3.0 (/.../cardstock-core)
   Compiling cardstock-cli v0.3.0 (/.../cardstock-cli)
error[E0277]: the trait bound `ThreadRng: rand::rng::Rng` is not satisfied
   --> cardstock-cli/src/main.rs:6:18
    |
  6 |     deck.shuffle(&mut rng);
    |          ------- ^^^^^^^^ the trait `rand_core::RngCore` is not implemented for `ThreadRng`
    |          |
    |          required by a bound introduced by this call
    |
note: there are multiple different versions of crate `rand_core` in the dependency graph
   --> /Users/.../rand_core-0.6.4/src/lib.rs:142:1
    |
142 | pub trait RngCore {
    | ^^^^^^^^^^^^^^^^^ this is the expected trait
    |
   ::: /Users/.../rand_core-0.9.5/src/lib.rs:130:1
    |
130 | pub trait RngCore {
    | -----------------
    | |
    | this is the found trait
    | this is the found trait
    = help: you can use `cargo tree` to explore your dependency tree
    = help: the following other types implement trait `rand_core::RngCore`:
              &'a mut R
              Box<R>
              rand::rngs::adapter::read::ReadRng<R>
              rand::rngs::adapter::reseeding::ReseedingRng<R, Rsdr>
              rand::rngs::mock::StepRng
              rand::rngs::std::StdRng
              rand::rngs::thread::ThreadRng
              rand_chacha::chacha::ChaCha12Rng
            and 5 others
    = note: there are multiple different versions of crate `rand` in the dependency graph
    = help: you can use `cargo tree` to explore your dependency tree
    = note: required for `ThreadRng` to implement `rand::rng::Rng`
note: required by a bound in `Deck::shuffle`
   --> cardstock-core/src/lib.rs:20:23
    |
 20 |     pub fn shuffle<R: Rng + ?Sized>(&mut self, rng: &mut R) {
    |                       ^^^ required by this bound in `Deck::shuffle`

For more information about this error, try `rustc --explain E0277`.
error: could not compile `cardstock-cli` (bin "cardstock-cli") due to 1 previous error
```

(Paths abbreviated to `.../` here for readability; the actual output includes full
absolute paths into `~/.cargo/registry`.)

## Reading the error

Two things are true simultaneously, and the error is telling you both:

1. **Both crates individually compile.** `rand::rng()` returns a real `ThreadRng` that
   really implements `rand_core::RngCore` — just the **0.9.5** copy of that trait.
   `Deck::shuffle`'s `R: Rng` bound really is satisfiable — just by types implementing
   the **0.8.7** copy of `Rng`. Neither line is wrong on its own.
2. **They're not the same trait.** Cargo happily builds `rand_core` 0.6.4 (0.8's
   dependency) *and* `rand_core` 0.9.5 (0.9's own version requirement, since `rand_core`
   0.9 doesn't satisfy a `^0.6` requirement and vice versa — that's what a semver-major
   bump means) side by side in one dependency graph. Rustc treats `rand_core 0.6.4::RngCore`
   and `rand_core 0.9.5::RngCore` as two completely unrelated traits that happen to share
   a name and a source path, because from the type system's perspective, they are —
   there's nothing connecting them. The two `note:`s — *"there are multiple different
   versions of crate `rand_core`/`rand` in the dependency graph"* — are rustc's own
   built-in recognition of exactly this situation (tracked historically as
   [rust-lang/cargo#8178](https://github.com/rust-lang/cargo/issues/8178); the compiler
   has gotten progressively better at surfacing this note rather than just a bare
   "trait not satisfied").

This is not a `cardstock-core` bug and not a `cardstock-cli` bug in isolation — it's a
property of the *pair*, which is exactly the class of bug per-crate code review can't
catch and only shows up when someone actually builds the whole workspace.

## Diagnosing it with `cargo tree -d`

Before even looking at the compiler error, `cargo tree -d` (`--duplicates`) finds this
directly:

```text
$ cargo tree -d
getrandom v0.2.17
└── rand_core v0.6.4
    ├── rand v0.8.7
    │   └── cardstock-core v0.3.0 (/.../cardstock-core)
    │       └── cardstock-cli v0.3.0 (/.../cardstock-cli)
    └── rand_chacha v0.3.1
        └── rand v0.8.7 (*)

getrandom v0.3.4
└── rand_core v0.9.5
    ├── rand v0.9.5
    │   └── cardstock-cli v0.3.0 (/.../cardstock-cli)
    └── rand_chacha v0.9.0
        └── rand v0.9.5 (*)

rand v0.8.7 (*)
rand v0.9.5 (*)
rand_chacha v0.3.1 (*)
rand_chacha v0.9.0 (*)
rand_core v0.6.4 (*)
rand_core v0.9.5 (*)
```

Every duplicated package in the graph, `rand` included, appears twice with the crate(s)
that pulled in each version shown underneath. `cardstock-core` depends on the `0.8.7`
line; `cardstock-cli` depends on both — its own direct `0.9.5` requirement, plus a
transitive `0.8.7` through `cardstock-core`. **Not every duplicate in this list is a
problem** — a duplicated *leaf* dependency that never crosses a public API boundary
(nothing in this list besides `rand` itself fits that today, but in general: two crates
each pulling a different version of a pure-implementation-detail dependency neither one
exposes) only costs compile time and binary size, not a compile error. `rand` is a
problem specifically because `cardstock-core::Deck::shuffle`'s signature *exposes*
`rand::Rng` in its public API — the duplication crosses a crate boundary through a
public type.

## The fix

Move `rand` into `[workspace.dependencies]`, have both members inherit it, and — since
the team is fixing this anyway — take the version bump all the way to 0.9 everywhere
rather than pinning back down to 0.8:

```toml
# Cargo.toml (workspace root)
[workspace]
resolver = "3"
members = ["cardstock-core", "cardstock-cli"]

[workspace.dependencies]
rand = "0.9"
```

```toml
# cardstock-core/Cargo.toml
[package]
name = "cardstock-core"
version = "0.3.0"
edition = "2024"

[dependencies]
rand.workspace = true
```

```toml
# cardstock-cli/Cargo.toml
[package]
name = "cardstock-cli"
version = "0.3.0"
edition = "2024"

[dependencies]
cardstock-core = { path = "../cardstock-core" }
rand.workspace = true
```

```rust
// cardstock-core/src/lib.rs — one line changed
let j = rng.random_range(0..=i); // rand 0.9 API (was: rng.gen_range(0..=i))
```

That's the entire fix: one changed line of Rust (the renamed method) and two
`Cargo.toml`s now pointing at one shared version declaration. The next time `rand` needs
a version bump, it's a one-line change in the workspace root instead of a hunt through
every member's `Cargo.toml`.

## Verified clean afterward

```text
$ cargo build
   Compiling cardstock-core v0.3.0 (/.../cardstock-core)
   Compiling cardstock-cli v0.3.0 (/.../cardstock-cli)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 6.11s

$ cargo run -p cardstock-cli
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.01s
     Running `target/debug/cardstock-cli`
shuffled

$ cargo tree -d
warning: nothing to print.

To find dependencies that require specific target platforms, try to use option `--target all` first, and then narrow your search scope accordingly.

$ cargo tree
cardstock-cli v0.3.0 (/.../cardstock-cli)
├── cardstock-core v0.3.0 (/.../cardstock-core)
│   └── rand v0.9.5
│       ├── rand_chacha v0.9.0
│       │   ├── ppv-lite86 v0.2.21
│       │   │   └── zerocopy v0.8.54
│       │   └── rand_core v0.9.5
│       │       └── getrandom v0.3.4
│       │           ├── cfg-if v1.0.4
│       │           └── libc v0.2.186
│       └── rand_core v0.9.5 (*)
└── rand v0.9.5 (*)

cardstock-core v0.3.0 (/.../cardstock-core) (*)
```

One `rand`, one `rand_core`, zero duplicates, `cargo tree -d` prints nothing at all.

## Why this class of bug is dangerous

It is **not** a bug the moment the two versions diverge — it's a bug only once a type
or trait from the duplicated dependency crosses a public API boundary between the two
crates that disagree about its version. A workspace can carry duplicated majors of some
dependency for a long time with zero symptoms — extra compile time, a slightly larger
binary, nothing else — right up until someone adds a function whose signature mentions
that dependency's type, at which point every caller in a sibling crate on the "wrong"
version breaks at once, often for a reason the error message makes look unrelated (a
"trait not satisfied," not "you have two versions of a crate"). That gap between "when
the versions actually diverged" and "when it became a compile error" is what makes this
worth preventing structurally (`[workspace.dependencies]` everywhere a dependency's
types might ever cross a boundary) rather than reactively (fixing it only once the
error shows up) — by the time it shows up, the divergence may be old and the fix may
require reconciling weeks of independent upgrades instead of one line.

If *you* maintain the dependency in question and are the one shipping the breaking
release, there's an ecosystem-level mitigation worth knowing about even though it's out
of scope for an application workspace: the **"semver trick"** — publish the breaking
1.0 (say), then also publish a trivial point release of the old 0.x line that just
re-exports the new 1.0's types. Consumers stuck on 0.x get the same concrete types as
consumers on 1.0, without an application-level fix. That's a library-author technique,
not something `cardstock-cli`/`cardstock-core` can use on `rand` itself — for
application code the only real fix is what this page did: align the version.

## Catching it before it ships

- **`cargo tree -d` (or `cargo tree -d --workspace` from the root) as a CI step** turns
  this from "a confusing compile error someone hits eventually" into "a check that fails
  fast with an explicit list of what's duplicated," before anyone's public API even
  starts using the duplicated crate.
- **[`cargo-deny`](https://embarkstudios.github.io/cargo-deny/)'s `bans` check** can
  assert "at most one version of crate X" as a policy, enforced in CI, for dependencies
  you know must never fork — check its current `bans` config docs for the exact
  TOML shape, since this skill hasn't independently verified cargo-deny's full
  configuration schema the way it verified the `workspace = true` behavior above.
- **Default to `[workspace.dependencies]` for anything used by more than one member**,
  especially anything whose types appear in a `pub fn` signature — not as a blanket
  style rule for its own sake, but because it's the one change that makes this entire
  class of bug structurally impossible instead of merely detectable.
