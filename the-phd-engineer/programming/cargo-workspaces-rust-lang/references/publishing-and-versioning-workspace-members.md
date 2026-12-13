# Publishing and versioning workspace members

Verified against [`doc.rust-lang.org/cargo/reference/manifest.html#the-publish-field`](https://doc.rust-lang.org/cargo/reference/manifest.html#the-publish-field),
[`.../specifying-dependencies.html#multiple-locations`](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html#multiple-locations),
[`.../commands/cargo-publish.html`](https://doc.rust-lang.org/cargo/commands/cargo-publish.html),
and the Cargo changelog's stabilization entry for multi-package publishing, 2026-07-19.

## Table of contents

1. [The `publish` field](#the-publish-field)
2. [Path dependencies need a `version` to be publishable](#path-dependencies-need-a-version-to-be-publishable)
3. [`cargo publish` package selection](#cargo-publish-package-selection)
4. [Native multi-package publish (Cargo ≥1.90)](#native-multi-package-publish-cargo-190)
5. [Before 1.90: the manual ordering workflow](#before-190-the-manual-ordering-workflow)
6. [Unified vs. independent member versions](#unified-vs-independent-member-versions)
7. [Release automation: `cargo-release` and `release-plz`](#release-automation-cargo-release-and-release-plz)
8. [Pitfalls](#pitfalls)

## The `publish` field

```toml
[package]
# ...
publish = false                     # never publishable, to any registry
# or
publish = ["my-company-registry"]   # publishable, but only to this named registry
```

Omitting `version` entirely is Cargo's own suggested way to make a mistake-proof
internal crate (nothing to publish *to* without a version), but the explicit,
self-documenting way is `publish = false`. If the array form names exactly one
registry, `cargo publish` uses it automatically when `--registry` isn't passed on the
command line. `publish` is one of the fields `[workspace.package]` can hold centrally —
useful for "every crate in this workspace is private by default" as one declaration:

```toml
# workspace root
[workspace.package]
publish = false
```

```toml
# the one member that actually should be published overrides it locally
[package]
name = "cardstock-core"
publish = true   # a literal, NOT `.workspace = true` — see note
```

Note: `publish` is inherited the same opt-in way as every other `[workspace.package]`
field — a member writes `publish.workspace = true` to pull in the workspace's shared
value. `.workspace = true` always means "inherit," never "inherit and negate," so there
is no `publish.workspace = false` — a member that needs a *different* value than the
workspace default simply writes its own plain `publish = true`/`false` literal instead
of inheriting at all for that one field, the same pattern used for any field where one
member is the exception.

## Path dependencies need a `version` to be publishable

A crate whose dependencies are declared as bare `path` entries cannot be published —
crates.io has nothing to resolve `path = "../cardstock-core"` against once the crate
leaves your machine. The fix, straight from the Cargo Reference's own example, is the
dual path+version form: local builds use the path, `cargo publish`'s packaging step
switches to the registry version requirement:

```toml
[dependencies]
# Local dev resolves via the path; the published tarball instead requires ^0.3.0 from
# whatever registry it's published to.
cardstock-core = { path = "../cardstock-core", version = "0.3.0" }
```

This is exactly why the `cardstock` root's `[workspace.dependencies]` table (see
`references/workspace-root-and-member-layout.md`) declared `cardstock-core` with *both*
keys from day one — `{ path = "cardstock-core", version = "0.3.0" }` — even though only
`cardstock-cli`/`cardstock-gui` actually depend on `cardstock-core` locally. Add the
`version` key **before** you need to publish, not the day you try to; retrofitting it
means remembering every internal path dependency across every member.

## `cargo publish` package selection

```bash
cargo publish -p cardstock-core                    # one specific member
cargo publish -p cardstock-core -p cardstock-cli    # -p is repeatable
cargo publish --workspace                           # every publishable member
cargo publish --workspace --exclude cardstock-gui   # everything except one
cargo publish --dry-run --workspace                 # verify without uploading
```

`--exclude` only makes sense paired with `--workspace` (it excludes from "everything,"
so it's meaningless without first meaning "everything"). Members with `publish = false`
are automatically skipped by `--workspace` — no need to `--exclude` them explicitly.

## Native multi-package publish (Cargo ≥1.90)

**Stabilized in Cargo 1.90** (2025-09-18), after living as the unstable
`-Zpackage-workspace` flag since roughly 1.85. The exact changelog entry: *"Stabilize
multi-package publishing. This allows cargo to publish multiple crates in a workspace,
even if they have inter-dependencies. For example, `cargo publish --workspace` or
`cargo publish -p foo -p bar`. Note that `cargo publish` is still non-atomic at this
time. If there is a server side error during the publish, the workspace will be left in
a partially published state."*

Mechanically (per Cargo's own design writeups): Cargo topologically sorts the selected
members so dependencies always package/verify before their dependents, packages and
verifies each one locally against a temporary local-registry overlay (so a dependent
can verify against a not-yet-uploaded sibling's freshly-packaged `.crate` without
waiting on crates.io to index it), and only then uploads — in dependency-compatible
batches, waiting for each batch to actually become available on the index before moving
to the next. Because every crate is fully packaged and verified *before* any upload
starts, a failed upload can simply be retried for just the crates that didn't make it
across — the verification work isn't repeated.

The **non-atomic** caveat in the changelog is the one thing to actually plan around:
this is not a database transaction. A network blip mid-publish can leave, say,
`cardstock-core` live on crates.io while `cardstock-cli` failed to upload — check what
actually landed (`cargo search`/the registry's own web UI, not just your local exit
code) before assuming a failed `cargo publish --workspace` published nothing at all, and
before blindly re-running the full command (which is safe — already-published versions
are simply skipped — but worth understanding rather than assuming).

## Before 1.90: the manual ordering workflow

Relevant if your CI or contributors are pinned to an older Cargo, or for understanding
why the third-party tools below exist at all: without native multi-package publish,
each interdependent member had to be published as a **separate** `cargo publish -p`
invocation, strictly in dependency order (publish what nothing else depends on first),
with a manual wait between each — a freshly published crate needs to actually become
visible on the registry index before a sibling that depends on it can be packaged
against the real, published version rather than the local path. Getting this wrong (or
race conditions when the index took longer to propagate than expected) is precisely the
pain that made `cargo-release`, `cargo-workspaces`, and `cargo-smart-release` popular in
the first place — none of them are strictly necessary anymore for the ordering problem
on Cargo ≥1.90, but they still solve the *versioning and changelog* problem below, which
native `cargo publish` never attempted to.

## Unified vs. independent member versions

Two legitimate strategies, and `[workspace.package].version` is the fork in the road:

**Unified versioning** — every member inherits `version.workspace = true` from one
`[workspace.package].version`, so the whole workspace moves in lockstep (`cardstock-core
0.3.0`, `cardstock-cli 0.3.0`, `cardstock-gui 0.3.0`, always matching). Simple to reason
about ("what version is this project at" has one answer), simple for
`[workspace.dependencies]` to reference (`cardstock-core = { path = "...", version =
"0.3.0" }` — one number to keep in sync with the workspace version, not one per crate),
and simple for users to understand. The cost: a one-line docs fix to `cardstock-gui`
forces a version bump (and, on crates.io, a new publish) of `cardstock-core` too, even
though nothing in it changed.

**Independent versioning** — each member keeps its own literal `version` in its own
`[package]` table, not inherited. More accurately reflects actual change (semver bumps
mean something per-crate), avoids forcing unrelated crates through a release together,
but means `[workspace.dependencies]`'s `version` requirement for an internal crate needs
its own deliberate updates and semver judgment per crate, not a shared number.

Pick unified for a small, tightly-coupled workspace where the members are never useful
independently (exactly `cardstock`'s shape: nobody depends on `cardstock-gui` without
`cardstock-core`) — independent for a workspace where members are genuinely
separately-consumable libraries with their own audiences and their own pace of change.

## Release automation: `cargo-release` and `release-plz`

Neither tool's version-bump/tag/changelog behavior was re-derived from first principles
here — both are verified as real, current, actively-maintained crates; consult each
project's own docs for exact CLI flags and config before adopting.

- **`cargo-release` 1.1.3** (2026-07-10, confirmed via crates.io) — a local-first `cargo
  release` subcommand: bumps versions (workspace-aware — it understands
  `[workspace.dependencies]` and updates internal version requirements together),
  updates a changelog, creates the git tag/commit, and runs `cargo publish` in the
  correct order, all from a developer's machine (or a CI job invoking the same command).
  The long-standing tool of choice for "I run one command and my crate(s) are released."
- **`release-plz` 0.3.159** (2026-06-09, confirmed via crates.io) — a CI-native,
  PR-based flow: it watches your default branch, opens (and keeps up to date) a
  "Release PR" containing the version bumps and generated changelog for whatever's
  changed since the last release, and publishes to crates.io once that PR is merged.
  Favored where the team wants release notes reviewed in a normal PR before anything
  ships, rather than triggered ad hoc from a contributor's machine.

Both understand workspace-wide version bumping (unified or independent, per your
`[workspace.package]` choice above) and both predate Cargo 1.90's native multi-package
publish — today they're chosen less for "how do I publish crates in order" (native
`cargo publish --workspace` handles that) and more for the versioning-and-changelog
automation neither native Cargo attempts.

## Pitfalls

- **Forgetting `version` alongside `path` on an internal dependency** blocks publishing
  until you go add it — and by then it's one more thing to coordinate across every
  member that has the same problem. Add it from the start, as `cardstock`'s own
  `[workspace.dependencies]` entry does.
- **`cargo publish --workspace` succeeding overall doesn't guarantee every member
  actually published** — it's explicitly non-atomic; check the registry, not just your
  shell's exit code, after any partial failure.
- **Unified versioning means an unrelated docs fix in one crate forces a version bump
  (and republish) of every crate** — a real cost, not just a cosmetic one, if any member
  is consumed independently by outside users who now see churn unrelated to their
  actual dependency.
- **Independent versioning means `[workspace.dependencies]`'s internal `version`
  requirements need real semver judgment per bump** — nothing enforces that you actually
  updated `cardstock-cli`'s requirement on `cardstock-core` correctly; a release
  automation tool (above) that understands the workspace graph catches this far more
  reliably than doing it by hand.
- **A `publish = false` member is invisible to `--workspace`, silently** — the intended
  behavior, but worth remembering when a member "isn't publishing" and the actual
  explanation is simply that it's correctly marked private, not a bug in the publish
  invocation.
