# Advanced types & patterns: unions, conditional/mapped types, satisfies, branding, runtime boundaries

## Discriminated unions — the ONLY way to model state machines

In production, never model complex state with optional boolean flags (`isLoading`, `isError`). Always use discriminated unions to make illegal states unrepresentable.

```ts
type Job =
  | { status: "queued"; queuedAt: Date }
  | { status: "running"; startedAt: Date; progress: number }
  | { status: "failed"; error: string };
```

- One literal discriminant (`status`/`kind`/`type`) per variant → narrowing is
  a single `===`; impossible states (progress on a failed job) become
  *unrepresentable* instead of runtime checks.
- Pair with the `never` exhaustiveness pattern (see essentials) so new
  variants break the build where they're unhandled.
- **Anti-pattern to replace on sight:** One interface with many optional fields +
  comments explaining which combinations are valid. Refactor to a discriminated union immediately.

## Conditional, mapped & template-literal types

```ts
type ElementOf<T> = T extends readonly (infer E)[] ? E : never;   // infer
type Nullable<T> = { [K in keyof T]: T[K] | null };               // mapped
type Getters<T> = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] }; // key remap + template literal
type EventName = `${"click" | "focus"}:${string}`;                // template literal unions
```

- Conditional types distribute over unions (`T extends U ? X : Y` applied per
  member) — wrap in `[T] extends [U]` to disable distribution.
- Mapped-type modifiers: `+?`/`-?`, `+readonly`/`-readonly` (how
  `Partial`/`Required` are built).
- These power derived APIs (typed routers, event maps, ORM row types). Budget
  rule: if a type needs a comment longer than the type, simplify — deep
  recursive types also slow the checker (TS 7's parallel Go compiler is
  faster overall, but still charges for recursive type complexity per-worker).

## TS 7 and advanced types: deterministic ordering

TS 7's Go-native compiler uses **content-based deterministic type ordering**
instead of the old encounter-order approach. This matters for advanced types
because:

- **Union member ordering** in error messages and hover tooltips may differ
  from TS 6 — this is cosmetic, not semantic.
- **Rare inference diffs**: if your code depended on the accidental order in
  which the old JS compiler encountered types (e.g., overload resolution in
  complex generic contexts), TS 7 may infer differently. The fix is simple:
  add explicit type annotations at the affected sites.
- **Pre-flight check**: run `tsc --stableTypeOrdering` on TS 6 to surface
  these diffs before upgrading. This flag simulates TS 7's ordering at ~25%
  speed cost — use it once diagnostically, don't leave it on.
- **Complex conditional/mapped types still cost**: the parallel checker runs
  each file's type-checking in a goroutine, but deeply recursive types within
  a single file still block that worker. Simplify where possible.

## `satisfies` — validate without widening or losing literals

```ts
const routes = {
  home: "/", user: "/u/:id",
} satisfies Record<string, `/${string}`>;
routes.user; // type "/u/:id" (literal preserved), keys still autocomplete
```

Use `satisfies` for config objects: you get conformance checking AND precise
inference — where an annotation (`: Record<string,string>`) would erase the
literals and `as` would skip checking entirely.

## Branded (nominal) types — Mandatory for Database IDs

At scale, structural typing fails for IDs. A `UserId` is structurally identical to an `OrderId` (both are `string`). You MUST brand IDs to prevent accidental parameter swapping.

```ts
type UserId = string & { readonly __brand: "UserId" };
const asUserId = (s: string): UserId => s as UserId; // one blessed constructor
```

Prevents `OrderId`/`UserId`/raw-`string` mix-ups that structural typing
happily allows. Keep the cast inside a single validated factory (usually at the API/DB boundary when mapping DTOs to Models). Same idea for
sanitized HTML, absolute paths, positive integers.

## Type predicates & assertion functions

```ts
function isFish(p: Pet): p is Fish { return "swim" in p; }
function assertDefined<T>(v: T, msg?: string): asserts v is NonNullable<T> {
  if (v == null) throw new Error(msg ?? "unexpected null");
}
```

- Predicates for filters (`pets.filter(isFish)` → `Fish[]`) and branches;
  assertion functions for invariants (narrow the rest of the scope).
- Both are TRUST DECLARATIONS — the body must actually verify what the
  signature claims, or you've built a typed lie.

## The runtime boundary: `unknown` + schema validation

Types are erased; anything external must be validated by emitted JS:

```ts
import { z } from "zod";
const User = z.object({ id: z.string().uuid(), age: z.number().int().min(0) });
type User = z.infer<typeof User>;            // single source of truth
const user = User.parse(await res.json());   // unknown → User or throw
```

- Apply at every trust boundary: HTTP bodies, webhooks, env vars, queue
  messages, DB JSON columns, `JSON.parse`, LLM output.
- `as SomeType` on external data is the classic false-safety bug — it changes
  the checker's mind, not the data.
- Infer the static type FROM the schema (`z.infer`) so validation and types
  can't drift. (Zod shown; Valibot/ArkType/typebox follow the same pattern.)

## Odds & ends that matter in reviews

- **Overloads:** prefer union parameters; write overloads only when the
  return type depends on the argument in ways a union can't express — and
  implement against the widest signature.
- **`readonly T[]` / `Readonly<T>`** on public APIs prevents callers mutating
  what you hand out; variance note: `T[]` is assignable to `readonly T[]`,
  not vice versa.
- **Enums:** prefer union-of-literals or `as const` objects; `enum` emits
  runtime code and (numeric enums) permits unsound reverse access — and
  non-erasable syntax blocks Node's type-stripping (see modules reference).
- **`as const`** freezes literals/tuples for inference — the cheap alternative
  to `const` type params.

## Official docs
- Conditional types: https://www.typescriptlang.org/docs/handbook/2/conditional-types.html
- Mapped types: https://www.typescriptlang.org/docs/handbook/2/mapped-types.html
- Template literal types: https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html
- Type guards/predicates: https://www.typescriptlang.org/docs/handbook/2/narrowing.html#using-type-predicates
- satisfies: https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html#the-satisfies-operator
