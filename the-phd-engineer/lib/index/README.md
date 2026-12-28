# lib/index/ — what `phd index` computes

Ported from the dashboard's former server-side indexer (it used to read the disk itself; the
hosted dashboard cannot), keeping its ignore rules and caps, plus Rust.

| module | job |
|---|---|
| `walk.mjs` | one bounded walk, which leaves out a second working copy (Git worktree) of what is in the project already: tree (pruned for storage), source files, `.md` files, `Cargo.toml` paths, and `manifests`: the manifests and marker files stack detection reads (at most 400, no deeper than 4 folders, the shallowest kept first; its own counter, so hundreds of `package.json` files never use up the room of the Cargo list). Which names count is a rule the caller hands in (`wantManifest`; the registry's rule is `manifestWanted()` in `lib/stacks.mjs`). Ignores `node_modules`, `.git`, `target`, build output and the generated folders of the stacks in `stacks/registry.json` (`Pods`, `DerivedData`, `.dart_tool`, `.expo`, `.svelte-kit`, `.nuxt`, `.angular`, `obj`, `.build`, `cmake-build-*`…). `IGNORE` is also what `lib/stacks.mjs` skips. `from` walks one folder of the project only, `apps` of a bench without a project app: the tree begins there and every path still begins at the project |
| `tech.mjs` | the index's tech and library lists, made from one reading of the project against the stack table (`../stacks.mjs`): it opens no manifest itself. `detectTech` → the stacks found, then tech that is not a stack (Express, Docker, the crates `rust.mjs` names), each once, 80 at most. `detectLibraries` → every declared dependency of every manifest the walk found, with its version, kind, the manifest it is in, and a link: the project folder's manifests first, what ships before what is only for development, 600 at most. Without the walk's list, only the project folder's own manifests are read. A link is built from the package name and a fixed address per ecosystem (`libraryUrl`), never from the manifest, and not at all for a name that is not package-shaped, a name that had to be cleaned, or a dependency fetched from git, a path or a private server. `cleanUrl` is the same clamp the server applies |
| `manifests.mjs` | pure readers, text in and dependencies out, for every manifest the stack registry (`../../stacks/registry.json`) detects by: npm, PyPI, Composer, RubyGems, pub, NuGet, Maven, Gradle (and its version catalog), SwiftPM, Go, Cargo, vcpkg, Conan, CMake. Holds the one rule for what a version may be (`depVersion`, `rangeFloor`). Imports no `node:` module: it cannot open a file. Called by `../stacks.mjs`, which does the reading (size checked first, links only through `readOwnFile`) |
| `features.mjs` | features = top folders (or `.phd-features.json`); Rust crates/modules take precedence. On a bench without a project app they are the apps of one's own. A folder `apps` that holds neither Frappe nor a link to it is no bench, and nothing is left out. An app that is a link is not walked, and `phd index` names it. What of `.phd-features.json` cannot be used is said too, by its entry or its line (`leftOut`), and the index goes on. A byte order mark in front of it is read over |
| `depgraph.mjs` | imports → feature-level dependency edges (JS/TS, Python, Go, Rust), with an mtime cache |
| `toml.mjs` | a small TOML reader — enough for Cargo manifests, tested |
| `rust.mjs` | Cargo workspace → `RustFacet`: members globs, `workspace = true` inheritance, features, binaries, dependencies, toolchain. `cargo` is never run. |
| `rustImports.mjs` | `use crate::…`, `mod …;`, `use <workspace_crate>::…` → edges |
| `frappe.mjs` | a bench → `FrappeFacet`: apps (not a worktree of an app that is there too, `appsAmong`; `appOf` says which app such a folder belongs to), versions, branches, `core` (decided by the git remote), sites (the folders in `sites/` with a `site_config.json`, as bench tells them). `isBenchOrApp(dir)` is the one check the stack table cannot spell; `project.mjs` and `tech.mjs` hand it to `detectStacks`. `loneApp(root)` finds the app in a folder that is linked without its bench. Both know an app by the `app_name` in the `hooks.py` of its package, whatever the folder is called |
| `frappeApi.mjs` | `readFrappeApi(dir, name)`: what one app offers to everybody who builds on it, its whitelisted functions and its DocTypes. It stands on the code map's masks and brackets (`../codemap/extract`), never on a second reader of Python. With `seen` it answers null, and opens no file, when nothing changed since that `mark`. What is sent, and which of two computers counts: `phd documentation/dev documentation/What a Frappe app offers.md` |
| `build.mjs` | runs them in order and returns `{ index, rust, cache }`, and `leftOut`: in one sentence what the limits below took away (`capped`). The walk is given the stack table's rule (`manifestWanted()`), and its `manifests` list is read once (`readStacks`) for both the tech and the library list |

**The limits, and who hears of them** (#card1797). What a limit takes away is counted (`found` in `walk.mjs`, `features.mjs`, `rust.mjs`
and `scanBench`) and said by `phd index`, `phd link --all` and `phd_index_project`, in one line. The hooks say nothing.

| Of | At most |
|---|---|
| documents, folders without a README | 500 and 200 |
| features | the 24 largest folders, 80 crates, and 200 in all. Those in `.phd-features.json` all go up |
| source files whose imports are read | 30,000, none over 1.5 MB |
| folders inside one folder of the tree | the 60 largest |
| levels, files | 12 below the top folder, and no new folder after 200,000 files |
| a bench | 80 apps, 80 folders of each, 100 sites |
| manifests | 400, and 400 `Cargo.toml` with 300 crates |
| libraries | 600, those of the top folder first. One that stands in three manifests counts three times |

Nobody hears of these, because no project comes near them: 80 technologies, 400 dependencies in one manifest, a manifest over 512 KB,
and in the dependency graph 300 boxes and 4,000 lines.

Everything here READS the disk and returns data; nothing is sent from this folder (`../push.mjs` does that).
The walk never follows a symbolic link. A file read by a fixed name (`package.json`,
`requirements.txt`, `go.mod`, `.phd-features.json`, `rust-toolchain`) is read only when it is a
regular file inside the project — itself, or through a link whose target is a file of the same
kind (`requirements.txt` → a `.txt`) inside the project that git tracks; a link leading out of it,
or to an untracked file such as a git-ignored `.env`, is never read (`../safeFiles.mjs`).
