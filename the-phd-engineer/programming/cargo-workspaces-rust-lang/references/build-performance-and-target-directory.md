# Build performance: the shared `target/`, profiles, and workspace-hack

Profile scoping verified against
[`doc.rust-lang.org/cargo/reference/profiles.html`](https://doc.rust-lang.org/cargo/reference/profiles.html)
by compiling against Cargo 1.97.1; `cargo-hakari` version confirmed via crates.io,
2026-07-19.

## Table of contents

1. [Why the shared `target/` matters](#why-the-shared-target-matters)
2. [Relocating it: `CARGO_TARGET_DIR`](#relocating-it-cargo_target_dir)
3. [Building a subset: `-p` vs. `--workspace`](#building-a-subset--p-vs---workspace)
4. [`[profile]` only works in the root manifest — verified](#profile-only-works-in-the-root-manifest--verified)
5. [Per-dependency profile overrides](#per-dependency-profile-overrides)
6. [The real cost of whole-workspace feature unification](#the-real-cost-of-whole-workspace-feature-unification)
7. [`cargo-hakari` and the workspace-hack pattern](#cargo-hakari-and-the-workspace-hack-pattern)
8. [Other build-speed levers](#other-build-speed-levers)
9. [Pitfalls](#pitfalls)

## Why the shared `target/` matters

Every member of a workspace compiles into one `target/` directory at the workspace
root, not a `target/` per crate. From the Book's own walkthrough: with `adder`
(a binary) depending on `add_one` (a library) in the same workspace, `cargo build`
produces a single top-level `target/` containing both crates' artifacts — "this
structure helps avoid unnecessary rebuilding" because `add_one`'s compiled output is
directly available to `adder` without a separate, isolated build. A dependency shared by
several members — the common case with `[workspace.dependencies]` in play — is compiled
**once** for the whole workspace (per profile/feature-set combination, see below) rather
than once per member that happens to depend on it.

## Relocating it: `CARGO_TARGET_DIR`

The shared directory is still just a cache — safe to relocate or share across
checkouts:

```bash
# One-off
CARGO_TARGET_DIR=/fast-local-disk/cardstock-target cargo build

# Persistent, in .cargo/config.toml
```

```toml
# .cargo/config.toml
[build]
target-dir = "/fast-local-disk/cardstock-target"
```

Common reasons to do this: keeping build output off a network-mounted or slow-disk
project directory, or pointing multiple clones/worktrees of the same repo at one shared
cache (with the usual caveat that concurrent builds from two worktrees against the same
`target-dir` can contend for the same lock and artifacts).

## Building a subset: `-p` vs. `--workspace`

```bash
cargo build -p cardstock-cli          # only cardstock-cli (+ its dependencies)
cargo build --workspace               # every member
cargo test -p cardstock-core          # only cardstock-core's tests
cargo check --workspace               # fast type-check across everything
```

`-p`/`--package` (repeatable) narrows to specific members; `--workspace` (`--all` is a
deprecated alias) is explicit about wanting everything, overriding whatever
`default-members` would otherwise select — see
`references/workspace-root-and-member-layout.md` for exactly what runs with *no* flags
at all.

## `[profile]` only works in the root manifest — verified

The Cargo Reference states this plainly, and it holds in practice: *"Cargo only looks
at the profile settings in the `Cargo.toml` manifest at the root of the workspace.
Profile settings defined in dependencies will be ignored."* Note "dependencies" here
means any non-root manifest in the workspace, members included — putting this in
`cardstock-gui/Cargo.toml` has **zero effect**, silently, no warning:

```toml
# cardstock-gui/Cargo.toml — this table is completely ignored
[profile.release]
lto = true
```

The only place it takes effect is the workspace root:

```toml
# Cargo.toml (workspace root)
[profile.release]
lto = "thin"
codegen-units = 1
strip = true
```

Cargo's documented defaults for the two built-in profiles, for reference when deciding
what to override:

| Setting | `dev` | `release` |
|---|---|---|
| `opt-level` | 0 | 3 |
| `debug` | true | false |
| `lto` | false | false |
| `codegen-units` | 256 | 16 |
| `panic` | `unwind` | `unwind` |
| `strip` | `none` | `none` |

## Per-dependency profile overrides

You don't have to apply one setting workspace-wide. `[profile.<name>.package.<crate>]`
overrides a single dependency, and `[profile.<name>.package."*"]` sets a default for
**all** dependencies that aren't workspace members — a genuinely useful lever for dev
builds specifically: keep `opt-level = 0` for your own crates (fast rebuilds while
iterating) while still optimizing third-party dependencies you're not actively editing,
which are otherwise glacial at `opt-level = 0` (crypto, image codecs, regex engines):

```toml
# Cargo.toml (workspace root)
[profile.dev.package."*"]
opt-level = 2

# Or target one specific, known-slow dependency:
[profile.dev.package.rand_chacha]
opt-level = 3

# Pin to a specific version with Package ID Spec syntax if more than one is in the graph:
[profile.dev.package."rand_chacha:0.9.0"]
opt-level = 3
```

Workspace members themselves are never affected by the `"*"` wildcard — it only reaches
non-member dependencies, so your own crates keep the plain `dev` profile's fast,
unoptimized `opt-level = 0` while everything vendored from crates.io gets the speed-up.

## The real cost of whole-workspace feature unification

As covered in `references/resolver-versions-and-feature-unification.md`, feature
unification for a workspace build has historically applied across the **whole**
workspace, not just the packages you selected — `cargo build -p cardstock-cli` can still
end up compiling a dependency with a feature set shaped by `cardstock-gui`, a completely
different member you didn't ask to build. In terms of build performance specifically,
this shows up as: a dependency compiled with the *union* of every member's requested
features, even for a build that only touches one member — bigger compile units, more
generic-monomorphization work, and (worse) if any two members request feature sets that
Cargo can't unify into one build (rare, but real) you get the dependency compiled
*twice*, once per feature combination, doubling that dependency's contribution to build
time.

## `cargo-hakari` and the workspace-hack pattern

**`cargo-hakari` 0.9.38** (2026-05-21, confirmed via crates.io) manages a **workspace-hack
crate**: one extra, otherwise-empty member whose sole purpose is to depend on every
third-party crate the workspace uses, with the *union* of every feature any member ever
enables for it. Every real member then adds a normal dependency on the workspace-hack
crate. The effect: Cargo's feature unification, instead of being an invisible,
hard-to-predict side effect of which members you happen to be building, becomes explicit
and front-loaded — the union of features is computed once, encoded in one crate's
`Cargo.toml`, and every member pulls in dependencies pre-unified through it, so building
any single member no longer risks silently recompiling a shared dependency with a
different feature set than the last build used.

```toml
# workspace-hack/Cargo.toml (generated/managed by `cargo hakari generate`)
[package]
name = "workspace-hack"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
# populated automatically by `cargo hakari generate`/`cargo hakari update-workspace-hack`
# with the union of every feature every member enables for each shared dependency
```

```toml
# cardstock-cli/Cargo.toml — add this line to every real member
[dependencies]
workspace-hack = { path = "../workspace-hack" }
```

Typical workflow: `cargo install cargo-hakari`, `cargo hakari init` to scaffold the
`workspace-hack` crate and wire it into every member, then `cargo hakari generate` (to
refresh the hack crate's contents after adding/changing dependencies) and
`cargo hakari verify` in CI to catch drift — a member added a new feature to some shared
dependency and nobody re-ran `generate`. This is a workspace-scale optimization: the
setup and maintenance overhead (an extra crate to keep in sync) only pays for itself once
a workspace has enough members and enough shared, feature-heavy dependencies that
duplicate/inconsistent unification is a measurable problem — a two- or three-crate
workspace like `cardstock` is unlikely to need it yet.

## Other build-speed levers

Two more that show up constantly in real workspace CI setups, kept brief here since
they're general Rust build-performance tools rather than workspace-*specific* mechanics:
a shared compiler cache (`sccache`, wrapping `rustc` invocations so identical
compilation units across branches/CI runs are reused instead of recompiled — configured
via `RUSTC_WRAPPER=sccache`) and `cargo check --workspace`/`cargo clippy --workspace`
in place of a full `build` while iterating, since type-checking is substantially cheaper
than code generation. Verify `sccache`'s current setup steps against its own repo before
wiring it into CI — this skill's own verification effort went into the workspace-specific
mechanics above, not into re-confirming `sccache`'s current configuration surface.

## Pitfalls

- **A member's own `[profile.*]` table is not an error, not a warning — it's just
  silently read and discarded.** If a release build isn't picking up settings you wrote,
  check whether you wrote them in the workspace root or (incorrectly) in a member.
- **`[profile.dev.package."*"]` doesn't affect workspace members**, only external
  dependencies — don't expect it to speed up rebuilds of your *own* crates; that's what
  the plain `[profile.dev]` table (not the `.package.` override) controls.
- **`cargo build -p X` is not a guarantee that only X's own dependency graph gets
  unified** — whole-workspace feature unification (previous section) can still make a
  narrow `-p` build compile a dependency shaped by an unrelated sibling member.
- **`CARGO_TARGET_DIR` shared across worktrees/clones is a cache, not a source of
  truth** — safe to delete, but don't assume two concurrent builds against the same
  target dir from different checkouts are free of lock contention.
- **`cargo-hakari`'s workspace-hack crate needs active maintenance** (`cargo hakari
  verify` in CI) — an unmaintained workspace-hack crate that's drifted out of sync with
  actual member dependencies is worse than not having one, since it creates a false
  sense that unification is handled.
