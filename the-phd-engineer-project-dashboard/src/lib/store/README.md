# `src/lib/store/` — the storage seam

The one seam the whole app persists through. Everything above depends on the
**interfaces**, never on a driver, so a new backend is a new adapter file — not a
change to any caller (the Design Lens: deep module, small interface).

| File | Role |
|------|------|
| `types.ts` | `DataStore` + `ObjectStore` interfaces + domain entities (`Project`, `Board`, `BoardColumn`, `Card`, `ApiKey`). Domain-shaped (not raw SQL) so SQL **and** document backends can both satisfy it. |
| `defaults.ts` | The system asset folders every project is seeded with (assets/icons/live-codebase) — permanent; `deleteFolder` + the folder route + the UI all treat them as undeletable. | this file |
| `schema.ts` | Relational DDL for the SQL adapters. String ids (nanoid), ISO timestamps — stable across a backend migration, safe to share. |
| `sqlite.ts` | **The implemented backend** — `node:sqlite` (built into Node 22+, no native build). Portable default: one file under the data dir (relocatable to an SSD; backup = copy the file). |
| `rawRows.ts` | Replaying RAW rows captured under another schema — a bin snapshot, a migration source. Names the tables that were **retired** with a removed feature, orders a restore parents-first, and filters a row to the columns the live table has. Shared by both SQL adapters. |
| `fsObjects.ts` | Local-filesystem object store. `safeKey()` path-guards every key. |
| `index.ts` | The factory — the ONLY place that knows which backend is live. Memoizes the store + runs `init()` once. |

## Invariants (don't break)

- **`>>> RESTRICTION`** — object keys are always path-guarded (`safeKey`); the raw
  API key is never stored, only its SHA-256 hash (`api_keys.key_hash`).
- **CQS** — `findApiKeyByHash` is a pure query; `touchApiKey` is the command. Keep
  reads and writes split.
- **`app_ref` goes in BOTH the `CREATE TABLE` and `SQLITE_MIGRATIONS`** — the DDL serves fresh
  installs, the idempotent `ALTER` serves databases made before the column existed. Shipping only
  one half (as `project_notes` once did) leaves older workspaces silently without it.
- **`cards.app_ref` is the one app scope that is PATCHABLE.** Every other entity fixes its app at
  creation; a card's can be changed (`updateCard`), because the board is the user's to edit and
  every card predating app scope carries none. The change is recorded in the card's history.
- **A `.claude` session's MARKS are stored here, never in the folder.** `claude_session_names`
  (keyed by the transcript uuid) holds the name a person gave a session AND whether they starred
  it, because `lib/claudeScan` is read-only by restriction — Claude Code owns that directory.
  A row lives only while SOME mark is set, so an untouched session leaves no trace and shows its
  uuid. The table keeps its original name (it first held only names); renaming it would need a
  bespoke copy-the-rows migration across three dialects for a cosmetic win.
- **Removing a feature never DROPs, and never strands the bin.** Take its table/columns out of
  `schema.ts` (DDL *and* migrations) and list the table in `rawRows.ts` `RETIRED_TABLES` in the
  same change. An older database keeps the leftovers, unread; a bin entry or migration row that
  still mentions them is replayed without them (`restorableTables` / `liveColumns`), so a project
  deleted before the removal still restores. `test/trash.test.ts` holds this.
- **Both adapters move together.** `sqlite.ts` keeps its OWN copies of the row→domain converters
  (`toCard`, `toItem`, …) alongside `rowMap.ts`'s — editing one and not the other is the classic
  bug here. A reserved word in an INSERT (`by`, `key`, `text`) must go through `this.d.qi(...)` in
  `sqlStore.ts` or MariaDB rejects the statement.
- Adding **Postgres / MySQL / MariaDB / MongoDB** or **MinIO / GCS**: write an
  adapter implementing the interface, add a `case` in `index.ts`. The unimplemented
  cases currently `throw` a clear message rather than pretend to work.

See `ARCHITECTURE.md` (ADR-001) for why the seam is domain-shaped.
