# `[workspace.package]` and `[workspace.dependencies]` — inheritance, verified key by key

Syntax verified against [`doc.rust-lang.org/cargo/reference/workspaces.html`](https://doc.rust-lang.org/cargo/reference/workspaces.html)
and [`.../specifying-dependencies.html#inheriting-a-dependency-from-a-workspace`](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html#inheriting-a-dependency-from-a-workspace).
The allowed/warn/error behavior below was independently confirmed by compiling each
combination against Cargo 1.97.1, 2026-07-19, because the prose in the reference pages
doesn't state which "not allowed" cases are hard errors and which are silent no-ops —
that distinction matters and is easy to get wrong from documentation alone.

## Table of contents

1. [`[workspace.package]`: shared metadata](#workspacepackage-shared-metadata)
2. [`[workspace.dependencies]`: shared dependency versions](#workspacedependencies-shared-dependency-versions)
3. [Inheriting a dependency: shorthand and longhand](#inheriting-a-dependency-shorthand-and-longhand)
4. [Verified: what's actually allowed alongside `workspace = true`](#verified-whats-actually-allowed-alongside-workspace--true)
5. [Features are additive, not overriding](#features-are-additive-not-overriding)
6. [`optional` + `dep:` weak-dependency features](#optional--dep-weak-dependency-features)
7. [`[workspace.lints]`](#workspacelints)
8. [`[workspace.metadata]`](#workspacemetadata)
9. [Pitfalls](#pitfalls)

## `[workspace.package]`: shared metadata

Stable since **Cargo 1.64**. Every field a member can inherit:

```toml
[workspace.package]
version = "1.2.3"
authors = ["Nice Folks"]
edition = "2024"
rust-version = "1.85"
description = "A short description of my package"
documentation = "https://example.com/bar"
homepage = "https://example.com"
repository = "https://github.com/example/bar"
license = "MIT OR Apache-2.0"
license-file = "LICENSE"
readme = "README.md"
keywords = ["cli", "cards"]
categories = ["command-line-utilities"]
include = ["src/**/*", "README.md"]
exclude = ["*.tmp"]
publish = true
```

The full inheritable set, verbatim from the Cargo Reference: `authors`, `categories`,
`description`, `documentation`, `edition`, `exclude`, `homepage`, `include`, `keywords`,
`license`, `license-file`, `publish`, `readme`, `repository`, `rust-version`, `version`.
Two are relative to a *different* root than you might expect: `license-file` and
`readme` are resolved relative to the **workspace root**, while `include`/`exclude` are
resolved relative to **each member's own** package root — because `include`/`exclude`
govern what ships in that specific member's published tarball, not the workspace's
directory layout (don't confuse `[workspace.package].exclude`, about published files,
with the top-level `[workspace].exclude`, about which directories count as members —
same word, two unrelated keys in two different tables).

A member opts in per field with `field.workspace = true`:

```toml
# bar/Cargo.toml
[package]
name = "bar"
version.workspace = true
authors.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
```

Every field is opt-in individually — there's no "inherit everything" switch. A member
can inherit `version`/`edition` from the workspace while still writing its own
`description`, and often should: `version`/`edition`/`license`/`rust-version` are
usually genuinely identical across a workspace, while `description`/`keywords` are
almost always per-crate.

## `[workspace.dependencies]`: shared dependency versions

```toml
[workspace.dependencies]
rand = "0.9.5"
serde = { version = "1.0.228", default-features = false, features = ["derive"] }
cardstock-core = { path = "cardstock-core", version = "0.3.0" }
```

This is a table of dependency *specifications*, not dependencies of the workspace root
itself — declaring `rand` here does not add `rand` to any crate's actual dependency
graph. It only makes the specification available for members to inherit. One
restriction at this level: an entry in `[workspace.dependencies]` **cannot** be marked
`optional = true` — optionality is a per-member, per-target concept (whether a
dependency is behind a Cargo feature), so it doesn't make sense to declare it centrally;
see [Optional + dep: weak-dependency features](#optional--dep-weak-dependency-features)
for where `optional` actually belongs.

## Inheriting a dependency: shorthand and longhand

```toml
# member's Cargo.toml
[dependencies]
rand.workspace = true                              # shorthand
serde = { workspace = true, features = ["std"] }   # longhand, adding extra config

[build-dependencies]
cc.workspace = true

[dev-dependencies]
rand = { workspace = true, optional = true }
```

Both forms are exactly equivalent when there's nothing extra to add — `dep.workspace =
true` is just sugar for `dep = { workspace = true }`. Reach for the longhand table form
the moment you need to layer anything (`features`, `optional`) on top of the workspace's
own specification.

## Verified: what's actually allowed alongside `workspace = true`

The Cargo Reference states that `version`, `default-features`, `git`, `path`, and
`registry` are "not allowed" alongside `workspace = true`, and that `features`/
`optional` are allowed. What that page doesn't spell out is that "not allowed" means two
*different* things depending on the key — confirmed by actually compiling each case
against a workspace whose `[workspace.dependencies]` declares `rand = "0.9.5"`:

| Extra key alongside `workspace = true` | Result | What Cargo actually does |
|---|---|---|
| `features = [...]` | **Valid, additive** | Unions with the workspace-level `features` list — see below |
| `optional = true` | **Valid, no warning** | Makes it optional *for this member only*; the workspace-level entry itself still can't be optional |
| `version = "0.9.5"` | **Compiles — warning only** | `warning: unused manifest key: dependencies.rand.version` — silently ignored, the workspace's own version wins |
| `path = "../vendor/rand"` | **Compiles — warning only** | `warning: unused manifest key: dependencies.rand.path` — silently ignored |
| `git = "https://github.com/rust-random/rand.git"` | **Compiles — warning only** | `warning: unused manifest key: dependencies.rand.git` — silently ignored |
| `default-features = false` | **Hard error** | `error inheriting `rand` from workspace root manifest's `workspace.dependencies.rand`` → `` `default-features = false` cannot override workspace's `default-features` `` |

The practical takeaway: only `default-features` will ever stop your build and tell you
something's wrong. Writing a stray `version`, `path`, or `git` next to `workspace =
true` — easy to do by, say, copy-pasting a non-workspace dependency line and forgetting
to strip the old key — produces a build that **succeeds**, uses the workspace's value
anyway, and only a `warning:` line (trivially lost in a long build log, and invisible if
anything downstream filters warnings) tells you the key did nothing. Treat any
`unused manifest key` warning on a `workspace = true` line as a bug to fix immediately,
not noise to ignore.

## Features are additive, not overriding

```toml
# workspace root
[workspace.dependencies]
regex = { version = "1.6.0", default-features = false, features = ["std"] }
```

```toml
# member
[dependencies]
regex = { workspace = true, features = ["unicode"] }
```

This member builds `regex` with **both** `std` (from the workspace declaration) and
`unicode` (added here) — the two `features` lists union, they don't replace each other.
There is no way for a member to *remove* a feature the workspace-level entry turned on
(that's exactly what the `default-features` restriction above prevents) — if different
members genuinely need different, non-overlapping feature sets from the same
dependency, that's a signal either to not centralize that particular dependency in
`[workspace.dependencies]`, or to leave `default-features = false` and *no* `features`
at the workspace level, letting every member opt into exactly what it needs additively.

## `optional` + `dep:` weak-dependency features

```toml
# member's Cargo.toml
[dependencies]
rand = { workspace = true, optional = true }

[features]
default = ["dep:rand"]
```

Verified: this compiles cleanly with no warnings. `optional = true` on the *inheriting*
line (not the workspace-level one, which can't be optional) turns `rand` into an
optional dependency of this specific member, and `dep:rand` in `[features]` references
it as a weak dependency — enabling it without also implicitly creating a same-named
`rand` feature (the older, pre-weak-dependency-features behavior). This composes cleanly
with workspace inheritance: the *version* stays centrally pinned via
`[workspace.dependencies]`, while *whether this member even compiles it in by default*
stays a local, per-member decision.

## `[workspace.lints]`

Stable since **Cargo 1.74**:

```toml
# workspace root
[workspace.lints.rust]
unsafe_code = "forbid"

[workspace.lints.clippy]
unwrap_used = "warn"
```

```toml
# member's Cargo.toml
[lints]
workspace = true
```

Same opt-in shape as everything else here: a member that doesn't write `[lints]
workspace = true` doesn't get the shared lint table at all. This is the mechanism for
"every crate in this workspace forbids `unsafe`" or "every crate warns on
`.unwrap()`" as one declaration instead of copy-pasted `#![warn(...)]` attributes
per-crate.

## `[workspace.metadata]`

```toml
[workspace.metadata.some-external-tool]
config-key = "value"
```

Cargo itself completely ignores `[workspace.metadata]` — it exists purely as a
sanctioned place for third-party tooling (a codegen step, a custom CI script reading
`cargo metadata`'s JSON output, a monorepo build orchestrator) to stash workspace-wide
configuration without inventing a separate config file. `[package.metadata]` is the
equivalent at the individual-crate level.

## Pitfalls

- **A `version`/`path`/`git` key next to `workspace = true` doesn't error — it warns and
  is ignored.** This is the single most likely "why does changing this Cargo.toml key do
  nothing" support question in a workspace; grep build output for `unused manifest key`
  before assuming a version override "isn't working" — it never took effect.
- **`default-features = false` next to `workspace = true` is the one combination that's
  a hard error**, not a silent no-op — if a member genuinely needs fewer default
  features than the workspace declares, don't fight `workspace = true`: give that member
  its own non-inherited dependency line instead.
- **`[workspace.dependencies]` entries can't be `optional`.** If you see an error trying
  to add `optional = true` at the workspace level, move it to the inheriting member's
  own `{ workspace = true, optional = true }` line instead.
- **Inheriting `edition`/`rust-version`/`version` via `workspace = true` is per-field,
  not automatic.** A brand-new member created with `cargo new` inside the workspace gets
  its own literal `edition = "2024"` etc. written by `cargo new` — remember to manually
  swap those to `.workspace = true` if you want them centrally managed; Cargo won't do
  it for you.
- **Two different `exclude` keys exist and mean different things**: top-level
  `[workspace].exclude` (which directories aren't workspace members) vs.
  `[workspace.package].exclude` (which files a member's published tarball omits). Don't
  assume one implies the other.
