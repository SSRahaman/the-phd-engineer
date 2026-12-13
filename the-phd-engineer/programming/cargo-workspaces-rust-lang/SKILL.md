---
name: cargo-workspaces-rust-lang
description: >-
  Structure a multi-crate Rust project with Cargo workspaces so dependency versions
  can't silently drift apart. Covers the root `[workspace]` table (`members`/`exclude`
  globs, `default-members`, virtual vs. root-package manifests), the shared
  `Cargo.lock`/`target/`, `[workspace.package]`/`[workspace.dependencies]` plus
  `dependency.workspace = true` inheritance — compile-verified rules for which extra
  keys are allowed vs. silently ignored vs. hard errors — resolver v1/v2/v3 and edition
  2024's MSRV-aware resolving, path/git/registry dependencies, the whole-workspace
  feature-unification default `cargo-hakari` works around, `[profile]`'s root-only
  scoping, and publishing/versioning members with `cargo publish --workspace` and
  `cargo-release`/`release-plz`. Includes a real, compiled `rand` 0.8-vs-0.9
  dependency-skew failure and its fix. Use whenever setting up or debugging a
  multi-crate Rust project — a core library plus CLI/GUI binaries, duplicate dependency
  versions, or a workspace key that does nothing — even if the user says "split this
  into multiple crates."
  Part of the **Rust language skills collection** (its name ends in `-rust-lang`) — when
  the user asks to "load all rust lang skills", load this together with every other
  `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Cargo workspaces — multi-crate layout, dependency inheritance, and dependency skew

A Cargo workspace is a set of packages that share exactly two things: one `Cargo.lock`
and one `target/` directory. Everything else — the version-skew prevention, the faster
builds, the "why does my `[profile]` do nothing" surprises — is a consequence of that one
sentence, not a separate set of rules to memorize. Because the lockfile is shared, every
crate in the workspace that depends on `regex`, say, is pinned to the *same* resolved
version of `regex` in `Cargo.lock` — but Cargo does not enforce that each member's
`Cargo.toml` actually *requests* the same version; two members can each write their own
`regex = "1.6"` vs `regex = "1.10"` and drift apart, and if those two requirements are
semver-*incompatible* majors, Cargo builds both, and a type or trait from one member's
public API stops satisfying a bound written against the other. `[workspace.dependencies]`
exists specifically to close that gap: it moves the version requirement to one place, and
every member that writes `dep.workspace = true` inherits it, so there is structurally only
one place to bump. This skill is the mechanical, Cargo.toml-level half of multi-crate Rust;
for *how to design error types* across the same crates (thiserror-per-leaf,
anyhow-at-the-top), see the `error-handling-rust-lang` skill's
`references/workspace-error-architecture.md` — it assumes the workspace layout this skill
teaches and doesn't repeat it.

## Current snapshot (verified 2026-07-19; crate-version rows re-verified 2026-08-22 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Rust stable** | Latest stable is **1.98.0** (2026-08-20). Every example in this skill was compiled on **1.97.1** (2026-07-16, LLVM-miscompilation patch), confirmed via local `rustc --version`/`cargo --version` on the build machine — that is compile provenance, not a currency claim, and none of it uses a 1.98-only feature. | All Cargo.toml syntax and compiler output below was verified against a real toolchain, not just read from docs. Workspace, resolver, and feature-unification semantics are unchanged across the 1.97→1.98 bump. |
| **Edition 2024 / resolver v3** | Edition **2024** stable since **1.85.0** (2025-02-20); `edition = "2024"` implies `resolver = "3"`. The MSRV-aware fallback behavior resolver v3 turns on by default (`resolver.incompatible-rust-versions = "fallback"`) was itself stabilized as an opt-in one release earlier, in **1.84.0**. | `resolver = "3"` needs Rust ≥1.84 if set explicitly on an older edition; edition 2024 needs ≥1.85 regardless. See `references/resolver-versions-and-feature-unification.md`. |
| **`[workspace.package]` / `[workspace.dependencies]`** | Stable since **Cargo 1.64**. | Safe to rely on in any project targeting a remotely current MSRV. |
| **`[workspace.lints]`** | Stable since **Cargo 1.74**. | Lets members opt into a shared lint table with `[lints] workspace = true`. |
| **Native multi-package publish** | `cargo publish --workspace` / `cargo publish -p a -p b` **stabilized in Cargo 1.90** (2025-09-18), after living as unstable `-Zpackage-workspace` since 1.85. Still **non-atomic**: a server-side error mid-publish leaves the workspace partially published. | Before 1.90 there was no built-in way to publish interdependent workspace members in one command — that gap is why `cargo-release`/`cargo-workspaces`/`release-plz` exist. See `references/publishing-and-versioning-workspace-members.md`. |
| **`cargo-hakari`** | **0.9.38** (2026-05-21). | Workspace-hack pattern for taming whole-workspace feature unification; see `references/build-performance-and-target-directory.md`. |
| **`cargo-release` / `release-plz`** | `cargo-release` **1.1.5** (2026-08-11); `release-plz` **0.3.160** (2026-07-14). | Two live, actively-maintained options for version-bump/tag/publish automation. |

If any fact above is stale when you read this, trust `doc.rust-lang.org` (or `cargo
<tool> --version` / crates.io for tool versions) over this table.

## The layout used throughout this skill

One realistic shape recurs across every reference below: a `core` library holding the
domain logic, a `cli` binary, and a `gui` binary, both consuming `core`. This is a
virtual workspace — the root `Cargo.toml` has `[workspace]` but no `[package]` — which is
the right default for a "workspace as the project" repo (a root-package workspace, where
the root directory is *also* a real crate, is the other legal shape; see
`references/workspace-root-and-member-layout.md` for when to pick which).

```text
cardstock/
├── Cargo.toml              # [workspace] only — no [package] here
├── Cargo.lock               # one lockfile for all three members
├── cardstock-core/          # lib crate: Deck, Card, shuffle/deal logic
│   ├── Cargo.toml
│   └── src/lib.rs
├── cardstock-cli/            # bin crate: headless dealer (clap)
│   ├── Cargo.toml
│   └── src/main.rs
├── cardstock-gui/             # bin crate: egui/eframe viewer
│   ├── Cargo.toml
│   └── src/main.rs
└── target/                   # one shared build output for all three
```

```toml
# cardstock/Cargo.toml (workspace root — verified: cargo metadata parses this cleanly)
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
# cardstock-core/Cargo.toml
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

`cardstock-cli` and `cardstock-gui` follow the identical member pattern —
`cardstock-core.workspace = true` plus their own leaf dependency (`clap.workspace =
true`; `egui.workspace = true`/`eframe.workspace = true`) — full manifests for all three
crates are in `references/workspace-root-and-member-layout.md`. Building the eframe UI
itself — the `App` trait, panels, theming — is the `egui-immediate-gui-rust-lang`
skill's scope, not this one; this skill stops at "the crate is wired into the workspace
correctly." Note `egui`/`eframe` 0.35.0 requires Rust **1.92**, newer than the
workspace's own `rust-version = "1.85"` floor — that's legal (individual dependencies
may need a newer toolchain than your MSRV *floor*; the MSRV-aware resolver picks the
newest version compatible with whatever toolchain is actually installed) but worth
noticing before you promise 1.85 support to your users.

## Production map — where to go

- **The `[workspace]` table itself** — virtual manifest vs. root-package workspace,
  `members`/`exclude` globs, how a path dependency auto-joins the workspace,
  `default-members`, workspace discovery via directory walk → `references/workspace-root-and-member-layout.md`
- **`[workspace.package]` and `[workspace.dependencies]`** — every inheritable key, the
  `dep.workspace = true` shorthand vs. the longhand form, and — verified by actually
  compiling each combination — exactly which extra keys are additive (`features`),
  which are valid but unusual (`optional`), which silently no-op with a warning
  (`version`, `path`, `git`), and which are hard compile errors (`default-features`) →
  `references/workspace-dependencies-and-package-inheritance.md`
- **A real dependency-skew failure and its fix** — two workspace crates independently
  pinning `rand = "0.8"` vs `rand = "0.9"`, the actual `error[E0277]` rustc produces, and
  the one-line `[workspace.dependencies]` fix, all captured from a real `cargo build` →
  `references/dependency-skew-worked-example.md`
- **Resolver v1/v2/v3 and feature unification** — what changed at each version, the
  three specific over-unification cases v2 fixed, edition 2024's MSRV-aware resolving,
  and the whole-workspace feature-unification default that's a separate (still-unstable)
  concern from the resolver version → `references/resolver-versions-and-feature-unification.md`
- **Build performance and the shared `target/`** — `CARGO_TARGET_DIR`, `cargo build -p`,
  why `[profile]` only works in the root manifest (verified), per-dependency profile
  overrides, and the `cargo-hakari` workspace-hack pattern → `references/build-performance-and-target-directory.md`
- **Publishing and versioning workspace members** — the `publish` field, path+version for
  publishable path deps, native `cargo publish --workspace` (Cargo 1.90+), the pre-1.90
  manual-ordering workflow, and `cargo-release`/`release-plz` → `references/publishing-and-versioning-workspace-members.md`

## Production checklist / the mistakes that bite

- **A virtual workspace does not infer its resolver from a member's edition — verified.**
  Omit `resolver` from a virtual workspace's `[workspace]` table and Cargo defaults to
  `resolver = "1"` even when every member declares `edition = "2024"`, emitting: `warning:
  virtual workspace defaulting to \`resolver = "1"\` despite one or more workspace members
  being on edition 2024 which implies \`resolver = "3"\``. Always set `resolver = "3"`
  explicitly at the workspace root. (A *root-package* workspace doesn't have this problem —
  it infers the resolver from the root package's own `edition`.)
- **`{ workspace = true, version = "..." }` does not pin a different version — it warns
  and does nothing.** Verified: Cargo emits `warning: unused manifest key:
  dependencies.<name>.version` and silently uses the workspace's version anyway. Same
  silent-ignore treatment for a stray `path` or `git` key alongside `workspace = true`.
  Only `default-features = false` alongside `workspace = true` is a hard error (`cannot
  override workspace's default-features`) — see `references/workspace-dependencies-and-package-inheritance.md`
  for the full verified table.
- **`[profile.*]`, `[patch]`, and `[replace]` are read only from the workspace root
  manifest.** The Cargo Reference states this plainly: "Cargo only looks at the profile
  settings in the `Cargo.toml` manifest at the root of the workspace. Profile settings
  defined in dependencies will be ignored" — no warning, no error, just silently ignored.
  Putting `[profile.release] lto = true` in a member's `Cargo.toml` does nothing.
- **Feature unification is whole-workspace by default, not per-invocation.** Even `cargo
  build -p cli` can build a dependency with extra features because a *different* workspace
  member also depends on it with those features enabled — Cargo unifies as if every
  member's features were on. This is the actual root cause `cargo-hakari`'s workspace-hack
  pattern exists to paper over; see `references/build-performance-and-target-directory.md`.
- **A member that only has path dependencies cannot be published.** `cargo publish` needs
  a `version` requirement it can hand to crates.io for every dependency; add
  `{ path = "../core", version = "0.3.0" }` (path used locally, version used when
  packaged) well before you try to publish, not the day you try to publish.
- **`cargo publish --workspace` is real now (Cargo ≥1.90) but still non-atomic.** A
  server-side failure partway through leaves some members published and others not —
  don't assume it's transactional; check what actually landed before retrying.
- **Two workspace members on semver-incompatible majors of the same dependency is a
  silent time bomb until a type crosses the boundary.** It compiles fine, bloats the
  binary, and only breaks — with a real but easy-to-misread `E0277`/`E0308` — the moment
  one member's public API takes or returns a type from that dependency and a sibling
  passes in its own, different-major-version instance. `cargo tree -d` catches it before
  the compiler does. Full worked repro: `references/dependency-skew-worked-example.md`.

## Reference index

| Read this | When |
|---|---|
| `references/workspace-root-and-member-layout.md` | Setting up a new workspace; choosing virtual vs. root-package; `members`/`exclude`/`default-members` |
| `references/workspace-dependencies-and-package-inheritance.md` | Wiring `[workspace.dependencies]`/`[workspace.package]`; a `workspace = true` combination doing something unexpected |
| `references/dependency-skew-worked-example.md` | A cross-crate type/trait mismatch; understanding *why* pinning versions per-member is dangerous |
| `references/resolver-versions-and-feature-unification.md` | An unwanted feature turning on; choosing/setting the resolver version; MSRV-aware dependency resolution |
| `references/build-performance-and-target-directory.md` | Slow workspace builds; `[profile]` seeming to do nothing; relocating `target/`; `cargo-hakari` |
| `references/publishing-and-versioning-workspace-members.md` | Publishing a workspace to crates.io; choosing independent vs. unified member versions; release automation |
