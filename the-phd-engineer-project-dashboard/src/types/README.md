# `src/types/` — ambient type declarations

TypeScript declarations for modules that ship without bundled `@types`.

- **`node-sqlite.d.ts`** — the synchronous subset of Node's built-in `node:sqlite`
  used by the SQLite adapter (`DatabaseSync`, `StatementSync`). Keeps full
  type-checking instead of an `any`-cast at the import. Widen it if the adapter
  starts using more of the API.
