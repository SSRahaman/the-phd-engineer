# Type-system essentials: structural typing, uncertainty, narrowing, generics, utility types

> **TS 7 note:** The Go-native compiler (TS 7.0) is a faithful semantic port —
> every type-system concept on this page works identically in TS 6 and TS 7.
> The compiler changed language (JS → Go) and speed (8×–12× faster), but the
> type system rules, narrowing behavior, and utility types are unchanged.

## Structural subtyping (compatibility = shape)

`S` is assignable to `T` when `S` has *at least* `T`'s members with compatible
types. No inheritance declaration needed. The rules that surprise people:

- **Fresh object literals** get *excess property checks* — assigning a literal
  with unknown extra keys errors, while the same object via a variable passes.
  That's a lint-like safety net, not a break in structural typing.
- **`private`/`protected`:** compatible only if the member originates from the
  **same declaration** — structurally identical classes with their own
  `private id` are NOT interchangeable (deliberate nominal escape hatch).
- **Classes** compare instance sides only; constructors and statics are
  ignored.
- **Generics:** a type param affects compatibility only when used in the
  structure. `interface Empty<T> {}` → `Empty<string>` ≡ `Empty<number>`;
  add `data: T` and they diverge.
- Functions: parameters check *bivariantly* for method syntax but strictly
  with `strictFunctionTypes` for function-typed properties — prefer function
  property syntax (`on: (e: Event) => void`) in APIs you want sound.

## `any` vs `unknown` vs `never`

- **`any`** — turns the checker off for that value AND everything it touches
  (contagious). Legitimate only as a deliberate, commented escape hatch.
  `noImplicitAny` (in `strict`) stops it appearing silently.
- **`unknown`** — "some value, prove what it is": no member access until
  narrowed. The correct type for JSON, request bodies, catch-clause errors
  (`useUnknownInCatchVariables` is part of strict: `catch (e)` → `e: unknown`,
  so check `e instanceof Error` before `.message`).
- **`never`** — the empty type: functions that throw/loop forever; the type of
  a variable after all union members are eliminated. Use it for
  exhaustiveness:
  ```ts
  switch (shape.kind) {
    case "circle": …; case "square": …;
    default: { const _exhaustive: never = shape; throw new Error("unreachable"); }
  }
  ```
  Adding a new variant then FAILS to compile everywhere a switch forgot it.

## Narrowing & control-flow analysis

The checker tracks types per branch:

| Guard | Narrows by |
|---|---|
| `typeof x === "string"` | primitive kind (beware `typeof null === "object"`) |
| `x instanceof Date` | prototype chain / class |
| `"prop" in x` | presence of a member (both branches narrow) |
| `x === literal` / `switch` | literal value; `x == null` removes BOTH `null` and `undefined` |
| truthiness `if (x)` | removes `null`/`undefined`/`""`/`0` — careful: also removes valid falsy values |
| discriminant `x.kind === "a"` | the union member with that literal |
| `Array.isArray(x)` | arrays |

- Narrowing applies to `let`/`const` locals; it resets across function
  boundaries (a callback can't rely on an outer check the checker can't prove
  still holds) — copy to a `const` first.
- Custom logic → **type predicates** (`function isFish(p): p is Fish`) and
  **assertion functions** (`asserts x is T`) — see advanced reference.

## Generics that carry their weight

```ts
function prop<T, K extends keyof T>(obj: T, key: K): T[K] { return obj[key]; }
function longest<T extends { length: number }>(a: T, b: T): T { … }
```

- A type parameter must appear in ≥2 positions (or link input to output) —
  otherwise delete it and use the constraint directly.
- Constraints (`extends`) express required capabilities; `keyof T` ties
  dynamic keys to real properties; defaults (`<T = string>`) keep call sites
  clean.
- Let inference work: annotate parameters, not type arguments; reach for
  explicit `<T>` at the call site only when inference picked `unknown`/`{}`.
- `const` type parameters (`<const T>`) preserve literal types of inline
  arguments without `as const` at every call.

## Utility types (the built-in transformation kit)

| Utility | Produces | Typical production use |
|---|---|---|
| `Partial<T>` / `Required<T>` | all-optional / all-required clone | PATCH bodies; validated config |
| `Readonly<T>` | immutable view | app state, frozen config |
| `Pick<T, K>` / `Omit<T, K>` | subset / complement | DTOs; stripping `passwordHash` off API responses |
| `Record<K, V>` | keyed map | dictionaries, lookup tables |
| `Awaited<T>` | recursively unwrapped promise value | typing async API results |
| `ReturnType<F>` / `Parameters<F>` | from function types | deriving types from existing fns instead of duplicating |
| `NonNullable<T>` | drops `null | undefined` | post-filter element types |
| `Exclude`/`Extract` | union set-ops | refining discriminated unions |

Prefer **deriving** types (utility types over a single source-of-truth
interface, `typeof` a const, schema-inferred types) to hand-maintaining
parallel shapes that drift.

## Official docs
- Handbook intro: https://www.typescriptlang.org/docs/handbook/intro.html
- Everyday types: https://www.typescriptlang.org/docs/handbook/2/everyday-types.html
- Narrowing: https://www.typescriptlang.org/docs/handbook/2/narrowing.html
- Type compatibility: https://www.typescriptlang.org/docs/handbook/type-compatibility.html
- Generics: https://www.typescriptlang.org/docs/handbook/2/generics.html
- Utility types: https://www.typescriptlang.org/docs/handbook/utility-types.html
