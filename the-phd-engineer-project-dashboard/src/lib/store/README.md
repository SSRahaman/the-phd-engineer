# `src/lib/store/` — the storage seam

The one seam the whole app persists through. Everything above depends on the
**interfaces**, never on a driver, so a new backend is a new adapter file — not a
change to any caller (the Design Lens: deep module, small interface).

| File | Role |
|------|------|
| `types.ts` | `DataStore` + `ObjectStore` interfaces + domain entities (`Project`, `Flow`, `Board`, `BoardColumn`, `Card`, `ApiKey`). Domain-shaped (not raw SQL) so SQL **and** document backends can both satisfy it. |
| `schema.ts` | Relational DDL for the SQL adapters. String ids (nanoid), ISO timestamps — stable across a backend migration, safe to share. |
| `sqlite.ts` | **The implemented backend** — `node:sqlite` (built into Node 22+, no native build). Portable default: one file under the data dir (relocatable to an SSD; backup = copy the file). |
| `fsObjects.ts` | Local-filesystem object store. `safeKey()` path-guards every key. |
| `index.ts` | The factory — the ONLY place that knows which backend is live. Memoizes the store + runs `init()` once. |

## Invariants (don't break)

- **`>>> RESTRICTION`** — object keys are always path-guarded (`safeKey`); the raw
  API key is never stored, only its SHA-256 hash (`api_keys.key_hash`).
- **CQS** — `findApiKeyByHash` is a pure query; `touchApiKey` is the command. Keep
  reads and writes split.
- Adding **Postgres / MySQL / MariaDB / MongoDB** or **MinIO / GCS**: write an
  adapter implementing the interface, add a `case` in `index.ts`. The unimplemented
  cases currently `throw` a clear message rather than pretend to work.

See `ARCHITECTURE.md` (ADR-001) for why the seam is domain-shaped.
