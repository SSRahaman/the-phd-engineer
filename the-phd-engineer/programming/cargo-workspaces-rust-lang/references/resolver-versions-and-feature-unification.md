# Resolver versions (v1/v2/v3) and feature unification

Syntax and behavior verified against
[`doc.rust-lang.org/cargo/reference/resolver.html`](https://doc.rust-lang.org/cargo/reference/resolver.html),
[`.../config.html`](https://doc.rust-lang.org/cargo/reference/config.html) (for the
exact `resolver.incompatible-rust-versions` key), and the
[edition guide's Cargo resolver page](https://doc.rust-lang.org/edition-guide/rust-2024/cargo-resolver.html).
The virtual-workspace default-resolver behavior was independently confirmed by
compiling against Cargo 1.97.1, 2026-07-19.

## Table of contents

1. [The three resolver versions, at a glance](#the-three-resolver-versions-at-a-glance)
2. [Setting the resolver, and the virtual-workspace trap](#setting-the-resolver-and-the-virtual-workspace-trap)
3. [What v2 actually changed: three narrower-unification cases](#what-v2-actually-changed-three-narrower-unification-cases)
4. [What v3 adds: the MSRV-aware resolver](#what-v3-adds-the-msrv-aware-resolver)
5. [A separate axis: whole-workspace feature unification](#a-separate-axis-whole-workspace-feature-unification)
6. [Pitfalls](#pitfalls)

## The three resolver versions, at a glance

| Version | Default for edition | Needs (to use explicitly) | Headline change |
|---|---|---|---|
| `"1"` | 2015, 2018 | any | The original resolver — unifies a dependency's features for a package regardless of context |
| `"2"` | 2021 | Rust ≥1.51 | Stops unifying features in three specific cases where v1 over-unified (below) |
| `"3"` | 2024 (stable since Rust **1.85.0**) | Rust ≥1.84 to set explicitly on an older edition | MSRV-aware resolving: prefers dependency versions compatible with your declared `rust-version` |

The resolver is a **global, workspace-wide** setting, not a per-crate one: "the resolver
version in dependencies is ignored, only the value in the top-level package will be
used" (Cargo Reference). A dependency pinning `resolver = "1"` in its own `Cargo.toml`
has zero effect on how *your* workspace resolves — only what your workspace root
declares matters.

## Setting the resolver, and the virtual-workspace trap

A root-package workspace infers its resolver from the root package's own `edition` —
declare `edition = "2024"` and you get resolver v3 automatically, no extra key needed.

A **virtual** workspace has no root package to infer an edition from, so it does not
default to matching its members' editions — verified directly:

```toml
# Cargo.toml — virtual workspace, resolver NOT set
[workspace]
members = ["cardstock-core", "cardstock-cli"]
# both members declare edition = "2024"
```

```text
$ cargo build
warning: virtual workspace defaulting to `resolver = "1"` despite one or more workspace
members being on edition 2024 which implies `resolver = "3"`
  |
  = note: to keep the current resolver, specify `workspace.resolver = "1"` in the
    workspace root's manifest
  = note: to use the edition 2024 resolver, specify `workspace.resolver = "3"` in the
    workspace root's manifest
  = note: for more details see https://doc.rust-lang.org/cargo/reference/resolver.html#resolver-versions
```

The build still succeeds — it's a warning, not an error — but every member silently
gets resolver **v1** semantics (the most over-unifying, least MSRV-aware option) despite
every single member declaring edition 2024. This is easy to never notice: nothing
*breaks*, dependency versions just unify slightly more aggressively than a resolver-v3
project would, invisibly. Always set it explicitly at the workspace root:

```toml
[workspace]
resolver = "3"
members = ["cardstock-core", "cardstock-cli"]
```

## What v2 actually changed: three narrower-unification cases

Resolver v1 unifies a dependency's enabled features across *every* place it's used in
the graph, with no regard for target, dependency kind, or build vs. test context. v2
(default since edition 2021) carves out three specific cases where that was surprising
and stops unifying in each:

**1. Target-specific dependencies** don't leak features to platforms that don't build
them:

```toml
[dependencies.common]
version = "1.0"
features = ["f1"]

[target.'cfg(windows)'.dependencies.common]
version = "1.0"
features = ["f2"]
```

Building for a non-Windows target, `f2` is **not** enabled — v1 would have turned it on
everywhere because `common` appears with `f2` *somewhere* in the manifest, regardless of
platform.

**2. Build-dependencies and proc-macros** don't unify with the same crate used as a
normal dependency:

```toml
[dependencies]
log = "0.4"

[build-dependencies]
log = { version = "0.4", features = ["std"] }
```

The build script's copy of `log` gets `std`; the library's own copy does not — v1 would
have unified them, turning `std` on for the shipped library too, purely because the
build script happened to want it.

**3. Dev-dependencies** don't unify with normal dependencies unless dev-dependencies are
actually being built (tests, examples, benches):

```toml
[dependencies]
serde = { version = "1.0", default-features = false }

[dev-dependencies]
serde = { version = "1.0", features = ["std"] }
```

The library normally links `serde` without `std`; only when built as a test/example
does the `std` feature apply — so a downstream consumer of the *library* (not running
its tests) never pays for a feature that exists purely to support its own test suite.

All three are about *keeping features from leaking sideways* — into a platform that
doesn't build the code, into a shipped artifact from a build-time-only need, or into a
library's real consumers from that library's own test suite.

## What v3 adds: the MSRV-aware resolver

Resolver v3 doesn't change feature unification further — it changes *which version* of
a dependency gets picked when several satisfy your version requirement, by taking
`rust-version` into account. Controlled by the config key
**`resolver.incompatible-rust-versions`** (confirmed exact name via the Cargo Reference
config page — note it's plural, `-versions`, not `-version`):

| Value | Behavior |
|---|---|
| `allow` (old default) | Treats `rust-version`-incompatible versions like any other — may pick a version your declared MSRV can't actually compile |
| `fallback` (v3's default) | Only considers `rust-version`-incompatible versions if *no* compatible version satisfies the requirement |

The capability itself (the `fallback` behavior) was stabilized as an **opt-in** one Rust
release before edition 2024 shipped it as the default — in **Rust 1.84.0** — via either
`resolver.incompatible-rust-versions = "fallback"` in `.cargo/config.toml`, or by
setting `resolver = "3"` explicitly (which then requires raising your own toolchain to
≥1.84). Edition 2024 (Rust ≥1.85) makes `fallback` the default with no config needed:
`edition = "2024"` implies `resolver = "3"` implies
`resolver.incompatible-rust-versions = "fallback"`.

Concretely (from the Cargo docs' own example): a package declaring `rust-version =
"1.62"` with `clap = "4.0"` gets resolved to **4.0.32**, not a newer 4.x release that
happens to require Rust 1.74 — v1/v2 would have picked whatever the newest
semver-compatible release is regardless of whether your declared MSRV can build it,
producing a `Cargo.lock` your own stated toolchain floor can't actually compile.
Override with `--ignore-rust-version` on the CLI, or by tightening the dependency's
version requirement so only versions above the MSRV-compatible one satisfy it, or by
pinning with `cargo update --precise`.

## A separate axis: whole-workspace feature unification

This is genuinely independent from the resolver version above and easy to conflate with
it. Regardless of resolver v1/v2/v3, when Cargo builds `Cargo.lock` for a workspace, it
resolves **as if every workspace member's features were all turned on simultaneously** —
this is what guarantees the lockfile has one consistent, buildable set of versions no
matter which member you later build. The surprising part is that this same
whole-workspace unification has historically also applied to *actual builds*, not just
lockfile generation: running `cargo build -p cardstock-cli` alone can still compile a
shared dependency with extra features, because a completely different, unrelated
workspace member (`cardstock-gui`, say) also depends on it with those features on — even
though `cardstock-gui` isn't part of this build at all.

Cargo has an **unstable** (nightly-only, `-Z feature-unification`) config key,
`resolver.feature-unification`, that lets you choose the scope explicitly instead of
accepting the historical default:

| Mode | Scope |
|---|---|
| `workspace` (the long-standing default behavior) | Unifies across **every** workspace member regardless of what you actually selected to build |
| `selected` | Unifies only across the packages you explicitly selected for this build (plus their dependencies) |
| `package` | No cross-package unification at all — prefers building a dependency twice over sharing a broader feature set |

As of this writing this is gated behind `-Z feature-unification` on nightly and *not*
something to rely on for a stable-toolchain project — it's included here because it's
the precise, documented root cause of a real and common complaint ("why did building
just my crate pull in a heavy feature I never asked for"), and it's the exact gap that
`cargo-hakari`'s workspace-hack pattern exists to paper over on stable today — see
`references/build-performance-and-target-directory.md`.

## Pitfalls

- **A virtual workspace silently resolving as v1** is the single highest-value thing to
  check first when a workspace's dependency resolution looks stale or the MSRV-aware
  resolver doesn't seem to be doing anything — confirm `resolver = "3"` is actually
  present at the workspace root, not just inferred from members' editions (it isn't, for
  virtual workspaces).
- **`resolver = "3"` inside a *member's* `Cargo.toml` does nothing** — per the Cargo
  Reference, only the top-level/workspace value is read; a member trying to set its own
  resolver is silently ignored, consistent with the resolver being a workspace-global
  option.
- **MSRV-aware resolving needs an accurate `rust-version`.** If `rust-version` is unset
  or wrong (lower than what your code/dependencies actually need), `fallback` mode has
  nothing correct to fall back to and the resolver can't help you — it's not a
  substitute for actually testing on your MSRV toolchain in CI.
- **Don't confuse the resolver *version* (v1/v2/v3, about feature-unification narrowing
  and MSRV-awareness) with feature-unification *scope* (workspace/selected/package,
  still unstable) — they're two different, independently-configured mechanisms that
  happen to both live under the word "resolver."**
