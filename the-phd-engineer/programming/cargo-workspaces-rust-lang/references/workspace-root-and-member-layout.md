# The `[workspace]` table — virtual vs. root-package, members, and layout

Syntax verified against [`doc.rust-lang.org/cargo/reference/workspaces.html`](https://doc.rust-lang.org/cargo/reference/workspaces.html)
and [ch. 14.3 of the Book](https://doc.rust-lang.org/book/ch14-03-cargo-workspaces.html);
`default-members` and workspace discovery additionally verified by compiling against
Cargo 1.97.1, 2026-07-19.

## Table of contents

1. [Two kinds of workspace](#two-kinds-of-workspace)
2. [`members` and `exclude`](#members-and-exclude)
3. [Path dependencies auto-join the workspace](#path-dependencies-auto-join-the-workspace)
4. [`default-members`](#default-members-what-runs-with-no-flags)
5. [Workspace discovery and `package.workspace`](#workspace-discovery-and-packageworkspace)
6. [The full `cardstock` layout](#the-full-cardstock-layout)
7. [Choosing virtual vs. root-package](#choosing-virtual-vs-root-package)
8. [Pitfalls](#pitfalls)

## Two kinds of workspace

A workspace root `Cargo.toml` is one of two shapes:

**Virtual manifest** — `[workspace]` with no `[package]`. The root directory is not
itself a crate; it exists purely to own the member list, the lockfile, and shared
settings:

```toml
# Cargo.toml — virtual manifest, no [package] section at all
[workspace]
resolver = "3"
members = ["adder", "add_one"]
```

**Root-package workspace** — `[workspace]` added to a `Cargo.toml` that already has a
`[package]`. The root directory is itself a real, buildable/publishable crate *and* the
workspace root:

```toml
# Cargo.toml — this crate is both a package and the workspace root
[package]
name = "hello_world"
version = "0.1.0"
edition = "2024"

[workspace]
members = ["helper"]
```

The practical difference shows up in the resolver and in `default-members` semantics
(below): a root-package workspace can infer its resolver version from the root
package's own `edition`; a virtual one has no package to infer from and must be told
explicitly.

## `members` and `exclude`

```toml
[workspace]
members = ["services/api", "services/worker", "crates/*"]
exclude = ["crates/experimental", "scripts"]
```

- `members` accepts glob patterns (`*`, `?`) — `"crates/*"` picks up every crate
  directory under `crates/` without listing them one by one as the project grows.
- `exclude` removes specific paths from consideration — most useful to keep a glob's
  net wide while carving out one or two directories that aren't real workspace members
  (a `scripts/` helper directory with its own throwaway `Cargo.toml`, a crate still too
  experimental to build by default) without hand-listing every *other* member.
- Cargo re-walks `members`/`exclude` on every invocation, not just once — running
  `cargo new services/billing` inside an existing workspace whose `members` already
  includes `services/*` needs no manual edit to `Cargo.toml` at all.

## Path dependencies auto-join the workspace

A `path` dependency that falls inside the workspace's directory tree is automatically
treated as a workspace member, even if it isn't explicitly listed in `members` —
*unless* it's covered by `exclude`, or it's the root of some *other* workspace (a crate
with its own `[workspace]` table can't be pulled into yours by accident). This is
usually invisible and convenient — add `cardstock-core = { path = "cardstock-core" }`
to `cardstock-cli`'s manifest and `cardstock-core` is already a member, no `Cargo.toml`
edit needed at the root — but it's also why an unrelated helper crate you `path`-vendor
into a subdirectory (rather than pulling from crates.io) can silently start inheriting
your `[workspace.lints]` and showing up in `cargo test --workspace`, if you didn't mean
for it to.

## `default-members`: what runs with no flags

```toml
[workspace]
members = ["cardstock-core", "cardstock-cli", "cardstock-gui"]
default-members = ["cardstock-cli"]
```

This controls what `cargo build`/`test`/`run`/etc. operate on when invoked **from the
workspace root with no `-p`/`--package` and no `--workspace` flag**. Verified by
compiling: with the manifest above, plain `cargo build` at the workspace root compiles
only `cardstock-cli` (and, transitively, `cardstock-core` — but not `cardstock-gui`).
Without `default-members`, the rule is:

- **Virtual workspace**: no flags → operate on *every* member.
- **Root-package workspace**: no flags → operate on *just the root package* — the other
  members need explicit `-p`/`--workspace`.

`default-members` is the tool for a workspace where "the thing you're usually iterating
on" is a strict subset of "everything that exists" — e.g. a `gui` crate that pulls in
slow-to-build UI dependencies you don't want compiled by an incidental `cargo build`
while you're only touching `core`. `-p`/`--workspace` always override it explicitly, so
CI (which should almost always pass `--workspace`) isn't affected by what a developer
set `default-members` to for their local convenience.

## Workspace discovery and `package.workspace`

A crate that isn't itself a workspace root discovers its workspace by walking *upward*
through parent directories looking for a `Cargo.toml` with a `[workspace]` table. This
is what lets `cd cardstock-core && cargo build` work correctly from inside a member
directory — Cargo finds `cardstock/Cargo.toml` above it and treats the build as part of
that workspace (still writing to the shared `target/`, still reading the shared
`Cargo.lock`). Override the search with `package.workspace = "../.."` in a member's own
manifest if your directory layout doesn't put the workspace root at a plain ancestor
directory, or to explicitly opt a crate *out* of the walk-based discovery entirely by
pointing it at a specific root.

## The full `cardstock` layout

The three-crate shape used across this skill, in full — a `core` library with the
domain logic, a `cli` binary, and a `gui` binary, both consuming `core`:

```text
cardstock/
├── Cargo.toml
├── Cargo.lock
├── cardstock-core/
│   ├── Cargo.toml
│   └── src/
│       └── lib.rs
├── cardstock-cli/
│   ├── Cargo.toml
│   └── src/
│       └── main.rs
├── cardstock-gui/
│   ├── Cargo.toml
│   └── src/
│       └── main.rs
└── target/
```

```toml
# cardstock/Cargo.toml — virtual manifest
[workspace]
resolver = "3"
members = ["cardstock-core", "cardstock-cli", "cardstock-gui"]

[workspace.package]
version = "0.3.0"
edition = "2024"
rust-version = "1.85"
license = "MIT OR Apache-2.0"
repository = "https://github.com/example/cardstock"

[workspace.dependencies]
cardstock-core = { path = "cardstock-core", version = "0.3.0" }
rand = "0.9.5"
clap = { version = "4.6", features = ["derive"] }
egui = "0.35"
eframe = "0.35"
```

```toml
# cardstock-core/Cargo.toml — the shared domain logic; no UI/CLI dependency
[package]
name = "cardstock-core"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
repository.workspace = true

[dependencies]
rand.workspace = true
```

```toml
# cardstock-cli/Cargo.toml — headless binary consuming core
[package]
name = "cardstock-cli"
version.workspace = true
edition.workspace = true
rust-version.workspace = true

[dependencies]
cardstock-core.workspace = true
rand.workspace = true
clap.workspace = true
```

```toml
# cardstock-gui/Cargo.toml — desktop binary consuming core
[package]
name = "cardstock-gui"
version.workspace = true
edition.workspace = true
rust-version.workspace = true

[dependencies]
cardstock-core.workspace = true
egui.workspace = true
eframe.workspace = true
```

Note `cardstock-core` appears in `[workspace.dependencies]` itself, with both `path`
*and* `version` — that's the pattern that makes `cardstock-core` publishable later
(see `references/publishing-and-versioning-workspace-members.md`) while every sibling
still resolves it locally during development. Building the eframe UI itself —
`eframe::App`, panels, theming — is the `egui-immediate-gui-rust-lang` skill's scope;
this layout only needs `cardstock-gui`'s manifest to be wired correctly, not its `src/`.

## Choosing virtual vs. root-package

Default to a **virtual workspace** the moment you have more than one crate that matters
— it keeps the root `Cargo.toml` purely structural (no confusing "is the root itself a
dependency of anything?" question) and matches what `cargo new <dir> && cd <dir> &&
cargo new member` naturally produces once you add a second crate. Reach for a
**root-package workspace** specifically when the top-level crate is meant to be built or
published on its own *and* also acts as an umbrella for helper crates it depends on —
e.g. a CLI tool whose root crate is the actual publishable binary, with one or two
internal-only helper crates broken out as workspace members purely to keep `src/`
manageable, where nobody outside the project ever depends on the root crate as a
library. If you're unsure, pick virtual — converting a virtual workspace's root into a
root-package workspace later is a small, additive change (add `[package]`); going the
other direction means deciding what happens to whatever depended on the root package.

## Pitfalls

- **Forgetting `resolver = "3"` on a virtual workspace** doesn't fail loudly — it
  silently falls back to resolver `"1"` even when every member is on edition 2024. See
  `references/resolver-versions-and-feature-unification.md` for the exact verified
  warning text and consequences.
- **A `path`-vendored helper crate you didn't intend as a "real" member** still inherits
  `[workspace.lints]`, shows up in `cargo test --workspace`, and gets built by
  `cargo build --workspace` — because path dependencies inside the tree auto-join. Move
  it outside the workspace directory, or add it to `exclude`, if that's not wanted.
- **`default-members` only changes the no-flags case.** CI scripts that already pass
  `--workspace` (as they should) are unaffected — don't reach for `default-members` to
  try to *prevent* CI from building something; use `exclude` (removes it from the
  workspace entirely) or a `publish = false`/feature-gated split instead.
- **Glob members re-scan every run**, so a stray half-finished `cargo new` inside a
  globbed directory (a `Cargo.toml` with a name collision, or a directory that matches
  the glob but isn't really a crate yet) breaks `cargo build` for the *entire*
  workspace, not just that one crate.
