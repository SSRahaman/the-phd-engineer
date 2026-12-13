# Schema conventions

## Charset & collation: utf8mb4, always

MySQL/MariaDB's `utf8` is a legacy 3-byte encoding that **cannot** store emoji or
4-byte characters and will truncate or error. Use `utf8mb4` for the database,
tables, and connection:

```sql
CREATE DATABASE appdb CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE t (...) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

`utf8mb4_unicode_ci` is a good general collation; `utf8mb4_0900_ai_ci` /
`utf8mb4_uca1400_*` are newer options if available. Keep the connection charset
matching (`charset=utf8mb4` in the driver).

## Engine: InnoDB for app data

InnoDB (the default) gives ACID transactions, row-level locking, MVCC, foreign
keys, and crash recovery. Use it for everything transactional. Avoid MyISAM
(no transactions, table-level locks, not crash-safe). Aria is fine for internal
temp tables but not your app data.

## Keys & indexes

- Give every table a primary key (an `BIGINT AUTO_INCREMENT` surrogate is fine,
  or a natural key if it's stable and compact).
- Index columns you filter/join/sort on — each secondary index is its own B-tree
  that speeds reads but costs write time and space, so index deliberately, not
  everything.
- Composite index column **order** matters: put the most selective / most
  commonly filtered column first; a `(a, b)` index helps `WHERE a=…` and
  `WHERE a=… AND b=…`, but not `WHERE b=…` alone.
- **Watch the index-prefix limit.** InnoDB caps an index key at ~3072 bytes
  (DYNAMIC row format). With `utf8mb4` (4 bytes/char) that's ~767 chars total
  across the indexed columns — keep indexed `VARCHAR`s reasonably short or use a
  prefix index (`INDEX (col(191))`).

## Useful SQL features

- **CTEs (`WITH`)** make nested queries readable; **`WITH RECURSIVE`** traverses
  hierarchies (org charts, trees, graphs). MariaDB allows `CYCLE … RESTRICT` to
  guard recursion.
- **JSON functions** (`JSON_EXTRACT`, `JSON_TABLE`, `->`/`->>`) let you store and
  query semi-structured data in a column when a full relational model is
  overkill — but index heavily-queried fields as generated columns.
- **Window functions** (`ROW_NUMBER() OVER (…)`, `RANK`, `LAG`) for analytics
  without self-joins.

## Audit trails: system-versioned tables

If you need "what did this row look like on date X" (audit/compliance), MariaDB
has it built in — no triggers or shadow tables:

```sql
CREATE TABLE account (
  id BIGINT PRIMARY KEY,
  balance DECIMAL(12,2)
) WITH SYSTEM VERSIONING;

-- History is automatic; query any past state:
SELECT * FROM account FOR SYSTEM_TIME AS OF TIMESTAMP '2026-01-01 00:00:00';
```

`UPDATE`/`DELETE` don't destroy data — the engine seals the old row's validity
window and inserts a new version. Great for financial/audit tables; costs extra
storage, so apply it where history matters, not everywhere.

## Migrations

- Keep schema changes in **versioned migration files** checked into the repo, run
  in order. Don't hand-edit production schemas ad hoc.
- Make an installer create the DB, tables, and app user idempotently
  (`CREATE ... IF NOT EXISTS`) so first-run setup is one step.
- Big `ALTER TABLE`s can lock/rebuild; use `ALGORITHM=INPLACE, LOCK=NONE` where
  supported, or a tool like `gh-ost`/`pt-online-schema-change` for large live
  tables.
