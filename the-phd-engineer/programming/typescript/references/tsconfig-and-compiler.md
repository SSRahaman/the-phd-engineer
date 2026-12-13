# tsconfig & the compiler: strictness, TS 7 Go-native compiler, TS 6.0 defaults, migration

## The strict family (all on under `strict: true` — the default since TS 6.0)

- **`strictNullChecks`** — the big one: `null`/`undefined` become distinct
  types. `array.find()`, index signatures (`noUncheckedIndexedAccess` adds
  this for element access — worth enabling, NOT in strict), optional props all
  force existence checks at compile time instead of `TypeError` at 3 a.m.
- `noImplicitAny` — no silent `any` when inference fails.
- `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`
  (class fields must be initialized or declared `!`), `noImplicitThis`,
  `useUnknownInCatchVariables`, `alwaysStrict` (emit "use strict").
- **Mandatory for production beyond strict:** 
  - `noUncheckedIndexedAccess` (forces undefined checks on array access)
  - `exactOptionalPropertyTypes` (differentiates between omitting a key vs setting it to undefined)
  - `noPropertyAccessFromIndexSignature` (forces `obj['key']` syntax for dynamic records, leaving `obj.key` for static types)
  - `noImplicitOverride`, `noFallthroughCasesInSwitch`, `forceConsistentCasingInFileNames`.

## TypeScript 7.0 — Go-native compiler (GA 2026-07-08)

The **current stable release**. The entire compiler was rewritten from
JavaScript to **Go** (project "Corsa"), producing a native binary (`tsgo`
under the hood, but invoked as `tsc` as usual). This is the single biggest
architectural change in TypeScript's history.

### What you get

- **8×–12× faster type-checking** on large codebases (VS Code Playwright
  77s → 7.5s; TypeORM ~8–13×). Small projects see smaller but still
  meaningful gains.
- **Shared-memory parallel checking**: the Go compiler uses goroutines +
  shared memory rather than the old single-threaded JS event loop.
- **New CLI flags for parallelism:**
  - `--checkers <N>` — number of parallel type-check workers. Higher values
    trade memory for speed; tune for your CI machine's core count.
  - `--builders <N>` — parallel project-reference builds. Useful for
    monorepos with `composite: true`.
- **Deterministic type ordering**: types are now ordered by content hash, not
  encounter order. This eliminates a class of non-deterministic inference
  results, but can surface rare diffs where old code depended on the
  accidental encounter order. Fix by adding explicit type annotations at
  the affected sites.
- **Reduced memory usage** compared to the JS compiler on equivalent
  workloads.

### What's removed (all TS 6.0 deprecations are now hard errors)

These options **no longer work** — `ignoreDeprecations: "6.0"` is gone:

| Removed option | Migration |
|---|---|
| `moduleResolution: "node"` | → `"nodenext"` (Node projects) or `"bundler"` (bundled apps) |
| `baseUrl` (without `paths`) | Fold prefixes into `paths` entries or use package.json `imports` |
| `downlevelIteration` | Remove — `target` is `es2025`+ (iterators are native) |
| Disabling `esModuleInterop` | Remove the `false` — it's always on |
| Disabling `allowSyntheticDefaultImports` | Remove the `false` — it's always on |
| Disabling `alwaysStrict` | Remove the `false` — it's always on |

### Programmatic API gap (the "Strada" issue)

The Go-native compiler does **not** expose the old `import * as ts from
'typescript'` programmatic API. This breaks:

- **`ts-morph`** — AST manipulation / code generation
- **`typescript-eslint`** — type-aware linting rules
- **Custom AST transformers / build plugins** (`ts-patch`, etc.)
- **Template checkers** (Volar for Vue/Svelte/Astro)
- **`ts-jest`** setups that use the compiler API directly

**Timeline:** A stable programmatic API for the Go compiler is expected in
**TypeScript 7.1** (~October 2026).

**Workaround now:** Side-by-side install (see migration section below).

### Same semantics, different speed

TS 7 is a faithful port — code that type-checks under TS 6 produces the same
errors under TS 7. The only differences are:

1. Deterministic type ordering (rare inference diffs — fix with annotations)
2. The removed deprecated options listed above
3. No programmatic API (tooling, not your code)

## TypeScript 6.0 — what changed (2026-03, now "previous/bridge")

**New defaults** (fresh `tsc` behavior; explicit settings override):

| Option | 5.x default | 6.0 default |
|---|---|---|
| `strict` | off | **on** |
| `module` | `commonjs` | `esnext` |
| `target` | `es5` | `es2025` |
| `types` | all `@types/*` | **`[]`** — the most common upgrade breaker: add back what you use (`"types": ["node"]`), 20–50% check-time win |
| `rootDir` | inferred | tsconfig directory |
| `noUncheckedSideEffectImports` | off | on |

**Removed in 6.0:** `target es5`, `module amd|umd|system|none`,
`moduleResolution classic`, `--outFile`, `import … assert` (use `with`),
legacy `module Foo {}` body syntax (use `namespace`).

**Deprecated in 6.0** (removed in 7 — see above):
`moduleResolution node` (→ `nodenext`/`bundler`), `baseUrl` (fold the prefix
into `paths`), `downlevelIteration`, and turning OFF
`esModuleInterop`/`allowSyntheticDefaultImports`/`alwaysStrict`.

**Also:** `tsc foo.ts` now errors when a tsconfig exists (`--ignoreConfig` to
bypass); `#/*` subpath imports supported; `bundler` resolution allowed with
CJS; Temporal lib types; `es2025` target/lib; migration codemod `ts5to6`.

---

## Migration: TS 6 → TS 7 (step-by-step)

### Pre-flight (while still on TS 6)

1. **Clear every deprecation**: Remove `"ignoreDeprecations": "6.0"` and fix
   all deprecated options — they become hard errors in 7.
2. **Run `--stableTypeOrdering` once in CI** (~25% slower — diagnostic only):
   surfaces inference diffs caused by deterministic ordering. Fix by adding
   explicit type annotations where results differ.
3. **Trial the native compiler early**:
   ```bash
   npm i -D @typescript/native-preview
   npx tsgo --project tsconfig.json
   ```
   Compare output to `tsc` — most projects need zero code changes.

### Audit tooling dependencies

Search your codebase for anything importing the compiler API:
```bash
rg "from ['\"]typescript['\"]|require\(['\"]typescript['\"]\)" .
```

Common dependencies to check:
- `ts-morph` — blocked until 7.1
- `typescript-eslint` — blocked until 7.1
- `ts-jest` (with transformer) — may need config change
- `ts-patch` / `ttypescript` — blocked
- Volar / vue-tsc — check for Go-native support

### Side-by-side install

Keep TS 6 for tooling that needs the API, use TS 7 for builds:

```bash
# Install TS 7 as the primary compiler
npm i -D typescript@7

# Install TS 6 alongside for tooling
npm i -D tsc6@npm:typescript@6
```

Your `package.json`:
```json
{
  "devDependencies": {
    "typescript": "^7.0.0",
    "tsc6": "npm:typescript@^6.0.0"
  }
}
```

Usage:
```bash
# Primary builds — Go-native, 8×–12× faster
npx tsc --project tsconfig.json

# Linting / ts-morph / tooling that needs the API
npx tsc6 --project tsconfig.json
```

Configure `typescript-eslint` to resolve against `tsc6`:
```js
// eslint.config.js
import tseslint from 'typescript-eslint';
export default tseslint.config({
  languageOptions: {
    parserOptions: {
      // Point to the TS 6 install for API access
      typescriptLocation: require.resolve('tsc6'),
    },
  },
});
```

### CI/CD split strategy

```yaml
# Example CI config
steps:
  - name: Type-check (fast, TS 7)
    run: npx tsc --noEmit --checkers 4

  - name: Lint (needs API, TS 6)
    run: npx eslint . --max-warnings 0

  - name: Build (fast, TS 7)
    run: npx tsc --project tsconfig.build.json --builders 4
```

### Common pitfalls

- **"Unknown compiler option"** on `moduleResolution: "node"` → change to
  `"nodenext"` or `"bundler"`.
- **`ignoreDeprecations` not recognized** → remove it entirely and fix all
  the options it was suppressing.
- **Linting breaks after upgrade** → install `tsc6` side-by-side and
  configure eslint to use it.
- **Inference diffs on union types** → add explicit type annotations. Run
  `--stableTypeOrdering` on TS 6 first to catch these proactively.

## Migration: TS 5.x → TS 7 (two-step)

You **must** go through TS 6.0 first — it's the bridge release:

1. **TS 5 → TS 6**: Run the `ts5to6` codemod, fix new-default breakage
   (especially `"types": []`), resolve all deprecation warnings.
2. **TS 6 → TS 7**: Follow the migration guide above.

Skipping TS 6 means hitting both sets of breaking changes at once with no
codemod support — not recommended.

## A production baseline (Node service, TS 7)

```jsonc
{
  "compilerOptions": {
    "target": "es2025",
    "module": "nodenext",           // sets moduleResolution nodenext
    "strict": true,                 // The absolute minimum
    
    // Production Hardening Flags
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noPropertyAccessFromIndexSignature": true,
    "noImplicitOverride": true,
    
    "verbatimModuleSyntax": true,
    "types": ["node"],
    "rootDir": "src",
    "outDir": "dist",
    "declaration": true,
    "sourceMap": true,
    "skipLibCheck": true            // pragmatic: don't re-check node_modules d.ts
  },
  "include": ["src"]
}
```

Bundled app (Vite/Next/esbuild): `module: "esnext"` +
`moduleResolution: "bundler"` + `noEmit: true` (the bundler emits; tsc only
checks). Framework configs (Next.js) manage their own — don't fight them.

## Build performance triage

Slow `tsc`: first, **are you on TS 7?** The Go-native compiler is the single
biggest performance fix available. Beyond that:

- `--extendedDiagnostics` / `--generateTrace` to find the cost.
- Tune `--checkers <N>` — more workers = faster checks, more memory.
- Usual causes: giant unions/recursive conditional types, `types` pulling every
  `@types` package (fixed by the 6.0+ default), missing `skipLibCheck`,
  re-checking generated files.
- Project references (`composite: true`) split monorepos into incremental
  units; use `--builders <N>` to parallelize their builds.

## Official docs
- TSConfig reference: https://www.typescriptlang.org/tsconfig/
- strict: https://www.typescriptlang.org/tsconfig/strict.html
- strictNullChecks: https://www.typescriptlang.org/tsconfig/strictNullChecks.html
- TS 7.0 announcement: https://devblogs.microsoft.com/typescript/announcing-typescript-7/
- TS 6.0 announcement: https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/
- Release notes index: https://www.typescriptlang.org/docs/handbook/release-notes/
- Native preview: https://www.npmjs.com/package/@typescript/native-preview
