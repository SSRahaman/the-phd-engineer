# lib/codemap/extract/ — the extractor

Turns one file's text into a `FileRecord` (§2.1) plus what the resolver needs (`x.imports`,
`x.dotted`). Pure: text in, objects out; the worker (`../worker.mjs`) reads the file and the
builder (`../build.mjs`) resolves imports against the whole file list afterwards.

Only tier 0 (regular expressions, §3.2) runs in this version. `treesitter.mjs` checks for vendored
grammars and always reports them unavailable until they are vendored (see `../grammars/README.md`).

## Files

| File | Job |
|---|---|
| `regex.mjs` | `extractRegex(text, { rel, lang, project })`: the entry. Code files go through `extractCode` (definitions, end lines, parents, flags, locals dropped, references with member/bare told apart and the approximate binding filter); DocType JSON, CSS/SCSS/Sass/Less, HTML, Frappe `patches.txt` and Vue/Svelte/Astro single-file components have their own paths; then the framework rules. |
| `mask.mjs` | `maskSource`: comments blanked, string, template and regex-literal contents blanked (a template's `${…}` code is kept), per language (Python prefixes and triple quotes, Rust lifetimes and raw strings, Ruby `=begin`, PHP `#`, C# verbatim strings). Positions and line numbers never move. |
| `rules.mjs` | The per-language definition patterns (`RULES`), how a body ends (`BODY`: braces, Python indentation, Ruby `end`), keyword stoplists. |
| `sig.mjs` | `makeSig` (the header line, body and value cut, literals scrubbed, 180 characters), `docAbove` (the comment block above a definition), `pyDocstring`. |
| `imports.mjs` | `importsOf`: import statements per language, line-anchored, for `../resolve.mjs`. |
| `frameworks.mjs` | §4.2 rules as small functions: Next.js, React hooks, Frappe (whitelisted methods, `hooks.py`, dotted strings, `frappe.call`, form events, DocType names), Electron IPC, Node routes, Angular, Python web routes, JVM, Go, PHP, Ruby, C#, mobile, Rust, file-system routes. `applyFrameworks` runs the ones the project's dependencies and files select. |
| `styles.mjs` | Style definitions (§4.3): CSS classes, ids and custom properties, Tailwind theme tokens (v3 config, v4 `@theme`), HTML classes and ids used, custom elements. |
| `doctype.mjs` | `doctypeOf`: a Frappe DocType JSON read through a key whitelist, never a description or a default. `readDoctype` makes the map's definition of it; its signature says the module and the field count, never Select options. `lib/index/frappeApi.mjs` takes the fields and choices from `doctypeOf`. |
| `treesitter.mjs` | `grammarStatus()`: the vendored grammars against `pins.json` (SHA-256 and licence per file); `tier1For(lang, status)`. |

## Rules

- Everything that becomes a name passes the engine's `validDefName` / `validRefName`; every
  signature passes `scrubLiterals`; the cleaner (`engine/clean.mjs`) is the backstop, not the filter.
- No pattern runs on raw text: masking comes first, so a string or a comment never yields a
  definition, a reference or an unbalanced brace.
- Scans are bounded (at most 200 lines looked ahead for a body; files over 1.5 MB never get here).
- A framework rule adds definitions with framework kinds and the `FRAMEWORK` flag, or references
  pinned to the file they name (`how: "string"`); it never removes what the language rules found.

Tests: `test/codemap-extract.test.mjs` (one fixture repository per §4.1 row and §4.2 framework,
`test/helpers/codemapRepos.mjs`), `codemap-resolve.test.mjs`, `codemap-privacy.test.mjs`.
