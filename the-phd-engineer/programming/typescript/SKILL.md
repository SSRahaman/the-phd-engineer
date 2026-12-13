---
name: typescript
description: >-
  Deep, production-grade TypeScript expertise — the typed superset of
  JavaScript. Covers the type system (structural subtyping, any vs unknown vs
  never, narrowing & control-flow analysis, generics & constraints, utility
  types, discriminated unions, conditional/mapped/template-literal types,
  satisfies, branded types), compiler configuration (tsconfig strict family,
  the TypeScript 7.0 Go-native compiler "tsgo" with --checkers/--builders
  parallel flags, the TS 6.0 bridge-release defaults & removals, deterministic
  type ordering, the programmatic-API gap and side-by-side install strategy),
  modules & Node interop (nodenext vs bundler resolution, ESM/CJS in TS,
  verbatimModuleSyntax, Node's type-stripping of .ts files, publishing
  declaration files), runtime-boundary validation (unknown + schema
  validation), and production-grade scale (domain boundaries, feature-first
  org, AI-native typing strategies). Use this whenever a task involves
  TypeScript — writing or reviewing .ts/.tsx code, fixing type errors,
  API, configuring or debugging tsconfig/tsc builds, migrating JS→TS or
  TS 5→6→7, choosing versions, setting up the Go-native compiler, auditing
  tooling compatibility (ts-morph, typescript-eslint, custom transformers),
  tuning parallel type-checking, or publishing typed npm packages — even if the
  user just says "TS", shows a type error message, or the project merely
  contains a tsconfig.json. Pair with the `nodejs` skill for runtime questions,
  `react`/`nextjs` for framework typing.
---

# TypeScript — production language & compiler skill

TypeScript is a **static type-checker over JavaScript**: all analysis happens
before runtime, then types are erased. Its power comes from modeling what the
code *actually does* (structural typing + control-flow analysis), and its
failure mode is teams switching the checker off (`any`, loose config) until it
proves nothing.

## Current release snapshot (verified 2026-07-19 — refresh monthly)

| Version | Status | What matters |
|---|---|---|
| **7.0** (2026-07-08) | **Stable / current** | **Go-native compiler** ("tsgo"): 8×–12× faster type-checking, shared-memory parallel checking (`--checkers N`), parallel project-reference builds (`--builders N`), deterministic content-based type ordering. All TS 6.0 deprecations are now **hard removals** (`ignoreDeprecations: "6.0"` no longer works). **No programmatic compiler API** — `import * as ts from 'typescript'` is gone; tools like `ts-morph`, `typescript-eslint`, custom AST transformers need the `@typescript/typescript6` side-by-side package until TS 7.1 (~Oct 2026). Install: `npm i -D typescript@7` |
| **6.0** (2026-03-23) | **Previous / bridge** | The LAST JS-based compiler. **New defaults:** `strict: true`, `module: esnext`, `target: es2025`, `types: []` (no auto `@types/*`), `noUncheckedSideEffectImports: true`, `rootDir: .`. **Removed:** `target es5`, `module amd/umd/system/none`, `moduleResolution classic`, `--outFile`, `import … assert`. **Deprecated** (now removed in 7): `moduleResolution node`, `baseUrl`, `downlevelIteration`, disabling `esModuleInterop`/`allowSyntheticDefaultImports`/`alwaysStrict`. Migration codemod: `ts5to6` |
| 5.9 and older | Superseded | Maintenance only; must go through 6.0 before reaching 7 |

If today is well past the verified date, confirm against the live sources in
[references/versions-and-updates.md](references/versions-and-updates.md) —
that file also holds this skill's **monthly update protocol**.

## The mental model

1. **Types are shapes, not names.** Compatibility = source has at least the
   target's members (structural subtyping). Exceptions that bite: `private`/
   `protected` members must come from the SAME declaration; classes compare
   instance sides only; a generic param only matters if it's *used* in the
   structure (`Empty<number>` ≡ `Empty<string>`).
2. **`unknown` in, proofs out.** External data (HTTP bodies, JSON, env, DB
   rows) is `unknown`, never `any` — then *narrow* with runtime checks or a
   schema validator. `any` is contagious and silently disables the checker;
   `never` is your exhaustiveness guarantee in `switch` defaults.
3. **Narrowing is the language.** `typeof`/`instanceof`/`in`/equality/
   discriminant checks drive control-flow analysis. Design unions so they're
   narrowable: give every variant a literal `kind` field (discriminated
   unions) instead of optional-field soup.
4. **`strict: true` is non-negotiable** (the 6.0+ default). Most of its
   value is `strictNullChecks` — `find()`, map lookups, and optional props
   return `T | undefined` and the compiler forces the existence check that
   would otherwise be a production `TypeError`.
5. **Generics are for relationships, not decoration.** Introduce a type param
   only when it links two positions (arg↔return, key↔object via
   `K extends keyof T`). Constrain (`extends`) to require capabilities.
6. **Types are erased — the boundary is runtime.** A cast (`as`) is a promise,
   not a check. Anything crossing a trust boundary needs validation the
   emitted JS actually performs (DTOs vs. Models).
7. **Types are Architectural Seams.** In production, treat exported types as
   versioned infrastructure. Use strict domain boundaries and never let raw
   API data leak into UI components unvalidated.
8. **The config is part of the code.** `module`/`moduleResolution` must match
   how the code is actually loaded (Node ESM vs bundler); wrong pairs produce
   "works in editor, dies at runtime". See the tsconfig reference.
9. **The compiler is now Go, but semantics are unchanged.** TS 7's Go-native
   compiler is a faithful port — same type-checking behavior, same errors.
   The difference is speed (8×–12×) and architecture (parallel, deterministic
   ordering). Code that type-checks under TS 6 type-checks identically under
   TS 7, with the sole exception of rare ordering-sensitive inference diffs
   (fix by adding explicit annotations).

## Workflow

- **Type errors, unions, generics, API typing** →
  [references/type-system-essentials.md](references/type-system-essentials.md)
- **Advanced type-level work** (conditional/mapped/template-literal, satisfies,
  branded types, assertion functions, exhaustiveness) →
  [references/advanced-types-and-patterns.md](references/advanced-types-and-patterns.md)
- **Production Architecture & Scale** (monorepos, DTOs vs Models, AI-native
  typing, feature-first boundaries) →
  [references/production-architecture.md](references/production-architecture.md)
- **tsconfig, strictness, TS 6→7 migration, Go-native compiler setup,
  parallel build tuning, side-by-side tooling strategy** →
  [references/tsconfig-and-compiler.md](references/tsconfig-and-compiler.md)
- **ESM/CJS interop, Node running .ts directly, publishing typed packages** →
  [references/modules-and-node-interop.md](references/modules-and-node-interop.md)
- **Version advice / refreshing this skill** →
  [references/versions-and-updates.md](references/versions-and-updates.md)

Runtime behavior (event loop, processes, crypto…) belongs to the **`nodejs`**
skill; React/Next typing conventions to **`react`**/**`nextjs`**; Supabase
RLS/Edge-Function architecture (often co-researched with TS) to **`supabase`**.
