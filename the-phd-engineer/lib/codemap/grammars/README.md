# lib/codemap/grammars/ — the tree-sitter runtime and grammars (not vendored yet)

Tier 1 of the code map (design §3.1, §3.3) parses code with `web-tree-sitter` and one WebAssembly
grammar per language. **Nothing is vendored here yet**: the owner has not approved the download.
Until this folder holds a `pins.json`, `extract/treesitter.mjs` reports "not available" and every
language is mapped by the regex tier (`extract/regex.mjs`), which is the design's own fallback. The
build records that in the scope's `state.json` (`extractor`) and in each manifest's `tiers`.

## What will live here

| File | From |
|---|---|
| `pins.json` | written by `scripts/vendor-grammars.mjs` (format below) |
| `web-tree-sitter.js`, `web-tree-sitter.wasm` | `web-tree-sitter@0.27.3` (MIT) |
| `tree-sitter-<lang>.wasm` | the official grammar packages of §3.3 (all MIT) |
| `queries/<lang>-tags.scm` | the official `tags.scm` of each grammar, copied verbatim |
| `LICENSES/<package>.LICENSE` | each package's LICENSE file, verbatim |

phd-authored queries (`queries/*-extra.scm`, `ident-*.scm`, `locals-*.scm`, `dart.scm`,
`kotlin.scm`) go to `lib/codemap/queries/` when the tier-1 pass is written.

## How to vendor (a maintainer, once the owner approves)

1. `node scripts/vendor-grammars.mjs --init` reads each package's `dist.integrity` from
   registry.npmjs.org (metadata only) and writes `pins.json` without hashes. **Review every
   integrity** it prints against the registry before going on.
2. `node scripts/vendor-grammars.mjs` downloads each pinned tarball, refuses it unless its SHA-512
   matches the pin, extracts only the listed `*.wasm`, `queries/*.scm` and LICENSE files (nothing is
   installed; no package script runs), and writes each file's SHA-256 into `pins.json`.
3. `node scripts/vendor-grammars.mjs --check` (no network) checks every file against its pin.
4. Add each package's name, version, licence and copyright line to `THIRD_PARTY.md`;
   `test/codemap-grammars.test.mjs` stops skipping and fails until they are there.

Swift and Dart take their wasm from `tree-sitter-wasm@2.0.5`, whose per-file sigstore bundles must
be checked (§3.3). The script cannot check them without a dependency, so it refuses that package:
those two languages stay on the regex tier until the check exists.

## `pins.json`

```jsonc
{
  "v": 1,
  "runtime": { "pkg": "web-tree-sitter", "version": "0.27.3", "license": "MIT",
               "integrity": "sha512-…", "files": { "package/web-tree-sitter.wasm": "web-tree-sitter.wasm" },
               "sha256": { "web-tree-sitter.wasm": "…64 hex…" } },
  "grammars": {
    "go": { "license": "MIT", "sources": [ { "pkg": "tree-sitter-go", "version": "0.25.0", "integrity": "sha512-…",
            "files": { "package/tree-sitter-go.wasm": "tree-sitter-go.wasm" } } ],
            "sha256": { "tree-sitter-go.wasm": "…" } }
  }
}
```

`sources` is a list because a grammar may take its wasm from one package and its licence or query
from another (§3.3). Destinations must stay in this folder (`*.wasm`, `queries/*.scm`,
`LICENSES/*`); licences must be MIT, ISC, Apache-2.0, BSD-2-Clause or BSD-3-Clause (§16).

## The run-time check

`extract/treesitter.mjs` `grammarStatus()` re-reads `pins.json` and checks every pinned file's
SHA-256 before any use; a file that differs is refused and its language uses regex. The size of the
folder (about 28 MB for all grammars, §0.2) is copied by `phd setup` with the rest of the package.
