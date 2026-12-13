# TypeScript versions — live state + this skill's monthly update protocol

> **Last refreshed: 2026-07-19.** If today is more than ~5 weeks past this
> date, treat the snapshot as stale and run the protocol below before giving
> version or migration advice — ESPECIALLY the TypeScript 7.1 API status.

## Snapshot (2026-07-19)

- **7.0 — stable/current** (GA released **2026-07-08**). The **Go-native
  compiler** ("tsgo"): complete rewrite from JS to Go. 8×–12× faster
  type-checking (VS Code Playwright 77s → 7.5s; TypeORM ~8–13×),
  shared-memory parallel checking (`--checkers N`), parallel project-reference
  builds (`--builders N`), deterministic content-based type ordering.
  **All TS 6.0 deprecations are now hard removals** (`ignoreDeprecations:
  "6.0"` is gone). **No programmatic compiler API** — `import * as ts from
  'typescript'` is unavailable; tools relying on it (`ts-morph`,
  `typescript-eslint`, custom transformers) need the side-by-side TS 6
  package until TS 7.1. Install: `npm i -D typescript` (defaults to 7.x).
- **7.1 — expected ~October 2026** (not yet released — verify!). Will
  introduce a stable programmatic API for the Go-native compiler, resolving
  the `ts-morph` / `typescript-eslint` / custom transformer gap.
- **6.0 — previous/bridge** (released 2026-03-23). The last JavaScript-based
  compiler; served as a deliberate bridge to 7. Key deltas: defaults flipped
  (`strict: true`, `module: esnext`, `target: es2025`, `types: []`,
  `noUncheckedSideEffectImports: true`, `rootDir: .`); removals
  (`target es5`, AMD/UMD/System modules, `moduleResolution classic`,
  `--outFile`, `import … assert`); deprecations that became removals in 7
  (`moduleResolution node`, `baseUrl`, `downlevelIteration`, disabling
  esModuleInterop/allowSyntheticDefaultImports/alwaysStrict); additions
  (`#/` subpath imports, bundler-resolution-with-CJS, Temporal lib types,
  `es2025`, `--stableTypeOrdering`, `ts5to6` codemod). Still needed
  alongside TS 7 for tooling that requires the programmatic API.
- **5.9 and earlier** — superseded; maintenance only.

Default advice: **new projects → TS 7.0** with `strict: true` +
`nodenext`/`bundler` resolution. Existing codebases on TS 5.x → migrate
through 6.0 first (use `ts5to6` codemod), clear all deprecations, then
upgrade to 7. If your toolchain depends on `ts-morph` or `typescript-eslint`,
install TS 6 side-by-side (`npm i -D tsc6@npm:typescript@6`) until 7.1
ships. **Never** start anything on `moduleResolution node`/`baseUrl`/es5
patterns — these are permanently removed.

## Monthly update protocol (run by the `monthly-skills-refresh` task or manually)

1. **Fetch the release state:**
   - https://github.com/microsoft/TypeScript/releases — latest stable + RC/beta tags.
   - https://devblogs.microsoft.com/typescript/ — announcement posts (the
     authoritative "what changed & why", including native-compiler progress).
   - npm dist-tags for `typescript` (`latest`, `beta`, `rc`) and
     `@typescript/native-preview` if relevant.
2. **On a new stable release:** read its announcement + release notes
   (https://www.typescriptlang.org/docs/handbook/release-notes/); collect new
   features, changed defaults, deprecations/removals, breaking inference
   changes.
3. **Update the skill files** (surgical edits only):
   - `SKILL.md` — snapshot table + verified date.
   - This file — snapshot + "Last refreshed" date.
   - If a release changed guidance elsewhere (a flag rename, a new default, a
     resolution-mode change, type-stripping scope in Node), patch the affected
     reference (`tsconfig-and-compiler.md`, `modules-and-node-interop.md`,
     `type-system-essentials.md`, `advanced-types-and-patterns.md`) so advice
     matches the CURRENT stable; phrase superseded facts as historical.
   - The **TS 7.1 API release** is the next big expected event: once shipped,
     update the programmatic API guidance, remove side-by-side workaround
     advice for tooling, and note any new API surface.
4. **Spot-check 2–3 cited typescriptlang.org URLs** for moved/dead pages
   (the handbook reorganizes occasionally); fix links.

## Sources of truth
- Releases: https://github.com/microsoft/TypeScript/releases
- Announcements: https://devblogs.microsoft.com/typescript/
- Release notes: https://www.typescriptlang.org/docs/handbook/release-notes/
- TSConfig reference: https://www.typescriptlang.org/tsconfig/
- Native preview: https://www.npmjs.com/package/@typescript/native-preview
