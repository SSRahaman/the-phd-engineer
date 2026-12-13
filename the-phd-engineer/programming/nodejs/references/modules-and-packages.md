# Modules: CommonJS vs ESM, resolution, package.json

## Format detection

| Signal | Format |
|---|---|
| `.mjs` extension | ESM, always |
| `.cjs` extension | CJS, always (overrides package.json) |
| nearest `package.json` has `"type": "module"` | `.js` = ESM |
| nearest `package.json` lacks it / `"type": "commonjs"` | `.js` = CJS |
| `--input-type=module` / string eval | as flagged |

Modern Node also *syntax-detects* ESM in extensionless/ambiguous entry points,
but never rely on that in a project — set `"type"` explicitly.

## Resolution differences (the migration pain)

- **ESM is strict:** relative imports need the full filename —
  `import "./startup/index.js"`, never `./startup`. No automatic `index.js`,
  no extension guessing. (CJS `require()` does both.)
- ESM has no `__dirname`/`__filename`/`require` — use:
  ```js
  import { fileURLToPath } from "node:url";
  const __dirname = import.meta.dirname;         // Node ≥20.11; else:
  // const __dirname = path.dirname(fileURLToPath(import.meta.url));
  import { createRequire } from "node:module";
  const require = createRequire(import.meta.url); // escape hatch for CJS-only deps
  ```
- **Top-level `await` is ESM-only** — do async init (DB connect, secret fetch)
  at module load; impossible in CJS.
- Interop: ESM can `import` CJS (default export = `module.exports`; named
  exports via static analysis, not guaranteed). CJS can only load ESM via
  dynamic `import()` (async) — modern Node can also `require()` ESM when the
  module graph is synchronous, but don't design around it.
- JSON: `import data from "./x.json" with { type: "json" }`.
- Always prefer the `node:` prefix for builtins (`node:fs`) — unambiguous and
  immune to npm typosquats of builtin names.

## package.json that behaves in production

```jsonc
{
  "name": "@scope/pkg",
  "type": "module",
  "engines": { "node": ">=24" },
  "exports": {                       // the ONLY public surface once defined
    ".": {
      "types": "./dist/index.d.ts",  // keep "types" FIRST in each block
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"  // dual package (or drop CJS entirely)
    },
    "./package.json": "./package.json"
  },
  "imports": { "#internal/*": "./src/internal/*.js" }  // private # aliases
}
```

- `"exports"` **encapsulates**: anything not listed cannot be imported by
  consumers (deep-import breakage is intentional). Conditions are matched in
  order — `types` first, then `import`/`require`/`default`.
- **Dual-package hazard:** if a package ships both CJS and ESM builds and both
  get loaded, `instanceof` and singletons break (two module instances). Avoid
  by shipping ESM-only, or a thin CJS wrapper around one implementation.
- `"engines"` + CI check (`npm ci --engine-strict`) beats a README note.

## Migration advice (CJS → ESM)

Recommend ESM for anything new: it's the standard, enables top-level await,
static analysis, better tree-shaking. Mechanical steps: set `"type": "module"`,
add file extensions to relative imports, replace `__dirname`/`require`
patterns as above, convert `module.exports` to `export`/`export default`,
switch dynamic conditional requires to `await import()`. Native TS: modern
Node runs `.ts` files by stripping types (`node file.ts`, type-stripping is
stable in current lines; no type *checking* — keep `tsc --noEmit` in CI).
`module.register()` for loader hooks is runtime-deprecated as of Node 26 —
prefer `module.registerHooks()` (synchronous hooks) when customizing loading.

## Official docs
- Packages: https://nodejs.org/api/packages.html
- ESM: https://nodejs.org/api/esm.html
- CJS: https://nodejs.org/api/modules.html
- module API: https://nodejs.org/api/module.html
- TypeScript in Node: https://nodejs.org/api/typescript.html
