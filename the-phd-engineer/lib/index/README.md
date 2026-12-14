# lib/index/ — what `phd index` computes

Ported from the dashboard's former server-side indexer (it used to read the disk itself; the
hosted dashboard cannot), keeping its ignore rules and caps, plus Rust.

| module | job |
|---|---|
| `walk.mjs` | one bounded walk: tree (pruned for storage), source files, `.md` files, `Cargo.toml` paths. Ignores `node_modules`, `.git`, `target`, build output… |
| `tech.mjs` | tech stack and libraries from manifests (`package.json`, `Cargo.toml`, `requirements.txt`, `go.mod`). A version is a version: a spec that is a URL or a path is reported as `git` / `url` / `path` / `workspace` |
| `features.mjs` | features = top folders (or `.phd-features.json`); Rust crates/modules take precedence |
| `depgraph.mjs` | imports → feature-level dependency edges (JS/TS, Python, Go, Rust), with an mtime cache |
| `toml.mjs` | a small TOML reader — enough for Cargo manifests, tested |
| `rust.mjs` | Cargo workspace → `RustFacet`: members globs, `workspace = true` inheritance, features, binaries, dependencies, toolchain. `cargo` is never run. |
| `rustImports.mjs` | `use crate::…`, `mod …;`, `use <workspace_crate>::…` → edges |
| `frappe.mjs` | a bench → `FrappeFacet`: apps, versions, branches, `core` (decided by the git remote), sites |
| `build.mjs` | runs them in order and returns `{ index, rust, cache }` |

Everything here READS the disk and returns data; nothing is sent from this folder (`../push.mjs` does that).
The walk never follows a symbolic link. A file read by a fixed name (`package.json`,
`requirements.txt`, `go.mod`, `.phd-features.json`, `rust-toolchain`) is read only when it is a
regular file inside the project — itself, or through a link whose target is a file of the same
kind (`requirements.txt` → a `.txt`) inside the project that git tracks; a link leading out of it,
or to an untracked file such as a git-ignored `.env`, is never read (`../safeFiles.mjs`).
