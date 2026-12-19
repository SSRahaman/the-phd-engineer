# Third-party notices

The PhD Engineer agent has no dependencies. This file records what it takes from other projects:
ideas and algorithms it re-implements, and (when they are vendored) the files it ships.

## Ideas and algorithms (re-implemented, not translated)

The code map (`lib/codemap/`) re-implements ideas from these projects. No code, query or binary of
theirs is copied; where a file says "Adapted from …" it names the file it follows.

| Project | Licence | What the code map takes |
|---|---|---|
| Aider-AI/aider | Apache-2.0 | the repository map: tag-based definitions and references, a file graph with referencer → definer edges weighted by the square root of the reference count, personalised PageRank, rank split onto definitions, a budgeted map (`engine/rank.mjs`, `engine/render.mjs`) |
| redhat-et/ripwire | Apache-2.0 | the resolution ladder, the softened name prior, dangling mass sent to the teleport vector, deterministic ties, `EDIT / READ / MISSING` locator lines, the gated prompt hook (`engine/rank.mjs`, `engine/query.mjs`) |
| MinishLab/semble | MIT | routing symbol-like queries to lexical search, the definition boost, path penalties, per-file saturation (`engine/lexical.mjs`) |
| codegraph | MIT | web-tree-sitter in a worker with a parse deadline and recycling, `route` / `component` kinds, the confidence vocabulary, `_meta` always-load, answers capped near 25,000 characters (`pool.mjs`, `worker.mjs`, `engine/tools.mjs`) |
| cclsp | MIT | looking symbols up by name and kind, exact match first, the "no match of that kind" note (`engine/query.mjs`) |
| oraios/serena | GPL-3.0 (application) | the name-path grammar `Parent/name`, `/name`, and references grouped by their enclosing definition. **Ideas only**: no code |

Apache-2.0 asks that a file translating code says so and carries the licence and NOTICE; nothing
here is translated, so no Apache-2.0 text is included. If that changes, the file gets an
"Adapted from <repo>/<file> (Apache-2.0)" header and this file gets the licence text and the NOTICE.

## Vendored files

None yet. The tree-sitter runtime (`web-tree-sitter`, MIT) and the grammar packages of the design's
§3.3 table (all MIT; the Dart grammar's LICENSE text is MIT while its package.json says ISC) are
**added when the grammars are vendored** (`scripts/vendor-grammars.mjs`, see
`lib/codemap/grammars/README.md`). Each package gets a row here with its name and version, licence,
copyright line, source URL and the files taken from it, and its LICENSE file is kept verbatim in
`lib/codemap/grammars/LICENSES/`.

| Package | Version | Licence | Files |
|---|---|---|---|
| web-tree-sitter | 0.27.3 | MIT | added when the grammars are vendored |
| tree-sitter grammars (§3.3) | per `pins.json` | MIT | added when the grammars are vendored |
