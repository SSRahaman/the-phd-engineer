# Modules & Node interop: resolution modes, ESM/CJS in TS, type stripping, publishing types

## Picking `module` / `moduleResolution` (must match the real loader)

| You run code via | Set |
|---|---|
| Node directly (server, CLI) | `module: "nodenext"` (implies `moduleResolution: "nodenext"`) |
| A bundler (Vite, esbuild, webpack, Next) | `module: "esnext"` + `moduleResolution: "bundler"` (+ `noEmit`) |
| Old configs with `moduleResolution: "node"` / `baseUrl` | **removed in TS 7** — must migrate before upgrading |

> **TS 7 enforcement:** `moduleResolution: "node"` and standalone `baseUrl`
> were deprecated in TS 6.0 and are now **hard errors** in TS 7.0. There is
> no `ignoreDeprecations` escape hatch — these options simply don't exist in
> the Go-native compiler. Migrate to `"nodenext"` or `"bundler"` before
> upgrading to TS 7.

`nodenext` mirrors Node's REAL rules: package.json `"type"`, `.mts`/`.cts`,
`exports` maps, and — the sore spot — **relative imports need explicit
extensions, and you write `.js` even from `.ts` files**
(`import "./util.js"` resolving to `util.ts`), because TS types what the
*emitted* JS will do. `bundler` mode drops the extension requirement because
bundlers do.

## Format & interop rules (same as Node, typed)

- `.mts` → ESM always; `.cts` → CJS always; `.ts` follows the nearest
  package.json `"type"`. Emitted counterparts: `.mjs`/`.cjs`/`.js` (+
  `.d.mts`/`.d.cts`/`.d.ts`).
- ESM importing CJS: default import = `module.exports` (with
  `esModuleInterop`, always on since TS 6 — and permanently on in TS 7);
  named imports work when statically analyzable. CJS pulling ESM: dynamic
  `import()` only (in TS: `module: nodenext` handles it).
- **`verbatimModuleSyntax: true`** (recommended): forces `import type` for
  type-only imports and stops the compiler eliding imports "helpfully" —
  what you write is what's emitted. Prevents phantom side-effect imports
  disappearing and makes files safe for single-file transpilers (esbuild,
  SWC, Node's stripper).
- Path aliases: prefer package.json `imports` (`#app/*` — understood by Node
  AND TS nodenext) over tsconfig `paths` (compile-time only — runtime needs a
  bundler; and `baseUrl` is removed in TS 7). TS 6+ also supports `#/`
  subpaths.

## Node runs `.ts` directly — within limits

Modern Node executes TypeScript by **stripping types** (stable in current
lines): `node src/app.ts` works when the TS is *erasable* — type annotations,
interfaces, `type`, generics. **Not supported by stripping:** `enum`,
`namespace` with runtime code, class parameter properties
(`constructor(private x: number)`), `experimentalDecorators` emit — these need
real transpilation (`tsc`, esbuild/swc) or Node's transform flag where
available. Consequences:

- Write "erasable TypeScript" (union literals instead of enums; explicit
  field assignment instead of parameter properties) and dev-mode `node
  --watch src/app.ts` replaces ts-node.
- Node does NOT type-check — keep `tsc --noEmit` in CI regardless of how code
  runs. On TS 7, this is blazing fast with `--checkers <N>`.

## Tooling that imports `typescript` — the TS 7 gap

Tools that `import * as ts from 'typescript'` (ts-morph, typescript-eslint,
custom transformers, Volar/vue-tsc) **cannot use the TS 7 Go-native
compiler** — the programmatic API is not exposed. Until TS 7.1 (~Oct 2026),
use the side-by-side install:

```bash
npm i -D tsc6@npm:typescript@6
```

Point API-dependent tools at `tsc6` while using the main `typescript@7`
package for builds. See `tsconfig-and-compiler.md` for full setup.

## Publishing a typed package

```jsonc
{
  "type": "module",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",   // "types" FIRST in each condition block
      "import": "./dist/index.js"
      // add "require": "./dist/index.cjs" only if you truly support dual —
      // and then ship .d.cts too; beware the dual-package hazard
    }
  }
}
```

- Generate declarations with `declaration: true` (+ `declarationMap` so
  consumers' go-to-definition lands in your source).
- `isolatedDeclarations: true` (if adopted) forces explicit export types →
  much faster d.ts generation and single-file emit safety.
- Don't hand-edit `.d.ts`; don't publish `paths`-dependent output; test the
  published surface with `attw` (Are The Types Wrong) — it catches
  ESM/CJS/types mismatches consumers would hit.
- Ship ESM-only for new packages unless consumers demonstrably need CJS.

## Official docs
- TS modules handbook: https://www.typescriptlang.org/docs/handbook/2/modules.html
- Module resolution theory: https://www.typescriptlang.org/docs/handbook/modules/theory.html
- Node packages rules: https://nodejs.org/api/packages.html
- Node TypeScript support: https://nodejs.org/api/typescript.html
- verbatimModuleSyntax: https://www.typescriptlang.org/tsconfig/verbatimModuleSyntax.html
